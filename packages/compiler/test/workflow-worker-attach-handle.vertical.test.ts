// typecast-file-boundary: Neutral regression test verifying compiled workflow handles expose .attach(...) to observe and cancel runs.
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createApplicationWorkflowGatewayBinding } from '@archimancy/archimancy/workflow-gateway-binding';
import { installApplicationWorkflowRuntimeResolver } from '@archimancy/archimancy/workflow-runtime-resolvers';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { createApplicationRequiredNativeEnvironment } from '../src/application-required-native-environment.js';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { generatedWorkerSource } from '../src/application-workflows/source.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

function extractGeneratedHelpers(source: string) {
  const file = ts.createSourceFile('worker.generated.ts', source, ts.ScriptTarget.Latest, true);
  const selected = new Set([
    'attachedWorkflowRun',
    'normalizeWorkflowAttachTarget',
    'directWorkflowHandle',
    'directWorkflowRuntime',
  ]);
  const body = file.statements
    .filter((statement): statement is ts.FunctionDeclaration =>
      ts.isFunctionDeclaration(statement) && Boolean(statement.name && selected.has(statement.name.text)))
    .map((statement) => statement.getText(file))
    .join('\n');
  if (!body.includes('function directWorkflowHandle') || !body.includes('function directWorkflowRuntime')) {
    throw new Error('Expected generated workflow worker to emit directWorkflowHandle and directWorkflowRuntime.');
  }
  return body;
}

