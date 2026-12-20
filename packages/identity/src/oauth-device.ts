import { createHash, randomBytes, randomInt } from 'node:crypto';
import type { ApplicationPrincipal, JsonValue } from '@archimancy/core';
import { type ApplicationOAuthClient, applicationOAuthProtocolVersion } from './oauth-contracts.js';

/**
 * The OAuth 2.0 device authorization grant (RFC 8628) of the
 * `OAuthAuthorizationServer`. A device without a browser asks for a device
 * code and a short user code; a signed-in person enters the user code on a
 * trusted device and approves; the device polls with its device code and
 * receives what the approval granted. The device code never leaves the
 * device, so the user code alone obtains nothing.
 *
 * Codes are stored only as digests. What an approval grants is the caller's
 * (`grant`): an access token for an OAuth client, or, for a satellite, the
 * install certificate the enrollment issues.
 */
export const applicationOAuthDeviceCodeGrantType = 'urn:ietf:params:oauth:grant-type:device_code' as const;

export interface ApplicationOAuthDeviceAuthorizationRecord {
  readonly apiVersion: typeof applicationOAuthProtocolVersion;
  /** The digest of the device code. */
  readonly id: string;
  readonly userCodeDigest: string;
  readonly clientId: string;
  readonly scopes: readonly string[];
  /** What the device bound at request time (for example its public key); shown to the approver and kept with the grant. */
  readonly binding: Readonly<Record<string, JsonValue>>;
  readonly state: 'pending' | 'approved' | 'denied' | 'consumed';
  readonly issuedAt: string;
  readonly expiresAt: string;
  /** Minimum seconds between polls; raised by 5 on every `slow_down` (RFC 8628 3.5). */
  readonly intervalSeconds: number;
  readonly lastPolledAt?: string;
  readonly decision?: {
    readonly decidedAt: string;
    readonly principalId: string;
    readonly grant: Readonly<Record<string, JsonValue>>;
  };
  readonly version: number;
}

export interface ApplicationOAuthDeviceAuthorizationStore {
  create(record: ApplicationOAuthDeviceAuthorizationRecord): Promise<ApplicationOAuthDeviceAuthorizationRecord>;
  get(id: string): Promise<ApplicationOAuthDeviceAuthorizationRecord | undefined>;
  /** The record whose user code has this digest, if it is still pending or decided (not consumed). */
  findByUserCode(userCodeDigest: string): Promise<ApplicationOAuthDeviceAuthorizationRecord | undefined>;
  /** Compare-and-set on `version`; the replacement advances it by exactly one. */
  replace(record: ApplicationOAuthDeviceAuthorizationRecord, expectedVersion: number): Promise<ApplicationOAuthDeviceAuthorizationRecord>;
}

/** The device authorization response (RFC 8628 3.2). */
export interface ApplicationOAuthDeviceAuthorization {
  readonly deviceCode: string;
  /** `XXXX-XXXX` from a 20-consonant alphabet (RFC 8628 6.1). */
  readonly userCode: string;
  readonly expiresIn: number;
  readonly interval: number;
}

/** A poll answer (RFC 8628 3.5); `approved` is returned once, then the device code is spent. */
export type ApplicationOAuthDevicePoll =
  | { readonly status: 'authorization_pending' | 'slow_down' | 'access_denied' | 'expired_token' | 'invalid_grant' }
  | { readonly status: 'approved'; readonly authorization: ApplicationOAuthDeviceAuthorizationRecord };

export class ApplicationOAuthDeviceAuthorizationError extends Error {
  readonly code: 'OAUTH_DEVICE_CLIENT_INVALID' | 'OAUTH_DEVICE_USER_CODE_INVALID' | 'OAUTH_DEVICE_USER_CODE_LOCKED' | 'OAUTH_DEVICE_ALREADY_DECIDED' | 'OAUTH_DEVICE_CODE_ALLOCATION_FAILED';
  constructor(code: ApplicationOAuthDeviceAuthorizationError['code'], message: string) {
    super(message);
    this.name = 'ApplicationOAuthDeviceAuthorizationError';
    this.code = code;
  }
}

