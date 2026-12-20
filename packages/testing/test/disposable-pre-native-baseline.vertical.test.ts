import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { applicationGraphFor } from '@archimancy/archimancy';
import { validateApplicationImplementationProviderAuthority } from '@archimancy/archimancy/profile-authority';
import type { ApplicationOperationContract } from '@archimancy/client';
import { compileTypeKroComposition } from '@archimancy/compiler';
import { canonicalJsonV1String } from '@archimancy/core';
import { createDisposablePostgresExecutionRuntime, createDisposablePostgresProviderAuthority,
  type DisposablePostgresExecutionRuntime, type DisposablePostgresExecutionRuntimeOptions } from '@archimancy/testing';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { application } from './fixtures/pre-native-baseline/application.js';
import { workspaceScratchRoot } from '../../../test-support/workspace-scratch.js';

const sha256 = (value: string) => `sha256:${createHash('sha256').update(value).digest('hex')}`;
const entrypoint = fileURLToPath(new URL('./fixtures/pre-native-baseline/application.ts', import.meta.url));
const migrationsFolder = fileURLToPath(new URL('./fixtures/pre-native-baseline/migrations', import.meta.url));
const auditRead: ApplicationOperationContract = { apiVersion: 'archimancy.operation/v1alpha1',
  kind: 'applicationOperation', id: 'audit.read', model: 'LegacyRow', name: 'audit.read', operation: 'query', transport: 'query' };
const historyRead = { ...auditRead, id: 'history.read' };
const adoptionRead = { ...auditRead, id: 'adoption.read' };
const legacyRead = { ...auditRead, id: 'legacy.read' };
const deliveryRead = { ...auditRead, id: 'delivery.read' };
const controlRead = { ...auditRead, id: 'control.read' };
const seed: ApplicationOperationContract = { ...auditRead, id: 'legacy.seed', transport: 'command' };
const control = { ...seed, id: 'control.seed' };
const forgeHistory = { ...seed, id: 'history.forge' };
const forgeAdoption = { ...seed, id: 'adoption.forge' };
let root: string;
let parentDirectory: string;
let base: Pick<DisposablePostgresExecutionRuntimeOptions, 'application' | 'applicationDigest' | 'authority' | 'migration' | 'principals'>;

beforeAll(async () => {
  root = await mkdtemp(join(await workspaceScratchRoot(), '.tmp-pre-native-baseline-'));
  parentDirectory = join(root, 'engines');
  await mkdir(parentDirectory);
  // One genuine compiler output for all controlled data cases. No retained
  // compiler graphs per SQL variant and no fabricated compiler artifacts.
  const result = await compileTypeKroComposition({ entrypoint, compositionName: 'composition', outDir: join(root, 'compiled'),
    profile: 'starter', executionTarget: 'local', runtimeVersionRange: '^0.1.0',
    handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
    portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
      allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
  });
  if (!result.ok) throw new Error(result.error.message);
  const emitted = result.value.artifacts.migrationArtifacts[0];
  if (!emitted?.postgresMigration) throw new Error('Missing genuine compiler migration.');
  const graph = applicationGraphFor(application);
  if (!graph) throw new Error('Missing authored graph.');
  const plan = application.implementationPlan('starter');
  const selected = emitted.postgresMigration.databaseAuthority;
  const bindings = plan.bindings.filter(binding => binding.implementation === selected.implementationId
    && validateApplicationImplementationProviderAuthority(plan, graph, selected.providerNodeId, binding.id).length === 0);
  if (bindings.length !== 1 || !bindings[0]) throw new Error('Ambiguous selected database binding.');
  const implementation = plan.implementations.find(value => value.id === bindings[0]?.implementation);
  if (!implementation) throw new Error('Missing selected implementation.');
  const authority = createDisposablePostgresProviderAuthority({
    apiVersion: 'archimancy.disposablePostgresBinding/v1alpha1', profile: plan.profile.id, variant: plan.profile.id, ...selected,
    secretDigest: sha256(canonicalJsonV1String(implementation.configurationSources.filter(value => value.kind === 'secret').map(value => value.reference))),
  }, { implementationAuthority: { plan, subject: graph, providerNodeId: selected.providerNodeId, bindingId: bindings[0].id },
    expiresAt: '2099-01-01T00:00:00.000Z' });
  base = { application: graph.metadata.name, applicationDigest: sha256('historical-source'), authority,
    migration: { artifact: emitted.postgresMigration, sql: await readFile(emitted.sourcePath, 'utf8'),
      ...(emitted.retainedAdoptionPath ? { retainedAdoptionSql: await readFile(emitted.retainedAdoptionPath, 'utf8') } : {}),
      ...(emitted.retainedAfterFrameworkPath ? { retainedAfterFrameworkSql: await readFile(emitted.retainedAfterFrameworkPath, 'utf8') } : {}) },
    principals: [{ token: 'a', principalId: 'a', workspaceId: 'a' }, { token: 'b', principalId: 'b', workspaceId: 'b' }] };
}, 120_000);

