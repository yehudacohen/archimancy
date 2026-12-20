// G22 (design 8.1): an embedded store applies the compiler's ordered migration
// steps forward-only, one transaction per step, and records each with its digest.
import { join } from 'node:path';
import { localApplicationMigrationSteps } from '@archimancy/compiler/local-framework-schema';
import { PGlite } from '@electric-sql/pglite';
import { afterEach, describe, expect, test } from 'vitest';
import { openPgliteSatelliteStore, pgliteSatelliteSeed, type SatelliteMigration } from '../src/pglite-store.js';
import type { SatelliteRelationalStore } from '../src/store.js';
import { closeAll, dataDirectory } from './support.js';

/** Each test opens embedded PGlite stores, which start slowly on a loaded machine. */
const pgliteTimeout = { timeout: 30_000 };

const open: SatelliteRelationalStore[] = [];
afterEach(async () => {
  for (const store of open.splice(0)) await store.close();
  await closeAll();
});

async function openStore(dataDirectory: string, migrations: readonly SatelliteMigration[]) {
  const store = await openPgliteSatelliteStore({ dataDirectory, migrations });
  open.push(store);
  return store;
}

async function history(store: SatelliteRelationalStore) {
  return (await store.sql.unsafe('SELECT position, kind, key FROM archimancy_satellite_migrations ORDER BY position', []))
    .map(row => `${row.position} ${row.kind} ${row.key}`);
}

const create = { key: '0000_things', sql: 'CREATE TYPE "state" AS ENUM (\'open\');\n--> statement-breakpoint\nCREATE TABLE "things" ("id" text PRIMARY KEY, "state" "state" NOT NULL);' };
const extend = { key: '0001_closed', sql: 'ALTER TYPE "state" ADD VALUE \'closed\';\n--> statement-breakpoint\nALTER TABLE "things" ALTER COLUMN "state" SET DEFAULT \'closed\';' };

describe('ordered migration steps on the embedded store', pgliteTimeout, () => {
  test('applies the steps in order, each enum preparation committed before the statements that use it', async () => {
    const directory = await dataDirectory();
    const steps = localApplicationMigrationSteps([create, extend]);
    const frameworkStep = steps.find(step => step.kind === 'framework');
    const store = await openStore(directory, steps);
    expect(await history(store)).toEqual([
      '0 application 0000_things',
      '1 application-preparation ["0001_closed",0]',
      '2 application 0001_closed',
      `3 framework ${frameworkStep?.key}`,
    ]);
    await store.sql.unsafe("INSERT INTO things (id) VALUES ('t-1')", []);
    expect(await store.sql.unsafe('SELECT state::text AS state FROM things', [])).toEqual([{ state: 'closed' }]);
  });

  test('resumes after a failure between steps without rerunning the steps already applied', async () => {
    const directory = await dataDirectory();
    const audited = { key: '0001_closed', sql: `${extend.sql}\n--> statement-breakpoint\nCREATE TABLE "audit" ("id" text);` };
    const steps = localApplicationMigrationSteps([create, audited]);
    // Something outside the release holds the name the second source's last statement needs.
    const outside = new PGlite({ dataDir: join(directory, 'pglite') });
    await outside.exec('CREATE TABLE audit (id text)');
    await outside.close();
    await expect(openPgliteSatelliteStore({ dataDirectory: join(directory, 'pglite'), migrations: steps })).rejects.toThrow('audit');
    const between = new PGlite({ dataDir: join(directory, 'pglite') });
    expect((await between.query<{ key: string }>('SELECT key FROM archimancy_satellite_migrations ORDER BY position')).rows.map(row => row.key))
      .toEqual(['0000_things', '["0001_closed",0]']);
    await between.exec('DROP TABLE audit');
    await between.close();
    // The same steps resume at the failed one; CREATE TYPE and ALTER TYPE never run twice.
    const store = await openStore(join(directory, 'pglite'), steps);
    const frameworkStep = steps.find(step => step.kind === 'framework');
    expect(await history(store)).toEqual([
      '0 application 0000_things',
      '1 application-preparation ["0001_closed",0]',
      '2 application 0001_closed',
      `3 framework ${frameworkStep?.key}`,
    ]);
  });

  test('refuses an applied step whose digest changed, and one the release no longer knows', async () => {
    const directory = await dataDirectory();
    await (await openStore(directory, localApplicationMigrationSteps([create, extend]))).close();
    const edited = { ...create, sql: `${create.sql}\n-- edited` };
    await expect(openPgliteSatelliteStore({ dataDirectory: directory, migrations: localApplicationMigrationSteps([edited, extend]) }))
      .rejects.toThrow('SATELLITE_MIGRATION_HISTORY_CHANGED');
    await expect(openPgliteSatelliteStore({ dataDirectory: directory, migrations: localApplicationMigrationSteps([create]) }))
      .rejects.toThrow('SATELLITE_MIGRATION_HISTORY_UNKNOWN');
  });

  test('re-applies a newer framework schema after new application steps, and refuses to go back to an older one', async () => {
    const directory = await dataDirectory();
    const framework = (digest: string, sql: string): SatelliteMigration => ({ kind: 'framework', key: 'framework', digest, sql });
    const application = localApplicationMigrationSteps([create]).filter(step => step.kind !== 'framework');
    await (await openStore(directory, [...application, framework('sha256:v1', 'CREATE TABLE IF NOT EXISTS framework_v1 (id int)')])).close();
    const store = await openStore(directory, [
      ...localApplicationMigrationSteps([create, extend]).filter(step => step.kind !== 'framework'),
      framework('sha256:v2', 'CREATE TABLE IF NOT EXISTS framework_v1 (id int); CREATE TABLE IF NOT EXISTS framework_v2 (id int)'),
    ]);
    expect(await history(store)).toEqual([
      '0 application 0000_things',
      '1 framework framework',
      '2 application-preparation ["0001_closed",0]',
      '3 application 0001_closed',
      '4 framework framework',
    ]);
    await store.close();
    await expect(openPgliteSatelliteStore({ dataDirectory: directory, migrations: [
      ...localApplicationMigrationSteps([create, extend]).filter(step => step.kind !== 'framework'),
      framework('sha256:v1', 'CREATE TABLE IF NOT EXISTS framework_v1 (id int)'),
    ] })).rejects.toThrow('SATELLITE_MIGRATION_HISTORY_UNKNOWN');
  });
});

