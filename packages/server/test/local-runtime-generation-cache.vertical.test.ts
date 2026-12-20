import { expect, it, vi } from 'vitest';
import { createLocalRuntimeGenerationCache } from '../src/local-runtime-generation-cache.js';

const key = (digit: string) => 'sha256:' + digit.repeat(64);
it('reuses an exact source reversion and validates every returned generation freshly', async () => {
  const cache = createLocalRuntimeGenerationCache<object>();
  const first = {}, second = {};
  const buildFirst = vi.fn(async () => first), buildSecond = vi.fn(async () => second);
  const validate = vi.fn(async (_value: object, _reused: boolean) => {});
  expect(await cache.get(key('a'), buildFirst, validate)).toBe(first);
  expect(await cache.get(key('b'), buildSecond, validate)).toBe(second);
  expect(await cache.get(key('a'), buildFirst, validate)).toBe(first);
  expect(buildFirst).toHaveBeenCalledOnce(); expect(buildSecond).toHaveBeenCalledOnce();
  expect(validate.mock.calls).toEqual([[first, false], [second, false], [first, true]]);
  await cache.close();
});
it('evicts a third generation and never treats equal output values as equal inputs', async () => {
  const cache = createLocalRuntimeGenerationCache<number>();
  const build = vi.fn(async () => 1), validate = vi.fn(async (_value: number, _reused: boolean) => {});
  for (const digit of ['a','b','c','a']) expect(await cache.get(key(digit), build, validate)).toBe(1);
  expect(build).toHaveBeenCalledTimes(4);
  expect(validate.mock.calls.every(([, reused]) => !reused)).toBe(true);
  await cache.close();
});
it('does not retry a failed currentness proof and evicts only the rejected entry', async () => {
  const cache = createLocalRuntimeGenerationCache<number>();
  const build = vi.fn(async () => 1), cause = new Error('neutral-currentness-refusal');
  await cache.get(key('a'), build, async () => {});
  await expect(cache.get(key('a'), build, async () => { throw cause; })).rejects.toBe(cause);
  expect(build).toHaveBeenCalledOnce();
  await cache.get(key('a'), build, async () => {});
  expect(build).toHaveBeenCalledTimes(2);
  await cache.close();
});
it('shares only pending emission while every joiner runs its own proof', async () => {
  const cache = createLocalRuntimeGenerationCache<number>();
  let release = (_value: number) => {}; const blocked = new Promise<number>(resolve => { release = resolve; });
  const build = vi.fn(() => blocked), firstProof = vi.fn(async () => {}), secondProof = vi.fn(async () => {});
  const first = cache.get(key('a'), build, firstProof), second = cache.get(key('a'), build, secondProof);
  release(3); expect(await first).toBe(3); expect(await second).toBe(3);
  expect(build).toHaveBeenCalledOnce(); expect(firstProof).toHaveBeenCalledWith(3, false);
  expect(secondProof).toHaveBeenCalledWith(3, true);
  await cache.close();
});
it('joins accepted work on close and rejects late/new issue without caching authority', async () => {
  const cache = createLocalRuntimeGenerationCache<number>();
  let release = () => {}; const blocked = new Promise<void>(resolve => { release = resolve; });
  const pending = cache.get(key('a'), async () => 1, async () => blocked);
  const refused = expect(pending).rejects.toThrow('CACHE_CLOSED');
  await Promise.resolve(); await Promise.resolve();
  let done = false; const closing = cache.close().then(() => { done = true; });
  await Promise.resolve(); expect(done).toBe(false);
  const unused = vi.fn(async () => 2);
  await expect(cache.get(key('a'), unused, async () => {})).rejects.toThrow('CACHE_CLOSED');
  expect(unused).not.toHaveBeenCalled(); release(); await refused; await closing; expect(done).toBe(true);
});
it('preserves even falsy build failures and prevents an old failure from evicting a replacement', async () => {
  const cache = createLocalRuntimeGenerationCache<number>();
  let fail = (_cause: unknown) => {}; const failure = new Promise<number>((_, reject) => { fail = reject; });
  const old = cache.get(key('a'), () => failure, async () => {});
  const refused = expect(old).rejects.toBe(null);
  await cache.get(key('b'), async () => 2, async () => {});
  await cache.get(key('c'), async () => 3, async () => {});
  const replacement = vi.fn(async () => 4);
  expect(await cache.get(key('a'), replacement, async () => {})).toBe(4);
  fail(null); await refused;
  expect(await cache.get(key('a'), replacement, async () => {})).toBe(4);
  expect(replacement).toHaveBeenCalledOnce(); await cache.close();
});
it('refuses invalid keys before effects and isolates diagnostics', async () => {
  const cache = createLocalRuntimeGenerationCache<number>();
  const build = vi.fn(async () => 1);
  await expect(cache.get('arbitrary', build, async () => {})).rejects.toThrow('KEY_INVALID');
  expect(build).not.toHaveBeenCalled();
  expect(await cache.get(key('a'), build, async () => {}, () => { throw Error('neutral-observer'); })).toBe(1);
  await cache.close();
});

