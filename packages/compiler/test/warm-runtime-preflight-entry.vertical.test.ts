import { spawn } from 'node:child_process';
import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { unlinkSync } from 'node:fs';
import { chmod, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { afterEach, expect, it, vi } from 'vitest';
import { runIsolatedLocalRuntimePreflight, runIsolatedLocalRuntimePreflightBatch } from '../src/pipeline/local-runtime-preflight-process.js';
import { assertLocalRuntimeEntrypoints, withIsolatedNativeRuntimePreflight } from '../src/pipeline/local-runtime-entrypoint-validation.js';

// CP1 real-entry gate: build canonical packages first and own the canonical
// heavy-host claim before selecting this file. No extracted callback or copied
// parser. Actual fixed emitted entries, actual Node/esbuild and real retirement.
const facade = vi.hoisted(() => ({ children: [] as ChildProcess[], beforeReply: undefined as ((value: unknown) => void) | undefined })); // typecast: Passive real-child recording and fixture-only filesystem mutation.
vi.mock('node:child_process', async importOriginal => {
  const original = await importOriginal<typeof import('node:child_process')>();
  return { ...original, spawn: (...args: Parameters<typeof original.spawn>) => {
    const child = original.spawn(...args); facade.children.push(child);
    child.on('message', value => facade.beforeReply?.(value));
    return child;
  } };
});
const available = process.release.name === 'node' && process.versions.bun === undefined
  && Number(process.versions.node.split('.')[0]) >= 22 && ['darwin', 'linux'].includes(process.platform);
const roots: string[] = [];
const additionalOwnedGroups: { pid: number; helper: number | undefined }[] = [];
const policy = { heapMiB: 512, timeoutMs: 15_000 };
async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'neutral-warm-entry-')); roots.push(root); await chmod(root, 0o700);
  return { root, async member(name: string, text: string) {
    const source = join(root, name); await writeFile(source, text, { mode: 0o600 });
    return { workload: 'http:provider.neutral', source, digest: 'sha256:' + createHash('sha256').update(text).digest('hex'), importRoot: root };
  } };
}
function absent(pid: number): boolean {
  try { process.kill(pid, 0); return false; }
  catch (cause) { return !!cause && typeof cause === 'object' && Reflect.get(cause, 'code') === 'ESRCH'; }
}
afterEach(async () => {
  facade.beforeReply = undefined;
  // The claimed campaign captures this bounded numeric receipt in its private
  // terminal log, including failures; source fixtures are retained on doubt.
  console.info(JSON.stringify({ lifecycle: 'preflight-owned-groups',
    groups: facade.children.flatMap(child => child.pid ? [{ pid: child.pid, rootAbsent: absent(child.pid), groupAbsent: absent(-child.pid) }] : []),
    additional: additionalOwnedGroups.map(owned => ({ pid: owned.pid, groupAbsent: absent(-owned.pid),
      ...(owned.helper === undefined ? {} : { helperPid: owned.helper, helperAbsent: absent(owned.helper) }) })) }));
  // On uncertain retirement retain fixture paths and PID evidence. Do not
  // delete the parser's source while it may still be alive or hide custody.
  for (const child of facade.children) {
    if (!child.pid) continue;
    expect(absent(child.pid)).toBe(true); expect(absent(-child.pid)).toBe(true);
  }
  for (const owned of additionalOwnedGroups) {
    expect(absent(owned.pid)).toBe(true); expect(absent(-owned.pid)).toBe(true); if (owned.helper !== undefined) expect(absent(owned.helper)).toBe(true);
  }
  additionalOwnedGroups.length = 0;
  facade.children.length = 0;
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

it.runIf(available)('checks multiple actual modules in one real group without executing source or dependencies', async () => {
  const f = await fixture(), marker = join(f.root, 'executed');
  await f.member('dependency.mjs', `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'BAD');`);
  const text = `import './dependency.mjs'; throw Error('SOURCE_MUST_NOT_EXECUTE');`;
  const inputs = await Promise.all([f.member('first.mjs', text), f.member('second.mjs', text)]);
  await expect(runIsolatedLocalRuntimePreflightBatch(inputs, policy)).resolves.toBeUndefined();
  expect(facade.children).toHaveLength(1);
  await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
});

it.runIf(available)('selects the real batch through the normal API scope without executing authored modules', async () => {
  const f = await fixture(), marker = join(f.root, 'normal-scope-executed');
  await f.member('dependency.mjs', `import {writeFileSync} from 'node:fs'; writeFileSync(${JSON.stringify(marker)}, 'BAD');`);
  const text = "import './dependency.mjs'; throw Error('SOURCE_MUST_NOT_EXECUTE');";
  const inputs = await Promise.all([
    f.member('normal-first.mjs', text),
    f.member('normal-second.mjs', text),
    f.member('normal-third.mjs', text),
  ]);
  await expect(withIsolatedNativeRuntimePreflight(
    () => assertLocalRuntimeEntrypoints(inputs), policy,
  )).resolves.toBeUndefined();
  expect(facade.children).toHaveLength(1);
  await expect(readFile(marker)).rejects.toMatchObject({ code: 'ENOENT' });
});

it.runIf(available)('re-resolves identical cached bytes when a dependency disappears between batch members', async () => {
  const f = await fixture(); await f.member('dependency.mjs', 'export const value = 1;');
  const text = "import {value} from './dependency.mjs'; export {value};";
  const inputs = await Promise.all([f.member('first.mjs', text), f.member('second.mjs', text)]);
  facade.beforeReply = value => {
    if (value && typeof value === 'object' && Reflect.get(value, 'index') === 0) {
      unlinkSync(join(f.root, 'dependency.mjs')); facade.beforeReply = undefined;
    }
  };
  await expect(runIsolatedLocalRuntimePreflightBatch(inputs, policy)).rejects.toMatchObject({
    code: 'LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED', inputIndex: 1 });
  expect(facade.children).toHaveLength(1);
});

it.runIf(available)('preserves guarded loader detection and refuses free loader globals on the real Node path', async () => {
  const f = await fixture();
  const good = await f.member('guarded.mjs', 'export const detection = typeof module === "undefined" ? "esm" : "cjs";');
  const bad = await f.member('free.mjs', 'void module;');
  await expect(runIsolatedLocalRuntimePreflightBatch([good, bad], policy)).rejects.toMatchObject({
    code: 'LOCAL_RUNTIME_ENTRYPOINT_MODULE_FORMAT_UNSUPPORTED', inputIndex: 1 });
});

it.runIf(available)('refuses changed bytes and genuine CommonJS wrapper incompatibility', async () => {
  const f = await fixture();
  const changed = await f.member('changed.mjs', 'export const value = 1;');
  await writeFile(changed.source, 'export const value = 2;', { mode: 0o600 });
  await expect(runIsolatedLocalRuntimePreflightBatch([changed], policy)).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_ENTRYPOINT_CHANGED', inputIndex: 0 });
  const cjs = await f.member('wrong-format.cjs', 'export const value = 1;');
  await expect(runIsolatedLocalRuntimePreflightBatch([{ ...cjs, moduleFormat: 'commonjs' }], policy))
    .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_ENTRYPOINT_SYNTAX_INVALID', inputIndex: 0 });
});

it.runIf(available)('records cold-one-request versus warm-batch wall time for four byte-identical 256KiB entries', async () => {
  const f = await fixture(), filler = 'a'.repeat(256 * 1024), text = `export const value = ${JSON.stringify(filler)};`;
  const inputs = await Promise.all(Array.from({ length: 4 }, (_, index) => f.member(`member-${index}.mjs`, text)));
  const started = performance.now();
  for (const input of inputs) await runIsolatedLocalRuntimePreflight(input, policy);
  const coldMs = performance.now() - started, warmStarted = performance.now();
  await runIsolatedLocalRuntimePreflightBatch(inputs, policy);
  const warmMs = performance.now() - warmStarted;
  expect(facade.children).toHaveLength(5);
  // Observation only; no flaky speed assertion and no representative-original
  // inference from byte-identical inputs. CP1 reports actual clocks/host state.
  console.info(JSON.stringify({ benchmark: 'neutral-preflight-four-identical-256KiB', coldMs, warmMs,
    coldGroups: 4, warmGroups: 1, qualifiedOriginalSpeedup: false }));
});


async function blockedGroupFixture(deadlineMs?: number) {
  const f = await fixture(), recordPath = join(f.root, 'owned-groups.json'), blockedEntry = join(f.root, 'blocked-entry.mjs');
  const parentEntry = join(f.root, 'parent.mjs'), outcomePath = join(f.root, 'outcome.json');
  const source = await f.member('input.mjs', 'export const value = 1;');
  const compilerRoot = new URL('./pipeline/local-runtime-preflight-process.js', import.meta.resolve('@archimancy/compiler'));
  const watchdogModule = new URL('./local-runtime-preflight-batch-watchdog.js', compilerRoot);
  // A stalled main thread, actual emitted watchdog, and a TERM-resistant helper.
  // No copied custody implementation and no evaluator hook in the real parser.
  await writeFile(blockedEntry, `import {Worker} from 'node:worker_threads';import {spawn} from 'node:child_process';import {writeFileSync} from 'node:fs';
process.once('message',async request=>{
const watchdog=new Worker(new URL(${JSON.stringify(watchdogModule.href)}),{workerData:{processId:process.pid,timeBudgetMs:${deadlineMs ?? 'request.timeBudgetMs'}},resourceLimits:{maxOldGenerationSizeMb:16}});
const ready=new Promise((resolve,reject)=>{watchdog.once('message',resolve);watchdog.once('error',reject)});
const helper=spawn(process.execPath,['--max-old-space-size=32','-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{env:{},stdio:'ignore'});
await Promise.all([ready,new Promise(resolve=>helper.once('spawn',resolve))]);
writeFileSync(${JSON.stringify(recordPath)},JSON.stringify({pid:process.pid,helper:helper.pid}),{mode:0o600,flag:'wx'});
while(true){};
});`, { mode: 0o600 });
  // Passive actual-spawn recording only. Preserve the source client's real
  // arguments/handles/retirement. Capture the owned PID BEFORE parser bootstrap,
  // independently of the fixture's later ready record or filesystem write.
  await writeFile(parentEntry, `import cp from 'node:child_process';import {syncBuiltinESMExports} from 'node:module';import {writeFileSync} from 'node:fs';
const actualSpawn=cp.spawn;cp.spawn=(...args)=>{const child=actualSpawn(...args);try{process.send?.({kind:'owned-parser',pid:child.pid},()=>{})}catch{}return child};syncBuiltinESMExports();
const {runIsolatedLocalRuntimePreflightBatch}=await import(${JSON.stringify(compilerRoot.href)});
try{await runIsolatedLocalRuntimePreflightBatch([${JSON.stringify(source)}],{heapMiB:64,timeoutMs:15000},new URL(${JSON.stringify(pathToFileURL(blockedEntry).href)}));}
catch(error){const code=error instanceof Error&&typeof error.code==='string'&&/^LOCAL_RUNTIME_PREFLIGHT_[A-Z_]+$/.test(error.code)?error.code:'UNCLASSIFIED';writeFileSync(${JSON.stringify(outcomePath)},JSON.stringify({code}),{mode:0o600,flag:'wx'});}
process.disconnect();`, { mode: 0o600 });
  const parent = spawn(process.execPath, ['--max-old-space-size=64', fileURLToPath(pathToFileURL(parentEntry))],
    { detached: true, env: {}, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
  const owned = { pid: 0, helper: undefined as number | undefined }; // typecast: Test-owned PID observation, never a runtime selector.
  parent.on('message', value => {
    if (!value || typeof value !== 'object' || Reflect.get(value, 'kind') !== 'owned-parser') return;
    const pid: unknown = Reflect.get(value, 'pid');
    if (typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 1 && pid !== process.pid && owned.pid === 0) {
      owned.pid = pid; additionalOwnedGroups.push(owned);
    }
  });
  const closed = once(parent, 'close');
  const ready = async () => {
    await vi.waitFor(async () => {
      expect(owned.pid).toBeGreaterThan(1);
      const parsed: unknown = JSON.parse(await readFile(recordPath, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Reflect.get(parsed, 'pid') !== owned.pid) throw new Error('INVALID_OWNED_GROUP');
      const helper: unknown = Reflect.get(parsed, 'helper');
      if (typeof helper !== 'number' || !Number.isSafeInteger(helper) || helper <= 1 || helper === process.pid || helper === owned.pid) throw new Error('INVALID_OWNED_HELPER');
      owned.helper = helper;
    }, { timeout: 5000, interval: 25 });
  };
  const settled = async () => {
    await vi.waitFor(() => {
      expect(owned.pid).toBeGreaterThan(1); expect(absent(owned.pid)).toBe(true); expect(absent(-owned.pid)).toBe(true);
      if (owned.helper !== undefined) expect(absent(owned.helper)).toBe(true);
    }, { timeout: 5000, interval: 25 });
  };
  return { parent, closed, owned, ready, settled, outcomePath };
}

it.runIf(available)('retires a blocked real parser-group fixture and helper when its owning parent is killed', async () => {
  const f = await blockedGroupFixture();
  try {
    await f.ready(); const killedAt = performance.now();
    f.parent.kill('SIGKILL'); await f.closed; await f.settled();
    console.info(JSON.stringify({ benchmark: 'blocked-main-parent-kill-watchdog', orphanRetiredMs: performance.now() - killedAt,
      parentPid: f.parent.pid, parserPid: f.owned.pid, helperPid: f.owned.helper,
      ownGroupAbsent: true, helperAbsent: true, actualCanonicalParserInThisCase: false, actualCanonicalWatchdog: true }));
  } finally {
    // Known fixture parent only. Closing it also closes the child's lifetime
    // pipe. Do not delete fixture/PID evidence while a group is uncertain.
    if (f.parent.exitCode === null && f.parent.signalCode === null) f.parent.kill('SIGKILL');
    await f.closed; await f.settled();
  }
}, 20_000);

it.runIf(available)('enforces its own deadline while the parser main thread is blocked and the parent stays alive', async () => {
  const f = await blockedGroupFixture(2000), began = performance.now();
  try {
    await f.ready();
    await vi.waitFor(() => expect(f.parent.exitCode).toBe(0), { timeout: 7000, interval: 25 });
    await f.closed; await f.settled();
    expect(JSON.parse(await readFile(f.outcomePath, 'utf8'))).toEqual({ code: 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_EXITED' });
    console.info(JSON.stringify({ benchmark: 'blocked-main-self-deadline-watchdog', totalMs: performance.now() - began,
      parentPid: f.parent.pid, parserPid: f.owned.pid, helperPid: f.owned.helper,
      ownGroupAbsent: true, helperAbsent: true, actualCanonicalParserInThisCase: false, actualCanonicalWatchdog: true }));
  } finally {
    if (f.parent.exitCode === null && f.parent.signalCode === null) f.parent.kill('SIGKILL');
    await f.closed; await f.settled();
  }
}, 20_000);
