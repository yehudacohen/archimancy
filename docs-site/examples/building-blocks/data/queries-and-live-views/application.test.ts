import { applicationGraphFor } from '@archimancy/archimancy';
import { expect, it } from 'vitest';
import { application, TeamInbox } from './application.js';

it('registers each view under its model and function name, with its budgets', () => {
  const graph = applicationGraphFor(application.composition);
  const inbox = graph?.nodes.find((node) => node.id === 'query.Ticket.teamInbox');

  expect(TeamInbox.operation.id).toBe('Ticket.teamInbox');
  expect(inbox).toMatchObject({
    kind: 'query',
    budgets: { maxRows: 100, timeoutMs: 5_000, maxResultBytes: 1_048_576 },
    httpReads: [{ server: 'api', name: 'team-inbox', path: '/inbox' }],
  });
});
