import { setApplicationWorkflowRuntimeFactory } from '@archimancy/archimancy';
import { expect, it } from 'vitest';
import { startResolveTicket } from './application.js';

it('starts one ResolveTicket run keyed by the ticket', async () => {
  const starts: unknown[] = [];
  const unused = async (): Promise<never> => {
    throw new Error('not used in this test');
  };
  // A fake engine: it records each start and returns a run handle.
  const restore = setApplicationWorkflowRuntimeFactory(async () => ({
    async start(contract, input, metadata) {
      starts.push({ contract, input, idempotencyKey: metadata?.idempotencyKey });
      return { id: 'run-1', result: unused, cancel: async () => {} };
    },
    run: unused,
    attach: unused,
    schedule: unused,
    reconcileSchedule: unused,
    signal: unused,
  }));
  try {
    await expect(startResolveTicket({ id: 't-1', body: 'Please refund this charge' })).resolves.toBe('run-1');
    expect(starts).toEqual([
      {
        contract: 'tickets.resolve.v1',
        input: { ticketId: 't-1', body: 'Please refund this charge' },
        idempotencyKey: 't-1',
      },
    ]);
  } finally {
    restore();
  }
});
