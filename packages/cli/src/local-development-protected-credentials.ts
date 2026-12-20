/** CLI host input only. This does not read protected credential bodies. */
import { constants, type BigIntStats } from 'node:fs';
import { lstat, open, realpath, type FileHandle } from 'node:fs/promises';
import { basename, dirname, isAbsolute, resolve } from 'node:path';
import { captureApiLocalNativeProtectedCredentialSource, type ApiLocalNativeProtectedCredentialSource } from '@archimancy/server/local-native-operation-api';

const maximumManifestBytes = 1024 * 1024;
const maximumSources = 64;
const prefix = 'LOCAL_DEVELOPMENT_PROTECTED_CREDENTIAL_';
function failure(code: 'MANIFEST_INVALID' | 'MANIFEST_CHANGED' | 'SOURCE_REFUSED' | 'MANIFEST_CLOSE_FAILED' | 'CANCELLED'): Error {
  return new Error(prefix + code);
}
function record(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw failure('MANIFEST_INVALID');
  const prototype = Object.getPrototypeOf(value), descriptors = Object.getOwnPropertyDescriptors(value);
  if ((prototype !== Object.prototype && prototype !== null)
    || Reflect.ownKeys(value).some(key => typeof key !== 'string')
    || Object.keys(descriptors).sort().join(',') !== [...keys].sort().join(',')
    || Object.values(descriptors).some(item => !Object.hasOwn(item, 'value') || item.get || item.set || !item.enumerable)) throw failure('MANIFEST_INVALID');
  return Object.fromEntries(Object.entries(descriptors).map(([key, item]) => [key, item.value]));
}
function reference(value: unknown): ApiLocalNativeProtectedCredentialSource['reference'] {
  const data = record(value, ['apiVersion', 'kind', 'namespace', 'name', 'key']);
  const { namespace, name, key } = data;
  // Prefilter only; the existing capture API remains the source issuer and
  // independently validates the exact reference and actual file custody.
  if (data.apiVersion !== 'v1' || data.kind !== 'Secret'
    || typeof namespace !== 'string' || namespace.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(namespace)
    || typeof name !== 'string' || name.length > 253
    || name.split('.').some(part => part.length > 63 || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(part))
    || typeof key !== 'string' || !/^[A-Za-z0-9._-]{1,253}$/u.test(key)) throw failure('MANIFEST_INVALID');
  return Object.freeze({ apiVersion: 'v1', kind: 'Secret', namespace, name, key });
}
function selections(value: unknown, profile: string) {
  const data = record(value, ['apiVersion', 'profile', 'sources']);
  if (data.apiVersion !== 'archimancy.localProtectedCredentialSources/v1alpha1' || data.profile !== profile
    || !Array.isArray(data.sources) || data.sources.length < 1 || data.sources.length > maximumSources) throw failure('MANIFEST_INVALID');
  const refs = new Set<string>(), paths = new Set<string>();
  return Object.freeze(data.sources.map(value => {
    const data = record(value, ['reference', 'path']), selected = reference(data.reference), path = data.path;
    if (typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path || path.length > 4096 || /[\0\r\n]/u.test(path)) throw failure('MANIFEST_INVALID');
    const key = JSON.stringify(selected);
    if (refs.has(key) || paths.has(path)) throw failure('MANIFEST_INVALID');
    refs.add(key); paths.add(path);
    return Object.freeze({ reference: selected, path });
  }));
}
function identity(value: BigIntStats): string {
  return [value.dev, value.ino, value.uid, value.gid, value.mode, value.nlink, value.size, value.mtimeNs, value.ctimeNs].join(':');
}
function validFile(value: BigIntStats, uid: bigint): void {
  if (!value.isFile() || value.isSymbolicLink() || value.uid !== uid || (value.mode & 0o7777n) !== 0o600n
    || value.nlink !== 1n || value.size < 0n || value.size > BigInt(maximumManifestBytes)) throw failure('MANIFEST_INVALID');
}
async function parent(path: string, uid: bigint): Promise<string> {
  const name = dirname(path), value = await lstat(name, { bigint: true });
  if (!value.isDirectory() || value.isSymbolicLink() || value.uid !== uid || (value.mode & 0o7777n) !== 0o700n
    || await realpath(name) !== name) throw failure('MANIFEST_INVALID');
  return [value.dev, value.ino, value.uid, value.gid, value.mode].join(':');
}
async function current(path: string, handle: FileHandle, expected: string, expectedParent: string, uid: bigint): Promise<void> {
  const opened = await handle.stat({ bigint: true }), named = await lstat(path, { bigint: true });
  validFile(opened, uid); validFile(named, uid);
  if (identity(opened) !== expected || identity(named) !== expected || await realpath(path) !== path
    || await parent(path, uid) !== expectedParent) throw failure('MANIFEST_CHANGED');
}

