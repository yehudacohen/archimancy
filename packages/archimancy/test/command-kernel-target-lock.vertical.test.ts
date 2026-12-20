import { describe, expect, it, vi } from 'vitest';
import type { ApplicationRuntimeModelContract } from '../src/application-models.js';
import { executePostgresModelCommand } from '../src/model-command-postgres-runtime.js';
import type { ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';

// These controls prove the owning kernel's SQL lock identity and ordering,
// not live concurrent PostgreSQL or complete first-record qualification.
async function missingTarget(bindingId: string, name: string, tableName: string, targetKey: string) {
  const model: ApplicationRuntimeModelContract = {
    name, tableName, provider: 'postgres', database: 'test', clusterName: 'test',
    secretName: 'test', secretKey: 'uri', connectionEnvName: 'UNUSED_DATABASE',
    constraints: [], indexes: [], retention: { mode: 'retain' },
  };
  const queries: Array<{ query: string; parameters: readonly unknown[] }> = [];
  const transaction: ApplicationPostgresTransactionSql = {
    json: value => value,
    async unsafe(query, parameters = []) {
      queries.push({ query, parameters });
      return [];
    },
  };
  const handler = vi.fn(async () => ({ accepted: true }));
  await expect(executePostgresModelCommand({
    bindingId, model, transaction, command: { name: bindingId, version: 'v1' },
    message: { id: 'operation', input: {}, targetKey, idempotencyKey: 'operation' },
    handler,
  })).rejects.toMatchObject({ rejection: { name: 'targetMissing' } });
  expect(handler).not.toHaveBeenCalled();
  const targetLock = queries.find(item =>
    item.query === 'SELECT pg_advisory_xact_lock(hashtextextended($1, 0))'
    && typeof item.parameters[0] === 'string'
    && item.parameters[0].startsWith('target:v2:'),
  );
  if (!targetLock) throw new Error('Missing owning target advisory lock.');
  return { lock: targetLock.parameters[0], queries };
}

describe('durable command physical target lock', () => {
  it('uses one absent-target lock across different handler bindings and logical aliases', async () => {
    const first = await missingTarget('First.edit', 'First', 'entries', 'missing');
    const second = await missingTarget('Second.edit', 'Second', 'entries', 'missing');
    expect(first.lock).toBe(second.lock);
    expect(first.lock).toBe('target:v2:["entries","missing"]');
  });

  it('acquires the target lock before inspecting absence without creating a target row', async () => {
    const result = await missingTarget('Entry.edit', 'Entry', 'entries', 'missing');
    const lockIndex = result.queries.findIndex(item => item.parameters[0] === result.lock);
    const readIndex = result.queries.findIndex(item => item.query.includes('FROM "entries"'));
    expect(readIndex).toBeGreaterThan(lockIndex);
    expect(result.queries.some(item => item.query.startsWith('INSERT INTO "entries"'))).toBe(false);
  });

  it('takes one fence lock for the target: the physical key alone', async () => {
    const result = await missingTarget('Entry.edit', 'Entry', 'entries', 'missing');
    const fences = result.queries.filter(item => item.query.includes('pg_advisory_xact_lock') && String(item.parameters[0]).startsWith('target:'));
    expect(fences.map(item => item.parameters[0])).toEqual([result.lock]);
  });

  it.each([
    ['other_entries', 'missing'],
    ['entries', 'other'],
  ])('keeps distinct physical targets separate (%s, %s)', async (table, key) => {
    const first = await missingTarget('Entry.edit', 'Entry', 'entries', 'missing');
    const other = await missingTarget('Entry.edit', 'Entry', table, key);
    expect(first.lock).not.toBe(other.lock);
  });

  it('does not collapse delimiter-bearing table and target tuples', async () => {
    const first = await missingTarget('Entry.edit', 'Entry', 'entries:a', 'b');
    const second = await missingTarget('Entry.edit', 'Entry', 'entries', 'a:b');
    expect(first.lock).not.toBe(second.lock);
  });
});
