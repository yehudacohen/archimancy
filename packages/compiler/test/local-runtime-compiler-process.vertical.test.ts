// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { type SpawnOptions, spawn } from 'node:child_process';
import {assertInjectedCompilerGateClaim} from './fixtures/local-dev-compiler-neutral-claim.js';
import { assertNeutralCompilerChildrenJoined, type NeutralCompilerChildCustody } from './fixtures/local-runtime-compiler-fixture-custody.js';
import { createHash } from 'node:crypto';
import { compileLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { type ApplicationRuntimeArtifact, applicationRuntimeArtifactId } from '@archimancy/deployment-contract';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { emitGeneratedApplicationContainer } from '../src/application-containers/index.js';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { assertLocalRuntimeCompilerGenerationCompletion, isIssuedLocalRuntimeCompilerEmissionResult, localRuntimeCompilerGenerationCompletion, localRuntimeCompilerEmissionInput, runIsolatedLocalRuntimeCompiler, snapshotLocalRuntimeCompilerEmissionResult } from '../src/pipeline/local-runtime-compiler-process.js';

import { allocateLocalRuntimeGeneration, assertCompletedLocalRuntimeGenerationDirectoryCurrent, completeAllocatedLocalRuntimeGeneration } from '../src/pipeline/local-runtime-generation-directory.js';
import { assertCompletedLocalRuntimeGenerationInventoryCurrent, captureCompletedLocalRuntimeGenerationInventory } from '../src/pipeline/local-runtime-generation-inventory.js';
import { assertLocalRuntimeOutputReuseCurrent, createLocalRuntimeOutputReuseLifetime } from '../src/pipeline/local-runtime-output-reuse.js';

const facade = vi.hoisted(() => {
  const children: NeutralCompilerChildCustody[] = [];
  return { entry: undefined as string | undefined, args: [] as string[][], options: [] as SpawnOptions[], children };
}); // typecast: Test-only spawn facade redirects the fixed supplier entry; there is no production entry URL seam.
vi.mock('node:child_process', async importOriginal => {
  const original = await importOriginal<typeof import('node:child_process')>();
  return { ...original, spawn: (...args: Parameters<typeof spawn>) => {
    const [executable, argv, options] = args;
    if (!Array.isArray(argv) || !facade.entry) throw new Error('MISSING_NEUTRAL_SUPPLIER_FIXTURE');
    assertInjectedCompilerGateClaim(process.env.ARCHIMANCY_LOCAL_COMPILER_GATE_CLAIM_FILE,process.env.ARCHIMANCY_LOCAL_COMPILER_GATE_STATE_FILE);
    facade.args.push([...argv]); facade.options.push(options ?? {});
    const child = original.spawn(executable, [argv[0] ?? '', facade.entry], options);
    // Retain the created identity before any later fixture/receipt operation.
    const custody = { pid: child.pid, closed: false };
    facade.children.push(custody);
    child.once('close', () => { custody.closed = true; });
    return child;
  } };
});
afterEach(() => { facade.entry = undefined; facade.args.length = 0; facade.options.length = 0; facade.children = []; });
// Real neutral processes/helpers: enable only in the canonical claimed lifecycle
// campaign. The ordinary source gate must not silently launch this suite.
const available = process.env.ARCHIMANCY_LOCAL_COMPILER_PROCESS_GATE === '1' && process.release.name === 'node' && process.versions.bun === undefined && Number(process.versions.node.split('.')[0]) >= 22 && ['darwin', 'linux'].includes(process.platform);
const fixtureSource = `import {appendFileSync} from 'node:fs';import{join}from'node:path';import{spawn}from'node:child_process';
let request,helper;const record=event=>appendFileSync(join(request.input.outDir,'events.jsonl'),JSON.stringify({event,pid:process.pid,...(helper?{helper:helper.pid}:{})})+'\\n');
process.once('exit',()=>{if(request)record('end')});process.on('SIGTERM',()=>{if(helper){helper.once('close',()=>process.exit(0));helper.kill('SIGKILL')}else process.exit(0)});
process.once('message',value=>{request=value;record('start');const base={apiVersion:request.apiVersion,nonce:request.nonce,binding:request.binding};
 const reply={...base,kind:'result',ok:true,result:{manifestJsonPath:join(request.input.outDir,'typekro','typekro-composition.json'),manifestDigest:'sha256:'+'a'.repeat(64),consumedWeb:false,privateConfigurationFiles:[],privateCredentialRegistrations:[],capturedHostMembers:[]}};
 switch(request.input.profile){case'heap':{const retained=[];for(;;)retained.push(new Array(10000).fill('neutral-kept'));}case'loop':while(true){};case'late':setTimeout(()=>process.send(reply),1200);return;
 case'malformed':process.send({...reply,rawSource:'PRIVATE_SOURCE_BYTES'});return;case'nonce':process.send({...reply,nonce:'0'.repeat(64)});return;
 case'binding':process.send({...reply,binding:'sha256:'+'0'.repeat(64)});return;case'exit':process.exit(137);
 case'startup-exit':process.send({apiVersion:'archimancy.localDevQueryProcess/v1alpha1',kind:'startup',nonce:request.nonce,binding:request.binding,phase:'cold-watchdog-handoff'},()=>process.exit(137));return;
 case'policy':if(process.env.NODE_OPTIONS||process.env.NODE_PATH||process.execArgv.length!==1||process.execArgv[0]!=='--max-old-space-size=64'){process.send({...base,kind:'result',ok:false,code:'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED'});return;}break;
 case'execution-files':process.send({...base,kind:'result',ok:false,code:'LOCAL_RUNTIME_EXECUTION_FILES_INVALID',executionFilesFailure:'LOCAL_RUNTIME_EXECUTION_FILES_INVALID: family=reactive index=9 stage=post-policy check=file-absent kind=source-map'});return;
 case'emission-failure':process.send({...base,kind:'result',ok:false,code:'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED',emissionFailure:{phase:'emit-reactive',category:'unknown',check:'unknown'}});return;
 case'progress':process.send({...base,kind:'observation',observation:{kind:'bundling',outputPathDigest:'sha256:'+'a'.repeat(64),index:0,entryCount:2,durationMs:1}});break;
 case'helper':helper=spawn(process.execPath,['-e',"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],{env:{},stdio:'ignore'});helper.once('spawn',()=>{record('helper');process.send(reply)});return;
 case'hold':setTimeout(()=>process.send(reply),150);return;}
 process.send(reply);});`;
async function fixture(mode = 'success', allocatedOutput?: string) {
  assertInjectedCompilerGateClaim(process.env.ARCHIMANCY_LOCAL_COMPILER_GATE_CLAIM_FILE,process.env.ARCHIMANCY_LOCAL_COMPILER_GATE_STATE_FILE);
  const children: NeutralCompilerChildCustody[] = [];
  facade.children = children;
  const root = await mkdtemp(join(tmpdir(), 'neutral-compiler-process-')), outDir = allocatedOutput ?? join(root, 'output'), entry = join(root, 'supplier.mjs'), source = join(root, 'application.mjs');
  if (allocatedOutput === undefined) await mkdir(outDir); await writeFile(entry, fixtureSource); await writeFile(source, "throw new Error('APPLICATION_MUST_NOT_EXECUTE');"); facade.entry = entry;
  const hash = createHash('sha256').update('neutral').digest('hex'), input = { entrypoint: source, compositionName: 'composition', profile: mode, outDir,
    sourceBundleDigest: hash, graphDigest: hash, sourcePlanDigest: hash, requirementsDigest: hash, expectedRuntimeSourceIdentity: hash, retainedOutputBudgetBytes: 700 * 1024 * 1024,
    configurationEnvironment: {}, privateConfiguration: [], privateCredentialMetadata: [] };
  const events = async (): Promise<readonly { event: string; pid: number; helper?: number }[]> => (await readFile(join(outDir, 'events.jsonl'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
  return { input, source, events, run: (timeoutMs = 3000, onObservation?: Parameters<typeof runIsolatedLocalRuntimeCompiler>[2]) => runIsolatedLocalRuntimeCompiler(input, { heapMiB: 64, timeoutMs }, onObservation), cleanup: async () => {
    // An unexpected retirement failure keeps the exact fixture/evidence. This
    // is read-only custody checking, never an additional signal or retry.
    assertNeutralCompilerChildrenJoined(children, process.pid, absent);
    await rm(root, { recursive: true, force: true });
  } };
}
function absent(pid: number): boolean {
  try { process.kill(pid, 0); return false; } catch (cause) { return !!cause && typeof cause === 'object' && Reflect.get(cause, 'code') === 'ESRCH'; }
}

it.runIf(available)('uses the canonical supplier entry and returns a nominal token only after actual child close and group absence', async () => {
  const f = await fixture(); try { const before = await readFile(f.source), result = await f.run();
    expect(isIssuedLocalRuntimeCompilerEmissionResult(result)).toBe(true); expect(isIssuedLocalRuntimeCompilerEmissionResult({ ...result })).toBe(false);
    expect(facade.args[0]?.[0]).toBe('--max-old-space-size=64'); expect(facade.args[0]?.[1]).toMatch(/\/pipeline\/local-runtime-compiler-entry\.js$/);
    expect(facade.options[0]).toMatchObject({ detached: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    expect(await readFile(f.source)).toEqual(before); const events = await f.events(); expect(events.map(value => value.event)).toEqual(['start', 'end']);
    expect(absent(events[0]?.pid ?? -1)).toBe(true);
  } finally { await f.cleanup(); }
});

it.runIf(available)('binds a generation completion to the original directory only after real compiler retirement', async () => {
  const f = await fixture('hold');
  const original = f.input.outDir;
  try {
    Object.assign(f.input.configurationEnvironment, { NEUTRAL_BASELINE_LABEL: 'before' });
    const pending = f.run();
    Object.assign(f.input.configurationEnvironment, { NEUTRAL_BASELINE_LABEL: 'after' });
    // Input is already snapshotted before the first await. Mutation cannot
    // redirect the parent-issued receipt to a later selected path.
    f.input.outDir = join(original, 'different-later-directory');
    const result = await pending;
    const receipt = localRuntimeCompilerGenerationCompletion(result), input = localRuntimeCompilerEmissionInput(result);
    expect(input.outDir).toBe(original); expect(input.configurationEnvironment.NEUTRAL_BASELINE_LABEL).toBe('before');
    expect(Object.isFrozen(input)).toBe(true); expect(Object.isFrozen(input.configurationEnvironment)).toBe(true);
    expect(localRuntimeCompilerEmissionInput(result)).toBe(input);
    expect(() => localRuntimeCompilerEmissionInput({ ...result })).toThrow('LOCAL_RUNTIME_GENERATION_COMPLETION_UNISSUED');
    expect(receipt).toEqual({ directory: original }); expect(Object.isFrozen(receipt)).toBe(true);
    expect(localRuntimeCompilerGenerationCompletion(result)).toBe(receipt);
    expect(() => assertLocalRuntimeCompilerGenerationCompletion(receipt, original)).not.toThrow();
    expect(() => assertLocalRuntimeCompilerGenerationCompletion(receipt, f.input.outDir)).toThrow('LOCAL_RUNTIME_GENERATION_COMPLETION_UNISSUED');
    expect(() => assertLocalRuntimeCompilerGenerationCompletion({ ...receipt }, original)).toThrow('LOCAL_RUNTIME_GENERATION_COMPLETION_UNISSUED');
    expect(() => localRuntimeCompilerGenerationCompletion({ ...result })).toThrow('LOCAL_RUNTIME_GENERATION_COMPLETION_UNISSUED');
    const decoded = snapshotLocalRuntimeCompilerEmissionResult(JSON.parse(JSON.stringify(result)));
    expect(() => localRuntimeCompilerGenerationCompletion(decoded)).toThrow('LOCAL_RUNTIME_GENERATION_COMPLETION_UNISSUED');
    const events = await f.events(); expect(events.map(event => event.event)).toEqual(['start', 'end']);
    const child = events[0]; if (!child) throw new Error('MISSING_NEUTRAL_CHILD');
    expect(absent(child.pid)).toBe(true);
  } finally { await f.cleanup(); }
});

it.runIf(available)('completes only the exact prospective allocation after real joined compiler emission', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-compiler-allocated-')));
  const allocation = await allocateLocalRuntimeGeneration(root, 'a'.repeat(64));
  const f = await fixture('success', allocation.directory);
  try {
    const writer = localRuntimeCompilerGenerationCompletion(await f.run());
    const [first, repeated] = await Promise.all([
      completeAllocatedLocalRuntimeGeneration(allocation, writer), completeAllocatedLocalRuntimeGeneration(allocation, writer),
    ]);
    expect(repeated).toBe(first); expect(first.directory).toBe(allocation.directory);
    await expect(assertCompletedLocalRuntimeGenerationDirectoryCurrent(first)).resolves.toBeUndefined();
    const inventory = await captureCompletedLocalRuntimeGenerationInventory(first, { maximumEntries: 16, maximumBytes: 65536, maximumDepth: 4 });
    await expect(assertCompletedLocalRuntimeGenerationInventoryCurrent(inventory)).resolves.toBeUndefined();
    await expect(assertCompletedLocalRuntimeGenerationInventoryCurrent({ ...inventory })).rejects.toThrow('INVENTORY_UNISSUED');
    await expect(assertCompletedLocalRuntimeGenerationDirectoryCurrent({ ...first })).rejects.toThrow('DIRECTORY_INVALID');
    await expect(completeAllocatedLocalRuntimeGeneration({ ...allocation }, writer)).rejects.toThrow('DIRECTORY_INVALID');
    const other = await allocateLocalRuntimeGeneration(root, 'b'.repeat(64));
    await expect(completeAllocatedLocalRuntimeGeneration(other, writer)).rejects.toThrow('COMPLETION_UNISSUED');
    const nextWriter = localRuntimeCompilerGenerationCompletion(await f.run());
    await expect(assertCompletedLocalRuntimeGenerationInventoryCurrent(inventory)).rejects.toThrow('INVENTORY_CHANGED');
    await expect(completeAllocatedLocalRuntimeGeneration(allocation, nextWriter)).rejects.toThrow('DIRECTORY_INVALID');
    for (const event of (await f.events()).filter(value => value.event === 'start')) expect(absent(event.pid)).toBe(true);
  } finally { await f.cleanup(); await rm(root, { recursive: true, force: true }); }
});

it.runIf(available)('pins only original joined bytes under the existing issuer lock and invalidates pins at joined owner close', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-compiler-retained-')));
  const owner = await createLocalRuntimeOutputReuseLifetime(join(root, 'placements'), 'eligible-http-and-query', {
    maximumGenerations: 2, maximumStoredBytes: 131072, maximumPins: 2,
    inventory: { maximumEntries: 16, maximumBytes: 65536, maximumDepth: 4 },
  });
  const store = owner.generations; if (!store) throw new Error('MISSING_NEUTRAL_RETENTION');
  const allocation = await store.allocate('a'.repeat(64)), f = await fixture('success', allocation.directory);
  try {
    const writer = localRuntimeCompilerGenerationCompletion(await f.run());
    const first = await store.complete(allocation, writer);
    expect(await store.complete(allocation, writer)).toBe(first);
    await expect(store.complete({ ...allocation }, writer)).rejects.toThrow('RETENTION_UNISSUED');
    await expect(store.pin({ ...first })).rejects.toThrow('RETENTION_UNISSUED');
    const a = await store.pin(first), b = await store.pin(first);
    await a.assertCurrent(); await b.assertCurrent();
    await expect(store.pin(first)).rejects.toThrow('RETENTION_BUDGET_EXCEEDED');
    a.release(); a.release(); await expect(a.assertCurrent()).rejects.toThrow('RETENTION_UNISSUED');
    const c = await store.pin(first); await c.assertCurrent();
    const saved = await readFile(join(allocation.directory, 'events.jsonl'));
    await writeFile(join(allocation.directory, 'events.jsonl'), Buffer.alloc(saved.length, 65));
    await expect(b.assertCurrent()).rejects.toThrow('INVENTORY_CHANGED');
    await owner.close(); await expect(c.assertCurrent()).rejects.toThrow('RETENTION_UNISSUED');
    expect(await readFile(join(allocation.directory, 'events.jsonl'))).toEqual(Buffer.alloc(saved.length, 65));
    for (const event of saved.toString().trim().split('\n').map(line => JSON.parse(line))) {
      if (event.event === 'start') expect(absent(event.pid)).toBe(true);
    }
  } finally { await owner.close(); await f.cleanup(); await rm(root, { recursive: true, force: true }); }
});

it.runIf(available)('binds genuine workload currentness to its original joined generation even when placement is unsupported', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-compiler-generation-bind-')));
  const owner = await createLocalRuntimeOutputReuseLifetime(join(root, 'placements'), 'eligible-http-and-query', {
    maximumGenerations: 2, maximumStoredBytes: 131072, maximumPins: 4,
    inventory: { maximumEntries: 32, maximumBytes: 65536, maximumDepth: 4 },
  });
  const storage = owner.generations; if (!storage) throw new Error('MISSING_NEUTRAL_RETENTION');
  const allocation = await storage.allocate('a'.repeat(64));
  const source = join(allocation.directory, 'runtime.mjs'), text = 'export const location=import.meta.url;';
  await writeFile(source, text, { mode: 0o600 });
  const digest = `sha256:${createHash('sha256').update(text).digest('hex')}` as const; // typecast: Fixed sha256 discriminator from the real source bytes.
  const container = await emitGeneratedApplicationContainer({ graphName: 'neutral-generation', workloadName: 'alpha', role: 'http',
    artifactDir: allocation.directory, sourcePath: source, sourceDigest: digest, entrypoint: '/app/runtime.mjs',
    baseImage: `node:22-alpine@sha256:${'a'.repeat(64)}` });
  if (!/^sha256:[a-f0-9]{64}$/u.test(container.sourceDigest)) throw new Error('NEUTRAL_CONTAINER_IDENTITY_MISSING');
  // typecast: Real emitter's checked sha256 string is the contract discriminator.
  const artifact: ApplicationRuntimeArtifact = { nodeId: 'server.alpha', name: 'alpha', role: 'http', source, digest,
    container: { ...container, sourceDigest: container.sourceDigest as `sha256:${string}` }, executionNodeIds: ['server.alpha'],
    databaseConsumerNodeIds: [], readiness: { path: '/ready', port: 8080 } };
  const fixtureInput = localRuntimeWorkloadFixture(undefined, undefined, { httpServices: true });
  const lower = (artifacts: readonly ApplicationRuntimeArtifact[]) => compileLocalRuntimeWorkloadContributions({ ...fixtureInput,
    artifacts, cwd: allocation.directory, ports: artifacts.map(value => ({ artifactId: applicationRuntimeArtifactId(value), port: 24390 })) });
  const f = await fixture('success', allocation.directory);
  try {
    const writer = localRuntimeCompilerGenerationCompletion(await f.run());
    const generation = await storage.complete(allocation, writer);
    const prepared = await owner.prepare([artifact], lower([artifact]), undefined, generation);
    expect(prepared.artifacts[0]?.source).toBe(source); expect(prepared.launchIdentities).toEqual([undefined]);
    const workloads = lower(prepared.artifacts); owner.bind(workloads, prepared);
    await assertLocalRuntimeOutputReuseCurrent(workloads);
    const changed = { ...artifact, digest: `sha256:${'b'.repeat(64)}` as const }; // typecast: Fixed malformed correspondence fixture.
    expect(() => owner.bind(lower([changed]), prepared)).toThrow('OUTPUT_REUSE_UNISSUED');
    const outside = { ...artifact, source: join(root, 'outside.mjs') };
    await expect(owner.prepare([outside], lower([outside]), undefined, generation)).rejects.toThrow('GENERATION_MISMATCH');
    await writeFile(join(allocation.directory, 'extra-asset'), 'changed', { mode: 0o600 });
    await expect(assertLocalRuntimeOutputReuseCurrent(workloads)).rejects.toThrow('INVENTORY_CHANGED');
    await owner.close(); await expect(assertLocalRuntimeOutputReuseCurrent(workloads)).rejects.toThrow('RETENTION_UNISSUED');
  } finally { await owner.close(); await f.cleanup(); await rm(root, { recursive: true, force: true }); }
});

it.runIf(available)('owns and joins a real helper in the compiler process group', async () => {
  const f = await fixture('helper'); try { await f.run(); const child = (await f.events()).find(event => event.event === 'helper');
    if (!child?.helper) throw new Error('MISSING_NEUTRAL_HELPER'); expect(absent(child.pid)).toBe(true); expect(absent(child.helper)).toBe(true);
  } finally { await f.cleanup(); }
});

it.runIf(available).each(['malformed', 'nonce', 'binding'])('refuses %s replies, leaks no raw child data and joins the process', async mode => {
  const f = await fixture(mode); try { let caught: unknown; try { await f.run(); } catch (cause) { caught = cause; }
    expect(caught).toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID' }); expect(String(caught)).not.toContain('PRIVATE_SOURCE_BYTES');
    const start = (await f.events())[0]; if (!start) throw new Error('MISSING_NEUTRAL_CHILD'); expect(absent(start.pid)).toBe(true);
  } finally { await f.cleanup(); }
});

it.runIf(available).each(['loop', 'late'])('bounds %s within its deadline while keeping the parent responsive', async mode => {
  const f = await fixture(mode); let ticks = 0; const timer = setInterval(() => { ticks++; }, 20);
  try { await expect(f.run(500)).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_TIMEOUT' }); expect(ticks).toBeGreaterThan(5);
    const start = (await f.events())[0]; if (!start) throw new Error('MISSING_NEUTRAL_CHILD'); expect(absent(start.pid)).toBe(true);
  } finally { clearInterval(timer); await f.cleanup(); }
});

it.runIf(available)('includes queued time in the deadline and never launches an expired queued job', async () => {
  const f = await fixture('hold'); try { const first = f.run(); await expect(f.run(20)).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_TIMEOUT' }); await first;
    expect((await f.events()).map(event => event.event)).toEqual(['start', 'end']); await Promise.all([f.run(), f.run()]);
    const events = await f.events(); expect(events.map(event => event.event)).toEqual(['start', 'end', 'start', 'end', 'start', 'end']);
    expect(new Set(events.filter(event => event.event === 'start').map(event => event.pid)).size).toBe(3);
  } finally { await f.cleanup(); }
});

it.runIf(available)('rejects a queued reply after a blocked parent passes its monotonic deadline', async () => {
  const f = await fixture('hold'); try { const outcome = f.run(500).then(() => undefined, cause => cause);
    await vi.waitFor(async () => expect((await f.events())[0]?.event).toBe('start'), { timeout: 350, interval: 5 });
    const until = performance.now() + 650; while (performance.now() < until) { /* Controlled neutral parent stall; no application executes. */ }
    expect(await outcome).toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_TIMEOUT' }); const start = (await f.events())[0];
    if (!start) throw new Error('MISSING_NEUTRAL_CHILD'); expect(absent(start.pid)).toBe(true);
  } finally { await f.cleanup(); }
});

it.runIf(available)('does not inherit parent loader flags or environment and suppresses observer failures', async () => {
  const f = await fixture('policy'), priorOptions = process.env.NODE_OPTIONS, priorPath = process.env.NODE_PATH, argv = [...process.execArgv];
  try { process.env.NODE_OPTIONS = '--max-old-space-size=8192'; process.env.NODE_PATH = '/neutral/forbidden-loader'; process.execArgv.push('--neutral-parent-flag');
    await f.run(); expect(facade.options[0]?.env).not.toHaveProperty('NODE_OPTIONS'); expect(facade.options[0]?.env).not.toHaveProperty('NODE_PATH'); expect(facade.options[0]?.env).toHaveProperty('GOMEMLIMIT', String(64 * 1024 * 1024));
    const progress = { ...f.input, profile: 'progress' }, callback = vi.fn(() => Promise.reject(new Error('PRIVATE_DIAGNOSTIC_CALLBACK')));
    const emitted = await runIsolatedLocalRuntimeCompiler(progress, { heapMiB: 64, timeoutMs: 3000 }, callback);
    expect(isIssuedLocalRuntimeCompilerEmissionResult(emitted)).toBe(true); expect(callback).toHaveBeenCalledWith({ kind: 'bundling', outputPathDigest: `sha256:${'a'.repeat(64)}`, index: 0, entryCount: 2, durationMs: 1 });
  } finally { if (priorOptions === undefined) delete process.env.NODE_OPTIONS; else process.env.NODE_OPTIONS = priorOptions;
    if (priorPath === undefined) delete process.env.NODE_PATH; else process.env.NODE_PATH = priorPath; process.execArgv.splice(0, process.execArgv.length, ...argv); await f.cleanup(); }
});

it.runIf(available)('reports bounded process exit status without asserting an OOM cause', async () => {
  const f = await fixture('exit'); try { await expect(f.run()).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED', exitCode: 137, signal: null }); }
  finally { await f.cleanup(); }
});

it.runIf(available)('retains the cold startup phase alongside actual exit metadata after joined retirement', async () => {
  const f = await fixture('startup-exit');
  try {
    await expect(runIsolatedLocalRuntimeCompiler({ ...f.input, captureRuntimeFootprint: true }, { heapMiB: 64, timeoutMs: 3000 }))
      .rejects.toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED', exitCode: 137, signal: null, compilerStartupPhase: 'cold-watchdog-handoff' });
    const child = (await f.events())[0]; if (!child) throw new Error('MISSING_NEUTRAL_CHILD');
    expect(absent(child.pid)).toBe(true);
  } finally { await f.cleanup(); }
});

it.runIf(available)('joins a real heap-aborted child and permits the next clean job without claiming a generic OOM classifier', async () => {
  const f = await fixture('heap');
  try {
    await expect(f.run(5000)).rejects.toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED', signal: 'SIGABRT' });
    const start = (await f.events())[0]; if (!start) throw new Error('MISSING_NEUTRAL_CHILD'); expect(absent(start.pid)).toBe(true);
    expect(isIssuedLocalRuntimeCompilerEmissionResult(await runIsolatedLocalRuntimeCompiler({ ...f.input, profile: 'success' }, { heapMiB: 64, timeoutMs: 3000 }))).toBe(true);
  } finally { await f.cleanup(); }
});


// Prepared actual owned-process transport case; run only under the canonical
// claimed lifecycle gate together with the other tests in this file.
it.runIf(available)('joins the child before exposing its closed execution-file finalization diagnostic', async () => {
  const f = await fixture('execution-files');
  try {
    const cause: unknown = await f.run().then(() => undefined, cause => cause);
    expect(cause).toMatchObject({ code: 'LOCAL_RUNTIME_EXECUTION_FILES_INVALID',
      context: { family: 'reactive', index: 9, stage: 'post-policy', check: 'file-absent', memberKind: 'source-map' } });
    expect(cause).not.toHaveProperty('cause'); expect(String(cause)).not.toContain(f.input.outDir);
    const events = await f.events(); expect(events.map(event => event.event)).toEqual(['start', 'end']);
    const started = events[0]; if (!started) throw new Error('MISSING_NEUTRAL_CHILD');
    expect(absent(started.pid)).toBe(true); expect(absent(-started.pid)).toBe(true);
  } finally { await f.cleanup(); }
});


// Prepared real owned-process metadata/retirement control. It remains behind
// the existing explicit claim gate; ordinary source tests launch no child.
it.runIf(available)('joins the child before retaining a closed compiler emission failure on the parent error', async () => {
  const f = await fixture('emission-failure');
  try {
    const cause: unknown = await f.run().then(() => undefined, cause => cause);
    expect(cause).toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED', message: 'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED',
      emissionFailure: { phase: 'emit-reactive', category: 'unknown', check: 'unknown' } });
    expect(cause).not.toHaveProperty('cause');
    expect(cause).not.toHaveProperty('context');
    const events = await f.events(); expect(events.map(event => event.event)).toEqual(['start', 'end']);
    const started = events[0]; if (!started) throw new Error('MISSING_NEUTRAL_CHILD');
    expect(absent(started.pid)).toBe(true); expect(absent(-started.pid)).toBe(true);
  } finally { await f.cleanup(); }
});
