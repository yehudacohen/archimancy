import {
  type ApplicationGraph,
  type ApplicationGraphNode,
  type ApplicationIdentityReference,
  type ApplicationOperationCatalog,
  type ApplicationWorkloadAuthorityEnvelope,
  createApplicationExecutionPrincipalV1,
} from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import {
  applicationStaticAuthorityManifest,
  compileApplicationOperationCatalog,
  compileApplicationWorkloadAuthority,
} from '../src/application-operations/index.js';
import {
  assertExecutionWorkloadEnvelopeServiceIdentityConsistency,
  EXECUTION_SERVICE_IDENTITY_MISMATCH_CODE,
  inferredStreamProcessorServiceIdentity,
} from '../src/application-operations/service-identity-guardrail.js';

function objectSchema(properties: Record<string, object>) {
  return {
    kind: 'declared' as const,
    runtime: 'arktype' as const,
    jsonSchema: {
      type: 'object',
      properties,
      required: Object.keys(properties),
      additionalProperties: false,
    },
  };
}

const workerIdentity: ApplicationIdentityReference = {
  id: 'identity:dispatch:service:dispatch-worker',
  kind: 'service',
  issuer: 'archimancy://dispatch',
  subject: 'dispatch-worker',
};

const authorityIdentity: ApplicationIdentityReference = {
  id: 'identity:dispatch:service:application-authority',
  kind: 'service',
  issuer: 'archimancy://dispatch',
  subject: 'application-authority',
};

const enqueueOperationId = 'archimancy://actors/queue.v1/operations/enqueue' as const;
const ticketUpdateOperationId = 'archimancy://models/Ticket/operations/update' as const;
const pendingTicketsQueryId = 'archimancy://queries/tickets.pending/operations/read' as const;

const database = {
  nodeId: 'provider.database.main',
  name: 'main',
  connectionEnvName: 'ARCHIMANCY_DB_MAIN',
  secretName: 'dispatch-db',
  secretKey: 'url',
  secretNamespace: 'dispatch-ns',
  roleSecretName: 'dispatch-db-role',
  roleSecretKey: 'url',
  roleSecretNamespace: 'dispatch-ns',
  schema: 'public',
  tables: ['tickets'],
} as const;

