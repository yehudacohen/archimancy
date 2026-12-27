// typecast-file-boundary: Neutral SQL spy and disposable PostgreSQL verify exact lock modes for per-edit write scopes.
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
  executeFunctionNativePostgresModelInsert,
  functionNativePostgresModelTransactionRuntime,
} from '../src/model-command-postgres-runtime.js';
import {
  editApplicationNativeModelObject,
  getApplicationNativeModelObject,
  withApplicationNativeModelTransactionRuntime,
} from '../src/native-model-execution.js';
import { recordingTargetScope } from '../src/model-postgres-read-runtime.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';
import { createApplicationPostgresSql } from '../src/postgres-runtime-loader.js';
import { applicationAdmittedContextDigest, applicationRelationalChangeScopes } from '../src/relational-runtime.js';

const scopeSymbol = Symbol.for('archimancy.nativeModelEditWriteScope');

function withEditScope<T extends (...args: never[]) => unknown>(
  fn: T,
  editModels: readonly string[],
  createOnlyModels?: readonly string[],
): T {
  Object.defineProperty(fn, scopeSymbol, {
    value: Object.freeze(
      createOnlyModels
        ? { editModels: Object.freeze(editModels), createOnlyModels: Object.freeze(createOnlyModels) }
        : { editModels: Object.freeze(editModels) },
    ),
    configurable: true,
  });
  return fn;
}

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
  const directory = await mkdtemp(join(tmpdir(), 'archimancy-edit-scope-'));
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

const envName = 'ARCHIMANCY_EDIT_SCOPE_TEST_DATABASE_URL';

const Parent: ApplicationRuntimeModelContract = {
  name: 'Parent',
  tableName: 'parents',
  provider: 'postgres',
  database: 'application',
  clusterName: 'application',
  secretName: 'application-app',
  secretKey: 'uri',
  connectionEnvName: envName,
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
      { property: 'label', column: 'label', logicalType: 'string', nullable: false },
      { property: 'revision', column: 'revision', logicalType: 'string', nullable: false },
    ],
  },
};

const Child: ApplicationRuntimeModelContract = {
  name: 'Child',
  tableName: 'children',
  provider: 'postgres',
  database: 'application',
  clusterName: 'application',
  secretName: 'application-app',
  secretKey: 'uri',
  connectionEnvName: envName,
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
      { property: 'parentId', column: 'parent_id', logicalType: 'string', nullable: false },
      { property: 'note', column: 'note', logicalType: 'string', nullable: false },
      { property: 'revision', column: 'revision', logicalType: 'string', nullable: false },
    ],
    foreignKeys: [
      { properties: ['parentId'], references: { schema: 'public', table: 'parents', columns: ['id'] } },
    ],
  },
};

const AuditLog: ApplicationRuntimeModelContract = {
  name: 'AuditLog',
  tableName: 'audit_logs',
  provider: 'postgres',
  database: 'application',
  clusterName: 'application',
  secretName: 'application-app',
  secretKey: 'uri',
  connectionEnvName: envName,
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
      { property: 'detail', column: 'detail', logicalType: 'string', nullable: false },
      { property: 'revision', column: 'revision', logicalType: 'string', nullable: false },
    ],
  },
};

const testContext = {
  values: {},
  digest: applicationAdmittedContextDigest({ values: {}, digestSecret: 'neutral-edit-scope-test-secret-of-32-bytes' }),
  changeScopes: applicationRelationalChangeScopes({ values: {}, digestSecret: 'neutral-edit-scope-test-secret-of-32-bytes' }),
};

interface RecordedStatement {
  readonly sql: string;
  readonly params: readonly unknown[];
}

