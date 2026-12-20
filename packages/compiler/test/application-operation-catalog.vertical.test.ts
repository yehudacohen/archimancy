// typecast-file-boundary: compiler catalog fixtures intentionally assemble erased graph contracts to exercise normalization and rejection paths.
import type { ApplicationGraph, ApplicationMessageContractSchema, ApplicationWorkflowHandlerNode, JsonObject } from '@archimancy/core';
import { describe, expect, it } from 'vitest';
import { applicationRedundantStaticGrants, compileApplicationOperationCatalog, compileApplicationWorkloadAuthority } from '../src/application-operations/index.js';

const emptyCompatibility = {
  stablePublicApis: [],
  documentedInternalContracts: [],
  experimentalSurfaces: [],
  postV3Surfaces: [],
  labels: [],
} as const;

it('rejects conflicting retained signal binding semantics across workflow handlers', () => {
  const schema: ApplicationMessageContractSchema = { kind: 'declared', runtime: 'arktype',
    jsonSchema: { type: 'object', properties: { recordId: { type: 'string' }, revision: { type: 'string' } }, required: ['recordId', 'revision'] } };
  const handler = (id: string, actionBindings?: Readonly<Record<string, Readonly<Record<string, string>>>>): ApplicationWorkflowHandlerNode => ({
    id, kind: 'workflowHandler', name: id, stability: 'stable',
    workflow: { nodeId: 'workflow.review' }, workflowEngine: { interface: 'WorkflowEngine', nodeId: 'engine.main' },
    tasks: [], childWorkflows: [], taskBindings: [], childWorkflowBindings: [],
    handlerSource: 'async () => ({})', orchestrationBoundary: 'durableEffectsThroughTasks',
    deterministicOperations: [], sourceAnalysis: 'closedWorkflowAllowlist',
    signalBindings: [{ alias: 'Review', id: 'review.v1', name: 'review', version: 'v1',
      input: schema, actions: [{ name: 'approve', schema }], ...(actionBindings ? { actionBindings } : {}) }],
  });
  const base = graph('public');
  const compile = (left?: Readonly<Record<string, Readonly<Record<string, string>>>>, right?: Readonly<Record<string, Readonly<Record<string, string>>>>) =>
    compileApplicationOperationCatalog({ ...base, nodes: [...base.nodes, handler('handler.one', left), handler('handler.two', right)] });
  const bindings = { approve: { recordId: 'recordId', revision: 'revision' } };
  expect(() => compile(bindings, { approve: { recordId: 'recordId', revision: 'recordId' } })).toThrow(/incompatible contracts/);
  expect(() => compile(bindings)).toThrow(/incompatible contracts/);
  expect(() => compile(bindings, { approve: { revision: 'revision', recordId: 'recordId' } })).not.toThrow();
  expect(() => compile(undefined, {})).not.toThrow();
});

function graph(classification: 'public' | 'unclassified'): ApplicationGraph {
  return {
    apiVersion: 'archimancy.appGraph/v1alpha1',
    kind: 'ApplicationGraph',
    metadata: { name: 'chirp' },
    nodes: [
      {
        id: 'model.post',
        kind: 'model',
        name: 'Post',
        stability: 'stable',
        entity: { name: 'Post' },
        database: { interface: 'TransactionalDatabase', nodeId: 'provider.transactional-database' },
        schema: {
          identity: ['id'],
          constraints: [],
          indexes: [],
          migrations: { strategy: 'none', compatibility: 'schemaCompatibleOnly' },
          transactions: 'required',
        },
        materialization: {
          mode: 'providerBacked',
          provider: { interface: 'TransactionalDatabase', nodeId: 'provider.transactional-database' },
          backingResources: [],
          connection: {},
          runtimeBoundary: {
            serializedCallbacks: 'generatedRuntimeClient',
            scriptExecution: 'scriptRuntimeClient',
          },
          reconciliation: {
            ownership: 'application',
            schemaDrift: 'failClosed',
            deletionPolicy: 'retain',
          },
        },
        common: {
          identity: { fields: ['id'], encoding: 'scalar' },
          snapshot: { shape: 'identity-value-revision', revisionOptional: true },
          changes: { authority: 'postgres-change-log', rawWrites: 'observed' },
          relationships: [],
          operations: [{
            name: 'publish',
            operation: 'custom',
            transport: 'command',
            publicId: 'posts.publish.v1',
            authorization: 'application-defined',
            input: {
              kind: 'declared',
              runtime: 'arktype',
              jsonSchema: { type: 'object', properties: { postId: { type: 'string' } }, required: ['postId'] },
            },
            output: {
              kind: 'declared',
              runtime: 'arktype',
              jsonSchema: { type: 'object', properties: { published: { type: 'boolean' } }, required: ['published'] },
            },
            authority: {
              classification,
              permissionIds: [],
              grantable: false,
              delegable: false,
              scope: classification === 'public' ? { kind: 'all' } : { kind: 'none', reason: 'not classified' },
            },
          }],
        },
      },
      {
        id: 'command.posts.publish.v1',
        kind: 'command',
        name: 'posts.publish.v1',
        stability: 'stable',
        contract: {
          name: 'posts.publish',
          version: 'v1',
          input: {
            kind: 'declared',
            runtime: 'arktype',
            jsonSchema: { type: 'object', properties: { postId: { type: 'string' } }, required: ['postId'] },
          },
          output: {
            kind: 'declared',
            runtime: 'arktype',
            jsonSchema: { type: 'object', properties: { published: { type: 'boolean' } }, required: ['published'] },
          },
          errors: [],
        },
      },
      {
        id: 'commandHandler.post-publish',
        kind: 'commandHandler',
        name: 'post-publish',
        stability: 'stable',
        model: { nodeId: 'model.post' },
        command: { nodeId: 'command.posts.publish.v1' },
        key: { source: 'input.postId', kind: 'field' },
        ordering: 'serial',
        missing: 'reject',
        transaction: { models: [{ nodeId: 'model.post' }], history: [], outbox: [] },
        retry: { mode: 'boundedExponentialBackoff', maxAttempts: 3, initialDelayMs: 10, maxDelayMs: 100 },
        retention: {
          replayWindowSeconds: 60,
          auditWindowSeconds: 60,
          publishedOutboxWindowSeconds: 60,
          cleanupIntervalSeconds: 10,
          cleanupBatchSize: 10,
        },
        effectBoundary: 'transactionSafeOnly',
        effectEnforcement: {
          sourceAnalysis: 'closedStructuralAllowlist',
          runtimeMembrane: 'asyncContextAmbientIo',
          externalEffects: 'outboxOrTaskOnly',
        },
        handlerSource: 'async () => ({ published: true })',
        projectionReadiness: {
          submissionAcknowledgement: 'transportOnly',
          durableResultAuthority: 'postgresCommandResults',
          duplicateRecovery: 'idempotentRedelivery',
          correlation: 'commandCorrelationCausation',
          resultRevisionAuthority: 'postgresCommandResults',
          stateRevisionAuthority: 'modelRevision',
          reconciliationLink: 'modelRevisionWhenPresent',
        },
      },
      {
        id: 'gateway.public',
        kind: 'gateway',
        name: 'public',
        stability: 'stable',
        visibility: 'public',
        queries: [],
        commands: [{
          command: { nodeId: 'command.posts.publish.v1' },
          handler: { nodeId: 'commandHandler.post-publish' },
        }],
        subscriptions: [],
        transport: 'http-sse',
        authentication: 'external-provider',
        trustedContextAdmission: 'server-validated',
        browserCredentials: 'forbidden',
        subscriptionLimits: { perPrincipal: 10, total: 100 },
        routes: {
          snapshots: '/queries/:query/snapshot',
          subscriptions: '/queries/:query/subscribe',
          streamReplay: '/streams/:subscription/replay',
          streamSubscriptions: '/streams/:subscription/subscribe',
          commandSubmission: '/commands/:command/submit',
          commandProgress: '/commands/:command/progress',
        },
        resume: 'resumableInvalidation',
        materialization: 'runtimeOnly',
        commandAuthorizationSource: '() => true',
      },
    ],
    edges: [],
    providerRequirements: [],
    providerBindings: [],
    compatibility: emptyCompatibility,
  };
}

