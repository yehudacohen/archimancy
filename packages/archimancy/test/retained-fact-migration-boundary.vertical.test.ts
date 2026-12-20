// typecast-file-boundary: discriminator-checked authored graph fixtures and compiler-emitted temporary modules exercise the owning migration contract.

import { createHash } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { applicationOperationId, canonicalJsonV1String, validateApplicationGraphStructure } from '@archimancy/core';
import { validateApplicationPostgresMigrationArtifact } from '@archimancy/deployment-contract';
import { pgTable, text } from 'drizzle-orm/pg-core';
import { expect, it, vi } from 'vitest';
import { applicationPostgresMigrationArtifactRequirement } from '../../compiler/src/application-migrations/artifact.js';
import { emitGeneratedApplicationMigrations } from '../../compiler/src/application-migrations/index.js';
import { type ApplicationDatabaseRecoveryOptions, app, applicationGraphFor, Database, EventLog, event, TransactionalDatabase, type } from '../src/index.js';

const Retained = event('record.retained.v1', { payload: type({ id: 'string' }) });

it.each(['local', 'cnpg'] as const)('never silently sends authored recovery through ordinary psql for %s', async providerKind => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-authored-recovery-fence-'));
  try {
    await writeFile(join(root, '0000.sql'), 'CREATE TABLE records (id text PRIMARY KEY);\n');
    const application = app('authored-recovery-fence');
    const provider = application.provide(TransactionalDatabase.named('records'), providerKind === 'local'
      ? Database.postgres.local() : Database.postgres({ name: 'primary', clusterName: 'records-db', namespace: 'records-system',
        database: 'records', instances: 1, storage: { size: '2Gi' } }));
    const token = application.secret('conversion-admission', { namespace: 'records-system', secretName: 'records-admission', key: 'token', ownership: 'external' });
    const verification = application.secret('conversion-verification', { namespace: 'records-system', secretName: 'records-verification', key: 'key', ownership: 'external' });
    const context = application.secret('conversion-context', { namespace: 'records-system', secretName: 'records-scope-context', key: 'key', ownership: 'external' });
    const records = pgTable('records', { id: text('id').primaryKey() });
    const database = application.database.bind('records', { provider, schema: { records }, migrations: {
      path: './0000.sql', recovery: { schemaVersion: 'archimancy.nativeMigrationRecovery/v1alpha2', key: 'records-recovery',
        operations: (): ReturnType<ApplicationDatabaseRecoveryOptions['operations']> => [Record.create],
        mapping: { path: './mapping.json', digest: `sha256:${createHash('sha256').update('{}').digest('hex')}` },
        admission: { token, verification, context } },
    } });
    const Record = application.model(records, { name: 'Record', database });
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected the actual public authored recovery graph.');
    const model = graph.nodes.find(node => node.kind === 'model');
    expect(model?.kind === 'model' && model.native?.artifact.migrations?.recovery?.operations[0]?.command.nodeId)
      .toBeTruthy();
    await expect(emitGeneratedApplicationMigrations({ graph, entrypoint: join(root, 'app.ts'), outDir: join(root, 'out') }))
      .rejects.toThrow(providerKind === 'local' ? 'NATIVE_MIGRATION_RECOVERY_EXECUTION_UNCONNECTED' : 'requires its selected implementation plan');
  } finally { await rm(root, { recursive: true, force: true }); }
});

