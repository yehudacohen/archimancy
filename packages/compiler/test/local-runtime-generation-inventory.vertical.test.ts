// Data-only filesystem inventory; no compiler child, provider or serving proof.
import { createHash } from 'node:crypto';
import { chmod, link, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { assertCompletedLocalRuntimeGenerationInventoryCurrent, captureCompletedLocalRuntimeGenerationInventory, captureCompletedLocalRuntimeArtifactFiles, observeLocalRuntimeGenerationFiles, observeLocalRuntimeStagedArtifactFiles, localRuntimeGenerationInventoryBudgetObservation, summarizeLocalRuntimeGenerationInventoryChanges } from '../src/pipeline/local-runtime-generation-inventory.js';

// typecast: Test-only one-shot IO scheduling hook; no production authority or seam.
const probe = vi.hoisted(() => ({ afterRead: undefined as (() => Promise<void>) | undefined }));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, open: async (...args: Parameters<typeof actual.open>) => {
    const handle = await actual.open(...args), read = handle.read;
    Reflect.set(handle, 'read', async (...readArgs: unknown[]) => {
      const result = await Reflect.apply(read, handle, readArgs);
      if (probe.afterRead) { const run = probe.afterRead; probe.afterRead = undefined; await run(); }
      return result;
    });
    return handle;
  } };
});
afterEach(() => { probe.afterRead = undefined; });

const bounds = { maximumEntries: 32, maximumBytes: 1024 * 1024, maximumDepth: 8 };
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-generation-inventory-')));
  return { root, close: () => rm(root, { recursive: true, force: true }) };
}

it('projects real membership, content and directory changes to counts and fixed family bits without member names', async () => {
  const f = await fixture();
  try {
    for (const name of ['agents', 'http', 'typekro', 'workflows']) await mkdir(join(f.root, name), { mode: 0o700 });
    await writeFile(join(f.root, 'agents', 'NEUTRAL_PRIVATE_MEMBER'), 'aa', { mode: 0o600 });
    await writeFile(join(f.root, 'http', 'removed.mjs'), 'xx', { mode: 0o600 });
    const before = await observeLocalRuntimeGenerationFiles(f.root, bounds);
    await writeFile(join(f.root, 'agents', 'NEUTRAL_PRIVATE_MEMBER'), 'longer neutral body');
    await rm(join(f.root, 'http', 'removed.mjs')); await rm(join(f.root, 'typekro'), { recursive: true });
    await mkdir(join(f.root, 'reactive', 'nested'), { mode: 0o700, recursive: true });
    await writeFile(join(f.root, 'reactive', 'nested', 'new'), 'new', { mode: 0o600 });
    await writeFile(join(f.root, 'NEUTRAL_OTHER_MEMBER'), 'x', { mode: 0o600 });
    await chmod(join(f.root, 'workflows'), 0o755);
    const after = await observeLocalRuntimeGenerationFiles(f.root, bounds), summary = summarizeLocalRuntimeGenerationInventoryChanges(before, after);
    expect(summary).toEqual({ addedFiles: 2, removedFiles: 1, changedFiles: 1,
      addedDirectories: 2, removedDirectories: 1, changedDirectories: 1, familyMask: 5507, logicalBytesDirection: 'increase' });
    expect(Object.isFrozen(summary)).toBe(true);
    expect(JSON.stringify(summary)).not.toMatch(/NEUTRAL|sha256:|\/|longer|removed\.mjs/u);
    // Observation and its summary are never an original joined-writer inventory.
    await expect(assertCompletedLocalRuntimeGenerationInventoryCurrent(after)).rejects.toThrow('INVENTORY_UNISSUED');
  } finally { await f.close(); }
});

