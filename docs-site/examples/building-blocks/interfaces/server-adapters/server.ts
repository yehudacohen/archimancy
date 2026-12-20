import { type ArchimancyHonoEnv, honoArchimancyMiddleware } from '@archimancy/hono';
import type { ArchimancyFetchGateway } from '@archimancy/server';
import { Hono } from 'hono';
import { TeamInbox } from './application.js';

// A Hono server in front of the application. `gateway` is the application's Fetch gateway.
export function createSupportServer(gateway: ArchimancyFetchGateway) {
  const server = new Hono<ArchimancyHonoEnv>();

  // Admits each request: application calls inside a handler run as this request's caller.
  // basePath matches the application's publicRoutes.basePath.
  server.use('*', honoArchimancyMiddleware(gateway, { basePath: '/api' }));

  // Calls the TeamInbox view as the signed-in caller. Its authorize rule decides, as on any other path.
  server.get('/teams/:teamId/open-tickets', async (c) => {
    const tickets = await TeamInbox({ teamId: c.req.param('teamId') });
    return c.json({ count: tickets.length, tickets });
  });

  return server;
}
