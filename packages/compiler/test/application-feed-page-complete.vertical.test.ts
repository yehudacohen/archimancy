import { describe, expect, it } from 'vitest';
import { withCompiledFeedWorkerOverPostgres } from './compiled-feed-worker-postgres.js';

const entrypoint = new URL('./fixtures/feed-page-complete/app.ts', import.meta.url).pathname;

// The fixture's table, as its drizzle schema declares it, with the counters it adds to.
const setupSql = `CREATE TABLE counters (id text PRIMARY KEY, total integer NOT NULL);
INSERT INTO counters (id, total) VALUES ('total', 0), ('a', 0), ('b', 0), ('c', 0), ('d', 0), ('gate', 0);`;

type Run = Parameters<Parameters<typeof withCompiledFeedWorkerOverPostgres>[1]>[0];

const client = (run: Run, feed: string) => {
  const found = run.clients.get(feed);
  if (!found) throw new Error(`The fixture has no feed ${feed}.`);
  return found;
};
const totals = async (run: Run) => Object.fromEntries((await run.sql.unsafe('SELECT id, total FROM counters ORDER BY id'))
  .map(row => [String(row.id), Number(row.total)]));
// Each Model.edit of the page is one nested command of the feed, recorded in the command inbox with the page.
const counterUpdates = async (run: Run) => Number((await run.sql.unsafe(
  "SELECT count(*)::int AS updates FROM archimancy_command_inbox WHERE binding_id = 'feed.neutral.page.count.v1' AND model = 'Counter'"))[0]?.updates);

/**
 * Polls two feeds at once while the test holds the gate counter's row lock, waits until both pages block on a row
 * lock (so their transactions overlap), then releases the gate.
 */
async function pollBothThroughGate(run: Run, left: string, right: string) {
  let polls: Promise<PromiseSettledResult<unknown>[]> | undefined;
  await run.sql.begin(async (gate) => {
    await gate.unsafe("SELECT total FROM counters WHERE id = 'gate' FOR UPDATE");
    let settled = false;
    polls = Promise.allSettled([client(run, left).poll(), client(run, right).poll()]).finally(() => { settled = true; });
    for (const deadline = Date.now() + 60_000; ;) {
      const [row] = await run.sql.unsafe("SELECT count(*)::int AS waiting FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'");
      if (Number(row?.waiting) >= 2) break;
      if (settled || Date.now() >= deadline) throw new Error(`Both pages never waited on a row lock:\n${run.output()}`);
      await new Promise(resolve => setTimeout(resolve, 100));
    }
  });
  if (!polls) throw new Error('The polls did not start.');
  return polls;
}

// This opt-in test owns its whole ephemeral database; it never selects an ambient URL.
describe.runIf(process.env.ARCHIMANCY_LOCAL_POSTGRES_TEST === '1')('feed page completion through compiled feed workers', () => {
  it('commits one counter edit per page for poll, webhook and resync pages, and rolls a page back when completion throws', async () => {
    await withCompiledFeedWorkerOverPostgres({ entrypoint, setupSql }, async (run) => {
      const count = client(run, 'neutral.page.count.v1');
      // Two poll pages of three and two items: two counter edits, five counted.
      expect(await count.poll(), run.output()).toMatchObject({ pages: 2, handled: 5 });
      expect((await totals(run)).total).toBe(5);
      expect(await counterUpdates(run)).toBe(2);
      // One webhook delivery is one page.
      expect(await count.deliver([{ id: 'hook:1', counter: 'total' }, { id: 'hook:2', counter: 'total' }])).toMatchObject({ handled: 2 });
      expect((await totals(run)).total).toBe(7);
      expect(await counterUpdates(run)).toBe(3);
      // A resync handles the two snapshot pages again in generation 2.
      expect(await count.resync()).toMatchObject({ generation: 2, phase: 'polling', pages: 2, handled: 5 });
      expect((await totals(run)).total).toBe(12);
      expect(await counterUpdates(run)).toBe(5);
      // Completion throws after its edit: the edit, the handled identity and the delivery roll back together.
      await expect(count.deliver([{ id: 'hook:3', counter: 'total', fail: true }])).rejects.toThrow();
      expect((await totals(run)).total).toBe(12);
      expect(await counterUpdates(run)).toBe(5);
      // The key was not recorded, so the retried delivery is handled.
      expect(await count.deliver([{ id: 'hook:3', counter: 'total' }])).toMatchObject({ handled: 1, duplicates: 0 });
      expect((await totals(run)).total).toBe(13);
      expect(await counterUpdates(run)).toBe(6);
    });
  }, 300_000);

  it('commits two concurrent pages that touch the same counters in opposite item orders', async () => {
    await withCompiledFeedWorkerOverPostgres({ entrypoint, setupSql }, async (run) => {
      // Control: per-item writes in opposite orders deadlock once both pages hold their first counter.
      const items = await pollBothThroughGate(run, 'neutral.item.left.v1', 'neutral.item.right.v1');
      const refused = items.filter(result => result.status === 'rejected');
      expect(refused, run.output()).toHaveLength(1);
      expect(refused.map(result => Reflect.get(Reflect.get(result, 'reason') ?? {}, 'code'))).toEqual(['40P01']);
      // Page completion writes one aggregate per counter in sorted order: both pages commit.
      const pages = await pollBothThroughGate(run, 'neutral.page.left.v1', 'neutral.page.right.v1');
      expect(pages.map(result => result.status), run.output()).toEqual(['fulfilled', 'fulfilled']);
      expect(pages.map(result => result.status === 'fulfilled' ? Reflect.get(Object(result.value), 'handled') : undefined)).toEqual([3, 3]);
      const committed = await totals(run);
      expect({ a: committed.a, b: committed.b }).toEqual({ a: 2, b: 2 });
      // The control's surviving page counted its gate item too.
      expect(committed.gate).toBe(3);
    });
  }, 300_000);
});
