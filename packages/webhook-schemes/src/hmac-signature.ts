// runtime-integrity: external-protocol-crypto=webhook-hmac-v1
// The shared-secret signature primitive, with no framework import, so a
// provider adapter can verify a delivery without loading the application API.
import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

/** Lowercase header names, as Fetch and Node deliver them. */
type WebhookHeaders = Readonly<Record<string, string>>;

/** One ordered segment of a multi-header canonical HMAC input string. */
export type HmacSignatureCanonicalPart =
  | { readonly kind: 'literal'; readonly value: string }
  | { readonly kind: 'header'; readonly name: string }
  | { readonly kind: 'timestamp' }
  | { readonly kind: 'body' }
  | { readonly kind: 'bodySha256Hex' };

/** How a provider signs a delivery with a shared secret. */
export type HmacSignaturePolicy = {
  /** Lowercase header that carries the signature. */
  readonly header: string;
  readonly algorithm: 'sha1' | 'sha256' | 'sha512';
  readonly encoding: 'hex' | 'base64';
  /** Text before each signature, for example `sha256=` or `v0=`. */
  readonly prefix?: string;
  /**
   * For a comma-separated `key=value` header such as `t=…,v1=…`: the key
   * that carries signatures (it may repeat during secret rotation).
   */
  readonly key?: string;
  /** A signed timestamp, checked against a tolerance window. */
  readonly timestamp?: {
    /** A header that carries Unix seconds. */
    readonly header?: string;
    /** Or the key of the signature header that carries Unix seconds. */
    readonly key?: string;
    readonly toleranceSeconds: number;
    /**
     * The text signed before the body, with `{timestamp}` replaced: for example `{timestamp}.` or `v0:{timestamp}:`.
     * Optional when `canonicalParts` is supplied.
     */
    readonly signedPrefix?: string;
  };
  /**
   * Explicit ordered segments for multi-header canonical HMAC inputs (for example
   * `[{ kind: 'header', name: 'x-delivery-id' }, { kind: 'literal', value: '.' }, { kind: 'timestamp' }, { kind: 'literal', value: '.' }, { kind: 'body' }]`).
   */
  readonly canonicalParts?: readonly HmacSignatureCanonicalPart[];
};

export type HmacSignatureFailure = 'malformed' | 'stale' | 'mismatch';

export const webhookHeaderName = /^[a-z0-9][a-z0-9-]{0,63}$/u;
const headerName = webhookHeaderName;
const digestBytes = { sha1: 20, sha256: 32, sha512: 64 } as const;

function validCanonicalParts(
  parts: readonly HmacSignatureCanonicalPart[] | undefined,
  hasTimestamp: boolean,
): boolean {
  if (parts === undefined) return true;
  if (!Array.isArray(parts) || parts.length === 0 || parts.length > 16) return false;
  return parts.every((part) => {
    if (!part || typeof part !== 'object') return false;
    switch (part.kind) {
      case 'literal':
        return typeof part.value === 'string' && part.value.length > 0 && part.value.length <= 64 && !/[\0\r\n]/u.test(part.value);
      case 'header':
        return typeof part.name === 'string' && headerName.test(part.name);
      case 'timestamp':
        return hasTimestamp;
      case 'body':
      case 'bodySha256Hex':
        return true;
      default:
        return false;
    }
  });
}

export function assertHmacSignaturePolicy(policy: HmacSignaturePolicy): HmacSignaturePolicy {
  const timestamp = policy?.timestamp;
  const hasCanonicalParts = policy?.canonicalParts !== undefined;
  const timestampPrefixValid = timestamp === undefined
    || (hasCanonicalParts && timestamp.signedPrefix === undefined)
    || (typeof timestamp.signedPrefix === 'string' && timestamp.signedPrefix.length <= 32
      && timestamp.signedPrefix.split('{timestamp}').length === 2);
  if (!policy || !headerName.test(policy.header) || !(policy.algorithm in digestBytes)
    || (policy.encoding !== 'hex' && policy.encoding !== 'base64')
    || (policy.prefix !== undefined && !/^[\x21-\x7e]{1,16}$/u.test(policy.prefix))
    || (policy.key !== undefined && !/^[A-Za-z0-9_-]{1,16}$/u.test(policy.key))
    || !validCanonicalParts(policy.canonicalParts, timestamp !== undefined)
    || (timestamp !== undefined && (
      (timestamp.header === undefined) === (timestamp.key === undefined)
      || (timestamp.header !== undefined && !headerName.test(timestamp.header))
      || (timestamp.key !== undefined && (policy.key === undefined || !/^[A-Za-z0-9_-]{1,16}$/u.test(timestamp.key)))
      || !Number.isSafeInteger(timestamp.toleranceSeconds) || timestamp.toleranceSeconds < 1 || timestamp.toleranceSeconds > 3_600
      || !timestampPrefixValid))) {
    throw new Error('An HMAC webhook signature policy needs a lowercase header, sha1/sha256/sha512, hex/base64 and a bounded timestamp window.');
  }
  return policy;
}

