import { createHash, randomBytes } from 'node:crypto';
import {
  type ApplicationCapabilityImplementation,
  type ApplicationIdentityProvider,
  type ApplicationRequestIdentityEvidence,
  IdentityProvider,
} from '@archimancy/archimancy';
import type { ApplicationPostgresSql } from '@archimancy/archimancy/postgres-runtime-contract';
import type { JsonValue } from '@archimancy/core';
import { argon2id, argon2Verify } from 'hash-wasm';

/**
 * The satellite's local identity (G9, design 3.2): a `runtime-satellite`
 * implementation of the framework `IdentityProvider` token for LAN routes.
 *
 * People are managed on the hub. An admin sets a person's PIN there, the hub
 * keeps only its argon2id hash, and the hash syncs down with the account, so
 * sign-in works offline. A PIN is 6 digits; 5 wrong PINs lock the account on
 * this install until the admin resets the PIN (decision 10's proposal), which
 * syncs down as a new PIN version. Each attempt is counted before its PIN is
 * checked, so concurrent guesses can't exceed the limit. Local principals are
 * attribution only on the hub: receipts stamp them, and the hub never accepts
 * a PIN or a local session.
 */
export const satelliteLocalIdentityIssuer = 'archimancy://satellite-local';
export const satellitePinAuthenticationMethod = 'archimancy-satellite-pin/v1';
export const satellitePinPolicy = Object.freeze({ digits: 6, maximumFailures: 5 });

/** An account as the hub syncs it down. */
export interface SatelliteLocalAccount {
  readonly id: string;
  readonly displayName?: string;
  /** Local roles (for example `operator`); they gate LAN routes and never widen what the hub accepts. */
  readonly roles: readonly string[];
  /** The argon2id hash the hub computed (`hashSatellitePin`). */
  readonly pinHash: string;
  /** Bumped by the hub at every PIN reset; a new version clears a local lockout. */
  readonly pinVersion: number;
  readonly disabled?: boolean;
}

export interface SatelliteLocalAccountState extends SatelliteLocalAccount {
  readonly failures: number;
  readonly lockedAt?: string;
}

/** Where the install keeps synced accounts, local lockout state and sessions. */
export interface SatelliteLocalAccountStore {
  /** Replaces the synced account set: accounts the hub no longer sends are removed with their sessions. */
  sync(accounts: readonly SatelliteLocalAccount[]): Promise<void>;
  read(id: string): Promise<SatelliteLocalAccountState | undefined>;
  /**
   * Counts an attempt against this PIN version before its PIN is checked,
   * atomically: false when the account is locked or the policy's attempts
   * are already spent (by attempts still being checked, too).
   */
  beginAttempt(id: string, pinVersion: number): Promise<boolean>;
  /** A counted attempt was wrong: locks the account once the counted attempts reach the policy's limit. */
  recordFailure(id: string, pinVersion: number, at: Date): Promise<{ readonly failures: number; readonly locked: boolean }>;
  /** A counted attempt was right: clears the count, unless the account locked meanwhile. */
  recordSuccess(id: string, pinVersion: number): Promise<void>;
  createSession(session: SatelliteLocalSession): Promise<void>;
  readSession(digest: string): Promise<SatelliteLocalSession | undefined>;
  deleteSession(digest: string): Promise<void>;
}

export interface SatelliteLocalSession {
  /** SHA-256 of the bearer token; the token itself is never stored. */
  readonly digest: string;
  readonly account: string;
  readonly pinVersion: number;
  readonly expiresAt: string;
}

export type SatellitePinSignIn =
  | { readonly ok: true; readonly token: string; readonly expiresAt: string }
  | { readonly ok: false; readonly reason: 'invalid' | 'locked' };

export class SatellitePinPolicyError extends Error {
  readonly code = 'SATELLITE_PIN_POLICY';
  constructor() {
    super(`SATELLITE_PIN_POLICY: a PIN is exactly ${satellitePinPolicy.digits} digits.`);
    this.name = 'SatellitePinPolicyError';
  }
}

/** On the hub: the argon2id hash of a PIN an admin set. The PIN itself is never stored. */
export async function hashSatellitePin(pin: string): Promise<string> {
  assertPin(pin);
  return argon2id({ password: pin, salt: randomBytes(16), iterations: 2, parallelism: 1, memorySize: 19_456, hashLength: 32, outputType: 'encoded' });
}

