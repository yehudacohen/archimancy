import { spawn, spawnSync } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { frameworkMigrationSql } from '../../compiler/src/application-migrations/script.js';
import type { ApplicationModelCommandParticipantClient, ApplicationRuntimeModelContract } from '../src/application-models.js';
import {
  closePostgresModelCommandRuntime,
  executePostgresModelCommand,
} from '../src/model-command-postgres-runtime.js';
import { editApplicationNativeModelObject, requireApplicationNativeModelObject } from '../src/native-model-execution.js';
import type { ApplicationPostgresSql } from '../src/postgres-runtime-contract.js';
import { createApplicationPostgresSql } from '../src/postgres-runtime-loader.js';
import { applicationRelationalChangeScopes } from '../src/relational-runtime.js';

// Concurrent commands read one shared related row and then edit it in the same transaction.
// A shared read followed by an exclusive edit of the same row is an upgrade: two
// transactions holding the read both wait for the other's to end, a deadlock. A read
// for edit (the Model.edit target, or get(ref, { forEdit: true })) takes the row
// exclusively up front, so such commands take turns; an upgrade is refused every time.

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
  const directory = await mkdtemp(join(tmpdir(), 'archimancy-fence-upgrade-'));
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
  connectionEnvName: 'ARCHIMANCY_FENCE_UPGRADE_TEST_DATABASE_URL',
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
const ownerModel = model('NeutralOwner', 'neutral_owners', [{ property: 'note', column: 'note' }]);
const sharedModel = model('NeutralShared', 'neutral_shared', [{ property: 'level', column: 'level' }]);
const childModel = model('NeutralLine', 'neutral_lines', [{ property: 'sharedId', column: 'shared_id' }], [
  { properties: ['sharedId'], references: { schema: 'public', table: 'neutral_shared', columns: ['id'] } },
]);

const changeScopes = applicationRelationalChangeScopes({ values: {}, digestSecret: 'neutral-fence-upgrade-digest-secret' });

/** Lets two transactions meet after their reads, or moves on when the other is waiting for its turn. */
function meeting(parties: number, patienceMs = 300): () => Promise<void> {
  let arrived = 0;
  let open: () => void = () => undefined;
  const opened = new Promise<void>((resolve) => { open = resolve; });
  return async () => {
    arrived += 1;
    if (arrived >= parties) open();
    await Promise.race([opened, new Promise((resolve) => setTimeout(resolve, patienceMs))]);
  };
}

type Participants = Readonly<Record<string, ApplicationModelCommandParticipantClient>>;

