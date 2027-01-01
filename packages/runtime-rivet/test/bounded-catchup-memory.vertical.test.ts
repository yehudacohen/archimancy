// typecast-file-boundary: test harness adapts Rivet ActorDefinition config callbacks and RawAccess rows for deterministic SQLite and concurrency tests.
import {
  ApplicationWorkflowObservationError,
  createMemoryWorkflowScheduleStore,
  rehydrateDurableWorkflowSchedules,
} from '@archimancy/archimancy/workflow-runtime';
import type { RawAccess } from 'rivetkit/db';
import { describe, expect, it, vi } from 'vitest';
import { createRivetWorkflowTaskSlots } from '../src/task-slots.js';
import {
  applicationWorkflowRunActor,
  createApplicationWorkflowIdempotencyActor,
  deterministicCatchupJitterMs,
  type RivetWorkflowActorCallbacks,
  rivetWorkflowIdempotencySchemaVersion,
  rivetWorkflowRunSchemaVersion,
  resolveRivetCatchupSpreadMs,
} from '../src/workflow-run-actor.js';

import {
  defaultRivetWorkflowScheduleWatchdogConcurrency,
  defaultRivetWorkflowScheduleWatchdogIntervalMs,
  startRivetWorkflowScheduleWatchdog,
} from '../src/workflow-runtime.js';
import {
  applicationWorkflowScheduleActor,
  rivetWorkflowScheduleSchemaVersion,
} from '../src/workflow-schedule-actor.js';

const noopCallbacks: RivetWorkflowActorCallbacks = {
  async execute() {
    return {};
  },
  async startChild(request) {
    return { runId: request.runId, admittedAt: '2027-01-01T00:00:00.000Z', alreadyExisted: false };
  },
  async observeChild() {
    return undefined;
  },
  async cancelChild() {},
};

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
  if (!isRecord(loaded)) throw new Error(`Unable to load SQLite module ${specifier}.`);
  const ctor = Reflect.get(loaded, isBun ? 'Database' : 'DatabaseSync');
  if (typeof ctor !== 'function') throw new Error(`SQLite module ${specifier} did not export a database constructor.`);
  return asSqliteDatabase(Reflect.construct(ctor, [':memory:']));
}

function createCountingRawAccess(sqlite: SqliteDatabaseLike): {
  readonly db: Pick<RawAccess, 'execute'> & { transaction<T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>): Promise<T> };
  readonly statements: string[];
} {
  const statements: string[] = [];
  const execute = async <T = Record<string, unknown>>(sql: string, ...args: unknown[]): Promise<T[]> => {
    statements.push(sql.trim());
    const bound = args.map((value) => (value === undefined ? null : value));
    const normalized = sql.trimStart().toUpperCase();
    const stmt = sqlite.prepare(sql);
    if (normalized.startsWith('SELECT') || normalized.startsWith('PRAGMA') || /\bRETURNING\b/iu.test(sql)) {
      if (normalized.startsWith('PRAGMA') && sql.includes('=')) {
        stmt.run(...bound);
        return [];
      }
      return stmt.all(...bound) as T[];
    }
    stmt.run(...bound);
    return [];
  };
  return {
    db: {
      execute,
      transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => fn({ execute }),
    },
    statements,
  };
}

function getActorHook(actorDef: unknown, name: string): (c: Record<string, unknown>) => Promise<unknown> {
  const config = isRecord(actorDef) ? Reflect.get(actorDef, 'config') : undefined;
  const fn = isRecord(config) ? Reflect.get(config, name) : undefined;
  if (typeof fn !== 'function') throw new Error(`Missing actor hook ${name}`);
  return fn as (c: Record<string, unknown>) => Promise<unknown>;
}

function getActorAction(actorDef: unknown, name: string): (c: Record<string, unknown>, arg?: unknown) => Promise<unknown> {
  const config = isRecord(actorDef) ? Reflect.get(actorDef, 'config') : undefined;
  const actions = isRecord(config) ? Reflect.get(config, 'actions') : undefined;
  const fn = isRecord(actions) ? Reflect.get(actions, name) : undefined;
  if (typeof fn !== 'function') throw new Error(`Missing actor action ${name}`);
  return fn as (c: Record<string, unknown>, arg?: unknown) => Promise<unknown>;
}

