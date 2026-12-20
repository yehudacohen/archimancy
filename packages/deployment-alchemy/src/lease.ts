import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import {
  appendFile,
  mkdir,
  open,
  readFile,
  rename,
  rm,
  writeFile,
} from "node:fs/promises";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import type { ApplicationAlchemyStackIdentity } from "./identity.js";

export interface ApplicationAlchemyLeaseOptions {
  readonly owner: string;
  readonly ttlMs?: number;
  readonly acquireTimeoutMs?: number;
  readonly retryIntervalMs?: number;
  readonly now?: () => number;
}

/** The lock protocol needs state identity, not provider-selection vocabulary. */
export interface ApplicationAlchemyLeaseIdentity {
  readonly key: string;
  readonly digest: string;
}

export interface ApplicationAlchemyLease<TIdentity extends ApplicationAlchemyLeaseIdentity = ApplicationAlchemyStackIdentity> {
  readonly identity: TIdentity;
  readonly owner: string;
  readonly token: string;
  readonly acquiredAt: string;
  /** Present on epoch-backed stores; checks current authority without extending it. */
  readonly assertCurrent?: () => Promise<void>;
  heartbeat(): Promise<void>;
  release(): Promise<void>;
}

/** The process that acquired a lease, so a release can check that it has exited. */
export interface ApplicationAlchemyLeaseHolder {
  readonly host: string;
  readonly pid: number;
}

interface PersistedLease {
  readonly version: 1;
  readonly stackKey: string;
  readonly identityDigest: string;
  readonly owner: string;
  readonly token: string;
  readonly acquiredAt: string;
  readonly expiresAt: string;
  readonly holder?: ApplicationAlchemyLeaseHolder;
}

/**
 * A lease expiry bounds how long its owner may make new writes. It is not
 * evidence that already-started provider work has physically retired. This
 * companion record belongs to the same lease lifecycle and is removed only by
 * the owner after its operation settles. An expired lease with a retained
 * in-flight record therefore fails closed instead of admitting a second writer.
 */
interface PersistedLeaseInFlight {
  readonly version: 1;
  readonly stackKey: string;
  readonly identityDigest: string;
  readonly owner: string;
  readonly token: string;
  readonly acquiredAt: string;
  readonly holder?: ApplicationAlchemyLeaseHolder;
}

const issuedApplicationAlchemyLeases = new WeakSet<object>();

