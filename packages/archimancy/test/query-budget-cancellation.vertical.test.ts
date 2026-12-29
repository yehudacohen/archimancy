// typecast-file-boundary: Neutral query-budget cancellation unit tests and ephemeral PG17 verification.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  ApplicationQueryBudgetExceededError,
  app,
  createApplicationQueryGateway,
  createApplicationQueryGatewayHttpHandler,
  trustedContext,
} from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { pgTable, text } from 'drizzle-orm/pg-core';
import pgDriver from 'postgres';
import { describe, expect, it } from 'vitest';
import { createClosedPostgresQueryRuntime } from '../../runtime-postgres/src/closed-query-client.js';
import { applicationPostgresSqlModelReadClients } from '../src/model-postgres-read-runtime.js';
import type { ApplicationRuntimeModelContract } from '../src/application-models.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';
import {
  assertRelationalQueryWithinBudget,
  currentRelationalQueryBudget,
  isRelationalQueryCallerAbortedError,
  relationalQueryCallerAbortedCode,
  runWithRelationalQueryAbortSignal,
} from '../src/relational-runtime.js';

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

const neutralModel: ApplicationRuntimeModelContract = {
  name: 'NeutralRecord',
  tableName: 'neutral_records',
  provider: 'postgres',
  database: 'primary',
  clusterName: 'neutral',
  secretName: 'neutral',
  secretKey: 'uri',
  connectionEnvName: 'UNUSED_DB',
  constraints: [],
  indexes: [],
  retention: { mode: 'retain' },
  storageShape: 'native-relational',
  nativeRelational: {
    identity: { property: 'id', column: 'id' },
    columns: [{ property: 'id', column: 'id' }, { property: 'label', column: 'label' }],
  },
};