function buildStreamProcessorGraph(options: {
  readonly grantModelUpdate?: boolean;
  readonly grantQuery?: boolean;
  readonly includeModelOperationBinding?: boolean;
  readonly includeQueryBinding?: boolean;
}): ApplicationGraph {
  const grantedOperations: string[] = [enqueueOperationId];
  if (options.grantModelUpdate) grantedOperations.push(ticketUpdateOperationId);
  if (options.grantQuery) grantedOperations.push(pendingTicketsQueryId);

  const permissions = grantedOperations.map((operationId, index) => ({
    id: `permission:dispatch:worker-${index}`,
    operationIds: [operationId],
    scope: { kind: 'all' as const },
  }));

  const grants = permissions.map((permission) => ({
    id: `grant:dispatch:dispatch-worker:${permission.id}`,
    identity: workerIdentity,
    permissionId: permission.id,
    operationIds: permission.operationIds,
    scope: permission.scope,
    issuedBy: authorityIdentity,
    reason: 'Static authority assigned by dispatch.',
  }));

  // typecast: concise test fixture omits unrelated optional graph properties
  const nodes = [
    {
      id: 'provider.application-host',
      kind: 'provider',
      name: 'ApplicationHost',
      stability: 'stable',
      interface: 'ApplicationHost',
      implementation: 'local-host',
      config: {
        host: {
          name: 'dispatch-app',
          namespace: 'dispatch-ns',
          port: 3000,
        },
      },
    },
    {
      id: 'provider.database.main',
      kind: 'provider',
      name: 'main',
      stability: 'stable',
      interface: 'Database',
      implementation: 'postgres',
      config: {
        connectionSecret: {
          name: 'dispatch-db',
          key: 'url',
          namespace: 'dispatch-ns',
        },
      },
    },
    {
      id: 'provider.actor-runtime',
      kind: 'provider',
      name: 'ActorRuntime',
      stability: 'stable',
      interface: 'ActorRuntime',
      implementation: 'local',
    },
    {
      id: 'provider.event-log',
      kind: 'provider',
      name: 'EventLog',
      stability: 'stable',
      interface: 'EventLog',
      implementation: 'postgres-outbox',
    },
    {
      id: 'authority-manifest.application',
      kind: 'authorityManifest',
      name: 'authority',
      stability: 'stable',
      manifest: {
        apiVersion: 'archimancy.authorityManifest/v1alpha1',
        application: 'dispatch',
        revision: 'authority-v1',
        identities: [workerIdentity, authorityIdentity],
        permissions,
        grants,
      },
    },
    {
      id: 'model.ticket',
      kind: 'model',
      name: 'Ticket',
      stability: 'stable',
      database: { interface: 'Database', nodeId: 'provider.database.main' },
      storage: 'postgres',
      table: 'tickets',
      columns: [
        { name: 'id', type: 'text', primaryKey: true, nullable: false },
        { name: 'state', type: 'text', primaryKey: false, nullable: false },
      ],
      schema: {
        identity: ['id'],
      },
      common: {
        identity: { fields: ['id'], encoding: 'scalar' },
        snapshot: { shape: 'identity-value-revision', revisionOptional: true },
        changes: { authority: 'postgres-outbox', rawWrites: 'observed' },
        relationships: [],
        operations: [{
          name: 'update',
          operation: 'update',
          transport: 'command',
          command: { nodeId: 'command.ticket.update.v1' },
          publicId: 'Ticket.update',
          authorization: 'application-defined',
          authority: {
            classification: 'assigned',
            scope: { kind: 'all' },
            grantable: true,
            transports: ['command', 'event'],
          },
        }],
      },
      runtime: {
        name: 'Ticket',
        table: 'tickets',
        schema: 'public',
        database: {
          name: 'main',
          connectionEnvName: 'ARCHIMANCY_DB_MAIN',
          secretName: 'dispatch-db',
          secretKey: 'url',
          secretNamespace: 'dispatch-ns',
        },
        secretName: 'dispatch-db',
        secretKey: 'url',
        secretNamespace: 'dispatch-ns',
        primaryKey: ['id'],
        columns: [
          { name: 'id', property: 'id', type: 'text', nullable: false, primaryKey: true },
          { name: 'state', property: 'state', type: 'text', nullable: false, primaryKey: false },
        ],
      },
    },
    {
      id: 'command.ticket.update.v1',
      kind: 'command',
      name: 'ticket.update',
      stability: 'stable',
      model: { nodeId: 'model.ticket' },
      operation: 'update',
      authority: {
        classification: 'assigned',
        scope: { kind: 'all' },
        grantable: true,
        transports: ['command', 'event'],
      },
      contract: {
        name: 'ticket.update',
        version: 'v1',
        input: objectSchema({ id: { type: 'string' }, state: { type: 'string' } }),
        output: objectSchema({ id: { type: 'string' }, state: { type: 'string' } }),
        errors: [],
      },
    },
    {
      id: 'commandHandler.ticket.update.v1',
      kind: 'commandHandler',
      name: 'ticket.update',
      stability: 'stable',
      model: { nodeId: 'model.ticket' },
      command: { nodeId: 'command.ticket.update.v1' },
      database,
      handlerSource: 'async ({ input }) => ({ value: input })',
    },
    {
      id: 'query.tickets.pending.v1',
      kind: 'query',
      name: 'tickets.pending',
      version: 'v1',
      stability: 'stable',
      input: objectSchema({}),
      output: {
        kind: 'declared',
        runtime: 'arktype',
        jsonSchema: {
          type: 'array',
          items: {
            type: 'object',
            properties: { id: { type: 'string' } },
            required: ['id'],
          },
        },
      },
      reads: [{ model: { nodeId: 'model.ticket' }, relationship: 'set' }],
      authorization: 'application-defined',
      authority: {
        classification: 'assigned',
        scope: { kind: 'all' },
        grantable: true,
      },
      trustedContext: [],
      budgets: { timeoutMs: 1_000, maxResultBytes: 10_000, maxRows: 100 },
      snapshotResume: 'resumableInvalidation',
      incremental: 'invalidation-requery',
      cursor: 'opaque-query-version-context-scoped',
      database,
      authorizationSource: '() => true',
      handlerSource: 'async () => []',
    },
    {
      id: 'actor.queue.v1',
      kind: 'actor',
      name: 'queue',
      stability: 'stable',
      definition: {
        apiVersion: 'archimancy.actor/v1alpha1',
        id: 'queue.v1',
        name: 'queue',
        version: 'v1',
        key: objectSchema({ key: { type: 'string' } }),
        state: objectSchema({ pending: { type: 'number' } }),
        protocol: [
          {
            name: 'enqueue',
            kind: 'command',
            input: objectSchema({ ticketId: { type: 'string' } }),
            output: objectSchema({ accepted: { type: 'boolean' } }),
            authority: {
              classification: 'assigned',
              scope: { kind: 'all' },
              grantable: true,
            },
          },
        ],
        requirements: {
          durableState: true,
          serializedTurns: true,
          transactionalOutbox: false,
          durableAlarms: false,
          realtimeConnections: false,
          connectionLeases: false,
          realtimeMessages: false,
          realtimeBroadcast: false,
        },
      },
      runtime: { interface: 'ActorRuntime', nodeId: 'provider.actor-runtime' },
      handlers: [
        { member: 'enqueue', callback: { source: 'async () => ({ accepted: true })' } },
      ],
      semantics: {
        serialization: 'fullTurnPerIdentity',
        admission: 'idempotentReceipt',
        references: 'inertAddress',
      },
    },
    {
      id: 'stream.tickets.created.v1',
      kind: 'stream',
      name: 'tickets.created',
      version: 'v1',
      stability: 'stable',
      payload: objectSchema({ ticketId: { type: 'string' } }),
      authority: 'postgres-outbox',
      delivery: 'at-least-once',
      replay: 'supported',
      retention: { maxAgeSeconds: 3_600 },
      partitioning: 'declared',
      compatibility: 'versioned-schema',
      authorization: 'application-defined',
      database,
      partitionSource: 'event => event.ticketId',
      authorizationSource: '() => true',
    },
    {
      id: 'streamProcessor.ticket-coordinator',
      kind: 'streamProcessor',
      name: 'ticket-coordinator',
      stability: 'stable',
      source: { nodeId: 'stream.tickets.created.v1' },
      database,
      handlerSource: 'async event => { await AcquisitionQueue.enqueue(event.ticketId, { ticketId: event.ticketId }); }',
      handlerLocation: {
        file: 'src/features/dispatch/coordinator.ts',
        line: 42,
        column: 3,
      },
      ...(options.includeModelOperationBinding
        ? {
            operationBindings: [{
              identifier: 'Ticket.update',
              operationId: ticketUpdateOperationId,
              command: { nodeId: 'command.ticket.update.v1' },
              handler: { nodeId: 'commandHandler.ticket.update.v1' },
              model: { nodeId: 'model.ticket' },
              operation: 'update' as const,
            }],
          }
        : {}),
      ...(options.includeQueryBinding
        ? {
            queryBindings: [{
              identifier: 'PendingTickets',
              query: { nodeId: 'query.tickets.pending.v1' },
            }],
          }
        : {}),
      actorBindings: [{
        identifier: 'AcquisitionQueue.enqueue',
        actor: { nodeId: 'actor.queue.v1' },
        member: 'enqueue',
        memberKind: 'command',
      }],
      delivery: 'at-least-once',
      invocation: 'event',
      idempotency: 'source-event-id',
      checkpoint: 'postgres',
      failure: 'pause',
      retry: {
        mode: 'boundedExponentialBackoff',
        maxAttempts: 5,
        initialDelayMs: 100,
        maxDelayMs: 5_000,
        factor: 2,
      },
      deployment: {
        image: 'node:22-alpine',
        replicas: 1,
        concurrency: 1,
        maxAckPending: 64,
        healthPort: 8_080,
        gracefulShutdownSeconds: 30,
        resources: {},
        scaling: { mode: 'fixed' },
        disruption: { maxUnavailable: 1 },
      },
      budgets: { timeoutMs: 30_000, maxInputBytes: 256_000 },
    },
  // typecast: concise test fixture omits unrelated optional graph properties
  ] as unknown as ApplicationGraphNode[];

  return {
    apiVersion: 'archimancy.appGraph/v1alpha1',
    kind: 'ApplicationGraph',
    metadata: { name: 'dispatch', namespace: 'dispatch-ns' },
    nodes,
    edges: [],
    providerRequirements: [],
    providerBindings: [],
    compatibility: {
      stablePublicApis: [],
      documentedInternalContracts: [],
      experimentalSurfaces: [],
      postV3Surfaces: [],
      labels: [],
    },
  };
}

