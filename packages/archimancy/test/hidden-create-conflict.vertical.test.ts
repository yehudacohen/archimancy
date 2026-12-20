import { describe, expect, it, vi } from 'vitest';
import type { ApplicationRuntimeModelContract } from '../src/application-models.js';
import { executePostgresModelCommand, isRetryablePostgresTransactionError } from '../src/model-command-postgres-runtime.js';
import type { ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';

function fixture(native: boolean, insertError?: object) {
  const model: ApplicationRuntimeModelContract = {
    name: 'Entry', tableName: 'entries', provider: 'postgres', database: 'test', clusterName: 'test', secretName: 'test', secretKey: 'uri', connectionEnvName: 'UNUSED_DATABASE', constraints: [], indexes: [], retention: { mode: 'retain' },
    ...(native ? { storageShape: 'native-relational', nativeRelational: { identity: { property: 'id', column: 'id' }, columns: [{ property: 'id', column: 'id' }, { property: 'title', column: 'title' }] } } : {}),
  };
  const handler = vi.fn(async () => ({ accepted: true }));
  const queries: string[] = [];
  const results: unknown[] = [];
  const transaction: ApplicationPostgresTransactionSql = {
    json: value => value,
    async unsafe(query, parameters = []) {
      queries.push(query);
      if (query.startsWith('INSERT INTO "entries"')) {
        if (insertError) throw insertError;
        if (!query.includes('ON CONFLICT')) throw Object.assign(new Error('duplicate key'), { code: '23505' });
        return [];
      }
      if (query.startsWith('INSERT INTO archimancy_command_results')) results.push(parameters[1]);
      return [];
    },
  };
  const execute = () => executePostgresModelCommand({
    model, transaction, bindingId: 'Entry.create', operation: 'create', command: { name: 'Entry.create', version: 'v1' },
    message: { id: 'request', input: { id: 'known-id', title: 'new-title' }, targetKey: 'known-id', idempotencyKey: 'intent' },
    initialize: input => input, handler,
  });
  return { execute, handler, queries, results };
}

describe('create conflict for an identity hidden from reads', () => {
  it.each([true, false])('records a durable rejection without invoking policy or exposing hidden state (native=%s)', async native => {
    const f = fixture(native);
    await expect(f.execute()).rejects.toMatchObject({ code: 'archimancy-command-rejected', rejection: { name: 'targetExists', payload: { model: 'Entry', targetKey: 'known-id' } } });
    expect(f.handler).not.toHaveBeenCalled();
    expect(f.results).toEqual([{ name: 'targetExists', payload: { model: 'Entry', targetKey: 'known-id' } }]);
    expect(f.queries.find(query => query.startsWith('INSERT INTO "entries"'))).toMatch(/ON CONFLICT \((?:"id"|id)\) DO NOTHING/);
    expect(f.queries).not.toContainEqual(expect.stringContaining('INSERT INTO archimancy_event_outbox'));
  });

  it('preserves transient failures and does not disguise other unique constraints as identity conflicts', async () => {
    for (const code of ['40001', '40P01', '23505']) {
      const error = Object.assign(new Error('controlled database failure'), { code, constraint: 'separate_unique_constraint' });
      const f = fixture(true, error);
      await expect(f.execute()).rejects.toBe(error);
      expect(f.results).toHaveLength(0);
      expect(f.handler).not.toHaveBeenCalled();
      expect(isRetryablePostgresTransactionError(error)).toBe(code !== '23505');
    }
  });
});
