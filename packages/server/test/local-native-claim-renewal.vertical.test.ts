import type { openApplicationAtomicLeaseStore } from '@archimancy/deployment-alchemy/atomic-lease-store';
import { applicationAlchemyOperationalIdentity } from '@archimancy/deployment-alchemy/operational-identity';
import { afterEach, expect, it, vi } from 'vitest';

const source = vi.hoisted(() => ({ open: vi.fn(), keeper: vi.fn() }));
vi.mock('@archimancy/deployment-alchemy/atomic-lease-store', () => ({
  openApplicationAtomicLeaseStore: source.open,
}));

vi.mock('../src/local-native-claim-keeper.js', () => ({ createLocalNativeClaimKeeper: source.keeper }));

import { openLocalNativeAtomicOperationStore } from '../src/local-native-atomic-operation-store.js';

type LeaseStore = Awaited<ReturnType<typeof openApplicationAtomicLeaseStore>>;
const identity = applicationAlchemyOperationalIdentity({ application: 'renewal-fixture', name: 'development' });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((accept, deny) => { resolve = accept; reject = deny; });
  return { promise, resolve, reject };
}

function fixture() {
  vi.useFakeTimers();
  const renewal = deferred<boolean>();
  const operation = deferred<string>();
  const entered = deferred<void>();
  const store = {
    acquire: vi.fn<LeaseStore['acquire']>(async input => ({ ...identity,
      owner: input.owner, token: input.token, epoch: 1 })),
    acquireReleasedEpoch: vi.fn<LeaseStore['acquireReleasedEpoch']>(async () => undefined),
    renew: vi.fn<LeaseStore['renew']>(() => renewal.promise),
    isCurrent: vi.fn<LeaseStore['isCurrent']>(async () => true),
    release: vi.fn<LeaseStore['release']>(async () => true),
    readRecord: vi.fn<LeaseStore['readRecord']>(async () => undefined),
    listRecordKeys: vi.fn<LeaseStore['listRecordKeys']>(async () => []),
    listDeployments: vi.fn<LeaseStore['listDeployments']>(async () => []),
    commitRecord: vi.fn<LeaseStore['commitRecord']>(async () => undefined),
    close: vi.fn<LeaseStore['close']>(),
  } satisfies LeaseStore;
  source.open.mockResolvedValue(store);
  // Inert lifecycle adapter: these tests qualify joining/error identity, not
  // Worker startup or independent timers. The real emitted-worker test does.
  source.keeper.mockImplementation(async () => {
    let claim: Parameters<LeaseStore['renew']>[0];
    let ttl = 0, timer: ReturnType<typeof setInterval> | undefined;
    let pending: Promise<void> | undefined;
    let failed: (cause: unknown) => void = () => {};
    const heartbeat = () => {
      pending ??= (async () => {
        if (!await store.renew(claim, Date.now(), ttl)) throw new Error('LOCAL_NATIVE_OPERATION_CLAIM_LOST');
      })().catch(cause => { if (timer) clearInterval(timer); failed(cause); throw cause; }).finally(() => { pending = undefined; });
      return pending;
    };
    return { async activate(value: Parameters<LeaseStore['renew']>[0], duration: number, report: (cause: unknown) => void) {
      claim = value; ttl = duration; failed = report;
      timer = setInterval(() => { void heartbeat().catch(() => {}); }, Math.max(10, Math.floor(ttl / 3)));
    }, heartbeat, async stop() { if (timer) clearInterval(timer); await pending?.catch(() => {}); }, stats: () => ({}) };
  });
  const open = () => openLocalNativeAtomicOperationStore('/private/tmp/inert-renewal-fixture', {
    application: 'renewal-fixture', operationId: 'development', apiOwner: 'fixture', leaseTtlMs: 30,
  });
  return { renewal, operation, entered, store, open };
}

afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

