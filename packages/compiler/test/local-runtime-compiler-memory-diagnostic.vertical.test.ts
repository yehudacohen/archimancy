// Diagnostic-only owned neutral files. No process launch, memory sampler,
// provider/lease effect or application evaluation is claimed.
import { chmod, link, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import { afterEach, expect, it, vi } from 'vitest';
import {
  LOCAL_RUNTIME_COMPILER_MEMORY_DIAGNOSTIC_API_VERSION,
  type LocalRuntimeCompilerMemoryDiagnostic,
  readLocalRuntimeCompilerMemoryDiagnostic,
  writeLocalRuntimeCompilerMemoryDiagnostic,
} from '../src/pipeline/local-runtime-compiler-memory-diagnostic.js';

const io = vi.hoisted((): { paths: string[]; pause?: { path: string; entered(): void; released: Promise<void>; release(): void } } => ({ paths: [] }));
vi.mock('node:fs/promises', async importOriginal => {
  const actual = await importOriginal<typeof import('node:fs/promises')>();
  const open: typeof actual.open = async (path, flags, mode) => {
    io.paths.push(String(path));
    const pause = io.pause;
    if (pause && path === pause.path) { pause.entered(); await pause.released; }
    return actual.open(path, flags, mode);
  };
  return { ...actual, open };
});
const owned: string[] = [];
afterEach(async () => {
  io.pause?.release(); delete io.pause; io.paths.length = 0;
  for (const root of owned.splice(0)) await rm(root, { recursive: true, force: true });
});
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-compiler-memory-diagnostic-')));
  owned.push(root); await chmod(root, 0o700);
  const record: LocalRuntimeCompilerMemoryDiagnostic = {
    apiVersion: LOCAL_RUNTIME_COMPILER_MEMORY_DIAGNOSTIC_API_VERSION, code: 'LOCAL_RUNTIME_COMPILER_GROUP_MEMORY_EXCEEDED',
    nonce: 'a'.repeat(64), binding: 'sha256:' + 'b'.repeat(64), processId: process.pid,
    maximumBytes: 8 * 1024 * 1024, observedBytes: 9 * 1024 * 1024,
  };
  const expected = { nonce: record.nonce, binding: record.binding, processId: record.processId, maximumBytes: record.maximumBytes };
  const path = join(root, '.local-runtime-compiler-memory-' + record.nonce + '.json');
  return { root, record, expected, path };
}

it.each(['LOCAL_RUNTIME_COMPILER_GROUP_MEMORY_EXCEEDED', 'LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE'])
  ('writes and reads matching closed %s diagnostics with immutable data', async code => {
    const f = await fixture();
    if (code !== 'LOCAL_RUNTIME_COMPILER_GROUP_MEMORY_EXCEEDED' && code !== 'LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE') throw new Error('Unexpected test code');
    await expect(writeLocalRuntimeCompilerMemoryDiagnostic(f.root, { ...f.record, code, observedBytes: code === 'LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE' ? 0 : f.record.observedBytes })).resolves.toBe(true);
    const read = await readLocalRuntimeCompilerMemoryDiagnostic(f.root, f.expected);
    expect(read).toEqual({ ...f.record, code, observedBytes: code === 'LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE' ? 0 : f.record.observedBytes });
    expect(Object.isFrozen(read)).toBe(true);
    expect((await readFile(f.path)).byteLength).toBeLessThanOrEqual(2048);
    expect(await readdir(f.root)).toEqual([f.path.split('/').pop()]);
  });

it('does not overwrite an existing nonce diagnostic', async () => {
  const f = await fixture();
  expect(await writeLocalRuntimeCompilerMemoryDiagnostic(f.root, f.record)).toBe(true);
  const before = await readFile(f.path);
  expect(await writeLocalRuntimeCompilerMemoryDiagnostic(f.root, { ...f.record, observedBytes: 1 })).toBe(false);
  expect(await readFile(f.path)).toEqual(before);
});

