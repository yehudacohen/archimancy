import type { LocalDevRuntimeWatchdogNotice } from './local-dev-runtime-watchdog-notice.js';
import { createLocalDevRuntimeProofDeadlines } from './local-dev-runtime-proof-deadlines.js';
import { isCompilerProofDeadlineMs } from '../bundling/compiler-proof-deadline.js';
import { classifyCompilerMemoryProbeFailure, compilerMemoryObservationGapExpired, compilerMemoryObservationGapPolicy,
  LocalRuntimeCompilerMemoryObservationError, noteCompilerMemoryObservationUnavailable, type CompilerMemoryObservationGap,
  type LocalRuntimeCompilerMemoryObservationCheck, type LocalRuntimeCompilerMemoryObservationFailure } from './local-runtime-compiler-memory-observation.js';
import { execFile } from 'node:child_process';
import { basename, isAbsolute, resolve, sep } from 'node:path';
import { types } from 'node:util';
import { isMainThread, parentPort, workerData } from 'node:worker_threads';
import { LOCAL_RUNTIME_COMPILER_MEMORY_DIAGNOSTIC_API_VERSION, type LocalRuntimeCompilerMemoryDiagnosticCode,
  writeLocalRuntimeCompilerMemoryDiagnostic } from './local-runtime-compiler-memory-diagnostic.js';

export interface LocalRuntimeCompilerWatchdogData {
  readonly processId: number; readonly timeBudgetMs: number; readonly maximumGroupRssBytes: number;
  readonly proofDeadlineMs: number;
  readonly root: string; readonly nonce: string; readonly binding: string;
}
export interface LocalRuntimeCompilerWatchdogSample {
  readonly kind: 'sample'; readonly groupRssBytes: number; readonly esbuildRssBytes: number;
  readonly activeBuildIndices: readonly number[];
}
export interface LocalRuntimeCompilerWatchdogFinalObservation extends Omit<LocalRuntimeCompilerWatchdogSample, 'kind'> { readonly kind: 'final-observation'; }
export type LocalRuntimeCompilerWatchdogMessage = { readonly kind: 'final-observation' }
  | { readonly kind: 'bundle-started' | 'bundle-finished'; readonly index: number }
  | { readonly kind: 'esbuild-started' | 'esbuild-closed'; readonly processId: number }
  | { readonly kind: 'proof-started' | 'proof-finished'; readonly index: number };
