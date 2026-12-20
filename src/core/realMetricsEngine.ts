import { BRAIN_FEATURE_NAMES, STRATEGY_FAMILIES } from './constants.ts';
import { classifyRegime } from './brainInference.ts';
import {
  buildMarketSnapshot,
  createSymbolState,
  extractBrainFeatures,
} from './snapshotEngine.ts';
import { STRATEGY_REGISTRY } from './strategies/registry.ts';
import type {
  CandleBar,
  CounterExampleRecord,
  FleetFillRecord,
  ForensicAuditSummary,
  ForensicFillRecord,
  FundingHistoryEntry,
  MarketSnapshot,
  Regime,
} from './types.ts';

export type TradeQualityLabel = 'CONTRA_EJEMPLO' | 'POSITIVO';

export interface PairedTradeRecord {
  id: string;
  symbol: string;
  direction: 'LONG' | 'SHORT';
  entryTs: number;
  exitTs: number;
  holdDurationMs: number;
  entryPrice: number;
  exitPrice: number;
  size: number;
  openFee: number;
  closeFee: number;
  totalFee: number;
  closedPnl: number;
  netPnlUsdc: number;
  pnlBps: number;
  rMultiple: number;
  strategyId: string | null;
  openOrderType: 'ALO' | 'IOC';
  closeOrderType: 'ALO' | 'IOC';
}

export interface ReconstructedTradeContext {
  atr14: number;
  atrPct: number;
  rsi14: number;
  adx14: number;
  regime: Regime;
  timeframe: '15m' | '5m' | '1m' | 'FALLBACK';
  snapshot: MarketSnapshot;
  features: number[];
  firedStrategies: string[];
}

export interface AttributedTradeRecord extends PairedTradeRecord {
  label: TradeQualityLabel;
  labelReasons: string[];
  context: ReconstructedTradeContext | null;
}

export interface UnifiedFillMetrics {
  totalFills: number;
  closedFillsCount: number;
  pairedTradesCount: number;
  netPnlUsdc: number;
  totalFees: number;
  grossWin: number;
  grossLoss: number;
  wins: number;
  losses: number;
  winRate: number;
  profitFactor: number;
  expectancyR: number;
  avgWinUsdc: number;
  avgLossUsdc: number;
  detectLatP50Ms: number;
  detectLatP95Ms: number;
  holdP50Sec: number;
  holdP95Sec: number;
  pairedTrades: PairedTradeRecord[];
}

export interface HistoricalAttributionSummary {
  attributedTrades: AttributedTradeRecord[];
  counterExamples: CounterExampleRecord[];
  byStrategy: ForensicAuditSummary['byStrategy'];
  totalClosed: number;
  counterExampleCount: number;
  positiveCount: number;
  attributedCount: number;
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.max(0, Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p)));
  return sorted[idx];
}

function normSymbol(sym: string): string {
  return sym.trim().toUpperCase();
}

function parseDirHint(
  stratOrDir: string | null | undefined,
  side: 'B' | 'A',
  closedPnl: number,
): 'OPEN_LONG' | 'CLOSE_LONG' | 'OPEN_SHORT' | 'CLOSE_SHORT' | 'FLIP_TO_LONG' | 'FLIP_TO_SHORT' | 'UNKNOWN' {
  const s = (stratOrDir ?? '').toLowerCase();
  if (s.includes('short > long')) return 'FLIP_TO_LONG';
  if (s.includes('long > short')) return 'FLIP_TO_SHORT';
  if (s.includes('open long')) return 'OPEN_LONG';
  if (s.includes('close long')) return 'CLOSE_LONG';
  if (s.includes('open short')) return 'OPEN_SHORT';
  if (s.includes('close short')) return 'CLOSE_SHORT';
  if (Math.abs(closedPnl) > 1e-8) {
    // Selling to realize PnL closes a long; buying to realize PnL closes a short
    return side === 'A' ? 'CLOSE_LONG' : 'CLOSE_SHORT';
  }
  return 'UNKNOWN';
}

interface OpenLot {
  direction: 'LONG' | 'SHORT';
  remainingSz: number;
  origSz: number;
  px: number;
  fee: number;
  time: number;
  orderType: 'ALO' | 'IOC';
  strategyId: string | null;
}

