import { createHash } from 'node:crypto';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { app } from '@archimancy/archimancy';
import type { ApplicationOperationContract } from '@archimancy/client';
import { type ApplicationProfileProviderSelectionContract, canonicalJsonV1String, type JsonObject, type JsonValue } from '@archimancy/core';
import { applicationDeploymentGraphForImplementationPlan } from '@archimancy/deployment-compiler';
import { applicationPostgresFrameworkFunctions, applicationPostgresFrameworkTables } from '@archimancy/deployment-contract';
import { createDisposablePostgresExecutionRuntime, createDisposablePostgresProviderAuthority, type DisposablePostgresExecutionRuntimeOptions } from '@archimancy/testing';
import { describe, expect, it } from 'vitest';
import { testApplicationPrincipal } from '../../../test-support/application-principal.js';
import { captureApplicationProfileProviderAuthority, grantApplicationProfileAuthority } from '../../archimancy/src/application-profile-authority-registry.js';
import { captureDiscoveredApplicationProfileAuthority, inheritSelectedApplicationAssemblyProfileAuthority } from '../src/application-profile-authority.js';
import { emitGeneratedApplicationMigrations } from '../src/application-migrations/index.js';
import { emitGeneratedApplicationReactive } from '../src/application-reactive/index.js';
import { application, createParent, externalPlan, graph, Parent, ParentById, parents, plan } from './fixtures/disposable-native-generated/app.js';

const applicationDigest = sha256('source-generated-disposable-native');
const entrypoint = fileURLToPath(new URL('./fixtures/disposable-native-generated/app.ts', import.meta.url));
const childrenQuery: ApplicationOperationContract = {
  apiVersion: 'archimancy.operation/v1alpha1', kind: 'applicationOperation', id: 'neutral.children.read',
  model: 'Child', name: 'neutral.children.read', operation: 'query', transport: 'query',
};
const parentsQuery: ApplicationOperationContract = {
  ...childrenQuery, id: 'neutral.parents.read', model: 'Parent', name: 'neutral.parents.read',
};

