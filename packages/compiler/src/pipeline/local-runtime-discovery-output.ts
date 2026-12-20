/**
 * Private discovery output. The original issuer reserves this
 * role inside its EXISTING retention budget and bind that exact inventory
 * policy to the ORIGINAL request. A reader token proves only the checked root;
 * this module does not create that token or add a witness/read/launch root.
 *
 * All files remain retained. No cleanup, adoption, API close or capacity reset.
 * Physical census is a bounded cooperative observation, not an OS quota or
 * an atomic defence against a malicious same-UID writer.
 */
import { createHash } from 'node:crypto';
import { constants, type BigIntStats } from 'node:fs';
import { lstat, mkdtemp, open, opendir, realpath } from 'node:fs/promises';
import { join } from 'node:path';
import { types } from 'node:util';
import type { BuildResult } from 'esbuild';
import {
  type LocalRuntimeGenerationInventoryPolicy,
  snapshotLocalRuntimeGenerationInventoryPolicy,
} from './local-runtime-generation-inventory.js';
import {
  type RuntimeDiscoveryRootReader,
  currentRuntimeDiscoveryRootReader,
} from './local-runtime-discovery-root.js';

const issuedFailures = new WeakSet<Error>();
const issuedFailure = (code: string) => {
  const cause = new Error(code); issuedFailures.add(cause); return cause;
};
const invalid = () => issuedFailure('LOCAL_RUNTIME_DISCOVERY_ROOT_UNISSUED');
const capacity = () => issuedFailure('LOCAL_RUNTIME_DISCOVERY_ROOT_BUDGET_EXCEEDED');
/** Internal filesystem failures expose no path, message or native payload.
 * Authored/compiler build diagnostics remain outside this IO-only corridor. */
async function privateIo<T>(use: () => Promise<T>): Promise<T> {
  try { return await use(); }
  catch (cause) { throw cause instanceof Error && issuedFailures.has(cause) ? cause : invalid(); }
}
const same = (a: BigIntStats, b: BigIntStats) =>
  a.dev === b.dev && a.ino === b.ino && a.uid === b.uid && a.gid === b.gid
  && a.mode === b.mode && a.nlink === b.nlink && a.size === b.size
  && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs;
const meta = (s: BigIntStats) => [s.dev, s.ino, s.mode, s.uid, s.gid,
  s.nlink, s.size, s.mtimeNs, s.ctimeNs].map(n => n.toString());
const uid = () => { const value = process.geteuid?.(); if (value === undefined) throw invalid(); return BigInt(value); };

/** Metadata only, before reading ANY generated body. The exact role has only
 * .archimancy-tmp-discovery-XXXXXX directories and at most one entrypoint.mjs in each.
 * An empty directory from a failed build still consumes its entry budget.
 * Unknown/link/private/extra names fail the whole role, never get omitted. */
