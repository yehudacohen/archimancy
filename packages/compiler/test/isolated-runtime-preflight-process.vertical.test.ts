import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { expect, it } from 'vitest';
import { localRuntimePreflightBinding, PREFLIGHT_PROTOCOL_VERSION, readLocalRuntimePreflightProcessRequest, runIsolatedLocalRuntimePreflight,
  snapshotLocalRuntimePreflightInput } from '../src/pipeline/local-runtime-preflight-process.js';

const exec = promisify(execFile);
const available = process.release.name === 'node' && process.versions.bun === undefined
  && Number(process.versions.node.split('.')[0]) >= 22 && ['darwin', 'linux'].includes(process.platform);
// Supplier fixture for process/IPC/lifetime control only. Parent-owned actual
// entry regressions exercise the preserved parser semantics independently.
const entrySource = `import {readFileSync,appendFileSync} from 'node:fs';
import {dirname,join} from 'node:path'; import {createHash} from 'node:crypto';
import {spawn} from 'node:child_process'; import {Script} from 'node:vm'; import {getHeapStatistics} from 'node:v8';
let request,helper;const record=event=>appendFileSync(join(dirname(request.input.source),'events.jsonl'),JSON.stringify({event,pid:process.pid,...(helper?{helper:helper.pid}:{})})+'\\n');
process.once('exit',()=>{if(request)record('end');});
const finish=()=>process.exit(0);
process.on('SIGTERM',()=>{if(helper){helper.once('close',finish);helper.kill('SIGKILL');}else finish();});
process.once('message',value=>{request=value;record('start');
 const reply={apiVersion:request.apiVersion,nonce:request.nonce,binding:request.binding,ok:true};
 const body=readFileSync(request.input.source);if('sha256:'+createHash('sha256').update(body).digest('hex')!==request.input.digest){process.send({...reply,ok:false,code:'LOCAL_RUNTIME_ENTRYPOINT_CHANGED'});return;}
 new Script(body.toString('utf8')); // compile only, never run or import source
 switch(request.input.workload){
 case 'loop': while(true){};
 case 'late':setTimeout(()=>process.send(reply),1200);return;
 case 'malformed':process.send({...reply,source:'RAW_PRIVATE_SOURCE'});return;
 case 'wrong-binding':process.send({...reply,binding:'sha256:'+'0'.repeat(64)});return;
 case 'wrong-nonce':process.send({...reply,nonce:'0'.repeat(64)});return;
 case 'bad-code':process.send({...reply,ok:false,code:'RAW_PRIVATE_SOURCE'});return;
 case 'exit':process.exit(137);
 case 'refusal':process.send({...reply,ok:false,code:'LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED',specifier:'@neutral/bad?import'});return;
 case 'policy':if(process.env.NODE_OPTIONS||process.env.NODE_PATH||process.execArgv.length!==1||process.execArgv[0]!=='--max-old-space-size=64'||getHeapStatistics().heap_size_limit>256*1024*1024){process.send({...reply,ok:false,code:'LOCAL_RUNTIME_ENTRYPOINT_INVALID'});return;}break;
 case 'helper':helper=spawn(process.execPath,['--max-old-space-size=32','-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{env:{},stdio:'ignore'});helper.once('spawn',()=>{record('helper');process.send(reply);});return;
 case 'hold':setTimeout(()=>process.send(reply),100);return;
 }
 process.send(reply);
});`;

async function fixture(mode = 'success') {
  const root = await mkdtemp(join(tmpdir(), 'neutral-preflight-process-'));
  const entry = join(root, 'entry.mjs'), source = join(root, 'input.mjs'), marker = join(root, 'must-not-execute');
  const body = `globalThis.marker = 1; throw new Error('MUST_NOT_EXECUTE');`;
  await writeFile(entry, entrySource); await writeFile(source, body);
  const input = { workload: mode, source, digest: `sha256:${createHash('sha256').update(body).digest('hex')}` };
  const events = async (): Promise<readonly { readonly event: string; readonly pid: number; readonly helper?: number }[]> =>
    (await readFile(join(root, 'events.jsonl'), 'utf8')).trim().split('\n').map(value => JSON.parse(value));
  return { root, input, source, marker, entry: pathToFileURL(entry), events,
    run: (timeoutMs = 2000) => runIsolatedLocalRuntimePreflight(input, { timeoutMs, heapMiB: 64 }, pathToFileURL(entry)),
    cleanup: () => rm(root, { recursive: true, force: true }) };
}
function absent(pid: number) {
  try { process.kill(pid, 0); return false; }
  catch (cause) { return cause !== null && typeof cause === 'object' && Reflect.get(cause, 'code') === 'ESRCH'; }
}

