import type {
  KnowledgeSourceKey,
  MultiTimeframeRegime,
  RegimeLabel,
} from '../core/brainContracts.ts';
import {
  BRAIN_SCHEMA_VERSION,
  BrainMemoryDB,
  type HistoryMarketSnapshotRecord,
  type MemoryProvenance,
} from '../core/db.ts';

const HYPERLIQUID_INFO_ENDPOINT = 'https://api.hyperliquid.xyz/info' as const;

export interface RawHistoricalCandle {
  t: number; // open timestamp ms
  T: number; // close timestamp ms
  o: number | string;
  h: number | string;
  l: number | string;
  c: number | string;
  v: number | string;
  n?: number;
}

export interface HistoryIngestionOptions {
  symbol: string;
  timeframe: '1m' | '5m' | '15m' | '1h' | '4h';
  contextTimeframe?: string;
  asOfTimestamp: number;
  receivedAt?: number;
  endpoint?: string;
  ttlSeconds?: number;
  candles?: RawHistoricalCandle[];
}

export interface HistoryIngestionSummary {
  ingested: number;
  quarantined: number;
  errors: string[];
}

function toFiniteNumber(value: number | string | undefined): number {
  const n = typeof value === 'number' ? value : Number(value);
  return Number.isFinite(n) ? n : Number.NaN;
}

function classifySimpleRegime(
  windowCandles: Array<{ h: number; l: number; c: number }>,
  asOfTs: number,
  timeframe: string,
  contextTimeframe: string,
  ttlSeconds: number,
): MultiTimeframeRegime {
  if (windowCandles.length < 3) {
    return {
      primaryTimeframe: timeframe,
      contextTimeframe,
      regime: 'RANGO',
      confidence: 0.5,
      ttlSeconds,
      expiresAt: asOfTs + ttlSeconds * 1000,
      aligned: true,
    };
  }

  let rangeSum = 0;
  for (let i = 0; i < windowCandles.length; i++) {
    const b = windowCandles[i];
    if (b.c > 0) rangeSum += (b.h - b.l) / b.c;
  }
  const avgRangePct = rangeSum / windowCandles.length;
  const firstClose = windowCandles[0].c;
  const lastClose = windowCandles[windowCandles.length - 1].c;
  const netMovePct = firstClose > 0 ? Math.abs(lastClose - firstClose) / firstClose : 0;

  let regime: RegimeLabel = 'RANGO';
  let confidence = 0.62;
  if (avgRangePct >= 0.025) {
    regime = 'CAOS';
    confidence = Math.min(0.95, 0.6 + avgRangePct * 8);
  } else if (netMovePct >= Math.max(0.008, avgRangePct * 2.2)) {
    regime = 'IMPULSO';
    confidence = Math.min(0.95, 0.58 + netMovePct * 12);
  }

  return {
    primaryTimeframe: timeframe,
    contextTimeframe,
    regime,
    confidence,
    ttlSeconds,
    expiresAt: asOfTs + ttlSeconds * 1000,
    aligned: regime !== 'CAOS',
    conflictReason: regime === 'CAOS' ? 'Expansión de rango volatil > 2.5%' : undefined,
  };
}

/**
 * Consulta exclusivamente de lectura a https://api.hyperliquid.xyz/info (`candleSnapshot`).
 * Sin llaves privadas, sin firmas EIP-712, sin llamadas a `/exchange`.
 */
export async function fetchReadOnlyHyperliquidCandles(params: {
  symbol: string;
  timeframe: '1m' | '5m' | '15m' | '1h' | '4h';
  startTime: number;
  endTime: number;
  endpoint?: string;
}): Promise<RawHistoricalCandle[]> {
  const endpoint = params.endpoint ?? HYPERLIQUID_INFO_ENDPOINT;
  if (!endpoint.startsWith('https://') || endpoint.includes('/exchange')) {
    throw new Error('Solo se permiten endpoints HTTPS de lectura (/info).');
  }

  const res = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'candleSnapshot',
      req: {
        coin: params.symbol,
        interval: params.timeframe,
        startTime: params.startTime,
        endTime: params.endTime,
      },
    }),
  });

  if (!res.ok) {
    throw new Error(`HTTP ${res.status} al leer histórico OHLCV de ${params.symbol}`);
  }

  const data = (await res.json()) as unknown;
  if (!Array.isArray(data)) {
    throw new Error('Respuesta candleSnapshot inválida (se esperaba array).');
  }
  return data as RawHistoricalCandle[];
}

/**
 * Módulo 01-history — Ingesta histórica OHLCV / contexto de solo lectura.
 * Construye DataProvenance + MarketStateSnapshot (schemaVersion: 1) con corte estricto asOfTimestamp
 * y persiste vía BrainMemoryDB.ingestHistorySnapshot(), enviando rechazos a cuarentena.
 */
