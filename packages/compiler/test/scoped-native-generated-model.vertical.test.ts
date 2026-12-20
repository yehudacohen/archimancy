// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, applicationGraphFor, Database, postgres, TransactionalDatabase, trustedContext } from '@archimancy/archimancy';
import type { ApplicationOperationContract } from '@archimancy/client';
import { type ApplicationProfileProviderSelectionContract, canonicalJsonV1String, type JsonObject, type JsonValue } from '@archimancy/core';
import { applicationPostgresFrameworkFunctions, applicationPostgresFrameworkTables } from '@archimancy/deployment-contract';
import { createDisposablePostgresExecutionRuntime, createDisposablePostgresProviderAuthority } from '@archimancy/testing';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { describe, expect, it } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { captureApplicationProfileProviderAuthority, grantApplicationProfileAuthority } from '../../archimancy/src/application-profile-authority-registry.js';
import { emitGeneratedApplicationMigrations } from '../src/application-migrations/index.js';
import { application, createRecord, deleteRecord, graph, plan, Record, updateRecord } from './fixtures/scoped-native-generated/app.js';

const sha256 = (value: string) => `sha256:${createHash('sha256').update(value).digest('hex')}`;
const isJsonObject = (value: JsonValue): value is JsonObject => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const recordQuery: ApplicationOperationContract = {
  apiVersion: 'archimancy.operation/v1alpha1', kind: 'applicationOperation', id: 'neutral.scoped.records',
  model: 'Record', name: 'neutral.scoped.records', operation: 'query', transport: 'query',
};
const auditQuery: ApplicationOperationContract = { ...recordQuery, id: 'neutral.scoped.audits', model: 'Audit', name: 'neutral.scoped.audits' };

