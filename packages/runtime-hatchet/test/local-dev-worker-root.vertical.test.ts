// Real maintained runtime/fence, prototype-only SDK client with inert dispatch.
// No SDK initialization, engine, credentials, worker, network or process effect.
// typecast-file-boundary: Prototype-only SDK client supplies the maintained runNoWait seam; it is not proof of a genuine selected client/worker.
import { HatchetClient } from '@hatchet-dev/typescript-sdk/v1/client/client.js';
import { afterEach, expect, it, vi } from 'vitest';
import { createHatchetWorkflowRuntimeFromClient } from '../src/index.js';
import { type LocalDevHatchetRootGateway, prepareLocalDevHatchetRootDispatch, inspectLocalDevHatchetRootDispatch } from '../src/local-dev-worker-root.js';
const id = '11111111-2222-4333-8444-555555555555';
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; }
function fixture() {
  const runId = deferred<string>(), runNoWait = vi.fn(async () => ({ runId: runId.promise }));
  const client = Object.assign(Object.create(HatchetClient.prototype), { _config: {}, runNoWait }) as HatchetClient;
  return { client, runNoWait, runId };
}
afterEach(() => vi.useRealTimers());
it('binds before any root effect, exposes start only, and rejects copied/foreign candidates without reading them', async () => {
  const f = fixture(), owner = prepareLocalDevHatchetRootDispatch(f.client);
  expect(f.runNoWait).not.toHaveBeenCalled(); expect(Object.keys(owner.gateway)).toEqual(['start']);
  expect(Object.isFrozen(owner)).toBe(true); expect(Object.isFrozen(owner.gateway)).toBe(true);
  expect(inspectLocalDevHatchetRootDispatch(owner)).toBe(owner);
  expect(() => inspectLocalDevHatchetRootDispatch({ ...owner })).toThrow('ROOT_DISPATCH_UNREGISTERED');
  let reads = 0; const proxy = new Proxy(owner, { get() { reads++; throw new Error('NEVER'); } });
  expect(() => inspectLocalDevHatchetRootDispatch(proxy)).toThrow('ROOT_DISPATCH_UNREGISTERED'); expect(reads).toBe(0);
  for (const field of ['client','runtime','credentials','authority','idle']) expect(owner).not.toHaveProperty(field);
  await owner.closeDispatch();
});
it('fences the exact held gateway before SDK dispatch and leaves a different owner usable', async () => {
  const a = fixture(), b = fixture(), owner = prepareLocalDevHatchetRootDispatch(a.client), other = prepareLocalDevHatchetRootDispatch(b.client);
  await owner.fenceRoots(); await expect(owner.gateway.start('neutral.root.v1', {})).rejects.toThrow('DISPATCH_FENCED'); expect(a.runNoWait).not.toHaveBeenCalled();
  b.runId.resolve(id); expect((await other.gateway.start('neutral.root.v1', {})).id).toBe(id);
  owner.resumeRoots(); a.runId.resolve(id); expect((await owner.gateway.start('neutral.root.v1', {})).id).toBe(id);
  expect(a.runNoWait).toHaveBeenCalledOnce(); await owner.closeDispatch(); await other.closeDispatch();
});
it('joins accepted root IDs through the same gateway and refuses stale root inventories', async () => {
  const f = fixture(), owner = prepareLocalDevHatchetRootDispatch(f.client), before = owner.acceptedRoots();
  const started = owner.gateway.start('neutral.root.v1', { privateInput: 'not-retained' });
  await vi.waitFor(() => expect(f.runNoWait).toHaveBeenCalledOnce());
  let joined = false; const fence = owner.fenceRoots().then(value => { joined = true; return value; });
  expect(joined).toBe(false); expect(() => owner.resumeRoots()).toThrow('RESUME_UNCONFIRMED');
  expect(() => owner.reproveAcceptedRoots(before)).toThrow('SNAPSHOT_STALE');
  f.runId.resolve(id); expect((await started).id).toBe(id); await fence;
  const roots = owner.acceptedRoots(); expect(roots.entries).toEqual([{ sequence: 0, phase: 'identified', runId: id }]); expect(owner.reproveAcceptedRoots(roots)).toBe(roots);
  expect(JSON.stringify(roots)).not.toContain('privateInput'); expect(roots).not.toHaveProperty('materialized'); await owner.closeDispatch();
});
it('keeps an original timeout and joins the actual late SDK reference rather than granting successful dispatch', async () => {
  vi.useFakeTimers(); const f = fixture(), reference = deferred<{ runId: Promise<string> }>(); f.runNoWait.mockImplementation(() => reference.promise);
  const owner = prepareLocalDevHatchetRootDispatch(f.client), failed = owner.gateway.start('neutral.root.v1', {}).catch(cause => cause);
  await vi.advanceTimersByTimeAsync(30_001); expect(await failed).toMatchObject({ failure: 'timeout' });
  let closed = false; const joining = owner.closeDispatch(); expect(owner.closeDispatch()).toBe(joining); const close = joining.then(value => { closed = true; return value; });
  reference.resolve({ runId: f.runId.promise }); await vi.advanceTimersByTimeAsync(0); expect(closed).toBe(false);
  f.runId.resolve(id); await close; expect(owner.acceptedRoots().entries[0]).toMatchObject({ phase: 'identified', runId: id }); expect(await failed).toMatchObject({ failure: 'timeout' });
  await expect(owner.gateway.start('neutral.root.v1', {})).rejects.toThrow('DISPATCH_CLOSED');
});
it('shares the exact client registry with maintained runtimes and refuses duplicate/retroactive owners', async () => {
  const f = fixture(), owner = prepareLocalDevHatchetRootDispatch(f.client), sibling = createHatchetWorkflowRuntimeFromClient(f.client);
  expect(() => prepareLocalDevHatchetRootDispatch(f.client)).toThrow('ALREADY_BOUND');
  await owner.fenceRoots(); await expect(sibling.start('neutral.root.v1', {})).rejects.toThrow('DISPATCH_FENCED'); expect(f.runNoWait).not.toHaveBeenCalled(); await owner.closeDispatch();
  const old = fixture(); old.runId.resolve(id); await createHatchetWorkflowRuntimeFromClient(old.client).start('neutral.root.v1', {});
  expect(() => prepareLocalDevHatchetRootDispatch(old.client)).toThrow('HISTORY_UNOBSERVED');
});