it('separates equal-size byte/mode changes, shrinkage and unchanged observed metadata', async () => {
  const f = await fixture();
  try {
    const path = join(f.root, 'member'); await writeFile(path, 'ab', { mode: 0o600 });
    const before = await observeLocalRuntimeGenerationFiles(f.root, bounds);
    await writeFile(path, 'cd'); await chmod(path, 0o644);
    const edited = await observeLocalRuntimeGenerationFiles(f.root, bounds);
    expect(summarizeLocalRuntimeGenerationInventoryChanges(before, edited)).toMatchObject({ changedFiles: 1, familyMask: 4096, logicalBytesDirection: 'same' });
    expect(summarizeLocalRuntimeGenerationInventoryChanges(edited, edited)).toMatchObject({ changedFiles: 0, familyMask: 0, logicalBytesDirection: 'same' });
    await rm(path);
    expect(summarizeLocalRuntimeGenerationInventoryChanges(edited, await observeLocalRuntimeGenerationFiles(f.root, bounds)))
      .toMatchObject({ removedFiles: 1, logicalBytesDirection: 'decrease' });
  } finally { await f.close(); }
});

it('describes all bytes, modes and empty directories without returning private content or absolute paths', async () => {
  const f = await fixture();
  try {
    await mkdir(join(f.root, 'assets'), { mode: 0o755 }); await chmod(join(f.root, 'assets'), 0o755); await mkdir(join(f.root, 'empty'), { mode: 0o700 });
    await writeFile(join(f.root, 'runtime.mjs'), 'export const count=1;', { mode: 0o644 });
    await writeFile(join(f.root, 'assets', 'private.txt'), 'NEUTRAL_PRIVATE_CONTENT', { mode: 0o600 });
    const result = await observeLocalRuntimeGenerationFiles(f.root, bounds);
    expect(result.files.map(file => file.path)).toEqual(['assets/private.txt', 'runtime.mjs']);
    expect(result.directories).toEqual([{ path: '', mode: 0o700 }, { path: 'assets', mode: 0o755 }, { path: 'empty', mode: 0o700 }]);
    expect(result.files[0]).toMatchObject({ mode: 0o600, bytes: 23 });
    expect(JSON.stringify(result)).not.toContain('NEUTRAL_PRIVATE_CONTENT'); expect(JSON.stringify(result)).not.toContain(f.root);
    expect(Object.isFrozen(result)).toBe(true); expect(Object.isFrozen(result.files[0])).toBe(true);
  } finally { await f.close(); }
});

it('produces the same content digest in two original locations and detects byte, mode and empty-directory differences', async () => {
  const a = await fixture(), b = await fixture();
  try {
    for (const f of [a, b]) await writeFile(join(f.root, 'runtime.mjs'), 'same bytes', { mode: 0o600 });
    const first = await observeLocalRuntimeGenerationFiles(a.root, bounds);
    expect((await observeLocalRuntimeGenerationFiles(b.root, bounds)).digest).toBe(first.digest);
    await writeFile(join(b.root, 'runtime.mjs'), 'next bytes', { mode: 0o600 });
    expect((await observeLocalRuntimeGenerationFiles(b.root, bounds)).digest).not.toBe(first.digest);
    await writeFile(join(b.root, 'runtime.mjs'), 'same bytes'); await chmod(join(b.root, 'runtime.mjs'), 0o644);
    expect((await observeLocalRuntimeGenerationFiles(b.root, bounds)).digest).not.toBe(first.digest);
    await chmod(join(b.root, 'runtime.mjs'), 0o600); await mkdir(join(b.root, 'empty'), { mode: 0o700 });
    expect((await observeLocalRuntimeGenerationFiles(b.root, bounds)).digest).not.toBe(first.digest);
  } finally { await a.close(); await b.close(); }
});

it('streams a file larger than one read chunk with its exact digest and logical byte count', async () => {
  const f = await fixture();
  try {
    const bytes = Buffer.alloc(128 * 1024 + 17, 37); await writeFile(join(f.root, 'asset.bin'), bytes, { mode: 0o600 });
    const result = await observeLocalRuntimeGenerationFiles(f.root, bounds);
    expect(result.logicalBytes).toBe(bytes.length);
    expect(result.files[0]?.digest).toBe('sha256:' + createHash('sha256').update(bytes).digest('hex'));
  } finally { await f.close(); }
});