describe('source-generated trusted-context scoped scalar identity', () => {
  it('rejects missing/foreign scope and invalid table declarations before registering an executable', () => {
    const createBinding = createRecord;
    const updateBinding = updateRecord;
    const deleteBinding = deleteRecord;
    if (!createBinding || !updateBinding || !deleteBinding) throw new Error('Expected generated native command bindings.');
    const input = { opaqueId: 'same', label: 'neutral' };
    const route = (scope: string) => createBinding.route(input, 'delivery-a', { trustedContext: { scope } }).targetKey;
    expect(route('scope-a')).not.toBe(route('scope-b'));
    expect(route('scope-a')).toBe(route('scope-a'));
    expect(() => createBinding.route(input, 'delivery-a')).toThrow(/requires admitted scope/u);
    expect(() => createBinding.route({ ...input, id: 'fabricated' }, 'delivery-a', { trustedContext: { scope: 'scope-a' } })).toThrow(/no caller-supplied id/u);
    expect(() => createBinding.route(input, 'delivery-a', { trustedContext: { foreign: 'scope-a' } })).toThrow(/requires admitted scope/u);
    const key = route('scope-a');
    expect(updateBinding.route({ identity: key, patch: { label: 'edited' } }, 'update-a').targetKey).toBe(key);
    expect(deleteBinding.route({ identity: key }, 'delete-a').targetKey).toBe(key);
    expect(() => updateBinding.route({ identity: key, patch: { opaqueId: 'different' } }, 'update-a')).toThrow(/cannot change identity/u);
    expect(() => updateBinding.route({ identity: key, patch: { scope: 'scope-b' } }, 'update-a')).toThrow(/cannot change identity/u);
    expect(() => deleteBinding.route({ identity: 'same' }, 'delete-a')).toThrow(/canonical scoped key/u);
    expect(() => Record.insert({ opaqueId: 'same', label: 'direct' })).toThrow(/requires generated create/u);
    expect(() => Record.edit(key, async () => undefined)).toThrow(/requires generated update/u);

    const bare = pgTable('neutral_scoped_invalid', { id: text('id').primaryKey(), opaqueId: text('opaque_id').notNull() });
    const subject = app('neutral-invalid-scoped');
    const requirement = TransactionalDatabase.named('records');
    const scope = trustedContext('scope', { schema: type('string') });
    const access = postgres.rls({ context: scope, column: 'opaqueId' });
    const implementation = Database.postgres.local({ access });
    const provider = subject.provide(requirement, implementation);
    const missingPolicy = subject.provide(TransactionalDatabase.named('missing-policy'), Database.postgres.local());
    expect(() => subject.database.bind('missing-policy', { provider: missingPolicy, schema: { bare }, access }))
      .toThrow(/requires provider-declared required trusted-context\/RLS access/u);
    const database = subject.database.bind('records', { provider, schema: { bare }, access });
    expect(() => subject.model(bare, { database, identityPolicy: {
      apiVersion: 'archimancy.scopedScalarIdentity/v1alpha1', kind: 'trusted-context-opaque', context: 'foreign', opaqueProperty: 'opaqueId',
    } })).toThrow(/same required PostgreSQL trusted-context/u);
    expect(() => subject.model(bare, { database, access: 'global', identityPolicy: {
      apiVersion: 'archimancy.scopedScalarIdentity/v1alpha1', kind: 'trusted-context-opaque', context: 'scope', opaqueProperty: 'opaqueId',
    } })).toThrow(/same required PostgreSQL trusted-context/u);
  });

  it('uses the same canonical key for emitted migration, participant, readback, replay and conflict across two admitted scopes', async () => {
    if (!graph || !createRecord) throw new Error('Expected source-generated graph and command binding.');
    const root = await mkdtemp(join(tmpdir(), 'archimancy-scoped-native-'));
    try {
      const [emitted] = await emitGeneratedApplicationMigrations({ graph, implementationPlan: plan,
        entrypoint: fileURLToPath(new URL('./fixtures/scoped-native-generated/app.ts', import.meta.url)), outDir: join(root, 'emitted') });
      if (!emitted?.postgresMigration) throw new Error('Expected compiler-emitted PostgreSQL migration.');
      const sql = await readFile(emitted.sourcePath, 'utf8');
      expect(sql).toContain('CREATE POLICY');
      expect(sql).toContain('neutral_scoped_records');
      expect(sql).toContain('neutral_scoped_audits');
      const selected = plan.implementations.find(implementation => implementation.id === emitted.postgresMigration?.databaseAuthority.implementationId);
      if (!selected || !isJsonObject(selected.configuration)) throw new Error('Expected selected concrete local provider.');
      const credentials = selected.configurationSources.filter(source => source.kind === 'secret').map(source => source.reference);
      const providerNodeId = emitted.postgresMigration.databaseAuthority.providerNodeId;
      const selection: ApplicationProfileProviderSelectionContract = {
        apiVersion: 'archimancy.profileProvider/v1alpha1', profileId: 'local',
        descriptor: { apiVersion: 'archimancy.profile/v1alpha1', id: 'local', application: graph.metadata.name,
          discriminator: 'profile', schemaRevision: 'v1', variants: ['local', 'remote'], installationIdentity: 'neutral-scoped' },
        qualification: { apiVersion: 'archimancy.providerQualification/v1alpha1', capability: 'TransactionalDatabase',
          name: 'records', compatibilityRevision: 'v1', key: 'TransactionalDatabase@v1:records' },
        branches: [{ variant: 'local', implementation: selected.id, config: selected.configuration,
          credentialReferences: credentials, resources: [providerNodeId], provenance: 'application' },
          { variant: 'remote', implementation: 'implementation:remote:TransactionalDatabase', credentialReferences: ['secret/remote'],
            resources: ['provider.database.remote'], provenance: 'application' }],
        transitions: [], selectedBy: 'profile', inactiveBranches: 'plan-only',
      };
      const owner = {}; const subject = {};
      captureApplicationProfileProviderAuthority(owner, providerNodeId, selection);
      grantApplicationProfileAuthority(owner, subject);
      const authority = createDisposablePostgresProviderAuthority({
        apiVersion: 'archimancy.disposablePostgresBinding/v1alpha1', profile: 'local', variant: 'local',
        providerNodeId, authorityName: emitted.postgresMigration.databaseAuthority.authorityName,
        implementationId: selected.id, configurationDigest: emitted.postgresMigration.databaseAuthority.configurationDigest,
        runtimeAdapter: emitted.postgresMigration.databaseAuthority.runtimeAdapter,
        secretDigest: sha256(canonicalJsonV1String(credentials)),
      }, { profileAuthority: { selection, subject, providerNodeId }, expiresAt: '2099-01-01T00:00:00.000Z' });
      const runtime = await createDisposablePostgresExecutionRuntime({
        application: graph.metadata.name, applicationDigest: sha256('neutral-scoped-source'), authority,
        parentDirectory: root, migration: { artifact: emitted.postgresMigration, sql },
        principals: [
          { token: 'alpha', principalId: 'alpha', workspaceId: 'workspace-alpha', commandPrincipal: testApplicationPrincipal('alpha'), trustedContextValues: { scope: 'scope-a' } },
          { token: 'beta', principalId: 'beta', workspaceId: 'workspace-beta', commandPrincipal: testApplicationPrincipal('beta'), trustedContextValues: { scope: 'scope-b' } },
        ],
        generatedModels: [{ operationId: 'Record.create', operation: Record.create, composition: application.composition },
          { operationId: 'Record.update', operation: Record.update, composition: application.composition },
          { operationId: 'Record.delete', operation: Record.delete, composition: application.composition }],
        queries: [{ operationId: recordQuery.id, handle: (_input, context) => context.database.select({
          table: 'neutral_scoped_records', columns: ['id', 'opaque_id', 'scope', 'label'], orderBy: [{ column: 'id' }],
        }) }, { operationId: auditQuery.id, handle: (_input, context) => context.database.select({
          table: 'neutral_scoped_audits', columns: ['id', 'record_id', 'scope', 'label'], orderBy: [{ column: 'id' }],
        }) }],
        databaseAccess: {
          tables: [
            ...applicationPostgresFrameworkTables.map(table => ({ schema: 'public', table, access: 'write' as const })),
            { schema: 'public', table: 'neutral_scoped_records', access: 'write' },
            { schema: 'public', table: 'neutral_scoped_audits', access: 'write' },
          ],
          functions: [...applicationPostgresFrameworkFunctions],
        },
      });
      try {
        runtime.bindRun({ runId: 'neutral-scoped', sourceRevision: 'source-v1', sourceDigest: sha256('neutral-scoped-source'),
          lease: { id: 'neutral-scoped-lease', scope: 'qualification/neutral-scoped', expiresAt: '2099-01-01T00:00:00.000Z' },
          artifacts: { sql: emitted.sqlDigest, model: sha256('Record.create') } });
        const create = (token: string, label: string, id: string, opaqueId = 'same') => runtime.runAs(token, () =>
          runtime.executeGeneratedModel('Record.create', { opaqueId, label }, { id }));
        const alpha = await create('alpha', 'first', 'alpha-first');
        const beta = await create('beta', 'second', 'beta-first');
        expect(alpha).toMatchObject({ replayed: false, model: { spec: { opaqueId: 'same', scope: 'scope-a', label: 'first' } } });
        expect(beta).toMatchObject({ replayed: false, model: { spec: { opaqueId: 'same', scope: 'scope-b', label: 'second' } } });
        const alphaKey = createRecord.route({ opaqueId: 'same', label: 'first' }, 'alpha-first', { trustedContext: { scope: 'scope-a' } }).targetKey;
        const betaKey = createRecord.route({ opaqueId: 'same', label: 'second' }, 'beta-first', { trustedContext: { scope: 'scope-b' } }).targetKey;
        expect(alphaKey).not.toBe(betaKey);
        expect(alpha.model.id).toBe(alphaKey);
        expect(beta.model.id).toBe(betaKey);
        expect(Reflect.get(alpha.model.spec, 'id')).toBe(alphaKey);
        expect(Reflect.get(beta.model.spec, 'id')).toBe(betaKey);
        const alphaRows = (await runtime.runAs('alpha', () => runtime.snapshotQuery(recordQuery, {}))).value as Array<{ id: string; opaque_id: string; scope: string }>;
        const betaRows = (await runtime.runAs('beta', () => runtime.snapshotQuery(recordQuery, {}))).value as Array<{ id: string; opaque_id: string; scope: string }>;
        expect(alphaRows).toMatchObject([{ id: alphaKey, opaque_id: 'same', scope: 'scope-a' }]);
        expect(betaRows).toMatchObject([{ id: betaKey, opaque_id: 'same', scope: 'scope-b' }]);
        const alphaAudits = (await runtime.runAs('alpha', () => runtime.snapshotQuery(auditQuery, {}))).value as Array<{ record_id: string; scope: string }>;
        const betaAudits = (await runtime.runAs('beta', () => runtime.snapshotQuery(auditQuery, {}))).value as Array<{ record_id: string; scope: string }>;
        expect(alphaAudits).toMatchObject([{ record_id: alphaKey, scope: 'scope-a' }]);
        expect(betaAudits).toMatchObject([{ record_id: betaKey, scope: 'scope-b' }]);
        const forgedInput = await runtime.runAs('alpha', () => runtime.executeGeneratedModel('Record.create',
          { opaqueId: 'forged-input', scope: 'scope-b', label: 'ignored input scope' }, { id: 'alpha-forged-input' }));
        expect(forgedInput.model.spec).toMatchObject({ opaqueId: 'forged-input', scope: 'scope-a' });
        await runtime.runAs('alpha', () => runtime.executeGeneratedModel('Record.delete',
          { identity: forgedInput.model.id }, { id: 'alpha-forged-cleanup' }));
        const edited = await runtime.runAs('alpha', () => runtime.executeGeneratedModel('Record.update',
          { identity: alphaKey, patch: { label: 'edited' } }, { id: 'alpha-edit' }));
        expect(edited).toMatchObject({ model: { id: alphaKey, spec: { opaqueId: 'same', scope: 'scope-a', label: 'edited' } } });
        await expect(runtime.runAs('beta', () => runtime.executeGeneratedModel('Record.update',
          { identity: alphaKey, patch: { label: 'foreign' } }, { id: 'beta-foreign-edit' }))).rejects.toMatchObject({
          code: 'archimancy-command-rejected', rejection: { name: 'targetMissing' },
        });
        await expect(runtime.runAs('beta', () => runtime.executeGeneratedModel('Record.delete',
          { identity: alphaKey }, { id: 'beta-foreign-delete' }))).rejects.toMatchObject({
          code: 'archimancy-command-rejected', rejection: { name: 'targetMissing' },
        });
        const replay = await create('alpha', 'first', 'alpha-first');
        expect(replay).toMatchObject({ replayed: true, model: { id: alphaKey } });
        await expect(create('alpha', 'conflict', 'alpha-conflict')).rejects.toMatchObject({
          code: 'archimancy-command-rejected', rejection: { name: 'targetExists' },
        });
        await expect(create('beta', 'reject', 'beta-reject', 'other')).rejects.toMatchObject({
          code: 'archimancy-command-rejected', rejection: { name: 'policyRejected' },
        });
        for (const field of ['mutate-opaque', 'mutate-scope', 'mutate-id']) {
          await expect(create('alpha', field, `alpha-${field}`, field)).rejects.toThrow(/archimancy-scoped-identity-invariant/u);
        }
        expect((await runtime.runAs('alpha', () => runtime.snapshotQuery(recordQuery, {}))).value).toMatchObject([{ id: alphaKey }]);
        expect((await runtime.runAs('alpha', () => runtime.snapshotQuery(auditQuery, {}))).value).toHaveLength(2);
        const deleted = await runtime.runAs('beta', () => runtime.executeGeneratedModel('Record.delete',
          { identity: betaKey }, { id: 'beta-delete' }));
        expect(deleted).toMatchObject({ deleted: true, model: { id: betaKey } });
        expect((await runtime.runAs('beta', () => runtime.snapshotQuery(recordQuery, {}))).value).toEqual([]);
        expect((await runtime.runAs('alpha', () => runtime.snapshotQuery(recordQuery, {}))).value).toMatchObject([{ id: alphaKey }]);
      } finally { expect(await runtime.teardown()).toMatchObject({ removed: true }); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
