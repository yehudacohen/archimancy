import { app, ApplicationHost, config, Database, EventLog, TransactionalDatabase, WorkflowEngine } from '@archimancy/archimancy';
import { AgenticStarter, agenticProfilesWith } from '@archimancy/start-agentic';
import { type } from 'arktype';

// Neutral public-helper shape: selected external identity, owned HTTP workload.
const application = app('neutral-local-identity', { namespace: 'neutral-identity-system' });
const database = Database.postgres.local();
const binding = application.provide(TransactionalDatabase.named('primary'), database);
application.model('Record', { spec: type({ id: 'string' }), database: binding });
const identity = AgenticStarter.identity({ identitySchema: '{"type":"object"}',
  issuer: config.env('NEUTRAL_IDENTITY_ISSUER'), connection: {
    publicUrl: config.env('NEUTRAL_IDENTITY_PUBLIC'), adminUrl: config.env('NEUTRAL_IDENTITY_ADMIN'),
  } }, { application: 'neutral-local-identity', namespace: 'neutral-identity-system' });
application.include(agenticProfilesWith({ localProviders: {
  database, events: EventLog.jetStream(), identity,
  workflows: WorkflowEngine.hatchet({ provision: false, hostPort: 'workflow.example.test:7070', apiUrl: 'https://workflow.example.test' }),
  host: ApplicationHost.managed({ name: 'neutral-local-host', namespace: 'neutral-identity-system' }),
} }));
export const ping = application.http('administration').post('ping', '/ping', { input: type({}), output: type({ ok: 'boolean' }) }, async () => ({ ok: true }));
export const composition = application.composition;
