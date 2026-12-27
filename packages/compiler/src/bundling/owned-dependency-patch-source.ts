/** Archimancy-owned dependency patches applied to the package files a bundle reads.
 * A bundle carries the application's own installed copy of a dependency, whatever its lock declares, so the
 * native runtime installation's patch entry never reaches it. A bundled file of an owned `name@version` gets the
 * owned patch's hunks here instead. A file whose bytes are not the pristine ones (the application's own patch, or a
 * copy that already carries the owned one) keeps its bytes: the application's own patch wins, as it does for the
 * native runtime installation. */
import { existsSync, readFileSync } from 'node:fs';
import { dirname, extname, sep } from 'node:path';
import ts from 'typescript';
import { artifactReadFileSync } from './artifact-build-witnesses.js';
import {
  ownedDependencyPatches,
  ownedDependencyPatchSupportedVersions,
  unsupportedOwnedDependencyPatchVersionError,
} from './owned-dependency-patches.js';

export interface OwnedDependencyPatchHunk {
  readonly oldStart: number;
  readonly newStart: number;
  readonly before: readonly string[];
  readonly after: readonly string[];
}

interface PackagePatch {
  readonly name: string;
  readonly version: string;
  readonly files: ReadonlyMap<string, readonly OwnedDependencyPatchHunk[]>;
}

/** Parse a `git diff` of modified files into hunks per package-relative file. */
export function parseOwnedDependencyPatch(bytes: Buffer): ReadonlyMap<string, readonly OwnedDependencyPatchHunk[]> {
  const files = new Map<string, OwnedDependencyPatchHunk[]>();
  const rows = bytes.toString('utf8').split('\n');
  if (rows.at(-1) === '') rows.pop();
  let hunks: OwnedDependencyPatchHunk[] | undefined;
  for (let index = 0; index < rows.length;) {
    const row = rows[index] ?? '';
    const header = /^diff --git a\/(\S+) b\/(\S+)$/u.exec(row);
    if (header) {
      if (header[1] !== header[2] || !header[1] || files.has(header[1])) throw new Error('OWNED_DEPENDENCY_PATCH_UNSUPPORTED: ' + row);
      hunks = [];
      files.set(header[1], hunks);
      index++;
      continue;
    }
    if (/^(?:index [0-9a-f]+\.\.[0-9a-f]+ \d+|--- a\/\S+|\+\+\+ b\/\S+)$/u.test(row)) { index++; continue; }
    const range = /^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/u.exec(row);
    if (!range || !hunks) throw new Error('OWNED_DEPENDENCY_PATCH_UNSUPPORTED: ' + row);
    let remainingBefore = Number(range[2] ?? 1), remainingAfter = Number(range[4] ?? 1);
    const before: string[] = [], after: string[] = [];
    index++;
    while (remainingBefore > 0 || remainingAfter > 0) {
      const line = rows[index++];
      const marker = line?.[0];
      if (line === undefined || (marker !== ' ' && marker !== '-' && marker !== '+')) {
        throw new Error('OWNED_DEPENDENCY_PATCH_UNSUPPORTED: truncated hunk');
      }
      const text = line.slice(1);
      if (marker !== '+') { before.push(text); remainingBefore--; }
      if (marker !== '-') { after.push(text); remainingAfter--; }
    }
    if (remainingBefore !== 0 || remainingAfter !== 0) throw new Error('OWNED_DEPENDENCY_PATCH_UNSUPPORTED: hunk length');
    hunks.push({ oldStart: Number(range[1]), newStart: Number(range[3]), before, after });
  }
  return files;
}

/** Apply hunks at their exact lines; `undefined` when any hunk does not match. `reverse` undoes the patch. */
export function applyOwnedDependencyPatchHunks(source: string, hunks: readonly OwnedDependencyPatchHunk[], reverse = false): string | undefined {
  const lines = source.split('\n');
  let offset = 0;
  for (const hunk of hunks) {
    const [start, before, after] = reverse ? [hunk.newStart, hunk.after, hunk.before] : [hunk.oldStart, hunk.before, hunk.after];
    const at = Math.max(0, start - 1) + offset;
    if (before.some((line, index) => lines[at + index] !== line)) return undefined;
    lines.splice(at, before.length, ...after);
    offset += after.length - before.length;
  }
  return lines.join('\n');
}