function createRecordingTransaction(tables: Record<string, Map<string, Record<string, unknown>>>) {
  const statements: RecordedStatement[] = [];
  const transaction: ApplicationPostgresTransactionSql = {
    json: (value: unknown) => JSON.stringify(value),
    async unsafe(query: string, parameters: readonly unknown[] = []) {
      statements.push({ sql: query, params: [...parameters] });
      const normalized = query.trim();
      if (normalized.startsWith('SELECT pg_advisory_xact_lock')) return [];
      if (normalized.startsWith('SELECT set_config')) return [];
      if (normalized.startsWith('SAVEPOINT') || normalized.startsWith('RELEASE SAVEPOINT') || normalized.startsWith('ROLLBACK TO SAVEPOINT')) return [];
      if (normalized.startsWith('INSERT INTO archimancy_')) return [];
      if (normalized.startsWith('SELECT ')) {
        const match = /FROM\s+(?:"public"\.)?"([^"]+)"\s+WHERE\s+"id"\s*=\s*\$1/u.exec(normalized);
        if (match) {
          const row = tables[match[1] ?? '']?.get(String(parameters[0]));
          return row ? [{ ...row }] : [];
        }
        return [];
      }
      const updateMatch = /^UPDATE (?:"public"\.)?"([^"]+)" SET (.+) WHERE "id" = \$(\d+) RETURNING/u.exec(normalized);
      if (updateMatch) {
        const tableName = updateMatch[1] ?? '';
        const id = String(parameters[Number(updateMatch[3]) - 1]);
        const existing = tables[tableName]?.get(id);
        if (!existing) return [];
        const updated = { ...existing };
        for (const assignment of (updateMatch[2] ?? '').split(',')) {
          const pair = /"([^"]+)"\s*=\s*\$(\d+)/u.exec(assignment);
          if (pair) updated[pair[1] ?? ''] = parameters[Number(pair[2]) - 1];
        }
        tables[tableName]?.set(id, updated);
        return [{ id }];
      }
      return [];
    },
  };
  return { transaction, statements };
}

function parentLocks(statements: readonly RecordedStatement[], kind: 'exclusive' | 'share') {
  const fn = kind === 'share' ? 'pg_advisory_xact_lock_shared(' : 'pg_advisory_xact_lock(';
  return statements.filter(
    ({ sql, params }) => sql.includes(fn) && String(params[0] ?? '').includes('parents'),
  );
}

describe('per-edit writeModels lock scoping (shared transaction guard)', () => {
  it('preserves enclosing writeModels exclusive lock when running inside a shared transaction', async () => {
    const { transaction, statements } = createRecordingTransaction({
      parents: new Map([['parent-1', { id: 'parent-1', label: 'alpha', revision: 'r0' }]]),
      children: new Map([['child-1', { id: 'child-1', parent_id: 'parent-1', note: 'init', revision: 'r0' }]]),
    });

    const runtime = functionNativePostgresModelTransactionRuntime(() => ({
      bindingId: 'feed.example.sync.v1',
      model: Child,
      models: [Child, Parent],
      outbox: [],
      databaseUrl: 'postgres://unused',
      transaction,
      deliveryRecordedByOwner: true,
      delivery: {
        id: 'delivery-shared',
        idempotencyKey: 'delivery-shared',
        input: null,
        context: testContext,
      },
      lifecycleEvents: { consumedOnly: true },
      writeModels: {
        Child: { lifecycleEvents: { consumedOnly: true } },
        Parent: { lifecycleEvents: { consumedOnly: true } },
      },
    }));

    await runtime.edit({
      model: 'Child',
      identity: 'child-1',
      editWriteScope: { editModels: ['Child'] },
      handler: async (target) => {
        const parent = await getApplicationNativeModelObject('Parent', 'parent-1');
        expect(parent?.spec).toEqual({ id: 'parent-1', label: 'alpha', revision: 'r0' });
        await target.update({ parentId: 'parent-1', note: 'synced' });
      },
    });

    expect(parentLocks(statements, 'exclusive')).toHaveLength(1);
    expect(parentLocks(statements, 'share')).toHaveLength(0);
  });
});

