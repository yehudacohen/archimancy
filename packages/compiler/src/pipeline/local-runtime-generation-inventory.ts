import { createHash } from 'node:crypto';
import { constants, type BigIntStats, type Stats } from 'node:fs';
import { lstat, open, opendir, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { types } from 'node:util';
import { gunzipSync } from 'node:zlib';
import type { ApplicationRuntimeExecutionFiles } from '@archimancy/deployment-contract';
import { observeGeneratedRuntimeExecutionFileInventory } from '../application-containers/execution-files.js';
import type { LocalRuntimeCompilerGenerationCompletion } from './local-runtime-compiler-process.js';
import { visitArtifactCacheWire } from '../bundling/artifact-cache-wire.js';
import { assertCompletedLocalRuntimeGenerationDirectoryCurrent, assertCompletedLocalRuntimeGenerationWriter, type LocalRuntimeCompletedGeneration } from './local-runtime-generation-directory.js';

/** @internal Explicit compiler-host inventory bounds, never application/HTTP
 * options or inferred provider capacity. Entries count files plus directories. */
export interface LocalRuntimeGenerationInventoryPolicy {
  readonly maximumEntries: number;
  readonly maximumBytes: number;
  readonly maximumDepth: number;
}
export interface LocalRuntimeGenerationFileInventory {
  readonly digest: string;
  readonly logicalBytes: number;
  readonly directories: readonly { readonly path: string; readonly mode: number }[];
  readonly files: readonly { readonly path: string; readonly mode: number; readonly bytes: number; readonly digest: string }[];
}
const invalid = () => new Error('LOCAL_RUNTIME_GENERATION_INVENTORY_INVALID');
/** Closed path-free detail from this visitor's own capacity failures only.
 * Descriptive counters never mint a generation, pin or launch permission. */
export interface LocalRuntimeGenerationInventoryBudgetObservation {
  readonly limit: 'entries' | 'bytes' | 'depth';
  readonly observed: number;
  readonly maximum: number;
}
const budgetObservations = new WeakMap<object, Readonly<LocalRuntimeGenerationInventoryBudgetObservation>>();
const budget = (limit: LocalRuntimeGenerationInventoryBudgetObservation['limit'], observed: number, maximum: number) => {
  const cause = new Error('LOCAL_RUNTIME_GENERATION_INVENTORY_BUDGET_EXCEEDED');
  if (Number.isSafeInteger(observed) && observed >= 0 && Number.isSafeInteger(maximum) && maximum >= 0 && observed > maximum) {
    budgetObservations.set(cause, Object.freeze({ limit, observed, maximum }));
  }
  return cause;
};
/** @internal No property access on caller errors, copies, proxies or prototypes.
 * Exact error identity supplies diagnostic provenance only, never authority. */
export function localRuntimeGenerationInventoryBudgetObservation(cause: unknown): Readonly<LocalRuntimeGenerationInventoryBudgetObservation> | undefined {
  return cause && typeof cause === 'object' ? budgetObservations.get(cause) : undefined;
}
const changed = () => new Error('LOCAL_RUNTIME_GENERATION_INVENTORY_CHANGED');
/** @internal Exact negative reproof stage only. No paths, names, digests, byte contents,
 * Error properties, callback, eligibility or replacement-inventory authority. */
export interface LocalRuntimeGenerationInventoryCurrentnessObservation {
  readonly phase: 'directory-before' | 'inventory-observation' | 'inventory-compare' | 'directory-after';
  readonly digestMatches?: boolean;
  readonly logicalBytesMatch?: boolean;
  readonly changes?: Readonly<LocalRuntimeGenerationInventoryChanges>;
  readonly budget?: Readonly<LocalRuntimeGenerationInventoryBudgetObservation>;
}
/** Negative comparison DATA only. Bits 0..11 identify the fixed compiler roots
 * below; bit 12 means every other root/member. No member name or digest leaves
 * the original full-inventory comparison, and none of these counts grants reuse. */
export interface LocalRuntimeGenerationInventoryChanges {
  readonly addedFiles: number; readonly removedFiles: number; readonly changedFiles: number;
  readonly addedDirectories: number; readonly removedDirectories: number; readonly changedDirectories: number;
  readonly familyMask: number;
  readonly logicalBytesDirection: 'same' | 'increase' | 'decrease';
}
const inventoryFamilyRoots = ['agents', 'http', 'jobs', 'lakehouse-publishers', 'managed-models', 'mcp',
  'processors', 'reactive', 'workflows', 'host', 'typekro', 'private-configuration'];
/** @internal Pure projection of already observed metadata; no file access,
 * baseline capture, directory adoption or completed-generation authority. */
export function summarizeLocalRuntimeGenerationInventoryChanges(before: LocalRuntimeGenerationFileInventory,
  after: LocalRuntimeGenerationFileInventory): Readonly<LocalRuntimeGenerationInventoryChanges> {
  let familyMask = 0;
  const mark = (path: string) => {
    const index = inventoryFamilyRoots.indexOf(path.split('/')[0] ?? '');
    familyMask |= 1 << (index < 0 ? 12 : index);
  };
  const compare = <T extends { readonly path: string }>(oldRows: readonly T[], newRows: readonly T[], changed: (a: T, b: T) => boolean) => {
    const old = new Map(oldRows.map(row => [row.path, row])), next = new Map(newRows.map(row => [row.path, row]));
    let added = 0, removed = 0, modified = 0;
    for (const row of newRows) {
      const previous = old.get(row.path);
      if (!previous) { added++; mark(row.path); }
      else if (changed(previous, row)) { modified++; mark(row.path); }
    }
    for (const row of oldRows) if (!next.has(row.path)) { removed++; mark(row.path); }
    return { added, removed, modified };
  };
  const files = compare(before.files, after.files, (a, b) => a.mode !== b.mode || a.bytes !== b.bytes || a.digest !== b.digest);
  const directories = compare(before.directories, after.directories, (a, b) => a.mode !== b.mode);
  return Object.freeze({ addedFiles: files.added, removedFiles: files.removed, changedFiles: files.modified,
    addedDirectories: directories.added, removedDirectories: directories.removed, changedDirectories: directories.modified,
    familyMask, logicalBytesDirection: before.logicalBytes === after.logicalBytes ? 'same' : after.logicalBytes > before.logicalBytes ? 'increase' : 'decrease' });
}
const currentnessObservations = new WeakMap<object, Readonly<LocalRuntimeGenerationInventoryCurrentnessObservation>>();
export function localRuntimeGenerationInventoryCurrentnessObservation(cause: unknown):
  Readonly<LocalRuntimeGenerationInventoryCurrentnessObservation> | undefined {
  return cause !== null && typeof cause === 'object' ? currentnessObservations.get(cause) : undefined;
}
const ownUid = () => process.geteuid?.() ?? process.getuid?.();
const same = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.gid === b.gid;
const stable = (a: Stats, b: Stats) => same(a, b) && a.mode === b.mode && a.nlink === b.nlink && a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
const hash = (value: string) => 'sha256:' + createHash('sha256').update(value).digest('hex');
type VerifiedFile = { readonly identity: BigIntStats; readonly digest: string };
function sameFile(a: BigIntStats, b: BigIntStats): boolean {
  return a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.gid === b.gid
    && a.mode === b.mode && a.nlink === b.nlink && a.size === b.size
    && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.birthtimeNs === b.birthtimeNs;
}


export function snapshotLocalRuntimeGenerationInventoryPolicy(value: LocalRuntimeGenerationInventoryPolicy): Readonly<LocalRuntimeGenerationInventoryPolicy> {
  if (!value || typeof value !== 'object' || types.isProxy(value) || Array.isArray(value)
    || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) throw invalid();
  const keys = Reflect.ownKeys(value), expected = ['maximumEntries', 'maximumBytes', 'maximumDepth'];
  if (keys.length !== expected.length || keys.some(key => typeof key !== 'string' || !expected.includes(key))) throw invalid();
  const number = (name: string) => {
    const field = Object.getOwnPropertyDescriptor(value, name), amount: unknown = field?.value;
    if (!field?.enumerable || !Object.hasOwn(field, 'value') || typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount < 0) throw invalid();
    return amount;
  };
  return Object.freeze({ maximumEntries: number('maximumEntries'), maximumBytes: number('maximumBytes'), maximumDepth: number('maximumDepth') });
}

/** @internal Data-only bounded read of a complete private directory. This helper
 * cannot mint joined-writer, allocation, pin, selected-plan or launch authority.
 * All executable bytes stay in their original place; only hashes/metadata return.
 * A completed-generation capture below is a separate nominal boundary. */
async function observeFiles(root: string, supplied: LocalRuntimeGenerationInventoryPolicy,
  rootModes: readonly number[], capture?: { readonly path: string; readonly consume: (chunk: Uint8Array) => void },
  filesProof?: { readonly observed?: Map<string, VerifiedFile>; readonly retained?: ReadonlyMap<string, VerifiedFile> }): Promise<LocalRuntimeGenerationFileInventory> {
  const bounds = snapshotLocalRuntimeGenerationInventoryPolicy(supplied);
  try {
    if (!isAbsolute(root) || resolve(root) !== root || root === dirname(root) || /[\r\n\0]/u.test(root) || ownUid() === undefined || await realpath(root) !== root) throw invalid();
    const directories = new Map<string, Stats>();
    const directory = async (name: string) => {
      const info = await lstat(join(root, name));
      if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== ownUid()
        || !(name ? [0o700, 0o755] : rootModes).includes(info.mode & 0o777)
        || await realpath(join(root, name)) !== join(root, name)) throw invalid();
      const previous = directories.get(name); if (previous && !stable(previous, info)) throw invalid();
      directories.set(name, info); return info;
    };
    const parents = async (name: string) => {
      await directory(''); const segments = name.split('/');
      for (let count = 1; count < segments.length; count++) await directory(segments.slice(0, count).join('/'));
    };
    const queue = [{ name: '', depth: 0 }];
    const files: { readonly path: string; readonly mode: number; readonly bytes: number; readonly digest: string }[] = [];
    let entries = 0, logicalBytes = 0;
    // Bounded current reads, never cached file/metadata/authority proof. All
    // accepted reads join before traversal failure or inventory publication.
    const pendingReads = new Set<Promise<void>>();
    let readFailed = false;
    const scheduleRead = async (read: () => Promise<void>) => {
      while (pendingReads.size >= 16) await Promise.race(pendingReads);
      if (readFailed) throw invalid();
      const tracked: Promise<void> = Promise.resolve().then(read).then(
        () => { pendingReads.delete(tracked); },
        () => { readFailed = true; pendingReads.delete(tracked); },
      );
      pendingReads.add(tracked);
    };
    let traversalFailure: { readonly cause: unknown } | undefined;
    await directory('');
    try {
      for (let index = 0; index < queue.length; index++) {
        const next = queue[index]; if (!next) throw invalid();
        if (next.depth > bounds.maximumDepth) throw budget('depth', next.depth, bounds.maximumDepth);
        await directory(next.name);
        const stream = await opendir(join(root, next.name), { bufferSize: 1 });
        try {
          for (;;) {
            const entry = await stream.read(); if (!entry) break;
            if (!Number.isSafeInteger(++entries) || entries > bounds.maximumEntries) throw budget('entries', entries, bounds.maximumEntries);
            if (!entry.name || entry.name === '.' || entry.name === '..' || /[\/\\\r\n\0]/u.test(entry.name)) throw invalid();
            const name = next.name ? next.name + '/' + entry.name : entry.name;
            await parents(name);
            const path = join(root, name), named = await lstat(path, { bigint: true });
            if (named.isDirectory() && !named.isSymbolicLink()) {
              await directory(name); queue.push({ name, depth: next.depth + 1 }); continue;
            }
            const mode = Number(named.mode & 0o777n), bytes = Number(named.size);
            if (!named.isFile() || named.isSymbolicLink() || Number(named.uid) !== ownUid() || named.nlink !== 1n
              || ![0o600, 0o644, 0o755].includes(mode) || !Number.isSafeInteger(bytes) || bytes < 0) throw invalid();
            logicalBytes += bytes;
            if (!Number.isSafeInteger(logicalBytes) || logicalBytes > bounds.maximumBytes) throw budget('bytes', logicalBytes, bounds.maximumBytes);
            await scheduleRead(async () => {
              // Admission can wait for another descriptor. Recheck ancestry at the
              // actual open frontier; compare the captured named file to the opened
              // descriptor before any byte is read, just as the serial path did.
              await parents(name);
              const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
              try {
                const identity = await handle.stat({ bigint: true });
                if (!sameFile(named, identity)) throw invalid();
                const retained = filesProof?.retained?.get(name);
                let digest: string;
                // Only a completed generation can supply a retained hash. Still
                // check descriptor/path identity and the complete membership.
                if (!capture && retained && sameFile(identity, retained.identity)) {
                  digest = retained.digest;
                } else {
                  const content = createHash('sha256');
                  await visitArtifactCacheWire(bytes, bounds.maximumBytes,
                    async (buffer, length) => (await handle.read(buffer, 0, length, null)).bytesRead,
                    chunk => { content.update(chunk); if (capture?.path === name) capture.consume(chunk); });
                  digest = 'sha256:' + content.digest('hex');
                }
                const after = await handle.stat({ bigint: true }), finalNamed = await lstat(path, { bigint: true });
                if (!sameFile(identity, after) || !sameFile(identity, finalNamed)) throw invalid();
                filesProof?.observed?.set(name, { identity, digest });
                files.push(Object.freeze({ path: name, mode, bytes, digest }));
              } finally { await handle.close(); }
              await parents(name);
            });
          }
        } finally { await stream.close(); }
        await directory(next.name);
      }
    } catch (cause) { traversalFailure = { cause }; }
    finally { await Promise.all(pendingReads); }
    // A read/currentness error cannot be hidden by a simultaneous traversal
    // budget refusal and accidentally become an optional clean fallback.
    if (readFailed) throw invalid();
    if (traversalFailure) throw traversalFailure.cause;
    for (const name of directories.keys()) await directory(name);
    files.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    const directoryRows = [...directories].map(([path, info]) => Object.freeze({ path, mode: info.mode & 0o777 }))
      .sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
    const content = { apiVersion: 'archimancy.localRuntimeGenerationInventory/v1alpha1', directories: directoryRows, files };
    return Object.freeze({ digest: hash(JSON.stringify(content)), logicalBytes,
      directories: Object.freeze(directoryRows), files: Object.freeze(files) });
  } catch (cause) {
    if (cause instanceof Error && cause.message === 'LOCAL_RUNTIME_GENERATION_INVENTORY_BUDGET_EXCEEDED') throw cause;
    throw invalid(); // Filesystem paths and contents never enter the diagnostic.
  }
}

