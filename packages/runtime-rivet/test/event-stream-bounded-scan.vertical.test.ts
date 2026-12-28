import type { RawAccess } from 'rivetkit/db';
import { describe, expect, it } from 'vitest';
import {
  applicationEventStream,
  ensureEmptyEventStreamIncrementalAutoVacuum,
  eventStreamIncrementalVacuumPages,
  eventStreamMaxScanPagesPerPull,
  eventStreamScanPageSize,
  isEventStreamPullIdle,
  migrateEventStreamDatabase,
  pullEventStreamMessages,
  tryIncrementalVacuum,
} from '../src/event-stream-actor.js';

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
  const loaded: unknown = await import(specifier);
  if (!isRecord(loaded)) {
    throw new Error(`Unable to load SQLite module ${specifier}.`);
  }
  const ctor = Reflect.get(loaded, isBun ? 'Database' : 'DatabaseSync');
  if (typeof ctor !== 'function') {
    throw new Error(`SQLite module ${specifier} did not export a database constructor.`);
  }
  return asSqliteDatabase(Reflect.construct(ctor, [':memory:']));
}

interface ExecutedStatement {
  readonly sql: string;
  readonly args: readonly unknown[];
}

function wrapRawAccess(sqlite: SqliteDatabaseLike, log: ExecutedStatement[]): RawAccess {
  const execute: RawAccess['execute'] = async <TRow extends Record<string, unknown>>(
    query: string,
    ...args: unknown[]
  ): Promise<TRow[]> => {
    log.push({ sql: query, args });
    const statement = sqlite.prepare(query);
    if (/^\s*(?:SELECT|EXPLAIN|PRAGMA)\b|\bRETURNING\b/iu.test(query)) {
      const rows = statement.all(...args);
      const typedRows: TRow[] = [];
      for (const row of rows) {
        if (!isRecord(row)) throw new Error('SQLite returned a non-object row.');
        // typecast: SQLite statement rows are validated as plain objects before returning to RawAccess callers.
        typedRows.push(row as TRow);
      }
      return typedRows;
    }
    statement.run(...args);
    return [];
  };
  const access: RawAccess = {
    execute,
    async transaction(callback) {
      return callback(access);
    },
    async close() {
      sqlite.close();
    },
  };
  return access;
}

