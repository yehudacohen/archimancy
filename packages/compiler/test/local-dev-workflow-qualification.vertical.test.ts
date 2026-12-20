// typecast-file-boundary: Execute only selected real generated declaration/helper statements over pure SDK factories/inert transports. No full module, provider admission, client initialization, process/listener or DEV activation.
import { HatchetClient } from '@hatchet-dev/typescript-sdk/v1/client/client.js';
import type { TaskWorkflowDeclaration } from '@hatchet-dev/typescript-sdk/v1/declaration.js';
import ts from 'typescript';
import { expect, it, vi } from 'vitest';
import { prepareLocalDevHatchetRootDispatch } from '../../runtime-hatchet/src/local-dev-worker-root.js';
import { bindLocalDevHatchetDispatchBarrier } from '../../runtime-hatchet/src/local-dev-dispatch-barrier.js';
import { inspectLocalDevHatchetCallbackDeclarations, prepareLocalDevHatchetCallbackDeclarations } from '../../runtime-hatchet/src/local-dev-worker-declarations.js';
import { createApplicationRequiredNativeEnvironment } from '../src/application-required-native-environment.js';
import { generatedLocalDevWorkflowQualificationSource } from '../src/application-workflows/source.js';
import { localDevWorkflowQualificationSpecifier } from '../src/application-workflows/local-dev-qualification.js';
import { localDevWorkflowContract } from './fixtures/local-dev-workflow-contract.js';
function deferred<T>() { let resolve!: (value: T) => void; const promise = new Promise<T>(yes => { resolve = yes; }); return { promise, resolve }; }
const generated = (mask = 15, callers = false) => generatedLocalDevWorkflowQualificationSource(localDevWorkflowContract(mask, callers), createApplicationRequiredNativeEnvironment());
it.each(Array.from({ length: 15 }, (_, index) => index + 1).flatMap(mask => [false, true].map(callers => ({ mask, callers }))))('prepares every qualified declaration mask=$mask callers=$callers before worker initialization', async ({ mask, callers }) => {
  const source = generated(mask, callers), module = ts.createSourceFile('qualification.ts', source, ts.ScriptTarget.Latest, true), lines: string[] = [], names: string[] = [];
  for (const statement of module.statements) {
    if (!ts.isVariableStatement(statement) || statement.declarationList.declarations.length !== 1) continue;
    const declaration = statement.declarationList.declarations[0]; if (!declaration || !ts.isIdentifier(declaration.name)) continue;
    if (['localDevRootDispatch', 'localDevDeclarationPreparation', 'localDevCallbacks'].includes(declaration.name.text)) { lines.push(statement.getText(module)); continue; }
    const call = declaration.initializer;
    if (call && ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) && ts.isIdentifier(call.expression.expression)
      && call.expression.expression.text === 'localDevDeclarationPreparation') { lines.push(statement.getText(module)); names.push(declaration.name.text); }
  }
  const client = Object.assign(Object.create(HatchetClient.prototype), { _config: {} }) as HatchetClient, held = deferred<object>();
  const execute = new Function('hatchet', 'prepareLocalDevHatchetRootDispatch', 'prepareLocalDevHatchetCallbackDeclarations', 'workflowDelivery', 'workflowTelemetryBoundary', 'runApplicationTelemetryBoundary', `${lines.join('\n')}\nreturn { candidate: localDevCallbacks, declarations: [${names.join(',')}] };`);
  const actual = execute(client, prepareLocalDevHatchetRootDispatch, prepareLocalDevHatchetCallbackDeclarations, () => ({ input: {}, metadata: {} }), () => ({}), () => held.promise) as { candidate: ReturnType<ReturnType<typeof prepareLocalDevHatchetCallbackDeclarations>['complete']>; declarations: TaskWorkflowDeclaration[] };
  expect(actual.candidate.callbackCount).toBe(names.length); expect(inspectLocalDevHatchetCallbackDeclarations(actual.candidate)).toEqual(actual.declarations);
  const promises = actual.declarations.map(declaration => {
    const task = [...declaration.definition._tasks, ...declaration.definition._durableTasks][0]; if (!task?.fn) throw new Error('NEUTRAL_TASK'); return task.fn({}, {} as never);
  });
  expect(actual.candidate.continuationObservation()).toMatchObject({ parents: { active: names.length }, unobservedContexts: 0 });
  held.resolve({ ok: true }); await Promise.all(promises);
  expect(await actual.candidate.join()).toMatchObject({ parents: { settled: names.length, active: 0 }, children: { started: 0 }, unobservedContexts: 0 });
  const imports = module.statements.filter(ts.isImportDeclaration).filter(value => ts.isStringLiteral(value.moduleSpecifier) && value.moduleSpecifier.text === localDevWorkflowQualificationSpecifier);
  expect(imports).toHaveLength(1);
  const completeAt = source.indexOf('const localDevCallbacks ='); const reproof = source.indexOf('inspectLocalDevHatchetCallbackDeclarations(localDevCallbacks);'); const workerAt = source.indexOf('const worker = await');
  expect(completeAt).toBeGreaterThan(source.indexOf('const localDevDeclarationPreparation =')); expect(reproof).toBeGreaterThan(completeAt); expect(workerAt).toBeGreaterThan(reproof);
  expect(source.lastIndexOf('inspectLocalDevHatchetCallbackDeclarations(localDevCallbacks);')).toBeLessThan(source.indexOf('const running = worker.start();'));
  expect(source.match(/inspectLocalDevHatchetCallbackDeclarations\(localDevCallbacks\);/g)).toHaveLength(2);
});
function helpers(candidate: ReturnType<ReturnType<typeof prepareLocalDevHatchetCallbackDeclarations>['complete']>) {
  const source = generated(), module = ts.createSourceFile('qualification.ts', source, ts.ScriptTarget.Latest, true);
  const selected = new Set(['childOptions','childInvocationMetadata','sdkWorkflowChildContractFailure','sdkWorkflowChildDurableFailure','continueAsNewRequest','spawnWorkflowChild','workflowContext','directWorkflowRuntime','resolveDeclaration','missing']);
  const body = module.statements.filter((value): value is ts.FunctionDeclaration => ts.isFunctionDeclaration(value) && Boolean(value.name && selected.has(value.name.text))).map(value => value.getText(module)).join('\n');
  // Inner admission/encoding/trace dependencies are inert. The exact emitted
  // alias selection, metadata inheritance, SDK call and witness route execute.
  return new Function('localDevCallbacks','authenticatedWorkflowMetadata','encodeHatchetWorkflowTransportInput','captureApplicationTelemetryContext','applicationWorkflowDeliveryProofMetadata','canonicalJsonV1String','applicationExecutionContractErrorFromMessage','directTaskEffectScope', `${body}\nreturn { workflowContext, directWorkflowRuntime };`)(
    candidate, (_name: string, _input: object, metadata: object) => metadata, (input: object) => input, () => undefined, Symbol('neutral-proof'), JSON.stringify, () => undefined, { getStore: () => undefined },
  ) as { workflowContext: (...args: unknown[]) => { task: (alias: string, input: object, options?: object) => Promise<object>; child: (alias: string, input: object, options?: object) => Promise<object> }; directWorkflowRuntime: (...args: unknown[]) => { run: (name: string, input: object, options?: object) => Promise<object> } };
}
it.each(['task','child','direct','task-effect'] as const)('routes the real generated %s helper through the same active parent across a root fence', async family => {
  const builder = prepareLocalDevHatchetCallbackDeclarations(Object.assign(Object.create(HatchetClient.prototype), { _config: {} }) as HatchetClient, { ordinary: [], durable: ['Parent'] });
  const gate = deferred<void>(), child = deferred<object>(); let invoke!: (context: object) => Promise<object>;
  const declaration = builder.durableTask({ name: 'Parent', fn: async (_input: unknown, context: object) => { await gate.promise; return invoke(context); } });
  const candidate = builder.complete(), source = helpers(candidate), context = { spawnChild: vi.fn(() => child.promise) }, registry = { Child: { name: 'Child' } };
  invoke = ctx => {
    if (family === 'direct' || family === 'task-effect') return source.directWorkflowRuntime(ctx, { idempotencyKey: 'parent-key' }, { Task: 'Child' }, {}, registry, family === 'task-effect').run('Child', { value: 1 }, { idempotencyKey: 'child-key' });
    const execution = source.workflowContext(ctx, 'Parent', { Task: 'Child' }, { Child: 'Child' }, {}, registry, { idempotencyKey: 'parent-key' });
    return family === 'task' ? execution.task('Task', { value: 1 }, { idempotencyKey: 'child-key' }) : execution.child('Child', { value: 1 }, { idempotencyKey: 'child-key' });
  };
  const fn = declaration.definition._durableTasks[0]?.fn; if (!fn) throw new Error('NEUTRAL_CALLBACK');
  const returned = fn({}, context as never), barrier = bindLocalDevHatchetDispatchBarrier({}); await barrier.fence(); gate.resolve();
  await vi.waitFor(() => expect(context.spawnChild).toHaveBeenCalledOnce());
  expect(context.spawnChild).toHaveBeenCalledWith(registry.Child, { value: 1 }, expect.objectContaining({ key: 'child-key' }));
  expect(candidate.continuationObservation()).toMatchObject({ parents: { active: 1 }, children: { active: 1, started: 1 }, unobservedContexts: 0 });
  let joined = false; const joining = candidate.join().then(value => { joined = true; return value; }); await Promise.resolve(); expect(joined).toBe(false);
  const output = { result: true }; child.resolve(output); expect(await returned).toBe(output);
  expect(await joining).toMatchObject({ children: { settled: 1, failed: 0 }, parents: { settled: 1 } }); await barrier.close();
});
it('keeps generated alias/authority refusals before child effects and preserves unclassified SDK rejection', async () => {
  const builder = prepareLocalDevHatchetCallbackDeclarations(Object.assign(Object.create(HatchetClient.prototype), { _config: {} }) as HatchetClient, { ordinary: ['Parent'], durable: [] });
  let invoke!: (context: object) => Promise<object>;
  const declaration = builder.task({ name: 'Parent', fn: async (_input: unknown, context: object) => invoke(context) }), candidate = builder.complete(), source = helpers(candidate), cause = new Error('neutral SDK failure');
  const context = { spawnChild: vi.fn(async () => { throw cause; }) };
  const execution = source.workflowContext(context, 'Parent', { Task: 'Child' }, {}, {}, {}, { trustedContext: { subject: 'parent' }, idempotencyKey: 'parent-key' });
  expect(() => execution.task('Missing', {})).toThrow('Unknown declared');
  expect(() => execution.task('Task', {}, { trustedContext: { subject: 'other' } })).toThrow('authority-override');
  expect(context.spawnChild).not.toHaveBeenCalled();
  invoke = () => execution.task('Task', {});
  const fn = declaration.definition._tasks[0]?.fn; if (!fn) throw new Error('NEUTRAL_CALLBACK');
  await expect(fn({}, context as never)).rejects.toBe(cause);
  expect(context.spawnChild).toHaveBeenCalledWith('Child', {}, expect.not.objectContaining({ key: 'parent-key' }));
  expect(await candidate.join()).toMatchObject({ children: { failed: 1 }, parents: { failed: 1 } });
});
it('refuses an empty qualification roster and a missing native reader registry', () => {
  const empty = localDevWorkflowContract(0, false);
  expect(() => generatedLocalDevWorkflowQualificationSource(empty, createApplicationRequiredNativeEnvironment())).toThrow('MEMBERSHIP_EMPTY');
  expect(() => generatedLocalDevWorkflowQualificationSource(localDevWorkflowContract(1, false), undefined as never)).toThrow('READER_REGISTRY_MISSING');
});


