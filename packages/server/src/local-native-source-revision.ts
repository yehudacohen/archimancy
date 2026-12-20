import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { isProxy } from 'node:util/types';

export interface ApiLocalNativeSourceRevisionRequest {
  /** Entrypoint in an already built project with an independently installed Bun lockfile. */
  readonly preparedEntrypoint: string;
}

export interface ApiLocalNativeSourceInstallOptions extends ApiLocalNativeSourceRevisionRequest {
  readonly servingEntrypoint: string;
  readonly bunExecutable: string;
  readonly signal?: AbortSignal;
}

export interface LocalNativeSourceRevision {
  readonly entrypoint: string;
  assertCurrent(): Promise<void>;
}

const invalid = () => new Error('LOCAL_APPLICATION_PREPARED_SOURCE_INVALID');
const changed = () => new Error('LOCAL_APPLICATION_PREPARED_SOURCE_CHANGED');

export function captureLocalNativeSourceRevisionRequest(input: unknown): string {
  if (!input || typeof input !== 'object' || isProxy(input)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(input)) || Reflect.ownKeys(input).length !== 1) throw invalid();
  const field = Object.getOwnPropertyDescriptor(input, 'preparedEntrypoint');
  const value: unknown = field && field.enumerable && Object.hasOwn(field, 'value') ? field.value : undefined;
  return canonicalPath(value);
}

function canonicalPath(value: unknown): string {
  if (typeof value !== 'string' || value.length > 32_768 || !isAbsolute(value)
    || resolve(value) !== value || value === sep || /[\0\r\n]/u.test(value)) throw invalid();
  return value;
}

async function observeSource(entrypoint: string, resolveWorkspaceRoot: (entrypoint: string) => string) {
  const source = await lstat(entrypoint);
  if (!source.isFile() || await realpath(entrypoint) !== entrypoint) throw invalid();
  const root = resolveWorkspaceRoot(entrypoint);
  const manifests = await Promise.all(['package.json', 'bun.lock'].map(name => manifestDigest(join(root, name))));
  return { root, manifests };
}

export async function captureLocalNativeSourceRevision(entrypoint: string,
  resolveWorkspaceRoot: (entrypoint: string) => string): Promise<LocalNativeSourceRevision> {
  const observe = async () => {
    const { root, manifests } = await observeSource(entrypoint, resolveWorkspaceRoot);
    const modules = join(root, 'node_modules');
    const installation = await lstat(modules, { bigint: true });
    if (!installation.isDirectory() || await realpath(modules) !== modules || installation.uid !== BigInt(process.geteuid?.() ?? -1)) throw invalid();
    return [root, String(installation.dev), String(installation.ino), String(installation.mtimeNs), String(installation.ctimeNs), ...manifests];
  };
  const original = await observe().catch(() => { throw invalid(); });
  const assertCurrent = async () => {
    const actual = await observe().catch(() => { throw changed(); });
    if (actual.some((value, index) => value !== original[index])) throw changed();
  };
  return Object.freeze({ entrypoint, assertCurrent });
}

export async function installLocalNativeSourceRevision(
  options: ApiLocalNativeSourceInstallOptions,
  resolveWorkspaceRoot: (entrypoint: string) => string,
): Promise<ApiLocalNativeSourceRevisionRequest> {
  const entrypoint = canonicalPath(options.preparedEntrypoint);
  const incumbent = canonicalPath(options.servingEntrypoint);
  const bun = canonicalPath(options.bunExecutable);
  const signal = options.signal;
  const cancelled = () => new Error('LOCAL_APPLICATION_PREPARED_SOURCE_INSTALL_CANCELLED');
  const failed = () => new Error('LOCAL_APPLICATION_PREPARED_SOURCE_INSTALL_FAILED');
  if (signal?.aborted) throw cancelled();
  const servingRoot = resolveWorkspaceRoot(incumbent);
  const before = await observeSource(entrypoint, resolveWorkspaceRoot).catch(() => { throw invalid(); });
  const { root } = before;
  if (root === servingRoot || root.startsWith(servingRoot + sep) || servingRoot.startsWith(root + sep)) throw invalid();
  // Reserve this fresh installation before Bun runs. A previous or concurrent
  // installation may still serve an older generation.
  await mkdir(join(root, 'node_modules'), { mode: 0o700 }).catch(() => { throw failed(); });
  if (signal?.aborted) throw cancelled();
  const env = Object.fromEntries(['HOME', 'PATH', 'TMPDIR', 'TMP', 'TEMP', 'XDG_CACHE_HOME', 'BUN_INSTALL_CACHE_DIR']
    .map(name => [name, process.env[name]]));
  await new Promise<void>((resolve, reject) => {
    const child = spawn(bun, ['--no-env-file', 'install', '--frozen-lockfile', '--prefer-offline'],
      { cwd: root, env, stdio: 'ignore', signal });
    // Listen until close even after an abort or launch error so the installer
    // cannot outlive the returned preparation result.
    child.on('error', () => {});
    child.once('close', code => {
      if (signal?.aborted) reject(cancelled());
      else if (code !== 0) reject(failed());
      else resolve();
    });
  });
  const after = await observeSource(entrypoint, resolveWorkspaceRoot).catch(() => { throw changed(); });
  if (after.root !== root || after.manifests.some((digest, index) => digest !== before.manifests[index])) throw changed();
  await captureLocalNativeSourceRevision(entrypoint, resolveWorkspaceRoot);
  if (signal?.aborted) throw cancelled();
  return Object.freeze({ preparedEntrypoint: entrypoint });
}

async function manifestDigest(path: string): Promise<string> {
  const fd = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await fd.stat({ bigint: true });
    if (!before.isFile() || before.size > 16n * 1024n * 1024n || before.uid !== BigInt(process.geteuid?.() ?? -1)) throw invalid();
    const bytes = Buffer.alloc(Number(before.size));
    let position = 0;
    while (position < bytes.length) {
      const { bytesRead } = await fd.read(bytes, position, bytes.length - position, position);
      if (!bytesRead) throw changed();
      position += bytesRead;
    }
    const after = await lstat(path, { bigint: true });
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size
      || before.mtimeNs !== after.mtimeNs || before.ctimeNs !== after.ctimeNs) throw changed();
    return createHash('sha256').update(bytes).digest('hex');
  } finally { await fd.close(); }
}
