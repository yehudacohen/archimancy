import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { ActorRuntime, app, applicationGraphFor, EventLog } from '@archimancy/archimancy';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { generatedApplicationEventLogPublisherSource } from '../src/application-event-log-runtime-source.js';
import { emitGeneratedApplicationProcessors } from '../src/application-processors/index.js';

const token = { secret: { apiVersion: 'v1', kind: 'Secret', name: 'rivet-token', namespace: 'tests' }, key: 'token' } as const;

function rivetGraph(name: string) {
  const application = app(name, { namespace: 'tests' });
  const actors = ActorRuntime.rivet({ endpoint: 'http://rivet.tests.svc.cluster.local:6420', token });
  application.provide(ActorRuntime, actors);
  application.provide(EventLog, EventLog.rivet({ actorRuntime: actors, stream: 'RECORDS' }));
  const records = pgTable('rivet_records', { id: text('id').primaryKey() });
  const database = application.database.postgres('records', { schema: { records } });
  const Record = application.model(records, { name: 'RivetRecord', database });
  Record.create.beforeCommit({ history: true }, async function beforeCommit() {});
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected processor graph.');
  return graph;
}

describe('generated command processors on EventLog.rivet', () => {
  it('consume and relay through Rivet streams with no JetStream code or resources', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-processor-rivet-'));
    try {
      const graph = rivetGraph('processor-rivet');
      const provider = graph.nodes.find(node => node.kind === 'provider' && node.interface === 'EventLog');
      expect(provider).toMatchObject({ implementation: 'rivet-event-log', config: { stream: 'RECORDS', pool: 'events', retentionSeconds: 604_800 } });
      const [artifact] = await emitGeneratedApplicationProcessors({ graph, outDir: root, entrypoint: import.meta.filename, executionTarget: 'kubernetes' });
      if (!artifact) throw new Error('Expected emitted processor.');
      const source = await readFile(join(dirname(artifact.sourcePath), 'processor.generated.ts'), 'utf8');
      expect(source).toContain("import { startRivetCommandProcessor } from '@archimancy/runtime-rivet/command-processor';");
      expect(source).toContain("pool: requiredEnv('ARCHIMANCY_RIVET_EVENT_POOL')");
      expect(source).toContain('retentionSeconds: 604800');
      expect(source).not.toContain('runtime-nats');
      expect(source).not.toContain('ARCHIMANCY_NATS_');
      expect(artifact.resources.map(resource => resource.kind)).not.toContain('Stream');
      expect(artifact.resources.map(resource => resource.kind)).not.toContain('Consumer');
      const deployment = artifact.resources.find(resource => resource.kind === 'Deployment');
      const environment = JSON.stringify(deployment?.spec);
      expect(environment).toContain('"name":"ARCHIMANCY_EVENT_TRANSPORT","value":"rivet"');
      expect(environment).toContain('"name":"ARCHIMANCY_RIVET_STREAM","value":"RECORDS"');
      expect(environment).not.toContain('ARCHIMANCY_NATS_');
      const policy = artifact.resources.find(resource => resource.kind === 'NetworkPolicy');
      expect(JSON.stringify(policy?.spec)).toContain('"port":6420');
    } finally { await rm(root, { recursive: true, force: true }); }
  }, 120_000);

  it('emits client-only EventLog.rivet mode for cluster publishers and host mode for local dev', () => {
    const kube = generatedApplicationEventLogPublisherSource({
      executionTarget: 'kubernetes',
      variableName: 'eventLog',
      connectionName: 'gateway',
      transport: { kind: 'rivet', retentionSeconds: 604_800 },
    });
    expect(kube.declarationSource).toContain('mode: "client"');

    const aws = generatedApplicationEventLogPublisherSource({
      executionTarget: 'aws',
      variableName: 'eventLog',
      connectionName: 'gateway',
      transport: { kind: 'rivet', retentionSeconds: 604_800 },
    });
    expect(aws.declarationSource).toContain('mode: "client"');

    const local = generatedApplicationEventLogPublisherSource({
      executionTarget: 'local',
      variableName: 'eventLog',
      connectionName: 'gateway',
      transport: { kind: 'rivet', retentionSeconds: 604_800 },
    });
    expect(local.declarationSource).toContain('mode: "host"');
  });
});
