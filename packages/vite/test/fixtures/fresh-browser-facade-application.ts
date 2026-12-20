import { AI } from '@archimancy/ai';
import { app, IdentityProvider, module } from '@archimancy/archimancy';
import { entity, type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('fresh-browser-facade', {
  namespace: 'fresh-browser-facade',
});

application.provide(AI, AI.deterministic({ fixture: { response: 'ready' } }));
application.provide(IdentityProvider, IdentityProvider.deterministic({
  mode: 'starter',
  application: 'fresh-browser-facade',
  subject: 'fixture-user',
  audience: ['fresh-browser-facade'],
  catalogRevision: 'fixture-catalog-v1',
  authorityRevision: 'fixture-authority-v1',
}));

const records = pgTable('fresh_facade_records', {
  id: text('id').primaryKey(),
  body: text('body').notNull(),
});
const audits = pgTable('fresh_facade_audits', {
  id: text('id').primaryKey(),
  body: text('body').notNull(),
});
const database = application.database.postgres('application', {
  schema: { records, audits },
  migrations: { path: './drizzle' },
});
const Record = application.model(records, { name: 'Record', database });
const Audit = application.model(audits, { name: 'Audit', database });

const PublicEntryDefinition = entity('PublicEntry', {
  spec: type({ body: 'string' }),
  status: type({}),
});
const PublicEntry = application.crd(PublicEntryDefinition, {
  apiVersion: 'fixtures.archimancy.com/v1alpha1',
  create: {
    authorize: () => true,
    place: () => ({ namespace: 'default', generateName: 'entry-' }),
  },
});

export const CreateEntry = PublicEntry.create;
const publicRecordsModule = module(
  'fresh-public-records',
  { schema: { Record } },
  () => ({
    PublicRecords: Record.view({
      input: type({}),
      output: type({ id: 'string', body: 'string' }).array(),
      database,
      reads: [Audit],
      authorize: ({ principal }) => principal.kind !== 'anonymous',
      budgets: { timeoutMs: 1_234, maxRows: 17, maxResultBytes: 32_768 },
    }, async function listPublicRecords() {
      return [];
    }),
  }),
);
export const { PublicRecords } = application.include(publicRecordsModule);
export const RecentRecord = Record.view({
  input: type({ id: 'string' }),
  output: type({ id: 'string', body: 'string' }).or('null'),
  database,
  authorize: ({ principal }) => principal.kind !== 'anonymous',
}, async function loadRecentRecord() {
  return null;
});
const InternalRecord = Record.view({
  input: type({ id: 'string' }),
  output: type({ id: 'string', body: 'string' }).or('null'),
  database,
  authorize: ({ principal }) => principal.kind !== 'anonymous',
}, async function loadInternalRecord() {
  return null;
});
export const PublicStatus = application.query('public.status.v1', {
  input: type({}),
  output: type({ ready: 'boolean' }),
  database,
  reads: [Record],
  authorize: () => true,
  run: async () => ({ ready: true }),
});

application.gateway('public', { queries: [PublicStatus] });
const assistantIdentity = application.serviceIdentity('assistant');
assistantIdentity.can(InternalRecord, Audit.create);
export const Assistant = application.agent(
  'assistant',
  {
    identity: assistantIdentity,
    model: AI.model('deterministic', { capabilities: [AI.chat, AI.tools] }),
    instructions: 'Read one private record before answering.',
    tools: [Audit.create],
  },
  async (request, context) => {
    await Audit.create({ id: context.runId, body: 'assistant invoked' });
    return {
      threadId: request.threadId,
      runId: context.runId,
      record: await InternalRecord({ id: request.threadId }),
    };
  },
);

export const freshBrowserFacadeApplication = application.composition;
