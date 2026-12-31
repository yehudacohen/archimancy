import type { RawAccess } from 'rivetkit/db';
import { describe, expect, it, vi } from 'vitest';
import { boundRivetActorKey } from '../src/actor-key.js';
import {
  isRivetActionNotFoundError,
  isRivetActorClosingError,
  isRivetActorNotFoundError,
} from '../src/rivet-errors.js';
import {
  acquireRivetClient,
  createRivetHostRegistry,
  resolveRivetIdempotencyRetentionMs,
  resolveRivetWorkflowRetentionMs,
  rivetHostCacheKey,
} from '../src/host.js';
import {
  applicationWorkflowRunActor,
  createApplicationWorkflowIdempotencyActor,
  reclaimTerminalWorkflowExecutionTables,
  rivetDefaultCompletedRunRetentionMs,
  rivetDefaultReplayFloorMs,
  rivetDestroyRetryDelayMs,
  rivetSettledChildDestroyGraceMs,
} from '../src/workflow-run-actor.js';
import { createRivetWorkflowRuntime, startRivetWorkflowWorker } from '../src/workflow-runtime.js';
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

function createTxDb(db: Pick<RawAccess, 'execute'>) {
  return {
    execute: db.execute,
    transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(db),
  };
}

function getAction(actorDef: unknown, name: string): (c: Record<string, unknown>, arg?: unknown) => Promise<unknown> {
  const config = isRecord(actorDef) ? Reflect.get(actorDef, 'config') : undefined;
  const actions = isRecord(config) ? Reflect.get(config, 'actions') : undefined;
  const fn = isRecord(actions) ? Reflect.get(actions, name) : undefined;
  if (typeof fn !== 'function') throw new Error(`Missing actor action ${name}`);
  // typecast: invokes inspected Rivet actor action directly in unit test.
  return fn as (c: Record<string, unknown>, arg?: unknown) => Promise<unknown>;
}

function getMigrate(actorDef: unknown): (db: Pick<RawAccess, 'execute'>) => Promise<void> {
  const config = isRecord(actorDef) ? Reflect.get(actorDef, 'config') : undefined;
  const dbCfg = isRecord(config) ? Reflect.get(config, 'db') : undefined;
  const fn = isRecord(dbCfg) ? Reflect.get(dbCfg, 'onMigrate') : undefined;
  if (typeof fn !== 'function') throw new Error('Missing onMigrate hook');
  // typecast: invokes inspected Rivet actor hook directly in unit test.
  return fn as (db: Pick<RawAccess, 'execute'>) => Promise<void>;
}

function createCallbacks() {
  return {
    execute: async () => ({}),
    startChild: async () => ({ runId: 'c1', admittedAt: new Date(0).toISOString(), alreadyExisted: false }),
    observeChild: async () => undefined,
    cancelChild: async () => undefined,
  };
}

async function waitUntil(predicate: () => Promise<boolean>, timeoutMs: number): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  throw new Error(`Condition was not met within ${timeoutMs}ms.`);
}

