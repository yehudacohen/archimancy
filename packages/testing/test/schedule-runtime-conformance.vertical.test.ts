import { type ApplicationScheduleStateRecord, createDeterministicApplicationScheduleStateAuthority, executeApplicationScheduleAdmission } from '@archimancy/archimancy';
import { describe, expect, test } from 'vitest';
import { inspectApplicationScheduleRuntimeConformance } from '../src/schedule-runtime-conformance.js';

describe('schedule provider conformance', () => {
  test('qualifies the deterministic state authority through the reusable black-box suite', async () => {
    // A restarted authority starts from the records its predecessor persisted.
    const persisted = new Map<string, readonly ApplicationScheduleStateRecord[]>();
    const report = await inspectApplicationScheduleRuntimeConformance({
      name: 'deterministic-local',
      createStateAuthority: ({ environmentId }) => createDeterministicApplicationScheduleStateAuthority({
        records: persisted.get(environmentId) ?? [],
        persist: (records) => { persisted.set(environmentId, records); },
      }),
    });

    expect(report.checks.map(({ id }) => id)).toEqual([
      'desired-state-revisions-and-projection',
      'fenced-reconcile-and-removal',
      'restart-recovery-candidates',
    ]);
    expect(report, report.checks.filter(({ passed }) => !passed).map(({ id, message }) => `${id}: ${message}`).join('\n')).toMatchObject({
      protocol: 'archimancy.scheduleRuntimeConformance/v1alpha1',
      provider: 'deterministic-local',
      ok: true,
    });
  });
});

describe('concurrent delivery check', () => {
  type Executor = NonNullable<Parameters<typeof inspectApplicationScheduleRuntimeConformance>[0]['occurrenceExecutor']>;
  const adapter = () => {
    const persisted = new Map<string, readonly ApplicationScheduleStateRecord[]>();
    return {
      name: 'executor-under-test',
      createStateAuthority: ({ environmentId }: { environmentId: string }) => createDeterministicApplicationScheduleStateAuthority({
        records: persisted.get(environmentId) ?? [],
        persist: (records) => { persisted.set(environmentId, records); },
      }),
    };
  };
  const checkOf = (report: Awaited<ReturnType<typeof inspectApplicationScheduleRuntimeConformance>>) => report.checks.find(({ id }) => id === 'concurrent-delivery-completes-once');

  // One handler run per occurrence, whether the deliveries come one after another or together.
  const recordingExecutor = (): Executor => {
    const stored = new Map<string, Promise<unknown>>();
    // typecast: test executor preserves the generic return type of the conformance harness callback.
    return (async ({ handle, admission, admissionRunner }) => {
      const key = `${admission.definitionId}/${admission.instanceId}/${admission.scheduledAt}`;
      const existing = stored.get(key);
      if (existing) return existing;
      const run = executeApplicationScheduleAdmission(handle, admission, undefined, admissionRunner);
      stored.set(key, run);
      return run;
    }) as Executor;
  };

  test('an executor that records an occurrence before running it passes; one that races fails', async () => {
    const good = await inspectApplicationScheduleRuntimeConformance({ ...adapter(), occurrenceExecutor: recordingExecutor() });
    expect(checkOf(good), good.checks.map(({ id, message }) => `${id}: ${message}`).join('\n')).toMatchObject({ passed: true });

    // typecast: test executor preserves the generic return type of the conformance harness callback.
    const racing: Executor = (async ({ handle, admission, admissionRunner }) => executeApplicationScheduleAdmission(handle, admission, undefined, admissionRunner)) as Executor;
    const bad = await inspectApplicationScheduleRuntimeConformance({ ...adapter(), occurrenceExecutor: racing });
    expect(checkOf(bad)).toMatchObject({ passed: false, message: expect.stringContaining('Handler executions under concurrent delivery') });
  });
});
