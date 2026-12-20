// typecast-file-boundary: fixture inputs and adversarial deserialized authority values are narrowed only at the public boundary under test.
import { createHash } from 'node:crypto';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationOperationContract } from '@archimancy/client';
import { type ApplicationProfileProviderSelectionContract, canonicalJsonV1String } from '@archimancy/core';
import type { ApplicationPostgresMigrationArtifact } from '@archimancy/deployment-contract';
import { describe, expect, it } from 'vitest';
import {
  captureApplicationProfileProviderAuthority,
  grantApplicationProfileAuthority,
} from '../../archimancy/src/application-profile-authority-registry.js';
import {
  createDisposablePostgresExecutionRuntime,
  createDisposablePostgresProviderAuthority,
  type DisposableExecutionRunBinding,
  DisposablePostgresAcknowledgementLostError,
  type DisposablePostgresApplicationCapability,
  type DisposablePostgresExecutionRuntimeOptions,
  type DisposablePostgresProviderAuthority,
} from '../src/index.js';

const profileConfiguration = { mode: 'disposable' } as const;
const credentialReferences = ['secret/database'] as const;
const configurationDigest = sha256(canonicalJsonV1String(profileConfiguration));
const applicationDigest = sha256('application-v1');
const selection = {
  apiVersion: 'archimancy.disposablePostgresBinding/v1alpha1', profile: 'qualification', variant: 'local',
  providerNodeId: 'provider.database.primary', authorityName: 'primary',
  implementationId: 'implementation:qualification:TransactionalDatabase', configurationDigest,
  runtimeAdapter: '@archimancy/testing/disposable-postgres', secretDigest: sha256(canonicalJsonV1String(credentialReferences)),
} as const;
const profileSelection: ApplicationProfileProviderSelectionContract = {
  apiVersion: 'archimancy.profileProvider/v1alpha1', profileId: 'qualification',
  descriptor: { apiVersion: 'archimancy.profile/v1alpha1', id: 'qualification', application: 'disposable-fixture',
    discriminator: 'profile', schemaRevision: 'v1', variants: ['local', 'remote'], installationIdentity: 'fixture' },
  qualification: { apiVersion: 'archimancy.providerQualification/v1alpha1', capability: 'TransactionalDatabase',
    name: 'postgres', compatibilityRevision: 'v1', key: 'TransactionalDatabase@v1:postgres' },
  branches: [
    { variant: 'local', implementation: selection.implementationId, config: profileConfiguration,
      credentialReferences, resources: [selection.providerNodeId], provenance: 'application' },
    { variant: 'remote', implementation: 'implementation:remote:TransactionalDatabase',
      credentialReferences: ['secret/remote'], resources: ['provider.database.remote'], provenance: 'application' },
  ],
  transitions: [], selectedBy: 'profile', inactiveBranches: 'plan-only',
};
const migrationSql = `\\set ON_ERROR_STOP on
CREATE TABLE work_items (
  id text PRIMARY KEY,
  principal_id text NOT NULL DEFAULT current_setting('archimancy.principal.id', true),
  workspace_id text NOT NULL DEFAULT current_setting('archimancy.context.workspaceId', true),
  label text NOT NULL
);
ALTER TABLE work_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE work_items FORCE ROW LEVEL SECURITY;
CREATE POLICY work_items_workspace ON work_items
  USING (workspace_id = current_setting('archimancy.context.workspaceId', true))
  WITH CHECK (workspace_id = current_setting('archimancy.context.workspaceId', true));
SELECT true AS migration_ready \\gset
\\if :migration_ready
\\echo 'disposable migration ready'
\\else
SELECT missing_migration_state();
\\endif
`;
const artifact = migrationArtifact(migrationSql, 'initial');
const createItem = operation('item.create', 'command', 'create');
const listItems = operation('item.list', 'query', 'query');
const failItem = operation('item.fail', 'command', 'custom');
const inspectContext = operation('context.inspect', 'runtime', 'custom');
const capabilityAttempt = operation('capability.attempt', 'runtime', 'custom');
const sortItems = operation('items.sort', 'runtime', 'custom');
const crossScope = operation('scope.attempt', 'runtime', 'custom');
const updateControl = 'control.update-label';
const rejectControl = 'control.cross-scope';
let leakedCapability: DisposablePostgresApplicationCapability | undefined;

