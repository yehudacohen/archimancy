import type { ApplicationGraph } from '@archimancy/core';
import { createApplicationTaskQueryRuntime } from '@archimancy/archimancy/task-query-runtime';
import { describe, expect, it } from 'vitest';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { generatedWorkerSource } from '../src/application-workflows/source.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const cursorSecret = 'step-view-cursor-secret-with-at-least-32-bytes';

// A workflow step captures a view handle. The generated worker replaces the capture with the handle its query runtime
// binds, so that binding must keep the public view contract: calling the view returns an invocation the step can
// snapshot, preload or await.
describe('workflow step view handle', () => {
  it('binds a captured view to a handle with the public snapshot contract', async () => {
    const entrypoint = new URL('./fixtures/workflow-step-view-handle/application.ts', import.meta.url).pathname;
    const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', {});
    if (!discovered.ok) throw new Error(discovered.error.message);
    const graph: ApplicationGraph = discovered.value.graph;
    const worker = graph.nodes.find((node) => node.kind === 'workflowWorker');
    if (worker?.kind !== 'workflowWorker') throw new Error('Expected a workflow worker.');
    const handler = graph.nodes.find((node) => node.kind === 'taskHandler'
      && (node.queries ?? []).some((binding) => binding.alias === 'PendingEntries'));
    if (handler?.kind !== 'taskHandler') throw new Error('Expected the step to bind the captured view.');

    const contract = workflowContract(graph, worker);
    const aliases = contract.queryEffects?.aliases[handler.id];
    expect(aliases).toEqual({ PendingEntries: expect.any(String) });
    const source = generatedWorkerSource(contract);
    // The step's capture is the query runtime's binding for its alias.
    expect(source).toContain('execution.queries["PendingEntries"]');

    const begin = source.indexOf('const queryRuntime = createApplicationTaskQueryRuntime({');
    expect(begin).toBeGreaterThan(0);
    const snippet = source.slice(begin, source.indexOf('\n});', begin) + 4);
    const queryId = aliases?.PendingEntries ?? '';
    const requests: unknown[] = [];
    // typecast: new Function returns any; the generated snippet returns the task query runtime the worker builds, which the test then drives through its public handle.
    const runtime = new Function('createApplicationTaskQueryRuntime', 'requiredEnv', 'runtimeEndpoint', `${snippet}\nreturn queryRuntime;`)(
      (options: Parameters<typeof createApplicationTaskQueryRuntime>[0]) => createApplicationTaskQueryRuntime({
        ...options,
        fetch: Object.assign(async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
          requests.push(JSON.parse(String(init?.body)).input);
          return Response.json({
            kind: 'snapshot', protocol: 'archimancy.query/v1alpha1', query: queryId, inputKey: 'entries',
            value: { ids: ['entry-1', 'entry-2'] }, cursor: 'cursor-1', capability: 'resumableInvalidation',
            generatedAt: '2026-12-11T00:00:00.000Z',
          });
        }, { preconnect() {} }),
      }),
      () => cursorSecret,
      (base: string, _environment: string, path: string) => base + path,
    ) as ReturnType<typeof createApplicationTaskQueryRuntime>;
    const PendingEntries = runtime.bind(aliases ?? {}, { id: 'entry-reader', authorizationVersion: 'v1' }).PendingEntries;
    if (!PendingEntries) throw new Error('Expected the bound view.');

    // What the step's own code does with the view.
    const snapshot = await PendingEntries({ limit: 2 }).snapshot();
    expect(snapshot).toMatchObject({ kind: 'snapshot', query: queryId, value: { ids: ['entry-1', 'entry-2'] }, cursor: 'cursor-1' });
    await expect(PendingEntries({ limit: 2 }).preload()).resolves.toEqual({ ids: ['entry-1', 'entry-2'] });
    await expect(PendingEntries({ limit: 2 })).resolves.toEqual({ ids: ['entry-1', 'entry-2'] });
    expect(requests).toEqual([{ limit: 2 }, { limit: 2 }, { limit: 2 }]);
  }, 120_000);
});
