// typecast-file-boundary: rows cross from the untyped SQL seam into each store's row interface, which the store's own hydrator validates.
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '@archimancy/archimancy/postgres-runtime-contract';

/** A connected client or transaction on the framework's PostgreSQL seam. */
export type PostgresStatementExecutor = ApplicationPostgresSql | ApplicationPostgresTransactionSql;

const fragmentText = Symbol('archimancy.postgres.statement-fragment');

/** Trusted SQL text spliced into a statement as text, never as a value. */
export interface PostgresStatementFragment {
  readonly [fragmentText]: string;
}

/** Marks store-owned SQL text (a column list, for example) for splicing. Never pass input here. */
export function sqlFragment(text: string): PostgresStatementFragment {
  return Object.freeze({ [fragmentText]: text });
}

function isFragment(value: unknown): value is PostgresStatementFragment {
  return typeof value === 'object' && value !== null && fragmentText in value;
}

/**
 * Tagged statements over `ApplicationPostgresSql`. Each interpolated value
 * becomes a positional parameter and each `sqlFragment` is spliced as text,
 * so a store keeps readable SQL and runs on whichever client it is given:
 * its own pool from a URL, or an injected one such as an embedded database.
 * Like postgres-js, an `undefined` value is refused rather than sent as null.
 */
export function postgresQuery<TRow = Record<string, unknown>>(executor: Pick<PostgresStatementExecutor, 'unsafe'>) {
  return async (strings: TemplateStringsArray, ...values: readonly unknown[]): Promise<readonly TRow[]> => {
    let text = strings[0] ?? '';
    const parameters: unknown[] = [];
    values.forEach((value, index) => {
      if (isFragment(value)) text += value[fragmentText];
      else {
        if (value === undefined) throw new TypeError(`PostgreSQL statement parameter ${parameters.length + 1} is undefined.`);
        parameters.push(value);
        text += `$${parameters.length}`;
      }
      text += strings[index + 1] ?? '';
    });
    return await executor.unsafe(text, parameters) as readonly TRow[];
  };
}

/** A JSONB parameter in the client's own encoding, or its JSON text when the client has none. */
export function postgresJson(executor: Pick<PostgresStatementExecutor, 'json'>, value: unknown): unknown {
  if (executor.json) return executor.json(value);
  const serialized = JSON.stringify(value);
  if (serialized === undefined) throw new TypeError('PostgreSQL JSON parameter is not serializable.');
  return serialized;
}
