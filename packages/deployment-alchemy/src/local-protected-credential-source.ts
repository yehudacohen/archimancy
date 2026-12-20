// Internal primitive for native credential projection; the byte reader is not a public API.
import { randomUUID } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { type FileHandle, lstat, open, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, resolve, sep } from 'node:path';

export interface LocalProtectedCredentialReference {
  readonly apiVersion: 'v1';
  readonly kind: 'Secret';
  readonly namespace: string;
  readonly name: string;
  readonly key: string;
}
interface ParentIdentity {
  readonly device: string;
  readonly inode: string;
  readonly uid: string;
  readonly gid: string;
  readonly mode: string;
}
interface FileIdentity extends ParentIdentity {
  readonly links: string;
  readonly size: string;
  readonly modifiedNs: string;
  readonly changedNs: string;
}
export interface LocalProtectedCredentialSource {
  readonly apiVersion: 'archimancy.localProtectedCredentialSource/v1alpha1';
  /** Random nonsecret observation revision; never derived from credential bytes. */
  readonly revision: string;
  readonly reference: LocalProtectedCredentialReference;
  /** One `NAME=value` entry of an env-format file; absent means the whole file is the value. */
  readonly entry?: string;
  readonly identity: {
    readonly path: string;
    readonly parent: ParentIdentity;
    readonly file: FileIdentity;
  };
}
/** Metadata of one protected env-format credential file. It holds no entry names or values. */
export interface LocalProtectedCredentialFile {
  readonly apiVersion: 'archimancy.localProtectedCredentialFile/v1alpha1';
  readonly identity: LocalProtectedCredentialSource['identity'];
}
const issued = new WeakMap<object, LocalProtectedCredentialSource>();
const maximumBytes = 64 * 1024;
const entryNames = /^[A-Za-z_][A-Za-z0-9_]*$/u;
function failure(code: string): Error {
  return new Error('LOCAL_PROTECTED_CREDENTIAL_SOURCE_' + code);
}
/** Names an entry or line number, never a value. */
function entryFailure(code: 'ENTRY_MISSING' | 'ENTRY_DUPLICATE' | 'ENTRY_EMPTY' | 'FORMAT_INVALID', detail: string): Error {
  return Object.assign(new Error('LOCAL_PROTECTED_CREDENTIAL_SOURCE_' + code + ': ' + detail),
    { code: 'LOCAL_PROTECTED_CREDENTIAL_SOURCE_' + code });
}
function entryName(value: unknown): string {
  if (typeof value !== 'string' || !entryNames.test(value)) throw failure('ENTRY_INVALID');
  return value;
}

/**
 * Selects one entry of an env-format credential file: `NAME=value` lines,
 * optional `export `, blank lines and `#` comments; a value in matching
 * single or double quotes is unquoted, otherwise trimmed. No escapes,
 * interpolation or inline comments. A malformed line, a repeated or missing
 * entry, or an empty value refuses by name or line number.
 */
