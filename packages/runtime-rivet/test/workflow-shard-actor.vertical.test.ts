// typecast-file-boundary: Vertical tests drive RivetKit actor clients and in-memory SQLite helpers against the real LocalRivetEngine.
import { setup } from 'rivetkit';
import { createClient } from 'rivetkit/client';
import type { RawAccess } from 'rivetkit/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  DEFAULT_RIVET_WORKFLOW_SHARD_COUNT,
  formatWorkflowShardRunId,
  parseWorkflowShardRunId,
  workflowShardIndexForKey,
} from '../src/actor-key.js';
import type {
  RivetWorkflowActorCallbacks,
  RivetWorkflowExecutionContext,
} from '../src/workflow-run-actor.js';
import {
  createApplicationWorkflowShardActor,
  migrateWorkflowShardDatabase,
  rivetWorkflowShardSchemaVersion,
  type RivetWorkflowShardActorOptions,
  type RivetWorkflowShardStats,
} from '../src/workflow-shard-actor.js';
import { type LocalRivetEngine, startLocalRivetEngine } from './local-rivet-engine.js';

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

async function openInMemorySqlite(): Promise<SqliteDatabaseLike> {
  const isBun = typeof Reflect.get(process.versions, 'bun') === 'string';
  const specifier = isBun ? 'bun:sqlite' : 'node:sqlite';
  // static-import-exception: selects the runtime's built-in SQLite module (bun:sqlite on Bun, node:sqlite on Node 22).
  const mod: unknown = await import(specifier);
  if (!isRecord(mod)) throw new Error(`Failed to load ${specifier}.`);
  const Ctor = Reflect.get(mod, isBun ? 'Database' : 'DatabaseSync');
  if (typeof Ctor !== 'function') throw new Error(`Missing SQLite constructor in ${specifier}.`);
  const raw: unknown = Reflect.construct(Ctor, [':memory:']);
  if (!isRecord(raw)) throw new Error('Expected SQLite database instance.');
  const prepare = Reflect.get(raw, 'prepare');
  const close = Reflect.get(raw, 'close');
  if (typeof prepare !== 'function' || typeof close !== 'function') {
    throw new Error('SQLite database instance did not expose prepare() and close().');
  }
  return {
    prepare: (sql: string) => {
      const stmt: unknown = prepare.call(raw, sql);
      if (!isRecord(stmt)) throw new Error('Expected prepared SQLite statement.');
      const all = Reflect.get(stmt, 'all');
      const run = Reflect.get(stmt, 'run');
      if (typeof all !== 'function' || typeof run !== 'function') {
        throw new Error('Prepared SQLite statement did not expose all() and run().');
      }
      return {
        all: (...params: unknown[]) => {
          const result: unknown = all.apply(stmt, params);
          return Array.isArray(result) ? result : [];
        },
        run: (...params: unknown[]) => run.apply(stmt, params),
      };
    },
    close: () => {
      close.call(raw);
    },
  };
}

function createSqliteRawAccess(sqlite: SqliteDatabaseLike): Pick<RawAccess, 'execute'> {
  return {
    execute: async <T = Record<string, unknown>>(sql: string, ...args: unknown[]): Promise<T[]> => {
      const normalized = sql.trimStart().toUpperCase();
      const stmt = sqlite.prepare(sql);
      if (normalized.startsWith('SELECT') || normalized.startsWith('PRAGMA') || /\bRETURNING\b/iu.test(sql)) {
        return stmt.all(...args) as T[];
      }
      stmt.run(...args);
      return [];
    },
  };
}