/** @internal One explicit nonsecret manifest, bound to the already selected
 * profile. No ambient lookup, secret bytes, graph writes, controller or effects.
 * Metadata capture may precede a lease; actual credential reads stay with the
 * existing selected API issuer/currentness-governed reader. */
export async function captureLocalDevelopmentProtectedCredentialSources(input: {
  readonly path: string; readonly profile: string; readonly signal?: AbortSignal;
}): Promise<readonly ApiLocalNativeProtectedCredentialSource[]> {
  const { path, profile, signal } = input, owner = process.getuid?.();
  const active = () => { if (signal?.aborted) throw failure('CANCELLED'); };
  active();
  if (typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path || /[\0\r\n]/u.test(path)
    || /^\.env(?:\.|$)/iu.test(basename(path)) || typeof profile !== 'string' || !profile.trim()
    || owner === undefined || !Number.isSafeInteger(owner) || owner < 0) throw failure('MANIFEST_INVALID');
  const uid = BigInt(owner);
  let handle: FileHandle | undefined, result: readonly ApiLocalNativeProtectedCredentialSource[] | undefined;
  let expected: string | undefined, expectedParent: string | undefined, problem: Error | undefined;
  try {
    expectedParent = await parent(path, uid); active();
    const named = await lstat(path, { bigint: true }); validFile(named, uid); expected = identity(named);
    active(); handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    await current(path, handle, expected, expectedParent, uid);
    const chunks: Buffer[] = []; let count = 0;
    for (;;) {
      const bytes = Buffer.alloc(Math.min(64 * 1024, maximumManifestBytes + 1 - count));
      const read = await handle.read(bytes, 0, bytes.length, null);
      if (!read.bytesRead) break;
      count += read.bytesRead;
      if (count > maximumManifestBytes) throw failure('MANIFEST_INVALID');
      chunks.push(bytes.subarray(0, read.bytesRead));
    }
    if (BigInt(count) !== named.size) throw failure('MANIFEST_CHANGED');
    await current(path, handle, expected, expectedParent, uid);
    active();
    const decoded: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(Buffer.concat(chunks, count)));
    const selected = selections(decoded, profile); // Validate complete shape/profile/collisions BEFORE any source capture.
    const captured: ApiLocalNativeProtectedCredentialSource[] = [];
    for (const source of selected) {
      active();
      try { captured.push(await captureApiLocalNativeProtectedCredentialSource(source)); }
      catch { throw failure('SOURCE_REFUSED'); }
      active(); await current(path, handle, expected, expectedParent, uid);
    }
    result = Object.freeze(captured);
  } catch (cause) {
    let message: unknown;
    try { if (cause && typeof cause === 'object') message = Object.getOwnPropertyDescriptor(cause, 'message')?.value; } catch { /* No error coercion. */ }
    problem = typeof message === 'string' && ['MANIFEST_INVALID', 'MANIFEST_CHANGED', 'SOURCE_REFUSED', 'CANCELLED'].some(code => message === prefix + code)
      ? new Error(message) : failure('MANIFEST_INVALID');
  } finally {
    if (handle) try { await handle.close(); } catch { problem ??= failure('MANIFEST_CLOSE_FAILED'); }
  }
  if (problem) throw problem;
  active();
  if (!result || !expected || !expectedParent) throw failure('MANIFEST_INVALID');
  try {
    const named = await lstat(path, { bigint: true }); validFile(named, uid);
    if (identity(named) !== expected || await realpath(path) !== path || await parent(path, uid) !== expectedParent) throw failure('MANIFEST_CHANGED');
  } catch { throw failure('MANIFEST_CHANGED'); }
  active(); return result;
}
