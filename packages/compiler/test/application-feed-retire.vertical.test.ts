import { describe, expect, it } from 'vitest';
import { withCompiledFeedWorkerOverPostgres } from './compiled-feed-worker-postgres.js';

const entrypoint = new URL('./fixtures/feed-retire/app.ts', import.meta.url).pathname;

// The fixture's table, as its drizzle schema declares it.
const setupSql = 'CREATE TABLE generation_rows (id text PRIMARY KEY, generation integer NOT NULL);';

// This opt-in test owns its whole ephemeral database; it never selects an ambient URL.
describe.runIf(process.env.ARCHIMANCY_LOCAL_POSTGRES_TEST === '1')('feed retirement through a compiled feed worker', () => {
  it('retires older generations in bounded model writes on polls after a resync completes', async () => {
    await withCompiledFeedWorkerOverPostgres({ entrypoint, setupSql }, async ({ client, sql, output }) => {
      const rows = async () => (await sql.unsafe('SELECT generation, count(*)::int AS rows FROM generation_rows GROUP BY generation ORDER BY generation'))
        .map(row => ({ ...row }));
      expect(await client.resync(), output()).toMatchObject({ generation: 2, phase: 'polling', retiring: { generation: 2 } });
      expect(await rows()).toEqual([{ generation: 2, rows: 4 }]);
      // Nothing older yet: the first poll's retire step finds nothing and finishes.
      expect((await client.poll()).retiring).toBeUndefined();
      // Generation 3 leaves four generation-2 rows to retire, two per step.
      expect(await client.resync()).toMatchObject({ generation: 3, phase: 'polling', retiring: { generation: 3 } });
      expect(await rows()).toEqual([{ generation: 2, rows: 4 }, { generation: 3, rows: 4 }]);
      const polled = await client.poll();
      expect(polled.retiring, output()).toBeUndefined();
      expect(await rows()).toEqual([{ generation: 3, rows: 4 }]);
      const cursor = await sql.unsafe("SELECT retire_generation, retire_cursor, reset_reason FROM archimancy_feed_cursors WHERE feed = 'neutral.retire.v1'");
      expect(cursor.map(row => ({ ...row }))).toEqual([{ retire_generation: null, retire_cursor: null, reset_reason: null }]);
      expect(output().split('\n').filter(line => line.includes('"source":"retire"')).length).toBeGreaterThanOrEqual(3);
    });
  }, 300_000);
});