it.each(['withhold', 'source-row', 'two-operation', 'source-table'] as const)('connects actual authored recovery to the managed versioned Job and exact OCI/private admission projection (%s)', async retirementMode => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-selected-native-recovery-'));
  const hash = (value: string) => `sha256:${createHash('sha256').update(value).digest('hex')}`;
  try {
    const sql = 'CREATE TABLE records (id text PRIMARY KEY); CREATE TABLE secondary_records (id text PRIMARY KEY); CREATE TABLE old_records (id text PRIMARY KEY, created_at timestamptz(6) NOT NULL, body text NOT NULL);\n';
    await writeFile(join(root, '0000.sql'), sql);
    const participantMapping = { key: 'retained-one', operationId: applicationOperationId({ domain: 'models', owner: 'Record', operation: 'create' }), audience: 'records-administration',
      source: { key: '0000.sql', digest: hash(`application\0${'0000.sql'}\0${sql}`), schema: 'public', table: 'old_records', identityColumn: 'id',
        identity: 'retained-one', rowDigestFormat: 'postgres-jsonb-text/v1', rowDigest: hash('{"id": "retained-one", "body": "original", "created_at": "2026-09-28T12:00:00.123456+00:00"}') },
      fact: { eventId: 'record.retained.v1', idColumn: 'id', recordedAtColumn: 'created_at', bodyColumn: 'body', bodyFormat: 'text/v1', publicationDisposition: 'withheld/v1' },
      ...(retirementMode !== 'withhold' ? { retirement: { policy: 'source-row-after-correspondence/v1' } } : {}) };
    const secondaryMapping = { key: 'retained-two', operationId: applicationOperationId({ domain: 'models', owner: 'Secondary', operation: 'create' }),
      audience: 'records-administration', source: { ...participantMapping.source, identity: 'retained-two', rowDigest: hash('independently-pinned-second-row') },
      retirement: { policy: 'source-row-after-correspondence/v1' } };
    const mapping = { schemaVersion: 'archimancy.postgresMigrationMapping/v1alpha2',
      tables: [{ schema: 'public', table: 'old_records', identityColumn: 'id', ...(retirementMode === 'source-table' ? { retirement: {
        policy: 'source-table-after-snapshot-correspondence/v1', ownerRole: 'retained_owner', schemaDigest: hash('inert-catalog-pin-not-execution-proof'),
      } } : {}) }], participants: [participantMapping, ...(retirementMode === 'two-operation' ? [secondaryMapping] : [])] };
    const mappingJson = canonicalJsonV1String(mapping);
    await writeFile(join(root, 'mapping.json'), mappingJson);
    const application = app('selected-native-recovery');
    const requirement = TransactionalDatabase.named('records');
    const implementation = Database.postgres({ name: 'primary', clusterName: 'records-db', namespace: 'records-system',
      database: 'records', instances: 1, storage: { size: '2Gi' } });
    const provider = application.provide(requirement, implementation);
    application.provide(EventLog, EventLog.jetStream({ name: 'records-events', namespace: 'records-system' }));
    application.profile('starter', selected => { selected.provide(requirement, implementation); });
    const token = application.secret('migration-request', { namespace: 'records-system', secretName: 'records-admission', key: 'request', ownership: 'external' });
    const verification = application.secret('migration-verification', { namespace: 'records-system', secretName: 'records-verification', key: 'key', ownership: 'external' });
    const context = application.secret('migration-context', { namespace: 'records-system', secretName: 'records-scope-context', key: 'key', ownership: 'external' });
    const records = pgTable('records', { id: text('id').primaryKey() });
    const secondary = pgTable('secondary_records', { id: text('id').primaryKey() });
    const database = application.database.bind('records', { provider, schema: { records, secondary }, migrations: {
      path: './0000.sql', recovery: { schemaVersion: 'archimancy.nativeMigrationRecovery/v1alpha2', key: 'records-recovery',
        operations: (): ReturnType<ApplicationDatabaseRecoveryOptions['operations']> => [Record.create, ...(retirementMode === 'two-operation' ? [Secondary.create] : [])],
        mapping: { path: './mapping.json', digest: hash(mappingJson) }, admission: { token, verification, context } },
    } });
    const Record = application.model(records, { name: 'Record', database });
    const Secondary = application.model(secondary, { name: 'Secondary', database });
    Record.create.beforeCommit({ events: [Retained] }, async function preserveOriginal(record, _input, context) {
      if (context.recoverySource) context.recoverFact(Retained, { id: record.identity }, context.recoverySource);
    });
    expect(Record).toBe(records);
    application.role('migration-administrator').can(Record.create.all());
    application.role('secondary-migration-administrator').can(Secondary.create.all());
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected actual authored selected graph.');
    expect(validateApplicationGraphStructure(graph)).toEqual([]);
    const plan = application.implementationPlan('starter');
    const options = { graph, implementationPlan: plan, entrypoint: join(root, 'application.ts'), outDir: join(root, 'out') };
    const [artifact] = await emitGeneratedApplicationMigrations(options);
    if (!artifact?.container || !artifact.postgresMigration?.nativeSnapshot) throw new Error('Expected selected managed native migration.');
    const native = artifact.postgresMigration.nativeSnapshot;
    expect(artifact.databaseConsumerNodeIds).toEqual(artifact.postgresMigration.databaseConsumerNodeIds);
    expect(native.participants).toHaveLength(retirementMode === 'two-operation' ? 2 : 1);
    expect(native.participants[0]?.fact).toEqual(participantMapping.fact);
    expect(native.participants[0]?.retirement).toEqual(participantMapping.retirement);
    expect(native.tables).toEqual(mapping.tables);
    expect(native.nativeTables).toEqual([{ schema: 'public', table: 'records' }, { schema: 'public', table: 'secondary_records' }]);
    expect(artifact.postgresMigration.schemaVersion).toBe('archimancy.postgresMigration/v1alpha4');
    expect(validateApplicationPostgresMigrationArtifact(artifact.postgresMigration)).toEqual([]);
    for (const invalid of [
      { ...native, acknowledgement: 'not-authority' },
      { ...native, tables: [{ ...mapping.tables[0], retirement: { policy: 'source-table-after-snapshot-correspondence/v1', ownerRole: 'retained_owner', schemaDigest: hash('pin'), cascade: true } }] },
      { ...native, tables: [{ schema: 'public', table: 'records', identityColumn: 'id', retirement: { policy: 'source-table-after-snapshot-correspondence/v1', ownerRole: 'retained_owner', schemaDigest: hash('pin') } }] },
      { ...native, nativeTables: [...native.nativeTables, native.nativeTables[0]] },
      { ...native, participants: [{ ...participantMapping, retirement: { policy: 'source-row-after-correspondence/v1', dropTable: true } }] },
      { ...native, participants: [{ ...participantMapping, source: { ...participantMapping.source, published: true } }] },
      { ...native, container: { ...native.container, bootstrap: 'install-something' } },
      { ...native, admission: { ...native.admission, context: { ...native.admission.context, issuedGrant: true } } },
    ]) {
      expect(validateApplicationPostgresMigrationArtifact({ ...artifact.postgresMigration, nativeSnapshot: invalid }))
        .toContain('POSTGRES_MIGRATION_SNAPSHOT_INVALID');
    }
    expect(validateApplicationPostgresMigrationArtifact({ ...artifact.postgresMigration,
      databaseAuthority: { ...artifact.postgresMigration.databaseAuthority, configurationDigest: hash('changed-selected-configuration') } }))
      .toContain('POSTGRES_MIGRATION_SNAPSHOT_CONTENT_DIGEST_INVALID');
    expect(artifact.postgresMigration.execution.retirementPolicy).toBe('per-participant-after-correspondence/v1');
    const preparedSql = await readFile(artifact.sourcePath, 'utf8');
    expect(preparedSql).toContain('SELECT pg_advisory_lock');
    expect(preparedSql).toContain('SELECT pg_advisory_unlock');
    expect(preparedSql).not.toContain('-- after-framework application migrations');
    expect(artifact.container.command.join(' ')).toContain('psql "$DATABASE_URL"');
    expect(artifact.container.command.join(' ')).toContain('|| exit $?; exec node /migrations/participant.mjs');
    const modulePath = join(artifact.container.contextPath, 'participant.mjs');
    const moduleSource = await readFile(modulePath, 'utf8');
    expect(hash(moduleSource)).toBe(native.moduleDigest);
    // static-import-exception: inspect the actual emitted, bundled selected workload; never start the SQL or Job process.
    const participant = await import(pathToFileURL(modulePath).href) as {
      migrationPhaseBinding(): { participants: readonly { moduleDigest: string; frameworkDigest: string; preparationSources: readonly object[] }[] };
      runMigrationWorkload(): Promise<unknown>;
    };
    expect(participant.migrationPhaseBinding().participants[0]).toMatchObject({ moduleDigest: native.moduleDigest,
      frameworkDigest: artifact.postgresMigration.frameworkDigest, preparationSources: artifact.postgresMigration.sources });
    vi.stubEnv('DATABASE_URL', undefined);
    await expect(participant.runMigrationWorkload()).rejects.toThrow('PRIVATE_BINDINGS_REQUIRED');
    const entry = { source: artifact.sourcePath, sqlDigest: artifact.sqlDigest, digest: artifact.digest,
      databaseProviderId: artifact.databaseProviderId, container: { ...artifact.container }, postgresMigration: { ...artifact.postgresMigration },
      postgresMigrationDigest: artifact.postgresMigrationDigest ?? '' };
    const request = { id: 'artifact.migration.records', name: artifact.name, entry, graph, plan };
    const projection = applicationPostgresMigrationArtifactRequirement(request);
    expect(projection.postgresMigration).toBeUndefined(); // Never dispatched by the provider-native psql executor.
    expect(projection.sourceDescriptor.format).toBe('ociImage');
    expect(projection.logicalReference).toBe(artifact.container.image);
    expect(projection.credentialProjections).toEqual(expect.arrayContaining([
      { target: 'kubernetes', namespace: 'records-system', name: 'records-admission', keys: ['request'] },
      { target: 'kubernetes', namespace: 'records-system', name: 'records-verification', keys: ['key'] },
      { target: 'kubernetes', namespace: 'records-system', name: 'records-scope-context', keys: ['key'] },
    ]));
    expect(() => applicationPostgresMigrationArtifactRequirement({ ...request, entry: { ...entry,
      container: { ...entry.container, sourceDigest: hash('foreign-runtime') } } })).toThrow('OCI closure');
    expect(validateApplicationPostgresMigrationArtifact({ ...artifact.postgresMigration,
      schemaVersion: 'archimancy.postgresMigration/v1alpha1' })).toContain('POSTGRES_MIGRATION_SNAPSHOT_INVALID');
    const model = graph.nodes.find(node => node.kind === 'model');
    if (model?.kind !== 'model' || !model.native?.artifact.migrations) throw new Error('Expected native model.');
    const recovery = model.native.artifact.migrations.recovery;
    if (!recovery) throw new Error('Expected the typed recovery declaration.');
    const rebound = { ...model, native: { ...model.native, artifact: { ...model.native.artifact,
      migrations: { ...model.native.artifact.migrations, recovery: { ...recovery, admission: { ...recovery.admission,
        context: { ...recovery.admission.context, name: 'records-successor-scope-context' } } } } } } };
    const [successor] = await emitGeneratedApplicationMigrations({ ...options, outDir: join(root, 'context-successor'),
      graph: { ...graph, nodes: graph.nodes.map(node => node.kind === 'model' && node.native ? { ...node, native: { ...node.native,
        artifact: { ...node.native.artifact, migrations: rebound.native.artifact.migrations } } } : node) } });
    expect(successor?.name).not.toBe(artifact.name);
    expect(successor?.container?.sourceDigest).not.toBe(artifact.container.sourceDigest);
    expect(successor?.postgresMigration?.frameworkDigest).toBe(artifact.postgresMigration.frameworkDigest);
    expect(successor?.postgresMigration?.sources).toEqual(artifact.postgresMigration.sources);
    await writeFile(join(root, 'retirement.sql'), 'DROP TABLE old_records;\n');
    const unsafe = { ...model, native: { ...model.native, artifact: { ...model.native.artifact,
      migrations: { ...model.native.artifact.migrations, afterFramework: { path: './retirement.sql' } } } } };
    await expect(emitGeneratedApplicationMigrations({ ...options, graph: { ...graph, nodes: graph.nodes.map(node => node.kind === 'model' && node.native ? { ...node, native: { ...node.native,
      artifact: { ...node.native.artifact, migrations: unsafe.native.artifact.migrations } } } : node) } }))
      .rejects.toThrow('RETIREMENT_BARRIER_UNQUALIFIED');
    await writeFile(join(root, 'mapping.json'), `${mappingJson}\n`);
    await expect(emitGeneratedApplicationMigrations(options)).rejects.toThrow('MAPPING_DIGEST_MISMATCH');
  } finally { vi.unstubAllEnvs(); await rm(root, { recursive: true, force: true }); }
}, 60_000);

