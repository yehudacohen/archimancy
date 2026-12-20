// Real completed-directory storage and descriptor inventory; only the compiler
// joined-writer receipt is inert. No compiler child, resolver or launch proof.
import { chmod, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { observeLocalRuntimeModuleLocation } from '../src/local-runtime-module-location.js';
import { assertCompletedLocalRuntimeArtifactFilesCurrent, captureCompletedLocalRuntimeArtifactFiles,
  observeLocalRuntimeGenerationFiles } from '../src/pipeline/local-runtime-generation-inventory.js';
import { createLocalRuntimeGenerationRetention } from '../src/pipeline/local-runtime-generation-retention.js';

const receiptSeam = vi.hoisted(() => ({ writers: new WeakMap<object, string>() }));
vi.mock('../src/pipeline/local-runtime-compiler-process.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/pipeline/local-runtime-compiler-process.js')>();
  return { ...actual, assertLocalRuntimeCompilerGenerationCompletion(value: Parameters<typeof actual.assertLocalRuntimeCompilerGenerationCompletion>[0], directory: string) {
    if (receiptSeam.writers.get(value) === directory) return;
    actual.assertLocalRuntimeCompilerGenerationCompletion(value, directory);
  } };
});
const inventoryPolicy = { maximumEntries: 64, maximumBytes: 65536, maximumDepth: 8 };
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-artifact-file-inventory-')));
  const storage = createLocalRuntimeGenerationRetention(root, { maximumGenerations: 8, maximumStoredBytes: 8 * 65536,
    maximumPins: 4, inventory: inventoryPolicy }, async () => {});
  const generation = async (options: { alpha?: string; sql?: string; mapMode?: number; emptyDirectory?: string } = {}) => {
    const allocation = await storage.allocate('a'.repeat(64));
    for (const name of ['alpha', 'beta', 'beta-other']) await mkdir(join(allocation.directory, name), { mode: 0o700 });
    await writeFile(join(allocation.directory, 'alpha', 'runtime.mjs'), options.alpha ?? 'export const value=1;', { mode: 0o600 });
    const context = join(allocation.directory, 'beta');
    await writeFile(join(context, 'runtime.mjs'), "import fs from 'node:fs'; export const value=fs;", { mode: 0o600 });
    await mkdir(join(context, 'sql'), { mode: 0o700 });
    await writeFile(join(context, 'sql', 'schema.sql'), options.sql ?? 'select 1;', { mode: 0o600 });
    await writeFile(join(context, 'runtime.mjs.map'), 'not-an-execution-proof', { mode: 0o600 });
    await chmod(join(context, 'runtime.mjs.map'), options.mapMode ?? 0o600);
    await mkdir(join(context, options.emptyDirectory ?? 'empty'), { mode: 0o700 });
    await writeFile(join(allocation.directory, 'beta-other', 'unrelated'), 'not part of beta', { mode: 0o600 });
    const receipt = Object.freeze({ directory: allocation.directory }); receiptSeam.writers.set(receipt, allocation.directory);
    return { ...(await storage.complete(allocation, receipt)), context };
  };
  return { root, storage, generation, close: async () => { await storage.close(); await rm(root, { recursive: true, force: true }); } };
}

it('compares all artifact-context files independently of a changed sibling and fresh generation paths', async () => {
  const f = await fixture();
  try {
    const before = await f.generation(), after = await f.generation({ alpha: 'export const value=2;' });
    const previous = captureCompletedLocalRuntimeArtifactFiles(before.inventory, before.context);
    const next = captureCompletedLocalRuntimeArtifactFiles(after.inventory, after.context);
    expect(before.directory).not.toBe(after.directory); expect(before.inventory.digest).not.toBe(after.inventory.digest);
    expect(previous).toEqual(next); expect(previous.digest).toBe(next.digest);
    expect(previous.files.map(value => value.path)).toEqual(['runtime.mjs', 'runtime.mjs.map', 'sql/schema.sql']);
    expect(previous.directories.map(value => value.path)).toEqual(['', 'empty', 'sql']);
    expect(JSON.stringify(previous)).not.toContain(f.root);
    expect(Object.isFrozen(previous.files[0])).toBe(true);
    await assertCompletedLocalRuntimeArtifactFilesCurrent(previous); await assertCompletedLocalRuntimeArtifactFilesCurrent(next);
    // A complete file witness deliberately does not waive the launch guard.
    expect(observeLocalRuntimeModuleLocation(await readFile(join(before.context, 'runtime.mjs'), 'utf8')))
      .toEqual({ independent: false, reason: 'location-builtin' });
  } finally { await f.close(); }
});

