import {
  type ApplicationPostgresSql,
  type ApplicationPostgresTransactionSql,
  forgetApplicationPostgresTransactionSettings,
} from '@archimancy/archimancy/postgres-runtime-contract';
import { PgDialect } from 'drizzle-orm/pg-core';
import { PostgresJsSession, PostgresJsTransaction } from 'drizzle-orm/postgres-js/session';
import type postgres from 'postgres';
import type { TransactionSql } from 'postgres';

type PostgresTransactionDriver = Pick<TransactionSql, 'unsafe' | 'savepoint'>;

export function postgresTransactionDatabase(transaction: PostgresTransactionDriver, dialect: PgDialect) {
  // Drizzle consumes this exact transaction's unsafe and savepoint methods.
  // Its session declaration constrains the first argument to the root Sql
  // client even though its own transaction implementation supplies TransactionSql.
  const session = Reflect.construct(PostgresJsSession, [transaction, dialect, undefined]);
  return new PostgresJsTransaction(dialect, session, undefined);
}

// typecast-boundary: postgres-js and Drizzle expose mutually compatible
// runtime values with declarations that cannot express this decorated adapter.
export function createApplicationPostgresSqlFromNative(
  native: ReturnType<typeof postgres>,
): ApplicationPostgresSql {
  const dialect = new PgDialect();
  return {
    // Preserve postgres-js's established command/runtime contract exactly.
    // typecast: postgres-js exposes a wider variadic generic than the stable
    // Archimancy SQL boundary, while their runtime call signatures are identical.
    unsafe: native.unsafe.bind(native) as ApplicationPostgresSql['unsafe'],
    json: native.json.bind(native),
    // typecast: adapt postgres-js's generic transaction callback once at the
    // provider boundary while preserving the framework's qualified contract.
    begin: ((operation: (
      transaction: ApplicationPostgresTransactionSql,
    ) => unknown) => native.begin(async (transaction) => {
      // A Drizzle savepoint may install or revert transaction settings the framework does not checkpoint, so once
      // one settles the framework installs its trusted context again.
      const database = postgresTransactionDatabase({
        unsafe: transaction.unsafe.bind(transaction),
        // typecast: postgres-js declares a named and tagged-template overload; Drizzle uses the callback form.
        savepoint: ((...args: Parameters<TransactionSql['savepoint']>) => transaction.savepoint(...args)
          .finally(() => forgetApplicationPostgresTransactionSettings(transaction))) as TransactionSql['savepoint'],
      }, dialect);
      // Adapter-owned boundary: attach the Drizzle view without replacing or
      // wrapping the postgres-js transaction that the durable command kernel
      // has already qualified. PostgresJsTransaction uses savepoints for
      // nested relational.run()/transaction() calls.
      Object.defineProperty(transaction, 'database', {
        configurable: true,
        enumerable: false,
        value: database,
      });
      // typecast: the native transaction has just been decorated with the
      // Drizzle database required by ApplicationPostgresTransactionSql.
      return operation(
        transaction as unknown as ApplicationPostgresTransactionSql,
      );
    })) as ApplicationPostgresSql['begin'],
    end: native.end.bind(native),
  };
}
