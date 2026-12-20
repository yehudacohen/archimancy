import {assertClaimedLiveTest} from '../../server/test/fixtures/claimed-live-test.js';
import { createRequire } from 'node:module';
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { parseLocalRuntimeCompilerGroupRss, readLocalRuntimeCompilerWatchdogMessage, snapshotLocalRuntimeCompilerWatchdogData } from '../src/pipeline/local-runtime-compiler-watchdog.js';
import { readLocalRuntimeCompilerMemoryDiagnostic } from '../src/pipeline/local-runtime-compiler-memory-diagnostic.js';

const nonce = 'a'.repeat(64), binding = 'sha256:' + 'b'.repeat(64);
const input = () => ({ processId: process.pid, timeBudgetMs: 1000, maximumGroupRssBytes: 1024 * 1024, proofDeadlineMs: 800, root: '/neutral/private-root', nonce, binding });
it('accepts exactly the live own PID and closed host data without reading getters or proxy traps', () => {
  expect(snapshotLocalRuntimeCompilerWatchdogData(input())).toEqual(input());
  for (const value of [{ ...input(), processId: process.pid + 1 }, { ...input(), processId: 1 }, { ...input(), timeBudgetMs: 0 }, { ...input(), timeBudgetMs: 2147483648 },
    { ...input(), maximumGroupRssBytes: 0 }, { ...input(), maximumGroupRssBytes: Number.POSITIVE_INFINITY }, { ...input(), proofDeadlineMs: 1001 }, { ...input(), proofDeadlineMs: 0 }, { ...input(), root: '/' }, { ...input(), root: '/neutral/../root' },
    { ...input(), nonce: 'bad' }, { ...input(), binding: 'bad' }, { ...input(), executable: '/PRIVATE_EXECUTABLE' }])
    expect(() => snapshotLocalRuntimeCompilerWatchdogData(value)).toThrow('WATCHDOG_INVALID');
  const getter = vi.fn(() => process.pid), trap = vi.fn(() => { throw new Error('PRIVATE_PROXY'); });
  expect(() => snapshotLocalRuntimeCompilerWatchdogData(Object.defineProperty({ ...input() }, 'processId', { enumerable: true, get: getter }))).toThrow('WATCHDOG_INVALID');
  expect(() => snapshotLocalRuntimeCompilerWatchdogData(new Proxy(input(), { ownKeys: trap }))).toThrow('WATCHDOG_INVALID');
  expect(getter).not.toHaveBeenCalled(); expect(trap).not.toHaveBeenCalled();
});

it('sums every matching owned-group row including internally spawned esbuild and emits no command/path text', () => {
  const value = parseLocalRuntimeCompilerGroupRss(' 42 42 10 /neutral/node\n 43 42 20 /private/vendor/esbuild\n44 42 3 /usr/bin/ps\n45 7 99999 /foreign/esbuild\n', 42);
  expect(value).toEqual({ groupRssBytes: 33 * 1024, esbuildRssBytes: 20 * 1024 });
  expect(JSON.stringify(value)).not.toMatch(/node|vendor|private|foreign|\/|comm/);
  // The role label alone gives no custody: a same-name foreign-group row never counts.
  expect(parseLocalRuntimeCompilerGroupRss('42 42 10 node\n43 7 100 esbuild\n', 42)).toEqual({ groupRssBytes: 10 * 1024, esbuildRssBytes: 0 });
});

it('refuses absent/wrong-group own rows, malformed/duplicate/overflow rows and bounded-output violations', () => {
  for (const output of ['', '43 42 10 esbuild', '42 7 10 node', '42 42 10 node\n42 42 20 esbuild', '42 42 -1 node', '42 42 1.5 node',
    '42 42 9007199254740991 node', '42 42 1 node\nPRIVATE_RAW_OUTPUT', 'x'.repeat(64 * 1024 + 1), Array.from({ length: 257 }, (_, index) => `${42 + index} 42 1 node`).join('\n')]) {
    let caught: unknown; try { parseLocalRuntimeCompilerGroupRss(output, 42); } catch (cause) { caught = cause; }
    expect(String(caught)).toBe('Error: LOCAL_RUNTIME_COMPILER_WATCHDOG_INVALID'); expect(String(caught)).not.toContain('PRIVATE_RAW_OUTPUT');
  }
});

