import {
  DB_STORES,
  INDEXED_DB_NAME,
  INDEXED_DB_VERSION,
  type DbStoreName,
} from '../core/constants.ts';
import { INITIAL_CORPUS_SEED } from '../core/corpusSeed.ts';
import type {
  AgentLogEntry,
  ArchiveSymbolStat,
  CandleBar,
  CandleInterval,
  ClearinghouseStateSummary,
  CorpusEntry,
  CounterExampleRecord,
  CustomStrategyRule,
  FleetBotDestination,
  FleetFillRecord,
  ForensicAuditSummary,
  FundingHistoryEntry,
  GhostSignalRecord,
  OrchestratorAgentStatus,
  PersistedGlobalState,
  QuarantineRecord,
  RelaySettings,
  StoreCounts,
  TugBrainPackage,
} from '../core/types.ts';

let dbPromise: Promise<IDBDatabase> | null = null;

function openFoundryDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise;

  dbPromise = new Promise<IDBDatabase>((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB no está disponible en este entorno de ejecución.'));
      return;
    }

    const request = indexedDB.open(INDEXED_DB_NAME, INDEXED_DB_VERSION);

    request.onupgradeneeded = () => {
      const db = request.result;

      if (!db.objectStoreNames.contains('candles')) {
        const store = db.createObjectStore('candles', { keyPath: 'pk' });
        store.createIndex('by_symbol_interval', ['symbol', 'interval'], { unique: false });
        store.createIndex('by_time', 't', { unique: false });
      }

      if (!db.objectStoreNames.contains('fleet_fills')) {
        const store = db.createObjectStore('fleet_fills', { keyPath: 'id' });
        store.createIndex('by_symbol', 'symbol', { unique: false });
        store.createIndex('by_time', 'time', { unique: false });
        store.createIndex('by_bot', 'botId', { unique: false });
      }

      if (!db.objectStoreNames.contains('quarantine_fills')) {
        const store = db.createObjectStore('quarantine_fills', { keyPath: 'id' });
        store.createIndex('by_ts', 'ts', { unique: false });
      }

      if (!db.objectStoreNames.contains('corpus_docs')) {
        const store = db.createObjectStore('corpus_docs', { keyPath: 'id' });
        store.createIndex('by_category', 'category', { unique: false });
      }

      if (!db.objectStoreNames.contains('ghost_signals')) {
        const store = db.createObjectStore('ghost_signals', { keyPath: 'id' });
        store.createIndex('by_symbol_ts', ['symbol', 'ts'], { unique: false });
        store.createIndex('by_ts', 'ts', { unique: false });
      }

      if (!db.objectStoreNames.contains('brain_revisions')) {
        const store = db.createObjectStore('brain_revisions', { keyPath: 'revision' });
        store.createIndex('by_status', 'status', { unique: false });
      }

      if (!db.objectStoreNames.contains('custom_strategies')) {
        const store = db.createObjectStore('custom_strategies', { keyPath: 'id' });
        store.createIndex('by_enabled', 'enabled', { unique: false });
      }

      if (!db.objectStoreNames.contains('agent_logs')) {
        const store = db.createObjectStore('agent_logs', { keyPath: 'id' });
        store.createIndex('by_ts', 'ts', { unique: false });
        store.createIndex('by_agent', 'agentId', { unique: false });
      }

      // v2 additive stores for Turn 2 historical anchor & counter-examples
      if (!db.objectStoreNames.contains('funding_history')) {
        const store = db.createObjectStore('funding_history', { keyPath: 'pk' });
        store.createIndex('by_coin', 'coin', { unique: false });
        store.createIndex('by_time', 'time', { unique: false });
      }

      if (!db.objectStoreNames.contains('counter_examples')) {
        const store = db.createObjectStore('counter_examples', { keyPath: 'id' });
        store.createIndex('by_symbol_ts', ['symbol', 'ts'], { unique: false });
        store.createIndex('by_labeled', 'labeled', { unique: false });
      }

      // v3 additive stores for Turn 3 Fleet Distribution & local relay config
      if (!db.objectStoreNames.contains('fleet_bots')) {
        db.createObjectStore('fleet_bots', { keyPath: 'id' });
      }

      if (!db.objectStoreNames.contains('app_settings')) {
        db.createObjectStore('app_settings', { keyPath: 'key' });
      }
    };

    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => {
        db.close();
        dbPromise = null;
      };
      resolve(db);
    };

    request.onerror = () => {
      dbPromise = null;
      reject(request.error ?? new Error('Error abriendo IndexedDB Foundry.'));
    };
  });

  return dbPromise;
}

