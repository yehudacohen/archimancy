// typecast-file-boundary: Pure private ownership adapter only; no fd, actual
// ApplicationProcess, child, signal delivery to a process or provider executes.
import { expect, it, vi } from 'vitest';
import type { ApplicationProcessQualificationPort } from '../src/application-process-qualification-pipe.js';
import { ownApplicationProcessQualificationSetup as own, prepareApplicationProcessQualificationContinuation as prepare } from '../src/application-process-qualification-continuation.js';
function deferred<T = void>() { let resolve!: (value: T) => void, reject!: (cause: Error) => void; const promise = new Promise<T>((yes,no) => { resolve = yes; reject = no; }); void promise.catch(() => {}); return { promise,resolve,reject }; }
const turn = () => new Promise<void>(resolve => setImmediate(resolve));
function port() { const cancellation = new AbortController(); const value: ApplicationProcessQualificationPort = { signal:cancellation.signal,onFrame() {},send:async () => {},inboundSettled:async () => {} }; return { value,cancellation }; }
function continuation() { const failed = deferred(), close = vi.fn(async () => {}), assertHealthy = vi.fn(); return { failed,close,assertHealthy,token:prepare({ failed:failed.promise,close,assertHealthy }) }; }
it('starts once with the exact source port and joins a genuine returned continuation', async () => {
  const p = port(), c = continuation(), bind = vi.fn(async (_value: ApplicationProcessQualificationPort) => c.token), failure = vi.fn(), owner = own(p.value,bind,failure);
  await owner.start(); expect(bind).toHaveBeenCalledWith(p.value); expect(c.assertHealthy).toHaveBeenCalledOnce();
  owner.assertHealthy(); expect(c.assertHealthy).toHaveBeenCalledTimes(2); await expect(owner.start()).rejects.toThrow('UNCONFIRMED');
  const closed = owner.close(); expect(owner.close()).toBe(closed); await closed; expect(c.close).toHaveBeenCalledOnce(); expect(failure).not.toHaveBeenCalled();
});
it('keeps existing void setup valid without inventing a continuation', async () => {
  const p = port(), failure = vi.fn(), owner = own(p.value,async () => {},failure); await owner.start(); owner.assertHealthy(); await owner.close();
  expect(owner.observation().hasContinuation).toBe(false); expect(failure).not.toHaveBeenCalled();
});
it('close joins late setup and then its actual continuation retirement', async () => {
  const p = port(), c = continuation(), setup = deferred<typeof c.token>(), retiring = deferred(); c.close.mockImplementation(() => retiring.promise);
  const bind = vi.fn(() => setup.promise), owner = own(p.value,bind,vi.fn()), started = owner.start(); await vi.waitFor(() => expect(bind).toHaveBeenCalledOnce());
  let joined = false; const closed = owner.close(); void closed.then(() => { joined = true; }); await turn(); expect(joined).toBe(false);
  setup.resolve(c.token); await vi.waitFor(() => expect(c.close).toHaveBeenCalledOnce()); await turn(); expect(joined).toBe(false);
  retiring.resolve(); await closed; await expect(started).rejects.toThrow('UNCONFIRMED'); expect(c.close).toHaveBeenCalledOnce(); expect(joined).toBe(true);
});
it('close before setup invocation prevents calling the binder', async () => {
  const p = port(), bind = vi.fn(async () => {}), owner = own(p.value,bind,vi.fn()), started = owner.start(); const closed = owner.close();
  await expect(started).rejects.toThrow('UNCONFIRMED'); await closed; expect(bind).not.toHaveBeenCalled();
});
it.each(['copied','json','proxy','lookalike'] as const)('refuses a %s continuation without invoking its methods', async kind => {
  const p = port(), c = continuation(); let gets = 0;
  const fake = kind === 'copied' ? { ...c.token } : kind === 'json' ? JSON.parse(JSON.stringify(c.token)) : kind === 'proxy' ? new Proxy(c.token,{ get() { gets++; throw new Error('private'); } }) : { kind:'private-qualification-continuation' };
  const failure = vi.fn(), owner = own(p.value,() => fake,failure);
  await expect(owner.start()).rejects.toThrow('UNCONFIRMED'); await owner.close(); expect(c.close).not.toHaveBeenCalled(); expect(c.assertHealthy).not.toHaveBeenCalled(); expect(gets).toBe(0); expect(failure).toHaveBeenCalledOnce();
});
it('continuation failure after setup closes once and fails the same owned pipe', async () => {
  const p = port(), c = continuation(), failure = vi.fn(), owner = own(p.value,async () => c.token,failure); await owner.start(); c.failed.resolve();
  await vi.waitFor(() => expect(failure).toHaveBeenCalledOnce()); await owner.close(); expect(c.close).toHaveBeenCalledOnce(); expect(() => owner.assertHealthy()).toThrow('UNCONFIRMED');
});
it.each(['reject','throw'] as const)('keeps continuation retirement %s sticky rather than losing custody', async kind => {
  const p = port(), c = continuation(); c.close.mockImplementation(() => { if (kind === 'throw') throw new Error('private token'); return Promise.reject(new Error('private token')); });
  const owner = own(p.value,async () => c.token,vi.fn()); await owner.start(); const closed = owner.close();
  await expect(closed).rejects.toEqual(new Error('APPLICATION_PROCESS_QUALIFICATION_CONTINUATION_RETIREMENT_UNCONFIRMED')); expect(owner.close()).toBe(closed);
  await expect(owner.close()).rejects.toThrow('RETIREMENT_UNCONFIRMED'); expect(c.close).toHaveBeenCalledOnce();
});
it('joins setup refusal without reporting successful setup or lost continuation custody', async () => {
  const p = port(), failure = vi.fn(), owner = own(p.value,async () => { throw new Error('private token'); },failure);
  await expect(owner.start()).rejects.toEqual(new Error('APPLICATION_PROCESS_QUALIFICATION_CONTINUATION_UNCONFIRMED')); await owner.close(); expect(failure).toHaveBeenCalledOnce();
});
it('signal loss aborts late setup and joins the returned continuation', async () => {
  const p = port(), c = continuation(), setup = deferred<typeof c.token>(), bind = vi.fn(() => setup.promise), failure = vi.fn(), owner = own(p.value,bind,failure);
  const started = owner.start(); await vi.waitFor(() => expect(bind).toHaveBeenCalledOnce()); p.cancellation.abort(); expect(failure).toHaveBeenCalledOnce();
  setup.resolve(c.token); await expect(started).rejects.toThrow('UNCONFIRMED'); await owner.close(); expect(c.close).toHaveBeenCalledOnce();
});
it('an already-aborted port never invokes setup', async () => {
  const p = port(); p.cancellation.abort(); const bind = vi.fn(async () => {}), failure = vi.fn(), owner = own(p.value,bind,failure);
  await expect(owner.start()).rejects.toThrow('UNCONFIRMED'); await owner.close(); expect(bind).not.toHaveBeenCalled(); expect(failure).toHaveBeenCalledOnce();
});