describe('compiled workflow handle attach support', () => {
  it('captures attach-only child workflow references and wires .attach(...) onto compiled Rivet workflow-worker handles', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-workflow-attach-'));
    try {
      await symlink(resolve(process.cwd(), 'node_modules'), join(root, 'node_modules'), 'dir');
      const entrypoint = join(root, 'application.ts');
      await writeFile(
        entrypoint,
        `import { ActorRuntime, EventLog, WorkflowEngine, app, type } from '@archimancy/archimancy';

const application = app('neutral-attach-app', { namespace: 'neutral-attach-ns' });
const actors = ActorRuntime.rivet({
  endpoint: 'http://rivet-engine.neutral-attach-ns.svc:6420',
  namespace: 'neutral-attach-ns',
  pool: 'actors',
  token: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'neutral-rivet-token' }, key: 'token' },
});
application.provide(ActorRuntime, actors);
application.provide(EventLog, EventLog.rivet({ actorRuntime: actors, stream: 'NEUTRAL_ATTACH_EVENTS' }));
application.provide(WorkflowEngine, WorkflowEngine.rivet({
  actorRuntime: actors,
  pool: 'workflows',
  namespace: 'neutral-attach-ns',
}));

export const targetWorkflow = application.workflow(
  'neutral.target.v1',
  {
    input: type({ marker: 'string' }),
    output: type({ done: 'boolean' }),
  },
  { retries: 1 },
  async () => ({ done: true }),
);

export const controllerWorkflow = application.workflow(
  'neutral.controller.v1',
  {
    input: type({ runId: 'string', admittedAt: 'string' }),
    output: type({ phaseBefore: 'string', phaseAfter: 'string' }),
  },
  { retries: 1 },
  async (input) => {
    const attached = await targetWorkflow.attach(
      { provider: 'workflow', workflow: targetWorkflow.definition.id, run: input.runId },
      input.admittedAt,
    );
    const before = await attached.observe();
    await attached.cancel();
    const after = await attached.observe();
    return { phaseBefore: before.phase, phaseAfter: after.phase };
  },
);

export const orchestratorWorkflow = application.workflow(
  'neutral.orchestrator.v1',
  {
    input: type({ runId: 'string', admittedAt: 'string' }),
    output: type({ phase: 'string' }),
  },
  async (input) => {
    const attached = await targetWorkflow.attach(
      { provider: 'workflow', workflow: targetWorkflow.definition.id, run: input.runId },
      input.admittedAt,
    );
    const observed = await attached.observe();
    return { phase: observed.phase };
  },
);

export default application;
`,
      );

      const discovered = await discoverApplicationGraphWithExports(entrypoint, undefined, {
        hosted: true,
        isolation: 'worker',
      });
      if (!discovered.ok) {
        throw new Error(`Discovery failed: ${discovered.error.message}`);
      }
      const graph = discovered.value.graph;
      const workerNode = graph.nodes.find((node) => node.kind === 'workflowWorker');
      if (!workerNode || workerNode.kind !== 'workflowWorker') {
        throw new Error('Expected a workflowWorker node.');
      }

      // Both single-step (taskHandler) and multi-step (workflowHandler) captured targetWorkflow via .attach(...).
      const controllerTaskHandler = graph.nodes.find(
        (node) => node.kind === 'taskHandler' && node.name === 'neutral.controller.v1.step',
      );
      expect(controllerTaskHandler?.kind === 'taskHandler' ? controllerTaskHandler.childWorkflowBindings : []).toEqual([
        { alias: 'targetWorkflow', workflow: { nodeId: 'workflow.neutral.target.v1' } },
      ]);
      const orchestratorHandler = graph.nodes.find(
        (node) => node.kind === 'workflowHandler' && node.name === 'neutral.orchestrator.v1',
      );
      expect(orchestratorHandler?.kind === 'workflowHandler' ? orchestratorHandler.childWorkflowBindings : []).toEqual([
        { alias: 'targetWorkflow', workflow: { nodeId: 'workflow.neutral.target.v1' } },
      ]);

      const contract = workflowContract(graph, workerNode, undefined, [], [], undefined, 'local');
      const source = generatedWorkerSource(contract, 'local', createApplicationRequiredNativeEnvironment());

      // Compiled worker emits full directWorkflowHandle bindings (not bare arrow functions) with Rivet runtime attach.
      expect(source).toContain("directWorkflowHandle('applicationWorkflow', \"neutral.target.v1\", \"v1\"");
      expect(source).toContain('requireRivetRuntime().attach(declaration, runId, admittedAt)');

      // Execute the real emitted helpers against a stateful mock Rivet workflow runtime.
      const phases = new Map<string, 'Running' | 'Cancelled'>([['neutral.target.v1:run-42', 'Running']]);
      const rivetAttach = vi.fn(async (targetContract: string, runId: string, admittedAt: string) => ({
        id: runId,
        async observe() {
          return {
            phase: phases.get(`${targetContract}:${runId}`) ?? 'Admitted',
            admittedAt,
          };
        },
        async result() {
          return { done: true };
        },
        async cancel() {
          phases.set(`${targetContract}:${runId}`, 'Cancelled');
        },
      }));
      const helperBody = extractGeneratedHelpers(source);
      const factory = new Function(
        'requireRivetRuntime',
        'createHash',
        'directTaskEffectScope',
        'spawnWorkflowChild',
        'childInvocationMetadata',
        `${helperBody}\nreturn { directWorkflowHandle, directWorkflowRuntime };`,
      ) as (
        requireRivetRuntime: () => { attach: typeof rivetAttach },
        createHash: unknown,
        directTaskEffectScope: { getStore(): undefined },
        spawnWorkflowChild: unknown,
        childInvocationMetadata: unknown,
      ) => {
        directWorkflowRuntime: (
          context: object,
          execution: object,
          taskBindings: Record<string, string>,
          childBindings: Record<string, string>,
          registry: Record<string, unknown>,
          taskEffect?: boolean,
        ) => {
          run: (contract: string, input: object, metadata?: object) => Promise<unknown>;
          attach: (contract: string, runId: string, admittedAt: string) => Promise<unknown>;
        };
        directWorkflowHandle: (
          kind: 'applicationWorkflow' | 'applicationTask',
          contractName: string,
          revision: string,
          invoke: (input: object, options?: object) => Promise<unknown>,
          runtime: unknown,
        ) => {
          (input: object, options?: object): Promise<unknown>;
          readonly kind: string;
          readonly definition: { readonly id: string; readonly name: string; readonly version: string };
          readonly run: (input: object, options?: object) => Promise<unknown>;
          readonly attach: (
            reference: { readonly provider: 'workflow'; readonly workflow: string; readonly run: string } | string,
            admittedAt?: string,
          ) => Promise<{
            readonly id: string;
            readonly reference: { readonly provider: 'workflow'; readonly workflow: string; readonly run: string };
            readonly workflowRevision: string;
            observe(): Promise<{ readonly phase: string; readonly admittedAt: string; readonly reference: unknown; readonly workflowRevision: string }>;
            result(): Promise<{ readonly done: boolean }>;
            cancel(): Promise<void>;
          }>;
        };
      };

      const { directWorkflowHandle, directWorkflowRuntime } = factory(
        () => ({ attach: rivetAttach }),
        undefined,
        { getStore: () => undefined },
        vi.fn(),
        (_execution: unknown, options: unknown) => options,
      );

      const runtime = directWorkflowRuntime(
        {},
        { idempotencyKey: 'controller-key' },
        {},
        { targetWorkflow: 'neutral.target.v1' },
        {},
        true,
      );
      const handle = directWorkflowHandle(
        'applicationWorkflow',
        'neutral.target.v1',
        'v1',
        (input, options) => runtime.run('neutral.target.v1', input, options),
        runtime,
      );

      expect(typeof handle.attach).toBe('function');
      expect(handle.definition).toEqual({ id: 'neutral.target.v1', name: 'neutral.target.v1', version: 'v1' });

      // Canonical (reference, admittedAt) attachment observes and cancels the target run.
      const attached = await handle.attach(
        { provider: 'workflow', workflow: handle.definition.id, run: 'run-42' },
        '2026-12-13T00:00:00Z',
      );
      expect(attached.id).toBe('run-42');
      expect(attached.reference).toEqual({ provider: 'workflow', workflow: 'neutral.target.v1', run: 'run-42' });
      expect(attached.workflowRevision).toBe('v1');
      await expect(attached.observe()).resolves.toEqual({
        phase: 'Running',
        admittedAt: '2026-12-13T00:00:00.000Z',
        reference: attached.reference,
        workflowRevision: 'v1',
      });
      await attached.cancel();
      await expect(attached.observe()).resolves.toEqual({
        phase: 'Cancelled',
        admittedAt: '2026-12-13T00:00:00.000Z',
        reference: attached.reference,
        workflowRevision: 'v1',
      });

      // Shorthand attach(runId) also works cleanly.
      phases.set('neutral.target.v1:run-99', 'Running');
      const shorthand = await handle.attach('run-99');
      expect(shorthand.id).toBe('run-99');
      expect((await shorthand.observe()).phase).toBe('Running');
      await shorthand.cancel();
      expect((await shorthand.observe()).phase).toBe('Cancelled');

      // Mismatched workflow reference and undeclared contracts fail closed.
      await expect(
        handle.attach({ provider: 'workflow', workflow: 'neutral.other.v1', run: 'run-42' }, '2026-12-13T00:00:00Z'),
      ).rejects.toThrow(/cannot attach reference/i);
      await expect(
        runtime.attach('neutral.undeclared.v1', 'run-42', '2026-12-13T00:00:00.000Z'),
      ).rejects.toThrow(/undeclared durable dependency/i);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('exposes .attach(...) on createApplicationWorkflowGatewayBinding', async () => {
    const cancelled: string[] = [];
    const restore = installApplicationWorkflowRuntimeResolver(() => ({
      async run() { throw new Error('unused'); },
      async start() { throw new Error('unused'); },
      async attach<TOutput extends object>(_contract: string, runId: string, admittedAt: string) {
        return {
          id: runId,
          async observe() {
            return { phase: cancelled.includes(runId) ? 'Cancelled' as const : 'Running' as const, admittedAt };
          },
          async result() {
            return { ok: true } as unknown as TOutput;
          },
          async cancel() {
            cancelled.push(runId);
          },
        };
      },
      async schedule() { throw new Error('unused'); },
      async reconcileSchedule() { throw new Error('unused'); },
      async signal() { throw new Error('unused'); },
    }));
    try {
      const binding = createApplicationWorkflowGatewayBinding<{ readonly id: string }, { readonly ok: boolean }>(
        'neutral.gatewayTarget.v1',
        'v1',
      );
      const attached = await binding.attach(
        { provider: 'workflow', workflow: 'neutral.gatewayTarget.v1', run: 'run-7' },
        '2026-12-13T00:00:00Z',
      );
      expect(attached.reference).toEqual({ provider: 'workflow', workflow: 'neutral.gatewayTarget.v1', run: 'run-7' });
      expect((await attached.observe()).phase).toBe('Running');
      await attached.cancel();
      expect((await attached.observe()).phase).toBe('Cancelled');

      const byRunId = await binding.attach('run-8');
      expect(byRunId.id).toBe('run-8');
      await byRunId.cancel();
      expect((await byRunId.observe()).phase).toBe('Cancelled');
    } finally {
      restore();
    }
  });
});