it('returns undefined for absent or mismatched run identity and budget', async () => {
  const f = await fixture();
  expect(await readLocalRuntimeCompilerMemoryDiagnostic(f.root, f.expected)).toBeUndefined();
  expect(await writeLocalRuntimeCompilerMemoryDiagnostic(f.root, f.record)).toBe(true);
  for (const expected of [
    { ...f.expected, nonce: 'c'.repeat(64) }, { ...f.expected, binding: 'sha256:' + 'c'.repeat(64) },
    { ...f.expected, processId: process.pid + 1 }, { ...f.expected, maximumBytes: f.expected.maximumBytes + 1 },
  ]) expect(await readLocalRuntimeCompilerMemoryDiagnostic(f.root, expected)).toBeUndefined();
});

it('refuses arbitrary codes and unsafe numeric data before file IO', async () => {
  const f = await fixture(); io.paths.length = 0;
  const invalid = [
    { ...f.record, processId: 1 }, { ...f.record, processId: 1.5 }, { ...f.record, maximumBytes: 0 },
    { ...f.record, maximumBytes: Infinity }, { ...f.record, maximumBytes: Number.MAX_SAFE_INTEGER + 1 },
    { ...f.record, observedBytes: -1 }, { ...f.record, observedBytes: NaN }, { ...f.record, observedBytes: 1.5 },
    { ...f.record, nonce: '../foreign' }, { ...f.record, binding: 'foreign' },
  ];
  const unknown = { ...f.record }; Reflect.set(unknown, 'code', 'RAW_SOURCE_ERROR'); invalid.push(unknown);
  for (const value of invalid) expect(await writeLocalRuntimeCompilerMemoryDiagnostic(f.root, value)).toBe(false);
  expect(io.paths).toEqual([]); expect(await readdir(f.root)).toEqual([]);
});

it('rejects getters, Proxy traps and extra fields without observing their contents', async () => {
  const f = await fixture(); let calls = 0; io.paths.length = 0;
  const accessor = { ...f.record };
  Object.defineProperty(accessor, 'nonce', { enumerable: true, get() { calls++; throw new Error('MUST_NOT_READ_GETTER'); } });
  expect(await writeLocalRuntimeCompilerMemoryDiagnostic(f.root, accessor)).toBe(false);
  const proxy = new Proxy(f.record, { ownKeys() { calls++; throw new Error('MUST_NOT_INVOKE_TRAP'); } });
  expect(await writeLocalRuntimeCompilerMemoryDiagnostic(f.root, proxy)).toBe(false);
  const extra = { ...f.record, authority: true };
  expect(await writeLocalRuntimeCompilerMemoryDiagnostic(f.root, extra)).toBe(false);
  expect(calls).toBe(0); expect(io.paths).toEqual([]);
});

it('rejects public modes, malformed/oversized bytes and unknown stored codes', async () => {
  const f = await fixture();
  expect(await writeLocalRuntimeCompilerMemoryDiagnostic(f.root, f.record)).toBe(true);
  await chmod(f.path, 0o644);
  expect(await readLocalRuntimeCompilerMemoryDiagnostic(f.root, f.expected)).toBeUndefined();
  await chmod(f.path, 0o600); await writeFile(f.path, 'not-json');
  expect(await readLocalRuntimeCompilerMemoryDiagnostic(f.root, f.expected)).toBeUndefined();
  await writeFile(f.path, 'x'.repeat(2049));
  expect(await readLocalRuntimeCompilerMemoryDiagnostic(f.root, f.expected)).toBeUndefined();
  await writeFile(f.path, JSON.stringify({ ...f.record, code: 'RAW_CHILD_ERROR' }));
  expect(await readLocalRuntimeCompilerMemoryDiagnostic(f.root, f.expected)).toBeUndefined();
});

