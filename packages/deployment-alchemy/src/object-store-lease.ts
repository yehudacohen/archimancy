import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { type ApplicationAlchemyLease, type ApplicationAlchemyLeaseIdentity, registerIssuedApplicationAlchemyLease } from "./lease.js";
import type { ApplicationObjectStore } from "./object-store.js";

/** Who holds a writer lock, as its record says. */
export interface ApplicationStateLockHolder {
  readonly owner: string;
  readonly host: string;
  readonly pid: number;
  readonly acquiredAt: string;
  readonly expiresAt: string;
}

/**
 * Another writer holds the lock. `stale` means its lease has run out: the
 * holder has not renewed it, so it has probably exited, but that is not proof
 * and the lock is never taken silently; `--break-lock <owner>` does it.
 */
export class ApplicationStateLockHeldError extends Error {
  readonly code = "APPLICATION_STATE_LOCK_HELD";
  constructor(readonly key: string, readonly holder: ApplicationStateLockHolder, readonly stale: boolean, readonly ageMs: number) {
    const age = `${Math.max(0, Math.round(ageMs / 1000))}s`;
    super(stale
      ? `State lock ${key} is stale: ${holder.owner} on ${holder.host} (pid ${holder.pid}) took it ${holder.acquiredAt} and its lease ran out ${holder.expiresAt} (${age} ago). `
        + `If that apply is dead, rerun with --break-lock ${holder.owner} to take the lock. Nothing was changed.`
      : `State lock ${key} is held by ${holder.owner} on ${holder.host} (pid ${holder.pid}) since ${holder.acquiredAt}; its lease runs until ${holder.expiresAt}. `
        + "Wait for that apply to finish. Nothing was changed.");
  }
}

interface LockRecord extends ApplicationStateLockHolder {
  readonly version: 1;
  readonly stackKey: string;
  readonly identityDigest: string;
  readonly token: string;
  /** Set once the owner released the lock; the next writer may take it without a break. */
  readonly releasedAt?: string;
  /** Set when this record replaced another holder's through an explicit break. */
  readonly broke?: ApplicationStateLockHolder & { readonly at: string };
}

export interface ApplicationObjectStoreLeaseOptions {
  readonly owner: string;
  readonly ttlMs: number;
  readonly now?: () => number;
  /** Take the lock from the holder named here, even if its lease is current. The name must match the record. */
  readonly breakLock?: { readonly owner: string };
  readonly report?: (line: string) => void;
}

/**
 * A writer lock in an object store: one object per identity, created with a
 * conditional put and renewed, released and broken only with a matching
 * version. Of two hosts racing, exactly one wins; the other reads who holds it.
 */
