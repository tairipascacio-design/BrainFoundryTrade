import type {
  AuditVerdict,
  BrainVenue,
  DataQualityStatus,
  KnowledgeSourceKey,
  MultiTimeframeRegime,
  ShadowAuditReport,
  TradeSide,
} from './brainContracts.ts';

export const BRAIN_DB_NAME = 'TUG777_BRAIN_MEMORY' as const;
export const BRAIN_DB_VERSION = 2 as const;
export const BRAIN_SCHEMA_VERSION = 1 as const;

export const BRAIN_MEMORY_STORES = [
  'history',
  'live_vectors',
  'real_trades',
  'strategies',
  'news_impact',
  'trading_corpus',
  'brain_artifacts',
] as const;

export type BrainMemoryStoreName = (typeof BRAIN_MEMORY_STORES)[number];

export type BrainDbErrorCode =
  | 'CRYPTO_UNAVAILABLE'
  | 'INVALID_SCHEMA'
  | 'INVALID_AUDIT_INVARIANT'
  | 'INVALID_HASH'
  | 'HASH_MISMATCH'
  | 'IMMUTABLE_ARTIFACT'
  | 'ARTIFACT_NOT_FOUND'
  | 'ARTIFACT_NOT_VERIFIED'
  | 'ARTIFACT_TAMPERED'
  | 'UNSEALED_ARTIFACT'
  | 'LOOK_AHEAD_VIOLATION'
  | 'INVALID_PROVENANCE'
  | 'IDB_ERROR';

export class BrainDbError extends Error {
  public readonly code: BrainDbErrorCode;
  public readonly details?: unknown;

  constructor(code: BrainDbErrorCode, message: string, details?: unknown) {
    super(message);
    this.name = 'BrainDbError';
    this.code = code;
    this.details = details;
  }
}

export interface MemoryProvenance {
  eventId: string;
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

export interface HistoryMarketSnapshotRecord {
  id: string;
  schemaVersion: number;
  symbol: string;
  timeframe: string;
  ts: number;
  asOfTimestamp: number;
  sourceTimestamps: Partial<Record<KnowledgeSourceKey, number>>;
  provenance: Partial<Record<KnowledgeSourceKey, MemoryProvenance>>;
  mtfRegime: MultiTimeframeRegime;
  ohlcv?: {
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    trades: number;
  };
  quality: DataQualityStatus;
  valid: boolean;
  validationErrors: string[];
}

export interface LiveVectorRecord {
  id: string;
  schemaVersion: number;
  symbol: string;
  ts: number;
  asOfTimestamp: number;
  features: number[];
  provenance: MemoryProvenance;
  quality: DataQualityStatus;
}

export interface PersistedRealTradeRecord {
  fillId: string;
  canonicalFillHash: string;
  schemaVersion: number;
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
  provenance: MemoryProvenance;
}

export interface StrategyMemoryRecord {
  id: string;
  schemaVersion: number;
  family: string;
  status: 'ACTIVE' | 'PENALIZED' | 'AUTO_PAUSED';
  weight: number;
  updatedAt: number;
}

export interface NewsImpactRecord {
  id: string;
  schemaVersion: number;
  symbol: string;
  exchangeTimestamp: number;
  receivedAt: number;
  headline: string;
  impactScore: number;
  provenance: MemoryProvenance;
  quality: DataQualityStatus;
}

export interface TradingCorpusRecord {
  id: string;
  schemaVersion: number;
  kind: 'DOCTRINE' | 'COUNTER_EXAMPLE' | 'QUARANTINE';
  quality: DataQualityStatus;
  reasonCode: string;
  sourceStore?: BrainMemoryStoreName;
  artifactId?: string;
  message: string;
  payload: unknown;
  createdAt: number;
}

export interface PersistedBrainArtifactManifest {
  artifactId: string;
  version: string;
  schemaVersion: number;
  artifactHash: string;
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

export interface BrainArtifactRecord {
  artifactId: string;
  version: string;
  schemaVersion: number;
  artifactHash: string;
  sealed: boolean;
  quality: DataQualityStatus;
  createdAt: number;
  manifest: PersistedBrainArtifactManifest;
  weights: Record<string, number>;
  prunedStrategies: string[];
  bayesianAlpha: Record<string, number>;
  audit: ShadowAuditReport;
}

export interface IngestResult {
  status: 'INGESTED' | 'DUPLICATE' | 'QUARANTINED';
  id: string;
  reasonCode?: string;
  reason?: string;
}

export interface BatchIngestSummary {
  ingested: number;
  duplicates: number;
  quarantined: number;
  errors: string[];
}

export interface ArtifactSaveResult {
  artifactId: string;
  artifactHash: string;
  sealed: boolean;
  quality: DataQualityStatus;
  savedAt: number;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isFinitePositive(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n > 0;
}

function isValidTimestamp(n: unknown): n is number {
  return typeof n === 'number' && Number.isFinite(n) && n >= 0;
}

function isValidSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
}

/**
 * Serialización JSON canónica y determinista (ordena claves recursivamente).
 * No admite valores numéricos no finitos (NaN / Infinity) para garantizar integridad de digest.
 */
export function canonicalStringify(value: unknown): string {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'boolean' || t === 'string') {
    return JSON.stringify(value);
  }
  if (t === 'number') {
    if (!Number.isFinite(value)) {
      throw new BrainDbError(
        'INVALID_SCHEMA',
        `Valor numérico no finito detectado en serialización canónica: ${String(value)}`,
      );
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    const items: string[] = [];
    for (let i = 0; i < value.length; i++) {
      items.push(value[i] === undefined ? 'null' : canonicalStringify(value[i]));
    }
    return `[${items.join(',')}]`;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort();
    const entries: string[] = [];
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i];
      const v = value[k];
      if (v === undefined) continue;
      entries.push(`${JSON.stringify(k)}:${canonicalStringify(v)}`);
    }
    return `{${entries.join(',')}}`;
  }
  throw new BrainDbError(
    'INVALID_SCHEMA',
    `Tipo no serializable canónicamente: ${t}`,
  );
}

