import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { expect, it } from 'vitest';
import { withDiscoveryTemporaryRoot } from '../src/pipeline/entrypoint-discovery-cleanup.js';
import { closeApplicationDiscoveryReuse, createApplicationDiscoveryReuse, discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { createCompilationObservation } from '../src/pipeline/compilation-observation.js';

// Like the other isolated discovery tests, this needs the emitted compiler
// (build:packages): the Worker is an artifact of the same package.
it('reuses an isolated discovery only for byte-identical source, module files and configuration', async () => {
  const temporaryRoot = resolve('.archimancy-tmp');
  await mkdir(temporaryRoot, { recursive: true });
  const directory = await mkdtemp(join(temporaryRoot, 'discovery-reuse-test-'));
  const source = join(directory, 'source'), counter = join(directory, 'evaluations.txt');
  const vendor = join(source, 'node_modules', 'neutral-reuse-vendor');
  await mkdir(vendor, { recursive: true });
  await writeFile(join(vendor, 'package.json'), JSON.stringify({ name: 'neutral-reuse-vendor', type: 'module', main: 'index.js' }));
  const writeVendor = (suffix: string) => writeFile(join(vendor, 'index.js'), `export const suffix = ${JSON.stringify(suffix)};\n`);
  const writeHelper = (name: string) => writeFile(join(source, 'helper.ts'), `export const helperName = ${JSON.stringify(name)};\n`);
  await writeVendor('one');
  await writeHelper('first');
  await writeFile(counter, '');
  const entrypoint = join(source, 'application.ts');
  await writeFile(entrypoint, [
    "import { appendFileSync } from 'node:fs';",
    "import { app } from '@archimancy/archimancy';",
    "import { suffix } from 'neutral-reuse-vendor';",
    "import { helperName } from './helper.ts';",
    `appendFileSync(${JSON.stringify(counter)}, 'x');`,
    "export const application = app('neutral-' + helperName + '-' + suffix);",
  ].join('\n'));
  const evaluations = async () => (await readFile(counter, 'utf8')).length;
  const reuse = createApplicationDiscoveryReuse();
  let phases: string[] = [];
  const discover = async (options: { readonly configuration?: Readonly<Record<string, string>>; readonly reuse?: typeof reuse } = { reuse }) => {
    const observation = createCompilationObservation();
    const result = await observation.run(() => withDiscoveryTemporaryRoot(directory, () =>
      discoverApplicationGraphWithExports(entrypoint, undefined, { isolation: 'worker', ...options })));
    phases = observation.snapshot().phases.map(row => row.phase).filter(phase => phase.startsWith('discovery-reuse-'));
    return result;
  };
  const name = (result: Awaited<ReturnType<typeof discover>>) => result.ok ? result.value.graph.metadata.name : result.error.message;
  try {
    const first = await discover();
    expect(name(first)).toBe('neutral-first-one');
    expect(await evaluations()).toBe(1);

    // Unchanged: the remembered reply comes back without evaluating the module.
    const unchanged = await discover();
    expect(await evaluations()).toBe(1);
    expect(unchanged).toEqual(first);
    if (first.ok && unchanged.ok) expect(unchanged.value.graph).not.toBe(first.value.graph);
    expect(phases.sort()).toEqual(['discovery-reuse-applied', 'discovery-reuse-reproof']);

    // The direct file witness notices an edited import before rebuilding the bundle.
    await writeHelper('second');
    expect(name(await discover())).toBe('neutral-second-one');
    expect(await evaluations()).toBe(2);
    expect(phases).toEqual(['discovery-reuse-changed']);

    // A replaced external module file keeps the bundle bytes but not its own.
    await writeVendor('two');
    expect(name(await discover())).toBe('neutral-second-two');
    expect(await evaluations()).toBe(3);

    // Other configuration is another request; no owner means no reuse.
    await discover({ reuse, configuration: { NEUTRAL_REUSE_VALUE: 'changed' } });
    expect(await evaluations()).toBe(4);
    await discover({});
    await discover({});
    expect(await evaluations()).toBe(6);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 240_000);

// esbuild's rebuild trusts a cached file while it keeps (inode, size, mtime).
// The kept reproof must still catch an edit made between two re-issues, so a
// same-size edit that restores the exact mtime, and a new file that changes
// resolution, are both refused.
it('keeps the reproof context between reuses and still catches an edit that restores size and mtime', async () => {
  const temporaryRoot = resolve('.archimancy-tmp');
  await mkdir(temporaryRoot, { recursive: true });
  const directory = await mkdtemp(join(temporaryRoot, 'discovery-reuse-kept-test-'));
  const source = join(directory, 'source'), counter = join(directory, 'evaluations.txt');
  await mkdir(source, { recursive: true });
  // JSON is bundled through esbuild's own file cache (no instrumentation read)
  // and is not a module the Worker loads, so only the bundle reproof sees it.
  const settings = join(source, 'settings.json'), reference = join(directory, 'reference');
  await writeFile(settings, JSON.stringify({ name: 'aaaa' }));
  await writeFile(counter, '');
  const entrypoint = join(source, 'application.ts');
  await writeFile(entrypoint, [
    "import { appendFileSync } from 'node:fs';",
    "import { app } from '@archimancy/archimancy';",
    "import settings from './settings';",
    `appendFileSync(${JSON.stringify(counter)}, 'x');`,
    "export const application = app('neutral-' + settings.name);",
  ].join('\n'));
  const evaluations = async () => (await readFile(counter, 'utf8')).length;
  const kept = async () => (await readdir(directory)).filter(name => name.startsWith('isolated-discovery-'));
  const quiet = () => new Promise(resolve => setTimeout(resolve, 3_500));
  const reuse = createApplicationDiscoveryReuse();
  let phases: string[] = [];
  const discover = async () => {
    const observation = createCompilationObservation();
    const result = await observation.run(() => withDiscoveryTemporaryRoot(directory, () =>
      discoverApplicationGraphWithExports(entrypoint, undefined, { isolation: 'worker', reuse })));
    phases = observation.snapshot().phases.map(row => row.phase).filter(phase => phase.startsWith('discovery-reuse-'));
    return result.ok ? result.value.graph.metadata.name : result.error.message;
  };
  try {
    await quiet();
    expect(await discover()).toBe('neutral-aaaa');
    expect(await discover()).toBe('neutral-aaaa');
    expect(phases).toContain('discovery-reuse-applied');
    const context = await kept();
    expect(context).toHaveLength(1);
    // The next reuse rebuilds that same kept context.
    expect(await discover()).toBe('neutral-aaaa');
    expect(phases).toContain('discovery-reuse-applied');
    expect(await kept()).toEqual(context);
    expect(await evaluations()).toBe(1);

    // Same size, and the exact original mtime restored: only ctime moves.
    execFileSync('touch', ['-r', settings, reference]);
    await writeFile(settings, JSON.stringify({ name: 'bbbb' }));
    execFileSync('touch', ['-r', reference, settings]);
    expect(await discover()).toBe('neutral-bbbb');
    expect(phases).toContain('discovery-reuse-changed');
    expect(await evaluations()).toBe(2);

    // A new file that wins resolution changes the bundle too.
    await quiet();
    expect(await discover()).toBe('neutral-bbbb');
    expect(await kept()).toHaveLength(1);
    await writeFile(join(source, 'settings.js'), "export default { name: 'cccc' };\n");
    expect(await discover()).toBe('neutral-cccc');
    expect(await evaluations()).toBe(3);

    await closeApplicationDiscoveryReuse(reuse);
    expect(await kept()).toEqual([]);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}, 240_000);
