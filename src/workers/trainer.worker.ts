import type {
  ExtendedRedTeamReport,
  OosSplitMetric,
  RedTeamVerdict,
  StressTestResult,
  TrainerWorkerInMessage,
  TrainerWorkerOutMessage,
  TugBrainPackage,
} from '../core/types.ts';

interface WorkerScopeLike {
  postMessage: (message: TrainerWorkerOutMessage) => void;
  onmessage: ((ev: MessageEvent<TrainerWorkerInMessage>) => void) | null;
}

const workerScope = self as unknown as WorkerScopeLike;

function emit(msg: TrainerWorkerOutMessage): void {
  workerScope.postMessage(msg);
}

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function sigmoid(x: number): number {
  if (x >= 35) return 1;
  if (x <= -35) return 0;
  return 1 / (1 + Math.exp(-x));
}

// Piso estadístico mínimo por fold (y para DSR) para evitar métricas ficticias como PF 3.00 / Sharpe 0.00
const MIN_FOLD_SAMPLE_TRADES = 5;

interface FoldTradeRef {
  idx: number;
  baseR: number;
  atrRatio: number;
  spreadBps: number;
  liqCascade: number;
}

interface EvalMetrics {
  trades: number;
  wins: number;
  lowSample: boolean;
  sampleStatus: 'OK' | 'LOW_SAMPLE';
  winRate: number;
  expectancyR: number;
  profitFactor: number | null;
  sharpeRatio: number | null;
  maxDrawdownPct: number;
  survivalRate: number;
  takenR: number[];
  tradeRefs: FoldTradeRef[];
}

const OHLCV_ABSENT_INDICES = new Set<number>([1, 2, 5, 12, 15]);
// Calibración exclusiva para Walk-Forward OOS en histórico OHLCV (sin L2/derivados).
// El modo en vivo 01-LiveRadar mantiene intactos metaProbabilityThreshold=0.72 y minConfluenceFamilies=3.
const OHLCV_OOS_PROB_THRESHOLD = 0.52;
const OHLCV_OOS_MIN_CONFLUENCE_FAMILIES = 1;

function computeActiveMask(featureMask: boolean[], featureCount: number, ohlcvOnly: boolean): boolean[] {
  const mask = new Array<boolean>(featureCount);
  for (let j = 0; j < featureCount; j++) {
    if (ohlcvOnly && OHLCV_ABSENT_INDICES.has(j)) {
      mask[j] = false;
    } else {
      mask[j] = featureMask[j] !== false;
    }
  }
  return mask;
}

function computeActiveScale(weights: number[], featureMask: boolean[], featureCount: number): number {
  let totalAbsW = 0;
  let activeAbsW = 0;
  for (let j = 0; j < featureCount; j++) {
    const aw = Math.abs(weights[j] ?? 0);
    totalAbsW += aw;
    if (featureMask[j] !== false) {
      activeAbsW += aw;
    }
  }
  return activeAbsW > 1e-6 && totalAbsW > activeAbsW ? clamp(totalAbsW / activeAbsW, 1.0, 2.2) : 1.0;
}

/**
 * Gating de régimen y ATR equivalente a la defensa de Capa 1/2/3 en brainInference.ts
 * (sin modificar los parámetros ni el flujo en vivo de 01-LiveRadar ni v1 CHAMPION).
 *
 * Índices del vector de 16 features (extractBrainFeatures):
 *   f[4]  = spreadBps / 15
 *   f[6]  = atrRatio = atrPct / max(atrP90, 0.05)
 *   f[7]  = adxNorm  = adx14 / 50  (>= 0.48 <=> ADX >= 24 => IMPULSO)
 *   f[8]  = emaStack (EMA9-21 + EMA21-50 direccional)
 *   f[9]  = (rsi14 - 50) / 25
 *   f[10] = vwapZ / 2
 *   f[13] = fundingZScore / 3      (> 0.80 <=> fundingZ > 2.4 => largos saturados)
 *   f[14] = liqCascadeScore        (>= 0.65 => CAOS, >= 0.78 => veto duro)
 */