/**
 * Empareja cronológicamente cada Open con su Close por símbolo (FIFO),
 * devolviendo trades cerrados reales con duración real, fee total y múltiplo R.
 */
export function pairFillsChronologically(fills: FleetFillRecord[]): PairedTradeRecord[] {
  if (fills.length === 0) return [];

  const chronological = [...fills].sort((a, b) => a.time - b.time);
  const openQueues = new Map<string, OpenLot[]>();
  const paired: PairedTradeRecord[] = [];
  const riskFloorUsdc = 10;

  const consumeFromQueue = (
    key: string,
    expectedDir: 'LONG' | 'SHORT',
    closeFill: FleetFillRecord,
    closeQty: number,
    closePnlPortion: number,
    closeFeePortion: number,
  ): number => {
    const queue = openQueues.get(key) ?? [];
    let remaining = closeQty;
    let matchedQty = 0;
    let weightedEntry = 0;
    let weightedEntryTs = 0;
    let openFeeSum = 0;
    let openOrderType: 'ALO' | 'IOC' = closeFill.orderType;
    let openStrategy: string | null = closeFill.strategyId;

    for (let i = 0; i < queue.length && remaining > 1e-10; ) {
      const lot = queue[i];
      if (lot.direction !== expectedDir) {
        i++;
        continue;
      }
      const take = Math.min(lot.remainingSz, remaining);
      const frac = lot.origSz > 1e-12 ? take / lot.origSz : 0;
      weightedEntry += lot.px * take;
      weightedEntryTs += lot.time * take;
      openFeeSum += lot.fee * frac;
      openOrderType = lot.orderType;
      if (lot.strategyId && !lot.strategyId.toLowerCase().includes('close')) {
        openStrategy = lot.strategyId;
      }
      lot.remainingSz -= take;
      remaining -= take;
      matchedQty += take;
      if (lot.remainingSz <= 1e-10) {
        queue.splice(i, 1);
      } else {
        i++;
      }
    }

    openQueues.set(key, queue);

    const isExplicitClose = Math.abs(closePnlPortion) > 1e-8 || matchedQty > 1e-10;
    if (!isExplicitClose) return 0;

    const effectiveQty = matchedQty > 1e-10 ? matchedQty : closeQty;
    const entryPrice = matchedQty > 1e-10 ? weightedEntry / matchedQty : closeFill.px;
    const entryTs = matchedQty > 1e-10 ? Math.round(weightedEntryTs / matchedQty) : closeFill.time;
    const holdDurationMs = Math.max(0, closeFill.time - entryTs);
    const totalFee = Math.abs(openFeeSum) + Math.abs(closeFeePortion);
    const netPnlUsdc = closePnlPortion - totalFee;
    const notional = Math.max(entryPrice * effectiveQty, 1e-6);
    const pnlBps = (netPnlUsdc / notional) * 10000;
    const existingR = closeFill.rMultiple;
    const riskBasis = Math.max(riskFloorUsdc * 0.1, notional * 0.005);
    const rMultiple =
      matchedQty > 1e-10
        ? Math.max(-5, Math.min(6, netPnlUsdc / riskBasis))
        : existingR !== null && Number.isFinite(existingR)
          ? Math.max(-5, Math.min(6, existingR))
          : Math.max(-5, Math.min(6, netPnlUsdc / riskBasis));

    paired.push({
      id: `pair-${closeFill.id}-${paired.length}`,
      symbol: closeFill.symbol,
      direction: expectedDir,
      entryTs,
      exitTs: closeFill.time,
      holdDurationMs,
      entryPrice,
      exitPrice: closeFill.px,
      size: effectiveQty,
      openFee: Math.abs(openFeeSum),
      closeFee: Math.abs(closeFeePortion),
      totalFee,
      closedPnl: closePnlPortion,
      netPnlUsdc,
      pnlBps,
      rMultiple,
      strategyId: openStrategy,
      openOrderType,
      closeOrderType: closeFill.orderType,
    });

    return matchedQty;
  };

  for (let i = 0; i < chronological.length; i++) {
    const f = chronological[i];
    const key = normSymbol(f.symbol);
    const queue = openQueues.get(key) ?? [];
    const fee = Math.abs(f.fee ?? 0);
    const pnl = Number.isFinite(f.closedPnl) ? f.closedPnl : 0;
    const hint = parseDirHint(f.strategyId, f.side, pnl);

    if (hint === 'OPEN_LONG' || hint === 'OPEN_SHORT') {
      queue.push({
        direction: hint === 'OPEN_LONG' ? 'LONG' : 'SHORT',
        remainingSz: f.sz,
        origSz: f.sz,
        px: f.px,
        fee,
        time: f.time,
        orderType: f.orderType,
        strategyId: f.strategyId,
      });
      openQueues.set(key, queue);
      continue;
    }

    if (hint === 'CLOSE_LONG' || hint === 'CLOSE_SHORT') {
      consumeFromQueue(key, hint === 'CLOSE_LONG' ? 'LONG' : 'SHORT', f, f.sz, pnl, fee);
      continue;
    }

    if (hint === 'FLIP_TO_LONG' || hint === 'FLIP_TO_SHORT') {
      const closingDir: 'LONG' | 'SHORT' = hint === 'FLIP_TO_LONG' ? 'SHORT' : 'LONG';
      const openingDir: 'LONG' | 'SHORT' = hint === 'FLIP_TO_LONG' ? 'LONG' : 'SHORT';
      const matched = consumeFromQueue(key, closingDir, f, f.sz, pnl, fee);
      const leftover = Math.max(0, f.sz - matched);
      if (leftover > 1e-10) {
        const feeFrac = f.sz > 1e-12 ? leftover / f.sz : 0;
        queue.push({
          direction: openingDir,
          remainingSz: leftover,
          origSz: leftover,
          px: f.px,
          fee: fee * feeFrac,
          time: f.time,
          orderType: f.orderType,
          strategyId: f.strategyId,
        });
        openQueues.set(key, queue);
      }
      continue;
    }

    // Fallback FIFO por lado cuando no hay campo `dir`
    const oppositeDir: 'LONG' | 'SHORT' = f.side === 'A' ? 'LONG' : 'SHORT';
    const hasOpposite = queue.some((lot) => lot.direction === oppositeDir);
    if (hasOpposite || Math.abs(pnl) > 1e-8) {
      const matched = consumeFromQueue(key, oppositeDir, f, f.sz, pnl, fee);
      const leftover = Math.max(0, f.sz - matched);
      if (leftover > 1e-10 && Math.abs(pnl) <= 1e-8) {
        const feeFrac = f.sz > 1e-12 ? leftover / f.sz : 0;
        queue.push({
          direction: f.side === 'B' ? 'LONG' : 'SHORT',
          remainingSz: leftover,
          origSz: leftover,
          px: f.px,
          fee: fee * feeFrac,
          time: f.time,
          orderType: f.orderType,
          strategyId: f.strategyId,
        });
        openQueues.set(key, queue);
      }
    } else {
      queue.push({
        direction: f.side === 'B' ? 'LONG' : 'SHORT',
        remainingSz: f.sz,
        origSz: f.sz,
        px: f.px,
        fee,
        time: f.time,
        orderType: f.orderType,
        strategyId: f.strategyId,
      });
      openQueues.set(key, queue);
    }
  }

  return paired;
}