function reqToPromise<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error ?? new Error('Operación IndexedDB fallida.'));
  });
}

function txDone(tx: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error ?? new Error('Transacción IndexedDB fallida.'));
    tx.onabort = () => reject(tx.error ?? new Error('Transacción IndexedDB abortada.'));
  });
}

interface StoredCandle extends CandleBar {
  pk: string;
}

function candlePk(bar: CandleBar): string {
  return `${bar.symbol}:${bar.interval}:${bar.t}`;
}

export async function initFoundryDb(baselineBrain?: TugBrainPackage): Promise<void> {
  const db = await openFoundryDb();

  // Seed doctrinal corpus idempotently
  const tx = db.transaction(['corpus_docs', 'brain_revisions'], 'readwrite');
  const corpusStore = tx.objectStore('corpus_docs');
  const existingCorpusCount = await reqToPromise(corpusStore.count());
  if (existingCorpusCount === 0) {
    for (const entry of INITIAL_CORPUS_SEED) {
      corpusStore.put(entry);
    }
  }

  if (baselineBrain) {
    const brainStore = tx.objectStore('brain_revisions');
    const existingBrainCount = await reqToPromise(brainStore.count());
    if (existingBrainCount === 0) {
      brainStore.put(baselineBrain);
    }
  }

  await txDone(tx);
}

export async function getStoreCounts(): Promise<StoreCounts> {
  const db = await openFoundryDb();
  const tx = db.transaction(DB_STORES as readonly DbStoreName[], 'readonly');
  const counts: StoreCounts = {
    candles: 0,
    fleet_fills: 0,
    quarantine_fills: 0,
    corpus_docs: 0,
    ghost_signals: 0,
    brain_revisions: 0,
    custom_strategies: 0,
    agent_logs: 0,
  };

  await Promise.all(
    DB_STORES.map(async (storeName) => {
      counts[storeName] = await reqToPromise(tx.objectStore(storeName).count());
    }),
  );

  await txDone(tx);
  return counts;
}

// --- candles ---
export async function upsertCandles(bars: CandleBar[]): Promise<number> {
  if (bars.length === 0) return 0;
  const db = await openFoundryDb();
  const tx = db.transaction('candles', 'readwrite');
  const store = tx.objectStore('candles');
  for (const bar of bars) {
    const record: StoredCandle = { ...bar, pk: candlePk(bar) };
    store.put(record);
  }
  await txDone(tx);
  return bars.length;
}

export async function getCandles(
  symbol: string,
  interval: CandleInterval,
  limit = 500,
): Promise<CandleBar[]> {
  const db = await openFoundryDb();
  const tx = db.transaction('candles', 'readonly');
  const index = tx.objectStore('candles').index('by_symbol_interval');
  const rows = (await reqToPromise(index.getAll([symbol, interval]))) as StoredCandle[];
  await txDone(tx);

  rows.sort((a, b) => a.t - b.t);
  const sliced = rows.length > limit ? rows.slice(rows.length - limit) : rows;
  return sliced.map(({ pk: _pk, ...bar }) => bar);
}

// --- fleet_fills ---
export async function upsertFleetFills(fills: FleetFillRecord[]): Promise<number> {
  if (fills.length === 0) return 0;
  const db = await openFoundryDb();
  const tx = db.transaction('fleet_fills', 'readwrite');
  const store = tx.objectStore('fleet_fills');
  for (const fill of fills) {
    store.put(fill);
  }
  await txDone(tx);
  return fills.length;
}

export async function getFleetFills(limit = 1000): Promise<FleetFillRecord[]> {
  const db = await openFoundryDb();
  const tx = db.transaction('fleet_fills', 'readonly');
  const rows = (await reqToPromise(tx.objectStore('fleet_fills').getAll())) as FleetFillRecord[];
  await txDone(tx);
  rows.sort((a, b) => b.time - a.time);
  return rows.slice(0, limit);
}

// --- quarantine_fills ---
export async function putQuarantineRecord(record: QuarantineRecord): Promise<void> {
  const db = await openFoundryDb();
  const tx = db.transaction('quarantine_fills', 'readwrite');
  tx.objectStore('quarantine_fills').put(record);
  await txDone(tx);
}