async function observeCensus(reader: RuntimeDiscoveryRootReader,
  policy: Readonly<LocalRuntimeGenerationInventoryPolicy>) {
  const root = await currentRuntimeDiscoveryRootReader(reader);
  const before = await lstat(root, { bigint: true });
  let entries = 0, bytes = 0, directories = 0;
  const metadata: string[][] = [];
  const count = () => {
    if (!Number.isSafeInteger(++entries) || entries > policy.maximumEntries) throw capacity();
  };
  for await (const child of await opendir(root, { bufferSize: 1 })) {
    count();
    if (!/^\.archimancy-tmp-discovery-[A-Za-z0-9]{6}$/u.test(child.name)) throw invalid();
    const path = join(root, child.name), a = await lstat(path, { bigint: true });
    if (!a.isDirectory() || a.isSymbolicLink() || a.dev !== before.dev
      || a.uid !== uid() || (a.mode & 0o777n) !== 0o700n
      || await realpath(path) !== path) throw invalid();
    if (policy.maximumDepth < 1) throw capacity();
    directories++; metadata.push([child.name, ...meta(a)]);
    let files = 0;
    for await (const member of await opendir(path, { bufferSize: 1 })) {
      count();
      if (++files !== 1 || member.name !== 'entrypoint.mjs') throw invalid();
      if (policy.maximumDepth < 1) throw capacity();
      const file = join(path, member.name), stat = await lstat(file, { bigint: true });
      if (!stat.isFile() || stat.isSymbolicLink() || stat.dev !== before.dev
        || stat.uid !== uid() || stat.nlink !== 1n
        || (stat.mode & 0o777n) !== 0o600n || await realpath(file) !== file
        || stat.size < 0n) throw invalid();
      if (stat.size > BigInt(policy.maximumBytes)) throw capacity();
      bytes += Number(stat.size); metadata.push([`${child.name}/entrypoint.mjs`, ...meta(stat)]);
      if (!Number.isSafeInteger(bytes) || bytes > policy.maximumBytes) throw capacity();
      if (!same(stat, await lstat(file, { bigint: true }))) throw invalid();
    }
    if (!same(a, await lstat(path, { bigint: true }))) throw invalid();
  }
  if (!same(before, await lstat(root, { bigint: true }))
    || await currentRuntimeDiscoveryRootReader(reader) !== root) throw invalid();
  metadata.sort((a, b) => (a[0] ?? '') < (b[0] ?? '') ? -1 : (a[0] ?? '') > (b[0] ?? '') ? 1 : 0);
  const metadataDigest = createHash('sha256').update(JSON.stringify([meta(before), metadata])).digest('hex');
  return Object.freeze({ root, entries, bytes, directories, metadataDigest });
}

const census = (reader: RuntimeDiscoveryRootReader,
  policy: Readonly<LocalRuntimeGenerationInventoryPolicy>) =>
  privateIo(() => observeCensus(reader, policy));

/** Exact one-output DATA inspection after the genuine compiler build.
 * The fixed caller MUST use the maintained discovery options with write:false.
 * This bounds any additional memory-to-file publication; it is not a claim that
 * esbuild allocated no larger internal buffer before this return. */
function outputBytes(result: BuildResult, expectedFile: string, maximum: number): Uint8Array {
  if (!result || typeof result !== 'object' || types.isProxy(result)) throw invalid();
  const files = Object.getOwnPropertyDescriptor(result, 'outputFiles');
  if (!files?.enumerable || !Object.hasOwn(files, 'value')
    || !Array.isArray(files.value) || types.isProxy(files.value)
    || Object.getPrototypeOf(files.value) !== Array.prototype
    || Reflect.ownKeys(files.value).length !== 2 || files.value.length !== 1) throw invalid();
  const descriptor = Object.getOwnPropertyDescriptor(files.value, '0');
  if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) throw invalid();
  const value: unknown = descriptor.value;
  if (!value || typeof value !== 'object' || types.isProxy(value)) throw invalid();
  const file = Object.getOwnPropertyDescriptor(value, 'path');
  const contents = Object.getOwnPropertyDescriptor(value, 'contents');
  if (!file?.enumerable || !Object.hasOwn(file, 'value') || file.value !== expectedFile
    || !contents?.enumerable || !Object.hasOwn(contents, 'value')
    || !(contents.value instanceof Uint8Array) || types.isProxy(contents.value)
    || contents.value.byteLength < 1 || contents.value.byteLength > maximum) throw capacity();
  return contents.value;
}

/** Fixed child-local writer, one pending operation. Original cold/warm slot
 * ownership and the parent reservation MUST prevent concurrent foreign writers.
 * The actual fixed child creates this once; this is not a retry factory.
 * A failed/ambiguous operation latches, preserves bytes and cannot free quota. */
