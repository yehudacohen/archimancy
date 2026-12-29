// typecast-file-boundary: Neutral feed abort/cancellation tests and ephemeral PostgreSQL verification.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationAdmissionInvocationContextV1 } from '@archimancy/core';
import { type } from 'arktype';
import postgres from 'postgres';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it } from 'vitest';
import { localApplicationFrameworkPostgresSchema } from '../../compiler/src/local-framework-schema.js';
import { createApplicationPostgresSqlFromNative } from '../../runtime-postgres/src/native-sql.js';
import { feed } from '../src/application-feed-declaration.js';
import {
  applicationFeedInternalAdmission,
  createApplicationFeedWorker,
  createPostgresApplicationFeedStore,
} from '../src/feed-runtime.js';
import {
  type ApplicationPostgresSql,
  type ApplicationPostgresTransactionSql,
  runWithPostgresQueryCancelSignal,
} from '../src/postgres-runtime-contract.js';
import { runWithRelationalQueryAbortSignal } from '../src/relational-runtime.js';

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
      id: 'neutral-feed-caller',
      kind: 'service',
      identity: { id: 'neutral-feed-caller', kind: 'service', issuer: 'test', subject: 'neutral-feed-caller' },
      authenticationMethod: 'test',
      audience: ['neutral-feeds'],
      trustedContextDigest: 'sha256:neutral-feed-caller',
      catalogRevision: 'v1',
      authorityRevision: 'v1',
      admittedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 600_000).toISOString(),
    },
    authorityRevision: 'v1',
    trustedContext: { values: {}, digest: 'sha256:neutral-feed-caller' },
    operation: { id: operationId, transport: 'schedule' },
    correlationId: 'neutral-feed-abort-test',
  };
}

