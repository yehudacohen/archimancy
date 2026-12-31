// Neutral vertical test: EventLog.rivet({ shards, lanes }) and application.stream({ shards, lanes })
// compile end-to-end into generated Rivet publishers, command processors, and event consumers while
// preserving 100% backward compatibility when omitted.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { ActorRuntime, app, applicationGraphFor, Database, EventLog, TransactionalDatabase } from '@archimancy/archimancy';
import { event, type } from '@archimancy/archimancy/dsl';
import type { ApplicationGraph } from '@archimancy/core';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, test } from 'vitest';
import { applicationRivetEventLogEnvironment } from '../src/application-event-log-runtime-source.js';
import { emitGeneratedApplicationLakehousePublishers } from '../src/application-lakehouse-publishers/index.js';
import { emitGeneratedApplicationProcessors } from '../src/application-processors/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';

const lakehouseEntrypoint = new URL('./fixtures/v08-lakehouse-app.ts', import.meta.url).pathname;

function readDeploymentEnv(
  resources: readonly { readonly kind: string; readonly spec?: Readonly<Record<string, unknown>> }[],
): readonly { readonly name: string; readonly value?: string }[] {
  const deployment = resources.find((resource) => resource.kind === 'Deployment');
  const template = deployment?.spec ? Reflect.get(deployment.spec, 'template') : undefined;
  const spec = template && typeof template === 'object' ? Reflect.get(template, 'spec') : undefined;
  const containers = spec && typeof spec === 'object' ? Reflect.get(spec, 'containers') : undefined;
  const first = Array.isArray(containers) ? containers[0] : undefined;
  const env = first && typeof first === 'object' ? Reflect.get(first, 'env') : undefined;
  if (!Array.isArray(env)) return [];
  return env.flatMap((entry) => {
    if (!entry || typeof entry !== 'object') return [];
    const name = Reflect.get(entry, 'name');
    const value = Reflect.get(entry, 'value');
    if (typeof name !== 'string') return [];
    return [typeof value === 'string' ? { name, value } : { name }];
  });
}

