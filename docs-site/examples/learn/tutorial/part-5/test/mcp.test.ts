import { applicationGraphFor } from '@archimancy/archimancy';
import { expect, it } from 'vitest';
import { composition, environments } from '../src/application';

it('publishes three tools, and only propose_team needs the propose scope', () => {
  const server = applicationGraphFor(composition)?.nodes.find((node) => node.kind === 'mcpServer');
  expect(server).toMatchObject({ path: '/mcp/triage', scopes: ['tickets:read'] });
  const tools = server?.kind === 'mcpServer' ? server.tools : [];
  expect(tools.map((tool) => [tool.publicName, tool.scopes ?? 'server default'])).toEqual([
    ['inbox', 'server default'],
    ['thread', 'server default'],
    ['propose_team', ['tickets:propose']],
  ]);
});

it('signs people in with Ory on local-oauth, and as the chosen developer on local', () => {
  expect(environments.explain('local').formatText()).toContain('IdentityProvider -> IdentityProvider.deterministic');
  expect(environments.explain('local-oauth').formatText()).toContain('IdentityProvider -> IdentityProvider.from');
});
