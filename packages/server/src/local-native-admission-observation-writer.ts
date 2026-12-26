import { randomUUID } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { type FileHandle, lstat, mkdir, open, opendir, rename, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { isProxy } from 'node:util/types';
import type { CompilationObservation } from '@archimancy/compiler';

// Keep the storage worker independent of runtime compiler imports. Its complete
// closed vocabulary is contract-tested against the producer through durable I/O.
const phases = new Set(['issuer', 'discovery', 'source-inventory', 'source-web-capture', 'source-migration-inventory', 'source-web-module-analysis', 'source-web-native-imports', 'compile-emit', 'bundling', 'preflight', 'preflight-integrity', 'preflight-in-process', 'preflight-parser-single', 'preflight-parser-batch', 'preflight-child-byte-checks', 'preflight-child-lexical', 'preflight-child-import-probe', 'artifact-inventory', 'launch-proof', 'lowering', 'cache-revalidation', 'cache-hit', 'cache-miss', 'compile-cache-hit', 'compile-cache-miss', 'compile-cache-disabled', 'web-build', 'web-build-cache-hit', 'web-build-cache-miss', 'web-build-cache-disabled', 'web-build-cache-entry-corrupt', 'web-build-cache-source-changed', 'web-build-cache-nondeterministic', 'web-build-cache-unavailable', 'LOCAL_COMPILE_CACHE_ENTRY_CORRUPT', 'LOCAL_COMPILE_CACHE_SOURCE_CHANGED', 'LOCAL_COMPILE_CACHE_NONDETERMINISTIC', 'LOCAL_COMPILE_CACHE_UNAVAILABLE', 'cache-http-discovery-unavailable', 'cache-http-callback-unavailable', 'cache-http-context-unavailable', 'cache-http-config-unavailable', 'cache-http-unit-unavailable', 'cache-http-layout-refused', 'cache-http-input-refused', 'cache-http-build-refused', 'cache-http-transform-refused', 'cache-http-witness-refused', 'cache-http-resolution-refused', 'cache-http-directories-refused', 'cache-http-freshness-refused', 'cache-http-replay-refused', 'cache-http-storage-refused', 'cache-http-stored', 'refresh', 'apply-readiness', 'ready-commit', 'artifact-emission', 'emit-agents', 'emit-http', 'emit-migrations', 'emit-mcp', 'emit-processors', 'emit-jobs', 'emit-managed-models', 'emit-lakehouse', 'emit-workflows', 'emit-reactive', 'emit-satellites', 'emit-host', 'retained-packing', 'artifact-storage', 'discovery-evaluation', 'callback-preparation', 'callback-preparation-build', 'callback-preparation-unclosed', 'compiler-unit-proof', 'compiler-unit-layout', 'compiler-unit-layout-identity', 'compiler-unit-layout-identity-applied', 'compiler-unit-layout-identity-changed', 'compiler-unit-layout-identity-absent', 'query-discovery-reuse-applied', 'query-warm-closure', 'query-warm-emission', 'query-warm-publication-wait', 'query-discovery-reuse-no-prior', 'query-discovery-reuse-module-loads', 'compiler-unit-files', 'runtime-footprint-finalize', 'runtime-footprint-observer', 'runtime-footprint-members', 'runtime-footprint-capture', 'runtime-footprint-compare', 'runtime-footprint-encode', 'runtime-footprint-close', 'query-compiler-request', 'query-warm-exchange', 'query-byte-composition', 'query-artifact-projection', 'query-native-preparation', 'query-preparation', 'query-reproof', 'query-selection-proof', 'query-private-source-proof', 'query-runtime-source-proof', 'query-full-preflight', 'query-native-lowering', 'query-native-artifact-proof', 'query-output-candidate-proof', 'query-native-artifact-metadata', 'query-native-baseline-proof', 'query-native-workload-lowering', 'query-native-replacement-check', 'query-native-launch-context', 'query-native-launch-proof', 'launch-file-verification-v1', 'launch-file-verification-v2', 'query-native-value-comparison', 'query-discovery-resolver-pair', 'query-discovery-baseline-build', 'query-discovery-edited-build', 'query-discovery-retained-build', 'query-discovery-witness', 'discovery-reuse-reproof', 'discovery-reuse-changed', 'discovery-reuse-applied', 'query-compiler-prestart-joined', 'query-compiler-prestart-absent']);
const memoryKeys = ['rssBytes', 'heapUsedBytes', 'heapTotalBytes', 'externalBytes', 'arrayBufferBytes', 'maximumRssKiB'];
const maximumHistoryRecords = 256, maximumHistoryBytes = 512 * 1024, maximumQueuedHistoryRecords = 16;
const maximumSnapshotBytes = 128 * 1024, diagnosticIoBudgetMs = 250;
// Independent supplier host policy: at most eight permanent admission slots.
// Owned history/latest/temp payload is <=6 MiB per root, plus eight UUID-only
// reservation records. Foreign content is counted, never adopted or deleted.
const maximumRetainedObservations = 8, retentionSlotsDirectory = '.retention-slots';
const retentionCap = Object.freeze({});
export interface LocalNativeAdmissionObservationSinkStatus {
  readonly state: 'active' | 'closed' | 'unavailable';
  readonly reason: 'none' | 'io-failure' | 'io-timeout' | 'retention-cap';
  readonly snapshotsAccepted: number; readonly snapshotsRejected: number;
  readonly latestSequence: number; readonly historyRecords: number; readonly historyBytes: number;
  readonly historyDropped: number; readonly historyCapped: boolean; readonly flushed: boolean;
}
export interface LocalNativeAdmissionObservationSink {
  /** Synchronous and passive; copies only the closed numeric observation schema. */
  capture(snapshot: CompilationObservation): void;
  status(): LocalNativeAdmissionObservationSinkStatus;
  /** Stops captures immediately. Prioritizes pending latest over optional history,
   * and resolves within the diagnostic budget even if filesystem work hangs. */
  close(): Promise<LocalNativeAdmissionObservationSinkStatus>;
}
interface Packet { sequence: number; text: string; bytes: number; }
function ownData(value: unknown, required: readonly string[], optional: readonly string[] = []): Record<string, unknown> {
  if (!value || typeof value !== 'object' || isProxy(value) || Array.isArray(value)) throw new Error('INVALID_OBSERVATION');
  const descriptors = Object.getOwnPropertyDescriptors(value), keys = Reflect.ownKeys(descriptors);
  if (keys.some(key => typeof key !== 'string' || ![...required, ...optional].includes(key))
    || required.some(key => !Object.hasOwn(descriptors, key))) throw new Error('INVALID_OBSERVATION');
  const result: Record<string, unknown> = Object.create(null);
  for (const key of keys) {
    if (typeof key !== 'string') throw new Error('INVALID_OBSERVATION');
    const descriptor = descriptors[key];
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw new Error('INVALID_OBSERVATION');
    result[key] = descriptor.value;
  }
  return result;
}
function number(value: unknown, integer = false): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > Number.MAX_SAFE_INTEGER
    || (integer && !Number.isSafeInteger(value))) throw new Error('INVALID_OBSERVATION');
  return value;
}
function numericMemory(value: unknown) {
  const data = ownData(value, memoryKeys);
  return Object.fromEntries(memoryKeys.map(key => [key, number(data[key], true)]));
}
function numericPhaseCpu(value: unknown) {
  const data = ownData(value, ['userMs', 'systemMs', 'measuredCalls', 'unavailableCalls']);
  return { userMs: number(data.userMs), systemMs: number(data.systemMs),
    measuredCalls: number(data.measuredCalls, true), unavailableCalls: number(data.unavailableCalls, true) };
}
function jsonData(value: unknown): unknown {
  if (Array.isArray(value)) { const result = value.map(jsonData); Object.setPrototypeOf(result, null); return result; }
  if (value && typeof value === 'object') {
    const result: Record<string, unknown> = Object.create(null);
    for (const [key, item] of Object.entries(value)) result[key] = jsonData(item);
    return result;
  }
  return value;
}
// Independent closed worker codec: no runtime compiler import or unit preload.
/** Independent path-free decoder. Progress never becomes a final footprint. */
function numericRootRefusal(value:unknown):unknown {
 const row=ownData(value,['predicate','target','format','targetStore','suffix','unitRelation','parent','specifier','roots']);
 const selected=(value:unknown,values:readonly string[])=>{if(typeof value!=='string'||!values.includes(value))throw new Error('INVALID_OBSERVATION');return value;};
 const roles=['compiler','dependencies','source','workspace-dependencies','source-dependencies','discovery'];
 if(!Array.isArray(row.roots)||isProxy(row.roots)||row.roots.length>roles.length||Reflect.ownKeys(row.roots).length!==row.roots.length+1)throw new Error('INVALID_OBSERVATION');
 const seen=new Set<string>(),roots=[];
 for(let i=0;i<row.roots.length;i++){
  const field=Object.getOwnPropertyDescriptor(row.roots,String(i));if(!field?.enumerable||!Object.hasOwn(field,'value'))throw new Error('INVALID_OBSERVATION');
  const item=ownData(field.value,['role','up']),role=selected(item.role,roles),up=number(item.up,true);
  if(seen.has(role)||up>128)throw new Error('INVALID_OBSERVATION');seen.add(role);roots.push({role,up});
 }
 return {predicate:selected(row.predicate,['normalization','lexical','physical']),target:selected(row.target,['javascript','json','native','wasm','other']),format:selected(row.format,['module','commonjs','json']),targetStore:selected(row.targetStore,['node-modules','other']),suffix:selected(row.suffix,['none','query','fragment','query-and-fragment']),unitRelation:selected(row.unitRelation,['module-coordinate','toolchain-coordinate','unqualified-code-coordinate','other']),parent:selected(row.parent,['compiler-unit','selected-root','outside','builtin','unobserved','ambiguous']),specifier:selected(row.specifier,['relative','file','absolute','bare','builtin','unobserved','ambiguous']),roots};
}

