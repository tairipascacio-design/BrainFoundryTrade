export type Regime = 'RANGO' | 'IMPULSO' | 'CAOS';

export type SessionTag = 'ASIA' | 'LONDON' | 'NY' | 'FUNDING_WINDOW';

export type BosChochState =
  | 'NONE'
  | 'BOS_BULL'
  | 'BOS_BEAR'
  | 'CHOCH_BULL'
  | 'CHOCH_BEAR';

export type TimingMode = 'ON_CANDLE' | 'HYBRID' | 'INTRA_CANDLE';

export type TtlExpiredAction = 'DEFENSIVE_HALF' | 'BLOCK_NEW_ENTRIES';

export type TtlState = 'VALID' | 'EXPIRED_DEFENSIVE' | 'EXPIRED_BLOCKED';

export type ExecutionMode = 'AUTO' | 'ALO' | 'IOC';

export type OrderType = 'ALO' | 'IOC';

export type DecisionDirection = 'LONG' | 'SHORT' | 'HOLD' | 'VETO';

export type CalibrationStatus = 'ACTIVE' | 'PENALIZED' | 'AUTO_PAUSED';

export type BrainStatus = 'STAGING' | 'CHAMPION' | 'ARCHIVED';

export type StrategyFamilyId =
  | 'ORDER_FLOW'
  | 'STRUCTURE_SMC'
  | 'WYCKOFF_AMT'
  | 'TREND_MOMENTUM'
  | 'MEAN_REVERSION'
  | 'DERIVATIVES_HL'
  | 'SESSIONS_KILLZONES'
  | 'STAT_CROSS_PERP'
  | 'FORGE_CUSTOM';

export type CandleInterval = '1m' | '5m' | '15m' | '1h';

export interface CandleBar {
  symbol: string;
  interval: CandleInterval;
  t: number; // open timestamp ms
  T: number; // close timestamp ms
  o: number;
  h: number;
  l: number;
  c: number;
  v: number; // base volume
  n: number; // trade count
  closed: boolean;
}

export interface L2Level {
  px: number;
  sz: number;
  n: number;
}

export interface L2BookSnapshot {
  symbol: string;
  time: number;
  bids: L2Level[];
  asks: L2Level[];
}

export interface TradeTick {
  symbol: string;
  side: 'B' | 'A'; // B = aggressive buy (lifting ask), A = aggressive sell (hitting bid)
  px: number;
  sz: number;
  time: number;
  tid: number;
}

export interface AssetCtxData {
  symbol: string;
  markPx: number;
  oraclePx: number;
  midPx: number;
  funding: number;
  openInterest: number;
  prevDayPx: number;
  dayNtlVlm: number;
  premium: number;
  updatedAt: number;
}

export interface FundingHistoryEntry {
  coin: string;
  fundingRate: number;
  premium: number;
  time: number;
}

export interface MarketSnapshot {
  symbol: string;

  // Precio y libro L2
  mid: number;
  markPx: number;
  oraclePx: number;
  spreadBps: number;
  basisBps: number;
  bidDepth5: number;
  askDepth5: number;
  l2Imbalance: number; // [-1, +1]
  wallBidRatio: number;
  wallAskRatio: number;
  spoofScore: number; // [0, 1]

  // Tape y flujo
  cvd: number;
  cvdSlope: number;
  delta1m: number;
  tapeVelocity: number; // trades / sec
  aggressiveBuyRatio: number; // [0, 1]

  // Estructura y velas (1m, 5m, 15m)
  atr14: number;
  atrPct: number;
  atrP90: number;
  adx14: number;
  ema9: number;
  ema21: number;
  ema50: number;
  ema200: number;
  rsi14: number;
  bbUpper: number;
  bbLower: number;
  bbWidthPct: number;
  keltnerUpper: number;
  keltnerLower: number;
  donchianHigh20: number;
  donchianLow20: number;
  swingHigh: number;
  swingLow: number;
  pdh: number;
  pdl: number;
  fvgBias: number; // [-1, +1]
  orderBlockDistBps: number;
  bosChochState: BosChochState;

