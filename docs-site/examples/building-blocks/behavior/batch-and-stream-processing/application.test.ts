import { setApplicationWorkflowRuntimeFactory } from '@archimancy/archimancy';
import { expect, it } from 'vitest';
import { exportClosedTickets } from './application.js';

it('appends one batch of closed tickets, keyed by the batch ID', async () => {
  const runs: unknown[] = [];
  const unused = async (): Promise<never> => {
    throw new Error('not used in this test');
  };
  // A fake engine: it records each step call and answers as the step would.
  const restore = setApplicationWorkflowRuntimeFactory(async () => ({
    async run<TInput extends object, TOutput extends object>(contract: string, input: TInput) {
      runs.push({ contract, input });
      return { appended: 2 } as unknown as TOutput;
    },
    start: unused,
    attach: unused,
    schedule: unused,
    reconcileSchedule: unused,
    signal: unused,
  }));
  try {
    await exportClosedTickets({
      id: 'batch-9',
      events: [
        { value: { ticketId: 't-1', team: 'billing', closedAt: '2026-12-10T09:00:00.000Z' } },
        { value: { ticketId: 't-2', team: 'billing', closedAt: '2026-12-10T09:05:00.000Z' } },
      ],
    });
    expect(runs).toEqual([
      {
        contract: 'reports.append-closed-tickets.v1',
        input: {
          batchId: 'batch-9',
          rows: [
            { ticketId: 't-1', team: 'billing', closedAt: '2026-12-10T09:00:00.000Z' },
            { ticketId: 't-2', team: 'billing', closedAt: '2026-12-10T09:05:00.000Z' },
          ],
        },
      },
    ]);
  } finally {
    restore();
  }
});
