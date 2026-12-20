// Test-only real PostgreSQL adapter. Importing this file starts no process.
// This is not provider/native authority or original-state proof.
import postgres from 'postgres';
import { applyApplicationDrizzlePendingMigrations } from '../../src/postgres-drizzle-pending-migrations.js';
import { assertApplicationPostgresRetainedMigrationSourceCurrent, type VerifiedApplicationPostgresRetainedMigrationSource } from '@archimancy/compiler/postgres-retained-migration-source';
import { canonicalApplicationPostgresConnection, executeApplicationPostgresRetainedMigrationPsql, type ApplicationPostgresMigrationPsqlAction } from '../../src/postgres-retained-migration-psql.js';
import type { ApplicationPostgresRetainedMigrationObservation } from '@archimancy/deployment-contract';
import { applicationPostgresRetainedMigrationClientArgumentsForTest,
  issueApplicationPostgresRetainedMigrationRuntimeForTest } from '../../src/postgres-retained-migration-executor.js';

export interface OwnedV6SqlSession {
  unsafe(statement: string): Promise<readonly Record<string, unknown>[]>;
}
export interface OwnedV6Fixture {
  /** SAME actual fresh password-authenticated restricted-role connection used by psql and postgres-js. */
  readonly connection: string;
  /** Pinned by owning fixture setup, never derived from the observed session. */
  readonly expectedIdentity: { readonly database: string; readonly role: string };
  /** Test-only selected-envelope identity; does not attest a Kubernetes/native provider. */
  readonly connectionIdentity: { readonly uid: string; readonly resourceVersion: string };
  assertOwnedCurrent(): Promise<void>;
  /** SAME queried session, rechecked after evidence reads before retention. */
  assertSessionCurrent(sql: OwnedV6SqlSession): Promise<void>;
  /** Registered before queries; returned idempotent close untracks on success. */
  ownClient(close: () => Promise<void>): () => Promise<void>;
  retainObservation(value: ApplicationPostgresRetainedMigrationObservation): Promise<void>;
}

function integer(value: unknown): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 0) throw Error('REAL_V6_OBSERVATION_INTEGER_INVALID');
  return result;
}
function string(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) throw Error('REAL_V6_OBSERVATION_STRING_INVALID');
  return value;
}

/** Real catalog/ledger rows, not planned or in-memory observation advancement.
 * Mirrors the maintained session's query semantics for the neutral fixture.
 * This test adapter does not independently qualify that production observer. */
async function observe(sql: ReturnType<typeof postgres>, lockScope: string): Promise<ApplicationPostgresRetainedMigrationObservation> {
  const relations = await sql.unsafe("SELECT to_regclass('drizzle.__drizzle_migrations')::text AS drizzle, to_regclass('public.archimancy_migration_adoptions')::text AS adoption, to_regclass('public.archimancy_migration_history')::text AS history");
  if (relations.length !== 1) throw Error('REAL_V6_RELATION_OBSERVATION_INVALID');
  const present = relations[0];
  const ledger = present?.drizzle ? await sql.unsafe('SELECT hash, created_at::bigint::text AS "createdAt" FROM drizzle.__drizzle_migrations ORDER BY id') : [];
  const adoptions = present?.adoption ? await sql.unsafe('SELECT descriptor_digest AS "descriptorDigest" FROM public.archimancy_migration_adoptions WHERE lock_scope = $1', [lockScope]) : [];
  if (adoptions.length > 1) throw Error('REAL_V6_ADOPTION_OBSERVATION_INVALID');
  const sources = adoptions.length === 1 ? await sql.unsafe('SELECT source_key AS key, source_digest AS digest, source_hash AS hash, source_created_at::bigint::text AS "createdAt" FROM public.archimancy_migration_adoption_sources WHERE lock_scope = $1 ORDER BY source_index', [lockScope]) : [];
  const history = present?.history ? await sql.unsafe('SELECT migration_kind AS "migrationKind", migration_key AS "migrationKey", digest, source_key AS "sourceKey", source_digest AS "sourceDigest" FROM public.archimancy_migration_history ORDER BY applied_at, digest') : [];
  return {
    drizzleLedger: ledger.map(row => ({ hash: string(row.hash), createdAt: integer(row.createdAt) })),
    ...(adoptions[0] ? { adoption: { descriptorDigest: string(adoptions[0].descriptorDigest),
      entries: sources.map(row => ({ key: string(row.key), digest: string(row.digest), hash: string(row.hash), createdAt: integer(row.createdAt) })) } } : {}),
    archimancyHistory: history.map(row => ({ migrationKind: string(row.migrationKind),
      migrationKey: row.migrationKey === null ? null : string(row.migrationKey), digest: string(row.digest),
      sourceKey: row.sourceKey === null || row.sourceKey === undefined ? null : string(row.sourceKey),
      sourceDigest: row.sourceDigest === null || row.sourceDigest === undefined ? null : string(row.sourceDigest) })),
  };
}

