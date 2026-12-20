import { app, Database, EventLog, event, postgres, TransactionalDatabase, trustedContext, type } from '@archimancy/archimancy';
import { pgTable, text, timestamp } from 'drizzle-orm/pg-core';

const application = app('retained-snapshot-operations');
const provider = application.provide(TransactionalDatabase.named('records'), Database.postgres({
  name: 'primary', clusterName: 'records-db', namespace: 'records-system',
  database: 'records', instances: 1, storage: { size: '2Gi' },
}));
application.provide(EventLog, EventLog.jetStream({ name: 'snapshot-events', namespace: 'records-system' }));
const Scope = trustedContext('principalScope', { schema: type('string') });
const sources = pgTable('retained_snapshot_sources', {
  id: text('id').primaryKey(), kind: text('kind').notNull(), label: text('label').notNull(),
  principalScope: text('principal_scope').notNull(), body: text('body').notNull(),
  recordedAt: timestamp('recorded_at', { mode: 'string', withTimezone: true, precision: 6 }).notNull(),
});
const alpha = pgTable('retained_snapshot_alpha', {
  id: text('id').primaryKey(), label: text('label').notNull(), principalScope: text('principal_scope').notNull(),
});
const beta = pgTable('retained_snapshot_beta', {
  id: text('id').primaryKey(), label: text('label').notNull(), principalScope: text('principal_scope').notNull(),
});
const database = application.database.bind('records', {
  provider, schema: { sources, alpha, beta },
  access: postgres.rls({ context: Scope, column: 'principalScope', default: 'required' }),
});
const Source = application.model(sources, { name: 'SnapshotSource', database });
const Alpha = application.model(alpha, { name: 'Alpha', database });
const Beta = application.model(beta, { name: 'Beta', database });
const AlphaRetained = event('alpha.retained.v1', { payload: type({ id: 'string', label: 'string' }) });
const BetaRetained = event('beta.retained.v1', { payload: type({ id: 'string', label: 'string' }) });

Alpha.create.beforeCommit({ events: [AlphaRetained] }, async function preserveAlpha(value, _input, context) {
  const source = await Source.get(value.identity);
  if (source?.value.kind !== 'alpha' || source.value.label !== value.value.label) {
    throw new Error('Retained alpha correspondence mismatch.');
  }
  if (context.recoverySource) context.recoverFact(AlphaRetained, { id: value.identity, label: value.value.label }, context.recoverySource);
});
Beta.create.beforeCommit({ events: [BetaRetained] }, async function preserveBeta(value, _input, context) {
  const source = await Source.get(value.identity);
  if (source?.value.kind !== 'beta' || source.value.label !== value.value.label) {
    throw new Error('Retained beta correspondence mismatch.');
  }
  if (context.recoverySource) context.recoverFact(BetaRetained, { id: value.identity, label: value.value.label }, context.recoverySource);
});
Source.on.create({ processor: { replicas: 1, concurrency: 1 } }, async function selectOwningOperation(created) {
  const input = { id: created.value.id, label: created.value.label, principalScope: created.value.principalScope };
  if (created.value.kind === 'alpha') await Alpha.create(input);
  else if (created.value.kind === 'beta') await Beta.create(input);
  else throw new Error('Unknown retained source kind.');
});
application.role('migration-administrator').can(Alpha.create.all()).can(Beta.create.all());
export function snapshotFixtureSchema() { return { sources, alpha, beta }; }
export const composition = application.composition;