function numericRuntimeFootprint(value:unknown):unknown {
  if(!value||typeof value!=='object'||isProxy(value))throw new Error('INVALID_OBSERVATION');
  const row=ownData(value,['state'],['compilerUnit','check','diagnostics']);
  if(row.state==='complete'){
    if(Object.keys(row).length!==2||(row.compilerUnit!=='present'&&row.compilerUnit!=='absent'))throw new Error('INVALID_OBSERVATION');
    return {state:row.state,compilerUnit:row.compilerUnit};
  }
  if(row.state!=='unavailable'||Object.hasOwn(row,'compilerUnit')||(typeof row.check!=='string'||!['unobserved','unsupported','root','capacity','currentness'].includes(row.check)))throw new Error('INVALID_OBSERVATION');
  if(!Object.hasOwn(row,'diagnostics'))return {state:row.state,check:row.check};
  if(!row.diagnostics||typeof row.diagnostics!=='object'||isProxy(row.diagnostics))throw new Error('INVALID_OBSERVATION');
  const numericKeys=['metadataBytes','witnessCount','observedReadBytes','files','resolutions','unobserved','missingDirect','unsupportedMembers'];
  const diag=ownData(row.diagnostics,[...numericKeys,'subphase','checks','misses','targets'],['rootRefusal']);
  const subphases=['scope','compiler-unit','discovery','budget-arm','observer','require-resolution','bundle-member','bundle-digest','initial-currentness','transitive-members','direct-members','descriptor-capture','descriptor-compare','final-currentness','encode','descriptor-close','budget-join'];
  if((typeof diag.subphase!=='string'||!subphases.includes(diag.subphase)))throw new Error('INVALID_OBSERVATION');
  const bounded=(value:unknown,maximum=65535)=>{const result=number(value,true);if(result>maximum)throw new Error('INVALID_OBSERVATION');return result;};
  const checks=['compiler-unit-unavailable','compiler-unit-installation','compiler-unit-manifest','compiler-unit-layout','compiler-unit-member','compiler-unit-asset','compiler-unit-currentness','compiler-unit-closed','compiler-unit-busy','closed','read','capacity','metadata-capacity','resolve-shape','load-shape','source-budget','source-unavailable','unit-non-module-asset','unit-unlisted-module','format-unsupported','root','root-normalization','root-lexical','root-physical','next-resolve-threw','next-load-threw','no-file-load','resolve-without-load'];
  const misses=['input-changed','probe-changed','symlink-changed','virtual-changed','resolution-changed','supplier-changed','options-changed','output-corrupt','witness-bound','read-indeterminate','configuration-unclosed','resolution-unclosed','plugin-unclosed'];
  const kinds=['javascript','json','native','wasm','other'];
  const entries=(value:unknown,vocabulary:readonly string[],target=false)=>{
    if(!Array.isArray(value)||isProxy(value)||value.length>vocabulary.length||Reflect.ownKeys(value).length!==value.length+1)throw new Error('INVALID_OBSERVATION');
    const fields=Object.getOwnPropertyDescriptors(value),seen=new Set<string>();
    return Array.from({length:value.length},(_,index)=>{
      const field=fields[String(index)];if(!field||!Object.hasOwn(field,'value')||!field.value||typeof field.value!=='object'||isProxy(field.value))throw new Error('INVALID_OBSERVATION');
      const row=ownData(field.value,target?['kind','loaded','unobserved']:['code','count']);const name=target?row.kind:row.code;
      if(typeof name!=='string'||!vocabulary.includes(name)||seen.has(name))throw new Error('INVALID_OBSERVATION');seen.add(name);
      return target?{kind:name,loaded:bounded(row.loaded),unobserved:bounded(row.unobserved)}:{code:name,count:bounded(row.count)};
    });
  };
  return {state:row.state,check:row.check,diagnostics:{subphase:diag.subphase,
    metadataBytes:bounded(diag.metadataBytes,4*1024*1024),witnessCount:bounded(diag.witnessCount,16384),observedReadBytes:bounded(diag.observedReadBytes,256*1024*1024),
    ...Object.fromEntries(['files','resolutions','unobserved','missingDirect','unsupportedMembers'].map(key=>[key,bounded(diag[key])])),
    checks:entries(diag.checks,checks),misses:entries(diag.misses,misses),targets:entries(diag.targets,kinds,true),...(Object.hasOwn(diag,'rootRefusal')?{rootRefusal:numericRootRefusal(diag.rootRefusal)}:{})}};
}

