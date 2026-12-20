/** Opt-in wire proof through a still-current API-owned restricted binding.
 * The caller supplies the selected factory, never an ambient URL. This is SQL
 * adapter parity, not emitted resolver, update or serving-PID qualification. */
import { randomUUID } from 'node:crypto';
import type { createApplicationPostgresQueryRuntime } from '@archimancy/runtime-postgres/query-runtime';
import { sql } from 'drizzle-orm';
import { integer, jsonb, numeric, pgTable, timestamp } from 'drizzle-orm/pg-core';

function fact(value: unknown, code: string): asserts value {
  if (!value) throw new Error(code);
}
function sqlState(cause: unknown): unknown {
  let current = cause;
  for (let depth = 0; depth < 4 && current && typeof current === 'object'; depth++) {
    const code = Object.getOwnPropertyDescriptor(current, 'code');
    if (code && 'value' in code && code.value === '23505') return '23505';
    const next = Object.getOwnPropertyDescriptor(current, 'cause');
    current = next && 'value' in next ? next.value : undefined;
  }
  return undefined;
}

export async function runRealClosedQueryPortProof(input: {
  readonly createRuntime: () => Promise<ReturnType<typeof createApplicationPostgresQueryRuntime>>;
  readonly assertCurrent: () => Promise<void>;
}) {
  await input.assertCurrent();
  const runtime = await input.createRuntime();
  const tableName = 'neutral_query_port_' + randomUUID().replaceAll('-', '');
  const table = pgTable(tableName, { id: integer('id').primaryKey(), amount: numeric('amount').notNull(),
    stamp: timestamp('stamp', { withTimezone: true, mode: 'date' }).notNull(),
    payload: jsonb('payload').$type<{ label: string }>().notNull() });
  const stamp = new Date('2026-01-02T03:04:05.000Z');
  const sentinel = new Error('NEUTRAL_QUERY_SAVEPOINT_ROLLBACK');
  try {
    await input.assertCurrent();
    const identity = await runtime.client.unsafe('SELECT current_user AS role');
    fact(identity[0]?.role === 'archimancy_runtime', 'LIVE_QUERY_PORT_RESTRICTED_ROLE_REQUIRED');
    fact(Reflect.get(runtime.database, '$client') === undefined, 'LIVE_QUERY_PORT_NATIVE_CLIENT_EXPOSED');
    fact(runtime.client.json, 'LIVE_QUERY_PORT_JSON_CAPABILITY_MISSING');
    const encoded = await runtime.client.unsafe('SELECT $1::jsonb AS payload', [runtime.client.json({ label: 'stable' })]);
    const payload = encoded[0]?.payload;
    fact(payload && typeof payload === 'object' && Reflect.get(payload, 'label') === 'stable', 'LIVE_QUERY_PORT_STABLE_JSON_INVALID');
    await runtime.database.transaction(async transaction => {
      await input.assertCurrent();
      // Only this connection's disposable temporary relation; no persistent
      // table/schema or other root is created, adopted or removed.
      await transaction.execute(sql`CREATE TEMP TABLE ${sql.identifier(tableName)}
        (id integer PRIMARY KEY, amount numeric NOT NULL, stamp timestamptz NOT NULL, payload jsonb NOT NULL) ON COMMIT DROP`);
      const inserted = await transaction.insert(table).values({ id: 1, amount: '12.50', stamp, payload: { label: 'neutral' } }).returning();
      fact(inserted.length === 1 && inserted[0]?.id === 1 && inserted[0].amount === '12.50'
        && inserted[0].stamp instanceof Date && inserted[0].stamp.toISOString() === stamp.toISOString()
        && inserted[0].payload.label === 'neutral', 'LIVE_QUERY_PORT_CODEC_PARITY_INVALID');
      const rolledBack = await transaction.transaction(async child => {
        await child.insert(table).values({ id: 2, amount: '1.00', stamp, payload: { label: 'temporary' } });
        throw sentinel;
      }).then(() => undefined, cause => cause);
      fact(rolledBack === sentinel, 'LIVE_QUERY_PORT_SAVEPOINT_ERROR_CHANGED');
      const duplicate = await transaction.transaction(child => child.insert(table)
        .values({ id: 1, amount: '1.00', stamp, payload: { label: 'duplicate' } }))
        .then(() => undefined, cause => cause);
      fact(sqlState(duplicate) === '23505', 'LIVE_QUERY_PORT_DRIZZLE_SQLSTATE_CAUSE_MISSING');
      const remaining = await transaction.select().from(table);
      fact(remaining.length === 1 && remaining[0]?.id === 1, 'LIVE_QUERY_PORT_SAVEPOINT_NOT_ROLLED_BACK');
      await input.assertCurrent();
    });
    await input.assertCurrent();
    const dropped = await runtime.client.unsafe('SELECT to_regclass($1) IS NULL AS absent', [tableName]);
    fact(dropped[0]?.absent === true, 'LIVE_QUERY_PORT_TEMP_RELATION_RETAINED');
    const stable = await runtime.client.begin(async transaction => {
      const rows = await transaction.unsafe('SELECT 7::int AS value');
      fact(rows[0]?.value === 7, 'LIVE_QUERY_PORT_STABLE_SQL_INVALID');
      fact(transaction.json, 'LIVE_QUERY_PORT_TRANSACTION_JSON_MISSING');
      const encoded = await transaction.unsafe('SELECT $1::jsonb AS payload', [transaction.json({ label: 'transaction' })]);
      const payload = encoded[0]?.payload;
      fact(payload && typeof payload === 'object' && Reflect.get(payload, 'label') === 'transaction', 'LIVE_QUERY_PORT_TRANSACTION_JSON_INVALID');
      return rows.length;
    });
    fact(stable === 1, 'LIVE_QUERY_PORT_STABLE_TRANSACTION_INVALID');
    await input.assertCurrent();
    return Object.freeze({ restrictedRole: true, realPostgres: true, realClosedFactory: true,
      temporalNumericJsonCodecParity: true, nestedSavepointRollback: true, originalSentinelPreserved: true,
      drizzleSqlStateCause: '23505', outerTransactionContinues: true, tempRelationDropped: true,
      stableSqlTransaction: true, stableJsonParameters: true, nativeClientUnexposed: true, emittedResolverQualified: false });
  } finally { await runtime.client.end({ timeout: 5 }); }
}