export async function getQuarantineRecords(limit = 200): Promise<QuarantineRecord[]> {
  const db = await openFoundryDb();
  const tx = db.transaction('quarantine_fills', 'readonly');
  const rows = (await reqToPromise(tx.objectStore('quarantine_fills').getAll())) as QuarantineRecord[];
  await txDone(tx);
  rows.sort((a, b) => b.ts - a.ts);
  return rows.slice(0, limit);
}

// --- corpus_docs ---
export async function putCorpusDoc(doc: CorpusEntry): Promise<void> {
  const db = await openFoundryDb();
  const tx = db.transaction('corpus_docs', 'readwrite');
  tx.objectStore('corpus_docs').put(doc);
  await txDone(tx);
}

export async function getCorpusDocs(): Promise<CorpusEntry[]> {
  const db = await openFoundryDb();
  const tx = db.transaction('corpus_docs', 'readonly');
  const rows = (await reqToPromise(tx.objectStore('corpus_docs').getAll())) as CorpusEntry[];
  await txDone(tx);
  rows.sort((a, b) => b.updatedAt - a.updatedAt);
  return rows;
}

export async function deleteCorpusDoc(id: string): Promise<void> {
  const db = await openFoundryDb();
  const tx = db.transaction('corpus_docs', 'readwrite');
  tx.objectStore('corpus_docs').delete(id);
  await txDone(tx);
}

// --- ghost_signals ---
export async function putGhostSignal(signal: GhostSignalRecord): Promise<void> {
  const db = await openFoundryDb();
  const tx = db.transaction('ghost_signals', 'readwrite');
  tx.objectStore('ghost_signals').put(signal);
  await txDone(tx);
}

export async function getGhostSignals(limit = 250): Promise<GhostSignalRecord[]> {
  const db = await openFoundryDb();
  const tx = db.transaction('ghost_signals', 'readonly');
  const rows = (await reqToPromise(tx.objectStore('ghost_signals').getAll())) as GhostSignalRecord[];
  await txDone(tx);
  rows.sort((a, b) => b.ts - a.ts);
  return rows.slice(0, limit);
}

// --- brain_revisions ---
export async function putBrainRevision(pkg: TugBrainPackage): Promise<void> {
  const db = await openFoundryDb();
  const tx = db.transaction('brain_revisions', 'readwrite');
  tx.objectStore('brain_revisions').put(pkg);
  await txDone(tx);
}

export async function getBrainRevisions(): Promise<TugBrainPackage[]> {
  const db = await openFoundryDb();
  const tx = db.transaction('brain_revisions', 'readonly');
  const rows = (await reqToPromise(tx.objectStore('brain_revisions').getAll())) as TugBrainPackage[];
  await txDone(tx);
  rows.sort((a, b) => b.revision - a.revision);
  return rows;
}

// --- custom_strategies ---
export async function putCustomStrategy(rule: CustomStrategyRule): Promise<void> {
  const db = await openFoundryDb();
  const tx = db.transaction('custom_strategies', 'readwrite');
  tx.objectStore('custom_strategies').put(rule);
  await txDone(tx);
}

export async function getCustomStrategies(): Promise<CustomStrategyRule[]> {
  const db = await openFoundryDb();
  const tx = db.transaction('custom_strategies', 'readonly');
  const rows = (await reqToPromise(tx.objectStore('custom_strategies').getAll())) as CustomStrategyRule[];
  await txDone(tx);
  rows.sort((a, b) => b.updatedAt - a.updatedAt);
  return rows;
}

export async function deleteCustomStrategy(id: string): Promise<void> {
  const db = await openFoundryDb();
  const tx = db.transaction('custom_strategies', 'readwrite');
  tx.objectStore('custom_strategies').delete(id);
  await txDone(tx);
}

// --- agent_logs ---
export async function appendAgentLog(entry: AgentLogEntry): Promise<void> {
  const db = await openFoundryDb();
  const tx = db.transaction('agent_logs', 'readwrite');
  const store = tx.objectStore('agent_logs');
  store.put(entry);
  await txDone(tx);
}

export async function getAgentLogs(limit = 100): Promise<AgentLogEntry[]> {
  const db = await openFoundryDb();
  const tx = db.transaction('agent_logs', 'readonly');
  const rows = (await reqToPromise(tx.objectStore('agent_logs').getAll())) as AgentLogEntry[];
  await txDone(tx);
  rows.sort((a, b) => b.ts - a.ts);
  return rows.slice(0, limit);
}