describe('query execution budget propagation and cancellation', () => {
  it('propagates remaining budget statement_timeout into applicationPostgresSqlModelReadClients transactions', async () => {
    const recorded: Array<{ readonly sql: string; readonly params: readonly unknown[] }> = [];
    let began = 0;
    const sql: ApplicationPostgresSql = {
      async unsafe(query, params = []) {
        recorded.push({ sql: query, params });
        return [];
      },
      async begin(operation) {
        began += 1;
        const tx: ApplicationPostgresTransactionSql = {
          async unsafe(query, params = []) {
            recorded.push({ sql: query, params });
            return [];
          },
          json: (value) => value,
        };
        return operation(tx);
      },
      async end() {},
    };
    const clients = applicationPostgresSqlModelReadClients(sql, [neutralModel]);
    const reader = clients.NeutralRecord;
    if (!reader) throw new Error('missing NeutralRecord reader');
    const controller = new AbortController();

    await runWithRelationalQueryAbortSignal(controller.signal, async () => {
      await reader.get({ id: 'rec-1' });
    }, Date.now() + 3_000);

    expect(began).toBe(1);
    expect(recorded[0]?.sql).toContain("set_config('statement_timeout'");
    expect(recorded[0]?.sql).toContain("set_config('transaction_timeout'");
    const statementTimeout = Number(String(recorded[0]?.params[0]).replace(/ms$/u, ''));
    expect(statementTimeout).toBeGreaterThan(0);
    expect(statementTimeout).toBeLessThanOrEqual(3_000);
    const transactionTimeout = Number(String(recorded[0]?.params[1]).replace(/ms$/u, ''));
    expect(transactionTimeout).toBeGreaterThan(statementTimeout);
  });

  it('classifies caller disconnects as ARCHIMANCY_QUERY_CALLER_ABORTED (HTTP 499) instead of SQLSTATE 25P04 while preserving true budget timeouts', async () => {
    // 1. Direct assertRelationalQueryWithinBudget distinguishes caller abort from budget timeout.
    const budgetController = new AbortController();
    const callerController = new AbortController();
    const combined = AbortSignal.any([budgetController.signal, callerController.signal]);
    callerController.abort(new Error('client navigated away'));

    await expect(runWithRelationalQueryAbortSignal(
      combined,
      async () => {
        assertRelationalQueryWithinBudget(Date.now() + 5_000, combined);
      },
      Date.now() + 5_000,
      { budgetSignal: budgetController.signal, callerSignal: callerController.signal },
    )).rejects.toMatchObject({
      name: 'AbortError',
      code: relationalQueryCallerAbortedCode,
    });

    // When the budget signal ALSO aborts, true SQLSTATE 25P04 budget expiry always wins.
    budgetController.abort(new Error('budget elapsed'));
    await expect(runWithRelationalQueryAbortSignal(
      combined,
      async () => {
        assertRelationalQueryWithinBudget(Date.now() + 5_000, combined);
      },
      Date.now() + 5_000,
      { budgetSignal: budgetController.signal, callerSignal: callerController.signal },
    )).rejects.toMatchObject({
      code: '25P04',
    });

    // 2. HTTP query gateway returns 499 (never 25P04 / 500) on caller disconnect during model read
    //    or when PostgreSQL reports 57014 from client cancellation while budget remains.
    const records = pgTable('neutral_disconnect_records', { id: text('id').primaryKey() });
    const neutralApp = app('neutral-caller-disconnect-fixture');
    const db = neutralApp.database.postgres('primary', { schema: { records } });
    const RecordModel = neutralApp.model(records, { name: 'NeutralDisconnectRecord', database: db });
    const Org = trustedContext('organizationId', { schema: type('string') });

    const makeGateway = (queryId: string, run: () => Promise<{ readonly id: string }>, timeoutMs = 5_000) => {
      const query = neutralApp.query(queryId, {
        input: type({ id: 'string' }),
        output: type({ id: 'string' }),
        database: db,
        context: [Org],
        reads: [RecordModel],
        budgets: { maxRows: 1, maxResultBytes: 1_000, timeoutMs },
        authorize: () => true,
        run,
      });
      return createApplicationQueryGateway<Request>({
        queries: [query],
        cursorSecret: 'neutral-cursor-secret-32-bytes-ok!',
        authenticate: async () => ({
          principal: {
            id: 'reader-1',
            kind: 'human',
            identity: { id: 'reader-1', kind: 'human', issuer: 'test', subject: 'reader-1' },
            authenticationMethod: 'test',
            audience: ['neutral'],
            trustedContextDigest: 'sha256:ctx',
            catalogRevision: 'v1',
            authorityRevision: 'v1',
            admittedAt: new Date().toISOString(),
          },
          admittedContext: { values: { organizationId: 'org-1' }, digestSecret: 'neutral-cursor-secret-32-bytes-ok!' },
        }),
        context: (identity) => ({
          admittedContext: identity.admittedContext,
          trustedContext: { organizationId: 'org-1' },
          database: () => { throw new Error('unused'); },
          run: (_b, fn) => Promise.resolve(fn()),
          snapshot: async (_b, fn) => ({ value: await fn({ sequence: 1, asOf: new Date(0).toISOString() }), sequence: 1, asOf: new Date(0).toISOString() }),
          changes: async () => ({ items: [], retentionFloor: 0, highWatermark: 0 }),
          transaction: () => { throw new Error('unused'); },
          get: async () => undefined,
          update: () => { throw new Error('unused'); },
        }),
      });
    };

    // Case A: caller disconnects after body parse, before assertRelationalQueryWithinBudget runs.
    const observedA: unknown[] = [];
    const abortedA = new AbortController();
    const gatewayA = makeGateway('neutral.disconnect.a.v1', async () => {
      abortedA.abort(new Error('tab closed'));
      const budget = currentRelationalQueryBudget();
      assertRelationalQueryWithinBudget(budget?.deadlineMs, budget?.signal);
      return { id: 'unreachable' };
    });
    const responseA = await createApplicationQueryGatewayHttpHandler(gatewayA, {
      onError: (err) => observedA.push(err),
    })(new Request('https://example.test/queries/neutral.disconnect.a.v1/snapshot', {
      method: 'POST',
      body: JSON.stringify({ input: { id: '1' } }),
      signal: abortedA.signal,
    }));
    expect(responseA.status).toBe(499);
    expect(await responseA.json()).toEqual({ error: 'client_closed_request' });
    expect(observedA).toHaveLength(1);
    expect(isRelationalQueryCallerAbortedError(observedA[0])).toBe(true);
    expect(observedA[0]).not.toBeInstanceOf(ApplicationQueryBudgetExceededError);
    expect((observedA[0] as { code?: string }).code).not.toBe('25P04');

    // Case B: caller disconnects mid-query and PostgreSQL returns 57014 from cancel while budget remains.
    const observedB: unknown[] = [];
    const disconnectB = new AbortController();
    const gatewayB = makeGateway('neutral.disconnect.b.v1', async () => {
      disconnectB.abort(new Error('socket reset'));
      throw Object.assign(new Error('canceling statement due to user request'), { code: '57014' });
    });
    const responseB = await createApplicationQueryGatewayHttpHandler(gatewayB, {
      onError: (err) => observedB.push(err),
    })(new Request('https://example.test/queries/neutral.disconnect.b.v1/snapshot', {
      method: 'POST',
      body: JSON.stringify({ input: { id: '1' } }),
      signal: disconnectB.signal,
    }));
    expect(responseB.status).toBe(499);
    expect(await responseB.json()).toEqual({ error: 'client_closed_request' });
    expect(observedB).toHaveLength(1);
    expect(isRelationalQueryCallerAbortedError(observedB[0])).toBe(true);

    // Case C: true execution budget timeout still maps to 503 query_budget_exceeded.
    const observedC: unknown[] = [];
    const gatewayC = makeGateway('neutral.disconnect.c.v1', async () => {
      await new Promise((resolve) => setTimeout(resolve, 100));
      return { id: 'late' };
    }, 20);
    const responseC = await createApplicationQueryGatewayHttpHandler(gatewayC, {
      onError: (err) => observedC.push(err),
    })(new Request('https://example.test/queries/neutral.disconnect.c.v1/snapshot', {
      method: 'POST',
      body: JSON.stringify({ input: { id: '1' } }),
    }));
    expect(responseC.status).toBe(503);
    expect(await responseC.json()).toMatchObject({ error: 'query_budget_exceeded' });
    expect(observedC[0]).toBeInstanceOf(ApplicationQueryBudgetExceededError);

    // Case D: unrelated internal AbortError while caller is STILL connected must NOT return 499 (returns 500).
    const observedD: unknown[] = [];
    const gatewayD = makeGateway('neutral.disconnect.d.v1', async () => {
      throw new DOMException('internal upstream fetch aborted', 'AbortError');
    });
    const responseD = await createApplicationQueryGatewayHttpHandler(gatewayD, {
      onError: (err) => observedD.push(err),
    })(new Request('https://example.test/queries/neutral.disconnect.d.v1/snapshot', {
      method: 'POST',
      body: JSON.stringify({ input: { id: '1' } }),
    }));
    expect(responseD.status).toBe(500);
    expect(await responseD.json()).toEqual({ error: 'internal_error' });
    expect(isRelationalQueryCallerAbortedError(observedD[0])).toBe(false);

    // Case E: genuine non-cancellation Postgres error (e.g. 42601) thrown while caller is aborted must NOT be rewritten to 499.
    const observedE: unknown[] = [];
    const disconnectE = new AbortController();
    const gatewayE = makeGateway('neutral.disconnect.e.v1', async () => {
      disconnectE.abort(new Error('client closed'));
      throw Object.assign(new Error('syntax error at or near SELECT'), { code: '42601' });
    });
    const responseE = await createApplicationQueryGatewayHttpHandler(gatewayE, {
      onError: (err) => observedE.push(err),
    })(new Request('https://example.test/queries/neutral.disconnect.e.v1/snapshot', {
      method: 'POST',
      body: JSON.stringify({ input: { id: '1' } }),
      signal: disconnectE.signal,
    }));
    expect(responseE.status).toBe(500);
    expect(await responseE.json()).toEqual({ error: 'internal_error' });
    expect(isRelationalQueryCallerAbortedError(observedE[0])).toBe(false);
    expect((observedE[0] as { code?: string }).code).toBe('42601');

    // Case F: raw AbortError thrown when caller DID disconnect while budget remains reclassifies to 499.
    const observedF: unknown[] = [];
    const disconnectF = new AbortController();
    const gatewayF = makeGateway('neutral.disconnect.f.v1', async () => {
      disconnectF.abort(new Error('client navigated away'));
      throw new DOMException('aborted', 'AbortError');
    });
    const responseF = await createApplicationQueryGatewayHttpHandler(gatewayF, {
      onError: (err) => observedF.push(err),
    })(new Request('https://example.test/queries/neutral.disconnect.f.v1/snapshot', {
      method: 'POST',
      body: JSON.stringify({ input: { id: '1' } }),
      signal: disconnectF.signal,
    }));
    expect(responseF.status).toBe(499);
    expect(await responseF.json()).toEqual({ error: 'client_closed_request' });
    expect(isRelationalQueryCallerAbortedError(observedF[0])).toBe(true);
  });

  it('refuses model reads immediately with SQLSTATE 25P04 once the active query budget has aborted', async () => {
    let executed = 0;
    const sql: ApplicationPostgresSql = {
      async unsafe() { executed += 1; return []; },
      begin: () => { executed += 1; throw new Error('should not begin'); },
      async end() {},
    };
    const clients = applicationPostgresSqlModelReadClients(sql, [neutralModel]);
    const controller = new AbortController();
    controller.abort(new ApplicationQueryBudgetExceededError('neutral.read.v1', 'snapshot', 100));

    await expect(runWithRelationalQueryAbortSignal(controller.signal, async () => {
      await clients.NeutralRecord?.get({ id: 'rec-1' });
    }, Date.now() - 10)).rejects.toMatchObject({ code: '25P04' });
    expect(executed).toBe(0);
  });

  it('propagates request.signal disconnects without misreporting ApplicationQueryBudgetExceededError', async () => {
    const records = pgTable('neutral_budget_records', { id: text('id').primaryKey() });
    const neutralApp = app('neutral-query-budget-fixture');
    const db = neutralApp.database.postgres('primary', { schema: { records } });
    const RecordModel = neutralApp.model(records, { name: 'NeutralBudgetRecord', database: db });
    const Org = trustedContext('organizationId', { schema: type('string') });
    let capturedSignal: AbortSignal | undefined;
    let capturedDeadline: number | undefined;

    const query = neutralApp.query('neutral.slow.v1', {
      input: type({ id: 'string' }),
      output: type({ id: 'string' }),
      database: db,
      context: [Org],
      reads: [RecordModel],
      budgets: { maxRows: 1, maxResultBytes: 1_000, timeoutMs: 5_000 },
      authorize: () => true,
      run: async () => {
        const budget = currentRelationalQueryBudget();
        capturedSignal = budget?.signal;
        capturedDeadline = budget?.deadlineMs;
        await new Promise<never>((_resolve, reject) => {
          budget?.signal.addEventListener('abort', () => reject(budget.signal.reason ?? new Error('aborted')), { once: true });
        });
        return { id: 'unreachable' };
      },
    });

    const gateway = createApplicationQueryGateway<Request>({
      queries: [query],
      cursorSecret: 'neutral-cursor-secret-32-bytes-ok!',
      authenticate: async () => ({
        principal: {
          id: 'reader-1',
          kind: 'human',
          identity: { id: 'reader-1', kind: 'human', issuer: 'test', subject: 'reader-1' },
          authenticationMethod: 'test',
          audience: ['neutral'],
          trustedContextDigest: 'sha256:ctx',
          catalogRevision: 'v1',
          authorityRevision: 'v1',
          admittedAt: new Date().toISOString(),
        },
        admittedContext: { values: { organizationId: 'org-1' }, digestSecret: 'neutral-cursor-secret-32-bytes-ok!' },
      }),
      context: (identity) => ({
        admittedContext: identity.admittedContext,
        trustedContext: { organizationId: 'org-1' },
        database: () => { throw new Error('unused'); },
        run: (_b, fn) => Promise.resolve(fn()),
        snapshot: async (_b, fn) => ({ value: await fn({ sequence: 1, asOf: new Date(0).toISOString() }), sequence: 1, asOf: new Date(0).toISOString() }),
        changes: async () => ({ items: [], retentionFloor: 0, highWatermark: 0 }),
        transaction: () => { throw new Error('unused'); },
        get: async () => undefined,
        update: () => { throw new Error('unused'); },
      }),
    });

    const disconnect = new AbortController();
    const request = new Request('http://localhost/queries/neutral.slow.v1/snapshot', {
      method: 'POST',
      signal: disconnect.signal,
    });
    const pending = gateway.snapshot(request, 'neutral.slow.v1', { id: '1' });
    await new Promise((resolve) => setTimeout(resolve, 20));
    disconnect.abort(new DOMException('client disconnected', 'AbortError'));

    await expect(pending).rejects.toSatisfy((error: unknown) => !(error instanceof ApplicationQueryBudgetExceededError));
    expect(capturedSignal?.aborted).toBe(true);
    expect(capturedDeadline).toBeTypeOf('number');
  });

  it('cancels an in-flight ClosedQuery via wireQuery.cancel() when the active abort signal fires without exposing .cancel()', async () => {
    let cancelCalls = 0;
    let started = false;
    const native = Object.assign(function tag() {}, {
      options: { parsers: {}, serializers: {} },
      unsafe() {
        started = true;
        let rejectPending!: (reason: unknown) => void;
        const promise = new Promise<readonly Record<string, unknown>[]>((_resolve, reject) => {
          rejectPending = reject;
        });
        return {
          // biome-ignore lint/suspicious/noThenProperty: Inert postgres.js PendingQuery mock.
          then: promise.then.bind(promise),
          values: () => promise.then(() => []),
          cancel() {
            cancelCalls += 1;
            rejectPending(Object.assign(new Error('canceling statement due to user request'), { code: '57014' }));
            return Promise.resolve();
          },
        };
      },
      json: (v: unknown) => v,
      begin: async <T>(fn: (tx: unknown) => Promise<T>) => fn(native),
      end: async () => {},
    }) as unknown as ReturnType<typeof pgDriver>;

    const runtime = createClosedPostgresQueryRuntime(native);
    const controller = new AbortController();
    const pending = runWithRelationalQueryAbortSignal(controller.signal, () =>
      runtime.client.unsafe('SELECT pg_sleep(10)'),
    );
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(started).toBe(true);
    controller.abort(new ApplicationQueryBudgetExceededError('neutral.cancel.v1', 'snapshot', 10));
    await expect(pending).rejects.toBeInstanceOf(ApplicationQueryBudgetExceededError);
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(cancelCalls).toBe(1);
  });

  it.runIf(hasLocalPostgres)('cancels a real PostgreSQL 17 pg_sleep(10) query through ClosedQuery when the budget signal aborts', async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'archimancy-query-cancel-pg-'));
    const dataDir = join(workDir, 'data');
    const logPath = join(workDir, 'postgres.log');
    const port = await freePort();
    let observer: ReturnType<typeof pgDriver> | undefined;
    let runtime: ReturnType<typeof createClosedPostgresQueryRuntime> | undefined;
    let started = false;
    try {
      execFileSync('initdb', ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--no-locale'], { stdio: 'ignore' });
      execFileSync('pg_ctl', ['-D', dataDir, '-l', logPath, '-o', `-p ${port} -h 127.0.0.1 -k ''`, '-w', 'start'], { stdio: 'ignore' });
      started = true;
      const url = `postgres://postgres@127.0.0.1:${port}/postgres`;
      observer = pgDriver(url, { max: 1, prepare: false, onnotice: () => {} });
      runtime = createClosedPostgresQueryRuntime(pgDriver(url, { max: 2, prepare: false, onnotice: () => {} }));

      const controller = new AbortController();
      const startedAt = Date.now();
      const queryPromise = runWithRelationalQueryAbortSignal(
        controller.signal,
        () => {
          if (!runtime) throw new Error('missing runtime');
          return runtime.client.unsafe(`SELECT pg_sleep(10) AS neutral_budget_sleep`);
        },
        startedAt + 5_000,
      );
      setTimeout(() => controller.abort(new Error('budget aborted')), 200);
      await expect(queryPromise).rejects.toThrow('budget aborted');
      expect(Date.now() - startedAt).toBeLessThan(3_000);

      // Give PostgreSQL a brief window to process CancelRequest and confirm no orphan remains.
      await new Promise((resolve) => setTimeout(resolve, 250));
      const active = await observer.unsafe(
        `SELECT pid FROM pg_stat_activity WHERE state = 'active' AND query LIKE '%neutral_budget_sleep%' AND pid <> pg_backend_pid()`,
      );
      expect(active).toHaveLength(0);
    } finally {
      await Promise.allSettled([runtime?.client.end({ timeout: 2 }), observer?.end({ timeout: 2 })]);
      if (started) {
        try { execFileSync('pg_ctl', ['-D', dataDir, 'stop', '-m', 'immediate'], { stdio: 'ignore' }); } catch {}
      }
      rmSync(workDir, { recursive: true, force: true });
    }
  }, 60_000);
});
