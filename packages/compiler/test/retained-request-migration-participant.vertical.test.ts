// typecast-file-boundary: the imported temporary ESM is emitted by the owning compiler and bundled from its exact public runtime imports.
// Keep retained private requests in their own existing Vitest worker boundary:
// generated ESM graphs are retained by Node, so they must not accumulate with
// the separate historical-fact/compiler-registration suite.
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { ApplicationPostgresMigrationPhase } from '@archimancy/archimancy/processor-runtime';
import { applicationOperationId, canonicalJsonV1String, createApplicationAdmissionContextV1, withApplicationAdmissionExecutionV1 } from '@archimancy/core';
import { applicationNotificationDeliveryState } from '@archimancy/notifications';
import { applicationInternalOperationInputDigest, createApplicationOperationAuthorityRuntime, encodeApplicationInternalOperationInvocation } from '@archimancy/operations';
import { PGlite } from '@electric-sql/pglite';
import { generateDrizzleJson, generateMigration } from 'drizzle-kit/api';
import { build } from 'esbuild';
import { expect, it } from 'vitest';
import type { ApplicationPostgresSql, ApplicationPostgresTransactionSql } from '../../archimancy/src/postgres-runtime-contract.js';
import { applicationAdmittedContextDigest } from '../../archimancy/src/relational-runtime.js';
import { emitGeneratedApplicationMigrationParticipant } from '../src/application-migrations/index.js';
import { applicationFrameworkMigrationReceiptSql, applicationMigrationHistorySql, applicationMigrationReceiptSql, frameworkMigrationSql, sha256 } from '../src/application-migrations/script.js';
import { compileApplicationOperationCatalog } from '../src/application-operations/index.js';
import { archimancyWorkspaceSourcePlugin } from '../src/bundling/index.js';
import { generatedRuntimeNodePaths } from '../src/node-module-resolution.js';
import { discoverApplicationGraph } from '../src/pipeline/index.js';
import { fixtureRelationalSchema } from './fixtures/retained-notification-participant.js';

