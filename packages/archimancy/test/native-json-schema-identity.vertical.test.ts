import { readFileSync } from 'node:fs';
import { type } from 'arktype';
import { jsonb, pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { emitArkTypeStructuralJsonSchema } from '@archimancy/sdk';
// These declarations emit Kubernetes resources: install the TypeKro emission the package root installs.
import '../src/application-deployment-typekro.js';
import { app, applicationGraphFor } from '../src/application.js';
import { promoteDrizzleTable } from '../src/native-models.js';

function table() {
  return pgTable('neutral_documents', {
    id: text('id').primaryKey(),
    payload: jsonb('payload').notNull(),
  });
}

function promoted() {
  const documents = table();
  return promoteDrizzleTable(documents, {
    name: 'NeutralDocument', database: 'neutral', schema: { documents },
  });
}

function emit() {
  const model = promoted();
  return ['select', 'insert', 'update'].map(kind => {
    const schema = kind === 'select' ? model.$model.schema.select
      : kind === 'insert' ? model.$model.schema.insert : model.$model.schema.update;
    return emitArkTypeStructuralJsonSchema(schema);
  });
}

it('stabilizes delegated JSON-column schemas across unrelated type allocations', () => {
  const before = emit();
  for (let index = 0; index < 12; index++) type({ [`neutralPadding${index}`]: 'string' });
  const after = emit();
  expect(after).toEqual(before);
  for (const schema of after) {
    expect(Object.keys(schema.$defs ?? {})).toEqual(expect.arrayContaining(['archimancyDefinition0']));
    expect(JSON.stringify(schema)).not.toMatch(/#\/\$defs\/(?:type|union|intersection)\d+/u);
  }
});

it('retains the strict JSON predicate and delegated structural emitter options', () => {
  const model = promoted();
  const payload = { values: [null, true, 7, 'value', { nested: [] }] };
  expect(model.$model.schema.insert.allows({ id: 'document', payload })).toBe(true);
  expect(model.$model.schema.select.allows({ id: 'document', payload })).toBe(true);
  expect(model.$model.schema.update.allows({ payload })).toBe(true);
  const cycle: Record<string, unknown> = {};
  cycle.self = cycle;
  for (const invalid of [[undefined], [new Date()], { bad: Number.NaN }, cycle]) {
    expect(model.$model.schema.insert.allows({ id: 'document', payload: invalid })).toBe(false);
    expect(model.$model.schema.update.allows({ payload: invalid })).toBe(false);
  }
  const emitted = model.$model.schema.insert.toJsonSchema({ fallback: { predicate: context => context.base } });
  expect(JSON.stringify(emitted)).toContain('"type":"array"');
  expect(model.$model.schema.insert.internal.referencesById[model.$model.schema.insert.internal.id]).toBe(model.$model.schema.insert.internal);
});

function modelGraph() {
  const application = app('neutral-json-graph', { namespace: 'neutral-json-graph' });
  const documents = table();
  const database = application.database.postgres('documents', { schema: { documents } });
  const model = application.model(documents, { name: 'NeutralDocument', database });
  model.create.beforeCommit({ transaction: { models: [model] } }, () => {});
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Neutral native model graph required');
  const models = graph.nodes.filter(node => node.kind === 'model');
  expect(models).toHaveLength(1);
  expect(models[0]?.common?.operations?.some(operation => operation.input !== undefined)).toBe(true);
  return models;
}

it('keeps nested native model operation schemas stable in the actual model graph', () => {
  const before = modelGraph();
  for (let index = 0; index < 12; index++) type({ [`graphPadding${index}`]: 'string' });
  expect(modelGraph()).toEqual(before);
});


it('pins the qualified ArkType internal registry contract across all JSON model schemas', () => {
  const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  expect(manifest.dependencies.arktype, 'Requalify the native JSON registry compatibility seam before upgrading ArkType').toBe('2.2.1');
  const installed = JSON.parse(readFileSync(new URL('../package.json', import.meta.resolve('arktype')), 'utf8'));
  expect(installed.version, 'Installed ArkType must match the qualified internal registry contract').toBe('2.2.1');
  const model = promoted();
  for (const schema of [model.$model.schema.select, model.$model.schema.insert, model.$model.schema.update]) {
    const emitted = schema.toJsonSchema({ fallback: { predicate: context => context.base } });
    const registry = schema.internal.referencesById;
    expect(registry[schema.internal.id]).toBe(schema.internal);
    for (const id of Object.keys(emitted.$defs ?? {})) expect(registry[id], `Missing delegated definition ${id}`).toBeDefined();
  }
});