// A probe may take seconds on a loaded host; the gap policy bounds the blind window.
const maximumRows = 256, maximumProbeBytes = 64 * 1024, samplingIntervalMs = 250, probeTimeoutMs = 5_000;
function invalid(): never { throw new Error('LOCAL_RUNTIME_COMPILER_WATCHDOG_INVALID'); }
function data(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || types.isProxy(value) || Array.isArray(value)) invalid();
  const prototype = Object.getPrototypeOf(value); if (prototype !== null && prototype !== Object.prototype) invalid();
  const own = Reflect.ownKeys(value); if (own.length !== keys.length || own.some(key => typeof key !== 'string' || !keys.includes(key))) invalid();
  const result: Record<string, unknown> = Object.create(null);
  for (const key of keys) { const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field?.enumerable || !Object.hasOwn(field, 'value')) invalid(); result[key] = field.value; }
  return result;
}
function integer(value: unknown, minimum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum) invalid(); return value;
}
/** Pure private data decoder. No foreign PID/group or executable selector. */
export function snapshotLocalRuntimeCompilerWatchdogData(value: unknown): LocalRuntimeCompilerWatchdogData {
  const checked = data(value, ['processId', 'timeBudgetMs', 'maximumGroupRssBytes', 'proofDeadlineMs', 'root', 'nonce', 'binding']);
  const processId = integer(checked.processId, 2), timeBudgetMs = integer(checked.timeBudgetMs, 1), maximumGroupRssBytes = integer(checked.maximumGroupRssBytes, 1);
  const { proofDeadlineMs } = checked;
  if (processId !== process.pid || process.pid <= 1 || timeBudgetMs > 2147483647
    || !isCompilerProofDeadlineMs(proofDeadlineMs) || proofDeadlineMs > timeBudgetMs
    || typeof checked.root !== 'string' || checked.root.length > 32768 || !isAbsolute(checked.root) || resolve(checked.root) !== checked.root || checked.root === sep || /[\0\r\n]/u.test(checked.root)
    || typeof checked.nonce !== 'string' || !/^[a-f0-9]{64}$/u.test(checked.nonce)
    || typeof checked.binding !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(checked.binding)) invalid();
  return Object.freeze({ processId, timeBudgetMs, maximumGroupRssBytes, proofDeadlineMs, root: checked.root, nonce: checked.nonce, binding: checked.binding });
}
export function readLocalRuntimeCompilerWatchdogMessage(value: unknown): LocalRuntimeCompilerWatchdogMessage | undefined {
  try {
    if (!value || typeof value !== 'object' || types.isProxy(value)) return undefined;
    const descriptor = Object.getOwnPropertyDescriptor(value, 'kind'), kind = descriptor && Object.hasOwn(descriptor, 'value') ? descriptor.value : undefined;
    if (kind === 'final-observation') { data(value, ['kind']); return Object.freeze({ kind }); }
    if (kind === 'bundle-started' || kind === 'bundle-finished') { const checked = data(value, ['kind', 'index']); return Object.freeze({ kind, index: integer(checked.index, 0) }); }
    if (kind === 'proof-started' || kind === 'proof-finished') { const checked = data(value, ['kind', 'index']); const index=integer(checked.index,1); if(index>8192) return undefined; return Object.freeze({kind,index}); }
    if (kind === 'esbuild-started' || kind === 'esbuild-closed') { const checked = data(value, ['kind', 'processId']); return Object.freeze({ kind, processId: integer(checked.processId, 2) }); }
    return undefined;
  } catch { return undefined; }
}
/** Scoped ps output only, never a machine-wide process listing. Linux -g selects
 * the root session; Darwin selects its process group. Detached root PID=SID=PGID,
 * and every counted row must still have that exact PGID. Missing own row, unsafe
 * arithmetic, duplicate/malformed rows or truncated output refuse observation.
 * basename(comm)==esbuild is a diagnostic label, not binary/custody authority.
 * Raw comm/path fields never leave this parser. The sample includes probe RSS. */
