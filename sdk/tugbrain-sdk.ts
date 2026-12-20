/**
 * SDK limpio y autónomo para futuros bots ejecutores/fantasmas cuantitativos.
 * Latencia objetivo de evaluación en RAM: < 2 ms.
 *
 * Incluye:
 *  - Candado 3 (Hot-Swap Diferido): descarga rev N+1 en buffer separado, verifica
 *    SHA-256 + HMAC-SHA256 y solo intercambia cuando no hay señal/orden en vuelo.
 *  - Fallback seguro de last-valid-regime con TTL (no frena cierres ni SL).
 *  - Buffer local de telemetría con detect_to_exec_ms, hold_duration_ms, órdenes
 *    cancelled y exportación .jsonl.
 */

export type SdkRegime = 'RANGO' | 'IMPULSO' | 'CAOS';

export interface SdkBrainPackage {
  schemaVersion: string;
  brainId: 'TUG777-CORE';
  revision: number;
  quantConfig: {
    regimeTtlSec: number;
    ttlExpiredAction: 'DEFENSIVE_HALF' | 'BLOCK_NEW_ENTRIES';
    metaProbabilityThreshold: number;
    kellyFraction: number;
    maxRiskPerTradePct: number;
    timeStopBars: number;
  };
  metaWeights: number[];
  metaBias: number;
  featureMask: boolean[];
  sha256: string;
  hmacSignature: string;
  [key: string]: unknown;
}

export interface SdkTelemetryEntry {
  cloid?: string;
  symbol: string;
  side: 'B' | 'A';
  strategyId: string;
  entryPrice: number;
  exitPrice: number;
  size: number;
  fee: number;
  closedPnl: number;
  rMultiple?: number;
  orderType: 'ALO' | 'IOC';
  detect_to_exec_ms: number;
  hold_duration_ms: number;
  cancelled: boolean;
  time: number;
  botId: string;
}

export interface SdkEvaluationResult {
  revision: number;
  regime: SdkRegime;
  ttlState: 'VALID' | 'EXPIRED_DEFENSIVE' | 'EXPIRED_BLOCKED';
  direction: 'LONG' | 'SHORT' | 'HOLD';
  probability: number;
  sizeMult: number;
  latencyMs: number;
}

function stableSortValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stableSortValue);
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const k of Object.keys(obj).sort()) {
      sorted[k] = stableSortValue(obj[k]);
    }
    return sorted;
  }
  return value;
}

function bytesToHex(buf: ArrayBuffer): string {
  const bytes = new Uint8Array(buf);
  let out = '';
  for (let i = 0; i < bytes.length; i++) out += bytes[i].toString(16).padStart(2, '0');
  return out;
}

