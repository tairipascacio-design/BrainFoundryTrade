import { HYPERLIQUID_INFO_URL } from './constants.ts';
import { STRATEGY_MAP } from './strategies/registry.ts';
import type {
  ForensicAuditSummary,
  ForensicFillRecord,
  OrderType,
  QuarantineRecord,
} from './types.ts';
import {
  getFleetFills,
  upsertFleetFills,
  upsertQuarantineRecords,
} from '../storage/foundryDb.ts';

function toFiniteNumber(val: unknown): number {
  if (typeof val === 'number') return Number.isFinite(val) ? val : NaN;
  if (typeof val === 'string' && val.trim().length > 0) {
    const n = Number(val);
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
}

function toStringField(val: unknown): string {
  return typeof val === 'string' ? val.trim() : '';
}

function extractStrategyFromCloidOrField(raw: Record<string, unknown>): string | null {
  const direct = toStringField(raw.strategyId) || toStringField(raw.strategy);
  if (direct.length > 0) return direct;

  const cloid = toStringField(raw.cloid);
  if (cloid.length > 0) {
    // Convención soportada: "tug777:<strategyId>:<nonce>" o "<strategyId>_<nonce>"
    const parts = cloid.split(/[:|_-]/).filter(Boolean);
    for (const part of parts) {
      if (STRATEGY_MAP.has(part)) return part;
    }
  }
  return null;
}

export interface SanitizeResult {
  accepted: ForensicFillRecord[];
  quarantined: QuarantineRecord[];
  deduplicatedCount: number;
  cancelledCount: number;
  summary: ForensicAuditSummary;
}

function buildCompositeKey(symbol: string, side: 'B' | 'A', pnl: number, timeMs: number): string {
  const bucket = Math.floor(timeMs / 5000);
  return `${symbol}|${side}|${Math.round(pnl * 100)}|${bucket}`;
}

export function sanitizeRawFills(
  rawItems: Array<Record<string, unknown>>,
  source: ForensicFillRecord['source'],
  fallbackWallet = 'read-only',
  defaultRiskUsdc = 10,
): SanitizeResult {
  const accepted: ForensicFillRecord[] = [];
  const quarantined: QuarantineRecord[] = [];
  const seenCloids = new Set<string>();
  const seenComposite = new Set<string>();

  let deduplicatedCount = 0;
  let cancelledCount = 0;
  const now = Date.now();

  const perStrat = new Map<
    string,
    {
      trades: number;
      cancelled: number;
      grossWin: number;
      grossLoss: number;
      sumR: number;
      netPnlUsdc: number;
    }
  >();

  for (let i = 0; i < rawItems.length; i++) {
    const raw = rawItems[i];
    if (!raw || typeof raw !== 'object') {
      quarantined.push({
        id: `q-null-${now}-${i}`,
        source,
        reason: 'Registro nulo o no es objeto JSON',
        payload: raw,
        ts: now,
      });
      continue;
    }

    const symbol = (toStringField(raw.symbol) || toStringField(raw.coin)).toUpperCase();
    const rawSide = toStringField(raw.side).toUpperCase();
    const side: 'B' | 'A' = rawSide === 'B' || rawSide === 'BUY' || rawSide === 'LONG' ? 'B' : 'A';
    const status = toStringField(raw.status).toLowerCase();
    const cancelled =
      raw.cancelled === true || status === 'cancelled' || status === 'canceled';

    const cloid = toStringField(raw.cloid) || toStringField(raw.oid) || undefined;
    const strategyId = extractStrategyFromCloidOrField(raw);
    const time = toFiniteNumber(raw.time ?? raw.closedAt ?? raw.ts);
    const entryPrice = toFiniteNumber(raw.entryPrice ?? raw.entryPx ?? raw.px);
    const exitPrice = toFiniteNumber(raw.exitPrice ?? raw.exitPx ?? raw.px);
    const size = toFiniteNumber(raw.size ?? raw.sz);
    const feeRaw = toFiniteNumber(raw.fee);
    const fee = Number.isFinite(feeRaw) ? Math.abs(feeRaw) : 0;
    const closedPnlRaw = toFiniteNumber(raw.closedPnl ?? raw.pnl ?? raw.realizedPnl);
    const closedPnl = Number.isFinite(closedPnlRaw) ? closedPnlRaw : 0;

    // Separación estricta de tiempos
    const detectToExecRaw = toFiniteNumber(raw.detect_to_exec_ms ?? raw.detectToExecMs);
    const holdDurRaw = toFiniteNumber(raw.hold_duration_ms ?? raw.holdDurationMs);
    const detectToExecMs = Number.isFinite(detectToExecRaw) && detectToExecRaw >= 0 ? detectToExecRaw : 0;
    const holdDurationMs = Number.isFinite(holdDurRaw) && holdDurRaw >= 0 ? holdDurRaw : 0;

    // Deduplicación por cloid y huella compuesta (symbol, side, round(pnl*100), ventana 5000ms)
    if (cloid && seenCloids.has(cloid)) {
      deduplicatedCount++;
      continue;
    }
    if (symbol && Number.isFinite(time) && !cancelled) {
      const compKey = buildCompositeKey(symbol, side, closedPnl, time);
      if (seenComposite.has(compKey)) {
        deduplicatedCount++;
        continue;
      }
      seenComposite.add(compKey);
    }
    if (cloid) seenCloids.add(cloid);

    // Validación forense: cuarentena obligatoria
    if (!symbol) {
      quarantined.push({
        id: `q-sym-${now}-${i}`,
        source,
        reason: 'Símbolo vacío o inválido',
        payload: raw,
        ts: now,
      });
      continue;
    }
    if (!strategyId) {
      quarantined.push({
        id: `q-strat-${now}-${i}`,
        source,
        reason: 'Sin identificador válido de estrategia',
        payload: raw,
        ts: now,
      });
      continue;
    }
    if (!Number.isFinite(entryPrice) || entryPrice <= 0) {
      quarantined.push({
        id: `q-px-${now}-${i}`,
        source,
        reason: 'entryPrice <= 0 o NaN',
        payload: raw,
        ts: now,
      });
      continue;
    }
    if (!Number.isFinite(size) || size <= 0) {
      quarantined.push({
        id: `q-sz-${now}-${i}`,
        source,
        reason: 'size <= 0 o NaN',
        payload: raw,
        ts: now,
      });
      continue;
    }
    if (!Number.isFinite(time) || time <= 0) {
      quarantined.push({
        id: `q-ts-${now}-${i}`,
        source,
        reason: 'Timestamp inválido o NaN',
        payload: raw,
        ts: now,
      });
      continue;
    }

    // Conteo independiente de canceladas para fillRate y selección adversa sin contaminar PnL
    if (cancelled) {
      cancelledCount++;
      const bucket = perStrat.get(strategyId) ?? {
        trades: 0,
        cancelled: 0,
        grossWin: 0,
        grossLoss: 0,
        sumR: 0,
        netPnlUsdc: 0,
      };
      bucket.cancelled++;
      perStrat.set(strategyId, bucket);
      continue;
    }

    const notional = Math.max(entryPrice * size, 1e-6);
    const netPnlUsdc = closedPnl - fee;
    const pnlBps = (netPnlUsdc / notional) * 10000;
    const rMultipleRaw = toFiniteNumber(raw.rMultiple ?? raw.r);
    const riskBasisRaw = toFiniteNumber(raw.riskUsdc);
    const riskBasis =
      Number.isFinite(riskBasisRaw) && riskBasisRaw > 0 ? riskBasisRaw : Math.max(defaultRiskUsdc, notional * 0.005);
    const rMultiple = Number.isFinite(rMultipleRaw) ? rMultipleRaw : netPnlUsdc / riskBasis;

    const rawOrderType = toStringField(raw.orderType).toUpperCase();
    const orderType: OrderType = rawOrderType === 'IOC' || raw.crossed === true ? 'IOC' : 'ALO';
    const adverseFill = raw.adverseFill === true || (orderType === 'ALO' && pnlBps < -15);

    const record: ForensicFillRecord = {
      id: cloid ? `${source}:${cloid}` : `${source}:${symbol}:${Math.round(time)}:${i}`,
      cloid,
      botId: toStringField(raw.botId) || 'fleet-executor',
      walletAddress: toStringField(raw.walletAddress) || fallbackWallet,
      symbol,
      side,
      px: Number.isFinite(exitPrice) && exitPrice > 0 ? exitPrice : entryPrice,
      entryPrice,
      exitPrice: Number.isFinite(exitPrice) && exitPrice > 0 ? exitPrice : entryPrice,
      sz: size,
      fee,
      closedPnl,
      netPnlUsdc,
      pnlBps,
      rMultiple,
      strategyId,
      orderType,
      adverseFill,
      detectToExecMs,
      holdDurationMs,
      cancelled: false,
      source,
      time,
      importedAt: now,
    };

    accepted.push(record);

    const bucket = perStrat.get(strategyId) ?? {
      trades: 0,
      cancelled: 0,
      grossWin: 0,
      grossLoss: 0,
      sumR: 0,
      netPnlUsdc: 0,
    };
    bucket.trades++;
    bucket.sumR += rMultiple;
    bucket.netPnlUsdc += netPnlUsdc;
    if (netPnlUsdc > 0) bucket.grossWin += netPnlUsdc;
    else bucket.grossLoss += Math.abs(netPnlUsdc);
    perStrat.set(strategyId, bucket);
  }

  // Resumen global
  let grossWin = 0;
  let grossLoss = 0;
  let sumR = 0;
  let sumPnlBps = 0;
  let netPnlUsdc = 0;
  let sumDetect = 0;
  let sumHold = 0;

  for (const rec of accepted) {
    sumR += rec.rMultiple ?? 0;
    sumPnlBps += rec.pnlBps;
    netPnlUsdc += rec.netPnlUsdc;
    sumDetect += rec.detectToExecMs;
    sumHold += rec.holdDurationMs;
    if (rec.netPnlUsdc > 0) grossWin += rec.netPnlUsdc;
    else grossLoss += Math.abs(rec.netPnlUsdc);
  }

  const totalAttempts = accepted.length + cancelledCount;
  const byStrategy: ForensicAuditSummary['byStrategy'] = {};
  perStrat.forEach((b, stratId) => {
    const attempts = b.trades + b.cancelled;
    byStrategy[stratId] = {
      trades: b.trades,
      cancelled: b.cancelled,
      fillRate: attempts > 0 ? b.trades / attempts : 1,
      expectancyR: b.trades > 0 ? b.sumR / b.trades : 0,
      profitFactor: b.grossLoss > 1e-8 ? b.grossWin / b.grossLoss : b.grossWin > 0 ? 3.0 : 1.0,
      netPnlUsdc: b.netPnlUsdc,
    };
  });

  const summary: ForensicAuditSummary = {
    totalRaw: rawItems.length,
    accepted: accepted.length,
    deduplicated: deduplicatedCount,
    quarantined: quarantined.length,
    cancelledCount,
    fillRate: totalAttempts > 0 ? accepted.length / totalAttempts : 1,
    avgDetectToExecMs: accepted.length > 0 ? sumDetect / accepted.length : 0,
    avgHoldDurationMs: accepted.length > 0 ? sumHold / accepted.length : 0,
    netPnlUsdc,
    avgPnlBps: accepted.length > 0 ? sumPnlBps / accepted.length : 0,
    expectancyR: accepted.length > 0 ? sumR / accepted.length : 0,
    profitFactor: grossLoss > 1e-8 ? grossWin / grossLoss : grossWin > 0 ? 3.0 : 1.0,
    byStrategy,
    auditedAt: now,
  };

  return { accepted, quarantined, deduplicatedCount, cancelledCount, summary };
}

export async function ingestAndPersistForensicFills(
  rawItems: Array<Record<string, unknown>>,
  source: ForensicFillRecord['source'],
  fallbackWallet = 'read-only',
): Promise<ForensicAuditSummary> {
  const result = sanitizeRawFills(rawItems, source, fallbackWallet);
  await Promise.all([
    upsertFleetFills(result.accepted),
    upsertQuarantineRecords(result.quarantined),
  ]);
  return result.summary;
}

// Importador de archivos .jsonl o .json exportados por sdk/tugbrain-sdk.ts
export function parseJsonlOrJsonFills(rawText: string): Array<Record<string, unknown>> {
  const trimmed = rawText.trim();
  if (!trimmed) return [];

  if (trimmed.startsWith('[')) {
    try {
      const arr = JSON.parse(trimmed) as unknown;
      if (Array.isArray(arr)) {
        return arr.filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'));
      }
    } catch {
      return [];
    }
  }

  const out: Array<Record<string, unknown>> = [];
  const lines = trimmed.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    if (!line) continue;
    try {
      const obj = JSON.parse(line) as unknown;
      if (obj && typeof obj === 'object' && !Array.isArray(obj)) {
        out.push(obj as Record<string, unknown>);
      }
    } catch {
      out.push({ _invalidJsonLine: line });
    }
  }
  return out;
}