afterAll(async () => { if (root) await rm(root, { recursive: true, force: true }); });

async function options(prefixLength = 1): Promise<DisposablePostgresExecutionRuntimeOptions> {
  return { ...base, parentDirectory,
    historicalBaseline: { owner: 'drizzle-orm/postgres@0.45.2', entrypoint, migrationsFolder,
      journalDigest: sha256(await readFile(join(migrationsFolder, 'meta/_journal.json'), 'utf8')), prefixLength },
    queries: [
      { operationId: auditRead.id, handle: (_input, context) => context.database.select({ table: 'archimancy_authority_audit', columns: ['id'] }) },
      { operationId: historyRead.id, handle: (_input, context) => context.database.select({ table: 'archimancy_migration_history',
        columns: ['digest', 'migration_key', 'migration_kind', 'source_key', 'source_digest'], orderBy: [{ column: 'migration_key' }] }) },
      { operationId: adoptionRead.id, handle: (_input, context) => context.database.select({ table: 'archimancy_migration_adoption_sources',
        columns: ['source_key', 'source_digest'], orderBy: [{ column: 'source_index' }] }) },
      { operationId: legacyRead.id, handle: (_input, context) => context.database.select({ table: 'legacy_rows', columns: ['id', 'payload'] }) },
      { operationId: deliveryRead.id, handle: (_input, context) => context.database.select({ table: 'legacy_rows', columns: ['id', 'delivery'] }) },
      { operationId: controlRead.id, handle: (_input, context) => context.database.select({ table: 'migration_control', columns: ['id'] }) },
    ],
    commands: [
      { operationId: seed.id, async handle(input, context) {
        if (typeof input !== 'string') throw new Error('Controlled payload must be explicit.');
        await context.database.insert({ table: 'legacy_rows', values: { id: 'retained', payload: input } });
        return { id: 'retained' };
      } },
      { operationId: control.id, async handle(input, context) {
        if (typeof input !== 'string' || !['probe-private', 'forge-ledger-after', 'forge-prefix-after',
          'missing-target-after', 'changed-target-after', 'missing-framework-after', 'changed-framework-after',
          'abort-after-framework', 'clear-abort', 'clear-historical'].includes(input)) {
          throw new Error('Controlled migration probe must be explicit.');
        }
        if (input === 'clear-abort') {
          await context.database.update({ table: 'migration_control', values: { id: 'abort-cleared' },
            where: [{ column: 'id', equals: 'abort-after-framework' }] }); return {};
        }
        if (input === 'clear-historical') {
          await context.database.update({ table: 'legacy_rows', values: { payload: 'recovered' },
            where: [{ column: 'id', equals: 'retained' }] }); return {};
        }
        await context.database.insert({ table: 'migration_control', values: { id: input } }); return {};
      } },
      { operationId: forgeHistory.id, async handle(_input, context) {
        await context.database.insert({ table: 'archimancy_migration_history', values: { digest: 'forged', name: 'forged',
          migration_kind: 'application', migration_key: '0002_native.sql' } }); return {};
      } },
      { operationId: forgeAdoption.id, handle: (_input, context) => context.database.update({
        table: 'archimancy_migration_adoption_sources', values: { source_digest: 'forged' },
        where: [{ column: 'source_key', equals: '0000_rows.sql' }],
      }) },
    ],
    allowUnrestrictedTableAccess: true,
  };
}

