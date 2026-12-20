import { pgTable, primaryKey, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { app, applicationGraphFor } from '../src/index.js';
import { inferApplicationFunctionNativeTransaction } from '../src/application-function-native-transactions.js';
import type { ApplicationGraphState } from '../src/application-graph-state.js';
import type { ExpandedApplicationCallbackDependencies } from '../src/application-callback.js';
import { promoteDrizzleTable } from '../src/native-models.js';

function fixture(separate = false) {
  const application = app(`native-primary-selection-${separate ? 'cross' : 'shared'}`);
  const fence = pgTable('neutral_primary_fence', { id: text('id').primaryKey(), value: text('value').notNull() });
  const entries = pgTable('neutral_primary_entries', { id: text('id').primaryKey(), value: text('value').notNull() });
  const first = application.database.postgres('first', { schema: separate ? { fence } : { fence, entries } });
  const second = separate ? application.database.postgres('second', { schema: { entries } }) : first;
  const Fence = application.model(fence, { name: 'NeutralFence', database: first });
  const Entry = application.model(entries, { name: 'NeutralEntry', database: second });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Expected registered model graph');
  const state: ApplicationGraphState = { graphNodes: [...graph.nodes], graphEdges: [...graph.edges],
    providerRequirements: [...graph.providerRequirements], providerBindings: [...graph.providerBindings] };
  const infer = (bindings: Record<string, unknown>) => {
    const dependencies: ExpandedApplicationCallbackDependencies = { bindings, argumentBindings: [], calls: [], awaited: {}, callables: [],
      providerBindings: [], objectOperations: {}, provenance: [] };
    return inferApplicationFunctionNativeTransaction(state, 'neutral HTTP closure', dependencies, 'http-idempotency-key');
  };
  return { Fence, Entry, infer };
}

it('selects the unique edit primary despite participant-first callback capture order', () => {
  const f = fixture();
  for (const bindings of [
    { insertEntry: f.Entry.insert, editFence: f.Fence.edit, readEntry: f.Entry.get },
    { readEntry: f.Entry.get, editFence: f.Fence.edit, insertEntry: f.Entry.insert },
    { insertEntry: f.Entry.insert, editFenceA: f.Fence.edit, editFenceB: f.Fence.edit },
  ]) {
    const result = f.infer(bindings);
    if (!result) throw new Error('Expected write transaction');
    const edit = result.modelBindings.find(binding => binding.identifier.startsWith('editFence'));
    const participant = result.modelBindings.find(binding => binding.identifier === 'insertEntry');
    expect(edit).toBeDefined(); expect(participant).toBeDefined();
    expect(result.primaryModel).toEqual(edit?.model);
    expect(result.primaryModel).not.toEqual(participant?.model);
    expect(result.mode).toBe('write');
    expect(result.models).toEqual(expect.arrayContaining([edit?.model, participant?.model]));
  }
});

it('preserves existing first-write behavior when more than one distinct model is edited', () => {
  const f = fixture();
  const result = f.infer({ insertEntry: f.Entry.insert, editFence: f.Fence.edit, editEntry: f.Entry.edit });
  expect(result?.primaryModel).toEqual(result?.modelBindings.find(binding => binding.identifier === 'insertEntry')?.model);
  const reversed = f.infer({ editFence: f.Fence.edit, insertEntry: f.Entry.insert, editEntry: f.Entry.edit });
  expect(reversed?.primaryModel).toEqual(reversed?.modelBindings.find(binding => binding.identifier === 'editFence')?.model);
});

it('preserves no-edit/read-only fallback and cross-authority refusal', () => {
  const f = fixture();
  const write = f.infer({ insertEntry: f.Entry.insert, readFence: f.Fence.get });
  expect(write?.primaryModel).toEqual(write?.modelBindings.find(binding => binding.identifier === 'insertEntry')?.model);
  const read = f.infer({ readFence: f.Fence.get, readEntry: f.Entry.get });
  expect(read?.mode).toBe('read');
  expect(read?.primaryModel).toEqual(read?.modelBindings.find(binding => binding.identifier === 'readFence')?.model);
  const cross = fixture(true);
  expect(() => cross.infer({ insertEntry: cross.Entry.insert, editFence: cross.Fence.edit })).toThrow('multiple transaction authorities');
  expect(() => cross.infer({ editFence: cross.Fence.edit, editEntry: cross.Entry.edit })).toThrow('multiple transaction authorities');
});

it('refuses a partially unresolved physical PK instead of promoting its mapped prefix as scalar', () => {
  const foreign = pgTable('neutral_foreign_pk_metadata', { missing: text('not_a_local_column').notNull() });
  const partial = pgTable('neutral_partial_pk_metadata', { scope: text('scope').notNull(), data: text('data').notNull() },
    columns => [primaryKey({ columns: [columns.scope, foreign.missing] })]);
  expect(() => promoteDrizzleTable(partial)).toThrow('cannot uniquely resolve physical primary-key column');
});
