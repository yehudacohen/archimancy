// typecast-file-boundary: adversarial serialized plans are narrowed solely to prove that portable shape cannot recreate an identity grant.
import { type ApplicationGraph, type ApplicationImplementationPlan, applicationGraphMetadataProperty } from '@archimancy/core';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { app, applicationGraphFor, Database, EventLog, TransactionalDatabase } from '../src/index.js';
import { validateApplicationImplementationProviderAuthority } from '../src/application-profile-authority-validation.js';

function fixture() {
  const application = app('authority-owner');
  const Primary = TransactionalDatabase.named('primary');
  const definition = application.profile('local', profile => profile.provide(Primary, Database.postgres.local()));
  application.profile('other', profile => profile.provide(Primary, Database.postgres.local()));
  application.provide(EventLog, EventLog.jetStream({ name: 'fixture-events' }));
  const rows = pgTable('authority_records', { id: text('id').primaryKey() });
  const database = application.database.bind('records', {
    provider: application.inject(Primary), schema: { rows }, migrations: { path: './migrations' },
  });
  application.model(rows, { name: 'Row', database });
  const graph = applicationGraphFor(application);
  if (!graph) throw new Error('Missing source graph.');
  const plan = application.implementationPlan('local');
  const binding = plan.bindings.find(candidate => candidate.capability.interface === 'TransactionalDatabase@v1alpha1');
  const provider = graph.nodes.find(node => node.kind === 'provider' && node.interface === 'TransactionalDatabase');
  if (!binding || !provider) throw new Error('Missing binding/provider.');
  return { application, definition, graph, plan, binding, provider };
}

it('keeps identical public reads idempotent and authenticates graph and composition projections', () => {
  const current = fixture();
  const validate = (subject: object, plan = current.plan) => validateApplicationImplementationProviderAuthority(
    plan, subject, current.provider.id, current.binding.id,
  );
  expect(validate(current.graph)).toEqual([]);
  expect(current.application.implementationPlan('local')).toBe(current.plan);
  current.application.implementationPlan('other');
  expect(current.application.implementationPlan('local')).toBe(current.plan);
  expect(validate(current.graph)).toEqual([]);
  const composition = current.application.composition;
  const graph = applicationGraphFor(composition);
  if (!graph) throw new Error('Missing composition graph.');
  expect(validate(graph)).toEqual([]);
  expect(validate(composition)).toEqual([]);
  expect(validate(structuredClone(current.graph))).not.toEqual([]);
  expect(validate(current.graph, structuredClone(current.plan))).not.toEqual([]);
  expect(validate(current.graph, current.definition.plan())).not.toEqual([]);
  expect(validate(current.graph, JSON.parse(JSON.stringify(current.plan)) as ApplicationImplementationPlan)).not.toEqual([]);
  const fake = { get [applicationGraphMetadataProperty]() { return graph; } };
  expect(validate(fake)).not.toEqual([]);
  expect(validate(fixture().graph)).not.toEqual([]);
  expect(validateApplicationImplementationProviderAuthority(current.plan, current.graph, 'other-provider', current.binding.id)).not.toEqual([]);
  expect(validateApplicationImplementationProviderAuthority(current.plan, current.graph, current.provider.id, 'other-binding')).not.toEqual([]);
  expect(Object.isFrozen(current.plan.implementations[0]?.configuration)).toBe(true);
});

it('revokes earlier plans/graphs on a current catalog configuration change without reviving old handles', () => {
  const current = fixture();
  const validate = () => validateApplicationImplementationProviderAuthority(
    current.plan, current.graph, current.provider.id, current.binding.id,
  );
  expect(validate()).toEqual([]);
  // The existing catalog exposes readonly resolution data. Even adversarial
  // runtime mutation of that input must invalidate previously issued handles.
  const declaration = current.definition.resolutionInput.declarations[0];
  if (!declaration) throw new Error('Missing declaration.');
  Reflect.set(declaration, 'configuration', { kind: 'local-postgres', retention: 'delete' });
  expect(validate()).not.toEqual([]);
  const successor = current.application.implementationPlan('local');
  expect(successor).not.toBe(current.plan);
  const graph = applicationGraphFor(current.application);
  if (!graph) throw new Error('Missing successor graph.');
  expect(validateApplicationImplementationProviderAuthority(successor, graph, current.provider.id, current.binding.id)).toEqual([]);
  expect(validate()).not.toEqual([]);
  expect(current.application.implementationPlan('local')).toBe(successor);
});