function constantTimeEq(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

function sigmoid(x: number): number {
  if (x >= 35) return 1;
  if (x <= -35) return 0;
  return 1 / (1 + Math.exp(-x));
}

export interface TugBrainSdkOptions {
  relayUrl?: string;
  bearerToken?: string;
  hmacSecret?: string;
  botId?: string;
  initialBrain: SdkBrainPackage;
}

export class TugBrainSdk {
  private activeBrain: SdkBrainPackage;
  private stagedBrain: SdkBrainPackage | null = null;
  private inFlightOrders = 0;
  private readonly relayUrl: string;
  private readonly bearerToken: string;
  private readonly hmacSecret: string;
  private readonly botId: string;

  private lastRegimeBySymbol = new Map<string, { regime: SdkRegime; expiresAt: number }>();
  private telemetryBuffer: SdkTelemetryEntry[] = [];

  constructor(options: TugBrainSdkOptions) {
    this.activeBrain = options.initialBrain;
    this.relayUrl = (options.relayUrl ?? '').replace(/\/+$/, '');
    this.bearerToken = options.bearerToken ?? '';
    this.hmacSecret = options.hmacSecret ?? '';
    this.botId = options.botId ?? 'tug-executor';
  }

  public getActiveRevision(): number {
    return this.activeBrain.revision;
  }

  public getStagedRevision(): number | null {
    return this.stagedBrain ? this.stagedBrain.revision : null;
  }

  public setInFlightCount(count: number): void {
    this.inFlightOrders = Math.max(0, Math.floor(count));
    this.tryDeferredSwap();
  }

  public markOrderStarted(): void {
    this.inFlightOrders++;
  }

  public markOrderSettled(): void {
    this.inFlightOrders = Math.max(0, this.inFlightOrders - 1);
    this.tryDeferredSwap();
  }

  /**
   * Candado 3 (Hot-Swap Diferido):
   * Intercambia activeBrain <- stagedBrain únicamente cuando no hay señales ni órdenes en vuelo.
   */
  public tryDeferredSwap(): boolean {
    if (!this.stagedBrain || this.inFlightOrders > 0) {
      return false;
    }
    this.activeBrain = this.stagedBrain;
    this.stagedBrain = null;
    return true;
  }

  public async verifyPackage(pkg: SdkBrainPackage): Promise<boolean> {
    const { sha256: _sha, hmacSignature: _sig, ...rest } = pkg;
    const canonical = JSON.stringify(stableSortValue(rest));
    const digestBuf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
    const computedSha = bytesToHex(digestBuf);
    if (!constantTimeEq(computedSha, pkg.sha256)) {
      return false;
    }

    if (this.hmacSecret.length > 0) {
      const key = await crypto.subtle.importKey(
        'raw',
        new TextEncoder().encode(this.hmacSecret),
        { name: 'HMAC', hash: 'SHA-256' },
        false,
        ['sign'],
      );
      const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(computedSha));
      const computedHmac = bytesToHex(sigBuf);
      if (!constantTimeEq(computedHmac, pkg.hmacSignature)) {
        return false;
      }
    }
    return true;
  }

  /**
   * Descarga rev N+1 desde el relay stateless en buffer aparte sin interrumpir posiciones abiertas.
   */
  public async stageLatestFromRelay(): Promise<{ staged: boolean; revision?: number; reason: string }> {
    if (!this.relayUrl || !this.bearerToken) {
      return { staged: false, reason: 'Relay URL o token no configurados.' };
    }

    const res = await fetch(`${this.relayUrl}/api/v1/brain/latest`, {
      method: 'GET',
      headers: {
        Authorization: `Bearer ${this.bearerToken}`,
        Accept: 'application/json',
      },
    });
    if (!res.ok) {
      return { staged: false, reason: `HTTP ${res.status} desde relay.` };
    }
    const json = (await res.json()) as { brain?: SdkBrainPackage };
    const candidate = json.brain;
    if (!candidate || candidate.brainId !== 'TUG777-CORE') {
      return { staged: false, reason: 'Payload inválido de cerebro.' };
    }
    if (candidate.revision <= this.activeBrain.revision) {
      return { staged: false, reason: `Revisión v${candidate.revision} no supera v${this.activeBrain.revision}.` };
    }

    const valid = await this.verifyPackage(candidate);
    if (!valid) {
      return { staged: false, reason: 'Verificación SHA-256 / HMAC fallida.' };
    }

    this.stagedBrain = candidate;
    const swappedNow = this.tryDeferredSwap();
    return {
      staged: true,
      revision: candidate.revision,
      reason: swappedNow
        ? `Hot-swap completado a v${candidate.revision}.`
        : `v${candidate.revision} en espera segura (órdenes en vuelo: ${this.inFlightOrders}).`,
    };
  }

  /**
   * Inferencia ultra-rápida en RAM (< 2 ms) con fallback seguro de last-valid-regime y TTL.
   */
  public evaluate(
    symbol: string,
    features: Float64Array | number[],
    confluenceScore: number,
    liveRegime: SdkRegime | null,
    now = Date.now(),
  ): SdkEvaluationResult {
    const start = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const cfg = this.activeBrain.quantConfig;

    if (liveRegime !== null) {
      this.lastRegimeBySymbol.set(symbol, {
        regime: liveRegime,
        expiresAt: now + cfg.regimeTtlSec * 1000,
      });
    }

    const mem = this.lastRegimeBySymbol.get(symbol) ?? {
      regime: 'RANGO' as SdkRegime,
      expiresAt: now + cfg.regimeTtlSec * 1000,
    };

    const expired = now > mem.expiresAt;
    const ttlState: SdkEvaluationResult['ttlState'] = !expired
      ? 'VALID'
      : cfg.ttlExpiredAction === 'BLOCK_NEW_ENTRIES'
        ? 'EXPIRED_BLOCKED'
        : 'EXPIRED_DEFENSIVE';

    const sign = confluenceScore >= 0 ? 1 : -1;
    let logit = this.activeBrain.metaBias;
    const len = Math.min(features.length, this.activeBrain.metaWeights.length);
    for (let i = 0; i < len; i++) {
      if (this.activeBrain.featureMask[i] !== false) {
        logit += this.activeBrain.metaWeights[i] * features[i] * sign;
      }
    }
    logit += Math.abs(confluenceScore) * 1.45;
    if (mem.regime === 'CAOS') logit -= 0.75;

    const p = sigmoid(logit);
    let direction: SdkEvaluationResult['direction'] = 'HOLD';
    if (
      ttlState !== 'EXPIRED_BLOCKED' &&
      Math.abs(confluenceScore) >= 0.18 &&
      p >= cfg.metaProbabilityThreshold
    ) {
      direction = sign > 0 ? 'LONG' : 'SHORT';
    }

    const kellyRaw = Math.max(0, (p * 1.8 - (1 - p)) / 1.8);
    const ttlMult = ttlState === 'EXPIRED_DEFENSIVE' ? 0.5 : ttlState === 'EXPIRED_BLOCKED' ? 0 : 1;
    const sizeMult =
      direction === 'HOLD'
        ? 0
        : Math.min(cfg.maxRiskPerTradePct, kellyRaw * cfg.kellyFraction * 2.5 * ttlMult);

    return {
      revision: this.activeBrain.revision,
      regime: mem.regime,
      ttlState,
      direction,
      probability: p,
      sizeMult,
      latencyMs: Math.max(0, (typeof performance !== 'undefined' ? performance.now() : Date.now()) - start),
    };
  }

  public recordTelemetry(entry: Omit<SdkTelemetryEntry, 'botId'>): void {
    this.telemetryBuffer.push({ ...entry, botId: this.botId });
  }

  public recordCancelledOrder(symbol: string, strategyId: string, detectToExecMs: number, cloid?: string): void {
    this.telemetryBuffer.push({
      cloid,
      symbol,
      side: 'B',
      strategyId,
      entryPrice: 1,
      exitPrice: 1,
      size: 1,
      fee: 0,
      closedPnl: 0,
      orderType: 'ALO',
      detect_to_exec_ms: Math.max(0, detectToExecMs),
      hold_duration_ms: 0,
      cancelled: true,
      time: Date.now(),
      botId: this.botId,
    });
  }

  public exportJsonl(): string {
    return this.telemetryBuffer.map((row) => JSON.stringify(row)).join('\n');
  }

  public async flushTelemetryToRelay(): Promise<{ flushed: number; ok: boolean; reason: string }> {
    if (this.telemetryBuffer.length === 0) {
      return { flushed: 0, ok: true, reason: 'Buffer vacío.' };
    }
    if (!this.relayUrl || !this.bearerToken || !this.hmacSecret) {
      return { flushed: 0, ok: false, reason: 'Relay URL, token o secreto HMAC faltantes.' };
    }

    const batch = this.telemetryBuffer.slice();
    const rawBody = JSON.stringify({ fills: batch });
    const key = await crypto.subtle.importKey(
      'raw',
      new TextEncoder().encode(this.hmacSecret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['sign'],
    );
    const sigBuf = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(rawBody));
    const sigHex = bytesToHex(sigBuf);

    const res = await fetch(`${this.relayUrl}/api/v1/telemetry/fills`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${this.bearerToken}`,
        'X-TUG-Signature': sigHex,
      },
      body: rawBody,
    });

    if (!res.ok) {
      return { flushed: 0, ok: false, reason: `HTTP ${res.status} al enviar telemetría.` };
    }

    this.telemetryBuffer.splice(0, batch.length);
    return { flushed: batch.length, ok: true, reason: 'Telemetría enviada y buffer vaciado.' };
  }
}