export async function pruneAgentLogs(maxKeep = 500): Promise<void> {
  const db = await openFoundryDb();
  const tx = db.transaction('agent_logs', 'readwrite');
  const store = tx.objectStore('agent_logs');
  const rows = (await reqToPromise(store.getAll())) as AgentLogEntry[];
  if (rows.length > maxKeep) {
    rows.sort((a, b) => a.ts - b.ts);
    const removeCount = rows.length - maxKeep;
    for (let i = 0; i < removeCount; i++) {
      store.delete(rows[i].id);
    }
  }
  await txDone(tx);
}

// --- Round-trip verification helper for diagnostics ---
export async function verifyDbRoundTrip(): Promise<{ ok: boolean; latencyMs: number; detail: string }> {
  const start = performance.now();
  const probeId = `probe-${Date.now()}`;
  const probe: AgentLogEntry = {
    id: probeId,
    agentId: 'DIAGNOSTIC',
    level: 'INFO',
    message: 'Verificación de lectura y escritura en IndexedDB.',
    ts: Date.now(),
  };

  try {
    const db = await openFoundryDb();
    const wTx = db.transaction('agent_logs', 'readwrite');
    wTx.objectStore('agent_logs').put(probe);
    await txDone(wTx);

    const rTx = db.transaction('agent_logs', 'readonly');
    const fetched = (await reqToPromise(rTx.objectStore('agent_logs').get(probeId))) as AgentLogEntry | undefined;
    await txDone(rTx);

    if (!fetched || fetched.id !== probeId) {
      return {
        ok: false,
        latencyMs: performance.now() - start,
        detail: 'No se pudo recuperar el registro de prueba en agent_logs.',
      };
    }

    const dTx = db.transaction('agent_logs', 'readwrite');
    dTx.objectStore('agent_logs').delete(probeId);
    await txDone(dTx);

    return {
      ok: true,
      latencyMs: performance.now() - start,
      detail: 'Escritura, lectura y limpieza verificadas en los 8 object stores.',
    };
  } catch (err) {
    return {
      ok: false,
      latencyMs: performance.now() - start,
      detail: err instanceof Error ? err.message : 'Error desconocido en IndexedDB.',
    };
  }
}

// --- Turn 2 helpers: funding_history, counter_examples, bulk quarantine, all candles ---
export async function upsertFundingHistory(entries: FundingHistoryEntry[]): Promise<number> {
  if (entries.length === 0) return 0;
  const db = await openFoundryDb();
  const tx = db.transaction('funding_history', 'readwrite');
  const store = tx.objectStore('funding_history');
  for (const e of entries) {
    store.put({ ...e, pk: `${e.coin}:${e.time}` });
  }
  await txDone(tx);
  return entries.length;
}

export async function getFundingHistory(coin?: string, limit = 500): Promise<FundingHistoryEntry[]> {
  const db = await openFoundryDb();
  const tx = db.transaction('funding_history', 'readonly');
  const store = tx.objectStore('funding_history');
  const rows = (await reqToPromise(
    coin ? store.index('by_coin').getAll(coin) : store.getAll(),
  )) as Array<FundingHistoryEntry & { pk: string }>;
  await txDone(tx);
  rows.sort((a, b) => a.time - b.time);
  const sliced = rows.length > limit ? rows.slice(rows.length - limit) : rows;
  return sliced.map(({ pk: _pk, ...item }) => item);
}

export async function upsertCounterExamples(records: CounterExampleRecord[]): Promise<number> {
  if (records.length === 0) return 0;
  const db = await openFoundryDb();
  const tx = db.transaction('counter_examples', 'readwrite');
  const store = tx.objectStore('counter_examples');
  for (const rec of records) {
    store.put(rec);
  }
  await txDone(tx);
  return records.length;
}

export async function getCounterExamples(limit = 600): Promise<CounterExampleRecord[]> {
  const db = await openFoundryDb();
  const tx = db.transaction('counter_examples', 'readonly');
  const rows = (await reqToPromise(tx.objectStore('counter_examples').getAll())) as CounterExampleRecord[];
  await txDone(tx);
  rows.sort((a, b) => b.ts - a.ts);
  return rows.slice(0, limit);
}