it.each([
  { sql: 'select 2;' }, { mapMode: 0o644 }, { emptyDirectory: 'another-empty' },
])('changes the file-set comparison for an asset, mode or empty-directory edit: %j', async options => {
  const f = await fixture();
  try {
    const before = await f.generation(), after = await f.generation(options);
    expect(await readFile(join(before.context, 'runtime.mjs'))).toEqual(await readFile(join(after.context, 'runtime.mjs')));
    expect(captureCompletedLocalRuntimeArtifactFiles(before.inventory, before.context).digest)
      .not.toBe(captureCompletedLocalRuntimeArtifactFiles(after.inventory, after.context).digest);
  } finally { await f.close(); }
});

it('refuses observed, copied or decoded generation inventories before reading their fields', async () => {
  const f = await fixture();
  try {
    const generation = await f.generation();
    const dataOnly = await observeLocalRuntimeGenerationFiles(generation.directory, inventoryPolicy);
    for (const inventory of [dataOnly, { ...generation.inventory }, JSON.parse(JSON.stringify(generation.inventory))])
      expect(() => captureCompletedLocalRuntimeArtifactFiles(inventory, generation.context)).toThrow('GENERATION_INVENTORY_UNISSUED');
    let reads = 0;
    const getter = { ...generation.inventory, get files(): never { reads++; throw new Error('NOT_READ'); } };
    expect(() => captureCompletedLocalRuntimeArtifactFiles(getter, generation.context)).toThrow('GENERATION_INVENTORY_UNISSUED');
    expect(reads).toBe(0);
    const actual = captureCompletedLocalRuntimeArtifactFiles(generation.inventory, generation.context);
    for (const copy of [{ ...actual }, JSON.parse(JSON.stringify(actual))])
      await expect(assertCompletedLocalRuntimeArtifactFilesCurrent(copy)).rejects.toThrow('ARTIFACT_FILE_INVENTORY_UNISSUED');
  } finally { await f.close(); }
});

it('rejects missing, non-canonical and outside contexts without accepting a path-prefix neighbour', async () => {
  const f = await fixture();
  try {
    const generation = await f.generation();
    for (const path of [f.root, generation.directory + '-other/beta', generation.context + '/..',
      generation.context + '/', join(generation.directory, 'missing'), 'beta', generation.context + '\n'])
      expect(() => captureCompletedLocalRuntimeArtifactFiles(generation.inventory, path)).toThrow('ARTIFACT_FILE_CONTEXT_INVALID');
    expect(captureCompletedLocalRuntimeArtifactFiles(generation.inventory, generation.context).files)
      .not.toContainEqual(expect.objectContaining({ path: 'unrelated' }));
  } finally { await f.close(); }
});

it.each(['asset', 'sibling', 'added-file'])('re-proves the whole joined generation before using an artifact witness: %s', async change => {
  const f = await fixture();
  try {
    const generation = await f.generation();
    const files = captureCompletedLocalRuntimeArtifactFiles(generation.inventory, generation.context);
    if (change === 'asset') await writeFile(join(generation.context, 'sql', 'schema.sql'), 'select 9;');
    else if (change === 'sibling') await writeFile(join(generation.directory, 'alpha', 'runtime.mjs'), 'export const value=9;');
    else await writeFile(join(generation.context, 'new-file'), 'extra', { mode: 0o600 });
    await expect(assertCompletedLocalRuntimeArtifactFilesCurrent(files)).rejects.toThrow('GENERATION_INVENTORY_CHANGED');
  } finally { await f.close(); }
});
