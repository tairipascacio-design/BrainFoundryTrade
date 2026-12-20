import type { MarketSnapshot, StrategyDefinition, StrategyFamilyId, StrategyReading } from '../types.ts';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function safeDiv(num: number, den: number, fallback = 0): number {
  return Number.isFinite(den) && Math.abs(den) > 1e-12 ? num / den : fallback;
}

function mkReading(
  id: string,
  family: StrategyFamilyId,
  rawScore: number,
  rawConf: number,
  reason: string,
  threshold = 0.08,
): StrategyReading {
  const score = clamp(Number.isFinite(rawScore) ? rawScore : 0, -1, 1);
  const confidence = clamp(Number.isFinite(rawConf) ? rawConf : 0, 0, 1);
  return {
    id,
    family,
    score,
    confidence,
    active: Math.abs(score) >= threshold && confidence > 0.12,
    reason,
  };
}

function bpsDist(px: number, ref: number): number {
  return ref > 0 ? ((px - ref) / ref) * 10000 : 0;
}

function barRange(s: MarketSnapshot): number {
  return Math.max(s.lastHigh1m - s.lastLow1m, s.mid * 0.0001);
}

function upperWickRatio(s: MarketSnapshot): number {
  const r = barRange(s);
  return clamp((s.lastHigh1m - Math.max(s.lastOpen1m, s.lastClose1m)) / r, 0, 1);
}

function lowerWickRatio(s: MarketSnapshot): number {
  const r = barRange(s);
  return clamp((Math.min(s.lastOpen1m, s.lastClose1m) - s.lastLow1m) / r, 0, 1);
}

function bodyRatio(s: MarketSnapshot): number {
  return clamp(Math.abs(s.lastClose1m - s.lastOpen1m) / barRange(s), 0, 1);
}

function vwapZ(s: MarketSnapshot): number {
  return safeDiv(s.mid - s.vwap, Math.max(s.vwapStd1, s.mid * 0.0004), 0);
}

