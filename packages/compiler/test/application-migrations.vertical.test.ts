import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationGraph, ApplicationModelNode } from '@archimancy/core';
import type { ApplicationPostgresDrizzleHistory } from '@archimancy/deployment-contract';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import { describe, expect, it } from 'vitest';
import { emitGeneratedApplicationMigrations } from '../src/application-migrations/index.js';
import { applicationMigrationSourceSet, applicationMigrationSources, psqlMigrationScript, psqlRetainedDrizzleAdoptionScript, sha256, frameworkMigrationSql } from '../src/application-migrations/script.js';
import { applicationMigrationPrerequisites } from '../src/pipeline/application-artifacts.js';
import { nativeMigrationGraph as nativeGraph } from './fixtures/native-migration-graph.js';

describe('native relational migration lowering', () => {
  it.each([undefined, 'permissive', 'restrictive'] as const)('preserves declared pgPolicy mode with independent scoped write protection (%s)', mode => {
    const graph = nativeGraph('./drizzle');
    const base = graph.nodes.find((node): node is ApplicationModelNode => node.kind === 'model');
    if (!base?.runtime?.nativeRelational?.access) throw new Error('Missing scoped model fixture');
    const runtime = base.runtime.nativeRelational;
    const access = runtime.access;
    if (!access) throw new Error('Missing scoped access fixture');
    const model: ApplicationModelNode = { ...base, runtime: { ...base.runtime, nativeRelational: { ...runtime,
      access: { ...access, policies: [{ name: 'strict_owner', ...(mode ? { as: mode } : {}),
        using: "principal_id = current_setting('archimancy.principal.id', true)",
        withCheck: "principal_id = current_setting('archimancy.principal.id', true)" }] },
    } } };
    const source = frameworkMigrationSql([model]);
    const expected = 'PERMISSIVE';
    expect(source).toContain(`CREATE POLICY \"archimancy_cards_organizationId\" ON \"cards\" AS ${expected}`);
    expect(source).toContain(`WHERE permissive = '${expected}'`);
    expect(source).toContain('declared pgPolicy strict_owner does not match the committed migration');
    expect(source).toContain('AS RESTRICTIVE FOR INSERT');
    expect(source).toContain('AS RESTRICTIVE FOR UPDATE USING (true)');
    expect(source).toContain('AS RESTRICTIVE FOR DELETE');
    expect(source).toContain('AFTER UPDATE ON');
    expect(source).toContain('p.prosrc =');
    expect(source).toContain("tgtype = 17 AND tgenabled = 'O'");
    // The scoped write guard functions are verified, never silently replaced.
    expect(source).not.toMatch(/CREATE OR REPLACE FUNCTION "/u);
    expect(source).not.toContain('DROP POLICY IF EXISTS \"archimancy_cards_organizationId\"');
  });

  it('pins exact v5 adoption SQL, which advances an adopted prefix, and framework SQL, which records its lineage', () => {
    const history: ApplicationPostgresDrizzleHistory = { protocol: 'drizzle-orm/postgres-journal-v7',
      owner: 'drizzle-orm/postgres@0.45.2', journalDigest: `sha256:${'d'.repeat(64)}`,
      descriptorDigest: `sha256:${'c'.repeat(64)}`,
      entries: [{ key: '0000.sql', digest: `sha256:${'a'.repeat(64)}`, hash: 'b'.repeat(64), createdAt: 1700000000000, breakpoints: true }],
      adoption: { mode: 'explicit-exact-complete-prefix/v1', headerTable: 'archimancy_migration_adoptions', sourceTable: 'archimancy_migration_adoption_sources' } };
    const source = { key: '0000.sql', digest: `sha256:${'a'.repeat(64)}`, sql: 'SELECT 1;' };
    // Exact function outputs under these same inert inputs; no SQL effects. The
    // adoption digest changed on Nov 29 when it learned to advance an exact adopted prefix,
    // and the framework script digest when its receipt began recording the digest it moved from.
    expect(sha256(psqlRetainedDrizzleAdoptionScript('receipt', 'demo:primary', history)))
      .toBe('sha256:4b75d818387f937420d6aca454fbfd4e182c0cdfd29455d2b009ca2f3b04e99c');
    expect(sha256(psqlMigrationScript('receipt', 'demo:primary', [source], 'SELECT 2;', `sha256:${'e'.repeat(64)}`, [], history)))
      .toBe('sha256:2c47237d6d22e67458d4c969be5e428c93e6e90f1f0e05c0c0505ebdfa4f429a');
  });
  it('preserves sparse increasing journal indices accepted by the pinned Drizzle reader', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-sparse-drizzle-journal-'));
    try {
      await mkdir(join(root, 'meta'));
      const indices = [0, 42, 45];
      const entries = indices.map((idx, position) => ({ idx, version: '7', when: 1700000000000 + position,
        tag: `migration_${idx}`, breakpoints: true }));
      for (const entry of entries) await writeFile(join(root, `${entry.tag}.sql`), `SELECT ${entry.idx};`);
      const journal = join(root, 'meta/_journal.json');
      await writeFile(journal, JSON.stringify({ version: '7', dialect: 'postgresql', entries }));
      const actual = readMigrationFiles({ migrationsFolder: root });
      const selected = await applicationMigrationSourceSet(root, join(root, 'app.ts'));
      expect(selected.sourceHistory?.entries.map(entry => [entry.hash, entry.createdAt]))
        .toEqual(actual.map(entry => [entry.hash, entry.folderMillis]));
      expect(selected.sources.map(entry => entry.key)).toEqual(entries.map(entry => `${entry.tag}.sql`));
      for (const invalid of [[0, 42, 42], [0, 45, 42], [-1, 42, 45]]) {
        await writeFile(journal, JSON.stringify({ version: '7', dialect: 'postgresql',
          entries: entries.map((entry, position) => ({ ...entry, idx: invalid[position] })) }));
        await expect(applicationMigrationSourceSet(root, join(root, 'app.ts'))).rejects.toThrow('ambiguous, duplicated, or reordered');
      }
    } finally { await rm(root, { recursive: true, force: true }); }
  });
  it('selects the exact Drizzle v7 journal and refuses unjournaled root SQL without consuming nested authorities', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-drizzle-source-history-'));
    const migrations = join(root, 'drizzle');
    await mkdir(join(migrations, 'meta'), { recursive: true });
    await mkdir(join(migrations, 'rights'), { recursive: true });
    const sql = ['CREATE TABLE accounts (id text PRIMARY KEY);', 'ALTER TABLE accounts ADD COLUMN name text;'];
    const entries = sql.map((_source, idx) => ({ idx, version: '7', when: 1_700_000_000_000 + idx,
      tag: `000${idx}_${idx === 0 ? 'accounts' : 'account_name'}`, breakpoints: true }));
    for (const [index, entry] of entries.entries()) await writeFile(join(migrations, `${entry.tag}.sql`), sql[index] ?? '');
    await writeFile(join(migrations, 'meta', '_journal.json'), JSON.stringify({ version: '7', dialect: 'postgresql', entries }));
    await writeFile(join(migrations, 'rights', '0000_rights.sql'), 'CREATE TABLE rights (id text PRIMARY KEY);');
    const selected = await applicationMigrationSourceSet('./drizzle', join(root, 'app.ts'));
    expect(selected.sources.map(source => source.key)).toEqual(['0000_accounts.sql', '0001_account_name.sql']);
    expect(selected.sourceHistory).toMatchObject({
      protocol: 'drizzle-orm/postgres-journal-v7', owner: 'drizzle-orm/postgres@0.45.2',
      entries: [
        { key: '0000_accounts.sql', hash: createHash('sha256').update(sql[0] ?? '').digest('hex') },
        { key: '0001_account_name.sql', hash: createHash('sha256').update(sql[1] ?? '').digest('hex') },
      ],
    });
    await writeFile(join(migrations, 'zzzz_seed.sql'), 'INSERT INTO accounts VALUES (\'seed\');');
    await expect(applicationMigrationSourceSet('./drizzle', join(root, 'app.ts')))
      .rejects.toThrow('unjournaled root SQL');
    await expect(applicationMigrationSourceSet('./drizzle', join(root, 'app.ts')))
      .rejects.toThrow('Preserve committed journal and applied source/phase identities');
    await rm(join(migrations, 'zzzz_seed.sql'));
    await writeFile(join(root, 'extra.sql'), 'SELECT 1;');
    await symlink(join(root, 'extra.sql'), join(migrations, 'extra.sql'));
    await expect(applicationMigrationSourceSet('./drizzle', join(root, 'app.ts')))
      .rejects.toThrow('nonregular root SQL');
    await rm(join(migrations, 'extra.sql'));
    await mkdir(join(migrations, 'extra.sql'));
    await expect(applicationMigrationSourceSet('./drizzle', join(root, 'app.ts')))
      .rejects.toThrow('nonregular root SQL');
    await rm(root, { recursive: true, force: true });
  });

  it('distinguishes an absent Drizzle journal from present unsupported custody', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-drizzle-journal-custody-'));
    try {
      const plain = join(root, 'plain');
      await mkdir(plain);
      await writeFile(join(plain, '0000_plain.sql'), 'SELECT 1;');
      const compatible = await applicationMigrationSourceSet('./plain', join(root, 'app.ts'));
      expect(compatible.sourceHistory).toBeUndefined();
      expect(compatible.sources.map(source => source.key)).toEqual(['0000_plain.sql']);

      const linked = join(root, 'linked');
      await mkdir(join(linked, 'meta'), { recursive: true });
      await writeFile(join(linked, '0000_linked.sql'), 'SELECT 2;');
      await writeFile(join(root, 'journal.json'), JSON.stringify({ version: '7', dialect: 'postgresql', entries: [] }));
      await symlink(join(root, 'journal.json'), join(linked, 'meta', '_journal.json'));
      await expect(applicationMigrationSourceSet('./linked', join(root, 'app.ts')))
        .rejects.toThrow('journal is present but is not a regular file');
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it('preserves the ordinary SQL/history contract and phase-binds the optional lane under one lease', async () => {
    const before = [{ key: '0000.sql', sql: 'SELECT 1;', digest: `sha256:${'a'.repeat(64)}` }];
    const frameworkDigest = `sha256:${'b'.repeat(64)}`;
    const ordinary = psqlMigrationScript('receipt', 'app:records', before, 'SELECT 2;', frameworkDigest);
    expect(psqlMigrationScript('receipt', 'app:records', before, 'SELECT 2;', frameworkDigest, [])).toBe(ordinary);
    const root = await mkdtemp(join(tmpdir(), 'archimancy-migration-phases-'));
    await writeFile(join(root, '0001.sql'), "ALTER TYPE state ADD VALUE 'ready';--> statement-breakpoint\nINSERT INTO records VALUES ('ready');");
    const legacy = await applicationMigrationSources('./0001.sql', join(root, 'app.ts'));
    const after = await applicationMigrationSources('./0001.sql', join(root, 'app.ts'), 'after-framework');
    expect(after[0]?.key).toBe(legacy[0]?.key);
    expect(after[0]?.digest).not.toBe(legacy[0]?.digest);
    const phased = psqlMigrationScript('receipt', 'app:records', before, 'SELECT 2;', frameworkDigest, after);
    expect(phased.indexOf('SELECT 1;')).toBeLessThan(phased.indexOf('SELECT 2;'));
    expect(phased.indexOf('SELECT 2;')).toBeLessThan(phased.indexOf("ALTER TYPE state ADD VALUE 'ready'"));
    expect(phased.match(/SELECT pg_advisory_lock\(/gu)).toHaveLength(1);
    expect(phased.match(/SELECT pg_advisory_unlock\(/gu)).toHaveLength(1);
    const afterStep = phased.slice(phased.indexOf('-- after-framework application migrations'));
    expect(afterStep).toContain("migration_kind = 'application' AND migration_key = '0001.sql' AND digest <>");
    expect(afterStep).toContain(`source_digest IS DISTINCT FROM '${after[0]?.digest}'`);
    expect(afterStep.indexOf('archimancy_file_conflict')).toBeLessThan(afterStep.indexOf("ALTER TYPE state ADD VALUE 'ready'"));
    expect(afterStep).toContain('application-preparation');
    expect(afterStep).toContain("BEGIN;\n\nINSERT INTO records VALUES ('ready');\nINSERT INTO archimancy_migration_history");
    expect(() => psqlMigrationScript('receipt', 'app:records', legacy, 'SELECT 2;', frameworkDigest, after)).toThrow('cross-phase history keys');
    // Post-rebrand ordinary emitter, exact receipt/lease/file/framework inputs.
    expect(sha256(ordinary)).toBe('sha256:82a382ebac9a199a0419c371eebfbeb9d23be372131a3e3fc9cc79bc32129c83');
  });

  it('emits truthful phased Kubernetes metadata and rejects cross-phase duplicates and same-authority disagreement', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-migration-phased-job-'));
    await writeFile(join(root, '0000.sql'), 'SELECT 1;');
    await mkdir(join(root, 'after'));
    await writeFile(join(root, 'after', '0002.sql'), 'SELECT 3;');
    await writeFile(join(root, 'after', '0001.sql'), 'SELECT 2;');
    const graph = nativeGraph('./0000.sql');
    const model = graph.nodes[0];
    if (model?.kind !== 'model' || !model.native?.artifact.migrations) throw new Error('Expected native model.');
    const phased = { ...model, native: { ...model.native, artifact: { ...model.native.artifact,
      migrations: { ...model.native.artifact.migrations, afterFramework: { path: './after' } } } } };
    const options = { graph: { ...graph, nodes: [phased] }, entrypoint: join(root, 'app.ts'), outDir: join(root, 'out') };
    const [artifact] = await emitGeneratedApplicationMigrations(options);
    if (!artifact?.container) throw new Error('Expected Kubernetes migration.');
    const manifest = JSON.parse(await readFile(artifact.manifestPath, 'utf8'));
    expect(manifest.apiVersion).toBe('archimancy.migration/v1alpha2');
    expect(manifest.spec.afterFramework).toMatchObject({ source: './after', frameworkPlacement: 'between-source-phases/v1',
      sources: [{ key: '0001.sql' }, { key: '0002.sql' }] });
    const source = await readFile(artifact.sourcePath, 'utf8');
    expect(source.indexOf('CREATE TABLE IF NOT EXISTS archimancy_command_inbox')).toBeLessThan(source.indexOf('SELECT 2;'));
    expect(source.indexOf('SELECT 2;')).toBeLessThan(source.indexOf('SELECT 3;'));
    const other = { ...phased, id: 'model.other', name: 'Other', native: { ...phased.native,
      artifact: { ...phased.native.artifact, migrations: { path: './after' } } } };
    await expect(emitGeneratedApplicationMigrations({ ...options, graph: { ...graph, nodes: [phased, other] } })).rejects.toThrow('conflicting committed source declarations');
    await writeFile(join(root, 'after', '0000.sql'), 'SELECT 4;');
    await expect(emitGeneratedApplicationMigrations(options)).rejects.toThrow('cross-phase history keys');
  });
  it('composes immutable application/framework SQL and an advisory-locked generated job', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-native-migrations-'));
    const migrations = join(root, 'drizzle');
    await mkdir(migrations);
    await writeFile(join(migrations, '0001_cards.sql'), 'CREATE TABLE cards (id text PRIMARY KEY, organization_id text NOT NULL, revision text NOT NULL);\n');
    const graph = nativeGraph('./drizzle');
    const [artifact] = await emitGeneratedApplicationMigrations({ graph, entrypoint: join(root, 'app.ts'), outDir: join(root, 'out') });
    if (!artifact?.container) throw new Error('Expected Kubernetes migration distribution.');
    expect(artifact.digest).toMatch(/^sha256:/);
    const source = await readFile(artifact?.sourcePath ?? '', 'utf8');
    expect(artifact?.databaseProviderId).toBe('provider.transactional-database');
    expect(artifact?.sqlDigest).toBe(`sha256:${createHash('sha256').update(source).digest('hex')}`);
    const manifest = JSON.parse(await readFile(artifact?.manifestPath ?? '', 'utf8'));
    expect(manifest.spec).toMatchObject({ databaseProviderId: artifact?.databaseProviderId, sqlDigest: artifact?.sqlDigest });
    expect(source).toContain('pg_advisory_lock');
    expect(source).toContain('archimancy_migration_history');
    expect(source).toContain("migration_kind = 'application'");
    expect(source).toContain("migration_key = '0001_cards.sql'");
    expect(source).toContain('RAISE EXCEPTION USING MESSAGE');
    expect(source).not.toContain('\\quit 3');
    expect(source).toContain('archimancy framework migration already applied');
    expect(source).toContain('CREATE TABLE cards');
    expect(source).toContain('CREATE TABLE IF NOT EXISTS archimancy_authority_revisions');
    expect(source).toContain('revision bigint NOT NULL DEFAULT 0');
    expect(source).toContain('CREATE TABLE IF NOT EXISTS archimancy_authority_records');
    expect(source).toContain('CREATE TABLE IF NOT EXISTS archimancy_model_change_commit_frontier');
    expect(source).toContain('CREATE TABLE IF NOT EXISTS archimancy_model_changes');
    expect(source).toContain('CREATE TABLE IF NOT EXISTS archimancy_operational_observations');
    expect(source).toContain('ALTER TABLE IF EXISTS archimancy_command_admissions ADD COLUMN IF NOT EXISTS intent_key text');
    expect(source).toContain('ALTER TABLE IF EXISTS archimancy_command_admissions ADD COLUMN IF NOT EXISTS idempotency_key text');
    expect(source).toContain('CREATE INDEX IF NOT EXISTS archimancy_command_admissions_reconciliation_identity');
    // Admissions are partitioned by day: a unique index must include the partition key, so the
    // intent key is held unique by the admission lock and this index only finds it.
    expect(source).toContain('CREATE INDEX IF NOT EXISTS archimancy_command_admissions_intent_key');
    expect(source).toMatch(/CREATE TABLE IF NOT EXISTS archimancy_command_admissions \([^;]*\) PARTITION BY RANGE \(admitted_at\)/u);
    expect(source).toContain('CREATE INDEX IF NOT EXISTS archimancy_command_admissions_legacy_intent_null');
    expect(source).toContain('CREATE INDEX IF NOT EXISTS archimancy_command_inbox_intent_lookup');
    expect(source).toContain('ALTER TABLE archimancy_model_changes ADD COLUMN IF NOT EXISTS commit_position bigint');
    // Writers append unpositioned changes; the positioner numbers them once they commit.
    expect(source).toContain('ALTER TABLE archimancy_model_changes ALTER COLUMN commit_position DROP NOT NULL');
    expect(source).toContain('CREATE OR REPLACE FUNCTION %I.archimancy_position_model_changes() RETURNS bigint');
    expect(source).not.toContain('ALTER COLUMN commit_position SET NOT NULL');
    expect(source).toContain('CREATE UNIQUE INDEX IF NOT EXISTS archimancy_model_changes_commit_position');
    expect(source).toContain('CREATE INDEX IF NOT EXISTS archimancy_model_changes_pending_sequence');
    expect(source).toContain('CREATE TABLE IF NOT EXISTS archimancy_public_stream_retention_floors');
    expect(source).toContain('ALTER TABLE "cards" FORCE ROW LEVEL SECURITY');
    expect(source).toContain('"organization_id"::text = current_setting(\'\'archimancy.context.organizationId\'\', true)');
    expect(source).toContain('compatible_count FROM pg_policies');
    expect(source).toContain('archimancy RLS policy conflict for "cards": expected one exact scoped policy');
    expect(source).not.toContain('DROP POLICY IF EXISTS "archimancy_cards_organizationId"');
    expect(artifact?.container).toMatchObject({
      image: expect.stringMatching(/^archimancy\/catalog-migration-catalog-catalog-migration-[0-9a-f]{12}:sha-[0-9a-f]{64}$/),
      baseImage: 'postgres:17-alpine@sha256:526f86d93c6ea08fd3f1fe5605650cacc781b2c6013169a0ad8f42c7d3d84f32',
      entrypoint: '/migrations/migration.sql',
      command: ['sh', '-c', expect.stringContaining('database did not become ready within 600 seconds')],
    });
    expect(artifact?.name).toMatch(/^catalog-catalog-migration-[0-9a-f]{12}$/);
    expect(artifact?.name).not.toContain(artifact?.digest.slice('sha256:'.length, 'sha256:'.length + 12));
    await expect(readFile(artifact?.container.dockerfilePath ?? '', 'utf8')).resolves.toContain(
      `COPY --chown=1000:1000 ${artifact?.name}.sql /migrations/migration.sql`,
    );
    expect(artifact?.resources.map((resource) => resource.kind)).toEqual(['Job']);
    expect(artifact?.resources[0]).toMatchObject({ spec: { template: { spec: {
      automountServiceAccountToken: false,
      terminationGracePeriodSeconds: 30,
      containers: [{
        image: artifact?.container.image,
        env: expect.arrayContaining([{ name: 'DATABASE_URL', valueFrom: { secretKeyRef: { name: 'catalog-app', key: 'uri' } } }]),
        resources: { requests: { cpu: '100m', memory: '128Mi' }, limits: { cpu: '1', memory: '512Mi' } },
      }],
    } } } });
    expect(artifact?.resources[0]?.spec).not.toHaveProperty('ttlSecondsAfterFinished');
    expect(JSON.stringify(artifact?.resources)).not.toContain('configMap');
  });

  it('names the current database binding API when a native model has no committed migration', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-missing-migration-'));
    try {
      const graph = nativeGraph('./unused.sql');
      const model = graph.nodes[0];
      if (model?.kind !== 'model' || model.native?.kind !== 'drizzle-table') throw new Error('Missing native model fixture');
      const { migrations: _migrations, ...artifact } = model.native.artifact;
      const unmigrated: ApplicationModelNode = { ...model, native: { ...model.native, artifact } };
      await expect(emitGeneratedApplicationMigrations({ graph: { ...graph, nodes: [unmigrated] }, entrypoint: join(root, 'app.ts'), outDir: join(root, 'output') }))
        .rejects.toThrow('application.database.bind(name, { provider, schema, migrations })');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('rejects a migration authority spanning different database providers', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-ambiguous-migration-'));
    try {
      const graph = nativeGraph('./unused.sql');
      const model = graph.nodes[0];
      if (model?.kind !== 'model') throw new Error('Missing model fixture');
      const other: ApplicationModelNode = { ...model, id: 'model.other', name: 'Other', database: { interface: 'TransactionalDatabase', nodeId: 'provider.other' } };
      await expect(emitGeneratedApplicationMigrations({ graph: { ...graph, nodes: [model, other] }, entrypoint: join(root, 'app.ts'), outDir: join(root, 'output') }))
        .rejects.toThrow('exactly one database provider');
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('retains exact grouped model membership when one provider serves distinct logical authorities', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-migration-membership-'));
    try {
      await writeFile(join(root, 'migration.sql'), 'SELECT 1;\n');
      const graph = nativeGraph('./migration.sql');
      const model = graph.nodes[0];
      if (model?.kind !== 'model' || !model.runtime) throw new Error('Expected native model.');
      const peer: ApplicationModelNode = { ...model, id: 'model.peer', name: 'Peer', runtime: { ...model.runtime, tableName: 'peers' } };
      const separate: ApplicationModelNode = { ...model, id: 'model.separate', name: 'Separate', runtime: {
        ...model.runtime, tableName: 'separate_records', authorityName: 'separate-authority',
      } };
      const artifacts = await emitGeneratedApplicationMigrations({ graph: { ...graph, nodes: [separate, peer, model] },
        entrypoint: join(root, 'app.ts'), outDir: join(root, 'out') });
      expect(artifacts).toHaveLength(2);
      expect(new Set(artifacts.map(artifact => artifact.databaseProviderId)).size).toBe(1);
      expect(artifacts.map(artifact => artifact.databaseConsumerNodeIds).sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))))
        .toEqual([[model.id, peer.id].sort(), [separate.id]].sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))));
    } finally { await rm(root, { recursive: true, force: true }); }
  });

  it('fails closed when a declared immutable digest does not match', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-native-migrations-digest-'));
    await writeFile(join(root, 'migration.sql'), 'SELECT 1;\n');
    await expect(emitGeneratedApplicationMigrations({ graph: nativeGraph('./migration.sql', `sha256:${'0'.repeat(64)}`), entrypoint: join(root, 'app.ts'), outDir: join(root, 'out') })).rejects.toThrow('digest mismatch');
  });

  it('fails closed when a native relational app omits its migration authority', async () => {
    const graph = nativeGraph('./unused.sql');
    const model = graph.nodes[0];
    if (model?.kind !== 'model' || !model.native) throw new Error('Expected native model fixture.');
    const { migrations: _migrations, ...artifact } = model.native.artifact;
    const missing: ApplicationModelNode = { ...model, native: { ...model.native, artifact } };
    await expect(emitGeneratedApplicationMigrations({ graph: { ...graph, nodes: [missing] }, entrypoint: '/tmp/app.ts', outDir: '/tmp/out' })).rejects.toThrow('no committed migration artifact');
  });

  it('gives each physical database authority a distinct immutable migration Job', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-native-migrations-authority-'));
    await writeFile(join(root, 'migration.sql'), 'SELECT 1;\n');
    const original = nativeGraph('./migration.sql');
    const model = original.nodes[0];
    if (model?.kind !== 'model' || !model.runtime || model.runtime.connectionKind === 'provider') throw new Error('Expected Kubernetes native model fixture.');
    const moved: ApplicationModelNode = {
      ...model,
      runtime: {
        ...model.runtime,
        clusterName: 'catalog-models',
        secretName: 'catalog-models-app',
      },
    };
    const [before] = await emitGeneratedApplicationMigrations({
      graph: original,
      entrypoint: join(root, 'app.ts'),
      outDir: join(root, 'before'),
    });
    const [after] = await emitGeneratedApplicationMigrations({
      graph: { ...original, nodes: [moved] },
      entrypoint: join(root, 'app.ts'),
      outDir: join(root, 'after'),
    });
    expect(after?.digest).toBe(before?.digest);
    expect(after?.name).not.toBe(before?.name);
    expect(after?.resources[0]).toMatchObject({
      metadata: { name: after?.name },
      spec: { template: { spec: { containers: [{
        env: expect.arrayContaining([
          { name: 'DATABASE_URL', valueFrom: { secretKeyRef: { name: 'catalog-models-app', key: 'uri' } } },
        ]),
      }] } } },
    });
  });

  it('emits a framework-only migration Job for Kubernetes schedules and sagas without Drizzle models', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-framework-only-migration-'));
    try {
      // typecast: minimal fixture graph covering only schedule, saga, and CNPG provider fields read by migration lowering.
      const graph = {
        schemaVersion: 'archimancy.applicationGraph/v1alpha1',
        metadata: { name: 'saga-proof', namespace: 'saga-ns' },
        nodes: [
          {
            id: 'provider.db.saga',
            kind: 'provider',
            interface: 'TransactionalDatabase',
            implementation: 'cnpg',
            config: {
              transactionalDatabase: {
                clusterName: 'saga-state',
                database: 'saga',
                namespace: 'saga-ns',
              },
            },
          },
          {
            id: 'schedule.fixed',
            kind: 'schedule',
            definition: {
              id: 'proof.fixed-schedule.v1',
              configuration: 'fixed',
              cron: '* * * * *',
              timezone: 'UTC',
              overlap: 'skip',
              misfires: 'skip',
              maximumLatenessSeconds: 60,
              retry: { maxAttempts: 1, maximumAgeSeconds: 60 },
              requirements: { configuration: 'fixed', cardinality: 'bounded', precision: 'minute' },
            },
            scheduler: { interface: 'Scheduler', nodeId: 'provider.scheduler' },
            state: { interface: 'TransactionalDatabase', nodeId: 'provider.db.saga' },
          },
          {
            id: 'saga.proof',
            kind: 'saga',
            contract: { name: 'proof.saga.v1', version: '1', input: { type: 'json' }, output: { type: 'json' } },
            workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.workflow' },
            database: { interface: 'TransactionalDatabase', nodeId: 'provider.db.saga' },
            retentionSeconds: 3600,
            handlerSource: 'async () => ({})',
            steps: [],
            deadlineSeconds: 120,
            recoveryDeadlineSeconds: 600,
            cancellation: 'recoverThenCompensate',
            atomicity: 'compensatingNoIsolation',
            maturity: 'beta',
          },
        ],
        edges: [],
        // typecast: minimal fixture graph satisfies ApplicationGraph fields read by migration lowering.
      } as unknown as ApplicationGraph;

      const localArtifacts = await emitGeneratedApplicationMigrations({
        graph,
        entrypoint: join(root, 'app.ts'),
        outDir: join(root, 'local'),
        executionTarget: 'local',
      });
      expect(localArtifacts).toEqual([]);

      const [artifact] = await emitGeneratedApplicationMigrations({
        graph,
        entrypoint: join(root, 'app.ts'),
        outDir: join(root, 'k8s'),
        executionTarget: 'kubernetes',
      });
      if (!artifact) throw new Error('Expected framework-only migration artifact.');
      expect(artifact.databaseProviderId).toBe('provider.db.saga');
      expect(artifact.databaseConsumerNodeIds).toEqual(['saga.proof', 'schedule.fixed']);
      const sql = await readFile(artifact.sourcePath, 'utf8');
      expect(sql).toContain('archimancy_schedule_instances');
      expect(sql).toContain('archimancy_schedule_occurrences');
      expect(sql).toContain('archimancy_saga_runs');
      expect(artifact?.resources[0]).toMatchObject({
        kind: 'Job',
        metadata: { name: artifact?.name, namespace: 'saga-ns' },
        spec: { template: { spec: { containers: [{
          env: expect.arrayContaining([
            { name: 'DATABASE_URL', valueFrom: { secretKeyRef: { name: 'saga-state-app', key: 'uri' } } },
          ]),
        }] } } },
      });

      const scheduleDeployment = {
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        metadata: { name: 'saga-proof-schedule-control', namespace: 'saga-ns' },
        spec: { template: { spec: { containers: [{ name: 'worker', image: 'worker:latest' }] } } },
      };
      // typecast: GeneratedApplicationMigrationResource and minimal Deployment fixture satisfy TypeKroCompositionResource structurally at runtime.
      const migrationResources = artifact.resources as unknown as Parameters<typeof applicationMigrationPrerequisites>[0]['migrations'][number]['resources'];
      // typecast: minimal Deployment fixture satisfies TypeKroCompositionResource structurally at runtime.
      const deploymentResource = scheduleDeployment as unknown as Parameters<typeof applicationMigrationPrerequisites>[0]['resources'][number];
      const prerequisites = applicationMigrationPrerequisites({
        graph,
        migrations: [{ name: artifact.name, databaseConsumerNodeIds: artifact.databaseConsumerNodeIds, resources: migrationResources }],
        workloads: [{ name: 'saga-proof-schedule-control', databaseConsumerNodeIds: ['schedule.fixed'], resources: [deploymentResource] }],
        resources: [...migrationResources, deploymentResource],
      });
      expect([...prerequisites.values()]).toEqual([[artifact.name]]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