async function bind(runtime: DisposablePostgresExecutionRuntime, id: string) {
  return runtime.bindRun({ runId: id, sourceRevision: 'neutral-fixture', sourceDigest: sha256(await readFile(entrypoint, 'utf8')),
    lease: { id: `${id}-lease`, scope: `qualification/${id}`, expiresAt: '2099-01-01T00:00:00.000Z' },
    artifacts: { sql: base.migration.artifact.sqlDigest } });
}

it('executes a faithful prefix and preserves nonempty rows/observed history on the pending guard', async () => {
  const runtime = await createDisposablePostgresExecutionRuntime(await options());
  try {
    const run = await bind(runtime, 'nonempty');
    await expect(runtime.runAs('a', () => runtime.snapshotQuery(auditRead, {}))).rejects.toThrow(/does not exist/u);
    expect(() => runtime.migrationReceipt).toThrow(/native migration.*not.*completed/u);
    expect((await runtime.historicalBaselineState()).sources.map(source => source.key)).toEqual(['0000_rows.sql']);
    await runtime.runAs('a', () => runtime.execute(seed, 'preserved', { idempotencyKey: 'seed' }));
    const baseline = await runtime.runAs('a', () => runtime.applyHistoricalBaseline(2));
    expect(baseline.sources.map(source => source.key)).toEqual(['0000_rows.sql', '0001_delivery.sql']);
    await expect(runtime.runAs('a', () => runtime.applyHistoricalBaseline(2))).resolves.toEqual(baseline);
    await expect(runtime.runAs('a', () => runtime.applyHistoricalBaseline(1))).rejects.toThrow(/decreased/u);
    await expect(runtime.runAs('a', () => runtime.executeGeneratedModel('missing', {}, { id: 'delivery' }))).rejects.toThrow(/baseline stage/u);
    const adopted = await runtime.runAs('a', () => runtime.adoptHistoricalBaseline());
    expect(adopted).toMatchObject({ adopted: true, nativeReady: false });
    await expect(runtime.runAs('a', () => runtime.adoptHistoricalBaseline())).resolves.toEqual(adopted);
    await expect(runtime.runAs('a', () => runtime.execute(forgeHistory, {}, { idempotencyKey: 'forged' }))).rejects.toThrow(/permission denied/u);
    const before = await runtime.runAs('a', () => runtime.snapshotQuery(historyRead, {}));
    await expect(runtime.runAs('a', () => runtime.applyMigrationTransition({ id: 'guarded', run,
      fromApplicationDigest: base.applicationDigest, toApplicationDigest: sha256('native-source'), migration: base.migration })))
      .rejects.toThrow(/explicit retained conversion required/u);
    expect((await runtime.runAs('b', () => runtime.snapshotQuery(historyRead, {}))).value).toEqual(before.value);
    await expect(runtime.runAs('b', () => runtime.snapshotQuery(legacyRead, {}))).resolves.toMatchObject({ value: [{ id: 'retained', payload: 'preserved' }] });
    await expect(runtime.runAs('a', () => runtime.snapshotQuery(auditRead, {}))).rejects.toThrow(/does not exist/u);
    expect(await runtime.historicalBaselineState()).toEqual(adopted);
    await runtime.reopenEngine();
    expect(await runtime.historicalBaselineState()).toEqual(adopted);
  } finally { await runtime.teardown(); }
  expect(await readdir(parentDirectory)).toEqual([]);
}, 60_000);