  // Market Profile / AMT
  vwap: number;
  vwapStd1: number;
  vwapStd2: number;
  poc: number;
  vah: number;
  val: number;
  poorHigh: boolean;
  poorLow: boolean;

  // Derivados HL
  openInterest: number;
  oiDeltaPct: number;
  fundingRate: number;
  fundingZScore: number;
  liqCascadeScore: number; // [0, 1]

  // Sesiones & Cross-Perp
  sessionTag: SessionTag;
  btcBeta: number;
  leaderLagBps: number;
  pairSpreadZScore: number;
  relStrengthRank: number; // [1 = strongest, N = weakest]
  btcCorrelation: number; // [-1, +1]

  // Contexto interno adicional (de lectura directa para estrategias/forja)
  lastClose1m: number;
  lastOpen1m: number;
  lastHigh1m: number;
  lastLow1m: number;
  lastVolume1m: number;
  prevClose1m: number;
  prevVolume1m: number;
  ema9_5m: number;
  ema21_5m: number;
  ema50_15m: number;
  rsi14_5m: number;
  atr14_5m: number;
  return1mBps: number;
  return5mBps: number;
  return15mBps: number;
  barCount1m: number;

  // Sincronía
  ts: number;
  candleClosed1m: boolean;
  candleClosed5m: boolean;
}

export interface StrategyReading {
  id: string;
  family: StrategyFamilyId;
  score: number; // -1.0 a +1.0
  confidence: number; // 0 a 1
  active: boolean;
  reason: string;
}

export interface StrategyDefinition {
  id: string;
  name: string;
  family: StrategyFamilyId;
  description: string;
  defaultPriorWeight: number;
  evaluate: (snap: MarketSnapshot, prev?: MarketSnapshot | null) => StrategyReading;
}

export interface QuantEngineConfig {
  // Capa 1 (Contexto)
  timingMode: TimingMode;
  regimeTtlSec: number; // default 300
  ttlExpiredAction: TtlExpiredAction;

  // Capa 2 (Compuerta Meta-Labeling)
  metaProbabilityThreshold: number; // default 0.72, rango 0.50–0.90
  minConfluenceFamilies: number; // default 3

  // Capa 3 (Tamaño y Ejecución)
  kellyFraction: number; // default 0.35, rango 0.10–0.60
  maxRiskPerTradePct: number; // default 1.5
  volTargetAtrMult: number; // default 1.0
  maxPortfolioHeatPct: number; // default 6.0
  maxCorrelatedExposure: number; // default 0.80
  executionMode: ExecutionMode;
  adverseFillRateThreshold: number; // default 0.35
  timeStopBars: number; // default 18
  bayesianK: number; // default 18
  minHistoricalAnchorRatio: number; // default 0.35
}

export interface BayesianCalibration {
  priorWeight: number;
  fleetWeight: number;
  alpha: number;
  finalWeight: number;
  tradesCount: number;
  expectancyR: number;
  profitFactor: number;
  fillRate: number;
  status: CalibrationStatus;
  manualOverrideWeight: number | null;
}

export interface FamilyBreakdown {
  family: StrategyFamilyId;
  label: string;
  activeCount: number;
  totalCount: number;
  weightedScore: number; // [-1, +1]
  avgConfidence: number; // [0, 1]
  bullishCount: number;
  bearishCount: number;
}

export interface BrainDecision {
  symbol: string;
  ts: number;
  inferenceMs: number;

  // Capa 1
  regime: Regime;
  regimeConfidence: number;
  regimeExpiresAt: number;
  ttlState: TtlState;

  // Capa 2
  direction: DecisionDirection;
  conditionalProb: number; // p en [0, 1]
  expectedPayoffR: number; // b > 0
  confluenceScore: number; // [-1, +1]
  alignedFamilies: number;
  familyBreakdown: FamilyBreakdown[];
  readings: StrategyReading[];
  vetoReasons: string[];

