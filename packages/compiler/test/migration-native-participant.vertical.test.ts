// typecast-file-boundary: the imported temporary ESM is emitted by the owning compiler and bundled from its exact public runtime imports.
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ApplicationPostgresMigrationPhase } from '@archimancy/archimancy/processor-runtime';
import { applicationOperationId, canonicalJsonV1String, createApplicationAdmissionContextV1, validateApplicationNativeMigrationRecoveryContract, withApplicationAdmissionExecutionV1 } from '@archimancy/core';
import { ApplicationAuthorityService, applicationInternalOperationInputDigest, createApplicationOperationAuthorityRuntime, encodeApplicationInternalOperationInvocation, PostgresApplicationAuthorityRepository } from '@archimancy/operations';
import { PGlite } from '@electric-sql/pglite';
import { build } from 'esbuild';
import { expect, it, vi } from 'vitest';
import { relayPostgresEventOutbox } from '../../archimancy/src/postgres-outbox-runtime.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../../archimancy/src/postgres-runtime-contract.js';
import { applicationAdmittedContextDigest } from '../../archimancy/src/relational-runtime.js';
import { emitGeneratedApplicationMigrationParticipant } from '../src/application-migrations/index.js';
import { applicationFrameworkMigrationReceiptSql, applicationMigrationHistorySql, applicationMigrationReceiptSql, frameworkMigrationSql, psqlMigrationScript, sha256 } from '../src/application-migrations/script.js';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { archimancyWorkspaceSourcePlugin } from '../src/bundling/index.js';
import { generatedRuntimeNodePaths } from '../src/node-module-resolution.js';
import { discoverApplicationGraph } from '../src/pipeline/index.js';

const relayDatabase = vi.hoisted(() => ({ connect: vi.fn() }));
// Reuse the owning relay's existing loader seam. Its actual SQL executes on
// the same embedded database; this is not a copied dispatch implementation.
vi.mock('../../archimancy/src/postgres-runtime-loader.js', () => ({ createApplicationPostgresSql: relayDatabase.connect }));


it('exposes the structural recovery validator through the existing public core entrypoint without granting authority', () => {
  expect(typeof validateApplicationNativeMigrationRecoveryContract).toBe('function');
  expect(validateApplicationNativeMigrationRecoveryContract(undefined)).toBe(false);
  expect(validateApplicationNativeMigrationRecoveryContract({ allowed: true })).toBe(false);
});

it('preserves ordinary source/framework/enum preparation psql bytes against exact maintained149', () => {
    // Independently compared byte-for-byte to frozen maintained source
    // 14908dc3437b5625dc216fd1660eae0868f88bbc before pinning these digests.
    const sql = "CREATE TYPE custody_status AS ENUM ('old');\n--> statement-breakpoint\nALTER TYPE custody_status ADD VALUE 'new';\n--> statement-breakpoint\nCREATE TABLE custody_records (id text PRIMARY KEY, status custody_status);\n";
    const source = { key: '0000.sql', sql, digest: sha256(`application\0${'0000.sql'}\0${sql}`) };
    const afterSql = "ALTER TABLE custody_records ADD COLUMN label text;\n";
    const after = { key: 'after/0001.sql', sql: afterSql, digest: sha256(`application-after-framework\0${'after/0001.sql'}\0${afterSql}`) };
    const pins = ['sha256:73307d4bb4124b1c75ee0f4ee34dab9ade81bd4b660857372ab3dd9547193668',
      'sha256:c0160e0f83202538fff5705f9f8decfa751f620fe8cfbe8174e08684bd569683'];
    for (const [index, afterSources] of [[], [after]].entries()) {
      const arguments_ = ['custody-migration', 'custody:primary', [source], 'SELECT 1;', sha256('framework\0SELECT 1;'), afterSources] as const;
      expect(sha256(psqlMigrationScript(...arguments_))).toBe(pins[index]);
    }
});

