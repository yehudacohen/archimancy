// Real supplier runtime/timeout/schedule paths over inert SDK-shaped methods.
// No Hatchet engine, network, credentials, Worker or application child.
// typecast-file-boundary: Minimal SDK fakes are narrowed to the maintained client seam; no provider identity or admission authority is claimed.
import { createHatchetWorkflowRuntimeFromClient, reconcileHatchetWorkflowSchedule } from '../src/index.js';
import { bindLocalDevHatchetDispatchBarrier, withLocalDevHatchetDispatch } from '../src/local-dev-dispatch-barrier.js';
import { afterEach, expect, it, vi } from 'vitest';

function deferred<T>() {
  let resolve: (value: T) => void = () => {}, reject: (reason: unknown) => void = () => {};
  const promise = new Promise<T>((done, failed) => { resolve = done; reject = failed; });
  return { promise, resolve, reject };
}
function fixture() {
  const runId = deferred<string>(), output = deferred<unknown>();
  const client = { runNoWait: vi.fn(async () => ({ runId: runId.promise })),
    workflow: vi.fn(() => ({ schedule: vi.fn(async () => ({ metadata: { id: 'timer-1' } })) })),
    events: { push: vi.fn(async () => ({})) },
    cron: { list: vi.fn(async () => ({ rows: [] })), delete: vi.fn(async () => {}), create: vi.fn(async () => ({ metadata: { id: 'cron-1' }, cron: '* * * * *', enabled: true })) },
    runs: { get: vi.fn(() => output.promise), cancel: vi.fn(async () => ({})) } };
  const runtime = createHatchetWorkflowRuntimeFromClient(client as never);
  const barrier = bindLocalDevHatchetDispatchBarrier(client);
  return { client, runtime, barrier, runId, output };
}
afterEach(() => vi.useRealTimers());

it('joins the actual dispatch runId before reporting local drain and rejects later roots before SDK effects', async () => {
  const f = fixture(), pending = f.runtime.start('neutral.root.v1', {});
  await vi.waitFor(() => expect(f.client.runNoWait).toHaveBeenCalledOnce());
  let drained = false; const fence = f.barrier.fence().then(value => { drained = true; return value; });
  await expect(f.runtime.start('neutral.root.v1', {})).rejects.toThrow('DISPATCH_FENCED');
  await expect(f.runtime.run('neutral.root.v1', {})).rejects.toThrow('DISPATCH_FENCED');
  expect(f.client.runNoWait).toHaveBeenCalledOnce(); expect(drained).toBe(false);
  expect(() => f.barrier.resume()).toThrow('RESUME_UNCONFIRMED');
  f.runId.resolve('neutral-run-1'); expect((await pending).id).toBe('neutral-run-1');
  expect(await fence).toMatchObject({ state: 'fenced', activeCalls: 0, activeRequests: 0, dispatchDrained: true });
  f.barrier.resume(); await f.runtime.start('neutral.root.v1', {});
  expect(f.client.runNoWait).toHaveBeenCalledTimes(2);
  await f.barrier.close();
});

it('does not confuse a running workflow/result wait with dispatch drain or cancel it', async () => {
  const f = fixture(); f.runId.resolve('neutral-running');
  const pending = f.runtime.run('neutral.root.v1', {}, undefined, { timeoutMs: 1000, pollIntervalMs: 1 });
  await vi.waitFor(() => expect(f.client.runs.get).toHaveBeenCalledOnce());
  expect(await f.barrier.fence()).toMatchObject({ dispatchDrained: true, activeCalls: 0 });
  expect(f.client.runs.cancel).not.toHaveBeenCalled();
  // Provider history still contains a running root. Local drain alone must
  // never qualify its worker for replacement (the provider gate is separate).
  f.output.resolve({ run: { status: 'COMPLETED', output: { ok: true } } });
  expect(await pending).toEqual({ ok: true }); await f.barrier.close();
});

