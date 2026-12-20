import type {
  ApplicationPostgresSql,
  ApplicationPostgresTransactionSql,
} from '@archimancy/archimancy/postgres-runtime-contract';
import { describe, expect, it } from 'vitest';
import { createPostgresApplicationConversationStore } from '../src/postgres.js';

describe('PostgreSQL conversation scope', () => {
  it('installs the admitted principal scope in the same transaction as every RLS-protected operation', async () => {
    const statements: Array<{
      readonly query: string;
      readonly parameters: readonly unknown[];
    }> = [];
    const now = '2026-08-16T00:00:00.000Z';
    const transaction: ApplicationPostgresTransactionSql = {
      json: value => value,
      async unsafe(query, parameters = []) {
        statements.push({ query, parameters });
        if (query.includes('INSERT INTO') && query.includes('archimancy_conversations')) {
          return [{
            id: 'conversation-1',
            principal_scope: 'principal:application:human:one',
            revision: 0,
            created_at: now,
            updated_at: now,
          }];
        }
        return [];
      },
    };
    const sql: ApplicationPostgresSql = {
      async unsafe() {
        return [];
      },
      async begin(operation) {
        return operation(transaction);
      },
      async end() {},
    };
    const store = createPostgresApplicationConversationStore({
      sql,
      access: { setting: 'archimancy.context.principalScope' },
    });

    // Isolate the existing RLS operation assertions from its separate bootstrap transaction.
    await store.prepare();
    statements.length = 0;
    await store.createConversation({
      apiVersion: 'archimancy.aiConversation/v1alpha1',
      id: 'conversation-1',
      principalScope: 'principal:application:human:one',
      revision: 0,
      createdAt: now,
      updatedAt: now,
    });

    expect(statements[0]).toEqual({
      query: 'SELECT set_config($1, $2, true)',
      parameters: [
        'archimancy.context.principalScope',
        'principal:application:human:one',
      ],
    });
    expect(statements[1]?.query).toContain('INSERT INTO');
  });

  it('skips schema DDL under a least-privilege role once conversation tables and columns are already migrated', async () => {
    const statements: string[] = [];
    const now = '2026-12-01T00:00:00.000Z';
    const refuseDdl = (query: string) => {
      if (/\b(?:CREATE|ALTER)\s+(?:TABLE|INDEX|SCHEMA)\b/iu.test(query)) {
        throw Object.assign(new Error('permission denied for schema public'), {
          code: '42501',
        });
      }
    };
    const transaction: ApplicationPostgresTransactionSql = {
      json: value => value,
      async unsafe(query) {
        statements.push(query);
        refuseDdl(query);
        if (query.includes('INSERT INTO') && query.includes('archimancy_conversations')) {
          return [{
            id: 'conversation-least-privilege',
            principal_scope: 'principal:application:human:one',
            revision: 0,
            created_at: now,
            updated_at: now,
          }];
        }
        return [];
      },
    };
    const sql: ApplicationPostgresSql = {
      async unsafe(query) {
        statements.push(query);
        refuseDdl(query);
        if (query.includes('pg_catalog.to_regclass')) {
          return [{ present: 4 }];
        }
        if (query.includes('information_schema.columns')) {
          return [{ present: 5 }];
        }
        return [];
      },
      async begin(operation) {
        return operation(transaction);
      },
      async end() {},
    };
    const store = createPostgresApplicationConversationStore({
      sql,
      access: { setting: 'archimancy.context.principalScope' },
    });

    await store.prepare();
    const created = await store.createConversation({
      apiVersion: 'archimancy.aiConversation/v1alpha1',
      id: 'conversation-least-privilege',
      principalScope: 'principal:application:human:one',
      revision: 0,
      createdAt: now,
      updatedAt: now,
    });

    expect(created.id).toBe('conversation-least-privilege');
    expect(statements.some(query => /\b(?:CREATE|ALTER)\b/iu.test(query))).toBe(false);
    expect(statements.some(query => query.includes('pg_catalog.to_regclass'))).toBe(true);
    expect(statements.some(query => query.includes('information_schema.columns'))).toBe(true);
  });

  it('runs fallback schema DDL when a migrated conversation column is missing', async () => {
    const statements: string[] = [];
    const transaction: ApplicationPostgresTransactionSql = {
      json: value => value,
      async unsafe(query) {
        statements.push(query);
        return [];
      },
    };
    const sql: ApplicationPostgresSql = {
      async unsafe(query) {
        statements.push(query);
        if (query.includes('pg_catalog.to_regclass')) {
          return [{ present: 4 }];
        }
        if (query.includes('information_schema.columns')) {
          return [{ present: 3 }];
        }
        return [];
      },
      async begin(operation) {
        return operation(transaction);
      },
      async end() {},
    };
    const store = createPostgresApplicationConversationStore({ sql });

    await store.prepare();

    expect(statements.some(query => query.includes('ALTER TABLE'))).toBe(true);
  });
});
