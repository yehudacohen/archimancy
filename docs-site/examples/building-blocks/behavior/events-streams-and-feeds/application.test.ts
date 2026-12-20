import { setApplicationWorkflowRuntimeFactory } from '@archimancy/archimancy';
import { expect, it } from 'vitest';
import { notifyRoutedTeam } from './application.js';

it('sends one team message per routed-ticket event, keyed by the event ID', async () => {
  const runs: unknown[] = [];
  const unused = async (): Promise<never> => {
    throw new Error('not used in this test');
  };
  // A fake engine: it records each step call and answers as the step would.
  const restore = setApplicationWorkflowRuntimeFactory(async () => ({
    async run<TInput extends object, TOutput extends object>(contract: string, input: TInput, metadata?: { readonly idempotencyKey?: string }) {
      runs.push({ contract, input, idempotencyKey: metadata?.idempotencyKey });
      return { sent: true } as unknown as TOutput;
    },
    start: unused,
    attach: unused,
    schedule: unused,
    reconcileSchedule: unused,
    signal: unused,
  }));
  try {
    const routed = { ticketId: 't-1', team: 'billing', subject: 'Double charge', routedAt: '2026-12-10T09:00:00.000Z' };
    await notifyRoutedTeam(routed, { event: { id: 'evt-42' } });
    expect(runs).toEqual([
      {
        contract: 'tickets.notify-team.v1',
        input: { ticketId: 't-1', team: 'billing', subject: 'Double charge' },
        idempotencyKey: 'evt-42',
      },
    ]);
  } finally {
    restore();
  }
});