const packagePatches: readonly PackagePatch[] = [...ownedDependencyPatches].map(([key, bytes]) => {
  const match = /^((?:@[^/@]+\/)?[^/@]+)@(.+)$/u.exec(key);
  if (!match?.[1] || !match[2]) throw new Error('OWNED_DEPENDENCY_PATCH_UNSUPPORTED: ' + key);
  return { name: match[1], version: match[2], files: parseOwnedDependencyPatch(bytes) };
});

const escaped = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/** An esbuild filter for files inside an installed package that an owned patch names. */
export const ownedDependencyPatchPathFilter = new RegExp('[\\\\/]node_modules[\\\\/](?:'
  + [...new Set(packagePatches.map(patch => patch.name.split('/').map(escaped).join('[\\\\/]')))].join('|') + ')[\\\\/]');

/** Installed package manifests read for one build, by package root. */
export type OwnedDependencyManifestCache = Map<string, { readonly name?: unknown; readonly version?: unknown } | undefined>;

function manifest(root: string, cache: OwnedDependencyManifestCache) {
  if (!cache.has(root)) {
    let value: { readonly name?: unknown; readonly version?: unknown } | undefined;
    try {
      const parsed: unknown = JSON.parse(artifactReadFileSync(root + sep + 'package.json', 'utf8'));
      value = parsed && typeof parsed === 'object' ? { name: Reflect.get(parsed, 'name'), version: Reflect.get(parsed, 'version') } : undefined;
    } catch { value = undefined; }
    cache.set(root, value);
  }
  return cache.get(root);
}

const consumerPatchKeysCache = new WeakMap<OwnedDependencyManifestCache, Map<string, ReadonlySet<string>>>();

function collectStringRecordKeys(value: unknown, target: Set<string>): void {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return;
  for (const [key, entry] of Object.entries(value)) {
    if (typeof entry === 'string') target.add(key);
  }
}

