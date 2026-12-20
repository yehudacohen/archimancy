import { constants, type Stats } from 'node:fs';
import { lstat, mkdir, open, opendir, link, unlink, rmdir, realpath } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import type { ArtifactBuildOutput } from './artifact-build-cache.js';
import { decodeArtifactOutputPlacementDescription, describeArtifactOutputMembers, describeArtifactOutputPlacement, type ArtifactOutputPlacementDescription } from './artifact-output-placement.js';
import { assertArtifactOutputPlacementCurrent } from './artifact-output-reproof.js';
import { readArtifactCacheWire } from './artifact-cache-wire.js';

export interface ArtifactOutputPublisherPolicy {
  readonly maximumPlacements: number;
  readonly maximumStoredBytes: number;
  readonly maximumOutputBytes: number;
  readonly maximumOutputs: number;
}
export interface ArtifactOutputPlacement {
  readonly directory: string;
  readonly entrypoint: string;
  readonly digest: string;
}
/** Only a publisher-issued placement has a persistent reference. Existing
 * read-only borrowers keep their original placement/pin contract and writer
 * lifetime; this subtype supplies no nominal adoption or execution authority. */
export interface PublishedArtifactOutputPlacement extends ArtifactOutputPlacement {
  /** Opaque UUID scoped to this private publisher root; never execution authority. */
  readonly reference: string;
}
export interface ArtifactOutputPlacementPin {
  readonly placement: ArtifactOutputPlacement;
  assertCurrent(): Promise<void>;
  release(): void;
}
// Privileged compiler storage policy, unrelated to application/provider capacity.
const defaults: ArtifactOutputPublisherPolicy = Object.freeze({ maximumPlacements: 32, maximumStoredBytes: 512 * 1024 * 1024,
  maximumOutputBytes: 256 * 1024 * 1024, maximumOutputs: 32 });
const ownUid = () => process.geteuid?.() ?? process.getuid?.();
const invalid = () => new Error('ARTIFACT_OUTPUT_PUBLICATION_INVALID');
const publicationBudget = (limit: 'pointer-bytes' | 'placements' | 'stored-bytes', observed: number, maximum: number) =>
  new Error('ARTIFACT_OUTPUT_PUBLICATION_BUDGET_EXCEEDED', {
    cause: new Error(`ARTIFACT_OUTPUT_PUBLICATION_CAPACITY limit=${limit} observed=${observed} maximum=${maximum}`),
  });