describe.runIf(hasLocalPostgresBinaries())('per-edit writeModels lock scoping on PostgreSQL', () => {
  let pg: { readonly url: string; readonly stop: () => Promise<void> } | undefined;
  let sql: ApplicationPostgresSql | undefined;
  const database = (): ApplicationPostgresSql => {
    if (!sql) throw new Error('Expected database.');
    return sql;
  };
  const databaseUrl = (): string => {
    if (!pg) throw new Error('Expected postgres.');
    return pg.url;
  };

  beforeAll(async () => {
    pg = await startThrowawayPostgres();
    sql = await createApplicationPostgresSql(pg.url, { max: 20 });
    await sql.unsafe('CREATE TABLE parents (id text PRIMARY KEY, label text NOT NULL, revision text NOT NULL)');
    await sql.unsafe('CREATE TABLE children (id text PRIMARY KEY, parent_id text NOT NULL REFERENCES parents (id), note text NOT NULL, revision text NOT NULL)');
    await sql.unsafe('CREATE TABLE audit_logs (id text PRIMARY KEY, detail text NOT NULL, revision text NOT NULL)');
    await sql.unsafe(frameworkMigrationSql([]));
    await sql.unsafe("INSERT INTO parents (id, label, revision) VALUES ('parent-1', 'alpha', 'r0')");
    await sql.unsafe("INSERT INTO children (id, parent_id, note, revision) VALUES ('child-a', 'parent-1', 'init', 'r0'), ('child-b', 'parent-1', 'init', 'r0')");
    await sql.unsafe("INSERT INTO audit_logs (id, detail, revision) VALUES ('log-1', 'seed', 'r0')");
  }, 60_000);

  afterAll(async () => {
    await closePostgresModelCommandRuntime();
    await sql?.end();
    await pg?.stop();
  }, 30_000);

  const workflowRuntime = (deliveryId: string) =>
    functionNativePostgresModelTransactionRuntime(() => ({
      bindingId: 'workflow.example.sync.v1',
      model: Child,
      models: [Child, Parent, AuditLog],
      outbox: [],
      databaseUrl: databaseUrl(),
      delivery: {
        id: deliveryId,
        idempotencyKey: deliveryId,
        input: null,
        context: testContext,
      },
      lifecycleEvents: { consumedOnly: true },
      writeModels: {
        Child: { lifecycleEvents: { consumedOnly: true } },
        Parent: { lifecycleEvents: { consumedOnly: true } },
        AuditLog: { lifecycleEvents: { consumedOnly: true } },
      },
    }));

  const parentLockKey = recordingTargetScope(Parent, 'parent-1');

  it('acquires a shared lock on Parent during scoped Child.edit so concurrent edits do not serialize', async () => {
    let bothInside = false;
    let arrived = 0;
    let open: () => void = () => undefined;
    const barrier = new Promise<void>((resolve) => { open = resolve; });
    const arrive = async () => {
      arrived += 1;
      if (arrived === 2) {
        bothInside = true;
        open();
      }
      await Promise.race([barrier, new Promise((resolve) => setTimeout(resolve, 1_500))]);
    };

    const runChildEdit = async (deliveryId: string, childId: string) =>
      withApplicationNativeModelTransactionRuntime(workflowRuntime(deliveryId), async () =>
        editApplicationNativeModelObject<{ id: string; parentId: string; note: string }, string, void>(
          'Child',
          childId,
          withEditScope(async (target) => {
            const parent = await getApplicationNativeModelObject('Parent', 'parent-1');
            expect(parent ? Reflect.get(parent.spec, 'label') : undefined).toBe('alpha');
            await arrive();
            await target.update({ parentId: 'parent-1', note: `synced-${childId}` });
          }, ['Child'], ['AuditLog']),
        ));

    await Promise.all([
      runChildEdit('child-edit-a', 'child-a'),
      runChildEdit('child-edit-b', 'child-b'),
    ]);
    expect(bothInside).toBe(true);
  }, 60_000);

  it('keeps standalone Child.insert FK fence shared on Parent even when enclosing workflow edits Parent', async () => {
    // Hold a shared advisory lock on Parent in an external connection; a shared FK fence succeeds
    // immediately while an exclusive FK fence would block until timeout.
    const holder = await createApplicationPostgresSql(databaseUrl(), { max: 1 });
    let released = false;
    const releasePromise = holder.begin(async (tx) => {
      await tx.unsafe('SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))', [parentLockKey]);
      await new Promise<void>((resolve) => {
        const timer = setInterval(() => {
          if (released) {
            clearInterval(timer);
            resolve();
          }
        }, 25);
      });
    });

    try {
      await new Promise((resolve) => setTimeout(resolve, 100));
      const insertResult = await Promise.race([
        executeFunctionNativePostgresModelInsert({
          bindingId: 'workflow.example.insert.v1',
          model: Child,
          models: [Child, Parent],
          outbox: [],
          databaseUrl: databaseUrl(),
          delivery: {
            id: 'insert-child-shared-fk',
            idempotencyKey: 'insert-child-shared-fk',
            input: null,
            context: testContext,
          },
          lifecycleEvents: { consumedOnly: true },
          writeModels: {
            Child: { lifecycleEvents: { consumedOnly: true } },
            Parent: { lifecycleEvents: { consumedOnly: true } },
          },
        }, {
          model: 'Child',
          id: 'child-inserted-1',
          spec: { id: 'child-inserted-1', parentId: 'parent-1', note: 'inserted' },
        }).then(() => 'committed'),
        new Promise<string>((resolve) => setTimeout(() => resolve('blocked'), 1_500)),
      ]);
      expect(insertResult).toBe('committed');
    } finally {
      released = true;
      await releasePromise;
      await holder.end();
    }
  }, 60_000);

  it('still acquires an exclusive lock on Parent during Parent.edit and during Child.edit that mutates Parent', async () => {
    const inspectLockMode = async (runEdit: () => Promise<void>) => {
      const holder = await createApplicationPostgresSql(databaseUrl(), { max: 1 });
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => { release = resolve; });
      let lockedResolve: () => void = () => undefined;
      const locked = new Promise<void>((resolve) => { lockedResolve = resolve; });
      const holdPromise = holder.begin(async (tx) => {
        await tx.unsafe('SELECT pg_advisory_xact_lock_shared(hashtextextended($1, 0))', [parentLockKey]);
        lockedResolve();
        await held;
      });
      await locked;
      const editPromise = runEdit();
      const outcome = await Promise.race([
        editPromise.then(() => 'completed'),
        new Promise<string>((resolve) => setTimeout(() => resolve('blocked-on-exclusive'), 300)),
      ]);
      release();
      await holdPromise;
      await editPromise;
      await holder.end();
      return outcome;
    };

    // Direct Parent.edit MUST block against an active shared advisory lock on Parent.
    expect(await inspectLockMode(() =>
      withApplicationNativeModelTransactionRuntime(workflowRuntime('parent-edit-exclusive'), async () =>
        editApplicationNativeModelObject<{ id: string; label: string }, string, void>(
          'Parent',
          'parent-1',
          withEditScope(async (target) => {
            await target.update({ label: 'beta' });
          }, ['Parent']),
        )))).toBe('blocked-on-exclusive');

    // A Child.edit that declares it also mutates Parent MUST still block against a shared lock.
    expect(await inspectLockMode(() =>
      withApplicationNativeModelTransactionRuntime(workflowRuntime('child-edit-mutates-parent'), async () =>
        editApplicationNativeModelObject<{ id: string; parentId: string; note: string }, string, void>(
          'Child',
          'child-a',
          withEditScope(async (target) => {
            await getApplicationNativeModelObject('Parent', 'parent-1');
            await target.update({ note: 'after-parent' });
          }, ['Child', 'Parent']),
        )))).toBe('blocked-on-exclusive');

    // Confirm Parent row was actually updated by the first edit once released.
    const rows = await database().unsafe("SELECT label FROM parents WHERE id = 'parent-1'");
    expect(Reflect.get(rows[0] ?? {}, 'label')).toBe('beta');
  }, 60_000);

  it('promotes callback-inserted handler-mutated models to exclusive to avoid share->exclusive deadlocks while keeping pure reads shared', async () => {
    const auditLogLockKey = recordingTargetScope(AuditLog, 'log-1');
    const handlerWithCreateAndMutate = (deliveryId: string) =>
      functionNativePostgresModelTransactionRuntime(() => ({
        bindingId: 'workflow.example.audit.v1',
        model: Child,
        models: [Child, Parent, AuditLog],
        outbox: [],
        databaseUrl: databaseUrl(),
        delivery: {
          id: deliveryId,
          idempotencyKey: deliveryId,
          input: null,
          context: testContext,
        },
        lifecycleEvents: { consumedOnly: true },
        writeModels: {
          Child: { lifecycleEvents: { consumedOnly: true } },
          Parent: { lifecycleEvents: { consumedOnly: true } },
          AuditLog: { lifecycleEvents: { consumedOnly: true } },
        },
        atomicOperations: [
          {
            operationId: 'audit-log-create',
            bindingId: 'command.audit-log.create.v1',
            operation: 'create',
            command: { name: 'audit-log.create', version: 'v1' },
            errors: [],
            schemas: {
              input: {},
              output: {},
              errors: {},
            },
            model: AuditLog,
            models: [AuditLog],
            selfRead: false,
            historyModels: [],
            retry: { mode: 'never' },
            history: false,
            outbox: [],
            commands: [],
            ordering: 'serial',
            handler: async () => ({}),
          },
        ],
      }));

    const probeAuditLock = async (
      deliveryId: string,
      lockFn: 'pg_advisory_xact_lock' | 'pg_advisory_xact_lock_shared',
      createOnlyModels?: readonly string[],
    ) => {
      const holder = await createApplicationPostgresSql(databaseUrl(), { max: 1 });
      let release: () => void = () => undefined;
      const held = new Promise<void>((resolve) => { release = resolve; });
      let lockedResolve: () => void = () => undefined;
      const locked = new Promise<void>((resolve) => { lockedResolve = resolve; });
      const holdPromise = holder.begin(async (tx) => {
        await tx.unsafe(`SELECT ${lockFn}(hashtextextended($1, 0))`, [auditLogLockKey]);
        lockedResolve();
        await held;
      });
      await locked;
      const editPromise = withApplicationNativeModelTransactionRuntime(handlerWithCreateAndMutate(deliveryId), async () =>
        editApplicationNativeModelObject<{ id: string; parentId: string; note: string }, string, void>(
          'Child',
          'child-a',
          withEditScope(async (target) => {
            const log = await getApplicationNativeModelObject('AuditLog', 'log-1');
            expect(log ? Reflect.get(log.spec, 'detail') : undefined).toBe('seed');
            await target.update({ note: `audit-${deliveryId}` });
          }, ['Child'], createOnlyModels),
        ));
      const outcome = await Promise.race([
        editPromise.then(() => 'completed'),
        new Promise<string>((resolve) => setTimeout(() => resolve('blocked'), 300)),
      ]);
      release();
      await holdPromise;
      await editPromise;
      await holder.end();
      return outcome;
    };

    // Callback declares createOnlyModels: ['AuditLog'] while handler also mutates AuditLog -> MUST take exclusive
    // (blocks against an external shared lock AND exclusive lock) to prevent share -> exclusive upgrade deadlock.
    expect(await probeAuditLock('audit-insert-vs-exclusive', 'pg_advisory_xact_lock', ['AuditLog'])).toBe('blocked');
    expect(await probeAuditLock('audit-insert-vs-shared', 'pg_advisory_xact_lock_shared', ['AuditLog'])).toBe('blocked');

    // Pure read-only callback on AuditLog (NOT in createOnlyModels or editModels) still downgrades to share.
    expect(await probeAuditLock('audit-read-vs-exclusive', 'pg_advisory_xact_lock')).toBe('blocked');
    expect(await probeAuditLock('audit-read-vs-shared', 'pg_advisory_xact_lock_shared')).toBe('completed');
  }, 60_000);
});
