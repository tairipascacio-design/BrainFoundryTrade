import {
  BASELINE_META_BIAS,
  BASELINE_META_WEIGHTS,
  BRAIN_ID,
  DEFAULT_QUANT_CONFIG,
  FAMILY_LABEL_MAP,
  SCHEMA_VERSION,
} from './constants.ts';
import { extractBrainFeatures } from './snapshotEngine.ts';
import { evaluateForgeStrategies } from './strategies/forge.ts';
import { evaluateAllRegisteredStrategies, STRATEGY_REGISTRY } from './strategies/registry.ts';
import type {
  BayesianCalibration,
  BrainDecision,
  CustomStrategyRule,
  DecisionDirection,
  FamilyBreakdown,
  MarketSnapshot,
  OrderType,
  PortfolioContext,
  QuantEngineConfig,
  Regime,
  StrategyFamilyId,
  StrategyReading,
  TtlState,
  TugBrainPackage,
} from './types.ts';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function sigmoid(x: number): number {
  if (x >= 35) return 1;
  if (x <= -35) return 0;
  return 1 / (1 + Math.exp(-x));
}

export interface RegimeMemoryEntry {
  regime: Regime;
  confidence: number;
  updatedAt: number;
  expiresAt: number;
}

export class BrainInferenceEngine {
  private regimeMemory = new Map<string, RegimeMemoryEntry>();
  private prevSnapshots = new Map<string, MarketSnapshot>();

  public resetMemory(): void {
    this.regimeMemory.clear();
    this.prevSnapshots.clear();
  }

  public getRegimeMemory(symbol: string): RegimeMemoryEntry | undefined {
    return this.regimeMemory.get(symbol);
  }