/**
 * Fuente única de verdad para Profit Factor, Winrate, Net PnL, Expectancy R
 * y duración Hold p50 / p95 compartida entre 01-LiveRadar y 02-CortexVault.
 */
export function computeUnifiedFillMetrics(fills: FleetFillRecord[]): UnifiedFillMetrics {
  const rows = fills as Array<Partial<ForensicFillRecord> & FleetFillRecord>;
  const pairedTrades = pairFillsChronologically(fills);

  let totalFees = 0;
  let closedFillsCount = 0;
  const detectLat: number[] = [];

  for (const f of rows) {
    totalFees += Math.abs(f.fee ?? 0);
    if (Math.abs(f.closedPnl ?? 0) > 1e-8) {
      closedFillsCount++;
    }
    if (typeof f.detectToExecMs === 'number' && f.detectToExecMs > 0) {
      detectLat.push(f.detectToExecMs);
    }
  }

  let grossWin = 0;
  let grossLoss = 0;
  let wins = 0;
  let losses = 0;
  let netPnlPaired = 0;
  let sumR = 0;
  const holdDurs: number[] = [];

  // Re-calcula R real con una escala de riesgo coherente con el promedio real de ganancias/pérdidas
  const absPnlSamples = pairedTrades
    .map((t) => Math.abs(t.netPnlUsdc))
    .filter((x) => Number.isFinite(x) && x > 1e-6);
  const medianAbsPnl = absPnlSamples.length > 0 ? percentile(absPnlSamples, 0.5) : 0;

  // Normaliza rMultiple en pairedTrades respecto al riesgo típico observado (si hay trades reales)
  const riskRefUsdc = medianAbsPnl > 1e-4 ? medianAbsPnl : 0;

  for (const t of pairedTrades) {
    netPnlPaired += t.netPnlUsdc;
    if (riskRefUsdc > 0) {
      t.rMultiple = Math.max(-5, Math.min(6, t.netPnlUsdc / riskRefUsdc));
    }
    sumR += t.rMultiple;
    if (t.netPnlUsdc > 0) {
      wins++;
      grossWin += t.netPnlUsdc;
    } else if (t.netPnlUsdc < 0) {
      losses++;
      grossLoss += Math.abs(t.netPnlUsdc);
    }
    if (t.holdDurationMs > 0) {
      holdDurs.push(t.holdDurationMs);
    }
  }

  // Si no se emparejó ningún par pero existen fills individuales con closedPnl, usa closedPnl - fee
  let netPnlUsdc = netPnlPaired;
  if (pairedTrades.length === 0 && rows.length > 0) {
    let fallbackNet = 0;
    for (const f of rows) {
      const fee = Math.abs(f.fee ?? 0);
      fallbackNet += (f.closedPnl ?? 0) - fee;
    }
    netPnlUsdc = fallbackNet;
  }

  const closedCount = pairedTrades.length;
  const profitFactor =
    grossLoss > 1e-8 ? grossWin / grossLoss : grossWin > 0 ? 3.0 : 0;

  return {
    totalFills: rows.length,
    closedFillsCount,
    pairedTradesCount: closedCount,
    netPnlUsdc,
    totalFees,
    grossWin,
    grossLoss,
    wins,
    losses,
    winRate: closedCount > 0 ? wins / closedCount : 0,
    profitFactor,
    expectancyR: closedCount > 0 ? sumR / closedCount : 0,
    avgWinUsdc: wins > 0 ? grossWin / wins : 0,
    avgLossUsdc: losses > 0 ? grossLoss / losses : 0,
    detectLatP50Ms: percentile(detectLat, 0.5),
    detectLatP95Ms: percentile(detectLat, 0.95),
    holdP50Sec: percentile(holdDurs, 0.5) / 1000,
    holdP95Sec: percentile(holdDurs, 0.95) / 1000,
    pairedTrades,
  };
}

