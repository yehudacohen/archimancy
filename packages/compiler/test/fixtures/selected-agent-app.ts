import { AI, AIBackend } from '@archimancy/ai';
import { app, config, Database, EventLog, IdentityProvider, postgres, TransactionalDatabase, trustedContext } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { applicationConversations } from '@archimancy/conversations';

  const application = app('selected-agent-proof', { namespace: 'selected-agent-proof' });
  application.provide(AI, AI.deterministic({ fixture: { response: 'unused' } }));
  application.provide(IdentityProvider, IdentityProvider.deterministic({ mode: 'starter', application: 'selected-agent-proof', subject: 'test', audience: ['selected-agent-proof'], catalogRevision: 'test', authorityRevision: 'test' }));
  application.provide(EventLog, EventLog.jetStream({ name: 'selected-agent-events', provision: false, servers: ['nats://events.example.test:4222'] }));
  const backend = AIBackend.openAICompatible('primary', {
    model: config.env('MODEL'), endpoint: config.env.url('ENDPOINT'), allowInsecureHttp: true,
  });
  const Primary = TransactionalDatabase.named('primary');
  application.profile('local', profile => {
    profile.provide(Primary, Database.postgres({ clusterName: 'selected-agent-db', namespace: 'selected-agent-proof', database: 'application' }));
    profile.provide(AI, AI.envoy({ provision: false,
    versions: { envoyGateway: 'v1.10.0', aiGateway: 'v1.3.0', gatewayApi: 'v1.6.1' },
    models: { assistant: { fallback: 'disabled', backends: [backend] } },
    }));
  });
  application.profile('unused', profile => profile.provide(AI, AI.deterministic({ fixture: { response: 'UNSELECTED_SENTINEL' } })));
  const database = application.database.bind('application', {
    provider: application.inject(Primary),
    schema: { applicationConversations }, migrations: { path: './drizzle' },
    access: postgres.rls({
      context: trustedContext('principalScope', { schema: type('string') }),
      column: 'principalScope',
      setting: 'archimancy.context.agentConversationScope',
    }),
  });
  const Conversation = application.model(applicationConversations, { name: 'Conversation', database });
  const identity = application.serviceIdentity('assistant');
  identity.can(Conversation.create);
  application.gateway('tools', { commands: [Conversation.create], authorizeCommand: async () => true,
    deployment: { namespace: 'selected-agent-proof', cursorSecret: { name: 'cursor', key: 'key' } },
  });
  application.agent('assistant', {
    identity, model: AI.model('assistant', { capabilities: [AI.chat] }),
    instructions: 'Answer the question.', tools: [Conversation.create],
  }, async (request, context) => ({ threadId: request.threadId, runId: context.runId }));

export const selectedAgentProof = application.composition;
