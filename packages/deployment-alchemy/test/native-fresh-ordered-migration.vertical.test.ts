import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, applicationGraphFor, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { verifyApplicationPostgresRetainedMigrationSource } from '@archimancy/compiler/postgres-retained-migration-source';
import { type ApplicationArtifactDeploymentNode, type ApplicationPostgresRetainedMigrationObservation, digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it, vi } from 'vitest';
import { applicationPostgresMigrationArtifactRequirement } from '../../compiler/src/application-migrations/artifact.js';
import { emitGeneratedApplicationMigrations } from '../../compiler/src/application-migrations/index.js';
import { acquireApplicationAlchemyOperationalLease } from '../src/operational-lease.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import { reconcileApplicationLocalPostgresMigrationDeployment } from '../src/postgres-retained-migration-executor.js';

const effects = vi.hoisted(() => ({ physical: 0, connections: 0, opened: 0, applied: 0,
  closed: 0, prefix: 0, stopOnApply: true, failure: new Error('neutral unknown Drizzle outcome'),
  observation: (): ApplicationPostgresRetainedMigrationObservation => ({ drizzleLedger: [], archimancyHistory: [] }),
  appliedSnapshot: async (_path: string): Promise<void> => {},
  executeSql: async (_sql: string, _context: string, _container: string): Promise<void> => { throw new Error('Unexpected psql effect'); },
}));
vi.mock('../src/local-postgres-docker-authority.js', async original => ({
  ...await original<typeof import('../src/local-postgres-docker-authority.js')>(),
  observeApplicationLocalPostgresDockerReconciliationAuthorities: async () => { effects.physical++; return []; },
}));
vi.mock('../src/local-postgres-connection.js', async original => ({
  ...await original<typeof import('../src/local-postgres-connection.js')>(),
  observeApplicationLocalPostgresRestrictedRuntime: async () => {
    effects.connections++; return { role: 'neutral', environmentValue: () => 'postgres://neutral:inert@127.0.0.1:25432/records' };
  },
}));
vi.mock('postgres', () => ({ default: () => {
  effects.opened++; return { unsafe: async (query: string) => {
    const observation = effects.observation();
    if (query.startsWith('SELECT to_regclass')) return [{ drizzle: observation.drizzleLedger.length ? 'drizzle' : null,
      adoption: observation.adoption ? 'adoption' : null, history: observation.archimancyHistory.length ? 'history' : null }];
    if (query.startsWith('SELECT hash')) return observation.drizzleLedger;
    if (query.startsWith('SELECT descriptor_digest')) return observation.adoption ? [{ descriptorDigest: observation.adoption.descriptorDigest }] : [];
    if (query.startsWith('SELECT source_key')) return observation.adoption?.entries ?? [];
    return observation.archimancyHistory;
  },
    end: async () => { effects.closed++; } };
} }));
vi.mock('../src/postgres-drizzle-pending-migrations.js', () => ({
  applyApplicationDrizzlePendingMigrations: async (_sql: unknown, migrationsFolder: string) => {
    const journal = JSON.parse(await readFile(join(migrationsFolder, 'meta/_journal.json'), 'utf8'));
    effects.applied++; effects.prefix = journal.entries.length;
    if (effects.stopOnApply) throw effects.failure;
    await effects.appliedSnapshot(migrationsFolder);
  },
}));

vi.mock('../src/postgres-retained-migration-psql.js', async original => ({
  ...await original<typeof import('../src/postgres-retained-migration-psql.js')>(),
  executeApplicationLocalPostgresMigrationPsql: async (sql: string, context: string, container: string) =>
    effects.executeSql(sql, context, container),
}));

function resetEffects() { effects.stopOnApply = true;
  effects.observation = () => ({ drizzleLedger: [], archimancyHistory: [] });
  effects.physical = 0; effects.connections = 0; effects.opened = 0;
  effects.applied = 0; effects.closed = 0; effects.prefix = 0; }