export interface ApplicationOAuthDeviceAuthorizationRuntimeOptions {
  readonly store: ApplicationOAuthDeviceAuthorizationStore;
  /** Seconds a device and user code stay valid; default 600. */
  readonly lifetimeSeconds?: number;
  /** Default poll interval in seconds; default 5. */
  readonly intervalSeconds?: number;
  readonly clock?: () => Date;
  /**
   * Limits on guessing user codes (RFC 8628 5.1, 6.1): after `maxFailures`
   * unknown or expired codes from one source within `windowSeconds`, that
   * source is refused for `lockoutSeconds`. Defaults 10, 300 and 300.
   */
  readonly userCodeAttempts?: {
    readonly maxFailures?: number;
    readonly windowSeconds?: number;
    readonly lockoutSeconds?: number;
  };
}

/** What the approval page may show for a user code: never the stored digests or the decision. */
export interface ApplicationOAuthDeviceAuthorizationView {
  readonly clientId: string;
  readonly scopes: readonly string[];
  readonly binding: Readonly<Record<string, JsonValue>>;
  readonly expiresAt: string;
}

/** The most distinct sources the failed-lookup table remembers; the oldest are forgotten first. */
const maxTrackedSources = 10_000;
const pollConflictRetries = 3;

const userCodeAlphabet = 'BCDFGHJKLMNPQRSTVWXZ';

export class ApplicationOAuthDeviceAuthorizationService {
  readonly #store: ApplicationOAuthDeviceAuthorizationStore;
  readonly #lifetimeSeconds: number;
  readonly #intervalSeconds: number;
  readonly #clock: () => Date;
  readonly #attempts: { readonly maxFailures: number; readonly windowMs: number; readonly lockoutMs: number };
  readonly #failures = new Map<string, { count: number; windowStart: number; lockedUntil: number }>();

