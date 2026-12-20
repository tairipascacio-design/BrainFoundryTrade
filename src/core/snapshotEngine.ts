import type {
  AssetCtxData,
  BosChochState,
  CandleBar,
  L2BookSnapshot,
  MarketSnapshot,
  SessionTag,
  TradeTick,
} from './types.ts';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function safeDiv(num: number, den: number, fallback = 0): number {
  return Number.isFinite(den) && Math.abs(den) > 1e-12 ? num / den : fallback;
}

function computeEmaSeries(values: Float64Array, period: number): Float64Array {
  const n = values.length;
  const out = new Float64Array(n);
  if (n === 0) return out;
  const k = 2 / (period + 1);
  out[0] = values[0];
  for (let i = 1; i < n; i++) {
    out[i] = values[i] * k + out[i - 1] * (1 - k);
  }
  return out;
}

function computeRsiSeries(closes: Float64Array, period = 14): Float64Array {
  const n = closes.length;
  const out = new Float64Array(n);
  out.fill(50);
  if (n <= period) return out;

  let avgGain = 0;
  let avgLoss = 0;
  for (let i = 1; i <= period; i++) {
    const diff = closes[i] - closes[i - 1];
    if (diff > 0) avgGain += diff;
    else avgLoss += -diff;
  }
  avgGain /= period;
  avgLoss /= period;

  out[period] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);

  for (let i = period + 1; i < n; i++) {
    const diff = closes[i] - closes[i - 1];
    const gain = diff > 0 ? diff : 0;
    const loss = diff < 0 ? -diff : 0;
    avgGain = (avgGain * (period - 1) + gain) / period;
    avgLoss = (avgLoss * (period - 1) + loss) / period;
    out[i] = avgLoss === 0 ? 100 : 100 - 100 / (1 + avgGain / avgLoss);
  }
  return out;
}

function computeAtrAndAdx(
  highs: Float64Array,
  lows: Float64Array,
  closes: Float64Array,
  period = 14,
): { atrSeries: Float64Array; adx: number } {
  const n = closes.length;
  const atrSeries = new Float64Array(n);
  if (n < 2) {
    if (n === 1) atrSeries[0] = Math.max(0, highs[0] - lows[0]);
    return { atrSeries, adx: 0 };
  }

  const tr = new Float64Array(n);
  const plusDm = new Float64Array(n);
  const minusDm = new Float64Array(n);
  tr[0] = Math.max(0, highs[0] - lows[0]);

  for (let i = 1; i < n; i++) {
    const hl = highs[i] - lows[i];
    const hc = Math.abs(highs[i] - closes[i - 1]);
    const lc = Math.abs(lows[i] - closes[i - 1]);
    tr[i] = Math.max(hl, hc, lc);

    const upMove = highs[i] - highs[i - 1];
    const downMove = lows[i - 1] - lows[i];
    plusDm[i] = upMove > downMove && upMove > 0 ? upMove : 0;
    minusDm[i] = downMove > upMove && downMove > 0 ? downMove : 0;
  }

  // Wilder smoothing
  let trSum = 0;
  const initLen = Math.min(period, n);
  for (let i = 0; i < initLen; i++) trSum += tr[i];
  atrSeries[initLen - 1] = trSum / initLen;
  for (let i = 0; i < initLen - 1; i++) atrSeries[i] = atrSeries[initLen - 1];

  for (let i = initLen; i < n; i++) {
    atrSeries[i] = (atrSeries[i - 1] * (period - 1) + tr[i]) / period;
  }

  if (n <= period * 2) {
    return { atrSeries, adx: 20 };
  }

  let sTr = 0;
  let sPlus = 0;
  let sMinus = 0;
  for (let i = 1; i <= period; i++) {
    sTr += tr[i];
    sPlus += plusDm[i];
    sMinus += minusDm[i];
  }

  const dxValues: number[] = [];
  for (let i = period + 1; i < n; i++) {
    sTr = sTr - sTr / period + tr[i];
    sPlus = sPlus - sPlus / period + plusDm[i];
    sMinus = sMinus - sMinus / period + minusDm[i];
    if (sTr > 1e-12) {
      const plusDi = (100 * sPlus) / sTr;
      const minusDi = (100 * sMinus) / sTr;
      const diSum = plusDi + minusDi;
      dxValues.push(diSum > 1e-12 ? (100 * Math.abs(plusDi - minusDi)) / diSum : 0);
    }
  }

  if (dxValues.length === 0) return { atrSeries, adx: 0 };
  const seedCount = Math.min(period, dxValues.length);
  let adx = 0;
  for (let i = 0; i < seedCount; i++) adx += dxValues[i];
  adx /= seedCount;
  for (let i = seedCount; i < dxValues.length; i++) {
    adx = (adx * (period - 1) + dxValues[i]) / period;
  }

  return { atrSeries, adx: clamp(adx, 0, 100) };
}

