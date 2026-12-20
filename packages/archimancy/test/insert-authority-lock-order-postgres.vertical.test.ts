// typecast-file-boundary: test double and real PostgreSQL adapter bridge untyped driver rows to the narrow SQL contract.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import { applicationCommandBookkeepingPostgresSchemaStatements } from '@archimancy/operations';
import { type } from 'arktype';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import type { ApplicationRuntimeModelContract } from '../src/application-models.js';
import { event } from '../src/index.js';
import {
  closePostgresModelCommandRuntime,
  executeFunctionNativePostgresModelInsert,
  executePostgresModelCommand,
  type FunctionNativePostgresModelEditExecution,
  type PostgresModelCommandEventDefinition,
} from '../src/model-command-postgres-runtime.js';
import type { ApplicationPostgresTransactionSql } from '../src/postgres-runtime-contract.js';
import { applicationRelationalChangeScopes } from '../src/relational-runtime.js';

const run = promisify(execFile);

function resolvePostgresBinaries(): string | undefined {
  const configured = process.env.ARCHIMANCY_E2E_POSTGRES_BIN;
  if (configured && existsSync(join(configured, 'initdb')) && existsSync(join(configured, 'pg_ctl'))) {
    return configured;
  }
  const candidates = [
    ...(process.env.PATH?.split(':') ?? []),
    '/opt/homebrew/bin',
    '/usr/local/bin',
  ];
  for (const directory of candidates) {
    if (!directory) continue;
    if (existsSync(join(directory, 'initdb')) && existsSync(join(directory, 'pg_ctl'))) {
      return directory;
    }
  }
  return undefined;
}

const postgresBinaries = resolvePostgresBinaries();

async function reservePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close();
        reject(new Error('Failed to reserve a local TCP port for disposable PostgreSQL.'));
        return;
      }
      const { port } = address;
      server.close((error) => {
        if (error) reject(error);
        else resolve(port);
      });
    });
  });
}

async function startDisposablePostgres(binDirectory: string): Promise<{
  readonly url: string;
  readonly connect: (max?: number) => ReturnType<typeof postgres>;
  readonly stop: () => Promise<void>;
}> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-insert-lock-pg-')));
  const dataDirectory = join(root, 'data');
  const logFile = join(root, 'postgres.log');
  const pg = (name: string, args: string[]) => run(join(binDirectory, name), args, {
    timeout: 30_000,
    env: { PATH: `${binDirectory}:${dirname(binDirectory)}`, LC_ALL: 'C' },
  });
  await mkdir(dataDirectory, { recursive: true });
  const port = await reservePort();
  await pg('initdb', [
    '-D',
    dataDirectory,
    '--username=postgres',
    '--auth=trust',
    '--encoding=UTF8',
    '--no-locale',
  ]);
  await pg('pg_ctl', [
    '-D',
    dataDirectory,
    '-l',
    logFile,
    '-o',
    `-h 127.0.0.1 -k '' -p ${port} -c deadlock_timeout=50ms -c max_connections=64`,
    '-w',
    'start',
  ]);
  const url = `postgres://postgres@127.0.0.1:${port}/postgres`;
  const connect = (max = 2) => postgres(url, { max, prepare: false, onnotice: () => {} });
  return {
    url,
    connect,
    async stop() {
      await closePostgresModelCommandRuntime().catch(() => {});
      await pg('pg_ctl', ['-D', dataDirectory, '-m', 'fast', '-w', 'stop']).catch(() => {});
      await rm(root, { recursive: true, force: true }).catch(() => {});
    },
  };
}

const receiptModel: ApplicationRuntimeModelContract = {
  name: 'NeutralReceipt',
  tableName: 'neutral_receipts',
  database: 'records',
  provider: 'postgres',
  providerNodeId: 'database.records',
  clusterName: 'records',
  authorityName: 'application',
  secretName: 'records-app',
  secretNamespace: 'default',
  secretKey: 'uri',
  connectionEnvName: 'ARCHIMANCY_DATABASE_RECORDS_URL',
  constraints: [],
  indexes: [],
  retention: { mode: 'retain' },
  storageShape: 'native-relational',
  nativeRelational: {
    schema: 'public',
    identity: { property: 'id', column: 'id' },
    revision: { property: 'revision', column: 'revision' },
    columns: [
      { property: 'id', column: 'id', nullable: false, logicalType: 'string' },
      { property: 'label', column: 'label', nullable: false, logicalType: 'string' },
      { property: 'revision', column: 'revision', nullable: false, logicalType: 'string' },
    ],
  },
};

