// Actual maintained runtime and barrier over inert SDK-shaped methods. No
// network, engine, worker, credentials, process or provider-idleness proof.
// typecast-file-boundary: Partial inert clients implement only the SDK methods exercised by the maintained runtime adapter.
import { AsyncResource } from 'node:async_hooks';
import { createHatchetWorkflowRuntimeFromClient, createHatchetWorkflowRuntimeFromClientFactory } from '../src/index.js';
import { bindLocalDevHatchetDispatchBarrier, withLocalDevHatchetDispatch } from '../src/local-dev-dispatch-barrier.js';
import { afterEach, expect, it, vi } from 'vitest';

function deferred<T>() {
  let resolve: (value: T) => void = () => {};
  const promise = new Promise<T>(done => { resolve = done; }); return { promise,resolve };
}
function clientFixture() {
  const runId = deferred<string>(),output = deferred<unknown>();
  const client = { runNoWait:vi.fn(async () => ({ runId:runId.promise })),
    workflow:vi.fn(() => ({ schedule:vi.fn(async () => ({ metadata:{ id:'neutral-timer' } })) })),
    events:{ push:vi.fn(async () => ({})) },
    cron:{ list:vi.fn(async () => ({ rows:[] })),create:vi.fn(async () => ({ metadata:{ id:'neutral-cron' },cron:'* * * * *',enabled:true })),delete:vi.fn(async () => {}) },
    runs:{ get:vi.fn(() => output.promise),cancel:vi.fn(async () => ({})) } };
  return { client,runId,output };
}
const spec = { id:'neutral-schedule',revision:'v1',expression:'* * * * *',enabled:true,input:{} };
const mutations = ['run','start','schedule','reconcileSchedule','signal'] as const; // typecast: fixed maintained runtime entrypoints.
function invoke(runtime: ReturnType<typeof createHatchetWorkflowRuntimeFromClientFactory>, operation: typeof mutations[number]) {
  switch (operation) {
    case 'run':return runtime.run('neutral.root.v1',{});
    case 'start':return runtime.start('neutral.root.v1',{});
    case 'schedule':return runtime.schedule('neutral.root.v1',{},new Date('2026-01-01T00:00:00Z'));
    case 'reconcileSchedule':return runtime.reconcileSchedule('neutral.root.v1',spec);
    case 'signal':return runtime.signal('neutral.root.v1','neutral-run','changed',{});
  }
}
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

it.each(mutations)('fences factory %s before creating a new SDK client and permits it again only after resume', async operation => {
  const f=clientFixture();f.runId.resolve('neutral-run');f.output.resolve({ run:{ status:'COMPLETED',output:{ ok:true } } });
  const factory=vi.fn(() => f.client as never),runtime=createHatchetWorkflowRuntimeFromClientFactory(factory),barrier=bindLocalDevHatchetDispatchBarrier(factory);
  await barrier.fence();
  await expect(invoke(runtime,operation)).rejects.toThrow('DISPATCH_FENCED');
  expect(factory).not.toHaveBeenCalled(); expect(f.client.runNoWait).not.toHaveBeenCalled();
  barrier.resume();await invoke(runtime,operation);expect(factory).toHaveBeenCalledOnce();
  expect(await barrier.close()).toMatchObject({ acceptedCalls:1,activeCalls:0,activeRequests:0,dispatchDrained:true });
});

it.each(mutations)('keeps closed factory %s closed before client construction', async operation => {
  const f=clientFixture(),factory=vi.fn(() => f.client as never),runtime=createHatchetWorkflowRuntimeFromClientFactory(factory),barrier=bindLocalDevHatchetDispatchBarrier(factory);
  await barrier.close();await expect(invoke(runtime,operation)).rejects.toThrow('DISPATCH_CLOSED');
  expect(factory).not.toHaveBeenCalled();expect(barrier.observation()).toMatchObject({ state:'closed',acceptedCalls:0,dispatchDrained:true });
});