describe('sharded and multi-lane Rivet EventLog & Stream compilation', () => {
  test('validates and preserves shards and lanes on EventLog.rivet and application.stream graph nodes', () => {
    const rivetActors = ActorRuntime.rivet({ endpoint: 'http://127.0.0.1:6420', namespace: 'neutral', pool: 'actors' });
    expect(() => EventLog.rivet({ actorRuntime: rivetActors, shards: 0 })).toThrow(/between 1 and 64/u);
    expect(() => EventLog.rivet({ actorRuntime: rivetActors, shards: 65 })).toThrow(/between 1 and 64/u);
    expect(() => EventLog.rivet({ actorRuntime: rivetActors, lanes: [] })).toThrow(/non-empty array/u);
    expect(() => EventLog.rivet({ actorRuntime: rivetActors, lanes: ['hot', 'hot'] })).toThrow(/duplicate lane/u);
    expect(() => EventLog.rivet({ actorRuntime: rivetActors, lanes: ['bad lane'] })).toThrow(/letters, digits/u);

    const application = app('sharded-events-app', { namespace: 'sharded-events' });
    const dbProvider = application.provide(TransactionalDatabase, Database.postgres.local({ context: 'inert' }));
    application.provide(ActorRuntime, rivetActors);
    application.provide(EventLog, EventLog.rivet({
      actorRuntime: rivetActors,
      stream: 'ORDERS_EVENTS',
      pool: 'events',
      retentionSeconds: 86_400,
      shards: 8,
      lanes: ['hot', 'bulk'],
    }));
    const orders = pgTable('orders', { id: text('id').primaryKey(), status: text('status').notNull() });
    const database = application.database.bind('primary', { provider: dbProvider, schema: { orders } });
    const OrderChanged = event('orders.changed.v1', { payload: type({ orderId: 'string', status: 'string' }) });

    expect(() => application.stream(OrderChanged, {
      database,
      retention: { maxAgeSeconds: 3600 },
      shards: 0,
      partitionBy: (payload) => payload.orderId,
      authorize: () => true,
    })).toThrow(/between 1 and 64/u);

    expect(() => application.stream(OrderChanged, {
      database,
      retention: { maxAgeSeconds: 3600 },
      lanes: ['hot', 'hot'],
      partitionBy: (payload) => payload.orderId,
      authorize: () => true,
    })).toThrow(/duplicate lane/u);

    application.stream(OrderChanged, {
      database,
      retention: { maxAgeSeconds: 3600 },
      shards: 8,
      lanes: ['hot', 'bulk'],
      partitionBy: (payload) => payload.orderId,
      authorize: () => true,
    });

    const graph = applicationGraphFor(application.composition);
    expect(graph).toBeDefined();
    const eventLogNode = graph?.nodes.find((node) => node.kind === 'provider' && node.interface === 'EventLog');
    expect(eventLogNode?.kind === 'provider' ? eventLogNode.config : undefined).toMatchObject({
      stream: 'ORDERS_EVENTS',
      pool: 'events',
      retentionSeconds: 86_400,
      shards: 8,
      lanes: ['hot', 'bulk'],
    });
    const streamNode = graph?.nodes.find((node) => node.kind === 'stream');
    expect(streamNode?.kind === 'stream' ? { shards: streamNode.shards, lanes: streamNode.lanes } : undefined).toEqual({
      shards: 8,
      lanes: ['hot', 'bulk'],
    });
  });

  test('emits shards and lanes into compiled Rivet command processors and lakehouse event consumers', async () => {
    const directory = await mkdtemp(join(await workspaceScratchRoot(), '.tmp-rivet-sharded-compile-'));
    try {
      // 1) Command processor: both createRivetEventLog and startRivetCommandProcessor receive shards & lanes.
      await mkdir(join(directory, 'migrations'));
      await writeFile(join(directory, 'migrations/0001.sql'), 'CREATE TABLE shipments (id text PRIMARY KEY, state text NOT NULL);');
      await writeFile(join(directory, 'application.ts'), `
import { ActorRuntime, app, EventLog } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';

const application = app('sharded-shipments', { namespace: 'sharded-shipments' });
const actors = ActorRuntime.rivet({ endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420', namespace: 'sharded', pool: 'actors', token: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'rivet-token', namespace: 'sharded-shipments' }, key: 'token' } });
application.provide(ActorRuntime, actors);
application.provide(EventLog, EventLog.rivet({
  actorRuntime: actors,
  stream: 'SHIPMENTS_STREAM',
  pool: 'events',
  retentionSeconds: 86_400,
  shards: 16,
  lanes: ['hot', 'bulk'],
}));
const shipments = pgTable('shipments', { id: text('id').primaryKey(), state: text('state').notNull() });
const database = application.database.postgres('primary', { schema: { shipments }, migrations: { path: './migrations' } });
application.model(shipments, { name: 'Shipment', database });
export const shipmentsApp = application.composition;
`);
      const discovered = await discoverApplicationGraphWithExports(join(directory, 'application.ts'), 'shipmentsApp');
      expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
      if (!discovered.ok) return;

      const procOutDir = join(directory, 'processors');
      const processors = await emitGeneratedApplicationProcessors({
        graph: discovered.value.graph,
        entrypoint: join(directory, 'application.ts'),
        outDir: procOutDir,
        executionTarget: 'kubernetes',
      });
      expect(processors.length).toBeGreaterThan(0);
      const processorSource = await readFile(join(procOutDir, 'primary-commands/processor.generated.ts'), 'utf8');
      expect(processorSource).toContain('createRivetEventLog({');
      expect(processorSource).toContain('startRivetCommandProcessor({');
      // Both publisher and command processor consumer receive shards: 16 and lanes: ["hot","bulk"].
      expect(processorSource.match(/shards: 16,/gu)?.length).toBe(2);
      expect(processorSource.match(/lanes: \["hot","bulk"\],/gu)?.length).toBe(2);

      // 2) Lakehouse event consumer: startRivetEventConsumer receives shards & lanes.
      const lakehouse = await discoverApplicationGraphWithExports(lakehouseEntrypoint, 'lakehouseProof');
      expect(lakehouse.ok, lakehouse.ok ? undefined : lakehouse.error.message).toBe(true);
      if (!lakehouse.ok) return;

      const shardedLakehouseGraph: ApplicationGraph = {
        ...lakehouse.value.graph,
        nodes: lakehouse.value.graph.nodes.map((node) => {
          if (node.kind === 'provider' && node.interface === 'EventLog') {
            return {
              ...node,
              implementation: 'rivet-event-log',
              config: {
                kind: 'rivet-event-log',
                stream: 'LAKEHOUSE_EVENTS',
                pool: 'events',
                retentionSeconds: 604_800,
                shards: 8,
                lanes: ['hot', 'bulk'],
              },
            };
          }
          return node;
        }),
      };

      const pubOutDir = join(directory, 'publishers');
      const publishers = await emitGeneratedApplicationLakehousePublishers({
        graph: shardedLakehouseGraph,
        entrypoint: lakehouseEntrypoint,
        outDir: pubOutDir,
        executionTarget: 'kubernetes',
      });
      const publisher = publishers[0];
      if (!publisher) throw new Error('Expected at least one emitted lakehouse publisher artifact.');
      const consumerBundle = await readFile(publisher.sourcePath, 'utf8');
      expect(consumerBundle).toContain('retentionSeconds:604800');
      expect(consumerBundle).toContain('shards:8');
      expect(consumerBundle).toContain('lanes:["hot","bulk"]');
      const env = readDeploymentEnv(publisher.resources);
      const eventLogNode = shardedLakehouseGraph.nodes.find((node) => node.kind === 'provider' && node.interface === 'EventLog');
      if (!eventLogNode || eventLogNode.kind !== 'provider') throw new Error('Expected EventLog provider node.');
      for (const expected of applicationRivetEventLogEnvironment(eventLogNode)) {
        expect(env).toContainEqual(expected);
      }
      expect(env.some((entry) => entry.name === 'ARCHIMANCY_RIVET_EVENT_RETENTION_SECONDS')).toBe(false);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 180_000);

  test('projects shards, lanes, drainLegacyStream, and non-default retentionSeconds env onto lakehouse publishers', async () => {
    const directory = await mkdtemp(join(await workspaceScratchRoot(), '.tmp-rivet-lakehouse-env-'));
    try {
      const lakehouse = await discoverApplicationGraphWithExports(lakehouseEntrypoint, 'lakehouseProof');
      expect(lakehouse.ok, lakehouse.ok ? undefined : lakehouse.error.message).toBe(true);
      if (!lakehouse.ok) return;

      const withOverrides: ApplicationGraph = {
        ...lakehouse.value.graph,
        nodes: lakehouse.value.graph.nodes.map((node) => {
          if (node.kind === 'provider' && node.interface === 'EventLog') {
            return {
              ...node,
              implementation: 'rivet-event-log',
              config: {
                kind: 'rivet-event-log',
                stream: 'LAKEHOUSE_EVENTS',
                pool: 'events',
                retentionSeconds: 86_400,
                shards: 8,
                lanes: ['hot', 'bulk'],
                drainLegacyStream: true,
              },
            };
          }
          return node;
        }),
      };

      const publishers = await emitGeneratedApplicationLakehousePublishers({
        graph: withOverrides,
        entrypoint: lakehouseEntrypoint,
        outDir: join(directory, 'publishers-overrides'),
        executionTarget: 'kubernetes',
      });
      const publisher = publishers[0];
      if (!publisher) throw new Error('Expected emitted lakehouse publisher artifact.');
      const consumerBundle = await readFile(publisher.sourcePath, 'utf8');
      expect(consumerBundle).toContain('retentionSeconds:86400');
      expect(consumerBundle).toContain('shards:8');
      expect(consumerBundle).toContain('lanes:["hot","bulk"]');
      expect(consumerBundle).toContain('drainLegacyStream:!0');
      const env = readDeploymentEnv(publisher.resources);
      expect(env).toContainEqual({ name: 'ARCHIMANCY_EVENT_TRANSPORT', value: 'rivet' });
      expect(env).toContainEqual({ name: 'ARCHIMANCY_RIVET_STREAM', value: 'LAKEHOUSE_EVENTS' });
      expect(env).toContainEqual({ name: 'ARCHIMANCY_RIVET_EVENT_POOL', value: 'events' });
      expect(env).toContainEqual({ name: 'ARCHIMANCY_RIVET_EVENT_SHARDS', value: '8' });
      expect(env).toContainEqual({ name: 'ARCHIMANCY_RIVET_EVENT_LANES', value: '["hot","bulk"]' });
      expect(env).toContainEqual({ name: 'ARCHIMANCY_RIVET_EVENT_DRAIN_LEGACY', value: 'true' });
      expect(env).toContainEqual({ name: 'ARCHIMANCY_RIVET_EVENT_RETENTION_SECONDS', value: '86400' });

      const defaultsOnly: ApplicationGraph = {
        ...lakehouse.value.graph,
        nodes: lakehouse.value.graph.nodes.map((node) => {
          if (node.kind === 'provider' && node.interface === 'EventLog') {
            return {
              ...node,
              implementation: 'rivet-event-log',
              config: {
                kind: 'rivet-event-log',
                stream: 'LAKEHOUSE_EVENTS',
                pool: 'events',
                retentionSeconds: 604_800,
              },
            };
          }
          return node;
        }),
      };

      const defaultPublishers = await emitGeneratedApplicationLakehousePublishers({
        graph: defaultsOnly,
        entrypoint: lakehouseEntrypoint,
        outDir: join(directory, 'publishers-defaults'),
        executionTarget: 'kubernetes',
      });
      const defaultPublisher = defaultPublishers[0];
      if (!defaultPublisher) throw new Error('Expected emitted default lakehouse publisher artifact.');
      const defaultEnv = readDeploymentEnv(defaultPublisher.resources);
      expect(defaultEnv).toContainEqual({ name: 'ARCHIMANCY_EVENT_TRANSPORT', value: 'rivet' });
      expect(defaultEnv).toContainEqual({ name: 'ARCHIMANCY_RIVET_STREAM', value: 'LAKEHOUSE_EVENTS' });
      expect(defaultEnv).toContainEqual({ name: 'ARCHIMANCY_RIVET_EVENT_POOL', value: 'events' });
      expect(defaultEnv.some((entry) => entry.name === 'ARCHIMANCY_RIVET_EVENT_SHARDS')).toBe(false);
      expect(defaultEnv.some((entry) => entry.name === 'ARCHIMANCY_RIVET_EVENT_LANES')).toBe(false);
      expect(defaultEnv.some((entry) => entry.name === 'ARCHIMANCY_RIVET_EVENT_DRAIN_LEGACY')).toBe(false);
      expect(defaultEnv.some((entry) => entry.name === 'ARCHIMANCY_RIVET_EVENT_RETENTION_SECONDS')).toBe(false);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }, 180_000);
});
