import { executionAsyncResource } from 'node:async_hooks';
import { describe, expect, test } from 'vitest';
import { createOwnerAsyncLocalStorage } from '../src/owner-async-local-storage.js';
import {
  PostgresApplicationAuthorityRepository,
  PostgresApplicationOperationCatalogRepository,
  type ApplicationAuthorityPostgresSql,
  type ApplicationAuthorityPostgresTransaction,
} from '../src/postgres.js';

describe('owner-scoped AsyncLocalStorage', () => {
  test('isolates nested and concurrent owners while restoring shadowed values', async () => {
    const store = createOwnerAsyncLocalStorage<string>();
    const ownerA = {};
    const ownerB = {};

    expect(store.get(ownerA)).toBeUndefined();
    expect(store.get(ownerB)).toBeUndefined();

    await store.run(ownerA, 'outer-a', async () => {
      expect(store.get(ownerA)).toBe('outer-a');
      expect(store.get(ownerB)).toBeUndefined();

      await store.run(ownerB, 'inner-b', async () => {
        expect(store.get(ownerB)).toBe('inner-b');
        expect(store.get(ownerA)).toBe('outer-a');
      });

      expect(store.get(ownerB)).toBeUndefined();
      expect(store.get(ownerA)).toBe('outer-a');

      await store.run(ownerA, 'inner-a', async () => {
        expect(store.get(ownerA)).toBe('inner-a');
      });

      expect(store.get(ownerA)).toBe('outer-a');
    });

    expect(store.get(ownerA)).toBeUndefined();

    const results = await Promise.all(Array.from({ length: 20 }, (_, index) => {
      const owner = {};
      return store.run(owner, `val-${index}`, async () => {
        await new Promise((resolve) => setTimeout(resolve, (index % 5) + 1));
        return store.get(owner);
      });
    }));

    expect(results).toEqual(Array.from({ length: 20 }, (_, index) => `val-${index}`));
  });

  test('does not leak AsyncLocalStorage slots across repeated repository instances', async () => {
    const tx: ApplicationAuthorityPostgresTransaction = {
      async unsafe() { return []; },
    };
    const sql: ApplicationAuthorityPostgresSql = {
      async unsafe() { return []; },
      async begin<T>(work: (transaction: ApplicationAuthorityPostgresTransaction) => Promise<T>) {
        return work(tx);
      },
    };

    const runCycle = async (): Promise<void> => {
      const authority = new PostgresApplicationAuthorityRepository(sql, 'sample-app');
      const catalog = new PostgresApplicationOperationCatalogRepository(sql);
      await catalog.withinTransaction('sample-app', tx, () =>
        authority.withinTransaction(tx, async () => {
          await authority.currentRevision();
        }));
    };

    for (let index = 0; index < 5; index += 1) {
      await runCycle();
    }

    const symbolsBefore = Object.getOwnPropertySymbols(executionAsyncResource()).length;
    for (let index = 0; index < 1_000; index += 1) {
      await runCycle();
    }
    const symbolsAfter = Object.getOwnPropertySymbols(executionAsyncResource()).length;

    expect(symbolsAfter).toBe(symbolsBefore);
  });
});
