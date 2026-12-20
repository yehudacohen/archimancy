import {snapshotCompilerModuleRootRefusal,type CompilerModuleRootRefusal} from '../bundling/compiler-module-root-refusal.js';
import { AsyncLocalStorage } from 'node:async_hooks';
import type { ApplicationRuntimeExecutionFiles } from '@archimancy/deployment-contract';
import type { LocalRuntimeGenerationInventoryCurrentnessObservation } from './local-runtime-generation-inventory.js';
import { recordCompilationFailurePhase } from './compilation-failure-phase.js';
import { isMainThread, threadId } from 'node:worker_threads';
import { isProxy } from 'node:util/types';
import { type LocalDevRuntimeFootprintObservation, readLocalDevRuntimeFootprintObservation } from './local-dev-runtime-footprint-diagnostics.js';

export const compilationPhaseNames = Object.freeze(['issuer', 'discovery', 'source-inventory', 'source-web-capture', 'source-migration-inventory', 'source-web-module-analysis', 'source-web-native-imports', 'compile-emit', 'bundling', 'preflight', 'preflight-integrity', 'preflight-in-process', 'preflight-parser-single', 'preflight-parser-batch', 'preflight-child-byte-checks', 'preflight-child-lexical', 'preflight-child-import-probe', 'artifact-inventory', 'launch-proof', 'lowering', 'cache-revalidation', 'cache-hit', 'cache-miss', 'compile-cache-hit', 'compile-cache-miss', 'compile-cache-disabled', 'web-build', 'web-build-cache-hit', 'web-build-cache-miss', 'web-build-cache-disabled', 'web-build-cache-entry-corrupt', 'web-build-cache-source-changed', 'web-build-cache-nondeterministic', 'web-build-cache-unavailable', 'LOCAL_COMPILE_CACHE_ENTRY_CORRUPT', 'LOCAL_COMPILE_CACHE_SOURCE_CHANGED', 'LOCAL_COMPILE_CACHE_NONDETERMINISTIC', 'LOCAL_COMPILE_CACHE_UNAVAILABLE', 'cache-http-discovery-unavailable', 'cache-http-callback-unavailable', 'cache-http-context-unavailable', 'cache-http-config-unavailable', 'cache-http-unit-unavailable', 'cache-http-layout-refused', 'cache-http-input-refused', 'cache-http-build-refused', 'cache-http-transform-refused', 'cache-http-witness-refused', 'cache-http-resolution-refused', 'cache-http-directories-refused', 'cache-http-freshness-refused', 'cache-http-replay-refused', 'cache-http-storage-refused', 'cache-http-stored', 'refresh', 'apply-readiness', 'ready-commit', 'artifact-emission', 'emit-agents', 'emit-http', 'emit-migrations', 'emit-mcp', 'emit-processors', 'emit-jobs', 'emit-managed-models', 'emit-lakehouse', 'emit-workflows', 'emit-reactive', 'emit-satellites', 'emit-host', 'retained-packing', 'artifact-storage', 'discovery-evaluation', 'callback-preparation', 'callback-preparation-build', 'callback-preparation-unclosed', 'compiler-unit-proof', 'compiler-unit-layout', 'compiler-unit-layout-identity', 'compiler-unit-layout-identity-applied', 'compiler-unit-layout-identity-changed', 'compiler-unit-layout-identity-absent', 'query-discovery-reuse-applied', 'query-warm-closure', 'query-warm-emission', 'query-warm-publication-wait', 'query-discovery-reuse-no-prior', 'query-discovery-reuse-module-loads', 'compiler-unit-files', 'runtime-footprint-finalize', 'runtime-footprint-observer', 'runtime-footprint-members', 'runtime-footprint-capture', 'runtime-footprint-compare', 'runtime-footprint-encode', 'runtime-footprint-close', 'query-compiler-request', 'query-warm-exchange', 'query-byte-composition', 'query-artifact-projection', 'query-native-preparation', 'query-preparation', 'query-reproof', 'query-selection-proof', 'query-private-source-proof', 'query-runtime-source-proof', 'query-full-preflight', 'query-native-lowering', 'query-native-artifact-proof', 'query-output-candidate-proof', 'query-native-artifact-metadata', 'query-native-baseline-proof', 'query-native-workload-lowering', 'query-native-replacement-check', 'query-native-launch-context', 'query-native-launch-proof', 'launch-file-verification-v1', 'launch-file-verification-v2', 'query-native-value-comparison', 'query-discovery-resolver-pair', 'query-discovery-baseline-build', 'query-discovery-edited-build', 'query-discovery-retained-build', 'query-discovery-witness', 'discovery-reuse-reproof', 'discovery-reuse-changed', 'discovery-reuse-applied', 'query-compiler-prestart-joined', 'query-compiler-prestart-absent'] as const); // typecast: Fixed supplier phase vocabulary excludes paths, application names and arbitrary diagnostics.
const phases = compilationPhaseNames;
export type CompilationPhase = typeof phases[number];
/** Inclusive process CPU, including other threads in the same process; not V8
 * samples, helper-process CPU or exclusive phase cost. Missing/regressing
 * samples are counted, never represented as zero measured CPU. */
