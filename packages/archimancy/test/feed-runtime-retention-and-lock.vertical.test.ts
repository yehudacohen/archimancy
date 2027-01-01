// typecast-file-boundary: Neutral feed admission fixture and ephemeral PostgreSQL test harness.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { installApplicationInvocationAdmissionResolver } from '@archimancy/client';
import type { ApplicationAdmissionInvocationContextV1 } from '@archimancy/core';
import { type } from 'arktype';
import postgres from 'postgres';
import { describe, expect, it } from 'vitest';
import { localApplicationFrameworkPostgresSchema } from '../../compiler/src/local-framework-schema.js';
import {
  type ApplicationFeedFetchResult,
  type ApplicationFeedResyncPage,
  createApplicationFeedRuntime,
  createDeterministicApplicationFeedStore,
} from '../src/application-feed.js';
import { feed } from '../src/application-feed-declaration.js';
import {
  ApplicationFeedLockContentionError,
  applicationFeedInternalAdmission,
  createApplicationFeedWorker,
  createPostgresApplicationFeedStore,
} from '../src/feed-runtime.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';

interface NeutralItem {
  readonly id: string;
  readonly value: number;
}

const hasLocalPostgres =
  spawnSync('which', ['initdb'], { stdio: 'ignore' }).status === 0
  && spawnSync('which', ['pg_ctl'], { stdio: 'ignore' }).status === 0;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Could not allocate ephemeral TCP port.'));
        return;
      }
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

function testAdmission(operationId: string): ApplicationAdmissionInvocationContextV1 {
  return {
    apiVersion: 'archimancy.admission/v1',
    principal: {
      id: 'neutral-poller',
      kind: 'service',
      identity: { id: 'neutral-poller', kind: 'service', issuer: 'test', subject: 'neutral-poller' },
      authenticationMethod: 'test',
      audience: ['neutral-feeds'],
      trustedContextDigest: 'sha256:neutral-poller',
      catalogRevision: 'v1',
      authorityRevision: 'v1',
      admittedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    },
    authorityRevision: 'v1',
    trustedContext: { values: {}, digest: 'sha256:neutral-poller' },
    operation: { id: operationId, transport: 'schedule' },
    correlationId: 'neutral-feed-test',
  };
}

function neutralFeedDefinition(id: string, items: NeutralItem[]) {
  return feed(id, {
    item: type({ id: 'string', value: 'number' }),
    key: (item) => item.id,
    poll: {
      async fetch({ cursor }): Promise<ApplicationFeedFetchResult<NeutralItem>> {
        const start = cursor === undefined ? 0 : Number(cursor);
        const page = items.slice(start, start + 2);
        return { items: page, cursor: String(start + page.length), more: start + page.length < items.length };
      },
    },
    resync: {
      async page(): Promise<ApplicationFeedResyncPage<NeutralItem>> {
        return { items: [], cursor: String(items.length), done: true };
      },
    },
    async handle() {},
  }).definition;
}

