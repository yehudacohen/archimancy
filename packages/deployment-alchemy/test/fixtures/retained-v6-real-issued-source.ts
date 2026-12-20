// Test-only genuine source/artifact/lease construction; no server startup.
// Reuses managed-drizzle-executor.vertical.test.ts's genuine authored source,
// artifact requirement, verifier and lease issuance. No production bypass.
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { app, applicationGraphFor, Database, postgres, TransactionalDatabase, trustedContext } from '@archimancy/archimancy';
import { type } from 'arktype';
import { verifyApplicationPostgresRetainedMigrationSource } from '@archimancy/compiler/postgres-retained-migration-source';
import type { ApplicationArtifactDeploymentNode } from '@archimancy/deployment-contract';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { applicationPostgresMigrationArtifactRequirement } from '../../../compiler/src/application-migrations/artifact.js';
import { emitGeneratedApplicationMigrations } from '../../../compiler/src/application-migrations/index.js';
import { acquireApplicationAlchemyLease } from '../../src/lease.js';
import { realV6SourceFiles } from './retained-v6-real-sequence-grounded.js';

/** Sources a later release adds: root SQL files, and the tags of those appended to the journal. */
export interface RealV6LaterRelease {
  readonly files?: Readonly<Record<string, string>>;
  readonly journalTags?: readonly string[];
  /** Adds a trusted-context-scoped `notes` model, which changes the framework SQL. */
  readonly scopedNotes?: true;
}

/** Caller owns a fresh private canonical root, current claim and bounded lifetime.
 * Never creates/adopts an existing server, role, source root or retained lease.
 * Caller must retain this source/lease root until original closure is proved. */
export async function issueRealV6NeutralSource(root: string, release: RealV6LaterRelease = {}) {
  const migrations = join(root, 'migrations');
  await mkdir(migrations, { mode: 0o700 });
  await mkdir(join(migrations, 'meta'), { mode: 0o700 });
  for (const [name, sql] of Object.entries({ ...realV6SourceFiles, ...release.files })) {
    // Match the declared model schema before framework SQL, in addition to the
    // durable neutral ordering markers. No conditional read of an old DB.
    const body = name === '0000_base.sql' ? `CREATE TABLE records (id text PRIMARY KEY);\n${sql}` : sql;
    await writeFile(join(migrations, name), body, { flag: 'wx', mode: 0o600 });
  }
  const journal = JSON.stringify({ version: '7', dialect: 'postgresql', entries: [
    { idx: 0, version: '7', when: 1700000000000, tag: '0000_base', breakpoints: true },
    { idx: 42, version: '7', when: 1700000000001, tag: '0002_after', breakpoints: true },
    ...(release.journalTags ?? []).map((tag, index) =>
      ({ idx: 43 + index, version: '7', when: 1700000000002 + index, tag, breakpoints: true })),
  ] });
  await writeFile(join(migrations, 'meta/_journal.json'), journal, { flag: 'wx', mode: 0o600 });
  const application = app('real-v6-neutral-fixture');
  const capability = TransactionalDatabase.named('primary');
  const implementation = Database.postgres({ clusterName: 'neutral-primary', namespace: 'application-system', database: 'records' });
  const provider = application.provide(capability, implementation);
  application.profile('cluster', profile => profile.provide(capability, implementation));
  const records = pgTable('records', { id: text('id').primaryKey() });
  const notes = pgTable('notes', { id: text('id').primaryKey(), scope: text('scope').notNull() });
  const database = release.scopedNotes
    ? application.database.bind('primary', { provider, schema: { records, notes }, migrations: { path: './migrations' },
      access: postgres.rls({ context: trustedContext('scope', { schema: type('string') }), column: 'scope', default: 'global' }) })
    : application.database.bind('primary', { provider, schema: { records }, migrations: { path: './migrations' } });
  application.model(records, { name: 'Record', database });
  if (release.scopedNotes) application.model(notes, { name: 'Note', database, access: 'required' });
  const graph = applicationGraphFor(application.composition);
  if (!graph) throw Error('REAL_V6_GENUINE_GRAPH_REQUIRED');
  const plan = application.implementationPlan('cluster');
  const [generated] = await emitGeneratedApplicationMigrations({ graph, implementationPlan: plan,
    entrypoint: join(root, 'app.ts'), outDir: join(root, 'out') });
  if (!generated?.postgresMigration || !generated.drizzleMigrationsPath || !generated.retainedAdoptionPath
    || !generated.retainedSupplemental) throw Error('REAL_V6_GENUINE_ARTIFACT_REQUIRED');
  const migration = generated.postgresMigration;
  if (migration.schemaVersion !== 'archimancy.postgresMigration/v1alpha6') throw Error('REAL_V6_SCHEMA_VERSION_REQUIRED');
  const requirement = applicationPostgresMigrationArtifactRequirement({ id: 'artifact.real-neutral-migration', name: generated.name,
    graph, plan, entry: { source: generated.sourcePath, sqlDigest: generated.sqlDigest, digest: generated.digest,
      databaseProviderId: generated.databaseProviderId, postgresMigration: migration,
      postgresMigrationDigest: generated.postgresMigrationDigest ?? '', drizzleMigrationsPath: generated.drizzleMigrationsPath,
      retainedAdoption: { source: generated.retainedAdoptionPath, sqlDigest: generated.retainedAdoptionSqlDigest ?? '' },
      retainedSupplemental: generated.retainedSupplemental.map(source => ({ key: source.key, source: source.sourcePath, sqlDigest: source.sqlDigest })),
    } });
  const artifact: ApplicationArtifactDeploymentNode = {
    id: requirement.id, kind: 'artifact', contractVersion: 1, source: {},
    provider: { interface: 'ArtifactBuild', implementation: 'managed-postgres', version: 'v1alpha6' },
    scope: { connectionDigest: `sha256:${'a'.repeat(64)}` },
    capabilities: { strategies: ['direct'], alchemy: true }, configurationDigest: `sha256:${'b'.repeat(64)}`,
    inputs: {}, outputs: [], lifecycle: { ownership: 'application', deletion: 'retain', adoption: 'createOnly' },
    spec: { artifactType: 'migration', sourceDescriptor: requirement.sourceDescriptor, postgresMigration: migration,
      postgresMigrationDigest: generated.postgresMigrationDigest ?? '', credentialProjections: requirement.credentialProjections ?? [] },
  };
  const source = await verifyApplicationPostgresRetainedMigrationSource({ artifact: migration,
    artifactDigest: generated.postgresMigrationDigest ?? '', migrationsPath: generated.drizzleMigrationsPath,
    adoptionSqlPath: generated.retainedAdoptionPath, frameworkSqlPath: generated.sourcePath,
    supplementalSqlPaths: generated.retainedSupplemental.map(source => ({ key: source.key, path: source.sourcePath })) });
  const lease = await acquireApplicationAlchemyLease(join(root, 'state'), {
    key: 'real-neutral-fixture', digest: `sha256:${'c'.repeat(64)}`,
  }, { owner: 'real-neutral-fixture', ttlMs: 120_000 });
  return { root, migrations, journal, artifact, source, lease, graph, plan, requirement };
}