export function parseLocalRuntimeCompilerGroupRss(output: unknown, processId: number): Readonly<{ groupRssBytes: number; esbuildRssBytes: number }> {
  if (!Number.isSafeInteger(processId) || processId <= 1) invalid();
  function refuse(check: LocalRuntimeCompilerMemoryObservationCheck): never { throw new LocalRuntimeCompilerMemoryObservationError(check); }
  if (typeof output !== 'string') refuse('probe-output-type');
  if (Buffer.byteLength(output) > maximumProbeBytes) refuse('probe-output-bytes');
  const lines = output.trim().split('\n'); if (!output.trim()) refuse('probe-empty');
  if (lines.length > maximumRows) refuse('probe-row-count');
  const seen = new Set<number>(); let own = false, groupRssBytes = 0, esbuildRssBytes = 0;
  for (const line of lines) {
    const row = /^\s*([0-9]+)\s+([0-9]+)\s+([0-9]+)\s+([^\r\n]+?)\s*$/u.exec(line); if (!row) refuse('probe-row-format');
    const pid = Number(row[1]), pgid = Number(row[2]), rssKiB = Number(row[3]);
    if (!Number.isSafeInteger(pid) || pid <= 1 || !Number.isSafeInteger(pgid) || pgid <= 1 || !Number.isSafeInteger(rssKiB) || rssKiB < 0) refuse('probe-row-integer');
    if (seen.has(pid)) refuse('probe-duplicate-pid');
    seen.add(pid); if (pgid !== processId) continue;
    if (pid === processId) own = true;
    const bytes = rssKiB * 1024; if (!Number.isSafeInteger(bytes) || !Number.isSafeInteger(groupRssBytes + bytes)) refuse('probe-rss-overflow');
    groupRssBytes += bytes;
    if (basename(row[4]?.trim() ?? '') === 'esbuild') { if (!Number.isSafeInteger(esbuildRssBytes + bytes)) refuse('probe-rss-overflow'); esbuildRssBytes += bytes; }
  }
  if (!own) refuse('probe-own-row-missing'); return Object.freeze({ groupRssBytes, esbuildRssBytes });
}
function scopedProbe(processId: number): Promise<Readonly<{ groupRssBytes: number; esbuildRssBytes: number }>> {
  const tool = process.platform === 'darwin' ? '/bin/ps' : process.platform === 'linux' ? '/usr/bin/ps' : undefined;
  if (!tool) return Promise.reject(new LocalRuntimeCompilerMemoryObservationError('probe-platform'));
  return new Promise((resolveProbe, reject) => {
    execFile(tool, ['-o', 'pid=,pgid=,rss=,comm=', '-g', String(processId)],
      { encoding: 'utf8', timeout: probeTimeoutMs, maxBuffer: maximumProbeBytes, killSignal: 'SIGKILL', env: { LC_ALL: 'C' } },
      (cause, stdout) => { if (cause) { reject(new LocalRuntimeCompilerMemoryObservationError(classifyCompilerMemoryProbeFailure(cause))); return; }
        try { resolveProbe(parseLocalRuntimeCompilerGroupRss(stdout, processId)); } catch (cause) { reject(cause); } });
  });
}
/** Only the fixed supplier Worker starts monitoring. Its live PID must match
 * workerData at each signal: this is never a caller-selected group. Sampled RSS
 * can overshoot between probes and while a bounded diagnostic is written; it is
 * not a hard instantaneous OS/RSS cap. Native esbuild Workers are covered by the
 * whole owned-group probe without relying on main-thread spawn registration. */
