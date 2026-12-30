import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type ApplicationGraph, validateApplicationGraph } from '@archimancy/core';
import postgres from 'postgres';
import { describe, expect, expectTypeOf, it, vi } from 'vitest';
import { localApplicationFrameworkPostgresSchema } from '../../compiler/src/local-framework-schema.js';
import type { ApplicationRuntimeModelContract } from '../src/application-models.js';
import {
  executeFunctionNativePostgresModelEdit,
  executeFunctionNativePostgresModelInsert,
  executePostgresModelCommand,
  type PostgresModelCommandResultWithoutSnapshot,
  type PostgresModelCommandResultWithSnapshot,
} from '../src/model-command-postgres-runtime.js';
import type { ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';

const hasLocalPostgres =
  spawnSync('which', ['initdb'], { stdio: 'ignore' }).status === 0
  && spawnSync('which', ['pg_ctl'], { stdio: 'ignore' }).status === 0;

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Could not allocate ephemeral TCP port.'));
        return;
      }
      const { port } = address;
      server.close((error) => (error ? reject(error) : resolve(port)));
    });
  });
}

const neutralModel: ApplicationRuntimeModelContract = {
  name: 'Note',
  tableName: 'notes',
  provider: 'postgres',
  database: 'neutral_notes',
  clusterName: 'neutral',
  secretName: 'neutral',
  secretKey: 'uri',
  connectionEnvName: 'UNUSED_DATABASE',
  constraints: [],
  indexes: [],
  retention: { mode: 'retain' },
  storageShape: 'native-relational',
  nativeRelational: {
    identity: { property: 'id', column: 'id' },
    columns: [
      { property: 'id', column: 'id' },
      { property: 'title', column: 'title' },
    ],
  },
};

function mockReplayTransaction(retained: Record<string, unknown>): ApplicationPostgresTransactionSql {
  return {
    json: (value) => value,
    async unsafe(query) {
      if (query.includes('FROM archimancy_command_inbox inbox JOIN archimancy_command_results result ON result.scope = inbox.scope')) {
        return [retained];
      }
      if (query.includes('FROM "notes"')) throw new Error('Current state must not be read on replay.');
      if (query.startsWith('INSERT') || query.startsWith('UPDATE') || query.startsWith('DELETE')) {
        throw new Error('Replay must not execute writes.');
      }
      return [];
    },
  };
}

