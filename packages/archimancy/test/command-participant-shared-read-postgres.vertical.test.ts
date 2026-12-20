import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type } from 'arktype';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { frameworkMigrationSql } from '../../compiler/src/application-migrations/script.js';
import type { ApplicationRuntimeModelContract } from '../src/application-models.js';
import { event } from '../src/index.js';
import {
  closePostgresModelCommandRuntime,
  executePostgresModelCommand,
  type PostgresModelCommandEventDefinition,
} from '../src/model-command-postgres-runtime.js';
import type { ApplicationPostgresSql } from '../src/postgres-runtime-contract.js';
import { createApplicationPostgresSql } from '../src/postgres-runtime-loader.js';
import { applicationRelationalChangeScopes } from '../src/relational-runtime.js';

// Many commands read one shared related row (a policy every write checks) and
// commit to one public stream. Those reads must not serialize the commands, must
// not deadlock against the stream commit, and must still exclude a writer of the row.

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
  const directory = await mkdtemp(join(tmpdir(), 'archimancy-shared-read-'));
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
  const child = spawn('postgres', ['-D', data, '-k', directory, '-h', '127.0.0.1', '-p', String(port),
    '-c', 'fsync=off', '-c', 'max_connections=100', '-c', 'deadlock_timeout=50ms'], {
    stdio: ['ignore', 'ignore', 'pipe'],
    // A locale-initializing environment makes macOS postmasters multithreaded at startup.
    env: { ...process.env, LC_ALL: 'C' },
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

const nativeModel = (name: string, tableName: string, column: string): ApplicationRuntimeModelContract => ({
  name,
  tableName,
  provider: 'postgres',
  database: 'application',
  clusterName: 'application',
  secretName: 'application-app',
  secretKey: 'uri',
  connectionEnvName: 'ARCHIMANCY_SHARED_READ_TEST_DATABASE_URL',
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
      { property: column, column, logicalType: 'string', nullable: false },
      { property: 'revision', column: 'revision', logicalType: 'string', nullable: false },
    ],
  },
});
const policyModel = nativeModel('NeutralPolicy', 'neutral_policies', 'level');
const itemModel = nativeModel('NeutralItem', 'neutral_items', 'title');

const itemSavedContract = event('neutral.item.saved.v1', { payload: type({ id: 'string', level: 'string' }) });
const itemSaved: PostgresModelCommandEventDefinition = {
  kind: 'archimancyEvent',
  id: 'neutral.item.saved.v1',
  name: 'neutral.item.saved',
  version: 'v1',
  payload: itemSavedContract.payload,
  emit: itemSavedContract.emit,
};

const changeScopes = applicationRelationalChangeScopes({ values: {}, digestSecret: 'neutral-shared-read-digest-secret' });

function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

/** Resolves once `parties` callers have arrived, or rejects when they cannot all arrive in time. */
function barrier(parties: number, timeoutMs = 3_000): () => Promise<void> {
  let arrived = 0;
  const all = deferred();
  return async () => {
    arrived += 1;
    if (arrived === parties) all.resolve();
    await Promise.race([all.promise, new Promise<never>((_, reject) => setTimeout(
      () => reject(new Error('participant-reads-serialized: the other reader could not reach its read')), timeoutMs))]);
  };
}

type PolicyReader = { get(ref: { readonly id: string }): Promise<{ readonly spec: { readonly level: string } } | undefined> };

