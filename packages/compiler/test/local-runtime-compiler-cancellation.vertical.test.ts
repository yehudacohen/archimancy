// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Source-only owner-cancellation component. Every child, group probe/signal and
// memory diagnostic is inert. No real process, source module or file is opened.
import { EventEmitter } from 'node:events';
import { afterEach,beforeEach,expect,it,vi } from 'vitest';
import { localDevRuntimeWatchdogPacket } from '../src/pipeline/local-dev-runtime-watchdog-notice.js';
import type { LocalRuntimeCompilerMemoryDiagnostic } from '../src/pipeline/local-runtime-compiler-memory-diagnostic.js';
interface Child { readonly pid: number; readonly emitter: EventEmitter; closed: boolean; groupPresent: boolean;
  request?: { apiVersion: string; nonce: string; binding: string; input: { outDir: string } }; close(code?: number | null, signal?: NodeJS.Signals | null): void; reply(): void; }
const state=vi.hoisted(() => ({ children:[] as Child[],args:[] as (readonly string[])[],options:[] as { env:unknown; stdio:unknown; detached:boolean }[],
  autoReply:true,autoClose:true,holdSend:false,denied:false,onSpawn:undefined as (() => void) | undefined,
  memory:undefined as (() => Promise<LocalRuntimeCompilerMemoryDiagnostic | undefined>) | undefined })); // typecast: inert owned event records only.
vi.mock('node:child_process',() => ({ spawn:(_executable:string,args:readonly string[],options:{ env:unknown; stdio:unknown; detached:boolean }) => {
  const emitter=new EventEmitter(),pid=8_100_000+state.children.length;
  const record:Child={ pid,emitter,closed:false,groupPresent:true,
    close(code: number | null = 0, signal: NodeJS.Signals | null = null) {
      if (record.closed) return;
      record.closed = true; record.groupPresent = false;
      queueMicrotask(() => emitter.emit('close', code, signal));
    },
    reply() { const request=record.request; if (!request) throw Error('NEUTRAL_REQUEST_REQUIRED');
      emitter.emit('message',{ apiVersion:request.apiVersion,nonce:request.nonce,binding:request.binding,kind:'result',ok:true,
        result:{ manifestJsonPath:`${request.input.outDir}/typekro/typekro-composition.json`,manifestDigest:`sha256:${'a'.repeat(64)}`,consumedWeb:false,
          privateConfigurationFiles:[],privateCredentialRegistrations:[],capturedHostMembers:[] } }); } };
  Object.assign(emitter,{ pid,send(request:NonNullable<Child['request']>,callback:(cause:Error | null) => void) {
    record.request=request; if (!state.holdSend) callback(null); if (state.autoReply) queueMicrotask(() => record.reply()); return true;
  } });
  state.children.push(record); state.args.push(args); state.options.push(options); state.onSpawn?.();
  queueMicrotask(() => emitter.emit('spawn')); return emitter;
} }));
vi.mock('../src/pipeline/local-runtime-compiler-memory-diagnostic.js',() => ({ readLocalRuntimeCompilerMemoryDiagnostic:async () => state.memory?.() }));
beforeEach(() => {
  vi.resetModules(); state.children.length=0; state.args.length=0; state.options.length=0;
  state.autoReply=true; state.autoClose=true; state.holdSend=false; state.denied=false; state.onSpawn=undefined; state.memory=undefined;
  vi.spyOn(process,'kill').mockImplementation((pid,signal) => {
    const child=state.children.find(row => row.pid===-pid); if (!child) throw Error('NEUTRAL_FOREIGN_GROUP');
    if (state.denied) throw Object.assign(Error('NEUTRAL_PRIVATE_DENIAL'),{ code:'EPERM' });
    if (signal===0) { if (!child.groupPresent) throw Object.assign(Error('ABSENT'),{ code:'ESRCH' }); return true; }
    if (signal!=='SIGTERM' && signal!=='SIGKILL') throw Error('NEUTRAL_SIGNAL');
    if (state.autoClose) child.close(); return true;
  });
});
afterEach(() => { for (const child of state.children) { expect(child.closed).toBe(true); expect(child.groupPresent).toBe(false); } vi.restoreAllMocks(); });
const policy={ heapMiB:64,timeoutMs:2000,maximumGroupRssMiB:128 },hash='a'.repeat(64);
const input=() => ({ entrypoint:'/neutral/application.ts',compositionName:'composition',profile:'neutral',outDir:'/neutral/output',
  sourceBundleDigest:hash,graphDigest:hash,sourcePlanDigest:hash,requirementsDigest:hash,expectedRuntimeSourceIdentity:hash,
  retainedOutputBudgetBytes:1048576,configurationEnvironment:{},privateConfiguration:[],privateCredentialMetadata:[] });