describe('lean command result mode (recordSnapshot: false)', () => {
  it('enforces snapshot-less return typing when recordSnapshot is false and preserves non-optional model by default', async () => {
    const retainedNull = {
      input: { id: 'n-1', title: 'first' },
      output: { ok: true },
      error: null,
      model_revision: 'rev-1',
      target_key: 'n-1',
      model_snapshot: null,
      model_deleted: false,
    };
    const retainedWithSnapshot = {
      ...retainedNull,
      model_snapshot: { id: 'n-1', spec: { id: 'n-1', title: 'first' }, revision: 'rev-1' },
    };

    const leanResult = await executePostgresModelCommand<{ id: string; title: string }, Record<string, never>, { id: string; title: string }, { ok: boolean }>({
      model: neutralModel,
      transaction: mockReplayTransaction(retainedNull),
      bindingId: 'Note.rename',
      command: { name: 'Note.rename', version: 'v1' },
      recordSnapshot: false,
      message: { id: 'op-1', input: { id: 'n-1', title: 'first' }, targetKey: 'n-1', idempotencyKey: 'op-1' },
      handler: vi.fn(async () => ({ ok: false })),
    });
    expectTypeOf(leanResult).toEqualTypeOf<PostgresModelCommandResultWithoutSnapshot<{ id: string; title: string }, Record<string, never>, { ok: boolean }>>();
    // @ts-expect-error model is optional when recordSnapshot is false.
    const _mustCheckModel = () => leanResult.model.spec;
    void _mustCheckModel;
    expect(leanResult).toMatchObject({ replayed: true, output: { ok: true }, events: [] });
    expect(leanResult.model).toBeUndefined();

    const defaultResult = await executePostgresModelCommand<{ id: string; title: string }, Record<string, never>, { id: string; title: string }, { ok: boolean }>({
      model: neutralModel,
      transaction: mockReplayTransaction(retainedWithSnapshot),
      bindingId: 'Note.rename',
      command: { name: 'Note.rename', version: 'v1' },
      message: { id: 'op-1', input: { id: 'n-1', title: 'first' }, targetKey: 'n-1', idempotencyKey: 'op-1' },
      handler: vi.fn(async () => ({ ok: false })),
    });
    expectTypeOf(defaultResult).toEqualTypeOf<PostgresModelCommandResultWithSnapshot<{ id: string; title: string }, Record<string, never>, { ok: boolean }>>();
    expect(defaultResult.model.spec).toEqual({ id: 'n-1', title: 'first' });
  });

  it('keeps strict model_snapshot IS NOT NULL enforcement on default commands and replays pre-upgrade snapshots on lean commands', async () => {
    const nullSnapshot = {
      input: { id: 'n-1', title: 'first' },
      output: { ok: true },
      error: null,
      model_revision: 'rev-1',
      target_key: 'n-1',
      model_snapshot: null,
      model_deleted: false,
    };

    await expect(
      executePostgresModelCommand({
        model: neutralModel,
        transaction: mockReplayTransaction(nullSnapshot),
        bindingId: 'Note.rename',
        command: { name: 'Note.rename', version: 'v1' },
        message: { id: 'op-2', input: { id: 'n-1', title: 'first' }, targetKey: 'n-1', idempotencyKey: 'op-2' },
        handler: vi.fn(async () => ({ ok: false })),
      }),
    ).rejects.toThrow(/archimancy-command-result-snapshot-missing/u);

    const priorSnapshot = {
      ...nullSnapshot,
      model_snapshot: { id: 'n-1', spec: { id: 'n-1', title: 'first' }, revision: 'rev-1' },
    };
    const replayed = await executePostgresModelCommand({
      model: neutralModel,
      transaction: mockReplayTransaction(priorSnapshot),
      bindingId: 'Note.rename',
      command: { name: 'Note.rename', version: 'v1' },
      recordSnapshot: false,
      message: { id: 'op-3', input: { id: 'n-1', title: 'first' }, targetKey: 'n-1', idempotencyKey: 'op-3' },
      handler: vi.fn(async () => ({ ok: false })),
    });
    expect(replayed.replayed).toBe(true);
    expect(replayed.model?.spec).toEqual({ id: 'n-1', title: 'first' });
  });

  it('fails closed in graph validation when migration recovery binds a command handler with recordSnapshot: false', () => {
    // typecast: minimal structural ApplicationGraph fixture verifying the migration-recovery snapshot guard.
    const graph = {
      apiVersion: 'archimancy.applicationGraph/v1alpha1',
      application: 'neutral-recovery-snapshot-guard',
      nodes: [
        {
          id: 'database:primary',
          kind: 'database',
          name: 'primary',
          stability: 'stable',
          provider: { nodeId: 'provider:pg' },
        },
        {
          id: 'model:Note',
          kind: 'model',
          name: 'Note',
          stability: 'stable',
          database: { interface: 'TransactionalDatabase', nodeId: 'database:primary' },
          materialization: { provider: { interface: 'TransactionalDatabase', nodeId: 'provider:pg' } },
          storageShape: 'native-relational',
          runtime: neutralModel,
          schema: { migrations: { strategy: 'application' } },
          native: {
            artifact: {
              migrations: {
                path: 'migrations/0001_notes.sql',
                recovery: {
                  source: 'legacy_notes',
                  operations: [
                    {
                      handler: { nodeId: 'commandHandler:Note.rename' },
                      command: { nodeId: 'command:Note.rename' },
                    },
                  ],
                  admission: {
                    token: { nodeId: 'secret:token', key: 'token', namespace: 'default' },
                    verification: { nodeId: 'secret:verify', key: 'verify', namespace: 'default' },
                    context: { nodeId: 'secret:ctx', key: 'ctx', namespace: 'default' },
                  },
                },
              },
            },
          },
        },
        {
          id: 'command:Note.rename',
          kind: 'command',
          name: 'Note.rename',
          stability: 'stable',
          contract: {
            name: 'Note.rename',
            version: 'v1',
            input: { name: 'input', jsonSchema: { type: 'object' } },
            output: { name: 'output', jsonSchema: { type: 'object' } },
            errors: [],
          },
        },
        {
          id: 'commandHandler:Note.rename',
          kind: 'commandHandler',
          name: 'Note.rename',
          stability: 'stable',
          model: { nodeId: 'model:Note' },
          command: { nodeId: 'command:Note.rename' },
          key: { kind: 'function', source: '(input) => input.id' },
          ordering: 'serial',
          missing: 'reject',
          recordSnapshot: false,
          transaction: {
            models: [{ nodeId: 'model:Note' }],
            history: [{ nodeId: 'model:Note' }],
            outbox: [],
          },
          retry: { mode: 'boundedExponentialBackoff', maxAttempts: 5, initialDelayMs: 100, maxDelayMs: 30_000 },
          retention: {
            replayWindowSeconds: 86_400,
            auditWindowSeconds: 86_400,
            publishedOutboxWindowSeconds: 86_400,
            cleanupIntervalSeconds: 300,
            cleanupBatchSize: 500,
          },
          effectBoundary: 'transactionSafeOnly',
          effectEnforcement: {
            sourceAnalysis: 'closedStructuralAllowlist',
            runtimeMembrane: 'asyncContextAmbientIo',
            externalEffects: 'outboxOrTaskOnly',
          },
          projectionReadiness: {
            submissionAcknowledgement: 'transportOnly',
            durableResultAuthority: 'postgresCommandResults',
            duplicateRecovery: 'idempotentRedelivery',
            correlation: 'commandCorrelationCausation',
            resultRevisionAuthority: 'postgresCommandResults',
            stateRevisionAuthority: 'modelRevision',
            reconciliationLink: 'modelRevisionWhenPresent',
          },
          handlerSource: '(model, input) => ({ ok: true })',
        },
      ],
      edges: [],
    } as unknown as ApplicationGraph;

    const diagnostics = validateApplicationGraph(graph);
    expect(
      diagnostics.some((diagnostic) => diagnostic.message.includes('COMMAND_RESULT_SNAPSHOT_REQUIRED_FOR_MIGRATION_RECOVERY')),
    ).toBe(true);
  });

  it.runIf(hasLocalPostgres)('persists model_snapshot = NULL and replays cleanly in real PostgreSQL 17', async () => {
    const workDir = mkdtempSync(join(tmpdir(), 'archimancy-lean-cmd-pg-'));
    const dataDir = join(workDir, 'data');
    const logPath = join(workDir, 'postgres.log');
    const port = await freePort();
    let sql: ReturnType<typeof postgres> | undefined;
    let started = false;
    try {
      execFileSync('initdb', ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--no-locale'], { stdio: 'ignore' });
      execFileSync('pg_ctl', ['-D', dataDir, '-l', logPath, '-o', `-p ${port} -h 127.0.0.1 -k ''`, '-w', 'start'], { stdio: 'ignore' });
      started = true;
      sql = postgres(`postgres://postgres@127.0.0.1:${port}/postgres`, { max: 2, prepare: false, onnotice: () => {} });

      await sql.unsafe('CREATE TABLE "notes" ("id" text PRIMARY KEY, "title" text NOT NULL)');
      await sql.unsafe(localApplicationFrameworkPostgresSchema());

      const client = sql;
      const executeLean = (messageId: string, title: string, handlerRuns: { count: number }) =>
        client.begin((transaction) =>
          executePostgresModelCommand<{ id: string; title: string }, Record<string, never>, { id: string; title: string }, { updated: string }>({
            model: neutralModel,
            // typecast: postgres-js transaction implements ApplicationPostgresTransactionSql unsafe/json at runtime.
            transaction: transaction as unknown as ApplicationPostgresTransactionSql,
            bindingId: 'Note.rename',
            command: { name: 'Note.rename', version: 'v1' },
            missing: 'initialize',
            initialize: (input) => ({ id: input.id, title: 'initial' }),
            recordSnapshot: false,
            changeLogGranularity: 'none',
            message: { id: messageId, input: { id: 'note-1', title }, targetKey: 'note-1', idempotencyKey: messageId },
            handler: async (model, input) => {
              handlerRuns.count += 1;
              model.patch({ spec: { title: input.title } });
              return { updated: input.title };
            },
          }),
        );

      const runs = { count: 0 };
      const first = await executeLean('lean-1', 'hello', runs);
      expect(first.replayed).toBe(false);
      expect(first.output).toEqual({ updated: 'hello' });
      expect(first.model).toBeUndefined();
      expect(runs.count).toBe(1);

      const rows = await sql.unsafe(`SELECT result.model_snapshot, result.output FROM archimancy_command_inbox inbox JOIN archimancy_command_results result ON result.scope = inbox.scope WHERE inbox.message_id = 'lean-1'`);
      expect(rows).toHaveLength(1);
      expect(rows[0]?.model_snapshot).toBeNull();
      expect(rows[0]?.output).toEqual({ updated: 'hello' });

      // Idempotent replay succeeds cleanly with model_snapshot IS NULL and does not re-run the handler.
      const replay = await executeLean('lean-1', 'hello', runs);
      expect(replay.replayed).toBe(true);
      expect(replay.output).toEqual({ updated: 'hello' });
      expect(replay.model).toBeUndefined();
      expect(replay.events).toEqual([]);
      expect(runs.count).toBe(1);

      // Default command (recordSnapshot omitted) writes a non-null snapshot; clearing it fails closed on replay.
      const defaultRun = await sql.begin((transaction) =>
        executePostgresModelCommand<{ id: string; title: string }, Record<string, never>, { id: string; title: string }, { updated: string }>({
          model: neutralModel,
          // typecast: postgres-js transaction implements ApplicationPostgresTransactionSql unsafe/json at runtime.
          transaction: transaction as unknown as ApplicationPostgresTransactionSql,
          bindingId: 'Note.rename',
          command: { name: 'Note.rename', version: 'v1' },
          recordSnapshot: true,
          changeLogGranularity: 'none',
          message: { id: 'full-1', input: { id: 'note-1', title: 'world' }, targetKey: 'note-1', idempotencyKey: 'full-1' },
          handler: async (model, input) => {
            model.patch({ spec: { title: input.title } });
            return { updated: input.title };
          },
        }),
      );
      expect(defaultRun.model.spec.title).toBe('world');
      await sql.unsafe(`UPDATE archimancy_command_results result SET model_snapshot = NULL FROM archimancy_command_inbox inbox WHERE inbox.scope = result.scope AND inbox.message_id = 'full-1'`);
      await expect(
        sql.begin((transaction) =>
          executePostgresModelCommand<{ id: string; title: string }, Record<string, never>, { id: string; title: string }, { updated: string }>({
            model: neutralModel,
            // typecast: postgres-js transaction implements ApplicationPostgresTransactionSql unsafe/json at runtime.
            transaction: transaction as unknown as ApplicationPostgresTransactionSql,
            bindingId: 'Note.rename',
            command: { name: 'Note.rename', version: 'v1' },
            message: { id: 'full-1', input: { id: 'note-1', title: 'world' }, targetKey: 'note-1', idempotencyKey: 'full-1' },
            handler: async () => ({ updated: 'unreachable' }),
          }),
        ),
      ).rejects.toThrow(/archimancy-command-result-snapshot-missing/u);

      // Function-native insert/edit paths respect recordSnapshot & insertRecordSnapshot per model.
      await sql.unsafe('CREATE TABLE "items" ("id" text PRIMARY KEY, "title" text NOT NULL)');
      const itemModel: ApplicationRuntimeModelContract = {
        ...neutralModel,
        name: 'Item',
        tableName: 'items',
      };
      const baseLifecycle = { consumedOnly: true as const };

      // 1) insertRecordSnapshot: false writes model_snapshot = NULL on Model.insert and replays cleanly.
      const insertOnce = await sql.begin((transaction) =>
        executeFunctionNativePostgresModelInsert(
          {
            bindingId: 'fn.items',
            model: neutralModel,
            models: [neutralModel, itemModel],
            outbox: [],
            lifecycleEvents: baseLifecycle,
            changeLogGranularity: 'none',
            insertRecordSnapshot: false,
            databaseUrl: `postgres://postgres@127.0.0.1:${port}/postgres`,
            // typecast: postgres-js transaction implements ApplicationPostgresTransactionSql unsafe/json at runtime.
            transaction: transaction as unknown as ApplicationPostgresTransactionSql,
            delivery: { id: 'fn-ins-1', idempotencyKey: 'fn-ins-1', input: { id: 'note-fn-1' } },
          },
          { id: 'note-fn-1', spec: { id: 'note-fn-1', title: 'from-insert' } },
        ),
      );
      expect(insertOnce.id).toBe('note-fn-1');
      expect(insertOnce.spec).toEqual({ id: 'note-fn-1', title: 'from-insert' });
      expect(insertOnce.revision).toBeTruthy();

      const insertRows = await sql.unsafe(`SELECT result.model_snapshot FROM archimancy_command_inbox inbox JOIN archimancy_command_results result ON result.scope = inbox.scope WHERE inbox.message_id = 'fn-ins-1'`);
      expect(insertRows).toHaveLength(1);
      expect(insertRows[0]?.model_snapshot).toBeNull();

      const insertReplay = await sql.begin((transaction) =>
        executeFunctionNativePostgresModelInsert(
          {
            bindingId: 'fn.items',
            model: neutralModel,
            models: [neutralModel, itemModel],
            outbox: [],
            lifecycleEvents: baseLifecycle,
            changeLogGranularity: 'none',
            insertRecordSnapshot: false,
            databaseUrl: `postgres://postgres@127.0.0.1:${port}/postgres`,
            // typecast: postgres-js transaction implements ApplicationPostgresTransactionSql unsafe/json at runtime.
            transaction: transaction as unknown as ApplicationPostgresTransactionSql,
            delivery: { id: 'fn-ins-1', idempotencyKey: 'fn-ins-1', input: { id: 'note-fn-1' } },
          },
          { id: 'note-fn-1', spec: { id: 'note-fn-1', title: 'from-insert' } },
        ),
      );
      expect(insertReplay.spec).toEqual({ id: 'note-fn-1', title: 'from-insert' });
      expect(insertReplay.revision).toBe(insertOnce.revision);

      // 2) Secondary writeModels entry isolates lean snapshot from primary (both directions).
      await sql.begin((transaction) =>
        executeFunctionNativePostgresModelInsert(
          {
            bindingId: 'fn.secondary-lean',
            model: neutralModel,
            models: [neutralModel, itemModel],
            outbox: [],
            lifecycleEvents: baseLifecycle,
            changeLogGranularity: 'none',
            writeModels: {
              Item: { lifecycleEvents: baseLifecycle, changeLogGranularity: 'none', recordSnapshot: false },
            },
            databaseUrl: `postgres://postgres@127.0.0.1:${port}/postgres`,
            // typecast: postgres-js transaction implements ApplicationPostgresTransactionSql unsafe/json at runtime.
            transaction: transaction as unknown as ApplicationPostgresTransactionSql,
            delivery: { id: 'fn-sec-lean-1', idempotencyKey: 'fn-sec-lean-1', input: { id: 'item-1' } },
          },
          { model: 'Item', id: 'item-1', spec: { id: 'item-1', title: 'lean-secondary' } },
        ),
      );
      const secLeanRows = await sql.unsafe(`SELECT result.model_snapshot FROM archimancy_command_inbox inbox JOIN archimancy_command_results result ON result.scope = inbox.scope WHERE inbox.message_id = 'fn-sec-lean-1'`);
      expect(secLeanRows).toHaveLength(1);
      expect(secLeanRows[0]?.model_snapshot).toBeNull();

      // Primary is lean, secondary omits recordSnapshot -> secondary MUST still store non-null snapshot.
      await sql.begin((transaction) =>
        executeFunctionNativePostgresModelInsert(
          {
            bindingId: 'fn.primary-lean-sec-full',
            model: neutralModel,
            models: [neutralModel, itemModel],
            outbox: [],
            lifecycleEvents: baseLifecycle,
            changeLogGranularity: 'none',
            recordSnapshot: false,
            writeModels: {
              Item: { lifecycleEvents: baseLifecycle, changeLogGranularity: 'none' },
            },
            databaseUrl: `postgres://postgres@127.0.0.1:${port}/postgres`,
            // typecast: postgres-js transaction implements ApplicationPostgresTransactionSql unsafe/json at runtime.
            transaction: transaction as unknown as ApplicationPostgresTransactionSql,
            delivery: { id: 'fn-sec-full-1', idempotencyKey: 'fn-sec-full-1', input: { id: 'item-2' } },
          },
          { model: 'Item', id: 'item-2', spec: { id: 'item-2', title: 'full-secondary' } },
        ),
      );
      const secFullRows = await sql.unsafe(`SELECT result.model_snapshot FROM archimancy_command_inbox inbox JOIN archimancy_command_results result ON result.scope = inbox.scope WHERE inbox.message_id = 'fn-sec-full-1'`);
      expect(secFullRows).toHaveLength(1);
      expect(secFullRows[0]?.model_snapshot).not.toBeNull();

      // 3) Split flags: recordSnapshot: false + insertRecordSnapshot: true keeps insert snapshot while edit skips it.
      await sql.begin((transaction) =>
        executeFunctionNativePostgresModelInsert(
          {
            bindingId: 'fn.split',
            model: neutralModel,
            models: [neutralModel],
            outbox: [],
            lifecycleEvents: baseLifecycle,
            changeLogGranularity: 'none',
            recordSnapshot: false,
            insertRecordSnapshot: true,
            databaseUrl: `postgres://postgres@127.0.0.1:${port}/postgres`,
            // typecast: postgres-js transaction implements ApplicationPostgresTransactionSql unsafe/json at runtime.
            transaction: transaction as unknown as ApplicationPostgresTransactionSql,
            delivery: { id: 'fn-split-ins', idempotencyKey: 'fn-split-ins', input: { id: 'note-split-1' } },
          },
          { id: 'note-split-1', spec: { id: 'note-split-1', title: 'keep-insert' } },
        ),
      );
      const splitInsRows = await sql.unsafe(`SELECT result.model_snapshot FROM archimancy_command_inbox inbox JOIN archimancy_command_results result ON result.scope = inbox.scope WHERE inbox.message_id = 'fn-split-ins'`);
      expect(splitInsRows).toHaveLength(1);
      expect(splitInsRows[0]?.model_snapshot).not.toBeNull();

      const editRuns = { count: 0 };
      const runEdit = () =>
        client.begin((transaction) =>
          executeFunctionNativePostgresModelEdit<{ id: string; title: string }, string, { updated: string }>(
            {
              bindingId: 'fn.split',
              model: neutralModel,
              models: [neutralModel],
              outbox: [],
              lifecycleEvents: baseLifecycle,
              changeLogGranularity: 'none',
              recordSnapshot: false,
              insertRecordSnapshot: true,
              databaseUrl: `postgres://postgres@127.0.0.1:${port}/postgres`,
              // typecast: postgres-js transaction implements ApplicationPostgresTransactionSql unsafe/json at runtime.
              transaction: transaction as unknown as ApplicationPostgresTransactionSql,
              delivery: { id: 'fn-split-edit', idempotencyKey: 'fn-split-edit', input: { id: 'note-split-1' } },
            },
            {
              model: 'Note',
              identity: 'note-split-1',
              handler: async (target) => {
                editRuns.count += 1;
                target.update({ title: 'lean-edit' });
                return { updated: 'lean-edit' };
              },
            },
          ),
        );
      expect(await runEdit()).toEqual({ updated: 'lean-edit' });
      expect(editRuns.count).toBe(1);
      const splitEditRows = await sql.unsafe(`SELECT result.model_snapshot, result.output FROM archimancy_command_inbox inbox JOIN archimancy_command_results result ON result.scope = inbox.scope WHERE inbox.message_id = 'fn-split-edit'`);
      expect(splitEditRows).toHaveLength(1);
      expect(splitEditRows[0]?.model_snapshot).toBeNull();
      expect(splitEditRows[0]?.output).toEqual({ returned: true, value: { updated: 'lean-edit' } });

      // Edit replay succeeds with model_snapshot IS NULL and does not re-run the handler.
      expect(await runEdit()).toEqual({ updated: 'lean-edit' });
      expect(editRuns.count).toBe(1);
    } finally {
      await sql?.end({ timeout: 2 });
      if (started) {
        try { execFileSync('pg_ctl', ['-D', dataDir, 'stop', '-m', 'immediate'], { stdio: 'ignore' }); } catch {}
      }
      rmSync(workDir, { recursive: true, force: true });
    }
  }, 60_000);
});