describe.runIf(hasLocalPostgresBinaries())('command participant reads on PostgreSQL', () => {
  let pg: { readonly url: string; readonly stop: () => Promise<void> } | undefined;
  let sql: ApplicationPostgresSql | undefined;
  const database = (): ApplicationPostgresSql => {
    if (!sql) throw new Error('Expected database.');
    return sql;
  };

  /** Saves one item after reading the shared policy, emitting one public-stream event at commit. */
  const saveItem = (id: string, around: { before?: () => Promise<void>; after?: () => Promise<void> } = {}) => {
    let level: string | undefined;
    return database().begin((transaction) => executePostgresModelCommand<Record<string, unknown>, object, object, object>({
      bindingId: 'NeutralItem.save',
      command: { name: 'models.NeutralItem.save', version: 'v1' },
      model: itemModel,
      models: [itemModel, policyModel],
      history: false,
      outbox: [itemSaved],
      commands: [],
      ordering: 'serial',
      missing: 'allow',
      retry: { mode: 'never' },
      message: {
        id: `${id}-message`, input: { id }, targetKey: id, idempotencyKey: `${id}-message`,
        recordedAt: '2026-12-11T14:00:00.000Z', context: { values: {}, digest: 'a'.repeat(64), changeScopes },
      },
      transaction,
      async handler(target, _input, context) {
        await around.before?.();
        // typecast: the fixture reads its participant through the untyped models map; PolicyReader is the declared participant shape.
        const policy = await (context.models as Readonly<Record<string, PolicyReader>>).NeutralPolicy?.get({ id: 'shared' });
        if (!policy) throw new Error('Expected the shared policy row.');
        level = policy.spec.level;
        await around.after?.();
        target.patch({ spec: { id, title: `Item ${id}` } });
        // typecast: the neutral fixture command context exposes emit only at runtime; the test emits a declared event to drive a public-stream commit.
        (context as unknown as { emit(definition: PostgresModelCommandEventDefinition, payload: object): void })
          .emit(itemSaved, { id, level });
        return {};
      },
    })).then(() => level);
  };

  /** Changes the shared policy row itself: the writer the readers depend on. */
  const changePolicy = (level: string, onLocked?: () => void) => database().begin((transaction) =>
    executePostgresModelCommand<Record<string, unknown>, object, object, object>({
      bindingId: 'NeutralPolicy.change',
      command: { name: 'models.NeutralPolicy.change', version: 'v1' },
      model: policyModel,
      models: [policyModel],
      history: false,
      outbox: [],
      commands: [],
      ordering: 'serial',
      retry: { mode: 'never' },
      message: {
        id: `policy-${level}`, input: { level }, targetKey: 'shared', idempotencyKey: `policy-${level}`,
        recordedAt: '2026-12-11T14:00:00.000Z', context: { values: {}, digest: 'a'.repeat(64), changeScopes },
      },
      transaction,
      async handler(target) {
        onLocked?.();
        target.patch({ spec: { id: 'shared', level } });
        return {};
      },
    }));

  const deadlocks = async (): Promise<number> => {
    await database().unsafe('SELECT pg_stat_force_next_flush()');
    await database().unsafe('SELECT pg_stat_clear_snapshot()');
    const rows = await database().unsafe('SELECT deadlocks::int AS deadlocks FROM pg_stat_database WHERE datname = current_database()');
    // typecast: the raw pg_stat_database row is untyped; read its one integer column.
    return Number((rows[0] as { deadlocks?: number } | undefined)?.deadlocks ?? 0);
  };

  beforeAll(async () => {
    pg = await startThrowawayPostgres();
    sql = await createApplicationPostgresSql(pg.url, { max: 40 });
    await sql.unsafe('CREATE TABLE neutral_policies (id text PRIMARY KEY, level text NOT NULL, revision text NOT NULL)');
    await sql.unsafe('CREATE TABLE neutral_items (id text PRIMARY KEY, title text NOT NULL, revision text NOT NULL)');
    await sql.unsafe(frameworkMigrationSql([]));
    await sql.unsafe("INSERT INTO neutral_policies (id, level, revision) VALUES ('shared', 'one', 'r1')");
  }, 60_000);

  afterAll(async () => {
    await closePostgresModelCommandRuntime();
    await sql?.end();
    await pg?.stop();
  }, 30_000);

  it('lets concurrent commands hold a read of the same related row at once', async () => {
    const bothRead = barrier(2);
    const levels = await Promise.all([
      saveItem('concurrent-a', { after: bothRead }),
      saveItem('concurrent-b', { after: bothRead }),
    ]);
    expect(levels).toEqual(['one', 'one']);
  }, 30_000);

  it('never deadlocks when commands read the shared row and commit to one stream in opposite program order', async () => {
    const before = await deadlocks();
    for (let wave = 0; wave < 10; wave += 1) {
      const meet = barrier(2);
      // One command reads the row, then waits for the other; the other waits first and reads after.
      const results = await Promise.allSettled([
        saveItem(`order-read-first-${wave}`, { after: meet }),
        saveItem(`order-read-last-${wave}`, { before: meet }),
      ]);
      expect(results.map((result) => result.status), `wave ${wave}`).toEqual(['fulfilled', 'fulfilled']);
    }
    expect(await deadlocks()).toBe(before);
  }, 60_000);

  it('makes a writer of the related row wait for active readers and admits new readers only after it commits', async () => {
    const readerHolding = deferred();
    const releaseReader = deferred();
    const order: string[] = [];
    const firstReader = saveItem('writer-first-reader', {
      after: async () => { readerHolding.resolve(); await releaseReader.promise; },
    }).then((level) => { order.push('first-reader'); return level; });
    await readerHolding.promise;

    let writerLocked = false;
    const writer = changePolicy('two', () => { writerLocked = true; }).then(() => { order.push('writer'); });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(writerLocked).toBe(false);

    // A reader that arrives while the writer waits queues behind the writer.
    const lateReader = saveItem('writer-late-reader').then((level) => { order.push('late-reader'); return level; });
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(order).toEqual([]);

    releaseReader.resolve();
    const [firstLevel, , lateLevel] = await Promise.all([firstReader, writer, lateReader]);
    expect(firstLevel).toBe('one');
    expect(lateLevel).toBe('two');
    expect(order).toEqual(['first-reader', 'writer', 'late-reader']);
  }, 30_000);
});