  constructor(options: ApplicationOAuthDeviceAuthorizationRuntimeOptions) {
    this.#store = options.store;
    this.#lifetimeSeconds = boundedInteger(options.lifetimeSeconds ?? 600, 'lifetimeSeconds', 60, 1_800);
    this.#intervalSeconds = boundedInteger(options.intervalSeconds ?? 5, 'intervalSeconds', 1, 60);
    this.#clock = options.clock ?? (() => new Date());
    this.#attempts = {
      maxFailures: boundedInteger(options.userCodeAttempts?.maxFailures ?? 10, 'maxFailures', 1, 1_000),
      windowMs: boundedInteger(options.userCodeAttempts?.windowSeconds ?? 300, 'windowSeconds', 1, 86_400) * 1_000,
      lockoutMs: boundedInteger(options.userCodeAttempts?.lockoutSeconds ?? 300, 'lockoutSeconds', 1, 86_400) * 1_000,
    };
  }

  /** The device authorization request (RFC 8628 3.1). */
  async authorize(input: {
    readonly client: ApplicationOAuthClient;
    readonly scopes: readonly string[];
    readonly binding?: Readonly<Record<string, JsonValue>>;
  }): Promise<ApplicationOAuthDeviceAuthorization> {
    const { client } = input;
    if (client.state !== 'active' || !client.grantTypes.includes(applicationOAuthDeviceCodeGrantType)) {
      throw new ApplicationOAuthDeviceAuthorizationError('OAUTH_DEVICE_CLIENT_INVALID', `Client ${client.id} may not use the device authorization grant.`);
    }
    const scopes = [...new Set(input.scopes)].sort();
    if (scopes.some(scope => !client.allowedScopes.includes(scope))) {
      throw new ApplicationOAuthDeviceAuthorizationError('OAUTH_DEVICE_CLIENT_INVALID', `Client ${client.id} asked for a scope it isn't allowed.`);
    }
    const now = this.#clock();
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const deviceCode = randomBytes(32).toString('base64url');
      const userCode = newUserCode();
      if (await this.#store.findByUserCode(digest('user', userCode))) continue;
      await this.#store.create({
        apiVersion: applicationOAuthProtocolVersion,
        id: digest('device', deviceCode),
        userCodeDigest: digest('user', userCode),
        clientId: client.id,
        scopes,
        binding: structuredClone(input.binding ?? {}),
        state: 'pending',
        issuedAt: now.toISOString(),
        expiresAt: new Date(now.getTime() + this.#lifetimeSeconds * 1_000).toISOString(),
        intervalSeconds: this.#intervalSeconds,
        version: 1,
      });
      return { deviceCode, userCode, expiresIn: this.#lifetimeSeconds, interval: this.#intervalSeconds };
    }
    throw new ApplicationOAuthDeviceAuthorizationError('OAUTH_DEVICE_CODE_ALLOCATION_FAILED', 'Could not allocate a unique user code.');
  }

  /**
   * What the approval page shows for a user code: the client, the scopes, the
   * device's binding and when the code expires. `source` names who is asking
   * (a principal or a network address) for the guessing limit.
   */
  async inspect(userCode: string, options: { readonly source?: string } = {}): Promise<ApplicationOAuthDeviceAuthorizationView> {
    const record = await this.#pending(userCode, options.source);
    return { clientId: record.clientId, scopes: [...record.scopes], binding: structuredClone(record.binding), expiresAt: record.expiresAt };
  }

  /**
   * Approves or denies a pending user code, once. The caller has authenticated
   * and authorized `principal`; `grant` is what an approval issues. Two
   * decisions racing on one code: the second gets OAUTH_DEVICE_ALREADY_DECIDED.
   */
  async decide(input: {
    readonly userCode: string;
    readonly decision: 'approve' | 'deny';
    readonly principal: Pick<ApplicationPrincipal, 'id'>;
    readonly grant?: Readonly<Record<string, JsonValue>>;
    readonly source?: string;
  }): Promise<ApplicationOAuthDeviceAuthorizationRecord> {
    const record = await this.#pending(input.userCode, input.source);
    try {
      return await this.#store.replace({
        ...record,
        state: input.decision === 'approve' ? 'approved' : 'denied',
        decision: { decidedAt: this.#clock().toISOString(), principalId: input.principal.id, grant: structuredClone(input.grant ?? {}) },
        version: record.version + 1,
      }, record.version);
    } catch (error) {
      if (await this.#changedSince(record)) throw new ApplicationOAuthDeviceAuthorizationError('OAUTH_DEVICE_ALREADY_DECIDED', 'The code was already used.');
      throw error;
    }
  }

  /** The device access token request (RFC 8628 3.4), answered as in 3.5. */
  async poll(input: { readonly clientId: string; readonly deviceCode: string }): Promise<ApplicationOAuthDevicePoll> {
    for (let attempt = 1; ; attempt += 1) {
      const record = await this.#store.get(digest('device', input.deviceCode));
      if (!record || record.clientId !== input.clientId || record.state === 'consumed') return { status: 'invalid_grant' };
      const now = this.#clock();
      if (now.getTime() >= Date.parse(record.expiresAt)) return { status: 'expired_token' };
      if (record.state === 'denied') return { status: 'access_denied' };
      // The poll's write records when the device last asked (the interval check) or spends the approval.
      const approved = record.state === 'approved';
      const early = !approved && record.lastPolledAt !== undefined && now.getTime() - Date.parse(record.lastPolledAt) < record.intervalSeconds * 1_000;
      const next: ApplicationOAuthDeviceAuthorizationRecord = approved
        ? { ...record, state: 'consumed', lastPolledAt: now.toISOString(), version: record.version + 1 }
        : { ...record, lastPolledAt: now.toISOString(), ...(early ? { intervalSeconds: record.intervalSeconds + 5 } : {}), version: record.version + 1 };
      try {
        const written = await this.#store.replace(next, record.version);
        if (approved) return { status: 'approved', authorization: written };
        return { status: early ? 'slow_down' : 'authorization_pending' };
      } catch (error) {
        // A concurrent poll or decision got there first: look again. A failure that isn't a version conflict is the store's.
        if (!await this.#changedSince(record)) throw error;
        if (attempt >= pollConflictRetries) return approved ? { status: 'invalid_grant' } : { status: 'slow_down' };
      }
    }
  }

  async #changedSince(record: ApplicationOAuthDeviceAuthorizationRecord): Promise<boolean> {
    const current = await this.#store.get(record.id);
    return current === undefined || current.version !== record.version;
  }

  async #pending(userCode: string, source = ''): Promise<ApplicationOAuthDeviceAuthorizationRecord> {
    const now = this.#clock().getTime();
    const tracked = this.#failures.get(source);
    if (tracked && tracked.lockedUntil > now) {
      throw new ApplicationOAuthDeviceAuthorizationError('OAUTH_DEVICE_USER_CODE_LOCKED', 'Too many wrong codes; try again later.');
    }
    const record = await this.#store.findByUserCode(digest('user', normalizeUserCode(userCode)));
    if (!record || now >= Date.parse(record.expiresAt)) {
      this.#recordFailure(source, now);
      throw new ApplicationOAuthDeviceAuthorizationError('OAUTH_DEVICE_USER_CODE_INVALID', 'The code is unknown or expired.');
    }
    // A valid code doesn't clear the count: anyone can mint a valid code of their own.
    if (record.state !== 'pending') {
      throw new ApplicationOAuthDeviceAuthorizationError('OAUTH_DEVICE_ALREADY_DECIDED', 'The code was already used.');
    }
    return record;
  }

  #recordFailure(source: string, now: number): void {
    const previous = this.#failures.get(source);
    const fresh = !previous || now - previous.windowStart >= this.#attempts.windowMs || (previous.lockedUntil > 0 && previous.lockedUntil <= now);
    const entry = fresh ? { count: 0, windowStart: now, lockedUntil: 0 } : previous;
    entry.count += 1;
    if (entry.count >= this.#attempts.maxFailures) entry.lockedUntil = now + this.#attempts.lockoutMs;
    // Re-insert so the map stays in order of last failure; forget the oldest source past the bound.
    this.#failures.delete(source);
    this.#failures.set(source, entry);
    if (this.#failures.size > maxTrackedSources) {
      const oldest = this.#failures.keys().next();
      if (!oldest.done) this.#failures.delete(oldest.value);
    }
  }
}