export async function ingestHistoricalOhlcv(
  db: BrainMemoryDB,
  options: HistoryIngestionOptions,
): Promise<HistoryIngestionSummary> {
  const receivedAt = options.receivedAt ?? Date.now();
  const endpoint = options.endpoint ?? HYPERLIQUID_INFO_ENDPOINT;
  const contextTimeframe = options.contextTimeframe ?? '1h';
  const ttlSeconds = options.ttlSeconds ?? 300;
  const summary: HistoryIngestionSummary = {
    ingested: 0,
    quarantined: 0,
    errors: [],
  };

  let rawCandles: RawHistoricalCandle[];
  if (options.candles) {
    rawCandles = options.candles;
  } else {
    const startTime = Math.max(0, options.asOfTimestamp - 14 * 24 * 60 * 60 * 1000);
    rawCandles = await fetchReadOnlyHyperliquidCandles({
      symbol: options.symbol,
      timeframe: options.timeframe,
      startTime,
      endTime: options.asOfTimestamp,
      endpoint,
    });
  }

  const recentValidWindow: Array<{ h: number; l: number; c: number }> = [];

  for (let i = 0; i < rawCandles.length; i++) {
    const raw = rawCandles[i];
    const open = toFiniteNumber(raw.o);
    const high = toFiniteNumber(raw.h);
    const low = toFiniteNumber(raw.l);
    const close = toFiniteNumber(raw.c);
    const volume = toFiniteNumber(raw.v);
    const trades = typeof raw.n === 'number' && Number.isFinite(raw.n) && raw.n >= 0 ? raw.n : 0;
    const exchangeTimestamp = Number.isFinite(raw.T) ? raw.T : raw.t;

    const validationErrors: string[] = [];
    if (!Number.isFinite(exchangeTimestamp) || exchangeTimestamp < 0) {
      validationErrors.push('exchangeTimestamp inválido.');
    }
    if (!Number.isFinite(open) || !Number.isFinite(high) || !Number.isFinite(low) || !Number.isFinite(close)) {
      validationErrors.push('Precios OHLC no finitos.');
    } else {
      if (open <= 0 || high <= 0 || low <= 0 || close <= 0) {
        validationErrors.push('Precios OHLC deben ser > 0.');
      }
      if (high < low) {
        validationErrors.push('high < low en vela OHLCV.');
      }
      if (high < Math.max(open, close) || low > Math.min(open, close)) {
        validationErrors.push('Rango high/low inconsistente con open/close.');
      }
    }
    if (!Number.isFinite(volume) || volume < 0) {
      validationErrors.push('Volumen negativo o no finito.');
    }

    const isLookAhead =
      Number.isFinite(exchangeTimestamp) && exchangeTimestamp > options.asOfTimestamp;
    if (isLookAhead) {
      validationErrors.push(
        `Evento futuro rechazado: exchangeTimestamp=${exchangeTimestamp} > asOfTimestamp=${options.asOfTimestamp}`,
      );
    }

    const eventId = `hl_ohlcv_${options.symbol}_${options.timeframe}_${Number.isFinite(exchangeTimestamp) ? exchangeTimestamp : `bad_${i}`}`;
    const ageMs = Number.isFinite(exchangeTimestamp) ? Math.max(0, receivedAt - exchangeTimestamp) : 0;

    const provenance: MemoryProvenance = {
      eventId,
      source: 'ohlcv',
      venue: 'hyperliquid',
      endpoint,
      exchangeTimestamp: Number.isFinite(exchangeTimestamp) ? exchangeTimestamp : 0,
      receivedAt,
      ageMs,
      readOnly: true,
    };

    const valid = validationErrors.length === 0;
    if (valid) {
      recentValidWindow.push({ h: high, l: low, c: close });
      if (recentValidWindow.length > 20) recentValidWindow.shift();
    }

    const mtfRegime = classifySimpleRegime(
      recentValidWindow,
      Number.isFinite(exchangeTimestamp) ? Math.min(exchangeTimestamp, options.asOfTimestamp) : options.asOfTimestamp,
      options.timeframe,
      contextTimeframe,
      ttlSeconds,
    );

    const sourceTimestamps: Partial<Record<KnowledgeSourceKey, number>> = {
      ohlcv: Number.isFinite(exchangeTimestamp) ? exchangeTimestamp : 0,
    };

    const snapshot: HistoryMarketSnapshotRecord = {
      id: `hist_${options.symbol}_${options.timeframe}_${Number.isFinite(exchangeTimestamp) ? exchangeTimestamp : `bad_${i}`}`,
      schemaVersion: BRAIN_SCHEMA_VERSION,
      symbol: options.symbol,
      timeframe: options.timeframe,
      ts: Number.isFinite(exchangeTimestamp) ? exchangeTimestamp : 0,
      asOfTimestamp: Number.isFinite(exchangeTimestamp) ? exchangeTimestamp : options.asOfTimestamp,
      sourceTimestamps,
      provenance: { ohlcv: provenance },
      mtfRegime,
      ohlcv: valid ? { open, high, low, close, volume, trades } : undefined,
      quality: valid ? 'VERIFIED' : 'QUARANTINED',
      valid,
      validationErrors,
    };

    try {
      const result = await db.ingestHistorySnapshot(snapshot, options.asOfTimestamp);
      if (result.status === 'INGESTED') {
        summary.ingested++;
      } else if (result.status === 'QUARANTINED') {
        summary.quarantined++;
        if (result.reason) summary.errors.push(`${snapshot.id}: ${result.reason}`);
      }
    } catch (err) {
      summary.errors.push(
        `${snapshot.id}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  return summary;
}