it('keeps a timed-out SDK request in flight until it actually settles, including a late runId reference', async () => {
  vi.useFakeTimers(); const f = fixture(), reference = deferred<{ runId: Promise<string> }>();
  f.client.runNoWait.mockImplementation(() => reference.promise);
  const failed = f.runtime.start('neutral.root.v1', {}).then(() => undefined, cause => cause);
  await vi.advanceTimersByTimeAsync(30_001);
  expect(await failed).toMatchObject({ failure: 'timeout' });
  let drained = false; const joining = f.barrier.close(); expect(f.barrier.close()).toBe(joining);
  const close = joining.then(value => { drained = true; return value; });
  const whileClosing = f.barrier.fence();
  expect(() => f.barrier.resume()).toThrow('RESUME_UNCONFIRMED');
  await Promise.resolve(); expect(drained).toBe(false);
  expect(f.barrier.observation()).toMatchObject({ state: 'closing', activeCalls: 0, activeRequests: 1, failedCalls: 1 });
  reference.resolve({ runId: f.runId.promise }); await vi.advanceTimersByTimeAsync(0);
  expect(drained).toBe(false); f.runId.resolve('late-neutral-run');
  expect(await close).toMatchObject({ state: 'closed', dispatchDrained: true, activeRequests: 0, failedCalls: 1 });
  await whileClosing; expect(f.barrier.observation().state).toBe('closed');
  // A completed local join after timeout remains uncertain dispatch history.
  // There is no idle/worker/replacement receipt in this snapshot.
  expect(await close).not.toHaveProperty('idle'); expect(f.client.runs.cancel).not.toHaveBeenCalled();
});

it('holds the second existing runId timeout too and never consumes a provider timeout as successful drain', async () => {
  vi.useFakeTimers(); const f = fixture();
  const failed = f.runtime.start('neutral.root.v1', {}).then(() => undefined, cause => cause);
  await vi.advanceTimersByTimeAsync(30_001); expect(await failed).toMatchObject({ failure: 'timeout' });
  expect(f.barrier.observation()).toMatchObject({ activeCalls: 0, activeRequests: 2, failedCalls: 1 });
  let joined = false; const fence = f.barrier.fence().then(value => { joined = true; return value; });
  await Promise.resolve(); expect(joined).toBe(false);
  f.runId.reject(new Error('late private provider error')); await fence;
  expect(f.barrier.observation()).toMatchObject({ activeRequests: 0, failedRequests: 2 });
  expect(JSON.stringify(f.barrier.observation())).not.toContain('private'); await f.barrier.close();
});

it('fences one-off timers, recurring reconciliation and signals before any SDK call', async () => {
  const f = fixture(); await f.barrier.fence();
  const schedule = { id: 'neutral-schedule', revision: 'v1', expression: '* * * * *', enabled: true, input: {} };
  for (const operation of [() => f.runtime.schedule('neutral.root.v1', {}, new Date()),
    () => f.runtime.signal('neutral.root.v1', 'run-1', 'changed', {}),
    () => f.runtime.reconcileSchedule('neutral.root.v1', schedule),
    () => reconcileHatchetWorkflowSchedule(f.client, 'neutral.root.v1', schedule)]) {
    await expect(operation()).rejects.toThrow('DISPATCH_FENCED');
  }
  expect(f.client.workflow).not.toHaveBeenCalled(); expect(f.client.events.push).not.toHaveBeenCalled();
  expect(f.client.cron.list).not.toHaveBeenCalled(); expect(f.client.cron.create).not.toHaveBeenCalled();
  f.barrier.resume();
  expect(await f.runtime.schedule('neutral.root.v1', {}, new Date())).toEqual({ id: 'timer-1' });
  await f.runtime.signal('neutral.root.v1', 'run-1', 'changed', {});
  expect(await f.runtime.reconcileSchedule('neutral.root.v1', schedule)).toMatchObject({ state: 'created', providerId: 'cron-1' });
  expect(await f.barrier.fence()).toMatchObject({ acceptedCalls: 3, dispatchDrained: true }); await f.barrier.close();
});

it('joins accepted recurring work across list/delete/create when a fence arrives between provider steps', async () => {
  const f = fixture(), listing = deferred<{ rows: { metadata: { id: string }; name: string; cron: string; enabled: boolean }[] }>();
  f.client.cron.list.mockImplementation(() => listing.promise as never);
  const pending = f.runtime.reconcileSchedule('neutral.root.v1', { id: 'neutral-schedule', revision: 'v2', expression: '* * * * *', enabled: true, input: {} });
  await vi.waitFor(() => expect(f.client.cron.list).toHaveBeenCalledOnce());
  let joined = false; const fence = f.barrier.fence().then(value => { joined = true; return value; });
  expect(joined).toBe(false);
  listing.resolve({ rows: [{ metadata: { id: 'old-cron' }, name: 'neutral-schedule', cron: '1 * * * *', enabled: true }] });
  expect(await pending).toMatchObject({ state: 'created' });
  expect(await fence).toMatchObject({ dispatchDrained: true });
  expect(f.client.cron.delete).toHaveBeenCalledOnce(); expect(f.client.cron.create).toHaveBeenCalledOnce();
  await f.barrier.close();
});

