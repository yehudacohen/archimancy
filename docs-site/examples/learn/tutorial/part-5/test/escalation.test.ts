import { setApplicationWorkflowRuntimeFactory } from '@archimancy/archimancy';
import { createDeterministicNativeModelOperationRuntime } from '@archimancy/testing';
import { expect, it } from 'vitest';
import { escalateIfUnanswered, startWatch } from '../src/application';

const ticket = (id: string, status: string, priority = 'normal') => ({
  id,
  value: { id, customerEmail: 'sam@example.com', subject: 'Charged twice', team: null, status, priority, createdAt: '2026-12-10 09:00:00+00' },
});

it('escalates an open ticket once, and leaves answered tickets alone', async () => {
  const runtime = createDeterministicNativeModelOperationRuntime({
    Ticket: [ticket('t-1', 'open'), ticket('t-2', 'answered')],
    Message: [],
    Credit: [],
    TeamProposal: [],
  });
  const now = '2026-12-10T09:02:00.000Z';
  const first = await runtime.execute({ commandId: 'escalate-t-1', now, operation: () => escalateIfUnanswered('t-1') });
  expect(first.output).toEqual({ escalated: true });
  expect(runtime.row('Ticket', 't-1')?.value).toMatchObject({ priority: 'urgent' });

  // A retried step finds the ticket already urgent and changes nothing.
  const retry = await runtime.execute({ commandId: 'escalate-t-1', now, attempt: 2, operation: () => escalateIfUnanswered('t-1') });
  expect(retry.output).toEqual({ escalated: false });

  const answered = await runtime.execute({ commandId: 'escalate-t-2', now, operation: () => escalateIfUnanswered('t-2') });
  expect(answered.output).toEqual({ escalated: false });
  expect(runtime.row('Ticket', 't-2')?.value).toMatchObject({ priority: 'normal' });
});

it('starts one watch run per ticket, keyed by the ticket id', async () => {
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
    await expect(startWatch('t-1')).resolves.toBe('run-1');
    expect(starts).toEqual([{ contract: 'tickets.watch.v1', input: { ticketId: 't-1' }, idempotencyKey: 't-1' }]);
  } finally {
    restore();
  }
});