describe('application operation catalog compilation', () => {
  it('canonicalizes reachable schema definition labels before deriving authority digests', () => {
    const withDefinition = (
      label: string,
      valueType: 'string' | 'number' = 'string',
    ): ApplicationGraph => {
      const fixture = structuredClone(graph('public'));
      const contract = fixture.nodes.find((node) => node.kind === 'command');
      if (!contract || contract.kind !== 'command') {
        throw new Error('Expected command fixture.');
      }
      const schema = {
        type: 'object',
        properties: {
          post: { $ref: `#/$defs/${label}` },
        },
        required: ['post'],
        additionalProperties: false,
        $defs: {
          [label]: {
            type: 'object',
            properties: { id: { type: valueType } },
            required: ['id'],
            additionalProperties: false,
          },
          UnreachableEmitterOrdinal: { type: 'boolean' },
        },
      } as const;
      const input = {
        kind: 'declared',
        runtime: 'arktype',
        jsonSchema: schema,
      } as const;
      (contract.contract as unknown as { input: typeof input }).input = input;
      const model = fixture.nodes.find((node) => node.kind === 'model');
      const operation = model?.kind === 'model'
        ? model.common?.operations?.find((candidate) => candidate.name === 'publish')
        : undefined;
      if (!operation) throw new Error('Expected model operation fixture.');
      (operation as unknown as { input: typeof input }).input = input;
      return fixture;
    };

    const first = compileApplicationOperationCatalog(
      withDefinition('Post_172'),
    ).operations[0]?.input;
    const second = compileApplicationOperationCatalog(
      withDefinition('Post_991'),
    ).operations[0]?.input;
    const changed = compileApplicationOperationCatalog(
      withDefinition('Post_172', 'number'),
    ).operations[0]?.input;

    expect(first).toEqual(second);
    expect(first?.schema).toMatchObject({
      properties: { post: { $ref: '#/$defs/definition0' } },
      $defs: { definition0: { properties: { id: { type: 'string' } } } },
    });
    expect(first?.schema).not.toHaveProperty(
      '$defs.UnreachableEmitterOrdinal',
    );
    expect(changed?.digest).not.toBe(first?.digest);
  });

  it('separates stable operation identity from its command transport binding', () => {
    const catalog = compileApplicationOperationCatalog(graph('public'), {
      revision: 'catalog-1',
      requireClassified: true,
    });

    expect(catalog.operations).toEqual([
      expect.objectContaining({
        id: 'archimancy://models/Post/operations/publish',
        kind: 'model.operation',
        authority: expect.objectContaining({ classification: 'public' }),
        transports: [expect.objectContaining({ id: 'posts.publish.v1', transport: 'event' })],
        placement: { nodeId: 'commandHandler.post-publish', runtime: 'command-processor' },
      }),
    ]);
    expect(catalog.digest).toMatch(/^sha256:[a-f0-9]{64}$/);
  });

  it('keeps catalog identity stable across absolute source roots', () => {
    const withSourceRoot = (root: string): ApplicationGraph => ({
      ...graph('public'),
      nodes: graph('public').nodes.map((node) => ({
        ...node,
        sourceLocation: {
          file: `${root}/src/application.ts`,
          line: 12,
          column: 3,
        },
      })),
    });

    const workstation = compileApplicationOperationCatalog(
      withSourceRoot('/Users/developer/workspace/chirp'),
    );
    const container = compileApplicationOperationCatalog(
      withSourceRoot('/archimancy-dev-root/app'),
    );

    expect(workstation.revision).toBe(container.revision);
    expect(workstation.digest).toBe(container.digest);
    expect(workstation.operations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        sourceLocation: expect.objectContaining({
          file: '/Users/developer/workspace/chirp/src/application.ts',
        }),
      }),
    ]));
    expect(container.operations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        sourceLocation: expect.objectContaining({
          file: '/archimancy-dev-root/app/src/application.ts',
        }),
      }),
    ]));
  });

  it('fails production compilation for externally reachable unclassified operations', () => {
    expect(() => compileApplicationOperationCatalog(graph('unclassified'), {
      revision: 'catalog-1',
      requireClassified: true,
    })).toThrow(/operation catalog is not production-ready/i);
  });

  it('keeps an unrouted undeclared model handle latent without inventing public authority', () => {
    const fixture = graph('unclassified');
    const model = fixture.nodes.find((node) => node.kind === 'model');
    const common = model?.common;
    if (!model || !common?.operations) throw new Error('Expected model operation fixture.');
    const operations = common.operations.map(({ authority: _authority, ...operation }) => ({
      ...operation,
      authorization: 'undeclared' as const,
    }));
    const latent: ApplicationGraph = {
      ...fixture,
      nodes: fixture.nodes
        .filter((node) => node.kind !== 'gateway')
        .map((node) =>
          node.id === model.id
            ? {
                ...model,
                common: {
                  ...common,
                  operations,
                },
              }
            : node),
    };

    const catalog = compileApplicationOperationCatalog(latent, {
      revision: 'catalog-latent',
      requireClassified: true,
    });
    expect(catalog.operations).toEqual([
      expect.objectContaining({
        id: 'archimancy://models/Post/operations/publish',
        transports: [{
          id: 'posts.publish.v1',
          transport: 'control-plane',
          server: 'application-command-processor',
        }],
        authority: expect.objectContaining({
          classification: 'application-policy',
          defaultScope: {
            kind: 'none',
            reason: 'operation has no compiled transport',
          },
        }),
      }),
    ]);
  });

  it('classifies a model operation used only by a durable workflow as internal application policy', () => {
    const base = graph('unclassified');
    const withoutGateway = base.nodes.filter((node) => node.kind !== 'gateway');
    const workflowGraph = {
      ...base,
      nodes: [
        ...withoutGateway,
        {
          id: 'task-handler.review',
          kind: 'taskHandler',
          name: 'review',
          stability: 'stable',
          task: { nodeId: 'task.review' },
          workflowEngine: {
            interface: 'WorkflowEngine',
            nodeId: 'provider.workflow-engine',
          },
          operations: [{
            alias: 'publish',
            command: { nodeId: 'command.posts.publish.v1' },
            handler: { nodeId: 'commandHandler.post-publish' },
            authority: {
              apiVersion: 'archimancy.operationDependency/v1alpha1',
              alias: 'publish',
              operationId: 'archimancy://models/Post/operations/publish',
              invocation: 'context.invoke',
              authorization: 'reauthorize',
              restrictions: {
                target: { kind: 'all' },
                predicates: [],
              },
              terminal: true,
            },
          }],
          retry: {
            mode: 'boundedExponentialBackoff',
            maxAttempts: 3,
            initialDelayMs: 100,
            maxDelayMs: 1_000,
          },
          executionTimeoutSeconds: 60,
          scheduleTimeoutSeconds: 300,
          idempotency: {
            required: true,
            keySource: 'invocation',
            guarantee: 'atLeastOnceRetrySafe',
          },
          effectBoundary: 'externalEffectsAllowed',
          handlerSource: 'async () => ({})',
        },
      ],
    } as ApplicationGraph;

    const catalog = compileApplicationOperationCatalog(workflowGraph, {
      revision: 'catalog-workflow-internal',
      requireClassified: true,
    });
    expect(catalog.operations).toEqual([
      expect.objectContaining({
        id: 'archimancy://models/Post/operations/publish',
        transports: [{
          id: 'posts.publish.v1',
          transport: 'workflow',
          server: 'application-command-processor',
        }],
        authority: expect.objectContaining({
          classification: 'application-policy',
          defaultScope: { kind: 'all' },
          transports: ['workflow'],
        }),
      }),
    ]);
  });

  it('classifies engine-internal durable operations through the generated application policy', () => {
    const base = graph('public');
    const contract = {
      name: 'proof',
      version: 'v1',
      input: {
        kind: 'declared' as const,
        runtime: 'arktype' as const,
        jsonSchema: {
          type: 'object',
          properties: { id: { type: 'string' } },
          required: ['id'],
        },
      },
      output: {
        kind: 'declared' as const,
        runtime: 'arktype' as const,
        jsonSchema: {
          type: 'object',
          properties: { done: { type: 'boolean' } },
          required: ['done'],
        },
      },
      errors: [],
    };
    const catalog = compileApplicationOperationCatalog({
      ...base,
      nodes: [
        ...base.nodes,
        {
          id: 'task.proof.v1',
          kind: 'task',
          name: 'proof.v1',
          stability: 'stable',
          contract,
        },
        {
          id: 'workflow.proof.v1',
          kind: 'workflow',
          name: 'proof.v1',
          stability: 'stable',
          contract: { ...contract, signals: [] },
          triggers: { crons: [] },
        },
      ],
    }, {
      revision: 'catalog-durable-private',
      requireClassified: true,
    });

    expect(
      catalog.operations
        .filter((operation) => operation.transports.every((binding) => binding.transport === 'workflow'))
        .map((operation) => ({
          id: operation.id,
          classification: operation.authority.classification,
          transports: operation.authority.transports,
        })),
    ).toEqual([
      {
        id: 'archimancy://tasks/proof.v1/operations/run',
        classification: 'application-policy',
        transports: ['workflow'],
      },
      {
        id: 'archimancy://workflows/proof.v1/operations/cancel',
        classification: 'application-policy',
        transports: ['workflow'],
      },
      {
        id: 'archimancy://workflows/proof.v1/operations/result',
        classification: 'application-policy',
        transports: ['workflow'],
      },
      {
        id: 'archimancy://workflows/proof.v1/operations/start',
        classification: 'application-policy',
        transports: ['workflow'],
      },
    ]);
  });

  it('uses the static authority manifest as replay-safe classification evidence', () => {
    const base = graph('unclassified');
    const operationId = 'archimancy://models/Post/operations/publish' as const;
    const catalog = compileApplicationOperationCatalog({
      ...base,
      nodes: [
        ...base.nodes,
        {
          id: 'authority-manifest.application',
          kind: 'authorityManifest',
          name: 'application-authority',
          stability: 'stable',
          manifest: {
            apiVersion: 'archimancy.authorityManifest/v1alpha1',
            application: 'chirp',
            revision: 'sha256:manifest',
            identities: [],
            permissions: [{
              id: 'permission:chirp:publish',
              name: 'publish',
              operationIds: [operationId],
              scope: { kind: 'all' },
              grantable: false,
            }],
            roles: [],
            grants: [],
            outcomes: [],
          },
        },
      ],
    }, {
      revision: 'catalog-static-authority',
      requireClassified: true,
    });

    expect(catalog.operations[0]?.authority).toMatchObject({
      classification: 'assigned',
      defaultScope: { kind: 'all' },
    });
  });

  it('catalogs CRD-backed model operations and views under the same canonical identities', () => {
    const createOperation = 'archimancy://models/ModerationPolicy/operations/create' as const;
    const currentOperation = 'archimancy://queries/ModerationPolicy/operations/current' as const;
    const catalog = compileApplicationOperationCatalog({
      apiVersion: 'archimancy.appGraph/v1alpha1',
      kind: 'ApplicationGraph',
      metadata: { name: 'chirp' },
      nodes: [
        {
          id: 'crd.moderation-policy',
          kind: 'crd',
          name: 'ModerationPolicy',
          stability: 'stable',
          materialization: 'kubernetes-crd',
          resource: {
            apiVersion: 'chirp.archimancy.com/v1alpha1',
            kind: 'ModerationPolicy',
            plural: 'moderationpolicies',
            scope: 'Namespaced',
          },
          common: {
            identity: { fields: ['metadata.name'], encoding: 'scalar' },
            snapshot: { shape: 'identity-value-revision', revisionOptional: true },
            changes: { authority: 'kubernetes-watch', rawWrites: 'observed' },
            relationships: [],
            operations: [{
              name: 'create',
              operation: 'create',
              transport: 'command',
              publicId: 'ModerationPolicy.create',
              authorization: 'application-defined',
            }],
          },
        },
        {
          id: 'query.ModerationPolicy.current',
          kind: 'query',
          name: 'ModerationPolicy.current',
          publicId: 'ModerationPolicy.current',
          version: 'v1',
          stability: 'stable',
          input: { kind: 'declared', runtime: 'arktype', jsonSchema: { type: 'object' } },
          output: { kind: 'declared', runtime: 'arktype', jsonSchema: { type: 'object' } },
          reads: [{ model: { nodeId: 'crd.moderation-policy' } }],
          authorization: 'application-defined',
          trustedContext: [],
          budgets: { timeoutMs: 1_000, maxResultBytes: 1_024, maxRows: 1 },
          snapshotResume: 'resumableInvalidation',
          incremental: 'invalidation-requery',
          cursor: 'opaque-query-version-context-scoped',
          authorizationSource: '() => true',
          handlerSource: 'async () => ({})',
          modelOperation: {
            model: { nodeId: 'crd.moderation-policy' },
            name: 'current',
            kind: 'view',
          },
        },
        {
          id: 'authority-manifest.application',
          kind: 'authorityManifest',
          name: 'application-authority',
          stability: 'stable',
          manifest: {
            apiVersion: 'archimancy.authorityManifest/v1alpha1',
            application: 'chirp',
            revision: 'sha256:crd-role',
            identities: [],
            permissions: [{
              id: 'permission:chirp:moderator',
              name: 'moderator',
              operationIds: [createOperation, currentOperation],
              scope: { kind: 'all' },
              grantable: false,
            }],
            roles: [],
            grants: [],
            outcomes: [],
          },
        },
      ],
      edges: [],
      providerRequirements: [],
      providerBindings: [],
      compatibility: emptyCompatibility,
    }, { revision: 'catalog-crd-authority' });

    expect(catalog.operations.map((operation) => operation.id)).toEqual([
      createOperation,
      currentOperation,
    ]);
    expect(catalog.operations).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: createOperation,
          target: expect.objectContaining({ model: 'ModerationPolicy' }),
          authority: expect.objectContaining({ classification: 'assigned' }),
        }),
        expect.objectContaining({
          id: currentOperation,
          target: expect.objectContaining({ model: 'ModerationPolicy' }),
          authority: expect.objectContaining({ classification: 'assigned' }),
        }),
      ]),
    );
  });

  it('fails closed when a static authority manifest references an unknown operation', () => {
    const base = graph('unclassified');
    expect(() => compileApplicationOperationCatalog({
      ...base,
      nodes: [
        ...base.nodes,
        {
          id: 'authority-manifest.application',
          kind: 'authorityManifest',
          name: 'application-authority',
          stability: 'stable',
          manifest: {
            apiVersion: 'archimancy.authorityManifest/v1alpha1',
            application: 'chirp',
            revision: 'sha256:manifest',
            identities: [],
            permissions: [{
              id: 'permission:chirp:missing',
              name: 'missing',
              operationIds: ['archimancy://models/Post/operations/missing'],
              scope: { kind: 'all' },
              grantable: false,
            }],
            roles: [],
            grants: [],
            outcomes: [],
          },
        },
      ],
    })).toThrow(/references unknown operations/i);
  });

  it('serializes the exact maximum workload authority for declared task operation dependencies', () => {
    const base = graph('public');
    const catalog = compileApplicationOperationCatalog(base, { revision: 'catalog-workload' });
    const operationId = catalog.operations[0]?.id;
    if (!operationId) throw new Error('Expected one compiled operation.');
    const workloadGraph = {
      ...base,
      nodes: [
        ...base.nodes,
        {
          id: 'task-handler.publish-post',
          kind: 'taskHandler',
          name: 'publish-post',
          stability: 'stable',
          task: { nodeId: 'task.publish-post' },
          workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.workflow-engine' },
          operations: [{
            alias: 'publish',
            command: { nodeId: 'command.posts.publish.v1' },
            handler: { nodeId: 'commandHandler.post-publish' },
            authority: {
              apiVersion: 'archimancy.operationDependency/v1alpha1',
              alias: 'publish',
              operationId,
              invocation: 'context.invoke',
              authorization: 'reauthorize',
              restrictions: {
                target: { kind: 'all' },
                predicates: [{
                  kind: 'compare',
                  field: 'state',
                  operator: 'eq',
                  value: { kind: 'literal', value: 'draft' },
                }],
              },
              binding: {
                apiVersion: 'archimancy.executionBinding/v1alpha1',
                id: 'binding.publish-post.publish',
                revision: 'sha256:binding',
                operationId,
                source: 'input',
                projectionDigest: 'sha256:projection',
                projectionSource: '(input) => ({ postId: input.postId })',
                boundKeys: ['postId'],
                inferred: true,
                provenance: { nodeId: 'task-handler.publish-post' },
              },
              terminal: true,
            },
          }],
          operationPrincipalSource: '(input) => ({ id: input.principalId })',
          retry: { mode: 'boundedExponentialBackoff', maxAttempts: 3, initialDelayMs: 100, maxDelayMs: 1000 },
          executionTimeoutSeconds: 60,
          scheduleTimeoutSeconds: 300,
          idempotency: {
            required: true,
            keySource: 'invocation',
            guarantee: 'atLeastOnceRetrySafe',
          },
          effectBoundary: 'externalEffectsAllowed',
          handlerSource: 'async () => ({})',
        },
      ],
    } as ApplicationGraph;

    expect(compileApplicationWorkloadAuthority(workloadGraph, catalog)).toEqual([
      expect.objectContaining({
        apiVersion: 'archimancy.workloadAuthority/v1alpha1',
        workloadIdentity: expect.objectContaining({
          kind: 'workload',
          subject: 'task-handler.publish-post',
        }),
        operationId,
        catalogRevision: catalog.revision,
        restrictions: expect.objectContaining({
          predicates: [expect.objectContaining({ field: 'state' })],
        }),
        binding: expect.objectContaining({
          source: 'input',
          boundKeys: ['postId'],
        }),
        transports: ['workflow'],
        delegation: 'forbidden',
        impersonation: 'forbidden',
      }),
    ]);
  });

  it('rejects a task dependency that explicitly selects a non-workflow transport', () => {
    const base = graph('public');
    const catalog = compileApplicationOperationCatalog(base, {
      revision: 'catalog-task-transport',
    });
    const operationId = catalog.operations[0]?.id;
    if (!operationId) throw new Error('Expected one compiled operation.');
    const workloadGraph = {
      ...base,
      nodes: [
        ...base.nodes,
        {
          id: 'task-handler.publish-post',
          kind: 'taskHandler',
          name: 'publish-post',
          stability: 'stable',
          task: { nodeId: 'task.publish-post' },
          workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.workflow-engine' },
          operations: [{
            alias: 'publish',
            command: { nodeId: 'command.posts.publish.v1' },
            handler: { nodeId: 'commandHandler.post-publish' },
            authority: {
              apiVersion: 'archimancy.operationDependency/v1alpha1',
              alias: 'publish',
              operationId,
              invocation: 'context.invoke',
              authorization: 'reauthorize',
              restrictions: {
                target: { kind: 'all' },
                predicates: [],
                transport: {
                  kind: 'transport',
                  bindingId: 'posts.publish.v1',
                  transport: 'event',
                },
              },
              terminal: true,
            },
          }],
          retry: {
            mode: 'boundedExponentialBackoff',
            maxAttempts: 3,
            initialDelayMs: 100,
            maxDelayMs: 1_000,
          },
          executionTimeoutSeconds: 60,
          scheduleTimeoutSeconds: 300,
          idempotency: {
            required: true,
            keySource: 'invocation',
            guarantee: 'atLeastOnceRetrySafe',
          },
          effectBoundary: 'externalEffectsAllowed',
          handlerSource: 'async () => ({})',
        },
      ],
    } as ApplicationGraph;

    expect(() => compileApplicationWorkloadAuthority(workloadGraph, catalog)).toThrow(
      /function-native task operations execute with workflow authority/i,
    );
  });

  it('serializes one workload authority envelope per declared AI agent tool', () => {
    const base = graph('public');
    const catalog = compileApplicationOperationCatalog(base, {
      revision: 'catalog-agent',
    });
    const operation = catalog.operations[0];
    if (!operation) throw new Error('Expected one compiled operation.');
    const workloadGraph: ApplicationGraph = {
      ...base,
      nodes: [
        ...base.nodes,
        {
          id: 'provider.ai',
          kind: 'provider',
          name: 'AI',
          stability: 'stable',
          interface: 'AI',
          implementation: 'envoy-ai-gateway',
          config: {},
        },
        {
          id: 'aiAgent.publisher',
          kind: 'aiAgent',
          name: 'publisher',
          stability: 'stable',
          serviceIdentity: {
            id: 'identity:chirp:service:publisher',
            kind: 'service',
            issuer: 'archimancy://chirp',
            subject: 'publisher',
          },
          model: {
            apiVersion: 'archimancy.aiModel/v1alpha1',
            name: 'fast',
            capabilities: ['chat', 'tools'],
            constraints: {},
          },
          inference: { interface: 'AI', nodeId: 'provider.ai' },
          state: {
            interface: 'TransactionalDatabase',
            nodeId: 'provider.transactional-database',
          },
          instructions: { kind: 'static', value: 'Publish only admitted posts.' },
          tools: [{
            operationId: operation.id,
            operationVersion: operation.version,
            transport: 'command',
            graphNode: { nodeId: 'model.post' },
            authority: {
              classification: 'public',
              permissionIds: [],
              grantable: false,
              delegable: false,
              scope: {
                kind: 'compare',
                field: 'state',
                operator: 'eq',
                value: { kind: 'literal', value: 'draft' },
              },
            },
          }],
          budgets: { timeoutMs: 120_000 },
          executionPolicy: {
            callerDelegation: 'forbidden',
            uncertainCompletion: 'escalate',
          },
          compatibility: {
            apiVersion: 'archimancy.aiCompatibility/v1alpha1',
            tanstackAI: '0.45.1',
            tanstackAIClient: '0.23.3',
            tanstackAIReact: '0.19.3',
            tanstackAIPersistence: '0.1.5',
            agUi: '0.1.1-canary.beta.0',
            archimancyAdapter: 'archimancy.ai-tanstack/v1alpha1',
          },
          handlerSource: 'async () => ({})',
          runtime: 'node',
          lifecycle: 'longLived',
          deployment: {
            replicas: 1,
            port: 3000,
            healthPort: 8081,
            gracefulShutdownSeconds: 30,
            maximumConcurrency: 16,
          },
        },
      ],
    };

    expect(compileApplicationWorkloadAuthority(workloadGraph, catalog)).toEqual([
      expect.objectContaining({
        workloadIdentity: expect.objectContaining({
          subject: 'aiAgent.publisher',
        }),
        serviceIdentity: expect.objectContaining({
          id: 'identity:chirp:service:publisher',
        }),
        operationId: operation.id,
        restrictions: {
          target: expect.objectContaining({ kind: 'compare', field: 'state' }),
          predicates: [],
        },
        inputSchemaDigest: operation.input.digest,
        delegation: 'forbidden',
        impersonation: 'forbidden',
      }),
    ]);
  });

  it('uses a named raw route as its stable operation identity and preserves its authority', () => {
    const base = graph('public');
    const catalog = compileApplicationOperationCatalog({
      ...base,
      nodes: [{
        id: 'server.api',
        kind: 'server',
        name: 'api',
        stability: 'stable',
        routes: [{
          id: 'administration.disable-user',
          named: true,
          method: 'POST',
          path: '/admin/users/:id/disable',
          authority: {
            classification: 'assigned',
            permissionIds: ['permission.administrator'],
            grantable: false,
            delegable: false,
            scope: { kind: 'all' },
          },
        }],
        resources: [],
        indexes: [],
        observability: {
          health: { mode: 'http', readinessPath: '/-/healthz', livenessPath: '/-/healthz' },
          logs: { format: 'json', component: 'api', failureEvents: [] },
          metrics: { mode: 'none', names: [] },
          events: [],
          sourceMaps: 'required',
          replayArtifacts: [],
          diagnosticsArtifact: { kind: 'routeDiagnostics', name: 'api-routes' },
        },
      }],
    }, {
      revision: 'catalog-routes',
      requireClassified: true,
    });

    expect(catalog.operations).toEqual([
      expect.objectContaining({
        id: 'archimancy://http/api/operations/administration.disable-user',
        name: 'administration.disable-user',
        kind: 'http.raw',
        authority: expect.objectContaining({
          classification: 'assigned',
        }),
        transports: [expect.objectContaining({
          route: {
            name: 'administration.disable-user',
            method: 'POST',
            path: '/admin/users/:id/disable',
          },
        })],
      }),
    ]);
  });

  it('retains typed function-native HTTP schemas in the canonical operation catalog', () => {
    const base = graph('public');
    const input = {
      kind: 'declared' as const,
      runtime: 'arktype' as const,
      jsonSchema: {
        type: 'object',
        properties: { postId: { type: 'string' } },
        required: ['postId'],
      },
    };
    const output = {
      kind: 'declared' as const,
      runtime: 'arktype' as const,
      jsonSchema: {
        type: 'object',
        properties: { revision: { type: 'number' } },
        required: ['revision'],
      },
    };
    const catalog = compileApplicationOperationCatalog({
      ...base,
      nodes: [{
        id: 'server.api',
        kind: 'server',
        name: 'api',
        stability: 'stable',
        routes: [{
          id: 'publish-post',
          named: true,
          method: 'POST',
          path: '/posts/:id/publish',
          authority: {
            classification: 'public',
            permissionIds: [],
            grantable: false,
            delegable: false,
            scope: { kind: 'all' },
          },
          functionNative: {
            input,
            output,
            handler: { source: 'async ({ input }) => ({ revision: 1 })' },
            idempotency: {
              source: 'http-idempotency-key',
              contextScoped: true,
            },
            requestBoundary: {
              durableValues: 'schema-normalized-only',
              rawRequestCapture: 'rejected',
              principal: 'framework-authenticated',
            },
          },
        }],
        resources: [],
        indexes: [],
        observability: {
          health: { mode: 'http', readinessPath: '/-/healthz', livenessPath: '/-/healthz' },
          logs: { format: 'json', component: 'api', failureEvents: [] },
          metrics: { mode: 'none', names: [] },
          events: [],
          sourceMaps: 'required',
          replayArtifacts: [],
          diagnosticsArtifact: { kind: 'routeDiagnostics', name: 'api-routes' },
        },
      }],
    }, {
      revision: 'catalog-typed-routes',
      requireClassified: true,
    });

    expect(catalog.operations).toEqual([
      expect.objectContaining({
        id: 'archimancy://http/api/operations/publish-post',
        kind: 'http.route',
        input: expect.objectContaining({ schema: input.jsonSchema }),
        output: expect.objectContaining({ schema: output.jsonSchema }),
      }),
    ]);
  });

  it('catalogs every inbound actor member with exact target identity and session-derived realtime authority', () => {
    const schema = (properties: JsonObject = {}): ApplicationMessageContractSchema => ({
      kind: 'declared' as const,
      runtime: 'arktype' as const,
      jsonSchema: { type: 'object', properties, required: Object.keys(properties), additionalProperties: false },
    });
    const classified = {
      classification: 'public' as const,
      permissionIds: [],
      grantable: false,
      delegable: false,
      scope: { kind: 'all' as const },
    };
    const base = graph('public');
    const actorGraph: ApplicationGraph = {
      ...base,
      nodes: [{
        id: 'actor.workspace.v1',
        kind: 'actor',
        name: 'workspace.v1',
        stability: 'experimental',
        definition: {
          id: 'workspace.v1',
          key: schema({ key: { type: 'string' } }),
          state: schema({ title: { type: 'string' } }),
          stateVersion: 1,
          migrationDigest: 'sha256:none',
          migrations: [],
          protocol: [
            { name: 'rename', kind: 'command', input: schema({ title: { type: 'string' } }), output: schema({ revision: { type: 'number' } }), authority: classified },
            { name: 'observe', kind: 'message', input: schema({ at: { type: 'string' } }), authority: classified },
            { name: 'connect', kind: 'connection', input: schema({ client: { type: 'string' } }), authority: classified },
            { name: 'cursor', kind: 'connectionMessage', input: schema({ position: { type: 'number' } }) },
            { name: 'disconnect', kind: 'disconnection', input: schema({ reason: { type: 'string' } }) },
            { name: 'broadcast', kind: 'broadcast', input: schema({ value: { type: 'string' } }) },
            { name: 'expire', kind: 'alarm', input: schema({ revision: { type: 'number' } }), authority: classified },
          ],
          requirements: {
            durableState: true,
            serializedTurns: true,
            transactionalOutbox: true,
            durableAlarms: true,
            realtimeConnections: true,
            connectionLeases: true,
            realtimeMessages: true,
            realtimeBroadcast: true,
          },
        },
        runtime: { interface: 'ActorRuntime', nodeId: 'provider.actor-runtime' },
        actorBindings: [{
          handler: 'rename',
          alias: 'sendObservation',
          actor: { nodeId: 'actor.workspace.v1' },
          member: 'observe',
          memberKind: 'message',
        }],
        handlers: [
          { member: 'rename', callback: { source: 'async () => ({ revision: 1 })' } },
          { member: 'observe', callback: { source: 'async () => undefined' } },
          { member: 'cursor', callback: { source: 'async () => undefined' } },
          { member: 'expire', callback: { source: 'async () => undefined' } },
        ],
        semantics: { serialization: 'fullTurnPerIdentity', admission: 'idempotentReceipt', references: 'inertAddress' },
      }],
    };
    const catalog = compileApplicationOperationCatalog(actorGraph, { requireClassified: true });

    expect(catalog.operations.map(({ id, kind }) => ({ id, kind }))).toEqual([
      { id: 'archimancy://actors/workspace.v1/operations/connect', kind: 'actor.connection' },
      { id: 'archimancy://actors/workspace.v1/operations/cursor', kind: 'actor.connection-message' },
      { id: 'archimancy://actors/workspace.v1/operations/disconnect', kind: 'actor.disconnection' },
      { id: 'archimancy://actors/workspace.v1/operations/expire', kind: 'actor.alarm' },
      { id: 'archimancy://actors/workspace.v1/operations/observe', kind: 'actor.message' },
      { id: 'archimancy://actors/workspace.v1/operations/rename', kind: 'actor.command' },
    ]);
    expect(catalog.operations.find(({ name }) => name === 'cursor')).toMatchObject({
      authority: { classification: 'application-policy', transports: ['http'] },
      placement: { runtime: 'actor-runtime' },
    });
    expect(catalog.operations.find(({ name }) => name === 'rename')?.target?.identity.schema).toEqual(schema({ key: { type: 'string' } }).jsonSchema);
    const workloadAuthority = compileApplicationWorkloadAuthority(actorGraph, catalog);
    expect(workloadAuthority.filter(({ workloadIdentity }) =>
      workloadIdentity.subject === 'actor.workspace.v1:rename')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          operationId: 'archimancy://actors/workspace.v1/operations/rename',
          transports: ['direct'],
        }),
        expect.objectContaining({
          operationId: 'archimancy://actors/workspace.v1/operations/observe',
          transports: ['direct'],
        }),
        expect.objectContaining({
          operationId: 'archimancy://actors/workspace.v1/operations/expire',
          transports: ['control-plane'],
        }),
      ]),
    );

    const actor = actorGraph.nodes[0];
    if (actor?.kind !== 'actor') throw new Error('Actor fixture is unavailable.');
    const renameOperation = 'archimancy://actors/workspace.v1/operations/rename' as const;
    const serviceIdentity = {
      id: 'identity:chirp:service:workspace-controller',
      kind: 'service' as const,
      issuer: 'archimancy://chirp',
      subject: 'workspace-controller',
    };
    const assignedActorGraph = {
      ...actorGraph,
      nodes: [
        {
          ...actor,
          definition: {
            ...actor.definition,
            protocol: actor.definition.protocol.map((member) =>
              member.name === 'rename'
                ? {
                    ...member,
                    authority: {
                      classification: 'unclassified' as const,
                      permissionIds: [],
                      grantable: false,
                      delegable: false,
                      scope: { kind: 'none' as const, reason: 'assigned by manifest' },
                    },
                  }
                : member),
          },
        },
        {
          id: 'authority-manifest.application',
          kind: 'authorityManifest' as const,
          name: 'application-authority',
          stability: 'stable' as const,
          manifest: {
            apiVersion: 'archimancy.authorityManifest/v1alpha1' as const,
            application: 'chirp',
            revision: 'sha256:actor-service',
            identities: [serviceIdentity],
            permissions: [{
              id: 'permission:chirp:workspace-rename',
              name: 'workspace-rename',
              operationIds: [renameOperation],
              scope: { kind: 'all' as const },
              grantable: false,
            }],
            roles: [],
            grants: [{
              id: 'grant:chirp:workspace-controller:rename',
              identity: serviceIdentity,
              permissionId: 'permission:chirp:workspace-rename',
              operationIds: [renameOperation],
              scope: { kind: 'all' as const },
              issuedBy: {
                id: 'identity:chirp:application',
                kind: 'service' as const,
                issuer: 'archimancy://chirp',
                subject: 'application-authority',
              },
              reason: 'Exact actor turn authority.',
            }],
            outcomes: [],
          },
        },
      ],
    } satisfies ApplicationGraph;
    const assignedCatalog = compileApplicationOperationCatalog(
      assignedActorGraph,
      { requireClassified: true },
    );
    const assignedAuthority = compileApplicationWorkloadAuthority(
      assignedActorGraph,
      assignedCatalog,
    ).filter(({ workloadIdentity }) =>
      workloadIdentity.subject === 'actor.workspace.v1:rename');
    expect(assignedAuthority).toHaveLength(3);
    expect(assignedAuthority).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          operationId: renameOperation,
          serviceIdentity,
        }),
      ]),
    );
    expect(assignedAuthority.every((envelope) =>
      envelope.serviceIdentity?.id === serviceIdentity.id)).toBe(true);
    expect(assignedAuthority.some(({ operationId }) =>
      operationId === 'archimancy://actors/workspace.v1/operations/connect')).toBe(false);
  });
});