/** Original generation root remains exactly owned 0700. This wrapper does not
 * admit artifact-style 0755 roots to completed-generation capture/reproof. */
export function observeLocalRuntimeGenerationFiles(root: string,
  supplied: LocalRuntimeGenerationInventoryPolicy): Promise<LocalRuntimeGenerationFileInventory> {
  return observeFiles(root, supplied, [0o700]);
}

/** @internal Data-only observation for parent-side staging publication. A 0755
 * emitted artifact context is readable only under its exact owned 0700 staging
 * root, through owned non-writable canonical ancestors. Uses the SAME bounded
 * inventory visitor; it never registers a joined generation or launch receipt.
 * Identity/metadata before/after are point observations, not writer custody. */
export async function observeLocalRuntimeStagedArtifactFiles(privateRoot: string, context: string,
  supplied: LocalRuntimeGenerationInventoryPolicy, selected?: ApplicationRuntimeExecutionFiles): Promise<LocalRuntimeGenerationFileInventory> {
  const bounds = snapshotLocalRuntimeGenerationInventoryPolicy(supplied);
  try {
    const canonical = (path: string) => isAbsolute(path) && resolve(path) === path && path !== dirname(path) && !/[\r\n\0]/u.test(path);
    if (!canonical(privateRoot) || !canonical(context) || ownUid() === undefined) throw invalid();
    const location = relative(privateRoot, context);
    if (isAbsolute(location) || location === '..' || location.startsWith('..' + sep)) throw invalid();
    const segments = location ? location.split(sep) : [];
    // Same path-depth ceiling as the maintained atomic artifact publisher.
    if (segments.length > 32) throw budget('depth', segments.length, 32);
    const observed: { readonly path: string; readonly info: Stats }[] = [];
    for (let count = 0; count <= segments.length; count++) {
      const path = join(privateRoot, ...segments.slice(0, count)), info = await lstat(path);
      if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== ownUid()
        || !(count ? [0o700, 0o755] : [0o700]).includes(info.mode & 0o777) || await realpath(path) !== path) throw invalid();
      observed.push({ path, info });
    }
    if (selected) {
      const selectedBytes = selected.files.reduce((sum, row) => sum + row.bytes, 0);
      if (!Number.isSafeInteger(selectedBytes) || selectedBytes > bounds.maximumBytes)
        throw budget('bytes', selectedBytes, bounds.maximumBytes);
    }
    const inventory = selected
      ? await observeGeneratedRuntimeExecutionFileInventory(context, privateRoot, selected)
      : await observeFiles(context, bounds, [0o700, 0o755]);
    for (const { path, info } of [...observed].reverse()) {
      if (!stable(info, await lstat(path)) || await realpath(path) !== path) throw invalid();
    }
    return inventory;
  } catch (cause) {
    if (cause instanceof Error && cause.message === 'LOCAL_RUNTIME_GENERATION_INVENTORY_BUDGET_EXCEEDED') throw cause;
    throw new Error('LOCAL_RUNTIME_GENERATION_INVENTORY_INVALID', { cause });
  }
}

