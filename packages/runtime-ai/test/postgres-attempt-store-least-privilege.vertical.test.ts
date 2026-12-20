import postgres from 'postgres';
import { describe, expect, it } from 'vitest';
import { createPostgresApplicationAIAttemptStore } from '../src/postgres-attempt-store.js';

function createLeastPrivilegeSql(options: {
  readonly tablesPresentCount: number;
  readonly refuseDdl: boolean;
}) {
  const statements: string[] = [];
  const checkDdl = (query: string) => {
    if (options.refuseDdl && /\b(?:CREATE|ALTER)\s+(?:TABLE|INDEX|SCHEMA)\b/iu.test(query)) {
      throw Object.assign(new Error('permission denied for schema public'), {
        code: '42501',
      });
    }
  };
  const unsafe = async (query: string) => {
    statements.push(query);
    checkDdl(query);
    if (query.includes('pg_catalog.to_regclass')) {
      return [{ present: options.tablesPresentCount }];
    }
    return [];
  };
  const client = postgres('postgres://127.0.0.1:1/unused', { max: 1 });
  const tx = Object.assign(async () => [], {
    unsafe,
  });
  Object.assign(client, {
    unsafe,
    async begin(operation: (transaction: typeof tx) => Promise<unknown>) {
      return operation(tx);
    },
    async end() {},
  });
  return { sql: client, statements };
}

describe('PostgreSQL AI attempt store least-privilege preparation', () => {
  it('skips schema DDL under a least-privilege role once all AI attempt tables are already migrated', async () => {
    const { sql, statements } = createLeastPrivilegeSql({
      tablesPresentCount: 4,
      refuseDdl: true,
    });
    const store = createPostgresApplicationAIAttemptStore({ sql });

    await store.prepare();
    const result = await store.transact('invocation-1', async (tx) => {
      return tx.getInvocation();
    });

    expect(result).toBeUndefined();
    expect(statements.some((query) => /\b(?:CREATE|ALTER)\b/iu.test(query))).toBe(false);
    expect(statements.some((query) => query.includes('pg_catalog.to_regclass'))).toBe(true);
  });

  it('runs fallback schema DDL when AI attempt tables are not yet migrated', async () => {
    const { sql, statements } = createLeastPrivilegeSql({
      tablesPresentCount: 0,
      refuseDdl: false,
    });
    const store = createPostgresApplicationAIAttemptStore({ sql });

    await store.prepare();

    expect(statements.some((query) => query.includes('CREATE TABLE IF NOT EXISTS'))).toBe(true);
  });
});