export interface CompilationPhaseCpuObservation {
  readonly userMs: number; readonly systemMs: number;
  readonly measuredCalls: number; readonly unavailableCalls: number;
}
export interface CompilationMemoryObservation {
  readonly rssBytes: number; readonly heapUsedBytes: number; readonly heapTotalBytes: number;
  readonly externalBytes: number; readonly arrayBufferBytes: number; readonly maximumRssKiB: number;
}
export interface CompilerProcessObservation {
  /** First bound child progress only; not a final issued footprint or grant. */
  readonly rootRefusal?:CompilerModuleRootRefusal;
  readonly runtimeFootprint?: LocalDevRuntimeFootprintObservation;
  readonly observation?: Omit<CompilationObservation, 'compilerProcess'>;
  readonly bundling: readonly Readonly<{ index: number; entryCount: number; outputPathDigest: string; durationMs: number; queueMs?: number; sampledGroupRssPeakBytes?: number; sampledEsbuildRssPeakBytes?: number; purpose?: 'discovery' | 'emission' | 'source-reproof' }>[];
}
/** @internal Numeric issuer storage diagnostics, never retention or launch authority. */
export interface LocalRuntimeGenerationRetentionObservation {
  readonly state: 'open' | 'closing' | 'closed';
  readonly allocatedGenerations: number; readonly completedGenerations: number;
  readonly chargedBytes: number; readonly activePins: number;
  readonly maximumGenerations: number; readonly maximumStoredBytes: number; readonly maximumPins: number;
  readonly generationCountRefusals: number; readonly storedBytesRefusals: number;
  readonly inventoryRefusals: number; readonly pinRefusals: number; readonly releasedPins: number;
  readonly lastInventoryBudgetRefusal?: Readonly<{ limit: 'entries' | 'bytes' | 'depth'; observed: number; maximum: number }>;
  readonly inventoryCurrentnessRefusals?: number;
  readonly lastInventoryCurrentnessRefusal?: Readonly<LocalRuntimeGenerationInventoryCurrentnessObservation>;
}
const retentionNumbers = ['allocatedGenerations', 'completedGenerations', 'chargedBytes', 'activePins',
  'maximumGenerations', 'maximumStoredBytes', 'maximumPins', 'generationCountRefusals', 'storedBytesRefusals',
  'inventoryRefusals', 'pinRefusals', 'releasedPins'] as const; // typecast: Fixed numeric issuer-diagnostic vocabulary.
/** @internal Parent-owned counts and last recorded clean fallback; no root id,
 * path or authority. Counters are session-cumulative, not bounded-growth proof. */
export interface LocalRuntimeRootReferenceObservation {
  readonly state: 'open' | 'closing' | 'closed';
  readonly boundRoots: number; readonly pendingPreparations: number; readonly servingRoots: number; readonly retiredRoots: number;
  readonly pinCapFallbacks: number; readonly candidateCapFallbacks: number;
  readonly lastCleanFallback: 'none' | 'pin-capacity' | 'candidate-capacity';
}
const rootNumbers = ['boundRoots', 'pendingPreparations', 'servingRoots', 'retiredRoots', 'pinCapFallbacks', 'candidateCapFallbacks'] as const; // typecast: Closed numeric owner observation fields.
export interface CompilationObservation {
  readonly apiVersion: 'archimancy.compilationObservation/v1alpha1';
  readonly state: 'active' | 'complete' | 'failed'; readonly elapsedMs: number;
  readonly process: Readonly<{ mainThread: boolean; threadId: number }>;
  readonly compilerProcess?: CompilerProcessObservation;
  readonly generationRetention?: LocalRuntimeGenerationRetentionObservation;
  readonly generationRoots?: LocalRuntimeRootReferenceObservation;
  readonly memory?: CompilationMemoryObservation;
  readonly phases: readonly Readonly<{ phase: CompilationPhase; calls: number; active: number; failures: number; inputBytes?: number;
    inclusiveMs: number; firstStartedMs: number; lastFinishedMs?: number;
    maximumBoundaryMemory?: CompilationMemoryObservation; processCpu?: CompilationPhaseCpuObservation }>[];
}
interface Entry { calls: number; active: number; failures: number; inputBytes?: number; inclusiveMs: number; firstStartedMs: number;
  lastFinishedMs?: number; maximumBoundaryMemory?: CompilationMemoryObservation; processCpu?: CompilationPhaseCpuObservation; }
