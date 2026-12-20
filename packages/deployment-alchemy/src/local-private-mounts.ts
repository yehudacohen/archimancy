import { constants } from 'node:fs';
import { chown, lstat, mkdir, open, readdir, rm } from 'node:fs/promises';
import { join, posix } from 'node:path';

/** One private host file a Local container reads, and where the container expects it. */
export interface ApplicationLocalPrivateMount {
  readonly hostPath: string;
  readonly containerPath: string;
}

/** What the container reads these files as. Staging is for images whose runtime user is not root. */
export interface ApplicationLocalPrivateMountReader {
  /** The user name or numeric id inside the image that reads the files. */
  readonly user: string;
  /** The group inside the image; defaults to the user's own name or id. */
  readonly group?: string;
}

export interface ApplicationLocalPrivateMountPlacement {
  /** Read-only bind mounts, in the order given, for the container. */
  readonly volumes: readonly { readonly hostPath: string; readonly containerPath: string; readonly readOnly: true }[];
  /** Shell that installs the staged files for the reader. Absent when the host binds them directly. */
  readonly stage?: string;
}

/** Where a Linux container sees the host's private files before they are installed. */
export const applicationLocalPrivateMountStagingRoot = '/run/archimancy-private';

const safeContainerPath = /^\/[A-Za-z0-9._][A-Za-z0-9._/-]*$/u;
const safeIdentity = /^[A-Za-z_][A-Za-z0-9_.-]*$|^[0-9]+$/u;

/**
 * Place private host files (kept 0600, in a 0700 directory, owned by the host user) for a
 * container whose runtime user is not root.
 *
 * macOS: bound where the container reads them. The container's file sharing presents them
 * to the container user, and this stays exactly as it was.
 *
 * Linux: a bind keeps the host owner and mode, so a non-root reader gets "Permission denied".
 * The files are bound read-only at a staging path and copied by a short root step at container
 * start into their final path, owned by the runtime user, mode 0400. The host files stay
 * 0600 and the copies live only in the container's own writable layer. Nothing widens access
 * for other host users.
 */
export function applicationLocalPrivateMountPlacement(
  mounts: readonly ApplicationLocalPrivateMount[],
  reader: ApplicationLocalPrivateMountReader,
  host: string = process.platform,
): ApplicationLocalPrivateMountPlacement {
  const group = reader.group ?? reader.user;
  if (!safeIdentity.test(reader.user) || !safeIdentity.test(group)) throw new TypeError('Local private mount reader must be a plain user and group.');
  for (const mount of mounts) {
    if (!safeContainerPath.test(mount.containerPath) || mount.containerPath.includes('..')) throw new TypeError('Local private mount destination must be a plain absolute container path.');
  }
  if (new Set(mounts.map(mount => mount.containerPath)).size !== mounts.length) throw new TypeError('Local private mount destinations must be distinct.');
  if (host !== 'linux') {
    return Object.freeze({ volumes: Object.freeze(mounts.map(mount => Object.freeze({ ...mount, readOnly: true as const }))) });
  }
  const staged = mounts.map((mount, index) => ({ mount, source: `${applicationLocalPrivateMountStagingRoot}/${index}` }));
  const steps = staged.flatMap(({ mount, source }) => [
    `mkdir -p ${posix.dirname(mount.containerPath)}`,
    `install -o ${reader.user} -g ${group} -m 0400 ${source} ${mount.containerPath}`,
  ]);
  return Object.freeze({
    volumes: Object.freeze(staged.map(({ mount, source }) => Object.freeze({ hostPath: mount.hostPath, containerPath: source, readOnly: true as const }))),
    ...(steps.length ? { stage: steps.join(' && ') } : {}),
  });
}

/** Runs a throwaway container command against one image and returns what it printed. */
export type ApplicationLocalImageRun = (args: readonly string[]) => Promise<string>;

export interface ApplicationLocalImageRuntimeIdentity { readonly uid: number; readonly gid: number }

const identityByImage = new Map<string, Promise<ApplicationLocalImageRuntimeIdentity>>();

/**
 * The uid and gid the image's configured User runs as, as the image itself resolves them
 * (a named user against the image's own account database). Cached for a content-pinned image.
 */
export function applicationLocalImageRuntimeIdentity(image: string, run: ApplicationLocalImageRun): Promise<ApplicationLocalImageRuntimeIdentity> {
  const pinned = /@sha256:[a-f0-9]{64}$/u.test(image);
  const cached = pinned ? identityByImage.get(image) : undefined;
  if (cached) return cached;
  const resolve = async () => {
    const ask = async (flag: '-u' | '-g') => {
      const value = (await run(['run', '--rm', '--network', 'none', '--entrypoint', 'id', image, flag])).trim();
      if (!/^[0-9]{1,10}$/u.test(value)) throw new Error('LOCAL_PRIVATE_MOUNT_IMAGE_USER_UNRESOLVED');
      return Number(value);
    };
    return Object.freeze({ uid: await ask('-u'), gid: await ask('-g') });
  };
  const pending = resolve();
  if (pinned) { identityByImage.set(image, pending); pending.catch(() => identityByImage.delete(image)); }
  return pending;
}

/**
 * Linux: a per-container copy of a private host directory, owned by the image's runtime uid and
 * gid, files 0400 in a 0700 directory, to bind read-only. The source stays as it was and the
 * copy is the only thing the container sees. Replaces any earlier copy at `target`.
 * Needs the host user to be allowed to chown (root, or CAP_CHOWN); otherwise it refuses by name.
 */
export async function stageApplicationLocalPrivateDirectory(input: {
  readonly source: string; readonly target: string; readonly identity: ApplicationLocalImageRuntimeIdentity;
}): Promise<void> {
  const { source, target, identity } = input;
  const entries = await readdir(source, { withFileTypes: true });
  if (entries.some(entry => !entry.isFile())) throw new Error('LOCAL_PRIVATE_MOUNT_SOURCE_INVALID');
  await rm(target, { recursive: true, force: true });
  await mkdir(target, { mode: 0o700 });
  try {
    for (const entry of entries) {
      const handle = await open(join(source, entry.name), constants.O_RDONLY | constants.O_NOFOLLOW);
      try {
        const info = await handle.stat();
        if (!info.isFile() || info.size > 65_536) throw new Error('LOCAL_PRIVATE_MOUNT_SOURCE_INVALID');
        const out = await open(join(target, entry.name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o400);
        try { await out.writeFile(await handle.readFile()); await out.chown(identity.uid, identity.gid); } finally { await out.close(); }
      } finally { await handle.close(); }
    }
    await chown(target, identity.uid, identity.gid);
    if (((await lstat(target)).mode & 0o777) !== 0o700) throw new Error('LOCAL_PRIVATE_MOUNT_SOURCE_INVALID');
  } catch (cause) {
    await rm(target, { recursive: true, force: true });
    if (cause instanceof Error && 'code' in cause && cause.code === 'EPERM') throw new Error('LOCAL_PRIVATE_MOUNT_CHOWN_UNSUPPORTED');
    throw cause;
  }
}

/** Removes a staged copy; the source is never touched. */
export async function removeStagedApplicationLocalPrivateDirectory(target: string): Promise<void> {
  await rm(target, { recursive: true, force: true });
}
