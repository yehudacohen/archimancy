import { createDeterministicNativeModelOperationRuntime } from '@archimancy/testing';
import { beforeEach, expect, it } from 'vitest';
import { routeTicket } from './application.js';

// Fixture rows: the state each test starts from, keyed by model name.
const fixture = {
  Ticket: [
    { id: 't-1', value: { id: 't-1', customerId: 'c-1', subject: 'Charged twice', team: null, status: 'open' } },
    { id: 't-2', value: { id: 't-2', customerId: 'c-2', subject: 'Old invoice', team: 'billing', status: 'closed' } },
  ],
  Message: [],
};

let runtime: ReturnType<typeof createDeterministicNativeModelOperationRuntime>;
beforeEach(() => {
  // A fresh in-memory store for every test, seeded from the fixture.
  runtime = createDeterministicNativeModelOperationRuntime(fixture);
});

it('routes an open ticket and records one event', async () => {
  const result = await runtime.execute({
    commandId: 'route-t-1',
    now: '2026-12-10T09:00:00.000Z',
    operation: () => routeTicket('t-1', 'billing'),
  });

  expect(result.output).toEqual({ routed: true });
  expect(runtime.row('Ticket', 't-1')?.value).toMatchObject({ team: 'billing' });
  expect(result.events).toMatchObject([
    { contractId: 'tickets.routed.v1', payload: { ticketId: 't-1', team: 'billing', routedAt: '2026-12-10T09:00:00.000Z' } },
  ]);
});

it('leaves a closed ticket where it is', async () => {
  const result = await runtime.execute({
    commandId: 'route-t-2',
    now: '2026-12-10T09:05:00.000Z',
    operation: () => routeTicket('t-2', 'technical'),
  });

  expect(result.output).toEqual({ routed: false });
  expect(runtime.row('Ticket', 't-2')?.value).toMatchObject({ team: 'billing' });
  expect(runtime.events()).toEqual([]);
});

it('commits nothing when the function throws after its writes', async () => {
  await expect(runtime.execute({
    commandId: 'route-then-fail',
    now: '2026-12-10T09:10:00.000Z',
    operation: async () => {
      await routeTicket('t-1', 'technical');
      throw new Error('notification service unavailable');
    },
  })).rejects.toThrow('notification service unavailable');

  expect(runtime.row('Ticket', 't-1')?.value).toMatchObject({ team: null });
  expect(runtime.events()).toEqual([]);
});

it('changes nothing when a command is retried', async () => {
  const call = { commandId: 'route-t-1', now: '2026-12-10T09:00:00.000Z', operation: () => routeTicket('t-1', 'billing') };
  await runtime.execute(call);
  const retry = await runtime.execute({ ...call, attempt: 2 });

  expect(retry.output).toEqual({ routed: true });
  expect(retry.events).toEqual([]);
  expect(runtime.events()).toHaveLength(1);
});
