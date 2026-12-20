import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { frameworkMigrationSql } from '../../compiler/src/application-migrations/script.js';
import type { ApplicationRuntimeModelContract } from '../src/application-models.js';
import {
  closePostgresModelCommandRuntime,
  executePostgresModelCommand,
} from '../src/model-command-postgres-runtime.js';
import type { ApplicationPostgresSql } from '../src/postgres-runtime-contract.js';
import { createApplicationPostgresSql } from '../src/postgres-runtime-loader.js';
import { applicationRelationalChangeScopes } from '../src/relational-runtime.js';

// A command that creates a child row checks the child's foreign key, which locks the
// referenced parent row (FOR KEY SHARE). When the parent's model is a declared participant,
// the kernel must take the parent's shared fence before that write, so the documented lock
// order (fence, then row) holds against a writer of the parent (fence, then FOR UPDATE).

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
  const directory = await mkdtemp(join(tmpdir(), 'archimancy-fk-parent-fence-'));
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


const model = (name: string, tableName: string, columns: readonly { readonly property: string; readonly column: string }[], foreignKeys?: NonNullable<ApplicationRuntimeModelContract['nativeRelational']>['foreignKeys']): ApplicationRuntimeModelContract => ({
  name,
  tableName,
  provider: 'postgres',
  database: 'application',
  clusterName: 'application',
  secretName: 'application-app',
  secretKey: 'uri',
  connectionEnvName: 'ARCHIMANCY_FK_PARENT_FENCE_TEST_DATABASE_URL',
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
      ...columns.map(({ property, column }) => ({ property, column, logicalType: 'string', nullable: false })),
      { property: 'revision', column: 'revision', logicalType: 'string', nullable: false },
    ],
    ...(foreignKeys ? { foreignKeys } : {}),
  },
});
const parentModel = model('NeutralParent', 'neutral_parents', [{ property: 'level', column: 'level' }]);
const childModel = model('NeutralChild', 'neutral_children', [{ property: 'parentId', column: 'parent_id' }], [
  { properties: ['parentId'], references: { schema: 'public', table: 'neutral_parents', columns: ['id'] } },
]);

const changeScopes = applicationRelationalChangeScopes({ values: {}, digestSecret: 'neutral-fk-parent-fence-digest-secret' });