function percentile(values: Float64Array, p: number): number {
  const n = values.length;
  if (n === 0) return 0;
  const copy = Array.from(values).sort((a, b) => a - b);
  const idx = clamp(Math.floor((n - 1) * p), 0, n - 1);
  return copy[idx];
}

function detectSessionTag(ts: number): SessionTag {
  const d = new Date(ts);
  const hour = d.getUTCHours();
  const min = d.getUTCMinutes();
  // Hyperliquid funding ejecuta cada hora en el minuto :00; ventana ±5m
  if (min >= 55 || min <= 4) {
    return 'FUNDING_WINDOW';
  }
  if (hour >= 0 && hour < 7) return 'ASIA';
  if (hour >= 7 && hour < 13) return 'LONDON';
  return 'NY';
}

function computeMarketProfile(
  bars: CandleBar[],
  binsCount = 28,
): { poc: number; vah: number; val: number; poorHigh: boolean; poorLow: boolean } {
  const slice = bars.length > 180 ? bars.slice(bars.length - 180) : bars;
  if (slice.length === 0) {
    return { poc: 0, vah: 0, val: 0, poorHigh: false, poorLow: false };
  }

  let minPx = Infinity;
  let maxPx = -Infinity;
  for (let i = 0; i < slice.length; i++) {
    if (slice[i].l < minPx) minPx = slice[i].l;
    if (slice[i].h > maxPx) maxPx = slice[i].h;
  }

  if (!Number.isFinite(minPx) || !Number.isFinite(maxPx) || maxPx <= minPx) {
    const px = slice[slice.length - 1].c;
    return { poc: px, vah: px, val: px, poorHigh: false, poorLow: false };
  }

  const step = (maxPx - minPx) / binsCount;
  const bins = new Float64Array(binsCount);
  let totalVol = 0;

  for (let i = 0; i < slice.length; i++) {
    const bar = slice[i];
    const tp = (bar.h + bar.l + bar.c) / 3;
    const idx = clamp(Math.floor((tp - minPx) / step), 0, binsCount - 1);
    const vol = Math.max(bar.v, 1e-6);
    bins[idx] += vol;
    totalVol += vol;
  }

  let pocIdx = 0;
  let maxBinVol = -1;
  for (let i = 0; i < binsCount; i++) {
    if (bins[i] > maxBinVol) {
      maxBinVol = bins[i];
      pocIdx = i;
    }
  }

  // Expansión de Value Area al 70% alrededor del POC
  let covered = bins[pocIdx];
  let lowIdx = pocIdx;
  let highIdx = pocIdx;
  const target = totalVol * 0.70;

  while (covered < target && (lowIdx > 0 || highIdx < binsCount - 1)) {
    const nextLow = lowIdx > 0 ? bins[lowIdx - 1] : -1;
    const nextHigh = highIdx < binsCount - 1 ? bins[highIdx + 1] : -1;
    if (nextHigh >= nextLow) {
      highIdx++;
      covered += Math.max(0, nextHigh);
    } else {
      lowIdx--;
      covered += Math.max(0, nextLow);
    }
  }

  const poc = minPx + (pocIdx + 0.5) * step;
  const vah = minPx + (highIdx + 1) * step;
  const val = minPx + lowIdx * step;

  // Poor high/low: múltiples velas tocando el mismo extremo dentro de 0.08 * rango sin rechazo limpio
  const tol = (maxPx - minPx) * 0.015;
  let highTouches = 0;
  let lowTouches = 0;
  for (let i = Math.max(0, slice.length - 48); i < slice.length; i++) {
    if (maxPx - slice[i].h <= tol) highTouches++;
    if (slice[i].l - minPx <= tol) lowTouches++;
  }

  return {
    poc,
    vah,
    val,
    poorHigh: highTouches >= 3,
    poorLow: lowTouches >= 3,
  };
}

function computeFvgAndOrderBlock(
  bars: CandleBar[],
  mid: number,
): { fvgBias: number; orderBlockDistBps: number } {
  const n = bars.length;
  if (n < 6 || mid <= 0) return { fvgBias: 0, orderBlockDistBps: 0 };

  let bullFvg = 0;
  let bearFvg = 0;
  const start = Math.max(2, n - 24);
  for (let i = start; i < n; i++) {
    const b0 = bars[i - 2];
    const b2 = bars[i];
    if (b2.l > b0.h) {
      bullFvg += safeDiv(b2.l - b0.h, mid) * 10000;
    } else if (b2.h < b0.l) {
      bearFvg += safeDiv(b0.l - b2.h, mid) * 10000;
    }
  }
  const fvgBias = clamp(safeDiv(bullFvg - bearFvg, Math.max(bullFvg + bearFvg, 12)), -1, 1);

  // Order block aproximado: última vela opuesta previa al mayor desplazamiento reciente
  let bestDisp = 0;
  let obDistBps = 0;
  const obStart = Math.max(1, n - 30);
  for (let i = obStart; i < n - 1; i++) {
    const prev = bars[i - 1];
    const next = bars[i];
    const body = Math.abs(next.c - next.o);
    if (body > bestDisp) {
      const opposite = (next.c > next.o && prev.c < prev.o) || (next.c < next.o && prev.c > prev.o);
      if (opposite) {
        bestDisp = body;
        const obMid = (prev.h + prev.l) / 2;
        obDistBps = safeDiv(mid - obMid, mid) * 10000;
      }
    }
  }

  return { fvgBias, orderBlockDistBps: obDistBps };
}