export function localProtectedCredentialEntryValue(text: string, entry: string): string {
  let found: string | undefined;
  const lines = text.split('\n');
  for (let index = 0; index < lines.length; index++) {
    const line = (lines[index] ?? '').replace(/\r$/u, '').trim();
    if (!line || line.startsWith('#')) continue;
    const body = line.startsWith('export ') ? line.slice(7).trimStart() : line;
    const equals = body.indexOf('=');
    const name = equals < 0 ? '' : body.slice(0, equals).trim();
    if (!entryNames.test(name)) throw entryFailure('FORMAT_INVALID', 'line ' + (index + 1));
    if (name !== entry) continue;
    if (found !== undefined) throw entryFailure('ENTRY_DUPLICATE', entry);
    const raw = body.slice(equals + 1).trim();
    found = raw.length >= 2 && (raw[0] === '"' || raw[0] === "'") && raw.endsWith(raw[0]) ? raw.slice(1, -1) : raw;
  }
  if (found === undefined) throw entryFailure('ENTRY_MISSING', entry);
  if (!found) throw entryFailure('ENTRY_EMPTY', entry);
  return found;
}
function fields(value: unknown, expected: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw failure('INVALID');
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) throw failure('INVALID');
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).some(key => typeof key !== 'string')
    || Object.keys(descriptors).sort().join(',') !== [...expected].sort().join(',')
    || Object.values(descriptors).some(descriptor => !Object.hasOwn(descriptor, 'value')
      || descriptor.get || descriptor.set || !descriptor.enumerable)) throw failure('INVALID');
  return Object.fromEntries(Object.entries(descriptors).map(([key, descriptor]) => [key, descriptor.value]));
}
function reference(value: unknown): LocalProtectedCredentialReference {
  const snapshot = fields(value, ['apiVersion', 'kind', 'namespace', 'name', 'key']);
  if (snapshot.apiVersion !== 'v1' || snapshot.kind !== 'Secret'
    || typeof snapshot.namespace !== 'string' || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(snapshot.namespace)
    || snapshot.namespace.length > 63
    || typeof snapshot.name !== 'string' || snapshot.name.length > 253
    || snapshot.name.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(label) || label.length > 63)
    || typeof snapshot.key !== 'string' || !/^[A-Za-z0-9._-]{1,253}$/u.test(snapshot.key)) throw failure('REFERENCE_INVALID');
  return Object.freeze({ apiVersion: 'v1', kind: 'Secret', namespace: snapshot.namespace,
    name: snapshot.name, key: snapshot.key });
}
function path(value: unknown): string {
  if (typeof value !== 'string' || !isAbsolute(value) || resolve(value) !== value
    || value === sep || /[\0\r\n]/u.test(value)) throw failure('PATH_INVALID');
  return value;
}
function owner(): bigint {
  const uid = process.getuid?.();
  if (uid === undefined || !Number.isSafeInteger(uid) || uid < 0) throw failure('OWNER_UNAVAILABLE');
  return BigInt(uid);
}
function parentIdentity(stat: BigIntStats): ParentIdentity {
  return Object.freeze({ device: String(stat.dev), inode: String(stat.ino), uid: String(stat.uid),
    gid: String(stat.gid), mode: String(stat.mode) });
}
function fileIdentity(stat: BigIntStats): FileIdentity {
  return Object.freeze({ ...parentIdentity(stat), links: String(stat.nlink), size: String(stat.size),
    modifiedNs: String(stat.mtimeNs), changedNs: String(stat.ctimeNs) });
}
function equal(left: ParentIdentity | FileIdentity, right: ParentIdentity | FileIdentity): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}
function assertFile(stat: BigIntStats, uid: bigint): void {
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1n || stat.size < 0n || stat.size > BigInt(maximumBytes)) {
    throw failure('FILE_INVALID');
  }
  if ((stat.mode & 0o7777n) !== 0o600n || stat.uid !== uid) throw failure('FILE_MODE_INVALID');
}
async function parent(pathname: string, uid: bigint,
  current: () => Promise<void>): Promise<ParentIdentity> {
  await current();
  const stat = await lstat(pathname, { bigint: true });
  await current();
  if (!stat.isDirectory() || stat.isSymbolicLink() || (stat.mode & 0o7777n) !== 0o700n || stat.uid !== uid) {
    throw failure('PARENT_INVALID');
  }
  const canonical = await realpath(pathname);
  await current();
  if (canonical !== pathname) throw failure('PARENT_INVALID');
  return parentIdentity(stat);
}
async function inspect(handle: FileHandle, pathname: string, uid: bigint,
  current: () => Promise<void>): Promise<FileIdentity> {
  await current();
  const descriptor = await handle.stat({ bigint: true });
  await current();
  assertFile(descriptor, uid);
  const named = await lstat(pathname, { bigint: true });
  await current();
  assertFile(named, uid);
  const canonical = await realpath(pathname);
  await current();
  if (canonical !== pathname || !equal(fileIdentity(descriptor), fileIdentity(named))) throw failure('FILE_CHANGED');
  return fileIdentity(descriptor);
}