// ============================================================
// FAMILIA 1 — Order Flow & Microestructura L2 (10)
// ============================================================
const F1_ORDER_FLOW: StrategyDefinition[] = [
  {
    id: 'sweepUp',
    name: 'Sweep Up',
    family: 'ORDER_FLOW',
    description: 'Barrida agresiva alcista sobre liquidez ask con aceleración de tape.',
    defaultPriorWeight: 1.0,
    evaluate: (s) => {
      const agg = (s.aggressiveBuyRatio - 0.5) * 2;
      const push = s.return1mBps > 4 && s.tapeVelocity > 0.8 && agg > 0.25;
      const score = push ? clamp(0.45 * agg + 0.35 * Math.tanh(s.return1mBps / 15) + 0.2 * Math.tanh(s.tapeVelocity / 5), 0, 1) : 0;
      return mkReading('sweepUp', 'ORDER_FLOW', score, agg, push ? `Barrida ask (${(s.aggressiveBuyRatio * 100).toFixed(0)}% buy)` : 'Sin barrida alcista');
    },
  },
  {
    id: 'sweepDown',
    name: 'Sweep Down',
    family: 'ORDER_FLOW',
    description: 'Barrida agresiva bajista sobre liquidez bid con aceleración de tape.',
    defaultPriorWeight: 1.0,
    evaluate: (s) => {
      const aggSell = (0.5 - s.aggressiveBuyRatio) * 2;
      const push = s.return1mBps < -4 && s.tapeVelocity > 0.8 && aggSell > 0.25;
      const score = push ? -clamp(0.45 * aggSell + 0.35 * Math.tanh(-s.return1mBps / 15) + 0.2 * Math.tanh(s.tapeVelocity / 5), 0, 1) : 0;
      return mkReading('sweepDown', 'ORDER_FLOW', score, aggSell, push ? `Barrida bid (${((1 - s.aggressiveBuyRatio) * 100).toFixed(0)}% sell)` : 'Sin barrida bajista');
    },
  },
  {
    id: 'l2Absorption',
    name: 'L2 Absorption',
    family: 'ORDER_FLOW',
    description: 'Absorción pasiva: flujo agresivo fuerte sin desplazamiento equivalente del precio.',
    defaultPriorWeight: 1.15,
    evaluate: (s) => {
      const buyBias = (s.aggressiveBuyRatio - 0.5) * 2;
      const stalled = Math.abs(s.return1mBps) < Math.max(4, s.atrPct * 35);
      // Ventas agresivas absorbidas por bids = señal alcista; compras absorbidas = bajista
      const score = stalled && Math.abs(buyBias) > 0.28 ? clamp(-buyBias * (0.65 + 0.35 * Math.abs(s.l2Imbalance)), -1, 1) : 0;
      const conf = stalled ? Math.abs(buyBias) * 0.9 : 0;
      return mkReading('l2Absorption', 'ORDER_FLOW', score, conf, score > 0 ? 'Absorción en bid' : score < 0 ? 'Absorción en ask' : 'Sin absorción clara');
    },
  },
  {
    id: 'l2SpoofTrap',
    name: 'L2 Spoof Trap',
    family: 'ORDER_FLOW',
    description: 'Muros efímeros que se retiran; señala en contra de la dirección falsa del muro.',
    defaultPriorWeight: 0.95,
    evaluate: (s) => {
      if (s.spoofScore < 0.25) return mkReading('l2SpoofTrap', 'ORDER_FLOW', 0, 0, 'Libro limpio');
      const wallBias = clamp(s.wallBidRatio - s.wallAskRatio, -2, 2) / 2;
      const score = -wallBias * s.spoofScore;
      return mkReading('l2SpoofTrap', 'ORDER_FLOW', score, s.spoofScore, `Spoof ${Math.round(s.spoofScore * 100)}% vs muro`);
    },
  },
  {
    id: 'icebergReload',
    name: 'Iceberg Reload',
    family: 'ORDER_FLOW',
    description: 'Profundidad persistente top-5 recargando contra flujo agresivo sostenido.',
    defaultPriorWeight: 0.9,
    evaluate: (s) => {
      const ratio = safeDiv(s.bidDepth5, s.askDepth5, 1);
      const bidReload = ratio > 1.35 && s.aggressiveBuyRatio < 0.45 && s.return1mBps > -5;
      const askReload = ratio < 0.74 && s.aggressiveBuyRatio > 0.55 && s.return1mBps < 5;
      const score = bidReload ? clamp((ratio - 1) * 0.55, 0, 0.95) : askReload ? -clamp((1 / Math.max(ratio, 0.1) - 1) * 0.55, 0, 0.95) : 0;
      return mkReading('icebergReload', 'ORDER_FLOW', score, Math.abs(s.l2Imbalance), bidReload ? 'Recarga iceberg bid' : askReload ? 'Recarga iceberg ask' : 'Sin recarga');
    },
  },
  {
    id: 'cvdDivergence',
    name: 'CVD Divergence',
    family: 'ORDER_FLOW',
    description: 'Divergencia entre pendiente CVD y retorno reciente de precio.',
    defaultPriorWeight: 1.1,
    evaluate: (s) => {
      const normSlope = Math.tanh(s.cvdSlope / Math.max(s.lastVolume1m / 60, 0.01));
      const normRet = Math.tanh(s.return5mBps / 25);
      const div = normSlope - normRet;
      const active = Math.abs(div) > 0.45 && normSlope * normRet <= 0.05;
      const score = active ? clamp(div * 0.85, -1, 1) : 0;
      return mkReading('cvdDivergence', 'ORDER_FLOW', score, active ? clamp(Math.abs(div), 0, 1) : 0, active ? (score > 0 ? 'CVD acumula vs caída' : 'CVD distribuye vs subida') : 'CVD alineado');
    },
  },
  {
    id: 'deltaExhaustion',
    name: 'Delta Exhaustion',
    family: 'ORDER_FLOW',
    description: 'Delta 1m extremo seguido de mecha de rechazo contra el extremo.',
    defaultPriorWeight: 0.95,
    evaluate: (s) => {
      const aggBias = (s.aggressiveBuyRatio - 0.5) * 2;
      const bullExhaust = aggBias > 0.45 && upperWickRatio(s) > 0.45;
      const bearExhaust = aggBias < -0.45 && lowerWickRatio(s) > 0.45;
      const score = bullExhaust ? -clamp(0.55 * aggBias + 0.45 * upperWickRatio(s), 0, 1) : bearExhaust ? clamp(0.55 * -aggBias + 0.45 * lowerWickRatio(s), 0, 1) : 0;
      return mkReading('deltaExhaustion', 'ORDER_FLOW', score, Math.abs(score), bullExhaust ? 'Agotamiento comprador' : bearExhaust ? 'Agotamiento vendedor' : 'Sin agotamiento');
    },
  },
  {
    id: 'tapeAcceleration',
    name: 'Tape Acceleration',
    family: 'ORDER_FLOW',
    description: 'Incremento súbito en velocidad del tape alineado con desequilibrio de volumen.',
    defaultPriorWeight: 0.85,
    evaluate: (s) => {
      const velNorm = Math.tanh(s.tapeVelocity / 4);
      const agg = (s.aggressiveBuyRatio - 0.5) * 2;
      const score = velNorm > 0.35 ? clamp(velNorm * agg * 1.15, -1, 1) : 0;
      return mkReading('tapeAcceleration', 'ORDER_FLOW', score, velNorm, velNorm > 0.35 ? `Tape ${s.tapeVelocity.toFixed(1)} t/s` : 'Tape lento');
    },
  },
  {
    id: 'liquidationCascade',
    name: 'Liquidation Cascade',
    family: 'ORDER_FLOW',
    description: 'Detección de cascada forzada; favorece reversión tras pico extremo o precaución.',
    defaultPriorWeight: 1.0,
    evaluate: (s) => {
      if (s.liqCascadeScore < 0.45) return mkReading('liquidationCascade', 'ORDER_FLOW', 0, 0, 'Sin cascada');
      const dir = s.return1mBps >= 0 ? -1 : 1; // Fade de clímax de liquidación
      const wickConfirm = dir > 0 ? lowerWickRatio(s) : upperWickRatio(s);
      const score = dir * clamp(s.liqCascadeScore * (0.4 + 0.6 * wickConfirm), 0, 1);
      return mkReading('liquidationCascade', 'ORDER_FLOW', score, s.liqCascadeScore, `Cascada ${(s.liqCascadeScore * 100).toFixed(0)}%`);
    },
  },
  {
    id: 'stopHuntReversal',
    name: 'Stop Hunt Reversal',
    family: 'ORDER_FLOW',
    description: 'Barrida fuera de swingHigh/swingLow con mecha profunda y retorno al rango.',
    defaultPriorWeight: 1.1,
    evaluate: (s) => {
      const sweptLow = s.lastLow1m < s.swingLow && s.mid > s.swingLow && lowerWickRatio(s) > 0.42;
      const sweptHigh = s.lastHigh1m > s.swingHigh && s.mid < s.swingHigh && upperWickRatio(s) > 0.42;
      const score = sweptLow ? clamp(0.5 + 0.5 * lowerWickRatio(s), 0, 1) : sweptHigh ? -clamp(0.5 + 0.5 * upperWickRatio(s), 0, 1) : 0;
      return mkReading('stopHuntReversal', 'ORDER_FLOW', score, Math.abs(score), sweptLow ? 'Barrida de stops bajo swing' : sweptHigh ? 'Barrida de stops sobre swing' : 'Sin stop hunt');
    },
  },
];

