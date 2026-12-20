import { expect, it } from 'vitest';
import { createSupportServer } from './server.js';

it('calls the view through the gateway as the request\'s caller', async () => {
  const seen: { path: string; cookie: string | null }[] = [];
  // A fake gateway: it records each call and answers with an empty snapshot.
  const server = createSupportServer({
    async handle(request) {
      const path = new URL(request.url).pathname;
      seen.push({ path, cookie: request.headers.get('cookie') });
      const query = decodeURIComponent(path.split('/').at(-2) ?? '');
      return Response.json({
        kind: 'snapshot', protocol: 'archimancy.query/v1alpha1', query, inputKey: '{}', value: [],
        cursor: 'c-1', capability: 'resetOnly', generatedAt: new Date().toISOString(),
      });
    },
  });

  const response = await server.request('http://127.0.0.1/teams/billing/open-tickets', {
    headers: { cookie: 'session=agent-1' },
  });

  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ count: 0, tickets: [] });
  expect(seen).toEqual([{ path: '/api/queries/Ticket.teamInbox/snapshot', cookie: 'session=agent-1' }]);
});
