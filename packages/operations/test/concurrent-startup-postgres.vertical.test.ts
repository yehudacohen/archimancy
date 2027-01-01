// typecast-file-boundary: the real PostgreSQL client adapter bridges driver rows to the narrow repository SQL contract.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { promisify } from 'node:util';
import type {
  ApplicationModelNode,
  ApplicationOperationCatalog,
  ApplicationStaticAuthorityManifest,
} from '@archimancy/core';
import { withPostgresSharedSchema } from '@archimancy/runtime/postgres-schema';
import { PGlite } from '@electric-sql/pglite';
import postgres from 'postgres';
import { afterAll, describe, expect, it } from 'vitest';
import { frameworkMigrationSql } from '../../compiler/src/application-migrations/script.js';
import {
  applicationCommandBookkeepingPostgresSchemaStatements,
  createApplicationOperationAuthorityRuntime,
  defaultApplicationCommandBookkeepingRetention,
  PostgresApplicationOperationCatalogRepository,
  prepareApplicationAuthorityPostgres,
  prepareApplicationOperationalObservationPostgres,
} from '../src/index.js';
import type {
  ApplicationAuthorityPostgresSql,
  ApplicationAuthorityPostgresTransaction,
} from '../src/postgres.js';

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

function createNeutralFixture(application: string, revision: string, digestHex: string): {
  readonly catalog: ApplicationOperationCatalog;
  readonly manifest: ApplicationStaticAuthorityManifest;
} {
  const issuer = {
    id: 'identity:issuer',
    kind: 'service' as const,
    issuer: 'neutral-authority',
    subject: 'issuer',
  };
  const worker = {
    id: 'identity:worker',
    kind: 'service' as const,
    issuer: 'neutral-authority',
    subject: 'worker',
  };
  const operationId = 'archimancy://models/Widget/operations/update' as const;
  const catalog: ApplicationOperationCatalog = {
    apiVersion: 'archimancy.operationCatalog/v1alpha1',
    application,
    revision,
    digest: `sha256:${digestHex.repeat(64)}`,
    state: 'proposed',
    operations: [{
      apiVersion: 'archimancy.operation/v1alpha1',
      id: operationId,
      version: 'v1',
      name: 'update',
      kind: 'model.update',
      input: { digest: `sha256:${'a'.repeat(64)}`, schema: {} },
      output: { digest: `sha256:${'b'.repeat(64)}`, schema: {} },
      errors: {},
      authority: {
        classification: 'assigned',
        grantable: true,
        delegable: false,
        checks: ['execution'],
        defaultScope: { kind: 'all' },
      },
      transports: [{ id: 'control-plane', transport: 'control-plane' }],
      placement: { nodeId: 'handler:Widget.update', runtime: 'command-processor' },
    }],
  };
  const manifest: ApplicationStaticAuthorityManifest = {
    apiVersion: 'archimancy.authorityManifest/v1alpha1',
    application,
    revision: `manifest-${revision}`,
    identities: [issuer, worker],
    permissions: [{
      id: 'permission:widget-update',
      name: 'widget-update',
      operationIds: [operationId],
      scope: { kind: 'all' },
      audiences: [application],
      transports: ['control-plane'],
      grantable: true,
    }],
    roles: [{
      id: 'role:widget-operator',
      name: 'widget-operator',
      permissionIds: ['permission:widget-update'],
    }],
    grants: [{
      id: 'grant:widget-worker',
      identity: worker,
      permissionId: 'permission:widget-update',
      operationIds: [operationId],
      scope: { kind: 'all' },
      audiences: [application],
      transports: ['control-plane'],
      issuedBy: issuer,
    }],
    outcomes: [],
  };
  return { catalog, manifest };
}

function wrapPostgresSql(client: postgres.Sql): ApplicationAuthorityPostgresSql {
  const adapt = (executor: postgres.Sql | postgres.TransactionSql): ApplicationAuthorityPostgresTransaction => ({
    async unsafe(query, parameters = []) {
      const rows = await executor.unsafe(query, [...parameters] as never[]);
      return [...rows] as unknown as readonly Record<string, unknown>[];
    },
  });
  return {
    ...adapt(client),
    begin: async work => client.begin(async transaction => work(adapt(transaction))) as Promise<never>,
  };
}

function pgliteSql(database: PGlite, recorded: { query: string; parameters: readonly unknown[] }[]): ApplicationAuthorityPostgresSql {
  const adapt = (client: Pick<PGlite, 'query'>): ApplicationAuthorityPostgresTransaction => ({
    async unsafe(query, parameters = []) {
      recorded.push({ query, parameters: [...parameters] });
      return (await client.query<Record<string, unknown>>(query, [...parameters])).rows;
    },
  });
  return {
    ...adapt(database),
    begin: work => database.transaction(transaction => work(adapt(transaction))),
  };
}

async function startDisposablePostgres(binaries: string) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-concurrent-startup-pg-')));
  const data = join(root, 'pgdata');
  const logFile = join(root, 'postgres.log');
  const pg = (name: string, args: string[]) => run(join(binaries, name), args, {
    timeout: 30_000,
    env: { PATH: `${binaries}:${dirname(binaries)}`, LC_ALL: 'C' },
  });
  const reservation = createServer();
  const port = await new Promise<number>((resolvePort, reject) => {
    reservation.once('error', reject);
    reservation.listen(0, '127.0.0.1', () => {
      const address = reservation.address();
      reservation.close(() => {
        if (!address || typeof address === 'string') reject(new Error('Missing ephemeral port'));
        else resolvePort(address.port);
      });
    });
  });
  await mkdir(data, { recursive: true });
  await pg('initdb', ['-D', data, '--username=postgres', '--auth=trust', '--no-locale', '--encoding=UTF8']);
  await pg('pg_ctl', ['-D', data, '-l', logFile, '-o', `-h 127.0.0.1 -k '' -p ${port} -c deadlock_timeout=100ms`, '-w', 'start']);
  const system = postgres({ host: '127.0.0.1', port, database: 'postgres', user: 'postgres', max: 1, onnotice: () => {} });
  try {
    await system`CREATE DATABASE archimancy_concurrent_startup`;
    await system.end({ timeout: 2 });
  } catch (error) {
    await system.end({ timeout: 1 }).catch(() => {});
    await pg('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']).catch(() => {});
    await rm(root, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
  return {
    port,
    logFile,
    connect(max = 2) {
      return postgres({
        host: '127.0.0.1',
        port,
        database: 'archimancy_concurrent_startup',
        user: 'postgres',
        max,
        onnotice: () => {},
      });
    },
    async close() {
      await pg('pg_ctl', ['-D', data, '-m', 'fast', '-w', 'stop']).catch(() => {});
      await rm(root, { recursive: true, force: true }).catch(() => {});
    },
  };
}

