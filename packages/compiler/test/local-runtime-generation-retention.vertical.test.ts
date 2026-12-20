// Real private filesystem and existing publisher owner. No compiler/native child
// runs here; positive joined-writer pins remain in the opt-in process fixture.
import { mkdir, mkdtemp, readFile, readdir, realpath, rm, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createCompilationObservation } from '../src/pipeline/compilation-observation.js';
import { expect, it } from 'vitest';
import { observeLocalRuntimeGenerationFiles } from '../src/pipeline/local-runtime-generation-inventory.js';
import { allocateLocalRuntimeGeneration } from '../src/pipeline/local-runtime-generation-directory.js';
import { allocateOptionalLocalRuntimeGeneration, createLocalRuntimeGenerationRetention, optionalLocalRuntimeGenerationRetention, snapshotLocalRuntimeGenerationRetentionPolicy } from '../src/pipeline/local-runtime-generation-retention.js';
import { createLocalRuntimeOutputReuseLifetime } from '../src/pipeline/local-runtime-output-reuse.js';

const policy = () => ({ maximumGenerations: 2, maximumStoredBytes: 8192, maximumPins: 2,
  inventory: { maximumEntries: 32, maximumBytes: 4096, maximumDepth: 4 } });
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-generation-retention-')));
  return { root, close: () => rm(root, { recursive: true, force: true }) };
}

it('keeps generation retention absent unless the compiler host supplies an explicit bounded policy', async () => {
  const f = await fixture(), owner = await createLocalRuntimeOutputReuseLifetime(join(f.root, 'placement'));
  try { expect(owner.generations).toBeUndefined(); } finally { await owner.close(); await f.close(); }
});

it('captures and freezes nested data policy without reading accessors or opening storage', () => {
  const supplied = policy(), captured = snapshotLocalRuntimeGenerationRetentionPolicy(supplied);
  supplied.maximumGenerations = 99; supplied.inventory.maximumBytes = 99999;
  expect(captured.maximumGenerations).toBe(2); expect(captured.inventory.maximumBytes).toBe(4096);
  expect(Object.isFrozen(captured)).toBe(true); expect(Object.isFrozen(captured.inventory)).toBe(true);
  let reads = 0;
  const accessor = { ...policy(), get maximumPins(): number { reads++; throw new Error('MUST_NOT_READ'); } };
  expect(() => snapshotLocalRuntimeGenerationRetentionPolicy(accessor)).toThrow('RETENTION_UNISSUED');
  expect(reads).toBe(0);
  for (const invalid of [{ ...policy(), maximumPins: -1 }, { ...policy(), maximumStoredBytes: Infinity },
    { ...policy(), maximumGenerations: 0.5 }, { ...policy(), extra: true }]) {
    expect(() => snapshotLocalRuntimeGenerationRetentionPolicy(invalid)).toThrow('RETENTION_UNISSUED');
  }
});

it('bounds all prospective allocations under the same owner, including pending or failed writers', async () => {
  const f = await fixture(), supplied = { ...policy(), maximumStoredBytes: 16384 };
  const opening = createLocalRuntimeOutputReuseLifetime(join(f.root, 'placement'), 'eligible-http-and-query', supplied);
  supplied.maximumGenerations = 100; supplied.inventory.maximumBytes = 1;
  const owner = await opening;
  try {
    const store = owner.generations; if (!store) throw new Error('MISSING_RETENTION');
    const first = await store.allocate('a'.repeat(64));
    const second = await store.allocate('b'.repeat(64));
    expect(first.directory).not.toBe(second.directory);
    await expect(store.complete(first, { directory: first.directory })).rejects.toThrow('COMPLETION_UNISSUED');
    await expect(store.allocate('c'.repeat(64))).rejects.toThrow('RETENTION_BUDGET_EXCEEDED');
    expect((await readdir(join(f.root, 'runtime'))).length).toBe(2);
  } finally { await owner.close(); await f.close(); }
});