async function persist(f: Awaited<ReturnType<typeof fixture>>, value: unknown = f.record) {
  await f.lease.commitRecord({ key: 'local-native-operation/v1alpha1', expectedRevision: 0, value });
  await f.lease.commitRecord({ key: 'local-native-operation/v1alpha1', expectedRevision: 1, value });
}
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
  const implementation = Database.postgres.local({ context: 'inert', image: `postgres@sha256:${'a'.repeat(64)}` });
  const provider = application.provide(capability, implementation);
  application.profile('local', profile => profile.provide(capability, implementation));
  const records = pgTable('records', { id: text('id').primaryKey() });
  const database = application.database.bind('primary', { provider, schema: { records }, migrations: { path: './migrations' } });
  application.model(records, { name: 'Record', database });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw new Error('Missing authored graph');
  const plan = application.implementationPlan('local');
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
  const selected = plan.implementations.find(value => value.identity.provider.export === 'Database.postgres.local');
  if (!selected) throw new Error('Missing selected native database');
  const freshAuthority = { operationId: 'native-v6', application: graph.metadata.name, epoch: 1,
    selectedPlanDigest: digestApplicationDeploymentValue(plan), implementationIds: [selected.id] };
  const lease = await acquireApplicationAlchemyOperationalLease(join(root, 'state'),
    applicationAlchemyOperationalIdentity({ application: freshAuthority.application, name: freshAuthority.operationId }),
    { owner: 'neutral-native-v6', ttlMs: 30_000 });
  freshAuthority.epoch = lease.epoch;
  const digest = `sha256:${'e'.repeat(64)}`;
  const record = { apiVersion: 'archimancy.localNativeOperationAuthority/v1alpha1', revision: 2,
    operationId: freshAuthority.operationId, epoch: lease.epoch,
    selection: { application: freshAuthority.application, selectedPlanDigest: freshAuthority.selectedPlanDigest,
      members: [{ implementationId: selected.id }] },
    migration: { state: 'fresh-activated', observationDigest: digest, observedAt: '2026-10-09T00:00:00.000Z' },
    pending: { id: `fresh-activation:${digest.slice(7)}`, epoch: lease.epoch } };
  const resource = { implementationId: selected.id, context: 'inert', containerName: 'native-v6-db',
    volumeName: 'native-v6-data', port: 25432, image: `postgres@sha256:${'a'.repeat(64)}`,
    credentialFile: join(root, 'credentials/admin') };
  const retained = { implementationId: selected.id, daemonId: 'neutral-daemon', containerId: 'neutral-container',
    containerName: resource.containerName, volumeName: resource.volumeName, port: resource.port };
  return { root, migrations, artifact, source, lease, freshAuthority, record, resource, retained };
}

it('runs the native v6 adapter only after the exact fresh frontier and preserves its first unknown phase', async () => {
  const f = await fixture(); resetEffects();
  try {
    await persist(f);
    await expect(reconcileApplicationLocalPostgresMigrationDeployment({ ...f, freshAuthority: f.freshAuthority }))
      .rejects.toBe(effects.failure);
    expect(effects.physical).toBeGreaterThan(0);
    expect(effects.connections).toBeGreaterThan(0);
    expect(effects.opened).toBe(1); expect(effects.applied).toBe(1);
    expect(effects.prefix).toBe(1); expect(effects.closed).toBe(1);
    expect(f.artifact.spec.postgresMigration?.schemaVersion).toBe('archimancy.postgresMigration/v1alpha6');
  } finally { await f.lease.release(); await rm(f.root, { recursive: true, force: true }); }
});

it.each(['absent-expectation', 'absent-record', 'retained', 'wrong-plan', 'wrong-epoch', 'wrong-members'])
  ('refuses %s authority before source or provider effects', async mode => {
  const f = await fixture(); resetEffects();
  try {
    const record = structuredClone(f.record);
    if (mode === 'retained') record.migration.state = 'retained';
    if (mode === 'wrong-plan') record.selection.selectedPlanDigest = `sha256:${'f'.repeat(64)}`;
    if (mode === 'wrong-epoch') record.epoch++;
    if (mode === 'wrong-members') record.selection.members = [{ implementationId: 'archimancy://foreign' }];
    if (mode !== 'absent-record') await persist(f, record);
    // A missing source would fail if authority checks ever reached source verification.
    const artifact = { ...f.artifact, spec: { ...f.artifact.spec,
      sourceDescriptor: { ...f.artifact.spec.sourceDescriptor, migrationsPath: join(f.root, 'missing') } } };
    const { freshAuthority, ...nativeInput } = f;
    await expect(reconcileApplicationLocalPostgresMigrationDeployment({ ...nativeInput, artifact,
      ...(mode === 'absent-expectation' ? {} : { freshAuthority }) }))
      .rejects.toThrow(mode === 'absent-expectation' ? 'POSTGRES_NATIVE_MIGRATION_FRESH_AUTHORITY_REQUIRED'
        : 'LOCAL_POSTGRES_BORROWED_AUTHORITY_INVALID');
    expect([effects.physical, effects.connections, effects.opened, effects.applied]).toEqual([0, 0, 0, 0]);
  } finally { await f.lease.release(); await rm(f.root, { recursive: true, force: true }); }
});