describe('Rivet settled child disposal and opt-in retention ceilings', () => {
  it('validates retention ceiling options and env vars and isolates cache keys', () => {
    expect(resolveRivetWorkflowRetentionMs(undefined, {})).toBeUndefined();
    expect(resolveRivetIdempotencyRetentionMs(undefined, {})).toBeUndefined();
    expect(resolveRivetWorkflowRetentionMs(undefined, { ARCHIMANCY_RIVET_WORKFLOW_RETENTION_SECONDS: '3600' })).toBe(3_600_000);
    expect(resolveRivetIdempotencyRetentionMs(undefined, { ARCHIMANCY_RIVET_IDEMPOTENCY_RETENTION_SECONDS: '120' })).toBe(120_000);
    expect(resolveRivetWorkflowRetentionMs(90_000, { ARCHIMANCY_RIVET_WORKFLOW_RETENTION_SECONDS: 'invalid' })).toBe(90_000);

    for (const invalid of ['0', '59', '-60', '31536001', '1.5', 'nope']) {
      expect(() => resolveRivetWorkflowRetentionMs(undefined, { ARCHIMANCY_RIVET_WORKFLOW_RETENTION_SECONDS: invalid }))
        .toThrow(/RIVET_WORKFLOW_RETENTION_INVALID/u);
      expect(() => resolveRivetIdempotencyRetentionMs(undefined, { ARCHIMANCY_RIVET_IDEMPOTENCY_RETENTION_SECONDS: invalid }))
        .toThrow(/RIVET_IDEMPOTENCY_RETENTION_INVALID/u);
    }

    const conn = { endpoint: 'http://127.0.0.1:6420' };
    const kDefault = rivetHostCacheKey(conn, 'default', 'workflows', {}, 'disabled', 4_194_304, '');
    const kWf = rivetHostCacheKey(conn, 'default', 'workflows', { workflowRetentionMs: 3_600_000 }, 'disabled', 4_194_304, '');
    const kIdem = rivetHostCacheKey(conn, 'default', 'workflows', { idempotencyRetentionMs: 120_000 }, 'disabled', 4_194_304, '');
    expect(kWf).not.toBe(kDefault);
    expect(kIdem).not.toBe(kDefault);
    expect(kWf).not.toBe(kIdem);

    expect(() => createRivetHostRegistry(
      { endpoint: 'http://127.0.0.1:6420', namespace: 'default', pool: 'workflows' },
      'default',
      'workflows',
      async () => {},
      createCallbacks(),
      async () => undefined,
      {},
      { ARCHIMANCY_RIVET_WORKFLOW_RETENTION_SECONDS: '10' },
    )).toThrow(/RIVET_WORKFLOW_RETENTION_INVALID/u);
  });

  it('enforces ackParentSettled fail-closed guards, tightens alarms, preserves unsettled redelivery, and retries failed destroy', async () => {
    const sqlite = await openInMemorySqlite();
    const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
    const finishedAt = new Date(baseMs).toISOString();
    vi.useFakeTimers();
    try {
      vi.setSystemTime(baseMs + 5_000);
      const db = createRawAccess(sqlite);
      const txDb = createTxDb(db);
      const actorDef = applicationWorkflowRunActor(createCallbacks());
      const onMigrate = getMigrate(actorDef);
      const startRun = getAction(actorDef, 'startRun');
      const ackParentSettled = getAction(actorDef, 'ackParentSettled');
      const compactCompletedRun = getAction(actorDef, 'compactCompletedRun');
      await onMigrate(txDb);
      await onMigrate(txDb);

      const cols = await db.execute('PRAGMA table_info(archimancy_wf_meta)');
      expect(cols.some((c) => c.name === 'is_child')).toBe(true);
      expect(cols.some((c) => c.name === 'parent_settled_at')).toBe(true);

      const scheduled: { readonly at: number; readonly action: string }[] = [];
      const schedule = {
        list: async () => scheduled.map((entry) => ({ action: entry.action, runAt: entry.at })),
        at: async (at: number, action: string) => {
          scheduled.push({ at, action });
          return `alarm-${scheduled.length}`;
        },
      };
      const destroy = vi.fn();

      // 1. Standalone top-level run fails closed on ackParentSettled.
      await db.execute(
        `INSERT INTO archimancy_wf_meta (
          id, contract, run_id, workflow_revision, phase, input_json, metadata_json,
          result_json, admitted_at, finished_at, retain_until, is_child
        ) VALUES (1, 'neutral.standalone.v1', 'run-top', 'v1', 'Succeeded', '{}', '{}', '{"ok":true}', ?, ?, ?, 0)`,
        finishedAt,
        finishedAt,
        baseMs + rivetDefaultReplayFloorMs,
      );
      expect(await ackParentSettled({ actorId: 'run-top', db: txDb, schedule, destroy }))
        .toEqual({ acknowledged: false, reason: 'not-child' });
      expect(destroy).not.toHaveBeenCalled();

      // 2. Non-terminal child run fails closed on ackParentSettled.
      await db.execute("UPDATE archimancy_wf_meta SET is_child = 1, phase = 'Running', finished_at = NULL WHERE id = 1");
      await db.execute("INSERT INTO archimancy_wf_parent (id, contract, run_id, child_key) VALUES (1, 'neutral.parent', 'p1', 'c1')");
      expect(await ackParentSettled({ actorId: 'run-top', db: txDb, schedule, destroy }))
        .toEqual({ acknowledged: false, reason: 'not-terminal' });
      expect(destroy).not.toHaveBeenCalled();

      // 3. Redelivered startRun (same parentRef) while unsettled returns alreadyExisted=true without lowering retain_until.
      await db.execute("UPDATE archimancy_wf_meta SET phase = 'Succeeded', finished_at = ? WHERE id = 1", finishedAt);
      const redeliver = await startRun(
        { actorId: 'run-top', db: txDb, vars: { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 }, schedule, queue: { send: async () => undefined } },
        {
          contract: 'neutral.standalone.v1',
          runId: 'run-top',
          input: {},
          retainUntilMs: baseMs + 10_000,
          parentRef: { contract: 'neutral.parent', runId: 'p1', childKey: 'c1' },
        },
      );
      expect(redeliver).toMatchObject({ runId: 'run-top', alreadyExisted: true });
      const beforeAck = await db.execute('SELECT retain_until, is_child FROM archimancy_wf_meta WHERE id = 1');
      expect(Number(beforeAck[0]?.retain_until)).toBe(baseMs + rivetDefaultReplayFloorMs);
      expect(Number(beforeAck[0]?.is_child)).toBe(1);

      // 4. Even after reclaimTerminalWorkflowExecutionTables deletes archimancy_wf_parent,
      // is_child=1 lets ackParentSettled lower retain_until and tighten an existing 7-day alarm.
      await reclaimTerminalWorkflowExecutionTables(db);
      expect(Number((await db.execute('SELECT count(*) AS n FROM archimancy_wf_parent'))[0]?.n)).toBe(0);
      scheduled.push({ at: baseMs + rivetDefaultReplayFloorMs, action: 'compactCompletedRun' });

      const ackTime = baseMs + 5_000;
      vi.setSystemTime(ackTime);
      expect(await ackParentSettled({ actorId: 'run-top', db: txDb, schedule, destroy }))
        .toEqual({ acknowledged: true, scheduled: true });
      expect(destroy).not.toHaveBeenCalled(); // Never destroys synchronously inside RPC.
      expect(scheduled).toContainEqual({
        at: ackTime + rivetSettledChildDestroyGraceMs,
        action: 'compactCompletedRun',
      });
      const afterAck = await db.execute('SELECT retain_until, parent_settled_at FROM archimancy_wf_meta WHERE id = 1');
      expect(Number(afterAck[0]?.retain_until)).toBe(ackTime);
      expect(Number(afterAck[0]?.parent_settled_at)).toBe(ackTime);

      // 5. If destroy fails/returns unavailable, compactCompletedRun schedules a +60s retry alarm (Gotcha 3).
      vi.setSystemTime(ackTime + rivetSettledChildDestroyGraceMs);
      const throwingDestroy = vi.fn(() => { throw new Error('destroy-busy'); });
      scheduled.length = 0;
      await compactCompletedRun({ actorId: 'run-top', db: txDb, schedule, destroy: throwingDestroy });
      expect(throwingDestroy).toHaveBeenCalledTimes(1);
      expect(scheduled).toEqual([
        { at: ackTime + rivetSettledChildDestroyGraceMs + rivetDestroyRetryDelayMs, action: 'compactCompletedRun' },
      ]);

      // 6. Retry alarm destroys cleanly.
      vi.setSystemTime(ackTime + rivetSettledChildDestroyGraceMs + rivetDestroyRetryDelayMs);
      await compactCompletedRun({ actorId: 'run-top', db: txDb, schedule, destroy });
      expect(destroy).toHaveBeenCalledTimes(1);

      // 7. sharedRunId=true demotes an existing child run out of single-owner disposal so other parents stay safe.
      await startRun(
        { actorId: 'run-top', db: txDb, vars: { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 }, schedule, queue: { send: async () => undefined } },
        {
          contract: 'neutral.standalone.v1',
          runId: 'run-top',
          input: {},
          parentRef: { contract: 'neutral.parent-2', runId: 'p2', childKey: 'c2' },
          sharedRunId: true,
        },
      );
      const demoted = await db.execute('SELECT is_child, parent_settled_at FROM archimancy_wf_meta WHERE id = 1');
      expect(Number(demoted[0]?.is_child)).toBe(0);
      expect(demoted[0]?.parent_settled_at).toBeNull();
      expect(await ackParentSettled({ actorId: 'run-top', db: txDb, schedule, destroy }))
        .toEqual({ acknowledged: false, reason: 'not-child' });
    } finally {
      vi.useRealTimers();
      sqlite.close();
    }
  });

  it('clamps pre-existing 7d retain_until and tightens alarms under opt-in workflowRetentionMs while preserving 7d default', async () => {
    const sqlite = await openInMemorySqlite();
    const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
    const finishedAt = new Date(baseMs).toISOString();
    vi.useFakeTimers();
    try {
      const db = createRawAccess(sqlite);
      const txDb = createTxDb(db);
      const defaultDef = applicationWorkflowRunActor(createCallbacks());
      const ceilingMs = 2 * 60 * 60 * 1_000;
      const ceilingDef = applicationWorkflowRunActor(createCallbacks(), { workflowRetentionMs: ceilingMs });
      await getMigrate(defaultDef)(txDb);

      await db.execute(
        `INSERT INTO archimancy_wf_meta (
          id, contract, run_id, workflow_revision, phase, input_json, metadata_json,
          result_json, admitted_at, finished_at, compacted_at, retain_until, is_child
        ) VALUES (1, 'neutral.old.v1', 'run-old', 'v1', 'Succeeded', '{}', '{}', '{"ok":true}', ?, ?, ?, ?, 0)`,
        finishedAt,
        finishedAt,
        baseMs + rivetDefaultCompletedRunRetentionMs,
        baseMs + rivetDefaultReplayFloorMs,
      );

      const scheduled: { readonly at: number; readonly action: string }[] = [];
      const schedule = {
        list: async () => scheduled.map((entry) => ({ action: entry.action, runAt: entry.at })),
        at: async (at: number, action: string) => {
          scheduled.push({ at, action });
          return `alarm-${scheduled.length}`;
        },
      };

      // Default (omitted workflowRetentionMs) preserves the 7-day floor.
      vi.setSystemTime(baseMs + ceilingMs);
      const defaultDestroy = vi.fn();
      await getAction(defaultDef, 'compactCompletedRun')({ actorId: 'run-old', db: txDb, schedule, destroy: defaultDestroy });
      expect(defaultDestroy).not.toHaveBeenCalled();
      expect(scheduled).toEqual([{ at: baseMs + rivetDefaultReplayFloorMs, action: 'compactCompletedRun' }]);

      // Opt-in workflowRetentionMs = 2h destroys already-compacted 7d row immediately when its alarm fires at 2h.
      const ceilingDestroy = vi.fn();
      await getAction(ceilingDef, 'compactCompletedRun')({ actorId: 'run-old', db: txDb, schedule, destroy: ceilingDestroy });
      expect(ceilingDestroy).toHaveBeenCalledTimes(1);

      // Tightening an existing later Day-7 alarm at t=1h schedules the earlier 2h alarm (Gotcha 2).
      vi.setSystemTime(baseMs + rivetDefaultCompletedRunRetentionMs);
      const tightened: { readonly at: number; readonly action: string }[] = [
        { at: baseMs + rivetDefaultReplayFloorMs, action: 'compactCompletedRun' },
      ];
      const tightenSchedule = {
        list: async () => tightened.map((entry) => ({ action: entry.action, runAt: entry.at })),
        at: async (at: number, action: string) => {
          tightened.push({ at, action });
          return 'alarm-tightened';
        },
      };
      const noDestroy = vi.fn();
      await getAction(ceilingDef, 'compactCompletedRun')({ actorId: 'run-old', db: txDb, schedule: tightenSchedule, destroy: noDestroy });
      expect(noDestroy).not.toHaveBeenCalled();
      expect(tightened).toContainEqual({ at: baseMs + ceilingMs, action: 'compactCompletedRun' });
    } finally {
      vi.useRealTimers();
      sqlite.close();
    }
  });

  it('caps new idempotency key TTLs with idempotencyRetentionMs while leaving __signal_waiter__ keys at 365 days', async () => {
    const sqlite = await openInMemorySqlite();
    const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
    vi.useFakeTimers();
    try {
      vi.setSystemTime(baseMs);
      const db = createRawAccess(sqlite);
      const txDb = createTxDb(db);
      const idemDef = createApplicationWorkflowIdempotencyActor({ idempotencyRetentionMs: 120_000 });
      await getMigrate(idemDef)(txDb);
      const resolveOrAdmit = getAction(idemDef, 'resolveOrAdmit');
      const schedule = { list: async () => [], at: async () => 'a1' };

      const regular = await resolveOrAdmit(
        { actorId: 'idem-regular', key: ['neutral.job', 'k1'], db: txDb, schedule },
        { candidateRunId: 'run-1', replayWindowSeconds: 7 * 24 * 60 * 60 },
      );
      expect(regular).toMatchObject({ expiresAt: baseMs + 120_000 });

      await db.execute('DELETE FROM archimancy_wf_idempotency');
      const signalWaiter = await resolveOrAdmit(
        { actorId: 'idem-waiter', key: ['__signal_waiter__', 'sig-1'], db: txDb, schedule },
        { candidateRunId: 'run-2', replayWindowSeconds: 365 * 24 * 60 * 60 },
      );
      expect(signalWaiter).toMatchObject({ expiresAt: baseMs + 365 * 24 * 60 * 60 * 1_000 });

      await db.execute('DELETE FROM archimancy_wf_idempotency');
      const preservedFlag = await resolveOrAdmit(
        { actorId: 'idem-waiter-flag', key: ['hashed-key'], db: txDb, schedule },
        { candidateRunId: 'run-3', replayWindowSeconds: 365 * 24 * 60 * 60, preserveReplayWindow: true },
      );
      expect(preservedFlag).toMatchObject({ expiresAt: baseMs + 365 * 24 * 60 * 60 * 1_000 });
    } finally {
      vi.useRealTimers();
      sqlite.close();
    }
  });

  it('keeps finished child B alive while parent awaits slow child A, then destroys B, >64 KiB, and array children after settlement', async () => {
    const engine = await startLocalRivetEngine({ pool: 'workflows' });
    const largePayload = 'x'.repeat(80 * 1_024);
    const arrayPayload = [1, 2, 3, { label: 'item' }];
    let childBRunId = '';
    let childLargeRunId = '';
    let childArrayRunId = '';
    let childBFinishedAt = 0;

    let releaseSlowChildA: (() => void) | undefined;
    const slowChildAGate = new Promise<void>((resolve) => {
      releaseSlowChildA = resolve;
    });

    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      hostId: 'wf-settled-child-disposal',
      sleepTimeoutMs: 1_000,
      workflows: {
        'neutral.childB': async (ctx) => {
          childBRunId = ctx.runId;
          const out = await ctx.step('b', async () => ({ child: 'B' }), { timeoutMs: 30_000 });
          childBFinishedAt = Date.now();
          return out;
        },
        'neutral.childA': async (ctx) => ctx.step('a', async () => {
          await slowChildAGate;
          return { child: 'A' };
        }, { timeoutMs: 30_000 }),
        'neutral.childLarge': async (ctx) => {
          childLargeRunId = ctx.runId;
          return ctx.step('large', async () => ({ blob: largePayload }), { timeoutMs: 30_000 });
        },
        'neutral.childArray': async (ctx) => {
          childArrayRunId = ctx.runId;
          return ctx.step('array', async () => arrayPayload, { timeoutMs: 30_000 });
        },
        'neutral.busyParent': async (ctx) => {
          const slowA = await ctx.child<Record<string, never>, { readonly child: string }>(
            'neutral.childA',
            {},
            { key: 'a' },
          );
          const large = await ctx.child<Record<string, never>, { readonly blob: string }>(
            'neutral.childLarge',
            {},
            { key: 'large' },
          );
          const arr = await ctx.child<Record<string, never>, readonly unknown[]>(
            'neutral.childArray',
            {},
            { key: 'array' },
          );
          return {
            a: slowA.child,
            largeLength: large.blob.length,
            arr,
          };
        },
      },
    });
    const client = createRivetWorkflowRuntime(engine.connection);
    const rawLease = acquireRivetClient(engine.connection);
    const rawClient = rawLease.client;
    const runProbe = async (contract: string, runId: string): Promise<'Succeeded' | 'missing'> => {
      try {
        const obs = await client.observeRun(contract, runId, new Date(0).toISOString());
        return obs.phase === 'Succeeded' ? 'Succeeded' : 'missing';
      } catch {
        return 'missing';
      }
    };

    try {
      const handle = await client.start<
        Record<string, never>,
        { readonly a: string; readonly largeLength: number; readonly arr: readonly unknown[] }
      >('neutral.busyParent', {});

      // Start child B with parentRef pointing at the busy parent; it finishes immediately while
      // slow child A keeps the parent busy.
      const unsettledChildBId = 'child-b-unsettled';
      await rawClient.applicationWorkflowRun
        .getOrCreate(boundRivetActorKey(['neutral.childB', unsettledChildBId]))
        .startRun({
          contract: 'neutral.childB',
          runId: unsettledChildBId,
          input: {},
          retainUntilMs: Date.now() + rivetDefaultReplayFloorMs,
          parentRef: { contract: 'neutral.busyParent', runId: handle.id, childKey: 'b' },
        });
      await waitUntil(async () => childBRunId === unsettledChildBId && childBFinishedAt > 0, 20_000);

      // Hold past rivetSettledChildDestroyGraceMs (1s) while parent is still blocked on slow child A:
      // child B MUST remain alive and observable until settled!
      await new Promise((resolve) => setTimeout(resolve, rivetSettledChildDestroyGraceMs + 1_500));
      expect(await runProbe('neutral.childB', childBRunId)).toBe('Succeeded');

      // Now release slow child A, observe child B cleanly, and settle child B via ackParentSettled.
      releaseSlowChildA?.();
      expect(await runProbe('neutral.childB', childBRunId)).toBe('Succeeded');
      expect(
        await rawClient.applicationWorkflowRun
          .get(boundRivetActorKey(['neutral.childB', childBRunId]))
          .ackParentSettled(),
      ).toMatchObject({ acknowledged: true });

      const result = await handle.result({ timeoutMs: 60_000 });
      expect(result).toEqual({
        a: 'A',
        largeLength: largePayload.length,
        arr: arrayPayload,
      });

      // All settled child actors (B, >64 KiB, and array output children) destroy promptly via alarm.
      await waitUntil(async () => (await runProbe('neutral.childB', childBRunId)) === 'missing', 15_000);
      await waitUntil(async () => (await runProbe('neutral.childLarge', childLargeRunId)) === 'missing', 15_000);
      await waitUntil(async () => (await runProbe('neutral.childArray', childArrayRunId)) === 'missing', 15_000);

      // Standalone parent run remains intact (never destroyed by ackParentSettled).
      const parentObs = await client.observeRun('neutral.busyParent', handle.id, new Date(0).toISOString());
      expect(parentObs.phase).toBe('Succeeded');
      expect(
        await rawClient.applicationWorkflowRun
          .get(boundRivetActorKey(['neutral.busyParent', handle.id]))
          .ackParentSettled(),
      ).toEqual({ acknowledged: false, reason: 'not-child' });
    } finally {
      releaseSlowChildA?.();
      await rawLease.release();
      await client.close();
      await worker.stop();
      await engine.stop();
    }
  }, 120_000);

  it('reuses settled parent outcomes for repeated explicit child keys after disposal grace (>64 KiB blob, array, and failed) without re-running the child actor', async () => {
    const engine = await startLocalRivetEngine({ pool: 'workflows' });
    const largePayload = 'd'.repeat(80 * 1_024);
    let seqExecutions = 0;
    let seqChildRunId = '';
    let arrExecutions = 0;
    let arrChildRunId = '';
    let failExecutions = 0;
    let failChildRunId = '';

    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      hostId: 'wf-explicit-key-dedup',
      sleepTimeoutMs: 1_000,
      workflows: {
        'neutral.dedupSeqChild': async (ctx) => {
          seqChildRunId = ctx.runId;
          return ctx.step('run-once', async () => {
            seqExecutions += 1;
            return { seq: seqExecutions, blob: largePayload };
          }, { timeoutMs: 30_000 });
        },
        'neutral.dedupArrChild': async (ctx) => {
          arrChildRunId = ctx.runId;
          return ctx.step('run-once', async () => {
            arrExecutions += 1;
            return [arrExecutions, 2, 3];
          }, { timeoutMs: 30_000 });
        },
        'neutral.dedupFailChild': async (ctx) => {
          failChildRunId = ctx.runId;
          return ctx.step('run-once', async () => {
            failExecutions += 1;
            throw new Error(`child-boom-${failExecutions}`);
          }, { timeoutMs: 30_000, retries: 0 });
        },
        'neutral.dedupSeqParent': async (ctx) => {
          const first = await ctx.child<Record<string, never>, { readonly seq: number; readonly blob: string }>(
            'neutral.dedupSeqChild',
            {},
            { key: 'dedup-key' },
          );
          // Sleep well past the 1s settled-child disposal grace period so the child actor is destroyed.
          await ctx.sleep('past-disposal-grace', rivetSettledChildDestroyGraceMs + 2_000);
          const second = await ctx.child<Record<string, never>, { readonly seq: number; readonly blob: string }>(
            'neutral.dedupSeqChild',
            {},
            { key: 'dedup-key' },
          );
          const arrFirst = await ctx.child<Record<string, never>, readonly number[]>(
            'neutral.dedupArrChild',
            {},
            { key: 'arr-key' },
          );
          await ctx.sleep('past-arr-grace', rivetSettledChildDestroyGraceMs + 2_000);
          const arrSecond = await ctx.child<Record<string, never>, readonly number[]>(
            'neutral.dedupArrChild',
            {},
            { key: 'arr-key' },
          );
          let err1 = '';
          let err2 = '';
          try {
            await ctx.child('neutral.dedupFailChild', {}, { key: 'fail-key' });
          } catch (cause) {
            err1 = cause instanceof Error ? cause.message : String(cause);
          }
          await ctx.sleep('past-fail-grace', rivetSettledChildDestroyGraceMs + 2_000);
          try {
            await ctx.child('neutral.dedupFailChild', {}, { key: 'fail-key' });
          } catch (cause) {
            err2 = cause instanceof Error ? cause.message : String(cause);
          }
          return {
            firstSeq: first.seq,
            secondSeq: second.seq,
            firstLen: first.blob.length,
            secondLen: second.blob.length,
            arrFirst,
            arrSecond,
            err1,
            err2,
          };
        },
      },
    });
    const client = createRivetWorkflowRuntime(engine.connection);
    const runProbe = async (contract: string, runId: string): Promise<'Succeeded' | 'Failed' | 'missing'> => {
      try {
        const obs = await client.observeRun(contract, runId, new Date(0).toISOString());
        return obs.phase === 'Succeeded' ? 'Succeeded' : obs.phase === 'Failed' ? 'Failed' : 'missing';
      } catch {
        return 'missing';
      }
    };

    try {
      const seqHandle = await client.start<
        Record<string, never>,
        {
          readonly firstSeq: number;
          readonly secondSeq: number;
          readonly firstLen: number;
          readonly secondLen: number;
          readonly arrFirst: readonly number[];
          readonly arrSecond: readonly number[];
          readonly err1: string;
          readonly err2: string;
        }
      >('neutral.dedupSeqParent', {});
      const seqResult = await seqHandle.result({ timeoutMs: 60_000 });
      expect(seqResult.firstSeq).toBe(1);
      expect(seqResult.secondSeq).toBe(1);
      expect(seqResult.firstLen).toBe(largePayload.length);
      expect(seqResult.secondLen).toBe(largePayload.length);
      expect(seqResult.arrFirst).toEqual([1, 2, 3]);
      expect(seqResult.arrSecond).toEqual([1, 2, 3]);
      expect(seqResult.err1).toContain('child-boom-1');
      expect(seqResult.err2).toBe(seqResult.err1);
      expect(seqExecutions).toBe(1);
      expect(arrExecutions).toBe(1);
      expect(failExecutions).toBe(1);
      await waitUntil(async () => (await runProbe('neutral.dedupSeqChild', seqChildRunId)) === 'missing', 15_000);
      await waitUntil(async () => (await runProbe('neutral.dedupArrChild', arrChildRunId)) === 'missing', 15_000);
      await waitUntil(async () => (await runProbe('neutral.dedupFailChild', failChildRunId)) === 'missing', 15_000);
    } finally {
      await client.close();
      await worker.stop();
      await engine.stop();
    }
  }, 120_000);

  it('tracks archimancy_wf_settled_child_outcomes across sibling rows and reclaims them when the parent completes', async () => {
    const sqlite = await openInMemorySqlite();
    try {
      const db = createRawAccess(sqlite);
      const txDb = createTxDb(db);
      const actorDef = applicationWorkflowRunActor(createCallbacks());
      await getMigrate(actorDef)(txDb);
      await getMigrate(actorDef)(txDb);

      await db.execute(
        `INSERT INTO archimancy_wf_meta (
          id, contract, run_id, workflow_revision, phase, input_json, metadata_json,
          result_json, admitted_at, finished_at, is_child
        ) VALUES (1, 'neutral.parent.v1', 'p-1', 'v1', 'Succeeded', '{}', '{}', '{"ok":true}', ?, ?, 0)`,
        new Date(0).toISOString(),
        new Date(0).toISOString(),
      );
      await db.execute(
        `INSERT INTO archimancy_wf_children (child_key, contract, run_id, created_at)
         VALUES ('c#1:k', 'neutral.c', 'shared-1', '2026-01-01T00:00:00.000Z'),
                ('c#2:k', 'neutral.c', 'shared-1', '2026-01-01T00:00:00.000Z')`,
      );
      await db.execute("INSERT INTO archimancy_wf_children_settled (child_key) VALUES ('c#1:k')");
      await db.execute(
        `INSERT INTO archimancy_wf_settled_child_outcomes (child_run_id, outcome_json, settled_at)
         VALUES ('shared-1', '{"kind":"succeeded","resultJson":"{\\"ok\\":true}"}', 1000)`,
      );

      // While sibling c#2:k is unsettled, unsettled count is 1 (suppresses early ackChildSettled).
      const before = await db.execute(
        `SELECT count(*) AS n
           FROM archimancy_wf_children c
           LEFT JOIN archimancy_wf_children_settled s ON s.child_key = c.child_key
          WHERE c.run_id = 'shared-1' AND s.child_key IS NULL`,
      );
      expect(Number(before[0]?.n)).toBe(1);

      await db.execute("INSERT INTO archimancy_wf_children_settled (child_key) VALUES ('c#2:k')");
      const after = await db.execute(
        `SELECT count(*) AS n
           FROM archimancy_wf_children c
           LEFT JOIN archimancy_wf_children_settled s ON s.child_key = c.child_key
          WHERE c.run_id = 'shared-1' AND s.child_key IS NULL`,
      );
      expect(Number(after[0]?.n)).toBe(0);

      // Parent completion reclaims archimancy_wf_settled_child_outcomes along with the other execution tables.
      await reclaimTerminalWorkflowExecutionTables(db);
      expect(Number((await db.execute('SELECT count(*) AS n FROM archimancy_wf_settled_child_outcomes'))[0]?.n)).toBe(0);
    } finally {
      sqlite.close();
    }
  });

  it('classifies action_not_found and actor-closing/database-closed errors narrowly', () => {
    expect(isRivetActionNotFoundError({ group: 'action', code: 'action_not_found', message: 'Action ackParentSettled not found' })).toBe(true);
    expect(isRivetActionNotFoundError({ code: 'action_not_found' })).toBe(true);
    expect(isRivetActionNotFoundError({ group: 'actor', code: 'not_found' })).toBe(false);
    expect(isRivetActionNotFoundError({ group: 'runner', code: 'action_not_found' })).toBe(false);
    expect(isRivetActionNotFoundError(new Error('network timeout'))).toBe(false);

    expect(isRivetActorClosingError({ group: 'actor', code: 'stopping' })).toBe(true);
    expect(isRivetActorClosingError({ group: 'actor', code: 'destroying' })).toBe(true);
    expect(isRivetActorClosingError({ group: 'actor', code: 'destroyed_timeout' })).toBe(true);
    expect(isRivetActorClosingError(new Error('Database is closed. This usually means a background timer...'))).toBe(true);
    expect(isRivetActorClosingError(new Error('Actor stopping: Cannot accept new connections'))).toBe(true);
    expect(isRivetActorClosingError({ group: 'pool', code: 'stopping' })).toBe(false);
    expect(isRivetActorClosingError(new Error('SQLITE_CONSTRAINT'))).toBe(false);
    expect(isRivetActorNotFoundError({ group: 'action', code: 'action_not_found' })).toBe(false);
  });

  it('cancels superseded compactCompletedRun alarms on ackParentSettled and before destroy, and handles closed DB cleanly', async () => {
    const sqlite = await openInMemorySqlite();
    try {
      const db = createRawAccess(sqlite);
      const txDb = createTxDb(db);
      const actorDef = applicationWorkflowRunActor(createCallbacks(), {
        completedRunRetentionMs: 60 * 60 * 1_000,
      });
      await getMigrate(actorDef)(txDb);

      const finishedAt = new Date(Date.now() - 5_000).toISOString();
      await db.execute(
        `INSERT INTO archimancy_wf_meta (
          id, contract, run_id, workflow_revision, phase, input_json, metadata_json,
          result_json, admitted_at, finished_at, is_child, retain_until
        ) VALUES (1, 'neutral.child.v1', 'c-1', 'v1', 'Succeeded', '{"x":1}', '{}', '{"ok":true}', ?, ?, 1, ?)`,
        finishedAt,
        finishedAt,
        Date.now() + rivetDefaultReplayFloorMs,
      );

      let nextId = 1;
      const alarms: { id: string; action: string; runAt: number }[] = [
        { id: 'stale-1h', action: 'compactCompletedRun', runAt: Date.now() + 60 * 60 * 1_000 },
        { id: 'dup-1h', action: 'compactCompletedRun', runAt: Date.now() + 60 * 60 * 1_000 + 500 },
      ];
      const cancelledIds: string[] = [];
      let destroyCalls = 0;
      const schedule = {
        list: async () => [...alarms],
        at: async (runAt: number, action: string) => {
          const id = `alarm-${nextId}`;
          nextId += 1;
          alarms.push({ id, action, runAt });
          return id;
        },
        cancel: async (id: string) => {
          cancelledIds.push(id);
          const idx = alarms.findIndex((entry) => entry.id === id);
          if (idx >= 0) alarms.splice(idx, 1);
          return idx >= 0;
        },
      };
      const vars: Record<string, unknown> = { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 };
      const ctx = {
        actorId: 'actor-child-1',
        db: txDb,
        vars,
        schedule,
        destroy: () => {
          destroyCalls += 1;
        },
      };

      const ackParentSettled = getAction(actorDef, 'ackParentSettled');
      const compactCompletedRun = getAction(actorDef, 'compactCompletedRun');

      const ackResult = await ackParentSettled(ctx);
      expect(ackResult).toEqual({ acknowledged: true, scheduled: true });
      // Superseded 1h alarms were cancelled, leaving strictly 1 alarm at settledAt + grace.
      expect(cancelledIds).toEqual(expect.arrayContaining(['stale-1h', 'dup-1h']));
      expect(alarms).toHaveLength(1);
      expect(alarms[0]?.action).toBe('compactCompletedRun');

      // Advance past grace window by backdating parent_settled_at, then add a stray duplicate alarm.
      await db.execute('UPDATE archimancy_wf_meta SET parent_settled_at = ?, retain_until = ? WHERE id = 1', Date.now() - 10_000, Date.now() - 10_000);
      alarms.push({ id: 'stray-dup', action: 'compactCompletedRun', runAt: Date.now() + 30_000 });

      const compacted = await compactCompletedRun(ctx);
      expect(compacted).toMatchObject({ compacted: false });
      // All remaining compactCompletedRun alarms cancelled BEFORE destroy().
      expect(alarms).toHaveLength(0);
      expect(destroyCalls).toBe(1);

      // Simulated closing/closed DB errors BEFORE commit return acknowledged: false so caller retries.
      const closedCtx = {
        actorId: 'actor-closed-1',
        db: {
          execute: async () => {
            throw new Error('Database is closed. Actor shutting down.');
          },
          transaction: async () => {
            throw new Error('Database is closed. Actor shutting down.');
          },
        },
        vars: { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 },
        schedule,
      };
      await expect(compactCompletedRun(closedCtx)).resolves.toEqual({ compacted: false });
      await expect(ackParentSettled(closedCtx)).resolves.toEqual({ acknowledged: false, scheduled: false });

      // Destroying actor skips ackParentSettled without reporting acknowledged: true.
      await expect(ackParentSettled({
        ...closedCtx,
        vars: { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1, destroying: true },
      })).resolves.toEqual({ acknowledged: false, scheduled: false });

      // Closing error AFTER SQLite write commits (during scheduleTerminalCompaction) still returns acknowledged: true.
      await db.execute(
        `INSERT OR REPLACE INTO archimancy_wf_meta (
          id, contract, run_id, workflow_revision, phase, input_json, metadata_json,
          result_json, admitted_at, finished_at, is_child, retain_until
        ) VALUES (1, 'neutral.child.v1', 'c-post-commit', 'v1', 'Succeeded', '{}', '{}', '{"ok":true}', ?, ?, 1, ?)`,
        finishedAt,
        finishedAt,
        Date.now() + rivetDefaultReplayFloorMs,
      );
      await expect(ackParentSettled({
        actorId: 'actor-post-commit',
        db: txDb,
        vars: { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 },
        schedule: {
          list: async () => {
            throw new Error('Actor stopping: cannot list alarms');
          },
          at: async () => {
            throw new Error('Actor stopping: cannot arm alarm');
          },
        },
      })).resolves.toEqual({ acknowledged: true, scheduled: false });
    } finally {
      sqlite.close();
    }
  });

  it('compactCompletedRun never cancels alarms when already aborting and re-arms a retry if abort fires mid-cancel', async () => {
    const sqlite = await openInMemorySqlite();
    try {
      const db = createRawAccess(sqlite);
      const txDb = createTxDb(db);
      const actorDef = applicationWorkflowRunActor(createCallbacks(), {
        completedRunRetentionMs: 60_000,
        workflowRetentionMs: 60_000,
      });
      await getMigrate(actorDef)(txDb);

      const oldMs = Date.now() - 120_000;
      await db.execute(
        `INSERT INTO archimancy_wf_meta (
          id, contract, run_id, workflow_revision, phase, input_json, metadata_json,
          result_json, admitted_at, finished_at, is_child, retain_until
        ) VALUES (1, 'neutral.abort.v1', 'ab-1', 'v1', 'Succeeded', '{}', '{}', '{"ok":true}', ?, ?, 0, ?)`,
        new Date(oldMs).toISOString(),
        new Date(oldMs).toISOString(),
        oldMs + 60_000,
      );

      const compactCompletedRun = getAction(actorDef, 'compactCompletedRun');
      const alarms: { id: string; action: string; runAt: number }[] = [
        { id: 'keep-me', action: 'compactCompletedRun', runAt: Date.now() - 500 },
      ];
      let nextId = 1;
      const destroy = vi.fn();

      // 1. Pre-aborted signal leaves existing alarm untouched and never calls destroy.
      const preAborted = new AbortController();
      preAborted.abort();
      await expect(compactCompletedRun({
        actorId: 'actor-abort-1',
        db: txDb,
        vars: { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 },
        abortSignal: preAborted.signal,
        schedule: {
          list: async () => [...alarms],
          at: async (runAt: number, action: string) => {
            const id = `r-${nextId}`;
            nextId += 1;
            alarms.push({ id, action, runAt });
            return id;
          },
          cancel: async (id: string) => {
            const idx = alarms.findIndex((entry) => entry.id === id);
            if (idx >= 0) alarms.splice(idx, 1);
            return idx >= 0;
          },
        },
        destroy,
      })).resolves.toEqual({ compacted: false });
      expect(alarms).toHaveLength(1);
      expect(alarms[0]?.id).toBe('keep-me');
      expect(destroy).not.toHaveBeenCalled();

      // 2. Abort firing during cancelCompactCompletedRunAlarms re-arms a retry alarm so the run is never alarm-less.
      const midCancelAbort = new AbortController();
      await expect(compactCompletedRun({
        actorId: 'actor-abort-2',
        db: txDb,
        vars: { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 },
        abortSignal: midCancelAbort.signal,
        schedule: {
          list: async () => [...alarms],
          at: async (runAt: number, action: string) => {
            const id = `retry-${nextId}`;
            nextId += 1;
            alarms.push({ id, action, runAt });
            return id;
          },
          cancel: async (id: string) => {
            const idx = alarms.findIndex((entry) => entry.id === id);
            if (idx >= 0) alarms.splice(idx, 1);
            midCancelAbort.abort();
            return idx >= 0;
          },
        },
        destroy,
      })).resolves.toEqual({ compacted: false });
      expect(alarms.some((entry) => entry.action === 'compactCompletedRun')).toBe(true);
      expect(destroy).not.toHaveBeenCalled();
    } finally {
      sqlite.close();
    }
  });

  it('guards deferred expireIdempotency destroy against concurrent resolveOrAdmit and keeps a durable safety alarm across onSleep', async () => {
    vi.useFakeTimers();
    const sqlite = await openInMemorySqlite();
    try {
      const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
      vi.setSystemTime(baseMs);
      const db = createRawAccess(sqlite);
      const txDb = createTxDb(db);
      const idemDef = createApplicationWorkflowIdempotencyActor({ destroyExpired: true });
      await getMigrate(idemDef)(txDb);

      await db.execute(
        'INSERT INTO archimancy_wf_idempotency (id, run_id, admitted_at, expires_at) VALUES (1, ?, ?, ?)',
        'run-old',
        new Date(baseMs - 10_000).toISOString(),
        baseMs - 1_000,
      );

      const alarms: { id: string; action: string; runAt: number }[] = [];
      let nextId = 1;
      const schedule = {
        list: async () => [...alarms],
        at: async (runAt: number, action: string) => {
          const id = `idem-${nextId}`;
          nextId += 1;
          alarms.push({ id, action, runAt });
          return id;
        },
        cancel: async (id: string) => {
          const idx = alarms.findIndex((entry) => entry.id === id);
          if (idx >= 0) alarms.splice(idx, 1);
          return idx >= 0;
        },
      };
      const vars: Record<string, unknown> = {};
      const destroy = vi.fn();
      const config = isRecord(idemDef) ? Reflect.get(idemDef, 'config') : undefined;
      const onSleep = isRecord(config) ? Reflect.get(config, 'onSleep') : undefined;
      const onWake = isRecord(config) ? Reflect.get(config, 'onWake') : undefined;
      if (typeof onSleep !== 'function' || typeof onWake !== 'function') {
        throw new Error('Missing lifecycle hooks on idempotency actor.');
      }

      const expireIdempotency = getAction(idemDef, 'expireIdempotency');
      const resolveOrAdmit = getAction(idemDef, 'resolveOrAdmit');

      const expired = await expireIdempotency({
        actorId: 'idem-race-1',
        db: txDb,
        vars,
        schedule,
        scheduledFire: { action: 'expireIdempotency' },
        destroy,
      });
      expect(expired).toEqual({ destroyed: true });
      // Durable 60s safety-net alarm is armed BEFORE the 25ms deferred timer.
      expect(alarms).toHaveLength(1);
      expect(alarms[0]?.runAt).toBe(baseMs + rivetDestroyRetryDelayMs);

      // Concurrent resolveOrAdmit during the 25ms deferred window is rejected instead of being wiped.
      await expect(resolveOrAdmit(
        { actorId: 'idem-race-1', db: txDb, vars, schedule },
        { candidateRunId: 'run-new', replayWindowSeconds: 60 },
      )).rejects.toThrow(/being destroyed/iu);

      // onSleep cancels the 25ms deferred timer, clears destroyingActors, and preserves the 60s safety alarm.
      // typecast: invokes inspected Rivet actor onSleep hook directly in unit test.
      await (onSleep as (c: Record<string, unknown>) => Promise<void>)({ actorId: 'idem-race-1', vars });
      await vi.advanceTimersByTimeAsync(100);
      expect(destroy).not.toHaveBeenCalled();
      expect(alarms).toHaveLength(1);

      // Next wake clears destroying state and allows resolveOrAdmit again cleanly.
      const wakePending: Promise<unknown>[] = [];
      // typecast: invokes inspected Rivet actor onWake hook directly in unit test.
      await (onWake as (c: Record<string, unknown>) => Promise<void>)({
        actorId: 'idem-race-1',
        db: txDb,
        vars,
        schedule,
        keepAwake: (p: Promise<unknown>) => {
          wakePending.push(p);
        },
      });
      await Promise.all(wakePending);
      const readmitted = await resolveOrAdmit(
        { actorId: 'idem-race-1', db: txDb, vars, schedule },
        { candidateRunId: 'run-after-wake', replayWindowSeconds: 60 },
      );
      expect(readmitted).toMatchObject({ runId: 'run-after-wake', replayed: false });
    } finally {
      vi.useRealTimers();
      sqlite.close();
    }
  });

  it('keeps a durable 60s safety-net alarm on compactCompletedRun deferred destroy if onSleep interrupts the 25ms window', async () => {
    vi.useFakeTimers();
    const sqlite = await openInMemorySqlite();
    try {
      const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
      vi.setSystemTime(baseMs);
      const db = createRawAccess(sqlite);
      const txDb = createTxDb(db);
      const actorDef = applicationWorkflowRunActor(createCallbacks(), {
        completedRunRetentionMs: 60_000,
        workflowRetentionMs: 60_000,
      });
      await getMigrate(actorDef)(txDb);

      const oldMs = baseMs - 120_000;
      await db.execute(
        `INSERT INTO archimancy_wf_meta (
          id, contract, run_id, workflow_revision, phase, input_json, metadata_json,
          result_json, admitted_at, finished_at, is_child, retain_until
        ) VALUES (1, 'neutral.safety.v1', 'safe-1', 'v1', 'Succeeded', '{}', '{}', '{"ok":true}', ?, ?, 0, ?)`,
        new Date(oldMs).toISOString(),
        new Date(oldMs).toISOString(),
        oldMs + 60_000,
      );

      const alarms: { id: string; action: string; runAt: number }[] = [
        { id: 'firing-now', action: 'compactCompletedRun', runAt: baseMs - 100 },
        { id: 'stale-far', action: 'compactCompletedRun', runAt: baseMs + 24 * 60 * 60 * 1_000 },
      ];
      let nextId = 1;
      const schedule = {
        list: async () => [...alarms],
        at: async (runAt: number, action: string) => {
          const id = `safety-${nextId}`;
          nextId += 1;
          alarms.push({ id, action, runAt });
          return id;
        },
        cancel: async (id: string) => {
          const idx = alarms.findIndex((entry) => entry.id === id);
          if (idx >= 0) alarms.splice(idx, 1);
          return idx >= 0;
        },
      };
      const vars: Record<string, unknown> = { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 };
      const destroy = vi.fn();
      const compactCompletedRun = getAction(actorDef, 'compactCompletedRun');
      const config = isRecord(actorDef) ? Reflect.get(actorDef, 'config') : undefined;
      const onSleep = isRecord(config) ? Reflect.get(config, 'onSleep') : undefined;
      const onWake = isRecord(config) ? Reflect.get(config, 'onWake') : undefined;
      if (typeof onSleep !== 'function' || typeof onWake !== 'function') {
        throw new Error('Missing lifecycle hooks on workflow run actor.');
      }

      const res = await compactCompletedRun({
        actorId: 'actor-safety-1',
        db: txDb,
        vars,
        schedule,
        scheduledFire: { action: 'compactCompletedRun' },
        destroy,
      });
      expect(res).toEqual({ compacted: false });
      expect(destroy).not.toHaveBeenCalled();
      // Stale far alarm cancelled, durable 60s safety-net alarm armed (plus currently firing alarm left untouched).
      expect(alarms.some((entry) => entry.id === 'stale-far')).toBe(false);
      expect(alarms.some((entry) => entry.runAt === baseMs + rivetDestroyRetryDelayMs)).toBe(true);

      // onSleep cancels the 25ms deferred destroy timer; the 60s safety-net alarm remains armed.
      // typecast: invokes inspected Rivet actor onSleep hook directly in unit test.
      await (onSleep as (c: Record<string, unknown>) => Promise<void>)({ actorId: 'actor-safety-1', vars });
      await vi.advanceTimersByTimeAsync(100);
      expect(destroy).not.toHaveBeenCalled();
      expect(alarms.some((entry) => entry.runAt === baseMs + rivetDestroyRetryDelayMs)).toBe(true);

      // Next wake clears destroying cleanly.
      const wakePending: Promise<unknown>[] = [];
      // typecast: invokes inspected Rivet actor onWake hook directly in unit test.
      await (onWake as (c: Record<string, unknown>) => Promise<void>)({
        actorId: 'actor-safety-1',
        db: txDb,
        vars,
        schedule,
        queue: { send: async () => undefined },
        keepAwake: (p: Promise<unknown>) => {
          wakePending.push(p);
        },
      });
      await Promise.all(wakePending);
      expect(vars.destroying).toBe(false);
    } finally {
      vi.useRealTimers();
      sqlite.close();
    }
  });

  it('onWake skips reclaim/VACUUM/compaction for already-settled terminal children and only keeps a single alarm', async () => {
    const sqlite = await openInMemorySqlite();
    try {
      const db = createRawAccess(sqlite);
      const txDb = createTxDb(db);
      const executedSql: string[] = [];
      const trackingDb = {
        execute: async <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, ...args: unknown[]) => {
          executedSql.push(sql);
          return db.execute<T>(sql, ...args);
        },
        transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(trackingDb),
      };
      const actorDef = applicationWorkflowRunActor(createCallbacks(), {
        completedRunRetentionMs: 60 * 60 * 1_000,
      });
      await getMigrate(actorDef)(txDb);

      const past = Date.now() - 10_000;
      await db.execute(
        `INSERT INTO archimancy_wf_meta (
          id, contract, run_id, workflow_revision, phase, input_json, metadata_json,
          result_json, admitted_at, finished_at, is_child, parent_settled_at, retain_until
        ) VALUES (1, 'neutral.child.v1', 'c-settled', 'v1', 'Succeeded', '{}', '{}', '{"ok":true}', ?, ?, 1, ?, ?)`,
        new Date(past).toISOString(),
        new Date(past).toISOString(),
        past,
        past,
      );

      const config = isRecord(actorDef) ? Reflect.get(actorDef, 'config') : undefined;
      const onWake = isRecord(config) ? Reflect.get(config, 'onWake') : undefined;
      if (typeof onWake !== 'function') throw new Error('Missing onWake hook');

      const pendingPromises: Promise<unknown>[] = [];
      const alarms: { id: string; action: string; runAt: number }[] = [
        { id: 'stale-1h', action: 'compactCompletedRun', runAt: Date.now() + 60 * 60 * 1_000 },
      ];
      let nextId = 1;
      const schedule = {
        list: async () => [...alarms],
        at: async (runAt: number, action: string) => {
          const id = `alarm-${nextId}`;
          nextId += 1;
          alarms.push({ id, action, runAt });
          return id;
        },
        cancel: async (id: string) => {
          const idx = alarms.findIndex((entry) => entry.id === id);
          if (idx >= 0) alarms.splice(idx, 1);
          return idx >= 0;
        },
      };

      // typecast: invokes inspected Rivet actor onWake hook directly in unit test.
      await (onWake as (c: Record<string, unknown>) => Promise<void>)({
        actorId: 'actor-settled-wake',
        db: trackingDb,
        vars: { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 },
        schedule,
        queue: { send: async () => undefined },
        keepAwake: (promise: Promise<unknown>) => {
          pendingPromises.push(promise);
        },
      });
      await Promise.all(pendingPromises);

      expect(executedSql.some((sql) => /\bVACUUM\b/iu.test(sql))).toBe(false);
      expect(executedSql.some((sql) => /\bDELETE FROM archimancy_wf_/iu.test(sql))).toBe(false);
      expect(alarms).toHaveLength(1);
    } finally {
      sqlite.close();
    }
  });

  it('skips DELETE, UPDATE, and VACUUM for historical (parentSettledAt unset) terminal runs already past destroyAtMs', async () => {
    const sqlite = await openInMemorySqlite();
    try {
      const db = createRawAccess(sqlite);
      const txDb = createTxDb(db);
      const executedSql: string[] = [];
      const trackingDb = {
        execute: async <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, ...args: unknown[]) => {
          executedSql.push(sql);
          return db.execute<T>(sql, ...args);
        },
        transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn(trackingDb),
      };
      const actorDef = applicationWorkflowRunActor(createCallbacks(), {
        completedRunRetentionMs: 60_000,
        workflowRetentionMs: 60_000,
      });
      await getMigrate(actorDef)(txDb);

      const oldMs = Date.now() - 120_000;
      await db.execute(
        `INSERT INTO archimancy_wf_meta (
          id, contract, run_id, workflow_revision, phase, input_json, metadata_json,
          result_json, admitted_at, finished_at, is_child, retain_until
        ) VALUES (1, 'neutral.hist.v1', 'h-1', 'v1', 'Succeeded', '{"big":true}', '{}', '{"ok":true}', ?, ?, 0, ?)`,
        new Date(oldMs).toISOString(),
        new Date(oldMs).toISOString(),
        oldMs + 60_000,
      );
      await db.execute(
        `INSERT INTO archimancy_wf_children (child_key, contract, run_id, cancel_dispatched, created_at)
         VALUES ('c1', 'neutral.c', 'cr1', 1, ?)`,
        new Date(oldMs).toISOString(),
      );
      await db.execute(
        `INSERT INTO archimancy_wf_step_blobs (blob_key, value_json, created_at)
         VALUES ('blob-1', '{"large":"payload"}', ?)`,
        new Date(oldMs).toISOString(),
      );

      let destroyCalls = 0;
      const alarms: { id: string; action: string; runAt: number }[] = [
        { id: 'hist-1', action: 'compactCompletedRun', runAt: Date.now() - 1_000 },
      ];
      const schedule = {
        list: async () => [...alarms],
        at: async (runAt: number, action: string) => {
          alarms.push({ id: `a-${alarms.length}`, action, runAt });
          return `a-${alarms.length}`;
        },
        cancel: async (id: string) => {
          const idx = alarms.findIndex((entry) => entry.id === id);
          if (idx >= 0) alarms.splice(idx, 1);
          return idx >= 0;
        },
      };

      const compactCompletedRun = getAction(actorDef, 'compactCompletedRun');
      const result = await compactCompletedRun({
        actorId: 'actor-hist-1',
        db: trackingDb,
        vars: { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 },
        schedule,
        destroy: () => {
          destroyCalls += 1;
        },
      });
      expect(result).toEqual({ compacted: false });
      expect(destroyCalls).toBe(1);
      expect(alarms).toHaveLength(0);
      expect(executedSql.some((sql) => /\bVACUUM\b/iu.test(sql))).toBe(false);
      expect(executedSql.some((sql) => /\bDELETE\b/iu.test(sql))).toBe(false);
      expect(executedSql.some((sql) => /\bUPDATE\b/iu.test(sql))).toBe(false);
    } finally {
      sqlite.close();
    }
  });

  it('destroys settled child and expired idempotency actors via real LocalRivetEngine scheduled alarms with zero teardown errors', async () => {
    const captured: string[] = [];
    const origError = console.error;
    const origWarn = console.warn;
    const origStdoutWrite = process.stdout.write.bind(process.stdout);
    const origStderrWrite = process.stderr.write.bind(process.stderr);
    const record = (text: string) => {
      captured.push(text);
    };
    console.error = (...args: unknown[]) => {
      record(args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(' '));
      origError(...args);
    };
    console.warn = (...args: unknown[]) => {
      record(args.map((arg) => (arg instanceof Error ? arg.message : String(arg))).join(' '));
      origWarn(...args);
    };
    // typecast: wraps stdout.write to capture RivetKit and engine log output during the test.
    process.stdout.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      record(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      // typecast: forwards Node Writable.write overload arguments unchanged.
      return (origStdoutWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof process.stdout.write;
    // typecast: wraps stderr.write to capture RivetKit and engine log output during the test.
    process.stderr.write = ((chunk: string | Uint8Array, ...rest: unknown[]) => {
      record(typeof chunk === 'string' ? chunk : Buffer.from(chunk).toString('utf8'));
      // typecast: forwards Node Writable.write overload arguments unchanged.
      return (origStderrWrite as (...args: unknown[]) => boolean)(chunk, ...rest);
    }) as typeof process.stderr.write;

    const engine = await startLocalRivetEngine({ pool: 'workflows' });
    let childRunId = '';
    const worker = await startRivetWorkflowWorker({
      ...engine.connection,
      hostId: 'deferred-destroy-worker',
      sleepTimeoutMs: 5_000,
      completedRunRetentionMs: 60_000,
      destroyExpiredIdempotencyActors: true,
      workflows: {
        'neutral.deferredChild': async (ctx) => {
          childRunId = ctx.runId;
          return { ok: true };
        },
        'neutral.deferredParent': async (ctx) => {
          const out = await ctx.child<Record<string, never>, { readonly ok: boolean }>('neutral.deferredChild', {});
          return { childOk: out.ok };
        },
      },
    });
    const client = createRivetWorkflowRuntime(engine.connection);
    const rawLease = acquireRivetClient(engine.connection);
    const rivetClient = rawLease.client;
    try {
      const parentHandle = await client.start<Record<string, never>, { readonly childOk: boolean }>('neutral.deferredParent', {});
      const parentResult = await parentHandle.result({ timeoutMs: 30_000 });
      expect(parentResult).toEqual({ childOk: true });

      const parentObs = await rivetClient.applicationWorkflowRun
        .get(boundRivetActorKey(['neutral.deferredParent', parentHandle.id]))
        .observe();
      expect(parentObs?.phase).toBe('Succeeded');

      // Also admit an idempotency actor with a short 1s replay window so expireIdempotency fires via real alarm.
      const idemKey = boundRivetActorKey(['neutral.deferredIdem', `key-${Date.now()}`]);
      const admitted = await rivetClient.applicationWorkflowIdempotency
        .getOrCreate(idemKey)
        .resolveOrAdmit({ candidateRunId: 'run-idem-1', replayWindowSeconds: 1 });
      expect(admitted.replayed).toBe(false);

      // Wait for expireIdempotency scheduled alarm to fire and destroy the idempotency actor cleanly.
      const waitUntil = async (predicate: () => Promise<boolean>, timeoutMs: number): Promise<void> => {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
          if (await predicate()) return;
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
        throw new Error(`Timed out after ${timeoutMs}ms waiting for actor destruction.`);
      };

      await waitUntil(async () => {
        try {
          const row = await rivetClient.applicationWorkflowIdempotency.get(idemKey).lookup();
          return row === undefined;
        } catch (cause) {
          return isRivetActorNotFoundError(cause);
        }
      }, 15_000);

      // Wait past settled child destroy grace + deferred timer.
      await new Promise((resolve) => setTimeout(resolve, rivetSettledChildDestroyGraceMs + 1_500));

      // Verify child actor lookup confirms destruction.
      expect(childRunId.length).toBeGreaterThan(0);
      await waitUntil(async () => {
        try {
          await rivetClient.applicationWorkflowRun.get(boundRivetActorKey(['neutral.deferredChild', childRunId])).observe();
          return false;
        } catch (cause) {
          return isRivetActorNotFoundError(cause);
        }
      }, 10_000);

      const combinedLogs = captured.join('\n');
      expect(combinedLogs).not.toMatch(/Database is closed/iu);
      expect(combinedLogs).not.toMatch(/Actor stopping/iu);
      expect(combinedLogs).not.toMatch(/transaction_expired/iu);
      expect(combinedLogs).not.toMatch(/shutdown grace deadline/iu);
      expect(combinedLogs).not.toMatch(/scheduled event execution failed/iu);
    } finally {
      childRunId = '';
      console.error = origError;
      console.warn = origWarn;
      process.stdout.write = origStdoutWrite;
      process.stderr.write = origStderrWrite;
      await rawLease.release();
      await client.close();
      await worker.stop();
      await engine.stop();
    }
  }, 60_000);
});