it('reserves the complete byte allowance before making a generation directory', async () => {
  const f = await fixture(), owner = await createLocalRuntimeOutputReuseLifetime(join(f.root, 'placement'), 'eligible-http',
    { ...policy(), maximumGenerations: 10, maximumStoredBytes: 4095 });
  try {
    if (!owner.generations) throw new Error('MISSING_RETENTION');
    await expect(owner.generations.allocate('a'.repeat(64))).rejects.toThrow('RETENTION_BUDGET_EXCEEDED');
    expect(await readdir(f.root)).toEqual(['placement']);
  } finally { await owner.close(); await f.close(); }
});

it('refuses an allocation from another owner, structural retained tokens and forged writer completion', async () => {
  const f = await fixture(), owner = await createLocalRuntimeOutputReuseLifetime(join(f.root, 'placement'), 'eligible-http', policy());
  try {
    const store = owner.generations; if (!store) throw new Error('MISSING_RETENTION');
    const foreign = await allocateLocalRuntimeGeneration(f.root, 'e'.repeat(64));
    await writeFile(join(foreign.directory, 'marker'), 'foreign-bytes', { mode: 0o600 });
    await expect(store.complete(foreign, { directory: foreign.directory })).rejects.toThrow('RETENTION_UNISSUED');
    const inventory = { digest: 'sha256:' + 'a'.repeat(64), logicalBytes: 0, directories: [], files: [] };
    await expect(store.pin({ directory: foreign.directory, inventory })).rejects.toThrow('RETENTION_UNISSUED');
    expect(await readFile(join(foreign.directory, 'marker'), 'utf8')).toBe('foreign-bytes');
  } finally { await owner.close(); await f.close(); }
});

it('uses the existing publisher lock and refuses its replacement before allocation', async () => {
  const f = await fixture(), owner = await createLocalRuntimeOutputReuseLifetime(join(f.root, 'placement'), 'eligible-http', policy());
  try {
    const lock = join(f.root, 'placement', '.publisher-lock'); await unlink(lock); await writeFile(lock, 'foreign-lock', { mode: 0o600 });
    if (!owner.generations) throw new Error('MISSING_RETENTION');
    await expect(owner.generations.allocate('a'.repeat(64))).rejects.toThrow('PUBLICATION_INVALID');
    expect(await readdir(f.root)).toEqual(['placement']);
    await expect(owner.close()).rejects.toThrow('PUBLICATION_INVALID');
    expect(await readFile(lock, 'utf8')).toBe('foreign-lock');
  } finally { await f.close(); }
});

it('joins a pending currentness observation on close and permits no post-close allocation effects', async () => {
  const f = await fixture(); let started!: () => void, resume!: () => void;
  const observing = new Promise<void>(resolve => { started = resolve; });
  const blocked = new Promise<void>(resolve => { resume = resolve; });
  const store = createLocalRuntimeGenerationRetention(f.root, policy(), async () => { started(); await blocked; });
  try {
    const pending = store.allocate('a'.repeat(64));
    const outcome = pending.catch(cause => cause);
    await observing;
    let joined = false; const closing = store.close().then(() => { joined = true; });
    await Promise.resolve(); expect(joined).toBe(false); resume();
    expect((await outcome).message).toBe('LOCAL_RUNTIME_GENERATION_RETENTION_UNISSUED'); await closing;
    expect(await readdir(f.root)).toEqual([]);
    await expect(store.allocate('b'.repeat(64))).rejects.toThrow('RETENTION_UNISSUED');
    await expect(store.close()).resolves.toBeUndefined();
  } finally { resume(); await store.close(); await f.close(); }
});

