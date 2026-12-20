import { performance } from 'node:perf_hooks';
import { localApplicationRecoveryClass, type LocalApplicationRecoveryTrigger } from './local-application-recovery.js';

// Independent passive-monitor host policy: three samples reject a single blip;
// ten seconds permits transient work, and a thirty-second sampling gap breaks
// continuity. Probe/lease deadlines are unchanged; none of this grants Ready.
const minimumFailures = 3, minimumWindowMs = 10_000, maximumSampleGapMs = 30_000;
// Host policy: two maximum sampling-gap intervals bound one subject's (one
// process's or provider member's) continuous unready episode. Late probes
// spread across different subjects under host contention are not one episode.
// Exhaustion is terminal uncertainty, never permission to repair.
const maximumUnreadyEpisodeMs = 2 * maximumSampleGapMs;
export interface LocalApplicationRecoveryConfirmation {
  readonly state: 'pending' | 'confirmed' | 'exhausted';
  readonly reason: 'http-outage' | 'provider-database-outage' | 'provider-readiness-outage' | 'probe-overdue' | 'unobserved' | 'owned-process-exited' | 'approved-provider-failure';
  readonly failureCount: number;
  readonly elapsedMs: number;
  readonly unreadyElapsedMs?: number;
  readonly ceilingMs?: number;
}
function own(value: unknown, key: string): unknown {
  if (!value || typeof value !== 'object') return undefined;
  try { return Object.getOwnPropertyDescriptor(value, key)?.value; } catch { return undefined; }
}
function frontier(trigger: LocalApplicationRecoveryTrigger<Readonly<object> | undefined>) {
  const runtime = trigger.runtime, backend = own(runtime, 'backend');
  const node = own(backend, 'nodeId'), index = own(own(backend, 'processReadiness'), 'checkIndex');
  const processProbe = own(backend, 'processReadiness');
  const outcome = own(processProbe, 'outcome'), status = own(processProbe, 'httpStatus');
  const probeAborted = own(processProbe, 'probeSignalAborted');
  const pid = own(runtime, 'pid');
  const exited = own(runtime, 'phase') === 'process-liveness' && typeof own(runtime, 'nodeId') === 'string'
    && typeof pid === 'number' && Number.isSafeInteger(pid) && pid > 0;
  const overdue = outcome === 'deadline-before-probe' || outcome === 'deadline-after-probe' || probeAborted === true;
  const database = own(backend, 'providerDatabase');
  const databaseFailure = trigger.code === 'LOCAL_HATCHET_OPERATIONAL_DATABASE_UNREADY';
  const memberDigest = own(database, 'memberDigest');
  const failureClass = own(database, 'failureClass'), sqlState = own(database, 'sqlState');
  const databaseElapsed = own(database, 'elapsedMs'), databaseDeadline = own(database, 'deadlineMs');
  const databaseProven = databaseFailure && own(database, 'physicalState') === 'running'
    && typeof memberDigest === 'string' && /^[a-f0-9]{64}$/u.test(memberDigest)
    && own(database, 'phase') === 'operational-database' && own(database, 'check') === 'session-identity'
    && typeof databaseElapsed === 'number' && Number.isSafeInteger(databaseElapsed) && databaseElapsed >= 0 && databaseDeadline === 5000
    && (typeof failureClass === 'string' && ['connection-reset', 'connection-refused', 'connection-closed', 'timeout'].includes(failureClass)
      || failureClass === 'sqlstate' && typeof sqlState === 'string' && /^(?:08|53|57)[0-9A-Z]{3}$/u.test(sqlState));
  const databaseOverdue = databaseProven && (failureClass === 'timeout' || typeof databaseElapsed === 'number' && databaseElapsed > 5000);
  const httpProven = trigger.code === 'LOCAL_APPLICATION_HTTP_READINESS_INVALID' && typeof index === 'number' && Number.isSafeInteger(index) && index >= 0
    && (outcome === 'http-not-ready' && typeof status === 'number' && Number.isInteger(status) && status >= 300 && status <= 599
      || outcome === 'transport-unavailable' && probeAborted === false);
  const key = (databaseFailure ? databaseProven : httpProven) && typeof node === 'string' && node.length > 0 && node.length <= 256
    ? JSON.stringify([trigger.code, node, databaseFailure ? memberDigest : typeof index === 'number' && Number.isSafeInteger(index) && index >= 0 ? index : null]) : undefined;
  const providerFailure = localApplicationRecoveryClass(trigger.code) === 'provider-probe';
  if (providerFailure) {
    const probe = own(backend, 'providerReadiness'), family = own(probe, 'family'), member = own(probe, 'memberDigest');
    const check = own(probe, 'check'), result = own(probe, 'outcome'), elapsed = own(probe, 'elapsedMs'), deadline = own(probe, 'deadlineMs');
    const expectedFamily = trigger.code.startsWith('LOCAL_OBJECT_STORAGE_') ? 'object-storage'
      : trigger.code.startsWith('LOCAL_JETSTREAM_') ? 'event-log' : trigger.code.startsWith('LOCAL_HATCHET_') ? 'workflow-engine' : 'postgres';
    const expectedCheck = expectedFamily === 'object-storage' ? 'bucket-head' : expectedFamily === 'event-log' ? 'stream-read'
      : expectedFamily === 'workflow-engine' ? 'authenticated-engine' : 'restricted-role';
    const proven = own(probe, 'physicalState') === 'running' && family === expectedFamily && check === expectedCheck
      && typeof member === 'string' && /^[a-f0-9]{64}$/u.test(member) && typeof node === 'string' && node.length > 0 && node.length <= 256
      && typeof elapsed === 'number' && Number.isSafeInteger(elapsed) && elapsed >= 0
      && typeof deadline === 'number' && Number.isSafeInteger(deadline) && deadline > 0 && deadline <= 30000;
    const late = proven && (result === 'timed-out' || result === 'late-success' || elapsed >= deadline);
    // An unobserved provider whose read (for example its mounted backing) ran
    // out of time is a slow probe under host contention, not an outage.
    const unobservedLate = own(probe, 'physicalState') === 'unobserved' && result === 'timed-out';
    const actionable = proven && !late && typeof result === 'string' && ['not-ready', 'not-found', 'connection-unavailable'].includes(result);
    return { exited, overdue: Boolean(late) || unobservedLate, key: actionable ? JSON.stringify([trigger.code, node, member, check]) : undefined,
      subject: subjectOf(node), databaseFailure: false, providerFailure: true };
  }
  return { exited, overdue: overdue || databaseOverdue, key, subject: subjectOf(node), databaseFailure, providerFailure: false };
}

