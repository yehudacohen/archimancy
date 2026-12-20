import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { app, applicationGraphFor, stream } from '@archimancy/archimancy';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { applicationEnvironmentScope, applicationScopedEnvironmentName } from '@archimancy/deployment-contract';
import { consolidateGeneratedApplicationReactiveResources, emitGeneratedApplicationReactive, type GeneratedApplicationReactiveResource } from '../src/application-reactive/index.js';

const Fact = stream('pool.facts.v1', { payload: type({ id: 'string' }) });
const image = 'node:22-alpine@sha256:' + '1'.repeat(64);

function application(cpu: { first?: string; second?: string } = {}) {
  const application = app('emitted-worker-pool', { namespace: 'workers' });
  const records = pgTable('stream_pool_records', { id: text('id').primaryKey() });
  const database = application.database.postgres('records', { schema: { records } });
  const facts = application.stream(Fact, { database, retention: { maxAgeSeconds: 3600 }, partitionBy: value => value.id, authorize: () => false });
  facts.onEvent({
    processor: { group: 'audit', image, concurrency: 2, resources: { requests: { cpu: cpu.first ?? '25m' }, limits: { memory: '1280Mi' } }, nodeSelector: { pool: 'workers' }, disruption: { minAvailable: 1 } },
  }, async function firstWorker(value) { void value.id; });
  facts.onEvent({
    processor: { group: 'audit', image, concurrency: 5, resources: { requests: { cpu: cpu.second ?? '25m' }, limits: { memory: '1280Mi' } }, nodeSelector: { pool: 'workers' }, disruption: { minAvailable: 1 } },
  }, async function secondWorker(value) { void value.id; });
  facts.onBatch({
    batch: { maxItems: 2, maxBytes: '1KiB', maxWait: '1s' }, ordering: 'partition',
    processor: { group: 'audit', image, resources: { requests: { cpu: '25m' }, limits: { memory: '1280Mi' } }, nodeSelector: { pool: 'workers' }, disruption: { minAvailable: 1 } },
  }, async function batchWorker(batch) { void batch.id; });
  const Record = application.model(records, { name: 'Record', database });
  Record.on.create({
    processor: { group: 'audit', image, resources: { requests: { cpu: '25m' }, limits: { memory: '1280Mi' } }, nodeSelector: { pool: 'workers' }, disruption: { minAvailable: 1 } },
  }, async function lifecycleWorker(created) { void created.identity; });
  facts.onEvent(async function ungroupedWorker(value) { void value.id; });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected worker application graph.');
  return graph;
}

function objectValue(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value)) : {};
}

function containers(resource: GeneratedApplicationReactiveResource | undefined): readonly Record<string, unknown>[] {
  const pod = objectValue(objectValue(objectValue(resource?.spec).template).spec);
  return Array.isArray(pod.containers) ? pod.containers.map(objectValue) : [];
}