interface Scope { started: number; state: CompilationObservation['state']; entries: Map<CompilationPhase, Entry>; compilerProcess?: CompilerProcessObservation; generationRetention?: LocalRuntimeGenerationRetentionObservation; generationRoots?: LocalRuntimeRootReferenceObservation; notify(): void; }
const current = new AsyncLocalStorage<Scope>();
const milliseconds = (value: number) => Math.round(Math.max(0, value) * 1000) / 1000;
function cpu(): NodeJS.CpuUsage | undefined {
  try {
    const value = process.cpuUsage();
    return Number.isSafeInteger(value.user) && value.user >= 0 && Number.isSafeInteger(value.system) && value.system >= 0
      ? { user: value.user, system: value.system } : undefined;
  } catch { return undefined; }
}
function recordCpu(entry: Entry, before: NodeJS.CpuUsage | undefined): void {
  const after = cpu(), previous = entry.processCpu ?? { userMs: 0, systemMs: 0, measuredCalls: 0, unavailableCalls: 0 };
  const valid = before && after && after.user >= before.user && after.system >= before.system;
  const userMs = previous.userMs + (valid ? (after.user - before.user) / 1000 : 0);
  const systemMs = previous.systemMs + (valid ? (after.system - before.system) / 1000 : 0);
  if (valid && userMs <= Number.MAX_SAFE_INTEGER && systemMs <= Number.MAX_SAFE_INTEGER) {
    entry.processCpu = Object.freeze({ userMs: milliseconds(userMs), systemMs: milliseconds(systemMs),
      measuredCalls: previous.measuredCalls + 1, unavailableCalls: previous.unavailableCalls });
  } else {
    entry.processCpu = Object.freeze({ ...previous, unavailableCalls: previous.unavailableCalls + 1 });
  }
}
function memory(): CompilationMemoryObservation | undefined {
  try {
    const value = process.memoryUsage(), maximumRssKiB = process.resourceUsage().maxRSS;
    const result = { rssBytes: value.rss, heapUsedBytes: value.heapUsed, heapTotalBytes: value.heapTotal,
      externalBytes: value.external, arrayBufferBytes: value.arrayBuffers, maximumRssKiB };
    return Object.values(result).every(value => Number.isSafeInteger(value) && value >= 0) ? Object.freeze(result) : undefined;
  } catch { return undefined; }
}
function maximum(first: CompilationMemoryObservation | undefined, second: CompilationMemoryObservation | undefined): CompilationMemoryObservation | undefined {
  if (!first) return second; if (!second) return first;
  return Object.freeze({ rssBytes: Math.max(first.rssBytes, second.rssBytes), heapUsedBytes: Math.max(first.heapUsedBytes, second.heapUsedBytes),
    heapTotalBytes: Math.max(first.heapTotalBytes, second.heapTotalBytes), externalBytes: Math.max(first.externalBytes, second.externalBytes),
    arrayBufferBytes: Math.max(first.arrayBufferBytes, second.arrayBufferBytes), maximumRssKiB: Math.max(first.maximumRssKiB, second.maximumRssKiB) });
}
/** Numeric process-boundary observations only. Nested/concurrent durations are
 * inclusive and must not be summed as exclusive cost. Boundary heap samples can
 * miss synchronous peaks; maxRSS is process-wide high-water, not attribution. */