// ============================================================
// FAMILIA 2 — Estructura, Liquidez & SMC/ICT (10)
// ============================================================
const F2_STRUCTURE_SMC: StrategyDefinition[] = [
  {
    id: 'bounce',
    name: 'Support Bounce',
    family: 'STRUCTURE_SMC',
    description: 'Rebote estructural sobre swingLow / VAL / EMA50 con mecha inferior.',
    defaultPriorWeight: 1.0,
    evaluate: (s) => {
      const nearLow = Math.abs(bpsDist(s.mid, s.swingLow)) < Math.max(12, s.atrPct * 110);
      const wick = lowerWickRatio(s);
      const score = nearLow && wick > 0.32 ? clamp(0.4 + 0.6 * wick, 0, 1) : 0;
      return mkReading('bounce', 'STRUCTURE_SMC', score, nearLow ? wick : 0, nearLow ? 'Rebote en soporte' : 'Lejos de soporte');
    },
  },
  {
    id: 'rejection',
    name: 'Resistance Rejection',
    family: 'STRUCTURE_SMC',
    description: 'Rechazo estructural en swingHigh / VAH con mecha superior pronunciada.',
    defaultPriorWeight: 1.0,
    evaluate: (s) => {
      const nearHigh = Math.abs(bpsDist(s.mid, s.swingHigh)) < Math.max(12, s.atrPct * 110);
      const wick = upperWickRatio(s);
      const score = nearHigh && wick > 0.32 ? -clamp(0.4 + 0.6 * wick, 0, 1) : 0;
      return mkReading('rejection', 'STRUCTURE_SMC', score, nearHigh ? wick : 0, nearHigh ? 'Rechazo en resistencia' : 'Lejos de resistencia');
    },
  },
  {
    id: 'breakoutRetest',
    name: 'Breakout Retest',
    family: 'STRUCTURE_SMC',
    description: 'Retesteo saludable de Donchian20 / swing tras ruptura estructural.',
    defaultPriorWeight: 1.05,
    evaluate: (s) => {
      const retestBull = s.mid >= s.donchianHigh20 && bpsDist(s.mid, s.donchianHigh20) < Math.max(18, s.atrPct * 150) && s.return1mBps >= 0;
      const retestBear = s.mid <= s.donchianLow20 && bpsDist(s.donchianLow20, s.mid) < Math.max(18, s.atrPct * 150) && s.return1mBps <= 0;
      const score = retestBull ? 0.72 : retestBear ? -0.72 : 0;
      return mkReading('breakoutRetest', 'STRUCTURE_SMC', score, Math.abs(score) * 0.9, retestBull ? 'Retesteo alcista' : retestBear ? 'Retesteo bajista' : 'Sin retesteo');
    },
  },
  {
    id: 'fakeoutBull',
    name: 'Fakeout Bull (Trampa)',
    family: 'STRUCTURE_SMC',
    description: 'Falsa ruptura sobre DonchianHigh/SwingHigh con reingreso bajista.',
    defaultPriorWeight: 1.05,
    evaluate: (s) => {
      const trap = s.lastHigh1m > s.donchianHigh20 && s.mid < s.donchianHigh20;
      const score = trap ? -clamp(0.55 + 0.45 * upperWickRatio(s), 0, 1) : 0;
      return mkReading('fakeoutBull', 'STRUCTURE_SMC', score, trap ? 0.8 : 0, trap ? 'Falsa ruptura alcista' : 'Sin fakeout alcista');
    },
  },
  {
    id: 'fakeoutBear',
    name: 'Fakeout Bear (Trampa)',
    family: 'STRUCTURE_SMC',
    description: 'Falsa ruptura bajo DonchianLow/SwingLow con recuperación alcista.',
    defaultPriorWeight: 1.05,
    evaluate: (s) => {
      const trap = s.lastLow1m < s.donchianLow20 && s.mid > s.donchianLow20;
      const score = trap ? clamp(0.55 + 0.45 * lowerWickRatio(s), 0, 1) : 0;
      return mkReading('fakeoutBear', 'STRUCTURE_SMC', score, trap ? 0.8 : 0, trap ? 'Falsa ruptura bajista' : 'Sin fakeout bajista');
    },
  },
  {
    id: 'bosChoch',
    name: 'BOS / CHOCH',
    family: 'STRUCTURE_SMC',
    description: 'Quiebre de estructura o cambio de carácter confirmado.',
    defaultPriorWeight: 1.15,
    evaluate: (s) => {
      if (s.bosChochState === 'BOS_BULL') return mkReading('bosChoch', 'STRUCTURE_SMC', 0.78, 0.82, 'BOS alcista');
      if (s.bosChochState === 'CHOCH_BULL') return mkReading('bosChoch', 'STRUCTURE_SMC', 0.92, 0.86, 'CHOCH alcista');
      if (s.bosChochState === 'BOS_BEAR') return mkReading('bosChoch', 'STRUCTURE_SMC', -0.78, 0.82, 'BOS bajista');
      if (s.bosChochState === 'CHOCH_BEAR') return mkReading('bosChoch', 'STRUCTURE_SMC', -0.92, 0.86, 'CHOCH bajista');
      return mkReading('bosChoch', 'STRUCTURE_SMC', 0, 0, 'Estructura neutral');
    },
  },
  {
    id: 'orderBlockRetest',
    name: 'Order Block Retest',
    family: 'STRUCTURE_SMC',
    description: 'Aproximación al bloque de órdenes institucional reciente.',
    defaultPriorWeight: 1.0,
    evaluate: (s) => {
      const dist = Math.abs(s.orderBlockDistBps);
      const near = dist > 0.5 && dist < Math.max(15, s.atrPct * 120);
      const score = near ? (s.orderBlockDistBps > 0 ? 0.65 : -0.65) : 0;
      return mkReading('orderBlockRetest', 'STRUCTURE_SMC', score, near ? clamp(1 - dist / 40, 0.3, 0.9) : 0, near ? `OB a ${s.orderBlockDistBps.toFixed(1)} bps` : 'Lejos de OB');
    },
  },
  {
    id: 'fvgFill',
    name: 'FVG Fill',
    family: 'STRUCTURE_SMC',
    description: 'Sesgo de Fair Value Gaps abiertos sin mitigar.',
    defaultPriorWeight: 0.95,
    evaluate: (s) => {
      const score = Math.abs(s.fvgBias) > 0.15 ? clamp(s.fvgBias * 0.85, -1, 1) : 0;
      return mkReading('fvgFill', 'STRUCTURE_SMC', score, Math.abs(s.fvgBias), `FVG bias ${s.fvgBias.toFixed(2)}`);
    },
  },
  {
    id: 'breakerBlock',
    name: 'Breaker Block',
    family: 'STRUCTURE_SMC',
    description: 'Inversión de zona OB fallida tras cambio de carácter estructural.',
    defaultPriorWeight: 0.9,
    evaluate: (s) => {
      const isChoch = s.bosChochState === 'CHOCH_BULL' || s.bosChochState === 'CHOCH_BEAR';
      const near = Math.abs(s.orderBlockDistBps) < 25;
      if (!isChoch || !near) return mkReading('breakerBlock', 'STRUCTURE_SMC', 0, 0, 'Sin breaker activo');
      const score = s.bosChochState === 'CHOCH_BULL' ? 0.72 : -0.72;
      return mkReading('breakerBlock', 'STRUCTURE_SMC', score, 0.74, `Breaker ${s.bosChochState}`);
    },
  },
  {
    id: 'pdhPdlSweep',
    name: 'PDH / PDL Sweep',
    family: 'STRUCTURE_SMC',
    description: 'Barrida del máximo o mínimo previo diario con reversión inmediata.',
    defaultPriorWeight: 1.1,
    evaluate: (s) => {
      const sweptPdh = s.lastHigh1m >= s.pdh && s.mid < s.pdh && s.pdh > 0;
      const sweptPdl = s.lastLow1m <= s.pdl && s.mid > s.pdl && s.pdl > 0;
      const score = sweptPdh ? -0.88 : sweptPdl ? 0.88 : 0;
      return mkReading('pdhPdlSweep', 'STRUCTURE_SMC', score, sweptPdh || sweptPdl ? 0.85 : 0, sweptPdh ? 'Barrida de PDH' : sweptPdl ? 'Barrida de PDL' : 'Dentro de rango diario');
    },
  },
];

