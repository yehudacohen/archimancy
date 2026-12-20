import { readMigrationFiles } from 'drizzle-orm/migrator';

export interface DrizzlePendingMigrationExecutor {
  unsafe(
    query: string,
    parameters?: (string | number)[],
  ): PromiseLike<readonly Record<string, unknown>[]>;
}

export interface DrizzlePendingMigrationSql extends DrizzlePendingMigrationExecutor {
  begin(
    callback: (tx: DrizzlePendingMigrationExecutor) => Promise<void>,
  ): Promise<void>;
}

const NON_TRANSACTIONAL_SQL_PATTERN =
  /\b(?:CREATE\s+(?:UNIQUE\s+)?INDEX\s+CONCURRENTLY|DROP\s+INDEX\s+CONCURRENTLY|REINDEX(?:\s*\([^)]*\))?\s+(?:INDEX|TABLE|SCHEMA|DATABASE|SYSTEM)\s+CONCURRENTLY)\b/iu;

function readDollarQuoteTag(sql: string, start: number): string | undefined {
  if (sql[start] !== '$') return undefined;
  let index = start + 1;
  while (index < sql.length) {
    const ch = sql[index];
    if (ch === '$') return sql.slice(start, index + 1);
    if (ch === undefined || !/[A-Za-z0-9_]/u.test(ch)) return undefined;
    if (index === start + 1 && /[0-9]/u.test(ch)) return undefined;
    index++;
  }
  return undefined;
}

/**
 * Strips SQL comments and string/identifier literals while preserving SQL keywords,
 * so comment/literal mentions of `CONCURRENTLY` do not bypass transactions.
 */
function stripSqlCommentsAndLiterals(sql: string): string {
  let out = '';
  let index = 0;
  while (index < sql.length) {
    const ch = sql[index];
    const next = sql[index + 1];
    if (ch === '-' && next === '-') {
      index += 2;
      while (index < sql.length && sql[index] !== '\n') index++;
      out += ' ';
      continue;
    }
    if (ch === '/' && next === '*') {
      let depth = 1;
      index += 2;
      while (index < sql.length && depth > 0) {
        if (sql[index] === '/' && sql[index + 1] === '*') {
          depth++;
          index += 2;
        } else if (sql[index] === '*' && sql[index + 1] === '/') {
          depth--;
          index += 2;
        } else {
          index++;
        }
      }
      out += ' ';
      continue;
    }
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      index++;
      while (index < sql.length) {
        if (sql[index] === quote) {
          if (sql[index + 1] === quote) {
            index += 2;
            continue;
          }
          index++;
          break;
        }
        index++;
      }
      out += ' ';
      continue;
    }
    if (ch === '$') {
      const tag = readDollarQuoteTag(sql, index);
      if (tag) {
        const close = sql.indexOf(tag, index + tag.length);
        index = close === -1 ? sql.length : close + tag.length;
        out += ' ';
        continue;
      }
    }
    out += ch;
    index++;
  }
  return out;
}

/**
 * Splits a SQL chunk on top-level semicolons so multiple non-transactional
 * statements (such as `CREATE INDEX CONCURRENTLY`) run individually rather
 * than inside PostgreSQL's implicit multi-statement transaction block.
 */
function splitTopLevelSqlStatements(sql: string): readonly string[] {
  const statements: string[] = [];
  let start = 0;
  let index = 0;
  while (index < sql.length) {
    const ch = sql[index];
    const next = sql[index + 1];
    if (ch === '-' && next === '-') {
      index += 2;
      while (index < sql.length && sql[index] !== '\n') index++;
      continue;
    }
    if (ch === '/' && next === '*') {
      let depth = 1;
      index += 2;
      while (index < sql.length && depth > 0) {
        if (sql[index] === '/' && sql[index + 1] === '*') {
          depth++;
          index += 2;
        } else if (sql[index] === '*' && sql[index + 1] === '/') {
          depth--;
          index += 2;
        } else {
          index++;
        }
      }
      continue;
    }
    if (ch === '\'' || ch === '"') {
      const quote = ch;
      index++;
      while (index < sql.length) {
        if (sql[index] === quote) {
          if (sql[index + 1] === quote) {
            index += 2;
            continue;
          }
          index++;
          break;
        }
        index++;
      }
      continue;
    }
    if (ch === '$') {
      const tag = readDollarQuoteTag(sql, index);
      if (tag) {
        const close = sql.indexOf(tag, index + tag.length);
        index = close === -1 ? sql.length : close + tag.length;
        continue;
      }
    }
    if (ch === ';') {
      const piece = sql.slice(start, index).trim();
      if (piece && stripSqlCommentsAndLiterals(piece).trim()) statements.push(piece);
      start = index + 1;
    }
    index++;
  }
  const tail = sql.slice(start).trim();
  if (tail && stripSqlCommentsAndLiterals(tail).trim()) statements.push(tail);
  return statements;
}

export function migrationRequiresOutsideTransaction(statements: readonly string[]): boolean {
  return statements.some(statement => NON_TRANSACTIONAL_SQL_PATTERN.test(stripSqlCommentsAndLiterals(statement)));
}

/**
 * Applies pending Drizzle SQL migrations one file per transaction so table locks
 * (e.g. ShareLock from CREATE INDEX) release between files instead of accumulating
 * across an entire multi-file batch. Migrations containing `CONCURRENTLY` index
 * operations execute their statements outside a transaction block before recording
 * the Drizzle ledger row.
 */
export async function applyApplicationDrizzlePendingMigrations(
  sql: DrizzlePendingMigrationSql,
  migrationsFolder: string,
): Promise<void> {
  const migrations = readMigrationFiles({ migrationsFolder });
  await sql.unsafe('CREATE SCHEMA IF NOT EXISTS "drizzle"');
  await sql.unsafe(
    'CREATE TABLE IF NOT EXISTS "drizzle"."__drizzle_migrations" (\n'
    + '  id SERIAL PRIMARY KEY,\n'
    + '  hash text NOT NULL,\n'
    + '  created_at bigint\n'
    + ')',
  );
  const latestRows = await sql.unsafe(
    'SELECT id, hash, created_at FROM "drizzle"."__drizzle_migrations" ORDER BY created_at DESC LIMIT 1',
  );
  const latestRow = latestRows[0];
  const lastCreatedAt = latestRow === undefined ? undefined : Number(latestRow['created_at']);
  if (lastCreatedAt !== undefined && !Number.isFinite(lastCreatedAt)) {
    throw new Error('POSTGRES_DRIZZLE_MIGRATION_LEDGER_INVALID');
  }
  const insertLedgerSql =
    'INSERT INTO "drizzle"."__drizzle_migrations" ("hash", "created_at") VALUES ($1, $2)';

  for (const migration of migrations) {
    if (lastCreatedAt !== undefined && lastCreatedAt >= migration.folderMillis) continue;
    const nonEmptyStatements = migration.sql.filter(statement => statement.trim().length > 0);
    if (migrationRequiresOutsideTransaction(nonEmptyStatements)) {
      const individualStatements = nonEmptyStatements.flatMap(splitTopLevelSqlStatements);
      for (const statement of individualStatements) {
        await sql.unsafe(statement);
      }
      await sql.unsafe(insertLedgerSql, [migration.hash, migration.folderMillis]);
      continue;
    }
    await sql.begin(async tx => {
      for (const statement of nonEmptyStatements) {
        await tx.unsafe(statement);
      }
      await tx.unsafe(insertLedgerSql, [migration.hash, migration.folderMillis]);
    });
  }
}