it('refuses symlink and hardlink diagnostics without overwriting or deleting the foreign file', async () => {
  const f = await fixture(), other = await fixture(), foreign = join(other.root, 'foreign');
  const bytes = JSON.stringify(f.record); await writeFile(foreign, bytes, { mode: 0o600 });
  await symlink(foreign, f.path);
  expect(await writeLocalRuntimeCompilerMemoryDiagnostic(f.root, f.record)).toBe(false);
  expect(await readLocalRuntimeCompilerMemoryDiagnostic(f.root, f.expected)).toBeUndefined();
  expect(await readFile(foreign, 'utf8')).toBe(bytes);
  await rm(f.path); await link(foreign, f.path);
  expect(await readLocalRuntimeCompilerMemoryDiagnostic(f.root, f.expected)).toBeUndefined();
  expect(await writeLocalRuntimeCompilerMemoryDiagnostic(f.root, f.record)).toBe(false);
  expect(await readFile(foreign, 'utf8')).toBe(bytes);
});

it('requires the original private root rather than a symlink or public directory', async () => {
  const f = await fixture(), other = await fixture(), alias = join(other.root, 'alias');
  await symlink(f.root, alias);
  expect(await writeLocalRuntimeCompilerMemoryDiagnostic(alias, f.record)).toBe(false);
  expect(await readLocalRuntimeCompilerMemoryDiagnostic(alias, f.expected)).toBeUndefined();
  await chmod(f.root, 0o755);
  expect(await writeLocalRuntimeCompilerMemoryDiagnostic(f.root, f.record)).toBe(false);
  expect(await readLocalRuntimeCompilerMemoryDiagnostic(f.root, f.expected)).toBeUndefined();
  expect(await readdir(f.root)).toEqual([]);
});

it.each(['write', 'read'])('bounds delayed %s IO and prevents late diagnostic creation', async operation => {
  const f = await fixture();
  let release = () => {}, entered = () => {};
  const released = new Promise<void>(resolve => { release = resolve; });
  const entry = new Promise<void>(resolve => { entered = resolve; });
  io.pause = { path: f.root, released, release, entered };
  const start = performance.now();
  const pending = operation === 'write'
    ? writeLocalRuntimeCompilerMemoryDiagnostic(f.root, f.record)
    : readLocalRuntimeCompilerMemoryDiagnostic(f.root, f.expected);
  await entry;
  expect(await pending).toBe(operation === 'write' ? false : undefined);
  expect(performance.now() - start).toBeLessThan(750);
  delete io.pause; release();
  await new Promise(resolve => setTimeout(resolve, 20));
  expect(await readdir(f.root)).toEqual([]);
});

for (const check of ['probe-timeout', 'probe-age-bound'] as const) it(`retains ${check} counters while legacy diagnostics remain readable`, async () => {
  const f = await fixture(); const observationFailure = { check, firstCheck: 'probe-empty' as const,
    consecutiveUnavailableSamples: 3, unavailableForMs: 500, completedSamples: 12, activeBuildCount: 1 };
  const value = { ...f.record, code: 'LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE' as const, observedBytes: 0, observationFailure };
  expect(await writeLocalRuntimeCompilerMemoryDiagnostic(f.root, value)).toBe(true);
  expect(await readLocalRuntimeCompilerMemoryDiagnostic(f.root, f.expected)).toEqual(value);
  expect(JSON.stringify(await readLocalRuntimeCompilerMemoryDiagnostic(f.root, f.expected))).not.toContain(f.root);
});
it('rejects unclassified or secret-bearing unavailable details before IO', async () => {
  const f = await fixture(); io.paths.length = 0;
  const base = { ...f.record, code: 'LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE' as const, observedBytes: 0 };
  const fields = { check: 'probe-timeout', firstCheck: 'probe-timeout', consecutiveUnavailableSamples: 3, unavailableForMs: 500, completedSamples: 12, activeBuildCount: 1 };
  for (const observationFailure of [{ ...fields, check: 'PRIVATE_RAW_CHECK' }, { ...fields, message: 'PRIVATE_RAW_ERROR' }, { ...fields, unavailableForMs: -1 }, { ...fields, completedSamples: Infinity }]) {
    // typecast: deliberate malformed closed diagnostic variants test refusal before IO.
    expect(await writeLocalRuntimeCompilerMemoryDiagnostic(f.root, { ...base, observationFailure } as LocalRuntimeCompilerMemoryDiagnostic)).toBe(false);
  }
  expect(io.paths).toEqual([]);
});
