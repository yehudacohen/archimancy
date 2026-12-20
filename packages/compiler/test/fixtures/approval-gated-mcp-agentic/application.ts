import { app, config } from '@archimancy/archimancy';
import { AgenticStarter, agenticProfilesWith } from '@archimancy/start-agentic';
import { pgTable, text } from 'drizzle-orm/pg-core';

// Neutral shape: an approval-gated command reached through MCP, received by an
// internal gateway that authenticates through the selected Ory identity.
export const application = app('approval-gated-mcp', { namespace: 'approval-gated-mcp-system' });
const identity = (context: Parameters<typeof AgenticStarter.identity>[1]) => AgenticStarter.identity({
  identitySchema: '{"type":"object"}', issuer: config.env('NEUTRAL_IDENTITY_ISSUER'),
}, context);
const providers = application.include(agenticProfilesWith({ migrations: { path: './migrations' }, starterIdentity: identity, developerIdentity: identity }));
const requests = pgTable('neutral_requests', { id: text('id').primaryKey(), label: text('label').notNull() });
const Request = application.model(requests, { name: 'NeutralRequest', database: providers.database });
const submit = Request.create.applicationPolicy().requireApproval({ message: 'Submit this request?', expiresIn: '15m' });
application.gateway('requests', {
  visibility: 'internal',
  commands: [submit],
  authorizeCommand: ({ principal }) => Boolean(principal.id),
  deployment: { namespace: 'approval-gated-mcp-system', cursorSecret: { name: 'requests-cursor', key: 'key' } },
});
application.role('requester').can(submit);
application.mcp('requests', {
  resource: 'https://requests.neutral.localhost/__archimancy/mcp/requests',
  tools: [{ name: 'submit_request', operation: submit, description: 'Submits one request.' }],
  access: { roles: ['requester'], maximumTokenLifetimeSeconds: 900 },
});
export const composition = application.composition;