function sha256(value: string): string { return `sha256:${createHash('sha256').update(value).digest('hex')}`; }
function isJsonObject(value: JsonValue): value is JsonObject {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

describe('compiler-emitted native model in the authenticated disposable PostgreSQL provider', () => {
  it('runs generated beforeCommit and a second participant with durable rejection, rollback, and first-create race', async () => {
    if (!graph || !createParent) throw new Error('Expected source-generated graph and command binding.');
    expect(Parent).toBe(parents);
    const selectedGraph = applicationDeploymentGraphForImplementationPlan(graph, plan);
    const parentNode = selectedGraph.nodes.find(node => node.kind === 'model' && node.name === 'Parent');
    expect(parentNode).toMatchObject({ runtime: { connectionKind: 'provider', database: 'archimancy' } });
    expect(selectedGraph.nodes.find(node => node.kind === 'query' && node.name === 'Parent.parentById'))
      .toMatchObject({ database: { connectionKind: 'provider', name: 'records',
        providerNodeId: parentNode?.kind === 'model' ? parentNode.runtime?.providerNodeId : undefined },
      reads: [{ model: { nodeId: parentNode?.id } }] });
    expect(ParentById).toBeDefined();
    const externalGraph = applicationDeploymentGraphForImplementationPlan(graph, externalPlan);
    captureDiscoveredApplicationProfileAuthority(graph);
    const externalAuthorityBindings = externalGraph.nodes.flatMap(node => {
      if (node.kind !== 'provider' || !node.config?.assemblyBinding || typeof node.config.assemblyBinding !== 'object') return [];
      const assembly = node.config.assemblyBinding;
      return [{
        providerNodeId: node.id,
        bindingId: String(Reflect.get(assembly, 'bindingId')),
        implementationId: String(Reflect.get(assembly, 'implementationId')),
        profileDigest: String(Reflect.get(assembly, 'profileDigest')),
        configurationDigest: String(Reflect.get(assembly, 'configurationDigest')),
      }];
    });
    inheritSelectedApplicationAssemblyProfileAuthority(graph, externalGraph, externalPlan.profile.id, [externalPlan.profile.id], externalAuthorityBindings, externalPlan);
    const externalParent = externalGraph.nodes.find(node => node.kind === 'model' && node.name === 'Parent');
    expect(externalParent).toMatchObject({ runtime: { database: 'disposable-native-external',
      connectionEnvName: 'ARCHIMANCY_DATABASE_RECORDS_URL',
      providerNodeId: parentNode?.kind === 'model' ? parentNode.runtime?.providerNodeId : undefined },
    materialization: { reconciliation: { ownership: 'external' }, backingResources: [] } });
    expect(externalParent?.kind === 'model' ? externalParent.materialization.backingResources : undefined).toEqual([]);
    const root = await mkdtemp(join(tmpdir(), 'archimancy-generated-native-disposable-'));
    try {
      const reactive = await emitGeneratedApplicationReactive({ graph: externalGraph, entrypoint,
        outDir: join(root, 'reactive'), executionTarget: 'local' });
      const gateway = reactive.find(artifact => artifact.kind === 'queryGateway');
      if (!gateway) throw new Error('Expected the authored model view in a generated query gateway.');
      const generatedGateway = await readFile(join(root, 'reactive', gateway.name, 'gateway.generated.ts'), 'utf8');
      expect(generatedGateway).toContain('materializePostgresApplicationQuerySelection');
      expect(generatedGateway).toContain('disposable_native_parents');
      const [emitted] = await emitGeneratedApplicationMigrations({ graph, implementationPlan: plan, entrypoint, outDir: join(root, 'emitted') });
      if (!emitted?.postgresMigration) throw new Error('Expected compiler-emitted provider-native PostgreSQL migration.');
      const sql = await readFile(emitted.sourcePath, 'utf8');
      const selected = plan.implementations.find(implementation => implementation.id === emitted.postgresMigration?.databaseAuthority.implementationId);
      if (!selected) throw new Error('Selected concrete provider implementation was not emitted.');
      if (!isJsonObject(selected.configuration)) {
        throw new Error('Selected concrete provider configuration must be a JSON object.');
      }
      const credentials = selected.configurationSources.filter(source => source.kind === 'secret').map(source => source.reference);
      const providerNodeId = emitted.postgresMigration.databaseAuthority.providerNodeId;
      const profileSelection: ApplicationProfileProviderSelectionContract = {
        apiVersion: 'archimancy.profileProvider/v1alpha1', profileId: 'local',
        descriptor: { apiVersion: 'archimancy.profile/v1alpha1', id: 'local', application: graph.metadata.name,
          discriminator: 'profile', schemaRevision: 'v1', variants: ['local', 'remote'], installationIdentity: 'neutral-disposable' },
        qualification: { apiVersion: 'archimancy.providerQualification/v1alpha1', capability: 'TransactionalDatabase',
          name: 'records', compatibilityRevision: 'v1', key: 'TransactionalDatabase@v1:records' },
        branches: [
          { variant: 'local', implementation: selected.id, config: selected.configuration,
            credentialReferences: credentials, resources: [providerNodeId], provenance: 'application' },
          { variant: 'remote', implementation: 'implementation:remote:TransactionalDatabase',
            credentialReferences: ['secret/remote'], resources: ['provider.database.remote'], provenance: 'application' },
        ], transitions: [], selectedBy: 'profile', inactiveBranches: 'plan-only',
      };
      const owner = {};
      const subject = {};
      captureApplicationProfileProviderAuthority(owner, providerNodeId, profileSelection);
      grantApplicationProfileAuthority(owner, subject);
      const authority = createDisposablePostgresProviderAuthority({
        apiVersion: 'archimancy.disposablePostgresBinding/v1alpha1', profile: 'local', variant: 'local',
        providerNodeId, authorityName: emitted.postgresMigration.databaseAuthority.authorityName,
        implementationId: selected.id, configurationDigest: emitted.postgresMigration.databaseAuthority.configurationDigest,
        runtimeAdapter: emitted.postgresMigration.databaseAuthority.runtimeAdapter,
        secretDigest: sha256(canonicalJsonV1String(credentials)),
      }, { profileAuthority: { selection: profileSelection, subject, providerNodeId }, expiresAt: '2099-01-01T00:00:00.000Z' });
      const runtimeOptions: DisposablePostgresExecutionRuntimeOptions = {
        application: graph.metadata.name, applicationDigest, authority, parentDirectory: root,
        migration: { artifact: emitted.postgresMigration, sql },
        principals: [
          { token: 'alice', principalId: 'alice', workspaceId: 'workspace-a', commandPrincipal: testApplicationPrincipal('alice') },
          { token: 'bob', principalId: 'bob', workspaceId: 'workspace-b', commandPrincipal: testApplicationPrincipal('bob') },
        ],
        generatedModels: [{ operationId: 'Parent.create', operation: Parent.create, composition: application.composition }],
        queries: [
          { operationId: childrenQuery.id, handle: (_input, context) => context.database.select({
            table: 'disposable_native_children', columns: ['id', 'parent_id', 'label', 'principal_id'], orderBy: [{ column: 'id' }],
          }) },
          { operationId: parentsQuery.id, handle: (_input, context) => context.database.select({
            table: 'disposable_native_parents', columns: ['id', 'label', 'principal_id'], orderBy: [{ column: 'id' }],
          }) },
        ],
        databaseAccess: {
          tables: [
            ...applicationPostgresFrameworkTables.map(table => ({ schema: 'public', table, access: 'write' as const })),
            { schema: 'public', table: 'disposable_native_parents', access: 'write' },
            { schema: 'public', table: 'disposable_native_children', access: 'write' },
          ],
          functions: [...applicationPostgresFrameworkFunctions],
        },
      };
      await expect(createDisposablePostgresExecutionRuntime({
        ...runtimeOptions, generatedModels: [{ operationId: 'Parent.create', operation: {}, composition: application.composition }],
      })).rejects.toThrow(/binding does not belong/u);
      await expect(createDisposablePostgresExecutionRuntime({
        ...runtimeOptions, generatedModels: [{ operationId: 'Parent.create', operation: Parent.create, composition: app('foreign-generated-model').composition }],
      })).rejects.toThrow(/binding does not belong/u);
      await expect(createDisposablePostgresExecutionRuntime({
        ...runtimeOptions, migration: { artifact: { ...emitted.postgresMigration,
          databaseConsumerNodeIds: ['model.parent'] }, sql },
      })).rejects.toThrow(/declared participants/u);
      await expect(createDisposablePostgresExecutionRuntime({
        ...runtimeOptions, migration: { artifact: emitted.postgresMigration, sql: `${sql}\n-- altered source\n` },
      })).rejects.toThrow(/SQL digest mismatch/u);
      const runtime = await createDisposablePostgresExecutionRuntime(runtimeOptions);
      try {
        runtime.bindRun({ runId: 'generated-native', sourceRevision: 'source-v1', sourceDigest: applicationDigest,
          lease: { id: 'generated-native-lease', scope: 'qualification/generated-native', expiresAt: '2099-01-01T00:00:00.000Z' },
          artifacts: { sql: emitted.sqlDigest, model: sha256(createParent.name) } });
        const create = (id: string, label: string, deliveryId: string) => runtime.runAs('alice', () =>
          runtime.executeGeneratedModel('Parent.create', { id, label, revision: '1' }, { id: deliveryId }));
        const query = (operation: ApplicationOperationContract) => runtime.runAs('alice', () =>
          runtime.snapshotQuery(operation, {}));
        const applied = await create('parent-applied', 'accepted', 'message-applied');
        expect(applied).toMatchObject({ replayed: false, model: { spec: { label: 'accepted' } } });
        expect((await query(childrenQuery)).value).toHaveLength(1);
        expect((await query(parentsQuery)).value).toMatchObject([{ principal_id: 'alice' }]);
        expect((await query(childrenQuery)).value).toMatchObject([{ principal_id: 'alice' }]);
        await expect(create('parent-rejected', 'reject', 'message-rejected')).rejects.toMatchObject({
          code: 'archimancy-command-rejected', replayed: false,
          rejection: { name: 'policyRejected', payload: { message: 'neutral rejection' } },
        });
        await expect(create('parent-rejected', 'reject', 'message-rejected')).rejects.toMatchObject({
          code: 'archimancy-command-rejected', replayed: true,
          rejection: { name: 'policyRejected', payload: { message: 'neutral rejection' } },
        });
        await expect(create('parent-rollback', 'rollback', 'message-rollback')).rejects.toMatchObject({
          code: '23514',
        });
        await expect(create('parent-rollback', 'rollback', 'message-rollback')).rejects.toMatchObject({
          code: '23514',
        });
        expect((await query(parentsQuery)).value).toHaveLength(1);
        expect((await query(childrenQuery)).value).toHaveLength(1);
        const race = await Promise.allSettled([
          create('parent-race', 'first', 'message-race-first'),
          create('parent-race', 'second', 'message-race-second'),
        ]);
        expect(race.filter(outcome => outcome.status === 'fulfilled')).toHaveLength(1);
        expect(race.filter(outcome => outcome.status === 'rejected')).toHaveLength(1);
        expect((await query(parentsQuery)).value).toHaveLength(2);
        expect((await query(childrenQuery)).value).toHaveLength(2);
      } finally { expect(await runtime.teardown()).toMatchObject({ removed: true }); }
      expect(await readdir(root)).toEqual(['emitted', 'reactive']);
    } finally { await rm(root, { recursive: true, force: true }); }
  });
});