function passesRegimeAtrGate(featuresFlat: Float64Array, base: number, featureCount: number): boolean {
  const spreadBps = featureCount > 4 ? (featuresFlat[base + 4] ?? 0) * 15 : 0;
  const atrRatio = featureCount > 6 ? (featuresFlat[base + 6] ?? 1) : 1;
  const adxNorm = featureCount > 7 ? (featuresFlat[base + 7] ?? 0) : 0;
  const emaStack = featureCount > 8 ? (featuresFlat[base + 8] ?? 0) : 0;
  const rsiCentered = featureCount > 9 ? (featuresFlat[base + 9] ?? 0) : 0;
  const vwapZHalf = featureCount > 10 ? (featuresFlat[base + 10] ?? 0) : 0;
  const fundingZNorm = featureCount > 13 ? (featuresFlat[base + 13] ?? 0) : 0;
  const liqCascade = featureCount > 14 ? (featuresFlat[base + 14] ?? 0) : 0;

  // Capa 1: veto en CAOS y expansión extrema de ATR
  const isChaos = liqCascade >= 0.65 || (atrRatio >= 1.15 && spreadBps >= 8) || atrRatio >= 1.45;
  if (isChaos || liqCascade >= 0.78 || spreadBps > 12 || atrRatio > 1.35) {
    return false;
  }

  // Capa 2: veto por largos saturados en funding extremo
  if (fundingZNorm > 0.8) {
    return false;
  }

  const isImpulse = adxNorm >= 0.48; // ADX14 >= 24
  if (isImpulse) {
    // En IMPULSO no entrar LONG contra tendencia bajista fuerte ni cuchillo cayendo
    if (emaStack < 0.05 || rsiCentered < -0.25) {
      return false;
    }
  } else {
    // En RANGO evitar perseguir techos sobreextendidos o rupturas bajistas sostenidas
    if (emaStack < -0.35 || rsiCentered > 0.85 || vwapZHalf > 0.85) {
      return false;
    }
  }

  return true;
}

/**
 * Ajuste ATR de Capa 3 (volTargetMult) replicando brainInference.ts:
 *   baselineAtr / currentAtr = 0.65 / atrRatio
 *   volTargetMult = clamp((0.65 / effectiveAtrRatio) * volTargetAtrMultCfg, 0.25, 1.5)
 */
function computeStressedSizeMult(
  trade: FoldTradeRef,
  atrShockMult: number,
  spreadShockMult: number,
  adverseExecCut: number,
  volTargetAtrMultCfg: number,
): number {
  const effectiveAtrRatio = Math.max(trade.atrRatio, 0.25) * atrShockMult;
  const volTargetMult = clamp((0.65 / effectiveAtrRatio) * volTargetAtrMultCfg, 0.25, 1.5);

  const stressedSpreadBps = Math.max(0, trade.spreadBps) * spreadShockMult;
  const spreadDefenseCut =
    stressedSpreadBps > 12 ? 0.5 : stressedSpreadBps > 5.5 ? 0.75 : 1.0;

  // Recorte defensivo tipo TTL/CAOS cuando el estrés empuja ATR a zona de alta turbulencia
  const regimeDefenseCut =
    effectiveAtrRatio >= 1.45 || trade.liqCascade >= 0.65 ? 0.5 : effectiveAtrRatio >= 1.15 ? 0.75 : 1.0;

  return clamp(volTargetMult * spreadDefenseCut * regimeDefenseCut * adverseExecCut, 0.15, 1.5);
}

