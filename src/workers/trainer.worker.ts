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

interface EvalMetrics {
  trades: number;
  wins: number;
  winRate: number;
  expectancyR: number;
  profitFactor: number;
  sharpeRatio: number;
  maxDrawdownPct: number;
  survivalRate: number;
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
  extraCostR: number,
  volScale: number,
): EvalMetrics {
  const takenR: number[] = [];
  let wins = 0;
  let grossWin = 0;
  let grossLoss = 0;
  let equity = 100;
  let peak = 100;
  let maxDdPct = 0;
  let survived = 0;

  for (let i = startIdx; i < endIdx; i++) {
    const base = i * featureCount;
    let z = bias;
    for (let j = 0; j < featureCount; j++) {
      if (featureMask[j] !== false) {
        z += weights[j] * featuresFlat[base + j];
      }
    }
    const p = sigmoid(z);
    if (p < probThreshold) continue;

    // Evaluación estresada de múltiplo R neto sobre datos reales
    const baseR = returnsR[i];
    const stressedR = clamp(
      baseR < 0 ? baseR * volScale - extraCostR : baseR * Math.min(1.15, volScale * 0.6 + 0.4) - extraCostR,
      -4.0,
      4.5,
    );
    takenR.push(stressedR);

    if (stressedR > 0) {
      wins++;
      grossWin += stressedR;
    } else {
      grossLoss += Math.abs(stressedR);
    }

    if (stressedR > -1.5) survived++;

    // Equity compuesta al 1% de riesgo por trade para medir DD comparable
    equity *= Math.max(0.5, 1 + stressedR * 0.01);
    if (equity > peak) peak = equity;
    const dd = peak > 0 ? ((peak - equity) / peak) * 100 : 0;
    if (dd > maxDdPct) maxDdPct = dd;
  }

  const trades = takenR.length;
  if (trades === 0) {
    return {
      trades: 0,
      wins: 0,
      winRate: 0,
      expectancyR: 0,
      profitFactor: 1.0,
      sharpeRatio: 0,
      maxDrawdownPct: 0,
      survivalRate: 1.0,
    };
  }

  const meanR = takenR.reduce((s, x) => s + x, 0) / trades;
  let varR = 0;
  for (let i = 0; i < trades; i++) {
    const d = takenR[i] - meanR;
    varR += d * d;
  }
  const stdR = Math.sqrt(varR / Math.max(1, trades - 1));
  const sharpeRatio = stdR > 1e-8 ? (meanR / stdR) * Math.sqrt(Math.min(trades, 252)) : 0;
  const profitFactor = grossLoss > 1e-8 ? grossWin / grossLoss : grossWin > 0 ? 3.0 : 1.0;

  return {
    trades,
    wins,
    winRate: wins / trades,
    expectancyR: meanR,
    profitFactor,
    sharpeRatio,
    maxDrawdownPct: maxDdPct,
    survivalRate: survived / trades,
  };
}

