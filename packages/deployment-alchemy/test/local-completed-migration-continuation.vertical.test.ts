// Genuine v6 compiler emission/source verification and real Alchemy registry
// with SQLite. The additive case uses PostgreSQL in PGlite with inert
// container and credential observation.
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, applicationGraphFor, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { PGlite } from '@electric-sql/pglite';
import { digestApplicationDeploymentValue, type ApplicationLocalRuntimeMigration } from '@archimancy/deployment-contract';
import { pgTable, text } from 'drizzle-orm/pg-core';
import * as LocalProvider from 'alchemy/Local/LocalProvider';
import { Resource } from 'alchemy/Resource';
import * as ConfigProvider from 'effect/ConfigProvider';
import * as Effect from 'effect/Effect';
import { expect, it, vi } from 'vitest';
import { emitGeneratedApplicationMigrations } from '../../compiler/src/application-migrations/index.js';
import { applicationPostgresMigrationArtifactRequirement } from '../../compiler/src/application-migrations/artifact.js';
import { applicationMigrationAdoptionHistorySql, applicationMigrationHistorySql } from '../../compiler/src/application-migrations/script.js';
import { type LocalAdditivePostgresMigration, assertLocalAdditivePostgresMigrationAdmitted,
  createLocalCompletedMigrationContinuation, localScopedDatabaseReplacementPlan, localScopedDatabaseReplacements } from '../src/local-completed-migration-continuation.js';
import { withConfiguredApplicationAlchemyStack } from '../src/application-stack-runtime.js';
import { applicationAlchemyState } from '../src/state.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import { acquireApplicationAlchemyOperationalLease } from '../src/operational-lease.js';
import { reconcileApplicationLocalPostgresMigrationDeployment } from '../src/postgres-retained-migration-executor.js';
import { classifyLocalAdditivePostgresMigrationSql } from '../src/local-additive-postgres-migration-sql.js';

const nativeFixture = vi.hoisted((): { database: PGlite | undefined } => ({ database: undefined }));
vi.mock('../src/local-postgres-docker-authority.js', async original => ({
  ...await original<typeof import('../src/local-postgres-docker-authority.js')>(),
  observeApplicationLocalPostgresDockerReconciliationAuthorities: async () => [],
}));
vi.mock('../src/local-postgres-connection.js', async original => ({
  ...await original<typeof import('../src/local-postgres-connection.js')>(),
  observeApplicationLocalPostgresRestrictedRuntime: async () => ({
    role: 'neutral', environmentValue: () => 'postgres://neutral:fixture@127.0.0.1:25432/records',
  }),
}));
vi.mock('postgres', async original => {
  const actual = await original<{ readonly default: typeof import('postgres') }>();
  return { ...actual, default: Object.assign(() => {
    if (!nativeFixture.database) throw new Error('Neutral SQL fixture missing');
    const database = nativeFixture.database;
    return {
      begin: (use: (sql: ReturnType<typeof fixtureSql>) => Promise<void>) =>
        database.transaction(transaction => use(fixtureSql(transaction))),
      end: async () => {},
    };
  }, actual.default) };
});

function fixtureSql(engine: Pick<PGlite, 'query'>) {
  const unsafe = async (sql: string, values: unknown[] = []) => (await engine.query(sql, values)).rows;
  return Object.assign((parts: TemplateStringsArray, ...values: unknown[]) => {
    const sql = parts.reduce((query, part, index) => query + (index === 0 ? '' : '$' + index) + part, '');
    return unsafe(sql, values);
  }, { unsafe });
}

vi.mock('alchemy/AlchemyContext', async importOriginal => {
  const actual = await importOriginal<typeof import('alchemy/AlchemyContext')>();
  // static-import-exception: Vitest hoists the inert context facade.
  const Layer = await import('effect/Layer');
  return { ...actual, AlchemyContextLive: Layer.succeed(actual.AlchemyContext,
    { dotAlchemy: 'neutral-completed-migration', dev: true, adopt: false }) };
});
vi.mock('alchemy/Util/ConfigProvider', () => ({ loadConfigProvider() { throw new Error('No ambient configuration'); } }));

