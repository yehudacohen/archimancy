import { setup } from 'rivetkit';
import { createClient } from 'rivetkit/client';
import type { RawAccess } from 'rivetkit/db';
import { describe, expect, it, vi } from 'vitest';
import {
  applicationActorStoreActor,
  migrateActorStoreDatabase,
  type RivetActorAlarmDispatch,
} from '../src/actor-store-actor.js';
import { startLocalRivetEngine } from './local-rivet-engine.js';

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

function getAction(actorDef: unknown, name: string): (c: Record<string, unknown>, arg?: unknown) => Promise<unknown> {
  const config = isRecord(actorDef) ? Reflect.get(actorDef, 'config') : undefined;
  const actions = isRecord(config) ? Reflect.get(config, 'actions') : undefined;
  const fn = isRecord(actions) ? Reflect.get(actions, name) : undefined;
  if (typeof fn !== 'function') throw new Error(`Missing actor action ${name}`);
  // typecast: invokes inspected Rivet actor action directly in deterministic unit test.
  return fn as (c: Record<string, unknown>, arg?: unknown) => Promise<unknown>;
}

describe('applicationActorStoreActor alarm wakeup reliability', () => {
  it('never treats an active or already-due fireAlarms entry as covering a new future alarm, and deduplicates live future alarms', async () => {
    const sqlite = await openInMemorySqlite();
    const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
    vi.useFakeTimers();
    try {
      vi.setSystemTime(baseMs);
      const db = createRawAccess(sqlite);
      await migrateActorStoreDatabase(db);

      const actorDef = applicationActorStoreActor(async () => undefined);
      const scheduleAlarm = getAction(actorDef, 'scheduleAlarm');
      const vars = { inflight: new Set<string>(), dispatchFailures: new Map<string, { readonly failures: number; readonly retryAt: number }>(), firingCount: 0, armChain: Promise.resolve() };
      const scheduled: { readonly action: string; readonly runAt: number }[] = [
        { action: 'fireAlarms', runAt: baseMs - 100 }, // stale/active already-due entry
      ];
      const schedule = {
        list: async () => [...scheduled],
        at: async (runAt: number, action: string) => {
          scheduled.push({ action, runAt });
          return `a-${scheduled.length}`;
        },
      };

      const futureAt = baseMs + 5_000;
      await scheduleAlarm(
        { db, vars, schedule },
        { alarmId: 'tick', member: 'onTick', input: {}, scheduledAt: new Date(futureAt).toISOString() },
      );
      expect(scheduled).toContainEqual({ action: 'fireAlarms', runAt: futureAt });

      // A second schedule at an equal/later time reuses the live future alarm (no duplicate storm).
      const countBefore = scheduled.length;
      await scheduleAlarm(
        { db, vars, schedule },
        { alarmId: 'tick-later', member: 'onTick', input: {}, scheduledAt: new Date(futureAt + 2_000).toISOString() },
      );
      expect(scheduled).toHaveLength(countBefore);
    } finally {
      vi.useRealTimers();
      sqlite.close();
    }
  });

  it('arms a rescheduled occurrence of the same alarmId while the prior occurrence is in flight, and re-arms if dispatch rejects without completing', async () => {
    const sqlite = await openInMemorySqlite();
    const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
    vi.useFakeTimers();
    try {
      vi.setSystemTime(baseMs);
      const db = createRawAccess(sqlite);
      await migrateActorStoreDatabase(db);

      const waitUntilPromises: Promise<unknown>[] = [];
      let rejectDispatch: ((err: Error) => void) | undefined;
      let dispatchedCount = 0;
      const dispatch: RivetActorAlarmDispatch = async () => {
        dispatchedCount += 1;
        await new Promise<void>((_resolve, reject) => {
          rejectDispatch = reject;
        });
      };

      const actorDef = applicationActorStoreActor(dispatch);
      const scheduleAlarm = getAction(actorDef, 'scheduleAlarm');
      const fireAlarms = getAction(actorDef, 'fireAlarms');
      const vars = { inflight: new Set<string>(), dispatchFailures: new Map<string, { readonly failures: number; readonly retryAt: number }>(), firingCount: 0, armChain: Promise.resolve() };
      const scheduled: { readonly action: string; readonly runAt: number }[] = [];
      const schedule = {
        list: async () => [...scheduled],
        at: async (runAt: number, action: string) => {
          scheduled.push({ action, runAt });
          return `a-${scheduled.length}`;
        },
      };
      const context = {
        key: ['neutral.actor', 'k1'],
        db,
        vars,
        schedule,
        waitUntil: (p: Promise<unknown>) => {
          waitUntilPromises.push(p.catch(() => undefined));
        },
      };

      // Schedule occurrence 1 at baseMs and fire it (leaving it in-flight).
      await scheduleAlarm(context, {
        alarmId: 'loop',
        member: 'onTick',
        input: { n: 1 },
        scheduledAt: new Date(baseMs).toISOString(),
      });
      scheduled.length = 0;
      await fireAlarms(context);
      expect(dispatchedCount).toBe(1);
      expect(vars.inflight.size).toBe(1);

      // Reschedule the SAME alarmId for +1000ms while occurrence 1 is still in flight.
      const nextAt = baseMs + 1_000;
      await scheduleAlarm(context, {
        alarmId: 'loop',
        member: 'onTick',
        input: { n: 2 },
        scheduledAt: new Date(nextAt).toISOString(),
      });
      expect(scheduled).toContainEqual({ action: 'fireAlarms', runAt: nextAt });

      // Simulate occurrence 1 rejecting without calling completeAlarm/retryAlarm:
      // .finally() clears occurrence 1 and re-arms safely (at >= nextAt or with backoff floor).
      scheduled.length = 0;
      await db.execute(
        'UPDATE archimancy_actor_alarms SET available_at = ?, scheduled_at = ? WHERE alarm_id = ?',
        baseMs,
        new Date(baseMs).toISOString(),
        'loop',
      );
      rejectDispatch?.(new Error('transient-dispatch-failure'));
      await Promise.all(waitUntilPromises);
      expect(vars.inflight.size).toBe(0);
      expect(scheduled).toHaveLength(1);
      expect(scheduled[0]?.runAt).toBe(baseMs + 100);
    } finally {
      vi.useRealTimers();
      sqlite.close();
    }
  });

  it('delivers 4 sequential chained self-rescheduling alarms on a real Local Rivet Engine without external wakeups', async () => {
    const engine = await startLocalRivetEngine({ pool: 'actors' });
    const ticks: number[] = [];
    let clientHandleRef: {
      completeAlarm(occ: { readonly alarmId: string; readonly scheduledAt: string }): Promise<void>;
      scheduleAlarm(rec: {
        readonly alarmId: string;
        readonly member: string;
        readonly input: object;
        readonly scheduledAt: string;
      }): Promise<void>;
    } | undefined;

    const dispatch: RivetActorAlarmDispatch = async (_identity, alarm) => {
      const n = Number(Reflect.get(alarm.input, 'tick'));
      ticks.push(n);
      if (n < 4 && clientHandleRef) {
        // Reschedule the SAME alarmId BEFORE completing the current occurrence, matching a real actor turn.
        await clientHandleRef.scheduleAlarm({
          alarmId: alarm.alarmId,
          member: alarm.member,
          input: { tick: n + 1 },
          scheduledAt: new Date(Date.now() + 300).toISOString(),
        });
      }
      await clientHandleRef?.completeAlarm({
        alarmId: alarm.alarmId,
        scheduledAt: alarm.scheduledAt,
      });
    };

    const store = applicationActorStoreActor(dispatch, { sleepTimeoutMs: 500 });
    const registry = setup({
      use: { applicationActorStore: store },
      endpoint: engine.connection.endpoint,
      namespace: engine.connection.namespace ?? 'default',
      ...(engine.connection.token ? { token: engine.connection.token } : {}),
      node: { poolName: 'actors' },
      noWelcome: true,
      shutdown: { disableSignalHandlers: true },
    });
    const started = registry.startAndWait();
    const client = createClient<typeof registry>({
      endpoint: engine.connection.endpoint,
      namespace: engine.connection.namespace ?? 'default',
      ...(engine.connection.token ? { token: engine.connection.token } : {}),
      poolName: 'actors',
    });

    try {
      await started;
      const handle = client.applicationActorStore.getOrCreate(['neutral.chained', 'k-chain']);
      clientHandleRef = handle;

      // Single external wakeup arms tick 1; ticks 2, 3, and 4 must fire solely via alarm self-rescheduling.
      await handle.scheduleAlarm({
        alarmId: 'heartbeat',
        member: 'onTick',
        input: { tick: 1 },
        scheduledAt: new Date(Date.now() + 250).toISOString(),
      });

      const deadline = Date.now() + 15_000;
      while (ticks.length < 4 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
      expect(ticks).toEqual([1, 2, 3, 4]);
    } finally {
      await registry.shutdown();
      await engine.stop();
    }
  }, 60_000);

  it('backs off dispatch failure re-arms exponentially up to 30s, resets on success/complete/retry/cancel, and prunes stale entries', async () => {
    const sqlite = await openInMemorySqlite();
    const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
    vi.useFakeTimers();
    try {
      vi.setSystemTime(baseMs);
      const db = createRawAccess(sqlite);
      await migrateActorStoreDatabase(db);

      let shouldFail = true;
      const dispatchedIds: string[] = [];
      const waitUntilPromises: Promise<unknown>[] = [];
      const dispatch: RivetActorAlarmDispatch = async (_identity, alarm) => {
        dispatchedIds.push(alarm.alarmId);
        if (shouldFail && alarm.alarmId === 'flaky') throw new Error('repeated-dispatch-failure');
      };

      const actorDef = applicationActorStoreActor(dispatch);
      const scheduleAlarm = getAction(actorDef, 'scheduleAlarm');
      const completeAlarm = getAction(actorDef, 'completeAlarm');
      const retryAlarm = getAction(actorDef, 'retryAlarm');
      const cancelAlarm = getAction(actorDef, 'cancelAlarm');
      const fireAlarms = getAction(actorDef, 'fireAlarms');
      const vars = { inflight: new Set<string>(), dispatchFailures: new Map<string, { readonly failures: number; readonly retryAt: number }>(), firingCount: 0, armChain: Promise.resolve() };
      const scheduled: { readonly action: string; readonly runAt: number }[] = [];
      const schedule = {
        list: async () => [...scheduled],
        at: async (runAt: number, action: string) => {
          scheduled.push({ action, runAt });
          return `a-${scheduled.length}`;
        },
      };
      const context = {
        key: ['neutral.backoff', 'k1'],
        db,
        vars,
        schedule,
        waitUntil: (p: Promise<unknown>) => {
          waitUntilPromises.push(p.catch(() => undefined));
        },
      };

      const scheduledAt = new Date(baseMs).toISOString();
      await scheduleAlarm(context, {
        alarmId: 'flaky',
        member: 'onTick',
        input: {},
        scheduledAt,
      });

      let currentMs = baseMs;
      const expectedDelays = [100, 200, 400, 800, 1_600, 3_200, 6_400, 12_800, 25_600, 30_000, 30_000];
      for (const expectedDelay of expectedDelays) {
        vi.setSystemTime(currentMs);
        scheduled.length = 0;
        waitUntilPromises.length = 0;
        await fireAlarms(context);
        await Promise.all(waitUntilPromises);
        expect(scheduled).toEqual([{ action: 'fireAlarms', runAt: currentMs + expectedDelay }]);
        currentMs += expectedDelay;
      }

      // Waking early before retryAt must not re-dispatch the backed-off alarm, while a healthy sibling fires immediately.
      dispatchedIds.length = 0;
      await scheduleAlarm(context, { alarmId: 'healthy', member: 'onTick', input: {}, scheduledAt: new Date(currentMs - 1_000).toISOString() });
      vi.setSystemTime(currentMs - 1_000);
      waitUntilPromises.length = 0;
      await fireAlarms(context);
      await Promise.all(waitUntilPromises);
      expect(dispatchedIds).toEqual(['healthy']);
      await completeAlarm(context, { alarmId: 'healthy', scheduledAt: new Date(currentMs - 1_000).toISOString() });

      // Reset via successful dispatch -> next failure starts back at 100ms.
      vi.setSystemTime(currentMs);
      shouldFail = false;
      scheduled.length = 0;
      waitUntilPromises.length = 0;
      await fireAlarms(context);
      await Promise.all(waitUntilPromises);
      expect(vars.dispatchFailures.size).toBe(0);

      shouldFail = true;
      scheduled.length = 0;
      waitUntilPromises.length = 0;
      await fireAlarms(context);
      await Promise.all(waitUntilPromises);
      expect(scheduled).toEqual([{ action: 'fireAlarms', runAt: currentMs + 100 }]);

      // Reset via retryAlarm -> next failure starts back at 100ms.
      await retryAlarm(context, { alarmId: 'flaky', scheduledAt, retryAt: currentMs });
      expect(vars.dispatchFailures.size).toBe(0);
      scheduled.length = 0;
      waitUntilPromises.length = 0;
      await fireAlarms(context);
      await Promise.all(waitUntilPromises);
      expect(scheduled).toEqual([{ action: 'fireAlarms', runAt: currentMs + 100 }]);

      // Reset via completeAlarm (and prune stale keys on armAlarms).
      vars.dispatchFailures.set('removed-alarm\u00002026-12-01T00:00:00.000Z', { failures: 5, retryAt: currentMs + 1_600 });
      await completeAlarm(context, { alarmId: 'flaky', scheduledAt });
      expect(vars.dispatchFailures.size).toBe(0);

      // Reset via cancelAlarm clears all occurrences of the cancelled alarmId.
      const cancelAt = new Date(currentMs + 2_000).toISOString();
      await scheduleAlarm(context, { alarmId: 'gone', member: 'onTick', input: {}, scheduledAt: cancelAt });
      vars.dispatchFailures.set(`gone\0${cancelAt}`, { failures: 4, retryAt: currentMs + 800 });
      await cancelAlarm(context, { alarmId: 'gone' });
      expect(vars.dispatchFailures.size).toBe(0);
    } finally {
      vi.useRealTimers();
      sqlite.close();
    }
  });

  it('runs armAlarms before decrementing firingCount and still decrements firingCount if armAlarms throws', async () => {
    const sqlite = await openInMemorySqlite();
    const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
    vi.useFakeTimers();
    try {
      vi.setSystemTime(baseMs);
      const db = createRawAccess(sqlite);
      await migrateActorStoreDatabase(db);

      const actorDef = applicationActorStoreActor(async () => undefined);
      const fireAlarms = getAction(actorDef, 'fireAlarms');
      const vars = { inflight: new Set<string>(), dispatchFailures: new Map<string, { readonly failures: number; readonly retryAt: number }>(), firingCount: 0, armChain: Promise.resolve() };
      const scheduled: { readonly action: string; readonly runAt: number }[] = [
        { action: 'fireAlarms', runAt: baseMs - 100 }, // active already-due entry still in schedule.list()
      ];
      let observedFiringCountInList = -1;
      let throwOnAt = false;
      const schedule = {
        list: async () => {
          observedFiringCountInList = vars.firingCount;
          return [...scheduled];
        },
        at: async (runAt: number, action: string) => {
          if (throwOnAt) throw new Error('schedule-at-boom');
          scheduled.push({ action, runAt });
          return `a-${scheduled.length}`;
        },
      };
      const context = {
        key: ['neutral.firing', 'k1'],
        db,
        vars,
        schedule,
        waitUntil: (p: Promise<unknown>) => {
          void p.catch(() => undefined);
        },
      };

      const scheduledAt = new Date(baseMs - 10).toISOString();
      await db.execute(
        'INSERT INTO archimancy_actor_alarms (alarm_id, member, input, scheduled_at, idempotency_key, authority, telemetry, attempts, available_at) VALUES (?, ?, ?, ?, NULL, NULL, NULL, 0, ?)',
        'due-second',
        'onTick',
        '{}',
        scheduledAt,
        baseMs - 10,
      );
      const originalExecute = db.execute;
      const interceptDb: Pick<RawAccess, 'execute'> = {
        execute: async <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, ...args: unknown[]): Promise<T[]> => {
          if (sql.includes('ORDER BY available_at, scheduled_at, alarm_id')) {
            // Reveal a due-now alarm right after fireAlarms' loop finishes (just as a concurrent commit would).
            vars.inflight.delete(`due-second\0${scheduledAt}`);
          }
          return originalExecute<T>(sql, ...args);
        },
      };

      vars.inflight.add(`due-second\0${scheduledAt}`);
      await fireAlarms({ ...context, db: interceptDb });
      expect(observedFiringCountInList).toBe(1);
      expect(vars.firingCount).toBe(0);
      expect(scheduled).toContainEqual({ action: 'fireAlarms', runAt: baseMs });

      // Even if armAlarms throws inside finally, firingCount must return to 0.
      throwOnAt = true;
      scheduled.length = 1;
      vars.inflight.add(`due-second\0${scheduledAt}`);
      await expect(fireAlarms({ ...context, db: interceptDb })).rejects.toThrow('schedule-at-boom');
      expect(vars.firingCount).toBe(0);
    } finally {
      vi.useRealTimers();
      sqlite.close();
    }
  });

  it('backs off repeated dispatch rejections on a real Local Rivet Engine and delivers once dispatch recovers', async () => {
    const engine = await startLocalRivetEngine({ pool: 'actors' });
    const attemptTimes: number[] = [];
    let delivered = false;
    let clientHandleRef: {
      completeAlarm(occ: { readonly alarmId: string; readonly scheduledAt: string }): Promise<void>;
    } | undefined;

    const dispatch: RivetActorAlarmDispatch = async (_identity, alarm) => {
      attemptTimes.push(Date.now());
      if (attemptTimes.length <= 3) {
        throw new Error(`transient-${attemptTimes.length}`);
      }
      delivered = true;
      await clientHandleRef?.completeAlarm({
        alarmId: alarm.alarmId,
        scheduledAt: alarm.scheduledAt,
      });
    };

    const store = applicationActorStoreActor(dispatch, { sleepTimeoutMs: 500 });
    const registry = setup({
      use: { applicationActorStore: store },
      endpoint: engine.connection.endpoint,
      namespace: engine.connection.namespace ?? 'default',
      ...(engine.connection.token ? { token: engine.connection.token } : {}),
      node: { poolName: 'actors' },
      noWelcome: true,
      shutdown: { disableSignalHandlers: true },
    });
    const started = registry.startAndWait();
    const client = createClient<typeof registry>({
      endpoint: engine.connection.endpoint,
      namespace: engine.connection.namespace ?? 'default',
      ...(engine.connection.token ? { token: engine.connection.token } : {}),
      poolName: 'actors',
    });

    try {
      await started;
      const handle = client.applicationActorStore.getOrCreate(['neutral.backoff-live', 'k-backoff']);
      clientHandleRef = handle;
      await handle.scheduleAlarm({
        alarmId: 'recover',
        member: 'onTick',
        input: {},
        scheduledAt: new Date(Date.now() + 100).toISOString(),
      });

      const deadline = Date.now() + 15_000;
      while (!delivered && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      expect(delivered).toBe(true);
      expect(attemptTimes).toHaveLength(4);
      const gap1 = (attemptTimes[1] ?? 0) - (attemptTimes[0] ?? 0);
      const gap2 = (attemptTimes[2] ?? 0) - (attemptTimes[1] ?? 0);
      const gap3 = (attemptTimes[3] ?? 0) - (attemptTimes[2] ?? 0);
      // Expected backoff floor: 100ms, 200ms, 400ms (with small timer jitter tolerance).
      expect(gap1).toBeGreaterThanOrEqual(75);
      expect(gap2).toBeGreaterThanOrEqual(160);
      expect(gap3).toBeGreaterThanOrEqual(320);
      expect(gap3).toBeGreaterThan(gap1);
    } finally {
      await registry.shutdown();
      await engine.stop();
    }
  }, 60_000);
});
