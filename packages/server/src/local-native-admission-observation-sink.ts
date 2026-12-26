import { Worker } from 'node:worker_threads';
import type { CompilationObservation } from '@archimancy/compiler';
import { localNativeObservationDirectory, type LocalNativeObservationPurpose, encodeLocalNativeAdmissionObservation, type LocalNativeAdmissionObservationSink, type LocalNativeAdmissionObservationSinkStatus } from './local-native-admission-observation-writer.js';
export type { LocalNativeAdmissionObservationSink, LocalNativeAdmissionObservationSinkStatus } from './local-native-admission-observation-writer.js';

const startupBudgetMs = 5_000, closeBudgetMs = 1_000;
const statusKeys = ['state', 'reason', 'snapshotsAccepted', 'snapshotsRejected', 'latestSequence', 'historyRecords', 'historyBytes', 'historyDropped', 'historyCapped', 'flushed'];
function checkedStatus(value: unknown): LocalNativeAdmissionObservationSinkStatus {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('INVALID_DIAGNOSTIC_STATUS');
  const fields = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(fields).length !== statusKeys.length || statusKeys.some(key => !fields[key] || !Object.hasOwn(fields[key], 'value'))) throw new Error('INVALID_DIAGNOSTIC_STATUS');
  const data = (key: string): unknown => fields[key]?.value;
  const count = (key: string): number => {
    const value = data(key);
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('INVALID_DIAGNOSTIC_STATUS');
    return value;
  };
  const state = data('state'), reason = data('reason'), historyCapped = data('historyCapped'), flushed = data('flushed');
  if ((state !== 'active' && state !== 'closed' && state !== 'unavailable')
    || (reason !== 'none' && reason !== 'io-failure' && reason !== 'io-timeout' && reason !== 'retention-cap')
    || typeof historyCapped !== 'boolean' || typeof flushed !== 'boolean') throw new Error('INVALID_DIAGNOSTIC_STATUS');
  return Object.freeze({ state, reason, historyCapped, flushed,
    snapshotsAccepted: count('snapshotsAccepted'), snapshotsRejected: count('snapshotsRejected'), latestSequence: count('latestSequence'),
    historyRecords: count('historyRecords'), historyBytes: count('historyBytes'), historyDropped: count('historyDropped') });
}

/** @internal Numeric diagnostics only. The fixed supplier Worker owns all file
 * handles, private-file revalidation, retention and 250ms I/O timers. One in-flight
 * packet and one coalesced latest packet bound parent IPC retention to 256KiB.
 * No worker text, app values, leases or compiler proofs cross this boundary. */
export interface LocalNativeAdmissionObservationStartup {
  readonly sink: LocalNativeAdmissionObservationSink;
  readonly ready: Promise<void>;
}

/** @internal The owning API detaches diagnostic timers/Worker references and
 * never awaits ready/close. Joined direct callers retain their startup wait. */
