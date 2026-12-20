// Durable post-run custody for runtime generation directories. Real filesystem,
// no compiler child, provider or serving proof; a record is data, never authority.
import { execFile, spawn } from 'node:child_process';
import { constants } from 'node:fs';
import { format, inspect, promisify } from 'node:util';
import { Console } from 'node:console';
import { Writable } from 'node:stream';
import { randomUUID } from 'node:crypto';
import { access, chmod, link, lstat, mkdir, mkdtemp, open, readFile, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { createLocalRuntimeGenerationLiveUseProbe, classifyLocalRuntimeGenerationLsofObservation, MINIMUM_DELETE_GRACE_MS, deleteQuarantinedLocalRuntimeGenerationCustody, listLocalRuntimeGenerationCustody, lsofAndProcessListLiveUseProbe,
  observeLegacyLocalRuntimeGenerationCustody, quarantineLocalRuntimeGenerationCustody, readLocalRuntimeGenerationCustody,
  recordLocalRuntimeGenerationCustody, restoreLocalRuntimeGenerationCustody, retireLocalRuntimeGenerationCustody,
  type LocalRuntimeGenerationCustodyDependencies, type LocalRuntimeGenerationRetireDependencies } from '../src/pipeline/local-runtime-generation-custody.js';
import { observeLocalRuntimeGenerationFiles } from '../src/pipeline/local-runtime-generation-inventory.js';

// Fault only the original initial-publication temp-name retirement. All other
// filesystem behavior stays real. No command/process mocking is used here.
const publicationFault = vi.hoisted((): { failure?: Error | undefined; temporary?: string | undefined } => ({}));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  return { ...actual, unlink: async (path: Parameters<typeof actual.unlink>[0]) => {
    if (publicationFault.failure && typeof path === 'string' && path.includes('/runtime-custody/.') && path.endsWith('.tmp')) {
      publicationFault.temporary = path; throw publicationFault.failure;
    }
    return actual.unlink(path);
  } };
});
afterEach(() => { publicationFault.failure = undefined; publicationFault.temporary = undefined; });

const bounds = { maximumEntries: 64, maximumBytes: 4 * 1024 * 1024, maximumDepth: 8 };
const day = 24 * 60 * 60 * 1000;
const roles: { readonly current: true; readonly fallback: true; readonly recovery: true } = { current: true, fallback: true, recovery: true };
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0)) await cleanup(); });
const exists = (path: string) => access(path).then(() => true, () => false);

async function fixture(options: { heldMaterial?: boolean; empty?: boolean } = {}) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-generation-custody-')));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  const name = `${'a'.repeat(64)}-${randomUUID()}`;
  const directory = join(root, 'runtime', name);
  await mkdir(directory, { mode: 0o700, recursive: true });
  if (!options.empty) {
    await mkdir(join(directory, 'typekro', 'processors'), { mode: 0o700, recursive: true });
    await writeFile(join(directory, 'typekro', 'processors', 'processor.mjs'), 'neutral-bundle-'.repeat(2000), { mode: 0o600 });
    await writeFile(join(directory, 'typekro', 'workflow.mjs'), 'neutral-workflow', { mode: 0o600 });
    await writeFile(join(directory, 'typekro', 'manifest.json'), '{}', { mode: 0o600 });
  }
  if (options.heldMaterial) {
    await mkdir(join(directory, 'private-configuration'), { mode: 0o700 });
    await writeFile(join(directory, 'private-configuration', 'NEUTRAL_PRIVATE_MEMBER'), 'neutral-private', { mode: 0o600 });
  }
  let clock = Date.UTC(2026, 10, 8);
  const deps: LocalRuntimeGenerationRetireDependencies & { probe: { inUse: () => Promise<boolean> } } = {
    inventory: bounds, now: () => clock, probe: { inUse: async () => false }, authorizeRoleClosure: async by => by === 'neutral-owner' };
  const created = async () => recordLocalRuntimeGenerationCustody(root, directory, await observeLocalRuntimeGenerationFiles(directory, bounds), 'neutral-owner', deps);
  const retired = async () => { await created(); return retireLocalRuntimeGenerationCustody(root, name, { by: 'neutral-owner', roles }, deps); };
  return { root, name, directory, deps, created, retired, advance: (ms: number) => { clock += ms; },
    quarantined: join(root, 'runtime-quarantine', name) };
}
const refusal = (code: string) => `LOCAL_RUNTIME_GENERATION_CUSTODY_${code}`;

