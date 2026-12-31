import { createHash } from 'node:crypto';
import { ActorRuntime, WorkflowEngine, app, applicationGraphFor, type, workflow } from '@archimancy/archimancy';
import { describe, expect, it } from 'vitest';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { workflowResources } from '../src/application-workflows/resources.js';
import { generatedWorkerSource } from '../src/application-workflows/source.js';

describe('WorkflowEngine.rivet compiler lowering', () => {
  it('validates pool separation and lowers Rivet workflow worker resources without Hatchet', () => {
    const actorRuntime = ActorRuntime.rivet({
      endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420',
      namespace: 'sample-staging',
      pool: 'actors',
      token: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'sample-platform-rivet' }, key: 'token' },
    });

    expect(() => WorkflowEngine.rivet({ pool: 'actors', actorRuntime })).toThrow('must differ from the actor runtime');

    const workflowEngine = WorkflowEngine.rivet({
      pool: 'workflows',
      namespace: 'sample-staging',
      actorRuntime,
    });

    const sample = app('sample-rivet-workflows');
    sample.provide(ActorRuntime, actorRuntime);
    sample.provide(WorkflowEngine, workflowEngine);
    sample.workflow(
      'sample.ping.v1',
      { input: type({ message: 'string' }), output: type({ ok: 'boolean' }) },
      async () => ({ ok: true }),
    );

    const graph = applicationGraphFor(sample);
    expect(graph).toBeDefined();
    if (!graph) throw new Error('Expected application graph.');
    const worker = graph.nodes.find((node) => node.kind === 'workflowWorker');
    expect(worker?.kind).toBe('workflowWorker');
    if (worker?.kind !== 'workflowWorker') throw new Error('Expected workflowWorker node.');

    const contract = workflowContract(graph, worker);
    const resources = workflowResources(contract, 'sample-workflows', 'sample:test', 'sha256:test', false);
    const deployment = resources.find((resource) => resource.kind === 'Deployment');
    expect(deployment).toBeDefined();

    const spec: unknown = deployment && 'spec' in deployment ? Reflect.get(deployment, 'spec') : undefined;
    const template: unknown = spec && typeof spec === 'object' ? Reflect.get(spec, 'template') : undefined;
    const podSpec: unknown = template && typeof template === 'object' ? Reflect.get(template, 'spec') : undefined;
    const initContainers: unknown = podSpec && typeof podSpec === 'object' ? Reflect.get(podSpec, 'initContainers') : undefined;
    const volumes: unknown = podSpec && typeof podSpec === 'object' ? Reflect.get(podSpec, 'volumes') : undefined;
    const containers: unknown = podSpec && typeof podSpec === 'object' ? Reflect.get(podSpec, 'containers') : undefined;
    const env: unknown = Array.isArray(containers) && containers[0] && typeof containers[0] === 'object'
      ? Reflect.get(containers[0], 'env')
      : [];

    expect(initContainers).toBeUndefined();
    expect(volumes).toBeUndefined();
    const envList = Array.isArray(env) ? env : [];
    const envNames = envList.map((entry: unknown) => (entry && typeof entry === 'object' ? Reflect.get(entry, 'name') : undefined));
    expect(envNames).toContain('ARCHIMANCY_WORKFLOW_ENGINE');
    expect(envNames).toContain('ARCHIMANCY_RIVET_WORKFLOW_POOL');
    expect(envNames).toContain('ARCHIMANCY_RIVET_WORKFLOW_NAMESPACE');
    expect(envNames).toContain('ARCHIMANCY_RIVET_ENDPOINT');
    expect(envNames).toContain('ARCHIMANCY_RIVET_NAMESPACE');
    expect(envNames).toContain('ARCHIMANCY_RIVET_TOKEN');
    expect(envNames).not.toContain('HATCHET_CLIENT_TOKEN');
    expect(envNames).not.toContain('HATCHET_CLIENT_HOST_PORT');
    expect(envNames).not.toContain('HATCHET_CLIENT_API_URL');
    expect(envNames).not.toContain('ARCHIMANCY_RIVET_COMPLETED_RUN_RETENTION_MS');
    expect(envNames).not.toContain('ARCHIMANCY_RIVET_DESTROY_EXPIRED_IDEMPOTENCY_ACTORS');
  });

  it('validates and projects completedRunRetentionMs and destroyExpiredIdempotencyActors onto compiled Rivet workflow workloads', () => {
    const actorRuntime = ActorRuntime.rivet({
      endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420',
      namespace: 'sample-prod',
      pool: 'actors',
      token: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'sample-platform-rivet' }, key: 'token' },
    });

    expect(() => WorkflowEngine.rivet({ pool: 'workflows', actorRuntime, completedRunRetentionMs: 0 }))
      .toThrow(/completedRunRetentionMs/u);
    expect(() => WorkflowEngine.rivet({ pool: 'workflows', actorRuntime, completedRunRetentionMs: -1 }))
      .toThrow(/completedRunRetentionMs/u);
    expect(() => WorkflowEngine.rivet({ pool: 'workflows', actorRuntime, completedRunRetentionMs: 1.5 }))
      .toThrow(/completedRunRetentionMs/u);
    // typecast: negative runtime check for invalid value passed from untyped caller.
    expect(() => WorkflowEngine.rivet({ pool: 'workflows', actorRuntime, destroyExpiredIdempotencyActors: 'false' as unknown as boolean }))
      .toThrow(/destroyExpiredIdempotencyActors/u);

    const sample = app('sample-rivet-workflows-retention');
    sample.provide(ActorRuntime, actorRuntime);
    sample.provide(WorkflowEngine, WorkflowEngine.rivet({
      pool: 'workflows',
      namespace: 'sample-prod',
      actorRuntime,
      completedRunRetentionMs: false,
      destroyExpiredIdempotencyActors: false,
    }));
    sample.workflow(
      'sample.ping.v1',
      { input: type({ message: 'string' }), output: type({ ok: 'boolean' }) },
      async () => ({ ok: true }),
    );

    const graph = applicationGraphFor(sample);
    if (!graph) throw new Error('Expected application graph.');
    const worker = graph.nodes.find((node) => node.kind === 'workflowWorker');
    if (worker?.kind !== 'workflowWorker') throw new Error('Expected workflowWorker node.');

    const contract = workflowContract(graph, worker);
    const resources = workflowResources(contract, 'sample-workflows', 'sample:test', 'sha256:test', false);
    const deployment = resources.find((resource) => resource.kind === 'Deployment');
    const spec: unknown = deployment && 'spec' in deployment ? Reflect.get(deployment, 'spec') : undefined;
    const template: unknown = spec && typeof spec === 'object' ? Reflect.get(spec, 'template') : undefined;
    const podSpec: unknown = template && typeof template === 'object' ? Reflect.get(template, 'spec') : undefined;
    const containers: unknown = podSpec && typeof podSpec === 'object' ? Reflect.get(podSpec, 'containers') : undefined;
    const env: unknown = Array.isArray(containers) && containers[0] && typeof containers[0] === 'object'
      ? Reflect.get(containers[0], 'env')
      : [];
    const envMap = new Map(
      (Array.isArray(env) ? env : [])
        .filter((entry): entry is Record<string, unknown> => Boolean(entry && typeof entry === 'object'))
        .map((entry) => [entry.name, entry.value]),
    );
    expect(envMap.get('ARCHIMANCY_RIVET_COMPLETED_RUN_RETENTION_MS')).toBe('false');
    expect(envMap.get('ARCHIMANCY_RIVET_DESTROY_EXPIRED_IDEMPOTENCY_ACTORS')).toBe('false');
  });

  it('lowers eligible same-pool context.task calls in-actor via durable step while preserving child workflows, cross-pool routing, and N-1 legacy replay fallback', async () => {
    const actorRuntime = ActorRuntime.rivet({
      endpoint: 'http://rivet.platform-rivet.svc.cluster.local:6420',
      namespace: 'sample-inline',
      pool: 'actors',
      token: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'sample-platform-rivet' }, key: 'token' },
    });
    const sample = app('sample-rivet-inline-tasks');
    sample.provide(ActorRuntime, actorRuntime);
    sample.provide(WorkflowEngine, WorkflowEngine.rivet({
      pool: 'workflows',
      namespace: 'sample-inline',
      actorRuntime,
    }));
    const ComputeDef = workflow('sample.compute.v1', {
      input: type({ value: 'number' }),
      output: type({ doubled: 'number' }),
    });
    const SubDef = workflow('sample.sub.v1', {
      input: type({ value: 'number' }),
      output: type({ ok: 'boolean' }),
    });
    const ParentDef = workflow('sample.parent.v1', {
      input: type({ value: 'number' }),
      output: type({ ok: 'boolean' }),
    });
    sample.workflow(ComputeDef, { retries: 2 }, async (input) => ({ doubled: input.value * 2 }));
    sample.workflow(SubDef, {}, async () => ({ ok: true }));
    sample.workflow(ParentDef, {}, async (input) => ({ ok: input.value > 0 }));

    const graph = applicationGraphFor(sample.composition);
    if (!graph) throw new Error('Expected application graph.');
    const worker = graph.nodes.find((node) => node.kind === 'workflowWorker');
    if (worker?.kind !== 'workflowWorker') throw new Error('Expected workflowWorker node.');
    const baseContract = workflowContract(graph, worker);
    const computeTaskEntry = baseContract.tasks[0];
    const subWorkflowEntry = baseContract.workflows.find((entry) => entry.workflow.name === 'sample.sub.v1');
    const parentWorkflowEntry = baseContract.workflows.find((entry) => entry.workflow.name === 'sample.parent.v1');
    if (!computeTaskEntry || !subWorkflowEntry || !parentWorkflowEntry) {
      throw new Error(`Expected compiled task/workflows, got tasks=${baseContract.tasks.length} workflows=${baseContract.workflows.map(w => w.workflow.name).join(',')}`);
    }
    const contract = {
      ...baseContract,
      tasks: [{
        task: { ...computeTaskEntry.task, id: 'task.sample-compute', name: 'sample.compute.v1' },
        handler: { ...computeTaskEntry.handler, id: 'task-handler.sample-compute', task: { nodeId: 'task.sample-compute' } },
      }],
      contractNames: {
        ...baseContract.contractNames,
        'task.sample-compute': 'sample.compute.v1',
      },
      workflows: [
        subWorkflowEntry,
        {
          workflow: parentWorkflowEntry.workflow,
          handler: {
            ...parentWorkflowEntry.handler,
            tasks: [{ nodeId: 'task.sample-compute' }],
            childWorkflows: [{ nodeId: subWorkflowEntry.workflow.id }],
            taskBindings: [{ alias: 'compute', task: { nodeId: 'task.sample-compute' } }],
            childWorkflowBindings: [{ alias: 'sub', workflow: { nodeId: subWorkflowEntry.workflow.id } }],
          },
        },
      ],
    };
    const source = generatedWorkerSource(contract, 'kubernetes');

    expect(source).toContain('inline: true,');
    expect(source).toContain('rivetInlineTaskRunners[name] = {');
    expect(source).toContain('return spawnWorkflowTask(context, resolveDeclaration(registry, taskBindings, \'task\', alias), input, childMetadata, taskBindings[alias], () => ++taskCounter);');
    expect(source).toContain('return spawnWorkflowChild(context, resolveDeclaration(registry, childBindings, \'child workflow\', alias), input, childMetadata, childBindings[alias]);');

    const startIdx = source.indexOf('function sanitizeInlineTaskMetadata(');
    const endIdx = source.indexOf('\nfunction continueAsNewRequest(', startIdx);
    expect(startIdx).toBeGreaterThan(-1);
    expect(endIdx).toBeGreaterThan(startIdx);
    const slice = source.slice(startIdx, endIdx);

    const causalSym = Symbol('causal');
    const telemetrySym = Symbol('telemetry');
    const proofSym = Symbol('proof');
    const admissionSym = Symbol('admission');
    const legacySym = Symbol.for('archimancy.rivet.hasLegacyChild');

    const stepCalls: Array<{ name: string; options: unknown; runId: string; input: unknown; metadata: unknown }> = [];
    const childCalls: Array<{ contract: string; input: unknown; options: unknown }> = [];
    const inlineRunners: Record<string, { run: (ctx: { input: unknown; metadata: unknown; runId: string }) => Promise<unknown>; stepOptions: unknown }> = {
      'sample.compute.v1': {
        stepOptions: { retries: 2, retryBackoffBaseMs: 1_000, retryBackoffFactor: 2, retryBackoffMaxMs: 60_000, timeoutMs: 30_000 },
        run: async (taskCtx) => {
          const latest = stepCalls.at(-1);
          if (latest) {
            latest.runId = taskCtx.runId;
            latest.input = taskCtx.input;
            latest.metadata = taskCtx.metadata;
          }
          const value = typeof taskCtx.input === 'object' && taskCtx.input !== null
            ? Reflect.get(taskCtx.input, 'value')
            : undefined;
          return { doubled: Number(value) * 2 };
        },
      },
      'sample.remote.v1': {
        stepOptions: { retries: 0 },
        run: async () => ({ doubled: -1 }),
      },
    };
    const buildCtx = (legacy = false) => ({
      runId: 'parent-run-1',
      input: { value: 999 },
      metadata: { idempotencyKey: 'parent-key' },
      [legacySym]: (contractName: string, _key?: string) => legacy && contractName === 'sample.compute.v1',
      step: async (name: string, fn: () => Promise<unknown>, options: unknown) => {
        stepCalls.push({ name, options, runId: '', input: undefined, metadata: undefined });
        return fn();
      },
      child: async (contractName: string, input: unknown, options: unknown) => {
        childCalls.push({ contract: contractName, input, options });
        return { viaChild: true, contractName };
      },
      sleep: async () => {},
      waitFor: async () => undefined,
      now: async () => new Date(0),
      cancelled: false,
      rethrowIfCancelled: () => {},
    });

    const factory = new Function(
      'rivetInlineTaskRunners',
      'rivetLegacyChildLookupSymbol',
      'rivetContractPools',
      'rivetPool',
      'createHash',
      'authenticatedWorkflowMetadata',
      'captureApplicationTelemetryContext',
      'applicationWorkflowCausalPrincipalMetadata',
      'applicationWorkflowTelemetryMetadata',
      'applicationWorkflowDeliveryProofMetadata',
      'applicationWorkflowProviderAdmissionMetadata',
      'isRivetWorkflowControlError',
      'isRivetWorkflowHistoryDivergedError',
      'sdkWorkflowChildContractFailure',
      'childInvocationMetadata',
      'resolveDeclaration',
      'declaredFailure',
      'continueAsNewRequest',
      `${slice}\nreturn workflowContext;`,
    );
    const rawMakeWorkflowContext = factory(
      inlineRunners,
      legacySym,
      { 'sample.remote.v1': 'gpu-workflows' },
      'workflows',
      createHash,
      (_contractName: string, _input: unknown, options: Record<string, unknown>) => ({
        ...options,
        [proofSym]: 'proof-token',
        [causalSym]: { id: 'user-1' },
      }),
      () => ({ traceparent: '00-abc' }),
      causalSym,
      telemetrySym,
      proofSym,
      admissionSym,
      () => false,
      () => false,
      () => undefined,
      (_base: unknown, options?: Record<string, unknown>) => options ?? {},
      (_registry: unknown, bindings: Record<string, string>, _kind: string, alias: string) => bindings[alias],
      () => { throw new Error('unexpected failure'); },
      () => () => {},
    );
    type InlineTestWfCtx = {
      task: (alias: string, input: object, options?: object) => Promise<unknown>;
      child: (alias: string, input: object, options?: object) => Promise<unknown>;
    };
    // typecast: executes the extracted workflowContext factory slice in isolation to verify lowering decisions.
    const makeWorkflowContext = rawMakeWorkflowContext as (...args: unknown[]) => InlineTestWfCtx;

    const wfCtx = makeWorkflowContext(
      buildCtx(false),
      'sample.parent.v1',
      { compute: 'sample.compute.v1', remote: 'sample.remote.v1', ineligible: 'sample.ineligible.v1' },
      { sub: 'sample.sub.v1' },
      {},
      {},
      { invocationId: 'parent-run-1' },
      {},
      {},
    );

    // 1) Same-pool eligible task runs in-actor via context.step with 0 child spawns.
    const inlined = await wfCtx.task('compute', { value: 21 }, { idempotencyKey: 'k-inline' });
    expect(inlined).toEqual({ doubled: 42 });
    expect(childCalls).toHaveLength(0);
    expect(stepCalls).toHaveLength(1);
    expect(stepCalls[0]?.name).toBe('archimancy:task:sample.compute.v1#1:k-inline');
    expect(stepCalls[0]?.input).toEqual({ value: 21 });
    expect(stepCalls[0]?.metadata).toEqual({
      idempotencyKey: 'k-inline',
      causalPrincipal: { id: 'user-1' },
      telemetry: { traceparent: '00-abc' },
      deliveryProof: 'proof-token',
    });
    expect(stepCalls[0]?.runId).toMatch(/^task-[0-9a-f]{32}$/u);

    // 2) Cross-pool task stays on context.child.
    expect(await wfCtx.task('remote', { value: 2 })).toEqual({ viaChild: true, contractName: 'sample.remote.v1' });
    // 3) Ineligible task (not registered in rivetInlineTaskRunners) stays on context.child.
    expect(await wfCtx.task('ineligible', { value: 3 })).toEqual({ viaChild: true, contractName: 'sample.ineligible.v1' });
    // 4) Child workflow ALWAYS stays on context.child.
    expect(await wfCtx.child('sub', { value: 4 })).toEqual({ viaChild: true, contractName: 'sample.sub.v1' });
    expect(childCalls).toHaveLength(3);

    // 5) N-1 rolling-deploy replay: legacy child entry in archimancy_wf_children falls back to context.child.
    const legacyWfCtx = makeWorkflowContext(
      buildCtx(true),
      'sample.parent.v1',
      { compute: 'sample.compute.v1' },
      {},
      {},
      {},
      { invocationId: 'parent-run-1' },
      {},
      {},
    );
    expect(await legacyWfCtx.task('compute', { value: 7 }, { idempotencyKey: 'k-legacy' })).toEqual({ viaChild: true, contractName: 'sample.compute.v1' });
    expect(stepCalls).toHaveLength(1);
  });
});