it('joins every fresh factory client and actual runId completion without multiplying accepted calls', async () => {
  const a=clientFixture(),b=clientFixture();let next=0;
  const factory=vi.fn(() => (next++===0 ? a.client:b.client) as never);
  const runtime=createHatchetWorkflowRuntimeFromClientFactory(factory),barrier=bindLocalDevHatchetDispatchBarrier(factory);
  const first=runtime.start('neutral.root.v1',{}),second=runtime.start('neutral.root.v1',{});
  await vi.waitFor(() => expect(b.client.runNoWait).toHaveBeenCalledOnce());
  let joined=false;const fence=barrier.fence().then(value => { joined=true;return value; });
  expect(barrier.observation()).toMatchObject({ acceptedCalls:2,activeCalls:2,dispatchDrained:false });
  a.runId.resolve('neutral-a');expect((await first).id).toBe('neutral-a');expect(joined).toBe(false);
  await expect(runtime.start('neutral.root.v1',{})).rejects.toThrow('DISPATCH_FENCED');expect(factory).toHaveBeenCalledTimes(2);
  b.runId.resolve('neutral-b');expect((await second).id).toBe('neutral-b');
  expect(await fence).toMatchObject({ acceptedCalls:2,activeCalls:0,activeRequests:0,dispatchDrained:true });
  await barrier.close();
});

it.each(mutations)('allows admitted factory %s to finish when the fence arrives during construction', async operation => {
  const f=clientFixture();f.runId.resolve('neutral-run');f.output.resolve({ run:{ status:'COMPLETED',output:{ ok:true } } });
  let barrier:ReturnType<typeof bindLocalDevHatchetDispatchBarrier>,fence:Promise<unknown>|undefined;
  const factory=vi.fn(() => { fence=barrier.fence();return f.client as never; });
  const runtime=createHatchetWorkflowRuntimeFromClientFactory(factory);barrier=bindLocalDevHatchetDispatchBarrier(factory);
  await expect(invoke(runtime,operation).then(() => true)).resolves.toBe(true);
  expect(fence).toBeDefined();await fence;expect(factory).toHaveBeenCalledOnce();
  expect(barrier.observation()).toMatchObject({ acceptedCalls:1,activeCalls:0,activeRequests:0,state:'fenced' });await barrier.close();
});

it('joins only factory dispatch and leaves the actual workflow result wait outside the barrier', async () => {
  const f=clientFixture();f.runId.resolve('neutral-running');const factory=vi.fn(() => f.client as never);
  const runtime=createHatchetWorkflowRuntimeFromClientFactory(factory),barrier=bindLocalDevHatchetDispatchBarrier(factory);
  let done=false;const result=runtime.run('neutral.root.v1',{}).then(value => { done=true;return value; });
  await vi.waitFor(() => expect(f.client.runs.get).toHaveBeenCalledOnce());
  expect(await barrier.fence()).toMatchObject({ dispatchDrained:true,activeCalls:0,acceptedCalls:1 });expect(done).toBe(false);
  f.output.resolve({ run:{ status:'COMPLETED',output:{ ok:true } } });expect(await result).toEqual({ ok:true });await barrier.close();
});

it('keeps attach, observe, result and explicit cancellation available after factory close', async () => {
  const f=clientFixture();f.output.resolve({ run:{ status:'COMPLETED',output:{ ok:true } } });const factory=vi.fn(() => f.client as never);
  const runtime=createHatchetWorkflowRuntimeFromClientFactory(factory),barrier=bindLocalDevHatchetDispatchBarrier(factory);await barrier.close();
  const run=await runtime.attach('neutral.root.v1','neutral-run','2026-01-01T00:00:00Z');
  await run.cancel();expect(await run.result()).toEqual({ ok:true });
  if (!run.observe) throw Error('NEUTRAL_OBSERVE_MISSING');await run.observe();
  expect(factory).toHaveBeenCalledOnce();expect(f.client.runs.cancel).toHaveBeenCalledOnce();
  expect(f.client.runNoWait).not.toHaveBeenCalled();expect(barrier.observation()).toMatchObject({ state:'closed',acceptedCalls:0,activeRequests:0 });
});

it('retains timed-out factory SDK work through its late reference/runId settlement', async () => {
  vi.useFakeTimers();const f=clientFixture(),reference=deferred<{ runId:Promise<string> }>();f.client.runNoWait.mockImplementation(() => reference.promise);
  const factory=vi.fn(() => f.client as never),runtime=createHatchetWorkflowRuntimeFromClientFactory(factory),barrier=bindLocalDevHatchetDispatchBarrier(factory);
  const failed=runtime.start('neutral.root.v1',{}).catch(cause => cause);await vi.advanceTimersByTimeAsync(30_001);
  expect(await failed).toMatchObject({ failure:'timeout' });expect(barrier.observation()).toMatchObject({ activeCalls:0,activeRequests:1,failedCalls:1 });
  let joined=false;const close=barrier.close().then(value => { joined=true;return value; });
  reference.resolve({ runId:f.runId.promise });await vi.advanceTimersByTimeAsync(0);expect(joined).toBe(false);
  f.runId.resolve('neutral-late');expect(await close).toMatchObject({ state:'closed',activeRequests:0,dispatchDrained:true });
});

