import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { applicationImplementationRuntimeConnections } from '@archimancy/deployment-compiler';
import { expect, it } from 'vitest';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

it('lowers local schedule state through its selected PostgreSQL slot without inventing a Kubernetes Secret', async () => {
  const entrypoint = new URL('./fixtures/local-native-schedule.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const { graph, selectedImplementationPlan: plan } = discovered.value;
  if (!plan) throw new Error('Missing selected implementation plan.');
  const schedules = graph.nodes.filter(node => node.kind === 'schedule');
  expect(schedules).toHaveLength(1);
  const schedule = schedules[0];
  if (!schedule) throw new Error('Missing schedule.');
  const slot = applicationImplementationRuntimeConnections(graph, plan)
    .find(connection => connection.consumerNodeId === schedule.id);
  expect(slot).toMatchObject({
    providerNodeId: schedule.state.nodeId, connectionEnvName: 'ARCHIMANCY_SCHEDULE_DATABASE_URL',
    runtimeAdapter: expect.stringMatching(/^@archimancy\/runtime-postgres/u),
  });
  const root = await mkdtemp(join(tmpdir(), 'archimancy-native-schedule-'));
  try {
    const artifacts = await emitGeneratedApplicationReactive({ graph, outDir: root, entrypoint, executionTarget: 'local' });
    const worker = artifacts.find(artifact => artifact.kind === 'scheduleControlWorker');
    if (!worker) throw new Error('Missing schedule-control worker.');
    expect(worker.databaseConsumerNodeIds).toContain(schedule.id);
    const source = await readFile(join(dirname(worker.sourcePath), 'gateway.generated.ts'), 'utf8');
    expect(source).toContain('ARCHIMANCY_SCHEDULE_DATABASE_URL');
    expect(JSON.stringify(worker.resources)).not.toContain('ARCHIMANCY_SCHEDULE_DATABASE_URL');
    expect(source).not.toMatch(/postgres(?:ql)?:\/\//u);
    await expect(emitGeneratedApplicationReactive({ graph, outDir: join(root, 'kubernetes'), entrypoint, executionTarget: 'kubernetes' }))
      .rejects.toThrow('requires an admitted Kubernetes connection projection');
    await expect(emitGeneratedApplicationReactive({ graph: structuredClone(graph), outDir: join(root, 'clone'), entrypoint, executionTarget: 'local' }))
      .rejects.toThrow('requires trusted selected provider authority');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60_000);