it('accepts only exact numeric bundle/advisory messages without arbitrary values', () => {
  expect(readLocalRuntimeCompilerWatchdogMessage({ kind: 'final-observation' })).toEqual({ kind: 'final-observation' });
  expect(readLocalRuntimeCompilerWatchdogMessage({ kind: 'bundle-started', index: 7 })).toEqual({ kind: 'bundle-started', index: 7 });
  expect(readLocalRuntimeCompilerWatchdogMessage({ kind: 'bundle-finished', index: 7 })).toEqual({ kind: 'bundle-finished', index: 7 });
  expect(readLocalRuntimeCompilerWatchdogMessage({ kind: 'esbuild-started', processId: 42 })).toEqual({ kind: 'esbuild-started', processId: 42 });
  for (const value of [{ kind: 'final-observation', index: 0 }, { kind: 'final-observation', root: '/PRIVATE_ROOT' }, { kind: 'stop' }, { kind: 'bundle-started', index: -1 }, { kind: 'bundle-started', index: 1, workload: 'PRIVATE_APP' }, { kind: 'esbuild-started', processId: 1 }])
    expect(readLocalRuntimeCompilerWatchdogMessage(value)).toBeUndefined();
  const getter = vi.fn(() => 'bundle-started'); expect(readLocalRuntimeCompilerWatchdogMessage(Object.defineProperty({ index: 1 }, 'kind', { enumerable: true, get: getter }))).toBeUndefined();
  expect(getter).not.toHaveBeenCalled();
});