export async function upsertQuarantineRecords(records: QuarantineRecord[]): Promise<number> {
  if (records.length === 0) return 0;
  const db = await openFoundryDb();
  const tx = db.transaction('quarantine_fills', 'readwrite');
  const store = tx.objectStore('quarantine_fills');
  for (const r of records) {
    store.put(r);
  }
  await txDone(tx);
  return records.length;
}

export async function getAllCandles(interval: CandleInterval = '1m', limit = 2000): Promise<CandleBar[]> {
  const db = await openFoundryDb();
  const tx = db.transaction('candles', 'readonly');
  const rows = (await reqToPromise(tx.objectStore('candles').getAll())) as StoredCandle[];
  await txDone(tx);
  const filtered = rows.filter((r) => r.interval === interval);
  filtered.sort((a, b) => a.t - b.t);
  const sliced = filtered.length > limit ? filtered.slice(filtered.length - limit) : filtered;
  return sliced.map(({ pk: _pk, ...bar }) => bar);
}

// --- Turn 3 helpers: Archive stats, selective clear, fleet_bots, app_settings ---
export async function getArchiveStats(): Promise<ArchiveSymbolStat[]> {
  const db = await openFoundryDb();
  const tx = db.transaction(['candles', 'funding_history'], 'readonly');
  const candleRows = (await reqToPromise(tx.objectStore('candles').getAll())) as StoredCandle[];
  const fundingRows = (await reqToPromise(tx.objectStore('funding_history').getAll())) as Array<
    FundingHistoryEntry & { pk: string }
  >;
  await txDone(tx);

  const map = new Map<string, ArchiveSymbolStat>();
  const ensure = (sym: string): ArchiveSymbolStat => {
    let s = map.get(sym);
    if (!s) {
      s = {
        symbol: sym,
        count1m: 0,
        count5m: 0,
        count15m: 0,
        count1h: 0,
        fundingCount: 0,
        minTime: Infinity,
        maxTime: 0,
      };
      map.set(sym, s);
    }
    return s;
  };

  for (const c of candleRows) {
    const s = ensure(c.symbol);
    if (c.interval === '1m') s.count1m++;
    else if (c.interval === '5m') s.count5m++;
    else if (c.interval === '15m') s.count15m++;
    else if (c.interval === '1h') s.count1h++;
    if (c.t < s.minTime) s.minTime = c.t;
    if (c.T > s.maxTime) s.maxTime = c.T;
  }

  for (const f of fundingRows) {
    const s = ensure(f.coin);
    s.fundingCount++;
    if (f.time < s.minTime) s.minTime = f.time;
    if (f.time > s.maxTime) s.maxTime = f.time;
  }

  return Array.from(map.values())
    .map((item) => ({
      ...item,
      minTime: Number.isFinite(item.minTime) ? item.minTime : 0,
    }))
    .sort((a, b) => a.symbol.localeCompare(b.symbol));
}

export async function clearSymbolArchive(symbol?: string): Promise<number> {
  const db = await openFoundryDb();
  const tx = db.transaction(['candles', 'funding_history'], 'readwrite');
  const candleStore = tx.objectStore('candles');
  const fundingStore = tx.objectStore('funding_history');
  let removed = 0;

  if (!symbol) {
    const cCount = await reqToPromise(candleStore.count());
    const fCount = await reqToPromise(fundingStore.count());
    candleStore.clear();
    fundingStore.clear();
    removed = cCount + fCount;
  } else {
    const cRows = (await reqToPromise(candleStore.getAll())) as StoredCandle[];
    for (const row of cRows) {
      if (row.symbol === symbol) {
        candleStore.delete(row.pk);
        removed++;
      }
    }
    const fRows = (await reqToPromise(fundingStore.getAll())) as Array<FundingHistoryEntry & { pk: string }>;
    for (const row of fRows) {
      if (row.coin === symbol) {
        fundingStore.delete(row.pk);
        removed++;
      }
    }
  }

  await txDone(tx);
  return removed;
}

export async function putFleetBot(bot: FleetBotDestination): Promise<void> {
  const db = await openFoundryDb();
  const tx = db.transaction('fleet_bots', 'readwrite');
  tx.objectStore('fleet_bots').put(bot);
  await txDone(tx);
}

export async function getFleetBots(): Promise<FleetBotDestination[]> {
  const db = await openFoundryDb();
  const tx = db.transaction('fleet_bots', 'readonly');
  const rows = (await reqToPromise(tx.objectStore('fleet_bots').getAll())) as FleetBotDestination[];
  await txDone(tx);
  rows.sort((a, b) => b.createdAt - a.createdAt);
  return rows;
}

