import { isCompilerMemoryObservationCheck, type LocalRuntimeCompilerMemoryObservationFailure } from './local-runtime-compiler-memory-observation.js';
// Private numeric diagnostics only; never an artifact, credential or effect grant.
import { constants } from 'node:fs';
import { type FileHandle, lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute, join, resolve, sep } from 'node:path';
import { performance } from 'node:perf_hooks';
import { isProxy } from 'node:util/types';

export const LOCAL_RUNTIME_COMPILER_MEMORY_DIAGNOSTIC_API_VERSION = 'archimancy.localRuntimeCompilerMemoryDiagnostic/v1alpha1';
export type LocalRuntimeCompilerMemoryDiagnosticCode = 'LOCAL_RUNTIME_COMPILER_GROUP_MEMORY_EXCEEDED'
  | 'LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE';
export interface LocalRuntimeCompilerMemoryDiagnostic {
  readonly apiVersion: typeof LOCAL_RUNTIME_COMPILER_MEMORY_DIAGNOSTIC_API_VERSION;
  readonly code: LocalRuntimeCompilerMemoryDiagnosticCode;
  readonly nonce: string;
  readonly binding: string;
  readonly processId: number;
  readonly maximumBytes: number;
  readonly observedBytes: number;
  readonly observationFailure?: LocalRuntimeCompilerMemoryObservationFailure;
}
export interface LocalRuntimeCompilerMemoryDiagnosticExpectation {
  readonly nonce: string;
  readonly binding: string;
  readonly processId: number;
  readonly maximumBytes: number;
}
const maximumFileBytes = 2048, timeoutMs = 250;
interface Budget { readonly deadline: number; expired: boolean; }
function current(budget: Budget): boolean { return !budget.expired && performance.now() < budget.deadline; }
function fields(value: unknown, keys: readonly string[]): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || isProxy(value) || Array.isArray(value)
    || Object.getPrototypeOf(value) !== Object.prototype) return undefined;
  const own = Reflect.ownKeys(value);
  if (own.length !== keys.length || own.some(key => typeof key !== 'string' || !keys.includes(key))) return undefined;
  const result: Record<string, unknown> = {};
  for (const key of keys) {
    const field = Object.getOwnPropertyDescriptor(value, key);
    if (!field?.enumerable || !Object.hasOwn(field, 'value')) return undefined;
    result[key] = field.value;
  }
  return result;
}
function expectation(value: unknown): LocalRuntimeCompilerMemoryDiagnosticExpectation | undefined {
  const data = fields(value, ['nonce', 'binding', 'processId', 'maximumBytes']);
  if (!data || typeof data.nonce !== 'string' || !/^[a-f0-9]{64}$/u.test(data.nonce)
    || typeof data.binding !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(data.binding)
    || typeof data.processId !== 'number' || !Number.isSafeInteger(data.processId) || data.processId <= 1
    || typeof data.maximumBytes !== 'number' || !Number.isSafeInteger(data.maximumBytes) || data.maximumBytes <= 0) return undefined;
  return Object.freeze({ nonce: data.nonce, binding: data.binding, processId: data.processId, maximumBytes: data.maximumBytes });
}
function safeNonnegative(value: unknown): value is number { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0; }
function record(value: unknown): LocalRuntimeCompilerMemoryDiagnostic | undefined {
  const extra = value && typeof value === 'object' && !isProxy(value) && Object.hasOwn(value, 'observationFailure');
  const data = fields(value, ['apiVersion', 'code', 'nonce', 'binding', 'processId', 'maximumBytes', 'observedBytes', ...(extra ? ['observationFailure'] : [])]);
  if (!data || data.apiVersion !== LOCAL_RUNTIME_COMPILER_MEMORY_DIAGNOSTIC_API_VERSION
    || (data.code !== 'LOCAL_RUNTIME_COMPILER_GROUP_MEMORY_EXCEEDED' && data.code !== 'LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE')
    || typeof data.observedBytes !== 'number' || !Number.isSafeInteger(data.observedBytes) || data.observedBytes < 0) return undefined;
  const expected = expectation({ nonce: data.nonce, binding: data.binding, processId: data.processId, maximumBytes: data.maximumBytes });
  if (!expected || (data.code === 'LOCAL_RUNTIME_COMPILER_GROUP_MEMORY_EXCEEDED' && data.observedBytes <= expected.maximumBytes)
    || (data.code === 'LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE' && data.observedBytes !== 0)) return undefined;
  let observationFailure: LocalRuntimeCompilerMemoryObservationFailure | undefined;
  if (extra) {
    const failure = fields(data.observationFailure, ['check', 'firstCheck', 'consecutiveUnavailableSamples', 'unavailableForMs', 'completedSamples', 'activeBuildCount']);
    if (data.code !== 'LOCAL_RUNTIME_COMPILER_MEMORY_OBSERVATION_UNAVAILABLE' || !failure
      || !isCompilerMemoryObservationCheck(failure.check) || !isCompilerMemoryObservationCheck(failure.firstCheck)
      || !safeNonnegative(failure.consecutiveUnavailableSamples) || !safeNonnegative(failure.unavailableForMs)
      || !safeNonnegative(failure.completedSamples) || !safeNonnegative(failure.activeBuildCount)) return undefined;
    observationFailure = Object.freeze({ check: failure.check, firstCheck: failure.firstCheck,
      consecutiveUnavailableSamples: failure.consecutiveUnavailableSamples, unavailableForMs: failure.unavailableForMs,
      completedSamples: failure.completedSamples, activeBuildCount: failure.activeBuildCount });
  }
  return Object.freeze({ apiVersion: LOCAL_RUNTIME_COMPILER_MEMORY_DIAGNOSTIC_API_VERSION, code: data.code, ...expected, observedBytes: data.observedBytes,
    ...(observationFailure ? { observationFailure } : {}) });
}
function currentUid(): bigint {
  const uid = process.getuid?.(); if (typeof uid !== 'number' || !Number.isSafeInteger(uid) || uid < 0) throw new Error('MEMORY_DIAGNOSTIC_ROOT_UNAVAILABLE');
  return BigInt(uid);
}
function ownedRoot(root: string): boolean {
  return typeof root === 'string' && root.length <= 32768 && isAbsolute(root) && resolve(root) === root
    && root !== sep && !/[\0\r\n]/u.test(root) && typeof process.getuid === 'function';
}
function pathFor(root: string, nonce: string): string { return join(root, '.local-runtime-compiler-memory-' + nonce + '.json'); }
async function directory(root: string, budget: Budget): Promise<FileHandle | undefined> {
  if (!ownedRoot(root) || !current(budget) || await realpath(root) !== root || !current(budget)) return undefined;
  const handle = await open(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let retained = false;
  try {
    if (!current(budget)) return undefined;
    const metadata = await handle.stat({ bigint: true });
    const named = await lstat(root, { bigint: true });
    if (!current(budget) || !metadata.isDirectory() || !named.isDirectory() || named.isSymbolicLink()
      || (metadata.mode & 0o7777n) !== 0o700n || metadata.uid !== currentUid()
      || metadata.dev !== named.dev || metadata.ino !== named.ino || named.uid !== metadata.uid || named.mode !== metadata.mode) return undefined;
    retained = true; return handle;
  } finally {
    // Keep the descriptor only on a successful return; late handles are closed.
    if (!retained) await handle.close().catch(() => {});
  }
}
async function sameRoot(root: string, handle: FileHandle, budget: Budget): Promise<boolean> {
  if (!current(budget)) return false;
  const pinned = await handle.stat({ bigint: true }), named = await lstat(root, { bigint: true });
  return current(budget) && named.isDirectory() && !named.isSymbolicLink() && (named.mode & 0o7777n) === 0o700n
    && named.uid === currentUid() && named.dev === pinned.dev && named.ino === pinned.ino
    && await realpath(root) === root && current(budget);
}
async function bounded<T>(fallback: T, use: (budget: Budget) => Promise<T>): Promise<T> {
  const budget: Budget = { deadline: performance.now() + timeoutMs, expired: false };
  let timer: ReturnType<typeof setTimeout> | undefined;
  const work = Promise.resolve().then(() => use(budget)).catch(() => fallback);
  try {
    return await Promise.race([work, new Promise<T>(resolve => {
      timer = setTimeout(() => { budget.expired = true; resolve(fallback); }, timeoutMs);
    })]);
  } finally { budget.expired = true; if (timer) clearTimeout(timer); }
}

/** Best-effort 250 ms sink. A timeout may leave only a partial owned diagnostic;
 * there is no overwrite, repair, foreign deletion or authority publication. */
export async function writeLocalRuntimeCompilerMemoryDiagnostic(root: string, value: LocalRuntimeCompilerMemoryDiagnostic): Promise<boolean> {
  return bounded(false, async budget => {
    const checked = record(value);
    if (!checked || !ownedRoot(root)) return false;
    const bytes = Buffer.from(JSON.stringify(checked) + '\n');
    if (bytes.byteLength > maximumFileBytes) return false;
    let parent: FileHandle | undefined, handle: FileHandle | undefined;
    try {
      parent = await directory(root, budget);
      if (!parent || !current(budget)) return false;
      handle = await open(pathFor(root, checked.nonce), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600);
      if (!current(budget) || !await sameRoot(root, parent, budget)) return false;
      const metadata = await handle.stat({ bigint: true });
      if (!current(budget) || !metadata.isFile() || (metadata.mode & 0o7777n) !== 0o600n || metadata.nlink !== 1n
        || metadata.uid !== currentUid() || metadata.size !== 0n) return false;
      let offset = 0;
      while (offset < bytes.byteLength) {
        if (!current(budget)) return false;
        const written = await handle.write(bytes, offset, bytes.byteLength - offset, null);
        if (!written.bytesWritten) return false; offset += written.bytesWritten;
      }
      if (!current(budget)) return false;
      await handle.sync();
      const after = await handle.stat({ bigint: true }), named = await lstat(pathFor(root, checked.nonce), { bigint: true });
      if (!current(budget) || after.dev !== metadata.dev || after.ino !== metadata.ino || after.uid !== metadata.uid
        || after.mode !== metadata.mode || after.nlink !== 1n || after.size !== BigInt(bytes.byteLength)
        || named.isSymbolicLink() || named.dev !== after.dev || named.ino !== after.ino || named.mode !== after.mode
        || named.uid !== after.uid || named.nlink !== after.nlink || named.size !== after.size) return false;
      return current(budget) && await sameRoot(root, parent, budget);
    } finally { await handle?.close().catch(() => {}); await parent?.close().catch(() => {}); }
  });
}

/** Parent diagnostic read after its own child failure/join. Missing, malformed,
 * stale, foreign or delayed IO returns undefined; it never supplies a grant. */
export async function readLocalRuntimeCompilerMemoryDiagnostic(root: string, value: LocalRuntimeCompilerMemoryDiagnosticExpectation): Promise<LocalRuntimeCompilerMemoryDiagnostic | undefined> {
  return bounded<LocalRuntimeCompilerMemoryDiagnostic | undefined>(undefined, async budget => {
    const expected = expectation(value);
    if (!expected || !ownedRoot(root)) return undefined;
    let parent: FileHandle | undefined, handle: FileHandle | undefined;
    try {
      parent = await directory(root, budget);
      if (!parent || !current(budget)) return undefined;
      const path = pathFor(root, expected.nonce);
      handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      if (!current(budget) || !await sameRoot(root, parent, budget)) return undefined;
      const before = await handle.stat({ bigint: true });
      if (!current(budget) || !before.isFile() || (before.mode & 0o7777n) !== 0o600n || before.uid !== currentUid()
        || before.nlink !== 1n || before.size > BigInt(maximumFileBytes)) return undefined;
      const buffer = Buffer.alloc(maximumFileBytes + 1); let count = 0;
      while (count < buffer.byteLength) {
        if (!current(budget)) return undefined;
        const read = await handle.read(buffer, count, buffer.byteLength - count, null);
        if (!read.bytesRead) break; count += read.bytesRead;
      }
      if (count > maximumFileBytes || BigInt(count) !== before.size || !current(budget)) return undefined;
      const after = await handle.stat({ bigint: true }), named = await lstat(path, { bigint: true });
      const same = (left: typeof before, right: typeof before) => left.dev === right.dev && left.ino === right.ino && left.mode === right.mode
        && left.uid === right.uid && left.gid === right.gid && left.nlink === right.nlink && left.size === right.size
        && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
      if (!current(budget) || !same(before, after) || !same(after, named) || named.isSymbolicLink()
        || await realpath(path) !== path || !await sameRoot(root, parent, budget)) return undefined;
      const checked = record(JSON.parse(buffer.subarray(0, count).toString('utf8')));
      if (!checked || checked.nonce !== expected.nonce || checked.binding !== expected.binding
        || checked.processId !== expected.processId || checked.maximumBytes !== expected.maximumBytes || !current(budget)) return undefined;
      return checked;
    } finally { await handle?.close().catch(() => {}); await parent?.close().catch(() => {}); }
  });
}