it('rolls back a real historical failure and resumes exact multi-command SQL after reopen', async () => {
  for (const payload of ['reject-historical', 'probe-private-historical']) {
    const runtime = await createDisposablePostgresExecutionRuntime(await options());
    try {
      await bind(runtime, `historical-${payload}`);
      await runtime.runAs('a', () => runtime.execute(seed, payload, { idempotencyKey: 'seed' }));
      const before = await runtime.historicalBaselineState();
      await expect(runtime.runAs('a', () => runtime.applyHistoricalBaseline(2))).rejects.toMatchObject({
        cause: { code: payload === 'reject-historical' ? 'P0001' : '42501',
          message: payload === 'reject-historical' ? 'controlled historical failure' : expect.stringContaining('archimancy_disposable_private') },
      });
      expect(await runtime.historicalBaselineState()).toEqual(before);
      expect(() => runtime.migrationReceipt).toThrow(/not completed/u);
      await expect(runtime.runAs('b', () => runtime.snapshotQuery(legacyRead, {})))
        .resolves.toMatchObject({ value: [{ id: 'retained', payload }] });
      await expect(runtime.runAs('b', () => runtime.snapshotQuery(controlRead, {}))).resolves.toMatchObject({ value: [] });
      await expect(runtime.runAs('a', () => runtime.snapshotQuery(deliveryRead, {}))).rejects.toThrow(/does not exist/u);
      await runtime.reopenEngine();
      expect(await runtime.historicalBaselineState()).toEqual(before);
      await runtime.runAs('a', () => runtime.execute(control, 'clear-historical', { idempotencyKey: 'clear' }));
      const recovered = await runtime.runAs('a', () => runtime.applyHistoricalBaseline(2));
      expect(recovered.sources.map(source => source.key)).toEqual(['0000_rows.sql', '0001_delivery.sql']);
      expect(recovered.nativeReady).toBe(false);
      await expect(runtime.runAs('b', () => runtime.snapshotQuery(deliveryRead, {})))
        .resolves.toMatchObject({ value: [{ id: 'retained', delivery: null }] });
    } finally { await runtime.teardown(); }
  }
  expect(await readdir(parentDirectory)).toEqual([]);
}, 60_000);

it('completes empty/native and already-applied transitions without a baseline fallback', async () => {
  for (const prefixLength of [2, 3]) {
    const runtime = await createDisposablePostgresExecutionRuntime(await options(prefixLength));
    try {
      const run = await bind(runtime, `empty-${prefixLength}`);
      expect(() => runtime.migrationReceipt).toThrow(/not completed/u);
      await runtime.runAs('a', () => runtime.adoptHistoricalBaseline());
      const receipt = await runtime.runAs('a', () => runtime.applyMigrationTransition({ id: 'native', run,
        fromApplicationDigest: base.applicationDigest, toApplicationDigest: sha256('native-source'), migration: base.migration }));
      expect(await runtime.verifyMigrationTransition(receipt)).toBe(true);
      expect((await runtime.historicalBaselineState()).nativeReady).toBe(true);
      expect(runtime.migrationReceipt.digest).toBe(sha256(JSON.stringify(base.migration.artifact)));
      expect((await runtime.runAs('b', () => runtime.snapshotQuery(historyRead, {}))).value)
        .not.toEqual(expect.arrayContaining([expect.objectContaining({ migration_key: '0000_rows.sql' })]));
      expect((await runtime.runAs('b', () => runtime.snapshotQuery(adoptionRead, {}))).value)
        .toEqual(base.migration.artifact.sourceHistory?.entries.map(source => ({ source_key: source.key, source_digest: source.digest })));
      await expect(runtime.runAs('a', () => runtime.execute(forgeAdoption, {}, { idempotencyKey: 'forged-adoption' })))
        .rejects.toThrow(/permission denied/u);
      await expect(runtime.runAs('b', () => runtime.snapshotQuery(auditRead, {}))).resolves.toMatchObject({ value: [] });
      await runtime.reopenEngine();
      expect((await runtime.historicalBaselineState()).nativeReady).toBe(true);
    } finally { await runtime.teardown(); }
  }
  const { historicalBaseline, ...nativeOptions } = await options();
  expect(historicalBaseline?.prefixLength).toBe(1);
  // v5 cannot execute a Drizzle journal from psql bytes alone. Older non-journal
  // constructors remain covered by the ordinary disposable-runtime suite.
  await expect(createDisposablePostgresExecutionRuntime(nativeOptions)).rejects.toThrow(/explicit source-owned historical baseline/u);
  expect(await readdir(parentDirectory)).toEqual([]);
}, 60_000);

it('refuses actual forged Drizzle ledger and unknown native history without importing either', async () => {
  for (const payload of ['forge-ledger', 'unknown-history']) {
    const runtime = await createDisposablePostgresExecutionRuntime(await options());
    try {
      await bind(runtime, payload);
      await runtime.runAs('a', () => runtime.execute(seed, payload, { idempotencyKey: 'seed' }));
      if (payload === 'forge-ledger') {
        await expect(runtime.runAs('a', () => runtime.applyHistoricalBaseline(2))).rejects.toThrow(/ledger.*forged/u);
        await expect(runtime.historicalBaselineState()).rejects.toThrow(/ledger/u);
      } else {
        await runtime.runAs('a', () => runtime.applyHistoricalBaseline(2));
        await expect(runtime.runAs('a', () => runtime.adoptHistoricalBaseline())).rejects.toThrow(/unknown native history/u);
        expect((await runtime.historicalBaselineState()).adopted).toBe(false);
      }
    } finally { await runtime.teardown(); }
  }
  expect(await readdir(parentDirectory)).toEqual([]);
}, 60_000);

