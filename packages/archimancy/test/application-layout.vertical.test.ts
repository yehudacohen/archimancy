// Profile-selected layouts (production layouts P2): the layout projection over a real authored graph, its
// refusals, and how a profile stores a layout. The compiled path, grants and the Local run are covered in
// packages/compiler/test/production-layout.vertical.test.ts and the Local lifetime e2e.
import { app, applicationGraphFor, Database, TransactionalDatabase, WorkflowEngine } from '@archimancy/archimancy';
import { type ApplicationGraph, explainApplicationGraph } from '@archimancy/core';
import { type ApplicationLayout, applicationGraphWithLayout, applicationLayoutGroups, snapshotApplicationLayout } from '@archimancy/core/layout';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, expectTypeOf, test } from 'vitest';

/** Four worker groups (one with its own egress), three stream processors on two databases, a split command processor, a public gateway. */
function neutralApplication(options: { readonly restrictedEgress?: boolean } = {}) {
  const application = app('neutral-layout-graph', { namespace: 'neutral-layout-graph' });
  const native = Database.postgres.local({ context: 'inert-daemon' });
  const provider = application.provide(TransactionalDatabase, native);
  application.provide(WorkflowEngine, WorkflowEngine.hatchet({ name: 'neutral-layout-engine', namespace: 'default', mode: 'stack' }));
  const items = pgTable('layout_items', { id: text('id').primaryKey() });
  const holdings = pgTable('layout_holdings', { id: text('id').primaryKey() });
  const audits = pgTable('layout_audits', { id: text('id').primaryKey() });
  const ledger = application.database.bind('ledger', { provider, schema: { items, holdings } });
  const archive = application.database.bind('archive', { provider, schema: { audits } });
  const Item = application.model(items, { name: 'LayoutItem', database: ledger });
  const Holding = application.model(holdings, { name: 'LayoutHolding', database: ledger, processor: { group: 'holding-commands' } });
  const Audit = application.model(audits, { name: 'LayoutAudit', database: archive });
  Item.on.create(async function auditItem(created) { await Audit.insert({ id: created.value.id }); });
  Item.on.update(async function touchItem(updated) { await Audit.insert({ id: `updated-${updated.current.id}` }); });
  Audit.on.create(async function holdAudit(created) { await Holding.insert({ id: created.value.id }); });
  const io = { input: type({ id: 'string' }), output: type({ id: 'string' }) };
  application.workflow('neutral.layout.intake.v1', io, { worker: { group: 'intake', taskSlots: 2 } }, async input => ({ id: input.id }));
  application.workflow('neutral.layout.enrich.v1', io, { worker: { group: 'enrich', taskSlots: 8 } }, async input => ({ id: input.id }));
  application.workflow('neutral.layout.publish.v1', io, { worker: { group: 'publish' } }, async input => ({ id: input.id }));
  application.workflow('neutral.layout.retention.v1', io,
    { worker: { group: 'retention', ...(options.restrictedEgress ? { egress: 'sameNamespace' as const } : {}) } }, async input => ({ id: input.id }));
  const Catalog = application.query('neutral.layout.catalog.v1', { input: type({}), output: Item.schema.select.array(), database: ledger, reads: [Item],
    authorize: () => true, run: async ({ context }) => context.database(ledger).select().from(Item) }).public({ anonymous: true });
  const Mine = application.query('neutral.layout.holdings.v1', { input: type({}), output: Holding.schema.select.array(), database: ledger, reads: [Holding],
    authorize: ({ principal }) => principal.identity?.subject === 'neutral-user', run: async ({ context }) => context.database(ledger).select().from(Holding) }).public();
  application.gateway('public', { visibility: 'public', queries: [Catalog, Mine], commands: [Holding.create],
    authorizeCommand: ({ principal }) => principal.identity?.subject === 'neutral-user' });
  return { application, native, Catalog, Mine };
}

function graphOf(application: ReturnType<typeof neutralApplication>['application']): ApplicationGraph {
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected an application graph.');
  return graph;
}

