import { observeApplicationParentSyncSection } from './application-parent-runtime-observation.js';
import { createClient } from '@libsql/client';
import { constants } from 'node:fs';
import { lstat, mkdir, open } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ApplicationAlchemyLeaseIdentity } from './lease.js';
import { assertCredentialSafeState } from './state-credential-guard.js';

export interface ApplicationAtomicLeaseClaim extends ApplicationAlchemyLeaseIdentity {
  readonly owner: string;
  readonly token: string;
  readonly epoch: number;
}

/** @internal Local transactional authority storage; no legacy-state adoption. */
export async function openApplicationAtomicLeaseStore(root: string) {
  const directory = resolve(root);
  await mkdir(directory, { recursive: true, mode: 0o700 });
  const parent = await lstat(directory);
  if (!parent.isDirectory() || (parent.mode & 0o077) !== 0
    || (process.getuid && parent.uid !== process.getuid())) {
    throw new Error('Atomic lease storage requires an owned private directory.');
  }
  const path = join(directory, 'leases.sqlite3');
  const file = await open(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW, 0o600);
  await file.close();
  const info = await lstat(path);
  if (!info.isFile() || (info.mode & 0o077) !== 0
    || (process.getuid && info.uid !== process.getuid())) {
    throw new Error('Atomic lease storage requires an owned private regular file.');
  }
  const url = pathToFileURL(path).href;
  const connectionPragmas = 'PRAGMA busy_timeout=1000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL;';
  let database = createClient({ url });
  try {
    await database.executeMultiple(connectionPragmas);
    await database.executeMultiple(`
      CREATE TABLE IF NOT EXISTS deployment_leases_v1 (
        key TEXT PRIMARY KEY,
        digest TEXT NOT NULL,
        owner TEXT,
        token TEXT,
        epoch INTEGER NOT NULL CHECK (epoch > 0 AND epoch <= 9007199254740991),
        expires_at INTEGER NOT NULL CHECK (expires_at >= 0),
        CHECK ((owner IS NULL) = (token IS NULL))
      );
      CREATE TABLE IF NOT EXISTS deployment_records_v1 (
        deployment_key TEXT NOT NULL,
        record_key TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK (revision > 0 AND revision <= 9007199254740991),
        value_json TEXT NOT NULL,
        PRIMARY KEY (deployment_key,record_key)
      );
    `);
  } catch (cause) { database.close(); throw cause; }
  // A statement that failed with SQLITE_BUSY can leave its libsql connection holding the database lock, which then
  // blocks every other writer of this store (observed: a lease renewer's busy UPDATE kept the lock until close).
  // Replace the connection after a busy failure; the caller still sees the failure and decides whether to retry.
  const execute: typeof database.execute = async (...args: Parameters<typeof database.execute>) => {
    try { return await database.execute(...args); } catch (cause) {
      if (isBusyFailure(cause)) {
        const previous = database;
        database = createClient({ url });
        try { previous.close(); } catch { /* the replacement is already in use */ }
        try { await database.executeMultiple(connectionPragmas); } catch { /* the next statement reports it */ }
      }
      throw cause;
    }
  };

  return {
    /** Deployment identities this store holds; reading them grants nothing. */
    async listDeployments(): Promise<readonly ApplicationAlchemyLeaseIdentity[]> {
      const result = await execute('SELECT key,digest FROM deployment_leases_v1 ORDER BY key');
      return result.rows.map(row => {
        if (typeof row.key !== 'string' || typeof row.digest !== 'string') throw new Error('Invalid persisted deployment identity.');
        const identity = { key: row.key, digest: row.digest };
        validateIdentity(identity);
        return identity;
      });
    },
    async listRecordKeys(identity: ApplicationAlchemyLeaseIdentity, prefix: string,
      options: { readonly includeTombstones?: boolean } = {}): Promise<readonly string[]> {
      validateIdentity(identity);
      const result = await execute({
        sql: `SELECT r.record_key FROM deployment_records_v1 r
          JOIN deployment_leases_v1 l ON l.key=r.deployment_key
          WHERE r.deployment_key=? AND l.digest=? AND substr(r.record_key,1,length(?))=?
            AND (?=1 OR r.value_json<>'null') ORDER BY r.record_key`,
        args: [identity.key, identity.digest, prefix, prefix, options.includeTombstones ? 1 : 0],
      });
      return result.rows.map(row => {
        if (typeof row.record_key !== 'string') throw new Error('Invalid persisted deployment key.');
        return row.record_key;
      });
    },
    /** Reads do not grant write authority or renew a lease. */
    async readRecord(identity: ApplicationAlchemyLeaseIdentity, key: string): Promise<{ revision: number; value: unknown } | undefined> {
      validateIdentity(identity);
      validateRecordKey(key);
      const result = await execute({
        sql: `SELECT r.revision,r.value_json FROM deployment_records_v1 r
          JOIN deployment_leases_v1 l ON l.key=r.deployment_key
          WHERE r.deployment_key=? AND r.record_key=? AND l.digest=?`,
        args: [identity.key, key, identity.digest],
      });
      const row = result.rows[0];
      if (!row) return undefined;
      if (typeof row.revision !== 'number' || !Number.isSafeInteger(row.revision) || typeof row.value_json !== 'string') {
        throw new Error('Invalid persisted deployment record.');
      }
      return { revision: row.revision, value: JSON.parse(row.value_json) };
    },
    /** One statement checks both the active epoch and expected record revision. */
    async commitRecord(claim: ApplicationAtomicLeaseClaim, input: { key: string; expectedRevision: number; value: unknown; now: number; requireEmptyDeployment?: boolean }): Promise<number | undefined> {
      validateClaim(claim);
      validateRecordKey(input.key);
      expiresAt(input.now, 1);
      if (!Number.isSafeInteger(input.expectedRevision) || input.expectedRevision < 0
        || input.expectedRevision >= Number.MAX_SAFE_INTEGER) throw new Error('Invalid deployment record revision.');
      if (input.requireEmptyDeployment && input.expectedRevision !== 0) throw new Error('Initial deployment admission requires revision zero.');
      const value = observeApplicationParentSyncSection('record-json-roundtrip', () => {
        assertCredentialSafeState(input.value);
        const encoded = JSON.stringify(input.value);
        if (encoded === undefined) throw new Error('Deployment records require JSON values.');
        assertCredentialSafeState(JSON.parse(encoded));
        return encoded;
      });
      const result = await execute({
        sql: `INSERT INTO deployment_records_v1(deployment_key,record_key,revision,value_json)
          SELECT ?,?,1,? WHERE EXISTS (
            SELECT 1 FROM deployment_leases_v1 WHERE key=? AND digest=? AND owner=? AND token=? AND epoch=? AND expires_at>?
          ) AND (?=0 OR EXISTS (
            SELECT 1 FROM deployment_records_v1 WHERE deployment_key=? AND record_key=? AND revision=?
          )) AND (?=0 OR NOT EXISTS (
            SELECT 1 FROM deployment_records_v1 WHERE deployment_key=?
          ))
          ON CONFLICT(deployment_key,record_key) DO UPDATE SET
            revision=deployment_records_v1.revision+1,value_json=excluded.value_json
          WHERE deployment_records_v1.revision=?
          RETURNING revision`,
        args: [claim.key, input.key, value, claim.key, claim.digest, claim.owner, claim.token, claim.epoch, input.now,
          input.expectedRevision, claim.key, input.key, input.expectedRevision,
          input.requireEmptyDeployment ? 1 : 0, claim.key, input.expectedRevision],
      });
      const revision = result.rows[0]?.revision;
      if (revision === undefined) return undefined;
      if (typeof revision !== 'number' || !Number.isSafeInteger(revision)) throw new Error('Invalid committed deployment revision.');
      return revision;
    },
    /** One SQL statement arbitrates acquisition and increments the durable epoch. */
    async acquire(input: ApplicationAlchemyLeaseIdentity & { owner: string; token: string; now: number; ttlMs: number }): Promise<ApplicationAtomicLeaseClaim | undefined> {
      validateIdentity(input);
      validateOwner(input);
      const expiry = expiresAt(input.now, input.ttlMs);
      const result = await execute({
        sql: `INSERT INTO deployment_leases_v1(key,digest,owner,token,epoch,expires_at)
          VALUES (?,?,?,?,1,?)
          ON CONFLICT(key) DO UPDATE SET owner=excluded.owner,token=excluded.token,
            epoch=deployment_leases_v1.epoch+1,expires_at=excluded.expires_at
          WHERE deployment_leases_v1.digest=excluded.digest
            AND deployment_leases_v1.expires_at<=?
            AND deployment_leases_v1.epoch<9007199254740991
          RETURNING epoch`,
        args: [input.key, input.digest, input.owner, input.token, expiry, input.now],
      });
      if (result.rows.length === 0) return undefined;
      const epoch = result.rows[0]?.epoch;
      if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch < 1) throw new Error('Invalid persisted lease epoch.');
      return Object.freeze({ key: input.key, digest: input.digest, owner: input.owner, token: input.token, epoch });
    },
    /** @internal Acquire only an explicitly released exact prior epoch, never an expired owner. */
    async acquireReleasedEpoch(input: ApplicationAlchemyLeaseIdentity & {
      owner: string; token: string; now: number; ttlMs: number; priorEpoch: number;
    }): Promise<ApplicationAtomicLeaseClaim | undefined> {
      validateIdentity(input); validateOwner(input);
      if (!Number.isSafeInteger(input.priorEpoch) || input.priorEpoch < 1
        || input.priorEpoch >= Number.MAX_SAFE_INTEGER) throw new Error('Invalid released lease epoch.');
      const expiry = expiresAt(input.now, input.ttlMs);
      const result = await execute({
        sql: `UPDATE deployment_leases_v1 SET owner=?,token=?,epoch=epoch+1,expires_at=?
          WHERE key=? AND digest=? AND epoch=? AND owner IS NULL AND token IS NULL AND expires_at=0
          RETURNING epoch`,
        args: [input.owner, input.token, expiry, input.key, input.digest, input.priorEpoch],
      });
      const epoch = result.rows[0]?.epoch;
      if (epoch === undefined) return undefined;
      if (typeof epoch !== 'number' || epoch !== input.priorEpoch + 1) throw new Error('Invalid released successor epoch.');
      return Object.freeze({ key: input.key, digest: input.digest, owner: input.owner, token: input.token, epoch });
    },
    /** Expired or superseded claims cannot renew, including after a restart. */
    async renew(claim: ApplicationAtomicLeaseClaim, now: number, ttlMs: number): Promise<boolean> {
      validateClaim(claim);
      const expiry = expiresAt(now, ttlMs);
      const result = await execute({
        sql: `UPDATE deployment_leases_v1 SET expires_at=?
          WHERE key=? AND digest=? AND owner=? AND token=? AND epoch=? AND expires_at>?`,
        args: [expiry, claim.key, claim.digest, claim.owner, claim.token, claim.epoch, now],
      });
      return result.rowsAffected === 1;
    },
    /** Observe current authority without extending its lifetime. */
    async isCurrent(claim: ApplicationAtomicLeaseClaim, now: number): Promise<boolean> {
      validateClaim(claim);
      expiresAt(now, 1);
      const result = await execute({
        sql: `SELECT epoch FROM deployment_leases_v1
          WHERE key=? AND digest=? AND owner=? AND token=? AND epoch=? AND expires_at>?`,
        args: [claim.key, claim.digest, claim.owner, claim.token, claim.epoch, now],
      });
      return result.rows.length === 1;
    },
    /** Retain the row/epoch so releasing and reacquiring cannot reset fencing. */
    async release(claim: ApplicationAtomicLeaseClaim): Promise<boolean> {
      validateClaim(claim);
      const result = await execute({
        sql: `UPDATE deployment_leases_v1 SET owner=NULL,token=NULL,expires_at=0
          WHERE key=? AND digest=? AND owner=? AND token=? AND epoch=?`,
        args: [claim.key, claim.digest, claim.owner, claim.token, claim.epoch],
      });
      return result.rowsAffected === 1;
    },
    close: () => database.close(),
  };
}

