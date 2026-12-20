// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { applicationAlchemyOperationalIdentity } from '@archimancy/deployment-alchemy/operational-identity';
import { afterEach, expect, it, vi } from 'vitest';
const state = vi.hoisted(() => ({ current: undefined as InertWorker | undefined, replyStop: false }));
interface InertWorker { readonly terminate: ReturnType<typeof vi.fn>; readonly workerData: { maximumParentStallMs: number }; finish(code?: number): void; }
vi.mock('node:worker_threads', () => ({ Worker: class {
  readonly stdout = { resume() {} }; readonly stderr = { resume() {} };
  private readonly listeners = new Map<string, ((value: unknown) => void)[]>();
  private finishTermination!: (value: number) => void;
  private readonly terminated = new Promise<number>(resolve => { this.finishTermination = resolve; });
  readonly terminate = vi.fn(() => this.terminated);
  constructor(_source: URL, readonly options: { workerData: { maximumParentStallMs: number } }) { state.current = this; queueMicrotask(() => this.emit('message', { kind: 'ready' })); }
  get workerData() { return this.options.workerData; }
  on(name: string, callback: (value: unknown) => void) {
    const listeners = this.listeners.get(name) ?? []; listeners.push(callback); this.listeners.set(name, listeners);
  }
  private emit(name: string, value: unknown) { for (const callback of this.listeners.get(name) ?? []) callback(value); }
  postMessage(value: { kind: string; id: number }) {
    if (state.replyStop && value.kind === 'stop') queueMicrotask(() => {
      this.emit('message', { kind: 'reply', id: value.id, ok: true }); this.finish(0);
    });
  }
  finish(code = 1) { this.emit('exit', code); this.finishTermination(code); }
} }));
import { createLocalNativeClaimKeeper } from '../src/local-native-claim-keeper.js';
afterEach(() => { state.replyStop = false; vi.useRealTimers(); });
it('bounds an unresponsive stop but joins termination before reporting failure', async () => {
  vi.useFakeTimers(); const keeper = await createLocalNativeClaimKeeper('/private/tmp/inert-keeper');
  expect(state.current?.workerData.maximumParentStallMs).toBe(1_200_000);
  let settled = false;
  const original = keeper.stop(); expect(keeper.stop()).toBe(original);
  const stopping = original.finally(() => { settled = true; });
  const assertion = expect(stopping).rejects.toThrow('LOCAL_NATIVE_OPERATION_KEEPER_STOP_TIMEOUT');
  await vi.advanceTimersByTimeAsync(5000);
  expect(state.current?.terminate).toHaveBeenCalledOnce(); expect(settled).toBe(false);
  state.current?.finish(); await assertion; expect(settled).toBe(true);
});


it('classifies an unresponsive activation and settles pending RPCs on forced exit', async () => {
  vi.useFakeTimers(); const keeper = await createLocalNativeClaimKeeper('/private/tmp/inert-keeper');
  const claim = { ...applicationAlchemyOperationalIdentity({ application: 'neutral', name: 'development' }), owner: 'owner', token: 'token', epoch: 1 };
  const reported = vi.fn(); const activation = keeper.activate(claim, 30000, reported);
  const assertion = expect(activation).rejects.toMatchObject({ code: 'LOCAL_NATIVE_OPERATION_CLAIM_LOST', reason: 'worker-timeout', check: 'heartbeat' });
  await vi.advanceTimersByTimeAsync(5000); await assertion; expect(reported).toHaveBeenCalledOnce();
  const stopped = keeper.stop(); const stopAssertion = expect(stopped).rejects.toThrow('LOCAL_NATIVE_OPERATION_CLAIM_LOST');
  state.current?.finish(); await stopAssertion;
});


it('captures privileged data-only progress policy before startup and refuses invalid fields without invoking getters', async () => {
  const policy = { maximumParentStallMs: 250 };
  const opening = createLocalNativeClaimKeeper('/private/tmp/inert-policy', policy); policy.maximumParentStallMs = 500;
  const keeper = await opening; expect(state.current?.workerData.maximumParentStallMs).toBe(250);
  const worker = state.current;
  const getter = vi.fn(() => 250);
  const invalid = [{ maximumParentStallMs: 0 }, { maximumParentStallMs: 99 }, { maximumParentStallMs: 1_200_001 },
    { maximumParentStallMs: NaN }, { maximumParentStallMs: 1.5 }, { maximumParentStallMs: 250, extra: true },
    { get maximumParentStallMs() { return getter(); } }];
  for (const value of invalid) await expect(createLocalNativeClaimKeeper('/private/tmp/inert-policy', value)).rejects.toThrow('LOCAL_NATIVE_OPERATION_KEEPER_POLICY_INVALID');
  expect(getter).not.toHaveBeenCalled(); expect(state.current).toBe(worker);
  state.current?.finish(); await keeper.stop();
});

it('rejects repeated or stopped activation before creating an unreachable parent ticker', async () => {
  vi.useFakeTimers(); const keeper = await createLocalNativeClaimKeeper('/private/tmp/inert-once');
  const claim = { ...applicationAlchemyOperationalIdentity({ application: 'neutral', name: 'development' }), owner: 'owner', token: 'token', epoch: 1 };
  const first = keeper.activate(claim, 30000, () => {}); const assertion = expect(first).rejects.toThrow('LOCAL_NATIVE_OPERATION_CLAIM_LOST');
  const timers = vi.getTimerCount();
  await expect(keeper.activate(claim, 30000, () => {})).rejects.toThrow('LOCAL_NATIVE_OPERATION_KEEPER_ACTIVATION_INVALID');
  expect(vi.getTimerCount()).toBe(timers);
  await vi.advanceTimersByTimeAsync(5000); await assertion; state.current?.finish(); await keeper.stop();
  expect(vi.getTimerCount()).toBe(0);
  await expect(keeper.activate(claim, 30000, () => {})).rejects.toThrow('LOCAL_NATIVE_OPERATION_CLAIM_LOST');
  expect(vi.getTimerCount()).toBe(0);
});


it('accepts the finite host ceiling and rejects its successor before creating another Worker', async () => {
  const keeper = await createLocalNativeClaimKeeper('/private/tmp/inert-ceiling', { maximumParentStallMs: 1_200_000 });
  expect(state.current?.workerData.maximumParentStallMs).toBe(1_200_000);
  const worker = state.current;
  await expect(createLocalNativeClaimKeeper('/private/tmp/inert-ceiling', { maximumParentStallMs: 1_200_001 }))
    .rejects.toThrow('LOCAL_NATIVE_OPERATION_KEEPER_POLICY_INVALID');
  expect(state.current).toBe(worker); state.current?.finish(); await keeper.stop();
});


it('joins acknowledged exit zero without redundantly terminating an already exited worker', async () => {
  state.replyStop = true;
  const keeper = await createLocalNativeClaimKeeper('/private/tmp/inert-exited-keeper');
  await keeper.stop();
  expect(state.current?.terminate).not.toHaveBeenCalled();
});