interface CompletedInventoryRecord {
  readonly generation: LocalRuntimeCompletedGeneration;
  readonly bounds: Readonly<LocalRuntimeGenerationInventoryPolicy>;
  readonly files: ReadonlyMap<string, VerifiedFile>;
}
const completedInventories = new WeakMap<LocalRuntimeGenerationFileInventory, CompletedInventoryRecord>();

/** @internal Complete byte-set observation after the exact prospective writer
 * joined. No adoption or executable/resolver authority is supplied by this fact. */
export async function captureCompletedLocalRuntimeGenerationInventory(generation: LocalRuntimeCompletedGeneration,
  supplied: LocalRuntimeGenerationInventoryPolicy): Promise<LocalRuntimeGenerationFileInventory> {
  const bounds = snapshotLocalRuntimeGenerationInventoryPolicy(supplied);
  await assertCompletedLocalRuntimeGenerationDirectoryCurrent(generation);
  const files = new Map<string, VerifiedFile>();
  const inventory = await observeFiles(generation.directory, bounds, [0o700], undefined, { observed: files });
  await assertCompletedLocalRuntimeGenerationDirectoryCurrent(generation);
  if (inventory.files.length === 0) throw invalid();
  completedInventories.set(inventory, { generation, bounds, files }); return inventory;
}