describe('a store seeded at build time', pgliteTimeout, () => {
  // The seed's migration records a value only that run could produce, so a store that reran it would differ.
  const marked = { key: '0000_marked', sql: 'CREATE TABLE "marker" ("id" text PRIMARY KEY);\n--> statement-breakpoint\nINSERT INTO "marker" SELECT md5(random()::text);' };

  test('starts a new data directory from the seed without rerunning its migrations, and ignores the seed once a database exists', async () => {
    const steps = localApplicationMigrationSteps([marked]);
    const seed = await pgliteSatelliteSeed({ migrations: steps });
    const directory = join(await dataDirectory(), 'pglite');
    const store = await openStore(directory, steps);
    const [first] = await store.sql.unsafe('SELECT id FROM marker', []);
    const frameworkStep = steps.find(step => step.kind === 'framework');
    expect(await history(store)).toEqual(['0 application 0000_marked', `1 framework ${frameworkStep?.key}`]);
    await store.sql.unsafe("INSERT INTO marker (id) VALUES ('install')", []);
    await store.close();

    const reopened = await openPgliteSatelliteStore({ dataDirectory: directory, migrations: steps, seed });
    open.push(reopened);
    expect((await reopened.sql.unsafe('SELECT id FROM marker ORDER BY id', [])).map(row => row.id)).toContain('install');

    const fresh = await openPgliteSatelliteStore({ dataDirectory: join(await dataDirectory(), 'pglite'), migrations: steps, seed });
    open.push(fresh);
    const seeded = await fresh.sql.unsafe('SELECT id FROM marker', []);
    expect(seeded).toHaveLength(1);
    expect(seeded[0]?.id).toEqual(expect.any(String));
    expect(seeded[0]?.id).not.toBe(first?.id);
    const again = await openPgliteSatelliteStore({ dataDirectory: join(await dataDirectory(), 'pglite'), migrations: steps, seed });
    open.push(again);
    expect(await again.sql.unsafe('SELECT id FROM marker', [])).toEqual(seeded);
  });

  test('sizes Postgres for one process, and takes settings over those defaults', async () => {
    const store = await openPgliteSatelliteStore({ migrations: localApplicationMigrationSteps([]), settings: { shared_buffers: '24MB' } });
    open.push(store);
    expect(await store.sql.unsafe("SELECT current_setting('shared_buffers') AS shared, current_setting('max_connections') AS connections", []))
      .toEqual([{ shared: '24MB', connections: '5' }]);
  });
});