it('rechecks a saved public caller at call time without inheriting an earlier async admission', async () => {
  const f=clientFixture();f.runId.resolve('neutral-run');let late:(() => Promise<unknown>)|undefined;
  const factory=vi.fn(() => { late=AsyncResource.bind(() => runtime.start('neutral.root.v1',{}));return f.client as never; });
  const runtime=createHatchetWorkflowRuntimeFromClientFactory(factory),barrier=bindLocalDevHatchetDispatchBarrier(factory);
  await runtime.start('neutral.root.v1',{});await barrier.fence();barrier.resume();if (!late) throw Error('NEUTRAL_LATE_CALLBACK');
  expect((await late())).toMatchObject({ id:'neutral-run' });expect(factory).toHaveBeenCalledTimes(2);
  await barrier.fence();await expect(late()).rejects.toThrow('DISPATCH_FENCED');expect(factory).toHaveBeenCalledTimes(2);await barrier.close();
});

it('refuses stealing a client bound to another exact owner and leaves that owner usable', async () => {
  const f=clientFixture();f.runId.resolve('neutral-run');const first=bindLocalDevHatchetDispatchBarrier(f.client);
  const factory=vi.fn(() => f.client as never),runtime=createHatchetWorkflowRuntimeFromClientFactory(factory),second=bindLocalDevHatchetDispatchBarrier(factory);
  await expect(runtime.start('neutral.root.v1',{})).rejects.toThrow('BINDING_CONFLICT');expect(f.client.runNoWait).not.toHaveBeenCalled();
  expect((await createHatchetWorkflowRuntimeFromClient(f.client as never).start('neutral.root.v1',{})).id).toBe('neutral-run');
  expect((await first.fence()).acceptedCalls).toBe(1);await first.close();await second.close();
});

it('does not let one admitted factory bypass a different fenced owner', async () => {
  const f=clientFixture(),factory=vi.fn(() => f.client as never),runtime=createHatchetWorkflowRuntimeFromClientFactory(factory);
  const firstFactory=() => {},first=bindLocalDevHatchetDispatchBarrier(firstFactory),second=bindLocalDevHatchetDispatchBarrier(factory);
  await second.fence();await expect(withLocalDevHatchetDispatch(firstFactory,() => runtime.start('neutral.root.v1',{}))).rejects.toThrow('DISPATCH_FENCED');
  expect(factory).not.toHaveBeenCalled();await first.close();await second.close();
});


it('rejects a new reentrant public dispatch after fence rather than inheriting the constructor admission', async () => {
  const f=clientFixture();f.runId.resolve('neutral-run');let nested:Promise<unknown>|undefined;
  const factory=vi.fn(() => {
    if (factory.mock.calls.length===1) {
      void barrier.fence();nested=runtime.start('neutral.root.v1',{}).catch(cause => cause);
    }
    return f.client as never;
  });
  const runtime=createHatchetWorkflowRuntimeFromClientFactory(factory),barrier=bindLocalDevHatchetDispatchBarrier(factory);
  const first=runtime.start('neutral.root.v1',{}).catch(cause => cause);await first;
  expect(nested).toBeDefined();expect(await nested).toMatchObject({ message:expect.stringContaining('DISPATCH_FENCED') });
  expect(factory).toHaveBeenCalledOnce();await barrier.close();
});


it.each(['client','factory'] as const)('refuses attaching a new barrier after unobserved %s dispatch has already started', async kind => {
  const f=clientFixture(),factory=() => f.client as never;
  const runtime=kind==='factory' ? createHatchetWorkflowRuntimeFromClientFactory(factory) : createHatchetWorkflowRuntimeFromClient(f.client as never);
  const pending=runtime.start('neutral.root.v1',{});await vi.waitFor(() => expect(f.client.runNoWait).toHaveBeenCalledOnce());
  expect(() => bindLocalDevHatchetDispatchBarrier(kind==='factory' ? factory:f.client)).toThrow('HISTORY_UNOBSERVED');
  f.runId.resolve('neutral-old');expect((await pending).id).toBe('neutral-old');
});

