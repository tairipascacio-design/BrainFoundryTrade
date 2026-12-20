import { BRAIN_FEATURE_NAMES, DEFAULT_QUANT_CONFIG } from './constants.ts';
import type { AttributedTradeRecord } from './realMetricsEngine.ts';
import {
  buildMarketSnapshot,
  createSymbolState,
  extractBrainFeatures,
} from './snapshotEngine.ts';
import type {
  CandleBar,
  CounterExampleRecord,
  DatasetBuildResult,
  FleetFillRecord,
  FundingHistoryEntry,
  QuantEngineConfig,
} from './types.ts';

const FEATURE_COUNT = BRAIN_FEATURE_NAMES.length; // 16
const TAKER_FEE_BPS = 3.5; // fee realista HL taker por lado (aprox)
const DEFAULT_SLIPPAGE_BPS = 1.5;

// Índices de features que requieren L2 book / CVD / OI / Cross-Perp en vivo
const OHLCV_ABSENT_INDICES = new Set<number>([1, 2, 5, 12, 15]);

interface RawTrainingRow {
  ts: number;
  features: number[];
  label: number; // 1 si R neto > 0, 0 en caso contrario
  returnR: number;
  source: 0 | 1 | 2; // 0 = anchor HL, 1 = fleet, 2 = counter-example
}

function normSym(s: string): string {
  return s.trim().toUpperCase();
}

/**
 * Agente 05 — Dataset & Counter-Example Architect
 *
 * Candado 1 (anti-cámara de eco):
 *   Mezcla obligatoriamente >= minHistoricalAnchorRatio (default 35%) de ancla
 *   histórica real de Hyperliquid (candles 15m/5m/1m + fundingHistory en IndexedDB),
 *   trades reales emparejados con contexto OHLCV reconstruido y contra-ejemplos reales.
 */
