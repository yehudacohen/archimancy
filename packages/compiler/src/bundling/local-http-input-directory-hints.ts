import { createHash } from 'node:crypto';
import { lstat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import type { ArtifactBuildIdentity } from './artifact-build-cache.js';
import { createPrivateArtifactByteCacheStore } from './artifact-byte-cache-store.js';
import { isProtectedApplicationBuildInputPath } from './application-build-input-observation.js';

const maximumDirectories = 256;
const maximumEntryBytes = 64 * 1024;
const maximumEntries = 32;
const digest = (text: string | Uint8Array) => createHash('sha256').update(text).digest('hex');
const format = 'ordinary-local-http-input-directories/v1';
const member = 'directories.json';
const unfinished = {
  configurationClosed: false, resolutionsClosed: false, pluginLoadsClosed: false,
  snapshot: { files: [], probes: [], links: [], virtual: [], resolutions: [], ineligible: [] },
};

/** Private planning data from a joined SDK build. Every directory still needs
 * a fresh pre-build metadata fence. The data never supplies a cache hit. */
export function localHttpInputDirectoryHints(ownerRoot: string, cwd: string, target: string, readRoots: readonly string[],
  workspace?: { readonly root: string; readonly entry: string }) {
  const root = join(ownerRoot, 'http-bundle-directory-hints');
  const identity: ArtifactBuildIdentity = {
    supplierDigest: digest(format),
    optionsDigest: digest(JSON.stringify(workspace ? [cwd, target, workspace.entry] : [cwd, target])),
    generatedInputsDigest: digest(''),
  };
  const key = digest(JSON.stringify([identity.supplierDigest, identity.optionsDigest, identity.generatedInputsDigest]));
  const store = createPrivateArtifactByteCacheStore(root, {
    maximumEntryBytes, maximumEntries, maximumStoredBytes: maximumEntryBytes * maximumEntries,
  });
  const allowed = (path: unknown): path is string => typeof path === 'string' && path.length <= 4096
    && isAbsolute(path) && resolve(path) === path && !/[\0\r\n]/u.test(path)
    && !isProtectedApplicationBuildInputPath(path) && readRoots.some(root => {
      const member = relative(root, path);
      return !isAbsolute(member) && member !== '..' && !member.startsWith('..' + sep);
    });
  const encode = (path: string) => {
    if (!workspace) return path;
    const member = relative(workspace.root, path);
    return !isAbsolute(member) && member !== '..' && !member.startsWith('..' + sep) ? './' + member : path;
  };

  return {
    async read(): Promise<readonly string[]> {
      try {
        if (!(await lstat(root)).isDirectory()) return [];
        const entry = await store.read(key);
        const output = entry?.outputs[0];
        if (entry?.outputs.length !== 1 || output?.path !== member || output.mode !== 0o600) return [];
        const directories: unknown = JSON.parse(Buffer.from(output.contents).toString('utf8'));
        if (!Array.isArray(directories) || directories.length > maximumDirectories) return [];
        const paths = directories.map((path: unknown) => workspace && typeof path === 'string' && path.startsWith('./')
          ? resolve(workspace.root, path) : path);
        return paths.every(allowed) && paths.every((path, index) => encode(path) === directories[index]) ? paths : [];
      } catch { return []; }
    },
    async remember(candidates: readonly string[]): Promise<void> {
      const directories = [...new Set(candidates)].sort();
      if (!directories.length || directories.length > maximumDirectories || !directories.every(allowed)) return;
      const contents = Buffer.from(JSON.stringify(directories.map(encode)));
      if (contents.byteLength > maximumEntryBytes / 2) return;
      try {
        await store.write(key, {
          identity, witness: unfinished,
          outputs: [{ path: member, contents, mode: 0o600, digest: digest(contents) }],
        });
      } catch {
        // Quota, custody or a concurrent writer can leave the next build uncached.
      }
    },
  };
}