it('removes only a genuinely empty generation after seven days, reporting no file-byte recovery', async () => {
  const f = await fixture({ empty: true });
  const recorded = await f.created();
  expect(recorded).toMatchObject({ state: 'recorded', origin: 'created' });
  expect(recorded.inventory.heldMaterial).toBe(false);
  await retireLocalRuntimeGenerationCustody(f.root, f.name, { by: 'neutral-owner', roles }, f.deps);
  await quarantineLocalRuntimeGenerationCustody(f.root, f.name, f.deps);
  expect(await exists(f.directory)).toBe(false);
  expect(await exists(f.quarantined)).toBe(true);
  f.advance(8 * day);
  const done = await deleteQuarantinedLocalRuntimeGenerationCustody(f.root, f.name, { graceMs: 7 * day }, f.deps);
  expect(done.state).toBe('deleted');
  expect(await exists(f.quarantined)).toBe(false);
  expect(await exists(f.directory)).toBe(false);
  expect(done.recovery?.logicalBytes).toBe(recorded.inventory.logicalBytes);
  expect(done.recovery?.allocatedBytes).toBeGreaterThanOrEqual(done.recovery?.logicalBytes ?? Infinity);
  expect(done.history.map(entry => entry.state)).toEqual(['recorded', 'retired', 'quarantined', 'deleting', 'deleted']);
  expect((await readLocalRuntimeGenerationCustody(f.root, f.name)).state).toBe('deleted');
});

it('does not retire unless a named owner closes all three roles', async () => {
  const f = await fixture(); await f.created();
  for (const closed of [{ by: '', roles }, { by: 'neutral-owner', roles: { ...roles, fallback: false } }, { by: 'neutral-owner', roles: { ...roles, recovery: undefined } }]) {
    // typecast: negative test of the runtime check against a caller that bypasses the static type.
    await expect(retireLocalRuntimeGenerationCustody(f.root, f.name, closed as never, f.deps)).rejects.toThrow(refusal('ROLES_NOT_CLOSED'));
  }
  expect((await readLocalRuntimeGenerationCustody(f.root, f.name)).state).toBe('recorded');
});

it('refuses retirement when content changed after it was recorded or when use is observed or undecided', async () => {
  const f = await fixture(); await f.created();
  await expect(retireLocalRuntimeGenerationCustody(f.root, f.name, { by: 'neutral-owner', roles }, { ...f.deps, probe: { inUse: async () => true } })).rejects.toThrow(refusal('IN_USE'));
  const undecided = new Error('LOCAL_RUNTIME_GENERATION_CUSTODY_LIVE_USE_UNDECIDED');
  await expect(retireLocalRuntimeGenerationCustody(f.root, f.name, { by: 'neutral-owner', roles }, { ...f.deps, probe: { inUse: async () => { throw undecided; } } })).rejects.toBe(undecided);
  await writeFile(join(f.directory, 'typekro', 'manifest.json'), '{"changed":true}', { mode: 0o600 });
  await expect(retireLocalRuntimeGenerationCustody(f.root, f.name, { by: 'neutral-owner', roles }, f.deps)).rejects.toThrow(refusal('CONTENT_CHANGED'));
  expect((await readLocalRuntimeGenerationCustody(f.root, f.name)).state).toBe('recorded');
});

it('keeps the directory when deletion is attempted too early, and restores a quarantined directory exactly', async () => {
  const f = await fixture({ empty: true }); await f.retired(); await quarantineLocalRuntimeGenerationCustody(f.root, f.name, f.deps);
  f.advance(day / 2);
  await expect(deleteQuarantinedLocalRuntimeGenerationCustody(f.root, f.name, { graceMs: 7 * day }, f.deps)).rejects.toThrow(refusal('GRACE_NOT_ELAPSED'));
  expect(await exists(f.quarantined)).toBe(true);
  const restored = await restoreLocalRuntimeGenerationCustody(f.root, f.name, f.deps);
  expect(restored.state).toBe('recorded');
  expect((await observeLocalRuntimeGenerationFiles(f.directory, bounds)).digest).toBe(restored.inventory.digest);
});

it('holds nonempty evidence at quarantine, before any live-use probe or path move, even when roles were declared closed', async () => {
  const f = await fixture({ heldMaterial: true });
  expect((await f.retired()).inventory.heldMaterial).toBe(true);
  const probe = vi.fn(async () => false);
  await expect(quarantineLocalRuntimeGenerationCustody(f.root, f.name, { ...f.deps, probe: { inUse: probe } })).rejects.toThrow(refusal('MATERIAL_HELD'));
  expect(probe).not.toHaveBeenCalled(); expect(await exists(f.directory)).toBe(true);
  expect(await exists(f.quarantined)).toBe(false);
  expect(await readFile(join(f.directory, 'private-configuration', 'NEUTRAL_PRIVATE_MEMBER'), 'utf8')).toBe('neutral-private');
});