  // Capa 3
  kellyRaw: number;
  kellyAdjustedSizeMult: number;
  volTargetMult: number;
  finalSizeMult: number;
  recommendedOrderType: OrderType;
  slAtrMult: number;
  tpAtrMult: number;
  timeStopBars: number;

  // Telemetría de vector de entrada
  featureVector: number[];
}

export interface RedTeamReport {
  passed: boolean;
  evaluatedAt: number;
  sampleTrades: number;
  winRate: number;
  netExpectancyR: number;
  maxDrawdownPct: number;
  sharpeRatio: number;
  profitFactor: number;
  wickSurvivalRate: number;
  notes: string[];
}

export interface TugBrainPackage {
  schemaVersion: string;
  brainId: 'TUG777-CORE';
  revision: number;
  createdAt: number;
  status: BrainStatus;
  quantConfig: QuantEngineConfig;
  strategyWeights: Record<string, BayesianCalibration>;
  metaWeights: number[];
  metaBias: number;
  featureMask: boolean[];
  redTeamReport: RedTeamReport | null;
  sha256: string;
  hmacSignature: string;
}

export interface FleetFillRecord {
  id: string;
  botId: string;
  walletAddress: string;
  symbol: string;
  side: 'B' | 'A';
  px: number;
  sz: number;
  fee: number;
  closedPnl: number;
  rMultiple: number | null;
  strategyId: string | null;
  orderType: OrderType;
  adverseFill: boolean;
  time: number;
  importedAt: number;
}

export interface QuarantineRecord {
  id: string;
  source: string;
  reason: string;
  payload: unknown;
  ts: number;
}

export type CorpusCategory =
  | 'RISK_MANAGEMENT'
  | 'L2_MICROSTRUCTURE'
  | 'DERIVATIVES_TRAPS'
  | 'EXPECTANCY_DISCIPLINE'
  | 'WICK_CONTAINMENT'
  | 'CUSTOM';

export interface CorpusEntry {
  id: string;
  title: string;
  category: CorpusCategory;
  format: 'md' | 'txt' | 'json';
  content: string;
  tags: string[];
  summary: string;
  createdAt: number;
  updatedAt: number;
  isSeed: boolean;
}

export interface GhostSignalRecord {
  id: string;
  symbol: string;
  ts: number;
  regime: Regime;
  direction: DecisionDirection;
  conditionalProb: number;
  expectedPayoffR: number;
  entryMid: number;
  slAtrMult: number;
  tpAtrMult: number;
  finalSizeMult: number;
  recommendedOrderType: OrderType;
  vetoReasons: string[];
}

export type AgentState = 'IDLE' | 'CONNECTING' | 'RUNNING' | 'BACKOFF' | 'ERROR';

export interface AgentStatus {
  agentId: string;
  name: string;
  state: AgentState;
  lastHeartbeat: number;
  messagesPerSec: number;
  queueDepth: number;
  inFlightRequests: number;
  rateLimitBackoffMs: number;
  detail: string;
}

export interface AgentLogEntry {
  id: string;
  agentId: string;
  level: 'INFO' | 'WARN' | 'ERROR';
  message: string;
  ts: number;
}

export type CustomStrategyOperator = 'gt' | 'lt' | 'between' | 'cross';

export type NumericSnapshotKey = {
  [K in keyof MarketSnapshot]: MarketSnapshot[K] extends number ? K : never;
}[keyof MarketSnapshot];

export interface CustomStrategyCondition {
  field: NumericSnapshotKey;
  operator: CustomStrategyOperator;
  value?: number; // usado por gt, lt
  min?: number; // usado por between
  max?: number; // usado por between
  compareField?: NumericSnapshotKey; // usado por cross (prev[field] vs curr[field] contra compareField o value)
  crossDirection?: 'ABOVE' | 'BELOW'; // usado por cross
}

