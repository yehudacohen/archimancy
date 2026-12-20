import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it, vi } from 'vitest';
import { app } from '../src/application.js';
import { withApplicationManagedEffects } from '../src/application-managed-effects.js';
import type { ApplicationManagedEffects } from '../src/application-managed-effects-api.js';

const entries = pgTable('revision_carrier_entries', {
  id: text('id').primaryKey(), title: text('title').notNull(), revision: text('revision').notNull(),
});
const application = app('revision-carrier-controls');
const Database = application.database.postgres('revision-carrier', { schema: { entries } });
const Entry = application.model(entries, { name: 'RevisionCarrierEntry', database: Database });
const input = { identity: 'entry-1', patch: { title: 'changed' } };

// Only authored graph metadata and inert managed effects are selected here.
// No PostgreSQL, provider activation, credential or command worker is opened.
describe('public conventional Model.update revision metadata', () => {
  it('retains the normal target and input while routing the precondition atomically', async () => {
    const invokeAtomic = vi.fn<NonNullable<ApplicationManagedEffects['invokeAtomic']>>(async (_operation, _input, route) => route('nested-id'));
    const result = await withApplicationManagedEffects({
      supportsRevisionPreconditions: true, commandId: 'outer', routingContext: {},
      emit: () => { throw new Error('unexpected event'); },
      invoke: () => { throw new Error('unexpected staged command'); }, invokeAtomic,
    }, () => Entry.update(input, { expectedRevision: 'retained-revision', idempotencyKey: 'intent-1' }));
    expect(result).toMatchObject({ targetKey: 'entry-1', expectedRevision: 'retained-revision', idempotencyKey: 'intent-1' });
    expect(invokeAtomic.mock.calls[0]?.[1]).toBe(input);
  });

  it('carries the revision through the staged route without making its result observable before commit', async () => {
    const invoke = vi.fn<ApplicationManagedEffects['invoke']>((operation, _input, route) => {
      expect(route('nested-id')).toMatchObject({ targetKey: 'entry-1', expectedRevision: 'retained-revision' });
      return { kind: 'applicationStagedEffect', effect: 'command', contract: operation.id, sequence: 0 };
    });
    const result = withApplicationManagedEffects({
      supportsRevisionPreconditions: true, commandId: 'outer', routingContext: {},
      emit: () => { throw new Error('unexpected event'); }, invoke,
    }, () => Entry.update(input, { expectedRevision: 'retained-revision' }));
    await expect(result).rejects.toThrow('cannot be awaited before commit');
    expect(invoke).toHaveBeenCalledOnce();
  });

  it('refuses a legacy managed executor before either nested command path', () => {
    const invoke = vi.fn().mockImplementation(() => { throw new Error('must not invoke'); });
    const invokeAtomic = vi.fn().mockResolvedValue(undefined);
    expect(() => withApplicationManagedEffects({
      commandId: 'outer', routingContext: {},
      emit: () => { throw new Error('unexpected event'); }, invoke, invokeAtomic,
    }, () => Entry.update(input, { expectedRevision: 'retained-revision' }))).toThrow('APPLICATION_MUTATION_PRECONDITION_UNSUPPORTED');
    expect(invoke).not.toHaveBeenCalled();
    expect(invokeAtomic).not.toHaveBeenCalled();
  });
});
