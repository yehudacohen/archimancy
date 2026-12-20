import { Worker } from '@hatchet-dev/typescript-sdk/v1/client/worker/worker.js';
import type { InternalWorker } from '@hatchet-dev/typescript-sdk/v1/client/worker/worker-internal.js';
// Real installed SDK task declarations; inert public worker REST responses only.
import { CreateDurableTaskWorkflow, CreateTaskWorkflow } from '@hatchet-dev/typescript-sdk/v1/declaration.js';
import type { HatchetClient } from '@hatchet-dev/typescript-sdk/v1/index.js';
import { expect, it, vi } from 'vitest';
import { waitForHatchetWorkerRegistration } from '../src/workflow-worker-registration.js';

const id = '11111111-1111-1111-1111-111111111111';
const durableId = '22222222-2222-2222-2222-222222222222';
function fixture(rows: unknown[], namespace = '') {
  const workerList = vi.fn(async (_tenant: string, _params?: object) => ({ data: { rows } }));
  const workerGet = vi.fn(async (requested: string) => ({ data: rows.find(value => value && typeof value === 'object' && Reflect.get(Reflect.get(value, 'metadata'), 'id') === requested) }));
  // typecast: Only the fixed SDK public config/REST methods used by this adapter are inert.
  const client = { config: { namespace }, tenantId: id, api: { workerList, workerGet } } as unknown as HatchetClient;
  // typecast: Inert SDK register-response fields, never a live registration claim.
  const internal = { workerId: id } as unknown as InternalWorker;
  const handle = new Worker(client, internal, {}, 'neutral-worker');
  return { client, workerList, workerGet, handle };

}
function worker(name: string, actions: string[], identifier = id) {
  const now = new Date().toISOString();
  return { metadata: { id: identifier }, name, actions, status: 'ACTIVE', lastHeartbeatAt: now, lastListenerEstablished: now };
}
it('requires active fresh listener/actions for all ordinary and durable actions on the unified worker', async () => {
  const options = { workerName: 'neutral-worker', ordinary: ['Inspect'], durable: ['Coordinate'], startedAt: Date.now() - 1000 };
  const unified = fixture([worker('neutral-worker', ['inspect:inspect', 'coordinate:coordinate'])]);
  await waitForHatchetWorkerRegistration(unified.client, { ...options, worker: unified.handle });
  expect(unified.workerGet).toHaveBeenCalledTimes(1);
  expect(unified.workerList.mock.calls[0]?.[1]).toMatchObject({ timeout: 5000, maxContentLength: 524288, maxRedirects: 0 });
});
it('matches namespaced standalone action identity against the real installed SDK declarations', async () => {
  const ordinary = CreateTaskWorkflow({ name: 'Inspect', fn: async () => ({}) });
  const durable = CreateDurableTaskWorkflow({ name: 'Coordinate', fn: async () => ({}) });
  expect(ordinary.definition.name).toBe('Inspect'); expect(ordinary.definition._tasks.map(value => value.name)).toEqual(['Inspect']);
  expect(durable.definition.name).toBe('Coordinate'); expect(durable.definition._durableTasks.map(value => value.name)).toEqual(['Coordinate']);
  const f = fixture([worker('neutral_neutral-worker', ['neutral_inspect:inspect', 'neutral_coordinate:coordinate'])], 'neutral_');
  await waitForHatchetWorkerRegistration(f.client, { workerName: 'neutral-worker', worker: f.handle, ordinary: ['Inspect'], durable: ['Coordinate'], startedAt: Date.now() - 1000 });
});
it.each(['registration-unobserved','worker-absent','worker-inactive','heartbeat-unobserved','actions-missing'] as const)('does not turn a sleep or incomplete registration into Ready (%s)', async check => {
  const selected = worker('neutral-worker',['inspect:inspect']);
  if (check === 'worker-inactive') selected.status = 'PAUSED';
  if (check === 'heartbeat-unobserved') selected.lastHeartbeatAt = '2000-01-01T00:00:00Z';
  if (check === 'actions-missing') selected.actions = ['foreign:foreign'];
  const f = fixture(check === 'worker-absent' ? [worker('foreign-worker',['inspect:inspect'])] : [selected]);
  if (check === 'registration-unobserved') { f.handle._internal.workerId = undefined; }
  await expect(waitForHatchetWorkerRegistration(f.client, { workerName: 'neutral-worker', worker: f.handle, ordinary: ['Inspect'], durable: [], startedAt: Date.now() - 1000, timeoutMs: 20 }))
    .rejects.toThrow(`check=${check}`);
});
it('does not expose provider failures and aborts before a request when already cancelled', async () => {
  const f = fixture([]); f.workerList.mockRejectedValue(new Error('private-provider-token'));
  await expect(waitForHatchetWorkerRegistration(f.client, { workerName: 'neutral-worker', worker: f.handle, ordinary: ['Inspect'], durable: [], startedAt: Date.now(), timeoutMs: 20 }))
    .rejects.toThrow('check=provider-unavailable');
  const controller = new AbortController(); controller.abort(); f.workerList.mockClear();
  await expect(waitForHatchetWorkerRegistration(f.client, { workerName: 'neutral-worker', worker: f.handle, ordinary: ['Inspect'], durable: [], startedAt: Date.now(), signal: controller.signal }))
    .rejects.toThrow('REGISTRATION_ABORTED');
  expect(f.workerList).not.toHaveBeenCalled();
});