it('keeps after-framework SQL restricted across emitted commits and restores the owner on failure', async () => {
  const runtime = await createDisposablePostgresExecutionRuntime(await options(2));
  try {
    const run = await bind(runtime, 'private');
    await runtime.runAs('a', () => runtime.execute(control, 'probe-private', { idempotencyKey: 'probe' }));
    await runtime.runAs('a', () => runtime.adoptHistoricalBaseline());
    await expect(runtime.runAs('a', () => runtime.applyMigrationTransition({ id: 'private', run,
      fromApplicationDigest: base.applicationDigest, toApplicationDigest: sha256('native-source'), migration: base.migration })))
      .rejects.toThrow(/permission denied/u);
    expect((await runtime.historicalBaselineState()).nativeReady).toBe(false);
    await expect(runtime.runAs('b', () => runtime.snapshotQuery(legacyRead, {}))).resolves.toMatchObject({ value: [] });
  } finally { await runtime.teardown(); }
  expect(await readdir(parentDirectory)).toEqual([]);
}, 60_000);

it('denies completion for pending custody corruption and rejects its already-corrupted retry', async () => {
  for (const probe of ['forge-ledger-after', 'forge-prefix-after']) {
    const runtime = await createDisposablePostgresExecutionRuntime(await options(2));
    try {
      const run = await bind(runtime, probe);
      await runtime.runAs('a', () => runtime.execute(control, probe, { idempotencyKey: 'probe' }));
      await runtime.runAs('a', () => runtime.adoptHistoricalBaseline());
      const request = { id: probe, run, fromApplicationDigest: base.applicationDigest,
        toApplicationDigest: sha256('native-source'), migration: base.migration };
      const error = probe === 'forge-ledger-after' ? /Historical ledger.*forged/u : /Retained adoption source custody/u;
      await expect(runtime.runAs('a', () => runtime.applyMigrationTransition(request))).rejects.toThrow(error);
      expect(() => runtime.migrationReceipt).toThrow(/not completed/u);
      await expect(runtime.runAs('a', () => runtime.executeGeneratedModel('missing', {}, { id: 'delivery' })))
        .rejects.toThrow(/baseline stage/u);
      // Genuine emitted phases already committed. Do not describe this late
      // postcondition denial as rollback of source/framework SQL or repair data.
      const history = await runtime.runAs('b', () => runtime.snapshotQuery(historyRead, {}));
      const afterSource = base.migration.artifact.sources.find(source => source.phase === 'after-framework');
      if (!afterSource) throw new Error('Missing actual compiled after-framework source.');
      expect(history.value).toEqual(expect.arrayContaining([
        expect.objectContaining({ migration_key: afterSource.key }),
      ]));
      // The corruption is now present before any next transition executes.
      // Native readiness/digest never advanced, so use the original source state.
      // For ledger corruption the source also removed its ordinary0002 receipt:
      // absence of the precondition would reexecute CREATE TABLE and yield an
      // already-exists error, not the required historical custody rejection.
      await expect(runtime.runAs('a', () => runtime.applyMigrationTransition({ ...request, id: `${probe}-retry` })))
        .rejects.toThrow(error);
      expect(() => runtime.migrationReceipt).toThrow(/not completed/u);
      await expect(runtime.historicalBaselineState()).rejects.toThrow(error);
    } finally { await runtime.teardown(); }
  }
  expect(await readdir(parentDirectory)).toEqual([]);
}, 60_000);

