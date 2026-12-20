// typecast-file-boundary: The neutral admission fixture stands in for a runtime-issued admission the feed only propagates.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { installApplicationInvocationAdmissionResolver } from '@archimancy/client';
import type { ApplicationAdmissionInvocationContextV1 } from '@archimancy/core';
import { applicationPostgresFeedTables } from '@archimancy/deployment-contract';
import { type } from 'arktype';
import postgres from 'postgres';
import { describe, expect, it } from 'vitest';
import { localApplicationFrameworkPostgresSchema } from '../../compiler/src/local-framework-schema.js';
import { type ApplicationFeedFetchResult, type ApplicationFeedResyncPage, createApplicationFeedRuntime } from '../src/application-feed.js';
import { feed } from '../src/application-feed-declaration.js';
import type { ApplicationRuntimeModelContract } from '../src/application-models.js';
import { event } from '../src/dsl.js';
import { closePostgresModelCommandRuntime } from '../src/model-command-postgres-runtime.js';
import { createApplicationFeedWorker, createPostgresApplicationFeedStore } from '../src/feed-runtime.js';
import { createApplicationNativeModelHandle, getApplicationNativeModelObject, insertApplicationNativeModelObject } from '../src/native-model-execution.js';
import { runCurrentFunctionNativePostgresParticipant } from '../src/function-native-postgres-participants.js';

interface Item { readonly id: string; readonly value: number }

