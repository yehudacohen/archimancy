// typecast-file-boundary: test constructs minimal bound feed handles and inspects generated Kubernetes manifest env entries.
import { createServer } from 'node:http';
import {
  app,
  applicationGraphFor,
  applicationScheduleInvocationAdmission,
  WorkflowEngine,
} from '@archimancy/archimancy';
import {
  applicationFeedInternalAdmission,
  createApplicationFeedRuntimeClient,
} from '../../archimancy/src/feed-runtime.js';
import {
  type ApplicationFeedNode,
  type ApplicationGraph,
  validateApplicationGraph,
} from '@archimancy/core';
import { applicationRuntimeEndpointEnvironmentName } from '@archimancy/deployment-contract';
import { type } from 'arktype';
import { describe, expect, it } from 'vitest';
import { applicationFeedWorkerServiceUrl } from '../src/application-reactive/feed-worker.js';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { workflowWorkerRuntimeEndpoints } from '../src/application-workflows/emitter.js';
import { workflowResources } from '../src/application-workflows/resources.js';
import { generatedWorkerSource } from '../src/application-workflows/source.js';

const testSecret = 'a-stable-internal-operation-secret-at-least-32-chars';

function mockBoundFeedHandle(id: string) {
  return Object.freeze({
    kind: 'applicationFeed',
    definition: Object.freeze({ id }),
    deliver: Object.assign(
      async (_items: readonly unknown[]) => ({ accepted: 0, rejected: 0 }),
      { [Symbol.for('archimancy.applicationFeedOperation')]: { feed: id, method: 'deliver' } },
    ),
    state: Object.assign(
      async () => ({ phase: 'idle', generation: 1 }),
      { [Symbol.for('archimancy.applicationFeedOperation')]: { feed: id, method: 'state' } },
    ),
  });
}

function withFeedNode(graph: ApplicationGraph, feedId: string): ApplicationGraph {
  const feedNode: ApplicationFeedNode = {
    id: `feed.${feedId}`,
    kind: 'feed',
    name: feedId,
    stability: 'stable',
    definition: {
      id: feedId,
      name: feedId,
      poll: { every: 60 },
      mode: 'source',
      source: {
        kind: 'pull',
        adapter: {
          source: 'async () => ({ items: [] })',
        },
      },
    },
    itemSchema: {
      kind: 'jsonSchema',
      ref: { kind: 'jsonSchema', uri: `generated:feed.${feedId}.item` },
      schema: { type: 'object', properties: { sku: { type: 'string' } }, required: ['sku'] },
    },
    itemKey: { kind: 'field', field: 'sku' },
    model: { nodeId: `model.${feedId}` },
    database: {
      connectionEnvName: 'DATABASE_URL',
      secretName: 'app-db',
      secretKey: 'url',
    },
    eventLog: { nodeId: 'provider.EventLog' },
  } as unknown as ApplicationFeedNode;
  return {
    ...graph,
    nodes: [...graph.nodes, feedNode],
  };
}