const typedCaptureFailures = new Set(['PARENT_INVALID', 'FILE_INVALID', 'FILE_MODE_INVALID', 'PARENT_CHANGED', 'FILE_CHANGED']
  .map(code => 'LOCAL_PROTECTED_CREDENTIAL_SOURCE_' + code));
/** Metadata only: opens without reading. `typed` keeps the custody failure code. */
async function observe(pathname: string, uid: bigint, typed: boolean): Promise<LocalProtectedCredentialSource['identity']> {
  const current = async () => {};
  let handle: FileHandle | undefined;
  let result: LocalProtectedCredentialSource['identity'] | undefined;
  let failed = false, cause: unknown;
  try {
    const before = await parent(dirname(pathname), uid, current);
    handle = await open(pathname, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const file = await inspect(handle, pathname, uid, current);
    if (!equal(before, await parent(dirname(pathname), uid, current))) throw failure('PARENT_CHANGED');
    if (!equal(file, await inspect(handle, pathname, uid, current))) throw failure('FILE_CHANGED');
    result = Object.freeze({ path: pathname, parent: before, file });
  } catch (error) {
    failed = true;
    cause = typed && error instanceof Error && typedCaptureFailures.has(error.message) ? new Error(error.message)
      : typed && error instanceof Error && Reflect.get(error, 'code') === 'ENOENT' ? failure('FILE_MISSING')
        : failure('CAPTURE_INVALID');
  } finally {
    if (handle) {
      try { await handle.close(); }
      catch { if (!failed) { failed = true; cause = failure('CLOSE_FAILED'); } }
    }
  }
  if (failed) throw cause;
  if (!result) throw failure('CAPTURE_INVALID');
  return result;
}

/** Metadata only: never invokes read/readFile or reads credential contents. */
export async function captureLocalProtectedCredentialSource(input: {
  readonly reference: LocalProtectedCredentialReference;
  readonly path: string;
  readonly entry?: string;
}): Promise<LocalProtectedCredentialSource> {
  // Capture closed plain-data inputs synchronously before the first await.
  const snapshot = fields(input, input && typeof input === 'object' && Object.hasOwn(input, 'entry')
    ? ['reference', 'path', 'entry'] : ['reference', 'path']);
  const selected = reference(snapshot.reference), pathname = path(snapshot.path), uid = owner();
  const entry = snapshot.entry === undefined ? undefined : entryName(snapshot.entry);
  const identity = await observe(pathname, uid, false);
  const result: LocalProtectedCredentialSource = Object.freeze({ apiVersion: 'archimancy.localProtectedCredentialSource/v1alpha1',
    revision: randomUUID(), reference: selected, ...(entry === undefined ? {} : { entry }), identity });
  issued.set(result, result);
  return result;
}

const files = new WeakSet<object>();
const fileEntries = new WeakMap<object, Map<string, LocalProtectedCredentialSource>>();
/**
 * Metadata only, like a source capture. Refuses with a typed code: PATH_INVALID,
 * PARENT_INVALID (parent not an owned 0700 directory), FILE_MISSING,
 * FILE_MODE_INVALID (not owner-only 0600), FILE_INVALID (not one regular file
 * of at most 64 KiB).
 */
export async function captureLocalProtectedCredentialFile(input: { readonly path: string }): Promise<LocalProtectedCredentialFile> {
  const snapshot = fields(input, ['path']);
  const pathname = path(snapshot.path), uid = owner();
  const result: LocalProtectedCredentialFile = Object.freeze({ apiVersion: 'archimancy.localProtectedCredentialFile/v1alpha1',
    identity: await observe(pathname, uid, true) });
  files.add(result);
  return result;
}

/** @internal Metadata origin only. */
export function isLocalProtectedCredentialFile(file: unknown): file is LocalProtectedCredentialFile {
  return Boolean(file && typeof file === 'object' && files.has(file));
}

/** Re-observes the file's custody; a changed file refuses rather than becoming a new generation. */
export async function assertLocalProtectedCredentialFile(file: unknown): Promise<LocalProtectedCredentialFile> {
  if (!isLocalProtectedCredentialFile(file)) throw failure('UNISSUED');
  const observed = await observe(file.identity.path, owner(), true);
  if (JSON.stringify(observed) !== JSON.stringify(file.identity)) throw failure('CHANGED');
  return file;
}

/**
 * The source for one declared credential read from an entry of a captured
 * file. Pure and memoized per reference and entry, so one file capture keeps
 * one revision per credential across generations.
 */
export function localProtectedCredentialFileEntry(file: unknown, input: {
  readonly reference: LocalProtectedCredentialReference;
  readonly entry: string;
}): LocalProtectedCredentialSource {
  if (!isLocalProtectedCredentialFile(file)) throw failure('UNISSUED');
  const snapshot = fields(input, ['reference', 'entry']);
  const selected = reference(snapshot.reference), entry = entryName(snapshot.entry);
  const key = JSON.stringify([selected, entry]);
  let entries = fileEntries.get(file);
  if (!entries) { entries = new Map(); fileEntries.set(file, entries); }
  const prior = entries.get(key);
  if (prior) return prior;
  const result: LocalProtectedCredentialSource = Object.freeze({ apiVersion: 'archimancy.localProtectedCredentialSource/v1alpha1',
    revision: randomUUID(), reference: selected, entry, identity: file.identity });
  issued.set(result, result); entries.set(key, result);
  return result;
}

/** @internal Metadata origin only; no byte read or mutation authority. */
export function localProtectedCredentialSourceMetadata(source: unknown): LocalProtectedCredentialSource | undefined {
  if (!source || typeof source !== 'object') return undefined;
  const captured = issued.get(source);
  return captured === source ? captured : undefined;
}

/** Metadata-only re-admission check; a JSON clone never becomes source authority. */
export async function assertLocalProtectedCredentialSource(source: unknown): Promise<LocalProtectedCredentialSource> {
  if (!source || typeof source !== 'object') throw failure('UNISSUED');
  const captured = issued.get(source);
  if (!captured || captured !== source) throw failure('UNISSUED');
  const observed = await captureLocalProtectedCredentialSource({ reference: captured.reference, path: captured.identity.path,
    ...(captured.entry === undefined ? {} : { entry: captured.entry }) });
  if (JSON.stringify(observed.identity) !== JSON.stringify(captured.identity)) throw failure('CHANGED');
  return captured;
}

/** Reads only with the existing root's currentness callback; no default lease or byte accessor. */
export async function readLocalProtectedCredentialSource(source: unknown,
  assertCurrent: () => Promise<void>): Promise<string> {
  if (!source || typeof source !== 'object') throw failure('UNISSUED');
  const captured = issued.get(source);
  if (!captured || captured !== source) throw failure('UNISSUED');
  return readCapturedPrivateFile(captured, assertCurrent);
}

async function readCapturedPrivateFile(captured: Pick<LocalProtectedCredentialSource, 'identity' | 'entry'>,
  assertCurrent: () => Promise<void>): Promise<string> {
  if (typeof assertCurrent !== 'function') throw failure('CURRENT_REQUIRED');
  let authorityFailure: { readonly cause: unknown } | undefined;
  const current = async () => {
    // Sticky authority loss cannot be hidden by a later successful callback.
    if (authorityFailure) throw authorityFailure.cause;
    try { await assertCurrent(); }
    catch (cause) { authorityFailure = { cause }; throw cause; }
  };
  let handle: FileHandle | undefined;
  let value: string | undefined;
  let failed = false, cause: unknown;
  try {
    await current();
    const uid = owner(), pathname = captured.identity.path;
    if (!equal(captured.identity.parent, await parent(dirname(pathname), uid, current))) throw failure('PARENT_CHANGED');
    await current();
    handle = await open(pathname, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    await current();
    const before = await inspect(handle, pathname, uid, current);
    if (!equal(captured.identity.file, before)) throw failure('FILE_CHANGED');
    // A fixed upper bound remains safe even if the source grows during read.
    const bytes = Buffer.alloc(maximumBytes + 1);
    let count = 0;
    while (count < bytes.length) {
      await current();
      const result = await handle.read(bytes, count, bytes.length - count, count);
      await current();
      if (result.bytesRead === 0) break;
      count += result.bytesRead;
    }
    if (count > maximumBytes) throw failure('SIZE_INVALID');
    const after = await inspect(handle, pathname, uid, current);
    if (!equal(before, after) || BigInt(count) !== BigInt(captured.identity.file.size)
      || !equal(captured.identity.parent, await parent(dirname(pathname), uid, current))) throw failure('FILE_CHANGED');
    // No trim, fallback, repair, generation, or source deletion. Empty stays empty.
    value = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, count));
    await current();
  } catch {
    failed = true; cause = authorityFailure ? authorityFailure.cause : failure('READ_INVALID');
  } finally {
    if (handle) {
      try { await handle.close(); }
      catch { if (!failed) { failed = true; cause = failure('CLOSE_FAILED'); } }
    }
  }
  if (failed) throw cause;
  // Re-prove named custody after awaited close, under the same root lease.
  try {
    await current();
    const named = await lstat(captured.identity.path, { bigint: true });
    await current();
    assertFile(named, owner());
    if (!equal(captured.identity.file, fileIdentity(named))
      || await realpath(captured.identity.path) !== captured.identity.path) throw failure('FILE_CHANGED');
    await current();
    if (!equal(captured.identity.parent, await parent(dirname(captured.identity.path), owner(), current))) {
      throw failure('PARENT_CHANGED');
    }
    await current();
  } catch { throw authorityFailure ? authorityFailure.cause : failure('READ_INVALID'); }
  if (value === undefined) throw failure('READ_INVALID');
  // Parsed only after custody is re-proved; its refusals name the entry, never a value.
  return captured.entry === undefined ? value : localProtectedCredentialEntryValue(value, captured.entry);
}

