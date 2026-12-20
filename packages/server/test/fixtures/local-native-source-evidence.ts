// Test fixture helper. Read-only Git/source observations; never product metadata.
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, open, readlink } from 'node:fs/promises';
import { isAbsolute, resolve, sep } from 'node:path';
import { promisify } from 'node:util';

const execute = promisify(execFile);
export interface NativeSourceEvidence {
  readonly repositoryRoot: string;
  readonly head: string;
  readonly headTree: string;
  readonly dirty: boolean;
  readonly statusEntries: readonly string[];
  readonly statusDigest: string;
  readonly worktreeDiffDigest: string;
  readonly stagedDiffDigest: string;
  readonly untracked: readonly { readonly path: string; readonly kind: 'file' | 'symlink'; readonly digest: string; readonly mode: string }[];
}
const digest = (bytes: Buffer | string) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

/** Every Git invocation is explicitly anchored to the module's canonical repository path. */
export async function readNativeSourceEvidence(repositoryRoot: string): Promise<NativeSourceEvidence> {
  const git = async (args: readonly string[]) => (await execute('git', ['-C', repositoryRoot,
    '-c', 'core.fsmonitor=false', '-c', 'maintenance.auto=false', '-c', 'gc.auto=0', ...args], {
    env: { ...process.env, GIT_OPTIONAL_LOCKS: '0' }, encoding: 'buffer', timeout: 10000, maxBuffer: 32 * 1024 * 1024,
  })).stdout;
  const head = (await git(['rev-parse', '--verify', 'HEAD'])).toString('utf8').trim();
  const headTree = (await git(['rev-parse', '--verify', 'HEAD^{tree}'])).toString('utf8').trim();
  if (!/^[a-f0-9]{40,64}$/u.test(head) || !/^[a-f0-9]{40,64}$/u.test(headTree)) throw new Error('NATIVE_SOURCE_GIT_IDENTITY_INVALID');
  const status = await git(['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  // Disable external diff/textconv programs; metadata collection cannot invoke product hooks.
  const worktreeDiff = await git(['diff', '--no-ext-diff', '--no-textconv', '--binary', 'HEAD', '--', '.', ':(exclude)**/.env', ':(exclude)**/.env.*', ':(exclude).env', ':(exclude).env.*']);
  const stagedDiff = await git(['diff', '--no-ext-diff', '--no-textconv', '--binary', '--cached', 'HEAD', '--', '.', ':(exclude)**/.env', ':(exclude)**/.env.*', ':(exclude).env', ':(exclude).env.*']);
  const untrackedPaths = (await git(['ls-files', '--others', '--exclude-standard', '-z'])).toString('utf8')
    .split('\0').filter(Boolean).sort();
  const untracked: { path: string; kind: 'file' | 'symlink'; digest: string; mode: string }[] = [];
  let observedBytes = 0n;
  for (const path of untrackedPaths) {
    // Diagnostic runs may contain new source files; never open configuration or private inputs.
    if (!/^packages\/[^/]+\/(?:src|test)\/.*\.tsx?$/u.test(path)
      || path.split('/').some(part => part === '.env' || part.startsWith('.env.'))) {
      throw new Error('NATIVE_SOURCE_UNTRACKED_NON_SOURCE_REFUSED');
    }
    const absolute = resolve(repositoryRoot, path);
    if (isAbsolute(path) || !absolute.startsWith(repositoryRoot + sep)) throw new Error('NATIVE_SOURCE_UNTRACKED_PATH_INVALID');
    const metadata = await lstat(absolute, { bigint: true });
    const mode = (metadata.mode & 0o777n).toString(8);
    if (metadata.isSymbolicLink()) {
      // Observe the source link itself; never follow an untracked alias to foreign private files.
      untracked.push({ path, kind: 'symlink', digest: digest(await readlink(absolute)), mode });
      continue;
    }
    observedBytes += metadata.size;
    if (!metadata.isFile() || metadata.size > 32n * 1024n * 1024n || observedBytes > 128n * 1024n * 1024n) {
      throw new Error('NATIVE_SOURCE_UNTRACKED_OBSERVATION_UNBOUNDED');
    }
    const handle = await open(absolute, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const opened = await handle.stat({ bigint: true });
      if (!opened.isFile() || opened.dev !== metadata.dev || opened.ino !== metadata.ino || opened.size !== metadata.size) {
        throw new Error('NATIVE_SOURCE_UNTRACKED_CHANGED_DURING_OBSERVATION');
      }
      const bytes = await handle.readFile();
      const after = await handle.stat({ bigint: true });
      if (after.size !== opened.size || after.mtimeNs !== opened.mtimeNs || after.ctimeNs !== opened.ctimeNs) {
        throw new Error('NATIVE_SOURCE_UNTRACKED_CHANGED_DURING_OBSERVATION');
      }
      untracked.push({ path, kind: 'file', digest: digest(bytes), mode });
    } finally { await handle.close(); }
  }
  // A source snapshot is observational, not an atomic Git lock. Refuse detectable
  // changes during the read, and compare the full observation again at runtime end.
  if ((await git(['rev-parse', '--verify', 'HEAD'])).toString('utf8').trim() !== head
    || digest(await git(['status', '--porcelain=v1', '-z', '--untracked-files=all'])) !== digest(status)
    || digest(await git(['diff', '--no-ext-diff', '--no-textconv', '--binary', 'HEAD', '--', '.', ':(exclude)**/.env', ':(exclude)**/.env.*', ':(exclude).env', ':(exclude).env.*'])) !== digest(worktreeDiff)
    || digest(await git(['diff', '--no-ext-diff', '--no-textconv', '--binary', '--cached', 'HEAD', '--', '.', ':(exclude)**/.env', ':(exclude)**/.env.*', ':(exclude).env', ':(exclude).env.*'])) !== digest(stagedDiff)) {
    throw new Error('NATIVE_SOURCE_CHANGED_DURING_OBSERVATION');
  }
  return Object.freeze({ repositoryRoot, head, headTree, dirty: status.length > 0,
    statusEntries: Object.freeze(status.toString('utf8').split('\0').filter(Boolean)), statusDigest: digest(status),
    worktreeDiffDigest: digest(worktreeDiff), stagedDiffDigest: digest(stagedDiff), untracked: Object.freeze(untracked) });
}

export function sameNativeSourceEvidence(first: NativeSourceEvidence, last: NativeSourceEvidence): boolean {
  return JSON.stringify(first) === JSON.stringify(last);
}