it('refuses missing or changed newly applied target custody with the historical prefix intact', async () => {
  for (const probe of ['missing-target-after', 'changed-target-after', 'missing-framework-after', 'changed-framework-after']) {
    const runtime = await createDisposablePostgresExecutionRuntime(await options(2));
    try {
      const run = await bind(runtime, probe);
      await runtime.runAs('a', () => runtime.execute(control, probe, { idempotencyKey: 'probe' }));
      const adopted = await runtime.runAs('a', () => runtime.adoptHistoricalBaseline());
      expect(adopted.sources.map(source => source.key)).toEqual(['0000_rows.sql', '0001_delivery.sql']);
      const request = { id: probe, run, fromApplicationDigest: base.applicationDigest,
        toApplicationDigest: sha256('native-source'), migration: base.migration };
      const error = probe.includes('framework') ? /Native target history/u : /Retained adoption source custody/u;
      await expect(runtime.runAs('a', () => runtime.applyMigrationTransition(request))).rejects.toThrow(error);
      expect(() => runtime.migrationReceipt).toThrow(/not completed/u);
      // Source and framework phases actually committed; the incomplete target
      // must remain visible instead of being repaired or called rolled back.
      const history = await runtime.runAs('b', () => runtime.snapshotQuery(adoptionRead, {}));
      expect(history.value).toEqual(expect.arrayContaining(base.migration.artifact.sources.slice(0, 2).map(source =>
        expect.objectContaining({ source_key: source.key, source_digest: source.digest }))));
      await expect(runtime.historicalBaselineState()).rejects.toThrow(error);
      await expect(runtime.reopenEngine()).rejects.toThrow(error);
      expect(() => runtime.migrationReceipt).toThrow(/not completed/u);
      await expect(runtime.runAs('a', () => runtime.applyMigrationTransition({ ...request, id: `${probe}-retry` })))
        .rejects.toThrow(error);
      await expect(runtime.runAs('a', () => runtime.executeGeneratedModel('missing', {}, { id: 'delivery' })))
        .rejects.toThrow(/baseline stage/u);
    } finally { await runtime.teardown(); }
  }
  expect(await readdir(parentDirectory)).toEqual([]);
}, 60_000);

it('recovers a legitimate contiguous partial target and committed enum preparation without rewriting SQL', async () => {
  const runtime = await createDisposablePostgresExecutionRuntime(await options(2));
  try {
    const run = await bind(runtime, 'partial-recovery');
    await runtime.runAs('a', () => runtime.execute(control, 'abort-after-framework', { idempotencyKey: 'abort' }));
    await runtime.runAs('a', () => runtime.adoptHistoricalBaseline());
    const request = { id: 'partial', run, fromApplicationDigest: base.applicationDigest,
      toApplicationDigest: sha256('native-source'), migration: base.migration };
    await expect(runtime.runAs('a', () => runtime.applyMigrationTransition(request))).rejects.toThrow(/controlled phase failure/u);
    expect((await runtime.historicalBaselineState()).nativeReady).toBe(false);
    const partial = await runtime.runAs('b', () => runtime.snapshotQuery(historyRead, {}));
    const afterSource = base.migration.artifact.sources.find(source => source.phase === 'after-framework');
    if (!afterSource) throw new Error('Missing real after-framework source.');
    expect(partial.value).toEqual(expect.arrayContaining([
      expect.objectContaining({ migration_kind: 'application-preparation', source_key: afterSource.key, source_digest: afterSource.digest }),
    ]));
    await runtime.reopenEngine();
    await runtime.runAs('a', () => runtime.execute(control, 'clear-abort', { idempotencyKey: 'clear-abort' }));
    const receipt = await runtime.runAs('a', () => runtime.applyMigrationTransition({ ...request, id: 'recovered' }));
    expect(await runtime.verifyMigrationTransition(receipt)).toBe(true);
    expect((await runtime.historicalBaselineState()).nativeReady).toBe(true);
    expect(runtime.migrationReceipt.digest).toBe(sha256(JSON.stringify(base.migration.artifact)));
    await runtime.reopenEngine();
    expect((await runtime.historicalBaselineState()).nativeReady).toBe(true);
  } finally { await runtime.teardown(); }
  expect(await readdir(parentDirectory)).toEqual([]);
}, 60_000);

it('rejects missing or changed retained phase bytes before engine allocation', async () => {
  const admitted = await options();
  const fields: readonly ('retainedAdoptionSql' | 'retainedAfterFrameworkSql')[] = ['retainedAdoptionSql', 'retainedAfterFrameworkSql'];
  for (const field of fields) {
    for (const replacement of [undefined, 'SELECT 1;']) {
      const migration = { ...admitted.migration };
      if (replacement === undefined) delete migration[field];
      else migration[field] = replacement;
      await expect(createDisposablePostgresExecutionRuntime({ ...admitted, migration }))
        .rejects.toThrow(/Exact compiler-emitted retained/u);
      expect(await readdir(parentDirectory)).toEqual([]);
    }
  }
});

