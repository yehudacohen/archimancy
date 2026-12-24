// typecast-file-boundary: Metered PGlite adapter bridges WASM PostgreSQL into both ApplicationPostgresSql and ApplicationAuthorityPostgresSql for CI cost-budget verification.
import { PGlite } from '@electric-sql/pglite';
import type {
  ApplicationAuthorizationReceipt,
  ApplicationOperationCatalog,
  ApplicationOperationDescriptor,
  ApplicationPermissionRecord,
} from '@archimancy/core';
import {
  ApplicationAuthorityService,
  ApplicationOperationCatalogManager,
  PostgresApplicationAuthorityRepository,
  PostgresApplicationOperationCatalogRepository,
  prepareApplicationAuthorityPostgres,
  type ApplicationAuthorityPostgresSql,
} from '@archimancy/operations';
import { describe, expect, test } from 'vitest';
import { applicationModelMigrationSql } from '../src/application-models.js';
import { persistCommandAuthorizationAdmission } from '../src/command-authorization-admission.js';
import { commandIntentKey, validateCommandIntentScope } from '../src/command-intent-admission.js';
import { applicationCommandScope } from '../src/command-runtime-contract.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';
import {
  maintainPostgresCommandBookkeeping,
  observePostgresOutboxLag,
  relayPostgresEventOutbox,
} from '../src/processor-runtime.js';

interface QueryMeter {
  queries: number;
  resultBytes: number;
  reset(): void;
}

function createMeteredPgliteSql(engine: PGlite): {
  readonly appSql: ApplicationPostgresSql;
  readonly authoritySql: ApplicationAuthorityPostgresSql;
  readonly meter: QueryMeter;
} {
  const meter: QueryMeter = {
    queries: 0,
    resultBytes: 0,
    reset() {
      meter.queries = 0;
      meter.resultBytes = 0;
    },
  };

  const runQuery = async (query: string, parameters: readonly unknown[] = []): Promise<readonly Record<string, unknown>[]> => {
    meter.queries += 1;
    const result = await engine.query<Record<string, unknown>>(query, [...parameters]);
    meter.resultBytes += Buffer.byteLength(JSON.stringify(result.rows), 'utf8');
    return result.rows;
  };

  const tx: ApplicationPostgresTransactionSql = {
    unsafe: runQuery,
    json(value: unknown) {
      return JSON.stringify(value);
    },
  };

  const appSql: ApplicationPostgresSql = {
    unsafe: runQuery,
    async begin<TResult>(operation: (transaction: ApplicationPostgresTransactionSql) => Promise<TResult>) {
      await engine.exec('BEGIN');
      try {
        const result = await operation(tx);
        await engine.exec('COMMIT');
        return result;
      } catch (error) {
        await engine.exec('ROLLBACK');
        throw error;
      }
    },
    json(value: unknown) {
      return JSON.stringify(value);
    },
    async end() {},
  };

  const authoritySql: ApplicationAuthorityPostgresSql = {
    unsafe: runQuery,
    async begin<TResult>(operation: (transaction: Pick<ApplicationAuthorityPostgresSql, 'unsafe'>) => Promise<TResult>) {
      await engine.exec('BEGIN');
      try {
        const result = await operation({ unsafe: runQuery });
        await engine.exec('COMMIT');
        return result;
      } catch (error) {
        await engine.exec('ROLLBACK');
        throw error;
      }
    },
  };

  return { appSql, authoritySql, meter };
}

function neutralReceipt(index: number): ApplicationAuthorizationReceipt {
  return {
    apiVersion: 'archimancy.authorizationReceipt/v1alpha1',
    application: 'neutral-cost-app',
    operationId: 'models.Widget.update.v1',
    authorizationUse: 'command-write',
    authorityRevision: 'rev-1',
    catalogRevision: 'cat-1',
    trustedContextDigest: `digest-${index}`,
    principal: {
      id: 'principal-1',
      kind: 'service',
      identity: { issuer: 'neutral', subject: 'worker-1' },
    },
    decision: 'allow',
    decidedAt: '2026-12-06T00:00:00.000Z',
  } as unknown as ApplicationAuthorizationReceipt;
}

