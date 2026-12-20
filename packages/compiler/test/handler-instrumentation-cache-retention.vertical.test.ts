import { mkdir, mkdtemp, readdir, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  instrumentApplicationRuntimeModule,
  withHandlerInstrumentationCacheDirectory,
} from '../src/pipeline/entrypoint-handler-instrumentation.js';
import {
  noteHandlerInstrumentationCacheWrite,
  pruneHandlerInstrumentationCache,
  settleHandlerInstrumentationCache,
} from '../src/pipeline/handler-instrumentation-cache-retention.js';

const directories: string[] = [];
const day = 24 * 60 * 60 * 1000;
const hex = (value: number, length: number) => value.toString(16).padStart(length, '0');

async function temporary(prefix: string): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), prefix));
  directories.push(directory);
  return directory;
}

/** Writes `count` entries of `bytes` each into a version directory, entry i last used `i` days before `now`. */
async function fillVersion(version: string, count: number, bytes: number, now: number): Promise<string[]> {
  const paths: string[] = [];
  for (let index = 0; index < count; index += 1) {
    const key = hex(index, 64);
    const bucket = join(version, key.slice(0, 2));
    await mkdir(bucket, { recursive: true, mode: 0o700 });
    const path = join(bucket, `${key}.json`);
    await writeFile(path, 'x'.repeat(bytes), { mode: 0o600 });
    const used = new Date(now - index * day);
    await utimes(path, used, used);
    paths.push(path);
  }
  return paths;
}

async function entryNames(version: string): Promise<string[]> {
  const found: string[] = [];
  for (const bucket of await readdir(version).catch(() => [])) {
    if (!/^[a-f0-9]{2}$/u.test(bucket)) continue;
    for (const name of await readdir(join(version, bucket))) found.push(name);
  }
  return found.sort();
}

describe('handler instrumentation cache retention', () => {
  afterEach(async () => {
    await Promise.all(directories.splice(0).map(directory => rm(directory, { recursive: true, force: true })));
  });

  it('stores entries under their transform version', async () => {
    const root = await temporary('neutral-instr-retention-layout-');
    const app = await temporary('neutral-instr-retention-app-');
    await writeFile(join(app, 'package.json'), JSON.stringify({ name: 'neutral-retention-app', type: 'module' }));
    const entrypoint = join(app, 'application.ts');
    const source = "export const def = application.query('neutral.check', { run: (x: number) => x + 1 });\n";
    await writeFile(entrypoint, source);

    withHandlerInstrumentationCacheDirectory(root, () => instrumentApplicationRuntimeModule(entrypoint, entrypoint, source));

    const versions = await readdir(root);
    expect(versions).toHaveLength(1);
    expect(versions[0]).toMatch(/^[a-f0-9]{64}$/u);
    expect(await entryNames(join(root, versions[0] ?? ''))).toHaveLength(1);
  });

  it('keeps the most recently used entries within the age, count and byte bounds', async () => {
    const root = await temporary('neutral-instr-retention-bounds-');
    const version = join(root, 'a'.repeat(64));
    const now = Date.now();
    const paths = await fillVersion(version, 10, 100, now);
    await writeFile(join(version, 'unrelated.txt'), 'kept');

    const result = await pruneHandlerInstrumentationCache(version, now, {
      maximumVersions: 4, maximumEntries: 6, maximumBytes: 450, maximumAgeMs: 8.5 * day,
    });

    // Entries 9 days old and older exceed the age; the byte bound then keeps the four newest of the rest.
    expect(result.removedEntries).toBe(6);
    expect(await entryNames(version)).toEqual(paths.slice(0, 4).map(path => path.split('/').at(-1)).sort());
    expect(await readdir(version)).toContain('unrelated.txt');
  });

  it('retires the least recently used transform versions beyond the bound, never the current one', async () => {
    const root = await temporary('neutral-instr-retention-versions-');
    const now = Date.now();
    const versions = ['1', '2', '3', '4', '5', '6'].map(digit => join(root, digit.repeat(64)));
    for (const [index, version] of versions.entries()) {
      await fillVersion(version, 1, 10, now);
      const used = new Date(now - (index + 1) * day);
      await utimes(version, used, used);
    }
    await mkdir(join(root, 'ab'));
    const current = versions[5] ?? '';

    const result = await pruneHandlerInstrumentationCache(current, now, {
      maximumVersions: 3, maximumEntries: 100, maximumBytes: 10_000, maximumAgeMs: 30 * day,
    });

    expect(result.removedVersions).toBe(3);
    expect((await readdir(root)).sort()).toEqual(['1'.repeat(64), '2'.repeat(64), '6'.repeat(64), 'ab']);
  });

  it('prunes a written version at most once per interval when a build settles', async () => {
    const root = await temporary('neutral-instr-retention-settle-');
    const version = join(root, 'b'.repeat(64));
    const now = Date.now();
    await fillVersion(version, 3, 10, now - 20 * day);

    noteHandlerInstrumentationCacheWrite(version);
    await settleHandlerInstrumentationCache(now);
    expect(await entryNames(version)).toEqual([]);

    await fillVersion(version, 3, 10, now - 20 * day);
    noteHandlerInstrumentationCacheWrite(version);
    await settleHandlerInstrumentationCache(now + 60_000);
    expect(await entryNames(version)).toHaveLength(3);
  });
});
