import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import type { ApplicationAlchemyOperationalLease } from '../src/operational-lease.js';

const acquisition = vi.hoisted(() => ({ legacy: vi.fn(), operational: vi.fn() }));
vi.mock('../src/lease.js', () => ({ acquireApplicationAlchemyLease: acquisition.legacy }));
vi.mock('../src/operational-lease.js', () => ({ acquireApplicationAlchemyOperationalLease: acquisition.operational }));

import { withApplicationAlchemyDeploymentLease, withApplicationAlchemyOperationalLease, withDeploymentLease } from '../src/deployment-lease.js';

const identity = applicationAlchemyOperationalIdentity({ application: 'retirement-fixture', name: 'operation' });
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (cause: unknown) => void;
  const promise = new Promise<T>((accept, deny) => { resolve = accept; reject = deny; });
  return { promise, resolve, reject };
}
function fixture(mode: string) {
  vi.useFakeTimers();
  const renewal = deferred<void>(), operation = deferred<string>(), entered = deferred<void>();
  const lease = {
    identity, epoch: 1, owner: 'fixture', token: 'inert-token', acquiredAt: '2026-10-06T00:00:00Z',
    assertCurrent: vi.fn(async () => {}), heartbeat: vi.fn(() => renewal.promise), release: vi.fn(async () => {}),
    readRecord: vi.fn(async () => undefined), listRecordKeys: vi.fn(async () => []), commitRecord: vi.fn(async () => 1),
  } satisfies ApplicationAlchemyOperationalLease;
  acquisition.legacy.mockResolvedValue(lease); acquisition.operational.mockResolvedValue(lease);
  const options = { stateRoot: join(tmpdir(), 'inert-shared-lease'), leaseTtlMs: 300 };
  const run = (execute: () => Promise<string>) => mode === 'borrowed'
    ? withDeploymentLease({ ...options, lease }, identity, execute)
    : mode === 'operational' ? withApplicationAlchemyOperationalLease(options, identity, execute)
      : withApplicationAlchemyDeploymentLease(options, identity, execute);
  return { lease, renewal, operation, entered, run };
}
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

it.each(['borrowed', 'owned', 'operational'])('joins the %s timer renewal before terminal disclosure/owned release', async mode => {
  const { lease, renewal, operation, entered, run } = fixture(mode);
  let settled = false;
  const result = run(async () => { entered.resolve(); return operation.promise; }).finally(() => { settled = true; });
  await entered.promise; await vi.advanceTimersByTimeAsync(350);
  expect(lease.heartbeat).toHaveBeenCalledOnce();
  operation.resolve('ready'); await vi.advanceTimersByTimeAsync(0);
  expect(settled).toBe(false); expect(lease.release).not.toHaveBeenCalled();
  renewal.resolve(); expect(await result).toBe('ready');
  expect(lease.release).toHaveBeenCalledTimes(mode === 'borrowed' ? 0 : 1);
});

it.each([undefined, null, false])('never reports borrowed operation success after falsy renewal rejection (%s)', async cause => {
  const { lease, renewal, operation, entered, run } = fixture('borrowed');
  const result = run(async () => { entered.resolve(); return operation.promise; });
  const assertion = expect(result).rejects.toBe(cause);
  await entered.promise; await vi.advanceTimersByTimeAsync(100);
  renewal.reject(cause); await vi.advanceTimersByTimeAsync(300);
  expect(lease.heartbeat).toHaveBeenCalledOnce();
  operation.resolve('must-not-be-disclosed'); await assertion;
  expect(lease.release).not.toHaveBeenCalled();
});

it.each(['owned', 'operational'])('retains distinct operation/renewal/retirement failures for %s authority', async mode => {
  const { lease, renewal, operation, entered, run } = fixture(mode);
  const operationFailure = new Error('INERT_OPERATION_FAILURE'), renewalFailure = new Error('INERT_RENEWAL_FAILURE');
  const retirementFailure = new Error('INERT_RETIREMENT_FAILURE');
  lease.release.mockRejectedValue(retirementFailure);
  const result = run(async () => { entered.resolve(); return operation.promise; });
  const assertion = expect(result).rejects.toMatchObject({ name: 'AggregateError', cause: operationFailure,
    errors: [operationFailure, renewalFailure, retirementFailure], operationFailures: [{ class: 'Error' }, { class: 'Error' }],
    retirementFailures: [{ class: 'Error' }] });
  await entered.promise; await vi.advanceTimersByTimeAsync(100);
  operation.reject(operationFailure); await vi.advanceTimersByTimeAsync(0);
  expect(lease.release).not.toHaveBeenCalled(); renewal.reject(renewalFailure);
  await assertion; expect(lease.release).toHaveBeenCalledOnce();
});

it('retains falsy operation and renewal failures without releasing a borrowed claim', async () => {
  const { lease, renewal, operation, entered, run } = fixture('borrowed');
  const result = run(async () => { entered.resolve(); return operation.promise; });
  const assertion = expect(result).rejects.toMatchObject({ name: 'AggregateError', cause: false, errors: [false, null] });
  await entered.promise; await vi.advanceTimersByTimeAsync(100);
  operation.reject(false); await vi.advanceTimersByTimeAsync(0); renewal.reject(null);
  await assertion; expect(lease.release).not.toHaveBeenCalled();
});

it('deduplicates a rethrown identical cause instead of wrapping a single failure', async () => {
  const { renewal, operation, entered, run } = fixture('owned');
  const cause = new Error('INERT_SHARED_FAILURE');
  const result = run(async () => { entered.resolve(); return operation.promise; });
  const assertion = expect(result).rejects.toBe(cause);
  await entered.promise; await vi.advanceTimersByTimeAsync(100);
  operation.reject(cause); await vi.advanceTimersByTimeAsync(0); renewal.reject(cause);
  await assertion;
});

it('captures a synchronous heartbeat throw rather than crashing the interval callback', async () => {
  const { lease, operation, entered, run } = fixture('borrowed');
  const cause = new Error('INERT_SYNCHRONOUS_RENEWAL_FAILURE');
  lease.heartbeat.mockImplementation(() => { throw cause; });
  const result = run(async () => { entered.resolve(); return operation.promise; });
  const assertion = expect(result).rejects.toBe(cause);
  await entered.promise; await vi.advanceTimersByTimeAsync(100);
  operation.resolve('must-not-be-disclosed'); await assertion;
});

it.each(['owned', 'operational'])('retains falsy operation/renewal and retirement failure on %s paths', async mode => {
  const { lease, renewal, operation, entered, run } = fixture(mode);
  const retirementFailure = new Error('INERT_RETIREMENT_FAILURE');
  lease.release.mockRejectedValue(retirementFailure);
  const result = run(async () => { entered.resolve(); return operation.promise; });
  const assertion = expect(result).rejects.toMatchObject({ name: 'AggregateError', cause: false,
    errors: [false, null, retirementFailure] });
  await entered.promise; await vi.advanceTimersByTimeAsync(100);
  operation.reject(false); await vi.advanceTimersByTimeAsync(0); renewal.reject(null);
  await assertion; expect(lease.release).toHaveBeenCalledOnce();
});