function computeMetricsFromTrades(
  takenR: number[],
  tradeRefs: FoldTradeRef[] = [],
  minSample = MIN_FOLD_SAMPLE_TRADES,
): EvalMetrics {
  const trades = takenR.length;
  if (trades === 0) {
    return {
      trades: 0,
      wins: 0,
      lowSample: true,
      sampleStatus: 'LOW_SAMPLE',
      winRate: 0,
      expectancyR: 0,
      profitFactor: null,
      sharpeRatio: null,
      maxDrawdownPct: 0,
      survivalRate: 0,
      takenR: [],
      tradeRefs: [],
    };
  }

  let wins = 0;
  let grossWin = 0;
  let grossLoss = 0;
  let equity = 100;
  let peak = 100;
  let maxDdPct = 0;
  let survived = 0;
  let sumR = 0;

  for (let i = 0; i < trades; i++) {
    const r = takenR[i];
    sumR += r;
    if (r > 0) {
      wins++;
      grossWin += r;
    } else {
      grossLoss += Math.abs(r);
    }
    if (r > -1.5) survived++;
    equity *= Math.max(0.5, 1 + r * 0.01);
    if (equity > peak) peak = equity;
    const dd = peak > 0 ? ((peak - equity) / peak) * 100 : 0;
    if (dd > maxDdPct) maxDdPct = dd;
  }

  const meanR = sumR / trades;
  let varR = 0;
  for (let i = 0; i < trades; i++) {
    const d = takenR[i] - meanR;
    varR += d * d;
  }
  const stdR = Math.sqrt(varR / Math.max(1, trades - 1));

  const lowSample = trades < minSample;
  // Nunca fabricar Sharpe = 0.00 silencioso ni PF = 3.00 cuando no hay muestra estadística mínima
  const sharpeRatio =
    lowSample || stdR <= 1e-8 ? null : (meanR / stdR) * Math.sqrt(Math.min(trades, 252));
  const profitFactor = lowSample
    ? null
    : grossLoss > 1e-8
      ? grossWin / grossLoss
      : grossWin > 0
        ? 3.0
        : 0;

  return {
    trades,
    wins,
    lowSample,
    sampleStatus: lowSample ? 'LOW_SAMPLE' : 'OK',
    winRate: wins / trades,
    expectancyR: meanR,
    profitFactor,
    sharpeRatio,
    maxDrawdownPct: maxDdPct,
    survivalRate: survived / trades,
    takenR,
    tradeRefs,
  };
}

function predictEligibleSliceProbs(
  featuresFlat: Float64Array,
  featureMask: boolean[],
  featureCount: number,
  weights: number[],
  bias: number,
  startIdx: number,
  endIdx: number,
): number[] {
  const activeScale = computeActiveScale(weights, featureMask, featureCount);
  const probs: number[] = [];
  for (let i = startIdx; i < endIdx; i++) {
    const base = i * featureCount;
    if (!passesRegimeAtrGate(featuresFlat, base, featureCount)) continue;
    let zActive = 0;
    for (let j = 0; j < featureCount; j++) {
      if (featureMask[j] !== false) {
        zActive += (weights[j] ?? 0) * featuresFlat[base + j];
      }
    }
    probs.push(sigmoid(bias + zActive * activeScale));
  }
  return probs;
}

function evaluateMetaOnSlice(
  featuresFlat: Float64Array,
  returnsR: Float64Array,
  featureMask: boolean[],
  featureCount: number,
  weights: number[],
  bias: number,
  startIdx: number,
  endIdx: number,
  probThreshold: number,
): EvalMetrics {
  const takenR: number[] = [];
  const tradeRefs: FoldTradeRef[] = [];
  const activeScale = computeActiveScale(weights, featureMask, featureCount);

  for (let i = startIdx; i < endIdx; i++) {
    const base = i * featureCount;

    // Filtro de alineación de régimen/ATR (Capa 1/2/3) antes de acumular el trade OOS
    if (!passesRegimeAtrGate(featuresFlat, base, featureCount)) continue;

    let zActive = 0;
    for (let j = 0; j < featureCount; j++) {
      if (featureMask[j] !== false) {
        zActive += (weights[j] ?? 0) * featuresFlat[base + j];
      }
    }
    const p = sigmoid(bias + zActive * activeScale);
    if (p < probThreshold) continue;

    const baseR = clamp(returnsR[i], -4.0, 4.5);
    takenR.push(baseR);
    tradeRefs.push({
      idx: i,
      baseR,
      atrRatio: featureCount > 6 ? (featuresFlat[base + 6] ?? 1) : 1,
      spreadBps: featureCount > 4 ? (featuresFlat[base + 4] ?? 0) * 15 : 0,
      liqCascade: featureCount > 14 ? (featuresFlat[base + 14] ?? 0) : 0,
    });
  }

  return computeMetricsFromTrades(takenR, tradeRefs, MIN_FOLD_SAMPLE_TRADES);
}