it('stops without removing anything when an unrecorded member appears in quarantine', async () => {
  const f = await fixture({ empty: true }); await f.retired(); await quarantineLocalRuntimeGenerationCustody(f.root, f.name, f.deps);
  await writeFile(join(f.quarantined, 'unrecorded-evidence.txt'), 'neutral-evidence', { mode: 0o600 });
  f.advance(8 * day);
  await expect(deleteQuarantinedLocalRuntimeGenerationCustody(f.root, f.name, { graceMs: 7 * day }, f.deps)).rejects.toThrow(refusal('CONTENT_CHANGED'));
  expect(await exists(join(f.quarantined, 'unrecorded-evidence.txt'))).toBe(true);
  expect((await readLocalRuntimeGenerationCustody(f.root, f.name)).state).toBe('quarantined');
});

it('preserves an interrupted deletion as unresolved, without removing a new remainder or claiming missing bytes', async () => {
  const f = await fixture({ empty: true }); await f.retired(); await quarantineLocalRuntimeGenerationCustody(f.root, f.name, f.deps);
  f.advance(8 * day);
  const record = await readLocalRuntimeGenerationCustody(f.root, f.name);
  const partial = { ...record, state: 'deleting', history: [...record.history, { state: 'deleting', at: new Date(Date.UTC(2026, 10, 10)).toISOString() }] };
  const path = join(f.root, 'runtime-custody', `${f.name}.json`), bytes = JSON.stringify(partial) + '\n';
  await writeFile(path, bytes, { mode: 0o600 });
  await writeFile(join(f.quarantined, 'unattributed-evidence'), 'neutral', { mode: 0o600 });
  await expect(deleteQuarantinedLocalRuntimeGenerationCustody(f.root, f.name, { graceMs: 7 * day }, f.deps)).rejects.toThrow(refusal('DELETION_OUTCOME_UNRESOLVED'));
  expect(await readFile(path, 'utf8')).toBe(bytes);
  expect(await readFile(join(f.quarantined, 'unattributed-evidence'), 'utf8')).toBe('neutral');
  expect((await readLocalRuntimeGenerationCustody(f.root, f.name)).inventory).toEqual(record.inventory);
});

it('finishes a quarantine whose rename completed before the record was written', async () => {
  const f = await fixture({ empty: true }); await f.retired();
  await mkdir(join(f.root, 'runtime-quarantine'), { mode: 0o700 });
  await rename(f.directory, f.quarantined);
  expect((await quarantineLocalRuntimeGenerationCustody(f.root, f.name, f.deps)).state).toBe('quarantined');
});

it('refuses a directory present in both places or neither, and a tampered record', async () => {
  const f = await fixture({ empty: true }); await f.retired();
  await rm(f.directory, { recursive: true });
  await expect(quarantineLocalRuntimeGenerationCustody(f.root, f.name, f.deps)).rejects.toThrow(refusal('DIRECTORY_MISSING'));
  const path = join(f.root, 'runtime-custody', `${f.name}.json`);
  const record = JSON.parse(await readFile(path, 'utf8'));
  await writeFile(path, JSON.stringify({ ...record, inventory: { ...record.inventory, files: [{ ...record.inventory.files[0], path: '../escape' }] } }));
  await expect(readLocalRuntimeGenerationCustody(f.root, f.name)).rejects.toThrow(refusal('RECORD_INVALID'));
  await writeFile(path, JSON.stringify({ ...record, extra: true }));
  await expect(readLocalRuntimeGenerationCustody(f.root, f.name)).rejects.toThrow(refusal('RECORD_INVALID'));
});

it('records an older directory from observed facts only and lists records without touching generations', async () => {
  const f = await fixture();
  const legacy = await observeLegacyLocalRuntimeGenerationCustody(f.root, f.name, 'neutral-observer', f.deps);
  expect(legacy).toMatchObject({ origin: 'legacy-observed', state: 'recorded' });
  await expect(observeLegacyLocalRuntimeGenerationCustody(f.root, f.name, 'neutral-observer', f.deps)).rejects.toThrow(refusal('RECORD_EXISTS'));
  await expect(observeLegacyLocalRuntimeGenerationCustody(f.root, 'not-a-generation', 'neutral-observer', f.deps)).rejects.toThrow(refusal('NAME_INVALID'));
  expect(await listLocalRuntimeGenerationCustody(f.root)).toEqual([{ name: f.name, origin: 'legacy-observed', state: 'recorded',
    logicalBytes: legacy.inventory.logicalBytes, heldMaterial: true }]);
  expect(await exists(f.directory)).toBe(true);
});

