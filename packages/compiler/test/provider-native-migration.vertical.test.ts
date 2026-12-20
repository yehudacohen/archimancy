import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, applicationGraphFor, Database, TransactionalDatabase } from '@archimancy/archimancy';
import { validateApplicationGraphStructure } from '@archimancy/core';
import { compileApplicationDeploymentGraph } from '@archimancy/deployment-compiler';
import {
  decodeApplicationDeploymentGraph,
  digestApplicationPostgresMigrationArtifact,
  planApplicationPostgresRetainedMigration,
  serializeApplicationDeploymentGraph,
  validateApplicationDeploymentGraph,
  validateApplicationPostgresMigrationArtifact,
} from '@archimancy/deployment-contract';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it } from 'vitest';
import { applicationPostgresMigrationArtifactRequirement } from '../src/application-migrations/artifact.js';
import { emitGeneratedApplicationMigrations } from '../src/application-migrations/index.js';
import { applicationMigrationSources, sha256 } from '../src/application-migrations/script.js';
import { assertApplicationPostgresRetainedMigrationSourceCurrent, verifyApplicationPostgresRetainedMigrationSource } from '../src/postgres-retained-migration-source.js';

it('lowers typed afterFramework sources through one selected authority and rejects forged phase metadata', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-selected-phased-migration-'));
  try {
    await writeFile(join(root, '0000.sql'), 'CREATE TABLE records (id text PRIMARY KEY);');
    await writeFile(join(root, '0001.sql'), "INSERT INTO archimancy_command_inbox (scope,binding_id,model,target_key,idempotency_key,message_id,input) VALUES ('s','b','m','k','i','e','{}');");
    const afterSources = await applicationMigrationSources('./0001.sql', join(root, 'app.ts'), 'after-framework');
    const afterDigest = sha256(JSON.stringify({ phase: 'after-framework', application: afterSources.map(({ key, digest }) => ({ key, digest })) }));
    const application = app('phased-migration');
    const requirement = TransactionalDatabase.named('records');
    const implementation = Database.postgres.local();
    const provider = application.provide(requirement, implementation);
    application.profile('local', profile => { profile.provide(requirement, implementation); });
    const records = pgTable('records', { id: text('id').primaryKey() });
    const database = application.database.bind('records', { provider, schema: { records },
      migrations: { path: './0000.sql', afterFramework: { path: './0001.sql', digest: afterDigest } } });
    application.model(records, { name: 'Record', database });
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected graph.');
    expect(validateApplicationGraphStructure(graph)).toEqual([]);
    const options = { graph, implementationPlan: application.implementationPlan('local'), entrypoint: join(root, 'app.ts'), outDir: join(root, 'out') };
    const [artifact] = await emitGeneratedApplicationMigrations(options);
    if (!artifact?.postgresMigration) throw new Error('Expected provider migration.');
    expect(artifact.postgresMigration.schemaVersion).toBe('archimancy.postgresMigration/v1alpha2');
    expect(artifact.postgresMigration.sources).toMatchObject([{ key: '0000.sql', phase: 'before-framework' }, { key: '0001.sql', phase: 'after-framework' }]);
    expect(validateApplicationPostgresMigrationArtifact(artifact.postgresMigration)).toEqual([]);
    const sql = await readFile(artifact.sourcePath, 'utf8');
    expect(sql.indexOf('CREATE TABLE records')).toBeLessThan(sql.indexOf('CREATE TABLE IF NOT EXISTS archimancy_command_inbox'));
    expect(sql.indexOf('CREATE TABLE IF NOT EXISTS archimancy_command_inbox')).toBeLessThan(sql.indexOf('INSERT INTO archimancy_command_inbox'));
    const entry = { source: artifact.sourcePath, sqlDigest: artifact.sqlDigest, digest: artifact.digest,
      databaseProviderId: artifact.databaseProviderId, postgresMigration: artifact.postgresMigration,
      postgresMigrationDigest: artifact.postgresMigrationDigest ?? '' };
    const projection = { id: 'artifact.migration.records', name: artifact.name, entry, graph, plan: options.implementationPlan };
    expect(applicationPostgresMigrationArtifactRequirement(projection).postgresMigration).toEqual(artifact.postgresMigration);
    const model = graph.nodes.find(node => node.kind === 'model');
    if (model?.kind !== 'model' || !model.native?.artifact.migrations?.afterFramework) throw new Error('Expected phased native model.');
    for (const migrations of [
      { ...model.native.artifact.migrations, unknown: true },
      { ...model.native.artifact.migrations, afterFramework: { ...model.native.artifact.migrations.afterFramework, unknown: true } },
    ]) {
      const forged = { ...model, id: 'model.forged', name: 'ZForged', native: { ...model.native,
        artifact: { ...model.native.artifact, migrations } } };
      const forgedGraph = { ...graph, nodes: [...graph.nodes, forged] };
      expect(validateApplicationGraphStructure(forgedGraph).some(diagnostic => diagnostic.message.includes('migration source metadata'))).toBe(true);
      await expect(emitGeneratedApplicationMigrations({ ...options, graph: forgedGraph })).rejects.toThrow('source metadata is invalid');
      const forgedModel = { ...model, native: { ...model.native, artifact: { ...model.native.artifact, migrations } } };
      expect(() => applicationPostgresMigrationArtifactRequirement({ ...projection, graph: { ...graph,
        nodes: graph.nodes.map(node => node.id === model.id ? forgedModel : node) } })).toThrow('source metadata is invalid');
    }
    for (const path of ['', '\0']) {
      const invalid = { ...model, native: { ...model.native, artifact: { ...model.native.artifact,
        migrations: { ...model.native.artifact.migrations, afterFramework: { path } } } } };
      const invalidGraph = { ...graph, nodes: graph.nodes.map(node => node.id === model.id ? invalid : node) };
      expect(validateApplicationGraphStructure(invalidGraph).some(diagnostic => diagnostic.message.includes('migration source metadata'))).toBe(true);
      await expect(emitGeneratedApplicationMigrations({ ...options, graph: invalidGraph })).rejects.toThrow('source path is invalid');
    }
    const changed = { ...model, native: { ...model.native, artifact: { ...model.native.artifact,
      migrations: { ...model.native.artifact.migrations, afterFramework: { path: './0001.sql', digest: `sha256:${'b'.repeat(64)}` } } } } };
    const changedGraph = { ...graph, nodes: graph.nodes.map(node => node.id === model.id ? changed : node) };
    await expect(emitGeneratedApplicationMigrations({ ...options, graph: changedGraph })).rejects.toThrow('afterFramework migration source digest mismatch');
    expect(() => applicationPostgresMigrationArtifactRequirement({ ...projection, graph: changedGraph })).toThrow('afterFramework digest');
    const { afterFramework: _after, ...ordinaryDeclaration } = model.native.artifact.migrations;
    const ordinaryModel = { ...model, native: { ...model.native, artifact: { ...model.native.artifact, migrations: ordinaryDeclaration } } };
    expect(() => applicationPostgresMigrationArtifactRequirement({ ...projection, graph: { ...graph,
      nodes: graph.nodes.map(node => node.id === model.id ? ordinaryModel : node) } })).toThrow('selected model authority');
    await mkdir(join(root, 'before', 'a'), { recursive: true });
    await writeFile(join(root, 'before', 'a', '0000.sql'), 'CREATE TABLE records (id text PRIMARY KEY);');
    await writeFile(join(root, 'before', 'a.sql'), 'SELECT 1;');
    const nested = { ...model, native: { ...model.native, artifact: { ...model.native.artifact,
      migrations: { ...model.native.artifact.migrations, path: './before' } } } };
    const [nestedArtifact] = await emitGeneratedApplicationMigrations({ ...options, graph: { ...graph,
      nodes: graph.nodes.map(node => node.id === model.id ? nested : node) } });
    expect(nestedArtifact?.postgresMigration?.sources.map(source => source.key)).toEqual(['a/0000.sql', 'a.sql', '0001.sql']);
    expect(validateApplicationPostgresMigrationArtifact(nestedArtifact?.postgresMigration)).toEqual([]);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.each(['native', 'managed'])('emits a journal-bound %s Drizzle phase through its selected executor, never an ordinary psql Job', async mode => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-retained-drizzle-migration-'));
  try {
    const migrations = join(root, 'drizzle');
    await mkdir(join(migrations, 'meta'), { recursive: true });
    const source = 'CREATE TABLE records (id text PRIMARY KEY);\n';
    await writeFile(join(migrations, '0000_records.sql'), source);
    await writeFile(join(migrations, 'meta', '_journal.json'), JSON.stringify({
      version: '7', dialect: 'postgresql', entries: [
        { idx: 0, version: '7', when: 1_700_000_000_000, tag: '0000_records', breakpoints: true },
      ],
    }));
    const supplemental = join(root, 'supplemental');
    await mkdir(supplemental);
    const supplementalSql = "INSERT INTO records (id) VALUES ('catalog');\n";
    await writeFile(join(supplemental, 'catalog.sql'), supplementalSql);
    const application = app('retained-drizzle');
    const requirement = TransactionalDatabase.named('records');
    const implementation = mode === 'native' ? Database.postgres.local()
      : Database.postgres({ clusterName: 'managed-records', namespace: 'application-system', database: 'records' });
    const provider = application.provide(requirement, implementation);
    application.profile('local', profile => { profile.provide(requirement, implementation); });
    const records = pgTable('records', { id: text('id').primaryKey() });
    const database = application.database.bind('records', { provider, schema: { records }, migrations: {
      path: './drizzle', afterFramework: { path: './supplemental' },
    } });
    application.model(records, { name: 'Record', database });
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected native graph.');
    const [artifact] = await emitGeneratedApplicationMigrations({
      graph, implementationPlan: application.implementationPlan('local'),
      entrypoint: join(root, 'app.ts'), outDir: join(root, 'out'),
    });
    if (
      !artifact?.postgresMigration
      || !artifact.retainedAdoptionPath
      || !artifact.retainedAdoptionSqlDigest
      || !artifact.retainedAfterFrameworkPath
      || !artifact.retainedAfterFrameworkSqlDigest
      || !artifact.drizzleMigrationsPath
    ) throw new Error('Expected retained migration artifacts.');
    expect(artifact.postgresMigration.schemaVersion).toBe('archimancy.postgresMigration/v1alpha5');
    expect(artifact.resources).toEqual([]);
    expect(validateApplicationPostgresMigrationArtifact(artifact.postgresMigration)).toEqual([]);
    expect(artifact.postgresMigration.sourceHistory).toMatchObject({
      protocol: 'drizzle-orm/postgres-journal-v7',
      entries: [{ key: '0000_records.sql', createdAt: 1_700_000_000_000 }],
    });
    expect(artifact.drizzleMigrationsPath).toBe(migrations);
    expect(artifact.retainedAdoptionSqlDigest).toBe(artifact.postgresMigration.retainedExecution?.adoptionSqlDigest);
    const adoption = await readFile(artifact.retainedAdoptionPath, 'utf8');
    const framework = await readFile(artifact.sourcePath, 'utf8');
    const afterFramework = await readFile(artifact.retainedAfterFrameworkPath, 'utf8');
    expect(adoption).toContain('drizzle.__drizzle_migrations');
    expect(adoption).toContain('archimancy_migration_adoptions');
    expect(adoption).toContain(artifact.postgresMigration.sourceHistory?.descriptorDigest ?? 'missing');
    expect(framework).toContain('adoption provenance is missing, changed, or mixed');
    expect(framework).toContain('CREATE TABLE IF NOT EXISTS archimancy_command_inbox');
    expect(adoption).not.toContain(source);
    expect(framework).not.toContain(source);
    expect(framework).not.toContain(supplementalSql);
    expect(afterFramework).toContain(supplementalSql.trim());
    expect(afterFramework).toContain('framework history must precede afterFramework SQL');
    const manifest = JSON.parse(await readFile(artifact.manifestPath, 'utf8'));
    expect(manifest.spec.retainedAdoption).toEqual({
      source: `./${artifact.name}.adopt.sql`, sqlDigest: artifact.retainedAdoptionSqlDigest,
    });
    expect(manifest.spec.retainedAfterFramework).toEqual({
      source: `./${artifact.name}.after.sql`, sqlDigest: artifact.retainedAfterFrameworkSqlDigest,
    });
    const projection = applicationPostgresMigrationArtifactRequirement({
      id: 'artifact.migration.records', name: artifact.name,
      entry: {
        source: artifact.sourcePath, sqlDigest: artifact.sqlDigest, digest: artifact.digest,
        databaseProviderId: artifact.databaseProviderId, postgresMigration: artifact.postgresMigration,
        postgresMigrationDigest: artifact.postgresMigrationDigest ?? '',
        drizzleMigrationsPath: artifact.drizzleMigrationsPath,
        retainedAdoption: { source: artifact.retainedAdoptionPath, sqlDigest: artifact.retainedAdoptionSqlDigest },
        retainedAfterFramework: { source: artifact.retainedAfterFrameworkPath,
          sqlDigest: artifact.retainedAfterFrameworkSqlDigest },
      },
      graph, plan: application.implementationPlan('local'),
    });
    expect(projection.sourceDescriptor).toMatchObject({
      format: 'drizzlePostgresV7', migrationsPath: migrations,
      adoptionSqlDigest: artifact.retainedAdoptionSqlDigest, frameworkSqlDigest: artifact.sqlDigest,
      afterFrameworkSqlDigest: artifact.retainedAfterFrameworkSqlDigest,
    });
    if (mode === 'managed') {
      const model = graph.nodes.find(node => node.kind === 'model');
      if (model?.kind !== 'model' || !model.runtime) throw new Error('Expected managed database authority.');
      expect(projection.credentialProjections).toEqual([{ target: 'kubernetes', namespace: 'application-system',
        name: model.runtime.secretName, keys: [model.runtime.secretKey] }]);
      const deployment = compileApplicationDeploymentGraph({
        graph, implementationPlan: application.implementationPlan('local'),
        sourceGraphDigest: sha256('authored-fixture'), compilerVersion: '0.1.0',
        identity: { application: graph.metadata.name, controlPlaneNamespace: 'control-plane',
          instance: graph.metadata.name, profile: 'local',
          connection: { provider: 'kubernetes', cluster: 'inert-round-trip', digest: sha256('connection-fixture') } },
        strategy: 'direct', installationSpec: {}, artifacts: [projection, {
          id: 'artifact.fixture-processor', artifactType: 'containerImage',
          name: 'fixture-processor', sourceDigest: sha256('inert-processor-artifact'),
          sourceDescriptor: { format: 'ociImage', logicalReference: 'fixture/processor:source' },
          // The authored model generates CRUD handlers owned by its processor.
          // This inert placement preserves the whole semantic fixture; it is
          // not an image build, workload deployment, or runtime qualification.
          executionNodeIds: graph.nodes.filter(node => node.kind === 'commandHandler' || node.kind === 'processor').map(node => node.id),
        }],
        materializedComposition: { status: {}, resources: [{
          apiVersion: 'apps/v1', kind: 'Deployment', metadata: { name: 'fixture-processor', namespace: 'application-system' },
          spec: { template: { metadata: { labels: { app: 'fixture-processor' } },
            spec: { containers: [{ name: 'processor', image: 'fixture/processor:source' }] } } },
        }] },
      }).graph;
      expect(validateApplicationDeploymentGraph(deployment)).toEqual({ valid: true, diagnostics: [] });
      const portable = decodeApplicationDeploymentGraph(serializeApplicationDeploymentGraph(deployment));
      expect(validateApplicationDeploymentGraph(portable)).toEqual({ valid: true, diagnostics: [] });
      const migration = portable.nodes.find(node => node.id === projection.id);
      if (migration?.kind !== 'artifact' || !migration.spec.postgresMigration) throw new Error('Missing portable migration artifact.');
      expect(migration.spec.postgresMigration).toEqual(artifact.postgresMigration);
      expect(digestApplicationPostgresMigrationArtifact(migration.spec.postgresMigration))
        .toBe(artifact.postgresMigrationDigest);
    }
    await expect(verifyApplicationPostgresRetainedMigrationSource({ artifact: artifact.postgresMigration,
      artifactDigest: artifact.postgresMigrationDigest ?? '', migrationsPath: artifact.drizzleMigrationsPath,
      adoptionSqlPath: artifact.retainedAdoptionPath, frameworkSqlPath: artifact.sourcePath,
      afterFrameworkSqlPath: artifact.retainedAfterFrameworkPath })).resolves.toMatchObject({
        artifactDigest: artifact.postgresMigrationDigest,
      });
    await writeFile(join(migrations, '0000_records.sql'), `${source}\n-- changed after compilation\n`);
    await expect(verifyApplicationPostgresRetainedMigrationSource({ artifact: artifact.postgresMigration,
      artifactDigest: artifact.postgresMigrationDigest ?? '', migrationsPath: artifact.drizzleMigrationsPath,
      adoptionSqlPath: artifact.retainedAdoptionPath, frameworkSqlPath: artifact.sourcePath,
      afterFrameworkSqlPath: artifact.retainedAfterFrameworkPath }))
      .rejects.toThrow('POSTGRES_RETAINED_MIGRATION_SOURCE');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('preserves an exact 18-entry prefix, six pending Drizzle entries, one supplement, and excludes another database authority', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-retained-consumer-shape-'));
  try {
    const migrations = join(root, 'primary');
    const supplemental = join(root, 'supplemental');
    const rights = join(root, 'rights');
    await mkdir(join(migrations, 'meta'), { recursive: true });
    await mkdir(supplemental);
    await mkdir(rights);
    const entries = [];
    for (let index = 0; index < 24; index++) {
      const tag = `${String(index).padStart(4, '0')}_primary`;
      await writeFile(join(migrations, `${tag}.sql`), `SELECT ${index};\n`);
      entries.push({ idx: index, version: '7', when: 1_700_000_000_000 + index, tag, breakpoints: true });
    }
    await writeFile(join(migrations, 'meta', '_journal.json'), JSON.stringify({
      version: '7', dialect: 'postgresql', entries,
    }));
    await writeFile(join(supplemental, 'zzzz_agentic_product_catalog.sql'), 'SELECT 100;\n');
    await writeFile(join(rights, '0000_rights_authority.sql'), 'SELECT 200;\n');

    const application = app('retained-consumer-shape');
    const requirement = TransactionalDatabase.named('primary');
    const implementation = Database.postgres.local();
    const provider = application.provide(requirement, implementation);
    application.profile('local', profile => { profile.provide(requirement, implementation); });
    const records = pgTable('records', { id: text('id').primaryKey() });
    const database = application.database.bind('primary', { provider, schema: { records }, migrations: {
      path: './primary', afterFramework: { path: './supplemental' },
    } });
    application.model(records, { name: 'Record', database });
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected native graph.');
    const [generated] = await emitGeneratedApplicationMigrations({
      graph,
      implementationPlan: application.implementationPlan('local'),
      entrypoint: join(root, 'app.ts'),
      outDir: join(root, 'out'),
    });
    const artifact = generated?.postgresMigration;
    const history = artifact?.sourceHistory;
    if (!artifact || !history) throw new Error('Expected retained migration artifact.');
    expect(history.entries).toHaveLength(24);
    expect(artifact.sources.filter(source => source.phase === 'before-framework')).toHaveLength(24);
    expect(artifact.sources.filter(source => source.phase === 'after-framework')).toEqual([
      expect.objectContaining({ key: 'zzzz_agentic_product_catalog.sql' }),
    ]);
    expect(JSON.stringify(artifact)).not.toContain('rights_authority');
    const observedPrefix = history.entries.slice(0, 18).map(entry => ({
      hash: entry.hash,
      createdAt: entry.createdAt,
    }));
    expect(planApplicationPostgresRetainedMigration(artifact, {
      drizzleLedger: observedPrefix,
      archimancyHistory: [],
    })).toMatchObject({
      status: 'action-required',
      action: 'apply-drizzle-pending',
      appliedPrefixLength: 18,
      pendingKeys: history.entries.slice(18).map(entry => entry.key),
    });
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it.each(['native', 'managed'])('captures %s mixed root SQL through the selected executor without journal rewriting or phase retagging', async mode => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-mixed-root-source-'));
  try {
    const migrations = join(root, 'migrations');
    await mkdir(join(migrations, 'meta'), { recursive: true });
    await mkdir(join(migrations, 'rights'));
    const files = [
      ['0000_records.sql', 'CREATE TABLE records (id text PRIMARY KEY);'],
      ['0001_parent.sql', 'CREATE TABLE parents (id text PRIMARY KEY);'],
      ['0002_child.sql', 'CREATE TABLE children (parent_id text REFERENCES parents(id));'],
      ['zzzz_policy.sql', 'SELECT 1;'],
    ];
    for (const [key, sql] of files) {
      if (!key || !sql) throw new Error('Missing source fixture.');
      await writeFile(join(migrations, key), sql);
    }
    const journal = JSON.stringify({ version: '7', dialect: 'postgresql', entries: [
      { idx: 0, version: '7', when: 1700000000000, tag: '0000_records', breakpoints: true },
      { idx: 42, version: '7', when: 1700000000001, tag: '0002_child', breakpoints: true },
    ] });
    await writeFile(join(migrations, 'meta/_journal.json'), journal);
    await writeFile(join(migrations, 'rights/unrelated.sql'), 'SELECT 999;');
    const application = app('mixed-root-source');
    const requirement = TransactionalDatabase.named('primary');
    const implementation = mode === 'native' ? Database.postgres.local()
      : Database.postgres({ clusterName: 'managed-records', namespace: 'application-system', database: 'records' });
    const provider = application.provide(requirement, implementation);
    application.profile('local', profile => { profile.provide(requirement, implementation); });
    const records = pgTable('records', { id: text('id').primaryKey() });
    const database = application.database.bind('primary', { provider, schema: { records }, migrations: { path: './migrations' } });
    application.model(records, { name: 'Record', database });
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Missing genuine authored graph.');
    const plan = application.implementationPlan('local');
    const [generated] = await emitGeneratedApplicationMigrations({ graph, implementationPlan: plan,
      entrypoint: join(root, 'app.ts'), outDir: join(root, 'out') });
    if (!generated?.postgresMigration || !generated.retainedAdoptionPath || !generated.drizzleMigrationsPath) throw new Error('Missing emitted contract.');
    const artifact = generated.postgresMigration;
    expect(artifact.schemaVersion).toBe('archimancy.postgresMigration/v1alpha6');
    expect(generated.resources).toEqual([]);
    expect(validateApplicationPostgresMigrationArtifact(artifact)).toEqual([]);
    expect(artifact.sources.map(source => source.key)).toEqual(files.map(([key]) => key));
    expect(artifact.sources.every(source => source.phase === 'before-framework')).toBe(true);
    expect(artifact.sourceHistory?.entries.map(source => source.key)).toEqual(['0000_records.sql', '0002_child.sql']);
    expect(await readFile(join(migrations, 'meta/_journal.json'), 'utf8')).toBe(journal);
    expect(JSON.stringify(artifact)).not.toContain('unrelated.sql');
    const supplements = generated.retainedSupplemental;
    if (!supplements) throw new Error('Missing supplemental descriptors.');
    const supplement = supplements[0];
    if (!supplement) throw new Error('Missing dependency SQL phase.');
    expect(await readFile(supplement.sourcePath, 'utf8')).toContain('supplemental phase crossed its genuine Drizzle prefix');
    expect(await readFile(supplement.sourcePath, 'utf8')).toContain('CREATE TABLE parents');
    const adoptionSql = await readFile(generated.retainedAdoptionPath, 'utf8');
    const beforeAdoptionInsert = adoptionSql.slice(0, adoptionSql.indexOf('INSERT INTO archimancy_migration_adoptions'));
    // Before any insert: an existing adoption must be an exact prefix of this
    // history, and framework history requires an adoption already in custody.
    expect(beforeAdoptionInsert).toContain('DO $archimancy_adoption_prefix$');
    expect(beforeAdoptionInsert).toContain('expected.source_created_at IS DISTINCT FROM actual.source_created_at');
    expect(beforeAdoptionInsert).toContain('DO $archimancy_adopted_custody$');
    expect(beforeAdoptionInsert).toContain('framework history precedes retained-source adoption');
    const afterAdoptionInsert = adoptionSql.slice(adoptionSql.indexOf('INSERT INTO archimancy_migration_adoptions'));
    expect(afterAdoptionInsert).toContain('UPDATE archimancy_migration_adoptions');
    expect(afterAdoptionInsert).toContain('DO $archimancy_adoption_guard$');
    expect(afterAdoptionInsert).toContain(artifact.sourceHistory?.descriptorDigest ?? 'missing');
    expect(artifact.sources[1]?.digest).toBe(sha256(`application\0${files[1]?.[0]}\0${files[1]?.[1]}`));
    const supplementalSqlPaths = supplements.map(source => ({ key: source.key, path: source.sourcePath }));
    const input = { artifact, artifactDigest: generated.postgresMigrationDigest ?? '', migrationsPath: generated.drizzleMigrationsPath,
      adoptionSqlPath: generated.retainedAdoptionPath, frameworkSqlPath: generated.sourcePath, supplementalSqlPaths };
    const verified = await verifyApplicationPostgresRetainedMigrationSource(input);
    expect(verified.drizzleSources).toHaveLength(2);
    expect(verified.supplementalSql).toHaveLength(2);
    const firstPath = supplementalSqlPaths[0];
    if (!firstPath) throw new Error('Missing source locator.');
    const originalPath = firstPath.path;
    firstPath.path = join(root, 'missing.sql');
    expect(verified.supplementalSqlPaths?.[0]?.path).toBe(originalPath);
    await expect(assertApplicationPostgresRetainedMigrationSourceCurrent(verified)).resolves.toBeUndefined();
    firstPath.path = originalPath;
    const manifest = JSON.parse(await readFile(generated.manifestPath, 'utf8'));
    const entry = { source: generated.sourcePath, sqlDigest: generated.sqlDigest, digest: generated.digest,
      databaseProviderId: generated.databaseProviderId, postgresMigration: artifact,
      postgresMigrationDigest: generated.postgresMigrationDigest ?? '', drizzleMigrationsPath: generated.drizzleMigrationsPath,
      retainedAdoption: { source: generated.retainedAdoptionPath, sqlDigest: generated.retainedAdoptionSqlDigest ?? '' },
      retainedSupplemental: supplements.map(source => ({ key: source.key, source: source.sourcePath, sqlDigest: source.sqlDigest })) };
    expect(manifest.apiVersion).toBe('archimancy.migration/v1alpha6');
    expect(applicationPostgresMigrationArtifactRequirement({ id: 'artifact.mixed', name: generated.name, entry, graph, plan }))
      .toMatchObject({ sourceDescriptor: { supplementalSqlPaths } });
    await writeFile(join(migrations, '0001_parent.sql'), 'SELECT 2;');
    await expect(verifyApplicationPostgresRetainedMigrationSource(input)).rejects.toThrow('SOURCE_DRIFT');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('emits an exact provider-bound psql artifact preserving Kubernetes script history semantics', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-neutral-migration-'));
  try {
    await mkdir(join(root, 'migrations'));
    await writeFile(join(root, 'migrations', '0000_records.sql'), 'CREATE TABLE records (id text PRIMARY KEY);\n');
    const application = app('neutral-migration');
    const requirement = TransactionalDatabase.named('records');
    const implementation = Database.postgres.local();
    const provider = application.provide(requirement, implementation);
    application.profile('local', profile => { profile.provide(requirement, implementation); });
    const records = pgTable('records', { id: text('id').primaryKey() });
    const database = application.database.bind('records', { provider, schema: { records }, migrations: { path: './migrations' } });
    application.model(records, { name: 'Record', database });
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected native graph.');
    const options = { graph, implementationPlan: application.implementationPlan('local'), entrypoint: join(root, 'app.ts'), outDir: join(root, 'native') };
    const [native] = await emitGeneratedApplicationMigrations(options);
    if (!native?.postgresMigration) throw new Error('Expected provider migration artifact.');
    expect(validateApplicationPostgresMigrationArtifact(native.postgresMigration)).toEqual([]);
    expect(native.postgresMigrationDigest).toBe(digestApplicationPostgresMigrationArtifact(native.postgresMigration));
    expect(native.container).toBeUndefined();
    expect(native.resources).toEqual([]);
    expect(native.postgresMigration.databaseConsumerNodeIds).toEqual(['model.record']);
    expect(native.databaseConsumerNodeIds).toEqual(native.postgresMigration.databaseConsumerNodeIds);
    const entry = { source: native.sourcePath, sqlDigest: native.sqlDigest, digest: native.digest,
      databaseProviderId: native.databaseProviderId, postgresMigration: native.postgresMigration,
      postgresMigrationDigest: native.postgresMigrationDigest ?? '' };
    const projection = { id: 'artifact.migration.records', name: native.name, entry, graph, plan: options.implementationPlan };
    expect(applicationPostgresMigrationArtifactRequirement(projection).postgresMigration).toEqual(native.postgresMigration);
    expect(() => applicationPostgresMigrationArtifactRequirement({ ...projection, entry: { ...entry, sqlDigest: `sha256:${'b'.repeat(64)}` } })).toThrow('binding mismatch');
    const foreign = { ...native.postgresMigration, databaseAuthority: { ...native.postgresMigration.databaseAuthority, implementationId: 'foreign' } };
    expect(() => applicationPostgresMigrationArtifactRequirement({ ...projection,
      entry: { ...entry, postgresMigration: foreign, postgresMigrationDigest: digestApplicationPostgresMigrationArtifact(foreign) },
    })).toThrow('selected model authority');
    expect(() => applicationPostgresMigrationArtifactRequirement({ ...projection, plan: undefined })).toThrow('selected application plan');

    const legacyGraph: typeof graph = { ...graph, nodes: graph.nodes.map(node => {
      if (node.kind !== 'model' || !node.runtime) return node;
      return { ...node, runtime: { ...node.runtime, connectionKind: 'kubernetes-secret', secretName: 'records-app', secretKey: 'uri', clusterName: 'records' } };
    }) };
    // The fixture adds a concrete Kubernetes projection to the same
    // semantic model solely to compare the preserved legacy distribution.
    const [legacy] = await emitGeneratedApplicationMigrations({ ...options, graph: legacyGraph, outDir: join(root, 'legacy') });
    if (!legacy?.container) throw new Error('Expected Kubernetes migration artifact.');
    expect(legacy.digest).toBe(native.digest);
    expect(legacy.name).not.toBe(native.postgresMigration.history.receiptName);
    const nativeSql = await readFile(native.sourcePath, 'utf8');
    const legacySql = await readFile(legacy.sourcePath, 'utf8');
    expect(nativeSql.replaceAll(native.postgresMigration.history.receiptName, 'RECEIPT'))
      .toBe(legacySql.replaceAll(legacy.name, 'RECEIPT'));
    await expect(emitGeneratedApplicationMigrations({ graph, entrypoint: options.entrypoint, outDir: join(root, 'missing-plan') })).rejects.toThrow('selected implementation plan');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('resolves drizzleMigrationsPath to an absolute directory even when entrypoint is relative', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-rel-migration-'));
  const previousCwd = process.cwd();
  try {
    await mkdir(join(root, 'src'), { recursive: true });
    await mkdir(join(root, 'drizzle', 'meta'), { recursive: true });
    await writeFile(join(root, 'drizzle', '0000_init.sql'), 'CREATE TABLE records (id text PRIMARY KEY);\n');
    await writeFile(join(root, 'drizzle', 'meta', '_journal.json'), JSON.stringify({
      version: '7',
      dialect: 'postgresql',
      entries: [{ idx: 0, version: '7', when: 1700000000000, tag: '0000_init', breakpoints: true }],
    }));
    const application = app('neutral-rel-migration');
    const requirement = TransactionalDatabase.named('records');
    const implementation = Database.postgres.local();
    const provider = application.provide(requirement, implementation);
    application.profile('local', profile => { profile.provide(requirement, implementation); });
    const records = pgTable('records', { id: text('id').primaryKey() });
    const database = application.database.bind('records', { provider, schema: { records }, migrations: { path: '../drizzle' } });
    application.model(records, { name: 'Record', database });
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected native graph.');
    process.chdir(root);
    const [artifact] = await emitGeneratedApplicationMigrations({
      graph,
      implementationPlan: application.implementationPlan('local'),
      entrypoint: 'src/application.ts',
      outDir: join(root, '.archimancy/deploy/typekro'),
    });
    expect(artifact?.drizzleMigrationsPath).toBe(join(process.cwd(), 'drizzle'));
  } finally {
    process.chdir(previousCwd);
    await rm(root, { recursive: true, force: true });
  }
});