export function createApplicationOAuthDeviceAuthorizationRuntime(options: ApplicationOAuthDeviceAuthorizationRuntimeOptions): ApplicationOAuthDeviceAuthorizationService {
  return new ApplicationOAuthDeviceAuthorizationService(options);
}

export class MemoryApplicationOAuthDeviceAuthorizationStore implements ApplicationOAuthDeviceAuthorizationStore {
  readonly #records = new Map<string, ApplicationOAuthDeviceAuthorizationRecord>();

  async create(record: ApplicationOAuthDeviceAuthorizationRecord) {
    if (this.#records.has(record.id)) throw new Error('Device authorization already exists.');
    this.#records.set(record.id, structuredClone(record));
    return structuredClone(record);
  }

  async get(id: string) {
    const record = this.#records.get(id);
    return record ? structuredClone(record) : undefined;
  }

  async findByUserCode(userCodeDigest: string) {
    const record = [...this.#records.values()].find(candidate => candidate.userCodeDigest === userCodeDigest && candidate.state !== 'consumed');
    return record ? structuredClone(record) : undefined;
  }

  async replace(record: ApplicationOAuthDeviceAuthorizationRecord, expectedVersion: number) {
    const current = this.#records.get(record.id);
    if (!current || current.version !== expectedVersion || record.version !== expectedVersion + 1) {
      throw new Error(`Device authorization expected version ${expectedVersion}, observed ${current?.version ?? 'missing'}.`);
    }
    this.#records.set(record.id, structuredClone(record));
    return structuredClone(record);
  }
}

/** Case and separators don't matter when a person types the code. */
function normalizeUserCode(userCode: string): string {
  const letters = userCode.toUpperCase().replace(/[^A-Z]/gu, '');
  return letters.length === 8 ? `${letters.slice(0, 4)}-${letters.slice(4)}` : userCode;
}

function newUserCode(): string {
  const letters = Array.from({ length: 8 }, () => userCodeAlphabet[randomInt(userCodeAlphabet.length)]).join('');
  return `${letters.slice(0, 4)}-${letters.slice(4)}`;
}

function digest(kind: 'device' | 'user', code: string): string {
  return `sha256:${createHash('sha256').update(`archimancy.oauth-device/${kind}\0${code}`).digest('hex')}`;
}

function boundedInteger(value: number, field: string, minimum: number, maximum: number): number {
  if (!Number.isSafeInteger(value) || value < minimum || value > maximum) {
    throw new Error(`${field} must be an integer between ${minimum} and ${maximum}.`);
  }
  return value;
}
