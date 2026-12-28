// typecast-file-boundary: synthetic graph fixture injects a long-lived stream node to test retention capping.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ActorRuntime, app, applicationGraphFor, EventLog, ObjectStorage } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { emitGeneratedApplicationProcessors } from '../src/application-processors/index.js';

const token = { secret: { apiVersion: 'v1', kind: 'Secret', name: 'rivet-token', namespace: 'demo-ns' }, key: 'token' } as const;

describe('command processor bookkeeping archive & compaction wiring', { timeout: 60_000 }, () => {
  it('wires S3 ObjectStorage env, NetworkPolicy egress, archive-before-drop, and model_changes compaction into command processors', async () => {
    const application = app('bookkeeping-archive-demo', { namespace: 'demo-ns' });
    const actors = ActorRuntime.rivet({ endpoint: 'http://rivet.demo-ns.svc.cluster.local:6420', token });
    application.provide(ActorRuntime, actors);
    application.provide(EventLog, EventLog.rivet({ actorRuntime: actors, stream: 'ITEMS' }));
    application.provide(ObjectStorage, {
      kind: 's3',
      bucket: 'demo-objects-bucket',
      region: 'us-east-1',
      prefix: 'staging',
    });
    const items = pgTable('archive_items', { id: text('id').primaryKey() });
    const database = application.database.postgres('items', { schema: { items } });
    const Item = application.model(items, { name: 'ArchiveItem', database });
    Item.create.beforeCommit({ history: true }, async function beforeCommit() {});
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected processor graph.');

    const root = await mkdtemp(join(tmpdir(), 'archimancy-proc-archive-'));
    try {
      const [artifact] = await emitGeneratedApplicationProcessors({
        graph,
        outDir: root,
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      });
      if (!artifact) throw new Error('expected one processor artifact');

      const deployment = artifact.resources.find(resource => resource.kind === 'Deployment');
      const deploymentSpec = JSON.stringify(deployment?.spec);
      expect(deploymentSpec).toContain('"name":"ARCHIMANCY_OBJECT_STORAGE_BUCKET","value":"demo-objects-bucket"');
      expect(deploymentSpec).toContain('"name":"ARCHIMANCY_OBJECT_STORAGE_REGION","value":"us-east-1"');
      expect(deploymentSpec).toContain('"name":"ARCHIMANCY_OBJECT_STORAGE_PREFIX","value":"staging"');

      const networkPolicy = artifact.resources.find(resource => resource.kind === 'NetworkPolicy');
      const policySpec = JSON.stringify(networkPolicy?.spec);
      expect(policySpec).toContain('"port":443');
      expect(policySpec).toContain('"port":80');

      const generated = await readFile(join(dirname(artifact.sourcePath), 'processor.generated.ts'), 'utf8');
      expect(generated).toContain('resolveBookkeepingArchiveFromEnvironment');
      expect(generated).toContain('archivePostgresCommandBookkeepingPartitions');
      expect(generated).toContain('onPartitionArchived: async () =>');
      expect(generated).toContain('daysAhead: 0');
      expect(generated).toContain('requireArchive: Boolean(bookkeepingArchive)');
      expect(generated).toContain('compactPostgresModelChangesToFrontier');
      expect(generated).toContain('declaredProcessors:');
      expect(generated).toContain('2 * 60 * 60');
      expect(generated).toContain('"replayWindowSeconds":86400');
      expect(generated).toContain('"auditWindowSeconds":86400');
      expect(generated).toContain('"publishedOutboxWindowSeconds":43200');
      expect(generated).toContain('"publicStreamWindowSeconds":86400');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('caps hot PostgreSQL publicStreamWindowSeconds at 24h when ObjectStorage cold archival is enabled even if a stream declares 30d retention', async () => {
    const application = app('signal-retention-demo', { namespace: 'demo-ns' });
    const actors = ActorRuntime.rivet({ endpoint: 'http://rivet.demo-ns.svc.cluster.local:6420', token });
    application.provide(ActorRuntime, actors);
    application.provide(EventLog, EventLog.rivet({ actorRuntime: actors, stream: 'ITEMS' }));
    application.provide(ObjectStorage, {
      kind: 's3',
      bucket: 'demo-objects-bucket',
      region: 'us-east-1',
    });
    const items = pgTable('signal_items', { id: text('id').primaryKey() });
    const database = application.database.postgres('items', { schema: { items } });
    const Item = application.model(items, { name: 'SignalItem', database });
    Item.create.beforeCommit({ history: true }, async function beforeCommit() {});
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected processor graph.');
    // Inject a 30-day stream node (as signal streams declare) to verify hot OLTP retention stays capped at 24h.
    const graphWithLongStream = {
      ...graph,
      nodes: [
        ...graph.nodes,
        {
          id: 'stream.long-lived-signal',
          kind: 'stream',
          name: 'long-lived-signal',
          version: 'v1',
          authority: 'postgres-outbox',
          delivery: 'at-least-once',
          replay: 'supported',
          retention: { maxAgeSeconds: 30 * 24 * 60 * 60 },
          partitioning: 'declared',
          compatibility: 'versioned-schema',
          authorization: 'application-defined',
          database: { name: 'items', provider: 'postgres', connectionEnvName: 'DB_URL' },
          partitionSource: '() => "p"',
          authorizationSource: '() => false',
          payload: { name: 'signal', version: 'v1', jsonSchema: { type: 'object' } },
        } as unknown as (typeof graph.nodes)[number],
      ],
    };

    const root = await mkdtemp(join(tmpdir(), 'archimancy-proc-stream-cap-'));
    try {
      const [artifact] = await emitGeneratedApplicationProcessors({
        graph: graphWithLongStream,
        outDir: root,
        entrypoint: import.meta.filename,
        executionTarget: 'kubernetes',
      });
      if (!artifact) throw new Error('expected one processor artifact');
      const generated = await readFile(join(dirname(artifact.sourcePath), 'processor.generated.ts'), 'utf8');
      expect(generated).toContain('"publicStreamWindowSeconds":86400');
      expect(generated).not.toContain('2592000');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
