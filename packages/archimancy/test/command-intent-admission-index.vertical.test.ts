// typecast-file-boundary: PGlite query adapter bridges WASM PostgreSQL into ApplicationPostgresSql for EXPLAIN plan verification.
import { PGlite } from '@electric-sql/pglite';
import type { ApplicationAuthorizationReceipt } from '@archimancy/core';
import { describe, expect, test } from 'vitest';
import { applicationModelMigrationSql } from '../src/application-models.js';
import { persistCommandAuthorizationAdmission } from '../src/command-authorization-admission.js';
import {
  ApplicationCommandIntentScopeConflictError,
  commandIntentKey,
  validateCommandIntentScope,
} from '../src/command-intent-admission.js';
import { applicationCommandScope } from '../src/command-runtime-contract.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';
import { maintainPostgresCommandBookkeeping } from '../src/processor-runtime.js';

interface PlanNode {
  readonly 'Node Type'?: string;
  readonly 'Relation Name'?: string;
  readonly 'Index Name'?: string;
  readonly 'Actual Rows'?: number;
  readonly 'Rows Removed by Filter'?: number;
  readonly Plans?: readonly PlanNode[];
}

function collectPlanNodes(root: PlanNode): PlanNode[] {
  const nodes: PlanNode[] = [root];
  for (const child of root.Plans ?? []) nodes.push(...collectPlanNodes(child));
  return nodes;
}

