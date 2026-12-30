import type { RawAccess } from 'rivetkit/db';
import { describe, expect, it, vi } from 'vitest';
import {
  acquireRivetHost,
  createRivetHostRegistry,
  resolveRivetCompletedRunRetentionMs,
  resolveRivetDestroyExpiredIdempotencyActors,
  rivetHostCacheKey,
} from '../src/host.js';
import {
  applicationWorkflowIdempotency,
  applicationWorkflowRunActor,
  compactTerminalWorkflowRun,
  createApplicationWorkflowIdempotencyActor,
  reclaimTerminalWorkflowExecutionTables,
  rivetDefaultChildConfirmedGraceMs,
  rivetDefaultCompletedRunRetentionMs,
  rivetDefaultReplayFloorMs,
  rivetDefaultWorkflowActorSleepTimeoutMs,
  tryVacuumWorkflowDatabase,
} from '../src/workflow-run-actor.js';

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

async function createWorkflowSchema(db: Pick<RawAccess, 'execute'>): Promise<void> {
  await db.execute(`CREATE TABLE _rivet_wf_kv (key BLOB PRIMARY KEY, value BLOB NOT NULL)`);
  await db.execute(`CREATE TABLE archimancy_wf_meta (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    contract TEXT NOT NULL,
    run_id TEXT NOT NULL,
    workflow_revision TEXT NOT NULL,
    phase TEXT NOT NULL,
    input_json TEXT NOT NULL,
    metadata_json TEXT NOT NULL,
    progress_json TEXT,
    result_json TEXT,
    error_json TEXT,
    durable_error_json TEXT,
    cancelled INTEGER NOT NULL DEFAULT 0,
    init_queued INTEGER NOT NULL DEFAULT 0,
    cancel_queued INTEGER NOT NULL DEFAULT 0,
    scheduled_at INTEGER,
    expires_at INTEGER,
    admitted_at TEXT NOT NULL,
    started_at TEXT,
    finished_at TEXT,
    continued_to_run_id TEXT,
    compacted_at INTEGER,
    retain_until INTEGER,
    parent_notified_at INTEGER
  )`);
  await db.execute(`CREATE TABLE archimancy_wf_children (
    child_key TEXT PRIMARY KEY,
    contract TEXT NOT NULL,
    run_id TEXT NOT NULL,
    cancel_dispatched INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL,
    outcome_json TEXT
  )`);
  await db.execute(`CREATE TABLE archimancy_wf_children_settled (child_key TEXT PRIMARY KEY)`);
  await db.execute(`CREATE TABLE archimancy_wf_signals (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    signal_name TEXT NOT NULL,
    payload_json TEXT NOT NULL,
    metadata_json TEXT NOT NULL,
    consumed INTEGER NOT NULL DEFAULT 0,
    wake_sent INTEGER NOT NULL DEFAULT 0,
    received_at TEXT NOT NULL
  )`);
  await db.execute(`CREATE TABLE archimancy_wf_step_blobs (
    blob_key TEXT PRIMARY KEY,
    value_json TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`);
  await db.execute(`CREATE TABLE archimancy_wf_parent (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    contract TEXT NOT NULL,
    run_id TEXT NOT NULL,
    child_key TEXT NOT NULL
  )`);
}

function getActorInternals(actorDef: unknown): {
  readonly onMigrate: (db: Pick<RawAccess, 'execute'>) => Promise<void>;
  readonly onWake: (c: Record<string, unknown>) => Promise<void>;
  readonly startRun: (c: Record<string, unknown>, req: Record<string, unknown>) => Promise<{ readonly runId: string; readonly admittedAt: string; readonly alreadyExisted: boolean }>;
  readonly notifyChildDone: (c: Record<string, unknown>, event: Record<string, unknown>) => Promise<{ readonly persistedOutcome?: boolean }>;
  readonly observe: (c: Record<string, unknown>) => Promise<Record<string, unknown> | undefined>;
  readonly compactCompletedRun: (c: Record<string, unknown>) => Promise<{ readonly compacted: boolean; readonly reason?: string }>;
} {
  if (!isRecord(actorDef)) throw new Error('Expected Rivet actor definition.');
  const config = Reflect.get(actorDef, 'config');
  if (!isRecord(config)) throw new Error('Expected actor config.');
  const dbCfg = Reflect.get(config, 'db');
  const actions = Reflect.get(config, 'actions');
  const onWake = Reflect.get(config, 'onWake');
  const onMigrate = isRecord(dbCfg) ? Reflect.get(dbCfg, 'onMigrate') : undefined;
  const startRun = isRecord(actions) ? Reflect.get(actions, 'startRun') : undefined;
  const notifyChildDone = isRecord(actions) ? Reflect.get(actions, 'notifyChildDone') : undefined;
  const observe = isRecord(actions) ? Reflect.get(actions, 'observe') : undefined;
  const compactCompletedRun = isRecord(actions) ? Reflect.get(actions, 'compactCompletedRun') : undefined;
  if (
    typeof onMigrate !== 'function'
    || typeof onWake !== 'function'
    || typeof startRun !== 'function'
    || typeof notifyChildDone !== 'function'
    || typeof observe !== 'function'
    || typeof compactCompletedRun !== 'function'
  ) {
    throw new Error('Expected workflow actor lifecycle hooks and actions.');
  }
  return {
    // typecast: invokes the inspected Rivet actor hook directly in deterministic unit tests.
    onMigrate: onMigrate as (db: Pick<RawAccess, 'execute'>) => Promise<void>,
    // typecast: invokes the inspected Rivet actor onWake hook directly in deterministic unit tests.
    onWake: onWake as (c: Record<string, unknown>) => Promise<void>,
    // typecast: invokes the inspected Rivet actor startRun action directly in deterministic unit tests.
    startRun: startRun as (c: Record<string, unknown>, req: Record<string, unknown>) => Promise<{ readonly runId: string; readonly admittedAt: string; readonly alreadyExisted: boolean }>,
    // typecast: invokes the inspected Rivet actor notifyChildDone action directly in deterministic unit tests.
    notifyChildDone: notifyChildDone as (c: Record<string, unknown>, event: Record<string, unknown>) => Promise<{ readonly persistedOutcome?: boolean }>,
    // typecast: invokes the inspected Rivet actor observe action directly in deterministic unit tests.
    observe: observe as (c: Record<string, unknown>) => Promise<Record<string, unknown> | undefined>,
    // typecast: invokes the inspected Rivet actor compactCompletedRun action directly in deterministic unit tests.
    compactCompletedRun: compactCompletedRun as (c: Record<string, unknown>) => Promise<{ readonly compacted: boolean; readonly reason?: string }>,
  };
}

function createCallbacks() {
  return {
    execute: async () => ({}),
    startChild: async () => ({ runId: 'c1', admittedAt: new Date(0).toISOString(), alreadyExisted: false }),
    observeChild: async () => undefined,
    cancelChild: async () => undefined,
  };
}