const secondaryReceiptModel: ApplicationRuntimeModelContract = {
  ...receiptModel,
  name: 'SecondaryReceipt',
  tableName: 'secondary_receipts',
  nativeRelational: {
    ...receiptModel.nativeRelational!,
  },
};

const receiptCreatedEventContract = event('models.NeutralReceipt.created.v1', {
  payload: type({
    operation: "'create'",
    identity: 'string',
    value: { id: 'string', label: 'string', revision: 'string' },
  }),
});

const secondaryCreatedEventContract = event('models.SecondaryReceipt.created.v1', {
  payload: type({
    operation: "'create'",
    identity: 'string',
    value: { id: 'string', label: 'string', revision: 'string' },
  }),
});

const receiptCreatedEvent: PostgresModelCommandEventDefinition = {
  kind: 'archimancyEvent',
  id: 'models.NeutralReceipt.created.v1',
  name: 'models.NeutralReceipt.created',
  version: 'v1',
  payload: receiptCreatedEventContract.payload,
  emit: receiptCreatedEventContract.emit,
};

const secondaryCreatedEvent: PostgresModelCommandEventDefinition = {
  kind: 'archimancyEvent',
  id: 'models.SecondaryReceipt.created.v1',
  name: 'models.SecondaryReceipt.created',
  version: 'v1',
  payload: secondaryCreatedEventContract.payload,
  emit: secondaryCreatedEventContract.emit,
};

const testContextSecret = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const testChangeScopes = applicationRelationalChangeScopes({
  values: { tenant: 'neutral-tenant' },
  digestSecret: testContextSecret,
});
const testContextDigest = 'a'.repeat(64);
const testAuthorizationReceipt = {
  apiVersion: 'archimancy.authorizationReceipt/v1alpha1' as const,
  id: 'receipt-1',
  application: 'neutral-app',
  catalogRevision: 'rev-1',
  authorityRevision: 'auth-rev-1',
  operationId: 'archimancy://models/NeutralReceipt/operations/create' as const,
  operationVersion: 'v1',
  principal: {
    id: 'principal-worker',
    kind: 'service' as const,
    identity: {
      id: 'identity:worker',
      kind: 'service' as const,
      issuer: 'neutral-issuer',
      subject: 'worker',
    },
    authenticationMethod: 'service-token',
    audience: ['server.neutral'],
    trustedContextDigest: testContextDigest,
    catalogRevision: 'rev-1',
    authorityRevision: 'auth-rev-1',
    admittedAt: '2026-12-08T00:00:00.000Z',
  },
  target: {
    kind: 'target' as const,
    model: 'NeutralReceipt',
    identity: { id: 'receipt-1' },
  },
  scopeEvidence: [],
  matchedPermissionIds: [],
  matchedGrantIds: ['grant-1'],
  audience: 'server.neutral',
  transport: 'http' as const,
  inputDigest: 'b'.repeat(64),
  trustedContextDigest: testContextDigest,
  admittedAt: '2026-12-08T00:00:00.000Z',
};

const catalogLockKey = 'archimancy.catalog:neutral-app';

function createLockOrderSpyTransaction(modelTable: 'neutral_receipts' | 'secondary_receipts') {
  const lockEvents: string[] = [];
  const transaction: ApplicationPostgresTransactionSql = {
    json(value: unknown) {
      return { value };
    },
    async unsafe(query: string, params: readonly unknown[] = []) {
      const normalized = query.trim();
      if (normalized.includes('pg_advisory_xact_lock')) {
        lockEvents.push(String(params[0] ?? ''));
        return [];
      }
      if (normalized.startsWith(`INSERT INTO "public"."${modelTable}"`) || normalized.startsWith(`INSERT INTO "${modelTable}"`)) {
        return [{ id: params[0], label: params[1], revision: params[2] }];
      }
      if (normalized.includes('archimancy_model_change_commit_frontier')) {
        return [{ position: 1 }];
      }
      return [];
    },
  };
  return { transaction, lockEvents };
}