it('converges original sparse journal prefixes and supplements through the native adapter, then refuses a Ready frontier', async () => {
  const f = await fixture(); resetEffects();
  try {
    await persist(f);
    const history = f.source.artifact.sourceHistory;
    if (!history) throw new Error('Missing genuine source history');
    let observation: ApplicationPostgresRetainedMigrationObservation = { drizzleLedger: [], archimancyHistory: [] };
    const order: string[] = [];
    effects.stopOnApply = false;
    effects.observation = () => observation;
    effects.appliedSnapshot = async path => {
      const journal = JSON.parse(await readFile(join(path, 'meta/_journal.json'), 'utf8'));
      const prefix = journal.entries.length;
      expect(journal.entries.map((entry: { idx: number }) => entry.idx)).toEqual(prefix === 1 ? [0] : [0, 42]);
      for (const entry of journal.entries) {
        expect(await readFile(join(path, `${entry.tag}.sql`), 'utf8'))
          .toBe(f.source.drizzleSources.find(source => source.key === `${entry.tag}.sql`)?.sql);
      }
      order.push(`drizzle:${prefix}`);
      observation = { ...observation, drizzleLedger: history.entries.slice(0, prefix)
        .map(entry => ({ hash: entry.hash, createdAt: entry.createdAt })) };
    };
    effects.executeSql = async (sql, context, container) => {
      expect(context).toBe(f.resource.context); expect(container).toBe(f.retained.containerId);
      const supplemental = f.source.supplementalSql?.find(source => source.sql === sql);
      if (supplemental) {
        const source = f.source.artifact.sources.find(source => source.key === supplemental.key);
        if (!source) throw new Error('Missing proven supplemental source');
        order.push(source.key);
        observation = { ...observation, archimancyHistory: [...observation.archimancyHistory,
          { migrationKind: 'application', migrationKey: source.key, digest: source.digest }] };
      } else if (sql === f.source.adoptionSql) {
        order.push('adoption');
        observation = { ...observation, adoption: { descriptorDigest: history.descriptorDigest,
          entries: history.entries.map(({ key, digest, hash, createdAt }) => ({ key, digest, hash, createdAt })) } };
      } else if (sql === f.source.frameworkSql) {
        order.push('framework');
        observation = { ...observation, archimancyHistory: [...observation.archimancyHistory,
          { migrationKind: 'framework', migrationKey: f.source.artifact.frameworkDigest, digest: f.source.artifact.frameworkDigest }] };
      } else throw new Error('Unproved SQL bytes');
    };
    const input = { ...f, freshAuthority: f.freshAuthority };
    await expect(reconcileApplicationLocalPostgresMigrationDeployment(input)).resolves.toMatchObject({ ready: true });
    expect(order).toEqual(['drizzle:1', '0001_a_parent.sql', '0001_b_parent_check.sql', 'drizzle:2', 'zzzz_tail.sql', 'adoption', 'framework']);
    expect(effects.applied).toBe(2); expect(effects.closed).toBe(7);
    await expect(reconcileApplicationLocalPostgresMigrationDeployment(input)).resolves.toMatchObject({ ready: true, executed: 'none' });
    expect(order).toHaveLength(7);
    await f.lease.commitRecord({ key: 'local-native-operation/v1alpha1', expectedRevision: 2,
      value: { ...f.record, revision: 3, migration: { ...f.record.migration, state: 'ready' } } });
    const opened = effects.opened;
    await expect(reconcileApplicationLocalPostgresMigrationDeployment(input)).rejects.toThrow('LOCAL_POSTGRES_BORROWED_AUTHORITY_INVALID');
    expect(effects.opened).toBe(opened);
  } finally { await f.lease.release(); await rm(f.root, { recursive: true, force: true }); }
});
