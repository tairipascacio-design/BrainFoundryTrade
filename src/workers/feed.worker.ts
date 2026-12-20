import {
  HYPERLIQUID_INFO_URL,
  HYPERLIQUID_WS_URL,
  REST_MAX_CONCURRENT,
  REST_MIN_SPACING_MS,
  UI_EMIT_INTERVAL_MS,
} from '../core/constants.ts';
import {
  buildMarketSnapshot,
  computeCrossPerpMetrics,
  createSymbolState,
  ingestTrades,
  updateSpoofTracking,
  type SymbolStateBuffers,
} from '../core/snapshotEngine.ts';
import type {
  AgentLogEntry,
  AgentState,
  AgentStatus,
  CandleBar,
  CandleInterval,
  FundingHistoryEntry,
  L2BookSnapshot,
  MarketSnapshot,
  TradeTick,
  WorkerInMessage,
  WorkerOutMessage,
} from '../core/types.ts';

interface WorkerScopeLike {
  postMessage: (message: WorkerOutMessage) => void;
  onmessage: ((ev: MessageEvent<WorkerInMessage>) => void) | null;
}

const workerScope = self as unknown as WorkerScopeLike;

function emit(msg: WorkerOutMessage): void {
  workerScope.postMessage(msg);
}

function makeLog(agentId: string, level: AgentLogEntry['level'], message: string): void {
  emit({
    type: 'LOG',
    entry: {
      id: `${agentId}-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      agentId,
      level,
      message,
      ts: Date.now(),
    },
  });
}

// ============================================================================
// AGENTE 02: Archive & Macro Harvester — Cola secuencial anti-429 (máx 2)
// ============================================================================
interface RestJob {
  id: string;
  label: string;
  body: Record<string, unknown>;
  onSuccess: (data: unknown) => void;
  attempt: number;
}

class HyperliquidRestQueue {
  private queue: RestJob[] = [];
  private inFlight = 0;
  private lastDispatchAt = 0;
  private backoffUntil = 0;
  private currentBackoffMs = 0;
  private drainTimer: ReturnType<typeof setTimeout> | null = null;
  private running = false;

  public state: AgentState = 'IDLE';
  public lastHeartbeat = Date.now();
  public detail = 'En espera';

  public start(): void {
    this.running = true;
    this.state = 'RUNNING';
    this.scheduleDrain();
  }

  public stop(): void {
    this.running = false;
    this.state = 'IDLE';
    this.queue = [];
    if (this.drainTimer) {
      clearTimeout(this.drainTimer);
      this.drainTimer = null;
    }
  }

  public enqueue(label: string, body: Record<string, unknown>, onSuccess: (data: unknown) => void): void {
    if (!this.running) return;
    this.queue.push({
      id: `${label}-${Date.now()}-${Math.floor(Math.random() * 1e5)}`,
      label,
      body,
      onSuccess,
      attempt: 0,
    });
    this.scheduleDrain();
  }

  public getStatus(): AgentStatus {
    return {
      agentId: 'AGENT-02',
      name: 'Archive & Macro Harvester',
      state: this.state,
      lastHeartbeat: this.lastHeartbeat,
      messagesPerSec: 0,
      queueDepth: this.queue.length,
      inFlightRequests: this.inFlight,
      rateLimitBackoffMs: this.currentBackoffMs,
      detail: this.detail,
    };
  }

  private scheduleDrain(delayMs = 20): void {
    if (!this.running || this.drainTimer) return;
    this.drainTimer = setTimeout(() => {
      this.drainTimer = null;
      this.drain();
    }, delayMs);
  }

  private drain(): void {
    if (!this.running) return;
    const now = Date.now();

    if (now < this.backoffUntil) {
      this.state = 'BACKOFF';
      this.scheduleDrain(this.backoffUntil - now);
      return;
    }

    if (this.currentBackoffMs > 0) {
      this.currentBackoffMs = 0;
      this.state = 'RUNNING';
    }

    while (this.inFlight < REST_MAX_CONCURRENT && this.queue.length > 0) {
      const elapsed = Date.now() - this.lastDispatchAt;
      if (elapsed < REST_MIN_SPACING_MS) {
        this.scheduleDrain(REST_MIN_SPACING_MS - elapsed);
        return;
      }

      const job = this.queue.shift();
      if (!job) break;
      this.dispatch(job);
    }
  }

  private async dispatch(job: RestJob): Promise<void> {
    this.inFlight++;
    this.lastDispatchAt = Date.now();
    this.detail = `REST ${job.label}`;

    try {
      const res = await fetch(HYPERLIQUID_INFO_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(job.body),
      });

      if (res.status === 429 || res.status >= 500) {
        const retryWait = Math.min(30_000, 1200 * Math.pow(2, job.attempt));
        this.currentBackoffMs = retryWait;
        this.backoffUntil = Date.now() + retryWait;
        this.state = 'BACKOFF';
        this.detail = `HTTP ${res.status} backoff ${Math.round(retryWait / 1000)}s`;
        makeLog('AGENT-02', 'WARN', `HTTP ${res.status} en ${job.label}. Backoff ${retryWait}ms.`);
        if (job.attempt < 4) {
          this.queue.unshift({ ...job, attempt: job.attempt + 1 });
        }
        return;
      }

      if (!res.ok) {
        makeLog('AGENT-02', 'ERROR', `HTTP ${res.status} en ${job.label}.`);
        return;
      }

      const data: unknown = await res.json();
      this.lastHeartbeat = Date.now();
      this.state = 'RUNNING';
      this.detail = `OK ${job.label}`;
      job.onSuccess(data);
    } catch (err) {
      const wait = Math.min(20_000, 1500 * Math.pow(2, job.attempt));
      this.currentBackoffMs = wait;
      this.backoffUntil = Date.now() + wait;
      this.state = 'BACKOFF';
      this.detail = err instanceof Error ? err.message : 'Fallo de red REST';
      makeLog('AGENT-02', 'WARN', `Red REST ${job.label}: ${this.detail}`);
      if (job.attempt < 3) {
        this.queue.unshift({ ...job, attempt: job.attempt + 1 });
      }
    } finally {
      this.inFlight--;
      this.scheduleDrain(REST_MIN_SPACING_MS);
    }
  }
}

// ============================================================================
// AGENTE 01: Feed & Microstructure Sentinel — WebSocket Hyperliquid Real
// ============================================================================
const states = new Map<string, SymbolStateBuffers>();
const pendingClosedCandles: CandleBar[] = [];
const restQueue = new HyperliquidRestQueue();

let activeSymbols: string[] = [];
let ws: WebSocket | null = null;
let wsRunning = false;
let reconnectAttempt = 0;
let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
let pingTimer: ReturnType<typeof setInterval> | null = null;
let emitTimer: ReturnType<typeof setInterval> | null = null;
let metaPollTimer: ReturnType<typeof setInterval> | null = null;
let statusTimer: ReturnType<typeof setInterval> | null = null;
let restFallbackWatchdogTimer: ReturnType<typeof setInterval> | null = null;
let restFallbackPollTimer: ReturnType<typeof setInterval> | null = null;
let restFallbackActive = false;
let restPollInFlight = false;
let wsStartedAt = 0;

let activeSubscriptions: Array<Record<string, string>> = [];
let wsMsgCountWindow = 0;
let wsMessagesPerSec = 0;
let lastWsMessageAt = 0;
let lastWsDataAt = 0;
let lastRateWindowAt = Date.now();
let dirtySymbols = new Set<string>();
let agent01State: AgentState = 'CONNECTING';
let agent01Detail = 'Conectando a Hyperliquid…';

function getOrCreateState(symbol: string): SymbolStateBuffers {
  let s = states.get(symbol);
  if (!s) {
    s = createSymbolState(symbol);
    states.set(symbol, s);
  }
  return s;
}

function toNum(v: unknown, fallback = 0): number {
  const n = typeof v === 'number' ? v : typeof v === 'string' ? Number(v) : NaN;
  return Number.isFinite(n) ? n : fallback;
}

function upsertCandleIntoArray(arr: CandleBar[], next: CandleBar, maxLen: number): boolean {
  let closedPrevious = false;
  if (arr.length === 0) {
    arr.push(next);
    return false;
  }

  const last = arr[arr.length - 1];
  if (next.t === last.t) {
    arr[arr.length - 1] = next;
  } else if (next.t > last.t) {
    if (!last.closed) {
      last.closed = true;
      closedPrevious = true;
      pendingClosedCandles.push({ ...last });
    }
    arr.push(next);
    if (arr.length > maxLen) {
      arr.splice(0, arr.length - maxLen);
    }
  } else {
    // Backfill o vela pasada
    const existingIdx = arr.findIndex((b) => b.t === next.t);
    if (existingIdx >= 0) {
      arr[existingIdx] = next;
    } else {
      arr.push(next);
      arr.sort((a, b) => a.t - b.t);
      if (arr.length > maxLen) {
        arr.splice(0, arr.length - maxLen);
      }
    }
  }
  return closedPrevious;
}

function parseRawCandle(raw: Record<string, unknown>, fallbackSymbol: string, fallbackInterval: CandleInterval, closed: boolean): CandleBar | null {
  const t = toNum(raw.t, 0);
  if (t <= 0) return null;
  const intervalRaw = typeof raw.i === 'string' ? raw.i : fallbackInterval;
  const interval: CandleInterval =
    intervalRaw === '1h'
      ? '1h'
      : intervalRaw === '15m'
        ? '15m'
        : intervalRaw === '5m'
          ? '5m'
          : '1m';
  const durationMs =
    interval === '1h'
      ? 3_600_000
      : interval === '15m'
        ? 900_000
        : interval === '5m'
          ? 300_000
          : 60_000;
  return {
    symbol: typeof raw.s === 'string' ? raw.s : fallbackSymbol,
    interval,
    t,
    T: toNum(raw.T, t + durationMs),
    o: toNum(raw.o),
    h: toNum(raw.h),
    l: toNum(raw.l),
    c: toNum(raw.c),
    v: toNum(raw.v),
    n: toNum(raw.n),
    closed,
  };
}

function emitWsState(state: 'CONNECTING' | 'OPEN' | 'RECONNECTING' | 'CLOSED'): void {
  emit({
    type: 'WS_STATE',
    state,
    reconnectAttempt,
    subscriptions: activeSubscriptions.map((s) =>
      s.coin ? `${s.type}:${s.coin}${s.interval ? `:${s.interval}` : ''}` : s.type,
    ),
    lastMessageAt: lastWsMessageAt,
  });
}

function buildSubscriptionsForSymbols(symbols: string[]): Array<Record<string, string>> {
  const subs: Array<Record<string, string>> = [{ type: 'allMids' }];
  for (const coin of symbols) {
    subs.push({ type: 'l2Book', coin });
    subs.push({ type: 'trades', coin });
    subs.push({ type: 'candle', coin, interval: '1m' });
    subs.push({ type: 'candle', coin, interval: '5m' });
    subs.push({ type: 'activeAssetCtx', coin });
  }
  return subs;
}

function sendSubOp(method: 'subscribe' | 'unsubscribe', sub: Record<string, string>): void {
  if (ws && ws.readyState === WebSocket.OPEN) {
    ws.send(JSON.stringify({ method, subscription: sub }));
  }
}

function rotateSubscriptions(nextSymbols: string[]): void {
  // Preserve exact Hyperliquid coin casing (e.g. kPEPE, kBONK)
  const clean = Array.from(new Set(nextSymbols.map((s) => s.trim()).filter(Boolean)));
  if (clean.length === 0) return;

  const targetSubs = buildSubscriptionsForSymbols(clean);
  const keyOf = (s: Record<string, string>) => `${s.type}|${s.coin ?? ''}|${s.interval ?? ''}`;
  const prevKeys = new Set(activeSubscriptions.map(keyOf));
  const nextKeys = new Set(targetSubs.map(keyOf));

  for (const sub of activeSubscriptions) {
    if (!nextKeys.has(keyOf(sub))) {
      sendSubOp('unsubscribe', sub);
    }
  }
  for (const sub of targetSubs) {
    if (!prevKeys.has(keyOf(sub))) {
      sendSubOp('subscribe', sub);
    }
  }

  activeSymbols = clean;
  activeSubscriptions = targetSubs;
  for (const coin of clean) {
    getOrCreateState(coin);
    dirtySymbols.add(coin);
  }
  enqueueInitialHarvest(clean);
  makeLog('AGENT-01', 'INFO', `Suscripciones rotadas a: ${clean.join(', ')}`);
}

function applyAssetCtx(coin: string, ctx: Record<string, unknown>): void {
  const st = getOrCreateState(coin);
  const now = Date.now();
  const markPx = toNum(ctx.markPx);
  const oraclePx = toNum(ctx.oraclePx, markPx);
  const midPx = toNum(ctx.midPx, markPx);
  const openInterest = toNum(ctx.openInterest);
  const funding = toNum(ctx.funding);

  st.assetCtx = {
    symbol: coin,
    markPx,
    oraclePx,
    midPx,
    funding,
    openInterest,
    prevDayPx: toNum(ctx.prevDayPx),
    dayNtlVlm: toNum(ctx.dayNtlVlm),
    premium: toNum(ctx.premium),
    updatedAt: now,
  };

  if (openInterest > 0) {
    st.oiHistory.push({ ts: now, oi: openInterest });
    const cutoff = now - 900_000;
    while (st.oiHistory.length > 0 && st.oiHistory[0].ts < cutoff) {
      st.oiHistory.shift();
    }
  }
  dirtySymbols.add(coin);
}

function applyAllMids(midsMap: Record<string, unknown>, fromWs: boolean): void {
  const now = Date.now();
  let updated = 0;
  for (const coin of activeSymbols) {
    const rawPx = midsMap[coin];
    const midPx = toNum(rawPx, 0);
    if (midPx <= 0) continue;
    const st = getOrCreateState(coin);
    if (st.assetCtx) {
      st.assetCtx = {
        ...st.assetCtx,
        midPx,
        markPx: st.assetCtx.markPx > 0 ? st.assetCtx.markPx : midPx,
        oraclePx: st.assetCtx.oraclePx > 0 ? st.assetCtx.oraclePx : midPx,
        updatedAt: now,
      };
    } else {
      st.assetCtx = {
        symbol: coin,
        markPx: midPx,
        oraclePx: midPx,
        midPx,
        funding: 0,
        openInterest: 0,
        prevDayPx: midPx,
        dayNtlVlm: 0,
        premium: 0,
        updatedAt: now,
      };
    }
    dirtySymbols.add(coin);
    updated++;
  }
  if (updated > 0 && !fromWs) {
    lastWsMessageAt = now;
    wsMsgCountWindow += updated;
  }
}

function applyRawL2Book(d: Record<string, unknown>, fallbackCoin: string, ts: number): void {
  const coin = typeof d.coin === 'string' && d.coin ? d.coin : fallbackCoin;
  const levels = Array.isArray(d.levels) ? d.levels : [];
  if (!coin || levels.length < 2) return;
  const rawBids = Array.isArray(levels[0]) ? levels[0] : [];
  const rawAsks = Array.isArray(levels[1]) ? levels[1] : [];
  const snapBook: L2BookSnapshot = {
    symbol: coin,
    time: toNum(d.time, ts),
    bids: rawBids.slice(0, 10).map((lv) => {
      const obj = lv as Record<string, unknown>;
      return { px: toNum(obj.px), sz: toNum(obj.sz), n: toNum(obj.n) };
    }),
    asks: rawAsks.slice(0, 10).map((lv) => {
      const obj = lv as Record<string, unknown>;
      return { px: toNum(obj.px), sz: toNum(obj.sz), n: toNum(obj.n) };
    }),
  };
  const st = getOrCreateState(coin);
  updateSpoofTracking(st, snapBook);
  dirtySymbols.add(coin);
}

function stopRestFallbackPolling(): void {
  if (!restFallbackActive) return;
  restFallbackActive = false;
  if (restFallbackPollTimer) {
    clearInterval(restFallbackPollTimer);
    restFallbackPollTimer = null;
  }
  makeLog('AGENT-01', 'INFO', 'WebSocket Hyperliquid reestablecido. Polling REST fallback en pausa.');
}

async function runRestFallbackTick(): Promise<void> {
  if (!wsRunning || restPollInFlight || activeSymbols.length === 0) return;
  restPollInFlight = true;
  const now = Date.now();
  try {
    const midsRes = await fetch(HYPERLIQUID_INFO_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'allMids' }),
    });
    if (midsRes.ok) {
      const midsData: unknown = await midsRes.json();
      if (midsData && typeof midsData === 'object') {
        applyAllMids(midsData as Record<string, unknown>, false);
      }
    }

    const targets = activeSymbols.slice(0, 4);
    await Promise.all(
      targets.map(async (coin) => {
        try {
          const bookRes = await fetch(HYPERLIQUID_INFO_URL, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ type: 'l2Book', coin }),
          });
          if (!bookRes.ok) return;
          const bookData: unknown = await bookRes.json();
          if (bookData && typeof bookData === 'object') {
            applyRawL2Book(bookData as Record<string, unknown>, coin, now);
            lastWsMessageAt = Date.now();
            wsMsgCountWindow++;
          }
        } catch {
          // Continue with remaining pairs
        }
      }),
    );

    agent01State = 'RUNNING';
    agent01Detail = `REST live 1000ms (${activeSymbols.join(', ')})`;
    emitWsState('OPEN');
  } catch (err) {
    agent01State = 'BACKOFF';
    agent01Detail = err instanceof Error ? err.message : 'Fallo REST fallback Hyperliquid';
    emitWsState('RECONNECTING');
  } finally {
    restPollInFlight = false;
  }
}

function startRestFallbackPolling(): void {
  if (restFallbackActive || !wsRunning) return;
  restFallbackActive = true;
  agent01Detail = 'WS sin datos >3s · activando REST live 1000ms';
  makeLog('AGENT-01', 'WARN', 'Sin mensajes WS en 3s. Activando polling REST real cada 1000ms a Hyperliquid /info.');
  void runRestFallbackTick();
  restFallbackPollTimer = setInterval(() => {
    void runRestFallbackTick();
  }, 1000);
}

function handleWsMessage(rawEvent: MessageEvent): void {
  const now = Date.now();
  lastWsMessageAt = now;
  wsMsgCountWindow++;

  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(String(rawEvent.data)) as Record<string, unknown>;
  } catch {
    return;
  }

  const channel = parsed.channel;
  const data = parsed.data;

  if (channel === 'pong' || channel === 'subscriptionResponse') {
    return;
  }

  lastWsDataAt = now;
  if (restFallbackActive) {
    stopRestFallbackPolling();
  }

  if (channel === 'allMids' && data && typeof data === 'object') {
    const d = data as { mids?: Record<string, unknown> };
    const mids = d.mids && typeof d.mids === 'object' ? d.mids : (data as Record<string, unknown>);
    applyAllMids(mids, true);
    return;
  }

  if (channel === 'l2Book' && data && typeof data === 'object') {
    applyRawL2Book(data as Record<string, unknown>, '', lastWsMessageAt);
    return;
  }

  if (channel === 'trades' && Array.isArray(data)) {
    const byCoin = new Map<string, TradeTick[]>();
    for (let i = 0; i < data.length; i++) {
      const item = data[i] as Record<string, unknown>;
      const coin = typeof item.coin === 'string' ? item.coin : '';
      if (!coin) continue;
      const tick: TradeTick = {
        symbol: coin,
        side: item.side === 'B' ? 'B' : 'A',
        px: toNum(item.px),
        sz: toNum(item.sz),
        time: toNum(item.time, lastWsMessageAt),
        tid: toNum(item.tid),
      };
      const list = byCoin.get(coin) ?? [];
      list.push(tick);
      byCoin.set(coin, list);
    }
    byCoin.forEach((ticks, coin) => {
      const st = getOrCreateState(coin);
      ingestTrades(st, ticks, lastWsMessageAt);
      dirtySymbols.add(coin);
    });
    return;
  }

  if (channel === 'candle' && data && typeof data === 'object') {
    const bar = parseRawCandle(data as Record<string, unknown>, '', '1m', false);
    if (!bar) return;
    const st = getOrCreateState(bar.symbol);
    if (bar.interval === '1m') {
      const closed = upsertCandleIntoArray(st.candles1m, bar, 360);
      if (closed) st.lastClosed1mTs = lastWsMessageAt;
    } else if (bar.interval === '5m') {
      const closed = upsertCandleIntoArray(st.candles5m, bar, 240);
      if (closed) st.lastClosed5mTs = lastWsMessageAt;
    }
    dirtySymbols.add(bar.symbol);
    return;
  }

  if (channel === 'activeAssetCtx' && data && typeof data === 'object') {
    const d = data as Record<string, unknown>;
    const coin = typeof d.coin === 'string' ? d.coin : '';
    const ctx = d.ctx && typeof d.ctx === 'object' ? (d.ctx as Record<string, unknown>) : null;
    if (coin && ctx) {
      applyAssetCtx(coin, ctx);
    }
  }
}

function connectWs(): void {
  if (!wsRunning) return;
  if (ws && (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING)) {
    return;
  }

  agent01State = 'CONNECTING';
  agent01Detail = `Conectando a ${HYPERLIQUID_WS_URL}`;
  emitWsState(reconnectAttempt > 0 ? 'RECONNECTING' : 'CONNECTING');

  try {
    ws = new WebSocket(HYPERLIQUID_WS_URL);
  } catch (err) {
    agent01State = 'ERROR';
    agent01Detail = err instanceof Error ? err.message : 'No se pudo abrir WebSocket';
    scheduleReconnect();
    return;
  }

  ws.onopen = () => {
    reconnectAttempt = 0;
    agent01State = 'RUNNING';
    agent01Detail = `En vivo (${activeSymbols.join(', ')})`;
    activeSubscriptions = buildSubscriptionsForSymbols(activeSymbols);
    for (const sub of activeSubscriptions) {
      sendSubOp('subscribe', sub);
    }
    emitWsState('OPEN');
    makeLog('AGENT-01', 'INFO', `WebSocket abierto en Hyperliquid. ${activeSubscriptions.length} canales activos.`);
  };

  ws.onmessage = handleWsMessage;

  ws.onerror = () => {
    agent01State = 'BACKOFF';
    agent01Detail = 'Error en socket Hyperliquid';
    makeLog('AGENT-01', 'WARN', 'Error en WebSocket de Hyperliquid.');
  };

  ws.onclose = () => {
    ws = null;
    if (!wsRunning) {
      agent01State = 'IDLE';
      agent01Detail = 'Desconectado';
      emitWsState('CLOSED');
      return;
    }
    scheduleReconnect();
  };
}

function scheduleReconnect(): void {
  if (!wsRunning || reconnectTimer) return;
  reconnectAttempt++;
  const delay = Math.min(25_000, 1000 * Math.pow(2, Math.min(reconnectAttempt - 1, 5)));
  agent01State = 'BACKOFF';
  agent01Detail = `Reconexión #${reconnectAttempt} en ${Math.round(delay / 1000)}s`;
  emitWsState('RECONNECTING');
  makeLog('AGENT-01', 'WARN', `Socket cerrado. Reintento #${reconnectAttempt} en ${delay}ms.`);
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null;
    connectWs();
  }, delay);
}

function enqueueCandleBackfill(symbol: string, interval: CandleInterval, bars: number): void {
  const intervalMs =
    interval === '1h'
      ? 3_600_000
      : interval === '15m'
        ? 900_000
        : interval === '5m'
          ? 300_000
          : 60_000;
  const endTime = Date.now();
  const startTime = endTime - bars * intervalMs;
  restQueue.enqueue(
    `candleSnapshot:${symbol}:${interval}`,
    {
      type: 'candleSnapshot',
      req: { coin: symbol, interval, startTime, endTime },
    },
    (data) => {
      if (!Array.isArray(data)) return;
      const st = getOrCreateState(symbol);
      const parsedBars: CandleBar[] = [];
      for (let i = 0; i < data.length; i++) {
        const b = parseRawCandle(data[i] as Record<string, unknown>, symbol, interval, i < data.length - 1);
        if (b) {
          parsedBars.push(b);
          if (interval === '1m') upsertCandleIntoArray(st.candles1m, b, 360);
          else if (interval === '5m') upsertCandleIntoArray(st.candles5m, b, 240);
          else if (interval === '15m') upsertCandleIntoArray(st.candles15m, b, 160);
        }
      }
      if (parsedBars.length > 0) {
        emit({ type: 'CANDLES_BATCH', candles: parsedBars });
        if (interval !== '1h') dirtySymbols.add(symbol);
      }
    },
  );
}

function enqueueMetaAndAssetCtxs(symbols: string[]): void {
  const symbolSet = new Set(symbols);
  restQueue.enqueue('metaAndAssetCtxs', { type: 'metaAndAssetCtxs' }, (data) => {
    if (!Array.isArray(data) || data.length < 2) return;
    const meta = data[0] as { universe?: Array<{ name?: string }> };
    const ctxs = Array.isArray(data[1]) ? (data[1] as Array<Record<string, unknown>>) : [];
    const universe = meta?.universe ?? [];
    for (let i = 0; i < universe.length && i < ctxs.length; i++) {
      const name = universe[i]?.name;
      if (name && symbolSet.has(name)) {
        applyAssetCtx(name, ctxs[i]);
      }
    }
  });
}

function enqueueFundingHistory(symbol: string, days = 14): void {
  const cleanCoin = symbol.trim();
  if (!cleanCoin) return;
  const endTime = Date.now();
  const startTime = endTime - Math.max(1, days) * 86_400_000;
  restQueue.enqueue(
    `fundingHistory:${cleanCoin}:${days}d`,
    { type: 'fundingHistory', coin: cleanCoin, startTime, endTime },
    (data) => {
      if (!Array.isArray(data)) {
        makeLog('AGENT-02', 'WARN', `fundingHistory sin arreglo para ${cleanCoin}.`);
        return;
      }
      const entries: FundingHistoryEntry[] = [];
      const st = getOrCreateState(cleanCoin);
      const rates: number[] = [];
      for (let i = 0; i < data.length; i++) {
        const row = data[i] as Record<string, unknown>;
        const rate = toNum(row.fundingRate);
        const ts = toNum(row.time);
        if (ts <= 0) continue;
        rates.push(rate);
        entries.push({
          coin: typeof row.coin === 'string' && row.coin ? row.coin : cleanCoin,
          fundingRate: rate,
          premium: toNum(row.premium),
          time: ts,
        });
      }
      st.fundingHistory = rates.slice(-72);
      if (entries.length > 0) {
        emit({ type: 'FUNDING_HISTORY_BATCH', symbol: cleanCoin, entries });
        dirtySymbols.add(cleanCoin);
      } else {
        makeLog('AGENT-02', 'INFO', `fundingHistory vacío para ${cleanCoin} (${days}d).`);
      }
    },
  );
}

function enqueueInitialHarvest(symbols: string[]): void {
  enqueueMetaAndAssetCtxs(symbols);
  for (const sym of symbols) {
    enqueueCandleBackfill(sym, '1m', 240);
    enqueueCandleBackfill(sym, '5m', 288);
    enqueueCandleBackfill(sym, '15m', 1344);
    enqueueCandleBackfill(sym, '1h', 336);
    enqueueFundingHistory(sym, 14);
  }
}

function flushSnapshots(): void {
  const now = Date.now();
  if (activeSymbols.length === 0) return;

  if (pendingClosedCandles.length > 0) {
    const batch = pendingClosedCandles.splice(0, pendingClosedCandles.length);
    emit({ type: 'CANDLES_BATCH', candles: batch });
  }

  if (dirtySymbols.size === 0) return;

  const allStates = activeSymbols.map((sym) => getOrCreateState(sym));
  const btcState = states.get('BTC');
  const snapshots: MarketSnapshot[] = [];

  for (const st of allStates) {
    if (!dirtySymbols.has(st.symbol)) continue;
    if (!st.book && !st.assetCtx && st.candles1m.length === 0) continue;

    const cross = computeCrossPerpMetrics(st, btcState, allStates);
    const closed1m = st.lastClosed1mTs > 0 && now - st.lastClosed1mTs <= UI_EMIT_INTERVAL_MS * 2;
    const closed5m = st.lastClosed5mTs > 0 && now - st.lastClosed5mTs <= UI_EMIT_INTERVAL_MS * 2;
    const snap = buildMarketSnapshot(st, cross, now, closed1m, closed5m);
    st.prevSnapshot = snap;
    snapshots.push(snap);
  }

  dirtySymbols.clear();
  if (snapshots.length > 0) {
    emit({ type: 'SNAPSHOT_BATCH', snapshots, emittedAt: now });
  }
}

function emitAgentStatuses(): void {
  const now = Date.now();
  const dtSec = Math.max(0.5, (now - lastRateWindowAt) / 1000);
  wsMessagesPerSec = wsMsgCountWindow / dtSec;
  wsMsgCountWindow = 0;
  lastRateWindowAt = now;

  emit({
    type: 'AGENT_STATUS',
    agents: [
      {
        agentId: 'AGENT-01',
        name: 'Feed & Microstructure Sentinel',
        state: agent01State,
        lastHeartbeat: lastWsMessageAt,
        messagesPerSec: wsMessagesPerSec,
        queueDepth: dirtySymbols.size,
        inFlightRequests: ws && ws.readyState === WebSocket.OPEN ? 1 : 0,
        rateLimitBackoffMs: 0,
        detail: agent01Detail,
      },
      restQueue.getStatus(),
    ],
  });
}

function startEngine(symbols: string[]): void {
  activeSymbols = Array.from(new Set(symbols.map((s) => s.trim()).filter(Boolean)));
  for (const sym of activeSymbols) getOrCreateState(sym);

  wsRunning = true;
  wsStartedAt = Date.now();
  lastWsDataAt = 0;
  restQueue.start();
  connectWs();
  enqueueInitialHarvest(activeSymbols);

  if (!pingTimer) {
    pingTimer = setInterval(() => {
      if (ws && ws.readyState === WebSocket.OPEN) {
        ws.send(JSON.stringify({ method: 'ping' }));
      }
    }, 25_000);
  }

  if (!emitTimer) {
    emitTimer = setInterval(flushSnapshots, UI_EMIT_INTERVAL_MS);
  }

  if (!metaPollTimer) {
    metaPollTimer = setInterval(() => {
      enqueueMetaAndAssetCtxs(activeSymbols);
    }, 30_000);
  }

  if (!statusTimer) {
    statusTimer = setInterval(emitAgentStatuses, 1_000);
  }

  if (!restFallbackWatchdogTimer) {
    restFallbackWatchdogTimer = setInterval(() => {
      if (!wsRunning) return;
      const now = Date.now();
      const wsSilent = lastWsDataAt === 0 ? now - wsStartedAt >= 3000 : now - lastWsDataAt >= 3000;
      if (wsSilent && !restFallbackActive) {
        startRestFallbackPolling();
      }
    }, 500);
  }

  emitAgentStatuses();
}

function stopEngine(): void {
  wsRunning = false;
  restQueue.stop();
  stopRestFallbackPolling();
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (pingTimer) {
    clearInterval(pingTimer);
    pingTimer = null;
  }
  if (emitTimer) {
    clearInterval(emitTimer);
    emitTimer = null;
  }
  if (metaPollTimer) {
    clearInterval(metaPollTimer);
    metaPollTimer = null;
  }
  if (statusTimer) {
    clearInterval(statusTimer);
    statusTimer = null;
  }
  if (restFallbackWatchdogTimer) {
    clearInterval(restFallbackWatchdogTimer);
    restFallbackWatchdogTimer = null;
  }
  if (ws) {
    ws.close();
    ws = null;
  }
  agent01State = 'IDLE';
  agent01Detail = 'Detenido por usuario';
  emitWsState('CLOSED');
  emitAgentStatuses();
}

workerScope.onmessage = (ev: MessageEvent<WorkerInMessage>) => {
  const msg = ev.data;
  if (!msg) return;

  switch (msg.type) {
    case 'START':
      startEngine(msg.symbols);
      break;
    case 'STOP':
      stopEngine();
      break;
    case 'ROTATE_SYMBOLS':
      rotateSubscriptions(msg.symbols);
      break;
    case 'REQUEST_CANDLE_BACKFILL':
      enqueueCandleBackfill(msg.symbol, msg.interval, msg.bars);
      break;
    case 'REQUEST_FUNDING_BACKFILL':
      enqueueFundingHistory(msg.symbol, msg.days ?? 14);
      break;
    case 'REQUEST_USER_FILLS':
      restQueue.enqueue(
        `userFillsByTime:${msg.user.slice(0, 8)}`,
        {
          type: 'userFillsByTime',
          user: msg.user,
          startTime: msg.startTime,
          aggregateByTime: true,
        },
        (data) => {
          if (Array.isArray(data)) {
            emit({
              type: 'USER_FILLS_BATCH',
              user: msg.user,
              fills: data as Array<Record<string, unknown>>,
            });
          }
        },
      );
      break;
  }
};