const optedIn=process.env.ARCHIMANCY_COMPILER_WATCHDOG_LIVE==='1';
const assertWatchdogClaim=()=>assertClaimedLiveTest({enabled:process.env.ARCHIMANCY_COMPILER_WATCHDOG_LIVE,claimFile:process.env.ARCHIMANCY_COMPILER_WATCHDOG_CLAIM_FILE,claimId:process.env.ARCHIMANCY_COMPILER_WATCHDOG_CLAIM_ID,owner:process.env.ARCHIMANCY_COMPILER_WATCHDOG_CLAIM_OWNER});
const available = optedIn && process.release.name === 'node' && process.versions.bun === undefined && Number(process.versions.node.split('.')[0]) >= 22 && ['darwin', 'linux'].includes(process.platform);
// Real Worker tests need the parent's canonical package build. The fixture is a
// neutral detached supplier root, not an application/provider or foreign group.
const watchdog = new URL('../dist/pipeline/local-runtime-compiler-watchdog.js', import.meta.url).href;
const esbuild = createRequire(import.meta.url).resolve('esbuild');
const fixtureSource = `import {Worker}from'node:worker_threads';import{createRequire}from'node:module';import{spawn}from'node:child_process';
const [moduleUrl,root,mode,esbuildPath]=process.argv.slice(2);
if(mode==='persistent-grandchild'){const descendant=spawn(process.execPath,['--max-old-space-size=32','--input-type=module','-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000);process.send?.({kind:'descendant-ready'});"],{env:{},stdio:['ignore','ignore','ignore','ipc']});await new Promise((resolve,reject)=>{descendant.once('error',reject);descendant.once('message',()=>resolve());});process.send?.({kind:'descendant',processId:descendant.pid});}
const worker=new Worker(new URL(moduleUrl),{workerData:{processId:process.pid,timeBudgetMs:mode==='blocked'?800:6000,proofDeadlineMs:800,maximumGroupRssBytes:mode==='low'?1:512*1024*1024,root,nonce:'a'.repeat(64),binding:'sha256:'+'b'.repeat(64)}});
let native;worker.on('error',()=>{try{process.kill(-process.pid,'SIGKILL')}catch{process.exit(1)}});
worker.on('message',value=>{process.send?.({kind:'watchdog',data:value});if(value.kind==='ready'){
 process.send?.({kind:'ready',processId:process.pid});worker.postMessage({kind:'bundle-started',index:7});
 if(mode==='blocked')process.send?.({kind:'blocked'},()=>{while(true){}});
 if(mode==='final-gap')worker.postMessage({kind:'final-observation'});
 if(mode==='invalid-message')worker.postMessage({kind:'unclassified-message'});
 if(mode==='native'){native=createRequire(import.meta.url)(esbuildPath);native.transformSync('export const neutral = 1;', {loader:'ts'});}
}});
process.on('message',value=>{if(value?.kind==='finish'){process.send?.({kind:'done'},async()=>{native?.stop();await worker.terminate();try{process.kill(-process.pid,'SIGTERM')}catch{process.exit(1)}})}});`;
async function realFixture(mode: string) {
  await assertWatchdogClaim();
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-compiler-watchdog-'))); await chmod(root, 0o700);
  const script = join(root, 'fixture.mjs'); await writeFile(script, fixtureSource, { mode: 0o600 });
  const preload = join(root, 'probe-seam.mjs');
  await writeFile(preload, `import * as cp from 'node:child_process'; import {syncBuiltinESMExports} from 'node:module'; import {isMainThread} from 'node:worker_threads';
const original=cp.execFile; const mode=${JSON.stringify(mode)}; let count=0;
if(!isMainThread&&['transient','persistent','persistent-grandchild','high-after-gap','final-gap','pending-gap','first-pending','later-pending'].includes(mode)){
 const require=(await import('node:module')).createRequire(import.meta.url);const mutable=require('node:child_process');
 mutable.execFile=function(tool,args,options,callback){count++;if(mode==='first-pending'||(['pending-gap','later-pending'].includes(mode)&&count>1))return{};if(mode==='high-after-gap'&&count===2){setImmediate(()=>callback(null,process.pid+' '+process.pid+' 1048576 neutral',''));return{};}if(mode==='pending-gap'||mode==='persistent'||mode==='persistent-grandchild'||(['transient','high-after-gap'].includes(mode)&&count===1)||(mode==='final-gap'&&count===2)){
  const error=Object.assign(new Error('NEUTRAL_RAW_PROBE_ERROR'),{killed:true,code:null,signal:'SIGKILL'});setImmediate(()=>callback(error,'','NEUTRAL_RAW_STDERR'));return{};
 }return original(tool,args,options,callback);};syncBuiltinESMExports();}
`, { mode: 0o600 });
  await assertWatchdogClaim();
  const messages: unknown[] = [], child = spawn(process.execPath, ['--max-old-space-size=64', '--import', preload, script, watchdog, root, mode, esbuild],
    { detached: true, env: {}, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  child.on('message', value => messages.push(value));
  const originalClosed = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolveClosed, reject) => { child.once('error', reject); child.once('close', (code, signal) => resolveClosed({ code, signal })); });
  let closeTimer: ReturnType<typeof setTimeout> | undefined;
  const closed = Promise.race([originalClosed, new Promise<never>((_resolve, reject) => { closeTimer = setTimeout(() => reject(new Error('NEUTRAL_WATCHDOG_CLOSE_TIMEOUT')), 5000); })]).finally(() => { if (closeTimer) clearTimeout(closeTimer); });
  void closed.catch(() => {});
  const cleanup = async () => { if (child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch (cause) { if (!cause || typeof cause !== 'object' || Reflect.get(cause, 'code') !== 'ESRCH') throw cause; } }
    await originalClosed; await vi.waitFor(() => { if (!child.pid) throw new Error('MISSING_NEUTRAL_ROOT');
      try { process.kill(-child.pid, 0); throw new Error('NEUTRAL_GROUP_STILL_PRESENT'); } catch (cause) { expect(cause).toMatchObject({ code: 'ESRCH' }); } });
    await rm(root, { recursive: true, force: true }); };
  return { root, child, closed, messages, cleanup };
}

