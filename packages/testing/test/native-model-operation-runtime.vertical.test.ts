import { app, event, type } from '@archimancy/archimancy';
import { field, model } from '@archimancy/archimancy/drizzle';
import { atomicApplicationNativeModelEdit } from '@archimancy/archimancy/provider-extension-runtime';
import { describe, expect, it } from 'vitest';
import { createDeterministicNativeModelOperationRuntime } from '../src/native-model-operation-runtime.js';

const application = app('deterministic-native-operation-fixture');
const database = application.database.postgres('application', {
  schema: {
    roots: model('test_native_roots', {
      id: field.text('id').primaryKey(),
      revision: field.text('revision').notNull(),
    }, { name: 'TestNativeRoot', revision: 'revision' }),
    frontiers: model('test_native_frontiers', {
      id: field.text('id').primaryKey(),
      scope: field.text('scope').notNull(),
      sequence: field.integer('sequence').notNull(),
      revision: field.text('revision').notNull(),
    }, { name: 'TestNativeFrontier', revision: 'revision' }),
    records: model('test_native_records', {
      id: field.text('id').primaryKey(),
      scope: field.text('scope').notNull(),
      state: field.text('state').notNull(),
      revision: field.text('revision').notNull(),
    }, { name: 'TestNativeRecord', revision: 'revision' }),
  },
});
const Root = application.model(database.schema.roots, {
  name: 'TestNativeRoot', database,
});
const Frontier = application.model(database.schema.frontiers, {
  name: 'TestNativeFrontier', database,
});
const Record = application.model(database.schema.records, {
  name: 'TestNativeRecord', database,
});
const RecordStateChanged = event('test.native-record-state-changed.v1', {
  payload: type({
    recordId: 'string',
    scope: 'string',
    state: "'closed' | 'expired'",
    sequence: 'number.integer >= 1',
    evaluatedAt: 'string',
  }),
});

async function transitionRecord(
  recordId: string,
  scope: string,
  state: 'closed' | 'expired',
  emittedState: string = state,
) {
  return atomicApplicationNativeModelEdit(
    Root.edit,
    'catalog',
    [Frontier.require, Frontier.edit, Record.require, Record.edit],
    async (_root, context) => {
      const retained = await Record.require(recordId);
      if (retained.value.scope !== scope) throw new Error('scope rejected');
      const observed = await Frontier.require(scope);
      return Frontier.edit(scope, async (frontier) => {
        if (observed.value.sequence !== frontier.value.sequence) {
          throw new Error('frontier changed before lock');
        }
        const current = await Record.require(recordId);
        if (current.value.state === state) {
          return { state, sequence: frontier.value.sequence };
        }
        if (current.value.state !== 'active') throw new Error('terminal conflict');
        await Record.edit(recordId, (record) => record.update({ state }));
        const sequence = frontier.value.sequence + 1;
        await frontier.update({ sequence });
        // Decode an adversarial transport value so the runtime schema, rather
        // than TypeScript, exercises the fail-closed event boundary.
        const decodedEventState = JSON.parse(JSON.stringify(emittedState));
        RecordStateChanged.emit({
          recordId,
          scope,
          state: decodedEventState,
          sequence,
          evaluatedAt: context.now,
        });
        return { state, sequence };
      });
    },
  );
}