/** @internal Managed native artifact metadata; no authored SecretRef or public byte accessor. */
export interface LocalNativePrivateFileSource { readonly requestedPath: string; readonly identity: LocalProtectedCredentialSource['identity'] }
const nativeFiles = new WeakSet<object>();
export async function captureLocalNativePrivateFileSource(pathname: string,
  assertCurrent: () => Promise<void>): Promise<LocalNativePrivateFileSource> {
  const requestedPath = path(pathname), uid = owner();
  await assertCurrent(); const named = await lstat(requestedPath, { bigint: true });
  await assertCurrent(); assertFile(named, uid);
  const selected = await realpath(requestedPath); await assertCurrent();
  const before = await parent(dirname(selected), uid, assertCurrent);
  const handle = await open(selected, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let file: FileIdentity;
  try {
    file = await inspect(handle, selected, uid, assertCurrent);
    if (!equal(before, await parent(dirname(selected), uid, assertCurrent))
      || !equal(file, await inspect(handle, selected, uid, assertCurrent))) throw failure('FILE_CHANGED');
  } finally { await handle.close(); }
  await assertCurrent();
  const result = Object.freeze({ requestedPath, identity: Object.freeze({ path: selected, parent: before, file }) });
  await assertNativeName(result, assertCurrent); nativeFiles.add(result); return result;
}
async function assertNativeName(source: LocalNativePrivateFileSource, current: () => Promise<void>): Promise<void> {
  await current(); const named = await lstat(source.requestedPath, { bigint: true });
  await current(); assertFile(named, owner());
  if (!equal(fileIdentity(named), source.identity.file) || await realpath(source.requestedPath) !== source.identity.path) throw failure('FILE_CHANGED');
  await current();
}
export async function readLocalNativePrivateFileSource(source: LocalNativePrivateFileSource,
  assertCurrent: () => Promise<void>): Promise<string> {
  if (!nativeFiles.has(source)) return Promise.reject(failure('UNISSUED'));
  await assertNativeName(source, assertCurrent);
  const value = await readCapturedPrivateFile(source, assertCurrent);
  await assertNativeName(source, assertCurrent); return value;
}
