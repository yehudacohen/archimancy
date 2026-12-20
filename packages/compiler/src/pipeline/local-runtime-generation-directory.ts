import { randomUUID } from 'node:crypto';
import type { Stats } from 'node:fs';
import { lstat, mkdir, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { assertLocalRuntimeCompilerGenerationCompletion, type LocalRuntimeCompilerGenerationCompletion } from './local-runtime-compiler-process.js';

const invalid = () => new Error('LOCAL_RUNTIME_GENERATION_DIRECTORY_INVALID');
const ownUid = () => process.geteuid?.() ?? process.getuid?.();
const same = (before: Stats, after: Stats) => before.dev === after.dev && before.ino === after.ino && before.uid === after.uid && before.gid === after.gid;

/** @internal Prospective directory custody only; the path is not a receipt. */
export interface LocalRuntimeGenerationAllocation { readonly directory: string; }
/** @internal Joined writer + original allocated-directory binding only. This
 * does not prove complete bytes, resolver closure, pins or execution authority. */
export interface LocalRuntimeCompletedGeneration { readonly directory: string; }
interface AllocationRecord {
  readonly directory: string;
  readonly contentKey: string;
  readonly parents: readonly { readonly path: string; readonly identity: Stats }[];
  writer?: LocalRuntimeCompilerGenerationCompletion;
  completed?: LocalRuntimeCompletedGeneration;
}
const allocations = new WeakMap<LocalRuntimeGenerationAllocation, AllocationRecord>();
const completed = new WeakMap<LocalRuntimeCompletedGeneration, AllocationRecord>();

async function directory(path: string, expected?: Stats): Promise<Stats> {
  try {
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== ownUid() || (info.mode & 0o777) !== 0o700
      || await realpath(path) !== path || expected && !same(expected, info)) throw invalid();
    return info;
  } catch (cause) {
    const code = cause instanceof Error ? Object.getOwnPropertyDescriptor(cause, 'code')?.value : undefined;
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM', 'ELOOP'].includes(code)) throw invalid();
    throw cause;
  }
}
async function current(record: AllocationRecord): Promise<void> {
  // Check the full original ancestry in both directions. Sibling allocations
  // may change parent timestamps, but replacing a parent inode is not adoption.
  for (const parent of record.parents) await directory(parent.path, parent.identity);
  for (const parent of [...record.parents].reverse()) await directory(parent.path, parent.identity);
}

/** @internal Prospective emission only. Repeated keys allocate exclusive fresh
 * paths; neither a supplied path nor an on-disk marker can open an old directory.
 * The receipt retains original parent identities without owning deletion. */
export async function allocateLocalRuntimeGeneration(privateRoot: string, contentKey: string): Promise<LocalRuntimeGenerationAllocation> {
  if (!isAbsolute(privateRoot) || resolve(privateRoot) !== privateRoot || privateRoot === dirname(privateRoot)
    || /[\r\n\0]/u.test(privateRoot) || !/^[a-f0-9]{64}$/u.test(contentKey) || ownUid() === undefined) throw invalid();
  const beforeRoot = await directory(privateRoot), runtimeRoot = join(privateRoot, 'runtime');
  try { await mkdir(runtimeRoot, { mode: 0o700 }); }
  catch (cause) { if (!cause || typeof cause !== 'object' || Reflect.get(cause, 'code') !== 'EEXIST') throw cause; }
  const beforeRuntime = await directory(runtimeRoot);
  const output = join(runtimeRoot, `${contentKey}-${randomUUID()}`);
  await mkdir(output, { mode: 0o700, recursive: false });
  const generation = await directory(output);
  const record: AllocationRecord = { directory: output, contentKey, parents: [
    { path: privateRoot, identity: beforeRoot }, { path: runtimeRoot, identity: beforeRuntime }, { path: output, identity: generation },
  ] };
  await current(record);
  const receipt = Object.freeze({ directory: output }); allocations.set(receipt, record); return receipt;
}

/** Existing clean emission keeps its string API. No new reuse policy is enabled. */
export async function createLocalRuntimeGenerationDirectory(privateRoot: string, contentKey: string): Promise<string> {
  return (await allocateLocalRuntimeGeneration(privateRoot, contentKey)).directory;
}

/** @internal A structural copy is not a prospective allocation. File contents
 * may still be emitted here; this checks directories, never byte completeness. */
export async function assertAllocatedLocalRuntimeGenerationCurrent(value: LocalRuntimeGenerationAllocation): Promise<void> {
  const record = allocations.get(value); if (!record) throw invalid(); await current(record);
}


/** @internal Pure correspondence with the existing prospective record, before
 * any file read. A path prefix or copied allocation cannot recover its key. */
export function assertAllocatedLocalRuntimeGenerationIdentity(value: LocalRuntimeGenerationAllocation,
  contentKey: string, directory: string): void {
  const record = allocations.get(value);
  if (!record || record.contentKey !== contentKey || record.directory !== directory) throw invalid();
}

/** @internal Negative-only mutable allocation origin. This permits no file
 * operation/byte adoption: the original issuer and reservation stay separate.
 * A copied allocation, completed output, writer-bound generation or wrong fixed
 * key/directory refuses BEFORE metadata IO and again after ancestry reproof. */
export async function assertAllocatedLocalRuntimeGenerationWritable(
  value: LocalRuntimeGenerationAllocation, contentKey: string, directory: string): Promise<void> {
  const record=allocations.get(value);
  if(!record||record.contentKey!==contentKey||record.directory!==directory
    ||record.writer!==undefined||record.completed!==undefined)throw invalid();
  await current(record);
  if(record.writer!==undefined||record.completed!==undefined)throw invalid();
}

/** @internal Join the exact prospective allocation to the parent-issued writer
 * completion. Origin checks precede disk access. Concurrent equal calls converge
 * on one receipt; another writer cannot silently replace the completed binding. */
export async function completeAllocatedLocalRuntimeGeneration(allocation: LocalRuntimeGenerationAllocation,
  writer: LocalRuntimeCompilerGenerationCompletion): Promise<LocalRuntimeCompletedGeneration> {
  const record = allocations.get(allocation); if (!record) throw invalid();
  assertLocalRuntimeCompilerGenerationCompletion(writer, record.directory);
  await current(record);
  if (record.completed) { if (record.writer !== writer) throw invalid(); return record.completed; }
  const receipt = Object.freeze({ directory: record.directory });
  record.writer = writer; record.completed = receipt; completed.set(receipt, record); return receipt;
}

/** @internal Exact writer correspondence from the existing completed record.
 * A second genuine writer for the same path cannot borrow the first inventory.
 * No file read, pin, current-selection or launch authority is issued here. */
export function assertCompletedLocalRuntimeGenerationWriter(value: LocalRuntimeCompletedGeneration,
  writer: LocalRuntimeCompilerGenerationCompletion): void {
  const record = completed.get(value);
  if (!record || record.completed !== value || !record.writer || record.writer !== writer) throw invalid();
  assertLocalRuntimeCompilerGenerationCompletion(writer,record.directory);
}

/** @internal Directory custody for a completed writer, not an immutable-file,
 * selected-plan, issuer-lifetime or launch proof. No copying/adoption is allowed. */
export async function assertCompletedLocalRuntimeGenerationDirectoryCurrent(value: LocalRuntimeCompletedGeneration): Promise<void> {
  const record = completed.get(value);
  if (!record || record.completed !== value || !record.writer) throw invalid();
  assertLocalRuntimeCompilerGenerationCompletion(record.writer, record.directory);
  await current(record);
}