function numericObservation(value: unknown, child = false): unknown {
  const data = ownData(value, ['apiVersion', 'state', 'elapsedMs', 'process', 'phases'], child ? ['memory'] : ['memory', 'compilerProcess', 'generationRetention', 'generationRoots']);
  if (data.apiVersion !== 'archimancy.compilationObservation/v1alpha1'
    || typeof data.state !== 'string' || !['active', 'complete', 'failed'].includes(data.state)) throw new Error('INVALID_OBSERVATION');
  const process = ownData(data.process, ['mainThread', 'threadId']);
  if (typeof process.mainThread !== 'boolean') throw new Error('INVALID_OBSERVATION');
  if (!Array.isArray(data.phases) || data.phases.length > phases.size) throw new Error('INVALID_OBSERVATION');
  const array = Object.getOwnPropertyDescriptors(data.phases), length = data.phases.length;
  if (Reflect.ownKeys(array).some(key => key !== 'length' && (typeof key !== 'string' || !/^(0|[1-9][0-9]*)$/.test(key) || Number(key) >= length))) throw new Error('INVALID_OBSERVATION');
  const seen = new Set<string>();
  const rows = Array.from({ length }, (_, index) => {
    const descriptor = array[String(index)];
    if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw new Error('INVALID_OBSERVATION');
    const row = ownData(descriptor.value, ['phase', 'calls', 'active', 'failures', 'inclusiveMs', 'firstStartedMs'], ['lastFinishedMs', 'maximumBoundaryMemory', 'inputBytes', 'processCpu']);
    if (typeof row.phase !== 'string' || !phases.has(row.phase) || seen.has(row.phase)) throw new Error('INVALID_OBSERVATION');
    seen.add(row.phase);
    return { phase: row.phase, calls: number(row.calls, true), active: number(row.active, true), failures: number(row.failures, true),
      inclusiveMs: number(row.inclusiveMs), firstStartedMs: number(row.firstStartedMs),
      ...(Object.hasOwn(row, 'lastFinishedMs') ? { lastFinishedMs: number(row.lastFinishedMs) } : {}),
      ...(Object.hasOwn(row, 'inputBytes') ? { inputBytes: number(row.inputBytes, true) } : {}),
      ...(Object.hasOwn(row, 'processCpu') ? { processCpu: numericPhaseCpu(row.processCpu) } : {}),
      ...(Object.hasOwn(row, 'maximumBoundaryMemory') ? { maximumBoundaryMemory: numericMemory(row.maximumBoundaryMemory) } : {}) };
  });
  let generationRetention: unknown;
  if (Object.hasOwn(data, 'generationRetention')) {
    const keys = ['allocatedGenerations', 'completedGenerations', 'chargedBytes', 'activePins', 'maximumGenerations',
      'maximumStoredBytes', 'maximumPins', 'generationCountRefusals', 'storedBytesRefusals', 'inventoryRefusals', 'pinRefusals', 'releasedPins'];
    const retention = ownData(data.generationRetention, ['state', ...keys], ['lastInventoryBudgetRefusal', 'inventoryCurrentnessRefusals', 'lastInventoryCurrentnessRefusal']);
    if (retention.state !== 'open' && retention.state !== 'closing' && retention.state !== 'closed') throw new Error('INVALID_OBSERVATION');
    let lastInventoryBudgetRefusal: unknown;
    if (Object.hasOwn(retention, 'lastInventoryBudgetRefusal')) {
      const detail = ownData(retention.lastInventoryBudgetRefusal, ['limit', 'observed', 'maximum']);
      if (detail.limit !== 'entries' && detail.limit !== 'bytes' && detail.limit !== 'depth') throw new Error('INVALID_OBSERVATION');
      const observed = number(detail.observed, true), maximum = number(detail.maximum, true);
      if (observed <= maximum) throw new Error('INVALID_OBSERVATION');
      lastInventoryBudgetRefusal = { limit: detail.limit, observed, maximum };
    }
    const inventoryCurrentnessRefusals = Object.hasOwn(retention, 'inventoryCurrentnessRefusals') ? number(retention.inventoryCurrentnessRefusals, true) : undefined;
    let lastInventoryCurrentnessRefusal: unknown;
    if (Object.hasOwn(retention, 'lastInventoryCurrentnessRefusal')) {
      if (!inventoryCurrentnessRefusals) throw new Error('INVALID_OBSERVATION');
      const detail = ownData(retention.lastInventoryCurrentnessRefusal, ['phase'], ['digestMatches', 'logicalBytesMatch', 'budget', 'changes']);
      if (detail.phase === 'inventory-compare') {
        if (typeof detail.digestMatches !== 'boolean' || typeof detail.logicalBytesMatch !== 'boolean'
          || detail.digestMatches && detail.logicalBytesMatch || Object.hasOwn(detail, 'budget')) throw new Error('INVALID_OBSERVATION');
        let changes: unknown;
        if (Object.hasOwn(detail, 'changes')) {
          const c = ownData(detail.changes, ['addedFiles', 'removedFiles', 'changedFiles',
            'addedDirectories', 'removedDirectories', 'changedDirectories', 'familyMask', 'logicalBytesDirection']);
          const direction = c.logicalBytesDirection;
          if (direction !== 'same' && direction !== 'increase' && direction !== 'decrease') throw new Error('INVALID_OBSERVATION');
          const counts = { addedFiles: number(c.addedFiles, true), removedFiles: number(c.removedFiles, true), changedFiles: number(c.changedFiles, true),
            addedDirectories: number(c.addedDirectories, true), removedDirectories: number(c.removedDirectories, true), changedDirectories: number(c.changedDirectories, true) };
          const total = Object.values(counts).reduce((sum, count) => sum + count, 0), familyMask = number(c.familyMask, true);
          if (!Number.isSafeInteger(total) || total < 1 || familyMask < 1 || familyMask > 8191
            || detail.digestMatches || detail.logicalBytesMatch !== (direction === 'same')) throw new Error('INVALID_OBSERVATION');
          changes = { ...counts, familyMask, logicalBytesDirection: direction };
        }
        lastInventoryCurrentnessRefusal = { phase: detail.phase, digestMatches: detail.digestMatches, logicalBytesMatch: detail.logicalBytesMatch,
          ...(changes === undefined ? {} : { changes }) };
      } else if (detail.phase === 'inventory-observation') {
        if (Object.hasOwn(detail, 'digestMatches') || Object.hasOwn(detail, 'logicalBytesMatch') || Object.hasOwn(detail, 'changes')) throw new Error('INVALID_OBSERVATION');
        let budget: unknown;
        if (Object.hasOwn(detail, 'budget')) {
          const b = ownData(detail.budget, ['limit', 'observed', 'maximum']);
          if (b.limit !== 'entries' && b.limit !== 'bytes' && b.limit !== 'depth') throw new Error('INVALID_OBSERVATION');
          const observed = number(b.observed, true), maximum = number(b.maximum, true);
          if (observed <= maximum) throw new Error('INVALID_OBSERVATION');
          budget = { limit: b.limit, observed, maximum };
        }
        lastInventoryCurrentnessRefusal = { phase: detail.phase, ...(budget === undefined ? {} : { budget }) };
      } else if ((detail.phase === 'directory-before' || detail.phase === 'directory-after') && Reflect.ownKeys(detail).length === 1) {
        lastInventoryCurrentnessRefusal = { phase: detail.phase };
      } else throw new Error('INVALID_OBSERVATION');
    }
    generationRetention = { state: retention.state, ...Object.fromEntries(keys.map(key => [key, number(retention[key], true)])),
      ...(lastInventoryBudgetRefusal === undefined ? {} : { lastInventoryBudgetRefusal }),
      ...(inventoryCurrentnessRefusals === undefined ? {} : { inventoryCurrentnessRefusals }),
      ...(lastInventoryCurrentnessRefusal === undefined ? {} : { lastInventoryCurrentnessRefusal }) };
  }
  let generationRoots: unknown;
  if (Object.hasOwn(data, 'generationRoots')) {
    const keys = ['boundRoots', 'pendingPreparations', 'servingRoots', 'retiredRoots', 'pinCapFallbacks', 'candidateCapFallbacks'];
    const roots = ownData(data.generationRoots, ['state', 'lastCleanFallback', ...keys]);
    if (roots.state !== 'open' && roots.state !== 'closing' && roots.state !== 'closed'
      || roots.lastCleanFallback !== 'none' && roots.lastCleanFallback !== 'pin-capacity' && roots.lastCleanFallback !== 'candidate-capacity'
      || number(roots.servingRoots, true) > 1) throw new Error('INVALID_OBSERVATION');
    generationRoots = { state: roots.state, lastCleanFallback: roots.lastCleanFallback,
      ...Object.fromEntries(keys.map(key => [key, number(roots[key], true)])) };
  }
  let compilerProcess: unknown;
  if (Object.hasOwn(data, 'compilerProcess')) {
    const process = ownData(data.compilerProcess, ['bundling'], ['observation','runtimeFootprint','rootRefusal']);
    if (!Array.isArray(process.bundling) || process.bundling.length > 256) throw new Error('INVALID_OBSERVATION');
    const fields = Object.getOwnPropertyDescriptors(process.bundling), seen = new Set<number>();
    const bundling = Array.from({ length: process.bundling.length }, (_, index) => {
      const field = fields[String(index)]; if (!field || !Object.hasOwn(field, 'value')) throw new Error('INVALID_OBSERVATION');
      const row = ownData(field.value, ['index', 'entryCount', 'outputPathDigest', 'durationMs'], ['queueMs', 'purpose', 'sampledGroupRssPeakBytes', 'sampledEsbuildRssPeakBytes']);
      const numberIndex = number(row.index, true);
      if (seen.has(numberIndex) || typeof row.outputPathDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(row.outputPathDigest)) throw new Error('INVALID_OBSERVATION');
      if (row.purpose !== undefined && row.purpose !== 'discovery' && row.purpose !== 'emission' && row.purpose !== 'source-reproof') throw new Error('INVALID_OBSERVATION');
      seen.add(numberIndex);
      return { index: numberIndex, entryCount: number(row.entryCount, true), outputPathDigest: row.outputPathDigest, durationMs: number(row.durationMs),
        ...(row.queueMs === undefined ? {} : { queueMs: number(row.queueMs) }),
        ...(row.purpose === undefined ? {} : { purpose: row.purpose }),
        ...(row.sampledGroupRssPeakBytes === undefined ? {} : { sampledGroupRssPeakBytes: number(row.sampledGroupRssPeakBytes, true) }),
        ...(row.sampledEsbuildRssPeakBytes === undefined ? {} : { sampledEsbuildRssPeakBytes: number(row.sampledEsbuildRssPeakBytes, true) }) };
    });
    compilerProcess = { bundling, ...(Object.hasOwn(process, 'observation') ? { observation: numericObservation(process.observation, true) } : {}),
      ...(Object.hasOwn(process,'runtimeFootprint')?{runtimeFootprint:numericRuntimeFootprint(process.runtimeFootprint)}:{}),
      ...(Object.hasOwn(process,'rootRefusal')?{rootRefusal:numericRootRefusal(process.rootRefusal)}:{}) };
  }
  return { apiVersion: data.apiVersion, state: data.state, elapsedMs: number(data.elapsedMs),
    process: { mainThread: process.mainThread, threadId: number(process.threadId, true) }, phases: rows,
    ...(Object.hasOwn(data, 'memory') ? { memory: numericMemory(data.memory) } : {}),
    ...(compilerProcess === undefined ? {} : { compilerProcess }),
    ...(generationRetention === undefined ? {} : { generationRetention }),
    ...(generationRoots === undefined ? {} : { generationRoots }) };
}
export function encodeLocalNativeAdmissionObservation(value: unknown, sequence: number): string {
  const text = JSON.stringify(jsonData({ apiVersion: 'archimancy.localNativeAdmissionObservation/v1alpha1', sequence,
    observation: numericObservation(value) })) + '\n';
  if (Buffer.byteLength(text) > maximumSnapshotBytes) throw new Error('INVALID_OBSERVATION');
  return text;
}