function authorityFixture(clock: () => Date = () => new Date()) {
  const owner = {};
  const subject = {};
  captureApplicationProfileProviderAuthority(owner, selection.providerNodeId, profileSelection);
  grantApplicationProfileAuthority(owner, subject);
  const profileAuthority = { selection: profileSelection, subject, providerNodeId: selection.providerNodeId };
  return { owner, subject, profileAuthority, authority: createDisposablePostgresProviderAuthority(selection, {
    profileAuthority, expiresAt: '2099-01-01T00:00:00.000Z', clock,
  }) };
}

function authority(clock: () => Date = () => new Date()): DisposablePostgresProviderAuthority {
  return authorityFixture(clock).authority;
}

function options(sql = migrationSql, overrides: Partial<DisposablePostgresExecutionRuntimeOptions> = {}): DisposablePostgresExecutionRuntimeOptions {
  return {
    application: 'disposable-fixture', applicationDigest, authority: authority(),
    migration: { artifact: migrationArtifact(sql, 'initial'), sql },
    principals: [
      { token: 'alice-token', principalId: 'principal-alice', workspaceId: 'workspace-a', causalId: 'causal-alice', principalScope: 'scope-a' },
      { token: 'bob-token', principalId: 'principal-bob', workspaceId: 'workspace-b', causalId: 'causal-bob', principalScope: 'scope-b' },
    ],
    commands: [
      { operationId: createItem.id, async handle(input: unknown, context) {
        const item = input as { readonly id: string; readonly label: string };
        await context.database.insert({ table: 'work_items', values: { id: item.id, label: item.label } });
        return { ...item, nested: { tags: ['durable'] } };
      } },
      { operationId: failItem.id, async handle(_input, context) {
        await context.database.insert({ table: 'work_items', values: { id: 'rolled-back', label: 'must disappear' } });
        throw new Error('fixture command failure');
      } },
    ],
    queries: [{ operationId: listItems.id, handle: (_input, context) =>
      context.database.select({ table: 'work_items', columns: ['id', 'label', 'principal_id', 'workspace_id'], orderBy: [{ column: 'id' }] }) }],
    runtimes: [
      { operationId: inspectContext.id, async handle(_input, context) {
        const current = await context.database.sessionContext();
        return { principal_id: current.principalId, causal_id: current.causalId,
          principal_scope: current.principalScope, workspace_id: current.workspaceId, current_user: current.currentUser };
      } },
      { operationId: capabilityAttempt.id, async handle(input, context) {
        const value = input as { readonly mode: 'surface' | 'private' | 'restore-role' | 'leak' | 'failed-column' | 'public-leak' };
        if (value.mode === 'surface') return Object.keys(context.database).sort();
        if (value.mode === 'private') return context.database.select({
          table: 'archimancy_disposable_private.command_receipts', columns: ['receipt_id'],
        });
        if (value.mode === 'restore-role') return context.database.select({
          table: 'work_items; RESET ROLE', columns: ['id'],
        });
        if (value.mode === 'failed-column') return context.database.select({
          table: 'work_items', columns: ['failed_marker'],
        });
        if (value.mode === 'public-leak') return context.database.select({
          table: 'leaked_receipts', columns: ['receipt_id'],
        });
        leakedCapability = context.database;
        return [];
      } },
      { operationId: sortItems.id, handle(input, context) {
        const value = input as { readonly direction?: unknown; readonly table?: string };
        const orderBy = value.direction === undefined
          ? [{ column: 'id' }] as const
          : [{ column: 'id', direction: value.direction as 'asc' | 'desc' }] as const;
        return context.database.select({ table: value.table ?? 'work_items', columns: ['id'], orderBy });
      } },
      { operationId: crossScope.id, handle: (input, context) => {
        const value = input as { readonly id: string; readonly workspaceId: string };
        return context.database.insert({ table: 'work_items', values: { id: value.id, workspace_id: value.workspaceId, label: 'forged' } });
      } },
    ],
    controls: [
      { operationId: updateControl, async handle(input, context) {
        const value = input as { readonly id: string; readonly label: string };
        await context.database.update({ table: 'work_items', values: { label: value.label }, where: [{ column: 'id', equals: value.id }] });
        return { id: value.id, label: value.label };
      } },
      { operationId: rejectControl, handle: (_input, context) =>
        context.database.insert({ table: 'work_items', values: { id: 'control-forged', workspace_id: 'workspace-b', label: 'forged' } }) },
    ],
    databaseAccess: { tables: [{ schema: 'public', table: 'work_items', access: 'write' }] },
    ...overrides,
  };
}