it('uses the exact generated gateway instance bound before any SDK root dispatch', async () => {
  const source = generated(15, true), module = ts.createSourceFile('qualification.ts', source, ts.ScriptTarget.Latest, true);
  const declarations = module.statements.filter((statement): statement is ts.VariableStatement => ts.isVariableStatement(statement) && statement.declarationList.declarations.length === 1)
    .filter(statement => { const name = statement.declarationList.declarations[0]?.name; return name && ts.isIdentifier(name) && ['localDevRootDispatch', 'gatewayRuntime'].includes(name.text); });
  expect(declarations).toHaveLength(2);
  const runId = deferred<string>(), runNoWait = vi.fn(async () => ({ runId: runId.promise }));
  const client = Object.assign(Object.create(HatchetClient.prototype), { _config: {}, runNoWait }) as HatchetClient;
  const wrongFactory = vi.fn(() => { throw new Error('UNBOUND_FACTORY_MUST_NOT_RUN'); });
  const result = new Function('hatchet','prepareLocalDevHatchetRootDispatch','createHatchetWorkflowRuntimeFromClient', `${declarations.map(value => value.getText(module)).join('\n')}\nreturn { root: localDevRootDispatch, gateway: gatewayRuntime };`)(client, prepareLocalDevHatchetRootDispatch, wrongFactory) as { root: ReturnType<typeof prepareLocalDevHatchetRootDispatch>; gateway: ReturnType<typeof prepareLocalDevHatchetRootDispatch>['gateway'] };
  expect(result.gateway).toBe(result.root.gateway); expect(wrongFactory).not.toHaveBeenCalled();
  await result.root.fenceRoots(); await expect(result.gateway.start('neutral.root.v1', {})).rejects.toThrow('DISPATCH_FENCED'); expect(runNoWait).not.toHaveBeenCalled();
  result.root.resumeRoots(); const pending = result.gateway.start('neutral.root.v1', {});
  await vi.waitFor(() => expect(runNoWait).toHaveBeenCalledOnce()); let joined = false; const fence = result.root.fenceRoots().then(value => { joined = true; return value; });
  await Promise.resolve(); expect(joined).toBe(false); runId.resolve('11111111-2222-4333-8444-555555555555');
  expect((await pending).id).toBe('11111111-2222-4333-8444-555555555555'); await fence;
  expect(result.root.acceptedRoots().entries[0]).toMatchObject({ phase: 'identified', runId: '11111111-2222-4333-8444-555555555555' }); await result.root.closeDispatch();
  expect(source.indexOf('const localDevRootDispatch =')).toBeLessThan(source.indexOf('const gatewayRuntime ='));
  expect(source.indexOf('const gatewayRuntime =')).toBeLessThan(source.indexOf('const gatewayServer = createServer'));
});