function consumerPatchedDependencies(packageRoot: string, cache: OwnedDependencyManifestCache): ReadonlySet<string> {
  let byRoot = consumerPatchKeysCache.get(cache);
  if (!byRoot) {
    byRoot = new Map();
    consumerPatchKeysCache.set(cache, byRoot);
  }
  const cached = byRoot.get(packageRoot);
  if (cached) return cached;

  const keys = new Set<string>();
  let directory = dirname(packageRoot);
  for (;;) {
    const manifestPath = directory + sep + 'package.json';
    if (existsSync(manifestPath)) {
      try {
        const parsed: unknown = JSON.parse(readFileSync(manifestPath, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
          collectStringRecordKeys(Reflect.get(parsed, 'patchedDependencies'), keys);
          const pnpm: unknown = Reflect.get(parsed, 'pnpm');
          if (pnpm && typeof pnpm === 'object' && !Array.isArray(pnpm)) {
            collectStringRecordKeys(Reflect.get(pnpm, 'patchedDependencies'), keys);
          }
        }
      } catch { /* ignore unreadable ancestor manifest */ }
    }
    const lockPath = directory + sep + 'bun.lock';
    if (existsSync(lockPath)) {
      try {
        const parsed = ts.parseConfigFileTextToJson('bun.lock', readFileSync(lockPath, 'utf8'));
        if (!parsed.error && parsed.config && typeof parsed.config === 'object' && !Array.isArray(parsed.config)) {
          collectStringRecordKeys(Reflect.get(parsed.config, 'patchedDependencies'), keys);
        }
      } catch { /* ignore unreadable ancestor lockfile */ }
    }
    const parent = dirname(directory);
    if (parent === directory) break;
    directory = parent;
  }
  byRoot.set(packageRoot, keys);
  return keys;
}

interface ResolvedOwnedDependencyPatch {
  readonly root: string;
  readonly key: string;
  readonly file: string;
  readonly hunks: readonly OwnedDependencyPatchHunk[];
}

function resolveOwnedDependencyPatch(path: string, cache: OwnedDependencyManifestCache): ResolvedOwnedDependencyPatch | undefined {
  let matchedRoot: string | undefined;
  let matchedName: string | undefined;
  let matchedVersion: string | undefined;
  for (const patch of packagePatches) {
    const segment = sep + 'node_modules' + sep + patch.name.split('/').join(sep) + sep;
    const at = path.lastIndexOf(segment);
    if (at < 0) continue;
    const root = path.slice(0, at + segment.length - 1);
    const installed = manifest(root, cache);
    if (installed?.name !== patch.name) continue;
    if (installed.version === patch.version) {
      const file = path.slice(root.length + 1).split(sep).join('/');
      const hunks = patch.files.get(file);
      if (!hunks) return undefined;
      return { root, key: `${patch.name}@${patch.version}`, file, hunks };
    }
    if (typeof installed.version === 'string') {
      matchedRoot = root;
      matchedName = patch.name;
      matchedVersion = installed.version;
    }
  }
  if (matchedRoot && matchedName && matchedVersion) {
    const supported = ownedDependencyPatchSupportedVersions(matchedName);
    if (supported && !consumerPatchedDependencies(matchedRoot, cache).has(`${matchedName}@${matchedVersion}`)) {
      throw unsupportedOwnedDependencyPatchVersionError(matchedName, matchedVersion, supported);
    }
  }
  return undefined;
}

/** The hunks an owned patch applies to the installed package file at `path`, if any.
 * Throws `OWNED_DEPENDENCY_PATCH_VERSION_UNSUPPORTED` when an owned package resolves to a version
 * with no Archimancy-owned patch and no explicit consumer `patchedDependencies` entry. */
export function ownedDependencyPatchHunks(path: string, cache: OwnedDependencyManifestCache): readonly OwnedDependencyPatchHunk[] | undefined {
  return resolveOwnedDependencyPatch(path, cache)?.hunks;
}

/** The owned patch applied to `source`, the bytes of the installed file at `path`; `undefined` leaves them as read.
 * Pristine files are patched directly; files already carrying the owned patch are kept idempotently;
 * consumer-declared `patchedDependencies` entries win when bytes differ; any other mismatch throws
 * `OWNED_DEPENDENCY_PATCH_HUNK_MISMATCH` rather than shipping unpatched bytes. */
export function ownedDependencyPatchedSource(path: string, source: string, cache: OwnedDependencyManifestCache): string | undefined {
  const resolved = resolveOwnedDependencyPatch(path, cache);
  if (!resolved) return undefined;
  const patched = applyOwnedDependencyPatchHunks(source, resolved.hunks);
  if (patched !== undefined) return patched;
  if (applyOwnedDependencyPatchHunks(source, resolved.hunks, true) !== undefined) return undefined;
  if (consumerPatchedDependencies(resolved.root, cache).has(resolved.key)) return undefined;
  throw new Error(
    `OWNED_DEPENDENCY_PATCH_HUNK_MISMATCH: Failed to apply Archimancy-owned patch for ${resolved.key} (${resolved.file}); neither the pristine upstream lines nor the patched lines matched.`,
  );
}

/** The esbuild load result for an owned-patched installed file, or `undefined` to load it as usual. */
export function loadOwnedDependencyPatchedFile(path: string, cache: OwnedDependencyManifestCache) {
  const extension = extname(path);
  if (extension !== '.js' && extension !== '.mjs' && extension !== '.cjs') return undefined;
  if (!resolveOwnedDependencyPatch(path, cache)) return undefined;
  const contents = ownedDependencyPatchedSource(path, artifactReadFileSync(path, 'utf8'), cache);
  return contents === undefined ? undefined : { contents, loader: 'js' as const, resolveDir: dirname(path) };
}
