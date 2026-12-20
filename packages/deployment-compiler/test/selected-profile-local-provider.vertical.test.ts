// typecast-file-boundary: This test augments an authored graph with a legacy
// selection descriptor and verifies physical lowering after node-kind checks.
import type { ApplicationGraph, ApplicationProviderNode } from '@archimancy/core';
import { type } from 'arktype';
import { expect, it } from 'vitest';
import { app, applicationGraphFor, Database, TransactionalDatabase } from '../../archimancy/src/index.js';
import { applicationImplementationGraphSelection, resolveApplicationProviderForTarget } from '../src/index.js';

function fixture() {
  const application = app('selected-local', { spec: type({}), status: type({ ready: 'boolean' }) });
  const Primary = TransactionalDatabase.named('primary');
  const database = Database.postgres.local();
  const binding = application.provide(Primary, database);
  application.model('Record', { spec: type({ id: 'string' }), database: binding });
  application.profile('local', profile => profile.provide(Primary, database));
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing semantic graph');
  const primary = graph.nodes.find((node): node is ApplicationProviderNode =>
    node.kind === 'provider' && node.interface === 'TransactionalDatabase' && node.id.includes('primary'));
  if (!primary) throw new Error('Missing named database provider');
  const legacy = {
    apiVersion: 'archimancy.profileProvider/v1alpha1',
    branches: [{ variant: 'starter', implementation: 'postgres', config: { kind: 'postgres', name: 'legacy-only' } }],
  } as const;
  const semantic: ApplicationGraph = { ...graph, nodes: graph.nodes.map(node => node.id === primary.id
    ? { ...primary, implementation: 'application-provider-selection', config: { ...primary.config, profile: legacy } }
    : node) };
  const authored = semantic.nodes.find((node): node is ApplicationProviderNode => node.kind === 'provider' && node.id === primary.id);
  if (!authored) throw new Error('Missing authored profile provider');
  const plan = application.implementationPlan('local');
  const selected = applicationImplementationGraphSelection(semantic, plan).graph;
  const physical = selected.nodes.find((node): node is ApplicationProviderNode => node.kind === 'provider' && node.id === primary.id);
  if (!physical) throw new Error('Missing selected provider');
  const context = { graph: selected, target: 'local' as const, profile: 'local', instance: 'local', strategy: 'direct' as const,
    connection: { provider: 'local', cluster: 'local', digest: `sha256:${'0'.repeat(64)}` }, installationSpec: {} };
  return { primary, authored, physical, selected, context };
}

it('local physical planning honors the concrete assembly provider, not an inactive legacy profile', () => {
  const { authored, physical, context } = fixture();
  expect(physical.implementation).toBe('local-postgres');
  expect(physical.config?.profile).toBeDefined();
  expect(resolveApplicationProviderForTarget(physical, context).implementation).toBe('local-postgres');
  expect(resolveApplicationProviderForTarget(authored, { ...context, profile: 'starter' }).implementation).toBe('postgres');
  expect(() => resolveApplicationProviderForTarget(physical, { ...context, profile: 'starter' }))
    .toThrow(/selected assembly profile local.*requested starter/u);
});