export function buildTrainingDataset(
  candles1m: CandleBar[],
  fundingHistory: FundingHistoryEntry[],
  fleetFills: FleetFillRecord[],
  counterExamples: CounterExampleRecord[],
  cfg: QuantEngineConfig = DEFAULT_QUANT_CONFIG,
  horizonBars = 4,
  options: {
    candles5m?: CandleBar[];
    candles15m?: CandleBar[];
    attributedTrades?: AttributedTradeRecord[];
  } = {},
): DatasetBuildResult {
  const rows: RawTrainingRow[] = [];
  const candles5m = options.candles5m ?? [];
  const candles15m = options.candles15m ?? [];
  const attributedTrades = options.attributedTrades ?? [];

  // Elegir la base OHLCV con mayor profundidad real para el ancla Walk-Forward (15m > 5m > 1m)
  const use15m = candles15m.length >= 80;
  const use5m = !use15m && candles5m.length >= 80;
  const primaryCandles = use15m ? candles15m : use5m ? candles5m : candles1m;
  const effHorizon = use15m ? Math.max(2, Math.min(horizonBars, 4)) : horizonBars;

  // Agrupar velas por símbolo y funding por símbolo (case-insensitive para kPEPE/etc.)
  const bySymbol = new Map<string, CandleBar[]>();
  for (let i = 0; i < primaryCandles.length; i++) {
    const b = primaryCandles[i];
    const key = normSym(b.symbol);
    const list = bySymbol.get(key) ?? [];
    list.push(b);
    bySymbol.set(key, list);
  }

  const fundingBySymbol = new Map<string, number[]>();
  for (let i = 0; i < fundingHistory.length; i++) {
    const fh = fundingHistory[i];
    const key = normSym(fh.coin);
    const list = fundingBySymbol.get(key) ?? [];
    list.push(fh.fundingRate);
    fundingBySymbol.set(key, list);
  }

  // 1) Ancla histórica real de Hyperliquid (source = 0)
  const anchorRows: RawTrainingRow[] = [];
  bySymbol.forEach((bars, symKey) => {
    bars.sort((a, b) => a.t - b.t);
    if (bars.length < 30 + effHorizon) return;

    const displaySym = bars[0].symbol || symKey;
    const fRates = fundingBySymbol.get(symKey) ?? [];
    const st = createSymbolState(displaySym);
    st.fundingHistory = fRates.slice(-72);
    if (fRates.length > 0) {
      st.assetCtx = {
        symbol: displaySym,
        markPx: bars[bars.length - 1].c,
        oraclePx: bars[bars.length - 1].c,
        midPx: bars[bars.length - 1].c,
        funding: fRates[fRates.length - 1],
        openInterest: 0,
        prevDayPx: bars[0].c,
        dayNtlVlm: 0,
        premium: 0,
        updatedAt: bars[bars.length - 1].T,
      };
    }

    const startIdx = 24;
    const endIdx = bars.length - effHorizon - 1;
    // Mantener volumen de filas manejable pero rico para los 3 folds OOS
    const targetPerSym = 120;
    const step = Math.max(1, Math.floor((endIdx - startIdx + 1) / targetPerSym));

    for (let i = startIdx; i <= endIdx; i += step) {
      const windowStart = Math.max(0, i - 64);
      const winBars = bars.slice(windowStart, i + 1);
      st.candles1m = winBars;
      st.candles5m = use5m ? winBars : [];
      st.candles15m = use15m ? winBars : [];
      const currBar = bars[i];
      const futBar = bars[i + effHorizon];
      if (!currBar || !futBar || currBar.c <= 0) continue;

      if (st.assetCtx) {
        st.assetCtx.markPx = currBar.c;
        st.assetCtx.oraclePx = currBar.c;
        st.assetCtx.midPx = currBar.c;
      }

      const snap = buildMarketSnapshot(
        st,
        {
          btcBeta: 1,
          leaderLagBps: 0,
          pairSpreadZScore: 0,
          relStrengthRank: 1,
          btcCorrelation: 1,
        },
        currBar.T,
        true,
        true,
      );

      const featTyped = extractBrainFeatures(snap);
      const features = Array.from(featTyped);

      // Etiqueta neta tras comisiones y slippage ida y vuelta en múltiplos de ATR
      const rawRetBps = ((futBar.c - currBar.c) / currBar.c) * 10000;
      const costBps = TAKER_FEE_BPS * 2 + DEFAULT_SLIPPAGE_BPS;
      const netLongBps = rawRetBps - costBps;
      const atrBps = Math.max(snap.atrPct * 100 * 1.4, 10);
      const rLong = Math.max(-2.5, Math.min(3.5, netLongBps / atrBps));

      anchorRows.push({
        ts: currBar.T,
        features,
        label: rLong > 0 ? 1 : 0,
        returnR: rLong,
        source: 0,
      });
    }
  });

  // 2) Trades reales emparejados con contexto OHLCV reconstruido (source = 1)
  const fleetRows: RawTrainingRow[] = [];
  if (attributedTrades.length > 0) {
    for (let i = 0; i < attributedTrades.length; i++) {
      const tr = attributedTrades[i];
      if (!Number.isFinite(tr.rMultiple)) continue;
      let feat: number[];
      if (tr.context && tr.context.features.length === FEATURE_COUNT) {
        feat = tr.context.features.slice(0, FEATURE_COUNT);
      } else {
        const dir = tr.direction === 'LONG' ? 1 : -1;
        feat = new Array<number>(FEATURE_COUNT).fill(0);
        feat[0] = dir * 0.35;
        feat[3] = dir * 0.45;
        feat[4] = tr.closeOrderType === 'IOC' ? 0.6 : 0.2;
        feat[14] = tr.label === 'CONTRA_EJEMPLO' ? 0.65 : 0.1;
      }
      fleetRows.push({
        ts: tr.entryTs,
        features: feat,
        label: tr.label === 'POSITIVO' ? 1 : 0,
        returnR: Math.max(-3, Math.min(4, tr.rMultiple)),
        source: 1,
      });
    }
  } else {
    for (let i = 0; i < fleetFills.length; i++) {
      const f = fleetFills[i];
      if (f.rMultiple === null || !Number.isFinite(f.rMultiple)) continue;
      const dir = f.side === 'B' ? 1 : -1;
      const feat = new Array<number>(FEATURE_COUNT).fill(0);
      feat[0] = dir * 0.4;
      feat[3] = dir * 0.5;
      feat[4] = f.orderType === 'IOC' ? 0.6 : 0.2;
      feat[14] = f.adverseFill ? 0.7 : 0.1;
      fleetRows.push({
        ts: f.time,
        features: feat,
        label: f.rMultiple > 0 ? 1 : 0,
        returnR: Math.max(-3, Math.min(4, f.rMultiple)),
        source: 1,
      });
    }
  }

  // 3) Contra-ejemplos reales etiquetados (source = 2)
  const counterRows: RawTrainingRow[] = [];
  for (let i = 0; i < counterExamples.length; i++) {
    const ce = counterExamples[i];
    if (!ce.labeled || ce.labelR === null || ce.features.length !== FEATURE_COUNT) continue;
    counterRows.push({
      ts: ce.ts,
      features: ce.features.slice(0, FEATURE_COUNT),
      label: ce.labelR > 0 ? 1 : 0,
      returnR: Math.max(-2.5, Math.min(3.0, ce.labelR)),
      source: 2,
    });
  }

  rows.push(...anchorRows, ...fleetRows, ...counterRows);
  rows.sort((a, b) => a.ts - b.ts);

  const sampleCount = rows.length;
  const historicalAnchorCount = anchorRows.length;
  const fleetCount = fleetRows.length;
  const counterExampleCount = counterRows.length;
  const historicalAnchorRatio =
    sampleCount > 0 ? historicalAnchorCount / sampleCount : 0;
  const anchorGatePassed =
    sampleCount > 0 && historicalAnchorRatio >= cfg.minHistoricalAnchorRatio;

  const featuresFlat = new Float64Array(sampleCount * FEATURE_COUNT);
  const labels = new Float64Array(sampleCount);
  const returnsR = new Float64Array(sampleCount);
  const timestamps = new Float64Array(sampleCount);
  const sources = new Uint8Array(sampleCount);

  for (let i = 0; i < sampleCount; i++) {
    const r = rows[i];
    labels[i] = r.label;
    returnsR[i] = r.returnR;
    timestamps[i] = r.ts;
    sources[i] = r.source;
    const base = i * FEATURE_COUNT;
    for (let j = 0; j < FEATURE_COUNT; j++) {
      const v = r.features[j];
      featuresFlat[base + j] = Number.isFinite(v) ? v : 0;
    }
  }

  // Cálculo de varianza y featureMask automático (apaga features con varianza 0 o NaN)
  const featureVariance = new Array<number>(FEATURE_COUNT).fill(0);
  const featureMask = new Array<boolean>(FEATURE_COUNT).fill(false);

  if (sampleCount >= 2) {
    for (let j = 0; j < FEATURE_COUNT; j++) {
      let mean = 0;
      let valid = true;
      for (let i = 0; i < sampleCount; i++) {
        const v = featuresFlat[i * FEATURE_COUNT + j];
        if (!Number.isFinite(v)) {
          valid = false;
          break;
        }
        mean += v;
      }
      if (!valid) {
        featureVariance[j] = 0;
        featureMask[j] = false;
        continue;
      }
      mean /= sampleCount;
      let sq = 0;
      for (let i = 0; i < sampleCount; i++) {
        const d = featuresFlat[i * FEATURE_COUNT + j] - mean;
        sq += d * d;
      }
      const variance = sq / sampleCount;
      featureVariance[j] = variance;
      featureMask[j] = variance > 1e-6;
    }
  }

  // Detecta si las features de microestructura L2/CVD están ausentes (modo histórico OHLCV)
  let liveL2Active = 0;
  OHLCV_ABSENT_INDICES.forEach((idx) => {
    if (featureMask[idx]) liveL2Active++;
  });
  const ohlcvOnly = liveL2Active < 2;

  return {
    builtAt: Date.now(),
    sampleCount,
    historicalAnchorCount,
    fleetCount,
    counterExampleCount,
    historicalAnchorRatio,
    minHistoricalAnchorRatio: cfg.minHistoricalAnchorRatio,
    anchorGatePassed,
    featureCount: FEATURE_COUNT,
    featureMask,
    featureVariance,
    featuresFlat,
    labels,
    returnsR,
    timestamps,
    sources,
    ohlcvOnly,
  };
}