function detectSwingsAndStructure(bars: CandleBar[]): {
  swingHigh: number;
  swingLow: number;
  bosChochState: BosChochState;
} {
  const n = bars.length;
  if (n < 12) {
    const last = bars[n - 1];
    return {
      swingHigh: last ? last.h : 0,
      swingLow: last ? last.l : 0,
      bosChochState: 'NONE',
    };
  }

  const lookback = bars.slice(Math.max(0, n - 60), n - 1);
  let swingHigh = -Infinity;
  let swingLow = Infinity;
  let prevSwingHigh = -Infinity;
  let prevSwingLow = Infinity;

  for (let i = 2; i < lookback.length - 2; i++) {
    const h = lookback[i].h;
    const l = lookback[i].l;
    if (
      h >= lookback[i - 1].h &&
      h >= lookback[i - 2].h &&
      h >= lookback[i + 1].h &&
      h >= lookback[i + 2].h
    ) {
      prevSwingHigh = swingHigh;
      swingHigh = h;
    }
    if (
      l <= lookback[i - 1].l &&
      l <= lookback[i - 2].l &&
      l <= lookback[i + 1].l &&
      l <= lookback[i + 2].l
    ) {
      prevSwingLow = swingLow;
      swingLow = l;
    }
  }

  if (!Number.isFinite(swingHigh)) {
    swingHigh = Math.max(...lookback.map((b) => b.h));
  }
  if (!Number.isFinite(swingLow)) {
    swingLow = Math.min(...lookback.map((b) => b.l));
  }

  const lastClose = bars[n - 1].c;
  const uptrend = Number.isFinite(prevSwingHigh) && swingHigh > prevSwingHigh;
  const downtrend = Number.isFinite(prevSwingLow) && swingLow < prevSwingLow;

  let bosChochState: BosChochState = 'NONE';
  if (lastClose > swingHigh) {
    bosChochState = downtrend ? 'CHOCH_BULL' : 'BOS_BULL';
  } else if (lastClose < swingLow) {
    bosChochState = uptrend ? 'CHOCH_BEAR' : 'BOS_BEAR';
  }

  return { swingHigh, swingLow, bosChochState };
}

export interface CrossPerpMetrics {
  btcBeta: number;
  leaderLagBps: number;
  pairSpreadZScore: number;
  relStrengthRank: number;
  btcCorrelation: number;
}

export interface SymbolStateBuffers {
  symbol: string;
  candles1m: CandleBar[];
  candles5m: CandleBar[];
  candles15m: CandleBar[];
  book: L2BookSnapshot | null;
  prevBook: L2BookSnapshot | null;
  spoofEma: number;
  trades: TradeTick[];
  cvd: number;
  cvdHistory: Array<{ ts: number; cvd: number }>;
  oiHistory: Array<{ ts: number; oi: number }>;
  fundingHistory: number[];
  assetCtx: AssetCtxData | null;
  prevSnapshot: MarketSnapshot | null;
  lastClosed1mTs: number;
  lastClosed5mTs: number;
}

export function createSymbolState(symbol: string): SymbolStateBuffers {
  return {
    symbol,
    candles1m: [],
    candles5m: [],
    candles15m: [],
    book: null,
    prevBook: null,
    spoofEma: 0,
    trades: [],
    cvd: 0,
    cvdHistory: [],
    oiHistory: [],
    fundingHistory: [],
    assetCtx: null,
    prevSnapshot: null,
    lastClosed1mTs: 0,
    lastClosed5mTs: 0,
  };
}

