// typecast-file-boundary: The neutral admission fixture stands in for a runtime-issued admission the feed only propagates.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { installApplicationInvocationAdmissionResolver } from '@archimancy/client';
import type { ApplicationAdmissionInvocationContextV1 } from '@archimancy/core';
import { type } from 'arktype';
import postgres from 'postgres';
import { describe, expect, it } from 'vitest';
import { localApplicationFrameworkPostgresSchema } from '../../compiler/src/local-framework-schema.js';
import type { ApplicationFeedFetchResult, ApplicationFeedResyncPage } from '../src/application-feed.js';
import { feed } from '../src/application-feed-declaration.js';
import type { ApplicationRuntimeModelContract } from '../src/application-models.js';
import { createApplicationFeedWorker } from '../src/feed-runtime.js';
import { closePostgresModelCommandRuntime } from '../src/model-command-postgres-runtime.js';
import { createApplicationNativeModelHandle } from '../src/native-model-execution.js';

const model = (name: string, tableName: string, columns: readonly string[]): ApplicationRuntimeModelContract => ({
  name, tableName, provider: 'postgres', database: 'test', clusterName: 'test', secretName: 'test', secretKey: 'uri',
  connectionEnvName: 'UNUSED_DATABASE', constraints: [], indexes: [], retention: { mode: 'retain' }, storageShape: 'native-relational',
  nativeRelational: { identity: { property: 'id', column: 'id' }, columns: columns.map(column => ({ property: column, column })) },
});

