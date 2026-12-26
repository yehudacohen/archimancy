import type { ApplicationGraph, ApplicationGraphNode, ApplicationImplementationPlan } from '@archimancy/core';
import { type ApplicationRuntimeArtifact, applicationRuntimeArtifactId } from '@archimancy/deployment-contract';
import { describe, expect, test } from 'vitest';
import { applicationLocalWorkloadDatabaseAccess } from '../src/local-workload-database-access.js';

function modelNode(id: string, name: string, tableName: string): ApplicationGraphNode {
  return {
    id,
    kind: 'model',
    name,
    runtime: {
      tableName,
      nativeRelational: {
        schema: 'public',
        identity: { property: 'id', column: 'id' },
        columns: [{ property: 'id', column: 'id', logicalType: 'string', nullable: false }],
      },
    },
  } as unknown as ApplicationGraphNode;
}

function makeFixture(options: {
  readonly modelBindings?: readonly { readonly identifier: string; readonly model: { readonly nodeId: string }; readonly access?: 'read' | 'write' }[];
  readonly editModels?: readonly { readonly nodeId: string }[];
  readonly createOnlyModels?: readonly { readonly nodeId: string }[];
}) {
  const order = modelNode('model.order', 'Order', 'orders');
  const ledger = modelNode('model.ledger', 'Ledger', 'ledger_entries');
  const reference = modelNode('model.reference', 'Reference', 'reference_rates');

  const handler = {
    id: 'commandHandler.order.place',
    kind: 'commandHandler',
    name: 'Order.place',
    model: { nodeId: 'model.order' },
    command: { nodeId: 'command.order.place' },
    transaction: {
      models: [
        { nodeId: 'model.order' },
        { nodeId: 'model.ledger' },
        { nodeId: 'model.reference' },
      ],
      ...(options.modelBindings ? { modelBindings: options.modelBindings } : {}),
      ...(options.editModels ? { editModels: options.editModels } : {}),
      ...(options.createOnlyModels ? { createOnlyModels: options.createOnlyModels } : {}),
      history: [],
      outbox: [],
    },
  } as unknown as ApplicationGraphNode;

  const processor = {
    id: 'processor.order',
    kind: 'processor',
    name: 'order-processor',
    handlers: [{ nodeId: 'commandHandler.order.place' }],
  } as unknown as ApplicationGraphNode;

  const gateway = {
    id: 'gateway.order',
    kind: 'gateway',
    name: 'order-gateway',
    commands: [{ handler: { nodeId: 'commandHandler.order.place' } }],
  } as unknown as ApplicationGraphNode;

  const server = {
    id: 'server.web',
    kind: 'server',
    name: 'web',
    routes: [{
      path: '/orders',
      functionNative: {
        operationBindings: [{ handler: { nodeId: 'commandHandler.order.place' } }],
      },
    }],
  } as unknown as ApplicationGraphNode;

  const graph = {
    apiVersion: 'archimancy.appGraph/v1alpha1',
    metadata: { name: 'example-app', namespace: 'example-ns' },
    nodes: [order, ledger, reference, handler, processor, gateway, server],
    edges: [],
  } as unknown as ApplicationGraph;

  const plan = {
    schemaVersion: 'archimancy.implementationPlan/v1alpha1',
    application: 'example-app',
    profile: { id: 'local' },
    implementations: [],
    bindings: [],
    dependencies: [],
  } as unknown as ApplicationImplementationPlan;

  const accessFor = (artifact: ApplicationRuntimeArtifact) => {
    const artifactId = applicationRuntimeArtifactId(artifact);
    const result = applicationLocalWorkloadDatabaseAccess({
      graph,
      plan,
      artifacts: [artifact],
      consumers: ['model.order', 'model.ledger', 'model.reference'].map((consumerNodeId) => ({
        artifactId,
        connection: {
          consumerNodeId,
          consumerKind: 'model' as const,
          connectionEnvName: 'ARCHIMANCY_DATABASE_MAIN_URL',
          providerNodeId: 'provider.database.main',
          aliasPath: ['main'],
          bindingId: 'database.main',
          implementationId: 'impl.database.main',
          configurationDigest: `sha256:${'0'.repeat(64)}`,
          runtimeAdapter: '@archimancy/runtime-postgres',
        },
      })),
    });
    return Object.fromEntries(result.tables.map((entry) => [entry.table, entry.access]));
  };

  return { accessFor };
}

describe('commandHandler transaction.models write grants', () => {
  test('grants write access on secondary transaction participant models across commandHandler, processor, gateway, and server operationBindings while keeping read-only participants read', () => {
    const { accessFor } = makeFixture({
      modelBindings: [
        { identifier: 'Order', model: { nodeId: 'model.order' }, access: 'write' },
        { identifier: 'Ledger', model: { nodeId: 'model.ledger' }, access: 'write' },
        { identifier: 'Reference', model: { nodeId: 'model.reference' }, access: 'read' },
      ],
    });

    const artifacts: readonly ApplicationRuntimeArtifact[] = [
      { role: 'commandHandler', nodeId: 'commandHandler.order.place', name: 'order-handler' } as unknown as ApplicationRuntimeArtifact,
      { role: 'processor', nodeId: 'processor.order', name: 'order-processor' } as unknown as ApplicationRuntimeArtifact,
      { role: 'gateway', nodeId: 'gateway.order', name: 'order-gateway' } as unknown as ApplicationRuntimeArtifact,
      { role: 'server', nodeId: 'server.web', name: 'web' } as unknown as ApplicationRuntimeArtifact,
    ];

    for (const artifact of artifacts) {
      expect(accessFor(artifact)).toMatchObject({
        orders: 'write',
        ledger_entries: 'write',
        reference_rates: 'read',
      });
    }
  });

  test('grants write access for unannotated participants and when editModels or createOnlyModels overrides a read binding', () => {
    const unannotated = makeFixture({});
    const processor = { role: 'processor', nodeId: 'processor.order', name: 'order-processor' } as unknown as ApplicationRuntimeArtifact;
    expect(unannotated.accessFor(processor)).toMatchObject({
      orders: 'write',
      ledger_entries: 'write',
      reference_rates: 'write',
    });

    const overridden = makeFixture({
      modelBindings: [
        { identifier: 'Ledger', model: { nodeId: 'model.ledger' }, access: 'read' },
        { identifier: 'Reference', model: { nodeId: 'model.reference' }, access: 'read' },
      ],
      createOnlyModels: [{ nodeId: 'model.ledger' }],
      editModels: [{ nodeId: 'model.reference' }],
    });
    expect(overridden.accessFor(processor)).toMatchObject({
      orders: 'write',
      ledger_entries: 'write',
      reference_rates: 'write',
    });
  });

  test('keeps a participant writable when modelBindings has both a read and a write binding for it', () => {
    const { accessFor } = makeFixture({
      modelBindings: [
        { identifier: 'LedgerRead', model: { nodeId: 'model.ledger' }, access: 'read' },
        { identifier: 'LedgerWrite', model: { nodeId: 'model.ledger' }, access: 'write' },
        { identifier: 'Reference', model: { nodeId: 'model.reference' }, access: 'read' },
      ],
    });
    const gateway = { role: 'gateway', nodeId: 'gateway.order', name: 'order-gateway' } as unknown as ApplicationRuntimeArtifact;
    expect(accessFor(gateway)).toMatchObject({
      orders: 'write',
      ledger_entries: 'write',
      reference_rates: 'read',
    });
  });
});