// This opt-in test owns its whole ephemeral database; it never selects an ambient URL.
describe.runIf(process.env.ARCHIMANCY_LOCAL_POSTGRES_TEST === '1')('application.feed over PostgreSQL', () => {
  it('polls, skips duplicates, rolls back a failed page, resumes after a restart and holds on a retention gap until a resync', async () => {
    const name = `archimancy-feed-test-${randomUUID()}`;
    const docker = (args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    const admission = Object.freeze({ kind: 'test-admission' }) as unknown as ApplicationAdmissionInvocationContextV1;
    const disposeAdmission = installApplicationInvocationAdmissionResolver(() => admission);
    const clients: ReturnType<typeof postgres>[] = [];
    try {
      docker(['run', '-d', '--name', name, '-p', '127.0.0.1::5432', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', 'POSTGRES_USER=archimancy', 'postgres:17-alpine']);
      const port = Number(docker(['inspect', '--format', '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}', name]));
      const connect = (username: string) => {
        const client = postgres({ host: '127.0.0.1', port, username, database: 'archimancy', max: 4, prepare: false, onnotice: () => {} });
        clients.push(client);
        return client;
      };
      const owner = connect('archimancy');
      for (const deadline = Date.now() + 30_000; ;) {
        try { await owner.unsafe('SELECT 1'); break; }
        catch (error) { if (Date.now() >= deadline) throw error; await new Promise(resolve => setTimeout(resolve, 200)); }
      }
      // The framework migration creates the feed tables; the feed workload's own role gets only DML on them and its model.
      await owner.unsafe(localApplicationFrameworkPostgresSchema());
      await owner.unsafe('CREATE TABLE feed_test_items (id text PRIMARY KEY, value integer NOT NULL, generation integer NOT NULL)');
      await owner.unsafe('CREATE ROLE feed_worker LOGIN');
      await owner.unsafe(`GRANT SELECT, INSERT, UPDATE, DELETE ON ${[...applicationPostgresFeedTables, 'feed_test_items'].join(', ')} TO feed_worker`);
      await owner.unsafe('REVOKE CREATE ON SCHEMA public FROM PUBLIC');

      const external = { log: [] as Item[], floor: 0, snapshot: [] as Item[], failSnapshotAt: undefined as number | undefined, fetches: [] as (string | undefined)[] };
      const Items = feed('example.items.v1', {
        item: type({ id: 'string', value: 'number' }),
        key: item => item.id,
        poll: {
          async fetch({ cursor }): Promise<ApplicationFeedFetchResult<Item>> {
            external.fetches.push(cursor);
            const position = cursor === undefined ? 0 : Number(cursor);
            if (position < external.floor) return { reset: { reason: 'cursor_expired' } };
            const items = external.log.slice(position, position + 2);
            return { items, cursor: String(position + items.length), more: position + items.length < external.log.length };
          },
        },
        resync: {
          async page({ cursor }): Promise<ApplicationFeedResyncPage<Item>> {
            const position = cursor === undefined ? 0 : Number(cursor);
            if (external.failSnapshotAt === position) { external.failSnapshotAt = undefined; throw new Error('source unavailable'); }
            const items = external.snapshot.slice(position, position + 2);
            const done = position + items.length >= external.snapshot.length;
            return { items, cursor: done ? String(external.log.length) : String(position + items.length), done };
          },
          async complete({ generation }) {
            await runCurrentFunctionNativePostgresParticipant(transaction => transaction.unsafe('DELETE FROM feed_test_items WHERE generation < $1', [generation]));
          },
        },
        async handle(item, context) {
          await runCurrentFunctionNativePostgresParticipant(transaction => transaction.unsafe(
            'INSERT INTO feed_test_items (id, value, generation) VALUES ($1, $2, $3) ON CONFLICT (id) DO UPDATE SET value = EXCLUDED.value, generation = EXCLUDED.generation',
            [item.id, item.value, context.feed.generation]));
          if (item.id === 'boom') throw new Error('handler failed');
        },
      });
      const start = () => {
        const store = createPostgresApplicationFeedStore({ sql: connect('feed_worker') });
        return { store, runtime: createApplicationFeedRuntime({ definition: Items.definition, store }) };
      };
      const rows = async () => (await owner.unsafe('SELECT id, value, generation FROM feed_test_items ORDER BY id')).map(row => `${row.id}=${row.value}@${row.generation}`);

      // Polling follows pages and commits the handler rows with the cursor.
      let { runtime } = start();
      external.log.push({ id: 'a', value: 1 }, { id: 'b', value: 2 }, { id: 'c', value: 3 });
      await owner`INSERT INTO archimancy_feed_controls (feed, paused) VALUES (${Items.definition.id}, true)`;
      expect(await runtime.state()).toMatchObject({ generation: 1, paused: true });
      expect(await runtime.poll()).toMatchObject({ generation: 1, paused: true, pages: 0 });
      expect(await runtime.resync({ restart: true })).toMatchObject({ generation: 1, paused: true, pages: 0 });
      await expect(runtime.deliver([{ id: 'paused', value: 0 }])).rejects.toMatchObject({ code: 'APPLICATION_FEED_PAUSED' });
      expect(external.fetches).toHaveLength(0);
      expect(await rows()).toEqual([]);
      await owner`UPDATE archimancy_feed_controls SET paused = false WHERE feed = ${Items.definition.id}`;
      ({ runtime } = start());
      expect(await runtime.poll()).toMatchObject({ generation: 1, phase: 'polling', cursor: '3', pages: 2, handled: 3, duplicates: 0 });
      expect(await rows()).toEqual(['a=1@1', 'b=2@1', 'c=3@1']);

      // A replayed item with the same content is a duplicate; two concurrent polls never handle one item twice.
      external.log.push({ id: 'c', value: 3 }, { id: 'd', value: 4 });
      const concurrent = start().runtime;
      const [left, right] = await Promise.all([runtime.poll(), concurrent.poll()]);
      expect(left.handled + right.handled).toBe(1);
      expect(left.duplicates + right.duplicates).toBe(1);
      expect(await rows()).toEqual(['a=1@1', 'b=2@1', 'c=3@1', 'd=4@1']);

      // A handler failure rolls back the whole page: the earlier item's row, its handled identity and the cursor.
      external.log.push({ id: 'e', value: 5 }, { id: 'boom', value: 0 });
      await expect(runtime.poll()).rejects.toThrow('handler failed');
      expect(await rows()).toEqual(['a=1@1', 'b=2@1', 'c=3@1', 'd=4@1']);
      expect(await runtime.state()).toMatchObject({ cursor: '5' });
      expect(await owner.unsafe("SELECT key FROM archimancy_feed_handled WHERE key = 'e'")).toHaveLength(0);
      // A key handled before with different content refuses the page.
      external.log.splice(5, 1, { id: 'a', value: 99 });
      await expect(runtime.poll()).rejects.toThrow('FEED_ITEM_CONFLICT');
      expect(await rows()).toEqual(['a=1@1', 'b=2@1', 'c=3@1', 'd=4@1']);
      external.log.splice(5, 2, { id: 'f', value: 6 }, { id: 'k', value: 11 });

      // A new runtime over the same database (a workload restart) resumes from the committed cursor.
      ({ runtime } = start());
      external.fetches.length = 0;
      expect(await runtime.poll()).toMatchObject({ cursor: '7', handled: 2 });
      expect(external.fetches[0]).toBe('5');

      // A retention gap holds the feed with its cursor: nothing is re-read until the operator's resync.
      external.log.push({ id: 'g', value: 7 }, { id: 'h', value: 8 });
      external.floor = 8;
      external.snapshot = [{ id: 'a', value: 1 }, { id: 'c', value: 30 }, { id: 'g', value: 7 }];
      external.failSnapshotAt = 2;
      expect(await runtime.poll()).toMatchObject({ generation: 1, cursor: '7', pages: 0, resetRequired: { reason: 'cursor_expired' } });
      ({ runtime } = start());
      expect(await runtime.state()).toMatchObject({ generation: 1, resetRequired: { reason: 'cursor_expired' } });
      // The resync is interrupted, resumes after a restart, prunes and resumes polling.
      await expect(runtime.resync()).rejects.toThrow('source unavailable');
      expect(await runtime.state()).toMatchObject({ generation: 2, phase: 'resyncing', resyncCursor: '2' });
      expect((await runtime.state()).resetRequired).toBeUndefined();
      ({ runtime } = start());
      expect(await runtime.poll()).toMatchObject({ generation: 2, phase: 'polling', cursor: '9' });
      expect(await rows()).toEqual(['a=1@2', 'c=30@2', 'g=7@2']);
      expect(await owner.unsafe('SELECT DISTINCT generation FROM archimancy_feed_handled')).toEqual([{ generation: '2' }]);
      expect((await owner.unsafe("SELECT generation, reason, completed_at IS NOT NULL AS completed FROM archimancy_feed_generations WHERE feed = 'example.items.v1' ORDER BY generation"))
        .map(row => [row.generation, row.reason, row.completed])).toEqual([['1', 'initial', true], ['2', 'requested', true]]);
      external.log.push({ id: 'i', value: 9 });
      expect(await runtime.poll()).toMatchObject({ generation: 2, cursor: '10', handled: 1 });
      // Webhook delivery shares the dedupe and leaves the poll cursor alone.
      expect(await runtime.deliver([{ id: 'i', value: 9 }, { id: 'j', value: 10 }])).toEqual({ generation: 2, handled: 1, duplicates: 1 });
      expect(await runtime.state()).toMatchObject({ cursor: '10' });

      // A feed split from this one starts at its committed cursor and generation, re-reading nothing before it.
      const split: string[] = [];
      const Split = feed('example.items-split.v1', {
        item: type({ id: 'string', value: 'number' }),
        key: item => item.id,
        poll: { fetch: request => Items.definition.fetch(request), startFrom: Items },
        resync: { page: request => Items.definition.resyncPage(request) },
        handle(item) { split.push(item.id); },
      });
      external.log.push({ id: 'l', value: 12 });
      external.fetches.length = 0;
      const splitRuntime = createApplicationFeedRuntime({ definition: Split.definition, store: createPostgresApplicationFeedStore({ sql: connect('feed_worker') }) });
      expect(await splitRuntime.poll()).toMatchObject({ generation: 2, cursor: '11', handled: 1 });
      expect(external.fetches[0]).toBe('10');
      expect(split).toEqual(['l']);

      // A feed with automatic resync keeps its recovery in the cursor row: a failed attempt's retry time survives a
      // restart, the retry resumes from the snapshot cursor, and a further reset in the window holds with its count.
      const automaticSource = { log: [{ id: 'm', value: 13 }] as Item[], floor: 0, failures: 0, snapshotRequests: [] as (string | undefined)[] };
      const Automatic = feed('example.items-automatic.v1', {
        item: type({ id: 'string', value: 'number' }),
        key: item => item.id,
        poll: {
          async fetch({ cursor }): Promise<ApplicationFeedFetchResult<Item>> {
            const position = cursor === undefined ? 0 : Number(cursor);
            if (position < automaticSource.floor) return { reset: { reason: 'cursor_expired' } };
            return { items: automaticSource.log.slice(position), cursor: String(automaticSource.log.length) };
          },
        },
        resync: {
          async page({ cursor }): Promise<ApplicationFeedResyncPage<Item>> {
            automaticSource.snapshotRequests.push(cursor);
            const position = cursor === undefined ? 0 : Number(cursor);
            if (position === 1 && automaticSource.failures > 0) { automaticSource.failures -= 1; throw new Error('source unavailable'); }
            const done = position + 1 >= automaticSource.log.length;
            return { items: automaticSource.log.slice(position, position + 1), cursor: done ? String(automaticSource.log.length) : String(position + 1), done };
          },
          automatic: { backoff: { initial: '1m', maximum: '1m' }, budget: { attempts: 2, window: '1h' } },
        },
        handle() {},
      });
      const clock = { now: Date.parse('2026-01-01T00:00:00.000Z') };
      const automatic = () => createApplicationFeedRuntime({ definition: Automatic.definition,
        store: createPostgresApplicationFeedStore({ sql: connect('feed_worker') }), now: () => new Date(clock.now) });
      expect(await automatic().poll()).toMatchObject({ generation: 1, cursor: '1' });
      automaticSource.log.push({ id: 'n', value: 14 }, { id: 'o', value: 15 });
      automaticSource.floor = 3;
      automaticSource.failures = 1;
      expect(await automatic().poll()).toMatchObject({ generation: 2, phase: 'resyncing', resyncCursor: '1',
        automaticResync: { reason: 'cursor_expired', attempt: 1, nextAttemptAt: '2026-01-01T00:01:00.000Z', error: 'Error: source unavailable' } });
      expect(await automatic().poll()).toMatchObject({ generation: 2, phase: 'resyncing', pages: 0 });
      clock.now += 60_000;
      expect(await automatic().poll()).toMatchObject({ generation: 2, phase: 'polling', cursor: '3', automaticResync: { attempt: 2, attempts: 2 } });
      expect(automaticSource.snapshotRequests).toEqual([undefined, '1', '1', '2']);
      automaticSource.log.push({ id: 'p', value: 16 });
      automaticSource.floor = 4;
      expect(await automatic().poll()).toMatchObject({ generation: 2, phase: 'polling', resetRequired: { reason: 'cursor_expired' },
        automaticResync: { attempt: 2, windowEndsAt: '2026-01-01T01:00:00.000Z' } });
      expect((await owner.unsafe("SELECT automatic_resync FROM archimancy_feed_cursors WHERE feed = 'example.items-automatic.v1'"))[0]?.automatic_resync)
        .toEqual({ generation: 2, reason: 'cursor_expired', attempt: 2, windowStartedAt: '2026-01-01T00:00:00.000Z' });
      expect(automaticSource.snapshotRequests).toHaveLength(4);
    } finally {
      disposeAdmission();
      await Promise.allSettled(clients.map(client => client.end({ timeout: 5 })));
      try { docker(['rm', '-f', '-v', name]); } catch {}
    }
  }, 120_000);

  it('inserts a row from a feed handler as a nested create of the page: committed with the cursor, rolled back with it, refusing an existing row', async () => {
    const name = `archimancy-feed-insert-test-${randomUUID()}`;
    const docker = (args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    // A schedule-shaped admission: the page's model changes carry its context digest and change scopes.
    const admission: ApplicationAdmissionInvocationContextV1 = {
      apiVersion: 'archimancy.admission/v1',
      principal: { id: 'poller', kind: 'service', identity: { id: 'poller', kind: 'service', issuer: 'test', subject: 'poller' },
        authenticationMethod: 'test', audience: ['inserts'], trustedContextDigest: 'sha256:poller',
        catalogRevision: 'v1', authorityRevision: 'v1', admittedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString() },
      authorityRevision: 'v1', trustedContext: { values: {}, digest: 'sha256:poller' },
      operation: { id: 'archimancy://feeds/example.inserts.v1/operations/poll', transport: 'schedule' }, correlationId: 'poll',
    };
    const disposeAdmission = installApplicationInvocationAdmissionResolver(() => admission);
    let owner: ReturnType<typeof postgres> | undefined;
    let worker: ReturnType<typeof createApplicationFeedWorker> | undefined;
    try {
      docker(['run', '-d', '--name', name, '-p', '127.0.0.1::5432', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', 'POSTGRES_USER=archimancy', 'postgres:17-alpine']);
      const port = Number(docker(['inspect', '--format', '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}', name]));
      owner = postgres({ host: '127.0.0.1', port, username: 'archimancy', database: 'archimancy', max: 2, prepare: false, onnotice: () => {} });
      for (const deadline = Date.now() + 30_000; ;) {
        try { await owner.unsafe('SELECT 1'); break; }
        catch (error) { if (Date.now() >= deadline) throw error; await new Promise(resolve => setTimeout(resolve, 200)); }
      }
      const model: ApplicationRuntimeModelContract = {
        name: 'Entry', tableName: 'feed_insert_entries', provider: 'postgres', database: 'test',
        clusterName: 'test', secretName: 'test', secretKey: 'uri', connectionEnvName: 'UNUSED_DATABASE',
        constraints: [], indexes: [], retention: { mode: 'retain' }, storageShape: 'native-relational',
        nativeRelational: { identity: { property: 'id', column: 'id' }, columns: [{ property: 'id', column: 'id' }, { property: 'value', column: 'value' }] },
      };
      await owner.unsafe(localApplicationFrameworkPostgresSchema());
      await owner.unsafe('CREATE TABLE feed_insert_entries (id text PRIMARY KEY, value integer NOT NULL)');
      const log: Item[] = [];
      const Entries = feed('example.inserts.v1', {
        item: type({ id: 'string', value: 'number' }),
        key: item => `${item.id}:${item.value}`,
        poll: {
          async fetch({ cursor }): Promise<ApplicationFeedFetchResult<Item>> {
            const position = cursor === undefined ? 0 : Number(cursor);
            const items = log.slice(position, position + 2);
            return { items, cursor: String(position + items.length), more: position + items.length < log.length };
          },
        },
        resync: { async page(): Promise<ApplicationFeedResyncPage<Item>> { return { items: [], cursor: String(log.length), done: true }; } },
        // The public pattern: read the row, insert it when the feed has not seen it.
        // (An `unchecked-` item inserts without reading, to show an existing row is refused.)
        async handle(item) {
          if (item.id.startsWith('unchecked-') || !await getApplicationNativeModelObject('Entry', item.id)) {
            await insertApplicationNativeModelObject('Entry', { id: item.id, value: item.value });
          }
          if (item.id === 'boom') throw new Error('handler failed after insert');
        },
      });
      worker = createApplicationFeedWorker({ definition: Entries.definition, databaseUrl: `postgres://archimancy@127.0.0.1:${port}/archimancy`,
        // No lifecycle event of the model is consumed, so the compiler supplies none and its inserts record none.
        models: [{ runtime: model, lifecycleEvents: { consumedOnly: true } }], internalSecret: 'neutral-internal-operation-secret-of-32-bytes', contextSecret: 'neutral-context-secret-of-32-bytes-or-more' });
      const rows = async () => (await owner?.unsafe('SELECT id, value FROM feed_insert_entries ORDER BY id') ?? []).map(row => `${row.id}=${row.value}`);

      // New rows are inserted inside the page and commit with the cursor.
      log.push({ id: 'a', value: 1 }, { id: 'b', value: 2 });
      expect(await worker.runtime.poll()).toMatchObject({ generation: 1, cursor: '2', handled: 2 });
      expect(await rows()).toEqual(['a=1', 'b=2']);
      // Each change carries the admitted context digest, like any other admitted write.
      expect((await owner.unsafe("SELECT DISTINCT context_digest FROM archimancy_model_changes")).map(row => row.context_digest)).not.toHaveLength(0);

      // A handler that throws after its insert rolls back the row, the handled identity and the cursor.
      log.push({ id: 'c', value: 3 }, { id: 'boom', value: 0 });
      await expect(worker.runtime.poll()).rejects.toThrow('handler failed after insert');
      expect(await rows()).toEqual(['a=1', 'b=2']);
      expect(await worker.runtime.state()).toMatchObject({ cursor: '2' });
      expect(await owner.unsafe("SELECT key FROM archimancy_feed_handled WHERE feed = 'example.inserts.v1' AND key LIKE 'c:%'")).toHaveLength(0);

      // An insert of a row that exists is refused (targetExists), and the delivery with it.
      await owner.unsafe("INSERT INTO feed_insert_entries (id, value) VALUES ('unchecked-e', 5)");
      await expect(worker.runtime.deliver([{ id: 'unchecked-e', value: 50 }])).rejects.toThrow('targetExists');
      expect(await rows()).toContain('unchecked-e=5');
      expect(await owner.unsafe("SELECT key FROM archimancy_feed_handled WHERE feed = 'example.inserts.v1' AND key LIKE 'unchecked-e:%'")).toHaveLength(0);
    } finally {
      disposeAdmission();
      await worker?.close();
      await closePostgresModelCommandRuntime();
      await owner?.end({ timeout: 5 });
      try { docker(['rm', '-f', '-v', name]); } catch {}
    }
  }, 120_000);

  it('pages models with findPage inside handle and resync.complete, in the page transaction, across more than one page', async () => {
    const name = `archimancy-feed-paging-test-${randomUUID()}`;
    const docker = (args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    const admission: ApplicationAdmissionInvocationContextV1 = {
      apiVersion: 'archimancy.admission/v1',
      principal: { id: 'poller', kind: 'service', identity: { id: 'poller', kind: 'service', issuer: 'test', subject: 'poller' },
        authenticationMethod: 'test', audience: ['pages'], trustedContextDigest: 'sha256:poller',
        catalogRevision: 'v1', authorityRevision: 'v1', admittedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString() },
      authorityRevision: 'v1', trustedContext: { values: {}, digest: 'sha256:poller' },
      operation: { id: 'archimancy://feeds/example.pages.v1/operations/poll', transport: 'schedule' }, correlationId: 'poll',
    };
    const disposeAdmission = installApplicationInvocationAdmissionResolver(() => admission);
    let owner: ReturnType<typeof postgres> | undefined;
    let worker: ReturnType<typeof createApplicationFeedWorker> | undefined;
    try {
      docker(['run', '-d', '--name', name, '-p', '127.0.0.1::5432', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', 'POSTGRES_USER=archimancy', 'postgres:17-alpine']);
      const port = Number(docker(['inspect', '--format', '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}', name]));
      owner = postgres({ host: '127.0.0.1', port, username: 'archimancy', database: 'archimancy', max: 2, prepare: false, onnotice: () => {} });
      for (const deadline = Date.now() + 30_000; ;) {
        try { await owner.unsafe('SELECT 1'); break; }
        catch (error) { if (Date.now() >= deadline) throw error; await new Promise(resolve => setTimeout(resolve, 200)); }
      }
      const model: ApplicationRuntimeModelContract = {
        name: 'Child', tableName: 'feed_page_children', provider: 'postgres', database: 'test',
        clusterName: 'test', secretName: 'test', secretKey: 'uri', connectionEnvName: 'UNUSED_DATABASE',
        constraints: [], indexes: [], retention: { mode: 'retain' }, storageShape: 'native-relational',
        nativeRelational: { identity: { property: 'id', column: 'id' }, columns: [{ property: 'id', column: 'id' }, { property: 'parent', column: 'parent' },
          { property: 'generation', column: 'generation' }, { property: 'siblings', column: 'siblings' }] },
      };
      await owner.unsafe(localApplicationFrameworkPostgresSchema());
      await owner.unsafe('CREATE TABLE feed_page_children (id text PRIMARY KEY, parent text NOT NULL, generation integer NOT NULL, siblings integer NOT NULL)');
      interface Child { readonly id: string; readonly parent: string; readonly generation: number; readonly siblings: number }
      interface Entry { readonly id: string; readonly parent: string }
      // The handle the compiler hydrates for a model a feed handler reaches.
      const Child = createApplicationNativeModelHandle('Child');
      // Every row of a filter, a page of two at a time, so each walk crosses page boundaries.
      const all = async (where: Partial<Child>) => {
        const rows: Child[] = [];
        for (let cursor: Awaited<ReturnType<typeof Child.findPage>>['nextCursor'] | undefined, first = true; first || cursor; first = false) {
          const page = await Child.findPage({ where, limit: 2, ...(cursor ? { cursor } : {}) });
          rows.push(...page.items.map(item => item.value as Child));
          cursor = page.nextCursor;
        }
        return rows;
      };
      const log: Entry[] = [];
      const snapshot: Entry[] = [];
      const pagesSeen: number[] = [];
      const Entries = feed('example.pages.v1', {
        item: type({ id: 'string', parent: 'string' }),
        key: item => item.id,
        poll: {
          async fetch({ cursor }): Promise<ApplicationFeedFetchResult<Entry>> {
            const position = cursor === undefined ? 0 : Number(cursor);
            const items = log.slice(position, position + 3);
            return { items, cursor: String(position + items.length), more: position + items.length < log.length };
          },
        },
        resync: {
          async page({ cursor }): Promise<ApplicationFeedResyncPage<Entry>> {
            const position = cursor === undefined ? 0 : Number(cursor);
            const items = snapshot.slice(position, position + 2);
            const done = position + items.length >= snapshot.length;
            return { items, cursor: done ? String(log.length) : String(position + items.length), done };
          },
          // Drop the rows of older generations, found by paging.
          async complete({ generation }) {
            for (const row of await all({})) {
              if (row.generation < generation) await Child.edit(row.id, async target => { await target.delete(); });
            }
          },
        },
        // Count the parent's children by paging (they include rows this page wrote), then insert or update this one.
        async handle(item, context) {
          const siblings = await all({ parent: item.parent });
          pagesSeen.push(Math.ceil(siblings.length / 2));
          const bounded = (await Child.find({ where: { parent: item.parent }, limit: 101 })).length;
          if (bounded !== siblings.length) throw new Error('find and findPage disagree');
          const existing = await Child.get(item.id);
          if (existing) {
            await Child.edit(item.id, async target => { await target.update({ generation: context.feed.generation, siblings: siblings.length }); });
          } else {
            await Child.insert({ id: item.id, parent: item.parent, generation: context.feed.generation, siblings: siblings.length });
          }
          if (item.id === 'boom') throw new Error('handler failed after paging');
        },
      });
      worker = createApplicationFeedWorker({ definition: Entries.definition, databaseUrl: `postgres://archimancy@127.0.0.1:${port}/archimancy`,
        // The compiler supplies a native model's lifecycle events; its inserts, edits, and deletes record them.
        models: [{ runtime: model, lifecycleEvents: {
          created: event('models.Child.created.v1', { payload: type({ operation: "'create'", identity: 'string', value: { id: 'string', parent: 'string', generation: 'number', siblings: 'number' }, 'revision?': 'string' }) }),
          updated: event('models.Child.updated.v1', { payload: type({ operation: "'update'", identity: 'string', previous: { id: 'string', parent: 'string', generation: 'number', siblings: 'number' },
            current: { id: 'string', parent: 'string', generation: 'number', siblings: 'number' }, changed: 'string[]', 'revision?': 'string' }) }),
          deleted: event('models.Child.deleted.v1', { payload: type({ operation: "'delete'", identity: 'string', previous: { id: 'string', parent: 'string', generation: 'number', siblings: 'number' },
            tombstone: { identity: 'string', deleted: 'true' }, 'revision?': 'string' }) }),
        } }],
        internalSecret: 'neutral-internal-operation-secret-of-32-bytes', contextSecret: 'neutral-context-secret-of-32-bytes-or-more' });
      const rows = async () => (await owner?.unsafe('SELECT id, parent, generation, siblings FROM feed_page_children ORDER BY id') ?? [])
        .map(row => `${row.id}:${row.parent}@${row.generation}#${row.siblings}`);

      // One poll page of three items under one parent: each handler pages over the rows the page already wrote.
      await owner.unsafe("INSERT INTO feed_page_children (id, parent, generation, siblings) VALUES ('p1', 'p', 1, 0), ('p2', 'p', 1, 0), ('p3', 'p', 1, 0), ('q1', 'q', 1, 0)");
      log.push({ id: 'p4', parent: 'p' }, { id: 'p5', parent: 'p' }, { id: 'p6', parent: 'p' });
      expect(await worker.runtime.poll()).toMatchObject({ generation: 1, cursor: '3', handled: 3 });
      expect(await rows()).toEqual(['p1:p@1#0', 'p2:p@1#0', 'p3:p@1#0', 'p4:p@1#3', 'p5:p@1#4', 'p6:p@1#5', 'q1:q@1#0']);
      expect(pagesSeen).toEqual([2, 2, 3]);
      const createdAfterPoll = await owner.unsafe(
        // A public lifecycle payload is stored once, in the public stream table, and the outbox row references it.
        "SELECT outbox.contract_name, outbox.contract_version, outbox.partition_key, COALESCE(outbox.payload, stream.payload) AS payload FROM archimancy_event_outbox outbox LEFT JOIN archimancy_public_stream_events stream ON stream.id = outbox.id WHERE outbox.contract_name = 'models.Child.created' ORDER BY outbox.partition_key",
      );
      expect(createdAfterPoll.map((entry) => `${entry.contract_name}.${entry.contract_version}:${entry.partition_key}:${entry.payload?.operation}`)).toEqual([
        'models.Child.created.v1:p4:create',
        'models.Child.created.v1:p5:create',
        'models.Child.created.v1:p6:create',
      ]);

      // A failure after paging rolls back the page's writes, handled identities, outbox events and cursor.
      log.push({ id: 'p7', parent: 'p' }, { id: 'boom', parent: 'p' });
      await expect(worker.runtime.poll()).rejects.toThrow('handler failed after paging');
      expect(await rows()).toHaveLength(7);
      expect(await worker.runtime.state()).toMatchObject({ cursor: '3' });
      const createdAfterRollback = await owner.unsafe(
        "SELECT partition_key FROM archimancy_event_outbox WHERE contract_name = 'models.Child.created' ORDER BY partition_key",
      );
      expect(createdAfterRollback.map((entry) => entry.partition_key)).toEqual(['p4', 'p5', 'p6']);
      log.splice(4, 1);

      // A resync re-applies the snapshot in generation 2 (updating existing rows, inserting a new one), then
      // resync.complete pages every row and deletes the generation-1 rows the snapshot did not carry.
      snapshot.push({ id: 'p1', parent: 'p' }, { id: 'p5', parent: 'p' }, { id: 'r1', parent: 'r' });
      expect(await worker.runtime.resync()).toMatchObject({ generation: 2, phase: 'polling' });
      expect(await rows()).toEqual(['p1:p@2#6', 'p5:p@2#6', 'r1:r@2#0']);
      const createdAfterResync = await owner.unsafe(
        "SELECT partition_key FROM archimancy_event_outbox WHERE contract_name = 'models.Child.created' ORDER BY partition_key",
      );
      expect(createdAfterResync.map((entry) => entry.partition_key)).toEqual(['p4', 'p5', 'p6', 'r1']);
    } finally {
      disposeAdmission();
      await worker?.close();
      await closePostgresModelCommandRuntime();
      await owner?.end({ timeout: 5 });
      try { docker(['rm', '-f', '-v', name]); } catch {}
    }
  }, 120_000);

  it('reads and records the handled identities of a page in one statement each, however many items it has', async () => {
    const name = `archimancy-feed-ledger-test-${randomUUID()}`;
    const docker = (args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    const admission = Object.freeze({ kind: 'test-admission' }) as unknown as ApplicationAdmissionInvocationContextV1;
    const disposeAdmission = installApplicationInvocationAdmissionResolver(() => admission);
    let owner: ReturnType<typeof postgres> | undefined;
    const store = { value: undefined as ReturnType<typeof createPostgresApplicationFeedStore> | undefined };
    try {
      docker(['run', '-d', '--name', name, '-p', '127.0.0.1::5432', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', 'POSTGRES_USER=archimancy',
        'postgres:17-alpine', '-c', 'shared_preload_libraries=pg_stat_statements']);
      const port = Number(docker(['inspect', '--format', '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}', name]));
      owner = postgres({ host: '127.0.0.1', port, username: 'archimancy', database: 'archimancy', max: 2, prepare: false, onnotice: () => {} });
      for (const deadline = Date.now() + 30_000; ;) {
        try { await owner.unsafe('SELECT 1'); break; }
        catch (error) { if (Date.now() >= deadline) throw error; await new Promise(resolve => setTimeout(resolve, 200)); }
      }
      await owner.unsafe(localApplicationFrameworkPostgresSchema());
      await owner.unsafe('CREATE EXTENSION pg_stat_statements');
      const log: Item[] = Array.from({ length: 40 }, (_, index) => ({ id: `i${index}`, value: index }));
      const handled: string[] = [];
      const Items = feed('example.ledger.v1', {
        item: type({ id: 'string', value: 'number' }),
        key: item => item.id,
        poll: {
          // Pages of 20, where each later page re-delivers the last item of the one before.
          async fetch({ cursor }): Promise<ApplicationFeedFetchResult<Item>> {
            const position = cursor === undefined ? 0 : Number(cursor);
            const items = log.slice(Math.max(0, position - 1), position + 20);
            return { items, cursor: String(Math.min(log.length, position + 20)), more: position + 20 < log.length };
          },
        },
        resync: { async page(): Promise<ApplicationFeedResyncPage<Item>> { return { items: [], cursor: String(log.length), done: true }; } },
        async handle(item) { handled.push(item.id); },
      });
      store.value = createPostgresApplicationFeedStore({ databaseUrl: `postgres://archimancy@127.0.0.1:${port}/archimancy` });
      const runtime = createApplicationFeedRuntime({ definition: Items.definition, store: store.value });
      await runtime.state();
      await owner.unsafe('SELECT pg_stat_statements_reset()');
      expect(await runtime.poll()).toMatchObject({ pages: 2, handled: 40, duplicates: 1 });
      expect(handled).toHaveLength(40);
      const ledger = await owner.unsafe(`SELECT sum(calls)::int AS calls, CASE WHEN query LIKE 'SELECT%' THEN 'read' ELSE 'write' END AS kind
        FROM pg_stat_statements WHERE query LIKE '%archimancy_feed_handled%' AND query NOT LIKE 'DELETE%' GROUP BY 2 ORDER BY 2`);
      // Two pages: one read and one write each, not one per item.
      expect(ledger.map(row => `${row.kind}:${row.calls}`)).toEqual(['read:2', 'write:2']);
      expect(await owner.unsafe("SELECT count(*)::int AS n FROM archimancy_feed_handled WHERE feed = 'example.ledger.v1'")).toEqual([{ n: 40 }]);
    } finally {
      disposeAdmission();
      await store.value?.close();
      await owner?.end({ timeout: 5 });
      try { docker(['rm', '-f', '-v', name]); } catch {}
    }
  }, 120_000);

  it('follows deltas during a resync and keeps a newer delta over an older snapshot row, in PostgreSQL', async () => {
    const name = `archimancy-feed-versions-test-${randomUUID()}`;
    const docker = (args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    const admission = Object.freeze({ kind: 'test-admission' }) as unknown as ApplicationAdmissionInvocationContextV1;
    const disposeAdmission = installApplicationInvocationAdmissionResolver(() => admission);
    let owner: ReturnType<typeof postgres> | undefined;
    const store = { value: undefined as ReturnType<typeof createPostgresApplicationFeedStore> | undefined };
    try {
      docker(['run', '-d', '--name', name, '-p', '127.0.0.1::5432', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', 'POSTGRES_USER=archimancy', 'postgres:17-alpine']);
      const port = Number(docker(['inspect', '--format', '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}', name]));
      owner = postgres({ host: '127.0.0.1', port, username: 'archimancy', database: 'archimancy', max: 2, prepare: false, onnotice: () => {} });
      for (const deadline = Date.now() + 30_000; ;) {
        try { await owner.unsafe('SELECT 1'); break; }
        catch (error) { if (Date.now() >= deadline) throw error; await new Promise(resolve => setTimeout(resolve, 200)); }
      }
      await owner.unsafe(localApplicationFrameworkPostgresSchema());
      interface Change { readonly id: string; readonly version: number }
      const log: Change[] = ['a', 'b', 'c', 'd'].map(id => ({ id, version: 1 }));
      let snapshot: { readonly rows: readonly Change[]; readonly watermark: number } | undefined;
      const rows = new Map<string, number>();
      const Changes = feed('example.changes.v1', {
        item: type({ id: 'string', version: 'number' }),
        key: change => `${change.id}@${change.version}`,
        entity: change => change.id,
        version: change => change.version,
        poll: {
          async fetch({ cursor }): Promise<ApplicationFeedFetchResult<Change>> {
            const position = cursor === undefined ? 0 : Number(cursor);
            return { items: log.slice(position), cursor: String(log.length), more: false };
          },
        },
        resync: {
          maximumPages: 1,
          async page({ cursor }): Promise<ApplicationFeedResyncPage<Change>> {
            if (cursor === undefined) snapshot = { rows: [...new Map(log.map(change => [change.id, change])).values()], watermark: log.length };
            if (!snapshot) throw new Error('The snapshot starts at its first page.');
            const position = cursor === undefined ? 0 : Number(cursor);
            const items = snapshot.rows.slice(position, position + 2);
            const done = position + 2 >= snapshot.rows.length;
            return { items, cursor: done ? String(snapshot.watermark) : String(position + 2), done, ...(cursor === undefined ? { since: String(snapshot.watermark) } : {}) };
          },
        },
        async handle(change) { rows.set(change.id, change.version); },
      });
      store.value = createPostgresApplicationFeedStore({ databaseUrl: `postgres://archimancy@127.0.0.1:${port}/archimancy` });
      const runtime = createApplicationFeedRuntime({ definition: Changes.definition, store: store.value });
      await runtime.poll();
      await runtime.resync();
      expect(await owner.unsafe("SELECT resync_since FROM archimancy_feed_cursors WHERE feed = 'example.changes.v1'")).toEqual([{ resync_since: '4' }]);
      // 'c' changes after the snapshot was taken, before the snapshot page that holds its older version.
      log.push({ id: 'c', version: 2 });
      expect(await runtime.poll()).toMatchObject({ generation: 2, phase: 'polling', cursor: '5' });
      expect(rows.get('c')).toBe(2);
      expect(await owner.unsafe("SELECT generation::int, entity, version::int FROM archimancy_feed_versions WHERE feed = 'example.changes.v1' ORDER BY entity"))
        .toEqual(['a', 'b', 'c', 'd'].map(entity => ({ generation: 2, entity, version: entity === 'c' ? 2 : 1 })));
      expect(await owner.unsafe("SELECT resync_since FROM archimancy_feed_cursors WHERE feed = 'example.changes.v1'")).toEqual([{ resync_since: null }]);
    } finally {
      disposeAdmission();
      await store.value?.close();
      await owner?.end({ timeout: 5 });
      try { docker(['rm', '-f', '-v', name]); } catch {}
    }
  }, 120_000);
});
