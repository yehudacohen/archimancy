import {
  type ApplicationPostgresEndOptions,
  type ApplicationPostgresSql,
  type ApplicationPostgresTransactionSql,
  currentPostgresQueryCancelSignal,
} from '@archimancy/archimancy/postgres-runtime-contract';
import { PgDatabase, PgDialect } from 'drizzle-orm/pg-core';
import { type PostgresJsQueryResultHKT, PostgresJsSession, PostgresJsTransaction } from 'drizzle-orm/postgres-js/session';
import type postgres from 'postgres';
import { installApplicationPostgresRelationalCodecs } from './shared-pool.js';

type Rows = readonly Record<string, unknown>[];
type Values = readonly (readonly unknown[])[];
interface WireQuery extends PromiseLike<Rows> {
  values(): PromiseLike<Values>;
  cancel?(): unknown;
}
interface WireQueries {
  unsafe(query: string, parameters: readonly unknown[]): WireQuery;
  json(value: unknown): unknown;
}
interface WireTransaction extends WireQueries {
  savepoint<T>(operation: (transaction: WireTransaction) => Promise<T>): Promise<T>;
}
interface WireRoot extends WireQueries {
  begin<T>(operation: (transaction: WireTransaction) => Promise<T>): Promise<T>;
  end(options?: ApplicationPostgresEndOptions): Promise<void>;
}
interface Scope { active: boolean; readonly parent?: Scope; }
const ended = () => new Error('Closed PostgreSQL query transaction has ended.');
function assertOpen(scope?: Scope): void {
  for (let current = scope; current; current = current.parent) if (!current.active) throw ended();
}

/** Executes a native wire query while attaching the active framework AbortSignal
 * to its internal `.cancel()` method, without ever exposing `.cancel()` to callers. */
