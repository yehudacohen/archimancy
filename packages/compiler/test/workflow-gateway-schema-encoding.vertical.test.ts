import { createApplicationRequiredNativeEnvironment } from '../src/application-required-native-environment.js';
import { createHash } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import { gunzipSync } from 'node:zlib';
import { app, applicationGraphFor, WorkflowEngine, WorkflowGateway } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { normalizeSchema } from '@archimancy/sdk';
import { applicationDeploymentGraphForImplementationPlan } from '@archimancy/deployment-compiler';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { requireApplicationWorkflowGatewayRuntimeBinding } from '../src/application-workflow-gateway-provider.js';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { generatedWorkerSource } from '../src/application-workflows/source.js';

it('encodes complete admitted gateway schemas once without changing filtering or validation', () => {
  const application = app('schema-encoding');
  application.provide(WorkflowEngine, WorkflowEngine.hatchet({ namespace: 'schema-encoding' }));
  application.profile('local', profile => profile.provide(WorkflowGateway, WorkflowGateway.local()));
  for (const name of ['record.check.v1', 'record.copy.v1', 'record.hidden.v1']) {
    application.workflow(name, { input: type({ id: 'string' }), output: type({ id: 'string' }) }, async input => input);
  }
  const authoredGraph = applicationGraphFor(application.composition);
  if (!authoredGraph) throw new Error('Missing neutral workflow graph');
  const graph = applicationDeploymentGraphForImplementationPlan(authoredGraph, application.implementationPlan('local'));
  const schema = { type: 'object', required: ['id', 'nested'], additionalProperties: false,
    properties: { id: { type: 'string', minLength: 1 }, nested: { type: 'object', required: ['count'],
      properties: { count: { type: 'integer', minimum: 1 }, '$odd.key': { enum: ['alpha', 'beta'] } }, additionalProperties: false } },
    $defs: Object.fromEntries(Array.from({ length: 80 }, (_, index) => [`entry-${index}`, {
      type: 'object', properties: { note: { type: 'string', description: 'A repeated neutral schema description for offline validation.' } },
    }])),
  };
  // Labelled schema fixture: preserve authored JSON constraints through the real contract/emitter.
  const shaped = { ...graph, nodes: graph.nodes.map(node => node.kind === 'workflow'
    ? { ...node, contract: { ...node.contract, input: { ...node.contract.input, jsonSchema: schema }, output: { ...node.contract.output, jsonSchema: schema } } } : node) };
  const worker = shaped.nodes.find(node => node.kind === 'workflowWorker');
  if (worker?.kind !== 'workflowWorker') throw new Error('Missing neutral worker');
  const names = ['record.check.v1', 'record.copy.v1'];
  const contract = workflowContract(shaped, worker, undefined, undefined, [{ nodeId: 'server.api', operator: 'api',
    namespace: 'schema-encoding', serviceAccount: 'api', contracts: names }], undefined, 'local', requireApplicationWorkflowGatewayRuntimeBinding(shaped));
  const source = generatedWorkerSource(contract, 'local', createApplicationRequiredNativeEnvironment());
  const parsed = ts.createSourceFile('worker.ts', source, ts.ScriptTarget.Latest, true);
  const expected = Object.fromEntries(names.map(name => [name, schema]));
  for (const name of ['gatewayInputSchemas', 'gatewayOutputSchemas']) {
    const declaration = parsed.statements.filter(ts.isVariableStatement).flatMap(statement => [...statement.declarationList.declarations])
      .find(candidate => ts.isIdentifier(candidate.name) && candidate.name.text === name);
    if (!declaration?.initializer) throw new Error('Missing emitted schema initializer');
    const expression = declaration.initializer.getText(parsed);
    const evaluate = (text: string) => runInNewContext(text, { Buffer, generatedJsonHash: createHash, generatedJsonInflate: gunzipSync });
    const decoded = evaluate(expression);
    expect(JSON.stringify(decoded)).toBe(JSON.stringify(expected));
    expect(decoded['record.hidden.v1']).toBeUndefined();
    expect(expression).toContain('GENERATED_JSON_DIGEST_MISMATCH');
    expect(expression.length).toBeLessThan(JSON.stringify(expected).length / 2);
    const digest = createHash('sha256').update(JSON.stringify(expected)).digest('hex');
    expect(() => evaluate(expression.replace(digest, '0'.repeat(64)))).toThrow('GENERATED_JSON_DIGEST_MISMATCH');
    for (const contractName of names) {
      const validator = normalizeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema' }, schema: decoded[contractName] }, contractName);
      expect(validator.validate({ id: 'one', nested: { count: 2, '$odd.key': 'beta' } }).ok).toBe(true);
      expect(validator.validate({ id: 'one', nested: { count: 0 } }).ok).toBe(false);
      expect(validator.validate({ id: 'one', nested: { count: 2, '$odd.key': 'other' } }).ok).toBe(false);
    }
  }
});
