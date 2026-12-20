import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { constants, type Stats } from 'node:fs';
import { chmod, copyFile, lstat, mkdir, mkdtemp, opendir, realpath, rename, rm, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { readOwnedArtifactCacheFile, withPrivateArtifactCacheWriter } from '../bundling/artifact-byte-cache-store.js';
import { observeLocalRuntimeGenerationFiles, type LocalRuntimeGenerationFileInventory } from './local-runtime-generation-inventory.js';

export type LocalCompileCacheRefusal = 'LOCAL_COMPILE_CACHE_ENTRY_CORRUPT' | 'LOCAL_COMPILE_CACHE_SOURCE_CHANGED'
  | 'LOCAL_COMPILE_CACHE_NONDETERMINISTIC' | 'LOCAL_COMPILE_CACHE_UNAVAILABLE';
const version = 'archimancy.localCompiledGeneration/v1alpha1';
const digestPattern = /^sha256:[a-f0-9]{64}$/u;
const entryPattern = /^[a-f0-9]{64}$/u;
const unavailable = 'LOCAL_COMPILE_CACHE_UNAVAILABLE';
const corrupt = 'LOCAL_COMPILE_CACHE_ENTRY_CORRUPT';
const nondeterministic = 'LOCAL_COMPILE_CACHE_NONDETERMINISTIC';
const maximumBytes = 4 * 1024 ** 3;
const maximumEntries = 6;
const maximumHeaderBytes = 16 * 1024 ** 2;
const errno = (cause: unknown) => cause instanceof Error && Object.getOwnPropertyDescriptor(cause, 'code')?.value;
const owner = () => process.geteuid?.() ?? process.getuid?.();
const fixtureDirectory = new AsyncLocalStorage<string>();

/** Compiler test fixtures keep their disposable stores with their other output. */
export function withLocalCompiledGenerationCacheDirectory<T>(path: string, run: () => Promise<T>): Promise<T> {
  return fixtureDirectory.run(path, run);
}

interface CacheHeader {
  readonly version: typeof version;
  readonly key: string;
  readonly inventoryDigest: string;
  readonly resultDigest: string;
  readonly bytes: number;
  readonly result: unknown;
}
function contentDigest(value: unknown): string {
  const encoded = JSON.stringify(value);
  if (encoded === undefined) throw new Error(corrupt);
  return `sha256:${createHash('sha256').update(encoded).digest('hex')}`;
}

function userCacheDirectory() {
  // @environment user XDG_CACHE_HOME: On Linux, an absolute path under which the compiler keeps its caches, in
  //   `archimancy/local/` (default `~/.cache`). macOS always uses `~/Library/Caches`.
  const xdg = process.env.XDG_CACHE_HOME;
  const directory = process.platform === 'darwin' ? join(homedir(), 'Library', 'Caches')
    : xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.cache');
  return resolve(directory, 'archimancy', 'local', 'generations');
}

async function ownedDirectory(path: string) {
  const info = await lstat(path);
  if (!info.isDirectory() || info.uid !== owner() || (info.mode & 0o777) !== 0o700
    || await realpath(path) !== path) throw new Error(unavailable);
  return info;
}

const sameIdentity = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.mode === b.mode;
async function quarantined(path: string): Promise<boolean> {
  try { await lstat(join(path, 'quarantined')); return true; }
  catch (cause) { if (errno(cause) === 'ENOENT') return false; throw cause; }
}

async function readHeader(directory: string, key: string): Promise<CacheHeader> {
  const bytes = await readOwnedArtifactCacheFile(join(directory, 'entry.json'), maximumHeaderBytes);
  const data: unknown = JSON.parse(bytes.toString('utf8'));
  if (!data || typeof data !== 'object' || Array.isArray(data) || Object.keys(data).length !== 6) throw new Error(corrupt);
  const storedVersion: unknown = Reflect.get(data, 'version'), storedKey: unknown = Reflect.get(data, 'key');
  const inventoryDigest: unknown = Reflect.get(data, 'inventoryDigest'), size: unknown = Reflect.get(data, 'bytes');
  const result: unknown = Reflect.get(data, 'result'), resultDigest: unknown = Reflect.get(data, 'resultDigest');
  if (storedVersion !== version || storedKey !== key || typeof inventoryDigest !== 'string' || !digestPattern.test(inventoryDigest)
    || typeof size !== 'number' || !Number.isSafeInteger(size) || size < 1 || size > maximumBytes || !Object.hasOwn(data, 'result')
    || typeof resultDigest !== 'string' || resultDigest !== contentDigest(result)) {
    throw new Error(corrupt);
  }
  return { version, key, inventoryDigest, resultDigest, bytes: size, result };
}

async function copyGeneration(source: string, destination: string, inventory: LocalRuntimeGenerationFileInventory) {
  for (const directory of inventory.directories) {
    if (!directory.path) continue;
    const path = join(destination, directory.path);
    await mkdir(path, { mode: directory.mode });
    if ((directory.mode & process.umask()) !== 0) await chmod(path, directory.mode);
  }
  for (const file of inventory.files) {
    await copyFile(join(source, file.path), join(destination, file.path), constants.COPYFILE_EXCL | constants.COPYFILE_FICLONE);
  }
}

/** The installed compiler owns this disposable store. An entry is only DATA
 * until the caller re-proves the current source and lowers fresh workloads. */
export function createLocalCompiledGenerationCache(root = fixtureDirectory.getStore() ?? userCacheDirectory()) {
  const inventory = (path: string, bytes: number) => observeLocalRuntimeGenerationFiles(path,
    { maximumEntries: 16_384, maximumBytes: bytes, maximumDepth: 32 });
  const directory = async () => {
    if (!isAbsolute(root) || resolve(root) !== root || owner() === undefined) throw new Error(unavailable);
    await mkdir(root, { recursive: true, mode: 0o700 });
    await ownedDirectory(dirname(root));
    return ownedDirectory(root);
  };
  const retire = async (path: string) => {
    await ownedDirectory(path);
    const scratch = await mkdtemp(join(root, '.retire-'));
    try { await rename(path, join(scratch, 'entry')); }
    finally { await rm(scratch, { recursive: true, force: true }); }
  };
  return Object.freeze({
    async restore(key: string, target: string, maximumEntryBytes: number, assertSourceCurrent?: () => Promise<boolean>): Promise<
      { readonly state: 'hit'; readonly result: unknown } | { readonly state: 'miss'; readonly code?: LocalCompileCacheRefusal }> {
      if (!digestPattern.test(key)) return { state: 'miss', code: unavailable };
      let store: Stats;
      try { store = await directory(); await ownedDirectory(target); }
      catch { return { state: 'miss', code: unavailable }; }
      const entry = join(root, key.slice(7));
      let original: Stats;
      try { original = await ownedDirectory(entry); }
      catch (cause) { return errno(cause) === 'ENOENT' ? { state: 'miss' } : { state: 'miss', code: corrupt }; }
      try {
        if (await quarantined(entry)) return { state: 'miss', code: nondeterministic };
        const source = join(entry, 'generation'), header = await readHeader(entry, key);
        if (header.bytes > maximumEntryBytes) return { state: 'miss', code: unavailable };
        const expected = await inventory(source, maximumEntryBytes);
        if (header.inventoryDigest !== expected.digest || header.bytes !== expected.logicalBytes) throw new Error(corrupt);
        await copyGeneration(source, target, expected);
        if ((await inventory(target, maximumEntryBytes)).digest !== expected.digest) throw new Error(corrupt);
        // Reprove source after the potentially long copy. The caller owns
        // this prospective directory and discards it on any refusal.
        if (assertSourceCurrent && !await assertSourceCurrent().catch(() => false)) {
          return { state: 'miss', code: 'LOCAL_COMPILE_CACHE_SOURCE_CHANGED' };
        }
        if (!sameIdentity(store, await ownedDirectory(root)) || !sameIdentity(original, await ownedDirectory(entry))) throw new Error(corrupt);
        const current = await readHeader(entry, key);
        if (current.inventoryDigest !== header.inventoryDigest || current.resultDigest !== header.resultDigest) throw new Error(corrupt);
        if (await quarantined(entry)) return { state: 'miss', code: nondeterministic };
        return { state: 'hit', result: header.result };
      } catch { return { state: 'miss', code: corrupt }; }
    },
    async publish(key: string, source: string, maximumEntryBytes: number, result: unknown, repair = false): Promise<LocalCompileCacheRefusal | undefined> {
      if (!digestPattern.test(key)) return unavailable;
      try {
        const store = await directory();
        const observed = await inventory(source, Math.min(maximumEntryBytes, maximumBytes));
        const header: CacheHeader = { version, key, inventoryDigest: observed.digest, bytes: observed.logicalBytes,
          resultDigest: contentDigest(result), result };
        const encoded = JSON.stringify(header);
        if (Buffer.byteLength(encoded) > maximumHeaderBytes || observed.logicalBytes < 1) return unavailable;
        return await withPrivateArtifactCacheWriter(root, async (): Promise<LocalCompileCacheRefusal | undefined> => {
          if (!sameIdentity(store, await ownedDirectory(root))) return unavailable;
          const entry = join(root, key.slice(7));
          const previous = await ownedDirectory(entry).then(() => readHeader(entry, key)).catch(() => undefined);
          const previousBytes = previous && repair ? await inventory(join(entry, 'generation'), maximumEntryBytes).catch(() => undefined) : undefined;
          if (previous && (!repair || previousBytes?.digest === previous.inventoryDigest)) {
            if (previous.inventoryDigest === observed.digest && previous.resultDigest === header.resultDigest) return;
            await writeFile(join(entry, 'quarantined'), '\n', { flag: 'wx', mode: 0o600 }).catch(cause => { if (errno(cause) !== 'EEXIST') throw cause; });
            return nondeterministic;
          }
          // A removed entry racing a reader is a normal miss. Unknown or
          // interrupted entries stay private and withhold publication.
          const entries: { path: string; time: number; bytes: number }[] = [];
          let damagedEntry: string | undefined;
          let count = 0;
          for await (const member of await opendir(root)) {
            if (member.name === '.write-lock') continue;
            if (!entryPattern.test(member.name) || ++count > maximumEntries) return unavailable;
            const path = join(root, member.name), info = await ownedDirectory(path);
            if (path === entry) { damagedEntry = path; continue; }
            const stored = await readHeader(path, `sha256:${member.name}`).catch(() => undefined);
            const overhead = (await lstat(join(path, 'entry.json')).catch(() => undefined))?.size ?? 0;
            entries.push({ path, time: info.mtimeMs, bytes: (stored?.bytes ?? maximumBytes) + overhead });
          }
          if (damagedEntry) await retire(damagedEntry);
          entries.sort((a, b) => a.time - b.time || a.path.localeCompare(b.path));
          let bytes = entries.reduce((total, item) => total + item.bytes, observed.logicalBytes + Buffer.byteLength(encoded));
          while (entries.length >= maximumEntries || bytes > maximumBytes) {
            const oldest = entries.shift();
            if (!oldest) return unavailable;
            await retire(oldest.path);
            bytes -= oldest.bytes;
          }
          const stage = await mkdtemp(join(root, '.entry-'));
          let published = false;
          try {
            const generation = join(stage, 'generation');
            await mkdir(generation, { mode: 0o700 });
            await copyGeneration(source, generation, observed);
            if ((await inventory(generation, maximumEntryBytes)).digest !== observed.digest) return corrupt;
            await writeFile(join(stage, 'entry.json'), encoded, { flag: 'wx', mode: 0o600 });
            if (!sameIdentity(store, await ownedDirectory(root))) return unavailable;
            await rename(stage, entry);
            published = true;
          } finally {
            if (!published) await rm(stage, { recursive: true, force: true }).catch(() => {});
          }
          return undefined;
        });
      } catch { return unavailable; }
    },
  });
}