// static-import-exception: loaded after this test's mocks and module state are in place.
async function host() { return import('../src/pipeline/local-runtime-compiler-process.js'); }
const first=() => { const child=state.children[0]; if (!child) throw Error('NEUTRAL_CHILD_REQUIRED'); return child; };

it('cancels an already-aborted owner without a slot, child or private abort reason',async () => {
  const compiler=await host(),controller=new AbortController(); controller.abort(Error('NEUTRAL_PRIVATE_ABORT'));
  const error=await compiler.runIsolatedLocalRuntimeCompiler(input(),policy,undefined,controller.signal).catch(cause => cause);
  expect(error).toMatchObject({ code:'LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED' }); expect(error.cause).toBeUndefined();
  expect(String(error)).not.toContain('NEUTRAL_PRIVATE_ABORT'); expect(state.children).toHaveLength(0);
});
it('preserves the fixed unsignalled launch, closed environment and joined completion',async () => {
  const compiler=await host(),result=await compiler.runIsolatedLocalRuntimeCompiler(input(),policy);
  expect(compiler.isIssuedLocalRuntimeCompilerEmissionResult(result)).toBe(true);
  expect(state.args[0]?.[0]).toBe('--max-old-space-size=64'); expect(state.args[0]?.[1]).toMatch(/\/pipeline\/local-runtime-compiler-entry\.js$/u);
  expect(state.options[0]).toMatchObject({ detached:true,stdio:['ignore','ignore','ignore','ipc'] });
  expect(state.options[0]?.env).not.toHaveProperty('NODE_OPTIONS'); expect(state.options[0]?.env).not.toHaveProperty('NODE_PATH');
  expect(state.options[0]?.env).toHaveProperty('GOMEMLIMIT',String(64*1024*1024)); expect(first().closed).toBe(true);
});
it('removes both reservation and active listeners after a signalled successful join',async () => {
  const compiler=await host(),controller=new AbortController(),add=vi.spyOn(controller.signal,'addEventListener'),remove=vi.spyOn(controller.signal,'removeEventListener');
  const result=await compiler.runIsolatedLocalRuntimeCompiler(input(),policy,undefined,controller.signal);
  expect(compiler.isIssuedLocalRuntimeCompilerEmissionResult(result)).toBe(true);
  expect(add.mock.calls.filter(row => row[0]==='abort').map(row => row[1])).toEqual(remove.mock.calls.filter(row => row[0]==='abort').map(row => row[1]));
  controller.abort(); expect(compiler.isIssuedLocalRuntimeCompilerEmissionResult(result)).toBe(true); // Historical joined bytes, not a live grant.
});
it('cancels a cold reservation behind the existing warm owner and never spawns its placeholder later',async () => {
  const compiler=await host(),warm=await compiler.startOwnedLocalDevQueryCompiler(policy),controller=new AbortController();
  const queued=compiler.runIsolatedLocalRuntimeCompiler(input(),policy,undefined,controller.signal); controller.abort();
  try { await expect(queued).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED'); expect(state.children).toHaveLength(1); }
  finally { await warm.retire(); }
  const result=await compiler.runIsolatedLocalRuntimeCompiler(input(),policy); expect(compiler.isIssuedLocalRuntimeCompilerEmissionResult(result)).toBe(true);
  expect(state.children).toHaveLength(2);
});
it('cancels after spawn while awaiting a result and signals only that exact owned group',async () => {
  const compiler=await host(),controller=new AbortController(); state.autoReply=false;
  const work=compiler.runIsolatedLocalRuntimeCompiler(input(),policy,undefined,controller.signal); void work.catch(() => {});
  await vi.waitFor(() => expect(first().request).toBeDefined()); controller.abort(Error('NEUTRAL_PRIVATE_REASON'));
  const error=await work.catch(cause => cause); expect(error).toMatchObject({ code:'LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED' });
  expect(error.cause).toBeUndefined(); expect(String(error)).not.toContain('NEUTRAL_PRIVATE_REASON');
  expect(process.kill).toHaveBeenCalledWith(-first().pid,'SIGTERM'); expect(first().closed).toBe(true);
});
it('catches cancellation inside the spawn seam before a listener exists and sends no request',async () => {
  const compiler=await host(),controller=new AbortController(); state.onSpawn=() => controller.abort();
  await expect(compiler.runIsolatedLocalRuntimeCompiler(input(),policy,undefined,controller.signal)).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
  expect(first().request).toBeUndefined(); expect(first().closed).toBe(true);
});
it('cancels from an observation callback without accepting the later successful reply',async () => {
  const compiler=await host(),controller=new AbortController(); state.autoReply=false;
  const work=compiler.runIsolatedLocalRuntimeCompiler(input(),policy,() => controller.abort(),controller.signal); void work.catch(() => {});
  await vi.waitFor(() => expect(first().request).toBeDefined()); const request=first().request; if (!request) throw Error('NEUTRAL_REQUEST');
  first().emitter.emit('message',{ apiVersion:request.apiVersion,nonce:request.nonce,binding:request.binding,kind:'observation',
    observation:{ kind:'bundling',outputPathDigest:`sha256:${hash}`,index:0,entryCount:1,durationMs:1 } });
  first().reply(); await expect(work).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED'); expect(first().closed).toBe(true);
});
it('cancels even when the IPC send callback never returns',async () => {
  const compiler=await host(),controller=new AbortController(); state.autoReply=false; state.holdSend=true;
  const work=compiler.runIsolatedLocalRuntimeCompiler(input(),policy,undefined,controller.signal); void work.catch(() => {});
  await vi.waitFor(() => expect(first().request).toBeDefined()); controller.abort();
  await expect(work).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED'); expect(first().closed).toBe(true);
});
it('keeps the slot and withholds completion on cancellation during successful-reply retirement',async () => {
  const compiler=await host(),controller=new AbortController(); state.autoClose=false;
  let settled=false; const work=compiler.runIsolatedLocalRuntimeCompiler(input(),policy,undefined,controller.signal).finally(() => { settled=true; }); void work.catch(() => {});
  await vi.waitFor(() => expect(process.kill).toHaveBeenCalledWith(-first().pid,'SIGTERM'));
  controller.abort(); const queued=compiler.runIsolatedLocalRuntimeCompiler(input(),policy); void queued.catch(() => {});
  await Promise.resolve(); expect(settled).toBe(false); expect(state.children).toHaveLength(1);
  first().close(); state.autoClose=true;
  await expect(work).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
  expect(compiler.isIssuedLocalRuntimeCompilerEmissionResult(await queued)).toBe(true); expect(state.children).toHaveLength(2);
});
it('requires group absence as well as close while cancelling a successful reply',async () => {
  const compiler=await host(),controller=new AbortController(); state.autoClose=false;
  let settled=false; const work=compiler.runIsolatedLocalRuntimeCompiler(input(),policy,undefined,controller.signal).finally(() => { settled=true; }); void work.catch(() => {});
  await vi.waitFor(() => expect(process.kill).toHaveBeenCalledWith(-first().pid,'SIGTERM'));
  first().closed=true; first().emitter.emit('close',0,null); controller.abort(); await Promise.resolve(); expect(settled).toBe(false);
  expect(first().groupPresent).toBe(true); first().groupPresent=false;
  await expect(work).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
});
it('refuses completion if cancellation arrives during post-retirement memory diagnostic I/O',async () => {
  const compiler=await host(),controller=new AbortController(); state.memory=async () => { controller.abort(); return undefined; };
  await expect(compiler.runIsolatedLocalRuntimeCompiler(input(),policy,undefined,controller.signal)).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
  expect(first().closed).toBe(true); expect(first().groupPresent).toBe(false);
});
it('keeps an earlier protocol failure ahead of later cancellation',async () => {
  const compiler=await host(),controller=new AbortController(); state.autoReply=false; state.memory=async () => { controller.abort(); return undefined; };
  const work=compiler.runIsolatedLocalRuntimeCompiler(input(),policy,undefined,controller.signal); void work.catch(() => {});
  await vi.waitFor(() => expect(first().request).toBeDefined()); first().emitter.emit('message',{ PRIVATE:'unbound' });
  await expect(work).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID'); expect(first().closed).toBe(true);
});
it('retains a correlated cold watchdog advisory only with the actual owning exit', async () => {
  const compiler = await host(); state.autoReply = false;
  const work = compiler.runIsolatedLocalRuntimeCompiler(input(), policy);
  const caught = work.catch((cause: unknown) => cause);
  await vi.waitFor(() => expect(first().request).toBeDefined());
  const child = first(), request = child.request;
  if (!request) throw Error('NEUTRAL_REQUEST');
  const notice = { kind: 'termination-notice', stage: 'retiring', reason: 'proof-deadline', index: 7 } as const;
  child.emitter.emit('message', localDevRuntimeWatchdogPacket(request, { ...notice, stage: 'imminent' }));
  child.emitter.emit('message', localDevRuntimeWatchdogPacket(request, notice));
  child.emitter.emit('message', localDevRuntimeWatchdogPacket(request, { ...notice, stage: 'imminent', index: 8 }));
  expect(process.kill).not.toHaveBeenCalled();
  child.close(null, 'SIGKILL');
  const error = await caught;
  const result = compiler.localRuntimeCompilerExitObservation(error);
  expect(error).toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED', signal: 'SIGKILL' });
  expect(result).toEqual({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED', signal: 'SIGKILL', compilerWatchdog: notice });
  expect(Object.isFrozen(result)).toBe(true);
  expect(compiler.localRuntimeCompilerExitObservation(new Error('LOCAL_RUNTIME_COMPILER_PROCESS_EXITED'))).toBeUndefined();
  const getter = vi.fn(() => { throw Error('NEUTRAL_DIAGNOSTIC_HOOK'); });
  expect(compiler.localRuntimeCompilerExitObservation(Object.defineProperty({}, 'code', { get: getter }))).toBeUndefined();
  expect(getter).not.toHaveBeenCalled();
});

it('refuses an uncorrelated watchdog packet without issuing cold exit data', async () => {
  const compiler = await host(); state.autoReply = false;
  const caught = compiler.runIsolatedLocalRuntimeCompiler(input(), policy).catch((cause: unknown) => cause);
  await vi.waitFor(() => expect(first().request).toBeDefined());
  const child = first(), request = child.request;
  if (!request) throw Error('NEUTRAL_REQUEST');
  const packet = localDevRuntimeWatchdogPacket(request, { kind: 'termination-notice', stage: 'imminent', reason: 'wall', index: 0 });
  child.emitter.emit('message', { ...packet, binding: `sha256:${'b'.repeat(64)}` });
  const error = await caught;
  expect(error).toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID' });
  expect(compiler.localRuntimeCompilerExitObservation(error)).toBeUndefined();
});

it('keeps the original cold exit cause when a matching memory diagnostic is available', async () => {
  const compiler = await host(); state.autoReply = false;
  const caught = compiler.runIsolatedLocalRuntimeCompiler(input(), policy).catch((cause: unknown) => cause);
  await vi.waitFor(() => expect(first().request).toBeDefined());
  const child = first(), request = child.request;
  if (!request) throw Error('NEUTRAL_REQUEST');
  const maximumBytes = policy.maximumGroupRssMiB * 1024 * 1024;
  state.memory = async () => ({
    apiVersion: 'archimancy.localRuntimeCompilerMemoryDiagnostic/v1alpha1',
    code: 'LOCAL_RUNTIME_COMPILER_GROUP_MEMORY_EXCEEDED',
    nonce: request.nonce, binding: request.binding, processId: child.pid,
    maximumBytes, observedBytes: maximumBytes + 1,
  });
  child.close(null, 'SIGKILL');
  const error = await caught;
  expect(error).toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_GROUP_MEMORY_EXCEEDED', maximumBytes, observedBytes: maximumBytes + 1 });
  if (!(error instanceof Error) || !(error.cause instanceof Error)) throw Error('NEUTRAL_EXIT_CAUSE_REQUIRED');
  expect(error.cause).toMatchObject({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED', signal: 'SIGKILL' });
  expect(error.cause.stack).toContain('compilerExitFailure');
  expect(compiler.localRuntimeCompilerExitObservation(error)).toEqual({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED', signal: 'SIGKILL' });
});

it('keeps the ordinary unsignalled queued deadline and releases the abandoned placeholder',async () => {
  const compiler=await host(),warm=await compiler.startOwnedLocalDevQueryCompiler(policy);
  try { await expect(compiler.runIsolatedLocalRuntimeCompiler(input(),{ ...policy,timeoutMs:20 })).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_TIMEOUT'); expect(state.children).toHaveLength(1); }
  finally { await warm.retire(); }
  expect(compiler.isIssuedLocalRuntimeCompilerEmissionResult(await compiler.runIsolatedLocalRuntimeCompiler(input(),policy))).toBe(true);
  expect(state.children).toHaveLength(2);
});
it('retirement uncertainty beats cancellation and poisons cold and warm future launches',async () => {
  const compiler=await host(),controller=new AbortController(); state.autoReply=false;
  const work=compiler.runIsolatedLocalRuntimeCompiler(input(),policy,undefined,controller.signal); void work.catch(() => {});
  await vi.waitFor(() => expect(first().request).toBeDefined()); state.denied=true; state.autoClose=false; controller.abort();
  let now=100_000; const clock=vi.spyOn(performance,'now').mockImplementation(() => { now+=6000; return now; });
  try {
    const error=await work.catch(cause => cause); expect(error).toMatchObject({ code:'LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED',errno:'EPERM' });
    expect(error.cause).toMatchObject({ code:'LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED' }); expect(String(error)).not.toContain('NEUTRAL_PRIVATE_DENIAL');
    clock.mockRestore(); await expect(compiler.runIsolatedLocalRuntimeCompiler(input(),policy)).rejects.toThrow('LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED');
    await expect(compiler.startOwnedLocalDevQueryCompiler(policy)).rejects.toThrow('LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED'); expect(state.children).toHaveLength(1);
  } finally { clock.mockRestore(); state.denied=false; first().close(); }
});
it('refuses prior owner loss before inspecting compiler inputs or host policy',async () => {
  const compiler=await host(),controller=new AbortController(); controller.abort(); let reads=0;
  const trapped=new Proxy(input(),{ ownKeys() { reads++; throw Error('NEUTRAL_PRIVATE_INPUT'); } });
  const trappedPolicy=new Proxy(policy,{ get() { reads++; throw Error('NEUTRAL_PRIVATE_POLICY'); } });
  await expect(compiler.runIsolatedLocalRuntimeCompiler(trapped,trappedPolicy,undefined,controller.signal)).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
  expect(reads).toBe(0); expect(state.children).toHaveLength(0);
});
