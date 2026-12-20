export type BrainVenue = 'hyperliquid';
export type TradeSide = 'LONG' | 'SHORT';
export type MarginMode = 'ISOLATED' | 'CROSS';
export type RegimeLabel = 'RANGO' | 'IMPULSO' | 'CAOS' | 'HYBRID';
export type DataQualityStatus = 'VERIFIED' | 'PARTIAL' | 'DEGRADED' | 'QUARANTINED';
export type KnowledgeSourceKey = 'ohlcv' | 'funding' | 'orderBook' | 'trades' | 'news';
export type AuditVerdict = 'APPROVED' | 'VETOED' | 'INSUFFICIENT_SAMPLE';

export interface DataProvenance {
  source: KnowledgeSourceKey;
  venue: BrainVenue;
  endpoint: string;
  accountAddress?: string;
  exchangeTimestamp: number;
  receivedAt: number;
  ageMs: number;
  readOnly: true;
  checksum?: string;
}

export interface MultiTimeframeRegime {
  primaryTimeframe: string;
  contextTimeframe: string;
  regime: RegimeLabel;
  confidence: number;
  ttlSeconds: number;
  expiresAt: number;
  aligned: boolean;
  conflictReason?: string;
}

export interface MarketStateSnapshot {
  id: string;
  symbol: string;
  ts: number;
  asOfTimestamp: number;
  sourceTimestamps: Record<KnowledgeSourceKey, number>;
  provenance: Partial<Record<KnowledgeSourceKey, DataProvenance>>;
  mtfRegime: MultiTimeframeRegime;
  valid: boolean;
  validationErrors: string[];
}

export interface PositionState {
  symbol: string;
  side: TradeSide;
  marginMode: MarginMode;
  entryPrice: number;
  averageEntryPrice: number;
  size: number;
  notionalUsd: number;
  marginUsedUsd: number;
  leverage: number;
  unrealizedPnlUsd: number;
  liquidationPriceEstimate: number | null;
  liquidationModel: {
    formulaVersion: string;
    maintenanceMarginRate: number;
    estimatedAt: number;
    assumptions: string[];
  };
}

export interface ContextualDirective {
  directiveId: string;
  asOfTimestamp: number;
  regime: MultiTimeframeRegime;
  allowedSides: TradeSide[];
  riskMultiplier: number;
  maxConfluenceFamilies: number;
  minProbabilityThreshold: number;
  notes: string[];
}

export interface RealTradeRecord {
  fillId: string;
  canonicalFillHash: string;
  accountAddress: string;
  venue: BrainVenue;
  sourceApp: string;
  exchangeOrderId: string;
  executionTimestamp: number;
  receivedAt: number;
  symbol: string;
  side: TradeSide;
  price: number;
  size: number;
  feeUsd: number;
  fundingPaid: number;
  realizedGrossPnlUsd: number;
  realizedNetPnl: number;
  entryStateId: string | null;
  exitStateId: string | null;
  dataQuality: DataQualityStatus;
  provenance: DataProvenance;
}

export interface BrainDecision {
  decisionId: string;
  symbol: string;
  ts: number;
  expiresAt: number;
  action: 'HOLD' | 'LONG' | 'SHORT';
  probability: number;
  threshold: number;
  regime: MultiTimeframeRegime;
  contextualDirectiveId: string;
  riskBudget: {
    kellyFraction: number;
    atrMultiplier: number;
    maxPositionPct: number;
    maxHeatPct: number;
  };
  invalidationReason: string | null;
  evidence: {
    snapshotId: string;
    activeFamilies: string[];
    prunedStrategiesCount: number;
    counterExamplesCount: number;
  };
}

export interface ShadowAuditReport {
  auditId: string;
  candidateVersion: string;
  championVersion: string;
  startedAt: number;
  finishedAt: number;
  asOfTimestamp: number;
  totalTradesOos: number;
  expectancyR: number;
  profitFactor: number;
  sharpeOos: number;
  deflatedSharpe: number;
  maxDrawdownPct: number;
  rejectedFutureEvents: number;
  invalidSnapshots: number;
  lookAheadViolations: number;
  stressTests: {
    volatility3xPassed: boolean;
    spread25xPassed: boolean;
    doubleSlippagePassed: boolean;
  };
  verdict: AuditVerdict;
  passed: boolean;
  reasons: string[];
}

export interface BrainArtifactManifest {
  artifactId: string;
  version: string;
  watermark: 'tug777';
  createdAt: number;
  trainingDatasetHash: string;
  corpusVersion: string;
  strategyCatalogVersion: string;
  championVersion: string;
  validationWindow: {
    fromTs: number;
    toTs: number;
    foldsCount: number;
  };
  auditReportHash: string;
  createdFrom: string;
  signingIncluded: false;
}

export interface BrainArtifact {
  manifest: BrainArtifactManifest;
  weights: Record<string, number>;
  prunedStrategies: string[];
  bayesianAlpha: Record<string, number>;
  audit: ShadowAuditReport;
}
