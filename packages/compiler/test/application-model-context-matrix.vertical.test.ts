import { describe, expect, it } from 'vitest';
import { withCompiledFeedWorkerOverPostgres, withCompiledHttpServerOverPostgres } from './compiled-feed-worker-postgres.js';

// Every function-native context reaches two models through a captured record passed to a helper, which calls
// get, require, find, findPage (more than one page), insert, edit/update and edit/delete (fixtures/model-context-matrix).
const entrypoint = new URL('./fixtures/model-context-matrix/app.ts', import.meta.url).pathname;
const setupSql = `CREATE TABLE matrix_items (id text PRIMARY KEY, "group" text NOT NULL, value integer NOT NULL);
CREATE TABLE matrix_tallies (id text PRIMARY KEY, count integer NOT NULL);`;
const operator = { 'x-neutral-operator': 'operator' };

// This opt-in test owns its whole ephemeral database; it never selects an ambient URL.
describe.runIf(process.env.ARCHIMANCY_LOCAL_POSTGRES_TEST === '1')('model operations in every function-native context, compiled, on PostgreSQL', () => {
  it('an HTTP route pages, reads, inserts, edits and deletes across two models', async () => {
    await withCompiledHttpServerOverPostgres({ entrypoint, server: 'api', databaseEnvironment: ['ARCHIMANCY_DATABASE_MATRIX_URL'], setupSql },
      async ({ request, sql, output }) => {
        const touch = (input: object, key: string) => request('POST', '/touch', input, { ...operator, 'idempotency-key': key });
        expect(await touch({ id: 'a', group: 'g' }, 'k1'), output()).toEqual({ status: 200, body: { paged: 1, pages: 1, found: 1, tally: 1 } });
        expect(await touch({ id: 'b', group: 'g' }, 'k2'), output()).toEqual({ status: 200, body: { paged: 2, pages: 2, found: 2, tally: 2 } });
        expect(await touch({ id: 'c', group: 'g' }, 'k3'), output()).toEqual({ status: 200, body: { paged: 3, pages: 3, found: 3, tally: 3 } });
        // An existing row is edited; another is deleted in the same route.
        expect(await touch({ id: 'a', group: 'g', remove: 'b' }, 'k4'), output()).toEqual({ status: 200, body: { paged: 2, pages: 2, found: 2, tally: 2 } });
        expect((await sql.unsafe('SELECT id, value FROM matrix_items ORDER BY id')).map(row => ({ ...row }))).toEqual([{ id: 'a', value: 2 }, { id: 'c', value: 1 }]);
        expect((await sql.unsafe('SELECT id, count FROM matrix_tallies')).map(row => ({ ...row }))).toEqual([{ id: 'g', count: 2 }]);
        // Inside one Model.edit the page sees the edit's own insert; a failure after the page rolls both back.
        const inEdit = (input: object, key: string) => request('POST', '/touch-in-edit', input, { ...operator, 'idempotency-key': key });
        expect(await inEdit({ id: 'd', group: 'g' }, 'k5'), output()).toEqual({ status: 200, body: { paged: 3, pages: 3, found: 1, tally: 3 } });
        expect((await inEdit({ id: 'e', group: 'g', fail: true }, 'k6')).status, output()).toBe(500);
        expect((await sql.unsafe('SELECT id FROM matrix_items ORDER BY id')).map(row => row.id)).toEqual(['a', 'c', 'd']);
        expect((await sql.unsafe('SELECT id, count FROM matrix_tallies')).map(row => ({ ...row }))).toEqual([{ id: 'g', count: 3 }]);
      });
  }, 300_000);

  it('a second write of the same row in one invocation is its own write, and a retry replays both', async () => {
    await withCompiledHttpServerOverPostgres({ entrypoint, server: 'api', databaseEnvironment: ['ARCHIMANCY_DATABASE_MATRIX_URL'], setupSql },
      async ({ request, sql, output }) => {
        await sql.unsafe(`INSERT INTO matrix_items (id, "group", value) VALUES ('r', 'g', 1)`);
        const edit = (input: object, key: string) => request('POST', '/edit-repeatedly', input, { ...operator, 'idempotency-key': key });
        const value = async () => (await sql.unsafe(`SELECT value FROM matrix_items WHERE id = 'r'`))[0]?.value;
        // Two different edits of one row without a key: both apply (the second used to replay the first).
        expect(await edit({ id: 'r', steps: [1, 10] }, 'e1'), output()).toEqual({ status: 200, body: { value: 12 } });
        expect(await value()).toBe(12);
        // The same delivery again replays each edit in call order and writes nothing more.
        expect(await edit({ id: 'r', steps: [1, 10] }, 'e1'), output()).toEqual({ status: 200, body: { value: 12 } });
        expect(await value()).toBe(12);
        expect(await edit({ id: 'r', steps: [5] }, 'e2'), output()).toEqual({ status: 200, body: { value: 17 } });
        // A second insert of the same row is a new write, so it refuses the existing row instead of replaying.
        expect((await request('POST', '/insert-twice', { id: 's', group: 'g' }, { ...operator, 'idempotency-key': 'i1' })).status, output()).not.toBe(200);
      });
  }, 300_000);

  it('a feed handle does the same in its page transaction', async () => {
    await withCompiledFeedWorkerOverPostgres({ entrypoint, setupSql }, async ({ client, sql, output }) => {
      expect(await client.poll(), output()).toMatchObject({ handled: 3 });
      expect((await sql.unsafe('SELECT id FROM matrix_items ORDER BY id')).map(row => row.id)).toEqual(['feed-1', 'feed-2', 'feed-3']);
      expect((await sql.unsafe('SELECT id, count FROM matrix_tallies')).map(row => ({ ...row }))).toEqual([{ id: 'feed', count: 3 }]);
    });
  }, 300_000);
});
