import { PGlite } from '@electric-sql/pglite';
import { expect, it } from 'vitest';
import { postgresFrameworkTablesPresent } from '../src/postgres-schema.js';

function client(database: PGlite) {
  return { unsafe: async (query: string, parameters: readonly unknown[]) => (await database.query(query, [...parameters])).rows };
}

it('reports migrated framework tables only when every named table exists, and creates nothing', async () => {
  const database = new PGlite();
  const tables = ['archimancy_neutral_first', 'archimancy_neutral_second'];
  expect(await postgresFrameworkTablesPresent(client(database), tables)).toBe(false);
  await database.exec('CREATE TABLE archimancy_neutral_first (id text PRIMARY KEY)');
  expect(await postgresFrameworkTablesPresent(client(database), tables)).toBe(false);
  await database.exec('CREATE TABLE archimancy_neutral_second (id text PRIMARY KEY)');
  expect(await postgresFrameworkTablesPresent(client(database), tables)).toBe(true);
  expect(await postgresFrameworkTablesPresent(client(database), [...tables, tables[0] ?? ''])).toBe(true);
  expect((await database.query("SELECT count(*)::integer AS count FROM pg_tables WHERE tablename LIKE 'archimancy_%'")).rows).toEqual([{ count: 2 }]);
});
