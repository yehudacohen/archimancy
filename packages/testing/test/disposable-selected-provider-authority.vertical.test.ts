// typecast-file-boundary: portable compiler/profile records are narrowed only after their public validators succeed.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app, applicationGraphFor, Database } from '@archimancy/archimancy';
import { validateApplicationImplementationProviderAuthority, validateApplicationProfileProviderAuthority } from '@archimancy/archimancy/profile-authority';
import { compileTypeKroComposition } from '@archimancy/compiler';
import type { ApplicationOperationContract } from '@archimancy/client';
import { type ApplicationGraph, type ApplicationProfileProviderSelectionContract, applicationGraphMetadataProperty, canonicalJsonV1String } from '@archimancy/core';
import { agenticProfilesWith } from '@archimancy/start-agentic';
import { createDisposablePostgresExecutionRuntime, createDisposablePostgresProviderAuthority,
  type DisposablePostgresApplicationCapability } from '@archimancy/testing';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';

const sha256 = (value: string) => `sha256:${createHash('sha256').update(value).digest('hex')}`;

function createApplication(migrationPath: string) {
  const application = app('selected-authority-fixture', {
    spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
    status: type({ ready: 'boolean' }),
  });
  const rows = pgTable('authority_rows', { id: text('id').primaryKey() });
  const providers = application.include(agenticProfilesWith({ schema: { rows },
    migrations: { path: migrationPath }, starterDatabase: () => Database.postgres.local() }));
  application.model(rows, { name: 'AuthorityRow', database: providers.database });
  return application;
}

