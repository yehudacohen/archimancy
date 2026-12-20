// Neutral fixture for profile-selected layouts (production layouts P2) and least-privilege placement (0al).
// Four authored worker groups, three stream processors on two databases, a model with its own command
// processor, and one public gateway serving an anonymous catalog read beside a signed-in holdings read and
// a holdings command. Profile `local` keeps the authored placement; `local-production` selects a layout.
import { app, type ApplicationAssemblyProfileBuilder, Database, EventLog, IdentityProvider, TransactionalDatabase, WorkflowEngine, WorkflowGateway } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';

export const application = app('neutral-production-layout', { namespace: 'neutral-layout-system' });
const identity = IdentityProvider.fromEvidence(async (request: Request) => {
  if (request.headers.get('x-neutral-identity') !== 'neutral-user') return undefined;
  const evidence: NonNullable<Awaited<ReturnType<Parameters<typeof IdentityProvider.fromEvidence>[0]>>> = {
    kind: 'provider-identity-evidence', principal: { id: 'neutral-user', kind: 'human', authenticationMethod: 'fixture-header',
      audience: ['neutral-production-layout'], identity: { id: 'fixture:neutral-user', kind: 'human', issuer: 'neutral-layout', subject: 'neutral-user' } },
    trustedContext: { workspace: 'neutral-workspace' },
  };
  return evidence;
});
application.provide(IdentityProvider, identity);
const native = Database.postgres.local({ context: 'inert-daemon' });
const provider = application.provide(TransactionalDatabase, native);
const engine = WorkflowEngine.hatchet({ name: 'neutral-layout-engine', namespace: 'neutral-layout-system', mode: 'stack' });
application.provide(WorkflowEngine, engine);
const events = EventLog.jetStream({ name: 'neutral-layout-events', namespace: 'neutral-layout-system', storageSize: '1Gi' });

const catalogItems = pgTable('layout_catalog_items', { id: text('id').primaryKey(), title: text('title').notNull() });
const holdings = pgTable('layout_holdings', { id: text('id').primaryKey(), owner: text('owner').notNull() });
const marks = pgTable('layout_marks', { id: text('id').primaryKey() });
const audits = pgTable('layout_audits', { id: text('id').primaryKey() });
const notes = pgTable('layout_notes', { id: text('id').primaryKey() });
const ledger = application.database.bind('application', { provider, schema: { catalogItems, holdings, marks } });
const archive = application.database.bind('archive', { provider, schema: { audits, notes } });
export const CatalogItem = application.model(catalogItems, { name: 'LayoutCatalogItem', database: ledger });
export const Holding = application.model(holdings, { name: 'LayoutHolding', database: ledger, processor: { group: 'holding-commands' } });
const Mark = application.model(marks, { name: 'LayoutMark', database: ledger });
export const Audit = application.model(audits, { name: 'LayoutAudit', database: archive });
const Note = application.model(notes, { name: 'LayoutNote', database: archive });

CatalogItem.on.create(async function markCreated(created) { await Mark.insert({ id: `created-${created.value.id}` }); });
CatalogItem.on.update(async function markUpdated(updated) { await Mark.insert({ id: `updated-${updated.current.id}` }); });
Audit.on.create(async function noteAudit(created) { await Note.insert({ id: created.value.id }); });

const io = { input: type({ id: 'string' }), output: type({ id: 'string', group: 'string' }) };
export const Intake = application.workflow('neutral.layout.intake.v1', io,
  { worker: { group: 'intake', replicas: 1, taskSlots: 2, durableSlots: 2 }, retries: 1 }, async input => ({ id: input.id, group: 'intake' }));
export const Enrich = application.workflow('neutral.layout.enrich.v1', io,
  { worker: { group: 'enrich', replicas: 1, taskSlots: 4, durableSlots: 2 }, retries: 1 }, async input => ({ id: input.id, group: 'enrich' }));
export const Publish = application.workflow('neutral.layout.publish.v1', io,
  { worker: { group: 'publish', replicas: 1, taskSlots: 2, durableSlots: 2 }, retries: 1 }, async input => ({ id: input.id, group: 'publish' }));
export const Retain = application.workflow('neutral.layout.retention.v1', io,
  { worker: { group: 'retention', replicas: 1, taskSlots: 2, durableSlots: 2 }, retries: 1 }, async input => ({ id: input.id, group: 'retention' }));

export const CatalogPage = application.query('neutral.layout.catalog.v1', {
  input: type({}), output: CatalogItem.schema.select.array(), database: ledger, reads: [CatalogItem],
  authorize: () => true,
  run: async ({ context }) => context.database(ledger).select().from(CatalogItem),
}).public();
export const HoldingsPage = application.query('neutral.layout.holdings.v1', {
  input: type({}), output: Holding.schema.select.array(), database: ledger, reads: [Holding],
  authorize: ({ principal }) => principal.identity?.subject === 'neutral-user',
  run: async ({ context }) => context.database(ledger).select().from(Holding),
}).public();
application.gateway('public', {
  visibility: 'public', basePath: '/__archimancy/v1/queries',
  deployment: { namespace: 'neutral-layout-system', cursorSecret: { name: 'neutral-layout-cursors', key: 'key' } },
  queries: [CatalogPage, HoldingsPage],
  commands: [Holding.create],
  authorizeCommand: ({ principal }) => principal.identity?.subject === 'neutral-user',
});

const providers = (profile: ApplicationAssemblyProfileBuilder) => {
  profile.provide(TransactionalDatabase, native);
  profile.provide(IdentityProvider, identity);
  profile.provide(WorkflowEngine, engine);
  profile.provide(WorkflowGateway, WorkflowGateway.local());
  profile.provide(EventLog, events);
};
application.profile('local', providers);
application.profile('local-production', profile => {
  providers(profile);
  profile.defaults({ layout: {
    workers: [
      { name: 'pipeline', members: ['intake', 'enrich'] },
      { name: 'publishing', members: ['publish', 'retention'], reason: 'cadence', note: 'publishing and retention run on their own schedule' },
    ],
    commands: [
      { name: 'ledger-processor', members: [{ database: 'application' }] },
      { name: 'archive-processor', members: [{ database: 'archive' }] },
    ],
    streams: [
      { name: 'ledger-reactions', members: [{ database: 'application' }] },
      { name: 'archive-reactions', members: [{ database: 'archive' }] },
    ],
    http: [{ name: 'public-reads', reason: 'authority', note: 'anonymous catalog reads hold only their read grants',
      members: [{ gateway: 'public', queries: [CatalogPage] }] }],
  } });
});
application.profile('local-production-remaining', profile => {
  providers(profile);
  profile.defaults({ layout: {
    workers: [
      { name: 'pipeline', members: ['intake', 'enrich'] },
      { name: 'publishing', members: [{ remaining: true }], reason: 'cadence', note: 'remaining workers run on their own schedule' },
    ],
  } });
});

export const composition = application.composition;
