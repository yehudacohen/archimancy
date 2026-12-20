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
import { closePostgresModelCommandRuntime } from '../src/model-command-postgres-runtime.js';
import { createApplicationFeedWorker } from '../src/feed-runtime.js';
import { createApplicationNativeModelHandle } from '../src/native-model-execution.js';

const model = (name: string, tableName: string, columns: readonly string[]): ApplicationRuntimeModelContract => ({
  name, tableName, provider: 'postgres', database: 'test', clusterName: 'test', secretName: 'test', secretKey: 'uri',
  connectionEnvName: 'UNUSED_DATABASE', constraints: [], indexes: [], retention: { mode: 'retain' }, storageShape: 'native-relational',
  nativeRelational: { identity: { property: 'id', column: 'id' }, columns: columns.map(column => ({ property: column, column })) },
});

// This opt-in test owns its whole ephemeral database; it never selects an ambient URL.
describe.runIf(process.env.ARCHIMANCY_LOCAL_POSTGRES_TEST === '1')('model calls in one PostgreSQL transaction', () => {
  it('install the admitted context once per transaction and take one fence lock per target', async () => {
    const name = `archimancy-transaction-statements-${randomUUID()}`;
    const docker = (args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    const admission: ApplicationAdmissionInvocationContextV1 = {
      apiVersion: 'archimancy.admission/v1',
      principal: { id: 'poller', kind: 'service', identity: { id: 'poller', kind: 'service', issuer: 'test', subject: 'poller' },
        authenticationMethod: 'test', audience: ['entries'], trustedContextDigest: 'sha256:poller',
        catalogRevision: 'v1', authorityRevision: 'v1', admittedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 600_000).toISOString() },
      authorityRevision: 'v1', trustedContext: { values: {}, digest: 'sha256:poller' },
      operation: { id: 'archimancy://feeds/example.entries.v1/operations/poll', transport: 'schedule' }, correlationId: 'poll',
    };
    const disposeAdmission = installApplicationInvocationAdmissionResolver(() => admission);
    let owner: ReturnType<typeof postgres> | undefined;
    let worker: ReturnType<typeof createApplicationFeedWorker> | undefined;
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
      await owner.unsafe(`CREATE TABLE statement_kinds (id text PRIMARY KEY, label text NOT NULL);
        CREATE TABLE statement_entries (id text PRIMARY KEY, kind text NOT NULL, value integer NOT NULL);
        CREATE TABLE statement_parts (id text PRIMARY KEY, entry text NOT NULL);
        INSERT INTO statement_kinds VALUES ('even', 'Even'), ('odd', 'Odd');`);
      const Kind = createApplicationNativeModelHandle('Kind');
      const Entry = createApplicationNativeModelHandle('Entry');
      const Part = createApplicationNativeModelHandle('Part');
      const items = Array.from({ length: 20 }, (_, index) => ({ id: `e${index}`, value: index }));
      let delivered = 0;
      const Entries = feed('example.entries.v1', {
        item: type({ id: 'string', value: 'number' }),
        key: item => `${item.id}:${item.value}`,
        poll: {
          async fetch({ cursor }): Promise<ApplicationFeedFetchResult<{ id: string; value: number }>> {
            return cursor === undefined ? { items: items.slice(delivered), cursor: String(items.length), more: false } : { items: [], cursor, more: false };
          },
        },
        resync: { async page(): Promise<ApplicationFeedResyncPage<{ id: string; value: number }>> { return { items: [], cursor: '0', done: true }; } },
        // Four model calls an item: two reads, an edit, and a query.
        async handle(item) {
          const kind = item.value % 2 === 0 ? 'even' : 'odd';
          await Kind.get(kind);
          if (await Entry.get(item.id)) await Entry.edit(item.id, async target => { await target.update({ value: item.value }); });
          else await Entry.insert({ id: item.id, kind, value: item.value });
          await Part.find({ where: { entry: item.id }, limit: 5 });
        },
      });
      worker = createApplicationFeedWorker({ definition: Entries.definition, databaseUrl: `postgres://archimancy@127.0.0.1:${port}/archimancy`,
        models: [model('Kind', 'statement_kinds', ['id', 'label']), model('Entry', 'statement_entries', ['id', 'kind', 'value']),
          model('Part', 'statement_parts', ['id', 'entry'])].map(runtime => ({ runtime, lifecycleEvents: { consumedOnly: true } })),
        internalSecret: 'neutral-internal-operation-secret-of-32-bytes', contextSecret: 'neutral-context-secret-of-32-bytes-or-more' });
      await owner.unsafe("INSERT INTO statement_entries SELECT 'e' || n, 'even', 0 FROM generate_series(0, 19) n");
      await worker.runtime.state();
      await owner.unsafe('SELECT pg_stat_statements_reset()');
      expect(await worker.runtime.poll()).toMatchObject({ pages: 1, handled: 20 });
      expect((await owner.unsafe('SELECT sum(value)::int AS total FROM statement_entries'))[0]?.total).toBe(190);
      const counted = async (pattern: string) =>
        (await owner!.unsafe('SELECT coalesce(sum(calls), 0)::int AS calls FROM pg_stat_statements WHERE query LIKE $1', [pattern]))[0]?.calls;
      // The page is one transaction under one admitted context: it is installed once, not once per model call.
      expect(await counted('%set_config%')).toBe(1);
      // Each edit fences its target once; the page records the delivery, so the edit takes no command lock of its own.
      expect(await counted('%pg_advisory_xact_lock%')).toBe(items.length);
    } finally {
      disposeAdmission();
      await worker?.close();
      await closePostgresModelCommandRuntime();
      await owner?.end({ timeout: 5 });
      try { docker(['rm', '-f', '-v', name]); } catch {}
    }
  }, 120_000);
});