  public evaluate(
    snap: MarketSnapshot,
    brain: TugBrainPackage,
    customRules: CustomStrategyRule[] = [],
    portfolio: PortfolioContext = {
      currentHeatPct: 0,
      correlatedExposure: 0,
      recentAdverseFillRate: 0.12,
    },
  ): BrainDecision {
    const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const cfg = brain.quantConfig;
    const prev = this.prevSnapshots.get(snap.symbol) ?? null;

    // ------------------------------------------------------------
    // CAPA 1: Clasificación de Régimen + TTL last-valid-regime
    // ------------------------------------------------------------
    const shouldRefreshRegime =
      !this.regimeMemory.has(snap.symbol) ||
      cfg.timingMode === 'INTRA_CANDLE' ||
      (cfg.timingMode === 'ON_CANDLE' && snap.candleClosed1m) ||
      (cfg.timingMode === 'HYBRID' &&
        (snap.candleClosed1m || snap.candleClosed5m || snap.liqCascadeScore > 0.72 || snap.spoofScore > 0.78));

    let entry = this.regimeMemory.get(snap.symbol);
    if (shouldRefreshRegime) {
      const classified = classifyRegime(snap);
      entry = {
        regime: classified.regime,
        confidence: classified.confidence,
        updatedAt: snap.ts,
        expiresAt: snap.ts + cfg.regimeTtlSec * 1000,
      };
      this.regimeMemory.set(snap.symbol, entry);
    }

    const activeRegimeEntry = entry ?? {
      regime: 'RANGO' as Regime,
      confidence: 0.5,
      updatedAt: snap.ts,
      expiresAt: snap.ts + cfg.regimeTtlSec * 1000,
    };

    const expired = snap.ts > activeRegimeEntry.expiresAt;
    const ttlState: TtlState = !expired
      ? 'VALID'
      : cfg.ttlExpiredAction === 'BLOCK_NEW_ENTRIES'
        ? 'EXPIRED_BLOCKED'
        : 'EXPIRED_DEFENSIVE';

    // ------------------------------------------------------------
    // CAPA 2: 56 Estrategias + Forja + Meta-Labeling Logístico
    // ------------------------------------------------------------
    const baseReadings = evaluateAllRegisteredStrategies(snap, prev);
    const forgeReadings = evaluateForgeStrategies(customRules, snap, prev);
    const allReadings: StrategyReading[] =
      forgeReadings.length > 0 ? baseReadings.concat(forgeReadings) : baseReadings;

    const familyMap = new Map<
      StrategyFamilyId,
      {
        sumWeightedScore: number;
        sumWeights: number;
        sumConf: number;
        activeCount: number;
        totalCount: number;
        bullishCount: number;
        bearishCount: number;
      }
    >();

    for (let i = 0; i < allReadings.length; i++) {
      const r = allReadings[i];
      let bucket = familyMap.get(r.family);
      if (!bucket) {
        bucket = {
          sumWeightedScore: 0,
          sumWeights: 0,
          sumConf: 0,
          activeCount: 0,
          totalCount: 0,
          bullishCount: 0,
          bearishCount: 0,
        };
        familyMap.set(r.family, bucket);
      }

      bucket.totalCount++;
      const cal = brain.strategyWeights[r.id];
      const weight =
        cal && cal.status === 'AUTO_PAUSED'
          ? 0
          : cal
            ? (cal.manualOverrideWeight ?? cal.finalWeight)
            : 1.0;

      if (r.active && weight > 0) {
        bucket.activeCount++;
        bucket.sumWeightedScore += r.score * r.confidence * weight;
        bucket.sumWeights += r.confidence * weight;
        bucket.sumConf += r.confidence;
        if (r.score > 0) bucket.bullishCount++;
        else if (r.score < 0) bucket.bearishCount++;
      }
    }

    const familyBreakdown: FamilyBreakdown[] = [];
    let totalConfluenceNum = 0;
    let totalConfluenceDen = 0;

    familyMap.forEach((b, familyId) => {
      const wScore = b.sumWeights > 0 ? clamp(b.sumWeightedScore / b.sumWeights, -1, 1) : 0;
      const avgConf = b.activeCount > 0 ? b.sumConf / b.activeCount : 0;
      familyBreakdown.push({
        family: familyId,
        label: FAMILY_LABEL_MAP[familyId],
        activeCount: b.activeCount,
        totalCount: b.totalCount,
        weightedScore: wScore,
        avgConfidence: avgConf,
        bullishCount: b.bullishCount,
        bearishCount: b.bearishCount,
      });

      if (b.activeCount > 0) {
        const famWeight = Math.min(2.0, 0.75 + b.activeCount * 0.15);
        totalConfluenceNum += wScore * famWeight;
        totalConfluenceDen += famWeight;
      }
    });

    const confluenceScore =
      totalConfluenceDen > 0 ? clamp(totalConfluenceNum / totalConfluenceDen, -1, 1) : 0;
    const candidateSign = confluenceScore >= 0 ? 1 : -1;

    let alignedFamilies = 0;
    for (let i = 0; i < familyBreakdown.length; i++) {
      const fb = familyBreakdown[i];
      if (fb.activeCount > 0 && fb.weightedScore * candidateSign >= 0.15) {
        alignedFamilies++;
      }
    }

    // 16 features normalizadas del MarketSnapshot
    const featTyped = extractBrainFeatures(snap);
    const featureVector = new Array<number>(16);
    let logit = brain.metaBias;
    for (let i = 0; i < 16; i++) {
      const rawFeat = featTyped[i];
      featureVector[i] = rawFeat;
      const enabled = brain.featureMask[i] !== false;
      if (enabled) {
        const w = brain.metaWeights[i] ?? 0;
        // Se alinea el feature direccional con el signo candidato de confluencia
        logit += w * rawFeat * candidateSign;
      }
    }
    // Se suma contribución de la confluencia multi-familia y penalización en CAOS
    logit += Math.abs(confluenceScore) * 1.45;
    if (activeRegimeEntry.regime === 'CAOS') {
      logit -= 0.75;
    }

    const conditionalProb = clamp(sigmoid(logit), 0.01, 0.99);

    // Expected payoff R (b) condicionado al régimen y fuerza de confluencia
    const basePayoffR =
      activeRegimeEntry.regime === 'IMPULSO'
        ? 2.15
        : activeRegimeEntry.regime === 'RANGO'
          ? 1.55
          : 1.25;
    const expectedPayoffR = clamp(basePayoffR + Math.abs(confluenceScore) * 0.45, 1.0, 3.5);

    // Reglas de veto de microestructura / OI / TTL
    const vetoReasons: string[] = [];
    if (ttlState === 'EXPIRED_BLOCKED') {
      vetoReasons.push(`TTL de régimen expirado (${cfg.regimeTtlSec}s)`);
    }
    if (snap.spreadBps > 12) {
      vetoReasons.push(`Spread elevado (${snap.spreadBps.toFixed(1)} bps)`);
    }
    if (snap.spoofScore >= 0.72) {
      vetoReasons.push(`Spoofing L2 detectado (${Math.round(snap.spoofScore * 100)}%)`);
    }
    if (snap.liqCascadeScore >= 0.78) {
      vetoReasons.push(`Cascada de liquidación activa (${Math.round(snap.liqCascadeScore * 100)}%)`);
    }
    if (candidateSign > 0 && snap.fundingZScore > 2.4 && snap.basisBps > 10) {
      vetoReasons.push(`Largos saturados (Funding Z=${snap.fundingZScore.toFixed(2)})`);
    }
    if (candidateSign < 0 && snap.fundingZScore < -2.4 && snap.basisBps < -10) {
      vetoReasons.push(`Cortos saturados (Funding Z=${snap.fundingZScore.toFixed(2)})`);
    }
    if (snap.barCount1m < 20 && snap.mid <= 0) {
      vetoReasons.push('Datos de mercado insuficientes');
    }

    let direction: DecisionDirection = 'HOLD';
    if (vetoReasons.length > 0 && Math.abs(confluenceScore) >= 0.12) {
      direction = 'VETO';
    } else if (
      Math.abs(confluenceScore) >= 0.18 &&
      alignedFamilies >= cfg.minConfluenceFamilies &&
      conditionalProb >= cfg.metaProbabilityThreshold &&
      ttlState !== 'EXPIRED_BLOCKED'
    ) {
      direction = candidateSign > 0 ? 'LONG' : 'SHORT';
    }

    // ------------------------------------------------------------
    // CAPA 3: Fractional Kelly, Volatility Targeting, Heat & ALO/IOC
    // ------------------------------------------------------------
    const kellyRaw = Math.max(0, (conditionalProb * expectedPayoffR - (1 - conditionalProb)) / expectedPayoffR);
    const kellyAdjustedSizeMult = clamp(kellyRaw * cfg.kellyFraction * 2.5, 0, cfg.maxRiskPerTradePct);

    const baselineAtr = Math.max(snap.atrP90 * 0.65, 0.08);
    const currentAtr = Math.max(snap.atrPct, 0.04);
    const volTargetMult = clamp((baselineAtr / currentAtr) * cfg.volTargetAtrMult, 0.25, 1.5);

    const remainingHeat = Math.max(0, cfg.maxPortfolioHeatPct - portfolio.currentHeatPct);
    const heatFactor = clamp(remainingHeat / Math.max(cfg.maxRiskPerTradePct, 0.1), 0, 1);
    const corrPenalty =
      snap.symbol !== 'BTC' && Math.abs(snap.btcCorrelation) >= cfg.maxCorrelatedExposure && portfolio.correlatedExposure >= cfg.maxCorrelatedExposure
        ? 0.5
        : 1.0;
    const ttlFactor = ttlState === 'EXPIRED_DEFENSIVE' ? 0.5 : ttlState === 'EXPIRED_BLOCKED' ? 0 : 1.0;

    let finalSizeMult = 0;
    if (direction === 'LONG' || direction === 'SHORT') {
      finalSizeMult = clamp(kellyAdjustedSizeMult * volTargetMult * heatFactor * corrPenalty * ttlFactor, 0, cfg.maxRiskPerTradePct);
    }

    let recommendedOrderType: OrderType = 'ALO';
    if (cfg.executionMode === 'ALO') {
      recommendedOrderType = 'ALO';
    } else if (cfg.executionMode === 'IOC') {
      recommendedOrderType = 'IOC';
    } else {
      const urgentImpulse = activeRegimeEntry.regime === 'IMPULSO' && snap.tapeVelocity > 3.0;
      const adverseHigh = portfolio.recentAdverseFillRate >= cfg.adverseFillRateThreshold;
      const wideSpread = snap.spreadBps > 5.5;
      recommendedOrderType = urgentImpulse || adverseHigh || wideSpread ? 'IOC' : 'ALO';
    }

    const slAtrMult =
      activeRegimeEntry.regime === 'CAOS'
        ? 1.9
        : activeRegimeEntry.regime === 'IMPULSO'
          ? 1.6
          : 1.2;
    const tpAtrMult = Number((slAtrMult * expectedPayoffR).toFixed(2));

    this.prevSnapshots.set(snap.symbol, snap);

    const inferenceMs = Math.max(0, (typeof performance !== 'undefined' ? performance.now() : Date.now()) - start);

    return {
      symbol: snap.symbol,
      ts: snap.ts,
      inferenceMs,
      regime: activeRegimeEntry.regime,
      regimeConfidence: activeRegimeEntry.confidence,
      regimeExpiresAt: activeRegimeEntry.expiresAt,
      ttlState,
      direction,
      conditionalProb,
      expectedPayoffR,
      confluenceScore,
      alignedFamilies,
      familyBreakdown,
      readings: allReadings,
      vetoReasons,
      kellyRaw,
      kellyAdjustedSizeMult,
      volTargetMult,
      finalSizeMult,
      recommendedOrderType,
      slAtrMult,
      tpAtrMult,
      timeStopBars: cfg.timeStopBars,
      featureVector,
    };
  }
}

