// typecast-file-boundary: deterministic in-memory SQLite harness verifies notifyChildDone outcome persistence against destroyed children.
import type { RawAccess } from 'rivetkit/db';
import { describe, expect, it, vi } from 'vitest';
vi.mock('rivetkit/workflow', async (importOriginal) => {
  const actual = await importOriginal<typeof import('rivetkit/workflow')>();
  return {
    ...actual,
    workflow: (fn: unknown) => fn,
  };
});

import {
  applicationWorkflowRunActor,
  type RivetWorkflowChildDoneAck,
  type RivetWorkflowChildDoneEvent,
  type RivetWorkflowExecutionContext,
  type RivetWorkflowObservationRecord,
} from '../src/workflow-run-actor.js';

interface SqliteStatementLike {
  all(...params: unknown[]): unknown[];
  run(...params: unknown[]): unknown;
}

interface SqliteDatabaseLike {
  exec(sql: string): void;
  prepare(sql: string): SqliteStatementLike;
  close(): void;
}

async function openInMemorySqlite(): Promise<SqliteDatabaseLike> {
  // static-import-exception: node:sqlite is loaded dynamically to match existing compaction tests.
  const sqliteModule = await import('node:sqlite');
  const DatabaseSyncCtor = Reflect.get(sqliteModule, 'DatabaseSync');
  if (typeof DatabaseSyncCtor !== 'function') {
    throw new Error('node:sqlite DatabaseSync is unavailable in this runtime.');
  }
  return new (DatabaseSyncCtor as new (path: string) => SqliteDatabaseLike)(':memory:');
}