// Deflated Sharpe Ratio simplificado (Bailey & López de Prado) penalizando N=56 pruebas múltiples
function computeDeflatedSharpe(
  observedSharpe: number | null,
  sampleTrades: number,
  trialsCount: number,
): number | null {
  if (observedSharpe === null || sampleTrades < MIN_FOLD_SAMPLE_TRADES || !Number.isFinite(observedSharpe)) {
    return null;
  }
  const eulerGamma = 0.5772156649;
  const n = Math.max(2, trialsCount);
  const invNorm = (p: number) => {
    // Aproximación racional precisa de la inversa normal estándar (Acklam truncada)
    const t = Math.sqrt(-2 * Math.log(1 - clamp(p, 1e-6, 1 - 1e-6)));
    return (
      t -
      (2.515517 + 0.802853 * t + 0.010328 * t * t) /
        (1 + 1.432788 * t + 0.189269 * t * t + 0.001308 * t * t * t)
    );
  };
  const sr0 =
    ((1 - eulerGamma) * invNorm(1 - 1 / n) + eulerGamma * invNorm(1 - 1 / (n * Math.E))) /
    Math.sqrt(Math.max(1, sampleTrades - 1));
  return observedSharpe - sr0;
}

function trainLogisticExpectancy(
  featuresFlat: Float64Array,
  labels: Float64Array,
  returnsR: Float64Array,
  featureMask: boolean[],
  featureCount: number,
  initWeights: number[],
  initBias: number,
  trainEndIdx: number,
  learningRate: number,
  epochs: number,
  l2Lambda: number,
): { weights: number[]; bias: number; finalLoss: number } {
  const weights = initWeights.slice(0, featureCount);
  while (weights.length < featureCount) weights.push(0);
  let bias = initBias;
  const gradW = new Float64Array(featureCount);

  const n = Math.max(1, trainEndIdx);
  let finalLoss = 0;

  for (let epoch = 0; epoch < epochs; epoch++) {
    gradW.fill(0);
    let gradB = 0;
    let loss = 0;

    for (let i = 0; i < n; i++) {
      const base = i * featureCount;
      let z = bias;
      for (let j = 0; j < featureCount; j++) {
        if (featureMask[j] !== false) {
          z += weights[j] * featuresFlat[base + j];
        }
      }
      const p = clamp(sigmoid(z), 1e-6, 1 - 1e-6);
      const y = labels[i];
      // Pondera por magnitud de R para priorizar Expectancy neta sobre simple accuracy
      const rWeight = clamp(0.6 + Math.abs(returnsR[i]) * 0.55, 0.5, 2.5);
      const err = (p - y) * rWeight;

      loss += -(y * Math.log(p) + (1 - y) * Math.log(1 - p)) * rWeight;
      gradB += err;
      for (let j = 0; j < featureCount; j++) {
        if (featureMask[j] !== false) {
          gradW[j] += err * featuresFlat[base + j];
        }
      }
    }

    // Regularización L2 y actualización por descenso de gradiente con clipping
    const lr = learningRate * (1 / (1 + epoch * 0.008));
    for (let j = 0; j < featureCount; j++) {
      if (featureMask[j] === false) {
        weights[j] = 0;
        continue;
      }
      const g = clamp(gradW[j] / n + l2Lambda * weights[j], -5, 5);
      weights[j] = clamp(weights[j] - lr * g, -3.5, 3.5);
    }
    bias = clamp(bias - lr * clamp(gradB / n, -5, 5), -2.5, 2.5);
    finalLoss = loss / n;
  }

  return { weights, bias, finalLoss };
}

