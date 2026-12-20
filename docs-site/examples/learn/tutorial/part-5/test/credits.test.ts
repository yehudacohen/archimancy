import { createDeterministicNativeModelOperationRuntime } from '@archimancy/testing';
import { beforeEach, expect, it } from 'vitest';
import { approveCredit } from '../src/application';

const ana = 'identity:deterministic:ana';
const lee = 'identity:deterministic:lee';
const credit = (id: string, requestedBy: string) => ({
  id,
  value: { id, ticketId: 't-1', amountCents: 1500, requestedBy, status: 'requested', decidedBy: null, createdAt: '2026-12-10 09:00:00+00' },
});

let runtime: ReturnType<typeof createDeterministicNativeModelOperationRuntime>;
beforeEach(() => {
  runtime = createDeterministicNativeModelOperationRuntime({
    Ticket: [], Message: [], Credit: [credit('c-1', ana), credit('c-2', lee)], TeamProposal: [],
  });
});

it('lets a lead approve an agent\'s credit, once', async () => {
  const now = '2026-12-10T10:00:00.000Z';
  const approved = await runtime.execute({ commandId: 'approve-c-1', now, operation: () => approveCredit('c-1', lee) });
  expect(approved.output).toEqual({ outcome: 'approved' });
  expect(runtime.row('Credit', 'c-1')?.value).toMatchObject({ status: 'approved', decidedBy: lee });

  const again = await runtime.execute({ commandId: 'approve-c-1-again', now, operation: () => approveCredit('c-1', lee) });
  expect(again.output).toEqual({ outcome: 'credit_already_decided' });
});

it('refuses to let anyone approve their own request', async () => {
  const own = await runtime.execute({ commandId: 'approve-c-2', now: '2026-12-10T10:00:00.000Z', operation: () => approveCredit('c-2', lee) });
  expect(own.output).toEqual({ outcome: 'own_credit_request' });
  expect(runtime.row('Credit', 'c-2')?.value).toMatchObject({ status: 'requested', decidedBy: null });
});
