import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app, applicationGraphFor, applicationModelCommandBindingForOperation, field, model, postgres, trustedContext } from '@archimancy/archimancy';
import type { ApplicationOperationContract } from '@archimancy/client';
import { type ApplicationProfileProviderSelectionContract, canonicalJsonV1String, type JsonObject, type JsonValue } from '@archimancy/core';
import { applicationPostgresFrameworkFunctions, applicationPostgresFrameworkTables } from '@archimancy/deployment-contract';
import { createDisposablePostgresExecutionRuntime, createDisposablePostgresProviderAuthority } from '@archimancy/testing';
import { type } from 'arktype';
import { describe, expect, it } from 'vitest';
import { applicationRelationalModelOptionsFor } from '../../archimancy/src/drizzle.js';
import { captureApplicationProfileProviderAuthority, grantApplicationProfileAuthority } from '../../archimancy/src/application-profile-authority-registry.js';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { emitGeneratedApplicationMigrations } from '../src/application-migrations/index.js';
import { application, createAudit, createRecord, deleteRecord, graph, plan, Record, updateRecord } from './fixtures/public-scoped-native-generated/app.js';

const sha256 = (value: string) => `sha256:${createHash('sha256').update(value).digest('hex')}`;
const isJsonObject = (value: JsonValue): value is JsonObject => Boolean(value && typeof value === 'object' && !Array.isArray(value));
const recordQuery: ApplicationOperationContract = {
  apiVersion: 'archimancy.operation/v1alpha1', kind: 'applicationOperation', id: 'neutral.public.scoped.records',
  model: 'Record', name: 'neutral.public.scoped.records', operation: 'query', transport: 'query',
};
const auditQuery: ApplicationOperationContract = { ...recordQuery, id: 'neutral.public.scoped.audits',
  model: 'Audit', name: 'neutral.public.scoped.audits' };

