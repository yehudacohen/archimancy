// typecast-file-boundary: the discovered graph's nodes are narrowed by their kind discriminants before assertions.
import { type ApplicationFeedNode, type ApplicationGraph, type ApplicationScheduleNode, applicationTransactionalDatabaseNodeId, sameApplicationTransactionalDatabase } from '@archimancy/core';
import { applicationPostgresFeedTables, type ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { applicationImplementationRuntimeConnections } from '@archimancy/deployment-compiler';
import { applicationLocalWorkloadDatabaseConnections } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const fixture = (name: string) => new URL(`./fixtures/feed-database/${name}.ts`, import.meta.url).pathname;
const primary = 'provider.transactional-database.v1alpha1.primary';
const secondary = 'provider.transactional-database.v1alpha1.secondary';

async function discover(name: string) {
  const discovered = await discoverApplicationGraphWithExports(fixture(name), 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const { graph, selectedImplementationPlan: plan } = discovered.value;
  if (!plan) throw new Error('The local profile selected no implementation plan.');
  return { graph, plan };
}

/** The feed node, the model its handler writes, and the tables the feed's workload is granted on each connection. */
function feedGrants(graph: ApplicationGraph, plan: NonNullable<Awaited<ReturnType<typeof discover>>['plan']>, modelName: string) {
  const feed = graph.nodes.find((node): node is ApplicationFeedNode => node.kind === 'feed');
  const model = graph.nodes.find(node => node.kind === 'model' && node.name === modelName);
  if (!feed || model?.kind !== 'model') throw new Error('The fixture lost its feed or model.');
  const artifact: ApplicationRuntimeArtifact = {
    name: 'feed-worker', nodeId: feed.id, role: 'reactive', source: 'feed-worker.generated.ts',
    digest: `sha256:${'0'.repeat(64)}`, executionNodeIds: [feed.id], databaseConsumerNodeIds: [feed.id, model.id].sort(),
  };
  const connections = applicationLocalWorkloadDatabaseConnections({ graph, plan, artifacts: [artifact] });
  return { feed, model, connections };
}

describe('feed database resolution', () => {
  it('puts an unqualified feed on the application default database, beside the model it writes', async () => {
    const { graph, plan } = await discover('default-database');
    const { feed, model, connections } = feedGrants(graph, plan, 'Entry');
    expect(model.database?.nodeId).toBe(primary);
    expect(feed.database.nodeId).toBe(primary);
    expect(feed.functionNativeTransaction?.models).toEqual([{ nodeId: model.id }]);
    expect(graph.edges).toContainEqual({ from: { nodeId: feed.id }, to: { nodeId: model.id }, relationship: 'dependsOn' });
    const schedule = graph.nodes.find((node): node is ApplicationScheduleNode => node.kind === 'schedule' && node.target?.kind === 'feedPoll');
    expect(schedule?.state.nodeId).toBe(primary);
    expect(connections.flatMap(connection => connection.deferredStores)).toEqual([]);
    const granted = connections.flatMap(connection => connection.tables.map(table => `${table.table}:${table.access}`));
    expect(granted).toEqual(expect.arrayContaining([...applicationPostgresFeedTables.map(table => `${table}:write`), 'feed_database_entries:write']));
    expect(granted.some(table => table.startsWith('feed_database_archive'))).toBe(false);
  }, 240_000);

  it('puts a feed on the database its database option names', async () => {
    const { graph, plan } = await discover('explicit-database');
    const { feed, model, connections } = feedGrants(graph, plan, 'Archived');
    expect(model.database?.nodeId).toBe(secondary);
    expect(feed.database.nodeId).toBe(secondary);
    expect(feed.functionNativeTransaction?.models).toEqual([{ nodeId: model.id }]);
    const granted = connections.flatMap(connection => connection.tables.map(table => `${table.table}:${table.access}`));
    expect(granted).toEqual(expect.arrayContaining([...applicationPostgresFeedTables.map(table => `${table}:write`), 'feed_database_archive:write']));
    expect(granted.some(table => table.startsWith('feed_database_entries'))).toBe(false);
  }, 240_000);

  it('refuses a feed whose handler writes a model in another database than its feed tables', async () => {
    const refusal = discoverApplicationGraphWithExports(fixture('mismatched-database'), 'composition', { profile: 'local' });
    await expect(refusal).rejects.toThrow('FEED_DATABASE_MISMATCH');
    await expect(refusal).rejects.toThrow(`writes model Archived in ${secondary}, but its feed tables are in ${primary}`);
  }, 240_000);

  it('gives a feed poll schedule and a workflow start schedule one canonical state authority', async () => {
    const { graph } = await discover('feed-and-workflow');
    const schedules = graph.nodes.filter((node): node is ApplicationScheduleNode => node.kind === 'schedule');
    expect(schedules.map(schedule => schedule.target?.kind).sort()).toEqual(['durableStart', 'feedPoll']);
    expect(new Set(schedules.map(schedule => schedule.state.nodeId))).toEqual(new Set([primary]));
    const root = await mkdtemp(join(tmpdir(), 'archimancy-feed-database-'));
    try {
      const artifacts = await emitGeneratedApplicationReactive({ graph, outDir: root, entrypoint: fixture('feed-and-workflow'), executionTarget: 'local' });
      expect(artifacts.some(artifact => artifact.kind === 'scheduleControlWorker')).toBe(true);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 240_000);

  it('resolves every kind of database reference of an aliased default to one canonical id', async () => {
    const { graph, plan } = await discover('feed-and-workflow');
    const feed = graph.nodes.find((node): node is ApplicationFeedNode => node.kind === 'feed');
    const schedule = (kind: string) => graph.nodes.find((node): node is ApplicationScheduleNode => node.kind === 'schedule' && node.target?.kind === kind);
    const model = (name: string) => graph.nodes.find(node => node.kind === 'model' && node.name === name);
    const entry = model('Entry'), note = model('Note');
    if (!feed || entry?.kind !== 'model' || note?.kind !== 'model') throw new Error('The fixture lost its feed or models.');
    const feedWorker: ApplicationRuntimeArtifact = {
      name: 'feed-worker', nodeId: feed.id, role: 'reactive', source: 'feed-worker.generated.ts',
      digest: `sha256:${'0'.repeat(64)}`, executionNodeIds: [feed.id], databaseConsumerNodeIds: [feed.id, entry.id].sort(),
    };
    const connections = applicationImplementationRuntimeConnections(graph, plan);
    const connection = (consumer: string) => connections.find(row => row.consumerNodeId === consumer)?.providerNodeId;
    const sites: readonly (readonly [string, string | undefined])[] = [
      ['workflow start schedule state', schedule('durableStart')?.state.nodeId],
      ['feed poll schedule state', schedule('feedPoll')?.state.nodeId],
      ['schedule state requirement', graph.providerRequirements.find(requirement => requirement.consumer.nodeId === schedule('durableStart')?.id && requirement.interface === 'TransactionalDatabase')?.provider?.nodeId],
      ['feed database', feed.database.nodeId],
      ['model with a database binding', entry.database.nodeId],
      ['model on the application default', note.database.nodeId],
      ['model runtime connection', note.runtime?.providerNodeId],
      ['schedule runtime connection', connection(schedule('durableStart')?.id ?? '')],
      ['feed runtime connection', connection(feed.id)],
      ...applicationLocalWorkloadDatabaseConnections({ graph, plan, artifacts: [feedWorker] }).flatMap(granted =>
        granted.consumers.map(({ connection }) => [`feed worker grant for ${connection.consumerKind}`, connection.providerNodeId] as const)),
    ];
    for (const [site, nodeId] of sites) {
      expect({ site, database: nodeId === undefined ? undefined : applicationTransactionalDatabaseNodeId(graph, nodeId) }).toEqual({ site, database: primary });
    }
    expect(sameApplicationTransactionalDatabase(graph, note.database.nodeId, entry.database.nodeId)).toBe(true);
  }, 240_000);
});