export function createRuntimeDiscoveryOutputWriter(reader: RuntimeDiscoveryRootReader,
  capturedPolicy: LocalRuntimeGenerationInventoryPolicy) {
  const policy = snapshotLocalRuntimeGenerationInventoryPolicy(capturedPolicy);
  let state: 'open' | 'closing' | 'closed' = 'open', failed = false;
  let pending: Promise<unknown> | undefined, closing: Promise<void> | undefined;
  const current = () => { if (state !== 'open' || failed) throw invalid(); };
  return Object.freeze({
    build(use: (file: string) => Promise<BuildResult>): Promise<Readonly<{
      directory: string; file: string; result: BuildResult;
    }>> {
      if (state !== 'open' || failed || pending !== undefined
        || typeof use !== 'function' || types.isProxy(use)) return Promise.reject(invalid());
      const task = (async () => {
        current();
        const before = await census(reader, policy); current();
        // Reserve space for BOTH directory and file before filesystem effects.
        // The parent already reserves the full original per-role byte budget.
        if (policy.maximumDepth < 1 || before.entries + 2 > policy.maximumEntries
          || before.bytes >= policy.maximumBytes) throw capacity();
        // Keep the established callback scratch namespace under this SAME
        // allocated role. No reader/root/quota/currentness/retention change.
        const directory = await privateIo(() => mkdtemp(join(before.root, '.archimancy-tmp-discovery-')));
        const file = join(directory, 'entrypoint.mjs');
        await currentRuntimeDiscoveryRootReader(reader); current();
        const result = await use(file);
        const bytes = outputBytes(result, file, policy.maximumBytes - before.bytes);
        current();
        await privateIo(async () => {
          const dir = await lstat(directory, { bigint: true });
          if (!dir.isDirectory() || dir.isSymbolicLink() || dir.dev !== (await lstat(before.root, { bigint: true })).dev
            || dir.uid !== uid() || (dir.mode & 0o777n) !== 0o700n
            || await realpath(directory) !== directory) throw invalid();
          await currentRuntimeDiscoveryRootReader(reader); current();
          const fd = await open(file, constants.O_WRONLY | constants.O_CREAT
            | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
          try { current(); await fd.writeFile(bytes); await fd.sync(); }
          finally { await fd.close(); }
        });
        // Full write/sync/close and the complete fresh metadata census MUST
        // succeed before a path/result may reach discovery or module import.
        current();
        const after = await census(reader, policy); current();
        if (after.root !== before.root || after.entries !== before.entries + 2
          || after.bytes !== before.bytes + bytes.byteLength
          || after.directories !== before.directories + 1) throw invalid();
        return Object.freeze({ directory, file, result });
      })().catch(cause => { failed = true; throw cause; });
      pending = task;
      void task.then(() => { if (pending === task) pending = undefined; },
        () => { if (pending === task) pending = undefined; });
      return task;
    },
    /** Final byte-only reproof uses the SAME maintained build options but
     * write:false, so every warm request need not retain another directory.
     * Its bytes are bounded under the original inventory maximum. Metadata
     * equality here is denial-only and never substitutes for file hashes,
     * module-load witness, source closure or cold-baseline currentness. */
    reprove(use: (file: string) => Promise<BuildResult>): Promise<Uint8Array> {
      if (state !== 'open' || failed || pending !== undefined
        || typeof use !== 'function' || types.isProxy(use)) return Promise.reject(invalid());
      const task = (async () => {
        current();
        const before = await census(reader, policy); current();
        const file = join(before.root, 'byte-reproof-only-never-persisted.mjs');
        const result = await use(file);
        const bytes = outputBytes(result, file, policy.maximumBytes);
        const after = await census(reader, policy); current();
        if (after.root !== before.root || after.metadataDigest !== before.metadataDigest) throw invalid();
        return bytes;
      })().catch(cause => { failed = true; throw cause; });
      pending = task;
      void task.then(() => { if (pending === task) pending = undefined; },
        () => { if (pending === task) pending = undefined; });
      return task;
    },
    /** Memory retirement only. Original owner must join the child's real
     * operation/processes before retiring the reader or parent reservation. */
    close(): Promise<void> {
      if (closing) return closing;
      state = 'closing';
      closing = (async () => {
        await pending?.catch(() => {});
        state = 'closed';
      })();
      return closing;
    },
    observation: () => Object.freeze({
      state, failed, pending: pending !== undefined,
      diagnosticOnly: true, classificationAuthoritative: false,
    }),
  });
}
