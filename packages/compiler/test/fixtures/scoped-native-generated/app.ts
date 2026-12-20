import { app, applicationGraphFor, applicationModelCommandBindingForOperation, Database, postgres, TransactionalDatabase, trustedContext } from '@archimancy/archimancy';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const records = pgTable('neutral_scoped_records', {
  id: text('id').primaryKey().default(''),
  opaqueId: text('opaque_id').notNull(),
  scope: text('scope').notNull().default(''),
  label: text('label').notNull(),
});
export const audits = pgTable('neutral_scoped_audits', {
  id: text('id').primaryKey(),
  recordId: text('record_id').notNull(),
  scope: text('scope').notNull().default(''),
  label: text('label').notNull(),
});

export const application = app('neutral-scoped-native-generated');
const requirement = TransactionalDatabase.named('records');
const scope = trustedContext('scope', { schema: type('string') });
const access = postgres.rls({ context: scope, column: 'scope' });
const implementation = Database.postgres.local({ access });
const provider = application.provide(requirement, implementation);
application.profile('local', profile => { profile.provide(requirement, implementation); });
const database = application.database.bind('records', {
  provider, schema: { records, audits }, migrations: { path: './migrations' },
  access,
});
export const Record = application.model(records, { name: 'Record', database,
  identityPolicy: { apiVersion: 'archimancy.scopedScalarIdentity/v1alpha1', kind: 'trusted-context-opaque', context: 'scope', opaqueProperty: 'opaqueId' },
});
export const Audit = application.model(audits, { name: 'Audit', database });

Record.create.beforeCommit({ transaction: { models: [Record, Audit] }, history: true }, async (record, input, context) => {
  if (input.label === 'reject') throw new Error('neutral scoped rejection');
  if (input.label === 'mutate-opaque') record.patch({ spec: { opaqueId: 'forged' } });
  if (input.label === 'mutate-scope') record.patch({ spec: { scope: 'forged' } });
  if (input.label === 'mutate-id') record.patch({ spec: { id: 'forged' } });
  const id = context.id('audit');
  await context.models.Audit?.create({ id, spec: { id, recordId: record.identity, label: input.label } });
});

export const graph = applicationGraphFor(application.composition);
export const plan = application.implementationPlan('local');
export const createRecord = applicationModelCommandBindingForOperation(Record.create);
export const updateRecord = applicationModelCommandBindingForOperation(Record.update);
export const deleteRecord = applicationModelCommandBindingForOperation(Record.delete);
