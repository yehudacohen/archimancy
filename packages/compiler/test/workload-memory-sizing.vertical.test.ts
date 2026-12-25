import { describe, expect, it } from 'vitest';
import type { ApplicationGraph } from '@archimancy/core';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { workflowResources } from '../src/application-workflows/resources.js';
import {
  generatedAgentWorkerResources,
  generatedHttpWorkerResources,
  nodeHeapCeilingMiB,
  parseMemoryQuantityBytes,
  resolveWorkloadResources,
  withNodeHeapCeiling,
} from '../src/application-workload-resources.js';

const heapFlag = /--max-old-space-size=(\d+)/u;

function workflowGraph(workingSetMiB?: number, memoryRequestMiB?: number): ApplicationGraph {
  // typecast: a minimal graph holding only the fields workflow resource sizing reads.
  return {
    metadata: { name: 'sizing-fixture', namespace: 'sizing' },
    nodes: [
      {
        id: 'provider.WorkflowEngine', kind: 'provider', name: 'WorkflowEngine', stability: 'stable',
        interface: 'WorkflowEngine', implementation: 'hatchet', config: { namespace: 'sizing' },
      },
      {
        id: 'task.sizing.v1', kind: 'task', name: 'sizing.v1', stability: 'stable',
        contract: { name: 'sizing', version: 'v1', input: { jsonSchema: { type: 'object' } }, output: { jsonSchema: { type: 'object' } }, errors: [] },
      },
      {
        id: 'task-handler.sizing.v1', kind: 'taskHandler', name: 'sizing.v1', stability: 'stable',
        task: { nodeId: 'task.sizing.v1' }, workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.WorkflowEngine' },
        capabilities: [], childWorkflowBindings: [],
        retry: { mode: 'boundedExponentialBackoff', maxAttempts: 3, initialDelayMs: 1000, maxDelayMs: 30000, factor: 2 },
        executionTimeoutSeconds: 60, scheduleTimeoutSeconds: 300,
        idempotency: { required: true, keySource: 'invocation', guarantee: 'atLeastOnceRetrySafe' },
        effectBoundary: 'externalEffectsAllowed', handlerSource: 'async input => input',
      },
      {
        id: 'workflow-worker.sizing', kind: 'workflowWorker', name: 'sizing-worker', stability: 'stable',
        handlers: [{ nodeId: 'task-handler.sizing.v1' }],
        workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.WorkflowEngine' }, runtime: 'node', lifecycle: 'longLived',
        deployment: {
          replicas: 1, taskSlots: 4, durableSlots: 4, gracefulShutdownSeconds: 30, healthPort: 8080, egress: 'allowAll', scaling: { mode: 'fixed' },
          ...(workingSetMiB === undefined ? {} : { workingSetMiB }),
          ...(memoryRequestMiB === undefined ? {} : { memoryRequestMiB }),
        },
      },
    ],
    edges: [], providerRequirements: [], providerBindings: [],
  } as unknown as ApplicationGraph;
}

function workerContainer(workingSetMiB?: number, memoryRequestMiB?: number): { env: readonly { name: string; value?: string }[]; resources: { requests: { memory: string }; limits: { memory: string } } } {
  const graph = workflowGraph(workingSetMiB, memoryRequestMiB);
  const worker = graph.nodes.find((node) => node.kind === 'workflowWorker');
  if (worker?.kind !== 'workflowWorker') throw new Error('Expected workflow worker.');
  const deployment = workflowResources(workflowContract(graph, worker), 'sizing-worker', 'fixture-image', 'fixture-digest', false)
    .find((resource) => resource.kind === 'Deployment');
  // typecast: the generated Deployment's pod template; the container is looked up and checked below.
  const containers = (deployment?.spec as { template: { spec: { containers: { name: string }[] } } }).template.spec.containers;
  const container = containers.find((candidate) => candidate.name === 'worker');
  if (!container) throw new Error('Expected worker container.');
  // typecast: the generated container carries env and resources; the tests assert both.
  return container as never;
}

function heapMiB(env: readonly { name: string; value?: string }[]): number {
  const options = env.find((entry) => entry.name === 'NODE_OPTIONS')?.value ?? '';
  const match = heapFlag.exec(options);
  if (!match) throw new Error(`NODE_OPTIONS has no heap flag: ${options}`);
  return Number(match[1]);
}

