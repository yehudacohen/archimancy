import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, test, vi } from 'vitest';
import { openLocalNativeAtomicOperationStore } from '../src/local-native-atomic-operation-store.js';

// Real operational SQLite and claim runner; only keeper delivery is controlled.
// This qualifies loss notification/join semantics without starting another Worker.
interface KeeperControl {
  failed: ((cause: unknown) => void) | undefined;
  stopped: number;
  activationFailure: Error | undefined;
}
const keeper = vi.hoisted<KeeperControl>(() => ({ failed: undefined, stopped: 0, activationFailure: undefined }));
function defined<T>(value: T | undefined | null): T {
  if (value === undefined || value === null) throw new Error('Missing neutral fixture capability');
  return value;
}
vi.mock('../src/local-native-claim-keeper.js', () => ({
  async createLocalNativeClaimKeeper() {
    return {
      async activate(_claim: unknown, _ttl: number, failed: (cause: unknown) => void) { keeper.failed = failed; if (keeper.activationFailure) failed(keeper.activationFailure); },
      async heartbeat() {},
      async stop() { keeper.stopped += 1; },
      stats() { return {}; },
    };
  },
}));
const roots: string[] = [];
afterEach(async () => { vi.restoreAllMocks(); keeper.failed = undefined; keeper.stopped = 0; keeper.activationFailure = undefined;
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true }))); });
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'neutral-claim-loss-')); roots.push(root);
  const store = await openLocalNativeAtomicOperationStore(root, { application: 'notes', operationId: 'local', apiOwner: 'owner' });
  return { ...store, withClaim: defined(store.withClaim) };
}
function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test('keeper loss notifies pending work but retains the claim and shared join until that work settles', async () => {
  const store = await fixture(), entered = deferred(), finish = deferred();
  const first = new Error('LOCAL_NATIVE_OPERATION_CLAIM_LOST check=heartbeat');
  let settled = false;
  const operation = store.withClaim('local', async claim => {
    const lease = defined(claim.lease);
    expect(lease.authorityLost).toBeInstanceOf(AbortSignal);
    expect(defined(lease.authorityLost).aborted).toBe(false);
    entered.resolve();
    await finish.promise;
    expect(defined(lease.authorityLost).reason).toBe(first);
    await expect(lease.commitRecord({ key: 'neutral-write', expectedRevision: 0, value: {} })).rejects.toBe(first);
    expect(await lease.readRecord('neutral-write')).toBeUndefined();
    const digest = `sha256:${'a'.repeat(64)}`;
    await expect(claim.compareAndSet(0, {
      apiVersion: 'archimancy.localNativeOperationAuthority/v1alpha1', revision: 1, operationId: 'local', selectionDigest: digest,
      selection: { application: 'notes', profile: 'local', selectedPlanDigest: digest, applicationPlanDigest: digest,
        physicalResourceIds: [], requirementsDigest: digest, cohortDigest: digest,
        freshObservation: { genericSupervisorRecordPaths: [] }, members: [] },
      epoch: claim.epoch, pending: { id: 'neutral', epoch: claim.epoch },
      migration: { state: 'fresh-activated', observationDigest: digest, observedAt: new Date().toISOString() },
    })).rejects.toBe(first);
    expect(await claim.read()).toBeUndefined();
  });
  void operation.then(() => { settled = true; }, () => { settled = true; });
  try {
    await entered.promise;
    defined(keeper.failed)(first);
    defined(keeper.failed)(new Error('later failure must not replace the first'));
    await Promise.resolve();
    expect(settled).toBe(false);
    expect(keeper.stopped).toBe(0);
    await expect(store.withClaim('local', async () => {})).rejects.toThrow('LOCAL_NATIVE_OPERATION_CLAIM_UNAVAILABLE');
    finish.resolve();
    await expect(operation).rejects.toBe(first);
    expect(keeper.stopped).toBe(2); // rejected competing claim + original joined claim
    await expect(store.withClaim('local', async claim => claim.epoch)).resolves.toBe(2);
  } finally { finish.resolve(); await operation.catch(() => {}); store.close(); }
});

test('resume/currentness expiry latches loss before any later write and never reacquires within the attempt', async () => {
  const store = await fixture();
  try {
    await expect(store.withClaim('local', async claim => {
      const lease = defined(claim.lease), now = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(now + 60_000);
      await expect(claim.assertCurrent()).rejects.toMatchObject({ code: 'LOCAL_NATIVE_OPERATION_CLAIM_LOST', check: 'assert-current' });
      expect(defined(lease.authorityLost).aborted).toBe(true);
      const cause = defined(lease.authorityLost).reason;
      vi.restoreAllMocks();
      // Clock correction cannot restore a once-lost attempt.
      await expect(claim.assertCurrent()).rejects.toBe(cause);
      await expect(lease.commitRecord({ key: 'after-expiry', expectedRevision: 0, value: {} })).rejects.toBe(cause);
      expect(await lease.readRecord('after-expiry')).toBeUndefined();
      expect(claim.epoch).toBe(1);
    })).rejects.toMatchObject({ code: 'LOCAL_NATIVE_OPERATION_CLAIM_LOST', check: 'assert-current' });
  } finally { store.close(); }
});

test('record CAS loss aborts the same signal and refuses subsequent effects', async () => {
  const store = await fixture();
  try {
    await expect(store.withClaim('local', async claim => {
      const lease = defined(claim.lease);
      await expect(lease.commitRecord({ key: 'conflict', expectedRevision: 9, value: {} })).rejects.toMatchObject({ check: 'record-cas' });
      expect(defined(lease.authorityLost).aborted).toBe(true);
      await expect(claim.assertCurrent()).rejects.toBe(defined(lease.authorityLost).reason);
      expect(await lease.readRecord('conflict')).toBeUndefined();
    })).rejects.toMatchObject({ check: 'record-cas' });
  } finally { store.close(); }
});

test('a successful attempt neither aborts its authority nor repeats retirement', async () => {
  const store = await fixture();
  try {
    await expect(store.withClaim('local', async claim => {
      const lease = defined(claim.lease);
      await expect(lease.commitRecord({ key: 'neutral', expectedRevision: 0, value: {} })).resolves.toBe(1);
      expect(defined(lease.authorityLost).aborted).toBe(false);
      return 'joined';
    })).resolves.toBe('joined');
    expect(keeper.stopped).toBe(1);
  } finally { store.close(); }
});


test('loss delivered during keeper activation never enters the operation body', async () => {
  const store = await fixture();
  const cause = new Error('LOCAL_NATIVE_OPERATION_CLAIM_LOST check=heartbeat');
  keeper.activationFailure = cause;
  const body = vi.fn(async () => {});
  try {
    await expect(store.withClaim('local', body)).rejects.toBe(cause);
    expect(body).not.toHaveBeenCalled();
    expect(keeper.stopped).toBe(1);
  } finally { store.close(); }
});
