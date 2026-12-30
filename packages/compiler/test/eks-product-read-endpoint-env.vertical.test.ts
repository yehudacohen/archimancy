import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, applicationGraphFor, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { applicationGraphWithLayout, snapshotApplicationLayout } from '@archimancy/core/layout';
import { applicationEksProductWorkloadDatabases, compileApplicationEksProductPlan } from '@archimancy/deployment-compiler';
import { applicationLocalWorkloadDatabaseConnections } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { neutralPlatformOutputs } from '../../deployment-compiler/test/fixtures/aws-platform-spec.js';
import {
  type ApplicationEksProductBindings,
  type ApplicationRuntimeArtifact,
  applicationEksProductWorkloadSecretName,
  applicationLocalConnectionEnvironmentName,
  applicationLocalConnectionRoleWorkload,
  applicationPostgresWorkloadRoleName,
} from '@archimancy/deployment-contract';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, test } from 'vitest';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { bindEksProductWorkloads } from '../src/pipeline/eks-product-workloads.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

function readEndpointFixture(endpoint: 'read-service' | 'read-pooler') {
  const application = app('catalog-demo', { namespace: 'catalog-demo-staging' });
  const dbProvider = Database.postgres.local({ context: 'inert-daemon' });
  const provider = application.provide(TransactionalDatabase, dbProvider);
  const items = pgTable('catalog_items', { id: text('id').primaryKey() });
  const ledger = application.database.bind('ledger', { provider, schema: { items } });
  const Item = application.model(items, { name: 'CatalogItem', database: ledger });
  const List = application.query('catalog.items.list.v1', {
    input: type({}),
    output: Item.schema.select.array(),
    database: ledger,
    reads: [Item],
    authorize: () => true,
    run: async ({ context }) => context.database(ledger).select().from(Item),
  }).public({ anonymous: true });
  application.gateway('public', {
    visibility: 'public',
    queries: [List],
    commands: [Item.create],
    authorizeCommand: () => true,
  });
  application.profile('aws-platform', (profile) => {
    profile.provide(TransactionalDatabase, dbProvider);
  });
  const baseGraph = applicationGraphFor(application.composition);
  if (!baseGraph) throw new Error('Expected fixture application graph.');
  const graph = applicationGraphWithLayout(baseGraph, {
    http: [{
      name: 'public-reads',
      reason: 'load',
      note: 'Isolate read-only catalog queries on read endpoint.',
      databaseEndpoint: endpoint,
      members: [{ gateway: 'public', queries: ['catalog.items.list.v1'] }],
    }],
  });
  const plan = application.implementationPlan('aws-platform');
  const readsArtifact: ApplicationRuntimeArtifact = {
    name: 'gateway-public-reads',
    nodeId: 'gateway.public-reads',
    role: 'reactive',
    source: 'runtime.mjs',
    digest: `sha256:${'0'.repeat(64)}`,
    executionNodeIds: ['gateway.public-reads', 'query.catalog.items.list.v1'],
    databaseConsumerNodeIds: ['query.catalog.items.list.v1'],
  };
  const modelNode = graph.nodes.find((node) => node.kind === 'model');
  const commandNode = graph.nodes.find((node) => node.kind === 'commandHandler');
  if (!modelNode || !commandNode) throw new Error('Expected fixture model and command handler nodes.');
  const publicArtifact: ApplicationRuntimeArtifact = {
    name: 'gateway-public',
    nodeId: 'gateway.public',
    role: 'reactive',
    source: 'runtime.mjs',
    digest: `sha256:${'1'.repeat(64)}`,
    executionNodeIds: ['gateway.public', commandNode.id],
    databaseConsumerNodeIds: [modelNode.id],
  };
  return { graph, plan, readsArtifact, publicArtifact };
}

