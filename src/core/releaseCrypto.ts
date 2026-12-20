import type { TugBrainPackage } from './types.ts';

function bufToHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  let hex = '';
  for (let i = 0; i < bytes.length; i++) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

function stableSortValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stableSortValue);
  }
  if (value && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    const keys = Object.keys(obj).sort();
    for (const key of keys) {
      sorted[key] = stableSortValue(obj[key]);
    }
    return sorted;
  }
  return value;
}

export function canonicalBrainPayload(pkg: TugBrainPackage): string {
  const { sha256: _sha, hmacSignature: _sig, ...rest } = pkg;
  return JSON.stringify(stableSortValue(rest));
}

export async function computeCanonicalSha256(pkg: TugBrainPackage): Promise<string> {
  const enc = new TextEncoder().encode(canonicalBrainPayload(pkg));
  const digest = await crypto.subtle.digest('SHA-256', enc);
  return bufToHex(digest);
}

export async function computeHmacSha256(payload: string, secret: string): Promise<string> {
  const encoder = new TextEncoder();
  const key = await crypto.subtle.importKey(
    'raw',
    encoder.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(payload));
  return bufToHex(sig);
}

function timingSafeHexEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

export async function sealBrainPackage(
  pkg: TugBrainPackage,
  hmacSecret?: string,
): Promise<TugBrainPackage> {
  const sha256 = await computeCanonicalSha256(pkg);
  const hmacSignature =
    hmacSecret && hmacSecret.trim().length > 0
      ? await computeHmacSha256(sha256, hmacSecret.trim())
      : `sha256-only:${sha256.slice(0, 16)}`;

  return {
    ...pkg,
    sha256,
    hmacSignature,
  };
}

export async function verifyBrainPackage(
  pkg: TugBrainPackage,
  hmacSecret?: string,
): Promise<{ valid: boolean; shaMatches: boolean; hmacMatches: boolean; reason: string }> {
  const expectedSha = await computeCanonicalSha256(pkg);
  const shaMatches = timingSafeHexEqual(expectedSha, pkg.sha256);
  if (!shaMatches) {
    return {
      valid: false,
      shaMatches: false,
      hmacMatches: false,
      reason: 'Integridad SHA-256 inválida: el paquete fue alterado.',
    };
  }

  if (hmacSecret && hmacSecret.trim().length > 0) {
    const expectedHmac = await computeHmacSha256(expectedSha, hmacSecret.trim());
    const hmacMatches = timingSafeHexEqual(expectedHmac, pkg.hmacSignature);
    if (!hmacMatches) {
      return {
        valid: false,
        shaMatches: true,
        hmacMatches: false,
        reason: 'Firma HMAC-SHA256 inválida.',
      };
    }
    return { valid: true, shaMatches: true, hmacMatches: true, reason: 'SHA-256 y HMAC verificados.' };
  }

  return { valid: true, shaMatches: true, hmacMatches: true, reason: 'SHA-256 verificado (sin clave HMAC).' };
}
