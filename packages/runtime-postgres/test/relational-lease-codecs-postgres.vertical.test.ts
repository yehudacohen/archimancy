// A relational (Drizzle) lease of the shared pool must read and write every value exactly as a Drizzle client on a
// pool of its own does: JSON parameters Drizzle already encoded pass through once, and the temporal, numeric and
// interval text Drizzle maps itself stays text. Runs against a real server when ARCHIMANCY_JOB_POSTGRES_URL is set.
import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createApplicationPostgresDrizzle } from '../src/sql.js';

const databaseUrl = process.env.ARCHIMANCY_JOB_POSTGRES_URL;
const live = databaseUrl ? describe : describe.skip;

live('a relational lease against PostgreSQL', () => {
  // A skipped suite still collects its body, so the clients open only when it runs.
  let leased: ReturnType<typeof createApplicationPostgresDrizzle>;
  let ownClient: ReturnType<typeof postgres>;
  let own: ReturnType<typeof drizzle>;
  beforeAll(() => {
    const url = databaseUrl ?? '';
    leased = createApplicationPostgresDrizzle(url);
    ownClient = postgres(url, { max: 1, prepare: false, onnotice: () => {} });
    own = drizzle(ownClient);
  });
  afterAll(async () => {
    await leased.client.end();
    await ownClient.end({ timeout: 1 });
  });

  it('passes a JSON string parameter through once', async () => {
    const ids = JSON.stringify([1, 2]);
    const [row] = await leased.database.execute<{ length: number }>(sql`select jsonb_array_length(${ids}::jsonb) as length`);
    expect(Number(row?.length)).toBe(2);
    const elements = await leased.database.execute<{ value: string }>(sql`select jsonb_array_elements_text(${ids}::jsonb) as value`);
    expect(elements.map(({ value }) => value)).toEqual(['1', '2']);
  });

  it('reads and writes every type Drizzle maps itself as a Drizzle client on its own pool does', async () => {
    const values = sql`select ${JSON.stringify({ a: [1, 'b'] })}::json as json, ${JSON.stringify({ a: [1, 'b'] })}::jsonb as jsonb,
      ${'2026-01-02 03:04:05.123456+00'}::timestamptz as timestamptz, ${'2026-01-02 03:04:05.123456'}::timestamp as timestamp,
      ${'2026-01-02'}::date as date, ${'03:04:05'}::time as time, ${'12345.6789'}::numeric as numeric,
      ${'1 day 02:03:04'}::interval as interval, array[${'2026-01-02'}::date] as dates,
      array[${'2026-01-02 03:04:05+00'}::timestamptz] as stamps, array[${'1.5'}::numeric] as numerics`;
    const [expected] = await own.execute(values);
    const [actual] = await leased.database.execute(values);
    expect(actual).toEqual(expected);
    // In a transaction too.
    const [inTransaction] = await leased.database.transaction(transaction => transaction.execute(values));
    expect(inTransaction).toEqual(expected);
  });
});