describe('read-endpoint propagation and container env injection', () => {
  test('propagates databaseEndpoint for read-only partitions and rejects write-capable workloads', () => {
    const { graph, plan, readsArtifact, publicArtifact } = readEndpointFixture('read-service');
    const connections = applicationLocalWorkloadDatabaseConnections({
      graph,
      plan,
      artifacts: [readsArtifact, publicArtifact],
    });
    const readsConn = connections.find((conn) => conn.workloadIdentity.includes('public-reads'));
    const publicConn = connections.find((conn) => conn.workloadIdentity.includes('gateway.public') && !conn.workloadIdentity.includes('public-reads'));
    expect(readsConn?.databaseEndpoint).toBe('read-service');
    expect(readsConn?.tables.every((table) => table.access === 'read')).toBe(true);
    expect(readsConn?.functions).not.toContain('archimancy_position_model_changes');
    expect(publicConn?.databaseEndpoint).toBeUndefined();

    // Attaching databaseEndpoint to a write-capable gateway fails closed.
    const invalidGraph = {
      ...graph,
      nodes: graph.nodes.map((node) => node.id === 'gateway.public'
        ? { ...node, layout: { kind: 'http' as const, group: 'public', members: ['public'], reason: 'load' as const, note: 'Invalid write routing', databaseEndpoint: 'read-service' as const } }
        : node),
    };
    expect(() => applicationLocalWorkloadDatabaseConnections({
      graph: invalidGraph,
      plan,
      artifacts: [publicArtifact],
    })).toThrow(/LOCAL_WORKLOAD_DATABASE_ENDPOINT_WRITE_UNSUPPORTED/u);
  });

  test('injects ARCHIMANCY_POSTGRES_MAX_LIFETIME_SECONDS=90 (not pooling=transaction) on read-service and pooling=transaction on read-pooler', () => {
    const runCase = (endpoint: 'read-service' | 'read-pooler') => {
      const { graph, plan, readsArtifact, publicArtifact } = readEndpointFixture(endpoint);
      const connections = applicationLocalWorkloadDatabaseConnections({
        graph,
        plan,
        artifacts: [readsArtifact, publicArtifact],
      });
      const readsConn = connections.find((conn) => conn.workloadIdentity.includes('public-reads'));
      const publicConn = connections.find((conn) => conn.workloadIdentity.includes('gateway.public') && !conn.workloadIdentity.includes('public-reads'));
      if (!readsConn || !publicConn) throw new Error('Expected both gateway connections.');
      const readsRole = applicationPostgresWorkloadRoleName('catalog-demo', 'staging', applicationLocalConnectionRoleWorkload(readsConn), readsConn.implementationId);
      const publicRole = applicationPostgresWorkloadRoleName('catalog-demo', 'staging', applicationLocalConnectionRoleWorkload(publicConn), publicConn.implementationId);
      const dbSecret = 'catalog-demo-db-main';
      const bindings: ApplicationEksProductBindings = {
        apiVersion: 'archimancy.eksProductBindings/v1alpha1',
        application: 'catalog-demo',
        environment: 'staging',
        namespace: 'catalog-demo-staging',
        hostname: 'catalog-demo.staging.example.test',
        gateway: { name: 'internal', namespace: 'platform-gateway', listener: 'https' },
        databases: [{
          id: 'main',
          host: 'platform-rw.platform-postgres.svc.cluster.local',
          port: 5432,
          database: 'catalog_demo_staging_main',
          pooling: 'transaction',
          connectionSecret: { name: dbSecret, key: 'uri' },
          workloads: [
            {
              workload: readsConn.workloadIdentity,
              role: readsRole,
              connectionSecret: { name: applicationEksProductWorkloadSecretName(dbSecret, readsRole), key: 'uri' },
              databaseEndpoint: endpoint,
            },
            {
              workload: publicConn.workloadIdentity,
              role: publicRole,
              connectionSecret: { name: applicationEksProductWorkloadSecretName(dbSecret, publicRole), key: 'uri' },
            },
          ],
        }],
        secrets: [],
        placement: { stateless: { topologySpreadConstraints: [] }, stateful: { tolerations: [], nodeSelector: {} } },
      };
      const resources = [
        {
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          metadata: { name: readsArtifact.name, namespace: bindings.namespace },
          spec: { template: { spec: { containers: [{ name: 'runtime', env: [{ name: applicationLocalConnectionEnvironmentName(readsConn), valueFrom: { secretKeyRef: { name: dbSecret, key: 'uri' } } }] }] } } },
        },
        {
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          metadata: { name: publicArtifact.name, namespace: bindings.namespace },
          spec: { template: { spec: { containers: [{ name: 'runtime', env: [{ name: applicationLocalConnectionEnvironmentName(publicConn), valueFrom: { secretKeyRef: { name: dbSecret, key: 'uri' } } }] }] } } },
        },
      ];
      const bound = bindEksProductWorkloads(resources, bindings, graph, plan, [readsArtifact, publicArtifact]);
      const record = (value: unknown): Record<string, unknown> | undefined =>
        value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined;
      const envOf = (name: string) => {
        const dep = bound.find((resource) => record(resource.metadata)?.name === name);
        const containers = record(record(record(dep?.spec)?.template)?.spec)?.containers;
        const firstContainer = Array.isArray(containers) ? record(containers[0]) : undefined;
        const env = Array.isArray(firstContainer?.env) ? firstContainer.env : [];
        return Object.fromEntries(env.flatMap((raw) => {
          const entry = record(raw);
          return typeof entry?.name === 'string' && typeof entry.value === 'string' ? [[entry.name, entry.value]] : [];
        }));
      };
      return { readsEnv: envOf(readsArtifact.name), publicEnv: envOf(publicArtifact.name) };
    };

    const readService = runCase('read-service');
    expect(readService.readsEnv.ARCHIMANCY_POSTGRES_READ_ONLY).toBe('true');
    expect(readService.readsEnv.ARCHIMANCY_OPERATION_CATALOG_ACTIVATION).toBe('verify');
    expect(readService.readsEnv.ARCHIMANCY_POSTGRES_MAX_LIFETIME_SECONDS).toBe('90');
    expect(readService.readsEnv.ARCHIMANCY_POSTGRES_POOLING).toBeUndefined();
    expect(readService.publicEnv.ARCHIMANCY_POSTGRES_POOLING).toBe('transaction');
    expect(readService.publicEnv.ARCHIMANCY_POSTGRES_READ_ONLY).toBeUndefined();
    expect(readService.publicEnv.ARCHIMANCY_OPERATION_CATALOG_ACTIVATION).toBeUndefined();
    expect(readService.publicEnv.ARCHIMANCY_POSTGRES_MAX_LIFETIME_SECONDS).toBeUndefined();

    const readPooler = runCase('read-pooler');
    expect(readPooler.readsEnv.ARCHIMANCY_POSTGRES_READ_ONLY).toBe('true');
    expect(readPooler.readsEnv.ARCHIMANCY_OPERATION_CATALOG_ACTIVATION).toBe('verify');
    expect(readPooler.readsEnv.ARCHIMANCY_POSTGRES_POOLING).toBe('transaction');
    expect(readPooler.readsEnv.ARCHIMANCY_POSTGRES_MAX_LIFETIME_SECONDS).toBeUndefined();
  });

  test('injects read-endpoint env vars from local connections even when bindings.databases[].workloads is empty (first-pass compile)', () => {
    const runFirstPass = (endpoint: 'read-service' | 'read-pooler') => {
      const { graph, plan, readsArtifact, publicArtifact } = readEndpointFixture(endpoint);
      const connections = applicationLocalWorkloadDatabaseConnections({
        graph,
        plan,
        artifacts: [readsArtifact, publicArtifact],
      });
      const readsConn = connections.find((conn) => conn.workloadIdentity.includes('public-reads'));
      const publicConn = connections.find((conn) => conn.workloadIdentity.includes('gateway.public') && !conn.workloadIdentity.includes('public-reads'));
      if (!readsConn || !publicConn) throw new Error('Expected both gateway connections.');
      const dbSecret = 'catalog-demo-db-main';
      const bindings: ApplicationEksProductBindings = {
        apiVersion: 'archimancy.eksProductBindings/v1alpha1',
        application: 'catalog-demo',
        environment: 'staging',
        namespace: 'catalog-demo-staging',
        hostname: 'catalog-demo.staging.example.test',
        gateway: { name: 'internal', namespace: 'platform-gateway', listener: 'https' },
        databases: [{
          id: 'main',
          host: 'platform-rw.platform-postgres.svc.cluster.local',
          port: 5432,
          database: 'catalog_demo_staging_main',
          pooling: 'transaction',
          connectionSecret: { name: dbSecret, key: 'uri' },
          workloads: [],
        }],
        secrets: [],
        placement: { stateless: { topologySpreadConstraints: [] }, stateful: { tolerations: [], nodeSelector: {} } },
      };
      const resources = [
        {
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          metadata: { name: readsArtifact.name, namespace: bindings.namespace },
          spec: { template: { spec: { containers: [{ name: 'runtime', env: [{ name: applicationLocalConnectionEnvironmentName(readsConn), valueFrom: { secretKeyRef: { name: dbSecret, key: 'uri' } } }] }] } } },
        },
        {
          apiVersion: 'apps/v1',
          kind: 'Deployment',
          metadata: { name: publicArtifact.name, namespace: bindings.namespace },
          spec: { template: { spec: { containers: [{ name: 'runtime', env: [{ name: applicationLocalConnectionEnvironmentName(publicConn), valueFrom: { secretKeyRef: { name: dbSecret, key: 'uri' } } }] }] } } },
        },
      ];
      const bound = bindEksProductWorkloads(resources, bindings, graph, plan, [readsArtifact, publicArtifact]);
      const record = (value: unknown): Record<string, unknown> | undefined =>
        value && typeof value === 'object' && !Array.isArray(value) ? Object.fromEntries(Object.entries(value)) : undefined;
      const envOf = (name: string) => {
        const dep = bound.find((resource) => record(resource.metadata)?.name === name);
        const containers = record(record(record(dep?.spec)?.template)?.spec)?.containers;
        const firstContainer = Array.isArray(containers) ? record(containers[0]) : undefined;
        const env = Array.isArray(firstContainer?.env) ? firstContainer.env : [];
        return Object.fromEntries(env.flatMap((raw) => {
          const entry = record(raw);
          return typeof entry?.name === 'string' && typeof entry.value === 'string' ? [[entry.name, entry.value]] : [];
        }));
      };
      return { readsEnv: envOf(readsArtifact.name), publicEnv: envOf(publicArtifact.name) };
    };

    const readService = runFirstPass('read-service');
    expect(readService.readsEnv.ARCHIMANCY_POSTGRES_READ_ONLY).toBe('true');
    expect(readService.readsEnv.ARCHIMANCY_OPERATION_CATALOG_ACTIVATION).toBe('verify');
    expect(readService.readsEnv.ARCHIMANCY_POSTGRES_MAX_LIFETIME_SECONDS).toBe('90');
    expect(readService.readsEnv.ARCHIMANCY_POSTGRES_POOLING).toBeUndefined();
    expect(readService.publicEnv.ARCHIMANCY_POSTGRES_POOLING).toBe('transaction');
    expect(readService.publicEnv.ARCHIMANCY_POSTGRES_READ_ONLY).toBeUndefined();
    expect(readService.publicEnv.ARCHIMANCY_OPERATION_CATALOG_ACTIVATION).toBeUndefined();
    expect(readService.publicEnv.ARCHIMANCY_POSTGRES_MAX_LIFETIME_SECONDS).toBeUndefined();

    const readPooler = runFirstPass('read-pooler');
    expect(readPooler.readsEnv.ARCHIMANCY_POSTGRES_READ_ONLY).toBe('true');
    expect(readPooler.readsEnv.ARCHIMANCY_OPERATION_CATALOG_ACTIVATION).toBe('verify');
    expect(readPooler.readsEnv.ARCHIMANCY_POSTGRES_POOLING).toBe('transaction');
    expect(readPooler.readsEnv.ARCHIMANCY_POSTGRES_MAX_LIFETIME_SECONDS).toBeUndefined();
  });

  test('fails closed with PRODUCT_DATABASE_ENDPOINT_AMBIGUOUS when local connection and bindings disagree', () => {
    const { graph, plan, readsArtifact, publicArtifact } = readEndpointFixture('read-service');
    const connections = applicationLocalWorkloadDatabaseConnections({
      graph,
      plan,
      artifacts: [readsArtifact, publicArtifact],
    });
    const readsConn = connections.find((conn) => conn.workloadIdentity.includes('public-reads'));
    const publicConn = connections.find((conn) => conn.workloadIdentity.includes('gateway.public') && !conn.workloadIdentity.includes('public-reads'));
    if (!readsConn || !publicConn) throw new Error('Expected both gateway connections.');
    const readsRole = applicationPostgresWorkloadRoleName('catalog-demo', 'staging', applicationLocalConnectionRoleWorkload(readsConn), readsConn.implementationId);
    const dbSecret = 'catalog-demo-db-main';
    const bindings: ApplicationEksProductBindings = {
      apiVersion: 'archimancy.eksProductBindings/v1alpha1',
      application: 'catalog-demo',
      environment: 'staging',
      namespace: 'catalog-demo-staging',
      hostname: 'catalog-demo.staging.example.test',
      gateway: { name: 'internal', namespace: 'platform-gateway', listener: 'https' },
      databases: [{
        id: 'main',
        host: 'platform-rw.platform-postgres.svc.cluster.local',
        port: 5432,
        database: 'catalog_demo_staging_main',
        pooling: 'transaction',
        connectionSecret: { name: dbSecret, key: 'uri' },
        workloads: [{
          workload: readsConn.workloadIdentity,
          role: readsRole,
          connectionSecret: { name: applicationEksProductWorkloadSecretName(dbSecret, readsRole), key: 'uri' },
          databaseEndpoint: 'read-pooler',
        }],
      }],
      secrets: [],
      placement: { stateless: { topologySpreadConstraints: [] }, stateful: { tolerations: [], nodeSelector: {} } },
    };
    const resources = [
      {
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        metadata: { name: readsArtifact.name, namespace: bindings.namespace },
        spec: { template: { spec: { containers: [{ name: 'runtime', env: [{ name: applicationLocalConnectionEnvironmentName(readsConn), valueFrom: { secretKeyRef: { name: dbSecret, key: 'uri' } } }] }] } } },
      },
      {
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        metadata: { name: publicArtifact.name, namespace: bindings.namespace },
        spec: { template: { spec: { containers: [{ name: 'runtime', env: [{ name: applicationLocalConnectionEnvironmentName(publicConn), valueFrom: { secretKeyRef: { name: dbSecret, key: 'uri' } } }] }] } } },
      },
    ];
    expect(() => bindEksProductWorkloads(resources, bindings, graph, plan, [readsArtifact, publicArtifact]))
      .toThrow(/PRODUCT_DATABASE_ENDPOINT_AMBIGUOUS/u);
  });

  test('emitted reactive query gateway wires readOnly and catalogActivation: verify without result-read override', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-ro-gateway-'));
    try {
      const fixtureEntry = new URL('./fixtures/production-layout/app.ts', import.meta.url).pathname;
      const discovered = await discoverApplicationGraphWithExports(fixtureEntry, 'composition', { profile: 'local-production' });
      if (!discovered.ok) throw new Error(discovered.error.message);
      const emitted = await emitGeneratedApplicationReactive({
        graph: discovered.value.graph,
        entrypoint: fixtureEntry,
        outDir: join(root, 'out'),
        executionTarget: 'local',
      });
      const gatewayArtifact = emitted.find((item) => item.kind === 'queryGateway' && item.nodeId === 'gateway.public-reads');
      if (!gatewayArtifact) {
        throw new Error(`Expected emitted gateway.public-reads artifact (got: ${emitted.map((item) => `${item.kind}:${item.nodeId}`).join(', ')}).`);
      }
      const code = await readFile(gatewayArtifact.sourcePath, 'utf8');
      const authorityInit = /createApplicationOperationAuthorityRuntime\(\{[\s\S]{0,600}/u.exec(code)?.[0]
        ?? /ARCHIMANCY_POSTGRES_READ_ONLY[\s\S]{0,200}catalogActivation[\s\S]{0,200}/u.exec(code)?.[0];
      expect(authorityInit).toBeDefined();
      expect(authorityInit).toContain('ARCHIMANCY_POSTGRES_READ_ONLY');
      expect(authorityInit).toMatch(/catalogActivation:\s*['"]verify['"]/u);
      expect(authorityInit).toMatch(/readOnly:\s*(?:true|!0)/u);
      const queryAuthorize = /authorizeOperation:[\s\S]{0,800}/u.exec(code)?.[0];
      expect(queryAuthorize).toBeDefined();
      expect(queryAuthorize).not.toMatch(/authorizationUse:\s*['"]result-read['"]/u);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  test('validates layout.http[].readEndpointMode and fails closed on invalid combinations', () => {
    for (const mode of ['r', 'ro', 'prefer-ro'] as const) {
      const layout = snapshotApplicationLayout({
        http: [{
          name: 'public-reads',
          reason: 'load',
          note: 'Isolate read-only catalog queries on read endpoint.',
          databaseEndpoint: 'read-service',
          readEndpointMode: mode,
          members: [{ gateway: 'public', queries: ['catalog.items.list.v1'] }],
        }],
      });
      expect(layout.http?.[0]?.readEndpointMode).toBe(mode);
    }
    expect(() => snapshotApplicationLayout({
      http: [{
        name: 'public-reads',
        reason: 'load',
        note: 'Reject invalid mode.',
        databaseEndpoint: 'read-service',
        readEndpointMode: 'standby-only',
        members: [{ gateway: 'public', queries: ['catalog.items.list.v1'] }],
      }],
    })).toThrow(/LAYOUT_INVALID.*readEndpointMode must be one of r, ro, prefer-ro/u);
    expect(() => snapshotApplicationLayout({
      http: [{
        name: 'public-reads',
        reason: 'load',
        note: 'Reject mode on primary.',
        readEndpointMode: 'prefer-ro',
        members: [{ gateway: 'public', queries: ['catalog.items.list.v1'] }],
      }],
    })).toThrow(/LAYOUT_INVALID.*requires.*databaseEndpoint to be "read-service"/u);
    expect(() => snapshotApplicationLayout({
      http: [{
        name: 'public-reads',
        reason: 'load',
        note: 'Reject mode on read-pooler.',
        databaseEndpoint: 'read-pooler',
        readEndpointMode: 'prefer-ro',
        members: [{ gateway: 'public', queries: ['catalog.items.list.v1'] }],
      }],
    })).toThrow(/LAYOUT_INVALID.*requires.*databaseEndpoint to be "read-service"/u);
  });

  test('plumbs layout.http[].readEndpointMode end-to-end into EKS product database bindings and multi-host fallback', () => {
    const application = app('catalog-demo', { namespace: 'catalog-demo-staging' });
    const dbProvider = Database.postgres.local({ context: 'inert-daemon' });
    const provider = application.provide(TransactionalDatabase, dbProvider);
    const items = pgTable('catalog_items', { id: text('id').primaryKey() });
    const ledger = application.database.bind('ledger', { provider, schema: { items } });
    const Item = application.model(items, { name: 'CatalogItem', database: ledger });
    const List = application.query('catalog.items.list.v1', {
      input: type({}),
      output: Item.schema.select.array(),
      database: ledger,
      reads: [Item],
      authorize: () => true,
      run: async ({ context }) => context.database(ledger).select().from(Item),
    }).public({ anonymous: true });
    application.gateway('public', {
      visibility: 'public',
      queries: [List],
      commands: [Item.create],
      authorizeCommand: () => true,
    });
    application.profile('aws-platform', (profile) => {
      profile.provide(TransactionalDatabase, dbProvider);
    });
    const baseGraph = applicationGraphFor(application.composition);
    if (!baseGraph) throw new Error('Expected fixture application graph.');
    const modelNode = baseGraph.nodes.find((node) => node.kind === 'model');
    const commandNode = baseGraph.nodes.find((node) => node.kind === 'commandHandler');
    if (!modelNode || !commandNode) throw new Error('Expected fixture model and command handler nodes.');
    const plan = application.implementationPlan('aws-platform');
    const readsArtifact: ApplicationRuntimeArtifact = {
      name: 'gateway-public-reads',
      nodeId: 'gateway.public-reads',
      role: 'reactive',
      source: 'runtime.mjs',
      digest: `sha256:${'0'.repeat(64)}`,
      executionNodeIds: ['gateway.public-reads', 'query.catalog.items.list.v1'],
      databaseConsumerNodeIds: ['query.catalog.items.list.v1'],
    };
    const publicArtifact: ApplicationRuntimeArtifact = {
      name: 'gateway-public',
      nodeId: 'gateway.public',
      role: 'reactive',
      source: 'runtime.mjs',
      digest: `sha256:${'1'.repeat(64)}`,
      executionNodeIds: ['gateway.public', commandNode.id],
      databaseConsumerNodeIds: [modelNode.id],
    };

    const baseOutputs = neutralPlatformOutputs();
    const twoInstancePlatform = {
      ...baseOutputs,
      services: {
        ...baseOutputs.services,
        postgres: {
          ...baseOutputs.services.postgres,
          cluster: 'platform',
          clientImage: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
          readService: 'platform-r',
          readOnlyService: 'platform-ro',
          instances: 2,
        },
      },
    };
    const product = { product: 'catalog-demo', environment: 'staging', databases: [{ id: 'main' }] };

    const preferRoGraph = applicationGraphWithLayout(baseGraph, {
      http: [{
        name: 'public-reads',
        reason: 'load',
        note: 'Prefer standby replicas with fallback to -r.',
        databaseEndpoint: 'read-service',
        readEndpointMode: 'prefer-ro',
        members: [{ gateway: 'public', queries: ['catalog.items.list.v1'] }],
      }],
    });
    const preferRoConnections = applicationLocalWorkloadDatabaseConnections({
      graph: preferRoGraph,
      plan,
      artifacts: [readsArtifact, publicArtifact],
    });
    const preferRoConn = preferRoConnections.find((conn) => conn.workloadIdentity.includes('public-reads'));
    expect(preferRoConn?.databaseEndpoint).toBe('read-service');
    expect(preferRoConn?.readEndpointMode).toBe('prefer-ro');

    const compiled = compileApplicationEksProductPlan(
      twoInstancePlatform,
      applicationEksProductWorkloadDatabases(product, preferRoConnections, () => ({})),
    );
    const boundWorkload = compiled.bindings.databases[0]?.workloads.find((row) => row.workload.includes('public-reads'));
    expect(boundWorkload?.databaseEndpoint).toBe('read-service');
    expect(boundWorkload?.readEndpointMode).toBe('prefer-ro');
    // typecast: test reads the compiled product.secrets spec emitted by compileApplicationEksProductPlan.
    const secretsSpec = compiled.plan.resources.find(({ id }) => id === 'product.secrets')?.configuration.spec as {
      readonly secrets: readonly {
        readonly name: string;
        readonly connection?: { readonly host: string; readonly fallbackHost?: string; readonly port: number };
      }[];
    } | undefined;
    const projectedRead = secretsSpec?.secrets.find((secret) => secret.name === boundWorkload?.connectionSecret.name);
    expect(projectedRead?.connection).toMatchObject({
      host: 'platform-ro.platform-postgres.svc.cluster.local',
      fallbackHost: 'platform-r.platform-postgres.svc.cluster.local',
      port: 5432,
    });

    // Strict 'ro' from layout.http[] still fails closed on a 2-instance cluster.
    const strictRoGraph = applicationGraphWithLayout(baseGraph, {
      http: [{
        name: 'public-reads',
        reason: 'load',
        note: 'Require dedicated standby pool.',
        databaseEndpoint: 'read-service',
        readEndpointMode: 'ro',
        members: [{ gateway: 'public', queries: ['catalog.items.list.v1'] }],
      }],
    });
    const strictRoConnections = applicationLocalWorkloadDatabaseConnections({
      graph: strictRoGraph,
      plan,
      artifacts: [readsArtifact, publicArtifact],
    });
    expect(() => compileApplicationEksProductPlan(
      twoInstancePlatform,
      applicationEksProductWorkloadDatabases(product, strictRoConnections, () => ({})),
    )).toThrow(/PRODUCT_DATABASE_READ_ONLY_REQUIRES_THREE_INSTANCES/u);
  });
});