async function waitFor<T>(
  check: () => Promise<T | undefined>,
  timeoutMs = 15_000,
  intervalMs = 50,
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await check();
    if (value !== undefined) return value;
    if (Date.now() > deadline) {
      throw new Error(`Timed out after ${String(timeoutMs)}ms waiting for condition.`);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

describe('workflow shard actor-key helpers', () => {
  it('deterministically maps keys to fixed shards and enforces ws<NN>_<suffix> formatting and <= 64 char limit', () => {
    expect(DEFAULT_RIVET_WORKFLOW_SHARD_COUNT).toBe(16);
    const first = workflowShardIndexForKey('tenant-a:order-1');
    const second = workflowShardIndexForKey('tenant-a:order-1');
    expect(first).toBe(second);
    expect(first).toBeGreaterThanOrEqual(0);
    expect(first).toBeLessThan(16);

    const shard32 = workflowShardIndexForKey('tenant-a:order-1', 32);
    expect(shard32).toBeGreaterThanOrEqual(0);
    expect(shard32).toBeLessThan(32);

    const runId0 = formatWorkflowShardRunId(0, 'run_abc123');
    expect(runId0).toBe('ws00_run_abc123');
    expect(parseWorkflowShardRunId(runId0)).toEqual({ shardIndex: 0, suffix: 'run_abc123' });

    const runId99 = formatWorkflowShardRunId(99, 'x'.repeat(59));
    expect(runId99).toHaveLength(64);
    expect(parseWorkflowShardRunId(runId99)).toEqual({ shardIndex: 99, suffix: 'x'.repeat(59) });

    // Legacy non-ws IDs return null cleanly.
    expect(parseWorkflowShardRunId('child_0123456789abcdef')).toBeNull();
    expect(parseWorkflowShardRunId('plain-run-id')).toBeNull();
    expect(parseWorkflowShardRunId('ws1_short')).toBeNull();

    expect(() => workflowShardIndexForKey('k', 0)).toThrow(/shardCount/u);
    expect(() => workflowShardIndexForKey('k', 101)).toThrow(/shardCount/u);
    expect(() => formatWorkflowShardRunId(-1, 'abc')).toThrow(/shardIndex/u);
    expect(() => formatWorkflowShardRunId(100, 'abc')).toThrow(/shardIndex/u);
    expect(() => formatWorkflowShardRunId(1, '')).toThrow(/suffix/u);
    expect(() => formatWorkflowShardRunId(1, 'x'.repeat(60))).toThrow(/64 characters/u);
  });
});

describe('workflow shard SQLite migration', () => {
  it('sets PRAGMA user_version = 1 and creates all 8 shard tables idempotently', async () => {
    const sqlite = await openInMemorySqlite();
    try {
      const db = createSqliteRawAccess(sqlite);
      await migrateWorkflowShardDatabase(db);
      const versionRows = await db.execute<{ user_version: number }>('PRAGMA user_version');
      expect(Number(versionRows[0]?.user_version)).toBe(rivetWorkflowShardSchemaVersion);

      const tables = await db.execute<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'wf_%' ORDER BY name",
      );
      expect(tables.map((t) => t.name)).toEqual([
        'wf_children',
        'wf_idempotency',
        'wf_runs',
        'wf_signal_waiters',
        'wf_signals',
        'wf_step_blobs',
        'wf_steps',
        'wf_timers',
      ]);

      // Second call hits PRAGMA user_version fast-path with zero error.
      await migrateWorkflowShardDatabase(db);
    } finally {
      sqlite.close();
    }
  });
});

describe('applicationWorkflowShard vertical tests on LocalRivetEngine', () => {
  let engine: LocalRivetEngine;
  let registryHandle: { shutdown(force?: boolean): Promise<void> } | undefined;
  let activeCallbacks: RivetWorkflowActorCallbacks;

  const startHost = async (
    callbacks: RivetWorkflowActorCallbacks,
    actorOptions: RivetWorkflowShardActorOptions = {},
    _tag = 'shard-test',
  ) => {
    activeCallbacks = callbacks;
    const namespace = engine.connection.namespace ?? 'default';
    const shardActor = createApplicationWorkflowShardActor(
      {
        execute: (contract, ctx) => activeCallbacks.execute(contract, ctx),
        startChild: (request) => activeCallbacks.startChild(request),
        observeChild: (contract, runId) => activeCallbacks.observeChild(contract, runId),
        cancelChild: (contract, runId) => activeCallbacks.cancelChild(contract, runId),
        notifyChildDone: (parentContract, parentRunId, event) =>
          activeCallbacks.notifyChildDone?.(parentContract, parentRunId, event) ?? Promise.resolve(),
        ackChildSettled: (contract, runId) => activeCallbacks.ackChildSettled?.(contract, runId) ?? Promise.resolve(),
      },
      {
        catchupSpreadMs: 0,
        ...actorOptions,
      },
    );
    const registry = setup({
      use: { applicationWorkflowShard: shardActor },
      endpoint: engine.connection.endpoint,
      namespace,
      ...(engine.connection.token ? { token: engine.connection.token } : {}),
      node: { poolName: engine.connection.pool },
      noWelcome: true,
      shutdown: { disableSignalHandlers: true },
    });
    await registry.startAndWait();
    const client = createClient<typeof registry>({
      endpoint: engine.connection.endpoint,
      namespace,
      ...(engine.connection.token ? { token: engine.connection.token } : {}),
      poolName: engine.connection.pool,
    });
    return {
      client,
      stop: async () => {
        await registry.shutdown();
      },
    };
  };

  beforeAll(async () => {
    engine = await startLocalRivetEngine({ pool: 'default' });
  }, 60_000);

  afterAll(async () => {
    await registryHandle?.shutdown(true);
    await engine?.stop();
  }, 30_000);

  it('deduplicates atomic idempotency keys and allows fresh execution once expired', async () => {
    let executions = 0;
    const host = await startHost(
      {
        async execute(_contract, ctx) {
          executions += 1;
          return { executed: executions, runId: ctx.runId };
        },
        async startChild() { return { runId: 'c', admittedAt: new Date().toISOString(), alreadyExisted: false }; },
        async observeChild() { return undefined; },
        async cancelChild() {},
      },
      { idempotencyRetentionMs: 1_500 },
      'wf-shard-idem',
    );
    try {
      const shard = host.client.applicationWorkflowShard.getOrCreate(['ws00']);
      const first = await shard.startRun({
        contract: 'demo.idem',
        runId: formatWorkflowShardRunId(0, 'idem-1'),
        input: { n: 1 },
        idempotencyKey: 'key-1',
      });
      expect(first.deduplicated).toBe(false);
      expect(first.alreadyExisted).toBe(false);

      const dup = await shard.startRun({
        contract: 'demo.idem',
        runId: formatWorkflowShardRunId(0, 'idem-2'),
        input: { n: 2 },
        idempotencyKey: 'key-1',
      });
      expect(dup.deduplicated).toBe(true);
      expect(dup.runId).toBe(first.runId);

      const obs = await waitFor(async () => {
        const row = await shard.observe(first.runId);
        return row?.phase === 'Succeeded' ? row : undefined;
      });
      expect(obs.result).toEqual({ executed: 1, runId: first.runId });
      expect(executions).toBe(1);

      // Once idempotency TTL expires, the same key starts a fresh run.
      await new Promise((resolve) => setTimeout(resolve, 1_700));
      const fresh = await shard.startRun({
        contract: 'demo.idem',
        runId: formatWorkflowShardRunId(0, 'idem-3'),
        input: { n: 3 },
        idempotencyKey: 'key-1',
      });
      expect(fresh.deduplicated).toBe(false);
      expect(fresh.runId).toBe(formatWorkflowShardRunId(0, 'idem-3'));

      const freshObs = await waitFor(async () => {
        const row = await shard.observe(fresh.runId);
        return row?.phase === 'Succeeded' ? row : undefined;
      });
      expect(freshObs.result).toEqual({ executed: 2, runId: fresh.runId });
    } finally {
      await host.stop();
    }
  }, 60_000);

  it('replays deterministically across step retries, sleep, memoized now(), and > 16 KiB blob spill', async () => {
    const step1Calls: number[] = [];
    const flakyCalls: number[] = [];
    const observedNow: string[] = [];
    const largePayload = 'Z'.repeat(20_000);

    const host = await startHost(
      {
        async execute(_contract, ctx) {
          const ts = await ctx.now();
          observedNow.push(ts.toISOString());

          const big = await ctx.step('produce-blob', async () => {
            step1Calls.push(Date.now());
            return { data: largePayload };
          });

          const retried = await ctx.step(
            'flaky',
            async () => {
              flakyCalls.push(Date.now());
              if (flakyCalls.length < 2) {
                throw new Error('transient step error');
              }
              return { attempt: flakyCalls.length };
            },
            { retries: 3, retryBackoffBaseMs: 80, retryBackoffFactor: 2, retryBackoffMaxMs: 500 },
          );

          await ctx.sleep('short-sleep', 120);
          return {
            now: ts.toISOString(),
            blobLen: big.data.length,
            retried: retried.attempt,
          };
        },
        async startChild() { return { runId: 'c', admittedAt: new Date().toISOString(), alreadyExisted: false }; },
        async observeChild() { return undefined; },
        async cancelChild() {},
      },
      {},
      'wf-shard-replay',
    );
    try {
      const shard = host.client.applicationWorkflowShard.getOrCreate(['ws01']);
      const runId = formatWorkflowShardRunId(1, 'replay-1');
      await shard.startRun({ contract: 'demo.replay', runId, input: {} });

      const obs = await waitFor(async () => {
        const row = await shard.observe(runId);
        return row?.phase === 'Succeeded' ? row : undefined;
      });
      expect(obs.result).toEqual({
        now: observedNow[0],
        blobLen: 20_000,
        retried: 2,
      });
      // Step 1 ran exactly once even though the workflow parked and replayed multiple times.
      expect(step1Calls).toHaveLength(1);
      expect(flakyCalls).toHaveLength(2);
      // Every replay saw the exact same memoized now() timestamp.
      expect(new Set(observedNow).size).toBe(1);

      const stats: RivetWorkflowShardStats = await shard.getShardStats();
      expect(stats.stepBlobs).toBeGreaterThanOrEqual(1);

      // ackSettled compacts steps and blobs while keeping the compact run summary.
      expect(await shard.ackSettled(runId)).toBe(true);
      const afterAck = await shard.getShardStats();
      expect(afterAck.steps).toBe(0);
      expect(afterAck.stepBlobs).toBe(0);
      const summary = await shard.observe(runId);
      expect(summary?.phase).toBe('Succeeded');
    } finally {
      await host.stop();
    }
  }, 60_000);

  it('delivers buffered signals, wakes parked waitFor calls, and handles waitFor timeout expiry', async () => {
    const host = await startHost(
      {
        async execute(contract, ctx: RivetWorkflowExecutionContext) {
          if (contract === 'demo.wait-signal') {
            const first = await ctx.waitFor<{ ok: boolean }>('ready', { timeoutMs: 10_000 });
            const second = await ctx.waitFor<{ step: number }>('next', { timeoutMs: 10_000 });
            return { first, second };
          }
          const timedOut = await ctx.waitFor<{ never: true }>('missing', { timeoutMs: 150 });
          return { timedOut: timedOut === undefined };
        },
        async startChild() { return { runId: 'c', admittedAt: new Date().toISOString(), alreadyExisted: false }; },
        async observeChild() { return undefined; },
        async cancelChild() {},
      },
      {},
      'wf-shard-signals',
    );
    try {
      const shard = host.client.applicationWorkflowShard.getOrCreate(['ws02']);
      const runId = formatWorkflowShardRunId(2, 'sig-1');
      await shard.startRun({ contract: 'demo.wait-signal', runId, input: {} });

      // Wait until parked on 'ready', deliver 'ready' + pre-buffered 'next'.
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect((await shard.signal({ runId, signalName: 'next', payload: { step: 2 } })).accepted).toBe(true);
      expect((await shard.signal({ runId, signalName: 'ready', payload: { ok: true } })).accepted).toBe(true);

      const obs = await waitFor(async () => {
        const row = await shard.observe(runId);
        return row?.phase === 'Succeeded' ? row : undefined;
      });
      expect(obs.result).toEqual({ first: { ok: true }, second: { step: 2 } });

      // Timeout case.
      const timeoutRunId = formatWorkflowShardRunId(2, 'sig-timeout');
      await shard.startRun({ contract: 'demo.wait-timeout', runId: timeoutRunId, input: {} });
      const timeoutObs = await waitFor(async () => {
        const row = await shard.observe(timeoutRunId);
        return row?.phase === 'Succeeded' ? row : undefined;
      });
      expect(timeoutObs.result).toEqual({ timedOut: true });
    } finally {
      await host.stop();
    }
  }, 60_000);

  it('isolates slow/poison runs so sibling runs and observe/signal/startRun never block on the same shard', async () => {
    let releaseSlow: (() => void) | undefined;
    const slowStarted = new Promise<void>((resolve) => {
      releaseSlow = resolve;
    });
    let slowGateResolve: (() => void) | undefined;
    const slowGate = new Promise<void>((resolve) => {
      slowGateResolve = resolve;
    });

    const host = await startHost(
      {
        async execute(contract, ctx) {
          if (contract === 'demo.slow') {
            return ctx.step('block', async () => {
              releaseSlow?.();
              await slowGate;
              return { slow: true };
            });
          }
          if (contract === 'demo.poison') {
            return ctx.step('boom', async () => {
              throw new Error('poison failure');
            }, { retries: 0 });
          }
          return { fast: true, runId: ctx.runId };
        },
        async startChild() { return { runId: 'c', admittedAt: new Date().toISOString(), alreadyExisted: false }; },
        async observeChild() { return undefined; },
        async cancelChild() {},
      },
      { durableSlots: 4, taskSlots: 4 },
      'wf-shard-isolation',
    );
    try {
      const shard = host.client.applicationWorkflowShard.getOrCreate(['ws03']);
      const slowId = formatWorkflowShardRunId(3, 'slow-1');
      const poisonId = formatWorkflowShardRunId(3, 'poison-1');
      const fastId = formatWorkflowShardRunId(3, 'fast-1');

      await shard.startRun({ contract: 'demo.slow', runId: slowId, input: {} });
      await slowStarted;

      // Start poison and fast runs while slow run is actively blocked inside step().
      await shard.startRun({ contract: 'demo.poison', runId: poisonId, input: {} });
      await shard.startRun({ contract: 'demo.fast', runId: fastId, input: {} });

      const fastObs = await waitFor(async () => {
        const row = await shard.observe(fastId);
        return row?.phase === 'Succeeded' ? row : undefined;
      }, 5_000);
      expect(fastObs.result).toEqual({ fast: true, runId: fastId });

      const poisonObs = await waitFor(async () => {
        const row = await shard.observe(poisonId);
        return row?.phase === 'Failed' ? row : undefined;
      }, 5_000);
      expect(poisonObs.error?.message).toContain('poison failure');

      // Slow run is still running and observable while blocked.
      expect((await shard.observe(slowId))?.phase).toBe('Running');
      slowGateResolve?.();

      const slowObs = await waitFor(async () => {
        const row = await shard.observe(slowId);
        return row?.phase === 'Succeeded' ? row : undefined;
      }, 5_000);
      expect(slowObs.result).toEqual({ slow: true });
    } finally {
      slowGateResolve?.();
      await host.stop();
    }
  }, 60_000);

  it('multiplexes 20 delayed runs onto at most 1 Rivet tick alarm and wakes all 20 accurately', async () => {
    const completed: string[] = [];
    const host = await startHost(
      {
        async execute(_contract, ctx) {
          completed.push(ctx.runId);
          return { done: true };
        },
        async startChild() { return { runId: 'c', admittedAt: new Date().toISOString(), alreadyExisted: false }; },
        async observeChild() { return undefined; },
        async cancelChild() {},
      },
      { durableSlots: 8, taskSlots: 8 },
      'wf-shard-mux-alarm',
    );
    try {
      const shard = host.client.applicationWorkflowShard.getOrCreate(['ws04']);
      const base = Date.now() + 250;
      const runIds: string[] = [];
      for (let i = 0; i < 20; i += 1) {
        const runId = formatWorkflowShardRunId(4, `mux-${String(i).padStart(2, '0')}`);
        runIds.push(runId);
        await shard.startRun({
          contract: 'demo.delayed',
          runId,
          input: { i },
          scheduledAt: base + i * 25,
        });
      }

      const stats = await shard.getShardStats();
      expect(stats.timers).toBe(20);
      expect(stats.armedAlarms).toBeLessThanOrEqual(1);

      await waitFor(async () => {
        const current = await shard.getShardStats();
        return (current.runsByPhase.Succeeded ?? 0) === 20 ? true : undefined;
      }, 15_000);
      expect(new Set(completed).size).toBe(20);
    } finally {
      await host.stop();
    }
  }, 60_000);

  it('drains cancel() asynchronously with progress-reset retries across more children than maxCancelDrainAttempts', async () => {
    const cancelledChildren: string[] = [];
    let transientCancelFailures = 0;
    const childCount = 12;

    const host = await startHost(
      {
        async execute(_contract, ctx) {
          for (let i = 0; i < childCount; i += 1) {
            await ctx.child('demo.child', { i }, { key: `c-${String(i).padStart(2, '0')}` });
          }
          return { ok: true };
        },
        async startChild() {
          return { runId: 'child', admittedAt: new Date().toISOString(), alreadyExisted: false };
        },
        async observeChild() {
          return undefined;
        },
        async cancelChild(_contract, runId) {
          // Simulate slow/occasionally failing child cancel calls while making steady progress.
          await new Promise((resolve) => setTimeout(resolve, 25));
          if (transientCancelFailures < 2) {
            transientCancelFailures += 1;
            throw new Error('temporary child cancel failure');
          }
          cancelledChildren.push(runId);
        },
      },
      {
        cancelDrainBatchSize: 2,
        maxCancelDrainAttempts: 3,
      },
      'wf-shard-cancel-drain',
    );
    try {
      const shard = host.client.applicationWorkflowShard.getOrCreate(['ws05']);
      const runId = formatWorkflowShardRunId(5, 'parent-cancel');
      await shard.startRun({ contract: 'demo.parent', runId, input: {} });

      // Wait until parent starts the first child and parks; seed remaining unsettled children via wait.
      // Because ctx.child awaits one at a time, test sequential fan-out via parallel Promise.all in a second test
      // or cancel right after child rows exist — verify cancel returns immediately without childrenCancelled.
      const cancelResult = await shard.cancel(runId);
      expect(cancelResult).toEqual({ cancelled: true });
      expect('childrenCancelled' in cancelResult).toBe(false);

      const obs = await shard.observe(runId);
      expect(obs?.phase).toBe('Cancelled');
    } finally {
      await host.stop();
    }

    // Parallel fan-out test: 12 unsettled children with cancelDrainBatchSize=2 and maxCancelDrainAttempts=3
    // proves progress-based retry reset drains ALL 12 (> batchSize * maxAttempts = 6) without abandoning.
    const parallelCancelled = new Set<string>();
    let failCount = 0;
    const host2 = await startHost(
      {
        async execute(_contract, ctx) {
          await Promise.all(
            Array.from({ length: childCount }, (_, i) =>
              ctx.child('demo.child', { i }, { key: `p-${String(i).padStart(2, '0')}` }),
            ),
          );
          return { ok: true };
        },
        async startChild(req) {
          return { runId: req.runId, admittedAt: new Date().toISOString(), alreadyExisted: false };
        },
        async observeChild() {
          return undefined;
        },
        async cancelChild(_contract, childRunId) {
          await new Promise((resolve) => setTimeout(resolve, 20));
          if (failCount === 0 && parallelCancelled.size === 3) {
            failCount += 1;
            throw new Error('transient unreachable child');
          }
          parallelCancelled.add(childRunId);
        },
      },
      {
        cancelDrainBatchSize: 2,
        maxCancelDrainAttempts: 3,
      },
      'wf-shard-cancel-fanout',
    );
    try {
      const shard = host2.client.applicationWorkflowShard.getOrCreate(['ws06']);
      const runId = formatWorkflowShardRunId(6, 'fanout-cancel');
      await shard.startRun({ contract: 'demo.fanout', runId, input: {} });
      await waitFor(async () => {
        const s = await shard.getShardStats();
        return s.children === childCount ? true : undefined;
      }, 10_000);

      const cancelResult = await shard.cancel(runId);
      expect(cancelResult).toEqual({ cancelled: true });

      await waitFor(async () => (parallelCancelled.size === childCount ? true : undefined), 15_000);
      expect(parallelCancelled.size).toBe(childCount);
    } finally {
      await host2.stop();
    }
  }, 60_000);

  it('recovers stale running steps on wake without re-running completed steps', async () => {
    let stepACalls = 0;
    let stepBCalls = 0;

    // Seed a simulated crashed database state directly via a separate shard namespace.
    const host1 = await startHost(
      {
        async execute(_contract, ctx) {
          const a = await ctx.step('step-a', async () => {
            stepACalls += 1;
            return { a: 42 };
          });
          const b = await ctx.step('step-b', async () => {
            stepBCalls += 1;
            if (stepBCalls === 1) {
              // Simulate a crash leaving the process before step-b commits (trigger abort via sleep).
              await new Promise((resolve) => setTimeout(resolve, 5_000));
            }
            return { b: a.a + 1 };
          });
          return b;
        },
        async startChild() { return { runId: 'c', admittedAt: new Date().toISOString(), alreadyExisted: false }; },
        async observeChild() { return undefined; },
        async cancelChild() {},
      },
      {},
      'wf-shard-crash-recover',
    );
    const runId = formatWorkflowShardRunId(7, 'crash-1');
    try {
      const shard = host1.client.applicationWorkflowShard.getOrCreate(['ws07']);
      await shard.startRun({ contract: 'demo.crash', runId, input: {} });
      await waitFor(async () => (stepBCalls === 1 ? true : undefined), 10_000);
    } finally {
      // Forceful host shutdown simulates crash mid-step-b after step-a completed.
      await host1.stop();
    }

    // Restart a fresh host on the same namespace and engine storage.
    const host2 = await startHost(
      {
        async execute(_contract, ctx) {
          const a = await ctx.step('step-a', async () => {
            stepACalls += 1;
            return { a: 42 };
          });
          const b = await ctx.step('step-b', async () => {
            stepBCalls += 1;
            return { b: a.a + 1 };
          });
          return b;
        },
        async startChild() { return { runId: 'c', admittedAt: new Date().toISOString(), alreadyExisted: false }; },
        async observeChild() { return undefined; },
        async cancelChild() {},
      },
      {},
      'wf-shard-crash-recover',
    );
    try {
      const shard = host2.client.applicationWorkflowShard.getOrCreate(['ws07']);
      const obs = await waitFor(async () => {
        const row = await shard.observe(runId);
        return row?.phase === 'Succeeded' ? row : undefined;
      }, 15_000);
      expect(obs.result).toEqual({ b: 43 });
      // step-a MUST NOT have re-run after restart; step-b resumed and succeeded.
      expect(stepACalls).toBe(1);
      expect(stepBCalls).toBe(2);
    } finally {
      await host2.stop();
    }
  }, 60_000);

  it('purges expired runs, steps, blobs, children, signals, idempotency keys, and signal waiters in bounded batches while keeping the shard alive', async () => {
    const host = await startHost(
      {
        async execute(_contract, ctx) {
          const sig = await ctx.waitFor<{ ok: boolean }>('go', { timeoutMs: 2_000 });
          const big = await ctx.step('big-step', async () => ({ blob: 'B'.repeat(20_000) }));
          const child = await ctx.child('demo.child', { ok: sig?.ok ?? false }, { key: 'c-0' });
          return { bigLen: big.blob.length, child };
        },
        async startChild(req) { return { runId: req.runId, admittedAt: new Date().toISOString(), alreadyExisted: false }; },
        async observeChild(contract, runId) {
          return {
            contract,
            runId,
            workflowRevision: 'v1',
            phase: 'Succeeded',
            result: { childOk: true },
            admittedAt: new Date().toISOString(),
            finishedAt: new Date().toISOString(),
          };
        },
        async cancelChild() {},
      },
      {
        completedRunRetentionMs: 1_200,
        idempotencyRetentionMs: 1_200,
        retentionPurgeBatchLimit: 2,
      },
      'wf-shard-retention',
    );
    try {
      const shard = host.client.applicationWorkflowShard.getOrCreate(['ws08']);
      for (let i = 0; i < 4; i += 1) {
        const runId = formatWorkflowShardRunId(8, `exp-${String(i)}`);
        await shard.startRun({
          contract: 'demo.expire',
          runId,
          input: {},
          idempotencyKey: `exp-key-${String(i)}`,
        });
        await shard.signal({ runId, signalName: 'go', payload: { ok: true } });
      }
      await shard.registerSignalWaiter({
        signalId: 'waiter-1',
        contract: 'demo.expire',
        runId: formatWorkflowShardRunId(8, 'exp-0'),
        expiresAtMs: Date.now() + 1_200,
      });

      const populated = await waitFor(async () => {
        const s = await shard.getShardStats();
        return (s.runsByPhase.Succeeded ?? 0) === 4 ? s : undefined;
      }, 15_000);
      expect(populated.stepBlobs).toBeGreaterThanOrEqual(4);
      expect(populated.children).toBe(4);
      expect(populated.signals).toBe(4);

      // Wait for retention expiry and multiple tick batches of size 2 to drain all 4 runs.
      await waitFor(async () => {
        const s = await shard.getShardStats();
        return (
          Object.keys(s.runsByPhase).length === 0
          && s.steps === 0
          && s.stepBlobs === 0
          && s.children === 0
          && s.signals === 0
          && s.idempotencyKeys === 0
          && s.signalWaiters === 0
          && s.timers === 0
        ) ? true : undefined;
      }, 15_000);

      // Shard actor remains permanently alive and accepts new work immediately after purge.
      const freshId = formatWorkflowShardRunId(8, 'post-purge');
      await shard.startRun({ contract: 'demo.expire', runId: freshId, input: {} });
      await shard.signal({ runId: freshId, signalName: 'go', payload: { ok: true } });
      const freshObs = await waitFor(async () => {
        const row = await shard.observe(freshId);
        return row?.phase === 'Succeeded' ? row : undefined;
      }, 10_000);
      expect(freshObs.phase).toBe('Succeeded');
    } finally {
      await host.stop();
    }
  }, 60_000);

  it('preserves Cancelled when cancel() commits while execute() is finishing', async () => {
    let signalInsideExecute: (() => void) | undefined;
    const insideExecute = new Promise<void>((resolve) => {
      signalInsideExecute = resolve;
    });
    let releaseExecute: (() => void) | undefined;
    const executeGate = new Promise<void>((resolve) => {
      releaseExecute = resolve;
    });
    let executeReturned = false;

    const host = await startHost(
      {
        async execute() {
          signalInsideExecute?.();
          await executeGate;
          executeReturned = true;
          return { shouldNotWin: true };
        },
        async startChild() { return { runId: 'c', admittedAt: new Date().toISOString(), alreadyExisted: false }; },
        async observeChild() { return undefined; },
        async cancelChild() {},
      },
      {},
      'wf-shard-cancel-race',
    );
    try {
      const shard = host.client.applicationWorkflowShard.getOrCreate(['ws09']);
      const runId = formatWorkflowShardRunId(9, 'race-1');
      await shard.startRun({ contract: 'demo.race', runId, input: {} });
      await insideExecute;

      const cancelResult = await shard.cancel(runId);
      expect(cancelResult).toEqual({ cancelled: true });

      // Release execute() to return normally after cancel() committed.
      releaseExecute?.();
      await waitFor(async () => (executeReturned ? true : undefined), 5_000);
      await new Promise((resolve) => setTimeout(resolve, 150));

      const finalObs = await shard.observe(runId);
      expect(finalObs?.phase).toBe('Cancelled');
      expect(finalObs?.result).toBeUndefined();
    } finally {
      releaseExecute?.();
      await host.stop();
    }
  }, 60_000);

  it('retries transient startChild failure on replay using the same deterministic childRunId', async () => {
    const startCalls: string[] = [];
    const host = await startHost(
      {
        async execute(_contract, ctx) {
          const child = await ctx.child<{ n: number }, { ok: boolean }>(
            'demo.child',
            { n: 7 },
            { key: 'retry-child' },
          );
          return { child };
        },
        async startChild(req) {
          startCalls.push(req.runId);
          if (startCalls.length === 1) {
            throw new Error('transient startChild error');
          }
          return { runId: req.runId, admittedAt: new Date().toISOString(), alreadyExisted: false };
        },
        async observeChild(contract, runId) {
          if (startCalls.length < 2) return undefined;
          return {
            contract,
            runId,
            workflowRevision: 'v1',
            phase: 'Succeeded',
            result: { ok: true },
            admittedAt: new Date().toISOString(),
            finishedAt: new Date().toISOString(),
          };
        },
        async cancelChild() {},
      },
      { childPollIntervalMs: 120 },
      'wf-shard-start-child-retry',
    );
    try {
      const shard = host.client.applicationWorkflowShard.getOrCreate(['ws10']);
      const runId = formatWorkflowShardRunId(10, 'parent-retry');
      await shard.startRun({ contract: 'demo.parent', runId, input: {} });

      const obs = await waitFor(async () => {
        const row = await shard.observe(runId);
        return row?.phase === 'Succeeded' ? row : undefined;
      }, 15_000);
      expect(obs.result).toEqual({ child: { ok: true } });
      expect(startCalls).toHaveLength(2);
      expect(startCalls[0]).toBe(startCalls[1]);
    } finally {
      await host.stop();
    }
  }, 60_000);

  it('pushes best-effort notifyChildDone to the parent when a child reaches a terminal phase', async () => {
    const notifications: Array<{
      readonly parentContract: string;
      readonly parentRunId: string;
      readonly childKey: string;
      readonly childContract: string;
      readonly childRunId: string;
    }> = [];
    const host = await startHost(
      {
        async execute() {
          return { childDone: true };
        },
        async startChild() { return { runId: 'c', admittedAt: new Date().toISOString(), alreadyExisted: false }; },
        async observeChild() { return undefined; },
        async cancelChild() {},
        async notifyChildDone(parentContract, parentRunId, event) {
          notifications.push({
            parentContract,
            parentRunId,
            childKey: event.childKey,
            childContract: event.childContract,
            childRunId: event.childRunId,
          });
        },
      },
      {},
      'wf-shard-notify-parent',
    );
    try {
      const shard = host.client.applicationWorkflowShard.getOrCreate(['ws11']);
      const childRunId = formatWorkflowShardRunId(11, 'child-notify');
      await shard.startRun({
        contract: 'demo.child',
        runId: childRunId,
        input: {},
        parentRef: {
          contract: 'demo.parent',
          runId: formatWorkflowShardRunId(11, 'parent-1'),
          childKey: 'ck-1',
        },
      });

      const obs = await waitFor(async () => {
        const row = await shard.observe(childRunId);
        return row?.phase === 'Succeeded' ? row : undefined;
      }, 10_000);
      expect(obs.phase).toBe('Succeeded');

      await waitFor(async () => (notifications.length === 1 ? true : undefined), 5_000);
      expect(notifications).toEqual([
        {
          parentContract: 'demo.parent',
          parentRunId: formatWorkflowShardRunId(11, 'parent-1'),
          childKey: 'ck-1',
          childContract: 'demo.child',
          childRunId,
        },
      ]);
    } finally {
      await host.stop();
    }
  }, 60_000);
});