it('leaves observation/attach/cancel available, never reopens a closed client, and binds only once', async () => {
  const f = fixture(); await f.barrier.close();
  expect(() => bindLocalDevHatchetDispatchBarrier(f.client)).toThrow('ALREADY_BOUND');
  expect(() => f.barrier.resume()).toThrow('RESUME_UNCONFIRMED');
  await expect(f.runtime.start('neutral.root.v1', {})).rejects.toThrow('DISPATCH_CLOSED');
  const run = await f.runtime.attach('neutral.root.v1', 'neutral-run', '2026-10-01T00:00:00Z');
  await run.cancel(); expect(f.client.runs.cancel).toHaveBeenCalledOnce();
  f.output.resolve({ run: { status: 'COMPLETED', output: { ok: true } } });
  expect(await run.result()).toEqual({ ok: true });
});

it('keeps barriers exact-client and does not retain payloads or turn failure counts into a receipt', async () => {
  const first = fixture(), other = fixture(); other.runId.resolve('other-run');
  await first.barrier.fence(); expect((await other.runtime.start('neutral.root.v1', {})).id).toBe('other-run');
  const primary = new Error('neutral failure');
  other.client.runNoWait.mockRejectedValueOnce(primary);
  await expect(other.runtime.start('neutral.root.v1', {})).rejects.toThrow('Hatchet provider request failed');
  expect(await other.barrier.fence()).toMatchObject({ failedCalls: 1, failedRequests: 1 });
  expect(other.barrier.observation()).not.toHaveProperty('authority');
  await first.barrier.close(); await other.barrier.close();
});

it('does not let an escaped request tracker dispatch after its admitted call settles', async () => {
  const client = {}, barrier = bindLocalDevHatchetDispatchBarrier(client);
  let late: (() => Promise<number>) | undefined;
  await withLocalDevHatchetDispatch(client, async track => { late = () => track(async () => 1); });
  await barrier.fence(); if (!late) throw new Error('NEUTRAL_TRACKER');
  await expect(late()).rejects.toThrow('CALL_SETTLED');
  expect(barrier.observation()).toMatchObject({ activeRequests: 0, acceptedCalls: 1 }); await barrier.close();
});


it('reserves before the SDK dispatch effect and retains the ID without claiming materialization', async () => {
  const f = fixture(), id = '11111111-2222-4333-8444-555555555555';
  f.client.runNoWait.mockImplementation(async () => {
    expect(f.barrier.acceptedRuns().entries).toEqual([{ sequence: 0, phase: 'awaiting-reference' }]);
    return { runId: f.runId.promise };
  });
  const pending = f.runtime.start('neutral.root.v1', { privatePayload: 'not-retained' });
  await vi.waitFor(() => expect(f.barrier.acceptedRuns().entries[0]?.phase).toBe('awaiting-run-id'));
  f.runId.resolve(id); expect((await pending).id).toBe(id);
  await f.barrier.fence();
  expect(f.barrier.acceptedRuns()).toEqual({ kind: 'accepted-root-candidates', coverage: 'maintained-runtime-roots-only',
    capacityExceeded: false, entries: [{ sequence: 0, phase: 'identified', runId: id }] });
  expect(f.barrier.acceptedRuns()).not.toHaveProperty('materialized');
  expect(JSON.stringify(f.barrier.acceptedRuns())).not.toContain('privatePayload');
  await expect(f.runtime.start('neutral.root.v1', {})).rejects.toThrow('DISPATCH_FENCED');
  expect(f.barrier.acceptedRuns().entries).toHaveLength(1); await f.barrier.close();
});

it('retains late accepted IDs after the original caller timeout and never substitutes a successful caller outcome', async () => {
  vi.useFakeTimers(); const f = fixture(), reference = deferred<{ runId: Promise<string> }>();
  f.client.runNoWait.mockImplementation(() => reference.promise);
  const pending = f.runtime.start('neutral.root.v1', {}).then(() => undefined, cause => cause);
  await vi.advanceTimersByTimeAsync(30_001); expect(await pending).toMatchObject({ failure: 'timeout' });
  expect(f.barrier.acceptedRuns().entries).toEqual([{ sequence: 0, phase: 'awaiting-reference' }]);
  const close = f.barrier.close();
  reference.resolve({ runId: f.runId.promise }); await vi.advanceTimersByTimeAsync(0);
  expect(f.barrier.acceptedRuns().entries[0]?.phase).toBe('awaiting-run-id');
  f.runId.resolve('11111111-2222-4333-8444-555555555555'); await close;
  expect(f.barrier.acceptedRuns().entries[0]).toMatchObject({ phase: 'identified', runId: '11111111-2222-4333-8444-555555555555' });
  expect(await pending).toMatchObject({ failure: 'timeout' });
});