it.runIf(available)('joins a real private process after success without executing or changing source', async () => {
  const f = await fixture();
  try { const before = await readFile(f.source); await expect(f.run()).resolves.toBeUndefined();
    expect(await readFile(f.source)).toEqual(before);
    await expect(readFile(f.marker)).rejects.toMatchObject({ code: 'ENOENT' });
    const [started] = await f.events(); if (!started) throw new Error('Missing real child');
    expect(absent(started.pid)).toBe(true); }
  finally { await f.cleanup(); }
});

it.runIf(available)('bounds a synchronous loop and keeps the parent responsive through owned group retirement', async () => {
  const f = await fixture('loop'); let ticks = 0;
  const timer = setInterval(() => { ticks++; }, 20);
  try { await expect(f.run(500)).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_TIMEOUT' });
    expect(ticks).toBeGreaterThan(5); const [started] = await f.events(); if (!started) throw new Error('Missing loop process');
    expect(absent(started.pid)).toBe(true); }
  finally { clearInterval(timer); await f.cleanup(); }
});

it.runIf(available)('retires and joins a real helper in the private parser process group', async () => {
  const f = await fixture('helper');
  try { await expect(f.run()).resolves.toBeUndefined();
    const child = (await f.events()).find(value => value.event === 'helper');
    if (!child?.helper) throw new Error('Missing actual helper PID');
    expect(absent(child.pid)).toBe(true); expect(absent(child.helper)).toBe(true); }
  finally { await f.cleanup(); }
});