export function createCompilationObservation(options: { readonly onSnapshot?: (snapshot: CompilationObservation) => void } = {}) {
  const scope: Scope = { started: performance.now(), state: 'active', entries: new Map(), notify: () => {} };
  let used = false, finished: number | undefined;
  const observation = Object.freeze({
    async run<T>(use: () => Promise<T>): Promise<T> {
      if (used) throw new Error('COMPILATION_OBSERVATION_ALREADY_USED'); used = true; scope.notify();
      try { const value = await current.run(scope, use); scope.state = 'complete'; return value; }
      catch (cause) { scope.state = 'failed'; throw cause; }
      finally { finished = performance.now(); scope.notify(); }
    },
    snapshot(): CompilationObservation {
      const sampledMemory = memory();
      return Object.freeze({ apiVersion: 'archimancy.compilationObservation/v1alpha1', state: scope.state,
        elapsedMs: milliseconds((finished ?? performance.now()) - scope.started),
        process: Object.freeze({ mainThread: isMainThread, threadId }),
        ...(sampledMemory ? { memory: sampledMemory } : {}),
        ...(scope.compilerProcess ? { compilerProcess: scope.compilerProcess } : {}),
        ...(scope.generationRetention ? { generationRetention: scope.generationRetention } : {}),
        ...(scope.generationRoots ? { generationRoots: scope.generationRoots } : {}),
        phases: Object.freeze(phases.flatMap(phase => {
          const entry = scope.entries.get(phase); return entry ? [Object.freeze({ phase, ...entry,
            inclusiveMs: milliseconds(entry.inclusiveMs), firstStartedMs: milliseconds(entry.firstStartedMs),
            ...(entry.lastFinishedMs === undefined ? {} : { lastFinishedMs: milliseconds(entry.lastFinishedMs) }) })] : [];
        })) });
    },
  });
  let notifying = false;
  scope.notify = () => {
    if (notifying) return;
    notifying = true;
    try { options.onSnapshot?.(observation.snapshot()); } catch { /* Diagnostics never replace compiler outcomes. */ }
    finally { notifying = false; }
  };
  return observation;
}
/** @internal Observation never supplies a compiler callback or execution proof. */
export async function observeCompilationPhase<T>(phase: CompilationPhase, use: () => Promise<T>): Promise<T> {
  const scope = current.getStore();
  if (!phases.some(value => value === phase)) return use();
  if (scope?.state !== 'active') {
    try { return await use(); } catch (cause) { recordCompilationFailurePhase(cause, phase); throw cause; }
  }
  const started = performance.now(), beforeCpu = cpu();
  const entry = scope.entries.get(phase) ?? { calls: 0, active: 0, failures: 0, inclusiveMs: 0, firstStartedMs: started - scope.started };
  scope.entries.set(phase, entry); entry.calls++; entry.active++;
  const sample = maximum(entry.maximumBoundaryMemory, memory());
  if (sample) entry.maximumBoundaryMemory = sample;
  scope.notify();
  try { return await use(); }
  catch (cause) { recordCompilationFailurePhase(cause, phase); if (scope.state === 'active') entry.failures++; throw cause; }
  finally {
    if (scope.state === 'active') {
      recordCpu(entry, beforeCpu);
      entry.active--; entry.inclusiveMs += performance.now() - started; entry.lastFinishedMs = performance.now() - scope.started;
      const sample = maximum(entry.maximumBoundaryMemory, memory());
      if (sample) entry.maximumBoundaryMemory = sample;
      scope.notify();
    }
  }
}

/** @internal Aggregate completed launch file checks. The enclosing phase
 * publishes snapshots, so these samples need no separate notifications. */
export function recordLaunchFileVerification(version: ApplicationRuntimeExecutionFiles['apiVersion'],
  started: number, failed: boolean): void {
  const scope = current.getStore(); if (scope?.state !== 'active') return;
  const phase = version === 'archimancy.runtimeExecutionFiles/v2alpha1' ? 'launch-file-verification-v2' : 'launch-file-verification-v1';
  const finished = performance.now();
  const entry = scope.entries.get(phase) ?? { calls: 0, active: 0, failures: 0, inclusiveMs: 0, firstStartedMs: started - scope.started };
  entry.calls++;
  if (failed) entry.failures++;
  entry.inclusiveMs += finished - started;
  entry.lastFinishedMs = finished - scope.started;
  scope.entries.set(phase, entry);
}

/** @internal Numeric timings from the fixed parser's successful batch members. */
export interface LocalRuntimePreflightTiming {
  bytesMs: number;
  lexicalMs: number;
  importsMs: number;
}

/** @internal The caller has joined the parser and verified its complete frames.
 * Elapsed costs come from the child. The parent-clock offsets enclose the
 * segment, since a child clock cannot be used as a parent timestamp. */
export function recordPreflightBatchTiming(timing: Readonly<LocalRuntimePreflightTiming>, calls: number, started: number): void {
  const scope = current.getStore(); if (scope?.state !== 'active') return;
  const finished = performance.now();
  const samples = [
    ['preflight-child-byte-checks', timing.bytesMs],
    ['preflight-child-lexical', timing.lexicalMs],
    ['preflight-child-import-probe', timing.importsMs],
  ] as const; // typecast: Only these fixed child measurements enter the aggregate.
  for (const [phase, elapsed] of samples) {
    const entry = scope.entries.get(phase) ?? { calls: 0, active: 0, failures: 0, inclusiveMs: 0, firstStartedMs: started - scope.started };
    entry.calls += calls;
    entry.inclusiveMs += elapsed;
    entry.lastFinishedMs = finished - scope.started;
    scope.entries.set(phase, entry);
  }
}

