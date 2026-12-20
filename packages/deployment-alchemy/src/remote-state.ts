import { acquireApplicationObjectStoreLease } from "./object-store-lease.js";
import { type ApplicationObjectStore, applicationObjectStoreStateStorage } from "./object-store.js";
import type { ApplicationAlchemyLease, ApplicationAlchemyLeaseIdentity } from "./lease.js";
import type { ApplicationAlchemyStateStorage } from "./state-storage.js";

/** Supplies the writer lease of a deployment whose state is not on this host's disk. */
export interface ApplicationAlchemyLeaseProvider {
  acquire<TIdentity extends ApplicationAlchemyLeaseIdentity>(
    identity: TIdentity,
    options: { readonly owner: string; readonly ttlMs: number },
  ): Promise<ApplicationAlchemyLease<TIdentity>>;
}

/**
 * Alchemy state that lives outside this host, with the writer lock that makes
 * it safe to apply from more than one: state, stack identity claim and lease
 * all share one root, so a second host sees what the first one did.
 */
export interface ApplicationAlchemyRemoteState {
  /** Where it lives, for messages, for example `s3://bucket/prefix`. */
  readonly description: string;
  readonly storage: ApplicationAlchemyStateStorage;
  readonly leaseProvider: ApplicationAlchemyLeaseProvider;
}

export interface ApplicationObjectStoreRemoteStateOptions {
  readonly store: ApplicationObjectStore;
  /** The key prefix of this deployment's state root: one per product and environment. */
  readonly prefix: string;
  readonly description?: string;
  /** Take the lock from this named holder instead of refusing. */
  readonly breakLock?: { readonly owner: string };
  readonly now?: () => number;
  readonly report?: (line: string) => void;
}

export function applicationObjectStoreRemoteState(options: ApplicationObjectStoreRemoteStateOptions): ApplicationAlchemyRemoteState {
  const storage = applicationObjectStoreStateStorage(options.store, options.prefix);
  return {
    description: options.description ?? options.prefix,
    storage,
    leaseProvider: {
      acquire: (identity, lease) => acquireApplicationObjectStoreLease(options.store, `${storage.root}/leases/${identity.key}.json`, identity, {
        ...lease,
        ...(options.breakLock ? { breakLock: options.breakLock } : {}),
        ...(options.now ? { now: options.now } : {}),
        ...(options.report ? { report: options.report } : {}),
      }),
    },
  };
}