describe('deterministic native-model operation runtime', () => {
  it('executes the real atomic operation with rollback, serialization and staged events', async () => {
    const runtime = createDeterministicNativeModelOperationRuntime({
      TestNativeRoot: [
        { id: 'catalog', value: { id: 'catalog', revision: '1' } },
      ],
      TestNativeFrontier: [
        {
          id: 'workspace-a',
          value: {
            id: 'workspace-a', scope: 'workspace-a', sequence: 4, revision: '1',
          },
        },
      ],
      TestNativeRecord: [
        {
          id: 'record-a',
          value: {
            id: 'record-a', scope: 'workspace-a', state: 'active', revision: '1',
          },
        },
      ],
    });

    await expect(runtime.execute({
      commandId: 'non-canonical-clock',
      now: '09/29/2026 20:00:00 UTC',
      operation: () => undefined,
    })).rejects.toThrow('must be a canonical ISO timestamp');

    await expect(runtime.execute({
      commandId: 'foreign-transition',
      now: '2026-09-29T20:00:00.000Z',
      operation: () => transitionRecord('record-a', 'workspace-b', 'closed'),
    })).rejects.toThrow('scope rejected');
    expect(runtime.row<{ state: string }>('TestNativeRecord', 'record-a')?.value.state).toBe('active');
    expect(runtime.row<{ sequence: number }>('TestNativeFrontier', 'workspace-a')?.value.sequence).toBe(4);
    expect(runtime.events()).toEqual([]);

    await expect(runtime.execute({
      commandId: 'post-event-failure',
      now: '2026-09-29T20:00:30.000Z',
      operation: async () => {
        await transitionRecord('record-a', 'workspace-a', 'expired');
        throw new Error('fail after staged mutation and event');
      },
    })).rejects.toThrow('fail after staged mutation and event');
    expect(runtime.row<{ state: string }>('TestNativeRecord', 'record-a')?.value.state).toBe('active');
    expect(runtime.row<{ sequence: number }>('TestNativeFrontier', 'workspace-a')?.value.sequence).toBe(4);
    expect(runtime.events()).toEqual([]);

    await expect(runtime.execute({
      commandId: 'invalid-event-payload',
      now: '2026-09-29T20:00:45.000Z',
      operation: () => transitionRecord(
        'record-a', 'workspace-a', 'expired', 'not-a-declared-state',
      ),
    })).rejects.toThrow('payload is invalid');
    expect(runtime.row<{ state: string }>('TestNativeRecord', 'record-a')?.value.state).toBe('active');
    expect(runtime.row<{ sequence: number }>('TestNativeFrontier', 'workspace-a')?.value.sequence).toBe(4);
    expect(runtime.events()).toEqual([]);

    const committed = await runtime.execute({
      commandId: 'close-record',
      now: '2026-09-29T20:01:00.000Z',
      operation: () => transitionRecord('record-a', 'workspace-a', 'closed'),
    });
    expect(committed.output).toEqual({ state: 'closed', sequence: 5 });
    expect(runtime.row<{ state: string }>('TestNativeRecord', 'record-a')?.value.state).toBe('closed');
    expect(runtime.row<{ sequence: number }>('TestNativeFrontier', 'workspace-a')?.value.sequence).toBe(5);
    expect(committed.events).toEqual([
      expect.objectContaining({
        commandId: 'close-record',
        contractId: 'test.native-record-state-changed.v1',
        recordedAt: '2026-09-29T20:01:00.000Z',
        payload: {
          recordId: 'record-a',
          scope: 'workspace-a',
          state: 'closed',
          sequence: 5,
          evaluatedAt: '2026-09-29T20:01:00.000Z',
        },
      }),
    ]);

    const replay = await runtime.execute({
      commandId: 'close-record',
      now: '2026-09-29T20:01:00.000Z',
      attempt: 2,
      operation: () => transitionRecord('record-a', 'workspace-a', 'closed'),
    });
    expect(replay.output).toEqual({ state: 'closed', sequence: 5 });
    expect(replay.events).toEqual([]);
    expect(runtime.events()).toHaveLength(1);

    await expect(runtime.execute({
      commandId: 'close-record',
      now: '2026-09-29T20:02:00.000Z',
      attempt: 3,
      operation: () => transitionRecord('record-a', 'workspace-a', 'closed'),
    })).rejects.toThrow('cannot change its replay-stable evaluation time');
    expect(runtime.events()).toHaveLength(1);

    await expect(runtime.execute({
      commandId: 'close-record',
      now: '2026-09-29T20:01:00.000Z',
      attempt: 2,
      operation: () => transitionRecord('record-a', 'workspace-a', 'closed'),
    })).rejects.toThrow('attempt must advance beyond 2');
    expect(runtime.events()).toHaveLength(1);

    await expect(runtime.execute({
      commandId: 'conflicting-terminal-transition',
      now: '2026-09-29T20:03:00.000Z',
      operation: () => transitionRecord('record-a', 'workspace-a', 'expired'),
    })).rejects.toThrow('terminal conflict');
    expect(runtime.row<{ state: string }>('TestNativeRecord', 'record-a')?.value.state).toBe('closed');
    expect(runtime.row<{ sequence: number }>('TestNativeFrontier', 'workspace-a')?.value.sequence).toBe(5);
    expect(runtime.events()).toHaveLength(1);
  });

  it('serializes concurrent invocations against the committed predecessor', async () => {
    const runtime = createDeterministicNativeModelOperationRuntime({
      TestNativeRoot: [
        { id: 'catalog', value: { id: 'catalog', revision: '1' } },
      ],
      TestNativeFrontier: [
        {
          id: 'workspace-a',
          value: {
            id: 'workspace-a', scope: 'workspace-a', sequence: 0, revision: '1',
          },
        },
      ],
      TestNativeRecord: [
        {
          id: 'record-a',
          value: {
            id: 'record-a', scope: 'workspace-a', state: 'active', revision: '1',
          },
        },
      ],
    });

    const [close, expire] = await Promise.allSettled([
      runtime.execute({
        commandId: 'concurrent-close',
        now: '2026-09-29T20:04:00.000Z',
        operation: () => transitionRecord('record-a', 'workspace-a', 'closed'),
      }),
      runtime.execute({
        commandId: 'concurrent-expire',
        now: '2026-09-29T20:04:01.000Z',
        operation: () => transitionRecord('record-a', 'workspace-a', 'expired'),
      }),
    ]);

    expect(close).toMatchObject({
      status: 'fulfilled',
      value: { output: { state: 'closed', sequence: 1 } },
    });
    expect(expire).toMatchObject({
      status: 'rejected',
      reason: expect.objectContaining({ message: 'terminal conflict' }),
    });
    expect(runtime.row<{ state: string }>('TestNativeRecord', 'record-a')?.value.state).toBe('closed');
    expect(runtime.row<{ sequence: number }>('TestNativeFrontier', 'workspace-a')?.value.sequence).toBe(1);
    expect(runtime.events()).toHaveLength(1);
  });
});