it('default probe sees a process using the directory as its cwd or in its command line, and a free directory', async () => {
  const f = await fixture();
  expect(await lsofAndProcessListLiveUseProbe.inUse(f.directory)).toBe(false);
  const wait = ['-e', 'setTimeout(() => {}, 60000)'];
  const holder = spawn(process.execPath, wait, { cwd: f.directory, stdio: 'ignore' });
  const loaded = spawn(process.execPath, [...wait, join(f.directory, 'typekro', 'workflow.mjs')], { stdio: 'ignore' });
  cleanups.push(async () => { holder.kill(); loaded.kill(); });
  await new Promise(resolve => setTimeout(resolve, 300));
  expect(await lsofAndProcessListLiveUseProbe.inUse(f.directory)).toBe(true);
  holder.kill(); await new Promise(resolve => holder.once('exit', resolve));
  expect(await lsofAndProcessListLiveUseProbe.inUse(f.directory)).toBe(true); // still named by the second process
  loaded.kill(); await new Promise(resolve => loaded.once('exit', resolve));
  expect(await lsofAndProcessListLiveUseProbe.inUse(f.directory)).toBe(false);
}, 30_000);

it('holds every nonempty generation, including innocuously named source, debug, memory and configuration members', async () => {
  const members: readonly (readonly [string, string])[] = [['compiler-query-baseline-failure.private.json', '{"message":"neutral-private"}'], ['notes.txt', 'neutral'],
    [join('typekro', 'neutral-config.json'), '{}'], [join('typekro', 'retained-debug-capsule.json'), '{}'], [join('typekro', 'processors', 'my.credentials.mjs'), 'x']];
  for (const [member, content] of members) {
    const f = await fixture();
    await writeFile(join(f.directory, member), content, { mode: 0o600 });
    expect((await f.created()).inventory.heldMaterial, member).toBe(true);
  }
  const clean = await fixture();
  await writeFile(join(clean.directory, '.local-runtime-compiler-memory-abc123.json'), '{}', { mode: 0o600 });
  expect((await clean.created()).inventory.heldMaterial).toBe(true);
});

it('refuses retirement without a positive owner authority decision, and refuses a delete grace below the minimum', async () => {
  const f = await fixture({ empty: true }); await f.created();
  const closed = { by: 'someone-else', roles };
  await expect(retireLocalRuntimeGenerationCustody(f.root, f.name, closed, f.deps)).rejects.toThrow(refusal('ROLE_CLOSURE_UNAUTHORIZED'));
  // typecast: negative test of a caller that omits the required authority seam.
  await expect(retireLocalRuntimeGenerationCustody(f.root, f.name, { by: 'neutral-owner', roles }, { ...f.deps, authorizeRoleClosure: undefined } as never)).rejects.toThrow(refusal('ROLE_CLOSURE_UNAUTHORIZED'));
  await retireLocalRuntimeGenerationCustody(f.root, f.name, { by: 'neutral-owner', roles }, f.deps);
  await quarantineLocalRuntimeGenerationCustody(f.root, f.name, f.deps);
  f.advance(30 * day);
  for (const graceMs of [0, day, MINIMUM_DELETE_GRACE_MS - 1, -1, 1.5, NaN, Infinity]) {
    await expect(deleteQuarantinedLocalRuntimeGenerationCustody(f.root, f.name, { graceMs }, f.deps)).rejects.toThrow(refusal('GRACE_INVALID'));
  }
  expect(await exists(f.quarantined)).toBe(true);
});

it('reconciles an interrupted restore but preserves missing deletion locations as unresolved', async () => {
  const f = await fixture({ empty: true }); await f.retired(); await quarantineLocalRuntimeGenerationCustody(f.root, f.name, f.deps);
  await rename(f.quarantined, f.directory); // restore stopped after its rename, record still says quarantined
  expect((await readLocalRuntimeGenerationCustody(f.root, f.name)).state).toBe('quarantined');
  expect((await restoreLocalRuntimeGenerationCustody(f.root, f.name, f.deps)).state).toBe('recorded');

  const g = await fixture({ empty: true }); await g.retired(); await quarantineLocalRuntimeGenerationCustody(g.root, g.name, g.deps);
  const record = await readLocalRuntimeGenerationCustody(g.root, g.name);
  await writeFile(join(g.root, 'runtime-custody', `${g.name}.json`), JSON.stringify({ ...record, state: 'deleting',
    history: [...record.history, { state: 'deleting', at: new Date(Date.UTC(2026, 10, 9)).toISOString() }] }) + '\n', { mode: 0o600 });
  await rm(g.quarantined, { recursive: true }); // everything removed, final record never written
  g.advance(3 * day);
  const path = join(g.root, 'runtime-custody', `${g.name}.json`), before = await readFile(path, 'utf8');
  await expect(deleteQuarantinedLocalRuntimeGenerationCustody(g.root, g.name, { graceMs: 7 * day }, g.deps)).rejects.toThrow(refusal('DELETION_OUTCOME_UNRESOLVED'));
  expect(await readFile(path, 'utf8')).toBe(before);
  expect((await readLocalRuntimeGenerationCustody(g.root, g.name)).inventory.files).toEqual(record.inventory.files);
});