it.runIf(available)('writes a correlated numeric refusal and kills only the real owned group before ready on a low budget', async () => {
  const f = await realFixture('low'); try {
    expect(await f.closed).toMatchObject({ signal: 'SIGKILL' }); expect(f.messages).not.toContainEqual(expect.objectContaining({ kind: 'ready' }));
    const diagnostic = await readLocalRuntimeCompilerMemoryDiagnostic(f.root, { nonce, binding, processId: f.child.pid ?? 0, maximumBytes: 1 });
    expect(diagnostic).toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_GROUP_MEMORY_EXCEEDED' }); expect(diagnostic?.observedBytes).toBeGreaterThan(1);
    expect(JSON.stringify(diagnostic)).not.toContain(f.root);
  } finally { await f.cleanup(); }
}, 10000);

it.runIf(available)('independent Worker deadline retires the owned group while its main thread is blocked', async () => {
  const f = await realFixture('blocked'); try {
    expect(await f.closed).toMatchObject({ signal: 'SIGKILL' }); expect(f.messages).toContainEqual({ kind: 'blocked' });
    expect(await readLocalRuntimeCompilerMemoryDiagnostic(f.root, { nonce, binding, processId: f.child.pid ?? 0, maximumBytes: 512 * 1024 * 1024 })).toBeUndefined();
  } finally { await f.cleanup(); }
}, 10000);

it.runIf(available)('whole-group samples see esbuild launched by transformSync internal Workers without PID registration', async () => {
  const f = await realFixture('native'); try {
    await vi.waitFor(() => expect(f.messages).toContainEqual({ kind: 'watchdog', data: expect.objectContaining({ kind: 'sample', esbuildRssBytes: expect.any(Number), activeBuildIndices: [7] }) }), { timeout: 4000, interval: 20 });
    await vi.waitFor(() => expect(f.messages.some(value => value && typeof value === 'object' && Reflect.get(value, 'kind') === 'watchdog'
      && Reflect.get(value, 'data')?.esbuildRssBytes > 0)).toBe(true), { timeout: 4000, interval: 20 });
    for (const value of f.messages) if (value && typeof value === 'object' && Reflect.get(value, 'kind') === 'watchdog') {
      const sample = Reflect.get(value, 'data'); if (sample?.kind !== 'sample') continue;
      expect(Object.keys(sample).sort()).toEqual(['activeBuildIndices', 'esbuildRssBytes', 'groupRssBytes', 'kind']);
      expect(sample.groupRssBytes).toBeGreaterThanOrEqual(sample.esbuildRssBytes); expect(JSON.stringify(sample)).not.toMatch(/nonce|binding|root|comm|path/);
    }
    f.child.send({ kind: 'finish' }); await f.closed;
  } finally { await f.cleanup(); }
}, 10000);

it.runIf(available)('a single unavailable probe does not publish Ready until a real valid sample succeeds', async () => {
  const f = await realFixture('transient'); try {
    await vi.waitFor(() => expect(f.messages.some(value => value && typeof value === 'object' && Reflect.get(value, 'data')?.kind === 'sample-unavailable')).toBe(true), { timeout: 4000 });
    await vi.waitFor(() => expect(f.messages.some(value => value && typeof value === 'object' && Reflect.get(value, 'kind') === 'ready')).toBe(true), { timeout: 4000 });
    const denied = f.messages.findIndex(value => value && typeof value === 'object' && Reflect.get(value, 'data')?.kind === 'sample-unavailable');
    const ready = f.messages.findIndex(value => value && typeof value === 'object' && Reflect.get(value, 'kind') === 'ready'); expect(ready).toBeGreaterThan(denied);
    expect(await readLocalRuntimeCompilerMemoryDiagnostic(f.root, { nonce, binding, processId: f.child.pid ?? 0, maximumBytes: 512 * 1024 * 1024 })).toBeUndefined();
    f.child.send({ kind: 'finish' }); await f.closed;
  } finally { await f.cleanup(); }
}, 10000);