/** @internal Reuse the existing inventory/directory records to bind one exact
 * joined writer before byte reproof. Copied/data-only inventories refuse before
 * field access. The returned directory is descriptive, never a custody grant. */
export function completedLocalRuntimeGenerationInventoryWriter(inventory: LocalRuntimeGenerationFileInventory,
  writer: LocalRuntimeCompilerGenerationCompletion): string {
  const record = completedInventories.get(inventory);
  if (!record) throw new Error('LOCAL_RUNTIME_GENERATION_INVENTORY_UNISSUED');
  assertCompletedLocalRuntimeGenerationWriter(record.generation,writer);
  return record.generation.directory;
}

/** @internal Re-hash the exact completed byte set, including empty directories,
 * permissions and assets by default. The warm owner can retain a previously
 * hashed file only while the actual descriptor matches its exact filesystem
 * identity. Data-only observations/copies never become eligible.
 * This is point-in-time storage reproof, not a process-lifetime or lease grant. */
export async function assertCompletedLocalRuntimeGenerationInventoryCurrent(inventory: LocalRuntimeGenerationFileInventory,
  reuseUnchanged = false): Promise<void> {
  const record = completedInventories.get(inventory);
  if (!record) throw new Error('LOCAL_RUNTIME_GENERATION_INVENTORY_UNISSUED');
  let phase: LocalRuntimeGenerationInventoryCurrentnessObservation['phase'] = 'directory-before';
  let comparison: Readonly<{ digestMatches: boolean; logicalBytesMatch: boolean; changes?: Readonly<LocalRuntimeGenerationInventoryChanges> }> | undefined;
  try {
    await assertCompletedLocalRuntimeGenerationDirectoryCurrent(record.generation);
    phase = 'inventory-observation';
    const now = await observeFiles(record.generation.directory, record.bounds, [0o700], undefined,
      reuseUnchanged ? { retained: record.files } : undefined);
    phase = 'inventory-compare';
    comparison = Object.freeze({ digestMatches: now.digest === inventory.digest, logicalBytesMatch: now.logicalBytes === inventory.logicalBytes });
    if (!comparison.digestMatches || !comparison.logicalBytesMatch) {
      comparison = Object.freeze({ ...comparison, changes: summarizeLocalRuntimeGenerationInventoryChanges(inventory, now) });
      throw changed();
    }
    phase = 'directory-after';
    await assertCompletedLocalRuntimeGenerationDirectoryCurrent(record.generation);
  } catch (cause) {
    const refusal = changed();
    const observedBudget = phase === 'inventory-observation' ? localRuntimeGenerationInventoryBudgetObservation(cause) : undefined;
    currentnessObservations.set(refusal, Object.freeze({ phase,
      ...(phase === 'inventory-compare' && comparison ? comparison : {}),
      ...(observedBudget ? { budget: observedBudget } : {}) }));
    throw refusal;
  }
}