it('keeps the actual empty-generation deletion record bounded without claiming recovered file bytes', async () => {
  const f = await fixture({ empty: true }); const recorded = await f.retired();
  await quarantineLocalRuntimeGenerationCustody(f.root, f.name, f.deps); f.advance(8 * day);
  const done = await deleteQuarantinedLocalRuntimeGenerationCustody(f.root, f.name, { graceMs: 7 * day }, f.deps);
  expect(done.inventory).toMatchObject({ digest: recorded.inventory.digest, logicalBytes: recorded.inventory.logicalBytes, files: [], directories: [] });
  expect((await readFile(join(f.root, 'runtime-custody', `${f.name}.json`), 'utf8')).length).toBeLessThan(2048);
});


it('rejects malformed and noncanonical timestamps in all record time fields, preserving record bytes', async () => {
  const f = await fixture({ empty: true }); await f.retired(); await quarantineLocalRuntimeGenerationCustody(f.root, f.name, f.deps);
  const path = join(f.root, 'runtime-custody', `${f.name}.json`), original = JSON.parse(await readFile(path, 'utf8'));
  for (const bad of ['not-a-date', '2026-02-30T00:00:00.000Z', '2026-11-08', '']) {
    const records = [
      { ...original, recordedAt: bad },
      { ...original, history: original.history.map((entry: object) => ({ ...entry, at: bad })) },
      { ...original, closedRoles: { ...original.closedRoles, at: bad } },
    ];
    for (const record of records) {
      const bytes = JSON.stringify(record); await writeFile(path, bytes, { mode: 0o600 });
      await expect(deleteQuarantinedLocalRuntimeGenerationCustody(f.root, f.name, { graceMs: 7 * day }, f.deps)).rejects.toThrow(refusal('RECORD_INVALID'));
      expect(await readFile(path, 'utf8')).toBe(bytes); expect(await exists(f.quarantined)).toBe(true);
    }
  }
});

it('rejects invalid clocks and a future quarantine without mutation', async () => {
  const f = await fixture({ empty: true }); await f.retired(); await quarantineLocalRuntimeGenerationCustody(f.root, f.name, f.deps);
  for (const now of [NaN, Infinity, -1, 1.5]) {
    await expect(deleteQuarantinedLocalRuntimeGenerationCustody(f.root, f.name, { graceMs: 7 * day }, { ...f.deps, now: () => now })).rejects.toThrow(refusal('CLOCK_INVALID'));
  }
  f.advance(-day);
  await expect(deleteQuarantinedLocalRuntimeGenerationCustody(f.root, f.name, { graceMs: 7 * day }, f.deps)).rejects.toThrow(refusal('GRACE_NOT_ELAPSED'));
  expect(await exists(f.quarantined)).toBe(true);
});

it('reads both historical v1 markers conservatively without rewriting original bytes or granting eligibility', async () => {
  for (const marker of ['privateMaterial', 'heldMaterial']) {
    const f = await fixture({ empty: true }); const current = await f.created();
    const inventory = { digest: current.inventory.digest, logicalBytes: current.inventory.logicalBytes, files: current.inventory.files, directories: current.inventory.directories };
    const old = { ...current, apiVersion: 'archimancy.localRuntimeGenerationCustody/v1alpha1', inventory: { ...inventory, [marker]: false } };
    const path = join(f.root, 'runtime-custody', `${f.name}.json`), bytes = JSON.stringify(old);
    await writeFile(path, bytes, { mode: 0o600 });
    const read = await readLocalRuntimeGenerationCustody(f.root, f.name);
    expect(read.apiVersion).toBe('archimancy.localRuntimeGenerationCustody/v1alpha2');
    expect(read.inventory.heldMaterial).toBe(true); expect(read.history).toEqual(old.history);
    expect(await readFile(path, 'utf8')).toBe(bytes);
  }
});

