import { type ChildProcess, spawn } from 'node:child_process';
import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash, randomBytes } from 'node:crypto';
import { isAbsolute } from 'node:path';
import { availableParallelism, totalmem } from 'node:os';
import { snapshotGeneratedRuntimeModuleMembers } from './local-runtime-module-members.js';
import { fileURLToPath } from 'node:url';
import { isProxy } from 'node:util/types';
import { maximumPreflightBatchInputs as maximumBatchInputs, maximumPreflightBatchDescriptorBytes as maximumBatchDescriptorBytes,
  maximumPreflightBatchProcessingMs as maximumBatchMs } from './local-runtime-preflight-batch-limits.js';
import { DEFAULT_LOCAL_RUNTIME_PREFLIGHT_HOST_POLICY, resolveLocalRuntimePreflightHostPolicy } from './local-runtime-preflight-host-policy.js';
import { recordPreflightBatchTiming, type LocalRuntimePreflightTiming } from './compilation-observation.js';
import type { LocalRuntimePreflightObservedImport } from './local-runtime-preflight-core.js';
import { localRuntimePreflightCheckerIdentity } from './local-runtime-preflight-checker.js';
import { persistedLocalRuntimePreflightProofs, persistLocalRuntimePreflightProofs } from './local-runtime-preflight-proof-store.js';

export const PREFLIGHT_PROTOCOL_VERSION = 'archimancy.localRuntimePreflightProcess/v1alpha1';
// typecast: Fixed refusal-code literals form the finite private IPC protocol.
export const PREFLIGHT_REFUSAL_CODES = ['LOCAL_RUNTIME_ENTRYPOINT_INVALID', 'LOCAL_RUNTIME_ENTRYPOINT_CHANGED',
  'LOCAL_RUNTIME_ENTRYPOINT_MODULE_FORMAT_UNSUPPORTED', 'LOCAL_RUNTIME_ENTRYPOINT_SYNTAX_INVALID',
  'LOCAL_RUNTIME_ENTRYPOINT_UNBOUND_GENERATED_BINDING',
  'LOCAL_RUNTIME_ENTRYPOINT_IMPORT_UNRESOLVED'] as const;
export type LocalRuntimePreflightRefusalCode = typeof PREFLIGHT_REFUSAL_CODES[number];
export interface LocalRuntimePreflightInput {
  readonly workload: string;
  readonly source: string;
  readonly digest: string;
  readonly moduleFormat?: 'esm' | 'commonjs';
  readonly validation?: 'syntax-and-bytes' | 'bytes-only';
  readonly expectedBytes?: number;
  readonly importRoot?: string;
  readonly allowedExternalFiles?: readonly string[];
  /** Exact digest-checked generated ESM table; constrains every relative import. */
  readonly allowedModuleFiles?: readonly string[];
  /** Authored entrypoint established by the Local compiler owner. */
  readonly nativePackageOwner?: string;
}
export interface LocalRuntimePreflightProcessRequest {
  readonly apiVersion: typeof PREFLIGHT_PROTOCOL_VERSION;
  readonly nonce: string;
  readonly binding: string;
  readonly input: LocalRuntimePreflightInput;
}
export type LocalRuntimePreflightProcessReply = {
  readonly apiVersion: typeof PREFLIGHT_PROTOCOL_VERSION; readonly nonce: string; readonly binding: string;
} & ({ readonly ok: true } | { readonly ok: false; readonly code: LocalRuntimePreflightRefusalCode; readonly specifier?: string });
export interface LocalRuntimePreflightProcessPolicy { readonly timeoutMs: number; readonly heapMiB: number; }
const defaultPolicy: LocalRuntimePreflightProcessPolicy = DEFAULT_LOCAL_RUNTIME_PREFLIGHT_HOST_POLICY;
const retirementMs = 5000, termGraceMs = 250;
const maximumPreflightLanes = 8, minimumMembersPerLane = 4, threadsPerPreflightLane = 2;
let slots: Promise<void> = Promise.resolve();
let retirementUnconfirmed = false;
const ownedFailures = new WeakSet<Error>();
const ownerCancellationFailures = new WeakSet<object>();
const ownerCancellation = new AsyncLocalStorage<AbortSignal>();
// Remember successful lexical checks after the parser group joins. The same
// compiler owner can reuse them across new artifact placements, and the
// per-user proof store carries them to later owners with the same checker
// (an exact revert, a restart, another fresh root). The child still verifies
// bytes and repeats import resolution at the selected path.
const preflightProofs = new WeakMap<AbortSignal, Set<string>>();
const preflightObservedImports = new WeakMap<AbortSignal, Map<string, readonly LocalRuntimePreflightObservedImport[]>>();
const maximumPreflightProofs = 4096;
const maximumObservedImports = 512;
const observedImportKinds = new Set(['import-statement', 'dynamic-import', 'require-call', 'require-resolve']);
const preflightSyntaxProofKey = (input: LocalRuntimePreflightInput, checker: string) =>
  `${checker}:${input.moduleFormat ?? 'esm'}:${input.digest}`;
function rememberPreflightProofs(
  owner: AbortSignal,
  entries: readonly { readonly key: string; readonly observedImports?: readonly LocalRuntimePreflightObservedImport[] }[],
): void {
  if (!entries.length || owner.aborted) return;
  let cache = preflightProofs.get(owner);
  if (!cache) { cache = new Set(); preflightProofs.set(owner, cache); }
  let importsCache = preflightObservedImports.get(owner);
  if (!importsCache) { importsCache = new Map(); preflightObservedImports.set(owner, importsCache); }
  for (const { key, observedImports } of entries) {
    cache.delete(key); cache.add(key);
    if (observedImports !== undefined) {
      importsCache.delete(key);
      importsCache.set(key, observedImports);
    }
    if (cache.size > maximumPreflightProofs) {
      const oldest = cache.values().next().value;
      if (oldest !== undefined) {
        cache.delete(oldest);
        importsCache.delete(oldest);
      }
    }
  }
}

const exitSignals = ['SIGABRT', 'SIGTERM', 'SIGKILL', 'SIGSEGV', 'SIGINT', 'SIGHUP', 'SIGQUIT', 'SIGBUS', 'SIGILL', 'SIGFPE', 'SIGTRAP'];
interface ProcessFailureMetadata { readonly inputIndex?: number; readonly exitCode?: number; readonly signal?: string | null; readonly retirementCheck?: 'identity' | 'group-probe' | 'signal-send' | 'deadline'; readonly errno?: 'EPERM' | 'ESRCH' | 'EINVAL' | 'EACCES' | 'unknown'; }

type ProcessFailure = 'LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID' | 'LOCAL_RUNTIME_PREFLIGHT_POLICY_INVALID'
  | 'LOCAL_RUNTIME_PREFLIGHT_RUNTIME_UNSUPPORTED' | 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_UNAVAILABLE'
  | 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_TIMEOUT' | 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_PROTOCOL_INVALID'
  | 'LOCAL_RUNTIME_PREFLIGHT_PROCESS_EXITED' | 'LOCAL_RUNTIME_PREFLIGHT_RETIREMENT_UNCONFIRMED'
  | 'LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED';
