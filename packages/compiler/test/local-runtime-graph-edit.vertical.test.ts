import type { ApplicationGraph } from '@archimancy/core';
import { expect, it } from 'vitest';
import { localWorkerMember } from '../src/local-worker-members.js';
import { localRuntimeGraphEditIdentity } from '../src/pipeline/local-runtime-graph-edit.js';
import { publicSurfaceAuthorityGraph } from './fixtures/public-surface-authority-graph.js';

it('separates command callback bytes from the operation, bindings and authority', () => {
  const graph = publicSurfaceAuthorityGraph();
  const command = graph.nodes.find(node => node.kind === 'commandHandler');
  if (!command) throw new Error('Missing neutral command');
  const withCommand = (patch: Partial<typeof command>): ApplicationGraph => ({
    ...graph, nodes: graph.nodes.map(node => node === command ? { ...command, ...patch } : node),
  });
  const baseline = localRuntimeGraphEditIdentity(graph);
  const edited = localRuntimeGraphEditIdentity(withCommand({ handlerSource: 'async () => ({ id: "edited" })' }));
  const structural = localRuntimeGraphEditIdentity(withCommand({
    ordering: command.ordering === 'serial' ? 'concurrent' : 'serial',
  }));
  expect(edited.structure).toBe(baseline.structure);
  expect(edited.byNode.get(command.id)).not.toBe(baseline.byNode.get(command.id));
  expect(structural.structure).not.toBe(baseline.structure);
  expect(structural.byNode.get(command.id)).toBe(baseline.byNode.get(command.id));
});

it('offers a before-commit callback, with its imports as named parameters, as a detachable member factory', () => {
  const graph = publicSurfaceAuthorityGraph();
  const found = graph.nodes.find(node => node.kind === 'commandHandler');
  if (!found) throw new Error('Missing neutral command');
  const command = { ...found, transaction: { ...found.transaction, modelBindings: [] } };
  const original = localWorkerMember('processor.fixture', { ...command, beforeCommit: { source: 'async input => input.id' } }, graph);
  const edited = localWorkerMember('processor.fixture', { ...command, beforeCommit: { source: 'async input => input.id.toUpperCase()' } }, graph);
  const imported = localWorkerMember('processor.fixture', { ...command, beforeCommit: { source: 'async input => format(input)',
    dependencies: { source: "import { format } from './format.js';", resolveDir: '/neutral/app' } } }, graph);
  expect(original?.compatibilityId).toEqual(edited?.compatibilityId);
  expect(original?.callback.digest).not.toEqual(edited?.callback.digest);
  expect(imported?.callback.bindingNames).toEqual(['format']);
  expect(imported?.compatibilityId).not.toEqual(original?.compatibilityId);
});