const same = (a: Stats, b: Stats) => a.dev === b.dev && a.ino === b.ino && a.uid === b.uid;
const code = (cause: unknown) => cause && typeof cause === 'object' ? Object.getOwnPropertyDescriptor(cause, 'code')?.value : undefined;
const pointerLimit = 128 * 1024;
const referencePattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
const objectPattern = /^object-[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/u;
interface Record { readonly pointer: string; readonly bytes: string; readonly description: ArtifactOutputPlacementDescription; readonly placement: PublishedArtifactOutputPlacement; }

/** @internal One API-host publisher lifetime. The exclusive lock has no expiry,
 * stale adoption or automatic reclaim. Published bytes are never evicted here;
 * full/ambiguous storage must cause the caller to use its clean path. This is
 * byte placement only: no cached graph, callable, private input or effect grant. */
export async function createPrivateArtifactOutputPublisher(root: string, supplied: ArtifactOutputPublisherPolicy = defaults) {
  const policy = Object.freeze({ ...supplied });
  if (!isAbsolute(root) || resolve(root) !== root || root === dirname(root) || ownUid() === undefined
    || Object.values(policy).some(value => !Number.isSafeInteger(value) || value < 1)
    || policy.maximumOutputs > 32 || policy.maximumPlacements > 1024) throw invalid();
  const directory = async (path: string, expected?: Stats) => {
    const info = await lstat(path);
    if (!info.isDirectory() || info.isSymbolicLink() || info.uid !== ownUid() || (info.mode & 0o777) !== 0o700
      || await realpath(path) !== path || expected && !same(info, expected)) throw invalid();
    return info;
  };
  await directory(dirname(root));
  try { await mkdir(root, { mode: 0o700 }); } catch (cause) { if (code(cause) !== 'EEXIST') throw invalid(); }
  const rootIdentity = await directory(root);
  const lockPath = join(root, '.publisher-lock');
  const lock = await open(lockPath, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  let lockIdentity: Stats;
  try { await lock.writeFile(randomUUID() + '\n'); await lock.sync(); lockIdentity = await lock.stat(); }
  catch (cause) { await lock.close(); throw cause; }
  let phase: 'open' | 'closing' | 'closed' = 'open', outstanding = 0, serial: Promise<void> = Promise.resolve();
  let closing: Promise<void> | undefined;
  const records = new WeakMap<ArtifactOutputPlacement, Record>();
  const issuedPlacements = new Map<string, Record>();
  const current = async () => {
    if (phase === 'closed') throw invalid();
    await directory(root, rootIdentity);
    const named = await lstat(lockPath), held = await lock.stat();
    if (!same(named, lockIdentity) || !same(held, lockIdentity) || !named.isFile() || named.isSymbolicLink()
      || named.nlink !== 1 || (named.mode & 0o777) !== 0o600
      || held.size !== lockIdentity.size || held.mtimeMs !== lockIdentity.mtimeMs || held.ctimeMs !== lockIdentity.ctimeMs) throw invalid();
  };
  const readPointer = async (path: string): Promise<string> => {
    const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const before = await handle.stat();
      if (!before.isFile() || before.uid !== ownUid() || before.nlink !== 1 || (before.mode & 0o777) !== 0o600 || before.size > pointerLimit) throw invalid();
      const bytes = await readArtifactCacheWire(before.size, pointerLimit, async (buffer, length) => (await handle.read(buffer, 0, length, null)).bytesRead);
      const after = await handle.stat(), named = await lstat(path);
      if (!same(before, after) || !same(before, named) || !named.isFile() || named.isSymbolicLink() || named.nlink !== 1
        || (named.mode & 0o777) !== 0o600 || before.size !== after.size || before.size !== named.size
        || before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs || before.mtimeMs !== named.mtimeMs || before.ctimeMs !== named.ctimeMs) throw invalid();
      return bytes.toString('utf8');
    } finally { await handle.close(); }
  };
  const pointerBytes = (name: string, description: ArtifactOutputPlacementDescription) => JSON.stringify({ version: 1, directory: name, description }) + '\n';
  const resolvePointer = async (description: ArtifactOutputPlacementDescription): Promise<Record | undefined> => {
    const pointer = join(root, description.digest.slice(7) + '.json');
    let bytes: string;
    try { bytes = await readPointer(pointer); } catch (cause) { if (code(cause) === 'ENOENT') return undefined; throw cause; }
    let value: unknown; try { value = JSON.parse(bytes); } catch { throw invalid(); }
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
    const name: unknown = Object.getOwnPropertyDescriptor(value, 'directory')?.value;
    if (typeof name !== 'string' || !objectPattern.test(name) || bytes !== pointerBytes(name, description)) throw invalid();
    const destination = join(root, name);
    // The pointer on disk is the lookup authority. Keep a stable handle and
    // its descriptor stamps when this owner previously opened the same record.
    const prior = issuedPlacements.get(pointer);
    if (prior?.bytes === bytes) {
      await assertArtifactOutputPlacementCurrent(destination, prior.description);
      return prior;
    }
    await assertArtifactOutputPlacementCurrent(destination, description);
    const placement = Object.freeze({ reference: name.slice(7), directory: destination, entrypoint: join(destination, description.entrypoint), digest: description.digest });
    const record = { pointer, bytes, description, placement };
    records.set(placement, record);
    if (issuedPlacements.size < policy.maximumPlacements || prior) issuedPlacements.set(pointer, record);
    return record;
  };
  // Count actual private bytes, including incomplete/orphaned objects. No record
  // can understate disk use, and no old/foreign member is deleted to make room.
  const usage = async () => {
    let bytes = 0, placements = 0, entries = 0;
    const walk = async (path: string, depth: number) => {
      if (depth > 32) throw invalid(); await directory(path);
      const handle = await opendir(path, { bufferSize: 1 });
      try { for (;;) {
        const item = await handle.read(); if (!item) break;
        if (++entries > policy.maximumPlacements * (policy.maximumOutputs * 33 + 2) + 1) throw invalid();
        const member = join(path, item.name), info = await lstat(member);
        if (path === root && item.name === '.publisher-lock') continue;
        if (path === root) {
          if (item.isDirectory() && objectPattern.test(item.name)) placements++;
          else if (!item.isFile() || !/^[a-f0-9]{64}\.json$/u.test(item.name)) throw invalid();
        }
        if (info.isDirectory() && !info.isSymbolicLink()) await walk(member, depth + 1);
        else {
          if (!info.isFile() || info.isSymbolicLink() || info.uid !== ownUid() || info.nlink !== 1
            || ![0o600, 0o644, 0o755].includes(info.mode & 0o777) || !Number.isSafeInteger(info.size)) throw invalid();
          bytes += info.size;
          if (!Number.isSafeInteger(bytes) || bytes > policy.maximumStoredBytes) throw invalid();
        }
      } } finally { await handle.close(); }
    };
    await walk(root, 0); return { bytes, placements };
  };
  const enqueue = <T>(use: () => Promise<T>): Promise<T> => {
    if (phase !== 'open') return Promise.reject(invalid());
    const result = serial.then(use); serial = result.then(() => {}, () => {}); return result;
  };
  return Object.freeze({
    /** Existing owner lock only; no placement, adoption or execution grant. */
    assertStorageCurrent: current,
    /** Resolve a content address from an existing compiler-observed file
     * table, without asking the writer to supply a second copy of its bytes. */
    find(entrypoint: string, entries: ArtifactOutputPlacementDescription['entries']): Promise<PublishedArtifactOutputPlacement | undefined> {
      const description = describeArtifactOutputMembers(entrypoint, entries, policy);
      return enqueue(async () => {
        await current();
        const record = await resolvePointer(description);
        await current();
        return record?.placement;
      });
    },
    /** Reopen immutable output DATA in a new publisher lifetime. No caller
     * descriptor, output bytes, evaluated graph or previous nominal pin is
     * accepted. The bounded existing pointer set and every selected file are
     * revalidated; a fresh pin remains necessary before retaining placement. */
    reopen(reference: string): Promise<PublishedArtifactOutputPlacement | undefined> {
      if (typeof reference !== 'string' || !referencePattern.test(reference)) return Promise.reject(invalid());
      return enqueue(async () => {
        await current();
        const used = await usage();
        if (used.placements > policy.maximumPlacements) throw invalid();
        const pointers: string[] = [];
        let members = 0, placements = 0;
        const stream = await opendir(root, { bufferSize: 1 });
        try { for (;;) {
          const entry = await stream.read(); if (!entry) break;
          if (++members > policy.maximumPlacements * 2 + 1) throw invalid();
          if (entry.name === '.publisher-lock' && entry.isFile()) continue;
          if (entry.isDirectory() && objectPattern.test(entry.name)) {
            if (++placements > policy.maximumPlacements) throw invalid();
          } else if (entry.isFile() && /^[a-f0-9]{64}\.json$/u.test(entry.name)) {
            if (pointers.length >= policy.maximumPlacements) throw invalid();
            pointers.push(entry.name);
          } else throw invalid();
        } } finally { await stream.close(); }
        let selected: Record | undefined, metadataBytes = 0;
        for (const name of pointers.sort()) {
          const bytes = await readPointer(join(root, name));
          metadataBytes += Buffer.byteLength(bytes);
          if (metadataBytes > policy.maximumStoredBytes) throw invalid();
          let value: unknown; try { value = JSON.parse(bytes); } catch { throw invalid(); }
          if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
          const directory: unknown = Object.getOwnPropertyDescriptor(value, 'directory')?.value;
          const metadata: unknown = Object.getOwnPropertyDescriptor(value, 'description')?.value;
          const serialized = JSON.stringify(metadata);
          if (typeof directory !== 'string' || !objectPattern.test(directory) || serialized === undefined) throw invalid();
          const description = decodeArtifactOutputPlacementDescription(serialized, policy);
          if (name !== description.digest.slice(7) + '.json' || bytes !== pointerBytes(directory, description)) throw invalid();
          if (directory === 'object-' + reference) {
            if (selected) throw invalid();
            selected = await resolvePointer(description);
            if (!selected || selected.bytes !== bytes || selected.placement.reference !== reference) throw invalid();
          }
        }
        await current();
        return selected?.placement;
      });
    },
    publish(inputRoot: string, entrypoint: string, outputs: readonly ArtifactBuildOutput[]): Promise<PublishedArtifactOutputPlacement> {
      // Snapshot before the first await; caller mutation cannot alter a publish.
      const original = describeArtifactOutputPlacement(inputRoot, entrypoint, outputs, { maximumOutputBytes: policy.maximumOutputBytes, maximumOutputs: policy.maximumOutputs });
      const copied = outputs.map(output => ({ path: output.path, mode: output.mode, contents: new Uint8Array(output.contents) }));
      const description = describeArtifactOutputPlacement(inputRoot, entrypoint, copied, { maximumOutputBytes: policy.maximumOutputBytes, maximumOutputs: policy.maximumOutputs });
      if (description.digest !== original.digest) return Promise.reject(invalid());
      return enqueue(async () => {
        await current();
        const prior = await resolvePointer(description); if (prior) return prior.placement;
        const used = await usage(), name = 'object-' + randomUUID(), bytes = pointerBytes(name, description);
        const pointerSize = Buffer.byteLength(bytes);
        const reservedBytes = used.bytes + description.logicalBytes + pointerSize;
        if (pointerSize > pointerLimit) throw publicationBudget('pointer-bytes', pointerSize, pointerLimit);
        if (used.placements >= policy.maximumPlacements) throw publicationBudget('placements', used.placements + 1, policy.maximumPlacements);
        if (reservedBytes > policy.maximumStoredBytes) throw publicationBudget('stored-bytes', reservedBytes, policy.maximumStoredBytes);
        const destination = join(root, name); await mkdir(destination, { mode: 0o700 });
        const destinationIdentity = await directory(destination), createdDirectories = new Map<string, Stats>([[destination, destinationIdentity]]);
        const createdFiles: { path: string; identity: Stats }[] = [];
        let stage: string | undefined, stageIdentity: Stats | undefined, published = false;
        try {
          for (const output of copied) {
            const member = description.entries.find(row => join(inputRoot, row.path) === output.path); if (!member) throw invalid();
            const segments = member.path.split('/'); let parent = destination;
            for (const segment of segments.slice(0, -1)) {
              const path = join(parent, segment);
              if (!createdDirectories.has(path)) { await directory(parent, createdDirectories.get(parent)); await mkdir(path, { mode: 0o700 }); createdDirectories.set(path, await directory(path)); }
              parent = path;
            }
            await current(); await directory(parent, createdDirectories.get(parent));
            const path = join(destination, member.path), file = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, member.mode);
            try { createdFiles.push({ path, identity: await file.stat() }); await file.chmod(member.mode); await file.writeFile(output.contents); await file.sync(); } finally { await file.close(); }
          }
          await assertArtifactOutputPlacementCurrent(destination, description);
          for (const path of [...createdDirectories.keys()].reverse()) { const file = await open(path, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW); try { await file.sync(); } finally { await file.close(); } }
          await current();
          stage = join(root, '.pointer-stage-' + randomUUID());
          const file = await open(stage, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
          try { stageIdentity = await file.stat(); await file.writeFile(bytes); await file.sync(); } finally { await file.close(); }
          // Atomic no-clobber commit: a pre-existing pointer (even empty/foreign)
          // cannot be replaced. Only fully synced object bytes can be named.
          await current(); await link(stage, join(root, description.digest.slice(7) + '.json')); published = true;
          await unlink(stage); stage = undefined;
          const directoryHandle = await open(root, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
          try { await directoryHandle.sync(); } finally { await directoryHandle.close(); }
          const record = await resolvePointer(description); if (!record) throw invalid(); return record.placement;
        } finally {
          // Cleanup only exact files/directories created by this attempt. Any
          // ambiguity or extra member remains; cleanup cannot mask the cause.
          try {
            await directory(root, rootIdentity);
            if (stage && stageIdentity) { const now = await lstat(stage); if (same(now, stageIdentity) && now.isFile() && !now.isSymbolicLink() && now.nlink === 1) await unlink(stage); }
            if (!published) {
              for (const file of createdFiles) { const now = await lstat(file.path); if (same(now, file.identity) && now.isFile() && !now.isSymbolicLink() && now.nlink === 1) await unlink(file.path); }
              for (const [path, identity] of [...createdDirectories].reverse()) { await directory(path, identity); await rmdir(path); }
            }
          } catch { /* Preserve uncertain private residue; later quota/intake refuses. */ }
        }
      });
    },
    pin(placement: ArtifactOutputPlacement): Promise<ArtifactOutputPlacementPin> {
      return enqueue(async () => {
      const record = records.get(placement); if (!record) throw invalid();
      await current(); if (await readPointer(record.pointer) !== record.bytes) throw invalid();
      await assertArtifactOutputPlacementCurrent(placement.directory, record.description);
      outstanding++; let released = false;
      return Object.freeze({ placement,
        async assertCurrent() { if (released) throw invalid(); await current(); if (await readPointer(record.pointer) !== record.bytes) throw invalid(); await assertArtifactOutputPlacementCurrent(placement.directory, record.description); if (released) throw invalid(); await current(); },
        release() { if (!released) { released = true; outstanding--; } },
      });
      });
    },
    close(): Promise<void> {
      if (phase === 'closed') return Promise.resolve();
      if (closing) return closing;
      phase = 'closing';
      const result = serial.then(async () => {
        if (outstanding) throw new Error('ARTIFACT_OUTPUT_PUBLICATION_PINNED');
        await current(); await unlink(lockPath); phase = 'closed'; issuedPlacements.clear(); await lock.close();
      });
      serial = result.then(() => {}, () => {});
      closing = result.catch(cause => { if (phase !== 'closed') phase = 'open'; closing = undefined; throw cause; });
      return closing;
    },
  });
}