it('refuses oversized records before parsing and refuses oversized publication before a record directory is created', async () => {
  const f = await fixture(); await f.created();
  const path = join(f.root, 'runtime-custody', `${f.name}.json`);
  await writeFile(path, ' '.repeat(4 * 1024 * 1024 + 1), { mode: 0o600 });
  await expect(readLocalRuntimeGenerationCustody(f.root, f.name)).rejects.toThrow(refusal('RECORD_CAPACITY'));
  const g = await fixture({ empty: true });
  await expect(recordLocalRuntimeGenerationCustody(g.root, g.directory, await observeLocalRuntimeGenerationFiles(g.directory, bounds), 'x'.repeat(4 * 1024 * 1024))).rejects.toThrow(refusal('RECORD_CAPACITY'));
  expect(await exists(join(g.root, 'runtime-custody'))).toBe(false);
});


it('refuses nonprivate and multiply linked record inputs without trusting identical bytes', async () => {
  const f = await fixture(); await f.created();
  const path = join(f.root, 'runtime-custody', `${f.name}.json`);
  await chmod(path, 0o644);
  await expect(readLocalRuntimeGenerationCustody(f.root, f.name)).rejects.toThrow(refusal('RECORD_UNREADABLE'));
  await chmod(path, 0o600);
  const other = join(f.root, 'neutral-record-link'); await link(path, other);
  await expect(readLocalRuntimeGenerationCustody(f.root, f.name)).rejects.toThrow(refusal('RECORD_UNREADABLE'));
  await rm(other);
  // A linked record is refused even though its body/hash is otherwise unchanged.
  expect((await readLocalRuntimeGenerationCustody(f.root, f.name)).inventory.heldMaterial).toBe(true);
});


it.each(['retire', 'quarantine', 'restore', 'delete'])('rechecks the same owner after retirement and after observed-input waits for %s', async operation => {
  for (const duringProbe of [false, true]) {
    const f = await fixture({ empty: true });
    if (operation === 'retire') await f.created(); else await f.retired();
    if (operation === 'restore' || operation === 'delete') await quarantineLocalRuntimeGenerationCustody(f.root, f.name, f.deps);
    f.advance(8 * day);
    let authorized = duringProbe;
    const deps = { ...f.deps, authorizeRoleClosure: vi.fn(async (by: string) => by === 'neutral-owner' && authorized),
      probe: { inUse: async () => { authorized = false; return false; } } };
    const path = join(f.root, 'runtime-custody', `${f.name}.json`), before = await readFile(path, 'utf8');
    const action = operation === 'retire' ? retireLocalRuntimeGenerationCustody(f.root, f.name, { by: 'neutral-owner', roles }, deps)
      : operation === 'quarantine' ? quarantineLocalRuntimeGenerationCustody(f.root, f.name, deps)
      : operation === 'restore' ? restoreLocalRuntimeGenerationCustody(f.root, f.name, deps)
      : deleteQuarantinedLocalRuntimeGenerationCustody(f.root, f.name, { graceMs: 7 * day }, deps);
    await expect(action).rejects.toThrow(refusal('ROLE_CLOSURE_UNAUTHORIZED'));
    expect(await readFile(path, 'utf8')).toBe(before);
    expect(await exists(operation === 'retire' || operation === 'quarantine' ? f.directory : f.quarantined)).toBe(true);
    expect(await exists(operation === 'retire' || operation === 'quarantine' ? f.quarantined : f.directory)).toBe(false);
    expect(deps.authorizeRoleClosure).toHaveBeenCalled();
    if (operation === 'retire' || operation === 'quarantine') expect(await exists(join(f.root, 'runtime-quarantine'))).toBe(false);
  }
});

it('holds old nonempty quarantine evidence at restore and deletion without moving or unlinking it', async () => {
  const f = await fixture({ heldMaterial: true }); const record = await f.retired();
  await mkdir(join(f.root, 'runtime-quarantine'), { mode: 0o700 });
  await rename(f.directory, f.quarantined); // synthesize a historical state, not a public API success
  const path = join(f.root, 'runtime-custody', `${f.name}.json`);
  const historical = { ...record, state: 'quarantined', history: [...record.history, { state: 'quarantined', at: record.recordedAt }] };
  const bytes = JSON.stringify(historical); await writeFile(path, bytes, { mode: 0o600 }); f.advance(8 * day);
  await expect(restoreLocalRuntimeGenerationCustody(f.root, f.name, f.deps)).rejects.toThrow(refusal('MATERIAL_HELD'));
  await expect(deleteQuarantinedLocalRuntimeGenerationCustody(f.root, f.name, { graceMs: 7 * day }, f.deps)).rejects.toThrow(refusal('MATERIAL_HELD'));
  expect(await readFile(path, 'utf8')).toBe(bytes); expect(await exists(f.quarantined)).toBe(true);
});

