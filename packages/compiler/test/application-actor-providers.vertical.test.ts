import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import {
  actor,
  app,
  applicationGraphFor,
  ApplicationHost,
  createApplicationActor,
  createApplicationActorTurnAuthority,
  createDeterministicApplicationActorRuntime,
  EventLog,
  installApplicationActorRuntimeResolver,
  WorkflowEngine,
  withApplicationActorTurnAuthority,
} from '@archimancy/archimancy';
import { stageApplicationManagedWorkflowStart } from '@archimancy/archimancy/actor-runtime';
import { type } from '@archimancy/archimancy/dsl';
import {
  type ApplicationWorkloadAuthorityEnvelope,
  canonicalJsonV1String,
  createApplicationExecutionPrincipalV1,
  deriveApplicationGraphFoundation,
  validateApplicationAdmissionContextV1,
} from '@archimancy/core';
import {
  createSignedEnvelopeCodec,
  signedEnvelopeUtf8Key,
  staticSignedEnvelopeKeyProvider,
} from '@archimancy/runtime';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { applicationProviderConsumerWorkloads } from '../src/application-deployment-graph.js';
import { generatedApplicationFetchGatewayModules } from '../src/application-fetch-gateway/index.js';
import { applicationActorWorkflowGatewayCallers } from '../src/application-workflows/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(
    directories.splice(0).map((directory) =>
      rm(directory, { recursive: true, force: true })),
  );
});

