import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { generatedApplicationFetchGatewayModules } from '../src/application-fetch-gateway/index.js';
import { emitGeneratedApplicationReactive, streamProcessorWorkflowContract } from '../src/application-reactive/index.js';
import { applicationHatchetScheduleBindings } from '../src/application-schedule-hatchet.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

it('threads the existing local target through actual stream and scheduler credential consumers', async () => {
  const entrypoint = new URL('./fixtures/native-local-workflow-credential-consumers.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
  if (!discovered.ok) throw new Error(discovered.error.message);
  const graph = discovered.value.graph;
  const processor = graph.nodes.find(node => node.kind === 'streamProcessor' && node.name === 'native-credential-target');
  if (processor?.kind !== 'streamProcessor') throw new Error('Missing captured public stream workflow calls');
  expect(streamProcessorWorkflowContract(graph, processor, 'default', 'local')?.provider.interface).toBe('WorkflowEngine');
  expect(applicationHatchetScheduleBindings(graph, 'local')).toHaveLength(1);
  expect(generatedApplicationFetchGatewayModules(graph, { surface: 'schedules', executionTarget: 'local' })).toBeDefined();
  const output = await mkdtemp(join(tmpdir(), 'archimancy-workflow-target-'));
  try {
    // Exercise both owning emitters: omitting target at either internal call
    // re-enters the Kubernetes guard and fails this real source compilation.
    const artifacts = await emitGeneratedApplicationReactive({ graph, entrypoint, outDir: output, executionTarget: 'local' });
    expect(artifacts.some(artifact => artifact.kind === 'streamProcessorWorker')).toBe(true);
    expect(artifacts.some(artifact => artifact.kind === 'scheduleControlWorker')).toBe(true);
  } finally { await rm(output, { recursive: true, force: true }); }
  // Omitting mode preserves the existing Kubernetes credential/alias guard.
  expect(() => streamProcessorWorkflowContract(graph, processor, 'default')).toThrow(/selected assembly/u);
  expect(() => applicationHatchetScheduleBindings(graph)).toThrow(/selected assembly/u);
  expect(() => generatedApplicationFetchGatewayModules(graph, { surface: 'schedules' })).toThrow(/selected assembly/u);
  for (const clone of [structuredClone(graph), JSON.parse(JSON.stringify(graph))]) {
    expect(() => streamProcessorWorkflowContract(clone, processor, 'default', 'local')).toThrow();
    expect(() => applicationHatchetScheduleBindings(clone, 'local')).toThrow();
  }
}, 60_000);