function validateIdentity(identity: ApplicationAlchemyLeaseIdentity): void {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(identity.key) || !/^sha256:[a-f0-9]{64}$/u.test(identity.digest)) {
    throw new Error('Invalid atomic lease identity.');
  }
}
function validateRecordKey(key: string): void {
  if (typeof key !== 'string' || !key || key.length > 1024) throw new Error('Invalid deployment record key.');
}
function validateOwner(input: { owner: string; token: string }): void {
  if (!input.owner?.trim() || !input.token?.trim()) throw new Error('Atomic lease owner and token are required.');
}
function validateClaim(claim: ApplicationAtomicLeaseClaim): void {
  validateIdentity(claim);
  validateOwner(claim);
  if (!Number.isSafeInteger(claim.epoch) || claim.epoch < 1) throw new Error('Invalid atomic lease epoch.');
}
function expiresAt(now: number, ttlMs: number): number {
  if (!Number.isSafeInteger(now) || now < 0 || !Number.isSafeInteger(ttlMs) || ttlMs < 1
    || !Number.isSafeInteger(now + ttlMs)) throw new Error('Invalid atomic lease time bounds.');
  return now + ttlMs;
}

function isBusyFailure(cause: unknown): boolean {
  for (let current = cause, depth = 0; current && typeof current === 'object' && depth < 4; depth += 1) {
    if (Reflect.get(current, 'code') === 'SQLITE_BUSY') return true;
    current = Reflect.get(current, 'cause');
  }
  return false;
}