it.each([
  { out: '', err: '', code: 1, normal: true, expected: 'no-match' },
  { out: '', err: 'permission denied', code: 1, normal: true, expected: 'undecided' },
  { out: '', err: '', code: 1, normal: false, expected: 'undecided' },
  { out: '', err: undefined, code: 1, normal: true, expected: 'undecided' },
  { out: '', err: '', code: 0, normal: true, expected: 'undecided' },
  { out: 'unexpected output', err: '', code: 1, normal: true, expected: 'undecided' },
  { out: 'p123\n', err: '', code: 0, normal: true, expected: 'in-use' },
  { out: 'p123\n', err: 'partial scan warning', code: 1, normal: true, expected: 'in-use' },
  { out: 'p123\n', err: 'killed', code: 'ETIMEDOUT', normal: false, expected: 'in-use' },
])('classifies only ordinary completed no-match as unused: $expected/$err/$code', row => {
  expect(classifyLocalRuntimeGenerationLsofObservation(row.out, row.err, row.code, row.normal)).toBe(row.expected);
});

it('rejects a real FIFO record promptly through the bounded nonblocking descriptor path', async () => {
  const f = await fixture(); await f.created();
  const path = join(f.root, 'runtime-custody', `${f.name}.json`); await rm(path);
  // Fixed OS helper creates only this neutral fixture FIFO. No product runtime,
  // scan, shell expansion, input writer or ambient directory is involved.
  await promisify(execFile)('/usr/bin/mkfifo', ['-m', '600', path], { timeout: 3000, maxBuffer: 1024 });
  // Even a reverted blocking read is settled: the delayed neutral writer releases
  // it, and needing that writer fails this control. A Vitest timeout alone would
  // not join a blocked filesystem worker.
  let neededWriter = false, writer: Promise<void> | undefined;
  const release = setTimeout(() => {
    neededWriter = true;
    writer = open(path, constants.O_WRONLY | constants.O_NONBLOCK).then(handle => handle.close());
    void writer.catch(() => {});
  }, 1000);
  try {
    await expect(readLocalRuntimeGenerationCustody(f.root, f.name)).rejects.toThrow(refusal('RECORD_UNREADABLE'));
    expect(neededWriter).toBe(false);
  } finally { clearTimeout(release); await writer; }
}, 5000);


it('keeps an interrupted quarantine record unresolved when its actual current location is in use', async () => {
  const f = await fixture({ empty: true }); await f.retired();
  await mkdir(join(f.root, 'runtime-quarantine'), { mode: 0o700 }); await rename(f.directory, f.quarantined);
  const path = join(f.root, 'runtime-custody', `${f.name}.json`), before = await readFile(path, 'utf8');
  const probe = vi.fn(async () => true);
  await expect(quarantineLocalRuntimeGenerationCustody(f.root, f.name, { ...f.deps, probe: { inUse: probe } })).rejects.toThrow(refusal('IN_USE'));
  expect(probe).toHaveBeenCalledWith(f.quarantined); expect(await readFile(path, 'utf8')).toBe(before);
  expect(await exists(f.quarantined)).toBe(true); expect(await exists(f.directory)).toBe(false);
});


it.each(['EACCES', 'ETIMEDOUT'])('keeps the original private lsof %s cause without a real command or process listing', async code => {
  const original = Object.assign(new Error('neutral-private-process-failure'), { code, stdout: '', stderr: 'neutral-private-stderr', killed: code === 'ETIMEDOUT', signal: null });
  const command = vi.fn(async (_name: 'lsof' | 'ps') => { throw original; });
  const probe = createLocalRuntimeGenerationLiveUseProbe(command);
  const cause = await probe.inUse('/neutral/no-command-launched').catch(error => error);
  expect(cause).toBeInstanceOf(Error); expect(cause.message).toBe(refusal('LIVE_USE_UNDECIDED'));
  expect(cause.cause).toBe(original); expect(cause.cause.stack).toBe(original.stack);
  expect(String(cause)).not.toContain('neutral-private'); expect(JSON.stringify(cause)).not.toContain('neutral-private');
  expect(command).toHaveBeenCalledTimes(1); expect(command.mock.calls[0]?.[0]).toBe('lsof');
});