/** @internal Synchronous cache counter: recording must not introduce a yield
 * before the issuer atomically installs its shared compilation promise. */
export function recordCompilationCacheDecision(hit: boolean): void {
  recordCompilationCounter(hit ? 'cache-hit' : 'cache-miss');
}

/** Disk generation cache decisions visible with the existing compilation observation. */
export function recordLocalCompiledGenerationCacheDecision(decision:
  'compile-cache-hit' | 'compile-cache-miss' | 'compile-cache-disabled' |
  import('./local-compiled-generation-cache.js').LocalCompileCacheRefusal): void {
  recordCompilationCounter(decision);
}

const httpCachePublicationPhases = Object.freeze({
  'discovery-unavailable': 'cache-http-discovery-unavailable',
  'callback-unavailable': 'cache-http-callback-unavailable',
  'context-unavailable': 'cache-http-context-unavailable',
  'config-unavailable': 'cache-http-config-unavailable',
  'unit-unavailable': 'cache-http-unit-unavailable',
  'output-layout': 'cache-http-layout-refused',
  'input-proof': 'cache-http-input-refused',
  'build-refused': 'cache-http-build-refused',
  'transform-refused': 'cache-http-transform-refused',
  'witness-refused': 'cache-http-witness-refused',
  'resolution-refused': 'cache-http-resolution-refused',
  'directories-refused': 'cache-http-directories-refused',
  'freshness-refused': 'cache-http-freshness-refused',
  'replay-proof': 'cache-http-replay-refused',
  'storage-refused': 'cache-http-storage-refused',
  stored: 'cache-http-stored',
} as const); // typecast: The fixed publication labels share the closed observation vocabulary.

/** @internal Outcome of trying to store an ordinary Local HTTP build. */
export function recordHttpCachePublication(outcome: keyof typeof httpCachePublicationPhases): void {
  recordCompilationCounter(httpCachePublicationPhases[outcome]);
}

function recordCompilationCounter(phase: CompilationPhase): void {
  const scope = current.getStore(); if (scope?.state !== 'active') return;
  const at = performance.now() - scope.started;
  const entry = scope.entries.get(phase) ?? { calls: 0, active: 0, failures: 0, inclusiveMs: 0, firstStartedMs: at };
  entry.calls++; entry.lastFinishedMs = at;
  const sample = maximum(entry.maximumBoundaryMemory, memory()); if (sample) entry.maximumBoundaryMemory = sample;
  scope.entries.set(phase, entry);
  scope.notify();
}

/** @internal Synchronous lowering/digest observations do not add a yield. */
export function observeCompilationSync<T>(phase: CompilationPhase, use: () => T): T {
  const scope = current.getStore();
  if (!phases.some(value => value === phase)) return use();
  if (scope?.state !== 'active') {
    try { return use(); } catch (cause) { recordCompilationFailurePhase(cause, phase); throw cause; }
  }
  const started = performance.now(), beforeCpu = cpu();
  const entry = scope.entries.get(phase) ?? { calls: 0, active: 0, failures: 0, inclusiveMs: 0, firstStartedMs: started - scope.started };
  scope.entries.set(phase, entry); entry.calls++; entry.active++;
  const before = maximum(entry.maximumBoundaryMemory, memory()); if (before) entry.maximumBoundaryMemory = before;
  scope.notify();
  try { return use(); } catch (cause) { recordCompilationFailurePhase(cause, phase); if (scope.state === 'active') entry.failures++; throw cause; }
  finally { if (scope.state === 'active') { recordCpu(entry, beforeCpu);
    entry.active--; entry.inclusiveMs += performance.now() - started; entry.lastFinishedMs = performance.now() - scope.started;
    const after = maximum(entry.maximumBoundaryMemory, memory()); if (after) entry.maximumBoundaryMemory = after; scope.notify(); } }
}

/** @internal Child observations are separate from parent memory and never
 * affect admission. Private process codec already checks the closed schema. */