// Source diagnosis of the existing selected compiler boundary. This calls the
// real emitter, not a fixture executor or recovery issuer. Emitted SQL is never
// executed; no local provider, retained database or migration is provisioned.
it.each(['local', 'cnpg'] as const)('exposes only SQL execution between framework installation and source retirement for %s', async providerKind => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-retained-phase-diagnosis-'));
  try {
    await writeFile(join(root, '0000.sql'), 'CREATE TABLE records (id text PRIMARY KEY);\nCREATE TABLE legacy_records (id text PRIMARY KEY);\n');
    await writeFile(join(root, '0001.sql'), 'DROP TABLE legacy_records;\n');
    const application = app('retained-phase-diagnosis');
    const requirement = TransactionalDatabase.named('records');
    const implementation = providerKind === 'local' ? Database.postgres.local() : Database.postgres({
      name: 'primary', clusterName: 'records-db', namespace: 'records-system',
      database: 'records', instances: 1, storage: { size: '2Gi' },
    });
    const profile = providerKind === 'local' ? 'local' : 'starter';
    const provider = application.provide(requirement, implementation);
    application.profile(profile, selected => { selected.provide(requirement, implementation); });
    const records = pgTable('records', { id: text('id').primaryKey() });
    const database = application.database.bind('records', {
      provider, schema: { records },
      migrations: { path: './0000.sql', afterFramework: { path: './0001.sql' } },
    });
    application.model(records, { name: 'Record', database });
    const graph = applicationGraphFor(application.composition);
    if (!graph) throw new Error('Expected authored native model graph.');
    expect(validateApplicationGraphStructure(graph)).toEqual([]);
    const plan = application.implementationPlan(profile);
    expect(plan.implementations.some(selected => selected.identity.provider.export
      === (providerKind === 'local' ? 'Database.postgres.local' : 'Database.postgres'))).toBe(true);
    const options = { graph, implementationPlan: plan,
      entrypoint: join(root, 'app.ts'), outDir: join(root, 'out') };
    const [artifact] = await emitGeneratedApplicationMigrations(options);
    if (!artifact) throw new Error('Expected selected migration artifact.');
    if (providerKind === 'local') {
      if (!artifact.postgresMigration) throw new Error('Expected provider-native PostgreSQL artifact.');
      expect(validateApplicationPostgresMigrationArtifact(artifact.postgresMigration)).toEqual([]);
      expect(artifact.postgresMigration.execution).toEqual({ format: 'psql', onErrorStop: true,
        transactionPolicy: 'drizzle-statement-breakpoints/v1', frameworkPlacement: 'between-source-phases/v1' });
      expect(artifact.postgresMigration.sources).toMatchObject([
        { key: '0000.sql', phase: 'before-framework' }, { key: '0001.sql', phase: 'after-framework' },
      ]);
    } else {
      // CNPG uses the existing Kubernetes Job distribution, not the local
      // native provider callsite. Do not swap bindings to qualify recovery.
      expect(artifact.postgresMigration).toBeUndefined();
      expect(artifact.resources).toEqual(expect.arrayContaining([
        expect.objectContaining({ apiVersion: 'batch/v1', kind: 'Job' }),
      ]));
      expect(artifact.container?.command.join(' ')).toContain('exec psql');
      expect(artifact.container?.command.join(' ')).toContain('/migrations/migration.sql');
      expect(artifact.container?.command.join(' ')).not.toContain('node ');
      const container = artifact.container;
      if (!container) throw new Error('Expected selected managed migration container.');
      const dockerfile = await readFile(container.dockerfilePath, 'utf8');
      expect(dockerfile).toContain(`ARG ARCHIMANCY_BASE_IMAGE=${container.baseImage}`);
      expect(dockerfile).toContain(`FROM ${['$', '{ARCHIMANCY_BASE_IMAGE}'].join('')}`);
      expect(container.baseImage).toMatch(/^postgres:17-alpine@sha256:[a-f0-9]{64}$/);
      expect(dockerfile).toContain('migration.sql');
      expect(dockerfile).not.toContain('processor.mjs');
      expect(dockerfile).not.toContain('node:');
      const job = artifact.resources.find(resource => resource.kind === 'Job');
      if (!job) throw new Error('Expected actual managed migration Job.');
      expect(job.spec).toMatchObject({ template: { spec: {
        automountServiceAccountToken: false,
        containers: [{ name: 'migration', image: container.image,
          command: [...container.command],
          env: [{ name: 'DATABASE_URL', valueFrom: { secretKeyRef: {
            name: expect.anything(), key: expect.anything(),
          } } }, { name: 'PGCONNECT_TIMEOUT', value: '10' }],
        }],
      } } });
      expect(container.command.join(' ')).toContain('pg_isready -d "$DATABASE_URL"');
    }
    const sql = await readFile(artifact.sourcePath, 'utf8');
    const frameworkEnd = sql.indexOf('-- after-framework application migrations');
    const retirement = sql.indexOf('DROP TABLE legacy_records;');
    expect(frameworkEnd).toBeGreaterThan(sql.indexOf('CREATE TABLE IF NOT EXISTS archimancy_command_inbox'));
    expect(retirement).toBeGreaterThan(frameworkEnd);
    expect(sql.slice(frameworkEnd, retirement)).toContain('BEGIN;');
    expect(sql).not.toContain('executePostgresModelCommand');

    // Probe a proposed operation attachment without authoring a public API.
    // Both graph admission and the actual emitter refuse the extra metadata;
    // it cannot mint authority or insert a TypeScript phase into this artifact.
    const model = graph.nodes.find(node => node.kind === 'model');
    if (model?.kind !== 'model' || !model.native?.artifact.migrations?.afterFramework) {
      throw new Error('Expected phased native model source.');
    }
    const unsupported = { ...model, native: { ...model.native, artifact: { ...model.native.artifact,
      migrations: { ...model.native.artifact.migrations, afterFramework: {
        ...model.native.artifact.migrations.afterFramework,
        operation: { bindingId: 'Record.recover' },
      } },
    } } };
    const candidate = { ...graph, nodes: graph.nodes.map(node => node.id === model.id ? unsupported : node) };
    expect(validateApplicationGraphStructure(candidate).some(diagnostic => diagnostic.message.includes('migration source metadata'))).toBe(true);
    await expect(emitGeneratedApplicationMigrations({ ...options, graph: candidate })).rejects.toThrow('source metadata is invalid');
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
