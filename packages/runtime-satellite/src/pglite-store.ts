import { existsSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type { ApplicationPostgresSql } from '@archimancy/archimancy/postgres-runtime-contract';
import { PGlite } from '@electric-sql/pglite';
import { createPgliteApplicationSql, pgliteApplicationParsers } from './pglite-sql.js';
import { relationalSatelliteOutbox, type SatelliteRelationalStore } from './store.js';

/**
 * One ordered migration step, as the compiler lists them
 * (`localApplicationMigrationSteps`): the application's committed sources
 * (each enum preparation in its own step), then the framework schema. Each
 * step runs in one transaction with its history row.
 */
export interface SatelliteMigration {
  /** Application steps are fixed once applied; the framework step re-applies when its digest changes. */
  readonly kind: 'application-preparation' | 'application' | 'framework';
  readonly key: string;
  readonly digest: string;
  readonly sql: string;
}

export interface PgliteSatelliteStoreOptions {
  /** Persisted data directory. Omit for an in-memory store (tests and `archimancy dev`). */
  readonly dataDirectory?: string;
  readonly migrations: readonly SatelliteMigration[];
  /**
   * PGlite's own files, for a compiled binary that embeds them (the generated
   * satellite entry). Omitted, PGlite loads them from its package directory.
   */
  readonly assets?: SatellitePgliteAssets;
  /**
   * A data directory prepared at build time with this release's migrations
   * (`pgliteSatelliteSeed`). A store with no database yet starts from it
   * instead of running initdb; one that has a database ignores it.
   */
  readonly seed?: Blob;
  /** Postgres settings over the satellite defaults (`satellitePgliteSettings`). */
  readonly settings?: SatellitePgliteSettings;
}

/** Postgres server settings, passed to PGlite as `-c name=value` start parameters. */
export type SatellitePgliteSettings = Readonly<Record<string, string>>;

/**
 * A satellite's Postgres runs in one process for one connection, so it sizes
 * its shared memory for that instead of a server's defaults (128MB of shared
 * buffers for 100 connections).
 */
export const satellitePgliteSettings: SatellitePgliteSettings = {
  shared_buffers: '16MB',
  max_connections: '5',
  wal_buffers: '512kB',
  temp_buffers: '1MB',
};

/**
 * Embedded PGlite files, under the option names of the installed PGlite:
 * 0.3 takes `wasmModule` and `fsBundle`; 0.4 and later take
 * `pgliteWasmModule`, `initdbWasmModule` and `fsBundle`.
 */
export type SatellitePgliteAssets = Readonly<Record<'wasmModule' | 'pgliteWasmModule' | 'initdbWasmModule', WebAssembly.Module> & Record<'fsBundle', Blob>>
  | Readonly<Partial<Record<'wasmModule' | 'pgliteWasmModule' | 'initdbWasmModule', WebAssembly.Module>> & { readonly fsBundle: Blob }>;

export class SatelliteMigrationError extends Error {
  constructor(readonly code: 'SATELLITE_MIGRATION_HISTORY_CHANGED' | 'SATELLITE_MIGRATION_HISTORY_UNKNOWN' | 'SATELLITE_MIGRATION_INVALID', message: string) {
    super(`${code}: ${message}`);
    this.name = 'SatelliteMigrationError';
  }
}

const historyTable = 'archimancy_satellite_migrations';

/**
 * Opens (or creates) the satellite's PGlite database and applies its
 * migration steps forward-only, recording each with its digest in the same
 * transaction, so a crash between steps resumes at the next one. An applied
 * application step whose digest changed, or one the release no longer knows,
 * refuses to open, as does a framework schema older than the one applied:
 * migrations never rewrite history, and a data directory never runs an older
 * release's schema.
 */
export async function openPgliteSatelliteStore(options: PgliteSatelliteStoreOptions): Promise<SatelliteRelationalStore> {
  const keys = new Set<string>();
  for (const migration of options.migrations) {
    const identity = `${migration.kind}\0${migration.key}`;
    if (!migration.key.trim() || keys.has(identity) || !migration.digest.trim()) {
      throw new SatelliteMigrationError('SATELLITE_MIGRATION_INVALID', 'Migration steps need a unique kind and key, and a digest.');
    }
    keys.add(identity);
  }
  if (options.dataDirectory) await mkdir(options.dataDirectory, { recursive: true });
  // PGlite refuses to load a seed over a database: only a directory without one starts from it.
  const seeded = options.seed && !(options.dataDirectory && existsSync(join(options.dataDirectory, 'PG_VERSION')));
  const database = await PGlite.create({
    ...(options.dataDirectory ? { dataDir: options.dataDirectory } : {}),
    ...(options.assets ?? {}),
    ...(seeded ? { loadDataDir: options.seed } : {}),
    startParams: pgliteStartParams(options.settings),
    parsers: pgliteApplicationParsers,
  });
  try {
    await migrate(database, options.migrations);
  } catch (error) {
    await database.close();
    throw error;
  }
  const sql = createPgliteApplicationSql(database);
  return Object.freeze({
    kind: 'pglite' as const,
    sql,
    outbox: relationalSatelliteOutbox(sql),
    async close() {
      if (!database.closed) await database.close();
    },
  });
}

/**
 * The build-time half of a seeded store: a fresh database with the release's
 * migrations applied, dumped as a gzipped data directory. The compiler embeds
 * it in the satellite binary so an install never runs initdb, which needs a
 * second Postgres instance and several hundred megabytes more memory.
 */
export async function pgliteSatelliteSeed(options: { readonly migrations: readonly SatelliteMigration[]; readonly assets?: SatellitePgliteAssets }): Promise<Blob> {
  const database = await PGlite.create({ ...(options.assets ?? {}), startParams: pgliteStartParams(undefined) });
  try {
    await migrate(database, options.migrations);
    return await database.dumpDataDir('gzip');
  } finally {
    await database.close();
  }
}

/**
 * Opens a closed data directory as it is, without migrating it: the
 * supervisor reads and writes rows across a snapshot restore (3.3) with no
 * release's migration list.
 */
export async function openPgliteSatelliteData(dataDirectory: string): Promise<{ readonly sql: ApplicationPostgresSql; close(): Promise<void> }> {
  const database = await PGlite.create({ dataDir: dataDirectory, startParams: pgliteStartParams(undefined), parsers: pgliteApplicationParsers });
  return Object.freeze({
    sql: createPgliteApplicationSql(database),
    async close() {
      if (!database.closed) await database.close();
    },
  });
}

function pgliteStartParams(settings: SatellitePgliteSettings | undefined): string[] {
  const merged = { ...satellitePgliteSettings, ...settings };
  return [...PGlite.defaultStartParams, ...Object.entries(merged).flatMap(([name, value]) => ['-c', `${name}=${value}`])];
}

async function migrate(database: PGlite, migrations: readonly SatelliteMigration[]): Promise<void> {
  await database.exec(`CREATE TABLE IF NOT EXISTS ${historyTable} (
    position integer PRIMARY KEY,
    kind text NOT NULL,
    key text NOT NULL,
    digest text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (kind, key, digest)
  )`);
  const applied = (await database.query<{ kind: SatelliteMigration['kind']; key: string; digest: string }>(
    `SELECT kind, key, digest FROM ${historyTable} ORDER BY position`,
  )).rows;
  const step = (kind: string, key: string) => migrations.find(candidate => candidate.kind === kind && candidate.key === key);
  for (const row of applied) {
    if (row.kind === 'framework') continue;
    const known = step(row.kind, row.key);
    if (!known) {
      throw new SatelliteMigrationError('SATELLITE_MIGRATION_HISTORY_UNKNOWN', `Applied ${row.kind} step ${row.key} is not part of this release.`);
    }
    if (known.digest !== row.digest) {
      throw new SatelliteMigrationError('SATELLITE_MIGRATION_HISTORY_CHANGED', `Applied ${row.kind} step ${row.key} changed after it was applied.`);
    }
  }
  const frameworkSlot = (row: { readonly key: string; readonly digest: string }) =>
    row.key === row.digest || row.key === 'framework' ? 'framework' : row.key;
  const latestFramework = (slot: string) => applied.filter(row => row.kind === 'framework' && frameworkSlot(row) === slot).at(-1)?.digest;
  for (const migration of migrations.filter(candidate => candidate.kind === 'framework')) {
    const slot = frameworkSlot(migration);
    const latest = latestFramework(slot);
    if (latest !== migration.digest && applied.some(row => row.kind === 'framework' && frameworkSlot(row) === slot && row.digest === migration.digest)) {
      throw new SatelliteMigrationError('SATELLITE_MIGRATION_HISTORY_UNKNOWN', `The applied ${slot} schema is newer than this release's.`);
    }
  }
  for (const migration of migrations) {
    const done = migration.kind === 'framework'
      ? latestFramework(frameworkSlot(migration)) === migration.digest
      : applied.some(row => row.kind === migration.kind && row.key === migration.key);
    if (done) continue;
    await database.transaction(async (transaction) => {
      if (migration.sql.trim()) await transaction.exec(migration.sql);
      await transaction.query(
        `INSERT INTO ${historyTable} (position, kind, key, digest) SELECT coalesce(max(position) + 1, 0), $1, $2, $3 FROM ${historyTable}`,
        [migration.kind, migration.key, migration.digest],
      );
    });
  }
}
