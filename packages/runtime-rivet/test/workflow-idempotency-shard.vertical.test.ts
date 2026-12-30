// typecast-file-boundary: narrow in-memory SQLite and fake Rivet client harnesses test sharded idempotency deterministically.
import { applicationWorkflowProviderAdmissionMetadata } from '@archimancy/archimancy/workflow-runtime';
import type { RawAccess } from 'rivetkit/db';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createRivetHostRegistry } from '../src/host.js';
import {
  createApplicationWorkflowIdempotencyShardActor,
  defaultRivetWorkflowIdempotencyShardCount,
  rivetWorkflowIdempotencyLookupKey,
  rivetWorkflowIdempotencyShardIndex,
  rivetWorkflowIdempotencyShardKey,
  sweepExpiredWorkflowIdempotencyEntries,
} from '../src/workflow-idempotency-shard-actor.js';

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
  let chain: Promise<unknown> = Promise.resolve();
  return {
    execute,
    transaction: async <T>(fn: (tx: Pick<RawAccess, 'execute'>) => Promise<T>) => {
      const next = chain.then(() => fn({ execute }), () => fn({ execute }));
      chain = next.then(() => undefined, () => undefined);
      return next;
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object';
}

interface ShardInternals {
  readonly migrate: (db: ReturnType<typeof createRawAccess>) => Promise<void>;
  readonly lookup: (c: Record<string, unknown>, lookupKey: string) => Promise<{ readonly runId: string; readonly admittedAt: string; readonly expiresAt: number } | undefined>;
  readonly resolveOrAdmit: (c: Record<string, unknown>, req: Record<string, unknown>) => Promise<{ readonly runId: string; readonly admittedAt: string; readonly replayed: boolean; readonly expiresAt: number }>;
  readonly sweepExpired: (c: Record<string, unknown>) => Promise<{ readonly deleted: number; readonly hasMore: boolean }>;
}

function getShardInternals(def: unknown): ShardInternals {
  if (!isRecord(def)) throw new Error('Expected shard actor definition.');
  const cfg = Reflect.get(def, 'config');
  const dbCfg = isRecord(cfg) ? Reflect.get(cfg, 'db') : undefined;
  const actions = isRecord(cfg) ? Reflect.get(cfg, 'actions') : undefined;
  const migrate = isRecord(dbCfg) ? Reflect.get(dbCfg, 'onMigrate') : undefined;
  const lookup = isRecord(actions) ? Reflect.get(actions, 'lookup') : undefined;
  const resolveOrAdmit = isRecord(actions) ? Reflect.get(actions, 'resolveOrAdmit') : undefined;
  const sweepExpired = isRecord(actions) ? Reflect.get(actions, 'sweepExpired') : undefined;
  if (
    typeof migrate !== 'function'
    || typeof lookup !== 'function'
    || typeof resolveOrAdmit !== 'function'
    || typeof sweepExpired !== 'function'
  ) {
    throw new Error('Expected shard actor hooks.');
  }
  return {
    migrate: migrate as ShardInternals['migrate'],
    lookup: lookup as ShardInternals['lookup'],
    resolveOrAdmit: resolveOrAdmit as ShardInternals['resolveOrAdmit'],
    sweepExpired: sweepExpired as ShardInternals['sweepExpired'],
  };
}

// Shared fake Rivet client for workflow-runtime dual-read & direct-ID caching tests.
const shardStores = new Map<string, Map<string, { readonly runId: string; readonly admittedAt: string; readonly expiresAt: number }>>();
const legacyStores = new Map<string, { readonly runId: string; readonly admittedAt: string; readonly expiresAt: number }>();
const startedRuns = new Map<string, { readonly runId: string; readonly admittedAt: string }>();
const shardGetOrCreateKeys: string[] = [];
const shardGetForIdCalls: string[] = [];
let legacyGetOrCreateCalls = 0;
let legacyGetCalls = 0;

function makeNotFoundError(key: string): Error {
  return Object.assign(new Error(`Actor not found: ${key}`), { group: 'actor', code: 'not_found', statusCode: 404 });
}

function makeShardHandle(shardKey: string) {
  let store = shardStores.get(shardKey);
  if (!store) {
    store = new Map();
    shardStores.set(shardKey, store);
  }
  return {
    async resolve() {
      return `shard-actor-id:${shardKey}`;
    },
    async lookup(lookupKey: string) {
      const entry = store.get(lookupKey);
      if (!entry || entry.expiresAt <= Date.now()) return undefined;
      return entry;
    },
    async resolveOrAdmit(req: {
      readonly lookupKey: string;
      readonly candidateRunId: string;
      readonly replayWindowSeconds: number;
      readonly admittedAt?: string;
      readonly expiresAt?: number;
    }) {
      const now = Date.now();
      const existing = store.get(req.lookupKey);
      if (existing && existing.expiresAt > now) {
        return { ...existing, replayed: true };
      }
      const next = {
        runId: req.candidateRunId,
        admittedAt: req.admittedAt ?? new Date(now).toISOString(),
        expiresAt: req.expiresAt && req.expiresAt > now ? req.expiresAt : now + req.replayWindowSeconds * 1_000,
      };
      store.set(req.lookupKey, next);
      return { ...next, replayed: false };
    },
  };
}

vi.mock('../src/host.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/host.js')>();
  return {
    ...actual,
    acquireRivetClient: () => ({
      client: {
        applicationWorkflowIdempotencyShard: {
          getOrCreate(key: string[]) {
            const joined = key.join(':');
            shardGetOrCreateKeys.push(joined);
            return makeShardHandle(joined);
          },
          getForId(actorId: string) {
            shardGetForIdCalls.push(actorId);
            const shardKey = actorId.replace(/^shard-actor-id:/u, '');
            return makeShardHandle(shardKey);
          },
        },
        applicationWorkflowIdempotency: {
          getOrCreate() {
            legacyGetOrCreateCalls += 1;
            throw new Error('Legacy applicationWorkflowIdempotency.getOrCreate must never be called');
          },
          get(key: string[]) {
            legacyGetCalls += 1;
            const joined = key.join('/');
            return {
              async resolve() {
                if (!legacyStores.has(joined)) throw makeNotFoundError(joined);
                return `legacy-id:${joined}`;
              },
              async lookup() {
                return legacyStores.get(joined);
              },
            };
          },
          getForId(actorId: string) {
            const joined = actorId.replace(/^legacy-id:/u, '');
            return {
              async lookup() {
                return legacyStores.get(joined);
              },
            };
          },
        },
        applicationWorkflowRun: {
          getOrCreate(key: string[]) {
            const joined = key.join('/');
            return {
              async startRun(req: { readonly runId: string }) {
                const existing = startedRuns.get(joined);
                if (existing) return existing;
                const created = { runId: req.runId, admittedAt: new Date().toISOString() };
                startedRuns.set(joined, created);
                return created;
              },
            };
          },
        },
      },
      release: async () => undefined,
    }),
  };
});

