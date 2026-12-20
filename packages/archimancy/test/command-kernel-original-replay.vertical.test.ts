import { describe, expect, it, vi } from 'vitest';
import type { ApplicationRuntimeModelContract } from '../src/application-models.js';
import { executePostgresModelCommand } from '../src/model-command-postgres-runtime.js';
import type { ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';

function fixture(retained: Record<string, unknown> = {}) {
  const model: ApplicationRuntimeModelContract = {
    name: 'Entry', tableName: 'entries', provider: 'postgres', database: 'test',
    clusterName: 'test', secretName: 'test', secretKey: 'uri', connectionEnvName: 'UNUSED_DATABASE',
    constraints: [], indexes: [], retention: { mode: 'retain' },
  };
  const original = {
    input: { id: 'one', detail: { title: 'original', tags: ['a', 'b'] } },
    output: { accepted: true, recordingTime: '2026-10-07T12:00:00.123Z' },
    error: null,
    model_revision: 'original-revision',
    target_key: 'one',
    model_snapshot: { id: 'one', spec: { title: 'original' }, revision: 'original-revision' },
    model_deleted: false,
    ...retained,
  };
  const queries: string[] = [];
  const transaction: ApplicationPostgresTransactionSql = {
    json: value => value,
    async unsafe(query) {
      queries.push(query);
      if (query.includes('FROM archimancy_command_inbox inbox JOIN archimancy_command_results result ON result.scope = inbox.scope')) return [original];
      if (query.includes('FROM "entries"')) throw new Error('Current state is unavailable.');
      if (query.startsWith('INSERT') || query.startsWith('UPDATE') || query.startsWith('DELETE')) {
        throw new Error('Replay attempted a business write.');
      }
      return [];
    },
  };
  const handler = vi.fn(async () => ({ accepted: false }));
  const execute = (input: object = original.input ?? {}) => executePostgresModelCommand({
    model, transaction, bindingId: 'Entry.edit', command: { name: 'Entry.edit', version: 'v1' },
    message: { id: 'original-operation', input, targetKey: 'one', idempotencyKey: 'original-operation' },
    handler,
  });
  return { execute, original, handler, queries };
}

describe('durable command kernel original replay', () => {
  it('returns the committed snapshot and result without reading current state or executing effects', async () => {
    const f = fixture();
    await expect(f.execute({ detail: { tags: ['a', 'b'], title: 'original' }, id: 'one' })).resolves.toMatchObject({
      replayed: true,
      output: f.original.output,
      model: { id: 'one', spec: { title: 'original' }, revision: 'original-revision' },
      events: [],
    });
    expect(f.handler).not.toHaveBeenCalled();
    expect(f.queries).not.toContainEqual(expect.stringContaining('FROM "entries"'));
    expect(f.queries).not.toContainEqual(expect.stringMatching(/^(INSERT|UPDATE|DELETE)/));
  });

  it.each([
    { id: 'one', detail: { title: 'changed', tags: ['a', 'b'] } },
    { id: 'one', detail: { title: 'original', tags: ['b', 'a'] } },
    { id: 'one', detail: { title: 'original', tags: ['a', 'b'] }, extra: true },
  ])('refuses different current business input before exposing a retained result', async input => {
    const f = fixture();
    await expect(f.execute(input)).rejects.toThrow('archimancy-command-input-conflict');
    expect(f.handler).not.toHaveBeenCalled();
    expect(f.queries).not.toContainEqual(expect.stringContaining('FROM "entries"'));
  });

  it('also verifies original input before replaying a retained rejection', async () => {
    const f = fixture({ output: null, error: { name: 'unavailable', payload: { privateDetail: 'original rejection' } } });
    await expect(f.execute({ changed: true })).rejects.toThrow('archimancy-command-input-conflict');
    await expect(f.execute()).rejects.toMatchObject({
      code: 'archimancy-command-rejected', replayed: true,
      rejection: { name: 'unavailable', payload: { privateDetail: 'original rejection' } },
    });
    expect(f.handler).not.toHaveBeenCalled();
  });

  it('fails closed when original input evidence is missing', async () => {
    const f = fixture({ input: undefined });
    await expect(f.execute()).rejects.toThrow('archimancy-command-input-unavailable');
    expect(f.handler).not.toHaveBeenCalled();
  });

  it.each([null, {}, { id: 'one' }])('does not replace an unavailable original snapshot with current state (%j)', async model_snapshot => {
    const f = fixture({ model_snapshot });
    await expect(f.execute()).rejects.toThrow('archimancy-command-result-snapshot-missing');
    expect(f.handler).not.toHaveBeenCalled();
    expect(f.queries).not.toContainEqual(expect.stringContaining('FROM "entries"'));
  });

  it('preserves deleted replay snapshots without restoring or rewriting the target', async () => {
    const f = fixture({ model_deleted: true });
    await expect(f.execute()).resolves.toMatchObject({ replayed: true, deleted: true, model: { spec: { title: 'original' } }, events: [] });
    expect(f.handler).not.toHaveBeenCalled();
  });
});