describe('Idle and per-command PostgreSQL cost conformance guard', () => {
  test('stays strictly within query and byte budgets across authority cache, large catalog cache, idle polling, and 500+ command admissions', async () => {
    const engine = new PGlite();
    try {
      await engine.exec(applicationModelMigrationSql({
        name: 'Widget',
        tableName: 'neutral_widgets',
        provider: 'postgres',
        database: 'main',
        connectionEnvName: 'DATABASE_URL',
        constraints: [],
        indexes: [],
        retention: { auditWindowSeconds: 86_400, publishedOutboxWindowSeconds: 86_400 },
      } as unknown as Parameters<typeof applicationModelMigrationSql>[0]));
      const { appSql, authoritySql, meter } = createMeteredPgliteSql(engine);
      await prepareApplicationAuthorityPostgres(authoritySql);

      const application = 'neutral-cost-app';
      const authorityRepo = new PostgresApplicationAuthorityRepository(authoritySql, application);
      await authorityRepo.prepare();
      const authorityService = new ApplicationAuthorityService(authorityRepo);

      // Seed 150 authority permission records (~50 KB snapshot) to mirror a realistic multi-operation application.
      for (let i = 0; i < 150; i += 1) {
        const permission: ApplicationPermissionRecord = {
          apiVersion: 'archimancy.permission/v1alpha1',
          id: `permission:widget.op-${i}`,
          name: `widget-op-${i}`,
          origin: 'runtime',
          catalogRevision: 'cat-1',
          operationIds: [`archimancy://models/Widget/operations/op-${i}`],
          scope: { kind: 'all' },
          grantable: true,
          createdAt: '2026-12-06T00:00:00.000Z',
        };
        await authorityService.createRuntimePermission(permission);
      }

      // Seed a realistic > 250 KB operation catalog document.
      const catalogRepo = new PostgresApplicationOperationCatalogRepository(authoritySql);
      const catalogManager = new ApplicationOperationCatalogManager(catalogRepo, {
        now: () => '2026-12-06T00:00:00.000Z',
      });
      const operations: ApplicationOperationDescriptor[] = Array.from({ length: 400 }, (_, i) => ({
        apiVersion: 'archimancy.operation/v1alpha1',
        id: `archimancy://models/Widget/operations/op-${i}`,
        version: 'v1',
        name: `op-${i}`,
        kind: 'model.read',
        input: { digest: `sha256:in-${i}`, schema: { type: 'object', description: `Neutral schema payload ${'x'.repeat(200)} ${i}` } },
        output: { digest: `sha256:out-${i}`, schema: { type: 'object', description: `Neutral output payload ${'y'.repeat(200)} ${i}` } },
        errors: {},
        authority: {
          classification: 'public',
          grantable: false,
          delegable: false,
          checks: ['execution'],
          defaultScope: { kind: 'all' },
        },
        transports: [],
        placement: { nodeId: 'model.widget', runtime: 'server' },
      }));
      const catalog: ApplicationOperationCatalog = {
        apiVersion: 'archimancy.operationCatalog/v1alpha1',
        application,
        revision: 'cat-1',
        digest: 'sha256:cat-1',
        state: 'proposed',
        operations,
      };
      const catalogPayloadBytes = Buffer.byteLength(JSON.stringify(catalog), 'utf8');
      expect(catalogPayloadBytes).toBeGreaterThan(250_000);
      await catalogManager.stage(catalog);
      await catalogManager.activate(application, 'cat-1');

      // Seed 500 historical command admissions with intent_key + idempotency_key.
      const bindingId = 'Widget-widgets.update.v1';
      const baseReceipt = neutralReceipt(0);
      await appSql.begin(async (tx) => {
        for (let i = 0; i < 500; i += 1) {
          const intent = { model: 'Widget', targetKey: `widget-${i}`, idempotencyKey: `idem-${i}` };
          const scope = applicationCommandScope(bindingId, intent.model, intent.targetKey, intent.idempotencyKey, 'digest-0');
          const key = commandIntentKey(bindingId, baseReceipt, intent);
          await tx.unsafe(
            `INSERT INTO archimancy_command_admissions (scope, command, binding_id, command_id, authorization_receipt, intent_key, idempotency_key)
             VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
            [scope, 'widgets.update.v1', bindingId, `cmd-${i}`, tx.json(baseReceipt), key, intent.idempotencyKey],
          );
        }
      });

      // Warm caches once (mirrors steady-state process after startup).
      await authorityRepo.snapshot();
      expect((await catalogRepo.get(application, 'cat-1'))?.operations).toHaveLength(400);
      expect(await catalogRepo.list(application)).toHaveLength(1);

      // Budget 1: 50 steady-state transactional authority + catalog lookups must hit process caches
      // (without caches, 50 lookups would transfer > 15 MB across the wire!).
      meter.reset();
      for (let i = 0; i < 50; i += 1) {
        await authoritySql.begin(async (tx) => {
          await authorityRepo.withinTransaction(tx, async () => {
            const snapshot = await authorityRepo.snapshot();
            expect(snapshot.permissions).toHaveLength(150);
            const loaded = await catalogRepo.get(application, 'cat-1');
            expect(loaded?.revision).toBe('cat-1');
          });
        });
      }
      expect(meter.queries).toBeLessThanOrEqual(200); // <= 4 tiny header/lock queries per iteration
      expect(meter.resultBytes).toBeLessThan(64 * 1024); // < 64 KB total for 50 checks (vs > 15 MB uncached!)

      // Budget 2: Idle outbox relay + lag + cleanup sweep transfers negligible bytes and bounded queries.
      meter.reset();
      const relay = await relayPostgresEventOutbox({
        sql: appSql,
        eventLog: { async publish() { throw new Error('Unexpected idle publish'); } },
      });
      const lag = await observePostgresOutboxLag({ sql: appSql });
      // Use a 2-day retention window so yesterday's bootstrap partition is never dropped mid-day (default outbox retention is 12h).
      const cleanup = await maintainPostgresCommandBookkeeping({
        sql: appSql,
        bindingIds: [bindingId],
        daysAhead: 1,
        retention: {
          replayWindowSeconds: 172_800,
          auditWindowSeconds: 172_800,
          publishedOutboxWindowSeconds: 172_800,
          publicStreamWindowSeconds: 172_800,
        },
      });
      expect(relay.selected).toBe(0);
      expect(lag.pendingEvents).toBe(0);
      expect(cleanup.dropped).toEqual([]);
      expect(meter.queries).toBeLessThanOrEqual(12);
      expect(meter.resultBytes).toBeLessThan(8 * 1024);

      // Budget 3: Per-command admission validation + persistence over 500+ rows stays O(1) in queries and bytes.
      meter.reset();
      const cmdIntent = { model: 'Widget', targetKey: 'widget-new', idempotencyKey: 'idem-new' };
      const cmdReceipt = neutralReceipt(999);
      const cmdScope = applicationCommandScope(bindingId, cmdIntent.model, cmdIntent.targetKey, cmdIntent.idempotencyKey, 'digest-999');
      await appSql.begin(async (tx) => {
        await validateCommandIntentScope(tx, bindingId, cmdScope, cmdReceipt, cmdIntent);
        await persistCommandAuthorizationAdmission(
          tx,
          bindingId,
          { name: 'widgets.update', version: 'v1' },
          { id: 'cmd-new', authorizationReceipt: cmdReceipt },
          cmdScope,
          cmdIntent,
        );
      });
      expect(meter.queries).toBeLessThanOrEqual(10);
      expect(meter.resultBytes).toBeLessThan(16 * 1024);
    } finally {
      await engine.close();
    }
  });
});