export function updateSpoofTracking(state: SymbolStateBuffers, nextBook: L2BookSnapshot): void {
  const prev = state.book;
  state.prevBook = prev;
  state.book = nextBook;

  if (!prev || prev.bids.length < 5 || prev.asks.length < 5 || nextBook.bids.length < 5 || nextBook.asks.length < 5) {
    return;
  }

  // Detecta muros top-5 que desaparecen abruptamente sin ser cruzados por el precio
  const prevBidMax = Math.max(...prev.bids.slice(0, 5).map((l) => l.sz));
  const nextBidMax = Math.max(...nextBook.bids.slice(0, 5).map((l) => l.sz));
  const prevAskMax = Math.max(...prev.asks.slice(0, 5).map((l) => l.sz));
  const nextAskMax = Math.max(...nextBook.asks.slice(0, 5).map((l) => l.sz));

  const bidAvg = prev.bids.slice(0, 5).reduce((s, l) => s + l.sz, 0) / 5;
  const askAvg = prev.asks.slice(0, 5).reduce((s, l) => s + l.sz, 0) / 5;

  let pullSignal = 0;
  const midMoved = Math.abs(nextBook.bids[0].px - prev.bids[0].px);
  const spread = Math.max(nextBook.asks[0].px - nextBook.bids[0].px, 1e-9);

  if (bidAvg > 0 && prevBidMax / bidAvg > 2.2 && nextBidMax < prevBidMax * 0.55 && midMoved <= spread * 1.5) {
    pullSignal += 0.7;
  }
  if (askAvg > 0 && prevAskMax / askAvg > 2.2 && nextAskMax < prevAskMax * 0.55 && midMoved <= spread * 1.5) {
    pullSignal += 0.7;
  }

  state.spoofEma = clamp(state.spoofEma * 0.85 + Math.min(1, pullSignal) * 0.15, 0, 1);
}

export function ingestTrades(state: SymbolStateBuffers, incoming: TradeTick[], now: number): void {
  for (let i = 0; i < incoming.length; i++) {
    const t = incoming[i];
    state.trades.push(t);
    state.cvd += t.side === 'B' ? t.sz : -t.sz;
  }

  // Retiene últimos 180s de trades reales para velocidad y delta 1m
  const cutoff = now - 180_000;
  while (state.trades.length > 0 && state.trades[0].time < cutoff) {
    state.trades.shift();
  }
  if (state.trades.length > 2500) {
    state.trades.splice(0, state.trades.length - 2500);
  }

  state.cvdHistory.push({ ts: now, cvd: state.cvd });
  const cvdCutoff = now - 300_000;
  while (state.cvdHistory.length > 0 && state.cvdHistory[0].ts < cvdCutoff) {
    state.cvdHistory.shift();
  }
}

export function computeCrossPerpMetrics(
  target: SymbolStateBuffers,
  btc: SymbolStateBuffers | undefined,
  allStates: SymbolStateBuffers[],
): CrossPerpMetrics {
  const getReturnSeries = (bars: CandleBar[], maxLen = 60): Float64Array => {
    const start = Math.max(1, bars.length - maxLen);
    const len = Math.max(0, bars.length - start);
    const out = new Float64Array(len);
    for (let i = 0; i < len; i++) {
      const prev = bars[start + i - 1].c;
      const curr = bars[start + i].c;
      out[i] = safeDiv(curr - prev, prev);
    }
    return out;
  };

  const calcTotalRet = (bars: CandleBar[], lookback: number): number => {
    if (bars.length <= 1) return 0;
    const idx = Math.max(0, bars.length - 1 - lookback);
    return safeDiv(bars[bars.length - 1].c - bars[idx].c, bars[idx].c);
  };

  const ranked = allStates
    .map((s) => ({ symbol: s.symbol, ret: calcTotalRet(s.candles1m, 30) }))
    .sort((a, b) => b.ret - a.ret);
  const rankIdx = ranked.findIndex((r) => r.symbol === target.symbol);
  const relStrengthRank = rankIdx >= 0 ? rankIdx + 1 : ranked.length;

  if (!btc || target.symbol === 'BTC') {
    return {
      btcBeta: 1,
      leaderLagBps: 0,
      pairSpreadZScore: 0,
      relStrengthRank,
      btcCorrelation: 1,
    };
  }

  const rTarget = getReturnSeries(target.candles1m, 60);
  const rBtc = getReturnSeries(btc.candles1m, 60);
  const len = Math.min(rTarget.length, rBtc.length);
  if (len < 10) {
    return {
      btcBeta: 1,
      leaderLagBps: 0,
      pairSpreadZScore: 0,
      relStrengthRank,
      btcCorrelation: 0.75,
    };
  }

  let meanT = 0;
  let meanB = 0;
  for (let i = 0; i < len; i++) {
    meanT += rTarget[rTarget.length - len + i];
    meanB += rBtc[rBtc.length - len + i];
  }
  meanT /= len;
  meanB /= len;

  let cov = 0;
  let varT = 0;
  let varB = 0;
  for (let i = 0; i < len; i++) {
    const dt = rTarget[rTarget.length - len + i] - meanT;
    const db = rBtc[rBtc.length - len + i] - meanB;
    cov += dt * db;
    varT += dt * dt;
    varB += db * db;
  }

  const btcCorrelation = clamp(safeDiv(cov, Math.sqrt(varT * varB), 0), -1, 1);
  const btcBeta = clamp(safeDiv(cov, varB, 1), -3, 5);

  const btc5m = calcTotalRet(btc.candles1m, 5) * 10000;
  const tgt5m = calcTotalRet(target.candles1m, 5) * 10000;
  const leaderLagBps = btc5m * btcBeta - tgt5m;

  // Z-score del ratio precio target / BTC en últimos 60 bars
  const ratioLen = Math.min(target.candles1m.length, btc.candles1m.length, 60);
  let meanRatio = 0;
  const ratios = new Float64Array(ratioLen);
  for (let i = 0; i < ratioLen; i++) {
    const tBar = target.candles1m[target.candles1m.length - ratioLen + i];
    const bBar = btc.candles1m[btc.candles1m.length - ratioLen + i];
    const ratio = safeDiv(tBar.c, bBar.c, 0);
    ratios[i] = ratio;
    meanRatio += ratio;
  }
  meanRatio /= Math.max(1, ratioLen);
  let sq = 0;
  for (let i = 0; i < ratioLen; i++) {
    const d = ratios[i] - meanRatio;
    sq += d * d;
  }
  const stdRatio = Math.sqrt(sq / Math.max(1, ratioLen));
  const lastRatio = ratioLen > 0 ? ratios[ratioLen - 1] : meanRatio;
  const pairSpreadZScore = clamp(safeDiv(lastRatio - meanRatio, stdRatio, 0), -5, 5);

  return {
    btcBeta,
    leaderLagBps,
    pairSpreadZScore,
    relStrengthRank,
    btcCorrelation,
  };
}

