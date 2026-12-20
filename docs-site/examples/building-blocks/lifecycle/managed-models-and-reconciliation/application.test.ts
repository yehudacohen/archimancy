import {
  createDeterministicApplicationManagedModelStore,
  runApplicationManagedModelOnce,
  setApplicationWorkflowRuntimeFactory,
} from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { expect, it } from 'vitest';
import { reconcileTeam } from './application.js';

type TeamObject = Parameters<typeof reconcileTeam>[0];
type TeamValue = TeamObject['value'];
type TeamStatus = TeamObject['status']['current'];

it('converges a team to Ready and records the queue it routes to', async () => {
  const unused = async (): Promise<never> => {
    throw new Error('not used in this test');
  };
  // A fake engine: the ensure-queue step returns a URL instead of calling a real system.
  const restore = setApplicationWorkflowRuntimeFactory(async () => ({
    run: async <TInput extends object, TOutput extends object>(_contract: string, input: TInput) =>
      ({ queueUrl: `https://queues.test/${(input as { queue: string }).queue}` }) as unknown as TOutput,
    start: unused,
    attach: unused,
    schedule: unused,
    reconcileSchedule: unused,
    signal: unused,
  }));
  try {
    const store = createDeterministicApplicationManagedModelStore<string, TeamValue, TeamStatus>();
    store.putDesired('Team', 'billing', { id: 'billing', name: 'Billing', queue: 'billing-l1' }, {
      observedGeneration: 0,
      phase: 'Pending',
    });
    const result = await runApplicationManagedModelOnce({
      store,
      binding: {
        model: 'Team',
        status: type({ observedGeneration: 'number.integer >= 0', phase: "'Pending' | 'Ready'", 'queueUrl?': 'string' }),
        leaseDurationSeconds: 60,
        conditionTypes: ['QueueReady'],
        finalizers: [],
        reconcile: reconcileTeam,
      },
      now: () => new Date('2026-01-01T00:00:00.000Z'),
    });

    expect(result).toMatchObject({ kind: 'reconciled', generation: 1, nextDueAt: '2026-01-01T01:00:00.000Z' });
    expect(store.inspect('Team', 'billing')?.status).toEqual({
      observedGeneration: 1,
      phase: 'Ready',
      queueUrl: 'https://queues.test/billing-l1',
    });
  } finally {
    restore();
  }
});
