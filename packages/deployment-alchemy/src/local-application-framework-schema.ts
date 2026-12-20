import { applicationLocalSqlRetirement } from './local-sql-retirement.js';
import { withPostgresSharedSchema } from '@archimancy/runtime/postgres-schema';
import { localApplicationFrameworkPostgresSchema } from '@archimancy/compiler/local-framework-schema';
import postgres from 'postgres';
import type { ApplicationLocalPostgresRuntimeBindingCapability } from './local-postgres-connection.js';

/**
 * @internal Called inside the admitted application lifetime, after restricted
 * SQL readiness and before generated workloads are declared. Never
 * accepts SQL, administrator credentials, or application migration sources.
 * The same idempotent schema converges a fresh database and a retained one, so
 * a reopen under a newer framework rolls its tables forward.
 */
export async function prepareLocalApplicationFrameworkSchema(
  binding: ApplicationLocalPostgresRuntimeBindingCapability,
  assertCurrent: () => Promise<void>,
  authorityLost?: AbortSignal,
): Promise<void> {
  const current = async () => { authorityLost?.throwIfAborted(); await assertCurrent(); authorityLost?.throwIfAborted(); };
  await current();
  const sql = postgres(binding.environmentValue(), {
    max: 1, connect_timeout: 5, idle_timeout: 1, prepare: false,
  });
  const retirement = applicationLocalSqlRetirement(sql, 2, authorityLost);
  const failures: unknown[] = [];
  try {
    await withPostgresSharedSchema({
      begin: work => sql.begin(async transaction => {
        await current();
        await work({ unsafe: async (query, parameters) => {
          await current();
          const rows = await transaction.unsafe(query, parameters);
          await current();
          return rows;
        } });
      }),
    }, {}, async transaction => {
      await current();
      await transaction.unsafe("SET LOCAL statement_timeout = '15s'");
      await current();
      await transaction.unsafe("SELECT pg_advisory_xact_lock(hashtext('archimancy.framework-schema/v1'))");
      await current();
      await transaction.unsafe(localApplicationFrameworkPostgresSchema());
      await current();
    });
  } catch (cause) { failures.push(authorityLost?.aborted ? authorityLost.reason : cause); }
  try { await retirement.close(); }
  catch (cause) { failures.push(cause); }
  if (failures.length === 1) throw failures[0];
  if (failures.length > 1) throw new AggregateError(failures,
    'Local framework initialization and SQL connection retirement failed.', { cause: failures[0] });
  await current();
}