it('drops retired generation lookups without retrying proofs or cancelling already accepted work', async () => {
  const cache = createLocalRuntimeGenerationCache<object>();
  const first = {}, serving = {}; const rebuild = vi.fn(async () => ({}));
  await cache.get(key('a'), async () => first, async () => {});
  await cache.get(key('b'), async () => serving, async () => {});
  cache.retainOnly(serving);
  expect(await cache.get(key('b'), rebuild, async () => {})).toBe(serving);
  const reversion = await cache.get(key('a'), rebuild, async () => {});
  expect(reversion).not.toBe(first); expect(rebuild).toHaveBeenCalledOnce();
  let release = (_value: object) => {}; const pending = new Promise<object>(resolve => { release = resolve; });
  const accepted = cache.get(key('c'), () => pending, async () => {});
  cache.retainOnly(reversion); release({}); await expect(accepted).resolves.toBeDefined();
  const later = vi.fn(async () => ({})); await cache.get(key('c'), later, async () => {});
  expect(later).toHaveBeenCalledOnce(); await cache.close();
  expect(() => cache.retainOnly(serving)).toThrow('CACHE_CLOSED');
});

it('keeps two accepted in-flight builds joined when serving retirement removes their lookup entries', async () => {
  const cache = createLocalRuntimeGenerationCache<object>();
  let releaseA = (_value: object) => {}, releaseB = (_value: object) => {};
  const pendingA = new Promise<object>(resolve => { releaseA = resolve; });
  const pendingB = new Promise<object>(resolve => { releaseB = resolve; });
  const first = cache.get(key('a'), () => pendingA, async () => {});
  const second = cache.get(key('b'), () => pendingB, async () => {});
  cache.retainOnly({}); const a = {}, b = {}; releaseA(a); releaseB(b);
  expect(await first).toBe(a); expect(await second).toBe(b);
  const rebuild = vi.fn(async () => ({}));
  expect(await cache.get(key('a'), rebuild, async () => {})).not.toBe(a);
  expect(await cache.get(key('b'), rebuild, async () => {})).not.toBe(b);
  expect(rebuild).toHaveBeenCalledTimes(2); await cache.close();
});


