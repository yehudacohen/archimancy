import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { emitGeneratedApplicationMigrations } from '../src/application-migrations/index.js';
import { nativeMigrationGraph } from './fixtures/native-migration-graph.js';

const binaries = process.env.ARCHIMANCY_E2E_POSTGRES_BIN;

// Opt-in supplier regression; owns a temporary Unix-socket-only PostgreSQL
// cluster. It never connects to an existing database or reads credentials.
describe.skipIf(!binaries)('native migration transaction recovery on PostgreSQL', () => {
  let root: string;
  let socket: string;
  let started = false;
  const port = '55433';
  function pg(command: string, args: string[]) {
    if (!binaries) throw new Error('ARCHIMANCY_E2E_POSTGRES_BIN is required');
    return execFileSync(join(binaries, command), args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  }
  function sql(database: string, statement: string) {
    return pg('psql', ['-X', '-h', socket, '-p', port, '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1', '-At', '-c', statement]).trim();
  }
  function apply(database: string, file: string) {
    return pg('psql', ['-X', '-h', socket, '-p', port, '-U', 'postgres', '-d', database, '-v', 'ON_ERROR_STOP=1', '-f', file]);
  }
  beforeAll(() => {
    root = mkdtempSync(join(tmpdir(), 'archimancy-migration-pg-'));
    socket = join(root, 'socket');
    mkdirSync(socket, { mode: 0o700 });
    pg('initdb', ['-D', join(root, 'data'), '--username=postgres', '--auth=trust', '--no-locale', '--encoding=UTF8']);
    pg('pg_ctl', ['-D', join(root, 'data'), '-l', join(root, 'postgres.log'), '-o', `-k ${socket} -p ${port} -c listen_addresses=''`, '-w', 'start']);
    started = true;
  });
  afterAll(() => {
    if (started) pg('pg_ctl', ['-D', join(root, 'data'), '-m', 'fast', '-w', 'stop']);
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it('orders phases, rolls back failed after rows/history, retries once and denies applied phase drift', async () => {
    sql('postgres', 'CREATE DATABASE migration_ordered_phases');
    const beforeDirectory = join(root, 'ordered-before');
    mkdirSync(beforeDirectory);
    const beforeFile = join(beforeDirectory, '0000.sql');
    const beforeSql = `CREATE TABLE cards (id text PRIMARY KEY, organization_id text NOT NULL, revision text NOT NULL);
CREATE TABLE ordered_gate (allowed boolean NOT NULL);
INSERT INTO ordered_gate VALUES (false);`;
    writeFileSync(beforeFile, `${beforeSql}\nDO $$ BEGIN RAISE EXCEPTION 'before gate closed'; END $$;`);
    const afterFile = join(root, '0002_convert.sql');
    const afterSql = `INSERT INTO archimancy_command_inbox (scope,binding_id,model,target_key,idempotency_key,message_id,input)
VALUES ('ordered-scope','ordered-binding','Card','row','key','message','{}');
DO $$ BEGIN IF NOT (SELECT allowed FROM ordered_gate) THEN RAISE EXCEPTION 'after gate closed'; END IF; END $$;`;
    writeFileSync(afterFile, afterSql);
    const graph = nativeMigrationGraph('./ordered-before');
    const model = graph.nodes[0];
    if (model?.kind !== 'model' || !model.native?.artifact.migrations) throw new Error('Expected native model.');
    const phased = { ...model, native: { ...model.native, artifact: { ...model.native.artifact,
      migrations: { ...model.native.artifact.migrations, afterFramework: { path: './0002_convert.sql' } } } } };
    async function compile(nodes: typeof graph.nodes) {
      const [artifact] = await emitGeneratedApplicationMigrations({ graph: { ...graph, nodes },
        entrypoint: join(root, 'app.ts'), outDir: join(root, 'ordered-output') });
      if (!artifact) throw new Error('Expected migration.');
      return artifact.sourcePath;
    }
    const beforeFailure = await compile([phased]);
    expect(() => apply('migration_ordered_phases', beforeFailure)).toThrow('before gate closed');
    expect(sql('migration_ordered_phases', "SELECT to_regclass('archimancy_command_inbox') IS NULL")).toBe('t');
    expect(sql('migration_ordered_phases', "SELECT count(*) FROM archimancy_migration_history WHERE migration_kind='framework'")).toBe('0');
    writeFileSync(beforeFile, beforeSql);
    const afterFailure = await compile([phased]);
    expect(() => apply('migration_ordered_phases', afterFailure)).toThrow('after gate closed');
    expect(sql('migration_ordered_phases', "SELECT count(*) FROM archimancy_migration_history WHERE migration_kind='framework'")).toBe('1');
    expect(sql('migration_ordered_phases', "SELECT count(*) FROM archimancy_migration_history WHERE migration_key='0002_convert.sql'")).toBe('0');
    expect(sql('migration_ordered_phases', 'SELECT count(*) FROM archimancy_command_inbox')).toBe('0');
    sql('migration_ordered_phases', 'UPDATE ordered_gate SET allowed=true');
    apply('migration_ordered_phases', afterFailure);
    apply('migration_ordered_phases', afterFailure);
    expect(sql('migration_ordered_phases', 'SELECT count(*) FROM archimancy_command_inbox')).toBe('1');
    expect(sql('migration_ordered_phases', "SELECT count(*) FROM archimancy_migration_history WHERE migration_key='0002_convert.sql'")).toBe('1');
    writeFileSync(join(beforeDirectory, '0002_convert.sql'), afterSql);
    const moved = await compile([model]);
    expect(() => apply('migration_ordered_phases', moved)).toThrow('archimancy-migration conflict');
    expect(sql('migration_ordered_phases', 'SELECT count(*) FROM archimancy_command_inbox')).toBe('1');
  });

  it('commits enum preparation, resumes unchanged source, and rejects edited partial history', async () => {
    sql('postgres', 'CREATE DATABASE migration_recovery');
    const directory = join(root, 'migrations');
    mkdirSync(directory);
    writeFileSync(join(directory, '0001.sql'), `CREATE TYPE publication_state AS ENUM ('draft');
CREATE TABLE cards (id text PRIMARY KEY, organization_id text NOT NULL, revision text NOT NULL, state publication_state NOT NULL);
CREATE TABLE migration_gate (allowed boolean NOT NULL);
INSERT INTO migration_gate VALUES (false);`);
    const second = `ALTER TYPE publication_state ADD VALUE 'published';--> statement-breakpoint
DO $$ BEGIN IF NOT (SELECT allowed FROM migration_gate) THEN RAISE EXCEPTION 'test gate closed'; END IF; END $$;--> statement-breakpoint
INSERT INTO cards VALUES ('first', 'tenant-a', '1', 'published');`;
    const secondPath = join(directory, '0002.sql');
    writeFileSync(secondPath, second);
    const graph = nativeMigrationGraph('./migrations');
    async function compile() {
      const [artifact] = await emitGeneratedApplicationMigrations({ graph, entrypoint: join(root, 'app.ts'), outDir: join(root, 'out') });
      if (!artifact) throw new Error('Missing migration artifact');
      return artifact.sourcePath;
    }
    const generated = await compile();
    const original = join(root, 'original.sql');
    writeFileSync(original, readFileSync(generated));
    expect(() => apply('migration_recovery', original)).toThrow('test gate closed');
    expect(sql('migration_recovery', "SELECT count(*) FROM archimancy_migration_history WHERE migration_kind='application-preparation'")).toBe('1');
    expect(sql('migration_recovery', "SELECT count(*) FROM archimancy_migration_history WHERE migration_kind='application' AND migration_key='0002.sql'")).toBe('0');
    expect(sql('migration_recovery', 'SELECT count(*) FROM cards')).toBe('0');
    writeFileSync(secondPath, second + '\n-- edited after preparation\n');
    expect(() => apply('migration_recovery', generated)).toThrow('test gate closed');
    const edited = await compile();
    expect(() => apply('migration_recovery', edited)).toThrow('archimancy-migration conflict');
    writeFileSync(secondPath, second);
    sql('migration_recovery', 'UPDATE migration_gate SET allowed=true');
    apply('migration_recovery', original);
    apply('migration_recovery', original);
    expect(sql('migration_recovery', "SELECT count(*) FROM cards WHERE state='published'")).toBe('1');
    expect(sql('migration_recovery', "SELECT count(*) FROM archimancy_migration_history WHERE migration_kind='application-preparation'")).toBe('1');
    expect(sql('migration_recovery', "SELECT count(*) FROM archimancy_migration_history WHERE migration_kind='application'")).toBe('2');
    expect(readFileSync(secondPath, 'utf8')).toBe(second);
  });

  it('preserves one compatible application-owned scoped policy and rejects an extra policy', async () => {
    const directory = join(root, 'scoped-policy');
    mkdirSync(directory);
    const migration = join(directory, '0000.sql');
    const applicationPolicy = `CREATE TABLE cards (id text PRIMARY KEY, organization_id text NOT NULL, revision text NOT NULL);
ALTER TABLE cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE cards FORCE ROW LEVEL SECURITY;
CREATE POLICY cards_organization ON cards USING (organization_id = nullif(current_setting('archimancy.context.organizationId', true), '')) WITH CHECK (organization_id = nullif(current_setting('archimancy.context.organizationId', true), ''));`;
    writeFileSync(migration, applicationPolicy);
    const [artifact] = await emitGeneratedApplicationMigrations({
      graph: nativeMigrationGraph('./scoped-policy'),
      entrypoint: join(root, 'app.ts'),
      outDir: join(root, 'scoped-policy-output'),
    });
    if (!artifact) throw new Error('Missing scoped-policy migration.');
    sql('postgres', 'CREATE DATABASE migration_scoped_policy');
    apply('migration_scoped_policy', artifact.sourcePath);
    expect(sql('migration_scoped_policy', "SELECT count(*) FROM pg_policies WHERE tablename='cards'")).toBe('4');
    expect(sql('migration_scoped_policy', "SELECT policyname FROM pg_policies WHERE tablename='cards' AND cmd='ALL'")).toBe('cards_organization');
    apply('migration_scoped_policy', artifact.sourcePath);

    sql('postgres', 'CREATE DATABASE migration_conflicting_policy');
    writeFileSync(migration, `${applicationPolicy}\nCREATE POLICY cards_extra ON cards USING (true) WITH CHECK (true);`);
    const [conflicting] = await emitGeneratedApplicationMigrations({
      graph: nativeMigrationGraph('./scoped-policy'),
      entrypoint: join(root, 'app.ts'),
      outDir: join(root, 'conflicting-policy-output'),
    });
    if (!conflicting) throw new Error('Missing conflicting-policy migration.');
    expect(() => apply('migration_conflicting_policy', conflicting.sourcePath)).toThrow('archimancy RLS policy conflict');
    expect(sql('migration_conflicting_policy', "SELECT count(*) FROM archimancy_migration_history WHERE migration_kind='framework'")).toBe('0');
  });

  it('admits declared Drizzle policies and rejects changed predicates on fresh PostgreSQL', async () => {
    const directory = join(root, 'declared-policies');
    mkdirSync(directory);
    const migration = join(directory, '0000.sql');
    const base = `CREATE TABLE cards (id text PRIMARY KEY, organization_id text NOT NULL, revision text NOT NULL, visibility text NOT NULL);
ALTER TABLE cards ENABLE ROW LEVEL SECURITY;
ALTER TABLE cards FORCE ROW LEVEL SECURITY;
CREATE POLICY cards_organization ON cards USING (organization_id = nullif(current_setting('archimancy.context.organizationId', true), '')) WITH CHECK (organization_id = nullif(current_setting('archimancy.context.organizationId', true), ''));
CREATE POLICY cards_shared_lock ON cards FOR UPDATE USING (visibility = 'public') WITH CHECK (false);`;
    const readPolicy = `CREATE POLICY cards_shared_read ON cards FOR SELECT USING (visibility = 'public');`;
    const graph = nativeMigrationGraph('./declared-policies');
    const model = graph.nodes[0];
    if (model?.kind !== 'model' || !model.runtime?.nativeRelational?.access) throw new Error('Missing scoped model fixture.');
    const access = model.runtime.nativeRelational.access;
    const declared = { ...model, runtime: { ...model.runtime, nativeRelational: {
      ...model.runtime.nativeRelational, access: { ...access, policies: [
        { name: 'cards_shared_read', for: 'select' as const, using: '"cards"."visibility" = \'public\'' },
        { name: 'cards_shared_lock', for: 'update' as const, using: '"cards"."visibility" = \'public\'', withCheck: 'false' },
      ] },
    } } };
    const declaredGraph = { ...graph, nodes: [declared] };
    writeFileSync(migration, `${base}\n${readPolicy}\n`);
    const [artifact] = await emitGeneratedApplicationMigrations({
      graph: declaredGraph, entrypoint: join(root, 'app.ts'), outDir: join(root, 'declared-output'),
    });
    if (!artifact) throw new Error('Missing declared-policy migration.');
    sql('postgres', 'CREATE DATABASE migration_declared_policy');
    apply('migration_declared_policy', artifact.sourcePath);
    apply('migration_declared_policy', artifact.sourcePath);
    expect(sql('migration_declared_policy', "SELECT count(*) FROM pg_policies WHERE tablename='cards'")).toBe('6');
    expect(sql('migration_declared_policy', "SELECT count(*) FROM pg_policies WHERE policyname LIKE 'archimancy_expected_%'")).toBe('0');

    writeFileSync(migration, `${base}\nCREATE POLICY cards_shared_read ON cards FOR SELECT USING (true);\n`);
    const [broadened] = await emitGeneratedApplicationMigrations({
      graph: declaredGraph, entrypoint: join(root, 'app.ts'), outDir: join(root, 'broadened-output'),
    });
    if (!broadened) throw new Error('Missing broadened-policy migration.');
    sql('postgres', 'CREATE DATABASE migration_broadened_policy');
    expect(() => apply('migration_broadened_policy', broadened.sourcePath)).toThrow('declared pgPolicy cards_shared_read does not match');
    expect(sql('migration_broadened_policy', "SELECT count(*) FROM archimancy_migration_history WHERE migration_kind='framework'")).toBe('0');

    writeFileSync(migration, `${base}\n`);
    const [missing] = await emitGeneratedApplicationMigrations({
      graph: declaredGraph, entrypoint: join(root, 'app.ts'), outDir: join(root, 'missing-output'),
    });
    if (!missing) throw new Error('Missing absent-policy migration.');
    sql('postgres', 'CREATE DATABASE migration_missing_policy');
    expect(() => apply('migration_missing_policy', missing.sourcePath)).toThrow('declared pgPolicy cards_shared_read does not match');
    expect(sql('migration_missing_policy', "SELECT count(*) FROM archimancy_migration_history WHERE migration_kind='framework'")).toBe('0');
  });
});