const same = (first: Stats, second: Stats) => first.dev === second.dev && first.ino === second.ino;
function privateDirectory(value: Stats): void {
  if (!value.isDirectory() || value.isSymbolicLink() || (value.mode & 0o777) !== 0o700 || value.uid !== process.getuid?.()) throw new Error('PRIVATE_DIRECTORY_INVALID');
}
function privateFile(value: Stats): void {
  if (!value.isFile() || value.isSymbolicLink() || (value.mode & 0o777) !== 0o600 || value.uid !== process.getuid?.() || value.nlink !== 1) throw new Error('PRIVATE_FILE_INVALID');
}
const timedOut = Object.freeze({});
async function withinDiagnosticIoBudget<T>(work: Promise<T>, budgetMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([work, new Promise<never>((_resolve, reject) => { timer = setTimeout(() => reject(timedOut), budgetMs); })]);
  } finally { if (timer) clearTimeout(timer); }
}

/** @internal Diagnostics only: no leases, admission records, compiler proofs or
 * arbitrary application values. Two retained files per observation; latest stays
 * cumulative after bounded history stops. An in-flight atomic publish uses one
 * additional private temporary file. A permanent exclusive slot per purpose prevents a ninth
 * directory; existing legacy/foreign entries count conservatively. Failed slots
 * remain consumed, with no automatic deletion or reuse. Concurrent version-old
 * writers that do not reserve slots are outside this qualification. Every operation has a handled rejection;
 * timeout abandons diagnostics and closes late handles without joining admission.
 * The fixed diagnostic Worker calls this writer; asynchronous durability can
 * still lag process death, disk failure or a stall in that Worker itself. */