it('keeps waiting for positive registration after an empty first provider sample', async () => {
  const f = fixture([worker('neutral-worker', ['inspect:inspect'])]);
  f.workerList.mockResolvedValueOnce({ data: { rows: [] } });
  await waitForHatchetWorkerRegistration(f.client, { workerName: 'neutral-worker', worker: f.handle, ordinary: ['Inspect'], durable: [], startedAt: Date.now() - 1000, timeoutMs: 1500 });
  expect(f.workerList).toHaveBeenCalledTimes(2); expect(f.workerGet).toHaveBeenCalledOnce();
});

it('reports only bounded check/count/timing changes and isolates a failing observer', async () => {
  const f = fixture([worker('neutral-worker',['inspect:inspect'])]);
  const observe = vi.fn(() => { throw new Error('private-observer-message'); });
  await waitForHatchetWorkerRegistration(f.client, { workerName: 'neutral-worker', worker: f.handle, ordinary: ['Inspect'], durable: [], startedAt: Date.now() - 1000, observe });
  expect(observe).toHaveBeenCalledWith({ check: 'confirmed', required: 1, confirmed: 1, elapsedMs: expect.any(Number) });
  expect(JSON.stringify(observe.mock.calls)).not.toContain('neutral-worker');
});

it('ignores an unqualified REST listener timestamp but requires this SDK handle identity', async () => {
  const row = worker('neutral-worker', ['inspect:inspect']); Reflect.deleteProperty(row, 'lastListenerEstablished');
  const f = fixture([row]);
  await waitForHatchetWorkerRegistration(f.client, { workerName: 'neutral-worker', worker: f.handle, ordinary: ['Inspect'], durable: [], startedAt: Date.now() - 1000 });
  const foreign = fixture([{ ...row, metadata: { id: durableId } }]);
  await expect(waitForHatchetWorkerRegistration(foreign.client, { workerName: 'neutral-worker', worker: foreign.handle, ordinary: ['Inspect'], durable: [], startedAt: Date.now() - 1000, timeoutMs: 20 })).rejects.toThrow('worker-absent');
  // typecast: A spread of the real SDK wrapper must lose its instance/issuer origin.
  await expect(waitForHatchetWorkerRegistration(f.client, { workerName: 'neutral-worker', worker: { ...f.handle } as Worker, ordinary: ['Inspect'], durable: [], startedAt: Date.now() - 1000 })).rejects.toThrow('CONFIGURATION_INVALID');
});

it('ends never-registered default confirmation at twenty seconds without provider reads', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  try {
    const f = fixture([]);
    f.handle._internal.workerId = undefined;
    const result = waitForHatchetWorkerRegistration(f.client, { workerName: 'neutral-worker', worker: f.handle,
      ordinary: ['Inspect'], durable: [], startedAt: Date.now() });
    const refused = expect(result).rejects.toThrow('REGISTRATION_TIMEOUT check=registration-unobserved');
    await vi.advanceTimersByTimeAsync(19999);
    expect(f.workerList).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    await refused;
  } finally { vi.useRealTimers(); }
});