describe('concurrent PostgreSQL startup serialization', { timeout: 60_000 }, () => {
  it('acquires catalog then authority advisory locks during terminal envelope reference pruning and runs bookkeeping reentrantly inside shared schema', async () => {
    const database = new PGlite();
    const recorded: { query: string; parameters: readonly unknown[] }[] = [];
    const sql = pgliteSql(database, recorded);
    const application = 'neutral-lock-order-app';
    try {
      await prepareApplicationAuthorityPostgres(sql);
      await withPostgresSharedSchema(sql, {}, async transaction => {
        for (const statement of applicationCommandBookkeepingPostgresSchemaStatements) {
          await transaction.unsafe(statement);
        }
      });
      await database.query(
        `INSERT INTO archimancy_authority_records (application, kind, id, document, updated_at)
         VALUES ($1, 'grant', 'grant-unindexed', $2::jsonb, now())`,
        [application, JSON.stringify({ operationIds: ['archimancy://models/Widget/operations/update'] })],
      );
      await database.query(
        `INSERT INTO archimancy_operation_catalog_references (application, revision, kind, reference_id, operation_ids)
         VALUES ($1, 'r1', 'grant', 'grant-unindexed', '[]'::jsonb),
                ($1, 'r1', 'envelope', 'cmd-terminal', '[]'::jsonb),
                ($1, 'r1', 'envelope', 'cmd-inflight', '[]'::jsonb)`,
        [application],
      );
      await database.query(
        `INSERT INTO archimancy_command_admissions (scope, command, binding_id, command_id, authorization_receipt, admitted_at)
         VALUES ('scope-terminal', 'models.Widget.update', 'binding-1', 'cmd-terminal', $1::jsonb, now()),
                ('scope-inflight', 'models.Widget.update', 'binding-1', 'cmd-inflight', $1::jsonb, now())`,
        [JSON.stringify({ application, operationId: 'archimancy://models/Widget/operations/update', catalogRevision: 'r1' })],
      );
      await database.query(
        `INSERT INTO archimancy_command_results (scope, output, model_revision, completed_at)
         VALUES ('scope-terminal', '{"ok":true}'::jsonb, 'rev-1', now())`,
      );

      recorded.length = 0;
      const repository = new PostgresApplicationOperationCatalogRepository(sql);
      const pruned = await repository.pruneTerminalCommandEnvelopeReferences(application, 'r1');
      expect(pruned).toEqual(['cmd-terminal']);

      // Blocking advisory lock acquires only the catalog lock (never the app-wide authority lock),
      // and grant backfill acquires its dedicated non-blocking try-lock afterward so deadlock with
      // archimancy.authority:<app> is structurally impossible.
      const blockingLocks = recorded
        .filter(entry => entry.query.includes('pg_advisory_xact_lock('))
        .map(entry => String(entry.parameters[0] ?? ''));
      expect(blockingLocks).toEqual([`archimancy.catalog:${application}`]);

      const lockSequence = recorded
        .filter(entry => /pg_(?:try_)?advisory_xact_lock\(/u.test(entry.query))
        .map(entry => String(entry.parameters[0] ?? ''));
      expect(lockSequence).toEqual([
        `archimancy.catalog:${application}`,
        `archimancy.authority.grant-backfill:${application}`,
      ]);

      const remaining = await database.query<{ reference_id: string; operation_ids: string[] }>(
        'SELECT reference_id, operation_ids FROM archimancy_operation_catalog_references WHERE application = $1 ORDER BY reference_id',
        [application],
      );
      expect(remaining.rows).toEqual([
        { reference_id: 'cmd-inflight', operation_ids: ['archimancy://models/Widget/operations/update'] },
        { reference_id: 'grant-unindexed', operation_ids: ['archimancy://models/Widget/operations/update'] },
      ]);
    } finally {
      await database.close();
    }
  });

  const maybeIt = postgresBinaries ? it : it.skip;
  let server: Awaited<ReturnType<typeof startDisposablePostgres>> | undefined;
  afterAll(async () => {
    await server?.close();
  });

  maybeIt('starts 6 runtimes and concurrent partition maintenance against one real PostgreSQL database without 40P01 deadlocks', async () => {
    if (!postgresBinaries) return;
    server = await startDisposablePostgres(postgresBinaries);
    const admin = server.connect(2);
    const workerClients: postgres.Sql[] = [];
    const application = 'neutral-concurrent-rollout-app';
    const r1 = createNeutralFixture(application, 'r1', '1');
    const r2 = createNeutralFixture(application, 'r2', '2');
    const retention = defaultApplicationCommandBookkeepingRetention;

    try {
      const adminSql = wrapPostgresSql(admin);
      await prepareApplicationAuthorityPostgres(adminSql);
      await adminSql.begin(async transaction => {
        await prepareApplicationOperationalObservationPostgres(transaction);
      });
      await withPostgresSharedSchema(adminSql, {}, async transaction => {
        for (const statement of applicationCommandBookkeepingPostgresSchemaStatements) {
          await transaction.unsafe(statement);
        }
      });

      // Seed active catalog r1 and static authority state.
      const seedRuntime = createApplicationOperationAuthorityRuntime({
        sql: adminSql,
        application,
        catalog: r1.catalog,
        authorityManifest: r1.manifest,
        schemaMode: 'verify',
      });
      await seedRuntime.prepare();

      // Seed 160 terminal envelope references + 10 in-flight envelope references on r1,
      // plus 20 old admissions in an expired day partition to exercise concurrent pruning
      // and partition drop/creation against the same catalog_references table.
      const terminalCount = 160;
      const inflightCount = 10;
      for (let index = 0; index < terminalCount; index += 1) {
        const commandId = `cmd-terminal-${String(index).padStart(4, '0')}`;
        const scope = `scope-terminal-${String(index).padStart(4, '0')}`;
        await admin.unsafe(
          `INSERT INTO archimancy_operation_catalog_references (application, revision, kind, reference_id, operation_ids)
           VALUES ($1, 'r1', 'envelope', $2, '[]'::jsonb)`,
          [application, commandId],
        );
        await admin.unsafe(
          `INSERT INTO archimancy_command_admissions (scope, command, binding_id, command_id, authorization_receipt, admitted_at)
           VALUES ($1, 'models.Widget.update', 'binding-1', $2, $3::jsonb, now())`,
          [scope, commandId, JSON.stringify({ application, operationId: 'archimancy://models/Widget/operations/update', catalogRevision: 'r1' })],
        );
        await admin.unsafe(
          `INSERT INTO archimancy_command_results (scope, output, model_revision, completed_at)
           VALUES ($1, '{"ok":true}'::jsonb, 'rev-1', now())`,
          [scope],
        );
      }
      for (let index = 0; index < inflightCount; index += 1) {
        const commandId = `cmd-inflight-${String(index).padStart(4, '0')}`;
        const scope = `scope-inflight-${String(index).padStart(4, '0')}`;
        await admin.unsafe(
          `INSERT INTO archimancy_operation_catalog_references (application, revision, kind, reference_id, operation_ids)
           VALUES ($1, 'r1', 'envelope', $2, '[]'::jsonb)`,
          [application, commandId],
        );
        await admin.unsafe(
          `INSERT INTO archimancy_command_admissions (scope, command, binding_id, command_id, authorization_receipt, admitted_at)
           VALUES ($1, 'models.Widget.update', 'binding-1', $2, $3::jsonb, now())`,
          [scope, commandId, JSON.stringify({ application, operationId: 'archimancy://models/Widget/operations/update', catalogRevision: 'r1' })],
        );
      }

      // Create 8 independent PostgreSQL client pools simulating 6 booting pods
      // (4 verify + 2 migrate) plus 2 concurrent bookkeeping maintenance runners.
      for (let index = 0; index < 8; index += 1) {
        workerClients.push(server.connect(2));
      }

      const verifyRuntimes = workerClients.slice(0, 4).map(client => createApplicationOperationAuthorityRuntime({
        sql: wrapPostgresSql(client),
        application,
        catalog: r2.catalog,
        authorityManifest: r2.manifest,
        schemaMode: 'verify',
      }));
      const migrateRuntimes = workerClients.slice(4, 6).map(client => createApplicationOperationAuthorityRuntime({
        sql: wrapPostgresSql(client),
        application,
        catalog: r2.catalog,
        authorityManifest: r2.manifest,
        schemaMode: 'migrate',
      }));
      const maintenanceRunners = workerClients.slice(6, 8).map(client => () => client.unsafe(
        'SELECT archimancy_maintain_command_bookkeeping($1, $2, $3, $4, $5, now(), 7) AS result',
        [
          retention.replayWindowSeconds,
          retention.auditWindowSeconds,
          retention.publishedOutboxWindowSeconds,
          retention.publicStreamWindowSeconds,
          true,
        ],
      ));

      const outcomes = await Promise.all([
        ...verifyRuntimes.map(runtime => runtime.prepare()),
        ...migrateRuntimes.map(runtime => runtime.prepare()),
        ...maintenanceRunners.map(execute => execute()),
      ]);

      // All 6 runtimes must converge on active catalog r2 with zero errors.
      for (let index = 0; index < 6; index += 1) {
        const prepared = outcomes[index] as ApplicationOperationCatalog;
        expect(prepared.revision).toBe('r2');
        expect(prepared.state).toBe('active');
      }

      // All 160 terminal envelope references must be deleted; all 10 in-flight envelopes remain repaired.
      const remainingEnvelopes = await admin.unsafe(
        `SELECT reference_id, operation_ids
         FROM archimancy_operation_catalog_references
         WHERE application = $1 AND revision = 'r1' AND kind = 'envelope'
         ORDER BY reference_id`,
        [application],
      );
      expect(remainingEnvelopes).toHaveLength(inflightCount);
      for (const row of remainingEnvelopes) {
        expect(String(row.reference_id)).toMatch(/^cmd-inflight-/);
        expect(row.operation_ids).toEqual(['archimancy://models/Widget/operations/update']);
      }

      // Ensure maintenance runs cleanly once any concurrent schema lock completes and creates daily partitions.
      await admin.unsafe(
        'SELECT archimancy_maintain_command_bookkeeping($1, $2, $3, $4, true, now(), 7) AS result',
        [
          retention.replayWindowSeconds,
          retention.auditWindowSeconds,
          retention.publishedOutboxWindowSeconds,
          retention.publicStreamWindowSeconds,
        ],
      );
      const partitionRows = await admin.unsafe(
        `SELECT count(*)::int AS count
         FROM pg_inherits i
         JOIN pg_class c ON c.oid = i.inhrelid
         WHERE i.inhparent = 'archimancy_command_admissions'::regclass
           AND c.relname ~ '_p\\d{8}$'`,
      );
      expect(Number(partitionRows[0]?.count ?? 0)).toBeGreaterThanOrEqual(8);

      // Verify PostgreSQL server log recorded zero deadlocks (40P01).
      const postgresLog = await readFile(server.logFile, 'utf8');
      expect(postgresLog).not.toMatch(/deadlock detected/iu);
    } finally {
      await Promise.allSettled(workerClients.map(client => client.end({ timeout: 2 })));
      await admin.end({ timeout: 2 }).catch(() => {});
    }
  });

  maybeIt('relaxes NOT NULL on adopted _legacy partitions during both fresh adoption and already-partitioned recovery on real PostgreSQL', async () => {
    if (!postgresBinaries) return;
    if (!server) server = await startDisposablePostgres(postgresBinaries);
    const admin = server.connect(1);
    const schema = 'neutral_legacy_adopt';
    try {
      await admin.unsafe(`CREATE SCHEMA ${schema}`);
      await admin.unsafe(`SET search_path TO ${schema}, public`);
      // Start from the pre-partitioned unpartitioned schema where before_state/after_state
      // and envelope/payload were NOT NULL.
      const prePartitionedStatements = [
        'CREATE TABLE archimancy_command_admissions (scope text PRIMARY KEY, command text NOT NULL, binding_id text NOT NULL, command_id text NOT NULL, authorization_receipt jsonb NOT NULL, admitted_at timestamptz NOT NULL DEFAULT now())',
        'CREATE TABLE archimancy_command_inbox (scope text PRIMARY KEY, binding_id text NOT NULL, model text NOT NULL, target_key text NOT NULL, idempotency_key text NOT NULL, message_id text NOT NULL, input jsonb NOT NULL, authorization_receipt jsonb, received_at timestamptz NOT NULL DEFAULT now())',
        'CREATE TABLE archimancy_command_results (scope text PRIMARY KEY REFERENCES archimancy_command_inbox(scope) ON DELETE CASCADE, output jsonb, error jsonb, model_revision text NOT NULL, model_snapshot jsonb, model_deleted boolean NOT NULL DEFAULT false, completed_at timestamptz NOT NULL DEFAULT now(), CHECK ((output IS NULL) <> (error IS NULL)))',
        'CREATE TABLE archimancy_model_history (id text PRIMARY KEY, scope text NOT NULL REFERENCES archimancy_command_inbox(scope) ON DELETE CASCADE, model text NOT NULL, target_key text NOT NULL, before_state jsonb NOT NULL, after_state jsonb NOT NULL, model_revision text NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now())',
        'CREATE TABLE archimancy_event_outbox (id text PRIMARY KEY, sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE, scope text NOT NULL REFERENCES archimancy_command_inbox(scope) ON DELETE CASCADE, contract_name text NOT NULL, contract_version text NOT NULL, partition_key text NOT NULL, envelope jsonb NOT NULL, payload jsonb NOT NULL, published_at timestamptz, created_at timestamptz NOT NULL DEFAULT now())',
        'CREATE TABLE archimancy_public_stream_events (id text PRIMARY KEY, sequence bigint GENERATED ALWAYS AS IDENTITY UNIQUE, contract_name text NOT NULL, contract_version text NOT NULL, partition_key text NOT NULL, envelope jsonb NOT NULL, payload jsonb NOT NULL, context_digest text, recorded_at timestamptz NOT NULL)',
        'CREATE TABLE archimancy_command_outbox (id text PRIMARY KEY, scope text NOT NULL REFERENCES archimancy_command_inbox(scope) ON DELETE CASCADE, contract_name text NOT NULL, contract_version text NOT NULL, partition_key text NOT NULL, envelope jsonb NOT NULL, payload jsonb NOT NULL, published_at timestamptz, created_at timestamptz NOT NULL DEFAULT now())',
      ];
      for (const statement of prePartitionedStatements) {
        await admin.unsafe(statement);
      }
      await admin.unsafe(
        `INSERT INTO archimancy_command_inbox (scope, binding_id, model, target_key, idempotency_key, message_id, input, received_at)
         VALUES ('seed-scope', 'binding-1', 'Widget', 'w1', 'k1', 'm1', '{}'::jsonb, now())`,
      );
      await admin.unsafe(
        `INSERT INTO archimancy_model_history (id, scope, model, target_key, before_state, after_state, model_revision, recorded_at)
         VALUES ('seed-history', 'seed-scope', 'Widget', 'w1', '{}'::jsonb, '{}'::jsonb, 'rev-0', now())`,
      );
      await admin.unsafe(
        `INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at)
         VALUES ('seed-outbox', 'seed-scope', 'widget.updated', 'v1', 'w1', '{}'::jsonb, '{}'::jsonb, now())`,
      );

      // 1. Fresh adoption + idempotent second run.
      for (let pass = 0; pass < 2; pass += 1) {
        for (const statement of applicationCommandBookkeepingPostgresSchemaStatements) {
          await admin.unsafe(statement);
        }
      }

      const mismatchQuery = `
        SELECT c.relname AS partition, ca.attname AS column_name
        FROM pg_catalog.pg_inherits i
        JOIN pg_catalog.pg_class p ON p.oid = i.inhparent
        JOIN pg_catalog.pg_namespace n ON n.oid = p.relnamespace
        JOIN pg_catalog.pg_class c ON c.oid = i.inhrelid
        JOIN pg_catalog.pg_attribute pa
          ON pa.attrelid = i.inhparent AND pa.attnum > 0 AND NOT pa.attisdropped AND NOT pa.attnotnull
        JOIN pg_catalog.pg_attribute ca
          ON ca.attrelid = i.inhrelid AND ca.attname = pa.attname AND ca.attnum > 0 AND NOT ca.attisdropped AND ca.attnotnull
        WHERE n.nspname = $1 AND p.relname LIKE 'archimancy_%'
        ORDER BY c.relname, ca.attname`;
      expect(await admin.unsafe(mismatchQuery, [schema])).toEqual([]);

      // Same-day writes route into *_legacy and must accept NULL relaxed columns.
      const insertHistory = await admin.unsafe(
        `INSERT INTO archimancy_model_history (id, scope, model, target_key, before_state, after_state, model_revision, recorded_at, change)
         VALUES ('hist-insert', 's1', 'Widget', 'w1', NULL, '{"id":"w1"}'::jsonb, 'rev-1', now(), 'insert'),
                ('hist-delete', 's2', 'Widget', 'w1', '{"id":"w1"}'::jsonb, NULL, 'rev-2', now(), 'delete')
         RETURNING tableoid::regclass::text AS partition`,
      );
      expect(insertHistory.every(row => String(row.partition).endsWith('archimancy_model_history_legacy'))).toBe(true);

      const insertOutbox = await admin.unsafe(
        `INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at)
         VALUES ('outbox-stream-ref', 's1', 'widget.updated', 'v1', 'w1', NULL, NULL, now())
         RETURNING tableoid::regclass::text AS partition`,
      );
      expect(String(insertOutbox[0]?.partition ?? '')).toMatch(/archimancy_event_outbox_legacy$/u);

      // 2. Recovery on an already-partitioned database whose *_legacy partitions kept
      // stale local NOT NULL constraints.
      await admin.unsafe("DELETE FROM archimancy_model_history WHERE id IN ('hist-insert', 'hist-delete')");
      await admin.unsafe("DELETE FROM archimancy_event_outbox WHERE id = 'outbox-stream-ref'");
      await admin.unsafe('ALTER TABLE archimancy_model_history_legacy ALTER COLUMN before_state SET NOT NULL, ALTER COLUMN after_state SET NOT NULL');
      await admin.unsafe('ALTER TABLE archimancy_event_outbox_legacy ALTER COLUMN envelope SET NOT NULL, ALTER COLUMN payload SET NOT NULL');
      expect(await admin.unsafe(mismatchQuery, [schema])).toHaveLength(4);

      await expect(admin.unsafe(
        `INSERT INTO archimancy_model_history (id, scope, model, target_key, before_state, after_state, model_revision, recorded_at, change)
         VALUES ('should-fail-before-repair', 's3', 'Widget', 'w1', NULL, '{"id":"w1"}'::jsonb, 'rev-3', now(), 'insert')`,
      )).rejects.toThrow(/not-null constraint/iu);

      for (const statement of applicationCommandBookkeepingPostgresSchemaStatements) {
        await admin.unsafe(statement);
      }
      expect(await admin.unsafe(mismatchQuery, [schema])).toEqual([]);

      await admin.unsafe(
        `INSERT INTO archimancy_model_history (id, scope, model, target_key, before_state, after_state, model_revision, recorded_at, change)
         VALUES ('hist-healed-insert', 's4', 'Widget', 'w1', NULL, '{"id":"w1"}'::jsonb, 'rev-4', now(), 'insert'),
                ('hist-healed-delete', 's5', 'Widget', 'w1', '{"id":"w1"}'::jsonb, NULL, 'rev-5', now(), 'delete')`,
      );
      await admin.unsafe(
        `INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at)
         VALUES ('outbox-healed', 's4', 'widget.updated', 'v1', 'w1', NULL, NULL, now())`,
      );
    } finally {
      await admin.end({ timeout: 2 }).catch(() => {});
    }
  });

  maybeIt('acquires zero AccessExclusiveLock on steady-state bookkeeping migration re-runs and never 40P01 deadlocks against live readers on real PostgreSQL', async () => {
    if (!postgresBinaries) return;
    if (!server) server = await startDisposablePostgres(postgresBinaries);
    const admin = server.connect(1);
    const readers = Array.from({ length: 4 }, () => server!.connect(1));
    const schema = 'neutral_rolling_ddl';
    try {
      await admin.unsafe(`CREATE SCHEMA ${schema}`);
      await admin.unsafe(`SET search_path TO ${schema}, public`);
      for (const statement of applicationCommandBookkeepingPostgresSchemaStatements) {
        await admin.unsafe(statement);
      }
      await admin.unsafe(
        `INSERT INTO archimancy_command_inbox (scope, binding_id, model, target_key, idempotency_key, message_id, input, received_at)
         VALUES ('scope-1', 'binding-1', 'Widget', 'w1', 'k1', 'm1', '{}'::jsonb, now())`,
      );
      await admin.unsafe(
        `INSERT INTO archimancy_command_results (scope, output, error, model_revision, model_snapshot, model_deleted, completed_at)
         VALUES ('scope-1', '{}'::jsonb, NULL, 'rev-1', '{}'::jsonb, false, now())`,
      );
      await admin.unsafe(
        `INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at)
         VALUES ('outbox-1', 'scope-1', 'widget.updated', 'v1', 'w1', NULL, NULL, now())`,
      );

      // 1. Steady-state re-run inside one transaction must acquire ZERO locks
      // stronger than AccessShareLock on any relation (table, partition, index,
      // or sequence) so live pods writing/reading bookkeeping cannot deadlock.
      const heavyLocks = await admin.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL search_path TO ${schema}, public`);
        for (const statement of applicationCommandBookkeepingPostgresSchemaStatements) {
          await tx.unsafe(statement);
        }
        return tx.unsafe(
          `SELECT c.relname, c.relkind, l.mode
           FROM pg_catalog.pg_locks l
           JOIN pg_catalog.pg_class c ON c.oid = l.relation
           JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
           WHERE l.pid = pg_backend_pid()
             AND l.locktype = 'relation'
             AND l.mode <> 'AccessShareLock'
             AND n.nspname = $1`,
          [schema],
        );
      });
      expect(heavyLocks).toEqual([]);

      // 2. Concurrent steady-state re-runs vs live readers (including legacy results->inbox
      // readers still alive during a rolling upgrade, plus outbox->stream readers).
      let stopReaders = false;
      const readerErrors: unknown[] = [];
      const readerLoops = readers.map(async (reader, index) => {
        await reader.unsafe(`SET search_path TO ${schema}, public`);
        while (!stopReaders) {
          try {
            if (index % 3 === 0) {
              await reader.unsafe(
                'SELECT result.output, result.error, result.model_revision, result.model_snapshot, result.model_deleted, inbox.target_key, inbox.input, inbox.authorization_receipt FROM archimancy_command_inbox inbox JOIN archimancy_command_results result ON result.scope = inbox.scope WHERE inbox.scope = $1 LIMIT 1',
                ['scope-1'],
              );
            } else if (index % 3 === 1) {
              await reader.unsafe(
                'SELECT result.output, result.error, result.model_revision, result.model_snapshot, result.model_deleted, inbox.target_key, inbox.input, inbox.authorization_receipt FROM archimancy_command_results result JOIN archimancy_command_inbox inbox ON inbox.scope = result.scope WHERE result.scope = $1 LIMIT 1',
                ['scope-1'],
              );
            } else {
              await reader.unsafe(
                'SELECT outbox.id, COALESCE(outbox.envelope, stream.envelope) AS envelope FROM archimancy_event_outbox outbox LEFT JOIN archimancy_public_stream_events stream ON outbox.envelope IS NULL AND stream.id = outbox.id WHERE outbox.published_at IS NULL LIMIT 10',
              );
            }
          } catch (error) {
            readerErrors.push(error);
            break;
          }
        }
      });

      const migrationErrors: unknown[] = [];
      try {
        for (let pass = 0; pass < 15; pass += 1) {
          await admin.begin(async (tx) => {
            await tx.unsafe(`SET LOCAL search_path TO ${schema}, public`);
            for (const statement of applicationCommandBookkeepingPostgresSchemaStatements) {
              await tx.unsafe(statement);
            }
          });
        }
      } catch (error) {
        migrationErrors.push(error);
      } finally {
        stopReaders = true;
        await Promise.all(readerLoops);
      }
      expect(migrationErrors).toEqual([]);
      expect(readerErrors).toEqual([]);

      // 3. First-time additive column migration on inbox + results under concurrent
      // canonical (inbox -> results) readers must also complete with zero 40P01 deadlocks.
      await admin.unsafe('ALTER TABLE archimancy_command_inbox DROP COLUMN authorization_receipt');
      await admin.unsafe('ALTER TABLE archimancy_command_results DROP COLUMN model_snapshot');
      stopReaders = false;
      const canonicalReaderErrors: unknown[] = [];
      const canonicalLoops = readers.map(async (reader) => {
        while (!stopReaders) {
          try {
            await reader.unsafe(
              'SELECT result.output, inbox.target_key FROM archimancy_command_inbox inbox JOIN archimancy_command_results result ON result.scope = inbox.scope WHERE inbox.scope = $1 LIMIT 1',
              ['scope-1'],
            );
          } catch (error) {
            canonicalReaderErrors.push(error);
            break;
          }
        }
      });
      try {
        await admin.begin(async (tx) => {
          await tx.unsafe(`SET LOCAL search_path TO ${schema}, public`);
          for (const statement of applicationCommandBookkeepingPostgresSchemaStatements) {
            await tx.unsafe(statement);
          }
        });
      } finally {
        stopReaders = true;
        await Promise.all(canonicalLoops);
      }
      expect(canonicalReaderErrors).toEqual([]);
      const restored = await admin.unsafe(
        `SELECT result.model_snapshot, inbox.authorization_receipt
         FROM archimancy_command_inbox inbox
         JOIN archimancy_command_results result ON result.scope = inbox.scope
         WHERE inbox.scope = 'scope-1'`,
      );
      expect(restored).toHaveLength(1);
    } finally {
      await Promise.allSettled(readers.map(reader => reader.end({ timeout: 2 })));
      await admin.end({ timeout: 2 }).catch(() => {});
    }
  });

  maybeIt('acquires zero non-AccessShareLock relation locks across full frameworkMigrationSql steady-state re-runs and zero 40P01 deadlocks under live admissions + outbox writers on real PostgreSQL', async () => {
    if (!postgresBinaries) return;
    if (!server) server = await startDisposablePostgres(postgresBinaries);
    const admin = server.connect(1);
    const workers = Array.from({ length: 4 }, () => server!.connect(1));
    const schema = 'neutral_full_framework_steady';
    const searchSchema = 'neutral_full_framework_search';
    const models: readonly ApplicationModelNode[] = [
      {
        kind: 'model',
        id: 'model:ScopedItem',
        name: 'ScopedItem',
        database: { nodeId: 'provider:db', binding: 'primary' },
        runtime: {
          database: 'primary',
          tableName: 'scoped_items',
          nativeRelational: {
            schema,
            columns: [
              { column: 'id', nullable: false },
              { column: 'tenant_id', nullable: false },
              { column: 'shared', nullable: false },
            ],
            access: {
              context: 'tenant',
              column: 'tenant_id',
              setting: 'app.tenant_id',
              policies: [
                {
                  name: 'scoped_items_shared_read',
                  as: 'permissive',
                  for: 'select',
                  to: 'public',
                  using: 'shared = true',
                },
              ],
            },
          },
        },
      } as unknown as ApplicationModelNode,
      {
        kind: 'model',
        id: 'model:SatelliteInstall',
        name: 'SatelliteInstall',
        database: { nodeId: 'provider:db', binding: 'primary' },
        runtime: {
          database: 'primary',
          tableName: 'archimancy_satellite_installs',
        },
      } as unknown as ApplicationModelNode,
    ];
    const fullSql = frameworkMigrationSql(models, [searchSchema]);
    try {
      await admin.unsafe(`CREATE SCHEMA ${schema}`);
      await admin.unsafe(`SET search_path TO ${schema}, public`);
      await admin.unsafe(
        `CREATE TABLE ${schema}.scoped_items (
          id text PRIMARY KEY,
          tenant_id text NOT NULL,
          shared boolean NOT NULL DEFAULT false
        )`,
      );
      await admin.unsafe(
        `CREATE POLICY scoped_items_shared_read ON ${schema}.scoped_items AS PERMISSIVE FOR SELECT TO public USING (shared = true)`,
      );
      // Initial full bootstrap apply.
      await admin.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL search_path TO ${schema}, public`);
        await tx.unsafe(fullSql);
      });

      // Seed representative rows in admissions, inbox, results, outbox, model_changes, and scoped_items.
      await admin.unsafe(
        `INSERT INTO archimancy_command_admissions (scope, command, binding_id, command_id, authorization_receipt, admitted_at, intent_key, idempotency_key)
         VALUES ('seed-scope', 'widget.update', 'b1', 'cmd-seed', '{"application":"neutral"}'::jsonb, now(), 'intent-seed', 'idem-seed')`,
      );
      await admin.unsafe(
        `INSERT INTO archimancy_command_inbox (scope, binding_id, model, target_key, idempotency_key, message_id, input, received_at)
         VALUES ('seed-scope', 'b1', 'Widget', 'w1', 'idem-seed', 'msg-seed', '{}'::jsonb, now())`,
      );
      await admin.unsafe(
        `INSERT INTO archimancy_command_results (scope, output, error, model_revision, model_snapshot, model_deleted, completed_at)
         VALUES ('seed-scope', '{}'::jsonb, NULL, 'rev-1', '{}'::jsonb, false, now())`,
      );
      await admin.unsafe(
        `INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at)
         VALUES ('seed-outbox', 'seed-scope', 'widget.updated', 'v1', 'w1', '{}'::jsonb, '{}'::jsonb, now())`,
      );
      await admin.unsafe(
        `INSERT INTO archimancy_model_changes (commit_position, model, operation, identity, revision, context_digest, changed_fields, recorded_at, shared_copy)
         VALUES (1, 'Widget', 'insert', '"w1"'::jsonb, 'rev-1', 'ctx-1', '["name"]'::jsonb, now(), false)`,
      );
      await admin.unsafe(
        `UPDATE archimancy_model_change_commit_frontier SET position = 1 WHERE singleton = true`,
      );

      // 1. Invariant: steady-state re-run of the FULL frameworkMigrationSql + history DDL
      // acquires ZERO locks stronger than AccessShareLock on ANY existing relation
      // (table, partition, index, or sequence) across both app and search schemas.
      const nonAccessShareLocks = await admin.begin(async (tx) => {
        await tx.unsafe(`SET LOCAL search_path TO ${schema}, public`);
        await tx.unsafe(fullSql);
        return tx.unsafe(
          `SELECT n.nspname, c.relname, c.relkind, l.mode
           FROM pg_catalog.pg_locks l
           JOIN pg_catalog.pg_class c ON c.oid = l.relation
           JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
           WHERE l.pid = pg_backend_pid()
             AND l.locktype = 'relation'
             AND l.mode <> 'AccessShareLock'
             AND n.nspname NOT IN ('pg_catalog', 'information_schema', 'pg_toast')
             AND n.nspname NOT LIKE 'pg_temp%'
             AND n.nspname NOT LIKE 'pg_toast_temp%'`,
        );
      });
      expect(nonAccessShareLocks).toEqual([]);

      // 2. Concurrent live admissions + outbox writers & inbox/results readers against
      // repeated full frameworkMigrationSql transactions must produce ZERO 40P01 deadlocks.
      const deadlocksBeforeRow = await admin.unsafe(
        'SELECT deadlocks::bigint AS deadlocks FROM pg_catalog.pg_stat_database WHERE datname = current_database()',
      );
      const deadlocksBefore = Number(deadlocksBeforeRow[0]?.deadlocks ?? 0);

      let stopWorkers = false;
      let writeSeq = 0;
      const workerErrors: unknown[] = [];
      const workerLoops = workers.map(async (worker, index) => {
        await worker.unsafe(`SET search_path TO ${schema}, public`);
        while (!stopWorkers) {
          try {
            if (index < 2) {
              const id = ++writeSeq;
              const scope = `live-scope-${index}-${id}`;
              await worker.begin(async (tx) => {
                await tx.unsafe(`SET LOCAL search_path TO ${schema}, public`);
                await tx.unsafe(
                  `INSERT INTO archimancy_command_admissions (scope, command, binding_id, command_id, authorization_receipt, admitted_at, intent_key, idempotency_key)
                   VALUES ($1, 'widget.update', 'b1', $2, '{"application":"neutral"}'::jsonb, now(), $3, $4)`,
                  [scope, `cmd-${index}-${id}`, `intent-${index}-${id}`, `idem-${index}-${id}`],
                );
                await tx.unsafe(
                  `INSERT INTO archimancy_command_inbox (scope, binding_id, model, target_key, idempotency_key, message_id, input, received_at)
                   VALUES ($1, 'b1', 'Widget', 'w1', $2, $3, '{}'::jsonb, now())`,
                  [scope, `idem-${index}-${id}`, `msg-${index}-${id}`],
                );
                await tx.unsafe(
                  `INSERT INTO archimancy_event_outbox (id, scope, contract_name, contract_version, partition_key, envelope, payload, created_at)
                   VALUES ($1, $2, 'widget.updated', 'v1', 'w1', '{}'::jsonb, '{}'::jsonb, now())`,
                  [`evt-${index}-${id}`, scope],
                );
              });
            } else if (index === 2) {
              await worker.unsafe(
                'SELECT result.output, inbox.target_key FROM archimancy_command_inbox inbox JOIN archimancy_command_results result ON result.scope = inbox.scope WHERE inbox.scope = $1 LIMIT 1',
                ['seed-scope'],
              );
            } else {
              await worker.unsafe(
                'SELECT outbox.id, COALESCE(outbox.envelope, stream.envelope) AS envelope FROM archimancy_event_outbox outbox LEFT JOIN archimancy_public_stream_events stream ON outbox.envelope IS NULL AND stream.id = outbox.id WHERE outbox.published_at IS NULL LIMIT 10',
              );
            }
          } catch (error) {
            workerErrors.push(error);
            break;
          }
        }
      });

      const migrationErrors: unknown[] = [];
      try {
        for (let pass = 0; pass < 15; pass += 1) {
          await admin.begin(async (tx) => {
            await tx.unsafe(`SET LOCAL search_path TO ${schema}, public`);
            await tx.unsafe(fullSql);
          });
        }
      } catch (error) {
        migrationErrors.push(error);
      } finally {
        stopWorkers = true;
        await Promise.all(workerLoops);
      }
      expect(migrationErrors).toEqual([]);
      expect(workerErrors).toEqual([]);
      expect(writeSeq).toBeGreaterThan(0);

      const deadlocksAfterRow = await admin.unsafe(
        'SELECT deadlocks::bigint AS deadlocks FROM pg_catalog.pg_stat_database WHERE datname = current_database()',
      );
      const deadlocksAfter = Number(deadlocksAfterRow[0]?.deadlocks ?? 0);
      expect(deadlocksAfter - deadlocksBefore).toBe(0);
    } finally {
      await Promise.allSettled(workers.map(worker => worker.end({ timeout: 2 })));
      await admin.end({ timeout: 2 }).catch(() => {});
    }
  });

  maybeIt('indexes archimancy_command_admissions(command_id) across partitions, avoids 12-pod startup pruning convoy, and cancels timed-out PG queries cleanly', async () => {
    if (!postgresBinaries) return;
    if (!server) {
      server = await startDisposablePostgres(postgresBinaries);
    }
    const activeServer = server;
    const schema = 'neutral_convoy_proof';
    const application = 'neutral-convoy-app';
    const r1 = createNeutralFixture(application, 'r1', '1');
    const r2 = createNeutralFixture(application, 'r2', '2');
    const admin = activeServer.connect(2);
    const podClients = Array.from({ length: 12 }, () => activeServer.connect(2));

    try {
      await admin.unsafe(`CREATE SCHEMA ${schema}`);
      const scopedSql = (client: postgres.Sql): ApplicationAuthorityPostgresSql => ({
        async unsafe(query, parameters = []) {
          return client.begin(async (tx) => {
            await tx.unsafe(`SET LOCAL search_path TO ${schema}, public`);
            return tx.unsafe(query, [...parameters] as never) as unknown as Promise<readonly Record<string, unknown>[]>;
          });
        },
        async begin<T>(work: (transaction: ApplicationAuthorityPostgresTransaction) => Promise<T>): Promise<T> {
          const result = await client.begin(async (tx) => {
            await tx.unsafe(`SET LOCAL search_path TO ${schema}, public`);
            return work({
              unsafe: (query, parameters = []) =>
                tx.unsafe(query, [...parameters] as never) as unknown as Promise<readonly Record<string, unknown>[]>,
            });
          });
          return result as T;
        },
      });
      const adminSql = scopedSql(admin);

      // 1. Seed a legacy unpartitioned archimancy_command_admissions table (simulating an
      // upgraded live database with an adopted _legacy partition) before running bookkeeping DDL.
      await adminSql.begin(async (tx) => {
        await tx.unsafe(`
          CREATE TABLE archimancy_command_admissions (
            scope text PRIMARY KEY,
            command text NOT NULL,
            binding_id text NOT NULL,
            command_id text NOT NULL,
            authorization_receipt jsonb NOT NULL,
            admitted_at timestamptz NOT NULL DEFAULT now()
          )
        `);
        await tx.unsafe(`
          INSERT INTO archimancy_command_admissions (scope, command, binding_id, command_id, authorization_receipt, admitted_at)
          SELECT
            'legacy-scope-' || i,
            'models.Widget.update',
            'binding-1',
            'cmd-legacy-' || i,
            jsonb_build_object('application', $1::text, 'operationId', 'archimancy://models/Widget/operations/update', 'catalogRevision', 'r1'),
            now() - interval '2 days'
          FROM generate_series(1, 2500) AS i
        `, [application]);
      });

      await prepareApplicationAuthorityPostgres(adminSql);
      await adminSql.begin(async (tx) => {
        await prepareApplicationOperationalObservationPostgres(tx);
      });
      await withPostgresSharedSchema(adminSql, {}, async (tx) => {
        for (const statement of applicationCommandBookkeepingPostgresSchemaStatements) {
          await tx.unsafe(statement);
        }
      });

      // Verify archimancy_command_admissions_command_id exists on the parent AND propagated to
      // the adopted _legacy child partition, and EXPLAIN uses an Index Scan (never Seq Scan).
      const childIndexes = await adminSql.unsafe(`
        SELECT c.relname AS child_index
        FROM pg_catalog.pg_inherits i
        JOIN pg_catalog.pg_class c ON c.oid = i.inhrelid
        JOIN pg_catalog.pg_class p ON p.oid = i.inhparent
        JOIN pg_catalog.pg_namespace n ON n.oid = p.relnamespace
        WHERE n.nspname = $1 AND p.relname = 'archimancy_command_admissions_command_id'
        ORDER BY c.relname
      `, [schema]);
      expect(childIndexes.length).toBeGreaterThanOrEqual(2);
      expect(childIndexes.some((row) => String(row.child_index).includes('legacy'))).toBe(true);

      await adminSql.unsafe('ANALYZE archimancy_command_admissions');
      const explainRows = await adminSql.unsafe(
        "EXPLAIN (FORMAT JSON) SELECT scope FROM archimancy_command_admissions WHERE command_id = 'cmd-legacy-1234'",
      );
      const explainRoot = (explainRows[0] as { readonly 'QUERY PLAN'?: readonly { readonly Plan?: { readonly Plans?: readonly Record<string, unknown>[] } }[] })
        ?.['QUERY PLAN']?.[0]?.Plan;
      const legacySubplan = (explainRoot?.Plans ?? []).find(
        (plan) => plan['Relation Name'] === 'archimancy_command_admissions_legacy',
      );
      expect(legacySubplan?.['Node Type']).toBe('Index Scan');
      expect(String(legacySubplan?.['Index Name'] ?? '')).toContain('command_id');

      // 2. Seed active revision r1 with 200 terminal envelope references + 10 in-flight references,
      // then boot 12 runtimes concurrently onto r2. All 12 must finish well under timeout with zero convoy.
      const seedRuntime = createApplicationOperationAuthorityRuntime({
        sql: adminSql,
        application,
        catalog: r1.catalog,
        authorityManifest: r1.manifest,
        schemaMode: 'verify',
      });
      await seedRuntime.prepare();

      await adminSql.begin(async (tx) => {
        await tx.unsafe(`
          INSERT INTO archimancy_command_results (scope, output, model_revision, completed_at)
          SELECT 'legacy-scope-' || i, '{"ok":true}'::jsonb, 'rev-1', now() - interval '2 days'
          FROM generate_series(1, 200) AS i
        `);
        await tx.unsafe(`
          INSERT INTO archimancy_operation_catalog_references (application, revision, kind, reference_id, operation_ids)
          SELECT $1, 'r1', 'envelope', 'cmd-legacy-' || i, '[]'::jsonb
          FROM generate_series(1, 210) AS i
        `, [application]);
      });

      const startedAt = Date.now();
      const results = await Promise.all(
        podClients.map(async (client) => {
          const runtime = createApplicationOperationAuthorityRuntime({
            sql: scopedSql(client),
            application,
            catalog: r2.catalog,
            authorityManifest: r2.manifest,
            schemaMode: 'verify',
          });
          return runtime.prepare();
        }),
      );
      const elapsedMs = Date.now() - startedAt;
      expect(results.every((catalog) => catalog.revision === 'r2' && catalog.state === 'active')).toBe(true);
      expect(elapsedMs).toBeLessThan(10_000);

      // Verify all 200 terminal envelopes were pruned and all 10 in-flight envelopes remain indexed.
      const remainingEnvelopes = await adminSql.unsafe(
        "SELECT count(*)::int AS cnt FROM archimancy_operation_catalog_references WHERE application = $1 AND revision = 'r1' AND kind = 'envelope'",
        [application],
      );
      expect(Number(remainingEnvelopes[0]?.cnt)).toBe(10);

      // 3. Prove PostgreSQL cancels slow work inside preparationTransaction at timeoutMs via
      // transaction-local statement_timeout and immediately releases the advisory lock with zero orphan queries.
      const sleepClient = podClients[1];
      if (!sleepClient) throw new Error('Expected second pod client.');
      let activeTxForSleep: ApplicationAuthorityPostgresTransaction | undefined;
      const baseScoped = scopedSql(sleepClient);
      const capturingSql: ApplicationAuthorityPostgresSql = {
        unsafe: baseScoped.unsafe.bind(baseScoped),
        begin: (work) => baseScoped.begin((tx) => {
          activeTxForSleep = tx;
          return work(tx);
        }),
      };
      const cancelRepo = new PostgresApplicationOperationCatalogRepository(capturingSql);
      const timeoutApp = `${application}-cancel-proof`;
      const t0 = Date.now();
      await expect(
        cancelRepo.preparationTransaction(
          timeoutApp,
          async () => undefined,
          async () => {
            if (!activeTxForSleep) throw new Error('Expected active preparation transaction.');
            await activeTxForSleep.unsafe('SELECT pg_sleep(5)');
            return 'must-timeout';
          },
          250,
        ),
      ).rejects.toThrow('APPLICATION_CATALOG_PREPARATION_TIMEOUT');
      const cancelDurationMs = Date.now() - t0;
      expect(cancelDurationMs).toBeLessThan(2_500);

      // Confirm the advisory lock was released immediately AND no orphaned pg_sleep backend remains active.
      const lockCheck = await adminSql.unsafe(
        'SELECT pg_catalog.pg_try_advisory_xact_lock(pg_catalog.hashtextextended($1, 0)) AS acquired',
        [`archimancy.catalog:${timeoutApp}`],
      );
      expect(lockCheck[0]?.acquired).toBe(true);
      const orphanSleeps = await admin.unsafe(
        "SELECT pid FROM pg_catalog.pg_stat_activity WHERE state = 'active' AND query LIKE '%pg_sleep(5)%' AND pid <> pg_backend_pid()",
      );
      expect(orphanSleeps).toEqual([]);

      // 4. Prove skipIfLocked housekeeping returns immediately (never blocks readiness) while another holder owns the catalog lock.
      let releaseHolder!: () => void;
      let holderAcquired!: () => void;
      const holderReady = new Promise<void>((resolve) => { holderAcquired = resolve; });
      const holderDone = new Promise<void>((resolve) => { releaseHolder = resolve; });
      const lockHolder = adminSql.begin(async (tx) => {
        await tx.unsafe(
          'SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended($1, 0))',
          [`archimancy.catalog:${application}`],
        );
        holderAcquired();
        await holderDone;
      });
      try {
        await holderReady;
        const skipRepo = new PostgresApplicationOperationCatalogRepository(scopedSql(sleepClient));
        const skipStart = Date.now();
        const skipped = await skipRepo.pruneTerminalCommandEnvelopeReferences(application, 'r1', { skipIfLocked: true });
        expect(skipped).toEqual([]);
        expect(Date.now() - skipStart).toBeLessThan(1_000);
      } finally {
        releaseHolder();
        await lockHolder;
      }
    } finally {
      await Promise.allSettled(podClients.map((client) => client.end({ timeout: 2 })));
      await admin.end({ timeout: 2 }).catch(() => {});
    }
  });
});