export function recordCompilerProcessObservation(value: { readonly kind: 'compilation'; readonly observation: CompilationObservation }
  | {readonly kind:'root-refusal';readonly refusal:CompilerModuleRootRefusal}
  | { readonly kind: 'bundling'; readonly index: number; readonly entryCount: number; readonly outputPathDigest: string; readonly durationMs: number; readonly queueMs?: number; readonly sampledGroupRssPeakBytes?: number; readonly sampledEsbuildRssPeakBytes?: number; readonly purpose?: 'discovery' | 'emission' | 'source-reproof' }): void {
  const scope = current.getStore(); if (!scope || scope.state !== 'active') return;
  const previous:CompilerProcessObservation = scope.compilerProcess ?? Object.freeze({ bundling: Object.freeze([]) });
  if(value.kind==='root-refusal'){
    if(previous.rootRefusal)return;
    try{scope.compilerProcess=Object.freeze({...previous,rootRefusal:snapshotCompilerModuleRootRefusal(value.refusal)});}catch{return;}
  } else if (value.kind === 'compilation') {
    const { compilerProcess: _nested, ...observation } = value.observation;
    scope.compilerProcess = Object.freeze({ ...previous, observation: Object.freeze(observation) });
  } else if (previous.bundling.length < 256 && !previous.bundling.some(row => row.index === value.index)) {
    scope.compilerProcess = Object.freeze({ ...previous, bundling: Object.freeze([...previous.bundling,
      Object.freeze({ index: value.index, entryCount: value.entryCount, outputPathDigest: value.outputPathDigest, durationMs: value.durationMs,
        ...(value.queueMs === undefined ? {} : { queueMs: value.queueMs }),
        ...(value.purpose === undefined ? {} : { purpose: value.purpose }),
        ...(value.sampledGroupRssPeakBytes === undefined ? {} : { sampledGroupRssPeakBytes: value.sampledGroupRssPeakBytes }),
        ...(value.sampledEsbuildRssPeakBytes === undefined ? {} : { sampledEsbuildRssPeakBytes: value.sampledEsbuildRssPeakBytes }) })]) });
  }
  scope.notify();
}


/** @internal Closed eligibility diagnostics from the actual decoded compiler
 * result. It never changes compilation, source proofs, admission or retention. */
export function recordCompilerRuntimeFootprintObservation(value:unknown):void {
  const scope=current.getStore();if(!scope||scope.state!=='active')return;
  const runtimeFootprint=readLocalDevRuntimeFootprintObservation(value);if(!runtimeFootprint)return;
  const previous=scope.compilerProcess??Object.freeze({bundling:Object.freeze([])});
  scope.compilerProcess=Object.freeze({...previous,runtimeFootprint});scope.notify();
}

/** @internal Best-effort numeric entry-size sample only while this phase is
 * active. Not integrity evidence; failed measurements never alter compilation. */
export async function observeCompilationInputBytes(phase: CompilationPhase, measure: () => Promise<number>): Promise<void> {
  const scope = current.getStore(), entry = scope?.entries.get(phase);
  if (scope?.state !== 'active' || !entry?.active) return;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // This diagnostic must not introduce an unbounded wait before validation.
    // The bound is observed when the caller event loop can run; the losing stat
    // has no owned descriptor and its later rejection remains observed.
    const bytes = await Promise.race([measure(), new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), 250); })]);
    if (scope.state !== 'active' || !entry.active || typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 0) return;
    const sum = (entry.inputBytes ?? 0) + bytes; if (!Number.isSafeInteger(sum)) return;
    entry.inputBytes = sum; scope.notify();
  } catch { /* Optional size diagnostics cannot replace source validation. */ }
  finally { if (timer) clearTimeout(timer); }
}

/** @internal Passive parent/issuer observation. Child IPC does not issue this
 * storage view. No paths, inventory digests, keys or callbacks enter the sink. */