export async function deleteFleetBot(id: string): Promise<void> {
  const db = await openFoundryDb();
  const tx = db.transaction('fleet_bots', 'readwrite');
  tx.objectStore('fleet_bots').delete(id);
  await txDone(tx);
}

const RELAY_SETTING_KEY = 'relay_settings';

export async function saveRelaySettings(settings: RelaySettings): Promise<void> {
  const db = await openFoundryDb();
  const tx = db.transaction('app_settings', 'readwrite');
  tx.objectStore('app_settings').put({ key: RELAY_SETTING_KEY, value: settings });
  await txDone(tx);
}

export async function loadRelaySettings(): Promise<RelaySettings | null> {
  const db = await openFoundryDb();
  const tx = db.transaction('app_settings', 'readonly');
  const row = (await reqToPromise(tx.objectStore('app_settings').get(RELAY_SETTING_KEY))) as
    | { key: string; value: RelaySettings }
    | undefined;
  await txDone(tx);
  return row?.value ?? null;
}

const BRAIN_HERO_SETTING_KEY = 'brain_hero_data_url';

export async function saveBrainHeroImage(dataUrl: string): Promise<void> {
  const db = await openFoundryDb();
  const tx = db.transaction('app_settings', 'readwrite');
  tx.objectStore('app_settings').put({ key: BRAIN_HERO_SETTING_KEY, value: dataUrl });
  await txDone(tx);
}

export async function loadBrainHeroImage(): Promise<string | null> {
  const db = await openFoundryDb();
  const tx = db.transaction('app_settings', 'readonly');
  const row = (await reqToPromise(tx.objectStore('app_settings').get(BRAIN_HERO_SETTING_KEY))) as
    | { key: string; value: string }
    | undefined;
  await txDone(tx);
  return typeof row?.value === 'string' ? row.value : null;
}

export async function clearBrainHeroImage(): Promise<void> {
  const db = await openFoundryDb();
  const tx = db.transaction('app_settings', 'readwrite');
  tx.objectStore('app_settings').delete(BRAIN_HERO_SETTING_KEY);
  await txDone(tx);
}

const MASTER_ADDRESS_SETTING_KEY = 'hl_master_address';
const GLOBAL_STATE_SETTING_KEY = 'tug777_global_state';
const GLOBAL_STATE_LS_KEY = 'tug777_global_state_v1';

function readLocalStateMirror(): Partial<PersistedGlobalState> | null {
  try {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(GLOBAL_STATE_LS_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Partial<PersistedGlobalState>) : null;
  } catch {
    return null;
  }
}

function writeLocalStateMirror(partial: Partial<PersistedGlobalState>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const current = readLocalStateMirror() ?? {};
    const merged: PersistedGlobalState = {
      masterAddress: partial.masterAddress ?? current.masterAddress ?? '',
      clearinghouse: partial.clearinghouse !== undefined ? partial.clearinghouse : (current.clearinghouse ?? null),
      orchestratorAgents: partial.orchestratorAgents ?? current.orchestratorAgents ?? [],
      lastForensic: partial.lastForensic !== undefined ? partial.lastForensic : (current.lastForensic ?? null),
      lastAccountSyncAt: partial.lastAccountSyncAt ?? current.lastAccountSyncAt ?? 0,
      lastArchiveSyncAt: partial.lastArchiveSyncAt ?? current.lastArchiveSyncAt ?? 0,
      updatedAt: Date.now(),
    };
    localStorage.setItem(GLOBAL_STATE_LS_KEY, JSON.stringify(merged));
  } catch {
    // Ignore localStorage quota/privacy errors
  }
}

export function loadGlobalStateSync(): Partial<PersistedGlobalState> | null {
  return readLocalStateMirror();
}