describe('application.feed server-side PostgreSQL abort and timeout cancellation', () => {
  it('sets transaction-local statement_timeout alongside lock_timeout without transaction_timeout when a relational budget is active', async () => {
    const recorded: Array<{ readonly sql: string; readonly params: readonly unknown[] }> = [];
    const tx: ApplicationPostgresTransactionSql = {
      async unsafe(query, params = []) {
        recorded.push({ sql: query, params });
        if (query.includes('FOR UPDATE OF c')) {
          throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
        }
        return [];
      },
      json: (value) => value,
    };
    const sql: ApplicationPostgresSql = {
      async unsafe(query, params = []) {
        recorded.push({ sql: query, params });
        return [];
      },
      begin: (operation) => operation(tx),
      async end() {},
    };

    const store = createPostgresApplicationFeedStore({ sql, cursorLockTimeoutMs: 1_500 });
    const controller = new AbortController();

    await expect(
      runWithRelationalQueryAbortSignal(
        controller.signal,
        () => store.transaction('neutral.statement-timeout.v1', (feedTx) => feedTx.lock()),
        Date.now() + 4_000,
      ),
    ).rejects.toMatchObject({ code: '57014' });

    expect(recorded[0]?.sql).not.toContain('pg_settings');
    expect(recorded[0]?.sql).toContain('pg_catalog.current_setting($3)');
    expect(recorded[0]?.sql).toContain('pg_catalog.set_config($1, $2, true)');
    expect(recorded[0]?.sql).toContain("pg_catalog.set_config($3, $4::pg_catalog.text OPERATOR(pg_catalog.||) 'ms', true)");
    expect(recorded[0]?.params[0]).toBe('lock_timeout');
    expect(recorded[0]?.params[1]).toBe('1500ms');
    expect(recorded[0]?.params[2]).toBe('statement_timeout');
    const statementTimeoutMs = Number(recorded[0]?.params[3]);
    expect(statementTimeoutMs).toBeGreaterThan(0);
    expect(statementTimeoutMs).toBeLessThanOrEqual(4_000);
    expect(recorded[0]?.params).not.toContain('transaction_timeout');
  });

  it('never widens a shorter session/role statement_timeout and still tightens larger or unlimited ones in real PostgreSQL (PGlite)', async () => {
    const db = new PGlite();
    try {
      await db.exec(`
        CREATE TABLE archimancy_feed_controls (
          feed text PRIMARY KEY,
          paused boolean NOT NULL DEFAULT false,
          revision integer NOT NULL DEFAULT 0 CHECK (revision >= 0),
          last_failure text,
          last_failure_at timestamptz
        );
        CREATE TABLE archimancy_feed_cursors (
          feed text PRIMARY KEY,
          generation bigint NOT NULL CHECK (generation >= 1),
          cursor text,
          phase text NOT NULL CHECK (phase IN ('polling', 'resyncing')),
          resync_cursor text,
          updated_at timestamptz NOT NULL DEFAULT now(),
          reset_reason text,
          retire_generation bigint CHECK (retire_generation >= 1),
          retire_cursor text,
          automatic_resync jsonb,
          resync_since text,
          resync_deltas_dropped boolean NOT NULL DEFAULT false
        );
        CREATE TABLE archimancy_feed_generations (
          feed text NOT NULL,
          generation bigint NOT NULL CHECK (generation >= 1),
          reason text NOT NULL,
          started_at timestamptz NOT NULL DEFAULT now(),
          completed_at timestamptz,
          PRIMARY KEY (feed, generation)
        );
        CREATE TABLE archimancy_feed_handled (
          feed text NOT NULL,
          generation bigint NOT NULL CHECK (generation >= 1),
          key text NOT NULL,
          digest text NOT NULL,
          handled_at timestamptz NOT NULL DEFAULT now(),
          PRIMARY KEY (feed, generation, key)
        );
        CREATE TABLE archimancy_feed_versions (
          feed text NOT NULL,
          generation bigint NOT NULL CHECK (generation >= 1),
          entity text NOT NULL,
          version bigint NOT NULL,
          PRIMARY KEY (feed, generation, entity)
        );
      `);
      const makeSql = (onTxClose: (tx: ApplicationPostgresTransactionSql) => Promise<void>): ApplicationPostgresSql => ({
        async unsafe(query, params = []) {
          const result = await db.query<Record<string, unknown>>(query, [...params]);
          return result.rows;
        },
        async begin(operation) {
          await db.exec('BEGIN');
          try {
            const tx: ApplicationPostgresTransactionSql = {
              async unsafe(query, params = []) {
                const result = await db.query<Record<string, unknown>>(query, [...params]);
                return result.rows;
              },
              json: (value) => value,
            };
            const out = await operation(tx);
            await onTxClose(tx);
            await db.exec('COMMIT');
            return out;
          } catch (error) {
            await db.exec('ROLLBACK');
            throw error;
          }
        },
        async end() {},
      });

      const cases: ReadonlyArray<{ readonly initial: string; readonly sessionMs: number; readonly budgetMs: number; readonly expectedMs: number }> = [
        // Unlimited (0) tightens to the requested budget.
        { initial: '0', sessionMs: 0, budgetMs: 5_000, expectedMs: 5_000 },
        // Larger session timeout (60s) tightens to the requested budget (5s).
        { initial: '60s', sessionMs: 60_000, budgetMs: 5_000, expectedMs: 5_000 },
        // Larger multi-unit session timeouts (5min, 2h, 1d) tighten to the requested budget (5s).
        { initial: '5min', sessionMs: 300_000, budgetMs: 5_000, expectedMs: 5_000 },
        { initial: '2h', sessionMs: 7_200_000, budgetMs: 5_000, expectedMs: 5_000 },
        { initial: '1d', sessionMs: 86_400_000, budgetMs: 5_000, expectedMs: 5_000 },
        // Shorter session timeout (1s) is preserved (never widened to 5s).
        { initial: '1s', sessionMs: 1_000, budgetMs: 5_000, expectedMs: 1_000 },
        // Shorter millisecond timeout (1500ms) is preserved (never widened to 5s).
        { initial: '1500ms', sessionMs: 1_500, budgetMs: 5_000, expectedMs: 1_500 },
        // Maximum PostgreSQL statement_timeout (2147483647ms) tightens cleanly without overflow.
        { initial: '2147483647ms', sessionMs: 2_147_483_647, budgetMs: 5_000, expectedMs: 5_000 },
      ];

      let capturedTimeoutSql: string | undefined;
      for (const testCase of cases) {
        await db.exec(`SET statement_timeout = '${testCase.initial}'`);
        let observedSettingMs: number | undefined;
        const sql = makeSql(async (tx) => {
          const rows = await tx.unsafe("SELECT setting::pg_catalog.int8 AS ms FROM pg_catalog.pg_settings WHERE name = 'statement_timeout'");
          observedSettingMs = Number(rows[0]?.ms);
        });
        const capturingSql: ApplicationPostgresSql = {
          ...sql,
          async begin(operation) {
            return sql.begin((tx) => operation({
              ...tx,
              async unsafe(query, params) {
                if (capturedTimeoutSql === undefined && query.includes('pg_catalog.current_setting')) {
                  capturedTimeoutSql = query;
                }
                return tx.unsafe(query, params);
              },
            }));
          },
        };
        const store = createPostgresApplicationFeedStore({ sql: capturingSql, cursorLockTimeoutMs: 1_500 });
        await runWithRelationalQueryAbortSignal(
          new AbortController().signal,
          () => store.transaction(`neutral.timeout-guard.${testCase.initial}.v1`, (feedTx) => feedTx.lock()),
          Date.now() + testCase.budgetMs,
        );
        expect(observedSettingMs).toBeGreaterThan(0);
        // For shorter initial timeouts, must stay strictly at initial value (never widened).
        if (testCase.expectedMs < testCase.budgetMs) {
          expect(observedSettingMs).toBe(testCase.expectedMs);
        } else {
          expect(observedSettingMs).toBeLessThanOrEqual(testCase.expectedMs);
        }
        // Outside transaction, session statement_timeout must remain untouched (set_config(..., true)).
        const afterTx = await db.query<{ readonly ms: string }>("SELECT setting::pg_catalog.int8 AS ms FROM pg_catalog.pg_settings WHERE name = 'statement_timeout'");
        expect(Number(afterTx.rows[0]?.ms)).toBe(testCase.sessionMs);
      }

      // Prove the timeout SQL itself executes cleanly even when search_path is empty.
      expect(capturedTimeoutSql).toBeDefined();
      await db.exec("SET search_path = ''");
      for (const [initial, expectedMs] of [['0', 5_000], ['1s', 1_000], ['1d', 5_000]] as const) {
        await db.exec(`SET statement_timeout = '${initial}'`);
        await db.exec('BEGIN');
        try {
          await db.query(capturedTimeoutSql ?? '', ['lock_timeout', '1500ms', 'statement_timeout', '5000']);
          const inTx = await db.query<{ readonly ms: string }>("SELECT setting::pg_catalog.int8 AS ms FROM pg_catalog.pg_settings WHERE name = 'statement_timeout'");
          expect(Number(inTx.rows[0]?.ms)).toBe(expectedMs);
        } finally {
          await db.exec('ROLLBACK');
        }
      }
      await db.exec('SET search_path = public');

      // Prune transactions also preserve a shorter session statement_timeout (1s < 5s default prune timeout).
      await db.exec("SET statement_timeout = '1s'");
      const observedPruneMs: number[] = [];
      const pruneSql = makeSql(async (tx) => {
        const rows = await tx.unsafe("SELECT setting::bigint AS ms FROM pg_catalog.pg_settings WHERE name = 'statement_timeout'");
        observedPruneMs.push(Number(rows[0]?.ms));
      });
      const pruneStore = createPostgresApplicationFeedStore({ sql: pruneSql });
      await pruneStore.pruneHandled?.('neutral.prune-guard.v1', {
        belowGeneration: 2,
        generation: 2,
        handledBefore: new Date('2026-01-01T00:00:00.000Z'),
      });
      expect(observedPruneMs.length).toBeGreaterThan(0);
      expect(observedPruneMs.every((ms) => ms === 1_000)).toBe(true);
    } finally {
      await db.close();
    }
  });

  it('refuses feed lock immediately with SQLSTATE 25P04 when the request signal is already aborted', async () => {
    let executed = 0;
    const tx: ApplicationPostgresTransactionSql = {
      async unsafe() {
        executed += 1;
        return [];
      },
      json: (value) => value,
    };
    const sql: ApplicationPostgresSql = {
      async unsafe() {
        executed += 1;
        return [];
      },
      begin: (operation) => operation(tx),
      async end() {},
    };

    const store = createPostgresApplicationFeedStore({ sql });
    const controller = new AbortController();
    controller.abort(new DOMException('client disconnected', 'AbortError'));

    await expect(
      runWithRelationalQueryAbortSignal(
        controller.signal,
        () => store.transaction('neutral.pre-aborted.v1', (feedTx) => feedTx.lock()),
        Date.now() + 5_000,
      ),
    ).rejects.toMatchObject({ code: '25P04' });
    expect(executed).toBe(0);
  });

  it('forwards active AbortSignal to wire query cancel() on both root and transaction unsafe calls in createApplicationPostgresSqlFromNative', async () => {
    let rootCancelCalls = 0;
    let txCancelCalls = 0;
    let unsafeCalls = 0;

    const createPending = (onCancel: () => void) => {
      let rejectPending!: (error: unknown) => void;
      const promise = new Promise<readonly Record<string, unknown>[]>((_resolve, reject) => {
        rejectPending = reject;
      });
      return Object.assign(promise, {
        values: () => promise,
        cancel() {
          onCancel();
          rejectPending(Object.assign(new Error('canceling statement due to user request'), { code: '57014' }));
        },
      });
    };

    const fakeNative = {
      unsafe() {
        unsafeCalls += 1;
        return createPending(() => { rootCancelCalls += 1; });
      },
      json: (value: unknown) => value,
      async begin(operation: (transaction: Record<string, unknown>) => Promise<unknown>) {
        const fakeTx = {
          unsafe() {
            unsafeCalls += 1;
            return createPending(() => { txCancelCalls += 1; });
          },
          json: (value: unknown) => value,
          savepoint: async (fn: (tx: unknown) => Promise<unknown>) => fn(fakeTx),
        };
        return operation(fakeTx);
      },
      async end() {},
    };

    // typecast: minimal fake matching the postgres-js methods consumed by createApplicationPostgresSqlFromNative.
    const sql = createApplicationPostgresSqlFromNative(fakeNative as unknown as ReturnType<typeof postgres>);

    const rootController = new AbortController();
    const rootQuery = runWithPostgresQueryCancelSignal(rootController.signal, () => sql.unsafe('SELECT pg_sleep(10)'));
    rootController.abort(new DOMException('aborted', 'AbortError'));
    await expect(rootQuery).rejects.toMatchObject({ name: 'AbortError' });
    await Promise.resolve();
    expect(rootCancelCalls).toBe(1);

    const txController = new AbortController();
    await sql.begin(async (tx) => {
      const txQuery = runWithPostgresQueryCancelSignal(txController.signal, () => tx.unsafe('SELECT pg_sleep(10)'));
      txController.abort(new DOMException('timed out', 'TimeoutError'));
      await expect(txQuery).rejects.toMatchObject({ name: 'TimeoutError' });
    });
    await Promise.resolve();
    expect(txCancelCalls).toBe(1);

    const callsBeforePreAbort = unsafeCalls;
    const preAborted = new AbortController();
    preAborted.abort(new DOMException('already aborted', 'AbortError'));
    await expect(
      runWithPostgresQueryCancelSignal(preAborted.signal, () => sql.unsafe('SELECT 1')),
    ).rejects.toMatchObject({ name: 'AbortError' });
    expect(unsafeCalls).toBe(callsBeforePreAbort);
  });

  it.runIf(hasLocalPostgres)('cancels an in-flight PostgreSQL pg_sleep statement on request abort and server requestTimeoutMs', async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'archimancy-feed-abort-pg-'));
    const dataDir = join(workDir, 'data');
    const logPath = join(workDir, 'postgres.log');
    const port = await freePort();
    let admin: ReturnType<typeof postgres> | undefined;
    let worker: ReturnType<typeof createApplicationFeedWorker> | undefined;
    let started = false;
    try {
      execFileSync('initdb', ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--no-locale'], { stdio: 'ignore' });
      execFileSync('pg_ctl', ['-D', dataDir, '-l', logPath, '-o', `-p ${port} -h 127.0.0.1 -k ''`, '-w', 'start'], { stdio: 'ignore' });
      started = true;
      const url = `postgres://postgres@127.0.0.1:${port}/postgres`;
      admin = postgres(url, { max: 2, prepare: false, onnotice: () => {} });
      await admin.unsafe(localApplicationFrameworkPostgresSchema());

      const secret = 'neutral-feed-abort-secret-32-bytes!';
      const feedId = 'neutral.abort-pg.v1';
      let mode: 'sleep' | 'fast' = 'sleep';
      const definition = feed(feedId, {
        item: type({ id: 'string' }),
        key: (item) => item.id,
        poll: {
          async fetch() {
            if (mode === 'sleep') {
              const client = createApplicationPostgresSqlFromNative(admin as unknown as ReturnType<typeof postgres>);
              await client.unsafe('SELECT pg_sleep(10) /* neutral-feed-sleep */');
            }
            return { items: [{ id: 'ok-1' }], cursor: '1', more: false };
          },
        },
        resync: {
          async page() {
            return { items: [], cursor: '0', done: true };
          },
        },
        async handle() {},
      }).definition;

      worker = createApplicationFeedWorker({
        definition,
        databaseUrl: url,
        internalSecret: secret,
        requestTimeoutMs: 250,
      });

      const signed = await applicationFeedInternalAdmission(secret).sign(
        testAdmission(`archimancy://feeds/${feedId}/operations/poll`),
      );
      const makeRequest = (signal?: AbortSignal) => new Request('http://localhost/v1/feed', {
        method: 'POST',
        headers: { authorization: `Bearer ${secret}`, 'content-type': 'application/json' },
        body: JSON.stringify({ apiVersion: 'archimancy.feedRequest/v1alpha1', feed: feedId, action: 'poll', admission: signed }),
        ...(signal ? { signal } : {}),
      });

      // 1. Client abort cancels the running pg_sleep statement immediately and returns 499.
      const abortController = new AbortController();
      const abortTimer = setTimeout(() => abortController.abort(new DOMException('client gone', 'AbortError')), 80);
      const abortStartedAt = Date.now();
      const abortedResponse = await worker.handle(makeRequest(abortController.signal));
      clearTimeout(abortTimer);
      expect(abortedResponse.status).toBe(499);
      expect(Date.now() - abortStartedAt).toBeLessThan(3_000);

      // Verify the backend statement is no longer active on PostgreSQL.
      await new Promise((resolve) => setTimeout(resolve, 100));
      const activeAfterAbort = await admin.unsafe(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE query LIKE '%neutral-feed-sleep%' AND state = 'active' AND pid <> pg_backend_pid()`,
      );
      expect(activeAfterAbort[0]?.n).toBe(0);

      // Failure diagnostic was recorded outside the aborted signal scope.
      const controls = await admin.unsafe(`SELECT last_failure FROM archimancy_feed_controls WHERE feed = $1`, [feedId]);
      expect(typeof controls[0]?.last_failure).toBe('string');

      // 2. Server-side requestTimeoutMs (250ms) cancels pg_sleep even without client abort and returns 504.
      const timeoutStartedAt = Date.now();
      const timeoutResponse = await worker.handle(makeRequest());
      expect(timeoutResponse.status).toBe(504);
      expect(Date.now() - timeoutStartedAt).toBeLessThan(3_000);

      await new Promise((resolve) => setTimeout(resolve, 100));
      const activeAfterTimeout = await admin.unsafe(
        `SELECT count(*)::int AS n FROM pg_stat_activity WHERE query LIKE '%neutral-feed-sleep%' AND state = 'active' AND pid <> pg_backend_pid()`,
      );
      expect(activeAfterTimeout[0]?.n).toBe(0);

      // 3. Subsequent fast poll succeeds immediately (pollInFlight was cleanly reset).
      mode = 'fast';
      const recovered = await worker.handle(makeRequest());
      expect(recovered.status).toBe(200);
      const recoveredBody = (await recovered.json()) as { ok: boolean; result: { handled: number } };
      expect(recoveredBody).toMatchObject({ ok: true, result: { handled: 1 } });
    } finally {
      await worker?.close();
      await admin?.end({ timeout: 2 });
      if (started) {
        try { execFileSync('pg_ctl', ['-D', dataDir, 'stop', '-m', 'immediate'], { stdio: 'ignore' }); } catch {}
      }
      rmSync(workDir, { recursive: true, force: true });
    }
  }, 60_000);
});
