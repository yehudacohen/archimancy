import type { ApplicationAuthorityPostgresTransaction } from './postgres.js';

/** Package-private canonical revision SQL. Same transaction/lock discipline as
 * the existing authority repository; not a caller-selected counter or store. */
export async function ensureRevisionRow(sql: ApplicationAuthorityPostgresTransaction, application: string): Promise<void> {
  await sql.unsafe(
    `INSERT INTO archimancy_authority_revisions (application, revision)
     VALUES ($1, 0)
     ON CONFLICT (application) DO NOTHING`,
    [application],
  );
}

export async function bumpRevision(sql: ApplicationAuthorityPostgresTransaction, application: string): Promise<void> {
  await ensureRevisionRow(sql, application);
  await sql.unsafe(
    'UPDATE archimancy_authority_revisions SET revision = revision + 1 WHERE application = $1',
    [application],
  );
}
