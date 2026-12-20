import type { QuantEngineConfig, StrategyFamilyId } from './types.ts';

export const TUG_WATERMARK = 'tug777' as const;

export const BRAIN_ID = 'TUG777-CORE' as const;
export const SCHEMA_VERSION = '1.0.0' as const;

export const HYPERLIQUID_WS_URL = 'wss://api.hyperliquid.xyz/ws' as const;
export const HYPERLIQUID_INFO_URL = 'https://api.hyperliquid.xyz/info' as const;

export const DEFAULT_SYMBOLS = ['BTC', 'ETH', 'SOL'] as const;

export const UI_EMIT_INTERVAL_MS = 100; // 10 Hz
export const REST_MAX_CONCURRENT = 2;
export const REST_MIN_SPACING_MS = 280;

export const DEFAULT_QUANT_CONFIG: QuantEngineConfig = {
  timingMode: 'HYBRID',
  regimeTtlSec: 300,
  ttlExpiredAction: 'DEFENSIVE_HALF',

  metaProbabilityThreshold: 0.72,
  minConfluenceFamilies: 3,

  kellyFraction: 0.35,
  maxRiskPerTradePct: 1.5,
  volTargetAtrMult: 1.0,
  maxPortfolioHeatPct: 6.0,
  maxCorrelatedExposure: 0.80,
  executionMode: 'AUTO',
  adverseFillRateThreshold: 0.35,
  timeStopBars: 18,
  bayesianK: 18,
  minHistoricalAnchorRatio: 0.35,
};

export interface FamilyMeta {
  id: StrategyFamilyId;
  code: string;
  label: string;
  expectedCount: number;
}

export const STRATEGY_FAMILIES: readonly FamilyMeta[] = [
  { id: 'ORDER_FLOW', code: 'F1', label: 'Order Flow & Microestructura L2', expectedCount: 10 },
  { id: 'STRUCTURE_SMC', code: 'F2', label: 'Estructura, Liquidez & SMC/ICT', expectedCount: 10 },
  { id: 'WYCKOFF_AMT', code: 'F3', label: 'Wyckoff & Market Profile AMT', expectedCount: 6 },
  { id: 'TREND_MOMENTUM', code: 'F4', label: 'Tendencia, Momentum & Volatilidad', expectedCount: 8 },
  { id: 'MEAN_REVERSION', code: 'F5', label: 'Reversión a la Media & Rango', expectedCount: 7 },
  { id: 'DERIVATIVES_HL', code: 'F6', label: 'Derivados & Perpetuos HL', expectedCount: 7 },
  { id: 'SESSIONS_KILLZONES', code: 'F7', label: 'Sesiones & Killzones', expectedCount: 4 },
  { id: 'STAT_CROSS_PERP', code: 'F8', label: 'Estadístico & Cross-Perp', expectedCount: 4 },
  { id: 'FORGE_CUSTOM', code: 'FJ', label: 'Forja Declarativa JSON', expectedCount: 0 },
] as const;

export const FAMILY_LABEL_MAP: Record<StrategyFamilyId, string> = {
  ORDER_FLOW: 'Order Flow & Microestructura L2',
  STRUCTURE_SMC: 'Estructura, Liquidez & SMC/ICT',
  WYCKOFF_AMT: 'Wyckoff & Market Profile AMT',
  TREND_MOMENTUM: 'Tendencia, Momentum & Volatilidad',
  MEAN_REVERSION: 'Reversión a la Media & Rango',
  DERIVATIVES_HL: 'Derivados & Perpetuos HL',
  SESSIONS_KILLZONES: 'Sesiones & Killzones',
  STAT_CROSS_PERP: 'Estadístico & Cross-Perp',
  FORGE_CUSTOM: 'Forja Declarativa JSON',
};

// 16 features normalizadas del MarketSnapshot que entran al Meta-Labeler logístico
export const BRAIN_FEATURE_NAMES: readonly string[] = [
  'l2_imbalance',
  'spoof_pressure',
  'cvd_slope_norm',
  'aggressive_buy_bias',
  'spread_penalty',
  'basis_z',
  'atr_regime_ratio',
  'adx_norm',
  'ema_stack_bias',
  'rsi_centered',
  'vwap_zscore',
  'value_area_pos',
  'oi_delta_norm',
  'funding_z_clamped',
  'liq_cascade',
  'cross_perp_edge',
] as const;

