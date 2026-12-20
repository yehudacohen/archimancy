import { runInNewContext } from 'node:vm';
import { app, applicationGraphFor, WorkflowEngine } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { expect, it } from 'vitest';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { generatedWorkerSource } from '../src/application-workflows/source.js';

it('emits retained action bindings into executable workflow signal definitions', () => {
  const application = app('bound-worker', { namespace: 'bound-worker' });
  application.provide(WorkflowEngine, WorkflowEngine.hatchet({ namespace: 'bound-worker' }));
  application.database.postgres('primary', { schema: {} });
  const payload = type({ recordId: 'string', revision: 'string' });
  application.workflow.signal('review.v1', {
    input: payload, actions: { approve: payload },
    actionBindings: { approve: { recordId: 'recordId', revision: 'revision' } },
  });
  application.workflow('review-record.v1', { input: payload, output: type({ ok: 'boolean' }) }, async () => ({ ok: true }));
  const original = applicationGraphFor(application.composition);
  if (!original) throw new Error('Expected graph.');
  const stream = original.nodes.find(node => node.kind === 'stream' && node.signal?.id === 'review.v1');
  if (stream?.kind !== 'stream' || !stream.signal) throw new Error('Expected signal stream.');
  const signal = stream.signal;
  const action = signal.actions.find(action => action.name === 'approve');
  if (!action) throw new Error('Expected approve schema, identical to issuance input in this fixture.');
  const binding = { ...signal, alias: 'Review', input: action.schema };
  const graph = { ...original, nodes: original.nodes.map(node => node.kind === 'taskHandler' || node.kind === 'workflowHandler'
    ? { ...node, signalBindings: [binding] } : node) };
  const worker = graph.nodes.find(node => node.kind === 'workflowWorker');
  if (worker?.kind !== 'workflowWorker') throw new Error('Expected worker.');
  const catalog = compileApplicationOperationCatalog(graph);
  const contract = workflowContract(graph, worker, catalog);
  const source = generatedWorkerSource(contract);
  const start = source.indexOf('const signalDefinitions = Object.freeze({');
  const end = source.indexOf('const signalIssueOperations =', start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const definitions = runInNewContext(`${source.slice(start, end)}; signalDefinitions`);
  expect(definitions['review.v1'].actionBindings).toEqual({ approve: { recordId: 'recordId', revision: 'revision' } });
});