it('enforces explicit entry, byte and directory-depth budgets including empty directories', async () => {
  const f = await fixture();
  try {
    await mkdir(join(f.root, 'nested'), { mode: 0o755 }); await writeFile(join(f.root, 'nested', 'asset'), '1234', { mode: 0o600 });
    for (const selected of [{ ...bounds, maximumEntries: 1 }, { ...bounds, maximumBytes: 3 }, { ...bounds, maximumDepth: 0 }]) {
      await expect(observeLocalRuntimeGenerationFiles(f.root, selected)).rejects.toThrow('LOCAL_RUNTIME_GENERATION_INVENTORY_BUDGET_EXCEEDED');
    }
  } finally { await f.close(); }
});

it('rejects weak root modes, symlink members and multiply-linked files without following foreign data', async () => {
  const f = await fixture(), foreign = await fixture();
  try {
    await chmod(f.root, 0o755); await expect(observeLocalRuntimeGenerationFiles(f.root, bounds)).rejects.toThrow('INVENTORY_INVALID'); await chmod(f.root, 0o700);
    await writeFile(join(foreign.root, 'private'), 'FOREIGN_PRIVATE', { mode: 0o600 }); await symlink(join(foreign.root, 'private'), join(f.root, 'linked'));
    await expect(observeLocalRuntimeGenerationFiles(f.root, bounds)).rejects.toThrow('INVENTORY_INVALID'); await rm(join(f.root, 'linked'));
    await link(join(foreign.root, 'private'), join(f.root, 'hardlinked'));
    await expect(observeLocalRuntimeGenerationFiles(f.root, bounds)).rejects.toThrow('INVENTORY_INVALID');
  } finally { await f.close(); await foreign.close(); }
});

it('rejects writable members and invalid host policies without invoking accessors', async () => {
  const f = await fixture(); let reads = 0;
  try {
    await writeFile(join(f.root, 'runtime.mjs'), 'ordinary', { mode: 0o600 }); await chmod(join(f.root, 'runtime.mjs'), 0o666);
    await expect(observeLocalRuntimeGenerationFiles(f.root, bounds)).rejects.toThrow('INVENTORY_INVALID');
    const getter = { ...bounds, get maximumBytes(): number { reads++; throw new Error('GETTER_MUST_NOT_RUN'); } };
    await expect(observeLocalRuntimeGenerationFiles(f.root, getter)).rejects.toThrow('INVENTORY_INVALID'); expect(reads).toBe(0);
    for (const selected of [{ ...bounds, maximumBytes: -1 }, { ...bounds, maximumEntries: NaN }, { ...bounds, extra: 1 }]) {
      await expect(observeLocalRuntimeGenerationFiles(f.root, selected)).rejects.toThrow('INVENTORY_INVALID');
    }
  } finally { await f.close(); }
});

it('refuses same-size file mutation during descriptor hashing rather than issuing a mixed-byte inventory', async () => {
  const f = await fixture();
  try {
    const path = join(f.root, 'runtime.mjs');
    await writeFile(path, Buffer.alloc(128 * 1024, 65), { mode: 0o600 });
    probe.afterRead = () => writeFile(path, Buffer.alloc(128 * 1024, 66));
    await expect(observeLocalRuntimeGenerationFiles(f.root, bounds)).rejects.toThrow('INVENTORY_INVALID');
    expect(probe.afterRead).toBeUndefined();
  } finally { await f.close(); }
});

it('captures host bounds before the first await rather than following caller mutation', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.root, 'runtime.mjs'), '1234', { mode: 0o600 });
    const lowered = { ...bounds }; const first = observeLocalRuntimeGenerationFiles(f.root, lowered); lowered.maximumBytes = 0;
    expect((await first).logicalBytes).toBe(4);
    const raised = { ...bounds, maximumBytes: 3 }; const refused = observeLocalRuntimeGenerationFiles(f.root, raised); raised.maximumBytes = bounds.maximumBytes;
    await expect(refused).rejects.toThrow('INVENTORY_BUDGET_EXCEEDED');
  } finally { await f.close(); }
});

