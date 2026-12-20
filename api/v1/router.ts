import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';

/**
 * Puente Relay stateless limpio y nuevo para TUG777 Brain Foundry (/api/v1/*).
 *
 * Seguridad:
 *  - Autenticado estrictamente vía `Authorization: Bearer <TUG_BRAIN_TOKEN>`.
 *  - Validación de integridad opcional/obligatoria vía cabecera `X-TUG-Signature` (HMAC-SHA256)
 *    usando `process.env.TUG_HMAC_SECRET`.
 *  - Sin secretos codificados; falla cerrado (503 / 401) si no están configurados.
 *  - Sin CORS comodín en endpoints autenticados.
 *  - Respuestas siempre en JSON estricto.
 */

export interface RelayBrainArtifact {
  schemaVersion: string;
  brainId: 'TUG777-CORE';
  revision: number;
  sha256: string;
  hmacSignature: string;
  payload: Record<string, unknown>;
  updatedAt: number;
}

export interface RelayFillPayload {
  cloid?: string;
  symbol: string;
  side: 'B' | 'A';
  entryPrice: number;
  exitPrice: number;
  size: number;
  fee?: number;
  closedPnl?: number;
  rMultiple?: number;
  strategyId: string;
  orderType?: 'ALO' | 'IOC';
  detect_to_exec_ms?: number;
  hold_duration_ms?: number;
  cancelled?: boolean;
  time: number;
  botId?: string;
}

interface RelayMemoryStore {
  latestBrain: RelayBrainArtifact | null;
  telemetryInbox: RelayFillPayload[];
}

const MAX_INBOX_SIZE = 5000;
const MAX_BODY_BYTES = 1_048_576; // 1 MB

const relayStore: RelayMemoryStore = {
  latestBrain: null,
  telemetryInbox: [],
};

function sendJson(res: ServerResponse, statusCode: number, body: Record<string, unknown>): void {
  const payload = JSON.stringify(body);
  res.statusCode = statusCode;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.end(payload);
}

function safeEqualUtf8(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function verifyBearer(req: IncomingMessage): { ok: true } | { ok: false; status: number; error: string } {
  const expectedToken = process.env.TUG_BRAIN_TOKEN?.trim() ?? '';
  if (!expectedToken) {
    return { ok: false, status: 503, error: 'TUG_BRAIN_TOKEN no configurado en el servidor.' };
  }
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return { ok: false, status: 401, error: 'Falta cabecera Authorization Bearer.' };
  }
  const provided = authHeader.slice('Bearer '.length).trim();
  if (!safeEqualUtf8(provided, expectedToken)) {
    return { ok: false, status: 401, error: 'Token Bearer inválido.' };
  }
  return { ok: true };
}

function verifyHmacSignature(
  rawBody: string,
  req: IncomingMessage,
  required: boolean,
): { ok: true } | { ok: false; status: number; error: string } {
  const secret = process.env.TUG_HMAC_SECRET?.trim() ?? '';
  const headerSig = req.headers['x-tug-signature'];
  const providedSig = Array.isArray(headerSig) ? headerSig[0] : headerSig;

  if (!secret) {
    if (required) {
      return { ok: false, status: 503, error: 'TUG_HMAC_SECRET no configurado en el servidor.' };
    }
    return { ok: true };
  }

  if (!providedSig || typeof providedSig !== 'string') {
    return { ok: false, status: 401, error: 'Falta cabecera X-TUG-Signature.' };
  }

  const expected = createHmac('sha256', secret).update(rawBody, 'utf8').digest('hex');
  if (!safeEqualUtf8(providedSig.trim().toLowerCase(), expected.toLowerCase())) {
    return { ok: false, status: 401, error: 'Firma X-TUG-Signature inválida.' };
  }
  return { ok: true };
}

function readRawBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let totalBytes = 0;
    req.on('data', (chunk: Buffer) => {
      totalBytes += chunk.length;
      if (totalBytes > MAX_BODY_BYTES) {
        req.destroy();
        reject(new Error('Payload excede límite de 1 MB.'));
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function validateFillPayload(item: unknown): item is RelayFillPayload {
  if (!item || typeof item !== 'object') return false;
  const f = item as Record<string, unknown>;
  return (
    typeof f.symbol === 'string' &&
    f.symbol.trim().length > 0 &&
    (f.side === 'B' || f.side === 'A') &&
    typeof f.strategyId === 'string' &&
    f.strategyId.trim().length > 0 &&
    typeof f.entryPrice === 'number' &&
    Number.isFinite(f.entryPrice) &&
    typeof f.size === 'number' &&
    Number.isFinite(f.size) &&
    typeof f.time === 'number' &&
    Number.isFinite(f.time)
  );
}

/**
 * Permite publicar un artefacto validado hacia el relay stateless en memoria.
 */
export function setRelayLatestBrain(artifact: RelayBrainArtifact): void {
  relayStore.latestBrain = artifact;
}

/**
 * Manejador HTTP puro compatible con Node `http.Server`, Express y Serverless Run.
 */
export async function handleTugRelayRequest(
  req: IncomingMessage,
  res: ServerResponse,
): Promise<boolean> {
  const rawUrl = req.url ?? '/';
  const pathname = rawUrl.split('?')[0];
  const method = (req.method ?? 'GET').toUpperCase();

  if (!pathname.startsWith('/api/v1/')) {
    return false;
  }

  const auth = verifyBearer(req);
  if (!auth.ok) {
    sendJson(res, auth.status, { ok: false, error: auth.error });
    return true;
  }

  // GET /api/v1/brain/latest
  if (method === 'GET' && pathname === '/api/v1/brain/latest') {
    if (!relayStore.latestBrain) {
      sendJson(res, 404, {
        ok: false,
        error: 'Aún no hay ningún artefacto tug777-core.tugbrain.json publicado.',
      });
      return true;
    }
    const { latestBrain } = relayStore;
    const responseSigSecret = process.env.TUG_HMAC_SECRET?.trim() ?? '';
    if (responseSigSecret) {
      const digest = createHmac('sha256', responseSigSecret)
        .update(latestBrain.sha256, 'utf8')
        .digest('hex');
      res.setHeader('X-TUG-Signature', digest);
    }
    sendJson(res, 200, {
      ok: true,
      fileName: 'tug777-core.tugbrain.json',
      brainId: latestBrain.brainId,
      revision: latestBrain.revision,
      sha256: latestBrain.sha256,
      hmacSignature: latestBrain.hmacSignature,
      updatedAt: latestBrain.updatedAt,
      brain: latestBrain.payload,
    });
    return true;
  }

  // POST /api/v1/telemetry/fills
  if (method === 'POST' && pathname === '/api/v1/telemetry/fills') {
    let rawBody: string;
    try {
      rawBody = await readRawBody(req);
    } catch (err) {
      sendJson(res, 413, {
        ok: false,
        error: err instanceof Error ? err.message : 'Cuerpo inválido.',
      });
      return true;
    }

    const sig = verifyHmacSignature(rawBody, req, true);
    if (!sig.ok) {
      sendJson(res, sig.status, { ok: false, error: sig.error });
      return true;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(rawBody);
    } catch {
      sendJson(res, 400, { ok: false, error: 'JSON malformado.' });
      return true;
    }

    const bodyObj = parsed as { fills?: unknown };
    const candidates = Array.isArray(bodyObj?.fills)
      ? bodyObj.fills
      : Array.isArray(parsed)
        ? parsed
        : [];

    let accepted = 0;
    let rejected = 0;
    for (const item of candidates) {
      if (!validateFillPayload(item)) {
        rejected++;
        continue;
      }
      if (relayStore.telemetryInbox.length >= MAX_INBOX_SIZE) {
        relayStore.telemetryInbox.shift();
      }
      relayStore.telemetryInbox.push(item);
      accepted++;
    }

    sendJson(res, 200, {
      ok: true,
      accepted,
      rejected,
      inboxSize: relayStore.telemetryInbox.length,
    });
    return true;
  }

  // GET /api/v1/telemetry/drain
  if (method === 'GET' && pathname === '/api/v1/telemetry/drain') {
    const drained = relayStore.telemetryInbox.splice(0, relayStore.telemetryInbox.length);
    sendJson(res, 200, {
      ok: true,
      count: drained.length,
      drainedAt: Date.now(),
      fills: drained,
    });
    return true;
  }

  sendJson(res, 404, { ok: false, error: `Ruta desconocida: ${method} ${pathname}` });
  return true;
}