it.each(['pending', 'unknown'] as const)('recovers or refuses the actual private request under generated phase authority, with atomic refusals and reopen (%s)', async sourceState => {
  const discovered = await discoverApplicationGraph(new URL('./fixtures/retained-notification-participant.ts', import.meta.url).pathname, 'composition');
  if (!discovered.ok) throw new Error(discovered.error.message);
  const graph = discovered.value;
  const binding = graph.nodes.find(node => node.kind === 'streamProcessor' && node.operationBindings?.some(value => value.operation.model === 'NotificationRequest' && value.operation.operation === 'create'));
  const model = graph.nodes.find(node => node.kind === 'model' && node.name === 'NotificationRequest');
  const operationBinding = binding?.kind === 'streamProcessor' ? binding.operationBindings?.find(value => value.operation.model === 'NotificationRequest' && value.operation.operation === 'create') : undefined;
  if (binding?.kind !== 'streamProcessor' || !operationBinding || model?.kind !== 'model' || !model.runtime) throw new Error('Expected the actual maintained request operation.');
  const root = await mkdtemp(join(tmpdir(), 'archimancy-admitted-retained-request-'));
  const databasePath = join(root, 'database');
  let engine = new PGlite(databasePath);
  let mutation: 'none' | 'abort' | 'revoke' | 'source-attempt' | 'retirement-revoke' | 'after-delete-abort' = 'none';
  let injected = false;
  let authority: ReturnType<typeof createApplicationOperationAuthorityRuntime>;
  let grant: Awaited<ReturnType<ReturnType<typeof createApplicationOperationAuthorityRuntime>['assignGrant']>>;
  const sql: ApplicationPostgresSql = {
    async unsafe(query, parameters = []) { return (await engine.query<Record<string, unknown>>(query, [...parameters])).rows; },
    async begin(work) {
      return engine.transaction(async connection => {
        // A genuine non-superuser role exercises the emitted FORCE RLS policy.
        // Its database privileges are not an application administrative grant.
        await connection.exec('SET LOCAL ROLE recovery_fixture');
        const transaction: ApplicationPostgresTransactionSql = {
          async unsafe(query, parameters = []) {
            if (!injected && (mutation === 'abort' || mutation === 'revoke' || mutation === 'source-attempt') && query.includes('retained_request_sources') && query.startsWith('SELECT') && !query.includes('source_json')) {
              injected = true;
              if (mutation === 'abort') throw new Error('Interrupted retained request handler await.');
              if (mutation === 'source-attempt') await connection.exec('UPDATE retained_request_sources SET attempts = 1');
              else await authority.withinTransaction(transaction, () => authority.revokeGrant(grant.id, 'Revoked at the actual retained request await.'));
            }
            if (!injected && mutation === 'retirement-revoke' && query.startsWith('DELETE FROM') && query.includes('retained_request_sources')) {
              injected = true;
              await authority.withinTransaction(transaction, () => authority.revokeGrant(grant.id, 'Revoked at the exact source retirement effect.'));
            }
            const result = (await connection.query<Record<string, unknown>>(query, [...parameters])).rows;
            if (!injected && mutation === 'after-delete-abort' && query.startsWith('DELETE FROM') && query.includes('retained_request_sources')) {
              injected = true;
              throw new Error('Interrupted after actual source DELETE.');
            }
            return result;
          }, json: value => JSON.stringify(value),
        };
        return work(transaction);
      });
    }, json: value => JSON.stringify(value), async end() {},
  };
  try {
    const schemaSql = (await generateMigration(generateDrizzleJson({}), generateDrizzleJson({ ...fixtureRelationalSchema(), applicationNotificationDeliveryState }))).join('\n');
    const source = { key: '0000.sql', sql: schemaSql, digest: sha256(`application\0${'0000.sql'}\0${schemaSql}`) };
    await engine.transaction(async connection => {
      await connection.exec(applicationMigrationHistorySql());
      await connection.exec(source.sql);
      await connection.exec(applicationMigrationReceiptSql('real-schema-preparation', source));
    });
    const framework = frameworkMigrationSql(graph.nodes.filter(node => node.kind === 'model'));
    const frameworkDigest = sha256(`framework\0${framework}`);
    await engine.transaction(async connection => {
      await connection.exec(framework);
      await connection.exec(applicationFrameworkMigrationReceiptSql('real-framework-preparation', frameworkDigest));
    });
    const original = { id: 'old-private-request', scope: 'workspace-one', key: 'old-private-key', email: 'synthetic@example.invalid', subject: 'Original subject', text: 'Original private body' };
    const input = { id: original.id, idempotencyKey: original.key, recipientEmail: original.email, subject: original.subject, text: original.text, tags: {}, state: 'pending', attempts: 0 };
    await engine.query('INSERT INTO retained_request_sources (id, principal_scope, idempotency_key, recipient_email, subject, text, state, original, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::timestamptz)',
      [original.id, original.scope, original.key, original.email, original.subject, original.text, sourceState, JSON.stringify(original), '2026-09-28T12:00:00.123456Z']);
    const sourceRows = (await engine.query<{ source_json: string; original_body: string }>('SELECT to_jsonb(source_row)::text AS source_json, original::text AS original_body FROM retained_request_sources source_row')).rows;
    const sourceRow = sourceRows[0];
    if (!sourceRow) throw new Error('Expected committed synthetic retained request.');
    // A row-bound receipt cannot become permission to delete another scope.
    await engine.query('INSERT INTO retained_request_sources (id, principal_scope, idempotency_key, recipient_email, subject, text, state, original, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7,$8::jsonb,$9::timestamptz)',
      ['foreign-private-request', 'workspace-other', 'foreign-private-key', 'foreign@example.invalid', 'Foreign subject', 'Foreign private body', 'pending', '{}', '2026-09-28T12:00:00.654321Z']);
    const neighbor = (await engine.query('SELECT to_jsonb(source_row)::text AS source_json FROM retained_request_sources source_row WHERE id = $1', ['foreign-private-request'])).rows;
    const auditSource = async () => (await engine.query('SELECT to_jsonb(source_row)::text AS source_json, original::text AS original_body FROM retained_request_sources source_row WHERE id = $1', [original.id])).rows;
    const declaration: Omit<ApplicationPostgresMigrationPhase, 'moduleDigest'> = {
      schemaVersion: 'archimancy.postgresMigrationPhase/v1alpha1', application: graph.metadata.name,
      key: 'private-request-conversion', lockScope: `${graph.metadata.name}:${model.runtime.authorityName ?? model.runtime.database}`,
      providerNodeId: model.runtime.providerNodeId ?? model.runtime.clusterName ?? '', authorityName: model.runtime.authorityName ?? model.runtime.database,
      artifactDigest: sha256(source.sql), mappingDigest: sha256(canonicalJsonV1String(input)), frameworkDigest,
      preparationSources: [{ key: source.key, digest: source.digest }], operationId: applicationOperationId({ domain: 'models', owner: operationBinding.operation.model, operation: operationBinding.operation.name }), audience: 'private-request-migration',
      source: { key: source.key, digest: source.digest, schema: 'public', table: 'retained_request_sources', identityColumn: 'id', identity: original.id,
        rowDigestFormat: 'postgres-jsonb-text/v1', rowDigest: sha256(sourceRow.source_json) },
      fact: { eventId: 'notification.retained.v1', idColumn: 'id', recordedAtColumn: 'created_at', bodyColumn: 'original', bodyFormat: 'postgres-jsonb-text/v1', publicationDisposition: 'withheld/v1' },
      retirement: { policy: 'source-row-after-correspondence/v1' },
    };
    const { sourcePath } = await emitGeneratedApplicationMigrationParticipant({ graph, database: binding.database, operationBindings: [operationBinding], phase: declaration, outDir: root });
    const output = join(root, 'participant.mjs');
    await build({ entryPoints: [sourcePath], outfile: output, bundle: true, platform: 'node', format: 'esm', target: 'node22',
      nodePaths: [...generatedRuntimeNodePaths()], plugins: [archimancyWorkspaceSourcePlugin()] });
    // static-import-exception: execute the actual compiler-bound request phase, with no callback/authority override.
    const participant = await import(pathToFileURL(output).href) as {
      migrationPhaseBinding(): ApplicationPostgresMigrationPhase;
      executeMigrationPhase(options: object): Promise<{ replayed: boolean }>;
    };
    const phase = participant.migrationPhaseBinding();
    const catalog = compileApplicationOperationCatalog(graph);
    await engine.exec('CREATE ROLE recovery_fixture NOSUPERUSER NOBYPASSRLS; GRANT USAGE ON SCHEMA public TO recovery_fixture; GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO recovery_fixture; GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO recovery_fixture;');
    authority = createApplicationOperationAuthorityRuntime({ application: graph.metadata.name, catalog, sql, schemaMode: 'verify' });
    const active = await authority.prepare();
    const identity = { id: 'identity:administrator', kind: 'human' as const, issuer: 'unit-identity-provider', subject: 'administrator' };
    grant = await authority.assignGrant({ apiVersion: 'archimancy.grant/v1alpha1', id: 'grant:retained-request', origin: 'application', identity,
      operationIds: [phase.operationId], scope: { kind: 'all' }, audiences: [phase.audience], transports: ['control-plane'],
      issuedBy: { id: 'identity:owner', kind: 'human', issuer: 'unit-identity-provider', subject: 'owner' },
      catalogRevision: active.revision, authorityRevision: await authority.authorityRevision(), createdAt: new Date().toISOString() });
    expect((await engine.query("SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'recovery_fixture'")).rows).toEqual([{ rolsuper: false, rolbypassrls: false }]);
    const contextSecret = 'selected-retained-request-context-secret';
    const admissionSecret = 'retained-request-invocation-signing-at-least-32-bytes';
    const issue = async (scope = original.scope, candidate = input, attempt = 1, boundPhase = phase) => {
      const trustedContext = { principalScope: scope };
      const trustedContextDigest = applicationAdmittedContextDigest({ values: trustedContext, digestSecret: contextSecret });
      const principal = await authority.admitPrincipal({ id: `principal:${scope}`, identity, audience: [phase.audience], authenticationMethod: 'unit-identity-provider' }, trustedContextDigest);
      const request = { phase: { ...boundPhase, source: { ...boundPhase.source } }, input: candidate, targetKey: original.id, idempotencyKey: 'current-request-recovery', attempt };
      const inputDigest = applicationInternalOperationInputDigest(request);
      const authorization = await authority.authorize({ principal, operationId: phase.operationId, target: { kind: 'all' }, audience: phase.audience,
        transport: 'control-plane', inputDigest, trustedContextDigest });
      if (!authorization.allowed) throw new Error(authorization.code);
      const now = new Date(); const expiresAt = new Date(now.getTime() + 60_000).toISOString();
      const admission = { principal, trustedContext };
      const admissionToken = encodeApplicationInternalOperationInvocation(admissionSecret, {
        apiVersion: 'archimancy.internalOperation/v1alpha1', id: 'current-request-conversion', operationId: phase.operationId,
        operationVersion: authorization.receipt.operationVersion, inputDigest, audience: phase.audience,
        source: { transport: 'control-plane', workloadId: 'selected-request-migration' }, admission, authorizationReceipt: authorization.receipt,
        context: withApplicationAdmissionExecutionV1(createApplicationAdmissionContextV1({ admission, operation: { id: phase.operationId, transport: 'control-plane' }, correlationId: 'current-request-conversion' }),
          { authorizationReceipt: authorization.receipt, deadline: expiresAt, delivery: { id: 'current-request-conversion', source: 'archimancy://internal-operation/selected-request-migration' } }),
        issuedAt: now.toISOString(), expiresAt,
      });
      return { sql, admissionSecret, admissionToken, contextSecret, input: candidate, targetKey: original.id, idempotencyKey: 'current-request-recovery', attempt };
    };
    if (sourceState === 'unknown') {
      // This phase genuinely admits/pins the unknown source; refusal must come
      // from the captured owning request policy, not a stale source digest.
      await expect(participant.executeMigrationPhase(await issue())).rejects.toThrow('Uncorroborated retained outcome');
      expect((await engine.query('SELECT id FROM archimancy_notification_requests')).rows).toEqual([]);
      expect((await engine.query("SELECT * FROM archimancy_migration_history WHERE migration_kind IN ('native-fact', 'native-recovery')")).rows).toEqual([]);
      expect((await engine.query('SELECT id FROM archimancy_event_outbox')).rows).toEqual([]);
      expect(await auditSource()).toEqual(sourceRows);
      return;
    }
    await expect(participant.executeMigrationPhase(await issue('workspace-other'))).rejects.toThrow('SOURCE_ROW_MISMATCH');
    for (const candidate of [{ ...input, text: 'Changed private body' }, { ...input, attempts: 1 }]) {
      await expect(participant.executeMigrationPhase(await issue(original.scope, candidate))).rejects.toThrow(/mismatch|fabricate/);
      expect((await engine.query('SELECT id FROM archimancy_notification_requests')).rows).toEqual([]);
    }
    for (const corruptEventContract of ['name', 'version']) {
      await expect(participant.executeMigrationPhase(await issue(original.scope, { ...input, tags: { corruptEventContract } })))
        .rejects.toThrow('recovery-event-contract-mismatch');
      for (const table of ['archimancy_notification_requests', 'archimancy_command_inbox', 'archimancy_command_results', 'archimancy_event_outbox']) {
        expect((await engine.query(`SELECT * FROM ${table}`)).rows).toEqual([]);
      }
      expect((await engine.query("SELECT * FROM archimancy_migration_history WHERE migration_kind IN ('native-fact', 'native-recovery', 'native-retirement')")).rows).toEqual([]);
      expect(await auditSource()).toEqual(sourceRows);
    }
    for (const failure of ['abort', 'revoke', 'source-attempt', 'retirement-revoke', 'after-delete-abort'] as const) {
      mutation = failure; injected = false;
      await expect(participant.executeMigrationPhase(await issue())).rejects.toThrow(failure === 'abort' ? 'Interrupted retained request handler await' : failure === 'source-attempt' ? 'Uncorroborated retained provider outcome' : failure === 'after-delete-abort' ? 'Interrupted after actual source DELETE' : 'AUTHORIZATION_GRANT_REVOKED');
      expect(injected).toBe(true);
      for (const table of ['archimancy_notification_requests', 'archimancy_command_inbox', 'archimancy_command_results', 'archimancy_event_outbox']) {
        expect((await engine.query(`SELECT * FROM ${table}`)).rows).toEqual([]);
      }
      expect((await engine.query("SELECT * FROM archimancy_migration_history WHERE migration_kind IN ('native-fact', 'native-recovery', 'native-retirement')")).rows).toEqual([]);
      expect(await auditSource()).toEqual(sourceRows);
    }
    mutation = 'none';
    const options = await issue();
    expect((await participant.executeMigrationPhase(options)).replayed).toBe(false);
    expect((await engine.query('SELECT id, idempotency_key, principal_scope, recipient_email, subject, text, state, attempts, provider_message_id FROM archimancy_notification_requests')).rows)
      .toEqual([{ id: original.id, idempotency_key: original.key, principal_scope: original.scope, recipient_email: original.email, subject: original.subject, text: original.text, state: 'pending', attempts: 0, provider_message_id: null }]);
    const facts = (await engine.query<Record<string, unknown>>('SELECT id, envelope, payload, published_at FROM archimancy_event_outbox ORDER BY id')).rows;
    expect(facts.find(value => value.id === original.id)).toMatchObject({ id: original.id, published_at: null, payload: { id: original.id, idempotencyKey: original.key },
      envelope: { id: original.id, recordedAt: '2026-09-28T12:00:00.123456+00:00', causationId: 'current-request-conversion',
        recovery: { originalBody: sourceRow.original_body, originalBodyDigest: sha256(sourceRow.original_body), originalSourceRow: sourceRow.source_json, publicationDisposition: 'withheld/v1' } } });
    expect(await auditSource()).toEqual([]);
    await expect(participant.executeMigrationPhase(await issue('workspace-other', input, 4))).rejects.toThrow('CORRESPONDENCE_CONFLICT');
    const retired = (await engine.query<{ digest: string }>("SELECT digest FROM archimancy_migration_history WHERE migration_kind = 'native-retirement'")).rows;
    expect(retired).toHaveLength(1);
    expect((await participant.executeMigrationPhase(await issue(original.scope, input, 2))).replayed).toBe(true);
    await engine.close(); engine = new PGlite(databasePath);
    expect((await participant.executeMigrationPhase(await issue(original.scope, input, 3))).replayed).toBe(true);
    expect((await engine.query('SELECT id, envelope, payload, published_at FROM archimancy_event_outbox ORDER BY id')).rows).toEqual(facts);
    expect(await auditSource()).toEqual([]);
    await engine.query("UPDATE archimancy_migration_history SET digest = $1 WHERE migration_kind = 'native-retirement'", [sha256('corrupted-retirement-marker')]);
    await expect(participant.executeMigrationPhase(await issue(original.scope, input, 4))).rejects.toThrow('RETIREMENT_CORRESPONDENCE_CONFLICT');
    await engine.query("UPDATE archimancy_migration_history SET digest = $1 WHERE migration_kind = 'native-retirement'", [retired[0]?.digest]);
    const archived = facts.find(value => value.id === original.id);
    await engine.query("UPDATE archimancy_event_outbox SET envelope = jsonb_set(envelope, '{recovery,originalSourceRow}', '\"tampered\"'::jsonb) WHERE id = $1", [original.id]);
    await expect(participant.executeMigrationPhase(await issue(original.scope, input, 5))).rejects.toThrow('SOURCE_ROW_MISMATCH');
    await engine.query('UPDATE archimancy_event_outbox SET envelope = $1::jsonb WHERE id = $2', [JSON.stringify(archived?.envelope), original.id]);
    expect((await participant.executeMigrationPhase(await issue(original.scope, input, 6))).replayed).toBe(true);
    const retirementRecord = (await engine.query<{ digest: string; name: string; source_key: string; source_digest: string }>("SELECT digest, name, source_key, source_digest FROM archimancy_migration_history WHERE migration_kind = 'native-retirement'")).rows[0];
    if (!retirementRecord) throw new Error('Expected actual owning retirement record.');
    await engine.exec("DELETE FROM archimancy_migration_history WHERE migration_kind = 'native-retirement'");
    await expect(participant.executeMigrationPhase(await issue(original.scope, input, 7))).rejects.toThrow('SOURCE_ROW_MISMATCH');
    await engine.query("INSERT INTO archimancy_migration_history (digest, name, migration_kind, migration_key, source_key, source_digest) VALUES ($1,$2,'native-retirement',$3,$4,$5)",
      [retirementRecord.digest, retirementRecord.name, phase.key, retirementRecord.source_key, retirementRecord.source_digest]);
    expect((await participant.executeMigrationPhase(await issue(original.scope, input, 8))).replayed).toBe(true);
    expect((await engine.query('SELECT id, envelope, payload, published_at FROM archimancy_event_outbox ORDER BY id')).rows).toEqual(facts);
    expect((await engine.query('SELECT to_jsonb(source_row)::text AS source_json FROM retained_request_sources source_row WHERE id = $1', ['foreign-private-request'])).rows).toEqual(neighbor);
  } finally { await engine.close(); await rm(root, { recursive: true, force: true }); }
}, 120_000);