it('fences before a new gateway reservation but joins already accepted persistence and dispatch', async () => {
  const f = fixture(), owner = prepareLocalDevHatchetRootDispatch(f.client), reservation = deferred<void>(), persistence = deferred<void>();
  const effects: string[] = []; let scoped!: LocalDevHatchetRootGateway;
  const accepted = owner.withGatewayAdmission(async gateway => {
    scoped = gateway; effects.push('reserve'); await reservation.promise;
    const run = await gateway.start('neutral.root.v1', {}); effects.push('persist'); await persistence.promise; return run;
  });
  let joined = false; const fence = owner.fenceRoots().then(() => { joined = true; });
  const refused = vi.fn(async () => { effects.push('forbidden-reservation'); });
  await expect(owner.withGatewayAdmission(refused)).rejects.toThrow('DISPATCH_FENCED'); expect(refused).not.toHaveBeenCalled();
  await expect(owner.gateway.start('neutral.root.v1', {})).rejects.toThrow('DISPATCH_FENCED'); expect(f.runNoWait).not.toHaveBeenCalled();
  expect(() => owner.resumeRoots()).toThrow('RESUME_UNCONFIRMED');
  reservation.resolve(); await vi.waitFor(() => expect(f.runNoWait).toHaveBeenCalledOnce()); expect(joined).toBe(false);
  f.runId.resolve(id); await vi.waitFor(() => expect(effects).toEqual(['reserve', 'persist'])); expect(joined).toBe(false);
  persistence.resolve(); expect((await accepted).id).toBe(id); await fence; expect(joined).toBe(true);
  await expect(scoped.start('neutral.root.v1', {})).rejects.toThrow('GATEWAY_REQUEST_SETTLED'); expect(f.runNoWait).toHaveBeenCalledOnce();
  expect(owner.gatewayAdmissionObservation()).toMatchObject({ state: 'fenced', activeCalls: 0, dispatchDrained: true });
  owner.resumeRoots(); await owner.withGatewayAdmission(async () => { effects.push('replay-no-dispatch'); });
  expect(f.runNoWait).toHaveBeenCalledOnce(); await owner.closeDispatch();
});
it('closes idempotently while a request is reserving and preserves its original failure', async () => {
  const f = fixture(), owner = prepareLocalDevHatchetRootDispatch(f.client), hold = deferred<void>(), cause = new Error('neutral reservation failure');
  let scope!: LocalDevHatchetRootGateway;
  const accepted = owner.withGatewayAdmission(async gateway => { scope = gateway; await hold.promise; throw cause; }).catch(error => error);
  let closed = false; const close = owner.closeDispatch(); expect(owner.closeDispatch()).toBe(close); void close.then(() => { closed = true; });
  await expect(owner.withGatewayAdmission(async () => undefined)).rejects.toThrow('DISPATCH_CLOSED');
  await Promise.resolve(); expect(closed).toBe(false); hold.resolve(); expect(await accepted).toBe(cause); await close;
  await expect(scope.start('neutral.root.v1', {})).rejects.toThrow('GATEWAY_REQUEST_SETTLED'); expect(f.runNoWait).not.toHaveBeenCalled();
  expect(owner.gatewayAdmissionObservation()).toMatchObject({ state: 'closed', failedCalls: 1 });
  expect(() => owner.resumeRoots()).toThrow('RESUME_UNCONFIRMED');
});
it('does not interpret an accepted gateway replay with no new dispatch as an accepted run', async () => {
  const f = fixture(), owner = prepareLocalDevHatchetRootDispatch(f.client), replay = Object.freeze({ retained: true });
  expect(await owner.withGatewayAdmission(async () => replay)).toBe(replay); await owner.fenceRoots();
  expect(owner.acceptedRoots().entries).toEqual([]); expect(f.runNoWait).not.toHaveBeenCalled(); await owner.closeDispatch();
});

it("brands only this owner's pre-reservation refusal without trusting an SDK message", async () => {
  const f = fixture(), owner = prepareLocalDevHatchetRootDispatch(f.client), other = prepareLocalDevHatchetRootDispatch(fixture().client);
  await owner.fenceRoots(); const refused = await owner.withGatewayAdmission(async () => undefined).catch(cause => cause);
  expect(owner.isAdmissionRefusal(refused)).toBe(true); expect(other.isAdmissionRefusal(refused)).toBe(false);
  expect(owner.isAdmissionRefusal(new Error('LOCAL_DEV_WORKFLOW_DISPATCH_FENCED'))).toBe(false);
  let reads = 0; expect(owner.isAdmissionRefusal(new Proxy({}, { get() { reads++; throw new Error('NEVER'); } }))).toBe(false); expect(reads).toBe(0);
  owner.resumeRoots(); const cause = new Error('LOCAL_DEV_WORKFLOW_DISPATCH_FENCED');
  expect(await owner.withGatewayAdmission(async () => { throw cause; }).catch(error => error)).toBe(cause); expect(owner.isAdmissionRefusal(cause)).toBe(false);
  await owner.closeDispatch(); await other.closeDispatch();
});
