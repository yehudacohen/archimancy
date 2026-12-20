// Genuine neutral authoring and the normal selected-contract projection.
// mkdir and the subsequent emitter are inert boundaries; no SDK target build.
import { app, applicationGraphFor, WorkflowEngine } from '@archimancy/archimancy';
import type { ApplicationLocalPrivateConfiguration } from '@archimancy/deployment-compiler/implementation-contributions';
import { type } from 'arktype';
import { afterEach, expect, it, vi } from 'vitest';
import { applicationWorkflowCompilationEntries, emitGeneratedApplicationWorkflows } from '../src/application-workflows/index.js';
import { withLocalRuntimeArtifactSelection } from '../src/pipeline/local-runtime-artifact-selection.js';

const boundary = vi.hoisted(() => ({
  mkdir: vi.fn<(...args: unknown[]) => Promise<void>>(),
  emit: vi.fn<typeof import('../src/application-workflows/emitter.js').emitWorkflowWorkers>(),
}));
vi.mock('node:fs/promises', async original => ({
  ...await original<typeof import('node:fs/promises')>(), mkdir: boundary.mkdir,
}));
vi.mock('../src/application-workflows/emitter.js', async original => ({
  ...await original<typeof import('../src/application-workflows/emitter.js')>(), emitWorkflowWorkers: boundary.emit,
}));
afterEach(() => { boundary.mkdir.mockReset(); boundary.emit.mockReset(); });

function authored() {
  const application = app('neutral-contract-preparation', { namespace: 'neutral-system' });
  application.provide(WorkflowEngine, WorkflowEngine.hatchet({
    provision: false, namespace: 'neutral-system',
    hostPort: 'neutral-engine:7070', apiUrl: 'http://neutral-engine:8080',
    workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'neutral-reference-only', namespace: 'neutral-system' },
  }));
  for (const group of ['alpha', 'beta']) application.workflow('neutral.' + group + '.v1', {
    input: type({ value: 'string' }), output: type({ value: 'string' }),
  }, { retries: 1, worker: { group, replicas: 1, taskSlots: 1 } }, async input => input);
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw Error('NEUTRAL_GRAPH_MISSING');
  return graph;
}

it('derives the real complete workflow roster and original provider ownership without directory creation or emitter work', () => {
  const graph = authored(), entries = applicationWorkflowCompilationEntries({ graph });
  expect(entries).toHaveLength(2); expect(entries.map(row => row.ownsProvider)).toEqual([true, false]);
  expect(entries.map(row => row.contract.worker.id)).toEqual(graph.nodes.filter(node => node.kind === 'workflowWorker').map(node => node.id));
  expect(new Set(entries.map(row => row.contract.provider.id)).size).toBe(1);
  for (const entry of entries) {
    expect(entry.contract.graph).toBe(graph); expect(entry.contract.executionTarget).toBe('kubernetes');
    expect(Object.isFrozen(entry)).toBe(true);
  }
  expect(Object.isFrozen(entries)).toBe(true);
  expect(boundary.mkdir).not.toHaveBeenCalled(); expect(boundary.emit).not.toHaveBeenCalled();
});

it('keeps the original prepared graph, mode, paths and configuration membership across the mkdir await', async () => {
  const graph = authored(), privateConfiguration: ApplicationLocalPrivateConfiguration[] = [];
  let release: () => void = () => {};
  const gate = new Promise<void>(resolve => { release = resolve; });
  boundary.mkdir.mockImplementation(() => gate); boundary.emit.mockResolvedValue([]);
  const options: Parameters<typeof emitGeneratedApplicationWorkflows>[0] = {
    graph, outDir: '/private/neutral-original', entrypoint: '/private/neutral-authored.ts', privateConfiguration,
  };
  const pending = emitGeneratedApplicationWorkflows(options);
  try {
    expect(boundary.mkdir).toHaveBeenCalledWith('/private/neutral-original', { recursive: true });
    Reflect.set(options, 'graph', { ...graph, nodes: [] });
    Reflect.set(options, 'outDir', '/private/neutral-replacement');
    Reflect.set(options, 'entrypoint', '/private/neutral-replacement.ts');
    Reflect.set(options, 'executionTarget', 'local');
    Reflect.set(options, 'packRetainedRuntime', true);
    release(); await pending;
    expect(boundary.emit).toHaveBeenCalledTimes(1);
    const selected = boundary.emit.mock.calls[0]; if (!selected) throw Error('NEUTRAL_EMISSION_MISSING');
    expect(selected[0]).toHaveLength(2);
    expect(selected[0].every(row => row.contract.graph === graph)).toBe(true);
    expect(selected[1]).toEqual({
      outDir: '/private/neutral-original', applicationEntrypoint: '/private/neutral-authored.ts',
      executionTarget: 'kubernetes', packRetainedRuntime: false, privateConfiguration: [],
    });
    expect(selected[1].privateConfiguration).not.toBe(privateConfiguration);
  } finally { release(); await pending; }
});

it('skips unselected workflow contracts during selective local artifact refresh while preserving provider ownership', async () => {
  const graph = authored();
  const workers = graph.nodes.filter(node => node.kind === 'workflowWorker');
  expect(workers).toHaveLength(2);
  const [alpha, beta] = workers;
  if (!alpha || !beta) throw Error('NEUTRAL_WORKERS_MISSING');
  // Corrupt the unselected alpha worker's handler reference so constructing its
  // contract would throw immediately if selective filtering ran after workflowContract.
  const corruptedAlphaGraph = {
    ...graph,
    nodes: graph.nodes.map(node => node.id === alpha.id && node.kind === 'workflowWorker'
      ? { ...node, handlers: [{ nodeId: 'taskHandler.missing.unselected' }] } : node),
  };

  const skipped = await withLocalRuntimeArtifactSelection(['reactive:gateway.neutral'], () =>
    emitGeneratedApplicationWorkflows({
      graph: corruptedAlphaGraph,
      outDir: '/private/neutral-selective-none',
      entrypoint: '/private/neutral-authored.ts',
      executionTarget: 'local',
    }));
  expect(skipped).toEqual([]);
  expect(boundary.mkdir).not.toHaveBeenCalled();
  expect(boundary.emit).not.toHaveBeenCalled();

  boundary.mkdir.mockResolvedValue(undefined);
  boundary.emit.mockResolvedValue([]);
  await withLocalRuntimeArtifactSelection([`workflow:${beta.id}`], () =>
    emitGeneratedApplicationWorkflows({
      graph: corruptedAlphaGraph,
      outDir: '/private/neutral-selective-beta',
      entrypoint: '/private/neutral-authored.ts',
      executionTarget: 'local',
    }));
  expect(boundary.emit).toHaveBeenCalledTimes(1);
  const selected = boundary.emit.mock.calls[0]?.[0];
  expect(selected).toHaveLength(1);
  expect(selected?.[0]?.contract.worker.id).toBe(beta.id);
  expect(selected?.[0]?.ownsProvider).toBe(false);
});