describe('workflow bound feed clients (feedCaptures: bound)', () => {
  it('records feedBindings on workflow task handlers and single-step workflows, wires runtimeEndpoints, imports feed client, and emits feed worker Service URL env', () => {
    const application = app('neutral-feed-workflow', { namespace: 'neutral-ns' });
    application.provide(WorkflowEngine, WorkflowEngine.hatchet({ name: 'feed-workflows' }));

    const CatalogFeed = mockBoundFeedHandle('catalog');
    const stepHandler = async (input: { readonly sku: string }) => {
      await CatalogFeed.deliver([{ sku: input.sku }]);
      const status = await CatalogFeed.state();
      return { delivered: status.generation >= 1 };
    };

    application.workflow(
      'neutral.catalog.push.v1',
      {
        input: type({ sku: 'string' }),
        output: type({ delivered: 'boolean' }),
      },
      { __generatedBindings: { CatalogFeed } } as never,
      stepHandler as never,
    );

    const rawGraph = applicationGraphFor(application.composition);
    if (!rawGraph) throw new Error('Expected application graph.');

    const taskHandler = rawGraph.nodes.find((node) => node.kind === 'taskHandler');
    if (taskHandler?.kind !== 'taskHandler') throw new Error('Expected taskHandler node.');
    expect(taskHandler.feedBindings).toEqual([
      { alias: 'CatalogFeed', feed: { nodeId: 'feed.catalog' } },
    ]);
    expect(rawGraph.edges.some(
      (edge) => edge.from.nodeId === taskHandler.id && edge.to.nodeId === 'feed.catalog' && edge.relationship === 'dependsOn',
    )).toBe(true);

    // Without the feed node in the graph, structural validation fails closed.
    const missingFeedErrors = validateApplicationGraph(rawGraph).filter(
      (diag) => diag.severity === 'error' && diag.message.includes('must reference a registered feed node'),
    );
    expect(missingFeedErrors.length).toBeGreaterThan(0);

    // With the feed node present, compilation wires runtimeEndpoints, feedHandle, and Service URL env.
    const graphWithFeed = withFeedNode(rawGraph, 'catalog');
    const feedNode = graphWithFeed.nodes.find((node): node is ApplicationFeedNode => node.kind === 'feed' && node.id === 'feed.catalog');
    if (!feedNode) throw new Error('Expected feed node.');
    const worker = graphWithFeed.nodes.find((node) => node.kind === 'workflowWorker');
    if (worker?.kind !== 'workflowWorker') throw new Error('Expected workflowWorker node.');

    const contract = workflowContract(graphWithFeed, worker);
    const expectedEnvName = applicationRuntimeEndpointEnvironmentName('feed.catalog');
    expect(contract.feedEffects?.feeds).toEqual([
      expect.objectContaining({
        handlerId: taskHandler.id,
        alias: 'CatalogFeed',
        environmentName: expectedEnvName,
      }),
    ]);

    const runtimeEndpoints = workflowWorkerRuntimeEndpoints(contract, 'kubernetes');
    expect(runtimeEndpoints).toEqual([
      { nodeId: 'feed.catalog', environmentName: expectedEnvName },
    ]);

    const workerSource = generatedWorkerSource(contract);
    expect(workerSource).toContain("import { createApplicationFeedRuntimeClient } from '@archimancy/archimancy/feed-runtime';");
    expect(workerSource).toContain('function feedHandle(id, environmentName)');
    expect(workerSource).toContain(`feedHandle("catalog", ${JSON.stringify(expectedEnvName)})`);

    const resources = workflowResources(contract, 'feed-workflow-worker', 'example.test/worker:v1', 'sha256:0', false);
    const deployment = resources.find((entry) => entry.kind === 'Deployment');
    const containers = (deployment?.spec as {
      template?: { spec?: { containers?: Array<{ env?: Array<{ name: string; value?: string }> }> } };
    })?.template?.spec?.containers ?? [];
    const env = containers[0]?.env ?? [];
    expect(env).toContainEqual({
      name: expectedEnvName,
      value: applicationFeedWorkerServiceUrl(graphWithFeed, feedNode, contract.namespace),
    });
    expect(env.some((entry) => entry.name === 'ARCHIMANCY_INTERNAL_OPERATION_SECRET')).toBe(true);
  });

  it('rejects duplicate or empty feed aliases in taskHandler graph validation', () => {
    const application = app('neutral-feed-validation', { namespace: 'neutral-ns' });
    application.provide(WorkflowEngine, WorkflowEngine.hatchet({ name: 'feed-workflows' }));
    application.workflow(
      'neutral.noop.v1',
      { input: type({ id: 'string' }), output: type({ ok: 'boolean' }) },
      { retries: 0 },
      async () => ({ ok: true }),
    );
    const rawGraph = withFeedNode(applicationGraphFor(application.composition)!, 'catalog');
    const tampered: ApplicationGraph = {
      ...rawGraph,
      nodes: rawGraph.nodes.map((node) =>
        node.kind === 'taskHandler'
          ? {
              ...node,
              feedBindings: [
                { alias: 'CatalogFeed', feed: { nodeId: 'feed.catalog' } },
                { alias: 'CatalogFeed', feed: { nodeId: 'feed.catalog' } },
              ],
            }
          : node),
    };
    const errors = validateApplicationGraph(tampered).filter((diag) => diag.severity === 'error');
    expect(errors.some((diag) => diag.message.includes('feed aliases must be non-empty and unique'))).toBe(true);
  });

  it('emits zero feed imports, helpers, runtimeEndpoints, or env vars when no workflow task captures a feed', () => {
    const application = app('neutral-no-feed-workflow', { namespace: 'neutral-ns' });
    application.provide(WorkflowEngine, WorkflowEngine.hatchet({ name: 'plain-workflows' }));
    application.workflow(
      'neutral.plain.v1',
      { input: type({ value: 'string' }), output: type({ ok: 'boolean' }) },
      { retries: 0 },
      async () => ({ ok: true }),
    );
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected application graph.');
    const taskHandler = graph.nodes.find((node) => node.kind === 'taskHandler');
    if (taskHandler?.kind !== 'taskHandler') throw new Error('Expected taskHandler.');
    expect(taskHandler.feedBindings).toBeUndefined();

    const worker = graph.nodes.find((node) => node.kind === 'workflowWorker');
    if (worker?.kind !== 'workflowWorker') throw new Error('Expected workflowWorker.');
    const contract = workflowContract(graph, worker);
    expect(contract.feedEffects).toBeUndefined();
    expect(workflowWorkerRuntimeEndpoints(contract, 'kubernetes')).toEqual([]);

    const source = generatedWorkerSource(contract);
    expect(source).not.toContain('createApplicationFeedRuntimeClient');
    expect(source).not.toContain('function feedHandle(');
  });

  it('executes a bound feed client against a live HTTP /v1/feed endpoint with signed workflow admission', async () => {
    const received: Array<{ feed: string; action: string; items?: unknown[]; admissionSubject: string }> = [];
    const server = createServer(async (req, res) => {
      if (req.method !== 'POST' || req.url !== '/v1/feed') {
        res.statusCode = 404;
        res.end();
        return;
      }
      expect(req.headers.authorization).toBe(`Bearer ${testSecret}`);
      const chunks: Buffer[] = [];
      for await (const chunk of req) chunks.push(Buffer.from(chunk));
      const payload = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        feed: string;
        action: string;
        items?: unknown[];
        admission: string;
      };
      const verified = await applicationFeedInternalAdmission(testSecret).verify(payload.admission);
      received.push({
        feed: payload.feed,
        action: payload.action,
        ...(payload.items ? { items: payload.items } : {}),
        admissionSubject: verified.principal.identity.id,
      });
      res.setHeader('content-type', 'application/json');
      res.end(JSON.stringify({
        result: payload.action === 'deliver'
          ? { accepted: payload.items?.length ?? 0, rejected: 0 }
          : { phase: 'idle', generation: 2 },
      }));
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
    try {
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Expected TCP address.');
      const endpoint = `http://127.0.0.1:${address.port}`;
      const admission = applicationScheduleInvocationAdmission({
        applicationId: 'neutral-feed-workflow',
        environmentId: 'staging',
        definitionId: 'catalog-sync',
        instanceId: 'default',
        occurrenceId: 'occ-1',
        admittedAt: new Date().toISOString(),
        maximumAgeSeconds: 300,
        trigger: 'schedule',
      });
      const runtime = createApplicationFeedRuntimeClient({
        feed: 'catalog',
        endpoint: () => endpoint,
        internalSecret: () => testSecret,
        admission: () => admission,
      });
      const delivery = await runtime.deliver([{ sku: 'widget-1' }]);
      const state = await runtime.state();
      expect(delivery).toEqual({ accepted: 1, rejected: 0 });
      expect(state).toEqual({ phase: 'idle', generation: 2 });
      expect(received).toEqual([
        { feed: 'catalog', action: 'deliver', items: [{ sku: 'widget-1' }], admissionSubject: admission.principal.identity.id },
        { feed: 'catalog', action: 'state', admissionSubject: admission.principal.identity.id },
      ]);
    } finally {
      await new Promise<void>((resolve, reject) => server.close((err) => (err ? reject(err) : resolve())));
    }
  });
});
