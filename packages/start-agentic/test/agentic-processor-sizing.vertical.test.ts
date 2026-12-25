import { app, applicationGraphFor } from '@archimancy/archimancy';
import { agenticProfilesWith } from '@archimancy/start-agentic';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';

function sharedProcessor(options: NonNullable<Parameters<typeof agenticProfilesWith>[0]>) {
  const application = app('neutral-processor-sizing', {
    spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
    status: type({ ready: 'boolean' }),
  });
  const rows = pgTable('neutral_sizing_rows', { id: text('id').primaryKey() });
  const providers = application.include(agenticProfilesWith({ ...options, schema: { rows } }));
  application.model(rows, { name: 'NeutralSizingRows', database: providers.database });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing authored application graph.');
  const processor = graph.nodes.find((node) => node.kind === 'processor' && node.name === 'agentic-commands');
  if (processor?.kind !== 'processor') throw new Error('Missing the shared agentic-commands processor.');
  return processor;
}

const baseline = {
  replicas: 1,
  concurrency: 8,
  maxAckPending: 8,
  resources: { requests: { cpu: '15m', memory: '512Mi' }, limits: { cpu: '1', memory: '1024Mi' } },
};

describe('shared agentic processor sizing', () => {
  it('keeps the framework baseline when the application declares nothing', () => {
    expect(sharedProcessor({}).deployment).toMatchObject(baseline);
  });

  it('derives the memory request and limit (and so the heap ceiling) from a declared working set', () => {
    const { resources } = sharedProcessor({ processor: { deployment: { workingSetMiB: 512 } } }).deployment;
    expect(resources.requests.memory).toBe('512Mi');
    expect(resources.limits.memory).toBe('1024Mi');
    expect(resources.requests.cpu).toBe(baseline.resources.requests.cpu);
    // The compiler sets the processor's Node heap ceiling to 75% of this limit (768 MiB), covered by its workload sizing tests.
  });

  it('forwards stated replicas and concurrency alongside the working set', () => {
    const { deployment } = sharedProcessor({ processor: { deployment: { replicas: 2, concurrency: 4, workingSetMiB: 300 } } });
    expect(deployment).toMatchObject({ replicas: 2, concurrency: 4, resources: { requests: { memory: '320Mi' }, limits: { memory: '608Mi' } } });
  });

  it('forwards independent memoryRequestMiB and explicit resources without dropping limits', () => {
    const byField = sharedProcessor({ processor: { deployment: { workingSetMiB: 512, memoryRequestMiB: 256 } } }).deployment.resources;
    expect(byField.requests.memory).toBe('256Mi');
    expect(byField.limits.memory).toBe('1024Mi');

    const byResources = sharedProcessor({
      processor: { deployment: { resources: { requests: { cpu: '10m', memory: '192Mi' } } } },
    }).deployment.resources;
    expect(byResources).toEqual({
      requests: { cpu: '10m', memory: '192Mi' },
      limits: { cpu: '1', memory: '1024Mi' },
    });

    expect(() => sharedProcessor({ processor: { deployment: { workingSetMiB: 512, memoryRequestMiB: 1280 } } }))
      .toThrow(/WORKLOAD_MEMORY_REQUEST_EXCEEDS_LIMIT/u);
  });
});
