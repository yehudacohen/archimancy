import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { generatedApplicationFetchGatewayModules } from '../src/application-fetch-gateway/index.js';
import { generatedApplicationLakehouseRuntimeSource } from '../src/application-lakehouse-runtime-source.js';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { emitGeneratedApplicationProcessors } from '../src/application-processors/index.js';
import { generatedGatewaySource } from '../src/application-reactive/index.js';
import { createApplicationRequiredNativeEnvironment } from '../src/application-required-native-environment.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const cleanups: Array<() => Promise<void>> = [];

afterEach(async () => {
  while (cleanups.length > 0) {
    await cleanups.pop()?.();
  }
});

async function writeNeutralLakehouseApp(withLakehouse: boolean): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), 'archimancy-l7-lakehouse-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const entrypoint = join(dir, 'app.ts');

  await writeFile(
    entrypoint,
    `
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import {
  app,
  EventLog,
  IdentityProvider,
  Lakehouse,
  LakehouseDataset,
  LakehouseQuery,
} from '@archimancy/archimancy';

const application = app('neutral-l7-lakehouse-app', { namespace: 'neutral-l7' });
const MetricTable = pgTable('metric_records', {
  id: text('id').primaryKey(),
  revision: text('revision').notNull(),
  value: text('value').notNull(),
});
const db = application.database.postgres('primary', { schema: { MetricTable } });
application.provide(EventLog, EventLog.jetStream());
application.provide(
  IdentityProvider,
  IdentityProvider.from(async () => undefined, {
    handle: async () => new Response('Not Found', { status: 404 }),
    ready: async () => undefined,
  }),
);

${
  withLakehouse
    ? `
const ArchiveDataset = LakehouseDataset.named('metrics-archive');
const ArchiveQueries = LakehouseQuery.named('metrics-archive');

application
  .provide(ArchiveDataset)
  .local(() =>
    Lakehouse.icebergDataset({
      catalog: { kind: 'local-directory', root: '.archimancy/iceberg', namespace: 'analytics' },
      engine: { kind: 'duckdb' },
      schemaRevision: 'v1',
    }),
  )
  .kubernetes(() =>
    Lakehouse.datasetProviderRequired({
      reason: 'Cluster table bucket required for kubernetes target.',
    }),
  );

application
  .provide(ArchiveQueries)
  .local(() =>
    Lakehouse.icebergQueries({
      engine: { kind: 'duckdb' },
      maximumRows: 500,
    }),
  )
  .kubernetes(() =>
    Lakehouse.queryProviderRequired({
      reason: 'Cluster table bucket required for kubernetes target.',
    }),
  );
`
    : ''
}

const Metric = application.model(MetricTable, { name: 'Metric', database: db });
Metric.create.beforeCommit({ history: true }, async function beforeCommit() {});

const MetricRead = Metric.view(
  {
    database: db,
    input: type({ id: 'string' }),
    output: type({ id: 'string' }),
    authorize: () => true,
  },
  async function metricRead(input) {${withLakehouse ? `
    // The gateway wires the Lakehouse runtime because this member binds it.
    await ArchiveQueries.query({ dataset: ArchiveDataset, page: { size: 1 } });` : ''}
    return { id: input.id };
  },
);

application.gateway('PublicGateway', {
  queries: [MetricRead],
  deployment: {
    namespace: 'neutral-l7',
    cursorSecret: { name: 'neutral-l7-cursor', key: 'secret' },
  },
});

export const neutralApp = application;
`,
    'utf8',
  );
  return entrypoint;
}

