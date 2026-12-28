import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { CompilationObservation } from '@archimancy/compiler';
import { afterEach, expect, it, vi } from 'vitest';
import { compilationPhaseNames, createCompilationObservation, createCompilationObservation as createSourceCompilationObservation, observeCompilationPhase, recordCompilerProcessObservation, recordCompilerRuntimeFootprintObservation, recordLocalRuntimeRootReferenceObservation } from '../../compiler/src/pipeline/compilation-observation.js';
import { localDevFootprintMisses, localDevFootprintObservationChecks, localDevFootprintTargetClasses } from '../../compiler/src/pipeline/local-dev-runtime-footprint-diagnostics.js';
import { createLocalRuntimeGenerationRetention } from '../../compiler/src/pipeline/local-runtime-generation-retention.js';
import { createLocalNativeAdmissionObservationWriter as createLocalNativeAdmissionObservationSink } from '../src/local-native-admission-observation-writer.js';

const io = vi.hoisted(() => ({
  beforeOpen: undefined as ((path: string) => Promise<void>) | undefined, // typecast: test-owned latch, never supplied to production.
  beforeSync: undefined as (() => Promise<void>) | undefined, // typecast: test-owned latch, never supplied to production.
  flags: [] as number[], // typecast: real numeric open flags captured by the test facade.
  syncs: 0,
}));
vi.mock('node:fs/promises', async importOriginal => {
  const original = await importOriginal<typeof import('node:fs/promises')>();
  return { ...original, open: async (...args: Parameters<typeof original.open>) => {
    const path = String(args[0]);
    await io.beforeOpen?.(path);
    const handle = await original.open(...args);
    if (path.endsWith('/.latest.tmp')) {
      if (typeof args[1] === 'number') io.flags.push(args[1]);
      const sync = handle.sync.bind(handle);
      handle.sync = async () => { await io.beforeSync?.(); await sync(); io.syncs++; };
    }
    return handle;
  } };
});
const roots: string[] = [];
afterEach(async () => { io.beforeOpen = undefined; io.beforeSync = undefined; io.flags.length = 0; io.syncs = 0;
  vi.useRealTimers(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const latch = () => { let release: () => void = () => {}; const promise = new Promise<void>(resolve => { release = resolve; }); return { promise, release }; };
async function root() { const path = await mkdtemp(join(tmpdir(), 'neutral-admission-observation-')); await chmod(path, 0o700); roots.push(path); return path; }
async function directory(path: string, purpose: 'admission' | 'update' = 'admission') {
  const base = join(path, 'owner-diagnostics', purpose + '-observations');
  const names = (await readdir(base)).filter(name => name !== '.retention-slots'); expect(names).toHaveLength(1);
  expect(names[0]).toMatch(/^[0-9a-f-]{36}$/); return join(base, names[0] ?? '');
}
const snapshot = (state: CompilationObservation['state'] = 'active', elapsedMs = 0): CompilationObservation => ({
  apiVersion: 'archimancy.compilationObservation/v1alpha1', state, elapsedMs, process: { mainThread: true, threadId: 0 }, phases: [],
});

it('durably captures a latched active phase before admission settles, then reserves the terminal latest snapshot', async () => {
  const path = await root(), sink = await createLocalNativeAdmissionObservationSink(path), observation = createCompilationObservation();
  const entered = latch(), finish = latch(), result = Object.freeze({ value: 'RESULT_VALUE_NOT_DIAGNOSTICS' });
  const admission = observation.run(() => observeCompilationPhase('issuer', async () => {
    sink.capture(observation.snapshot()); entered.release(); await finish.promise; return result;
  }));
  try {
    await entered.promise;
    await vi.waitFor(() => expect(sink.status().latestSequence).toBe(1));
    const dir = await directory(path), active = JSON.parse(await readFile(join(dir, 'latest.json'), 'utf8'));
    expect(active.observation.state).toBe('active');
    expect(active.observation.phases).toContainEqual(expect.objectContaining({ phase: 'issuer', calls: 1, active: 1 }));
    expect(io.syncs).toBeGreaterThan(0);
    finish.release(); expect(await admission).toBe(result);
    sink.capture(observation.snapshot()); const closed = await sink.close();
    expect(closed).toMatchObject({ state: 'closed', reason: 'none', latestSequence: 2, flushed: true });
    const terminalText = await readFile(join(dir, 'latest.json'), 'utf8'), terminal = JSON.parse(terminalText);
    expect(terminal.observation.state).toBe('complete'); expect(terminalText).not.toContain(result.value);
    for (const part of [path, join(path, 'owner-diagnostics'), join(path, 'owner-diagnostics', 'admission-observations'), join(path, 'owner-diagnostics', 'admission-observations', '.retention-slots'), dir])
      expect((await lstat(part)).mode & 0o777).toBe(0o700);
    expect((await readdir(dir)).sort()).toEqual(['history.jsonl', 'latest.json']);
    for (const file of ['history.jsonl', 'latest.json']) { const stat = await lstat(join(dir, file)); expect(stat.mode & 0o777).toBe(0o600); expect(stat.nlink).toBe(1); }
    expect(io.flags.every(flags => (flags & constants.O_EXCL) !== 0 && (flags & constants.O_NOFOLLOW) !== 0)).toBe(true);
    const before = sink.status(); sink.capture(snapshot()); expect(sink.status()).toEqual(before); expect(await sink.close()).toEqual(closed);
  } finally { finish.release(); await admission; await sink.close(); }
});

it('permanently caps sequential retained admissions at eight without deleting or reusing prior slots', async () => {
  const path = await root(), base = join(path, 'owner-diagnostics', 'admission-observations');
  // Multiple sequential real fsyncs verify slot-cap semantics, not the default 250ms per-step timeout.
  for (let index = 0; index < 8; index++) {
    const sink = await createLocalNativeAdmissionObservationSink(path, 'admission', 5_000); expect(sink.status().state).toBe('active');
    sink.capture(snapshot('complete', index)); expect(await sink.close()).toMatchObject({ state: 'closed', flushed: true });
  }
  const names = (await readdir(base)).filter(name => name !== '.retention-slots').sort(); expect(names).toHaveLength(8);
  const before = await Promise.all(names.map(name => readFile(join(base, name, 'latest.json'), 'utf8')));
  const refused = await createLocalNativeAdmissionObservationSink(path, 'admission', 5_000);
  expect(await refused.close()).toMatchObject({ state: 'unavailable', reason: 'retention-cap', snapshotsAccepted: 0 });
  refused.capture(snapshot()); expect(refused.status().snapshotsAccepted).toBe(0);
  expect((await readdir(base)).filter(name => name !== '.retention-slots').sort()).toEqual(names);
  expect(await Promise.all(names.map(name => readFile(join(base, name, 'latest.json'), 'utf8')))).toEqual(before);
  const quota = join(base, '.retention-slots');
  expect((await readdir(quota)).sort()).toEqual(Array.from({ length: 8 }, (_, index) => `${index}.reservation`));
  for (let index = 0; index < 8; index++) {
    const slot = join(quota, `${index}.reservation`), stat = await lstat(slot);
    expect(stat.mode & 0o777).toBe(0o600); expect(stat.nlink).toBe(1);
    expect(names).toContain((await readFile(slot, 'utf8')).trim());
  }
});

it('exclusive permanent reservations prevent twelve concurrent creators from allocating more than eight directories', async () => {
  // Twelve concurrent creators contend on real fsyncs; verify slot exclusivity, not the default 250ms per-step timeout.
  const path = await root(), sinks = await Promise.all(Array.from({ length: 12 }, () => createLocalNativeAdmissionObservationSink(path, 'admission', 5_000)));
  try {
    expect(sinks.filter(sink => sink.status().state === 'active')).toHaveLength(8);
    expect(sinks.filter(sink => sink.status().reason === 'retention-cap')).toHaveLength(4);
    const base = join(path, 'owner-diagnostics', 'admission-observations'), names = (await readdir(base)).filter(name => name !== '.retention-slots');
    expect(names).toHaveLength(8);
    const slots = await readdir(join(base, '.retention-slots')); expect(slots).toHaveLength(8);
    const reserved = await Promise.all(slots.map(name => readFile(join(base, '.retention-slots', name), 'utf8')));
    expect(new Set(reserved).size).toBe(8); expect(reserved.map(value => value.trim()).sort()).toEqual(names.sort());
  } finally { await Promise.all(sinks.map(sink => sink.close())); }
});

it('counts eight legacy UUID directories without adding reservations or changing their bytes', async () => {
  const path = await root(), base = join(path, 'owner-diagnostics', 'admission-observations');
  await mkdir(base, { recursive: true, mode: 0o700 }); await chmod(join(path, 'owner-diagnostics'), 0o700);
  const names = Array.from({ length: 8 }, () => randomUUID());
  for (const [index, name] of names.entries()) { await mkdir(join(base, name), { mode: 0o700 }); await writeFile(join(base, name, 'latest.json'), `NEUTRAL_LEGACY_${index}`, { mode: 0o600 }); }
  const before = await Promise.all(names.map(name => readFile(join(base, name, 'latest.json'), 'utf8')));
  const refused = await createLocalNativeAdmissionObservationSink(path);
  expect(await refused.close()).toMatchObject({ state: 'unavailable', reason: 'retention-cap' });
  expect((await readdir(base)).sort()).toEqual([...names].sort());
  expect(await Promise.all(names.map(name => readFile(join(base, name, 'latest.json'), 'utf8')))).toEqual(before);
});

it('keeps an incomplete reservation permanently consumed even without an admission directory', async () => {
  const path = await root(), base = join(path, 'owner-diagnostics', 'admission-observations'), quota = join(base, '.retention-slots');
  await mkdir(quota, { recursive: true, mode: 0o700 });
  for (const directory of [join(path, 'owner-diagnostics'), base]) await chmod(directory, 0o700);
  const hole = join(quota, '0.reservation'); await writeFile(hole, '', { mode: 0o600, flag: 'wx' }); const identity = await lstat(hole);
  // Seven sequential real fsyncs verify incomplete-reservation accounting, not the default 250ms per-step timeout.
  for (let index = 0; index < 7; index++) { const sink = await createLocalNativeAdmissionObservationSink(path, 'admission', 5_000); expect(sink.status().state).toBe('active'); await sink.close(); }
  const refused = await createLocalNativeAdmissionObservationSink(path, 'admission', 5_000); expect(await refused.close()).toMatchObject({ reason: 'retention-cap' });
  expect((await readdir(base)).filter(name => name !== '.retention-slots')).toHaveLength(7);
  expect(await readFile(hole, 'utf8')).toBe(''); expect((await lstat(hole)).ino).toBe(identity.ino);
  expect(await readdir(quota)).toHaveLength(8);
});

it('treats foreign reservations and unknown quota content as consumed capacity without deleting them', async () => {
  const path = await root(), base = join(path, 'owner-diagnostics', 'admission-observations'), quota = join(base, '.retention-slots');
  await mkdir(quota, { recursive: true, mode: 0o700 });
  for (const directory of [join(path, 'owner-diagnostics'), base]) await chmod(directory, 0o700);
  for (let index = 0; index < 8; index++) await writeFile(join(quota, `${index}.reservation`), `NEUTRAL_FOREIGN_${index}`, { mode: 0o600, flag: 'wx' });
  const refused = await createLocalNativeAdmissionObservationSink(path); expect(await refused.close()).toMatchObject({ reason: 'retention-cap' });
  expect(await readdir(base)).toEqual(['.retention-slots']);
  for (let index = 0; index < 8; index++) expect(await readFile(join(quota, `${index}.reservation`), 'utf8')).toBe(`NEUTRAL_FOREIGN_${index}`);
  const another = await root(), anotherBase = join(another, 'owner-diagnostics', 'admission-observations'), anotherQuota = join(anotherBase, '.retention-slots');
  await mkdir(anotherQuota, { recursive: true, mode: 0o700 });
  for (const directory of [join(another, 'owner-diagnostics'), anotherBase]) await chmod(directory, 0o700);
  await writeFile(join(anotherQuota, 'foreign-entry'), 'NEUTRAL_FOREIGN_UNCLASSIFIED', { mode: 0o600 });
  const unknown = await createLocalNativeAdmissionObservationSink(another); expect(await unknown.close()).toMatchObject({ reason: 'retention-cap' });
  expect(await readdir(anotherBase)).toEqual(['.retention-slots']); expect(await readFile(join(anotherQuota, 'foreign-entry'), 'utf8')).toBe('NEUTRAL_FOREIGN_UNCLASSIFIED');
});

it('continues coalesced latest snapshots through history queue pressure and persists terminal state', async () => {
  const path = await root(), sink = await createLocalNativeAdmissionObservationSink(path), held = latch(), entered = latch();
  io.beforeSync = async () => { entered.release(); await held.promise; };
  sink.capture(snapshot()); await entered.promise;
  for (let index = 1; index < 1000; index++) sink.capture(snapshot('active', index));
  expect(sink.status()).toMatchObject({ snapshotsAccepted: 1000, historyRecords: 0 });
  expect(sink.status().historyDropped).toBeGreaterThan(900);
  sink.capture(snapshot('complete', 1000)); const close = sink.close(); held.release();
  expect(await close).toMatchObject({ state: 'closed', latestSequence: 1001, flushed: true });
  const dir = await directory(path), latest = JSON.parse(await readFile(join(dir, 'latest.json'), 'utf8'));
  expect(latest).toMatchObject({ sequence: 1001, observation: { state: 'complete', elapsedMs: 1000 } });
  expect((await lstat(join(dir, 'history.jsonl'))).size).toBeLessThanOrEqual(512 * 1024);
  expect((await lstat(join(dir, 'latest.json'))).size).toBeLessThanOrEqual(16 * 1024);
  expect(sink.status().historyRecords).toBeLessThanOrEqual(256);
});

it('keeps publishing latest after the durable history count cap', async () => {
  // This test executes ~796 real fsyncs to verify cap behavior, not the default 250ms
  // per-step diagnostic timeout (covered deterministically with fake timers below).
  const path = await root(), sink = await createLocalNativeAdmissionObservationSink(path, 'admission', 5_000);
  const waitForCounts = async (index: number) => {
    const deadline = Date.now() + 10_000;
    const expectedHistory = Math.min(index, 256);
    while (true) {
      const status = sink.status();
      expect(status.state, `observation sink stopped at index ${index} (reason=${status.reason}, latestSequence=${status.latestSequence}, historyRecords=${status.historyRecords})`).toBe('active');
      if (status.latestSequence === index && status.historyRecords === expectedHistory) return;
      if (Date.now() >= deadline) {
        expect(status.latestSequence).toBe(index);
        expect(status.historyRecords).toBe(expectedHistory);
        return;
      }
      await new Promise<void>(resolve => setTimeout(resolve, 1));
    }
  };
  try {
    for (let index = 1; index <= 270; index++) {
      sink.capture(snapshot('active', index));
      await waitForCounts(index);
    }
    expect(sink.status()).toMatchObject({ historyRecords: 256, historyCapped: true, historyDropped: 14, latestSequence: 270 });
    sink.capture(snapshot('failed', 271)); expect(await sink.close()).toMatchObject({ latestSequence: 271, flushed: true });
    const dir = await directory(path), rows = (await readFile(join(dir, 'history.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    expect(rows).toHaveLength(256); expect(rows.map(row => row.sequence)).toEqual(Array.from({ length: 256 }, (_, index) => index + 1));
    expect(JSON.parse(await readFile(join(dir, 'latest.json'), 'utf8'))).toMatchObject({ sequence: 271, observation: { state: 'failed' } });
  } finally { await sink.close(); }
});

it('rejects arbitrary fields, getters, malformed numeric values and unknown phase labels without evaluating or persisting them', async () => {
  const path = await root(), sink = await createLocalNativeAdmissionObservationSink(path);
  const getter = vi.fn(() => { throw new Error('GETTER_SECRET_PATH_ENV'); });
  const invalid = [
    { ...snapshot(), message: 'SECRET_MESSAGE' },
    { ...snapshot(), elapsedMs: Number.NaN },
    { ...snapshot(), process: { mainThread: true, threadId: -1 } },
    { ...snapshot(), phases: [{ phase: 'ARBITRARY_APP_PATH', calls: 1, active: 0, failures: 0, inclusiveMs: 0, firstStartedMs: 0 }] },
    { ...snapshot(), memory: { rssBytes: 1, heapUsedBytes: 1, heapTotalBytes: 1, externalBytes: 1, arrayBufferBytes: 1, maximumRssKiB: 1, environment: 'SECRET_ENV' } },
    Object.defineProperty({ ...snapshot() }, 'memory', { enumerable: true, get: getter }),
  ];
  // typecast: Hostile snapshots intentionally cross the closed runtime schema boundary.
  for (const value of invalid) sink.capture(value as CompilationObservation);
  expect(getter).not.toHaveBeenCalled(); expect(sink.status()).toMatchObject({ snapshotsRejected: invalid.length, snapshotsAccepted: 0 });
  sink.capture(snapshot('complete')); await sink.close();
  const dir = await directory(path), text = await readFile(join(dir, 'latest.json'), 'utf8');
  expect(text).not.toMatch(/SECRET|ARBITRARY|environment|message|path/);
  expect(JSON.parse(text).sequence).toBe(1);
});

it('never consults inherited JSON hooks while encoding the fixed diagnostic schema', async () => {
  const path = await root(), sink = await createLocalNativeAdmissionObservationSink(path);
  const hook = vi.fn(() => 'INHERITED_SECRET_DIAGNOSTIC');
  const prior = Object.getOwnPropertyDescriptor(Object.prototype, 'toJSON');
  try {
    Object.defineProperty(Object.prototype, 'toJSON', { configurable: true, get: hook });
    sink.capture(snapshot('complete'));
  } finally {
    if (prior) Object.defineProperty(Object.prototype, 'toJSON', prior); else Reflect.deleteProperty(Object.prototype, 'toJSON');
  }
  expect(hook).not.toHaveBeenCalled(); expect(await sink.close()).toMatchObject({ latestSequence: 1, flushed: true });
  const text = await readFile(join(await directory(path), 'latest.json'), 'utf8');
  expect(text).not.toContain('INHERITED_SECRET'); expect(JSON.parse(text).observation.state).toBe('complete');
});

it('refuses a non-private root or symlinked diagnostic directory without touching the target', async () => {
  const path = await root(); await chmod(path, 0o755);
  const badRoot = await createLocalNativeAdmissionObservationSink(path);
  expect(badRoot.status()).toMatchObject({ state: 'unavailable', reason: 'io-failure' }); expect(await readdir(path)).toEqual([]);
  await chmod(path, 0o700); const target = await root(); await symlink(target, join(path, 'owner-diagnostics'));
  const badLink = await createLocalNativeAdmissionObservationSink(path);
  expect(await badLink.close()).toMatchObject({ state: 'unavailable', reason: 'io-failure' }); expect(await readdir(target)).toEqual([]);
});

it('refuses an existing foreign temporary file without removing it', async () => {
  const path = await root(), sink = await createLocalNativeAdmissionObservationSink(path), dir = await directory(path);
  const temporary = join(dir, '.latest.tmp'); await writeFile(temporary, 'FOREIGN_NEUTRAL_DIAGNOSTIC', { mode: 0o600, flag: 'wx' });
  const before = await lstat(temporary); sink.capture(snapshot());
  expect(await sink.close()).toMatchObject({ state: 'unavailable', reason: 'io-failure' });
  expect(await readFile(temporary, 'utf8')).toBe('FOREIGN_NEUTRAL_DIAGNOSTIC'); expect((await lstat(temporary)).ino).toBe(before.ino);
  expect(await readdir(dir)).not.toContain('latest.json');
});

it('captures no admission error value and never replaces a primary rejection when filesystem sync fails', async () => {
  const path = await root(), sink = await createLocalNativeAdmissionObservationSink(path), observation = createCompilationObservation();
  const primary = Object.freeze({ message: 'PRIMARY_SECRET_PATH_ENV', value: false });
  const run = observation.run(async () => { throw primary; }); await expect(run).rejects.toBe(primary);
  io.beforeSync = async () => { throw new Error('FILESYSTEM_SECRET_PATH_ENV'); };
  sink.capture(observation.snapshot()); expect(await sink.close()).toMatchObject({ state: 'unavailable', reason: 'io-failure' });
  const dir = await directory(path), history = await readFile(join(dir, 'history.jsonl'), 'utf8');
  expect(history).not.toContain('SECRET'); expect(await readdir(dir)).not.toContain('.latest.tmp');
  await expect(run).rejects.toBe(primary);
});

it('bounds hanging setup and handles late filesystem rejection without exposing it', async () => {
  const path = await root(), held = latch(), entered = latch();
  io.beforeOpen = async name => { if (name.endsWith('/history.jsonl')) { entered.release(); await held.promise; throw false; } };
  vi.useFakeTimers(); const creating = createLocalNativeAdmissionObservationSink(path);
  await entered.promise; await vi.advanceTimersByTimeAsync(251);
  const sink = await creating; expect(await sink.close()).toMatchObject({ state: 'unavailable', reason: 'io-timeout' });
  held.release(); await Promise.resolve(); await Promise.resolve();
  expect(sink.status().reason).toBe('io-timeout');
});

it('completes setup when cumulative step latency exceeds 250ms but each individual syscall stays within the budget', async () => {
  const path = await root();
  let delayedOpens = 0;
  const waiters: Array<() => void> = [];
  let onEntered: (() => void) | undefined;
  io.beforeOpen = async () => {
    delayedOpens++;
    await new Promise<void>(resolve => {
      waiters.push(resolve);
      onEntered?.();
    });
  };
  vi.useFakeTimers();
  try {
    let settled = false;
    const creating = createLocalNativeAdmissionObservationSink(path).finally(() => { settled = true; onEntered?.(); });
    while (!settled) {
      if (waiters.length === 0) {
        await new Promise<void>(resolve => { onEntered = resolve; });
        onEntered = undefined;
      }
      if (waiters.length === 0) break;
      await vi.advanceTimersByTimeAsync(90);
      waiters.shift()?.();
    }
    const sink = await creating;
    io.beforeOpen = undefined;
    vi.useRealTimers();
    expect(delayedOpens).toBe(4);
    expect(sink.status()).toMatchObject({ state: 'active', reason: 'none' });
    sink.capture(snapshot('active', 1));
    // typecast: intentionally pass NaN elapsedMs to verify invalid snapshots are rejected after slow setup.
    sink.capture({ ...snapshot('active', 2), elapsedMs: Number.NaN } as CompilationObservation);
    expect(await sink.close()).toMatchObject({ state: 'closed', snapshotsAccepted: 1, snapshotsRejected: 1, latestSequence: 1, flushed: true });
  } finally {
    io.beforeOpen = undefined;
    vi.useRealTimers();
    while (waiters.length > 0) waiters.shift()?.();
  }
});

it('bounds hanging publish and close while preserving a successful admission result', async () => {
  const path = await root(), sink = await createLocalNativeAdmissionObservationSink(path), held = latch(), entered = latch();
  io.beforeSync = async () => { entered.release(); await held.promise; };
  vi.useFakeTimers(); sink.capture(snapshot()); await entered.promise;
  const result = Object.freeze({ result: 'ADMISSION_RESULT' }); expect(await Promise.resolve(result)).toBe(result);
  const closing = sink.close(); await vi.advanceTimersByTimeAsync(251);
  expect(await closing).toMatchObject({ state: 'unavailable', reason: 'io-timeout', flushed: false });
  held.release(); vi.useRealTimers();
  await vi.waitFor(async () => expect(await readdir(await directory(path))).not.toContain('.latest.tmp'));
});

it('completes publish and close when cumulative step latency exceeds 250ms but each individual syscall stays within the budget', async () => {
  const path = await root(), sink = await createLocalNativeAdmissionObservationSink(path);
  const openEntered = latch(), openHeld = latch(), syncEntered = latch(), syncHeld = latch();
  io.beforeOpen = async name => { if (name.endsWith('/.latest.tmp')) { openEntered.release(); await openHeld.promise; } };
  io.beforeSync = async () => { syncEntered.release(); await syncHeld.promise; };
  vi.useFakeTimers();
  try {
    sink.capture(snapshot('active', 7));
    const closing = sink.close();
    await openEntered.promise;
    await vi.advanceTimersByTimeAsync(150);
    openHeld.release();
    await syncEntered.promise;
    await vi.advanceTimersByTimeAsync(150);
    syncHeld.release();
    expect(await closing).toMatchObject({ state: 'closed', reason: 'none', latestSequence: 1, flushed: true });
    expect(JSON.parse(await readFile(join(await directory(path), 'latest.json'), 'utf8')).observation.elapsedMs).toBe(7);
  } finally {
    io.beforeOpen = undefined;
    io.beforeSync = undefined;
    openHeld.release();
    syncHeld.release();
    vi.useRealTimers();
  }
});

it('persists all bounded bundle rows and distinct child memory in the private latest snapshot', async () => {
  const path = await root(), sink = await createLocalNativeAdmissionObservationSink(path);
  const child = { ...snapshot(), memory: { rssBytes: 900, heapUsedBytes: 800, heapTotalBytes: 850, externalBytes: 5, arrayBufferBytes: 2, maximumRssKiB: 901 } };
  const bundling = Array.from({ length: 256 }, (_, index) => ({ index, entryCount: 1, durationMs: index, outputPathDigest: 'sha256:' + 'a'.repeat(64) }));
  sink.capture({ ...snapshot(), compilerProcess: { observation: child, bundling } });
  expect(await sink.close()).toMatchObject({ state: 'closed', snapshotsRejected: 0, latestSequence: 1, flushed: true });
  const text = await readFile(join(await directory(path), 'latest.json'), 'utf8'), value = JSON.parse(text);
  expect(value.observation.compilerProcess.bundling).toHaveLength(256);
  expect(value.observation.compilerProcess.observation.memory.rssBytes).toBe(900);
  expect(value.observation.memory).toBeUndefined();
  expect(Buffer.byteLength(text)).toBeLessThanOrEqual(128 * 1024);
});

it('refuses extra child diagnostic fields and recursive observations without changing prior snapshots', async () => {
  const path = await root(), sink = await createLocalNativeAdmissionObservationSink(path);
  const variants = [{ bundling: [], privatePath: '/PRIVATE_NOT_DIAGNOSTICS' },
    { bundling: [{ index: 0, entryCount: 1, durationMs: 1, outputPathDigest: 'sha256:' + 'a'.repeat(64), value: 'PRIVATE_NOT_DIAGNOSTICS' }] },
    { bundling: [], observation: { ...snapshot(), compilerProcess: { bundling: [] } } },
    { bundling: Array.from({ length: 257 }, (_, index) => ({ index, entryCount: 1, durationMs: 1, outputPathDigest: 'sha256:' + 'a'.repeat(64) })) }];
  for (const compilerProcess of variants) Reflect.apply(sink.capture, sink, [{ ...snapshot(), compilerProcess }]);
  sink.capture(snapshot('complete'));
  expect(await sink.close()).toMatchObject({ state: 'closed', snapshotsRejected: 4, snapshotsAccepted: 1, flushed: true });
  expect(await readFile(join(await directory(path), 'latest.json'), 'utf8')).not.toContain('PRIVATE_NOT_DIAGNOSTICS');
});


it('persists closed explicit-update phases and numeric preflight bytes', async () => {
  const path = await root(), sink = await createLocalNativeAdmissionObservationSink(path);
  const rows = ['refresh', 'apply-readiness', 'ready-commit', 'preflight'].map(phase => ({ phase, calls: 1, active: 0, failures: 0,
    inclusiveMs: 2, firstStartedMs: 0, inputBytes: 123 }));
  // typecast: Deliberate codec fixture uses the closed supplier phase strings above.
  sink.capture({ ...snapshot('complete'), phases: rows } as CompilationObservation);
  expect(await sink.close()).toMatchObject({ state: 'closed', snapshotsRejected: 0, flushed: true });
  const stored = JSON.parse(await readFile(join(await directory(path), 'latest.json'), 'utf8'));
  expect(stored.observation.phases).toEqual(rows);
});


it.each(['admission', 'update'] as const)('keeps the other diagnostic quota usable after exhausting %s slots', async purpose => { // typecast: Fixed source-owned purpose matrix.
  const path = await root(), other = purpose === 'admission' ? 'update' : 'admission';
  // Multiple sequential real fsyncs verify per-purpose quota isolation, not the default 250ms per-step timeout.
  for (let index = 0; index < 8; index++) {
    const sink = await createLocalNativeAdmissionObservationSink(path, purpose, 5_000); sink.capture(snapshot('complete', index));
    expect(await sink.close()).toMatchObject({ state: 'closed', flushed: true });
  }
  const before = (await readdir(join(path, 'owner-diagnostics', purpose + '-observations'))).sort();
  const refused = await createLocalNativeAdmissionObservationSink(path, purpose, 5_000);
  expect(await refused.close()).toMatchObject({ state: 'unavailable', reason: 'retention-cap' });
  const independent = await createLocalNativeAdmissionObservationSink(path, other, 5_000); independent.capture(snapshot('complete', 99));
  expect(await independent.close()).toMatchObject({ state: 'closed', reason: 'none', latestSequence: 1, flushed: true });
  expect((await readdir(join(path, 'owner-diagnostics', purpose + '-observations'))).sort()).toEqual(before);
  const base = join(path, 'owner-diagnostics', other + '-observations');
  const names = (await readdir(base)).filter(name => name !== '.retention-slots'); expect(names).toHaveLength(1);
  expect(JSON.parse(await readFile(join(base, names[0] ?? '', 'latest.json'), 'utf8')).observation.elapsedMs).toBe(99);
});
it('refuses an unrecognized diagnostic purpose before any writer setup', async () => {
  const path = await root();
  // typecast: Negative constructor control; no arbitrary path may become a purpose.
  await expect(createLocalNativeAdmissionObservationSink(path, '../foreign' as never)).rejects.toThrow('INVALID_DIAGNOSTIC_PURPOSE');
  expect(await readdir(path)).toEqual([]);
});

it('persists real issuer capacity fallbacks as bounded parent progress while rejecting foreign fields and child claims', async () => {
  const path = await root(), sink = await createLocalNativeAdmissionObservationSink(path), observation = createCompilationObservation();
  const store = createLocalRuntimeGenerationRetention(path, { maximumGenerations: 0, maximumStoredBytes: 4096, maximumPins: 0,
    inventory: { maximumBytes: 4096, maximumEntries: 8, maximumDepth: 4 } }, async () => {});
  try {
    await observation.run(async () => { await expect(store.allocate('a'.repeat(64))).rejects.toThrow('RETENTION_BUDGET_EXCEEDED'); });
    const captured = observation.snapshot(); expect(captured.generationRetention?.generationCountRefusals).toBe(1);
    sink.capture(captured);
    for (const generationRetention of [{ ...captured.generationRetention, path: '/PRIVATE_RETENTION_SENTINEL' },
      { ...captured.generationRetention, chargedBytes: -1 }, { ...captured.generationRetention, state: 'FOREIGN_STATE' }]) {
      Reflect.apply(sink.capture, sink, [{ ...captured, generationRetention }]);
    }
    // Child IPC cannot issue an issuer storage observation.
    Reflect.apply(sink.capture, sink, [{ ...snapshot(), compilerProcess: { bundling: [], observation: captured } }]);
    expect(await sink.close()).toMatchObject({ state: 'closed', snapshotsAccepted: 1, snapshotsRejected: 4, flushed: true });
    const text = await readFile(join(await directory(path), 'latest.json'), 'utf8');
    expect(JSON.parse(text).observation.generationRetention).toEqual(store.observation());
    expect(text).not.toContain(path); expect(text).not.toContain('PRIVATE_RETENTION_SENTINEL');
  } finally { await store.close(); await sink.close(); }
});

it('persists closed parent root/fallback progress and rejects foreign fields, values and child-origin claims', async () => {
  const path = await root(), sink = await createLocalNativeAdmissionObservationSink(path), observation = createCompilationObservation();
  const roots = { state: 'open' as const, boundRoots: 3, pendingPreparations: 1, servingRoots: 1, retiredRoots: 5,
    pinCapFallbacks: 2, candidateCapFallbacks: 0, lastCleanFallback: 'pin-capacity' as const }; // typecast: Closed neutral owner diagnostic classes.
  try {
    await observation.run(async () => recordLocalRuntimeRootReferenceObservation(roots));
    const captured = observation.snapshot(); sink.capture(captured);
    for (const generationRoots of [{ ...roots, path: '/PRIVATE_ROOT_SENTINEL' }, { ...roots, boundRoots: -1 },
      { ...roots, lastCleanFallback: 'UNRECOGNIZED_REASON' }, { ...roots, servingRoots: 2 }]) {
      Reflect.apply(sink.capture, sink, [{ ...captured, generationRoots }]);
    }
    Reflect.apply(sink.capture, sink, [{ ...snapshot(), compilerProcess: { bundling: [], observation: captured } }]);
    expect(await sink.close()).toMatchObject({ snapshotsAccepted: 1, snapshotsRejected: 5, flushed: true });
    const text = await readFile(join(await directory(path), 'latest.json'), 'utf8');
    expect(JSON.parse(text).observation.generationRoots).toEqual(roots);
    expect(text).not.toContain(path); expect(text).not.toContain('PRIVATE_ROOT_SENTINEL');
  } finally { await sink.close(); }
});


it('retains emitter and packing attribution in parent and child snapshots through the real durable sink', async () => {
  const path = await root(), sink = await createLocalNativeAdmissionObservationSink(path), child = createCompilationObservation();
  await child.run(async () => {
    await observeCompilationPhase('emit-reactive', async () => undefined);
    await observeCompilationPhase('retained-packing', async () => undefined);
  });
  const observation = { ...snapshot('complete'), compilerProcess: { observation: child.snapshot(), bundling: [] }, phases: child.snapshot().phases };
  sink.capture(observation);
  expect(await sink.close()).toMatchObject({ state: 'closed', reason: 'none', snapshotsAccepted: 1, snapshotsRejected: 0, flushed: true });
  const retained = JSON.parse(await readFile(join(await directory(path), 'latest.json'), 'utf8'));
  expect(retained.observation.phases.map((row: { phase: string }) => row.phase)).toEqual(['emit-reactive', 'retained-packing']);
  expect(retained.observation.compilerProcess.observation.phases).toEqual(retained.observation.phases);
});


it('persists phase CPU for parent and child while refusing nonnumeric/extra CPU data', async () => {
  const path = await root(), sink = await createLocalNativeAdmissionObservationSink(path);
  const processCpu = { userMs: 12.125, systemMs: 3, measuredCalls: 1, unavailableCalls: 1 };
  const row = { phase: 'preflight' as const, calls: 2, active: 0, failures: 0, inclusiveMs: 300, firstStartedMs: 0, processCpu }; // typecast: Fixed supplier phase fixture.
  const observation = { ...snapshot('complete'), phases: [row], compilerProcess: { bundling: [], observation: { ...snapshot('complete'), phases: [row] } } };
  for (const invalid of [{ ...processCpu, systemMs: -1 }, { ...processCpu, userMs: Infinity },
    { ...processCpu, measuredCalls: 1.5 }, { ...processCpu, unavailableCalls: 'PRIVATE_NOT_CPU' }, { ...processCpu, source: 'PRIVATE_NOT_CPU' }]) {
    Reflect.apply(sink.capture, sink, [{ ...snapshot(), phases: [{ ...row, processCpu: invalid }] }]);
  }
  sink.capture(observation);
  expect(await sink.close()).toMatchObject({ snapshotsAccepted: 1, snapshotsRejected: 5, flushed: true });
  const stored = JSON.parse(await readFile(join(await directory(path), 'latest.json'), 'utf8'));
  expect(stored.observation.phases[0].processCpu).toEqual(processCpu);
  expect(stored.observation.compilerProcess.observation.phases[0].processCpu).toEqual(processCpu);
  expect(JSON.stringify(stored)).not.toContain('PRIVATE_NOT_CPU');
});

it('durably retains the closed compiler-unit proof timing phase',async()=>{const path=await root(),sink=await createLocalNativeAdmissionObservationSink(path),observation=createCompilationObservation();try{await observation.run(()=>observeCompilationPhase('compiler-unit-proof',async()=>undefined));sink.capture(observation.snapshot());expect((await sink.close()).flushed).toBe(true);const retained=JSON.parse(await readFile(join(await directory(path),'latest.json'),'utf8'));expect(retained.observation.phases).toEqual([expect.objectContaining({phase:'compiler-unit-proof',calls:1,active:0,failures:0})]);}finally{await sink.close();}});

it.each<{ purpose: 'admission' | 'update' }>([{ purpose: 'admission' }, { purpose: 'update' }])('durably retains every producer phase in $purpose parent/child latest and history', async ({ purpose }) => {
  const names = compilationPhaseNames;
  const path = await root(), sink = await createLocalNativeAdmissionObservationSink(path, purpose), observation = createCompilationObservation();
  try {
    await observation.run(async () => {
      for (const name of names) // typecast: Fixed supplier numeric diagnostic vocabulary.
        await observeCompilationPhase(name, async () => undefined);
    });
    const complete = observation.snapshot();
    expect(complete.phases.map(row => row.phase)).toEqual(names);
    sink.capture({ ...complete, compilerProcess:{ bundling:[], observation:complete } });
    const first = complete.phases[0]; if (!first) throw new Error('PRODUCER_PHASE_REQUIRED');
    Reflect.apply(sink.capture, sink, [{ ...complete, phases: [{ ...first, phase: 'PRIVATE_UNKNOWN_PHASE' }] }]);
    // close may intentionally drop queued optional history. Wait for this one
    // accepted record before close so the actual history contract is exercised.
    await vi.waitFor(() => expect(sink.status()).toMatchObject({ historyRecords: 1, latestSequence: 1 }), { timeout: 10_000 });
    expect(await sink.close()).toMatchObject({ snapshotsAccepted:1, snapshotsRejected:1, flushed:true });
    const retained = JSON.parse(await readFile(join(await directory(path, purpose),'latest.json'),'utf8'));
    expect(retained.observation.phases).toEqual(complete.phases);
    expect(retained.observation.compilerProcess.observation.phases).toEqual(complete.phases);
    const history = (await readFile(join(await directory(path, purpose), 'history.jsonl'), 'utf8')).trim().split('\n').map(text => JSON.parse(text));
    expect(history).toHaveLength(1); expect(history[0]).toEqual(retained);
    expect(JSON.stringify(history)).not.toContain('PRIVATE_UNKNOWN_PHASE');
  } finally { await sink.close(); }
});


it('durably forwards the actual producer cold footprint refusal without importing compiler runtime in the writer', async () => {
  const path=await root(),sink=await createLocalNativeAdmissionObservationSink(path),observation=createSourceCompilationObservation();
  const diagnostics={metadataBytes:10,witnessCount:2,observedReadBytes:20,subphase:'compiler-unit',files:0,resolutions:0,unobserved:0,missingDirect:0,unsupportedMembers:0,
    checks:[{code:'compiler-unit-unavailable',count:1}],misses:[],targets:[]};
  try {
    await observation.run(async()=>recordCompilerRuntimeFootprintObservation({state:'unavailable',check:'unsupported',diagnostics}));
    sink.capture(observation.snapshot());expect((await sink.close()).flushed).toBe(true);
    const stored=JSON.parse(await readFile(join(await directory(path),'latest.json'),'utf8'));
    expect(stored.observation.compilerProcess.runtimeFootprint).toEqual({state:'unavailable',check:'unsupported',diagnostics});
    expect(stored.observation.state).toBe('complete');
  }finally{await sink.close();}
});

it('rejects private or unbounded footprint additions without replacing valid durable progress',async()=>{
  const path=await root(),sink=await createLocalNativeAdmissionObservationSink(path);
  try{
    const valid={...snapshot('complete'),compilerProcess:{bundling:[],runtimeFootprint:{state:'complete',compilerUnit:'present'}}};
    Reflect.apply(sink.capture,sink,[valid]);
    for(const runtimeFootprint of [
      {state:'complete',compilerUnit:'present',privatePath:'/DO_NOT_FORWARD'},
      {state:'unavailable',check:{toString(){throw Error('SHOULD_NOT_CALL');}}},
      {state:'unavailable',check:'unsupported',diagnostics:{metadataBytes:Number.POSITIVE_INFINITY}},
    ])Reflect.apply(sink.capture,sink,[{...valid,compilerProcess:{bundling:[],runtimeFootprint}}]);
    const result=await sink.close();expect(result.flushed).toBe(true);expect(result.snapshotsRejected).toBe(3);
    const stored=JSON.parse(await readFile(join(await directory(path),'latest.json'),'utf8'));
    expect(stored.observation.compilerProcess.runtimeFootprint).toEqual(valid.compilerProcess.runtimeFootprint);
    expect(JSON.stringify(stored)).not.toContain('DO_NOT_FORWARD');
  }finally{await sink.close();}
});


it('keeps every producer footprint class and its maximum numeric bounds in the durable codec while rejecting unknown classes',async()=>{
  const path=await root(),sink=await createLocalNativeAdmissionObservationSink(path),observation=createSourceCompilationObservation();
  const diagnostics={metadataBytes:4*1024*1024,witnessCount:16384,observedReadBytes:256*1024*1024,subphase:'observer',files:65535,resolutions:65535,unobserved:65535,missingDirect:65535,unsupportedMembers:65535,
    checks:localDevFootprintObservationChecks.map(code=>({code,count:65535})),misses:localDevFootprintMisses.map(code=>({code,count:65535})),targets:localDevFootprintTargetClasses.map(kind=>({kind,loaded:65535,unobserved:65535}))};
  try{
    await observation.run(async()=>recordCompilerRuntimeFootprintObservation({state:'unavailable',check:'unobserved',diagnostics}));
    const captured=observation.snapshot();sink.capture(captured);
    Reflect.apply(sink.capture,sink,[{...captured,compilerProcess:{...captured.compilerProcess,runtimeFootprint:{state:'unavailable',check:'unobserved',diagnostics:{...diagnostics,checks:[{code:'unit-unknown-module',count:1}]}}}}]);
    const closed=await sink.close();expect(closed.flushed).toBe(true);expect(closed.snapshotsAccepted).toBe(1);expect(closed.snapshotsRejected).toBe(1);
    const stored=JSON.parse(await readFile(join(await directory(path),'latest.json'),'utf8'));
    expect(stored.observation.compilerProcess.runtimeFootprint).toEqual({state:'unavailable',check:'unobserved',diagnostics});
  }finally{await sink.close();}
});

const inventoryBudgetLimits: ('entries' | 'bytes' | 'depth')[] = ['entries', 'bytes', 'depth'];
it.each(inventoryBudgetLimits)('persists producer inventory %s detail through the actual strict writer without private fields', async limit => {
  const path = await root(), sink = await createLocalNativeAdmissionObservationSink(path), observation = createCompilationObservation();
  const store = createLocalRuntimeGenerationRetention(path, { maximumGenerations: 0, maximumStoredBytes: 4096, maximumPins: 0,
    inventory: { maximumBytes: 4096, maximumEntries: 8, maximumDepth: 4 } }, async () => {});
  try {
    await observation.run(async () => { await expect(store.allocate('a'.repeat(64))).rejects.toThrow('RETENTION_BUDGET_EXCEEDED'); });
    const captured = observation.snapshot(), detail = { limit, observed: 5, maximum: 4 };
    // Writer projection contract only: real storage counts plus closed sample.
    // This is not an issued generation, original application or launch receipt.
    const generationRetention = { ...store.observation(), lastInventoryBudgetRefusal: detail };
    sink.capture({ ...captured, generationRetention });
    let reads = 0;
    for (const lastInventoryBudgetRefusal of [{ ...detail, path: '/PRIVATE_SENTINEL' }, { ...detail, observed: 4 },
      { ...detail, maximum: -1 }, { ...detail, limit: 'PRIVATE_SENTINEL' },
      { get limit(): string { reads++; throw new Error('PRIVATE_SENTINEL'); }, observed: 5, maximum: 4 },
      new Proxy({}, { ownKeys() { reads++; throw new Error('PRIVATE_SENTINEL'); } })]) {
      Reflect.apply(sink.capture, sink, [{ ...captured, generationRetention: { ...generationRetention, lastInventoryBudgetRefusal } }]);
    }
    expect(await sink.close()).toMatchObject({ state: 'closed', snapshotsAccepted: 1, snapshotsRejected: 6, flushed: true });
    expect(reads).toBe(0);
    const text = await readFile(join(await directory(path), 'latest.json'), 'utf8');
    expect(JSON.parse(text).observation.generationRetention).toEqual(generationRetention);
    expect(text).not.toContain(path); expect(text).not.toContain('PRIVATE_SENTINEL');
  } finally { await store.close(); await sink.close(); }
});


it('durably retains path-free early root-refusal progress but refuses private coordinates without replacing it',async()=>{
 const path=await root(),sink=await createLocalNativeAdmissionObservationSink(path),observation=createSourceCompilationObservation();
 const refusal:NonNullable<NonNullable<CompilationObservation['compilerProcess']>['rootRefusal']>={predicate:'lexical',target:'javascript',format:'module',targetStore:'other',suffix:'none',unitRelation:'other',parent:'selected-root',specifier:'relative',roots:[{role:'source',up:1}]};
 try{
  // Exercise the independent durable decoder using Source-owned typed progress.
  await observation.run(async()=>{recordCompilerProcessObservation({kind:'root-refusal',refusal});sink.capture(observation.snapshot());});
  for(const invalid of [{...refusal,targetURL:'file:///PRIVATE_ROOT/code.mjs'},{...refusal,roots:[{role:'source',up:129}]},{...refusal,roots:[{role:'source',up:1},{role:'source',up:1}]}])Reflect.apply(sink.capture,sink,[{...snapshot(),compilerProcess:{bundling:[],rootRefusal:invalid}}]);
  expect(await sink.close()).toMatchObject({flushed:true,snapshotsAccepted:1,snapshotsRejected:3});
  const text=await readFile(join(await directory(path),'latest.json'),'utf8'),stored=JSON.parse(text);
  expect(stored.observation.compilerProcess.rootRefusal).toEqual(refusal);expect(stored.observation.compilerProcess.runtimeFootprint).toBeUndefined();expect(text).not.toContain('PRIVATE_ROOT');
 }finally{await sink.close();}
});