// ============================================================
// FAMILIA 3 — Wyckoff & Market Profile AMT (6)
// ============================================================
const F3_WYCKOFF_AMT: StrategyDefinition[] = [
  {
    id: 'wyckoffSpring',
    name: 'Wyckoff Spring',
    family: 'WYCKOFF_AMT',
    description: 'Sacudida bajo VAL/swingLow con recuperación rápida y compra agresiva.',
    defaultPriorWeight: 1.15,
    evaluate: (s) => {
      const cond = s.lastLow1m < s.val && s.mid > s.val && s.aggressiveBuyRatio > 0.52;
      const score = cond ? clamp(0.6 + 0.4 * lowerWickRatio(s), 0, 1) : 0;
      return mkReading('wyckoffSpring', 'WYCKOFF_AMT', score, cond ? 0.82 : 0, cond ? 'Spring sobre VAL' : 'Sin spring');
    },
  },
  {
    id: 'wyckoffUpthrust',
    name: 'Wyckoff Upthrust',
    family: 'WYCKOFF_AMT',
    description: 'Falso empuje sobre VAH/swingHigh con reingreso y presión vendedora.',
    defaultPriorWeight: 1.15,
    evaluate: (s) => {
      const cond = s.lastHigh1m > s.vah && s.mid < s.vah && s.aggressiveBuyRatio < 0.48;
      const score = cond ? -clamp(0.6 + 0.4 * upperWickRatio(s), 0, 1) : 0;
      return mkReading('wyckoffUpthrust', 'WYCKOFF_AMT', score, cond ? 0.82 : 0, cond ? 'Upthrust bajo VAH' : 'Sin upthrust');
    },
  },
  {
    id: 'pocMagnet',
    name: 'POC Magnet',
    family: 'WYCKOFF_AMT',
    description: 'Atracción magnética hacia el Point of Control en contextos de rango.',
    defaultPriorWeight: 0.9,
    evaluate: (s) => {
      const distBps = bpsDist(s.mid, s.poc);
      const isRange = s.adx14 < 25;
      const active = isRange && Math.abs(distBps) > 8 && Math.abs(distBps) < 85;
      const score = active ? -clamp(Math.tanh(distBps / 40), -0.85, 0.85) : 0;
      return mkReading('pocMagnet', 'WYCKOFF_AMT', score, active ? 0.68 : 0, active ? `POC a ${(-distBps).toFixed(1)} bps` : 'En POC / tendencia');
    },
  },
  {
    id: 'vahValFade',
    name: 'VAH / VAL Fade',
    family: 'WYCKOFF_AMT',
    description: 'Reversión en bordes de Value Area cuando ADX confirma equilibrio.',
    defaultPriorWeight: 1.0,
    evaluate: (s) => {
      if (s.adx14 > 26 || s.vah <= s.val) return mkReading('vahValFade', 'WYCKOFF_AMT', 0, 0, 'Fuera de régimen AMT');
      const pos = (s.mid - s.val) / (s.vah - s.val);
      const score = pos > 0.92 ? -0.75 : pos < 0.08 ? 0.75 : 0;
      return mkReading('vahValFade', 'WYCKOFF_AMT', score, Math.abs(score) * 0.85, pos > 0.92 ? 'Fade en VAH' : pos < 0.08 ? 'Fade en VAL' : 'Dentro de VA');
    },
  },
  {
    id: 'valueAreaBreakout',
    name: 'Value Area Breakout',
    family: 'WYCKOFF_AMT',
    description: 'Aceptación fuera de VAH/VAL respaldada por ADX y volumen.',
    defaultPriorWeight: 1.05,
    evaluate: (s) => {
      const bull = s.mid > s.vah && s.adx14 > 22 && s.aggressiveBuyRatio > 0.54;
      const bear = s.mid < s.val && s.adx14 > 22 && s.aggressiveBuyRatio < 0.46;
      const score = bull ? 0.8 : bear ? -0.8 : 0;
      return mkReading('valueAreaBreakout', 'WYCKOFF_AMT', score, Math.abs(score) * 0.88, bull ? 'Aceptación sobre VAH' : bear ? 'Aceptación bajo VAL' : 'Sin aceptación externa');
    },
  },
  {
    id: 'poorHighLowRepair',
    name: 'Poor High/Low Repair',
    family: 'WYCKOFF_AMT',
    description: 'Extremos imperfectos (poor high/low) suelen ser reparados por la subasta.',
    defaultPriorWeight: 0.85,
    evaluate: (s) => {
      if (s.poorHigh && !s.poorLow) return mkReading('poorHighLowRepair', 'WYCKOFF_AMT', 0.52, 0.58, 'Poor high pendiente de reparación');
      if (s.poorLow && !s.poorHigh) return mkReading('poorHighLowRepair', 'WYCKOFF_AMT', -0.52, 0.58, 'Poor low pendiente de reparación');
      return mkReading('poorHighLowRepair', 'WYCKOFF_AMT', 0, 0, 'Extremos balanceados');
    },
  },
];

