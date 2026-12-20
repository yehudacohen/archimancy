import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { openApplicationAtomicLeaseStore } from './atomic-lease-store.js';
import type { ApplicationAlchemyLeaseOptions } from './lease.js';
import { type ApplicationAlchemyOperationalIdentity, applicationAlchemyOperationalIdentity } from './operational-identity.js';

export interface ApplicationAlchemyBorrowedOperationalLease {
  readonly identity: ApplicationAlchemyOperationalIdentity;
  readonly owner: string;
  readonly token: string;
  readonly acquiredAt: string;
  readonly epoch: number;
  /** Native owner loss notification only; cancellation never proves effects have joined. */
  readonly authorityLost?: AbortSignal;
  assertCurrent(): Promise<void>;
  heartbeat(): Promise<void>;
  readRecord(key: string): Promise<{ revision: number; value: unknown } | undefined>;
  listRecordKeys(prefix: string): Promise<readonly string[]>;
  commitRecord(input: { key: string; expectedRevision: number; value: unknown; requireEmptyDeployment?: boolean }): Promise<number>;
}

export interface ApplicationAlchemyOperationalLease extends ApplicationAlchemyBorrowedOperationalLease {
  release(): Promise<void>;
}

/** @internal Fresh operational authority; retained state needs an explicit migration. */
export async function acquireApplicationAlchemyOperationalLease(
  root: string,
  identity: ApplicationAlchemyOperationalIdentity,
  options: ApplicationAlchemyLeaseOptions,
): Promise<ApplicationAlchemyOperationalLease> {
  const canonical = applicationAlchemyOperationalIdentity(identity);
  if (identity.version !== canonical.version || identity.key !== canonical.key
    || identity.digest !== canonical.digest || identity.canonical !== canonical.canonical) {
    throw new Error('Operational lease identity does not match its canonical application/name.');
  }
  const ttlMs = duration(options.ttlMs ?? 30_000);
  const timeoutMs = duration(options.acquireTimeoutMs ?? 10_000);
  const retryMs = duration(options.retryIntervalMs ?? 100);
  if (!options.owner.trim()) throw new Error('Operational lease owner is required.');
  const now = options.now ?? Date.now;
  const token = randomUUID();
  const store = await openApplicationAtomicLeaseStore(join(root, 'operational-leases-v1'));
  const deadline = performance.now() + timeoutMs;
  try {
    do {
      const acquiredAt = now();
      const claim = await store.acquire({ ...canonical, owner: options.owner, token, now: acquiredAt, ttlMs });
      if (claim) {
        let released = false;
        let retiring = false;
        let pendingHeartbeat: Promise<void> | undefined;
        let retirement: Promise<void> | undefined;
        const lost = () => new Error(`Operational lease ${canonical.key} expired or ownership was lost.`);
        return {
          identity: canonical, owner: options.owner, token,
          epoch: claim.epoch, acquiredAt: new Date(acquiredAt).toISOString(),
          async listRecordKeys(prefix) {
            if (released) throw lost();
            return store.listRecordKeys(canonical, prefix);
          },
          async readRecord(key) {
            if (released) throw lost();
            return store.readRecord(canonical, key);
          },
          async commitRecord(input) {
            if (released || retiring) throw lost();
            const revision = await store.commitRecord(claim, { ...input, now: now() });
            if (revision === undefined) throw new Error('Deployment record revision changed or lease authority was lost.');
            return revision;
          },
          async assertCurrent() {
            if (released || retiring) throw lost();
            const current = await store.isCurrent(claim, now());
            if (released || retiring || !current) throw lost();
          },
          heartbeat() {
            if (retiring || released) return Promise.reject(lost());
            if (pendingHeartbeat) return pendingHeartbeat;
            pendingHeartbeat = Promise.resolve().then(async () => {
              if (!await store.renew(claim, now(), ttlMs)) throw lost();
            }).finally(() => { pendingHeartbeat = undefined; });
            return pendingHeartbeat;
          },
          release() {
            if (retirement) return retirement;
            retiring = true;
            retirement = (async () => {
              const failures: unknown[] = [];
              try { await pendingHeartbeat; } catch (cause) { failures.push(cause); }
              try {
                if (!await store.release(claim)) throw lost();
              } catch (cause) {
                if (!failures.some(existing => Object.is(existing, cause))) failures.push(cause);
              } finally {
                released = true;
                try { store.close(); } catch (cause) {
                  if (!failures.some(existing => Object.is(existing, cause))) failures.push(cause);
                }
              }
              if (failures.length === 1) throw failures[0];
              if (failures.length > 1) throw new AggregateError(failures,
                'Operational lease renewal and retirement failed.', { cause: failures[0] });
            })();
            return retirement;
          },
        };
      }
      if (performance.now() + retryMs >= deadline) break;
      await new Promise(resolve => setTimeout(resolve, retryMs));
    } while (performance.now() < deadline);
    throw new Error(`Operational deployment ${canonical.key} is locked; acquisition timed out.`);
  } catch (cause) { store.close(); throw cause; }
}

function duration(value: number): number {
  if (!Number.isSafeInteger(value) || value < 1) throw new Error('Operational lease durations must be positive safe integers.');
  return value;
}