export async function acquireApplicationAlchemyLease<TIdentity extends ApplicationAlchemyLeaseIdentity>(
  root: string,
  identity: TIdentity,
  options: ApplicationAlchemyLeaseOptions,
): Promise<ApplicationAlchemyLease<TIdentity>> {
  if (!/^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(identity.key)
    || !/^sha256:[a-f0-9]{64}$/u.test(identity.digest)) {
    throw new Error('Alchemy lease requires a path-safe state key and full identity digest.');
  }
  if (!options.owner.trim()) throw new Error("Alchemy lease owner must be non-empty.");
  const ttlMs = positiveDuration(options.ttlMs ?? 30_000, "lease ttl");
  const acquireTimeoutMs = positiveDuration(
    options.acquireTimeoutMs ?? 10_000,
    "lease acquisition timeout",
  );
  const retryIntervalMs = positiveDuration(
    options.retryIntervalMs ?? 100,
    "lease retry interval",
  );
  const now = options.now ?? Date.now;
  const path = join(root, "leases", `${identity.key}.json`);
  const inFlightPath = `${path}.inflight`;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const startedAt = now();
  let blockingLease: PersistedLease | undefined;
  while (now() - startedAt <= acquireTimeoutMs) {
    const inFlight = await readLeaseInFlight(inFlightPath);
    if (inFlight) {
      assertLeaseInFlightIdentity(inFlightPath, inFlight, identity);
      const fencedLease = await readLease(path);
      if (fencedLease && (fencedLease.stackKey !== identity.key
        || fencedLease.identityDigest !== identity.digest
        || fencedLease.token !== inFlight.token
        || fencedLease.owner !== inFlight.owner
        || fencedLease.acquiredAt !== inFlight.acquiredAt)) {
        throw new Error(`Alchemy lease ${path} is corrupt.`);
      }
      throw new Error(
        `Alchemy Stack ${identity.key} is locked by ${inFlight.owner} with unresolved in-flight work since ${inFlight.acquiredAt}. `
        + "If that process has exited, release its lease with the lease release command, which checks first.",
      );
    }
    const token = randomUUID();
    const acquiredAt = new Date(now()).toISOString();
    const persisted: PersistedLease = {
      version: 1,
      stackKey: identity.key,
      identityDigest: identity.digest,
      owner: options.owner,
      token,
      acquiredAt,
      expiresAt: new Date(now() + ttlMs).toISOString(),
      holder: { host: hostname(), pid: process.pid },
    };
    try {
      const handle = await open(path, "wx", 0o600);
      try {
        await handle.writeFile(JSON.stringify(persisted));
        await handle.sync();
      } finally {
        await handle.close();
      }
      try {
        await createLeaseInFlight(inFlightPath, persisted);
      } catch (cause) {
        await removeLeaseIfOwned(path, persisted);
        throw cause;
      }
      return leaseHandle(path, inFlightPath, identity, persisted, ttlMs, now);
    } catch (cause) {
      if (errorCode(cause) !== "EEXIST") throw cause;
    }
    const current = await readLease(path);
    if (
      current &&
      current.stackKey === identity.key &&
      current.identityDigest !== identity.digest
    ) {
      throw new Error(
        `Alchemy lease ${identity.key} belongs to a different full deployment identity.`,
      );
    }
    if (current && Date.parse(current.expiresAt) > now()) {
      blockingLease = current;
      if (now() - startedAt + retryIntervalMs >= acquireTimeoutMs) {
        throw new Error(
          `Alchemy Stack ${identity.key} is locked by ${current.owner} until ${current.expiresAt}.`,
        );
      }
      await delay(retryIntervalMs);
      continue;
    }
    if (current) {
      // Older persisted records have no companion fence. Expiry alone still
      // cannot prove that their provider work retired, so upgrading must not
      // turn missing provenance into permission for a new writer.
      throw new Error(
        `Alchemy Stack ${identity.key} has expired retained authority owned by ${current.owner}; physical retirement is unproven.`,
      );
    }
  }
  if (blockingLease) {
    throw new Error(
      `Alchemy Stack ${identity.key} is locked by ${blockingLease.owner} until ${blockingLease.expiresAt}.`,
    );
  }
  throw new Error(`Timed out acquiring Alchemy Stack lease ${identity.key}.`);
}

function leaseHandle<TIdentity extends ApplicationAlchemyLeaseIdentity>(
  path: string,
  inFlightPath: string,
  identity: TIdentity,
  persisted: PersistedLease,
  ttlMs: number,
  now: () => number,
): ApplicationAlchemyLease<TIdentity> {
  let released = false;
  let pending: Promise<void> = Promise.resolve();
  const serialize = <T>(operation: () => Promise<T>): Promise<T> => {
    const result = pending.then(operation);
    pending = result.then(() => undefined, () => undefined);
    return result;
  };
  const lease: ApplicationAlchemyLease<TIdentity> = {
    identity,
    owner: persisted.owner,
    token: persisted.token,
    acquiredAt: persisted.acquiredAt,
    async assertCurrent() {
      return serialize(async () => {
        if (released) throw new Error(`Alchemy Stack lease ${identity.key} is released.`);
        await requiredOwnedLeaseInFlight(inFlightPath, persisted);
        const current = await requiredOwnedLease(path, persisted);
        if (Date.parse(current.expiresAt) <= now()) {
          throw new Error(`Alchemy Stack lease ${identity.key} expired; acquire new authority before continuing.`);
        }
      });
    },
    async heartbeat() {
      return serialize(async () => {
        if (released) throw new Error(`Alchemy Stack lease ${identity.key} is released.`);
        await requiredOwnedLeaseInFlight(inFlightPath, persisted);
        const current = await requiredOwnedLease(path, persisted);
        const renewedAt = now();
        if (Date.parse(current.expiresAt) <= renewedAt) {
          throw new Error(`Alchemy Stack lease ${identity.key} expired; acquire new authority before continuing.`);
        }
        await atomicWriteLease(path, {
          ...current,
          expiresAt: new Date(renewedAt + ttlMs).toISOString(),
        });
      });
    },
    async release() {
      return serialize(async () => {
        if (released) return;
        await requiredOwnedLeaseInFlight(inFlightPath, persisted);
        const current = await readLease(path);
        if (current) {
          assertOwnedLease(current, persisted);
          await rm(path, { force: true });
        }
        // Remove the fence last: a concurrent acquirer must continue to fail
        // closed throughout retirement, including if lease-file removal succeeds
        // but this cleanup is interrupted.
        await requiredOwnedLeaseInFlight(inFlightPath, persisted);
        await rm(inFlightPath, { force: true });
        released = true;
      });
    },
  };
  return registerIssuedApplicationAlchemyLease(lease);
}

