import { describe, expect, it } from 'vitest';
import { withCompiledFeedWorkerOverPostgres } from './compiled-feed-worker-postgres.js';

const entrypoint = new URL('./fixtures/feed-native-null/app.ts', import.meta.url).pathname;

// The fixture's table, as its drizzle schema declares it.
const setupSql = `CREATE TABLE null_items (
  id text PRIMARY KEY, a jsonb, b jsonb, note text, doc jsonb NOT NULL,
  CONSTRAINT null_items_source_exactly_one CHECK (num_nonnulls(a, b) = 1)
);`;

// This opt-in test owns its whole ephemeral database; it never selects an ambient URL.
describe.runIf(process.env.ARCHIMANCY_LOCAL_POSTGRES_TEST === '1')('native model null values through a compiled feed worker', () => {
  it('writes JavaScript null and omitted properties of nullable columns as SQL NULL, on insert and on edit', async () => {
    await withCompiledFeedWorkerOverPostgres({ entrypoint, setupSql }, async ({ client, sql, output }) => {
      // insert with b: null, insert with a omitted, edit swapping a to null, findPage on null: one page, four items.
      expect(await client.poll(), output()).toMatchObject({ handled: 4, pages: 1 });
      const rows = await sql.unsafe(`SELECT id, a, b, note, a IS NULL AS a_sql_null, b IS NULL AS b_sql_null,
        note IS NULL AS note_sql_null, jsonb_typeof(doc) AS doc_type FROM null_items ORDER BY id`);
      expect(rows.map(row => ({ ...row }))).toEqual([
        // The count row: findPage({ where: { a: null } }) found both rows without a, and the required column's JSON null.
        { id: 'count', a: { x: 2 }, b: null, note: 'one,two|one', a_sql_null: false, b_sql_null: true, note_sql_null: false, doc_type: 'null' },
        // Inserted with b: null, then edited to a: null, b: {...}; the check constraint held at each step.
        { id: 'one', a: null, b: { y: 1 }, note: null, a_sql_null: true, b_sql_null: false, note_sql_null: true, doc_type: 'null' },
        // Inserted with a and note omitted.
        { id: 'two', a: null, b: { y: 2 }, note: null, a_sql_null: true, b_sql_null: false, note_sql_null: true, doc_type: 'object' },
      ]);
    });
  }, 300_000);
});