function failure(code: ProcessFailure | LocalRuntimePreflightRefusalCode, metadata: ProcessFailureMetadata = {}, specifier?: string): Error {
  const error = Object.assign(new Error(code), { code, ...metadata });
  if (specifier !== undefined) Object.defineProperty(error, 'specifier', { value: specifier, enumerable: false });
  ownedFailures.add(error);
  if (code === 'LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED') ownerCancellationFailures.add(error);
  return error;
}
/** @internal Exact negative identity only; copied codes/messages and foreign
 * errors cannot claim the original preflight owner's cancellation. */
export function isLocalRuntimePreflightOwnerCancellation(cause: unknown): boolean {
  return typeof cause === 'object' && cause !== null && ownerCancellationFailures.has(cause);
}
/** @internal Original API compiler owner only. Negative cancellation is never
 * serialized, a graph/env selector, a child identity or permission to skip join. */
export function withLocalRuntimePreflightOwner<T>(signal: AbortSignal | undefined, use: () => Promise<T>): Promise<T> {
  const enclosing = ownerCancellation.getStore();
  const selected = signal && enclosing && signal !== enclosing
    ? AbortSignal.any([enclosing, signal]) : signal ?? enclosing;
  return selected ? ownerCancellation.run(selected, async () => {
    assertLocalRuntimePreflightOwnerCurrent();
    const result = await use();
    assertLocalRuntimePreflightOwnerCurrent(); return result;
  }) : use();
}
export function assertLocalRuntimePreflightOwnerCurrent(): void {
  if (ownerCancellation.getStore()?.aborted) throw failure('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
}
function killErrno(cause: unknown): NonNullable<ProcessFailureMetadata['errno']> {
  const code = cause && typeof cause === 'object' ? Reflect.get(cause, 'code') : undefined;
  return code === 'EPERM' || code === 'ESRCH' || code === 'EINVAL' || code === 'EACCES' ? code : 'unknown';
}
function fields(value: unknown): Record<string, unknown> | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== Object.prototype && prototype !== null) return undefined;
  const descriptors = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).some(key => typeof key !== 'string')
    || Object.values(descriptors).some(field => !Object.hasOwn(field, 'value') || !field.enumerable)) return undefined;
  return Object.fromEntries(Object.entries(descriptors).map(([key, field]) => [key, field.value]));
}
function pathname(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 32768 && isAbsolute(value) && !/[\0\r\n]/u.test(value);
}
export function isLocalRuntimePreflightRefusalCode(value: unknown): value is LocalRuntimePreflightRefusalCode {
  return typeof value === 'string' && PREFLIGHT_REFUSAL_CODES.some(code => code === value);
}
function externalFiles(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) return undefined;
  const descriptors = Object.getOwnPropertyDescriptors(value), lengthField = Object.getOwnPropertyDescriptor(value, 'length');
  const length: unknown = lengthField && Object.hasOwn(lengthField, 'value') ? lengthField.value : undefined;
  if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0 || length > 4096
    || lengthField?.enumerable !== false || Reflect.ownKeys(value).length !== length + 1) return undefined;
  const copied: string[] = [];
  for (let index = 0; index < length; index++) {
    const field = descriptors[String(index)], item: unknown = field && Object.hasOwn(field, 'value') ? field.value : undefined;
    if (!field?.enumerable || !pathname(item)) return undefined;
    copied.push(item);
  }
  return Object.freeze(copied);
}
/** Supplier-owned immutable descriptor; no source bytes or executable callback crosses IPC. */
export function snapshotLocalRuntimePreflightInput(value: unknown): LocalRuntimePreflightInput {
  const input = fields(value), allowed = input?.allowedExternalFiles === undefined ? undefined : externalFiles(input.allowedExternalFiles);
  const modules = input?.allowedModuleFiles === undefined ? undefined : snapshotGeneratedRuntimeModuleMembers(input.allowedModuleFiles, input.importRoot, input.source);
  if (!input || Object.keys(input).some(key => !['workload', 'source', 'digest', 'moduleFormat', 'validation', 'expectedBytes', 'importRoot', 'allowedExternalFiles', 'allowedModuleFiles', 'nativePackageOwner'].includes(key))
    || typeof input.workload !== 'string' || input.workload.length > 4096 || !pathname(input.source)
    || typeof input.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(input.digest)
    || (input.moduleFormat !== undefined && input.moduleFormat !== 'esm' && input.moduleFormat !== 'commonjs')
    || (input.validation !== undefined && input.validation !== 'syntax-and-bytes' && input.validation !== 'bytes-only')
    || (input.expectedBytes !== undefined && (typeof input.expectedBytes !== 'number' || !Number.isSafeInteger(input.expectedBytes) || input.expectedBytes < 0))
    || (input.importRoot !== undefined && !pathname(input.importRoot))
    || (input.allowedExternalFiles !== undefined && allowed === undefined)
    || (input.nativePackageOwner !== undefined && (!modules || !pathname(input.nativePackageOwner)))
    || (input.allowedModuleFiles !== undefined && (!modules || input.validation !== undefined
      || input.moduleFormat === 'commonjs' || input.allowedExternalFiles !== undefined))) throw failure('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
  const snapshot = Object.freeze({ workload: input.workload, source: input.source, digest: input.digest,
    moduleFormat: input.moduleFormat ?? 'esm',
    ...(input.validation === undefined ? {} : { validation: input.validation }),
    ...(input.expectedBytes === undefined ? {} : { expectedBytes: input.expectedBytes }),
    ...(input.importRoot === undefined ? {} : { importRoot: input.importRoot }),
    ...(allowed === undefined ? {} : { allowedExternalFiles: allowed }),
    ...(input.nativePackageOwner === undefined ? {} : { nativePackageOwner: input.nativePackageOwner }),
    ...(modules === undefined ? {} : { allowedModuleFiles: modules }) });
  if (Buffer.byteLength(JSON.stringify(snapshot)) > 1024 * 1024) throw failure('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
  return snapshot;
}
export function localRuntimePreflightBinding(input: LocalRuntimePreflightInput): string {
  return `sha256:${createHash('sha256').update(JSON.stringify(snapshotLocalRuntimePreflightInput(input))).digest('hex')}`;
}
/** Closed data codec used by the supplier entrypoint before reading any requested file. */
export function readLocalRuntimePreflightProcessRequest(value: unknown): LocalRuntimePreflightProcessRequest | undefined {
  try {
    const request = fields(value);
    if (!request || Object.keys(request).length !== 4 || request.apiVersion !== PREFLIGHT_PROTOCOL_VERSION
      || typeof request.nonce !== 'string' || !/^[a-f0-9]{64}$/u.test(request.nonce)
      || typeof request.binding !== 'string') return undefined;
    const input = snapshotLocalRuntimePreflightInput(request.input);
    if (request.binding !== localRuntimePreflightBinding(input)) return undefined;
    return Object.freeze({ apiVersion: PREFLIGHT_PROTOCOL_VERSION, nonce: request.nonce, binding: request.binding, input });
  } catch { return undefined; }
}
function readReply(value: unknown, request: LocalRuntimePreflightProcessRequest): LocalRuntimePreflightProcessReply | undefined {
  const reply = fields(value);
  if (!reply || reply.apiVersion !== request.apiVersion || reply.nonce !== request.nonce || reply.binding !== request.binding) return undefined;
  if (reply.ok === true && Object.keys(reply).length === 4) return { apiVersion: request.apiVersion, nonce: request.nonce, binding: request.binding, ok: true };
  if (reply.ok !== false || !isLocalRuntimePreflightRefusalCode(reply.code)
    || Object.keys(reply).some(key => !['apiVersion', 'nonce', 'binding', 'ok', 'code', 'specifier'].includes(key))
    || (reply.specifier !== undefined && (typeof reply.specifier !== 'string' || reply.specifier.length > 256
      || /[^A-Za-z0-9._:/@+?-]/u.test(reply.specifier)))) return undefined;
  return { apiVersion: request.apiVersion, nonce: request.nonce, binding: request.binding, ok: false, code: reply.code,
    ...(reply.specifier === undefined ? {} : { specifier: reply.specifier }) };
}
function policySnapshot(value: unknown): LocalRuntimePreflightProcessPolicy {
  try { return resolveLocalRuntimePreflightHostPolicy(value); }
  catch { throw failure('LOCAL_RUNTIME_PREFLIGHT_POLICY_INVALID'); }
}
function beforeDeadline<T>(work: Promise<T>, deadline: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const remaining = deadline - performance.now();
    if (remaining <= 0) { reject(failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_TIMEOUT')); return; }
    const timer = setTimeout(() => reject(failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_TIMEOUT')), Math.ceil(remaining));
    void work.then(value => { clearTimeout(timer); if (performance.now() >= deadline) reject(failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_TIMEOUT')); else resolve(value); },
      cause => { clearTimeout(timer); reject(cause); });
  });
}
async function reserve(deadline: number): Promise<() => void> {
  let release: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; });
  const previous = slots;
  slots = previous.then(() => held);
  const signal = ownerCancellation.getStore();
  if (!signal) {
    try { await beforeDeadline(previous, deadline); return release; }
    catch (cause) { release(); throw cause; }
  }
  // The cancelled placeholder releases without ever invoking a spawn callback;
  // later reservations still respect the original preceding owner's join.
  return new Promise<() => void>((resolve, reject) => {
    let settled = false;
    const cancelled = () => {
      if (settled) return;
      settled = true; signal.removeEventListener('abort', cancelled);
      release(); reject(failure('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED'));
    };
    signal.addEventListener('abort', cancelled, { once: true });
    void beforeDeadline(previous, deadline).then(() => {
      if (settled) return;
      if (signal.aborted) { cancelled(); return; }
      settled = true; signal.removeEventListener('abort', cancelled); resolve(release);
    }, cause => {
      if (settled) return;
      settled = true; signal.removeEventListener('abort', cancelled); release(); reject(cause);
    });
    if (signal.aborted) cancelled();
  });
}
function groupPresent(pid: number): boolean {
  try { process.kill(-pid, 0); return true; }
  catch (cause) { if (cause && typeof cause === 'object' && Reflect.get(cause, 'code') === 'ESRCH') return false;
    throw failure('LOCAL_RUNTIME_PREFLIGHT_RETIREMENT_UNCONFIRMED', { retirementCheck: 'group-probe', errno: killErrno(cause) }); }
}
function signalGroup(pid: number, signal: 'SIGTERM' | 'SIGKILL'): void {
  try { process.kill(-pid, signal); }
  catch (cause) { if (!cause || typeof cause !== 'object' || Reflect.get(cause, 'code') !== 'ESRCH') throw failure('LOCAL_RUNTIME_PREFLIGHT_RETIREMENT_UNCONFIRMED', { retirementCheck: 'signal-send', errno: killErrno(cause) }); }
}
async function retire(child: ChildProcess, closed: () => boolean): Promise<void> {
  const deadline = performance.now() + retirementMs, pid = child.pid;
  if (pid !== undefined && (!Number.isSafeInteger(pid) || pid <= 1 || pid === process.pid)) throw failure('LOCAL_RUNTIME_PREFLIGHT_RETIREMENT_UNCONFIRMED', { retirementCheck: 'identity' });
  let unconfirmed: Error | undefined;
  const remember = (cause: unknown) => { unconfirmed = cause instanceof Error && ownedFailures.has(cause) ? cause
    : failure('LOCAL_RUNTIME_PREFLIGHT_RETIREMENT_UNCONFIRMED', { errno: killErrno(cause) }); };
  const joined = () => {
    if (!closed()) return false;
    if (pid === undefined) return true;
    try { return !groupPresent(pid); } catch (cause) { remember(cause); return false; }
  };
  const signal = (kind: 'SIGTERM' | 'SIGKILL') => {
    if (pid !== undefined) { try { signalGroup(pid, kind); } catch (cause) { remember(cause); } }
  };
  // A permission response is presence-unconfirmed, never absence. It may race
  // macOS terminal-group reaping; retain errno and retry the strict proof until
  // the deadline. Only actual child close plus ESRCH may release the scope.
  if (joined()) return;
  signal('SIGTERM');
  const termDeadline = Math.min(deadline, performance.now() + termGraceMs);
  while (performance.now() < termDeadline && !joined()) await new Promise(resolve => setTimeout(resolve, 10));
  if (joined()) return;
  signal('SIGKILL');
  while (performance.now() < deadline && !joined()) await new Promise(resolve => setTimeout(resolve, 10));
  if (!joined()) throw unconfirmed ?? failure('LOCAL_RUNTIME_PREFLIGHT_RETIREMENT_UNCONFIRMED', { retirementCheck: 'deadline' });
}
/** Internal prototype: one V8-heap-bounded Node process/group, never an application execution or provider grant.
 * heapMiB bounds V8 old space, not total RSS/native allocations. Group retirement covers parser helpers.
 * internalEntryUrl is a supplier/test seam and must not be forwarded from an authoring/API request. */
export async function runIsolatedLocalRuntimePreflight(
  input: LocalRuntimePreflightInput,
  policy: LocalRuntimePreflightProcessPolicy = defaultPolicy,
  internalEntryUrl?: URL,
): Promise<void> {
  const snapshot = snapshotLocalRuntimePreflightInput(input), selected = policySnapshot(policy);
  if (process.release.name !== 'node' || process.versions.bun !== undefined || Number(process.versions.node.split('.')[0]) < 22
    || !['darwin', 'linux'].includes(process.platform)) throw failure('LOCAL_RUNTIME_PREFLIGHT_RUNTIME_UNSUPPORTED');
  const deadline = performance.now() + selected.timeoutMs, release = await reserve(deadline);
  let child: ChildProcess | undefined, closed = false;
  let outcome: Error | undefined, cancelHandler: (() => void) | undefined;
  const ownerSignal = ownerCancellation.getStore();
  try {
    assertLocalRuntimePreflightOwnerCurrent();
    if (retirementUnconfirmed) throw failure('LOCAL_RUNTIME_PREFLIGHT_RETIREMENT_UNCONFIRMED');
    const entry = internalEntryUrl ?? new URL('./pipeline/local-runtime-preflight-entry.js', import.meta.resolve('@archimancy/compiler'));
    if (entry.protocol !== 'file:') throw failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_UNAVAILABLE');
    const request: LocalRuntimePreflightProcessRequest = Object.freeze({ apiVersion: PREFLIGHT_PROTOCOL_VERSION,
      nonce: randomBytes(32).toString('hex'), binding: localRuntimePreflightBinding(snapshot), input: snapshot });
    // Parent environment flags/loader hooks cannot override this private Node heap or execute a preload.
    const env = Object.fromEntries(['PATH', 'TMPDIR', 'TEMP', 'TMP'].flatMap(key => process.env[key] === undefined ? [] : [[key, process.env[key]]]));
    child = spawn(process.execPath, [`--max-old-space-size=${selected.heapMiB}`, fileURLToPath(entry)],
      { detached: true, env, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });
    const running = child;
    const response = new Promise<LocalRuntimePreflightProcessReply>((resolve, reject) => {
      let settled = false;
      const stop = (cause: Error) => { if (!settled) { settled = true; reject(cause); } };
      running.on('message', value => {
        if (settled) return;
        if (performance.now() >= deadline) { stop(failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_TIMEOUT')); return; }
        let reply: LocalRuntimePreflightProcessReply | undefined;
        try { reply = readReply(value, request); } catch { /* Protocol data never escapes as an arbitrary error. */ }
        if (!reply) { stop(failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_PROTOCOL_INVALID')); return; }
        settled = true; resolve(reply);
      });
      running.once('error', () => stop(failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_UNAVAILABLE')));
      running.once('close', (code, signal) => { closed = true; stop(failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_EXITED', {
        ...(typeof code === 'number' && Number.isSafeInteger(code) && code >= 0 && code <= 255 ? { exitCode: code } : {}),
        signal: signal === null ? null : exitSignals.includes(signal) ? signal : 'unknown',
      })); });
      cancelHandler = () => stop(failure('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED'));
      ownerSignal?.addEventListener('abort', cancelHandler, { once: true });
      if (ownerSignal?.aborted) cancelHandler();
      running.once('spawn', () => {
        if (settled || ownerSignal?.aborted) return;
        running.send?.(request, cause => { if (cause) stop(failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_UNAVAILABLE')); });
      });
    });
    const reply = await beforeDeadline(response, deadline);
    if (!reply.ok) throw failure(reply.code, {}, reply.specifier);
  } catch (cause) {
    outcome = cause instanceof Error && ownedFailures.has(cause) ? cause : failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_UNAVAILABLE');
  } finally {
    try { if (child) await retire(child, () => closed); }
    catch (cause) {
      retirementUnconfirmed = true;
      const retirement = cause instanceof Error && ownedFailures.has(cause) ? cause
        : failure('LOCAL_RUNTIME_PREFLIGHT_RETIREMENT_UNCONFIRMED', { errno: killErrno(cause) });
      if (outcome && !Object.is(outcome, retirement)) Object.defineProperty(retirement, 'cause', { value: outcome, enumerable: false });
      outcome = retirement;
    } finally {
      if (cancelHandler) ownerSignal?.removeEventListener('abort', cancelHandler);
      release();
    }
  }
  if (!outcome && ownerSignal?.aborted) outcome = failure('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
  if (outcome) throw outcome;
}


/** @internal Ordered isolated parser protocol. The fixed API-owned native
 * preflight scope may select this owner; explicit qualification remains private.
 * No caller-authored executable, proof cache or provider grant crosses IPC. */
export const PREFLIGHT_BATCH_PROTOCOL_VERSION = 'archimancy.localRuntimePreflightBatch/v1alpha5';
export interface LocalRuntimePreflightBatchRequest {
  readonly apiVersion: typeof PREFLIGHT_BATCH_PROTOCOL_VERSION;
  readonly nonce: string; readonly binding: string; readonly inputs: readonly LocalRuntimePreflightInput[];
  readonly timeBudgetMs: number;
  readonly retainedSyntax?: readonly number[];
  readonly retainedImports?: Readonly<Record<string, readonly LocalRuntimePreflightObservedImport[]>>;
}
export interface LocalRuntimePreflightBatchReply {
  readonly apiVersion: typeof PREFLIGHT_BATCH_PROTOCOL_VERSION;
  readonly nonce: string; readonly binding: string; readonly index: number;
  readonly result: LocalRuntimePreflightProcessReply;
  readonly timing?: Readonly<LocalRuntimePreflightTiming>;
  readonly observedImports?: readonly LocalRuntimePreflightObservedImport[];
}
function snapshotBatchInputs(value: unknown): readonly LocalRuntimePreflightInput[] {
  if (!value || typeof value !== 'object' || isProxy(value) || !Array.isArray(value)
    || Object.getPrototypeOf(value) !== Array.prototype) throw failure('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
  const lengthField = Object.getOwnPropertyDescriptor(value, 'length'), length: unknown = lengthField?.value;
  if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 1 || length > maximumBatchInputs
    || Reflect.ownKeys(value).length !== length + 1) throw failure('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
  const result: LocalRuntimePreflightInput[] = [];
  for (let index = 0; index < length; index++) {
    const field = Object.getOwnPropertyDescriptor(value, String(index));
    if (!field?.enumerable || !Object.hasOwn(field, 'value') || !field.value || typeof field.value !== 'object' || isProxy(field.value)) throw failure('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
    const allowed = Object.getOwnPropertyDescriptor(field.value, 'allowedExternalFiles');
    if (allowed && Object.hasOwn(allowed, 'value') && isProxy(allowed.value)) throw failure('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
    const modules = Object.getOwnPropertyDescriptor(field.value, 'allowedModuleFiles');
    if (modules && Object.hasOwn(modules, 'value') && isProxy(modules.value)) throw failure('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
    result.push(snapshotLocalRuntimePreflightInput(field.value));
  }
  if (Buffer.byteLength(JSON.stringify(result)) > maximumBatchDescriptorBytes) throw failure('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
  return Object.freeze(result);
}
function snapshotObservedImports(value: unknown): readonly LocalRuntimePreflightObservedImport[] | undefined {
  if (!Array.isArray(value) || isProxy(value) || Object.getPrototypeOf(value) !== Array.prototype
    || value.length > maximumObservedImports || Reflect.ownKeys(value).length !== value.length + 1) return undefined;
  const rows: LocalRuntimePreflightObservedImport[] = [];
  for (let offset = 0; offset < value.length; offset++) {
    const field = Object.getOwnPropertyDescriptor(value, String(offset));
    if (!field?.enumerable || !Object.hasOwn(field, 'value') || !field.value || typeof field.value !== 'object' || isProxy(field.value)) return undefined;
    const entry = fields(field.value);
    if (!entry || Object.keys(entry).length !== 3) return undefined;
    const { path, kind, hasWith } = entry;
    if (typeof path !== 'string' || !path || path.length > 4096 || /[\0\r\n]/u.test(path)
      || typeof kind !== 'string' || !observedImportKinds.has(kind) || typeof hasWith !== 'boolean') return undefined;
    const typedKind = kind === 'import-statement' || kind === 'dynamic-import'
      || kind === 'require-call' || kind === 'require-resolve' ? kind : undefined;
    if (!typedKind) return undefined;
    rows.push(Object.freeze({ path, kind: typedKind, hasWith }));
  }
  return Object.freeze(rows);
}
function snapshotRetainedImports(
  value: unknown,
  retainedSyntax: readonly number[] | undefined,
): Readonly<Record<string, readonly LocalRuntimePreflightObservedImport[]>> {
  if (!retainedSyntax?.length || !value || typeof value !== 'object' || isProxy(value)) throw failure('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
  const map = fields(value);
  if (!map) throw failure('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
  const allowed = new Set(retainedSyntax.map(String));
  const result: Record<string, readonly LocalRuntimePreflightObservedImport[]> = {};
  let count = 0;
  for (const [key, entry] of Object.entries(map)) {
    if (!allowed.has(key)) throw failure('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
    const parsed = snapshotObservedImports(entry);
    if (!parsed) throw failure('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
    result[key] = parsed;
    count++;
  }
  if (count === 0) throw failure('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
  return Object.freeze(result);
}
function batchBinding(
  inputs: readonly LocalRuntimePreflightInput[],
  retainedSyntax?: readonly number[],
  retainedImports?: Readonly<Record<string, readonly LocalRuntimePreflightObservedImport[]>>,
): string {
  const value = retainedImports ? [inputs, retainedSyntax, retainedImports] : retainedSyntax ? [inputs, retainedSyntax] : inputs;
  return `sha256:${createHash('sha256').update(JSON.stringify(value)).digest('hex')}`;
}
function snapshotRetainedSyntax(value: unknown, inputs: readonly LocalRuntimePreflightInput[]): readonly number[] {
  if (!Array.isArray(value) || isProxy(value) || !value.length || value.length > inputs.length
    || Reflect.ownKeys(value).length !== value.length + 1) throw failure('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
  const result: number[] = [];
  for (let offset = 0; offset < value.length; offset++) {
    const field = Object.getOwnPropertyDescriptor(value, String(offset));
    const index: unknown = field?.value;
    if (!field?.enumerable || typeof index !== 'number' || !Number.isSafeInteger(index)
      || index < 0 || index >= inputs.length || index <= (result.at(-1) ?? -1)
      || inputs[index]?.validation === 'bytes-only')
      throw failure('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
    result.push(index);
  }
  return Object.freeze(result);
}
/** Closed batch codec. Every member retains its ordinary path/digest/format
 * binding; the ordered batch has its own independent nonce+binding. */
export function readLocalRuntimePreflightBatchRequest(value: unknown): LocalRuntimePreflightBatchRequest | undefined {
  try {
    if (!value || typeof value !== 'object' || isProxy(value)) return undefined;
    const request = fields(value);
    const hasRetainedSyntax = request ? Object.hasOwn(request, 'retainedSyntax') : false;
    const hasRetainedImports = request ? Object.hasOwn(request, 'retainedImports') : false;
    if (!request || Object.keys(request).length !== 5 + Number(hasRetainedSyntax) + Number(hasRetainedImports)
      || request.apiVersion !== PREFLIGHT_BATCH_PROTOCOL_VERSION
      || typeof request.timeBudgetMs !== 'number' || !Number.isSafeInteger(request.timeBudgetMs) || request.timeBudgetMs < 1 || request.timeBudgetMs > maximumBatchMs
      || typeof request.nonce !== 'string' || !/^[a-f0-9]{64}$/u.test(request.nonce)) return undefined;
    const inputs = snapshotBatchInputs(request.inputs);
    const retainedSyntax = hasRetainedSyntax ? snapshotRetainedSyntax(request.retainedSyntax, inputs) : undefined;
    const retainedImports = hasRetainedImports ? snapshotRetainedImports(request.retainedImports, retainedSyntax) : undefined;
    if (request.binding !== batchBinding(inputs, retainedSyntax, retainedImports)) return undefined;
    return Object.freeze({ apiVersion: PREFLIGHT_BATCH_PROTOCOL_VERSION, nonce: request.nonce, binding: request.binding,
      inputs, timeBudgetMs: request.timeBudgetMs,
      ...(retainedSyntax ? { retainedSyntax } : {}),
      ...(retainedImports ? { retainedImports } : {}) });
  } catch { return undefined; }
}
/** Child and parent derive this from the checked batch, never from a reply. */
export function localRuntimePreflightBatchMember(request: LocalRuntimePreflightBatchRequest, index: number): LocalRuntimePreflightProcessRequest {
  const input = request.inputs[index];
  if (!input || !Number.isSafeInteger(index) || index < 0) throw failure('LOCAL_RUNTIME_PREFLIGHT_INPUT_INVALID');
  return Object.freeze({ apiVersion: PREFLIGHT_PROTOCOL_VERSION, nonce: request.nonce, binding: localRuntimePreflightBinding(input), input });
}
/** Parent advances only after arming the next member deadline. */
export function isLocalRuntimePreflightBatchAdvance(value: unknown, request: LocalRuntimePreflightBatchRequest, index: number): boolean {
  return isBatchBoundary(value, request, index, false);
}
/** Fixed parent may finish a checked prefix instead of starting a member whose
 * original full deadline would exceed this child's remaining wall budget. */
export function isLocalRuntimePreflightBatchFinish(value: unknown, request: LocalRuntimePreflightBatchRequest, index: number): boolean {
  return isBatchBoundary(value, request, index, true);
}
function isBatchBoundary(value: unknown, request: LocalRuntimePreflightBatchRequest, index: number, finish: boolean): boolean {
  try {
    if (!value || typeof value !== 'object' || isProxy(value) || !Number.isSafeInteger(index) || index < 1 || index >= request.inputs.length) return false;
    const data = fields(value);
    return !!data && Object.keys(data).length === (finish ? 5 : 4) && data.apiVersion === request.apiVersion
      && data.nonce === request.nonce && data.binding === request.binding && data.index === index
      && (finish ? data.kind === 'finish' : data.kind === undefined);
  } catch { return false; }
}
function readBatchReply(value: unknown, request: LocalRuntimePreflightBatchRequest, index: number): LocalRuntimePreflightBatchReply | undefined {
  if (!value || typeof value !== 'object' || isProxy(value)) return undefined;
  const reply = fields(value);
  if (!reply || reply.apiVersion !== request.apiVersion || reply.nonce !== request.nonce
    || reply.binding !== request.binding || reply.index !== index) return undefined;
  const hasTiming = Object.hasOwn(reply, 'timing');
  const hasObservedImports = Object.hasOwn(reply, 'observedImports');
  if (Object.keys(reply).length !== 5 + Number(hasTiming) + Number(hasObservedImports)) return undefined;
  const member = localRuntimePreflightBatchMember(request, index);
  const result = readReply(reply.result, member);
  if (!result) return undefined;
  const base: LocalRuntimePreflightBatchReply = { apiVersion: request.apiVersion, nonce: request.nonce,
    binding: request.binding, index, result };
  let parsedTiming: Readonly<LocalRuntimePreflightTiming> | undefined;
  if (hasTiming) {
    if (!result.ok || isProxy(reply.timing)) return undefined;
    const timing = fields(reply.timing);
    if (!timing || Object.keys(timing).length !== 3) return undefined;
    const { bytesMs, lexicalMs, importsMs } = timing;
    if (typeof bytesMs !== 'number' || typeof lexicalMs !== 'number' || typeof importsMs !== 'number'
      || ![bytesMs, lexicalMs, importsMs].every(value => Number.isFinite(value) && value >= 0)
      || bytesMs + lexicalMs + importsMs > request.timeBudgetMs) return undefined;
    parsedTiming = { bytesMs, lexicalMs, importsMs };
  }
  let parsedImports: readonly LocalRuntimePreflightObservedImport[] | undefined;
  if (hasObservedImports) {
    if (!result.ok) return undefined;
    parsedImports = snapshotObservedImports(reply.observedImports);
    if (!parsedImports) return undefined;
  }
  return { ...base, ...(parsedTiming ? { timing: parsedTiming } : {}), ...(parsedImports ? { observedImports: parsedImports } : {}) };
}

interface BatchReplyTransport {
  once(event: 'message', listener: (value: unknown) => void): unknown;
  removeListener(event: 'message', listener: (value: unknown) => void): unknown;
  send?: (reply: LocalRuntimePreflightBatchReply, callback: (cause: Error | null) => void) => unknown;
}
/** @internal Child's fixed IPC transport only, after the complete request was
 * decoded. Register before send, and require BOTH actual send completion and
 * a bound parent decision before touching another member. No application hook. */
export function sendLocalRuntimePreflightBatchReply(
  transport: BatchReplyTransport, request: LocalRuntimePreflightBatchRequest,
  index: number, result: LocalRuntimePreflightProcessReply, timing?: Readonly<LocalRuntimePreflightTiming>,
  observedImports?: readonly LocalRuntimePreflightObservedImport[],
): Promise<'advance' | 'finish' | 'invalid'> {
  const reply: LocalRuntimePreflightBatchReply = { apiVersion: request.apiVersion, nonce: request.nonce,
    binding: request.binding, index, result, ...(timing ? { timing } : {}), ...(observedImports ? { observedImports } : {}) };
  const advanceRequired = result.ok && index + 1 < request.inputs.length;
  return new Promise(resolve => {
    let sent = false, returned = false, decision: 'advance' | 'finish' | 'invalid' | undefined;
    const settle = () => { if (returned && sent && (!advanceRequired || decision)) resolve(advanceRequired ? decision ?? 'invalid' : 'finish'); };
    const next = (value: unknown) => {
      decision = isLocalRuntimePreflightBatchAdvance(value, request, index + 1) ? 'advance'
        : isLocalRuntimePreflightBatchFinish(value, request, index + 1) ? 'finish' : 'invalid';
      settle();
    };
    if (advanceRequired) transport.once('message', next);
    const failed = () => { transport.removeListener('message', next); resolve('invalid'); };
    try {
      if (!transport.send) { failed(); return; }
      transport.send(reply, cause => { if (cause) failed(); else { sent = true; settle(); } });
      returned = true; settle();
    } catch { failed(); }
  });
}

/** One bounded warm parser per batch: <=128 requests, <=2MiB descriptors,
 * <=10min processing including queue, plus the existing <=5s retirement
 * budget, with the existing per-member deadline and heap policy.
 * No partial success escapes: the result follows child close AND group absence.
 * This does not execute source, cache path resolution or supply launch authority.
 * internalEntryUrl is supplier/test-only; never forward authoring/API data. */
export async function runIsolatedLocalRuntimePreflightBatch(
  inputs: readonly LocalRuntimePreflightInput[],
  policy: LocalRuntimePreflightProcessPolicy = defaultPolicy,
  internalEntryUrl?: URL,
): Promise<void> {
  await runPreflightBatchSegment(inputs, policy, internalEntryUrl, false, 0);
}

/** Fixed normal API dispatcher only. Reuse one loaded parser for up to the
 * existing 128 descriptors, rotating BEFORE a next member would get a clipped
 * deadline. A prefix is private progress only after child/group join; this
 * operation returns only once every original member passed, in order, once.
 * No retry, cached resolver result, larger child budget or cross-process proof. */
export async function runIsolatedLocalRuntimePreflightBatchWithRotation(
  inputs: readonly LocalRuntimePreflightInput[],
  policy: LocalRuntimePreflightProcessPolicy = defaultPolicy,
  internalEntryUrl?: URL,
  lanes = 1,
): Promise<void> {
  assertLocalRuntimePreflightOwnerCurrent();
  const snapshots = snapshotBatchInputs(inputs), selected = policySnapshot(policy);
  if (selected.timeoutMs > maximumBatchMs) throw failure('LOCAL_RUNTIME_PREFLIGHT_POLICY_INVALID');
  if (!Number.isSafeInteger(lanes) || lanes < 1 || lanes > maximumPreflightLanes) throw failure('LOCAL_RUNTIME_PREFLIGHT_POLICY_INVALID');
  const count = Math.min(lanes, Math.floor(snapshots.length / minimumMembersPerLane));
  if (count < 2) { await rotateLane(snapshots, 0, selected, internalEntryUrl, false); return; }
  // Parallel lanes split the ordered set into contiguous ranges, one rotating
  // parser group each, under ONE slot of the process-wide serialization: other
  // preflight operations still queue behind this whole set. Every lane joins
  // (child close and group absence) before this returns or throws. The earliest
  // lane's refusal is reported, which is the first refused member in order.
  const deadline = performance.now() + maximumBatchMs, release = await reserve(deadline);
  try {
    const size = Math.ceil(snapshots.length / count), ranges: [number, number][] = [];
    for (let start = 0; start < snapshots.length; start += size) ranges.push([start, Math.min(snapshots.length, start + size)]);
    const settled = await Promise.allSettled(ranges.map(([start, end]) =>
      rotateLane(snapshots.slice(start, end), start, selected, internalEntryUrl, true)));
    const refused = settled.find(result => result.status === 'rejected');
    if (refused?.status === 'rejected') throw refused.reason;
  } finally { release(); }
}

/** Parallel parser lanes for one ordered preflight set. Each lane is a parser
 * child plus its esbuild service, so it counts as two threads against the core
 * budget (the policy's maxParallelism, else available parallelism minus two);
 * memory bounds lanes against the per-child heap policy. */
export function localRuntimePreflightLaneCount(policy: LocalRuntimePreflightProcessPolicy & { readonly maxParallelism?: number }, host = {
  cores: availableParallelism(), memoryBytes: totalmem() }): number {
  const budget = policy.maxParallelism ?? Math.max(1, host.cores - 2);
  const byCores = Math.floor(budget / threadsPerPreflightLane), byMemory = Math.floor(host.memoryBytes / 4 / (policy.heapMiB * 1024 * 1024));
  return Math.max(1, Math.min(maximumPreflightLanes, byCores, byMemory));
}

async function rotateLane(snapshots: readonly LocalRuntimePreflightInput[], base: number, selected: LocalRuntimePreflightProcessPolicy,
  internalEntryUrl: URL | undefined, held: boolean): Promise<void> {
  let offset = 0;
  while (offset < snapshots.length) {
    assertLocalRuntimePreflightOwnerCurrent();
    const completed = await runPreflightBatchSegment(snapshots.slice(offset), selected, internalEntryUrl, true, base + offset, held);
    assertLocalRuntimePreflightOwnerCurrent();
    if (!Number.isSafeInteger(completed) || completed < 1 || completed > snapshots.length - offset) {
      throw failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_PROTOCOL_INVALID', { inputIndex: base + offset });
    }
    offset += completed;
  }
}

async function runPreflightBatchSegment(
  inputs: readonly LocalRuntimePreflightInput[], policy: LocalRuntimePreflightProcessPolicy,
  internalEntryUrl: URL | undefined, rotate: boolean, inputOffset: number, held = false,
): Promise<number> {
  const snapshots = snapshotBatchInputs(inputs), selected = policySnapshot(policy);
  if (process.release.name !== 'node' || process.versions.bun !== undefined || Number(process.versions.node.split('.')[0]) < 22
    || !['darwin', 'linux'].includes(process.platform)) throw failure('LOCAL_RUNTIME_PREFLIGHT_RUNTIME_UNSUPPORTED');
  const started = performance.now();
  const deadline = started + Math.min(maximumBatchMs, selected.timeoutMs * snapshots.length), release = held ? () => {} : await reserve(deadline);
  let child: ChildProcess | undefined, closed = false, outcome: Error | undefined, completed = 0, timedMembers = 0;
  const timing = { bytesMs: 0, lexicalMs: 0, importsMs: 0 };
  const proven: { readonly key: string; readonly format: string; readonly digest: string; readonly retained: boolean;
    readonly observedImports?: readonly LocalRuntimePreflightObservedImport[] }[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined, cancelHandler: (() => void) | undefined;
  const ownerSignal = ownerCancellation.getStore();
  let checkedEntry: URL | undefined, checker: string | undefined, reusedSyntax = false;
  try {
    assertLocalRuntimePreflightOwnerCurrent();
    if (retirementUnconfirmed) throw failure('LOCAL_RUNTIME_PREFLIGHT_RETIREMENT_UNCONFIRMED');
    const entry = internalEntryUrl ?? new URL('./pipeline/local-runtime-preflight-batch-entry.js', import.meta.resolve('@archimancy/compiler'));
    if (entry.protocol !== 'file:') throw failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_UNAVAILABLE');
    if (rotate && !internalEntryUrl && ownerSignal) {
      checkedEntry = entry;
      checker = await localRuntimePreflightCheckerIdentity(entry);
      assertLocalRuntimePreflightOwnerCurrent();
    }
    const timeBudgetMs = Math.floor(deadline - performance.now());
    if (timeBudgetMs < 1) throw failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_TIMEOUT');
    const cacheChecker = checker;
    const cached = cacheChecker && ownerSignal ? preflightProofs.get(ownerSignal) : undefined;
    const cachedImports = cacheChecker && ownerSignal ? preflightObservedImports.get(ownerSignal) : undefined;
    const lexical = snapshots.flatMap((input, index) => input.validation !== 'bytes-only' ? [index] : []);
    const persisted = cacheChecker ? await persistedLocalRuntimePreflightProofs(cacheChecker, lexical.flatMap(index => {
      const input = snapshots[index];
      return input && !cached?.has(preflightSyntaxProofKey(input, cacheChecker)) ? [{ format: input.moduleFormat ?? 'esm', digest: input.digest }] : [];
    })) : new Set<number>();
    assertLocalRuntimePreflightOwnerCurrent();
    let persistedIndex = 0;
    const retainedSyntax = cacheChecker ? lexical.filter(index => {
      const input = snapshots[index];
      if (!input) return false;
      if (cached?.has(preflightSyntaxProofKey(input, cacheChecker))) return true;
      return persisted.has(persistedIndex++);
    }) : [];
    const reuse = retainedSyntax.length ? Object.freeze(retainedSyntax) : undefined;
    let retainedImports: Readonly<Record<string, readonly LocalRuntimePreflightObservedImport[]>> | undefined;
    if (reuse && cacheChecker && cachedImports) {
      const map: Record<string, readonly LocalRuntimePreflightObservedImport[]> = {};
      let count = 0;
      for (const index of reuse) {
        const input = snapshots[index];
        if (!input || input.validation === 'syntax-and-bytes') continue;
        const known = cachedImports.get(preflightSyntaxProofKey(input, cacheChecker));
        if (known !== undefined) { map[String(index)] = known; count++; }
      }
      if (count > 0) retainedImports = Object.freeze(map);
    }
    reusedSyntax = reuse !== undefined;
    const request: LocalRuntimePreflightBatchRequest = Object.freeze({ apiVersion: PREFLIGHT_BATCH_PROTOCOL_VERSION,
      nonce: randomBytes(32).toString('hex'), binding: batchBinding(snapshots, reuse, retainedImports), inputs: snapshots, timeBudgetMs,
      ...(reuse ? { retainedSyntax: reuse } : {}),
      ...(retainedImports ? { retainedImports } : {}) });
    const env = Object.fromEntries(['PATH', 'TMPDIR', 'TEMP', 'TMP'].flatMap(key => process.env[key] === undefined ? [] : [[key, process.env[key]]]));
    if (performance.now() >= deadline) throw failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_TIMEOUT');
    // fd4 is a parent-lifetime pipe, not a credential or application channel.
    // Its peer closes in the kernel on parent death, independently of parser JS.
    child = spawn(process.execPath, [`--max-old-space-size=${selected.heapMiB}`, fileURLToPath(entry)],
      { detached: true, env, stdio: ['ignore', 'ignore', 'ignore', 'ipc', 'pipe'] });
    const running = child;
    const response = new Promise<number>((resolve, reject) => {
      let settled = false, finishing = false, waitingToAdvance = false, index = 0, pendingSends = 0, sending = 0;
      let acceptedCount: number | undefined, memberDeadline = Math.min(deadline, performance.now() + selected.timeoutMs);
      const stop = (cause: Error) => { if (!settled) { settled = true; clearTimeout(timer); reject(cause); } };
      // A valid parser frame does not erase a send still awaiting its actual
      // callback. Earlier advance acknowledgments cannot commit a later finish.
      const reconcile = () => {
        if (settled) return;
        if (ownerSignal?.aborted) { stop(failure('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED')); return; }
        if (pendingSends !== 0 || sending !== 0) return;
        if (performance.now() >= memberDeadline) {
          const frontier = waitingToAdvance || finishing || acceptedCount !== undefined ? Math.max(0, index - 1) : index;
          stop(failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_TIMEOUT', { inputIndex: inputOffset + frontier })); return;
        }
        if (acceptedCount !== undefined) { settled = true; clearTimeout(timer); resolve(acceptedCount); return; }
        if (!waitingToAdvance) return;
        waitingToAdvance = false;
        finishing = rotate && deadline - performance.now() < selected.timeoutMs;
        if (!finishing) arm();
        const finish = finishing, nextIndex = index;
        if (!send({ apiVersion: request.apiVersion, nonce: request.nonce, binding: request.binding, index: nextIndex,
          ...(finish ? { kind: 'finish' } : {}) }, nextIndex)) return;
        if (finish) { acceptedCount = nextIndex; reconcile(); }
      };
      const send = (message: LocalRuntimePreflightBatchRequest | {
        readonly apiVersion: typeof PREFLIGHT_BATCH_PROTOCOL_VERSION; readonly nonce: string; readonly binding: string;
        readonly index: number; readonly kind?: 'finish';
      }, nextIndex: number): boolean => {
        if (settled) return false;
        if (ownerSignal?.aborted) { stop(failure('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED')); return false; }
        if (!running.send) { stop(failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_UNAVAILABLE', { inputIndex: inputOffset + nextIndex })); return false; }
        pendingSends++; sending++;
        let called = false;
        try {
          running.send(message, cause => {
            if (called) { stop(failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_PROTOCOL_INVALID', { inputIndex: inputOffset + nextIndex })); return; }
            called = true; pendingSends--;
            if (cause) stop(failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_UNAVAILABLE', { inputIndex: inputOffset + nextIndex }));
            else reconcile();
          });
        } catch {
          if (!called) pendingSends--;
          stop(failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_UNAVAILABLE', { inputIndex: inputOffset + nextIndex }));
        } finally { sending--; reconcile(); }
        return !settled;
      };
      const arm = () => {
        clearTimeout(timer); memberDeadline = Math.min(deadline, performance.now() + selected.timeoutMs);
        const armedIndex = index;
        timer = setTimeout(() => stop(failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_TIMEOUT', { inputIndex: inputOffset + armedIndex })), Math.max(1, Math.ceil(memberDeadline - performance.now())));
      };
      arm();
      running.on('message', value => {
        if (settled) return;
        if (finishing || waitingToAdvance || acceptedCount !== undefined) { stop(failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_PROTOCOL_INVALID', { inputIndex: inputOffset + index })); return; }
        if (performance.now() >= memberDeadline) { stop(failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_TIMEOUT', { inputIndex: inputOffset + index })); return; }
        let reply: LocalRuntimePreflightBatchReply | undefined;
        try { reply = readBatchReply(value, request, index); } catch { /* Closed protocol refuses arbitrary objects. */ }
        if (!reply) { stop(failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_PROTOCOL_INVALID', { inputIndex: inputOffset + index })); return; }
        if (!reply.result.ok) { stop(failure(reply.result.code, { inputIndex: inputOffset + index }, reply.result.specifier)); return; }
        const member = snapshots[index];
        if (cacheChecker && member && member.validation !== 'bytes-only') proven.push({ key: preflightSyntaxProofKey(member, cacheChecker),
          format: member.moduleFormat ?? 'esm', digest: member.digest, retained: reuse?.includes(index) === true,
          ...(reply.observedImports ? { observedImports: reply.observedImports } : {}) });
        if (reply.timing) {
          timedMembers++;
          timing.bytesMs += reply.timing.bytesMs;
          timing.lexicalMs += reply.timing.lexicalMs;
          timing.importsMs += reply.timing.importsMs;
        }
        index++;
        if (index === snapshots.length) acceptedCount = index;
        else waitingToAdvance = true;
        reconcile();
      });
      running.once('error', () => stop(failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_UNAVAILABLE', { inputIndex: inputOffset + index })));
      running.once('close', (code, signal) => {
        closed = true;
        // The fixed child retires its own group after its final reply. Preserve
        // that existing contract, but still wait within the original wall for
        // every pending transport callback before accepting any progress.
        if (acceptedCount !== undefined) { reconcile(); return; }
        stop(failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_EXITED', { inputIndex: inputOffset + index,
          ...(typeof code === 'number' && Number.isSafeInteger(code) && code >= 0 && code <= 255 ? { exitCode: code } : {}),
          signal: signal === null ? null : exitSignals.includes(signal) ? signal : 'unknown' }));
      });
      cancelHandler = () => stop(failure('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED'));
      ownerSignal?.addEventListener('abort', cancelHandler, { once: true });
      if (ownerSignal?.aborted) cancelHandler();
      running.once('spawn', () => {
        if (settled || ownerSignal?.aborted) return;
        send(request, 0);
      });
    });
    completed = await beforeDeadline(response, deadline);
  } catch (cause) {
    outcome = cause instanceof Error && ownedFailures.has(cause) ? cause : failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_UNAVAILABLE');
  } finally {
    clearTimeout(timer);
    try { if (child) await retire(child, () => closed); }
    catch (cause) {
      retirementUnconfirmed = true;
      const retirement = cause instanceof Error && ownedFailures.has(cause) ? cause : failure('LOCAL_RUNTIME_PREFLIGHT_RETIREMENT_UNCONFIRMED', { errno: killErrno(cause) });
      if (outcome && !Object.is(outcome, retirement)) Object.defineProperty(retirement, 'cause', { value: outcome, enumerable: false });
      outcome = retirement;
    } finally {
      if (cancelHandler) ownerSignal?.removeEventListener('abort', cancelHandler);
      release();
    }
  }
  if (!outcome && ownerSignal?.aborted) outcome = failure('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED');
  if (outcome) throw outcome;
  if (checkedEntry && checker && ownerSignal) {
    const currentChecker = await localRuntimePreflightCheckerIdentity(checkedEntry);
    assertLocalRuntimePreflightOwnerCurrent();
    if (currentChecker === checker) {
      rememberPreflightProofs(ownerSignal, proven);
      await persistLocalRuntimePreflightProofs(checker, proven.filter(row => !row.retained));
    }
    else if (reusedSyntax) throw failure('LOCAL_RUNTIME_PREFLIGHT_PROCESS_PROTOCOL_INVALID');
  }
  if (timedMembers > 0 && timedMembers === completed) recordPreflightBatchTiming(timing, timedMembers, started);
  return completed;
}