/** The sampled process or provider node, when the observation names one. */
function subjectOf(node: unknown): string | undefined {
  return typeof node === 'string' && node.length > 0 && node.length <= 256 ? node : undefined;
}

/** @internal One monotonic confirmation scope per owning API lifetime. No
 * request/application options or child-supplied busy claims enter this policy. */
export function createLocalApplicationRecoveryConfirmation(clock: () => number = () => performance.now()) {
  let pending: { key: string; first: number; last: number; count: number } | undefined;
  let episode: { subject: string | undefined; first: number; last: number } | undefined;
  let snapshot: LocalApplicationRecoveryConfirmation | undefined;
  const reset = () => { pending = undefined; episode = undefined; snapshot = undefined; };
  return Object.freeze({ reset, snapshot: () => snapshot,
    observe(trigger: LocalApplicationRecoveryTrigger<Readonly<object> | undefined>): LocalApplicationRecoveryConfirmation {
      const now = clock(), found = frontier(trigger);
      if (localApplicationRecoveryClass(trigger.code) === 'owned-stopped' || found.exited) {
        pending = undefined; episode = undefined;
        snapshot = Object.freeze({ state: 'confirmed', reason: found.exited ? 'owned-process-exited' : 'approved-provider-failure', failureCount: 1, elapsedMs: 0 });
        return snapshot;
      }
      if (Number.isFinite(now)) {
        // A sample naming another subject starts that subject's own episode;
        // an unnamed sample never proves the failing subject changed.
        const changed = episode?.subject !== undefined && found.subject !== undefined && episode.subject !== found.subject;
        if (!episode || changed || now < episode.last) episode = { subject: found.subject, first: now, last: now };
        else if (episode.subject === undefined) episode.subject = found.subject;
        episode.last = now;
      }
      const unreadyElapsedMs = episode && Number.isFinite(now)
        ? Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(now - episode.first))) : 0;
      const exhausted = unreadyElapsedMs >= maximumUnreadyEpisodeMs;
      if (!Number.isFinite(now) || found.overdue || !found.key) {
        pending = undefined;
        snapshot = Object.freeze({ state: exhausted ? 'exhausted' : 'pending', reason: found.overdue ? 'probe-overdue' : 'unobserved',
          failureCount: 0, elapsedMs: 0, unreadyElapsedMs, ceilingMs: maximumUnreadyEpisodeMs });
        return snapshot;
      }
      if (!pending || pending.key !== found.key || now < pending.last || now - pending.last > maximumSampleGapMs) {
        pending = { key: found.key, first: now, last: now, count: 0 };
      }
      pending.last = now; pending.count = Math.min(Number.MAX_SAFE_INTEGER, pending.count + 1);
      const elapsedMs = Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(now - pending.first)));
      const confirmed = pending.count >= minimumFailures && elapsedMs >= minimumWindowMs;
      snapshot = Object.freeze({ state: confirmed ? 'confirmed' : exhausted ? 'exhausted' : 'pending',
        reason: found.databaseFailure ? 'provider-database-outage' : found.providerFailure ? 'provider-readiness-outage' : 'http-outage', failureCount: pending.count, elapsedMs, unreadyElapsedMs, ceilingMs: maximumUnreadyEpisodeMs });
      return snapshot;
    },
  });
}
