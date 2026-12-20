import { expect, it } from 'vitest';
import { readFile } from 'node:fs/promises';
import { createCompilationObservation, recordCompilerRuntimeFootprintObservation } from '../src/pipeline/compilation-observation.js';
import { localDevCompilerUnitOpenChecks,readLocalDevCompilerUnitOpenCheck,readLocalDevRuntimeFootprintObservation, snapshotLocalDevFootprintDiagnostics } from '../src/pipeline/local-dev-runtime-footprint-diagnostics.js';
import { snapshotLocalDevRuntimeFootprint } from '../src/pipeline/local-dev-runtime-footprint-data.js';

const diagnostics = () => ({ metadataBytes: 12, witnessCount: 2, observedReadBytes: 30,
  subphase: 'compiler-unit', files: 0, resolutions: 0, unobserved: 0, missingDirect: 0, unsupportedMembers: 0,
  checks: [{ code: 'compiler-unit-unavailable', count: 1 }], misses: [], targets: [] });

it('projects complete footprint presence without source paths, hashes, resolutions or a unit capability', () => {
  const summary = readLocalDevRuntimeFootprintObservation({ state: 'complete', compilerUnit: { digest: 'DO_NOT_FORWARD' },
    bundleURL: 'file:///neutral-private-source', baseline: { files: ['DO_NOT_FORWARD'] } });
  expect(summary).toEqual({ state: 'complete', compilerUnit: 'present' });
  expect(readLocalDevRuntimeFootprintObservation({ state: 'complete' })).toEqual({ state: 'complete', compilerUnit: 'absent' });
  expect(Object.isFrozen(summary)).toBe(true);
});

it('preserves the existing closed unavailable diagnostics and copies their mutable input', () => {
  const raw = diagnostics();
  const summary = readLocalDevRuntimeFootprintObservation({ state: 'unavailable', check: 'unsupported', diagnostics: raw });
  expect(summary).toEqual({ state: 'unavailable', check: 'unsupported', diagnostics: raw });
  const first = raw.checks[0]; if (!first) throw new Error('NEUTRAL_CHECK_REQUIRED'); first.count = 9;
  expect(summary).toEqual({ state: 'unavailable', check: 'unsupported', diagnostics: { ...diagnostics() } });
  expect(Object.isFrozen(summary)).toBe(true);
  expect(snapshotLocalDevFootprintDiagnostics(diagnostics())).toEqual(diagnostics());
  // The full IPC footprint decoder still applies the same diagnostic contract.
  expect(snapshotLocalDevRuntimeFootprint({ state: 'unavailable', check: 'unsupported', diagnostics: diagnostics() })).toEqual(summary);
});

it('rejects getters, proxies, private additions and unknown or unbounded diagnostic values passively', () => {
  let reads = 0;
  const accessor = { get state() { reads++; return 'complete'; } };
  expect(readLocalDevRuntimeFootprintObservation(accessor)).toBeUndefined();
  expect(reads).toBe(0);
  const proxy = new Proxy({}, { getOwnPropertyDescriptor() { reads++; throw Error('SHOULD_NOT_READ'); } });
  expect(readLocalDevRuntimeFootprintObservation(proxy)).toBeUndefined();
  expect(reads).toBe(0);
  for (const invalid of [
    { ...diagnostics(), privatePath: '/DO_NOT_FORWARD' },
    { ...diagnostics(), subphase: '/DO_NOT_FORWARD' },
    { ...diagnostics(), checks: [{ code: '/DO_NOT_FORWARD', count: 1 }] },
    { ...diagnostics(), metadataBytes: 4 * 1024 * 1024 + 1 },
    { ...diagnostics(), witnessCount: Number.POSITIVE_INFINITY },
  ]) expect(readLocalDevRuntimeFootprintObservation({ state: 'unavailable', check: 'unsupported', diagnostics: invalid })).toBeUndefined();
  expect(readLocalDevRuntimeFootprintObservation({ state: 'unavailable', check: '/DO_NOT_FORWARD' })).toBeUndefined();
});

it('records the actual result projection in parent progress and preserves the last valid value after malformed input', async () => {
  const snapshots: unknown[] = [];
  const observation = createCompilationObservation({ onSnapshot: value => snapshots.push(value) });
  const result = await observation.run(async () => {
    recordCompilerRuntimeFootprintObservation({ state: 'unavailable', check: 'unsupported', diagnostics: diagnostics() });
    recordCompilerRuntimeFootprintObservation({ state: 'unavailable', check: 'unknown' });
    return 'UNCHANGED_APPLICATION_RESULT';
  });
  expect(result).toBe('UNCHANGED_APPLICATION_RESULT');
  const expected = { state: 'unavailable', check: 'unsupported', diagnostics: diagnostics() };
  expect(observation.snapshot().compilerProcess?.runtimeFootprint).toEqual(expected);
  expect(observation.snapshot().state).toBe('complete');
  expect(snapshots.length).toBeGreaterThan(0);
  recordCompilerRuntimeFootprintObservation({ state: 'complete' });
  expect(observation.snapshot().compilerProcess?.runtimeFootprint).toEqual(expected);
});

it('keeps the passive copier free of runtime unit/footprint imports', async () => {
  const source = await readFile(new URL('../src/pipeline/local-dev-runtime-footprint-diagnostics.ts', import.meta.url), 'utf8');
  // The only other import is the passive module-root refusal snapshot (node:util only).
  expect(source.match(/^import .* from /gm)).toEqual(["import {snapshotCompilerModuleRootRefusal,type CompilerModuleRootRefusal} from ", "import { types } from "]);
  expect(source).toContain("from '../bundling/compiler-module-root-refusal.js'");
  expect(source).not.toContain("from './local-dev-runtime-footprint-data");
  expect(source).not.toContain("from '../bundling/compiler-execution-unit");
});

it.each(localDevCompilerUnitOpenChecks)('decodes only the exact closed compiler unit-open check %s',check=>{
 expect(readLocalDevCompilerUnitOpenCheck(new Error(`COMPILER_EXECUTION_UNIT_UNAVAILABLE check=${check}`))).toBe(check);
 for(const message of [`COMPILER_EXECUTION_UNIT_UNAVAILABLE check=${check} /PRIVATE`,`prefix COMPILER_EXECUTION_UNIT_UNAVAILABLE check=${check}`])expect(readLocalDevCompilerUnitOpenCheck(new Error(message))).toBeUndefined();
});
it('never invokes exception getters/proxies or exports private, unknown or lookalike messages',()=>{
 let reads=0;const accessor=new Error();Object.defineProperty(accessor,'message',{get(){reads++;throw Error('PRIVATE');}});
 const proxy=new Proxy(new Error('COMPILER_EXECUTION_UNIT_UNAVAILABLE check=manifest'),{getOwnPropertyDescriptor(){reads++;throw Error('PRIVATE');}});
 for(const cause of [accessor,proxy,{message:'COMPILER_EXECUTION_UNIT_UNAVAILABLE check=manifest'},new Error('/PRIVATE'),new Error('COMPILER_EXECUTION_UNIT_UNAVAILABLE check=unknown'),null,undefined])expect(readLocalDevCompilerUnitOpenCheck(cause)).toBeUndefined();
 expect(reads).toBe(0);
});