it('never upgrades observed or copied data into a completed-generation proof', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.root, 'runtime.mjs'), 'ordinary', { mode: 0o600 });
    const observed = await observeLocalRuntimeGenerationFiles(f.root, bounds);
    await expect(assertCompletedLocalRuntimeGenerationInventoryCurrent(observed)).rejects.toThrow('INVENTORY_UNISSUED');
    await expect(assertCompletedLocalRuntimeGenerationInventoryCurrent(structuredClone(observed))).rejects.toThrow('INVENTORY_UNISSUED');
    await expect(captureCompletedLocalRuntimeGenerationInventory({ directory: f.root }, bounds)).rejects.toThrow('DIRECTORY_INVALID');
  } finally { await f.close(); }
});


it('observes an emitted 0755 context only beneath an owned private staging root, without widening ordinary root or joined inventory policy', async () => {
  const f = await fixture();
  try {
    const context = join(f.root, 'reactive', 'receiver'); await mkdir(context, { recursive: true, mode: 0o755 });
    await chmod(join(f.root, 'reactive'), 0o755); await chmod(context, 0o755);
    await writeFile(join(context, 'runtime.mjs'), 'export const count=1;', { mode: 0o644 });
    await expect(observeLocalRuntimeGenerationFiles(context, bounds)).rejects.toThrow('INVENTORY_INVALID');
    const inventory = await observeLocalRuntimeStagedArtifactFiles(f.root, context, bounds);
    expect(inventory.files).toHaveLength(1); expect(inventory.files[0]?.path).toBe('runtime.mjs');
    expect(inventory.directories).toEqual([{ path: '', mode: 0o755 }]);
    await expect(assertCompletedLocalRuntimeGenerationInventoryCurrent(inventory)).rejects.toThrow('INVENTORY_UNISSUED');
    expect(() => captureCompletedLocalRuntimeArtifactFiles(inventory, context)).toThrow('INVENTORY_UNISSUED');
    expect(JSON.stringify(inventory)).not.toContain(f.root);
  } finally { await f.close(); }
});

it.each(['public-root', 'writable-parent', 'symlink-parent', 'outside-root'])('refuses staged context layout %s without following/adopting it', async layout => {
  const f = await fixture(), other = await fixture();
  try {
    let privateRoot = f.root, context = join(f.root, 'reactive', 'receiver'); await mkdir(context, { recursive: true, mode: 0o755 });
    await writeFile(join(context, 'runtime.mjs'), 'ordinary', { mode: 0o600 });
    if (layout === 'public-root') await chmod(f.root, 0o755);
    if (layout === 'writable-parent') await chmod(join(f.root, 'reactive'), 0o777);
    if (layout === 'symlink-parent') { await symlink(join(f.root, 'reactive'), join(f.root, 'linked')); context = join(f.root, 'linked', 'receiver'); }
    if (layout === 'outside-root') {
      // An owned common parent avoids a redundant refusal on /private/tmp's
      // mode: removing lexical containment really would read this sibling.
      privateRoot = join(f.root, 'anchor'); await mkdir(privateRoot, { mode: 0o700 });
      context = join(f.root, 'outside'); await mkdir(context, { mode: 0o755 });
      await writeFile(join(context, 'private'), 'FOREIGN_PRIVATE', { mode: 0o600 });
    }
    const failure = await observeLocalRuntimeStagedArtifactFiles(privateRoot, context, bounds).then(() => undefined, cause => cause);
    expect(failure).toBeInstanceOf(Error); expect(failure.message).toBe('LOCAL_RUNTIME_GENERATION_INVENTORY_INVALID');
    expect(failure.cause).toBeUndefined(); expect(String(failure)).not.toContain(f.root); expect(String(failure)).not.toContain('FOREIGN_PRIVATE');
  } finally { await f.close(); await other.close(); }
});

it('uses the existing descriptor mutation and byte-budget checks for staged artifacts', async () => {
  const f = await fixture();
  try {
    const context = join(f.root, 'receiver'); await mkdir(context, { mode: 0o755 });
    const file = join(context, 'runtime.mjs'); await writeFile(file, '1234', { mode: 0o600 });
    await expect(observeLocalRuntimeStagedArtifactFiles(f.root, context, { ...bounds, maximumBytes: 3 })).rejects.toThrow('INVENTORY_BUDGET_EXCEEDED');
    probe.afterRead = () => writeFile(file, '5678');
    await expect(observeLocalRuntimeStagedArtifactFiles(f.root, context, bounds)).rejects.toThrow('INVENTORY_INVALID');
    expect(probe.afterRead).toBeUndefined();
  } finally { await f.close(); }
});


