import type { RawAccess } from 'rivetkit/db';
import { describe, expect, it, vi } from 'vitest';
import {
  defaultRivetEventRetentionSeconds,
  resolveRivetEventRetentionSeconds,
} from '../src/event-log.js';
import { applicationEventStream, tryIncrementalVacuum } from '../src/event-stream-actor.js';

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
      if (normalized.startsWith('SELECT') || normalized.startsWith('PRAGMA') || /\bRETURNING\b/iu.test(sql)) {
        // typecast: SQLite test adapter returns rows matching the caller's typed ExecuteFunction query.
        return stmt.all(...args) as T[];
      }
      stmt.run(...args);
      return [];
    },
  };
}

function getStreamInternals(): {
  readonly onMigrate: (db: Pick<RawAccess, 'execute'>) => Promise<void>;
  readonly append: (c: Record<string, unknown>, req: Record<string, unknown>) => Promise<unknown>;
} {
  const config = isRecord(applicationEventStream) ? Reflect.get(applicationEventStream, 'config') : undefined;
  const dbCfg = isRecord(config) ? Reflect.get(config, 'db') : undefined;
  const actions = isRecord(config) ? Reflect.get(config, 'actions') : undefined;
  const onMigrate: unknown = isRecord(dbCfg) ? Reflect.get(dbCfg, 'onMigrate') : undefined;
  const append: unknown = isRecord(actions) ? Reflect.get(actions, 'append') : undefined;
  if (typeof onMigrate !== 'function' || typeof append !== 'function') {
    throw new Error('Expected applicationEventStream lifecycle hooks.');
  }
  return {
    // typecast: invokes inspected Rivet actor hook directly in deterministic unit test.
    onMigrate: onMigrate as (db: Pick<RawAccess, 'execute'>) => Promise<void>,
    // typecast: invokes inspected Rivet actor action directly in deterministic unit test.
    append: append as (c: Record<string, unknown>, req: Record<string, unknown>) => Promise<unknown>,
  };
}

describe('Rivet event-log retention environment override and pruning', () => {
  it('defaults to 7 days, lets ARCHIMANCY_RIVET_EVENT_RETENTION_SECONDS override compiled options, and fails closed on invalid values', () => {
    expect(defaultRivetEventRetentionSeconds).toBe(604_800);
    expect(resolveRivetEventRetentionSeconds(undefined, {})).toBe(604_800);
    expect(resolveRivetEventRetentionSeconds(86_400, {})).toBe(86_400);
    expect(resolveRivetEventRetentionSeconds(86_400, { ARCHIMANCY_RIVET_EVENT_RETENTION_SECONDS: '   ' })).toBe(86_400);
    expect(resolveRivetEventRetentionSeconds(604_800, { ARCHIMANCY_RIVET_EVENT_RETENTION_SECONDS: '3600' })).toBe(3_600);
    expect(resolveRivetEventRetentionSeconds(604_800, { ARCHIMANCY_RIVET_EVENT_RETENTION_SECONDS: '86400' })).toBe(86_400);

    for (const invalidEnv of ['0', '59', '-60', '1.5', 'NaN', 'abc']) {
      expect(() => resolveRivetEventRetentionSeconds(undefined, { ARCHIMANCY_RIVET_EVENT_RETENTION_SECONDS: invalidEnv }))
        .toThrow(/RIVET_EVENT_RETENTION_INVALID/u);
    }
    for (const invalidOpt of [0, 59, -1, 1.5, Number.NaN]) {
      expect(() => resolveRivetEventRetentionSeconds(invalidOpt, {}))
        .toThrow(/RIVET_EVENT_RETENTION_INVALID/u);
    }
  });

  it('prunes expired messages and deliveries and reclaims SQLite freelist pages under a short retentionSeconds', async () => {
    const sqlite = await openInMemorySqlite();
    const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
    const largeEnvelope = JSON.stringify({ payload: 'z'.repeat(64 * 1_024) });
    vi.useFakeTimers();
    try {
      vi.setSystemTime(baseMs);
      const db = createRawAccess(sqlite);
      await db.execute('PRAGMA auto_vacuum = INCREMENTAL');
      const txDb = {
        execute: db.execute,
        transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(db),
      };
      const stream = getStreamInternals();
      await stream.onMigrate(txDb);

      const retentionMs = 120_000;
      for (let i = 0; i < 4; i += 1) {
        await stream.append(
          { actorId: 'stream-1', db: txDb },
          {
            messageId: `old-${i}`,
            channel: 'events',
            subject: 'events.neutral.v1',
            envelope: largeEnvelope,
            retentionMs,
          },
        );
      }
      // Seed delivery rows pointing at the expired messages.
      for (let seq = 1; seq <= 4; seq += 1) {
        await db.execute(
          `INSERT INTO archimancy_deliveries (consumer, sequence, delivery_count, available_at)
           VALUES ('c1', ?, 1, ?)`,
          seq,
          baseMs,
        );
      }

      const freelistBefore = Number((await db.execute('PRAGMA freelist_count'))[0]?.freelist_count);
      vi.setSystemTime(baseMs + retentionMs + 1_000);
      await stream.append(
        { actorId: 'stream-1', db: txDb },
        {
          messageId: 'fresh-1',
          channel: 'events',
          subject: 'events.neutral.v1',
          envelope: JSON.stringify({ payload: 'ok' }),
          retentionMs,
        },
      );

      expect(Number((await db.execute('SELECT count(*) AS n FROM archimancy_messages'))[0]?.n)).toBe(1);
      expect(Number((await db.execute('SELECT count(*) AS n FROM archimancy_deliveries'))[0]?.n)).toBe(0);
      expect(freelistBefore).toBe(0);
      // After prune + tryIncrementalVacuum inside append(), freelist pages are reclaimed back down to 0.
      const freelistAfter = Number((await db.execute('PRAGMA freelist_count'))[0]?.freelist_count);
      expect(freelistAfter).toBe(0);
      expect(await tryIncrementalVacuum(db)).toBe(true);
    } finally {
      vi.useRealTimers();
      sqlite.close();
    }
  });
});