export interface SatelliteLocalIdentity {
  signIn(input: { readonly account: string; readonly pin: string }): Promise<SatellitePinSignIn>;
  signOut(token: string): Promise<void>;
  /** Evidence for a LAN request carrying `Authorization: Bearer <token>`; `undefined` otherwise. */
  authenticate(request: Request): Promise<ApplicationRequestIdentityEvidence | undefined>;
  /** The `IdentityProvider` implementation LAN routes are authorized by. */
  readonly provider: ApplicationCapabilityImplementation<ApplicationIdentityProvider<ApplicationRequestIdentityEvidence>>;
}

export function createSatelliteLocalIdentity(options: {
  readonly accounts: SatelliteLocalAccountStore;
  /** The install's trusted context, from its certificate. */
  readonly trustedContext: Readonly<Record<string, JsonValue>>;
  readonly audience: readonly string[];
  readonly sessionSeconds?: number;
  readonly now?: () => Date;
}): SatelliteLocalIdentity {
  const now = options.now ?? (() => new Date());
  const sessionSeconds = options.sessionSeconds ?? 12 * 60 * 60;
  const install = options.trustedContext.install;
  if (typeof install !== 'string' || !install) throw new Error('The local identity needs the install\'s trusted context.');
  // Unknown accounts cost the same hash as known ones, so timing doesn't reveal which exist.
  const decoy = hashSatellitePin('000000');

  const authenticate = async (request: Request): Promise<ApplicationRequestIdentityEvidence | undefined> => {
    const match = /^Bearer ([A-Za-z0-9_-]{43})$/u.exec(request.headers.get('authorization') ?? '');
    if (!match?.[1]) return undefined;
    const digest = tokenDigest(match[1]);
    const session = await options.accounts.readSession(digest);
    if (!session) return undefined;
    if (now().getTime() >= Date.parse(session.expiresAt)) {
      await options.accounts.deleteSession(digest);
      return undefined;
    }
    const account = await options.accounts.read(session.account);
    // A reset PIN, a disabled account or a lockout ends the session.
    if (!account || account.disabled || account.lockedAt || account.pinVersion !== session.pinVersion) return undefined;
    return Object.freeze({
      kind: 'provider-identity-evidence' as const,
      principal: Object.freeze({
        id: `satellite-local:${install}/${account.id}`,
        identity: Object.freeze({ id: `${install}/${account.id}`, kind: 'human' as const, issuer: satelliteLocalIdentityIssuer, subject: `${install}/${account.id}` }),
        kind: 'human' as const,
        authenticationMethod: satellitePinAuthenticationMethod,
        audience: Object.freeze([...options.audience]),
        ...(account.roles.length > 0 ? { roles: Object.freeze([...account.roles]) } : {}),
        expiresAt: session.expiresAt,
        sessionId: digest.slice(0, 16),
      }),
      trustedContext: options.trustedContext,
    });
  };

  return Object.freeze({
    async signIn(input: { readonly account: string; readonly pin: string }): Promise<SatellitePinSignIn> {
      const account = await options.accounts.read(input.account);
      const wellFormed = new RegExp(`^\\d{${satellitePinPolicy.digits}}$`, 'u').test(input.pin);
      if (!account || account.disabled) {
        await argon2Verify({ password: input.pin, hash: await decoy });
        return { ok: false, reason: 'invalid' };
      }
      if (account.lockedAt) return { ok: false, reason: 'locked' };
      // Counted before the slow check, so guesses in flight together can't pass the limit.
      if (!await options.accounts.beginAttempt(account.id, account.pinVersion)) return { ok: false, reason: 'locked' };
      if (!wellFormed || !await argon2Verify({ password: input.pin, hash: account.pinHash })) {
        const counted = await options.accounts.recordFailure(account.id, account.pinVersion, now());
        return { ok: false, reason: counted.locked ? 'locked' : 'invalid' };
      }
      await options.accounts.recordSuccess(account.id, account.pinVersion);
      // A lockout, a reset PIN or a disabled account since the read wins over this success.
      const current = await options.accounts.read(account.id);
      if (!current || current.disabled || current.pinVersion !== account.pinVersion) return { ok: false, reason: 'invalid' };
      if (current.lockedAt) return { ok: false, reason: 'locked' };
      const token = randomBytes(32).toString('base64url');
      const expiresAt = new Date(now().getTime() + sessionSeconds * 1_000).toISOString();
      await options.accounts.createSession({ digest: tokenDigest(token), account: account.id, pinVersion: account.pinVersion, expiresAt });
      return { ok: true, token, expiresAt };
    },
    async signOut(token: string) {
      await options.accounts.deleteSession(tokenDigest(token));
    },
    authenticate,
    provider: IdentityProvider.fromEvidence(authenticate),
  });
}