function pgliteSqlAdapter(engine: PGlite): ApplicationPostgresSql {
  const tx: ApplicationPostgresTransactionSql = {
    async unsafe(query: string, parameters: readonly unknown[] = []) {
      const result = await engine.query<Record<string, unknown>>(query, [...parameters]);
      return result.rows;
    },
    json(value: unknown) {
      return JSON.stringify(value);
    },
  };
  return {
    async unsafe(query: string, parameters: readonly unknown[] = []) {
      const result = await engine.query<Record<string, unknown>>(query, [...parameters]);
      return result.rows;
    },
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
}

function neutralReceipt(digest = 'digest-a'): ApplicationAuthorizationReceipt {
  return {
    apiVersion: 'archimancy.authorizationReceipt/v1alpha1',
    application: 'neutral-app',
    operationId: 'models.Widget.rename.v1',
    authorizationUse: 'command-write',
    authorityRevision: 'auth-rev-1',
    catalogRevision: 'cat-rev-1',
    trustedContextDigest: digest,
    principal: {
      id: 'principal-1',
      kind: 'service',
      identity: { issuer: 'neutral', subject: 'worker-1' },
    },
    decision: 'allow',
    decidedAt: '2026-12-06T00:00:00.000Z',
  } as unknown as ApplicationAuthorizationReceipt;
}

describe('Command admission O(1) lookup, idempotency_key persistence, and legacy backfill', () => {
  test('uses archimancy_command_admissions_legacy_intent_null for O(1) lookup across 600 seeded admissions, detects legacy conflicts, and backfills null intent keys', async () => {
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
      const sql = pgliteSqlAdapter(engine);
      const bindingId = 'Widget-widgets.rename.v1';
      const receipt = neutralReceipt('digest-primary');

      // Seed 600 modern admissions with populated intent_key + idempotency_key.
      await sql.begin(async (tx) => {
        for (let i = 0; i < 600; i += 1) {
          const intent = { model: 'Widget', targetKey: `widget-${i}`, idempotencyKey: `idem-${i}` };
          const scope = applicationCommandScope(bindingId, intent.model, intent.targetKey, intent.idempotencyKey, 'digest-primary');
          const key = commandIntentKey(bindingId, receipt, intent);
          await tx.unsafe(
            `INSERT INTO archimancy_command_admissions (scope, command, binding_id, command_id, authorization_receipt, intent_key, idempotency_key)
             VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)`,
            [scope, 'widgets.rename.v1', bindingId, `cmd-${i}`, tx.json(receipt), key, intent.idempotencyKey],
          );
        }
      });
      await engine.exec('ANALYZE archimancy_command_admissions; ANALYZE archimancy_command_inbox;');

      // 1. persistCommandAuthorizationAdmission populates both intent_key and idempotency_key.
      const freshIntent = { model: 'Widget', targetKey: 'widget-fresh', idempotencyKey: 'idem-fresh' };
      const freshScope = applicationCommandScope(bindingId, freshIntent.model, freshIntent.targetKey, freshIntent.idempotencyKey, 'digest-primary');
      await sql.begin(async (tx) => {
        await persistCommandAuthorizationAdmission(
          tx,
          bindingId,
          { name: 'widgets.rename', version: 'v1' },
          { id: 'cmd-fresh', authorizationReceipt: receipt },
          freshScope,
          freshIntent,
        );
      });
      const persisted = await engine.query<{ intent_key: string | null; idempotency_key: string | null }>(
        'SELECT intent_key, idempotency_key FROM archimancy_command_admissions WHERE scope = $1',
        [freshScope],
      );
      expect(persisted.rows[0]?.intent_key).toBe(commandIntentKey(bindingId, receipt, freshIntent));
      expect(persisted.rows[0]?.idempotency_key).toBe('idem-fresh');

      // 2. EXPLAIN (ANALYZE, FORMAT JSON) proves the legacy intent_key IS NULL query uses the partial index and reads 0 rows.
      const explain = await engine.query<{ 'QUERY PLAN': readonly { readonly Plan: PlanNode }[] }>(
        `EXPLAIN (ANALYZE, FORMAT JSON)
         SELECT scope, (CASE WHEN jsonb_typeof(authorization_receipt) = 'string' THEN (authorization_receipt #>> '{}')::jsonb ELSE authorization_receipt END)->>'trustedContextDigest' AS context_digest
         FROM archimancy_command_admissions
         WHERE intent_key IS NULL AND binding_id = $1 AND scope <> $2
           AND (idempotency_key IS NULL OR idempotency_key = $7)
           AND NOT EXISTS (SELECT 1 FROM archimancy_command_inbox inbox WHERE inbox.scope = archimancy_command_admissions.scope)
           AND (CASE WHEN jsonb_typeof(authorization_receipt) = 'string' THEN (authorization_receipt #>> '{}')::jsonb ELSE authorization_receipt END)->>'application' = $3
           AND (CASE WHEN jsonb_typeof(authorization_receipt) = 'string' THEN (authorization_receipt #>> '{}')::jsonb ELSE authorization_receipt END)->'principal'->>'id' = $4
           AND (CASE WHEN jsonb_typeof(authorization_receipt) = 'string' THEN (authorization_receipt #>> '{}')::jsonb ELSE authorization_receipt END)->'principal'->>'kind' = $5
           AND (CASE WHEN jsonb_typeof(authorization_receipt) = 'string' THEN (authorization_receipt #>> '{}')::jsonb ELSE authorization_receipt END)->'principal'->'identity' = $6::jsonb`,
        [bindingId, 'scope-probe', receipt.application, receipt.principal.id, receipt.principal.kind, JSON.stringify(receipt.principal.identity), 'idem-probe'],
      );
      const planRoot = explain.rows[0]?.['QUERY PLAN']?.[0]?.Plan;
      expect(planRoot).toBeDefined();
      const nodes = collectPlanNodes(planRoot!);
      // Admissions are partitioned by day: the populated partitions must be read through their copy of the partial index.
      const legacyIndexes = new Set((await engine.query<{ name: string }>(
        "SELECT c.relname AS name FROM pg_inherits i JOIN pg_class c ON c.oid = i.inhrelid WHERE i.inhparent = 'archimancy_command_admissions_legacy_intent_null'::regclass",
      )).rows.map((row) => row.name));
      const populated = new Set((await engine.query<{ name: string }>(
        'SELECT DISTINCT tableoid::regclass::text AS name FROM archimancy_command_admissions',
      )).rows.map((row) => row.name));
      const admissionNodes = nodes.filter((node) => populated.has(String(node['Relation Name'])));
      expect(admissionNodes.length).toBeGreaterThan(0);
      expect(admissionNodes.some((node) => legacyIndexes.has(String(node['Index Name'])))).toBe(true);
      expect(admissionNodes.every((node) => node['Node Type'] !== 'Seq Scan')).toBe(true);
      expect(admissionNodes.every((node) => (node['Actual Rows'] ?? 0) === 0)).toBe(true);

      // 3. Un-migrated legacy admission (intent_key IS NULL, no inbox row yet) still blocks competing context scope.
      const legacyIntent = { model: 'Widget', targetKey: 'widget-legacy', idempotencyKey: 'idem-legacy' };
      const legacyScope = applicationCommandScope(bindingId, legacyIntent.model, legacyIntent.targetKey, legacyIntent.idempotencyKey, 'digest-old');
      const legacyReceipt = neutralReceipt('digest-old');
      await engine.query(
        `INSERT INTO archimancy_command_admissions (scope, command, binding_id, command_id, authorization_receipt, intent_key, idempotency_key)
         VALUES ($1, $2, $3, $4, $5::jsonb, NULL, NULL)`,
        [legacyScope, 'widgets.rename.v1', bindingId, 'cmd-legacy', JSON.stringify(legacyReceipt)],
      );
      const competingScope = applicationCommandScope(bindingId, legacyIntent.model, legacyIntent.targetKey, legacyIntent.idempotencyKey, 'digest-new');
      await expect(
        sql.begin((tx) => validateCommandIntentScope(tx, bindingId, competingScope, neutralReceipt('digest-new'), legacyIntent)),
      ).rejects.toBeInstanceOf(ApplicationCommandIntentScopeConflictError);

      // 4. Once the legacy row is recorded in archimancy_command_inbox, bookkeeping maintenance backfills intent_key + idempotency_key in bounded batches.
      await engine.query(
        `INSERT INTO archimancy_command_inbox (scope, binding_id, model, target_key, idempotency_key, message_id, input, authorization_receipt)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`,
        [legacyScope, bindingId, legacyIntent.model, legacyIntent.targetKey, legacyIntent.idempotencyKey, 'cmd-legacy', '{}', JSON.stringify(legacyReceipt)],
      );
      const cleanup = await maintainPostgresCommandBookkeeping({
        sql,
        bindingIds: [bindingId],
        batchSize: 50,
        daysAhead: 1,
      });
      expect(cleanup.admissionsBackfilled).toBe(1);

      const remainingNull = await engine.query<{ count: string }>(
        'SELECT count(*)::text AS count FROM archimancy_command_admissions WHERE intent_key IS NULL',
      );
      expect(Number(remainingNull.rows[0]?.count)).toBe(0);
      const backfilledRow = await engine.query<{ intent_key: string | null; idempotency_key: string | null }>(
        'SELECT intent_key, idempotency_key FROM archimancy_command_admissions WHERE scope = $1',
        [legacyScope],
      );
      expect(backfilledRow.rows[0]?.intent_key).toBe(commandIntentKey(bindingId, legacyReceipt, legacyIntent));
      expect(backfilledRow.rows[0]?.idempotency_key).toBe('idem-legacy');
    } finally {
      await engine.close();
    }
  });
});
