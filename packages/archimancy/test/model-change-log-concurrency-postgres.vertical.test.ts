// typecast-file-boundary: throwaway local PostgreSQL rows and a schema-less Drizzle binding for the change reader.
import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/postgres-js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { frameworkMigrationSql } from '../../compiler/src/application-migrations/script.js';
import type { ApplicationDatabaseBinding } from '../src/application.js';
import type { ApplicationRuntimeModelContract } from '../src/application-models.js';
import { appendApplicationModelChanges, applicationModelChangeLogMigrationStatements, positionApplicationModelChanges } from '../src/model-change-log.js';
import { closePostgresModelCommandRuntime, executePostgresModelCommand } from '../src/model-command-postgres-runtime.js';
import type { ApplicationPostgresSql } from '../src/postgres-runtime-contract.js';
import { createApplicationPostgresSql } from '../src/postgres-runtime-loader.js';
import { type ApplicationDatabaseClient, applicationRelationalChangeScopes, createApplicationRelationalContext } from '../src/relational-runtime.js';

// Concurrent writers on unrelated rows of one model must not wait on each other,
// and a change reader must never skip a committed change, whatever order the
// writers commit in.

function hasLocalPostgresBinaries(): boolean {
  return spawnSync('initdb', ['--version']).status === 0 && spawnSync('postgres', ['--version']).status === 0;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Expected numeric TCP port.'));
        return;
      }
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