it('joins a timer renewal before releasing or disclosing a successful result', async () => {
  const { renewal, operation, entered, store, open } = fixture();
  const api = await open();
  if (!api.withClaim) throw new Error('Expected claim support');
  let settled = false;
  const result = api.withClaim('development', async () => {
    entered.resolve(); return operation.promise;
  }).finally(() => { settled = true; });
  await entered.promise;
  await vi.advanceTimersByTimeAsync(40);
  expect(store.renew).toHaveBeenCalledOnce(); // no overlapping timer writes
  operation.resolve('ready');
  await vi.advanceTimersByTimeAsync(0);
  expect(settled).toBe(false); expect(store.release).not.toHaveBeenCalled();
  renewal.resolve(true);
  expect(await result).toBe('ready'); expect(store.release).toHaveBeenCalledOnce();
  api.close(); expect(store.close).toHaveBeenCalledOnce();
});

it('joins timer and explicit borrowed renewals instead of issuing competing writes', async () => {
  const { renewal, store, open } = fixture();
  const api = await open();
  if (!api.withClaim) throw new Error('Expected claim support');
  let borrowedHeartbeat: (() => Promise<void>) | undefined;
  const result = api.withClaim('development', async claim => {
    if (!claim.lease) throw new Error('Expected borrowed lease');
    borrowedHeartbeat = claim.lease.heartbeat;
    const first = claim.lease.heartbeat(), second = claim.lease.heartbeat();
    expect(first).toBe(second);
    await vi.advanceTimersByTimeAsync(40);
    expect(store.renew).toHaveBeenCalledOnce();
    renewal.resolve(true); await first; return 'ready';
  });
  expect(await result).toBe('ready'); expect(store.release).toHaveBeenCalledOnce();
  if (!borrowedHeartbeat) throw new Error('Expected captured heartbeat');
  await expect(borrowedHeartbeat()).rejects.toThrow('LOCAL_NATIVE_OPERATION_CLAIM_LOST');
  expect(store.renew).toHaveBeenCalledOnce(); api.close();
});

it.each(['reject', 'lost'])('does not disclose success after a delayed %s renewal', async mode => {
  const { renewal, operation, entered, store, open } = fixture();
  const api = await open();
  if (!api.withClaim) throw new Error('Expected claim support');
  const failure = new Error('INERT_RENEWAL_FAILURE');
  const result = api.withClaim('development', async () => {
    entered.resolve(); return operation.promise;
  });
  const assertion = mode === 'reject' ? expect(result).rejects.toBe(failure)
    : expect(result).rejects.toThrow('LOCAL_NATIVE_OPERATION_CLAIM_LOST');
  await entered.promise; await vi.advanceTimersByTimeAsync(10);
  operation.resolve('must-not-be-disclosed'); await vi.advanceTimersByTimeAsync(0);
  expect(store.release).not.toHaveBeenCalled();
  if (mode === 'reject') renewal.reject(failure); else renewal.resolve(false);
  await assertion; expect(store.release).toHaveBeenCalledOnce(); api.close();
});

it('retains both operation and retirement failures after renewal settles', async () => {
  const { renewal, operation, entered, store, open } = fixture();
  const api = await open();
  if (!api.withClaim) throw new Error('Expected claim support');
  const operationFailure = new Error('INERT_OPERATION_FAILURE'), retirementFailure = new Error('INERT_RETIREMENT_FAILURE');
  store.release.mockRejectedValue(retirementFailure);
  const result = api.withClaim('development', async () => { entered.resolve(); return operation.promise; });
  const assertion = expect(result).rejects.toMatchObject({ name: 'AggregateError',
    cause: operationFailure, errors: [operationFailure, retirementFailure] });
  await entered.promise; await vi.advanceTimersByTimeAsync(10);
  operation.reject(operationFailure); await vi.advanceTimersByTimeAsync(0);
  expect(store.release).not.toHaveBeenCalled(); renewal.resolve(true);
  await assertion; expect(store.release).toHaveBeenCalledOnce(); api.close();
});