it('emits an inert migration caller with sealed registration and the actual ESM byte pin, refusing missing authority before SQL', async () => {
  const entrypoint = new URL('./fixtures/retained-migration-participant.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraph(entrypoint, 'composition');
  if (!discovered.ok) throw new Error(discovered.error.message);
  const graph = discovered.value;
  const binding = graph.nodes.find(node => node.kind === 'streamProcessor' && node.operationBindings?.length);
  if (binding?.kind !== 'streamProcessor' || !binding.operationBindings?.[0]) throw new Error('Expected actual authored operation registration.');
  const model = graph.nodes.find(node => node.kind === 'model' && node.name === 'Record');
  if (model?.kind !== 'model' || !model.runtime) throw new Error('Expected selected model authority.');
  const phase: Omit<ApplicationPostgresMigrationPhase, 'moduleDigest'> = {
    schemaVersion: 'archimancy.postgresMigrationPhase/v1alpha1', application: graph.metadata.name,
    key: 'records-conversion', lockScope: `${graph.metadata.name}:records`,
    providerNodeId: model.runtime.providerNodeId ?? model.runtime.clusterName ?? '',
    authorityName: model.runtime.authorityName ?? model.runtime.database,
    artifactDigest: `sha256:${'1'.repeat(64)}`, mappingDigest: `sha256:${'2'.repeat(64)}`,
    frameworkDigest: `sha256:${'5'.repeat(64)}`,
    preparationSources: [{ key: '0000.sql', digest: `sha256:${'3'.repeat(64)}` }],
    operationId: applicationOperationId({ domain: 'models', owner: binding.operationBindings[0].operation.model,
      operation: binding.operationBindings[0].operation.name }), audience: 'records-migration',
    source: { key: '0000.sql', digest: `sha256:${'3'.repeat(64)}`, schema: 'public', table: 'old_records',
      identityColumn: 'id', identity: 'one', rowDigestFormat: 'postgres-jsonb-text/v1', rowDigest: `sha256:${'4'.repeat(64)}` },
  };
  expect(phase.operationId).toBe(binding.operationBindings[0].operationId);
  expect(compileApplicationOperationCatalog(graph).operations.find(operation => operation.id === phase.operationId)?.authority)
    .toMatchObject({ classification: 'assigned', checks: ['execution'] });
  const root = await mkdtemp(join(tmpdir(), 'archimancy-migration-native-participant-'));
  try {
    const { sourcePath } = await emitGeneratedApplicationMigrationParticipant({
      graph, database: binding.database, operationBindings: binding.operationBindings,
      phase, outDir: root,
    });
    const source = await readFile(sourcePath, 'utf8');
    expect(source).toContain("from '@archimancy/archimancy/processor-runtime'");
    expect(source).toContain('createApplicationOperationAuthorityRuntime');
    expect(source).toContain("schemaMode: 'verify'");
    expect(source).not.toMatch(/server\.listen|startJetStreamCommandProcessor|await loopTask/);
    const output = join(root, 'participant.mjs');
    await build({ entryPoints: [sourcePath], outfile: output, bundle: true,
      platform: 'node', format: 'esm', target: 'node22',
      nodePaths: [...generatedRuntimeNodePaths()], plugins: [archimancyWorkspaceSourcePlugin()],
    });
    // static-import-exception: execute the exact compiler-emitted temporary ESM participant.
    const participant = await import(pathToFileURL(output).href) as {
      migrationPhaseBinding(): ApplicationPostgresMigrationPhase;
      executeMigrationPhase(options: object): Promise<unknown>;
    };
    const byteDigest = `sha256:${createHash('sha256').update(await readFile(output)).digest('hex')}`;
    expect(participant.migrationPhaseBinding()).toEqual({ ...phase,
      ...(binding.operationBindings[0].runtimeOperationId
        ? { runtimeOperationId: binding.operationBindings[0].runtimeOperationId } : {}), moduleDigest: byteDigest });
    const forgedCopy = participant.migrationPhaseBinding();
    Reflect.set(forgedCopy, 'mappingDigest', `sha256:${'9'.repeat(64)}`);
    expect(participant.migrationPhaseBinding().mappingDigest).toBe(phase.mappingDigest);
    let effects = 0;
    const sql = { async unsafe() { effects += 1; throw new Error('No admitted phase.'); },
      async begin() { effects += 1; throw new Error('No admitted transaction.'); }, async end() {} };
    const options = { sql, admissionToken: '', admissionSecret: 'compiled-migration-unit-secret-at-least-32-bytes',
      contextSecret: 'selected-context-secret-distinct-from-invocation-signing',
      input: { id: 'one', label: 'retained' }, targetKey: 'one', idempotencyKey: 'retained-one', attempt: 1 };
    await expect(participant.executeMigrationPhase(options)).rejects.toThrow('malformed');
    for (const key of ['phase', 'catalog', 'operation', 'authority']) {
      await expect(participant.executeMigrationPhase({ ...options, [key]: {} }))
        .rejects.toThrow('COMPILED_BINDING_OVERRIDE_FORBIDDEN');
    }
    expect(effects).toBe(0);
    await expect(emitGeneratedApplicationMigrationParticipant({
      graph, database: binding.database, operationBindings: binding.operationBindings,
      phase: { ...phase, providerNodeId: 'foreign-provider' }, outDir: root,
    })).rejects.toThrow('canonical assigned operation');
  } finally { await rm(root, { recursive: true, force: true }); }
}, 30_000);

it('runs the actual admitted emitted phase atomically, refuses changed current grants during an authored await, and replays after reopen', async () => {
  const entrypoint = new URL('./fixtures/retained-migration-participant.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraph(entrypoint, 'composition');
  if (!discovered.ok) throw new Error(discovered.error.message);
  const graph = discovered.value;
  const binding = graph.nodes.find(node => node.kind === 'streamProcessor' && node.operationBindings?.length);
  const model = graph.nodes.find(node => node.kind === 'model' && node.name === 'Record');
  if (binding?.kind !== 'streamProcessor' || !binding.operationBindings?.[0] || model?.kind !== 'model' || !model.runtime) {
    throw new Error('Expected actual authored migration registration.');
  }
  const root = await mkdtemp(join(tmpdir(), 'archimancy-admitted-migration-phase-'));
  const databasePath = join(root, 'database');
  let engine = new PGlite(databasePath);
  const row = { id: 'one', label: ' retained ' };
  // A fresh synthetic committed source, not invented historical command,
  // admission, publication or provider receipts. Execute the owning compiler's
  // exact source/history SQL in one real transaction, without a psql interpreter.
  const sourceSql = "CREATE TABLE old_records (id text PRIMARY KEY, label text NOT NULL, created_at timestamptz(6) NOT NULL, amount numeric(30,8) NOT NULL, raw bytea NOT NULL, span interval NOT NULL, x double precision NOT NULL, mask double precision NOT NULL); INSERT INTO old_records VALUES ('one', ' retained ', '2026-09-30T12:34:56.123456+00', 1234567890123456789012.12345678, decode('00ff', 'hex'), interval '1 year 2 months 3 days 04:05:06', 1.2345678901234567, 1.25);";
  const source = { key: '0000.sql', sql: sourceSql, digest: sha256(`application\0${'0000.sql'}\0${sourceSql}`) };
  let mutation: 'none' | 'revoke' | 'narrow' | 'abort' | 'source-change' | 'source-float-change' | 'source-format-mask' | 'source-schema-mask' | 'framework-history-change' | 'source-history-change' = 'none';
  let injected = false;
  let currentGrant: Awaited<ReturnType<ReturnType<typeof createApplicationOperationAuthorityRuntime>['assignGrant']>>;
  let phaseAuthority: ReturnType<typeof createApplicationOperationAuthorityRuntime>;
  const sql: ApplicationPostgresSql = {
    async unsafe(query, parameters = []) { return (await engine.query<Record<string, unknown>>(query, [...parameters])).rows; },
    async begin(work) {
      return engine.transaction(async connection => {
        const transaction: ApplicationPostgresTransactionSql = {
          async unsafe(query, parameters = []) {
            // The authored beforeCommit actually awaits Source.get(). The
            // change uses the canonical authority implementation on this same
            // transaction, never a permissive test checker or forged receipt.
            if (!injected && mutation !== 'none' && query.includes('retained_native_sources') && query.startsWith('SELECT')) {
              injected = true;
              if (mutation === 'revoke') {
                await phaseAuthority.withinTransaction(transaction, () => phaseAuthority.revokeGrant(currentGrant.id, 'Revoked during authored handler await.'));
              } else if (mutation === 'narrow') {
                const repository = new PostgresApplicationAuthorityRepository(sql, graph.metadata.name);
                const administration = new ApplicationAuthorityService(repository);
                await repository.withinTransaction(transaction, () => administration.reconcileApplicationAuthority({
                  revision: 'narrowed-migration-audience', permissions: [], roles: [],
                  grants: [{ ...currentGrant, audiences: ['a-different-administrative-audience'] }],
                }));
              } else if (mutation === 'source-change') {
                await connection.exec("UPDATE old_records SET created_at = created_at + interval '1 microsecond'");
              } else if (mutation === 'source-schema-mask') {
                await connection.exec("CREATE SCHEMA source_shadow; CREATE TABLE source_shadow.old_records AS TABLE public.old_records; UPDATE public.old_records SET created_at = created_at + interval '1 microsecond'; SET LOCAL search_path = source_shadow, public;");
              } else if (mutation === 'source-float-change') {
                await connection.exec('UPDATE old_records SET x = 1.2345678901234565');
              } else if (mutation === 'framework-history-change') {
                await connection.exec("DELETE FROM archimancy_migration_history WHERE migration_kind = 'framework'");
              } else if (mutation === 'source-history-change') {
                await connection.exec("DELETE FROM archimancy_migration_history WHERE migration_kind = 'application'");
              } else if (mutation === 'source-format-mask') {
                await connection.exec('UPDATE old_records SET mask = 1.2500000000000002; SET LOCAL extra_float_digits = -3;');
              } else {
                throw new Error('Interrupted during authored handler await.');
              }
            }
            return (await connection.query<Record<string, unknown>>(query, [...parameters])).rows;
          }, json: value => JSON.stringify(value),
        };
        return work(transaction);
      });
    }, json: value => JSON.stringify(value), async end() {},
  };
  try {
    await engine.exec(applicationMigrationHistorySql());
    await engine.transaction(connection => connection.exec(`${source.sql}\n${applicationMigrationReceiptSql('fresh-source', source)}`));
    await engine.exec('CREATE TABLE retained_native_records (id text PRIMARY KEY, label text NOT NULL); CREATE TABLE retained_native_sources (id text PRIMARY KEY, label text NOT NULL);');
    const framework = frameworkMigrationSql(graph.nodes.filter(node => node.kind === 'model'));
    const frameworkDigest = sha256(`framework\0${framework}`);
    await engine.transaction(async transaction => {
      await transaction.exec(framework);
      await transaction.exec(applicationFrameworkMigrationReceiptSql('current-preparation', frameworkDigest));
    });
    await engine.exec("SET TIME ZONE 'UTC'; SET bytea_output = 'hex'; SET DateStyle = 'ISO, YMD'; SET intervalstyle = 'iso_8601'; SET extra_float_digits = 3;");
    const expectedSourceText = '{"x": 1.2345678901234567, "id": "one", "raw": "\\\\x00ff", "mask": 1.25, "span": "P1Y2M3DT4H5M6S", "label": " retained ", "amount": 1234567890123456789012.12345678, "created_at": "2026-09-30T12:34:56.123456+00:00"}';
    expect((await engine.query('SELECT to_jsonb(source_row)::text AS source_json FROM old_records AS source_row')).rows)
      .toEqual([{ source_json: expectedSourceText }]);
    const originalRows = (await engine.query('SELECT * FROM old_records')).rows;
    expect(() => canonicalJsonV1String(originalRows[0])).toThrow('Canonical JSON');
    // Independent source audit: raw driver bytea parsing also depends on
    // bytea_output. Verify actual data losslessly, not decoded JS objects.
    const sourceAudit = async () => (await engine.query("SELECT id, label, to_char(created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') AS created_at, amount::text AS amount, encode(raw, 'hex') AS raw, span = interval '1 year 2 months 3 days 04:05:06' AS span_matches, x = 1.2345678901234567::double precision AS x_matches, mask = 1.25::double precision AS mask_matches FROM old_records")).rows;
    const expectedSource = [{ id: row.id, label: row.label, created_at: '2026-09-30 12:34:56.123456',
      amount: '1234567890123456789012.12345678', raw: '00ff', span_matches: true, x_matches: true, mask_matches: true }];
    expect(await sourceAudit()).toEqual(expectedSource);
    const declaredPhase: Omit<ApplicationPostgresMigrationPhase, 'moduleDigest'> = {
      schemaVersion: 'archimancy.postgresMigrationPhase/v1alpha1', application: graph.metadata.name,
      key: 'records-conversion', lockScope: `${graph.metadata.name}:${model.runtime.authorityName ?? model.runtime.database}`,
      providerNodeId: model.runtime.providerNodeId ?? model.runtime.clusterName ?? '',
      authorityName: model.runtime.authorityName ?? model.runtime.database,
      artifactDigest: sha256(source.sql), mappingDigest: sha256(canonicalJsonV1String(row)),
      frameworkDigest,
      preparationSources: [{ key: source.key, digest: source.digest }],
      operationId: applicationOperationId({ domain: 'models', owner: binding.operationBindings[0].operation.model,
        operation: binding.operationBindings[0].operation.name }), audience: 'records-migration',
      fact: { eventId: 'record.normalized.v1', idColumn: 'id', recordedAtColumn: 'created_at', bodyColumn: 'label', bodyFormat: 'text/v1', publicationDisposition: 'withheld/v1' },
      source: { key: source.key, digest: source.digest, schema: 'public', table: 'old_records', identityColumn: 'id', identity: row.id,
        rowDigestFormat: 'postgres-jsonb-text/v1', rowDigest: sha256(expectedSourceText) },
    };
    const { sourcePath } = await emitGeneratedApplicationMigrationParticipant({ graph, database: binding.database,
      operationBindings: binding.operationBindings, phase: declaredPhase, outDir: root });
    const output = join(root, 'participant.mjs');
    await build({ entryPoints: [sourcePath], outfile: output, bundle: true, platform: 'node', format: 'esm', target: 'node22',
      nodePaths: [...generatedRuntimeNodePaths()], plugins: [archimancyWorkspaceSourcePlugin()] });
    // static-import-exception: execute exact compiler-emitted ESM, not a replacement registration.
    const participant = await import(pathToFileURL(output).href) as {
      migrationPhaseBinding(): ApplicationPostgresMigrationPhase;
      executeMigrationPhase(options: object): Promise<{ replayed: boolean; correspondenceDigest: string }>;
    };
    const phase = participant.migrationPhaseBinding();
    const catalog = compileApplicationOperationCatalog(graph);
    phaseAuthority = createApplicationOperationAuthorityRuntime({ application: graph.metadata.name, catalog, sql, schemaMode: 'verify' });
    const active = await phaseAuthority.prepare();
    const identity = { id: 'identity:administrator', kind: 'human' as const, issuer: 'unit-identity-provider', subject: 'administrator' };
    currentGrant = await phaseAuthority.assignGrant({ apiVersion: 'archimancy.grant/v1alpha1', id: 'grant:current-conversion', origin: 'application',
      identity, operationIds: [phase.operationId], scope: { kind: 'all' }, audiences: [phase.audience], transports: ['control-plane'],
      issuedBy: { id: 'identity:owner', kind: 'human', issuer: 'unit-identity-provider', subject: 'owner' },
      catalogRevision: active.revision, authorityRevision: await phaseAuthority.authorityRevision(), createdAt: new Date().toISOString() });
    const trustedContext = {};
    const contextSecret = 'selected-context-secret-distinct-from-invocation-signing';
    const trustedContextDigest = applicationAdmittedContextDigest({ values: trustedContext, digestSecret: contextSecret });
    const principal = await phaseAuthority.admitPrincipal({ id: 'principal:administrator', identity,
      audience: [phase.audience], authenticationMethod: 'unit-identity-provider' }, trustedContextDigest);
    const admissionSecret = 'compiled-migration-unit-secret-at-least-32-bytes';
    const issue = async (attempt: number, input = row, invocationId = 'current-conversion') => {
    const request = { phase: { ...phase, source: { ...phase.source } }, input, targetKey: row.id, idempotencyKey: 'retained-one', attempt };
    const inputDigest = applicationInternalOperationInputDigest(request);
    const authorization = await phaseAuthority.authorize({ principal, operationId: phase.operationId, target: { kind: 'all' },
      audience: phase.audience, transport: 'control-plane', inputDigest, trustedContextDigest });
    if (!authorization.allowed) throw new Error(authorization.code);
    const now = new Date(); const expiresAt = new Date(now.getTime() + 60_000).toISOString();
    const admission = { principal, trustedContext };
    const admissionToken = encodeApplicationInternalOperationInvocation(admissionSecret, {
      apiVersion: 'archimancy.internalOperation/v1alpha1', id: invocationId, operationId: phase.operationId,
      operationVersion: authorization.receipt.operationVersion, inputDigest, audience: phase.audience,
      source: { transport: 'control-plane', workloadId: 'selected-migration' }, admission,
      authorizationReceipt: authorization.receipt,
      context: withApplicationAdmissionExecutionV1(createApplicationAdmissionContextV1({ admission,
        operation: { id: phase.operationId, transport: 'control-plane' }, correlationId: invocationId }), {
        authorizationReceipt: authorization.receipt, deadline: expiresAt,
        delivery: { id: invocationId, source: 'archimancy://internal-operation/selected-migration' } }),
      issuedAt: now.toISOString(), expiresAt,
    });
    return { sql, admissionSecret, admissionToken, contextSecret, input, targetKey: row.id, idempotencyKey: 'retained-one', attempt };
    };
    const firstOptions = await issue(1);
    const execute = () => participant.executeMigrationPhase(firstOptions);
    await engine.exec("SET TIME ZONE 'Asia/Kolkata'; SET bytea_output = 'escape'; SET intervalstyle = 'postgres_verbose'; SET extra_float_digits = -3;");
    for (const denied of ['revoke', 'narrow', 'abort', 'source-change', 'source-float-change', 'source-format-mask', 'source-schema-mask', 'framework-history-change', 'source-history-change'] as const) {
      mutation = denied; injected = false;
      await expect(execute()).rejects.toThrow(denied === 'abort' ? 'Interrupted during authored handler await' :
        denied === 'revoke' ? 'AUTHORIZATION_GRANT_REVOKED' : denied === 'framework-history-change' ? 'FRAMEWORK_HISTORY_MISMATCH' :
          denied === 'source-history-change' ? 'SOURCE_HISTORY_MISMATCH' : denied.startsWith('source-') ? 'SOURCE_CHANGED' : 'CURRENT_GRANT_DENIED');
      expect(injected).toBe(true);
      for (const table of ['retained_native_records', 'archimancy_command_inbox', 'archimancy_command_results', 'archimancy_event_outbox']) {
        expect((await engine.query(`SELECT * FROM ${table}`)).rows).toHaveLength(0);
      }
      expect((await engine.query("SELECT * FROM archimancy_migration_history WHERE migration_kind = 'native-recovery'")).rows).toHaveLength(0);
      expect(await sourceAudit()).toEqual(expectedSource);
    }
    mutation = 'none';
    const first = await execute();
    expect(first.replayed).toBe(false);
    expect((await engine.query('SELECT id, label FROM retained_native_records')).rows).toEqual([{ id: row.id, label: 'qualified:retained' }]);
    const outbox = (await engine.query('SELECT id, envelope FROM archimancy_event_outbox ORDER BY id')).rows;
    expect(outbox.length).toBeGreaterThan(0);
    const adopted = (await engine.query('SELECT id, envelope, payload, published_at FROM archimancy_event_outbox WHERE id = $1', [row.id])).rows;
    expect(adopted).toEqual([{ id: row.id, envelope: expect.objectContaining({
      id: row.id, recordedAt: '2026-09-30T12:34:56.123456+00:00', causationId: 'current-conversion',
      recovery: expect.objectContaining({ publicationDisposition: 'withheld/v1', originalBody: row.label, originalBodyDigest: sha256(row.label),
        mappingDigest: phase.mappingDigest, source: phase.source, originalSourceRow: expectedSourceText }),
    }), payload: { id: row.id, label: 'qualified:retained' }, published_at: null }]);
    expect((await engine.query('SELECT id FROM archimancy_public_stream_events WHERE id = $1', [row.id])).rows).toEqual([]);
    relayDatabase.connect.mockResolvedValue(sql);
    const published: string[] = [];
    const acknowledged: string[] = [];
    const relay = await relayPostgresEventOutbox({ databaseUrl: 'postgres://isolated-in-process-relay',
      eventLog: { async publish(envelope) {
        expect(envelope).not.toHaveProperty('recovery');
        published.push(envelope.id);
        return { stream: 'isolated-provider', subject: 'ordinary-events', messageId: envelope.id, sequence: published.length, duplicate: false };
      } }, onPublishAcknowledged: acknowledgement => { acknowledged.push(acknowledgement.messageId); },
    });
    expect(relayDatabase.connect).toHaveBeenCalledWith('postgres://isolated-in-process-relay');
    expect(published.length).toBeGreaterThan(0);
    expect(published).not.toContain(row.id);
    expect(acknowledged).toEqual(published);
    expect(relay).toMatchObject({ selected: published.length, published: published.length, messageIds: published });
    expect((await engine.query('SELECT published_at FROM archimancy_event_outbox WHERE id = $1', [row.id])).rows).toEqual([{ published_at: null }]);
    expect((await relayPostgresEventOutbox({ databaseUrl: 'postgres://isolated-in-process-relay', eventLog: {
      async publish() { throw new Error('No held or already-dispatched row may reach this provider.'); },
    } })).selected).toBe(0);
    expect((await execute()).replayed).toBe(true);
    expect((await participant.executeMigrationPhase(await issue(2))).replayed).toBe(true);
    await expect(participant.executeMigrationPhase(await issue(3, { ...row, label: 'changed input' })))
      .rejects.toThrow('CORRESPONDENCE_CONFLICT');
    await expect(participant.executeMigrationPhase(await issue(3, row, 'different-current-command')))
      .rejects.toThrow('CORRESPONDENCE_CONFLICT');
    await expect(participant.executeMigrationPhase({ ...await issue(3), contextSecret: 'a-different-context-signing-key' }))
      .rejects.toThrow('TRUSTED_CONTEXT_MISMATCH');
    await engine.close(); engine = new PGlite(databasePath);
    await engine.exec("SET TIME ZONE 'America/New_York'; SET bytea_output = 'escape'; SET intervalstyle = 'postgres'; SET extra_float_digits = 0;");
    expect((await execute()).replayed).toBe(true);
    expect((await engine.query('SELECT id, envelope FROM archimancy_event_outbox ORDER BY id')).rows).toEqual(outbox);
    expect(await sourceAudit()).toEqual(expectedSource);
    expect((await engine.query("SELECT digest FROM archimancy_migration_history WHERE migration_kind = 'native-recovery'")).rows)
      .toEqual([{ digest: first.correspondenceDigest }]);
  } finally { await engine.close(); await rm(root, { recursive: true, force: true }); }
}, 120_000);