describe('Rivet workflow run terminal reclamation and opt-in retention compaction', () => {
  it('validates completedRunRetentionMs, defaults to 1h TTL destroy, and supports false opt-out', async () => {
    expect(rivetDefaultCompletedRunRetentionMs).toBe(60 * 60 * 1_000);
    expect(() => applicationWorkflowRunActor(createCallbacks(), { completedRunRetentionMs: 0 })).toThrow(/completedRunRetentionMs/u);
    expect(() => applicationWorkflowRunActor(createCallbacks(), { completedRunRetentionMs: -10 })).toThrow(/completedRunRetentionMs/u);
    expect(() => applicationWorkflowRunActor(createCallbacks(), { completedRunRetentionMs: 1.5 })).toThrow(/completedRunRetentionMs/u);
    expect(() => applicationWorkflowRunActor(createCallbacks(), { completedRunRetentionMs: false })).not.toThrow();

    const sqlite = await openInMemorySqlite();
    const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
    const finishedAt = new Date(baseMs).toISOString();
    vi.useFakeTimers();
    try {
      vi.setSystemTime(baseMs + 10_000);
      const db = createRawAccess(sqlite);
      await createWorkflowSchema(db);
      await db.execute(
        `INSERT INTO archimancy_wf_meta (
          id, contract, run_id, workflow_revision, phase, input_json, metadata_json, progress_json, result_json, admitted_at, finished_at
        ) VALUES (1, 'neutral.default.v1', 'run-default', 'v1', 'Succeeded', '{"keep":true}', '{"trace":"t1"}', '{"step":2}', '{"ok":true}', ?, ?)`,
        finishedAt,
        finishedAt,
      );
      await db.execute(
        "INSERT INTO archimancy_wf_step_blobs (blob_key, value_json, created_at) VALUES ('s1', '{\"blob\":\"large\"}', ?)",
        finishedAt,
      );

      const scheduledDefault: { readonly at: number; readonly action: string }[] = [];
      const defaultSchedule = {
        list: async () => scheduledDefault.map((s) => ({ action: s.action, runAt: s.at })),
        at: async (at: number, action: string) => {
          scheduledDefault.push({ at, action });
          return 'alarm-default';
        },
      };
      const defaultPending: Promise<unknown>[] = [];
      const defaultDestroy = vi.fn();
      const defaultActor = getActorInternals(applicationWorkflowRunActor(createCallbacks()));
      await defaultActor.onWake({
        actorId: 'actor-default',
        db: {
          execute: db.execute,
          transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(db),
        },
        queue: { send: async () => undefined },
        vars: { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 },
        schedule: defaultSchedule,
        keepAwake: (p: Promise<unknown>) => { defaultPending.push(p); },
        destroy: defaultDestroy,
      });
      await Promise.all(defaultPending);

      // Default 24h TTL schedules exactly one compactCompletedRun alarm (and never destroys inside onWake).
      expect(scheduledDefault).toEqual([{ at: baseMs + rivetDefaultCompletedRunRetentionMs, action: 'compactCompletedRun' }]);
      expect(defaultDestroy).not.toHaveBeenCalled();

      // Repeated onWake does not schedule a duplicate alarm.
      const secondPending: Promise<unknown>[] = [];
      await defaultActor.onWake({
        actorId: 'actor-default',
        db: {
          execute: db.execute,
          transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(db),
        },
        queue: { send: async () => undefined },
        vars: { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 },
        schedule: defaultSchedule,
        keepAwake: (p: Promise<unknown>) => { secondPending.push(p); },
        destroy: defaultDestroy,
      });
      await Promise.all(secondPending);
      expect(scheduledDefault).toHaveLength(1);

      // Step blobs reclaimed synchronously on wake while observe() remains intact.
      expect(Number((await db.execute('SELECT count(*) AS n FROM archimancy_wf_step_blobs'))[0]?.n)).toBe(0);
      expect(await defaultActor.observe({ db })).toEqual({
        contract: 'neutral.default.v1',
        runId: 'run-default',
        workflowRevision: 'v1',
        phase: 'Succeeded',
        progress: { step: 2 },
        result: { ok: true },
        admittedAt: finishedAt,
        finishedAt,
      });

      // Explicit false opt-out schedules zero alarms and never destroys.
      const scheduledDisabled: { readonly at: number; readonly action: string }[] = [];
      const disabledSchedule = {
        list: async () => scheduledDisabled.map((s) => ({ action: s.action, runAt: s.at })),
        at: async (at: number, action: string) => {
          scheduledDisabled.push({ at, action });
          return 'alarm-disabled';
        },
      };
      const disabledPending: Promise<unknown>[] = [];
      const disabledDestroy = vi.fn();
      const disabledActor = getActorInternals(applicationWorkflowRunActor(createCallbacks(), { completedRunRetentionMs: false }));
      await disabledActor.onWake({
        actorId: 'actor-disabled',
        db: {
          execute: db.execute,
          transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(db),
        },
        queue: { send: async () => undefined },
        vars: { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 },
        schedule: disabledSchedule,
        keepAwake: (p: Promise<unknown>) => { disabledPending.push(p); },
        destroy: disabledDestroy,
      });
      await Promise.all(disabledPending);
      expect(scheduledDisabled).toEqual([]);
      expect(await disabledActor.compactCompletedRun({
        actorId: 'actor-disabled',
        db: {
          execute: db.execute,
          transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(db),
        },
        schedule: disabledSchedule,
        destroy: disabledDestroy,
      })).toEqual({ compacted: false, reason: 'disabled' });
      expect(disabledDestroy).not.toHaveBeenCalled();

      // Advance past default 1h TTL on a legacy row (retain_until = NULL):
      // compacts metadata AND destroys cleanly without being forced out to the 7-day replay floor.
      scheduledDefault.length = 0;
      vi.setSystemTime(baseMs + rivetDefaultCompletedRunRetentionMs);
      expect(await defaultActor.compactCompletedRun({
        actorId: 'actor-default',
        db: {
          execute: db.execute,
          transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(db),
        },
        schedule: defaultSchedule,
        destroy: defaultDestroy,
      })).toEqual({ compacted: true, rowsDeleted: 0 });
      expect(defaultDestroy).toHaveBeenCalledTimes(1);
      expect(scheduledDefault).toEqual([]);
    } finally {
      vi.useRealTimers();
      sqlite.close();
    }
  });

  it('adds compacted_at idempotently when upgrading a pre-existing workflow run database', async () => {
    const sqlite = await openInMemorySqlite();
    try {
      const db = createRawAccess(sqlite);
      await db.execute(`CREATE TABLE archimancy_wf_meta (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        contract TEXT NOT NULL,
        run_id TEXT NOT NULL,
        workflow_revision TEXT NOT NULL,
        phase TEXT NOT NULL,
        input_json TEXT NOT NULL,
        metadata_json TEXT NOT NULL,
        progress_json TEXT,
        result_json TEXT,
        error_json TEXT,
        durable_error_json TEXT,
        cancelled INTEGER NOT NULL DEFAULT 0,
        init_queued INTEGER NOT NULL DEFAULT 0,
        cancel_queued INTEGER NOT NULL DEFAULT 0,
        scheduled_at INTEGER,
        expires_at INTEGER,
        admitted_at TEXT NOT NULL,
        started_at TEXT,
        finished_at TEXT,
        continued_to_run_id TEXT
      )`);
      const actor = getActorInternals(applicationWorkflowRunActor(createCallbacks()));
      const migratableDb = {
        execute: db.execute,
        transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(db),
      };
      await actor.onMigrate(migratableDb);
      await actor.onMigrate(migratableDb);
      const cols = await db.execute('PRAGMA table_info(archimancy_wf_meta)');
      expect(cols.some((col) => col.name === 'compacted_at')).toBe(true);
    } finally {
      sqlite.close();
    }
  });

  it('reclaims 512 KiB step blobs synchronously and shrinks SQLite page_count via VACUUM while preserving observe() and _rivet_wf_kv', async () => {
    const sqlite = await openInMemorySqlite();
    const ts = '2026-12-01T00:00:00.000Z';
    const largeBlob = JSON.stringify({ payload: 'x'.repeat(512 * 1_024) });
    try {
      const db = createRawAccess(sqlite);
      await createWorkflowSchema(db);
      await db.execute(
        `INSERT INTO archimancy_wf_meta (
          id, contract, run_id, workflow_revision, phase, input_json, metadata_json,
          progress_json, result_json, admitted_at, started_at, finished_at, continued_to_run_id
        ) VALUES (1, 'neutral.job.v1', 'run-big', 'v1', 'Succeeded', '{"large":"input"}', '{"trace":"abc"}', '{"step":3}', '{"ok":true}', ?, ?, ?, 'run-2')`,
        ts,
        ts,
        ts,
      );
      await db.execute(
        'INSERT INTO archimancy_wf_step_blobs (blob_key, value_json, created_at) VALUES (?, ?, ?)',
        's1',
        largeBlob,
        ts,
      );
      await db.execute(
        "INSERT INTO archimancy_wf_signals (signal_name, payload_json, metadata_json, consumed, wake_sent, received_at) VALUES ('sig', '{}', '{}', 1, 1, ?)",
        ts,
      );
      await db.execute(
        "INSERT INTO archimancy_wf_children (child_key, contract, run_id, cancel_dispatched, created_at) VALUES ('c1', 'neutral.child.v1', 'child-1', 0, ?)",
        ts,
      );
      await db.execute("INSERT INTO archimancy_wf_children_settled (child_key) VALUES ('c1')");
      await db.execute(
        "INSERT INTO archimancy_wf_parent (id, contract, run_id, child_key) VALUES (1, 'neutral.parent.v1', 'parent-1', 'k1')",
      );
      await db.execute("INSERT INTO _rivet_wf_kv (key, value) VALUES (X'01', X'02')");

      const pagesBefore = Number((await db.execute('PRAGMA page_count'))[0]?.page_count);
      const reclaimed = await reclaimTerminalWorkflowExecutionTables(db);
      expect(reclaimed).toEqual({ reclaimed: true, rowsDeleted: 5 });
      expect(await tryVacuumWorkflowDatabase(db)).toBe(true);
      const pagesAfter = Number((await db.execute('PRAGMA page_count'))[0]?.page_count);
      expect(pagesBefore).toBeGreaterThan(100);
      expect(pagesAfter).toBeLessThan(pagesBefore / 2);

      // All internal execution tables empty; _rivet_wf_kv & observe() preserved intact.
      expect(Number((await db.execute('SELECT count(*) AS n FROM archimancy_wf_step_blobs'))[0]?.n)).toBe(0);
      expect(Number((await db.execute('SELECT count(*) AS n FROM archimancy_wf_signals'))[0]?.n)).toBe(0);
      expect(Number((await db.execute('SELECT count(*) AS n FROM archimancy_wf_children'))[0]?.n)).toBe(0);
      expect(Number((await db.execute('SELECT count(*) AS n FROM archimancy_wf_children_settled'))[0]?.n)).toBe(0);
      expect(Number((await db.execute('SELECT count(*) AS n FROM archimancy_wf_parent'))[0]?.n)).toBe(0);
      expect(Number((await db.execute('SELECT count(*) AS n FROM _rivet_wf_kv'))[0]?.n)).toBe(1);

      const actor = getActorInternals(applicationWorkflowRunActor(createCallbacks()));
      expect(await actor.observe({ db })).toEqual({
        contract: 'neutral.job.v1',
        runId: 'run-big',
        workflowRevision: 'v1',
        phase: 'Succeeded',
        progress: { step: 3 },
        result: { ok: true },
        admittedAt: ts,
        startedAt: ts,
        finishedAt: ts,
        continuedToRunId: 'run-2',
      });

      // Second call is a zero-write no-op.
      expect(await reclaimTerminalWorkflowExecutionTables(db)).toEqual({
        reclaimed: false,
        rowsDeleted: 0,
        reason: 'already-empty',
      });
    } finally {
      sqlite.close();
    }
  });

  it('never reclaims active runs or cancelled runs with undispatched child cancellations', async () => {
    const sqlite = await openInMemorySqlite();
    const ts = '2026-12-01T00:00:00.000Z';
    try {
      const db = createRawAccess(sqlite);
      await createWorkflowSchema(db);
      await db.execute(
        `INSERT INTO archimancy_wf_meta (
          id, contract, run_id, workflow_revision, phase, input_json, metadata_json, admitted_at, started_at
        ) VALUES (1, 'neutral.active.v1', 'run-active', 'v1', 'Running', '{}', '{}', ?, ?)`,
        ts,
        ts,
      );
      await db.execute(
        "INSERT INTO archimancy_wf_step_blobs (blob_key, value_json, created_at) VALUES ('s1', '{}', ?)",
        ts,
      );

      expect(await reclaimTerminalWorkflowExecutionTables(db)).toEqual({
        reclaimed: false,
        rowsDeleted: 0,
        reason: 'not-terminal',
      });

      await db.execute(
        "UPDATE archimancy_wf_meta SET phase = 'Cancelled', cancelled = 1, finished_at = ? WHERE id = 1",
        ts,
      );
      await db.execute(
        "INSERT INTO archimancy_wf_children (child_key, contract, run_id, cancel_dispatched, created_at) VALUES ('c1', 'neutral.child.v1', 'child-1', 0, ?)",
        ts,
      );
      expect(await reclaimTerminalWorkflowExecutionTables(db)).toEqual({
        reclaimed: false,
        rowsDeleted: 0,
        reason: 'pending-child-cancels',
      });
      expect(Number((await db.execute('SELECT count(*) AS n FROM archimancy_wf_children'))[0]?.n)).toBe(1);

      await db.execute("UPDATE archimancy_wf_children SET cancel_dispatched = 1 WHERE child_key = 'c1'");
      expect(await reclaimTerminalWorkflowExecutionTables(db)).toEqual({
        reclaimed: true,
        rowsDeleted: 2,
      });
    } finally {
      sqlite.close();
    }
  });

  it('supports opt-in completedRunRetentionMs alarm scheduling and delayed meta clearing after TTL', async () => {
    const sqlite = await openInMemorySqlite();
    const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
    const finishedAt = new Date(baseMs).toISOString();
    const retentionMs = 60_000;
    vi.useFakeTimers();
    try {
      vi.setSystemTime(baseMs + 10_000);
      const db = createRawAccess(sqlite);
      await createWorkflowSchema(db);
      await db.execute(
        `INSERT INTO archimancy_wf_meta (
          id, contract, run_id, workflow_revision, phase, input_json, metadata_json, progress_json, result_json, admitted_at, finished_at
        ) VALUES (1, 'neutral.job.v1', 'run-optin', 'v1', 'Succeeded', '{"large":"in"}', '{"trace":"t"}', '{"pct":100}', '{"v":1}', ?, ?)`,
        finishedAt,
        finishedAt,
      );

      const scheduled: { readonly at: number; readonly action: string }[] = [];
      const schedule = {
        list: async () => scheduled.map((s) => ({ action: s.action, runAt: s.at })),
        at: async (at: number, action: string) => {
          scheduled.push({ at, action });
          return 'alarm-1';
        },
      };
      const pending: Promise<unknown>[] = [];
      const actor = getActorInternals(applicationWorkflowRunActor(createCallbacks(), { completedRunRetentionMs: retentionMs }));
      await actor.onWake({
        actorId: 'actor-optin',
        db: {
          execute: db.execute,
          transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(db),
        },
        queue: { send: async () => undefined },
        vars: { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 },
        schedule,
        keepAwake: (p: Promise<unknown>) => { pending.push(p); },
      });
      await Promise.all(pending);
      expect(scheduled).toEqual([{ at: baseMs + retentionMs, action: 'compactCompletedRun' }]);

      // Inside TTL: meta input/metadata/progress remain intact.
      expect(await compactTerminalWorkflowRun(db, { retentionMs, nowMs: baseMs + retentionMs - 1 })).toEqual({
        compacted: false,
        reason: 'not-expired',
      });
      // Past TTL: input/metadata/progress cleared, compacted_at set, result preserved.
      expect(await compactTerminalWorkflowRun(db, { retentionMs, nowMs: baseMs + retentionMs })).toEqual({
        compacted: true,
        rowsDeleted: 0,
      });
      const metaRows = await db.execute('SELECT input_json, metadata_json, progress_json, result_json, compacted_at FROM archimancy_wf_meta WHERE id = 1');
      expect(metaRows[0]).toEqual({
        input_json: '{}',
        metadata_json: '{}',
        progress_json: null,
        result_json: '{"v":1}',
        compacted_at: baseMs + retentionMs,
      });
      expect(await compactTerminalWorkflowRun(db, { retentionMs, nowMs: baseMs + retentionMs * 2 })).toEqual({
        compacted: false,
        reason: 'already-compacted',
      });
    } finally {
      vi.useRealTimers();
      sqlite.close();
    }
  });

  it('destroys terminal workflow actors safely via scheduled action and guards active/pending runs', async () => {
    const sqlite = await openInMemorySqlite();
    const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
    const finishedAt = new Date(baseMs).toISOString();
    const retentionMs = 60_000;
    vi.useFakeTimers();
    try {
      const db = createRawAccess(sqlite);
      await createWorkflowSchema(db);
      const txDb = {
        execute: db.execute,
        transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(db),
      };
      const scheduled: { readonly at: number; readonly action: string }[] = [];
      const schedule = {
        list: async () => scheduled.map((s) => ({ action: s.action, runAt: s.at })),
        at: async (at: number, action: string) => {
          scheduled.push({ at, action });
          return `alarm-${scheduled.length}`;
        },
      };
      const destroy = vi.fn();
      const vars = { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 };
      const actor = getActorInternals(applicationWorkflowRunActor(createCallbacks(), { completedRunRetentionMs: retentionMs }));

      // Still running: never destroys.
      await db.execute(
        `INSERT INTO archimancy_wf_meta (
          id, contract, run_id, workflow_revision, phase, input_json, metadata_json, admitted_at
        ) VALUES (1, 'neutral.guard.v1', 'run-guard', 'v1', 'Running', '{}', '{}', ?)`,
        finishedAt,
      );
      vi.setSystemTime(baseMs + retentionMs * 2);
      expect(await actor.compactCompletedRun({ actorId: 'a-guard', db: txDb, schedule, destroy, vars })).toEqual({
        compacted: false,
        reason: 'not-terminal',
      });
      expect(destroy).not.toHaveBeenCalled();

      // Cancelled with pending child cancel: never destroys.
      await db.execute("UPDATE archimancy_wf_meta SET phase = 'Cancelled', finished_at = ? WHERE id = 1", finishedAt);
      await db.execute(
        "INSERT INTO archimancy_wf_children (child_key, contract, run_id, cancel_dispatched, created_at) VALUES ('c1', 'neutral.child.v1', 'child-1', 0, ?)",
        finishedAt,
      );
      expect(await actor.compactCompletedRun({ actorId: 'a-guard', db: txDb, schedule, destroy, vars })).toEqual({
        compacted: false,
        reason: 'pending-child-cancels',
      });
      expect(destroy).not.toHaveBeenCalled();
      if ('pendingChildCancelDrainPromise' in vars && vars.pendingChildCancelDrainPromise instanceof Promise) {
        await vars.pendingChildCancelDrainPromise;
      }

      // Before TTL: reschedules and never destroys.
      await db.execute('DELETE FROM archimancy_wf_children');
      await db.execute("UPDATE archimancy_wf_meta SET phase = 'Succeeded', finished_at = ?, compacted_at = NULL, retain_until = 0 WHERE id = 1", finishedAt);
      scheduled.length = 0;
      vi.setSystemTime(baseMs + retentionMs - 1);
      expect(await actor.compactCompletedRun({ actorId: 'a-guard', db: txDb, schedule, destroy, vars })).toEqual({
        compacted: false,
        reason: 'not-expired',
      });
      expect(destroy).not.toHaveBeenCalled();
      expect(scheduled).toEqual([{ at: baseMs + retentionMs, action: 'compactCompletedRun' }]);

      // Already-compacted actor waking past TTL schedules destroy via alarm (never inside onWake).
      scheduled.length = 0;
      vi.setSystemTime(baseMs + retentionMs + 5_000);
      const pending: Promise<unknown>[] = [];
      await actor.onWake({
        actorId: 'a-guard',
        db: txDb,
        queue: { send: async () => undefined },
        vars,
        schedule,
        keepAwake: (p: Promise<unknown>) => { pending.push(p); },
        destroy,
      });
      await Promise.all(pending);
      expect(destroy).not.toHaveBeenCalled();
      expect(scheduled).toEqual([{ at: baseMs + retentionMs + 5_000, action: 'compactCompletedRun' }]);

      // Firing compactCompletedRun on the already-compacted expired run destroys cleanly.
      expect(await actor.compactCompletedRun({ actorId: 'a-guard', db: txDb, schedule, destroy, vars })).toEqual({
        compacted: false,
        reason: 'already-compacted',
      });
      expect(destroy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      sqlite.close();
    }
  });

  it('forwards completedRunRetentionMs through createRivetHostRegistry', () => {
    expect(() =>
      createRivetHostRegistry(
        { endpoint: 'http://127.0.0.1:6420' },
        'default',
        'workflows',
        async () => undefined,
        createCallbacks(),
        async () => undefined,
        { completedRunRetentionMs: 0 },
      ),
    ).toThrow(/completedRunRetentionMs/u);
    expect(() =>
      createRivetHostRegistry(
        { endpoint: 'http://127.0.0.1:6420' },
        'default',
        'workflows',
        async () => undefined,
        createCallbacks(),
        async () => undefined,
        { completedRunRetentionMs: false },
      ),
    ).not.toThrow();
  });

  it('schedules expiry cleanup on applicationWorkflowIdempotency and guards extended expires_at', async () => {
    const sqlite = await openInMemorySqlite();
    const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
    vi.useFakeTimers();
    try {
      vi.setSystemTime(baseMs);
      const db = createRawAccess(sqlite);
      const txDb = {
        execute: db.execute,
        transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(db),
      };
      if (!isRecord(applicationWorkflowIdempotency)) throw new Error('Expected idempotency actor.');
      const config = Reflect.get(applicationWorkflowIdempotency, 'config');
      const dbCfg = isRecord(config) ? Reflect.get(config, 'db') : undefined;
      const actions = isRecord(config) ? Reflect.get(config, 'actions') : undefined;
      const onMigrate = isRecord(dbCfg) ? Reflect.get(dbCfg, 'onMigrate') : undefined;
      const onWake = isRecord(config) ? Reflect.get(config, 'onWake') : undefined;
      const resolveOrAdmit = isRecord(actions) ? Reflect.get(actions, 'resolveOrAdmit') : undefined;
      const expireIdempotency = isRecord(actions) ? Reflect.get(actions, 'expireIdempotency') : undefined;
      if (
        typeof onMigrate !== 'function'
        || typeof onWake !== 'function'
        || typeof resolveOrAdmit !== 'function'
        || typeof expireIdempotency !== 'function'
      ) {
        throw new Error('Expected idempotency actor lifecycle hooks and actions.');
      }
      const onMigrateFn: unknown = onMigrate;
      const onWakeFn: unknown = onWake;
      const resolveOrAdmitFn: unknown = resolveOrAdmit;
      const expireIdempotencyFn: unknown = expireIdempotency;
      // typecast: invokes inspected Rivet idempotency actor hooks directly in deterministic unit tests.
      await (onMigrateFn as (database: { readonly execute: RawAccess['execute']; readonly transaction: typeof txDb.transaction }) => Promise<void>)(txDb);

      const scheduled: { readonly at: number; readonly action: string }[] = [];
      const schedule = {
        list: async () => scheduled.map((s) => ({ action: s.action, runAt: s.at })),
        at: async (at: number, action: string) => {
          scheduled.push({ at, action });
          return `idem-${scheduled.length}`;
        },
      };
      const destroy = vi.fn();

      // Initial admission schedules expiry at baseMs + 60s.
      // typecast: invokes inspected Rivet idempotency actor action directly in deterministic unit tests.
      const admitted = await (resolveOrAdmitFn as (c: Record<string, unknown>, req: Record<string, unknown>) => Promise<Record<string, unknown>>)(
        { db: txDb, schedule, destroy },
        { candidateRunId: 'run-1', replayWindowSeconds: 60 },
      );
      expect(admitted).toMatchObject({ runId: 'run-1', replayed: false });
      expect(scheduled).toEqual([{ at: baseMs + 60_000, action: 'expireIdempotency' }]);

      // Re-admission within window does not duplicate alarm.
      // typecast: invokes inspected Rivet idempotency actor action directly in deterministic unit tests.
      await (resolveOrAdmitFn as (c: Record<string, unknown>, req: Record<string, unknown>) => Promise<Record<string, unknown>>)(
        { db: txDb, schedule, destroy },
        { candidateRunId: 'run-2', replayWindowSeconds: 60 },
      );
      expect(scheduled).toHaveLength(1);

      // Extended expires_at while schedule.list() still includes the currently-firing alarm:
      // must NOT destroy and MUST still schedule the future alarm.
      scheduled.length = 0;
      scheduled.push({ at: baseMs + 60_000, action: 'expireIdempotency' });
      await db.execute('UPDATE archimancy_wf_idempotency SET expires_at = ? WHERE id = 1', baseMs + 180_000);
      vi.setSystemTime(baseMs + 60_000);
      // typecast: invokes inspected Rivet idempotency actor action directly in deterministic unit tests.
      expect(await (expireIdempotencyFn as (c: Record<string, unknown>) => Promise<Record<string, unknown>>)(
        { db: txDb, schedule, destroy },
      )).toEqual({ destroyed: false, reason: 'not-expired' });
      expect(destroy).not.toHaveBeenCalled();
      expect(scheduled).toContainEqual({ at: baseMs + 180_000, action: 'expireIdempotency' });

      // Legacy wake before expiry schedules without calling destroy inside onWake.
      scheduled.length = 0;
      const wakePending: Promise<unknown>[] = [];
      // typecast: invokes inspected Rivet idempotency actor onWake hook directly in deterministic unit tests.
      await (onWakeFn as (c: Record<string, unknown>) => Promise<void>)({
        db: txDb,
        schedule,
        destroy,
        keepAwake: (p: Promise<unknown>) => { wakePending.push(p); },
      });
      await Promise.all(wakePending);
      expect(destroy).not.toHaveBeenCalled();
      expect(scheduled).toEqual([{ at: baseMs + 180_000, action: 'expireIdempotency' }]);

      // Once now >= expires_at, expireIdempotency destroys the actor.
      vi.setSystemTime(baseMs + 180_000);
      // typecast: invokes inspected Rivet idempotency actor action directly in deterministic unit tests.
      expect(await (expireIdempotencyFn as (c: Record<string, unknown>) => Promise<Record<string, unknown>>)(
        { db: txDb, schedule, destroy },
      )).toEqual({ destroyed: true });
      expect(destroy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      sqlite.close();
    }
  });

  it('serializes resolveOrAdmit and expireIdempotency per actor, supports opt-out, validates replayWindowSeconds, and isolates host cache keys', async () => {
    const sqlite = await openInMemorySqlite();
    const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
    vi.useFakeTimers();
    try {
      vi.setSystemTime(baseMs);
      const db = createRawAccess(sqlite);
      const txDb = {
        execute: db.execute,
        transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(db),
      };
      const actorDef = createApplicationWorkflowIdempotencyActor({ destroyExpired: true });
      if (!isRecord(actorDef)) throw new Error('Expected idempotency actor.');
      const config = Reflect.get(actorDef, 'config');
      const dbCfg = isRecord(config) ? Reflect.get(config, 'db') : undefined;
      const actions = isRecord(config) ? Reflect.get(config, 'actions') : undefined;
      const onMigrateFn: unknown = isRecord(dbCfg) ? Reflect.get(dbCfg, 'onMigrate') : undefined;
      const resolveOrAdmitFn: unknown = isRecord(actions) ? Reflect.get(actions, 'resolveOrAdmit') : undefined;
      const expireIdempotencyFn: unknown = isRecord(actions) ? Reflect.get(actions, 'expireIdempotency') : undefined;
      if (typeof onMigrateFn !== 'function' || typeof resolveOrAdmitFn !== 'function' || typeof expireIdempotencyFn !== 'function') {
        throw new Error('Expected idempotency actor lifecycle hooks and actions.');
      }
      // typecast: invokes inspected Rivet idempotency actor hooks directly in deterministic unit tests.
      await (onMigrateFn as (database: { readonly execute: RawAccess['execute']; readonly transaction: typeof txDb.transaction }) => Promise<void>)(txDb);

      // Invalid replayWindowSeconds (NaN / Infinity / overflow) fail closed before writing SQLite.
      const destroy = vi.fn();
      const schedule = { list: async () => [], at: async () => 'id-1' };
      for (const badWindow of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, 1e20]) {
        // typecast: invokes inspected Rivet idempotency actor action directly in deterministic unit tests.
        await expect((resolveOrAdmitFn as (c: Record<string, unknown>, req: Record<string, unknown>) => Promise<unknown>)(
          { actorId: 'idem-race', db: txDb, schedule, destroy },
          { candidateRunId: 'bad-run', replayWindowSeconds: badWindow },
        )).rejects.toThrow(/replayWindowSeconds/u);
      }
      expect(Number((await db.execute('SELECT count(*) AS n FROM archimancy_wf_idempotency'))[0]?.n)).toBe(0);

      // Concurrency: resolveOrAdmit starts first and pauses inside transaction; expireIdempotency arrives concurrently.
      // Because both serialize per actorId, expireIdempotency waits, observes run-2's future expires_at, and does NOT destroy.
      let releaseWrite!: () => void;
      const writePaused = new Promise<void>((resolve) => { releaseWrite = resolve; });
      let writeEntered!: () => void;
      const entered = new Promise<void>((resolve) => { writeEntered = resolve; });
      const pausingDb = {
        execute: db.execute,
        transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => {
          writeEntered();
          await writePaused;
          return fn(db);
        },
      };
      // typecast: invokes inspected Rivet idempotency actor action directly in deterministic unit tests.
      const admitPromise = (resolveOrAdmitFn as (c: Record<string, unknown>, req: Record<string, unknown>) => Promise<Record<string, unknown>>)(
        { actorId: 'idem-race', db: pausingDb, schedule, destroy },
        { candidateRunId: 'run-2', replayWindowSeconds: 60 },
      );
      await entered;
      // typecast: invokes inspected Rivet idempotency actor action directly in deterministic unit tests.
      const expirePromise = (expireIdempotencyFn as (c: Record<string, unknown>) => Promise<Record<string, unknown>>)(
        { actorId: 'idem-race', db: txDb, schedule, destroy },
      );
      releaseWrite();
      const [admitted, expired] = await Promise.all([admitPromise, expirePromise]);
      expect(admitted).toMatchObject({ runId: 'run-2', replayed: false });
      expect(expired).toEqual({ destroyed: false, reason: 'not-expired' });
      expect(destroy).not.toHaveBeenCalled();

      // destroyExpired: false opt-out schedules zero alarms and never destroys.
      const optOutDef = createApplicationWorkflowIdempotencyActor({ destroyExpired: false });
      const optOutCfg = isRecord(optOutDef) ? Reflect.get(optOutDef, 'config') : undefined;
      const optOutActions = isRecord(optOutCfg) ? Reflect.get(optOutCfg, 'actions') : undefined;
      const optOutWakeFn: unknown = isRecord(optOutCfg) ? Reflect.get(optOutCfg, 'onWake') : undefined;
      const optOutAdmitFn: unknown = isRecord(optOutActions) ? Reflect.get(optOutActions, 'resolveOrAdmit') : undefined;
      const optOutExpireFn: unknown = isRecord(optOutActions) ? Reflect.get(optOutActions, 'expireIdempotency') : undefined;
      const optOutScheduled: unknown[] = [];
      const optOutSchedule = {
        list: async () => [],
        at: async (at: number, action: string) => { optOutScheduled.push({ at, action }); return 'x'; },
      };
      const optOutDestroy = vi.fn();
      // typecast: invokes inspected Rivet idempotency actor hook directly in deterministic unit tests.
      await (optOutWakeFn as (c: Record<string, unknown>) => Promise<void>)({
        actorId: 'idem-optout', db: txDb, schedule: optOutSchedule, keepAwake: () => undefined,
      });
      // typecast: invokes inspected Rivet idempotency actor action directly in deterministic unit tests.
      await (optOutAdmitFn as (c: Record<string, unknown>, req: Record<string, unknown>) => Promise<unknown>)(
        { actorId: 'idem-optout', db: txDb, schedule: optOutSchedule, destroy: optOutDestroy },
        { candidateRunId: 'run-optout', replayWindowSeconds: 60 },
      );
      vi.setSystemTime(baseMs + 120_000);
      // typecast: invokes inspected Rivet idempotency actor action directly in deterministic unit tests.
      expect(await (optOutExpireFn as (c: Record<string, unknown>) => Promise<unknown>)(
        { actorId: 'idem-optout', db: txDb, schedule: optOutSchedule, destroy: optOutDestroy },
      )).toEqual({ destroyed: false, reason: 'disabled' });
      expect(optOutScheduled).toEqual([]);
      expect(optOutDestroy).not.toHaveBeenCalled();

      // Host cache key isolates completedRunRetentionMs and destroyExpiredIdempotencyActors.
      const conn = { endpoint: 'http://127.0.0.1:6420' };
      const kDefault = rivetHostCacheKey(conn, 'default', 'workflows', {}, 'disabled', 4_194_304, '');
      const kFalse = rivetHostCacheKey(conn, 'default', 'workflows', { completedRunRetentionMs: false }, 'disabled', 4_194_304, '');
      const k60s = rivetHostCacheKey(conn, 'default', 'workflows', { completedRunRetentionMs: 60_000 }, 'disabled', 4_194_304, '');
      const kNoIdem = rivetHostCacheKey(conn, 'default', 'workflows', { destroyExpiredIdempotencyActors: false }, 'disabled', 4_194_304, '');
      expect(new Set([kDefault, kFalse, k60s, kNoIdem]).size).toBe(4);
    } finally {
      vi.useRealTimers();
      sqlite.close();
    }
  });

  it('prevents destroying a terminal run actor before its idempotency replay window or deterministic child replay floor expires', async () => {
    const runSqlite = await openInMemorySqlite();
    const idemSqlite = await openInMemorySqlite();
    const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
    const retentionMs = 60_000;
    const replayWindowSeconds = 3_600;
    const replayExpiresAt = baseMs + replayWindowSeconds * 1_000;
    vi.useFakeTimers();
    try {
      vi.setSystemTime(baseMs);
      const runDb = createRawAccess(runSqlite);
      const idemDb = createRawAccess(idemSqlite);
      await createWorkflowSchema(runDb);
      const runTxDb = {
        execute: runDb.execute,
        transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(runDb),
      };
      const idemTxDb = {
        execute: idemDb.execute,
        transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(idemDb),
      };

      const idemActorDef = createApplicationWorkflowIdempotencyActor({ destroyExpired: true });
      if (!isRecord(idemActorDef)) throw new Error('Expected idempotency actor.');
      const idemCfg = Reflect.get(idemActorDef, 'config');
      const idemDbCfg = isRecord(idemCfg) ? Reflect.get(idemCfg, 'db') : undefined;
      const idemActions = isRecord(idemCfg) ? Reflect.get(idemCfg, 'actions') : undefined;
      const idemMigrate: unknown = isRecord(idemDbCfg) ? Reflect.get(idemDbCfg, 'onMigrate') : undefined;
      const resolveOrAdmit: unknown = isRecord(idemActions) ? Reflect.get(idemActions, 'resolveOrAdmit') : undefined;
      const expireIdempotency: unknown = isRecord(idemActions) ? Reflect.get(idemActions, 'expireIdempotency') : undefined;
      if (typeof idemMigrate !== 'function' || typeof resolveOrAdmit !== 'function' || typeof expireIdempotency !== 'function') {
        throw new Error('Expected idempotency actor hooks.');
      }
      // typecast: invokes inspected Rivet idempotency actor migration hook directly in deterministic unit tests.
      await (idemMigrate as (database: { readonly execute: RawAccess['execute']; readonly transaction: typeof idemTxDb.transaction }) => Promise<void>)(idemTxDb);

      const runActor = getActorInternals(applicationWorkflowRunActor(createCallbacks(), { completedRunRetentionMs: retentionMs }));
      const runScheduled: { readonly at: number; readonly action: string }[] = [];
      const runSchedule = {
        list: async () => runScheduled.map((s) => ({ action: s.action, runAt: s.at })),
        at: async (at: number, action: string) => { runScheduled.push({ at, action }); return `r-${runScheduled.length}`; },
      };
      const runDestroy = vi.fn();
      const idemDestroy = vi.fn();
      const idemSchedule = { list: async () => [], at: async () => 'i-1' };
      const vars = { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 };
      const sent: unknown[] = [];
      const queue = { send: async (_name: string, body: unknown) => { sent.push(body); } };

      // 1. Start workflow with idempotency key (replayWindow = 1h, completedRunRetentionMs = 1m).
      // typecast: invokes inspected Rivet idempotency actor action directly in deterministic unit tests.
      const admitted = await (resolveOrAdmit as (c: Record<string, unknown>, req: Record<string, unknown>) => Promise<{ readonly runId: string; readonly replayed: boolean; readonly expiresAt: number }>)(
        { actorId: 'idem-replay', db: idemTxDb, schedule: idemSchedule, destroy: idemDestroy },
        { candidateRunId: 'run-idem-1', replayWindowSeconds },
      );
      expect(admitted.replayed).toBe(false);
      expect(admitted.expiresAt).toBe(replayExpiresAt);

      const started1 = await runActor.startRun(
        { actorId: 'run-idem-1', db: runTxDb, queue, vars, schedule: runSchedule, destroy: runDestroy },
        { contract: 'neutral.replay.v1', runId: 'run-idem-1', input: { step: 1 }, retainUntilMs: admitted.expiresAt },
      );
      expect(started1.alreadyExisted).toBe(false);
      expect(sent).toHaveLength(1);

      // Complete run immediately at baseMs.
      await runDb.execute("UPDATE archimancy_wf_meta SET phase = 'Succeeded', result_json = '{\"ok\":true}', finished_at = ? WHERE id = 1", new Date(baseMs).toISOString());

      // 2. Advance past completedRunRetentionMs (+120s) while still inside 1h replay window.
      vi.setSystemTime(baseMs + 120_000);
      expect(await runActor.compactCompletedRun({ actorId: 'run-idem-1', db: runTxDb, queue, vars, schedule: runSchedule, destroy: runDestroy })).toEqual({
        compacted: true,
        rowsDeleted: 0,
      });
      expect(runDestroy).not.toHaveBeenCalled();
      expect(runScheduled).toContainEqual({ at: replayExpiresAt, action: 'compactCompletedRun' });

      // Duplicate start with same idempotency key still hits EXACTLY ONE execution.
      // typecast: invokes inspected Rivet idempotency actor action directly in deterministic unit tests.
      const replayed = await (resolveOrAdmit as (c: Record<string, unknown>, req: Record<string, unknown>) => Promise<{ readonly runId: string; readonly replayed: boolean; readonly expiresAt: number }>)(
        { actorId: 'idem-replay', db: idemTxDb, schedule: idemSchedule, destroy: idemDestroy },
        { candidateRunId: 'run-idem-2', replayWindowSeconds },
      );
      expect(replayed.replayed).toBe(true);
      expect(replayed.runId).toBe('run-idem-1');
      const started2 = await runActor.startRun(
        { actorId: 'run-idem-1', db: runTxDb, queue, vars, schedule: runSchedule, destroy: runDestroy },
        { contract: 'neutral.replay.v1', runId: replayed.runId, input: { step: 1 }, retainUntilMs: replayed.expiresAt },
      );
      expect(started2.alreadyExisted).toBe(true);
      expect(sent).toHaveLength(1);

      // 3. Advance past replayExpiresAt: both run and idempotency actors destroy cleanly.
      vi.setSystemTime(replayExpiresAt);
      expect(await runActor.compactCompletedRun({ actorId: 'run-idem-1', db: runTxDb, queue, vars, schedule: runSchedule, destroy: runDestroy })).toEqual({
        compacted: false,
        reason: 'already-compacted',
      });
      expect(runDestroy).toHaveBeenCalledTimes(1);
      // typecast: invokes inspected Rivet idempotency actor action directly in deterministic unit tests.
      expect(await (expireIdempotency as (c: Record<string, unknown>) => Promise<Record<string, unknown>>)(
        { actorId: 'idem-replay', db: idemTxDb, schedule: idemSchedule, destroy: idemDestroy },
      )).toEqual({ destroyed: true });
      expect(idemDestroy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      runSqlite.close();
      idemSqlite.close();
    }
  });

  it('protects deterministic child runs from early destruction and guards queued resolveOrAdmit behind expireIdempotency', async () => {
    const childSqlite = await openInMemorySqlite();
    const idemSqlite = await openInMemorySqlite();
    const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
    const retentionMs = 60_000;
    vi.useFakeTimers();
    try {
      vi.setSystemTime(baseMs);
      const childDb = createRawAccess(childSqlite);
      await createWorkflowSchema(childDb);
      const childTxDb = {
        execute: childDb.execute,
        transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(childDb),
      };
      const childActor = getActorInternals(applicationWorkflowRunActor(createCallbacks(), { completedRunRetentionMs: retentionMs }));
      const childDestroy = vi.fn();
      const childScheduled: { readonly at: number; readonly action: string }[] = [];
      const childSchedule = {
        list: async () => childScheduled.map((s) => ({ action: s.action, runAt: s.at })),
        at: async (at: number, action: string) => { childScheduled.push({ at, action }); return `c-${childScheduled.length}`; },
      };
      const childVars = { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 };
      const childSent: unknown[] = [];
      const childQueue = { send: async (_name: string, body: unknown) => { childSent.push(body); } };

      // Deterministic child run started with the 7-day replay floor.
      const childRetainUntil = baseMs + rivetDefaultReplayFloorMs;
      const firstChild = await childActor.startRun(
        { actorId: 'child-det-1', db: childTxDb, queue: childQueue, vars: childVars, schedule: childSchedule, destroy: childDestroy },
        { contract: 'neutral.child.v1', runId: 'child-det-1', input: {}, retainUntilMs: childRetainUntil },
      );
      expect(firstChild.alreadyExisted).toBe(false);
      await childDb.execute("UPDATE archimancy_wf_meta SET phase = 'Succeeded', result_json = '{\"v\":42}', finished_at = ? WHERE id = 1", new Date(baseMs).toISOString());

      vi.setSystemTime(baseMs + 120_000);
      await childActor.compactCompletedRun({ actorId: 'child-det-1', db: childTxDb, queue: childQueue, vars: childVars, schedule: childSchedule, destroy: childDestroy });
      expect(childDestroy).not.toHaveBeenCalled();

      const replayedChild = await childActor.startRun(
        { actorId: 'child-det-1', db: childTxDb, queue: childQueue, vars: childVars, schedule: childSchedule, destroy: childDestroy },
        { contract: 'neutral.child.v1', runId: 'child-det-1', input: {}, retainUntilMs: childRetainUntil },
      );
      expect(replayedChild.alreadyExisted).toBe(true);
      expect(childSent).toHaveLength(1);

      // Queued resolveOrAdmit behind expireIdempotency on an already-expired record:
      // expireIdempotency MUST skip destroy() so the queued admission persists on the live actor.
      const idemDb = createRawAccess(idemSqlite);
      const idemTxDb = {
        execute: idemDb.execute,
        transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(idemDb),
      };
      const idemDef = createApplicationWorkflowIdempotencyActor({ destroyExpired: true });
      if (!isRecord(idemDef)) throw new Error('Expected idempotency actor.');
      const idemCfg = Reflect.get(idemDef, 'config');
      const idemDbCfg = isRecord(idemCfg) ? Reflect.get(idemCfg, 'db') : undefined;
      const idemActions = isRecord(idemCfg) ? Reflect.get(idemCfg, 'actions') : undefined;
      const idemMigrate: unknown = isRecord(idemDbCfg) ? Reflect.get(idemDbCfg, 'onMigrate') : undefined;
      const resolveOrAdmit: unknown = isRecord(idemActions) ? Reflect.get(idemActions, 'resolveOrAdmit') : undefined;
      const expireIdempotency: unknown = isRecord(idemActions) ? Reflect.get(idemActions, 'expireIdempotency') : undefined;
      if (typeof idemMigrate !== 'function' || typeof resolveOrAdmit !== 'function' || typeof expireIdempotency !== 'function') {
        throw new Error('Expected idempotency actor hooks.');
      }
      // typecast: invokes inspected Rivet idempotency actor migration hook directly in deterministic unit tests.
      await (idemMigrate as (database: { readonly execute: RawAccess['execute']; readonly transaction: typeof idemTxDb.transaction }) => Promise<void>)(idemTxDb);
      await idemDb.execute(
        'INSERT INTO archimancy_wf_idempotency (id, run_id, admitted_at, expires_at) VALUES (1, ?, ?, ?)',
        'old-expired-run',
        new Date(baseMs).toISOString(),
        baseMs - 1_000,
      );

      let releaseExpireRead!: () => void;
      const expireReadPaused = new Promise<void>((resolve) => { releaseExpireRead = resolve; });
      let expireReadEntered!: () => void;
      const readEntered = new Promise<void>((resolve) => { expireReadEntered = resolve; });
      const pausingReadDb = {
        execute: async <TRow extends Record<string, unknown>>(query: string, ...args: unknown[]) => {
          expireReadEntered();
          await expireReadPaused;
          return idemDb.execute<TRow>(query, ...args);
        },
        transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(idemDb),
      };
      const idemScheduled: { readonly at: number; readonly action: string }[] = [];
      const idemSchedule = {
        list: async () => idemScheduled.map((s) => ({ action: s.action, runAt: s.at })),
        at: async (at: number, action: string) => { idemScheduled.push({ at, action }); return `q-${idemScheduled.length}`; },
      };
      const idemDestroy = vi.fn();

      // typecast: invokes inspected Rivet idempotency actor action directly in deterministic unit tests.
      const expirePromise = (expireIdempotency as (c: Record<string, unknown>) => Promise<Record<string, unknown>>)(
        { actorId: 'idem-queued', db: pausingReadDb, schedule: idemSchedule, destroy: idemDestroy },
      );
      await readEntered;
      // Queues behind expireIdempotency while it holds the lock.
      // typecast: invokes inspected Rivet idempotency actor action directly in deterministic unit tests.
      const queuedAdmitPromise = (resolveOrAdmit as (c: Record<string, unknown>, req: Record<string, unknown>) => Promise<Record<string, unknown>>)(
        { actorId: 'idem-queued', db: idemTxDb, schedule: idemSchedule, destroy: idemDestroy },
        { candidateRunId: 'run-fresh-after-queue', replayWindowSeconds: 60 },
      );
      releaseExpireRead();

      const [expireResult, admitResult] = await Promise.all([expirePromise, queuedAdmitPromise]);
      expect(expireResult).toEqual({ destroyed: false, reason: 'admission-queued' });
      expect(admitResult).toMatchObject({ runId: 'run-fresh-after-queue', replayed: false });
      expect(idemDestroy).not.toHaveBeenCalled();
      expect(idemScheduled).toContainEqual({ at: baseMs + 120_000 + 60_000, action: 'expireIdempotency' });

      // Once expired with no queued admission, destroy marks the dying actor so late admissions fail closed.
      vi.setSystemTime(baseMs + 120_000 + 60_000);
      // typecast: invokes inspected Rivet idempotency actor action directly in deterministic unit tests.
      expect(await (expireIdempotency as (c: Record<string, unknown>) => Promise<Record<string, unknown>>)(
        { actorId: 'idem-queued', db: idemTxDb, schedule: idemSchedule, destroy: idemDestroy },
      )).toEqual({ destroyed: true });
      expect(idemDestroy).toHaveBeenCalledTimes(1);
      // typecast: invokes inspected Rivet idempotency actor action directly in deterministic unit tests.
      await expect((resolveOrAdmit as (c: Record<string, unknown>, req: Record<string, unknown>) => Promise<unknown>)(
        { actorId: 'idem-queued', db: idemTxDb, schedule: idemSchedule, destroy: idemDestroy },
        { candidateRunId: 'run-late', replayWindowSeconds: 60 },
      )).rejects.toThrow(/being destroyed/u);
    } finally {
      vi.useRealTimers();
      childSqlite.close();
      idemSqlite.close();
    }
  });

  it('resolves completedRunRetentionMs and destroyExpiredIdempotencyActors from environment with strict validation and cache isolation', async () => {
    expect(resolveRivetCompletedRunRetentionMs(undefined, {})).toBeUndefined();
    expect(resolveRivetCompletedRunRetentionMs(undefined, { ARCHIMANCY_RIVET_COMPLETED_RUN_RETENTION_MS: '   ' })).toBeUndefined();
    expect(resolveRivetCompletedRunRetentionMs(undefined, { ARCHIMANCY_RIVET_COMPLETED_RUN_RETENTION_MS: 'false' })).toBe(false);
    expect(resolveRivetCompletedRunRetentionMs(undefined, { ARCHIMANCY_RIVET_COMPLETED_RUN_RETENTION_MS: ' false ' })).toBe(false);
    expect(resolveRivetCompletedRunRetentionMs(undefined, { ARCHIMANCY_RIVET_COMPLETED_RUN_RETENTION_MS: '60000' })).toBe(60_000);
    expect(resolveRivetCompletedRunRetentionMs(12_345, { ARCHIMANCY_RIVET_COMPLETED_RUN_RETENTION_MS: 'invalid' })).toBe(12_345);
    expect(resolveRivetCompletedRunRetentionMs(false, { ARCHIMANCY_RIVET_COMPLETED_RUN_RETENTION_MS: '60000' })).toBe(false);
    for (const invalid of ['0', '-5', '1.5', '24h', 'FALSE', 'true', String(Number.MAX_SAFE_INTEGER + 1)]) {
      expect(() => resolveRivetCompletedRunRetentionMs(undefined, { ARCHIMANCY_RIVET_COMPLETED_RUN_RETENTION_MS: invalid }))
        .toThrow(/RIVET_COMPLETED_RUN_RETENTION_MS_INVALID/u);
    }
    expect(() => resolveRivetCompletedRunRetentionMs(0, {})).toThrow(/RIVET_COMPLETED_RUN_RETENTION_MS_INVALID/u);
    expect(() => resolveRivetCompletedRunRetentionMs(1.5, {})).toThrow(/RIVET_COMPLETED_RUN_RETENTION_MS_INVALID/u);

    expect(resolveRivetDestroyExpiredIdempotencyActors(undefined, {})).toBeUndefined();
    expect(resolveRivetDestroyExpiredIdempotencyActors(undefined, { ARCHIMANCY_RIVET_DESTROY_EXPIRED_IDEMPOTENCY_ACTORS: '' })).toBeUndefined();
    expect(resolveRivetDestroyExpiredIdempotencyActors(undefined, { ARCHIMANCY_RIVET_DESTROY_EXPIRED_IDEMPOTENCY_ACTORS: 'true' })).toBe(true);
    expect(resolveRivetDestroyExpiredIdempotencyActors(undefined, { ARCHIMANCY_RIVET_DESTROY_EXPIRED_IDEMPOTENCY_ACTORS: ' false ' })).toBe(false);
    expect(resolveRivetDestroyExpiredIdempotencyActors(true, { ARCHIMANCY_RIVET_DESTROY_EXPIRED_IDEMPOTENCY_ACTORS: 'invalid' })).toBe(true);
    for (const invalid of ['1', '0', 'yes', 'FALSE', 'TRUE']) {
      expect(() => resolveRivetDestroyExpiredIdempotencyActors(undefined, { ARCHIMANCY_RIVET_DESTROY_EXPIRED_IDEMPOTENCY_ACTORS: invalid }))
        .toThrow(/RIVET_DESTROY_EXPIRED_IDEMPOTENCY_ACTORS_INVALID/u);
    }
    // typecast: negative runtime check for non-boolean JS callers.
    expect(() => resolveRivetDestroyExpiredIdempotencyActors('false' as unknown as boolean, {}))
      .toThrow(/RIVET_DESTROY_EXPIRED_IDEMPOTENCY_ACTORS_INVALID/u);

    // createRivetHostRegistry applies env opt-out to both workflow run and idempotency actors.
    const callbacks = createCallbacks();
    const sqlite = await openInMemorySqlite();
    const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
    vi.useFakeTimers();
    try {
      vi.setSystemTime(baseMs);
      const env = {
        ARCHIMANCY_RIVET_COMPLETED_RUN_RETENTION_MS: 'false',
        ARCHIMANCY_RIVET_DESTROY_EXPIRED_IDEMPOTENCY_ACTORS: 'false',
      };
      const registry = createRivetHostRegistry(
        { endpoint: 'http://127.0.0.1:6420', namespace: 'default', pool: 'workflows' },
        'default',
        'workflows',
        async () => {},
        callbacks,
        async () => undefined,
        {},
        env,
      );
      const actors = registry.config.use as Record<string, unknown>; // typecast: inspect RivetKit registry actor map in unit test.
      const runInternals = getActorInternals(actors.applicationWorkflowRun);
      const idemConfig = isRecord(actors.applicationWorkflowIdempotency)
        ? Reflect.get(actors.applicationWorkflowIdempotency, 'config')
        : undefined;
      const idemActions = isRecord(idemConfig) ? Reflect.get(idemConfig, 'actions') : undefined;
      const expireIdempotency = isRecord(idemActions) ? Reflect.get(idemActions, 'expireIdempotency') : undefined;
      if (typeof expireIdempotency !== 'function') throw new Error('Expected expireIdempotency action.');
      const db = createRawAccess(sqlite);
      await createWorkflowSchema(db);
      const txDb = {
        execute: <TRow extends Record<string, unknown>>(query: string, ...args: unknown[]) => db.execute<TRow>(query, ...args),
        transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(db),
      };
      await db.execute(
        `CREATE TABLE IF NOT EXISTS archimancy_wf_idempotency (
           singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
           run_id TEXT NOT NULL,
           admitted_at_ms INTEGER NOT NULL,
           expires_at INTEGER NOT NULL,
           destroying INTEGER NOT NULL DEFAULT 0
         )`,
      );
      await db.execute(
        `INSERT INTO archimancy_wf_idempotency (singleton, run_id, admitted_at_ms, expires_at, destroying)
         VALUES (1, 'run-env-optout', ?, ?, 0)`,
        baseMs,
        baseMs + 60_000,
      );
      vi.setSystemTime(baseMs + 120_000);
      const destroy = vi.fn();
      const schedule = { list: async () => [], at: async () => 'alarm-1' };
      // typecast: invokes inspected Rivet idempotency actor action directly in deterministic unit test.
      expect(await (expireIdempotency as (c: Record<string, unknown>) => Promise<unknown>)(
        { actorId: 'idem-env-optout', db: txDb, schedule, destroy },
      )).toEqual({ destroyed: false, reason: 'disabled' });
      expect(destroy).not.toHaveBeenCalled();

      await runInternals.onWake({
        actorId: 'run-env-optout',
        db: txDb,
        vars: { cancelController: new AbortController(), childCounter: 0, currentAttempt: 0 },
        schedule,
        destroy,
      });
      // typecast: invokes inspected Rivet workflow run actor action directly in deterministic unit test.
      expect(await runInternals.compactCompletedRun(
        { actorId: 'run-env-optout', db: txDb, schedule, destroy },
      )).toEqual({ compacted: false, reason: 'disabled' });
      expect(destroy).not.toHaveBeenCalled();

      // Invalid env fails loudly in createRivetHostRegistry and acquireRivetHost before binding.
      expect(() => createRivetHostRegistry(
        { endpoint: 'http://127.0.0.1:6420', namespace: 'default', pool: 'workflows' },
        'default',
        'workflows',
        async () => {},
        callbacks,
        async () => undefined,
        {},
        { ARCHIMANCY_RIVET_COMPLETED_RUN_RETENTION_MS: 'nope' },
      )).toThrow(/RIVET_COMPLETED_RUN_RETENTION_MS_INVALID/u);
      vi.stubEnv('ARCHIMANCY_RIVET_DESTROY_EXPIRED_IDEMPOTENCY_ACTORS', 'invalid');
      try {
        await expect(acquireRivetHost({ endpoint: 'http://127.0.0.1:6420', namespace: 'default', pool: 'workflows' }, 'workflows'))
          .rejects.toThrow(/RIVET_DESTROY_EXPIRED_IDEMPOTENCY_ACTORS_INVALID/u);
      } finally {
        vi.unstubAllEnvs();
      }
      // Cache key isolates resolved retention options derived from env.
      const conn = { endpoint: 'http://127.0.0.1:6420' };
      const kEnvDefault = rivetHostCacheKey(conn, 'default', 'workflows', {}, 'disabled', 4_194_304, '');
      const envRetention = resolveRivetCompletedRunRetentionMs(undefined, { ARCHIMANCY_RIVET_COMPLETED_RUN_RETENTION_MS: 'false' });
      const kEnvFalse = rivetHostCacheKey(
        conn,
        'default',
        'workflows',
        envRetention !== undefined ? { completedRunRetentionMs: envRetention } : {},
        'disabled',
        4_194_304,
        '',
      );
      expect(kEnvFalse).not.toBe(kEnvDefault);
    } finally {
      vi.useRealTimers();
      sqlite.close();
    }
  });

  it('disposes parent-confirmed children promptly, keeps unconfirmed children alive, honors env retention without 7d floor, and configures short sleepTimeout', async () => {
    const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
    vi.useFakeTimers();
    const confirmedSqlite = await openInMemorySqlite();
    const unconfirmedSqlite = await openInMemorySqlite();
    const envSqlite = await openInMemorySqlite();
    try {
      vi.setSystemTime(baseMs);

      // (1) Both workflow run and idempotency actors default to a short 10s sleepTimeout (honoring overrides).
      expect(rivetDefaultWorkflowActorSleepTimeoutMs).toBe(10_000);
      const readSleepTimeout = (def: unknown): unknown => {
        if (!isRecord(def)) return undefined;
        const cfg = Reflect.get(def, 'config');
        const opts = isRecord(cfg) ? Reflect.get(cfg, 'options') : undefined;
        return isRecord(opts) ? Reflect.get(opts, 'sleepTimeout') : undefined;
      };
      expect(readSleepTimeout(applicationWorkflowRunActor(createCallbacks()))).toBe(10_000);
      expect(readSleepTimeout(applicationWorkflowRunActor(createCallbacks(), { sleepTimeoutMs: 5_000 }))).toBe(5_000);
      expect(readSleepTimeout(createApplicationWorkflowIdempotencyActor())).toBe(10_000);
      expect(readSleepTimeout(applicationWorkflowIdempotency)).toBe(10_000);
      expect(readSleepTimeout(createApplicationWorkflowIdempotencyActor({ sleepTimeoutMs: 6_000 }))).toBe(6_000);

      // (2a) Confirmed child with retain_until = NULL: once parent acknowledges { persistedOutcome: true },
      // it schedules prompt disposal at +5m even if a later +1h alarm existed, and destroys cleanly.
      const confirmedDb = createRawAccess(confirmedSqlite);
      await createWorkflowSchema(confirmedDb);
      const confirmedTxDb = {
        execute: confirmedDb.execute,
        transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(confirmedDb),
      };
      const notifyConfirmed = vi.fn(async (_pc: string, _pr: string, _event: unknown) => ({ persistedOutcome: true }));
      const confirmedActor = getActorInternals(
        applicationWorkflowRunActor({ ...createCallbacks(), notifyChildDone: notifyConfirmed }),
      );
      const confirmedScheduled: { readonly at: number; readonly action: string }[] = [
        { at: baseMs + rivetDefaultCompletedRunRetentionMs, action: 'compactCompletedRun' },
      ];
      const confirmedSchedule = {
        list: async () => confirmedScheduled.map((s) => ({ action: s.action, runAt: s.at })),
        at: async (at: number, action: string) => { confirmedScheduled.push({ at, action }); return `cf-${confirmedScheduled.length}`; },
      };
      const confirmedDestroy = vi.fn();
      const vars = { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 };
      const queue = { send: async () => undefined };
      const parentRef = { contract: 'neutral.parent.v1', runId: 'parent-1', childKey: 'c1' };

      await confirmedActor.startRun(
        { actorId: 'child-confirmed', db: confirmedTxDb, queue, vars, schedule: confirmedSchedule, destroy: confirmedDestroy },
        { contract: 'neutral.child.v1', runId: 'child-confirmed', input: {}, parentRef },
      );
      await confirmedDb.execute(
        "UPDATE archimancy_wf_meta SET phase = 'Succeeded', result_json = '{\"ok\":true}', finished_at = ? WHERE id = 1",
        new Date(baseMs).toISOString(),
      );
      await confirmedActor.startRun(
        { actorId: 'child-confirmed', db: confirmedTxDb, queue, vars, schedule: confirmedSchedule, destroy: confirmedDestroy },
        { contract: 'neutral.child.v1', runId: 'child-confirmed', input: {}, parentRef },
      );
      expect(notifyConfirmed).toHaveBeenCalledTimes(1);
      expect(notifyConfirmed.mock.calls[0]?.[2]).toMatchObject({
        childKey: 'c1',
        childContract: 'neutral.child.v1',
        childRunId: 'child-confirmed',
        outcome: { phase: 'Succeeded', result: { ok: true } },
      });
      expect(confirmedScheduled).toContainEqual({
        at: baseMs + rivetDefaultChildConfirmedGraceMs,
        action: 'compactCompletedRun',
      });

      vi.setSystemTime(baseMs + rivetDefaultChildConfirmedGraceMs - 1);
      expect(await confirmedActor.compactCompletedRun({
        actorId: 'child-confirmed',
        db: confirmedTxDb,
        queue,
        vars,
        schedule: confirmedSchedule,
        destroy: confirmedDestroy,
      })).toEqual({ compacted: false, reason: 'not-expired' });
      expect(confirmedDestroy).not.toHaveBeenCalled();

      vi.setSystemTime(baseMs + rivetDefaultChildConfirmedGraceMs);
      expect(await confirmedActor.compactCompletedRun({
        actorId: 'child-confirmed',
        db: confirmedTxDb,
        queue,
        vars,
        schedule: confirmedSchedule,
        destroy: confirmedDestroy,
      })).toEqual({ compacted: true, rowsDeleted: 1 });
      expect(confirmedDestroy).toHaveBeenCalledTimes(1);

      // (2b) Confirmed child WITH explicit retain_until = 7d: retain_until is NEVER overridden!
      const retainedSqlite = await openInMemorySqlite();
      try {
        vi.setSystemTime(baseMs);
        const retainedDb = createRawAccess(retainedSqlite);
        await createWorkflowSchema(retainedDb);
        const retainedTxDb = {
          execute: retainedDb.execute,
          transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(retainedDb),
        };
        const retainedDestroy = vi.fn();
        const retainedScheduled: { readonly at: number; readonly action: string }[] = [];
        const retainedSchedule = {
          list: async () => retainedScheduled.map((s) => ({ action: s.action, runAt: s.at })),
          at: async (at: number, action: string) => { retainedScheduled.push({ at, action }); return `rt-${retainedScheduled.length}`; },
        };
        await confirmedActor.startRun(
          { actorId: 'child-retained', db: retainedTxDb, queue, vars, schedule: retainedSchedule, destroy: retainedDestroy },
          { contract: 'neutral.child.v1', runId: 'child-retained', input: {}, retainUntilMs: baseMs + rivetDefaultReplayFloorMs, parentRef },
        );
        await retainedDb.execute(
          "UPDATE archimancy_wf_meta SET phase = 'Succeeded', result_json = '{\"ok\":true}', finished_at = ? WHERE id = 1",
          new Date(baseMs).toISOString(),
        );
        await confirmedActor.startRun(
          { actorId: 'child-retained', db: retainedTxDb, queue, vars, schedule: retainedSchedule, destroy: retainedDestroy },
          { contract: 'neutral.child.v1', runId: 'child-retained', input: {}, retainUntilMs: baseMs + rivetDefaultReplayFloorMs, parentRef },
        );
        vi.setSystemTime(baseMs + rivetDefaultChildConfirmedGraceMs);
        await confirmedActor.compactCompletedRun({
          actorId: 'child-retained',
          db: retainedTxDb,
          queue,
          vars,
          schedule: retainedSchedule,
          destroy: retainedDestroy,
        });
        expect(retainedDestroy).not.toHaveBeenCalled();
        vi.setSystemTime(baseMs + rivetDefaultCompletedRunRetentionMs);
        await confirmedActor.compactCompletedRun({
          actorId: 'child-retained',
          db: retainedTxDb,
          queue,
          vars,
          schedule: retainedSchedule,
          destroy: retainedDestroy,
        });
        expect(retainedDestroy).not.toHaveBeenCalled();
        vi.setSystemTime(baseMs + rivetDefaultReplayFloorMs);
        await confirmedActor.compactCompletedRun({
          actorId: 'child-retained',
          db: retainedTxDb,
          queue,
          vars,
          schedule: retainedSchedule,
          destroy: retainedDestroy,
        });
        expect(retainedDestroy).toHaveBeenCalledTimes(1);
      } finally {
        retainedSqlite.close();
      }

      // (2c) Rolling-deploy safety: when an older parent returns void (no persistedOutcome: true),
      // parent_notified_at stays NULL and a retain_until = NULL child is NOT destroyed at +5m.
      const legacyAckSqlite = await openInMemorySqlite();
      try {
        vi.setSystemTime(baseMs);
        const legacyDb = createRawAccess(legacyAckSqlite);
        await createWorkflowSchema(legacyDb);
        const legacyTxDb = {
          execute: legacyDb.execute,
          transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(legacyDb),
        };
        const legacyNotify = vi.fn(async () => undefined);
        const legacyActor = getActorInternals(
          applicationWorkflowRunActor({ ...createCallbacks(), notifyChildDone: legacyNotify }),
        );
        const legacyDestroy = vi.fn();
        const legacySchedule = { list: async () => [], at: async () => 'lg-1' };
        await legacyActor.startRun(
          { actorId: 'child-legacy-parent', db: legacyTxDb, queue, vars, schedule: legacySchedule, destroy: legacyDestroy },
          { contract: 'neutral.child.v1', runId: 'child-legacy-parent', input: {}, parentRef },
        );
        await legacyDb.execute(
          "UPDATE archimancy_wf_meta SET phase = 'Succeeded', result_json = '{\"ok\":true}', finished_at = ? WHERE id = 1",
          new Date(baseMs).toISOString(),
        );
        await legacyActor.startRun(
          { actorId: 'child-legacy-parent', db: legacyTxDb, queue, vars, schedule: legacySchedule, destroy: legacyDestroy },
          { contract: 'neutral.child.v1', runId: 'child-legacy-parent', input: {}, parentRef },
        );
        expect(legacyNotify).toHaveBeenCalledTimes(1);
        vi.setSystemTime(baseMs + rivetDefaultChildConfirmedGraceMs);
        await legacyActor.compactCompletedRun({
          actorId: 'child-legacy-parent',
          db: legacyTxDb,
          queue,
          vars,
          schedule: legacySchedule,
          destroy: legacyDestroy,
        });
        expect(legacyDestroy).not.toHaveBeenCalled();
      } finally {
        legacyAckSqlite.close();
      }

      // (3) Unconfirmed child run: when notifyChildDone fails, parent_notified_at stays NULL
      // and the child is NOT destroyed early.
      vi.setSystemTime(baseMs);
      const unconfirmedDb = createRawAccess(unconfirmedSqlite);
      await createWorkflowSchema(unconfirmedDb);
      const unconfirmedTxDb = {
        execute: unconfirmedDb.execute,
        transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(unconfirmedDb),
      };
      const notifyFailing = vi.fn(async () => { throw new Error('parent unavailable'); });
      const unconfirmedActor = getActorInternals(
        applicationWorkflowRunActor({ ...createCallbacks(), notifyChildDone: notifyFailing }),
      );
      const unconfirmedScheduled: { readonly at: number; readonly action: string }[] = [];
      const unconfirmedSchedule = {
        list: async () => unconfirmedScheduled.map((s) => ({ action: s.action, runAt: s.at })),
        at: async (at: number, action: string) => { unconfirmedScheduled.push({ at, action }); return `uc-${unconfirmedScheduled.length}`; },
      };
      const unconfirmedDestroy = vi.fn();

      await unconfirmedActor.startRun(
        { actorId: 'child-unconfirmed', db: unconfirmedTxDb, queue, vars, schedule: unconfirmedSchedule, destroy: unconfirmedDestroy },
        { contract: 'neutral.child.v1', runId: 'child-unconfirmed', input: {}, retainUntilMs: baseMs + rivetDefaultReplayFloorMs, parentRef },
      );
      await unconfirmedDb.execute(
        "UPDATE archimancy_wf_meta SET phase = 'Succeeded', result_json = '{\"ok\":true}', finished_at = ? WHERE id = 1",
        new Date(baseMs).toISOString(),
      );
      await unconfirmedActor.startRun(
        { actorId: 'child-unconfirmed', db: unconfirmedTxDb, queue, vars, schedule: unconfirmedSchedule, destroy: unconfirmedDestroy },
        { contract: 'neutral.child.v1', runId: 'child-unconfirmed', input: {}, retainUntilMs: baseMs + rivetDefaultReplayFloorMs, parentRef },
      );
      expect(notifyFailing).toHaveBeenCalledTimes(1);
      vi.setSystemTime(baseMs + rivetDefaultCompletedRunRetentionMs);
      await unconfirmedActor.compactCompletedRun({
        actorId: 'child-unconfirmed',
        db: unconfirmedTxDb,
        queue,
        vars,
        schedule: unconfirmedSchedule,
        destroy: unconfirmedDestroy,
      });
      expect(unconfirmedDestroy).not.toHaveBeenCalled();

      // (4) ARCHIMANCY_RIVET_COMPLETED_RUN_RETENTION_MS controls destroyAtMs without being forced to 7 days.
      vi.setSystemTime(baseMs);
      const envRetentionMs = resolveRivetCompletedRunRetentionMs(undefined, {
        ARCHIMANCY_RIVET_COMPLETED_RUN_RETENTION_MS: '600000',
      });
      expect(envRetentionMs).toBe(600_000);
      const envDb = createRawAccess(envSqlite);
      await createWorkflowSchema(envDb);
      const envTxDb = {
        execute: envDb.execute,
        transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(envDb),
      };
      const envActor = getActorInternals(
        applicationWorkflowRunActor(
          createCallbacks(),
          envRetentionMs !== undefined ? { completedRunRetentionMs: envRetentionMs } : {},
        ),
      );
      const envDestroy = vi.fn();
      const envSchedule = { list: async () => [], at: async () => 'e-1' };
      await envDb.execute(
        `INSERT INTO archimancy_wf_meta (
          id, contract, run_id, workflow_revision, phase, input_json, metadata_json,
          result_json, admitted_at, finished_at, retain_until
        ) VALUES (1, 'neutral.env.v1', 'run-env', 'rev-1', 'Succeeded', '{}', '{}', '{}', ?, ?, NULL)`,
        new Date(baseMs).toISOString(),
        new Date(baseMs).toISOString(),
      );
      vi.setSystemTime(baseMs + 600_000);
      expect(await envActor.compactCompletedRun({
        actorId: 'run-env',
        db: envTxDb,
        queue,
        vars,
        schedule: envSchedule,
        destroy: envDestroy,
      })).toEqual({ compacted: true, rowsDeleted: 0 });
      expect(envDestroy).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
      confirmedSqlite.close();
      unconfirmedSqlite.close();
      envSqlite.close();
    }
  });
});