// ============================================================
// FAMILIA 4 — Tendencia, Momentum & Volatilidad (8)
// ============================================================
const F4_TREND_MOMENTUM: StrategyDefinition[] = [
  {
    id: 'trendPullback',
    name: 'Trend Pullback',
    family: 'TREND_MOMENTUM',
    description: 'Retroceso ordenado a EMA21 dentro de tendencia alineada EMA9/EMA21/EMA50.',
    defaultPriorWeight: 1.15,
    evaluate: (s) => {
      const bullTrend = s.ema9 > s.ema21 && s.ema21 > s.ema50;
      const bearTrend = s.ema9 < s.ema21 && s.ema21 < s.ema50;
      const distEma21 = Math.abs(bpsDist(s.mid, s.ema21));
      const near = distEma21 < Math.max(14, s.atrPct * 120);
      const score = bullTrend && near ? 0.78 : bearTrend && near ? -0.78 : 0;
      return mkReading('trendPullback', 'TREND_MOMENTUM', score, near && (bullTrend || bearTrend) ? 0.8 : 0, score > 0 ? 'Pullback alcista EMA21' : score < 0 ? 'Pullback bajista EMA21' : 'Sin pullback');
    },
  },
  {
    id: 'emaRibbonExpansion',
    name: 'EMA Ribbon Expansion',
    family: 'TREND_MOMENTUM',
    description: 'Expansión armónica de la cinta EMA9 > EMA21 > EMA50 > EMA200.',
    defaultPriorWeight: 1.05,
    evaluate: (s) => {
      const bull = s.ema9 > s.ema21 && s.ema21 > s.ema50 && s.ema50 >= s.ema200;
      const bear = s.ema9 < s.ema21 && s.ema21 < s.ema50 && s.ema50 <= s.ema200;
      const spread = safeDiv(s.ema9 - s.ema50, s.mid) * 10000;
      const score = bull ? clamp(Math.tanh(spread / 30), 0.2, 0.95) : bear ? -clamp(Math.tanh(-spread / 30), 0.2, 0.95) : 0;
      return mkReading('emaRibbonExpansion', 'TREND_MOMENTUM', score, bull || bear ? clamp(s.adx14 / 40, 0.3, 0.95) : 0, bull ? 'Cinta alcista' : bear ? 'Cinta bajista' : 'Cinta comprimida');
    },
  },
  {
    id: 'vwapTrendContinuation',
    name: 'VWAP Trend Continuation',
    family: 'TREND_MOMENTUM',
    description: 'Continuación de impulso cuando precio sostiene lado dominante del VWAP.',
    defaultPriorWeight: 1.0,
    evaluate: (s) => {
      const z = vwapZ(s);
      const bull = z > 0.3 && z < 1.8 && s.ema9_5m > s.ema21_5m;
      const bear = z < -0.3 && z > -1.8 && s.ema9_5m < s.ema21_5m;
      const score = bull ? 0.68 : bear ? -0.68 : 0;
      return mkReading('vwapTrendContinuation', 'TREND_MOMENTUM', score, bull || bear ? 0.72 : 0, `VWAP z=${z.toFixed(2)}`);
    },
  },
  {
    id: 'volatilitySqueeze',
    name: 'Volatility Squeeze',
    family: 'TREND_MOMENTUM',
    description: 'Compresión de Bollinger dentro de Keltner liberando energía direccional.',
    defaultPriorWeight: 1.1,
    evaluate: (s) => {
      const inside = s.bbUpper < s.keltnerUpper && s.bbLower > s.keltnerLower;
      if (!inside) return mkReading('volatilitySqueeze', 'TREND_MOMENTUM', 0, 0, 'Sin squeeze');
      const bias = Math.tanh((s.return5mBps + (s.ema9 - s.ema21) / Math.max(s.mid, 1) * 10000) / 20);
      return mkReading('volatilitySqueeze', 'TREND_MOMENTUM', bias * 0.75, 0.76, `Squeeze BB/KC (${s.bbWidthPct.toFixed(2)}%)`);
    },
  },
  {
    id: 'donchianBreakout',
    name: 'Donchian Breakout',
    family: 'TREND_MOMENTUM',
    description: 'Ruptura de canal Donchian 20 periodos con cuerpo sólido.',
    defaultPriorWeight: 1.0,
    evaluate: (s) => {
      const bull = s.mid > s.donchianHigh20 && bodyRatio(s) > 0.45;
      const bear = s.mid < s.donchianLow20 && bodyRatio(s) > 0.45;
      const score = bull ? 0.82 : bear ? -0.82 : 0;
      return mkReading('donchianBreakout', 'TREND_MOMENTUM', score, bull || bear ? 0.78 : 0, bull ? 'Ruptura Donchian arriba' : bear ? 'Ruptura Donchian abajo' : 'Dentro de Donchian');
    },
  },
  {
    id: 'openingRangeBreakout',
    name: 'Opening Range Breakout',
    family: 'TREND_MOMENTUM',
    description: 'Ruptura de rango de apertura de sesión Londres/NY con confirmación de flujo.',
    defaultPriorWeight: 0.9,
    evaluate: (s) => {
      const activeSession = s.sessionTag === 'LONDON' || s.sessionTag === 'NY';
      if (!activeSession) return mkReading('openingRangeBreakout', 'TREND_MOMENTUM', 0, 0, 'Fuera de apertura principal');
      const bull = s.mid > s.vah && s.return15mBps > 15;
      const bear = s.mid < s.val && s.return15mBps < -15;
      const score = bull ? 0.74 : bear ? -0.74 : 0;
      return mkReading('openingRangeBreakout', 'TREND_MOMENTUM', score, bull || bear ? 0.7 : 0, `ORB ${s.sessionTag}`);
    },
  },
  {
    id: 'atrExpansionBreak',
    name: 'ATR Expansion Break',
    family: 'TREND_MOMENTUM',
    description: 'Expansión de rango de vela > 1.5x ATR en dirección del impulso.',
    defaultPriorWeight: 0.95,
    evaluate: (s) => {
      const exp = s.atr14 > 0 ? barRange(s) / s.atr14 : 0;
      if (exp < 1.45 || bodyRatio(s) < 0.5) return mkReading('atrExpansionBreak', 'TREND_MOMENTUM', 0, 0, 'Sin expansión ATR');
      const dir = s.lastClose1m >= s.lastOpen1m ? 1 : -1;
      const score = dir * clamp((exp - 1.0) * 0.55, 0.25, 0.95);
      return mkReading('atrExpansionBreak', 'TREND_MOMENTUM', score, clamp(exp / 3, 0.3, 0.9), `Expansión ${exp.toFixed(2)}x ATR`);
    },
  },
  {
    id: 'momentumContinuation',
    name: 'Momentum Continuation',
    family: 'TREND_MOMENTUM',
    description: 'Continuación multi-horizonte (1m, 5m, 15m) alineada con ADX.',
    defaultPriorWeight: 1.05,
    evaluate: (s) => {
      const sameSign =
        (s.return1mBps > 0 && s.return5mBps > 0 && s.return15mBps > 0) ||
        (s.return1mBps < 0 && s.return5mBps < 0 && s.return15mBps < 0);
      if (!sameSign || s.adx14 < 18) return mkReading('momentumContinuation', 'TREND_MOMENTUM', 0, 0, 'Horizontes desalineados');
      const sign = s.return5mBps >= 0 ? 1 : -1;
      const strength = clamp(Math.tanh(Math.abs(s.return5mBps) / 25) * (s.adx14 / 35), 0.25, 1);
      return mkReading('momentumContinuation', 'TREND_MOMENTUM', sign * strength, clamp(s.adx14 / 45, 0.35, 0.95), `Momentum ${sign > 0 ? '+' : '-'}${Math.abs(s.return5mBps).toFixed(1)} bps`);
    },
  },
];

