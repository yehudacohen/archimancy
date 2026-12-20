import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ApplicationGraph } from '@archimancy/core';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { emitGeneratedApplicationReactive, generatedGatewaySource } from '../src/application-reactive/index.js';
import { createApplicationRequiredNativeEnvironment } from '../src/application-required-native-environment.js';
import { localRuntimeModuleLocationRefusal, observeLocalRuntimeModuleLocation } from '../src/local-runtime-module-location.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

// A generated gateway imports a capability runtime only when one of its own
// members binds that capability. Declaring the capability elsewhere in the
// application must not pull its runtime (and that runtime's dependency
// closure) into an unrelated gateway bundle.
const applicationSource = `
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { app, EventLog, IdentityProvider, Lakehouse, LakehouseDataset, LakehouseQuery, ObjectStorage } from '@archimancy/archimancy';

const application = app('neutral-capability-imports', { namespace: 'neutral-capability-imports' });
const RecordTable = pgTable('neutral_records', { id: text('id').primaryKey(), value: text('value').notNull() });
const db = application.database.postgres('primary', { schema: { RecordTable } });
application.provide(EventLog, EventLog.jetStream());
application.provide(IdentityProvider, IdentityProvider.from(async () => undefined, {
  handle: async () => new Response('Not Found', { status: 404 }),
  ready: async () => undefined,
}));
const storage = ObjectStorage.s3({ name: 'objects', bucket: 'neutral-history', region: 'us-east-1', endpoint: 'http://objects.example.test', forcePathStyle: true, ownership: 'external' });
application.provide(ObjectStorage, storage);
const History = LakehouseDataset.named('neutral-history');
const HistoryQueries = LakehouseQuery.named('neutral-history');
application.provide(History).local(() => Lakehouse.objectStorageDataset({ storage, prefix: 'lakehouse/neutral-history' }));
application.provide(HistoryQueries).local(() => Lakehouse.objectStorageQueries({ maximumRows: 100 }));

const Record = application.model(RecordTable, { name: 'Record', database: db });

const RecordRead = Record.view(
  { database: db, input: type({ id: 'string' }), output: type({ id: 'string' }), authorize: () => true },
  async function recordRead(input) { return { id: input.id }; },
);
const HistoryRead = Record.view(
  { database: db, input: type({ id: 'string' }), output: type({ rows: 'number' }), authorize: () => true },
  async function historyRead(input) {
    const result = await HistoryQueries.query({ dataset: History, where: (row) => row.id.eq(input.id), page: { size: 10 } });
    return { rows: result.rows.length };
  },
);

application.role('neutral-writer').can(Record.create);
application.gateway('PlainGateway', {
  queries: [RecordRead],
  commands: [Record.create],
  authorizeCommand: ({ principal }) => principal.id === 'neutral-writer',
  deployment: { namespace: 'neutral-capability-imports', cursorSecret: { name: 'neutral-plain-cursor', key: 'secret' } },
});
application.gateway('HistoryGateway', {
  queries: [HistoryRead],
  deployment: { namespace: 'neutral-capability-imports', cursorSecret: { name: 'neutral-history-cursor', key: 'secret' } },
});

export const neutralApp = application;
`;

const lakehouseRuntimeImport = "from '@archimancy/archimancy/lakehouse-runtime'";
const objectStorageRuntimeImport = "from '@archimancy/runtime-s3'";

describe('generated gateway capability runtime imports', () => {
  let root: string;
  let entrypoint: string;
  let graph: ApplicationGraph;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'neutral-capability-imports-'));
    entrypoint = join(root, 'app.ts');
    await writeFile(entrypoint, applicationSource, 'utf8');
    const discovered = await discoverApplicationGraphWithExports(entrypoint, 'neutralApp');
    if (!discovered.ok) throw new Error(discovered.error.message);
    graph = discovered.value.graph;
  }, 60_000);
  afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }); });

  function gatewaySource(name: string): string {
    const gateway = graph.nodes.find((node) => node.kind === 'gateway' && node.name === name);
    if (gateway?.kind !== 'gateway') throw new Error(`Missing neutral gateway ${name}.`);
    const queryIds = new Set(gateway.queries.map((query) => query.nodeId));
    const queries = graph.nodes.flatMap((node) => node.kind === 'query' && queryIds.has(node.id) ? [node] : []);
    return generatedGatewaySource(
      graph, gateway, queries, [], [], compileApplicationOperationCatalog(graph), undefined, [], 'local',
      createApplicationRequiredNativeEnvironment(),
    );
  }

  it('keeps the lakehouse and object storage runtimes out of a gateway whose members do not bind them', () => {
    const source = gatewaySource('PlainGateway');
    expect(source).not.toContain(lakehouseRuntimeImport);
    expect(source).not.toContain(objectStorageRuntimeImport);
    expect(source).not.toContain('closeApplicationLakehouseRuntimes');
  });

  it('wires the lakehouse and object storage runtimes into a gateway whose query binds the dataset', () => {
    const source = gatewaySource('HistoryGateway');
    expect(source).toContain(lakehouseRuntimeImport);
    expect(source).toContain(objectStorageRuntimeImport);
    expect(source).toContain('installApplicationLakehouseQueryRuntimeResolver');
    expect(source).toContain('neutral-history');
    expect(source).toContain('closeApplicationLakehouseRuntimes()');
  });

  it('bundles only the runtime closure each gateway binds', async () => {
    const artifacts = await emitGeneratedApplicationReactive({ graph, entrypoint, outDir: join(root, 'emitted'), executionTarget: 'local' });
    const gateways = artifacts.filter((artifact) => artifact.kind === 'queryGateway');
    const bundled = (name: string) => {
      const gateway = gateways.find((artifact) => artifact.sourcePath.includes(name));
      if (!gateway) throw new Error(`Missing bundled neutral ${name} gateway among ${gateways.map((artifact) => artifact.sourcePath).join(', ')}.`);
      return gateway;
    };
    const bundledInputs = async (name: string) =>
      Object.keys(JSON.parse(await readFile(bundled(name).metafilePath, 'utf8')).inputs);
    const authoring = (input: string) => /application-(?:route-source|callback)\.[jt]s$/u.test(input);
    const plain = await bundledInputs('plain');
    expect(plain.filter((input) => input.includes('@aws-sdk/'))).toEqual([]);
    expect(plain.filter((input) => /application-lakehouse\.[jt]s$/u.test(input))).toEqual([]);
    expect(plain.filter(authoring)).toEqual([]);
    // The command-publishing gateway reads its readiness policy from the
    // process environment, so its bundle stays relocatable.
    const plainLocation = observeLocalRuntimeModuleLocation(await readFile(bundled('plain').sourcePath, 'utf8'));
    expect(localRuntimeModuleLocationRefusal(plainLocation)).toBeUndefined();
    expect(plainLocation).toEqual({ independent: true });
    const history = await bundledInputs('history');
    expect(history.some((input) => /application-lakehouse\.[jt]s$/u.test(input))).toBe(true);
    expect(history.some((input) => input.includes('@aws-sdk/'))).toBe(true);
    // The Lakehouse runtime entry carries no authoring-time callback serialization.
    expect(history.filter(authoring)).toEqual([]);
  }, 60_000);
});