/** @internal Records a lease a framework lease provider issued (the local file lease or the shared object-store
 * lock), so effect boundaries accept it and still reject caller-shaped objects. */
export function registerIssuedApplicationAlchemyLease<T extends object>(lease: T): T {
  issuedApplicationAlchemyLeases.add(lease);
  return lease;
}

/** @internal Rejects caller-shaped no-op lease objects at selected effect boundaries. */
export function assertApplicationAlchemyLeaseIssued(
  lease: ApplicationAlchemyLease<ApplicationAlchemyLeaseIdentity>,
): void {
  if (!issuedApplicationAlchemyLeases.has(lease)) {
    throw new Error('POSTGRES_RETAINED_MIGRATION_ISSUED_LEASE_REQUIRED');
  }
}

async function requiredOwnedLease(
  path: string,
  expected: PersistedLease,
): Promise<PersistedLease> {
  const current = await readLease(path);
  if (!current) throw new Error(`Alchemy Stack lease ${expected.stackKey} ownership was lost.`);
  assertOwnedLease(current, expected);
  return current;
}

function assertOwnedLease(current: PersistedLease, expected: PersistedLease): void {
  if (current.token !== expected.token || current.owner !== expected.owner
    || current.stackKey !== expected.stackKey || current.identityDigest !== expected.identityDigest) {
    throw new Error(`Alchemy Stack lease ${expected.stackKey} ownership was lost.`);
  }
}

async function requiredOwnedLeaseInFlight(
  path: string,
  expected: PersistedLease,
): Promise<PersistedLeaseInFlight> {
  const current = await readLeaseInFlight(path);
  if (!current || current.token !== expected.token || current.owner !== expected.owner
    || current.stackKey !== expected.stackKey || current.identityDigest !== expected.identityDigest
    || current.acquiredAt !== expected.acquiredAt) {
    throw new Error(`Alchemy Stack lease ${expected.stackKey} in-flight ownership was lost.`);
  }
  return current;
}

async function readLease(path: string): Promise<PersistedLease | undefined> {
  try {
    const value: unknown = JSON.parse(await readFile(path, "utf8"));
    if (
      !value ||
      typeof value !== "object" ||
      Reflect.get(value, "version") !== 1 ||
      typeof Reflect.get(value, "stackKey") !== "string" ||
      typeof Reflect.get(value, "identityDigest") !== "string" ||
      typeof Reflect.get(value, "owner") !== "string" ||
      typeof Reflect.get(value, "token") !== "string" ||
      typeof Reflect.get(value, "acquiredAt") !== "string" ||
      typeof Reflect.get(value, "expiresAt") !== "string"
    ) {
      throw new Error(`Alchemy lease ${path} is corrupt.`);
    }
    if (!validHolder(Reflect.get(value, "holder"))) throw new Error(`Alchemy lease ${path} is corrupt.`);
    const acquiredAt = Date.parse(String(Reflect.get(value, 'acquiredAt')));
    const expiresAt = Date.parse(String(Reflect.get(value, 'expiresAt')));
    if (!Number.isFinite(acquiredAt) || !Number.isFinite(expiresAt) || expiresAt <= acquiredAt) {
      throw new Error(`Alchemy lease ${path} is corrupt.`);
    }
    // typecast: the exhaustive persisted lease checks above establish the exact wire shape.
    return value as unknown as PersistedLease;
  } catch (cause) {
    if (errorCode(cause) === "ENOENT") return undefined;
    throw cause;
  }
}

