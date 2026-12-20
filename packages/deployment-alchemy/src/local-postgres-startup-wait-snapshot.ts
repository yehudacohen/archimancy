import { type ApplicationLocalPostgresRuntimeBindingCapability,
  type ApplicationLocalPostgresStartupWaitObservation, observeApplicationLocalPostgresStartupWaits } from './local-postgres-connection.js';

// Host diagnostic policy: spend at most five seconds on the complete optional
// failure snapshot, regardless of graph size. It grants no runtime authority.
const startupWaitSnapshotBudgetMs = 5000;
const maximumStartupWaitMembers = 8;
interface StartupWaitMember {
  readonly memberOrdinal: number;
  readonly binding: ApplicationLocalPostgresRuntimeBindingCapability;
}
export interface ApplicationLocalPostgresStartupWaitSnapshot {
  readonly members: readonly Readonly<ApplicationLocalPostgresStartupWaitObservation & { memberOrdinal: number }>[];
  readonly membersTruncated: boolean;
  readonly budgetMs: number;
  readonly elapsedMs: number;
  readonly deadlineExceeded: boolean;
}

/** @internal Best-effort diagnostics never extend the primary failure indefinitely. */
export function collectApplicationLocalPostgresStartupWaitSnapshot(
  members: readonly StartupWaitMember[],
  assertCurrent: (signal: AbortSignal) => Promise<void>,
): Promise<ApplicationLocalPostgresStartupWaitSnapshot> {
  const selected = members.slice(0, maximumStartupWaitMembers);
  const controller = new AbortController();
  const started = Date.now();
  const observations: ApplicationLocalPostgresStartupWaitSnapshot['members'][number][] = [];
  return new Promise(resolve => {
    let finished = false;
    const finish = (deadlineExceeded: boolean) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      controller.abort();
      resolve(Object.freeze({ members: Object.freeze([...observations]), membersTruncated: members.length > selected.length,
        budgetMs: startupWaitSnapshotBudgetMs, elapsedMs: Math.max(0, Date.now() - started), deadlineExceeded }));
    };
    const timer = setTimeout(() => finish(true), startupWaitSnapshotBudgetMs);
    // An existing custody command can be uncancellable. Its eventual completion
    // is discarded; the signal fences every subsequent SQL/custody frontier.
    void (async () => {
      for (const member of selected) {
        if (controller.signal.aborted) return;
        const observation = await observeApplicationLocalPostgresStartupWaits(member.binding,
          () => assertCurrent(controller.signal), controller.signal);
        if (controller.signal.aborted) return;
        observations.push(Object.freeze({ memberOrdinal: member.memberOrdinal, ...observation }));
      }
      finish(false);
    })().catch(() => finish(false));
  });
}