export function beginLocalNativeAdmissionObservationSink(privateArtifactRoot: string, detached = false, purpose: LocalNativeObservationPurpose = 'admission'): LocalNativeAdmissionObservationStartup {
  localNativeObservationDirectory(purpose);
  let latest: LocalNativeAdmissionObservationSinkStatus = Object.freeze({ state: 'active', reason: 'none', snapshotsAccepted: 0, snapshotsRejected: 0,
    latestSequence: 0, historyRecords: 0, historyBytes: 0, historyDropped: 0, historyCapped: false, flushed: false });
  let accepted = 0, rejected = 0, coalesced = 0, stopped = false, active = 0, closeSent = false;
  let pending: { sequence: number; text: string } | undefined, closing: Promise<LocalNativeAdmissionObservationSinkStatus> | undefined;
  let readyResolve!: () => void, exitResolve!: () => void;
  const ready = new Promise<void>(resolve => { readyResolve = resolve; });
  const exited = new Promise<void>(resolve => { exitResolve = resolve; });
  let exitSeen = false, failed = false;
  let termination: Promise<number> | undefined;
  const terminateWorker = () => {
    termination ??= worker.terminate().catch(() => 0);
    return termination;
  };
  const bootCompletion = new Int32Array(new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT));
  const worker = new Worker(new URL('./local-native-admission-observation-worker.js', import.meta.resolve('@archimancy/server')),
    { workerData: { privateArtifactRoot, purpose, bootCompletion: bootCompletion.buffer }, execArgv: [], env: {}, stdout: true, stderr: true, resourceLimits: { maxOldGenerationSizeMb: 64 } });
  worker.stdout?.resume(); worker.stderr?.resume();
  const view = (): LocalNativeAdmissionObservationSinkStatus => Object.freeze({ ...latest,
    snapshotsAccepted: accepted, snapshotsRejected: rejected + latest.snapshotsRejected,
    historyDropped: coalesced + latest.historyDropped, historyCapped: coalesced > 0 || latest.historyCapped,
    flushed: latest.state === 'closed' && latest.latestSequence === accepted && latest.flushed });
  const fail = (reason: 'io-failure' | 'io-timeout') => {
    if (failed) return; failed = true;
    stopped = true;
    if (pending) { coalesced++; pending = undefined; }
    latest = Object.freeze({ ...latest, state: 'unavailable', reason, flushed: false });
    readyResolve();
    // Termination is diagnostics-only and rejection is handled. Never hold the
    // application outcome waiting for an uncertain diagnostic thread.
    void terminateWorker();
  };
  const dispatch = () => {
    if (exitSeen || latest.state !== 'active' || active) return;
    try {
      if (pending) { const packet = pending; pending = undefined; active = packet.sequence; worker.postMessage({ kind: 'capture', ...packet }); }
      else if (stopped && !closeSent) { closeSent = true; worker.postMessage({ kind: 'close' }); }
    } catch { fail('io-failure'); }
  };
  worker.on('message', (message: unknown) => {
    if (failed) return;
    try {
      if (!message || typeof message !== 'object') throw new Error('INVALID_DIAGNOSTIC_REPLY');
      const kind: unknown = Reflect.get(message, 'kind');
      latest = checkedStatus(Reflect.get(message, 'status'));
      if (kind === 'ready') readyResolve();
      else if (kind === 'captured') {
        if (Reflect.get(message, 'sequence') !== active || !active) throw new Error('INVALID_DIAGNOSTIC_ACK');
        active = 0;
      } else if (kind !== 'status' && kind !== 'closed') throw new Error('INVALID_DIAGNOSTIC_REPLY');
      if (latest.state === 'unavailable') { stopped = true; if (pending) coalesced++; pending = undefined; void terminateWorker(); }
      else dispatch();
    } catch { fail('io-failure'); }
  });
  worker.on('error', () => fail('io-failure'));
  worker.on('exit', code => {
    exitSeen = true; exitResolve(); readyResolve();
    if (latest.state !== 'unavailable' && (code !== 0 || latest.state === 'active')) { stopped = true; latest = Object.freeze({ ...latest, state: 'unavailable', reason: 'io-failure', flushed: false }); }
  });
  const startupTimer = setTimeout(() => {
    // Completed boot can precede delayed caller IPC delivery. Its already
    // posted ready message settles the joined caller when that loop resumes.
    if (Atomics.load(bootCompletion, 0) !== 0) return;
    fail('io-timeout');
  }, startupBudgetMs);
  void ready.then(() => { clearTimeout(startupTimer); worker.unref(); }).catch(() => {});
  if (detached) { startupTimer.unref(); worker.unref(); }
  const sink: LocalNativeAdmissionObservationSink = Object.freeze({
    capture(snapshot: CompilationObservation): void {
      if (stopped) return;
      const sequence = accepted + 1;
      let text: string;
      try { text = encodeLocalNativeAdmissionObservation(snapshot, sequence); } catch { rejected++; return; }
      accepted = sequence;
      if (pending) coalesced++;
      pending = { sequence, text }; dispatch();
    },
    status: view,
    close(): Promise<LocalNativeAdmissionObservationSinkStatus> {
      closing ??= (async () => {
        stopped = true; dispatch();
        if (!exitSeen) {
          let timer: ReturnType<typeof setTimeout> | undefined;
          await Promise.race([exited, new Promise<void>(resolve => { timer = setTimeout(() => { fail('io-timeout'); worker.unref(); resolve(); }, closeBudgetMs); if (detached) timer.unref(); })]);
          if (timer) clearTimeout(timer);
        }
        // Wait for any initiated worker termination to settle before close()
        // resolves so callers removing the diagnostic directory cannot race
        // lingering worker writes (ENOTEMPTY).
        if (!exitSeen && termination) await termination;
        return view();
      })();
      return closing;
    },
  });
  return Object.freeze({ sink, ready });
}

export async function createLocalNativeAdmissionObservationSink(privateArtifactRoot: string, purpose: LocalNativeObservationPurpose = 'admission'): Promise<LocalNativeAdmissionObservationSink> {
  const started = beginLocalNativeAdmissionObservationSink(privateArtifactRoot, false, purpose);
  await started.ready;
  return started.sink;
}
