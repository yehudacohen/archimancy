// typecast-file-boundary: the PGlite adapter implements the framework's narrow PostgreSQL contract.
import { PGlite, type Transaction } from '@electric-sql/pglite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { type ApplicationModelCommandParticipantClient, type ApplicationRuntimeModelContract, applicationModelMigrationSql } from '../src/application-models.js';
import { executePostgresModelCommand, type FunctionNativePostgresNestedOperation } from '../src/model-command-postgres-runtime.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';
import { currentApplicationManagedEffects } from '../src/application-managed-effects-api.js';
import { createApplicationFunctionNativeOperationHandle } from '../src/stream-worker-runtime.js';

describe('nested registered command staged-parent visibility', () => {
  let engine: PGlite;
  let sql: ApplicationPostgresSql;
  const parent = model('StagedParent', 'staged_parent_rows');
  const journal = model('StagedJournal', 'staged_journal_rows');

  beforeEach(async () => {
    engine = new PGlite();
    await engine.exec(applicationModelMigrationSql(parent));
    await engine.exec(applicationModelMigrationSql(journal));
    await engine.query(
      'INSERT INTO staged_parent_rows (id, spec, revision) VALUES ($1, $2::jsonb, $3)',
      ['parent-1', JSON.stringify({ generation: 1, state: 'active' }), 'parent-revision-1'],
    );
    sql = postgresAdapter(engine);
  });

  afterEach(async () => {
    await engine.close();
  });

  it('lets a child policy read the exact staged parent while retaining the outer original row', async () => {
    const observed: Array<{ readonly original: number; readonly staged: number }> = [];
    const createJournal = createApplicationFunctionNativeOperationHandle<
      { readonly id: string; readonly parentId: string; readonly generation: number },
      { readonly observedGeneration: number }
    >({
      operation: {
        apiVersion: 'archimancy.operation/v1alpha1',
        kind: 'applicationOperation',
        id: 'models.StagedJournal.create.v1',
        model: journal.name,
        name: 'create',
        operation: 'create',
        transport: 'command',
      },
      command: { id: 'models.StagedJournal.create.v1' },
      key: input => input.id,
    });
    const child = journalCreateOperation(parent, journal, async (_target, input, context) => {
      const stagedParent = await context.models.StagedParent?.get({ id: String(Reflect.get(input, 'parentId')) });
      const generation = Number(Reflect.get(stagedParent?.spec ?? {}, 'generation'));
      if (generation !== Reflect.get(input, 'generation')) {
        throw new Error('journal-parent-generation-mismatch');
      }
      return { observedGeneration: generation };
    });

    const run = () => sql.begin(transaction => executePostgresModelCommand({
      bindingId: 'staged-parent-update',
      operation: 'update',
      command: { name: 'models.StagedParent.update', version: 'v1' },
      schemas: { input: {}, output: {}, errors: {}, events: {}, commands: {} },
      model: parent,
      models: [parent],
      selfRead: true,
      atomicOperations: [child],
      ordering: 'serial',
      retry: { mode: 'never' },
      history: false,
      outbox: [],
      commands: [],
      message: {
        id: 'staged-parent-command',
        input: { generation: 2 },
        targetKey: 'parent-1',
        idempotencyKey: 'staged-parent-command',
        recordedAt: '2026-10-02T14:00:00.000Z',
      },
      transaction,
      async handler(target, input, context) {
        const original = Number(Reflect.get(target.value, 'generation'));
        target.patch({ spec: { generation: Reflect.get(input, 'generation') } });
        const staged = Number(Reflect.get(target.value, 'generation'));
        const ownRead = await context.models.StagedParent?.get({ id: target.id });
        const ownOriginal = Number(Reflect.get(ownRead?.spec ?? {}, 'generation'));
        observed.push({ original, staged });
        const childResult = await createJournal({
          id: 'journal-1',
          parentId: target.id,
          generation: staged,
        });
        return { original, staged, ownOriginal, child: childResult.observedGeneration };
      },
    }));
    const result = await run();

    expect(result).toMatchObject({
      output: { original: 1, staged: 2, ownOriginal: 1, child: 2 },
      model: { spec: { generation: 2, state: 'active' } },
    });
    expect(observed).toEqual([{ original: 1, staged: 2 }]);
    await expect(engine.query('SELECT spec FROM staged_journal_rows WHERE id = $1', ['journal-1']))
      .resolves.toMatchObject({ rows: [{ spec: { parentId: 'parent-1', generation: 2 } }] });
    await expect(run()).resolves.toMatchObject({
      replayed: true,
      output: { original: 1, staged: 2, ownOriginal: 1, child: 2 },
    });
    expect(observed).toEqual([{ original: 1, staged: 2 }]);
    await expect(engine.query('SELECT count(*)::int AS count FROM staged_journal_rows'))
      .resolves.toMatchObject({ rows: [{ count: 1 }] });
  });

  it('admits a batch of nested writes as one command: one inbox and result, all or nothing, replayed whole', async () => {
    const createJournal = createApplicationFunctionNativeOperationHandle<
      { readonly id: string; readonly parentId: string; readonly generation: number },
      { readonly observedGeneration: number }
    >({
      operation: { apiVersion: 'archimancy.operation/v1alpha1', kind: 'applicationOperation',
        id: 'models.StagedJournal.create.v1', model: journal.name, name: 'create',
        operation: 'create', transport: 'command' },
      command: { id: 'models.StagedJournal.create.v1' },
      key: input => input.id,
    });
    let nestedRuns = 0;
    const child = journalCreateOperation(parent, journal, async (_target, input) => {
      nestedRuns += 1;
      if (Reflect.get(input, 'parentId') === 'parent-1' && nestedRuns === 6) throw new Error('batch-member-failed');
      return { observedGeneration: Number(Reflect.get(input, 'generation')) };
    });
    const count = async (table: string) => Number((await engine.query<{ count: number }>(
      `SELECT count(*)::int AS count FROM ${table}`)).rows[0]?.count);
    const run = (id: string, generation: number) => sql.begin(transaction => executePostgresModelCommand({
      bindingId: 'staged-parent-batch',
      operation: 'update',
      command: { name: 'models.StagedParent.update', version: 'v1' },
      schemas: { input: {}, output: {}, errors: {}, events: {}, commands: {} },
      model: parent,
      models: [parent],
      atomicOperations: [child],
      ordering: 'serial', retry: { mode: 'never' }, history: false, outbox: [], commands: [],
      message: { id, input: { generation }, targetKey: 'parent-1', idempotencyKey: id,
        recordedAt: '2026-10-02T14:00:00.000Z' },
      transaction,
      async handler(target) {
        target.patch({ spec: { generation } });
        const written: number[] = [];
        for (const index of [1, 2, 3]) {
          written.push((await createJournal({ id: `${id}-${index}`, parentId: target.id, generation }))
            .observedGeneration);
        }
        return { written };
      },
    }));

    await expect(run('batch-ok', 2)).resolves.toMatchObject({ output: { written: [2, 2, 2] } });
    expect(await count('staged_journal_rows')).toBe(3);
    expect(await count('archimancy_command_inbox')).toBe(1);
    expect(await count('archimancy_command_results')).toBe(1);
    expect(nestedRuns).toBe(3);

    await expect(run('batch-ok', 2)).resolves.toMatchObject({ replayed: true, output: { written: [2, 2, 2] } });
    expect(nestedRuns).toBe(3);

    await expect(run('batch-fail', 3)).rejects.toThrow('batch-member-failed');
    expect(nestedRuns).toBe(6);
    expect(await count('staged_journal_rows')).toBe(3);
    expect(await count('archimancy_command_inbox')).toBe(1);
    expect(await count('archimancy_command_results')).toBe(1);
    await expect(engine.query('SELECT spec FROM staged_parent_rows WHERE id = $1', ['parent-1']))
      .resolves.toMatchObject({ rows: [{ spec: { generation: 2, state: 'active' } }] });
  });

  it('runs a model command called by its own model contract inside the transaction that proved it', async () => {
    const child = journalCreateOperation(parent, journal, async (_target, input, context) => {
      const stagedParent = await context.models.StagedParent?.get({ id: String(Reflect.get(input, 'parentId')) });
      return { observedGeneration: Number(Reflect.get(stagedParent?.spec ?? {}, 'generation')) };
    });
    // The promoted model's contract, as a helper module would invoke it.
    const modelContract = {
      apiVersion: 'archimancy.operation/v1alpha1', kind: 'applicationOperation', id: 'StagedJournal.create',
      model: journal.name, name: 'create', operation: 'create', transport: 'command',
    } as const;
    const result = await sql.begin(transaction => executePostgresModelCommand({
      bindingId: 'staged-parent-update',
      operation: 'update',
      command: { name: 'models.StagedParent.update', version: 'v1' },
      schemas: { input: {}, output: {}, errors: {}, events: {}, commands: {} },
      model: parent,
      models: [parent],
      selfRead: true,
      atomicOperations: [child],
      ordering: 'serial',
      retry: { mode: 'never' },
      history: false,
      outbox: [],
      commands: [],
      message: {
        id: 'staged-parent-model-contract',
        input: { generation: 3 },
        targetKey: 'parent-1',
        idempotencyKey: 'staged-parent-model-contract',
        recordedAt: '2026-10-02T14:00:00.000Z',
      },
      transaction,
      async handler(target, input) {
        target.patch({ spec: { generation: Reflect.get(input, 'generation') } });
        const effects = currentApplicationManagedEffects();
        if (!effects?.invokeAtomic) throw new Error('expected an atomic transaction');
        return effects.invokeAtomic(modelContract, { id: 'journal-2', parentId: target.id, generation: 3 },
          () => ({ targetKey: 'journal-2' }));
      },
    }));
    expect(result).toMatchObject({ output: { observedGeneration: 3 } });
    await expect(engine.query('SELECT spec FROM staged_journal_rows WHERE id = $1', ['journal-2']))
      .resolves.toMatchObject({ rows: [{ spec: { parentId: 'parent-1', generation: 3 } }] });
  });

  it('fails closed when a nested participant tries to mutate or query a staged parent', async () => {
    for (const action of ['patch', 'query', 'findPage'] as const) {
      const child = journalCreateOperation(parent, journal, async (_target, input, context) => {
        if (action === 'patch') {
          await context.models.StagedParent?.patch(
            { id: String(Reflect.get(input, 'parentId')) },
            { spec: { generation: 99 } },
          );
        } else if (action === 'query') {
          await context.models.StagedParent?.query({ limit: 10 });
        } else {
          const client = context.models.StagedParent;
          if (!client?.findPage) throw new Error('Missing genuine staged page participant');
          await client.findPage({ limit: 10 });
        }
        return { observedGeneration: 0 };
      });
      const createJournal = createApplicationFunctionNativeOperationHandle<
        { readonly id: string; readonly parentId: string; readonly generation: number },
        { readonly observedGeneration: number }
      >({
        operation: { apiVersion: 'archimancy.operation/v1alpha1', kind: 'applicationOperation',
          id: 'models.StagedJournal.create.v1', model: journal.name, name: 'create',
          operation: 'create', transport: 'command' },
        command: { id: 'models.StagedJournal.create.v1' },
        key: input => input.id,
      });
      await expect(sql.begin(transaction => executePostgresModelCommand({
        bindingId: `staged-parent-${action}`,
        operation: 'update',
        command: { name: 'models.StagedParent.update', version: 'v1' },
        schemas: { input: {}, output: {}, errors: {}, events: {}, commands: {} },
        model: parent,
        models: [parent],
        atomicOperations: [child],
        ordering: 'serial', retry: { mode: 'never' }, history: false, outbox: [], commands: [],
        message: { id: `staged-parent-${action}`, input: { generation: 2 }, targetKey: 'parent-1',
          idempotencyKey: `staged-parent-${action}`, recordedAt: '2026-10-02T14:00:00.000Z' },
        transaction,
        async handler(target) {
          target.patch({ spec: { generation: 2 } });
          await createJournal({ id: `journal-${action}`, parentId: target.id, generation: 2 });
          return {};
        },
      }))).rejects.toThrow(action === 'patch'
        ? 'archimancy-command-staged-participant-mutation-conflict'
        : 'archimancy-command-staged-participant-query-unsupported');
    }
    await expect(engine.query('SELECT spec FROM staged_parent_rows WHERE id = $1', ['parent-1']))
      .resolves.toMatchObject({ rows: [{ spec: { generation: 1, state: 'active' } }] });
    await expect(engine.query('SELECT count(*)::int AS count FROM staged_journal_rows'))
      .resolves.toMatchObject({ rows: [{ count: 0 }] });
  });

  it('expires staged-parent visibility when an unawaited continuation outlives its command', async () => {
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let lateRead!: Promise<unknown>;
    await sql.begin(transaction => executePostgresModelCommand({
      bindingId: 'staged-parent-expiry',
      operation: 'update',
      command: { name: 'models.StagedParent.update', version: 'v1' },
      schemas: { input: {}, output: {}, errors: {}, events: {}, commands: {} },
      model: parent,
      models: [parent],
      selfRead: true,
      ordering: 'serial',
      retry: { mode: 'never' },
      history: false,
      outbox: [],
      commands: [],
      message: {
        id: 'staged-parent-expiry',
        input: { generation: 2 },
        targetKey: 'parent-1',
        idempotencyKey: 'staged-parent-expiry',
        recordedAt: '2026-10-02T14:00:00.000Z',
      },
      transaction,
      async handler(target, input, context) {
        target.patch({ spec: { generation: Reflect.get(input, 'generation') } });
        lateRead = (async () => {
          await gate;
          return context.models.StagedParent?.get({ id: target.id });
        })();
        return {};
      },
    }));
    const expired = expect(lateRead).rejects.toThrow('archimancy-command-staged-parent-expired');
    release();
    await expired;
  });

  it('rejects a participant client captured by an earlier transaction before it can read a later staged parent', async () => {
    let staleParent!: ApplicationModelCommandParticipantClient;
    await sql.begin(transaction => executePostgresModelCommand({
      bindingId: 'capture-stale-participant',
      operation: 'create',
      command: { name: 'models.StagedJournal.create', version: 'v1' },
      schemas: { input: {}, output: {}, errors: {}, events: {}, commands: {} },
      model: journal,
      models: [parent],
      ordering: 'serial',
      retry: { mode: 'never' },
      history: false,
      outbox: [],
      commands: [],
      initialize: () => ({ parentId: 'parent-1', generation: 1 }),
      message: {
        id: 'capture-stale-participant',
        input: {},
        targetKey: 'captured-client',
        idempotencyKey: 'capture-stale-participant',
        recordedAt: '2026-10-02T14:00:00.000Z',
      },
      transaction,
      async handler(_target, _input, context) {
        const client = context.models.StagedParent;
        if (!client) throw new Error('missing-parent-participant');
        staleParent = client;
        return {};
      },
    }));

    await expect(sql.begin(transaction => executePostgresModelCommand({
      bindingId: 'reject-stale-participant',
      operation: 'update',
      command: { name: 'models.StagedParent.update', version: 'v1' },
      schemas: { input: {}, output: {}, errors: {}, events: {}, commands: {} },
      model: parent,
      models: [parent],
      selfRead: true,
      ordering: 'serial',
      retry: { mode: 'never' },
      history: false,
      outbox: [],
      commands: [],
      message: {
        id: 'reject-stale-participant',
        input: { generation: 2 },
        targetKey: 'parent-1',
        idempotencyKey: 'reject-stale-participant',
        recordedAt: '2026-10-02T14:00:00.000Z',
      },
      transaction,
      async handler(target) {
        target.patch({ spec: { generation: 2 } });
        await staleParent.get({ id: target.id });
        return {};
      },
    }))).rejects.toThrow('archimancy-command-participant-transaction-mismatch');

    await expect(engine.query('SELECT spec FROM staged_parent_rows WHERE id = $1', ['parent-1']))
      .resolves.toMatchObject({ rows: [{ spec: { generation: 1, state: 'active' } }] });
  });
});