export function createMemorySatelliteLocalAccountStore(): SatelliteLocalAccountStore {
  const accounts = new Map<string, SatelliteLocalAccountState>();
  const sessions = new Map<string, SatelliteLocalSession>();
  return Object.freeze({
    async sync(synced: readonly SatelliteLocalAccount[]) {
      const next = new Map<string, SatelliteLocalAccountState>();
      for (const account of synced) {
        const current = accounts.get(account.id);
        next.set(account.id, current && current.pinVersion === account.pinVersion
          ? { ...account, failures: current.failures, ...(current.lockedAt ? { lockedAt: current.lockedAt } : {}) }
          : { ...account, failures: 0 });
      }
      accounts.clear();
      for (const [id, account] of next) accounts.set(id, account);
      for (const [digest, session] of sessions) if (!accounts.has(session.account)) sessions.delete(digest);
    },
    async read(id: string) { return accounts.get(id); },
    async beginAttempt(id: string, pinVersion: number) {
      const account = accounts.get(id);
      if (!account || account.pinVersion !== pinVersion || account.lockedAt || account.failures >= satellitePinPolicy.maximumFailures) return false;
      accounts.set(id, { ...account, failures: account.failures + 1 });
      return true;
    },
    async recordFailure(id: string, pinVersion: number, at: Date) {
      const account = accounts.get(id);
      if (!account || account.pinVersion !== pinVersion) return { failures: 0, locked: false };
      const locked = account.failures >= satellitePinPolicy.maximumFailures;
      if (locked && !account.lockedAt) accounts.set(id, { ...account, lockedAt: at.toISOString() });
      return { failures: account.failures, locked: locked || Boolean(account.lockedAt) };
    },
    async recordSuccess(id: string, pinVersion: number) {
      const account = accounts.get(id);
      if (account && account.pinVersion === pinVersion && !account.lockedAt) accounts.set(id, { ...account, failures: 0 });
    },
    async createSession(session: SatelliteLocalSession) { sessions.set(session.digest, session); },
    async readSession(digest: string) { return sessions.get(digest); },
    async deleteSession(digest: string) { sessions.delete(digest); },
  });
}

/**
 * The local account tables. No framework migration creates them yet: the
 * install applies these statements to its store before it opens the local
 * identity (they are idempotent).
 */
export const satelliteLocalAccountPostgresSchemaStatements = [
  `CREATE TABLE IF NOT EXISTS archimancy_satellite_local_accounts (
  id text PRIMARY KEY,
  display_name text,
  roles jsonb NOT NULL DEFAULT '[]'::jsonb,
  pin_hash text NOT NULL,
  pin_version integer NOT NULL,
  disabled boolean NOT NULL DEFAULT false,
  failures integer NOT NULL DEFAULT 0,
  locked_at timestamptz
)`,
  `CREATE TABLE IF NOT EXISTS archimancy_satellite_local_sessions (
  digest text PRIMARY KEY,
  account text NOT NULL REFERENCES archimancy_satellite_local_accounts (id) ON DELETE CASCADE,
  pin_version integer NOT NULL,
  expires_at timestamptz NOT NULL
)`,
] as const;

