import { HYPERLIQUID_INFO_URL } from './constants.ts';
import { STRATEGY_MAP } from './strategies/registry.ts';
import type {
  ClearinghouseStateSummary,
  ForensicAuditSummary,
  ForensicFillRecord,
  HyperliquidPositionSummary,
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

    const cloid =
      toStringField(raw.cloid) ||
      toStringField(raw.tid) ||
      toStringField(raw.oid) ||
      (raw.tid !== undefined ? String(raw.tid) : '') ||
      (raw.oid !== undefined ? String(raw.oid) : '') ||
      undefined;
    const rawStrat = extractStrategyFromCloidOrField(raw);
    const strategyId =
      rawStrat ??
      (source === 'HYPERLIQUID_REST' || source === 'CSV_IMPORT' || source === 'JSONL_IMPORT'
        ? toStringField(raw.dir) || 'HYPERLIQUID_DIRECT'
        : null);
    const time = toFiniteNumber(raw.time ?? raw.closedAt ?? raw.ts ?? raw.timestamp);
    const entryPrice = toFiniteNumber(raw.entryPrice ?? raw.entryPx ?? raw.px ?? raw.price);
    const exitPrice = toFiniteNumber(raw.exitPrice ?? raw.exitPx ?? raw.px ?? raw.price);
    const size = toFiniteNumber(raw.size ?? raw.sz ?? raw.qty ?? raw.amount);
    const feeRaw = toFiniteNumber(raw.fee);
    const fee = Number.isFinite(feeRaw) ? Math.abs(feeRaw) : 0;
    const closedPnlRaw = toFiniteNumber(raw.closedPnl ?? raw.pnl ?? raw.realizedPnl);
    const closedPnl = Number.isFinite(closedPnlRaw) ? closedPnlRaw : 0;

    // Separación estricta de tiempos
    const detectToExecRaw = toFiniteNumber(raw.detect_to_exec_ms ?? raw.detectToExecMs);
    const holdDurRaw = toFiniteNumber(raw.hold_duration_ms ?? raw.holdDurationMs);
    const detectToExecMs = Number.isFinite(detectToExecRaw) && detectToExecRaw >= 0 ? detectToExecRaw : 0;
    const holdDurationMs = Number.isFinite(holdDurRaw) && holdDurRaw >= 0 ? holdDurRaw : 0;

    // Deduplicación por cloid/tid y huella compuesta (symbol, side, round(pnl*100), ventana 5000ms)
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

// Parseador CSV seguro de trades reales (Hyperliquid export o estándar)
export function parseCsvFills(rawText: string): Array<Record<string, unknown>> {
  const lines = rawText
    .replace(/^\uFEFF/, '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0);
  if (lines.length < 2) return [];

  const splitLine = (line: string): string[] => {
    const out: string[] = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        out.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    out.push(cur.trim());
    return out;
  };

  const headers = splitLine(lines[0]).map((h) => h.trim().toLowerCase());
  const records: Array<Record<string, unknown>> = [];
  for (let i = 1; i < lines.length; i++) {
    const cols = splitLine(lines[i]);
    if (cols.length === 0) continue;
    const obj: Record<string, unknown> = {};
    for (let c = 0; c < headers.length; c++) {
      const key = headers[c];
      const val = cols[c] ?? '';
      if (!key) continue;
      if (key === 'symbol' || key === 'coin' || key === 'pair') obj.symbol = val;
      else if (key === 'side' || key === 'dir' || key === 'direction') {
        if (!obj.side) obj.side = val;
        if (key === 'dir') obj.dir = val;
      } else if (key === 'px' || key === 'price' || key === 'entryprice' || key === 'entrypx') {
        obj.px = val;
        if (key === 'entryprice' || key === 'entrypx') obj.entryPrice = val;
      } else if (key === 'exitprice' || key === 'exitpx') obj.exitPrice = val;
      else if (key === 'sz' || key === 'size' || key === 'qty' || key === 'amount') obj.sz = val;
      else if (key === 'fee' || key === 'fees') obj.fee = val;
      else if (key === 'closedpnl' || key === 'pnl' || key === 'realizedpnl') obj.closedPnl = val;
      else if (key === 'time' || key === 'ts' || key === 'timestamp' || key === 'date') {
        const numeric = Number(val);
        obj.time = Number.isFinite(numeric)
          ? numeric < 1e12
            ? numeric * 1000
            : numeric
          : Date.parse(val);
      } else if (key === 'strategyid' || key === 'strategy') obj.strategyId = val;
      else if (key === 'cloid' || key === 'oid' || key === 'tid') obj[key] = val;
      else if (key === 'ordertype' || key === 'crossed') obj[key] = val;
      else obj[key] = val;
    }
    records.push(obj);
  }
  return records;
}

export function isValidHyperliquidAddress(address: string): boolean {
  return /^0x[a-fA-F0-9]{40}$/.test(address.trim());
}

// Consulta pública de solo lectura userFills en Hyperliquid
export async function fetchHyperliquidUserFills(
  walletAddress: string,
): Promise<ForensicAuditSummary> {
  const cleanWallet = walletAddress.trim();
  if (!isValidHyperliquidAddress(cleanWallet)) {
    throw new Error('Dirección pública inválida (se espera 0x + 40 hexadecimales).');
  }

  const res = await fetch(HYPERLIQUID_INFO_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'userFills',
      user: cleanWallet,
    }),
  });

  if (!res.ok) {
    throw new Error(`Hyperliquid userFills respondió HTTP ${res.status}.`);
  }

  const raw = (await res.json()) as unknown;
  const list = Array.isArray(raw) ? (raw as Array<Record<string, unknown>>) : [];
  return ingestAndPersistForensicFills(list, 'HYPERLIQUID_REST', cleanWallet);
}

