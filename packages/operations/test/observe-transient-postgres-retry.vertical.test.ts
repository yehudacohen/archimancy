import type { ApplicationOperationCatalog } from '@archimancy/core';
import { PGlite } from '@electric-sql/pglite';
import { describe, expect, it, vi } from 'vitest';
import {
  type ApplicationAuthorityPostgresSql,
  type ApplicationAuthorityPostgresTransaction,
  createApplicationOperationAuthorityRuntime,
} from '../src/index.js';

const operationId: `archimancy://${string}` = 'archimancy://models/Record/operations/create';
const catalog: ApplicationOperationCatalog = {
  apiVersion: 'archimancy.operationCatalog/v1alpha1',
  application: 'observation-retry-test',
  revision: 'r1',
  digest: `sha256:${'1'.repeat(64)}`,
  state: 'proposed',
  operations: [{
    apiVersion: 'archimancy.operation/v1alpha1',
    id: operationId,
    version: 'v1',
    name: 'create',
    kind: 'model.create',
    input: { digest: `sha256:${'2'.repeat(64)}`, schema: {} },
    output: { digest: `sha256:${'3'.repeat(64)}`, schema: {} },
    errors: {},
    authority: {
      classification: 'assigned',
      grantable: true,
      delegable: false,
      checks: ['execution'],
      defaultScope: { kind: 'all' },
    },
    transports: [],
    placement: { nodeId: 'handler:Record.create', runtime: 'command-processor' },
  }],
};

async function createRuntimeWithFailures(failures: readonly Error[]) {
  const database = new PGlite();
  let remaining = [...failures];
  let upsertAttempts = 0;
  const sql: ApplicationAuthorityPostgresSql = {
    async unsafe(query, parameters = []) {
      if (query.startsWith('INSERT INTO archimancy_operational_observations')) {
        upsertAttempts += 1;
        const nextFailure = remaining.shift();
        if (nextFailure) throw nextFailure;
      }
      return (await database.query<Record<string, unknown>>(query, [...parameters])).rows;
    },
    async begin(work) {
      return database.transaction(async (connection) => {
        const transaction: ApplicationAuthorityPostgresTransaction = {
          async unsafe(query, parameters = []) {
            if (query.startsWith('INSERT INTO archimancy_operational_observations')) {
              upsertAttempts += 1;
              const nextFailure = remaining.shift();
              if (nextFailure) throw nextFailure;
            }
            return (await connection.query<Record<string, unknown>>(query, [...parameters])).rows;
          },
        };
        return work(transaction);
      });
    },
  };
  const runtime = createApplicationOperationAuthorityRuntime({
    application: catalog.application,
    catalog,
    sql,
  });
  await runtime.prepare();
  const clearAndSetFailures = (next: readonly Error[]) => {
    upsertAttempts = 0;
    remaining = [...next];
  };
  return {
    database,
    sql,
    runtime,
    clearAndSetFailures,
    getUpsertAttempts: () => upsertAttempts,
  };
}

const sampleObservation = {
  id: 'workflow-worker:worker-1',
  domain: 'workflow' as const,
  subject: 'sample-worker',
  authority: 'provider' as const,
  state: 'ready' as const,
  source: 'sample-workflow-runtime',
  evidence: { worker: 'sample-worker' },
  observedAt: '2026-12-27T00:00:00.000Z',
  expiresAt: '2026-12-27T00:01:30.000Z',
};

describe('ApplicationOperationAuthorityRuntime.observe transient PostgreSQL retry', () => {
  it('retries standalone observe() across PgBouncer 08P01 login-retry and backend-crash errors without leaking credentials', async () => {
    const fixture = await createRuntimeWithFailures([]);
    const logged: string[] = [];
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation((message) => {
      logged.push(String(message));
    });
    vi.useFakeTimers();
    try {
      fixture.clearAndSetFailures([
        Object.assign(
          new Error('postgresql://secret-user:secret-pass@db.internal/app server login has been failing, cached error: connect failed (server_login_retry)'),
          { code: '08P01' },
        ),
        Object.assign(new Error('server conn crashed?'), { code: '08P01' }),
      ]);

      const pending = fixture.runtime.observe(sampleObservation);
      await vi.advanceTimersByTimeAsync(2_000);
      await pending;

      expect(fixture.getUpsertAttempts()).toBe(3);
      expect(logged).toHaveLength(2);
      for (const line of logged) {
        expect(line).not.toContain('secret-user');
        expect(line).not.toContain('secret-pass');
        expect(line).not.toContain('db.internal');
        expect(JSON.parse(line)).toMatchObject({
          event: 'archimancy-postgres-observation-retry',
          code: '08P01',
        });
      }

      const rows = (await fixture.database.query<{ id: string; state: string }>(
        "SELECT id, state FROM archimancy_operational_observations WHERE id = 'workflow-worker:worker-1'",
      )).rows;
      expect(rows).toEqual([{ id: 'workflow-worker:worker-1', state: 'ready' }]);
    } finally {
      vi.useRealTimers();
      warnSpy.mockRestore();
      await fixture.database.close();
    }
  }, 30_000);

  it('fails fast on permanent 28P01 and 08P01 protocol errors with zero retries', async () => {
    const fixture = await createRuntimeWithFailures([]);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      for (const permanent of [
        Object.assign(new Error('password authentication failed'), { code: '28P01' }),
        Object.assign(new Error('bind message supplies 2 parameters, but prepared statement requires 3'), { code: '08P01' }),
      ]) {
        fixture.clearAndSetFailures([permanent]);
        await expect(fixture.runtime.observe(sampleObservation)).rejects.toBe(permanent);
        expect(fixture.getUpsertAttempts()).toBe(1);
      }
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
      await fixture.database.close();
    }
  }, 30_000);

  it('does not retry observe() inside an owning transaction', async () => {
    const fixture = await createRuntimeWithFailures([]);
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const transient = Object.assign(new Error('server conn crashed?'), { code: '08P01' });
      fixture.clearAndSetFailures([transient]);
      await expect(
        fixture.sql.begin((tx) =>
          fixture.runtime.withinTransaction(tx, () => fixture.runtime.observe(sampleObservation)),
        ),
      ).rejects.toBe(transient);
      expect(fixture.getUpsertAttempts()).toBe(1);
      expect(warnSpy).not.toHaveBeenCalled();
    } finally {
      warnSpy.mockRestore();
      await fixture.database.close();
    }
  }, 30_000);
});