function deferred(): { readonly promise: Promise<void>; readonly resolve: () => void } {
  let resolve: () => void = () => undefined;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

type ParentReader = { get(ref: { readonly id: string }): Promise<{ readonly spec: { readonly level: string } } | undefined> };

describe.runIf(hasLocalPostgresBinaries())('foreign-key parents of command writes on PostgreSQL', () => {
  let pg: { readonly url: string; readonly stop: () => Promise<void> } | undefined;
  let sql: ApplicationPostgresSql | undefined;
  const database = (): ApplicationPostgresSql => {
    if (!sql) throw new Error('Expected database.');
    return sql;
  };

  /**
   * Creates one child of the shared parent. With `beforeRead`, it then (like a beforeCommit check)
   * reads the parent it references, declared as a transaction model; without it, the parent is
   * only referenced by the child's foreign key.
   */
  const createChild = (id: string, beforeRead?: () => Promise<void>, parentId = 'shared') => database().begin((transaction) =>
    executePostgresModelCommand<Record<string, unknown>, object, object, object>({
      bindingId: 'NeutralChild.create',
      command: { name: 'models.NeutralChild.create', version: 'v1' },
      model: childModel,
      models: beforeRead ? [childModel, parentModel] : [childModel],
      operation: 'create',
      history: false,
      outbox: [],
      commands: [],
      ordering: 'serial',
      missing: 'initialize',
      initialize: () => ({ id, parentId, revision: 'initial' }),
      retry: { mode: 'never' },
      message: {
        id: `${id}-message`, input: { id }, targetKey: id, idempotencyKey: `${id}-message`,
        recordedAt: '2026-12-11T14:00:00.000Z', context: { values: {}, digest: 'a'.repeat(64), changeScopes },
      },
      transaction,
      async handler(_target, _input, context) {
        if (!beforeRead) return {};
        await beforeRead();
        // typecast: the fixture reads its participant through the untyped models map; ParentReader is the declared participant shape.
        const parent = await (context.models as Readonly<Record<string, ParentReader>>).NeutralParent?.get({ id: parentId });
        if (!parent) throw new Error('Expected the shared parent row.');
        return {};
      },
    }));

  /** Changes the parent row itself: its fence exclusively, then its row lock; `hold` keeps the edit open. */
  const changeParent = (level: string, hold?: () => Promise<void>) => database().begin((transaction) =>
    executePostgresModelCommand<Record<string, unknown>, object, object, object>({
      bindingId: 'NeutralParent.change',
      command: { name: 'models.NeutralParent.change', version: 'v1' },
      model: parentModel,
      models: [parentModel],
      history: false,
      outbox: [],
      commands: [],
      ordering: 'serial',
      retry: { mode: 'never' },
      message: {
        id: `parent-${level}`, input: { level }, targetKey: 'shared', idempotencyKey: `parent-${level}`,
        recordedAt: '2026-12-11T14:00:00.000Z', context: { values: {}, digest: 'a'.repeat(64), changeScopes },
      },
      transaction,
      async handler(target) {
        await hold?.();
        target.patch({ spec: { id: 'shared', level } });
        return {};
      },
    }));

  /** Deletes one parent row: its fence exclusively, then FOR UPDATE, which a child's key-share check conflicts with. */
  const deleteParent = (parentId: string) => database().begin((transaction) =>
    executePostgresModelCommand<Record<string, unknown>, object, object, object>({
      bindingId: 'NeutralParent.delete',
      command: { name: 'models.NeutralParent.delete', version: 'v1' },
      model: parentModel,
      models: [parentModel],
      operation: 'delete',
      history: false,
      outbox: [],
      commands: [],
      ordering: 'serial',
      retry: { mode: 'never' },
      message: {
        id: `delete-${parentId}`, input: {}, targetKey: parentId, idempotencyKey: `delete-${parentId}`,
        recordedAt: '2026-12-11T14:00:00.000Z', context: { values: {}, digest: 'a'.repeat(64), changeScopes },
      },
      transaction,
      async handler(target) {
        // typecast: the neutral fixture's untyped target exposes the runtime delete of the locked row.
        await (target as unknown as { delete(): Promise<void> }).delete();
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
    sql = await createApplicationPostgresSql(pg.url, { max: 20 });
    await sql.unsafe('CREATE TABLE neutral_parents (id text PRIMARY KEY, level text NOT NULL, revision text NOT NULL)');
    await sql.unsafe('CREATE TABLE neutral_children (id text PRIMARY KEY, parent_id text NOT NULL REFERENCES neutral_parents (id), revision text NOT NULL)');
    await sql.unsafe(frameworkMigrationSql([]));
    await sql.unsafe("INSERT INTO neutral_parents (id, level, revision) VALUES ('shared', 'one', 'r1')");
  }, 60_000);

  afterAll(async () => {
    await closePostgresModelCommandRuntime();
    await sql?.end();
    await pg?.stop();
  }, 30_000);

  it('orders a child insert that reads its parent before a delete of that parent instead of deadlocking', async () => {
    const before = await deadlocks();
    for (let wave = 0; wave < 3; wave += 1) {
      const parentId = `removable-${wave}`;
      await database().unsafe('INSERT INTO neutral_parents (id, level, revision) VALUES ($1, $2, $3)', [parentId, 'one', 'r1']);
      const childInserted = deferred();
      const releaseRead = deferred();
      const child = createChild(`child-of-${parentId}`, async () => { childInserted.resolve(); await releaseRead.promise; }, parentId);
      await childInserted.promise;
      const removal = deleteParent(parentId);
      await new Promise((resolve) => setTimeout(resolve, 200));
      releaseRead.resolve();
      const [childResult, removalResult] = await Promise.allSettled([child, removal]);
      expect(childResult.status === 'rejected' ? String(childResult.reason) : 'fulfilled', `wave ${wave}`).toBe('fulfilled');
      // The delete runs after the child commits, so the database refuses it: the child references the parent.
      expect(removalResult.status === 'rejected' ? String(removalResult.reason) : 'fulfilled', `wave ${wave}`).toMatch(/foreign key/u);
    }
    expect(await deadlocks()).toBe(before);
  }, 60_000);

  it('never deadlocks a child insert that reads its parent against a writer of that parent', async () => {
    const before = await deadlocks();
    for (let wave = 0; wave < 3; wave += 1) {
      const childInserted = deferred();
      const releaseRead = deferred();
      // The child's row (and its foreign-key check) is written before the handler runs.
      const child = createChild(`child-${wave}`, async () => { childInserted.resolve(); await releaseRead.promise; });
      await childInserted.promise;
      // The parent writer starts while the child transaction is open, then the child reads the parent.
      const writer = changeParent(`level-${wave}`);
      await new Promise((resolve) => setTimeout(resolve, 200));
      releaseRead.resolve();
      const results = await Promise.allSettled([child, writer]);
      expect(results.map((result) => result.status === 'rejected' ? String(result.reason) : 'fulfilled'), `wave ${wave}`)
        .toEqual(['fulfilled', 'fulfilled']);
    }
    expect(await deadlocks()).toBe(before);
  }, 60_000);

  it('lets a child insert check its foreign key while an edit that keeps the parent key is open', async () => {
    const editing = deferred();
    const finishEdit = deferred();
    const edit = changeParent('edit-open', async () => { editing.resolve(); await finishEdit.promise; });
    await editing.promise;
    try {
      // The edit holds the parent row. Its key does not change, so the child's key-share check need not wait.
      const outcome = await Promise.race([
        createChild('child-during-edit').then(() => 'inserted'),
        new Promise<string>((resolve) => setTimeout(() => resolve('waited-for-the-parent-edit'), 1_500)),
      ]);
      expect(outcome).toBe('inserted');
    } finally {
      finishEdit.resolve();
    }
    await edit;
    const rows = await database().unsafe("SELECT parent_id FROM neutral_children WHERE id = 'child-during-edit'");
    expect(rows.length).toBe(1);
  }, 30_000);
});