it.runIf(available)('persistent unavailable probes retain a closed failure check then refuse without Ready', async () => {
  const f = await realFixture('persistent'); try {
    expect(await f.closed).toMatchObject({ signal: 'SIGKILL' });
    expect(f.messages.some(value => value && typeof value === 'object' && Reflect.get(value, 'kind') === 'ready')).toBe(false);
    const diagnostic = await readLocalRuntimeCompilerMemoryDiagnostic(f.root, { nonce, binding, processId: f.child.pid ?? 0, maximumBytes: 512 * 1024 * 1024 });
    expect(diagnostic).toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE', observedBytes: 0,
      observationFailure: { check: 'probe-timeout', firstCheck: 'probe-timeout', consecutiveUnavailableSamples: expect.any(Number), completedSamples: 0 } });
    expect(diagnostic?.observationFailure?.consecutiveUnavailableSamples).toBeGreaterThanOrEqual(1);
    expect(diagnostic?.observationFailure?.consecutiveUnavailableSamples).toBeLessThanOrEqual(3);
    expect(JSON.stringify(diagnostic)).not.toMatch(/NEUTRAL_RAW|STDERR|PROBE_ERROR/);
  } finally { await f.cleanup(); }
}, 10000);

it.runIf(available)('a final request during a gap waits for a valid in-budget sample', async () => {
  const f = await realFixture('final-gap'); try {
    await vi.waitFor(() => expect(f.messages.some(value => value && typeof value === 'object' && Reflect.get(value, 'data')?.kind === 'sample-unavailable')).toBe(true), { timeout: 4000 });
    await vi.waitFor(() => expect(f.messages.some(value => value && typeof value === 'object' && Reflect.get(value, 'data')?.kind === 'final-observation')).toBe(true), { timeout: 4000 });
    const denied = f.messages.findIndex(value => value && typeof value === 'object' && Reflect.get(value, 'data')?.kind === 'sample-unavailable');
    const final = f.messages.findIndex(value => value && typeof value === 'object' && Reflect.get(value, 'data')?.kind === 'final-observation'); expect(final).toBeGreaterThan(denied);
    f.child.send({ kind: 'finish' }); await f.closed;
  } finally { await f.cleanup(); }
}, 10000);

it.runIf(available)('invalid watchdog messages refuse immediately with a closed check', async () => {
  const f = await realFixture('invalid-message'); try {
    expect(await f.closed).toMatchObject({ signal: 'SIGKILL' });
    expect(await readLocalRuntimeCompilerMemoryDiagnostic(f.root, { nonce, binding, processId: f.child.pid ?? 0, maximumBytes: 512 * 1024 * 1024 }))
      .toMatchObject({ observationFailure: { check: 'watchdog-message-invalid', consecutiveUnavailableSamples: 0 } });
  } finally { await f.cleanup(); }
}, 10000);

it.runIf(available)('the independent unavailable window refuses while a later probe is still pending', async () => {
  const f = await realFixture('pending-gap'); try {
    expect(await f.closed).toMatchObject({ signal: 'SIGKILL' });
    expect(f.messages.some(value => value && typeof value === 'object' && Reflect.get(value, 'kind') === 'ready')).toBe(false);
    const diagnostic = await readLocalRuntimeCompilerMemoryDiagnostic(f.root, { nonce, binding, processId: f.child.pid ?? 0, maximumBytes: 512 * 1024 * 1024 });
    expect(diagnostic).toMatchObject({ observationFailure: { check: 'probe-timeout', consecutiveUnavailableSamples: 1, completedSamples: 0 } });
    expect(diagnostic?.observationFailure?.unavailableForMs).toBeGreaterThanOrEqual(750);
  } finally { await f.cleanup(); }
}, 10000);