function signatureBytes(value: string, policy: HmacSignaturePolicy): Buffer | undefined {
  const raw = policy.prefix ? (value.startsWith(policy.prefix) ? value.slice(policy.prefix.length) : undefined) : value;
  if (!raw) return undefined;
  const length = digestBytes[policy.algorithm];
  if (policy.encoding === 'hex') {
    return raw.length === length * 2 && /^[0-9a-f]+$/iu.test(raw) ? Buffer.from(raw, 'hex') : undefined;
  }
  if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(raw)) return undefined;
  const decoded = Buffer.from(raw, 'base64');
  return decoded.byteLength === length && decoded.toString('base64') === raw ? decoded : undefined;
}

/**
 * Verifies an HMAC signature over the exact body bytes (and the signed
 * timestamp prefix, when the policy has one). Constant-time comparison; no
 * secret or signature appears in the result.
 */
export function verifyHmacWebhookSignature(
  policy: HmacSignaturePolicy,
  secret: string | Uint8Array,
  request: { readonly headers: WebhookHeaders; readonly body: Uint8Array },
  now: Date,
): { readonly ok: true } | { readonly ok: false; readonly failure: HmacSignatureFailure } {
  const header = request.headers[policy.header];
  const emptySecret = typeof secret === 'string' ? secret.length === 0 : secret.byteLength === 0;
  if (!header || header.length > 2_048 || emptySecret) return { ok: false, failure: 'malformed' };
  let candidates: readonly string[];
  let embeddedTimestamp: string | undefined;
  if (policy.key) {
    const entries = header.split(',').map(part => {
      const index = part.indexOf('=');
      return index < 0 ? ['', ''] as const : [part.slice(0, index).trim(), part.slice(index + 1).trim()] as const;
    });
    candidates = entries.filter(([key]) => key === policy.key).map(([, value]) => value);
    const timestamps = policy.timestamp?.key ? entries.filter(([key]) => key === policy.timestamp?.key) : [];
    if (policy.timestamp?.key && timestamps.length !== 1) return { ok: false, failure: 'malformed' };
    embeddedTimestamp = timestamps[0]?.[1];
  } else {
    candidates = [header.trim()];
  }
  const signatures = candidates.flatMap(candidate => {
    const bytes = signatureBytes(candidate, policy);
    return bytes ? [bytes] : [];
  });
  if (signatures.length === 0 || candidates.length > 8) return { ok: false, failure: 'malformed' };
  const hmac = createHmac(policy.algorithm, secret);
  let verifiedSeconds: number | undefined;
  if (policy.timestamp) {
    const text = policy.timestamp.key ? embeddedTimestamp : request.headers[policy.timestamp.header ?? ''];
    const seconds = text !== undefined && /^\d{1,12}$/u.test(text) ? Number(text) : Number.NaN;
    if (!Number.isSafeInteger(seconds)) return { ok: false, failure: 'malformed' };
    if (Math.abs(Math.floor(now.getTime() / 1_000) - seconds) > policy.timestamp.toleranceSeconds) {
      return { ok: false, failure: 'stale' };
    }
    verifiedSeconds = seconds;
  }
  if (policy.canonicalParts) {
    let bodySha256Hex: string | undefined;
    for (const part of policy.canonicalParts) {
      if (part.kind === 'literal') {
        hmac.update(part.value);
      } else if (part.kind === 'header') {
        const value = request.headers[part.name];
        if (!value || value.length > 2_048) return { ok: false, failure: 'malformed' };
        hmac.update(value);
      } else if (part.kind === 'timestamp') {
        if (verifiedSeconds === undefined) return { ok: false, failure: 'malformed' };
        hmac.update(String(verifiedSeconds));
      } else if (part.kind === 'body') {
        hmac.update(request.body);
      } else if (part.kind === 'bodySha256Hex') {
        bodySha256Hex ??= createHash('sha256').update(request.body).digest('hex');
        hmac.update(bodySha256Hex);
      }
    }
  } else {
    if (policy.timestamp && verifiedSeconds !== undefined && policy.timestamp.signedPrefix !== undefined) {
      hmac.update(policy.timestamp.signedPrefix.replace('{timestamp}', String(verifiedSeconds)));
    }
    hmac.update(request.body);
  }
  const expected = hmac.digest();
  return signatures.some(signature => signature.byteLength === expected.byteLength && timingSafeEqual(signature, expected))
    ? { ok: true }
    : { ok: false, failure: 'mismatch' };
}

/** Constant-time comparison of two texts, for configured tokens. */
export function webhookSecretEquals(left: string, right: string): boolean {
  const a = Buffer.from(left, 'utf8');
  const b = Buffer.from(right, 'utf8');
  return a.byteLength === b.byteLength && timingSafeEqual(a, b);
}