describe('static grants for workflow task writes', () => {
  const operationId = 'archimancy://models/Post/operations/publish' as const;
  const runtimeIdentity = {
    id: 'identity:chirp:service:publisher-runtime',
    kind: 'service' as const,
    issuer: 'archimancy://chirp',
    subject: 'publisher-runtime',
  };
  const editorIdentity = {
    id: 'identity:chirp:service:editor',
    kind: 'service' as const,
    issuer: 'archimancy://chirp',
    subject: 'editor',
  };
  const applicationIdentity = {
    id: 'identity:chirp:application',
    kind: 'service' as const,
    issuer: 'archimancy://chirp',
    subject: 'application-authority',
  };
  const grant = (identity: typeof runtimeIdentity) => ({
    id: `grant:chirp:${identity.subject}:publish`,
    identity,
    permissionId: 'permission:chirp:publish',
    operationIds: [operationId],
    scope: { kind: 'all' as const },
    issuedBy: applicationIdentity,
  });
  const taskHandler = {
    id: 'task-handler.publish-post',
    kind: 'taskHandler',
    name: 'publish-post',
    stability: 'stable',
    task: { nodeId: 'task.publish-post' },
    workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.workflow-engine' },
    serviceIdentity: runtimeIdentity,
    operations: [{
      alias: 'publish',
      command: { nodeId: 'command.posts.publish.v1' },
      handler: { nodeId: 'commandHandler.post-publish' },
      authority: {
        apiVersion: 'archimancy.operationDependency/v1alpha1',
        alias: 'publish',
        operationId,
        invocation: 'context.invoke',
        authorization: 'reauthorize',
        restrictions: { target: { kind: 'all' }, predicates: [] },
        terminal: true,
      },
    }],
    retry: { mode: 'boundedExponentialBackoff', maxAttempts: 3, initialDelayMs: 100, maxDelayMs: 1000 },
    executionTimeoutSeconds: 60,
    scheduleTimeoutSeconds: 300,
    idempotency: { required: true, keySource: 'invocation', guarantee: 'atLeastOnceRetrySafe' },
    effectBoundary: 'externalEffectsAllowed',
    handlerSource: 'async () => ({})',
  };
  // The gateway exposes Post.publish, and a static permission assigns it to
  // an editor. A workflow task also writes it under its declared authority.
  const assignedGraph = (options: { readonly gateway: boolean; readonly grants: readonly ReturnType<typeof grant>[] }) => {
    const base = graph('unclassified');
    return {
      ...base,
      nodes: [
        ...base.nodes.filter((node) => options.gateway || node.kind !== 'gateway'),
        taskHandler,
        {
          id: 'authority-manifest.application',
          kind: 'authorityManifest',
          name: 'application-authority',
          stability: 'stable',
          manifest: {
            apiVersion: 'archimancy.authorityManifest/v1alpha1',
            application: 'chirp',
            revision: 'sha256:workflow-grants',
            identities: [applicationIdentity, runtimeIdentity, editorIdentity],
            permissions: [{
              id: 'permission:chirp:publish',
              name: 'publish',
              operationIds: [operationId],
              scope: { kind: 'all' },
              grantable: false,
            }],
            roles: [],
            grants: options.grants,
            outcomes: [],
          },
        },
      ],
    } as ApplicationGraph;
  };

  it('refuses a gateway-exposed write whose workflow identity has no static grant', () => {
    const missing = assignedGraph({ gateway: true, grants: [grant(editorIdentity)] });
    const catalog = compileApplicationOperationCatalog(missing, { requireClassified: true });
    expect(catalog.operations.find(({ id }) => id === operationId)?.authority.classification).toBe('assigned');
    // The run-time refusal this replaces: "Principal <identity> has no grant
    // for <operation>" (AUTHORIZATION_NO_GRANT) on the first workflow write
    // after the application reached Ready.
    let failure: unknown;
    try {
      compileApplicationWorkloadAuthority(missing, catalog);
    } catch (error) {
      failure = error;
    }
    expect(failure).toMatchObject({ code: 'APPLICATION_WORKFLOW_ASSIGNED_GRANT_MISSING' });
    const message = (failure as Error).message;
    expect(message).toContain(
      `- identity:chirp:service:publisher-runtime has no grant for Post.publish (${operationId}), written by task handler task-handler.publish-post as publish.`,
    );
    expect(message).toContain('AUTHORIZATION_NO_GRANT');
    expect(message).toContain('Fix: grant each identity the operation it writes');
  });

  it('accepts the gateway-exposed write once the workflow identity holds the grant', () => {
    const granted = assignedGraph({ gateway: true, grants: [grant(editorIdentity), grant(runtimeIdentity)] });
    const catalog = compileApplicationOperationCatalog(granted, { requireClassified: true });
    expect(compileApplicationWorkloadAuthority(granted, catalog)).toEqual([
      expect.objectContaining({ operationId, serviceIdentity: runtimeIdentity, transports: ['workflow'] }),
    ]);
    expect(applicationRedundantStaticGrants(granted, catalog)).toEqual([]);
  });

  it('refuses a grant that cannot authorize the workflow transport', () => {
    const httpOnly = assignedGraph({
      gateway: true,
      grants: [{ ...grant(runtimeIdentity), transports: ['http'] } as ReturnType<typeof grant>],
    });
    const catalog = compileApplicationOperationCatalog(httpOnly, { requireClassified: true });
    expect(() => compileApplicationWorkloadAuthority(httpOnly, catalog))
      .toThrow(/APPLICATION_WORKFLOW_ASSIGNED_GRANT_MISSING[\s\S]*publisher-runtime has no grant for Post\.publish/u);
  });

  it('accepts a static grant on a workflow-only write as redundant and reports it', () => {
    // The same grants as the gateway entrypoint, in an entrypoint without
    // the gateway: only the workflow reaches Post.publish.
    const workflowOnly = assignedGraph({ gateway: false, grants: [grant(runtimeIdentity)] });
    const catalog = compileApplicationOperationCatalog(workflowOnly, { requireClassified: true });
    expect(catalog.operations.find(({ id }) => id === operationId)?.authority).toMatchObject({
      classification: 'application-policy',
      transports: ['workflow'],
    });
    expect(compileApplicationWorkloadAuthority(workflowOnly, catalog)).toEqual([
      expect.objectContaining({ operationId, serviceIdentity: runtimeIdentity }),
    ]);
    expect(applicationRedundantStaticGrants(workflowOnly, catalog)).toEqual([{
      grantId: 'grant:chirp:publisher-runtime:publish',
      identityId: runtimeIdentity.id,
      operationId,
      operation: 'Post.publish',
      note: 'Static grant grant:chirp:publisher-runtime:publish for identity:chirp:service:publisher-runtime on Post.publish is redundant: only workflows reach this operation, under their declared authority.',
    }]);
  });
});
