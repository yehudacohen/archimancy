// Per-workload PostgreSQL roles for search (docs/per-workload-postgres-roles.md): a search query's
// workloads read its index's source models and write the search tables in its provider's schema,
// which the framework migration creates, so the search runtime needs no CREATE at startup.
import type { ApplicationGraph, ApplicationImplementationPlan } from '@archimancy/core';
import { applicationPostgresSearchQueryAccess } from '@archimancy/deployment-compiler';
import { applicationLocalWorkloadDatabaseAccess } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { applicationPostgresSearchTables, type ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { frameworkMigrationSql } from '../src/application-migrations/script.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

async function searchGraph() {
  const entrypoint = new URL('./fixtures/local-native-search-readers.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const graph: ApplicationGraph = discovered.value.graph;
  const query = graph.nodes.find(node => node.kind === 'query' && node.search);
  if (query?.kind !== 'query') throw new Error('Missing genuine selected search query');
  return { graph, query };
}

it('gives a search query workload its source models and the search tables of its provider schema, not a deferred store', async () => {
  const { graph, query } = await searchGraph();
  const record = graph.nodes.find(node => node.kind === 'model' && node.name === 'Record');
  expect(applicationPostgresSearchQueryAccess(graph, query)).toEqual({ sourceModelNodeIds: [record?.id], schemas: ['public'] });
  // typecast: the access inference reads only an artifact's role and node identities.
  const artifact = { role: 'reactive', nodeId: query.id, executionNodeIds: [] } as unknown as ApplicationRuntimeArtifact;
  // typecast: a query consumer resolves no private provider slot, so the plan is not read.
  const plan = { implementations: [] } as unknown as ApplicationImplementationPlan;
  const access = applicationLocalWorkloadDatabaseAccess({ graph, plan, artifacts: [artifact], consumers: [{ artifactId: `reactive:${query.id}`,
    connection: { consumerNodeId: query.id, consumerKind: 'query', connectionEnvName: 'X', providerNodeId: 'p', aliasPath: [], bindingId: 'b',
      implementationId: 'i', configurationDigest: 'd', runtimeAdapter: 'r' } }] });
  expect(access.deferredStores).toEqual([]);
  expect(access.tables).toContainEqual({ schema: 'public', table: 'native_query_records', access: 'read' });
  for (const table of applicationPostgresSearchTables) expect(access.tables).toContainEqual({ schema: 'public', table, access: 'write' });
}, 60_000);

it('creates the search tables of each search schema in the framework migration, and none without search', () => {
  const created = (sql: string) => [...sql.matchAll(/CREATE TABLE IF NOT EXISTS "([a-z0-9_]+)"\."([a-z0-9_]+)"/gu)].map(match => `${match[1]}.${match[2]}`).sort();
  expect(created(frameworkMigrationSql([], ['neutral_search']))).toEqual(applicationPostgresSearchTables.map(table => `neutral_search.${table}`).sort());
  expect(frameworkMigrationSql([], ['neutral_search'])).toContain('CREATE SCHEMA IF NOT EXISTS "neutral_search";');
  expect(created(frameworkMigrationSql([]))).toEqual([]);
});

it('gives a command processor role finalize-detach and write access to its database search schemas for retired index cleanup', async () => {
  const { graph } = await searchGraph();
  const processor = graph.nodes.find(node => node.kind === 'processor');
  const record = graph.nodes.find(node => node.kind === 'model' && node.name === 'Record');
  if (!processor || !record) throw new Error('Missing processor or Record model in fixture');
  // typecast: access inference reads only the artifact's role and node identity.
  const artifact = { role: 'processor', nodeId: processor.id, executionNodeIds: [] } as unknown as ApplicationRuntimeArtifact;
  // typecast: no private provider slots are resolved in this test.
  const plan = { implementations: [] } as unknown as ApplicationImplementationPlan;
  const access = applicationLocalWorkloadDatabaseAccess({
    graph,
    plan,
    artifacts: [artifact],
    consumers: [{
      artifactId: `processor:${processor.id}`,
      connection: {
        consumerNodeId: record.id,
        consumerKind: 'model',
        connectionEnvName: 'X',
        providerNodeId: 'p',
        aliasPath: [],
        bindingId: 'b',
        implementationId: 'i',
        configurationDigest: 'd',
        runtimeAdapter: 'r',
      },
    }],
  });
  expect(access.functions).toContain('archimancy_finalize_detached_bookkeeping_partition');
  for (const table of applicationPostgresSearchTables) {
    expect(access.tables).toContainEqual({ schema: 'public', table, access: 'write' });
  }
}, 60_000);

it('grants SELECT-only search table access to a query-only search gateway and keeps write access on the search projection worker', async () => {
  const { graph, query } = await searchGraph();
  const record = graph.nodes.find(node => node.kind === 'model' && node.name === 'Record');
  const index = graph.nodes.find(node => node.kind === 'index' && node.purpose === 'searchProjection');
  if (!record || !index) throw new Error('Missing Record model or searchProjection index in fixture');

  // typecast: access inference reads only the gateway node's kind, queries, commands, subscriptions, and layout.
  const gatewayNode = {
    id: 'gateway.search-read-only',
    kind: 'gateway',
    name: 'searchReadOnly',
    queries: [{ nodeId: query.id, name: query.name }],
    commands: [],
    subscriptions: [],
    layout: { databaseEndpoint: 'read-service' },
  } as unknown as ApplicationGraph['nodes'][number];
  const graphWithGateway: ApplicationGraph = { ...graph, nodes: [...graph.nodes, gatewayNode] };
  // typecast: access inference reads only the artifact's role, nodeId, and executionNodeIds.
  const gatewayArtifact = { role: 'reactive', nodeId: gatewayNode.id, executionNodeIds: [query.id] } as unknown as ApplicationRuntimeArtifact;
  // typecast: no private provider slots are resolved in this test.
  const plan = { implementations: [] } as unknown as ApplicationImplementationPlan;
  const gatewayAccess = applicationLocalWorkloadDatabaseAccess({
    graph: graphWithGateway,
    plan,
    artifacts: [gatewayArtifact],
    consumers: [{
      artifactId: `reactive:${gatewayNode.id}`,
      connection: {
        consumerNodeId: query.id,
        consumerKind: 'query',
        connectionEnvName: 'X',
        providerNodeId: 'p',
        aliasPath: [],
        bindingId: 'b',
        implementationId: 'i',
        configurationDigest: 'd',
        runtimeAdapter: 'r',
      },
    }],
  });
  expect(gatewayAccess.tables).toContainEqual({ schema: 'public', table: 'native_query_records', access: 'read' });
  for (const table of applicationPostgresSearchTables) {
    expect(gatewayAccess.tables).toContainEqual({ schema: 'public', table, access: 'read' });
  }
  expect(gatewayAccess.tables.some(table => table.table.startsWith('archimancy_search_') && table.access !== 'read')).toBe(false);

  // Search projection worker (node.kind === 'index') MUST keep write access to archimancy_search_*.
  // typecast: access inference reads only the artifact's role, nodeId, and executionNodeIds.
  const workerArtifact = { role: 'reactive', nodeId: index.id, executionNodeIds: [] } as unknown as ApplicationRuntimeArtifact;
  const workerAccess = applicationLocalWorkloadDatabaseAccess({
    graph: graphWithGateway,
    plan,
    artifacts: [workerArtifact],
    consumers: [{
      artifactId: `reactive:${index.id}`,
      connection: {
        consumerNodeId: query.id,
        consumerKind: 'query',
        connectionEnvName: 'X',
        providerNodeId: 'p',
        aliasPath: [],
        bindingId: 'b',
        implementationId: 'i',
        configurationDigest: 'd',
        runtimeAdapter: 'r',
      },
    }],
  });
  for (const table of applicationPostgresSearchTables) {
    expect(workerAccess.tables).toContainEqual({ schema: 'public', table, access: 'write' });
  }
}, 60_000);
