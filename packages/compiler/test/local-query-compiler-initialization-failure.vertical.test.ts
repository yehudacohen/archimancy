import { expect, it } from 'vitest';
import { localRuntimeQueryCompilerInitializationFailure } from '@archimancy/compiler';
import { localDevRuntimeWatchdogPacket, readLocalDevRuntimeWatchdogNotice, readLocalDevRuntimeWatchdogPacket } from '../src/pipeline/local-dev-runtime-watchdog-notice.js';
import { localDevQueryProcessFailurePhases } from '../src/pipeline/local-dev-query-failure-phases.js';
import { localRuntimeQueryCompilerInitializationError } from '../src/pipeline/local-query-compiler-initialization-failure.js';

it('public reader preserves the issued snapshot before primitive-only Error serialization', () => {
  const observation = { check:'transport', compilerFailurePhase:'source-reproof', compilerStartupPhase:'warm-proof-resolver',
    compilerInitializationStep:'ready-wait', compilerBootstrapWallImminent:true,
    compilerWatchdog:{kind:'termination-notice',stage:'imminent',reason:'proof-deadline',index:7}, privatePath:'/private/NEVER' };
  const error = localRuntimeQueryCompilerInitializationError(observation);
  const result = localRuntimeQueryCompilerInitializationFailure(error);
  expect(result).toEqual({ code:'LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED',check:'initialize',
    compilerCheck:'transport',compilerPhase:'source-reproof',compilerStartupPhase:'warm-proof-resolver',
    compilerInitializationStep:'ready-wait',compilerBootstrapWallImminent:true,
    compilerWatchdog:{kind:'termination-notice',stage:'imminent',reason:'proof-deadline',index:7} });
  observation.compilerFailurePhase = 'PRIVATE'; observation.compilerWatchdog.index = 8;
  expect(localRuntimeQueryCompilerInitializationFailure(error)).toBe(result);
  expect(Object.isFrozen(result)).toBe(true); expect(Object.isFrozen(result?.compilerWatchdog)).toBe(true);
  expect(result?.compilerPhase).toBe('source-reproof'); expect(result?.compilerWatchdog?.index).toBe(7);
  expect(JSON.stringify(result)).not.toContain('PRIVATE');
  for (const copy of [{...error}, JSON.parse(JSON.stringify(error)), Error(error.message), result,
    Object.assign(Error(error.message), {queryCompilerDiagnostic:{check:'transport',compilerPhase:'source-reproof'}})]) {
    expect(localRuntimeQueryCompilerInitializationFailure(copy)).toBeUndefined();
  }
});

it('does not invoke exception, observation or watchdog getters or proxy traps', () => {
  let reads = 0; const deny = () => { reads++; throw Error('PRIVATE'); };
  const proxy = new Proxy({}, {get:deny,getOwnPropertyDescriptor:deny,getPrototypeOf:deny,ownKeys:deny});
  const observation = Object.defineProperties({}, {
    check:{get:deny},compilerFailurePhase:{get:deny},compilerStartupPhase:{get:deny},
    compilerInitializationStep:{get:deny},compilerBootstrapWallImminent:{get:deny},compilerWatchdog:{get:deny},
  });
  for (const value of [observation,proxy,null,undefined]) {
    expect(localRuntimeQueryCompilerInitializationFailure(localRuntimeQueryCompilerInitializationError(value)))
      .toEqual({code:'LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED',check:'initialize',compilerCheck:'not-observed',
        compilerPhase:'not-observed',compilerStartupPhase:'not-observed',compilerInitializationStep:'not-observed'});
    expect(localRuntimeQueryCompilerInitializationFailure(value)).toBeUndefined();
  }
  const error = localRuntimeQueryCompilerInitializationError({compilerWatchdog:proxy});
  Object.defineProperty(error,'message',{get:deny});
  expect(localRuntimeQueryCompilerInitializationFailure(error)?.check).toBe('initialize');
  expect(localRuntimeQueryCompilerInitializationFailure(new Proxy(error,{get:deny,getOwnPropertyDescriptor:deny}))).toBeUndefined();
  expect(reads).toBe(0);
});