it('rechecks staging ancestors even when their new mode is independently allowed and the context bytes stay unchanged', async () => {
  const f = await fixture();
  try {
    const parent = join(f.root, 'reactive'), context = join(parent, 'receiver');
    await mkdir(context, { recursive: true, mode: 0o755 });
    await chmod(parent, 0o755); await chmod(context, 0o755);
    await writeFile(join(context, 'runtime.mjs'), 'ordinary', { mode: 0o600 });
    probe.afterRead = () => chmod(parent, 0o700);
    await expect(observeLocalRuntimeStagedArtifactFiles(f.root, context, bounds)).rejects.toThrow('INVENTORY_INVALID');
    expect(probe.afterRead).toBeUndefined();
    expect((await observeLocalRuntimeStagedArtifactFiles(f.root, context, bounds)).files).toHaveLength(1);
  } finally { await f.close(); }
});

const inventoryBudgetLimits: ('entries' | 'bytes' | 'depth')[] = ['entries', 'bytes', 'depth'];
it.each(inventoryBudgetLimits)('retains a path-free issued %s budget sample without changing capacity refusal', async limit => {
  const f = await fixture();
  try {
    await mkdir(join(f.root, 'nested'), { mode: 0o700 });
    await writeFile(join(f.root, 'nested', 'private-sentinel'), '1234', { mode: 0o600 });
    const policy = { ...bounds, maximumEntries: limit === 'entries' ? 0 : bounds.maximumEntries,
      maximumBytes: limit === 'bytes' ? 3 : bounds.maximumBytes, maximumDepth: limit === 'depth' ? 0 : bounds.maximumDepth };
    let failure: unknown;
    try { await observeLocalRuntimeGenerationFiles(f.root, policy); } catch (cause) { failure = cause; }
    expect(failure).toBeInstanceOf(Error);
    expect(failure).toHaveProperty('message', 'LOCAL_RUNTIME_GENERATION_INVENTORY_BUDGET_EXCEEDED');
    const detail = localRuntimeGenerationInventoryBudgetObservation(failure);
    expect(detail).toEqual({ limit, observed: limit === 'bytes' ? 4 : 1, maximum: limit === 'bytes' ? 3 : 0 });
    expect(Object.isFrozen(detail)).toBe(true);
    expect(JSON.stringify(detail)).not.toContain(f.root); expect(JSON.stringify(detail)).not.toContain('private-sentinel');
    expect(localRuntimeGenerationInventoryBudgetObservation(Object.assign({}, failure))).toBeUndefined();
    expect(localRuntimeGenerationInventoryBudgetObservation(new Error('LOCAL_RUNTIME_GENERATION_INVENTORY_BUDGET_EXCEEDED'))).toBeUndefined();
  } finally { await f.close(); }
});

it('does not read arbitrary error properties or turn invalid/currentness failure into capacity detail', async () => {
  let reads = 0;
  const foreign = { get message() { reads++; throw new Error('PRIVATE_SENTINEL'); } };
  expect(localRuntimeGenerationInventoryBudgetObservation(foreign)).toBeUndefined();
  expect(localRuntimeGenerationInventoryBudgetObservation(new Proxy({}, { get() { reads++; throw new Error('PRIVATE_SENTINEL'); } }))).toBeUndefined();
  expect(reads).toBe(0);
  const f = await fixture();
  try {
    await writeFile(join(f.root, 'writable'), 'private', { mode: 0o600 }); await chmod(join(f.root, 'writable'), 0o666);
    let failure: unknown;
    try { await observeLocalRuntimeGenerationFiles(f.root, bounds); } catch (cause) { failure = cause; }
    expect(failure).toHaveProperty('message', 'LOCAL_RUNTIME_GENERATION_INVENTORY_INVALID');
    expect(localRuntimeGenerationInventoryBudgetObservation(failure)).toBeUndefined();
  } finally { await f.close(); }
});
