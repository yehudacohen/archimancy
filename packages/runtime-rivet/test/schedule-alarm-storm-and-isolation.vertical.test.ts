// typecast-file-boundary: test harness adapts ActorDefinition config callbacks and RawAccess rows for deterministic schedule-actor testing.
import {
  type ApplicationScheduleHandle,
  createDeterministicApplicationScheduleStateAuthority,
  schedule,
} from '@archimancy/archimancy';
import type { RawAccess } from 'rivetkit/db';
import { describe, expect, it, vi } from 'vitest';
import {
  applicationScheduleInstanceActor,
  cancelAllFireAlarms,
  ensureSingleFireAlarm,
  type RivetScheduleAlarmSurface,
  type RivetScheduleInstanceFireDelivery,
  type RivetScheduleInstanceReconcileRequest,
  type RivetScheduleInstanceReconcileResult,
  type RivetScheduleInstanceRemoveRequest,
  type RivetScheduleInstanceRemoveResult,
} from '../src/schedule-instance-actor.js';
import {
  createRivetApplicationScheduleRuntimeFromClient,
  isTransientScheduleActorError,
  type RivetScheduleActorClient,
} from '../src/scheduler.js';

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

interface AlarmRecord {
  readonly id: string;
  readonly action: string;
  readonly runAt: number;
}

function createMockScheduleSurface(initial: readonly AlarmRecord[] = []): {
  readonly surface: RivetScheduleAlarmSurface;
  readonly alarms: AlarmRecord[];
  readonly atCalls: number[];
  readonly cancelCalls: string[];
} {
  let seq = initial.length;
  const alarms: AlarmRecord[] = [...initial];
  const atCalls: number[] = [];
  const cancelCalls: string[] = [];
  const surface: RivetScheduleAlarmSurface = {
    async list() {
      return [...alarms];
    },
    async at(timestamp: number, action: string) {
      seq += 1;
      const id = `alarm-${seq}`;
      atCalls.push(timestamp);
      alarms.push({ id, action, runAt: timestamp });
      return id;
    },
    async cancel(id: string) {
      cancelCalls.push(id);
      const index = alarms.findIndex((item) => item.id === id);
      if (index >= 0) {
        alarms.splice(index, 1);
        return true;
      }
      return false;
    },
  };
  return { surface, alarms, atCalls, cancelCalls };
}

interface ScheduleActorHarness {
  readonly sqlite: SqliteDatabaseLike;
  readonly db: RawAccess;
  readonly mockSchedule: ReturnType<typeof createMockScheduleSurface>;
  readonly deliveries: RivetScheduleInstanceFireDelivery[];
  readonly transactionStarts: () => number;
  readonly setTransactionGate: (gate: (() => Promise<void>) | undefined) => void;
  readonly onMigrate: () => Promise<void>;
  readonly onWake: () => Promise<void>;
  readonly reconcile: (request: RivetScheduleInstanceReconcileRequest) => Promise<RivetScheduleInstanceReconcileResult>;
  readonly remove: (request: RivetScheduleInstanceRemoveRequest) => Promise<RivetScheduleInstanceRemoveResult>;
  readonly fire: (nowOverride?: number) => Promise<{ readonly fired: readonly string[]; readonly nextFireAt?: number }>;
  readonly close: () => void;
}

async function createScheduleActorHarness(options: {
  readonly initialAlarms?: readonly AlarmRecord[];
  readonly onDispatch?: (delivery: RivetScheduleInstanceFireDelivery) => Promise<void>;
  readonly preCreateLegacyTable?: boolean;
} = {}): Promise<ScheduleActorHarness> {
  const sqlite = await openInMemorySqlite();
  if (options.preCreateLegacyTable) {
    sqlite.prepare(`CREATE TABLE archimancy_sched_instance (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      application_id TEXT NOT NULL,
      environment_id TEXT NOT NULL,
      definition_id TEXT NOT NULL,
      instance_id TEXT NOT NULL,
      cadence_kind TEXT NOT NULL,
      cadence_value TEXT NOT NULL,
      timezone TEXT NOT NULL,
      misfires TEXT NOT NULL,
      maximum_lateness_seconds INTEGER NOT NULL,
      max_catchup_count INTEGER NOT NULL,
      revision TEXT NOT NULL,
      fencing_revision INTEGER,
      enabled INTEGER NOT NULL,
      removed INTEGER NOT NULL,
      input_json TEXT NOT NULL,
      anchor_at INTEGER NOT NULL,
      next_fire_at INTEGER,
      last_fired_at INTEGER,
      completed_at INTEGER,
      updated_at TEXT NOT NULL
    )`).run();
  }

  let txCount = 0;
  let txGate: (() => Promise<void>) | undefined;
  const execute: RawAccess['execute'] = async <TRow extends Record<string, unknown>>(
    query: string,
    ...args: unknown[]
  ): Promise<TRow[]> => {
    const statement = sqlite.prepare(query);
    if (/^\s*(?:SELECT|EXPLAIN|PRAGMA)\b|\bRETURNING\b/iu.test(query)) {
      const rows = statement.all(...args);
      const typedRows: TRow[] = [];
      for (const row of rows) {
        if (!isRecord(row)) throw new Error('SQLite returned a non-object row.');
        typedRows.push(row as TRow);
      }
      return typedRows;
    }
    statement.run(...args);
    return [];
  };
  const dbAccess: RawAccess = {
    execute,
    async transaction(callback) {
      txCount += 1;
      if (txGate) await txGate();
      return callback(dbAccess);
    },
    async close() {
      sqlite.close();
    },
  };

  const mockSchedule = createMockScheduleSurface(options.initialAlarms);
  const deliveries: RivetScheduleInstanceFireDelivery[] = [];
  const definition = applicationScheduleInstanceActor(async (delivery) => {
    deliveries.push(delivery);
    if (options.onDispatch) await options.onDispatch(delivery);
  });

  const config = definition.config as unknown as {
    readonly createVars: () => Record<string, unknown>;
    readonly db: { readonly onMigrate: (database: RawAccess) => Promise<void> };
    readonly onWake: (context: unknown) => Promise<void>;
    readonly actions: {
      readonly reconcile: (context: unknown, request: RivetScheduleInstanceReconcileRequest) => Promise<RivetScheduleInstanceReconcileResult>;
      readonly remove: (context: unknown, request: RivetScheduleInstanceRemoveRequest) => Promise<RivetScheduleInstanceRemoveResult>;
      readonly fire: (context: unknown, nowOverride?: number) => Promise<{ readonly fired: readonly string[]; readonly nextFireAt?: number }>;
    };
  };
  const vars = config.createVars();
  const context = { db: dbAccess, schedule: mockSchedule.surface, vars };

  return {
    sqlite,
    db: dbAccess,
    mockSchedule,
    deliveries,
    transactionStarts: () => txCount,
    setTransactionGate: (gate) => { txGate = gate; },
    onMigrate: () => config.db.onMigrate(dbAccess),
    onWake: () => config.onWake(context),
    reconcile: (request) => config.actions.reconcile(context, request),
    remove: (request) => config.actions.remove(context, request),
    fire: (nowOverride) => config.actions.fire(context, nowOverride),
    close: () => sqlite.close(),
  };
}