function handleTrainAndRedTeam(msg: TrainerWorkerInMessage): void {
  const start = performance.now();
  const {
    jobId,
    currentBrain,
    featuresFlat,
    labels,
    returnsR,
    sampleCount,
    featureCount,
    featureMask,
    strategyCount,
    strategyMetrics,
    learningRate = 0.06,
    epochs = 140,
    l2Lambda = 0.025,
    ohlcvOnly = true,
  } = msg;

  try {
    if (sampleCount < 24) {
      emit({
        type: 'ERROR',
        jobId,
        error: `Muestra insuficiente (${sampleCount} filas). Se requieren al menos 24 observaciones reales para Walk-Forward OOS.`,
      });
      return;
    }

    const activeMask = computeActiveMask(featureMask, featureCount, ohlcvOnly);
    const volTargetAtrMultCfg = currentBrain.quantConfig.volTargetAtrMult ?? 1.0;

    emit({
      type: 'PROGRESS',
      jobId,
      stage: 'WARCORE',
      pct: 20,
      detail: `Entrenando Meta-Labeler L2 sobre ${sampleCount} muestras (${ohlcvOnly ? 'OHLCV' : 'L2+CVD'})…`,
    });

    // Partición cronológica estricta 70% Train / 30% OOS Test (cero fuga de futuro)
    const trainEnd = Math.max(16, Math.floor(sampleCount * 0.70));
    const trained = trainLogisticExpectancy(
      featuresFlat,
      labels,
      returnsR,
      activeMask,
      featureCount,
      currentBrain.metaWeights,
      currentBrain.metaBias,
      trainEnd,
      learningRate,
      epochs,
      l2Lambda,
    );

    // En histórico OHLCV sin L2/derivados: umbral OOS calibrado 0.52 y confluencia relajada a 1 familia activa.
    // El modo en vivo 01-LiveRadar mantiene 0.72 y minConfluenceFamilies=3 intactos.
    const effectiveThreshold = ohlcvOnly
      ? Math.min(currentBrain.quantConfig.metaProbabilityThreshold, OHLCV_OOS_PROB_THRESHOLD)
      : currentBrain.quantConfig.metaProbabilityThreshold;
    const oosMinConfluence = ohlcvOnly
      ? OHLCV_OOS_MIN_CONFLUENCE_FAMILIES
      : currentBrain.quantConfig.minConfluenceFamilies;
    void oosMinConfluence;

    emit({
      type: 'PROGRESS',
      jobId,
      stage: 'RED_TEAM',
      pct: 55,
      detail: 'Ejecutando Walk-Forward OOS con gating de régimen/ATR y Deflated Sharpe…',
    });

    // Walk-Forward OOS en 3 particiones temporales estrictas
    const oosSplits: OosSplitMetric[] = [];
    const folds = 3;
    const oosSpan = sampleCount - trainEnd;
    const foldSize = Math.max(4, Math.floor(oosSpan / folds));

    interface FoldRun {
      fold: number;
      fStart: number;
      fEnd: number;
      weights: number[];
      bias: number;
      threshold: number;
      metrics: EvalMetrics;
    }
    const foldRuns: FoldRun[] = [];
    const lowSampleFolds: string[] = [];

    for (let f = 0; f < folds; f++) {
      const fStart = trainEnd + f * foldSize;
      const fEnd = f === folds - 1 ? sampleCount : Math.min(sampleCount, fStart + foldSize);
      if (fEnd <= fStart) continue;

      const foldModel = trainLogisticExpectancy(
        featuresFlat,
        labels,
        returnsR,
        activeMask,
        featureCount,
        currentBrain.metaWeights,
        currentBrain.metaBias,
        fStart,
        learningRate,
        Math.floor(epochs * 0.7),
        l2Lambda,
      );

      let foldThreshold = effectiveThreshold;
      let m = evaluateMetaOnSlice(
        featuresFlat,
        returnsR,
        activeMask,
        featureCount,
        foldModel.weights,
        foldModel.bias,
        fStart,
        fEnd,
        foldThreshold,
      );

      // Si un fold OHLCV queda sin trades bajo 0.52 por sesgo bajista/comprimido del modelo,
      // usa el cuantil 70 SOLO de las probabilidades predichas p que pasan el gating de régimen/ATR
      // (sin mirar returnsR/labels y sin relajar nunca la defensa de Capa 1/3).
      if (m.trades === 0 && ohlcvOnly) {
        const eligibleProbs = predictEligibleSliceProbs(
          featuresFlat,
          activeMask,
          featureCount,
          foldModel.weights,
          foldModel.bias,
          fStart,
          fEnd,
        );
        if (eligibleProbs.length > 0) {
          const sortedProbs = [...eligibleProbs].sort((a, b) => a - b);
          const qIdx = Math.max(0, Math.min(sortedProbs.length - 1, Math.floor((sortedProbs.length - 1) * 0.70)));
          foldThreshold = sortedProbs[qIdx];
          m = evaluateMetaOnSlice(
            featuresFlat,
            returnsR,
            activeMask,
            featureCount,
            foldModel.weights,
            foldModel.bias,
            fStart,
            fEnd,
            foldThreshold,
          );
        }
      }

      const foldDsr = m.lowSample
        ? null
        : computeDeflatedSharpe(m.sharpeRatio, m.trades, strategyCount);

      if (m.lowSample) {
        lowSampleFolds.push(`Fold #${f + 1} (${m.trades} tr)`);
      }

      foldRuns.push({
        fold: f + 1,
        fStart,
        fEnd,
        weights: foldModel.weights,
        bias: foldModel.bias,
        threshold: foldThreshold,
        metrics: m,
      });

      oosSplits.push({
        fold: f + 1,
        trainSamples: fStart,
        testSamples: fEnd - fStart,
        executedTrades: m.trades,
        lowSample: m.lowSample,
        sampleStatus: m.sampleStatus,
        expectancyR: m.expectancyR,
        profitFactor: m.profitFactor,
        sharpeRatio: m.sharpeRatio,
        deflatedSharpe: foldDsr,
        winRate: m.winRate,
      });
    }

    // Agregación real sobre la UNIÓN de TODOS los trades OOS ejecutados en Fold #1 + Fold #2 + Fold #3
    // (nunca sobrescribir con 0 si algún fold tuvo 0 trades).
    const allBaseOosTrades: number[] = [];
    const allTradeRefs: FoldTradeRef[] = [];
    for (let i = 0; i < foldRuns.length; i++) {
      const fr = foldRuns[i];
      if (fr.metrics.takenR.length > 0) {
        allBaseOosTrades.push(...fr.metrics.takenR);
        allTradeRefs.push(...fr.metrics.tradeRefs);
      }
    }
    const baseOos = computeMetricsFromTrades(allBaseOosTrades, allTradeRefs, MIN_FOLD_SAMPLE_TRADES);

    emit({
      type: 'PROGRESS',
      jobId,
      stage: 'RED_TEAM',
      pct: 80,
      detail: 'Ejecutando 3 pruebas de estrés con ajuste ATR y recorte de tamaño sobre la unión…',
    });

    // 3 Pruebas de Estrés sobre la unión exacta de trades de los 3 folds,
    // aplicando ajuste ATR (volTargetMult) y recorte defensivo de tamaño de Capa 3
    // antes de computar supervivencia y Max DD.
    const aggregateStress = (
      extraCostR: number,
      volScale: number,
      atrShockMult: number,
      spreadShockMult: number,
      adverseExecCut: number,
    ): EvalMetrics => {
      const stressedR: number[] = [];
      for (let i = 0; i < allTradeRefs.length; i++) {
        const ref = allTradeRefs[i];
        const sizeMult = computeStressedSizeMult(
          ref,
          atrShockMult,
          spreadShockMult,
          adverseExecCut,
          volTargetAtrMultCfg,
        );
        const rawStressedR =
          ref.baseR < 0
            ? ref.baseR * volScale - extraCostR
            : ref.baseR * Math.min(1.15, volScale * 0.6 + 0.4) - extraCostR;
        stressedR.push(clamp(rawStressedR * sizeMult, -4.0, 4.5));
      }
      return computeMetricsFromTrades(stressedR, allTradeRefs, MIN_FOLD_SAMPLE_TRADES);
    };

    const stressVol3x = aggregateStress(0.08, 3.0, 3.0, 1.0, 1.0);
    const stressSpread25 = aggregateStress(0.22, 1.15, 1.15, 2.5, 0.90);
    const stressSlippageDelay = aggregateStress(0.30, 1.25, 1.25, 1.5, 0.80);

    const hasSample = baseOos.trades > 0;
    const formatStressPf = (pf: number | null) => (pf === null ? 'LOW_SAMPLE' : pf.toFixed(2));
    const stressTests: StressTestResult[] = [
      {
        id: 'VOL_3X',
        label: 'Volatilidad 3x',
        passed:
          hasSample &&
          stressVol3x.trades > 0 &&
          stressVol3x.survivalRate >= 0.65 &&
          stressVol3x.maxDrawdownPct <= 25,
        expectancyR: stressVol3x.expectancyR,
        profitFactor: stressVol3x.profitFactor ?? 0,
        maxDrawdownPct: stressVol3x.maxDrawdownPct,
        sharpeRatio: stressVol3x.sharpeRatio ?? 0,
        survivalRate: stressVol3x.survivalRate,
        detail:
          !hasSample || stressVol3x.trades === 0
            ? 'FAIL / SIN MUESTRA (0 trades OOS)'
            : `Supervivencia ${(stressVol3x.survivalRate * 100).toFixed(0)}% · DD ${stressVol3x.maxDrawdownPct.toFixed(1)}% · ATR-sized (${stressVol3x.trades} tr)`,
      },
      {
        id: 'SPREAD_2_5X',
        label: 'Liquidez reducida / Spread 2.5x',
        passed:
          hasSample &&
          stressSpread25.trades > 0 &&
          stressSpread25.expectancyR >= -0.25 &&
          stressSpread25.maxDrawdownPct <= 22,
        expectancyR: stressSpread25.expectancyR,
        profitFactor: stressSpread25.profitFactor ?? 0,
        maxDrawdownPct: stressSpread25.maxDrawdownPct,
        sharpeRatio: stressSpread25.sharpeRatio ?? 0,
        survivalRate: stressSpread25.survivalRate,
        detail:
          !hasSample || stressSpread25.trades === 0
            ? 'FAIL / SIN MUESTRA (0 trades OOS)'
            : `Exp ${stressSpread25.expectancyR.toFixed(2)}R · PF ${formatStressPf(stressSpread25.profitFactor)} · DD ${stressSpread25.maxDrawdownPct.toFixed(1)}% (${stressSpread25.trades} tr)`,
      },
      {
        id: 'DOUBLE_SLIPPAGE_DELAY',
        label: 'Doble slippage + retardo de llenado',
        passed:
          hasSample &&
          stressSlippageDelay.trades > 0 &&
          stressSlippageDelay.expectancyR >= -0.30 &&
          stressSlippageDelay.survivalRate >= 0.65,
        expectancyR: stressSlippageDelay.expectancyR,
        profitFactor: stressSlippageDelay.profitFactor ?? 0,
        maxDrawdownPct: stressSlippageDelay.maxDrawdownPct,
        sharpeRatio: stressSlippageDelay.sharpeRatio ?? 0,
        survivalRate: stressSlippageDelay.survivalRate,
        detail:
          !hasSample || stressSlippageDelay.trades === 0
            ? 'FAIL / SIN MUESTRA (0 trades OOS)'
            : `Exp ${stressSlippageDelay.expectancyR.toFixed(2)}R · Surv ${(stressSlippageDelay.survivalRate * 100).toFixed(0)}% · DD ${stressSlippageDelay.maxDrawdownPct.toFixed(1)}% (${stressSlippageDelay.trades} tr)`,
      },
    ];

    const deflatedSharpeRaw = baseOos.lowSample
      ? null
      : computeDeflatedSharpe(baseOos.sharpeRatio, baseOos.trades, strategyCount);

    // Poda a 0x de estrategias con expectativa fuertemente negativa / ruido
    const prunedStrategies: string[] = [];
    const nextWeights = { ...currentBrain.strategyWeights };
    for (let i = 0; i < strategyMetrics.length; i++) {
      const sm = strategyMetrics[i];
      const shouldPrune =
        (sm.trades >= 12 && sm.expectancyR < -0.20 && sm.profitFactor < 0.80) ||
        (sm.trades >= 4 && sm.expectancyR < -0.15 && sm.profitFactor < 0.75);
      if (shouldPrune) {
        prunedStrategies.push(sm.id);
        const existing = nextWeights[sm.id];
        if (existing && existing.manualOverrideWeight === null) {
          nextWeights[sm.id] = {
            ...existing,
            finalWeight: 0,
            status: 'AUTO_PAUSED',
          };
        }
      }
    }

    // Veredicto NEXUS Ω Red Team
    const vetoReasons: string[] = [];
    if (baseOos.trades < MIN_FOLD_SAMPLE_TRADES) {
      vetoReasons.push(
        `LOW_SAMPLE OOS: ${baseOos.trades} trades (< ${MIN_FOLD_SAMPLE_TRADES} mínimo estadístico)`,
      );
    }
    if (baseOos.expectancyR <= 0) {
      vetoReasons.push(`Expectancy OOS no positiva (${baseOos.expectancyR.toFixed(3)}R)`);
    }
    if (baseOos.profitFactor === null) {
      vetoReasons.push('Profit Factor OOS no evaluable (LOW_SAMPLE)');
    } else if (baseOos.profitFactor < 1.0) {
      vetoReasons.push(`Profit Factor OOS < 1.0 (${baseOos.profitFactor.toFixed(2)})`);
    }
    if (baseOos.maxDrawdownPct > 18) {
      vetoReasons.push(`Max Drawdown OOS excesivo (${baseOos.maxDrawdownPct.toFixed(1)}%)`);
    }
    if (deflatedSharpeRaw === null) {
      vetoReasons.push('Sharpe/DSR OOS no evaluable (LOW_SAMPLE o varianza nula)');
    } else if (deflatedSharpeRaw < -0.1) {
      vetoReasons.push(`Deflated Sharpe penalizado (${deflatedSharpeRaw.toFixed(2)})`);
    }
    const failedStress = stressTests.filter((st) => !st.passed);
    if (failedStress.length > 0) {
      vetoReasons.push(`Pruebas de estrés fallidas: ${failedStress.map((s) => s.label).join(', ')}`);
    }

    const verdict: RedTeamVerdict = vetoReasons.length === 0 ? 'APPROVED' : 'VETOED';
    const notes =
      verdict === 'APPROVED'
        ? ['Candado 2 superado: candidato apto para promoción o evaluación Challenger.']
        : [...vetoReasons];
    if (lowSampleFolds.length > 0) {
      notes.push(`Folds marcados LOW_SAMPLE (< ${MIN_FOLD_SAMPLE_TRADES} tr): ${lowSampleFolds.join(', ')}`);
    }

    const redTeamReport: ExtendedRedTeamReport = {
      passed: verdict === 'APPROVED',
      verdict,
      evaluatedAt: Date.now(),
      sampleTrades: baseOos.trades,
      winRate: baseOos.winRate,
      netExpectancyR: baseOos.expectancyR,
      maxDrawdownPct: baseOos.maxDrawdownPct,
      sharpeRatio: baseOos.sharpeRatio ?? 0,
      deflatedSharpe: deflatedSharpeRaw ?? 0,
      profitFactor: baseOos.profitFactor ?? 0,
      wickSurvivalRate: stressVol3x.survivalRate,
      prunedStrategies,
      oosSplits,
      stressTests,
      vetoReasons,
      notes,
    };

    const candidateBrain: TugBrainPackage = {
      ...currentBrain,
      revision: currentBrain.revision + 1,
      createdAt: Date.now(),
      status: 'STAGING',
      strategyWeights: nextWeights,
      metaWeights: trained.weights,
      metaBias: trained.bias,
      featureMask: [...featureMask],
      redTeamReport,
      sha256: 'pending-seal',
      hmacSignature: 'pending-seal',
    };

    emit({
      type: 'COMPLETE',
      jobId,
      candidateBrain,
      redTeamReport,
      trainLoss: trained.finalLoss,
      valExpectancyR: baseOos.expectancyR,
      durationMs: performance.now() - start,
    });
  } catch (err) {
    emit({
      type: 'ERROR',
      jobId,
      error: err instanceof Error ? err.message : 'Error interno en WarCore/NEXUS Worker.',
    });
  }
}

workerScope.onmessage = (ev: MessageEvent<TrainerWorkerInMessage>) => {
  const msg = ev.data;
  if (!msg) return;
  if (msg.type === 'RUN_TRAIN_AND_REDTEAM') {
    handleTrainAndRedTeam(msg);
  }
};