it('joins descriptive operations of another type without caching or disturbing ordinary emission', async () => {
  const cache = createLocalRuntimeGenerationCache<number>();
  const build = vi.fn(async () => 7), validate = vi.fn(async () => {});
  await cache.get(key('a'), build, validate);
  const describe = vi.fn(async () => ({ kind: 'neutral-description' }));
  const first = await cache.run(describe), second = await cache.run(describe);
  expect(first).toEqual({ kind: 'neutral-description' }); expect(second).not.toBe(first);
  expect(describe).toHaveBeenCalledTimes(2);
  expect(await cache.get(key('a'), build, validate)).toBe(7);
  expect(build).toHaveBeenCalledOnce(); expect(validate).toHaveBeenCalledTimes(2);
  await cache.close();
});
it('refuses queued and new descriptive operations before callback effects when close starts', async () => {
  const cache = createLocalRuntimeGenerationCache<number>(), build = vi.fn(async () => 'unused');
  const queued = cache.run(build), refusal = expect(queued).rejects.toThrow('CACHE_CLOSED');
  const closing = cache.close(); expect(cache.close()).toBe(closing);
  await refusal; await closing;
  await expect(cache.run(build)).rejects.toThrow('CACHE_CLOSED'); expect(build).not.toHaveBeenCalled();
});
it('joins both cached emission and non-cached work after retirement removes lookup entries', async () => {
  const cache = createLocalRuntimeGenerationCache<number>();
  let releaseBuild = (_value: number) => {}, releaseDescription = (_value: string) => {}, started = () => {};
  const bothStarted = new Promise<void>(resolve => { started = resolve; });
  const emission = cache.get(key('a'), () => new Promise<number>(resolve => { releaseBuild = resolve; }), async () => {});
  const description = cache.run(() => { started(); return new Promise<string>(resolve => { releaseDescription = resolve; }); });
  const refusedEmission = expect(emission).rejects.toThrow('CACHE_CLOSED'), refusedDescription = expect(description).rejects.toThrow('CACHE_CLOSED');
  await bothStarted; cache.retainOnly(0);
  let joined = false; const closing = cache.close().then(() => { joined = true; });
  releaseBuild(1); await refusedEmission; expect(joined).toBe(false);
  releaseDescription('description'); await refusedDescription; await closing; expect(joined).toBe(true);
});
it.each([null, false, undefined, 0])('preserves a falsy descriptive-operation failure during close (%s)', async cause => {
  const cache = createLocalRuntimeGenerationCache<number>();
  let fail = (_cause: unknown) => {}, started = () => {};
  const active = new Promise<void>(resolve => { started = resolve; });
  const work = cache.run(() => { started(); return new Promise<string>((_, reject) => { fail = reject; }); });
  const refusal = expect(work).rejects.toBe(cause); await active;
  const closing = cache.close(); fail(cause); await refusal; await closing;
});
it('records a custody refusal before the all-settled owner join finishes', async () => {
  const cache = createLocalRuntimeGenerationCache<number>(), cause = new Error('neutral-custody');
  let fail = (_cause: unknown) => {}, started = () => {}, custodyLost = false;
  const active = new Promise<void>(resolve => { started = resolve; });
  const work = cache.run(() => {
    started(); return new Promise<string>((_, reject) => { fail = reject; }).catch(error => { custodyLost = true; throw error; });
  });
  const refusal = expect(work).rejects.toBe(cause); await active;
  const closing = cache.close().then(() => { expect(custodyLost).toBe(true); });
  fail(cause); await refusal; await closing;
});
it('tracks synchronous callback throws and allows reentrant close without a new effect', async () => {
  const cache = createLocalRuntimeGenerationCache<number>(), cause = new Error('neutral-sync');
  const first = cache.run(() => { throw cause; }); await expect(first).rejects.toBe(cause);
  const unused = vi.fn(async () => 'unused'); let closing: Promise<void> | undefined, refused: Promise<void> | undefined;
  const work = cache.run(() => { closing = cache.close(); refused = expect(cache.run(unused)).rejects.toThrow('CACHE_CLOSED'); throw cause; });
  await expect(work).rejects.toBe(cause); await closing; await refused; expect(unused).not.toHaveBeenCalled();
});

it('keeps an accepted build joined when its diagnostic observer synchronously starts owner close', async () => {
  const cache = createLocalRuntimeGenerationCache<number>();
  let release = (_value: number) => {}, started = () => {}, closing: Promise<void> | undefined;
  const active = new Promise<void>(resolve => { started = resolve; });
  const work = cache.get(key('a'), () => { started(); return new Promise<number>(resolve => { release = resolve; }); },
    async () => {}, () => { closing = cache.close(); });
  const refusal = expect(work).rejects.toThrow('CACHE_CLOSED');
  try {
    await active; let joined = false; void closing?.then(() => { joined = true; });
    await Promise.resolve(); await Promise.resolve(); expect(joined).toBe(false);
  } finally { release(1); await refusal; await closing; }
});