/** @internal Verify the maintained retained-debug encoding of the ONE fixed
 * workflow source. Reuses the complete visitor and original nominal inventory;
 * returns no bytes and grants no arbitrary private-file read/launch authority.
 * Both index and packed member must belong to that same unchanged generation.
 * Debug source is capped at 8 MiB decoded/packed, index at 1 MiB. */
export async function assertCompletedLocalRuntimeGenerationWorkflowDebugSource(inventory: LocalRuntimeGenerationFileInventory,
  memberPath: string, expectedDigest: string): Promise<void> {
  const record = completedInventories.get(inventory);
  if (!record) throw new Error('LOCAL_RUNTIME_GENERATION_INVENTORY_UNISSUED');
  const refused = () => new Error('LOCAL_RUNTIME_GENERATION_DEBUG_SOURCE_INVALID');
  const maximumSourceBytes = 8 * 1024 * 1024;
  try {
    if (typeof memberPath !== 'string' || typeof expectedDigest !== 'string' || !/^typekro\/workflows\/[a-z0-9-]+\/workflow-worker\.generated\.ts$/u.test(memberPath)
      || !/^sha256:[a-f0-9]{64}$/u.test(expectedDigest) || inventory.files.some(file => file.path === memberPath)) throw refused();
    const readCaptured = async (path: string, maximumBytes: number) => {
      const file = inventory.files.find(file => file.path === path);
      if (!file || file.bytes > maximumBytes) throw refused();
      const chunks: Buffer[] = []; let bytes = 0;
      await assertCompletedLocalRuntimeGenerationDirectoryCurrent(record.generation);
      const current = await observeFiles(record.generation.directory,record.bounds,[0o700],{ path,consume: chunk => {
        bytes += chunk.byteLength;
        if (bytes > file.bytes || bytes > maximumBytes) throw refused();
        chunks.push(Buffer.from(chunk));
      } });
      if (current.digest !== inventory.digest || current.logicalBytes !== inventory.logicalBytes || bytes !== file.bytes) throw refused();
      await assertCompletedLocalRuntimeGenerationDirectoryCurrent(record.generation);
      return Buffer.concat(chunks,bytes);
    };
    const index: unknown = JSON.parse((await readCaptured('typekro/retained-debug-capsule.json',1024 * 1024)).toString('utf8'));
    if (!index || typeof index !== 'object' || Array.isArray(index)
      || Reflect.get(index,'apiVersion') !== 'archimancy.retainedDebugCapsule/v1alpha1' || Reflect.get(index,'encoding') !== 'gzip-9') throw refused();
    const members: unknown = Reflect.get(index,'members');
    if (!Array.isArray(members) || members.length > record.bounds.maximumEntries) throw refused();
    const original = memberPath.slice('typekro/'.length);
    const matches = members.filter(member => member && typeof member === 'object' && !Array.isArray(member) && Reflect.get(member,'path') === original);
    const member: unknown = matches[0];
    if (matches.length !== 1 || !member || typeof member !== 'object' || Array.isArray(member)) throw refused();
    const keys = ['path','packedPath','bytes','digest','packedBytes','packedDigest'];
    if (Object.keys(member).length !== keys.length || Object.keys(member).some(key => !keys.includes(key))) throw refused();
    const bytes: unknown = Reflect.get(member,'bytes'),packedBytes: unknown = Reflect.get(member,'packedBytes'),packedDigest: unknown = Reflect.get(member,'packedDigest');
    if (Reflect.get(member,'packedPath') !== `${original}.gz` || Reflect.get(member,'digest') !== expectedDigest
      || typeof bytes !== 'number' || !Number.isSafeInteger(bytes) || bytes < 1 || bytes > maximumSourceBytes
      || typeof packedBytes !== 'number' || !Number.isSafeInteger(packedBytes) || packedBytes < 1 || packedBytes > maximumSourceBytes
      || typeof packedDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(packedDigest)) throw refused();
    const packedPath = `${memberPath}.gz`,packedFile = inventory.files.find(file => file.path === packedPath);
    if (!packedFile || packedFile.bytes !== packedBytes || packedFile.digest !== packedDigest) throw refused();
    const raw = gunzipSync(await readCaptured(packedPath,maximumSourceBytes),{ maxOutputLength:bytes });
    if (raw.byteLength !== bytes || `sha256:${createHash('sha256').update(raw).digest('hex')}` !== expectedDigest) throw refused();
  } catch { throw refused(); } // Never expose index contents, provider data or paths.
}


