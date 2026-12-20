import { describe, expect, it } from 'vitest';
import { withCompiledFeedWorkerOverPostgres } from './compiled-feed-worker-postgres.js';

const entrypoint = new URL('./fixtures/feed-resync-budget/app.ts', import.meta.url).pathname;

// The fixture's table, as its drizzle schema declares it.
const setupSql = 'CREATE TABLE snapshot_rows (id text PRIMARY KEY, generation integer NOT NULL);';

const pageEvents = (output: string) => output.split('\n').filter(line => line.includes('"archimancy.feed.page"'))
  .map((line): Record<string, unknown> => JSON.parse(line));

// This opt-in test owns its whole ephemeral database; it never selects an ambient URL.
describe.runIf(process.env.ARCHIMANCY_LOCAL_POSTGRES_TEST === '1')('feed resync budget and restart through a compiled feed worker', () => {
  it('resyncs at most the page budget per request, continues on the next poll, and restarts a running resync on request', async () => {
    await withCompiledFeedWorkerOverPostgres({ entrypoint, setupSql }, async ({ client, sql, output }) => {
      // Five snapshot pages under a budget of two pages per request: the first request stops at two, still resyncing.
      const first = await client.resync();
      expect(first, output()).toMatchObject({ generation: 2, phase: 'resyncing', pages: 2, handled: 4, resyncCursor: '2',
        reset: { reason: 'requested', generation: 2 } });
      // The next poll continues the same generation from its committed snapshot cursor.
      expect(await client.poll()).toMatchObject({ generation: 2, phase: 'resyncing', pages: 2, handled: 4, resyncCursor: '4' });
      // A plain resync while one runs still resumes it.
      expect(await client.resync()).toMatchObject({ generation: 2, phase: 'polling', pages: 1, handled: 2,
        reset: { reason: 'resumed', generation: 2 } });
      // Start another resync, then restart it: the restart opens a fresh generation from the first snapshot page.
      expect(await client.resync()).toMatchObject({ generation: 3, phase: 'resyncing', pages: 2, reset: { reason: 'requested' } });
      expect(await client.resync({ restart: true })).toMatchObject({ generation: 4, phase: 'resyncing', pages: 2, handled: 4,
        resyncCursor: '2', reset: { reason: 'restarted', generation: 4 } });
      expect(await client.poll()).toMatchObject({ generation: 4, phase: 'resyncing', pages: 2 });
      // The last snapshot page completes the generation; the same poll then fetches one (empty) poll page.
      expect(await client.poll()).toMatchObject({ generation: 4, phase: 'polling', pages: 2, handled: 2 });

      const rows = await sql.unsafe('SELECT generation, count(*)::int AS rows FROM snapshot_rows GROUP BY generation ORDER BY generation');
      expect(rows.map(row => ({ ...row }))).toEqual([{ generation: 2, rows: 10 }, { generation: 3, rows: 4 }, { generation: 4, rows: 10 }]);
      const generations = await sql.unsafe(`SELECT generation::int AS generation, reason, completed_at IS NOT NULL AS completed FROM archimancy_feed_generations
        WHERE feed = 'neutral.resync-budget.v1' ORDER BY generation`);
      expect(generations.map(row => ({ ...row }))).toEqual([
        { generation: 1, reason: 'initial', completed: true }, { generation: 2, reason: 'requested', completed: true },
        { generation: 3, reason: 'requested', completed: false }, { generation: 4, reason: 'restarted', completed: true },
      ]);

      // One log event per committed page, with its running page count, rows and duration.
      const events = pageEvents(output()).filter(event => event.source === 'resync');
      expect(events).toHaveLength(12); // 5 + 2 + 5 snapshot pages
      expect(events[0]).toMatchObject({ feed: 'neutral.resync-budget.v1', action: 'resync', generation: 2, pages: 1, rows: 2, handled: 2 });
      expect(events.every(event => typeof event.ms === 'number' && event.ms >= 0)).toBe(true);
    });
  }, 300_000);
});