function createRawAccess(database: SqliteDatabaseLike): Pick<RawAccess, 'execute'> & {
  transaction<T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>, _opts?: unknown): Promise<T>;
} {
  const execute: RawAccess['execute'] = async <TRow extends Record<string, unknown>>(
    sql: string,
    ...params: unknown[]
  ): Promise<TRow[]> => {
    const normalized = sql.trim().toUpperCase();
    if (normalized.startsWith('SELECT') || normalized.startsWith('PRAGMA') || /\bRETURNING\b/iu.test(sql)) {
      return database.prepare(sql).all(...params) as TRow[];
    }
    if (params.length === 0) {
      database.exec(sql);
    } else {
      database.prepare(sql).run(...params);
    }
    return [];
  };
  return {
    execute,
    transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn({ execute }),
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

describe('Rivet child outcome persistence across child actor disposal', () => {
  it('delivers already-finished child B outcome from parent SQLite after child B is destroyed while parent awaited slow child A', async () => {
    const parentSqlite = await openInMemorySqlite();
    try {
      const parentDb = createRawAccess(parentSqlite);
      const childBOutcome: RivetWorkflowObservationRecord = {
        contract: 'neutral.fast.v1',
        runId: 'child-b-run',
        workflowRevision: 'rev-1',
        phase: 'Succeeded',
        result: { answer: 42 },
        admittedAt: '2026-12-01T00:00:00.000Z',
        finishedAt: '2026-12-01T00:00:01.000Z',
      };
      const childAOutcome: RivetWorkflowObservationRecord = {
        contract: 'neutral.slow.v1',
        runId: 'child-a-run',
        workflowRevision: 'rev-1',
        phase: 'Succeeded',
        result: { slow: 'done' },
        admittedAt: '2026-12-01T00:00:00.000Z',
        finishedAt: '2026-12-01T00:10:00.000Z',
      };

      const observeChild = vi.fn(async (contract: string) => {
        if (contract === 'neutral.slow.v1') return childAOutcome;
        // Simulate child B already destroyed after the grace window!
        if (contract === 'neutral.fast.v1') return undefined;
        return undefined;
      });
      const startChild = vi.fn(async () => ({
        runId: 'started',
        admittedAt: '2026-12-01T00:00:00.000Z',
        alreadyExisted: false,
      }));
      const notifyChildDone = vi.fn(async () => ({ persistedOutcome: true }));

      let parentWorkflowResult: unknown;
      const actorDef = applicationWorkflowRunActor({
        execute: async (_contract, ctx: RivetWorkflowExecutionContext) => {
          const slow = await ctx.child<{ readonly id: string }, { readonly slow: string }>(
            'neutral.slow.v1',
            { id: 'a' },
            { key: 'slow-a' },
          );
          const fast = await ctx.child<{ readonly id: string }, { readonly answer: number }>(
            'neutral.fast.v1',
            { id: 'b' },
            { key: 'fast-b' },
          );
          parentWorkflowResult = { slow: slow.slow, fast: fast.answer };
          return { phase: 'Succeeded', result: { slow: slow.slow, fast: fast.answer } };
        },
        startChild,
        observeChild,
        cancelChild: async () => undefined,
        notifyChildDone,
      });

      if (!isRecord(actorDef)) throw new Error('Expected actor definition.');
      const cfg = Reflect.get(actorDef, 'config');
      const dbCfg = isRecord(cfg) ? Reflect.get(cfg, 'db') : undefined;
      const actions = isRecord(cfg) ? Reflect.get(cfg, 'actions') : undefined;
      const onMigrate: unknown = isRecord(dbCfg) ? Reflect.get(dbCfg, 'onMigrate') : undefined;
      const startRun: unknown = isRecord(actions) ? Reflect.get(actions, 'startRun') : undefined;
      const notifyAction: unknown = isRecord(actions) ? Reflect.get(actions, 'notifyChildDone') : undefined;
      if (typeof onMigrate !== 'function' || typeof startRun !== 'function' || typeof notifyAction !== 'function') {
        throw new Error('Expected actor hooks.');
      }

      await (onMigrate as (db: typeof parentDb) => Promise<void>)(parentDb);
      const queuedMessages: unknown[] = [];
      const queue = { send: async (_name: string, body: unknown) => { queuedMessages.push(body); } };
      const vars = { cancelController: new AbortController(), childCounter: 0, currentAttempt: 1 };
      const schedule = { list: async () => [], at: async () => 's-1' };
      const destroy = vi.fn();

      // 1. Start parent actor (admits parent row).
      await (startRun as (c: Record<string, unknown>, req: Record<string, unknown>) => Promise<unknown>)(
        { actorId: 'parent-1', db: parentDb, queue, vars, schedule, destroy },
        { contract: 'neutral.parent.v1', runId: 'parent-1', input: {} },
      );

      // 2. Child B finishes early while parent is still awaiting slow child A.
      // Exact childKey produced by parent's 2nd ctx.child() call: `${contract}#${index}:${key}`.
      const childBKey = 'neutral.fast.v1#2:fast-b';
      const event: RivetWorkflowChildDoneEvent = {
        childKey: childBKey,
        childContract: 'neutral.fast.v1',
        childRunId: 'child-b-run',
        outcome: childBOutcome,
      };
      const ack = await (notifyAction as (c: Record<string, unknown>, ev: RivetWorkflowChildDoneEvent) => Promise<RivetWorkflowChildDoneAck>)(
        { actorId: 'parent-1', db: parentDb, queue, vars, schedule, destroy },
        event,
      );
      expect(ack).toEqual({ persistedOutcome: true });

      // Confirm outcome_json is durably persisted inside parent's archimancy_wf_children table.
      const rows = await parentDb.execute<{ outcome_json: string | null }>(
        'SELECT outcome_json FROM archimancy_wf_children WHERE child_key = ?',
        childBKey,
      );
      expect(JSON.parse(String(rows[0]?.outcome_json))).toEqual(childBOutcome);

      // 3. Drive the real workflow `run` handler on parentDb with observeChild returning
      // `undefined` for child B (simulating child B already destroyed after grace window!).
      const stepCache = new Map<string, unknown>();
      let queueRead = 0;
      const makeScopedCtx = (scope: string): Record<string, unknown> => {
        const ctx: Record<string, unknown> = {
          actorId: 'parent-1',
          db: parentDb,
          vars,
          schedule,
          destroy,
          queue: {
            send: async () => undefined,
            next: async () => {
              queueRead += 1;
              if (queueRead === 1) return { name: '__archimancy_init', body: { kind: 'start' } };
              return { name: '__archimancy_child_done', body: event };
            },
          },
          async step(
            nameOrOpts: string | { readonly name: string; readonly run: (c: Record<string, unknown>) => Promise<unknown> },
            maybeRun?: (c: Record<string, unknown>) => Promise<unknown>,
          ) {
            const name = typeof nameOrOpts === 'string' ? nameOrOpts : nameOrOpts.name;
            const run = typeof nameOrOpts === 'string' ? maybeRun : nameOrOpts.run;
            if (typeof run !== 'function') throw new Error(`step ${name} missing run`);
            const key = `${scope}/${name}`;
            if (stepCache.has(key)) return stepCache.get(key);
            const value = await run(ctx);
            stepCache.set(key, value);
            return value;
          },
          async loop(
            nameOrOpts: string | { readonly name: string; readonly state?: unknown; readonly run: (lc: Record<string, unknown>, s: unknown) => Promise<unknown> },
            maybeRun?: (lc: Record<string, unknown>, s: unknown) => Promise<unknown>,
          ) {
            const name = typeof nameOrOpts === 'string' ? nameOrOpts : nameOrOpts.name;
            const run = typeof nameOrOpts === 'string' ? maybeRun : nameOrOpts.run;
            let state = typeof nameOrOpts === 'string' ? undefined : nameOrOpts.state;
            if (typeof run !== 'function') throw new Error(`loop ${name} missing run`);
            for (let i = 0; i < 3; i += 1) {
              const out = await run(makeScopedCtx(`${scope}/${name}#${i}`), state);
              if (isRecord(out) && 'value' in out && Reflect.get(out, 'continue') !== true) {
                return out.value;
              }
              state = i + 1;
            }
            throw new Error(`loop ${name} did not terminate`);
          },
          async race() {
            return 'child-done';
          },
          async sleep() {},
          keepAwake(promise: Promise<unknown>) {
            return promise;
          },
        };
        return ctx;
      };
      const runCtx = makeScopedCtx('root');

      const runConfig = Reflect.get(cfg, 'run');
      const runFn = typeof runConfig === 'function'
        ? runConfig
        : isRecord(runConfig)
          ? Reflect.get(runConfig, 'fn') ?? Reflect.get(runConfig, 'run')
          : undefined;
      expect(typeof runFn).toBe('function');

      // Invoke parent's real workflow body: awaits slow child A, then awaits already-destroyed child B.
      await (runFn as (ctx: Record<string, unknown>) => Promise<unknown>)(runCtx);

      expect(parentWorkflowResult).toEqual({ slow: 'done', fast: 42 });
      // Child B's outcome was read straight from parent SQLite even though observeChild returns undefined!
      expect(observeChild).not.toHaveBeenCalledWith('neutral.fast.v1', expect.any(String));

      // 4. Rolling-deploy compatibility: legacy event without outcome returns persistedOutcome: false.
      const legacyEvent: RivetWorkflowChildDoneEvent = {
        childKey: 'neutral.legacy.v1#3:legacy-c',
        childContract: 'neutral.legacy.v1',
        childRunId: 'child-c-run',
      };
      const legacyAck = await (notifyAction as (c: Record<string, unknown>, ev: RivetWorkflowChildDoneEvent) => Promise<RivetWorkflowChildDoneAck>)(
        { actorId: 'parent-1', db: parentDb, queue, vars, schedule, destroy },
        legacyEvent,
      );
      expect(legacyAck).toEqual({ persistedOutcome: false });
      expect(queuedMessages).toHaveLength(3);
    } finally {
      parentSqlite.close();
    }
  });
});