function runWireQuery<TResult>(
  start: () => WireQuery,
  consume: (query: WireQuery) => PromiseLike<TResult>,
): Promise<TResult> {
  const signal = currentPostgresQueryCancelSignal();
  if (!signal) {
    return Promise.resolve().then(async () => await consume(start()));
  }
  const abortedError = () => {
    const reason: unknown = signal.reason;
    if (reason instanceof Error) return reason;
    return Object.assign(new Error('canceling statement due to user request'), { code: '57014' });
  };
  if (signal.aborted) return Promise.reject(abortedError());
  return new Promise<TResult>((resolve, reject) => {
    let wireQuery: WireQuery | undefined;
    let settled = false;
    const onAbort = () => {
      if (wireQuery?.cancel) {
        Promise.resolve().then(() => wireQuery?.cancel?.()).catch(() => undefined);
      }
      if (!settled) {
        settled = true;
        reject(abortedError());
      }
    };
    signal.addEventListener('abort', onAbort, { once: true });
    Promise.resolve()
      .then(async () => {
        if (signal.aborted) throw abortedError();
        wireQuery = start();
        return await consume(wireQuery);
      })
      .then(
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

/** Lazy and single-execution, like the native query, without its handler,
 * canceller, connection state or arbitrary execution methods. Drizzle chooses
 * object/array mode before awaiting; changing mode after execution refuses. */
class ClosedQuery implements PromiseLike<Rows> {
  #start: () => WireQuery;
  #objects?: Promise<Rows>;
  #values?: Promise<Values>;
  constructor(start: () => WireQuery) { this.#start = start; Object.freeze(this); }
  // biome-ignore lint/suspicious/noThenProperty: Preserve the required lazy postgres-js/Drizzle thenable protocol without exposing its native pending query.
  then<T = Rows, U = never>(fulfilled?: ((rows: Rows) => T | PromiseLike<T>) | null,
    rejected?: ((reason: unknown) => U | PromiseLike<U>) | null): Promise<T | U> {
    if (this.#values) return Promise.reject(new Error('Closed PostgreSQL query mode is already selected.')).then(fulfilled, rejected);
    this.#objects ??= runWireQuery(this.#start, (query) => query);
    return this.#objects.then(fulfilled, rejected);
  }
  values(): Promise<Values> {
    if (this.#objects) return Promise.reject(new Error('Closed PostgreSQL query mode is already selected.'));
    this.#values ??= runWireQuery(this.#start, (query) => query.values());
    return this.#values;
  }
}

interface DriverFacade {
  unsafe(query: string, parameters?: readonly unknown[]): ClosedQuery;
  json(value: unknown): unknown;
  begin?<T>(operation: (transaction: DriverFacade) => Promise<T>): Promise<T>;
  savepoint?<T>(operation: (transaction: DriverFacade) => Promise<T>): Promise<T>;
}
function queries(wire: WireQueries, scope?: Scope) {
  return {
    unsafe(query: string, parameters: readonly unknown[] = []) {
      assertOpen(scope);
      // Capture the argument array now, while preserving parameter values and
      // provider encoders. No query starts until then()/values() is called.
      const captured = [...parameters];
      return new ClosedQuery(() => { assertOpen(scope); return wire.unsafe(query, captured); });
    },
    json(value: unknown) { assertOpen(scope); // Drizzle installs transparent JSON serializers on this owning client.
      // The stable SQL json() port still needs the native JSON encoding step;
      // preserve native SQL-null handling while encoding other JSON values.
      return wire.json(value === null ? null : JSON.stringify(value)); },
  };
}
function transactionFacade(wire: WireTransaction, scope: Scope): DriverFacade {
  return Object.freeze({ ...queries(wire, scope), async savepoint<T>(operation: (transaction: DriverFacade) => Promise<T>) {
    assertOpen(scope);
    return wire.savepoint(async transaction => {
      const child: Scope = { active: true, parent: scope };
      try { return await operation(transactionFacade(transaction, child)); }
      finally { child.active = false; }
    });
  } });
}

/** @internal Supplier adapter preparation only. This module is not exported by
 * a package entry point; only the maintained query runtime factory uses it. It does not issue a
 * resolver witness, hide an fs import, or qualify M2. The existing SQL factories
 * and their compatibility behavior remain unchanged. */
export function createClosedPostgresQueryRuntime(native: ReturnType<typeof postgres>) {
  // typecast: The native provider exposes a wider callable/generic API. Capture
  // only the audited query/transaction/lifecycle port at this adapter boundary;
  // no wire object crosses the returned facade, Drizzle session or callback.
  // typecast: postgres.js does not type its wire internals; only the documented fields are read.
  const wire = native as unknown as WireRoot;
  // Match Drizzle's postgres-js constructor codec policy without giving its
  // session the native options object. These are PostgreSQL temporal/array OIDs,
  // plus JSON serializers; they are driver compatibility, not application policy.
  installApplicationPostgresRelationalCodecs(native);
  const dialect = new PgDialect();
  const driver: DriverFacade = Object.freeze({ ...queries(wire), async begin<T>(operation: (transaction: DriverFacade) => Promise<T>) {
    return wire.begin(async transaction => {
      const scope: Scope = { active: true };
      try { return await operation(transactionFacade(transaction, scope)); }
      finally { scope.active = false; }
    });
  } });
  const session = (client: DriverFacade) => {
    // typecast: Drizzle requires the entire callable postgres-js Sql declaration
    // but its maintained session uses only unsafe/begin/savepoint. The returned
    // object deliberately does not implement the provider's other capabilities.
    // typecast: the closed client implements the postgres.js surface the query runtime uses.
    const declared = client as unknown as ReturnType<typeof postgres>;
    return new PostgresJsSession(declared, dialect, undefined);
  };
  const database = new PgDatabase<PostgresJsQueryResultHKT>(dialect, session(driver), undefined);
  const client: ApplicationPostgresSql = Object.freeze({
    async unsafe(query: string, parameters?: readonly unknown[]) {
      // The stable SQL boundary always uses object mode. Awaiting absorbs the
      // private lazy wrapper; it never returns a native pending-query instance.
      return await driver.unsafe(query, parameters);
    },
    json: (value: unknown) => driver.json(value),
    async begin<T>(operation: (transaction: ApplicationPostgresTransactionSql) => Promise<T>) {
      if (!driver.begin) throw new Error('Closed PostgreSQL root transaction capability is missing.');
      return driver.begin(async scoped => {
        // Drizzle's transaction constructor declaration requires its full
        // native TransactionSql while the runtime uses this same closed port.
        // Use the maintained constructor without pretending to expose prepare
        // or the rest of the provider's transaction capabilities.
        const transaction = Reflect.construct(PostgresJsTransaction, [dialect, session(scoped), undefined]);
        const closed: ApplicationPostgresTransactionSql = Object.freeze({
          async unsafe(query: string, parameters?: readonly unknown[]) {
            return await scoped.unsafe(query, parameters);
          },
          json: (value: unknown) => scoped.json(value), database: transaction,
        });
        return operation(closed);
      });
    },
    end: (options?: ApplicationPostgresEndOptions) => wire.end(options),
  });
  return Object.freeze({ client, database });
}
