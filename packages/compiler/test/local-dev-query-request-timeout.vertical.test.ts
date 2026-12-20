// Neutral timer/nominal DATA only: no process, SDK, IPC, Source/provider/config
// read or application execution. Actual production wait helper is used.
import { afterEach, expect, it, vi } from 'vitest';
import { awaitLocalDevQueryDeadline, localRuntimeQueryCompilerRequestFailure as read,
  retainLocalRuntimeQueryCompilerRequestTimeout as retain } from '../src/pipeline/local-query-compiler-request-failure.js';
import { localDevQueryRequestCause, localDevQueryRequestFailure } from '../src/pipeline/local-dev-query-protocol.js';
import { localDevReactiveBuildFailure } from '../src/bundling/local-dev-reactive-build-failure.js';
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });
const facts = { frontier: 'reply', timeoutSite: 'wait', configuredRequestTimeoutMs: 60000,
  effectiveRequestTimeoutMs: 17, elapsedMs: 18 };
it('retains the same Error and closed numeric deadline DATA through real private normalization', () => {
  const error = localDevQueryRequestFailure('timeout'); expect(retain(error, facts)).toBe(error);
  const next = localDevQueryRequestCause(localDevQueryRequestCause(error));
  expect(next).not.toBe(error); expect(next.message).toBe(error.message); expect(read(next)).toEqual({
    code: 'LOCAL_DEV_QUERY_REQUEST_CHECKPOINT_REQUIRED', check: 'timeout', ...facts });
  expect(Object.isFrozen(read(next))).toBe(true);
  facts.elapsedMs = 19; expect(read(next)).toMatchObject({ check: 'timeout', elapsedMs: 18 }); facts.elapsedMs = 18;
});
it('refuses copies, initialization-like timeouts, lookalikes and traps without reading an Error field', () => {
  const error = retain(localDevQueryRequestFailure('timeout'), facts), trap = vi.fn();
  const getter = Object.defineProperty({}, 'message', { get: trap });
  const revoked = Proxy.revocable(error, {}); revoked.revoke();
  for (const value of [new Error(error.message), { ...read(error) }, localDevQueryRequestFailure('timeout'), getter,
    new Proxy(error, { getPrototypeOf: trap, get: trap, ownKeys: trap }), revoked.proxy, null, 'timeout']) expect(read(value)).toBeUndefined();
  expect(trap).not.toHaveBeenCalled();
});
it('normalizes request failures without letting an Error getter or proxy replace the original cause', () => {
  const trap = vi.fn(() => { throw new Error('NEUTRAL_REPLACEMENT'); });
  const hooked = Object.defineProperty(new Error(), 'message', { get: trap });
  const proxy = new Proxy(new Error('NEUTRAL_ORIGINAL'), { getPrototypeOf: trap, get: trap });
  for (const original of [hooked, proxy]) {
    const failure = localDevQueryRequestCause(original);
    expect(failure.message).toBe('LOCAL_DEV_QUERY_REQUEST_CHECKPOINT_REQUIRED check=preparation');
    expect(Object.is(failure.cause, original)).toBe(true);
  }
  const issued = retain(localDevQueryRequestFailure('timeout'), facts);
  Object.defineProperty(issued, 'message', { get: trap });
  const normalized = localDevQueryRequestCause(issued);
  expect(normalized.message).toBe('LOCAL_DEV_QUERY_REQUEST_CHECKPOINT_REQUIRED check=timeout');
  expect(read(normalized)?.check).toBe('timeout');
  expect(trap).not.toHaveBeenCalled();
});
it('keeps the first issued facts and refuses malformed or hooked observation DATA', () => {
  const error = localDevQueryRequestFailure('timeout'); retain(error, facts);
  retain(error, { ...facts, frontier: 'send' }); expect(read(error)).toMatchObject({ check: 'timeout', frontier: 'reply' });
  const getter = vi.fn();
  for (const value of [{ ...facts, effectiveRequestTimeoutMs: 60001 }, { ...facts, elapsedMs: NaN },
    { ...facts, elapsedMs: -1 }, { ...facts, extra: true }, { ...facts, frontier: 'private-path' },
    Object.defineProperty({ ...facts }, 'frontier', { enumerable: true, get: getter })]) {
    const unissued = localDevQueryRequestFailure('timeout'); expect(retain(unissued, value)).toBe(unissued); expect(read(unissued)).toBeUndefined();
  }
  expect(getter).not.toHaveBeenCalled();
});
it('does not start already-expired work and observes the actual before-wait site', async () => {
  vi.spyOn(performance, 'now').mockReturnValue(20); const run = vi.fn(async () => 1);
  const result = await awaitLocalDevQueryDeadline(run, 20, site => retain(localDevQueryRequestFailure('timeout'), { ...facts, timeoutSite: site }))
    .then(() => undefined, cause => cause);
  expect(run).not.toHaveBeenCalled(); expect(read(result)).toMatchObject({ check: 'timeout', timeoutSite: 'before-wait' });
});
it('observes the actual wait deadline, clears its timer, and leaves accepted work for its owner to join', async () => {
  vi.useFakeTimers(); let now = 0; vi.spyOn(performance, 'now').mockImplementation(() => now);
  let release: (value: number) => void = () => {}; const work = new Promise<number>(resolve => { release = resolve; });
  const result = awaitLocalDevQueryDeadline(() => work, 17, site => retain(localDevQueryRequestFailure('timeout'), { ...facts, timeoutSite: site }))
    .then(() => undefined, cause => cause);
  now = 17; await vi.advanceTimersByTimeAsync(17); expect(read(await result)).toMatchObject({ check: 'timeout', timeoutSite: 'wait' });
  expect(vi.getTimerCount()).toBe(0); release(1); await expect(work).resolves.toBe(1);
});
it('checks the clock after a successful wait and preserves an unrelated thrown identity', async () => {
  let now = 0; vi.spyOn(performance, 'now').mockImplementation(() => now);
  const result = await awaitLocalDevQueryDeadline(async () => { now = 18; return 1; }, 17,
    site => retain(localDevQueryRequestFailure('timeout'), { ...facts, timeoutSite: site })).then(() => undefined, cause => cause);
  expect(read(result)).toMatchObject({ check: 'timeout', timeoutSite: 'after-wait' });
  now = 0; const original = new Error('NEUTRAL_ORIGINAL');
  await expect(awaitLocalDevQueryDeadline(async () => { throw original; }, 17, () => localDevQueryRequestFailure('timeout'))).rejects.toBe(original);
});
it('preserves the finite retirement check without reclassifying it as a request timeout', () => {
  const error = localDevQueryRequestCause(localDevReactiveBuildFailure('context-retirement'));
  expect(error.message).toBe('LOCAL_DEV_REACTIVE_BUILD_CHECKPOINT_REQUIRED check=context-retirement'); expect(read(error)).toBeUndefined();
});


it('freezes exact child/exchange progress on the nominal timeout without reading hooked data or changing legacy facts', () => {
  const exchange = { childStep: 'source-before-emit', staged: false, advanceJoined: false, terminal: false };
  const error = retain(localDevQueryRequestFailure('timeout'), { ...facts, exchange });
  expect(read(localDevQueryRequestCause(error))?.exchange).toEqual(exchange);
  expect(Object.isFrozen(read(error)?.exchange)).toBe(true);
  exchange.childStep = 'emission'; expect(read(error)?.exchange?.childStep).toBe('source-before-emit');
  let reads = 0;
  for (const next of [{ ...exchange, childStep: '/private/source' }, { ...exchange, staged: 1 }, { ...exchange, extra: true },
    Object.defineProperty({ ...exchange }, 'childStep', { enumerable: true, get() { reads++; return 'emission'; } }),
    new Proxy(exchange, { ownKeys() { reads++; throw Error('MUST_NOT_RUN'); } })]) {
    const cause = localDevQueryRequestFailure('timeout'); retain(cause, { ...facts, exchange: next }); expect(read(cause)).toBeUndefined();
  }
  expect(reads).toBe(0);
});
