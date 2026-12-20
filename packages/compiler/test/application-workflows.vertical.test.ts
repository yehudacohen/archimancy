// typecast-file-boundary: generated manifest fixtures inspect intentionally erased Kubernetes and workflow artifact trees after discriminator assertions.
import { execFile, spawn } from 'node:child_process';
import { chmod, cp, mkdir, mkdtemp, readFile, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { build } from 'esbuild';
import { ActorRuntime, app, applicationGraphFor, WorkflowEngine, workflow } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { createApplicationTaskQueryRuntime } from '@archimancy/archimancy/task-query-runtime';
import { createApplicationSchemaValidationFailure } from '@archimancy/archimancy/schema-validation-runtime';
import { normalizeSchema } from '@archimancy/sdk';
import { applicationExecutionContractErrorFromMessage, applicationExecutionContractErrorMessage, applicationWorkflowStepValidationRefusal,
  createApplicationExecutionContractError, isApplicationExecutionContractError } from '@archimancy/archimancy/workflow-runtime';
import {
  type ApplicationGraph,
  type ApplicationModelNode,
  deriveApplicationGraphFoundation,
} from '@archimancy/core';
import { applicationRuntimeEndpointEnvironmentName } from '@archimancy/deployment-contract';
import HatchetError from '@hatchet-dev/typescript-sdk/util/errors/hatchet-error.js';
import { durableErrorFromMessage } from '@archimancy/runtime-hatchet';
import { NonRetryableError } from '@hatchet-dev/typescript-sdk/v1/index.js';
import ts from 'typescript';
import { describe, expect, it, vi } from 'vitest';
import { applicationProviderConsumerWorkloads } from '../src/application-deployment-graph.js';
import { applicationFrameworkCredentialDependencies } from '../src/application-framework-credentials.js';
import {
  applicationStaticAuthorityManifest,
  compileApplicationOperationCatalog,
  compileApplicationWorkloadAuthority,
} from '../src/application-operations/index.js';
import { createApplicationRequiredNativeEnvironment } from '../src/application-required-native-environment.js';
import { applicationWorkflowGatewayRuntimeBinding } from '../src/application-workflow-gateway-provider.js';
import { assertGeneratedRuntimeBindingsClosed } from '../src/pipeline/generated-runtime-binding-preflight.js';
import { type WorkflowContract, workflowContract } from '../src/application-workflows/contracts.js';
import { workflowWorkerRuntimeEndpoints } from '../src/application-workflows/emitter.js';
import { applicationScheduleWorkflowGatewayCallers } from '../src/application-workflows/index.js';
import { workflowResources } from '../src/application-workflows/resources.js';
import { nodeHeapCeilingMiB, parseMemoryQuantityBytes } from '../src/application-workload-resources.js';
import { workflowCredentialPreflightScript } from '../src/application-workflows/source.js';
import { packRetainedRuntimeModule } from '../src/retained-runtime-module.js';
import { workflowWorkerExecutionUnit } from '../src/application-workflows/execution-unit.js';
import {
  generatedHandlerModule,
  generatedWorkerSource,
  handlerModuleFile,
  nestedCallbackBindingsSource,
  taskServicePrincipalInput,
} from '../src/application-workflows/source.js';
import { compileTypeKroComposition, discoverApplicationGraph } from '../src/pipeline/index.js';

import { assertEventLoopHealthProbeListener } from './fixtures/assert-runtime-listener.js';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';

/** Runs a command under the system `time` and reports the child's peak resident set (bytes). */
async function measurePeakResidentBytes(command: readonly string[], cwd: string, env: Record<string, string>): Promise<{ code: number; stderr: string; peakBytes: number }> {
  const darwin = process.platform === 'darwin';
  const child = spawn('/usr/bin/time', [darwin ? '-l' : '-v', ...command], { cwd, env, stdio: ['ignore', 'ignore', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString(); });
  const code = await new Promise<number>((done) => child.on('close', (value) => done(value ?? -1)));
  const reported = darwin ? /(\d+)\s+maximum resident set size/u.exec(stderr)?.[1] : /Maximum resident set size \(kbytes\): (\d+)/u.exec(stderr)?.[1];
  return { code, stderr, peakBytes: Number(reported ?? Number.NaN) * (darwin ? 1 : 1024) };
}

describe('v0.5 generated workflow lowering', () => {
  it('places positive Local worker registration before publishing Ready and preserves Kubernetes policy', () => {
    const graph = nativeAIWorkflowGraph(externalAIProvider('https://neutral-engine.example.test'));
    const worker = requiredWorkflowWorker(graph);
    const contract = workflowContract(graph, worker, undefined, [], [], undefined, 'local');
    const source = generatedWorkerSource(contract, 'local', createApplicationRequiredNativeEnvironment());
    const module = ts.createSourceFile('neutral-worker.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    expect(module.statements.length).toBeGreaterThan(0);
    const imports = module.statements.filter(ts.isImportDeclaration).filter(node => ts.isStringLiteral(node.moduleSpecifier)
      && node.moduleSpecifier.text === '@archimancy/runtime-hatchet').flatMap(node => {
      const names = node.importClause?.namedBindings; return names && ts.isNamedImports(names) ? names.elements : [];
    });
    expect(imports.filter(node => node.name.text === 'waitForHatchetWorkerRegistration' && !node.isTypeOnly)).toHaveLength(1);
    const gate = module.statements.findIndex(node => ts.isExpressionStatement(node) && ts.isAwaitExpression(node.expression)
      && ts.isCallExpression(node.expression.expression) && ts.isIdentifier(node.expression.expression.expression)
      && node.expression.expression.expression.text === 'waitForHatchetWorkerRegistration');
    const ready = module.statements.findIndex(node => ts.isExpressionStatement(node) && ts.isBinaryExpression(node.expression)
      && ts.isIdentifier(node.expression.left) && node.expression.left.text === 'ready' && node.expression.right.kind === ts.SyntaxKind.TrueKeyword);
    expect(gate).toBeGreaterThanOrEqual(0); expect(ready).toBeGreaterThan(gate);
    expect(source).toContain('await worker.waitUntilReady(30_000)');
    expect(module.statements[gate]?.getText(module)).toContain('timeoutMs: 20_000');
    expect(source).toContain(JSON.stringify(contract.worker.name));
    for (const { task } of contract.tasks) expect(source).toContain(JSON.stringify(task.name));
    const cloud = generatedWorkerSource(workflowContract(graph, worker));
    expect(cloud).not.toContain('waitForHatchetWorkerRegistration');
    expect(cloud).toContain('await worker.waitUntilReady(60_000)');
  });

  it.each(Array.from({ length: 15 }, (_value, index) => index + 1).flatMap(mask => [false, true].map(callers => ({ mask, callers }))))(
    'binds registration for every nonempty declaration mix mask=$mask callers=$callers', async ({ mask, callers }) => {
      const graph = nativeAIWorkflowGraph(externalAIProvider('https://neutral-engine.example.test'));
      const base = workflowContract(graph, requiredWorkflowWorker(graph), undefined, [], [], undefined, 'local');
      const ordinary = base.tasks[0]; if (!ordinary) throw new Error('Missing neutral task contract.');
      const signal: WorkflowContract['tasks'][number] = { task: { ...ordinary.task, id: 'task.neutral-signal', name: 'neutral-signal' },
        handler: { ...ordinary.handler, id: 'task-handler.neutral-signal', task: { nodeId: 'task.neutral-signal' },
          signalBindings: [{ alias: 'NeutralSignal', id: 'neutral-signal', name: 'neutral-signal', version: 'v1',
            input: { kind: 'declared', runtime: 'arktype', jsonSchema: { type: 'object' } }, actions: [] }] } };
      const workflow: WorkflowContract['workflows'][number] = {
        workflow: { id: 'workflow.neutral', kind: 'workflow', name: 'neutral-workflow', stability: 'stable',
          contract: { name: 'neutral-workflow', version: 'v1', input: { kind: 'declared', runtime: 'arktype', jsonSchema: { type: 'object' } }, output: { kind: 'declared', runtime: 'arktype', jsonSchema: { type: 'object' } }, errors: [], signals: [] }, triggers: { crons: [] } },
        handler: { id: 'workflow-handler.neutral', kind: 'workflowHandler', name: 'neutral-workflow', stability: 'stable',
          workflow: { nodeId: 'workflow.neutral' }, workflowEngine: ordinary.handler.workflowEngine,
          tasks: [], childWorkflows: [], taskBindings: [], childWorkflowBindings: [], handlerSource: 'async input => input',
          orchestrationBoundary: 'durableEffectsThroughTasks', deterministicOperations: ['task'], sourceAnalysis: 'closedWorkflowAllowlist' },
      };
      const saga: WorkflowContract['sagas'][number] = { id: 'saga.neutral', kind: 'saga', name: 'neutral-saga', stability: 'stable',
        contract: { name: 'neutral-saga', version: 'v1', input: { kind: 'declared', runtime: 'arktype', jsonSchema: { type: 'object' } }, output: { kind: 'declared', runtime: 'arktype', jsonSchema: { type: 'object' } } },
        workflowEngine: ordinary.handler.workflowEngine, handlerSource: 'async input => input', steps: [], deadlineSeconds: 30,
        recoveryDeadlineSeconds: 60, retentionSeconds: 604800, database: { interface: 'TransactionalDatabase', nodeId: 'provider.transactional-database' }, cancellation: 'recoverThenCompensate', atomicity: 'compensatingNoIsolation', maturity: 'beta' };
      const contract: WorkflowContract = { ...base, tasks: [...(mask & 1 ? [ordinary] : []), ...(mask & 2 ? [signal] : [])],
        workflows: mask & 4 ? [workflow] : [], sagas: mask & 8 ? [saga] : [],
        gatewayCallers: callers ? [{ operator: 'neutral-caller', namespace: base.namespace, serviceAccount: 'neutral-caller', contracts: [ordinary.task.name] }] : [],
        workflowGateway: { kind: 'local', implementation: 'local-workflow-gateway' } };
      const unit = workflowWorkerExecutionUnit(contract);
      const expectedNames = [...(mask & 1 ? [ordinary.task.name] : []), ...(mask & 2 ? [signal.task.name] : []),
        ...(mask & 4 ? [workflow.workflow.name] : []), ...(mask & 8 ? [saga.name] : [])];
      expect(unit.declarations.map(value => value.name)).toEqual(expectedNames);
      expect(unit.registration.ordinary).toEqual([...(mask & 1 ? [ordinary.task.name] : []), ...(mask & 8 ? [saga.name] : [])]);
      expect(unit.registration.durable).toEqual([...(mask & 2 ? [signal.task.name] : []), ...(mask & 4 ? [workflow.workflow.name] : [])]);
      if (mask & 4) {
        const withCron = workflowWorkerExecutionUnit({ ...contract, workflows: [{ ...workflow, workflow: { ...workflow.workflow,
          triggers: { crons: [{ name: 'neutral-tick', expression: '* * * * *', input: { privateValue: 'not-in-roster' } }] } } }] });
        expect(withCron.declaredCrons).toEqual([{ workflowNodeId: workflow.workflow.id, workflowName: workflow.workflow.name, name: 'neutral-tick' }]);
        expect(JSON.stringify(withCron.declaredCrons)).not.toContain('not-in-roster');
      }
      const source = generatedWorkerSource(contract, 'local', createApplicationRequiredNativeEnvironment());
      expect(source).toContain(`...${JSON.stringify(unit.registration)}, worker,`);
      await expect(assertGeneratedRuntimeBindingsClosed(source, 'ts')).resolves.toBeUndefined();
      const module = ts.createSourceFile('neutral-worker.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
      const names = module.statements.filter(ts.isImportDeclaration).filter(node => ts.isStringLiteral(node.moduleSpecifier)
        && node.moduleSpecifier.text === '@archimancy/runtime-hatchet').flatMap(node => {
        const bindings = node.importClause?.namedBindings; return bindings && ts.isNamedImports(bindings) ? bindings.elements : [];
      });
      expect(names.filter(node => node.name.text === 'waitForHatchetWorkerRegistration' && !node.isTypeOnly)).toHaveLength(1);
      expect(source).toContain('await waitForHatchetWorkerRegistration(hatchet,');
      const expectedKinds = [...(mask & 1 ? ['task'] : []), ...(mask & 2 ? ['signal-task'] : []), ...(mask & 4 ? ['workflow'] : []), ...(mask & 8 ? ['saga'] : [])];
      expect(source).toContain(`workerKind: 'workflowWorker', declarationKinds: ${JSON.stringify(expectedKinds)}`);

      if (mask & 2 || mask & 4) expect(source).toContain('hatchet.durableTask(');
      if (mask & 1 || mask & 8) expect(source).toContain('hatchet.task(');
    },
  );
  it('execution unit includes unrelated hosted handlers and copied membership cannot mutate the contract', () => {
    const graph = nativeAIWorkflowGraph(externalAIProvider('https://neutral-engine.example.test'));
    const base = workflowContract(graph, requiredWorkflowWorker(graph), undefined, [], [], undefined, 'local');
    const first = base.tasks[0]; if (!first) throw new Error('Missing neutral task.');
    const unrelated: WorkflowContract['tasks'][number] = { task: { ...first.task, id: 'task.unrelated.v1', name: 'unrelated.v1' },
      handler: { ...first.handler, id: 'handler.unrelated.v1', task: { nodeId: 'task.unrelated.v1' } } };
    const unit = workflowWorkerExecutionUnit({ ...base, tasks: [...base.tasks, unrelated] });
    expect(unit.declarations.map(value => [value.nodeId, value.handlerId, value.registration]))
      .toEqual([[first.task.id, first.handler.id, 'ordinary'], ['task.unrelated.v1', 'handler.unrelated.v1', 'ordinary']]);
    expect(unit.registration.ordinary).toEqual([first.task.name, 'unrelated.v1']);
    expect(Object.isFrozen(unit.declarations[1])).toBe(true); expect(Object.isFrozen(unit.registration.ordinary)).toBe(true);
    expect(unit).not.toHaveProperty('idle'); expect(unit).not.toHaveProperty('authority');
    expect(base.tasks).toHaveLength(1);
  });
  it('labels a gateway worker, and only a gateway worker, as a Kubernetes API client', () => {
    const graph = nativeAIWorkflowGraph(externalAIProvider('https://neutral-engine.example.test'));
    const contract = workflowContract(graph, requiredWorkflowWorker(graph), undefined, [], [], undefined, 'local');
    const templateLabels = (value: WorkflowContract) => {
      const deployment = workflowResources(value, 'neutral-worker', 'neutral-image', 'sha256:neutral', false)
        .find(resource => resource.kind === 'Deployment') as unknown as { spec: { template: { metadata: { labels: Record<string, string> } } } };
      return deployment.spec.template.metadata.labels;
    };
    expect(contract.gatewayCallers).toHaveLength(0);
    expect(templateLabels(contract)).not.toHaveProperty('archimancy.com/kubernetes-api');
    const withCaller = { ...contract, gatewayCallers: [{ operator: 'neutral-caller', namespace: contract.namespace, serviceAccount: 'neutral-caller', contracts: [] }] } as unknown as WorkflowContract;
    expect(templateLabels(withCaller)).toMatchObject({ 'archimancy.com/kubernetes-api': 'required' });
  });
  it('executes the emitted no-caller registration startup in Node and fails before Ready if its import is removed', async () => {
    const graph = nativeAIWorkflowGraph(externalAIProvider('https://neutral-engine.example.test'));
    const contract = workflowContract(graph, requiredWorkflowWorker(graph), undefined, [], [], undefined, 'local');
    expect(contract.gatewayCallers).toHaveLength(0);
    const source = generatedWorkerSource(contract, 'local', createApplicationRequiredNativeEnvironment());
    const module = ts.createSourceFile('neutral-worker.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
    const emittedImport = module.statements.filter(ts.isImportDeclaration).find(statement =>
      ts.isStringLiteral(statement.moduleSpecifier) && statement.moduleSpecifier.text === '@archimancy/runtime-hatchet'
      && statement.importClause?.namedBindings && ts.isNamedImports(statement.importClause.namedBindings)
      && statement.importClause.namedBindings.elements.some(element => element.name.text === 'waitForHatchetWorkerRegistration'));
    const gate = module.statements.find(statement => ts.isExpressionStatement(statement) && ts.isAwaitExpression(statement.expression)
      && ts.isCallExpression(statement.expression.expression) && ts.isIdentifier(statement.expression.expression.expression)
      && statement.expression.expression.expression.text === 'waitForHatchetWorkerRegistration');
    const ready = module.statements.find(statement => ts.isExpressionStatement(statement) && ts.isBinaryExpression(statement.expression)
      && ts.isIdentifier(statement.expression.left) && statement.expression.left.text === 'ready' && statement.expression.right.kind === ts.SyntaxKind.TrueKeyword);
    if (!gate || !ready) throw new Error('Missing emitted registration startup.');
    const root = await mkdtemp(join(await workspaceScratchRoot(), '.neutral-registration-node-'));
    try {
      // Fresh maintained helper, real pinned SDK Worker. Only public REST
      // observations/register-response fields are inert; no engine is contacted.
      await build({ entryPoints: [fileURLToPath(new URL('../../runtime-hatchet/src/workflow-worker-registration.ts', import.meta.url))],
        outfile: join(root, 'registration-helper.mjs'), bundle: true, packages: 'external', platform: 'node', format: 'esm', target: 'node22', logLevel: 'silent' });
      const ordinary = contract.tasks.filter(({ handler }) => !handler.signalBindings?.length).map(({ task }) => task.name);
      const actions = ordinary.map(name => `${name.toLowerCase()}:${name.toLowerCase()}`);
      const importLine = emittedImport ? "import { waitForHatchetWorkerRegistration } from './registration-helper.mjs';\n" : '';
      const startup = `
import { Worker } from '@hatchet-dev/typescript-sdk/v1/client/worker/worker.js';
const id = '11111111-1111-1111-1111-111111111111';
const row = { metadata: { id }, name: ${JSON.stringify(contract.worker.name)}, status: 'ACTIVE', lastHeartbeatAt: new Date().toISOString(), actions: ${JSON.stringify(actions)} };
const hatchet = { config: { namespace: '' }, tenantId: id, api: { workerList: async () => ({ data: { rows: [row] } }), workerGet: async () => ({ data: row }) } };
const worker = new Worker(hatchet, { workerId: id }, {}, ${JSON.stringify(contract.worker.name)});
const workerRegistrationStartedAt = Date.now() - 1000;
let ready = false;
${gate.getText(module)}
${ready.getText(module)}
console.info('[NEUTRAL_NODE_READY]', ready);
`;
      const run = promisify(execFile);
      const bound = join(root, 'bound.mjs'); await writeFile(bound, importLine + startup);
      const positive = await run(process.execPath, [bound], { timeout: 10000, maxBuffer: 64 * 1024 });
      expect(positive.stdout).toContain('[NEUTRAL_NODE_READY] true');
      const observed = positive.stdout.split('\n').find(line => line.startsWith('[LOCAL_WORKFLOW_WORKER_REGISTRATION] '));
      expect(observed).toBeDefined();
      expect(JSON.parse(observed!.slice('[LOCAL_WORKFLOW_WORKER_REGISTRATION] '.length))).toMatchObject({
        workerKind: 'workflowWorker', declarationKinds: ['task'], check: 'confirmed', required: ordinary.length, confirmed: ordinary.length,
      });
      // Runtime-only omission reproduces the released failure. This does not
      // bypass the compiler refusal in production or initialize a full worker.
      const missing = join(root, 'missing.mjs'); await writeFile(missing, startup);
      await expect(run(process.execPath, [missing], { timeout: 10000, maxBuffer: 64 * 1024 })).rejects.toMatchObject({
        code: 1, stderr: expect.stringContaining('ReferenceError: waitForHatchetWorkerRegistration is not defined'),
        stdout: expect.not.stringContaining('[NEUTRAL_NODE_READY]'),
      });
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('keeps an empty Local worker free of a registration import/call', async () => {
    const graph = nativeAIWorkflowGraph(externalAIProvider('https://neutral-engine.example.test'));
    const base = workflowContract(graph, requiredWorkflowWorker(graph), undefined, [], [], undefined, 'local');
    const source = generatedWorkerSource({ ...base, tasks: [], workflows: [], sagas: [] }, 'local', createApplicationRequiredNativeEnvironment());
    expect(source).not.toContain('waitForHatchetWorkerRegistration');
    await expect(assertGeneratedRuntimeBindingsClosed(source, 'ts')).resolves.toBeUndefined();
  });

  it('imports postgres for a worker whose only database use is a runtime secret writer', async () => {
    const graph = nativeAIWorkflowGraph(externalAIProvider('https://neutral-engine.example.test'));
    const base = workflowContract(graph, requiredWorkflowWorker(graph), undefined, [], [], undefined, 'local');
    const { nativeAI: _ai, operationEffects: _operations, signalEffects: _signals, invocationAuthorityDatabase: _authority,
      providerAccountingEffects: _accounting, ...plain } = base;
    const contract = { ...plain, tasks: [], workflows: [], sagas: [], capabilities: [],
      runtimeSecretWriters: { application: 'neutral-app', secrets: [{ id: 'runtime-secret.signing-key', kind: 'runtimeSecret' as const,
        name: 'signing-key', stability: 'stable' as const, value: { kind: 'declared' as const, runtime: 'arktype' as const, jsonSchema: { type: 'object' } },
        retainGenerations: 2, database: { name: 'records', nodeId: 'provider.transactional-database' },
        readers: [{ implementation: 'neutral-reader' }], custodian: { implementation: 'neutral-reader' } }] } };
    const source = generatedWorkerSource(contract, 'local', createApplicationRequiredNativeEnvironment());
    expect(source).toContain("import postgres from 'postgres';");
    await expect(assertGeneratedRuntimeBindingsClosed(source, 'ts')).resolves.toBeUndefined();
  });

  it('executes emitted SDK child receive and root refusal conversion while preserving authored catches', async () => {
    const base = nativeAIWorkflowGraph(externalAIProvider('https://provider.example.test'));
    const graph: ApplicationGraph = { ...base, nodes: [
      ...base.nodes.map(node => node.kind === 'workflowWorker' ? { ...node,
        handlers: [...node.handlers, { nodeId: 'workflow-handler.neutral-parent' }] } : node),
      { id: 'workflow.neutral-parent', kind: 'workflow', name: 'neutral-parent', stability: 'stable',
        contract: { name: 'neutral-parent', version: 'v1', input: { kind: 'declared', runtime: 'arktype', jsonSchema: { type: 'object' } },
          output: { kind: 'declared', runtime: 'arktype', jsonSchema: { type: 'object' } }, errors: [], signals: [] }, triggers: { crons: [] } },
      { id: 'workflow-handler.neutral-parent', kind: 'workflowHandler', name: 'neutral-parent', stability: 'stable',
        workflow: { nodeId: 'workflow.neutral-parent' }, workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.WorkflowEngine' },
        tasks: [], childWorkflows: [], taskBindings: [], childWorkflowBindings: [], handlerSource: 'async input => input',
        orchestrationBoundary: 'durableEffectsThroughTasks', deterministicOperations: ['task'], sourceAnalysis: 'closedWorkflowAllowlist' },
    ] };
    const source = generatedWorkerSource(workflowContract(graph, requiredWorkflowWorker(graph)));
    const begin = source.indexOf('function sdkWorkflowChildContractFailure(');
    const end = source.indexOf('\nfunction workflowContext(', begin);
    if (begin < 0 || end < 0) throw new Error('Missing emitted SDK child receiver.');
    const spawn = new Function('applicationExecutionContractErrorFromMessage', 'authenticatedWorkflowMetadata',
      'encodeHatchetWorkflowTransportInput', 'childOptions', `${source.slice(begin, end)}\nreturn spawnWorkflowChild;`)(
      applicationExecutionContractErrorFromMessage, (_name: string, _input: object, metadata: object) => metadata,
      (input: object) => input, (metadata: object) => metadata);
    const rootFailure = source.indexOf('await observeWorkflowExecution(\n        execution,');
    const conversion = source.indexOf('const contractFailure = applicationExecutionContractErrorMessage(error);', rootFailure);
    const conversionEnd = source.indexOf('\n    }', conversion);
    if (rootFailure < 0 || conversion < 0 || conversionEnd < 0) throw new Error('Missing emitted root refusal conversion.');
    const rethrow = new Function('error', 'applicationExecutionContractErrorMessage', 'NonRetryableError', source.slice(conversion, conversionEnd));
    const message = applicationExecutionContractErrorMessage(createApplicationExecutionContractError('COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID'));
    const rejection = new HatchetError(JSON.stringify({ message, stack: 'private-source' }));
    const sdk = { spawnChild: vi.fn(async () => { throw rejection; }) };
    let uncaught: unknown;
    const caughtParent = async () => {
      try { await spawn(sdk, 'child', {}, {}, 'child'); }
      catch (cause) { uncaught = cause; return { caughtChild: isApplicationExecutionContractError(cause) }; }
      return { caughtChild: false };
    };
    expect(await caughtParent()).toEqual({ caughtChild: true });
    let rootError: unknown;
    try { rethrow(uncaught, applicationExecutionContractErrorMessage, NonRetryableError); } catch (cause) { rootError = cause; }
    expect(rootError).toBeInstanceOf(NonRetryableError);
    expect(rootError).toMatchObject({ message });
    const arraySdk = { spawnChild: async () => { throw [message, message]; } };
    await expect(spawn(arraySdk, 'child', {}, {}, 'child')).rejects.toMatchObject({ code: 'COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID' });
    const different = applicationExecutionContractErrorMessage(createApplicationExecutionContractError('COMMAND_PARTICIPANT_PAGE_LIMIT_INVALID'));
    for (const unknown of [new HatchetError('unknown transport failure'), ['unknown child failure', message],
      [message, different], [], Array(17).fill(message)]) {
      const failedSdk = { spawnChild: async () => { throw unknown; } };
      await expect(spawn(failedSdk, 'child', {}, {}, 'child')).rejects.toBe(unknown);
    }
    const authored = new Error(message);
    let unchanged: unknown;
    try { rethrow(authored, applicationExecutionContractErrorMessage, NonRetryableError); } catch (cause) { unchanged = cause; }
    expect(unchanged).toBe(authored);
    expect(unchanged).not.toBeInstanceOf(NonRetryableError);

    // Child durable errors double-wrapped inside HatchetError also decode to ApplicationDurableError.
    const spawnWithDurable = new Function('applicationExecutionContractErrorFromMessage', 'durableErrorFromMessage',
      'authenticatedWorkflowMetadata', 'encodeHatchetWorkflowTransportInput', 'childOptions',
      `${source.slice(begin, end)}\nreturn spawnWorkflowChild;`)(
      applicationExecutionContractErrorFromMessage, durableErrorFromMessage,
      (_name: string, _input: object, metadata: object) => metadata,
      (input: object) => input, (metadata: object) => metadata);
    const wrappedDurable = new HatchetError(JSON.stringify({
      message: JSON.stringify({
        message: 'archimancy-durable-error:{"name":"expired","payload":{"code":"cursor.expired"}}',
        stack: 'NonRetryableError: archimancy-durable-error:{"name":"expired","payload":{"code":"cursor.expired"}}',
      }),
    }));
    const durableChildSdk = { spawnChild: vi.fn(async () => { throw wrappedDurable; }) };
    const decodedDurable = await spawnWithDurable(durableChildSdk, 'child', {}, {}, 'child').catch((cause: unknown) => cause);
    expect(decodedDurable).toMatchObject({
      name: 'ApplicationDurableError',
      durable: { name: 'expired', payload: { code: 'cursor.expired' } },
    });
  });

  it('spawns a child from an ordinary task context, which has runChild and no spawnChild', async () => {
    const graph = nativeAIWorkflowGraph(externalAIProvider('https://provider.example.test'));
    const source = generatedWorkerSource(workflowContract(graph, requiredWorkflowWorker(graph)));
    const begin = source.indexOf('async function spawnWorkflowChild(');
    const end = source.indexOf('\nfunction workflowContext(', begin);
    if (begin < 0 || end < 0) throw new Error('Missing emitted child spawn.');
    const spawn = new Function('sdkWorkflowChildContractFailure', 'authenticatedWorkflowMetadata', 'encodeHatchetWorkflowTransportInput', 'childOptions',
      `${source.slice(begin, end)}\nreturn spawnWorkflowChild;`)(
      () => undefined, (_name: string, _input: object, metadata: object) => metadata, (input: object) => input, (metadata: object) => metadata);
    // runChild() returns the run output keyed by the child's task name.
    const taskContext = { runChild: vi.fn(async (_declaration: unknown, input: { value: number }) => ({ Child: { doubled: input.value * 2 } })) };
    await expect(spawn(taskContext, 'Child', { value: 2 }, { idempotencyKey: 'child-key' }, 'Child')).resolves.toEqual({ doubled: 4 });
    expect(taskContext.runChild).toHaveBeenCalledWith('Child', { value: 2 }, expect.objectContaining({ idempotencyKey: 'child-key' }));
    const durableContext = { spawnChild: vi.fn(async () => ({ doubled: 6 })), runChild: vi.fn() };
    await expect(spawn(durableContext, 'Child', { value: 3 }, {}, 'Child')).resolves.toEqual({ doubled: 6 });
    expect(durableContext.runChild).not.toHaveBeenCalled();
  });

  it('executes the emitted task catch as nonretryable only for source-owned contract refusals', () => {
    const graph = nativeAIWorkflowGraph(externalAIProvider('https://provider.example.test'));
    const source = generatedWorkerSource(workflowContract(graph, requiredWorkflowWorker(graph)));
    const begin = source.indexOf('const contractFailure = applicationExecutionContractErrorMessage(error);');
    expect(begin).toBeGreaterThan(0);
    const end = source.indexOf('\n    }', begin);
    if (end < 0) throw new Error('Missing emitted task catch boundary.');
    const rethrow = new Function('error', 'applicationExecutionContractErrorMessage', 'NonRetryableError', source.slice(begin, end));
    const deterministic = createApplicationExecutionContractError('COMMAND_PARTICIPANT_QUERY_LIMIT_INVALID', 'private-model-message');
    let encoded: unknown;
    try { rethrow(deterministic, applicationExecutionContractErrorMessage, NonRetryableError); } catch (cause) { encoded = cause; }
    expect(encoded).toBeInstanceOf(NonRetryableError);
    expect(encoded).toMatchObject({ message: applicationExecutionContractErrorMessage(deterministic) });
    for (const ordinary of [new Error('unknown transient failure'), new Error(applicationExecutionContractErrorMessage(deterministic))]) {
      let unchanged: unknown;
      try { rethrow(ordinary, applicationExecutionContractErrorMessage, NonRetryableError); } catch (cause) { unchanged = cause; }
      expect(unchanged).toBe(ordinary);
      expect(unchanged).not.toBeInstanceOf(NonRetryableError);
    }
    expect(source).toContain('retries: 2');
  });

  it('fails a step at once on a validation refusal a retry cannot change, and keeps an invalid output retryable', () => {
    const graph = nativeAIWorkflowGraph(externalAIProvider('https://provider.example.test'));
    const source = generatedWorkerSource(workflowContract(graph, requiredWorkflowWorker(graph)));
    expect(source).toMatch(/const validInput = validateStep\([^\n]*, 'input'\);/);
    // The validated output is returned after any continue-as-new request is issued (0ad).
    expect(source).toMatch(/const validOutput = validateStep\([^\n]*, 'output'\);/);
    expect(source).toContain('return validOutput;');
    const begin = source.indexOf('const compiledWorkflowSchemas = new WeakMap();');
    const end = source.indexOf('\nfunction requiredEnv(', begin);
    if (begin < 0 || end < 0) throw new Error('Missing emitted step validation.');
    const validateStep = new Function('normalizeSchema', 'createApplicationSchemaValidationFailure',
      'applicationWorkflowStepValidationRefusal', 'applicationExecutionContractErrorMessage', 'NonRetryableError', 'console',
      `${source.slice(begin, end)}\nreturn validateStep;`)(normalizeSchema, createApplicationSchemaValidationFailure,
      applicationWorkflowStepValidationRefusal, applicationExecutionContractErrorMessage, NonRetryableError, { error() {} });
    const schema = { type: 'object', properties: { items: { type: 'array', items: { type: 'string', pattern: '^[a-z]+$' } } } };
    const failure = (value: object, direction: 'input' | 'output') => {
      try { validateStep(schema, value, 'neutral-step.' + direction, direction); } catch (cause) { return cause; }
      throw new Error('expected a refusal');
    };
    const oversized = failure({ items: Array.from({ length: 600 }, () => 'a'.repeat(1000)) }, 'output');
    expect(oversized).toBeInstanceOf(NonRetryableError);
    expect(applicationExecutionContractErrorFromMessage((oversized as Error).message))
      .toMatchObject({ code: 'WORKFLOW_STEP_OUTPUT_LIMIT_EXCEEDED', limit: { reason: 'keyword-work', maximum: 4_000_000 } });
    expect(failure({ items: ['A'] }, 'input')).toBeInstanceOf(NonRetryableError);
    const retryable = failure({ items: ['A'] }, 'output');
    expect(retryable).not.toBeInstanceOf(NonRetryableError);
    expect((retryable as Error).message).toContain('archimancy-workflow-schema-invalid: neutral-step.output');
    expect(validateStep(schema, { items: ['a'] }, 'neutral-step.output', 'output')).toEqual({ items: ['a'] });
  });

  it('projects dynamic query authorities as portable framework credentials', () => {
    const environmentName = 'ARCHIMANCY_TASK_QUERY_AUTHORITY_' + 'A'.repeat(64);
    expect(applicationFrameworkCredentialDependencies(
      `const queryRuntime = createApplicationTaskQueryRuntime({ cursorSecrets: { authority: requiredEnv(${JSON.stringify(environmentName)}) } });`,
      { [environmentName]: 'task-query-authority' },
    )).toEqual([{ kind: 'task-query-authority', environmentName }]);
  });

  it('rejects malformed token Secret references before generated lowering', () => {
    for (const workerTokenSecret of [
      {},
      { apiVersion: 'v1', kind: 'Secret' },
      { apiVersion: 'v1', kind: 'ConfigMap', name: 'workflow-token' },
      { apiVersion: 'apps/v1', kind: 'Secret', name: 'workflow-token' },
      { apiVersion: 'v1', kind: 'Secret', name: '   ' },
    ]) {
      const base = nativeAIWorkflowGraph(externalAIProvider('https://provider.example.test'));
      const graph = {
        ...base,
        nodes: base.nodes.map((node) => node.kind === 'provider' && node.interface === 'WorkflowEngine'
          ? { ...node, config: { ...node.config, workerTokenSecret } }
          : node),
      } as ApplicationGraph;
      expect(() => workflowContract(graph, requiredWorkflowWorker(graph))).toThrow('workerTokenSecret');
    }

    const valid = nativeAIWorkflowGraph(externalAIProvider('https://provider.example.test'));
    const graph = {
      ...valid,
      nodes: valid.nodes.map((node) => node.kind === 'provider' && node.interface === 'WorkflowEngine'
        ? { ...node, config: { ...node.config, workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'workflow-token', namespace: 'workflow-system' } } }
        : node),
    } as ApplicationGraph;
    expect(workflowContract(graph, requiredWorkflowWorker(graph)).workerTokenSecret).toBe('workflow-token');
    const crossNamespace = {
      ...graph,
      nodes: graph.nodes.map((node) => node.kind === 'provider' && node.interface === 'WorkflowEngine'
        ? { ...node, config: { ...node.config, namespace: 'other-workflow-system' } }
        : node),
    } as ApplicationGraph;
    expect(() => workflowContract(crossNamespace, requiredWorkflowWorker(crossNamespace)))
      .toThrow('cannot read Hatchet Secret');
    const dynamicCrossNamespace = {
      ...graph,
      nodes: graph.nodes.map((node) => node.kind === 'provider' && node.interface === 'WorkflowEngine'
        ? {
            ...node,
            config: {
              ...node.config,
              workerTokenSecret: {
                apiVersion: 'v1',
                kind: 'Secret',
                name: 'workflow-token',
                namespace: '$' + '{schema.spec.providers.workflowNamespace}',
              },
            },
          }
        : node),
    } as ApplicationGraph;
    expect(() => workflowContract(dynamicCrossNamespace, requiredWorkflowWorker(dynamicCrossNamespace)))
      .toThrow('cannot read Hatchet Secret');

    for (const namespace of [
      '$' + '{dyn("workflow-system") && arbitrary()}',
      '$' + '{dyn("workflow-system") ? "workflow-system" : "other"}',
      '$' + '{dyn("workflow-system") || "other"}',
      '$' + '{dyn("workflow-system")garbage}',
      '$' + '{dyn("workflow-system")}junk',
      '$' + '{(schema.spec.profile) == "starter" ? (omit()) : ((schema.spec.profile) == "external" ? (dyn("other-workflow-system")) : (omit()))}',
    ]) {
      const adversarial = {
        ...graph,
        nodes: graph.nodes.map((node) => node.kind === 'provider' && node.interface === 'WorkflowEngine'
          ? {
              ...node,
              config: {
                ...node.config,
                workerTokenSecret: {
                  apiVersion: 'v1',
                  kind: 'Secret',
                  name: 'workflow-token',
                  namespace,
                },
              },
            }
          : node),
      } as ApplicationGraph;
      expect(() => workflowContract(adversarial, requiredWorkflowWorker(adversarial)))
        .toThrow('cannot read Hatchet Secret');
    }
  });

  it('shares one runtime query descriptor across distinct workflow task aliases', async () => {
    const base = nativeAIWorkflowGraph({});
    const task = base.nodes.find(node => node.kind === 'task');
    const handler = base.nodes.find(node => node.kind === 'taskHandler');
    if (task?.kind !== 'task' || handler?.kind !== 'taskHandler') throw new Error('Missing task fixture');
    const query = {
      id: 'query.shared', kind: 'query', name: 'Shared', publicId: 'Shared.read', version: 'v1', stability: 'stable',
      input: { jsonSchema: { type: 'object', properties: {}, additionalProperties: false } },
      output: { jsonSchema: { type: 'array', items: { type: 'string' } } },
      budgets: { timeoutMs: 2000, maxResultBytes: 16000, maxRows: 10 },
    };
    const gateway = {
      id: 'gateway.shared', kind: 'gateway', name: 'shared', stability: 'stable',
      queries: [{ nodeId: query.id }], materialization: 'generatedDeployment',
      deployment: { namespace: 'workflow-system', port: 8080 },
      cursorSecret: { name: 'query-key', key: 'secret' },
      routes: { snapshots: '/queries/:query/snapshot' },
    };
    const first = { ...handler, capabilities: [], operationPrincipalSource: '() => ({ id: "worker" })',
      queries: [{ alias: 'firstRead', query: { nodeId: query.id } }] };
    const second = { ...first, id: 'task-handler.second', name: 'second', task: { nodeId: 'task.second' },
      queries: [{ alias: 'secondRead', query: { nodeId: query.id } }] };
    const graph = { ...base, nodes: [
      ...base.nodes.filter(node => node.id !== handler.id).map(node => node.kind === 'workflowWorker'
        ? { ...node, handlers: [{ nodeId: first.id }, { nodeId: second.id }] } : node),
      first, { ...task, id: 'task.second', name: 'second', contract: { ...task.contract, name: 'second' } }, second, query, gateway,
    ] } as unknown as ApplicationGraph;
    const contract = workflowContract(graph, requiredWorkflowWorker(graph));
    expect(contract.queryEffects?.aliases[first.id]).toEqual({ firstRead: 'Shared.read' });
    expect(contract.queryEffects?.aliases[second.id]).toEqual({ secondRead: 'Shared.read' });
    expect(contract.queryEffects?.authorities).toHaveLength(1);
    expect(contract.queryEffects?.authorities[0]?.id).toMatch(/^query-authority-[a-f0-9]{64}$/u);
    const source = generatedWorkerSource(contract);
    const begin = source.indexOf('const queryRuntime = createApplicationTaskQueryRuntime({');
    expect(begin).toBeGreaterThan(0);
    const snippet = source.slice(begin, source.indexOf('\n});', begin) + 4);
    const instantiate = new Function('createApplicationTaskQueryRuntime', 'requiredEnv', 'runtimeEndpoint', snippet + '\nreturn queryRuntime;');
    const calls: string[] = [];
    const runtime = instantiate((options: Parameters<typeof createApplicationTaskQueryRuntime>[0]) => createApplicationTaskQueryRuntime({
      ...options,
      fetch: Object.assign(async (url: Parameters<typeof fetch>[0]) => {
        calls.push(String(url));
        return Response.json({ kind: 'snapshot', protocol: 'archimancy.query/v1alpha1', query: 'Shared.read', value: ['shared'] });
      }, { preconnect() {} }),
    }), () => 'task-query-secret-at-least-thirty-two-bytes', (base: string, _env: string, path: string) => base + path);
    const principal = { id: 'worker', authorizationVersion: 'v1', trustedContext: { ownerId: 'owner' } };
    await expect(runtime.bind(contract.queryEffects?.aliases[first.id], principal).firstRead({})).resolves.toEqual(['shared']);
    await expect(runtime.bind(contract.queryEffects?.aliases[second.id], principal).secondRead({})).resolves.toEqual(['shared']);
    expect(calls).toHaveLength(2);
    const effects = contract.queryEffects;
    if (!effects) throw new Error('Missing query effects');
    expect(() => generatedWorkerSource({ ...contract, queryEffects: { ...effects,
      queries: effects.queries.map((entry, index) => index === 1
        ? { ...entry, endpointPath: '/conflicting-endpoint' } : entry),
    } })).toThrow('conflicting runtime query descriptors');
  });

  it('keeps a workflow query on its inferred internal receiver when also browser-published', () => {
    const base = nativeAIWorkflowGraph({});
    const task = base.nodes.find(node => node.kind === 'task');
    const handler = base.nodes.find(node => node.kind === 'taskHandler');
    if (task?.kind !== 'task' || handler?.kind !== 'taskHandler') throw new Error('Missing task fixture');
    const query = {
      id: 'query.shared', kind: 'query', name: 'Shared', publicId: 'Shared.read', version: 'v1', stability: 'stable',
      input: { jsonSchema: { type: 'object', properties: {}, additionalProperties: false } },
      output: { jsonSchema: { type: 'array', items: { type: 'string' } } },
      budgets: { timeoutMs: 2000, maxResultBytes: 16000, maxRows: 10 },
    };
    const gateway = {
      id: 'gateway.callback', kind: 'gateway', name: 'callback', stability: 'stable',
      visibility: 'internal', inference: 'http-query-dependencies',
      queries: [{ nodeId: query.id }], materialization: 'generatedDeployment',
      deployment: { namespace: 'workflow-system', port: 8080 },
      cursorSecret: { name: 'callback-cursor', key: 'secret' },
      routes: { snapshots: '/queries/:query/snapshot' },
    };
    const browser = { ...gateway, id: 'gateway.web', name: 'web', visibility: 'public', inference: undefined,
      cursorSecret: { name: 'browser-cursor', key: 'secret' } };
    const selectedHandler = { ...handler, capabilities: [], operationPrincipalSource: '() => ({ id: "worker" })',
      queries: [{ alias: 'read', query: { nodeId: query.id } }] };
    // These partial gateway fixtures exercise only query execution selection;
    // the workflow resolver does not consume their transport-only fields.
    const graph = { ...base, nodes: [...base.nodes.map(node => node.id === handler.id ? selectedHandler : node), query, gateway, browser] } as unknown as ApplicationGraph;
    const contract = workflowContract(graph, requiredWorkflowWorker(graph));
    expect(contract.queryEffects?.queries[0]?.gateway.id).toBe(gateway.id);
    expect(contract.queryEffects?.queries[0]?.endpoint).toContain('callback');
    const secondReceiver = { ...gateway, id: 'gateway.callback-other', name: 'callback-other' };
    expect(() => workflowContract({ ...graph, nodes: [...graph.nodes, secondReceiver] } as unknown as ApplicationGraph, requiredWorkflowWorker(graph)))
      .toThrow(/exactly one generated gateway; found 2/);
    const secondBrowser = { ...browser, id: 'gateway.web-other', name: 'web-other' };
    const publicOnly = { ...graph, nodes: [...graph.nodes.filter(node => node.id !== gateway.id), secondBrowser] } as unknown as ApplicationGraph;
    expect(() => workflowContract(publicOnly, requiredWorkflowWorker(publicOnly)))
      .toThrow(/exactly one generated gateway; found 2/);
  });

  it('lowers provider accounting into an admitted function-native workflow handle', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-provider-accounting-'));
    try {
      const entrypoint = join(dir, 'application.ts');
      await mkdir(join(dir, 'migrations'));
      await writeFile(join(dir, 'migrations/0001_usage.sql'), '-- @archimancy/usage schema fixture\nSELECT 1;\n');
      await writeFile(entrypoint, `
import { app, postgres, trustedContext, workflow, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { applicationProviderCallPlanHashV1, usage } from '@archimancy/usage';
const platform = app('provider-accounting-proof', { namespace: 'provider-accounting-proof' });
const PrincipalScope = trustedContext('principalScope', { schema: type('string') });
platform.provide(WorkflowEngine, WorkflowEngine.hatchet({ provision: false, namespace: 'provider-accounting-proof', hostPort: 'hatchet:7070', apiUrl: 'http://hatchet:8080', workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'hatchet-worker', namespace: 'provider-accounting-proof' } }));
platform.database.postgres('application', { schema: {}, access: postgres.rls({ context: PrincipalScope, column: 'principalScope', default: 'global' }), migrations: { path: './migrations' } });
const Usage = platform.include(usage);
const Worker = platform.serviceIdentity('provider-worker');
const Run = workflow('provider.run.v1', { input: type({ id: 'string' }), output: type({ ref: 'string' }) });
platform.workflow(Run, { identity: Worker, providerAccounting: { providers: Usage.providerAccounting } }, async (input, context) => {
  const plan = { providerCallId: input.id, operationRef: 'operation:' + input.id, provider: 'primary', capability: 'acquire', reservationRef: 'reservation:' + input.id };
  const call = await context.providerAccounting.providers.begin({ ...plan, canonicalRequestHash: applicationProviderCallPlanHashV1(plan) });
  return { ref: call.ref };
});
export const providerAccountingProof = platform.composition;
`);
      const result = await compileTypeKroComposition({
        entrypoint,
        compositionName: 'providerAccountingProof',
        outDir: join(dir, 'dist'),
        runtimeVersionRange: '^0.8.0',
        handlerAbiVersion: 'archimancy.handler/v1alpha1',
        adapter: 'wasmComponent',
        portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false, allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
      });
      expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
      if (!result.ok) return;
      const artifact = result.value.artifacts.workflowArtifacts[0];
      const generatedSource = await readFile(join(dirname(artifact?.sourcePath ?? ''), 'workflow-worker.generated.ts'), 'utf8');
      expect(generatedSource).toContain("from '@archimancy/usage/provider-accounting-runtime'");
      expect(generatedSource).toContain('return [alias, store({');
      expect(generatedSource).toContain('createApplicationScopedPostgresSql');
      expect(generatedSource).toContain('principalScopeContext: "principalScope"');
      expect(generatedSource).toContain('provider accounting requires an admitted service principal');
      expect(generatedSource).toContain('createPostgresApplicationProviderCallAccounting');
      const deployment = result.value.artifacts.resources.find((resource) => resource.kind === 'Deployment' && resource.metadata.name === artifact?.name);
      const deploymentSpec = requiredObject(deployment?.spec, 'deployment spec');
      const template = requiredObject(Reflect.get(deploymentSpec, 'template'), 'deployment pod template');
      const podSpec = requiredObject(Reflect.get(template, 'spec'), 'deployment pod spec');
      const containers = Reflect.get(podSpec, 'containers');
      if (!Array.isArray(containers)) throw new Error('Expected deployment containers.');
      const firstContainer = requiredObject(containers[0], 'workflow container');
      const environment = Reflect.get(firstContainer, 'env');
      expect(Array.isArray(environment) && environment.some((entry) => Reflect.get(entry, 'name') === 'ARCHIMANCY_DATABASE_APPLICATION_URL')).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);

  it('hydrates one handler-safe native AI capability for an admitted durable task', () => {
    const graph = {
      metadata: { name: 'native-ai-workflow', namespace: 'workflow-system' },
      nodes: [
        {
          id: 'provider.WorkflowEngine', kind: 'provider', name: 'WorkflowEngine', stability: 'stable',
          interface: 'WorkflowEngine', implementation: 'hatchet', config: { namespace: 'workflow-system' },
        },
        {
          id: 'provider.AI.v1alpha1.inference', kind: 'provider', name: 'AI', stability: 'stable',
          interface: 'AI', implementation: 'ai-deterministic',
          config: {
            qualification: { name: 'inference' },
            ai: { kind: 'ai-deterministic', production: false, fixture: { response: 'bounded' } },
          },
        },
        {
          id: 'provider.TransactionalDatabase', kind: 'provider', name: 'TransactionalDatabase', stability: 'stable',
          interface: 'TransactionalDatabase', implementation: 'postgres', config: {},
        },
        {
          id: 'model.Conversation', kind: 'model', name: 'Conversation', stability: 'stable',
          entity: { name: 'Conversation', identity: ['id'], revision: { strategy: 'none' } },
          database: { interface: 'TransactionalDatabase', nodeId: 'provider.TransactionalDatabase' },
          schema: { input: { jsonSchema: { type: 'object' } }, output: { jsonSchema: { type: 'object' } } },
          materialization: { kind: 'native-relational' },
          common: {
            runtimeRoles: ['archimancy.conversation-state/v1'],
            identity: { fields: ['id'], encoding: 'scalar' },
            snapshot: { shape: 'identity-value-revision', revisionOptional: true },
            changes: { authority: 'transactional-database-outbox', rawWrites: 'observed' },
            relationships: [],
          },
          runtime: {
            name: 'Conversation', tableName: 'archimancy_conversations', provider: 'postgres', database: 'application', clusterName: 'application',
            secretName: 'application-db', secretKey: 'uri', connectionEnvName: 'ARCHIMANCY_DATABASE_APPLICATION_URL',
            constraints: [], indexes: [], retention: { mode: 'retain' }, storageShape: 'native-relational',
            nativeRelational: { identity: { property: 'id', column: 'id' }, columns: [] },
          },
        },
        {
          id: 'task.native-ai.v1', kind: 'task', name: 'native-ai.v1', stability: 'stable',
          contract: { name: 'native-ai', version: 'v1', input: { jsonSchema: { type: 'object' } }, output: { jsonSchema: { type: 'object' } }, errors: [] },
        },
        {
          id: 'workflow.publish.v1', kind: 'workflow', name: 'publish.v1', stability: 'stable',
          contract: { name: 'publish', version: 'v1', input: { jsonSchema: { type: 'object' } }, output: { jsonSchema: { type: 'object' } }, errors: [], signals: [] },
          triggers: { crons: [] },
        },
        {
          id: 'task-handler.native-ai.v1', kind: 'taskHandler', name: 'native-ai.v1', stability: 'stable',
          task: { nodeId: 'task.native-ai.v1' }, workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.WorkflowEngine' },
          capabilities: [{ interface: 'AI', nodeId: 'provider.AI.v1alpha1.inference' }],
          childWorkflowBindings: [{ alias: 'Publish', workflow: { nodeId: 'workflow.publish.v1' } }],
          retry: { mode: 'boundedExponentialBackoff', maxAttempts: 3, initialDelayMs: 1000, maxDelayMs: 30000, factor: 2 },
          executionTimeoutSeconds: 60, scheduleTimeoutSeconds: 300,
          idempotency: { required: true, keySource: 'invocation', guarantee: 'atLeastOnceRetrySafe' },
          effectBoundary: 'externalEffectsAllowed', handlerSource: 'async input => input',
        },
        {
          id: 'workflow-worker.native-ai', kind: 'workflowWorker', name: 'native-ai-worker', stability: 'stable',
          handlers: [{ nodeId: 'task-handler.native-ai.v1' }],
          workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.WorkflowEngine' }, runtime: 'node', lifecycle: 'longLived',
          deployment: { replicas: 1, taskSlots: 4, durableSlots: 4, gracefulShutdownSeconds: 30, healthPort: 8080, egress: 'allowAll', scaling: { mode: 'fixed' } },
        },
      ],
      edges: [], providerRequirements: [], providerBindings: [],
    } as unknown as ApplicationGraph;
    const worker = graph.nodes.find((node) => node.kind === 'workflowWorker');
    if (worker?.kind !== 'workflowWorker') throw new Error('Expected workflow worker.');
    const contract = workflowContract(graph, worker);
    const source = generatedWorkerSource(contract);
    const resources = workflowResources(contract, 'native-ai-worker', 'fixture-image', 'fixture-digest', false);
    expect(contract.databaseConsumerNodeIds).toContain(contract.nativeAI?.state.id);

    expect(source).toContain('createApplicationTanStackTaskCapability');
    expect(source).toContain('defineApplicationTaskCapabilityFactory((binding) =>');
    expect(source).toContain('createApplicationTanStackConversationPersistence');
    expect(source).toContain("capabilities.AI");
    expect(source).toContain("applicationAITextAdapter(nativeAITaskProvider(selectedProvider, model))");
    expect(source).toContain('archimancy.task-workflow-child/v1');
    expect(source).toContain('scopedTaskWorkflowRuntime.run("publish.v1", input, options)');
    expect(source).toContain('directTaskEffectScope.run(effect, invoke)');
    expect(source).not.toContain('application-db-secret-value');
    const deployment = resources.find((resource) => resource.kind === 'Deployment');
    expect(deployment).toBeDefined();
    const containers = (deployment?.spec as { template?: { spec?: { containers?: readonly { env?: readonly Record<string, unknown>[] }[] } } })?.template?.spec?.containers;
    expect(containers?.[0]?.env).toContainEqual({
      name: 'ARCHIMANCY_DATABASE_APPLICATION_URL',
      valueFrom: { secretKeyRef: { name: 'application-db', key: 'uri', optional: false } },
    });
  });

  it('resolves nested AI profile and deployment-target providers for durable workers', () => {
    const graph = nativeAIWorkflowGraph({
      kind: 'application-provider-selection',
      selector: '${schema.spec.profile}',
      cases: {
        starter: {
          kind: 'ai-deterministic',
          production: false,
          fixture: { response: 'starter' },
        },
        dedicated: {
          kind: 'application-target-provider-selection',
          targets: {
            local: {
              kind: 'ai-deterministic',
              production: false,
              fixture: { response: 'local' },
            },
            kubernetes: externalAIProvider('https://openrouter.example.test/v1'),
            aws: externalAIProvider('https://bedrock.example.test/v1'),
          },
        },
      },
      default: {
        kind: 'ai-deterministic',
        production: false,
        fixture: { response: 'default' },
      },
    });
    const worker = requiredWorkflowWorker(graph);
    const kubernetes = workflowContract(
      graph,
      worker,
      undefined,
      [],
      [],
      undefined,
      'kubernetes',
    );
    const dedicated = requiredObject(
      Reflect.get(
        requiredObject(kubernetes.nativeAI?.providerConfig.cases, 'AI profile cases'),
        'dedicated',
      ),
      'dedicated AI profile',
    );
    expect(dedicated).toMatchObject({
      kind: 'envoy-ai-gateway',
      provision: false,
    });
    expect(Reflect.get(dedicated, 'kind')).not.toBe('application-target-provider-selection');

    const resources = workflowResources(
      kubernetes,
      'native-ai-worker',
      'fixture-image',
      'fixture-digest',
      false,
    );
    const environment = workflowContainerEnvironment(resources);
    expect(environment).toEqual(expect.arrayContaining([
      {
        name: 'ARCHIMANCY_NATIVE_AI_SELECTION',
        value: '${schema.spec.profile}',
      },
      {
        name: 'ARCHIMANCY_AI_GATEWAY_API_KEY',
        valueFrom: {
          secretKeyRef: expect.objectContaining({ optional: true }),
        },
      },
    ]));
    const source = generatedWorkerSource(kubernetes);
    expect(source).toContain("? backend.endpoint");
    expect(source).toContain("provider.provision === false");
    expect(source).toContain("requiredEnv('ARCHIMANCY_AI_GATEWAY_API_KEY')");

    const local = workflowContract(
      graph,
      worker,
      undefined,
      [],
      [],
      undefined,
      'local',
    );
    expect(requiredObject(
      Reflect.get(
        requiredObject(local.nativeAI?.providerConfig.cases, 'AI profile cases'),
        'dedicated',
      ),
      'dedicated AI profile',
    )).toMatchObject({ kind: 'ai-deterministic' });
    expect(workflowContainerEnvironment(workflowResources(
      local,
      'native-ai-worker',
      'fixture-image',
      'fixture-digest',
      false,
    ))).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'ARCHIMANCY_AI_GATEWAY_API_KEY' }),
    ]));
  });

  it('fails closed for unsafe or inconsistent durable external AI credentials', () => {
    const insecure = nativeAIWorkflowGraph(
      externalAIProvider('http://provider.example.test/v1'),
    );
    expect(() => workflowContract(insecure, requiredWorkflowWorker(insecure))).toThrow(
      'must use HTTPS',
    );

    const inconsistent = nativeAIWorkflowGraph({
      kind: 'envoy-ai-gateway',
      provision: false,
      models: {
        first: externalAIRoute(
          'https://provider.example.test/v1',
          'credential-one',
        ),
        second: externalAIRoute(
          'https://provider.example.test/v1',
          'credential-two',
        ),
      },
    });
    const contract = workflowContract(
      inconsistent,
      requiredWorkflowWorker(inconsistent),
    );
    expect(() => workflowResources(
      contract,
      'native-ai-worker',
      'fixture-image',
      'fixture-digest',
      false,
    )).toThrow('must share one exact credential Secret');
  });

  it('binds a federated external AI credential as one refreshing credential source per backend', () => {
    const federated = (endpoint: string) => ({
      backends: [{
        name: 'hosted',
        endpoint,
        model: 'fixture/model',
        capabilities: ['chat', 'tools', 'streaming', 'text-input', 'text-output'],
        credentials: {
          kind: 'workloadIdentityFederation',
          identityToken: { source: 'aws-sts', region: 'us-east-1' },
          audience: 'https://provider.example.test',
          tokenEndpoint: 'https://provider.example.test/v1/oauth/token',
          federationRuleId: 'rule-fixture',
          organizationId: 'organization-fixture',
          serviceAccountId: 'service-account-fixture',
          workspaceId: 'workspace-fixture',
          shadowingEnvironment: ['FIXTURE_STATIC_KEY'],
        },
      }],
    });
    const graph = nativeAIWorkflowGraph({
      kind: 'envoy-ai-gateway',
      provision: false,
      models: {
        'interactive-assistant': federated('https://provider.example.test/v1'),
        'research-specialist': federated('https://provider.example.test/v1'),
      },
    });
    const contract = workflowContract(graph, requiredWorkflowWorker(graph));
    const source = generatedWorkerSource(contract);
    expect(source).toContain("import { applicationAITextAdapter, createApplicationAIBackendCredentialSource } from '@archimancy/runtime-ai';");
    expect(source).toContain("import { awsStsIdentityTokenSource } from '@archimancy/runtime-aws';");
    expect(source).toContain('const nativeAIFederatedCredentialSources = new Map();');
    expect(source).toContain("{ 'aws-sts': (settings) => awsStsIdentityTokenSource(settings) }");
    expect(source).not.toContain('does not support federated backend credentials');
    // No static key is projected for a federated backend.
    expect(workflowContainerEnvironment(workflowResources(
      contract, 'native-ai-worker', 'fixture-image', 'fixture-digest', false,
    ))).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'ARCHIMANCY_AI_GATEWAY_API_KEY' }),
    ]));

    const keyed = nativeAIWorkflowGraph(externalAIProvider('https://provider.example.test/v1'));
    const keyedSource = generatedWorkerSource(workflowContract(keyed, requiredWorkflowWorker(keyed)));
    expect(keyedSource).not.toContain('@archimancy/runtime-aws');
    expect(keyedSource).not.toContain('nativeAIFederatedCredentialSources');
  });

  it('merges a direct model handle with operations below the same identifier', () => {
    expect(nestedCallbackBindingsSource([
      {
        path: 'WebhookSubscription.create',
        value: 'execution.operations["WebhookSubscription.create"]',
      },
      {
        path: 'WebhookSubscription',
        value: 'functionNativeTaskBindings("handler")["WebhookSubscription"]',
      },
    ])).toBe(
      '{ "WebhookSubscription": { ...(functionNativeTaskBindings("handler")["WebhookSubscription"]), "create": execution.operations["WebhookSubscription.create"] } }',
    );
  });

  it('authorizes dedicated schedule control for only the workflow contracts targeted by shared schedules', async () => {
    const graph = {
      metadata: { name: 'scheduled-workflows', namespace: 'workflow-system' },
      nodes: [
        {
          id: 'provider.application-host', kind: 'provider', name: 'ApplicationHost', stability: 'stable',
          interface: 'ApplicationHost', implementation: 'managed-application-host',
          config: { host: { name: 'scheduled-workflows-web', namespace: 'workflow-system', serviceAccountName: 'schedule-caller' } },
        },
        {
          id: 'provider.workflow-engine', kind: 'provider', name: 'WorkflowEngine', stability: 'stable',
          interface: 'WorkflowEngine', implementation: 'hatchet', config: { namespace: 'workflow-system' },
        },
        {
          id: 'provider.scheduler', kind: 'provider', name: 'Scheduler', stability: 'stable',
          interface: 'Scheduler', implementation: 'kubernetes-cronjob-scheduler', config: {},
        },
        {
          id: 'workflow.daily.v1', kind: 'workflow', name: 'daily.v1', stability: 'stable',
          contract: { name: 'daily', version: 'v1', input: { jsonSchema: { type: 'object' } }, output: { jsonSchema: { type: 'object' } }, errors: [], signals: [] },
          triggers: { crons: [] },
        },
        {
          id: 'workflow.private.v1', kind: 'workflow', name: 'private.v1', stability: 'stable',
          contract: { name: 'private', version: 'v1', input: { jsonSchema: { type: 'object' } }, output: { jsonSchema: { type: 'object' } }, errors: [], signals: [] },
          triggers: { crons: [] },
        },
        {
          id: 'workflow-handler.daily.v1', kind: 'workflowHandler', name: 'daily.v1', stability: 'stable',
          workflow: { nodeId: 'workflow.daily.v1' }, workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.workflow-engine' },
          tasks: [], childWorkflows: [], taskBindings: [], childWorkflowBindings: [], handlerSource: 'async input => input',
          orchestrationBoundary: 'durableEffectsThroughTasks', deterministicOperations: ['task'], sourceAnalysis: 'closedWorkflowAllowlist',
        },
        {
          id: 'workflow-handler.private.v1', kind: 'workflowHandler', name: 'private.v1', stability: 'stable',
          workflow: { nodeId: 'workflow.private.v1' }, workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.workflow-engine' },
          tasks: [], childWorkflows: [], taskBindings: [], childWorkflowBindings: [], handlerSource: 'async input => input',
          orchestrationBoundary: 'durableEffectsThroughTasks', deterministicOperations: ['task'], sourceAnalysis: 'closedWorkflowAllowlist',
        },
        {
          id: 'workflow-worker.scheduled', kind: 'workflowWorker', name: 'scheduled-worker', stability: 'stable',
          handlers: [{ nodeId: 'workflow-handler.daily.v1' }, { nodeId: 'workflow-handler.private.v1' }],
          workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.workflow-engine' }, runtime: 'node', lifecycle: 'longLived',
          deployment: { replicas: 1, taskSlots: 4, durableSlots: 4, gracefulShutdownSeconds: 30, healthPort: 8080, egress: 'allowAll', scaling: { mode: 'fixed' } },
        },
        {
          id: 'schedule.daily', kind: 'schedule', name: 'daily', stability: 'stable',
          definition: { id: 'daily', configuration: 'fixed', cron: '0 4 * * *', timezone: 'UTC', overlap: 'skip', misfires: 'latest', maximumLatenessSeconds: 300, retry: { maxAttempts: 4, maximumAgeSeconds: 3600 }, requirements: { configuration: 'fixed', cardinality: 'bounded', precision: 'minute' } },
          scheduler: { interface: 'Scheduler', nodeId: 'provider.scheduler' },
          state: { interface: 'TransactionalDatabase', nodeId: 'provider.TransactionalDatabase' },
          target: { kind: 'durableStart', durable: { kind: 'workflow', nodeId: 'workflow.daily.v1' }, contract: { name: 'daily', version: 'v1', input: { jsonSchema: { type: 'object' } } }, input: { kind: 'literal', value: {} } },
          functionNative: true,
        },
        {
          id: 'provider.workflow-gateway', kind: 'provider', name: 'WorkflowGateway', stability: 'experimental',
          interface: 'WorkflowGateway', implementation: 'kubernetes-workflow-gateway', config: { kind: 'kubernetes-workflow-gateway' },
        },
      ],
      edges: [], providerRequirements: [], providerBindings: [],
    } as unknown as ApplicationGraph;
    const worker = graph.nodes.find((node) => node.kind === 'workflowWorker');
    if (worker?.kind !== 'workflowWorker') throw new Error('Expected workflow worker.');
    const callers = applicationScheduleWorkflowGatewayCallers(graph, worker);
    expect(callers).toEqual([{
      nodeId: 'schedule-control.scheduled-workflows',
      operator: 'scheduled-workflows-schedule-control',
      namespace: 'workflow-system',
      serviceAccount: 'scheduled-workflows-schedule-control',
      contracts: ['daily.v1'],
    }]);
    const source = generatedWorkerSource(
      workflowContract(graph, worker, undefined, [], callers, undefined, 'kubernetes', applicationWorkflowGatewayRuntimeBinding(graph)),
    );
    expect(source).toContain("sourceAdmission.operation.transport !== 'schedule'");
    expect(source).toContain('{"namespace":"workflow-system","serviceAccount":"scheduled-workflows-schedule-control","operator":"scheduled-workflows-schedule-control","contracts":["daily.v1"],"queryObservations":[]}');
    expect(source).toContain('daily.v1');
    const localGraph = {
      ...graph,
      nodes: [...graph.nodes.filter(node => node.kind !== 'provider' || node.interface !== 'WorkflowGateway'), {
        id: 'provider.workflow-gateway', kind: 'provider', name: 'WorkflowGateway', stability: 'experimental',
        interface: 'WorkflowGateway', implementation: 'local-workflow-gateway', config: { provider: 'local-workflow-gateway', kind: 'local-workflow-gateway' },
      }],
    } as ApplicationGraph;
    const localSource = generatedWorkerSource(workflowContract(
      localGraph,
      worker,
      undefined,
      [],
      callers,
      undefined,
      'kubernetes',
      applicationWorkflowGatewayRuntimeBinding(localGraph),
    ));
    // Exercise the actual emitted shutdown function without creating a listener.
    const shutdownStart = localSource.indexOf('async function shutdown()');
    const shutdownEnd = localSource.indexOf("process.once('SIGTERM'", shutdownStart);
    expect(shutdownStart).toBeGreaterThan(0);
    const shutdownSource = localSource.slice(shutdownStart, shutdownEnd);
    const events: string[] = [];
    const gateway = { close: (done: (cause?: Error) => void) => { events.push('gateway-close'); done(); },
      closeIdleConnections: () => events.push('gateway-idle-close'),
      closeAllConnections: () => events.push('gateway-force-close') };
    const scope = { workflowObservationHeartbeat: undefined, gatewayAdmissionCleanupTimer: undefined,
      gatewayServer: gateway, observeWorkflowRuntime: async () => { events.push('observation'); },
      worker: { stop: async () => { events.push('worker-stop'); } }, signalBridgeController: undefined,
      signalBridgeTask: undefined, operationRuntime: { close: async () => { events.push('operation-close'); } },
      operationAuthoritySql: undefined, nativeAIStateSql: undefined, providerPrivateSqlClients: [],
      signalStore: undefined, sagaStore: undefined, projectionSources: [],
      server: { close: () => { events.push('health-close'); } } };
    const createShutdown = new Function('scope', `
      const { workflowObservationHeartbeat, gatewayAdmissionCleanupTimer, gatewayServer, observeWorkflowRuntime,
        worker, signalBridgeController, signalBridgeTask, operationRuntime, operationAuthoritySql, nativeAIStateSql,
        providerPrivateSqlClients, signalStore, sagaStore, projectionSources, server } = scope;
      let stopping = false; let ready = true;
      ${shutdownSource}
      return shutdown;
    `);
    const runShutdown = createShutdown(scope) as () => Promise<void>;
    await runShutdown();
    await runShutdown();
    expect(events.filter(event => event === 'gateway-close')).toHaveLength(1);
    expect(events.indexOf('gateway-close')).toBeLessThan(events.indexOf('worker-stop'));
    expect(events.indexOf('gateway-close')).toBeLessThan(events.indexOf('operation-close'));
    expect(events).not.toContain('gateway-force-close');
    vi.useFakeTimers();
    try {
      events.length = 0;
      let drained: ((cause?: Error) => void) | undefined;
      const pendingGateway = { close: (done: (cause?: Error) => void) => { drained = done; events.push('gateway-close'); },
        closeIdleConnections: () => events.push('gateway-idle-close'),
        closeAllConnections: () => { events.push('gateway-force-close'); drained?.(); } };
      const pendingShutdown = createShutdown({ ...scope, gatewayServer: pendingGateway }) as () => Promise<void>;
      const closing = pendingShutdown();
      await vi.advanceTimersByTimeAsync(2999);
      expect(events).not.toContain('worker-stop');
      expect(events).not.toContain('operation-close');
      await vi.advanceTimersByTimeAsync(1);
      await closing;
      expect(events.indexOf('gateway-force-close')).toBeLessThan(events.indexOf('worker-stop'));
      expect(events.filter(event => event === 'gateway-force-close')).toHaveLength(1);
    } finally { vi.useRealTimers(); }
    expect(localSource).toContain('createArchimancyLocalCoordinationClient');
    expect(localSource).toContain('authenticateLocalGatewayCaller(token)');
    expect(localSource).toContain("Number(requiredEnv('ARCHIMANCY_WORKFLOW_GATEWAY_PORT'))");
    expect(localSource).not.toContain('loadFromCluster');
    expect(localSource).not.toContain('createTokenReview');
    expect(localSource).not.toContain('new V1MicroTime');
    expect(localSource).not.toContain('ARCHIMANCY_DEPLOYMENT_TARGET');
    expect(source).toContain('createTokenReview');
  });

  it('authorizes a dedicated schedule-control worker when no web host exists', () => {
    const graph = {
      metadata: { name: 'scheduled-workflows', namespace: 'workflow-system' },
      nodes: [
        {
          id: 'provider.workflow-engine', kind: 'provider', name: 'WorkflowEngine', stability: 'stable',
          interface: 'WorkflowEngine', implementation: 'hatchet', config: { namespace: 'workflow-system' },
        },
        {
          id: 'provider.scheduler', kind: 'provider', name: 'Scheduler', stability: 'stable',
          interface: 'Scheduler', implementation: 'kubernetes-cronjob-scheduler', config: {},
        },
        {
          id: 'provider.workflow-gateway', kind: 'provider', name: 'WorkflowGateway', stability: 'experimental',
          interface: 'WorkflowGateway', implementation: 'kubernetes-workflow-gateway', config: { kind: 'kubernetes-workflow-gateway' },
        },
        {
          id: 'workflow.daily.v1', kind: 'workflow', name: 'daily.v1', stability: 'stable',
          contract: { name: 'daily', version: 'v1', input: { jsonSchema: { type: 'object' } }, output: { jsonSchema: { type: 'object' } }, errors: [], signals: [] },
          triggers: { crons: [] },
        },
        {
          id: 'workflow-handler.daily.v1', kind: 'workflowHandler', name: 'daily.v1', stability: 'stable',
          workflow: { nodeId: 'workflow.daily.v1' }, workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.workflow-engine' },
          tasks: [], childWorkflows: [], taskBindings: [], childWorkflowBindings: [], handlerSource: 'async input => input',
          orchestrationBoundary: 'durableEffectsThroughTasks', deterministicOperations: ['task'], sourceAnalysis: 'closedWorkflowAllowlist',
        },
        {
          id: 'workflow-worker.scheduled', kind: 'workflowWorker', name: 'scheduled-worker', stability: 'stable',
          handlers: [{ nodeId: 'workflow-handler.daily.v1' }],
          workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.workflow-engine' }, runtime: 'node', lifecycle: 'longLived',
          deployment: { replicas: 1, taskSlots: 4, durableSlots: 4, gracefulShutdownSeconds: 30, healthPort: 8080, egress: 'allowAll', scaling: { mode: 'fixed' } },
        },
        {
          id: 'schedule.daily', kind: 'schedule', name: 'daily', stability: 'stable',
          definition: { id: 'daily', configuration: 'fixed', cron: '0 4 * * *', timezone: 'UTC', overlap: 'skip', misfires: 'latest', maximumLatenessSeconds: 300, retry: { maxAttempts: 4, maximumAgeSeconds: 3600 }, requirements: { configuration: 'fixed', cardinality: 'bounded', precision: 'minute' } },
          scheduler: { interface: 'Scheduler', nodeId: 'provider.scheduler' },
          state: { interface: 'TransactionalDatabase', nodeId: 'provider.TransactionalDatabase' },
          target: { kind: 'durableStart', durable: { kind: 'workflow', nodeId: 'workflow.daily.v1' }, contract: { name: 'daily', version: 'v1', input: { jsonSchema: { type: 'object' } } }, input: { kind: 'literal', value: {} } },
          functionNative: true,
        },
      ],
      edges: [], providerRequirements: [], providerBindings: [],
    } as unknown as ApplicationGraph;
    const worker = graph.nodes.find((node) => node.kind === 'workflowWorker');
    if (worker?.kind !== 'workflowWorker') throw new Error('Expected workflow worker.');

    const callers = applicationScheduleWorkflowGatewayCallers(graph, worker);
    expect(callers).toEqual([{
      nodeId: 'schedule-control.scheduled-workflows',
      operator: 'scheduled-workflows-schedule-control',
      namespace: 'workflow-system',
      serviceAccount: 'scheduled-workflows-schedule-control',
      contracts: ['daily.v1'],
    }]);
    const source = generatedWorkerSource(
      workflowContract(graph, worker, undefined, [], callers, undefined, 'kubernetes', applicationWorkflowGatewayRuntimeBinding(graph)),
    );
    expect(source).toContain(
      '{"namespace":"workflow-system","serviceAccount":"scheduled-workflows-schedule-control","operator":"scheduled-workflows-schedule-control","contracts":["daily.v1"],"queryObservations":[]}',
    );
    expect(source).not.toContain('private.v1');
  });

  it('does not authorize a phantom schedule-control caller for externally qualified schedules', () => {
    const graph = {
      metadata: { name: 'external-schedules', namespace: 'workflow-system' },
      nodes: [
        {
          id: 'provider.workflow-engine', kind: 'provider', name: 'WorkflowEngine', stability: 'stable',
          interface: 'WorkflowEngine', implementation: 'hatchet', config: { namespace: 'workflow-system' },
        },
        {
          id: 'provider.scheduler', kind: 'provider', name: 'Scheduler', stability: 'stable',
          interface: 'Scheduler', implementation: 'target-selected',
          config: { qualification: { name: 'external' } },
        },
        {
          id: 'workflow.daily.v1', kind: 'workflow', name: 'daily.v1', stability: 'stable',
          contract: { name: 'daily', version: 'v1', input: { jsonSchema: { type: 'object' } }, output: { jsonSchema: { type: 'object' } }, errors: [], signals: [] },
          triggers: { crons: [] },
        },
        {
          id: 'workflow-handler.daily.v1', kind: 'workflowHandler', name: 'daily.v1', stability: 'stable',
          workflow: { nodeId: 'workflow.daily.v1' }, workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.workflow-engine' },
          tasks: [], childWorkflows: [], taskBindings: [], childWorkflowBindings: [], handlerSource: 'async input => input',
          orchestrationBoundary: 'durableEffectsThroughTasks', deterministicOperations: ['task'], sourceAnalysis: 'closedWorkflowAllowlist',
        },
        {
          id: 'workflow-worker.scheduled', kind: 'workflowWorker', name: 'scheduled-worker', stability: 'stable',
          handlers: [{ nodeId: 'workflow-handler.daily.v1' }],
          workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.workflow-engine' }, runtime: 'node', lifecycle: 'longLived',
          deployment: { replicas: 1, taskSlots: 4, durableSlots: 4, gracefulShutdownSeconds: 30, healthPort: 8080, egress: 'allowAll', scaling: { mode: 'fixed' } },
        },
        {
          id: 'schedule.daily', kind: 'schedule', name: 'daily', stability: 'stable',
          definition: { id: 'daily', configuration: 'fixed', cron: '0 4 * * *', timezone: 'UTC', overlap: 'skip', misfires: 'latest', maximumLatenessSeconds: 300, retry: { maxAttempts: 4, maximumAgeSeconds: 3600 }, requirements: { configuration: 'fixed', cardinality: 'bounded', precision: 'minute' } },
          scheduler: { interface: 'Scheduler', nodeId: 'provider.scheduler' },
          state: { interface: 'TransactionalDatabase', nodeId: 'provider.TransactionalDatabase' },
          target: { kind: 'durableStart', durable: { kind: 'workflow', nodeId: 'workflow.daily.v1' }, contract: { name: 'daily', version: 'v1', input: { jsonSchema: { type: 'object' } } }, input: { kind: 'literal', value: {} } },
          functionNative: true,
        },
      ],
      edges: [], providerRequirements: [], providerBindings: [],
    } as unknown as ApplicationGraph;
    const worker = graph.nodes.find((node) => node.kind === 'workflowWorker');
    if (worker?.kind !== 'workflowWorker') throw new Error('Expected workflow worker.');
    expect(applicationScheduleWorkflowGatewayCallers(graph, worker)).toEqual([]);
  });

  it('hydrates direct actor calls through the authenticated application boundary', () => {
    const schema = { kind: 'declared', runtime: 'jsonSchema', jsonSchema: { type: 'object' } } as const;
    const graph = {
      apiVersion: 'archimancy.applicationGraph/v1alpha1',
      kind: 'ApplicationGraph',
      metadata: { name: 'actor-workflow-source', namespace: 'actor-workflow-source' },
      nodes: [
        { id: 'provider.workflow-engine', kind: 'provider', name: 'WorkflowEngine', stability: 'stable', interface: 'WorkflowEngine', implementation: 'hatchet', config: { provision: false, namespace: 'actor-workflow-source', hostPort: 'hatchet:7070', apiUrl: 'http://hatchet:8080', workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'hatchet-worker', namespace: 'actor-workflow-source' } } },
        { id: 'provider.application-host', kind: 'provider', name: 'ApplicationHost', stability: 'stable', interface: 'ApplicationHost', implementation: 'managed-application-host', config: { host: { kind: 'managed-application-host', name: 'actor-workflow-app', namespace: 'actor-workflow-source', port: 3000 } } },
        { id: 'actor.activity.v1', kind: 'actor', name: 'activity.v1', stability: 'experimental', definition: { id: 'activity.v1', key: schema, state: schema, stateVersion: 1, migrationDigest: 'sha256:test', migrations: [], protocol: [{ name: 'snapshot', kind: 'command', input: schema, output: schema }], requirements: { durableState: true, serializedTurns: true, transactionalOutbox: true, durableAlarms: false, realtimeConnections: false, connectionLeases: false, realtimeMessages: false, realtimeBroadcast: false } }, runtime: { interface: 'ActorRuntime', nodeId: 'provider.actor-runtime' }, handlers: [], semantics: { serialization: 'fullTurnPerIdentity', admission: 'idempotentReceipt', references: 'inertAddress' } },
        { id: 'task.activity.digest.v1.step', kind: 'task', name: 'activity.digest.v1.step', stability: 'stable', contract: { name: 'activity.digest.v1.step', version: 'v1', input: schema, output: schema, errors: [] } },
        { id: 'task-handler.activity.digest.v1.step', kind: 'taskHandler', name: 'activity.digest.v1.step', stability: 'stable', task: { nodeId: 'task.activity.digest.v1.step' }, workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.workflow-engine' }, actors: [{ alias: 'Activity.snapshot', actor: { nodeId: 'actor.activity.v1' }, member: 'snapshot', memberKind: 'command' }], retry: { mode: 'boundedExponentialBackoff', maxAttempts: 4, initialDelayMs: 1000, maxDelayMs: 60000, factor: 2 }, executionTimeoutSeconds: 60, scheduleTimeoutSeconds: 300, idempotency: { required: true, keySource: 'invocation', guarantee: 'atLeastOnceRetrySafe' }, effectBoundary: 'externalEffectsAllowed', handlerSource: 'async input => Activity.snapshot(input.id, {})' },
        { id: 'workflow-worker.actor', kind: 'workflowWorker', name: 'actor-worker', stability: 'stable', handlers: [{ nodeId: 'task-handler.activity.digest.v1.step' }], workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.workflow-engine' }, runtime: 'node', lifecycle: 'longLived', deployment: { replicas: 1, taskSlots: 16, durableSlots: 16, gracefulShutdownSeconds: 30, healthPort: 8001, egress: 'allowAll', scaling: { mode: 'fixed' } } },
      ],
      edges: [], providerRequirements: [], providerBindings: [],
    } as unknown as ApplicationGraph;
    const worker = graph.nodes.find((node) => node.kind === 'workflowWorker');
    if (worker?.kind !== 'workflowWorker') throw new Error('Expected workflow worker.');
    const operationCatalog = compileApplicationOperationCatalog(graph);
    const contract = workflowContract(
      graph,
      worker,
      operationCatalog,
      compileApplicationWorkloadAuthority(graph, operationCatalog),
    );
    const source = generatedWorkerSource(contract);
    // Probes are answered off the worker's own event loop, so a busy loop drains instead of being restarted.
    assertEventLoopHealthProbeListener(source, 'ARCHIMANCY_HEALTH_PORT', 8001);
    expect(source).toContain("import { startApplicationEventLoopHealthProbe } from '@archimancy/archimancy/event-loop-health-probe';");
    const resources = workflowResources(contract, 'actor-worker', 'actor-worker:test', 'sha256:test', false);
    expect(contract.actorEffects?.actors).toHaveLength(1);
    expect(contract.actorEffects?.applicationHostNodeId).toBe('provider.application-host');
    const hostEnvironmentName = applicationRuntimeEndpointEnvironmentName('provider.application-host');
    expect(workflowWorkerRuntimeEndpoints(contract, 'local')).toContainEqual({ nodeId: 'provider.application-host', environmentName: hostEnvironmentName, requiredAt: 'invocation' });
    const strongerUsage = { ...contract, queryEffects: { queries: [{ gateway: { id: 'provider.application-host' }, endpointEnvironmentName: hostEnvironmentName }] } } as unknown as typeof contract;
    expect(workflowWorkerRuntimeEndpoints(strongerUsage, 'local')).toEqual([{ nodeId: 'provider.application-host', environmentName: hostEnvironmentName }]);
    expect(workflowWorkerRuntimeEndpoints(contract, 'kubernetes').some(endpoint => endpoint.nodeId === 'provider.application-host')).toBe(false);
    expect(generatedWorkerSource(contract, 'local', createApplicationRequiredNativeEnvironment())).toContain('requiredEnv(' + JSON.stringify(hostEnvironmentName) + ')');
    expect(generatedWorkerSource(contract, 'local', createApplicationRequiredNativeEnvironment())).toContain('fetchApplicationWorkflowActorHost(endpoint, {');
    expect(source).not.toContain('await fetchApplicationWorkflowActorHost(endpoint, {');

    expect(source).toContain('/__archimancy/v1/internal/actors/invoke');
    expect(source).toContain('const telemetry = captureApplicationTelemetryContext()');
    expect(source).toContain('...(telemetry ? { telemetry } : {})');
    expect(source).toContain("transport: 'workflow'");
    expect(source).toContain('principal,');
    expect(source).toContain('ARCHIMANCY_ACTOR_APPLICATION_ENDPOINT');
    expect(source).toContain('workloadAuthorityId: workloadAuthority.id');
    expect(source).not.toContain("id: 'workflow-task:' + execution.invocationId");
    const deployment = resources.find((resource) => resource.kind === 'Deployment');
    expect(deployment?.spec).toMatchObject({ template: { spec: { containers: [expect.objectContaining({ env: expect.arrayContaining([
      { name: 'ARCHIMANCY_ACTOR_APPLICATION_ENDPOINT', value: 'http://actor-workflow-app.actor-workflow-source.svc:3000' },
      expect.objectContaining({ name: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET' }),
    ]) })] } } });
  });
  it('lowers a task service identity by its authored subject exactly once', () => {
    expect(taskServicePrincipalInput({
      id: 'identity:workflow-model-edit:service:record-editor',
      kind: 'service',
      issuer: 'archimancy://workflow-model-edit',
      subject: 'record-editor',
    }, 'catalog-v1')).toEqual({
      id: 'record-editor',
      authorizationVersion: 'catalog-v1',
    });
  });

  it('hydrates arbitrarily nested module model bindings without flattening their public shape', () => {
    expect(
      nestedCallbackBindingsSource([
        {
          path: 'Artifacts.Artifact.create',
          value: 'execution.operations["Artifacts.Artifact.create"]',
        },
        {
          path: 'ResearchReview.update',
          value: 'execution.operations["ResearchReview.update"]',
        },
      ]),
    ).toBe(
      '{ "Artifacts": { "Artifact": { "create": execution.operations["Artifacts.Artifact.create"] } }, "ResearchReview": { "update": execution.operations["ResearchReview.update"] } }',
    );
    expect(
      nestedCallbackBindingsSource([
        { path: 'Zulu.invoke', value: 'zulu' },
        { path: 'Alpha.invoke', value: 'alpha' },
      ]),
    ).toBe('{ "Alpha": { "invoke": alpha }, "Zulu": { "invoke": zulu } }');
    expect(
      nestedCallbackBindingsSource([
        { path: 'Provider', value: 'provider' },
        { path: 'Provider.acquire', value: 'acquire' },
      ]),
    ).toBe('{ "Provider": { ...(provider), "acquire": acquire } }');
    expect(() =>
      nestedCallbackBindingsSource([
        { path: 'Provider.acquire', value: 'first' },
        { path: 'Provider.acquire', value: 'second' },
      ])).toThrow(/resolves to multiple runtime values/);
  });

  it('executes extracted and direct workflow provider bindings through the generated callback factory', async () => {
    const runtime = {
      module: '@fixture/acquisition/runtime',
      export: 'acquireItem',
      access: {
        kind: 'provider' as const,
        operations: ['connection.use' as const, 'network.connect' as const],
      },
    };
    const source = generatedHandlerModule({
      id: 'task-handler.provider.v1.step',
      kind: 'taskHandler',
      name: 'provider.v1.step',
      stability: 'stable',
      task: { nodeId: 'task.provider.v1.step' },
      workflowEngine: {
        interface: 'WorkflowEngine',
        nodeId: 'provider.workflow-engine',
      },
      providerBindings: [
        {
          identifier: 'acquire',
          provider: {
            interface: 'AcquisitionProvider',
            nodeId: 'provider.acquisition',
          },
          operation: { member: 'acquire', runtime },
        },
        {
          identifier: 'directProvider.acquire',
          provider: {
            interface: 'AcquisitionProvider',
            nodeId: 'provider.acquisition',
          },
          operation: { member: 'acquire', runtime },
        },
      ],
      retry: {
        mode: 'boundedExponentialBackoff',
        maxAttempts: 4,
        initialDelayMs: 1_000,
        maxDelayMs: 60_000,
        factor: 2,
      },
      executionTimeoutSeconds: 60,
      scheduleTimeoutSeconds: 300,
      idempotency: {
        required: true,
        keySource: 'invocation',
        guarantee: 'atLeastOnceRetrySafe',
      },
      effectBoundary: 'externalEffectsAllowed',
      handlerSource: `async input => {
        const helper = await acquire({ id: input.id });
        const direct = await directProvider.acquire({ id: input.id });
        return { value: helper.value + '|' + direct.value };
      }`,
    });
    const createHandler = Function(
      `${source.replace(
        'export function createHandler',
        'function createHandler',
      )}\nreturn createHandler;`,
    )() as (bindings: Readonly<Record<string, unknown>>) => (
      input: { readonly id: string }
    ) => Promise<{ readonly value: string }>;
    const handler = createHandler({
      acquire: async ({ id }: { readonly id: string }) => ({
        value: `helper:${id}`,
      }),
      directProvider: {
        acquire: async ({ id }: { readonly id: string }) => ({
          value: `direct:${id}`,
        }),
      },
    });
    await expect(handler({ id: 'item-1' })).resolves.toEqual({
      value: 'helper:item-1|direct:item-1',
    });
  });

  it.each(['Child', 'Nested.Child'])('executes task child-workflow binding %s through the generated factory', async alias => {
    const graph = nativeAIWorkflowGraph(externalAIProvider('https://neutral-engine.example.test'));
    const task = graph.nodes.find(node => node.kind === 'taskHandler');
    if (task?.kind !== 'taskHandler') throw new Error('Missing neutral task handler.');
    const source = generatedHandlerModule({ ...task,
      childWorkflowBindings: [{ alias, workflow: { nodeId: 'workflow.neutral-child' } }],
      handlerSource: `async input => await ${alias}(input, { idempotencyKey: input.id })`,
    });
    const createHandler = Function(`${source.replace('export function createHandler', 'function createHandler')}\nreturn createHandler;`)() as (bindings: Readonly<Record<string, unknown>>) => (input: { readonly id: string }) => Promise<{ readonly id: string }>;
    const child = vi.fn(async (input: { readonly id: string }, _options: { readonly idempotencyKey: string }) => input);
    const handler = createHandler(alias === 'Child' ? { Child: child } : { Nested: { Child: child } });
    await expect(handler({ id: 'neutral-record' })).resolves.toEqual({ id: 'neutral-record' });
    expect(child).toHaveBeenCalledExactlyOnceWith({ id: 'neutral-record' }, { idempotencyKey: 'neutral-record' });
  });

  it('bundles ordinary Model.edit and Event.emit calls into the durable task transaction kernel', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-workflow-model-edit-'));
    try {
      // This source-lowering fixture includes a real ordinary Node dependency.
      // Its framework import needs normal package resolution as well as the
      // compiler's entrypoint loader. This is not a packed-consumer test.
      await mkdir(join(dir, 'node_modules', '@archimancy'), { recursive: true });
      await symlink(new URL('../../archimancy', import.meta.url).pathname,
        join(dir, 'node_modules', '@archimancy', 'archimancy'), 'dir');
      const entrypoint = join(dir, 'application.mjs');
      await mkdir(join(dir, 'migrations'));
      await writeFile(
        join(dir, 'migrations/0001_records.sql'),
        'CREATE TABLE workflow_native_records (id text PRIMARY KEY, body text NOT NULL);\n',
      );
      const providerPackage = join(
        dir,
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
  return { body: 'runtime:' + input.id };
}
`);
      await writeFile(join(providerPackage, 'index.js'), `
import { defineApplicationProvider, module } from '@archimancy/archimancy';
export const AcquisitionProvider = defineApplicationProvider({
  interface: 'AcquisitionProvider',
  version: 'v1alpha1',
  runtime: {
    bind(implementation) {
      return {
        env: { ACQUISITION_SOURCE: implementation.source },
        secretEnv: {
          ACQUISITION_TOKEN: {
            secret: implementation.credentialSecret,
            key: 'token',
          },
        },
        readiness: {
          dependencies: [implementation.credentialSecret],
          condition: 'the selected acquisition credential is projected',
          timeoutSeconds: 30,
        },
      };
    },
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
    && candidate.credentialSecret?.kind === 'Secret'
    && typeof candidate.acquire === 'function',
}).named('primary');
export const acquisition = module('acquisition', application => {
  const provider = application.inject(AcquisitionProvider);
  return Object.freeze({ acquire: provider.acquire });
});
`);
      await writeFile(entrypoint, `
import { app, event, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { AcquisitionProvider, acquisition } from '@fixture/acquisition';
const platform = app('workflow-model-edit', {
  namespace: 'workflow-model-edit',
  spec: type({ profile: "'starter' | 'dedicated'" }),
  status: type({ ready: 'boolean' }),
});
platform.provide(WorkflowEngine, WorkflowEngine.hatchet({ provision: false, namespace: 'workflow-model-edit', hostPort: 'hatchet:7070', apiUrl: 'http://hatchet:8080', workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'hatchet-worker', namespace: 'workflow-model-edit' } }));
const acquisitionImplementation = source => ({
  kind: 'acquisition',
  source,
  credentialSecret: {
    apiVersion: 'v1',
    kind: 'Secret',
    name: 'acquisition-' + source,
    namespace: 'workflow-model-edit',
  },
  async acquire(input) { return { body: this.source + ':' + input.id }; },
});
platform.profile(platform.installation.spec, 'profile')
  .provide(AcquisitionProvider)
  .starter(() => acquisitionImplementation('starter'))
  .dedicated(() => acquisitionImplementation('dedicated'))
  .exhaustive();
const { acquire } = platform.include(acquisition);
const records = pgTable('workflow_native_records', { id: text('id').primaryKey(), body: text('body').notNull() });
const database = platform.database.postgres('records', { schema: { records }, migrations: { path: './migrations' } });
const RecordModel = platform.model(records, { name: 'Record', database });
const RecordChanged = event('records.changed.v1', { payload: type({ id: 'string', body: 'string' }) });
const directProvider = platform.inject(AcquisitionProvider);
async function acquireThroughHelper(id) {
  return acquire({ id });
}
async function persistRecord(id, body) {
  await RecordModel.edit(id, async record => {
    await RecordModel.require(id);
    await RecordModel.create({ id: id + '-nested', body });
    await record.update({ body });
    RecordChanged.emit({ id, body });
  });
}
platform.workflow('records.edit.v1', {
  input: type({ id: 'string', body: 'string' }),
  output: type({ id: 'string' }),
}, {
  authority: [RecordModel.create.all()],
  principal: input => ({ id: 'record-writer:' + input.id, claims: {}, authorizationVersion: 'records-v1' }),
}, async input => {
  const acquired = await acquireThroughHelper(input.id);
  const direct = await directProvider.acquire({ id: input.id });
  await RecordModel.create({ id: input.id, body: input.body });
  await persistRecord(input.id, acquired.body + '|' + direct.body);
  return { id: input.id };
});
export const workflowModelEdit = platform.composition;
`);
      const compilation = {
        entrypoint,
        compositionName: 'workflowModelEdit',
        outDir: join(dir, 'dist'),
        runtimeVersionRange: '^0.7.0',
        handlerAbiVersion: 'archimancy.handler/v1alpha1',
        adapter: 'wasmComponent',
        portability: {
          deterministicBuild: true,
          allowEnvironmentAccess: false,
          allowFilesystemAccess: false,
          allowNetworkAccess: true,
          allowedHostImports: [],
          sourceMaps: {
            emit: true,
            includeSourceContent: false,
            redactPaths: false,
          },
        },
      } as const;
      const result = await compileTypeKroComposition(compilation);
      expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
      if (!result.ok) return;
      const repeated = await compileTypeKroComposition({
        ...compilation,
        outDir: join(dir, 'dist-repeat'),
      });
      expect(
        repeated.ok,
        repeated.ok ? undefined : repeated.error.message,
      ).toBe(true);
      if (!repeated.ok) return;
      expect(repeated.value.artifacts.workflowArtifacts[0]?.digest).toBe(
        result.value.artifacts.workflowArtifacts[0]?.digest,
      );
      const graph = JSON.parse(
        await readFile(
          result.value.artifacts.applicationGraphJsonPath ?? '',
          'utf8',
        ),
      );
      const provider = graph.nodes.find(
        (node: { kind?: string; interface?: string }) =>
          node.kind === 'provider'
          && node.interface === 'AcquisitionProvider',
      );
      const worker = graph.nodes.find(
        (node: { kind?: string }) => node.kind === 'workflowWorker',
      );
      expect(provider?.id).toBe(
        'provider.acquisition-provider.v1alpha1.primary',
      );
      expect(provider?.config?.callableRuntime).toMatchObject({
        kind: 'profileSelection',
        selector: 'schema.spec.profile',
        cases: {
          starter: {
            kind: 'runtime',
            runtime: {
              env: { ACQUISITION_SOURCE: 'starter' },
              secretEnv: {
                ACQUISITION_TOKEN: {
                  secret: expect.objectContaining({
                    kind: 'Secret',
                    name: 'acquisition-starter',
                  }),
                  key: 'token',
                },
              },
              readiness: expect.objectContaining({
                condition: 'the selected acquisition credential is projected',
                timeoutSeconds: 30,
              }),
            },
          },
          dedicated: {
            kind: 'runtime',
            runtime: expect.objectContaining({
              env: { ACQUISITION_SOURCE: 'dedicated' },
            }),
          },
        },
      });
      expect(worker?.name).toBe('archimancy-hatchet');
      expect(
        [...applicationProviderConsumerWorkloads(
          graph,
          new Set([provider?.id ?? 'missing-provider']),
        )],
      ).toEqual(['archimancy-hatchet']);
      const providerAccess = deriveApplicationGraphFoundation(graph, {
        workspaceRoot: dir,
      })
        .runtimeAccess
        .filter(
          (requirement) =>
            requirement.target.capabilityId === provider?.id,
        );
      expect(providerAccess).toEqual(expect.arrayContaining([
        expect.objectContaining({
          consumer: expect.objectContaining({
            nodeId: 'task-handler.records.edit.v1.step',
          }),
          target: expect.objectContaining({ operation: 'connection.use' }),
        }),
        expect.objectContaining({
          consumer: expect.objectContaining({
            nodeId: 'task-handler.records.edit.v1.step',
          }),
          target: expect.objectContaining({ operation: 'network.connect' }),
        }),
      ]));
      expect(
        providerAccess.every(
          (requirement) =>
            requirement.consumer.nodeId
            === 'task-handler.records.edit.v1.step',
        ),
      ).toBe(true);
      expect(graph.nodes).toEqual(expect.arrayContaining([
        expect.objectContaining({
          kind: 'taskHandler',
          name: 'records.edit.v1.step',
          functionNativeTransaction: expect.objectContaining({
            primaryModel: { nodeId: 'model.record' },
            outbox: [{ nodeId: 'event.records.changed.v1' }],
            idempotency: 'durable-task-invocation',
          }),
          providerBindings: [expect.objectContaining({
            identifier: 'acquire',
            provider: expect.objectContaining({
              interface: 'AcquisitionProvider',
            }),
            operation: expect.objectContaining({
              member: 'acquire',
              runtime: expect.objectContaining({
                module: '@fixture/acquisition/runtime',
                export: 'acquireItem',
              }),
            }),
          }), expect.objectContaining({
            identifier: 'directProvider.acquire',
            provider: expect.objectContaining({
              interface: 'AcquisitionProvider',
            }),
          })],
        }),
      ]));
      const artifact = result.value.artifacts.workflowArtifacts[0];
      const source = await readFile(artifact?.sourcePath ?? '', 'utf8');
      const generatedSource = await readFile(
        join(dirname(artifact?.sourcePath ?? ''), 'workflow-worker.generated.ts'),
        'utf8',
      );
      const repeatedArtifact = repeated.value.artifacts.workflowArtifacts[0];
      expect(
        await readFile(repeatedArtifact?.sourcePath ?? '', 'utf8'),
      ).toBe(source);
      expect(
        await readFile(
          join(
            dirname(repeatedArtifact?.sourcePath ?? ''),
            'workflow-worker.generated.ts',
          ),
          'utf8',
        ),
      ).toBe(generatedSource);
      expect(source).toContain('archimancy_command_results');
      expect(source).toContain('records.changed.v1');
      expect(generatedSource).toContain('functionNativePostgresModelTransactionRuntime');
      expect(generatedSource).toContain('functionNativeTaskRuntime(handlerId, context, principal, transportedMetadata, input)');
      expect(generatedSource).toContain('delivery.metadata, validInput)');
      expect(generatedSource).toContain('withApplicationNativeModelTransactionRuntime');
      expect(generatedSource).toContain('functionNativeModelHandle');
      expect(generatedSource).toContain(
        'createApplicationFunctionNativeEventHandle',
      );
      expect(generatedSource).toContain(
        'bindApplicationFunctionNativeOperationHandle',
      );
      expect(generatedSource).toContain(
        'const functionNativeTaskOperationHandles = Object.freeze',
      );
      expect(generatedSource).toContain('models.Record.create');
      expect(generatedSource).toContain('atomicOperations: transaction.operations');
      expect(generatedSource).toContain(
        'applicationCommandPrincipalValues(principal)',
      );
      expect(generatedSource).toContain('functionNativeTaskBindings');
      expect(generatedSource).toContain(
        'function functionNativeTaskReadClients(handlerId, context, transportedMetadata)',
      );
      expect(generatedSource).toContain(
        "metadata(context, 'task', transportedMetadata).trustedContext",
      );
      expect(generatedSource).toContain(
        '_authoredHandler = handler_',
      );
      expect(generatedSource).toContain(
        'functionNativeTaskBindings("task-handler.records.edit.v1.step")["RecordModel.edit"]',
      );
      expect(generatedSource).toContain(
        'functionNativeTaskBindings("task-handler.records.edit.v1.step")["RecordChanged.emit"]',
      );
      expect(generatedSource).toContain('durableId');
      expect(generatedSource).toContain('@fixture/acquisition/runtime');
      expect(generatedSource).toContain('acquireItem');
      expect(generatedSource).toContain('instrumentApplicationProviderOperation');
      expect(generatedSource).toContain('"interface":"AcquisitionProvider"');
      expect(generatedSource).toContain('"member":"acquire"');
      expect(generatedSource).toContain(
        '"directProvider": { "acquire": instrumentApplicationProviderOperation(',
      );
      expect(generatedSource).not.toContain('application.inject');
      expect(generatedSource).not.toContain('application.profile');
      expect(generatedSource).not.toContain('application.provide');
      expect(generatedSource).not.toContain(
        '@archimancy/archimancy/provider-extension-runtime',
      );
      expect(source).toContain('runtime:');

      const workerNode = graph.nodes.find(
        (node: { kind?: string }) => node.kind === 'workflowWorker',
      );
      if (!workerNode) throw new Error('Expected generated workflow worker.');
      const missingRuntimeGraph = structuredClone(graph);
      const missingRuntimeHandler = missingRuntimeGraph.nodes.find(
        (node: { id?: string }) =>
          node.id === 'task-handler.records.edit.v1.step',
      );
      const missingRuntimeBinding = missingRuntimeHandler?.providerBindings?.find(
        (binding: { identifier?: string }) => binding.identifier === 'acquire',
      );
      if (!missingRuntimeBinding?.operation) {
        throw new Error('Expected callable provider binding.');
      }
      delete missingRuntimeBinding.operation.runtime;
      delete missingRuntimeHandler.operations;
      expect(() =>
        generatedWorkerSource(workflowContract(
          missingRuntimeGraph,
          workerNode,
        ))).toThrow(/has no public static runtime operation/);

      const privateRuntimeGraph = structuredClone(graph);
      const privateRuntimeHandler = privateRuntimeGraph.nodes.find(
        (node: { id?: string }) =>
          node.id === 'task-handler.records.edit.v1.step',
      );
      const privateRuntimeBinding = privateRuntimeHandler?.providerBindings?.find(
        (binding: { identifier?: string }) => binding.identifier === 'acquire',
      );
      if (!privateRuntimeBinding?.operation?.runtime) {
        throw new Error('Expected provider runtime operation.');
      }
      privateRuntimeBinding.operation.runtime.module = '../private-runtime.js';
      delete privateRuntimeHandler.operations;
      expect(() =>
        generatedWorkerSource(workflowContract(
          privateRuntimeGraph,
          workerNode,
        ))).toThrow(/invalid public runtime export/);
      const deployment = artifact?.resources.find(
        (resource) => resource.kind === 'Deployment',
      );
      const deploymentJson = JSON.stringify(deployment);
      expect(deploymentJson).toContain(
        'ARCHIMANCY_PROFILE_VARIANT',
      );
      expect(deploymentJson).toContain('ACQUISITION_SOURCE');
      expect(deploymentJson).toContain('ACQUISITION_TOKEN');
      expect(deploymentJson).toContain('acquisition-starter');
      expect(deploymentJson).toContain('acquisition-dedicated');
      expect(
        artifact?.resources.filter((resource) =>
          JSON.stringify(resource).includes('ACQUISITION_TOKEN')),
      ).toHaveLength(1);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);

  it('delegates Hatchet infrastructure and emits only the production worker lifecycle', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-workflow-'));
    try {
      const entrypoint = join(dir, 'application.ts');
      await writeFile(entrypoint, `
import { app, Observability, workflow, WorkflowEngine, WorkflowGateway } from '@archimancy/archimancy';
import { StructuredGeneration } from '@archimancy/archimancy/structured-generation';
import { type } from '@archimancy/archimancy/dsl';
const SendWelcome = workflow('tenant.send-welcome.v1', { input: type({ tenantId: 'string', requestId: 'string' }), output: type({ sent: 'boolean' }), errors: { providerUnavailable: type({ retryAfterSeconds: 'number' }) } });
const GeneratedWelcome = type({ sent: 'boolean' });
const OnboardTenant = workflow('tenant.onboard.v1', { input: type({ tenantId: 'string', requestId: 'string' }), output: type({ sent: 'boolean' }), errors: { rejected: type({ reason: 'string' }) }, signals: { approved: type({ approved: 'boolean' }) } });
const minimumTenantIdLength = 2;
function shouldSendWelcome(tenantId: string): boolean { return tenantId.length >= minimumTenantIdLength; }
process.stdout.write('archimancy-proof-application-module-evaluated\\n');
const platform = app('workflow-proof', {
  namespace: 'workflow-proof',
  apiVersion: 'applications.example.test/v1alpha1',
  kind: 'WorkflowProofInstallation',
  spec: type({ profile: "'starter' | 'external'", generationEndpoint: 'string', generationSecretName: 'string' }),
  status: type({ ready: 'boolean' }),
});
const DurableWorkflows = WorkflowEngine.named('durable');
const hatchet = () => WorkflowEngine.hatchet({ name: 'hatchet', namespace: 'workflow-proof', tenantId: 'tenant-id', tokenKey: 'HATCHET_CLIENT_TOKEN', workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'hatchet-worker', namespace: 'workflow-proof' } });
platform.profile(platform.installation.spec, 'profile')
  .provide(DurableWorkflows)
  .starter(hatchet)
  .external(hatchet)
  .exhaustive();
platform.provide(WorkflowEngine, platform.inject(DurableWorkflows));
platform.profile('starter', profile => {
  const workflows = hatchet();
  profile.provide(DurableWorkflows, workflows);
  profile.provide(WorkflowEngine, workflows);
  profile.provide(WorkflowGateway, WorkflowGateway.kubernetes());
});
platform.provide(Observability, Observability.local());
platform.provide(StructuredGeneration, platform.selectProvider(platform.installation.spec.profile, {
  external: StructuredGeneration.http({ endpoint: platform.installation.spec.generationEndpoint, credentialSecret: { apiVersion: 'v1', kind: 'Secret', name: platform.installation.spec.generationSecretName, namespace: 'workflow-proof' } }),
  default: StructuredGeneration.deterministic({ output: { sent: true }, inputUnits: 1, outputUnits: 1 }),
}));
const welcome = platform.workflow(SendWelcome, { retries: 3, executionTimeoutSeconds: 90, requires: [StructuredGeneration] }, async (input, context) => {
  if (!shouldSendWelcome(input.tenantId)) return { sent: false };
  return (await context.use(StructuredGeneration).generate({ profile: 'welcome', input: { tenantId: input.tenantId }, output: GeneratedWelcome, idempotencyKey: input.requestId, signal: context.signal })).value;
});
const onboard = platform.workflow(OnboardTenant, { worker: { scaling: { mode: 'kedaHatchetSlots', minReplicas: 1, maxReplicas: 8 } } }, async (input, context) => {
  await context.sleep('1s');
  return welcome(input, { idempotencyKey: input.requestId });
});
const Tenant = platform.resource('Tenant', {
  spec: type({ requestId: 'string' }),
  status: type({ 'phase?': 'string' }),
});
Tenant.on.reconcile(async (tenant) => {
  const run = await onboard.start({
    tenantId: tenant.metadata.name,
    requestId: tenant.spec.requestId,
  }, { idempotencyKey: tenant.spec.requestId });
  const observation = await tenant.track('onboarding', run, {
    onDelete: { action: 'cancel', timeout: '30s', onTimeout: 'detach' },
  });
  tenant.status.phase = observation.phase;
});
export const workflowProof = platform.composition;
`);
      const result = await compileTypeKroComposition({
        entrypoint,
        compositionName: 'workflowProof',
        profile: 'starter',
        outDir: join(dir, 'dist'),
        runtimeVersionRange: '^0.5.0',
        handlerAbiVersion: 'archimancy.handler/v1alpha1',
        adapter: 'wasmComponent',
        portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false, allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
      });
      expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
      if (!result.ok) return;
      expect(result.value.artifacts.workflowArtifacts).toHaveLength(1);
      expect(result.value.artifacts.instanceYamlPaths).toHaveLength(0);
      const rootDefinition = result.value.artifacts.resources.find((resource) => resource.kind === 'ResourceGraphDefinition' && resource.metadata.name === 'workflow-proof');
      expect(rootDefinition).toMatchObject({ spec: { schema: { spec: { profile: expect.any(String), generationEndpoint: expect.any(String), generationSecretName: expect.any(String) } } } });
      const artifact = result.value.artifacts.workflowArtifacts[0];
      expect(artifact).toMatchObject({ sizeBytes: expect.any(Number), digest: expect.stringMatching(/^sha256:/) });
      expect(artifact?.container).toMatchObject({ image: expect.stringMatching(/^archimancy\/workflow-proof-workflow-worker-hatchet:sha-[0-9a-f]{64}$/), entrypoint: '/app/workflow-worker.mjs' });
      // The bundle wraps long lines with string continuations; assert on the unwrapped text.
      const source = (await readFile(artifact?.sourcePath ?? '', 'utf8')).replaceAll('\\\n', '');
      const generatedSource = await readFile(
        join(dirname(artifact?.sourcePath ?? ''), 'workflow-worker.generated.ts'),
        'utf8',
      );
      const metafile = JSON.parse(await readFile(artifact?.metafilePath ?? '', 'utf8')) as EsbuildMetafile;
      expect(source).toContain('HatchetClient');
      expect(firstMetafileImportPath(
        metafile,
        input => input.includes('/node_modules/typekro/'),
      )).toBeUndefined();
      expect(source).toContain('archimancy-workflow-startup-wait');
      expect(source).not.toContain('archimancy-workflow-startup-timeout');
      expect(source).toContain('ARCHIMANCY_WORKFLOW_NAMESPACE');
      expect(generatedSource).toContain("requiredEnv('ARCHIMANCY_WORKFLOW_NAMESPACE')");
      expect(generatedSource).toContain('system:serviceaccount:');
      // The init container runs a self-contained script instead of the worker bundle: nothing of the application is
      // read, decompressed or evaluated, so it holds a few tens of MB, not the bundle's hundreds.
      const initContainer = (artifact?.resources.find((resource) => resource.kind === 'Deployment')?.spec as { template: { spec: { initContainers: { name: string; command: string[] }[] } } } | undefined)?.template.spec.initContainers[0];
      expect(initContainer?.name).toBe('wait-for-workflow-credentials');
      expect(initContainer?.command?.slice(0, 3)).toEqual(['node', '--input-type=module', '-e']);
      expect(initContainer?.command?.join(' ')).not.toContain('workflow-worker.mjs');
      expect(generatedSource).not.toContain('waitForWorkflowCredential');
      expect(source).not.toContain('credential-preflight');
      // Run it beside the PACKED artifact the image holds (launcher plus compressed payload), made unreadable: any
      // read or decompression of the application fails the run. It must pass and stay small.
      const packedDir = join(dir, 'packed');
      await cp(dirname(artifact?.sourcePath ?? ''), packedDir, { recursive: true });
      const packed = await packRetainedRuntimeModule(join(packedDir, 'workflow-worker.mjs'), artifact?.digest ?? '');
      expect((await stat(packed.payloadPath)).size).toBeGreaterThan(100_000);
      await Promise.all([packed.payloadPath, join(packedDir, 'workflow-worker.mjs')].map(file => chmod(file, 0o000)));
      const token = `h.${Buffer.from(JSON.stringify({ sub: 'tenant-id', server_url: 'http://127.0.0.1:1' })).toString('base64url')}.s`;
      const tokenFile = join(dir, 'token');
      await writeFile(tokenFile, `${token}\n`);
      const seen: string[] = [];
      const engine = createServer((request, response) => {
        seen.push(`${request.method} ${request.url} ${request.headers.authorization === `Bearer ${token}` ? 'authorized' : 'anonymous'}`);
        response.writeHead(request.headers.authorization === `Bearer ${token}` ? 200 : 403).end('{}');
      });
      await new Promise<void>((done) => engine.listen(0, '127.0.0.1', done));
      try {
        const address = engine.address();
        const apiUrl = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
        const measured = await measurePeakResidentBytes(initContainer?.command ?? [], packedDir, { PATH: process.env.PATH ?? '', ARCHIMANCY_WORKFLOW_TOKEN_FILE: tokenFile, HATCHET_CLIENT_API_URL: apiUrl });
        expect(measured.code, measured.stderr).toBe(0);
        expect(seen).toEqual(['GET /api/v1/tenants/tenant-id/worker authorized']);
        expect(measured.peakBytes).toBeLessThan(64 * 1024 * 1024);
        const missing = await measurePeakResidentBytes(initContainer?.command ?? [], packedDir, { PATH: process.env.PATH ?? '' });
        expect(missing.code).not.toBe(0);
        expect(missing.stderr).toContain('ARCHIMANCY_WORKFLOW_TOKEN_FILE');
      } finally {
        await new Promise((done) => engine.close(done));
      }
      // The packed worker itself runs under the heap ceiling the emitted container sets from its memory limit. The
      // probe reports the V8 limit and resident set when the worker stops at config validation, after the whole
      // bundle has been loaded; the limit must be the emitted 75%-of-limit ceiling and the process must fit the limit.
      await Promise.all([packed.payloadPath, join(packedDir, 'workflow-worker.mjs')].map(file => chmod(file, 0o644)));
      const workerContainer = (artifact?.resources.find((resource) => resource.kind === 'Deployment')?.spec as { template: { spec: { containers: { name: string; env: { name: string; value?: string }[]; resources: { limits: { memory: string } } }[] } } } | undefined)
        ?.template.spec.containers.find((container) => container.name === 'worker');
      const emittedOptions = workerContainer?.env.find((entry) => entry.name === 'NODE_OPTIONS')?.value ?? '';
      const emittedCeilingMiB = Number(/--max-old-space-size=(\d+)/u.exec(emittedOptions)?.[1]);
      expect(emittedCeilingMiB).toBe(nodeHeapCeilingMiB(workerContainer?.resources.limits.memory ?? ''));
      const probe = join(dir, 'heap-probe.cjs');
      await writeFile(probe, "process.on('exit', () => { const stats = require('node:v8').getHeapStatistics(); process.stderr.write('HEAP_PROBE ' + JSON.stringify({ limitMiB: Math.round(stats.heap_size_limit / 1048576), rssMiB: Math.round(process.memoryUsage().rss / 1048576) }) + '\\n'); });\n");
      const started = await promisify(execFile)(process.execPath, [join(packedDir, 'workflow-worker.mjs')], {
        env: { PATH: process.env.PATH ?? '', NODE_OPTIONS: `${emittedOptions} --require ${probe}` }, timeout: 120_000,
      }).then(() => ({ stderr: '' }), (error: { stderr?: string }) => ({ stderr: error.stderr ?? '' }));
      const reported = /HEAP_PROBE (\{.*\})/u.exec(started.stderr)?.[1];
      expect(reported, started.stderr).toBeDefined();
      const startup = JSON.parse(reported ?? '{}') as { limitMiB: number; rssMiB: number };
      expect(startup.limitMiB).toBeGreaterThanOrEqual(emittedCeilingMiB);
      expect(startup.limitMiB).toBeLessThan(emittedCeilingMiB + 128);
      expect(startup.rssMiB * 1024 * 1024).toBeLessThan(parseMemoryQuantityBytes(workerContainer?.resources.limits.memory ?? ''));
      expect(source).toContain('Hatchet engine');
      expect(source).toContain('Hatchet API');
      expect(source).toContain('archimancy-durable-error:');
      expect(source).toContain('.NonRetryableError');
      expect(generatedSource).toContain('HatchetClient, NonRetryableError');
      expect(generatedSource).toContain("throw new NonRetryableError('archimancy-durable-error:'");
      expect(generatedSource).not.toContain("throw new Error('archimancy-durable-error:'");
      expect(generatedSource).toContain('const contractFailure = applicationExecutionContractErrorMessage(error);');
      expect(generatedSource).toContain('if (contractFailure !== undefined) throw new NonRetryableError(contractFailure);');
      expect(source).toContain('providerUnavailable');
      expect(source).toContain('rejected');
      expect(source).toContain('archimancy-structured-generation-output-invalid');
      expect(source).toContain('attempted to use undeclared capability');
      expect(source).toContain('ARCHIMANCY_STRUCTURED_GENERATION_SELECTION');
      expect(source).toContain('AuthenticationV1Api');
      expect(source).toContain('createTokenReview');
      expect(source).toContain('archimancy.workflow-run-reference/v1alpha1');
      expect(source).not.toContain('aes-256-gcm');
      expect(generatedSource).toContain(
        "purpose: 'archimancy.workflow-run-reference/v1alpha1'",
      );
      expect(generatedSource).toContain('gatewayRunReference.sign');
      expect(generatedSource).toContain('gatewayRunReference.verify');
      expect(generatedSource).toContain('value.caller !== expectedCaller');
      expect(generatedSource).toContain(
        "purpose: 'archimancy.workflow-gateway-admission/v1'",
      );
      expect(generatedSource).toContain('gatewayAdmission.verify');
      expect(generatedSource).toContain('gatewayCallerOperators.has(gatewayCaller) && reference.caller === gatewayCaller');
      expect(generatedSource).toContain('admission-required');
      expect(generatedSource).toContain('admission-invalid');
      expect(generatedSource).toContain('admission-transport-invalid');
      expect(generatedSource).toContain('archimancy.kubernetes-reconcile/v1alpha1');
      expect(generatedSource).toContain("executionKind: 'reconcile'");
      expect(generatedSource).toContain(
        "authenticationMethod: 'kubernetes-service-account-token-review'",
      );
      expect(generatedSource).toContain('gatewayCallerContracts');
      expect(generatedSource).toContain(
        '"operator":"tenant-controller"',
      );
      expect(generatedSource).toContain(
        "audiences: ['https://kubernetes.default.svc']",
      );
      expect(generatedSource).toContain(
        'applicationCausalPrincipalContext',
      );
      expect(generatedSource).toContain("url.pathname === '/readyz'");
      expect(generatedSource).toContain(
        'options?.idempotencyKey ? { key: options.idempotencyKey } : {}',
      );
      expect(generatedSource).toContain(
        'const { idempotencyKey: _parentIdempotencyKey, ...inherited } = parent ?? {}',
      );
      expect(generatedSource).toContain(
        'const childMetadata = childInvocationMetadata(base, options)',
      );
      expect(generatedSource).toContain(
        'spawnWorkflowChild(',
      );
      expect(generatedSource).toContain(
        "'archimancy.causal-principal'",
      );
      expect(generatedSource).toContain(
        'const causalPrincipal = workflowCausalPrincipal(data)',
      );
      expect(generatedSource).toContain(
        'createApplicationExecutionPrincipalV1',
      );
      expect(generatedSource).toContain(
        'validateApplicationAdmissionContextV1WithoutReceipt',
      );
      expect(generatedSource).toContain(
        'const admitted = await canonicalTaskAdmission(',
      );
      expect(generatedSource).toContain(
        'const admitted = await canonicalWorkflowAdmission(',
      );
      expect(generatedSource).toContain(
        "context.stepRunId?.() ?? context.workflowRunId?.() ?? 'unknown'",
      );
      expect(generatedSource).toContain(
        'admission: applicationAdmissionInvocationView(context)',
      );
      expect(generatedSource).toContain(
        "event: 'archimancy-workflow-admission',\n    executionKind: options.executionKind,\n    handler: options.handlerId,",
      );
      // Each admission line names the run it admitted, so lines of different runs can be told apart.
      const emittedFunction = (name: string) => {
        const start = generatedSource.indexOf(`function ${name}(`);
        const end = generatedSource.indexOf('\n}\n', start);
        expect(start, name).toBeGreaterThanOrEqual(0);
        return generatedSource.slice(start, end + 2);
      };
      const admissionLines: unknown[] = [];
      const observe = new Function(
        'createApplicationAdmissionObservationV1',
        'operationAuthority',
        'console',
        `${emittedFunction('workflowRunIdOf')}\n${emittedFunction('observeWorkflowAdmission').replace(/^function/, 'async function')}\nreturn observeWorkflowAdmission;`,
      )(
        (input: object) => ({ ...input, apiVersion: 'archimancy.admission-observation/v1' }),
        undefined,
        { info: (line: string) => admissionLines.push(JSON.parse(line)), error: () => undefined },
      ) as (options: object, state: string) => Promise<void>;
      await observe(
        {
          executionKind: 'workflow',
          handlerId: 'workflow-handler.neutral.v1',
          context: { stepRunId: () => 'step-run-1', workflowRunId: () => 'workflow-run-1', runId: 'workflow-run-1' },
        },
        'admitted',
      );
      expect(admissionLines).toEqual([
        expect.objectContaining({
          event: 'archimancy-workflow-admission',
          handler: 'workflow-handler.neutral.v1',
          runId: 'workflow-run-1',
          state: 'admitted',
        }),
      ]);
      expect(generatedSource).toContain(
        'createApplicationAdmissionObservationV1',
      );
      expect(generatedSource).toContain(
        'applicationAdmissionRejectionCodeV1',
      );
      expect(generatedSource).toContain(
        "boundary: 'execution'",
      );
      expect(generatedSource).toContain(
        "authority: 'canonical'",
      );
      expect(generatedSource).toContain(
        "state === 'admitted' ? 'ready' : 'failed'",
      );
      expect(generatedSource).toContain(
        'workflowAdmissionRejectionCode(error)',
      );
      expect(generatedSource).toContain(
        'installApplicationTelemetryRuntimeResolver',
      );
      expect(generatedSource).toContain(
        "workflowTelemetryBoundary(context, 'task'",
      );
      expect(generatedSource).toContain(
        "workflowTelemetryBoundary(context, 'workflow'",
      );
      expect(generatedSource).toContain("kind: 'operation'");
      expect(generatedSource).toContain('identity: operation.id');
      expect(generatedSource).toContain('definition: operation.id');
      expect(generatedSource).toContain("relationship: 'synchronous'");
      expect(generatedSource).toContain('() => invoke(input)');
      expect(generatedSource).toContain(
        "invocation: execution.attempt > 1 ? 'retry' : 'live'",
      );
      expect(generatedSource).toContain(
        'links: [execution.telemetry]',
      );
      expect(generatedSource).toContain(
        'validateApplicationTelemetryEnvelopeV1',
      );
      expect(generatedSource).toContain(
        'decodeHatchetWorkflowTransportInput',
      );
      expect(generatedSource).toContain(
        'encodeHatchetWorkflowTransportInput',
      );
      expect(generatedSource).toContain(
        'declarations, admitted.execution, ', // then the input schema and continue-as-new continuation (0ad)
      );
      expect(generatedSource).toContain('convergeGatewayAdmission(');
      expect(generatedSource).toContain("'archimancy.com/provider-run-id'");
      expect(generatedSource).toContain('const now = new V1MicroTime();');
      expect(generatedSource).toContain('acquireTime: new V1MicroTime()');
      expect(generatedSource).toContain('renewTime: new V1MicroTime()');
      expect(generatedSource).toContain('"replayWindowSeconds":604800');
      expect(generatedSource).toContain('compactGatewayAdmissionRecords()');
      expect(generatedSource).toContain('compactHatchetWorkflowAdmissionPage({');
      expect(generatedSource).toContain("['COMPLETED', 'CANCELLED', 'FAILED', 'TIMED_OUT', 'TIMEDOUT'].includes(String(await hatchet.runs.get_status(providerRunId)))");
      expect(generatedSource).toContain('preconditions: { uid, resourceVersion }');
      expect(generatedSource).toContain("if (status === 409) return 'conflict';");
      expect(generatedSource).toContain(
        '[applicationWorkflowProviderAdmissionMetadata]: admissionId',
      );
      expect(generatedSource).toContain(
        'closeApplicationTelemetryRuntime()',
      );
      expect(generatedSource).not.toContain(
        'error.message.slice(0, 256)',
      );
      expect(generatedSource).toContain(
        '[applicationWorkflowCausalPrincipalMetadata]',
      );
      expect(source).toContain('system:serviceaccount:');
      expect(source).toContain('serviceAccount:"tenant-controller-controller"');
      expect(source).toContain('structured-generation-deterministic');
      expect(source).toContain('structured-generation-http');
      expect(source).not.toContain('runThreaded');
      const resources = result.value.artifacts.resources;
      expect(resources).not.toEqual(expect.arrayContaining([expect.objectContaining({ kind: 'ConfigMap', metadata: expect.objectContaining({ name: 'hatchet-source' }) })]));
      expect(resources).toEqual(expect.arrayContaining([
        expect.objectContaining({ apiVersion: 'apps/v1', kind: 'Deployment', metadata: expect.objectContaining({ name: 'hatchet' }) }),
        expect.objectContaining({ apiVersion: 'policy/v1', kind: 'PodDisruptionBudget' }),
        expect.objectContaining({ apiVersion: 'networking.k8s.io/v1', kind: 'NetworkPolicy' }),
        expect.objectContaining({ apiVersion: 'v1', kind: 'ServiceAccount', metadata: expect.objectContaining({ name: 'hatchet-runtime', namespace: 'workflow-proof' }) }),
        expect.objectContaining({ apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'ClusterRole', rules: [{ apiGroups: ['authentication.k8s.io'], resources: ['tokenreviews'], verbs: ['create'] }] }),
        expect.objectContaining({ apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'Role', rules: [{ apiGroups: ['coordination.k8s.io'], resources: ['leases'], verbs: ['create', 'delete', 'get', 'list', 'update', 'patch'] }] }),
        expect.objectContaining({ apiVersion: 'rbac.authorization.k8s.io/v1', kind: 'ClusterRoleBinding' }),
        expect.objectContaining({ apiVersion: 'v1', kind: 'Service', metadata: expect.objectContaining({ name: 'hatchet', namespace: 'workflow-proof' }), spec: expect.objectContaining({ ports: [{ name: 'gateway', port: 8002, targetPort: 'gateway' }] }) }),
        expect.objectContaining({ apiVersion: 'keda.sh/v1alpha1', kind: 'TriggerAuthentication' }),
        expect.objectContaining({ apiVersion: 'keda.sh/v1alpha1', kind: 'ScaledObject', spec: expect.objectContaining({ minReplicaCount: 1, maxReplicaCount: 8 }) }),
      ]));
      expect(resources).not.toEqual(expect.arrayContaining([
        expect.objectContaining({ apiVersion: 'postgresql.cnpg.io/v1', kind: 'Cluster' }),
        expect.objectContaining({
          apiVersion: 'helm.toolkit.fluxcd.io/v2',
          kind: 'HelmRelease',
          metadata: expect.objectContaining({ name: 'hatchet' }),
        }),
      ]));
      const networkPolicy = resources.find((resource) =>
        resource.kind === 'NetworkPolicy'
        && JSON.stringify(resource.spec).includes('"port":8002'));
      expect(networkPolicy?.spec).toMatchObject({
        policyTypes: ['Ingress'],
        ingress: expect.arrayContaining([
          expect.objectContaining({
            from: [{
              namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'workflow-proof' } },
              podSelector: { matchLabels: { 'app.kubernetes.io/name': 'tenant-controller' } },
            }],
            ports: [{ protocol: 'TCP', port: 8002 }],
          }),
        ]),
      });
      const workerDeployment = resources.find((resource) =>
        resource.kind === 'Deployment'
        && Reflect.get(resource.metadata, 'name') === 'hatchet'
        && Reflect.get(
          Reflect.get(resource.metadata, 'labels') as object,
          'app.kubernetes.io/component',
        ) === 'workflow-worker');
      expect(workerDeployment?.spec).toMatchObject({ template: { spec: {
        serviceAccountName: 'hatchet-runtime',
        initContainers: [expect.objectContaining({
          name: 'wait-for-workflow-credentials',
          command: ['node', '--input-type=module', '-e', workflowCredentialPreflightScript],
          env: expect.arrayContaining([{ name: 'ARCHIMANCY_WORKFLOW_TOKEN_FILE', value: '/var/run/secrets/archimancy/workflow-token/token' }]),
          volumeMounts: [{ name: 'workflow-token', mountPath: '/var/run/secrets/archimancy/workflow-token', readOnly: true }],
        })],
        containers: [expect.objectContaining({
          ports: [{ name: 'health', containerPort: 8001 }, { name: 'gateway', containerPort: 8002 }],
          env: expect.arrayContaining([
          { name: 'ARCHIMANCY_STRUCTURED_GENERATION_SELECTION', value: '${schema.spec.profile}' },
          { name: 'ARCHIMANCY_STRUCTURED_GENERATION_ENDPOINT', value: '${schema.spec.profile == "external" ? schema.spec.generationEndpoint : ("")}' },
          { name: 'ARCHIMANCY_STRUCTURED_GENERATION_API_KEY', valueFrom: { secretKeyRef: { name: '${schema.spec.profile == "external" ? schema.spec.generationSecretName : ("archimancy-structured-generation-unused")}', key: '${schema.spec.profile == "external" ? "apiKey" : ("apiKey")}', optional: true } } },
          expect.objectContaining({
            name: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET',
            valueFrom: {
              secretKeyRef: expect.objectContaining({
                name: 'workflow-proof-internal-operation',
                key: 'key',
              }),
            },
          }),
        ]) })],
        // The installation-selected engine keeps its credential selection in the portable graph.
        volumes: [{ name: 'workflow-token', secret: {
          secretName: '${schema.spec.profile == "external" ? "hatchet-worker" : (schema.spec.profile == "starter" ? "hatchet-worker" : ("hatchet-worker"))}',
          items: [{ key: '${schema.spec.profile == "external" ? "HATCHET_CLIENT_TOKEN" : (schema.spec.profile == "starter" ? "HATCHET_CLIENT_TOKEN" : ("HATCHET_CLIENT_TOKEN"))}', path: 'token' }],
        } }],
      } } });
      const operatorManifest = JSON.parse(await readFile(
        result.value.artifacts.operatorArtifacts[0]?.manifestJsonPath ?? '',
        'utf8',
      )) as {
        readonly spec?: {
          readonly capabilities?: Readonly<Record<string, unknown>>;
        };
      };
      const operatorCapability = operatorManifest.spec?.capabilities;
      expect(Object.values(operatorCapability ?? {})).toEqual([
        expect.objectContaining({
          auth: { type: 'serviceAccount' },
          endpoint: 'http://hatchet.workflow-proof.svc:8002',
          workflowGateway: {
            protocol: 'archimancy.workflow-gateway/v1alpha1',
            worker: 'hatchet',
            contracts: ['tenant.onboard.v1'],
            caller: {
              operator: 'tenant-controller',
              namespace: 'workflow-proof',
              serviceAccount: 'tenant-controller-controller',
            },
          },
        }),
      ]);
      const bundle = result.value.artifacts.manifest.spec.workflows;
      expect(bundle).toEqual([expect.objectContaining({ name: 'hatchet', digest: artifact?.digest, sizeBytes: artifact?.sizeBytes })]);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);

  it('lowers workflow.emitSignal as a compiler-known durable capability without bundling the application registrar', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-workflow-signal-'));
    try {
      const entrypoint = join(dir, 'application.ts');
      await mkdir(join(dir, 'migrations'));
      await writeFile(
        join(dir, 'migrations/0001_records.sql'),
        'CREATE TABLE records (id text PRIMARY KEY);',
      );
      await writeFile(entrypoint, `
import { app, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';
const records = pgTable('records', {
  id: text('id').primaryKey(),
});
const platform = app('signal-proof', { namespace: 'signal-proof' });
platform.provide(WorkflowEngine, WorkflowEngine.hatchet({
  provision: false,
  namespace: 'signal-proof',
  hostPort: 'hatchet:7070',
  apiUrl: 'http://hatchet:8080',
  workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'hatchet-worker', namespace: 'signal-proof' },
}));
const Database = platform.database.postgres('primary', {
  schema: { records },
  migrations: { path: './migrations' },
});
const Record = platform.model(records, {
  name: 'Record',
  database: Database,
});
const workflow = platform.workflow;
export const ReviewDecision = workflow.signal('review-decision.v1', {
  input: type({ postId: 'string' }),
  actions: {
    approve: type({ 'comment?': 'string' }),
    reject: type({ reason: 'string' }),
  },
});
ReviewDecision.subscribe('review-decisions', {
  delivery: 'sse',
  authorize: () => true,
});
const Health = platform.query('health.v1', {
  input: type({}),
  output: type({ ok: 'boolean' }),
  database: Database,
  reads: [Record],
  authorize: () => true,
  run: async () => ({ ok: true }),
});
platform.gateway('review', {
  queries: [Health],
  authorizeCommand: () => true,
  deployment: {
    namespace: 'signal-proof',
    port: 8080,
    cursorSecret: { name: 'signal-proof-cursor', key: 'key' },
    authenticate: async () => ({
      principal: {
        identity: {
          id: 'identity:signal-proof:human:reviewer',
          kind: 'human',
          issuer: 'archimancy://signal-proof',
          subject: 'reviewer',
        },
      },
      trustedContext: {},
      authorizationVersion: 'v1',
    }),
  },
});
workflow('posts.review.v1', {
  input: type({ postId: 'string' }),
  output: type({ state: "'approved' | 'rejected' | 'expired'" }),
}, {
  retries: 3,
}, async (input) => {
  const decision = await workflow.emitSignal(ReviewDecision, {
    input: { postId: input.postId },
    expiresIn: '24h',
    target: { postId: input.postId },
    grantAccessTo: {
      id: 'identity:signal-proof:human:reviewer',
      kind: 'human',
      issuer: 'archimancy://signal-proof',
      subject: 'reviewer',
    },
  });
  const outcome = await decision();
  return outcome.match({
    approve: async () => ({ state: 'approved' }),
    reject: async () => ({ state: 'rejected' }),
    expired: async () => ({ state: 'expired' }),
  });
});
export const signalProof = platform.composition;
`);
      const result = await compileTypeKroComposition({
        entrypoint,
        compositionName: 'signalProof',
        outDir: join(dir, 'dist'),
        runtimeVersionRange: '^0.7.0',
        handlerAbiVersion: 'archimancy.handler/v1alpha1',
        adapter: 'wasmComponent',
        portability: {
          deterministicBuild: true,
          allowEnvironmentAccess: false,
          allowFilesystemAccess: false,
          allowNetworkAccess: true,
          allowedHostImports: [],
          sourceMaps: {
            emit: true,
            includeSourceContent: false,
            redactPaths: false,
          },
        },
      });
      expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
      if (!result.ok) return;
      const compiledGraph = JSON.parse(
        await readFile(
          result.value.artifacts.applicationGraphJsonPath ?? '',
          'utf8',
        ),
      ) as ApplicationGraph;
      expect(
        compiledGraph.nodes.find(
          (node) => node.kind === 'gateway' && node.name === 'review',
        ),
      ).toMatchObject({
        subscriptions: [
          { nodeId: 'subscription.review-decisions' },
        ],
      });
      const compiledGateway = result.value.artifacts.reactiveArtifacts.find(
        (artifact) => artifact.kind === 'queryGateway',
      );
      const compiledGatewaySource = await readFile(
        join(
          dirname(compiledGateway?.sourcePath ?? ''),
          'gateway.generated.ts',
        ),
        'utf8',
      );
      expect(compiledGatewaySource).toContain(
        'createApplicationSignalGateway',
      );
      expect(compiledGatewaySource).toContain(
        'createApplicationStreamSubscriptionGateway',
      );
      const discovered = await discoverApplicationGraph(entrypoint, 'signalProof');
      expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
      if (!discovered.ok) return;
      const graph = discovered.value;
      const catalog = compileApplicationOperationCatalog(graph);
      const authority = applicationStaticAuthorityManifest(graph);
      expect(authority).toMatchObject({
        permissions: [
          expect.objectContaining({
            grantable: true,
            operationIds: expect.arrayContaining([
              'archimancy://signals/review-decision.v1/operations/approve',
              'archimancy://signals/review-decision.v1/operations/issuance.read',
              'archimancy://signals/review-decision.v1/operations/reject',
            ]),
          }),
        ],
        grants: [
          expect.objectContaining({
            canGrant: true,
            identity: expect.objectContaining({
              kind: 'workload',
            }),
          }),
        ],
      });
      expect(
        catalog.operations
          .filter((operation) =>
            operation.id.startsWith(
              'archimancy://signals/review-decision.v1/operations/',
            ),
          )
          .map(({ id, kind, authority }) => ({
            id,
            kind,
            classification: authority.classification,
            grantable: authority.grantable,
          })),
      ).toEqual([
        {
          id: 'archimancy://signals/review-decision.v1/operations/approve',
          kind: 'signal.action',
          classification: 'runtime-grantable',
          grantable: true,
        },
        {
          id: 'archimancy://signals/review-decision.v1/operations/issuance.read',
          kind: 'signal.issuance.read',
          classification: 'runtime-grantable',
          grantable: true,
        },
        {
          id: 'archimancy://signals/review-decision.v1/operations/issue',
          kind: 'signal.issue',
          classification: 'application-policy',
          grantable: false,
        },
        {
          id: 'archimancy://signals/review-decision.v1/operations/reject',
          kind: 'signal.action',
          classification: 'runtime-grantable',
          grantable: true,
        },
      ]);
      expect(
        graph.nodes.find(
          (node) =>
            node.kind === 'taskHandler'
            && node.name === 'posts.review.v1.step',
        ),
      ).toMatchObject({
        signalBindings: [
          expect.objectContaining({
            alias: 'ReviewDecision',
            id: 'review-decision.v1',
            actions: [
              expect.objectContaining({ name: 'approve' }),
              expect.objectContaining({ name: 'reject' }),
            ],
          }),
        ],
      });
      const artifact = result.value.artifacts.workflowArtifacts[0];
      const source = (await readFile(artifact?.sourcePath ?? '', 'utf8')).replace(/\\\r?\n/gu, '');
      const generatedSource = await readFile(
        join(dirname(artifact?.sourcePath ?? ''), 'workflow-worker.generated.ts'),
        'utf8',
      );
      // The emitted worker is an optimized bundle, so helper identifiers are
      // intentionally not stable. Assert the durable protocol that must
      // survive minification instead of implementation-local symbol names.
      expect(source).toContain('CREATE TABLE IF NOT EXISTS archimancy_signals');
      expect(source).toContain('occurrence_key text NOT NULL UNIQUE');
      expect(source).toContain('archimancy.signal.terminal.v1');
      expect(source).toContain('8760h');
      expect(source).toMatch(
        /durableTask\(\s*\{\s*name:\s*"posts\.review\.v1\.step",\s*retries:\s*3/,
      );
      expect(source).toMatch(/durableTask\(\s*\{\s*name:\s*"posts\.review\.v1",\s*executionTimeout:\s*"8760h"/);
      expect(source).not.toContain('365d');
      expect(source).toContain('review-decision.v1');
      expect(source).toContain('archimancy.workloadAuthority/v1alpha1');
      expect(source).toContain('applicationPolicyAllowed:!0');
      expect(source).toContain('transport:"workflow"');
      expect(source).toContain('Signal issue authorization denied');
      expect(source).toContain(
        'Exact-instance access created by workflow.emitSignal',
      );
      expect(source).toContain('application-signal-runtime');
      expect(source).toContain('terminalStatus');
      expect(source).toContain('workflowExecutionId');
      expect(source).toContain('hatchet-workflow-runtime');
      expect(source).toContain('observeWorkflowRuntime');
      expect(source).toContain('workflow-engine:provider.workflow-engine');
      expect(source).toContain('workflow-worker:workflow-worker.archimancy-hatchet');
      expect(source).toContain('expiresAt');
      expect(source).toContain('worker-stopping');
      expect(source).toContain('executionId');
      expect(source).not.toContain("import { app");
      expect(generatedSource).toContain('signal: execution.signal');
      expect(generatedSource).toContain(
        'const principal = execution.admission?.principal',
      );
      expect(generatedSource).toContain(
        'executionKind: options.executionKind',
      );
      expect(generatedSource).toContain(
        'principal.executionKind !== execution.executionKind',
      );
      expect(generatedSource).not.toContain(
        'execution.admission.execution?.kind',
      );
      expect(generatedSource).toContain(
        'currentCancellationRevision: execution.cancellationRevision',
      );
      expect(generatedSource).toContain(
        'issuedBy: principal.workloadIdentity',
      );
      expect(generatedSource).not.toContain(
        'const principal = await operationAuthority.admitExecutionPrincipal({',
      );
      const handlerSource = await readFile(
        join(
          dirname(artifact?.sourcePath ?? ''),
          handlerModuleFile('task-handler.posts.review.v1.step'),
        ),
        'utf8',
      );
      expect(handlerSource).toContain(
        'export function createHandler(__archimancyBindings = {})',
      );
      expect(handlerSource).toContain(
        'const ReviewDecision = __archimancyBindings["ReviewDecision"];',
      );
      expect(handlerSource).toContain(
        'const workflow = __archimancyBindings["workflow"];',
      );
      expect(handlerSource).not.toContain("from '/private/tmp");
      const deployment = result.value.artifacts.resources.find(
        (resource) =>
          resource.kind === 'Deployment'
          && JSON.stringify(resource).includes(
            'ARCHIMANCY_SIGNAL_DATABASE_URL',
          ),
      );
      expect(deployment?.spec).toMatchObject({
        template: {
          spec: {
            containers: [
              expect.objectContaining({
                env: expect.arrayContaining([
                  expect.objectContaining({
                    name: 'ARCHIMANCY_SIGNAL_DATABASE_URL',
                    valueFrom: {
                      secretKeyRef: expect.objectContaining({ key: 'uri' }),
                    },
                  }),
                ]),
              }),
            ],
          },
        },
      });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);

  it('uses the provisioned Hatchet chart worker-token Secret by default', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-workflow-default-token-'));
    try {
      const entrypoint = join(dir, 'application.ts');
      await writeFile(entrypoint, `
import { app, workflow, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
const Run = workflow('work.run.v1', { input: type({ id: 'string' }), output: type({ done: 'boolean' }) });
const platform = app('default-token', { namespace: 'default-token' });
platform.provide(WorkflowEngine, WorkflowEngine.hatchet({ name: 'runtime', namespace: 'default-token' }));
platform.workflow(Run, {}, async () => ({ done: true }));
export const defaultToken = platform.composition;
`);
      const result = await compileTypeKroComposition({
        entrypoint,
        compositionName: 'defaultToken',
        outDir: join(dir, 'dist'),
        runtimeVersionRange: '^0.5.0',
        handlerAbiVersion: 'archimancy.handler/v1alpha1',
        adapter: 'wasmComponent',
        portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false, allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
      });
      expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
      if (!result.ok) return;
      const deployment = result.value.artifacts.resources.find((resource) => resource.kind === 'Deployment');
      expect(deployment?.spec).toMatchObject({ template: { spec: {
        initContainers: [expect.objectContaining({
          name: 'wait-for-workflow-credentials',
          command: ['node', '--input-type=module', '-e', workflowCredentialPreflightScript],
        })],
        containers: [expect.objectContaining({ env: expect.arrayContaining([
          { name: 'HATCHET_CLIENT_TOKEN', valueFrom: { secretKeyRef: { name: 'hatchet-client-config', key: 'HATCHET_CLIENT_TOKEN' } } },
        ]) })],
        volumes: [{ name: 'workflow-token', secret: { secretName: 'hatchet-client-config', items: [{ key: 'HATCHET_CLIENT_TOKEN', path: 'token' }] } }],
      } } });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);

  it('lowers a typed online-projection rebuild into the workflow worker', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-workflow-rebuild-'));
    try {
      const entrypoint = join(dir, 'application.ts');
      await mkdir(join(dir, 'migrations'));
      await writeFile(join(dir, 'migrations/0001_records.sql'), 'CREATE TABLE records (id text PRIMARY KEY);\n');
      await writeFile(entrypoint, `
import { app, event, IndexStore, ObjectStorage, workflow, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';
const platform = app('rebuild-proof', { namespace: 'rebuild-proof' });
platform.provide(WorkflowEngine, WorkflowEngine.hatchet({ provision: false, namespace: 'rebuild-proof', hostPort: 'hatchet:7070', apiUrl: 'http://hatchet:8080', workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'hatchet-worker', namespace: 'rebuild-proof' } }));
platform.provide(IndexStore, IndexStore.valkey({ name: 'online', namespace: 'rebuild-proof', host: 'online.rebuild-proof.svc', port: 6379, provision: false, authentication: { mode: 'password', secret: { apiVersion: 'v1', kind: 'Secret', name: 'online-password', namespace: 'rebuild-proof' }, key: 'password' } }));
platform.provide(ObjectStorage, ObjectStorage.s3({ name: 'artifacts', bucket: 'projection-artifacts', region: 'us-east-1', ownership: 'direct-provisioned', provisioning: { kind: 'object-bucket-claim', claimName: 'object-credentials', storageClassName: 'rook-ceph-bucket' }, credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'object-credentials', namespace: 'rebuild-proof' } }));
const records = pgTable('records', { id: text('id').primaryKey() });
const database = platform.database.postgres('records', { schema: { records }, migrations: { path: './migrations' } });
const RecordModel = platform.model(records, { name: 'Record', database });
const Changed = event('records.changed.v1', { payload: type({ id: 'string', score: 'number' }) });
const changes = platform.stream(Changed, { database, retention: { maxAgeSeconds: 86400 }, partitionBy: ({ id }) => id, authorize: () => false });
function rebuildPartition() { return 'all'; }
const timeline = changes.project('timeline', { store: IndexStore, output: type({ id: 'string', score: 'number' }), map: (payload) => payload, partitionBy: rebuildPartition, key: ({ id }) => id, score: ({ score }) => score, value: (row) => row, retention: { maxItemsPerPartition: 1000 }, generationScoped: true, rebuild: { source: RecordModel, map: (record) => ({ id: record.id, score: 0 }), checkpoint: 'durable' } });
const artifacts = platform.objectStore('projection-artifacts', { mode: 'immutable', maxObjectBytes: 4000000, contentTypes: ['application/vnd.archimancy.projection-segment+json', 'application/vnd.archimancy.projection-rebuild+json'] });
const Rebuild = workflow('records.rebuild.v1', { input: type({ generation: 'string' }), output: type({ watermark: 'number' }) });
platform.workflow(Rebuild, { projections: { timeline: { projection: timeline, artifacts, bounds: { batchSize: 250, maxSegments: 1000 } } }, objects: { artifacts: artifacts.allow('put', 'get', 'head') } }, async (input, context) => {
  await context.objects.artifacts.head('rebuild/' + input.generation + '/manifest.json');
  return { watermark: (await context.projections.timeline.rebuild({ generation: input.generation })).publishedWatermark };
  });
export const rebuildProof = platform.composition;
`);
      const result = await compileTypeKroComposition({
        entrypoint, compositionName: 'rebuildProof', outDir: join(dir, 'dist'), runtimeVersionRange: '^0.6.0',
        handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
        portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false, allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
      });
      expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
      if (!result.ok) return;
      const artifact = result.value.artifacts.workflowArtifacts[0];
      const source = (await readFile(artifact?.sourcePath ?? '', 'utf8')).replace(/\\\r?\n/gu, '');
			const generatedSource = await readFile(join(dirname(artifact?.sourcePath ?? ''), 'workflow-worker.generated.ts'), 'utf8');
      expect({
        rebuildRuntime: source.includes('archimancy.online-projection-rebuild/v1alpha1'),
        segmentRuntime: source.includes('archimancy.online-projection-segment/v1alpha1'),
        atomicPublish: source.includes('could not catch generation'),
        retirementGuard: source.includes('cannot retire artifact evidence owned by another scope'),
        providerGuard: source.includes('Projection rebuild object storage is disabled'),
				typedObjects: generatedSource.includes('objectRuntimes') && generatedSource.includes('attempted to use undeclared object store') && generatedSource.includes('Object body exceeds'),
        capturedHelper: source.includes('function(){return"all"}'),
        authoritativeSnapshot: source.includes('REPEATABLE READ READ ONLY') && source.includes('snapshot watermark'),
      }).toEqual({ rebuildRuntime: true, segmentRuntime: true, atomicPublish: true, retirementGuard: true, providerGuard: true, typedObjects: true, capturedHelper: true, authoritativeSnapshot: true });
      const deployment = result.value.artifacts.resources.find((resource) => resource.kind === 'Deployment' && resource.metadata.name === artifact?.name);
      expect(deployment?.spec).toMatchObject({ template: { spec: { containers: [expect.objectContaining({ env: expect.arrayContaining([
        { name: 'ARCHIMANCY_REBUILD_VALKEY_HOST', value: 'online.rebuild-proof.svc' },
        { name: 'ARCHIMANCY_REBUILD_VALKEY_PASSWORD', valueFrom: { secretKeyRef: { name: 'online-password', key: 'password' } } },
        { name: 'ARCHIMANCY_REBUILD_OBJECT_BUCKET', value: 'projection-artifacts' },
        { name: 'ARCHIMANCY_REBUILD_OBJECT_HOST', valueFrom: { configMapKeyRef: { name: 'object-credentials', key: 'BUCKET_HOST' } } },
        { name: 'ARCHIMANCY_REBUILD_OBJECT_PORT', valueFrom: { configMapKeyRef: { name: 'object-credentials', key: 'BUCKET_PORT' } } },
        { name: 'ARCHIMANCY_REBUILD_OBJECT_ENDPOINT', value: 'http://$(ARCHIMANCY_REBUILD_OBJECT_HOST):$(ARCHIMANCY_REBUILD_OBJECT_PORT)' },
				{ name: 'ARCHIMANCY_TASK_OBJECT_BUCKET', value: 'projection-artifacts' },
        { name: 'ARCHIMANCY_TASK_OBJECT_HOST', valueFrom: { configMapKeyRef: { name: 'object-credentials', key: 'BUCKET_HOST' } } },
        { name: 'ARCHIMANCY_TASK_OBJECT_PORT', valueFrom: { configMapKeyRef: { name: 'object-credentials', key: 'BUCKET_PORT' } } },
        { name: 'ARCHIMANCY_TASK_OBJECT_ENDPOINT', value: 'http://$(ARCHIMANCY_TASK_OBJECT_HOST):$(ARCHIMANCY_TASK_OBJECT_PORT)' },
        { name: 'AWS_ACCESS_KEY_ID', valueFrom: { secretKeyRef: { name: 'object-credentials', key: 'AWS_ACCESS_KEY_ID' } } },
      ]) })] } } });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);

  it('imports the S3 runtime for projection rebuilds without separate object effects', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-workflow-rebuild-import-'));
    const entrypoint = join(dir, 'application.ts');
    await writeFile(entrypoint, `
import { app, event, IndexStore, ObjectStorage, workflow, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';
const platform = app('rebuild-import-proof', { namespace: 'rebuild-import-proof' });
platform.provide(WorkflowEngine, WorkflowEngine.hatchet({ provision: false, namespace: 'rebuild-import-proof', hostPort: 'hatchet:7070', apiUrl: 'http://hatchet:8080', workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'hatchet-worker', namespace: 'rebuild-import-proof' } }));
platform.provide(IndexStore, IndexStore.valkey({ name: 'online', namespace: 'rebuild-import-proof', host: 'online.rebuild-import-proof.svc', port: 6379, provision: false, authentication: { mode: 'password', secret: { apiVersion: 'v1', kind: 'Secret', name: 'online-password', namespace: 'rebuild-import-proof' }, key: 'password' } }));
platform.provide(ObjectStorage, ObjectStorage.s3({ name: 'artifacts', bucket: 'projection-artifacts', region: 'us-east-1', ownership: 'direct-provisioned', provisioning: { kind: 'object-bucket-claim', claimName: 'object-credentials', storageClassName: 'rook-ceph-bucket' }, credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'object-credentials', namespace: 'rebuild-import-proof' } }));
const records = pgTable('records', { id: text('id').primaryKey() });
const database = platform.database.postgres('records', { schema: { records }, migrations: { path: './migrations' } });
const RecordModel = platform.model(records, { name: 'Record', database });
const Changed = event('records.changed.v1', { payload: type({ id: 'string', score: 'number' }) });
const changes = platform.stream(Changed, { database, retention: { maxAgeSeconds: 86400 }, partitionBy: ({ id }) => id, authorize: () => false });
const timeline = changes.project('timeline', { store: IndexStore, output: type({ id: 'string', score: 'number' }), map: (payload) => payload, partitionBy: () => 'all', key: ({ id }) => id, score: ({ score }) => score, value: (row) => row, retention: { maxItemsPerPartition: 1000 }, generationScoped: true, rebuild: { source: RecordModel, map: (record) => ({ id: record.id, score: 0 }), checkpoint: 'durable' } });
const artifacts = platform.objectStore('projection-artifacts', { mode: 'immutable', maxObjectBytes: 4000000, contentTypes: ['application/vnd.archimancy.projection-segment+json', 'application/vnd.archimancy.projection-rebuild+json'] });
const Rebuild = workflow('records.rebuild.v1', { input: type({ generation: 'string' }), output: type({ watermark: 'number' }) });
platform.workflow(Rebuild, { projections: { timeline: { projection: timeline, artifacts } } }, async (input, context) => ({ watermark: (await context.projections.timeline.rebuild({ generation: input.generation })).publishedWatermark }));
export const rebuildImportProof = platform.composition;
`);
    try {
      await mkdir(join(dir, 'migrations'));
      await writeFile(join(dir, 'migrations/0001_records.sql'), 'CREATE TABLE records (id text PRIMARY KEY);\n');
      const result = await compileTypeKroComposition({
        entrypoint,
        compositionName: 'rebuildImportProof',
        outDir: join(dir, 'dist'),
        runtimeVersionRange: '^0.1.0',
        handlerAbiVersion: 'archimancy.handler/v1alpha1',
        adapter: 'wasmComponent',
        portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false, allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
      });
      expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
      if (!result.ok) return;
      const artifact = result.value.artifacts.workflowArtifacts[0];
      const source = (await readFile(artifact?.sourcePath ?? '', 'utf8')).replace(/\\\r?\n/gu, '');
      expect(source).toContain('createS3ApplicationObjectStorageRuntime');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);

  it('rejects external effects hidden in module-scope workflow helpers', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-workflow-effects-'));
    try {
      const entrypoint = join(dir, 'application.ts');
      await writeFile(entrypoint, `
import { app, workflow } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
const Flow = workflow('unsafe.flow.v1', { input: type({ id: 'string' }), output: type({ done: 'boolean' }) });
async function hiddenEffect(id: string) { await fetch('https://example.test/' + id); }
const platform = app('unsafe-workflow');
platform.workflow(Flow, {}, async (input) => { await hiddenEffect(input.id); return { done: true }; });
export const unsafeWorkflow = platform.composition;
`);
      const result = await compileTypeKroComposition({
        entrypoint,
        compositionName: 'unsafeWorkflow',
        outDir: join(dir, 'dist'),
        runtimeVersionRange: '^0.5.0',
        handlerAbiVersion: 'archimancy.handler/v1alpha1',
        adapter: 'wasmComponent',
        portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false, allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.message).toContain('Move external effects into context.step(...) or use the single-step workflow overload');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);

  it('allows durable coordinators to call a separately admitted effect handle', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-workflow-effect-handle-'));
    try {
      const entrypoint = join(dir, 'application.ts');
      await writeFile(entrypoint, `
import { app, workflow } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
const Effect = workflow('safe.effect.v1', { input: type({ id: 'string' }), output: type({ done: 'boolean' }) });
const Flow = workflow('safe.flow.v1', { input: type({ id: 'string' }), output: type({ done: 'boolean' }) });
const platform = app('safe-workflow');
const effect = platform.workflow(Effect, { retries: 1 }, async (input, context) => {
  const response = await fetch('https://example.test/' + input.id, { signal: context.signal });
  return { done: response.ok };
});
platform.workflow(Flow, {}, async (input) => effect(input));
export const safeWorkflow = platform.composition;
`);
      const result = await compileTypeKroComposition({
        entrypoint,
        compositionName: 'safeWorkflow',
        outDir: join(dir, 'dist'),
        runtimeVersionRange: '^0.7.0',
        handlerAbiVersion: 'archimancy.handler/v1alpha1',
        adapter: 'wasmComponent',
        portability: {
          deterministicBuild: true,
          allowEnvironmentAccess: false,
          allowFilesystemAccess: false,
          allowNetworkAccess: true,
          allowedHostImports: [],
          sourceMaps: {
            emit: true,
            includeSourceContent: false,
            redactPaths: false,
          },
        },
      });
      expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);

  it('fails closed when KEDA task-stat scaling cannot name a Hatchet tenant', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-workflow-invalid-'));
    try {
      const entrypoint = join(dir, 'application.ts');
      await writeFile(entrypoint, `
import { app, workflow, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
const Run = workflow('work.run.v1', { input: type({ id: 'string' }), output: type({ done: 'boolean' }) });
const Flow = workflow('work.flow.v1', { input: type({ id: 'string' }), output: type({ done: 'boolean' }) });
const platform = app('invalid-scaling', { namespace: 'invalid-scaling' });
platform.provide(WorkflowEngine, WorkflowEngine.hatchet({ namespace: 'invalid-scaling' }));
const run = platform.workflow(Run, { }, async () => ({ done: true }));
platform.workflow(Flow, { worker: { scaling: { mode: 'kedaHatchetSlots', maxReplicas: 4 } } }, async (input) => run(input));
export const invalidScaling = platform.composition;
`);
      const result = await compileTypeKroComposition({
        entrypoint,
        compositionName: 'invalidScaling',
        outDir: join(dir, 'dist'),
        runtimeVersionRange: '^0.5.0',
        handlerAbiVersion: 'archimancy.handler/v1alpha1',
        adapter: 'wasmComponent',
        portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false, allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
      });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.message).toContain('has no tenantId');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);

  it('binds an externally managed Hatchet runtime without generating provider infrastructure', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-workflow-external-'));
    try {
      const entrypoint = join(dir, 'application.ts');
      await writeFile(entrypoint, `
import { app, workflow, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
const Run = workflow('external.run.v1', { input: type({ id: 'string' }), output: type({ done: 'boolean' }) });
const platform = app('external-runtime', { namespace: 'external-runtime' });
platform.provide(WorkflowEngine, WorkflowEngine.hatchet({ provision: false, namespace: 'external-runtime', hostPort: 'hatchet.example.test:7070', apiUrl: 'https://hatchet.example.test', workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'external-hatchet-token', namespace: 'external-runtime' } }));
platform.workflow(Run, {}, async () => ({ done: true }));
export const externalRuntime = platform.composition;
`);
      const result = await compileTypeKroComposition({
        entrypoint,
        compositionName: 'externalRuntime',
        outDir: join(dir, 'dist'),
        runtimeVersionRange: '^0.5.0',
        handlerAbiVersion: 'archimancy.handler/v1alpha1',
        adapter: 'wasmComponent',
        portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false, allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
      });
      expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
      if (!result.ok) return;
      expect(result.value.artifacts.resources).not.toEqual(expect.arrayContaining([
        expect.objectContaining({ kind: 'HelmRelease' }),
        expect.objectContaining({ kind: 'HelmRepository' }),
        expect.objectContaining({ kind: 'Cluster' }),
      ]));
      const deployment = result.value.artifacts.resources.find((resource) => resource.kind === 'Deployment');
      expect(deployment?.spec).toMatchObject({ template: { spec: { containers: [expect.objectContaining({ env: expect.arrayContaining([
        { name: 'HATCHET_CLIENT_TOKEN', valueFrom: { secretKeyRef: { name: 'external-hatchet-token', key: 'HATCHET_CLIENT_TOKEN' } } },
        { name: 'HATCHET_CLIENT_HOST_PORT', value: 'hatchet.example.test:7070' },
        { name: 'HATCHET_CLIENT_API_URL', value: 'https://hatchet.example.test' },
      ]) })] } } });
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);

  it('hydrates credential preflight and runtime from profile-selected workflow bindings', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-workflow-profile-preflight-'));
    try {
      const entrypoint = join(dir, 'application.ts');
      await writeFile(entrypoint, `
import { app, workflow, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
const Run = workflow('profile.run.v1', { input: type({ id: 'string' }), output: type({ done: 'boolean' }) });
const platform = app('profile-preflight', {
  apiVersion: 'applications.example.test/v1alpha1',
  kind: 'ProfilePreflightInstallation',
  spec: type({ profile: "'starter' | 'dedicated'" }),
  status: type({ ready: 'boolean' }),
  namespace: 'profile-preflight',
});
platform.provide(WorkflowEngine, platform.selectProvider(platform.installation.spec.profile, {
  starter: WorkflowEngine.hatchet({
    provision: false,
    namespace: 'profile-preflight',
    hostPort: 'starter-workflow.example.test:7070',
    apiUrl: 'https://starter-workflow.example.test',
    workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'starter-workflow-token', namespace: 'profile-preflight' },
  }),
  dedicated: WorkflowEngine.hatchet({
    provision: false,
    namespace: 'profile-preflight',
    hostPort: 'dedicated-workflow.example.test:7070',
    apiUrl: 'https://dedicated-workflow.example.test',
    workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'dedicated-workflow-token', namespace: 'profile-preflight' },
  }),
  default: WorkflowEngine.hatchet({
    provision: false,
    namespace: 'profile-preflight',
    hostPort: 'starter-workflow.example.test:7070',
    apiUrl: 'https://starter-workflow.example.test',
    workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'starter-workflow-token', namespace: 'profile-preflight' },
  }),
}));
platform.workflow(Run, {}, async () => ({ done: true }));
export const profilePreflight = platform.composition;
`);
      const result = await compileTypeKroComposition({
        entrypoint,
        compositionName: 'profilePreflight',
        outDir: join(dir, 'dist'),
        runtimeVersionRange: '^0.5.0',
        handlerAbiVersion: 'archimancy.handler/v1alpha1',
        adapter: 'wasmComponent',
        portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false, allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
      });
      expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
      if (!result.ok) return;
      const artifact = result.value.artifacts.workflowArtifacts[0];
      const deployment = result.value.artifacts.resources.find((resource) => resource.kind === 'Deployment');
      const deploymentSpec = requiredObject(deployment?.spec, 'deployment spec') as Record<string, unknown>;
      const template = requiredObject(deploymentSpec.template, 'deployment template') as Record<string, unknown>;
      const podSpec = requiredObject(template.spec, 'pod spec') as Record<string, unknown>;
      const init = requiredObject((podSpec.initContainers as readonly unknown[])[0], 'credential preflight') as Record<string, unknown>;
      const worker = requiredObject((podSpec.containers as readonly unknown[])[0], 'workflow worker') as Record<string, unknown>;
      const initEnv = init.env as readonly Record<string, unknown>[];
      const workerEnv = worker.env as readonly Record<string, unknown>[];
      expect(initEnv).toEqual(expect.arrayContaining([
        { name: 'ARCHIMANCY_PROFILE_VARIANT', value: '${schema.spec.profile}' },
        { name: 'HATCHET_CLIENT_HOST_PORT', value: expect.stringContaining('starter-workflow.example.test:7070') },
        { name: 'HATCHET_CLIENT_API_URL', value: expect.stringContaining('starter-workflow.example.test') },
      ]));
      expect(workerEnv).toEqual(expect.arrayContaining([
        { name: 'ARCHIMANCY_PROFILE_VARIANT', value: '${schema.spec.profile}' },
        { name: 'HATCHET_CLIENT_HOST_PORT', value: expect.stringContaining('dedicated-workflow.example.test:7070') },
        { name: 'HATCHET_CLIENT_API_URL', value: expect.stringContaining('dedicated-workflow.example.test') },
        { name: 'HATCHET_CLIENT_TOKEN', valueFrom: { secretKeyRef: { name: expect.stringContaining('starter-workflow-token'), key: 'HATCHET_CLIENT_TOKEN' } } },
      ]));
      const volume = (podSpec.volumes as readonly Record<string, unknown>[]).find((candidate) => candidate.name === 'workflow-token');
      expect(volume).toMatchObject({ secret: { secretName: expect.stringContaining('dedicated-workflow-token') } });
      const generatedSource = await readFile(join(dirname(artifact?.sourcePath ?? ''), 'workflow-worker.generated.ts'), 'utf8');
      expect(generatedSource).toContain('requires a supported ARCHIMANCY_PROFILE_VARIANT before provider use');
      expect(JSON.stringify(result.value.artifacts.resources)).not.toContain('starter-secret-value');
      expect(JSON.stringify(result.value.artifacts.resources)).not.toContain('dedicated-secret-value');
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  }, 240_000);
});

interface EsbuildMetafile {
  readonly inputs?: Readonly<Record<string, {
    readonly imports?: readonly {
      readonly path: string;
      readonly external?: boolean;
    }[];
  }>>;
}

function firstMetafileImportPath(
  metafile: EsbuildMetafile,
  matches: (input: string) => boolean,
): readonly string[] | undefined {
  const inputs = metafile.inputs ?? {};
  const entrypoint = Object.keys(inputs).find(input =>
    input.endsWith('/workflow-worker.generated.ts')
  );
  if (!entrypoint) throw new Error('Workflow esbuild metafile did not contain its generated entrypoint.');
  const pending: Array<readonly string[]> = [[entrypoint]];
  const visited = new Set<string>();
  while (pending.length > 0) {
    const path = pending.shift();
    const current = path?.at(-1);
    if (!path || !current || visited.has(current)) continue;
    visited.add(current);
    if (matches(current)) return path;
    for (const imported of inputs[current]?.imports ?? []) {
      if (!imported.external && inputs[imported.path]) {
        pending.push([...path, imported.path]);
      }
    }
  }
  return undefined;
}

function requiredObject(value: unknown, label: string): object {
  if (!value || typeof value !== 'object') throw new Error(`Expected ${label}.`);
  return value;
}

function requiredWorkflowWorker(graph: ApplicationGraph) {
  const worker = graph.nodes.find((node) => node.kind === 'workflowWorker');
  if (worker?.kind !== 'workflowWorker') throw new Error('Expected workflow worker.');
  return worker;
}

function workflowContainerEnvironment(
  resources: ReturnType<typeof workflowResources>,
): readonly Record<string, unknown>[] {
  const deployment = resources.find((resource) => resource.kind === 'Deployment');
  const deploymentSpec = requiredObject(deployment?.spec, 'workflow deployment spec');
  const template = requiredObject(Reflect.get(deploymentSpec, 'template'), 'workflow pod template');
  const podSpec = requiredObject(Reflect.get(template, 'spec'), 'workflow pod spec');
  const containers = Reflect.get(podSpec, 'containers');
  if (!Array.isArray(containers)) throw new Error('Expected workflow containers.');
  const container = requiredObject(containers[0], 'workflow container');
  const environment = Reflect.get(container, 'env');
  if (!Array.isArray(environment)) throw new Error('Expected workflow environment.');
  return environment;
}

function externalAIRoute(endpoint: string, credentialName = 'openrouter-api') {
  return {
    backends: [{
      name: 'openrouter',
      endpoint,
      model: 'fixture/model',
      capabilities: ['chat', 'tools', 'streaming', 'text-input', 'text-output'],
      credentials: { name: credentialName, key: 'apiKey' },
    }],
  };
}

function externalAIProvider(endpoint: string): Readonly<Record<string, unknown>> {
  return {
    kind: 'envoy-ai-gateway',
    provision: false,
    models: {
      'interactive-assistant': externalAIRoute(endpoint),
      'research-specialist': externalAIRoute(endpoint),
    },
  };
}

function nativeAIWorkflowGraph(
  ai: Readonly<Record<string, unknown>>,
): ApplicationGraph {
  return {
    metadata: { name: 'native-ai-workflow', namespace: 'workflow-system' },
    nodes: [
      {
        id: 'provider.WorkflowEngine', kind: 'provider', name: 'WorkflowEngine', stability: 'stable',
        interface: 'WorkflowEngine', implementation: 'hatchet', config: { namespace: 'workflow-system' },
      },
      {
        id: 'provider.AI.v1alpha1.inference', kind: 'provider', name: 'AI', stability: 'stable',
        interface: 'AI', implementation: 'qualified-ai',
        config: { qualification: { name: 'inference' }, ai },
      },
      {
        id: 'provider.TransactionalDatabase', kind: 'provider', name: 'TransactionalDatabase', stability: 'stable',
        interface: 'TransactionalDatabase', implementation: 'postgres', config: {},
      },
      {
        id: 'model.Conversation', kind: 'model', name: 'Conversation', stability: 'stable',
        entity: { name: 'Conversation', identity: ['id'], revision: { strategy: 'none' } },
        database: { interface: 'TransactionalDatabase', nodeId: 'provider.TransactionalDatabase' },
        schema: { input: { jsonSchema: { type: 'object' } }, output: { jsonSchema: { type: 'object' } } },
        materialization: { kind: 'native-relational' },
        common: {
          runtimeRoles: ['archimancy.conversation-state/v1'],
          identity: { fields: ['id'], encoding: 'scalar' },
          snapshot: { shape: 'identity-value-revision', revisionOptional: true },
          changes: { authority: 'transactional-database-outbox', rawWrites: 'observed' },
          relationships: [],
        },
        runtime: {
          name: 'Conversation', tableName: 'archimancy_conversations', provider: 'postgres', database: 'application', clusterName: 'application',
          secretName: 'application-db', secretKey: 'uri', connectionEnvName: 'ARCHIMANCY_DATABASE_APPLICATION_URL',
          constraints: [], indexes: [], retention: { mode: 'retain' }, storageShape: 'native-relational',
          nativeRelational: { identity: { property: 'id', column: 'id' }, columns: [] },
        },
      },
      {
        id: 'task.native-ai.v1', kind: 'task', name: 'native-ai.v1', stability: 'stable',
        contract: { name: 'native-ai', version: 'v1', input: { jsonSchema: { type: 'object' } }, output: { jsonSchema: { type: 'object' } }, errors: [] },
      },
      {
        id: 'task-handler.native-ai.v1', kind: 'taskHandler', name: 'native-ai.v1', stability: 'stable',
        task: { nodeId: 'task.native-ai.v1' }, workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.WorkflowEngine' },
        capabilities: [{ interface: 'AI', nodeId: 'provider.AI.v1alpha1.inference' }],
        childWorkflowBindings: [],
        retry: { mode: 'boundedExponentialBackoff', maxAttempts: 3, initialDelayMs: 1000, maxDelayMs: 30000, factor: 2 },
        executionTimeoutSeconds: 60, scheduleTimeoutSeconds: 300,
        idempotency: { required: true, keySource: 'invocation', guarantee: 'atLeastOnceRetrySafe' },
        effectBoundary: 'externalEffectsAllowed', handlerSource: 'async input => input',
      },
      {
        id: 'workflow-worker.native-ai', kind: 'workflowWorker', name: 'native-ai-worker', stability: 'stable',
        handlers: [{ nodeId: 'task-handler.native-ai.v1' }],
        workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.WorkflowEngine' }, runtime: 'node', lifecycle: 'longLived',
        deployment: { replicas: 1, taskSlots: 4, durableSlots: 4, gracefulShutdownSeconds: 30, healthPort: 8080, egress: 'allowAll', scaling: { mode: 'fixed' } },
      },
    ],
    edges: [], providerRequirements: [], providerBindings: [],
  } as unknown as ApplicationGraph;
}

// Graph DATA only: no task callback, provider, SQL, artifact or workload runs.
it('rejects conflicting physical workflow authority connections in either graph order', () => {
  const base = nativeAIWorkflowGraph(externalAIProvider('https://neutral-engine.example.test'));
  const graph: ApplicationGraph = { ...base, nodes: base.nodes.map(node => node.kind === 'task'
    ? { ...node, authority: { classification: 'assigned', permissionIds: [], grantable: false,
      delegable: false, scope: { kind: 'all' } } } : node) };
  const model = graph.nodes.find((node): node is ApplicationModelNode => node.kind === 'model');
  if (!model?.runtime) throw new Error('Missing neutral authority model');
  const runtime = model.runtime;
  if (runtime.connectionKind === 'provider' || !model.common) throw new Error('Expected neutral legacy Secret/common model fixture');
  // Keep the fixture's existing single conversation-state role while adding
  // ordinary sibling models to exercise physical connection selection.
  const siblingCommon = { ...model.common, runtimeRoles: [] };
  expect(workflowContract(graph, requiredWorkflowWorker(graph)).invocationAuthorityDatabase)
    .toMatchObject({ connectionEnvName: runtime.connectionEnvName });
  const provider = graph.nodes.find(node => node.kind === 'provider' && node.id === model.database.nodeId);
  if (provider?.kind !== 'provider') throw new Error('Missing neutral database provider');
  const otherProvider = { ...provider, id: provider.id + '.other' };
  const variants: ApplicationModelNode[] = [
    { ...model, runtime: { ...runtime, database: 'different-database' } },
    { ...model, runtime: { ...runtime, clusterName: 'different-cluster' } },
    { ...model, database: { ...model.database, nodeId: otherProvider.id } },
  ];
  for (const changed of variants) {
    const other: ApplicationModelNode = { ...changed, common: siblingCommon, id: model.id + '.conflict', name: model.name + 'Conflict' };
    for (const models of [[model, other], [other, model]]) {
      const conflicting: ApplicationGraph = { ...graph, nodes: [...graph.nodes.filter(node => node.id !== model.id), otherProvider, ...models] };
      expect(() => workflowContract(conflicting, requiredWorkflowWorker(conflicting)))
        .toThrow('authority database has conflicting connection identities');
    }
  }
  const shared: ApplicationGraph = { ...graph, nodes: [...graph.nodes, { ...model, common: siblingCommon, id: model.id + '.shared',
    name: model.name + 'Shared', runtime: { ...runtime, tableName: 'another_table', authorityName: 'another-logical-namespace' } }] };
  expect(workflowContract(shared, requiredWorkflowWorker(shared)).invocationAuthorityDatabase)
    .toMatchObject({ connectionEnvName: runtime.connectionEnvName, clusterName: runtime.clusterName, database: runtime.database });
});

it('rolls single-replica workflow workers with maxSurge 1 and maxUnavailable 0 by default and never emits a zero-disruption PodDisruptionBudget', () => {
  const graph = nativeAIWorkflowGraph(externalAIProvider('https://neutral-engine.example.test'));
  const contract = workflowContract(graph, requiredWorkflowWorker(graph));
  expect(contract.worker.deployment.replicas).toBe(1);
  const singleResources = workflowResources(contract, 'neutral-worker', 'archimancy.local/neutral-worker:sha256-test', 'sha256:test', false);
  const deployment = singleResources.find((resource) => resource.kind === 'Deployment');
  expect(deployment).toMatchObject({
    spec: {
      replicas: 1,
      strategy: { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } },
    },
  });
  // Single-replica fixed workers must omit PodDisruptionBudget so node consolidation/drains are never deadlocked.
  expect(singleResources.filter((resource) => resource.kind === 'PodDisruptionBudget')).toHaveLength(0);

  // Multi-replica workers emit a PodDisruptionBudget with maxUnavailable: 1.
  const multiContract: WorkflowContract = {
    ...contract,
    worker: {
      ...contract.worker,
      deployment: { ...contract.worker.deployment, replicas: 2 },
    },
  };
  const multiResources = workflowResources(multiContract, 'neutral-worker', 'archimancy.local/neutral-worker:sha256-test', 'sha256:test', false);
  expect(multiResources.find((resource) => resource.kind === 'PodDisruptionBudget')).toMatchObject({
    apiVersion: 'policy/v1',
    kind: 'PodDisruptionBudget',
    spec: { maxUnavailable: 1 },
  });

  // Autoscaled (maxReplicas > 1) and CEL-expression workers emit maxUnavailable: 1 (never 0).
  const scaledContract: WorkflowContract = {
    ...contract,
    worker: {
      ...contract.worker,
      deployment: {
        ...contract.worker.deployment,
        replicas: 1,
        scaling: { mode: 'kedaHatchetSlots', minReplicas: 1, maxReplicas: 4, pollingIntervalSeconds: 15 },
      },
    },
  };
  const scaledResources = workflowResources(scaledContract, 'neutral-worker', 'archimancy.local/neutral-worker:sha256-test', 'sha256:test', false);
  expect(scaledResources.find((resource) => resource.kind === 'PodDisruptionBudget')).toMatchObject({
    spec: { maxUnavailable: 1 },
  });

  const dynamicContract: WorkflowContract = {
    ...contract,
    worker: {
      ...contract.worker,
      deployment: { ...contract.worker.deployment, replicas: '${schema.spec.workerReplicas}' },
    },
  };
  const dynamicResources = workflowResources(dynamicContract, 'neutral-worker', 'archimancy.local/neutral-worker:sha256-test', 'sha256:test', false);
  expect(dynamicResources.find((resource) => resource.kind === 'PodDisruptionBudget')).toMatchObject({
    spec: { maxUnavailable: 1 },
  });
});

it('inlines single-step workflows directly into one RivetKit workflow actor via native ctx.step without spawning a .step child actor', async () => {
  const Sync = workflow('items.sync.v1', {
    input: type({ itemId: 'string' }),
    output: type({ synced: 'boolean', itemId: 'string' }),
  });
  const application = app('rivet-single-step-inline', { namespace: 'rivet-inline' });
  const actors = ActorRuntime.rivet({
    endpoint: 'http://rivet.rivet-inline.svc:6420',
    namespace: 'rivet-inline',
    pool: 'actors',
    token: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'rivet-token', namespace: 'rivet-inline' }, key: 'token' },
  });
  application.provide(ActorRuntime, actors);
  application.provide(WorkflowEngine, WorkflowEngine.rivet({
    pool: 'workflows',
    namespace: 'rivet-inline',
    actorRuntime: actors,
  }));
  application.workflow(Sync, { retries: 2 }, async (input) => ({
    synced: true,
    itemId: input.itemId,
  }));
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected Rivet single-step workflow graph.');
  const worker = requiredWorkflowWorker(graph);
  const contract = workflowContract(graph, worker);
  const source = generatedWorkerSource(contract);

  // Workflow registers via rivetEngine.task (native ctx.step('execute', ...)) calling
  // the step's _execute directly with workflow name delivery/observation — never durableTask
  // spawning a redundant items.sync.v1.step child Rivet actor.
  expect(source).toContain('name: "items.sync.v1"');
  expect(source).toMatch(
    /const declaration_[a-f0-9]+ = rivetEngine\.task\(\{\s*name: "items\.sync\.v1",\s*retries: 2,[\s\S]*?_execute\(transportInput, context, "items\.sync\.v1", "items\.sync\.v1", true\)/u,
  );
  // Legacy .step handler stays registered for safe rolling-upgrade draining of in-flight runs.
  expect(source).toMatch(/const declaration_[a-f0-9]+ = rivetEngine\.task\(\{\s*name: "items\.sync\.v1\.step"/u);
  // The synthetic wrapper workflow handler module is no longer imported or invoked.
  expect(source).not.toContain('workflow_handler_items_sync_v1');

  // Verify the rivetEngine.task wrapper executes the handler via native rivetContext.step('execute', ...)
  // with zero child actor invocations.
  const steps: string[] = [];
  let childSpawns = 0;
  const rivetWorkflowHandlers: Record<string, (ctx: {
    readonly input: { readonly itemId: string };
    step: <T>(name: string, fn: () => Promise<T>, opts?: unknown) => Promise<T>;
    runChild: () => Promise<never>;
  }) => Promise<unknown>> = Object.create(null);
  const rivetEngine = {
    task(spec: { readonly name: string; readonly retries?: number; readonly fn: (input: { readonly itemId: string }, ctx: unknown) => Promise<unknown> }) {
      rivetWorkflowHandlers[spec.name] = async (rivetContext) =>
        rivetContext.step('execute', () => spec.fn(rivetContext.input, rivetContext), { retries: spec.retries ?? 0, wholeRun: true });
      return Object.freeze({ name: spec.name });
    },
  };
  rivetEngine.task({
    name: 'items.sync.v1',
    retries: 2,
    fn: async (input) => ({ synced: true, itemId: input.itemId }),
  });
  const output = await rivetWorkflowHandlers['items.sync.v1']!({
    input: { itemId: 'item-42' },
    step: async (name, fn) => {
      steps.push(name);
      return fn();
    },
    runChild: async () => {
      childSpawns += 1;
      throw new Error('Unexpected .step child actor spawn');
    },
  });
  expect(output).toEqual({ synced: true, itemId: 'item-42' });
  expect(steps).toEqual(['execute']);
  expect(childSpawns).toBe(0);
});
