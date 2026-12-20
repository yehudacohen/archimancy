// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { applicationImplementationRuntimeConnections } from '@archimancy/deployment-compiler';
import { expect, it } from 'vitest';
import { inheritApplicationProfileAuthority, selectedApplicationImplementationPlanAuthority } from '../src/application-profile-authority.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

it('preserves trusted discovery through a sole assembly profile without serialized provider branches', async () => {
  // This real public fixture globally provides the same PG/Hatchet instances
  // selected by its only authored profile, and declares an actual HTTP workflow.
  const entrypoint = new URL('./fixtures/native-local-http-workflow.ts', import.meta.url).pathname;
  const authored = await discoverApplicationGraphWithExports(entrypoint, 'composition');
  if (!authored.ok) throw new Error(authored.error.message);
  expect(authored.value.graph.nodes.some(node => node.kind === 'provider'
    && (node.config?.profile !== undefined || node.config?.assemblyProfile !== undefined))).toBe(false);
  expect(selectedApplicationImplementationPlanAuthority(authored.value.graph)).toBeUndefined();

  const selected = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!selected.ok) throw new Error(selected.error.message);
  const { graph, selectedImplementationPlan: plan } = selected.value;
  if (!plan) throw new Error('Missing real authored implementation plan');
  expect(plan.profile.id).toBe('local');
  expect(selectedApplicationImplementationPlanAuthority(graph)).toEqual(plan);
  const schedules = graph.nodes.filter(node => node.kind === 'schedule');
  expect(schedules).toHaveLength(1);
  const schedule = schedules[0]!;
  expect(applicationImplementationRuntimeConnections(graph, plan).find(value => value.consumerNodeId === schedule.id))
    .toMatchObject({ providerNodeId: schedule.state.nodeId, connectionEnvName: 'ARCHIMANCY_SCHEDULE_DATABASE_URL' });

  const root = await mkdtemp(join(tmpdir(), 'archimancy-single-profile-authority-'));
  try {
    const generated = await emitGeneratedApplicationReactive({ graph, entrypoint, outDir: join(root, 'selected'), executionTarget: 'local' });
    expect(generated.some(artifact => artifact.kind === 'scheduleControlWorker'
      && artifact.databaseConsumerNodeIds?.includes(schedule.id))).toBe(true);
    for (const [index, clone] of [structuredClone(graph), JSON.parse(JSON.stringify(graph))].entries()) {
      expect(selectedApplicationImplementationPlanAuthority(clone)).toBeUndefined();
      expect(inheritApplicationProfileAuthority(clone, {})).toBe(false);
      await expect(emitGeneratedApplicationReactive({ graph: clone, entrypoint, outDir: join(root, `clone-${index}`), executionTarget: 'local' }))
        .rejects.toThrow('requires trusted selected provider authority');
    }
  } finally { await rm(root, { recursive: true, force: true }); }
}, 60_000);