describe('function-native insert authority advisory lock order', () => {
  let server: Awaited<ReturnType<typeof startDisposablePostgres>> | undefined;

  afterAll(async () => {
    await server?.stop();
  });

  it('takes the authority catalog lock and no model-change scope lock for primary and secondary model inserts', async () => {
    for (const [modelName, tableName] of [
      ['NeutralReceipt', 'neutral_receipts'],
      ['SecondaryReceipt', 'secondary_receipts'],
    ] as const) {
      const { transaction, lockEvents } = createLockOrderSpyTransaction(tableName);
      const execution: FunctionNativePostgresModelEditExecution = {
        bindingId: 'server.neutral:insert-receipt',
        model: receiptModel,
        models: [receiptModel, secondaryReceiptModel],
        outbox: [],
        lifecycleEvents: { created: receiptCreatedEvent },
        writeModels: {
          SecondaryReceipt: { lifecycleEvents: { created: secondaryCreatedEvent } },
        },
        databaseUrl: 'postgres://unused',
        transaction,
        delivery: {
          id: `delivery-${modelName}`,
          idempotencyKey: `idem-${modelName}`,
          input: { id: 'r-1' },
          recordedAt: '2026-12-08T00:00:00.000Z',
          context: {
            values: { tenant: 'neutral-tenant' },
            digest: testContextDigest,
            changeScopes: testChangeScopes,
          },
          authorizationReceipt: testAuthorizationReceipt,
        },
        withinAuthorityTransaction: async (tx, work) => {
          await tx.unsafe(
            'SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))',
            [catalogLockKey],
          );
          await work();
        },
        revalidateAuthorization: async (_receipt, _boundary, context) => {
          await context.transaction.unsafe(
            'SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))',
            [catalogLockKey],
          );
          return { allowed: true };
        },
      };

      await executeFunctionNativePostgresModelInsert(execution, {
        model: modelName,
        id: 'r-1',
        spec: { id: 'r-1', label: 'hello' },
      });

      expect(lockEvents.indexOf(catalogLockKey)).toBeGreaterThanOrEqual(0);
      // Recording the insert's model change serializes nothing beyond the inserted row.
      expect(lockEvents.filter((key) => key.startsWith('archimancy:model-changes'))).toEqual([]);
    }
  });

  const maybeIt = postgresBinaries ? it : it.skip;

  maybeIt('completes concurrent protected inserts, protected commands, and unprotected commands on real PostgreSQL with zero 40P01 deadlocks', async () => {
    if (!postgresBinaries) return;
    if (!server) server = await startDisposablePostgres(postgresBinaries);
    const admin = server.connect(2);
    try {
      for (const statement of applicationCommandBookkeepingPostgresSchemaStatements) {
        await admin.unsafe(statement);
      }
      await admin.unsafe(`
        CREATE TABLE IF NOT EXISTS public.neutral_receipts (
          id text PRIMARY KEY,
          label text NOT NULL,
          revision text NOT NULL
        );
        CREATE TABLE IF NOT EXISTS public.archimancy_model_change_commit_frontier (
          singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
          position bigint NOT NULL DEFAULT 0
        );
        INSERT INTO public.archimancy_model_change_commit_frontier (singleton, position)
        VALUES (true, 0)
        ON CONFLICT (singleton) DO NOTHING;
        CREATE TABLE IF NOT EXISTS public.archimancy_model_changes (
          sequence bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
          commit_position bigint,
          model text NOT NULL,
          operation text NOT NULL,
          identity jsonb,
          revision text,
          context_digest text NOT NULL,
          changed_fields jsonb,
          recorded_at timestamptz NOT NULL DEFAULT now(),
          shared_copy boolean NOT NULL DEFAULT false
        );
      `);

      const readDeadlocks = async (): Promise<number> => {
        await admin.unsafe('SELECT pg_stat_force_next_flush()');
        await new Promise((resolve) => setTimeout(resolve, 60));
        await admin.unsafe('SELECT pg_stat_clear_snapshot()');
        const rows = await admin.unsafe(
          'SELECT deadlocks::int AS deadlocks FROM pg_stat_database WHERE datname = current_database()',
        );
        return Number(rows[0]?.deadlocks ?? 0);
      };

      const deadlocksBefore = await readDeadlocks();

      const withinAuthorityTransaction = async (
        transaction: ApplicationPostgresTransactionSql,
        work: () => Promise<void>,
      ): Promise<void> => {
        await transaction.unsafe(
          'SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))',
          [catalogLockKey],
        );
        await work();
      };

      const revalidateAuthorization = async (
        _receipt: unknown,
        _boundary: 'result-read' | 'pre-commit',
        context: { readonly transaction: ApplicationPostgresTransactionSql },
      ): Promise<{ readonly allowed: true }> => {
        await context.transaction.unsafe(
          'SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))',
          [catalogLockKey],
        );
        return { allowed: true };
      };

      const waves = 10;
      const errors: unknown[] = [];

      for (let wave = 0; wave < waves; wave += 1) {
        const insertPromise = executeFunctionNativePostgresModelInsert(
          {
            bindingId: 'server.neutral:insert-receipt',
            model: receiptModel,
            models: [receiptModel],
            outbox: [],
            lifecycleEvents: { created: receiptCreatedEvent },
            databaseUrl: server.url,
            delivery: {
              id: `insert-wave-${wave}`,
              idempotencyKey: `insert-idem-${wave}`,
              input: { id: `ins-${wave}` },
              recordedAt: '2026-12-08T00:00:00.000Z',
              context: {
                values: { tenant: 'neutral-tenant' },
                digest: testContextDigest,
                changeScopes: testChangeScopes,
              },
              authorizationReceipt: testAuthorizationReceipt,
            },
            withinAuthorityTransaction,
            revalidateAuthorization,
          },
          {
            id: `ins-${wave}`,
            spec: { id: `ins-${wave}`, label: `insert-${wave}` },
          },
        );

        const protectedCommandPromise = executePostgresModelCommand<
          { id: string; label: string; revision: string },
          object,
          { id: string; label: string },
          { ok: true }
        >({
          bindingId: 'processor.neutral:create-receipt',
          command: { name: 'models.NeutralReceipt.create', version: 'v1' },
          operation: 'create',
          model: receiptModel,
          models: [receiptModel],
          outbox: [receiptCreatedEvent],
          ordering: 'serial',
          retry: { mode: 'boundedExponentialBackoff', maxAttempts: 1, initialDelayMs: 0, maxDelayMs: 0 },
          databaseUrl: server.url,
          withinAuthorityTransaction,
          revalidateAuthorization,
          message: {
            id: `cmd-wave-${wave}`,
            idempotencyKey: `cmd-idem-${wave}`,
            targetKey: `cmd-${wave}`,
            input: { id: `cmd-${wave}`, label: `cmd-${wave}` },
            recordedAt: '2026-12-08T00:00:00.000Z',
            context: {
              values: { tenant: 'neutral-tenant' },
              digest: testContextDigest,
              changeScopes: testChangeScopes,
            },
            authorizationReceipt: testAuthorizationReceipt,
          },
          initialize: (input) => ({ id: input.id, label: input.label, revision: 'pending' }),
          async handler() {
            await new Promise((resolve) => setTimeout(resolve, 15));
            return { ok: true };
          },
        });

        const unprotectedWorkflowCommandPromise = executePostgresModelCommand<
          { id: string; label: string; revision: string },
          object,
          { id: string; label: string },
          { ok: true }
        >({
          bindingId: 'workflow.neutral:create-receipt',
          command: { name: 'models.NeutralReceipt.create', version: 'v1' },
          operation: 'create',
          model: receiptModel,
          models: [receiptModel],
          outbox: [receiptCreatedEvent],
          ordering: 'serial',
          retry: { mode: 'boundedExponentialBackoff', maxAttempts: 1, initialDelayMs: 0, maxDelayMs: 0 },
          databaseUrl: server.url,
          message: {
            id: `wf-wave-${wave}`,
            idempotencyKey: `wf-idem-${wave}`,
            targetKey: `wf-${wave}`,
            input: { id: `wf-${wave}`, label: `wf-${wave}` },
            recordedAt: '2026-12-08T00:00:00.000Z',
            context: {
              values: { tenant: 'neutral-tenant' },
              digest: testContextDigest,
              changeScopes: testChangeScopes,
            },
          },
          initialize: (input) => ({ id: input.id, label: input.label, revision: 'pending' }),
          async handler() {
            await new Promise((resolve) => setTimeout(resolve, 15));
            return { ok: true };
          },
        });

        const settled = await Promise.allSettled([
          insertPromise,
          protectedCommandPromise,
          unprotectedWorkflowCommandPromise,
        ]);
        for (const result of settled) {
          if (result.status === 'rejected') errors.push(result.reason);
        }
      }

      const deadlocksAfter = await readDeadlocks();
      expect(errors).toEqual([]);
      expect(deadlocksAfter - deadlocksBefore).toBe(0);
    } finally {
      await closePostgresModelCommandRuntime().catch(() => {});
      await admin.end({ timeout: 2 }).catch(() => {});
    }
  }, 30_000);
});
