import { DEFAULT_QUANT_CONFIG } from './constants.ts';
import { STRATEGY_REGISTRY } from './strategies/registry.ts';
import type {
  BayesianCalibration,
  CalibrationLayerInputs,
  CalibrationStatus,
  ForensicAuditSummary,
  QuantEngineConfig,
} from './types.ts';

function clamp(v: number, min: number, max: number): number {
  return v < min ? min : v > max ? max : v;
}

function perfToMultiplier(expectancyR: number, profitFactor: number, fillRate = 1): number {
  const expTerm = expectancyR * 0.60;
  const pfTerm = (clamp(profitFactor, 0.2, 2.8) - 1.0) * 0.35;
  const fillTerm = (clamp(fillRate, 0.2, 1.0) - 0.75) * 0.25;
  return clamp(0.85 + expTerm + pfTerm + fillTerm, 0.30, 1.50);
}

/**
 * Calibración Integral Bayesiana basada exclusivamente en datos reales:
 *   1) Base Histórica real de Hyperliquid (OOS)
 *   2) Doctrina del Corpus (prior)
 *   3) Fills reales ingeridos (userFills / JSON / CSV auditados por CÓRTEX)
 *   4) Supervivencia Red Team (Walk-Forward OOS)
 *
 * Fórmula exacta:
 *   W_sistema = (1 - alpha) * W_previo + alpha * W_flota
 *   alpha = n / (n + k)   (k configurable en QuantEngineConfig, default 18)
 */
export function calibrateStrategyIntegral(
  input: CalibrationLayerInputs,
  cfg: QuantEngineConfig = DEFAULT_QUANT_CONFIG,
): BayesianCalibration {
  const k = Math.max(1, cfg.bayesianK);
  const n = Math.max(0, input.fleetTrades);
  const alpha = n / (n + k);

  // Capas 1 + 2 + 3 → W_previo
  const histScore =
    input.historicalTrades > 0
      ? perfToMultiplier(input.historicalOosR, input.historicalProfitFactor, 1)
      : input.corpusPriorWeight;
  const ghostScore =
    input.ghostTrades > 0
      ? perfToMultiplier(input.ghostExpectancyR, input.ghostProfitFactor, 1)
      : histScore;

  // Bloqueo Día 1: solo con backtest/corpus, W_previo nunca supera 1.00x y se acota en [0.50, 1.00]
  const rawPriorBlend =
    0.45 * clamp(input.corpusPriorWeight, 0.50, 1.00) +
    0.30 * clamp(histScore, 0.50, 1.00) +
    0.25 * clamp(ghostScore, 0.50, 1.00);
  const priorWeight = clamp(rawPriorBlend, 0.50, 1.00);

  // Capa 4 → W_flota (forense saneado)
  const fleetWeight =
    n > 0
      ? perfToMultiplier(input.fleetExpectancyR, input.fleetProfitFactor, input.fleetFillRate)
      : priorWeight;

  // Mezcla Bayesiana continua
  let wSystem = (1 - alpha) * priorWeight + alpha * fleetWeight;

  // Asimetría de protección:
  // A) Recorte rápido sin esperar cuota mínima de pérdidas
  const ghostNegative =
    input.ghostTrades >= 3 && (input.ghostExpectancyR < 0 || input.ghostProfitFactor < 1.0);
  const fleetNegative =
    input.fleetTrades >= 2 && (input.fleetExpectancyR < 0 || input.fleetProfitFactor < 1.0);
  const severeNegative =
    (input.ghostTrades >= 6 && input.ghostExpectancyR < -0.25) ||
    (input.fleetTrades >= 5 && input.fleetExpectancyR < -0.25);

  let status: CalibrationStatus = 'ACTIVE';
  if (severeNegative || input.redTeamMultiplier <= 0.01) {
    wSystem = Math.min(wSystem, input.redTeamMultiplier <= 0.01 ? 0 : 0.50);
    status = input.redTeamMultiplier <= 0.01 ? 'AUTO_PAUSED' : 'PENALIZED';
  } else if (ghostNegative || fleetNegative) {
    wSystem = Math.min(wSystem, Math.max(0.50, wSystem * 0.78));
    status = 'PENALIZED';
  }

  // B) Subida ganada (1.01x a 1.50x): exige evidencia positiva real en Histórico OOS + Trades reales
  const earnedUpgrade =
    input.historicalTrades > 0 &&
    input.historicalOosR > 0 &&
    input.fleetTrades >= 3 &&
    input.fleetExpectancyR > 0 &&
    input.redTeamMultiplier >= 0.85;

  if (earnedUpgrade) {
    wSystem = clamp(wSystem * input.redTeamMultiplier, 0.50, 1.50);
  } else if (status !== 'AUTO_PAUSED') {
    wSystem = clamp(wSystem * Math.min(1, input.redTeamMultiplier), 0.50, 1.00);
  }

  // Respeta siempre cualquier manualOverrideWeight !== null
  const finalWeight =
    input.manualOverrideWeight !== null
      ? clamp(input.manualOverrideWeight, 0, 2.0)
      : wSystem;

  return {
    priorWeight,
    fleetWeight,
    alpha,
    finalWeight,
    tradesCount: n,
    expectancyR: n > 0 ? input.fleetExpectancyR : input.ghostTrades > 0 ? input.ghostExpectancyR : input.historicalOosR,
    profitFactor: n > 0 ? input.fleetProfitFactor : input.ghostTrades > 0 ? input.ghostProfitFactor : input.historicalProfitFactor,
    fillRate: input.fleetFillRate,
    status: input.manualOverrideWeight !== null ? 'ACTIVE' : status,
    manualOverrideWeight: input.manualOverrideWeight,
  };
}

