import {
  type ApplicationPostgresSql,
  type ApplicationPostgresTransactionSql,
  currentPostgresQueryCancelSignal,
  forgetApplicationPostgresTransactionSettings,
} from '@archimancy/archimancy/postgres-runtime-contract';
import { PgDialect } from 'drizzle-orm/pg-core';
import { PostgresJsSession, PostgresJsTransaction } from 'drizzle-orm/postgres-js/session';
import type postgres from 'postgres';
import type { TransactionSql } from 'postgres';
import { withApplicationPostgresRelationalCodecs } from './shared-pool.js';

type PostgresTransactionDriver = Pick<TransactionSql, 'unsafe' | 'savepoint'>;

interface CancelableWireQuery {
  then: PromiseLike<unknown>['then'];
  values?: () => PromiseLike<unknown>;
  cancel?: () => unknown;
}

function abortErrorFromSignal(signal: AbortSignal): Error {
  const reason: unknown = signal.reason;
  if (reason instanceof Error) return reason;
  return Object.assign(new Error('canceling statement due to user request'), { code: '57014' });
}

function wrapPromiseWithAbortSignal<T>(
  signal: AbortSignal,
  pending: PromiseLike<T>,
  cancel: (() => unknown) | undefined,
): Promise<T> {
  if (signal.aborted) {
    Promise.resolve(pending).then(() => undefined, () => undefined);
    if (cancel) Promise.resolve().then(() => cancel()).catch(() => undefined);
    return Promise.reject(abortErrorFromSignal(signal));
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const onAbort = () => {
      if (cancel) Promise.resolve().then(() => cancel()).catch(() => undefined);
      if (!settled) {
        settled = true;
        reject(abortErrorFromSignal(signal));
      }
    };
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve(pending).then(
      (value) => {
        signal.removeEventListener('abort', onAbort);
        if (!settled) {
          settled = true;
          resolve(value);
        }
      },
      (error: unknown) => {
        signal.removeEventListener('abort', onAbort);
        if (!settled) {
          settled = true;
          reject(error);
        }
      },
    );
  });
}

function createPreAbortedQuery(signal: AbortSignal): unknown {
  const rejected = Promise.reject(abortErrorFromSignal(signal));
  // Avoid unhandledRejection when callers consume .values() instead of awaiting directly.
  rejected.catch(() => undefined);
  return Object.freeze({
    // biome-ignore lint/suspicious/noThenProperty: preserve the postgres-js/Drizzle thenable contract.
    then: rejected.then.bind(rejected),
    catch: rejected.catch.bind(rejected),
    finally: rejected.finally.bind(rejected),
    values: () => Promise.reject(abortErrorFromSignal(signal)),
  });
}

function isCancelableWireQuery(value: unknown): value is CancelableWireQuery {
  return value !== null && typeof value === 'object' && typeof Reflect.get(value, 'then') === 'function';
}

/**
 * Wraps `native.unsafe` / `transaction.unsafe` so an active framework
 * `AbortSignal` (`currentPostgresQueryCancelSignal()`) triggers the driver's
 * `.cancel()` on abort without changing behavior when no signal is bound.
 */
function wrapUnsafeWithCancelSignal<TUnsafe extends (...args: never[]) => unknown>(unsafe: TUnsafe): TUnsafe {
  // typecast: preserve the exact driver overload signature while attaching abort cancellation when a signal is active.
  return ((...args: Parameters<TUnsafe>) => {
    const signal = currentPostgresQueryCancelSignal();
    if (!signal) return unsafe(...args);
    if (signal.aborted) return createPreAbortedQuery(signal);
    const query = unsafe(...args);
    if (!isCancelableWireQuery(query)) return query;
    const cancelFn = query.cancel;
    const cancel = typeof cancelFn === 'function'
      ? () => Reflect.apply(cancelFn, query, [])
      : undefined;
    let objects: Promise<unknown> | undefined;
    let values: Promise<unknown> | undefined;
    const asObjects = () => {
      objects ??= wrapPromiseWithAbortSignal(signal, query, cancel);
      return objects;
    };
    return new Proxy(query, {
      get(target, property, receiver) {
        if (property === 'then') return asObjects().then.bind(asObjects());
        if (property === 'catch') return asObjects().catch.bind(asObjects());
        if (property === 'finally') return asObjects().finally.bind(asObjects());
        if (property === 'values' && typeof target.values === 'function') {
          const readValues = target.values;
          return () => {
            values ??= wrapPromiseWithAbortSignal(signal, Reflect.apply(readValues, target, []), cancel);
            return values;
          };
        }
        return Reflect.get(target, property, receiver);
      },
    });
  }) as TUnsafe;
}

export function postgresTransactionDatabase(transaction: PostgresTransactionDriver, dialect: PgDialect) {
  // Drizzle consumes this exact transaction's unsafe and savepoint methods.
  // Its session declaration constrains the first argument to the root Sql
  // client even though its own transaction implementation supplies TransactionSql.
  // Attach Drizzle's per-query codecs so tx.database and nested savepoints never
  // double-encode JSON/JSONB or mis-parse temporal/numeric text on native pool leases.
  const relationalTransaction = withApplicationPostgresRelationalCodecs(transaction);
  const session = Reflect.construct(PostgresJsSession, [relationalTransaction, dialect, undefined]);
  return new PostgresJsTransaction(dialect, session, undefined);
}

// typecast-boundary: postgres-js and Drizzle expose mutually compatible
// runtime values with declarations that cannot express this decorated adapter.
export function createApplicationPostgresSqlFromNative(
  native: ReturnType<typeof postgres>,
): ApplicationPostgresSql {
  const dialect = new PgDialect();
  return {
    // Preserve postgres-js's established command/runtime contract while
    // forwarding active framework abort signals to query.cancel().
    // typecast: postgres-js exposes a wider variadic generic than the stable
    // Archimancy SQL boundary, while their runtime call signatures are identical.
    unsafe: wrapUnsafeWithCancelSignal(native.unsafe.bind(native)) as ApplicationPostgresSql['unsafe'],
    json: native.json.bind(native),
    // typecast: adapt postgres-js's generic transaction callback once at the
    // provider boundary while preserving the framework's qualified contract.
    begin: ((operation: (
      transaction: ApplicationPostgresTransactionSql,
    ) => unknown) => native.begin(async (transaction) => {
      const transactionUnsafe = wrapUnsafeWithCancelSignal(transaction.unsafe.bind(transaction));
      // A Drizzle savepoint may install or revert transaction settings the framework does not checkpoint, so once
      // one settles the framework installs its trusted context again.
      const database = postgresTransactionDatabase({
        unsafe: transactionUnsafe,
        // typecast: postgres-js declares a named and tagged-template overload; Drizzle uses the callback form.
        savepoint: ((...args: Parameters<TransactionSql['savepoint']>) => transaction.savepoint(...args)
          .finally(() => forgetApplicationPostgresTransactionSettings(transaction))) as TransactionSql['savepoint'],
      }, dialect);
      // Adapter-owned boundary: attach cancel-aware unsafe and the Drizzle view
      // without replacing the postgres-js transaction that the durable command
      // kernel has already qualified. PostgresJsTransaction uses savepoints for
      // nested relational.run()/transaction() calls.
      const unsafeDescriptor = Object.getOwnPropertyDescriptor(transaction, 'unsafe');
      if (!unsafeDescriptor || unsafeDescriptor.configurable) {
        Object.defineProperty(transaction, 'unsafe', {
          configurable: true,
          writable: true,
          value: transactionUnsafe,
        });
      }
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
