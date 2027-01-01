// typecast-file-boundary: graph fixtures use closed literals and deliberate negative shapes to test compiler lowering.
import { existsSync } from 'node:fs';
import { mkdtemp, readdir, readFile, realpath, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runInNewContext } from 'node:vm';
import { gunzipSync } from 'node:zlib';
import { actor, app, applicationGeneratedModelCommandFor, applicationGraphFor, applicationRequestContextValues, createApplicationQueryGateway, createApplicationQueryGatewayHttpHandler, createApplicationQuerySelection, createApplicationRelationalContext, createApplicationSubscriptionLimiter, Database as DatabaseProvider, EventLog, event, formatApplicationQueryErrorForLog, IdentityProvider, Observability, TransactionalDatabase, withApplicationDatabaseRuntimeResolver, workflow } from '@archimancy/archimancy';
import { bindApplicationCallableDependencies } from '@archimancy/archimancy/provider-extension-runtime';
import { createApplicationTaskQueryRuntime, verifyApplicationTaskQueryAdmission } from '@archimancy/archimancy/task-query-runtime';
import { ApplicationAuthenticationRejectedError, type ApplicationGraph, type ApplicationGraphNode, type JsonObject, serializeApplicationGraph } from '@archimancy/core';
import { applicationDeploymentGraphForImplementationPlan } from '@archimancy/deployment-compiler';
import { ApplicationAuthorityService, InMemoryApplicationAuthorityRepository } from '@archimancy/operations';
import { materializePostgresApplicationQuerySelection } from '@archimancy/runtime-postgres/query-selection';
import { createApplicationRuntimeJsonSchemaValidator } from '@archimancy/archimancy/query-runtime';
import { PGlite } from '@electric-sql/pglite';
import { type } from 'arktype';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { jsonb, pgTable, text } from 'drizzle-orm/pg-core';
import { drizzle } from 'drizzle-orm/pglite';
import { build } from 'esbuild';
import { describe, expect, it, vi } from 'vitest';
import { applicationOperationInputDigest } from '../../archimancy/src/application-operation-runtime.js';
import * as eventLogRuntime from '../../archimancy/src/event-log-runtime.js';
import { applicationAdmittedContextDigest, applicationRelationalChangeScopes } from '../../archimancy/src/relational-runtime.js';
import { generatedNodeRuntimeMainFields } from '../src/node-module-resolution.js';
import { frameworkMigrationSql } from '../src/application-migrations/script.js';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { emitGeneratedApplicationProcessors } from '../src/application-processors/index.js';
import {
  consolidateGeneratedApplicationReactiveResources,
  emitGeneratedApplicationReactive,
  kubernetesContainerName,
} from '../src/application-reactive/index.js';
import {
  compileTypeKroComposition,
  discoverApplicationGraph,
} from '../src/pipeline/index.js';
import { withLocalRuntimeArtifactSelection } from '../src/pipeline/local-runtime-artifact-selection.js';

const database = { name: 'catalog', connectionEnvName: 'ARCHIMANCY_DATABASE_CATALOG_URL', secretName: 'catalog-app', secretKey: 'uri', secretNamespace: 'catalog' } as const;
// Preserving authored callback names and the canonical operation-authority
// boundary are part of the function-native runtime contract. The bounded
// overhead keeps identity inference and revocable authorization correct after
// minification without relaxing the generated-runtime budget materially.
// v0.8 reserves at most 10 KiB over the previous 570 KiB ceiling for the
// canonical signed-envelope reader/writer and bounded legacy decoder. Keep in
// sync with benchmarks/v0.8/budgets.json.
// Runtime Integrity adds one shared dual-reader substrate for the public query,
// command, stream, search, object-intent, and canonical internal-operation
// protocols. benchmarks/v0.8/budgets.json fixes a 580 KB gateway budget plus at
// most 10 KB of Runtime Integrity overhead while Release-A compatibility readers
// remain present. OB-1 reserves a separate 10 KB for capturing the canonical
// telemetry carrier at durable command issuance; later release phases must lower
// these bounded compatibility costs rather than increasing either allowance.
// Includes the v0.8 provider-operation access declaration carried by the
// maintained notifications package. Keep the ceiling narrow enough that a
// dependency-graph regression remains visible.
// Includes the payload-free Runtime Integrity observer used by cursor-owning
// gateways; keep the ceiling tight enough to catch accidental authoring-graph
// or provider-runtime capture.
// Includes bounded query and signal SSE lease/reconnect support. Keep this close
// to the measured release candidate so future runtime growth remains explicit.
// Re-measured November 17 at 719,850 bytes (was 644,062 on October 1). The
// growth is the operation authority runtime (about 126 KB from
// @archimancy/operations: authority, PostgreSQL authority store, public
// invocation policy), plus duplicate-key JSON parsing; marking operations
// side-effect free saves only 35 bytes, so tree-shaking already drops unused
// modules. Reserve less than 3 KiB above the measurement; catalog-only SQL must
// remain opt-in and must not consume this ordinary-gateway ceiling.
// 723,706 bytes after the internal handler gained the signed anonymous
// query hop (MCP anonymous callers); keep under 1 KiB of headroom.
// 724,565 bytes after graph validation compares transaction databases by canonical identity.
// 726,454 bytes after the gateway classifies database refusals and query budget overruns;
// 730,088 after the internal operation handler enforces call approvals (core approval errors and the gate seam).
// 738,112 after the command gateway admits anonymous intake (transport, key and pseudonym rate-limit checks).
// 744,128 once a grouped build counts the workload's whole closure: entry, shared chunks and lazily loaded chunks.
// 844,871 bytes on December 10 (was 744,128). The growth is the operations runtime that every gateway
// carries (about 123 KB across authority, the PostgreSQL authority store and partitioned command
// bookkeeping: day partitions, authority snapshot caching, bounded pruning, guarded steady-state DDL)
// plus the gateway query/command hardening; no single dependency regressed. Keep about 3 KB of headroom.
// 848,567 later on December 10: shared authority and catalog locks for readers with exclusive upgrade for
// writes, the non-waiting authorization register and signal deadlock retry.
// 852,138 later on December 10: every subsystem leases the process's one PostgreSQL pool per database, and a
// Drizzle client is a view of it whose queries carry their own codecs.
// 856,292 on December 11 (+1,361 over 854,931): a permanent event-log refusal settles the command outbox row
// and ends the admission wait with the refusal's code instead of waiting out the result deadline.
// 859,174 on December 11 (+2,882 over 856,292): a workflow step's captured view is a real view handle
// (snapshot, preload, await) built by the shared query operation, and catalog staging checks the deploy intent.
// 863,470 on December 12 (+3,183 over 860,287): authority decisions are scoped to the catalog revision that
// admitted them, with the prior revision's authority read for in-flight executions.
// 866,720 on December 13: hoisted per-context AsyncLocalStorage slots to module-level owner-scoped
// storages across relational-runtime and operations repositories (prevents O(N) async_hooks leaks).
// 870,132 on December 15: query gateway startup readiness gate, Connection: close drain header,
// and closeIdleConnections + bounded forceTimeoutMs graceful SIGTERM shutdown.
// 875,106 on January 1 (+200 over 874,906): tx.database reuses view() to attach Drizzle's
// per-query relational codecs so JSON/JSONB never double-encode on native shared pools.
// 878,136 on January 1 (+3,030 over 875,106): lock-free REPEATABLE READ READ ONLY authority
// reads, lock-free post-snapshot audit writes, and query phase abort/slow-phase diagnostics.
const reactiveRuntimeBundleBudgetBytes = 879_000;

// esbuild's line limit splits long string literals with backslash newlines.
async function bundledSource(path: string): Promise<string> {
  return (await readFile(path, 'utf8')).replace(/\\\r?\n/gu, '');
}