it('owner close disables the retained storage handle and leaves generated bytes in place', async () => {
  const f = await fixture(), owner = await createLocalRuntimeOutputReuseLifetime(join(f.root, 'placement'), 'eligible-http', policy());
  try {
    const store = owner.generations; if (!store) throw new Error('MISSING_RETENTION');
    const allocation = await store.allocate('a'.repeat(64)); await mkdir(join(allocation.directory, 'empty'), { mode: 0o700 });
    await writeFile(join(allocation.directory, 'runtime.mjs'), 'preserved', { mode: 0o600 });
    const before = store.observation(), closing = owner.close();
    // Owner closing fences calls immediately; its serial drain may reach the
    // storage close before or after this call. Both exact failures are closed
    // refusals, not capacity fallbacks or permission to finish an allocation.
    const closedRefusal = /^(LOCAL_RUNTIME_OUTPUT_REUSE|LOCAL_RUNTIME_GENERATION_RETENTION)_UNISSUED$/;
    await expect(store.allocate('b'.repeat(64))).rejects.toMatchObject({ message: expect.stringMatching(closedRefusal) });
    await expect(store.complete(allocation, { directory: allocation.directory })).rejects.toMatchObject({ message: expect.stringMatching(closedRefusal) });
    await closing; await owner.close();
    // After the joined close the storage's own phase is deterministically closed.
    await expect(store.allocate('b'.repeat(64))).rejects.toThrow('LOCAL_RUNTIME_GENERATION_RETENTION_UNISSUED');
    await expect(store.complete(allocation, { directory: allocation.directory })).rejects.toThrow('LOCAL_RUNTIME_GENERATION_RETENTION_UNISSUED');
    expect(store.observation()).toMatchObject({ state: 'closed', allocatedGenerations: before.allocatedGenerations,
      completedGenerations: before.completedGenerations, chargedBytes: before.chargedBytes });
    expect(await readdir(join(f.root, 'runtime'))).toHaveLength(1);
    expect(await readFile(join(allocation.directory, 'runtime.mjs'), 'utf8')).toBe('preserved');
  } finally { await owner.close(); await f.close(); }
});

it.each(['count', 'bytes'] as const)('continues allocating fresh clean generations after the optional %s cap without recycling reservations', async limit => { // typecast: Fixed host-policy matrix.
  const f = await fixture(), supplied = { ...policy(), maximumGenerations: limit === 'count' ? 1 : 10,
    maximumStoredBytes: limit === 'bytes' ? 4096 : 40960 };
  const owner = await createLocalRuntimeOutputReuseLifetime(join(f.root, 'placement'), 'eligible-http-and-query', supplied);
  try {
    const storage = owner.generations; if (!storage) throw new Error('MISSING_RETENTION');
    const first = await allocateOptionalLocalRuntimeGeneration(f.root, 'a'.repeat(64), storage);
    expect(first.allocation?.directory).toBe(first.directory);
    const second = await allocateOptionalLocalRuntimeGeneration(f.root, 'b'.repeat(64), storage);
    const third = await allocateOptionalLocalRuntimeGeneration(f.root, 'c'.repeat(64), storage);
    expect(second.allocation).toBeUndefined(); expect(third.allocation).toBeUndefined();
    expect(new Set([first.directory, second.directory, third.directory]).size).toBe(3);
    expect(await readdir(join(f.root, 'runtime'))).toHaveLength(3);
    await expect(storage.allocate('d'.repeat(64))).rejects.toThrow('RETENTION_BUDGET_EXCEEDED');
  } finally { await owner.close(); await f.close(); }
});

it('only treats initial retention and inventory capacity refusals as optional', async () => {
  for (const code of ['LOCAL_RUNTIME_GENERATION_RETENTION_BUDGET_EXCEEDED', 'LOCAL_RUNTIME_GENERATION_INVENTORY_BUDGET_EXCEEDED']) {
    expect(await optionalLocalRuntimeGenerationRetention(async () => { throw new Error(code); })).toBeUndefined();
  }
  const value = Object.freeze({ unchanged: true });
  expect(await optionalLocalRuntimeGenerationRetention(async () => value)).toBe(value);
  for (const code of ['LOCAL_RUNTIME_GENERATION_RETENTION_UNISSUED', 'LOCAL_RUNTIME_GENERATION_INVENTORY_CHANGED',
    'LOCAL_RUNTIME_GENERATION_DIRECTORY_INVALID', 'LOCAL_RUNTIME_GENERATION_COMPLETION_UNISSUED', 'ARTIFACT_OUTPUT_PUBLICATION_INVALID', 'EIO']) {
    const cause = new Error(code);
    await expect(optionalLocalRuntimeGenerationRetention(async () => { throw cause; })).rejects.toBe(cause);
  }
});