describe('emitted stream processor groups', () => {
  it('emits a named group as one process artifact holding each handler\'s own runtime, placed by the Pod planner', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-worker-group-emission-'));
    try {
      const artifacts = await emitGeneratedApplicationReactive({ graph: application(), outDir, entrypoint: import.meta.filename, executionTarget: 'kubernetes' });
      const workers = artifacts.filter(artifact => artifact.kind === 'streamProcessorWorker');
      expect(workers.map(artifact => artifact.name).sort()).toEqual(['emitted-worker-pool-audit', 'emitted-worker-pool-ungrouped-worker']);
      const group = workers.find(artifact => artifact.name === 'emitted-worker-pool-audit');
      if (!group) throw new Error('Expected the group artifact.');
      expect(group.nodeId).toBe('streamProcessorGroup.audit');
      const members = group.processGroupMembers ?? [];
      expect(members).toHaveLength(4);
      expect(group.executionNodeIds).toEqual(members.map(member => member.nodeId));
      for (const member of members) {
        expect(member.scope).toBe(applicationEnvironmentScope(member.nodeId));
        expect(member.databaseConsumerNodeIds).toContain(member.nodeId);
      }
      // One image: the host entry and every member's own generated runtime.
      const files = (group.container.executionFiles?.files ?? []).filter(file => file.kind === 'entrypoint' || file.kind === 'module').map(file => file.path).sort();
      expect(files).toEqual(['members/batch-worker/runtime.mjs', 'members/first-worker/runtime.mjs', 'members/lifecycle-worker-create/runtime.mjs',
        'members/second-worker/runtime.mjs', 'runtime.mjs']);
      const host = await readFile(group.sourcePath, 'utf8');
      expect(host).toContain('./members/first-worker/runtime.mjs');
      for (const member of ['first-worker', 'second-worker']) {
        const generated = await readFile(join(dirname(group.sourcePath), 'members', member, 'stream-processor.generated.ts'), 'utf8');
        expect(generated).toContain("internalConsumer: { kind: 'processor', name: " + JSON.stringify(member) + " }");
        expect(generated).toContain('serveApplicationStreamProcessorHealth');
      }
      // One container; each handler's own variables carry its scope, so the handlers' controls do not collide.
      const deployment = group.resources.find(resource => resource.kind === 'Deployment');
      const [container] = containers(deployment);
      const env = Array.isArray(container?.env) ? container.env.map(objectValue) : [];
      const first = members.find(member => member.nodeId.endsWith('first-worker'));
      const second = members.find(member => member.nodeId.endsWith('second-worker'));
      if (!first || !second) throw new Error('Expected the event members.');
      expect(env).toContainEqual({ name: applicationScopedEnvironmentName(first.scope, 'ARCHIMANCY_PROCESSOR_CONCURRENCY'), value: '2' });
      expect(env).toContainEqual({ name: applicationScopedEnvironmentName(second.scope, 'ARCHIMANCY_PROCESSOR_CONCURRENCY'), value: '5' });
      expect(env.some(entry => entry.name === 'ARCHIMANCY_PROCESSOR_CONCURRENCY')).toBe(false);
      expect(deployment?.metadata.annotations).toBeUndefined();
      expect(group.container.command).toEqual(['node', '/app/runtime.mjs']);
      expect(container?.resources).toMatchObject({ requests: { cpu: '25m' } });

      // The planner places the group like any worker. Its Pod policy differs from the ungrouped handler's, so each keeps its own Pod.
      const resources = consolidateGeneratedApplicationReactiveResources({ graphName: 'emitted-worker-pool', artifacts });
      const deployments = resources.filter(resource => resource.kind === 'Deployment');
      expect(deployments.map(resource => [resource.metadata.name, containers(resource).length]).sort()).toEqual([
        ['emitted-worker-pool-audit', 1], ['emitted-worker-pool-ungrouped-worker', 1]]);
      expect(deployments.find(resource => resource.metadata.name === 'emitted-worker-pool-audit')?.metadata.annotations)
        .toMatchObject({ 'archimancy.com/worker-pool-members': '1' });
      // Single-replica stream processors never emit a PodDisruptionBudget that would block node drains.
      expect(resources.filter(resource => resource.kind === 'PodDisruptionBudget')).toEqual([]);
    } finally { await rm(outDir, { recursive: true, force: true }); }
  }, 120_000);

  it('accepts a group on a Local profile', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-worker-group-local-'));
    try {
      const artifacts = await emitGeneratedApplicationReactive({ graph: application(), outDir, entrypoint: import.meta.filename, executionTarget: 'local' });
      expect(artifacts.find(artifact => artifact.nodeId === 'streamProcessorGroup.audit')?.processGroupMembers).toHaveLength(4);
    } finally { await rm(outDir, { recursive: true, force: true }); }
  }, 120_000);

  it('refuses members that disagree on the shared process\'s resources', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-worker-group-refusal-'));
    try {
      await expect(emitGeneratedApplicationReactive({ graph: application({ second: '200m' }), outDir, entrypoint: import.meta.filename, executionTarget: 'kubernetes' }))
        .rejects.toThrow(/Stream processor group audit members must share/);
    } finally { await rm(outDir, { recursive: true, force: true }); }
  }, 120_000);

  it('refuses a group on an AWS profile', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'archimancy-worker-group-aws-'));
    try {
      await expect(emitGeneratedApplicationReactive({ graph: application(), outDir, entrypoint: import.meta.filename, executionTarget: 'aws-local' }))
        .rejects.toThrow(/Stream processor groups run on Local and Kubernetes/);
    } finally { await rm(outDir, { recursive: true, force: true }); }
  }, 120_000);
});