const production: ApplicationLayout = {
  workers: [
    { name: 'pipeline', members: ['intake', 'enrich'] },
    { name: 'publishing', members: ['publish', 'retention'], reason: 'cadence', note: 'publishing runs on its own schedule' },
  ],
  commands: [{ name: 'ledger-processor', members: [{ database: 'ledger' }] }, { name: 'archive-processor', members: [{ database: 'archive' }] }],
  streams: [{ name: 'ledger-reactions', members: [{ database: 'ledger' }] }, { name: 'archive-reactions', members: [{ database: 'archive' }] }],
  http: [{ name: 'public-reads', reason: 'authority', note: 'anonymous reads hold only their read grants',
    members: [{ gateway: 'public', queries: ['neutral.layout.catalog.v1'] }] }],
};

const nodesOf = <TKind extends ApplicationGraph['nodes'][number]['kind']>(graph: ApplicationGraph, kind: TKind) =>
  graph.nodes.filter((node): node is Extract<ApplicationGraph['nodes'][number], { kind: TKind }> => node.kind === kind);

describe('profile-selected layouts', () => {
  test('merge four worker groups into two, one command processor and one stream group per database, and split anonymous reads off the gateway', () => {
    const graph = graphOf(neutralApplication().application);
    expect(nodesOf(graph, 'workflowWorker').map(node => node.name).sort()).toEqual(['enrich', 'intake', 'publish', 'retention']);
    expect(nodesOf(graph, 'processor').map(node => node.name).sort()).toEqual(['archive-commands', 'holding-commands', 'ledger-commands']);
    const projected = applicationGraphWithLayout(graph, production);

    const workers = nodesOf(projected, 'workflowWorker');
    expect(workers.map(node => node.name).sort()).toEqual(['pipeline', 'publishing']);
    const pipeline = workers.find(node => node.name === 'pipeline');
    // The members' handlers move to the group; slots are the largest member's.
    expect(pipeline?.handlers.map(handler => handler.nodeId)).toEqual(expect.arrayContaining(['workflow-handler.neutral.layout.intake.v1', 'workflow-handler.neutral.layout.enrich.v1']));
    expect(pipeline?.deployment.taskSlots).toBe(8);
    expect(projected.providerRequirements.filter(requirement => requirement.interface === 'WorkflowEngine').map(requirement => requirement.consumer.nodeId).sort())
      .toEqual(['workflow-worker.pipeline', 'workflow-worker.publishing']);
    expect(projected.providerBindings.map(binding => binding.requirement)).toContain('requirement.workflow-worker.pipeline.workflow-engine');
    expect([...JSON.stringify(projected).matchAll(/.{80}workflow-worker\.(?:intake|enrich|publish|retention)\b.{40}/gu)].map(match => match[0])).toEqual([]);

    const processors = nodesOf(projected, 'processor');
    expect(processors.map(node => node.name).sort()).toEqual(['archive-processor', 'ledger-processor']);
    expect(processors.find(node => node.name === 'ledger-processor')?.handlers).toHaveLength(6);
    expect(processors.find(node => node.name === 'ledger-processor')?.generatedResources?.find(resource => resource.role === 'workload')?.resource?.name).toBe('ledger-processor');
    expect(projected.edges.some(edge => edge.from.nodeId === 'processor.holding-commands')).toBe(false);

    const streams = nodesOf(projected, 'streamProcessor');
    expect(Object.fromEntries(streams.map(node => [node.name, node.processorGroup]))).toEqual({
      'audit-item-create': 'ledger-reactions', 'touch-item-update': 'ledger-reactions', 'hold-audit-create': 'archive-reactions',
    });

    const gateways = nodesOf(projected, 'gateway');
    const reads = gateways.find(node => node.name === 'public-reads');
    const original = gateways.find(node => node.name === 'public');
    expect(reads?.queries).toEqual([{ nodeId: 'query.neutral.layout.catalog.v1' }]);
    expect(reads?.commands).toEqual([]);
    expect(reads?.commandAuthorizationSource).toBeUndefined();
    expect(original?.queries).toEqual([{ nodeId: 'query.neutral.layout.holdings.v1' }]);
    expect(original?.commands).toHaveLength(1);
    expect(projected.edges).toContainEqual({ from: { nodeId: 'gateway.public-reads' }, to: { nodeId: 'query.neutral.layout.catalog.v1' }, relationship: 'exposes' });
    expect(projected.edges).not.toContainEqual({ from: { nodeId: 'gateway.public' }, to: { nodeId: 'query.neutral.layout.catalog.v1' }, relationship: 'exposes' });

    // Reasons travel with the placed nodes, into explain.
    expect(applicationLayoutGroups(projected).map(group => `${group.kind}/${group.group}:${group.reason ?? 'base'}`)).toEqual([
      'workers/pipeline:base', 'workers/publishing:cadence', 'commands/archive-processor:base', 'commands/ledger-processor:base',
      'streams/archive-reactions:base', 'streams/ledger-reactions:base', 'http/public-reads:authority',
    ]);
    expect(explainApplicationGraph(projected).nodes.find(node => node.id === 'gateway.public-reads')?.layout)
      .toEqual({ kind: 'http', group: 'public-reads', members: ['public'], reason: 'authority', note: 'anonymous reads hold only their read grants' });
  });

  test('selects only the gateway queries declared to admit anonymous access', () => {
    const graph = graphOf(neutralApplication().application);
    const projected = applicationGraphWithLayout(graph, { http: [{ name: 'public-reads', reason: 'authority',
      note: 'Separate anonymous query grants.', members: [{ gateway: 'public', queries: 'anonymous' }] }] });
    const gateways = nodesOf(projected, 'gateway');
    expect(gateways.find(node => node.name === 'public-reads')).toMatchObject({
      queries: [{ nodeId: 'query.neutral.layout.catalog.v1' }], commands: [],
    });
    expect(gateways.find(node => node.name === 'public')?.queries).toEqual([{ nodeId: 'query.neutral.layout.holdings.v1' }]);
  });

  test('carries databaseEndpoint on http layout partitions and refuses invalid values or non-http kinds', () => {
    const graph = graphOf(neutralApplication().application);
    const projected = applicationGraphWithLayout(graph, {
      http: [{
        name: 'public-reads',
        reason: 'authority',
        note: 'Route read-only catalog queries through read-service.',
        databaseEndpoint: 'read-service',
        members: [{ gateway: 'public', queries: 'anonymous' }],
      }],
    });
    expect(nodesOf(projected, 'gateway').find(node => node.name === 'public-reads')?.layout?.databaseEndpoint).toBe('read-service');
    expect(snapshotApplicationLayout({
      http: [{
        name: 'public-reads',
        reason: 'authority',
        note: 'Route read-only catalog queries through read-pooler.',
        databaseEndpoint: 'read-pooler',
        members: [{ gateway: 'public', queries: 'anonymous' }],
      }],
    }).http?.[0]?.databaseEndpoint).toBe('read-pooler');
    expect(() => snapshotApplicationLayout({
      workers: [{ name: 'pipeline', members: ['intake'], databaseEndpoint: 'read-service' }],
    })).toThrow(/unknown field\(s\) databaseEndpoint/u);
    expect(() => snapshotApplicationLayout({
      http: [{
        name: 'public-reads',
        reason: 'authority',
        note: 'Invalid endpoint.',
        databaseEndpoint: 'primary-invalid',
        members: [{ gateway: 'public', queries: 'anonymous' }],
      }],
    })).toThrow(/databaseEndpoint must be one of read-service, read-pooler/u);
  });

  test('without a layout the graph is returned unchanged', () => {
    const graph = graphOf(neutralApplication().application);
    expect(applicationGraphWithLayout(graph, undefined)).toBe(graph);
  });

  test('a later group without a reason is refused; per database for commands and streams', () => {
    const graph = graphOf(neutralApplication().application);
    expect(() => applicationGraphWithLayout(graph, { workers: [{ name: 'a', members: ['intake', 'enrich'] }, { name: 'b', members: ['publish', 'retention'] }] }))
      .toThrow(/^LAYOUT_SPLIT_REASON_REQUIRED: workers group b/u);
    expect(() => applicationGraphWithLayout(graph, { commands: [{ name: 'ledger-a', members: ['ledger-commands'] },
      { name: 'ledger-b', members: ['holding-commands'] }, { name: 'archive-a', members: [{ database: 'archive' }] }] }))
      .toThrow(/^LAYOUT_SPLIT_REASON_REQUIRED: commands group ledger-b/u);
    expect(() => applicationGraphWithLayout(graph, { http: [{ name: 'reads', members: [{ gateway: 'public', queries: ['neutral.layout.catalog.v1'] }] }] }))
      .toThrow(/^LAYOUT_SPLIT_REASON_REQUIRED: http group reads/u);
    // With a reason, the same split compiles.
    expect(nodesOf(applicationGraphWithLayout(graph, { commands: [{ name: 'ledger-a', members: ['ledger-commands'] },
      { name: 'ledger-b', members: ['holding-commands'], reason: 'load', note: 'holdings writes burst' }, { name: 'archive-a', members: [{ database: 'archive' }] }] }), 'processor')
      .map(node => node.name).sort()).toEqual(['archive-a', 'ledger-a', 'ledger-b']);
  });

  test('refuses unplaced, double-placed and unknown units', () => {
    const graph = graphOf(neutralApplication().application);
    expect(() => applicationGraphWithLayout(graph, { workers: [{ name: 'a', members: ['intake', 'enrich', 'publish'] }] }))
      .toThrow(/^LAYOUT_UNIT_UNPLACED: the layout places workers but not retention\./u);
    expect(() => applicationGraphWithLayout(graph, { workers: [{ name: 'a', members: ['intake', 'enrich', 'publish', 'retention'] },
      { name: 'b', members: ['retention'], reason: 'authority', note: 'own credential' }] }))
      .toThrow(/^LAYOUT_UNIT_DOUBLE_PLACED: workers unit retention is placed in a and b\./u);
    expect(() => applicationGraphWithLayout(graph, { streams: [{ name: 'all', members: [{ database: 'ledger' }] },
      { name: 'again', members: [{ database: 'ledger' }, { database: 'archive' }] }] })).toThrow(/^LAYOUT_UNIT_DOUBLE_PLACED/u);
    expect(() => applicationGraphWithLayout(graph, { workers: [{ name: 'a', members: ['intake', 'enrich', 'publish', 'retention', 'billing'] }] }))
      .toThrow(/^LAYOUT_UNKNOWN_NAME: workers group a names billing/u);
    expect(() => applicationGraphWithLayout(graph, { streams: [{ name: 'all', members: [{ database: 'ledger' }, { database: 'missing' }] }] }))
      .toThrow(/^LAYOUT_UNKNOWN_NAME: streams group all selects database missing/u);
    expect(() => applicationGraphWithLayout(graph, { http: [{ name: 'reads', reason: 'authority', note: 'anonymous reads',
      members: [{ gateway: 'public', queries: ['neutral.layout.unknown.v1'] }] }] })).toThrow(/^LAYOUT_UNKNOWN_NAME: http group reads moves query/u);
    // A named member wins over a database selector in another group.
    expect(nodesOf(applicationGraphWithLayout(graph, { streams: [{ name: 'ledger-reactions', members: [{ database: 'ledger' }] },
      { name: 'touch', members: ['touch-item-update'], reason: 'failureDomain', note: 'touch retries must not stall audits' },
      { name: 'archive-reactions', members: [{ database: 'archive' }] }] }), 'streamProcessor').find(node => node.name === 'touch-item-update')?.processorGroup).toBe('touch');
  });

  test('refuses mixed egress in a worker group and groups that span databases', () => {
    const graph = graphOf(neutralApplication({ restrictedEgress: true }).application);
    expect(() => applicationGraphWithLayout(graph, production)).toThrow(/^LAYOUT_WORKER_GROUP_EGRESS_MIXED: worker group publishing mixes egress allowAll and sameNamespace/u);
    expect(() => applicationGraphWithLayout(graph, { streams: [{ name: 'reactions', members: [{ database: 'ledger' }, { database: 'archive' }] }] }))
      .toThrow(/^LAYOUT_GROUP_SPANS_DATABASES: streams group reactions spans databases archive, ledger/u);
    expect(() => applicationGraphWithLayout(graph, { commands: [{ name: 'commands', members: ['ledger-commands', 'holding-commands', 'archive-commands'] }] }))
      .toThrow(/^LAYOUT_GROUP_SPANS_DATABASES: commands group commands/u);
  });

  test('refuses a partition that empties its gateway, and a group that takes another unit\'s name', () => {
    const graph = graphOf(neutralApplication().application);
    const all = { name: 'reads', reason: 'authority' as const, note: 'anonymous reads',
      members: [{ gateway: 'public', queries: ['neutral.layout.catalog.v1', 'neutral.layout.holdings.v1'] }] };
    // The holdings command keeps the gateway alive, so moving both queries is allowed; with no command left it is refused.
    expect(nodesOf(applicationGraphWithLayout(graph, { http: [all] }), 'gateway').map(node => node.name).sort()).toEqual(['public', 'reads']);
    const readsOnly = app('neutral-layout-reads', { namespace: 'neutral-layout-reads' });
    const rows = pgTable('layout_rows', { id: text('id').primaryKey() });
    const database = readsOnly.database.postgres('rows', { schema: { rows } });
    const Row = readsOnly.model(rows, { name: 'LayoutRow', database });
    const Rows = readsOnly.query('neutral.layout.rows.v1', { input: type({}), output: Row.schema.select.array(), database, reads: [Row],
      authorize: () => true, run: async ({ context }) => context.database(database).select().from(Row) }).public();
    readsOnly.gateway('public', { visibility: 'public', queries: [Rows] });
    const readsGraph = applicationGraphFor(readsOnly.composition);
    if (!readsGraph) throw new Error('Expected an application graph.');
    expect(() => applicationGraphWithLayout(readsGraph, { http: [{ name: 'reads', reason: 'authority', note: 'anonymous reads',
      members: [{ gateway: 'public', queries: ['neutral.layout.rows.v1'] }] }] })).toThrow(/^LAYOUT_GATEWAY_PARTITION_EMPTY/u);
    expect(() => applicationGraphWithLayout(graph, { workers: [{ name: 'intake', members: ['enrich'] },
      { name: 'rest', members: ['intake', 'publish', 'retention'], reason: 'load', note: 'heavy' }] })).toThrow(/^LAYOUT_GROUP_NAME_COLLISION/u);
  });

  test('a profile stores its layout as data: query handles become ids, shape errors are refused, and no layout adds nothing', () => {
    const { application, native, Catalog } = neutralApplication();
    const plain = application.profile('plain', profile => { profile.provide(TransactionalDatabase, native); }).plan();
    const layered = application.profile('production', profile => {
      profile.provide(TransactionalDatabase, native);
      profile.defaults({ layout: { ...production, http: [{ name: 'public-reads', reason: 'authority', note: 'anonymous reads hold only their read grants',
        members: [{ gateway: 'public', queries: [Catalog] }] }] } });
    }).plan();
    expect('layout' in plain.profile).toBe(false);
    expect(layered.profile.layout?.http?.[0]?.members[0]?.queries).toEqual(['neutral.layout.catalog.v1']);
    expect(layered.profile.layout?.workers).toEqual(production.workers);

    expect(() => application.profile('bad-reason', profile => {
      profile.provide(TransactionalDatabase, native);
      // @ts-expect-error: the split reasons are a closed set.
      profile.defaults({ layout: { workers: [{ name: 'a', members: ['intake'], reason: 'taste', note: 'x' }] } });
    })).toThrow(/^LAYOUT_INVALID: layout\.workers\[0\]\.reason must be one of authority, load, failureDomain, cadence, runtime/u);
    expect(() => application.profile('no-note', profile => {
      profile.provide(TransactionalDatabase, native);
      profile.defaults({ layout: { workers: [{ name: 'a', members: ['intake'] }, { name: 'b', members: ['enrich'], reason: 'load' }] } });
    })).toThrow(/^LAYOUT_INVALID: layout\.workers\[1\] gives reason load without a one-line note/u);
    expect(() => application.profile('two-partitions', profile => {
      profile.provide(TransactionalDatabase, native);
      profile.defaults({ layout: { http: [{ name: 'reads', reason: 'authority', note: 'x', members: [
        { gateway: 'public', queries: ['a'] }, { gateway: 'public', queries: ['b'] }] }] } });
    })).toThrow(/^LAYOUT_INVALID: layout\.http\[0\] must hold exactly one gateway partition/u);
  });

  test('a stored profile layout is typed as the data layout that applicationGraphWithLayout accepts', () => {
    const { application, native, Catalog } = neutralApplication();
    const definition = application.profile('production', profile => {
      profile.provide(TransactionalDatabase, native);
      profile.defaults({ layout: { http: [{ name: 'public-reads', reason: 'authority', note: 'anonymous reads hold only their read grants',
        members: [{ gateway: 'public', queries: [Catalog] }] }] } });
    });
    expectTypeOf(definition.defaults.layout).toEqualTypeOf<ApplicationLayout | undefined>();
    const projected = applicationGraphWithLayout(graphOf(application), definition.defaults.layout);
    expect(applicationLayoutGroups(projected).filter(group => group.kind === 'http').map(group => group.group)).toContain('public-reads');
  });

  test('supports { remaining: true } fallback selector in layout.workers and rejects duplicate or invalid remaining selectors', () => {
    const { application, native } = neutralApplication();
    const graph = graphOf(application);

    // Captures every authored worker group not explicitly placed elsewhere, in deterministic sorted order.
    const projected = applicationGraphWithLayout(graph, {
      workers: [
        { name: 'pipeline', members: ['intake', 'enrich'] },
        { name: 'rest', members: [{ remaining: true }], reason: 'cadence', note: 'all remaining worker groups share one pool' },
      ],
    });
    const workers = nodesOf(projected, 'workflowWorker');
    expect(workers.map(node => node.name).sort()).toEqual(['pipeline', 'rest']);
    expect(workers.find(node => node.name === 'rest')?.layout).toEqual({
      kind: 'workers',
      group: 'rest',
      members: ['publish', 'retention'],
      reason: 'cadence',
      note: 'all remaining worker groups share one pool',
    });
    expect(workers.find(node => node.name === 'rest')?.handlers.map(handler => handler.nodeId).sort()).toEqual([
      'workflow-handler.neutral.layout.publish.v1',
      'workflow-handler.neutral.layout.retention.v1',
    ]);

    // Also works when { remaining: true } is in the first group and another group names explicit members
    // (explicitly listing bounded-slot workers whose taskSlots cap is widened, or matching their cap).
    const reversed = applicationGraphWithLayout(graph, {
      workers: [
        { name: 'default-pool', members: ['intake', 'enrich', { remaining: true }] },
        { name: 'isolated', members: ['retention'], reason: 'authority', note: 'isolated credentials' },
      ],
    });
    expect(nodesOf(reversed, 'workflowWorker').find(node => node.name === 'default-pool')?.layout?.members)
      .toEqual(['intake', 'enrich', 'publish']);

    // Refuses { remaining: true } silently widening an authored narrower taskSlots cap into a higher-slot group.
    expect(() => applicationGraphWithLayout(graph, {
      workers: [
        { name: 'default-pool', members: [{ remaining: true }], deployment: { taskSlots: 16 } },
        { name: 'isolated', members: ['retention'], reason: 'authority', note: 'isolated credentials' },
      ],
    })).toThrow(/^LAYOUT_WORKER_SLOT_CAP_WIDENED: layout\.workers group default-pool uses \{ remaining: true \} and would silently widen authored concurrency caps for enrich \(taskSlots=8\), intake \(taskSlots=2\) to taskSlots=16/u);

    // Stored faithfully as profile data.
    const stored = application.profile('production-remaining', profile => {
      profile.provide(TransactionalDatabase, native);
      profile.defaults({
        layout: {
          workers: [
            { name: 'pipeline', members: ['intake'] },
            { name: 'rest', members: [{ remaining: true }], reason: 'load', note: 'catch-all worker pool' },
          ],
        },
      });
    }).plan();
    expect(stored.profile.layout?.workers?.[1]?.members).toEqual([{ remaining: true }]);

    // Refuses multiple { remaining: true } selectors across groups or within one group.
    expect(() => applicationGraphWithLayout(graph, {
      workers: [
        { name: 'a', members: [{ remaining: true }] },
        { name: 'b', members: [{ remaining: true }], reason: 'load', note: 'second catch-all' },
      ],
    })).toThrow(/^LAYOUT_INVALID: layout\.workers may use \{ remaining: true \} at most once/u);

    expect(() => applicationGraphWithLayout(graph, {
      workers: [
        { name: 'a', members: [{ remaining: true }, { remaining: true }] },
      ],
    })).toThrow(/^LAYOUT_INVALID: layout\.workers may use \{ remaining: true \} at most once/u);

    // Refuses { remaining: false } and unknown selector fields.
    expect(() => applicationGraphWithLayout(graph, {
      workers: [
        // @ts-expect-error: remaining must be literally true.
        { name: 'a', members: [{ remaining: false }] },
      ],
    })).toThrow(/^LAYOUT_INVALID: layout\.workers\[0\]\.members\[0\]\.remaining must be true/u);

    // Refuses a { remaining: true }-only group when every worker was explicitly named elsewhere.
    expect(() => applicationGraphWithLayout(graph, {
      workers: [
        { name: 'all', members: ['intake', 'enrich', 'publish', 'retention'] },
        { name: 'empty', members: [{ remaining: true }], reason: 'load', note: 'nothing left' },
      ],
    })).toThrow(/^LAYOUT_UNKNOWN_NAME: workers group empty holds no unit/u);
  });

  test('forwards request-only resources and memoryRequestMiB across layout.workers', () => {
    const { application } = neutralApplication();
    const graph = graphOf(application);
    const projected = applicationGraphWithLayout(graph, {
      workers: [
        {
          name: 'pipeline',
          members: ['intake', 'enrich', 'publish', 'retention'],
          deployment: {
            memoryRequestMiB: 192,
            resources: { requests: { cpu: '25m', memory: '160Mi' } },
          },
        },
      ],
    });
    const [worker] = nodesOf(projected, 'workflowWorker');
    expect(worker?.deployment.memoryRequestMiB).toBe(192);
    expect(worker?.deployment.resources).toEqual({
      requests: { cpu: '25m', memory: '160Mi' },
    });
  });

  test('snapshotApplicationLayout accepts deployment sizing on streams and http groups', () => {
    const snapped = snapshotApplicationLayout({
      streams: [
        {
          name: 'events',
          members: [{ database: 'primary' }],
          deployment: {
            memoryRequestMiB: 160,
            resources: { requests: { cpu: '15m', memory: '128Mi' } },
          },
        },
      ],
      http: [
        {
          name: 'public-reads',
          reason: 'authority',
          note: 'isolate anonymous reads',
          members: [{ gateway: 'public', queries: ['Catalog'] }],
          deployment: {
            memoryRequestMiB: 128,
            resources: { requests: { cpu: '25m', memory: '96Mi' } },
          },
        },
      ],
    });
    expect(snapped.streams?.[0]?.deployment).toEqual({
      memoryRequestMiB: 160,
      resources: { requests: { cpu: '15m', memory: '128Mi' } },
    });
    expect(snapped.http?.[0]?.deployment).toEqual({
      memoryRequestMiB: 128,
      resources: { requests: { cpu: '25m', memory: '96Mi' } },
    });
  });
});
