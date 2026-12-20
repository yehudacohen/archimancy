export type DatabaseBranchBackend = 'postgres-template' | 'cnpg-snapshot';

export interface DatabaseBranchRedactionPolicy {
  readonly mode: 'none' | 'mask-pii' | 'synthetic';
  /** Map of table name -> columns to mask or replace with deterministic synthetic values. */
  readonly tables?: Readonly<Record<string, readonly string[]>>;
}

export interface DatabaseBranchOptions {
  /** Source environment name (for example `'local'` or `'staging'`). */
  readonly from: string;
  /** Logical database id to branch; defaults to the application's primary database. */
  readonly database?: string;
  /** Optional PII redaction policy applied after branching. */
  readonly redactPolicy?: DatabaseBranchRedactionPolicy;
  /** Optional advisory retention window (for example `'24h'` or `'7d'`). */
  readonly ttl?: string;
}

export interface LocalPostgresTemplateBranchDetails {
  readonly sourceDatabase: string;
  readonly targetDatabase: string;
  readonly ownerRole: string;
  readonly sqlStatements: readonly string[];
}

export interface CnpgSnapshotBranchDetails {
  readonly sourceCluster: string;
  readonly targetCluster: string;
  readonly sourceNamespace: string;
  readonly targetNamespace: string;
  readonly snapshotMethod: 'volumeSnapshot' | 'barmanObjectStore';
  readonly backupBucket?: string;
}

export interface DatabaseBranchPlan {
  readonly apiVersion: 'archimancy.databaseBranch/v1alpha1';
  readonly name: string;
  readonly sourceEnvironment: string;
  readonly databaseId: string;
  readonly backend: DatabaseBranchBackend;
  readonly strategy: 'postgres-create-database-template' | 'cnpg-cluster-bootstrap-recovery';
  readonly createdBranchDatabaseName: string;
  readonly redactPolicy: DatabaseBranchRedactionPolicy;
  readonly ttl?: string;
  readonly localTemplate?: LocalPostgresTemplateBranchDetails;
  readonly cnpgRecovery?: CnpgSnapshotBranchDetails;
}

export interface RuntimeDatabaseBranchingController {
  readonly backend: DatabaseBranchBackend;
  branch(name: string, options: DatabaseBranchOptions): DatabaseBranchPlan;
}

export interface SqlBranchQueryRunner {
  query(sql: string): Promise<unknown>;
}

const branchNamePattern = /^[a-z][a-z0-9_-]{0,47}$/u;
const sqlIdentifierPattern = /^[a-z_][a-z0-9_]{0,62}$/u;

export function assertBranchName(name: string): string {
  if (typeof name !== 'string' || !branchNamePattern.test(name)) {
    throw new TypeError(
      `Database branch name must match ${branchNamePattern.source}, got ${JSON.stringify(name)}.`,
    );
  }
  return name;
}

export function normalizeSqlIdentifier(value: string, label: string): string {
  const normalized = value.toLowerCase().replaceAll('-', '_');
  if (!sqlIdentifierPattern.test(normalized)) {
    throw new TypeError(`${label} cannot be safely represented as a PostgreSQL identifier: ${JSON.stringify(value)}.`);
  }
  return normalized;
}

export function quoteSqlIdentifier(identifier: string): string {
  const safe = normalizeSqlIdentifier(identifier, 'SQL identifier');
  return `"${safe}"`;
}

export function buildRedactionSqlStatements(
  policy: DatabaseBranchRedactionPolicy,
): readonly string[] {
  if (policy.mode === 'none' || !policy.tables) return Object.freeze([]);
  const statements: string[] = [];
  for (const [table, columns] of Object.entries(policy.tables).sort(([a], [b]) => a.localeCompare(b))) {
    if (columns.length === 0) continue;
    const quotedTable = quoteSqlIdentifier(table);
    const assignments = [...columns]
      .sort()
      .map((column) => {
        const quotedColumn = quoteSqlIdentifier(column);
        return policy.mode === 'mask-pii'
          ? `${quotedColumn} = CASE WHEN ${quotedColumn} IS NULL THEN NULL ELSE CONCAT('redacted_', SUBSTRING(MD5(${quotedColumn}::text), 1, 12)) END`
          : `${quotedColumn} = CONCAT('synthetic_', SUBSTRING(MD5(${quotedColumn}::text), 1, 12))`;
      });
    statements.push(`UPDATE ${quotedTable} SET ${assignments.join(', ')};`);
  }
  return Object.freeze(statements);
}

/**
 * Executes a local PostgreSQL template COW branch plan against a caller-owned SQL runner.
 * Only plans produced with `backend: 'postgres-template'` are accepted.
 */
export async function executeLocalDatabaseBranchPlan(
  plan: DatabaseBranchPlan,
  runner: SqlBranchQueryRunner,
): Promise<void> {
  if (plan.backend !== 'postgres-template' || !plan.localTemplate) {
    throw new Error(
      `DATABASE_BRANCH_BACKEND_MISMATCH: expected backend "postgres-template", received "${plan.backend}".`,
    );
  }
  for (const statement of plan.localTemplate.sqlStatements) {
    await runner.query(statement);
  }
}
