import { constants } from 'node:fs';
import { cp, lstat, mkdir, readdir, readFile, rename, rm, statfs, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { ApplicationPostgresSql } from '@archimancy/archimancy/postgres-runtime-contract';
import { recoverSatelliteDataDirectory, satelliteDataReplacedPath as replacedPath, satelliteDataRestoringPath as restoringPath } from './data-directory-recovery.js';
import type { SatelliteInstalledRelease } from './release-updater.js';
import { exportSatelliteRows, importSatelliteRows } from './row-replay.js';

export { recoverSatelliteDataDirectory };

/**
 * Pre-migration snapshots of a satellite's data directory (design 3.3, 9 P1).
 *
 * The supervisor stops the running release, copies its data directory, and
 * only then starts a newer release, whose store applies the new migration
 * steps. A snapshot is a copy of a closed PGlite directory, so it is
 * consistent; on file systems that clone (APFS, Btrfs, XFS) the copy shares
 * blocks until written. Each snapshot is named by the release whose schema it
 * holds, and the newest `keep` are kept (the hub serves N to N-2).
 */
export interface SatelliteDataSnapshot {
  readonly id: string;
  /** The release whose schema and rows the snapshot holds. */
  readonly version: string;
  readonly takenAt: string;
  readonly bytes: number;
}

/** A restore that keeps the data it replaced until it is committed or undone. */
export interface SatelliteDataRestore {
  commit(): Promise<void>;
  undo(): Promise<void>;
}

export interface SatelliteDataSnapshots {
  /** Copies the (closed) data directory; refuses before copying when the disk can't hold it. */
  take(input: { readonly version: string }): Promise<SatelliteDataSnapshot>;
  /** Newest first. */
  list(): Promise<readonly SatelliteDataSnapshot[]>;
  /** The newest snapshot holding `version`'s schema. */
  latestFor(version: string): Promise<SatelliteDataSnapshot | undefined>;
  /** Puts a snapshot in place of the data directory; the replaced data stays aside until `commit` or `undo`. */
  restore(snapshot: SatelliteDataSnapshot): Promise<SatelliteDataRestore>;
}

export type SatelliteSnapshotErrorCode = 'SATELLITE_SNAPSHOT_DISK_SPACE' | 'SATELLITE_SNAPSHOT_MISSING' | 'SATELLITE_SNAPSHOT_NO_DATA';

export class SatelliteSnapshotError extends Error {
  constructor(readonly code: SatelliteSnapshotErrorCode, message: string) {
    super(`${code}: ${message}`);
    this.name = 'SatelliteSnapshotError';
  }
}

export interface SatelliteDataSnapshotsOptions {
  /** The data directory the store opens (the PGlite directory). */
  readonly dataDirectory: string;
  /** Where snapshots live; on the same file system as the data, so copies can clone. */
  readonly directory: string;
  /** Snapshots kept; 3 by default. */
  readonly keep?: number;
  /** Free space that must remain after a copy; 64 MiB by default. */
  readonly reserveBytes?: number;
  /** Free bytes on the file system holding `path`; `statfs` by default. */
  readonly freeBytes?: (path: string) => Promise<number>;
}

const metaFile = 'snapshot.json';
const dataName = 'data';

export function createSatelliteDataSnapshots(options: SatelliteDataSnapshotsOptions): SatelliteDataSnapshots {
  const keep = options.keep ?? 3;
  if (!Number.isSafeInteger(keep) || keep < 1) throw new RangeError('keep must be a positive integer.');
  const reserve = options.reserveBytes ?? 64 * 1024 * 1024;
  const freeBytes = options.freeBytes ?? freeBytesOf;
  const data = options.dataDirectory;
  const incoming = restoringPath(data);
  const replaced = replacedPath(data);
  const recover = () => recoverSatelliteDataDirectory(data);

  const ensureRoom = async (bytes: number, near: string) => {
    await mkdir(near, { recursive: true, mode: 0o700 });
    const free = await freeBytes(near);
    if (free < bytes + reserve) {
      throw new SatelliteSnapshotError('SATELLITE_SNAPSHOT_DISK_SPACE', `Copying ${bytes} bytes needs ${bytes + reserve} free; ${free} are free.`);
    }
  };

  const list = async (): Promise<SatelliteDataSnapshot[]> => {
    let names: string[];
    try {
      names = await readdir(options.directory);
    } catch (error) {
      if (isMissing(error)) return [];
      throw error;
    }
    const snapshots: SatelliteDataSnapshot[] = [];
    for (const name of names.filter(candidate => /^\d{8}$/u.test(candidate))) {
      try {
        snapshots.push(JSON.parse(await readFile(join(options.directory, name, metaFile), 'utf8')));
      } catch (error) {
        if (!isMissing(error)) throw error;
      }
    }
    return snapshots.sort((left, right) => right.id.localeCompare(left.id));
  };

  return Object.freeze({
    list,
    async latestFor(version: string) {
      return (await list()).find(snapshot => snapshot.version === version);
    },

    async take(input: { readonly version: string }) {
      await recover();
      if (!(await exists(data))) throw new SatelliteSnapshotError('SATELLITE_SNAPSHOT_NO_DATA', 'There is no data directory to snapshot.');
      const bytes = await sizeOf(data);
      await ensureRoom(bytes, options.directory);
      const existing = await list();
      const id = String(Math.max(0, ...existing.map(snapshot => Number(snapshot.id))) + 1).padStart(8, '0');
      const temporary = join(options.directory, `.taking-${id}`);
      await rm(temporary, { recursive: true, force: true });
      try {
        await copyTree(data, join(temporary, dataName));
        const snapshot: SatelliteDataSnapshot = { id, version: input.version, takenAt: new Date().toISOString(), bytes };
        await writeFile(join(temporary, metaFile), JSON.stringify(snapshot), { mode: 0o600 });
        await rename(temporary, join(options.directory, id));
        for (const old of [snapshot, ...existing].slice(keep)) await rm(join(options.directory, old.id), { recursive: true, force: true });
        return Object.freeze(snapshot);
      } catch (error) {
        await rm(temporary, { recursive: true, force: true });
        throw error;
      }
    },

    async restore(snapshot: SatelliteDataSnapshot) {
      await recover();
      const source = join(options.directory, snapshot.id, dataName);
      if (!(await exists(source))) throw new SatelliteSnapshotError('SATELLITE_SNAPSHOT_MISSING', `Snapshot ${snapshot.id} is gone.`);
      await ensureRoom(snapshot.bytes, dirname(data));
      try {
        await copyTree(source, incoming);
      } catch (error) {
        await rm(incoming, { recursive: true, force: true });
        throw error;
      }
      // Two renames; `recover` puts the replaced data back if a crash falls between them or before `commit`.
      if (await exists(data)) await rename(data, replaced);
      await rename(incoming, data);
      let settled = false;
      const settle = () => {
        if (settled) throw new Error('This restore was already committed or undone.');
        settled = true;
      };
      return Object.freeze({
        async commit() {
          settle();
          await rm(replaced, { recursive: true, force: true });
        },
        async undo() {
          settle();
          await recover();
        },
      });
    },
  });
}

/**
 * The supervisor's migration safety (design 3.3), as hooks for the updater:
 *
 * - before a newer release starts: snapshot the data directory under the
 *   running release's version (disk-space refusal defers the update);
 * - a newer release that fails to start (a failed migration included): it
 *   never served, so restore the snapshot and nothing is lost;
 * - a signed rollback instruction: export every row the newer release holds,
 *   restore the target release's snapshot, and import the rows without
 *   re-running a handler. If the old tables can't hold them, the restore is
 *   undone and the refusal stands: the fix is forward.
 */
export function createSatelliteMigrationSafety(options: {
  readonly snapshots: SatelliteDataSnapshots;
  readonly dataDirectory: string;
  /** Opens the closed data directory without migrating it; PGlite by default. */
  readonly openData?: (dataDirectory: string) => Promise<{ readonly sql: ApplicationPostgresSql; close(): Promise<void> }>;
}): {
  beforeUpgrade(change: { readonly from: SatelliteInstalledRelease; readonly to: SatelliteInstalledRelease }): Promise<void>;
  beforeDowngrade(change: { readonly from: SatelliteInstalledRelease; readonly to: SatelliteInstalledRelease; readonly reason: 'instruction' | 'failed-start' }): Promise<void>;
} {
  const openData = options.openData ?? openPgliteData;
  const withData = async <T>(use: (sql: ApplicationPostgresSql) => Promise<T>): Promise<T> => {
    const opened = await openData(options.dataDirectory);
    try {
      return await use(opened.sql);
    } finally {
      await opened.close();
    }
  };
  const snapshotOf = async (version: string) => {
    const snapshot = await options.snapshots.latestFor(version);
    if (!snapshot) throw new SatelliteSnapshotError('SATELLITE_SNAPSHOT_MISSING', `No snapshot holds release ${version}'s data.`);
    return snapshot;
  };
  return Object.freeze({
    async beforeUpgrade(change) {
      await options.snapshots.take({ version: change.from.version });
    },
    async beforeDowngrade(change) {
      const snapshot = await snapshotOf(change.to.version);
      if (change.reason === 'failed-start') {
        await (await options.snapshots.restore(snapshot)).commit();
        return;
      }
      const rows = await withData(sql => exportSatelliteRows(sql));
      const restore = await options.snapshots.restore(snapshot);
      try {
        await withData(sql => importSatelliteRows(sql, rows));
      } catch (error) {
        await restore.undo();
        throw error;
      }
      await restore.commit();
    },
  });
}

async function openPgliteData(dataDirectory: string) {
  // static-import-exception: PGlite loads only for a satellite that has a store (design 3.1).
  const { openPgliteSatelliteData } = await import('./pglite-store.js');
  return openPgliteSatelliteData(dataDirectory);
}

async function copyTree(from: string, to: string): Promise<void> {
  await mkdir(dirname(to), { recursive: true, mode: 0o700 });
  // Clone where the file system can; a plain copy otherwise.
  await cp(from, to, { recursive: true, errorOnExist: true, force: false, mode: constants.COPYFILE_FICLONE, preserveTimestamps: true });
}

async function sizeOf(path: string): Promise<number> {
  const stat = await lstat(path);
  if (!stat.isDirectory()) return stat.size;
  let total = 0;
  for (const name of await readdir(path)) total += await sizeOf(join(path, name));
  return total;
}

async function freeBytesOf(path: string): Promise<number> {
  const stats = await statfs(path);
  return Number(stats.bavail) * Number(stats.bsize);
}

async function exists(path: string): Promise<boolean> {
  try {
    await lstat(path);
    return true;
  } catch (error) {
    if (isMissing(error)) return false;
    throw error;
  }
}

function isMissing(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 'ENOENT';
}

/** The snapshot directory a supervisor uses by default: beside the data directory. */
export function satelliteSnapshotDirectory(dataDirectory: string): string {
  return join(dirname(dataDirectory), `${basename(dataDirectory)}.snapshots`);
}