export interface LocalNativeAdmissionObservationWriter extends Omit<LocalNativeAdmissionObservationSink, 'capture'> {
  capture(snapshot: unknown, acceptedSequence?: number): void;
}

/** @internal Fixed supplier namespaces; no app/message-selected path. Each
 * purpose has its own eight permanent evidence slots, with no implicit deletion. */
export type LocalNativeObservationPurpose = 'admission' | 'update';
export function localNativeObservationDirectory(purpose: LocalNativeObservationPurpose): string {
  if (purpose === 'admission') return 'admission-observations';
  if (purpose === 'update') return 'update-observations';
  throw new Error('INVALID_DIAGNOSTIC_PURPOSE');
}

export async function createLocalNativeAdmissionObservationWriter(privateArtifactRoot: string,
  purpose: LocalNativeObservationPurpose = 'admission', ioBudgetMs = diagnosticIoBudgetMs): Promise<LocalNativeAdmissionObservationWriter> {
  const directoryName = localNativeObservationDirectory(purpose);
  const bounded = <T>(work: Promise<T>) => withinDiagnosticIoBudget(work, ioBudgetMs);
  const boundedOpen = (path: string, flags: number, mode?: number): Promise<FileHandle> => {
    let expired = false;
    const opening = open(path, flags, mode);
    void opening.then(handle => { if (expired || unavailable) void handle.close().catch(() => {}); }, () => {});
    return bounded(opening).catch(cause => { expired = true; throw cause; });
  };
  const boundedOpendir = (path: string): Promise<Awaited<ReturnType<typeof opendir>>> => {
    let expired = false;
    const opening = opendir(path);
    void opening.then(handle => { if (expired || unavailable) void handle.close().catch(() => {}); }, () => {});
    return bounded(opening).catch(cause => { expired = true; throw cause; });
  };
  const status: { -readonly [K in keyof LocalNativeAdmissionObservationSinkStatus]: LocalNativeAdmissionObservationSinkStatus[K] } = { state: 'active', reason: 'none', snapshotsAccepted: 0, snapshotsRejected: 0, latestSequence: 0,
    historyRecords: 0, historyBytes: 0, historyDropped: 0, historyCapped: false, flushed: false };
  let unavailable = false, stopped = false, history: FileHandle | undefined, directory: FileHandle | undefined;
  let reservation: FileHandle | undefined, quotaDirectory: FileHandle | undefined;
  let scanning: Awaited<ReturnType<typeof opendir>> | undefined;
  let directoryPath = '', latestIdentity: Stats | undefined, historyIdentity: Stats | undefined;
  const ownedDirectories: { path: string; identity: Stats }[] = [];
  const queue: Packet[] = [];
  let pendingLatest: Packet | undefined, running: Promise<void> | undefined, closing: Promise<LocalNativeAdmissionObservationSinkStatus> | undefined;
  let historyAccepted = 0, historyAcceptedBytes = 0, lastAcceptedSequence = 0;
  const view = (): LocalNativeAdmissionObservationSinkStatus => Object.freeze({ ...status });
  const dispose = () => {
    for (const handle of [history, directory, reservation, quotaDirectory, scanning]) if (handle) void handle.close().catch(() => {});
  };
  const fail = (cause: unknown) => {
    if (unavailable) { dispose(); return; }
    unavailable = true; stopped = true; status.state = 'unavailable'; status.reason = cause === timedOut ? 'io-timeout' : cause === retentionCap ? 'retention-cap' : 'io-failure';
    status.historyDropped += queue.length; queue.length = 0; pendingLatest = undefined; dispose();
  };
  const assertDirectoriesCurrent = async () => {
    for (const owned of ownedDirectories) { const current = await bounded(lstat(owned.path)); privateDirectory(current); if (!same(current, owned.identity)) throw new Error('DIRECTORY_CHANGED'); }
  };
  const assertCurrent = async () => {
    await assertDirectoriesCurrent();
    if (!history || !historyIdentity) throw new Error('HISTORY_UNAVAILABLE');
    const held = await bounded(history.stat()), named = await bounded(lstat(join(directoryPath, 'history.jsonl')));
    privateFile(held); privateFile(named); if (!same(held, historyIdentity) || !same(held, named)) throw new Error('HISTORY_CHANGED');
  };
  const occupiedEntries = async (path: string, quota: boolean): Promise<number> => {
    scanning = await boundedOpendir(path);
    if (unavailable) { dispose(); return maximumRetainedObservations; }
    try {
      let occupied = 0;
      while (occupied < maximumRetainedObservations) {
        const entry = await bounded(scanning.read());
        if (unavailable) return maximumRetainedObservations;
        if (!entry) break;
        if (quota) {
          if (!/^[0-7]\.reservation$/.test(entry.name)) throw retentionCap;
          occupied++;
        } else if (entry.name !== retentionSlotsDirectory) occupied++;
      }
      return occupied;
    } finally { const scan = scanning; scanning = undefined; if (scan) await bounded(scan.close()).catch(() => {}); }
  };
  const reserveAdmissionDirectory = async (base: string, admissionId: string): Promise<boolean> => {
    await assertDirectoriesCurrent();
    const occupied = await occupiedEntries(base, false);
    if (unavailable) return false;
    if (occupied >= maximumRetainedObservations) throw retentionCap;
    const quota = join(base, retentionSlotsDirectory);
    await assertDirectoriesCurrent();
    if (unavailable) return false;
    try { await bounded(mkdir(quota, { mode: 0o700 })); } catch (cause) { if (!cause || typeof cause !== 'object' || Reflect.get(cause, 'code') !== 'EEXIST') throw cause; }
    const identity = await bounded(lstat(quota)); privateDirectory(identity); ownedDirectories.push({ path: quota, identity });
    await assertDirectoriesCurrent();
    if (unavailable) return false;
    if (await occupiedEntries(quota, true) >= maximumRetainedObservations) throw retentionCap;
    if (unavailable) return false;
    quotaDirectory = await boundedOpen(quota, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    if (unavailable) { dispose(); return false; }
    const heldQuota = await bounded(quotaDirectory.stat()); privateDirectory(heldQuota);
    if (!same(heldQuota, identity)) throw new Error('QUOTA_DIRECTORY_CHANGED');
    try {
      for (let slot = occupied; slot < maximumRetainedObservations; slot++) {
        await assertDirectoriesCurrent(); if (unavailable) return false;
        const path = join(quota, `${slot}.reservation`);
        try { reservation = await boundedOpen(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600); }
        catch (cause) { if (cause && typeof cause === 'object' && Reflect.get(cause, 'code') === 'EEXIST') continue; throw cause; }
        if (unavailable) { dispose(); return false; }
        const held = await bounded(reservation.stat()); privateFile(held);
        const named = await bounded(lstat(path)); privateFile(named); if (!same(held, named)) throw new Error('RESERVATION_CHANGED');
        await assertDirectoriesCurrent(); if (unavailable) return false;
        await bounded(reservation.writeFile(`${admissionId}\n`, 'utf8')); await bounded(reservation.sync());
        const after = await bounded(reservation.stat()), current = await bounded(lstat(path)); privateFile(after); privateFile(current);
        if (!same(held, after) || !same(held, current)) throw new Error('RESERVATION_CHANGED');
        await assertDirectoriesCurrent(); if (unavailable) return false;
        await bounded(quotaDirectory.sync());
        return !unavailable;
      }
      throw retentionCap;
    } finally {
      const heldReservation = reservation, heldQuotaDirectory = quotaDirectory;
      reservation = undefined; quotaDirectory = undefined;
      await bounded(Promise.all([heldReservation?.close(), heldQuotaDirectory?.close()])).catch(() => {});
    }
  };
  const setup = async () => {
    const root = await bounded(lstat(privateArtifactRoot)); privateDirectory(root); if (unavailable) return;
    ownedDirectories.push({ path: privateArtifactRoot, identity: root });
    for (const path of [join(privateArtifactRoot, 'owner-diagnostics'), join(privateArtifactRoot, 'owner-diagnostics', directoryName)]) {
      await assertDirectoriesCurrent(); if (unavailable) return;
      try { await bounded(mkdir(path, { mode: 0o700 })); } catch (cause) { if (!cause || typeof cause !== 'object' || Reflect.get(cause, 'code') !== 'EEXIST') throw cause; }
      const identity = await bounded(lstat(path)); privateDirectory(identity); ownedDirectories.push({ path, identity });
    }
    const base = join(privateArtifactRoot, 'owner-diagnostics', directoryName), admissionId = randomUUID();
    if (!await reserveAdmissionDirectory(base, admissionId)) return;
    await assertDirectoriesCurrent(); if (unavailable) return;
    directoryPath = join(base, admissionId);
    await bounded(mkdir(directoryPath, { mode: 0o700 }));
    const identity = await bounded(lstat(directoryPath)); privateDirectory(identity); ownedDirectories.push({ path: directoryPath, identity });
    const openedDirectory = await boundedOpen(directoryPath, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
    directory = openedDirectory; if (unavailable) { dispose(); return; }
    const heldDirectory = await bounded(directory.stat()); if (!same(heldDirectory, identity)) throw new Error('DIRECTORY_CHANGED');
    history = await boundedOpen(join(directoryPath, 'history.jsonl'), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    if (unavailable) { dispose(); return; }
    historyIdentity = await bounded(history.stat()); privateFile(historyIdentity);
    await assertCurrent(); await bounded(history.sync()); await bounded(directory.sync());
  };
  // Bound each individual setup filesystem step at ioBudgetMs instead of sharing
  // one 250ms deadline across ~25 syscalls and 4 fsyncs under parallel disk I/O.
  try { await setup(); } catch (cause) { fail(cause); }
  const publishLatest = async (packet: Packet) => {
    const path = join(directoryPath, '.latest.tmp'), target = join(directoryPath, 'latest.json');
    let temporary: FileHandle | undefined, temporaryIdentity: Stats | undefined;
    try {
      await assertCurrent();
      temporary = await boundedOpen(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      const identity = await bounded(temporary.stat()); privateFile(identity); temporaryIdentity = identity;
      await bounded(temporary.writeFile(packet.text, 'utf8')); await bounded(temporary.sync()); await bounded(temporary.close()); temporary = undefined;
      await assertCurrent();
      const namedTemporary = await bounded(lstat(path)); privateFile(namedTemporary); if (!same(namedTemporary, identity)) throw new Error('TEMPORARY_CHANGED');
      if (unavailable) return;
      if (latestIdentity) { const named = await bounded(lstat(target)); privateFile(named); if (!same(named, latestIdentity)) throw new Error('LATEST_CHANGED'); }
      else { try { await bounded(lstat(target)); throw new Error('LATEST_ALREADY_PRESENT'); } catch (cause) { if (!cause || typeof cause !== 'object' || Reflect.get(cause, 'code') !== 'ENOENT') throw cause; } }
      await bounded(rename(path, target)); latestIdentity = identity;
      if (directory) await bounded(directory.sync());
      status.latestSequence = packet.sequence;
    } finally {
      if (temporary) await bounded(temporary.close()).catch(() => {});
      if (temporaryIdentity) { try { const named = await bounded(lstat(path)); privateFile(named); if (same(named, temporaryIdentity)) await bounded(unlink(path)); } catch { /* Never remove a foreign or unproven replacement. */ } }
    }
  };
  const drain = async () => {
    try {
      while (!unavailable && (pendingLatest || queue.length)) {
        const latest = pendingLatest; pendingLatest = undefined;
        if (latest) await publishLatest(latest);
        if (unavailable) break;
        const packet = queue.shift();
        if (packet && history) {
          await assertCurrent();
          if (unavailable) return;
          await bounded(history.writeFile(packet.text, 'utf8'));
          await bounded(history.sync());
          status.historyRecords++; status.historyBytes += packet.bytes;
        }
      }
    } catch (cause) { fail(cause); }
  };
  const start = () => {
    if (running || unavailable) return;
    running = drain().finally(() => { running = undefined; if (!unavailable && (pendingLatest || queue.length)) start(); });
  };
  return Object.freeze({
    capture(snapshot: unknown, acceptedSequence?: number): void {
      if (stopped) return;
      let text: string;
      const sequence = acceptedSequence ?? Math.min(Number.MAX_SAFE_INTEGER, lastAcceptedSequence + 1);
      try {
        if (!Number.isSafeInteger(sequence) || sequence <= lastAcceptedSequence) throw new Error('INVALID_OBSERVATION_SEQUENCE');
        text = encodeLocalNativeAdmissionObservation(snapshot, sequence);
      } catch { status.snapshotsRejected++; return; }
      const packet = { sequence, text, bytes: Buffer.byteLength(text) }; status.snapshotsAccepted++; lastAcceptedSequence = sequence; pendingLatest = packet;
      if (historyAccepted >= maximumHistoryRecords || historyAcceptedBytes + packet.bytes > maximumHistoryBytes) {
        status.historyCapped = true; status.historyDropped++;
      } else if (queue.length >= maximumQueuedHistoryRecords) { status.historyCapped = true; status.historyDropped++; }
      else { historyAccepted++; historyAcceptedBytes += packet.bytes; queue.push(packet); }
      start();
    },
    status: view,
    close(): Promise<LocalNativeAdmissionObservationSinkStatus> {
      if (closing) return closing;
      stopped = true; status.historyDropped += queue.length; queue.length = 0;
      closing = (async () => {
        if (!unavailable) {
          try {
            if (pendingLatest && !running) start();
            if (running) await running;
            if (!unavailable) {
              await bounded(Promise.all([history?.close(), directory?.close()]));
              if (!unavailable) {
                status.state = 'closed'; status.flushed = status.latestSequence === lastAcceptedSequence;
              }
            }
          } catch (cause) { fail(cause); }
        }
        return view();
      })();
      return closing;
    },
  });
}
