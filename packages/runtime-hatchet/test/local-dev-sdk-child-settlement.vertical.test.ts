// Actual pinned SDK child dispatch + callback-wait methods, inert transports.
// No client initialization, worker start, listener connection, provider or OS effect.
// typecast-file-boundary: Prototype-only SDK contexts/listener supply the exact fields read by real methods; no genuine worker/engine identity is claimed.
import { DurableContext } from '@hatchet-dev/typescript-sdk/v1/client/worker/context.js';
import { DurableListenerClient } from '@hatchet-dev/typescript-sdk/clients/listeners/durable-listener/durable-listener-client.js';
import { expect, it, vi } from 'vitest';
import { createLocalDevHatchetParentChildWitness } from '../src/local-dev-worker-children.js';
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; }); return { promise, resolve };
}
type Callback = { payload?: object; isFailure?: boolean; errorMessage?: string };
function fixture(eviction = true) {
  const ack = deferred<{ runEntries: { branchId: number; nodeId: number }[] }>(), output = deferred<object>();
  const callbacks = new Map<string, ReturnType<typeof deferred<Callback>>>(), poll = vi.fn(), send = vi.fn(() => ack.promise);
  const listener = Object.assign(Object.create(DurableListenerClient.prototype), {
    _bufferedCompletions: new Map(), _pendingCallbacks: callbacks, _pollWorkerStatus: poll, sendEvent: send,
  }) as DurableListenerClient;
  let idReads = 0;
  const reference = { get runId() { idReads++; return Promise.resolve('10000000-0000-4000-8000-000000000004'); }, output: output.promise, defaultSignal: undefined as AbortSignal | undefined };
  const run = vi.fn(async () => reference), controller = new AbortController();
  const context = Object.assign(Object.create(DurableContext.prototype), { controller, spawnIndex: 0,
    action: { key: 'neutral-action', workflowRunId: '10000000-0000-4000-8000-000000000001', taskRunExternalId: '10000000-0000-4000-8000-000000000002', durableTaskInvocationCount: 1 },
    v1: { config: { namespace: '' }, admin: { runWorkflow: run } }, _durableListener: listener,
    _engineVersion: eviction ? 'v0.94.10' : undefined,
  }) as DurableContext<object>;
  const witness = createLocalDevHatchetParentChildWitness();
  const invoke = witness.wrap(async (_input: undefined, ctx: DurableContext<object>) => witness.child(ctx, () => ctx.spawnChild('Neutral.Child', {}, { key: 'neutral-key' })));
  return { context, witness, invoke, ack, callbacks, send, run, reference, controller, output, idReads: () => idReads };
}
it('observes actual eviction child result waiting without inventing an acknowledged child run ID', async () => {
  const f = fixture(), result = f.invoke(undefined, f.context);
  expect(f.send).toHaveBeenCalledExactlyOnceWith('10000000-0000-4000-8000-000000000002', 1,
    { kind: 'runChildren', triggerOpts: [expect.objectContaining({ name: 'neutral.child', parentId: '10000000-0000-4000-8000-000000000001', childIndex: 0, childKey: 'neutral-key' })] });
  f.ack.resolve({ runEntries: [{ branchId: 1, nodeId: 2 }] });
  await vi.waitFor(() => expect(f.callbacks.size).toBe(1));
  let joined = false; const joining = f.witness.join().then(value => { joined = true; return value; });
  await Promise.resolve(); expect(joined).toBe(false);
  const callback = [...f.callbacks.values()][0]; if (!callback) throw new Error('NEUTRAL_CALLBACK');
  callback.resolve({ payload: { ok: true } }); expect(await result).toEqual({ ok: true });
  const observed = await joining; expect(observed).toMatchObject({ parents: { settled: 1 }, children: { settled: 1, failed: 0 } });
  expect(observed).not.toHaveProperty('runId'); expect(observed).not.toHaveProperty('materialized'); expect(f.run).not.toHaveBeenCalled();
});
it.each(['before-ack', 'after-ack'])('keeps real callback-wait abort distinct from child-engine settlement (%s)', async phase => {
  const f = fixture(), failed = f.invoke(undefined, f.context).then(() => undefined, cause => cause);
  if (phase === 'after-ack') {
    f.ack.resolve({ runEntries: [{ branchId: 1, nodeId: 2 }] });
    await vi.waitFor(() => expect(f.callbacks.size).toBe(1));
  }
  f.controller.abort();
  if (phase === 'before-ack') f.ack.resolve({ runEntries: [{ branchId: 1, nodeId: 2 }] });
  expect(await failed).toMatchObject({ name: 'AbortError' });
  const observed = await f.witness.join();
  expect(observed).toMatchObject({ parents: { active: 0, failed: 1 }, children: { active: 0, failed: 1 } });
  // The real listener's underlying deferred is still pending. An aborted local
  // wait supplies no cancellation or terminal evidence for an engine child.
  expect(f.callbacks.size).toBe(1); expect(f.send).toHaveBeenCalledOnce();
  expect(observed).not.toHaveProperty('idle'); expect(observed).not.toHaveProperty('materialized');
  for (const callback of f.callbacks.values()) callback.resolve({ payload: { late: true } });
  await Promise.resolve(); expect(f.witness.observation().children.failed).toBe(1);
});
it('preserves the actual legacy child output path without reading/returning its internal run ID', async () => {
  const f = fixture(false), returned = f.invoke(undefined, f.context);
  await vi.waitFor(() => expect(f.run).toHaveBeenCalledOnce());
  expect(f.reference.defaultSignal).toBe(f.controller.signal); expect(f.idReads()).toBe(0);
  expect(f.send).not.toHaveBeenCalled(); expect(f.witness.observation().children.active).toBe(1);
  const output = { legacy: true }; f.output.resolve(output); expect(await returned).toBe(output);
  expect(await f.witness.join()).toMatchObject({ children: { settled: 1, failed: 0 } }); expect(f.idReads()).toBe(0);
});