// ============================================================
// FAMILIA 5 — Reversión a la Media & Rango (7)
// ============================================================
const F5_MEAN_REVERSION: StrategyDefinition[] = [
  {
    id: 'vwapMeanReversion',
    name: 'VWAP Mean Reversion',
    family: 'MEAN_REVERSION',
    description: 'Regreso al VWAP cuando el precio se estira > 1.6 desviaciones en baja tendencia.',
    defaultPriorWeight: 1.1,
    evaluate: (s) => {
      const z = vwapZ(s);
      const active = Math.abs(z) > 1.5 && s.adx14 < 30;
      const score = active ? -clamp(Math.tanh((Math.abs(z) - 0.8) / 1.4) * Math.sign(z), -1, 1) : 0;
      return mkReading('vwapMeanReversion', 'MEAN_REVERSION', score, active ? clamp(Math.abs(z) / 3, 0.3, 0.9) : 0, `VWAP z=${z.toFixed(2)}`);
    },
  },
  {
    id: 'vwapBandsFade',
    name: 'VWAP Bands Fade',
    family: 'MEAN_REVERSION',
    description: 'Fade táctico en bandas ±2σ del VWAP.',
    defaultPriorWeight: 1.0,
    evaluate: (s) => {
      const z = vwapZ(s);
      const score = z >= 1.95 ? -0.85 : z <= -1.95 ? 0.85 : 0;
      return mkReading('vwapBandsFade', 'MEAN_REVERSION', score, Math.abs(score) * 0.85, Math.abs(z) >= 1.95 ? `Banda 2σ VWAP (${z.toFixed(2)})` : 'Dentro de ±2σ');
    },
  },
  {
    id: 'zScoreFade',
    name: 'Z-Score Fade',
    family: 'MEAN_REVERSION',
    description: 'Sobreextensión estadística de retorno 5m respecto a ATR.',
    defaultPriorWeight: 0.95,
    evaluate: (s) => {
      const atrBps = Math.max(s.atrPct * 100, 4);
      const z = s.return5mBps / (atrBps * Math.sqrt(5));
      const score = Math.abs(z) > 1.8 && s.adx14 < 28 ? -clamp(Math.sign(z) * (Math.abs(z) - 1.0) * 0.6, -0.95, 0.95) : 0;
      return mkReading('zScoreFade', 'MEAN_REVERSION', score, Math.abs(score) * 0.82, `Ret Z=${z.toFixed(2)}`);
    },
  },
  {
    id: 'rsiDivergence',
    name: 'RSI Divergence',
    family: 'MEAN_REVERSION',
    description: 'Sobrecompra/sobreventa RSI14 con desaceleración de retorno 1m.',
    defaultPriorWeight: 0.95,
    evaluate: (s) => {
      const ob = s.rsi14 > 70 && s.return1mBps < 2;
      const os = s.rsi14 < 30 && s.return1mBps > -2;
      const score = ob ? -clamp((s.rsi14 - 65) / 25, 0.3, 0.92) : os ? clamp((35 - s.rsi14) / 25, 0.3, 0.92) : 0;
      return mkReading('rsiDivergence', 'MEAN_REVERSION', score, Math.abs(score) * 0.8, `RSI14=${s.rsi14.toFixed(1)}`);
    },
  },
  {
    id: 'bollingerReentry',
    name: 'Bollinger Re-Entry',
    family: 'MEAN_REVERSION',
    description: 'Vela previa fuera de banda Bollinger y reingreso actual al canal.',
    defaultPriorWeight: 1.0,
    evaluate: (s) => {
      const reentryBear = s.lastHigh1m > s.bbUpper && s.mid < s.bbUpper;
      const reentryBull = s.lastLow1m < s.bbLower && s.mid > s.bbLower;
      const score = reentryBear ? -0.76 : reentryBull ? 0.76 : 0;
      return mkReading('bollingerReentry', 'MEAN_REVERSION', score, reentryBear || reentryBull ? 0.78 : 0, reentryBear ? 'Reingreso BB sup' : reentryBull ? 'Reingreso BB inf' : 'En canal BB');
    },
  },
  {
    id: 'adaptiveGrid',
    name: 'Adaptive Grid Bias',
    family: 'MEAN_REVERSION',
    description: 'Sesgo de malla adaptativa en rango estrecho (ADX < 20).',
    defaultPriorWeight: 0.85,
    evaluate: (s) => {
      if (s.adx14 >= 22 || s.donchianHigh20 <= s.donchianLow20) return mkReading('adaptiveGrid', 'MEAN_REVERSION', 0, 0, 'Mercado tendencial');
      const pos = clamp((s.mid - s.donchianLow20) / (s.donchianHigh20 - s.donchianLow20), 0, 1);
      const score = (0.5 - pos) * 1.4;
      return mkReading('adaptiveGrid', 'MEAN_REVERSION', score, clamp(1 - s.adx14 / 30, 0.25, 0.85), `Posición rango ${(pos * 100).toFixed(0)}%`);
    },
  },
  {
    id: 'rangeChannelPingPong',
    name: 'Range Channel Ping-Pong',
    family: 'MEAN_REVERSION',
    description: 'Rebote bidireccional dentro de canal de swings en régimen lateral.',
    defaultPriorWeight: 0.9,
    evaluate: (s) => {
      if (s.adx14 >= 24 || s.swingHigh <= s.swingLow) return mkReading('rangeChannelPingPong', 'MEAN_REVERSION', 0, 0, 'Sin canal lateral');
      const pos = clamp((s.mid - s.swingLow) / (s.swingHigh - s.swingLow), 0, 1);
      const score = pos > 0.82 ? -0.72 : pos < 0.18 ? 0.72 : 0;
      return mkReading('rangeChannelPingPong', 'MEAN_REVERSION', score, Math.abs(score) * 0.75, `Canal swing ${(pos * 100).toFixed(0)}%`);
    },
  },
];

