// typecast-file-boundary: PGlite and Drizzle expose structurally compatible clients whose declarations name the root PGlite class.
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '@archimancy/archimancy/postgres-runtime-contract';
import type { PGlite, Transaction } from '@electric-sql/pglite';
import { PgDialect } from 'drizzle-orm/pg-core';
import { PgliteSession, PgliteTransaction } from 'drizzle-orm/pglite';

/** PostgreSQL type OIDs whose text form the postgres-js adapter returns unparsed. */
const INT8_OID = 20;

/**
 * Parsers that make PGlite rows match the postgres-js adapter the framework is
 * qualified against: `bigint` columns arrive as decimal strings, not BigInt.
 */
export const pgliteApplicationParsers = Object.freeze({ [INT8_OID]: (value: string) => value });

type PgliteQueryable = Pick<PGlite, 'query' | 'exec'> | Pick<Transaction, 'query' | 'exec'>;

async function unsafe(client: PgliteQueryable, query: string, parameters: readonly unknown[]): Promise<readonly Record<string, unknown>[]> {
  if (parameters.length === 0) {
    // postgres-js runs a parameterless `unsafe` through the simple protocol, so
    // framework callers may send several statements at once. Keep that contract.
    const results = await client.exec(query);
    return (results.at(-1)?.rows ?? []) as readonly Record<string, unknown>[];
  }
  const result = await client.query<Record<string, unknown>>(query, [...parameters]);
  return result.rows;
}

function json(value: unknown): unknown {
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new TypeError('PGlite JSON parameter is not serializable.');
  return serialized;
}

/**
 * Binds one PGlite transaction to the framework's PostgreSQL transaction
 * contract, including the Drizzle view the command kernel uses for staged
 * reads and savepoint-nested participant writes.
 */
export function pgliteApplicationTransactionSql(transaction: Transaction, dialect = new PgDialect()): ApplicationPostgresTransactionSql {
  const session = new PgliteSession<Record<string, never>, Record<string, never>>(transaction as unknown as PGlite, dialect, undefined);
  const database = new PgliteTransaction<Record<string, never>, Record<string, never>>(dialect, session, undefined);
  return Object.freeze({
    unsafe: (query: string, parameters: readonly unknown[] = []) => unsafe(transaction, query, parameters),
    json,
    database,
  });
}

export interface PgliteApplicationSqlOptions {
  /** Close the PGlite instance on `end()`. Off for a store-shared database. */
  readonly ownsDatabase?: boolean;
}

/**
 * The framework's `ApplicationPostgresSql` seam over one embedded PGlite
 * database. PGlite has a single connection, so transactions are serialized by
 * PGlite itself; framework code that already receives `sql` (outbox relay,
 * stream source and processor store, command kernel via `transaction`) runs
 * unchanged.
 */
export function createPgliteApplicationSql(database: PGlite, options: PgliteApplicationSqlOptions = {}): ApplicationPostgresSql {
  const dialect = new PgDialect();
  return Object.freeze({
    unsafe: (query: string, parameters: readonly unknown[] = []) => unsafe(database, query, parameters),
    json,
    begin: <TResult>(operation: (transaction: ApplicationPostgresTransactionSql) => Promise<TResult>) =>
      database.transaction(transaction => operation(pgliteApplicationTransactionSql(transaction, dialect))),
    async end() {
      if (options.ownsDatabase && !database.closed) await database.close();
    },
  });
}