describe('application.feed out-of-lock retention and bounded cursor lock timeout', () => {
  it('keeps a committed poll page intact when out-of-lock pruneHandled throws', async () => {
    const admission = testAdmission('archimancy://feeds/neutral.prune-best-effort.v1/operations/poll');
    const dispose = installApplicationInvocationAdmissionResolver(() => admission);
    const errorSpy = (console.error as { mockRestore?: () => void });
    const originalError = console.error;
    const logged: string[] = [];
    console.error = (...args: unknown[]) => {
      logged.push(args.map((arg) => String(arg)).join(' '));
    };
    try {
      const base = createDeterministicApplicationFeedStore();
      let openTransactions = 0;
      let pruneAttempts = 0;
      const store: typeof base = {
        ...base,
        transaction(feedId, work) {
          return base.transaction(feedId, async (tx) => {
            openTransactions += 1;
            try {
              return await work(tx);
            } finally {
              openTransactions -= 1;
            }
          });
        },
        async pruneHandled() {
          expect(openTransactions).toBe(0);
          pruneAttempts += 1;
          throw Object.assign(new Error('retention delete failed'), { code: '57014' });
        },
      };
      const items: NeutralItem[] = [{ id: 'n1', value: 1 }, { id: 'n2', value: 2 }, { id: 'n3', value: 3 }];
      const runtime = createApplicationFeedRuntime({
        definition: neutralFeedDefinition('neutral.prune-best-effort.v1', items),
        store,
      });

      const polled = await runtime.poll();
      expect(polled).toMatchObject({ generation: 1, phase: 'polling', cursor: '3', pages: 2, handled: 3 });
      expect(pruneAttempts).toBe(1);
      expect(await runtime.state()).toMatchObject({ cursor: '3', generation: 1 });
      expect(logged.some((line) => line.includes('archimancy.feed.pruneFailed'))).toBe(true);
    } finally {
      console.error = originalError;
      void errorSpy;
      dispose();
    }
  });

  it('sets bounded lock_timeout before FOR UPDATE and surfaces 55P03 as retryable FEED_CURSOR_LOCK_CONTENTION', async () => {
    const queries: Array<{ readonly sql: string; readonly params: readonly unknown[] }> = [];
    const tx: ApplicationPostgresTransactionSql = {
      async unsafe(query, params = []) {
        queries.push({ sql: query, params });
        if (query.includes('FOR UPDATE OF c')) {
          throw Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' });
        }
        return [];
      },
      json: (value) => value,
    };
    const sql: ApplicationPostgresSql = {
      async unsafe(query, params = []) {
        queries.push({ sql: query, params });
        return [];
      },
      begin: (operation) => operation(tx),
      async end() {},
    };
    const store = createPostgresApplicationFeedStore({ sql, cursorLockTimeoutMs: 1234 });

    await expect(store.transaction('neutral.contention.v1', async (feedTx) => {
      await feedTx.lock();
    })).rejects.toMatchObject({
      name: 'ApplicationFeedLockContentionError',
      code: 'FEED_CURSOR_LOCK_CONTENTION',
      retryable: true,
    });
    expect(queries[0]).toEqual({
      sql: 'SELECT pg_catalog.set_config($1, $2, true)',
      params: ['lock_timeout', '1234ms'],
    });
    expect(queries.some((entry) => entry.sql.includes('FOR UPDATE OF c'))).toBe(true);
  });

  it('executes pruneHandled outside cursor locks in bounded per-table ctid batches', async () => {
    let handledBatches = 0;
    let versionsBatches = 0;
    const queries: Array<{ readonly sql: string; readonly params: readonly unknown[] }> = [];
    const sql: ApplicationPostgresSql = {
      async unsafe(query, params = []) {
        queries.push({ sql: query, params });
        return [];
      },
      async begin(operation) {
        const tx: ApplicationPostgresTransactionSql = {
          async unsafe(query, params = []) {
            queries.push({ sql: query, params });
            if (query.includes('archimancy_feed_handled')) {
              handledBatches += 1;
              // Always return a full batch so handled exhausts its own maxBatches budget.
              return [{ '?column?': 1 }, { '?column?': 1 }];
            }
            if (query.includes('archimancy_feed_versions')) {
              versionsBatches += 1;
              return [{ '?column?': 1 }, { '?column?': 1 }];
            }
            return [];
          },
          json: (value) => value,
        };
        return operation(tx);
      },
      async end() {},
    };

    const store = createPostgresApplicationFeedStore({ sql, pruneBatchSize: 2, pruneMaxBatches: 3 });
    await store.pruneHandled?.('neutral.batched.v1', {
      belowGeneration: 2,
      aboveGeneration: 2,
      generation: 2,
      handledBefore: new Date('2026-01-01T00:00:00.000Z'),
    });

    // Each table gets its own independent pruneMaxBatches=3 budget so a handled backlog never starves versions.
    expect(handledBatches).toBe(3);
    expect(versionsBatches).toBe(3);
    expect(queries.some((entry) => entry.sql.includes('archimancy_feed_cursors'))).toBe(false);
    expect(queries.some((entry) => entry.sql.includes('FOR UPDATE'))).toBe(false);
    const deleteQueries = queries.filter((entry) => entry.sql.includes('WITH doomed AS'));
    expect(deleteQueries.length).toBeGreaterThanOrEqual(2);
    // Split single-range deletes never combine predicates with OR.
    expect(deleteQueries.every((entry) => !/\bOR\b/u.test(entry.sql))).toBe(true);
    expect(deleteQueries.some((entry) => entry.sql.includes('generation < $2') && entry.sql.includes('LIMIT $3'))).toBe(true);
    expect(queries.some((entry) => entry.params.includes('statement_timeout'))).toBe(true);
  });

  it('deletes prior-generation, future-generation, and expired current-generation rows with separate single-range queries', async () => {
    const deleteQueries: Array<{ readonly sql: string; readonly params: readonly unknown[] }> = [];
    const sql: ApplicationPostgresSql = {
      async unsafe() {
        return [];
      },
      async begin(operation) {
        const tx: ApplicationPostgresTransactionSql = {
          async unsafe(query, params = []) {
            if (query.includes('WITH doomed AS')) {
              deleteQueries.push({ sql: query, params });
              // Return fewer rows than batchSize (1 < 10) so all split range queries execute once.
              return [{ '?column?': 1 }];
            }
            return [];
          },
          json: (value) => value,
        };
        return operation(tx);
      },
      async end() {},
    };

    const cutoff = new Date('2026-01-01T00:00:00.000Z');
    const store = createPostgresApplicationFeedStore({ sql, pruneBatchSize: 10, pruneMaxBatches: 5 });
    await store.pruneHandled?.('neutral.split.v1', {
      belowGeneration: 2,
      aboveGeneration: 4,
      generation: 3,
      handledBefore: cutoff,
    });

    expect(deleteQueries).toHaveLength(5);
    expect(deleteQueries.every((entry) => !/\bOR\b/u.test(entry.sql))).toBe(true);
    expect(deleteQueries[0]?.sql).toContain('archimancy_feed_handled');
    expect(deleteQueries[0]?.sql).toContain('generation < $2');
    expect(deleteQueries[0]?.params).toEqual(['neutral.split.v1', 2, 10]);
    expect(deleteQueries[1]?.sql).toContain('archimancy_feed_handled');
    expect(deleteQueries[1]?.sql).toContain('generation > $2');
    expect(deleteQueries[1]?.params).toEqual(['neutral.split.v1', 4, 10]);
    expect(deleteQueries[2]?.sql).toContain('archimancy_feed_handled');
    expect(deleteQueries[2]?.sql).toContain('generation = $2 AND handled_at < $3::timestamptz');
    expect(deleteQueries[2]?.params).toEqual(['neutral.split.v1', 3, cutoff.toISOString(), 10]);
    expect(deleteQueries[3]?.sql).toContain('archimancy_feed_versions');
    expect(deleteQueries[3]?.sql).toContain('generation < $2');
    expect(deleteQueries[3]?.params).toEqual(['neutral.split.v1', 2, 10]);
    expect(deleteQueries[4]?.sql).toContain('archimancy_feed_versions');
    expect(deleteQueries[4]?.sql).toContain('generation > $2');
    expect(deleteQueries[4]?.params).toEqual(['neutral.split.v1', 4, 10]);

    // Without aboveGeneration, the future-generation deletes are omitted cleanly.
    deleteQueries.length = 0;
    await store.pruneHandled?.('neutral.split-no-upper.v1', {
      belowGeneration: 2,
      generation: 2,
      handledBefore: cutoff,
    });
    expect(deleteQueries).toHaveLength(3);
    expect(deleteQueries.every((entry) => !entry.sql.includes('generation >'))).toBe(true);
  });

  it('exposes retryable FEED_CURSOR_LOCK_CONTENTION contract and builds signed worker admissions cleanly', async () => {
    const secret = 'neutral-feed-worker-secret-32-bytes!';
    const admission = testAdmission('archimancy://feeds/neutral.worker-503.v1/operations/poll');
    const definition = neutralFeedDefinition('neutral.worker-503.v1', [{ id: 'a', value: 1 }]);
    const worker = createApplicationFeedWorker({
      definition,
      databaseUrl: 'postgres://unused@127.0.0.1:1/unused',
      internalSecret: secret,
    });
    try {
      const contention = new ApplicationFeedLockContentionError(
        definition.id,
        5_000,
        Object.assign(new Error('lock timeout'), { code: '55P03' }),
      );
      expect(contention.code).toBe('FEED_CURSOR_LOCK_CONTENTION');
      expect(contention.retryable).toBe(true);
      const envelope = await applicationFeedInternalAdmission(secret).sign(admission);
      expect(typeof envelope).toBe('string');
    } finally {
      await worker.close();
    }
  });

  it.runIf(hasLocalPostgres)('runs bounded out-of-lock pruning while cursor FOR UPDATE is held and fails fast on lock_timeout in real PostgreSQL 17', async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'archimancy-feed-lock-pg-'));
    const dataDir = join(workDir, 'data');
    const logPath = join(workDir, 'postgres.log');
    const port = await freePort();
    let locker: ReturnType<typeof postgres> | undefined;
    let contender: ReturnType<typeof postgres> | undefined;
    let pruner: ReturnType<typeof postgres> | undefined;
    let started = false;
    try {
      execFileSync('initdb', ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--no-locale'], { stdio: 'ignore' });
      execFileSync('pg_ctl', ['-D', dataDir, '-l', logPath, '-o', `-p ${port} -h 127.0.0.1 -k ''`, '-w', 'start'], { stdio: 'ignore' });
      started = true;
      const url = `postgres://postgres@127.0.0.1:${port}/postgres`;
      locker = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
      contender = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
      pruner = postgres(url, { max: 1, prepare: false, onnotice: () => {} });

      await locker.unsafe(localApplicationFrameworkPostgresSchema());
      const feedId = 'neutral.real-pg-feed.v1';
      await locker.unsafe(`INSERT INTO archimancy_feed_cursors (feed, generation, phase, cursor) VALUES ($1, 2, 'polling', '10')`, [feedId]);
      await locker.unsafe(`INSERT INTO archimancy_feed_generations (feed, generation, reason, completed_at) VALUES ($1, 2, 'initial', now())`, [feedId]);
      // 5 expired rows and 1 fresh row.
      for (let i = 0; i < 5; i += 1) {
        await locker.unsafe(
          `INSERT INTO archimancy_feed_handled (feed, generation, key, digest, handled_at) VALUES ($1, 2, $2, $3, '2020-01-01T00:00:00Z')`,
          [feedId, `old-${i}`, `sha256:old-${i}`],
        );
      }
      await locker.unsafe(
        `INSERT INTO archimancy_feed_handled (feed, generation, key, digest, handled_at) VALUES ($1, 2, 'fresh', 'sha256:fresh', now())`,
        [feedId],
      );

      let releaseLock!: () => void;
      let markLocked!: () => void;
      const lockHeld = new Promise<void>((resolve) => { markLocked = resolve; });
      const waitRelease = new Promise<void>((resolve) => { releaseLock = resolve; });
      const holdingTx = locker.begin(async (tx) => {
        await tx.unsafe(`SELECT feed FROM archimancy_feed_cursors WHERE feed = $1 FOR UPDATE`, [feedId]);
        markLocked();
        await waitRelease;
      });
      await lockHeld;

      try {
        // 1. Contender fails fast (~250ms) with retryable FEED_CURSOR_LOCK_CONTENTION instead of waiting 180s.
        const contenderStore = createPostgresApplicationFeedStore({
          sql: contender as unknown as ApplicationPostgresSql,
          cursorLockTimeoutMs: 250,
        });
        const lockStartedAt = Date.now();
        await expect(contenderStore.transaction(feedId, (tx) => tx.lock())).rejects.toMatchObject({
          code: 'FEED_CURSOR_LOCK_CONTENTION',
          retryable: true,
        });
        expect(Date.now() - lockStartedAt).toBeLessThan(5_000);

        // 2. Out-of-lock pruning completes immediately while the cursor row is FOR UPDATE locked,
        //    and respects pruneBatchSize * pruneMaxBatches (2 * 2 = 4 of 5 old rows deleted).
        const prunerStore = createPostgresApplicationFeedStore({
          sql: pruner as unknown as ApplicationPostgresSql,
          pruneBatchSize: 2,
          pruneMaxBatches: 2,
        });
        const cutoff = new Date('2025-01-01T00:00:00Z');
        await prunerStore.pruneHandled?.(feedId, { belowGeneration: 2, aboveGeneration: 2, generation: 2, handledBefore: cutoff });
        const remainingAfterFirst = await pruner.unsafe(
          `SELECT count(*)::int AS n FROM archimancy_feed_handled WHERE feed = $1 AND key LIKE 'old-%'`,
          [feedId],
        );
        expect(remainingAfterFirst[0]?.n).toBe(1);

        // Second tick drains the final expired row while leaving the fresh row untouched.
        await prunerStore.pruneHandled?.(feedId, { belowGeneration: 2, aboveGeneration: 2, generation: 2, handledBefore: cutoff });
        const keysLeft = await pruner.unsafe(`SELECT key FROM archimancy_feed_handled WHERE feed = $1 ORDER BY key`, [feedId]);
        expect(keysLeft.map((row) => row.key)).toEqual(['fresh']);
      } finally {
        releaseLock();
        await holdingTx;
      }
    } finally {
      await Promise.allSettled([locker?.end({ timeout: 2 }), contender?.end({ timeout: 2 }), pruner?.end({ timeout: 2 })]);
      if (started) {
        try { execFileSync('pg_ctl', ['-D', dataDir, 'stop', '-m', 'immediate'], { stdio: 'ignore' }); } catch {}
      }
      rmSync(workDir, { recursive: true, force: true });
    }
  }, 60_000);
});
