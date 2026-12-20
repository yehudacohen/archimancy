import { applicationAlchemyOperationalIdentity } from './operational-identity.js';
import type { ApplicationAlchemyBorrowedOperationalLease } from './operational-lease.js';

const freshAuthorityRecordKey = 'local-native-operation/v1alpha1';
const borrowedOrigins = new WeakMap<object, object>();
/** @internal Identity equivalence only for snapshots minted by this validated bridge. */
export function sameApplicationLocalBorrowedLeaseOrigin(left: object,
  right: object): boolean {
  const origin = (value: object) => {
    let current = value;
    for (let previous = borrowedOrigins.get(current); previous; previous = borrowedOrigins.get(current)) current = previous;
    return current;
  };
  return origin(left) === origin(right);
}

/** Canonical persisted authority contract shared by the API owner and provider executor. */
export interface ApplicationLocalPostgresFreshAuthorityExpectation {
  readonly operationId: string;
  readonly application: string;
  readonly epoch: number;
  readonly selectedPlanDigest: string;
  readonly implementationIds: readonly string[];
}

export interface ApplicationLocalPostgresFreshAuthority {
  readonly apiVersion: 'archimancy.localNativeOperationAuthority/v1alpha1';
  readonly revision: number;
  readonly operationId: string;
  readonly epoch: number;
  readonly selection: {
    readonly application: string;
    readonly selectedPlanDigest: string;
    readonly members: readonly { readonly implementationId: string }[];
  };
  readonly migration: {
    readonly state: 'fresh-activated';
    readonly observationDigest: string;
    readonly observedAt: string;
  };
  readonly pending: { readonly id: string; readonly epoch: number };
}

/**
 * Capture and validate the exact API-borrowed operational claim before native
 * dispatch. The returned wrapper contains one immutable read of the lease
 * identity and methods, so accessors or Proxies cannot substitute a different
 * authority between admission and provider execution.
 */
export async function assertApplicationLocalPostgresBorrowedFreshAuthority(
  value: unknown,
  expected: ApplicationLocalPostgresFreshAuthorityExpectation,
): Promise<ApplicationAlchemyBorrowedOperationalLease> {
  const lease = borrowedLeaseSnapshot(value);
  const identity = applicationAlchemyOperationalIdentity({
    application: expected.application,
    name: expected.operationId,
  });
  if (lease.epoch !== expected.epoch
    || lease.identity.version !== identity.version
    || lease.identity.application !== identity.application
    || lease.identity.name !== identity.name
    || lease.identity.key !== identity.key
    || lease.identity.digest !== identity.digest
    || lease.identity.canonical !== identity.canonical) {
    throw new Error('LOCAL_POSTGRES_BORROWED_AUTHORITY_INVALID');
  }
  await lease.assertCurrent();
  const stored = await lease.readRecord(freshAuthorityRecordKey);
  if (!stored) throw new Error('LOCAL_POSTGRES_BORROWED_AUTHORITY_INVALID');
  validateApplicationLocalPostgresFreshAuthority(stored.value, stored.revision, expected);
  await lease.assertCurrent();
  return lease;
}

/**
 * Validates the exact API-owned fresh frontier consumed by native PostgreSQL.
 * This is deliberately value-only: it grants no lease and performs no effect.
 */
export function validateApplicationLocalPostgresFreshAuthority(
  value: unknown,
  persistedRevision: number,
  expected: ApplicationLocalPostgresFreshAuthorityExpectation,
): ApplicationLocalPostgresFreshAuthority {
  const candidate = object(value);
  const selection = object(candidate?.selection);
  const migration = object(candidate?.migration);
  const pending = object(candidate?.pending);
  const members = Array.isArray(selection?.members) ? selection.members : [];
  const selectedIds = members.map(member => object(member)?.implementationId)
    .filter((entry): entry is string => typeof entry === 'string' && entry.length > 0);
  const expectedIds = [...new Set(expected.implementationIds)].sort();
  const observedAt = typeof migration?.observedAt === 'string' ? migration.observedAt : '';
  const observationDigest = typeof migration?.observationDigest === 'string'
    ? migration.observationDigest : '';
  if (candidate?.apiVersion !== 'archimancy.localNativeOperationAuthority/v1alpha1'
    || persistedRevision !== 2 || candidate.revision !== 2
    || candidate.operationId !== expected.operationId
    || candidate.epoch !== expected.epoch
    || selection?.application !== expected.application
    || selection.selectedPlanDigest !== expected.selectedPlanDigest
    || selectedIds.length !== members.length
    || JSON.stringify([...new Set(selectedIds)].sort()) !== JSON.stringify(expectedIds)
    || migration?.state !== 'fresh-activated'
    || !/^sha256:[a-f0-9]{64}$/u.test(observationDigest)
    || Number.isNaN(Date.parse(observedAt)) || new Date(observedAt).toISOString() !== observedAt
    || pending?.epoch !== expected.epoch
    || pending.id !== `fresh-activation:${observationDigest.slice(7)}`) {
    throw new Error('LOCAL_POSTGRES_BORROWED_AUTHORITY_INVALID');
  }
  // typecast: every field of the candidate was validated above.
  return candidate as unknown as ApplicationLocalPostgresFreshAuthority;
}

