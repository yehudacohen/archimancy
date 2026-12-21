// Neutral public-authoring native shape: two real helper callback roots, one selected supplied DB.
import { app, config, Database, defineApplicationCapabilityImplementation,
  IdentityProvider, TransactionalDatabase, EventLog, Lakehouse, LakehouseDataset, event, type ApplicationCapabilityImplementationOptions } from '@archimancy/archimancy';
import { applicationCapabilityImplementationSource } from '@archimancy/core';
import { AgenticStarter } from '@archimancy/start-agentic';
import { type } from 'arktype';
const application = app('neutral-two-identity-roots', { namespace: 'neutral-identity-system' });
const Primary = TransactionalDatabase.named('primary');
const database = Database.postgres.local({ context: 'orbstack', image: `docker.io/library/postgres@sha256:${'a'.repeat(64)}`,
  physical: { port: 24481, containerName: 'neutral-identity-db', volumeName: 'neutral-identity-data' } });
const binding = application.provide(Primary, database);
application.model('Record', { spec: type({ id: 'string' }), database: binding });
const options = { identitySchema: '{"type":"object"}', issuer: config.env('NEUTRAL_IDENTITY_ISSUER'),
  connection: { publicUrl: config.env('NEUTRAL_IDENTITY_PUBLIC'), adminUrl: config.env('NEUTRAL_IDENTITY_ADMIN') } };
const context = { application: 'neutral-two-identity-roots', namespace: 'neutral-identity-system' };
const Qualified = IdentityProvider.named('primary');
const unqualified = AgenticStarter.identity(options, context), qualified = AgenticStarter.identity(options, context, Qualified);
const declaration = (value: typeof unqualified): ApplicationCapabilityImplementationOptions<typeof unqualified> => {
  const source = applicationCapabilityImplementationSource(value);
  if (!source) throw new Error('Missing genuine public helper declaration');
  return { ...source, value, dependencies: [{ slot: 'database', requirement: TransactionalDatabase,
    input: database, requiredGuarantees: ['transactions','strongReads'], operations: ['database.read','database.write'],
    visibility: 'explicitly-provided' }] };
};
const History = LakehouseDataset.named('neutral-history');
const dataset = Lakehouse.duckdbDataset({ root: '.archimancy/neutral-history' });
const events = EventLog.jetStream({ name: 'neutral-native-history-events', provision: true, replicas: 1, storageSize: '1Gi' });
application.provide(History, dataset);
application.profile('local', profile => {
  profile.provide(Primary, database);
  profile.provide(History, dataset);
  profile.provide(EventLog, events);
  profile.provide(IdentityProvider, defineApplicationCapabilityImplementation(IdentityProvider, declaration(unqualified)));
  profile.provide(Qualified, defineApplicationCapabilityImplementation(Qualified, declaration(qualified)));
});
export const ping = application.http('administration').post('ping', '/ping', { input: type({}), output: type({ ok: 'boolean' }) }, async () => ({ ok: true }));
const Recorded = event('neutral.recorded.v1', { payload: type({ id: 'string' }) });
export const HistoryPublication = Recorded.publish(History, type({ id: 'string' }), (row, output) => output.append(row));
export const composition = application.composition;