it.runIf(available).each(['malformed', 'wrong-binding', 'wrong-nonce', 'bad-code'])('refuses %s without returning raw child output', async mode => {
  const f = await fixture(mode);
  try { let caught: unknown; try { await f.run(); } catch (cause) { caught = cause; }
    expect(caught).toMatchObject({ code: 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_PROTOCOL_INVALID' });
    expect(String(caught)).not.toContain('RAW_PRIVATE_SOURCE'); expect(String(caught)).not.toContain(f.root);
    const [started] = await f.events(); if (!started) throw new Error('Missing invalid reply process'); expect(absent(started.pid)).toBe(true); }
  finally { await f.cleanup(); }
});

it.runIf(available)('refuses a late reply and only releases after actual child close and group absence', async () => {
  const f = await fixture('late');
  try { await expect(f.run(500)).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_TIMEOUT' });
    const [started] = await f.events(); if (!started) throw new Error('Missing late process'); expect(absent(started.pid)).toBe(true); }
  finally { await f.cleanup(); }
});

it.runIf(available)('refuses a queued valid reply after the monotonic deadline even when the parent timer is delayed', async () => {
  const f = await fixture('hold');
  try {
    const result = f.run(500).then(() => undefined, cause => cause);
    const startDeadline = performance.now() + 300;
    for (;;) {
      try { if ((await f.events()).some(value => value.event === 'start')) break; } catch { /* Child has not recorded start yet. */ }
      if (performance.now() >= startDeadline) throw new Error('Neutral child did not start before the deadline control');
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    const blockedUntil = performance.now() + 650;
    while (performance.now() < blockedUntil) { /* Fixed neutral parent-loop delay; child code remains independent. */ }
    expect(await result).toMatchObject({ code: 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_TIMEOUT' });
    const [started] = await f.events(); if (!started) throw new Error('Missing queued reply process');
    expect(absent(started.pid)).toBe(true);
  } finally { await f.cleanup(); }
});

it.runIf(available)('serializes real member processes and resets the process before the next member starts', async () => {
  const f = await fixture('hold');
  try { await Promise.all([f.run(), f.run()]); const events = await f.events();
    expect(events.map(value => value.event)).toEqual(['start', 'end', 'start', 'end']);
    expect(events[0]?.pid).not.toBe(events[2]?.pid); for (const event of events) expect(absent(event.pid)).toBe(true); }
  finally { await f.cleanup(); }
});

it.runIf(available)('expires a queued member without launching it or releasing an occupied slot', async () => {
  const f = await fixture('hold');
  try {
    const held = f.run();
    await expect(f.run(25)).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_TIMEOUT' });
    await held;
    expect((await f.events()).filter(value => value.event === 'start')).toHaveLength(1);
    await expect(f.run()).resolves.toBeUndefined();
    expect((await f.events()).map(value => value.event)).toEqual(['start', 'end', 'start', 'end']);
  } finally { await f.cleanup(); }
});

it.runIf(available)('preserves safe refusal metadata and bounded exit status without inferring OOM', async () => {
  const refused = await fixture('refusal'), exited = await fixture('exit');
  try { let caught: unknown; try { await refused.run(); } catch (cause) { caught = cause; }
    expect(caught).toMatchObject({ code: 'LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED' });
    expect(Object.getOwnPropertyDescriptor(Object(caught), 'specifier')?.value).toBe('@neutral/bad?import');
    expect(JSON.stringify(caught)).not.toContain('specifier');
    await expect(exited.run()).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_EXITED', exitCode: 137, signal: null }); }
  finally { await refused.cleanup(); await exited.cleanup(); }
});

it.runIf(available)('enforces its own heap and environment despite a larger real parent heap and loader flags', async () => {
  const f = await fixture('policy');
  const parent = join(f.root, 'parent.mjs');
  // Plain Node tests the canonical supplier module and its policy dependency;
  // build:packages is required before this real-parent regression.
  const implementation = new URL('../dist/pipeline/local-runtime-preflight-process.js', import.meta.url);
  await writeFile(parent, `import {runIsolatedLocalRuntimePreflight} from ${JSON.stringify(implementation.href)};
await runIsolatedLocalRuntimePreflight(${JSON.stringify(f.input)},{timeoutMs:3000,heapMiB:64},new URL(${JSON.stringify(f.entry.href)}));console.log('bounded-private-parent-pass');`);
  try { const result = await exec(process.execPath, ['--experimental-strip-types', '--max-old-space-size=8192', parent],
    { env: { PATH: process.env.PATH ?? '', NODE_OPTIONS: '--max-old-space-size=8192', NODE_PATH: '/neutral/forbidden-loader' }, timeout: 10_000, maxBuffer: 16_384 });
    expect(result.stdout.trim()).toBe('bounded-private-parent-pass'); }
  finally { await f.cleanup(); }
});

it('binds source descriptors and rejects non-data external-file arrays without invoking getters', async () => {
  const input = { workload: 'neutral', source: '/neutral/source.mjs', digest: `sha256:${'a'.repeat(64)}`, allowedExternalFiles: ['/neutral/external.mjs'] };
  const snapshot = snapshotLocalRuntimePreflightInput(input), binding = localRuntimePreflightBinding(snapshot);
  const request = { apiVersion: PREFLIGHT_PROTOCOL_VERSION, nonce: 'b'.repeat(64), binding, input: snapshot };
  expect(readLocalRuntimePreflightProcessRequest(request)?.binding).toBe(binding);
  for (const changed of [{ source: '/neutral/other.mjs' }, { digest: `sha256:${'c'.repeat(64)}` }, { moduleFormat: 'commonjs' }])
    expect(readLocalRuntimePreflightProcessRequest({ ...request, input: { ...snapshot, ...changed } })).toBeUndefined();
  let getters = 0; const accessor: string[] = [];
  Object.defineProperty(accessor, '0', { enumerable: true, get() { getters++; throw new Error('MUST_NOT_READ'); } });
  const hole = Array<string>(1);
  for (const allowedExternalFiles of [accessor, hole]) expect(() => snapshotLocalRuntimePreflightInput({ ...input, allowedExternalFiles })).toThrow('INPUT_INVALID');
  expect(getters).toBe(0);
});
