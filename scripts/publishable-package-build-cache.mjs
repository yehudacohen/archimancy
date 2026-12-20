import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, mkdir, readdir, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import ts from 'typescript';
import { publishableDistTreeRecord, publishablePackageProvenance, publishablePackageProvenanceFile } from './publishable-package-provenance.mjs';

/**
 * Reuse of a complete package build across checkouts.
 *
 * The key is the build-input part of every package's provenance (its tracked
 * sources, the shared build inputs, the compiler configuration and its
 * manifest) plus the TypeScript and Node versions. An entry holds every
 * package's published `dist` with its provenance, and the digests of any other
 * workspace file the build program read. A hit is used only when every one of
 * those files is unchanged and every cached `dist` reproduces its recorded
 * provenance against the current checkout, so the result equals a fresh build.
 * Off in CI unless configured, and with ARCHIMANCY_PACKAGE_BUILD_CACHE=off.
 * Deleting the cache directory is always safe.
 */
const cacheVersion = 1;
const keepEntries = 8;

export function defaultPackageBuildCacheDirectory(environment = process.env) {
  const configured = environment.ARCHIMANCY_PACKAGE_BUILD_CACHE?.trim();
  if (configured === 'off') return undefined;
  if (configured) return configured;
  if (environment.CI) return undefined;
  const base = environment.XDG_CACHE_HOME?.trim() || join(homedir(), '.cache');
  return join(base, 'archimancy', `package-build-v${cacheVersion}`);
}

/** The cache key, and each package's provenance without its dist (the expected rest of a cached provenance). */
export async function packageBuildCacheKey(root, packageNames, sourceInputs) {
  const packages = new Map(), memo = new Map();
  for (const name of packageNames) {
    packages.set(name, await publishablePackageProvenance(root, join(root, 'packages', name), { sourceInputs, withoutDist: true, memo }));
  }
  sourceInputs.assertCurrent();
  const key = createHash('sha256').update(JSON.stringify({
    version: cacheVersion, typescript: ts.version, node: process.versions.node, packages: [...packages],
  })).digest('hex');
  return { key, packages };
}

/** Workspace files the cohort program read outside package sources, dependencies and the compiler library. */
export function packageBuildExtraInputs(root, program) {
  const workspace = resolve(root), extra = [];
  for (const sourceFile of program.getSourceFiles()) {
    const path = resolve(sourceFile.fileName), part = relative(workspace, path);
    if (part.startsWith('..') || part.split(sep).includes('node_modules')) continue;
    if (/^packages[\\/][^\\/]+[\\/]src[\\/]/u.test(part)) continue;
    extra.push(part.split(sep).join('/'));
  }
  return extra.sort();
}

/**
 * Restore every package `dist` from a verified entry into `stagedRoot/<name>`.
 * Returns false on any miss or mismatch; the caller then builds normally.
 */
export async function restorePackageBuild({ directory, key, expected, root, packageNames, sourceInputs, stagedRoot }) {
  const entry = join(directory, key);
  let manifest;
  try { manifest = JSON.parse(await readFile(join(entry, 'entry.json'), 'utf8')); } catch { return false; }
  if (manifest?.version !== cacheVersion || manifest.key !== key
    || JSON.stringify(manifest.packages) !== JSON.stringify([...packageNames])) return false;
  for (const [path, digest] of Object.entries(manifest.extraInputs ?? {})) {
    let bytes;
    try { bytes = sourceInputs.bytes(join(root, ...path.split('/'))); } catch { return false; }
    if (!bytes || createHash('sha256').update(bytes).digest('hex') !== digest) return false;
  }
  // A cached provenance must equal this checkout's provenance: the same source and build inputs, and a dist
  // whose tree matches the recorded one. Checked on the entry and again on the staged copies.
  const reproduces = async (name, dist) => {
    let recorded;
    try { recorded = JSON.parse(await readFile(join(dist, publishablePackageProvenanceFile), 'utf8')); } catch { return false; }
    const { dist: recordedDist, ...rest } = recorded;
    if (JSON.stringify(rest) !== JSON.stringify(expected.get(name))) return false;
    return JSON.stringify(await publishableDistTreeRecord(dist)) === JSON.stringify(recordedDist);
  };
  for (const name of packageNames) if (!await reproduces(name, join(entry, 'dist', name))) return false;
  for (const name of packageNames) await copyTree(join(entry, 'dist', name), join(stagedRoot, name));
  for (const name of packageNames) if (!await reproduces(name, join(stagedRoot, name))) return false;
  const now = new Date();
  await utimes(join(entry, 'entry.json'), now, now).catch(() => {});
  return true;
}

/** Record the published `dist` of every package. Failures leave no entry. */
export async function storePackageBuild({ directory, key, root, packageNames, extraInputs, sourceInputs }) {
  const staging = join(directory, `.staging-${randomUUID()}`);
  try {
    await mkdir(join(staging, 'dist'), { recursive: true, mode: 0o700 });
    const digests = {};
    for (const path of extraInputs) {
      const bytes = sourceInputs.bytes(join(root, ...path.split('/')));
      if (!bytes) return;
      digests[path] = createHash('sha256').update(bytes).digest('hex');
    }
    for (const name of packageNames) await copyTree(join(root, 'packages', name, 'dist'), join(staging, 'dist', name));
    await writeFile(join(staging, 'entry.json'), JSON.stringify({ version: cacheVersion, key, packages: [...packageNames], extraInputs: digests }));
    await rm(join(directory, key), { recursive: true, force: true });
    await rename(staging, join(directory, key));
    await pruneEntries(directory);
  } catch {
    // A cache write never fails the build.
  } finally {
    await rm(staging, { recursive: true, force: true }).catch(() => {});
  }
}

async function copyTree(source, target) {
  await mkdir(target, { recursive: true, mode: 0o700 });
  for (const entry of await readdir(source, { withFileTypes: true })) {
    const from = join(source, entry.name), to = join(target, entry.name);
    if (entry.isDirectory()) await copyTree(from, to);
    else if (entry.isFile()) await copyFile(from, to, constants.COPYFILE_FICLONE | constants.COPYFILE_EXCL);
    else throw new Error(`Package build cache refuses non-file content: ${from}`);
  }
}

async function pruneEntries(directory) {
  const entries = [];
  for (const name of await readdir(directory)) {
    if (name.startsWith('.')) continue;
    try { entries.push([name, (await stat(join(directory, name, 'entry.json'))).mtimeMs]); } catch { /* partial or concurrent */ }
  }
  entries.sort((a, b) => b[1] - a[1]);
  for (const [name] of entries.slice(keepEntries)) await rm(join(directory, name), { recursive: true, force: true });
}