describe('public model() trusted-context scoped scalar identity admission', () => {
  it('propagates an immutable typed public declaration to generated native routing without caller scope authority', () => {
    const binding = createRecord;
    const update = updateRecord;
    const deletion = deleteRecord;
    if (!binding || !update || !deletion || !graph) throw new Error('Expected generated public model operations.');
    const declared = applicationRelationalModelOptionsFor(Record);
    expect(declared.identityPolicy).toMatchObject({ apiVersion: 'archimancy.scopedScalarIdentity/v1alpha1',
      context: 'scope', opaqueProperty: 'opaqueId' });
    expect(Object.isFrozen(declared.identityPolicy)).toBe(true);
    const route = (scope: string) => binding.route({ opaqueId: 'same', label: 'neutral' }, 'message-a', { trustedContext: { scope } }).targetKey;
    const a = route('scope-a'); const b = route('scope-b');
    expect(a).not.toBe(b);
    expect(a).toBe(route('scope-a'));
    expect(update.route({ identity: a, patch: { label: 'edited' } }, 'message-update').targetKey).toBe(a);
    expect(deletion.route({ identity: a }, 'message-delete').targetKey).toBe(a);
    expect(() => binding.route({ opaqueId: 'same', label: 'neutral' }, 'message-a')).toThrow(/requires admitted scope/u);
    expect(() => binding.route({ opaqueId: 'same', label: 'neutral', scope: 'scope-a', id: 'forged' }, 'message-a', { trustedContext: { scope: 'scope-a' } })).toThrow(/no caller-supplied id/u);
    expect(() => binding.route({ opaqueId: 'same', label: 'neutral' }, 'message-a', { trustedContext: { foreign: 'scope-a' } })).toThrow(/requires admitted scope/u);
    expect(() => update.route({ identity: a, patch: { opaqueId: 'forged' } }, 'message-update')).toThrow(/cannot change identity/u);
    expect(() => Record.insert({ opaqueId: 'same', label: 'direct' })).toThrow(/requires generated create/u);
    expect(() => Record.edit(a, async () => undefined)).toThrow(/requires generated update/u);
    const ordinary = createAudit;
    if (!ordinary) throw new Error('Expected ordinary scalar Audit route.');
    expect(ordinary.route({ id: 'ordinary-id', recordId: a, label: 'neutral' }, 'ordinary-message').targetKey).toBe('ordinary-id');
    expect(application.name).toBe('neutral-public-scoped-generated');
    expect(plan.implementations.length).toBeGreaterThan(0);
  });

  it('rejects invalid public identity admission before executable promotion', () => {
    const Scope = trustedContext('scope', { schema: type('string') });
    // typecast: This test-only literal preserves the public policy version/kind vocabulary for the fourth-argument model() overload without erasing a runtime type.
    const authored = { apiVersion: 'archimancy.scopedScalarIdentity/v1alpha1', kind: 'trusted-context-opaque',
      context: 'scope', opaqueProperty: 'opaqueId' } as const;
    const mutable = { ...authored };
    const captured = model('neutral_public_captured', {
      id: field.text('id').primaryKey().default(''), opaqueId: field.text('opaque_id').notNull(), scope: field.text('scope').notNull(),
    }, { identityPolicy: mutable });
    Reflect.set(mutable, 'context', 'foreign');
    expect(applicationRelationalModelOptionsFor(captured).identityPolicy?.context).toBe('scope');
    const extraConfig = model('neutral_public_extra_config', {
      id: field.text('id').primaryKey().default(''), opaqueId: field.text('opaque_id').notNull(), scope: field.text('scope').notNull(),
    }, () => [], { identityPolicy: authored });
    const extraSubject = app('neutral-public-extra-config');
    extraSubject.database.postgres('records', { schema: { extraConfig },
      access: postgres.rls({ context: Scope, column: 'scope' }),
    });
    const extraBinding = applicationModelCommandBindingForOperation(extraConfig.create);
    expect(extraBinding?.route({ opaqueId: 'opaque' }, 'extra-message', { trustedContext: { scope: 'scope-a' } }).targetKey)
      .toMatch(/^archimancy\.scoped-scalar\.v1:/u);
    const foreign = model('neutral_public_foreign', {
      id: field.text('id').primaryKey().default(''), opaqueId: field.text('opaque_id').notNull(), scope: field.text('scope').notNull(),
    }, { identityPolicy: { apiVersion: 'archimancy.scopedScalarIdentity/v1alpha1', kind: 'trusted-context-opaque',
      context: 'foreign', opaqueProperty: 'opaqueId' } });
    const subject = app('neutral-public-foreign');
    expect(() => subject.database.postgres('records', { schema: { foreign },
      access: postgres.rls({ context: Scope, column: 'scope' }),
    })).toThrow(/same required PostgreSQL trusted-context/u);
    const global = model('neutral_public_global', {
      id: field.text('id').primaryKey().default(''), opaqueId: field.text('opaque_id').notNull(), scope: field.text('scope').notNull(),
    }, { identityPolicy: { apiVersion: 'archimancy.scopedScalarIdentity/v1alpha1', kind: 'trusted-context-opaque',
      context: 'scope', opaqueProperty: 'opaqueId' }, access: 'global' });
    expect(() => app('neutral-public-global').database.postgres('records', { schema: { global },
      access: postgres.rls({ context: Scope, column: 'scope' }),
    })).toThrow(/same required PostgreSQL trusted-context/u);
    const nullableOpaque = model('neutral_public_nullable', {
      id: field.text('id').primaryKey().default(''), opaqueId: field.text('opaque_id'), scope: field.text('scope').notNull(),
    }, { identityPolicy: { apiVersion: 'archimancy.scopedScalarIdentity/v1alpha1', kind: 'trusted-context-opaque',
      context: 'scope', opaqueProperty: 'opaqueId' } });
    expect(() => app('neutral-public-nullable').database.postgres('records', { schema: { nullableOpaque },
      access: postgres.rls({ context: Scope, column: 'scope' }),
    })).toThrow(/distinct non-null text opaque property/u);
  });

  it('auto-promotes the public declaration through database.postgres(schema) into graph, generated route and same-source RLS SQL', async () => {
    const AutoRecord = model('neutral_public_scoped_records', {
      id: field.text('id').primaryKey().default(''), opaqueId: field.text('opaque_id').notNull(),
      scope: field.text('scope').notNull().default(''), label: field.text('label').notNull(),
    }, { name: 'Record', identityPolicy: { apiVersion: 'archimancy.scopedScalarIdentity/v1alpha1',
      kind: 'trusted-context-opaque', context: 'scope', opaqueProperty: 'opaqueId' } });
    const AutoAudit = model('neutral_public_scoped_audits', {
      id: field.text('id').primaryKey(), recordId: field.text('record_id').notNull(),
      scope: field.text('scope').notNull().default(''), label: field.text('label').notNull(),
    }, { name: 'Audit' });
    const direct = app('neutral-public-auto-scoped');
    const Scope = trustedContext('scope', { schema: type('string') });
    direct.database.postgres('records', { schema: { AutoRecord, AutoAudit },
      migrations: { path: './fixtures/public-scoped-native-generated/migrations' },
      access: postgres.rls({ context: Scope, column: 'scope' }),
    });
    const autoGraph = applicationGraphFor(direct.composition);
    if (!autoGraph) throw new Error('Expected auto-promoted public model graph.');
    const native = autoGraph.nodes.find(node => node.kind === 'model' && node.name === 'Record');
    expect(native?.kind === 'model' ? native.runtime?.nativeRelational?.identityPolicy : undefined).toMatchObject({
      context: 'scope', opaqueProperty: 'opaqueId',
    });
    const binding = applicationModelCommandBindingForOperation(AutoRecord.create);
    if (!binding) throw new Error('Expected auto-promoted public native create.');
    expect(binding.route({ opaqueId: 'opaque', label: 'neutral' }, 'message-auto', { trustedContext: { scope: 'scope-a' } }).targetKey)
      .toMatch(/^archimancy\.scoped-scalar\.v1:/u);
    const root = await mkdtemp(join(tmpdir(), 'archimancy-public-auto-migration-'));
    try {
      const [emitted] = await emitGeneratedApplicationMigrations({ graph: autoGraph,
        entrypoint: fileURLToPath(new URL('./public-scoped-native-generated.vertical.test.ts', import.meta.url)),
        outDir: join(root, 'emitted') });
      if (!emitted) throw new Error('Expected same-source generated native SQL for database.postgres(schema).');
      const sql = await readFile(emitted.sourcePath, 'utf8');
      expect(sql).toContain('CREATE POLICY');
      expect(sql).toContain('neutral_public_scoped_records');
      expect(sql).toContain('neutral_public_scoped_audits');
      expect(emitted.postgresMigration).toBeUndefined();
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('executes the public schema model through the emitted RLS migration, native callback and two registered provider scopes', async () => {
    const binding = createRecord;
    if (!graph || !binding) throw new Error('Expected public source-generated model command.');
    const root = await mkdtemp(join(tmpdir(), 'archimancy-public-scoped-native-'));
    try {
      const [emitted] = await emitGeneratedApplicationMigrations({ graph, implementationPlan: plan,
        entrypoint: fileURLToPath(new URL('./fixtures/public-scoped-native-generated/app.ts', import.meta.url)),
        outDir: join(root, 'emitted') });
      if (!emitted?.postgresMigration) throw new Error('Expected same-source emitted provider-native PostgreSQL migration.');
      const sql = await readFile(emitted.sourcePath, 'utf8');
      expect(sql).toContain('CREATE POLICY');
      expect(sql).toContain('neutral_public_scoped_records');
      expect(sql).toContain('neutral_public_scoped_audits');
      const selected = plan.implementations.find(implementation => implementation.id === emitted.postgresMigration?.databaseAuthority.implementationId);
      if (!selected || !isJsonObject(selected.configuration)) throw new Error('Expected selected concrete profile provider.');
      const credentials = selected.configurationSources.filter(source => source.kind === 'secret').map(source => source.reference);
      const providerNodeId = emitted.postgresMigration.databaseAuthority.providerNodeId;
      const selection: ApplicationProfileProviderSelectionContract = {
        apiVersion: 'archimancy.profileProvider/v1alpha1', profileId: 'local',
        descriptor: { apiVersion: 'archimancy.profile/v1alpha1', id: 'local', application: graph.metadata.name,
          discriminator: 'profile', schemaRevision: 'v1', variants: ['local', 'remote'], installationIdentity: 'neutral-public-scoped' },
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
        application: graph.metadata.name, applicationDigest: sha256('neutral-public-scoped-source'), authority,
        parentDirectory: root, migration: { artifact: emitted.postgresMigration, sql },
        principals: [
          { token: 'alpha', principalId: 'alpha', workspaceId: 'workspace-alpha', commandPrincipal: testApplicationPrincipal('alpha'), trustedContextValues: { scope: 'scope-a' } },
          { token: 'beta', principalId: 'beta', workspaceId: 'workspace-beta', commandPrincipal: testApplicationPrincipal('beta'), trustedContextValues: { scope: 'scope-b' } },
        ],
        generatedModels: [{ operationId: 'Record.create', operation: Record.create, composition: application.composition },
          { operationId: 'Record.update', operation: Record.update, composition: application.composition },
          { operationId: 'Record.delete', operation: Record.delete, composition: application.composition }],
        queries: [{ operationId: recordQuery.id, handle: (_input, context) => context.database.select({
          table: 'neutral_public_scoped_records', columns: ['id', 'opaque_id', 'scope', 'label'], orderBy: [{ column: 'id' }],
        }) }, { operationId: auditQuery.id, handle: (_input, context) => context.database.select({
          table: 'neutral_public_scoped_audits', columns: ['id', 'record_id', 'scope', 'label'], orderBy: [{ column: 'id' }],
        }) }],
        databaseAccess: {
          tables: [
            ...applicationPostgresFrameworkTables.map(table => ({ schema: 'public', table, access: 'write' as const })),
            { schema: 'public', table: 'neutral_public_scoped_records', access: 'write' },
            { schema: 'public', table: 'neutral_public_scoped_audits', access: 'write' },
          ],
          functions: [...applicationPostgresFrameworkFunctions],
        },
      });
      try {
        runtime.bindRun({ runId: 'neutral-public-scoped', sourceRevision: 'source-v1', sourceDigest: sha256('neutral-public-scoped-source'),
          lease: { id: 'neutral-public-scoped-lease', scope: 'qualification/neutral-public-scoped', expiresAt: '2099-01-01T00:00:00.000Z' },
          artifacts: { sql: emitted.sqlDigest, model: sha256('Record.create') } });
        const create = (token: string, label: string, id: string, opaqueId = 'same') => runtime.runAs(token, () =>
          runtime.executeGeneratedModel('Record.create', { opaqueId, label }, { id }));
        const alpha = await create('alpha', 'first', 'alpha-first');
        const beta = await create('beta', 'second', 'beta-first');
        const alphaKey = binding.route({ opaqueId: 'same', label: 'first' }, 'alpha-first', { trustedContext: { scope: 'scope-a' } }).targetKey;
        const betaKey = binding.route({ opaqueId: 'same', label: 'second' }, 'beta-first', { trustedContext: { scope: 'scope-b' } }).targetKey;
        expect(alphaKey).not.toBe(betaKey);
        expect(alpha).toMatchObject({ replayed: false, model: { id: alphaKey, spec: { id: alphaKey, opaqueId: 'same', scope: 'scope-a' } } });
        expect(beta).toMatchObject({ replayed: false, model: { id: betaKey, spec: { id: betaKey, opaqueId: 'same', scope: 'scope-b' } } });
        const query = (token: string, operation: ApplicationOperationContract) => runtime.runAs(token, () => runtime.snapshotQuery(operation, {}));
        expect((await query('alpha', recordQuery)).value).toMatchObject([{ id: alphaKey, opaque_id: 'same', scope: 'scope-a' }]);
        expect((await query('beta', recordQuery)).value).toMatchObject([{ id: betaKey, opaque_id: 'same', scope: 'scope-b' }]);
        expect((await query('alpha', auditQuery)).value).toMatchObject([{ record_id: alphaKey, scope: 'scope-a' }]);
        expect((await query('beta', auditQuery)).value).toMatchObject([{ record_id: betaKey, scope: 'scope-b' }]);
        expect(await create('alpha', 'first', 'alpha-first')).toMatchObject({ replayed: true, model: { id: alphaKey } });
        await expect(create('alpha', 'conflict', 'alpha-conflict')).rejects.toMatchObject({ code: 'archimancy-command-rejected', rejection: { name: 'targetExists' } });
        await expect(create('beta', 'reject', 'beta-reject', 'reject-id')).rejects.toMatchObject({ code: 'archimancy-command-rejected', rejection: { name: 'policyRejected' } });
        await expect(create('beta', 'reject', 'beta-reject', 'reject-id')).rejects.toMatchObject({ code: 'archimancy-command-rejected', replayed: true, rejection: { name: 'policyRejected' } });
        await expect(create('alpha', 'forge', 'alpha-forge', 'forge-id')).rejects.toThrow(/archimancy-scoped-identity-invariant/u);
        expect((await query('alpha', recordQuery)).value).toMatchObject([{ id: alphaKey }]);
        expect((await query('alpha', auditQuery)).value).toHaveLength(1);
        await expect(runtime.runAs('beta', () => runtime.executeGeneratedModel('Record.update',
          { identity: alphaKey, patch: { label: 'foreign' } }, { id: 'beta-foreign-update' }))).rejects.toMatchObject({
          code: 'archimancy-command-rejected', rejection: { name: 'targetMissing' },
        });
        const updated = await runtime.runAs('alpha', () => runtime.executeGeneratedModel('Record.update',
          { identity: alphaKey, patch: { label: 'edited' } }, { id: 'alpha-update' }));
        expect(updated).toMatchObject({ model: { id: alphaKey, spec: { opaqueId: 'same', scope: 'scope-a', label: 'edited' } } });
        await expect(runtime.runAs('beta', () => runtime.executeGeneratedModel('Record.delete',
          { identity: alphaKey }, { id: 'beta-foreign-delete' }))).rejects.toMatchObject({
          code: 'archimancy-command-rejected', rejection: { name: 'targetMissing' },
        });
        const callerScope = await runtime.runAs('alpha', () => runtime.executeGeneratedModel('Record.create',
          { opaqueId: 'forged-input', scope: 'scope-b', label: 'caller scope ignored' }, { id: 'alpha-caller-scope' }));
        expect(callerScope.model.spec).toMatchObject({ opaqueId: 'forged-input', scope: 'scope-a' });
      } finally { expect(await runtime.teardown()).toMatchObject({ removed: true }); }
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
