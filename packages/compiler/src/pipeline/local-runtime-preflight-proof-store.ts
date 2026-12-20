import { AsyncLocalStorage } from 'node:async_hooks';
import { constants, type Stats } from 'node:fs';
import { lstat, mkdir, open, opendir, realpath, rm } from 'node:fs/promises';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';

/** Positive lexical proofs that outlive one compiler owner. A proof names only
 * the checker identity, the module format and the artifact content digest; it
 * carries no path, source or result. The parser child still verifies the bytes
 * and repeats import resolution at the selected path on every request, so a
 * proof can only skip the lexical pass for content this checker already parsed.
 * The store is a disposable per-user cache: any doubt is a miss. */
const checkerPattern = /^[a-f0-9]{64}$/u;
const digestPattern = /^sha256:([a-f0-9]{64})$/u;
const formatPattern = /^(esm|commonjs)$/u;
/** Proofs kept per checker before the oldest are pruned. */
export const maximumPersistedPreflightProofs = 16_384;
/** Checker directories kept; older installs are pruned when a new one writes. */
const maximumCheckers = 4;
const owner = () => process.geteuid?.() ?? process.getuid?.();
const errno = (cause: unknown) => cause instanceof Error ? Object.getOwnPropertyDescriptor(cause, 'code')?.value : undefined;
const fixtureDirectory = new AsyncLocalStorage<string | null>();

/** Tests choose a disposable store, or `null` for none. */
export function withLocalRuntimePreflightProofDirectory<T>(path: string | null, run: () => Promise<T>): Promise<T> {
  return fixtureDirectory.run(path, run);
}

function defaultDirectory(): string {
  // @environment user XDG_CACHE_HOME
  const xdg = process.env.XDG_CACHE_HOME;
  const directory = process.platform === 'darwin' ? join(homedir(), 'Library', 'Caches')
    : xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.cache');
  return resolve(directory, 'archimancy', 'local', 'preflight-proofs');
}

function storeRoot(): string | undefined {
  const selected = fixtureDirectory.getStore();
  const root = selected === undefined ? defaultDirectory() : selected ?? undefined;
  return root && isAbsolute(root) && resolve(root) === root && owner() !== undefined ? root : undefined;
}

async function ownedDirectory(path: string): Promise<Stats> {
  const info = await lstat(path);
  if (!info.isDirectory() || info.uid !== owner() || (info.mode & 0o777) !== 0o700 || await realpath(path) !== path) {
    throw new Error('preflight proof store directory refused'); // caught below: a miss
  }
  return info;
}

const proofName = (format: string, digest: string) => {
  const match = digestPattern.exec(digest);
  return match && formatPattern.test(format) ? `${format}-${match[1]}` : undefined;
};

async function checkerDirectory(checker: string, create: boolean): Promise<string | undefined> {
  const root = storeRoot();
  if (!root || !checkerPattern.test(checker)) return undefined;
  try {
    if (create) {
      await mkdir(root, { recursive: true, mode: 0o700 });
      await ownedDirectory(dirname(root));
    }
    await ownedDirectory(root);
    const directory = join(root, checker);
    if (create) {
      try { await mkdir(directory, { mode: 0o700 }); }
      catch (cause) { if (errno(cause) !== 'EEXIST') throw cause; }
    }
    await ownedDirectory(directory);
    return directory;
  } catch { return undefined; }
}

async function isProof(path: string): Promise<boolean> {
  try {
    const info = await lstat(path);
    return info.isFile() && info.uid === owner() && (info.mode & 0o777) === 0o600 && info.size === 0;
  } catch { return false; }
}

/** The subset of `entries` this checker has already proved. */
export async function persistedLocalRuntimePreflightProofs(checker: string,
  entries: readonly { readonly format: string; readonly digest: string }[]): Promise<ReadonlySet<number>> {
  const directory = await checkerDirectory(checker, false);
  if (!directory) return new Set();
  const found = await Promise.all(entries.map(async ({ format, digest }) => {
    const name = proofName(format, digest);
    return name !== undefined && await isProof(join(directory, name));
  }));
  return new Set(found.flatMap((hit, index) => hit ? [index] : []));
}

/** Record proofs after the checker joined unchanged. Failures are ignored. */
export async function persistLocalRuntimePreflightProofs(checker: string,
  entries: readonly { readonly format: string; readonly digest: string }[]): Promise<void> {
  if (!entries.length) return;
  const directory = await checkerDirectory(checker, true);
  if (!directory) return;
  let created = 0;
  for (const { format, digest } of entries) {
    const name = proofName(format, digest);
    if (name === undefined) continue;
    try {
      const file = await open(join(directory, name), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      await file.close();
      created++;
    } catch { /* an existing or unwritable proof is not an error */ }
  }
  if (created) await prune(directory).catch(() => {});
}

async function entriesByAge(directory: string, kind: 'file' | 'directory') {
  const rows: { name: string; mtimeMs: number }[] = [];
  for await (const entry of await opendir(directory)) {
    if (kind === 'file' ? !entry.isFile() : !entry.isDirectory()) continue;
    try { rows.push({ name: entry.name, mtimeMs: (await lstat(join(directory, entry.name))).mtimeMs }); }
    catch { /* removed concurrently */ }
  }
  return rows.sort((a, b) => a.mtimeMs - b.mtimeMs);
}

async function prune(directory: string): Promise<void> {
  const proofs = await entriesByAge(directory, 'file');
  for (const row of proofs.slice(0, Math.max(0, proofs.length - maximumPersistedPreflightProofs))) {
    await rm(join(directory, row.name), { force: true });
  }
  const root = dirname(directory);
  const checkers = (await entriesByAge(root, 'directory')).filter(row => checkerPattern.test(row.name));
  for (const row of checkers.slice(0, Math.max(0, checkers.length - maximumCheckers))) {
    if (join(root, row.name) !== directory) await rm(join(root, row.name), { recursive: true, force: true });
  }
}