async function startThrowawayPostgres(): Promise<{ readonly url: string; readonly stop: () => Promise<void> }> {
  const directory = await mkdtemp(join(tmpdir(), 'archimancy-change-log-'));
  const data = join(directory, 'data');
  const init = spawnSync('initdb', ['-D', data, '-U', 'owner', '--auth=trust', '--no-sync', '-E', 'UTF8'], {
    encoding: 'utf8',
    env: { ...process.env, LC_ALL: 'C' },
  });
  if (init.status !== 0) {
    await rm(directory, { recursive: true, force: true });
    throw new Error(`initdb failed: ${init.stderr}`);
  }
  const port = await freePort();
  const child = spawn('postgres', ['-D', data, '-k', directory, '-h', '127.0.0.1', '-p', String(port), '-c', 'fsync=off', '-c', 'max_connections=100'], {
    stdio: ['ignore', 'ignore', 'pipe'],
  });
  let stderr = '';
  child.stderr?.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8'); });
  const url = `postgres://owner@127.0.0.1:${port}/postgres`;
  const deadline = Date.now() + 15_000;
  for (;;) {
    if (child.exitCode !== null || Date.now() > deadline) {
      child.kill('SIGTERM');
      await rm(directory, { recursive: true, force: true });
      throw new Error(`postgres did not become ready: ${stderr}`);
    }
    const probe = await createApplicationPostgresSql(url, { max: 1 });
    try {
      await probe.unsafe('SELECT 1');
      await probe.end();
      break;
    } catch {
      await probe.end().catch(() => undefined);
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
  return {
    url,
    async stop() {
      child.kill('SIGINT');
      await new Promise<void>((resolve) => {
        if (child.exitCode !== null) resolve();
        else child.once('exit', () => resolve());
      });
      await rm(directory, { recursive: true, force: true });
    },
  };
}

const itemModel: ApplicationRuntimeModelContract = {
  name: 'NeutralItem',
  tableName: 'neutral_items',
  provider: 'postgres',
  database: 'application',
  clusterName: 'application',
  secretName: 'application-app',
  secretKey: 'uri',
  connectionEnvName: 'ARCHIMANCY_CHANGE_LOG_TEST_DATABASE_URL',
  constraints: [],
  indexes: [],
  retention: { mode: 'retain' },
  storageShape: 'native-relational',
  nativeRelational: {
    schema: 'public',
    identity: { property: 'id', column: 'id' },
    revision: { property: 'revision', column: 'revision' },
    columns: [
      { property: 'id', column: 'id', logicalType: 'string', nullable: false },
      { property: 'title', column: 'title', logicalType: 'string', nullable: false },
      { property: 'revision', column: 'revision', logicalType: 'string', nullable: false },
    ],
  },
};

const digestSecret = 'neutral-change-log-digest-secret';
const changeScopes = applicationRelationalChangeScopes({ values: {}, digestSecret });
const binding: ApplicationDatabaseBinding = {
  kind: 'applicationDatabase',
  name: 'application',
  provider: { kind: 'postgres', name: 'application', database: 'postgres', provision: false },
  schema: {},
};

function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe.runIf(hasLocalPostgresBinaries())('model change log concurrency on PostgreSQL', () => {
  let pg: { readonly url: string; readonly stop: () => Promise<void> } | undefined;
  let sql: ApplicationPostgresSql | undefined;
  let readerClient: ReturnType<typeof postgres> | undefined;

  const database = (): ApplicationPostgresSql => {
    if (!sql) throw new Error('Expected database.');
    return sql;
  };

  const reader = () => {
    if (!readerClient) throw new Error('Expected reader client.');
    return createApplicationRelationalContext({
      databases: [{ binding, db: drizzle(readerClient) as unknown as ApplicationDatabaseClient<Readonly<Record<string, unknown>>> }],
      admittedContext: { values: {}, digestSecret },
    });
  };

  /** One durable command writing one row, running `work` while its transaction is open. */
  const write = (id: string, work: () => Promise<void> = async () => undefined) => database().begin((transaction) =>
    executePostgresModelCommand<Record<string, unknown>, object, object, object>({
      bindingId: 'NeutralItem.save',
      command: { name: 'models.NeutralItem.save', version: 'v1' },
      model: itemModel,
      models: [itemModel],
      selfRead: true,
      history: false,
      outbox: [],
      commands: [],
      ordering: 'serial',
      missing: 'allow',
      retry: { mode: 'never' },
      message: {
        id: `${id}-message`,
        input: { id },
        targetKey: id,
        idempotencyKey: `${id}-message`,
        recordedAt: '2026-12-10T12:00:00.000Z',
        context: { values: {}, digest: 'a'.repeat(64), changeScopes },
      },
      transaction,
      async handler(target) {
        await work();
        target.patch({ spec: { id, title: `Item ${id}` } });
        return {};
      },
    }));

  /** Reads every change after `cursor` through the public reader, page by page. */
  const readAll = async (cursor: number) => {
    const context = reader();
    const items: { readonly position: number; readonly identity: unknown }[] = [];
    let after = cursor;
    for (;;) {
      const page = await context.changes(binding, after, 50);
      items.push(...page.items.map((item) => ({ position: item.sequence, identity: item.identity })));
      after = page.highWatermark;
      if (page.items.length < 50) return { items, highWatermark: after };
    }
  };

  // Positions every change committed so far and returns the frontier after it.
  const settled = async () => (await readAll((await reader().snapshot(binding, () => null)).sequence)).highWatermark;

  beforeAll(async () => {
    pg = await startThrowawayPostgres();
    sql = await createApplicationPostgresSql(pg.url, { max: 40 });
    readerClient = postgres(pg.url, { max: 4, prepare: false, onnotice: () => undefined });
    await sql.unsafe('CREATE TABLE neutral_items (id text PRIMARY KEY, title text NOT NULL, revision text NOT NULL)');
    await sql.unsafe(frameworkMigrationSql([]));
  }, 60_000);

  afterAll(async () => {
    await closePostgresModelCommandRuntime();
    await readerClient?.end({ timeout: 5 });
    await sql?.end();
    await pg?.stop();
  }, 30_000);

  it('runs unrelated writers of one model concurrently instead of one at a time', async () => {
    const writers = 8;
    const hold = 150;
    let inside = 0;
    let mostInside = 0;
    const started = performance.now();
    await Promise.all(Array.from({ length: writers }, (_, index) => write(`parallel-${index}`, async () => {
      inside += 1;
      mostInside = Math.max(mostInside, inside);
      // Stands in for application code running inside the write transaction.
      await new Promise((resolve) => setTimeout(resolve, hold));
      inside -= 1;
    })));
    const elapsed = performance.now() - started;
    console.log(JSON.stringify({ event: 'model-change-log-concurrency', writers, holdMs: hold, mostInside, elapsedMs: Math.round(elapsed) }));
    expect(mostInside).toBe(writers);
    expect(elapsed).toBeLessThan(writers * hold * 0.5);
  }, 30_000);

  it('never lets a reader skip a change that was appended first but committed last', async () => {
    const cursor = await settled();
    const appended = deferred();
    const release = deferred();
    // An in-flight writer whose change row was inserted before a later writer's,
    // and which commits after that writer and after a reader has read.
    const early = database().begin(async (transaction) => {
      await transaction.unsafe("INSERT INTO neutral_items (id, title, revision) VALUES ('early', 'Early', 'r1')");
      await appendApplicationModelChanges((text, parameters) => transaction.unsafe(text, [...parameters]), [{
        model: itemModel.name, operation: 'insert', identityJson: JSON.stringify('early'), revision: 'r1',
        contextDigest: changeScopes.global ?? '', changedFieldsJson: '[]', recordedAt: null, sharedCopy: false,
      }]);
      appended.resolve();
      await release.promise;
    });
    let first: Awaited<ReturnType<typeof readAll>>;
    try {
      await appended.promise;
      await write('late');
      first = await readAll(cursor);
    } finally {
      release.resolve();
    }
    expect(first.items.map((item) => item.identity)).toEqual(['late']);
    await early;
    const second = await readAll(first.highWatermark);
    expect(second.items.map((item) => item.identity)).toEqual(['early']);
    const positions = [...first.items, ...second.items].map((item) => item.position);
    expect(positions).toEqual([cursor + 1, cursor + 2]);
  }, 30_000);

  it('reads every committed change exactly once, in gapless positions, while writers commit in any order', async () => {
    const cursor = await settled();
    const expected = new Set<string>();
    const read: { readonly position: number; readonly identity: unknown }[] = [];
    let writing = true;
    let after = cursor;
    const poll = (async () => {
      while (writing || read.length < expected.size) {
        const page = await readAll(after);
        read.push(...page.items);
        after = page.highWatermark;
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
    })();
    await Promise.all(Array.from({ length: 16 }, async (_, writer) => {
      for (let step = 0; step < 10; step += 1) {
        const id = `stress-${writer}-${step}`;
        await write(id, () => new Promise((resolve) => setTimeout(resolve, (writer * 7 + step * 3) % 6)));
        expected.add(id);
      }
    }));
    writing = false;
    await poll;
    expect(read.map((item) => item.position)).toEqual(read.map((_, index) => cursor + index + 1));
    expect(new Set(read.map((item) => String(item.identity)))).toEqual(expected);
    expect(read).toHaveLength(expected.size);
  }, 60_000);

  it('keeps positions an existing installation handed out, and numbers new changes above them', async () => {
    if (!readerClient) throw new Error('Missing reader client.');
    const legacy = await readerClient.reserve();
    try {
      // An installation from before writers stopped serializing: a NOT NULL
      // commit position assigned under the frontier row lock.
      await legacy.unsafe(`
        CREATE SCHEMA legacy;
        SET search_path = legacy;
        CREATE TABLE archimancy_model_change_commit_frontier (singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton), position bigint NOT NULL CHECK (position >= 0));
        INSERT INTO archimancy_model_change_commit_frontier VALUES (true, 3);
        CREATE TABLE archimancy_model_changes (sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY, commit_position bigint NOT NULL, model text NOT NULL, operation text NOT NULL, identity jsonb, revision text, context_digest text NOT NULL, changed_fields jsonb, recorded_at timestamptz NOT NULL, shared_copy boolean NOT NULL DEFAULT false);
        CREATE UNIQUE INDEX archimancy_model_changes_commit_position ON archimancy_model_changes (commit_position);
        CREATE INDEX archimancy_model_changes_context_sequence ON archimancy_model_changes (context_digest, sequence);
        INSERT INTO archimancy_model_changes (commit_position, model, operation, identity, context_digest, recorded_at)
          VALUES (1, 'M', 'insert', '"a"', 'd', now()), (2, 'M', 'insert', '"b"', 'd', now()), (3, 'M', 'insert', '"c"', 'd', now());
      `);
      await legacy.unsafe(frameworkMigrationSql([]));
      // A worker still on the previous release keeps assigning positions itself.
      await legacy.unsafe(`WITH next_commit AS (UPDATE archimancy_model_change_commit_frontier SET position = position + 1 WHERE singleton RETURNING position)
        INSERT INTO archimancy_model_changes (commit_position, model, operation, identity, context_digest, recorded_at) SELECT position, 'M', 'insert', '"d"', 'd', now() FROM next_commit`);
      await appendApplicationModelChanges((text, parameters) => legacy.unsafe(text, parameters as never[]), [{
        model: 'M', operation: 'insert', identityJson: '"e"', revision: null, contextDigest: 'd', changedFieldsJson: null, recordedAt: null, sharedCopy: false,
      }]);
      const [positioned] = await legacy.unsafe('SELECT archimancy_position_model_changes() AS frontier');
      expect(Number(positioned?.frontier)).toBe(5);
      const rows = await legacy.unsafe('SELECT commit_position, identity FROM archimancy_model_changes ORDER BY commit_position');
      expect(rows.map((row: Readonly<Record<string, unknown>>) => [Number(row.commit_position), row.identity])).toEqual([[1, 'a'], [2, 'b'], [3, 'c'], [4, 'd'], [5, 'e']]);
      const [indexes] = await legacy.unsafe("SELECT count(*)::int AS count FROM pg_indexes WHERE schemaname = 'legacy' AND indexname = 'archimancy_model_changes_context_sequence'");
      expect(indexes?.count).toBe(0);
    } finally {
      await legacy.unsafe('RESET search_path; DROP SCHEMA IF EXISTS legacy CASCADE');
      legacy.release();
    }
  }, 30_000);

  it('self-heals a missing singleton frontier row with concurrent-safe gapless positioning', async () => {
    if (!readerClient) throw new Error('Missing reader client.');
    const session = await readerClient.reserve();
    try {
      await session.unsafe(`
        CREATE SCHEMA frontier_heal;
        SET search_path = frontier_heal;
      `);
      await session.unsafe(frameworkMigrationSql([]));
      await session.unsafe(`
        INSERT INTO archimancy_model_changes (commit_position, model, operation, identity, context_digest, recorded_at, shared_copy)
        SELECT gs, 'NeutralItem', 'insert', to_jsonb(gs::text), 'ctx', now(), false
        FROM generate_series(1, 3) AS gs;
        INSERT INTO archimancy_model_changes (model, operation, identity, context_digest, recorded_at, shared_copy)
        SELECT 'NeutralItem', 'insert', to_jsonb(gs::text), 'ctx', now(), false
        FROM generate_series(4, 6) AS gs;
        DELETE FROM archimancy_model_change_commit_frontier;
      `);

      const execute = async (text: string, parameters: readonly unknown[]) =>
        await session.unsafe(text, parameters as never[]) as readonly Readonly<Record<string, unknown>>[];
      const frontier = await positionApplicationModelChanges(execute);
      expect(frontier).toBe(6);

      const frontierRows = await session.unsafe('SELECT singleton, position::text FROM archimancy_model_change_commit_frontier');
      expect(frontierRows).toEqual([{ singleton: true, position: '6' }]);

      const rows = await session.unsafe('SELECT commit_position::int AS pos FROM archimancy_model_changes ORDER BY sequence');
      expect(rows.map((row: Readonly<Record<string, unknown>>) => row.pos)).toEqual([1, 2, 3, 4, 5, 6]);

      // Re-running migration statements with a deleted singleton row restores (true, max(commit_position)).
      await session.unsafe('DELETE FROM archimancy_model_change_commit_frontier;');
      for (const statement of applicationModelChangeLogMigrationStatements()) {
        await session.unsafe(statement);
      }
      const migratedRows = await session.unsafe('SELECT singleton, position::text FROM archimancy_model_change_commit_frontier');
      expect(migratedRows).toEqual([{ singleton: true, position: '6' }]);
    } finally {
      await session.unsafe('RESET search_path; DROP SCHEMA IF EXISTS frontier_heal CASCADE');
      session.release();
    }
  }, 30_000);
});
