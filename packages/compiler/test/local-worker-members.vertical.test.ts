// typecast-file-boundary: neutral graph nodes are partial literals of the closed node unions; the detached module is evaluated as the worker's provider loads it.
// Generated callback factories (task handlers, before-commit policies) are replaceable in place
// when they use helpers: the detached factory takes its module's import values by name.
import type { ApplicationGraph, ApplicationGraphNode } from '@archimancy/core';
import { expect, it } from 'vitest';
import { generatedCallbackFactoryModule } from '../src/application-callback-module.js';
import { localWorkerMember } from '../src/local-worker-members.js';

const resolveDir = '/neutral/app/src';
const dependencies = (source: string) => ({ source, resolveDir });
const helpers = `import { shout } from './text.js';
import type { Unused } from './types.js';
const prefix = 'task';
function label(value: string): string { return prefix + ':' + shout(value); }`;
const task = (handlerSource: string, helperSource = helpers) => ({
  id: 'handler.label', kind: 'taskHandler', name: 'label', stability: 'stable', task: { nodeId: 'task.label' },
  workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.engine' }, capabilities: [], childWorkflowBindings: [],
  retry: { mode: 'boundedExponentialBackoff', maxAttempts: 1, initialDelayMs: 1, maxDelayMs: 1, factor: 2 },
  executionTimeoutSeconds: 60, scheduleTimeoutSeconds: 60, idempotency: { required: true, keySource: 'invocation', guarantee: 'atLeastOnceRetrySafe' },
  effectBoundary: 'externalEffectsAllowed', handlerSource, handlerDependencies: dependencies(helperSource),
}) as unknown as ApplicationGraphNode;
const graph = { nodes: [] } as unknown as ApplicationGraph;

async function load(module: string, values: readonly unknown[]) {
  const imported: { default: (...values: unknown[]) => (bindings?: object) => (input: string) => string } =
    // static-import-exception: the test evaluates generated member source from a data URL.
    await import(`data:text/javascript;base64,${Buffer.from(module).toString('base64')}`);
  return imported.default(...values);
}

it('detaches a task handler that uses an imported helper and a same-module helper', async () => {
  const member = localWorkerMember('worker.neutral', task('async input => label(input)'), graph);
  if (!member) throw new Error('Expected a replaceable task handler');
  // Only value imports are parameters; the type import is elided as the bundler elides it.
  expect(member.callback.bindingNames).toEqual(['shout']);
  const factory = await load(member.callback.module, [(value: string) => value.toUpperCase()]);
  expect(await factory({})('ada')).toBe('task:ADA');
});

it('keeps the compatibility across body and same-module helper edits, and changes it with the imports', () => {
  const original = localWorkerMember('worker.neutral', task('async input => label(input)'), graph);
  const body = localWorkerMember('worker.neutral', task("async input => label(input) + '!'"), graph);
  const helper = localWorkerMember('worker.neutral', task('async input => label(input)', helpers.replace("'task'", "'job'")), graph);
  // An import the callback never reaches is not part of its module; one it uses is.
  const unused = localWorkerMember('worker.neutral', task('async input => label(input)',
    helpers.replace("import { shout } from './text.js';", "import { shout, whisper } from './text.js';")), graph);
  const imports = localWorkerMember('worker.neutral', task('async input => label(input)',
    helpers.replace("import { shout } from './text.js';", "import { shout, whisper } from './text.js';").replace('shout(value)', 'whisper(shout(value))')), graph);
  expect(unused?.compatibilityId).toBe(original?.compatibilityId);
  expect(new Set([original, body, helper].map(member => member?.compatibilityId)).size).toBe(1);
  expect(new Set([original, body, helper].map(member => member?.callback.digest)).size).toBe(3);
  expect(imports?.compatibilityId).not.toBe(original?.compatibilityId);
});

it('exports the same import values the detached factory names', () => {
  const module = generatedCallbackFactoryModule({ source: 'async input => label(input)', dependencies: dependencies(helpers),
    injectedIdentifiers: [], exportName: 'createHandler', memberImports: true });
  expect(module).toContain('export const createHandlerMemberImports = ');
  expect(module).toContain('values.push(shout); names.push("shout");');
  expect(module).not.toContain('values.push(Unused)');
});

it('leaves a signal-waiting task to the compiled generation', () => {
  const waiting = { ...task('async input => label(input)'), signalBindings: [{ alias: 'approval' }] } as unknown as ApplicationGraphNode;
  expect(localWorkerMember('worker.neutral', waiting, graph)).toBeUndefined();
});