it('revalidates an expired lease before historical or pending Drizzle dispatch', async () => {
  for (const action of ['historical', 'retained']) {
    let armed = false;
    let reads = 0;
    const expiryRead = action === 'historical' ? 4 : 5;
    const runtime = await createDisposablePostgresExecutionRuntime({ ...await options(action === 'historical' ? 1 : 2),
      clock: () => armed && ++reads >= expiryRead ? new Date('2100-01-01T00:00:00.000Z') : new Date('2026-10-05T00:00:00.000Z'),
    });
    try {
      const run = await bind(runtime, `lease-${action}`);
      if (action === 'retained') await runtime.runAs('a', () => runtime.adoptHistoricalBaseline());
      const before = await runtime.historicalBaselineState();
      armed = true;
      // Expiry is observed only after the entry/admission clock reads. The
      // unchanged old path ran real pending SQL before its next clock read.
      const effect = () => action === 'historical' ? runtime.applyHistoricalBaseline(2)
        : runtime.applyMigrationTransition({ id: 'expired', run, fromApplicationDigest: base.applicationDigest,
          toApplicationDigest: sha256('native-source'), migration: base.migration });
      await expect(runtime.runAs('a', effect)).rejects.toThrow(/expired/u);
      expect(reads).toBe(expiryRead);
      armed = false;
      expect(await runtime.historicalBaselineState()).toEqual(before);
      expect(() => runtime.migrationReceipt).toThrow(/not completed/u);
      if (action === 'retained') {
        await expect(runtime.runAs('b', () => runtime.snapshotQuery(auditRead, {}))).rejects.toThrow(/does not exist/u);
        await expect(runtime.runAs('b', () => runtime.snapshotQuery(adoptionRead, {}))).rejects.toThrow(/does not exist/u);
      } else {
        await expect(runtime.runAs('b', () => runtime.snapshotQuery(deliveryRead, {}))).rejects.toThrow(/does not exist/u);
      }
      await runtime.reopenEngine();
      expect(await runtime.historicalBaselineState()).toEqual(before);
    } finally { armed = false; await runtime.teardown(); }
  }
  expect(await readdir(parentDirectory)).toEqual([]);
}, 60_000);

it('rejects edited provenance and copied/revoked authority before engine allocation', async () => {
  const admitted = await options();
  if (!admitted.historicalBaseline) throw new Error('Missing explicit baseline.');
  const malformed: [string, string | number][] = [['owner', 'unsupported'], ['prefixLength', 0], ['prefixLength', 4], ['prefixLength', 1.1],
    ['journalDigest', sha256('wrong')], ['entrypoint', '/no/source.env'], ['migrationsFolder', join(root, 'unbound')]];
  for (const [field, value] of malformed) {
    const declaration = { ...admitted.historicalBaseline };
    Reflect.set(declaration, field, value);
    await expect(createDisposablePostgresExecutionRuntime({ ...admitted, historicalBaseline: declaration })).rejects.toThrow();
    expect(await readdir(parentDirectory)).toEqual([]);
  }
  for (const sources of [[...base.migration.artifact.sources].reverse(), base.migration.artifact.sources.map(source => ({ ...source, digest: sha256('edited') }))]) {
    await expect(createDisposablePostgresExecutionRuntime({ ...admitted, migration: { ...base.migration,
      artifact: { ...base.migration.artifact, sources } } })).rejects.toThrow();
    expect(await readdir(parentDirectory)).toEqual([]);
  }
  await expect(createDisposablePostgresExecutionRuntime({ ...admitted, authority: { ...base.authority } })).rejects.toThrow(/untrusted/u);
  const runtime = await createDisposablePostgresExecutionRuntime(admitted);
  try {
    await bind(runtime, 'revoked');
    base.authority.revoke();
    await expect(runtime.historicalBaselineState()).rejects.toThrow(/revoked/u);
    await expect(createDisposablePostgresExecutionRuntime(admitted)).rejects.toThrow(/revoked/u);
  } finally { await runtime.teardown(); }
  expect(await readdir(parentDirectory)).toEqual([]);
}, 60_000);