export function recalibrateAllStrategies(
  existingWeights: Record<string, BayesianCalibration>,
  forensic: ForensicAuditSummary | null,
  cfg: QuantEngineConfig,
  historicalByStrat: Record<string, { oosR: number; pf: number; trades: number }> = {},
  prunedByRedTeam: Set<string> = new Set(),
): Record<string, BayesianCalibration> {
  const out: Record<string, BayesianCalibration> = {};

  for (let i = 0; i < STRATEGY_REGISTRY.length; i++) {
    const def = STRATEGY_REGISTRY[i];
    const prev = existingWeights[def.id];
    const fStat = forensic?.byStrategy[def.id];
    const hStat = historicalByStrat[def.id];

    const layerInputs: CalibrationLayerInputs = {
      strategyId: def.id,
      historicalOosR: hStat?.oosR ?? 0,
      historicalProfitFactor: hStat?.pf ?? 1,
      historicalTrades: hStat?.trades ?? 0,
      corpusPriorWeight: clamp(def.defaultPriorWeight * 0.85, 0.50, 1.00),
      ghostExpectancyR: 0,
      ghostProfitFactor: 1.0,
      ghostTrades: 0,
      fleetExpectancyR: fStat?.expectancyR ?? 0,
      fleetProfitFactor: fStat?.profitFactor ?? 1,
      fleetTrades: fStat?.trades ?? 0,
      fleetFillRate: fStat?.fillRate ?? 1,
      redTeamMultiplier: prunedByRedTeam.has(def.id) ? 0 : 1,
      manualOverrideWeight: prev?.manualOverrideWeight ?? null,
    };

    out[def.id] = calibrateStrategyIntegral(layerInputs, cfg);
  }

  // Preserva también reglas personalizadas de la Forja JSON
  for (const [id, prev] of Object.entries(existingWeights)) {
    if (out[id]) continue;
    const fStat = forensic?.byStrategy[id];
    out[id] = calibrateStrategyIntegral(
      {
        strategyId: id,
        historicalOosR: 0,
        historicalProfitFactor: 1,
        historicalTrades: 0,
        corpusPriorWeight: clamp(prev.priorWeight, 0.50, 1.00),
        ghostExpectancyR: 0,
        ghostProfitFactor: 1.0,
        ghostTrades: 0,
        fleetExpectancyR: fStat?.expectancyR ?? 0,
        fleetProfitFactor: fStat?.profitFactor ?? 1,
        fleetTrades: fStat?.trades ?? 0,
        fleetFillRate: fStat?.fillRate ?? 1,
        redTeamMultiplier: prunedByRedTeam.has(id) ? 0 : 1,
        manualOverrideWeight: prev.manualOverrideWeight,
      },
      cfg,
    );
  }

  return out;
}