// ============================================================
// FAMILIA 6 — Derivados & Perpetuos HL (7)
// ============================================================
const F6_DERIVATIVES_HL: StrategyDefinition[] = [
  {
    id: 'fundingExtremeFade',
    name: 'Funding Extreme Fade',
    family: 'DERIVATIVES_HL',
    description: 'Contra-posicionamiento ante funding Z-score extremo saturado.',
    defaultPriorWeight: 1.15,
    evaluate: (s) => {
      if (Math.abs(s.fundingZScore) < 1.8) return mkReading('fundingExtremeFade', 'DERIVATIVES_HL', 0, 0, `Funding Z=${s.fundingZScore.toFixed(2)}`);
      const score = -clamp(Math.sign(s.fundingZScore) * (Math.abs(s.fundingZScore) - 1.1) * 0.48, -1, 1);
      return mkReading('fundingExtremeFade', 'DERIVATIVES_HL', score, clamp(Math.abs(s.fundingZScore) / 3.5, 0.35, 0.95), `Funding Z extremo (${s.fundingZScore.toFixed(2)})`);
    },
  },
  {
    id: 'fundingCarryHarvest',
    name: 'Funding Carry Harvest',
    family: 'DERIVATIVES_HL',
    description: 'Sesgo suave a cobrar funding favorable en entornos de rango estable.',
    defaultPriorWeight: 0.75,
    evaluate: (s) => {
      const rateBps = s.fundingRate * 10000;
      const stable = s.adx14 < 24 && Math.abs(rateBps) > 0.8;
      const score = stable ? -clamp(Math.tanh(rateBps / 3.5), -0.65, 0.65) : 0;
      return mkReading('fundingCarryHarvest', 'DERIVATIVES_HL', score, stable ? 0.55 : 0, `Funding ${rateBps.toFixed(2)} bps/h`);
    },
  },
  {
    id: 'oiTrapReversal',
    name: 'OI Trap Reversal',
    family: 'DERIVATIVES_HL',
    description: 'Subida/bajada agresiva de OI sin avance real del precio (trampa de apalancamiento).',
    defaultPriorWeight: 1.15,
    evaluate: (s) => {
      const trapLong = s.oiDeltaPct > 0.45 && s.return5mBps < -3;
      const trapShort = s.oiDeltaPct > 0.45 && s.return5mBps > 3;
      const score = trapLong ? -0.78 : trapShort ? 0.78 : 0;
      return mkReading('oiTrapReversal', 'DERIVATIVES_HL', score, trapLong || trapShort ? 0.8 : 0, trapLong ? 'Largos atrapados en OI' : trapShort ? 'Cortos atrapados en OI' : 'OI neutral');
    },
  },
  {
    id: 'oiDivergenceFlush',
    name: 'OI Divergence Flush',
    family: 'DERIVATIVES_HL',
    description: 'Desapalancamiento rápido (caída de OI) durante un spike: alerta de short covering o flush.',
    defaultPriorWeight: 1.0,
    evaluate: (s) => {
      if (s.oiDeltaPct > -0.35) return mkReading('oiDivergenceFlush', 'DERIVATIVES_HL', 0, 0, 'Sin flush de OI');
      const score = s.return5mBps > 8 ? -0.62 : s.return5mBps < -8 ? 0.62 : 0;
      return mkReading('oiDivergenceFlush', 'DERIVATIVES_HL', score, Math.abs(score) * 0.78, `OI ${s.oiDeltaPct.toFixed(2)}%`);
    },
  },
  {
    id: 'markOracleBasis',
    name: 'Mark/Oracle Basis',
    family: 'DERIVATIVES_HL',
    description: 'Desviación anormal entre Mark y Oracle en Hyperliquid.',
    defaultPriorWeight: 0.95,
    evaluate: (s) => {
      const active = Math.abs(s.basisBps) > 6;
      const score = active ? -clamp(Math.tanh(s.basisBps / 18), -0.9, 0.9) : 0;
      return mkReading('markOracleBasis', 'DERIVATIVES_HL', score, active ? clamp(Math.abs(s.basisBps) / 20, 0.3, 0.9) : 0, `Basis ${s.basisBps.toFixed(1)} bps`);
    },
  },
  {
    id: 'shortSqueezeIgnition',
    name: 'Short Squeeze Ignition',
    family: 'DERIVATIVES_HL',
    description: 'Ignición alcista con funding negativo, OI cayendo y compras agresivas.',
    defaultPriorWeight: 1.1,
    evaluate: (s) => {
      const cond = s.fundingZScore < -0.9 && s.return5mBps > 6 && s.aggressiveBuyRatio > 0.56;
      const score = cond ? clamp(0.55 + 0.35 * Math.tanh(-s.fundingZScore / 2), 0, 1) : 0;
      return mkReading('shortSqueezeIgnition', 'DERIVATIVES_HL', score, cond ? 0.84 : 0, cond ? 'Ignición short squeeze' : 'Sin squeeze corto');
    },
  },
  {
    id: 'longFlushCapitulation',
    name: 'Long Flush Capitulation',
    family: 'DERIVATIVES_HL',
    description: 'Capitulación de largos apalancados con funding positivo y caída brusca.',
    defaultPriorWeight: 1.1,
    evaluate: (s) => {
      const cond = s.fundingZScore > 0.9 && s.return5mBps < -6 && s.aggressiveBuyRatio < 0.44;
      const score = cond ? -clamp(0.55 + 0.35 * Math.tanh(s.fundingZScore / 2), 0, 1) : 0;
      return mkReading('longFlushCapitulation', 'DERIVATIVES_HL', score, cond ? 0.84 : 0, cond ? 'Capitulación de largos' : 'Sin flush largo');
    },
  },
];

// ============================================================
// FAMILIA 7 — Sesiones & Killzones (4)
// ============================================================
const F7_SESSIONS_KILLZONES: StrategyDefinition[] = [
  {
    id: 'asiaRangeBreakout',
    name: 'Asia Range Breakout',
    family: 'SESSIONS_KILLZONES',
    description: 'Ruptura de consolidación asiática al entrar liquidez europea.',
    defaultPriorWeight: 0.9,
    evaluate: (s) => {
      if (s.sessionTag !== 'ASIA' && s.sessionTag !== 'LONDON') return mkReading('asiaRangeBreakout', 'SESSIONS_KILLZONES', 0, 0, 'Fuera de Asia/Londres');
      const bull = s.mid > s.donchianHigh20;
      const bear = s.mid < s.donchianLow20;
      const score = bull ? 0.66 : bear ? -0.66 : 0;
      return mkReading('asiaRangeBreakout', 'SESSIONS_KILLZONES', score, bull || bear ? 0.66 : 0, `Sesión ${s.sessionTag}`);
    },
  },
  {
    id: 'londonOpenSweep',
    name: 'London Open Sweep',
    family: 'SESSIONS_KILLZONES',
    description: 'Barrida de liquidez temprana durante la sesión de Londres.',
    defaultPriorWeight: 0.95,
    evaluate: (s) => {
      if (s.sessionTag !== 'LONDON') return mkReading('londonOpenSweep', 'SESSIONS_KILLZONES', 0, 0, 'Fuera de Londres');
      const bullSweep = s.lastLow1m < s.swingLow && s.mid > s.swingLow;
      const bearSweep = s.lastHigh1m > s.swingHigh && s.mid < s.swingHigh;
      const score = bullSweep ? 0.78 : bearSweep ? -0.78 : 0;
      return mkReading('londonOpenSweep', 'SESSIONS_KILLZONES', score, bullSweep || bearSweep ? 0.76 : 0, bullSweep ? 'Sweep alcista Londres' : bearSweep ? 'Sweep bajista Londres' : 'Londres en rango');
    },
  },
  {
    id: 'nyOpenMomentum',
    name: 'NY Open Momentum',
    family: 'SESSIONS_KILLZONES',
    description: 'Aceleración direccional en sesión NY alineada con EMA9/EMA21.',
    defaultPriorWeight: 1.0,
    evaluate: (s) => {
      if (s.sessionTag !== 'NY') return mkReading('nyOpenMomentum', 'SESSIONS_KILLZONES', 0, 0, 'Fuera de NY');
      const dir = s.ema9 > s.ema21 ? 1 : -1;
      const align = dir * s.return5mBps > 4;
      const score = align ? dir * clamp(Math.tanh(Math.abs(s.return5mBps) / 22), 0.25, 0.9) : 0;
      return mkReading('nyOpenMomentum', 'SESSIONS_KILLZONES', score, align ? 0.75 : 0, align ? 'Impulso NY alineado' : 'NY lateral');
    },
  },
  {
    id: 'fundingWindowPreRun',
    name: 'Funding Window Pre-Run',
    family: 'SESSIONS_KILLZONES',
    description: 'Desequilibrio previo/posterior al corte horario de funding en HL.',
    defaultPriorWeight: 0.95,
    evaluate: (s) => {
      if (s.sessionTag !== 'FUNDING_WINDOW') return mkReading('fundingWindowPreRun', 'SESSIONS_KILLZONES', 0, 0, 'Fuera de ventana funding');
      const rateBps = s.fundingRate * 10000;
      if (Math.abs(rateBps) < 0.8) return mkReading('fundingWindowPreRun', 'SESSIONS_KILLZONES', 0, 0, 'Funding neutral');
      const score = -clamp(Math.tanh(rateBps / 2.5), -0.82, 0.82);
      return mkReading('fundingWindowPreRun', 'SESSIONS_KILLZONES', score, 0.72, `Ventana funding (${rateBps.toFixed(2)} bps)`);
    },
  },
];