it('rejects a mutated portable graph and keeps owner-generation invalidation separate from public metadata', () => {
  const current = fixture();
  const provider = current.graph.nodes.find(node => node.id === current.provider.id);
  if (provider?.kind !== 'provider') throw new Error('Missing provider.');
  const original = provider.config;
  Reflect.set(provider, 'config', { forged: true });
  expect(validateApplicationImplementationProviderAuthority(current.plan, current.graph, current.provider.id, current.binding.id)).not.toEqual([]);
  Reflect.set(provider, 'config', original);
  expect(validateApplicationImplementationProviderAuthority(current.plan, current.graph, current.provider.id, current.binding.id)).not.toEqual([]);
  const clean = fixture();
  clean.application.provide(EventLog, EventLog.jetStream({ name: 'replacement-events' }));
  expect(validateApplicationImplementationProviderAuthority(clean.plan, clean.graph, clean.provider.id, clean.binding.id)).not.toEqual([]);
  const successor = clean.application.implementationPlan('local');
  expect(successor).not.toBe(clean.plan);
  expect(clean.application.implementationPlan('local')).toBe(successor);
});

it('authenticates a graph without emitting its deferred contract schemas, and still detects a replaced one', () => {
  const current = fixture();
  const validate = (subject: object) => validateApplicationImplementationProviderAuthority(current.plan, subject, current.provider.id, current.binding.id);
  const command = current.graph.nodes.find(node => node.kind === 'command' && node.name === 'models.Row.create.v1');
  if (command?.kind !== 'command') throw new Error('Missing generated create command.');
  expect(validate(current.graph)).toEqual([]);
  // Emitting the schema afterwards does not change what the grant authenticated, and the emitted schema is immutable.
  const emitted = command.contract.input.jsonSchema;
  expect(Object.isFrozen(emitted)).toBe(true);
  expect(Reflect.set(emitted, 'type', 'string')).toBe(false);
  expect(validate(current.graph)).toEqual([]);
  // Replacing the contract schema is a changed graph.
  Reflect.set(command.contract, 'input', { kind: 'declared', runtime: 'arktype', jsonSchema: emitted });
  expect(validate(current.graph)).not.toEqual([]);
});

it.each([
  { detected: 'graph', kind: 'changed', forged: true },
  { detected: 'composition', kind: 'changed', forged: true },
  { detected: 'graph', kind: 'unsupported canonical', forged: 1n },
  { detected: 'composition', kind: 'unsupported canonical', forged: 1n },
] as const)('revokes all old projections for $kind input detected through the $detected', ({ detected, forged }) => {
  const current = fixture();
  const composition = current.application.composition;
  const graph = Reflect.get(composition, applicationGraphMetadataProperty) as ApplicationGraph;
  const derived = applicationGraphFor(composition);
  if (!derived) throw new Error('Missing derived graph.');
  const subjects = { graph, composition, derived };
  const validate = (subject: object, plan = current.plan) => validateApplicationImplementationProviderAuthority(
    plan, subject, current.provider.id, current.binding.id,
  );
  for (const subject of Object.values(subjects)) expect(validate(subject)).toEqual([]);
  const provider = graph.nodes.find(node => node.id === current.provider.id);
  if (provider?.kind !== 'provider') throw new Error('Missing attached provider.');
  const original = provider.config;
  Reflect.set(provider, 'config', { ...original, forged });
  expect(validate(subjects[detected])).not.toEqual([]);
  Reflect.set(provider, 'config', original);
  for (const subject of Object.values(subjects)) expect(validate(subject)).not.toEqual([]);
  const successor = current.application.implementationPlan('local');
  const freshGraph = applicationGraphFor(current.application);
  if (!freshGraph) throw new Error('Missing fresh source-owned graph.');
  expect(successor).not.toBe(current.plan);
  expect(validate(freshGraph, successor)).toEqual([]);
  // Rechecking stale handles must not revoke the newly issued generation.
  for (const subject of Object.values(subjects)) expect(validate(subject)).not.toEqual([]);
  expect(validate(freshGraph, successor)).toEqual([]);
  expect(current.application.implementationPlan('local')).toBe(successor);
});
