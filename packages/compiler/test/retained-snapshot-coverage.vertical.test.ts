// typecast-file-boundary: temporary ESM is emitted and bundled by the owning compiler, never a replacement registration or issuer.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ApplicationPostgresMigrationCoverage } from '@archimancy/archimancy/processor-runtime';
import { applicationOperationId, canonicalJsonV1String, createApplicationAdmissionContextV1, withApplicationAdmissionExecutionV1 } from '@archimancy/core';
import { ApplicationAuthorityService, applicationInternalOperationInputDigest, createApplicationOperationAuthorityRuntime, encodeApplicationInternalOperationInvocation, PostgresApplicationAuthorityRepository } from '@archimancy/operations';
import { PGlite } from '@electric-sql/pglite';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import { readApplicationPostgresMigrationTableStructure } from '../../archimancy/src/postgres-migration-execution.js';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../../archimancy/src/postgres-runtime-contract.js';
import { applicationAdmittedContextDigest } from '../../archimancy/src/relational-runtime.js';
import { emitGeneratedApplicationMigrationParticipant } from '../src/application-migrations/index.js';
import { applicationFrameworkMigrationReceiptSql, applicationMigrationHistorySql, applicationMigrationReceiptSql, frameworkMigrationSql, sha256 } from '../src/application-migrations/script.js';
import { applicationNativeOperationContracts } from '../src/application-native-operation-registration.js';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { archimancyWorkspaceSourcePlugin } from '../src/bundling/index.js';
import { generatedRuntimeNodePaths } from '../src/node-module-resolution.js';
import { discoverApplicationGraph } from '../src/pipeline/index.js';
import { snapshotFixtureSchema } from './fixtures/retained-snapshot-operations.js';

