import {
  type ApplicationGraph,
  type ApplicationGraphNode,
  type ApplicationImplementationPlan,
  applicationImplementationPlanVersion,
} from '@archimancy/core';
import { type ApplicationRuntimeArtifact, type ApplicationRuntimeArtifactRole, applicationRuntimeArtifactId } from '@archimancy/deployment-contract';
import { describe, expect, test } from 'vitest';
import { applicationLocalWorkloadDatabaseAccess } from '../src/local-workload-database-access.js';

function runtimeArtifact(role: ApplicationRuntimeArtifactRole, nodeId: string, name: string): ApplicationRuntimeArtifact {
  return {
    role,
    nodeId,
    name,
    source: `/private/inert/${name}.mjs`,
    digest: `sha256:${'a'.repeat(64)}`,
  };
}

function modelNode(id: string, name: string, tableName: string): ApplicationGraphNode {
  // typecast: minimal model node fixture supplying only the fields read by workload database access inference.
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
  readonly omitTransaction?: boolean;
  readonly modelBindings?: readonly { readonly identifier: string; readonly model: { readonly nodeId: string }; readonly access?: 'read' | 'write' }[];
  readonly editModels?: readonly { readonly nodeId: string }[];
  readonly createOnlyModels?: readonly { readonly nodeId: string }[];
}) {
  const order = modelNode('model.order', 'Order', 'orders');
  const ledger = modelNode('model.ledger', 'Ledger', 'ledger_entries');
  const reference = modelNode('model.reference', 'Reference', 'reference_rates');

  // typecast: minimal commandHandler node fixture supplying only the fields read by workload database access inference.
  const handler = {
    id: 'commandHandler.order.place',
    kind: 'commandHandler',
    name: 'Order.place',
    model: { nodeId: 'model.order' },
    command: { nodeId: 'command.order.place' },
    ...(options.omitTransaction ? {} : {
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
    }),
  } as unknown as ApplicationGraphNode;

  // typecast: minimal processor node fixture supplying only the handler references read by workload database access inference.
  const processor = {
    id: 'processor.order',
    kind: 'processor',
    name: 'order-processor',
    handlers: [{ nodeId: 'commandHandler.order.place' }],
  } as unknown as ApplicationGraphNode;

  // typecast: minimal gateway node fixture supplying only the command handler references read by workload database access inference.
  const gateway = {
    id: 'gateway.order',
    kind: 'gateway',
    name: 'order-gateway',
    commands: [{ handler: { nodeId: 'commandHandler.order.place' } }],
  } as unknown as ApplicationGraphNode;

  // typecast: minimal server node fixture supplying only the operationBindings read by workload database access inference.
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

  // typecast: minimal ApplicationGraph fixture omitting unrelated metadata/compatibility fields unused by access inference.
  const graph = {
    apiVersion: 'archimancy.appGraph/v1alpha1',
    metadata: { name: 'example-app', namespace: 'example-ns' },
    nodes: [order, ledger, reference, handler, processor, gateway, server],
    edges: [],
  } as unknown as ApplicationGraph;

  const plan: ApplicationImplementationPlan = {
    schemaVersion: applicationImplementationPlanVersion,
    application: 'example-app',
    profile: { id: 'local', digest: `sha256:${'0'.repeat(64)}`, provenance: [] },
    implementations: [],
    bindings: [],
    dependencies: [],
  };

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
      runtimeArtifact('workflow', 'commandHandler.order.place', 'order-handler'),
      runtimeArtifact('processor', 'processor.order', 'order-processor'),
      runtimeArtifact('http', 'gateway.order', 'order-gateway'),
      runtimeArtifact('http', 'server.web', 'web'),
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
    const processor = runtimeArtifact('processor', 'processor.order', 'order-processor');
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
    const gateway = runtimeArtifact('http', 'gateway.order', 'order-gateway');
    expect(accessFor(gateway)).toMatchObject({
      orders: 'write',
      ledger_entries: 'write',
      reference_rates: 'read',
    });
  });

  test('returns only the owning model as writable when commandHandler.transaction is omitted', () => {
    const { accessFor } = makeFixture({ omitTransaction: true });
    const artifacts: readonly ApplicationRuntimeArtifact[] = [
      runtimeArtifact('workflow', 'commandHandler.order.place', 'order-handler'),
      runtimeArtifact('processor', 'processor.order', 'order-processor'),
      runtimeArtifact('http', 'gateway.order', 'order-gateway'),
      runtimeArtifact('http', 'server.web', 'web'),
    ];
    for (const artifact of artifacts) {
      expect(accessFor(artifact)).toMatchObject({
        orders: 'write',
        ledger_entries: 'read',
        reference_rates: 'read',
      });
    }
  });
});
