import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, applicationGraphFor, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { verifyApplicationPostgresRetainedMigrationSource } from '@archimancy/compiler/postgres-retained-migration-source';
import type { ApplicationArtifactDeploymentNode, ApplicationPostgresRetainedMigrationObservation } from '@archimancy/deployment-contract';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it, vi } from 'vitest';
import { applicationPostgresMigrationArtifactRequirement } from '../../compiler/src/application-migrations/artifact.js';
import { emitGeneratedApplicationMigrations } from '../../compiler/src/application-migrations/index.js';
import { acquireApplicationAlchemyLease } from '../src/lease.js';
import { applicationPostgresRetainedRowsPresent, issueApplicationPostgresRetainedMigrationRuntimeForTest, reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest } from '../src/postgres-retained-migration-executor.js';

const snapshotCleanup = vi.hoisted(() => {
  const cause: unknown = undefined;
  const paths: string[] = [];
  return { enabled: false, cause, paths };
});
vi.mock('node:fs/promises', async original => {
  const fs = await original<typeof import('node:fs/promises')>();
  return { ...fs, rm: async (...args: Parameters<typeof fs.rm>) => {
    if (snapshotCleanup.enabled && String(args[0]).includes('/archimancy-retained-drizzle-')) {
      snapshotCleanup.paths.push(String(args[0]));
      throw snapshotCleanup.cause;
    }
    return fs.rm(...args);
  } };
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-managed-drizzle-'));
  const migrations = join(root, 'migrations');
  await mkdir(join(migrations, 'meta'), { recursive: true });
  const files = ['0000_base.sql', '0001_a_parent.sql', '0001_b_parent_check.sql', '0002_after.sql', 'zzzz_tail.sql'];
  for (const [index, name] of files.entries()) await writeFile(join(migrations, name), `SELECT ${index};\n`);
  const entries = [
    { idx: 0, version: '7', when: 1700000000000, tag: '0000_base', breakpoints: true },
    { idx: 42, version: '7', when: 1700000000001, tag: '0002_after', breakpoints: true },
  ];
  const journal = JSON.stringify({ version: '7', dialect: 'postgresql', entries });
  await writeFile(join(migrations, 'meta/_journal.json'), journal);
  const application = app('managed-drizzle-fixture');
  const capability = TransactionalDatabase.named('primary');
  const implementation = Database.postgres({ clusterName: 'managed-primary', namespace: 'application-system', database: 'records' });
  const provider = application.provide(capability, implementation);
  application.profile('cluster', profile => profile.provide(capability, implementation));
  const records = pgTable('records', { id: text('id').primaryKey() });
  const database = application.database.bind('primary', { provider, schema: { records }, migrations: { path: './migrations' } });
  application.model(records, { name: 'Record', database });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing authored graph');
  const plan = application.implementationPlan('cluster');
  const [generated] = await emitGeneratedApplicationMigrations({ graph, implementationPlan: plan,
    entrypoint: join(root, 'app.ts'), outDir: join(root, 'out') });
  if (!generated?.postgresMigration || !generated.drizzleMigrationsPath || !generated.retainedAdoptionPath
    || !generated.retainedSupplemental) throw new Error('Missing selected executor artifacts');
  const migration = generated.postgresMigration;
  const requirement = applicationPostgresMigrationArtifactRequirement({ id: 'artifact.managed-migration', name: generated.name,
    graph, plan, entry: {
      source: generated.sourcePath, sqlDigest: generated.sqlDigest, digest: generated.digest,
      databaseProviderId: generated.databaseProviderId, postgresMigration: migration,
      postgresMigrationDigest: generated.postgresMigrationDigest ?? '', drizzleMigrationsPath: generated.drizzleMigrationsPath,
      retainedAdoption: { source: generated.retainedAdoptionPath, sqlDigest: generated.retainedAdoptionSqlDigest ?? '' },
      retainedSupplemental: generated.retainedSupplemental.map(source => ({ key: source.key, source: source.sourcePath, sqlDigest: source.sqlDigest })),
    } });
  const artifact: ApplicationArtifactDeploymentNode = {
    id: requirement.id, kind: 'artifact', contractVersion: 1, source: {},
    provider: { interface: 'ArtifactBuild', implementation: 'managed-postgres', version: 'v1alpha6' },
    scope: { connectionDigest: `sha256:${'a'.repeat(64)}` }, capabilities: { strategies: ['direct'], alchemy: true },
    configurationDigest: `sha256:${'b'.repeat(64)}`, inputs: {}, outputs: [],
    lifecycle: { ownership: 'application', deletion: 'retain', adoption: 'createOnly' },
    spec: { artifactType: 'migration', sourceDescriptor: requirement.sourceDescriptor,
      postgresMigration: migration, postgresMigrationDigest: generated.postgresMigrationDigest ?? '',
      credentialProjections: requirement.credentialProjections ?? [] },
  };
  const source = await verifyApplicationPostgresRetainedMigrationSource({ artifact: migration,
    artifactDigest: generated.postgresMigrationDigest ?? '', migrationsPath: generated.drizzleMigrationsPath,
    adoptionSqlPath: generated.retainedAdoptionPath, frameworkSqlPath: generated.sourcePath,
    supplementalSqlPaths: generated.retainedSupplemental.map(source => ({ key: source.key, path: source.sourcePath })) });
  const lease = await acquireApplicationAlchemyLease(join(root, 'state'), {
    key: 'managed-fixture', digest: `sha256:${'c'.repeat(64)}`,
  }, { owner: 'fixture', ttlMs: 30_000 });
  return { root, migrations, files, entries, journal, artifact, source, lease };
}

it.each([false, true])('runs the compiler-issued managed Drizzle/supplemental sequence with exact sparse journal prefixes (complete=%s)', async complete => {
  const f = await fixture();
  try {
    const history = f.source.artifact.sourceHistory;
    if (!history) throw new Error('Missing genuine history');
    let observation: ApplicationPostgresRetainedMigrationObservation = { drizzleLedger: [], archimancyHistory: [] };
    const effects: string[] = [];
    const runtime = issueApplicationPostgresRetainedMigrationRuntimeForTest({
      readSelectedConnection: async () => ({ uid: 'inert-secret', resourceVersion: '1', value: 'postgres://app:inert@database:5432/records' }),
      assertConnectionBindingCurrent: async () => {},
      openDatabase: async () => ({ retainedRowsPresent: async () => false, observe: async () => structuredClone(observation), close: async () => {},
        applyDrizzlePending: async path => {
          const parsed = JSON.parse(await readFile(join(path, 'meta/_journal.json'), 'utf8'));
          const prefix = parsed.entries.length;
          expect(parsed.entries).toEqual(f.entries.slice(0, prefix));
          expect(prefix).toBe(effects.length === 0 ? 1 : 2);
          expect(await readFile(join(path, `${parsed.entries[prefix - 1].tag}.sql`), 'utf8'))
            .toBe(f.source.drizzleSources[prefix - 1]?.sql);
          effects.push(`drizzle:${prefix}`);
          observation = { ...observation, drizzleLedger: history.entries.slice(0, prefix).map(entry => ({ hash: entry.hash, createdAt: entry.createdAt })) };
        } }),
      executePsql: async sql => {
        const supplement = f.source.supplementalSql?.find(source => source.sql === sql);
        if (supplement) {
          const source = f.source.artifact.sources.find(source => source.key === supplement.key);
          if (!source) throw new Error('Missing supplement');
          effects.push(supplement.key);
          observation = { ...observation, archimancyHistory: [...observation.archimancyHistory,
            { migrationKind: 'application', migrationKey: source.key, digest: source.digest }] };
        } else if (sql === f.source.adoptionSql) {
          effects.push('adoption');
          observation = { ...observation, adoption: { descriptorDigest: history.descriptorDigest,
            entries: history.entries.map(({ key, digest, hash, createdAt }) => ({ key, digest, hash, createdAt })) } };
        } else if (sql === f.source.frameworkSql) {
          effects.push('framework');
          observation = { ...observation, archimancyHistory: [...observation.archimancyHistory,
            { migrationKind: 'framework', migrationKey: f.source.artifact.frameworkDigest, digest: f.source.artifact.frameworkDigest }] };
        } else throw new Error('Unproven effect bytes');
      },
    });
    const steps: string[] = [];
    for (let index = 0; index < 10; index++) {
      const result = await reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest({ artifact: f.artifact, lease: f.lease, runtime, complete });
      steps.push(result.executed);
      if (result.ready) break;
    }
    expect(effects).toEqual(['drizzle:1', '0001_a_parent.sql', '0001_b_parent_check.sql', 'drizzle:2', 'zzzz_tail.sql', 'adoption', 'framework']);
    expect(steps).toHaveLength(complete ? 1 : 7);
    expect(await readFile(join(f.migrations, 'meta/_journal.json'), 'utf8')).toBe(f.journal);
    await expect(reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest({ artifact: f.artifact, lease: f.lease, runtime }))
      .resolves.toMatchObject({ executed: 'none', ready: true });
  } finally { await f.lease.release(); await rm(f.root, { recursive: true, force: true }); }
});

it('refuses ready/progress when the actual Drizzle owner does not advance its observed prefix', async () => {
  const f = await fixture();
  try {
    const runtime = issueApplicationPostgresRetainedMigrationRuntimeForTest({
      readSelectedConnection: async () => ({ uid: 'inert-secret', resourceVersion: '1', value: 'postgres://app:inert@database:5432/records' }),
      assertConnectionBindingCurrent: async () => {},
      openDatabase: async () => ({ retainedRowsPresent: async () => false, observe: async () => ({ drizzleLedger: [], archimancyHistory: [] }),
        applyDrizzlePending: async () => {}, close: async () => {} }),
      executePsql: async () => { throw new Error('No later phase authority'); },
    });
    await expect(reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest({ artifact: f.artifact, lease: f.lease, runtime }))
      .rejects.toThrow('POSTGRES_RETAINED_MIGRATION_PREFIX_NOT_DURABLE');
  } finally { await f.lease.release(); await rm(f.root, { recursive: true, force: true }); }
});

it('stops complete reconciliation at an unknown supplemental effect without replaying it or entering later phases', async () => {
  const f = await fixture();
  try {
    const history = f.source.artifact.sourceHistory;
    if (!history) throw new Error('Missing genuine history');
    let observation: ApplicationPostgresRetainedMigrationObservation = { drizzleLedger: [], archimancyHistory: [] };
    let supplementalCalls = 0;
    let closes = 0;
    const failure = new Error('unknown supplemental outcome');
    const runtime = issueApplicationPostgresRetainedMigrationRuntimeForTest({
      readSelectedConnection: async () => ({ uid: 'inert-secret', resourceVersion: '1', value: 'postgres://app:inert@database:5432/records' }),
      assertConnectionBindingCurrent: async () => {},
      openDatabase: async () => ({ retainedRowsPresent: async () => false, observe: async () => structuredClone(observation),
        applyDrizzlePending: async () => {
          observation = { ...observation, drizzleLedger: history.entries.slice(0, 1)
            .map(entry => ({ hash: entry.hash, createdAt: entry.createdAt })) };
        }, close: async () => { closes++; } }),
      executePsql: async sql => {
        expect(sql).toBe(f.source.supplementalSql?.[0]?.sql);
        supplementalCalls++;
        throw failure;
      },
    });
    await expect(reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest({
      artifact: f.artifact, lease: f.lease, runtime, complete: true,
    })).rejects.toBe(failure);
    expect(supplementalCalls).toBe(1);
    expect(observation.drizzleLedger).toHaveLength(1);
    expect(observation.archimancyHistory).toEqual([]);
    expect(closes).toBe(2);
    expect(await readFile(join(f.migrations, 'meta/_journal.json'), 'utf8')).toBe(f.journal);
  } finally { await f.lease.release(); await rm(f.root, { recursive: true, force: true }); }
});

it.each([new Error('unknown drizzle outcome'), undefined, null, false])('preserves an unknown Drizzle failure (%s) alongside both snapshot and session cleanup failures', async original => {
  const f = await fixture();
  const removeFailure = new Error('snapshot cleanup failed');
  const closeFailure = new Error('database close failed');
  let applied = 0;
  let closed = 0;
  snapshotCleanup.cause = removeFailure;
  snapshotCleanup.enabled = true;
  try {
    const runtime = issueApplicationPostgresRetainedMigrationRuntimeForTest({
      readSelectedConnection: async () => ({ uid: 'inert-secret', resourceVersion: '1', value: 'postgres://app:inert@database:5432/records' }),
      assertConnectionBindingCurrent: async () => {},
      openDatabase: async () => ({ retainedRowsPresent: async () => false, observe: async () => ({ drizzleLedger: [], archimancyHistory: [] }),
        applyDrizzlePending: async () => { applied++; throw original; },
        close: async () => { closed++; throw closeFailure; } }),
      executePsql: async () => { throw new Error('No later phase authority'); },
    });
    let result: { cause: unknown } | undefined;
    try { await reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest({ artifact: f.artifact, lease: f.lease, runtime, complete: true }); }
    catch (cause) { result = { cause }; }
    expect(result?.cause).toBeInstanceOf(AggregateError);
    if (!(result?.cause instanceof AggregateError)) throw new Error('Expected combined migration failure.');
    const outer = result.cause;
    expect(outer.errors[1]).toBe(closeFailure);
    expect(outer.errors[0]).toBeInstanceOf(AggregateError);
    expect(outer.errors[0].errors).toEqual([original, removeFailure]);
    expect(applied).toBe(1);
    expect(closed).toBe(1);
    expect(snapshotCleanup.paths).toHaveLength(1);
  } finally {
    snapshotCleanup.enabled = false;
    for (const path of snapshotCleanup.paths.splice(0)) await rm(path, { recursive: true, force: true });
    await f.lease.release(); await rm(f.root, { recursive: true, force: true });
  }
});

it('refuses connection rotation between complete phases before opening the replacement database', async () => {
  const f = await fixture();
  try {
    const history = f.source.artifact.sourceHistory;
    if (!history) throw new Error('Missing genuine history');
    let version = '1';
    let observation: ApplicationPostgresRetainedMigrationObservation = { drizzleLedger: [], archimancyHistory: [] };
    const opened: string[] = [];
    let applied = 0;
    let closed = 0;
    const runtime = issueApplicationPostgresRetainedMigrationRuntimeForTest({
      readSelectedConnection: async () => ({ uid: 'inert-secret', resourceVersion: version,
        value: `postgres://app:inert@database-${version}:5432/records` }),
      assertConnectionBindingCurrent: async () => {},
      openDatabase: async connection => { opened.push(connection); return { retainedRowsPresent: async () => false,
        observe: async () => structuredClone(observation),
        applyDrizzlePending: async () => {
          applied++;
          observation = { ...observation, drizzleLedger: history.entries.slice(0, 1)
            .map(entry => ({ hash: entry.hash, createdAt: entry.createdAt })) };
        }, close: async () => { closed++; version = '2'; },
      }; },
      executePsql: async () => { throw new Error('No later phase authority'); },
    });
    await expect(reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest({ artifact: f.artifact,
      lease: f.lease, runtime, complete: true })).rejects.toThrow('POSTGRES_RETAINED_MIGRATION_CONNECTION_CHANGED');
    expect(opened).toEqual(['postgresql://app:inert@database-1:5432/records?application_name=archimancy-retained-migration&gssencmode=disable&sslmode=disable']);
    expect(applied).toBe(1);
    expect(closed).toBe(1);
  } finally { await f.lease.release(); await rm(f.root, { recursive: true, force: true }); }
});

it.each(['same-cause', 'close-only'])('preserves sole failure identity during cleanup (%s)', async mode => {
  const f = await fixture();
  try {
    const history = f.source.artifact.sourceHistory;
    if (!history) throw new Error('Missing genuine history');
    const failure = new Error(mode);
    let observation: ApplicationPostgresRetainedMigrationObservation = { drizzleLedger: [], archimancyHistory: [] };
    let applied = 0;
    let closed = 0;
    const runtime = issueApplicationPostgresRetainedMigrationRuntimeForTest({
      readSelectedConnection: async () => ({ uid: 'inert-secret', resourceVersion: '1', value: 'postgres://app:inert@database:5432/records' }),
      assertConnectionBindingCurrent: async () => {},
      openDatabase: async () => ({ retainedRowsPresent: async () => false, observe: async () => structuredClone(observation),
        applyDrizzlePending: async () => {
          applied++;
          if (mode === 'same-cause') throw failure;
          observation = { ...observation, drizzleLedger: history.entries.slice(0, 1)
            .map(entry => ({ hash: entry.hash, createdAt: entry.createdAt })) };
        }, close: async () => { closed++; throw failure; } }),
      executePsql: async () => { throw new Error('No later phase authority'); },
    });
    await expect(reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest({ artifact: f.artifact,
      lease: f.lease, runtime, complete: true })).rejects.toBe(failure);
    expect(applied).toBe(1);
    expect(closed).toBe(1);
  } finally { await f.lease.release(); await rm(f.root, { recursive: true, force: true }); }
});

it('the fresh-database probe skips framework ledgers, including the owner-only privileged setup ledger', async () => {
  const tables = [
    { schema: 'drizzle', name: '__drizzle_migrations' },
    { schema: 'public', name: 'archimancy_migration_history' },
    { schema: 'public', name: 'archimancy_privileged_setup' },
    { schema: 'public', name: 'orders' },
  ];
  const probed: string[] = [];
  // typecast: the probe calls only sql.unsafe.
  const sql = (orders: boolean) => ({
    unsafe: async (query: string) => {
      if (query.startsWith('SELECT n.nspname')) return tables;
      probed.push(query);
      // The migrating role holds no privilege on the ledgers the platform's setup owns.
      if (query.includes('"archimancy_privileged_setup"')) throw new Error('permission denied for table archimancy_privileged_setup');
      return [{ present: query.includes('"orders"') ? orders : true }];
    },
  }) as never;
  await expect(applicationPostgresRetainedRowsPresent(sql(false))).resolves.toBe(false);
  expect(probed).toEqual(['SELECT EXISTS (SELECT 1 FROM "public"."orders") AS present']);
  await expect(applicationPostgresRetainedRowsPresent(sql(true))).resolves.toBe(true);
});

it('the fresh-database probe reads only the tables the migrating role can read', async () => {
  // static-import-exception: the in-process database loads only in this test.
  const { PGlite } = await import('@electric-sql/pglite');
  const database = new PGlite();
  try {
    await database.exec(`
      CREATE ROLE migrator NOLOGIN;
      GRANT CREATE, USAGE ON SCHEMA public TO migrator;
      CREATE TABLE public.platform_owned_keys (id text PRIMARY KEY);
      INSERT INTO public.platform_owned_keys VALUES ('setup');
      REVOKE ALL ON public.platform_owned_keys FROM PUBLIC;
      SET ROLE migrator;
      CREATE TABLE public.orders (id text PRIMARY KEY);
    `);
    // typecast: the probe calls only sql.unsafe.
    const sql = { unsafe: async (query: string) => (await database.query(query)).rows } as never;
    // The platform's owner-only rows are not application data; the migrator's empty table is fresh.
    await expect(applicationPostgresRetainedRowsPresent(sql)).resolves.toBe(false);
    await database.exec(`INSERT INTO public.orders VALUES ('one')`);
    await expect(applicationPostgresRetainedRowsPresent(sql)).resolves.toBe(true);
  } finally {
    await database.close();
  }
});
