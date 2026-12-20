import { createHash } from 'node:crypto';
import { mkdirSync, readdirSync, readFileSync, renameSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';

/**
 * A per-user cache of successful typecheck units, shared by every checkout.
 *
 * An entry records every file TypeScript read for the unit (`--listFiles`) with
 * its content digest, and the entry names of each source directory it read
 * from. A lookup is a hit only when the key inputs match and every recorded
 * file and directory listing is unchanged, so a hit is the same check result
 * TypeScript would give. Only passing units are recorded. Any mismatch is a
 * miss and the unit runs normally. Deleting the cache directory is always safe.
 */
export const TYPECHECK_CACHE_VERSION = 1;
const maximumEntryAgeMilliseconds = 14 * 24 * 60 * 60 * 1000;

export function defaultTypecheckCacheDirectory(environment = process.env) {
  const configured = environment.ARCHIMANCY_TYPECHECK_CACHE?.trim();
  if (configured === 'off') return undefined;
  if (configured) return configured;
  // Clean CI and release runs check everything unless a cache is configured explicitly.
  if (environment.CI) return undefined;
  const base = environment.XDG_CACHE_HOME?.trim() || join(homedir(), '.cache');
  return join(base, 'archimancy', 'typecheck-v' + TYPECHECK_CACHE_VERSION);
}

export function createTypecheckResultCache({ root, directory }) {
  const digests = new Map();
  const listings = new Map();
  const portable = (path) => {
    const fromRoot = relative(root, path);
    return fromRoot.startsWith('..') || isAbsolute(fromRoot) ? path : fromRoot.split(sep).join('/');
  };
  const absolute = (path) => (isAbsolute(path) ? path : join(root, path));
  const digestFile = (path) => {
    if (!digests.has(path)) {
      let value = null;
      try { value = createHash('sha256').update(readFileSync(path)).digest('hex'); } catch { value = null; }
      digests.set(path, value);
    }
    return digests.get(path);
  };
  const listDirectory = (path) => {
    if (!listings.has(path)) {
      let value = null;
      try { value = createHash('sha256').update(readdirSync(path).sort().join('\n')).digest('hex'); } catch { value = null; }
      listings.set(path, value);
    }
    return listings.get(path);
  };
  const entryPath = (key) => join(directory, `${key}.json`);

  return {
    /** The cache key: unit identity plus every input that is not a file TypeScript lists. */
    key(inputs) {
      return createHash('sha256').update(JSON.stringify({ version: TYPECHECK_CACHE_VERSION, ...inputs })).digest('hex');
    },
    /** True when the recorded unit still passes unchanged. */
    hit(key) {
      let entry;
      try { entry = JSON.parse(readFileSync(entryPath(key), 'utf8')); } catch { return false; }
      if (entry?.version !== TYPECHECK_CACHE_VERSION || typeof entry.files !== 'object' || typeof entry.directories !== 'object') return false;
      for (const [path, digest] of Object.entries(entry.files)) if (digestFile(absolute(path)) !== digest) return false;
      for (const [path, listing] of Object.entries(entry.directories)) if (listDirectory(absolute(path)) !== listing) return false;
      try { const now = new Date(); utimesSync(entryPath(key), now, now); } catch { /* pruned concurrently; still a valid hit */ }
      return true;
    },
    /** Record a passing unit from the absolute paths TypeScript listed. */
    record(key, listedFiles) {
      const files = {}, directories = {};
      for (const path of listedFiles) {
        const digest = digestFile(path);
        if (digest === null) return false;
        files[portable(path)] = digest;
        const parent = dirname(path);
        if (!parent.split(sep).includes('node_modules')) {
          const listing = listDirectory(parent);
          if (listing === null) return false;
          directories[portable(parent)] = listing;
        }
      }
      mkdirSync(directory, { recursive: true, mode: 0o700 });
      const target = entryPath(key), staged = `${target}.${process.pid}.${Date.now()}.tmp`;
      writeFileSync(staged, JSON.stringify({ version: TYPECHECK_CACHE_VERSION, files, directories }));
      renameSync(staged, target);
      return true;
    },
    /** Remove entries not used for two weeks. */
    prune(now = Date.now()) {
      let names = [];
      try { names = readdirSync(directory); } catch { return; }
      for (const name of names) {
        const path = join(directory, name);
        try { if (now - statSync(path).mtimeMs > maximumEntryAgeMilliseconds) rmSync(path, { force: true }); } catch { /* concurrent prune */ }
      }
    },
  };
}

/** Absolute file paths from `tsc --listFiles` output. */
export function listedTypeScriptFiles(stdout) {
  return stdout.split('\n').map((line) => line.trim()).filter((line) => isAbsolute(line));
}
