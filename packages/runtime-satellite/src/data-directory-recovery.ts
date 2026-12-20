import { access, rename, rm } from 'node:fs/promises';

export const satelliteDataRestoringPath = (data: string): string => `${data}.restoring`;
export const satelliteDataReplacedPath = (data: string): string => `${data}.replaced`;

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/**
 * Reverses a restore a crash interrupted, before anything opens the data
 * directory: between its two renames the directory is missing (a store
 * opened then would start empty), and after them the restored copy is not
 * committed yet. The updater's state file still names the release that owned
 * the replaced data, so the replaced data wins. The runtime runs it before it
 * opens its store; snapshots run it before each take and restore.
 */
export async function recoverSatelliteDataDirectory(data: string): Promise<void> {
  const replaced = satelliteDataReplacedPath(data);
  if (await pathExists(replaced)) {
    await rm(data, { recursive: true, force: true });
    await rename(replaced, data);
  }
  await rm(satelliteDataRestoringPath(data), { recursive: true, force: true });
}