export function createPostgresSatelliteLocalAccountStore(options: { readonly sql: ApplicationPostgresSql }): SatelliteLocalAccountStore {
  const { sql } = options;
  return Object.freeze({
    async sync(synced: readonly SatelliteLocalAccount[]) {
      await sql.begin(async transaction => {
        await transaction.unsafe('DELETE FROM archimancy_satellite_local_accounts WHERE NOT (id = ANY($1::text[]))', [synced.map(account => account.id)]);
        for (const account of synced) {
          // A new PIN version clears the failure count and the lockout; the same version keeps them.
          await transaction.unsafe(`INSERT INTO archimancy_satellite_local_accounts (id, display_name, roles, pin_hash, pin_version, disabled)
            VALUES ($1, $2, $3::jsonb, $4, $5, $6)
            ON CONFLICT (id) DO UPDATE SET display_name = EXCLUDED.display_name, roles = EXCLUDED.roles, pin_hash = EXCLUDED.pin_hash,
              disabled = EXCLUDED.disabled, pin_version = EXCLUDED.pin_version,
              failures = CASE WHEN archimancy_satellite_local_accounts.pin_version = EXCLUDED.pin_version THEN archimancy_satellite_local_accounts.failures ELSE 0 END,
              locked_at = CASE WHEN archimancy_satellite_local_accounts.pin_version = EXCLUDED.pin_version THEN archimancy_satellite_local_accounts.locked_at ELSE NULL END`,
          [account.id, account.displayName ?? null, JSON.stringify(account.roles), account.pinHash, account.pinVersion, account.disabled ?? false]);
        }
      });
    },
    async read(id: string) {
      const [row] = await sql.unsafe('SELECT id, display_name, roles, pin_hash, pin_version, disabled, failures, locked_at FROM archimancy_satellite_local_accounts WHERE id = $1', [id]);
      if (!row) return undefined;
      const roles: unknown = typeof row.roles === 'string' ? JSON.parse(row.roles) : row.roles;
      return Object.freeze({
        id: String(row.id),
        ...(row.display_name ? { displayName: String(row.display_name) } : {}),
        roles: Object.freeze(Array.isArray(roles) ? roles.map(String) : []),
        pinHash: String(row.pin_hash),
        pinVersion: Number(row.pin_version),
        ...(row.disabled ? { disabled: true } : {}),
        failures: Number(row.failures),
        ...(row.locked_at ? { lockedAt: timestamp(row.locked_at) } : {}),
      });
    },
    async beginAttempt(id: string, pinVersion: number) {
      const rows = await sql.unsafe(`UPDATE archimancy_satellite_local_accounts SET failures = failures + 1
        WHERE id = $1 AND pin_version = $2 AND locked_at IS NULL AND failures < $3
        RETURNING failures`, [id, pinVersion, satellitePinPolicy.maximumFailures]);
      return rows.length > 0;
    },
    async recordFailure(id: string, pinVersion: number, at: Date) {
      const [row] = await sql.unsafe(`UPDATE archimancy_satellite_local_accounts
        SET locked_at = CASE WHEN failures >= $3 THEN coalesce(locked_at, $4::timestamptz) ELSE locked_at END
        WHERE id = $1 AND pin_version = $2
        RETURNING failures, locked_at`, [id, pinVersion, satellitePinPolicy.maximumFailures, at.toISOString()]);
      return { failures: Number(row?.failures ?? 0), locked: Boolean(row?.locked_at) };
    },
    async recordSuccess(id: string, pinVersion: number) {
      await sql.unsafe('UPDATE archimancy_satellite_local_accounts SET failures = 0 WHERE id = $1 AND pin_version = $2 AND locked_at IS NULL', [id, pinVersion]);
    },
    async createSession(session: SatelliteLocalSession) {
      await sql.unsafe('DELETE FROM archimancy_satellite_local_sessions WHERE expires_at < now()');
      await sql.unsafe('INSERT INTO archimancy_satellite_local_sessions (digest, account, pin_version, expires_at) VALUES ($1, $2, $3, $4)',
        [session.digest, session.account, session.pinVersion, session.expiresAt]);
    },
    async readSession(digest: string) {
      const [row] = await sql.unsafe('SELECT digest, account, pin_version, expires_at FROM archimancy_satellite_local_sessions WHERE digest = $1', [digest]);
      return row ? Object.freeze({ digest: String(row.digest), account: String(row.account), pinVersion: Number(row.pin_version), expiresAt: timestamp(row.expires_at) }) : undefined;
    },
    async deleteSession(digest: string) {
      await sql.unsafe('DELETE FROM archimancy_satellite_local_sessions WHERE digest = $1', [digest]);
    },
  });
}

function assertPin(pin: string): void {
  if (!new RegExp(`^\\d{${satellitePinPolicy.digits}}$`, 'u').test(pin)) throw new SatellitePinPolicyError();
}

function tokenDigest(token: string): string {
  return createHash('sha256').update(token).digest('base64url');
}

function timestamp(value: unknown): string {
  return value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
}