import { boundRivetActorKey } from '../src/actor-key.js';
import { createRivetWorkflowRuntime } from '../src/workflow-runtime.js';

describe('Rivet sharded workflow idempotency actors', () => {
  beforeEach(() => {
    shardStores.clear();
    legacyStores.clear();
    startedRuns.clear();
    shardGetOrCreateKeys.length = 0;
    shardGetForIdCalls.length = 0;
    legacyGetOrCreateCalls = 0;
    legacyGetCalls = 0;
  });

  it('maps 200 distinct workflow keys deterministically into at most 32 fixed shards with direct getForId caching', async () => {
    const runtime = createRivetWorkflowRuntime({
      endpoint: 'http://127.0.0.1:6420',
      namespace: 'default',
      pool: 'workflows',
    });

    const runIds = new Set<string>();
    for (let i = 0; i < 200; i += 1) {
      const handle = await runtime.start(
        'neutral.order.v1',
        { i },
        { idempotencyKey: `idem-${i}`, [applicationWorkflowProviderAdmissionMetadata]: `adm-${i}` },
      );
      runIds.add(handle.id);
    }

    expect(runIds.size).toBe(200);
    expect(legacyGetOrCreateCalls).toBe(0);
    expect(new Set(shardGetOrCreateKeys).size).toBeLessThanOrEqual(defaultRivetWorkflowIdempotencyShardCount);
    // Each shard is resolved at most once via getOrCreate and reused via getForId.
    expect(shardGetOrCreateKeys.length).toBe(new Set(shardGetOrCreateKeys).size);
    expect(shardGetForIdCalls.length).toBeGreaterThanOrEqual(400);

    // Deterministic shard indexing matches expectations.
    expect(rivetWorkflowIdempotencyShardIndex('neutral.order.v1', 'idem-42')).toBe(
      rivetWorkflowIdempotencyShardIndex('neutral.order.v1', 'idem-42'),
    );
    expect(rivetWorkflowIdempotencyShardKey(7)).toEqual(['__shard__', '7']);
  });

  it('deduplicates concurrent resolveOrAdmit calls and performs bounded SQLite TTL sweeps without destroying the shard', async () => {
    const sqlite = await openInMemorySqlite();
    const baseMs = Date.parse('2026-12-01T00:00:00.000Z');
    vi.useFakeTimers();
    try {
      vi.setSystemTime(baseMs);
      const db = createRawAccess(sqlite);
      const shard = getShardInternals(
        createApplicationWorkflowIdempotencyShardActor({
          sleepTimeoutMs: 10_000,
          sweepBatchLimit: 5,
          sweepIntervalMs: 60_000,
        }),
      );
      await shard.migrate(db);
      const scheduled: { readonly at: number; readonly action: string }[] = [];
      const schedule = {
        list: async () => scheduled.map((s) => ({ action: s.action, runAt: s.at })),
        at: async (at: number, action: string) => { scheduled.push({ at, action }); return `sw-${scheduled.length}`; },
      };
      const destroy = vi.fn();

      // Concurrent duplicate admissions serialize on the same lookupKey.
      const lookupKey = rivetWorkflowIdempotencyLookupKey('neutral.job.v1', 'dup-key');
      const [first, second] = await Promise.all([
        shard.resolveOrAdmit(
          { actorId: 'shard-0', db, schedule, destroy },
          { lookupKey, candidateRunId: 'run-a', replayWindowSeconds: 60 },
        ),
        shard.resolveOrAdmit(
          { actorId: 'shard-0', db, schedule, destroy },
          { lookupKey, candidateRunId: 'run-b', replayWindowSeconds: 60 },
        ),
      ]);
      expect(first.runId).toBe(second.runId);
      expect([first.replayed, second.replayed].sort()).toEqual([false, true]);

      // Seed 12 expired rows and 3 live rows.
      for (let i = 0; i < 12; i += 1) {
        await shard.resolveOrAdmit(
          { actorId: 'shard-0', db, schedule, destroy },
          { lookupKey: `expired-${i}`, candidateRunId: `old-${i}`, replayWindowSeconds: 30 },
        );
      }
      for (let i = 0; i < 3; i += 1) {
        await shard.resolveOrAdmit(
          { actorId: 'shard-0', db, schedule, destroy },
          { lookupKey: `live-${i}`, candidateRunId: `live-run-${i}`, replayWindowSeconds: 300 },
        );
      }

      vi.setSystemTime(baseMs + 90_000);
      expect(await shard.sweepExpired({ actorId: 'shard-0', db, schedule, destroy })).toEqual({ deleted: 5, hasMore: true });
      expect(await shard.sweepExpired({ actorId: 'shard-0', db, schedule, destroy })).toEqual({ deleted: 5, hasMore: true });
      expect(await shard.sweepExpired({ actorId: 'shard-0', db, schedule, destroy })).toEqual({ deleted: 3, hasMore: false }); // 12 expired + dup-key
      expect(await shard.sweepExpired({ actorId: 'shard-0', db, schedule, destroy })).toEqual({ deleted: 0, hasMore: false });
      expect(destroy).not.toHaveBeenCalled();

      // All 3 live rows survive the sweep.
      for (let i = 0; i < 3; i += 1) {
        expect(await shard.lookup({ actorId: 'shard-0', db, schedule, destroy }, `live-${i}`)).toMatchObject({
          runId: `live-run-${i}`,
        });
      }
      expect(await sweepExpiredWorkflowIdempotencyEntries(db, { nowMs: baseMs + 90_000, limit: 5 })).toEqual({
        deleted: 0,
        hasMore: false,
      });
    } finally {
      vi.useRealTimers();
      sqlite.close();
    }
  });

  it('dual-reads live legacy per-key actors on rolling upgrade, skips expired legacy entries, and never creates legacy actors', async () => {
    const now = Date.now();
    const liveLegacyKey = boundRivetActorKey(['neutral.legacy.v1', 'idem-live']).join('/');
    const expiredLegacyKey = boundRivetActorKey(['neutral.legacy.v1', 'idem-expired']).join('/');
    const admLegacyKey = boundRivetActorKey(['neutral.legacy.v1', '__admission__:adm-legacy']).join('/');
    const waiterLegacyKey = boundRivetActorKey(['__signal_waiter__', 'sig-legacy']).join('/');

    legacyStores.set(liveLegacyKey, {
      runId: 'legacy-run-live',
      admittedAt: new Date(now - 5_000).toISOString(),
      expiresAt: now + 60_000,
    });
    legacyStores.set(expiredLegacyKey, {
      runId: 'legacy-run-expired',
      admittedAt: new Date(now - 120_000).toISOString(),
      expiresAt: now - 1_000,
    });
    legacyStores.set(admLegacyKey, {
      runId: 'legacy-run-adm',
      admittedAt: new Date(now - 5_000).toISOString(),
      expiresAt: now + 60_000,
    });
    legacyStores.set(waiterLegacyKey, {
      runId: JSON.stringify({ contract: 'neutral.waiter.v1', runId: 'waiter-run-1' }),
      admittedAt: new Date(now - 5_000).toISOString(),
      expiresAt: now + 60_000,
    });

    const runtime = createRivetWorkflowRuntime({
      endpoint: 'http://127.0.0.1:6420',
      namespace: 'default',
      pool: 'workflows',
    });

    // Live legacy idempotency key is honored and mirrored into the shard.
    const liveHandle = await runtime.start('neutral.legacy.v1', {}, { idempotencyKey: 'idem-live' });
    expect(liveHandle.id).toBe('legacy-run-live');
    expect(legacyGetOrCreateCalls).toBe(0);

    // Second duplicate hits the shard directly (zero extra legacy lookup).
    const callsBeforeRepeat = legacyGetCalls;
    const liveRepeat = await runtime.start('neutral.legacy.v1', {}, { idempotencyKey: 'idem-live' });
    expect(liveRepeat.id).toBe('legacy-run-live');
    expect(legacyGetCalls).toBe(callsBeforeRepeat);

    // Expired legacy record is NOT resurrected.
    const freshHandle = await runtime.start('neutral.legacy.v1', {}, { idempotencyKey: 'idem-expired' });
    expect(freshHandle.id).not.toBe('legacy-run-expired');

    // Read-only lookups also dual-read live legacy actors cleanly.
    expect(await runtime.findRunByAdmissionId?.('neutral.legacy.v1', 'adm-legacy')).toBe('legacy-run-adm');
    expect(await runtime.lookupSignalWaiter?.('sig-legacy')).toEqual({
      contract: 'neutral.waiter.v1',
      runId: 'waiter-run-1',
    });
    expect(await runtime.findRunByAdmissionId?.('neutral.legacy.v1', 'missing-adm')).toBeUndefined();
    expect(legacyGetOrCreateCalls).toBe(0);
  });

  it('registers both legacy applicationWorkflowIdempotency and new applicationWorkflowIdempotencyShard on workflows role', () => {
    const registry = createRivetHostRegistry(
      { endpoint: 'http://127.0.0.1:6420', namespace: 'default', pool: 'workflows' },
      'default',
      'workflows',
      async () => undefined,
      { execute: async () => ({ phase: 'Succeeded', result: {} }), startChild: async () => ({ runId: 'c', admittedAt: new Date().toISOString(), alreadyExisted: false }), observeChild: async () => undefined, cancelChild: async () => undefined },
      async () => undefined,
      {},
    );
    const config = Reflect.get(registry, 'config');
    const actors = isRecord(config) ? Reflect.get(config, 'use') : undefined;
    expect(isRecord(actors) && 'applicationWorkflowIdempotency' in actors).toBe(true);
    expect(isRecord(actors) && 'applicationWorkflowIdempotencyShard' in actors).toBe(true);
  });
});