export function issueOwnedV6RealRuntime(fixture: OwnedV6Fixture, source: VerifiedApplicationPostgresRetainedMigrationSource) {
  const connection = canonicalApplicationPostgresConnection(fixture.connection);
  const client = applicationPostgresRetainedMigrationClientArgumentsForTest(connection);
  if (client.options.username !== fixture.expectedIdentity.role || client.options.database !== fixture.expectedIdentity.database) {
    throw Error('REAL_V6_EXPECTED_IDENTITY_MISMATCH');
  }
  const exactSql: { action: ApplicationPostgresMigrationPsqlAction; sql: string }[] = [
    { action: 'record-exact-adoption', sql: source.adoptionSql },
    { action: 'apply-archimancy-framework', sql: source.frameworkSql },
    ...(source.supplementalSql ?? []).map(value => ({ action: 'apply-source-supplemental' as const, sql: value.sql })),
    ...(source.afterFrameworkSql === undefined ? [] : [{ action: 'apply-after-framework' as const, sql: source.afterFrameworkSql }]),
  ];
  return issueApplicationPostgresRetainedMigrationRuntimeForTest({
    readSelectedConnection: async () => {
      await fixture.assertOwnedCurrent();
      return { ...fixture.connectionIdentity, value: connection };
    },
    assertConnectionBindingCurrent: () => fixture.assertOwnedCurrent(),
    openDatabase: async selectedConnection => {
      await fixture.assertOwnedCurrent();
      if (canonicalApplicationPostgresConnection(selectedConnection) !== connection) throw Error('REAL_V6_CONNECTION_CHANGED');
      const options = applicationPostgresRetainedMigrationClientArgumentsForTest(connection);
      const sql = postgres(options.options);
      const close = fixture.ownClient(async () => { await sql.end({ timeout: 2 }); });
      try {
        await fixture.assertSessionCurrent({ unsafe: statement => sql.unsafe(statement) });
        return {
          observe: async lockScope => {
            await fixture.assertOwnedCurrent();
            const value = await observe(sql, lockScope);
            await fixture.assertSessionCurrent({ unsafe: statement => sql.unsafe(statement) });
            await fixture.retainObservation(value);
            return value;
          },
          applyDrizzlePending: async path => {
            await fixture.assertOwnedCurrent();
            await applyApplicationDrizzlePendingMigrations(sql, path);
            await fixture.assertSessionCurrent({ unsafe: statement => sql.unsafe(statement) });
          },
          close,
        };
      } catch (cause) {
        try { await close(); } catch (retirement) { throw new AggregateError([cause, retirement], 'Real v6 session failed and did not close.'); }
        throw cause;
      }
    },
    executePsql: async (sql, selectedConnection, action) => {
      await fixture.assertOwnedCurrent();
      if (canonicalApplicationPostgresConnection(selectedConnection) !== connection) throw Error('REAL_V6_CONNECTION_CHANGED');
      await assertApplicationPostgresRetainedMigrationSourceCurrent(source);
      if (exactSql.filter(value => value.action === action && value.sql === sql).length !== 1) {
        throw Error('REAL_V6_EXACT_ISSUED_SQL_REQUIRED');
      }
      // Reuse the production stdin/password/SQLSTATE/awaited-retirement psql
      // port. No second psql spawner, file reload race or arbitrary SQL executor.
      // The owning fixture must pin its real psql PATH and require password auth.
      await executeApplicationPostgresRetainedMigrationPsql(sql, connection, action);
      await fixture.assertOwnedCurrent();
      await assertApplicationPostgresRetainedMigrationSourceCurrent(source);
    },
  });
}