describe('Guardrail #1B: compile-time execution serviceIdentity consistency', () => {
  it('fails closed at compile time when a stream processor actor envelope resolves a serviceIdentity missing a called model operation', () => {
    const graph = buildStreamProcessorGraph({
      includeModelOperationBinding: true,
      grantModelUpdate: false,
    });
    const catalog = compileApplicationOperationCatalog(graph);

    let thrown: unknown;
    try {
      compileApplicationWorkloadAuthority(graph, catalog);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).toMatchObject({ code: EXECUTION_SERVICE_IDENTITY_MISMATCH_CODE });
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    expect(message).toContain(EXECUTION_SERVICE_IDENTITY_MISMATCH_CODE);
    expect(message).toContain('streamProcessor.ticket-coordinator');
    expect(message).toContain(enqueueOperationId);
    expect(message).toContain(workerIdentity.id);
    expect(message).toContain(ticketUpdateOperationId);
    expect(message).toContain('at: src/features/dispatch/coordinator.ts:42:3');
    expect(message).toContain('why:');
    expect(message).toContain('fix:');
    expect(message).toContain('example:');
  });

  it('fails closed at compile time when a stream processor actor envelope resolves a serviceIdentity missing a called query', () => {
    const graph = buildStreamProcessorGraph({
      includeQueryBinding: true,
      grantQuery: false,
    });
    const catalog = compileApplicationOperationCatalog(graph);

    let thrown: unknown;
    try {
      compileApplicationWorkloadAuthority(graph, catalog);
    } catch (error) {
      thrown = error;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect(thrown).toMatchObject({ code: EXECUTION_SERVICE_IDENTITY_MISMATCH_CODE });
    const message = thrown instanceof Error ? thrown.message : String(thrown);
    expect(message).toContain(pendingTicketsQueryId);
    expect(message).toContain(workerIdentity.id);
  });

  it('compiles cleanly and passes core execution-principal admission when one serviceIdentity grants every invoked operation', () => {
    const graph = buildStreamProcessorGraph({
      includeModelOperationBinding: true,
      includeQueryBinding: true,
      grantModelUpdate: true,
      grantQuery: true,
    });
    const catalog: ApplicationOperationCatalog = compileApplicationOperationCatalog(graph);
    const envelopes = compileApplicationWorkloadAuthority(graph, catalog);
    const processorNode = graph.nodes.find((node) => node.kind === 'streamProcessor');
    if (processorNode?.kind !== 'streamProcessor') {
      throw new Error('Expected streamProcessor node in test fixture.');
    }
    const resolvedExecutionIdentity = inferredStreamProcessorServiceIdentity(
      graph,
      processorNode,
      catalog,
      applicationStaticAuthorityManifest(graph),
    );
    expect(resolvedExecutionIdentity).toEqual(workerIdentity);

    const processorEnvelopes = envelopes.filter(
      (envelope) => envelope.workloadIdentity.subject === 'streamProcessor.ticket-coordinator',
    );
    expect(processorEnvelopes).toHaveLength(1);
    const firstEnvelope = processorEnvelopes[0];
    if (!firstEnvelope) throw new Error('Expected compiled processor workload authority envelope.');
    expect(firstEnvelope.serviceIdentity).toEqual(workerIdentity);

    // Core admission must accept the compiled serviceIdentity + envelopes without TypeError.
    const admitted = createApplicationExecutionPrincipalV1({
      application: 'dispatch',
      executionKind: 'processor',
      executionId: 'streamProcessor.ticket-coordinator:evt-1',
      attempt: 1,
      workloadIdentity: firstEnvelope.workloadIdentity,
      ...(resolvedExecutionIdentity ? { serviceIdentity: resolvedExecutionIdentity } : {}),
      envelopes: processorEnvelopes,
      trustedContextDigest: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      audience: ['streamProcessor.ticket-coordinator', ...firstEnvelope.audiences],
      catalogRevision: catalog.revision,
      authorityRevision: 'authority-v1',
      deadline: new Date(Date.now() + 30_000).toISOString(),
      cancellationRevision: 'active:streamProcessor.ticket-coordinator:evt-1',
      authenticationMethod: 'archimancy-postgres-stream-delivery/v1',
    });
    expect(admitted.serviceIdentity).toEqual(workerIdentity);
  });

  it('rejects mismatched serviceIdentity between workflow task handler and its workload authority envelopes', () => {
    const sampleEnvelope: ApplicationWorkloadAuthorityEnvelope = {
      apiVersion: 'archimancy.workloadAuthority/v1alpha1',
      id: 'workload-authority:sample',
      workloadIdentity: {
        id: 'identity:dispatch:workload:taskHandler.process-ticket',
        kind: 'workload',
        issuer: 'archimancy://dispatch',
        subject: 'taskHandler.process-ticket',
      },
      serviceIdentity: workerIdentity,
      operationId: enqueueOperationId,
      catalogRevision: 'catalog-v1',
      restrictions: { target: { kind: 'all' }, predicates: [] },
      inputSchemaDigest: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      audiences: ['identity:dispatch:workload:taskHandler.process-ticket'],
      transports: ['workflow'],
      delegation: 'forbidden',
      impersonation: 'forbidden',
    };

    expect(() =>
      assertExecutionWorkloadEnvelopeServiceIdentityConsistency({
        executionKind: 'task',
        ownerId: 'taskHandler.process-ticket',
        serviceIdentity: undefined,
        envelopes: [sampleEnvelope],
        location: { file: 'src/features/dispatch/tasks.ts', line: 18, column: 1 },
      }),
    ).toThrow(/EXECUTION_SERVICE_IDENTITY_MISMATCH[\s\S]*taskHandler\.process-ticket[\s\S]*why:[\s\S]*fix:[\s\S]*example:/u);

    expect(() =>
      assertExecutionWorkloadEnvelopeServiceIdentityConsistency({
        executionKind: 'task',
        ownerId: 'taskHandler.process-ticket',
        serviceIdentity: workerIdentity,
        envelopes: [sampleEnvelope],
      }),
    ).not.toThrow();
  });
});