/**
 * SHA-256 obligatorio vía Web Crypto (crypto.subtle).
 * Sin degradaciones ni hashes alternativos no criptográficos.
 */
export async function computeSha256Hex(canonicalPayload: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (!subtle || typeof subtle.digest !== 'function') {
    throw new BrainDbError(
      'CRYPTO_UNAVAILABLE',
      'Web Crypto (crypto.subtle.digest) no está disponible. SHA-256 es obligatorio.',
    );
  }
  const bytes = new TextEncoder().encode(canonicalPayload);
  const digestBuffer = await subtle.digest('SHA-256', bytes);
  const view = new Uint8Array(digestBuffer);
  let hex = '';
  for (let i = 0; i < view.length; i++) {
    hex += view[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Representación canónica del contenido verificable de un artefacto
 * (excluye `artifactHash`, `sealed` y `quality` para poder sellar y auditar el contenido).
 */
export function buildCanonicalArtifactPayload(
  record: BrainArtifactRecord,
): string {
  const m = record.manifest;
  return canonicalStringify({
    schemaVersion: record.schemaVersion,
    artifactId: record.artifactId,
    version: record.version,
    manifest: {
      artifactId: m.artifactId,
      version: m.version,
      schemaVersion: m.schemaVersion,
      watermark: m.watermark,
      createdAt: m.createdAt,
      trainingDatasetHash: m.trainingDatasetHash,
      corpusVersion: m.corpusVersion,
      strategyCatalogVersion: m.strategyCatalogVersion,
      championVersion: m.championVersion,
      validationWindow: {
        fromTs: m.validationWindow.fromTs,
        toTs: m.validationWindow.toTs,
        foldsCount: m.validationWindow.foldsCount,
      },
      auditReportHash: m.auditReportHash,
      createdFrom: m.createdFrom,
      signingIncluded: m.signingIncluded,
    },
    weights: record.weights,
    prunedStrategies: record.prunedStrategies,
    bayesianAlpha: record.bayesianAlpha,
    audit: record.audit,
  });
}

export async function computeArtifactContentDigest(
  record: BrainArtifactRecord,
): Promise<string> {
  const payload = buildCanonicalArtifactPayload(record);
  return computeSha256Hex(payload);
}

/**
 * Invariante congelada de ShadowAuditReport:
 *   APPROVED <=> passed === true
 *   VETOED | INSUFFICIENT_SAMPLE <=> passed === false
 */
export function assertAuditInvariant(audit: ShadowAuditReport): void {
  const validVerdicts: AuditVerdict[] = ['APPROVED', 'VETOED', 'INSUFFICIENT_SAMPLE'];
  if (!audit || !validVerdicts.includes(audit.verdict)) {
    throw new BrainDbError(
      'INVALID_AUDIT_INVARIANT',
      `Veredicto de auditoría inválido: ${String(audit?.verdict)}`,
    );
  }
  const expectedPassed = audit.verdict === 'APPROVED';
  if (audit.passed !== expectedPassed) {
    throw new BrainDbError(
      'INVALID_AUDIT_INVARIANT',
      `Violación de invariante ShadowAuditReport: verdict=${audit.verdict} con passed=${String(audit.passed)}`,
    );
  }
}

function requestToPromise<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error ?? new Error('IndexedDB request error'));
  });
}

function waitTransaction(
  tx: IDBTransaction,
  isIntentionalAbort?: () => boolean,
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    tx.oncomplete = () => {
      if (settled) return;
      settled = true;
      resolve();
    };
    tx.onabort = () => {
      if (settled) return;
      settled = true;
      if (isIntentionalAbort?.()) {
        resolve();
        return;
      }
      reject(tx.error ?? new DOMException('IndexedDB transaction aborted', 'AbortError'));
    };
    tx.onerror = () => {
      if (settled) return;
      settled = true;
      if (isIntentionalAbort?.()) {
        return;
      }
      reject(tx.error ?? new Error('IndexedDB transaction error'));
    };
  });
}