// ============================================================
// FAMILIA 8 — Estadístico & Cross-Perp (4)
// ============================================================
const F8_STAT_CROSS_PERP: StrategyDefinition[] = [
  {
    id: 'pairSpreadZScore',
    name: 'Pair Spread Z-Score',
    family: 'STAT_CROSS_PERP',
    description: 'Reversión estadística del spread relativo frente a BTC.',
    defaultPriorWeight: 1.05,
    evaluate: (s) => {
      if (s.symbol === 'BTC' || Math.abs(s.pairSpreadZScore) < 1.2) {
        return mkReading('pairSpreadZScore', 'STAT_CROSS_PERP', 0, 0, s.symbol === 'BTC' ? 'Ancla BTC' : `Spread Z=${s.pairSpreadZScore.toFixed(2)}`);
      }
      const score = -clamp(Math.tanh((Math.abs(s.pairSpreadZScore) - 0.6) / 1.5) * Math.sign(s.pairSpreadZScore), -0.95, 0.95);
      return mkReading('pairSpreadZScore', 'STAT_CROSS_PERP', score, clamp(Math.abs(s.btcCorrelation), 0.25, 0.92), `Spread/BTC Z=${s.pairSpreadZScore.toFixed(2)}`);
    },
  },
  {
    id: 'leaderLagBeta',
    name: 'Leader-Lag Beta',
    family: 'STAT_CROSS_PERP',
    description: 'Captura el rezago ajustado por beta respecto al movimiento reciente de BTC.',
    defaultPriorWeight: 1.1,
    evaluate: (s) => {
      if (s.symbol === 'BTC' || Math.abs(s.leaderLagBps) < 6) {
        return mkReading('leaderLagBeta', 'STAT_CROSS_PERP', 0, 0, s.symbol === 'BTC' ? 'Líder BTC' : `Lag ${s.leaderLagBps.toFixed(1)} bps`);
      }
      const score = clamp(Math.tanh(s.leaderLagBps / 22), -0.9, 0.9);
      return mkReading('leaderLagBeta', 'STAT_CROSS_PERP', score, clamp(Math.abs(s.btcCorrelation), 0.3, 0.9), `Lag vs BTC ${s.leaderLagBps.toFixed(1)} bps (β=${s.btcBeta.toFixed(2)})`);
    },
  },
  {
    id: 'relativeStrengthRotation',
    name: 'Relative Strength Rotation',
    family: 'STAT_CROSS_PERP',
    description: 'Favorece al líder relativo en impulsos alcistas y al rezagado en debilidad.',
    defaultPriorWeight: 0.9,
    evaluate: (s) => {
      const rankScore = s.relStrengthRank === 1 ? 0.55 : s.relStrengthRank >= 3 ? -0.55 : 0;
      const trendGate = s.return15mBps >= 0 ? 1 : -1;
      const score = trendGate > 0 ? rankScore : rankScore * 0.7;
      return mkReading('relativeStrengthRotation', 'STAT_CROSS_PERP', score, Math.abs(score) > 0 ? 0.62 : 0, `Rank RS #${s.relStrengthRank}`);
    },
  },
  {
    id: 'dispersionFade',
    name: 'Dispersion Fade',
    family: 'STAT_CROSS_PERP',
    description: 'Fade ante pérdida súbita de correlación y dispersión extrema frente a BTC.',
    defaultPriorWeight: 0.85,
    evaluate: (s) => {
      if (s.symbol === 'BTC' || s.btcCorrelation > 0.45) {
        return mkReading('dispersionFade', 'STAT_CROSS_PERP', 0, 0, `Corr BTC ${s.btcCorrelation.toFixed(2)}`);
      }
      const score = -clamp(Math.tanh(s.pairSpreadZScore / 2), -0.85, 0.85);
      return mkReading('dispersionFade', 'STAT_CROSS_PERP', score, 0.68, `Dispersión corr=${s.btcCorrelation.toFixed(2)}`);
    },
  },
];

export const STRATEGY_REGISTRY: readonly StrategyDefinition[] = [
  ...F1_ORDER_FLOW,
  ...F2_STRUCTURE_SMC,
  ...F3_WYCKOFF_AMT,
  ...F4_TREND_MOMENTUM,
  ...F5_MEAN_REVERSION,
  ...F6_DERIVATIVES_HL,
  ...F7_SESSIONS_KILLZONES,
  ...F8_STAT_CROSS_PERP,
];

export const STRATEGY_MAP: ReadonlyMap<string, StrategyDefinition> = new Map(
  STRATEGY_REGISTRY.map((def) => [def.id, def]),
);

export function evaluateAllRegisteredStrategies(
  snap: MarketSnapshot,
  prev?: MarketSnapshot | null,
): StrategyReading[] {
  const out = new Array<StrategyReading>(STRATEGY_REGISTRY.length);
  for (let i = 0; i < STRATEGY_REGISTRY.length; i++) {
    out[i] = STRATEGY_REGISTRY[i].evaluate(snap, prev);
  }
  return out;
}