async function createLeaseInFlight(path: string, lease: PersistedLease): Promise<void> {
  const persisted: PersistedLeaseInFlight = {
    version: 1,
    stackKey: lease.stackKey,
    identityDigest: lease.identityDigest,
    owner: lease.owner,
    token: lease.token,
    acquiredAt: lease.acquiredAt,
    ...(lease.holder ? { holder: lease.holder } : {}),
  };
  const handle = await open(path, "wx", 0o600);
  try {
    await handle.writeFile(JSON.stringify(persisted));
    await handle.sync();
  } finally {
    await handle.close();
  }
}

async function readLeaseInFlight(path: string): Promise<PersistedLeaseInFlight | undefined> {
  try {
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    let value: unknown;
    try {
      const metadata = await handle.stat();
      if (!metadata.isFile() || metadata.size > 8192) {
        throw new Error(`Alchemy lease in-flight fence ${path} is corrupt.`);
      }
      value = JSON.parse(await handle.readFile("utf8"));
    } finally {
      await handle.close();
    }
    if (
      !value || typeof value !== "object" || Reflect.get(value, "version") !== 1
      || typeof Reflect.get(value, "stackKey") !== "string"
      || typeof Reflect.get(value, "identityDigest") !== "string"
      || typeof Reflect.get(value, "owner") !== "string"
      || typeof Reflect.get(value, "token") !== "string"
      || typeof Reflect.get(value, "acquiredAt") !== "string"
      || !Number.isFinite(Date.parse(String(Reflect.get(value, "acquiredAt"))))
      || !validHolder(Reflect.get(value, "holder"))
    ) {
      throw new Error(`Alchemy lease in-flight fence ${path} is corrupt.`);
    }
    // typecast: exhaustive wire-field and timestamp checks establish this fence.
    return value as PersistedLeaseInFlight;
  } catch (cause) {
    if (errorCode(cause) === "ENOENT") return undefined;
    if (errorCode(cause) === "ELOOP") {
      throw new Error(`Alchemy lease in-flight fence ${path} is corrupt.`);
    }
    throw cause;
  }
}

function assertLeaseInFlightIdentity(
  path: string,
  inFlight: PersistedLeaseInFlight,
  identity: ApplicationAlchemyLeaseIdentity,
): void {
  if (inFlight.stackKey !== identity.key || inFlight.identityDigest !== identity.digest) {
    throw new Error(`Alchemy lease in-flight fence ${path} belongs to a different full deployment identity.`);
  }
}

async function removeLeaseIfOwned(path: string, expected: PersistedLease): Promise<void> {
  const current = await readLease(path);
  if (!current) return;
  assertOwnedLease(current, expected);
  await rm(path, { force: true });
}

