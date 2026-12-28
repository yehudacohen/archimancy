import type { RawAccess } from 'rivetkit/db';
import { describe, expect, it } from 'vitest';
import {
  applicationActorStoreActor,
  migrateActorStoreDatabase,
  pruneActorReceipts,
  rivetActorDefaultMaxRetainedReceipts,
  rivetActorDefaultReceiptRetentionMs,
} from '../src/actor-store-actor.js';
import { createRivetHostRegistry } from '../src/host.js';

interface SqliteStatementLike {
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): unknown;
}

interface SqliteDatabaseLike {
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

function asSqliteStatement(value: unknown): SqliteStatementLike {
  if (!isRecord(value)) throw new Error('Expected prepared SQLite statement object.');
  const all = Reflect.get(value, 'all');
  const run = Reflect.get(value, 'run');
  if (typeof all !== 'function' || typeof run !== 'function') {
    throw new Error('Prepared SQLite statement did not expose all() and run().');
  }
  return {
    all: (...params: unknown[]) => {
      const result: unknown = all.apply(value, params);
      if (!Array.isArray(result)) throw new Error('Expected SQLite statement.all() to return an array.');
      return result;
    },
    run: (...params: unknown[]) => run.apply(value, params),
  };
}

function asSqliteDatabase(value: unknown): SqliteDatabaseLike {
  if (!isRecord(value)) throw new Error('Expected SQLite database instance.');
  const prepare = Reflect.get(value, 'prepare');
  const close = Reflect.get(value, 'close');
  if (typeof prepare !== 'function' || typeof close !== 'function') {
    throw new Error('SQLite database instance did not expose prepare() and close().');
  }
  return {
    prepare: (sql: string) => asSqliteStatement(prepare.call(value, sql)),
    close: () => {
      close.call(value);
    },
  };
}

async function openInMemorySqlite(): Promise<SqliteDatabaseLike> {
  const isBun = typeof Reflect.get(process.versions, 'bun') === 'string';
  const specifier = isBun ? 'bun:sqlite' : 'node:sqlite';
  // static-import-exception: selects the runtime's built-in SQLite module (bun:sqlite on Bun, node:sqlite on Node 22).
  const mod: unknown = await import(specifier);
  if (!isRecord(mod)) throw new Error(`Failed to load ${specifier}.`);
  const Ctor = Reflect.get(mod, isBun ? 'Database' : 'DatabaseSync');
  if (typeof Ctor !== 'function') throw new Error(`Missing SQLite constructor in ${specifier}.`);
  return asSqliteDatabase(Reflect.construct(Ctor, [':memory:']));
}

function createRawAccess(sqlite: SqliteDatabaseLike): Pick<RawAccess, 'execute'> {
  return {
    execute: async <T = Record<string, unknown>>(sql: string, ...args: unknown[]): Promise<T[]> => {
      const normalized = sql.trimStart().toUpperCase();
      const stmt = sqlite.prepare(sql);
      if (normalized.startsWith('SELECT') || normalized.startsWith('PRAGMA') || normalized.startsWith('EXPLAIN') || /\bRETURNING\b/iu.test(sql)) {
        // typecast: SQLite test adapter returns rows matching the caller's typed ExecuteFunction query.
        return stmt.all(...args) as T[];
      }
      stmt.run(...args);
      return [];
    },
  };
}

async function insertReceipt(
  db: Pick<RawAccess, 'execute'>,
  operationId: string,
  recordedAt: number | null,
  member = 'update',
): Promise<void> {
  await db.execute(
    'INSERT INTO archimancy_actor_receipts (member, operation_id, fingerprint, result, receipt, recorded_at) VALUES (?, ?, ?, ?, ?, ?)',
    member,
    operationId,
    `fp-${operationId}`,
    null,
    JSON.stringify({ operationId }),
    recordedAt,
  );
}

describe('Rivet actor store receipt migration and bounded pruning', () => {
  it('upgrades a pre-migration actor store idempotently across repeated wakes', async () => {
    const sqlite = await openInMemorySqlite();
    try {
      const db = createRawAccess(sqlite);
      // Pre-migration schema without `recorded_at`.
      await db.execute(`CREATE TABLE archimancy_actor_receipts (
        member TEXT NOT NULL,
        operation_id TEXT NOT NULL,
        fingerprint TEXT NOT NULL,
        result TEXT,
        receipt TEXT NOT NULL,
        PRIMARY KEY (member, operation_id)
      )`);
      await db.execute(
        'INSERT INTO archimancy_actor_receipts (member, operation_id, fingerprint, result, receipt) VALUES (?, ?, ?, ?, ?)',
        'update',
        'legacy-op-1',
        'fp-legacy',
        null,
        '{"operationId":"legacy-op-1"}',
      );

      // Simulate waking the actor twice (onMigrate runs on every wake).
      await migrateActorStoreDatabase(db);
      await migrateActorStoreDatabase(db);

      const cols = await db.execute('PRAGMA table_info(archimancy_actor_receipts)');
      expect(cols.some((col) => col.name === 'recorded_at')).toBe(true);
      const indexes = await db.execute("PRAGMA index_list('archimancy_actor_receipts')");
      expect(indexes.some((idx) => idx.name === 'archimancy_actor_receipts_recorded_at_idx')).toBe(true);
      const rows = await db.execute('SELECT operation_id, recorded_at FROM archimancy_actor_receipts');
      expect(rows).toEqual([{ operation_id: 'legacy-op-1', recorded_at: null }]);
    } finally {
      sqlite.close();
    }
  });

  it('bounds archimancy_actor_receipts to the default 1,000-row cap across 2,000 turns while preserving recent replay entries', async () => {
    const sqlite = await openInMemorySqlite();
    try {
      const db = createRawAccess(sqlite);
      await migrateActorStoreDatabase(db);
      expect(rivetActorDefaultMaxRetainedReceipts).toBe(1_000);

      // Seed a legacy NULL-timestamp row to verify it is evicted before newer rows.
      await insertReceipt(db, 'legacy-null', null);

      const start = 1_700_000_000_000;
      for (let i = 1; i <= 2_000; i += 1) {
        const now = start + i * 1_000;
        await insertReceipt(db, `op-${String(i).padStart(4, '0')}`, now);
        await pruneActorReceipts(db, { now });
      }

      const countRows = await db.execute('SELECT count(*) AS total FROM archimancy_actor_receipts');
      expect(Number(countRows[0]?.total)).toBe(1_000);
      const remaining = (await db.execute('SELECT operation_id FROM archimancy_actor_receipts ORDER BY recorded_at ASC'))
        .map((row) => String(row.operation_id));
      expect(remaining[0]).toBe('op-1001');
      expect(remaining.at(-1)).toBe('op-2000');
      expect(remaining).not.toContain('legacy-null');
    } finally {
      sqlite.close();
    }
  });

  it('preserves receipts with unacknowledged outbox rows past TTL and row cap, then prunes after acknowledgement', async () => {
    const sqlite = await openInMemorySqlite();
    try {
      const db = createRawAccess(sqlite);
      await migrateActorStoreDatabase(db);

      const base = 1_700_000_000_000;
      const retentionMs = 60_000;
      const maxRetainedReceipts = 5;

      // Insert an old receipt with an unacked outbox row.
      await insertReceipt(db, 'op-pinned', base);
      await db.execute(
        'INSERT INTO archimancy_actor_outbox (effect_id, operation_id, record) VALUES (?, ?, ?)',
        'eff-1',
        'op-pinned',
        '{"effectId":"eff-1","operationId":"op-pinned"}',
      );

      // Advance well past TTL and insert more than maxRetainedReceipts newer receipts.
      const now = base + retentionMs * 10;
      for (let i = 1; i <= 8; i += 1) {
        await insertReceipt(db, `op-${i}`, now + i);
      }

      await pruneActorReceipts(db, { now: now + 10, maxRetainedReceipts, receiptRetentionMs: retentionMs });
      let ids = (await db.execute('SELECT operation_id FROM archimancy_actor_receipts ORDER BY COALESCE(recorded_at, 0) ASC'))
        .map((row) => String(row.operation_id));
      // op-pinned is preserved alongside the 5 newest receipts (op-4..op-8).
      expect(ids).toEqual(['op-pinned', 'op-4', 'op-5', 'op-6', 'op-7', 'op-8']);

      // Once the outbox row is acknowledged, the next prune removes op-pinned immediately.
      await db.execute('DELETE FROM archimancy_actor_outbox WHERE effect_id = ?', 'eff-1');
      await pruneActorReceipts(db, { now: now + 10, maxRetainedReceipts, receiptRetentionMs: retentionMs });
      ids = (await db.execute('SELECT operation_id FROM archimancy_actor_receipts ORDER BY COALESCE(recorded_at, 0) ASC'))
        .map((row) => String(row.operation_id));
      expect(ids).toEqual(['op-4', 'op-5', 'op-6', 'op-7', 'op-8']);
    } finally {
      sqlite.close();
    }
  });

  it('prunes expired receipts under the default 7-day TTL in bounded batches and validates options', async () => {
    const sqlite = await openInMemorySqlite();
    try {
      const db = createRawAccess(sqlite);
      await migrateActorStoreDatabase(db);
      expect(rivetActorDefaultReceiptRetentionMs).toBe(7 * 24 * 60 * 60 * 1_000);

      const base = 1_700_000_000_000;
      for (let i = 1; i <= 300; i += 1) {
        await insertReceipt(db, `expired-${i}`, base + i);
      }
      await insertReceipt(db, 'fresh-1', base + rivetActorDefaultReceiptRetentionMs + 5_000);

      const now = base + rivetActorDefaultReceiptRetentionMs + 10_000;
      await pruneActorReceipts(db, { now });
      // First pass removes at most 250 expired rows (bounded batch per commit).
      expect(Number((await db.execute('SELECT count(*) AS total FROM archimancy_actor_receipts'))[0]?.total)).toBe(51);

      await pruneActorReceipts(db, { now });
      const remaining = (await db.execute('SELECT operation_id FROM archimancy_actor_receipts')).map((row) => String(row.operation_id));
      expect(remaining).toEqual(['fresh-1']);
    } finally {
      sqlite.close();
    }

    expect(() => applicationActorStoreActor(async () => {}, { maxRetainedReceipts: 0 })).toThrow(/maxRetainedReceipts/u);
    expect(() => applicationActorStoreActor(async () => {}, { receiptRetentionMs: 0 })).toThrow(/receiptRetentionMs/u);
  });

  it('uses archimancy_actor_receipts_recorded_at_idx without a temp sort and prunes legacy NULL rows first', async () => {
    const sqlite = await openInMemorySqlite();
    try {
      const db = createRawAccess(sqlite);
      await migrateActorStoreDatabase(db);

      const planRows = await db.execute(
        `EXPLAIN QUERY PLAN
         SELECT rowid, operation_id, recorded_at
         FROM archimancy_actor_receipts
         ORDER BY recorded_at DESC, rowid DESC
         LIMIT -1 OFFSET ?`,
        5,
      );
      const planText = planRows.map((row) => String(row.detail ?? '')).join('\n');
      expect(planText).toContain('archimancy_actor_receipts_recorded_at_idx');
      expect(planText).not.toContain('USE TEMP B-TREE FOR ORDER BY');

      // Seed legacy NULL-timestamp rows alongside timestamped rows and verify NULL rows are pruned first.
      await insertReceipt(db, 'legacy-null-1', null);
      await insertReceipt(db, 'legacy-null-2', null);
      const base = 1_700_000_000_000;
      await insertReceipt(db, 'ts-1', base + 1_000);
      await insertReceipt(db, 'ts-2', base + 2_000);
      await insertReceipt(db, 'ts-3', base + 3_000);

      await pruneActorReceipts(db, { now: base + 4_000, maxRetainedReceipts: 3, receiptRetentionMs: 60_000 });
      const remaining = (await db.execute('SELECT operation_id FROM archimancy_actor_receipts ORDER BY recorded_at ASC, rowid ASC'))
        .map((row) => String(row.operation_id));
      expect(remaining).toEqual(['ts-1', 'ts-2', 'ts-3']);
    } finally {
      sqlite.close();
    }
  });

  it('forwards and validates maxRetainedReceipts and receiptRetentionMs through createRivetHostRegistry', () => {
    const connection = { endpoint: 'http://127.0.0.1:6420' };
    const noopDispatch = async () => {};
    const noopCallbacks = {
      execute: async () => ({}),
      startChild: async () => ({ runId: 'c1', admittedAt: new Date(0).toISOString(), alreadyExisted: false }),
      observeChild: async () => undefined,
      cancelChild: async () => undefined,
    };
    const noopSchedule = async () => {};

    expect(() =>
      createRivetHostRegistry(
        connection,
        'neutral',
        'actors',
        noopDispatch,
        noopCallbacks,
        noopSchedule,
        { maxRetainedReceipts: 0 },
      ),
    ).toThrow(/maxRetainedReceipts/u);

    expect(() =>
      createRivetHostRegistry(
        connection,
        'neutral',
        'actors',
        noopDispatch,
        noopCallbacks,
        noopSchedule,
        { receiptRetentionMs: -5 },
      ),
    ).toThrow(/receiptRetentionMs/u);

    expect(() =>
      createRivetHostRegistry(
        connection,
        'neutral',
        'actors',
        noopDispatch,
        noopCallbacks,
        noopSchedule,
        { maxRetainedReceipts: 500, receiptRetentionMs: 60_000 },
      ),
    ).not.toThrow();
  });
});
