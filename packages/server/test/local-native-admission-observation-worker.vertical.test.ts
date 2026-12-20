import { spawn } from 'node:child_process';
import { chmod, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { CompilationObservation } from '@archimancy/compiler';
import { afterEach, expect, it } from 'vitest';
import { createLocalNativeAdmissionObservationSink } from '../src/local-native-admission-observation-sink.js';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
async function root() { const path = await mkdtemp(join(tmpdir(), 'neutral-observation-worker-')); await chmod(path, 0o700); roots.push(path); return path; }
const snapshot = (elapsedMs: number): CompilationObservation => ({ apiVersion: 'archimancy.compilationObservation/v1alpha1', state: 'active',
  elapsedMs, process: { mainThread: true, threadId: 0 }, phases: [] });
async function latest(path: string, purpose: 'admission' | 'update' = 'admission') {
  const base = join(path, 'owner-diagnostics', purpose + '-observations');
  const names = (await readdir(base)).filter(name => name !== '.retention-slots');
  expect(names).toHaveLength(1); return JSON.parse(await readFile(join(base, names[0] ?? '', 'latest.json'), 'utf8'));
}

const runtimes = [{ name: 'Node', executable: process.execPath, args: ['--input-type=module'] },
  ...(process.env.ARCHIMANCY_TEST_BUN_EXECUTABLE ? [{ name: 'Bun', executable: process.env.ARCHIMANCY_TEST_BUN_EXECUTABLE, args: ['--no-env-file'] }] : [])];
it.each(runtimes)('persists while the real $name caller loop is blocked beyond the 250ms I/O budget', async runtime => {
  const path = await root();
  const entry = fileURLToPath(new URL('../dist/local-native-admission-observation-sink.js', import.meta.url));
  const source = `import {createLocalNativeAdmissionObservationSink} from ${JSON.stringify(new URL('file://' + entry).href)};
    const sink=await createLocalNativeAdmissionObservationSink(${JSON.stringify(path)});
    sink.capture(${JSON.stringify(snapshot(13))}); process.stdout.write('CAPTURED\\n');
    const end=performance.now()+2000; while(performance.now()<end){};
    process.stdout.write(JSON.stringify(await sink.close()));`;
  const child = spawn(runtime.executable, [...runtime.args, '--eval', source], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = '', errors = '';
  child.stdout.on('data', data => { output += String(data); }); child.stderr.on('data', data => { errors += String(data); });
  const closed = new Promise<number | null>(resolve => child.once('close', resolve));
  try {
    await expect.poll(() => output.includes('CAPTURED\n')).toBe(true);
    // The producer stays blocked for two seconds. A parent-owned writer cannot
    // finish its await chain or publish the file within this independent window.
    await expect.poll(async () => { try { return (await latest(path)).observation.elapsedMs; } catch { return undefined; } }, { timeout: 1000 }).toBe(13);
    expect(child.exitCode).toBeNull();
    expect(await closed).toBe(0); expect(errors).toBe('');
    expect(JSON.parse(output.slice(output.indexOf('\n') + 1))).toMatchObject({ state: 'closed', reason: 'none', latestSequence: 1, flushed: true });
  } finally { if (child.exitCode === null) child.kill('SIGKILL'); await closed; }
}, 10_000);

it('coalesces a blocked caller burst without losing the final cumulative sequence', async () => {
  const path = await root(), sink = await createLocalNativeAdmissionObservationSink(path);
  try {
    for (let i = 1; i <= 1000; i++) sink.capture(snapshot(i));
    const closed = await sink.close();
    expect(closed).toMatchObject({ state: 'closed', reason: 'none', snapshotsAccepted: 1000, latestSequence: 1000, flushed: true });
    expect(closed.historyDropped).toBeGreaterThanOrEqual(998);
    expect(closed.historyRecords).toBeLessThanOrEqual(2);
    expect(await latest(path)).toMatchObject({ sequence: 1000, observation: { elapsedMs: 1000 } });
    expect(await sink.close()).toEqual(closed);
  } finally { await sink.close(); }
});

it('rejects non-numeric observations before IPC without modifying the last valid packet', async () => {
  const path = await root(), sink = await createLocalNativeAdmissionObservationSink(path);
  try {
    sink.capture(snapshot(1));
    sink.capture({ ...snapshot(2), elapsedMs: Number.NaN });
    const closed = await sink.close();
    expect(closed).toMatchObject({ state: 'closed', snapshotsAccepted: 1, snapshotsRejected: 1, latestSequence: 1, flushed: true });
    expect((await latest(path)).observation.elapsedMs).toBe(1);
  } finally { await sink.close(); }
});

it('does not confuse a delayed boot reply with the caller startup deadline', async () => {
  const path = await root();
  const entry = new URL('../dist/local-native-admission-observation-sink.js', import.meta.url).href;
  const source = `import {createLocalNativeAdmissionObservationSink} from ${JSON.stringify(entry)};
    const starting=createLocalNativeAdmissionObservationSink(${JSON.stringify(path)});
    const end=performance.now()+6000;while(performance.now()<end){};
    const sink=await starting;sink.capture(${JSON.stringify(snapshot(7))});
    process.stdout.write(JSON.stringify(await sink.close()));`;
  const child = spawn(process.execPath, ['--input-type=module', '--eval', source], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = ''; child.stdout.on('data', value => { output += String(value); }); child.stderr.resume();
  const closed = new Promise<number | null>(resolve => child.once('close', resolve));
  try { expect(await closed).toBe(0); expect(JSON.parse(output)).toMatchObject({ state: 'closed', reason: 'none', latestSequence: 1, flushed: true }); }
  finally { if (child.exitCode === null) child.kill('SIGKILL'); await closed; }
}, 10_000);

it.each(runtimes)('detached diagnostics do not retain the real $name process after terminal capture', async runtime => {
  const path = await root(), entry = new URL('../dist/local-native-admission-observation-sink.js', import.meta.url).href;
  const source = `import {beginLocalNativeAdmissionObservationSink} from ${JSON.stringify(entry)};
    const {sink}=beginLocalNativeAdmissionObservationSink(${JSON.stringify(path)},true);
    sink.capture(${JSON.stringify(snapshot(1))});void sink.close();process.stdout.write('DETACHED_EXIT');`;
  const child = spawn(runtime.executable, [...runtime.args, '--eval', source], { stdio: ['ignore', 'pipe', 'pipe'] });
  let output = ''; child.stdout.on('data', value => { output += String(value); }); child.stderr.resume();
  const closed = new Promise<number | null>(resolve => child.once('close', resolve));
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timed = new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(new Error('NEUTRAL_DIAGNOSTIC_RETAINED_PROCESS')), 2000); });
    expect(await Promise.race([closed, timed])).toBe(0); expect(output).toBe('DETACHED_EXIT');
  } finally { if (timer) clearTimeout(timer); if (child.exitCode === null) child.kill('SIGKILL'); await closed; }
}, 5000);


it('carries the fixed update purpose through the real diagnostic Worker', async () => {
  const path = await root(), sink = await createLocalNativeAdmissionObservationSink(path, 'update');
  try {
    sink.capture(snapshot(37)); expect(await sink.close()).toMatchObject({ state: 'closed', flushed: true, snapshotsRejected: 0 });
    expect((await latest(path, 'update')).observation.elapsedMs).toBe(37);
    expect(await readdir(join(path, 'owner-diagnostics'))).toEqual(['update-observations']);
  } finally { await sink.close(); }
});
