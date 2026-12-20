import {
  type ApplicationScheduleAdmission,
  type ApplicationScheduleOccurrenceExecutor,
  type ApplicationScheduleStateAuthority,
  schedule,
} from '@archimancy/archimancy';
import { type as schema } from 'arktype';

export interface ApplicationScheduleRuntimeConformanceAdapter {
  readonly name: string;
  /**
   * A state authority for one application environment. Each check names a
   * fresh environment, so an authority starts with no records for it.
   */
  createStateAuthority(scope: { readonly applicationId: string; readonly environmentId: string }):
    ApplicationScheduleStateAuthority | Promise<ApplicationScheduleStateAuthority>;
  /**
   * Durable occurrence execution, for providers that store occurrences.
   * Omit it for a state-only provider; the occurrence checks are then skipped.
   */
  readonly occurrenceExecutor?: ApplicationScheduleOccurrenceExecutor;
}

export interface ApplicationScheduleRuntimeConformanceCheck {
  readonly id: string;
  readonly passed: boolean;
  readonly durationMs: number;
  readonly message: string;
}

export interface ApplicationScheduleRuntimeConformanceReport {
  readonly protocol: 'archimancy.scheduleRuntimeConformance/v1alpha1';
  readonly provider: string;
  readonly ok: boolean;
  readonly checks: readonly ApplicationScheduleRuntimeConformanceCheck[];
}

const applicationId = 'conformance-schedules';

/**
 * Runs the provider-neutral schedule contract: desired state with revisions,
 * fencing, projection acknowledgement and restart recovery, then (when the
 * provider stores occurrences) exactly-once completion and attempt retries.
 * Provider packages run this exact suite before their own timer evidence.
 */
