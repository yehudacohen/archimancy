// Opt-in qualification on a container-owned, newly created PostgreSQL. It never selects an ambient database.
import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import postgres from 'postgres';
import { describe, expect, it } from 'vitest';
import {
  applicationPostgresRetainedMigrationDatabaseSessionForTest,
  issueApplicationPostgresRetainedMigrationRuntimeForTest,
  reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest,
} from '../src/postgres-retained-migration-executor.js';
import { executeApplicationPostgresRetainedMigrationPsql } from '../src/postgres-retained-migration-psql.js';
import { issueRealV6NeutralSource } from './fixtures/retained-v6-real-issued-source.js';

describe.runIf(process.env.ARCHIMANCY_LOCAL_POSTGRES_TEST === '1')('ordered supplemental migration on a cluster database', () => {
  it('converges on a fresh database, refuses one that already holds rows, appends a later release, and moves its framework forward', async () => {
    const name = `archimancy-ordered-migration-${randomUUID()}`;
    const password = randomBytes(18).toString('hex');
    const docker = (args: string[]) => execFileSync('docker', args, { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
    const root = await mkdtemp(join(tmpdir(), 'archimancy-ordered-migration-'));
    const clients: ReturnType<typeof postgres>[] = [];
    try {
      docker(['run', '-d', '--name', name, '-p', '127.0.0.1::5432', '-e', `POSTGRES_PASSWORD=${password}`,
        '-e', 'POSTGRES_USER=archimancy', '-e', 'POSTGRES_DB=fresh', 'postgres:17-alpine']);
      const port = Number(docker(['inspect', '--format', '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}', name]));
      const url = (database: string) => `postgres://archimancy:${password}@127.0.0.1:${port}/${database}?sslmode=disable`;
      const owner = postgres(url('fresh'), { max: 1, onnotice: () => {} });
      clients.push(owner);
      for (const deadline = Date.now() + 60_000; ;) {
        try { await owner.unsafe('SELECT 1'); break; }
        catch (error) { if (Date.now() >= deadline) throw error; await new Promise(resolve => setTimeout(resolve, 250)); }
      }
      await owner.unsafe('CREATE DATABASE retained');
      const retained = postgres(url('retained'), { max: 1, onnotice: () => {} });
      clients.push(retained);
      await retained.unsafe('CREATE TABLE earlier_records (id text PRIMARY KEY)');
      await retained.unsafe("INSERT INTO earlier_records VALUES ('kept')");

      const issued = await issueRealV6NeutralSource(root);
      try {
        const runtimeFor = (database: string) => issueApplicationPostgresRetainedMigrationRuntimeForTest({
          readSelectedConnection: async () => ({ uid: `secret-${database}`, resourceVersion: '1', value: url(database) }),
          assertConnectionBindingCurrent: async () => {},
          openDatabase: applicationPostgresRetainedMigrationDatabaseSessionForTest,
          executePsql: executeApplicationPostgresRetainedMigrationPsql,
        });
        const converge = (database: string) => reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest({
          artifact: issued.artifact, lease: issued.lease, runtime: runtimeFor(database), complete: true,
        });

        await expect(converge('fresh')).resolves.toMatchObject({ ready: true });
        // The completed ledger is accepted again without any further effect.
        await expect(converge('fresh')).resolves.toMatchObject({ ready: true, executed: 'none' });
        expect(await owner.unsafe("SELECT to_regclass('public.records')::text AS table")).toEqual([{ table: 'records' }]);

        await expect(converge('retained')).rejects.toThrow('POSTGRES_ORDERED_MIGRATION_RETAINED_DATA_UNQUALIFIED');
        // Refused before any effect: no ledger was created beside the retained row.
        expect(await retained.unsafe("SELECT to_regclass('drizzle.__drizzle_migrations')::text AS ledger")).toEqual([{ ledger: null }]);
        expect(await retained.unsafe('SELECT id FROM earlier_records')).toEqual([{ id: 'kept' }]);

        // A later release appends a journal entry, which sorts before the applied
        // zzzz supplemental, and a new tail supplemental declared after it. The
        // adopted database applies only those two sources, then advances its adoption.
        const laterRoot = await mkdtemp(join(tmpdir(), 'archimancy-ordered-migration-later-'));
        const laterFiles = {
          '0003_appended.sql': "CREATE TABLE appended_records (id text PRIMARY KEY);\nINSERT INTO v6_sequence_probe VALUES ('appended');\n",
          'zzzzz_appended_tail.sql': "DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM v6_sequence_probe WHERE step='appended') THEN RAISE EXCEPTION 'missing appended journal entry'; END IF; END $$; INSERT INTO v6_sequence_probe VALUES ('appended-tail');\n",
        };
        const later = await issueRealV6NeutralSource(laterRoot, { journalTags: ['0003_appended'], files: laterFiles });
        try {
          expect(later.artifact.spec.postgresMigration?.sources.map(source => source.key)).toEqual(['0000_base.sql',
            '0001_a_parent.sql', '0001_b_parent_check.sql', '0002_after.sql', '0003_appended.sql', 'zzzz_tail.sql', 'zzzzz_appended_tail.sql']);
          const convergeLater = (database: string) => reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest({
            artifact: later.artifact, lease: later.lease, runtime: runtimeFor(database), complete: true,
          });
          await expect(convergeLater('fresh')).resolves.toMatchObject({ ready: true, executed: 'record-exact-adoption' });
          await expect(convergeLater('fresh')).resolves.toMatchObject({ ready: true, executed: 'none' });
          expect((await owner.unsafe('SELECT step FROM v6_sequence_probe ORDER BY step')).map(row => row.step)).toEqual([
            'appended', 'appended-tail', 'drizzle-second', 'supplement-a', 'supplement-b', 'tail']);
          expect(await owner.unsafe('SELECT count(*)::int AS entries FROM drizzle.__drizzle_migrations')).toEqual([{ entries: 3 }]);
          expect(await owner.unsafe('SELECT source_count, descriptor_digest FROM archimancy_migration_adoptions')).toEqual([{
            source_count: 3, descriptor_digest: later.artifact.spec.postgresMigration?.sourceHistory?.descriptorDigest }]);
          // The earlier release no longer matches the advanced history.
          await expect(converge('fresh')).rejects.toThrow();

          // A third release adds a scoped model, which changes the framework SQL.
          // The adopted database applies the new entry, then moves the framework
          // forward and records the digest it moved from.
          const scopedRoot = await mkdtemp(join(tmpdir(), 'archimancy-ordered-migration-scoped-'));
          const scoped = await issueRealV6NeutralSource(scopedRoot, {
            journalTags: ['0003_appended', '0004_notes'], scopedNotes: true,
            files: { ...laterFiles, '0004_notes.sql': 'CREATE TABLE notes (id text PRIMARY KEY, scope text NOT NULL);\n' },
          });
          try {
            const earlierFramework = later.artifact.spec.postgresMigration?.frameworkDigest;
            const nextFramework = scoped.artifact.spec.postgresMigration?.frameworkDigest;
            expect(nextFramework).not.toBe(earlierFramework);
            const convergeScoped = () => reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest({
              artifact: scoped.artifact, lease: scoped.lease, runtime: runtimeFor('fresh'), complete: true,
            });
            await expect(convergeScoped()).resolves.toMatchObject({ ready: true, executed: 'apply-archimancy-framework' });
            await expect(convergeScoped()).resolves.toMatchObject({ ready: true, executed: 'none' });
            expect(await owner.unsafe("SELECT digest, source_digest FROM archimancy_migration_history WHERE migration_kind = 'framework' ORDER BY applied_at"))
              .toEqual([{ digest: earlierFramework, source_digest: null }, { digest: nextFramework, source_digest: earlierFramework }]);
            expect(await owner.unsafe("SELECT relrowsecurity FROM pg_class WHERE relname = 'notes'")).toEqual([{ relrowsecurity: true }]);
            expect((await owner.unsafe('SELECT step FROM v6_sequence_probe ORDER BY step')).map(row => row.step)).toEqual([
              'appended', 'appended-tail', 'drizzle-second', 'supplement-a', 'supplement-b', 'tail']);
            // The previous release cannot run against the framework that moved past it.
            await expect(convergeLater('fresh')).rejects.toThrow();
          } finally {
            await scoped.lease.release();
            await rm(scopedRoot, { recursive: true, force: true });
          }
        } finally {
          await later.lease.release();
          await rm(laterRoot, { recursive: true, force: true });
        }
      } finally {
        await issued.lease.release();
      }
    } finally {
      await Promise.all(clients.map(client => client.end({ timeout: 2 }).catch(() => {})));
      try { docker(['rm', '-f', '-v', name]); } catch { /* best-effort container cleanup */ }
      await rm(root, { recursive: true, force: true });
    }
  }, 240_000);
});
