import {
  createDeterministicApplicationScheduleRuntime,
  installApplicationScheduleRuntimeResolver,
  registerFixedApplicationSchedule,
  setApplicationWorkflowRuntimeFactory,
} from '@archimancy/archimancy';
import { expect, it } from 'vitest';
import { OpenFrontline } from './application.js';

it('opens the frontline inbox once at 07:00 London time on a weekday', async () => {
  const clock = { now: new Date('2026-12-07T06:00:00.000Z') }; // Monday; London is on UTC in December.
  const runtime = createDeterministicApplicationScheduleRuntime({
    applicationId: 'support-inbox',
    environmentId: 'test',
    now: () => clock.now,
  });
  const runs: unknown[] = [];
  const unused = async (): Promise<never> => {
    throw new Error('not used in this test');
  };
  // A fake engine: it records each step run instead of executing it.
  const restoreEngine = setApplicationWorkflowRuntimeFactory(async () => ({
    async run(contract, input, metadata) {
      runs.push({ contract, input, idempotencyKey: metadata?.idempotencyKey });
      return { updated: true } as never;
    },
    start: unused,
    attach: unused,
    schedule: unused,
    reconcileSchedule: unused,
    signal: unused,
  }));
  const restoreScheduler = installApplicationScheduleRuntimeResolver(() => runtime);
  try {
    await registerFixedApplicationSchedule(runtime, OpenFrontline);
    clock.now = new Date('2026-12-07T07:00:00.000Z');
    const [occurrence] = await runtime.tick(clock.now);
    expect(occurrence).toMatchObject({ scheduledAt: '2026-12-07T07:00:00.000Z', state: 'succeeded', attempts: 1 });
    expect(runs).toEqual([
      { contract: 'teams.set-inbox.v1', input: { teamId: 'frontline', inbox: 'open' }, idempotencyKey: occurrence?.occurrenceId },
    ]);
    // The same occurrence is never admitted twice.
    await expect(runtime.tick(clock.now)).resolves.toEqual([]);
  } finally {
    restoreScheduler();
    restoreEngine();
  }
});