function model(name: string, tableName: string): ApplicationRuntimeModelContract {
  return {
    name,
    tableName,
    provider: 'postgres',
    database: 'application',
    clusterName: 'application-db',
    secretName: 'application-db-app',
    secretKey: 'uri',
    connectionEnvName: 'ARCHIMANCY_TRANSACTIONAL_DATABASE_APPLICATION_DATABASE_URL',
    constraints: [],
    indexes: [],
    retention: { mode: 'retain' },
  };
}

function journalCreateOperation(
  parent: ApplicationRuntimeModelContract,
  journal: ApplicationRuntimeModelContract,
  handler: FunctionNativePostgresNestedOperation['handler'],
): FunctionNativePostgresNestedOperation {
  return {
    operationId: 'models.StagedJournal.create.v1',
    bindingId: 'staged-journal-create',
    operation: 'create',
    command: { name: 'models.StagedJournal.create', version: 'v1' },
    errors: [],
    schemas: { input: {}, output: {}, errors: {}, events: {}, commands: {} },
    model: journal,
    models: [journal, parent],
    selfRead: false,
    historyModels: [],
    retry: { mode: 'never' },
    history: false,
    outbox: [],
    commands: [],
    ordering: 'serial',
    initialize: input => ({
      parentId: String(Reflect.get(input, 'parentId')),
      generation: Number(Reflect.get(input, 'generation')),
    }),
    handler,
  };
}

function postgresAdapter(engine: PGlite): ApplicationPostgresSql {
  const transactionAdapter = (database: PGlite | Transaction): ApplicationPostgresTransactionSql => ({
    async unsafe(query, parameters) {
      if (query.includes('pg_advisory_xact_lock')) return [];
      const result = await database.query<Record<string, unknown>>(query, [...(parameters ?? [])]);
      return result.rows;
    },
    json: value => JSON.stringify(value),
  });
  return {
    ...transactionAdapter(engine),
    begin: operation => engine.transaction(transaction => operation(transactionAdapter(transaction))),
    end: () => engine.close(),
  };
}