export function recordLocalRuntimeGenerationRetentionObservation(value: LocalRuntimeGenerationRetentionObservation): void {
  const scope = current.getStore(); if (!scope || scope.state !== 'active') return;
  try {
    if (!value || typeof value !== 'object' || isProxy(value)) return;
    const fields = Object.getOwnPropertyDescriptors(value);
    const names = ['state', ...retentionNumbers];
    const optional = 'lastInventoryBudgetRefusal';
    const currentnessOptional = ['inventoryCurrentnessRefusals', 'lastInventoryCurrentnessRefusal'];
    if (Reflect.ownKeys(fields).some(key => typeof key !== 'string' || ![...names, optional, ...currentnessOptional].includes(key))
      || names.some(name => !fields[name] || !Object.hasOwn(fields[name], 'value'))) return;
    let lastInventoryBudgetRefusal: LocalRuntimeGenerationRetentionObservation['lastInventoryBudgetRefusal'];
    if (Object.hasOwn(fields, optional)) {
      const field = fields[optional]; if (!field || !Object.hasOwn(field, 'value')) return;
      const value: unknown = field.value;
      if (!value || typeof value !== 'object' || isProxy(value) || Array.isArray(value)) return;
      const detail = Object.getOwnPropertyDescriptors(value), keys = ['limit', 'observed', 'maximum'];
      if (Reflect.ownKeys(detail).length !== keys.length || keys.some(key => !detail[key] || !Object.hasOwn(detail[key], 'value'))) return;
      const limit: unknown = detail.limit?.value, observed: unknown = detail.observed?.value, maximum: unknown = detail.maximum?.value;
      if (limit !== 'entries' && limit !== 'bytes' && limit !== 'depth') return;
      if (typeof observed !== 'number' || !Number.isSafeInteger(observed) || observed < 0
        || typeof maximum !== 'number' || !Number.isSafeInteger(maximum) || maximum < 0 || observed <= maximum) return;
      lastInventoryBudgetRefusal = Object.freeze({ limit, observed, maximum });
    }
    let inventoryCurrentnessRefusals: number | undefined;
    if (Object.hasOwn(fields, 'inventoryCurrentnessRefusals')) {
      const field = fields.inventoryCurrentnessRefusals, amount: unknown = field?.value;
      if (!field || !Object.hasOwn(field, 'value') || typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 0) return;
      inventoryCurrentnessRefusals = amount;
    }
    let lastInventoryCurrentnessRefusal: Readonly<LocalRuntimeGenerationInventoryCurrentnessObservation> | undefined;
    if (Object.hasOwn(fields, 'lastInventoryCurrentnessRefusal')) {
      if (inventoryCurrentnessRefusals === undefined || inventoryCurrentnessRefusals === 0) return;
      const field = fields.lastInventoryCurrentnessRefusal;
      if (!field || !Object.hasOwn(field, 'value')) return;
      const value: unknown = field.value;
      if (!value || typeof value !== 'object' || isProxy(value) || Array.isArray(value)) return;
      const detail = Object.getOwnPropertyDescriptors(value), phase: unknown = detail.phase?.value;
      if (!detail.phase || !Object.hasOwn(detail.phase, 'value')) return;
      const allowed = phase === 'inventory-compare' ? ['phase', 'digestMatches', 'logicalBytesMatch', 'changes']
        : phase === 'inventory-observation' ? ['phase', 'budget'] : ['phase'];
      if (!['directory-before', 'inventory-observation', 'inventory-compare', 'directory-after'].some(p => p === phase)
        || Reflect.ownKeys(detail).some(key => typeof key !== 'string' || !allowed.includes(key))) return;
      if (phase === 'inventory-compare') {
        const digest = detail.digestMatches, bytes = detail.logicalBytesMatch;
        if (!digest || !bytes || !Object.hasOwn(digest, 'value') || !Object.hasOwn(bytes, 'value')
          || typeof digest.value !== 'boolean' || typeof bytes.value !== 'boolean' || digest.value && bytes.value) return;
        let changes: LocalRuntimeGenerationInventoryCurrentnessObservation['changes'];
        if (Object.hasOwn(detail, 'changes')) {
          const field = detail.changes;
          if (!field || !Object.hasOwn(field, 'value')) return;
          const value: unknown = field.value;
          if (!value || typeof value !== 'object' || isProxy(value) || Array.isArray(value)) return;
          const d = Object.getOwnPropertyDescriptors(value), keys = ['addedFiles', 'removedFiles', 'changedFiles',
            'addedDirectories', 'removedDirectories', 'changedDirectories', 'familyMask', 'logicalBytesDirection'];
          if (Reflect.ownKeys(d).length !== keys.length || keys.some(key => !d[key] || !Object.hasOwn(d[key], 'value'))) return;
          const count = (key: string): number => {
            const n: unknown = d[key]?.value;
            if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) throw new Error('INVALID_OBSERVATION');
            return n;
          };
          const direction: unknown = d.logicalBytesDirection?.value;
          if (direction !== 'same' && direction !== 'increase' && direction !== 'decrease') return;
          changes = Object.freeze({ addedFiles: count('addedFiles'), removedFiles: count('removedFiles'), changedFiles: count('changedFiles'),
            addedDirectories: count('addedDirectories'), removedDirectories: count('removedDirectories'), changedDirectories: count('changedDirectories'),
            familyMask: count('familyMask'), logicalBytesDirection: direction });
          const total = changes.addedFiles + changes.removedFiles + changes.changedFiles + changes.addedDirectories + changes.removedDirectories + changes.changedDirectories;
          if (!Number.isSafeInteger(total) || total < 1 || changes.familyMask < 1 || changes.familyMask > 8191
            || digest.value || bytes.value !== (direction === 'same')) return;
        }
        lastInventoryCurrentnessRefusal = Object.freeze({ phase, digestMatches: digest.value, logicalBytesMatch: bytes.value,
          ...(changes ? { changes } : {}) });
      } else if (phase === 'inventory-observation') {
        let budget: LocalRuntimeGenerationInventoryCurrentnessObservation['budget'];
        if (Object.hasOwn(detail, 'budget')) {
          const budgetField = detail.budget;
          if (!budgetField || !Object.hasOwn(budgetField, 'value')) return;
          const value: unknown = budgetField.value;
          if (!value || typeof value !== 'object' || isProxy(value) || Array.isArray(value)) return;
          const d = Object.getOwnPropertyDescriptors(value), keys = ['limit', 'observed', 'maximum'];
          if (Reflect.ownKeys(d).length !== 3 || keys.some(key => !d[key] || !Object.hasOwn(d[key], 'value'))) return;
          const limit: unknown = d.limit?.value, observed: unknown = d.observed?.value, maximum: unknown = d.maximum?.value;
          if (limit !== 'entries' && limit !== 'bytes' && limit !== 'depth' || typeof observed !== 'number' || !Number.isSafeInteger(observed)
            || typeof maximum !== 'number' || !Number.isSafeInteger(maximum) || maximum < 0 || observed <= maximum) return;
          budget = Object.freeze({ limit, observed, maximum });
        }
        lastInventoryCurrentnessRefusal = Object.freeze({ phase, ...(budget ? { budget } : {}) });
      } else if (phase === 'directory-before' || phase === 'directory-after') {
        lastInventoryCurrentnessRefusal = Object.freeze({ phase });
      } else return;
    }
    const state: unknown = fields.state?.value;
    if (state !== 'open' && state !== 'closing' && state !== 'closed') return;
    const number = (name: typeof retentionNumbers[number]): number => {
      const amount: unknown = fields[name]?.value;
      if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 0) throw new TypeError('Invalid retention counter');
      return amount;
    };
    scope.generationRetention = Object.freeze({ state,
      allocatedGenerations: number('allocatedGenerations'), completedGenerations: number('completedGenerations'),
      chargedBytes: number('chargedBytes'), activePins: number('activePins'), maximumGenerations: number('maximumGenerations'),
      maximumStoredBytes: number('maximumStoredBytes'), maximumPins: number('maximumPins'),
      generationCountRefusals: number('generationCountRefusals'), storedBytesRefusals: number('storedBytesRefusals'),
      inventoryRefusals: number('inventoryRefusals'), pinRefusals: number('pinRefusals'), releasedPins: number('releasedPins'),
      ...(lastInventoryBudgetRefusal ? { lastInventoryBudgetRefusal } : {}),
      ...(inventoryCurrentnessRefusals === undefined ? {} : { inventoryCurrentnessRefusals }),
      ...(lastInventoryCurrentnessRefusal ? { lastInventoryCurrentnessRefusal } : {}) });
    scope.notify();
  } catch { /* Optional progress never changes retention outcomes. */ }
}