it('preserves ambiguous SDK and run-ID rejection history after actual dispatch drain', async () => {
  const first = fixture(), second = fixture();
  first.client.runNoWait.mockRejectedValueOnce(new Error('private transport error'));
  await expect(first.runtime.start('neutral.root.v1', {})).rejects.toThrow('Hatchet provider request failed');
  await first.barrier.close();
  expect(first.barrier.acceptedRuns().entries).toEqual([{ sequence: 0, phase: 'dispatch-unconfirmed' }]);
  const pending = second.runtime.start('neutral.root.v1', {});
  second.runId.reject(new Error('private ID error'));
  await expect(pending).rejects.toThrow('Hatchet provider request failed'); await second.barrier.close();
  expect(second.barrier.acceptedRuns().entries).toEqual([{ sequence: 0, phase: 'run-id-unconfirmed' }]);
  expect(JSON.stringify([first.barrier.acceptedRuns(), second.barrier.acceptedRuns()])).not.toContain('private');
});

it('does not label schedule/event dispatch or attached history as tracked root materialization', async () => {
  const f = fixture();
  await f.runtime.schedule('neutral.root.v1', {}, new Date());
  await f.runtime.signal('neutral.root.v1', 'run-1', 'changed', {});
  await f.runtime.reconcileSchedule('neutral.root.v1', { id: 'neutral', revision: 'v1', expression: '* * * * *', enabled: true, input: {} });
  await f.runtime.attach('neutral.root.v1', 'old-run', '2026-10-01T00:00:00Z');
  await f.barrier.fence();
  expect(f.barrier.acceptedRuns()).toEqual({ kind: 'accepted-root-candidates', coverage: 'maintained-runtime-roots-only', capacityExceeded: false, entries: [] });
  await f.barrier.close();
});

it('keeps existing caller ID outcomes while marking invalid/duplicate private evidence uncertain', async () => {
  const f = fixture(); f.runId.resolve('legacy-neutral-id');
  expect((await f.runtime.start('neutral.root.v1', {})).id).toBe('legacy-neutral-id');
  await f.barrier.fence();
  expect(f.barrier.acceptedRuns().entries[0]?.phase).toBe('run-id-invalid');
  await f.barrier.close();
  const other = fixture(); other.runId.resolve('11111111-2222-4333-8444-555555555555');
  await other.runtime.start('neutral.root.v1', {}); await other.runtime.start('neutral.root.v1', {});
  await other.barrier.fence();
  expect(other.barrier.acceptedRuns().entries.map(entry => entry.phase)).toEqual(['identified', 'duplicate-run-id']);
  await other.barrier.close();
});


it('rejects a pre-acknowledgement snapshot after a late SDK ID and rechecks the same owner only', async () => {
  const f = fixture(), before = f.barrier.acceptedRuns();
  const pending = f.runtime.start('neutral.root.v1', {});
  await vi.waitFor(() => expect(f.client.runNoWait).toHaveBeenCalledOnce());
  const during = f.barrier.acceptedRuns();
  expect(() => f.barrier.reproveAcceptedRuns(before)).toThrow('SNAPSHOT_STALE');
  expect(() => f.barrier.reproveAcceptedRuns(during)).toThrow('HISTORY_UNCONFIRMED');
  f.runId.resolve('11111111-2222-4333-8444-555555555555'); await pending; await f.barrier.fence();
  expect(() => f.barrier.reproveAcceptedRuns(during)).toThrow('SNAPSHOT_STALE');
  const after = f.barrier.acceptedRuns(); expect(f.barrier.reproveAcceptedRuns(after)).toBe(after);
  const other = fixture(); expect(() => other.barrier.reproveAcceptedRuns(after)).toThrow('SNAPSHOT_UNREGISTERED');
  expect(f.barrier.reproveAcceptedRuns(after)).not.toHaveProperty('materialized');
  await f.barrier.close(); await other.barrier.close();
});