/** @internal Complete files within one artifact context, observed under a joined
 * generation. A matching digest compares stored bytes only: it is NOT an execution
 * closure, resolver witness, private-input proof or permission to keep a process.
 * In particular, filesystem builtins and outside-context reads stay unqualified. */
export type LocalRuntimeArtifactFileInventory = LocalRuntimeGenerationFileInventory;
const artifactInventories = new WeakMap<LocalRuntimeArtifactFileInventory, LocalRuntimeGenerationFileInventory>();

/** @internal Project the already bounded complete inventory, without another
 * full-source read per artifact. The caller must separately bind a context to fresh
 * lowering; paths or decoded inventories cannot supply completed-generation origin. Every
 * file and empty directory is included, even when absent from an esbuild map. */
export function captureCompletedLocalRuntimeArtifactFiles(inventory: LocalRuntimeGenerationFileInventory,
  contextDirectory: string): LocalRuntimeArtifactFileInventory {
  const record = completedInventories.get(inventory);
  if (!record) throw new Error('LOCAL_RUNTIME_GENERATION_INVENTORY_UNISSUED');
  if (typeof contextDirectory !== 'string' || !isAbsolute(contextDirectory) || resolve(contextDirectory) !== contextDirectory
    || /[\r\n\0]/u.test(contextDirectory)) throw new Error('LOCAL_RUNTIME_ARTIFACT_FILE_CONTEXT_INVALID');
  const location = relative(record.generation.directory, contextDirectory);
  if (isAbsolute(location) || location === '..' || location.startsWith('..' + sep)) throw new Error('LOCAL_RUNTIME_ARTIFACT_FILE_CONTEXT_INVALID');
  const prefix = location.split(sep).join('/');
  if (!inventory.directories.some(value => value.path === prefix)) throw new Error('LOCAL_RUNTIME_ARTIFACT_FILE_CONTEXT_INVALID');
  const within = (path: string) => prefix === '' || path === prefix || path.startsWith(prefix + '/');
  const local = (path: string) => prefix === '' ? path : path === prefix ? '' : path.slice(prefix.length + 1);
  const directories = Object.freeze(inventory.directories.filter(value => within(value.path))
    .map(value => Object.freeze({ path: local(value.path), mode: value.mode })));
  const files = Object.freeze(inventory.files.filter(value => within(value.path))
    .map(value => Object.freeze({ ...value, path: local(value.path) })));
  if (files.length === 0) throw new Error('LOCAL_RUNTIME_ARTIFACT_FILE_CONTEXT_INVALID');
  const logicalBytes = files.reduce((total, value) => total + value.bytes, 0);
  const content = { apiVersion: 'archimancy.localRuntimeArtifactFiles/v1alpha1', directories, files };
  const result = Object.freeze({ digest: hash(JSON.stringify(content)), logicalBytes, directories, files });
  artifactInventories.set(result, inventory); return result;
}

/** @internal Re-prove the original joined generation, including its custody and
 * siblings. Projection equality never turns a structural copy into a witness.
 * Reproof does not issue launch eligibility; consumers must still establish the
 * execution footprint and current selected-plan/private-input compatibility. */
export async function assertCompletedLocalRuntimeArtifactFilesCurrent(inventory: LocalRuntimeArtifactFileInventory): Promise<void> {
  const generation = artifactInventories.get(inventory);
  if (!generation) throw new Error('LOCAL_RUNTIME_ARTIFACT_FILE_INVENTORY_UNISSUED');
  await assertCompletedLocalRuntimeGenerationInventoryCurrent(generation);
}