function runBinding(expiresAt = '2099-01-01T00:00:00.000Z'): DisposableExecutionRunBinding {
  return { runId: 'run-001', sourceRevision: 'source-revision', sourceDigest: sha256('source-tree'),
    lease: { id: 'lease-001', scope: 'qualification/run-001', expiresAt },
    artifacts: { sql: artifact.sqlDigest, executor: sha256('executor') } };
}

describe('disposable authenticated PostgreSQL execution runtime', () => {
  it('retains command receipt/data across engine reopen and derives occurrence evidence', async () => {
    const runtime = await createDisposablePostgresExecutionRuntime(options());
    const run = runtime.bindRun(runBinding());
    let receiptId = '';
    try {
      const evidence = [{ kind: 'fixture-source', reference: 'source-revision', digest: sha256('source-tree') }];
      await expect(runtime.verifyFixture({ lease: run.lease, evidence }, run, evidence)).resolves.toBe(true);
      await expect(runtime.execute(createItem, { id: 'one', label: 'outside' })).rejects.toThrow(/authenticated principal/u);
      expect(() => runtime.runAs('unknown-token', () => undefined)).toThrow(/credential was rejected/u);
      const before = runtime.physicalState();
      const reopen = await runtime.reopenEngine();
      expect(reopen.before).toEqual(before);
      expect(reopen.after.store).toBe(before.store);
      expect(reopen.after.engineSession).not.toBe(before.engineSession);
      await expect(runtime.verifyEngineReopen(reopen)).resolves.toBe(true);
      await expect(runtime.verifyEngineReopen({ ...reopen, occurrence: sha256('fabricated') })).resolves.toBe(false);

      runtime.dropNextAcknowledgement();
      await expect(runtime.runAs('alice-token', () => runtime.executeWithReceipt(createItem, { id: 'one', label: 'alpha' }, { idempotencyKey: 'create-one' })))
        .rejects.toSatisfy((error: unknown) => {
          if (!(error instanceof DisposablePostgresAcknowledgementLostError)) return false;
          receiptId = error.receiptId; return true;
        });
      await runtime.reopenEngine();
      const recovered = await runtime.runAs('alice-token', () => runtime.recover<{ nested: { tags: string[] } }>(receiptId));
      expect(recovered).toMatchObject({ id: receiptId, replayed: true, output: { id: 'one', label: 'alpha' } });
      expect(Object.isFrozen(recovered.output.nested.tags)).toBe(true);
      expect(() => recovered.output.nested.tags.push('mutated')).toThrow();
      await expect(runtime.runAs('bob-token', () => runtime.recover(receiptId))).rejects.toThrow(/unavailable/u);
      await expect(runtime.runAs('alice-token', () => runtime.executeWithReceipt(createItem, { id: 'one', label: 'alpha' }, { idempotencyKey: 'create-one' })))
        .resolves.toMatchObject({ id: receiptId, replayed: true });
      await expect(runtime.runAs('alice-token', () => runtime.executeWithReceipt(createItem, { id: 'changed', label: 'changed' }, { idempotencyKey: 'create-one' })))
        .rejects.toThrow(/identity does not match/u);
    } finally { await runtime.teardown(); }
  }, 60_000);

  it('uses a scoped application capability that preserves identity and cannot regain provider authority', async () => {
    const runtime = await createDisposablePostgresExecutionRuntime(options());
    runtime.bindRun(runBinding());
    try {
      await expect(runtime.runAs('alice-token', () => runtime.execute(inspectContext, {}))).resolves.toEqual({
        principal_id: 'principal-alice', causal_id: 'causal-alice', principal_scope: 'scope-a',
        workspace_id: 'workspace-a', current_user: 'archimancy_disposable_runtime',
      });
      const nested = await runtime.runAs('alice-token', async () => ({
        before: await runtime.execute<Record<string, never>, Record<string, string>>(inspectContext, {}),
        inside: await runtime.runAs('bob-token', () => runtime.execute<Record<string, never>, Record<string, string>>(inspectContext, {})),
        after: await runtime.execute<Record<string, never>, Record<string, string>>(inspectContext, {}),
      }));
      expect(nested.before.workspace_id).toBe('workspace-a');
      expect(nested.inside.workspace_id).toBe('workspace-b');
      expect(nested.after.workspace_id).toBe('workspace-a');
      const concurrent = await Promise.all([
        runtime.runAs('alice-token', () => runtime.execute<Record<string, never>, Record<string, string>>(inspectContext, {})),
        runtime.runAs('bob-token', () => runtime.execute<Record<string, never>, Record<string, string>>(inspectContext, {})),
      ]);
      expect(concurrent.map((item) => item.workspace_id).sort()).toEqual(['workspace-a', 'workspace-b']);
      await runtime.runAs('alice-token', () => runtime.executeWithReceipt(createItem, { id: 'alice', label: 'A' }, { idempotencyKey: 'alice' }));
      await expect(runtime.runAs('alice-token', () => runtime.snapshotQuery(listItems, {}))).resolves.toMatchObject({
        value: [{ id: 'alice', label: 'A', principal_id: 'principal-alice', workspace_id: 'workspace-a' }],
      });
      await expect(runtime.runAs('bob-token', () => runtime.snapshotQuery(listItems, {}))).resolves.toMatchObject({ value: [] });
      await expect(runtime.runAs('alice-token', () => runtime.execute(crossScope, { id: 'forged', workspaceId: 'workspace-b' })))
        .rejects.toMatchObject({ code: '42501' });
      await expect(runtime.runAs('alice-token', () => runtime.execute(capabilityAttempt, { mode: 'surface' })))
        .resolves.toEqual(['insert', 'select', 'sessionContext', 'update']);
      await expect(runtime.runAs('alice-token', () => runtime.execute(capabilityAttempt, { mode: 'private' })))
        .rejects.toThrow(/table identifier is invalid/u);
      await expect(runtime.runAs('alice-token', () => runtime.execute(capabilityAttempt, { mode: 'restore-role' })))
        .rejects.toThrow(/table identifier is invalid/u);
      await runtime.runAs('alice-token', () => runtime.execute(capabilityAttempt, { mode: 'leak' }));
      if (!leakedCapability) throw new Error('Fixture did not retain the scoped capability.');
      await expect(leakedCapability.select({ table: 'work_items', columns: ['id'] }))
        .rejects.toThrow(/capability is no longer active/u);
      await Promise.all([
        runtime.runAs('alice-token', () => runtime.executeWithReceipt(createItem,
          { id: 'alice-sibling', label: 'A2' }, { idempotencyKey: 'alice-sibling' })),
        runtime.runAs('bob-token', () => runtime.executeWithReceipt(createItem,
          { id: 'bob-sibling', label: 'B' }, { idempotencyKey: 'bob-sibling' })),
      ]);
      await expect(runtime.runAs('alice-token', () => runtime.snapshotQuery(listItems, {}))).resolves.toMatchObject({
        value: [{ id: 'alice', workspace_id: 'workspace-a' }, { id: 'alice-sibling', workspace_id: 'workspace-a' }],
      });
      await expect(runtime.runAs('bob-token', () => runtime.snapshotQuery(listItems, {}))).resolves.toMatchObject({
        value: [{ id: 'bob-sibling', workspace_id: 'workspace-b' }],
      });
      await expect(runtime.runAs('alice-token', () => runtime.execute(sortItems, {})))
        .resolves.toEqual([{ id: 'alice' }, { id: 'alice-sibling' }]);
      await expect(runtime.runAs('alice-token', () => runtime.execute(sortItems, { direction: 'asc' })))
        .resolves.toEqual([{ id: 'alice' }, { id: 'alice-sibling' }]);
      await expect(runtime.runAs('alice-token', () => runtime.execute(sortItems, { direction: 'desc' })))
        .resolves.toEqual([{ id: 'alice-sibling' }, { id: 'alice' }]);
      await expect(runtime.runAs('alice-token', () => runtime.execute(sortItems,
        { direction: 'desc nulls first', table: 'missing_items' })))
        .rejects.toThrow(/sort direction is invalid/u);
      const controlRequest = { id: 'control-applied', run: runBinding(), action: updateControl,
        input: { id: 'alice', label: 'updated' } };
      const applied = await runtime.runAs('alice-token', () => runtime.executeControl(controlRequest));
      expect(applied).toMatchObject({ status: 'applied', principalId: 'principal-alice', workspaceId: 'workspace-a' });
      await expect(runtime.verifyControlOccurrence(applied)).resolves.toBe(true);
      await expect(runtime.verifyControlOccurrence({ ...applied, status: 'rejected' })).resolves.toBe(false);
      await expect(runtime.runAs('alice-token', () => runtime.executeControl(controlRequest))).resolves.toMatchObject({ replayed: true });
      await expect(runtime.runAs('alice-token', () => runtime.executeControl({ ...controlRequest, input: { id: 'alice', label: 'changed-again' } })))
        .rejects.toThrow(/conflicts with its durable request/u);
      await expect(runtime.runAs('bob-token', () => runtime.executeControl(controlRequest))).rejects.toThrow(/conflicts with its durable request/u);
      const rejected = await runtime.runAs('alice-token', () => runtime.executeControl({
        id: 'control-rejected', run: runBinding(), action: rejectControl, input: {},
      }));
      expect(rejected).toMatchObject({ status: 'rejected', rejection: { code: '42501' } });
      await expect(runtime.verifyControlOccurrence(rejected)).resolves.toBe(true);
      await expect(runtime.runAs('alice-token', () => runtime.executeWithReceipt(failItem, {}, { idempotencyKey: 'fail' }))).rejects.toThrow('fixture command failure');
      await expect(runtime.runAs('alice-token', () => runtime.snapshotQuery(listItems, {}))).resolves.toMatchObject({
        value: [{ id: 'alice' }, { id: 'alice-sibling' }],
      });
    } finally { await runtime.teardown(); }
  }, 60_000);

  it('applies retained forward/rollback migrations and rejects conflicts, repeats and failed transitions', async () => {
    const runtime = await createDisposablePostgresExecutionRuntime(options());
    const run = runtime.bindRun(runBinding());
    try {
      const original = await runtime.runAs('alice-token', () => runtime.executeWithReceipt(createItem, { id: 'retained', label: 'retained' }, { idempotencyKey: 'retained' }));
      const v2 = sha256('application-v2');
      const forwardSql = 'ALTER TABLE work_items ADD COLUMN generation integer NOT NULL DEFAULT 1;\n';
      const forward = await runtime.runAs('alice-token', () => runtime.applyMigrationTransition({ id: 'forward-v2', run,
        fromApplicationDigest: applicationDigest, toApplicationDigest: v2,
        migration: { artifact: migrationArtifact(forwardSql, 'forward-v2'), sql: forwardSql } }));
      await expect(runtime.verifyMigrationTransition(forward)).resolves.toBe(true);
      await expect(runtime.verifyMigrationTransition({ ...forward, occurrence: sha256('invented') })).resolves.toBe(false);
      await expect(runtime.runAs('alice-token', () => runtime.recover(original.id))).resolves.toMatchObject({ output: { id: 'retained' } });
      const failedSql = 'ALTER TABLE work_items ADD COLUMN failed_marker integer;\nALTER TABLE missing_table ADD COLUMN impossible integer;\n';
      await expect(runtime.runAs('alice-token', () => runtime.applyMigrationTransition({ id: 'failed-v3', run,
        fromApplicationDigest: v2, toApplicationDigest: sha256('application-v3'),
        migration: { artifact: migrationArtifact(failedSql, 'failed-v3'), sql: failedSql } }))).rejects.toThrow();
      await expect(runtime.runAs('alice-token', () => runtime.execute(capabilityAttempt, { mode: 'failed-column' })))
        .rejects.toThrow(/failed_marker.*does not exist/u);
      const privateViewSql = `CREATE VIEW leaked_receipts AS
        SELECT receipt_id FROM archimancy_disposable_private.command_receipts;\n`;
      await expect(runtime.runAs('alice-token', () => runtime.applyMigrationTransition({ id: 'private-view-v3', run,
        fromApplicationDigest: v2, toApplicationDigest: sha256('application-v3'),
        migration: { artifact: migrationArtifact(privateViewSql, 'private-view-v3'), sql: privateViewSql } })))
        .rejects.toThrow(/permission denied.*archimancy_disposable_private/u);
      await expect(runtime.runAs('alice-token', () => runtime.execute(capabilityAttempt, { mode: 'public-leak' })))
        .rejects.toThrow(/leaked_receipts.*does not exist/u);
      await runtime.reopenEngine();
      await expect(runtime.runAs('alice-token', () => runtime.recover(original.id))).resolves.toMatchObject({ output: { id: 'retained' } });
      const rollbackSql = 'ALTER TABLE work_items DROP COLUMN generation;\n';
      const rollback = await runtime.runAs('alice-token', () => runtime.applyMigrationTransition({ id: 'rollback-v1', run,
        fromApplicationDigest: v2, toApplicationDigest: applicationDigest,
        migration: { artifact: migrationArtifact(rollbackSql, 'rollback-v1'), sql: rollbackSql } }));
      await expect(runtime.verifyMigrationTransition(rollback)).resolves.toBe(true);
      await expect(runtime.runAs('alice-token', () => runtime.recover(original.id))).resolves.toMatchObject({ output: { id: 'retained' } });
      await expect(runtime.runAs('alice-token', () => runtime.applyMigrationTransition({ id: 'forward-v2', run,
        fromApplicationDigest: applicationDigest, toApplicationDigest: v2,
        migration: { artifact: migrationArtifact(forwardSql, 'forward-v2'), sql: forwardSql } }))).rejects.toThrow(/cannot be repeated/u);
      await expect(runtime.runAs('alice-token', () => runtime.applyMigrationTransition({ id: 'conflict', run,
        fromApplicationDigest: sha256('wrong'), toApplicationDigest: v2,
        migration: { artifact: migrationArtifact(forwardSql, 'conflict'), sql: forwardSql } }))).rejects.toThrow(/conflicts/u);
    } finally { await runtime.teardown(); }
  }, 60_000);

  it('rejects unsupported migration bytes and untrusted provider authority before allocation', async () => {
    const parent = await mkdtemp(join(tmpdir(), 'c824-preflight-'));
    try {
      await expect(createDisposablePostgresExecutionRuntime(options(`${migrationSql}\\include /tmp/untrusted.sql\n`, { parentDirectory: parent }))).rejects.toThrow(/unsupported psql/u);
      const pgcryptoSql = 'CREATE EXTENSION IF NOT EXISTS pgcrypto;\n';
      await expect(createDisposablePostgresExecutionRuntime(options(pgcryptoSql, { parentDirectory: parent }))).rejects.toThrow(/pgcrypto.*before allocation/u);
      const trusted = authority();
      const deserialized = { ...trusted } as DisposablePostgresProviderAuthority;
      await expect(createDisposablePostgresExecutionRuntime(options(migrationSql, { authority: deserialized, parentDirectory: parent }))).rejects.toThrow(/untrusted, stale, revoked or expired/u);
      const revoked = authority(); revoked.revoke();
      await expect(createDisposablePostgresExecutionRuntime(options(migrationSql, { authority: revoked, parentDirectory: parent }))).rejects.toThrow(/untrusted/u);
      const staleFixture = authorityFixture();
      captureApplicationProfileProviderAuthority(staleFixture.owner, selection.providerNodeId, profileSelection);
      await expect(createDisposablePostgresExecutionRuntime(options(migrationSql, { authority: staleFixture.authority, parentDirectory: parent }))).rejects.toThrow(/current application-owned profile selection/u);
      const expiredFixture = authorityFixture(() => new Date('2100-01-01T00:00:00.000Z'));
      await expect(createDisposablePostgresExecutionRuntime(options(migrationSql, { authority: expiredFixture.authority, parentDirectory: parent }))).rejects.toThrow(/expired/u);
      for (const forged of [
        { ...selection, profile: 'other' },
        { ...selection, providerNodeId: 'provider.database.forged' },
        { ...selection, configurationDigest: sha256('forged-config') },
        { ...selection, secretDigest: sha256('forged-secret') },
      ]) {
        expect(() => createDisposablePostgresProviderAuthority(forged, {
          profileAuthority: authorityFixture().profileAuthority, expiresAt: '2099-01-01T00:00:00.000Z',
        })).toThrow(/current application-owned profile selection/u);
      }
      const liveFixture = authorityFixture();
      const liveRuntime = await createDisposablePostgresExecutionRuntime(options(migrationSql, {
        authority: liveFixture.authority, parentDirectory: parent,
      }));
      liveRuntime.bindRun(runBinding());
      captureApplicationProfileProviderAuthority(liveFixture.owner, selection.providerNodeId, profileSelection);
      expect(() => liveRuntime.runAs('alice-token', () => undefined)).toThrow(/current application-owned profile selection/u);
      await liveRuntime.teardown();
      expect(await readdir(parent)).toEqual([]);
    } finally { await rm(parent, { recursive: true, force: true }); }
  }, 60_000);

  it('keeps run authority immutable and enforces controlled lease expiry at every boundary', async () => {
    let now = Date.parse('2030-01-01T00:00:00.000Z');
    const clock = () => new Date(now);
    const runtime = await createDisposablePostgresExecutionRuntime(options(migrationSql, { authority: authority(clock), clock }));
    const run = runtime.bindRun(runBinding('2030-01-01T00:01:00.000Z'));
    try {
      expect(runtime.bindRun(runBinding('2030-01-01T00:01:00.000Z'))).toBe(run);
      expect(() => runtime.bindRun({ ...run, sourceDigest: sha256('conflict') })).toThrow(/immutable and conflicts/u);
      const command = await runtime.runAs('alice-token', () => runtime.executeWithReceipt(createItem,
        { id: 'lease-item', label: 'lease' }, { idempotencyKey: 'lease-item' }));
      const reopen = await runtime.reopenEngine();
      const control = await runtime.runAs('alice-token', () => runtime.executeControl({
        id: 'lease-control', run, action: updateControl, input: { id: 'lease-item', label: 'before-expiry' },
      }));
      const forwardSql = 'ALTER TABLE work_items ADD COLUMN lease_generation integer NOT NULL DEFAULT 1;\n';
      const transition = await runtime.runAs('alice-token', () => runtime.applyMigrationTransition({
        id: 'lease-transition', run, fromApplicationDigest: applicationDigest, toApplicationDigest: sha256('lease-v2'),
        migration: { artifact: migrationArtifact(forwardSql, 'lease-transition'), sql: forwardSql },
      }));
      now = Date.parse('2030-01-01T00:02:00.000Z');
      expect(() => runtime.runAs('alice-token', () => undefined)).toThrow(/lease.*expired/u);
      expect(() => runtime.physicalState()).toThrow(/lease.*expired/u);
      await expect(runtime.reopenEngine()).rejects.toThrow(/lease.*expired/u);
      expect(() => runtime.runAs('alice-token', () => runtime.recover(command.id))).toThrow(/lease.*expired/u);
      await expect(runtime.verifyEngineReopen(reopen)).resolves.toBe(false);
      await expect(runtime.verifyControlOccurrence(control)).resolves.toBe(false);
      await expect(runtime.verifyMigrationTransition(transition)).resolves.toBe(false);
      await expect(runtime.verifyFixture({ lease: run.lease, evidence: [] }, run, [])).resolves.toBe(false);
      const claim = { requestId: 'claim', run, action: 'restart', operationId: 'none', evidence: [] };
      expect(() => runtime.sealClaimIntegrity(claim)).toThrow(/lease.*expired/u);
      await expect(runtime.verifyClaimIntegrity({ ...claim, seal: sha256('invented') })).resolves.toBe(false);
    } finally { await runtime.teardown(); }
  }, 60_000);

  it('refuses an undeclared read under a workload\'s declared access, as Local does', async () => {
    // A trigger on the written table reads a second table, which runs as the workload's role.
    const sql = migrationSql.replace('SELECT true AS migration_ready', `CREATE TABLE item_limits (workspace_id text PRIMARY KEY, max_items integer NOT NULL);
CREATE FUNCTION work_items_limit() RETURNS trigger LANGUAGE plpgsql AS $limit$
BEGIN
  PERFORM 1 FROM item_limits WHERE workspace_id = NEW.workspace_id;
  RETURN NEW;
END
$limit$;
CREATE TRIGGER work_items_limit BEFORE INSERT ON work_items FOR EACH ROW EXECUTE FUNCTION work_items_limit();
SELECT true AS migration_ready`);
    const create = async (
      overrides: Pick<DisposablePostgresExecutionRuntimeOptions, 'databaseAccess' | 'allowUnrestrictedTableAccess'> = {},
    ) => {
      const base = options(sql);
      const { databaseAccess: _defaultAccess, ...withoutDefaultAccess } = base;
      const runtime = await createDisposablePostgresExecutionRuntime({ ...withoutDefaultAccess, ...overrides });
      runtime.bindRun(runBinding());
      try {
        return await runtime.runAs('alice-token', () => runtime.execute(createItem, { id: 'one', label: 'alpha' }));
      } finally { await runtime.teardown(); }
    };
    const writesItems = { schema: 'public', table: 'work_items', access: 'write' } as const;
    // Omitting databaseAccess fails closed unless allowUnrestrictedTableAccess: true is explicitly opted into.
    await expect(create()).rejects.toThrow(/requires explicit workload databaseAccess grants/u);
    await expect(create({ databaseAccess: { tables: [writesItems] }, allowUnrestrictedTableAccess: true }))
      .rejects.toThrow(/cannot combine workload databaseAccess with allowUnrestrictedTableAccess/u);
    await expect(create({ databaseAccess: { tables: [writesItems] } })).rejects.toThrow(/permission denied for table item_limits/u);
    await expect(create({ databaseAccess: { tables: [writesItems, { schema: 'public', table: 'item_limits', access: 'read' }] } }))
      .resolves.toMatchObject({ id: 'one', label: 'alpha' });
    // A read-only grant refuses the write itself; a declared table the migration never created is refused at start.
    await expect(create({ databaseAccess: { tables: [{ ...writesItems, access: 'read' }, { schema: 'public', table: 'item_limits', access: 'read' }] } }))
      .rejects.toThrow(/permission denied for table work_items/u);
    await expect(create({ databaseAccess: { tables: [writesItems, { schema: 'public', table: 'never_migrated', access: 'read' }] } }))
      .rejects.toThrow(/POSTGRES_WORKLOAD_GRANT_TABLE_MISSING: public\.never_migrated/u);
    // Explicit allowUnrestrictedTableAccess: true keeps every public application table for pure unit fixtures.
    await expect(create({ allowUnrestrictedTableAccess: true })).resolves.toMatchObject({ id: 'one' });
  }, 60_000);
});