async function atomicWriteLease(path: string, lease: PersistedLease): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`;
  await writeFile(temporary, JSON.stringify(lease), { mode: 0o600 });
  await rename(temporary, path);
}

function validHolder(value: unknown): boolean {
  if (value === undefined) return true;
  return !!value && typeof value === "object"
    && typeof Reflect.get(value, "host") === "string" && String(Reflect.get(value, "host")).length > 0
    && Number.isSafeInteger(Reflect.get(value, "pid")) && Number(Reflect.get(value, "pid")) > 0;
}

export interface ApplicationAlchemyLeaseReleaseOptions {
  /** Whether a process id is running on this host; defaults to a signal-0 probe. */
  readonly isRunning?: (pid: number) => boolean;
  /** This host's name; defaults to the OS hostname. */
  readonly host?: string;
  readonly now?: () => number;
}

export type ApplicationAlchemyLeaseRelease =
  | { readonly status: "free" }
  | { readonly status: "released"; readonly owner: string; readonly holder: ApplicationAlchemyLeaseHolder; readonly acquiredAt: string; readonly record: string };

/**
 * Releases the lease of a holder that has exited, for example an apply that
 * was interrupted before it could release. It refuses unless the lease and
 * its in-flight fence name a holder process on this host and that process is
 * no longer running; a lease from another host, one with no recorded holder,
 * or one whose holder still runs is left in place. The release is appended to
 * `<key>.releases.jsonl` beside the lease before the files are removed, the
 * fence last, as in an owner's own release.
 */
export async function releaseApplicationAlchemyLeaseOfExitedHolder(
  root: string,
  identity: ApplicationAlchemyLeaseIdentity,
  options: ApplicationAlchemyLeaseReleaseOptions = {},
): Promise<ApplicationAlchemyLeaseRelease> {
  const path = join(root, "leases", `${identity.key}.json`);
  const inFlightPath = `${path}.inflight`;
  const inFlight = await readLeaseInFlight(inFlightPath);
  const lease = await readLease(path);
  if (!inFlight && !lease) return { status: "free" };
  if (inFlight) assertLeaseInFlightIdentity(inFlightPath, inFlight, identity);
  if (lease && (lease.stackKey !== identity.key || lease.identityDigest !== identity.digest)) {
    throw new Error(`Alchemy lease ${path} belongs to a different full deployment identity. Nothing was released.`);
  }
  if (inFlight && lease && (lease.token !== inFlight.token || lease.owner !== inFlight.owner || lease.acquiredAt !== inFlight.acquiredAt)) {
    throw new Error(`Alchemy lease ${path} is corrupt. Nothing was released.`);
  }
  const held = inFlight ?? lease;
  if (!held) return { status: "free" };
  const holder = held.holder;
  if (!holder) {
    throw new Error(`LEASE_HOLDER_UNKNOWN: Alchemy Stack ${identity.key} is held by ${held.owner}, whose lease records no holder process, so its exit cannot be checked. Nothing was released.`);
  }
  const host = options.host ?? hostname();
  if (holder.host !== host) {
    throw new Error(`LEASE_HOLDER_ON_OTHER_HOST: Alchemy Stack ${identity.key} is held by process ${holder.pid} on ${holder.host}, not on ${host}; its exit cannot be checked from here. Nothing was released.`);
  }
  if (holder.pid === process.pid || (options.isRunning ?? processRunning)(holder.pid)) {
    throw new Error(`LEASE_HOLDER_RUNNING: Alchemy Stack ${identity.key} is held by process ${holder.pid}, which is still running. Nothing was released.`);
  }
  const record = join(root, "leases", `${identity.key}.releases.jsonl`);
  await appendFile(record, `${JSON.stringify({
    releasedAt: new Date((options.now ?? Date.now)()).toISOString(),
    stackKey: identity.key,
    owner: held.owner,
    token: held.token,
    acquiredAt: held.acquiredAt,
    holder,
    reason: "holder process is not running",
  })}\n`, { mode: 0o600 });
  if (lease) await removeLeaseIfOwned(path, lease);
  const fence = await readLeaseInFlight(inFlightPath);
  if (fence) {
    if (fence.token !== held.token) throw new Error(`Alchemy lease ${path} changed during release. The lease file was released; the in-flight fence was left.`);
    await rm(inFlightPath, { force: true });
  }
  return { status: "released", owner: held.owner, holder, acquiredAt: held.acquiredAt, record };
}

function processRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (cause) {
    // EPERM: the process exists but belongs to another user.
    return errorCode(cause) !== "ESRCH";
  }
}

function positiveDuration(value: number, label: string): number {
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new Error(`Alchemy ${label} must be a positive integer.`);
  }
  return value;
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function errorCode(cause: unknown): string | undefined {
  return cause && typeof cause === "object"
    ? String(Reflect.get(cause, "code") ?? "")
    : undefined;
}