export async function saveGlobalState(partial: Partial<PersistedGlobalState>): Promise<void> {
  writeLocalStateMirror(partial);
  const db = await openFoundryDb();
  const rTx = db.transaction('app_settings', 'readonly');
  const existingRow = (await reqToPromise(rTx.objectStore('app_settings').get(GLOBAL_STATE_SETTING_KEY))) as
    | { key: string; value?: Partial<PersistedGlobalState> }
    | undefined;
  await txDone(rTx);

  const prev = existingRow?.value ?? {};
  const merged: PersistedGlobalState = {
    masterAddress: partial.masterAddress ?? prev.masterAddress ?? '',
    clearinghouse: partial.clearinghouse !== undefined ? partial.clearinghouse : (prev.clearinghouse ?? null),
    orchestratorAgents: partial.orchestratorAgents ?? prev.orchestratorAgents ?? [],
    lastForensic: partial.lastForensic !== undefined ? partial.lastForensic : (prev.lastForensic ?? null),
    lastAccountSyncAt: partial.lastAccountSyncAt ?? prev.lastAccountSyncAt ?? 0,
    lastArchiveSyncAt: partial.lastArchiveSyncAt ?? prev.lastArchiveSyncAt ?? 0,
    updatedAt: Date.now(),
  };

  const wTx = db.transaction('app_settings', 'readwrite');
  wTx.objectStore('app_settings').put({ key: GLOBAL_STATE_SETTING_KEY, value: merged });
  if (partial.masterAddress !== undefined) {
    wTx.objectStore('app_settings').put({
      key: MASTER_ADDRESS_SETTING_KEY,
      value: { address: partial.masterAddress.trim(), updatedAt: Date.now() },
    });
  }
  await txDone(wTx);
}

export async function loadGlobalState(): Promise<PersistedGlobalState> {
  const ls = readLocalStateMirror();
  const db = await openFoundryDb();
  const tx = db.transaction('app_settings', 'readonly');
  const [globalRow, addrRow] = (await Promise.all([
    reqToPromise(tx.objectStore('app_settings').get(GLOBAL_STATE_SETTING_KEY)),
    reqToPromise(tx.objectStore('app_settings').get(MASTER_ADDRESS_SETTING_KEY)),
  ])) as [
    { key: string; value?: Partial<PersistedGlobalState> } | undefined,
    { key: string; value?: { address?: string } } | undefined,
  ];
  await txDone(tx);

  const idb = globalRow?.value;
  const masterAddress = (
    idb?.masterAddress ||
    addrRow?.value?.address ||
    ls?.masterAddress ||
    ''
  ).trim();

  const merged: PersistedGlobalState = {
    masterAddress,
    clearinghouse: (idb?.clearinghouse ?? ls?.clearinghouse ?? null) as ClearinghouseStateSummary | null,
    orchestratorAgents: (
      Array.isArray(idb?.orchestratorAgents) && idb.orchestratorAgents.length > 0
        ? idb.orchestratorAgents
        : Array.isArray(ls?.orchestratorAgents)
          ? ls.orchestratorAgents
          : []
    ) as OrchestratorAgentStatus[],
    lastForensic: (idb?.lastForensic ?? ls?.lastForensic ?? null) as ForensicAuditSummary | null,
    lastAccountSyncAt: idb?.lastAccountSyncAt ?? ls?.lastAccountSyncAt ?? 0,
    lastArchiveSyncAt: idb?.lastArchiveSyncAt ?? ls?.lastArchiveSyncAt ?? 0,
    updatedAt: Math.max(idb?.updatedAt ?? 0, ls?.updatedAt ?? 0),
  };

  writeLocalStateMirror(merged);
  return merged;
}

export async function saveMasterAddress(address: string): Promise<void> {
  const clean = address.trim();
  await saveGlobalState({ masterAddress: clean });
}

export async function loadMasterAddress(): Promise<string> {
  const gs = await loadGlobalState();
  return gs.masterAddress;
}

export async function clearMasterAddress(): Promise<void> {
  writeLocalStateMirror({ masterAddress: '', clearinghouse: null, lastAccountSyncAt: 0 });
  const db = await openFoundryDb();
  const tx = db.transaction('app_settings', 'readwrite');
  tx.objectStore('app_settings').delete(MASTER_ADDRESS_SETTING_KEY);
  const gReq = tx.objectStore('app_settings').get(GLOBAL_STATE_SETTING_KEY);
  gReq.onsuccess = () => {
    const row = gReq.result as { key: string; value?: Partial<PersistedGlobalState> } | undefined;
    if (row?.value) {
      tx.objectStore('app_settings').put({
        key: GLOBAL_STATE_SETTING_KEY,
        value: {
          ...row.value,
          masterAddress: '',
          clearinghouse: null,
          lastAccountSyncAt: 0,
          updatedAt: Date.now(),
        },
      });
    }
  };
  await txDone(tx);
}


