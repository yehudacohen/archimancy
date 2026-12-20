import { mkdtemp, mkdir, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test } from 'vitest';
import { createLocalCompiledGenerationCache } from '../src/pipeline/local-compiled-generation-cache.js';

const key = `sha256:${'a'.repeat(64)}`;
const budget = 1024;
const result = { manifest: 'manifest.json' };

async function fixture(run: (paths: {
  readonly cache: ReturnType<typeof createLocalCompiledGenerationCache>;
  readonly directory: string;
  readonly source: string;
  target(): Promise<string>;
}) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-compile-cache-')));
  try {
    const directory = join(root, 'cache'), source = join(root, 'generation');
    await mkdir(source, { mode: 0o700 });
    await writeFile(join(source, 'runtime.mjs'), 'export const answer = 1;', { mode: 0o600 });
    await run({ cache: createLocalCompiledGenerationCache(directory), directory, source,
      target: () => mkdtemp(join(root, 'prospective-')) });
  } finally { await rm(root, { recursive: true, force: true }); }
}

test('restores a verified copy and repairs a corrupted entry on a normal rebuild', async () => {
  await fixture(async ({ cache, directory, source, target }) => {
    expect(await cache.restore(key, await target(), budget)).toEqual({ state: 'miss' });
    expect(await cache.publish(key, source, budget, result)).toBeUndefined();
    const stale = await target();
    let verifiedAfterCopy = false;
    expect(await cache.restore(key, stale, budget, async () => {
      verifiedAfterCopy = await readFile(join(stale, 'runtime.mjs'), 'utf8') === 'export const answer = 1;';
      return false;
    })).toEqual({
      state: 'miss', code: 'LOCAL_COMPILE_CACHE_SOURCE_CHANGED',
    });
    expect(verifiedAfterCopy).toBe(true);
    const first = await target();
    expect(await cache.restore(key, first, budget)).toEqual({ state: 'hit', result });
    await writeFile(join(first, 'runtime.mjs'), 'export const answer = 2;');
    const second = await target();
    expect(await cache.restore(key, second, budget)).toEqual({ state: 'hit', result });
    expect(await readFile(join(second, 'runtime.mjs'), 'utf8')).toBe('export const answer = 1;');
    await writeFile(join(directory, key.slice(7), 'generation', 'runtime.mjs'), 'changed');
    expect(await cache.restore(key, await target(), budget)).toEqual({ state: 'miss', code: 'LOCAL_COMPILE_CACHE_ENTRY_CORRUPT' });
    expect(await cache.publish(key, source, budget, result, true)).toBeUndefined();
    expect(await cache.restore(key, await target(), budget)).toEqual({ state: 'hit', result });
  });
});

test('refuses an oversized entry and quarantines divergent output for one key', async () => {
  await fixture(async ({ cache, source, target }) => {
    expect(await cache.publish(key, source, 1, result)).toBe('LOCAL_COMPILE_CACHE_UNAVAILABLE');
    expect(await cache.publish(key, source, budget, result)).toBeUndefined();
    await writeFile(join(source, 'runtime.mjs'), 'export const answer = 2;');
    expect(await cache.publish(key, source, budget, result)).toBe('LOCAL_COMPILE_CACHE_NONDETERMINISTIC');
    expect(await cache.restore(key, await target(), budget)).toEqual({ state: 'miss', code: 'LOCAL_COMPILE_CACHE_NONDETERMINISTIC' });
  });
});

test('keeps the six newest generations and repairs an entry without retiring unrelated generations', async () => {
  await fixture(async ({ cache, source, directory, target }) => {
    const ordered = '1234567'.split('').map(value => `sha256:${value.repeat(64)}`);
    for (const cacheKey of ordered) expect(await cache.publish(cacheKey, source, budget, result)).toBeUndefined();
    const [oldest, ...retained] = ordered;
    if (!oldest || !retained[3]) throw new Error('Missing cache fixture keys');
    const repaired = retained[3];
    expect(await cache.restore(oldest, await target(), budget)).toEqual({ state: 'miss' });
    await writeFile(join(directory, repaired.slice(7), 'generation', 'runtime.mjs'), 'changed');
    expect(await cache.publish(repaired, source, budget, result, true)).toBeUndefined();
    for (const cacheKey of retained) expect(await cache.restore(cacheKey, await target(), budget)).toEqual({ state: 'hit', result });
  });
});
