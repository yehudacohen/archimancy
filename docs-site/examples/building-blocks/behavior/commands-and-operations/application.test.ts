import { createDeterministicNativeModelOperationRuntime } from '@archimancy/testing';
import { expect, it } from 'vitest';
import { ClaimTicket } from './application.js';

it('claims a ticket once, replays the outcome and refuses a stale generation', async () => {
  // An in-memory transaction fixture that runs the authored operation without a database.
  const runtime = createDeterministicNativeModelOperationRuntime({
    Ticket: [{ id: 't-1', value: { id: 't-1', subject: 'Refund', body: 'Please refund', team: null, status: 'open' } }],
    TicketOwner: [],
    TicketClaim: [],
  });
  const options = { now: '2026-12-10T12:00:00.000Z', principal: { id: 'triage-agent', kind: 'service', authenticationMethod: 'service-token' } as never };
  const claim = { id: '9f1c2a8e-0b7d-4c3e-9a51-3d2f6e8b7c10', request: { ticketId: 't-1', ownerId: 'triage-agent', expectedGeneration: 0 } };

  const first = await runtime.operate(ClaimTicket, claim, options);
  expect(first.record).toMatchObject({ outcome: 'claimed', previousOwnerId: null, generation: 1, operatedByPrincipalId: 'triage-agent' });
  expect(runtime.row('TicketOwner', 't-1')?.value).toMatchObject({ ownerId: 'triage-agent', generation: 1 });

  // The same identity and request returns the kept outcome without running again.
  expect(await runtime.operate(ClaimTicket, claim, options)).toEqual({ replayed: true, record: first.record });

  // A person who read the ticket before the agent claimed it is refused by the fence.
  const late = { id: '2b7e4f10-6c1d-4a8e-8f3b-5e9d0c1a2b34', request: { ticketId: 't-1', ownerId: 'ana', expectedGeneration: 0 } };
  const stale = await runtime.operate(ClaimTicket, late, options);
  expect(stale.record).toMatchObject({ outcome: 'rejected', rejectionCode: 'stale-generation' });
  expect(runtime.row('TicketOwner', 't-1')?.value).toMatchObject({ ownerId: 'triage-agent' });
});
