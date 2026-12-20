import { applicationGraphFor } from '@archimancy/archimancy';
import { expect, it } from 'vitest';
import { composition } from './application.js';

it('publishes three tools, and only route_ticket needs the write scope', () => {
  const server = applicationGraphFor(composition)?.nodes.find((node) => node.kind === 'mcpServer');
  expect(server).toMatchObject({ path: '/mcp/support', scopes: ['tickets:read'] });
  const tools = server?.kind === 'mcpServer' ? server.tools : [];
  expect(tools.map((tool) => [tool.publicName, tool.scopes ?? 'server default'])).toEqual([
    ['open_tickets', 'server default'],
    ['ticket_status', 'server default'],
    ['route_ticket', ['tickets:write']],
  ]);
});