// Consulta pública de solo lectura userFillsByTime en Hyperliquid
export async function fetchReadOnlyHyperliquidFills(
  walletAddress: string,
  lookbackDays = 7,
): Promise<ForensicAuditSummary> {
  const cleanWallet = walletAddress.trim();
  if (!/^0x[a-fA-F0-9]{40}$/.test(cleanWallet)) {
    throw new Error('Dirección pública inválida (se espera 0x + 40 hexadecimales).');
  }

  const startTime = Date.now() - lookbackDays * 86_400_000;
  const res = await fetch(HYPERLIQUID_INFO_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'userFillsByTime',
      user: cleanWallet,
      startTime,
      aggregateByTime: true,
    }),
  });

  if (!res.ok) {
    throw new Error(`Hyperliquid userFillsByTime respondió HTTP ${res.status}.`);
  }

  const raw = (await res.json()) as unknown;
  const list = Array.isArray(raw) ? (raw as Array<Record<string, unknown>>) : [];
  return ingestAndPersistForensicFills(list, 'HYPERLIQUID_REST', cleanWallet);
}

// Re-audita fills ya guardados en IndexedDB sin necesidad de red
export async function auditStoredFleetFills(): Promise<ForensicAuditSummary> {
  const stored = await getFleetFills(2500);
  const raw: Array<Record<string, unknown>> = stored.map((f) => ({
    ...f,
    strategyId: f.strategyId ?? '',
    entryPrice: (f as Partial<ForensicFillRecord>).entryPrice ?? f.px,
    exitPrice: (f as Partial<ForensicFillRecord>).exitPrice ?? f.px,
    size: f.sz,
    closedPnl: f.closedPnl,
    detectToExecMs: (f as Partial<ForensicFillRecord>).detectToExecMs ?? 0,
    holdDurationMs: (f as Partial<ForensicFillRecord>).holdDurationMs ?? 0,
    cancelled: (f as Partial<ForensicFillRecord>).cancelled ?? false,
  }));
  return sanitizeRawFills(raw, 'API_DRAIN').summary;
}

// Vaciado opcional del puente /api/v1/telemetry/drain con token Bearer en memoria
export async function drainRelayTelemetry(
  relayBaseUrl: string,
  bearerToken: string,
): Promise<ForensicAuditSummary> {
  const cleanUrl = relayBaseUrl.replace(/\/+$/, '');
  const res = await fetch(`${cleanUrl}/api/v1/telemetry/drain`, {
    method: 'GET',
    headers: {
      Authorization: `Bearer ${bearerToken}`,
      Accept: 'application/json',
    },
  });
  if (!res.ok) {
    throw new Error(`Relay /api/v1/telemetry/drain respondió HTTP ${res.status}.`);
  }
  const json = (await res.json()) as { fills?: Array<Record<string, unknown>> };
  const fills = Array.isArray(json.fills) ? json.fills : [];
  return ingestAndPersistForensicFills(fills, 'API_DRAIN');
}
