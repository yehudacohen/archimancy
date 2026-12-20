import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import type { openApplicationAtomicLeaseStore } from '../src/atomic-lease-store.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';

const source = vi.hoisted(() => ({ open: vi.fn() }));
vi.mock('../src/atomic-lease-store.js', () => ({ openApplicationAtomicLeaseStore: source.open }));

import { acquireApplicationAlchemyOperationalLease } from '../src/operational-lease.js';

type Store = Awaited<ReturnType<typeof openApplicationAtomicLeaseStore>>;
const identity = applicationAlchemyOperationalIdentity({ application: 'retirement-fixture', name: 'operation' });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((accept, deny) => { resolve = accept; reject = deny; });
  return { promise, resolve, reject };
}
async function fixture() {
  const renewal = deferred<boolean>();
  const store = {
    acquire: vi.fn<Store['acquire']>(async input => ({ ...identity, owner: input.owner, token: input.token, epoch: 1 })),
    acquireReleasedEpoch: vi.fn<Store['acquireReleasedEpoch']>(async () => undefined),
    renew: vi.fn<Store['renew']>(() => renewal.promise), release: vi.fn<Store['release']>(async () => true),
    isCurrent: vi.fn<Store['isCurrent']>(async () => true), commitRecord: vi.fn<Store['commitRecord']>(async () => 1),
    readRecord: vi.fn<Store['readRecord']>(async () => undefined), listRecordKeys: vi.fn<Store['listRecordKeys']>(async () => []),
    listDeployments: vi.fn<Store['listDeployments']>(async () => []),
    close: vi.fn<Store['close']>(),
  } satisfies Store;
  source.open.mockResolvedValue(store);
  const lease = await acquireApplicationAlchemyOperationalLease(join(tmpdir(), 'inert-explicit-renewal'), identity, { owner: 'fixture' });
  return { lease, store, renewal };
}

it('refuses a currentness observation completed after retirement without starting new observations', async () => {
  const { lease, store } = await fixture();
  const observation = deferred<boolean>();
  store.isCurrent.mockReturnValueOnce(observation.promise);
  const pending = lease.assertCurrent();
  const assertion = expect(pending).rejects.toThrow('expired or ownership was lost');
  expect(store.isCurrent).toHaveBeenCalledOnce();
  await lease.release();
  expect(store.release).toHaveBeenCalledOnce(); expect(store.close).toHaveBeenCalledOnce();
  await expect(lease.assertCurrent()).rejects.toThrow('expired or ownership was lost');
  expect(store.isCurrent).toHaveBeenCalledOnce();
  observation.resolve(true); await assertion;
});

it('refuses a currentness observation while retirement is still draining renewal', async () => {
  const { lease, store, renewal } = await fixture();
  const observation = deferred<boolean>();
  store.isCurrent.mockReturnValueOnce(observation.promise);
  const pending = lease.assertCurrent();
  const assertion = expect(pending).rejects.toThrow('expired or ownership was lost');
  const heartbeat = lease.heartbeat();
  const release = lease.release();
  observation.resolve(true); await assertion;
  expect(store.release).not.toHaveBeenCalled(); expect(store.close).not.toHaveBeenCalled();
  renewal.resolve(true); await heartbeat; await release;
});

it('grants currentness only while active and refuses a negative store observation', async () => {
  const { lease, store } = await fixture();
  await expect(lease.assertCurrent()).resolves.toBeUndefined();
  store.isCurrent.mockResolvedValueOnce(false);
  await expect(lease.assertCurrent()).rejects.toThrow('expired or ownership was lost');
  expect(store.isCurrent).toHaveBeenCalledTimes(2);
  await lease.release();
});

it('shares an explicit renewal and waits for its completion before release/store close', async () => {
  const { lease, store, renewal } = await fixture();
  const first = lease.heartbeat(), second = lease.heartbeat();
  expect(first).toBe(second);
  await Promise.resolve(); expect(store.renew).toHaveBeenCalledOnce();
  const release = lease.release();
  expect(lease.release()).toBe(release);
  await Promise.resolve(); expect(store.release).not.toHaveBeenCalled(); expect(store.close).not.toHaveBeenCalled();
  await expect(lease.heartbeat()).rejects.toThrow('expired or ownership was lost');
  await expect(lease.assertCurrent()).rejects.toThrow('expired or ownership was lost');
  await expect(lease.commitRecord({ key: 'fixture', expectedRevision: 0, value: {} })).rejects.toThrow('expired or ownership was lost');
  expect(store.commitRecord).not.toHaveBeenCalled();
  renewal.resolve(true); await first; await release;
  expect(store.release).toHaveBeenCalledOnce(); expect(store.close).toHaveBeenCalledOnce();
});

it.each([undefined, null, false])('preserves a pending explicit renewal failure (%s) while retiring the store', async cause => {
  const { lease, store, renewal } = await fixture();
  const heartbeat = lease.heartbeat();
  const heartbeatAssertion = expect(heartbeat).rejects.toBe(cause);
  const release = lease.release();
  const releaseAssertion = expect(release).rejects.toBe(cause);
  expect(store.close).not.toHaveBeenCalled(); renewal.reject(cause);
  await heartbeatAssertion; await releaseAssertion;
  expect(store.release).toHaveBeenCalledOnce(); expect(store.close).toHaveBeenCalledOnce();
});

it('retains distinct explicit renewal and release failures instead of closing early or dropping either', async () => {
  const { lease, store, renewal } = await fixture();
  const renewalFailure = new Error('INERT_RENEWAL_FAILURE'), releaseFailure = new Error('INERT_RELEASE_FAILURE');
  store.release.mockRejectedValue(releaseFailure);
  const heartbeat = lease.heartbeat();
  const heartbeatAssertion = expect(heartbeat).rejects.toBe(renewalFailure);
  const release = lease.release();
  const releaseAssertion = expect(release).rejects.toMatchObject({ name: 'AggregateError',
    cause: renewalFailure, errors: [renewalFailure, releaseFailure] });
  renewal.reject(renewalFailure); await heartbeatAssertion; await releaseAssertion;
  expect(store.close).toHaveBeenCalledOnce();
});

it('keeps store-close failure alongside a failed renewal and release', async () => {
  const { lease, store, renewal } = await fixture();
  const renewalFailure = new Error('INERT_RENEWAL_FAILURE'), releaseFailure = new Error('INERT_RELEASE_FAILURE');
  const closeFailure = new Error('INERT_STORE_CLOSE_FAILURE');
  store.release.mockRejectedValue(releaseFailure); store.close.mockImplementation(() => { throw closeFailure; });
  const heartbeat = lease.heartbeat();
  const heartbeatAssertion = expect(heartbeat).rejects.toBe(renewalFailure);
  const release = lease.release();
  const assertion = expect(release).rejects.toMatchObject({ name: 'AggregateError',
    cause: renewalFailure, errors: [renewalFailure, releaseFailure, closeFailure] });
  renewal.reject(renewalFailure); await heartbeatAssertion; await assertion;
  expect(store.close).toHaveBeenCalledOnce();
  expect(lease.release()).toBe(release);
});