it('refuses aliasing a previously unbound factory client into a fresh owner', async () => {
  const f=clientFixture(),unboundFactory=() => f.client as never;
  const old=createHatchetWorkflowRuntimeFromClientFactory(unboundFactory).start('neutral.root.v1',{});
  await vi.waitFor(() => expect(f.client.runNoWait).toHaveBeenCalledOnce());
  const selectedFactory=vi.fn(() => f.client as never),barrier=bindLocalDevHatchetDispatchBarrier(selectedFactory);
  await expect(createHatchetWorkflowRuntimeFromClientFactory(selectedFactory).start('neutral.root.v1',{})).rejects.toThrow('HISTORY_UNOBSERVED');
  expect(f.client.runNoWait).toHaveBeenCalledOnce();f.runId.resolve('neutral-old');await old;await barrier.close();
});


it('keeps every issued factory client on the same fence without affecting an unrelated client', async () => {
  const a=clientFixture(),b=clientFixture(),other=clientFixture();a.runId.resolve('neutral-a');b.runId.resolve('neutral-b');other.runId.resolve('neutral-other');let next=0;
  const factory=vi.fn(() => (next++===0 ? a.client:b.client) as never),runtime=createHatchetWorkflowRuntimeFromClientFactory(factory),barrier=bindLocalDevHatchetDispatchBarrier(factory);
  await runtime.start('neutral.root.v1',{});await runtime.start('neutral.root.v1',{});await barrier.fence();
  for (const client of [a.client,b.client]) await expect(createHatchetWorkflowRuntimeFromClient(client as never).start('neutral.root.v1',{})).rejects.toThrow('DISPATCH_FENCED');
  expect(a.client.runNoWait).toHaveBeenCalledOnce();expect(b.client.runNoWait).toHaveBeenCalledOnce();
  expect((await createHatchetWorkflowRuntimeFromClient(other.client as never).start('neutral.root.v1',{})).id).toBe('neutral-other');await barrier.close();
});


it('refuses post hoc adoption after an unbound factory operation has already completed', async () => {
  const f=clientFixture();f.runId.resolve('neutral-old');const factory=() => f.client as never;
  await createHatchetWorkflowRuntimeFromClientFactory(factory).start('neutral.root.v1',{});
  expect(() => bindLocalDevHatchetDispatchBarrier(factory)).toThrow('HISTORY_UNOBSERVED');
  expect(() => bindLocalDevHatchetDispatchBarrier(f.client)).toThrow('HISTORY_UNOBSERVED');
});

it('refuses a completed unbound client history when a different factory tries to inherit it', async () => {
  const f=clientFixture();f.runId.resolve('neutral-old');
  await createHatchetWorkflowRuntimeFromClient(f.client as never).start('neutral.root.v1',{});
  const factory=() => f.client as never,barrier=bindLocalDevHatchetDispatchBarrier(factory);
  try { await expect(createHatchetWorkflowRuntimeFromClientFactory(factory).start('neutral.root.v1',{})).rejects.toThrow('HISTORY_UNOBSERVED'); }
  finally { await barrier.close(); }
});


it('retains root candidates from all fresh clients in the exact factory owner only', async () => {
  const a = clientFixture(), b = clientFixture(); let next = 0;
  const factory = vi.fn(() => (next++ === 0 ? a.client : b.client) as never);
  const runtime = createHatchetWorkflowRuntimeFromClientFactory(factory), barrier = bindLocalDevHatchetDispatchBarrier(factory);
  const first = runtime.start('neutral.root.v1', {}), second = runtime.start('neutral.root.v1', {});
  await vi.waitFor(() => expect(b.client.runNoWait).toHaveBeenCalledOnce());
  expect(barrier.acceptedRuns().entries.map(entry => entry.phase)).toEqual(['awaiting-run-id', 'awaiting-run-id']);
  const idA = '11111111-2222-4333-8444-555555555555', idB = '11111111-2222-4333-8444-666666666666';
  b.runId.resolve(idB); await second; a.runId.resolve(idA); await first; await barrier.fence();
  expect(barrier.acceptedRuns().entries).toEqual([
    { sequence: 0, phase: 'identified', runId: idA }, { sequence: 1, phase: 'identified', runId: idB },
  ]);
  const other = clientFixture(), otherBarrier = bindLocalDevHatchetDispatchBarrier(other.client);
  expect(otherBarrier.acceptedRuns().entries).toEqual([]);
  await barrier.close(); await otherBarrier.close();
});
