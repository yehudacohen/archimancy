import { app, applicationGraphFor, applicationModelCommandBindingForOperation, Database, field, model, postgres, TransactionalDatabase, trustedContext } from '@archimancy/archimancy';
import { type } from 'arktype';

export const Record = model('neutral_public_scoped_records', {
  id: field.text('id').primaryKey().default(''),
  opaqueId: field.text('opaque_id').notNull(),
  scope: field.text('scope').notNull().default(''),
  label: field.text('label').notNull(),
}, { name: 'Record', identityPolicy: {
  apiVersion: 'archimancy.scopedScalarIdentity/v1alpha1', kind: 'trusted-context-opaque',
  context: 'scope', opaqueProperty: 'opaqueId',
} });
export const Audit = model('neutral_public_scoped_audits', {
  id: field.text('id').primaryKey(),
  recordId: field.text('record_id').notNull(),
  scope: field.text('scope').notNull().default(''),
  label: field.text('label').notNull(),
}, { name: 'Audit' });

export const application = app('neutral-public-scoped-generated');
const requirement = TransactionalDatabase.named('records');
const Scope = trustedContext('scope', { schema: type('string') });
const access = postgres.rls({ context: Scope, column: 'scope' });
const implementation = Database.postgres.local({ access });
const provider = application.provide(requirement, implementation);
application.profile('local', profile => { profile.provide(requirement, implementation); });
application.database.bind('records', {
  provider,
  schema: { Record, Audit }, migrations: { path: './migrations' },
  access,
});

Record.create.beforeCommit({ transaction: { models: [Record, Audit] }, history: true }, async (record, input, context) => {
  if (input.label === 'reject') throw new Error('neutral public rejection');
  if (input.label === 'forge') record.patch({ spec: { opaqueId: 'forged' } });
  const id = context.id('audit');
  await context.models.Audit?.create({ id, spec: { id, recordId: record.identity, label: input.label } });
});

export const graph = applicationGraphFor(application.composition);
export const plan = application.implementationPlan('local');
export const createRecord = applicationModelCommandBindingForOperation(Record.create);
export const createAudit = applicationModelCommandBindingForOperation(Audit.create);
export const updateRecord = applicationModelCommandBindingForOperation(Record.update);
export const deleteRecord = applicationModelCommandBindingForOperation(Record.delete);