// This opt-in test owns its whole ephemeral database; it never selects an ambient URL.
describe.runIf(process.env.ARCHIMANCY_LOCAL_POSTGRES_TEST === '1')('model writes in a feed page', () => {
  it('record nothing of their own: a page replayed after a crash mid-page applies each write once', async () => {
    const name = `archimancy-feed-page-writes-${randomUUID()}`;
    const docker = (args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    const admission: ApplicationAdmissionInvocationContextV1 = {
      apiVersion: 'archimancy.admission/v1',
      principal: { id: 'poller', kind: 'service', identity: { id: 'poller', kind: 'service', issuer: 'test', subject: 'poller' },
        authenticationMethod: 'test', audience: ['counters'], trustedContextDigest: 'sha256:poller',
        catalogRevision: 'v1', authorityRevision: 'v1', admittedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString() },
      authorityRevision: 'v1', trustedContext: { values: {}, digest: 'sha256:poller' },
      operation: { id: 'archimancy://feeds/example.counters.v1/operations/poll', transport: 'schedule' }, correlationId: 'poll',
    };
    const disposeAdmission = installApplicationInvocationAdmissionResolver(() => admission);
    let owner: ReturnType<typeof postgres> | undefined;
    let worker: ReturnType<typeof createApplicationFeedWorker> | undefined;
    try {
      docker(['run', '-d', '--name', name, '-p', '127.0.0.1::5432', '-e', 'POSTGRES_HOST_AUTH_METHOD=trust', '-e', 'POSTGRES_USER=archimancy',
        'postgres:17-alpine', '-c', 'shared_preload_libraries=pg_stat_statements']);
      const port = Number(docker(['inspect', '--format', '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}', name]));
      const connection = postgres({ host: '127.0.0.1', port, username: 'archimancy', database: 'archimancy', max: 2, prepare: false, onnotice: () => {} });
      owner = connection;
      for (const deadline = Date.now() + 30_000; ;) {
        try { await connection.unsafe('SELECT 1'); break; }
        catch (error) { if (Date.now() >= deadline) throw error; await new Promise(resolve => setTimeout(resolve, 200)); }
      }
      await connection.unsafe(localApplicationFrameworkPostgresSchema());
      await connection.unsafe('CREATE EXTENSION pg_stat_statements');
      await connection.unsafe(`CREATE TABLE page_counters (id text PRIMARY KEY, count integer NOT NULL);
        CREATE TABLE page_marks (id text PRIMARY KEY, item text NOT NULL);
        INSERT INTO page_counters SELECT 'c' || n, 0 FROM generate_series(0, 9) n;`);
      const Counter = createApplicationNativeModelHandle('Counter');
      const Mark = createApplicationNativeModelHandle('Mark');
      const items = Array.from({ length: 10 }, (_, index) => ({ id: `c${index}` }));
      let crash = true;
      const Counters = feed('example.counters.v1', {
        item: type({ id: 'string' }),
        key: item => item.id,
        poll: {
          async fetch({ cursor }): Promise<ApplicationFeedFetchResult<{ id: string }>> {
            return cursor === undefined ? { items, cursor: String(items.length), more: false } : { items: [], cursor, more: false };
          },
        },
        resync: { async page(): Promise<ApplicationFeedResyncPage<{ id: string }>> { return { items: [], cursor: '0', done: true }; } },
        // Two writes an item: an edit that is not idempotent by itself, and an insert.
        async handle(item) {
          await Counter.edit(item.id, async target => { await target.update({ count: Number(Reflect.get(target, 'count')) + 1 }); });
          // The worker's connection dies halfway through the page, after five items and one write of the sixth.
          if (item.id === 'c5' && crash) {
            crash = false;
            await connection.unsafe("SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = 'archimancy' AND pid <> pg_backend_pid() AND state LIKE 'idle in transaction%'");
          }
          await Mark.insert({ id: item.id, item: item.id });
        },
      });
      worker = createApplicationFeedWorker({ definition: Counters.definition, databaseUrl: `postgres://archimancy@127.0.0.1:${port}/archimancy`,
        models: [model('Counter', 'page_counters', ['id', 'count']), model('Mark', 'page_marks', ['id', 'item'])]
          .map(runtime => ({ runtime, lifecycleEvents: { consumedOnly: true } })),
        internalSecret: 'neutral-internal-operation-secret-of-32-bytes', contextSecret: 'neutral-context-secret-of-32-bytes-or-more' });
      await worker.runtime.state();
      await expect(worker.runtime.poll()).rejects.toThrow();
      expect(await connection.unsafe('SELECT count(*)::int AS rows FROM page_marks')).toEqual([{ rows: 0 }]);

      await connection.unsafe('SELECT pg_stat_statements_reset()');
      expect(await worker.runtime.poll()).toMatchObject({ pages: 1, handled: items.length });
      // Each counter moved once and each mark exists once: nothing of the crashed attempt survived to be applied twice.
      expect(await connection.unsafe('SELECT count, count(*)::int AS rows FROM page_counters GROUP BY count')).toEqual([{ count: 1, rows: items.length }]);
      expect(await connection.unsafe('SELECT count(*)::int AS rows FROM page_marks')).toEqual([{ rows: items.length }]);
      expect(await connection.unsafe("SELECT count(*)::int AS rows FROM archimancy_model_changes WHERE model = 'Counter'")).toEqual([{ rows: items.length }]);
      // The page records each item once, in the feed's handled identities; its writes record no command of their own.
      expect(await connection.unsafe('SELECT count(*)::int AS rows FROM archimancy_feed_handled')).toEqual([{ rows: items.length }]);
      expect(await connection.unsafe('SELECT (SELECT count(*) FROM archimancy_command_inbox)::int AS inbox, (SELECT count(*) FROM archimancy_command_results)::int AS results'))
        .toEqual([{ inbox: 0, results: 0 }]);
      // A page polled again finds every item handled.
      expect(await worker.runtime.poll()).toMatchObject({ handled: 0 });

      const statements = await connection.unsafe<{ query: string; calls: number }[]>(
        "SELECT query, calls::int AS calls FROM pg_stat_statements WHERE query NOT LIKE '%pg_stat_statements%' AND dbid = (SELECT oid FROM pg_database WHERE datname = 'archimancy')");
      const calls = (pattern: RegExp) => statements.filter(({ query }) => pattern.test(query)).reduce((total, { calls }) => total + calls, 0);
      // Two writes an item, each fenced on its target only.
      expect(calls(/INSERT INTO archimancy_command_(inbox|results)|FROM archimancy_command_inbox inbox JOIN/u)).toBe(0);
      expect(calls(/pg_advisory_xact_lock/u)).toBe(2 * items.length);
      // Measured over the replayed page, the empty poll after it and this test's own reads: 27.4 statements an item
      // when each write recorded its own command (a scope lock, two result reads, an inbox row and a result row), 17.4 now.
      expect(statements.reduce((total, { calls }) => total + calls, 0) / items.length).toBeLessThanOrEqual(17.4);
    } finally {
      disposeAdmission();
      await worker?.close();
      await closePostgresModelCommandRuntime();
      await owner?.end({ timeout: 5 });
      try { docker(['rm', '-f', '-v', name]); } catch {}
    }
  }, 120_000);
});