describe('generated v0.6 reactive workloads', () => {
  it('preserves every physical source policy in generated public event-catalog subscriptions', async () => {
    const application = app('catalog-source-authority', {
      namespace: 'catalog-source-authority',
    });
    application.provide(
      IdentityProvider,
      IdentityProvider.deterministic({
        mode: 'starter',
        application: 'catalog-source-authority',
        subject: 'reader',
        audience: ['catalog-source-authority'],
        catalogRevision: 'catalog-v1',
        authorityRevision: 'authority-v1',
      }),
    );
    const database = application.database.postgres('catalog', { schema: {} });
    const Visible = event('catalog.visible.v1', {
      payload: type({ id: 'string' }),
    });
    const Restricted = event('catalog.restricted.v1', {
      payload: type({ id: 'string' }),
    });
    application.stream(Visible, {
      database,
      retention: { maxAgeSeconds: 3_600 },
      partitionBy: ({ id }) => id,
      authorize: ({ principal }) => principal.id === 'catalog-visible-reader',
    });
    application.stream(Restricted, {
      database,
      retention: { maxAgeSeconds: 3_600 },
      partitionBy: ({ id }) => id,
      authorize: ({ principal }) => principal.id === 'catalog-restricted-reader',
    });
    const subscription = application.events
      .of(Visible, Restricted)
      .subscribe('catalog-facts', {
        authorize: ({ principal }) => principal.id === 'catalog-subscriber',
      });
    application.gateway('public', {
      subscriptions: [subscription],
      deployment: {
        namespace: 'catalog-source-authority',
        cursorSecret: { name: 'catalog-cursor', key: 'secret' },
      },
    });

    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected application graph.');
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-catalog-authority-'));
    const artifacts = await emitGeneratedApplicationReactive({
      graph,
      outDir,
      entrypoint: import.meta.filename,
    });
    const gateway = artifacts.find((artifact) => artifact.kind === 'queryGateway');
    const subscriptionNode = graph.nodes.find(node => node.kind === 'subscription');
    if (subscriptionNode?.kind !== 'subscription') throw new Error('Missing catalog subscription');
    expect(gateway?.databaseConsumerNodeIds).toEqual([subscriptionNode.source.nodeId]);
    const directory = dirname(gateway?.sourcePath ?? '');
    const generated = await readFile(join(directory, 'gateway.generated.ts'), 'utf8');
    const callbacks = await Promise.all(
      (await readdir(directory))
        .filter((name) => name.startsWith('catalog-source-authorize-'))
        .map((name) => readFile(join(directory, name), 'utf8')),
    );
    expect(callbacks).toHaveLength(2);
    expect(callbacks.join('\n')).toContain('catalog-visible-reader');
    expect(callbacks.join('\n')).toContain('catalog-restricted-reader');
    expect(generated).toContain('catalogSourceAuthorize');
    expect(generated).toContain('createPostgresApplicationCatalogStream');
  }, 120_000);

  it('emits collision-safe variables for inferred dotted outbox model operations', async () => {
    const parents = pgTable('compiler_outbox_parents', {
      id: text('id').primaryKey(),
      revision: text('revision').notNull(),
    });
    const children = pgTable('compiler_outbox_children', {
      id: text('id').primaryKey(),
      parentId: text('parent_id').notNull(),
      revision: text('revision').notNull(),
    });
    const application = app('dotted-outbox-binding', { namespace: 'tests' });
    application.provide(EventLog, {
      kind: 'nats-jetstream',
      name: 'events',
      namespace: 'tests',
    });
    application.provide(Observability, Observability.local());
    const Database = application.database.postgres('application', {
      schema: { parents, children },
    });
    const Parent = application.model(parents, {
      name: 'CompilerParent',
      database: Database,
    });
    const Child = application.model(children, {
      name: 'CompilerChild',
      database: Database,
    });
    Parent.create.beforeCommit(
      {
        history: true,
        __generatedCalls: [Child, Child.require, Child.create],
        __generatedModelBindings: {
          Child,
          'Child.require': Child.require,
          'Child.create': Child.create,
        },
      },
      async (parent, _input, context) => {
        await Child.require(parent.identity);
        context.send(Child.create, {
          id: context.id('child'),
          parentId: parent.identity,
          revision: context.id('child-revision'),
        }, { targetKey: parent.identity });
      },
    );
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Dotted outbox fixture produced no application graph.');
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-dotted-outbox-'));
    const artifacts = await emitGeneratedApplicationProcessors({
      graph,
      outDir,
      entrypoint: import.meta.filename,
    });
    const artifact = artifacts.find((candidate) =>
      candidate.name === 'application-commands',
    );
    expect(artifact, 'CompilerParent processor artifact').toBeDefined();
    expect(artifact?.databaseConsumerNodeIds).toEqual(expect.arrayContaining(graph.nodes.filter(node => node.kind === 'model' && ['CompilerParent', 'CompilerChild'].includes(node.name)).map(node => node.id)));
    expect(artifact?.eventConsumer).toEqual(expect.objectContaining({
      name: 'application-commands', ackWaitMs: 30000, maxDeliver: 5, maxAckPending: 'processorCapacity',
    }));
    const consumer = artifact?.resources.find(resource => resource.kind === 'Consumer')?.spec;
    const processor = graph.nodes.find(node => node.id === artifact?.processorId);
    if (processor?.kind !== 'processor' || !artifact) throw new Error('Missing processor authority');
    expect(artifact.eventConsumer.providerNodeId).toBe(processor.eventLog?.nodeId);
    expect(consumer?.maxAckPending).toBe(processor.deployment.maxAckPending);
    expect(consumer?.filterSubjects).toEqual(artifact.eventConsumer.filterSuffixes.map(suffix => `archimancy.${suffix}`));

    const generated = await readFile(
      join(dirname(artifact?.sourcePath ?? ''), 'processor.generated.ts'),
      'utf8',
    );

    expect(generated).not.toContain('const Child.createContract');
    const serverAdmission = generated.slice(generated.indexOf('const eventLogServers = '), generated.indexOf("const eventLogStream = requiredEnv('ARCHIMANCY_NATS_STREAM')"));
    expect(serverAdmission).toContain('entry.includes');
    for (const marker of ['${schema.spec.eventLogServer}', '__KUBERNETES_REF___schema___spec.eventLogServer__']) {
      expect(() => runInNewContext(serverAdmission, { requiredEnv: () => JSON.stringify(['nats://events:4222', marker]) }))
        .toThrow(/ARCHIMANCY_NATS_SERVERS/u);
    }
    const concreteServers = ['nats://events-a:4222', 'nats://events-b:4223'];
    expect(runInNewContext(`${serverAdmission}\neventLogServers;`, { requiredEnv: () => JSON.stringify(concreteServers) })).toEqual(concreteServers);
    expect(generated).toContain('async require(identity)');
    expect(generated).toContain('"Child": Object.freeze({ ...Child, "create": callbackBinding_');
    expect(generated).toMatch(/const callbackBinding_[a-f0-9]{12}Contract = /u);
    expect(generated).toMatch(/context\.send\(callbackBinding_[a-f0-9]{12}Contract,/u);
    expect(generated).toContain("from '@archimancy/runtime-nats/event-log'");
    expect(generated).not.toContain("from '@archimancy/runtime-aws/kinesis'");
    expect(generated).toContain('startApplicationOpenTelemetryRuntime');
    expect(generated).toContain('installApplicationTelemetryRuntimeResolver');
    expect(generated).toContain('service: "command-processor:application-commands"');
    expect(generated).toContain('closeApplicationTelemetryRuntime()');

    const awsArtifacts = await emitGeneratedApplicationProcessors({
      graph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-dotted-outbox-aws-')),
      entrypoint: import.meta.filename,
      executionTarget: 'aws',
    });
    const awsArtifact = awsArtifacts.find((candidate) =>
      candidate.name === 'application-commands',
    );
    const awsGenerated = await readFile(
      join(dirname(awsArtifact?.sourcePath ?? ''), 'processor.generated.ts'),
      'utf8',
    );
    expect(awsGenerated).toContain("from '@archimancy/runtime-aws/kinesis'");
    expect(awsGenerated).not.toContain("from '@archimancy/runtime-nats/event-log'");
    expect(awsGenerated).not.toContain("from '@archimancy/runtime-nats/command-processor'");
  }, 120_000);

  it('generates bounded collision-resistant container names for long workload identities', () => {
    const first = kubernetesContainerName(`agentic-product-${'document-projection-'.repeat(5)}primary`);
    const second = kubernetesContainerName(`agentic-product-${'document-projection-'.repeat(5)}secondary`);
    const versioned = kubernetesContainerName('agentic-product-researcher.v1-tool-receiver');

    expect(first).toMatch(/^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/u);
    expect(first.length).toBeLessThanOrEqual(63);
    expect(second.length).toBeLessThanOrEqual(63);
    expect(first).not.toBe(second);
    expect(versioned).toBe('agentic-product-researcher-v1-tool-receiver');
  });

  it('preserves module-local Drizzle captures through CLI-style discovery and singleton-owns shared ClickHouse infrastructure', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-v06-discovery-'));
    const previousNamespace = process.env.ARCHIMANCY_E2E_NAMESPACE;
    const previousStackName = process.env.ARCHIMANCY_E2E_STACK_NAME;
    process.env.ARCHIMANCY_E2E_NAMESPACE = 'v06-compiler-proof';
    process.env.ARCHIMANCY_E2E_STACK_NAME = 'v06-compiler-proof';
    try {
      const result = await compileTypeKroComposition({
        entrypoint: join(process.cwd(), 'packages/e2e/test/fixtures/v06-generated-app/app.ts'),
        compositionName: 'v06GeneratedApp',
        outDir,
        runtimeVersionRange: '^0.6.0',
        handlerAbiVersion: 'archimancy.handler/v1alpha1',
        adapter: 'wasmComponent',
        portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false, allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
      });
      expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
      if (!result.ok) return;
      expect(result.value.artifacts.reactiveArtifacts.map((artifact) => artifact.kind).sort()).toEqual(['projectionWorker', 'queryGateway']);
      const gatewayArtifact = result.value.artifacts.reactiveArtifacts.find((artifact) => artifact.kind === 'queryGateway');
      // The bundle's line limit may continue a string literal across lines.
      const gatewaySource = (await readFile(gatewayArtifact?.sourcePath ?? '', 'utf8')).replaceAll('\\\n', '');
      expect(gatewaySource).toMatch(/reads:\[\{\$model:\{name:"Card"\}\}\]/);
      expect(gatewaySource).not.toMatch(/reads:\[\{\$model:\{name:"card"\}\}\]/);
      const root = result.value.artifacts.resources.find((resource) => resource.kind === 'ResourceGraphDefinition' && resource.metadata?.name === 'v06-compiler-proof');
      const serialized = JSON.stringify(root);
      expect(serialized.match(/ARCHIMANCY_INSTALLATION_SPEC/g)?.length ?? 0).toBeGreaterThanOrEqual(result.value.artifacts.reactiveArtifacts.length);
      expect(root?.spec).toMatchObject({
        resources: expect.arrayContaining([expect.objectContaining({
          id: 'archimancyInstallationContract',
          template: expect.objectContaining({
            kind: 'ConfigMap',
            metadata: expect.objectContaining({ name: 'v06-compiler-proof-installation-contract' }),
          }),
        })]),
      });
      expect(serialized).toContain('ClickHouseOperatorBootstrap');
      expect(serialized).toContain('externalRef');
      expect(serialized).toContain('NetworkPolicy');
      expect(serialized).toContain('projection-worker');
      expect(serialized).toContain('clickhouse.altinity.com/chi');
      expect(serialized).toContain('"from"');
      expect(serialized).not.toContain('"_from"');
      expect(serialized).not.toContain('"kind":"Namespace","metadata":{"name":"clickhouse-system"');
      expect(result.value.artifacts.instanceYamlPaths.some((path) => path.includes('clickhouseoperatorbootstrap'))).toBe(true);
      expect(result.value.artifacts.instanceYamlPaths.some((path) => path.includes('clickhousehelmrepository'))).toBe(true);
      const operatorInstancePath = result.value.artifacts.instanceYamlPaths.find((path) => path.includes('clickhouseoperatorbootstrap')) ?? '';
      const operatorInstance = await readFile(operatorInstancePath, 'utf8');
      expect(operatorInstance).toContain('config.yaml:');
      expect(operatorInstance).toContain('include:');
      expect(operatorInstance).toContain('.*');
      expect(operatorInstance).toContain('networksIP:');
      expect(operatorInstance).toContain('0.0.0.0/0');
      expect(operatorInstance).toContain('::/0');
      expect(operatorInstance).toContain('applyset.kubernetes.io/part-of');
      expect(operatorInstance).toContain('kro.run/owned');
      const applyScript = await readFile(result.value.artifacts.applyScriptPath, 'utf8');
      expect(applyScript).toContain("wait_for_api_resource 'kro.run' 'ClickHouseHelmRepository'");
      expect(applyScript).toContain("wait_for_api_resource 'kro.run' 'ClickHouseOperatorBootstrap'");
      expect(applyScript).toContain('metadata.deletionTimestamp');
      expect(applyScript).toContain('Waiting for terminating resource');
      expect(applyScript).not.toContain('ARCHIMANCY_FORCE_RGD_NAME');
      expect(applyScript).not.toContain('--force-conflicts');
      expect(applyScript).toContain('wait_for_resource_graph_definition "$manifest"');
      expect(applyScript).toContain('GraphAccepted');
      expect(applyScript).toContain('.observedGeneration');
    } finally {
      if (previousNamespace === undefined) delete process.env.ARCHIMANCY_E2E_NAMESPACE; else process.env.ARCHIMANCY_E2E_NAMESPACE = previousNamespace;
      if (previousStackName === undefined) delete process.env.ARCHIMANCY_E2E_STACK_NAME; else process.env.ARCHIMANCY_E2E_STACK_NAME = previousStackName;
    }
  }, 120_000);

  it('bundles a normal app-scoped Drizzle query without an example-only graph fixture', async () => {
    const graph = await nativeQueryFixtureGraph();
    const gateway = graph.nodes.find((node) => node.kind === 'gateway');
    if (gateway?.kind !== 'gateway') throw new Error('Native query fixture did not expose its query gateway.');
    const duplicatedGatewayGraph: ApplicationGraph = {
      ...graph,
      nodes: [
        ...graph.nodes,
        { ...gateway, id: 'gateway.internal', name: 'internal' },
      ],
    };
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-native-query-gateway-'));

    const artifacts = await emitGeneratedApplicationReactive({ graph: duplicatedGatewayGraph, outDir, entrypoint: new URL('./fixtures/v06-native-query-app.ts', import.meta.url).pathname });
    const artifact = artifacts.find((entry) => entry.name === 'native-query-fixture-public');

    expect(artifact).toMatchObject({ kind: 'queryGateway', name: 'native-query-fixture-public' });
    expect(artifact?.resources.find((resource) => resource.kind === 'Deployment')).toMatchObject({
      spec: {
        strategy: { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } },
        template: { spec: { containers: [{ readinessProbe: { httpGet: { path: '/ready', port: 'http' } } }] } },
      },
    });
    expect(artifact?.sizeBytes).toBeLessThan(reactiveRuntimeBundleBudgetBytes);
    const source = await bundledSource(artifact?.sourcePath ?? '');
    expect(source).toContain('cards');
    expect(source).not.toContain('typekro');
    expect(source).toContain('ARCHIMANCY_HTTP_PORT');
    const consolidated = consolidateGeneratedApplicationReactiveResources({
      graphName: graph.metadata.name,
      artifacts,
    });
    const deployment = consolidated.find((resource) => resource.kind === 'Deployment');
    expect(consolidated.filter((resource) => resource.kind === 'Deployment')).toHaveLength(1);
    expect(consolidated.filter((resource) => resource.kind === 'Service')).toHaveLength(2);
    expect(deployment).toMatchObject({
      metadata: { labels: { 'app.kubernetes.io/component': 'query-gateway' } },
      spec: {
        strategy: { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } },
        template: { spec: { containers: [
          { readinessProbe: { httpGet: { path: '/ready', port: 'http-0' } } },
          { readinessProbe: { httpGet: { path: '/ready', port: 'http-1' } } },
        ] } },
      },
    });
    expect(JSON.stringify(deployment)).toContain('"name":"ARCHIMANCY_HTTP_PORT","value":"8080"');
    expect(JSON.stringify(deployment)).toContain('"name":"ARCHIMANCY_HTTP_PORT","value":"8081"');
    expect(JSON.stringify(consolidated)).toContain('"targetPort":"http-0"');
    expect(JSON.stringify(consolidated)).toContain('"targetPort":"http-1"');
  }, 120_000);

  it('lowers generated trusted contexts as portable contracts without forging live ArkType handles', async () => {
    const graph = await nativeQueryFixtureGraph();
    const scopeSchema = { type: 'string' };
    const scoped: ApplicationGraph = { ...graph, nodes: graph.nodes.map(node => node.kind === 'query' && node.database
      ? { ...node, trustedContext: ['workspaceScope'], trustedContextSchemas: { workspaceScope: scopeSchema },
        database: { ...node.database, access: { context: 'workspaceScope', contextSchema: scopeSchema,
          setting: 'archimancy.context.workspaceScope', column: 'workspace_scope', default: 'required' as const } } }
      : node) };
    const artifacts = await emitGeneratedApplicationReactive({ graph: scoped,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-portable-trusted-context-')),
      entrypoint: new URL('./fixtures/v06-native-query-app.ts', import.meta.url).pathname });
    const gateway = artifacts.find(artifact => artifact.kind === 'queryGateway');
    if (!gateway) throw new Error('Expected generated query gateway.');
    const generated = await readFile(join(dirname(gateway.sourcePath), 'gateway.generated.ts'), 'utf8');
    expect(generated).toContain('name: "workspaceScope", schema: undefined, contract:');
    expect(generated).toContain('jsonSchema: {"type":"string"}');
    expect(generated).not.toContain('name: "workspaceScope", schema: schema(');
  }, 120_000);

  it('lowers a function-native portable selection without replaying its authoring callback', async () => {
    const cards = pgTable('portable_query_cards', {
      id: text('id').primaryKey(),
      organizationId: text('organization_id').notNull(),
      name: text('display_name').notNull(),
      revision: text('revision').notNull(),
    });
    const application = app('portable-query-selection', { namespace: 'portable-query-selection' });
    application.provide(
      IdentityProvider,
      IdentityProvider.deterministic({
        mode: 'starter',
        application: 'portable-query-selection',
        subject: 'reader',
        audience: ['portable-query-selection'],
        catalogRevision: 'catalog-v1',
        authorityRevision: 'authority-v1',
      }),
    );
    const Database = application.database.postgres('catalog', { schema: { cards } });
    const Card = application.model(cards, { name: 'Card', database: Database });
    const CardsForOrganization = Card.query(
      {
        input: type({ organizationId: 'string' }),
        output: Card.schema.select.array(),
        database: Database,
        authorize: () => true,
      },
      function cardsForOrganization(input, context) {
        return context.select(Card)
          .where(card => card.organizationId.eq(input.organizationId))
          .orderBy(card => card.name.asc());
      },
    );
    application.http('cards').get('read', '/cards', CardsForOrganization);
    application.gateway('public', {
      queries: [CardsForOrganization],
      deployment: {
        namespace: 'portable-query-selection',
        cursorSecret: { name: 'portable-query-cursor', key: 'secret' },
      },
    });
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected portable query graph.');
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-portable-query-'));
    const artifacts = await emitGeneratedApplicationReactive({
      graph,
      outDir,
      entrypoint: import.meta.filename,
    });
    const artifact = artifacts.find((candidate) => candidate.kind === 'queryGateway');
    const directory = dirname(artifact?.sourcePath ?? '');
    const generated = await readFile(join(directory, 'gateway.generated.ts'), 'utf8');
    const files = await readdir(directory);
    const readQuery = graph.nodes.find(node => node.kind === 'query');
    if (readQuery?.kind !== 'query') throw new Error('Missing bound GET query.');
    expect(readQuery.httpReads).toEqual([{ server: 'cards', name: 'read', path: '/cards' }]);
    const operationCatalog = compileApplicationOperationCatalog(graph);
    const readOperation = operationCatalog.operations.find(operation => operation.placement.nodeId === readQuery.id);
    expect(readOperation).toMatchObject({ kind: 'query', transports: expect.arrayContaining([
      { id: 'cards:GET:read', transport: 'http', server: 'cards', route: { name: 'read', method: 'GET', path: '/cards' } },
    ]) });
    expect(operationCatalog.operations.some(operation => operation.kind === 'http.route')).toBe(false);

    expect(generated).toContain(`getRoutes: ${JSON.stringify([{ path: '/cards', query: readQuery.publicId ?? `${readQuery.name}.${readQuery.version}` }])}`);
    expect(generated).toContain('if (handle && getReadPaths.has(new URL(request.url).pathname)) return handle(request)');
    const duplicateGraph = {
      ...graph,
      nodes: graph.nodes.map(node => node.id === readQuery.id ? {
        ...readQuery,
        httpReads: [{ server: 'cards', name: 'read', path: '/cards' }, { server: 'other', name: 'read', path: '/cards' }],
      } : node),
    };
    await expect(emitGeneratedApplicationReactive({
      graph: duplicateGraph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-conflicting-query-get-')),
      entrypoint: import.meta.filename,
    })).rejects.toThrow(/conflicting HTTP GET paths/);
    await expect(emitGeneratedApplicationReactive({
      graph: { ...graph, nodes: graph.nodes.map(node => node.id === readQuery.id ? {
        ...readQuery, httpReads: [{ server: 'cards', name: 'read', path: '/ready' }],
      } : node) },
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-reserved-query-get-')),
      entrypoint: import.meta.filename,
    })).rejects.toThrow(/reserved runtime route/);


    expect(generated).toContain('materializePostgresApplicationQuerySelection');
    expect(generated).toContain('"column":"organization_id"');
    expect(generated).toContain('"column":"display_name"');
    expect(generated).toMatch(/context\.run\(database_[a-f0-9]+Binding/);
    expect(files.some((name) => name.includes('cardsfororganization-run'))).toBe(false);
  }, 120_000);

  it.each(['managed', 'external'])('admits authored snapshots and isolated reads with %s selected PostgreSQL', async profile => {
    const application = app('anonymous-query', { namespace: 'anonymous-query' });
    application.provide(IdentityProvider, IdentityProvider.from(async () => { throw new Error('protected-authentication-required'); }, {
      authenticateOptional: async request => {
        const credential = request.headers.get('authorization');
        if (!credential) return { state: 'absent' };
        if (credential !== 'Bearer valid' && credential !== 'Bearer sibling') return { state: 'rejected' };
        const reader = credential === 'Bearer valid' ? 'verified-reader' : 'sibling-reader';
        return { state: 'authenticated', admission: {
          kind: 'provider-identity-evidence', trustedContext: {}, principal: {
            id: reader, kind: 'human', authenticationMethod: 'test-credential', audience: ['anonymous-query'],
            identity: { id: `identity:${reader}`, kind: 'human', issuer: 'test', subject: reader },
          },
        } };
      },
    }));
    const entries = pgTable('anonymous_entries', { id: text('id').primaryKey() });
    const capabilityEntries = pgTable('anonymous_capability_entries', {
      id: text('id').primaryKey(),
      capability: jsonb('capability').notNull(),
    });
    const privateEntries = pgTable('private_entries', {
      id: text('id').primaryKey(), owner: text('owner').notNull(),
    });
    application.provide(EventLog, EventLog.jetStream({ name: 'anonymous-query-events', namespace: 'anonymous-query' }));
    const Primary = TransactionalDatabase.named('entries');
    application.profile('managed', selected => selected.provide(Primary, DatabaseProvider.postgres({
      clusterName: 'managed-query-db', namespace: 'anonymous-query', database: 'managed_entries',
    })));
    application.profile('external', selected => selected.provide(Primary, DatabaseProvider.postgres({
      clusterName: 'external-query-db', namespace: 'anonymous-query', database: 'external_entries',
      provision: false, ownership: 'external',
      cluster: { apiVersion: 'postgresql.cnpg.io/v1', kind: 'Cluster', name: 'external-query-db', namespace: 'anonymous-query' },
      connectionSecret: { apiVersion: 'v1', kind: 'Secret', name: 'external-query-runtime', namespace: 'anonymous-query' },
    })));
    const Database = application.database.bind('entries', {
      provider: application.inject(Primary), schema: { entries, capabilityEntries, privateEntries },
    });
    const Entry = application.model(entries, { name: 'Entry', database: Database });
    const CapabilityEntry = application.model(capabilityEntries, { name: 'CapabilityEntry', database: Database });
    const Entries = Entry.query({ input: type({}), output: Entry.schema.select.array(), database: Database, authorize: () => true },
      function listAnonymousEntries(_input, context) { return context.select(Entry).orderBy(entry => entry.id.asc()); }).public({ anonymous: true });
    const ProtectedEntries = Entry.query({ input: type({}), output: Entry.schema.select.array(), database: Database, authorize: () => true },
      function listProtectedEntries(_input, context) { return context.select(Entry).orderBy(entry => entry.id.asc()); }).public();
    const DeniedEntries = Entry.query({ input: type({}), output: Entry.schema.select.array(), database: Database, authorize: () => false },
      function listDeniedEntries(_input, context) { return context.select(Entry).orderBy(entry => entry.id.asc()); }).public({ anonymous: true });
    const ProtectedCapability = CapabilityEntry.query({ input: type({}), output: CapabilityEntry.schema.select.array(), database: Database, authorize: () => true },
      function readProtectedCapability(_input, context) { return context.select(CapabilityEntry).orderBy(entry => entry.id.asc()); }).public({ anonymous: true });
    const PrivateEntry = application.model(privateEntries, { name: 'PrivateEntry', database: Database });
    // This is application-query authorization and filtering, not a PostgreSQL RLS claim.
    const PrivateEntries = PrivateEntry.query({
      input: type({ owner: 'string' }), output: PrivateEntry.schema.select.array(), database: Database,
      authorize: ({ principal, input }) => principal.kind === 'human' && principal.id === input.owner,
    }, function listPrivateEntries(input, context) {
      return context.select(PrivateEntry).where(entry => entry.owner.eq(input.owner)).orderBy(entry => entry.id.asc());
    }).public({ anonymous: true });
    const Counter = application.actor('anonymous-query-counter.v1', {
      key: type('string'), state: type({ count: 'number.integer >= 0' }),
      protocol: { read: actor.command({ input: type({}), output: type({ count: 'number.integer >= 0' }) }) },
    });
    Counter.on.initialize(() => ({ count: 0 }));
    Counter.on.read(async turn => turn.state());
    const ActorEntry = Entry.query({ input: type({}), output: type({ count: 'number.integer >= 0' }), database: Database,
      authorize: () => true, __generatedBindings: { 'Counter.read': Counter.read } },
    async function readActorEntry() { return Counter.read('counter', {}); });
    application.gateway('entries', { visibility: 'internal', queries: [Entries, ProtectedEntries, DeniedEntries, ProtectedCapability, ActorEntry, PrivateEntries], deployment: {
      namespace: 'anonymous-query', cursorSecret: { name: 'anonymous-query-cursor', key: 'secret' },
    } });
    const server = application.http('entries');
    server.get('list', '/entries', Entries);
    server.get('protected', '/protected-entries', ProtectedEntries);
    server.get('denied', '/denied-entries', DeniedEntries);
    server.get('capability', '/protected-capability', ProtectedCapability);
    server.get('private', '/private-entries', PrivateEntries);
    const authoredGraph = applicationGraphFor(application.composition);
    if (!authoredGraph) throw new Error('Expected graph');
    const authoredJson = serializeApplicationGraph(authoredGraph);
    const graph = applicationDeploymentGraphForImplementationPlan(
      JSON.parse(authoredJson) as ApplicationGraph, application.implementationPlan(profile),
    );
    expect(serializeApplicationGraph(authoredGraph)).toBe(authoredJson);
    const selectedDatabase = profile === 'managed' ? 'managed_entries' : 'external_entries';
    const selectedModel = graph.nodes.find(node => node.kind === 'model' && node.name === 'Entry');
    const authoredRead = authoredGraph.nodes.find(node => node.kind === 'query' && node.name.includes('listAnonymousEntries'));
    const selectedRead = graph.nodes.find(node => node.kind === 'query' && node.name.includes('listAnonymousEntries'));
    if (selectedModel?.kind !== 'model' || !selectedModel.runtime || authoredRead?.kind !== 'query' || selectedRead?.kind !== 'query') {
      throw new Error('Expected authored and selected relational query correspondence.');
    }
    expect(selectedModel.runtime).toMatchObject({ database: selectedDatabase,
      clusterName: `${profile}-query-db`, secretName: profile === 'managed' ? 'managed-query-db-app' : 'external-query-runtime' });
    expect(authoredRead.selection?.source.database).toBe('entries');
    expect(selectedRead.database).toMatchObject({ name: 'entries', providerNodeId: selectedModel.runtime.providerNodeId });
    expect(selectedRead.selection).toMatchObject({ source: { database: selectedDatabase, table: 'anonymous_entries' },
      sourceAuthority: `postgres:${selectedDatabase}:public.anonymous_entries` });
    expect(selectedRead.selection?.digest).not.toBe(authoredRead.selection?.digest);
    const catalog = compileApplicationOperationCatalog(graph);
    expect(catalog.operations.some(operation => operation.kind === 'query' && operation.authority.anonymousAccess === true)).toBe(true);
    const artifacts = await emitGeneratedApplicationReactive({ graph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-anonymous-query-')), entrypoint: import.meta.filename });
    const artifact = artifacts.find(candidate => candidate.kind === 'queryGateway');
    if (!artifact) throw new Error('Expected query gateway');
    const generated = await readFile(join(dirname(artifact.sourcePath), 'gateway.generated.ts'), 'utf8');
    expect(generated).toContain("schemaMode: 'verify'");
    const optionalSource = await readFile(join(dirname(artifact.sourcePath), 'optional-authentication.generated.ts'), 'utf8');
    expect(optionalSource).toContain('credential');
    const admissionSource = generated.slice(generated.indexOf('async function admitRequest('), generated.indexOf('const gateway = queries.length'));
    const optional = new Function(`${optionalSource.replace('export const callback', 'const callback')}; return callback;`)();
    const boundary = new Function('authenticateOptionalRequest', 'authenticateRequest', 'applicationOperationInputDigest',
      `${admissionSource}; return admitQuery;`)(
        optional,
        async () => { throw new ApplicationAuthenticationRejectedError(); },
        applicationOperationInputDigest,
      );
    const query = graph.nodes.find(node => node.kind === 'query' && node.name.includes('listAnonymousEntries'));
    if (query?.kind !== 'query') throw new Error('Expected query');
    const binding = { id: query.publicId ?? `${query.name}.${query.version}` };
    await expect(boundary(new Request('http://gateway/entries'), binding, {})).resolves.toMatchObject({ kind: 'anonymous-query', inputDigest: applicationOperationInputDigest({}) });
    await expect(boundary(new Request('http://gateway/entries', { headers: { authorization: 'Bearer invalid' } }), binding, {})).resolves.toBeUndefined();
    await expect(boundary(new Request('http://gateway/entries', { headers: { 'x-archimancy-http-query': 'forged' } }), binding, {})).resolves.toBeUndefined();
    await expect(boundary(new Request('http://gateway/entries'), { id: 'private-query' }, {})).rejects.toThrow('requires signed workload admission');
    await expect(boundary(new Request('http://gateway/entries', { headers: { authorization: 'Bearer valid' } }), binding, {})).resolves.toMatchObject({ kind: 'provider-identity-evidence', principal: { id: 'verified-reader' } });
    await expect(boundary(new Request(`http://gateway/queries/${binding.id}/snapshot`), binding, {})).rejects.toThrow('requires signed workload admission');
    // Execute both emitted query admission and authorization against canonical authority,
    // using the catalog produced from the same authored query (no substituted public map).
    const activeCatalog = { ...catalog, state: 'active' as const };
    const authorityRepository = new InMemoryApplicationAuthorityRepository();
    const service = new ApplicationAuthorityService(authorityRepository);
    const gatewayNode = graph.nodes.find(node => node.kind === 'gateway' && node.name === 'entries');
    if (gatewayNode?.kind !== 'gateway') throw new Error('Expected entries gateway.');
    const authority = {
      admitAnonymousQuery: (request: Parameters<typeof service.admitAnonymousQuery>[0]) => service.admitAnonymousQuery({ ...request, catalog: activeCatalog }),
      authorizeAnonymousQuery: (request: { operationId: string } & Omit<Parameters<typeof service.authorizeAnonymousQuery>[0], 'catalog' | 'operation' | 'application'>) => {
        const operation = activeCatalog.operations.find(value => value.id === request.operationId);
        if (!operation) return false;
        return service.authorizeAnonymousQuery({ ...request, application: activeCatalog.application, catalog: activeCatalog, operation });
      },
      authorize: (request: { operationId: string } & Omit<Parameters<typeof service.authorize>[0], 'application' | 'catalog' | 'operation'>) => {
        const operation = activeCatalog.operations.find(value => value.id === request.operationId);
        if (!operation) return { allowed: false as const, code: 'AUTHORIZATION_OPERATION_MISMATCH', message: 'Unknown operation.' };
        return service.authorize({ ...request, application: activeCatalog.application, catalog: activeCatalog, operation });
      },
    };
    const gatewayStart = generated.indexOf('const gateway = queries.length');
    const authenticateStart = generated.indexOf('authenticate: async (request, query, input) =>', gatewayStart);
    const authenticateEnd = generated.indexOf('\n  },', authenticateStart) + 4;
    const authenticate = new Function('admitQuery', 'applicationAdmittedContextDigest', 'contextSecret', 'operationAuthority', 'admitGatewayPrincipal', 'applicationRequestContextValues',
      `return (${generated.slice(authenticateStart + 'authenticate: '.length, authenticateEnd)});`)(
        boundary,
        applicationAdmittedContextDigest,
        'anonymous-test-context-secret',
        authority,
        async (admission: { principal: { id: string; identity: { id: string; kind: string; issuer: string; subject: string }; kind: string; authenticationMethod: string } }, trustedContextDigest: string) => ({
          ...admission.principal,
          audience: [gatewayNode.id],
          trustedContextDigest,
          catalogRevision: activeCatalog.revision,
          authorityRevision: (await authorityRepository.snapshot()).revision,
          admittedAt: '2026-09-09T00:00:00.000Z',
        }),
        applicationRequestContextValues,
      );
    const identity = await authenticate(new Request('http://gateway/entries'), binding, {});
    expect(identity.principal.kind).toBe('anonymous');
    expect(identity.principal.identity).toBeUndefined();
    expect(identity.admittedContext.values).toEqual({});
    const authorizeStart = generated.indexOf('authorizeOperation: async', authenticateEnd);
    const authorizeEnd = generated.indexOf('\n  },', authorizeStart) + 4;
    const authorize = new Function('operationAuthority', `return (${generated.slice(authorizeStart + 'authorizeOperation: '.length, authorizeEnd)});`)(authority);
    const authorization = { query: binding, identity, inputDigest: applicationOperationInputDigest({}),
      trustedContextDigest: applicationAdmittedContextDigest(identity.admittedContext) };
    const receipt = await authorize(authorization);
    expect(receipt).toMatchObject({ principal: { kind: 'anonymous' }, matchedGrantIds: [], matchedPermissionIds: [] });
    expect(await authorize({ ...authorization, inputDigest: 'different-input' })).toBe(false);
    const authenticatedIdentity = await authenticate(new Request('http://gateway/entries', { headers: { authorization: 'Bearer valid' } }), binding, {});
    const authenticatedReceipt = await authorize({ ...authorization, identity: authenticatedIdentity,
      trustedContextDigest: applicationAdmittedContextDigest(authenticatedIdentity.admittedContext) });
    expect(authenticatedReceipt).toMatchObject({ principal: { kind: 'human', id: 'verified-reader' } });
    // Capture the existing publisher seam; this proves carriage, not NATS delivery
    // or permission to execute this query receipt as a CREATE.
    const publish = vi.fn<eventLogRuntime.ApplicationEventLogPublisher['publish']>(async envelope => ({
      stream: 'ARCHIMANCY_EVENTS', sequence: 1, duplicate: false, subject: 'commands', messageId: envelope.id,
    }));
    const publisher = vi.spyOn(eventLogRuntime, 'createApplicationEventLogPublisherFromEnvironment').mockReturnValue({
      async verify() {}, publish, async consumerLag() { return { pending: 0, ackPending: 0, redelivered: 0 }; }, async drain() {},
    });
    try {
      const command = applicationGeneratedModelCommandFor(application.composition, Entry.create);
      if (!command) throw new Error('Expected source-owned CREATE binding.');
      await command.binding.send({ id: 'entry-receipt-carriage' }, { id: 'send-entry-receipt-carriage', authorizationReceipt: authenticatedReceipt });
      expect(publish).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ authorizationReceipt: authenticatedReceipt }), 'commands');
    } finally {
      publisher.mockRestore();
    }

    // Execute the query array assembled by the generated gateway. Its schemas,
    // authorizers, relational selection and HTTP aliases all come from the
    // serialized authored graph; no test query or route replaces them.
    const callbackImports = [...generated.matchAll(
      /import \{ callback as (callback_(?:authorize|run)_[a-f0-9]+) \} from '\.\/([^']+)'/g,
    )];
    const callbackNames = callbackImports.map(match => {
      const name = match[1];
      if (!name) throw new Error('Expected generated callback name.');
      return name;
    });
    const callbacks = await Promise.all(callbackImports.map(async match => {
      const moduleName = match[2];
      if (!moduleName) throw new Error('Expected generated callback module.');
      const source = await readFile(join(dirname(artifact.sourcePath), moduleName.replace(/\.js$/, '.ts')), 'utf8');
      return new Function(`${source.replace('export const callback', 'const callback')}; return callback;`)();
    }));
    const databaseBinding = generated.match(/const (database_[a-f0-9]+Binding) = ([^\n]+);/);
    const databaseBindingName = databaseBinding?.[1];
    const databaseBindingSource = databaseBinding?.[2];
    if (!databaseBindingName || !databaseBindingSource) throw new Error('Expected generated relational database binding.');
    const queryAssemblyStart = generated.indexOf('const queries = ');
    const queryAssemblyEnd = generated.indexOf(';\nconst subscriptionLimiter', queryAssemblyStart);
    const schemaStart = generated.indexOf('function schema(');
    const schemaEnd = generated.indexOf('\nfunction strictSchema(', schemaStart);
    if (queryAssemblyStart < 0 || queryAssemblyEnd < 0 || schemaStart < 0 || schemaEnd < 0) {
      throw new Error('Expected generated query assembly.');
    }
    const hoistedJson = [...generated.matchAll(/^const __archimancyJson\d+ = [^\n]+;$/gm)].map(match => match[0]).join('\n');
    const assembled = new Function(
      'createApplicationRuntimeJsonSchemaValidator',
      'materializePostgresApplicationQuerySelection',
      'createApplicationQuerySelection',
      'withApplicationDatabaseRuntimeResolver',
      ...callbackNames,
      `${hoistedJson}\n${generated.slice(schemaStart, schemaEnd)}\nconst ${databaseBindingName} = ${databaseBindingSource};\n${generated.slice(queryAssemblyStart, queryAssemblyEnd + 1)}\nreturn { queries, database: ${databaseBindingName} };`,
    )(
      createApplicationRuntimeJsonSchemaValidator,
      materializePostgresApplicationQuerySelection,
      createApplicationQuerySelection,
      withApplicationDatabaseRuntimeResolver,
      ...callbacks,
    ) as { readonly queries: readonly { readonly id: string }[]; readonly database: unknown };
    const routeMatch = generated.match(/getRoutes: (\[[^\n]+\]),/);
    const routeJson = routeMatch?.[1];
    if (!routeJson) throw new Error('Expected generated GET routes.');
    const getRoutes = JSON.parse(routeJson) as readonly { readonly path: string; readonly query: string }[];
    const authoredEntriesId = getRoutes.find(route => route.path === '/entries')?.query;
    const authoredActorEntry = graph.nodes.find(node => node.kind === 'query' && node.name.includes('readActorEntry'));
    const authoredActorEntryId = authoredActorEntry?.kind === 'query'
      ? authoredActorEntry.publicId ?? authoredActorEntry.name
      : undefined;
    if (!authoredEntriesId || !authoredActorEntryId) throw new Error('Expected authored query identities.');
    expect(generated).toContain(`const gatewayActorQueryIds = new Set(${JSON.stringify([authoredActorEntryId])})`);
    const actorRuntimeStart = generated.indexOf('async function executeGatewayQuery(');
    const actorRuntimeEnd = generated.indexOf('\nvoid disposeGatewayQueryAdmission;', actorRuntimeStart);
    const executeGatewayQuery = new Function(
      'gatewayActorQueryIds',
      'gatewayQueryInvocationScope',
      'applicationCausalPrincipalContext',
      'withApplicationActorTurnAuthority',
      'createApplicationActorTurnAuthority',
      `${generated.slice(actorRuntimeStart, actorRuntimeEnd)}; return executeGatewayQuery;`,
    )(
      new Set([authoredActorEntryId]),
      { run: (_admission: unknown, run: () => Promise<unknown>) => run() },
      () => { throw new Error('unexpected actor causal lookup'); },
      () => { throw new Error('unexpected actor turn installation'); },
      () => { throw new Error('unexpected actor turn construction'); },
    );
    const relational = new PGlite();
    // Reuse the same pinned Drizzle migration and owning command seams as the
    // native-operation compiler regression. This is embedded execution, not a
    // deployment of the complete psql migration artifact or an RLS proof.
    const migration = await generateMigration(generateDrizzleJson({}), generateDrizzleJson({ entries, capabilityEntries, privateEntries }));
    await relational.exec(migration.join('\n'));
    await relational.exec(frameworkMigrationSql(graph.nodes.filter(node => node.kind === 'model')));
    // PGlite does not model cross-connection advisory locks. Preserve the
    // existing embedded shim without claiming concurrency/lock qualification.
    await relational.exec("CREATE OR REPLACE FUNCTION pg_advisory_xact_lock(bigint) RETURNS bigint LANGUAGE SQL AS 'SELECT $1';");
    // Reuse the context produced by the emitted admission boundary, rather
    // than manufacture a model-change digest or a migration/recovery permit.
    const commandContext = {
      values: identity.admittedContext.values,
      digest: applicationAdmittedContextDigest(identity.admittedContext),
      changeScopes: applicationRelationalChangeScopes(identity.admittedContext),
    };
    const execute = (operation: object, input: object, id: string, options: { interrupt?: boolean; omitContext?: boolean; authorizationReceipt?: typeof receipt } = {}) => relational.transaction(async transaction => {
      const generatedCommand = applicationGeneratedModelCommandFor(application.composition, operation);
      if (!generatedCommand) throw new Error('Expected source-owned generated model command.');
      expect(generatedCommand.graph.nodes.some(node => node.kind === 'model' && node.name === generatedCommand.binding.model)).toBe(true);
      const route = generatedCommand.binding.route(input, id);
      const result = await generatedCommand.binding.execute(input, {
        id, ...route, ...(options.omitContext ? {} : { context: commandContext }),
        ...(options.authorizationReceipt ? { authorizationReceipt: options.authorizationReceipt } : {}),
        transaction: {
          async unsafe(statement, parameters = []) { return (await transaction.query<Record<string, unknown>>(statement, [...parameters])).rows; },
          json: value => JSON.stringify(value),
        },
      });
      if (options.interrupt) throw new Error('Interrupted generated command transaction.');
      return result;
    });
    const createEntry = () => execute(Entry.create, { id: 'entry-public' }, 'create-entry-public');
    expect(await createEntry()).toMatchObject({ replayed: false });
    expect(await createEntry()).toMatchObject({ replayed: true });
    await expect(execute(Entry.create, { id: 'entry-rolled-back' }, 'create-entry-rolled-back', { interrupt: true }))
      .rejects.toThrow('Interrupted generated command transaction.');
    await expect(execute(Entry.create, { id: 'entry-unadmitted' }, 'create-entry-unadmitted', { omitContext: true }))
      .rejects.toThrow('archimancy-command-context-digest-missing');
    // A real query receipt cannot be silently downgraded to a receipt-free CREATE.
    // Source-bound execution has no matching command pre-commit revalidator.
    await expect(execute(Entry.create, { id: 'entry-wrong-receipt' }, 'create-entry-wrong-receipt', { authorizationReceipt: authenticatedReceipt }))
      .rejects.toThrow('archimancy-authorization-revalidator-missing');
    expect((await relational.query("SELECT input FROM archimancy_command_inbox WHERE input->>'id' IN ('entry-rolled-back', 'entry-unadmitted', 'entry-wrong-receipt')")).rows).toEqual([]);
    await execute(PrivateEntry.create, { id: 'reader-only', owner: 'verified-reader' }, 'create-reader-only');
    await execute(PrivateEntry.create, { id: 'sibling-only', owner: 'sibling-reader' }, 'create-sibling-only');
    await execute(CapabilityEntry.create, { id: 'capability-entry', capability: {
      $type: 'archimancy.signal/v1', contract: { id: 'signal.contract.v1', name: 'signal.contract', version: 'v1' },
      issuance: { id: 'signal-1' }, expiresAt: '2099-09-09T00:00:00.000Z',
    } }, 'create-capability-entry');
    expect((await relational.query('SELECT count(*)::integer AS count FROM archimancy_model_changes')).rows).toEqual([{ count: 4 }]);
    const executedSql: string[] = [];
    const relationalDatabase = drizzle(relational, { logger: { logQuery: sql => { executedSql.push(sql); } } });
    const gatewayAssemblyStart = generated.indexOf('const gateway = queries.length');
    const gatewayAssemblyEnd = generated.indexOf(';\nconst localResourceClients', gatewayAssemblyStart);
    const handlerAssemblyStart = generated.indexOf('const getReadPaths = new Set(');
    const handlerAssemblyEnd = generated.indexOf(';\nasync function handleMixedQueryMultiplex', handlerAssemblyStart);
    if (gatewayAssemblyStart < 0 || gatewayAssemblyEnd < 0 || handlerAssemblyStart < 0 || handlerAssemblyEnd < 0) {
      throw new Error('Expected generated gateway and HTTP handler assembly.');
    }
    const databaseClientName = databaseBindingName.replace(/Binding$/, 'Db');
    const queryGateway = new Function(
      'queries',
      'createApplicationQueryGateway',
      'cursorSecret',
      'subscriptionLimiter',
      'executeGatewayQuery',
      'admitQuery',
      'applicationAdmittedContextDigest',
      'contextSecret',
      'operationAuthority',
      'admitGatewayPrincipal',
      'applicationRequestContextValues',
      'createApplicationRelationalContext',
      databaseBindingName,
      databaseClientName,
      `${generated.slice(gatewayAssemblyStart, gatewayAssemblyEnd + 1)}\nreturn gateway;`,
    )(
      assembled.queries,
      createApplicationQueryGateway,
      'anonymous-query-cursor-secret'.repeat(2),
      createApplicationSubscriptionLimiter({ perPrincipal: 20, total: 1_000 }),
      executeGatewayQuery,
      boundary,
      applicationAdmittedContextDigest,
      'anonymous-test-context-secret',
      authority,
      async (admission: { principal: { id: string; identity: { id: string; kind: string; issuer: string; subject: string }; kind: string; authenticationMethod: string } }, trustedContextDigest: string) => ({
        ...admission.principal,
        audience: [gatewayNode.id],
        trustedContextDigest,
        catalogRevision: activeCatalog.revision,
        authorityRevision: (await authorityRepository.snapshot()).revision,
        admittedAt: '2026-09-09T00:00:00.000Z',
      }),
      applicationRequestContextValues,
      createApplicationRelationalContext,
      assembled.database,
      relationalDatabase,
    );
    const handlerAssembly = new Function(
      'gateway',
      'createApplicationQueryGatewayHttpHandler',
      'formatApplicationQueryErrorForLog',
      'console',
      `${generated.slice(handlerAssemblyStart, handlerAssemblyEnd + 1)}\nreturn { handle, getReadPaths };`,
    )(
      queryGateway,
      createApplicationQueryGatewayHttpHandler,
      formatApplicationQueryErrorForLog,
      { error: () => undefined },
    ) as { readonly handle: (request: Request) => Promise<Response>; readonly getReadPaths: ReadonlySet<string> };
    expect([...handlerAssembly.getReadPaths]).toEqual(getRoutes.map(route => route.path));
    const handle = handlerAssembly.handle;
    const get = (path: string, headers?: HeadersInit, input: Record<string, unknown> = {}) => handle(new Request(
      `http://gateway${path}?input=${encodeURIComponent(JSON.stringify(input))}`,
      headers ? { headers } : {},
    ));
    const failures: string[] = [];
    const check = async (name: string, run: () => Promise<void>) => {
      try { await run(); } catch (error) { failures.push(`${name}: ${error instanceof Error ? error.message : String(error)}`); }
    };
    await check('absent credentials relational result', async () => {
      const response = await get('/entries');
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ value: [{ id: 'entry-public' }] });
    });
    await check('rejected credentials', async () => {
      expect((await get('/entries', { authorization: 'Bearer invalid' })).status).toBe(401);
    });
    await check('forged internal admission', async () => {
      expect((await get('/entries', { 'x-archimancy-http-query': 'forged' })).status).toBe(401);
      expect((await handle(new Request(`http://gateway/queries/${authoredEntriesId}/snapshot`, {
        method: 'POST', body: JSON.stringify({ input: {} }), headers: { 'content-type': 'application/json' },
      }))).status).toBe(500);
    });
    await check('protected public sibling', async () => {
      expect((await get('/protected-entries')).status).toBe(500);
    });
    await check('authenticated query', async () => {
      const response = await get('/entries', { authorization: 'Bearer valid' });
      expect(response.status).toBe(200);
      expect(await response.json()).toMatchObject({ value: [{ id: 'entry-public' }] });
    });
    await check('authored domain denial', async () => {
      expect((await get('/denied-entries')).status).toBe(403);
    });
    await check('protected output denial', async () => {
      expect((await get('/protected-capability')).status).toBe(403);
    });
    await check('private read returns only the admitted reader rows', async () => {
      const response = await get('/private-entries', { authorization: 'Bearer valid' }, { owner: 'verified-reader' });
      expect(response.status).toBe(200);
      expect((await response.json()).value).toEqual([{ id: 'reader-only', owner: 'verified-reader' }]);
      const sibling = await get('/private-entries', { authorization: 'Bearer sibling' }, { owner: 'sibling-reader' });
      expect(sibling.status).toBe(200);
      expect((await sibling.json()).value).toEqual([{ id: 'sibling-only', owner: 'sibling-reader' }]);
      expect(executedSql.filter(sql => sql.includes('private_entries'))).toHaveLength(2);
    });
    await check('private read rejects absent, cross-owner and malformed authority', async () => {
      const before = executedSql.length;
      expect((await get('/private-entries', undefined, { owner: 'verified-reader' })).status).toBe(403);
      expect((await get('/private-entries', { authorization: 'Bearer valid' }, { owner: 'sibling-reader' })).status).toBe(403);
      expect((await get('/private-entries', { authorization: 'Bearer sibling' }, { owner: 'verified-reader' })).status).toBe(403);
      expect((await get('/private-entries', { authorization: 'Bearer invalid' }, { owner: 'verified-reader' })).status).toBe(401);
      expect((await get('/private-entries', { authorization: 'Bearer valid' }, { owner: 1 })).status).toBe(400);
      expect(executedSql).toHaveLength(before);
    });
    await check('actor query requires authenticated admission', async () => {
      let actorRuns = 0;
      const actorQuery = assembled.queries.find(query => query.id === authoredActorEntryId);
      if (!actorQuery) throw new Error('Expected generated actor query.');
      await expect(executeGatewayQuery({ query: actorQuery, identity, operation: 'snapshot' }, async () => {
        actorRuns++;
      })).rejects.toThrow('requires canonical admission');
      expect(actorRuns).toBe(0);
    });
    await relational.close();
    expect(failures).toEqual([]);

    const missingOptional = { ...graph, nodes: graph.nodes.map(node => {
      if (node.kind !== 'provider' || node.interface !== 'IdentityProvider') return node;
      const { optionalAuthenticationSource: _source, optionalAuthenticationDependencies: _dependencies, ...identity } = node.config?.identity as JsonObject;
      return { ...node, config: { ...node.config, identity } };
    }) };
    await expect(emitGeneratedApplicationReactive({ graph: missingOptional,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-anonymous-missing-provider-')), entrypoint: import.meta.filename })).rejects.toThrow('authenticateOptional');

    const identityProvider = graph.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider');
    if (!identityProvider || identityProvider.kind !== 'provider') throw new Error('Expected identity provider.');
    const qualifiedIdentity = { ...graph, nodes: [...graph.nodes, {
      ...identityProvider, id: `${identityProvider.id}.qualified`,
      config: { ...identityProvider.config, qualification: { key: 'IdentityProvider@v1alpha1:primary' } },
    }] };
    await expect(emitGeneratedApplicationReactive({ graph: qualifiedIdentity,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-anonymous-qualified-provider-')),
      entrypoint: import.meta.filename })).resolves.toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'queryGateway' })]));


  }, 120_000);

  it('admits only authored GET aliases through provider authentication on an internal receiver', async () => {
    const application = app('internal-get-admission', { namespace: 'internal-get-admission' });
    application.provide(IdentityProvider, IdentityProvider.deterministic({
      mode: 'starter', application: 'internal-get-admission', subject: 'reader',
      audience: ['internal-get-admission'], catalogRevision: 'catalog-v1', authorityRevision: 'authority-v1',
    }));
    const entries = pgTable('internal_get_entries', { id: text('id').primaryKey() });
    const Database = application.database.postgres('entries', { schema: { entries } });
    const Entry = application.model(entries, { name: 'Entry', database: Database });
    const Entries = Entry.query({
      input: type({}), output: Entry.schema.select.array(), database: Database, authorize: () => true,
    }, function listEntries(_input, context) { return context.select(Entry).orderBy(entry => entry.id.asc()); });
    application.http('entries').get('list', '/entries', Entries);
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected GET application graph.');
    const artifacts = await emitGeneratedApplicationReactive({
      graph, outDir: await mkdtemp(join(tmpdir(), 'archimancy-internal-get-admission-')),
      entrypoint: import.meta.filename,
    });
    const artifact = artifacts.find(candidate => candidate.kind === 'queryGateway');
    if (!artifact) throw new Error('Expected inferred internal query receiver.');
    expect(graph.nodes.find(node => node.id === artifact.nodeId)).toMatchObject({ visibility: 'internal' });
    const generated = await readFile(join(dirname(artifact.sourcePath), 'gateway.generated.ts'), 'utf8');
    const admissionSource = generated.slice(generated.indexOf('async function admitRequest('), generated.indexOf('const gateway = queries.length'));
    // Execute the emitted boundary, replacing only the external identity provider.
    // The actual packed Ory/PostgreSQL campaign separately proves provider wiring.
    // static-import-exception: Execute the emitted admission function with this test's controlled identity provider.
    const boundary = await import(`data:text/javascript;base64,${Buffer.from(`
      let calls = 0;
      async function authenticateRequest(request) {
        calls++;
        if (request.headers.get('authorization') !== 'Bearer allowed') throw new Error('Unauthenticated');
        return { principal: { id: 'reader' } };
      }
      ${admissionSource}
      export { admitQuery };
      export function providerCalls() { return calls; }
    `).toString('base64')}`);
    const query = graph.nodes.find(node => node.kind === 'query');
    if (query?.kind !== 'query') throw new Error('Expected GET query.');
    const binding = { id: query.publicId ?? `${query.name}.${query.version}` };
    const request = (path: string, method = 'GET', authenticated = true) => new Request(`http://receiver${path}`, {
      method, headers: authenticated ? { authorization: 'Bearer allowed' } : {},
    });
    await expect(boundary.admitQuery(request('/entries?input={}'), binding, {})).resolves.toEqual({ principal: { id: 'reader' } });
    await expect(boundary.admitQuery(request('/entries?input={}', 'GET', false), binding, {})).rejects.toThrow('Unauthenticated');
    expect(boundary.providerCalls()).toBe(2);
    for (const [path, method, id] of [
      ['/entries', 'POST', binding.id],
      ['/entries', 'GET', 'unrelated.private.query'],
      ['/entries/extra', 'GET', binding.id],
      [`/queries/${binding.id}/snapshot`, 'POST', binding.id],
      [`/queries/${binding.id}/snapshot`, 'GET', binding.id],
    ] as const) {
      await expect(boundary.admitQuery(request(path, method), { id }, {})).rejects.toThrow('requires signed workload admission');
    }
    expect(boundary.providerCalls()).toBe(2);
  }, 120_000);

  it('carries every lazily imported chunk of a wide processor in its image closure', async () => {
    const lazyDir = await mkdtemp(join(tmpdir(), 'archimancy-wide-lazy-'));
    // Forty lazily imported modules, each its own shared chunk.
    const lazy = await Promise.all(Array.from({ length: 40 }, async (_, index) => {
      const path = join(await realpath(lazyDir), `lazy-${index}.mjs`);
      await writeFile(path, `export const value = ${index};\n`);
      return path;
    }));
    const graph = reactiveGraph([
      {
        id: 'stream.posts.published.v1',
        kind: 'stream',
        name: 'posts.published',
        version: 'v1',
        stability: 'stable',
        payload: schema({
          type: 'object',
          properties: { postId: { type: 'string' }, authorId: { type: 'string' } },
          required: ['postId', 'authorId'],
        }),
        authority: 'postgres-outbox',
        delivery: 'at-least-once',
        replay: 'supported',
        retention: { maxAgeSeconds: 86_400 },
        partitioning: 'declared',
        compatibility: 'versioned-schema',
        authorization: 'application-defined',
        database,
        partitionSource: '(event) => event.authorId',
        authorizationSource: '() => true',
      },
      {
        id: 'streamProcessor.bulk-index-posts',
        kind: 'streamProcessor',
        name: 'bulk-index-posts',
        stability: 'stable',
        source: { nodeId: 'stream.posts.published.v1' },
        database,
        handlerSource: `async function bulkIndexPosts(batch) { globalThis.__batch = (await Promise.all([${lazy.map(path => `import(${JSON.stringify(path)})`).join(', ')}])).length; }`,
        delivery: 'at-least-once',
        invocation: 'batch',
        idempotency: 'frozen-batch-id',
        batch: {
          maxItems: 500,
          maxBytes: 4 * 1_024 * 1_024,
          maxWaitMs: 1_000,
          ordering: 'partition',
          acknowledgement: 'wholeBatch',
          membership: 'durableFrozenManifest',
        },
        checkpoint: 'postgres',
        failure: 'pause',
        retry: {
          mode: 'boundedExponentialBackoff',
          maxAttempts: 5,
          initialDelayMs: 100,
          maxDelayMs: 5_000,
          factor: 2,
        },
        deployment: {
          image: 'node:22-alpine',
          replicas: 1,
          concurrency: 8,
          maxAckPending: 4_000,
          healthPort: 8_080,
          gracefulShutdownSeconds: 30,
          resources: {},
          scaling: { mode: 'fixed' },
          disruption: { maxUnavailable: 1 },
        },
        budgets: { timeoutMs: 30_000, maxInputBytes: 4 * 1_024 * 1_024 },
      },
      {
        id: 'provider.observability',
        kind: 'provider',
        name: 'Observability',
        stability: 'stable',
        interface: 'Observability',
        implementation: 'local-otel',
      },
    ] as unknown as ApplicationGraphNode[]);
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-wide-lazy-out-'));
    const [artifact] = await emitGeneratedApplicationReactive({ graph, outDir, entrypoint: import.meta.filename });
    expect(artifact).toMatchObject({ kind: 'streamProcessorWorker', name: 'reactive-test-bulk-index-posts' });
    // Shared chunks live under a content-addressed subdirectory of shared/.
    const chunks = (await readdir(join(outDir, 'shared'), { recursive: true })).filter(name => name.endsWith('.mjs'));
    expect(chunks.length).toBeGreaterThanOrEqual(40);
    const modules = artifact?.container.executionFiles?.files.filter(file => file.kind === 'module').map(file => file.path) ?? [];
    expect(modules.sort()).toEqual(chunks.map(name => `shared/${name}`).sort());
  });

  it('emits a frozen whole-batch processor runtime instead of event-by-event delivery', async () => {
    const graph = reactiveGraph([
      {
        id: 'stream.posts.published.v1',
        kind: 'stream',
        name: 'posts.published',
        version: 'v1',
        stability: 'stable',
        payload: schema({
          type: 'object',
          properties: { postId: { type: 'string' }, authorId: { type: 'string' } },
          required: ['postId', 'authorId'],
        }),
        authority: 'postgres-outbox',
        delivery: 'at-least-once',
        replay: 'supported',
        retention: { maxAgeSeconds: 86_400 },
        partitioning: 'declared',
        compatibility: 'versioned-schema',
        authorization: 'application-defined',
        database,
        partitionSource: '(event) => event.authorId',
        authorizationSource: '() => true',
      },
      {
        id: 'streamProcessor.bulk-index-posts',
        kind: 'streamProcessor',
        name: 'bulk-index-posts',
        stability: 'stable',
        source: { nodeId: 'stream.posts.published.v1' },
        database,
        handlerSource: 'async function bulkIndexPosts(batch) { globalThis.__batch = batch.id; }',
        delivery: 'at-least-once',
        invocation: 'batch',
        idempotency: 'frozen-batch-id',
        batch: {
          maxItems: 500,
          maxBytes: 4 * 1_024 * 1_024,
          maxWaitMs: 1_000,
          ordering: 'partition',
          acknowledgement: 'wholeBatch',
          membership: 'durableFrozenManifest',
        },
        checkpoint: 'postgres',
        failure: 'pause',
        retry: {
          mode: 'boundedExponentialBackoff',
          maxAttempts: 5,
          initialDelayMs: 100,
          maxDelayMs: 5_000,
          factor: 2,
        },
        deployment: {
          image: 'node:22-alpine',
          replicas: 1,
          concurrency: 8,
          maxAckPending: 4_000,
          healthPort: 8_080,
          gracefulShutdownSeconds: 30,
          resources: {},
          scaling: { mode: 'fixed' },
          disruption: { maxUnavailable: 1 },
        },
        budgets: { timeoutMs: 30_000, maxInputBytes: 4 * 1_024 * 1_024 },
      },
      {
        id: 'provider.observability',
        kind: 'provider',
        name: 'Observability',
        stability: 'stable',
        interface: 'Observability',
        implementation: 'local-otel',
      },
    ] as unknown as ApplicationGraphNode[]);
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-batch-processor-'));
    const [artifact] = await emitGeneratedApplicationReactive({
      graph,
      outDir,
      entrypoint: import.meta.filename,
    });

    expect(artifact).toMatchObject({
      kind: 'streamProcessorWorker',
      name: 'reactive-test-bulk-index-posts',
    });
    const generated = await readFile(
      join(dirname(artifact?.sourcePath ?? ''), 'stream-processor.generated.ts'),
      'utf8',
    );
    expect(generated).toContain('runApplicationStreamBatchProcessor');
    expect(generated).toContain('concurrency: processorConcurrency');
    expect(generated).toContain('maxItems: 500');
    expect(generated).toContain('maxBytes: 4194304');
    expect(generated).toContain('createAdaptiveIdlePoller({ minMs: 1000, maxMs: Math.max(10_000, 1000) })');
    // The idle wait is capped by a fraction of the lease TTL so an idle leader still renews its lease.
    expect(generated).toContain('Math.min(streamPoller.recordIdle(), Math.max(200, Math.floor(processorLeaseTtlMs / 3)))');
    expect(generated).toContain('await streamPoller.wait(idleDelay, loopController.signal)');
    expect(generated).toContain('const createSource = () => createPostgresApplicationStream');
    expect(generated).toContain('await source.close().catch(() => undefined)');
    expect(generated).toContain('lastSuccessfulCycleAt');
    expect(generated).toContain('async function processorAdmission');
    expect(generated).toContain('async function processorAdmissionUnchecked');
    expect(generated).toContain('admit: processorAdmission');
    expect(generated).toContain('createApplicationAdmissionObservationV1');
    expect(generated).toContain('applicationAdmissionRejectionCodeV1');
    expect(generated).toContain("event: 'archimancy-processor-admission'");
    expect(generated).toContain('processorAdmissionObservationAt < 30_000');
    expect(generated).toContain("boundary: 'delivery'");
    expect(generated).toContain('startApplicationOpenTelemetryRuntime');
    expect(generated).toContain('installApplicationTelemetryRuntimeResolver');
    expect(generated).toContain('service: "stream-processor:bulk-index-posts"');
    expect(generated).toContain('closeApplicationTelemetryRuntime()');
    expect(generated).toContain("transport: 'broker'");
    expect(generated).not.toMatch(
      /archimancy-processor-admission[^\n]*(?:envelope|payload|principal|trustedContext|message)/u,
    );
    expect(generated).toContain("transport: 'broker'");
    expect(generated).toContain(
      'processorOperationAuthority.admitExecutionPrincipal',
    );
    expect(generated).toContain(
      'Object.freeze({ id: workloadIdentity.id, identity: workloadIdentity, grantIds: Object.freeze([]) })',
    );
    expect(generated).toContain(
      'const trustedContextDigest = envelope.contextDigest ?? envelope.principal?.trustedContextDigest',
    );
    expect(generated).toContain('return Object.freeze({ ...context });');
    expect(generated).not.toContain("'batch:' + sourceId");
    expect(generated).not.toContain('runApplicationStreamProcessor({');
  });

  it('hydrates an extracted external provider operation from its portable runtime contract', async () => {
    const graph = reactiveGraph([
      {
        id: 'provider.acquisition-provider.v1alpha1.primary',
        kind: 'provider',
        name: 'AcquisitionProvider',
        stability: 'stable',
        interface: 'AcquisitionProvider',
        implementation: 'fixture',
        config: {
          callableRuntime: {
            kind: 'runtime',
            runtime: {
              env: { ACQUISITION_SOURCE: 'fixture' },
              secretEnv: {
                ACQUISITION_TOKEN: {
                  secret: {
                    apiVersion: 'v1',
                    kind: 'Secret',
                    name: 'acquisition-token',
                    namespace: 'catalog',
                  },
                  key: 'token',
                },
              },
            },
          },
        },
      },
      {
        id: 'stream.items.requested.v1',
        kind: 'stream',
        name: 'items.requested',
        version: 'v1',
        stability: 'stable',
        payload: schema({
          type: 'object',
          properties: { id: { type: 'string' } },
          required: ['id'],
        }),
        authority: 'postgres-outbox',
        delivery: 'at-least-once',
        replay: 'supported',
        retention: { maxAgeSeconds: 86_400 },
        partitioning: 'declared',
        compatibility: 'versioned-schema',
        authorization: 'application-defined',
        database,
        partitionSource: '(event) => event.id',
        authorizationSource: '() => true',
      },
      {
        id: 'streamProcessor.acquire-item',
        kind: 'streamProcessor',
        name: 'acquire-item',
        stability: 'stable',
        source: { nodeId: 'stream.items.requested.v1' },
        database,
        handlerSource: 'async event => acquire(event)',
        providerBindings: [{
          identifier: 'acquire',
          provider: {
            interface: 'AcquisitionProvider',
            nodeId: 'provider.acquisition-provider.v1alpha1.primary',
          },
          operation: {
            member: 'acquire',
            runtime: {
              module: '@archimancy/notifications/runtime',
              export: 'deliverApplicationNotification',
              access: {
                kind: 'provider',
                operations: ['connection.use', 'network.connect'],
              },
            },
          },
        }],
        delivery: 'at-least-once',
        invocation: 'event',
        idempotency: 'source-event-id',
        checkpoint: 'postgres',
        failure: 'deadLetter',
        retry: {
          mode: 'boundedExponentialBackoff',
          maxAttempts: 5,
          initialDelayMs: 100,
          maxDelayMs: 5_000,
          factor: 2,
        },
        deployment: {
          image: 'node:22-alpine',
          replicas: 1,
          concurrency: 1,
          maxAckPending: 64,
          healthPort: 8_080,
          gracefulShutdownSeconds: 30,
          resources: {},
          scaling: { mode: 'fixed' },
          disruption: { maxUnavailable: 1 },
        },
        budgets: { timeoutMs: 30_000, maxInputBytes: 256_000 },
      },
    ] as unknown as ApplicationGraphNode[]);
    const [artifact] = await emitGeneratedApplicationReactive({
      graph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-callable-provider-')),
      entrypoint: import.meta.filename,
    });
    const directory = dirname(artifact?.sourcePath ?? '');
    const generated = await readFile(
      join(directory, 'stream-processor.generated.ts'),
      'utf8',
    );
    const callback = await readFile(
      join(directory, 'handle.generated.ts'),
      'utf8',
    );

    expect(generated).toMatch(
      /import \{ deliverApplicationNotification as providerOperation_[a-f0-9]{12} \} from "@archimancy\/notifications\/runtime";/u,
    );
    expect(generated).toMatch(
      /const functionNativeLeafBindings = Object\.freeze\(\{ "acquire": instrumentApplicationProviderOperation\(/u,
    );
    expect(generated).toContain('"interface":"AcquisitionProvider"');
    expect(generated).toContain('"member":"acquire"');
    expect(generated).toContain(
      'const invokeHandler = invokeAuthoredHandler;',
    );
    expect(callback).toContain(
      'const acquire = __archimancyBindings["acquire"]',
    );
    expect(artifact?.resources.find((resource) => resource.kind === 'Deployment')).toMatchObject({
      spec: {
        template: {
          spec: {
            containers: [expect.objectContaining({
              env: expect.arrayContaining([
                { name: 'ACQUISITION_SOURCE', value: 'fixture' },
                {
                  name: 'ACQUISITION_TOKEN',
                  valueFrom: {
                    secretKeyRef: {
                      name: 'acquisition-token',
                      key: 'token',
                    },
                  },
                },
              ]),
            })],
          },
        },
      },
    });
  }, 120_000);

  it('emits pinned PostgreSQL catalog filtering and a pure where predicate', async () => {
    const source = {
      id: 'stream.posts.published.v1', kind: 'stream', name: 'posts.published', version: 'v1', stability: 'stable',
      payload: schema({ type: 'object', required: ['postId'], properties: { postId: { type: 'string' } } }),
      authority: 'postgres-outbox', delivery: 'at-least-once', replay: 'supported', retention: { maxAgeSeconds: 86_400 },
      partitioning: 'declared', compatibility: 'versioned-schema', authorization: 'application-defined', database,
      partitionSource: '(event) => event.postId', authorizationSource: '() => false',
    } as const;
    const selection = {
      ...source,
      id: 'stream.catalog.posts.v1', name: 'catalog.posts',
      payload: schema({ type: 'object', required: ['id', 'contract', 'source', 'occurredAt', 'recordedAt', 'detail'], properties: {
        id: { type: 'string' }, contract: { type: 'object' }, source: { type: 'object' }, occurredAt: { type: 'string' }, recordedAt: { type: 'string' }, detail: { type: 'object' },
      } }),
      catalog: {
        revision: 'catalog-v1', selection: 'of', lowering: 'postgres-native-filter',
        sources: [{ stream: { nodeId: source.id }, contract: { id: 'posts.published.v1', name: 'posts.published', version: 'v1' }, producer: { kind: 'event', id: 'posts.published.v1' } }],
        predicateSource: '(event) => event.contract.id === "posts.published.v1"',
      },
    } as const;
    const processor = {
      id: 'streamProcessor.audit-catalog', kind: 'streamProcessor', name: 'audit-catalog', stability: 'stable', source: { nodeId: selection.id }, database,
      handlerSource: 'async function auditCatalog(event) { globalThis.__catalogEvent = event.contract.id; }', delivery: 'at-least-once', invocation: 'event', idempotency: 'source-event-id', checkpoint: 'postgres', failure: 'pause',
      retry: { mode: 'boundedExponentialBackoff', maxAttempts: 5, initialDelayMs: 100, maxDelayMs: 5_000, factor: 2 },
      deployment: { image: 'node:22-alpine', replicas: 1, concurrency: 1, maxAckPending: 100, healthPort: 8_080, gracefulShutdownSeconds: 30, resources: {}, scaling: { mode: 'fixed' }, disruption: { maxUnavailable: 1 } },
      budgets: { timeoutMs: 30_000, maxInputBytes: 1_048_576 },
    } as const;
    const graph = reactiveGraph([source, selection, processor] as unknown as ApplicationGraphNode[]);
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-event-catalog-'));
    const [artifact] = await emitGeneratedApplicationReactive({ graph, outDir, entrypoint: import.meta.filename });
    const generated = await readFile(join(dirname(artifact?.sourcePath ?? ''), 'stream-processor.generated.ts'), 'utf8');

    expect(generated).toContain("from './catalog-predicate.generated.js'");
    expect(generated).toContain('createPostgresApplicationCatalogStream as createPostgresApplicationStream');
    expect(generated).toContain("revision: \"catalog-v1\"");
    expect(generated).toContain("id: \"posts.published.v1\"");
    expect(generated).toContain('predicate: catalogPredicate');
    expect(await readFile(join(dirname(artifact?.sourcePath ?? ''), 'catalog-predicate.generated.ts'), 'utf8')).toContain('posts.published.v1');
  }, 120_000);

  it('fails closed when a captured provider operation has no portable worker runtime', async () => {
    const graph = reactiveGraph([
      {
        id: 'provider.acquisition-provider.v1alpha1.primary',
        kind: 'provider',
        name: 'AcquisitionProvider',
        stability: 'stable',
        interface: 'AcquisitionProvider',
        implementation: 'fixture',
        config: {},
      },
      {
        id: 'stream.items.requested.v1',
        kind: 'stream',
        name: 'items.requested',
        version: 'v1',
        stability: 'stable',
        payload: schema({ type: 'object' }),
        authority: 'postgres-outbox',
        delivery: 'at-least-once',
        replay: 'supported',
        retention: { maxAgeSeconds: 86_400 },
        partitioning: 'declared',
        compatibility: 'versioned-schema',
        authorization: 'application-defined',
        database,
        partitionSource: '() => "all"',
        authorizationSource: '() => true',
      },
      {
        id: 'streamProcessor.acquire-item',
        kind: 'streamProcessor',
        name: 'acquire-item',
        stability: 'stable',
        source: { nodeId: 'stream.items.requested.v1' },
        database,
        handlerSource: 'async event => acquisition.acquire(event)',
        providerBindings: [{
          identifier: 'acquisition.acquire',
          provider: {
            interface: 'AcquisitionProvider',
            nodeId: 'provider.acquisition-provider.v1alpha1.primary',
          },
          operation: { member: 'acquire' },
        }],
        delivery: 'at-least-once',
        invocation: 'event',
        idempotency: 'source-event-id',
        checkpoint: 'postgres',
        failure: 'pause',
        retry: {
          mode: 'boundedExponentialBackoff',
          maxAttempts: 1,
          initialDelayMs: 100,
          maxDelayMs: 100,
          factor: 2,
        },
        deployment: {
          image: 'node:22-alpine',
          replicas: 1,
          concurrency: 1,
          maxAckPending: 1,
          healthPort: 8_080,
          gracefulShutdownSeconds: 30,
          resources: {},
          scaling: { mode: 'fixed' },
          disruption: { maxUnavailable: 1 },
        },
        budgets: { timeoutMs: 30_000, maxInputBytes: 256_000 },
      },
    ] as unknown as ApplicationGraphNode[]);

    await expect(
      emitGeneratedApplicationReactive({
        graph,
        outDir: await mkdtemp(join(tmpdir(), 'archimancy-callable-provider-missing-runtime-')),
        entrypoint: import.meta.filename,
      }),
    ).rejects.toThrow(/has no portable generated-worker runtime/);
  });

  it('hydrates the maintained scoped notification status callable from its admitted model leaf', async () => {
    const sourceRecords = pgTable('notification_status_sources', {
      id: text('id').primaryKey(),
      revision: text('revision').notNull(),
    });
    const notificationRecords = pgTable('notification_status_records', {
      id: text('id').primaryKey(),
      revision: text('revision').notNull(),
    });
    const application = app('notification-status-callable');
    const relational = application.database.postgres('main', {
      schema: { sourceRecords, notificationRecords },
    });
    const SourceRecord = application.model(sourceRecords, {
      name: 'NotificationStatusSource',
      database: relational,
    });
    const NotificationRecord = application.model(notificationRecords, {
      name: 'NotificationStatusRecord',
      database: relational,
    });
    async function readNotificationStatus(id: string) {
      return NotificationRecord.find({ where: { id }, limit: 1 });
    }
    bindApplicationCallableDependencies(readNotificationStatus, [
      {
        identifier: 'NotificationRequest.find',
        value: NotificationRecord.find,
      },
    ], { id: 'notifications.status.v1' });
    SourceRecord.on.create({
      processor: { replicas: 1, concurrency: 1 },
      __generatedCalls: [readNotificationStatus],
      __generatedBindings: {
        readNotificationStatus,
      },
    }, async function inspectNotificationStatus(created) {
      await readNotificationStatus(created.identity);
    });
    const graph = applicationGraphFor(application.composition);
    expect(graph).toBeDefined();
    const [artifact] = await emitGeneratedApplicationReactive({
      // typecast: the preceding assertion narrows this graph for humans; the compiler fixture needs the non-optional contract.
      graph: graph as ApplicationGraph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-notification-status-')),
      entrypoint: import.meta.filename,
    });
    const generated = await readFile(
      join(dirname(artifact?.sourcePath ?? ''), 'stream-processor.generated.ts'),
      'utf8',
    );

    expect(generated).toContain(
      "import { createApplicationNotificationStatusCallable } from '@archimancy/notifications/status-runtime';",
    );
    expect(generated).toContain(
      'createApplicationNotificationStatusCallable(functionNativeLeafBindings)',
    );
    expect(generated).toContain(
      '"NotificationRequest": Object.freeze({ ...({ "find":',
    );
    expect(generated).not.toContain('createApplicationNotificationRequestCallable');
  });

  it('hydrates an inferred object-store handle inside a managed stream processor', async () => {
    const graph = reactiveGraph([
      {
        id: 'provider.object-storage',
        kind: 'provider',
        name: 'ObjectStorage',
        stability: 'stable',
        interface: 'ObjectStorage',
        implementation: 's3',
        config: {
          objectStorage: {
            kind: 's3',
            bucket: 'catalog-objects',
            region: 'us-east-1',
            endpoint: 'http://objects.catalog.svc:8333',
            forcePathStyle: true,
            enabled: true,
            credentialsSecret: {
              name: 'catalog-objects',
              namespace: 'catalog',
            },
          },
        },
      },
      {
        id: 'objectStore.artifacts',
        kind: 'objectStore',
        name: 'artifacts',
        stability: 'stable',
        provider: {
          interface: 'ObjectStorage',
          nodeId: 'provider.object-storage',
        },
        objectMode: 'immutable',
        maxObjectBytes: 1_000,
        contentTypes: ['text/plain'],
        browserAccess: {
          upload: 'none',
          download: 'none',
          downloadAccess: 'owner',
          ttlSeconds: 300,
        },
        integrity: 'sha256',
        credentials: 'server-only',
        deletion: 'explicit',
      },
      {
        id: 'stream.documents.published.v1',
        kind: 'stream',
        name: 'documents.published',
        version: 'v1',
        stability: 'stable',
        payload: schema({
          type: 'object',
          properties: { documentId: { type: 'string' } },
          required: ['documentId'],
        }),
        authority: 'postgres-outbox',
        delivery: 'at-least-once',
        replay: 'supported',
        retention: { maxAgeSeconds: 86_400 },
        partitioning: 'declared',
        compatibility: 'versioned-schema',
        authorization: 'application-defined',
        database,
        partitionSource: '(event) => event.documentId',
        authorizationSource: '() => false',
      },
      {
        id: 'streamProcessor.publish-document',
        kind: 'streamProcessor',
        name: 'publish-document',
        stability: 'stable',
        source: { nodeId: 'stream.documents.published.v1' },
        database,
        handlerSource: 'async event => ArtifactObjects.put({ key: event.documentId, body: "published", contentType: "text/plain" })',
        providerBindings: [{
          identifier: 'ArtifactObjects',
          provider: {
            interface: 'ObjectStorage',
            nodeId: 'provider.object-storage',
          },
          placement: 'objectStore',
          objectStore: { nodeId: 'objectStore.artifacts' },
        }],
        delivery: 'at-least-once',
        invocation: 'event',
        idempotency: 'source-event-id',
        checkpoint: 'postgres',
        failure: 'deadLetter',
        retry: {
          mode: 'boundedExponentialBackoff',
          maxAttempts: 5,
          initialDelayMs: 100,
          maxDelayMs: 5_000,
          factor: 2,
        },
        deployment: {
          image: 'node:22-alpine',
          replicas: 1,
          concurrency: 1,
          maxAckPending: 64,
          healthPort: 8_080,
          gracefulShutdownSeconds: 30,
          resources: {},
          scaling: { mode: 'fixed' },
          disruption: { maxUnavailable: 1 },
        },
        budgets: { timeoutMs: 30_000, maxInputBytes: 256_000 },
      },
    ] as unknown as ApplicationGraphNode[]);
    const [artifact] = await emitGeneratedApplicationReactive({
      graph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-object-store-processor-')),
      entrypoint: import.meta.filename,
    });
    const generated = await readFile(
      join(dirname(artifact?.sourcePath ?? ''), 'stream-processor.generated.ts'),
      'utf8',
    );
    const resources = JSON.stringify(artifact?.resources);

    expect(generated).toContain('installApplicationObjectStorageRuntimeResolver');
    expect(generated).toContain('createS3ApplicationObjectStorageRuntime');
    expect(generated).toContain('"ArtifactObjects": createApplicationObjectStoreRuntimeHandle({"name":"artifacts"');
    expect(generated).toContain('objectStorageRuntimes.get(binding.name)');
    expect(resources).toContain('ARCHIMANCY_OBJECT_STORAGE_BUCKET');
    expect(resources).toContain('catalog-objects');
    expect(resources).toContain('ARCHIMANCY_OBJECT_STORAGE_ENDPOINT');
    expect(resources).toContain('http://objects.catalog.svc:8333');
    expect(resources).toContain('AWS_ACCESS_KEY_ID');
    expect(resources).toContain('AWS_SECRET_ACCESS_KEY');
  }, 120_000);

  it('lowers inferred Model.edit dependencies into the durable command kernel', async () => {
    const modelRuntime = (name: string, tableName: string) => ({
      name,
      tableName,
      provider: 'postgres',
      database: 'catalog',
      clusterName: 'catalog',
      secretName: 'catalog-app',
      secretKey: 'uri',
      secretNamespace: 'catalog',
      connectionEnvName: 'ARCHIMANCY_DATABASE_CATALOG_URL',
      constraints: [],
      indexes: [],
      retention: { mode: 'retain' },
      storageShape: 'native-relational',
      nativeRelational: {
        identity: { property: 'id', column: 'id' },
        columns: [
          { property: 'id', column: 'id' },
          { property: 'state', column: 'state' },
          { property: 'revision', column: 'revision' },
        ],
        revision: { property: 'revision', column: 'revision' },
      },
    });
    const nodes = [
      ...(['created', 'updated', 'deleted'] as const).map((kind) => ({
        id: `event.models.Post.${kind}.v1`, kind: 'event', name: `models.Post.${kind}.v1`, stability: 'stable',
        contract: { name: `models.Post.${kind}`, version: 'v1', payload: schema({ type: 'object' }) },
      })),
      {
        id: 'provider.application-host',
        kind: 'provider',
        name: 'application-host',
        stability: 'stable',
        interface: 'ApplicationHost',
        implementation: 'managed-application-host',
        config: { host: { name: 'reactive-test-app', namespace: 'catalog', port: 3_000 } },
      },
      {
        id: 'actor.workspace.v1',
        kind: 'actor',
        name: 'workspace.v1',
        stability: 'experimental',
        definition: {
          id: 'workspace.v1',
          key: schema({ type: 'string' }),
          state: schema({ type: 'object', properties: { count: { type: 'number' } }, required: ['count'] }),
          stateVersion: 1,
          migrationDigest: 'sha256:none',
          migrations: [],
          protocol: [{
            name: 'observe',
            kind: 'message',
            input: schema({ type: 'object', properties: { postId: { type: 'string' } }, required: ['postId'] }),
          }],
          requirements: {
            durableState: true,
            serializedTurns: true,
            transactionalOutbox: true,
            durableAlarms: false,
            realtimeConnections: false,
            connectionLeases: false,
            realtimeMessages: false,
            realtimeBroadcast: false,
          },
        },
        runtime: { interface: 'ActorRuntime', nodeId: 'provider.actor-runtime' },
        handlers: [],
        semantics: { serialization: 'fullTurnPerIdentity', admission: 'idempotentReceipt', references: 'inertAddress' },
      },
      {
        id: 'model.post',
        kind: 'model',
        name: 'Post',
        stability: 'stable',
        runtime: modelRuntime('Post', 'posts'),
      },
      {
        id: 'model.account',
        kind: 'model',
        name: 'Account',
        stability: 'stable',
        runtime: modelRuntime('Account', 'accounts'),
      },
      {
        id: 'model.subscription',
        kind: 'model',
        name: 'Subscription',
        stability: 'stable',
        runtime: modelRuntime('Subscription', 'subscriptions'),
      },
      {
        id: 'event.posts.changed.v1',
        kind: 'event',
        name: 'posts.changed.v1',
        stability: 'stable',
        contract: {
          name: 'posts.changed',
          version: 'v1',
          payload: schema({
            type: 'object',
            properties: { postId: { type: 'string' } },
            required: ['postId'],
          }),
        },
      },
      {
        id: 'query.posts.pending.v1',
        kind: 'query',
        name: 'posts.pending',
        version: 'v1',
        stability: 'stable',
        input: schema({ type: 'object', properties: {}, required: [] }),
        output: schema({
          type: 'array',
          items: {
            type: 'object',
            properties: { id: { type: 'string' } },
            required: ['id'],
          },
        }),
        reads: [{ model: { nodeId: 'model.post' }, relationship: 'set' }],
        authorization: 'application-defined',
        trustedContext: [],
        budgets: { timeoutMs: 1_000, maxResultBytes: 10_000, maxRows: 100 },
        snapshotResume: 'resumableInvalidation',
        incremental: 'invalidation-requery',
        cursor: 'opaque-query-version-context-scoped',
        database,
        authorizationSource: '() => true',
        handlerSource: 'async () => []',
      },
      {
        id: 'stream.posts.requested.v1',
        kind: 'stream',
        name: 'posts.requested',
        version: 'v1',
        stability: 'stable',
        payload: schema({
          type: 'object',
          properties: { postId: { type: 'string' } },
          required: ['postId'],
        }),
        authority: 'postgres-outbox',
        delivery: 'at-least-once',
        replay: 'supported',
        retention: { maxAgeSeconds: 3_600 },
        partitioning: 'declared',
        compatibility: 'versioned-schema',
        authorization: 'application-defined',
        database,
        partitionSource: 'event => event.postId',
        authorizationSource: '() => false',
      },
      {
        id: 'streamProcessor.publish-post',
        kind: 'streamProcessor',
        name: 'publish-post',
        stability: 'stable',
        source: { nodeId: 'stream.posts.requested.v1' },
        database,
        handlerSource: 'async event => Post.edit(event.postId, async post => { const account = await Account.require(post.accountId); await post.update({ state: account.value.state }); await PendingPosts({}); await Workspace.observe.send(event.postId, { postId: event.postId }); PostChanged.emit({ postId: event.postId }); })',
        functionNativeTransaction: {
          primaryModel: { nodeId: 'model.post' },
          models: [
            { nodeId: 'model.account' },
            { nodeId: 'model.post' },
            { nodeId: 'model.subscription' },
          ],
          modelBindings: [
            { identifier: 'Account.require', model: { nodeId: 'model.account' }, access: 'read' },
            { identifier: 'Billing.Subscription', model: { nodeId: 'model.subscription' }, access: 'read' },
            { identifier: 'Post.edit', model: { nodeId: 'model.post' }, access: 'write' },
          ],
          eventBindings: [
            { identifier: 'PostChanged.emit', event: { nodeId: 'event.posts.changed.v1' } },
          ],
          outbox: [{ nodeId: 'event.posts.changed.v1' }],
          idempotency: 'source-event-id',
        },
        queryBindings: [
          {
            identifier: 'PendingPosts',
            query: { nodeId: 'query.posts.pending.v1' },
          },
        ],
        actorBindings: [{
          identifier: 'Workspace.observe.send',
          actor: { nodeId: 'actor.workspace.v1' },
          member: 'observe',
          memberKind: 'message',
        }],
        delivery: 'at-least-once',
        invocation: 'event',
        idempotency: 'source-event-id',
        checkpoint: 'postgres',
        failure: 'pause',
        retry: {
          mode: 'boundedExponentialBackoff',
          maxAttempts: 5,
          initialDelayMs: 100,
          maxDelayMs: 5_000,
          factor: 2,
        },
        deployment: {
          image: 'node:22-alpine',
          replicas: 1,
          concurrency: 1,
          maxAckPending: 64,
          healthPort: 8_080,
          gracefulShutdownSeconds: 30,
          resources: {},
          scaling: { mode: 'fixed' },
          disruption: { maxUnavailable: 1 },
        },
        budgets: { timeoutMs: 30_000, maxInputBytes: 256_000 },
      },
      {
        id: 'provider.observability',
        kind: 'provider',
        name: 'Observability',
        stability: 'stable',
        interface: 'Observability',
        implementation: 'local-otel',
      },
    ] as unknown as ApplicationGraphNode[];
    const [artifact] = await emitGeneratedApplicationReactive({
      graph: reactiveGraph(nodes),
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-function-native-model-')),
      entrypoint: import.meta.filename,
    });
    const generated = await readFile(
      join(dirname(artifact?.sourcePath ?? ''), 'stream-processor.generated.ts'),
      'utf8',
    );

    expect(generated).toContain(
      "from '@archimancy/archimancy/stream-worker-runtime'",
    );
    expect(generated).toContain('functionNativePostgresModelTransactionRuntime');
    expect(generated).toContain('function functionNativeDelivery(input, context)');
    expect(generated).toContain('const delivery = functionNativeDelivery(input, context)');
    expect(generated).toContain('input: applicationStreamSubmittedInput(context)');
    expect(generated).toContain('functionNativeRuntime(input, context)');
    // Lifecycle events with no consumer in the graph are declared but not emitted (consumedOnly).
    expect(generated).toContain('lifecycleEvents:');
    expect(generated).toContain('consumedOnly');
    expect(generated).not.toContain('models.Post.updated.v1');
    expect(generated).not.toContain('models.Post.deleted.v1');
    expect(generated).toContain('withApplicationNativeModelTransactionRuntime');
    expect(generated).toContain('functionNativeModelHandle');
    expect(generated).toContain(
      'currentFunctionNativePostgresDatabase, currentFunctionNativePostgresTransaction, editApplicationNativeModelObject',
    );
    expect(generated).toContain('activeTransaction ?? databaseUrl');
    expect(generated).toContain('delivery.context');
    expect(generated).toContain('createApplicationFunctionNativeEventHandle');
    expect(generated).toContain('currentFunctionNativePostgresDatabase()');
    expect(generated).toContain('invokeApplicationActorBinding');
    expect(generated).toContain('processorActors(authoredContext)');
    expect(generated).toContain('/__archimancy/v1/internal/actors/invoke');
    expect(generated).toContain('captureApplicationTelemetryContext()');
    expect(generated).toContain('...(telemetry ? { telemetry } : {})');
    expect(generated).toContain("transport: 'event'");
    expect(generated).toContain('principal,');
    expect(generated).toContain('workloadAuthorityId:');
    expect(generated).not.toContain("id: 'processor:' + principal.executionId");
    expect(JSON.stringify(artifact?.resources)).toContain('ARCHIMANCY_ACTOR_APPLICATION_ENDPOINT');
    expect(generated).toContain(
      'const runtimeDatabase = activeDatabase ?? processorQueryDb;',
    );
    expect(generated).toContain('processorQueries(context)');
    expect(generated).toContain('"name":"Post"');
    expect(generated).toContain('"name":"Account"');
    expect(generated).toContain(
      '"Billing": Object.freeze({ ...({ "Subscription": { "aggregate": functionNativeModelHandle("Subscription")["aggregate"], "count": functionNativeModelHandle("Subscription")["count"], "delete": functionNativeModelHandle("Subscription")["delete"], "deleteMany": functionNativeModelHandle("Subscription")["deleteMany"], "edit": functionNativeModelHandle("Subscription")["edit"], "find": functionNativeModelHandle("Subscription")["find"], "findPage": functionNativeModelHandle("Subscription")["findPage"], "get": functionNativeModelHandle("Subscription")["get"], "insert": functionNativeModelHandle("Subscription")["insert"], "require": functionNativeModelHandle("Subscription")["require"] } }) })',
    );
    expect(generated).toContain(
      '"Account": Object.freeze({ ...({ "require": functionNativeModelHandle("Account")["require"] }) })',
    );
    expect(generated).toContain('"id":"posts.changed.v1"');
    expect(generated).toContain('idempotencyKey: context.idempotencyKey');
    expect(generated).toContain('outbox: functionNativeOutbox');
    expect(generated).toContain(
      'changeScopes: context.event.changeScopes',
    );
  }, 120_000);

  it('fails compilation when an awaited lifecycle operation crosses database authorities', async () => {
    const parents = pgTable('cross_authority_parents', {
      id: text('id').primaryKey(),
      revision: text('revision').notNull(),
    });
    const children = pgTable('cross_authority_children', {
      id: text('id').primaryKey(),
      parentId: text('parent_id').notNull(),
      revision: text('revision').notNull(),
    });
    const application = app('cross-authority-lifecycle', {
      namespace: 'cross-authority-lifecycle',
    });
    const primary = application.database.postgres('primary', {
      schema: { parents },
    });
    const secondary = application.database.postgres('secondary', {
      schema: { children },
    });
    const Parent = application.model(parents, {
      name: 'CrossAuthorityParent',
      database: primary,
    });
    const Child = application.model(children, {
      name: 'CrossAuthorityChild',
      database: secondary,
    });
    async function createChild(event: { readonly identity: string }) {
      await Child.create({
        id: event.identity,
        parentId: event.identity,
        revision: event.identity,
      });
    }
    bindApplicationCallableDependencies(createChild, [
      { identifier: 'Child.create', value: Child.create },
    ]);
    Parent.on.create(createChild);
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected cross-authority application graph.');

    await expect(emitGeneratedApplicationReactive({
      graph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-cross-authority-')),
      entrypoint: import.meta.filename,
    })).rejects.toThrow(
      /cannot atomically call.*source transaction uses.*while CrossAuthorityChild uses.*workflow or post-commit event handler/s,
    );
  });

  it('infers a lifecycle processor service identity from its complete static authority', async () => {
    const records = pgTable('service_identity_records', {
      id: text('id').primaryKey(),
      state: text('state').notNull(),
      revision: text('revision').notNull(),
    });
    const application = app('processor-service-authority', {
      namespace: 'processor-service-authority',
    });
    const Database = application.database.postgres('application', {
      schema: { records },
    });
    const Record = application.model(records, {
      name: 'ServiceIdentityRecord',
      database: Database,
    });
    const Worker = application.serviceIdentity('record-worker');
    async function activateRecord(created: { readonly value: { readonly id: string } }) {
      await Record.update({
        identity: created.value.id,
        patch: { state: 'active' },
      });
    }
    bindApplicationCallableDependencies(activateRecord, [
      { identifier: 'Record.update', value: Record.update },
    ]);
    Record.on.create(activateRecord);
    Worker.can(Record.update);
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected processor service-authority graph.');

    const artifacts = await emitGeneratedApplicationReactive({
      graph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-processor-service-')),
      entrypoint: import.meta.filename,
    });
    const artifact = artifacts.find((candidate) =>
      candidate.kind === 'streamProcessorWorker',
    );
    const generated = await readFile(
      join(dirname(artifact?.sourcePath ?? ''), 'stream-processor.generated.ts'),
      'utf8',
    );

    expect(generated).toContain('function processorExecutionPrincipal(context)');
    expect(generated).toContain(
      '"id":"identity:processor-service-authority:service:record-worker"',
    );
    expect(generated).toContain(
      'serviceIdentity: {"id":"identity:processor-service-authority:service:record-worker"',
    );
    expect(generated).toContain(
      "const principal = processorExecutionPrincipal(context);",
    );
    expect(generated).toContain(
      'applicationCommandPrincipalValues(principal)',
    );
    expect(generated).toContain('causalPrincipalId: causal.id');
    expect(generated).toContain('const principal = context.admission?.principal');
    expect(generated).toContain(
      'handleAuthoredEvent(input, processorAuthoredContext(context))',
    );
  }, 120_000);

  it('lowers profiled identity callbacks into isolated server modules and an installation-bound dispatcher', async () => {
    const graph = await nativeQueryFixtureGraph();
    const profiledGraph: ApplicationGraph = {
      ...graph,
      nodes: graph.nodes.map((node) => {
        if (node.kind !== 'gateway') return node;
        const {
          authenticationSource: _authenticationSource,
          authenticationDependencies: _authenticationDependencies,
          authenticationLocation: _authenticationLocation,
          authenticationUnresolved: _authenticationUnresolved,
          identityReadinessSource: _identityReadinessSource,
          identityReadinessDependencies: _identityReadinessDependencies,
          identityReadinessLocation: _identityReadinessLocation,
          identityReadinessUnresolved: _identityReadinessUnresolved,
          ...gateway
        } = node;
        return {
          ...gateway,
          authenticationProfile: {
            selector: 'schema.spec.profile',
            cases: {
              starter: {
                source:
                  'async () => ({ principal: { id: "starter" }, trustedContext: {}, authorizationVersion: "starter-v1" })',
              },
              dedicated: {
                source:
                  'async () => ({ principal: { id: "dedicated" }, trustedContext: {}, authorizationVersion: "dedicated-v1" })',
              },
            },
            default: {
              source:
                'async () => ({ principal: { id: "external" }, trustedContext: {}, authorizationVersion: "external-v1" })',
            },
          },
          identityReadinessProfile: {
            selector: 'schema.spec.profile',
            cases: {
              starter: { source: 'async () => undefined' },
              dedicated: { source: 'async () => undefined' },
            },
            default: { source: 'async () => undefined' },
          },
        };
      }),
    };
    const outDir = await mkdtemp(
      join(tmpdir(), 'archimancy-profiled-identity-gateway-'),
    );

    const artifacts = await emitGeneratedApplicationReactive({
      graph: profiledGraph,
      outDir,
      entrypoint: new URL(
        './fixtures/v06-native-query-app.ts',
        import.meta.url,
      ).pathname,
    });
    const gateway = artifacts.find((artifact) => artifact.kind === 'queryGateway');
    const artifactDir = dirname(gateway?.sourcePath ?? '');
    const deployment = gateway?.resources.find(
      (resource) => resource.kind === 'Deployment',
    );
    const authenticationDispatcher = await readFile(
      join(artifactDir, 'authentication.generated.ts'),
      'utf8',
    );
    const branchSources = await Promise.all(
      (await readdir(artifactDir, { withFileTypes: true }))
        .filter(
          (entry) =>
            entry.isFile()
            && entry.name.startsWith('authentication-profile-'),
        )
        .map((entry) => readFile(join(artifactDir, entry.name), 'utf8')),
    );

    expect(authenticationDispatcher).toContain(
      'ARCHIMANCY_PROFILE_VARIANT',
    );
    expect(authenticationDispatcher).toContain('"starter"');
    expect(authenticationDispatcher).toContain('"dedicated"');
    expect(branchSources.join('\n')).toContain('"starter"');
    expect(branchSources.join('\n')).toContain('"dedicated"');
    expect(branchSources.join('\n')).toContain('"external"');
    expect(JSON.stringify(deployment)).toContain(
      '"name":"ARCHIMANCY_PROFILE_VARIANT","value":"${schema.spec.profile}"',
    );
  }, 120_000);

  it('compiles an exported GET alias through the full entrypoint pipeline', async () => {
    const result = await compileTypeKroComposition({
      entrypoint: join(process.cwd(), 'packages/compiler/test/fixtures/native-query-get.ts'),
      compositionName: 'readApplication',
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-native-get-entrypoint-')),
      runtimeVersionRange: '^0.1.0',
      handlerAbiVersion: 'archimancy.handler/v1alpha1',
      adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false, allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
    });
    expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
    if (!result.ok) return;
    const gateway = result.value.artifacts.reactiveArtifacts.find(artifact => artifact.kind === 'queryGateway');
    const source = await readFile(join(dirname(gateway?.sourcePath ?? ''), 'gateway.generated.ts'), 'utf8');
    expect(source).toMatch(/getRoutes:.*"path":"\/entries"/);
    expect(source).toContain('materializePostgresApplicationQuerySelection');
  }, 120_000);

  it('emits only the selected relational gateway for a Local artifact edit', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'neutral-selected-relational-gateway-'));
    const result = await withLocalRuntimeArtifactSelection(['reactive:gateway.alpha'], () => compileTypeKroComposition({
      entrypoint: join(process.cwd(), 'packages/compiler/test/fixtures/m2-query-gateway-source-update.ts'),
      compositionName: 'composition',
      outDir,
      profile: 'local',
      executionTarget: 'local',
      runtimeVersionRange: '^0.1.0',
      handlerAbiVersion: 'archimancy.handler/v1alpha1',
      adapter: 'wasmComponent',
      portability: {
        deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [],
        sourceMaps: { emit: false, includeSourceContent: false, redactPaths: true },
      },
    }));
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.artifacts.migrationArtifacts).toEqual([]);
    expect(result.value.artifacts.reactiveArtifacts.map(artifact => artifact.nodeId)).toEqual(['gateway.alpha']);
    expect(existsSync(result.value.artifacts.manifestJsonPath)).toBe(true);
    // Selective Local artifact refresh omits full Kubernetes/graph projection files.
    expect(existsSync(result.value.artifacts.resourcesJsonPath)).toBe(false);
    expect(existsSync(result.value.artifacts.combinedYamlPath)).toBe(false);
    expect(existsSync(result.value.artifacts.applyScriptPath)).toBe(false);
    expect(result.value.artifacts.applicationGraphJsonPath).toBeUndefined();
    expect(result.value.artifacts.resources).toEqual([]);
  }, 120_000);

  it.each(['native-query-get-profile.ts', 'native-query-get-evidence.ts'])('materializes profile-only identity before compiling the public GET surface (%s)', async (fixture) => {
    const result = await compileTypeKroComposition({
      entrypoint: join(process.cwd(), 'packages/compiler/test/fixtures', fixture),
      compositionName: 'readApplication',
      profile: 'local', executionTarget: 'local',
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-native-get-entrypoint-')),
      runtimeVersionRange: '^0.1.0',
      handlerAbiVersion: 'archimancy.handler/v1alpha1',
      adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false, allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
    });
    expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
    if (!result.ok) return;
    const gateway = result.value.artifacts.reactiveArtifacts.find(artifact => artifact.kind === 'queryGateway');
    const source = await readFile(join(dirname(gateway?.sourcePath ?? ''), 'gateway.generated.ts'), 'utf8');
    expect(source).toMatch(/getRoutes:.*"path":"\/entries"/);
    expect(source).toContain('materializePostgresApplicationQuerySelection');
    const authentication = await readFile(join(dirname(gateway?.sourcePath ?? ''), 'authentication.generated.ts'), 'utf8');
    expect(authentication).toContain('profile-authentication-boundary');
    const persisted = JSON.parse(await readFile(result.value.artifacts.applicationGraphJsonPath ?? '', 'utf8'));
    expect(persisted.nodes.some((node: { id: string }) => node.id === gateway?.nodeId)).toBe(true);
    expect(persisted.nodes.some((node: { kind: string; interface?: string }) => node.kind === 'provider' && node.interface === 'IdentityProvider')).toBe(true);
    const authored = JSON.parse(await readFile(join(dirname(result.value.artifacts.applicationGraphJsonPath ?? ''), 'application-authored-graph.json'), 'utf8'));
    expect(authored.nodes.some((node: { kind: string; interface?: string }) => node.kind === 'provider' && node.interface === 'IdentityProvider')).toBe(false);
    const authoredRead = authored.nodes.find((node: { publicId?: string }) => node.publicId === 'Entry.entryById');
    const selectedRead = persisted.nodes.find((node: { publicId?: string }) => node.publicId === 'Entry.entryById');
    expect(authoredRead.selection.source.database).toBe('entries');
    expect(selectedRead.selection.source.database).toBe('application');
    expect(selectedRead.selection.sourceAuthority).toBe('postgres:application:public.entries');
    expect(selectedRead.selection.digest).not.toBe(authoredRead.selection.digest);
    const manifest = JSON.parse(await readFile(result.value.artifacts.manifestJsonPath, 'utf8'));
    expect(manifest.spec.selectedProfile).toBe('local');
    expect(manifest.spec.authoredApplicationGraph.path).toContain('application-authored-graph.json');
    expect(manifest.spec.applicationHost.localRuntime.source).toMatch(/application-host\/host\.mjs$/);
    expect(manifest.spec.applicationHost.localRuntime.digest).toMatch(/^sha256:[a-f0-9]{64}$/);
    const hostSource = await readFile(manifest.spec.applicationHost.localRuntime.source, 'utf8');
    expect(hostSource).toContain('profile-authentication-boundary');
    expect(hostSource).toContain('/-/healthz');
    if (fixture === 'native-query-get-evidence.ts') {
      expect(persisted.nodes.find((node: { publicId?: string }) => node.publicId === 'Entry.entrySelectionView')).toMatchObject({ modelOperation: { kind: 'view' }, selection: { protocol: 'archimancy.query-selection/v1alpha1' } });
      const host = persisted.nodes.find((node: { interface?: string }) => node.interface === 'ApplicationHost');
      const identity = persisted.nodes.find((node: { interface?: string }) => node.interface === 'IdentityProvider');
      const databaseId = identity.config.identityRuntime.databaseProvider.nodeId;
      expect(persisted.edges).toContainEqual({ from: { nodeId: host.id }, relationship: 'dependsOn', to: { nodeId: databaseId } });
      expect(hostSource).toContain('admitApplicationProviderIdentityEvidence');
      expect(source).toContain('admitApplicationProviderIdentityEvidence');
      const http = result.value.artifacts.httpArtifacts[0];
      expect(http).toBeDefined();
      const httpSource = await readFile(join(dirname(http?.sourcePath ?? ''), 'http.generated.ts'), 'utf8');
      expect(httpSource).toContain('return admitApplicationProviderIdentityEvidence(');
      expect(httpSource).toContain(': await admitApplicationIdentity(request)');
    }

  }, 120_000);

  it('follows function-native views and direct database handles through a thin imported entrypoint', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-modular-view-'));
    const result = await compileTypeKroComposition({
      entrypoint: join(process.cwd(), 'packages/compiler/test/fixtures/v06-modular-view/application.ts'),
      compositionName: 'modularViewApplication',
      outDir,
      runtimeVersionRange: '^0.6.0',
      handlerAbiVersion: 'archimancy.handler/v1alpha1',
      adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false, allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
    });
    expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
    if (!result.ok) return;
    const gateway = result.value.artifacts.reactiveArtifacts.find((artifact) => artifact.kind === 'queryGateway');
    const source = await bundledSource(gateway?.sourcePath ?? '');
    expect(source).toContain('Card.owned');
    expect(source).toContain('ownerId');
    expect(source).toContain('only callable inside a managed query');
    expect(source).not.toContain('handlerUnresolved');
  }, 120_000);

  it('fails closed when a generated query captures authoring-only model facet behavior', async () => {
    const graph = await nativeQueryFixtureGraph();
    const query = graph.nodes.find((node) => node.kind === 'query');
    if (query?.kind !== 'query') throw new Error('Native query fixture did not expose its query node.');
    const unsafeGraph: ApplicationGraph = {
      ...graph,
      nodes: graph.nodes.map((node) => node.id === query.id ? {
        ...query,
        handlerDependencies: {
          source: 'const unsafeRuntimeSchema = cards.$model.schema;',
          resolveDir: process.cwd(),
        },
      } : node),
    };

    await expect(emitGeneratedApplicationReactive({
      graph: unsafeGraph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-native-query-facet-')),
      entrypoint: new URL('./fixtures/v06-native-query-app.ts', import.meta.url).pathname,
    })).rejects.toThrow(/authoring-only model facet member.*schema/);
  }, 120_000);

  it('lowers runtime-safe public helpers without replaying application authoring imports', async () => {
    const graph = await nativeQueryFixtureGraph();
    const query = graph.nodes.find((node) => node.kind === 'query');
    if (query?.kind !== 'query') throw new Error('Native query fixture did not expose its query node.');
    const causalGraph: ApplicationGraph = {
      ...graph,
      nodes: graph.nodes.map((node) => node.id === query.id ? {
        ...query,
        handlerSource:
          'async (_input, context) => applicationCausalPrincipalContext(context.principal).id',
        handlerDependencies: {
          source: `import {
  applicationCausalPrincipalContext,
  type ApplicationModelViewContext,
  module,
} from '@archimancy/archimancy';`,
          resolveDir: process.cwd(),
        },
      } : node),
    };
    const artifacts = await emitGeneratedApplicationReactive({
      graph: causalGraph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-query-public-helper-')),
      entrypoint: new URL('./fixtures/v06-native-query-app.ts', import.meta.url).pathname,
    });
    const gateway = artifacts.find((artifact) => artifact.kind === 'queryGateway');
    const directory = dirname(gateway?.sourcePath ?? '');
    const generated = await Promise.all(
      (await readdir(directory))
        .filter((name) => name.startsWith('run-') && name.endsWith('.generated.ts'))
        .map((name) => readFile(join(directory, name), 'utf8')),
    );
    const callback = generated.find((source) =>
      source.includes('applicationCausalPrincipalContext(context.principal)'),
    );
    expect(callback).toContain(
      'import { applicationCausalPrincipalContext } from "@archimancy/core";',
    );
    expect(callback).not.toContain("from \"@archimancy/archimancy\"");
    expect(callback).not.toMatch(/import\s*\{[^}]*\bmodule\b/);
  }, 120_000);

  it('lowers registered service identity captures to immutable authority data', async () => {
    const graph = await nativeQueryFixtureGraph();
    const query = graph.nodes.find(node => node.kind === 'query');
    if (query?.kind !== 'query') throw new Error('Missing native query fixture.');
    // typecast: retain the service discriminator in this immutable compiler capture fixture.
    const identity = { id: `identity:${graph.metadata.name}:service:review-worker`, kind: 'service' as const,
      issuer: `archimancy://${graph.metadata.name}`, subject: 'review-worker' };
    const capturedGraph: ApplicationGraph = { ...graph, nodes: [
      ...graph.nodes.filter(node => node.kind !== 'authorityManifest').map(node => node.id === query.id ? {
        ...query, authorizationSource: '({ principal }) => principal.identity.id === expected.id && Object.isFrozen(Worker) && Object.isFrozen(expected)',
        authorizationDependencies: { resolveDir: process.cwd(), source: `const Worker = application.serviceIdentity('  review-worker  ');\nconst expected = Worker.identity;` },
      } : node),
      { id: 'authority-manifest', kind: 'authorityManifest', name: 'application-authority', stability: 'stable',
        manifest: { apiVersion: 'archimancy.authorityManifest/v1alpha1', application: graph.metadata.name,
          revision: 'sha256:fixture', identities: [identity], permissions: [], roles: [], grants: [], outcomes: [] } },
    ] };
    const emit = (value: ApplicationGraph) => emitGeneratedApplicationReactive({ graph: value,
      outDir: join(tmpdir(), `archimancy-query-service-${Date.now()}-${Math.random()}`),
      entrypoint: new URL('./fixtures/v06-native-query-app.ts', import.meta.url).pathname });
    const artifacts = await emit(capturedGraph);
    const directory = dirname(artifacts.find(artifact => artifact.kind === 'queryGateway')?.sourcePath ?? '');
    const sources = await Promise.all((await readdir(directory)).filter(name => name.startsWith('authorize-') && name.endsWith('.generated.ts')).map(name => readFile(join(directory, name), 'utf8')));
    const source = sources.find(value => value.includes('const expected = Worker.identity'));
    expect(source).toBeDefined();
    expect(source).not.toContain('application.serviceIdentity');
    // static-import-exception: Evaluate the generated captured-identity authorizer, which exists only after this graph is emitted.
    const module = await import(`data:text/javascript;base64,${Buffer.from(source ?? '').toString('base64')}`);
    expect(module.callback({ principal: { identity } })).toBe(true);
    expect(module.callback({ principal: { identity: { ...identity, id: 'unrelated-service' } } })).toBe(false);
    await expect(emit({ ...capturedGraph, nodes: capturedGraph.nodes.filter(node => node.kind !== 'authorityManifest') }))
      .rejects.toThrow(/cannot resolve captured service identity Worker/);
  }, 120_000);

  it('retains ArkType runtime schemas captured through the focused DSL import', async () => {
    const graph = await nativeQueryFixtureGraph();
    const query = graph.nodes.find((node) => node.kind === 'query');
    if (query?.kind !== 'query') throw new Error('Native query fixture did not expose its query node.');
    const schemaGraph: ApplicationGraph = {
      ...graph,
      nodes: graph.nodes.map((node) => node.id === query.id ? {
        ...query,
        handlerSource: 'async () => RuntimeStatus({ ready: true })',
        handlerDependencies: {
          source: `import { type } from '@archimancy/archimancy/dsl';
const RuntimeStatus = type({ ready: 'boolean' });`,
          resolveDir: process.cwd(),
        },
      } : node),
    };
    const artifacts = await emitGeneratedApplicationReactive({
      graph: schemaGraph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-query-runtime-schema-')),
      entrypoint: new URL('./fixtures/v06-native-query-app.ts', import.meta.url).pathname,
    });
    const gateway = artifacts.find((artifact) => artifact.kind === 'queryGateway');
    const directory = dirname(gateway?.sourcePath ?? '');
    const generated = await Promise.all(
      (await readdir(directory))
        .filter((name) => name.startsWith('run-') && name.endsWith('.generated.ts'))
        .map((name) => readFile(join(directory, name), 'utf8')),
    );
    const runtimeSchemaModule = generated.find((source) => source.includes('RuntimeStatus'));
    expect(runtimeSchemaModule).toContain("import { type } from 'arktype';");
    expect(runtimeSchemaModule).not.toContain('@archimancy/archimancy/dsl');
  }, 120_000);

  it('lowers captured managed models to focused runtime facets', async () => {
    const graph = await nativeQueryFixtureGraph();
    const query = graph.nodes.find((node) => node.kind === 'query');
    if (query?.kind !== 'query') throw new Error('Native query fixture did not expose its query node.');
    const managedGraph: ApplicationGraph = {
      ...graph,
      nodes: graph.nodes.map((node) => node.id === query.id ? {
        ...query,
        handlerSource: 'async () => Card.$model.name',
        handlerDependencies: {
          source: `import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';
const cards = pgTable('cards', { id: text('id').primaryKey() });
const Card = cards.managed({
  status: type({ ready: 'boolean' }),
  initialStatus: { ready: false },
});`,
          resolveDir: process.cwd(),
        },
      } : node),
    };
    const artifacts = await emitGeneratedApplicationReactive({
      graph: managedGraph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-query-managed-model-')),
      entrypoint: new URL('./fixtures/v06-native-query-app.ts', import.meta.url).pathname,
    });
    const gateway = artifacts.find((artifact) => artifact.kind === 'queryGateway');
    const directory = dirname(gateway?.sourcePath ?? '');
    const generated = await Promise.all(
      (await readdir(directory))
        .filter((name) => name.startsWith('run-') && name.endsWith('.generated.ts'))
        .map(async (name) => ({ name, source: await readFile(join(directory, name), 'utf8') })),
    );
    const managedModule = generated.find(({ source }) => source.includes('const Card'));
    // The managed table is lowered to a runtime handle that carries the frozen $model facet.
    expect(managedModule?.source).toContain('const Card = createApplicationQueryModelHandle(cards, {"kind":"applicationModelFacet","name":"Card"');
    expect(managedModule?.source).not.toContain('.managed(');
    const bundled = join(await mkdtemp(join(tmpdir(), 'archimancy-query-managed-model-bundle-')), 'callback.mjs');
    await build({
      entryPoints: [join(directory, managedModule?.name ?? '')],
      outfile: bundled,
      bundle: true,
      platform: 'node',
      // Bundle the way generated workloads are bundled: ESM entry points first, so UMD-only `main` builds are not pulled in.
      mainFields: generatedNodeRuntimeMainFields(),
      format: 'esm',
      absWorkingDir: process.cwd(),
      nodePaths: [join(process.cwd(), 'node_modules')],
      logLevel: 'silent',
    });
    // static-import-exception: the test must execute the newly generated temporary ESM bundle whose path is only known at runtime.
    await expect(import(pathToFileURL(bundled).href)).resolves.toMatchObject({ callback: expect.any(Function) });
  }, 120_000);

  it('lowers pre-promoted tables with non-writable $model without mutating the source table', async () => {
    const graph = await nativeQueryFixtureGraph();
    const query = graph.nodes.find((node) => node.kind === 'query');
    if (query?.kind !== 'query') throw new Error('Native query fixture did not expose its query node.');
    const managedGraph: ApplicationGraph = {
      ...graph,
      nodes: graph.nodes.map((node) => node.id === query.id ? {
        ...query,
        handlerSource: 'async () => ({ managedName: Card.$model.name, columnName: Card.id.name, originalName: cards.$model.name })',
        handlerDependencies: {
          source: `import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';
const cards = pgTable('cards', { id: text('id').primaryKey() });
Object.defineProperty(cards, '$model', {
  value: Object.freeze({ kind: 'applicationModelFacet', name: 'PrePromoted' }),
  enumerable: false,
  configurable: false,
  writable: false,
});
const Card = cards.managed({
  status: type({ ready: 'boolean' }),
  initialStatus: { ready: false },
});`,
          resolveDir: process.cwd(),
        },
      } : node),
    };
    const artifacts = await emitGeneratedApplicationReactive({
      graph: managedGraph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-query-readonly-model-')),
      entrypoint: new URL('./fixtures/v06-native-query-app.ts', import.meta.url).pathname,
    });
    const gateway = artifacts.find((artifact) => artifact.kind === 'queryGateway');
    const directory = dirname(gateway?.sourcePath ?? '');
    const generated = await Promise.all(
      (await readdir(directory))
        .filter((name) => name.startsWith('run-') && name.endsWith('.generated.ts'))
        .map(async (name) => ({ name, source: await readFile(join(directory, name), 'utf8') })),
    );
    const managedModule = generated.find(({ source }) => source.includes('const Card ='));
    expect(managedModule?.source).not.toContain('Object.assign(cards');
    const bundled = join(await mkdtemp(join(tmpdir(), 'archimancy-query-readonly-model-bundle-')), 'callback.mjs');
    await build({
      entryPoints: [join(directory, managedModule?.name ?? '')],
      outfile: bundled,
      bundle: true,
      platform: 'node',
      // Bundle the way generated workloads are bundled: ESM entry points first, so UMD-only `main` builds are not pulled in.
      mainFields: generatedNodeRuntimeMainFields(),
      format: 'esm',
      absWorkingDir: process.cwd(),
      nodePaths: [join(process.cwd(), 'node_modules')],
      logLevel: 'silent',
    });
    // static-import-exception: the test must execute the newly generated temporary ESM bundle whose path is only known at runtime.
    const loaded: unknown = await import(pathToFileURL(bundled).href);
    const callback = loaded && typeof loaded === 'object' ? Reflect.get(loaded, 'callback') : undefined;
    expect(typeof callback).toBe('function');
    if (typeof callback !== 'function') throw new Error('Expected generated callback export.');
    await expect(Reflect.apply(callback, undefined, [])).resolves.toEqual({
      managedName: 'Card',
      columnName: 'id',
      originalName: 'PrePromoted',
    });
  }, 120_000);

  it('bundles an authenticated HTTP/SSE gateway with Secret-backed PostgreSQL and cursor authority', async () => {
    const graph = reactiveGraph([
      { id: 'provider.event-log', kind: 'provider', name: 'EventLog', stability: 'stable', interface: 'EventLog', implementation: 'nats-jetstream', config: { name: 'events', namespace: 'catalog', stream: 'ARCHIMANCY_EVENTS', subjectPrefix: 'archimancy', provision: false }, contract: { apiVersion: 'archimancy.provider/v1alpha1', interface: 'EventLog', version: 'v1alpha1', requirements: [], guarantees: [], implementation: { name: 'nats-jetstream' }, surface: 'stablePublicApi', support: 'implemented', diagnostics: [] } },
      { id: 'model.card', kind: 'model', name: 'Card', stability: 'stable', common: { identity: { fields: ['id'], encoding: 'scalar' }, relationships: [{ source: 'Card', name: 'set', target: 'sets', cardinality: 'one', integrity: 'foreign-key', fields: ['setId'], references: ['id'] }], operations: [{ name: 'rename', operation: 'custom', transport: 'command', publicId: 'cards.rename.v1', input: schema({ type: 'object', properties: { cardId: { type: 'string' } }, required: ['cardId'] }), output: schema({ type: 'object', properties: { changed: { type: 'boolean' } }, required: ['changed'] }), authorization: 'application-defined' }] }, native: { artifact: { name: 'cards' } }, runtime: { name: 'Card', tableName: 'cards', provider: 'postgres', database: 'catalog', clusterName: 'catalog', secretName: 'catalog-app', secretKey: 'uri', secretNamespace: 'catalog', connectionEnvName: 'ARCHIMANCY_DATABASE_CATALOG_URL', constraints: [], indexes: [], retention: { mode: 'retain' } } },
      { id: 'model.set', kind: 'model', name: 'Set', stability: 'stable', native: { artifact: { name: 'sets' } }, runtime: { name: 'Set', tableName: 'sets', provider: 'postgres', database: 'catalog', clusterName: 'catalog', secretName: 'catalog-app', secretKey: 'uri', secretNamespace: 'catalog', connectionEnvName: 'ARCHIMANCY_DATABASE_CATALOG_URL', constraints: [], indexes: [], retention: { mode: 'retain' } } },
      { id: 'command.cards.rename.v1', kind: 'command', name: 'cards.rename.v1', stability: 'stable', contract: { name: 'cards.rename', version: 'v1', input: schema({ type: 'object', properties: { cardId: { type: 'string' } }, required: ['cardId'] }), output: schema({ type: 'object', properties: { changed: { type: 'boolean' } }, required: ['changed'] }), errors: [] } },
      { id: 'command-handler.card-rename', kind: 'commandHandler', name: 'Card-cards.rename.v1', stability: 'stable', model: { nodeId: 'model.card' }, command: { nodeId: 'command.cards.rename.v1' }, key: { kind: 'function', source: '(input) => input.cardId' }, ordering: 'serial', missing: 'reject', transaction: { models: [{ nodeId: 'model.card' }], history: [], outbox: [] }, retry: { mode: 'boundedExponentialBackoff', maxAttempts: 3 }, retention: { replayWindowSeconds: 3600, auditWindowSeconds: 7200, publishedOutboxWindowSeconds: 3600, cleanupIntervalSeconds: 60, cleanupBatchSize: 100 }, effectBoundary: 'transactionSafeOnly', effectEnforcement: { sourceAnalysis: 'closedStructuralAllowlist', runtimeMembrane: 'asyncContextAmbientIo', externalEffects: 'outboxOrTaskOnly' }, handlerSource: '() => ({ changed: true })', projectionReadiness: { submissionAcknowledgement: 'transportOnly', durableResultAuthority: 'postgresCommandResults', duplicateRecovery: 'idempotentRedelivery', correlation: 'commandCorrelationCausation', resultRevisionAuthority: 'postgresCommandResults', stateRevisionAuthority: 'modelRevision', reconciliationLink: 'modelRevisionWhenPresent' } },
      { id: 'query.cards.list.v1', kind: 'query', name: 'cards.list', version: 'v1', stability: 'stable', input: schema({ type: 'object', properties: {}, required: [] }), output: schema({ type: 'array', items: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } }), reads: [{ model: { nodeId: 'model.card' }, relationship: 'set' }], authorization: 'application-defined', trustedContext: [], budgets: { timeoutMs: 1000, maxResultBytes: 10000, maxRows: 100 }, snapshotResume: 'resumableInvalidation', incremental: 'invalidation-requery', cursor: 'opaque-query-version-context-scoped', database, authorizationSource: '({ principal }) => principal.id.length > 0', handlerSource: 'async () => []', handlerDependencies: { source: 'import { unusedAuthoringApp } from "./authoring-only";', resolveDir: process.cwd() } },
      { id: 'stream.cards.changed.v1', kind: 'stream', name: 'cards.changed', version: 'v1', stability: 'stable', payload: schema({ type: 'object', properties: { cardId: { type: 'string' } }, required: ['cardId'] }), authority: 'postgres-outbox', delivery: 'at-least-once', replay: 'supported', retention: { maxAgeSeconds: 3600 }, partitioning: 'declared', compatibility: 'versioned-schema', authorization: 'application-defined', database, partitionSource: '(payload) => payload.cardId', authorizationSource: '() => true' },
      { id: 'subscription.card-events', kind: 'subscription', name: 'card-events', stability: 'stable', source: { nodeId: 'stream.cards.changed.v1' }, delivery: 'sse', cursor: 'opaque-scoped', authorization: 'application-defined', authorizationSource: '({ principal }) => principal.id === "generated-stream-subscription-proof"', retry: { mode: 'boundedExponentialBackoff', maxAttempts: 5, initialDelayMs: 250, maxDelayMs: 30000 }, suspension: 'bounded-failures' },
      { id: 'gateway.public', kind: 'gateway', name: 'public', stability: 'stable', queries: [{ nodeId: 'query.cards.list.v1' }], commands: [{ command: { nodeId: 'command.cards.rename.v1' }, handler: { nodeId: 'command-handler.card-rename' } }], subscriptions: [{ nodeId: 'subscription.card-events' }], transport: 'http-sse', authentication: 'external-provider', trustedContextAdmission: 'server-validated', browserCredentials: 'forbidden', subscriptionLimits: { perPrincipal: 10, total: 100 }, routes: { snapshots: '/queries/:query/snapshot', subscriptions: '/queries/:query/subscribe', streamReplay: '/streams/:subscription/replay', streamSubscriptions: '/streams/:subscription/subscribe', commandSubmission: '/commands/:command/submit', commandProgress: '/commands/:command/progress' }, resume: 'resumableInvalidation', materialization: 'generatedDeployment', authenticationSource: 'async () => ({ principal: { id: "test" }, trustedContext: {}, authorizationVersion: "v1" })', identityReadinessSource: 'async () => undefined', authorizationReadinessSource: 'async () => undefined', commandAuthorizationSource: '({ command }) => command === Card.rename.operation.id', commandAuthorizationDependencies: { source: 'import { Card } from "./authoring-only";', resolveDir: process.cwd() }, cursorSecret: { apiVersion: 'v1', kind: 'Secret', name: 'gateway-cursor', namespace: 'catalog', key: 'secret' }, deployment: { namespace: 'catalog', image: 'node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a', replicas: 2, port: 8080 } },
      {
        id: 'aiAgent.card-agent',
        kind: 'aiAgent',
        name: 'card-agent',
        stability: 'stable',
        serviceIdentity: {
          id: 'identity:reactive-test:service:card-agent',
          kind: 'service',
          issuer: 'archimancy://reactive-test',
          subject: 'card-agent',
        },
        model: {
          apiVersion: 'archimancy.aiModel/v1alpha1',
          name: 'fast',
          capabilities: ['chat', 'tools'],
          constraints: {},
        },
        inference: { interface: 'AI', nodeId: 'provider.ai' },
        state: {
          interface: 'TransactionalDatabase',
          nodeId: 'provider.transactional-database',
        },
        instructions: { kind: 'static', value: 'Rename admitted cards.' },
        tools: [{
          operationId: 'archimancy://models/Card/operations/rename',
          operationVersion: 'v1',
          transport: 'command',
          graphNode: { nodeId: 'model.card' },
          authority: {
            classification: 'assigned',
            permissionIds: [],
            grantable: false,
            delegable: false,
            scope: { kind: 'all' },
          },
        }],
        budgets: { timeoutMs: 120_000 },
        executionPolicy: {
          callerDelegation: 'forbidden',
          uncertainCompletion: 'escalate',
        },
        compatibility: {
          apiVersion: 'archimancy.aiCompatibility/v1alpha1',
          tanstackAI: '0.45.1',
          tanstackAIClient: '0.23.3',
          tanstackAIReact: '0.19.3',
          tanstackAIPersistence: '0.1.5',
          agUi: '0.1.1-canary.beta.0',
          archimancyAdapter: 'archimancy.ai-tanstack/v1alpha1',
        },
        handlerSource: 'async () => ({})',
        runtime: 'node',
        lifecycle: 'longLived',
        deployment: {
          replicas: 1,
          port: 3000,
          healthPort: 8081,
          gracefulShutdownSeconds: 30,
          maximumConcurrency: 16,
        },
      },
      { id: 'mcpServer.public', kind: 'mcpServer', name: 'public', stability: 'stable', protocol: { preferred: '2026-07-28', supported: ['2026-07-28', '2025-11-25'], sdk: '@modelcontextprotocol/client@2.4.0', extensions: ['io.modelcontextprotocol/oauth-client-credentials/v1'] }, path: '/__archimancy/mcp/public', resource: 'https://reactive.example.test/mcp', audience: 'https://reactive.example.test/mcp', authorizationServers: ['https://identity.example.test'], scopes: ['operations:invoke'], tools: [{ publicName: 'rename-card', operationId: 'archimancy://models/Card/operations/rename', schemaRevision: 'operation' }], catalogBinding: { mode: 'stateless-served-revisions', authorization: 'revalidate-every-call', ambiguousNames: 'rediscover' }, transport: { kind: 'streamable-http', protectedResourceMetadata: true, tokenPassthrough: 'forbidden', maximumRequestBytes: 1048576, maximumResponseBytes: 10485760 } },
    ] as unknown as ApplicationGraphNode[]);
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-reactive-gateway-'));
    const [artifact] = await emitGeneratedApplicationReactive({ graph, outDir, entrypoint: import.meta.filename });
    expect(artifact).toMatchObject({ kind: 'queryGateway', name: 'reactive-test-public' });
    expect(artifact?.resources.map((resource) => resource.kind)).toEqual(['Deployment', 'NetworkPolicy', 'Service', 'PodDisruptionBudget']);
    expect(artifact?.container).toMatchObject({
      image: expect.stringMatching(/^archimancy\/reactive-test-query-gateway-reactive-test-public:sha-[0-9a-f]{64}$/),
      baseImage: 'node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a',
      entrypoint: '/app/runtime.mjs',
    });
    const deployment = artifact?.resources.find((resource) => resource.kind === 'Deployment');
    expect(deployment).toMatchObject({
      spec: {
        strategy: { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } },
        template: {
          spec: {
            containers: [{
              image: artifact?.container.image,
              readinessProbe: { httpGet: { path: '/ready', port: 'http' } },
            }],
          },
        },
      },
    });
    expect(JSON.stringify(deployment)).not.toContain('configMap');
    const source = await bundledSource(artifact?.sourcePath ?? '');
    const generatedSource = await readFile(join(dirname(artifact?.sourcePath ?? ''), 'gateway.generated.ts'), 'utf8');
    expect(source).toContain('ARCHIMANCY_CURSOR_SECRET');
    expect(source).toContain('archimancy.com/principal');
    expect(source).toContain('authorityRevision');
    expect(source).toContain('trustedContextDigest');
    expect(source).toContain('archimancy.command/v1alpha1');
    expect(source).toContain('generated-stream-subscription-proof');
    expect(source).toContain('archimancy.stream/v1alpha1');
    expect(generatedSource).toMatch(/async function admitRequest\(request(?:,|\))/);
    expect(generatedSource).toContain("from '@archimancy/runtime-nats/event-log'");
    expect(generatedSource).not.toContain("from '@archimancy/runtime-aws/kinesis'");
    expect(generatedSource).toContain('async function admitQuery(request, query, input)');
    expect(generatedSource).toContain('heartbeatMs: 15_000');
    expect(generatedSource).toContain('maxSessionMs: 20_000');
    expect(generatedSource.match(/maxSessionMs: 20_000/g)).toHaveLength(2);
    expect(generatedSource).not.toContain('verifyApplicationTaskQueryAdmission');
    expect(artifact?.frameworkCredentials).not.toContainEqual({ kind: 'task-query-context', environmentName: 'ARCHIMANCY_TASK_QUERY_CONTEXT_SECRET' });
    expect(JSON.stringify(deployment)).not.toContain('ARCHIMANCY_TASK_QUERY_CONTEXT_SECRET');
    expect(generatedSource).toContain('authenticate: admitRequest');
    expect(generatedSource).toContain('createApplicationOperationAuthorityRuntime');
    expect(generatedSource).toContain('archimancy://models/Card/operations/rename');
    const compressedCatalog = generatedSource.match(
      /catalog: \(\(\) => \{\s*const bytes = generatedJsonInflate\(Buffer\.from\(("(?:[^"\\]|\\.)*"), 'base64'\)/,
    )?.[1];
    expect(compressedCatalog).toBeDefined();
    const hydratedCatalog = JSON.parse(
      gunzipSync(
        Buffer.from(JSON.parse(compressedCatalog ?? '""'), 'base64'),
      ).toString('utf8'),
    ) as { operations?: readonly { id?: string }[] };
    expect(hydratedCatalog.operations).toContainEqual(
      expect.objectContaining({
        id: 'archimancy://models/Card/operations/rename',
      }),
    );
    expect(generatedSource).toContain('authorizeOperation:');
    expect(generatedSource).toContain('revalidateOperation:');
    expect(generatedSource).toContain('createApplicationInternalOperationHandler');
    expect(generatedSource).toContain('requiredEnv("ARCHIMANCY_INTERNAL_OPERATION_SECRET")');
    expect(generatedSource).toContain(
      'commandGateway.invoke({ operationId: "archimancy://models/Card/operations/rename"',
    );
    expect(generatedSource).not.toContain(
      'commandGateway.invoke({ operationId: operation.id',
    );
    expect(generatedSource).toContain(
      'audiences: ["https://reactive.example.test/mcp","identity:reactive-test:workload:aiAgent.card-agent"]',
    );
    expect(generatedSource).not.toContain('authorization: request.headers');
    expect(generatedSource).toContain('operationAuthority.admitPrincipal');
    expect(generatedSource).toContain(
      'async function prepareOperationAuthority()',
    );
    expect(generatedSource).toContain(
      "readinessCheck('operation-authority', () => prepareOperationAuthority())",
    );
    expect(generatedSource).not.toContain(
      '});\nawait operationAuthority.prepare();',
    );
    expect(generatedSource).toContain('verifyIdentityReadiness()');
    expect(generatedSource).toContain('verifyAuthorizationReadiness()');
    expect(generatedSource).toContain(
      "readinessCheck('operation-authority', () => prepareOperationAuthority())",
    );
    expect(generatedSource).toContain(
      "readinessCheck('identity', () => verifyIdentityReadiness())",
    );
    expect(generatedSource).toContain(
      "readinessCheck('authorization', () => verifyAuthorizationReadiness())",
    );
    expect(generatedSource).toContain(
      "async function readinessCheck(boundary, check)",
    );
    expect(generatedSource).toContain(
      "error.message + ' ' + providerReadinessError(cause)",
    );
    expect(generatedSource).toContain("from './identity-readiness.generated.js'");
    expect(generatedSource).not.toContain('authenticate: admit,');
    expect(JSON.stringify(deployment)).toContain('ARCHIMANCY_INTERNAL_OPERATION_SECRET');
    expect(JSON.stringify(deployment)).toContain('reactive-test-internal-operation');
    const commandAuthorizationSource = await readFile(join(dirname(artifact?.sourcePath ?? ''), 'command-authorization.generated.ts'), 'utf8');
    expect(commandAuthorizationSource).toContain('"cards.rename.v1"');
    expect(commandAuthorizationSource).not.toContain('authoring-only');
    const queryCallbackSources = await Promise.all((await readdir(dirname(artifact?.sourcePath ?? ''), { withFileTypes: true })).filter((entry) => entry.isFile() && entry.name.startsWith('run-')).map((entry) => readFile(join(dirname(artifact?.sourcePath ?? ''), entry.name), 'utf8')));
    expect(queryCallbackSources.join('\n')).not.toContain('authoring-only');
    // The bundle's line limit may break between array elements.
    expect(source).toMatch(/reads:\[\{\$model:\{name:"Card"\}\},\s*\{\$model:\{name:"Set"\}\}\]/);
    expect(artifact?.sizeBytes).toBeLessThan(reactiveRuntimeBundleBudgetBytes);

    const [awsArtifact] = await emitGeneratedApplicationReactive({
      graph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-reactive-gateway-aws-')),
      entrypoint: import.meta.filename,
      executionTarget: 'aws',
    });
    const awsGeneratedSource = await readFile(
      join(dirname(awsArtifact?.sourcePath ?? ''), 'gateway.generated.ts'),
      'utf8',
    );
    expect(awsGeneratedSource).toContain("from '@archimancy/runtime-aws/kinesis'");
    expect(awsGeneratedSource).not.toContain("from '@archimancy/runtime-nats/event-log'");
  });

  it('generates an exact-instance signal gateway and filters issuance SSE before delivery', async () => {
    const input = schema({
      type: 'object',
      properties: { postId: { type: 'string' } },
      required: ['postId'],
      additionalProperties: false,
    });
    const approve = schema({
      type: 'object',
      properties: { comment: { type: 'string' }, postId: { type: 'string' } },
      required: ['comment', 'postId'],
      additionalProperties: false,
    });
    const signal = {
      id: 'review-decision.v1',
      name: 'review-decision',
      version: 'v1',
      actions: [{ name: 'approve', schema: approve }],
      actionBindings: { approve: { postId: 'postId' } },
    } as const;
    const signalStream = {
      id: 'stream.review-decision.v1',
      kind: 'stream',
      name: 'review-decision',
      version: 'v1',
      stability: 'stable',
      payload: schema({
        type: 'object',
        properties: {
          id: { type: 'string' },
          input: input.jsonSchema,
          signal: {
            type: 'object',
            properties: {
              $type: { const: 'archimancy.signal/v1' },
              contract: { type: 'object', additionalProperties: true },
              issuance: { type: 'object', additionalProperties: true },
              expiresAt: { type: 'string' },
            },
            required: ['$type', 'contract', 'issuance', 'expiresAt'],
          },
          issuedAt: { type: 'string' },
          expiresAt: { type: 'string' },
        },
        required: ['id', 'input', 'signal', 'issuedAt', 'expiresAt'],
        additionalProperties: false,
      }),
      authority: 'postgres-outbox',
      delivery: 'at-least-once',
      replay: 'supported',
      retention: { maxAgeSeconds: 86_400 },
      partitioning: 'declared',
      compatibility: 'versioned-schema',
      authorization: 'application-defined',
      database,
      partitionSource: '(payload) => payload.id',
      authorizationSource: '() => true',
      signal,
    } as const;
    const workflowHandler = {
      id: 'workflow-handler.publish-post',
      kind: 'workflowHandler',
      name: 'publish-post',
      stability: 'stable',
      signalBindings: [{
        alias: 'ReviewDecision',
        ...signal,
        input,
      }],
    } as const;
    const subscription = {
      id: 'subscription.review-decisions',
      kind: 'subscription',
      name: 'review-decisions',
      stability: 'stable',
      source: { nodeId: signalStream.id },
      delivery: 'sse',
      cursor: 'opaque-scoped',
      authorization: 'application-defined',
      authorizationSource: '() => true',
      retry: {
        mode: 'boundedExponentialBackoff',
        maxAttempts: 5,
        initialDelayMs: 250,
        maxDelayMs: 30_000,
      },
      suspension: 'bounded-failures',
    } as const;
    const processor = {
      id: 'stream-processor.review-decision-audit',
      kind: 'streamProcessor',
      name: 'review-decision-audit',
      stability: 'stable',
      source: { nodeId: signalStream.id },
      database,
      handlerSource: 'async (event) => { if (event.input.postId === "automatic") await event.signal.approve({ comment: "policy" }); }',
      delivery: 'at-least-once',
      invocation: 'event',
      idempotency: 'source-event-id',
      checkpoint: 'postgres',
      failure: 'pause',
      retry: {
        mode: 'boundedExponentialBackoff',
        maxAttempts: 3,
        initialDelayMs: 250,
        maxDelayMs: 30_000,
        factor: 2,
      },
      deployment: {
        image: 'node:22-alpine',
        replicas: 1,
        concurrency: 1,
        maxAckPending: 64,
        healthPort: 8_080,
        gracefulShutdownSeconds: 30,
        resources: {},
        scaling: { mode: 'fixed' },
        disruption: { disabled: true },
      },
      budgets: { timeoutMs: 30_000, maxInputBytes: 256_000 },
    } as const;
    const gateway = {
      id: 'gateway.public',
      kind: 'gateway',
      name: 'public',
      stability: 'stable',
      queries: [],
      commands: [],
      subscriptions: [{ nodeId: subscription.id }],
      transport: 'http-sse',
      authentication: 'external-provider',
      trustedContextAdmission: 'server-validated',
      browserCredentials: 'forbidden',
      subscriptionLimits: { perPrincipal: 10, total: 100 },
      routes: {
        snapshots: '/queries/:query/snapshot',
        subscriptions: '/queries/:query/subscribe',
        streamReplay: '/streams/:subscription/replay',
        streamSubscriptions: '/streams/:subscription/subscribe',
        commandSubmission: '/commands/:command/submit',
        commandProgress: '/commands/:command/progress',
      },
      resume: 'resumableInvalidation',
      materialization: 'generatedDeployment',
      authenticationSource: 'async () => ({ principal: { id: "reviewer" }, trustedContext: {}, authorizationVersion: "v1" })',
      cursorSecret: {
        apiVersion: 'v1',
        kind: 'Secret',
        name: 'gateway-cursor',
        namespace: 'catalog',
        key: 'secret',
      },
      deployment: {
        namespace: 'catalog',
        image: 'node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a',
        replicas: 1,
        port: 8080,
      },
    } as const;
    const artifacts = await emitGeneratedApplicationReactive({
      graph: reactiveGraph([
        workflowHandler,
        signalStream,
        processor,
        subscription,
        gateway,
      ] as unknown as ApplicationGraphNode[]),
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-signal-gateway-')),
      entrypoint: import.meta.filename,
    });
    const artifact = artifacts.find((candidate) => candidate.kind === 'queryGateway');
    const source = await bundledSource(artifact?.sourcePath ?? '');
    const generated = await readFile(
      join(dirname(artifact?.sourcePath ?? ''), 'gateway.generated.ts'),
      'utf8',
    );

    expect(source).toContain('archimancy://signals/review-decision.v1/operations/issuance.read');
    expect(source).toContain('archimancy://signals/review-decision.v1/operations/approve');
    expect(generated).toContain('createApplicationSignalGateway');
    expect(generated).toContain('actionBindings: {"approve":{"postId":"postId"}}');
    expect(generated).toContain("basePath: '/signals'");
    expect(generated).toContain('createApplicationAuthorizedReplayableStream');
    expect(generated).toContain('authorizeSignalIssuance');
    expect(generated).toContain('applicationSignalIsActionable(signal)');
    expect(generated).toContain('signalOperationTarget');
    expect(generated).toContain('applicationPolicyAllowed: true');
    expect(generated).toContain('"postId"');
    expect(generated).not.toContain('streamAuthorize_review_decision');
    const readStart = generated.indexOf('  authorizeRead:');
    const readEnd = generated.indexOf('  authorizeAction:', readStart);
    expect(readStart).toBeGreaterThan(0); expect(readEnd).toBeGreaterThan(readStart);
    const observed: unknown[][] = [], receipt = { id: 'neutral-current-read' };
    // Execute the actual generated read delegate against an inert authority
    // port; no generated entrypoint, database or application is evaluated.
    const read = new Function('authorizeSignalOperation', `return ({${generated.slice(readStart, readEnd)}}).authorizeRead;`)(
      (...args: unknown[]) => { observed.push(args); return receipt; });
    const identity = { principal: { id: 'neutral' } }, replaySignal = { id: 'neutral-signal' }, transaction = Object.freeze({ inert: true });
    expect(read({ identity, signal: replaySignal, transaction })).toBe(receipt);
    expect(observed).toEqual([[identity.principal, replaySignal, undefined, { signalId: replaySignal.id }, transaction]]);

    const processorArtifact = artifacts.find(
      (candidate) => candidate.kind === 'streamProcessorWorker',
    );
    const processorGenerated = await readFile(
      join(
        dirname(processorArtifact?.sourcePath ?? ''),
        'stream-processor.generated.ts',
      ),
      'utf8',
    );
    expect(processorGenerated).toContain(
      'createApplicationSignalIssuanceDecoder',
    );
    expect(processorGenerated).toContain('actionBindings: {"approve":{"postId":"postId"}}');
    expect(processorGenerated).toContain(
      'decodePayload: decodeSignalIssuance',
    );
    expect(processorGenerated).toContain('admit: processorAdmission');
    expect(processorGenerated).toContain(
      'const executionPrincipal = context.admission.principal',
    );
    expect(processorGenerated).toContain(
      'executionPrincipal.causalPrincipalId !== durablePrincipal.id',
    );
    expect(processorGenerated).not.toContain(
      'const signalOperationAuthority',
    );
    expect(processorGenerated).toContain("transport: 'event'");
    expect(processorGenerated).toContain('ARCHIMANCY_SIGNAL_SUBJECT_DENIED');
    expect(processorGenerated).toContain('application-signal-runtime');
    expect(processorGenerated).toContain('terminalStatus');
  }, 120_000);

  it('guards capability-bearing projection queries without requiring a parallel signal subscription', async () => {
    const signal = {
      id: 'review-decision.v1',
      name: 'review-decision',
      version: 'v1',
      actions: [{
        name: 'approve',
        schema: schema({
          type: 'object',
          properties: { comment: { type: 'string' } },
          required: [],
          additionalProperties: false,
        }),
      }],
    } as const;
    const referenceSchema = {
      type: 'object',
      properties: {
        $type: { const: 'archimancy.signal/v1' },
        contract: {
          type: 'object',
          properties: {
            id: { type: 'string' },
            name: { type: 'string' },
            version: { type: 'string' },
          },
          required: ['id', 'name', 'version'],
        },
        issuance: {
          type: 'object',
          properties: { id: { type: 'string' } },
          required: ['id'],
        },
        expiresAt: { type: 'string' },
      },
      required: ['$type', 'contract', 'issuance', 'expiresAt'],
    } as const;
    const signalStream = {
      id: 'stream.review-decision.v1',
      kind: 'stream',
      name: 'review-decision',
      version: 'v1',
      stability: 'stable',
      payload: schema({
        type: 'object',
        properties: {
          id: { type: 'string' },
          input: {
            type: 'object',
            properties: { postId: { type: 'string' } },
            required: ['postId'],
          },
          signal: referenceSchema,
          issuedAt: { type: 'string' },
          expiresAt: { type: 'string' },
        },
        required: ['id', 'input', 'signal', 'issuedAt', 'expiresAt'],
      }),
      authority: 'postgres-outbox',
      delivery: 'at-least-once',
      replay: 'supported',
      retention: { maxAgeSeconds: 86_400 },
      partitioning: 'declared',
      compatibility: 'versioned-schema',
      authorization: 'application-defined',
      database,
      partitionSource: '(payload) => payload.id',
      authorizationSource: '() => true',
      signal,
    } as const;
    const workflowHandler = {
      id: 'workflow-handler.publish-post-capability-query',
      kind: 'workflowHandler',
      name: 'publish-post-capability-query',
      stability: 'stable',
      signalBindings: [{
        alias: 'ReviewDecision',
        ...signal,
        input: schema({
          type: 'object',
          properties: { postId: { type: 'string' } },
          required: ['postId'],
          additionalProperties: false,
        }),
      }],
    } as const;
    const provider = {
      id: 'provider.analytical-database',
      kind: 'provider',
      name: 'AnalyticalDatabase',
      stability: 'stable',
      interface: 'AnalyticalDatabase',
      implementation: 'clickhouse',
      config: {
        name: 'signal-analytics',
        namespace: 'catalog',
        database: 'analytics',
        enabled: false,
        credentialsSecret: {
          name: 'signal-clickhouse',
          namespace: 'catalog',
        },
      },
    } as const;
    const model = {
      id: 'model.pending-review',
      kind: 'model',
      name: 'PendingReview',
      stability: 'stable',
      native: { artifact: { name: 'pending_reviews' } },
      runtime: {
        name: 'PendingReview',
        tableName: 'pending_reviews',
        provider: 'postgres',
        database: 'catalog',
        clusterName: 'catalog',
        secretName: 'catalog-app',
        secretKey: 'uri',
        secretNamespace: 'catalog',
        connectionEnvName: 'ARCHIMANCY_DATABASE_CATALOG_URL',
        constraints: [],
        indexes: [],
        retention: { mode: 'retain' },
      },
    } as const;
    const projection = {
      id: 'projection.pending-review-capabilities',
      kind: 'projection',
      name: 'pending-review-capabilities',
      stability: 'stable',
      source: { nodeId: signalStream.id },
      provider: {
        interface: 'AnalyticalDatabase',
        nodeId: provider.id,
      },
      storage: 'analytical',
      rebuildable: true,
      checkpoint: 'idempotent',
      output: schema({
        type: 'object',
        properties: {
          id: { type: 'string' },
          signal: referenceSchema,
        },
        required: ['id', 'signal'],
      }),
      capabilityFields: [{
        path: 'signal',
        kind: 'signalReference',
        contract: {
          id: signal.id,
          name: signal.name,
          version: signal.version,
        },
        visibility: 'same-as-issuance',
        maxAgeSeconds: 86_400,
      }],
      eventIdentity: 'stable-source-event-id',
      duplicateHandling: 'idempotent',
      rebuild: 'full-replay',
      handlerSource: '(event) => ({ id: event.id, signal: event.signal })',
    } as const;
    const query = {
      id: 'query.reviews.pending.v1',
      kind: 'query',
      name: 'reviews.pending',
      version: 'v1',
      stability: 'stable',
      input: schema({
        type: 'object',
        properties: {},
        required: [],
      }),
      output: schema({
        type: 'array',
        items: projection.output.jsonSchema,
      }),
      reads: [{ model: { nodeId: model.id } }],
      authorization: 'application-defined',
      trustedContext: [],
      budgets: {
        timeoutMs: 1_000,
        maxResultBytes: 10_000,
        maxRows: 100,
      },
      snapshotResume: 'resumableInvalidation',
      incremental: 'invalidation-requery',
      cursor: 'opaque-query-version-context-scoped',
      database,
      projection: {
        nodeId: projection.id,
        storage: 'analytical',
      },
      authorizationSource: '() => true',
      handlerSource: 'async () => []',
    } as const;
    const gateway = {
      id: 'gateway.public',
      kind: 'gateway',
      name: 'public',
      stability: 'stable',
      queries: [{ nodeId: query.id }],
      commands: [],
      subscriptions: [],
      transport: 'http-sse',
      authentication: 'external-provider',
      trustedContextAdmission: 'server-validated',
      browserCredentials: 'forbidden',
      subscriptionLimits: { perPrincipal: 10, total: 100 },
      routes: {
        snapshots: '/queries/:query/snapshot',
        subscriptions: '/queries/:query/subscribe',
        streamReplay: '/streams/:subscription/replay',
        streamSubscriptions: '/streams/:subscription/subscribe',
        commandSubmission: '/commands/:command/submit',
        commandProgress: '/commands/:command/progress',
      },
      resume: 'resumableInvalidation',
      materialization: 'generatedDeployment',
      authenticationSource: 'async () => ({ principal: { id: "reviewer" }, trustedContext: {}, authorizationVersion: "v1" })',
      cursorSecret: {
        apiVersion: 'v1',
        kind: 'Secret',
        name: 'gateway-cursor',
        namespace: 'catalog',
        key: 'secret',
      },
      deployment: {
        namespace: 'catalog',
        image: 'node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a',
        replicas: 1,
        port: 8080,
      },
    } as const;
    const artifacts = await emitGeneratedApplicationReactive({
      graph: reactiveGraph([
        workflowHandler,
        provider,
        model,
        signalStream,
        projection,
        query,
        gateway,
      ] as unknown as ApplicationGraphNode[]),
      outDir: await mkdtemp(
        join(tmpdir(), 'archimancy-signal-projection-query-'),
      ),
      entrypoint: import.meta.filename,
    });
    const artifact = artifacts.find(
      (candidate) => candidate.kind === 'queryGateway',
    );
    const generated = await readFile(
      join(dirname(artifact?.sourcePath ?? ''), 'gateway.generated.ts'),
      'utf8',
    );
    expect(generated).toContain('authorizeOutputCapability:');
    expect(generated).toContain(
      'signalStore.read(capability.issuance.id)',
    );
    expect(generated).toContain('authorizeSignalOperation({');
    expect(generated).toContain('createApplicationSignalGateway');
    expect(generated).not.toContain(
      'createApplicationStreamSubscriptionGateway({',
    );
  }, 120_000);

  it('executes mixed relational and Kubernetes queries in their bounded gateway with provider-aware multiplexing and least-privilege RBAC', async () => {
    const gatewayDatabase = { ...database, secretNamespace: '${schema.spec.namespace}' } as const;
    const card = {
      id: 'model.card', kind: 'model', name: 'Card', stability: 'stable', native: { artifact: { name: 'cards' } },
      runtime: { name: 'Card', tableName: 'cards', provider: 'postgres', database: 'catalog', clusterName: 'catalog', secretName: 'catalog-app', secretKey: 'uri', secretNamespace: '${schema.spec.namespace}', connectionEnvName: 'ARCHIMANCY_DATABASE_CATALOG_URL', constraints: [], indexes: [], retention: { mode: 'retain' } },
    } as const;
    const cardQuery = {
      id: 'query.Card.list', kind: 'query', name: 'Card.list', publicId: 'Card.list', version: 'v1', stability: 'stable',
      input: schema({ type: 'object', properties: {}, required: [] }),
      output: schema({ type: 'array', items: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] } }),
      reads: [{ model: { nodeId: card.id } }], authorization: 'application-defined', trustedContext: [],
      budgets: { timeoutMs: 2_000, maxResultBytes: 16_000, maxRows: 10 }, snapshotResume: 'resumableInvalidation', incremental: 'invalidation-requery', cursor: 'opaque-query-version-context-scoped',
      database: gatewayDatabase, authorizationSource: '() => true', handlerSource: 'async () => []',
    } as const;
    const policy = {
      id: 'crd.moderation-policy', kind: 'crd', name: 'ModerationPolicy', stability: 'stable',
      resource: { apiVersion: 'chirp.example/v1alpha1', kind: 'ModerationPolicy', plural: 'moderationpolicies', scope: 'Namespaced' },
    } as const;
    const query = {
      id: 'query.ModerationPolicy.current', kind: 'query', name: 'ModerationPolicy.current', publicId: 'ModerationPolicy.current', version: 'v1', stability: 'stable',
      input: schema({ type: 'object', properties: {}, required: [] }),
      output: schema({ type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, maxRisk: { type: 'number' } }, required: ['name', 'maxRisk'] } }),
      reads: [{ model: { nodeId: policy.id } }], authorization: 'application-defined', trustedContext: [],
      budgets: { timeoutMs: 2_000, maxResultBytes: 16_000, maxRows: 1 }, snapshotResume: 'atomicSnapshotResume', incremental: 'invalidation-requery', cursor: 'opaque-query-version-context-scoped',
      authorizationSource: '({ principal }) => principal.claims?.role === "moderator"',
      handlerSource: '() => { throw new Error("Kubernetes queries use their declarative authority."); }',
      kubernetes: {
        kind: 'kubernetes-list-watch', model: { nodeId: policy.id }, resource: policy.resource,
        namespace: '${schema.spec.namespace}', fieldSelector: { source: '() => "metadata.name=default"' },
        project: { source: '({ value }) => ({ name: value.metadata.name, maxRisk: value.spec.maxRisk })' },
        limit: { source: '() => 1' }, pageSize: 10, maxPages: 2, maxItems: 10,
      },
    } as const;
    const gateway = {
      id: 'gateway.administration', kind: 'gateway', name: 'administration', stability: 'stable',
      queries: [{ nodeId: cardQuery.id }, { nodeId: query.id }], commands: [], subscriptions: [], transport: 'http-sse', authentication: 'external-provider', trustedContextAdmission: 'server-validated', browserCredentials: 'forbidden',
      subscriptionLimits: { perPrincipal: 10, total: 100 },
      routes: { snapshots: '/queries/:query/snapshot', subscriptions: '/queries/:query/subscribe', streamReplay: '/streams/:subscription/replay', streamSubscriptions: '/streams/:subscription/subscribe', commandSubmission: '/commands/:command/submit', commandProgress: '/commands/:command/progress' },
      resume: 'resumableInvalidation', materialization: 'generatedDeployment',
      authenticationSource: 'async () => ({ principal: { id: "moderator", claims: { role: "moderator" } }, trustedContext: {}, authorizationVersion: "v1" })',
      cursorSecret: { apiVersion: 'v1', kind: 'Secret', name: 'gateway-cursor', namespace: '${schema.spec.namespace}', key: 'secret' },
      deployment: { namespace: '${schema.spec.namespace}', image: 'node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a', replicas: 1, port: 8080 },
    } as const;
    const task = {
      id: 'task.moderation.inspect.v1',
      kind: 'task',
      name: 'moderation.inspect.v1',
      stability: 'stable',
      contract: {
        name: 'moderation.inspect',
        version: 'v1',
        input: schema({ type: 'object', properties: {}, required: [] }),
        output: schema({ type: 'object', properties: {}, required: [] }),
        errors: [],
      },
    } as const;
    const taskHandler = {
      id: 'task-handler.moderation.inspect.v1',
      kind: 'taskHandler',
      name: 'moderation.inspect.v1',
      stability: 'stable',
      task: { nodeId: task.id },
      workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.workflow-engine' },
      queries: [{ alias: 'current', query: { nodeId: query.id } }],
      retry: { mode: 'boundedExponentialBackoff', maxAttempts: 3, initialDelayMs: 100, maxDelayMs: 1_000, factor: 2 },
      executionTimeoutSeconds: 30,
      scheduleTimeoutSeconds: 60,
      idempotency: { required: true, keySource: 'invocation', guarantee: 'atLeastOnceRetrySafe' },
      effectBoundary: 'externalEffectsAllowed',
      handlerSource: 'async () => ({})',
    } as const;
    const observability = {
      id: 'provider.observability.v1alpha1.primary', kind: 'provider', name: 'Observability', stability: 'stable',
      interface: 'Observability', implementation: 'local-otel', config: {},
    } as const;
    const [artifact] = await emitGeneratedApplicationReactive({
      graph: reactiveGraph([card, cardQuery, policy, query, gateway, task, taskHandler, observability] as unknown as ApplicationGraphNode[]),
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-kubernetes-query-gateway-')),
      entrypoint: import.meta.filename,
    });

    const source = await bundledSource(artifact?.sourcePath ?? '');
    const generatedSource = await readFile(join(dirname(artifact?.sourcePath ?? ''), 'gateway.generated.ts'), 'utf8');
    expect(source).toContain('Archimancy Kubernetes gateway is stopping.');
    expect(source).toContain('metadata.name=default');
    expect(source).toContain('/__archimancy/v1');
    expect(source).toContain('ARCHIMANCY_KUBERNETES_QUERY_');
    expect(source).toContain('allowedNamespaces');
    expect(generatedSource).toContain('...(localResourceClients ? {} : { inCluster: true })');
    expect(source).toContain('archimancy.task-query/v1alpha1');
    expect(generatedSource).toContain('verifyApplicationTaskQueryAdmission');
    const taskSecret = 'task-query-context-key-with-at-least-32-bytes';
    const cursorKey = 'separate-browser-cursor-key-with-at-least-32-bytes';
    const admissionSource = generatedSource.slice(generatedSource.indexOf('async function admitRequest('), generatedSource.indexOf('const gateway = queries.length'));
    // static-import-exception: Execute the generated task-query admission boundary with isolated signing-secret fixtures.
    const admissionModule = await import(`data:text/javascript;base64,${Buffer.from(`
      export function createBoundary(verifyApplicationTaskQueryAdmission, taskSecret, cursorSecret) {
        function requiredEnv(name) {
          if (name !== 'ARCHIMANCY_TASK_QUERY_CONTEXT_SECRET') throw new Error('Unexpected credential dependency');
          return taskSecret;
        }
        async function authenticateRequest() { throw new Error('Human admission cannot replace a workload signature'); }
        ${admissionSource}
        return admitQuery;
      }
    `).toString('base64')}`);
    const admit = admissionModule.createBoundary(verifyApplicationTaskQueryAdmission, taskSecret, cursorKey);
    const signedRead = (signingKey: string) => createApplicationTaskQueryRuntime({
      cursorSecret: signingKey,
      queries: [{ id: query.publicId, model: 'Neutral', name: 'read', version: 'v1', audience: gateway.id,
        endpoint: `http://receiver/queries/${query.publicId}/snapshot`,
        inputSchema: { type: 'object', properties: {}, additionalProperties: false },
        outputSchema: { type: 'array', items: {} }, timeoutMs: 2000, maxResultBytes: 16000 }],
      fetch: Object.assign(async (url: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) => {
        const request = new Request(url, init);
        const admission = await admit(request, { id: query.publicId }, {});
        expect(admission.trustedContext).toEqual({ ownerId: 'original-owner' });
        return new Response(JSON.stringify({ kind: 'snapshot', protocol: 'archimancy.query/v1alpha1', query: query.publicId, value: [] }));
      }, { preconnect() {} }),
    }).bind({ read: query.publicId }, { id: 'review-worker', authorizationVersion: 'policy-v1', trustedContext: { ownerId: 'original-owner' } });
    await expect(signedRead(taskSecret).read?.({})).resolves.toEqual([]);
    await expect(signedRead(cursorKey).read?.({})).rejects.toThrow('Human admission cannot replace a workload signature');
    expect(artifact?.frameworkCredentials).toContainEqual({ kind: 'task-query-context', environmentName: 'ARCHIMANCY_TASK_QUERY_CONTEXT_SECRET' });
    expect(JSON.stringify(artifact?.resources)).toContain('ARCHIMANCY_TASK_QUERY_CONTEXT_SECRET');

    expect(source).toContain('Archimancy Kubernetes query request failed');
    expect(generatedSource).toContain('...formatApplicationQueryErrorForLog(error)');
    expect(generatedSource).toContain('proxyApplicationQueryMultiplex');
    expect(generatedSource).toContain('relationalQueryIds');
    expect(generatedSource).toContain('kubernetesQueryIds');
    expect(source).toContain('Mixed query multiplex upstream failed');
    expect(generatedSource).toContain('startApplicationOpenTelemetryRuntime');
    expect(generatedSource).toContain('service: "query-gateway:administration"');
    expect(generatedSource).toContain("kind: 'http', identity: 'query-gateway.request'");
    expect(generatedSource).toContain('decodeApplicationTelemetryCarrier(request.headers.get(applicationTelemetryCarrierHeaderName))');
    expect(generatedSource).toContain("kind: 'query', identity: query, definition: operation");
    expect(generatedSource).toContain('closeApplicationTelemetryRuntime()');
    expect(source).not.toContain('Kubernetes queries use their declarative authority.');
    expect(artifact?.resources.map((resource) => resource.kind)).toEqual([
      'ServiceAccount', 'Deployment', 'NetworkPolicy', 'Role', 'RoleBinding', 'Service',
    ]);
    expect(artifact?.resources.find((resource) => resource.kind === 'Role')).toMatchObject({
      metadata: { namespace: '${schema.spec.namespace}' },
      rules: [{ apiGroups: ['chirp.example'], resources: ['moderationpolicies'], verbs: ['get', 'list', 'watch'] }],
    });
    expect(artifact?.resources.find((resource) => resource.kind === 'Deployment')).toMatchObject({
      spec: { template: { spec: {
        serviceAccountName: 'reactive-test-administration',
        containers: [expect.objectContaining({ env: expect.arrayContaining([
          { name: 'ARCHIMANCY_APPLICATION_NAME', value: 'reactive-test' },
          { name: 'ARCHIMANCY_NAMESPACE', value: '${schema.spec.namespace}' },
          expect.objectContaining({ name: expect.stringMatching(/^ARCHIMANCY_KUBERNETES_QUERY_/), value: '${schema.spec.namespace}' }),
        ]) })],
      } } },
    });
  }, 120_000);

  it('hydrates admitted context only inside generated server-side stream processors', async () => {
    const stream = { id: 'stream.cards.changed.v1', kind: 'stream', name: 'cards.changed', version: 'v1', stability: 'stable', payload: schema({ type: 'object', properties: { cardId: { type: 'string' } }, required: ['cardId'] }), authority: 'postgres-outbox', delivery: 'at-least-once', replay: 'supported', retention: { maxAgeSeconds: 3600 }, partitioning: 'declared', compatibility: 'versioned-schema', authorization: 'application-defined', database, partitionSource: '(payload) => payload.cardId', authorizationSource: '() => true' } as const;
		const workflowProvider = { id: 'provider.workflow-engine', kind: 'provider', name: 'WorkflowEngine', stability: 'stable', interface: 'WorkflowEngine', implementation: 'hatchet', config: { name: 'logical-workflow-provider', namespace: 'catalog', provision: true, tls: false } } as const;
		const inspectTask = { id: 'task.cards.inspect.v1', kind: 'task', name: 'cards.inspect.v1', stability: 'stable', contract: { name: 'cards.inspect', version: 'v1', input: schema({ type: 'object', properties: { cardId: { type: 'string' } }, required: ['cardId'] }), output: schema({ type: 'object', properties: { accepted: { type: 'boolean' } }, required: ['accepted'] }), errors: [] } } as const;
    const processor = {
      id: 'streamProcessor.card-timeline', kind: 'streamProcessor', name: 'card-timeline', stability: 'stable',
      processorGroup: 'card-timeline',
      enabled: false,
      source: { nodeId: stream.id }, database, delivery: 'at-least-once', invocation: 'event', checkpoint: 'postgres', idempotency: 'source-event-id', failure: 'pause',
      retry: { mode: 'boundedExponentialBackoff', maxAttempts: 3, initialDelayMs: 25, maxDelayMs: 1_000, factor: 2 },
      budgets: { timeoutMs: 2_000, maxInputBytes: 64_000 },
      deployment: { replicas: 1, concurrency: 2, maxAckPending: 16, resources: { requests: { cpu: '50m', memory: '128Mi' }, limits: { cpu: '1', memory: '512Mi' } }, disruption: { disabled: true } },
			tasks: [{ alias: 'inspect', target: { nodeId: inspectTask.id }, contract: inspectTask.contract }],
			workflowEngine: { interface: 'WorkflowEngine', nodeId: workflowProvider.id },
			handlerSource: 'async (payload, context) => { if (context.principal?.id && context.trustedContext.tenantId) await context.tasks.inspect({ cardId: payload.cardId }); }',
    } as const;
    const auditProcessor = { ...processor, id: 'streamProcessor.card-audit', name: 'card-audit', processorGroup: 'card-audit' } as const;
    const artifacts = await emitGeneratedApplicationReactive({
			graph: reactiveGraph([workflowProvider, inspectTask, stream, processor, auditProcessor] as unknown as ApplicationGraphNode[]),
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-reactive-processor-context-')),
      entrypoint: import.meta.filename,
    });
    const artifact = artifacts.find((entry) => entry.name === 'reactive-test-card-timeline');

    expect(artifact).toMatchObject({ kind: 'streamProcessorWorker', name: 'reactive-test-card-timeline' });
    expect(artifact?.resources.find((resource) => resource.kind === 'Deployment')).toMatchObject({
      metadata: { annotations: { 'archimancy.com/include-when': 'false' } },
      spec: { strategy: { type: 'Recreate' } },
    });
    const source = await bundledSource(join(dirname(artifact?.sourcePath ?? ''), 'members', 'card-timeline', 'runtime.mjs'));
		const generatedSource = await readFile(join(dirname(artifact?.sourcePath ?? ''), 'members', 'card-timeline', 'stream-processor.generated.ts'), 'utf8');
    expect(source).toContain('ARCHIMANCY_PROCESSOR_CONCURRENCY');
    expect(source).toMatch(/includeTrustedContext:(?:true|!0)/);
    expect(source).toMatch(/\.trustedContext\s*\.\s*tenantId/);
    expect(source).toContain('.principal?.id');
		expect(generatedSource).toContain('workflowRuntime.run');
		expect(generatedSource).toContain('createApplicationDestinationScopeAdmissionRuntime');
		expect(generatedSource).not.toContain('admitDestinationScope: (request, verify)');
		expect(generatedSource).toContain('processorDestinationScopes.resolve(destinationScope)');
		expect(generatedSource).toContain('ARCHIMANCY_DESTINATION_ADMISSION_FORGED');
		expect(generatedSource).toContain('authenticateApplicationWorkflowInvocation');
		expect(generatedSource).toContain('ARCHIMANCY_WORKFLOW_AUTHORITY_OVERRIDE');
		expect(generatedSource).toContain('function mergeProcessorBindings(...sources)');
		expect(generatedSource.match(/function mergeProcessorBindings\(\.\.\.sources\)/gu)).toHaveLength(1);
		expect(generatedSource).toContain('context.idempotencyKey');
		expect(generatedSource).toContain("causationId: event?.id ?? context.batch?.id");
		expect(generatedSource).toContain("changeScopes: event.changeScopes");
		expect(generatedSource).toContain(
			'applicationCausalPrincipalContext(context.principal)',
		);
		expect(generatedSource).toContain(
			'[applicationWorkflowCausalPrincipalMetadata]: causalPrincipal',
		);
		expect(generatedSource).toContain('signal: context.signal');
		expect(generatedSource).toContain('timeoutMs: 2000');
		expect(generatedSource).not.toContain('result?.signal');
		expect(generatedSource).not.toContain('metadata?.causationId');
		expect(source).toContain('tasks.inspect');
		expect(generatedSource).toContain("return validateWorkflowValue");
		expect(generatedSource).toContain("output, name, 'output'");
		expect(artifact?.resources.find((resource) => resource.kind === 'Deployment')).toMatchObject({ spec: { template: { spec: { containers: [expect.objectContaining({ env: expect.arrayContaining([
			{ name: expect.stringMatching(/^ARCHIMANCY_SCOPE_S[A-F0-9]{12}__HATCHET_CLIENT_TOKEN$/u), valueFrom: { secretKeyRef: { name: 'hatchet-client-config', key: 'HATCHET_CLIENT_TOKEN' } } },
			{ name: expect.stringMatching(/^ARCHIMANCY_SCOPE_S[A-F0-9]{12}__ARCHIMANCY_WORKFLOW_TOKEN_FILE$/u), value: '/var/run/secrets/archimancy/workflow-token/token' },
			{ name: expect.stringMatching(/^ARCHIMANCY_SCOPE_S[A-F0-9]{12}__HATCHET_CLIENT_HOST_PORT$/u), value: 'hatchet-engine.catalog.svc:7070' },
			{ name: expect.stringMatching(/^ARCHIMANCY_SCOPE_S[A-F0-9]{12}__HATCHET_CLIENT_API_URL$/u), value: 'http://hatchet-api.catalog.svc:8080' },
			expect.objectContaining({ name: expect.stringMatching(/^ARCHIMANCY_SCOPE_S[A-F0-9]{12}__ARCHIMANCY_CONTEXT_SECRET$/u) }),
			expect.objectContaining({ name: expect.stringMatching(/^ARCHIMANCY_SCOPE_S[A-F0-9]{12}__ARCHIMANCY_INTERNAL_OPERATION_SECRET$/u) }),
		]), volumeMounts: [{ name: 'workflow-token', mountPath: '/var/run/secrets/archimancy/workflow-token', readOnly: true }] })], volumes: [{
			name: 'workflow-token',
			secret: { secretName: 'hatchet-client-config', items: [{ key: 'HATCHET_CLIENT_TOKEN', path: 'token' }] },
		}] } } } });
    const consolidated = consolidateGeneratedApplicationReactiveResources({
      graphName: 'reactive-test',
      artifacts,
    });
    const consolidatedDeployment = consolidated.find((resource) => resource.kind === 'Deployment');
    expect(consolidatedDeployment).toMatchObject({
      metadata: { annotations: { 'archimancy.com/include-when': 'false' } },
      spec: {
        template: {
          metadata: {
            annotations: {
              'archimancy.com/workload-members': 'reactive-test-card-audit,reactive-test-card-timeline',
            },
          },
          spec: {
						containers: [
							expect.objectContaining({
								env: expect.arrayContaining([{ name: expect.stringMatching(/^ARCHIMANCY_SCOPE_S[A-F0-9]{12}__ARCHIMANCY_WORKFLOW_TOKEN_FILE$/u), value: '/var/run/secrets/archimancy/workflow-token/token' }]),
								volumeMounts: [{ name: 'workflow-token', mountPath: '/var/run/secrets/archimancy/workflow-token', readOnly: true }],
							}),
							expect.objectContaining({
								env: expect.arrayContaining([{ name: expect.stringMatching(/^ARCHIMANCY_SCOPE_S[A-F0-9]{12}__ARCHIMANCY_WORKFLOW_TOKEN_FILE$/u), value: '/var/run/secrets/archimancy/workflow-token/token' }]),
								volumeMounts: [{ name: 'workflow-token', mountPath: '/var/run/secrets/archimancy/workflow-token', readOnly: true }],
							}),
						],
						volumes: [{
							name: 'workflow-token',
							secret: { secretName: 'hatchet-client-config', items: [{ key: 'HATCHET_CLIENT_TOKEN', path: 'token' }] },
						}],
					},
        },
      },
    });
    expect(JSON.stringify((consolidatedDeployment?.spec?.template as { readonly metadata?: unknown } | undefined)?.metadata))
      .not.toContain('archimancy.com/include-when');
  }, 120_000);

  it('bundles a durable PostgreSQL-to-ClickHouse projection and fails closed on unresolved callbacks', async () => {
    const provider = { id: 'provider.analytical-database', kind: 'provider', name: 'AnalyticalDatabase', stability: 'stable', interface: 'AnalyticalDatabase', implementation: 'clickhouse', contract: { apiVersion: 'archimancy.provider/v1alpha1', interface: 'AnalyticalDatabase', version: 'v1alpha1', requirements: [], guarantees: [], implementation: { name: 'clickhouse' }, surface: 'stablePublicApi', support: 'implemented', diagnostics: [] }, config: { namespace: 'catalog', endpoint: 'http://clickhouse.catalog.svc:8123', database: 'analytics' } } as const;
    const stream = { id: 'stream.cards.changed.v1', kind: 'stream', name: 'cards.changed', version: 'v1', stability: 'stable', payload: schema({ type: 'object', properties: { cardId: { type: 'string' } }, required: ['cardId'] }), authority: 'postgres-outbox', delivery: 'at-least-once', replay: 'supported', retention: { maxAgeSeconds: 3600 }, partitioning: 'declared', compatibility: 'versioned-schema', authorization: 'application-defined', database, partitionSource: '(payload) => payload.cardId', authorizationSource: '() => { throw new Error("projection-stream-authorization-proof"); }' } as const;
    const projection = { id: 'projection.cards', kind: 'projection', name: 'cards', stability: 'stable', source: { nodeId: stream.id }, provider: { interface: 'AnalyticalDatabase', nodeId: provider.id }, rebuildable: true, checkpoint: 'idempotent', output: schema({ type: 'object', properties: { cardId: { type: 'string' } }, required: ['cardId'] }), eventIdentity: 'stable-source-event-id', duplicateHandling: 'idempotent', rebuild: 'full-replay', handlerSource: '(payload) => payload' } as const;
    const summaryProjection = { ...projection, id: 'projection.card-summaries', name: 'card-summaries' } as const;
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-reactive-projection-'));
    const artifacts = await emitGeneratedApplicationReactive({ graph: reactiveGraph([provider, stream, projection, summaryProjection] as unknown as ApplicationGraphNode[]), outDir, entrypoint: import.meta.filename });
    const artifact = artifacts.find((entry) => entry.name === 'reactive-test-cards');
    expect(artifact).toMatchObject({ kind: 'projectionWorker', name: 'reactive-test-cards' });
    expect(artifact?.resources.find((resource) => resource.kind === 'Deployment')).toMatchObject({ spec: { strategy: { type: 'Recreate' } } });
    const source = await bundledSource(artifact?.sourcePath ?? '');
    expect(source).toContain('ARCHIMANCY_HEALTH_PORT');
    expect(source).toContain('ARCHIMANCY_PROJECTION_RETENTION_GAP');
    expect(source).toContain('ARCHIMANCY_CLICKHOUSE_DATABASE');
    expect(JSON.stringify(artifact?.resources)).toContain('"name":"ARCHIMANCY_CLICKHOUSE_DATABASE","value":"analytics"');
    expect(source).toContain('archimancy:projection:cards');
    expect(source).toContain('internalConsumer');
    expect(source).not.toContain('projection-stream-authorization-proof');
    const generated = await readFile(
      join(dirname(artifact?.sourcePath ?? ''), 'projection.generated.ts'),
      'utf8',
    );
    expect(generated).toContain('const createSource = () => createPostgresApplicationStream');
    expect(generated).toContain('await source.close().catch(() => undefined)');
    expect(generated).toContain('lastSuccessfulCycleAt');
    const consolidated = consolidateGeneratedApplicationReactiveResources({
      graphName: 'reactive-test',
      artifacts,
    });
    const deployments = consolidated.filter((resource) => resource.kind === 'Deployment');
    expect(deployments).toHaveLength(1);
    expect(deployments[0]).toMatchObject({
      metadata: {
        labels: { 'app.kubernetes.io/component': 'reactive-worker' },
      },
      spec: {
        strategy: { type: 'Recreate' },
      },
    });
    const consolidatedContainers = ((deployments[0]?.spec?.template as { readonly spec?: { readonly containers?: readonly unknown[] } } | undefined)?.spec?.containers ?? []);
    expect(consolidatedContainers).toEqual([
      expect.objectContaining({
        name: 'reactive-test-card-summaries',
        env: expect.arrayContaining([{ name: 'ARCHIMANCY_HEALTH_PORT', value: '8080' }]),
        readinessProbe: { httpGet: { path: '/ready', port: 'health-0' }, periodSeconds: 5, timeoutSeconds: 5, failureThreshold: 6 },
      }),
      expect.objectContaining({
        name: 'reactive-test-cards',
        env: expect.arrayContaining([{ name: 'ARCHIMANCY_HEALTH_PORT', value: '8081' }]),
        readinessProbe: { httpGet: { path: '/ready', port: 'health-1' }, periodSeconds: 5, timeoutSeconds: 5, failureThreshold: 6 },
      }),
    ]);
    expect(consolidated.filter((resource) => resource.kind === 'NetworkPolicy')).toHaveLength(1);
    expect(JSON.stringify(consolidated)).toContain('"port":8080');
    expect(JSON.stringify(consolidated)).toContain('"port":8081');
    await expect(emitGeneratedApplicationReactive({ graph: reactiveGraph([provider, stream, { ...projection, handlerUnresolved: ['localHelper'] }] as unknown as ApplicationGraphNode[]), outDir: join(outDir, 'invalid'), entrypoint: import.meta.filename })).rejects.toThrow(/unresolved local identifier/);
  });

  it('bundles a generation-scoped PostgreSQL-to-Valkey online projection with no executable ConfigMap', async () => {
    const provider = { id: 'provider.index-store', kind: 'provider', name: 'IndexStore', stability: 'stable', interface: 'IndexStore', implementation: 'valkey', config: { bindingKind: 'provided', provider: 'valkey', indexStore: { kind: 'valkey', name: 'catalog-index', namespace: 'catalog', host: 'valkey.catalog.svc', port: 6379, provision: false } } } as const;
    const stream = { id: 'stream.cards.changed.v1', kind: 'stream', name: 'cards.changed', version: 'v1', stability: 'stable', payload: schema({ type: 'object', properties: { cardId: { type: 'string' }, score: { type: 'number' } }, required: ['cardId', 'score'] }), authority: 'postgres-outbox', delivery: 'at-least-once', replay: 'supported', retention: { maxAgeSeconds: 3600 }, partitioning: 'declared', compatibility: 'versioned-schema', authorization: 'application-defined', database, partitionSource: '(payload) => payload.cardId', authorizationSource: '() => true' } as const;
    const projection = {
      id: 'projection.card-timeline', kind: 'projection', name: 'card-timeline', stability: 'stable', source: { nodeId: stream.id }, provider: { interface: 'IndexStore', nodeId: provider.id }, storage: 'online', rebuildable: true, checkpoint: 'idempotent',
      output: schema({ type: 'object', properties: { cardId: { type: 'string' }, score: { type: 'number' } }, required: ['cardId', 'score'] }), eventIdentity: 'stable-source-event-id', duplicateHandling: 'idempotent', rebuild: 'full-replay', handlerSource: '(payload) => payload',
      online: { generationScoped: true, retention: { maxItemsPerPartition: 100, maxPartitions: 1_000, maxAgeSeconds: 3600 }, scoreUnit: 'epochMilliseconds', rebuild: { checkpoint: 'durable' }, partitionSource: '(row) => "viewer-1"', keySource: '(row) => row.cardId', scoreSource: '(row) => row.score', valueSource: '(row) => row', removeSource: '() => false' },
    } as const;
    const [artifact] = await emitGeneratedApplicationReactive({ graph: reactiveGraph([provider, stream, projection] as unknown as ApplicationGraphNode[]), outDir: await mkdtemp(join(tmpdir(), 'archimancy-online-projection-')), entrypoint: import.meta.filename });
    expect(artifact).toMatchObject({ kind: 'projectionWorker', name: 'reactive-test-card-timeline' });
    const source = await bundledSource(artifact?.sourcePath ?? '');
    expect(source).toContain('ARCHIMANCY_VALKEY_HOST');
    expect(source).toContain('ARCHIMANCY_VALKEY_PORT');
    const generated = await readFile(
      join(dirname(artifact?.sourcePath ?? ''), 'projection.generated.ts'),
      'utf8',
    );
    expect(generated).toContain('const createSource = () => createPostgresApplicationStream');
    expect(generated).toContain('await source.close().catch(() => undefined)');
    expect(generated).toContain('lastSuccessfulCycleAt');
    const serializedResources = JSON.stringify(artifact?.resources);
    expect(serializedResources).toContain('valkey.catalog.svc');
    expect(serializedResources).toContain('ARCHIMANCY_VALKEY_PORT');
    expect(serializedResources).toContain('"value":"6379"');
    expect(source).toContain('maxItemsPerPartition');
    expect(source).toContain('active-generation');
    expect(source).toContain("redis.call('ZADD'");
    expect(JSON.stringify(artifact?.resources)).not.toContain('ConfigMap');
    await expect(emitGeneratedApplicationReactive({ graph: reactiveGraph([provider, stream, { ...projection, online: { ...projection.online, keyUnresolved: ['localKey'] } }] as unknown as ApplicationGraphNode[]), outDir: await mkdtemp(join(tmpdir(), 'archimancy-invalid-online-projection-')), entrypoint: import.meta.filename })).rejects.toThrow(/key callback.*unresolved/);
  });

  it('injects an online projection behind the ordinary query snapshot/SSE protocol', async () => {
    const provider = { id: 'provider.index-store', kind: 'provider', name: 'IndexStore', stability: 'stable', interface: 'IndexStore', implementation: 'valkey', config: { indexStore: { kind: 'valkey', name: 'catalog-index', namespace: 'catalog', host: 'valkey.catalog.svc', port: 6379, authentication: { mode: 'password', secret: { name: 'catalog-valkey', namespace: 'catalog' }, key: 'password' } } } } as const;
    const model = { id: 'model.card', kind: 'model', name: 'Card', stability: 'stable', native: { artifact: { name: 'cards' } }, runtime: { name: 'Card', tableName: 'cards', provider: 'postgres', database: 'catalog', clusterName: 'catalog', secretName: 'catalog-app', secretKey: 'uri', secretNamespace: 'catalog', connectionEnvName: 'ARCHIMANCY_DATABASE_CATALOG_URL', constraints: [], indexes: [], retention: { mode: 'retain' } } } as const;
    const stream = { id: 'stream.cards.changed.v1', kind: 'stream', name: 'cards.changed', version: 'v1', stability: 'stable', payload: schema({ type: 'object', properties: { cardId: { type: 'string' }, score: { type: 'number' } }, required: ['cardId', 'score'] }), authority: 'postgres-outbox', delivery: 'at-least-once', replay: 'supported', retention: { maxAgeSeconds: 3600 }, partitioning: 'declared', compatibility: 'versioned-schema', authorization: 'application-defined', database, partitionSource: '(payload) => payload.cardId', authorizationSource: '() => true' } as const;
    const projection = {
      id: 'projection.card-timeline', kind: 'projection', name: 'card-timeline', stability: 'stable', source: { nodeId: stream.id }, provider: { interface: 'IndexStore', nodeId: provider.id }, storage: 'online', rebuildable: true, checkpoint: 'idempotent',
      output: schema({ type: 'object', properties: { cardId: { type: 'string' } }, required: ['cardId'] }), eventIdentity: 'stable-source-event-id', duplicateHandling: 'idempotent', rebuild: 'full-replay', handlerSource: '(payload) => payload',
      online: { generationScoped: true, retention: { maxItemsPerPartition: 100, maxPartitions: 1_000 }, scoreUnit: 'arbitrary', rebuild: { checkpoint: 'durable' }, partitionSource: '() => "viewer-1"', keySource: '(row) => row.cardId', scoreSource: '(row) => row.score', valueSource: '(row) => ({ cardId: row.cardId })' },
    } as const;
    const query = { id: 'query.cards.timeline.v1', kind: 'query', name: 'cards.timeline', version: 'v1', stability: 'stable', input: schema({ type: 'object', properties: {}, required: [] }), output: schema({ type: 'array', items: { type: 'object', properties: { cardId: { type: 'string' } }, required: ['cardId'] } }), reads: [{ model: { nodeId: model.id } }], authorization: 'application-defined', trustedContext: [], budgets: { timeoutMs: 1000, maxResultBytes: 10000, maxRows: 100 }, snapshotResume: 'resumableInvalidation', incremental: 'invalidation-requery', cursor: 'opaque-query-version-context-scoped', database, projection: { nodeId: projection.id, storage: 'online' }, authorizationSource: '() => true', handlerSource: 'async ({ source }) => (await source.page({ partition: "viewer-1", limit: 20 })).items' } as const;
    const gateway = { id: 'gateway.public', kind: 'gateway', name: 'public', stability: 'stable', queries: [{ nodeId: query.id }], commands: [], subscriptions: [], transport: 'http-sse', authentication: 'external-provider', trustedContextAdmission: 'server-validated', browserCredentials: 'forbidden', subscriptionLimits: { perPrincipal: 10, total: 100 }, routes: { snapshots: '/queries/:query/snapshot', subscriptions: '/queries/:query/subscribe', streamReplay: '/streams/:subscription/replay', streamSubscriptions: '/streams/:subscription/subscribe', commandSubmission: '/commands/:command/submit', commandProgress: '/commands/:command/progress' }, resume: 'resumableInvalidation', materialization: 'generatedDeployment', authenticationSource: 'async () => ({ principal: { id: "test" }, trustedContext: {}, authorizationVersion: "v1" })', cursorSecret: { apiVersion: 'v1', kind: 'Secret', name: 'gateway-cursor', namespace: 'catalog', key: 'secret' }, deployment: { namespace: 'catalog', image: 'node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a', replicas: 1, port: 8080 } } as const;
    const artifacts = await emitGeneratedApplicationReactive({ graph: reactiveGraph([provider, model, stream, projection, query, gateway] as unknown as ApplicationGraphNode[]), outDir: await mkdtemp(join(tmpdir(), 'archimancy-online-query-')), entrypoint: import.meta.filename });
    const generatedGateway = artifacts.find((artifact) => artifact.kind === 'queryGateway');
    // The bundle wraps long lines inside string literals with a backslash-newline continuation; join them before matching.
    const source = (await readFile(generatedGateway?.sourcePath ?? '', 'utf8')).replace(/\\\n/gu, '');
    expect(source).toContain('ARCHIMANCY_VALKEY_HOST_');
    expect(source).toContain('ARCHIMANCY_VALKEY_PORT_');
    expect(source).toContain('sourceRuntime');
    expect(source).toContain('active-generation');
    expect(source).toContain('.revision()');
    expect(source).toContain('ARCHIMANCY_ONLINE_PROJECTION_UNAVAILABLE');
    expect(source).toContain('degradedDependencyError');
    const deployment = generatedGateway?.resources.find((resource) => resource.kind === 'Deployment');
    const serializedDeployment = JSON.stringify(deployment);
    expect(serializedDeployment).toContain('valkey.catalog.svc');
    expect(serializedDeployment).toContain('catalog-valkey');
    expect(serializedDeployment).toContain('ARCHIMANCY_VALKEY_PORT_');
    expect(serializedDeployment).toContain('"value":"6379"');
    expect(serializedDeployment).toContain('ARCHIMANCY_VALKEY_PASSWORD_');
    expect(serializedDeployment).not.toContain('"optional":true');

    const dynamicProvider = {
      ...provider,
      config: {
        indexStore: {
          ...provider.config.indexStore,
          port: '${schema.spec.providers.index.port}',
          authentication: {
            ...provider.config.indexStore.authentication,
            mode: '${schema.spec.providers.index.authMode}',
          },
        },
      },
    } as const;
    const dynamicArtifacts = await emitGeneratedApplicationReactive({ graph: reactiveGraph([dynamicProvider, model, stream, projection, query, gateway] as unknown as ApplicationGraphNode[]), outDir: await mkdtemp(join(tmpdir(), 'archimancy-dynamic-online-query-')), entrypoint: import.meta.filename });
    const dynamicDeployment = dynamicArtifacts.find((artifact) => artifact.kind === 'queryGateway')?.resources.find((resource) => resource.kind === 'Deployment');
    const serializedDynamicDeployment = JSON.stringify(dynamicDeployment);
    expect(serializedDynamicDeployment).toContain('${string(schema.spec.providers.index.port)}');
    expect(serializedDynamicDeployment).toContain('"optional":true');
  });

  it('injects a bounded analytical projection behind the same query snapshot/SSE protocol', async () => {
    const provider = { id: 'provider.analytical-database', kind: 'provider', name: 'AnalyticalDatabase', stability: 'stable', interface: 'AnalyticalDatabase', implementation: 'clickhouse', config: { name: 'catalog-analytics', namespace: 'catalog', database: 'analytics', enabled: false, credentialsSecret: { name: 'catalog-clickhouse', namespace: 'catalog' } } } as const;
    const model = { id: 'model.card', kind: 'model', name: 'Card', stability: 'stable', native: { artifact: { name: 'cards' } }, runtime: { name: 'Card', tableName: 'cards', provider: 'postgres', database: 'catalog', clusterName: 'catalog', secretName: 'catalog-app', secretKey: 'uri', secretNamespace: 'catalog', connectionEnvName: 'ARCHIMANCY_DATABASE_CATALOG_URL', constraints: [], indexes: [], retention: { mode: 'retain' } } } as const;
    const stream = { id: 'stream.cards.changed.v1', kind: 'stream', name: 'cards.changed', version: 'v1', stability: 'stable', payload: schema({ type: 'object', properties: { cardId: { type: 'string' }, score: { type: 'number' } }, required: ['cardId', 'score'] }), authority: 'postgres-outbox', delivery: 'at-least-once', replay: 'supported', retention: { maxAgeSeconds: 3600 }, partitioning: 'declared', compatibility: 'versioned-schema', authorization: 'application-defined', database, partitionSource: '(payload) => payload.cardId', authorizationSource: '() => true' } as const;
    const projection = { id: 'projection.card-analytics', kind: 'projection', name: 'card-analytics', stability: 'stable', source: { nodeId: stream.id }, provider: { interface: 'AnalyticalDatabase', nodeId: provider.id }, storage: 'analytical', rebuildable: true, checkpoint: 'idempotent', output: schema({ type: 'object', properties: { cardId: { type: 'string' }, score: { type: 'number' } }, required: ['cardId', 'score'] }), eventIdentity: 'stable-source-event-id', duplicateHandling: 'idempotent', rebuild: 'full-replay', handlerSource: '(payload) => payload' } as const;
    const query = { id: 'query.cards.trending.v1', kind: 'query', name: 'cards.trending', version: 'v1', stability: 'stable', input: schema({ type: 'object', properties: {}, required: [] }), output: schema({ type: 'array', items: { type: 'object', properties: { cardId: { type: 'string' } }, required: ['cardId'] } }), reads: [{ model: { nodeId: model.id } }], authorization: 'application-defined', trustedContext: [], budgets: { timeoutMs: 1000, maxResultBytes: 10000, maxRows: 100 }, snapshotResume: 'resumableInvalidation', incremental: 'invalidation-requery', cursor: 'opaque-query-version-context-scoped', database, projection: { nodeId: projection.id, storage: 'analytical' }, authorizationSource: '() => true', handlerSource: 'async ({ source }) => (await source.aggregate({ dimensions: ["cardId"], measures: { score: { operation: "sum", field: "score" } }, orderBy: [{ field: "score", direction: "desc" }], limit: 20 })).items' } as const;
    const gateway = { id: 'gateway.public', kind: 'gateway', name: 'public', stability: 'stable', queries: [{ nodeId: query.id }], commands: [], subscriptions: [], transport: 'http-sse', authentication: 'external-provider', trustedContextAdmission: 'server-validated', browserCredentials: 'forbidden', subscriptionLimits: { perPrincipal: 10, total: 100 }, routes: { snapshots: '/queries/:query/snapshot', subscriptions: '/queries/:query/subscribe', streamReplay: '/streams/:subscription/replay', streamSubscriptions: '/streams/:subscription/subscribe', commandSubmission: '/commands/:command/submit', commandProgress: '/commands/:command/progress' }, resume: 'resumableInvalidation', materialization: 'generatedDeployment', authenticationSource: 'async () => ({ principal: { id: "test" }, trustedContext: {}, authorizationVersion: "v1" })', cursorSecret: { apiVersion: 'v1', kind: 'Secret', name: 'gateway-cursor', namespace: 'catalog', key: 'secret' }, deployment: { namespace: 'catalog', image: 'node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a', replicas: 1, port: 8080 } } as const;
    const artifacts = await emitGeneratedApplicationReactive({ graph: reactiveGraph([provider, model, stream, projection, query, gateway] as unknown as ApplicationGraphNode[]), outDir: await mkdtemp(join(tmpdir(), 'archimancy-analytical-query-')), entrypoint: import.meta.filename });
    const generatedGateway = artifacts.find((artifact) => artifact.kind === 'queryGateway');
    const source = await readFile(generatedGateway?.sourcePath ?? '', 'utf8');
    expect(source).toContain('ARCHIMANCY_ANALYTICAL_PROJECTION_NOT_CONFIGURED');
    expect(source).toContain('sourceRuntime');
    expect(source).toContain('card_analytics');
    expect(source).toContain('.aggregate');
    const deployment = generatedGateway?.resources.find((resource) => resource.kind === 'Deployment');
    expect(deployment).toBeDefined();
    const serialized = JSON.stringify(deployment);
    expect(serialized).toContain('clickhouse-catalog-analytics.catalog.svc');
    expect(serialized).toContain('catalog-clickhouse');
    expect(serialized).toContain('ARCHIMANCY_CLICKHOUSE_DATABASE_');
    expect(serialized).toContain('"value":"analytics"');
    expect(serialized).toContain('"value":"false"');

    const selectedProvider = { ...provider, config: { ...provider.config, database: '${schema.spec.providers.analytics.database}' } } as const;
    const selectedArtifacts = await emitGeneratedApplicationReactive({ graph: reactiveGraph([selectedProvider, model, stream, projection, query, gateway] as unknown as ApplicationGraphNode[]), outDir: await mkdtemp(join(tmpdir(), 'archimancy-selected-analytical-query-')), entrypoint: import.meta.filename });
    const selectedDeployment = selectedArtifacts.find((artifact) => artifact.kind === 'queryGateway')?.resources.find((resource) => resource.kind === 'Deployment');
    expect(JSON.stringify(selectedDeployment)).toContain('"value":"${schema.spec.providers.analytics.database}"');

    const profileAndTargetProvider = {
      ...provider,
      implementation: 'application-provider-selection',
      config: {
        analyticalDatabase: {
          kind: 'application-provider-selection',
          selector: 'schema.spec.profile',
          cases: {
            dedicated: {
              kind: 'application-target-provider-selection',
              targets: {
                local: { kind: 'clickhouse', name: 'local-analytics' },
                aws: { kind: 'postgres-analytics' },
                kubernetes: { kind: 'clickhouse', name: 'cluster-analytics', namespace: 'catalog', database: 'history' },
              },
            },
          },
          default: {
            kind: 'application-target-provider-selection',
            targets: {
              local: { kind: 'clickhouse', name: 'local-analytics' },
              aws: { kind: 'postgres-analytics' },
              kubernetes: { kind: 'clickhouse', name: 'starter-analytics', namespace: 'catalog', database: 'history' },
            },
          },
        },
      },
    } as const;
    const profileAndTargetArtifacts = await emitGeneratedApplicationReactive({
      graph: reactiveGraph([profileAndTargetProvider, model, stream, projection, query, gateway] as unknown as ApplicationGraphNode[]),
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-profile-target-analytical-query-')),
      entrypoint: import.meta.filename,
    });
    const profileAndTargetDeployment = profileAndTargetArtifacts.find((artifact) => artifact.kind === 'queryGateway')?.resources.find((resource) => resource.kind === 'Deployment');
    const serializedProfileAndTargetDeployment = JSON.stringify(profileAndTargetDeployment);
    expect(serializedProfileAndTargetDeployment).toContain('cluster-analytics');
    expect(serializedProfileAndTargetDeployment).toContain('starter-analytics');
    expect(serializedProfileAndTargetDeployment).not.toContain('postgres-analytics');
  });

  it('rejects stream processor emission when an actor envelope serviceIdentity disagrees with the processor execution serviceIdentity and succeeds once grants align', async () => {
    const workerIdentity = {
      id: 'identity:reactive-test:service:dispatch-worker',
      kind: 'service' as const,
      issuer: 'archimancy://reactive-test',
      subject: 'dispatch-worker',
    };
    const authorityIdentity = {
      id: 'identity:reactive-test:service:application-authority',
      kind: 'service' as const,
      issuer: 'archimancy://reactive-test',
      subject: 'application-authority',
    };
    const enqueueOp = 'archimancy://actors/queue.v1/operations/enqueue';
    const queryOp = 'archimancy://queries/items.pending/operations/read';
    const database = {
      nodeId: 'provider.database.main',
      name: 'main',
      connectionEnvName: 'ARCHIMANCY_DB_MAIN',
      secretName: 'reactive-db',
      secretKey: 'url',
      secretNamespace: 'catalog',
      roleSecretName: 'reactive-db-role',
      roleSecretKey: 'url',
      roleSecretNamespace: 'catalog',
      schema: 'public',
      tables: ['items'],
    } as const;
    const baseNodes = (grantQuery: boolean) => {
      const granted = grantQuery ? [enqueueOp, queryOp] : [enqueueOp];
      const permissions = granted.map((operationId, index) => ({
        id: `permission:reactive-test:worker-${index}`,
        operationIds: [operationId],
        scope: { kind: 'all' as const },
      }));
      const grants = permissions.map((permission) => ({
        id: `grant:reactive-test:dispatch-worker:${permission.id}`,
        identity: workerIdentity,
        permissionId: permission.id,
        operationIds: permission.operationIds,
        scope: permission.scope,
        issuedBy: authorityIdentity,
        reason: 'Static authority assigned by reactive-test.',
      }));
      return [
        {
          id: 'provider.application-host',
          kind: 'provider',
          name: 'ApplicationHost',
          stability: 'stable',
          interface: 'ApplicationHost',
          implementation: 'local-host',
          config: { host: { name: 'reactive-app', namespace: 'catalog', port: 3000 } },
        },
        {
          id: 'provider.database.main',
          kind: 'provider',
          name: 'main',
          stability: 'stable',
          interface: 'Database',
          implementation: 'postgres',
          config: { connectionSecret: { name: 'reactive-db', key: 'url', namespace: 'catalog' } },
        },
        {
          id: 'provider.actor-runtime',
          kind: 'provider',
          name: 'ActorRuntime',
          stability: 'stable',
          interface: 'ActorRuntime',
          implementation: 'local',
        },
        {
          id: 'provider.event-log',
          kind: 'provider',
          name: 'EventLog',
          stability: 'stable',
          interface: 'EventLog',
          implementation: 'postgres-outbox',
        },
        {
          id: 'authority-manifest.application',
          kind: 'authorityManifest',
          name: 'authority',
          stability: 'stable',
          manifest: {
            apiVersion: 'archimancy.authorityManifest/v1alpha1',
            application: 'reactive-test',
            revision: 'authority-v1',
            identities: [workerIdentity, authorityIdentity],
            permissions,
            grants,
          },
        },
        {
          id: 'model.item',
          kind: 'model',
          name: 'Item',
          stability: 'stable',
          database: { interface: 'Database', nodeId: 'provider.database.main' },
          storage: 'postgres',
          table: 'items',
          columns: [{ name: 'id', type: 'text', primaryKey: true, nullable: false }],
        },
        {
          id: 'query.items.pending.v1',
          kind: 'query',
          name: 'items.pending',
          version: 'v1',
          stability: 'stable',
          input: schema({ type: 'object', properties: {}, required: [] }),
          output: schema({
            type: 'array',
            items: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
          }),
          reads: [{ model: { nodeId: 'model.item' }, relationship: 'set' }],
          authorization: 'application-defined',
          authority: { classification: 'assigned', scope: { kind: 'all' }, grantable: true },
          trustedContext: [],
          budgets: { timeoutMs: 1_000, maxResultBytes: 10_000, maxRows: 100 },
          snapshotResume: 'resumableInvalidation',
          incremental: 'invalidation-requery',
          cursor: 'opaque-query-version-context-scoped',
          database,
          authorizationSource: '() => true',
          handlerSource: 'async () => []',
        },
        {
          id: 'actor.queue.v1',
          kind: 'actor',
          name: 'queue',
          stability: 'stable',
          definition: {
            apiVersion: 'archimancy.actor/v1alpha1',
            id: 'queue.v1',
            name: 'queue',
            version: 'v1',
            key: schema({ type: 'object', properties: { key: { type: 'string' } }, required: ['key'] }),
            state: schema({ type: 'object', properties: { count: { type: 'number' } }, required: ['count'] }),
            protocol: [{
              name: 'enqueue',
              kind: 'command',
              input: schema({ type: 'object', properties: { itemId: { type: 'string' } }, required: ['itemId'] }),
              output: schema({ type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'] }),
              authority: { classification: 'assigned', scope: { kind: 'all' }, grantable: true },
            }],
            requirements: {
              durableState: true,
              serializedTurns: true,
              transactionalOutbox: false,
              durableAlarms: false,
              realtimeConnections: false,
              connectionLeases: false,
              realtimeMessages: false,
              realtimeBroadcast: false,
            },
          },
          runtime: { interface: 'ActorRuntime', nodeId: 'provider.actor-runtime' },
          handlers: [{ member: 'enqueue', callback: { source: 'async () => ({ ok: true })' } }],
          semantics: { serialization: 'fullTurnPerIdentity', admission: 'idempotentReceipt', references: 'inertAddress' },
        },
        {
          id: 'stream.items.created.v1',
          kind: 'stream',
          name: 'items.created',
          version: 'v1',
          stability: 'stable',
          payload: schema({ type: 'object', properties: { itemId: { type: 'string' } }, required: ['itemId'] }),
          authority: 'postgres-outbox',
          delivery: 'at-least-once',
          replay: 'supported',
          retention: { maxAgeSeconds: 3_600 },
          partitioning: 'declared',
          compatibility: 'versioned-schema',
          authorization: 'application-defined',
          database,
          partitionSource: 'event => event.itemId',
          authorizationSource: '() => true',
        },
        {
          id: 'streamProcessor.item-coordinator',
          kind: 'streamProcessor',
          name: 'item-coordinator',
          stability: 'stable',
          source: { nodeId: 'stream.items.created.v1' },
          database,
          handlerSource: 'async event => { await PendingItems({}); await Queue.enqueue(event.itemId, { itemId: event.itemId }); }',
          queryBindings: [{ identifier: 'PendingItems', query: { nodeId: 'query.items.pending.v1' } }],
          actorBindings: [{ identifier: 'Queue.enqueue', actor: { nodeId: 'actor.queue.v1' }, member: 'enqueue', memberKind: 'command' }],
          delivery: 'at-least-once',
          invocation: 'event',
          idempotency: 'source-event-id',
          checkpoint: 'postgres',
          failure: 'pause',
          retry: { mode: 'boundedExponentialBackoff', maxAttempts: 5, initialDelayMs: 100, maxDelayMs: 5_000, factor: 2 },
          deployment: {
            image: 'node:22-alpine',
            replicas: 1,
            concurrency: 1,
            maxAckPending: 64,
            healthPort: 8_080,
            gracefulShutdownSeconds: 30,
            resources: {},
            scaling: { mode: 'fixed' },
            disruption: { maxUnavailable: 1 },
          },
          budgets: { timeoutMs: 30_000, maxInputBytes: 256_000 },
        },
      ] as unknown as ApplicationGraphNode[];
    };

    await expect(
      emitGeneratedApplicationReactive({
        graph: reactiveGraph(baseNodes(false)),
        outDir: await mkdtemp(join(tmpdir(), 'archimancy-service-identity-mismatch-')),
        entrypoint: import.meta.filename,
      }),
    ).rejects.toThrow(/EXECUTION_SERVICE_IDENTITY_MISMATCH[\s\S]*why:[\s\S]*items\.pending[\s\S]*fix:/u);

    const [artifact] = await emitGeneratedApplicationReactive({
      graph: reactiveGraph(baseNodes(true)),
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-service-identity-aligned-')),
      entrypoint: import.meta.filename,
    });
    const generated = await readFile(
      join(dirname(artifact?.sourcePath ?? ''), 'stream-processor.generated.ts'),
      'utf8',
    );
    expect(generated).toContain(`serviceIdentity: ${JSON.stringify(workerIdentity)}`);
    expect(generated).toContain(`"serviceIdentity":${JSON.stringify(workerIdentity)}`);
  });

  it('honors explicit caller idempotencyKey in reactions for coalescing while preserving causationId lineage', async () => {
    const items = pgTable('reaction_coalesce_items', {
      id: text('id').primaryKey(),
      revision: text('revision').notNull(),
    });
    const Reconcile = workflow('items.reconcile.v1', {
      input: type({ itemId: 'string' }),
      output: type({ done: 'boolean' }),
    });
    const application = app('reaction-coalesce', { namespace: 'reaction-coalesce' });
    const relational = application.database.postgres('application', { schema: { items } });
    const Item = application.model(items, { name: 'CoalesceItem', database: relational });
    const reconcile = application.workflow(Reconcile, {}, async () => ({ done: true }));
    Item.on.create({
      __generatedCalls: [reconcile],
      __generatedBindings: { reconcile },
    }, async function coalesceCreated(created) {
      await reconcile.start({ itemId: created.identity }, { idempotencyKey: `entity:${created.identity}` });
    });
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected reaction-coalesce graph.');
    const artifacts = await emitGeneratedApplicationReactive({
      graph,
      outDir: await mkdtemp(join(tmpdir(), 'archimancy-reaction-coalesce-')),
      entrypoint: import.meta.filename,
    });
    const artifact = artifacts.find((candidate) => candidate.kind === 'streamProcessorWorker');
    const generated = await readFile(
      join(dirname(artifact?.sourcePath ?? ''), 'stream-processor.generated.ts'),
      'utf8',
    );

    const fnStart = generated.indexOf('function directWorkflowMetadata(');
    const fnEnd = generated.indexOf('\n}\n', fnStart);
    expect(fnStart).toBeGreaterThan(-1);
    expect(fnEnd).toBeGreaterThan(fnStart);
    const directWorkflowMetadata = new Function(
      'applicationCausalPrincipalContext',
      'processorDestinationScopes',
      'applicationAdmittedContextDigest',
      'applicationWorkflowCausalPrincipalMetadata',
      'authenticateApplicationWorkflowInvocation',
      'requiredEnv',
      `${generated.slice(fnStart, fnEnd + 3)}; return directWorkflowMetadata;`,
    )(
      (principal: unknown) => principal,
      { resolve: () => undefined },
      () => 'a'.repeat(64),
      Symbol.for('archimancy.causalPrincipal'),
      (envelope: { readonly metadata: Record<string, unknown> }) => envelope.metadata,
      () => 'neutral-secret',
    ) as (
      context: { readonly idempotencyKey: string; readonly event: { readonly id: string } },
      contract: string,
      input: unknown,
      metadata?: { readonly idempotencyKey?: string },
    ) => { readonly idempotencyKey: string; readonly causationId: string };

    // Explicit caller key coalesces across distinct triggering events while keeping distinct causationIds.
    const first = directWorkflowMetadata(
      { idempotencyKey: 'delivery-1', event: { id: 'evt-1' } },
      'items.reconcile.v1',
      { itemId: 'item-42' },
      { idempotencyKey: 'entity:item-42' },
    );
    const second = directWorkflowMetadata(
      { idempotencyKey: 'delivery-2', event: { id: 'evt-2' } },
      'items.reconcile.v1',
      { itemId: 'item-42' },
      { idempotencyKey: 'entity:item-42' },
    );
    expect(first.idempotencyKey).toBe('items.reconcile.v1:entity:item-42');
    expect(second.idempotencyKey).toBe('items.reconcile.v1:entity:item-42');
    expect(first.causationId).toBe('evt-1');
    expect(second.causationId).toBe('evt-2');

    // Omitted caller key retains per-delivery uniqueness.
    const unkeyedFirst = directWorkflowMetadata(
      { idempotencyKey: 'delivery-1', event: { id: 'evt-1' } },
      'items.reconcile.v1',
      { itemId: 'item-42' },
      undefined,
    );
    const unkeyedSecond = directWorkflowMetadata(
      { idempotencyKey: 'delivery-2', event: { id: 'evt-2' } },
      'items.reconcile.v1',
      { itemId: 'item-42' },
      undefined,
    );
    expect(unkeyedFirst.idempotencyKey).toBe('delivery-1:items.reconcile.v1');
    expect(unkeyedSecond.idempotencyKey).toBe('delivery-2:items.reconcile.v1');
  }, 120_000);
});

async function nativeQueryFixtureGraph(): Promise<ApplicationGraph> {
  const discovered = await discoverApplicationGraph(
    new URL('./fixtures/v06-native-query-app.ts', import.meta.url).pathname,
    'nativeQueryApplication',
  );
  if (!discovered.ok) {
    throw new Error(
      `Native query fixture did not expose its ApplicationGraph: ${discovered.error.message}`,
    );
  }
  return discovered.value;
}

function schema(jsonSchema: JsonObject) { return { kind: 'declared' as const, runtime: 'arktype' as const, jsonSchema }; }
function reactiveGraph(nodes: readonly ApplicationGraphNode[]): ApplicationGraph { return { apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph', metadata: { name: 'reactive-test', namespace: 'catalog' }, nodes, edges: [], providerRequirements: [], providerBindings: [], compatibility: { stablePublicApis: [], documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] } }; }
