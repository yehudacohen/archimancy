import { withPostgresSharedSchema } from '@archimancy/runtime/postgres-schema';
import { assertDecisionInvocationRecord, sameDecisionInvocationRecord, type DecisionInvocationRecord, type DecisionInvocationStore } from '@archimancy/ml';
import postgres, { type Sql, type TransactionSql } from 'postgres';
import { leaseApplicationPostgresPool } from './shared-pool.js';

export interface PostgresDecisionInvocationStoreOptions { readonly databaseUrl: string; readonly applicationId: string; readonly deploymentId: string; readonly maximumConnections?: number; }
export interface PostgresDecisionInvocationStore extends DecisionInvocationStore { initialize(): Promise<void>; close(): Promise<void>; }

/** Retained generic decision custody; applications still own decision semantics and effects. */
export function createPostgresDecisionInvocationStore(options: PostgresDecisionInvocationStoreOptions): PostgresDecisionInvocationStore {
  const databaseUrl = required(options.databaseUrl, 'Decision invocation databaseUrl'); const applicationId = required(options.applicationId, 'Decision invocation applicationId'); const deploymentId = required(options.deploymentId, 'Decision invocation deploymentId');
  positiveInteger(options.maximumConnections ?? 4, 'Decision invocation maximumConnections');
  const sql = leaseApplicationPostgresPool(postgres, databaseUrl); let initialized: Promise<void> | undefined;
  const initialize = () => (initialized ??= ensure(sql));
  return {
    async initialize() { await initialize(); },
    async read(logicalInvocationId) {
      await initialize(); required(logicalInvocationId, 'Decision logical invocation ID');
      const rows = await sql<{ record: unknown }[]>`SELECT record FROM archimancy_decision_invocations WHERE application_id = ${applicationId} AND deployment_id = ${deploymentId} AND logical_invocation_id = ${logicalInvocationId}`;
      if (!rows[0]) return undefined; assertDecisionInvocationRecord(logicalInvocationId, rows[0].record); return structuredClone(rows[0].record);
    },
    async compareAndSet(logicalInvocationId, expected, next) {
      await initialize(); required(logicalInvocationId, 'Decision logical invocation ID'); assertDecisionInvocationRecord(logicalInvocationId, next); if (expected) assertDecisionInvocationRecord(logicalInvocationId, expected);
      return sql.begin(async transaction => {
        await transaction`SELECT pg_advisory_xact_lock(hashtextextended(${JSON.stringify([applicationId, deploymentId, logicalInvocationId])}, 0))`;
        const rows = await transaction<{ record: unknown }[]>`SELECT record FROM archimancy_decision_invocations WHERE application_id = ${applicationId} AND deployment_id = ${deploymentId} AND logical_invocation_id = ${logicalInvocationId} FOR UPDATE`;
        const current = rows[0]?.record; if (!sameRecord(logicalInvocationId, current, expected)) return false;
        if (current === undefined) await transaction`INSERT INTO archimancy_decision_invocations (application_id, deployment_id, logical_invocation_id, record) VALUES (${applicationId}, ${deploymentId}, ${logicalInvocationId}, ${transaction.json(jsonValue(next))})`;
        else await transaction`UPDATE archimancy_decision_invocations SET record = ${transaction.json(jsonValue(next))}, updated_at = now() WHERE application_id = ${applicationId} AND deployment_id = ${deploymentId} AND logical_invocation_id = ${logicalInvocationId}`;
        return true;
      });
    },
    async close() { await sql.end({ timeout: 5 }); },
  };
}
async function ensure(sql: Sql) {
  await withPostgresSharedSchema<TransactionSql>(sql, {}, async sql => { await sql.unsafe('CREATE TABLE IF NOT EXISTS archimancy_decision_invocations (application_id text NOT NULL, deployment_id text NOT NULL, logical_invocation_id text NOT NULL, record jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (application_id, deployment_id, logical_invocation_id))');
  });
}
function sameRecord(logicalInvocationId: string, current: unknown, expected: DecisionInvocationRecord | undefined) {
  if (current === undefined) return expected === undefined;
  assertDecisionInvocationRecord(logicalInvocationId, current);
  return expected !== undefined && sameDecisionInvocationRecord(current, expected);
}
function required(value: string, label: string) { if (!value?.trim()) throw new Error(`${label} must be non-empty.`); return value; }
function positiveInteger(value: number, label: string) { if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${label} must be a positive integer.`); return value; }
// postgres-js narrows JSON helpers more than the validated versioned contract.
// typecast: JSON column values are passed to postgres.js, which serializes them.
function jsonValue(value: unknown): never { return value as never; }