export function buildMarketSnapshot(
  state: SymbolStateBuffers,
  cross: CrossPerpMetrics,
  now: number,
  candleClosed1m: boolean,
  candleClosed5m: boolean,
): MarketSnapshot {
  const c1 = state.candles1m;
  const c5 = state.candles5m;
  const c15 = state.candles15m;
  const n1 = c1.length;

  const closes1 = new Float64Array(n1);
  const highs1 = new Float64Array(n1);
  const lows1 = new Float64Array(n1);
  const vols1 = new Float64Array(n1);
  for (let i = 0; i < n1; i++) {
    closes1[i] = c1[i].c;
    highs1[i] = c1[i].h;
    lows1[i] = c1[i].l;
    vols1[i] = c1[i].v;
  }

  // L2 book primitives
  const bestBid = state.book?.bids[0]?.px ?? 0;
  const bestAsk = state.book?.asks[0]?.px ?? 0;
  const bookMid = bestBid > 0 && bestAsk > 0 ? (bestBid + bestAsk) / 2 : 0;
  const lastBar = n1 > 0 ? c1[n1 - 1] : null;
  const prevBar = n1 > 1 ? c1[n1 - 2] : lastBar;
  const mid =
    bookMid > 0
      ? bookMid
      : state.assetCtx?.midPx && state.assetCtx.midPx > 0
        ? state.assetCtx.midPx
        : lastBar?.c ?? 0;

  const markPx = state.assetCtx?.markPx && state.assetCtx.markPx > 0 ? state.assetCtx.markPx : mid;
  const oraclePx = state.assetCtx?.oraclePx && state.assetCtx.oraclePx > 0 ? state.assetCtx.oraclePx : markPx;
  const spreadBps = bestBid > 0 && bestAsk > 0 ? safeDiv(bestAsk - bestBid, mid) * 10000 : 0;
  const basisBps = oraclePx > 0 ? safeDiv(markPx - oraclePx, oraclePx) * 10000 : 0;

  const bidLevels5 = state.book?.bids.slice(0, 5) ?? [];
  const askLevels5 = state.book?.asks.slice(0, 5) ?? [];
  const bidDepth5 = bidLevels5.reduce((s, l) => s + l.sz, 0);
  const askDepth5 = askLevels5.reduce((s, l) => s + l.sz, 0);
  const totalDepth5 = bidDepth5 + askDepth5;
  const l2Imbalance = totalDepth5 > 0 ? clamp((bidDepth5 - askDepth5) / totalDepth5, -1, 1) : 0;

  const bidAvg5 = bidLevels5.length > 0 ? bidDepth5 / bidLevels5.length : 0;
  const askAvg5 = askLevels5.length > 0 ? askDepth5 / askLevels5.length : 0;
  const maxBid5 = bidLevels5.reduce((m, l) => (l.sz > m ? l.sz : m), 0);
  const maxAsk5 = askLevels5.reduce((m, l) => (l.sz > m ? l.sz : m), 0);
  const wallBidRatio = bidAvg5 > 0 ? maxBid5 / bidAvg5 : 0;
  const wallAskRatio = askAvg5 > 0 ? maxAsk5 / askAvg5 : 0;

  // Tape & flow primitives
  const cutoff60 = now - 60_000;
  const cutoff30 = now - 30_000;
  let buyVol60 = 0;
  let sellVol60 = 0;
  let tradeCount30 = 0;
  let largeAggVol60 = 0;
  const recentSizes: number[] = [];

  for (let i = state.trades.length - 1; i >= 0; i--) {
    const tr = state.trades[i];
    if (tr.time < cutoff60) break;
    if (tr.side === 'B') buyVol60 += tr.sz;
    else sellVol60 += tr.sz;
    recentSizes.push(tr.sz);
    if (tr.time >= cutoff30) tradeCount30++;
  }
  const totalVol60 = buyVol60 + sellVol60;
  const delta1m = buyVol60 - sellVol60;
  const aggressiveBuyRatio = totalVol60 > 0 ? buyVol60 / totalVol60 : 0.5;
  const tapeVelocity = tradeCount30 / 30;

  let cvdSlope = 0;
  if (state.cvdHistory.length >= 2) {
    const latest = state.cvdHistory[state.cvdHistory.length - 1];
    const targetTs = latest.ts - 60_000;
    let base = state.cvdHistory[0];
    for (let i = 0; i < state.cvdHistory.length; i++) {
      if (state.cvdHistory[i].ts <= targetTs) base = state.cvdHistory[i];
    }
    const dtSec = Math.max(1, (latest.ts - base.ts) / 1000);
    cvdSlope = (latest.cvd - base.cvd) / dtSec;
  }

  // EMAs / ATR / ADX / RSI
  const ema9Arr = computeEmaSeries(closes1, 9);
  const ema21Arr = computeEmaSeries(closes1, 21);
  const ema50Arr = computeEmaSeries(closes1, 50);
  const ema200Arr = computeEmaSeries(closes1, 200);
  const rsi14Arr = computeRsiSeries(closes1, 14);
  const { atrSeries, adx } = computeAtrAndAdx(highs1, lows1, closes1, 14);

  const lastIdx = Math.max(0, n1 - 1);
  const ema9 = n1 > 0 ? ema9Arr[lastIdx] : mid;
  const ema21 = n1 > 0 ? ema21Arr[lastIdx] : mid;
  const ema50 = n1 > 0 ? ema50Arr[lastIdx] : mid;
  const ema200 = n1 > 0 ? ema200Arr[lastIdx] : mid;
  const rsi14 = n1 > 0 ? rsi14Arr[lastIdx] : 50;
  const atr14 = n1 > 0 ? atrSeries[lastIdx] : mid * 0.001;
  const atrPct = mid > 0 ? (atr14 / mid) * 100 : 0;
  const atrP90Raw = atrSeries.length > 0 ? percentile(atrSeries, 0.90) : atr14;
  const atrP90 = mid > 0 ? (atrP90Raw / mid) * 100 : atrPct;

  // Bollinger (20, 2)
  const bbWindow = Math.min(20, n1);
  let bbMean = mid;
  let bbStd = 0;
  if (bbWindow > 0) {
    let sum = 0;
    for (let i = n1 - bbWindow; i < n1; i++) sum += closes1[i];
    bbMean = sum / bbWindow;
    let sq = 0;
    for (let i = n1 - bbWindow; i < n1; i++) {
      const d = closes1[i] - bbMean;
      sq += d * d;
    }
    bbStd = Math.sqrt(sq / bbWindow);
  }
  const bbUpper = bbMean + 2 * bbStd;
  const bbLower = bbMean - 2 * bbStd;
  const bbWidthPct = bbMean > 0 ? ((bbUpper - bbLower) / bbMean) * 100 : 0;

  // Keltner (EMA20 +- 1.5 * ATR14)
  const ema20 = ema21;
  const keltnerUpper = ema20 + 1.5 * atr14;
  const keltnerLower = ema20 - 1.5 * atr14;

  // Donchian 20 (excluye la vela en curso si hay > 20)
  const dStart = Math.max(0, n1 - 21);
  const dEnd = n1 > 1 ? n1 - 1 : n1;
  let donchianHigh20 = mid;
  let donchianLow20 = mid;
  if (dEnd > dStart) {
    donchianHigh20 = -Infinity;
    donchianLow20 = Infinity;
    for (let i = dStart; i < dEnd; i++) {
      if (highs1[i] > donchianHigh20) donchianHigh20 = highs1[i];
      if (lows1[i] < donchianLow20) donchianLow20 = lows1[i];
    }
  }

  // Swings & structure
  const { swingHigh, swingLow, bosChochState } = detectSwingsAndStructure(c1);
  const { fvgBias, orderBlockDistBps } = computeFvgAndOrderBlock(c1, mid);

  // PDH / PDL (aproximado desde velas 15m disponibles o 1m)
  const refForDay = c15.length >= 24 ? c15.slice(Math.max(0, c15.length - 96)) : c1;
  let pdh = mid;
  let pdl = mid;
  if (refForDay.length > 0) {
    pdh = Math.max(...refForDay.map((b) => b.h));
    pdl = Math.min(...refForDay.map((b) => b.l));
  }

  // VWAP intradía (sobre las velas del día UTC o últimas 240 velas 1m)
  const dayStartUtc = new Date(now);
  dayStartUtc.setUTCHours(0, 0, 0, 0);
  const dayStartMs = dayStartUtc.getTime();
  let vwapBars = c1.filter((b) => b.t >= dayStartMs);
  if (vwapBars.length < 15) {
    vwapBars = c1.slice(Math.max(0, n1 - 240));
  }
  let pvSum = 0;
  let vSum = 0;
  for (let i = 0; i < vwapBars.length; i++) {
    const b = vwapBars[i];
    const tp = (b.h + b.l + b.c) / 3;
    const vol = Math.max(b.v, 1e-8);
    pvSum += tp * vol;
    vSum += vol;
  }
  const vwap = vSum > 0 ? pvSum / vSum : mid;
  let vwVar = 0;
  for (let i = 0; i < vwapBars.length; i++) {
    const b = vwapBars[i];
    const tp = (b.h + b.l + b.c) / 3;
    const vol = Math.max(b.v, 1e-8);
    const d = tp - vwap;
    vwVar += vol * d * d;
  }
  const vwapStd1 = vSum > 0 ? Math.sqrt(vwVar / vSum) : Math.max(atr14, mid * 0.001);
  const vwapStd2 = vwapStd1 * 2;

  // Market Profile / AMT
  const profile = computeMarketProfile(c1);

  // Derivados HL
  const openInterest = state.assetCtx?.openInterest ?? 0;
  let oiDeltaPct = 0;
  if (openInterest > 0 && state.oiHistory.length >= 2) {
    const oldest = state.oiHistory[0].oi;
    if (oldest > 0) oiDeltaPct = ((openInterest - oldest) / oldest) * 100;
  }

  const fundingRate = state.assetCtx?.funding ?? 0;
  let fundingZScore = 0;
  if (state.fundingHistory.length >= 6) {
    const fArr = state.fundingHistory;
    const fMean = fArr.reduce((s, x) => s + x, 0) / fArr.length;
    const fVar = fArr.reduce((s, x) => s + (x - fMean) * (x - fMean), 0) / fArr.length;
    const fStd = Math.sqrt(fVar);
    fundingZScore = clamp(safeDiv(fundingRate - fMean, Math.max(fStd, 1e-6), 0), -5, 5);
  }

  // Score de cascada de liquidación: volumen/velocidad anómala + rango > 2.2 ATR + desequilibrio extremo
  if (recentSizes.length >= 5) {
    const avgSz = totalVol60 / recentSizes.length;
    for (let i = 0; i < recentSizes.length; i++) {
      if (recentSizes[i] > avgSz * 4) largeAggVol60 += recentSizes[i];
    }
  }
  const barRange = lastBar ? lastBar.h - lastBar.l : 0;
  const rangeRatio = atr14 > 0 ? barRange / atr14 : 0;
  const largeRatio = totalVol60 > 0 ? largeAggVol60 / totalVol60 : 0;
  const imbalanceExtreme = Math.abs(aggressiveBuyRatio - 0.5) * 2;
  const liqCascadeScore = clamp(
    0.45 * clamp((rangeRatio - 1.2) / 2.5, 0, 1) +
      0.30 * clamp(largeRatio * 1.4, 0, 1) +
      0.25 * clamp((imbalanceExtreme - 0.35) / 0.65, 0, 1),
    0,
    1,
  );

  // Indicadores 5m y 15m
  let ema9_5m = ema9;
  let ema21_5m = ema21;
  let rsi14_5m = rsi14;
  let atr14_5m = atr14;
  if (c5.length >= 15) {
    const cl5 = Float64Array.from(c5, (b) => b.c);
    const hi5 = Float64Array.from(c5, (b) => b.h);
    const lo5 = Float64Array.from(c5, (b) => b.l);
    const e9 = computeEmaSeries(cl5, 9);
    const e21 = computeEmaSeries(cl5, 21);
    const r5 = computeRsiSeries(cl5, 14);
    const a5 = computeAtrAndAdx(hi5, lo5, cl5, 14).atrSeries;
    ema9_5m = e9[e9.length - 1];
    ema21_5m = e21[e21.length - 1];
    rsi14_5m = r5[r5.length - 1];
    atr14_5m = a5[a5.length - 1];
  }

  let ema50_15m = ema50;
  if (c15.length >= 10) {
    const cl15 = Float64Array.from(c15, (b) => b.c);
    const e50 = computeEmaSeries(cl15, 50);
    ema50_15m = e50[e50.length - 1];
  }

  const return1mBps =
    prevBar && prevBar.c > 0 ? safeDiv(mid - prevBar.c, prevBar.c) * 10000 : 0;
  const bar5Ago = n1 > 5 ? c1[n1 - 6] : c1[0];
  const bar15Ago = n1 > 15 ? c1[n1 - 16] : c1[0];
  const return5mBps = bar5Ago && bar5Ago.c > 0 ? safeDiv(mid - bar5Ago.c, bar5Ago.c) * 10000 : 0;
  const return15mBps = bar15Ago && bar15Ago.c > 0 ? safeDiv(mid - bar15Ago.c, bar15Ago.c) * 10000 : 0;

  return {
    symbol: state.symbol,
    mid,
    markPx,
    oraclePx,
    spreadBps,
    basisBps,
    bidDepth5,
    askDepth5,
    l2Imbalance,
    wallBidRatio,
    wallAskRatio,
    spoofScore: state.spoofEma,

    cvd: state.cvd,
    cvdSlope,
    delta1m,
    tapeVelocity,
    aggressiveBuyRatio,

    atr14,
    atrPct,
    atrP90,
    adx14: adx,
    ema9,
    ema21,
    ema50,
    ema200,
    rsi14,
    bbUpper,
    bbLower,
    bbWidthPct,
    keltnerUpper,
    keltnerLower,
    donchianHigh20,
    donchianLow20,
    swingHigh,
    swingLow,
    pdh,
    pdl,
    fvgBias,
    orderBlockDistBps,
    bosChochState,

    vwap,
    vwapStd1,
    vwapStd2,
    poc: profile.poc,
    vah: profile.vah,
    val: profile.val,
    poorHigh: profile.poorHigh,
    poorLow: profile.poorLow,

    openInterest,
    oiDeltaPct,
    fundingRate,
    fundingZScore,
    liqCascadeScore,

    sessionTag: detectSessionTag(now),
    btcBeta: cross.btcBeta,
    leaderLagBps: cross.leaderLagBps,
    pairSpreadZScore: cross.pairSpreadZScore,
    relStrengthRank: cross.relStrengthRank,
    btcCorrelation: cross.btcCorrelation,

    lastClose1m: lastBar?.c ?? mid,
    lastOpen1m: lastBar?.o ?? mid,
    lastHigh1m: lastBar?.h ?? mid,
    lastLow1m: lastBar?.l ?? mid,
    lastVolume1m: lastBar?.v ?? 0,
    prevClose1m: prevBar?.c ?? mid,
    prevVolume1m: prevBar?.v ?? 0,
    ema9_5m,
    ema21_5m,
    ema50_15m,
    rsi14_5m,
    atr14_5m,
    return1mBps,
    return5mBps,
    return15mBps,
    barCount1m: n1,

    ts: now,
    candleClosed1m,
    candleClosed5m,
  };
}

