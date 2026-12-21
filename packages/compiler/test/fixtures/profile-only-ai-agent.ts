import { AI, AIBackend } from '@archimancy/ai';
import { app, config, Database, EventLog, IdentityProvider, TransactionalDatabase } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('profile-only-agent', { namespace: 'profile-only-agent' });
const inference = AI.named('inference');
application.profile('development', profile => {
  profile.provide(TransactionalDatabase, Database.postgres({
    name: 'profile-only-agent',
    clusterName: 'profile-only-agent-db',
    namespace: 'profile-only-agent',
    database: 'profile_only_agent',
  }));
  profile.provide(EventLog, EventLog.jetStream());
  profile.provide(inference, AI.envoy({
  provision: false,
  versions: { envoyGateway: 'v1.10.0', aiGateway: 'v1.3.0', gatewayApi: 'v1.6.1' },
  models: { assistant: { fallback: 'disabled', backends: [AIBackend.openAICompatible('local', {
    endpoint: config.env.url('PROFILE_AI_ENDPOINT'), model: config.env('PROFILE_AI_MODEL'), allowInsecureHttp: true,
  })] } },
  }));
});
application.provide(IdentityProvider, IdentityProvider.deterministic({
  mode: 'starter', application: 'profile-only-agent', subject: 'test', audience: ['profile-only-agent'],
  catalogRevision: 'test', authorityRevision: 'test',
}));
const records = pgTable('profile_agent_records', { id: text('id').primaryKey() });
const database = application.database.postgres('application', { schema: { records }, migrations: { path: './drizzle' } });
const Record = application.model(records, { name: 'Record', database });
const identity = application.serviceIdentity('assistant');
identity.can(Record.create);
application.gateway('tools', { commands: [Record.create], authorizeCommand: async () => true, deployment: { namespace: 'profile-only-agent', cursorSecret: { name: 'profile-agent-cursor', key: 'key' } } });
export const Assistant = application.agent('assistant', {
  identity, model: AI.model('assistant', { capabilities: [AI.chat], inference }),
  instructions: 'Return the admitted answer.', tools: [Record.create],
}, async (request, context) => ({ threadId: request.threadId, runId: context.runId }));
export const profileOnlyAgent = application.composition;