describe('Rivet schedule alarm deduplication, storm gating, and recovery isolation', () => {
  it('ensureSingleFireAlarm and cancelAllFireAlarms deduplicate fire alarms without touching unrelated actions', async () => {
    const initial: AlarmRecord[] = [
      { id: 'keep-other', action: 'maintenance', runAt: 10_000 },
      ...Array.from({ length: 40 }, (_, index) => ({
        id: `dup-${index}`,
        action: 'fire',
        runAt: index === 12 ? 60_000 : 50_000 + index,
      })),
    ];
    const mock = createMockScheduleSurface(initial);

    await ensureSingleFireAlarm(mock.surface, 60_000);
    expect(mock.atCalls).toEqual([]);
    expect(mock.cancelCalls).toHaveLength(39);
    expect(mock.alarms).toEqual([
      { id: 'keep-other', action: 'maintenance', runAt: 10_000 },
      { id: 'dup-12', action: 'fire', runAt: 60_000 },
    ]);

    await ensureSingleFireAlarm(mock.surface, 90_000);
    expect(mock.atCalls).toEqual([90_000]);
    expect(mock.alarms.filter((a) => a.action === 'fire')).toHaveLength(1);
    expect(mock.alarms.find((a) => a.action === 'fire')?.runAt).toBe(90_000);

    const cancelled = await cancelAllFireAlarms(mock.surface);
    expect(cancelled).toBe(1);
    expect(mock.alarms).toEqual([{ id: 'keep-other', action: 'maintenance', runAt: 10_000 }]);
  });

  it('migrates legacy schema cleanly and never multiplies alarms on repeated reconcile or early fire', async () => {
    const harness = await createScheduleActorHarness({ preCreateLegacyTable: true });
    try {
      await harness.onMigrate();
      const baseNow = 1_700_000_000_000;
      const spec: RivetScheduleInstanceReconcileRequest = {
        applicationId: 'app-1',
        environmentId: 'env-1',
        definitionId: 'job.sync.v1',
        instanceId: 'fixed',
        cadence: { kind: 'every', value: '1m' },
        timezone: 'UTC',
        misfires: 'skip',
        maximumLatenessSeconds: 60,
        revision: 'rev-1',
        enabled: true,
        input: {},
        nowMs: baseNow,
      };

      const created = await harness.reconcile(spec);
      expect(created.state).toBe('created');
      expect(created.nextFireAt).toBe(baseNow + 60_000);
      expect(harness.mockSchedule.atCalls).toEqual([baseNow + 60_000]);
      expect(harness.mockSchedule.alarms).toHaveLength(1);

      // Repeated unchanged reconciles (including when overdue) must NOT re-arm duplicate alarms.
      for (const offset of [5_000, 15_000, 30_000, 65_000]) {
        const unchanged = await harness.reconcile({ ...spec, nowMs: baseNow + offset });
        expect(unchanged.state).toBe('unchanged');
      }
      expect(harness.mockSchedule.atCalls).toEqual([baseNow + 60_000]);
      expect(harness.mockSchedule.alarms).toHaveLength(1);

      // Early fire() calls must NOT re-append alarms, and subsequent early calls must hit the O(1) memory gate.
      const txBeforeEarlyFires = harness.transactionStarts();
      for (const offset of [10_000, 20_000, 30_000, 40_000, 50_000]) {
        const result = await harness.fire(baseNow + offset);
        expect(result.fired).toEqual([]);
        expect(result.nextFireAt).toBe(baseNow + 60_000);
      }
      expect(harness.mockSchedule.atCalls).toEqual([baseNow + 60_000]);
      expect(harness.mockSchedule.alarms).toHaveLength(1);
      // Only the first early fire needed SQLite; the next 4 drained with 0 SQLite transactions.
      expect(harness.transactionStarts() - txBeforeEarlyFires).toBe(1);
    } finally {
      harness.close();
    }
  });

  it('drains a concurrent duplicate alarm storm with at most 1 SQLite transaction and cancels stale duplicates', async () => {
    const baseNow = 1_700_000_000_000;
    const dueNow = baseNow + 60_000;
    let releaseDispatch: (() => void) | undefined;
    let dispatchCount = 0;
    const harness = await createScheduleActorHarness({
      onDispatch: async () => {
        dispatchCount += 1;
        if (dispatchCount === 1) {
          await new Promise<void>((resolve) => { releaseDispatch = resolve; });
        }
      },
    });
    try {
      await harness.onMigrate();
      await harness.reconcile({
        applicationId: 'app-1',
        environmentId: 'env-1',
        definitionId: 'job.storm.v1',
        instanceId: 'fixed',
        cadence: { kind: 'every', value: '1m' },
        timezone: 'UTC',
        misfires: 'skip',
        maximumLatenessSeconds: 60,
        revision: 'rev-1',
        enabled: true,
        input: {},
        nowMs: baseNow,
      });

      // Inject 100 pre-existing duplicate alarms (simulating a previously polluted actor).
      for (let i = 0; i < 100; i += 1) {
        harness.mockSchedule.alarms.push({ id: `storm-${i}`, action: 'fire', runAt: dueNow });
      }

      // Pause the single SQLite transaction briefly so all 100 concurrent fire() calls overlap.
      let releaseTx: (() => void) | undefined;
      harness.setTransactionGate(() => new Promise<void>((resolve) => { releaseTx = resolve; }));

      const txBeforeStorm = harness.transactionStarts();
      const stormPromises = Array.from({ length: 100 }, () => harness.fire(dueNow));
      // Allow the first call to enter the transaction while 99 siblings hit the in-memory gate.
      await new Promise((resolve) => setTimeout(resolve, 10));
      harness.setTransactionGate(undefined);
      releaseTx?.();

      // Wait until the single due occurrence enters dispatchFire, then fire more duplicates during dispatch.
      await new Promise((resolve) => setTimeout(resolve, 10));
      const duringDispatchDuplicates = await Promise.all(
        Array.from({ length: 20 }, () => harness.fire(dueNow + 500)),
      );
      for (const dup of duringDispatchDuplicates) {
        expect(dup.fired).toEqual([]);
        expect(dup.nextFireAt).toBe(dueNow + 60_000);
      }

      // A legitimate NEXT cadence tick arriving while the prior dispatch is still in flight must NOT be dropped.
      const nextTickResult = await harness.fire(dueNow + 60_000);
      expect(nextTickResult.fired).toHaveLength(1);
      expect(nextTickResult.nextFireAt).toBe(dueNow + 120_000);

      releaseDispatch?.();
      const stormResults = await Promise.all(stormPromises);

      const firedCount = stormResults.reduce((sum, item) => sum + item.fired.length, 0);
      expect(firedCount).toBe(1);
      // 1 transaction for the entire 120-call storm + 1 transaction for the legitimate next tick = 2 total.
      expect(harness.transactionStarts() - txBeforeStorm).toBe(2);
      // All 100 pre-existing duplicate alarms were cleaned up; strictly 1 fire alarm remains.
      expect(harness.mockSchedule.alarms.filter((a) => a.action === 'fire')).toHaveLength(1);
      expect(harness.mockSchedule.alarms.find((a) => a.action === 'fire')?.runAt).toBe(dueNow + 120_000);
    } finally {
      harness.close();
    }
  });

  it('self-heals duplicate alarms on onWake and clears alarms on remove', async () => {
    const baseNow = Date.now();
    const harness = await createScheduleActorHarness();
    try {
      await harness.onMigrate();
      await harness.reconcile({
        applicationId: 'app-1',
        environmentId: 'env-1',
        definitionId: 'job.wake.v1',
        instanceId: 'fixed',
        cadence: { kind: 'every', value: '5m' },
        timezone: 'UTC',
        misfires: 'skip',
        maximumLatenessSeconds: 60,
        revision: 'rev-1',
        enabled: true,
        input: {},
        nowMs: baseNow,
      });

      for (let i = 0; i < 25; i += 1) {
        harness.mockSchedule.alarms.push({ id: `polluted-${i}`, action: 'fire', runAt: baseNow + 300_000 });
      }
      expect(harness.mockSchedule.alarms.length).toBeGreaterThan(25);

      await harness.onWake();
      expect(harness.mockSchedule.alarms.filter((a) => a.action === 'fire')).toHaveLength(1);

      const removed = await harness.remove({
        applicationId: 'app-1',
        environmentId: 'env-1',
        definitionId: 'job.wake.v1',
        instanceId: 'fixed',
        revision: 'rev-2',
        nowMs: baseNow + 1_000,
      });
      expect(removed.removed).toBe(true);
      expect(harness.mockSchedule.alarms.filter((a) => a.action === 'fire')).toHaveLength(0);

      const txBeforePostRemove = harness.transactionStarts();
      expect(await harness.fire(baseNow + 300_000)).toEqual({ fired: [] });
      expect(harness.transactionStarts() - txBeforePostRemove).toBe(0);
    } finally {
      harness.close();
    }
  });

  it('isolates a transiently busy actor during recover and registerFixed so healthy schedules converge immediately', async () => {
    const busyJob = schedule(
      { id: 'job.busy.v1', every: '5m', requirements: { precision: 'second', cardinality: 'high' }, misfires: 'skip', maximumLateness: '60s' },
      async () => ({ ok: true }),
    );
    const healthyJob = schedule(
      { id: 'job.healthy.v1', every: '1m', requirements: { precision: 'second', cardinality: 'high' }, misfires: 'skip', maximumLateness: '60s' },
      async () => ({ ok: true }),
    );
    const stateAuthority = createDeterministicApplicationScheduleStateAuthority();
    // Pre-seed a pending recovery record for job.busy.v1 so recover() hits the busy actor first.
    await stateAuthority.reconcile({
      definition: busyJob.definition,
      instance: { id: 'fixed', revision: '0000-old-rev', every: '5m', input: {}, enabled: true },
    });

    const attempts = new Map<string, number>();
    const projectedDefs = new Set<string>();
    const client: RivetScheduleActorClient = {
      applicationScheduleInstance: {
        getOrCreate(key) {
          const defId = key[2];
          return {
            async reconcile(request): Promise<RivetScheduleInstanceReconcileResult> {
              const count = (attempts.get(defId) ?? 0) + 1;
              attempts.set(defId, count);
              if (defId === 'job.busy.v1' && count <= 7) {
                throw new Error('SQLite transaction queue is full. Caused by: transaction_queue_full: SQLite transaction queue is full.');
              }
              projectedDefs.add(defId);
              return {
                definitionId: request.definitionId,
                instanceId: request.instanceId,
                revision: request.revision,
                state: 'created',
                nextFireAt: (request.nowMs ?? Date.now()) + 60_000,
              };
            },
            async remove(request): Promise<RivetScheduleInstanceRemoveResult> {
              return {
                definitionId: request.definitionId,
                instanceId: request.instanceId,
                revision: request.revision,
                state: 'removed',
                removed: true,
              };
            },
            async snapshot() {
              return undefined;
            },
          };
        },
      },
    };

    const runtime = await createRivetApplicationScheduleRuntimeFromClient(
      client,
      {
        applicationId: 'app-1',
        environmentId: 'env-1',
        schedulerNodeId: 'provider.scheduler',
        stateAuthority,
        sleep: async () => { await new Promise((resolve) => setTimeout(resolve, 2)); },
      },
      [
        busyJob as unknown as ApplicationScheduleHandle<object, unknown>,
        healthyJob as unknown as ApplicationScheduleHandle<object, unknown>,
      ],
    );

    try {
      // Healthy sibling was registered immediately without waiting for busyJob or tearing down the runtime.
      expect(projectedDefs.has('job.healthy.v1')).toBe(true);

      // Background deferred convergence retries busyJob until it succeeds.
      const deadline = Date.now() + 3_000;
      while (!projectedDefs.has('job.busy.v1') && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 10));
      }
      expect(projectedDefs.has('job.busy.v1')).toBe(true);
    } finally {
      await runtime.close();
    }
  });

  it('still fails startup when all schedules fail with a non-transient engine error', async () => {
    const job = schedule(
      { id: 'job.unreachable.v1', every: '1m', requirements: { precision: 'second', cardinality: 'high' }, misfires: 'skip', maximumLateness: '60s' },
      async () => ({ ok: true }),
    );
    const stateAuthority = createDeterministicApplicationScheduleStateAuthority();
    const client: RivetScheduleActorClient = {
      applicationScheduleInstance: {
        getOrCreate() {
          return {
            async reconcile(): Promise<RivetScheduleInstanceReconcileResult> {
              throw new Error('connect ECONNREFUSED 127.0.0.1:6420');
            },
            async remove(): Promise<RivetScheduleInstanceRemoveResult> {
              throw new Error('connect ECONNREFUSED 127.0.0.1:6420');
            },
            async snapshot() {
              return undefined;
            },
          };
        },
      },
    };

    let closeCalled = false;
    await expect(
      createRivetApplicationScheduleRuntimeFromClient(
        client,
        {
          applicationId: 'app-1',
          environmentId: 'env-1',
          schedulerNodeId: 'provider.scheduler',
          stateAuthority,
          sleep: async () => undefined,
        },
        [job as unknown as ApplicationScheduleHandle<object, unknown>],
        {
          async onClose() {
            closeCalled = true;
          },
        },
      ),
    ).rejects.toThrow(/ECONNREFUSED/);
    expect(closeCalled).toBe(true);
  });

  it('classifies transient schedule actor errors including nested causes', () => {
    expect(isTransientScheduleActorError(new Error('SQLite transaction queue is full'))).toBe(true);
    expect(isTransientScheduleActorError(new Error('wrapped', { cause: new Error('transaction_queue_full') }))).toBe(true);
    expect(isTransientScheduleActorError(new Error('SQLITE_BUSY: database is locked'))).toBe(true);
    expect(isTransientScheduleActorError(new Error('connect ECONNREFUSED 127.0.0.1:6420'))).toBe(false);
  });

  it('keeps scheduleHandler attached during shutdown until lease.release() completes', async () => {
    const events: string[] = [];
    const job = schedule(
      { id: 'job.shutdown.v1', every: '1m', requirements: { precision: 'second', cardinality: 'high' }, misfires: 'skip', maximumLateness: '60s' },
      async () => ({ ok: true }),
    );
    const stateAuthority = createDeterministicApplicationScheduleStateAuthority();
    const client: RivetScheduleActorClient = {
      applicationScheduleInstance: {
        getOrCreate() {
          return {
            async reconcile(request): Promise<RivetScheduleInstanceReconcileResult> {
              return {
                definitionId: request.definitionId,
                instanceId: request.instanceId,
                revision: request.revision,
                state: 'created',
                nextFireAt: (request.nowMs ?? Date.now()) + 60_000,
              };
            },
            async remove(request): Promise<RivetScheduleInstanceRemoveResult> {
              return {
                definitionId: request.definitionId,
                instanceId: request.instanceId,
                revision: request.revision,
                state: 'removed',
                removed: true,
              };
            },
            async snapshot() {
              return undefined;
            },
          };
        },
      },
    };

    let handlerAttached = false;
    let activeHandler: ((delivery: RivetScheduleInstanceFireDelivery) => Promise<void>) | undefined;
    const runtime = await createRivetApplicationScheduleRuntimeFromClient(
      client,
      {
        applicationId: 'app-1',
        environmentId: 'env-1',
        schedulerNodeId: 'provider.scheduler',
        stateAuthority,
      },
      [job as unknown as ApplicationScheduleHandle<object, unknown>],
      {
        attachHandler(handler) {
          handlerAttached = true;
          activeHandler = handler;
        },
        async onClose() {
          events.push('release-start');
          // Simulate an in-flight alarm delivery arriving while lease.release() is draining.
          expect(handlerAttached).toBe(true);
          expect(activeHandler).toBeDefined();
          if (!activeHandler) throw new Error('Expected active schedule handler during release');
          await activeHandler({
            applicationId: 'app-1',
            environmentId: 'env-1',
            definitionId: 'job.shutdown.v1',
            instanceId: 'fixed',
            scheduledAt: new Date().toISOString(),
            input: {},
            schedulerExecutionId: 'rivet:job.shutdown.v1:fixed:shutdown-test',
          });
          events.push('release-done');
          handlerAttached = false;
          activeHandler = undefined;
          events.push('unhandle');
        },
      },
    );

    await runtime.close();
    expect(events).toEqual(['release-start', 'release-done', 'unhandle']);
    expect(handlerAttached).toBe(false);
  });

  it('decouples slow downstream dispatch from fire completion, arms next alarm immediately, and prevents overlap storms', async () => {
    const baseNow = 1_700_000_000_000;
    const dueNow = baseNow + 60_000;
    let releaseSlowDispatch!: () => void;
    let slowCompleted = false;
    const harness = await createScheduleActorHarness({
      onDispatch: async () => {
        await new Promise<void>((resolve) => {
          releaseSlowDispatch = resolve;
        });
        slowCompleted = true;
      },
    });
    try {
      await harness.onMigrate();
      await harness.reconcile({
        applicationId: 'app-1',
        environmentId: 'env-1',
        definitionId: 'job.slow-poll.v1',
        instanceId: 'fixed',
        cadence: { kind: 'every', value: '1m' },
        timezone: 'UTC',
        misfires: 'skip',
        maximumLatenessSeconds: 60,
        revision: 'rev-1',
        enabled: true,
        input: {},
        nowMs: baseNow,
      });

      // Even though downstream dispatch is blocked indefinitely, fire() completes promptly
      // after committing SQLite and arming the next tick (preventing Rivet action_timed_out
      // and sleep serializeState aborts).
      const startedAt = Date.now();
      const result = await harness.fire(dueNow);
      expect(Date.now() - startedAt).toBeLessThan(1_000);
      expect(result).toEqual({
        fired: [new Date(dueNow).toISOString()],
        nextFireAt: dueNow + 60_000,
      });
      expect(slowCompleted).toBe(false);
      expect(harness.deliveries).toHaveLength(1);
      expect(harness.mockSchedule.alarms.filter((a) => a.action === 'fire')).toHaveLength(1);
      expect(harness.mockSchedule.alarms.find((a) => a.action === 'fire')?.runAt).toBe(dueNow + 60_000);

      releaseSlowDispatch();
      await new Promise((resolve) => setTimeout(resolve, 10));
      expect(slowCompleted).toBe(true);
    } finally {
      harness.close();
    }

    // Verify scheduler.ts overlap:'skip' guard prevents concurrent handler execution on the same instance.
    let releaseOverlap!: () => void;
    let concurrentExecutions = 0;
    let maxConcurrent = 0;
    let totalExecutions = 0;
    const slowJob = schedule(
      { id: 'job.overlap-guard.v1', every: '1m', overlap: 'skip', misfires: 'skip', maximumLateness: '60s' },
      async () => {
        totalExecutions += 1;
        concurrentExecutions += 1;
        maxConcurrent = Math.max(maxConcurrent, concurrentExecutions);
        try {
          await new Promise<void>((resolve) => { releaseOverlap = resolve; });
          return { ok: true };
        } finally {
          concurrentExecutions -= 1;
        }
      },
    );
    const stateAuthority = createDeterministicApplicationScheduleStateAuthority();
    let attachedHandler: ((delivery: RivetScheduleInstanceFireDelivery) => Promise<void>) | undefined;
    const stubClient: RivetScheduleActorClient = {
      applicationScheduleInstance: {
        getOrCreate: () => ({
          reconcile: async (req) => ({
            definitionId: req.definitionId,
            instanceId: req.instanceId,
            revision: req.revision,
            state: 'created' as const,
            nextFireAt: (req.nowMs ?? Date.now()) + 60_000,
          }),
          remove: async (req) => ({
            definitionId: req.definitionId,
            instanceId: req.instanceId,
            revision: req.revision,
            state: 'removed' as const,
            removed: true,
          }),
          snapshot: async () => undefined,
        }),
      },
    };
    const runtime = await createRivetApplicationScheduleRuntimeFromClient(
      stubClient,
      {
        applicationId: 'app-1',
        environmentId: 'env-1',
        schedulerNodeId: 'provider.scheduler',
        stateAuthority,
        watchdogIntervalMs: 0,
      },
      [slowJob as unknown as ApplicationScheduleHandle<object, unknown>],
      {
        attachHandler(handler) {
          attachedHandler = handler;
        },
      },
    );
    try {
      expect(attachedHandler).toBeDefined();
      const liveNow = Date.now();
      const firstDelivery = attachedHandler!({
        applicationId: 'app-1',
        environmentId: 'env-1',
        definitionId: slowJob.definition.id,
        instanceId: 'fixed',
        scheduledAt: new Date(liveNow).toISOString(),
        input: {},
        schedulerExecutionId: 'rivet:job.overlap-guard.v1:fixed:1',
      });
      await new Promise((resolve) => setTimeout(resolve, 15));
      // Second tick arrives while first is still running -> skipped cleanly without concurrent storm.
      await attachedHandler!({
        applicationId: 'app-1',
        environmentId: 'env-1',
        definitionId: slowJob.definition.id,
        instanceId: 'fixed',
        scheduledAt: new Date(liveNow + 60_000).toISOString(),
        input: {},
        schedulerExecutionId: 'rivet:job.overlap-guard.v1:fixed:2',
      });
      releaseOverlap();
      await firstDelivery;
      expect(totalExecutions).toBe(1);
      expect(maxConcurrent).toBe(1);
    } finally {
      await runtime.close();
    }
  });

  it('enforces overlap cancel-previous and maxRunAge expiry on ApplicationSchedule deliveries', async () => {
    const cancelSignals: AbortSignal[] = [];
    let releaseFirst!: () => void;
    const firstBlocked = new Promise<void>((resolve) => { releaseFirst = resolve; });
    let ranCount = 0;

    const cancelPrevJob = schedule(
      {
        id: 'job.cancel-prev-and-ttl.v1',
        every: '1m',
        overlap: 'cancel-previous',
        misfires: 'latest',
        maxRunAge: '30s',
        retry: { maxAttempts: 1, maximumAge: '5m' },
      },
      async (ctx) => {
        ranCount += 1;
        cancelSignals.push(ctx.signal);
        if (ranCount === 1) {
          await new Promise<void>((resolve) => {
            ctx.signal.addEventListener('abort', () => resolve(), { once: true });
            void firstBlocked.then(resolve);
          });
        }
        return { ranCount };
      },
    );

    const stateAuthority = createDeterministicApplicationScheduleStateAuthority();
    let attachedHandler: ((delivery: RivetScheduleInstanceFireDelivery) => Promise<void>) | undefined;
    const client: RivetScheduleActorClient = {
      applicationScheduleInstance: {
        getOrCreate() {
          return {
            async reconcile(request) {
              return { definitionId: request.definitionId, instanceId: request.instanceId, revision: request.revision, state: 'created' };
            },
            async remove(request) {
              return { definitionId: request.definitionId, instanceId: request.instanceId, revision: request.revision, state: 'removed', removed: true };
            },
            snapshot: async () => undefined,
          };
        },
      },
    };
    const baseNow = Date.now();
    const runtime = await createRivetApplicationScheduleRuntimeFromClient(
      client,
      {
        applicationId: 'app-1',
        environmentId: 'env-1',
        schedulerNodeId: 'provider.scheduler',
        stateAuthority,
        now: () => baseNow,
      },
      [cancelPrevJob as unknown as ApplicationScheduleHandle<object, unknown>],
      { attachHandler(handler) { attachedHandler = handler; } },
    );
    try {
      // 1. Stale occurrence older than maxRunAge (30s) expires without executing handler.
      const expiredReceipt = await runtime.dispatchDelivery({
        applicationId: 'app-1',
        environmentId: 'env-1',
        definitionId: cancelPrevJob.definition.id,
        instanceId: 'fixed',
        scheduledAt: new Date(baseNow - 45_000).toISOString(),
        input: {},
        schedulerExecutionId: 'rivet:job.cancel-prev-and-ttl.v1:fixed:expired',
      });
      expect(expiredReceipt.state).toBe('skipped');
      expect(expiredReceipt.attempts).toBe(0);
      expect(ranCount).toBe(0);

      // 2. overlap: 'cancel-previous' aborts the prior in-flight execution and runs the newer tick.
      const firstDelivery = attachedHandler!({
        applicationId: 'app-1',
        environmentId: 'env-1',
        definitionId: cancelPrevJob.definition.id,
        instanceId: 'fixed',
        scheduledAt: new Date(baseNow).toISOString(),
        input: {},
        schedulerExecutionId: 'rivet:job.cancel-prev-and-ttl.v1:fixed:1',
      });
      await new Promise((resolve) => setTimeout(resolve, 15));
      expect(ranCount).toBe(1);
      expect(cancelSignals[0]?.aborted).toBe(false);

      await attachedHandler!({
        applicationId: 'app-1',
        environmentId: 'env-1',
        definitionId: cancelPrevJob.definition.id,
        instanceId: 'fixed',
        scheduledAt: new Date(baseNow + 5_000).toISOString(),
        input: {},
        schedulerExecutionId: 'rivet:job.cancel-prev-and-ttl.v1:fixed:2',
      });
      expect(cancelSignals[0]?.aborted).toBe(true);
      expect(ranCount).toBe(2);
      releaseFirst();
      await firstDelivery;
    } finally {
      await runtime.close();
    }
  });

  it('periodic watchdog wakes and re-arms a schedule actor whose Rivet alarm was lost or stuck in the past', async () => {
    const harness = await createScheduleActorHarness();
    await harness.onMigrate();
    let reconcileCount = 0;
    const client: RivetScheduleActorClient = {
      applicationScheduleInstance: {
        getOrCreate() {
          return {
            async reconcile(request) {
              reconcileCount += 1;
              return harness.reconcile(request);
            },
            remove: (request) => harness.remove(request),
            snapshot: async () => undefined,
          };
        },
      },
    };
    const fixedJob = schedule(
      { id: 'job.watchdog-heal.v1', every: '1m', misfires: 'skip', maximumLateness: '60s' },
      async () => ({ healed: true }),
    );
    const stateAuthority = createDeterministicApplicationScheduleStateAuthority();
    const runtime = await createRivetApplicationScheduleRuntimeFromClient(
      client,
      {
        applicationId: 'app-1',
        environmentId: 'env-1',
        schedulerNodeId: 'provider.scheduler',
        stateAuthority,
        watchdogIntervalMs: 40,
      },
      [fixedJob as unknown as ApplicationScheduleHandle<object, unknown>],
    );
    try {
      expect(harness.mockSchedule.alarms.filter((a) => a.action === 'fire')).toHaveLength(1);

      // 1. Simulate Rivet dropping the alarm during a sleep serializeState failure.
      harness.mockSchedule.alarms.length = 0;
      expect(harness.mockSchedule.alarms).toHaveLength(0);

      const deadline = Date.now() + 2_000;
      while (harness.mockSchedule.alarms.filter((a) => a.action === 'fire').length === 0 && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      expect(harness.mockSchedule.alarms.filter((a) => a.action === 'fire')).toHaveLength(1);

      // 2. Simulate an alarm stuck >60s in the past; watchdog replaces it with a fresh live alarm.
      harness.mockSchedule.alarms.length = 0;
      harness.mockSchedule.alarms.push({ id: 'stuck-past', action: 'fire', runAt: Date.now() - 120_000 });
      const healDeadline = Date.now() + 2_000;
      while (
        harness.mockSchedule.alarms.some((a) => a.id === 'stuck-past')
        && Date.now() < healDeadline
      ) {
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      const healedAlarms = harness.mockSchedule.alarms.filter((a) => a.action === 'fire');
      expect(healedAlarms).toHaveLength(1);
      expect(healedAlarms[0]?.id).not.toBe('stuck-past');
    } finally {
      await runtime.close();
    }

    // Confirm watchdog timer is stopped cleanly on close().
    const reconcilesAtClose = reconcileCount;
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(reconcileCount).toBe(reconcilesAtClose);
    harness.close();
  });

  it('does not immediately stack retries when a schedule occurrence fails with ApplicationQueryBudgetExceededError', async () => {
    const harness = await createScheduleActorHarness();
    await harness.onMigrate();
    const client: RivetScheduleActorClient = {
      applicationScheduleInstance: {
        getOrCreate() {
          return {
            reconcile: (request) => harness.reconcile(request),
            remove: (request) => harness.remove(request),
            snapshot: async () => undefined,
          };
        },
      },
    };
    const budgetedJob = schedule(
      {
        id: 'job.budget-exceeded.v1',
        every: '1m',
        overlap: 'skip',
        retry: { maxAttempts: 3, maximumAge: '5m' },
      },
      async () => ({ ok: true }),
    );
    let attempts = 0;
    const stateAuthority = createDeterministicApplicationScheduleStateAuthority();
    const runtime = await createRivetApplicationScheduleRuntimeFromClient(
      client,
      {
        applicationId: 'app-1',
        environmentId: 'env-1',
        schedulerNodeId: 'provider.scheduler',
        stateAuthority,
        watchdogIntervalMs: 0,
        sleep: async () => {},
        occurrenceExecutor: async ({ admission }) => {
          attempts += 1;
          return {
            occurrenceId: `occ-${admission.attempt}`,
            definitionId: admission.definitionId,
            instanceId: admission.instanceId,
            scheduledAt: admission.scheduledAt,
            state: 'failed',
            attempts: admission.attempt,
            error: {
              name: 'ApplicationQueryBudgetExceededError',
              message: 'Application query ItemSummary.refresh snapshot exceeded its 60000ms execution budget.',
            },
          };
        },
      },
      [budgetedJob as unknown as ApplicationScheduleHandle<object, unknown>],
    );
    try {
      const receipt = await runtime.dispatchDelivery({
        applicationId: 'app-1',
        environmentId: 'env-1',
        definitionId: 'job.budget-exceeded.v1',
        instanceId: 'fixed',
        scheduledAt: new Date().toISOString(),
        input: {},
        schedulerExecutionId: 'rivet:job.budget-exceeded.v1:fixed:test',
      });
      expect(receipt.state).toBe('failed');
      expect(receipt.error?.name).toBe('ApplicationQueryBudgetExceededError');
      expect(attempts).toBe(1);
    } finally {
      await runtime.close();
      harness.close();
    }
  });

  it('classifies Rivet engine-restart, unknown-actor, pool-missing, and 5xx failures as transient while preserving ECONNREFUSED as non-transient at startup', () => {
    expect(isTransientScheduleActorError(new Error('Actor stopped before accepting the request.'))).toBe(true);
    expect(isTransientScheduleActorError(new Error('received request for unknown actor'))).toBe(true);
    expect(isTransientScheduleActorError(Object.assign(new Error('not found'), { code: 'actor.not_found' }))).toBe(true);
    expect(isTransientScheduleActorError(Object.assign(new Error('missing pool'), { code: 'pool.not_found' }))).toBe(true);
    expect(isTransientScheduleActorError(new Error('HTTP 503 Service Unavailable'))).toBe(true);
    expect(isTransientScheduleActorError(new Error('HTTP 502 Bad Gateway'))).toBe(true);
    expect(
      isTransientScheduleActorError(new Error('outer', { cause: new Error('received request for unknown actor') })),
    ).toBe(true);
    // Unreachable engine socket errors stay non-transient so attachRivetEngine handles full re-attachment at startup.
    expect(isTransientScheduleActorError(Object.assign(new Error('refused'), { code: 'ECONNREFUSED' }))).toBe(false);

    const cyclic: { message?: string; cause?: unknown } = { message: 'invalid schedule cron' };
    cyclic.cause = cyclic;
    expect(isTransientScheduleActorError(cyclic)).toBe(false);
    expect(
      isTransientScheduleActorError(Object.assign(new Error('budget exceeded'), { name: 'ApplicationQueryBudgetExceededError' })),
    ).toBe(false);
  });

  it('classifies a real AbortSignal.timeout DOMException (prototype getters) as transient', async () => {
    const signal = AbortSignal.timeout(1);
    const reason = await new Promise<unknown>((resolve) => {
      if (signal.aborted) {
        resolve(signal.reason);
        return;
      }
      signal.addEventListener('abort', () => resolve(signal.reason), { once: true });
    });
    expect(reason).toBeInstanceOf(DOMException);
    expect(isTransientScheduleActorError(reason)).toBe(true);
    expect(isTransientScheduleActorError(new Error('wrapped', { cause: reason }))).toBe(true);
  });

  it('does not schedule deferred convergence for permanent watchdog register failures', async () => {
    vi.useFakeTimers();
    const stderrLines: string[] = [];
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrLines.push(String(chunk));
      return true;
    });
    const harness = await createScheduleActorHarness();
    await harness.onMigrate();
    let failPermanently = false;
    let permanentReconcileCalls = 0;

    const client: RivetScheduleActorClient = {
      applicationScheduleInstance: {
        getOrCreate() {
          return {
            async reconcile(request) {
              if (failPermanently) {
                permanentReconcileCalls += 1;
                throw new Error('invalid schedule cron expression');
              }
              return harness.reconcile(request);
            },
            remove: (request) => harness.remove(request),
            snapshot: async () => undefined,
          };
        },
      },
    };

    const job = schedule(
      {
        id: 'job.permanent-watchdog-error.v1',
        every: '1m',
        overlap: 'skip',
      },
      async () => ({ ok: true }),
    );
    const stateAuthority = createDeterministicApplicationScheduleStateAuthority();
    const runtime = await createRivetApplicationScheduleRuntimeFromClient(
      client,
      {
        applicationId: 'app-1',
        environmentId: 'env-1',
        schedulerNodeId: 'provider.scheduler',
        stateAuthority,
        watchdogIntervalMs: 120_000,
      },
      [job as unknown as ApplicationScheduleHandle<object, unknown>],
    );

    try {
      failPermanently = true;

      // One watchdog tick (120s): recoverIsolated + registerFixed each hit the permanent error once (no retries).
      await vi.advanceTimersByTimeAsync(120_050);
      expect(stderrLines.some((line) => line.includes('archimancy-schedule-watchdog-register-failed'))).toBe(true);
      const callsAfterFirstWatchdog = permanentReconcileCalls;
      expect(callsAfterFirstWatchdog).toBe(2);

      // Advancing 90s (well past 1s/2s/4s/8s/16s/30s deferred backoffs, before next 120s watchdog tick)
      // must NOT trigger any deferred retry.
      await vi.advanceTimersByTimeAsync(90_000);
      expect(permanentReconcileCalls).toBe(callsAfterFirstWatchdog);
      expect(stderrLines.some((line) => line.includes('archimancy-schedule-register-deferred'))).toBe(false);
    } finally {
      await runtime.close();
      harness.close();
      stderrSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('keeps retrying after watchdog register failure on engine restart with fresh actor handles until converged, and cancels cleanly on close()', async () => {
    vi.useFakeTimers();
    const stderrLines: string[] = [];
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation((chunk) => {
      stderrLines.push(String(chunk));
      return true;
    });
    const harness = await createScheduleActorHarness();
    await harness.onMigrate();
    let engineDown = false;
    let getOrCreateCalls = 0;
    let failedReconcileCalls = 0;
    let succeededReconcileAfterOutage = 0;

    const client: RivetScheduleActorClient = {
      applicationScheduleInstance: {
        getOrCreate() {
          const handleId = ++getOrCreateCalls;
          return {
            async reconcile(request) {
              if (engineDown) {
                failedReconcileCalls += 1;
                throw new Error(
                  failedReconcileCalls % 2 === 1
                    ? 'Actor stopped before accepting the request.'
                    : 'received request for unknown actor',
                );
              }
              if (failedReconcileCalls > 0) {
                succeededReconcileAfterOutage += 1;
              }
              return harness.reconcile(request);
            },
            remove: (request) => harness.remove(request),
            snapshot: async () => (handleId > 0 ? undefined : undefined),
          };
        },
      },
    };

    const job = schedule(
      {
        id: 'job.restart-retry.v1',
        every: '1m',
        overlap: 'skip',
      },
      async () => ({ ok: true }),
    );
    const stateAuthority = createDeterministicApplicationScheduleStateAuthority();
    const runtime = await createRivetApplicationScheduleRuntimeFromClient(
      client,
      {
        applicationId: 'app-1',
        environmentId: 'env-1',
        schedulerNodeId: 'provider.scheduler',
        stateAuthority,
        watchdogIntervalMs: 120_000,
      },
      [job as unknown as ApplicationScheduleHandle<object, unknown>],
    );

    try {
      // Simulate engine restart on a fresh store AFTER initial healthy startup.
      engineDown = true;
      const getOrCreateBeforeOutage = getOrCreateCalls;

      // Trigger first watchdog tick (120s) plus retryTransientActorOp backoffs for both
      // recoverIsolated (50ms + 150ms) and registerFixed (50ms + 150ms).
      await vi.advanceTimersByTimeAsync(120_500);
      expect(stderrLines.some((line) => line.includes('archimancy-schedule-recovery-deferred'))).toBe(true);
      expect(stderrLines.some((line) => line.includes('archimancy-schedule-watchdog-register-failed'))).toBe(true);
      const failuresAfterWatchdog = failedReconcileCalls;
      expect(failuresAfterWatchdog).toBeGreaterThanOrEqual(3);

      // Advance through multiple deferred exponential backoff cycles (1s + 2s + 4s + 8s + 16s + 30s = 61s):
      // retries must continue well past any short retry limit without stalling.
      await vi.advanceTimersByTimeAsync(62_000);
      expect(failedReconcileCalls).toBeGreaterThan(failuresAfterWatchdog + 3);
      expect(stderrLines.some((line) => line.includes('archimancy-schedule-register-deferred'))).toBe(true);
      expect(getOrCreateCalls).toBeGreaterThan(getOrCreateBeforeOutage + 5);

      // Engine recovers: next deferred backoff tick converges cleanly with a fresh handle.
      engineDown = false;
      await vi.advanceTimersByTimeAsync(31_000);
      expect(succeededReconcileAfterOutage).toBeGreaterThanOrEqual(1);

      // Verify close() cancels all pending watchdog/deferred timers cleanly.
      engineDown = true;
      await runtime.close();
      const failuresAtClose = failedReconcileCalls;
      await vi.advanceTimersByTimeAsync(300_000);
      expect(failedReconcileCalls).toBe(failuresAtClose);
    } finally {
      await runtime.close();
      harness.close();
      stderrSpy.mockRestore();
      vi.useRealTimers();
    }
  });

  it('recovers persisted schedules with bounded parallelism, preserves result ordering, and validates recoveryConcurrency', async () => {
    const jobs = Array.from({ length: 24 }, (_, index) =>
      schedule(
        { id: `job.parallel-recovery-${String(index).padStart(2, '0')}.v1`, every: '5m' },
        async () => ({ ok: true }),
      ),
    );
    const stateAuthority = createDeterministicApplicationScheduleStateAuthority();
    for (let index = 0; index < jobs.length; index += 1) {
      const job = jobs[index]!;
      await stateAuthority.reconcile({
        definition: job.definition,
        instance: {
          id: 'fixed',
          revision: `rev-${index}`,
          every: '5m',
          timezone: 'UTC',
          enabled: true,
          input: {},
        },
      });
    }

    let inFlight = 0;
    let maxInFlight = 0;
    const client = {
      applicationScheduleInstance: {
        getOrCreate: () => ({
          reconcile: async (req: { readonly definitionId: string; readonly instanceId: string; readonly revision: string }) => {
            inFlight += 1;
            maxInFlight = Math.max(maxInFlight, inFlight);
            await new Promise((resolve) => setTimeout(resolve, 15));
            inFlight -= 1;
            return {
              definitionId: req.definitionId,
              instanceId: req.instanceId,
              revision: req.revision,
              state: 'created' as const,
            };
          },
          remove: async (req: { readonly definitionId: string; readonly instanceId: string; readonly revision: string }) => ({
            definitionId: req.definitionId,
            instanceId: req.instanceId,
            revision: req.revision,
            state: 'unchanged' as const,
            removed: false,
          }),
          snapshot: async () => undefined,
        }),
      },
    };

    for (const badConcurrency of [0, -1, 1.5, Number.NaN]) {
      await expect(
        createRivetApplicationScheduleRuntimeFromClient(
          client,
          {
            applicationId: 'app-1',
            environmentId: 'env-1',
            schedulerNodeId: 'provider.scheduler',
            stateAuthority,
            watchdogIntervalMs: 0,
            recoveryConcurrency: badConcurrency,
          },
          jobs as unknown as readonly ApplicationScheduleHandle<object, unknown>[],
        ),
      ).rejects.toThrow(/recoveryConcurrency/u);
    }

    const runtime = await createRivetApplicationScheduleRuntimeFromClient(
      client,
      {
        applicationId: 'app-1',
        environmentId: 'env-1',
        schedulerNodeId: 'provider.scheduler',
        stateAuthority,
        watchdogIntervalMs: 0,
        recoveryConcurrency: 4,
      },
      jobs as unknown as readonly ApplicationScheduleHandle<object, unknown>[],
    );
    try {
      expect(maxInFlight).toBeGreaterThan(1);
      expect(maxInFlight).toBeLessThanOrEqual(4);
      inFlight = 0;
      maxInFlight = 0;
      const recovered = await runtime.recover();
      expect(recovered.map((entry) => entry.definitionId)).toEqual(jobs.map((job) => job.definition.id));
      expect(maxInFlight).toBeGreaterThan(1);
      expect(maxInFlight).toBeLessThanOrEqual(4);
    } finally {
      await runtime.close();
    }
  });

  it('advances fixed schedule revision on non-cadence policy changes without watchdog revision conflicts', async () => {
    const initialHandle = schedule(
      { id: 'job.fixed-policy-update.v1', every: '5m', misfires: 'skip', overlap: 'skip' },
      async () => ({ ok: true }),
    );
    const updatedHandle = schedule(
      { id: 'job.fixed-policy-update.v1', every: '5m', misfires: 'latest', overlap: 'allow' },
      async () => ({ ok: true }),
    );
    const stateAuthority = createDeterministicApplicationScheduleStateAuthority();
    let lastProjectedRevision: string | undefined;
    const client: RivetScheduleActorClient = {
      applicationScheduleInstance: {
        getOrCreate: () => ({
          reconcile: async (req) => {
            const state = lastProjectedRevision === undefined
              ? 'created'
              : lastProjectedRevision === req.revision ? 'unchanged' : 'updated';
            lastProjectedRevision = req.revision;
            return {
              definitionId: req.definitionId,
              instanceId: req.instanceId,
              revision: req.revision,
              state,
            };
          },
          remove: async (req) => ({
            definitionId: req.definitionId,
            instanceId: req.instanceId,
            revision: req.revision,
            state: 'unchanged',
            removed: false,
          }),
          snapshot: async () => undefined,
        }),
      },
    };
    const stderrSpy = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
    vi.useFakeTimers();
    try {
      const runtime1 = await createRivetApplicationScheduleRuntimeFromClient(
        client,
        {
          applicationId: 'app-1',
          environmentId: 'env-1',
          schedulerNodeId: 'provider.scheduler',
          stateAuthority,
          watchdogIntervalMs: 0,
        },
        [initialHandle] as unknown as readonly ApplicationScheduleHandle<object, unknown>[],
      );
      await runtime1.close();
      const firstRecord = stateAuthority.records()[0];
      expect(firstRecord?.state).toBe('active');

      // Updating non-cadence fields (misfires, overlap) must advance revision cleanly
      // across startup and periodic watchdog sweeps instead of colliding on the old cadence-only hash.
      const runtime2 = await createRivetApplicationScheduleRuntimeFromClient(
        client,
        {
          applicationId: 'app-1',
          environmentId: 'env-1',
          schedulerNodeId: 'provider.scheduler',
          stateAuthority,
          watchdogIntervalMs: 120_000,
        },
        [updatedHandle] as unknown as readonly ApplicationScheduleHandle<object, unknown>[],
      );
      try {
        const secondRecord = stateAuthority.records()[0];
        expect(secondRecord?.state).toBe('active');
        expect(secondRecord?.revision).not.toBe(firstRecord?.revision);
        expect(await runtime2.registerFixed(updatedHandle as unknown as ApplicationScheduleHandle<object, unknown>))
          .toMatchObject({ state: 'unchanged', revision: secondRecord?.revision });

        await vi.advanceTimersByTimeAsync(121_000);
        const stderrLines = stderrSpy.mock.calls.map(([chunk]) => String(chunk));
        expect(stderrLines.some((line) => line.includes('archimancy-schedule-watchdog-register-failed'))).toBe(false);
        expect(stderrLines.some((line) => line.includes('conflicts with different desired state'))).toBe(false);
      } finally {
        await runtime2.close();
      }
    } finally {
      stderrSpy.mockRestore();
      vi.useRealTimers();
    }
  });
});