describe.runIf(hasLocalPostgresBinaries())('reads followed by edits of the same row on PostgreSQL', () => {
  let pg: { readonly url: string; readonly stop: () => Promise<void> } | undefined;
  let sql: ApplicationPostgresSql | undefined;
  const database = (): ApplicationPostgresSql => {
    if (!sql) throw new Error('Expected database.');
    return sql;
  };

  /**
   * One command on its own owner row whose handler works on the shared row. `editModels` is what a compiled
   * program declares it may write; without it the command's intent to edit is not known before it edits.
   */
  const command = (id: string, work: (models: Participants) => Promise<void>, editModels?: readonly string[]) => database().begin((transaction) =>
    executePostgresModelCommand<Record<string, unknown>, object, object, object>({
      bindingId: 'NeutralOwner.work',
      command: { name: 'models.NeutralOwner.work', version: 'v1' },
      model: ownerModel,
      models: [ownerModel, sharedModel, childModel],
      ...(editModels ? { editModels } : {}),
      operation: 'create',
      history: false,
      outbox: [],
      commands: [],
      ordering: 'serial',
      missing: 'initialize',
      initialize: () => ({ id, note: 'created', revision: 'initial' }),
      retry: { mode: 'never' },
      message: {
        id: `${id}-message`, input: { id }, targetKey: id, idempotencyKey: `${id}-message`,
        recordedAt: '2026-12-11T14:00:00.000Z', context: { values: {}, digest: 'a'.repeat(64), changeScopes },
      },
      transaction,
      async handler(_target, _input, context) {
        await work(context.models);
        return {};
      },
    }));

  /** Model.edit of the shared row inside the command transaction. */
  const editShared = (level: string, meet?: () => Promise<void>) => editApplicationNativeModelObject<{ level: string }, string, void>(
    'NeutralShared', 'shared', async (target) => {
      await meet?.();
      await target.update({ level });
    }, 'shared');

  const settle = async (runs: readonly Promise<unknown>[]) =>
    (await Promise.allSettled(runs)).map((result) => result.status === 'rejected' ? String(result.reason) : 'committed');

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
    await sql.unsafe('CREATE TABLE neutral_owners (id text PRIMARY KEY, note text NOT NULL, revision text NOT NULL)');
    await sql.unsafe('CREATE TABLE neutral_shared (id text PRIMARY KEY, level text NOT NULL, revision text NOT NULL)');
    await sql.unsafe('CREATE TABLE neutral_lines (id text PRIMARY KEY, shared_id text NOT NULL REFERENCES neutral_shared (id), revision text NOT NULL)');
    await sql.unsafe(frameworkMigrationSql([]));
    await sql.unsafe("INSERT INTO neutral_shared (id, level, revision) VALUES ('shared', 'zero', 'r0')");
  }, 60_000);

  afterAll(async () => {
    await closePostgresModelCommandRuntime();
    await sql?.end();
    await pg?.stop();
  }, 30_000);

  it('commits concurrent commands that each Model.edit the same row, without a deadlock', async () => {
    const before = await deadlocks();
    for (let wave = 0; wave < 3; wave += 1) {
      const meet = meeting(2);
      expect(await settle([
        command(`edit-a-${wave}`, () => editShared(`a-${wave}`, meet)),
        command(`edit-b-${wave}`, () => editShared(`b-${wave}`, meet)),
      ]), `wave ${wave}`).toEqual(['committed', 'committed']);
    }
    expect(await deadlocks()).toBe(before);
  }, 60_000);

  it('commits concurrent commands that each read the row for edit and then patch it, without a deadlock', async () => {
    const before = await deadlocks();
    for (let wave = 0; wave < 3; wave += 1) {
      const meet = meeting(2);
      const readThenPatch = (level: string) => async (models: Participants) => {
        const current = await models.NeutralShared?.get({ id: 'shared' }, { forEdit: true });
        if (!current) throw new Error('Expected the shared row.');
        await meet();
        await models.NeutralShared?.patch({ id: 'shared' }, { spec: { level } });
      };
      expect(await settle([
        command(`patch-a-${wave}`, readThenPatch(`pa-${wave}`)),
        command(`patch-b-${wave}`, readThenPatch(`pb-${wave}`)),
      ]), `wave ${wave}`).toEqual(['committed', 'committed']);
    }
    expect(await deadlocks()).toBe(before);
  }, 60_000);

  it('commits concurrent commands that read a row and then edit it when the program declares it writes that model', async () => {
    const before = await deadlocks();
    for (let wave = 0; wave < 3; wave += 1) {
      const meet = meeting(2);
      const readThenEdit = (level: string) => async () => {
        await requireApplicationNativeModelObject('NeutralShared', 'shared');
        await meet();
        await editShared(level);
      };
      expect(await settle([
        command(`declared-a-${wave}`, readThenEdit(`da-${wave}`), ['NeutralOwner', 'NeutralShared']),
        command(`declared-b-${wave}`, readThenEdit(`db-${wave}`), ['NeutralOwner', 'NeutralShared']),
      ]), `wave ${wave}`).toEqual(['committed', 'committed']);
      const meetLines = meeting(2);
      // A line references the shared row, and the same transaction then edits it.
      const lineThenEdit = (id: string) => async (models: Participants) => {
        await models.NeutralLine?.create({ id, spec: { id, sharedId: 'shared' } });
        await meetLines();
        await editShared(id);
      };
      expect(await settle([
        command(`declared-line-a-${wave}`, lineThenEdit(`line-da-${wave}`), ['NeutralOwner', 'NeutralShared', 'NeutralLine']),
        command(`declared-line-b-${wave}`, lineThenEdit(`line-db-${wave}`), ['NeutralOwner', 'NeutralShared', 'NeutralLine']),
      ]), `wave ${wave}`).toEqual(['committed', 'committed']);
    }
    expect(await deadlocks()).toBe(before);
  }, 60_000);

  it('refuses a shared read followed by an edit of the same row every time, naming both, instead of deadlocking', async () => {
    const before = await deadlocks();
    const refusal = /archimancy-command-fence-upgrade: NeutralShared\/shared is held shared by NeutralShared\.get earlier in this transaction, and NeutralShared\.get for edit now needs it exclusively/u;
    const readThenEdit = (level: string, meet?: () => Promise<void>) => async () => {
      await requireApplicationNativeModelObject('NeutralShared', 'shared');
      await meet?.();
      await editShared(level);
    };
    // Alone, so the author sees it on the first run rather than under load.
    await expect(command('alone', readThenEdit('alone'))).rejects.toThrow(refusal);
    const meet = meeting(2);
    const outcomes = await settle([command('read-edit-a', readThenEdit('ra', meet)), command('read-edit-b', readThenEdit('rb', meet))]);
    expect(outcomes).toHaveLength(2);
    for (const outcome of outcomes) expect(outcome).toMatch(refusal);
    expect(await deadlocks()).toBe(before);
  }, 60_000);

  it('refuses an edit of a parent after writing a row that references it, and commits the edit-first order', async () => {
    const before = await deadlocks();
    await expect(command('line-first', async (models) => {
      await models.NeutralLine?.create({ id: 'line-first', spec: { id: 'line-first', sharedId: 'shared' } });
      await editShared('after-line');
    })).rejects.toThrow(/NeutralShared\/shared is held shared by the foreign key of a NeutralLine write earlier in this transaction/u);
    const meet = meeting(2);
    // Edit the parent first; the line written after it references a row this transaction holds exclusively.
    const parentFirst = (id: string) => async (models: Participants) => {
      await editShared(id, meet);
      await models.NeutralLine?.create({ id: `line-${id}`, spec: { id: `line-${id}`, sharedId: 'shared' } });
    };
    expect(await settle([
      command('parent-first-a', parentFirst('pfa')),
      command('parent-first-b', parentFirst('pfb')),
    ])).toEqual(['committed', 'committed']);
    expect(await deadlocks()).toBe(before);
  }, 60_000);
});