describe('actor callable providers', () => {
  it('preserves a clean external module operation through a local helper and generated host', async () => {
    const directory = await mkdtemp(
      join(process.cwd(), '.tmp-archimancy-actor-provider-'),
    );
    directories.push(directory);
    const providerPackage = join(
      directory,
      'node_modules',
      '@fixture',
      'acquisition',
    );
    await mkdir(providerPackage, { recursive: true });
    await writeFile(
      join(providerPackage, 'package.json'),
      JSON.stringify({
        name: '@fixture/acquisition',
        version: '1.0.0',
        type: 'module',
        exports: {
          '.': './index.js',
          './runtime': './runtime.js',
        },
      }),
    );
    await writeFile(join(providerPackage, 'runtime.js'), `
export async function acquireItem(input) {
  return { value: 'runtime:' + input.id };
}
`);
    await writeFile(join(providerPackage, 'index.js'), `
import { defineApplicationProvider, module } from '@archimancy/archimancy';
export const AcquisitionProvider = defineApplicationProvider({
  interface: 'AcquisitionProvider',
  version: 'v1alpha1',
  runtime: {
    operations: {
      acquire: {
        module: '@fixture/acquisition/runtime',
        export: 'acquireItem',
        access: {
          kind: 'provider',
          operations: ['connection.use', 'network.connect'],
        },
      },
    },
  },
  accepts: candidate => candidate?.kind === 'acquisition'
    && typeof candidate.acquire === 'function',
}).named('primary');
export const acquisition = module('acquisition', application => {
  const provider = application.inject(AcquisitionProvider);
  return { acquire: provider.acquire };
});
`);
    const entrypoint = join(directory, 'application.ts');
    await writeFile(entrypoint, `
import { actor, app, ApplicationHost } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { AcquisitionProvider, acquisition } from '@fixture/acquisition';

const application = app('actor-provider', {
  namespace: 'actor-provider',
  spec: type({ profile: "'starter' | 'dedicated'" }),
  status: type({ ready: 'boolean' }),
});
application.provide(
  ApplicationHost,
  ApplicationHost.managed({ replicas: 1, port: 3_000 }),
);
const implementation = source => ({
  kind: 'acquisition',
  async acquire(input) { return { value: source + ':' + input.id }; },
});
application.profile(application.installation.spec, 'profile')
  .provide(AcquisitionProvider)
  .starter(() => implementation('starter'))
  .dedicated(() => implementation('dedicated'))
  .exhaustive();
const { acquire } = application.include(acquisition);
const directProvider = application.inject(AcquisitionProvider);
async function acquireThroughHelper(id) {
  return acquire({ id });
}
const Workspace = application.actor('workspace.v1', {
  key: type('string'),
  state: type({ value: 'string' }),
  protocol: {
    refresh: actor.command({
      input: type({ id: 'string' }),
      output: type({ value: 'string' }),
    }),
    directRefresh: actor.command({
      input: type({ id: 'string' }),
      output: type({ value: 'string' }),
    }),
  },
});
Workspace.on.initialize(() => ({ value: '' }));
Workspace.on.refresh(async (turn, input) => {
  const acquired = await acquireThroughHelper(input.id);
  await turn.setState({ value: acquired.value });
  return { value: acquired.value };
});
Workspace.on.directRefresh(async (turn, input) => {
  const acquired = await directProvider.acquire({ id: input.id });
  await turn.setState({ value: acquired.value });
  return { value: acquired.value };
});
export const actorProviderStack = application.composition;
`);

    // In-process discovery loads @archimancy/archimancy from dist/, which replaces the
    // global managed-effects AsyncLocalStorage resolver installed by Vitest's src/ alias.
    const managedEffectsResolverSymbol = Symbol.for('@archimancy/application-managed-effects-resolver');
    const previousManagedEffectsResolver = Reflect.get(globalThis, managedEffectsResolverSymbol);
    let discovered: Awaited<ReturnType<typeof discoverApplicationGraphWithExports>>;
    try {
      discovered = await discoverApplicationGraphWithExports(
        entrypoint,
        'actorProviderStack',
      );
    } finally {
      if (previousManagedEffectsResolver === undefined) {
        Reflect.deleteProperty(globalThis, managedEffectsResolverSymbol);
      } else {
        Reflect.set(globalThis, managedEffectsResolverSymbol, previousManagedEffectsResolver);
      }
    }
    expect(
      discovered.ok,
      discovered.ok ? undefined : discovered.error.message,
    ).toBe(true);
    if (!discovered.ok) return;
    const actorNode = discovered.value.graph.nodes.find(
      (node) => node.kind === 'actor',
    );
    expect(actorNode).toMatchObject({
      kind: 'actor',
      providerBindings: expect.arrayContaining([expect.objectContaining({
        identifier: expect.stringContaining('acquire'),
        provider: {
          interface: 'AcquisitionProvider',
          nodeId: 'provider.acquisition-provider.v1alpha1.primary',
          qualification: expect.objectContaining({ name: 'primary' }),
        },
        operation: {
          member: 'acquire',
          runtime: {
            module: '@fixture/acquisition/runtime',
            export: 'acquireItem',
            access: {
              kind: 'provider',
              operations: ['connection.use', 'network.connect'],
            },
          },
        },
      })]),
    });
    expect(discovered.value.graph.edges).toContainEqual({
      from: { nodeId: 'provider.acquisition-provider.v1alpha1.primary' },
      to: { nodeId: 'actor.workspace.v1' },
      relationship: 'provides',
    });
    expect(actorNode?.providerBindings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          identifier: 'directRefresh:directProvider.acquire',
          operation: expect.objectContaining({ member: 'acquire' }),
        }),
        expect.objectContaining({
          identifier: 'refresh:acquire',
          operation: expect.objectContaining({ member: 'acquire' }),
        }),
      ]),
    );
    const foundation = deriveApplicationGraphFoundation(
      discovered.value.graph,
      { workspaceRoot: directory },
    );
    expect(foundation.runtimeAccess).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          consumer: expect.objectContaining({ nodeId: 'actor.workspace.v1' }),
          target: {
            capabilityId: 'provider.acquisition-provider.v1alpha1.primary',
            operation: 'connection.use',
            scope: {
              kind: 'resource',
              resourceId: 'provider.acquisition-provider.v1alpha1.primary',
            },
          },
        }),
        expect.objectContaining({
          consumer: expect.objectContaining({ nodeId: 'actor.workspace.v1' }),
          target: {
            capabilityId: 'provider.acquisition-provider.v1alpha1.primary',
            operation: 'network.connect',
            scope: {
              kind: 'resource',
              resourceId: 'provider.acquisition-provider.v1alpha1.primary',
            },
          },
        }),
      ]),
    );

    const modules = generatedApplicationFetchGatewayModules(
      discovered.value.graph,
    );
    expect(modules).toBeDefined();
    const gatewaySource = modules?.files['gateway.generated.ts'] ?? '';
    const generatedFiles = Object.values(modules?.files ?? {}).join('\n');
    expect(generatedFiles).toContain('@fixture/acquisition/runtime');
    expect(generatedFiles).toContain('acquireItem');
    expect(generatedFiles).toContain('acquireThroughHelper');
    expect(gatewaySource).toContain('instrumentApplicationProviderOperation');
    expect(gatewaySource).toContain('"interface":"AcquisitionProvider"');
    expect(gatewaySource).toContain('"member":"acquire"');
    expect(generatedFiles).not.toContain(
      '@archimancy/archimancy/provider-extension-runtime',
    );
    expect(generatedFiles).not.toContain('application.inject');
    expect(generatedFiles).not.toContain('application.profile');
    expect(generatedFiles).not.toContain('application.provide');
    expect(gatewaySource).toContain('createCallback_actor_refresh_');
    expect(gatewaySource).toContain('createCallback_actor_directRefresh_');

    const callbackModule = Object.entries(modules?.files ?? {}).find(
      ([name]) => name.startsWith('actor-refresh-'),
    )?.[1];
    expect(callbackModule).toBeDefined();
    if (!callbackModule) return;
    // typecast: dynamically evaluates the generated callback factory contract.
    const createCallback = Function(
      `${callbackModule.replace('export function createCallback', 'function createCallback')}\nreturn createCallback;`,
    )() as (bindings: Readonly<Record<string, unknown>>) => (
      turn: { readonly setState: (state: unknown) => Promise<void> },
      input: { readonly id: string },
    ) => Promise<unknown>;
    const states: unknown[] = [];
    const callback = createCallback({
      acquire: async ({ id }: { readonly id: string }) => ({
        value: `runtime:${id}`,
      }),
    });
    await expect(callback({
      async setState(state: unknown) {
        states.push(state);
      },
    }, { id: 'item-1' })).resolves.toEqual({ value: 'runtime:item-1' });
    expect(states).toEqual([{ value: 'runtime:item-1' }]);

    const directCallbackModule = Object.entries(modules?.files ?? {}).find(
      ([name]) => name.startsWith('actor-directRefresh-'),
    )?.[1];
    expect(directCallbackModule).toBeDefined();
    if (!directCallbackModule) return;
    expect(directCallbackModule).not.toContain('import ');
    // typecast: dynamically evaluates the generated nested provider binding.
    const createDirectCallback = Function(
      `${directCallbackModule.replace('export function createCallback', 'function createCallback')}\nreturn createCallback;`,
    )() as (bindings: Readonly<Record<string, unknown>>) => (
      turn: { readonly setState: (state: unknown) => Promise<void> },
      input: { readonly id: string },
    ) => Promise<unknown>;
    const directStates: unknown[] = [];
    const directCallback = createDirectCallback({
      directProvider: {
        acquire: async ({ id }: { readonly id: string }) => ({
          value: `direct-runtime:${id}`,
        }),
      },
    });
    await expect(directCallback({
      async setState(state: unknown) {
        directStates.push(state);
      },
    }, { id: 'item-2' })).resolves.toEqual({
      value: 'direct-runtime:item-2',
    });
    expect(directStates).toEqual([{ value: 'direct-runtime:item-2' }]);

    expect([
      ...applicationProviderConsumerWorkloads(
        discovered.value.graph,
        new Set(['provider.acquisition-provider.v1alpha1.primary']),
      ),
    ]).toEqual(['actor-provider-web']);

    const missingRuntimeGraph = {
      ...discovered.value.graph,
      nodes: discovered.value.graph.nodes.map((node) =>
        node.kind === 'actor'
          ? {
              ...node,
              providerBindings: (node.providerBindings ?? []).map((binding) => ({
                ...binding,
                ...(binding.operation
                  ? { operation: { member: binding.operation.member } }
                  : {}),
              })),
            }
          : node),
    };
    expect(() => generatedApplicationFetchGatewayModules(missingRuntimeGraph))
      .toThrow(/no public static runtime operation/);

    const privateRuntimeGraph = {
      ...discovered.value.graph,
      nodes: discovered.value.graph.nodes.map((node) =>
        node.kind === 'actor'
          ? {
              ...node,
              providerBindings: (node.providerBindings ?? []).map((binding) => ({
                ...binding,
                ...(binding.operation
                  ? {
                      operation: {
                        ...binding.operation,
                        runtime: {
                          module: '../private-runtime.js',
                          export: 'acquireItem',
                          // typecast: retain the literal access discriminant in the adversarial graph fixture.
                          access: 'none' as const,
                        },
                      },
                    }
                  : {}),
              })),
            }
          : node),
    };
    expect(() => generatedApplicationFetchGatewayModules(privateRuntimeGraph))
      .toThrow(/invalid public runtime export/);
  }, 120_000);

  it('lowers actor workflowBindings into staged outbox workflow-start delivery and admits the host as a workflow caller', async () => {
    const application = app('actor-workflow-lowering', {
      namespace: 'actor-workflow-lowering',
    });
    application.provide(ApplicationHost, ApplicationHost.kubernetes({ name: 'actor-wf-web', namespace: 'actor-workflow-lowering' }));
    application.provide(EventLog, EventLog.jetStream({ name: 'actor-wf-nats' }));
    application.provide(WorkflowEngine, WorkflowEngine.hatchet({ name: 'actor-wf-hatchet', namespace: 'actor-workflow-lowering' }));

    const RunDispatch = application.workflow(
      'example.dispatch.v1',
      {
        input: type({ targetId: 'string' }),
        output: type({ ok: 'boolean' }),
      },
      async () => ({ ok: true }),
    );
    const Coordinator = application.actor('coordinator.v1', {
      key: type('string'),
      state: type({ count: 'number.integer >= 0' }),
      protocol: {
        wake: actor.alarm(type({ targetId: 'string' })),
      },
    });
    Coordinator.on.initialize(() => ({ count: 0 }));
    const wakeHandler = async (
      turn: Parameters<Parameters<typeof Coordinator.on.wake>[0]>[0],
      input: { readonly targetId: string },
    ) => {
      const current = await turn.state();
      await turn.setState({ count: current.count + 1 });
      await RunDispatch.start({ targetId: input.targetId });
    };
    Object.defineProperty(wakeHandler, Symbol.for('archimancy.applicationCallbackDependencies'), {
      value: [{ identifier: 'RunDispatch', value: RunDispatch, awaited: true, returned: false }],
    });
    Coordinator.on.wake(wakeHandler);

    const graph = applicationGraphFor(application);
    expect(graph).toBeDefined();
    if (!graph) return;
    const worker = graph.nodes.find((node) => node.kind === 'workflowWorker');
    expect(worker).toBeDefined();
    if (!worker || worker.kind !== 'workflowWorker') return;

    // Host service account is admitted as a workflow gateway caller for actor workflowBindings.
    const callers = applicationActorWorkflowGatewayCallers(graph, worker);
    expect(callers).toEqual([
      expect.objectContaining({
        operator: 'actor-wf-web',
        namespace: 'actor-workflow-lowering',
        serviceAccount: 'actor-wf-web',
        contracts: ['example.dispatch.v1'],
      }),
    ]);

    // Fetch gateway emits stagedActorWorkflowHandle, deliverApplicationActorWorkflowStart, and delivers workflow starts.
    const modules = generatedApplicationFetchGatewayModules(graph, {
      workflowGateway: { kind: 'kubernetes', implementation: 'kubernetes-workflow-gateway' },
    });
    const gatewaySource = modules?.files['gateway.generated.ts'] ?? '';
    expect(gatewaySource).toContain('function stagedActorWorkflowHandle(');
    expect(gatewaySource).toContain('deliverApplicationActorWorkflowStart');
    expect(gatewaySource).toContain('deliverWorkflowStart: deliverApplicationActorWorkflowStart');
    expect(gatewaySource).toContain('ARCHIMANCY_WORKFLOW_GATEWAY_TOKEN_FILE');

    // Execute the exact emitted deliverApplicationActorWorkflowStart against an actor turn
    // whose original caller deadline has already expired before post-commit retry.
    const startIdx = gatewaySource.indexOf('const deliverApplicationActorWorkflowStart = async (effect) => {');
    const endIdx = gatewaySource.indexOf('const applicationActors = [', startIdx);
    expect(startIdx).toBeGreaterThan(-1);
    expect(endIdx).toBeGreaterThan(startIdx);
    const deliverSource = gatewaySource.slice(startIdx, endIdx);

    const baseMs = Date.parse('2026-12-01T12:00:00.000Z');
    vi.useFakeTimers();
    try {
      vi.setSystemTime(baseMs);
      const secret = 'neutral-test-secret-0123456789abcdef';
      const codec = createSignedEnvelopeCodec({
        purpose: 'archimancy.workflow-gateway-admission/v1',
        keys: staticSignedEnvelopeKeyProvider({
          current: {
            id: 'application-internal-operation',
            key: signedEnvelopeUtf8Key(secret),
          },
        }),
        validatePayload: (value) => validateApplicationAdmissionContextV1(value),
        maximumEncodedBytes: 32_768,
        maximumLifetimeMs: 60_000,
      });

      const received: Array<{ readonly idempotencyKey: string | null; readonly body: { readonly admission: string } }> = [];
      let failuresRemaining = 3;
      const fakeFetch = async (_url: string, init: { readonly headers: Record<string, string>; readonly body: string }) => {
        if (failuresRemaining > 0) {
          failuresRemaining -= 1;
          throw new Error('transient network failure before post-commit delivery');
        }
        received.push({
          idempotencyKey: init.headers['idempotency-key'] ?? null,
          // typecast: parses JSON body emitted by deliverApplicationActorWorkflowStart.
          body: JSON.parse(init.body) as { readonly admission: string },
        });
        return new Response(JSON.stringify({ id: 'wf-run-1', admittedAt: new Date().toISOString() }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      };

      // typecast: runInNewContext returns untyped VM exports for the emitted delivery function.
      const deliver = runInNewContext(`${deliverSource}\n; deliverApplicationActorWorkflowStart`, {
        applicationActorWorkflowTargets: new Map([['example.dispatch.v1', 'http://workflow-gateway.internal']]),
        scheduledWorkflowGatewayToken: async () => 'svc-token',
        scheduledWorkflowAdmission: codec,
        fetch: fakeFetch,
        AbortSignal,
        Response,
        Map,
        Date,
        Error,
        JSON,
        String,
        Math,
        setTimeout: (fn: () => void) => { fn(); return 0; },
        encodeURIComponent,
      }) as (effect: unknown) => Promise<void>;

      const shortDeadline = new Date(baseMs + 5_000).toISOString();
      const trustedContextValues = { tenantId: 'tenant-1' };
      const trustedContextDigest = `sha256:${createHash('sha256').update(canonicalJsonV1String(trustedContextValues)).digest('hex')}`;
      const workloadIdentity = {
        id: 'workload:actor-wf-web',
        kind: 'workload' as const,
        issuer: 'archimancy://actor-workflow-lowering',
        subject: 'actor-wf-web',
      };
      const envelope: ApplicationWorkloadAuthorityEnvelope = {
        id: 'envelope:coordinator.v1:enqueue',
        apiVersion: 'archimancy.workloadAuthority/v1alpha1',
        catalogRevision: 'catalog-rev-1',
        workloadIdentity,
        operationId: 'archimancy://actors/coordinator.v1/operations/enqueue',
        restrictions: { predicates: [] },
        inputSchemaDigest: `sha256:${'0'.repeat(64)}`,
        transports: ['event'],
        audiences: ['actor-workflow-lowering'],
        delegation: 'forbidden',
        impersonation: 'forbidden',
      };
      const principal = createApplicationExecutionPrincipalV1({
        application: 'actor-workflow-lowering',
        executionKind: 'processor',
        executionId: 'actor-wf-web:evt-1',
        attempt: 1,
        workloadIdentity,
        envelopes: [envelope],
        trustedContextDigest,
        audience: ['actor-workflow-lowering'],
        catalogRevision: 'catalog-rev-1',
        authorityRevision: 'rev-1',
        deadline: shortDeadline,
        cancellationRevision: 'active:actor-wf-web:evt-1',
        authenticationMethod: 'archimancy-postgres-stream-delivery/v1',
      });
      const turnAuthority = createApplicationActorTurnAuthority({
        admission: {
          principal,
          trustedContext: trustedContextValues,
        },
        operationId: 'archimancy://actors/coordinator.v1/operations/enqueue',
        correlationId: 'corr-1',
        causationId: 'cause-1',
        deadline: shortDeadline,
        causalPrincipal: { id: 'svc-caller' },
      });

      const coordinator = createApplicationActor('coordinator.v1', {
        key: type('string'),
        state: type({ count: 'number.integer >= 0' }),
        protocol: {
          enqueue: actor.command({
            input: type({ targetId: 'string' }),
            output: type({ count: 'number.integer >= 0' }),
          }),
        },
      });
      coordinator.on.initialize(() => ({ count: 0 }));
      coordinator.on.enqueue(async (turn, input) => {
        const next = { count: (await turn.state()).count + 1 };
        await turn.setState(next);
        const staged = stageApplicationManagedWorkflowStart({
          kind: 'workflow',
          contract: { id: 'example.dispatch.v1', name: 'example.dispatch', version: 'v1' },
          input: { targetId: input.targetId },
          idempotencyKey: `dispatch:${input.targetId}`,
        });
        expect(staged).toBeDefined();
        return next;
      });

      const runtime = createDeterministicApplicationActorRuntime({
        deliverWorkflowStart: async (effect) => deliver(effect),
      });
      const disposeRuntime = installApplicationActorRuntimeResolver(() => runtime);
      try {
        // Commit turn staging workflow.start with a 5s caller deadline; all 3 initial delivery attempts fail,
        // retaining the effect durably in the actor outbox.
        const committed = await withApplicationActorTurnAuthority(
          turnAuthority,
          () => coordinator.enqueue('k-1', { targetId: 't-1' }, { idempotencyKey: 'op-1' }),
        );
        expect(committed).toEqual({ count: 1 });
        expect(received).toHaveLength(0);
        expect(runtime.snapshot().effects).toHaveLength(1);

        // Advance well past the original 5s caller deadline and retry post-commit delivery (status: 'prior').
        vi.setSystemTime(baseMs + 120_000);
        await runtime.drainEffects();
        expect(received).toHaveLength(1);
        expect(received[0]?.idempotencyKey).toBe('dispatch:t-1');
        expect(runtime.snapshot().effects).toHaveLength(0);

        const verified = await codec.verify(received[0]?.body.admission ?? '');
        expect(verified.payload.deadline).toBe(new Date(baseMs + 120_000 + 60_000).toISOString());
        expect(verified.payload.operation).toEqual({
          id: 'archimancy://actors/coordinator.v1/operations/enqueue',
          transport: 'actor',
        });

        // Also assert verbatim preservation of every authority/principal/tenant/correlation/operation field
        // when retrying a committed turn effect whose original caller deadline already expired.
        const directEffect = {
          kind: 'workflowStart' as const,
          effectId: 'wf-start-1',
          operationId: 'op-expired',
          targetKind: 'workflow' as const,
          contract: { id: 'example.dispatch.v1', name: 'example.dispatch', version: 'v1' },
          payload: { targetId: 't-2' },
          idempotencyKey: 'dispatch:t-2',
          partitionKey: 'k-1',
          authority: turnAuthority,
        };
        await deliver(directEffect);
        expect(received).toHaveLength(2);
        const verifiedDirect = await codec.verify(received[1]?.body.admission ?? '');
        expect(verifiedDirect.payload.principal.kind).toBe('execution');
        if (verifiedDirect.payload.principal.kind === 'execution') {
          expect(verifiedDirect.payload.principal.workloadIdentity).toEqual(workloadIdentity);
        }
        expect(verifiedDirect.payload.principal.authorityRevision).toBe('rev-1');
        expect(verifiedDirect.payload.authorityRevision).toBe('rev-1');
        expect(verifiedDirect.payload.correlationId).toBe('corr-1');
        expect(verifiedDirect.payload.causationId).toBe('cause-1');
        expect(verifiedDirect.payload.operation).toEqual({
          id: 'archimancy://actors/coordinator.v1/operations/enqueue',
          transport: 'actor',
        });
        expect(verifiedDirect.payload.trustedContext.values).toEqual({ tenantId: 'tenant-1' });
        expect(verifiedDirect.payload.deadline).toBe(new Date(baseMs + 120_000 + 60_000).toISOString());

        // Outbox is completely drained: a second drain sends zero duplicate requests.
        await runtime.drainEffects();
        expect(received).toHaveLength(2);
      } finally {
        disposeRuntime();
      }
    } finally {
      vi.useRealTimers();
    }
  });
});