it('keeps only fixed check, frontier and advisory labels without inventing a cause', () => {
  for (const compilerFailurePhase of localDevQueryProcessFailurePhases) {
    const result = localRuntimeQueryCompilerInitializationFailure(localRuntimeQueryCompilerInitializationError({compilerFailurePhase}));
    expect(result?.compilerPhase).toBe(compilerFailurePhase);
  }
  for (const compilerInitializationStep of ['not-started','parent-preparation','host-start','boot-send','ready-wait','complete']) {
    expect(localRuntimeQueryCompilerInitializationFailure(localRuntimeQueryCompilerInitializationError({compilerInitializationStep}))?.compilerInitializationStep).toBe(compilerInitializationStep);
  }
  for (const value of ['PRIVATE',true,1,{},undefined]) {
    const result = localRuntimeQueryCompilerInitializationFailure(localRuntimeQueryCompilerInitializationError({
      check:value,compilerFailurePhase:value,compilerStartupPhase:value,compilerInitializationStep:value,
      compilerBootstrapWallImminent:value,compilerWatchdog:{kind:'termination-notice',stage:'imminent',reason:'memory',index:0},
    }));
    expect(result?.compilerCheck).toBe('not-observed');expect(result?.compilerPhase).toBe('not-observed');
    expect(result?.compilerStartupPhase).toBe('not-observed');expect(result?.compilerInitializationStep).toBe('not-observed');
    expect(result?.compilerBootstrapWallImminent).toBe(value===true?true:undefined);expect(result?.compilerWatchdog).toBeUndefined();
  }
});

it('projects only bounded host exit and memory facts, without the original private error', () => {
  const exit = { code: 'LOCAL_RUNTIME_COMPILER_PROCESS_EXITED', signal: 'SIGKILL', cause: new Error('NEUTRAL_PRIVATE') };
  const memory = { code: 'LOCAL_RUNTIME_COMPILER_GROUP_MEMORY_EXCEEDED', maximumBytes: 100, observedBytes: 101, nonce: 'NEUTRAL_PRIVATE' };
  const result = localRuntimeQueryCompilerInitializationFailure(localRuntimeQueryCompilerInitializationError({
    compilerHostFailure: exit, compilerMemoryFailure: memory,
  }));
  expect(result?.compilerHostFailure).toEqual({ code: exit.code, signal: 'SIGKILL' });
  expect(result?.compilerMemoryFailure).toEqual({ code: memory.code, maximumBytes: 100, observedBytes: 101 });
  expect(Object.isFrozen(result?.compilerHostFailure)).toBe(true);
  expect(Object.isFrozen(result?.compilerMemoryFailure)).toBe(true);
  expect(JSON.stringify(result)).not.toContain('NEUTRAL_PRIVATE');
  const unknown = localRuntimeQueryCompilerInitializationFailure(localRuntimeQueryCompilerInitializationError({
    compilerHostFailure: { code: 'LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED', exitCode: 8, signal: 'SIGTERM' },
    compilerInitializationDeadline: 'wait', compilerMemoryFailure: memory,
  }));
  expect(unknown?.compilerHostFailure).toEqual({ code: 'LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED' });
  expect(unknown?.compilerMemoryFailure).toBeUndefined();
  expect(unknown?.compilerInitializationDeadline).toBe('wait');
});


it('keeps the closed first and last observation-gap checks through IPC and the issued startup failure', () => {
  const session = { nonce: 'a'.repeat(64), binding: 'sha256:' + 'b'.repeat(64) };
  const raw = { kind: 'termination-notice', stage: 'retiring', reason: 'observation-gap', index: 0,
    observationGap: { firstCheck: 'probe-timeout', check: 'probe-age-bound' } };
  const notice = readLocalDevRuntimeWatchdogNotice(raw);
  if (!notice) throw new Error('Expected an observation-gap notice');
  const packet = localDevRuntimeWatchdogPacket(session, notice);
  const wire = JSON.parse(JSON.stringify(packet));
  expect(readLocalDevRuntimeWatchdogPacket(wire, { ...session, nonce: 'c'.repeat(64) })).toBeUndefined();
  const observation = { compilerWatchdog: readLocalDevRuntimeWatchdogPacket(wire, session)?.notice };
  const result = localRuntimeQueryCompilerInitializationFailure(localRuntimeQueryCompilerInitializationError(observation));
  expect(result?.compilerWatchdog).toEqual(raw);
  expect(Object.isFrozen(result?.compilerWatchdog?.observationGap)).toBe(true);
  expect(result?.compilerHostFailure).toBeUndefined();
  expect(result?.compilerMemoryFailure).toBeUndefined();
});

it('refuses observation-gap fields on other termination notices or outside the closed vocabulary', () => {
  const observationGap = { firstCheck: 'probe-timeout', check: 'probe-own-row-missing' };
  const base = { kind: 'termination-notice', stage: 'retiring', reason: 'observation-gap', index: 0 };
  expect(readLocalDevRuntimeWatchdogNotice(base)).toEqual(base);
  for (const malformed of [
    { ...base, observationGap: { ...observationGap, detail: 'private' } },
    { ...base, observationGap: { ...observationGap, check: 'private' } },
    { ...base, reason: 'wall', observationGap },
    { ...base, stage: 'imminent', observationGap },
  ]) expect(readLocalDevRuntimeWatchdogNotice(malformed)).toBeUndefined();
});