// Pesos iniciales equilibrados (priors antes del entrenamiento Walk-Forward / Fleet)
export const BASELINE_META_WEIGHTS: readonly number[] = [
  0.42, // l2_imbalance
  -0.38, // spoof_pressure
  0.55, // cvd_slope_norm
  0.48, // aggressive_buy_bias
  -0.30, // spread_penalty
  0.18, // basis_z
  -0.14, // atr_regime_ratio
  0.32, // adx_norm
  0.50, // ema_stack_bias
  0.22, // rsi_centered
  -0.26, // vwap_zscore
  0.24, // value_area_pos
  0.28, // oi_delta_norm
  -0.34, // funding_z_clamped
  -0.45, // liq_cascade
  0.36, // cross_perp_edge
] as const;

export const BASELINE_META_BIAS = 0.05;

export const NUMERIC_SNAPSHOT_FIELDS: readonly string[] = [
  'mid',
  'markPx',
  'oraclePx',
  'spreadBps',
  'basisBps',
  'bidDepth5',
  'askDepth5',
  'l2Imbalance',
  'wallBidRatio',
  'wallAskRatio',
  'spoofScore',
  'cvd',
  'cvdSlope',
  'delta1m',
  'tapeVelocity',
  'aggressiveBuyRatio',
  'atr14',
  'atrPct',
  'atrP90',
  'adx14',
  'ema9',
  'ema21',
  'ema50',
  'ema200',
  'rsi14',
  'bbUpper',
  'bbLower',
  'bbWidthPct',
  'keltnerUpper',
  'keltnerLower',
  'donchianHigh20',
  'donchianLow20',
  'swingHigh',
  'swingLow',
  'pdh',
  'pdl',
  'fvgBias',
  'orderBlockDistBps',
  'vwap',
  'vwapStd1',
  'vwapStd2',
  'poc',
  'vah',
  'val',
  'openInterest',
  'oiDeltaPct',
  'fundingRate',
  'fundingZScore',
  'liqCascadeScore',
  'btcBeta',
  'leaderLagBps',
  'pairSpreadZScore',
  'relStrengthRank',
  'btcCorrelation',
  'lastClose1m',
  'lastOpen1m',
  'lastHigh1m',
  'lastLow1m',
  'lastVolume1m',
  'prevClose1m',
  'prevVolume1m',
  'ema9_5m',
  'ema21_5m',
  'ema50_15m',
  'rsi14_5m',
  'atr14_5m',
  'return1mBps',
  'return5mBps',
  'return15mBps',
] as const;

export const INDEXED_DB_NAME = 'tug777_brain_foundry_db' as const;
export const INDEXED_DB_VERSION = 3 as const;

export const DB_STORES = [
  'candles',
  'fleet_fills',
  'quarantine_fills',
  'corpus_docs',
  'ghost_signals',
  'brain_revisions',
  'custom_strategies',
  'agent_logs',
] as const;

export const EXTENDED_DB_STORES = [
  ...DB_STORES,
  'funding_history',
  'counter_examples',
  'fleet_bots',
  'app_settings',
] as const;

export type DbStoreName = (typeof EXTENDED_DB_STORES)[number];

export const QUICK_PERPS = ['BTC', 'ETH', 'SOL', 'XRP', 'ENA', 'XMR', 'TAO', 'kPEPE'] as const;

export const HL_UNIVERSE_TOP54: readonly string[] = [
  'BTC', 'ETH', 'SOL', 'XRP', 'ENA', 'XMR', 'TAO', 'kPEPE', 'HYPE', 'SUI',
  'DOGE', 'AVAX', 'LINK', 'ARB', 'OP', 'APT', 'INJ', 'TIA', 'SEI', 'NEAR',
  'AAVE', 'UNI', 'MKR', 'LDO', 'PENDLE', 'RUNE', 'FET', 'RENDER', 'WIF', 'kBONK',
  'kSHIB', 'kFLOKI', 'TRX', 'LTC', 'BCH', 'DOT', 'ATOM', 'ADA', 'MATIC', 'FIL',
  'STX', 'JUP', 'PYTH', 'W', 'STRK', 'BLUR', 'DYDX', 'GMX', 'CRV', 'SNX',
  'ONDO', 'JTO', 'MEME', 'ORDI',
] as const;

