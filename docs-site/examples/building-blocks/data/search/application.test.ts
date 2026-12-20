import { expect, it } from 'vitest';
import { TicketSearch } from './application.js';

it('re-indexes a ticket when its customer changes, and rebuilds by generation', () => {
  expect(TicketSearch.search.operation.id).toBe('ticket-search.search');
  expect(TicketSearch.plan.inverseInvalidation).toContainEqual(expect.objectContaining({
    sourceModel: 'Customer',
    affectedRoot: 'Ticket',
    relationships: ['customer'],
  }));
  expect(TicketSearch.plan.synchronization).toMatchObject({ historyLoss: 'rebuildRequired' });
  expect(TicketSearch.plan.rebuild).toMatchObject({ cutover: 'atomicAlias' });
});