describe('L7 Lakehouse runtime resolver wiring in reactive query gateways, command processors, and fetch gateway', () => {
  it('wires Iceberg publication and query runtime resolvers into reactive query gateways, command processors, and fetch gateways for standalone datasets without event.publish', async () => {
    const entrypoint = await writeNeutralLakehouseApp(true);
    const discovered = await discoverApplicationGraphWithExports(entrypoint, 'neutralApp');
    expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
    if (!discovered.ok) return;

    const graph = discovered.value.graph;
    // Verify there is intentionally no event.publish lakehousePublication node.
    expect(graph.nodes.some((node) => node.kind === 'lakehousePublication')).toBe(false);

    // 1. Target filtering: local gets Iceberg resolvers, kubernetes gets none (datasetProviderRequired).
    const localRuntime = generatedApplicationLakehouseRuntimeSource({
      graph,
      executionTarget: 'local',
    });
    expect(localRuntime.hasLakehouse).toBe(true);
    expect(localRuntime.datasets).toHaveLength(1);
    expect(localRuntime.datasets[0]?.qualification).toBe('metrics-archive');
    expect(localRuntime.datasets[0]?.kind).toBe('iceberg-dataset');
    expect(localRuntime.source).toContain('installApplicationLakehousePublicationRuntimeResolver');
    expect(localRuntime.source).toContain('installApplicationLakehouseQueryRuntimeResolver');
    expect(localRuntime.source).toContain('createIcebergApplicationLakehouseRuntime');
    expect(localRuntime.source).toContain('archimancyCreateLazyLakehouseRuntime');
    expect(localRuntime.source).not.toContain('new Map(await Promise.all(');

    const k8sRuntime = generatedApplicationLakehouseRuntimeSource({
      graph,
      executionTarget: 'kubernetes',
    });
    expect(k8sRuntime.hasLakehouse).toBe(false);
    expect(k8sRuntime.imports).toEqual([]);
    expect(k8sRuntime.source).toBe('');

    // 2. Reactive query gateway (application-reactive)
    const gateway = graph.nodes.find((node) => node.kind === 'gateway');
    const query = graph.nodes.find((node) => node.kind === 'query');
    if (gateway?.kind !== 'gateway' || query?.kind !== 'query') {
      throw new Error('Expected gateway and query nodes in neutral app.');
    }
    const catalog = compileApplicationOperationCatalog(graph);
    const nativeEnv = createApplicationRequiredNativeEnvironment();
    const gatewaySource = generatedGatewaySource(
      graph,
      gateway,
      [query],
      [],
      [],
      catalog,
      undefined,
      [],
      'local',
      nativeEnv,
    );
    expect(gatewaySource).toContain('installApplicationLakehousePublicationRuntimeResolver');
    expect(gatewaySource).toContain('installApplicationLakehouseQueryRuntimeResolver');
    expect(gatewaySource).toContain('createIcebergApplicationLakehouseRuntime');
    expect(gatewaySource).toContain('closeApplicationLakehouseRuntimes()');
    expect(gatewaySource).toContain('metrics-archive');

    // 3. Command processor (application-processors)
    const processorOutDir = await mkdtemp(join(tmpdir(), 'archimancy-l7-proc-'));
    cleanups.push(() => rm(processorOutDir, { recursive: true, force: true }));
    const processors = await emitGeneratedApplicationProcessors({
      graph,
      outDir: processorOutDir,
      entrypoint,
      executionTarget: 'local',
    });
    expect(processors.length).toBeGreaterThan(0);
    const firstProcessor = processors[0];
    if (!firstProcessor) throw new Error('Expected emitted command processor.');
    const processorSource = await readFile(
      join(dirname(firstProcessor.sourcePath), 'processor.generated.ts'),
      'utf8',
    );
    expect(processorSource).toContain('installApplicationLakehousePublicationRuntimeResolver');
    expect(processorSource).toContain('installApplicationLakehouseQueryRuntimeResolver');
    expect(processorSource).toContain('createIcebergApplicationLakehouseRuntime');
    expect(processorSource).toContain('closeApplicationLakehouseRuntimes()');
    expect(processorSource).toContain('metrics-archive');

    // 4. Fetch gateway also discovers standalone LakehouseDataset without lakehousePublication
    const fetchGateway = generatedApplicationFetchGatewayModules(graph);
    const fetchGatewayEntry = fetchGateway ? fetchGateway.files[fetchGateway.entrypoint] : undefined;
    expect(fetchGatewayEntry).toContain('installApplicationLakehousePublicationRuntimeResolver');
    expect(fetchGatewayEntry).toContain('installApplicationLakehouseQueryRuntimeResolver');
    expect(fetchGatewayEntry).toContain('metrics-archive');
  }, 60_000);

  it('emits zero Lakehouse runtime imports or resolvers when no Lakehouse providers are declared', async () => {
    const entrypoint = await writeNeutralLakehouseApp(false);
    const discovered = await discoverApplicationGraphWithExports(entrypoint, 'neutralApp');
    expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
    if (!discovered.ok) return;

    const graph = discovered.value.graph;
    const gateway = graph.nodes.find((node) => node.kind === 'gateway');
    const query = graph.nodes.find((node) => node.kind === 'query');
    if (gateway?.kind !== 'gateway' || query?.kind !== 'query') {
      throw new Error('Expected gateway and query nodes in control app.');
    }
    const catalog = compileApplicationOperationCatalog(graph);
    const nativeEnv = createApplicationRequiredNativeEnvironment();
    const gatewaySource = generatedGatewaySource(
      graph,
      gateway,
      [query],
      [],
      [],
      catalog,
      undefined,
      [],
      'local',
      nativeEnv,
    );
    expect(gatewaySource).not.toContain('installApplicationLakehouse');
    expect(gatewaySource).not.toContain('closeApplicationLakehouseRuntimes');

    const processorOutDir = await mkdtemp(join(tmpdir(), 'archimancy-l7-proc-ctrl-'));
    cleanups.push(() => rm(processorOutDir, { recursive: true, force: true }));
    const processors = await emitGeneratedApplicationProcessors({
      graph,
      outDir: processorOutDir,
      entrypoint,
      executionTarget: 'local',
    });
    const firstProcessor = processors[0];
    if (!firstProcessor) throw new Error('Expected emitted control command processor.');
    const processorSource = await readFile(
      join(dirname(firstProcessor.sourcePath), 'processor.generated.ts'),
      'utf8',
    );
    expect(processorSource).not.toContain('installApplicationLakehouse');
    expect(processorSource).not.toContain('closeApplicationLakehouseRuntimes');
  }, 60_000);
});