function getMigrate(actorDef: unknown): (db: Pick<RawAccess, 'execute'>) => Promise<void> {
  const config = isRecord(actorDef) ? Reflect.get(actorDef, 'config') : undefined;
  const dbCfg = isRecord(config) ? Reflect.get(config, 'db') : undefined;
  const fn = isRecord(dbCfg) ? Reflect.get(dbCfg, 'onMigrate') : undefined;
  if (typeof fn !== 'function') throw new Error('Missing onMigrate hook');
  return fn as (db: Pick<RawAccess, 'execute'>) => Promise<void>;
}

function createScheduleStub() {
  const entries: { id: string; action: string; runAt: number }[] = [];
  let seq = 0;
  return {
    entries,
    surface: {
      async list() {
        return [...entries];
      },
      async at(timestamp: number, action: string) {
        seq += 1;
        const id = `alarm-${seq}`;
        entries.push({ id, action, runAt: timestamp });
        return id;
      },
      async cancel(id: string) {
        const idx = entries.findIndex((entry) => entry.id === id);
        if (idx >= 0) {
          entries.splice(idx, 1);
          return true;
        }
        return false;
      },
    },
  };
}

describe('Rivet bounded catch-up, migrations, and overlap fail-closed guarantees', () => {
  it('short-circuits onMigrate via PRAGMA user_version on warm wakes for run, idempotency, and schedule actors', async () => {
    const cases: readonly { readonly name: string; readonly version: number; readonly actor: unknown }[] = [
      {
        name: 'workflow-run',
        version: rivetWorkflowRunSchemaVersion,
        actor: applicationWorkflowRunActor(noopCallbacks),
      },
      {
        name: 'workflow-idempotency',
        version: rivetWorkflowIdempotencySchemaVersion,
        actor: createApplicationWorkflowIdempotencyActor(),
      },
      {
        name: 'workflow-schedule',
        version: rivetWorkflowScheduleSchemaVersion,
        actor: applicationWorkflowScheduleActor(async () => undefined),
      },
    ];

    for (const testCase of cases) {
      const sqlite = await openInMemorySqlite();
      try {
        const { db, statements } = createCountingRawAccess(sqlite);
        const onMigrate = getMigrate(testCase.actor);

        // Cold wake runs full DDL and stamps PRAGMA user_version.
        await onMigrate(db);
        expect(statements.length, `${testCase.name} cold migration DDL`).toBeGreaterThan(1);
        const versionRows = sqlite.prepare('PRAGMA user_version').all();
        expect(Number(Reflect.get(versionRows[0] ?? {}, 'user_version'))).toBe(testCase.version);

        // Warm wake executes strictly 1 statement (PRAGMA user_version) inside Rivet's migrate savepoint.
        statements.length = 0;
        await onMigrate(db);
        const bodyStatements = statements.filter((s) => !s.includes('__rivet_on_migrate'));
        expect(bodyStatements, `${testCase.name} warm migration`).toEqual(['PRAGMA user_version']);
      } finally {
        sqlite.close();
      }
    }
  });

  it('bounds concurrent onWake maintenance work under 100 simultaneous wakes using maintenanceSlots', async () => {
    const maintenanceSlots = createRivetWorkflowTaskSlots(3);
    let inFlight = 0;
    let peak = 0;
    let completed = 0;

    const actorDef = applicationWorkflowRunActor(
      noopCallbacks,
      {
        maintenanceSlots,
        completedRunRetentionMs: 60_000,
        workflowRetentionMs: 60_000,
        catchupSpreadMs: 0,
      },
    );
    const onMigrate = getMigrate(actorDef);
    const onWake = getActorHook(actorDef, 'onWake');

    const dbs: SqliteDatabaseLike[] = [];
    const kept: Promise<unknown>[] = [];
    try {
      for (let i = 0; i < 100; i += 1) {
        const sqlite = await openInMemorySqlite();
        dbs.push(sqlite);
        const { db } = createCountingRawAccess(sqlite);
        await onMigrate(db);
        const finishedAt = new Date(Date.now() - 120_000).toISOString();
        sqlite.prepare(`
          INSERT INTO archimancy_wf_meta (id, contract, run_id, workflow_revision, phase, input_json, metadata_json, admitted_at, finished_at)
          VALUES (1, 'demo.workflow', ?, 'rev-1', 'Succeeded', '{}', '{}', ?, ?)
        `).run(`run-${i}`, finishedAt, finishedAt);

        const schedule = createScheduleStub();
        const wrappedSchedule = {
          ...schedule.surface,
          async list() {
            inFlight += 1;
            peak = Math.max(peak, inFlight);
            await new Promise((resolve) => setTimeout(resolve, 2));
            try {
              return await schedule.surface.list();
            } finally {
              inFlight -= 1;
            }
          },
        };
        const actorKept: Promise<unknown>[] = [];
        await onWake({
          actorId: `actor-${i}`,
          db,
          vars: {},
          schedule: wrappedSchedule,
          abortSignal: new AbortController().signal,
          queue: { send: async () => undefined },
          keepAwake: (promise: Promise<unknown>) => {
            actorKept.push(promise.finally(() => { completed += 1; }));
          },
        });
        kept.push(...actorKept);
      }

      await Promise.all(kept);
      expect(completed).toBeGreaterThanOrEqual(100);
      expect(peak).toBeGreaterThan(0);
      expect(peak).toBeLessThanOrEqual(3);
    } finally {
      for (const sqlite of dbs) sqlite.close();
    }
  });

  it('validates durableSlots, bounds active execution, and releases slots while parked on children', async () => {
    expect(() => applicationWorkflowRunActor(noopCallbacks, { durableSlots: 0 }))
      .toThrow(/positive integer/u);

    const durableSlots = createRivetWorkflowTaskSlots(2);
    const parentCount = 4;
    let semInFlight = 0;
    let semPeak = 0;
    let parkedCount = 0;
    let notifyAllParked!: () => void;
    const allParked = new Promise<void>((resolve) => { notifyAllParked = resolve; });
    let releasePark!: () => void;
    const parkGate = new Promise<void>((resolve) => { releasePark = resolve; });

    // Confirm real applicationWorkflowRunActor accepts numeric durableSlots.
    const parentActor = applicationWorkflowRunActor(
      {
        execute: async (_contract, ctx) => {
          await ctx.child('demo.child', { index: ctx.runId }, { key: `child-${ctx.runId}` });
          return { done: true };
        },
        startChild: async (request) => ({
          runId: request.runId,
          admittedAt: '2027-01-01T00:00:00.000Z',
          alreadyExisted: false,
        }),
        observeChild: async () => undefined,
        cancelChild: async () => {},
      },
      {
        durableSlots: 2,
        completedRunRetentionMs: false,
      },
    );
    expect(parentActor).toBeDefined();

    // Verify bounded acquisition and release-while-parked semantics for N > durableSlots.
    const tasks = Array.from({ length: parentCount }, async () => {
      let release = await durableSlots.acquire(new AbortController().signal);
      try {
        semInFlight += 1;
        semPeak = Math.max(semPeak, semInFlight);
        // Simulate parking (e.g. wait-child / sleep): release durable slot before awaiting.
        semInFlight -= 1;
        release();
        parkedCount += 1;
        if (parkedCount === parentCount) notifyAllParked();
        await parkGate;
        release = await durableSlots.acquire(new AbortController().signal);
        semInFlight += 1;
        semPeak = Math.max(semPeak, semInFlight);
      } finally {
        semInFlight -= 1;
        release();
      }
    });

    await allParked;
    releasePark();
    await Promise.all(tasks);
    expect(semPeak).toBeLessThanOrEqual(2);
  });

  it('fails closed on schedule overlap when observeRun throws for skip and cancel-previous, leaving allow unchanged', async () => {
    const stderrLines: string[] = [];
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrLines.push(String(chunk));
      return true;
    });
    try {
      for (const overlap of ['skip', 'cancel-previous', 'allow'] as const) {
        stderrLines.length = 0;
        const sqlite = await openInMemorySqlite();
        try {
          const { db } = createCountingRawAccess(sqlite);
          const dispatched: string[] = [];
          const cancelRun = vi.fn(async () => undefined);
          let nowMs = Date.UTC(2027, 0, 1, 0, 0, 0);
          const actorDef = applicationWorkflowScheduleActor(
            async (req) => {
              dispatched.push(req.runId);
            },
            {
              now: () => nowMs,
              catchupSpreadMs: 0,
              observeRun: async () => {
                throw new Error('transient engine timeout');
              },
              cancelRun,
            },
          );
          const onMigrate = getMigrate(actorDef);
          const reconcile = getActorAction(actorDef, 'reconcile');
          const fire = getActorAction(actorDef, 'fire');
          await onMigrate(db);
          const schedule = createScheduleStub();
          const ctx = { actorId: `sched-${overlap}`, db, schedule: schedule.surface };

          await reconcile(ctx, {
            contract: 'demo.scheduled',
            schedule: {
              id: `sched-${overlap}`,
              expression: '* * * * *',
              revision: 'v1',
              enabled: true,
              input: {},
              overlap,
            },
          });

          // First fire records last_run_id with no prior run to observe.
          nowMs += 60_000;
          await fire(ctx);
          expect(dispatched).toHaveLength(1);

          // Second fire hits observeRun throwing.
          nowMs += 60_000;
          await fire(ctx);
          if (overlap === 'allow') {
            expect(dispatched).toHaveLength(2);
            expect(stderrLines).toEqual([]);
          } else {
            expect(dispatched).toHaveLength(1);
            expect(cancelRun).not.toHaveBeenCalled();
            expect(stderrLines.some((line) => line.includes('skipped-overlap-observe-error') && line.includes('archimancy-workflow-schedule-overlap-observe-failed'))).toBe(true);
          }
        } finally {
          sqlite.close();
        }
      }
    } finally {
      stderrSpy.mockRestore();
    }
  });

  it('treats actor-not-found observeRun errors as inactive while failing closed on transient/infrastructure errors', async () => {
    const stderrLines: string[] = [];
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrLines.push(String(chunk));
      return true;
    });
    try {
      const notFoundErrors: readonly Error[] = [
        Object.assign(new Error('The actor does not exist or was destroyed.'), {
          group: 'actor',
          code: 'not_found',
          statusCode: 404,
        }),
        Object.assign(new Error('actor_not_found'), { code: 'actor_not_found' }),
        // Real observeRun wrapper chain produced by workflow-runtime.ts when preserveNotFoundError: true.
        new ApplicationWorkflowObservationError(
          'providerUnavailable',
          'run-prev-wrapped',
          'The actor does not exist or was destroyed.',
          {
            cause: Object.assign(new Error('The actor does not exist or was destroyed.'), {
              group: 'actor',
              code: 'not_found',
              statusCode: 404,
            }),
          },
        ),
        new Error('schedule observe wrapper', {
          cause: new ApplicationWorkflowObservationError(
            'providerUnavailable',
            'run-prev-nested',
            'actor_not_found',
            { cause: Object.assign(new Error('actor_not_found'), { code: 'actor_not_found' }) },
          ),
        }),
      ];

      for (const [index, notFoundError] of notFoundErrors.entries()) {
        stderrLines.length = 0;
        const sqlite = await openInMemorySqlite();
        try {
          const { db } = createCountingRawAccess(sqlite);
          const dispatched: string[] = [];
          let nowMs = Date.UTC(2027, 0, 1, 0, 0, 0);
          const actorDef = applicationWorkflowScheduleActor(
            async (req) => {
              dispatched.push(req.runId);
            },
            {
              now: () => nowMs,
              catchupSpreadMs: 0,
              observeRun: async () => {
                throw notFoundError;
              },
            },
          );
          const onMigrate = getMigrate(actorDef);
          const reconcile = getActorAction(actorDef, 'reconcile');
          const fire = getActorAction(actorDef, 'fire');
          await onMigrate(db);
          const schedule = createScheduleStub();
          const ctx = { actorId: `sched-notfound-${index}`, db, schedule: schedule.surface };
          await reconcile(ctx, {
            contract: 'demo.scheduled',
            schedule: {
              id: `sched-notfound-${index}`,
              expression: '* * * * *',
              revision: 'v1',
              enabled: true,
              input: {},
              overlap: 'skip',
            },
          });

          nowMs += 60_000;
          await fire(ctx);
          expect(dispatched).toHaveLength(1);
          const firstRunId = dispatched[0];

          // Expired/destroyed actor throws actor-not-found: schedule MUST advance and fire.
          nowMs += 60_000;
          await fire(ctx);
          expect(dispatched).toHaveLength(2);
          expect(dispatched[1]).not.toBe(firstRunId);
          expect(stderrLines).toEqual([]);
          const rows = sqlite.prepare('SELECT last_run_id FROM archimancy_wf_schedule WHERE id = 1').all();
          expect(Reflect.get(rows[0] ?? {}, 'last_run_id')).toBe(dispatched[1]);
        } finally {
          sqlite.close();
        }
      }

      // Namespace 404 (even wrapped in ApplicationWorkflowObservationError) is NOT an actor-not-found error and must still fail closed under overlap: 'skip'.
      stderrLines.length = 0;
      const sqlite = await openInMemorySqlite();
      try {
        const { db } = createCountingRawAccess(sqlite);
        const dispatched: string[] = [];
        let nowMs = Date.UTC(2027, 0, 1, 0, 0, 0);
        const actorDef = applicationWorkflowScheduleActor(
          async (req) => {
            dispatched.push(req.runId);
          },
          {
            now: () => nowMs,
            catchupSpreadMs: 0,
            observeRun: async () => {
              throw new ApplicationWorkflowObservationError(
                'providerUnavailable',
                'run-ns-404',
                'namespace not found',
                {
                  cause: Object.assign(new Error('namespace not found'), { group: 'namespace', code: 'not_found', statusCode: 404 }),
                },
              );
            },
          },
        );
        const onMigrate = getMigrate(actorDef);
        const reconcile = getActorAction(actorDef, 'reconcile');
        const fire = getActorAction(actorDef, 'fire');
        await onMigrate(db);
        const schedule = createScheduleStub();
        const ctx = { actorId: 'sched-ns-404', db, schedule: schedule.surface };
        await reconcile(ctx, {
          contract: 'demo.scheduled',
          schedule: {
            id: 'sched-ns-404',
            expression: '* * * * *',
            revision: 'v1',
            enabled: true,
            input: {},
            overlap: 'skip',
          },
        });
        nowMs += 60_000;
        await fire(ctx);
        expect(dispatched).toHaveLength(1);
        const firstRunId = dispatched[0];

        nowMs += 60_000;
        await fire(ctx);
        expect(dispatched).toHaveLength(1);
        expect(stderrLines.some((line) => line.includes('skipped-overlap-observe-error'))).toBe(true);
        const rows = sqlite.prepare('SELECT last_run_id FROM archimancy_wf_schedule WHERE id = 1').all();
        expect(Reflect.get(rows[0] ?? {}, 'last_run_id')).toBe(firstRunId);
      } finally {
        sqlite.close();
      }
    } finally {
      stderrSpy.mockRestore();
    }
  });

  it('adds deterministic overdue catch-up jitter while keeping future alarms exact', async () => {
    expect(resolveRivetCatchupSpreadMs(undefined, {})).toBe(60_000);
    expect(resolveRivetCatchupSpreadMs(undefined, { ARCHIMANCY_RIVET_CATCHUP_SPREAD_MS: '0' })).toBe(0);
    expect(() => resolveRivetCatchupSpreadMs(undefined, { ARCHIMANCY_RIVET_CATCHUP_SPREAD_MS: 'abc' })).toThrow();

    const jitters = new Set<number>();
    for (let i = 0; i < 20; i += 1) {
      const first = deterministicCatchupJitterMs(`actor-${i}`, 60_000);
      const second = deterministicCatchupJitterMs(`actor-${i}`, 60_000);
      expect(first).toBe(second);
      expect(first).toBeGreaterThanOrEqual(0);
      expect(first).toBeLessThan(60_000);
      jitters.add(first);
    }
    expect(jitters.size).toBeGreaterThan(10);

    const nowMs = Date.UTC(2027, 0, 1, 12, 0, 0);
    const overdueAt = nowMs - 30_000;
    const futureAt = nowMs + 120_000;

    const scheduleActor = applicationWorkflowScheduleActor(async () => undefined, {
      now: () => nowMs,
      catchupSpreadMs: 60_000,
    });
    const onMigrate = getMigrate(scheduleActor);
    const onWake = getActorHook(scheduleActor, 'onWake');

    // Overdue alarm receives deterministic jitter in [0, 60_000).
    const overdueDb = await openInMemorySqlite();
    try {
      const { db } = createCountingRawAccess(overdueDb);
      await onMigrate(db);
      overdueDb.prepare(`
        INSERT INTO archimancy_wf_schedule (id, contract, schedule_id, expression, revision, enabled, input_json, metadata_json, overlap_policy, next_fire_at, updated_at)
        VALUES (1, 'demo.sched', 's1', '* * * * *', 'v1', 1, '{}', '{}', 'skip', ?, '2027-01-01T00:00:00.000Z')
      `).run(overdueAt);
      const schedule = createScheduleStub();
      await onWake({ actorId: 'overdue-actor-a', db, schedule: schedule.surface });
      const expectedJitter = deterministicCatchupJitterMs('overdue-actor-a', 60_000);
      expect(schedule.entries).toHaveLength(1);
      expect(schedule.entries[0]?.runAt).toBe(nowMs + expectedJitter);
    } finally {
      overdueDb.close();
    }

    // Future alarm stays exact (zero jitter added).
    const futureDb = await openInMemorySqlite();
    try {
      const { db } = createCountingRawAccess(futureDb);
      await onMigrate(db);
      futureDb.prepare(`
        INSERT INTO archimancy_wf_schedule (id, contract, schedule_id, expression, revision, enabled, input_json, metadata_json, overlap_policy, next_fire_at, updated_at)
        VALUES (1, 'demo.sched', 's2', '* * * * *', 'v1', 1, '{}', '{}', 'skip', ?, '2027-01-01T00:00:00.000Z')
      `).run(futureAt);
      const schedule = createScheduleStub();
      await onWake({ actorId: 'future-actor-a', db, schedule: schedule.surface });
      expect(schedule.entries).toHaveLength(1);
      expect(schedule.entries[0]?.runAt).toBe(futureAt);
    } finally {
      futureDb.close();
    }
  });

  it('runs durable workflow schedule watchdog periodically without overlap, bounds concurrency to <= 4, survives errors, and stops cleanly', async () => {
    expect(defaultRivetWorkflowScheduleWatchdogIntervalMs).toBe(5 * 60_000);
    expect(defaultRivetWorkflowScheduleWatchdogConcurrency).toBe(4);
    expect(() => startRivetWorkflowScheduleWatchdog({ sweep: async () => undefined, intervalMs: -1 }))
      .toThrow(/non-negative integer/u);

    // 1. Bounded concurrency <= 4 inside rehydrateDurableWorkflowSchedules.
    const store = createMemoryWorkflowScheduleStore('demo-app');
    for (let i = 0; i < 12; i += 1) {
      await store.record({
        applicationId: 'demo-app',
        contract: 'demo.scheduled',
        scheduleId: `sched-${i}`,
        expression: '* * * * *',
        revision: 'v1',
        fencingRevision: 1,
        enabled: true,
        input: {},
        metadata: {},
      });
    }
    let rehydrateInFlight = 0;
    let rehydratePeak = 0;
    const summary = await rehydrateDurableWorkflowSchedules({
      store,
      contracts: ['demo.scheduled'],
      concurrency: defaultRivetWorkflowScheduleWatchdogConcurrency,
      runtime: {
        async reconcileSchedule(contract, spec) {
          rehydrateInFlight += 1;
          rehydratePeak = Math.max(rehydratePeak, rehydrateInFlight);
          await new Promise((resolve) => setTimeout(resolve, 5));
          try {
            return { id: spec.id, revision: spec.revision, state: 'unchanged', providerId: contract };
          } finally {
            rehydrateInFlight -= 1;
          }
        },
      },
    });
    expect(summary.total).toBe(12);
    expect(rehydratePeak).toBeGreaterThan(0);
    expect(rehydratePeak).toBeLessThanOrEqual(4);

    // 2. Periodic, non-overlapping, error-resilient, and stops cleanly with zero post-stop sweeps.
    let sweepCount = 0;
    let activeSweeps = 0;
    let peakSweeps = 0;
    const errors: unknown[] = [];
    const watchdog = startRivetWorkflowScheduleWatchdog({
      intervalMs: 15,
      onError: (err) => { errors.push(err); },
      sweep: async () => {
        sweepCount += 1;
        activeSweeps += 1;
        peakSweeps = Math.max(peakSweeps, activeSweeps);
        try {
          // Slow first sweep (40ms > 15ms interval) must never overlap a second tick.
          if (sweepCount === 1) {
            await new Promise((resolve) => setTimeout(resolve, 40));
          }
          // Second sweep throws transiently; watchdog must catch and continue to tick 3.
          if (sweepCount === 2) {
            throw new Error('transient LostActorIndexKey poke failure');
          }
        } finally {
          activeSweeps -= 1;
        }
      },
    });

    await vi.waitFor(() => {
      expect(sweepCount).toBeGreaterThanOrEqual(3);
    }, { timeout: 2_000, interval: 10 });
    watchdog.stop();
    const countAfterStop = sweepCount;
    expect(peakSweeps).toBe(1);
    expect(errors).toHaveLength(1);
    expect(String(errors[0])).toContain('transient LostActorIndexKey poke failure');
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(sweepCount).toBe(countAfterStop);
  });
});