describe('generated Node workload memory sizing', () => {
  it('parses Kubernetes memory quantities and derives a heap ceiling at 75% of the limit', () => {
    expect(parseMemoryQuantityBytes('512Mi')).toBe(512 * 1024 ** 2);
    expect(parseMemoryQuantityBytes('1Gi')).toBe(1024 ** 3);
    expect(parseMemoryQuantityBytes('500M')).toBe(500_000_000);
    expect(nodeHeapCeilingMiB('512Mi')).toBe(384);
    expect(nodeHeapCeilingMiB('2Gi')).toBe(1536);
    expect(() => parseMemoryQuantityBytes('1.5Qi')).toThrow(/Unsupported memory quantity/u);
    expect(() => nodeHeapCeilingMiB('8Mi')).toThrow(/too small/u);
  });

  it('keeps author NODE_OPTIONS flags and an author-chosen heap ceiling', () => {
    const limits = { memory: '1Gi' };
    expect(withNodeHeapCeiling([{ name: 'NODE_OPTIONS', value: '--enable-source-maps' }], { limits }))
      .toEqual([{ name: 'NODE_OPTIONS', value: '--enable-source-maps --max-old-space-size=768' }]);
    expect(withNodeHeapCeiling([{ name: 'A', value: '1' }], { limits }))
      .toEqual([{ name: 'A', value: '1' }, { name: 'NODE_OPTIONS', value: '--max-old-space-size=768' }]);
    expect(withNodeHeapCeiling([{ name: 'NODE_OPTIONS', value: '--max-old-space-size=100' }], { limits }))
      .toEqual([{ name: 'NODE_OPTIONS', value: '--max-old-space-size=100' }]);
  });

  it('derives request and limit from a declared working set, and lets explicit resources win', () => {
    const derived = generatedHttpWorkerResources({ workingSetMiB: 1200 });
    expect(derived.requests.memory).toBe('1216Mi');
    expect(derived.limits.memory).toBe('2400Mi');
    expect(derived.limits.cpu).toBe('1');
    expect(generatedHttpWorkerResources({ workingSetMiB: 1200, resources: { limits: { memory: '4Gi' } } }).limits.memory).toBe('4Gi');
    expect(generatedAgentWorkerResources().limits.memory).toBe('768Mi');
    expect(resolveWorkloadResources({ requests: { memory: '128Mi' }, limits: { memory: '512Mi' } }, { resources: { limits: { memory: '64Mi' } } }))
      .toEqual({ requests: { memory: '64Mi' }, limits: { memory: '64Mi' } });
  });

  it('sets the workflow worker heap ceiling from its emitted memory limit', () => {
    const baseline = workerContainer();
    expect(baseline.resources.limits.memory).toBe('512Mi');
    expect(heapMiB(baseline.env)).toBe(nodeHeapCeilingMiB('512Mi'));
    const sized = workerContainer(1200);
    expect(sized.resources.requests.memory).toBe('1216Mi');
    expect(sized.resources.limits.memory).toBe('2400Mi');
    expect(heapMiB(sized.env)).toBe(nodeHeapCeilingMiB('2400Mi'));
    expect(heapMiB(sized.env) * 1024 ** 2).toBeLessThan(parseMemoryQuantityBytes(sized.resources.limits.memory));
  });

  it('preserves CEL expression memory quantities without crashing static sizing or heap calculation', () => {
    const celLimit = '${schema.spec.profile == "dedicated" ? "1Gi" : "512Mi"}';
    const resolved = generatedHttpWorkerResources({ resources: { limits: { memory: celLimit } } });
    expect(resolved.limits.memory).toBe(celLimit);
    expect(withNodeHeapCeiling([{ name: 'A', value: '1' }], resolved)).toEqual([{ name: 'A', value: '1' }]);
  });

  it('allows lowering requests.memory independently via memoryRequestMiB or resources.requests.memory while preserving limits and heap sizing, and fails closed when request exceeds limit', () => {
    const byField = generatedHttpWorkerResources({ workingSetMiB: 1024, memoryRequestMiB: 256 });
    expect(byField.requests.memory).toBe('256Mi');
    expect(byField.limits.memory).toBe('2048Mi');

    const byResource = generatedHttpWorkerResources({ workingSetMiB: 1024, resources: { requests: { memory: '192Mi' } } });
    expect(byResource.requests.memory).toBe('192Mi');
    expect(byResource.limits.memory).toBe('2048Mi');

    const precedence = generatedHttpWorkerResources({
      workingSetMiB: 1024,
      memoryRequestMiB: 256,
      resources: { requests: { memory: '320Mi' } },
    });
    expect(precedence.requests.memory).toBe('320Mi');
    expect(precedence.limits.memory).toBe('2048Mi');

    const container = workerContainer(1024, 256);
    expect(container.resources.requests.memory).toBe('256Mi');
    expect(container.resources.limits.memory).toBe('2048Mi');
    expect(heapMiB(container.env)).toBe(nodeHeapCeilingMiB('2048Mi'));

    expect(() => generatedHttpWorkerResources({ workingSetMiB: 512, memoryRequestMiB: 1280 }))
      .toThrow(/WORKLOAD_MEMORY_REQUEST_EXCEEDS_LIMIT/u);
    expect(() => generatedHttpWorkerResources({ resources: { requests: { memory: '2Gi' }, limits: { memory: '1Gi' } } }))
      .toThrow(/WORKLOAD_MEMORY_REQUEST_EXCEEDS_LIMIT/u);
    expect(() => generatedHttpWorkerResources({ resources: { requests: { memory: '768Mi' } } }))
      .toThrow(/WORKLOAD_MEMORY_REQUEST_EXCEEDS_LIMIT/u);
  });
});