describe('Rivet event-stream bounded index-only scan', () => {
  it('uses covering indexes for subject scans and expiry pruning without sorting', async () => {
    const sqlite = await openInMemorySqlite();
    const statements: ExecutedStatement[] = [];
    const database = wrapRawAccess(sqlite, statements);
    try {
      await migrateEventStreamDatabase(database);
      const scanPlan = await database.execute(
        'EXPLAIN QUERY PLAN SELECT sequence, subject FROM archimancy_messages WHERE channel = ? AND sequence > ? ORDER BY sequence LIMIT ?',
        'commands', 0, eventStreamScanPageSize,
      );
      const scanPlanText = scanPlan.map((row) => String(row.detail ?? '')).join('\n');
      expect(scanPlanText).toContain('COVERING INDEX archimancy_messages_channel_subject');
      expect(scanPlanText).not.toContain('TEMP B-TREE');

      const prunePlan = await database.execute(
        'EXPLAIN QUERY PLAN SELECT sequence FROM archimancy_messages WHERE appended_at < ? ORDER BY appended_at, sequence LIMIT ?',
        1_000, 256,
      );
      const prunePlanText = prunePlan.map((row) => String(row.detail ?? '')).join('\n');
      expect(prunePlanText).toContain('COVERING INDEX archimancy_messages_age');
      expect(prunePlanText).not.toContain('TEMP B-TREE');
    } finally {
      await database.close();
    }
  });

  it('bounds scan pages per pull, commits cursor on empty matches, and skips non-matching multi-KB envelopes', async () => {
    const sqlite = await openInMemorySqlite();
    const statements: ExecutedStatement[] = [];
    const database = wrapRawAccess(sqlite, statements);
    try {
      await migrateEventStreamDatabase(database);
      const maxRowsPerPull = eventStreamMaxScanPagesPerPull * eventStreamScanPageSize;
      const nonMatchingCount = maxRowsPerPull * 2 + 452;
      const largeEnvelope = JSON.stringify({
        id: 'large-payload',
        payload: { padding: 'x'.repeat(8_192) },
      });
      const insert = sqlite.prepare(
        'INSERT INTO archimancy_messages (message_id, channel, subject, envelope, appended_at) VALUES (?, ?, ?, ?, ?)',
      );
      sqlite.prepare('BEGIN').run();
      for (let i = 1; i <= nonMatchingCount; i += 1) {
        insert.run(`msg-${i}`, 'commands', `commands.other-command.v1.part-${i}`, largeEnvelope, 1_000 + i);
      }
      const targetEnvelope = JSON.stringify({ id: 'target-match', payload: { ok: true } });
      insert.run(
        'msg-target',
        'commands',
        'commands.target-command.v1.part-1',
        targetEnvelope,
        1_000 + nonMatchingCount + 1,
      );
      sqlite.prepare('COMMIT').run();

      const pullRequest = {
        consumer: 'selective-processor',
        channel: 'commands' as const,
        max: 8,
        ackWaitMs: 30_000,
        subjects: ['commands.target-command.v1.'],
      };

      // Pull 1: scans strictly 1 bounded window (1,024 rows), returns [], advances cursor, reads 0 envelopes.
      statements.length = 0;
      const first = await pullEventStreamMessages(database, pullRequest, 50_000);
      expect(first).toEqual([]);
      const firstCursorRows = await database.execute('SELECT cursor FROM archimancy_consumers WHERE name = ?', 'selective-processor');
      expect(Number(firstCursorRows[0]?.cursor)).toBe(maxRowsPerPull);
      const firstScanQueries = statements.filter((entry) => entry.sql.includes('FROM archimancy_messages'));
      expect(firstScanQueries).toHaveLength(eventStreamMaxScanPagesPerPull);
      expect(firstScanQueries.every((entry) => !entry.sql.includes('envelope'))).toBe(true);

      // Pull 2: advances another bounded window (to 2,048), still 0 envelope reads from archimancy_messages.
      statements.length = 0;
      const second = await pullEventStreamMessages(database, pullRequest, 50_100);
      expect(second).toEqual([]);
      const secondCursorRows = await database.execute('SELECT cursor FROM archimancy_consumers WHERE name = ?', 'selective-processor');
      expect(Number(secondCursorRows[0]?.cursor)).toBe(maxRowsPerPull * 2);
      const secondEnvelopeQueries = statements.filter((entry) =>
        entry.sql.includes('FROM archimancy_messages') && entry.sql.includes('envelope'),
      );
      expect(secondEnvelopeQueries).toHaveLength(0);

      // Pull 3: reaches target message and fetches ONLY the single matched sequence's envelope by primary key.
      statements.length = 0;
      const third = await pullEventStreamMessages(database, pullRequest, 50_200);
      expect(third).toEqual([{
        sequence: nonMatchingCount + 1,
        deliveryCount: 1,
        subject: 'commands.target-command.v1.part-1',
        envelope: targetEnvelope,
      }]);
      const thirdCursorRows = await database.execute('SELECT cursor FROM archimancy_consumers WHERE name = ?', 'selective-processor');
      expect(Number(thirdCursorRows[0]?.cursor)).toBe(nonMatchingCount + 1);
      const thirdEnvelopeQueries = statements.filter((entry) =>
        entry.sql.includes('FROM archimancy_messages') && entry.sql.includes('envelope'),
      );
      expect(thirdEnvelopeQueries).toHaveLength(1);
      expect(thirdEnvelopeQueries[0]?.args).toEqual([nonMatchingCount + 1]);
    } finally {
      await database.close();
    }
  });

  it('stops at the requested max mid-page without skipping subsequent matches', async () => {
    const sqlite = await openInMemorySqlite();
    const statements: ExecutedStatement[] = [];
    const database = wrapRawAccess(sqlite, statements);
    try {
      await migrateEventStreamDatabase(database);
      const insert = sqlite.prepare(
        'INSERT INTO archimancy_messages (message_id, channel, subject, envelope, appended_at) VALUES (?, ?, ?, ?, ?)',
      );
      for (let i = 1; i <= 10; i += 1) {
        const subject = i % 2 === 0 ? `commands.batch-work.v1.k-${i}` : `commands.ignored.v1.k-${i}`;
        insert.run(`m-${i}`, 'commands', subject, JSON.stringify({ seq: i }), 1_000 + i);
      }
      const firstBatch = await pullEventStreamMessages(database, {
        consumer: 'batch-worker',
        channel: 'commands',
        max: 2,
        ackWaitMs: 30_000,
        subjects: ['commands.batch-work.v1.'],
      }, 20_000);
      expect(firstBatch.map((delivery) => delivery.sequence)).toEqual([2, 4]);
      const midCursor = await database.execute('SELECT cursor FROM archimancy_consumers WHERE name = ?', 'batch-worker');
      expect(Number(midCursor[0]?.cursor)).toBe(4);

      const secondBatch = await pullEventStreamMessages(database, {
        consumer: 'batch-worker',
        channel: 'commands',
        max: 2,
        ackWaitMs: 30_000,
        subjects: ['commands.batch-work.v1.'],
      }, 20_100);
      expect(secondBatch.map((delivery) => delivery.sequence)).toEqual([6, 8]);
      const finalCursor = await database.execute('SELECT cursor FROM archimancy_consumers WHERE name = ?', 'batch-worker');
      expect(Number(finalCursor[0]?.cursor)).toBe(8);
    } finally {
      await database.close();
    }
  });

  it('skips write transactions and redundant consumer INSERTs on idle pulls', async () => {
    const sqlite = await openInMemorySqlite();
    const statements: ExecutedStatement[] = [];
    const database = wrapRawAccess(sqlite, statements);
    try {
      await migrateEventStreamDatabase(database);
      const request = {
        consumer: 'idle-worker',
        channel: 'events' as const,
        max: 4,
        ackWaitMs: 30_000,
      };

      // Unregistered consumer must fall through to the transactional pull to register itself.
      expect(await isEventStreamPullIdle(database, request, 1_000)).toBe(false);
      expect(await pullEventStreamMessages(database, request, 1_000)).toEqual([]);
      expect(statements.filter((s) => /^\s*INSERT\b/iu.test(s.sql))).toHaveLength(1);

      // Once registered on an empty stream, idle check is read-only and returns true.
      statements.length = 0;
      expect(await isEventStreamPullIdle(database, request, 1_100)).toBe(true);
      expect(statements.every((s) => /^\s*SELECT\b/iu.test(s.sql))).toBe(true);

      // Channel mismatch still fails closed with consumer_incompatible.
      await expect(
        isEventStreamPullIdle(database, { ...request, channel: 'commands' }, 1_100),
      ).rejects.toMatchObject({ code: 'consumer_incompatible' });

      // Repeated pullEventStreamMessages for an existing consumer issues zero redundant consumer INSERTs.
      statements.length = 0;
      expect(await pullEventStreamMessages(database, request, 1_200)).toEqual([]);
      expect(statements.filter((s) => /^\s*INSERT\b/iu.test(s.sql))).toHaveLength(0);

      // A fresh message wakes the pull out of idle immediately.
      sqlite.prepare(
        'INSERT INTO archimancy_messages (message_id, channel, subject, envelope, appended_at) VALUES (?, ?, ?, ?, ?)',
      ).run('m-1', 'events', 'events.sample.v1.k-1', JSON.stringify({ id: 'm-1' }), 1_250);
      expect(await isEventStreamPullIdle(database, request, 1_300)).toBe(false);
      const delivered = await pullEventStreamMessages(database, request, 1_300);
      expect(delivered).toHaveLength(1);

      // While ack is pending (not yet due) and cursor is caught up, stream is idle again.
      expect(await isEventStreamPullIdle(database, request, 10_000)).toBe(true);
      // Once ackWait expires, redelivery is due so stream leaves idle.
      expect(await isEventStreamPullIdle(database, request, 31_300)).toBe(false);
    } finally {
      await database.close();
    }
  });

  it('enables incremental auto_vacuum on empty stream DBs and runs bounded incremental_vacuum after pruning', async () => {
    const sqlite = await openInMemorySqlite();
    const statements: ExecutedStatement[] = [];
    const database = wrapRawAccess(sqlite, statements);
    try {
      // Simulate RivetKit's migration savepoint where PRAGMA auto_vacuum inside onMigrate is ignored.
      sqlite.prepare('BEGIN IMMEDIATE').run();
      sqlite.prepare('SAVEPOINT __rivet_on_migrate').run();
      await migrateEventStreamDatabase(database);
      sqlite.prepare('RELEASE SAVEPOINT __rivet_on_migrate').run();
      sqlite.prepare('COMMIT').run();

      expect(await ensureEmptyEventStreamIncrementalAutoVacuum(database)).toBe(true);
      const modeRow = await database.execute('PRAGMA auto_vacuum');
      expect(Number(modeRow[0]?.auto_vacuum)).toBe(2);
      // Idempotent once already INCREMENTAL.
      expect(await ensureEmptyEventStreamIncrementalAutoVacuum(database)).toBe(false);

      // Populate and prune via applicationEventStream.append, asserting incremental_vacuum runs outside transaction.
      if (!isRecord(applicationEventStream)) throw new Error('Expected event stream actor.');
      const config = Reflect.get(applicationEventStream, 'config');
      const actions = isRecord(config) ? Reflect.get(config, 'actions') : undefined;
      const append = isRecord(actions) ? Reflect.get(actions, 'append') : undefined;
      if (typeof append !== 'function') throw new Error('Expected append action.');

      const payload = JSON.stringify({ data: 'x'.repeat(4000) });
      for (let i = 0; i < 40; i += 1) {
        sqlite.prepare(
          'INSERT INTO archimancy_messages (message_id, channel, subject, envelope, appended_at) VALUES (?, ?, ?, ?, ?)',
        ).run(`old-${i}`, 'events', 'events.sample.v1.k', payload, 1);
      }
      const beforePages = Number((await database.execute('PRAGMA page_count'))[0]?.page_count);
      statements.length = 0;
      let inTransaction = false;
      let vacuumRanInTransaction = false;
      const txDatabase: RawAccess = {
        execute: async <TRow extends Record<string, unknown>>(query: string, ...args: unknown[]) => {
          if (/PRAGMA incremental_vacuum/iu.test(query) && inTransaction) {
            vacuumRanInTransaction = true;
          }
          return database.execute<TRow>(query, ...args);
        },
        transaction: async <T>(callback: (tx: RawAccess) => Promise<T> | T) => {
          inTransaction = true;
          try {
            return await callback(txDatabase);
          } finally {
            inTransaction = false;
          }
        },
        close: async () => undefined,
      };

      const appendFn: unknown = append;
      // typecast: invokes inspected Rivet event stream append action directly in deterministic unit tests.
      await (appendFn as (c: Record<string, unknown>, req: Record<string, unknown>) => Promise<unknown>)(
        { db: txDatabase },
        {
          messageId: 'fresh-1',
          channel: 'events',
          subject: 'events.sample.v1.k',
          envelope: JSON.stringify({ ok: true }),
          retentionMs: 60_000,
        },
      );
      expect(vacuumRanInTransaction).toBe(false);
      expect(statements.some((s) => s.sql === `PRAGMA incremental_vacuum(${String(eventStreamIncrementalVacuumPages)})`)).toBe(true);
      const afterPages = Number((await database.execute('PRAGMA page_count'))[0]?.page_count);
      expect(afterPages).toBeLessThan(beforePages);
      expect(await tryIncrementalVacuum(database, 0)).toBe(false);
    } finally {
      await database.close();
    }
  });

  it('never runs a blocking VACUUM on populated legacy stream databases during onWake', async () => {
    const sqlite = await openInMemorySqlite();
    const statements: ExecutedStatement[] = [];
    const database = wrapRawAccess(sqlite, statements);
    try {
      sqlite.prepare('BEGIN IMMEDIATE').run();
      sqlite.prepare('SAVEPOINT __rivet_on_migrate').run();
      await migrateEventStreamDatabase(database);
      sqlite.prepare('RELEASE SAVEPOINT __rivet_on_migrate').run();
      sqlite.prepare('COMMIT').run();
      sqlite.prepare(
        'INSERT INTO archimancy_messages (message_id, channel, subject, envelope, appended_at) VALUES (?, ?, ?, ?, ?)',
      ).run('legacy-1', 'events', 'events.sample.v1.k', '{}', 1_000);
      statements.length = 0;

      expect(await ensureEmptyEventStreamIncrementalAutoVacuum(database)).toBe(false);
      expect(statements.some((s) => /^\s*VACUUM\b/iu.test(s.sql))).toBe(false);
    } finally {
      await database.close();
    }
  });
});