it.runIf(available)('a measured high sample immediately after unavailable refuses before Ready', async () => {
  const f = await realFixture('high-after-gap'); try {
    expect(await f.closed).toMatchObject({ signal: 'SIGKILL' });
    expect(f.messages.some(value => value && typeof value === 'object' && Reflect.get(value, 'data')?.kind === 'sample-unavailable')).toBe(true);
    expect(f.messages.some(value => value && typeof value === 'object' && (Reflect.get(value, 'kind') === 'ready' || Reflect.get(value, 'data')?.kind === 'final-observation'))).toBe(false);
    const diagnostic = await readLocalRuntimeCompilerMemoryDiagnostic(f.root, { nonce, binding, processId: f.child.pid ?? 0, maximumBytes: 512 * 1024 * 1024 });
    expect(diagnostic).toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_GROUP_MEMORY_EXCEEDED', observedBytes: 1024 * 1024 * 1024 });
    expect(diagnostic?.observationFailure).toBeUndefined();
  } finally { await f.cleanup(); }
}, 10000);

it.runIf(available)('unavailable-window refusal also kills an own grandchild that ignores SIGTERM', async () => {
  const f = await realFixture('persistent-grandchild'); try {
    expect(await f.closed).toMatchObject({ signal: 'SIGKILL' });
    const descendant = f.messages.find(value => value && typeof value === 'object' && Reflect.get(value, 'kind') === 'descendant');
    const pid: unknown = descendant && typeof descendant === 'object' ? Reflect.get(descendant, 'processId') : undefined;
    expect(typeof pid).toBe('number');
    if (typeof pid !== 'number' || !Number.isSafeInteger(pid) || pid <= 1) throw new Error('NEUTRAL_DESCENDANT_NOT_RECORDED');
    await vi.waitFor(() => {
      try { process.kill(pid, 0); throw new Error('NEUTRAL_DESCENDANT_STILL_PRESENT'); }
      catch (cause) { expect(cause).toMatchObject({ code: 'ESRCH' }); }
    }, { timeout: 4000, interval: 20 });
    expect(await readLocalRuntimeCompilerMemoryDiagnostic(f.root, { nonce, binding, processId: f.child.pid ?? 0, maximumBytes: 512 * 1024 * 1024 }))
      .toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE', observedBytes: 0, observationFailure: { firstCheck: 'probe-timeout' } });
    expect(f.messages.some(value => value && typeof value === 'object' && Reflect.get(value, 'kind') === 'ready')).toBe(false);
  } finally { await f.cleanup(); }
}, 10000);


for (const mode of ['first-pending', 'later-pending']) it.runIf(available)(`bounds ${mode} without relying on a failed probe callback`, async () => {
  const f = await realFixture(mode); try {
    expect(await f.closed).toMatchObject({ signal: 'SIGKILL' });
    const diagnostic = await readLocalRuntimeCompilerMemoryDiagnostic(f.root, { nonce, binding, processId: f.child.pid ?? 0, maximumBytes: 512 * 1024 * 1024 });
    expect(diagnostic).toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE', observedBytes: 0,
      observationFailure: { check: 'probe-age-bound', firstCheck: 'probe-age-bound', consecutiveUnavailableSamples: 1, completedSamples: mode === 'first-pending' ? 0 : 1 } });
    expect(diagnostic?.observationFailure?.unavailableForMs).toBeGreaterThanOrEqual(750);
    if (mode === 'first-pending') expect(f.messages.some(value => value && typeof value === 'object' && Reflect.get(value, 'kind') === 'ready')).toBe(false);
    expect(f.messages.some(value => value && typeof value === 'object' && Reflect.get(value, 'data')?.kind === 'final-observation')).toBe(false);
  } finally { await f.cleanup(); }
}, 10000);