export function classifyRegime(snap: MarketSnapshot): { regime: Regime; confidence: number } {
  const atrRatio = snap.atrP90 > 0 ? snap.atrPct / snap.atrP90 : 1;

  if (snap.liqCascadeScore >= 0.65 || (atrRatio >= 1.15 && snap.spreadBps >= 8) || atrRatio >= 1.45) {
    const conf = clamp(0.6 + 0.25 * Math.min(1, snap.liqCascadeScore) + 0.15 * Math.min(1, atrRatio - 1), 0.55, 0.98);
    return { regime: 'CAOS', confidence: conf };
  }

  if (snap.adx14 >= 24 && Math.abs(snap.return15mBps) >= Math.max(12, snap.atrPct * 120)) {
    const conf = clamp(0.55 + ((snap.adx14 - 20) / 40) * 0.4, 0.55, 0.96);
    return { regime: 'IMPULSO', confidence: conf };
  }

  const conf = clamp(0.55 + (1 - Math.min(snap.adx14, 30) / 30) * 0.35, 0.52, 0.94);
  return { regime: 'RANGO', confidence: conf };
}

export function computeBayesianCalibration(
  priorWeight: number,
  tradesCount: number,
  expectancyR: number,
  profitFactor: number,
  fillRate: number,
  cfg: QuantEngineConfig = DEFAULT_QUANT_CONFIG,
  manualOverrideWeight: number | null = null,
): BayesianCalibration {
  const fleetWeight = clamp(
    0.4 + expectancyR * 0.65 + (Math.min(profitFactor, 3) - 1) * 0.35 + (fillRate - 0.5) * 0.2,
    0.1,
    2.2,
  );
  const rawAlpha = tradesCount / (tradesCount + Math.max(1, cfg.bayesianK));
  const alpha = clamp(rawAlpha, 0, 1 - cfg.minHistoricalAnchorRatio);
  const finalWeight = (1 - alpha) * priorWeight + alpha * fleetWeight;

  let status: BayesianCalibration['status'] = 'ACTIVE';
  if (tradesCount >= 20 && expectancyR < -0.15) {
    status = 'AUTO_PAUSED';
  } else if (tradesCount >= 10 && expectancyR < 0.05) {
    status = 'PENALIZED';
  }

  return {
    priorWeight,
    fleetWeight,
    alpha,
    finalWeight,
    tradesCount,
    expectancyR,
    profitFactor,
    fillRate,
    status,
    manualOverrideWeight,
  };
}

export function buildBaselineBrainPackage(revision = 1): TugBrainPackage {
  const strategyWeights: Record<string, BayesianCalibration> = {};
  for (let i = 0; i < STRATEGY_REGISTRY.length; i++) {
    const def = STRATEGY_REGISTRY[i];
    strategyWeights[def.id] = {
      priorWeight: def.defaultPriorWeight,
      fleetWeight: def.defaultPriorWeight,
      alpha: 0,
      finalWeight: def.defaultPriorWeight,
      tradesCount: 0,
      expectancyR: 0,
      profitFactor: 1,
      fillRate: 1,
      status: 'ACTIVE',
      manualOverrideWeight: null,
    };
  }

  return {
    schemaVersion: SCHEMA_VERSION,
    brainId: BRAIN_ID,
    revision,
    createdAt: Date.now(),
    status: 'CHAMPION',
    quantConfig: { ...DEFAULT_QUANT_CONFIG },
    strategyWeights,
    metaWeights: [...BASELINE_META_WEIGHTS],
    metaBias: BASELINE_META_BIAS,
    featureMask: new Array(16).fill(true),
    redTeamReport: null,
    sha256: 'baseline-unsealed',
    hmacSignature: 'unsigned-baseline',
  };
}