if (!isMainThread) {
  const checked = snapshotLocalRuntimeCompilerWatchdogData(workerData);
  if (!parentPort) invalid();
  const port = parentPort, builds = new Set<number>();
  let failed = false, sampling = false, finalRequested = false, readyPosted = false, completedSamples = 0;
  let gap: CompilerMemoryObservationGap | undefined, gapTimer: ReturnType<typeof setTimeout> | undefined;
  let poll: ReturnType<typeof setInterval> | undefined, probeTimer: ReturnType<typeof setTimeout> | undefined;
  const failureSnapshot = (check: LocalRuntimeCompilerMemoryObservationCheck): LocalRuntimeCompilerMemoryObservationFailure => Object.freeze({
    check, firstCheck: gap?.firstCheck ?? check, consecutiveUnavailableSamples: gap?.count ?? 0,
    unavailableForMs: gap ? Math.max(0, Math.floor(performance.now() - gap.firstAt)) : 0, completedSamples, activeBuildCount: builds.size });
  const notice = (stage: LocalDevRuntimeWatchdogNotice['stage'], reason: LocalDevRuntimeWatchdogNotice['reason'],
    index = 0, observationGap?: LocalDevRuntimeWatchdogNotice['observationGap']) => {
    try { port.postMessage({ kind: 'termination-notice', stage, reason, index, ...(observationGap ? { observationGap } : {}) }); }
    catch { /* Never postpone the independent stop. */ }
  };
  const killOwnGroup = (reason: LocalDevRuntimeWatchdogNotice['reason'] = 'observation-gap', index = 0) => {
    if (!failed) notice('retiring', reason, index);
    if (checked.processId !== process.pid || process.pid <= 1) invalid();
    try { process.kill(-process.pid, 'SIGKILL'); } catch { throw new Error('LOCAL_RUNTIME_COMPILER_WATCHDOG_TERMINATION_FAILED'); }
  };
  // Independent deadline survives a blocked compiler event loop and parent death.
  // Deadline expiration is not falsely reported as a measured-memory refusal.
  const proofDeadlines=createLocalDevRuntimeProofDeadlines(message=>port.postMessage(message),index=>killOwnGroup(index?'proof-deadline':'proof-protocol',index),index=>notice('imminent','proof-deadline',index),checked.proofDeadlineMs);
  const wallNotice=setTimeout(()=>notice('imminent','wall'),Math.max(0,checked.timeBudgetMs-100));
  const deadline = setTimeout(()=>killOwnGroup('wall'), checked.timeBudgetMs);
  void wallNotice;
  const failMemory = async (code: LocalRuntimeCompilerMemoryDiagnosticCode, observedBytes: number, observationFailure?: LocalRuntimeCompilerMemoryObservationFailure) => {
    if (failed) return;
    failed = true;
    const reason = code === 'LOCAL_RUNTIME_COMPILER_GROUP_MEMORY_EXCEEDED' ? 'memory' : 'observation-gap';
    // The parent can retire the child on this notice before the diagnostic
    // file is published. Send the closed probe categories before any file I/O.
    const gapChecks = observationFailure && { firstCheck: observationFailure.firstCheck, check: observationFailure.check };
    notice('retiring', reason, 0, gapChecks);
    if (poll) clearInterval(poll);
    if (gapTimer) clearTimeout(gapTimer);
    if (probeTimer) clearTimeout(probeTimer);
    try { await writeLocalRuntimeCompilerMemoryDiagnostic(checked.root, { apiVersion: LOCAL_RUNTIME_COMPILER_MEMORY_DIAGNOSTIC_API_VERSION,
      code, nonce: checked.nonce, binding: checked.binding, processId: checked.processId, maximumBytes: checked.maximumGroupRssBytes, observedBytes, ...(observationFailure ? { observationFailure } : {}) }); }
    catch { /* Even diagnostic unavailability cannot permit continued compilation. */ }
    killOwnGroup(reason);
  };
  const armGapTimer = () => {
    if (gapTimer || !gap || failed) return;
    gapTimer = setTimeout(() => {
      gapTimer = undefined;
      if (!gap || failed) return;
      if (!compilerMemoryObservationGapExpired(gap, performance.now())) { armGapTimer(); return; }
      void failMemory('LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE', 0, failureSnapshot(gap.check)).catch(()=>killOwnGroup());
    }, Math.max(1, Math.ceil(compilerMemoryObservationGapPolicy.maximumUnavailableMs - (performance.now() - gap.firstAt))));
  };
  const sample = async (): Promise<boolean> => {
    if (sampling || failed) return false; sampling = true;
    let recoverTimedOutProbe = false;
    try {
      let memory: Readonly<{ groupRssBytes: number; esbuildRssBytes: number }>;
      const probeBegan = performance.now();
      // execFile's kill timeout depends on its callback completing. This own
      // fence also bounds the very first probe and any later missing callback.
      // Keep the probe transport timeout separate from the blind-window policy.
      const failProbeAge = () => {
        if (failed) return;
        const remaining = compilerMemoryObservationGapPolicy.maximumProbeAgeMs - (performance.now() - probeBegan);
        if (remaining > 0) { probeTimer = setTimeout(failProbeAge, Math.max(1, Math.ceil(remaining))); return; }
        gap = noteCompilerMemoryObservationUnavailable(gap, 'probe-age-bound', probeBegan);
        void failMemory('LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE', 0, failureSnapshot('probe-age-bound')).catch(()=>killOwnGroup());
      };
      probeTimer = setTimeout(failProbeAge, compilerMemoryObservationGapPolicy.maximumProbeAgeMs);
      try { memory = await scopedProbe(checked.processId); }
      catch (cause) {
        if (failed) return false;
        const check = classifyCompilerMemoryProbeFailure(cause);
        gap = noteCompilerMemoryObservationUnavailable(gap, check, probeBegan);
        armGapTimer();
        port.postMessage({ kind: 'sample-unavailable', check, consecutiveUnavailableSamples: gap.count });
        if (compilerMemoryObservationGapExpired(gap, performance.now()))
          await failMemory('LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE', 0, failureSnapshot(check));
        else if (check === 'probe-timeout' && gap.count === 1)
          // A delayed close callback may arrive after the last interval tick before
          // the gap expires. Use the time left on the SAME gap for one fresh probe.
          recoverTimedOutProbe = true;
        return false;
      } finally { if (probeTimer) clearTimeout(probeTimer); probeTimer = undefined; }
      if (failed) return false;
      if (performance.now() - probeBegan >= compilerMemoryObservationGapPolicy.maximumProbeAgeMs) {
        failProbeAge(); return false;
      }
      if (gap && compilerMemoryObservationGapExpired(gap, performance.now())) {
        await failMemory('LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE', 0, failureSnapshot(gap.check)); return false;
      }
      if (memory.groupRssBytes > checked.maximumGroupRssBytes) { await failMemory('LOCAL_RUNTIME_COMPILER_GROUP_MEMORY_EXCEEDED', memory.groupRssBytes); return false; }
      if (gapTimer) clearTimeout(gapTimer); gapTimer = undefined; gap = undefined; completedSamples++;
      const observation: LocalRuntimeCompilerWatchdogSample = Object.freeze({ kind: 'sample', ...memory, activeBuildIndices: Object.freeze([...builds].sort((a, b) => a - b)) });
      port.postMessage(observation);
      if (!readyPosted) { readyPosted = true; port.postMessage({ kind: 'ready' }); }
      // A request arriving during an in-flight probe remains pending until that
      // probe has completed successfully and passed the current memory budget.
      // Failure never ACKs; the watchdog continues monitoring after success.
      if (finalRequested && !failed) {
        finalRequested = false;
        const final: LocalRuntimeCompilerWatchdogFinalObservation = Object.freeze({ ...observation, kind: 'final-observation' });
        port.postMessage(final);
      }
      return true;
    } finally {
      sampling = false;
      if (recoverTimedOutProbe && !failed) safeSample();
    }
  };
  const safeSample = () => { void sample().catch(() => { void failMemory('LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE', 0, failureSnapshot('watchdog-sample-unexpected')).catch(()=>killOwnGroup()); }); };
  port.on('message', value => {
    const message = readLocalRuntimeCompilerWatchdogMessage(value);
    if (!message) { void failMemory('LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE', 0, failureSnapshot('watchdog-message-invalid')).catch(() => { killOwnGroup(); }); return; }
    if(message.kind==='proof-started'||message.kind==='proof-finished'){proofDeadlines.accept(message);return;}
    if (message.kind === 'final-observation') {
      finalRequested = true; if (!sampling && !failed) safeSample(); return;
    }
    if (message.kind === 'bundle-started') {
      if (!builds.has(message.index) && builds.size >= 256) { void failMemory('LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE', 0, failureSnapshot('watchdog-active-build-bound')).catch(() => { killOwnGroup(); }); return; }
      builds.add(message.index);
    } else if (message.kind === 'bundle-finished') builds.delete(message.index);
    // Legacy advisory esbuild PID events are accepted but do not define RSS
    // scope, counted membership, role classification or signal authority.
  });
  poll = setInterval(safeSample, samplingIntervalMs);
  safeSample();
  // No application-visible stop message: only the supplier entry terminates
  // this Worker after its final reply, including successful compilation.
  void deadline;
}