function migrationArtifact(sql: string, receiptName: string): ApplicationPostgresMigrationArtifact {
  return { schemaVersion: 'archimancy.postgresMigration/v1alpha1', application: 'disposable-fixture',
    databaseAuthority: { providerNodeId: selection.providerNodeId, authorityName: selection.authorityName,
      implementationId: selection.implementationId, configurationDigest: selection.configurationDigest,
      runtimeAdapter: selection.runtimeAdapter },
    databaseConsumerNodeIds: ['model.work-item'], contentDigest: sha256(`content:${receiptName}`),
    frameworkDigest: sha256('framework'), sqlDigest: sha256(sql),
    sources: [{ key: `${receiptName}.sql`, digest: sha256(`source:${receiptName}`) }],
    history: { lockScope: 'disposable-fixture:primary', receiptName },
    execution: { format: 'psql', onErrorStop: true, transactionPolicy: 'drizzle-statement-breakpoints/v1' } };
}

function operation(id: string, transport: ApplicationOperationContract['transport'], kind: ApplicationOperationContract['operation']): ApplicationOperationContract {
  return { apiVersion: 'archimancy.operation/v1alpha1', kind: 'applicationOperation', id, model: 'WorkItem', name: id, operation: kind, transport };
}

function sha256(value: string): string { return `sha256:${createHash('sha256').update(value).digest('hex')}`; }