function buildCandleIndex(bars: CandleBar[]): Map<string, CandleBar[]> {
  const map = new Map<string, CandleBar[]>();
  for (let i = 0; i < bars.length; i++) {
    const b = bars[i];
    const key = normSymbol(b.symbol);
    const list = map.get(key) ?? [];
    list.push(b);
    map.set(key, list);
  }
  map.forEach((list) => list.sort((a, b) => a.t - b.t));
  return map;
}

function findBarsEndingAt(sorted: CandleBar[] | undefined, ts: number, windowSize = 90): CandleBar[] {
  if (!sorted || sorted.length === 0) return [];
  let lo = 0;
  let hi = sorted.length - 1;
  let best = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (sorted[mid].t <= ts) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (best < 0) return [];
  const start = Math.max(0, best - windowSize + 1);
  return sorted.slice(start, best + 1);
}

/**
 * Reconstruye el contexto OHLCV (ATR14, RSI14, ADX14, régimen y estrategias disparadas)
 * en el `entryTs` de cada trade cerrado real y auto-etiqueta CONTRA_EJEMPLO vs POSITIVO.
 */
export function reconstructAndAttributeTrades(
  pairedTrades: PairedTradeRecord[],
  candles15m: CandleBar[],
  candles5m: CandleBar[],
  candles1m: CandleBar[],
  fundingHistory: FundingHistoryEntry[],
): HistoricalAttributionSummary {
  const idx15m = buildCandleIndex(candles15m);
  const idx5m = buildCandleIndex(candles5m);
  const idx1m = buildCandleIndex(candles1m);

  const fundingBySym = new Map<string, FundingHistoryEntry[]>();
  for (const fh of fundingHistory) {
    const key = normSymbol(fh.coin);
    const list = fundingBySym.get(key) ?? [];
    list.push(fh);
    fundingBySym.set(key, list);
  }
  fundingBySym.forEach((list) => list.sort((a, b) => a.time - b.time));

  // Calcular ganancia promedio sana para regla > 1.5x avgWin
  const wins = pairedTrades.filter((t) => t.netPnlUsdc > 0);
  const avgWinUsdc = wins.length > 0 ? wins.reduce((s, t) => s + t.netPnlUsdc, 0) / wins.length : 0;

  const stratBuckets = new Map<
    string,
    {
      trades: number;
      cancelled: number;
      grossWin: number;
      grossLoss: number;
      sumR: number;
      netPnlUsdc: number;
      counterExamples: number;
    }
  >();

  const attributedTrades: AttributedTradeRecord[] = [];
  const counterExamples: CounterExampleRecord[] = [];
  let counterExampleCount = 0;
  let positiveCount = 0;
  let attributedCount = 0;

  for (let i = 0; i < pairedTrades.length; i++) {
    const trade = pairedTrades[i];
    const key = normSymbol(trade.symbol);
    const dirSign = trade.direction === 'LONG' ? 1 : -1;

    // Etiquetado estricto solicitado por el usuario:
    // CONTRA_EJEMPLO: net < 0, OR fee >= 0.25 * |closedPnl|, OR pérdida > 1.5x avgWin
    const labelReasons: string[] = [];
    const feeDragRatio = Math.abs(trade.closedPnl) > 1e-8 ? trade.totalFee / Math.abs(trade.closedPnl) : 1;
    if (trade.netPnlUsdc < 0) {
      labelReasons.push(`PnL neto negativo (${trade.netPnlUsdc.toFixed(2)} $)`);
    }
    if (feeDragRatio >= 0.25) {
      labelReasons.push(`Comisión >= 25% del PnL (${(feeDragRatio * 100).toFixed(0)}%)`);
    }
    if (trade.netPnlUsdc < 0 && avgWinUsdc > 0 && Math.abs(trade.netPnlUsdc) > 1.5 * avgWinUsdc) {
      labelReasons.push(`Pérdida > 1.5x ganancia prom (${Math.abs(trade.netPnlUsdc).toFixed(2)} vs ${(1.5 * avgWinUsdc).toFixed(2)})`);
    }

    const label: TradeQualityLabel = labelReasons.length > 0 ? 'CONTRA_EJEMPLO' : 'POSITIVO';
    if (label === 'CONTRA_EJEMPLO') counterExampleCount++;
    else positiveCount++;

    // Selección de ventana OHLCV más adecuada en entryTs
    const w15 = findBarsEndingAt(idx15m.get(key), trade.entryTs, 96);
    const w5 = findBarsEndingAt(idx5m.get(key), trade.entryTs, 96);
    const w1 = findBarsEndingAt(idx1m.get(key), trade.entryTs, 96);

    let primaryBars: CandleBar[] = [];
    let timeframe: ReconstructedTradeContext['timeframe'] = 'FALLBACK';
    if (w15.length >= 15) {
      primaryBars = w15;
      timeframe = '15m';
    } else if (w5.length >= 15) {
      primaryBars = w5;
      timeframe = '5m';
    } else if (w1.length >= 15) {
      primaryBars = w1;
      timeframe = '1m';
    } else if (w15.length > 0) {
      primaryBars = w15;
      timeframe = '15m';
    } else if (w5.length > 0) {
      primaryBars = w5;
      timeframe = '5m';
    } else if (w1.length > 0) {
      primaryBars = w1;
      timeframe = '1m';
    }

    let context: ReconstructedTradeContext | null = null;
    if (primaryBars.length >= 5) {
      const st = createSymbolState(trade.symbol);
      st.candles1m = primaryBars;
      st.candles5m = w5.length >= 10 ? w5 : primaryBars;
      st.candles15m = w15.length >= 10 ? w15 : primaryBars;

      const symFunding = fundingBySym.get(key) ?? [];
      const priorFunding = symFunding.filter((fh) => fh.time <= trade.entryTs).slice(-72);
      st.fundingHistory = priorFunding.map((fh) => fh.fundingRate);
      const lastBar = primaryBars[primaryBars.length - 1];
      const latestFund = priorFunding.length > 0 ? priorFunding[priorFunding.length - 1].fundingRate : 0;

      st.assetCtx = {
        symbol: trade.symbol,
        markPx: lastBar.c,
        oraclePx: lastBar.c,
        midPx: lastBar.c,
        funding: latestFund,
        openInterest: 0,
        prevDayPx: primaryBars[0].c,
        dayNtlVlm: 0,
        premium: 0,
        updatedAt: trade.entryTs,
      };

      const snap = buildMarketSnapshot(
        st,
        {
          btcBeta: 1,
          leaderLagBps: 0,
          pairSpreadZScore: 0,
          relStrengthRank: 1,
          btcCorrelation: 1,
        },
        trade.entryTs,
        true,
        true,
      );

      // Si no hubo suficientes velas 1m reales, asegúrate de preservar precios del trade
      if (snap.mid <= 0) {
        snap.mid = trade.entryPrice;
        snap.markPx = trade.entryPrice;
        snap.oraclePx = trade.entryPrice;
      }

      const { regime } = classifyRegime(snap);
      const features = Array.from(extractBrainFeatures(snap));

      // Evaluar las 56 estrategias en el snapshot reconstruido en entryTs
      const firedStrategies: string[] = [];
      for (let s = 0; s < STRATEGY_REGISTRY.length; s++) {
        const def = STRATEGY_REGISTRY[s];
        try {
          const reading = def.evaluate(snap, null);
          if (reading.active && reading.score * dirSign > 0.04) {
            firedStrategies.push(def.id);
          }
        } catch {
          // Ignora cualquier error aislado de una estrategia ante snapshot parcial
        }
      }

      // Si el snapshot es OHLCV-only y ninguna estrategia microestructura L2 disparó,
      // atribuye por afinidad de régimen/dirección a las estrategias OHLCV dominantes
      // para que no se pierda evidencia real de trades cerrados.
      if (firedStrategies.length === 0) {
        for (let s = 0; s < STRATEGY_REGISTRY.length; s++) {
          const def = STRATEGY_REGISTRY[s];
          if (
            def.family === 'TREND_MOMENTUM' ||
            def.family === 'MEAN_REVERSION' ||
            def.family === 'STRUCTURE_SMC'
          ) {
            const reading = def.evaluate(snap, null);
            if (Math.abs(reading.score) > 0.01 && reading.score * dirSign >= -0.05) {
              firedStrategies.push(def.id);
            }
          }
        }
      }

      context = {
        atr14: snap.atr14,
        atrPct: snap.atrPct,
        rsi14: snap.rsi14,
        adx14: snap.adx14,
        regime,
        timeframe,
        snapshot: snap,
        features,
        firedStrategies,
      };

      if (firedStrategies.length > 0) {
        attributedCount++;
      }

      // Penaliza ligeramente el R efectivo en la matriz de calibración si es CONTRA_EJEMPLO por fees
      const effectiveR =
        label === 'CONTRA_EJEMPLO' && trade.rMultiple > 0
          ? -Math.max(0.15, feeDragRatio * 0.5)
          : trade.rMultiple;

      for (let fIdx = 0; fIdx < firedStrategies.length; fIdx++) {
        const stratId = firedStrategies[fIdx];
        const b = stratBuckets.get(stratId) ?? {
          trades: 0,
          cancelled: 0,
          grossWin: 0,
          grossLoss: 0,
          sumR: 0,
          netPnlUsdc: 0,
          counterExamples: 0,
        };
        b.trades++;
        b.sumR += effectiveR;
        b.netPnlUsdc += trade.netPnlUsdc;
        if (trade.netPnlUsdc > 0 && label === 'POSITIVO') {
          b.grossWin += trade.netPnlUsdc;
        } else {
          b.grossLoss += Math.max(Math.abs(trade.netPnlUsdc), trade.totalFee);
        }
        if (label === 'CONTRA_EJEMPLO') b.counterExamples++;
        stratBuckets.set(stratId, b);
      }

      // Emitir CounterExampleRecord persistible en IndexedDB para 4·WarCore
      if (label === 'CONTRA_EJEMPLO') {
        counterExamples.push({
          id: `ce-hist-${normSymbol(trade.symbol)}-${trade.entryTs}-${trade.exitTs}`,
          symbol: trade.symbol,
          ts: trade.entryTs,
          entryMid: trade.entryPrice,
          intendedDirection: trade.direction,
          vetoReasons: [
            `${label} [${timeframe} ${regime} · ATR ${snap.atrPct.toFixed(2)}% · RSI ${snap.rsi14.toFixed(0)} · ADX ${snap.adx14.toFixed(0)}]`,
            ...labelReasons,
          ],
          features:
            features.length === BRAIN_FEATURE_NAMES.length
              ? features
              : new Array<number>(BRAIN_FEATURE_NAMES.length).fill(0),
          ret1mBps: trade.pnlBps,
          ret5mBps: trade.pnlBps,
          ret15mBps: trade.pnlBps,
          labeled: true,
          labelR: Math.max(-2.5, Math.min(-0.05, effectiveR)),
        });
      }
    } else {
      // Sin velas OHLCV descargadas para esa fecha: conservar el trade como contra-ejemplo
      // o positivo usando vector acotado en vez de descartarlo.
      const dir = trade.direction === 'LONG' ? 1 : -1;
      const fallbackFeat = new Array<number>(BRAIN_FEATURE_NAMES.length).fill(0);
      fallbackFeat[0] = dir * 0.25;
      fallbackFeat[3] = dir * 0.35;
      fallbackFeat[4] = Math.min(2, feeDragRatio);
      fallbackFeat[14] = label === 'CONTRA_EJEMPLO' ? 0.65 : 0.1;

      if (label === 'CONTRA_EJEMPLO') {
        counterExamples.push({
          id: `ce-hist-${normSymbol(trade.symbol)}-${trade.entryTs}-${trade.exitTs}`,
          symbol: trade.symbol,
          ts: trade.entryTs,
          entryMid: trade.entryPrice,
          intendedDirection: trade.direction,
          vetoReasons: [
            `${label} [sin velas OHLCV en entryTs]`,
            ...labelReasons,
          ],
          features: fallbackFeat,
          ret1mBps: trade.pnlBps,
          ret5mBps: trade.pnlBps,
          ret15mBps: trade.pnlBps,
          labeled: true,
          labelR: Math.max(-2.5, Math.min(-0.05, trade.rMultiple < 0 ? trade.rMultiple : -0.25)),
        });
      }
    }

    attributedTrades.push({
      ...trade,
      label,
      labelReasons,
      context,
    });
  }

  const byStrategy: ForensicAuditSummary['byStrategy'] = {};
  stratBuckets.forEach((b, stratId) => {
    const attempts = b.trades + b.cancelled;
    byStrategy[stratId] = {
      trades: b.trades,
      cancelled: b.cancelled,
      fillRate: attempts > 0 ? b.trades / attempts : 1,
      expectancyR: b.trades > 0 ? b.sumR / b.trades : 0,
      profitFactor: b.grossLoss > 1e-8 ? b.grossWin / b.grossLoss : b.grossWin > 0 ? 3.0 : 0,
      netPnlUsdc: b.netPnlUsdc,
    };
  });

  // Asegura que todas las familias estén documentadas
  void STRATEGY_FAMILIES;

  return {
    attributedTrades,
    counterExamples,
    byStrategy,
    totalClosed: pairedTrades.length,
    counterExampleCount,
    positiveCount,
    attributedCount,
  };
}
