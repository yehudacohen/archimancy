import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  instrumentApplicationRuntimeModule,
  withHandlerInstrumentationCacheDirectory,
} from '../src/pipeline/entrypoint-handler-instrumentation.js';

const tempDirs: string[] = [];

async function makeTempDir(prefix: string): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

async function listJsonFiles(root: string): Promise<string[]> {
  const found: string[] = [];
  try {
    for (const entry of await readdir(root, { withFileTypes: true })) {
      const full = join(root, entry.name);
      if (entry.isDirectory()) found.push(...await listJsonFiles(full));
      else if (entry.name.endsWith('.json')) found.push(full);
    }
  } catch {
    return [];
  }
  return found;
}

describe('handler instrumentation disk cache', () => {
  afterEach(async () => {
    while (tempDirs.length) {
      const dir = tempDirs.pop();
      if (dir) await rm(dir, { recursive: true, force: true });
    }
  });

  it('caches instrumented output on disk, invalidates on external callback dependency edits, and recovers from corrupt entries', async () => {
    const cacheRoot = await makeTempDir('neutral-instr-cache-');
    const appDir = await makeTempDir('neutral-instr-app-');

    await writeFile(join(appDir, 'package.json'), JSON.stringify({ name: 'neutral-instr-fixture', type: 'module' }));
    const helperPath = join(appDir, 'helper.ts');
    const entrypointPath = join(appDir, 'application.ts');
    const helperV1 = 'export const runCheck = (input: { score: number }) => input.score >= 1;\n';
    const helperV2 = 'export const runCheck = (input: { score: number }) => input.score >= 2;\n';
    const entrySource = [
      "import { runCheck } from './helper';",
      "export const def = application.query('neutral.check', { run: runCheck });",
      '',
    ].join('\n');

    await writeFile(helperPath, helperV1);
    await writeFile(entrypointPath, entrySource);

    const first = withHandlerInstrumentationCacheDirectory(cacheRoot, () =>
      instrumentApplicationRuntimeModule(entrypointPath, entrypointPath, entrySource),
    );
    expect(first).toContain('input.score >= 1');

    const files = await listJsonFiles(cacheRoot);
    expect(files).toHaveLength(1);
    const cacheFile = files[0];
    if (!cacheFile) throw new Error('expected disk cache entry');
    const stored: unknown = JSON.parse(await readFile(cacheFile, 'utf8'));
    expect(stored).toMatchObject({ v: 1, unchanged: false });

    // Mutating the imported callback dependency file must invalidate both memory and disk cache fail-closed.
    await writeFile(helperPath, helperV2);
    const second = withHandlerInstrumentationCacheDirectory(cacheRoot, () =>
      instrumentApplicationRuntimeModule(entrypointPath, entrypointPath, entrySource),
    );
    expect(second).toContain('input.score >= 2');
    expect(second).not.toContain('input.score >= 1');

    // Corrupting the disk entry must fail closed to fresh computation without throwing.
    await writeFile(cacheFile, '{corrupt-json');
    const third = withHandlerInstrumentationCacheDirectory(cacheRoot, () =>
      instrumentApplicationRuntimeModule(entrypointPath, entrypointPath, entrySource, {
        sourceMetadataFile: `${entrypointPath}#fresh`,
      }),
    );
    expect(third).toContain('input.score >= 2');
  });

  it('instruments a shared package module once for every application that imports it', async () => {
    const cacheRoot = await makeTempDir('neutral-instr-shared-cache-');
    const root = await makeTempDir('neutral-instr-shared-');
    const shared = join(root, 'shared');
    await mkdir(join(shared, 'src'), { recursive: true });
    await writeFile(join(shared, 'package.json'), JSON.stringify({
      name: 'neutral-shared-helpers', type: 'module', dependencies: { '@archimancy/archimancy': '*' },
    }));
    const sharedModule = join(shared, 'src', 'helpers.ts');
    const sharedSource = [
      'export const score = (input: { value: number }) => input.value + 1;',
      'export const ranked = (input: { value: number }) => score(input) * 2;',
      '',
    ].join('\n');
    await writeFile(sharedModule, sharedSource);
    const entrypoints: string[] = [];
    for (const name of ['first-app', 'second-app']) {
      const directory = join(root, name);
      await mkdir(directory);
      await writeFile(join(directory, 'package.json'), JSON.stringify({ name, type: 'module' }));
      const entrypoint = join(directory, 'application.ts');
      await writeFile(entrypoint, "export { ranked } from '../shared/src/helpers.js';\n");
      entrypoints.push(entrypoint);
    }
    const [firstApp, secondApp] = entrypoints;
    if (!firstApp || !secondApp) throw new Error('NEUTRAL_ENTRYPOINTS');

    const first = withHandlerInstrumentationCacheDirectory(cacheRoot, () =>
      instrumentApplicationRuntimeModule(firstApp, sharedModule, sharedSource));
    expect(first).toContain('archimancy.applicationCallbackDependencies');
    expect(await listJsonFiles(cacheRoot)).toHaveLength(1);

    // A second application changes nothing the transform reads: it reuses the
    // first instrumentation instead of parsing and analyzing the module again.
    const second = withHandlerInstrumentationCacheDirectory(cacheRoot, () =>
      instrumentApplicationRuntimeModule(secondApp, sharedModule, sharedSource));
    expect(second).toBe(first);
    expect(await listJsonFiles(cacheRoot)).toHaveLength(1);

    // A module the importing application owns is a different transform input.
    const owned = join(root, 'first-app', 'owned.ts');
    await writeFile(owned, sharedSource);
    withHandlerInstrumentationCacheDirectory(cacheRoot, () =>
      instrumentApplicationRuntimeModule(firstApp, owned, sharedSource));
    withHandlerInstrumentationCacheDirectory(cacheRoot, () =>
      instrumentApplicationRuntimeModule(secondApp, owned, sharedSource));
    expect(await listJsonFiles(cacheRoot)).toHaveLength(3);
  });

  it('skips disk cache writes when disabled via null fixture directory', async () => {
    const cacheRoot = await makeTempDir('neutral-instr-off-cache-');
    const appDir = await makeTempDir('neutral-instr-off-app-');

    await writeFile(join(appDir, 'package.json'), JSON.stringify({ name: 'neutral-instr-off-fixture', type: 'module' }));
    const entrypointPath = join(appDir, 'application.ts');
    const source = [
      "export const def = application.query('neutral.check', { run: (x: number) => x + 1 });",
      '',
    ].join('\n');
    await writeFile(entrypointPath, source);

    const output = withHandlerInstrumentationCacheDirectory(null, () =>
      instrumentApplicationRuntimeModule(entrypointPath, entrypointPath, source),
    );
    expect(output).toContain('archimancy.applicationCallbackSource');
    const files = await listJsonFiles(cacheRoot);
    expect(files).toEqual([]);
  });
});
