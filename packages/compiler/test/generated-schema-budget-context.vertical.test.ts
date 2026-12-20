// Actual source generators, then isolated execution of their emitted schema
// functions over the real SDK/copier. No bundler, Worker, process or provider.
// Whole-entry imports/startup and the other five emitter families remain gates.
import { runInNewContext } from 'node:vm';
import { actor, app, applicationGraphFor, WorkflowEngine, WorkflowGateway } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { createApplicationSchemaValidationFailure } from '@archimancy/archimancy/schema-validation-runtime';
import { applicationDeploymentGraphForImplementationPlan } from '@archimancy/deployment-compiler';
import { normalizeSchema } from '@archimancy/sdk/schema-runtime';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { generatedApplicationFetchGatewayModules } from '../src/application-fetch-gateway/index.js';
import { createApplicationRequiredNativeEnvironment } from '../src/application-required-native-environment.js';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { generatedWorkerSource } from '../src/application-workflows/source.js';

const schema = { $defs: { value: { anyOf: [{ type: 'null' }, { type: 'boolean' }, { type: 'number' }, { type: 'string' },
  { type: 'array', items: { $ref: '#/$defs/value' } }, { type: 'object', additionalProperties: { $ref: '#/$defs/value' } }] } },
  anyOf: [...Array.from({ length: 64 }, () => ({ allOf: [{ $ref: '#/$defs/value' }, { not: {} }] })), { type: 'object' }] };
const input = { records: Array.from({ length: 1000 }, () => 1) };
function thrown(run: () => unknown): unknown { try { run(); } catch (error) { return error; } throw new Error('NEUTRAL_EXPECTED_REFUSAL'); }
const measured = { code: 'SCHEMA_VALIDATION_BUDGET_EXHAUSTED', context: { schemaValidation: {
  phase: 'validation', reason: 'evaluations', valueNodes: 1002, measurementComplete: true,
} } };
function emittedFunctions(source: string, names: readonly string[]) {
  const tree = ts.createSourceFile('neutral.generated.js', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
  const imports = tree.statements.filter(ts.isImportDeclaration).filter(node => ts.isStringLiteral(node.moduleSpecifier)
    && node.moduleSpecifier.text === '@archimancy/archimancy/schema-validation-runtime');
  expect(imports).toHaveLength(1);
  const imported = imports.flatMap(node => { const bindings = node.importClause?.namedBindings;
    return bindings && ts.isNamedImports(bindings) ? bindings.elements.filter(binding => !binding.isTypeOnly && binding.name.text === 'createApplicationSchemaValidationFailure') : []; });
  expect(imported).toHaveLength(1);
  const functions = names.map(name => {
    const declaration = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === name);
    if (!declaration) throw new Error('NEUTRAL_EMITTED_VALIDATOR_MISSING');
    return declaration.getText(tree);
  });
  // The emitted validators share one module-level compiled-schema cache.
  return runInNewContext(`${functions.join('\n')}\n({${names.join(',')}})`, {
    normalizeSchema, createApplicationSchemaValidationFailure, compiledWorkflowSchemas: new WeakMap(),
  });
}
it('keeps closed fields in the actual generated workflow validator without changing valid or invalid outcomes', () => {
  const application = app('neutral-workflow-schema');
  application.provide(WorkflowEngine, WorkflowEngine.hatchet({ namespace: 'neutral-workflow-schema' }));
  application.profile('local', profile => profile.provide(WorkflowGateway, WorkflowGateway.local()));
  application.workflow('neutral.check.v1', { input: type({ id: 'string' }), output: type({ id: 'string' }) }, async value => value);
  const authored = applicationGraphFor(application.composition); if (!authored) throw new Error('Missing neutral graph');
  const graph = applicationDeploymentGraphForImplementationPlan(authored, application.implementationPlan('local'));
  const worker = graph.nodes.find(node => node.kind === 'workflowWorker'); if (worker?.kind !== 'workflowWorker') throw new Error('Missing neutral worker');
  const source = generatedWorkerSource(workflowContract(graph, worker), 'local', createApplicationRequiredNativeEnvironment());
  const { validate } = emittedFunctions(source, ['validate']);
  expect(thrown(() => validate(schema, input, 'neutral.input'))).toMatchObject(measured);
  const value = { id: 'one' }; expect(validate({ type: 'object' }, value, 'neutral.input')).toBe(value);
  const invalid = thrown(() => validate({ type: 'string' }, 42, 'neutral.input'));
  expect(invalid).toMatchObject({ code: 'SCHEMA_INVALID', message: expect.stringContaining('archimancy-workflow-schema-invalid: neutral.input:') });
  expect(Object.getOwnPropertyDescriptor(Object(invalid), 'context')?.value).toEqual({});
});
it('keeps closed fields in the actual Fetch actor-key validator before its existing nonempty-string check', () => {
  const application = app('neutral-actor-schema');
  const Counter = application.actor('neutral-counter.v1', { key: type('string'), state: type({ count: 'number' }),
    protocol: { increment: actor.command({ input: type({ by: 'number' }), output: type({ count: 'number' }) }) } });
  Counter.on.initialize(() => ({ count: 0 }));
  Counter.on.increment(async (_current, value) => ({ count: value.by }));
  const graph = applicationGraphFor(application.composition); if (!graph) throw new Error('Missing neutral actor graph');
  const source = generatedApplicationFetchGatewayModules(graph)?.files['gateway.generated.ts']; if (!source) throw new Error('Missing neutral Fetch source');
  const { runtimeActorKeySchema } = emittedFunctions(source, ['runtimeJsonSchema', 'runtimeActorKeySchema']);
  expect(thrown(() => runtimeActorKeySchema(schema, 'neutral.key').assert(input))).toMatchObject(measured);
  expect(runtimeActorKeySchema({ type: 'string' }, 'neutral.key').assert('one')).toBe('one');
  const invalid = thrown(() => runtimeActorKeySchema({ type: 'string' }, 'neutral.key').assert(42));
  expect(invalid).toMatchObject({ code: 'SCHEMA_INVALID' });
  expect(Object.getOwnPropertyDescriptor(Object(invalid), 'context')?.value).toEqual({});
  expect(() => runtimeActorKeySchema({ type: 'string' }, 'neutral.key').assert('')).toThrow('neutral.key must be a non-empty string.');
});