// Consulta pública de solo lectura clearinghouseState en Hyperliquid
export async function fetchHyperliquidClearinghouseState(
  walletAddress: string,
): Promise<ClearinghouseStateSummary> {
  const cleanWallet = walletAddress.trim();
  if (!isValidHyperliquidAddress(cleanWallet)) {
    throw new Error('Dirección pública inválida (se espera 0x + 40 hexadecimales).');
  }

  const res = await fetch(HYPERLIQUID_INFO_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'clearinghouseState',
      user: cleanWallet,
    }),
  });

  if (!res.ok) {
    throw new Error(`Hyperliquid clearinghouseState respondió HTTP ${res.status}.`);
  }

  const raw = (await res.json()) as {
    marginSummary?: {
      accountValue?: string | number;
      totalMarginUsed?: string | number;
      totalNtlPos?: string | number;
    };
    crossMarginSummary?: {
      accountValue?: string | number;
      totalMarginUsed?: string | number;
      totalNtlPos?: string | number;
    };
    withdrawable?: string | number;
    assetPositions?: Array<{
      position?: {
        coin?: string;
        szi?: string | number;
        entryPx?: string | number;
        positionValue?: string | number;
        unrealizedPnl?: string | number;
        returnOnEquity?: string | number;
        liquidationPx?: string | number | null;
        leverage?: { value?: string | number };
        marginUsed?: string | number;
      };
    }>;
  };

  const margin = raw.marginSummary ?? raw.crossMarginSummary ?? {};
  const positions: HyperliquidPositionSummary[] = [];

  for (const item of Array.isArray(raw.assetPositions) ? raw.assetPositions : []) {
    const p = item?.position;
    if (!p || !p.coin) continue;
    const szi = toFiniteNumber(p.szi);
    if (!Number.isFinite(szi) || Math.abs(szi) < 1e-12) continue;
    const liqPxRaw = p.liquidationPx !== null && p.liquidationPx !== undefined ? toFiniteNumber(p.liquidationPx) : NaN;
    positions.push({
      coin: String(p.coin),
      size: szi,
      entryPx: Number.isFinite(toFiniteNumber(p.entryPx)) ? toFiniteNumber(p.entryPx) : 0,
      positionValue: Number.isFinite(toFiniteNumber(p.positionValue)) ? toFiniteNumber(p.positionValue) : 0,
      unrealizedPnl: Number.isFinite(toFiniteNumber(p.unrealizedPnl)) ? toFiniteNumber(p.unrealizedPnl) : 0,
      returnOnEquity: Number.isFinite(toFiniteNumber(p.returnOnEquity)) ? toFiniteNumber(p.returnOnEquity) : 0,
      liquidationPx: Number.isFinite(liqPxRaw) && liqPxRaw > 0 ? liqPxRaw : null,
      leverage: Number.isFinite(toFiniteNumber(p.leverage?.value)) ? toFiniteNumber(p.leverage?.value) : 0,
      marginUsed: Number.isFinite(toFiniteNumber(p.marginUsed)) ? toFiniteNumber(p.marginUsed) : 0,
    });
  }

  return {
    address: cleanWallet,
    accountValue: Number.isFinite(toFiniteNumber(margin.accountValue)) ? toFiniteNumber(margin.accountValue) : 0,
    totalMarginUsed: Number.isFinite(toFiniteNumber(margin.totalMarginUsed)) ? toFiniteNumber(margin.totalMarginUsed) : 0,
    totalNtlPos: Number.isFinite(toFiniteNumber(margin.totalNtlPos)) ? toFiniteNumber(margin.totalNtlPos) : 0,
    withdrawable: Number.isFinite(toFiniteNumber(raw.withdrawable)) ? toFiniteNumber(raw.withdrawable) : 0,
    positions,
    fetchedAt: Date.now(),
  };
}

// Consulta pública de solo lectura userFillsByTime en Hyperliquid
export async function fetchReadOnlyHyperliquidFills(
  walletAddress: string,
  lookbackDays = 14,
): Promise<ForensicAuditSummary> {
  const cleanWallet = walletAddress.trim();
  if (!isValidHyperliquidAddress(cleanWallet)) {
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
