import { applicationGraphFor } from '@archimancy/archimancy';
import { expect, it } from 'vitest';
import { application } from './application.js';

it('serves the inbox view on GET and the reply command on POST with an idempotency key', () => {
  const graph = applicationGraphFor(application.composition);
  const server = graph?.nodes.find((node) => node.kind === 'server' && node.name === 'api');
  const inbox = graph?.nodes.find((node) => node.id === 'query.Ticket.teamInbox');

  expect(inbox).toMatchObject({ httpReads: [{ server: 'api', name: 'team-inbox', path: '/inbox' }] });
  expect(server).toMatchObject({
    routes: [{
      id: 'reply-to-ticket',
      method: 'POST',
      path: '/tickets/:ticketId/replies',
      functionNative: { idempotency: { source: 'http-idempotency-key' } },
    }],
  });
});