/** @internal Observer-only parent data. A malformed sample is ignored without
 * invoking accessors; it cannot change retention or compilation outcomes. */
export function recordLocalRuntimeRootReferenceObservation(value: LocalRuntimeRootReferenceObservation): void {
  const scope = current.getStore(); if (!scope || scope.state !== 'active') return;
  try {
    const fields = Object.getOwnPropertyDescriptors(value), names = ['state', 'lastCleanFallback', ...rootNumbers];
    if (Reflect.ownKeys(fields).length !== names.length || names.some(name => !fields[name] || !Object.hasOwn(fields[name], 'value'))) return;
    const state: unknown = fields.state?.value, fallback: unknown = fields.lastCleanFallback?.value;
    if (state !== 'open' && state !== 'closing' && state !== 'closed') return;
    if (fallback !== 'none' && fallback !== 'pin-capacity' && fallback !== 'candidate-capacity') return;
    const number = (name: typeof rootNumbers[number]) => {
      const amount: unknown = fields[name]?.value;
      if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 0) throw new TypeError('Invalid root counter');
      return amount;
    };
    const servingRoots = number('servingRoots'); if (servingRoots > 1) return;
    scope.generationRoots = Object.freeze({ state, lastCleanFallback: fallback, servingRoots,
      boundRoots: number('boundRoots'), pendingPreparations: number('pendingPreparations'), retiredRoots: number('retiredRoots'),
      pinCapFallbacks: number('pinCapFallbacks'), candidateCapFallbacks: number('candidateCapFallbacks') });
    scope.notify();
  } catch { /* Diagnostics cannot grant a join or change the owner's result. */ }
}