interface Scoped extends Resource<'Fixture.CompletedMigration', { digest: string; worker?: string; dependency?: number }, { token: number }> {}
const Scoped = Resource<Scoped>('Fixture.CompletedMigration');

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'neutral-migration-update-'));
  const migrations = join(root, 'migrations'); await mkdir(join(migrations, 'meta'), { recursive: true });
  await writeFile(join(migrations, '0000_records.sql'), 'CREATE TABLE records (id text PRIMARY KEY);');
  await writeFile(join(migrations, '0001_parents.sql'), 'CREATE TABLE parents (id text PRIMARY KEY);');
  await writeFile(join(migrations, 'meta/_journal.json'), JSON.stringify({ version: '7', dialect: 'postgresql', entries: [
    { idx: 0, version: '7', when: 1700000000000, tag: '0000_records', breakpoints: true },
  ] }));
  const application = app('neutral-migration-update');
  const requirement = TransactionalDatabase.named('primary'), implementation = Database.postgres.local();
  const provider = application.provide(requirement, implementation);
  application.profile('local', profile => { profile.provide(requirement, implementation); });
  const records = pgTable('records', { id: text('id').primaryKey() });
  const database = application.database.bind('primary', { provider, schema: { records }, migrations: { path: './migrations' } });
  application.model(records, { name: 'Record', database });
  const graph = applicationGraphFor(application.composition); if (!graph) throw new Error('Missing authored graph');
  const plan = application.implementationPlan('local');
  const emission = async (name: string, workspace = root): Promise<ApplicationLocalRuntimeMigration> => {
    const [generated] = await emitGeneratedApplicationMigrations({ graph, implementationPlan: plan,
      entrypoint: join(workspace, 'application.ts'), outDir: join(root, name) });
    if (!generated?.postgresMigration || !generated.drizzleMigrationsPath || !generated.retainedAdoptionPath || !generated.retainedSupplemental || !generated.postgresMigrationDigest || !generated.retainedAdoptionSqlDigest) throw new Error('Missing genuine v6 source');
    const projected = applicationPostgresMigrationArtifactRequirement({ id: 'migration.records', name: generated.name, graph, plan,
      entry: { source: generated.sourcePath, sqlDigest: generated.sqlDigest, digest: generated.digest,
        databaseProviderId: generated.databaseProviderId, postgresMigration: generated.postgresMigration,
        postgresMigrationDigest: generated.postgresMigrationDigest, drizzleMigrationsPath: generated.drizzleMigrationsPath,
        retainedAdoption: { source: generated.retainedAdoptionPath, sqlDigest: generated.retainedAdoptionSqlDigest },
        retainedSupplemental: generated.retainedSupplemental.map(value => ({ key: value.key, source: value.sourcePath, sqlDigest: value.sqlDigest })) } });
    if (!projected.postgresMigration || !projected.postgresMigrationDigest || !projected.databaseConsumerNodeIds) throw new Error('Missing complete projected migration');
    return { nodeId: 'migration:records', implementationId: generated.postgresMigration.databaseAuthority.implementationId,
      artifact: { id: projected.id, spec: { artifactType: 'migration', sourceDescriptor: projected.sourceDescriptor,
        postgresMigration: projected.postgresMigration, postgresMigrationDigest: projected.postgresMigrationDigest,
        databaseConsumerNodeIds: projected.databaseConsumerNodeIds, executionNodeIds: [] } }, dependencyNodeIds: ['neutral.container', 'neutral.data'] };
  };
  return { root, migrations, emission, first: await emission('one'), next: await emission('two') };
}

async function candidateWithSuffix(f: Awaited<ReturnType<typeof fixture>>, name: string, sql: string) {
  const workspace = join(f.root, name);
  const migrations = join(workspace, 'migrations');
  await cp(f.migrations, migrations, { recursive: true });
  await writeFile(join(migrations, '0002_suffix.sql'), sql);
  await writeFile(join(migrations, 'meta/_journal.json'), JSON.stringify({ version: '7', dialect: 'postgresql', entries: [
    { idx: 0, version: '7', when: 1700000000000, tag: '0000_records', breakpoints: true },
    { idx: 2, version: '7', when: 1700000001000, tag: '0002_suffix', breakpoints: true },
  ] }));
  return f.emission(name + '-emission', workspace);
}

