// Real returned provider runtimes over inert SDK methods. No network, engine,
// worker, credentials or complete generated-ingress/idle qualification.
// typecast-file-boundary: Inert clients implement only maintained SDK methods used by these runtime operations.
import { HatchetClient } from '@hatchet-dev/typescript-sdk/v1/index.js';
import { afterEach, expect, it, vi } from 'vitest';
import { createHatchetWorkflowRuntime, createHatchetWorkflowRuntimeFromClient, createHatchetWorkflowRuntimeFromClientFactory } from '../src/index.js';
import { bindLocalDevHatchetDispatchBarrier, bindLocalDevHatchetRuntimeDispatchBarrier } from '../src/local-dev-dispatch-barrier.js';

function fixture() {
  let complete: (id: string) => void = () => {};
  const runId = new Promise<string>(done => { complete = done; });
  const client = {
    runNoWait: vi.fn(async () => ({ runId })),
    workflow: vi.fn(() => ({ schedule: vi.fn(async () => ({ id: 'neutral-timer' })) })),
    events: { push: vi.fn(async () => ({})) },
    cron: { list: vi.fn(async () => ({ rows: [] })), create: vi.fn(async () => ({ metadata: { id: 'neutral-cron' }, cron: '* * * * *', enabled: true })), delete: vi.fn(async () => {}) },
    runs: { get: vi.fn(async () => ({ run: { status: 'COMPLETED', output: { ok: true } } })), cancel: vi.fn(async () => ({})) },
  };
  return { client, complete };
}
const kinds = ['provider', 'factory', 'client'] as const; // typecast: fixed maintained constructors.
const mutations = ['run', 'start', 'schedule', 'reconcileSchedule', 'signal'] as const; // typecast: fixed public dispatch methods.
function selected(kind: typeof kinds[number]) {
  const f = fixture();
  const factory = vi.fn(() => f.client as never);
  const init = vi.spyOn(HatchetClient, 'init').mockImplementation(factory);
  const runtime = kind === 'provider' ? createHatchetWorkflowRuntime({ kind: 'hatchet', tls: false })
    : kind === 'factory' ? createHatchetWorkflowRuntimeFromClientFactory(factory) : createHatchetWorkflowRuntimeFromClient(f.client as never);
  return { ...f, factory, init, runtime };
}
function invoke(runtime: ReturnType<typeof createHatchetWorkflowRuntime>, method: typeof mutations[number]) {
  switch (method) {
    case 'run': return runtime.run('neutral.root.v1', {});
    case 'start': return runtime.start('neutral.root.v1', {});
    case 'schedule': return runtime.schedule('neutral.root.v1', {}, new Date('2026-01-01T00:00:00Z'));
    case 'reconcileSchedule': return runtime.reconcileSchedule('neutral.root.v1', { id: 'neutral-schedule', revision: 'v1', expression: '* * * * *', enabled: true, input: {} });
    case 'signal': return runtime.signal('neutral.root.v1', 'neutral-run', 'changed', {});
  }
}
afterEach(() => vi.restoreAllMocks());

for (const kind of kinds) {
  it.each(mutations)(`binds the exact ${kind} runtime before %s without exposing or constructing its factory`, async method => {
    const f = selected(kind), shape = Object.getOwnPropertyDescriptors(f.runtime); f.complete('neutral-run');
    const barrier = bindLocalDevHatchetRuntimeDispatchBarrier(f.runtime);
    expect(Object.getOwnPropertyDescriptors(f.runtime)).toEqual(shape);
    await barrier.fence();
    await expect(invoke(f.runtime, method)).rejects.toThrow('DISPATCH_FENCED');
    expect(f.factory).not.toHaveBeenCalled(); expect(f.client.runNoWait).not.toHaveBeenCalled();
    expect(f.client.workflow).not.toHaveBeenCalled(); expect(f.client.events.push).not.toHaveBeenCalled(); expect(f.client.cron.list).not.toHaveBeenCalled();
    barrier.resume(); await invoke(f.runtime, method);
    expect(await barrier.close()).toMatchObject({ state: 'closed', acceptedCalls: 1, dispatchDrained: true });
    await expect(invoke(f.runtime, method)).rejects.toThrow('DISPATCH_CLOSED');
    expect(f.factory).toHaveBeenCalledTimes(kind === 'client' ? 0 : 1);
  });

  it(`keeps late ${kind} runtime binding refused even after unbound work completes`, async () => {
    const f = selected(kind); f.complete('neutral-old'); await f.runtime.start('neutral.root.v1', {});
    expect(() => bindLocalDevHatchetRuntimeDispatchBarrier(f.runtime)).toThrow('HISTORY_UNOBSERVED');
  });

  it(`joins the accepted ${kind} runtime dispatch through its actual runId`, async () => {
    const f = selected(kind), barrier = bindLocalDevHatchetRuntimeDispatchBarrier(f.runtime);
    const pending = f.runtime.start('neutral.root.v1', {});
    let joined = false; const fence = barrier.fence().then(value => { joined = true; return value; });
    await Promise.resolve(); expect(joined).toBe(false);
    expect(barrier.observation()).toMatchObject({ activeCalls: 1, acceptedCalls: 1 });
    f.complete('neutral-run'); expect((await pending).id).toBe('neutral-run');
    expect(await fence).toMatchObject({ activeCalls: 0, activeRequests: 0, dispatchDrained: true }); await barrier.close();
  });
}

