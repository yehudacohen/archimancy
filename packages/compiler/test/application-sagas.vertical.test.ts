// typecast-file-boundary: These compiler fixtures deliberately construct and
// inspect partial graph contracts at the serialization boundary.
import { Database, TransactionalDatabase, WorkflowEngine, app, applicationGraphFor } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { type ApplicationGraph, type ApplicationWorkflowWorkerNode, validateApplicationGraph } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { workflowResources } from '../src/application-workflows/resources.js';
import {
  generatedSagaHandlerModule,
  generatedWorkerSource,
} from '../src/application-workflows/source.js';

describe('v0.9 deployed Saga workflow lowering', () => {
  it('lowers a provider-neutral Saga into the shared Hatchet worker with a fenced PostgreSQL receipt store', () => {
    const application = app('saga-lowering', { namespace: 'saga-system' });
    application.provide(TransactionalDatabase, Database.postgres({ name: 'saga-lowering-db' }));
    application.transaction.saga(
      'checkout.v1',
      {
        input: type({ orderId: 'string' }),
        output: type({ committed: 'boolean' }),
      },
      { deadline: '10m', recoveryDeadline: '12h' },
      async (_input, saga) => {
        await saga.step(
          'reserve',
          async () => ({ id: 'reservation' }),
          { compensate: async () => undefined },
        );
        await saga.commit('commit-order', async () => ({ id: 'order' }));
        return { committed: true };
      },
    );

    const graph = applicationGraphFor(application.composition) as ApplicationGraph;
    const worker = graph.nodes.find(
      (node): node is ApplicationWorkflowWorkerNode =>
        node.kind === 'workflowWorker',
    );
    expect(worker).toBeDefined();
    if (!worker) return;
    const contract = workflowContract(graph, worker);

    expect(contract.sagas).toEqual([
      expect.objectContaining({ id: 'saga.checkout.v1', name: 'checkout.v1' }),
    ]);
    // The Saga's records live in the application database on Hatchet too, never in the engine's own database.
    expect(contract.databaseConsumerNodeIds).toContain('saga.checkout.v1');

    const generated = generatedWorkerSource(contract);
    expect(generated).toContain('createDurableApplicationSagaRuntime');
    expect(generated).toContain('createPostgresApplicationSagaStore');
    expect(generated).toContain("name: \"checkout.v1\"");
    expect(generated).toContain("id: \"checkout.v1\"");
    expect(generated).toContain('const sagaRuntime = createDurableApplicationSagaRuntime');

    const saga = contract.sagas[0]!;
    expect(generatedSagaHandlerModule(saga)).toContain(
      'export function createHandler',
    );

    const resources = workflowResources(
      contract,
      'saga-worker',
      'registry.example/saga@sha256:abc',
      'sha256:abc',
      true,
    );
    const deployment = resources.find(
      (resource) => resource.kind === 'Deployment',
    );
    const containers = Reflect.get(
      Reflect.get(
        Reflect.get((deployment?.spec ?? {}) as object, 'template') as object,
        'spec',
      ) as object,
      'containers',
    ) as readonly { readonly env?: readonly Record<string, unknown>[] }[];
    const sagaEnvironment = containers[0]?.env?.find(
      (entry) => entry.name === 'ARCHIMANCY_SAGA_DATABASE_URL',
    );
    expect(sagaEnvironment).toEqual({
      name: 'ARCHIMANCY_SAGA_DATABASE_URL',
      valueFrom: {
        secretKeyRef: {
          name: 'saga-lowering-db-app',
          key: 'uri',
          optional: false,
        },
      },
    });
  });

  it('keeps Saga records in the application database behind an external Hatchet engine', () => {
    const application = app('external-saga-lowering', {
      namespace: 'saga-system',
    });
    application.provide(TransactionalDatabase, Database.postgres({ name: 'external-saga-db', namespace: 'saga-system' }));
    application.provide(WorkflowEngine, WorkflowEngine.hatchet({
      provision: false,
      namespace: 'saga-system',
      hostPort: 'hatchet.example:7070',
      apiUrl: 'https://hatchet.example',
      workerTokenSecret: {
        apiVersion: 'v1',
        kind: 'Secret',
        name: 'hatchet-worker',
        namespace: 'saga-system',
      },
    }));
    application.transaction.saga(
      'checkout.external.v1',
      {
        input: type({ orderId: 'string' }),
        output: type({ committed: 'boolean' }),
      },
      async () => ({ committed: true }),
    );
    const graph = applicationGraphFor(application.composition) as ApplicationGraph;
    const worker = graph.nodes.find(
      (node): node is ApplicationWorkflowWorkerNode =>
        node.kind === 'workflowWorker',
    );
    if (!worker) throw new Error('Expected a workflow worker');
    // Before: refused because the external engine named no database Secret of its own.
    const resources = workflowResources(workflowContract(graph, worker), 'saga-worker', 'registry.example/saga@sha256:abc', 'sha256:abc', true);
    const deployment = resources.find((resource) => resource.kind === 'Deployment');
    expect(JSON.stringify(deployment)).toContain('"name":"ARCHIMANCY_SAGA_DATABASE_URL","valueFrom":{"secretKeyRef":{"name":"external-saga-db-app","key":"uri","optional":false}}');
  });

  it('refuses an application whose Saga has no database to keep its records in', () => {
    const application = app('saga-without-database', { namespace: 'saga-system' });
    application.transaction.saga(
      'checkout.unstored.v1',
      { input: type({ orderId: 'string' }), output: type({ committed: 'boolean' }) },
      async () => ({ committed: true }),
    );
    const graph = applicationGraphFor(application.composition) as ApplicationGraph;
    // Before: the graph validated and the worker failed at start on a missing variable.
    expect(validateApplicationGraph(graph)).toContainEqual(expect.objectContaining({
      severity: 'error',
      message: expect.stringContaining('Saga checkout.unstored.v1 keeps its records in a TransactionalDatabase, and none is bound'),
    }));
  });

  it('refuses Sagas of one worker that keep their records in different databases', () => {
    const application = app('saga-split-databases', { namespace: 'saga-system' });
    const Ledger = TransactionalDatabase.named('ledger');
    application.provide(TransactionalDatabase, Database.postgres({ name: 'saga-main-db', namespace: 'saga-system' }));
    const ledger = application.provide(Ledger, Database.postgres({ name: 'saga-ledger-db', namespace: 'saga-system' }));
    const contract = { input: type({ orderId: 'string' }), output: type({ committed: 'boolean' }) };
    application.transaction.saga('checkout.main.v1', contract, async () => ({ committed: true }));
    application.transaction.saga('checkout.ledger.v1', contract, { database: ledger }, async () => ({ committed: true }));
    const graph = applicationGraphFor(application.composition) as ApplicationGraph;
    const worker = graph.nodes.find((node): node is ApplicationWorkflowWorkerNode => node.kind === 'workflowWorker');
    if (!worker) throw new Error('Expected a workflow worker');
    expect(() => workflowContract(graph, worker)).toThrow(/SAGA_STORE_DATABASE_CONFLICT/u);
  });
});