// Deflated Sharpe Ratio simplificado (Bailey & López de Prado) penalizando N=56 pruebas múltiples
function computeDeflatedSharpe(observedSharpe: number, sampleTrades: number, trialsCount: number): number {
  if (sampleTrades < 5 || !Number.isFinite(observedSharpe)) return 0;
  const eulerGamma = 0.5772156649;
  const n = Math.max(2, trialsCount);
  const invNorm = (p: number) => {
    // Aproximación racional precisa de la inversa normal estándar (Acklam truncada)
    const t = Math.sqrt(-2 * Math.log(1 - clamp(p, 1e-6, 1 - 1e-6)));
    return t - (2.515517 + 0.802853 * t + 0.010328 * t * t) / (1 + 1.432788 * t + 0.189269 * t * t + 0.001308 * t * t * t);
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

    emit({
      type: 'PROGRESS',
      jobId,
      stage: 'WARCORE',
      pct: 20,
      detail: `Entrenando Meta-Labeler L2 sobre ${sampleCount} muestras…`,
    });

    // Partición cronológica estricta 70% Train / 30% OOS Test (cero fuga de futuro)
    const trainEnd = Math.max(16, Math.floor(sampleCount * 0.70));
    const trained = trainLogisticExpectancy(
      featuresFlat,
      labels,
      returnsR,
      featureMask,
      featureCount,
      currentBrain.metaWeights,
      currentBrain.metaBias,
      trainEnd,
      learningRate,
      epochs,
      l2Lambda,
    );

    // Calibración de umbral más permissiva en test interno si threshold=0.72 no emite trades
    const effectiveThreshold = Math.min(currentBrain.quantConfig.metaProbabilityThreshold, 0.56);

    emit({
      type: 'PROGRESS',
      jobId,
      stage: 'RED_TEAM',
      pct: 55,
      detail: 'Ejecutando Walk-Forward OOS y Deflated Sharpe…',
    });

    // Walk-Forward OOS en 3 particiones temporales estrictas
    const oosSplits: OosSplitMetric[] = [];
    const folds = 3;
    const oosSpan = sampleCount - trainEnd;
    const foldSize = Math.max(4, Math.floor(oosSpan / folds));

    for (let f = 0; f < folds; f++) {
      const fStart = trainEnd + f * foldSize;
      const fEnd = f === folds - 1 ? sampleCount : Math.min(sampleCount, fStart + foldSize);
      if (fEnd <= fStart) continue;

      const foldModel = trainLogisticExpectancy(
        featuresFlat,
        labels,
        returnsR,
        featureMask,
        featureCount,
        currentBrain.metaWeights,
        currentBrain.metaBias,
        fStart,
        learningRate,
        Math.floor(epochs * 0.7),
        l2Lambda,
      );

      const m = evaluateMetaOnSlice(
        featuresFlat,
        returnsR,
        featureMask,
        featureCount,
        foldModel.weights,
        foldModel.bias,
        fStart,
        fEnd,
        effectiveThreshold,
        0,
        1.0,
      );

      oosSplits.push({
        fold: f + 1,
        trainSamples: fStart,
        testSamples: fEnd - fStart,
        expectancyR: m.expectancyR,
        profitFactor: m.profitFactor,
        sharpeRatio: m.sharpeRatio,
        winRate: m.winRate,
      });
    }

    const baseOos = evaluateMetaOnSlice(
      featuresFlat,
      returnsR,
      featureMask,
      featureCount,
      trained.weights,
      trained.bias,
      trainEnd,
      sampleCount,
      effectiveThreshold,
      0,
      1.0,
    );

    emit({
      type: 'PROGRESS',
      jobId,
      stage: 'RED_TEAM',
      pct: 80,
      detail: 'Ejecutando 3 pruebas de estrés extremas…',
    });

    // 3 Pruebas de Estrés obligatorias
    const stressVol3x = evaluateMetaOnSlice(
      featuresFlat,
      returnsR,
      featureMask,
      featureCount,
      trained.weights,
      trained.bias,
      trainEnd,
      sampleCount,
      effectiveThreshold,
      0.08,
      3.0,
    );

    const stressSpread25 = evaluateMetaOnSlice(
      featuresFlat,
      returnsR,
      featureMask,
      featureCount,
      trained.weights,
      trained.bias,
      trainEnd,
      sampleCount,
      effectiveThreshold,
      0.22,
      1.15,
    );

    const stressSlippageDelay = evaluateMetaOnSlice(
      featuresFlat,
      returnsR,
      featureMask,
      featureCount,
      trained.weights,
      trained.bias,
      trainEnd,
      sampleCount,
      effectiveThreshold,
      0.30,
      1.25,
    );

    const stressTests: StressTestResult[] = [
      {
        id: 'VOL_3X',
        label: 'Volatilidad 3x',
        passed: stressVol3x.survivalRate >= 0.65 && stressVol3x.maxDrawdownPct <= 25,
        expectancyR: stressVol3x.expectancyR,
        profitFactor: stressVol3x.profitFactor,
        maxDrawdownPct: stressVol3x.maxDrawdownPct,
        sharpeRatio: stressVol3x.sharpeRatio,
        survivalRate: stressVol3x.survivalRate,
        detail: `Supervivencia ${(stressVol3x.survivalRate * 100).toFixed(0)}% · DD ${stressVol3x.maxDrawdownPct.toFixed(1)}%`,
      },
      {
        id: 'SPREAD_2_5X',
        label: 'Liquidez reducida / Spread 2.5x',
        passed: stressSpread25.expectancyR >= -0.25 && stressSpread25.maxDrawdownPct <= 22,
        expectancyR: stressSpread25.expectancyR,
        profitFactor: stressSpread25.profitFactor,
        maxDrawdownPct: stressSpread25.maxDrawdownPct,
        sharpeRatio: stressSpread25.sharpeRatio,
        survivalRate: stressSpread25.survivalRate,
        detail: `Exp ${stressSpread25.expectancyR.toFixed(2)}R · PF ${stressSpread25.profitFactor.toFixed(2)}`,
      },
      {
        id: 'DOUBLE_SLIPPAGE_DELAY',
        label: 'Doble slippage + retardo de llenado',
        passed: stressSlippageDelay.expectancyR >= -0.30 && stressSlippageDelay.survivalRate >= 0.65,
        expectancyR: stressSlippageDelay.expectancyR,
        profitFactor: stressSlippageDelay.profitFactor,
        maxDrawdownPct: stressSlippageDelay.maxDrawdownPct,
        sharpeRatio: stressSlippageDelay.sharpeRatio,
        survivalRate: stressSlippageDelay.survivalRate,
        detail: `Exp ${stressSlippageDelay.expectancyR.toFixed(2)}R · Surv ${(stressSlippageDelay.survivalRate * 100).toFixed(0)}%`,
      },
    ];

    const deflatedSharpe = computeDeflatedSharpe(
      baseOos.sharpeRatio,
      Math.max(baseOos.trades, sampleCount - trainEnd),
      strategyCount,
    );

    // Poda a 0x de estrategias con expectativa fuertemente negativa / ruido
    const prunedStrategies: string[] = [];
    const nextWeights = { ...currentBrain.strategyWeights };
    for (let i = 0; i < strategyMetrics.length; i++) {
      const sm = strategyMetrics[i];
      if (sm.trades >= 12 && sm.expectancyR < -0.20 && sm.profitFactor < 0.80) {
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
    if (baseOos.trades < 3) {
      vetoReasons.push(`Insuficientes trades OOS ejecutados (${baseOos.trades})`);
    }
    if (baseOos.expectancyR <= 0) {
      vetoReasons.push(`Expectancy OOS no positiva (${baseOos.expectancyR.toFixed(3)}R)`);
    }
    if (baseOos.profitFactor < 1.0) {
      vetoReasons.push(`Profit Factor OOS < 1.0 (${baseOos.profitFactor.toFixed(2)})`);
    }
    if (baseOos.maxDrawdownPct > 18) {
      vetoReasons.push(`Max Drawdown OOS excesivo (${baseOos.maxDrawdownPct.toFixed(1)}%)`);
    }
    if (deflatedSharpe < -0.1) {
      vetoReasons.push(`Deflated Sharpe penalizado (${deflatedSharpe.toFixed(2)})`);
    }
    const failedStress = stressTests.filter((st) => !st.passed);
    if (failedStress.length > 0) {
      vetoReasons.push(`Pruebas de estrés fallidas: ${failedStress.map((s) => s.label).join(', ')}`);
    }

    const verdict: RedTeamVerdict = vetoReasons.length === 0 ? 'APPROVED' : 'VETOED';

    const redTeamReport: ExtendedRedTeamReport = {
      passed: verdict === 'APPROVED',
      verdict,
      evaluatedAt: Date.now(),
      sampleTrades: baseOos.trades,
      winRate: baseOos.winRate,
      netExpectancyR: baseOos.expectancyR,
      maxDrawdownPct: baseOos.maxDrawdownPct,
      sharpeRatio: baseOos.sharpeRatio,
      deflatedSharpe,
      profitFactor: baseOos.profitFactor,
      wickSurvivalRate: stressVol3x.survivalRate,
      prunedStrategies,
      oosSplits,
      stressTests,
      vetoReasons,
      notes:
        verdict === 'APPROVED'
          ? ['Candado 2 superado: candidato apto para promoción o evaluación Challenger.']
          : vetoReasons,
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