it('does not register wrappers, copies, inherited runtimes or proxies, and does not inspect them', () => {
  const f = selected('client');
  const hostile = new Proxy({}, { get() { throw Error('NEUTRAL_GET'); }, getPrototypeOf() { throw Error('NEUTRAL_PROTO'); }, ownKeys() { throw Error('NEUTRAL_KEYS'); } });
  for (const candidate of [{ ...f.runtime }, Object.create(f.runtime), new Proxy(f.runtime, {}), hostile, {}]) {
    expect(() => bindLocalDevHatchetRuntimeDispatchBarrier(candidate)).toThrow('RUNTIME_UNREGISTERED');
  }
});

it.each(['client', 'factory'] as const)('keeps the exact %s and returned runtime on one ownership binding', async kind => {
  const f = selected(kind), identity = kind === 'client' ? f.client : f.factory;
  const barrier = bindLocalDevHatchetRuntimeDispatchBarrier(f.runtime);
  expect(() => bindLocalDevHatchetDispatchBarrier(identity)).toThrow('ALREADY_BOUND');
  expect(() => bindLocalDevHatchetRuntimeDispatchBarrier(f.runtime)).toThrow('ALREADY_BOUND');
  await barrier.close();
});

it('does not allow two runtime wrappers over one factory to claim independent fences', async () => {
  const f = selected('factory'), other = createHatchetWorkflowRuntimeFromClientFactory(f.factory);
  const barrier = bindLocalDevHatchetRuntimeDispatchBarrier(f.runtime);
  expect(() => bindLocalDevHatchetRuntimeDispatchBarrier(other)).toThrow('ALREADY_BOUND');
  await barrier.fence(); await expect(other.start('neutral.root.v1', {})).rejects.toThrow('DISPATCH_FENCED');
  expect(f.factory).not.toHaveBeenCalled(); await barrier.close();
});

it('keeps an unrelated returned runtime usable while a hidden provider factory is fenced', async () => {
  const first = selected('provider'), second = fixture(); second.complete('neutral-other');
  const other = createHatchetWorkflowRuntimeFromClient(second.client as never), barrier = bindLocalDevHatchetRuntimeDispatchBarrier(first.runtime);
  await barrier.fence(); expect((await other.start('neutral.root.v1', {})).id).toBe('neutral-other');
  expect(first.init).not.toHaveBeenCalled(); await barrier.close();
});

it('keeps attach, result and cancellation outside a closed runtime dispatch binding', async () => {
  const f = selected('provider'), barrier = bindLocalDevHatchetRuntimeDispatchBarrier(f.runtime); await barrier.close();
  const run = await f.runtime.attach('neutral.root.v1', 'neutral-run', '2026-01-01T00:00:00Z');
  expect(await run.result()).toEqual({ ok: true }); await run.cancel();
  expect(f.client.runNoWait).not.toHaveBeenCalled(); expect(f.client.runs.cancel).toHaveBeenCalledOnce();
  expect(barrier.observation()).toMatchObject({ state: 'closed', acceptedCalls: 0, activeRequests: 0 });
});
