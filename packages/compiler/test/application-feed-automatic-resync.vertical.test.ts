import { describe, expect, it } from 'vitest';
import { withCompiledFeedWorkerOverPostgres } from './compiled-feed-worker-postgres.js';

const entrypoint = new URL('./fixtures/feed-automatic-resync/app.ts', import.meta.url).pathname;

// The fixture's table, as its drizzle schema declares it.
const setupSql = 'CREATE TABLE generation_rows (id text PRIMARY KEY, generation integer NOT NULL);';

const lifecycle = (output: string) => output.split('\n').filter(line => line.startsWith('{') && line.includes('"archimancy.feed.')
  && !line.includes('"archimancy.feed.page"')).map((line): Record<string, unknown> => JSON.parse(line));

// This opt-in test owns its whole ephemeral database; it never selects an ambient URL.
describe.runIf(process.env.ARCHIMANCY_LOCAL_POSTGRES_TEST === '1')('automatic resync through a compiled feed worker', () => {
  it('starts the resync itself on a source reset, logs its lifecycle and keeps its budget in the cursor row', async () => {
    await withCompiledFeedWorkerOverPostgres({ entrypoint, setupSql }, async ({ client, sql, output }) => {
      expect(await client.poll(), output()).toMatchObject({ generation: 1, phase: 'polling', cursor: 'stale' });
      // The source no longer knows 'stale': the worker resyncs generation 2 by itself and polls on from 'fresh'.
      const recovered = await client.poll();
      expect(recovered, output()).toMatchObject({ generation: 2, phase: 'polling', cursor: 'fresh', reset: { reason: 'automatic', generation: 2 },
        automaticResync: { reason: 'cursor_expired', attempt: 1, attempts: 2 } });
      expect(recovered.resetRequired).toBeUndefined();
      const rows = await sql.unsafe('SELECT id, generation FROM generation_rows ORDER BY id');
      expect(rows.map(row => ({ ...row }))).toEqual([{ id: '2:a', generation: 2 }, { id: '2:b', generation: 2 }]);
      const cursor = await sql.unsafe("SELECT reset_reason, automatic_resync FROM archimancy_feed_cursors WHERE feed = 'neutral.automatic-resync.v1'");
      expect(cursor.map(row => ({ ...row }))).toEqual([{ reset_reason: null,
        automatic_resync: { generation: 2, reason: 'cursor_expired', attempt: 1, windowStartedAt: expect.any(String) } }]);
      expect(lifecycle(output()).map(({ event, generation, reason, outcome, attempt }) => ({ event, generation, reason, outcome, attempt }))).toEqual([
        { event: 'archimancy.feed.reset-required', generation: 1, reason: 'cursor_expired', outcome: 'resync', attempt: undefined },
        { event: 'archimancy.feed.resync-started', generation: 2, reason: 'automatic', outcome: undefined, attempt: 1 },
        { event: 'archimancy.feed.resync-completed', generation: 2, reason: undefined, outcome: undefined, attempt: undefined },
      ]);
      expect(await client.state()).toMatchObject({ generation: 2, servingGeneration: 2, automaticResync: { attempt: 1 } });
    });
  }, 300_000);
});
