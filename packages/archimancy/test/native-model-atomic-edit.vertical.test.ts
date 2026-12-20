// typecast-file-boundary: fixture clients erase model-specific row generics at the private runtime seam.
import { app } from '@archimancy/archimancy';
import { field, model } from '@archimancy/archimancy/drizzle';
import { describe, expect, it } from 'vitest';
import type { ApplicationModelCommandParticipantClient } from '../src/application-models.js';
import {
  atomicApplicationNativeModelEdit,
  withApplicationNativeModelClients,
  withApplicationNativeModelEditContext,
} from '../src/native-model-execution.js';

describe('application native multi-model atomic edit', () => {
  it('captures one coherent spec for each native read snapshot', async () => {
    const application = app('native-snapshot-coherence-fixture');
    const records = model('native_snapshot_coherence', {
      id: field.integer('id').primaryKey(),
      label: field.text('label').notNull(),
    }, { name: 'NativeSnapshotCoherence' });
    const Database = application.database.postgres('application', { schema: { records } });
    const Record = application.model(records, { name: 'NativeSnapshotCoherence', database: Database });
    const original = { id: 7, label: 'Original' };
    const substituted = { id: '7', label: 'Substituted' };
    let specReads = 0;
    const row = { id: '7', get spec() { specReads += 1; return specReads === 1 ? original : substituted; } };
    const client: ApplicationModelCommandParticipantClient = {
      async get(ref) { expect(ref.id).toBe('7'); return row; },
      async query() { return { items: [row] }; },
      async create() { throw new Error('Not used.'); },
      async patch() { throw new Error('Not used.'); },
      async delete() { throw new Error('Not used.'); },
    };
    await withApplicationNativeModelClients({ NativeSnapshotCoherence: client }, async () => {
      const readers = [() => Record.get(7), async () => (await Record.find({ limit: 1 }))[0], () => Record.require(7)];
      const snapshots = [];
      const counts = [];
      for (const read of readers) {
        specReads = 0;
        snapshots.push(await read());
        counts.push(specReads);
      }
      expect(snapshots.map(snapshot => ({ identity: snapshot?.identity, value: snapshot?.value })))
        .toEqual(Array.from({ length: 3 }, () => ({ identity: 7, value: original })));
      expect(counts).toEqual([1, 1, 1]);
      for (const snapshot of snapshots) expect(snapshot?.value).toBe(original);
    });
  });

  it('returns the logical numeric identity from native reads rather than its wire reference', async () => {
    const application = app('native-numeric-identity-fixture');
    const records = model('native_numeric_identity', {
      id: field.integer('id').primaryKey(),
      label: field.text('label').notNull(),
    }, { name: 'NativeNumericIdentity' });
    const Database = application.database.postgres('application', { schema: { records } });
    const Record = application.model(records, { name: 'NativeNumericIdentity', database: Database });
    const row = { id: '7', spec: { id: 7, label: 'Seven' } };
    const client: ApplicationModelCommandParticipantClient = {
      async get(ref) { expect(ref.id).toBe('7'); return row; },
      async query() { return { items: [row] }; },
      async create() { throw new Error('Not used.'); },
      async patch() { throw new Error('Not used.'); },
      async delete() { throw new Error('Not used.'); },
    };
    await withApplicationNativeModelClients({ NativeNumericIdentity: client }, async () => {
      const found = await Record.get(7);
      const page = await Record.find({ limit: 1 });
      const required = await Record.require(7);
      expect([found?.identity, page[0]?.identity, required.identity]).toEqual([7, 7, 7]);
      expect(found?.value).toEqual(row.spec);
      Reflect.set(row.spec, 'id', '7');
      await expect(Record.get(7)).rejects.toThrow();
      await expect(Record.find({ limit: 1 })).rejects.toThrow();
      await expect(Record.require(7)).rejects.toThrow();
      Reflect.deleteProperty(row.spec, 'id');
      await expect(Record.get(7)).rejects.toThrow();
      await expect(Record.find({ limit: 1 })).rejects.toThrow();
      await expect(Record.require(7)).rejects.toThrow();
    });
  });

  it('reads the declared logical identity property rather than assuming an id field', async () => {
    const application = app('native-declared-identity-fixture');
    const records = model('native_declared_identity', {
      recordKey: field.integer('record_key').primaryKey(),
      label: field.text('label').notNull(),
    }, { name: 'NativeDeclaredIdentity' });
    const Database = application.database.postgres('application', { schema: { records } });
    const Record = application.model(records, { name: 'NativeDeclaredIdentity', database: Database });
    const row = { id: '7', spec: { recordKey: 7, label: 'Seven' } };
    const client: ApplicationModelCommandParticipantClient = {
      async get(ref) { expect(ref.id).toBe('7'); return row; },
      async query() { return { items: [row] }; },
      async create() { throw new Error('Not used.'); },
      async patch() { throw new Error('Not used.'); },
      async delete() { throw new Error('Not used.'); },
    };
    await withApplicationNativeModelClients({ NativeDeclaredIdentity: client }, async () => {
      const found = await Record.get(7);
      const page = await Record.find({ limit: 1 });
      const required = await Record.require(7);
      expect([found?.identity, page[0]?.identity, required.identity]).toEqual([7, 7, 7]);
      expect(found?.value).toEqual(row.spec);
    });
  });

  it('admits a handler only when every promoted participant shares the active transaction', async () => {
    const application = app('atomic-native-model-fixture');
    const subscriptions = model('atomic_subscriptions', {
      id: field.text('id').primaryKey(),
      state: field.text('state').notNull(),
      revision: field.text('revision').notNull(),
    }, { name: 'AtomicSubscription', revision: 'revision' });
    const effects = model('atomic_effects', {
      id: field.text('id').primaryKey(),
      state: field.text('state').notNull(),
      revision: field.text('revision').notNull(),
    }, { name: 'AtomicEffect', revision: 'revision' });
    const Database = application.database.postgres('application', { schema: { subscriptions, effects } });
    const Subscription = application.model(subscriptions, { name: 'AtomicSubscription', database: Database });
    const Effect = application.model(effects, { name: 'AtomicEffect', database: Database });
    const rows = new Map([
      ['subscription-1', { id: 'subscription-1', state: 'ready', revision: '1' }],
    ]);
    const client = {
      async get(input: { readonly id: string }) {
        const row = rows.get(input.id);
        return row ? { id: row.id, spec: row, revision: row.revision } : undefined;
      },
      async query() { return { items: [] }; },
      async create(input: { readonly id?: string; readonly spec: { readonly id: string; readonly state: string; readonly revision: string } }) {
        const id = input.id ?? input.spec.id;
        rows.set(id, { ...input.spec });
        return { id, spec: input.spec, revision: input.spec.revision };
      },
      async patch(input: { readonly id: string }, patch: { readonly spec?: Readonly<Record<string, unknown>> }) {
        const row = rows.get(input.id);
        if (!row) throw new Error('missing row');
        const updated = { ...row, ...patch.spec, revision: String(Number(row.revision) + 1) };
        rows.set(input.id, updated);
        return { id: updated.id, spec: updated, revision: updated.revision };
      },
      async delete() {},
    };
    let entered = false;
    await expect(withApplicationNativeModelClients(
      { AtomicSubscription: client as never },
      () => atomicApplicationNativeModelEdit(Subscription.edit, 'subscription-1', [Effect.get, Effect.edit, Effect.insert], async () => { entered = true; }),
    )).rejects.toThrow(/participant AtomicEffect is not bound/);
    expect(entered).toBe(false);

    await withApplicationNativeModelClients(
      { AtomicSubscription: client as never, AtomicEffect: client as never },
      () => atomicApplicationNativeModelEdit(Subscription.edit, 'subscription-1', [Effect.get, Effect.edit, Effect.insert], async subscription => {
        await Effect.insert({ id: 'effect-1', state: 'reserved', revision: '1' });
        const effect = await Effect.require('effect-1');
        await Effect.edit(effect.identity, current => current.update({ state: 'applied' }));
        await subscription.update({ state: 'settled' });
      }),
    );
    expect(rows.get('subscription-1')).toMatchObject({ state: 'settled', revision: '2' });
    expect(rows.get('effect-1')).toMatchObject({ state: 'applied', revision: '2' });
  });

  it('exposes one immutable runtime-owned identity and time across the atomic closure and participant edits', async () => {
    const application = app('atomic-native-model-context-fixture');
    const primaryRows = model('atomic_context_primary', {
      id: field.text('id').primaryKey(),
      state: field.text('state').notNull(),
      revision: field.text('revision').notNull(),
    }, { name: 'AtomicContextPrimary', revision: 'revision' });
    const participantRows = model('atomic_context_participant', {
      id: field.text('id').primaryKey(),
      state: field.text('state').notNull(),
      revision: field.text('revision').notNull(),
    }, { name: 'AtomicContextParticipant', revision: 'revision' });
    const Database = application.database.postgres('application', {
      schema: { primaryRows, participantRows },
    });
    const Primary = application.model(primaryRows, {
      name: 'AtomicContextPrimary',
      database: Database,
    });
    const Participant = application.model(participantRows, {
      name: 'AtomicContextParticipant',
      database: Database,
    });
    const rows = new Map([
      ['primary-1', { id: 'primary-1', state: 'ready', revision: '1' }],
      ['participant-1', { id: 'participant-1', state: 'ready', revision: '1' }],
    ]);
    const client = {
      async get(input: { readonly id: string }) {
        const row = rows.get(input.id);
        return row ? { id: row.id, spec: row, revision: row.revision } : undefined;
      },
      async query() { return { items: [] }; },
      async create(input: { readonly id?: string; readonly spec: { readonly id: string; readonly state: string; readonly revision: string } }) {
        const id = input.id ?? input.spec.id;
        rows.set(id, { ...input.spec });
        return { id, spec: input.spec, revision: input.spec.revision };
      },
      async patch(input: { readonly id: string }, patch: { readonly spec?: Readonly<Record<string, unknown>> }) {
        const row = rows.get(input.id);
        if (!row) throw new Error('missing row');
        const updated = { ...row, ...patch.spec, revision: String(Number(row.revision) + 1) };
        rows.set(input.id, updated);
        return { id: updated.id, spec: updated, revision: updated.revision };
      },
      async delete() {},
    };
    const context = {
      commandId: 'operation-1',
      attempt: 2,
      now: '2026-09-29T16:00:00.000Z',
      // Test-only clock injection; real native edits use the SQL recording phase.
      recordingTime: async () => '2026-09-29T16:00:00.000Z',
      id: (scope = 'default') => `operation-1:${scope}`,
    };
    const observed: unknown[] = [];

    await withApplicationNativeModelClients(
      {
        // typecast: the fixture implements the exact participant methods exercised by this atomic edit.
        AtomicContextPrimary: client as never,
        // typecast: the same transaction fixture intentionally backs the declared participant.
        AtomicContextParticipant: client as never,
      },
      () => withApplicationNativeModelEditContext(context, () =>
        atomicApplicationNativeModelEdit(
          Primary.edit,
          'primary-1',
          [Participant.edit],
          async (primary, operation) => {
            observed.push(operation);
            expect(operation).toMatchObject({
              commandId: 'operation-1',
              attempt: 2,
              now: '2026-09-29T16:00:00.000Z',
            });
            expect(operation.id('evaluation')).toBe('operation-1:evaluation');
            expect(Object.isFrozen(operation)).toBe(true);
            await Participant.edit('participant-1', async (participant, nested) => {
              observed.push(nested);
              expect(nested).toBe(operation);
              await participant.update({ state: 'updated' });
            });
            await primary.update({ state: 'updated' });
          },
        )),
    );

    expect(observed).toHaveLength(2);
    expect(rows.get('primary-1')).toMatchObject({ state: 'updated' });
    expect(rows.get('participant-1')).toMatchObject({ state: 'updated' });
  });

  it('fails closed when unmanaged callers try to observe an evaluation time', async () => {
    const application = app('atomic-native-model-unmanaged-context-fixture');
    const records = model('atomic_unmanaged_context', {
      id: field.text('id').primaryKey(),
      state: field.text('state').notNull(),
      revision: field.text('revision').notNull(),
    }, { name: 'AtomicUnmanagedContext', revision: 'revision' });
    const Database = application.database.postgres('application', { schema: { records } });
    const Record = application.model(records, {
      name: 'AtomicUnmanagedContext',
      database: Database,
    });
    const client = {
      async get() {
        return {
          id: 'record-1',
          spec: { id: 'record-1', state: 'ready', revision: '1' },
          revision: '1',
        };
      },
      async query() { return { items: [] }; },
      async create() { throw new Error('not used'); },
      async patch() { throw new Error('not used'); },
      async delete() {},
    };

    await expect(withApplicationNativeModelClients(
      // typecast: the deliberately minimal fixture reaches the unmanaged-context failure before model I/O.
      { AtomicUnmanagedContext: client as never },
      () => Record.edit('record-1', async (_record, context) => context.now),
    )).rejects.toThrow(/available only inside a managed durable operation/);
  });
});