it.each(['rows', 'tables'] as const)('uses one owning transaction for complete two-operation coverage, lossless archive, %s retirement, rollback and exact reopen', async mode => {
  const entrypoint = new URL('./fixtures/retained-snapshot-operations.ts', import.meta.url).pathname;
  const discovered = await discoverApplicationGraph(entrypoint, 'composition');
  if (!discovered.ok) throw new Error(discovered.error.message);
  const graph = discovered.value;
  const processor = graph.nodes.find(node => node.kind === 'streamProcessor' && node.operationBindings?.length === 2);
  if (processor?.kind !== 'streamProcessor' || !processor.operationBindings) throw new Error('Expected actual two-operation registration.');
  const catalog = compileApplicationOperationCatalog(graph);
  const registrations = applicationNativeOperationContracts(graph, processor, catalog);
  const root = await mkdtemp(join(tmpdir(), 'archimancy-retained-snapshot-owning-'));
  const databasePath = join(root, 'database');
  let engine = new PGlite(databasePath);
  let fault: 'none' | 'second-abort' | 'second-revoke' | 'source-drift' | 'archive-drift' | 'second-narrow' | 'late-drop' | 'final-revoke' | 'table-archive-drift' = 'none';
  let injected = false;
  let begins = 0;
  let authoredSourceReads = 0;
  const observeAuthoredRead = (query: string, parameters: readonly unknown[]) => {
    if (query.startsWith('SELECT') && query.includes('retained_snapshot_sources') && parameters.some(value => value === 'alpha-one' || value === 'beta-one')) authoredSourceReads += 1;
  };
  const owningTransactions = new Set<number>();
  let authority: ReturnType<typeof createApplicationOperationAuthorityRuntime>;
  let grant: Awaited<ReturnType<typeof authority.assignGrant>>;
  const sql: ApplicationPostgresSql = {
    async unsafe(query, parameters = []) { return (await engine.query<Record<string, unknown>>(query, [...parameters])).rows; },
    async begin(work) {
      begins += 1;
      const transactionNumber = begins;
      return engine.transaction(async connection => {
        const transaction: ApplicationPostgresTransactionSql = {
          async unsafe(query, parameters = []) {
            observeAuthoredRead(query, parameters);
            if (query.includes('pg_advisory_xact_lock') && parameters.includes(`archimancy:migration:${graph.metadata.name}:records`)) owningTransactions.add(transactionNumber);
            // The actual authored Beta.beforeCommit awaits Source.get. The
            // canonical grant changes on that SAME transaction after Alpha.
            if (!injected && ['second-abort', 'second-revoke', 'second-narrow', 'source-drift', 'archive-drift'].includes(fault) && query.startsWith('SELECT') && query.includes('retained_snapshot_sources') && parameters.includes('beta-one')) {
              injected = true;
              if (fault === 'second-abort') throw new Error('Interrupted in second owning operation.');
              if (fault === 'second-revoke') await authority.withinTransaction(transaction, () => authority.revokeGrant(grant.id, 'Revoked during actual second handler.'));
              if (fault === 'second-narrow') {
                const repository = new PostgresApplicationAuthorityRepository(sql, graph.metadata.name);
                const administration = new ApplicationAuthorityService(repository);
                await repository.withinTransaction(transaction, () => administration.reconcileApplicationAuthority({
                  revision: 'narrowed-snapshot-audience', permissions: [], roles: [], grants: [{ ...grant, audiences: ['not-this-snapshot'] }],
                }));
              }
              if (fault === 'source-drift') await connection.exec("UPDATE old_snapshot_rows SET label = 'drifted' WHERE id = 'beta-one'");
              if (fault === 'archive-drift') await connection.exec("UPDATE archimancy_event_outbox SET envelope = jsonb_set(envelope, '{recovery,originalSourceRow}', '\"corrupted\"') WHERE id = 'alpha-one'");
            }
            if (!injected && fault === 'late-drop' && query === 'DROP TABLE "public"."old_snapshot_rows" RESTRICT') {
              injected = true; throw new Error('Interrupted at second actual DROP.');
            }
            const rows = (await connection.query<Record<string, unknown>>(query, [...parameters])).rows;
            if (!injected && query === 'DROP TABLE "public"."old_snapshot_rows" RESTRICT') {
              if (fault === 'final-revoke') {
                injected = true;
                await authority.withinTransaction(transaction, () => authority.revokeGrant(grant.id, 'Revoked after final actual DROP.'));
              }
              if (fault === 'table-archive-drift') {
                injected = true;
                await connection.exec("UPDATE archimancy_migration_history SET recovery_data = recovery_data || '{\"structuralJson\":\"corrupted\"}'::jsonb WHERE migration_kind = 'native-table'");
              }
            }
            return rows;
          }, json: value => JSON.stringify(value),
        };
        return work(transaction);
      });
    }, json: value => JSON.stringify(value), async end() {},
  };
  try {
    // Explicit unscoped legacy archive authority, private current models. No
    // policy bypass: a real non-superuser is used for all owning executions.
    const oldSql = "CREATE TABLE old_snapshot_rows (id text PRIMARY KEY, kind text NOT NULL, label text NOT NULL, principal_scope text NOT NULL, body text NOT NULL, recorded_at timestamptz(6) NOT NULL, amount numeric(30,8), raw bytea); CREATE TABLE old_snapshot_empty (id text PRIMARY KEY);";
    const sourceSql = [...await generateMigration(generateDrizzleJson({}), generateDrizzleJson(snapshotFixtureSchema())), oldSql].join('\n');
    const source = { key: '0000.sql', digest: sha256(`application\0${'0000.sql'}\0${sourceSql}`), sql: sourceSql };
    const framework = frameworkMigrationSql(graph.nodes.filter(node => node.kind === 'model'));
    const frameworkDigest = sha256(`framework\0${framework}`);
    await engine.transaction(async transaction => {
      await transaction.exec(applicationMigrationHistorySql());
      await transaction.exec(source.sql);
      await transaction.exec(applicationMigrationReceiptSql('actual-snapshot-preparation', source));
      await transaction.exec(framework);
      await transaction.exec(applicationFrameworkMigrationReceiptSql('actual-snapshot-framework', frameworkDigest));
    });
    for (const [id, kind] of [['alpha-one', 'alpha'], ['beta-one', 'beta']]) {
      await engine.query("INSERT INTO old_snapshot_rows VALUES ($1,$2,$3,'workspace-one',$4,'2026-09-28T12:00:00.123456Z',1234567890123456789012.12345678,decode('00ff','hex'))",
        [id, kind, `label:${id}`, `original:${id}`]);
      await engine.query("INSERT INTO retained_snapshot_sources (id,kind,label,principal_scope,body,recorded_at) SELECT id,kind,label,principal_scope,body,recorded_at FROM old_snapshot_rows WHERE id = $1", [id]);
    }
    await engine.exec("SET TIME ZONE 'UTC'; SET bytea_output = 'hex'; SET DateStyle = 'ISO, YMD'; SET intervalstyle = 'iso_8601'; SET extra_float_digits = 3;");
    const originals = (await engine.query<{ id: string; source_json: string }>('SELECT id, to_jsonb(source_row)::text AS source_json FROM old_snapshot_rows source_row ORDER BY id')).rows;
    await engine.exec('CREATE ROLE snapshot_executor NOSUPERUSER NOBYPASSRLS;');
    if (mode === 'tables') await engine.exec('ALTER TABLE old_snapshot_rows OWNER TO snapshot_executor; ALTER TABLE old_snapshot_empty OWNER TO snapshot_executor;');
    await engine.exec('GRANT USAGE, CREATE ON SCHEMA public TO snapshot_executor; GRANT ALL ON ALL TABLES IN SCHEMA public TO snapshot_executor; GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO snapshot_executor;');
    const tables: ApplicationPostgresMigrationCoverage['tables'][number][] = [];
    for (const table of ['old_snapshot_rows', 'old_snapshot_empty']) {
      const structure = await engine.transaction(async connection => {
        await connection.exec('SET LOCAL ROLE snapshot_executor');
        return readApplicationPostgresMigrationTableStructure({ async unsafe(query, parameters = []) {
          return (await connection.query<Record<string, unknown>>(query, [...parameters])).rows;
        } }, { schema: 'public', table });
      });
      if (!structure?.supported) throw new Error('Expected actual covered ordinary table.');
      tables.push({ schema: 'public', table, identityColumn: 'id', ...(mode === 'tables' ? { retirement: {
        policy: 'source-table-after-snapshot-correspondence/v1', ownerRole: structure.ownerRole, schemaDigest: structure.schemaDigest,
      } } : {}) });
    }
    const declaredCoverage = {
      schemaVersion: 'archimancy.postgresMigrationCoverage/v1alpha1' as const, key: 'complete-snapshot',
      tables,
      participants: originals.map(row => {
        const registration = registrations.find(value => value.model.name === (row.id === 'alpha-one' ? 'Alpha' : 'Beta'));
        if (!registration) throw new Error('Expected actual bound registration.');
        return { schemaVersion: 'archimancy.postgresMigrationPhase/v1alpha1' as const, application: graph.metadata.name,
          key: `snapshot:${row.id}`, lockScope: `${graph.metadata.name}:records`,
          providerNodeId: registration.model.runtime.providerNodeId ?? registration.model.runtime.clusterName ?? '',
          authorityName: registration.model.runtime.authorityName ?? registration.model.runtime.database,
          artifactDigest: sha256(source.sql), mappingDigest: sha256(canonicalJsonV1String(originals)), frameworkDigest,
          preparationSources: [{ key: source.key, digest: source.digest }], operationId: applicationOperationId({ domain: 'models', owner: registration.operation.model, operation: registration.operation.name }), audience: 'snapshot-administration',
          source: { key: source.key, digest: source.digest, schema: 'public', table: 'old_snapshot_rows', identityColumn: 'id',
            identity: row.id, rowDigestFormat: 'postgres-jsonb-text/v1' as const, rowDigest: sha256(row.source_json) },
          ...(row.id === 'alpha-one' ? { fact: { eventId: 'alpha.retained.v1', idColumn: 'id', recordedAtColumn: 'recorded_at', bodyColumn: 'body',
            bodyFormat: 'text/v1' as const, publicationDisposition: 'withheld/v1' as const } } : {}),
          retirement: { policy: 'source-row-after-correspondence/v1' as const },
        };
      }),
    };
    const { sourcePath } = await emitGeneratedApplicationMigrationParticipant({ graph, database: processor.database,
      operationBindings: processor.operationBindings, coverage: declaredCoverage, outDir: root });
    const output = join(root, 'participant.mjs');
    await build({ entryPoints: [sourcePath], outfile: output, bundle: true, platform: 'node', format: 'esm', target: 'node22',
      nodePaths: [...generatedRuntimeNodePaths()], plugins: [archimancyWorkspaceSourcePlugin()] });
    // static-import-exception: execute actual compiler-emitted exact ESM under genuine canonical admission.
    const participant = await import(pathToFileURL(output).href) as {
      migrationPhaseBinding(): ApplicationPostgresMigrationCoverage;
      executeMigrationPhase(options: object): Promise<{ replayed: boolean; completionDigest: string; results: readonly { replayed: boolean }[] }>;
    };
    const coverage = participant.migrationPhaseBinding();
    const moduleDigest = sha256(await readFile(output, 'utf8'));
    expect(coverage.participants.every(phase => phase.moduleDigest === moduleDigest)).toBe(true);
    authority = createApplicationOperationAuthorityRuntime({ application: graph.metadata.name, catalog, sql, schemaMode: 'verify' });
    const active = await authority.prepare();
    const identity = { id: 'identity:snapshot-administrator', kind: 'human' as const, issuer: 'unit-provider', subject: 'administrator' };
    grant = await authority.assignGrant({ apiVersion: 'archimancy.grant/v1alpha1', id: 'grant:snapshot', origin: 'application', identity,
      operationIds: coverage.participants.map(phase => phase.operationId), scope: { kind: 'all' }, audiences: ['snapshot-administration'], transports: ['control-plane'],
      issuedBy: { id: 'identity:owner', kind: 'human', issuer: 'unit-provider', subject: 'owner' },
      catalogRevision: active.revision, authorityRevision: await authority.authorityRevision(), createdAt: new Date().toISOString() });
    const admissionSecret = 'snapshot-unit-invocation-signing-key-at-least-32-bytes';
    const contextSecret = 'selected-snapshot-context-secret-distinct-from-signing';
    const trustedContext = { principalScope: 'workspace-one' };
    const trustedContextDigest = applicationAdmittedContextDigest({ values: trustedContext, digestSecret: contextSecret });
    const principal = await authority.admitPrincipal({ id: 'principal:administrator', identity, audience: ['snapshot-administration'], authenticationMethod: 'unit-provider' }, trustedContextDigest);
    await engine.exec("GRANT USAGE, CREATE ON SCHEMA public TO snapshot_executor; GRANT ALL ON ALL TABLES IN SCHEMA public TO snapshot_executor; GRANT ALL ON ALL SEQUENCES IN SCHEMA public TO snapshot_executor; ALTER TABLE archimancy_migration_history OWNER TO snapshot_executor; SET ROLE snapshot_executor;");
    const issue = async (attempt: number) => {
      const requests = [];
      const coverageDigest = sha256(canonicalJsonV1String(coverage));
      for (const originalPhase of coverage.participants) {
        const phase = { ...originalPhase, coverageDigest };
        const targetKey = phase.source.identity;
        const input = { id: targetKey, label: `label:${targetKey}`, principalScope: 'workspace-one' };
        const idempotencyKey = `retained:${targetKey}`;
        const inputDigest = applicationInternalOperationInputDigest({ phase, input, targetKey, idempotencyKey, attempt });
        const authorization = await authority.authorize({ principal, operationId: phase.operationId, target: { kind: 'all' }, audience: phase.audience,
          transport: 'control-plane', inputDigest, trustedContextDigest });
        if (!authorization.allowed) throw new Error(authorization.code);
        const id = `snapshot-command:${targetKey}`;
        const now = new Date(); const expiresAt = new Date(now.getTime() + 60_000).toISOString();
        const admission = { principal, trustedContext };
        const admissionToken = encodeApplicationInternalOperationInvocation(admissionSecret, {
          apiVersion: 'archimancy.internalOperation/v1alpha1', id, operationId: phase.operationId, operationVersion: authorization.receipt.operationVersion,
          inputDigest, audience: phase.audience, source: { transport: 'control-plane', workloadId: 'selected-snapshot' }, admission,
          authorizationReceipt: authorization.receipt,
          context: withApplicationAdmissionExecutionV1(createApplicationAdmissionContextV1({ admission,
            operation: { id: phase.operationId, transport: 'control-plane' }, correlationId: id }), {
            authorizationReceipt: authorization.receipt, deadline: expiresAt, delivery: { id, source: 'archimancy://internal-operation/selected-snapshot' } }),
          issuedAt: now.toISOString(), expiresAt,
        });
        requests.push({ phaseKey: phase.key, admissionToken, input, targetKey, idempotencyKey, attempt });
      }
      return { sql, admissionSecret, contextSecret, requests };
    };
    const unchanged = async () => {
      expect((await engine.query('SELECT id, to_jsonb(source_row)::text AS source_json FROM old_snapshot_rows source_row ORDER BY id')).rows).toEqual(originals);
      for (const table of ['retained_snapshot_alpha', 'retained_snapshot_beta', 'archimancy_command_inbox', 'archimancy_command_results', 'archimancy_event_outbox']) {
        expect((await engine.query(`SELECT * FROM ${table}`)).rows).toEqual([]);
      }
      expect((await engine.query("SELECT * FROM archimancy_migration_history WHERE migration_kind LIKE 'native-%'")).rows).toEqual([]);
    };
    const refusalWithOwningRollback = async (ddl: string, error: string) => {
      // Issue fresh canonical admissions BEFORE borrowing the real outer
      // rollback transaction. The adapter only changes its SQL connection.
      const request = await issue(2);
      await expect(engine.transaction(async connection => {
        await connection.exec('RESET ROLE'); await connection.exec(ddl); await connection.exec('SET LOCAL ROLE snapshot_executor');
        const transactionSql: ApplicationPostgresSql = { ...sql,
          async unsafe(query, parameters = []) { return (await connection.query<Record<string, unknown>>(query, [...parameters])).rows; },
          async begin(work) { return work({ async unsafe(query, parameters = []) {
            observeAuthoredRead(query, parameters);
            return (await connection.query<Record<string, unknown>>(query, [...parameters])).rows;
          }, json: value => JSON.stringify(value) }); },
        };
        await expect(participant.executeMigrationPhase({ ...request, sql: transactionSql })).rejects.toThrow(error);
        throw new Error('Restore actual table diagnostic by rollback.');
      })).rejects.toThrow('Restore actual table diagnostic by rollback.');
    };
    if (mode === 'tables') {
      for (const ddl of [
        'ALTER TABLE old_snapshot_rows OWNER TO postgres; GRANT ALL ON old_snapshot_rows TO snapshot_executor',
        'ALTER TABLE old_snapshot_rows ADD COLUMN unexpected_column text',
        'GRANT SELECT ON old_snapshot_rows TO PUBLIC',
        'CREATE VIEW old_snapshot_dependency AS SELECT id FROM old_snapshot_rows',
        'CREATE SEQUENCE old_snapshot_sequence; ALTER SEQUENCE old_snapshot_sequence OWNER TO snapshot_executor; ALTER SEQUENCE old_snapshot_sequence OWNED BY old_snapshot_rows.id',
        'ALTER EXTENSION plpgsql ADD TABLE old_snapshot_rows',
        'ALTER TABLE old_snapshot_rows ADD CONSTRAINT extra_foreign_key FOREIGN KEY (id) REFERENCES retained_snapshot_sources(id)',
        'CREATE FUNCTION old_snapshot_trigger() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RETURN NEW; END $$; CREATE TRIGGER old_snapshot_trigger BEFORE DELETE ON old_snapshot_rows FOR EACH ROW EXECUTE FUNCTION old_snapshot_trigger()',
      ]) {
        await refusalWithOwningRollback(ddl, 'TABLE_STRUCTURE_MISMATCH'); await unchanged();
      }
      await refusalWithOwningRollback('DROP TABLE old_snapshot_empty RESTRICT', 'TABLE_ABSENT_WITHOUT_PROOF'); await unchanged();
    }
    const valid = await issue(1);
    const firstRequest = valid.requests[0];
    if (!firstRequest) throw new Error('Expected actual signed request.');
    for (const requests of [[], [firstRequest, firstRequest], [{ ...firstRequest, phaseKey: 'unknown-participant' }, ...valid.requests.slice(1)],
      [{ ...firstRequest, coverageComplete: true }, ...valid.requests.slice(1)],
      [{ ...firstRequest, input: { ...firstRequest.input, label: 'changed-signed-input' } }, ...valid.requests.slice(1)],
      [{ ...firstRequest, input: { label: 'x'.repeat(2_097_153) } }, ...valid.requests.slice(1)]]) {
      await expect(participant.executeMigrationPhase({ ...valid, requests })).rejects.toThrow();
      await unchanged();
    }
    await engine.exec('ALTER TABLE archimancy_migration_history ADD COLUMN recovery_data text');
    await expect(participant.executeMigrationPhase(await issue(1))).rejects.toThrow('RECOVERY_DATA_SCHEMA_CONFLICT');
    await unchanged();
    await engine.exec('ALTER TABLE archimancy_migration_history DROP COLUMN recovery_data');
    await engine.exec("ALTER TABLE archimancy_migration_history ADD COLUMN recovery_data jsonb DEFAULT '{}'::jsonb");
    await expect(participant.executeMigrationPhase(await issue(1))).rejects.toThrow('RECOVERY_DATA_SCHEMA_CONFLICT');
    await unchanged();
    await engine.exec('ALTER TABLE archimancy_migration_history DROP COLUMN recovery_data');
    for (const failure of ['second-abort', 'second-revoke', 'second-narrow', 'source-drift', 'archive-drift'] as const) {
      const request = await issue(1); fault = failure; injected = false;
      const before = owningTransactions.size;
      await expect(participant.executeMigrationPhase(request)).rejects.toThrow(failure === 'second-abort' ? 'Interrupted in second owning operation'
        : failure === 'second-revoke' ? 'GRANT_REVOKED' : failure === 'second-narrow' ? 'CURRENT_GRANT_DENIED'
          : failure === 'archive-drift' ? 'SOURCE_ROW_MISMATCH' : 'SOURCE_CHANGED');
      expect(injected).toBe(true); expect(owningTransactions.size - before).toBe(1);
      await unchanged();
      expect((await engine.query("SELECT attname FROM pg_attribute WHERE attrelid = 'archimancy_migration_history'::regclass AND attname = 'recovery_data' AND NOT attisdropped")).rows).toEqual([]);
    }
    fault = 'none';
    if (mode === 'tables') {
      for (const failure of ['late-drop', 'final-revoke', 'table-archive-drift'] as const) {
        const request = await issue(1); fault = failure; injected = false;
        await expect(participant.executeMigrationPhase(request)).rejects.toThrow(failure === 'late-drop' ? 'Interrupted at second actual DROP'
          : failure === 'final-revoke' ? 'GRANT_REVOKED' : 'TABLE_ARCHIVE_MISMATCH');
        expect(injected).toBe(true); await unchanged();
      }
      fault = 'none';
    }
    await engine.query("INSERT INTO old_snapshot_rows SELECT 'unlisted-private',kind,label,'workspace-other',body,recorded_at,amount,raw FROM old_snapshot_rows WHERE id = 'alpha-one'");
    await expect(participant.executeMigrationPhase(await issue(1))).rejects.toThrow('UNLISTED_OR_CHANGED_SOURCE');
    expect((await engine.query("SELECT id FROM old_snapshot_rows WHERE id = 'unlisted-private'")).rows).toEqual([{ id: 'unlisted-private' }]);
    await engine.query("DELETE FROM old_snapshot_rows WHERE id = 'unlisted-private'");
    await engine.query("INSERT INTO old_snapshot_empty VALUES ('unlisted-in-empty-table')");
    await expect(participant.executeMigrationPhase(await issue(1))).rejects.toThrow('UNLISTED_OR_CHANGED_SOURCE');
    await engine.query("DELETE FROM old_snapshot_empty WHERE id = 'unlisted-in-empty-table'");
    await engine.exec('RESET ROLE');
    await engine.query("INSERT INTO old_snapshot_rows SELECT 'over-budget-' || sequence,kind,label,principal_scope,body,recorded_at,amount,raw FROM old_snapshot_rows CROSS JOIN generate_series(1,127) sequence WHERE id = 'alpha-one'");
    await engine.exec('SET ROLE snapshot_executor');
    await expect(participant.executeMigrationPhase(await issue(1))).rejects.toThrow('COVERAGE_BUDGET_EXCEEDED');
    await engine.query("DELETE FROM old_snapshot_rows WHERE id LIKE 'over-budget-%'");
    await engine.exec("RESET ROLE; ALTER TABLE old_snapshot_rows ENABLE ROW LEVEL SECURITY; ALTER TABLE old_snapshot_rows FORCE ROW LEVEL SECURITY; CREATE POLICY invisible_snapshot ON old_snapshot_rows USING (false); SET ROLE snapshot_executor;");
    await expect(participant.executeMigrationPhase(await issue(1))).rejects.toThrow(mode === 'tables' ? 'TABLE_STRUCTURE_MISMATCH' : 'row-level security');
    await engine.exec('RESET ROLE; DROP POLICY invisible_snapshot ON old_snapshot_rows; ALTER TABLE old_snapshot_rows DISABLE ROW LEVEL SECURITY; ALTER TABLE old_snapshot_rows NO FORCE ROW LEVEL SECURITY; SET ROLE snapshot_executor;');
    await unchanged();
    const request = await issue(1); const before = owningTransactions.size;
    const result = await participant.executeMigrationPhase(request);
    expect(result.replayed).toBe(false); expect(result.results).toHaveLength(2); expect(owningTransactions.size - before).toBe(1);
    if (mode === 'tables') {
      expect((await engine.query("SELECT relname FROM pg_class WHERE relname IN ('old_snapshot_rows','old_snapshot_empty')")).rows).toEqual([]);
      expect((await engine.query("SELECT * FROM archimancy_migration_history WHERE migration_kind = 'native-table'")).rows).toHaveLength(2);
    } else expect((await engine.query('SELECT * FROM old_snapshot_rows')).rows).toEqual([]);
    expect((await engine.query("SELECT envelope FROM archimancy_event_outbox WHERE envelope ? 'recovery'")).rows).toEqual([
      { envelope: expect.objectContaining({ id: 'alpha-one', recordedAt: '2026-09-28T12:00:00.123456+00:00',
        recovery: expect.objectContaining({ originalSourceRow: originals[0]?.source_json, publicationDisposition: 'withheld/v1' }) }) },
    ]);
    const archives = (await engine.query<{ recovery_data: Record<string, unknown> }>("SELECT recovery_data FROM archimancy_migration_history WHERE migration_kind = 'native-recovery' AND migration_key = 'snapshot:beta-one'")).rows;
    expect(archives).toEqual([{ recovery_data: expect.objectContaining({ schemaVersion: 'archimancy.recoveredData/v1alpha1', originalSourceRow: originals[1]?.source_json }) }]);
    expect(String(archives[0]?.recovery_data.originalSourceRow)).toContain('1234567890123456789012.12345678');
    expect(String(archives[0]?.recovery_data.originalSourceRow)).toContain('2026-09-28T12:00:00.123456+00:00');
    const history = (await engine.query("SELECT * FROM archimancy_migration_history WHERE migration_kind LIKE 'native-%' ORDER BY migration_kind,migration_key")).rows;
    if (mode === 'tables') {
      for (const [ddl, error] of [
        ["DELETE FROM archimancy_migration_history WHERE migration_kind = 'native-table' AND source_key LIKE '%old_snapshot_empty%'", 'TABLE_MARKER_MISSING'],
        ["UPDATE archimancy_migration_history SET recovery_data = recovery_data || '{\"structuralJson\":\"corrupted\"}'::jsonb WHERE migration_kind = 'native-table'", 'TABLE_ARCHIVE_MISMATCH'],
        ["UPDATE archimancy_migration_history SET digest = 'sha256:' || repeat('0',64) WHERE migration_kind = 'native-snapshot'", 'COMPLETION_CONFLICT'],
        ['CREATE TABLE old_snapshot_rows (id text PRIMARY KEY)', 'RETIRED_TABLE_RESURRECTED'],
        ["DELETE FROM archimancy_command_results WHERE scope IN (SELECT scope FROM archimancy_command_inbox WHERE model = 'Beta')", 'RETIRED_TARGET_CORRESPONDENCE_REQUIRED'],
      ]) {
        const reads = authoredSourceReads;
        await refusalWithOwningRollback(ddl ?? '', error ?? '');
        expect(authoredSourceReads).toBe(reads);
        expect((await engine.query("SELECT * FROM archimancy_migration_history WHERE migration_kind LIKE 'native-%' ORDER BY migration_kind,migration_key")).rows).toEqual(history);
      }
    }
    const incompleteRequest = await issue(2);
    await engine.transaction(async transaction => {
      await transaction.exec("DELETE FROM archimancy_migration_history WHERE migration_kind = 'native-snapshot'");
      const transactionSql: ApplicationPostgresSql = { ...sql, async unsafe(query, parameters = []) { return (await transaction.query<Record<string, unknown>>(query, [...parameters])).rows; },
        async begin(work) { return work({ async unsafe(query, parameters = []) { return (await transaction.query<Record<string, unknown>>(query, [...parameters])).rows; }, json: value => JSON.stringify(value) }); } };
      // Existing outer transaction is a real rollback fence for corrupt-history
      // diagnostics, not an alternate migration/authority implementation.
      await expect(participant.executeMigrationPhase({ ...incompleteRequest, sql: transactionSql })).rejects.toThrow('COMPLETION_MISSING');
      throw new Error('Restore diagnostic history by owning rollback.');
    }).catch(error => { expect(error.message).toBe('Restore diagnostic history by owning rollback.'); });
    expect((await participant.executeMigrationPhase(await issue(2))).replayed).toBe(true);
    await engine.close(); engine = new PGlite(databasePath);
    await engine.exec('SET ROLE snapshot_executor');
    const retiredReads = authoredSourceReads;
    expect(await participant.executeMigrationPhase(await issue(3))).toMatchObject({ replayed: true, completionDigest: result.completionDigest });
    expect(authoredSourceReads).toBe(retiredReads);
    expect((await engine.query("SELECT * FROM archimancy_migration_history WHERE migration_kind LIKE 'native-%' ORDER BY migration_kind,migration_key")).rows).toEqual(history);
    await engine.query("UPDATE archimancy_migration_history SET recovery_data = recovery_data || '{\"originalSourceRow\":\"corrupted\"}'::jsonb WHERE migration_key = 'snapshot:beta-one' AND migration_kind = 'native-recovery'");
    await expect(participant.executeMigrationPhase(await issue(4))).rejects.toThrow('SOURCE_ROW_MISMATCH');
  } finally { await engine.close(); await rm(root, { recursive: true, force: true }); }
}, 120_000);