function makeQuarantineId(prefix: string): string {
  const rand =
    typeof globalThis.crypto?.randomUUID === 'function'
      ? globalThis.crypto.randomUUID()
      : `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
  return `q_${prefix}_${rand}`;
}

export class BrainMemoryDB {
  private readonly dbName: string;
  private dbPromise: Promise<IDBDatabase> | null = null;

  constructor(dbName: string = BRAIN_DB_NAME) {
    this.dbName = dbName;
  }

  public async open(): Promise<IDBDatabase> {
    if (this.dbPromise) return this.dbPromise;

    if (typeof globalThis.indexedDB === 'undefined') {
      throw new BrainDbError(
        'IDB_ERROR',
        'IndexedDB no está disponible en este entorno.',
      );
    }

    this.dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
      const req = globalThis.indexedDB.open(this.dbName, BRAIN_DB_VERSION);

      req.onupgradeneeded = () => {
        const db = req.result;

        // 1. history
        if (!db.objectStoreNames.contains('history')) {
          const s = db.createObjectStore('history', { keyPath: 'id' });
          s.createIndex('by_symbol', 'symbol', { unique: false });
          s.createIndex('by_asOfTimestamp', 'asOfTimestamp', { unique: false });
          s.createIndex('by_quality', 'quality', { unique: false });
          s.createIndex('by_symbol_asOf', ['symbol', 'asOfTimestamp'], { unique: false });
        }

        // 2. live_vectors
        if (!db.objectStoreNames.contains('live_vectors')) {
          const s = db.createObjectStore('live_vectors', { keyPath: 'id' });
          s.createIndex('by_symbol', 'symbol', { unique: false });
          s.createIndex('by_ts', 'ts', { unique: false });
          s.createIndex('by_asOfTimestamp', 'asOfTimestamp', { unique: false });
        }

        // 3. real_trades — deduplicación EXCLUSIVA por canonicalFillHash
        if (!db.objectStoreNames.contains('real_trades')) {
          const s = db.createObjectStore('real_trades', { keyPath: 'fillId' });
          s.createIndex('by_canonicalFillHash', 'canonicalFillHash', { unique: true });
          s.createIndex('by_exchangeOrderId', 'exchangeOrderId', { unique: false });
          s.createIndex('by_symbol', 'symbol', { unique: false });
          s.createIndex('by_executionTimestamp', 'executionTimestamp', { unique: false });
          s.createIndex('by_account_venue_app', ['accountAddress', 'venue', 'sourceApp'], {
            unique: false,
          });
          s.createIndex('by_quality', 'dataQuality', { unique: false });
        }

        // 4. strategies
        if (!db.objectStoreNames.contains('strategies')) {
          const s = db.createObjectStore('strategies', { keyPath: 'id' });
          s.createIndex('by_family', 'family', { unique: false });
          s.createIndex('by_status', 'status', { unique: false });
          s.createIndex('by_updatedAt', 'updatedAt', { unique: false });
        }

        // 5. news_impact
        if (!db.objectStoreNames.contains('news_impact')) {
          const s = db.createObjectStore('news_impact', { keyPath: 'id' });
          s.createIndex('by_symbol', 'symbol', { unique: false });
          s.createIndex('by_exchangeTimestamp', 'exchangeTimestamp', { unique: false });
          s.createIndex('by_quality', 'quality', { unique: false });
        }

        // 6. trading_corpus (incluye cuarentena centralizada quality: 'QUARANTINED')
        if (!db.objectStoreNames.contains('trading_corpus')) {
          const s = db.createObjectStore('trading_corpus', { keyPath: 'id' });
          s.createIndex('by_kind', 'kind', { unique: false });
          s.createIndex('by_quality', 'quality', { unique: false });
          s.createIndex('by_reasonCode', 'reasonCode', { unique: false });
          s.createIndex('by_createdAt', 'createdAt', { unique: false });
        }

        // 7. brain_artifacts (SIN índice by_symbol)
        if (!db.objectStoreNames.contains('brain_artifacts')) {
          const s = db.createObjectStore('brain_artifacts', { keyPath: 'artifactId' });
          s.createIndex('by_version', 'version', { unique: false });
          s.createIndex('by_artifactHash', 'artifactHash', { unique: false });
          s.createIndex('by_sealed', 'sealed', { unique: false });
          s.createIndex('by_quality', 'quality', { unique: false });
          s.createIndex('by_createdAt', 'createdAt', { unique: false });
        }
      };

      req.onsuccess = () => {
        const db = req.result;
        db.onversionchange = () => {
          db.close();
          this.dbPromise = null;
        };
        resolve(db);
      };

      req.onerror = () => {
        this.dbPromise = null;
        reject(req.error ?? new BrainDbError('IDB_ERROR', 'Fallo al abrir TUG777_BRAIN_MEMORY.'));
      };

      req.onblocked = () => {
        reject(new BrainDbError('IDB_ERROR', 'Apertura bloqueada por otra pestaña/conexión.'));
      };
    });

    return this.dbPromise;
  }

  public async close(): Promise<void> {
    if (!this.dbPromise) return;
    const db = await this.dbPromise;
    db.close();
    this.dbPromise = null;
  }

  /**
   * Registra cuarentena exclusivamente en `trading_corpus` en su propia transacción independiente.
   * Nunca debe llamarse dentro de una transacción activa de otro store.
   */
  public async recordQuarantineEntry(entry: {
    reasonCode: string;
    message: string;
    sourceStore?: BrainMemoryStoreName;
    artifactId?: string;
    payload: unknown;
  }): Promise<TradingCorpusRecord> {
    const db = await this.open();
    const record: TradingCorpusRecord = {
      id: makeQuarantineId(entry.sourceStore ?? 'sys'),
      schemaVersion: BRAIN_SCHEMA_VERSION,
      kind: 'QUARANTINE',
      quality: 'QUARANTINED',
      reasonCode: entry.reasonCode,
      sourceStore: entry.sourceStore,
      artifactId: entry.artifactId,
      message: entry.message,
      payload: entry.payload,
      createdAt: Date.now(),
    };

    const tx = db.transaction('trading_corpus', 'readwrite');
    const txDone = waitTransaction(tx);
    await requestToPromise(tx.objectStore('trading_corpus').put(record));
    await txDone;
    return record;
  }

  public async listQuarantineRecords(): Promise<TradingCorpusRecord[]> {
    const db = await this.open();
    const tx = db.transaction('trading_corpus', 'readonly');
    const txDone = waitTransaction(tx);
    const idx = tx.objectStore('trading_corpus').index('by_quality');
    const rows = (await requestToPromise(idx.getAll('QUARANTINED'))) as TradingCorpusRecord[];
    await txDone;
    return rows;
  }

  /**
   * Ingesta de snapshot histórico en `history` con validación de esquema,
   * procedencia readOnly y corte estricto anti-look-ahead (`asOfTimestamp`).
   */
  public async ingestHistorySnapshot(
    snapshot: HistoryMarketSnapshotRecord,
    asOfCutoffTs: number = snapshot.asOfTimestamp,
  ): Promise<IngestResult> {
    const errors: string[] = [];

    if (!snapshot || !snapshot.id || !snapshot.symbol) {
      errors.push('Snapshot sin id o symbol.');
    }
    if (snapshot.schemaVersion !== BRAIN_SCHEMA_VERSION) {
      errors.push(`schemaVersion inválido: ${String(snapshot.schemaVersion)}`);
    }
    if (!isValidTimestamp(snapshot.ts) || !isValidTimestamp(snapshot.asOfTimestamp)) {
      errors.push('Timestamps ts/asOfTimestamp inválidos.');
    }
    if (!isValidTimestamp(asOfCutoffTs)) {
      errors.push('asOfCutoffTs inválido.');
    }

    // Look-ahead en ts y asOfTimestamp
    let isLookAhead = false;
    if (isValidTimestamp(asOfCutoffTs)) {
      if (snapshot.ts > asOfCutoffTs || snapshot.asOfTimestamp > asOfCutoffTs) {
        isLookAhead = true;
        errors.push(`Snapshot futuro detectado (ts=${snapshot.ts}, asOf=${snapshot.asOfTimestamp} > cutoff=${asOfCutoffTs}).`);
      }

      const sourceKeys = Object.keys(snapshot.sourceTimestamps ?? {}) as KnowledgeSourceKey[];
      for (let i = 0; i < sourceKeys.length; i++) {
        const k = sourceKeys[i];
        const st = snapshot.sourceTimestamps[k];
        if (typeof st === 'number' && st > asOfCutoffTs) {
          isLookAhead = true;
          errors.push(`sourceTimestamps.${k}=${st} excede cutoff=${asOfCutoffTs}.`);
        }
      }

      const provKeys = Object.keys(snapshot.provenance ?? {}) as KnowledgeSourceKey[];
      for (let i = 0; i < provKeys.length; i++) {
        const k = provKeys[i];
        const prov = snapshot.provenance[k];
        if (!prov) continue;
        if (prov.readOnly !== true) {
          errors.push(`provenance.${k}.readOnly debe ser true.`);
        }
        if (!prov.eventId) {
          errors.push(`provenance.${k}.eventId requerido.`);
        }
        if (!isValidTimestamp(prov.exchangeTimestamp)) {
          errors.push(`provenance.${k}.exchangeTimestamp inválido.`);
        } else if (prov.exchangeTimestamp > asOfCutoffTs) {
          isLookAhead = true;
          errors.push(`provenance.${k}.exchangeTimestamp=${prov.exchangeTimestamp} excede cutoff=${asOfCutoffTs}.`);
        }
      }
    }

    if (!snapshot.valid || (Array.isArray(snapshot.validationErrors) && snapshot.validationErrors.length > 0)) {
      errors.push(
        ...(Array.isArray(snapshot.validationErrors) && snapshot.validationErrors.length > 0
          ? snapshot.validationErrors
          : ['Snapshot marcado con valid=false.']),
      );
    }

    if (errors.length > 0) {
      const reasonCode = isLookAhead ? 'LOOK_AHEAD_VIOLATION' : 'INVALID_HISTORY_SNAPSHOT';
      const reason = errors.join(' | ');
      await this.recordQuarantineEntry({
        reasonCode,
        message: reason,
        sourceStore: 'history',
        payload: snapshot,
      });
      return { status: 'QUARANTINED', id: snapshot?.id ?? 'unknown', reasonCode, reason };
    }

    const db = await this.open();
    const tx = db.transaction('history', 'readwrite');
    const txDone = waitTransaction(tx);
    await requestToPromise(tx.objectStore('history').put(snapshot));
    await txDone;
    return { status: 'INGESTED', id: snapshot.id };
  }

  public async getHistorySnapshot(id: string): Promise<HistoryMarketSnapshotRecord | undefined> {
    const db = await this.open();
    const tx = db.transaction('history', 'readonly');
    const txDone = waitTransaction(tx);
    const row = (await requestToPromise(tx.objectStore('history').get(id))) as
      | HistoryMarketSnapshotRecord
      | undefined;
    await txDone;
    return row;
  }

  public async ingestLiveVector(
    record: LiveVectorRecord,
    asOfCutoffTs: number = record.asOfTimestamp,
  ): Promise<IngestResult> {
    if (
      !record?.id ||
      !record?.symbol ||
      record.schemaVersion !== BRAIN_SCHEMA_VERSION ||
      record.provenance?.readOnly !== true ||
      !Array.isArray(record.features)
    ) {
      const reason = 'LiveVectorRecord inválido o sin procedencia readOnly.';
      await this.recordQuarantineEntry({
        reasonCode: 'INVALID_LIVE_VECTOR',
        message: reason,
        sourceStore: 'live_vectors',
        payload: record,
      });
      return { status: 'QUARANTINED', id: record?.id ?? 'unknown', reasonCode: 'INVALID_LIVE_VECTOR', reason };
    }
    if (
      record.ts > asOfCutoffTs ||
      record.asOfTimestamp > asOfCutoffTs ||
      record.provenance.exchangeTimestamp > asOfCutoffTs
    ) {
      const reason = 'LiveVectorRecord excede asOfCutoffTs (look-ahead).';
      await this.recordQuarantineEntry({
        reasonCode: 'LOOK_AHEAD_VIOLATION',
        message: reason,
        sourceStore: 'live_vectors',
        payload: record,
      });
      return { status: 'QUARANTINED', id: record.id, reasonCode: 'LOOK_AHEAD_VIOLATION', reason };
    }
    const db = await this.open();
    const tx = db.transaction('live_vectors', 'readwrite');
    const txDone = waitTransaction(tx);
    await requestToPromise(tx.objectStore('live_vectors').put(record));
    await txDone;
    return { status: 'INGESTED', id: record.id };
  }

  /**
   * Ingesta de fill real con:
   *  - Deduplicación EXCLUSIVA por `canonicalFillHash` (nunca fusiona fills parciales por `exchangeOrderId`).
   *  - Validación de identidad (accountAddress, venue, sourceApp) y procedencia `readOnly: true`.
   *  - Doble corte temporal: `executionTimestamp` y `provenance.exchangeTimestamp` vs `asOfTimestamp`.
   */
  public async ingestRealTrade(
    record: PersistedRealTradeRecord,
    asOfTimestamp: number,
  ): Promise<IngestResult> {
    const errors: string[] = [];
    let isLookAhead = false;

    if (!record || !record.fillId || !record.canonicalFillHash || !record.exchangeOrderId) {
      errors.push('Faltan fillId, canonicalFillHash o exchangeOrderId.');
    }
    if (record?.schemaVersion !== BRAIN_SCHEMA_VERSION) {
      errors.push(`schemaVersion inválido: ${String(record?.schemaVersion)}`);
    }
    if (!record?.accountAddress || !record?.venue || !record?.sourceApp) {
      errors.push('Identidad incompleta (accountAddress, venue, sourceApp requeridos).');
    }
    if (!record?.symbol || (record.side !== 'LONG' && record.side !== 'SHORT')) {
      errors.push('symbol o side inválidos.');
    }
    if (!isFinitePositive(record?.price) || !isFinitePositive(record?.size)) {
      errors.push('price y size deben ser números finitos positivos.');
    }
    if (!record?.provenance || record.provenance.readOnly !== true) {
      errors.push('Procedencia readOnly: true requerida.');
    } else {
      if (record.provenance.venue !== record.venue) {
        errors.push('venue de provenance no coincide con venue del registro.');
      }
      if (!record.provenance.eventId) {
        errors.push('provenance.eventId requerido.');
      }
      if (!isValidTimestamp(record.provenance.exchangeTimestamp)) {
        errors.push('provenance.exchangeTimestamp inválido.');
      } else if (record.provenance.exchangeTimestamp > asOfTimestamp) {
        isLookAhead = true;
        errors.push(
          `provenance.exchangeTimestamp=${record.provenance.exchangeTimestamp} > asOfTimestamp=${asOfTimestamp}`,
        );
      }
    }

    if (!isValidTimestamp(record?.executionTimestamp)) {
      errors.push('executionTimestamp inválido.');
    } else if (record.executionTimestamp > asOfTimestamp) {
      isLookAhead = true;
      errors.push(
        `executionTimestamp=${record.executionTimestamp} > asOfTimestamp=${asOfTimestamp}`,
      );
    }

    if (errors.length > 0) {
      const reasonCode = isLookAhead ? 'LOOK_AHEAD_VIOLATION' : 'INVALID_REAL_TRADE';
      const reason = errors.join(' | ');
      await this.recordQuarantineEntry({
        reasonCode,
        message: reason,
        sourceStore: 'real_trades',
        payload: record,
      });
      return { status: 'QUARANTINED', id: record?.fillId ?? 'unknown', reasonCode, reason };
    }

    const db = await this.open();
    const tx = db.transaction('real_trades', 'readwrite');
    let intentionalAbort = false;
    const txDone = waitTransaction(tx, () => intentionalAbort);

    try {
      const store = tx.objectStore('real_trades');
      const existingByHash = (await requestToPromise(
        store.index('by_canonicalFillHash').get(record.canonicalFillHash),
      )) as PersistedRealTradeRecord | undefined;

      if (existingByHash) {
        intentionalAbort = true;
        tx.abort();
        await txDone;
        return {
          status: 'DUPLICATE',
          id: existingByHash.fillId,
          reasonCode: 'DUPLICATE_CANONICAL_FILL_HASH',
          reason: `Fill duplicado por canonicalFillHash=${record.canonicalFillHash}`,
        };
      }

      await requestToPromise(store.add(record));
      await txDone;
      return { status: 'INGESTED', id: record.fillId };
    } catch (error) {
      if (intentionalAbort) {
        await txDone;
        return {
          status: 'DUPLICATE',
          id: record.fillId,
          reasonCode: 'DUPLICATE_CANONICAL_FILL_HASH',
        };
      }
      // Revisa si fue ConstraintError por carrera concurrente sobre el índice unique canonicalFillHash
      if (
        error instanceof DOMException &&
        error.name === 'ConstraintError'
      ) {
        try {
          await txDone;
        } catch {
          // ConstraintError esperada en colisión unique de canonicalFillHash
        }
        return {
          status: 'DUPLICATE',
          id: record.fillId,
          reasonCode: 'DUPLICATE_CANONICAL_FILL_HASH',
        };
      }
      try {
        await txDone;
      } catch (transactionError) {
        throw transactionError;
      }
      throw error;
    }
  }

  public async getAllRealTrades(): Promise<PersistedRealTradeRecord[]> {
    const db = await this.open();
    const tx = db.transaction('real_trades', 'readonly');
    const txDone = waitTransaction(tx);
    const rows = (await requestToPromise(tx.objectStore('real_trades').getAll())) as PersistedRealTradeRecord[];
    await txDone;
    return rows;
  }

  public async putStrategy(record: StrategyMemoryRecord): Promise<void> {
    if (!record?.id || record.schemaVersion !== BRAIN_SCHEMA_VERSION) {
      throw new BrainDbError('INVALID_SCHEMA', 'StrategyMemoryRecord inválido.');
    }
    const db = await this.open();
    const tx = db.transaction('strategies', 'readwrite');
    const txDone = waitTransaction(tx);
    await requestToPromise(tx.objectStore('strategies').put(record));
    await txDone;
  }

  public async ingestNewsImpact(
    record: NewsImpactRecord,
    asOfTimestamp: number,
  ): Promise<IngestResult> {
    if (
      !record?.id ||
      record.schemaVersion !== BRAIN_SCHEMA_VERSION ||
      record.provenance?.readOnly !== true
    ) {
      const reason = 'NewsImpactRecord inválido o sin procedencia readOnly.';
      await this.recordQuarantineEntry({
        reasonCode: 'INVALID_NEWS_IMPACT',
        message: reason,
        sourceStore: 'news_impact',
        payload: record,
      });
      return { status: 'QUARANTINED', id: record?.id ?? 'unknown', reasonCode: 'INVALID_NEWS_IMPACT', reason };
    }
    if (
      record.exchangeTimestamp > asOfTimestamp ||
      record.provenance.exchangeTimestamp > asOfTimestamp
    ) {
      const reason = 'NewsImpactRecord excede asOfTimestamp (look-ahead).';
      await this.recordQuarantineEntry({
        reasonCode: 'LOOK_AHEAD_VIOLATION',
        message: reason,
        sourceStore: 'news_impact',
        payload: record,
      });
      return { status: 'QUARANTINED', id: record.id, reasonCode: 'LOOK_AHEAD_VIOLATION', reason };
    }
    const db = await this.open();
    const tx = db.transaction('news_impact', 'readwrite');
    const txDone = waitTransaction(tx);
    await requestToPromise(tx.objectStore('news_impact').put(record));
    await txDone;
    return { status: 'INGESTED', id: record.id };
  }

  public async putCorpusRecord(record: TradingCorpusRecord): Promise<void> {
    if (!record?.id || record.schemaVersion !== BRAIN_SCHEMA_VERSION) {
      throw new BrainDbError('INVALID_SCHEMA', 'TradingCorpusRecord inválido.');
    }
    const db = await this.open();
    const tx = db.transaction('trading_corpus', 'readwrite');
    const txDone = waitTransaction(tx);
    await requestToPromise(tx.objectStore('trading_corpus').put(record));
    await txDone;
  }

  /**
   * Cierre aprobado de saveBrainArtifact():
   * - Calcula SHA-256 mediante crypto.subtle ANTES de abrir la transacción de escritura.
   * - Verifica coherencia de metadatos, invariante de auditoría y manifest.artifactHash.
   * - Prohibido sobrescribir artefactos sellados (segunda comprobación dentro de writeTx).
   * - No ejecuta WebCrypto ni transacciones cruzadas mientras writeTx está activa.
   * - Usa intentionalAbort + waitTransaction capturada inmediatamente.
   * - Registra cuarentenas en trading_corpus ÚNICAMENTE después de finalizar writeTxDone.
   */
  public async saveBrainArtifact(record: BrainArtifactRecord): Promise<ArtifactSaveResult> {
    // 1. Validaciones estructurales previas (antes de WebCrypto / IDB)
    if (!record || !record.artifactId || !record.version || !record.manifest) {
      await this.recordQuarantineEntry({
        reasonCode: 'INVALID_ARTIFACT_SCHEMA',
        message: 'Artefacto incompleto: faltan artifactId, version o manifest.',
        sourceStore: 'brain_artifacts',
        artifactId: record?.artifactId,
        payload: record,
      });
      throw new BrainDbError('INVALID_SCHEMA', 'Artefacto incompleto.');
    }

    if (record.schemaVersion !== BRAIN_SCHEMA_VERSION || record.manifest.schemaVersion !== BRAIN_SCHEMA_VERSION) {
      await this.recordQuarantineEntry({
        reasonCode: 'INVALID_ARTIFACT_SCHEMA',
        message: `schemaVersion incompatible (record=${record.schemaVersion}, manifest=${record.manifest.schemaVersion}).`,
        sourceStore: 'brain_artifacts',
        artifactId: record.artifactId,
        payload: record,
      });
      throw new BrainDbError('INVALID_SCHEMA', 'schemaVersion de artefacto inválido.');
    }

    if (
      record.manifest.artifactId !== record.artifactId ||
      record.manifest.version !== record.version ||
      record.manifest.watermark !== 'tug777' ||
      record.manifest.signingIncluded !== false
    ) {
      await this.recordQuarantineEntry({
        reasonCode: 'ARTIFACT_METADATA_MISMATCH',
        message: 'Incoherencia entre metadatos del registro y manifest (artifactId/version/watermark/signingIncluded).',
        sourceStore: 'brain_artifacts',
        artifactId: record.artifactId,
        payload: record,
      });
      throw new BrainDbError(
        'INVALID_SCHEMA',
        'Incoherencia de metadatos entre el registro y el manifiesto del artefacto.',
      );
    }

    try {
      assertAuditInvariant(record.audit);
    } catch (err) {
      await this.recordQuarantineEntry({
        reasonCode: 'INVALID_AUDIT_INVARIANT',
        message: err instanceof Error ? err.message : 'Invariante de auditoría inválida.',
        sourceStore: 'brain_artifacts',
        artifactId: record.artifactId,
        payload: record,
      });
      throw err;
    }

    if (!isValidSha256Hex(record.artifactHash) || !isValidSha256Hex(record.manifest.artifactHash)) {
      await this.recordQuarantineEntry({
        reasonCode: 'INVALID_ARTIFACT_HASH',
        message: 'artifactHash o manifest.artifactHash no es un SHA-256 hexadecimal válido.',
        sourceStore: 'brain_artifacts',
        artifactId: record.artifactId,
        payload: record,
      });
      throw new BrainDbError('INVALID_HASH', 'artifactHash inválido (se exige SHA-256 hex de 64 chars).');
    }

    // No se permite sellar como VERIFIED un artefacto no aprobado
    if (
      record.sealed &&
      (record.quality !== 'VERIFIED' ||
        record.audit.verdict !== 'APPROVED' ||
        record.audit.passed !== true)
    ) {
      await this.recordQuarantineEntry({
        reasonCode: 'INVALID_SEAL_REQUEST',
        message: 'No se permite sellar un artefacto sin verdict=APPROVED, passed=true y quality=VERIFIED.',
        sourceStore: 'brain_artifacts',
        artifactId: record.artifactId,
        payload: record,
      });
      throw new BrainDbError(
        'ARTIFACT_NOT_VERIFIED',
        'Solo pueden sellarse artefactos con audit.verdict=APPROVED, passed=true y quality=VERIFIED.',
      );
    }

    // 2. Cálculo SHA-256 determinista ANTES de abrir cualquier transacción IDB
    const contentDigest = await computeArtifactContentDigest(record);

    if (record.manifest.artifactHash !== contentDigest || record.artifactHash !== contentDigest) {
      await this.recordQuarantineEntry({
        reasonCode: 'ARTIFACT_HASH_MISMATCH',
        message: `Digest SHA-256 no coincide (calculado=${contentDigest}, record=${record.artifactHash}, manifest=${record.manifest.artifactHash}).`,
        sourceStore: 'brain_artifacts',
        artifactId: record.artifactId,
        payload: record,
      });
      throw new BrainDbError(
        'HASH_MISMATCH',
        'El SHA-256 calculado no coincide con record.artifactHash / manifest.artifactHash.',
        { contentDigest, recordHash: record.artifactHash, manifestHash: record.manifest.artifactHash },
      );
    }

    const db = await this.open();

    // 3. Primera comprobación de lectura rápida (no sustituye la segunda dentro de writeTx)
    const preReadTx = db.transaction('brain_artifacts', 'readonly');
    const preReadDone = waitTransaction(preReadTx);
    const preExisting = (await requestToPromise(
      preReadTx.objectStore('brain_artifacts').get(record.artifactId),
    )) as BrainArtifactRecord | undefined;
    await preReadDone;

    if (preExisting && preExisting.sealed === true) {
      await this.recordQuarantineEntry({
        reasonCode: 'SEALED_OVERWRITE_ATTEMPT',
        message: `Intento de sobrescribir artefacto sellado ${record.artifactId}.`,
        sourceStore: 'brain_artifacts',
        artifactId: record.artifactId,
        payload: {
          existingHash: preExisting.artifactHash,
          attemptedHash: record.artifactHash,
        },
      });
      throw new BrainDbError(
        'IMMUTABLE_ARTIFACT',
        `El artefacto sellado '${record.artifactId}' es inmutable y no puede sobrescribirse.`,
      );
    }

    // 4. Transacción readwrite con segunda comprobación de concurrencia (cero WebCrypto dentro)
    let pendingQuarantine: {
      reasonCode: string;
      message: string;
      sourceStore: BrainMemoryStoreName;
      artifactId: string;
      payload: unknown;
    } | null = null;

    const toPersist: BrainArtifactRecord = {
      ...record,
      manifest: {
        ...record.manifest,
        validationWindow: { ...record.manifest.validationWindow },
      },
      weights: { ...record.weights },
      prunedStrategies: [...record.prunedStrategies],
      bayesianAlpha: { ...record.bayesianAlpha },
      audit: {
        ...record.audit,
        stressTests: { ...record.audit.stressTests },
        reasons: [...record.audit.reasons],
      },
    };

    const writeTx = db.transaction('brain_artifacts', 'readwrite');
    let intentionalAbort = false;
    const writeTxDone = waitTransaction(writeTx, () => intentionalAbort);

    try {
      const store = txStore(writeTx, 'brain_artifacts');
      const existing = (await requestToPromise(
        store.get(record.artifactId),
      )) as BrainArtifactRecord | undefined;

      if (existing && existing.sealed === true) {
        intentionalAbort = true;
        pendingQuarantine = {
          reasonCode: 'SEALED_OVERWRITE_CONFLICT',
          message: `Conflicto concurrente: '${record.artifactId}' ya fue sellado.`,
          sourceStore: 'brain_artifacts',
          artifactId: record.artifactId,
          payload: {
            existingHash: existing.artifactHash,
            attemptedHash: record.artifactHash,
          },
        };
        writeTx.abort();
        throw new BrainDbError(
          'IMMUTABLE_ARTIFACT',
          `El artefacto sellado '${record.artifactId}' es inmutable (conflicto concurrente).`,
        );
      }

      await requestToPromise(store.put(toPersist));
      await writeTxDone;
    } catch (error) {
      if (intentionalAbort) {
        await writeTxDone;
        if (pendingQuarantine) {
          await this.recordQuarantineEntry(pendingQuarantine);
        }
        throw error;
      }
      try {
        await writeTxDone;
      } catch (transactionError) {
        throw transactionError;
      }
      throw error;
    }

    return {
      artifactId: toPersist.artifactId,
      artifactHash: toPersist.artifactHash,
      sealed: toPersist.sealed,
      quality: toPersist.quality,
      savedAt: Date.now(),
    };
  }

  /**
   * Cierre aprobado de getVerifiedBrainArtifact():
   * Devuelve exclusivamente artefactos aprobados, íntegros y sellados.
   * Nunca modifica el artefacto original ante inconsistencias; cuarentena en transacción separada.
   */
  public async getVerifiedBrainArtifact(artifactId: string): Promise<BrainArtifactRecord> {
    if (!artifactId) {
      throw new BrainDbError('INVALID_SCHEMA', 'artifactId requerido.');
    }

    const db = await this.open();
    const tx = db.transaction('brain_artifacts', 'readonly');
    const txDone = waitTransaction(tx);
    const record = (await requestToPromise(
      tx.objectStore('brain_artifacts').get(artifactId),
    )) as BrainArtifactRecord | undefined;
    await txDone;

    // 1. Existencia del registro
    if (!record) {
      throw new BrainDbError(
        'ARTIFACT_NOT_FOUND',
        `Artefacto '${artifactId}' no encontrado en brain_artifacts.`,
      );
    }

    const failWithQuarantine = async (
      code: BrainDbErrorCode,
      reasonCode: string,
      message: string,
    ): Promise<never> => {
      await this.recordQuarantineEntry({
        reasonCode,
        message,
        sourceStore: 'brain_artifacts',
        artifactId: record.artifactId,
        payload: {
          artifactId: record.artifactId,
          version: record.version,
          schemaVersion: record.schemaVersion,
          artifactHash: record.artifactHash,
          sealed: record.sealed,
          quality: record.quality,
          auditVerdict: record.audit?.verdict,
          auditPassed: record.audit?.passed,
        },
      });
      throw new BrainDbError(code, message);
    };

    // 2. Coherencia de artifactId, artifactHash, version y schemaVersion entre registro y manifiesto
    if (
      !record.manifest ||
      record.artifactId !== record.manifest.artifactId ||
      record.artifactHash !== record.manifest.artifactHash ||
      record.version !== record.manifest.version ||
      record.schemaVersion !== record.manifest.schemaVersion ||
      record.schemaVersion !== BRAIN_SCHEMA_VERSION
    ) {
      await failWithQuarantine(
        'ARTIFACT_TAMPERED',
        'ARTIFACT_METADATA_MISMATCH',
        `Incoherencia de metadatos entre registro y manifiesto en '${artifactId}'.`,
      );
    }

    // 3, 4 y 5. SHA-256 recalculado contra contentDigest, record.artifactHash y manifest.artifactHash
    let contentDigest: string;
    try {
      contentDigest = await computeArtifactContentDigest(record);
    } catch (err) {
      await failWithQuarantine(
        'ARTIFACT_TAMPERED',
        'ARTIFACT_CANONICALIZATION_FAILED',
        `Fallo al recalcular SHA-256 de '${artifactId}': ${err instanceof Error ? err.message : String(err)}`,
      );
      throw err;
    }

    if (contentDigest !== record.artifactHash) {
      await failWithQuarantine(
        'ARTIFACT_TAMPERED',
        'ARTIFACT_HASH_MISMATCH',
        `Alteración detectada en '${artifactId}': SHA-256 recalculado (${contentDigest}) != record.artifactHash (${record.artifactHash}).`,
      );
    }

    if (contentDigest !== record.manifest.artifactHash) {
      await failWithQuarantine(
        'ARTIFACT_TAMPERED',
        'MANIFEST_HASH_MISMATCH',
        `Alteración detectada en '${artifactId}': contentDigest (${contentDigest}) != manifest.artifactHash (${record.manifest.artifactHash}).`,
      );
    }

    // 6. sealed === true
    if (record.sealed !== true) {
      await failWithQuarantine(
        'UNSEALED_ARTIFACT',
        'UNSEALED_ARTIFACT_REJECTED',
        `El artefacto '${artifactId}' no está sellado (sealed=${String(record.sealed)}).`,
      );
    }

    // 7. quality === 'VERIFIED'
    if (record.quality !== 'VERIFIED') {
      await failWithQuarantine(
        'ARTIFACT_NOT_VERIFIED',
        'ARTIFACT_QUALITY_NOT_VERIFIED',
        `El artefacto '${artifactId}' tiene quality='${String(record.quality)}', se requiere 'VERIFIED'.`,
      );
    }

    // 8 y 9. audit.verdict === 'APPROVED' && audit.passed === true
    if (!record.audit || record.audit.verdict !== 'APPROVED' || record.audit.passed !== true) {
      await failWithQuarantine(
        'ARTIFACT_NOT_VERIFIED',
        'ARTIFACT_AUDIT_NOT_APPROVED',
        `El artefacto '${artifactId}' no está aprobado (verdict=${String(record.audit?.verdict)}, passed=${String(record.audit?.passed)}).`,
      );
    }

    return record;
  }

  public async getRawBrainArtifact(artifactId: string): Promise<BrainArtifactRecord | undefined> {
    const db = await this.open();
    const tx = db.transaction('brain_artifacts', 'readonly');
    const txDone = waitTransaction(tx);
    const row = (await requestToPromise(
      tx.objectStore('brain_artifacts').get(artifactId),
    )) as BrainArtifactRecord | undefined;
    await txDone;
    return row;
  }

  public async getStoreCounts(): Promise<Record<BrainMemoryStoreName, number>> {
    const db = await this.open();
    const counts = {} as Record<BrainMemoryStoreName, number>;
    for (let i = 0; i < BRAIN_MEMORY_STORES.length; i++) {
      const name = BRAIN_MEMORY_STORES[i];
      const tx = db.transaction(name, 'readonly');
      const txDone = waitTransaction(tx);
      counts[name] = await requestToPromise(tx.objectStore(name).count());
      await txDone;
    }
    return counts;
  }
}

function txStore(tx: IDBTransaction, name: BrainMemoryStoreName): IDBObjectStore {
  return tx.objectStore(name);
}