it('admits the real public compiler-selected local provider without synthesizing a profile authority', async () => {
  const root = await mkdtemp(join(await workspaceScratchRoot(), '.tmp-selected-authority-'));
  try {
    await writeFile(join(root, '0000_rows.sql'), 'CREATE TABLE authority_rows (id text PRIMARY KEY);\n');
    const entrypoint = join(root, 'application.ts');
    await writeFile(entrypoint, `
import { app, Database } from '@archimancy/archimancy';
import { agenticProfilesWith } from '@archimancy/start-agentic';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
function createApplication(migrationPath) {
  const application = app('selected-authority-fixture', {
    spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
    status: type({ ready: 'boolean' }),
  });
  const rows = pgTable('authority_rows', { id: text('id').primaryKey() });
  const providers = application.include(agenticProfilesWith({ schema: { rows },
    migrations: { path: migrationPath }, starterDatabase: () => Database.postgres.local() }));
  application.model(rows, { name: 'AuthorityRow', database: providers.database });
  return application;
}
export const application = createApplication(${JSON.stringify(join(root, '0000_rows.sql'))});
export const composition = application.composition;
`);
    const application = createApplication(join(root, '0000_rows.sql'));
    const graph = applicationGraphFor(application);
    if (!graph) throw new Error('Missing authored source graph.');
    const result = await compileTypeKroComposition({ entrypoint, compositionName: 'composition',
      outDir: join(root, 'compiled'), profile: 'starter', executionTarget: 'local',
      runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [],
        sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
    });
    if (!result.ok) throw new Error(result.error.message);
    const emitted = result.value.artifacts.migrationArtifacts[0];
    if (!emitted?.postgresMigration) throw new Error('Missing public compiler migration.');
    expect(sha256(await readFile(emitted.sourcePath, 'utf8'))).toBe(emitted.sqlDigest);
    const selected = emitted.postgresMigration.databaseAuthority;
    const provider = graph.nodes.find(node => node.id === selected.providerNodeId);
    if (provider?.kind !== 'provider') throw new Error('Missing authored provider.');
    expect(validateApplicationProfileProviderAuthority(provider.config?.profile, graph, provider.id)).toEqual([]);
    const profile = provider.config?.profile as unknown as ApplicationProfileProviderSelectionContract;
    const branch = profile.branches.find(candidate => candidate.variant === 'starter');
    if (!branch) throw new Error('Missing authored Starter branch.');
    // Establish the actual mismatch before any engine allocation or source repair.
    expect(branch.implementation).not.toBe(selected.implementationId);
    expect(sha256(canonicalJsonV1String(branch.config ?? {}))).not.toBe(selected.configurationDigest);
    const plan = application.implementationPlan('starter');
    const binding = plan.bindings.find(candidate => candidate.implementation === selected.implementationId
      && candidate.capability.interface === 'TransactionalDatabase@v1alpha1' && candidate.capability.qualifier === 'primary');
    if (!binding) throw new Error('Missing selected database binding.');
    const implementation = plan.implementations.find(candidate => candidate.id === binding.implementation);
    if (!implementation) throw new Error('Missing selected implementation.');
    const selection = {
      apiVersion: 'archimancy.disposablePostgresBinding/v1alpha1' as const,
      profile: plan.profile.id, variant: plan.profile.id, ...selected,
      secretDigest: sha256(canonicalJsonV1String(implementation.configurationSources
        .filter(source => source.kind === 'secret').map(source => source.reference))),
    };
    const implementationAuthority = { plan, subject: graph, providerNodeId: provider.id, bindingId: binding.id };
    expect(validateApplicationImplementationProviderAuthority(plan, graph, provider.id, binding.id)).toEqual([]);
    const composition = application.composition;
    expect(application.implementationPlan('starter')).toBe(plan);
    expect(validateApplicationImplementationProviderAuthority(plan, composition, provider.id, binding.id)).toEqual([]);
    expect(validateApplicationImplementationProviderAuthority(plan, graph, provider.id, binding.id)).toEqual([]);
    expect(implementation.runtimeAdapter).toBe(selected.runtimeAdapter);
    expect(sha256(canonicalJsonV1String(implementation.configuration))).toBe(selected.configurationDigest);
    expect(graph.nodes.filter(node => node.kind === 'model').map(node => node.runtime?.authorityName ?? node.runtime?.database))
      .toContain(selected.authorityName);
    const authority = createDisposablePostgresProviderAuthority(selection, {
      implementationAuthority, expiresAt: '2099-01-01T00:00:00.000Z',
    });
    expect(() => createDisposablePostgresProviderAuthority({
      apiVersion: 'archimancy.disposablePostgresBinding/v1alpha1', profile: profile.profileId, variant: 'starter',
      ...selected, secretDigest: sha256(canonicalJsonV1String(branch.credentialReferences)),
    }, { profileAuthority: { selection: profile, subject: graph, providerNodeId: provider.id },
      expiresAt: '2099-01-01T00:00:00.000Z' })).toThrow(/profile selection/u);
    const parentDirectory = join(root, 'engines');
    const readRows: ApplicationOperationContract = { apiVersion: 'archimancy.operation/v1alpha1',
      kind: 'applicationOperation', id: 'rows.read', model: 'AuthorityRow', name: 'rows.read',
      operation: 'query', transport: 'query' };
    const options = { application: graph.metadata.name, applicationDigest: sha256('neutral-source-v1'),
      authority, parentDirectory, migration: { artifact: emitted.postgresMigration, sql: await readFile(emitted.sourcePath, 'utf8') },
      principals: [{ token: 'a', principalId: 'a', workspaceId: 'a' }, { token: 'b', principalId: 'b', workspaceId: 'b' }],
      queries: [{ operationId: readRows.id, handle: (_input: unknown, context: { database: DisposablePostgresApplicationCapability }) =>
        context.database.select({ table: 'authority_rows', columns: ['id'] }) }],
      databaseAccess: { tables: [{ schema: 'public', table: 'authority_rows', access: 'read' as const }] } };
    for (const changed of [
      { providerNodeId: 'other-provider' }, { profile: 'external' }, { variant: 'external' },
      { implementationId: 'other-implementation' }, { configurationDigest: sha256('other-config') },
      { secretDigest: sha256('other-secret') }, { runtimeAdapter: 'other-adapter' }, { authorityName: 'other-database' },
    ]) {
      expect(() => createDisposablePostgresProviderAuthority({ ...selection, ...changed }, {
        implementationAuthority, expiresAt: '2099-01-01T00:00:00.000Z',
      })).toThrow(/implementation selection/u);
    }
    for (const changed of [
      { plan: structuredClone(plan) }, { subject: structuredClone(graph) }, { bindingId: 'other-binding' },
      { bindingId: plan.bindings.find(candidate => candidate.implementation === selected.implementationId
        && candidate.capability.qualifier === undefined)?.id ?? 'missing-default' },
      { subject: applicationGraphFor(createApplication(join(root, '0000_rows.sql'))) },
    ]) {
      expect(() => createDisposablePostgresProviderAuthority(selection, {
        implementationAuthority: { ...implementationAuthority, ...changed, subject: changed.subject ?? graph },
        expiresAt: '2099-01-01T00:00:00.000Z',
      })).toThrow(/implementation selection/u);
    }
    // Every invalid case above refuses before the engine parent even exists.
    await expect(createDisposablePostgresExecutionRuntime({ ...options, authority: { ...authority } })).rejects.toThrow(/untrusted/u);
    const expired = createDisposablePostgresProviderAuthority(selection, {
      implementationAuthority, expiresAt: '2000-01-01T00:00:00.000Z',
    });
    await expect(createDisposablePostgresExecutionRuntime({ ...options, authority: expired })).rejects.toThrow(/expired/u);
    const revoked = createDisposablePostgresProviderAuthority(selection, {
      implementationAuthority, expiresAt: '2099-01-01T00:00:00.000Z',
    });
    revoked.revoke();
    await expect(createDisposablePostgresExecutionRuntime({ ...options, authority: revoked })).rejects.toThrow(/revoked/u);
    await expect(createDisposablePostgresExecutionRuntime({ ...options,
      migration: { ...options.migration, sql: `${options.migration.sql}\nSELECT true;` } })).rejects.toThrow(/SQL digest/u);
    expect(await readdir(root)).not.toContain('engines');
    await mkdir(parentDirectory);
    const runtime = await createDisposablePostgresExecutionRuntime(options);
    try {
      const sourceDigest = sha256(await readFile(entrypoint, 'utf8'));
      runtime.bindRun({ runId: 'selected-authority', sourceRevision: 'neutral-source-v1', sourceDigest,
        lease: { id: 'selected-authority-lease', scope: 'qualification/selected-authority', expiresAt: '2099-01-01T00:00:00.000Z' },
        artifacts: { sql: emitted.sqlDigest } });
      expect(runtime.physicalState().engineSession).toBeTruthy();
      await expect(runtime.runAs('a', () => runtime.snapshotQuery(readRows, {}))).resolves.toMatchObject({ value: [] });
      await runtime.reopenEngine();
      await expect(runtime.runAs('b', () => runtime.snapshotQuery(readRows, {}))).resolves.toMatchObject({ value: [] });
    }
    finally { await runtime.teardown(); }
    expect(await readdir(parentDirectory)).toEqual([]);
    for (const { detected, forged } of [
      { detected: 'graph', forged: true },
      { detected: 'composition', forged: true },
      { detected: 'graph', forged: 1n },
      { detected: 'composition', forged: 1n },
    ] as const) {
      const owner = createApplication(join(root, '0000_rows.sql'));
      const composition = owner.composition;
      const graph = Reflect.get(composition, applicationGraphMetadataProperty) as ApplicationGraph;
      const derived = applicationGraphFor(composition);
      if (!derived) throw new Error('Missing derived owner graph.');
      const plan = owner.implementationPlan('starter');
      const subjects = { graph, composition, derived };
      const reference = { plan, providerNodeId: provider.id, bindingId: binding.id };
      const issue = (subject: object) => createDisposablePostgresProviderAuthority(selection, {
        implementationAuthority: { ...reference, subject }, expiresAt: '2099-01-01T00:00:00.000Z',
      });
      const previouslyIssued = Object.values(subjects).map(subject => issue(subject));
      const attachedProvider = graph.nodes.find(node => node.id === provider.id);
      if (attachedProvider?.kind !== 'provider') throw new Error('Missing attached owner provider.');
      const original = attachedProvider.config;
      Reflect.set(attachedProvider, 'config', { ...original, forged });
      expect(() => issue(subjects[detected])).toThrow(/implementation selection/u);
      Reflect.set(attachedProvider, 'config', original);
      for (const subject of Object.values(subjects)) expect(() => issue(subject)).toThrow(/implementation selection/u);
      for (const authority of previouslyIssued) {
        await expect(createDisposablePostgresExecutionRuntime({ ...options, authority })).rejects.toThrow(/implementation selection/u);
        expect(await readdir(parentDirectory)).toEqual([]);
      }
      const freshPlan = owner.implementationPlan('starter');
      const freshGraph = applicationGraphFor(owner);
      if (!freshGraph) throw new Error('Missing fresh current owner graph.');
      expect(freshPlan).not.toBe(plan);
      const freshAuthority = createDisposablePostgresProviderAuthority(selection, {
        implementationAuthority: { ...reference, plan: freshPlan, subject: freshGraph },
        expiresAt: '2099-01-01T00:00:00.000Z',
      });
      // Old handles remain rejected without disturbing legitimate fresh recovery.
      for (const subject of Object.values(subjects)) expect(() => issue(subject)).toThrow(/implementation selection/u);
      const recovered = await createDisposablePostgresExecutionRuntime({ ...options, authority: freshAuthority });
      await recovered.teardown();
      expect(await readdir(parentDirectory)).toEqual([]);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
}, 120_000);
