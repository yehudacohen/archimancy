import { createHmac, randomBytes } from 'node:crypto';

/**
 * Reserved request header carrying the socket peer address from a generated
 * gateway's own HTTP edge, which removes any inbound copy first. It is read
 * only to derive a rate-limit pseudonym and is never logged or persisted.
 */
export const applicationClientAddressHeaderName = 'x-archimancy-client-address';

/** Largest request body accepted by a command that admits anonymous callers. */
export const applicationAnonymousIntakeMaximumRequestBytes = 8 * 1_024;

export interface ApplicationAnonymousIntakeLimits {
  /** Submissions one pseudonym may make to one command within a window. */
  readonly perPseudonym: number;
  readonly windowMs: number;
  /** Pseudonyms tracked at once by one gateway replica; beyond it new callers are refused. */
  readonly maximumPseudonyms: number;
  /** Lifetime of the in-memory salt; the table is cleared with it. */
  readonly saltRotationMs: number;
}

export const defaultApplicationAnonymousIntakeLimits: ApplicationAnonymousIntakeLimits = Object.freeze({
  perPseudonym: 20,
  windowMs: 60_000,
  maximumPseudonyms: 10_000,
  saltRotationMs: 24 * 60 * 60_000,
});

export class ApplicationAnonymousIntakeRefusal extends Error {
  override readonly name = 'ApplicationAnonymousIntakeRefusal';
  constructor(
    readonly status: 400 | 403 | 415 | 429,
    readonly code: 'anonymous_transport' | 'anonymous_content_type' | 'anonymous_key_invalid' | 'anonymous_client_unidentified' | 'rate_limited',
    readonly retryAfterSeconds?: number,
  ) {
    super(code);
  }
}

/**
 * Same-origin browser transport for a caller with no credential. Fetch
 * Metadata is set by the browser and a JSON body forces a CORS preflight, so a
 * cross-site page can neither send this request nor read its answer.
 */
export function assertAnonymousIntakeTransport(request: Request): void {
  const contentType = request.headers.get('content-type');
  if (contentType === null || !/^application\/json(?:\s*;\s*charset\s*=\s*utf-8)?$/iu.test(contentType)) {
    throw new ApplicationAnonymousIntakeRefusal(415, 'anonymous_content_type');
  }
  if (request.headers.get('sec-fetch-site') !== 'same-origin'
    || !['cors', 'same-origin'].includes(request.headers.get('sec-fetch-mode') ?? '')
    || request.headers.get('sec-fetch-dest') !== 'empty'
    || request.headers.get('origin') === 'null') {
    throw new ApplicationAnonymousIntakeRefusal(403, 'anonymous_transport');
  }
}

/** A client-generated key: 22 to 128 URL-safe characters (a UUID qualifies). */
export function assertAnonymousIntakeKey(commandId: string, idempotencyKey: string, targetKey: string): void {
  if (!/^[A-Za-z0-9_-]{22,128}$/u.test(idempotencyKey) || commandId !== idempotencyKey || targetKey !== idempotencyKey) {
    throw new ApplicationAnonymousIntakeRefusal(400, 'anonymous_key_invalid');
  }
}

export interface ApplicationAnonymousIntakeLimiter {
  /** Counts one submission; refuses with 429 over the per-pseudonym budget or when the table is full. */
  admit(request: Request, command: string): void;
}

/**
 * Fixed-window counters keyed by HMAC(salt, client address). The salt is
 * random, held only in this process and replaced on rotation together with
 * the table, so no pseudonym can be recomputed after it rotates.
 */
export function createApplicationAnonymousIntakeLimiter(
  limits: ApplicationAnonymousIntakeLimits = defaultApplicationAnonymousIntakeLimits,
  now: () => number = Date.now,
): ApplicationAnonymousIntakeLimiter {
  for (const value of [limits.perPseudonym, limits.windowMs, limits.maximumPseudonyms, limits.saltRotationMs]) {
    if (!Number.isSafeInteger(value) || value < 1) throw new Error('Anonymous intake limits must be positive integers.');
  }
  let salt = randomBytes(32);
  let saltExpiresAt = now() + limits.saltRotationMs;
  const windows = new Map<string, { readonly startedAt: number; count: number }>();
  return {
    admit(request, command) {
      const address = request.headers.get(applicationClientAddressHeaderName)?.trim();
      if (!address || address.length > 128) throw new ApplicationAnonymousIntakeRefusal(403, 'anonymous_client_unidentified');
      const at = now();
      if (at >= saltExpiresAt) {
        salt = randomBytes(32);
        saltExpiresAt = at + limits.saltRotationMs;
        windows.clear();
      }
      const key = `${command}\u0000${createHmac('sha256', salt).update(address).digest('base64url').slice(0, 22)}`;
      const current = windows.get(key);
      if (current && at - current.startedAt < limits.windowMs) {
        if (current.count >= limits.perPseudonym) {
          throw new ApplicationAnonymousIntakeRefusal(429, 'rate_limited', Math.max(1, Math.ceil((current.startedAt + limits.windowMs - at) / 1_000)));
        }
        current.count += 1;
        return;
      }
      if (current) windows.delete(key);
      if (windows.size >= limits.maximumPseudonyms) {
        for (const [candidate, window] of windows) if (at - window.startedAt >= limits.windowMs) windows.delete(candidate);
        // Fail closed: never evict a live window an attacker could force out.
        if (windows.size >= limits.maximumPseudonyms) throw new ApplicationAnonymousIntakeRefusal(429, 'rate_limited', Math.ceil(limits.windowMs / 1_000));
      }
      windows.set(key, { startedAt: at, count: 1 });
    },
  };
}
