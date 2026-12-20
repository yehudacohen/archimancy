import { createDeterministicNativeModelOperationRuntime } from '@archimancy/testing';
import { beforeEach, expect, it } from 'vitest';
import { approveProposal, routeTicket } from '../src/application';

const lee = 'identity:deterministic:lee';

let runtime: ReturnType<typeof createDeterministicNativeModelOperationRuntime>;
beforeEach(() => {
  runtime = createDeterministicNativeModelOperationRuntime({
    Ticket: [{ id: 't-1', value: { id: 't-1', customerEmail: 'sam@example.com', subject: 'Charged twice', team: null, status: 'open', priority: 'normal', createdAt: '2026-12-10 09:00:00+00' } }],
    Message: [],
    Credit: [],
    TeamProposal: [{ id: 'p-1', value: { id: 'p-1', ticketId: 't-1', team: 'billing', reason: 'Mentions a double charge.', proposedBy: 'identity:ory:ana', status: 'proposed', decidedBy: null, createdAt: '2026-12-10 09:01:00+00' } }],
  });
});

it('approves a proposal once', async () => {
  const now = '2026-12-10T09:05:00.000Z';
  const approved = await runtime.execute({ commandId: 'approve-p-1', now, operation: () => approveProposal('p-1', lee) });
  expect(approved.output).toEqual({ outcome: 'approved' });
  expect(runtime.row('TeamProposal', 'p-1')?.value).toMatchObject({ status: 'approved', decidedBy: lee });

  const again = await runtime.execute({ commandId: 'approve-p-1-again', now, operation: () => approveProposal('p-1', lee) });
  expect(again.output).toEqual({ outcome: 'proposal_already_decided' });
});

it('routes the ticket to the approved team, and a repeat changes nothing', async () => {
  const now = '2026-12-10T09:05:01.000Z';
  const routed = await runtime.execute({ commandId: 'route-t-1', now, operation: () => routeTicket('t-1', 'billing') });
  expect(routed.output).toEqual({ routed: true });
  expect(runtime.row('Ticket', 't-1')?.value).toMatchObject({ team: 'billing' });

  const repeat = await runtime.execute({ commandId: 'route-t-1', now, attempt: 2, operation: () => routeTicket('t-1', 'billing') });
  expect(repeat.output).toEqual({ routed: false });
});