it.each([undefined, null, false])('preserves a falsy renewal rejection (%s) as lost authority, never success', async cause => {
  const { renewal, operation, entered, store, open } = fixture();
  const api = await open();
  if (!api.withClaim) throw new Error('Expected claim support');
  const result = api.withClaim('development', async () => { entered.resolve(); return operation.promise; });
  const assertion = expect(result).rejects.toBe(cause);
  await entered.promise; await vi.advanceTimersByTimeAsync(10);
  renewal.reject(cause); await vi.advanceTimersByTimeAsync(20);
  expect(store.renew).toHaveBeenCalledOnce();
  operation.resolve('must-not-be-disclosed');
  await assertion; expect(store.release).toHaveBeenCalledOnce(); api.close();
});

it.each(['dual', 'triple', 'falsy', 'same'])('preserves distinct operation/renewal/retirement causes (%s)', async mode => {
  const { renewal, operation, entered, store, open } = fixture();
  const api = await open();
  if (!api.withClaim) throw new Error('Expected claim support');
  const operationFailure = mode === 'falsy' ? false : new Error('INERT_OPERATION_FAILURE');
  const renewalFailure = mode === 'same' ? operationFailure : mode === 'falsy' ? null : new Error('INERT_RENEWAL_FAILURE');
  const retirementFailure = new Error('INERT_RETIREMENT_FAILURE');
  if (mode === 'triple') store.release.mockRejectedValue(retirementFailure);
  const result = api.withClaim('development', async () => { entered.resolve(); return operation.promise; });
  const causes = mode === 'triple' ? [operationFailure, renewalFailure, retirementFailure]
    : [operationFailure, renewalFailure];
  const assertion = mode === 'same' ? expect(result).rejects.toBe(operationFailure)
    : expect(result).rejects.toMatchObject({ name: 'AggregateError', cause: operationFailure, errors: causes });
  await entered.promise; await vi.advanceTimersByTimeAsync(10);
  operation.reject(operationFailure); await vi.advanceTimersByTimeAsync(0);
  expect(store.release).not.toHaveBeenCalled(); renewal.reject(renewalFailure);
  await assertion; expect(store.release).toHaveBeenCalledOnce(); api.close();
});


it('prewarms before acquisition and preserves primary plus keeper shutdown failures', async () => {
  const { store, open } = fixture();
  const acquisition = new Error('ACQUISITION_FAILED'), shutdown = new Error('KEEPER_STOP_FAILED');
  const stop = vi.fn(async () => { throw shutdown; });
  source.keeper.mockResolvedValue({ stop }); store.acquire.mockRejectedValue(acquisition);
  const api = await open();
  if (!api.withClaim) throw new Error('Expected claim support');
  await expect(api.withClaim('development', async () => 'never')).rejects.toMatchObject({
    name: 'AggregateError', cause: acquisition, errors: [acquisition, shutdown],
  });
  expect(stop).toHaveBeenCalledOnce(); expect(store.release).not.toHaveBeenCalled(); api.close();
});

it('does not acquire a claim when independent keeper startup fails', async () => {
  const { store, open } = fixture(); const startup = new Error('KEEPER_UNAVAILABLE');
  source.keeper.mockRejectedValue(startup); const api = await open();
  if (!api.withClaim) throw new Error('Expected claim support');
  await expect(api.withClaim('development', async () => 'never')).rejects.toBe(startup);
  expect(store.acquire).not.toHaveBeenCalled(); expect(store.release).not.toHaveBeenCalled(); api.close();
});

it('preserves a distinct keeper-stop failure after an operation failure', async () => {
  const { store, open } = fixture(); const primary = new Error('OPERATION_FAILED'), shutdown = new Error('KEEPER_STOP_FAILED');
  source.keeper.mockResolvedValue({ activate: async () => {}, stats: () => ({}), stop: async () => { throw shutdown; } });
  const api = await open();
  if (!api.withClaim) throw new Error('Expected claim support');
  await expect(api.withClaim('development', async () => { throw primary; })).rejects.toMatchObject({
    name: 'AggregateError', cause: primary, errors: [primary, shutdown],
  });
  expect(store.release).toHaveBeenCalledOnce(); api.close();
});