export interface CustomStrategyRule {
  id: string;
  name: string;
  description: string;
  enabled: boolean;
  family: 'FORGE_CUSTOM';
  direction: 'LONG' | 'SHORT';
  logic: 'ALL' | 'ANY';
  conditions: CustomStrategyCondition[];
  scoreMagnitude: number; // [0.1, 1.0]
  confidence: number; // [0.1, 1.0]
  createdAt: number;
  updatedAt: number;
}

export interface PortfolioContext {
  currentHeatPct: number;
  correlatedExposure: number; // [0, 1]
  recentAdverseFillRate: number; // [0, 1]
}

export interface StoreCounts {
  candles: number;
  fleet_fills: number;
  quarantine_fills: number;
  corpus_docs: number;
  ghost_signals: number;
  brain_revisions: number;
  custom_strategies: number;
  agent_logs: number;
}

export type WorkerInMessage =
  | { type: 'START'; symbols: string[] }
  | { type: 'STOP' }
  | { type: 'ROTATE_SYMBOLS'; symbols: string[] }
  | { type: 'REQUEST_USER_FILLS'; user: string; startTime: number }
  | { type: 'REQUEST_CANDLE_BACKFILL'; symbol: string; interval: CandleInterval; bars: number }
  | { type: 'REQUEST_FUNDING_BACKFILL'; symbol: string; days?: number };

export type WorkerOutMessage =
  | {
      type: 'SNAPSHOT_BATCH';
      snapshots: MarketSnapshot[];
      emittedAt: number;
    }
  | {
      type: 'CANDLES_BATCH';
      candles: CandleBar[];
    }
  | {
      type: 'USER_FILLS_BATCH';
      user: string;
      fills: Array<Record<string, unknown>>;
    }
  | {
      type: 'FUNDING_HISTORY_BATCH';
      symbol: string;
      entries: FundingHistoryEntry[];
    }
  | {
      type: 'AGENT_STATUS';
      agents: AgentStatus[];
    }
  | {
      type: 'WS_STATE';
      state: 'CONNECTING' | 'OPEN' | 'RECONNECTING' | 'CLOSED';
      reconnectAttempt: number;
      subscriptions: string[];
      lastMessageAt: number;
    }
  | {
      type: 'LOG';
      entry: AgentLogEntry;
    };

// ============================================================================
// TURNO 2 — Contratos de Forense CÓRTEX, Calibración 5 Capas, WarCore,
//           Red Team, Ghost Validator, Release Crypto y Orquestador Circular
// ============================================================================

export type OrchestratorAgentState = 'IDLE' | 'RUNNING' | 'OK' | 'WARN' | 'ERROR';

export interface ForensicFillRecord extends FleetFillRecord {
  cloid?: string;
  entryPrice: number;
  exitPrice: number;
  detectToExecMs: number;
  holdDurationMs: number;
  pnlBps: number;
  netPnlUsdc: number;
  cancelled: boolean;
  source: 'HYPERLIQUID_REST' | 'JSONL_IMPORT' | 'CSV_IMPORT' | 'API_DRAIN';
}

export interface ForensicAuditSummary {
  totalRaw: number;
  accepted: number;
  deduplicated: number;
  quarantined: number;
  cancelledCount: number;
  fillRate: number; // [0, 1]
  avgDetectToExecMs: number;
  avgHoldDurationMs: number;
  netPnlUsdc: number;
  avgPnlBps: number;
  expectancyR: number;
  profitFactor: number;
  byStrategy: Record<
    string,
    {
      trades: number;
      cancelled: number;
      fillRate: number;
      expectancyR: number;
      profitFactor: number;
      netPnlUsdc: number;
    }
  >;
  auditedAt: number;
}