function object(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    // typecast: the guard established a plain object.
    ? value as Record<string, unknown>
    : undefined;
}

function borrowedLeaseSnapshot(value: unknown): ApplicationAlchemyBorrowedOperationalLease {
  const candidate = object(value);
  const identityValue = object(candidate?.identity);
  if (!candidate || !identityValue) throw new Error('LOCAL_POSTGRES_BORROWED_AUTHORITY_INVALID');
  const identity: { readonly [Key in keyof ApplicationAlchemyBorrowedOperationalLease['identity']]: unknown } = Object.freeze({
    version: Reflect.get(identityValue, 'version'),
    application: Reflect.get(identityValue, 'application'),
    name: Reflect.get(identityValue, 'name'),
    key: Reflect.get(identityValue, 'key'),
    digest: Reflect.get(identityValue, 'digest'),
    canonical: Reflect.get(identityValue, 'canonical'),
  });
  const owner: unknown = Reflect.get(candidate, 'owner');
  const token: unknown = Reflect.get(candidate, 'token');
  const acquiredAt: unknown = Reflect.get(candidate, 'acquiredAt');
  const epoch: unknown = Reflect.get(candidate, 'epoch');
  const authorityLost: unknown = Reflect.get(candidate, 'authorityLost');
  const assertCurrent: unknown = Reflect.get(candidate, 'assertCurrent');
  const heartbeat: unknown = Reflect.get(candidate, 'heartbeat');
  const readRecord: unknown = Reflect.get(candidate, 'readRecord');
  const listRecordKeys: unknown = Reflect.get(candidate, 'listRecordKeys');
  const commitRecord: unknown = Reflect.get(candidate, 'commitRecord');
  if (identity.version !== 'archimancy.operationalIdentity/v1alpha1'
    || typeof identity.application !== 'string' || typeof identity.name !== 'string'
    || typeof identity.key !== 'string' || typeof identity.digest !== 'string'
    || typeof identity.canonical !== 'string' || typeof owner !== 'string' || !owner
    || typeof token !== 'string' || !token || typeof acquiredAt !== 'string'
    || typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch < 1
    || typeof assertCurrent !== 'function' || typeof heartbeat !== 'function'
    || typeof readRecord !== 'function' || typeof listRecordKeys !== 'function'
    || typeof commitRecord !== 'function'
    || (authorityLost !== undefined && !(authorityLost instanceof AbortSignal))) {
    throw new Error('LOCAL_POSTGRES_BORROWED_AUTHORITY_INVALID');
  }
  const receiver = value;
  const capturedIdentity: ApplicationAlchemyBorrowedOperationalLease['identity'] = Object.freeze({
    version: identity.version,
    application: identity.application,
    name: identity.name,
    key: identity.key,
    digest: identity.digest,
    canonical: identity.canonical,
  });
  const snapshot = Object.freeze({
    identity: capturedIdentity,
    owner,
    token,
    acquiredAt,
    epoch,
    ...(authorityLost === undefined ? {} : { authorityLost }),
    assertCurrent: () => Reflect.apply(assertCurrent, receiver, []),
    heartbeat: () => Reflect.apply(heartbeat, receiver, []),
    readRecord: (key: string) => Reflect.apply(readRecord, receiver, [key]),
    listRecordKeys: (prefix: string) => Reflect.apply(listRecordKeys, receiver, [prefix]),
    commitRecord: (input: Parameters<ApplicationAlchemyBorrowedOperationalLease['commitRecord']>[0]) =>
      Reflect.apply(commitRecord, receiver, [input]),
  });
  borrowedOrigins.set(snapshot, candidate);
  return snapshot;
}
