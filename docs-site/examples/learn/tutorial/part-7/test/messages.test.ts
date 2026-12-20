import { createDeterministicNativeModelOperationRuntime } from '@archimancy/testing';
import { beforeEach, expect, it } from 'vitest';
import { applyMessage } from '../src/application';

const fixture = {
  Ticket: [
    { id: 't-1', value: { id: 't-1', customerEmail: 'sam@example.com', subject: 'Charged twice', team: null, status: 'open', priority: 'normal', createdAt: '2026-12-10 09:00:00+00' } },
    { id: 't-2', value: { id: 't-2', customerEmail: 'kim@example.com', subject: 'Old invoice', team: null, status: 'closed', priority: 'normal', createdAt: '2026-12-09 09:00:00+00' } },
    { id: 't-3', value: { id: 't-3', customerEmail: 'lou@example.com', subject: 'Refund missing', team: null, status: 'answered', priority: 'normal', createdAt: '2026-12-10 08:00:00+00' } },
  ],
  Message: [
    { id: 't-1:opened', value: { id: 't-1:opened', ticketId: 't-1', author: 'customer', body: 'I was charged twice.', createdAt: '2026-12-10 09:00:00+00' } },
    { id: 't-1:reply-1', value: { id: 't-1:reply-1', ticketId: 't-1', author: 'agent', body: 'The second charge is refunded.', createdAt: '2026-12-10 09:05:00+00' } },
    { id: 't-3:opened', value: { id: 't-3:opened', ticketId: 't-3', author: 'customer', body: 'Where is my refund?', createdAt: '2026-12-10 08:00:00+00' } },
    { id: 't-3:reply-1', value: { id: 't-3:reply-1', ticketId: 't-3', author: 'agent', body: 'It is on its way.', createdAt: '2026-12-10 08:05:00+00' } },
    { id: 't-3:again', value: { id: 't-3:again', ticketId: 't-3', author: 'customer', body: 'It has not arrived.', createdAt: '2026-12-10 09:10:00+00' } },
  ],
    Credit: [],
    TeamProposal: [],
};

let runtime: ReturnType<typeof createDeterministicNativeModelOperationRuntime>;
beforeEach(() => {
  runtime = createDeterministicNativeModelOperationRuntime(fixture);
});

const track = (commandId: string, ticketId: string) =>
  runtime.execute({ commandId, now: '2026-12-10T09:15:00.000Z', operation: () => applyMessage(ticketId) });

it('marks a ticket answered when support replied last', async () => {
  const result = await track('track-t-1', 't-1');
  expect(result.output).toEqual({ status: 'answered' });
  expect(runtime.row('Ticket', 't-1')?.value).toMatchObject({ status: 'answered' });
});

it('reopens an answered ticket when the customer wrote last', async () => {
  await track('track-t-3', 't-3');
  expect(runtime.row('Ticket', 't-3')?.value).toMatchObject({ status: 'open' });
});

it('gives the same status when the handler runs again', async () => {
  await track('track-t-1-reply', 't-1');
  await track('track-t-1-opened', 't-1');
  expect(runtime.row('Ticket', 't-1')?.value).toMatchObject({ status: 'answered' });
});

it('leaves a closed ticket closed', async () => {
  await track('track-t-2', 't-2');
  expect(runtime.row('Ticket', 't-2')?.value).toMatchObject({ status: 'closed' });
});