export interface CalibrationLayerInputs {
  strategyId: string;
  // Capa 1: Base histórica real (OOS)
  historicalOosR: number;
  historicalProfitFactor: number;
  historicalTrades: number;
  // Capa 2: Doctrina del Corpus (prior)
  corpusPriorWeight: number;
  // Capa 3: Observación reservada (desactivada en modo solo datos reales)
  ghostExpectancyR: number;
  ghostProfitFactor: number;
  ghostTrades: number;
  // Capa 4: Forense saneado de la Flota
  fleetExpectancyR: number;
  fleetProfitFactor: number;
  fleetTrades: number;
  fleetFillRate: number;
  // Capa 5: Supervivencia Red Team
  redTeamMultiplier: number; // [0, 1]
  // Override manual del operador
  manualOverrideWeight: number | null;
}

export interface CounterExampleRecord {
  id: string;
  symbol: string;
  ts: number;
  entryMid: number;
  intendedDirection: 'LONG' | 'SHORT';
  vetoReasons: string[];
  features: number[];
  ret1mBps: number | null;
  ret5mBps: number | null;
  ret15mBps: number | null;
  labeled: boolean;
  labelR: number | null; // -1..+2 estimado tras fees/slippage
}

export interface DatasetBuildResult {
  builtAt: number;
  sampleCount: number;
  historicalAnchorCount: number;
  fleetCount: number;
  counterExampleCount: number;
  historicalAnchorRatio: number;
  minHistoricalAnchorRatio: number;
  anchorGatePassed: boolean;
  featureCount: number;
  featureMask: boolean[];
  featureVariance: number[];
  // Matrices planas Float64Array para el WarCore Worker
  featuresFlat: Float64Array; // length = sampleCount * featureCount
  labels: Float64Array; // 1 = win R>0, 0 = loss
  returnsR: Float64Array; // múltiplo R neto de fees y slippage
  timestamps: Float64Array; // orden temporal estricto para Walk-Forward
  sources: Uint8Array; // 0 = anchor, 1 = fleet, 2 = counter-example
  ohlcvOnly?: boolean;
}

export interface StressTestResult {
  id: 'VOL_3X' | 'SPREAD_2_5X' | 'DOUBLE_SLIPPAGE_DELAY';
  label: string;
  passed: boolean;
  expectancyR: number;
  profitFactor: number;
  maxDrawdownPct: number;
  sharpeRatio: number;
  survivalRate: number;
  detail: string;
}

export interface OosSplitMetric {
  fold: number;
  trainSamples: number;
  testSamples: number;
  executedTrades?: number;
  lowSample?: boolean;
  sampleStatus?: 'OK' | 'LOW_SAMPLE';
  expectancyR: number;
  profitFactor: number | null;
  sharpeRatio: number | null;
  deflatedSharpe?: number | null;
  winRate: number;
}

export type RedTeamVerdict = 'APPROVED' | 'VETOED';

export interface ExtendedRedTeamReport extends RedTeamReport {
  verdict: RedTeamVerdict;
  deflatedSharpe: number;
  prunedStrategies: string[];
  oosSplits: OosSplitMetric[];
  stressTests: StressTestResult[];
  vetoReasons: string[];
}

export interface GhostSimulatedTrade {
  id: string;
  slot: 'CHAMPION' | 'CHALLENGER';
  brainRevision: number;
  symbol: string;
  direction: 'LONG' | 'SHORT';
  orderType: OrderType;
  openedAt: number;
  closedAt: number;
  detectToExecMs: number;
  holdDurationMs: number;
  entryPx: number;
  exitPx: number;
  slPx: number;
  tpPx: number;
  sizeMult: number;
  partialTaken: boolean;
  feesBps: number;
  slippageBps: number;
  pnlBps: number;
  rMultiple: number;
  exitReason: 'TP' | 'SL' | 'TIME_STOP' | 'PARTIAL_TRAIL' | 'FORCE_CLOSE';
  strategyDrivers: string[];
}

export interface GhostSlotMetrics {
  slot: 'CHAMPION' | 'CHALLENGER';
  revision: number;
  openPositions: number;
  closedTrades: number;
  wins: number;
  winRate: number;
  expectancyR: number;
  profitFactor: number;
  netPnlBps: number;
  maxDrawdownR: number;
  avgLatencyMs: number;
  vetoedCount: number;
  pendingLabels: number;
  lastSignalAt: number;
}

