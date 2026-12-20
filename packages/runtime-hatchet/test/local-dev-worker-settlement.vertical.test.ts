// Real pinned SDK action, cancellation and stop methods over inert transport.
// No client connection, worker registration, network, credentials, child or OS signals.
// typecast-file-boundary: The inert InternalWorker prototype fixture supplies exactly the instance fields read by actual SDK action/cancel/stop methods; it does not claim a real registered worker.
import { LegacyDualWorker } from '@hatchet-dev/typescript-sdk/v1/client/worker/deprecated/legacy-worker.js';
import { LegacyV1Worker } from '@hatchet-dev/typescript-sdk/v1/client/worker/deprecated/legacy-v1-worker.js';
import { InternalWorker } from '@hatchet-dev/typescript-sdk/v1/client/worker/worker-internal.js';
import { createAction } from '@hatchet-dev/typescript-sdk/clients/dispatcher/action-listener.js';
import { AssignedAction } from '@hatchet-dev/typescript-sdk/protoc/dispatcher/index.js';
import { afterEach, expect, it, vi } from 'vitest';
import { createLocalDevHatchetCallbackWitness } from '../src/local-dev-worker-execution.js';

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}
function fixture(durable = false, legacy = false) {
  const body = deferred(), entered = deferred(), witness = createLocalDevHatchetCallbackWitness();
  let bodySettled = false;
  const logger = { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() };
  const send = vi.fn(async () => ({})), pause = vi.fn(async () => ({}));
  const unregister = vi.fn(async () => ({})), listenerStop = vi.fn(async () => {});
  const client = { config: { namespace: '', cancellation_warning_threshold: 0,
    cancellation_grace_period: 0, logger: () => logger },
    dispatcher: { sendStepActionEvent: send }, workers: { pause }, durableListener: { stop: listenerStop, cleanupTaskState: vi.fn() } };
  const worker = Object.assign(Object.create(legacy ? LegacyV1Worker.prototype : InternalWorker.prototype), {
    name: 'neutral-worker', workerId: '10000000-0000-4000-8000-000000000001', client, logger,
    contexts: {}, futures: {}, durable_action_set: new Set(durable ? ['neutral:task'] : []), listener: { unregister },
    action_registry: { 'neutral:task': witness.wrap(async () => { entered.resolve(); await body.promise; bodySettled = true; return {}; }) },
  }) as InternalWorker;
  const action = createAction(AssignedAction.fromPartial({ actionId: 'neutral:task', taskName: 'task',
    taskRunExternalId: '10000000-0000-4000-8000-000000000002',
    workflowRunId: '10000000-0000-4000-8000-000000000003',
    actionPayload: '{"input":{}}', getGroupKeyRunId: '', retryCount: 0 }));
  return { worker, action, body, entered, witness, send, pause, unregister, listenerStop, bodySettled: () => bodySettled };
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it.each([false, true])('joins the real SDK body on uncancelled stop (durable=%s)', async durable => {
  const f = fixture(durable), action = f.worker.handleStartStepRun(f.action);
  await f.entered.promise;
  let stopped = false;
  const stop = f.worker.stop().then(() => { stopped = true; });
  try {
    await vi.waitFor(() => expect(f.unregister).toHaveBeenCalledOnce());
    expect(stopped).toBe(false); expect(f.bodySettled()).toBe(false);
    expect(Object.keys(f.worker.futures)).toEqual([f.action.key]);
  } finally { f.body.resolve(); await action; await stop; }
  expect(stopped).toBe(true); expect(f.bodySettled()).toBe(true);
  expect(await f.witness.join()).toMatchObject({ started: 1, active: 0, settled: 1, unobserved: 0 });
  expect(f.send).toHaveBeenCalledTimes(2);
});

it.each([false, true])('does not mistake SDK stop after cancellation cleanup for callback settlement (durable=%s)', async durable => {
  vi.useFakeTimers(); const f = fixture(durable), action = f.worker.handleStartStepRun(f.action);
  await f.entered.promise;
  const underlying = f.worker.futures[f.action.key]?.inner;
  expect(underlying).toBeDefined();
  let underlyingSettled = false, witnessJoined = false;
  const witnessJoin = f.witness.join().then(value => { witnessJoined = true; return value; });
  void underlying?.then(() => { underlyingSettled = true; });
  try {
    const cancellation = f.worker.handleCancelStepRun(f.action);
    await vi.advanceTimersByTimeAsync(0); await cancellation; await action;
    // Actual SDK handleStartStepRun/finally and cancellation cleanup both
    // remove the cancelled wrapper. The underlying callback ignores abort.
    expect(Object.keys(f.worker.futures)).toEqual([]);
    expect(f.bodySettled()).toBe(false); expect(underlyingSettled).toBe(false);
    await f.worker.stop();
    expect(f.pause).toHaveBeenCalledOnce(); expect(f.unregister).toHaveBeenCalledOnce();
    expect(f.bodySettled()).toBe(false); expect(underlyingSettled).toBe(false);
    expect(witnessJoined).toBe(false);
    expect(f.witness.observation()).toMatchObject({ started: 1, active: 1, settled: 0, unobserved: 0 });
    // Only STARTED was sent; no fake completion/engine status is inferred.
    expect(f.send).toHaveBeenCalledOnce();
  } finally { f.body.resolve(); await underlying; await witnessJoin; }
  expect(witnessJoined).toBe(true);
  expect(await witnessJoin).toMatchObject({ active: 0, settled: 1, unobserved: 0 });
  expect(f.bodySettled()).toBe(true); expect(underlyingSettled).toBe(true);
});


it.each([false, true])('joins both legacy worker groups but still cannot prove a cancelled callback settled (cancelDurable=%s)', async cancelDurable => {
  vi.useFakeTimers(); const ordinary = fixture(false, true), durable = fixture(true, true);
  // Actual dual-worker stop dispatches to both actual inherited stop methods.
  const dual = new LegacyDualWorker('neutral-worker', ordinary.worker as LegacyV1Worker, durable.worker as LegacyV1Worker);
  const ordinaryAction = ordinary.worker.handleStartStepRun(ordinary.action);
  const durableAction = durable.worker.handleStartStepRun(durable.action);
  await Promise.all([ordinary.entered.promise, durable.entered.promise]);
  const cancelled = cancelDurable ? durable : ordinary, remaining = cancelDurable ? ordinary : durable;
  const underlying = cancelled.worker.futures[cancelled.action.key]?.inner;
  try {
    const cancellation = cancelled.worker.handleCancelStepRun(cancelled.action);
    await vi.advanceTimersByTimeAsync(0); await cancellation;
    let stopped = false; const stop = dual.stop().then(() => { stopped = true; });
    await vi.advanceTimersByTimeAsync(0);
    expect(ordinary.unregister).toHaveBeenCalledOnce(); expect(durable.unregister).toHaveBeenCalledOnce();
    expect(stopped).toBe(false);
    remaining.body.resolve(); await stop;
    expect(stopped).toBe(true); expect(remaining.bodySettled()).toBe(true);
    expect(cancelled.bodySettled()).toBe(false);
    expect(cancelled.witness.observation()).toMatchObject({ active: 1, settled: 0 });
    expect(await remaining.witness.join()).toMatchObject({ active: 0, settled: 1 });
  } finally {
    ordinary.body.resolve(); durable.body.resolve();
    await Promise.all([underlying, ordinaryAction, durableAction]);
  }
  expect(ordinary.bodySettled()).toBe(true); expect(durable.bodySettled()).toBe(true);
  expect(await cancelled.witness.join()).toMatchObject({ active: 0, settled: 1, unobserved: 0 });
});