it('admits only a proved additive journal suffix from a separately prepared workspace', async () => {
  const f = await fixture();
  const continuation = createLocalCompletedMigrationContinuation(async () => {});
  try {
    await continuation.completed(f.first);
    const candidate = await candidateWithSuffix(f, 'compatible', 'ALTER TABLE "records" ADD COLUMN "note" text;\n--> statement-breakpoint\nCREATE TABLE "neutral" ("id" bigint PRIMARY KEY);');
    const updates = new Map<string, LocalAdditivePostgresMigration>();
    const prepared = await continuation.prepare([candidate], true, updates);
    expect(prepared.get(candidate.nodeId)).toBe(candidate);
    const proof = updates.get(candidate.nodeId);
    if (!proof) throw new Error('Expected an admitted suffix');
    expect(proof.prior.artifact.sourceHistory?.entries.map(entry => entry.key)).toEqual(['0000_records.sql']);
    expect(proof.candidate.artifact.sourceHistory?.entries.map(entry => entry.key)).toEqual(['0000_records.sql', '0002_suffix.sql']);
    expect(() => assertLocalAdditivePostgresMigrationAdmitted({ ...proof })).toThrow('ADDITIVE_ADMISSION_REQUIRED');
    expect(continuation.completedSelection([f.first])).toHaveLength(1);
    await expect(continuation.prepare([candidate], true)).rejects.toThrow('REQUIRES_FRESH_ADMISSION');
    expect(proof.fenced).toBeUndefined();
    // A suffix not proven additive is admitted only with its consumers fenced.
    const fencedProof = async (sql: string, name: string) => {
      const proofs = new Map<string, LocalAdditivePostgresMigration>();
      await continuation.prepare([await candidateWithSuffix(f, name, sql)], true, proofs);
      return proofs.get(candidate.nodeId)?.fenced;
    };
    expect(await fencedProof('ALTER TABLE records DROP COLUMN id;', 'destructive')).toBe('destructive-sql');
    expect(await fencedProof('CREATE TABLE neutral (id bigint); DROP TABLE records;', 'multi-command')).toBe('destructive-sql');
    expect(await fencedProof("UPDATE records SET id = 'renamed';", 'unproven')).toBe('sql-not-proven-additive');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('names the scoped database replacement before effects, with transfer only for an appended suffix', async () => {
  const f = await fixture();
  const continuation = createLocalCompletedMigrationContinuation(async () => {});
  try {
    await continuation.completed(f.first);
    const binding = f.first.implementationId;
    const workloads = { migrations: [f.first], processes: [{ nodeId: 'consumer' }, { nodeId: 'unrelated' }],
      connections: [{ workloadIdentity: 'consumer', implementationId: binding }, { workloadIdentity: 'unrelated', implementationId: 'other-binding' }] };
    const candidate = { ...workloads, processes: [...workloads.processes, { nodeId: 'added' }],
      connections: [...workloads.connections, { workloadIdentity: 'added', implementationId: binding }] };
    const proofs = new Map<string, LocalAdditivePostgresMigration>();
    await continuation.prepare([await candidateWithSuffix(f, 'scoped-destructive', 'ALTER TABLE records DROP COLUMN id;')], true, proofs);
    // typecast: the plan reads only node and binding identities from the workload contract.
    expect(localScopedDatabaseReplacements(proofs, workloads as never, candidate as never)).toEqual([{ implementationId: binding,
      reason: 'destructive-sql', transfer: 'in-place-transaction', migrationNodeIds: [f.first.nodeId], consumerNodeIds: ['added', 'consumer'] }]);
    // An additive suffix replaces nothing.
    const additive = new Map<string, LocalAdditivePostgresMigration>();
    await continuation.prepare([await candidateWithSuffix(f, 'scoped-additive', 'CREATE TABLE "kept" ("id" bigint PRIMARY KEY);')], true, additive);
    expect(localScopedDatabaseReplacements(additive, workloads as never, candidate as never)).toEqual([]); // typecast: as above.
    // Without an admitted suffix the changed journal has no transfer.
    const rewritten = await continuation.prepare([await candidateWithSuffix(f, 'scoped-rewritten', 'CREATE TABLE "kept" ("id" bigint PRIMARY KEY);')], true)
      .then(() => { throw new Error('Expected a replacement refusal'); }, (cause: unknown) => cause);
    // typecast: as above.
    expect(localScopedDatabaseReplacementPlan(rewritten, workloads as never)).toMatchObject({ implementationId: binding, transfer: 'none' });
    expect(localScopedDatabaseReplacementPlan(new Error('unrelated'), workloads as never)).toBeUndefined(); // typecast: as above.
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('admits builtin time zone types in a new table while refusing other WITH clauses', () => {
  expect(classifyLocalAdditivePostgresMigrationSql('CREATE TABLE neutral (stamp timestamp with time zone, clock time with time zone);'))
    .toBe('additive');
  expect(classifyLocalAdditivePostgresMigrationSql('CREATE TABLE neutral (stamp timestamp with zone);'))
    .toBe('sql-not-proven-additive');
  expect(classifyLocalAdditivePostgresMigrationSql('CREATE TABLE neutral (stamp timestamp) WITH (fillfactor 85);'))
    .toBe('sql-not-proven-additive');
});

it('admits simple JSON property indexes while refusing other expression indexes', () => {
  expect(classifyLocalAdditivePostgresMigrationSql("CREATE INDEX neutral_ref ON records ((metadata->>'reference'), id);"))
    .toBe('additive');
  expect(classifyLocalAdditivePostgresMigrationSql('CREATE INDEX neutral_ref ON records ((lower(id)));'))
    .toBe('sql-not-proven-additive');
  expect(classifyLocalAdditivePostgresMigrationSql("CREATE UNIQUE INDEX neutral_ref ON records ((metadata->>'reference'));"))
    .toBe('sql-not-proven-additive');
});

it('advances the actual PostgreSQL ledgers with additive DDL and rolls back a failed suffix as one transaction', async () => {
  const f = await fixture();
  const prior = f.first.artifact.spec.postgresMigration;
  const history = prior?.sourceHistory;
  const first = history?.entries[0];
  if (!prior || !history || !first) throw new Error('Missing genuine baseline');
  const lease = await acquireApplicationAlchemyOperationalLease(join(f.root, 'operation'),
    applicationAlchemyOperationalIdentity({ application: prior.application, name: 'neutral-online-migration' }),
    { owner: 'neutral-online-migration', ttlMs: 30_000 });
  const database = new PGlite();
  nativeFixture.database = database;
  const continuation = createLocalCompletedMigrationContinuation(() => lease.assertCurrent());
  const resource = { implementationId: f.first.implementationId, context: 'neutral', containerName: 'neutral-db',
    volumeName: 'neutral-data', port: 25432, image: `postgres@sha256:${'a'.repeat(64)}`, credentialFile: join(f.root, 'neutral') };
  const retained = { implementationId: resource.implementationId, daemonId: 'neutral-daemon', containerId: 'neutral-container',
    containerName: resource.containerName, volumeName: resource.volumeName, port: resource.port };
  const scope = prior.history.lockScope;
  try {
    await database.exec(`CREATE SCHEMA drizzle;
      CREATE TABLE drizzle.__drizzle_migrations (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint);
      CREATE TABLE records (id text PRIMARY KEY);
      INSERT INTO records VALUES ('original');
      ${applicationMigrationAdoptionHistorySql()}
      ${applicationMigrationHistorySql()}`);
    await database.query('INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1,$2)', [first.hash, first.createdAt]);
    await database.query(`INSERT INTO archimancy_migration_adoptions
      (lock_scope, descriptor_digest, protocol, owner, journal_digest, source_count, name) VALUES ($1,$2,$3,$4,$5,1,$6)`,
    [scope, history.descriptorDigest, history.protocol, history.owner, history.journalDigest, prior.history.receiptName]);
    await database.query(`INSERT INTO archimancy_migration_adoption_sources
      (lock_scope, source_index, source_key, source_digest, source_hash, source_created_at) VALUES ($1,0,$2,$3,$4,$5)`,
    [scope, first.key, first.digest, first.hash, first.createdAt]);
    for (const entry of prior.sources.filter(source => source.key !== first.key)) {
      await database.query(`INSERT INTO archimancy_migration_history
        (name, migration_kind, migration_key, digest) VALUES ('fixture','application',$1,$2)`, [entry.key, entry.digest]);
    }
    await database.query(`INSERT INTO archimancy_migration_history
      (name, migration_kind, migration_key, digest) VALUES ('fixture','framework',$1,$1)`, [prior.frameworkDigest]);
    await continuation.completed(f.first);
    const apply = async (name: string, source: string) => {
      const candidate = await candidateWithSuffix(f, name, source);
      const grants = new Map<string, LocalAdditivePostgresMigration>();
      await continuation.prepare([candidate], true, grants);
      const additive = grants.get(candidate.nodeId);
      if (!additive) throw new Error('Missing additive proof');
      return reconcileApplicationLocalPostgresMigrationDeployment({ artifact: candidate.artifact, resource, retained, lease, additive });
    };
    await lease.commitRecord({ key: 'local-native-operation/v1alpha1', expectedRevision: 0,
      value: { applicationExecution: { state: 'ready', epoch: lease.epoch } } });
    await expect(apply('ready-refused', 'CREATE TABLE neutral (id bigint);')).rejects.toThrow('ADDITIVE_ADMISSION_REQUIRED');
    await lease.commitRecord({ key: 'local-native-operation/v1alpha1', expectedRevision: 1,
      value: { applicationExecution: { state: 'updating', epoch: lease.epoch } } });
    await expect(apply('failed', 'ALTER TABLE records ADD COLUMN note text;\n--> statement-breakpoint\nCREATE TABLE records (id bigint);'))
      .rejects.toMatchObject({ message: 'LOCAL_RUNTIME_MIGRATION_ADDITIVE_APPLY_FAILED', sqlState: '42P07' });
    expect((await database.query('SELECT * FROM records')).rows).toEqual([{ id: 'original' }]);
    expect((await database.query('SELECT source_count FROM archimancy_migration_adoptions')).rows).toEqual([{ source_count: 1 }]);
    expect((await database.query('SELECT hash FROM drizzle.__drizzle_migrations')).rows).toEqual([{ hash: first.hash }]);
    await expect(apply('advanced', `ALTER TABLE records ADD COLUMN note text;
--> statement-breakpoint
CREATE INDEX neutral_note ON records (note);
--> statement-breakpoint
CREATE TABLE observations (id text PRIMARY KEY, recorded_at timestamp with time zone NOT NULL, metadata jsonb);
--> statement-breakpoint
CREATE INDEX observations_ref ON observations ((metadata->>'reference'));`))
      .resolves.toMatchObject({ ready: true, executed: 'apply-drizzle-pending' });
    expect((await database.query('SELECT * FROM records')).rows).toEqual([{ id: 'original', note: null }]);
    expect((await database.query("SELECT data_type FROM information_schema.columns WHERE table_name = 'observations' AND column_name = 'recorded_at'")).rows)
      .toEqual([{ data_type: 'timestamp with time zone' }]);
    expect((await database.query('SELECT source_count FROM archimancy_migration_adoptions')).rows).toEqual([{ source_count: 2 }]);
    expect((await database.query('SELECT hash FROM drizzle.__drizzle_migrations')).rows).toHaveLength(2);
    // A fenced suffix runs only when the owner states its consumers are stopped.
    const destructive = await candidateWithSuffix(f, 'fenced', 'ALTER TABLE records DROP COLUMN id;');
    const proofs = new Map<string, LocalAdditivePostgresMigration>();
    const baseline = createLocalCompletedMigrationContinuation(() => lease.assertCurrent());
    await baseline.completed(f.first);
    await baseline.prepare([destructive], true, proofs);
    const fenced = proofs.get(destructive.nodeId);
    if (!fenced) throw new Error('Missing fenced proof');
    expect(fenced.fenced).toBe('destructive-sql');
    await expect(reconcileApplicationLocalPostgresMigrationDeployment({ artifact: destructive.artifact, resource, retained, lease, additive: fenced }))
      .rejects.toThrow('ADDITIVE_ADMISSION_REQUIRED');
    // The restore proof verifies the completed ledger without SQL.
    await expect(reconcileApplicationLocalPostgresMigrationDeployment({ artifact: f.first.artifact, resource, retained, lease,
      additive: baseline.restore(f.first) })).rejects.toThrow('LOCAL_RUNTIME_MIGRATION_ADDITIVE_APPLY_FAILED');
  } finally {
    nativeFixture.database = undefined;
    await database.close();
    await lease.release();
    await rm(f.root, { recursive: true, force: true });
  }
}, 20_000);

it('joins the actual successful Alchemy instance across relocated unchanged v6 sources and a worker edit', async () => {
  const f = await fixture(); let open = true, sequence = 0;
  const continuation = createLocalCompletedMigrationContinuation(async () => { if (!open) throw new Error('NEUTRAL_SCOPE_CLOSED'); });
  const declarations = new Map<string, ApplicationLocalRuntimeMigration>();
  const starts: string[] = [], retired: number[] = [];
  const providers = LocalProvider.make(Scoped, 'file:///neutral-inert-migration-effect', Effect.succeed({
    start: ({ news }: LocalProvider.StartContext<Scoped, LocalProvider.DefaultLocalConfig<Scoped>>) => Effect.acquireRelease(
      Effect.gen(function* () {
        const migration = declarations.get(news.digest);
        if (migration) yield* Effect.promise(() => continuation.completed(migration));
        starts.push(migration ? 'migration' : 'worker'); return { token: ++sequence };
      }), value => Effect.sync(() => { retired.push(value.token); })),
  }));
  const program = (migration: ApplicationLocalRuntimeMigration, worker: string) => Effect.gen(function* () {
    const digest = digestApplicationDeploymentValue(migration); declarations.set(digest, migration);
    const output = yield* Scoped('migration', { digest });
    const child = yield* Scoped('worker', { digest: 'worker-' + worker, worker, dependency: output.token });
    return { migration: output, worker: child };
  });
  try {
    expect(f.first.artifact.spec.postgresMigration?.schemaVersion).toBe('archimancy.postgresMigration/v1alpha6');
    expect(f.next.artifact.spec.postgresMigration).toEqual(f.first.artifact.spec.postgresMigration);
    expect(f.next.artifact.spec.sourceDescriptor.frameworkSqlPath).not.toBe(f.first.artifact.spec.sourceDescriptor.frameworkSqlPath);
    await withConfiguredApplicationAlchemyStack({ name: 'neutral-completed-migration', stage: 'local', force: true, providers,
      runtime: { state: applicationAlchemyState({ root: join(f.root, 'state') }), configuration: ConfigProvider.fromUnknown({}), dev: true }, assertCurrent: async () => {} }, async stack => {
      const before = await stack.apply(program(f.first, 'one'));
      const prepared = await continuation.prepare([f.next], true), preserved = prepared.get(f.next.nodeId);
      if (!preserved) throw new Error('Missing preserved complete declaration');
      expect(preserved).toEqual(f.first);
      const after = await stack.apply(program(preserved, 'two'));
      expect(after.migration.token).toBe(before.migration.token);
      expect(after.worker.token).not.toBe(before.worker.token);
      expect(starts.filter(value => value === 'migration')).toHaveLength(1);
      expect(retired).toEqual([before.worker.token]);
      expect(await stack.apply(program(preserved, 'two'))).toEqual(after);
      await expect(continuation.prepare([f.next], false)).rejects.toThrow('PRIOR_GENERATION_INCOMPLETE');
      const changed = { ...f.next, dependencyNodeIds: ['foreign.container', 'neutral.data'] };
      await expect(continuation.prepare([changed], true)).rejects.toThrow('REQUIRES_FRESH_ADMISSION');
      await expect(continuation.prepare([], true)).rejects.toThrow('REQUIRES_FRESH_ADMISSION');
      const nextFramework = f.next.artifact.spec.sourceDescriptor.frameworkSqlPath;
      if (typeof nextFramework !== 'string') throw new Error('Missing framework locator');
      const bytes = await readFile(nextFramework); await writeFile(nextFramework, 'SELECT 999;');
      await expect(continuation.prepare([f.next], true)).rejects.toThrow('SOURCE_DRIFT'); await writeFile(nextFramework, bytes);
      const oldFramework = f.first.artifact.spec.sourceDescriptor.frameworkSqlPath;
      if (typeof oldFramework !== 'string') throw new Error('Missing prior framework locator');
      const oldBytes = await readFile(oldFramework); await writeFile(oldFramework, 'SELECT 777;');
      await expect(continuation.prepare([f.next], true)).rejects.toThrow('SOURCE_DRIFT'); await writeFile(oldFramework, oldBytes);
      await writeFile(join(f.migrations, '0001_parents.sql'), 'SELECT 999;');
      await expect(continuation.prepare([f.next], true)).rejects.toThrow('SOURCE_DRIFT');
      expect(starts).toEqual(['migration', 'worker', 'worker']);
      open = false; await expect(continuation.prepare([f.next], true)).rejects.toThrow('NEUTRAL_SCOPE_CLOSED');
    });
    const cold = createLocalCompletedMigrationContinuation(async () => {});
    await expect(cold.prepare([f.next], true)).rejects.toThrow('REQUIRES_FRESH_ADMISSION');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