it('keeps ordinary empty completed lsof no-match working through the same inert full probe body', async () => {
  const noMatch = Object.assign(new Error('neutral no match'), { code: 1, stdout: '', stderr: '', killed: false, signal: null });
  const command = vi.fn(async (name: 'lsof' | 'ps') => {
    if (name === 'lsof') throw noMatch;
    return { stdout: '123 harmless-neutral-command\n', stderr: '' };
  });
  expect(await createLocalRuntimeGenerationLiveUseProbe(command).inUse('/neutral/no-command-launched')).toBe(false);
  expect(command.mock.calls.map(call => call[0])).toEqual(['lsof', 'ps']);
});

it('reports a linked final record plus failed temp retirement as unresolved, preserving both names and private original evidence', async () => {
  const f = await fixture();
  const original = Object.assign(new Error('neutral-private-unlink-failure'), { code: 'EACCES' });
  publicationFault.failure = original;
  try {
    const failure: unknown = await f.created().catch(cause => cause);
    if (!(failure instanceof Error)) throw new Error('NEUTRAL_EXPECTED_PUBLICATION_FAILURE');
    expect(failure.message).toBe(refusal('RECORD_PUBLICATION_UNRESOLVED')); expect(failure.cause).toBe(original);
    const privateData = Object.getOwnPropertyDescriptor(failure, 'privatePublication');
    expect(privateData?.enumerable).toBe(false);
    expect(privateData?.value).toMatchObject({ generation: f.name, phase: 'temporary-name-retirement', finalLinkCreated: true, currentPathsProved: false });
    const temporary = publicationFault.temporary;
    if (!temporary) throw new Error('NEUTRAL_EXPECTED_TEMPORARY_NAME');
    const record = join(f.root, 'runtime-custody', `${f.name}.json`);
    const [finalIdentity, temporaryIdentity] = await Promise.all([lstat(record), lstat(temporary)]);
    expect(finalIdentity.ino).toBe(temporaryIdentity.ino); expect(finalIdentity.dev).toBe(temporaryIdentity.dev); expect(finalIdentity.nlink).toBe(2);
    expect(privateData?.value).toMatchObject({ recordPath: record, temporaryPath: temporary,
      writtenIdentity: { dev: finalIdentity.dev, ino: finalIdentity.ino, nlink: 1 } });
    expect(await readFile(temporary, 'utf8')).toBe(await readFile(record, 'utf8'));
    expect(String(failure)).not.toContain(f.root); expect(JSON.stringify(failure)).not.toContain(f.root);
    expect(inspect(failure)).not.toContain(f.root); expect(inspect(failure, { showHidden: true })).not.toContain(f.root);
    expect(format('%O', failure)).not.toContain('neutral-private');
    // Explicitly disabling the hook is NOT a public rendering contract.
    expect(inspect(failure, { customInspect: false })).toContain('neutral-private-unlink-failure');
    await expect(readLocalRuntimeGenerationCustody(f.root, f.name)).rejects.toThrow(refusal('RECORD_UNREADABLE'));
    await expect(f.created()).rejects.toThrow(refusal('RECORD_EXISTS'));
    expect(await exists(temporary)).toBe(true); expect(await exists(record)).toBe(true);
  } finally { publicationFault.failure = undefined; }
});


it('renders the same issued private-cause error safely through ordinary Node Console, retaining private access explicitly', async () => {
  const secret = 'neutral-private-inspection-sentinel';
  const original = Object.assign(new Error(secret), { code: 'EACCES', stdout: '', stderr: secret, killed: false, signal: null });
  const probe = createLocalRuntimeGenerationLiveUseProbe(async () => { throw original; });
  const failure = await probe.inUse('/neutral/no-process').catch(cause => cause);
  const chunks: string[] = [];
  const output = new Writable({ write(chunk, _encoding, complete) { chunks.push(String(chunk)); complete(); } });
  const sink = new Console({ stdout: output, stderr: output });
  // The workspace's merged Console type omits the logging methods; call the real one.
  Reflect.apply(Reflect.get(sink, 'error'), sink, [failure]);
  await new Promise<void>(resolve => output.end(resolve));
  expect(chunks.join('')).toContain(refusal('LIVE_USE_UNDECIDED')); expect(chunks.join('')).not.toContain(secret);
  expect(inspect(failure, { showHidden: true })).not.toContain(secret); expect(format('%O', failure)).not.toContain(secret);
  expect(failure.cause).toBe(original); // Explicit owner-private retrieval stays possible.
  expect(inspect(failure, { customInspect: false })).toContain(secret); // Disclosed, bounded contract limit.
});