// Vector fijo de 16 features normalizadas en [-2, +2] / [0, 1] para Meta-Labeler
export function extractBrainFeatures(snap: MarketSnapshot): Float64Array {
  const f = new Float64Array(16);
  const vwapZ = safeDiv(snap.mid - snap.vwap, Math.max(snap.vwapStd1, snap.mid * 0.0005), 0);
  const vaWidth = Math.max(snap.vah - snap.val, snap.mid * 0.0005);
  const vaPos = clamp(((snap.mid - snap.val) / vaWidth) * 2 - 1, -2, 2);
  const emaStack =
    snap.mid > 0
      ? clamp(((snap.ema9 - snap.ema21) / snap.mid) * 500 + ((snap.ema21 - snap.ema50) / snap.mid) * 250, -2, 2)
      : 0;

  f[0] = clamp(snap.l2Imbalance, -1, 1);
  f[1] = clamp(snap.spoofScore, 0, 1);
  f[2] = clamp(Math.tanh(snap.cvdSlope / Math.max(snap.lastVolume1m / 60, 0.01)), -1, 1);
  f[3] = clamp((snap.aggressiveBuyRatio - 0.5) * 2, -1, 1);
  f[4] = clamp(snap.spreadBps / 15, 0, 2);
  f[5] = clamp(snap.basisBps / 20, -2, 2);
  f[6] = clamp(safeDiv(snap.atrPct, Math.max(snap.atrP90, 0.05), 1), 0, 2);
  f[7] = clamp(snap.adx14 / 50, 0, 2);
  f[8] = emaStack;
  f[9] = clamp((snap.rsi14 - 50) / 25, -2, 2);
  f[10] = clamp(vwapZ / 2, -2, 2);
  f[11] = vaPos;
  f[12] = clamp(snap.oiDeltaPct / 2, -2, 2);
  f[13] = clamp(snap.fundingZScore / 3, -2, 2);
  f[14] = clamp(snap.liqCascadeScore, 0, 1);
  f[15] = clamp(snap.leaderLagBps / 25 - snap.pairSpreadZScore * 0.25, -2, 2);

  return f;
}
