import { applicationReaggregateFailure } from '@archimancy/deployment-alchemy/operation-failure';
import { createLocalNativeClaimKeeper } from './local-native-claim-keeper.js';
import { canonicalJsonV1String, canonicalJsonCompatibleV1Policy } from '@archimancy/core';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { openApplicationAtomicLeaseStore } from '@archimancy/deployment-alchemy/atomic-lease-store';
import { applicationAlchemyOperationalIdentity } from '@archimancy/deployment-alchemy/operational-identity';
import { type LocalNativeOperationState, type LocalNativeOperationStore, type LocalNativeOperationClaim,
  validateLocalNativeApplicationExecution } from './local-native-operation-authority.js';

const recordKey = 'local-native-operation/v1alpha1';
const recordDigest = (value: unknown) => `sha256:${createHash('sha256').update(
  canonicalJsonV1String(value, canonicalJsonCompatibleV1Policy)).digest('hex')}`;

/**
 * API-host storage for blocked admission. It uses the same operational identity,
 * lease row and transactional record CAS that the native executor currently
 * acquires independently. This is not an effect grant: no epoch is lent to a
 * supervisor, and an existing operational record is never adopted as fresh.
 */
export async function openLocalNativeAtomicOperationStore(root: string, input: {
  readonly application: string;
  readonly operationId: string;
  readonly apiOwner: string;
  /** @internal API-host policy; tests may shorten it to qualify renewal. */
  readonly leaseTtlMs?: number;
}): Promise<LocalNativeOperationStore & {
  close(): void;
}> {
  if (!input.apiOwner?.trim()) throw new Error('LOCAL_NATIVE_OPERATION_OWNER_INVALID');
  const leaseTtlMs = input.leaseTtlMs ?? 30_000;
  if (!Number.isSafeInteger(leaseTtlMs) || leaseTtlMs < 30) {
    throw new Error('LOCAL_NATIVE_OPERATION_LEASE_TTL_INVALID');
  }
  const identity = applicationAlchemyOperationalIdentity({ application: input.application, name: input.operationId });
  const store = await openApplicationAtomicLeaseStore(join(root, 'operational-leases-v1'));
  const readOperation = async (operationId: string): Promise<LocalNativeOperationState | undefined> => {
    if (operationId !== input.operationId) throw new Error('LOCAL_NATIVE_OPERATION_IDENTITY_CHANGED');
    const persisted = await store.readRecord(identity, recordKey);
    if (!persisted) return undefined;
    const value = persisted.value;
    if (!value || typeof value !== 'object' || Array.isArray(value)
      || !('apiVersion' in value) || value.apiVersion !== 'archimancy.localNativeOperationAuthority/v1alpha1'
      || !('operationId' in value) || value.operationId !== operationId
      || !('revision' in value) || value.revision !== persisted.revision) {
      throw new Error('LOCAL_NATIVE_OPERATION_RECORD_INVALID');
    }
    // The admission authority checks exact selected bytes, migration and pending frontier.
    // typecast: envelope and persisted revision were checked before this JSON projection.
    return value as unknown as LocalNativeOperationState;
  };
  const runClaim = async <T>(operationId: string, run: (claim: LocalNativeOperationClaim) => Promise<T>,
    /** A released stopped epoch: the claim reopens that completed stop. */
    priorEpoch?: number): Promise<T> => {
      const reopen = priorEpoch !== undefined;
      if (operationId !== input.operationId) throw new Error('LOCAL_NATIVE_OPERATION_IDENTITY_CHANGED');
      // Prewarm independent renewal before starting the finite ownership clock.
      // This Worker can renew only the exact claim acquired below.
      let acquiredAt = 0;
      const retirementKey = 'native-application/clean-reopen-v1';
      const retirementVersion = 'archimancy.localCleanReopen/v1alpha1';
      const retirementError = (code: string) => new Error(`LOCAL_APPLICATION_REOPEN_${code}`);
      const original = priorEpoch === undefined ? undefined : await store.readRecord(identity, recordKey);
      const preparing = priorEpoch === undefined ? undefined : await store.readRecord(identity, retirementKey);
      let expectedReleasedEpoch = priorEpoch;
      let originalReference: { revision: number; digest: string } | undefined;
      let reopenTeardownDigest: string | undefined;
      if (priorEpoch !== undefined) {
        const state = await readOperation(operationId);
        const execution = state?.applicationExecution;
        if (!original || !state || execution?.state !== 'stopped' || execution.epoch !== priorEpoch || !execution.completedStop
          || (state.migration.state !== 'fresh-activated' && state.migration.state !== 'retained-reopened')) {
          throw retirementError('FRONTIER_INVALID');
        }
        validateLocalNativeApplicationExecution(state);
        reopenTeardownDigest = execution.completedStop.teardownDigest;
        originalReference = { revision: original.revision, digest: recordDigest(original.value) };
        if (preparing && !(state.migration.state === 'retained-reopened'
          && state.applicationExecution?.epoch === priorEpoch && preparing.value && typeof preparing.value === 'object'
          && Reflect.get(preparing.value, 'claimEpoch') === priorEpoch)) {
          const value = preparing.value;
          if (!value || typeof value !== 'object' || Array.isArray(value)
            || Reflect.get(value, 'apiVersion') !== retirementVersion
            || Reflect.get(value, 'phase') !== 'preparing' || Reflect.get(value, 'originalEpoch') !== priorEpoch
            || JSON.stringify(Reflect.get(value, 'originalAuthority')) !== JSON.stringify(originalReference)) {
            throw retirementError('OUTCOME_UNKNOWN');
          }
          const epoch: unknown = Reflect.get(value, 'claimEpoch');
          if (typeof epoch !== 'number' || !Number.isSafeInteger(epoch) || epoch <= priorEpoch) {
            throw retirementError('RECORD_INVALID');
          }
          expectedReleasedEpoch = epoch;
        }
      }
      const keeper = await createLocalNativeClaimKeeper(join(root, 'operational-leases-v1'));
      acquiredAt = Date.now();
      const acquisition = { ...identity, owner: input.apiOwner, token: randomUUID(), now: acquiredAt, ttlMs: leaseTtlMs };
      let acquiredClaim: Awaited<ReturnType<typeof store.acquire>>;
      try {
        acquiredClaim = expectedReleasedEpoch === undefined ? await store.acquire(acquisition)
          : await store.acquireReleasedEpoch({ ...acquisition, priorEpoch: expectedReleasedEpoch });
      } catch (cause) {
        try { await keeper.stop(); } catch (cleanup) {
          if (!Object.is(cause, cleanup)) throw new AggregateError([cause, cleanup], 'Local native claim acquisition failed.', { cause });
        }
        throw cause;
      }
      if (!acquiredClaim) {
        const cause = new Error('LOCAL_NATIVE_OPERATION_CLAIM_UNAVAILABLE');
        try { await keeper.stop(); } catch (cleanup) {
          throw new AggregateError([cause, cleanup], 'Local native claim acquisition failed.', { cause });
        }
        throw cause;
      }
      const claim = acquiredClaim;
      let released = false;
      let retiring = false;
      let authorityFailure: { readonly cause: unknown } | undefined;
      const authorityLoss = new AbortController();
      const loseAuthority = (cause: unknown): unknown => {
        authorityFailure ??= { cause };
        // Notify cooperative transports immediately, but keep run()/keeper/store
        // joined below. Abort is not a release, cleanup receipt or success.
        if (!authorityLoss.signal.aborted) authorityLoss.abort(authorityFailure.cause);
        return authorityFailure.cause;
      };
      let pendingHeartbeat: Promise<void> | undefined;
      let stopFailure: { readonly cause: unknown } | undefined;
      const claimLost = (check: 'assert-current' | 'heartbeat' | 'record-cas' | 'reopen-cas' | 'release') => {
        const now = Date.now(), stats = keeper.stats();
        const ageMs = Math.max(0, now - acquiredAt);
        const lastRenewAgeMs = Math.max(0, now - (stats.lastRenewAtUnixMs || acquiredAt));
        return Object.assign(new Error(`LOCAL_NATIVE_OPERATION_CLAIM_LOST check=${check} ageMs=${ageMs} lastRenewAgeMs=${lastRenewAgeMs} epoch=${claim.epoch}`),
          { code: 'LOCAL_NATIVE_OPERATION_CLAIM_LOST', check, ageMs, lastRenewAgeMs, epoch: claim.epoch, ...stats });
      };
      const assertNotLost = () => { if (authorityFailure) throw authorityFailure.cause; };
      const assertCurrent = async () => {
        try {
          assertNotLost();
          if (released || !await store.isCurrent(claim, Date.now())) throw claimLost('assert-current');
          // A keeper notification can arrive while the SQLite check is pending.
          assertNotLost();
        } catch (cause) { throw loseAuthority(cause); }
      };
      const heartbeat = (): Promise<void> => {
        if (pendingHeartbeat) return pendingHeartbeat;
        if (retiring || released) return Promise.reject(claimLost('heartbeat'));
        pendingHeartbeat = (async () => {
          if (authorityFailure) throw authorityFailure.cause;
          if (released) throw claimLost('heartbeat');
          await keeper.heartbeat();
        })().catch(cause => {
          throw loseAuthority(cause);
        }).finally(() => { pendingHeartbeat = undefined; });
        return pendingHeartbeat;
      };
      let bodyFailure: { readonly cause: unknown } | undefined;
      let outcome: { readonly ok: true; readonly value: Awaited<ReturnType<typeof run>> }
        | { readonly ok: false; readonly causes: readonly unknown[] };
      try {
        await keeper.activate(claim, leaseTtlMs, cause => { loseAuthority(cause); });
        await assertCurrent();
        if (priorEpoch !== undefined) {
          await assertCurrent();
          const rechecked = await store.readRecord(identity, recordKey);
          if (!rechecked || rechecked.revision !== originalReference?.revision
            || recordDigest(rechecked.value) !== originalReference.digest) {
            throw retirementError('ORIGIN_CHANGED');
          }
          const revision = await store.commitRecord(claim, { key: retirementKey,
            expectedRevision: preparing?.revision ?? 0, now: Date.now(), value: {
              apiVersion: retirementVersion, phase: 'preparing',
              originalEpoch: priorEpoch, originalAuthority: originalReference, claimEpoch: claim.epoch,
              stopped: rechecked.value,
            } });
          if (revision === undefined) throw loseAuthority(claimLost('reopen-cas'));
        }
        const lease = Object.freeze({
          identity,
          owner: claim.owner,
          token: claim.token,
          epoch: claim.epoch,
          authorityLost: authorityLoss.signal,
          acquiredAt: new Date(acquiredAt).toISOString(),
          assertCurrent,
          heartbeat,
          listRecordKeys: (prefix: string) => store.listRecordKeys(identity, prefix),
          readRecord: (key: string) => store.readRecord(identity, key),
          async commitRecord(record: { readonly key: string; readonly expectedRevision: number;
            readonly value: unknown; readonly requireEmptyDeployment?: boolean }) {
            const key = record.key;
            const expectedRevision = record.expectedRevision;
            const value = record.value;
            const requireEmptyDeployment = record.requireEmptyDeployment;
            await assertCurrent();
            if (key === recordKey) throw new Error('LOCAL_NATIVE_OPERATION_AUTHORITY_WRITE_FORBIDDEN');
            if (reopen && key === retirementKey) throw retirementError('WRITE_FORBIDDEN');
            const revision = await store.commitRecord(claim, { key, expectedRevision, value,
              ...(requireEmptyDeployment === undefined ? {} : { requireEmptyDeployment }), now: Date.now() });
            if (revision === undefined) throw loseAuthority(claimLost('record-cas'));
            await assertCurrent();
            return revision;
          },
        });
        let reopenActivationCommitted = false;
        const result = await run({
          epoch: claim.epoch,
          lease,
          assertCurrent,
          async assertNoOtherRecords() {
            await assertCurrent();
            const keys = await store.listRecordKeys(identity, '', { includeTombstones: true });
            if (keys.some(key => key !== recordKey)) {
              throw new Error('LOCAL_NATIVE_OPERATION_EXISTING_DEPLOYMENT_STATE');
            }
          },
          read: () => readOperation(operationId),
          async compareAndSet(expectedRevision, next) {
            await assertCurrent();
            const activation = next.epoch === claim.epoch && next.pending?.epoch === claim.epoch
              && next.execution === undefined;
            const completion = next.epoch === undefined && next.pending === undefined
              && ((next.execution?.state === 'ready' && next.execution.epoch === claim.epoch)
                || (next.execution === undefined && next.applicationExecution?.state === 'stopped'
                  && next.applicationExecution.epoch === claim.epoch));
            if (next.applicationExecution) validateLocalNativeApplicationExecution(next);
            if (reopen && (!next.applicationExecution || next.migration.state !== 'retained-reopened'
              || next.migration.stoppedEpoch !== priorEpoch || next.migration.stoppedRevision !== originalReference?.revision
              || next.migration.teardownDigest !== reopenTeardownDigest
              || (!reopenActivationCommitted && (expectedRevision !== originalReference?.revision || next.applicationExecution?.state !== 'starting')))) {
              throw retirementError('FRONTIER_INVALID');
            }
            if (next.operationId !== input.operationId || next.selection.application !== input.application
              || next.revision !== expectedRevision + 1 || next.migration.state !== (reopen ? 'retained-reopened' : 'fresh-activated')
              || (!activation && !completion)) {
              throw new Error('LOCAL_NATIVE_OPERATION_FRESH_TRANSITION_INVALID');
            }
            const revision = await store.commitRecord(claim, { key: recordKey, expectedRevision,
              value: next, now: Date.now() });
            await assertCurrent();
            if (reopen && revision === next.revision) reopenActivationCommitted = true;
            return revision === next.revision;
          },
        });
        outcome = { ok: true, value: result };
      } catch (cause) {
        bodyFailure = { cause };
        outcome = { ok: false, causes: [cause] };
      } finally {
        retiring = true;
        // Retire timer- and provider-triggered renewal before releasing the
        // borrowed epoch or allowing the caller to close its SQLite store.
        // A delayed renewal error must not arrive after success was disclosed.
        try { await keeper.stop(); } catch (cause) { stopFailure = { cause }; }
        await pendingHeartbeat?.catch(() => {});
      }
      for (const failure of [authorityFailure, stopFailure]) {
        if (!failure) continue;
        const cause = failure.cause;
        if (outcome.ok) outcome = { ok: false, causes: [cause] };
        else if (!outcome.causes.some(existing => Object.is(existing, cause))) {
          outcome = { ok: false, causes: [...outcome.causes, cause] };
        }
      }
      if (outcome.ok) {
        try { await assertCurrent(); }
        catch (cause) { outcome = { ok: false, causes: [cause] }; }
      }
      const operationCauses = outcome.ok ? [] : outcome.causes.filter(cause => !stopFailure || !Object.is(cause, stopFailure.cause)
        || (authorityFailure && Object.is(cause, authorityFailure.cause)) || (bodyFailure && Object.is(cause, bodyFailure.cause)));
      const stopCauses = stopFailure ? [stopFailure.cause] : [];
      let releaseFailure: { readonly cause: unknown } | undefined;
      released = true;
      try {
        if (!await store.release(claim)) throw claimLost('release');
      } catch (cause) {
        releaseFailure = { cause };
        if (outcome.ok) outcome = { ok: false, causes: [cause] };
        else if (!outcome.causes.some(existing => Object.is(existing, cause))) {
          outcome = { ok: false, causes: [...outcome.causes, cause] };
        }
      }
      if (!outcome.ok) {
        const retirement = [...stopCauses, ...(releaseFailure ? [releaseFailure.cause] : [])];
        throw applicationReaggregateFailure(operationCauses, retirement, 'Local native operation authority failed.');
      }
      return outcome.value;
  };
  return {
    read: readOperation,
    async compareAndSet(expectedRevision, next) {
      if (next.operationId !== input.operationId || next.selection.application !== input.application) {
        throw new Error('LOCAL_NATIVE_OPERATION_IDENTITY_CHANGED');
      }
      // This adapter admits only a first, blocked record. A future active
      // protocol must be source-reviewed together with source fence/activation.
      if (expectedRevision !== undefined || next.revision !== 1 || next.migration.state !== 'blocked'
        || next.epoch !== undefined || next.pending !== undefined) {
        throw new Error('LOCAL_NATIVE_OPERATION_ACTIVATION_UNAVAILABLE');
      }
      const now = Date.now();
      const claim = await store.acquire({ ...identity, owner: input.apiOwner, token: randomUUID(), now, ttlMs: 30_000 });
      if (!claim) return false;
      try {
        const revision = await store.commitRecord(claim, { key: recordKey, expectedRevision: 0,
          value: next, now: Date.now(), requireEmptyDeployment: true });
        return revision === 1;
      } finally {
        await store.release(claim);
      }
    },
    withClaim: (operationId, run) => runClaim(operationId, run),
    withReleasedReopenClaim: (operationId, priorEpoch, run) => runClaim(operationId, run, priorEpoch),
    close: () => store.close(),
  };
}