export async function inspectApplicationScheduleRuntimeConformance(
  adapter: ApplicationScheduleRuntimeConformanceAdapter,
): Promise<ApplicationScheduleRuntimeConformanceReport> {
  const checks: ApplicationScheduleRuntimeConformanceCheck[] = [];
  const run = `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
  const check = async (id: string, execute: (environmentId: string) => Promise<void>): Promise<void> => {
    const started = performance.now();
    try {
      await execute(`${id}-${run}`);
      checks.push({ id, passed: true, durationMs: performance.now() - started, message: `${id} passed.` });
    } catch (cause) {
      checks.push({ id, passed: false, durationMs: performance.now() - started, message: cause instanceof Error ? cause.message : String(cause) });
    }
  };
  const authorityFor = async (environmentId: string) => adapter.createStateAuthority({ applicationId, environmentId });
  const tick = schedule({ id: 'conformance.tick.v1', input: schema({ value: 'number.integer' }) }, async ({ value }) => ({ value }));
  const instance = (revision: string, every = '1h', fencingRevision?: number) => ({
    id: 'one', revision, every, input: { value: 1 },
    ...(fencingRevision === undefined ? {} : { fencingRevision }),
  });

  await check('desired-state-revisions-and-projection', async (environmentId) => {
    const authority = await authorityFor(environmentId);
    try {
      equal((await authority.reconcile({ definition: tick.definition, instance: instance('1') })).state, 'created', 'First reconcile');
      equal((await authority.reconcile({ definition: tick.definition, instance: instance('1') })).state, 'unchanged', 'Repeated reconcile');
      equal((await authority.pending()).map(record => `${record.instanceId}@${record.revision}`), ['one@1'], 'Pending projections');
      equal(await authority.markProjected(tick.definition.id, 'one', '1', 'active'), true, 'Exact projection acknowledgement');
      equal(await authority.pending(), [], 'Pending after acknowledgement');
      equal((await authority.reconcile({ definition: tick.definition, instance: instance('2', '2h') })).state, 'updated', 'Newer revision');
      equal(await authority.markProjected(tick.definition.id, 'one', '1', 'active'), false, 'Acknowledging a superseded revision');
      equal((await authority.pending()).map(record => `${record.instanceId}@${record.revision}`), ['one@2'], 'Pending after a superseded acknowledgement');
      // Refusals are errors, and a refusal changes nothing: the pending projection is still revision 2.
      const unchanged = async () => equal((await authority.pending()).map(record => `${record.instanceId}@${record.revision}`), ['one@2'], 'Pending after a refusal');
      await rejects(() => authority.reconcile({ definition: tick.definition, instance: instance('1') }), 'An older revision', unchanged);
      await rejects(() => authority.reconcile({ definition: tick.definition, instance: instance('2', '3h') }), 'The same revision with different desired state', unchanged);
    } finally {
      await authority.close?.();
    }
  });

  await check('fenced-reconcile-and-removal', async (environmentId) => {
    const authority = await authorityFor(environmentId);
    try {
      equal((await authority.reconcile({ definition: tick.definition, instance: instance('5', '1h', 5) })).state, 'created', 'Fenced reconcile');
      const stale = await authority.reconcile({ definition: tick.definition, instance: instance('6', '2h', 4) });
      equal([stale.state, stale.revision], ['stale', '5'], 'Lower fencing revision');
      equal((await authority.remove(tick.definition.id, 'one', undefined, { fencingRevision: 3 })).state, 'stale', 'Fenced removal below the current fence');
      equal((await authority.remove(tick.definition.id, 'one', undefined, { fencingRevision: 5 })).state, 'removed', 'Removal at the current fence');
    } finally {
      await authority.close?.();
    }
  });

  await check('restart-recovery-candidates', async (environmentId) => {
    const first = await authorityFor(environmentId);
    try {
      await first.reconcile({ definition: tick.definition, instance: instance('1') });
      await first.markProjected(tick.definition.id, 'one', '1', 'active');
      await first.reconcile({ definition: tick.definition, instance: { ...instance('1'), id: 'two' } });
      await first.markProjected(tick.definition.id, 'two', '1', 'active');
      await first.remove(tick.definition.id, 'two');
    } finally {
      await first.close?.();
    }
    const restarted = await authorityFor(environmentId);
    try {
      const candidates = async () => (await restarted.recoveryCandidates()).map(record => `${record.instanceId}:${record.state}`).sort();
      // Active records replay after acknowledgement, so provider drift is repaired.
      equal(await candidates(), ['one:active', 'two:removed'], 'Recovery candidates after restart');
      equal(await restarted.markProjected(tick.definition.id, 'two', '1', 'removed'), true, 'Acknowledged removal');
      equal(await candidates(), ['one:active'], 'Recovery candidates after the removal is acknowledged');
    } finally {
      await restarted.close?.();
    }
  });

  const executor = adapter.occurrenceExecutor;
  if (executor) {
    const admission = (environmentId: string, scheduledAt: string, attempt: number): ApplicationScheduleAdmission => ({
      schemaVersion: 'archimancy.scheduleAdmission/v1alpha1',
      applicationId, environmentId,
      definitionId: tick.definition.id, instanceId: 'one', input: { value: 7 },
      scheduledAt, admittedAt: new Date().toISOString(), attempt,
    });

    await check('occurrence-completes-once', async (environmentId) => {
      let runs = 0;
      const counted = schedule({ id: 'conformance.tick.v1', input: schema({ value: 'number.integer' }) }, async ({ value }) => { runs += 1; return { value, runs }; });
      const scheduledAt = new Date(Date.now() - 1_000).toISOString();
      const first = await executor({ handle: counted, admission: admission(environmentId, scheduledAt, 1) });
      equal([first.state, first.result], ['succeeded', { value: 7, runs: 1 }], 'First delivery');
      equal(await executor({ handle: counted, admission: admission(environmentId, scheduledAt, 2) }), first, 'Redelivered occurrence receipt');
      equal(runs, 1, 'Handler executions');
    });

    await check('concurrent-delivery-completes-once', async (environmentId) => {
      let runs = 0;
      const slow = schedule({ id: 'conformance.tick.v1', input: schema({ value: 'number.integer' }) }, async ({ value }) => {
        runs += 1;
        await new Promise(resolve => setTimeout(resolve, 25));
        return { value, runs };
      });
      const scheduledAt = new Date(Date.now() - 3_000).toISOString();
      // Two replicas deliver the same occurrence at once. An executor may either
      // share the single in-flight receipt or refuse the second replica while
      // the first holds the lease; either way the handler runs once and the
      // winning delivery records the receipt.
      const settled = await Promise.allSettled([
        executor({ handle: slow, admission: admission(environmentId, scheduledAt, 1) }),
        executor({ handle: slow, admission: admission(environmentId, scheduledAt, 1) }),
      ]);
      equal(runs, 1, 'Handler executions under concurrent delivery');
      for (const entry of settled) {
        if (entry.status === 'rejected' && (!(entry.reason instanceof Error) || !entry.reason.message)) {
          throw new Error('Concurrent delivery rejected with something other than an Error carrying a message.');
        }
      }
      const completions = settled
        .flatMap(entry => entry.status === 'fulfilled' && entry.value.state === 'succeeded' ? [entry.value] : []);
      if (completions.length === 0) throw new Error('Concurrent delivery completed nowhere.');
      equal(completions.every(receipt => JSON.stringify(sorted(receipt)) === JSON.stringify(sorted(completions[0]))), true, 'Every completion reports the one recorded receipt');
      // A redelivery after completion replays the one recorded receipt without running again.
      equal(await executor({ handle: slow, admission: admission(environmentId, scheduledAt, 1) }), completions[0], 'Redelivery after concurrent completion');
      equal(runs, 1, 'Handler executions after redelivery');
    });

    await check('failed-attempt-retries-then-terminal', async (environmentId) => {
      let runs = 0;
      const flaky = schedule({ id: 'conformance.tick.v1', input: schema({ value: 'number.integer' }), retry: { maxAttempts: 2 } }, async ({ value }) => {
        runs += 1;
        if (runs !== 2) throw new Error(`attempt ${runs} failed`);
        return { value };
      });
      const retried = new Date(Date.now() - 2_000).toISOString();
      equal((await executor({ handle: flaky, admission: admission(environmentId, retried, 1) })).state, 'failed', 'A failed attempt below the budget');
      equal((await executor({ handle: flaky, admission: admission(environmentId, retried, 2) })).state, 'succeeded', 'The retried attempt');
      const terminal = new Date(Date.now() - 1_000).toISOString();
      const failed = await executor({ handle: flaky, admission: admission(environmentId, terminal, 2) });
      equal(failed.state, 'failed', 'A failed last attempt');
      equal(await executor({ handle: flaky, admission: admission(environmentId, terminal, 2) }), failed, 'The stored terminal failure');
      equal(runs, 3, 'Handler executions');
    });
  }

  return {
    protocol: 'archimancy.scheduleRuntimeConformance/v1alpha1',
    provider: adapter.name,
    ok: checks.every(({ passed }) => passed),
    checks,
  };
}

function equal(actual: unknown, expected: unknown, label: string): void {
  // Stored receipts may come back with their keys in another order.
  const left = JSON.stringify(sorted(actual));
  const right = JSON.stringify(sorted(expected));
  if (left !== right) throw new Error(`${label}: expected ${right}, received ${left}.`);
}

function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (value === null || typeof value !== 'object') return value;
  return Object.fromEntries(Object.entries(value).sort(([left], [right]) => left.localeCompare(right)).map(([key, entry]) => [key, sorted(entry)]));
}

/**
 * The call must reject with an `Error` (not resolve, not throw a bare value),
 * and `after` then proves the rejection changed nothing. The contract defines
 * no error code, so the suite checks the failure's kind and its effect.
 */
async function rejects(execute: () => Promise<unknown>, label: string, after?: () => Promise<void>): Promise<void> {
  let outcome: { readonly accepted: true } | { readonly accepted: false; readonly error: unknown };
  try {
    await execute();
    outcome = { accepted: true };
  } catch (error) {
    outcome = { accepted: false, error };
  }
  if (outcome.accepted) throw new Error(`${label} was accepted.`);
  if (!(outcome.error instanceof Error) || !outcome.error.message) throw new Error(`${label} was refused with something other than an Error carrying a message.`);
  await after?.();
}
