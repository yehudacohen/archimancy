// Compiler-owned generation context. Paths never enter portable provider contracts.
import { AsyncLocalStorage } from 'node:async_hooks';
import { constants } from 'node:fs';
import { type FileHandle, lstat, mkdtemp, open, realpath, rename, rmdir, unlink } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { isProxy } from 'node:util/types';
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path';
import type { ApplicationProviderPrivateRuntimeContract } from '@archimancy/core';
import { canonicalJsonV1String } from '@archimancy/core';
import { type ApplicationLocalPrivateConfiguration, validateApplicationLocalPrivateConfiguration } from '@archimancy/deployment-compiler/implementation-contributions';
import { isIssuedLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';

/** Private compiler file metadata only; not source or workload authority. */
export interface NativePrivateConfigurationGenerationReference { readonly path: string; readonly digest: string; }
type Reference = NativePrivateConfigurationGenerationReference;
interface Registration extends Reference { readonly bytes: string; }
interface Scope { readonly root: string; readonly proofs: ReadonlyMap<string, ApplicationLocalPrivateConfiguration>;
  readonly files: Map<string, Registration>;
  readonly retained?: ReadonlyMap<string, string>; }
const active = new AsyncLocalStorage<Scope>();
const generations = new WeakMap<object, readonly Reference[]>();
const maximumBytes = 128 * 1024;
function fail(code: string): never { throw new Error('NATIVE_PRIVATE_CONFIGURATION_' + code); }
const configurationFileName = (implementationId: string) => createHash('sha256').update(implementationId).digest('hex') + '.json';

export function nativePrivateConfigurationCompilationActive(): boolean { return (active.getStore()?.proofs.size ?? 0) > 0; }

/** Runs only API-native compilation, including final owned file materialization. */
export function withNativePrivateConfigurationFiles<T>(root: string,
  proofs: readonly ApplicationLocalPrivateConfiguration[], run: () => Promise<T>): Promise<T> {
  return withConfigurationFiles(root, proofs, run);
}

/** Read only the selected, already published files owned by the cold generation.
 * The warm compiler cannot create or repair files in that generation. */
export function withRetainedNativePrivateConfigurationFiles<T>(root: string,
  proofs: readonly ApplicationLocalPrivateConfiguration[], references: readonly Reference[], run: () => Promise<T>): Promise<T> {
  return withConfigurationFiles(root, proofs, run, references);
}

async function withConfigurationFiles<T>(root: string,
  proofs: readonly ApplicationLocalPrivateConfiguration[], run: () => Promise<T>,
  references?: readonly Reference[]): Promise<T> {
  if (!isAbsolute(root) || resolve(root) !== root || root === sep || /[\0\r\n]/u.test(root)) fail('ROOT_INVALID');
  const map = new Map<string, ApplicationLocalPrivateConfiguration>();
  for (const proof of proofs) {
    if (!proof || typeof proof.implementationId !== 'string' || map.has(proof.implementationId)) fail('PROOF_INVALID');
    map.set(proof.implementationId, structuredClone(proof));
  }
  const retained = references && new Map(references.map(file => [file.path, file.digest]));
  if (references && retained?.size !== references.length) fail('GENERATION_CONFLICT');
  const scope: Scope = { root, proofs: map, files: new Map(), ...(retained ? { retained } : {}) };
  return active.run(scope, async () => {
    const identity = retained ? await privateDirectory(root) : undefined;
    const result = await run();
    if (identity !== undefined) {
      await assertConfigurationReferences([...scope.files.values()]);
      if (await privateDirectory(root) !== identity) fail('DIRECTORY_CHANGED');
    } else {
      await materialize(scope);
    }
    if (result !== null && typeof result === 'object') generations.set(result, Object.freeze(
      [...scope.files.values()].map(({ path, digest }) => Object.freeze({ path, digest }))));
    return result;
  });
}

/** Synchronous emitter seam: declaration+aliases must match the actual selected proof. */
export function nativePrivateConfigurationFileReference(implementationId: string | undefined,
  runtime: ApplicationProviderPrivateRuntimeContract, register = true): Reference | undefined {
  const scope = active.getStore();
  if (!scope) return undefined; // Existing direct compiler/Kubernetes environment route.
  if (!runtime.configuration?.length) return undefined;
  if (!implementationId) fail('MEMBER_MISSING');
  const proof = scope.proofs.get(implementationId);
  if (!proof) fail('PROOF_MISSING');
  const checked = validateApplicationLocalPrivateConfiguration(proof, implementationId, runtime);
  // Every declared source is an optional one that resolved to absent: nothing to read or publish.
  if (!checked.slots.length) return undefined;
  const bytes = canonicalJsonV1String(checked) + '\n';
  if (Buffer.byteLength(bytes) > maximumBytes) fail('SIZE_INVALID');
  // Captured environment-reader metadata still proves exact slots and bounds,
  // but cannot claim newly emitted file hydration or publish an unused file.
  if (!register) return undefined;
  const digest = 'sha256:' + createHash('sha256').update(bytes).digest('hex');
  const path = join(scope.root, 'private-configuration', configurationFileName(implementationId));
  if (scope.retained && scope.retained.get(path) !== digest) fail('EMISSION_MEMBERSHIP_MISMATCH');
  const existing = scope.files.get(implementationId);
  if (existing && (existing.path !== path || existing.digest !== digest || existing.bytes !== bytes)) fail('GENERATION_CONFLICT');
  scope.files.set(implementationId, { path, digest, bytes });
  return Object.freeze({ path, digest });
}

/** True when the active selected proof resolved this optional source to absent (it has no slot). */
export function nativePrivateConfigurationSlotAbsent(implementationId: string | undefined, alias: string): boolean {
  const proof = active.getStore()?.proofs.get(implementationId ?? '');
  return proof !== undefined && !proof.slots.some(slot => slot.alias === alias);
}

/** The generation-relative member a generated reader resolves against the root
 * Local hands the worker (its fixed working directory). Absolute state-root paths
 * never enter emitted bytes, so a generation is identical across fresh roots. */
export function nativePrivateConfigurationFileMember(reference: Reference): string {
  const name = basename(reference.path);
  if (!/^[a-f0-9]{64}\.json$/u.test(name) || basename(dirname(reference.path)) !== 'private-configuration') fail('HANDOFF_INVALID');
  return `private-configuration/${name}`;
}

async function privateDirectory(path: string): Promise<string> {
  const metadata = await lstat(path, { bigint: true });
  if (!metadata.isDirectory() || metadata.isSymbolicLink() || (metadata.mode & 0o777n) !== 0o700n
    || (process.getuid && metadata.uid !== BigInt(process.getuid())) || await realpath(path) !== path) fail('DIRECTORY_INVALID');
  return `${metadata.dev}:${metadata.ino}`;
}
async function syncDirectory(path: string): Promise<void> {
  const handle = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  try { await handle.sync(); } finally { await handle.close(); }
}

async function materialize(scope: Scope): Promise<void> {
  if (!scope.files.size) return;
  const parent = await privateDirectory(scope.root);
  const directory = join(scope.root, 'private-configuration');
  const files = [...scope.files.values()].sort((a, b) => a.path.localeCompare(b.path));
  let exists = false;
  try { await lstat(directory); exists = true; }
  catch (cause) { if (!cause || typeof cause !== 'object' || Reflect.get(cause, 'code') !== 'ENOENT') throw cause; }
  if (exists) { await assertConfigurationReferences(files); return; }

  // Publish the complete directory in one rename. The destination is never
  // created empty: a competing publisher can observe only complete files.
  // POSIX refuses replacement of an already populated destination directory.
  let staging: string | undefined = await mkdtemp(join(scope.root, '.native-private-config-stage-'));
  const ownedFiles: string[] = [];
  try {
    await privateDirectory(staging);
    for (const file of files) {
      const path = join(staging, basename(file.path));
      const handle = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
      ownedFiles.push(path);
      try { await handle.writeFile(file.bytes); await handle.sync(); } finally { await handle.close(); }
    }
    await syncDirectory(staging);
    if (await privateDirectory(scope.root) !== parent) fail('DIRECTORY_CHANGED');
    try { await rename(staging, directory); staging = undefined; }
    catch (cause) {
      if (!cause || typeof cause !== 'object' || !['EEXIST','ENOTEMPTY'].includes(String(Reflect.get(cause, 'code')))) throw cause;
      // A racing complete publisher is reusable only with the exact bytes.
    }
    await syncDirectory(scope.root);
    await assertConfigurationReferences(files);
  } finally {
    if (staging) {
      await privateDirectory(staging);
      for (const path of ownedFiles) await unlink(path);
      await rmdir(staging);
    }
  }
}

/** Preserve compiler artifact custody privately; neither a DTO nor an effect grant. */
export function inheritNativePrivateConfigurationFiles(from: object, to: object): void {
  const files = generations.get(from);
  if (!files) fail('GENERATION_UNISSUED');
  generations.set(to, files);
}

/** Supplier worker registration handoff; never a file-reading or execution grant. */
export function nativePrivateConfigurationGenerationReferences(generation: object,
  implementations?: ReadonlySet<string>): readonly NativePrivateConfigurationGenerationReference[] {
  const files = generations.get(generation);
  if (!files) fail('GENERATION_UNISSUED');
  if (!implementations) return files;
  const expected = new Set([...implementations].map(configurationFileName));
  const selected = files.filter(file => expected.delete(basename(file.path)));
  if (expected.size) fail('EMISSION_MEMBERSHIP_MISMATCH');
  return Object.freeze(selected);
}

function data(value: unknown, keys: readonly string[]): Record<string, unknown> {
  if (!value || typeof value !== 'object' || isProxy(value) || Array.isArray(value)
    || (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) fail('HANDOFF_INVALID');
  const fields = Object.getOwnPropertyDescriptors(value);
  if (Reflect.ownKeys(value).some(key => typeof key !== 'string')
    || Object.keys(fields).sort().join(',') !== [...keys].sort().join(',')
    || Object.values(fields).some(field => !field.enumerable || !Object.hasOwn(field, 'value'))) fail('HANDOFF_INVALID');
  return Object.fromEntries(Object.entries(fields).map(([key, field]) => [key, field.value]));
}
function items<T>(value: unknown, copy: (entry: unknown) => T): readonly T[] {
  if (!value || typeof value !== 'object' || isProxy(value) || !Array.isArray(value)
    || Object.getPrototypeOf(value) !== Array.prototype) fail('HANDOFF_INVALID');
  const fields = Object.getOwnPropertyDescriptors(value), lengthField = Object.getOwnPropertyDescriptor(value, 'length'), length: unknown = lengthField?.value;
  if (typeof length !== 'number' || !Number.isSafeInteger(length) || length < 0
    || Reflect.ownKeys(value).length !== length + 1 || lengthField?.enumerable !== false) fail('HANDOFF_INVALID');
  const copied: T[] = [];
  for (let index = 0; index < length; index++) {
    const field = fields[String(index)];
    if (!field?.enumerable || !Object.hasOwn(field, 'value')) fail('HANDOFF_INVALID');
    copied.push(copy(field.value));
  }
  return Object.freeze(copied);
}
function configurationProof(value: unknown): ApplicationLocalPrivateConfiguration {
  const proof = data(value, ['implementationId', 'runtimeDigest', 'slots']);
  if (typeof proof.implementationId !== 'string' || !proof.implementationId || /[\0\r\n]/u.test(proof.implementationId)
    || typeof proof.runtimeDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(proof.runtimeDigest)) fail('PROOF_INVALID');
  const aliases = new Set<string>();
  const slots = items(proof.slots, value => {
    const slot = data(value, ['alias', 'reference', 'valueType', 'value']);
    if (typeof slot.alias !== 'string' || !/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(slot.alias)
      || ['__proto__', 'prototype', 'constructor'].includes(slot.alias) || aliases.has(slot.alias)
      || typeof slot.reference !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(slot.reference)
      || /^(?:PATH|NODE_.*|BUN_.*|LD_.*|DYLD_.*)$/u.test(slot.reference)
      || typeof slot.value !== 'string' || !slot.value.trim() || slot.value.includes('\0')
      || (slot.valueType !== 'string' && slot.valueType !== 'url' && slot.valueType !== 'integer' && slot.valueType !== 'boolean')) fail('PROOF_INVALID');
    if (slot.valueType === 'url') { try { new URL(slot.value); } catch { fail('PROOF_INVALID'); } }
    if (slot.valueType === 'integer' && !Number.isInteger(Number(slot.value))) fail('PROOF_INVALID');
    if (slot.valueType === 'boolean' && slot.value !== 'true' && slot.value !== 'false') fail('PROOF_INVALID');
    aliases.add(slot.alias);
    return Object.freeze({ alias: slot.alias, reference: slot.reference, valueType: slot.valueType, value: slot.value });
  });
  return Object.freeze({ implementationId: proof.implementationId, runtimeDigest: proof.runtimeDigest, slots });
}

/** Parent-owned adoption after authenticated worker reply and genuine WLC lowering.
 * All paths/bytes are derived from original selected scalar proofs. No child path
 * is opened until the complete reference inventory matches; no repair occurs. */
export async function adoptNativePrivateConfigurationGenerationReferences(workloads: unknown, root: string,
  proofs: readonly ApplicationLocalPrivateConfiguration[], references: readonly NativePrivateConfigurationGenerationReference[]): Promise<void> {
  if (!isIssuedLocalRuntimeWorkloadContributions(workloads)) fail('WORKLOAD_UNISSUED');
  if (!isAbsolute(root) || resolve(root) !== root || root === sep || /[\0\r\n]/u.test(root)) fail('ROOT_INVALID');
  const rows = workloads.processes.flatMap(process => process.configuration ?? []).filter(entry => entry.delivery === 'privateFile');
  const required = new Set(rows.map(entry => entry.implementationId));
  const originals = new Map<string, ApplicationLocalPrivateConfiguration>();
  for (const proof of items(proofs, configurationProof)) {
    if (originals.has(proof.implementationId)) fail('PROOF_INVALID');
    originals.set(proof.implementationId, proof);
  }
  const expected: Reference[] = [];
  for (const implementationId of [...required].sort()) {
    const proof = originals.get(implementationId);
    if (!proof || rows.some(row => row.implementationId === implementationId
      && !proof.slots.some(slot => slot.reference === row.environmentName && slot.value === row.value && slot.valueType === row.valueType))
      || proof.slots.some(slot => !rows.some(row => row.implementationId === implementationId
        && slot.reference === row.environmentName && slot.value === row.value && slot.valueType === row.valueType))) fail('EMISSION_MEMBERSHIP_MISMATCH');
    const bytes = canonicalJsonV1String(proof) + '\n';
    if (Buffer.byteLength(bytes) > maximumBytes) fail('SIZE_INVALID');
    expected.push(Object.freeze({ path: join(root, 'private-configuration', configurationFileName(implementationId)),
      digest: 'sha256:' + createHash('sha256').update(bytes).digest('hex') }));
  }
  const copied = items(references, value => {
    const file = data(value, ['path', 'digest']);
    if (typeof file.path !== 'string' || typeof file.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(file.digest)) fail('HANDOFF_INVALID');
    return Object.freeze({ path: file.path, digest: file.digest });
  });
  const sorted = [...copied].sort((a, b) => a.path.localeCompare(b.path));
  expected.sort((a, b) => a.path.localeCompare(b.path));
  if (canonicalJsonV1String(sorted) !== canonicalJsonV1String(expected)) fail('EMISSION_MEMBERSHIP_MISMATCH');
  const prior = generations.get(workloads);
  if (prior && canonicalJsonV1String([...prior].sort((a, b) => a.path.localeCompare(b.path))) !== canonicalJsonV1String(expected)) fail('GENERATION_CONFLICT');
  // Validate only derived expected files, never caller-selected paths.
  const parent = expected.length ? await privateDirectory(root) : undefined;
  await assertConfigurationReferences(expected);
  if (parent !== undefined && await privateDirectory(root) !== parent) fail('DIRECTORY_CHANGED');
  generations.set(workloads, Object.freeze(expected));
}

/** Read-only cache replay validation. Never creates or repairs a missing file. */
export async function assertNativePrivateConfigurationFiles(generation: object, implementations?: ReadonlySet<string>): Promise<void> {
  await assertConfigurationReferences(nativePrivateConfigurationGenerationReferences(generation, implementations));
}

async function assertConfigurationReferences(files: readonly Reference[]): Promise<void> {
  for (const file of files) {
    let handle: FileHandle | undefined;
    try {
      const parent = await privateDirectory(dirname(file.path));
      handle = await open(file.path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      const before = await handle.stat({ bigint: true });
      if (!before.isFile() || (before.mode & 0o777n) !== 0o600n || before.nlink !== 1n
        || before.size > BigInt(maximumBytes) || (process.getuid && before.uid !== BigInt(process.getuid()))) fail('FILE_CHANGED');
      const bytes = await handle.readFile();
      if (bytes.byteLength > maximumBytes || 'sha256:' + createHash('sha256').update(bytes).digest('hex') !== file.digest) fail('FILE_CHANGED');
      const after = await handle.stat({ bigint: true }), named = await lstat(file.path, { bigint: true });
      const same = (left: typeof before, right: typeof before) => left.dev === right.dev && left.ino === right.ino
        && left.mode === right.mode && left.uid === right.uid && left.gid === right.gid && left.nlink === right.nlink
        && left.size === right.size && left.mtimeNs === right.mtimeNs && left.ctimeNs === right.ctimeNs;
      if (!same(before, after) || !same(after, named) || named.isSymbolicLink()
        || await realpath(file.path) !== file.path || await privateDirectory(dirname(file.path)) !== parent) fail('FILE_CHANGED');
    } catch { fail('FILE_CHANGED'); }
    finally { if (handle) await handle.close(); }
  }
}

/** @internal Closed scalar emission data only; actual selected runtime and
 * parent-original workload membership remain independently required. */
export function snapshotNativePrivateConfigurationEmissionMetadata(value: unknown): readonly ApplicationLocalPrivateConfiguration[] {
  return items(value, configurationProof);
}