export interface GhostValidatorSnapshot {
  running: boolean;
  champion: GhostSlotMetrics;
  challenger: GhostSlotMetrics;
  counterExamplesCaptured: number;
  counterExamplesLabeled: number;
}

export interface OrchestratorAgentStatus {
  agentId: string;
  code: string;
  name: string;
  role: string;
  state: OrchestratorAgentState;
  lastRunAt: number;
  lastDurationMs: number;
  detail: string;
}

export interface CircularCycleReport {
  cycleId: string;
  startedAt: number;
  completedAt: number;
  status: 'OK' | 'WARN' | 'ERROR';
  forensic: ForensicAuditSummary | null;
  datasetSummary: {
    sampleCount: number;
    historicalAnchorCount: number;
    fleetCount: number;
    counterExampleCount: number;
    historicalAnchorRatio: number;
    anchorGatePassed: boolean;
  } | null;
  candidateRevision: number | null;
  redTeamVerdict: RedTeamVerdict | null;
  redTeamReport: ExtendedRedTeamReport | null;
  promotedToGhost: boolean;
  notes: string[];
}

export type TrainerWorkerInMessage = {
  type: 'RUN_TRAIN_AND_REDTEAM';
  jobId: string;
  currentBrain: TugBrainPackage;
  featuresFlat: Float64Array;
  labels: Float64Array;
  returnsR: Float64Array;
  timestamps: Float64Array;
  sources: Uint8Array;
  sampleCount: number;
  featureCount: number;
  featureMask: boolean[];
  strategyCount: number;
  strategyMetrics: Array<{ id: string; trades: number; expectancyR: number; profitFactor: number }>;
  learningRate?: number;
  epochs?: number;
  l2Lambda?: number;
  ohlcvOnly?: boolean;
};

export type TrainerWorkerOutMessage =
  | {
      type: 'PROGRESS';
      jobId: string;
      stage: 'WARCORE' | 'RED_TEAM';
      pct: number;
      detail: string;
    }
  | {
      type: 'COMPLETE';
      jobId: string;
      candidateBrain: TugBrainPackage;
      redTeamReport: ExtendedRedTeamReport;
      trainLoss: number;
      valExpectancyR: number;
      durationMs: number;
    }
  | {
      type: 'ERROR';
      jobId: string;
      error: string;
    };

// ============================================================================
// TURNO 3 — Contratos de Consola Fantasma (Archivo, Flota, Relay local)
// ============================================================================

export interface FleetBotDestination {
  id: string;
  botId: string;
  cloidPrefix: string;
  walletAddress: string; // solo lectura pública 0x...
  notes: string;
  createdAt: number;
}

export interface RelaySettings {
  endpoint: string;
  bearerToken: string;
  hmacSecret: string;
  updatedAt: number;
}

export interface ArchiveSymbolStat {
  symbol: string;
  count1m: number;
  count5m: number;
  count15m: number;
  count1h: number;
  fundingCount: number;
  minTime: number;
  maxTime: number;
}

export interface HyperliquidPositionSummary {
  coin: string;
  size: number; // positive = long, negative = short
  entryPx: number;
  positionValue: number;
  unrealizedPnl: number;
  returnOnEquity: number;
  liquidationPx: number | null;
  leverage: number;
  marginUsed: number;
}

export interface ClearinghouseStateSummary {
  address: string;
  accountValue: number;
  totalMarginUsed: number;
  totalNtlPos: number;
  withdrawable: number;
  positions: HyperliquidPositionSummary[];
  fetchedAt: number;
}

export interface MasterAccountSettings {
  address: string;
  updatedAt: number;
}

export interface PersistedGlobalState {
  masterAddress: string;
  clearinghouse: ClearinghouseStateSummary | null;
  orchestratorAgents: OrchestratorAgentStatus[];
  lastForensic: ForensicAuditSummary | null;
  lastAccountSyncAt: number;
  lastArchiveSyncAt: number;
  updatedAt: number;
}