export async function acquireApplicationObjectStoreLease<TIdentity extends ApplicationAlchemyLeaseIdentity>(
  store: ApplicationObjectStore,
  key: string,
  identity: TIdentity,
  options: ApplicationObjectStoreLeaseOptions,
): Promise<ApplicationAlchemyLease<TIdentity>> {
  if (!options.owner.trim()) throw new Error("State lock owner must be non-empty.");
  if (!Number.isFinite(options.ttlMs) || options.ttlMs <= 0) throw new Error("State lock ttl must be positive.");
  const now = options.now ?? Date.now;
  const token = randomUUID();
  const acquiredAt = now();
  const record = (extra: Partial<LockRecord> = {}): LockRecord => ({
    version: 1,
    stackKey: identity.key,
    identityDigest: identity.digest,
    owner: options.owner,
    token,
    host: hostname(),
    pid: process.pid,
    acquiredAt: new Date(acquiredAt).toISOString(),
    expiresAt: new Date(now() + options.ttlMs).toISOString(),
    ...extra,
  });
  let current: { version: string; record: LockRecord } | undefined;
  for (let attempt = 0; attempt < 5 && !current; attempt++) {
    const existing = await store.get(key);
    if (!existing) {
      const next = record();
      const written = await store.put(key, JSON.stringify(next), { absent: true });
      if (written) current = { version: written.version, record: next };
      continue;
    }
    const held = parseRecord(key, existing.text, identity);
    if (held.releasedAt) {
      const next = record();
      const written = await store.put(key, JSON.stringify(next), { version: existing.version });
      if (written) current = { version: written.version, record: next };
      continue;
    }
    const stale = Date.parse(held.expiresAt) <= now();
    if (options.breakLock) {
      if (held.owner !== options.breakLock.owner) {
        throw new Error(`State lock ${key} is held by ${held.owner}, not ${options.breakLock.owner}; --break-lock must name the holder. Nothing was changed.`);
      }
      const next = record({ broke: { owner: held.owner, host: held.host, pid: held.pid, acquiredAt: held.acquiredAt, expiresAt: held.expiresAt, at: new Date(now()).toISOString() } });
      const written = await store.put(key, JSON.stringify(next), { version: existing.version });
      if (written) {
        options.report?.(`Broke the state lock held by ${held.owner} on ${held.host} (pid ${held.pid}); it ${stale ? "had run out" : "was still current"} at ${held.expiresAt}.`);
        current = { version: written.version, record: next };
      }
      continue;
    }
    throw new ApplicationStateLockHeldError(key, held, stale, now() - Date.parse(stale ? held.expiresAt : held.acquiredAt));
  }
  if (!current) throw new Error(`State lock ${key} changed while it was being acquired; retry.`);
  const held = current;
  const lost = (why: string) => new Error(`State lock ${key} was lost: ${why}. Another writer may now hold it; stop and rerun.`);
  return registerIssuedApplicationAlchemyLease({
    identity,
    owner: options.owner,
    token,
    acquiredAt: held.record.acquiredAt,
    assertCurrent: async () => {
      const latest = await store.get(key);
      if (!latest || latest.version !== held.version) throw lost("it was replaced or removed");
      if (now() >= Date.parse(held.record.expiresAt)) throw lost("its lease ran out before it was renewed");
    },
    heartbeat: async () => {
      if (now() >= Date.parse(held.record.expiresAt)) throw lost("its lease ran out before it was renewed");
      const renewed = record({ acquiredAt: held.record.acquiredAt, ...(held.record.broke ? { broke: held.record.broke } : {}) });
      const written = await store.put(key, JSON.stringify(renewed), { version: held.version });
      if (!written) throw lost("it was replaced or removed");
      held.version = written.version;
      held.record = renewed;
    },
    release: async () => {
      const released: LockRecord = { ...held.record, expiresAt: new Date(now()).toISOString(), releasedAt: new Date(now()).toISOString() };
      const written = await store.put(key, JSON.stringify(released), { version: held.version });
      if (!written) throw lost("it was replaced before it could be released");
      held.version = written.version;
    },
  });
}

function parseRecord(key: string, text: string, identity: ApplicationAlchemyLeaseIdentity): LockRecord {
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw new Error(`State lock ${key} is not valid JSON; inspect it and remove it by hand if it is garbage.`); }
  const field = (name: string) => (value && typeof value === "object" ? Reflect.get(value, name) : undefined);
  if (field("version") !== 1 || typeof field("owner") !== "string" || typeof field("host") !== "string" || typeof field("pid") !== "number"
    || typeof field("acquiredAt") !== "string" || typeof field("expiresAt") !== "string" || typeof field("token") !== "string"
    || Number.isNaN(Date.parse(String(field("expiresAt"))))) {
    throw new Error(`State lock ${key} is corrupt; inspect it and remove it by hand if it is garbage.`);
  }
  if (field("stackKey") !== identity.key || field("identityDigest") !== identity.digest) {
    throw new Error(`State lock ${key} belongs to a different deployment identity.`);
  }
  // typecast: the fields above are checked; the optional ones are only read back for reporting.
  return value as LockRecord;
}