it('does not allocate a clean directory after owner close', async () => {
  const f = await fixture(), owner = await createLocalRuntimeOutputReuseLifetime(join(f.root, 'placement'), 'eligible-http', policy());
  try {
    const storage = owner.generations; if (!storage) throw new Error('MISSING_RETENTION');
    await owner.close();
    await expect(allocateOptionalLocalRuntimeGeneration(f.root, 'a'.repeat(64), storage)).rejects.toThrow('RETENTION_UNISSUED');
    expect(await readdir(f.root)).toEqual(['placement']);
  } finally { await owner.close(); await f.close(); }
});

it('does not convert publisher lock replacement into clean-allocation fallback', async () => {
  const f = await fixture(), owner = await createLocalRuntimeOutputReuseLifetime(join(f.root, 'placement'), 'eligible-http', policy());
  try {
    const storage = owner.generations; if (!storage) throw new Error('MISSING_RETENTION');
    const lock = join(f.root, 'placement', '.publisher-lock');
    await unlink(lock); await writeFile(lock, 'foreign-lock', { mode: 0o600 });
    await expect(allocateOptionalLocalRuntimeGeneration(f.root, 'a'.repeat(64), storage)).rejects.toThrow('PUBLICATION_INVALID');
    expect(await readdir(f.root)).toEqual(['placement']);
    await expect(owner.close()).rejects.toThrow('PUBLICATION_INVALID');
  } finally { await f.close(); }
});

it('discards only initial inventory capacity evidence and leaves original bytes untouched', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.root, 'runtime.mjs'), 'inert-output', { mode: 0o600 });
    const inventory = await optionalLocalRuntimeGenerationRetention(() => observeLocalRuntimeGenerationFiles(f.root,
      { maximumEntries: 8, maximumBytes: 1, maximumDepth: 2 }));
    expect(inventory).toBeUndefined();
    expect(await readFile(join(f.root, 'runtime.mjs'), 'utf8')).toBe('inert-output');
  } finally { await f.close(); }
});

it.each(['count', 'bytes'] as const)('observes the %s capacity fallback without probing storage or exposing source paths', async limit => { // typecast: Fixed neutral policy cases.
  const f = await fixture(); let ownerReads = 0;
  const supplied = { ...policy(), maximumGenerations: limit === 'count' ? 1 : 10, maximumStoredBytes: 4096 };
  const store = createLocalRuntimeGenerationRetention(f.root, supplied, async () => { ownerReads++; });
  const progress = createCompilationObservation();
  try {
    const initial = store.observation(); expect(Object.isFrozen(initial)).toBe(true);
    expect(initial).toMatchObject({ state: 'open', allocatedGenerations: 0, chargedBytes: 0, activePins: 0 });
    expect(ownerReads).toBe(0); expect(await readdir(f.root)).toEqual([]);
    await progress.run(async () => {
      await store.allocate('a'.repeat(64));
      expect(await optionalLocalRuntimeGenerationRetention(() => store.allocate('b'.repeat(64)))).toBeUndefined();
    });
    const observed = store.observation();
    expect(observed).toMatchObject({ allocatedGenerations: 1, completedGenerations: 0, chargedBytes: 4096,
      generationCountRefusals: limit === 'count' ? 1 : 0, storedBytesRefusals: limit === 'bytes' ? 1 : 0 });
    expect(progress.snapshot().generationRetention).toEqual(observed);
    const reads = ownerReads; for (let i = 0; i < 3; i++) store.observation(); expect(ownerReads).toBe(reads);
    expect(JSON.stringify(observed)).not.toContain(f.root); expect(JSON.stringify(observed)).not.toContain('a'.repeat(64));
    await store.close(); expect(store.observation()).toMatchObject({ state: 'closed', allocatedGenerations: 1, chargedBytes: 4096 });
    // Close retires proofs without pretending reserved output bytes were deleted.
    expect(await readdir(join(f.root, 'runtime'))).toHaveLength(1);
  } finally { await store.close(); await f.close(); }
});

it('reports no generation observation when the existing output owner has no generation policy', async () => {
  const f = await fixture(), owner = await createLocalRuntimeOutputReuseLifetime(join(f.root, 'placements'));
  try { expect(owner.retentionObservation()).toBeUndefined(); await owner.close(); expect(owner.retentionObservation()).toBeUndefined(); }
  finally { await owner.close(); await f.close(); }
});
