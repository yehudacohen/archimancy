import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { constants, closeSync, existsSync, fstatSync, openSync, readFileSync, readSync, realpathSync, statSync, type BigIntStats, type Stats } from 'node:fs';
import { access, lstat, open, readFile, realpath, stat } from 'node:fs/promises';
import { basename, dirname, join, resolve } from 'node:path';
import { ArtifactResolutionFrameStore, validArtifactResolutionFrames, type ArtifactResolutionEncoding } from './artifact-resolution-frame-codec.js';
import { visitArtifactCacheWire } from './artifact-cache-wire.js';
import { createCompilerExecutionOpenGate, joinCompilerExecutionStatProofs } from './compiler-execution-file-proof-pool.js';

import { readArtifactWitnessBound, type ArtifactWitnessBound, type ArtifactWitnessBoundLimit } from './artifact-witness-bound.js';
import type { ArtifactWitnessMiss } from './artifact-witness-miss.js';
export type { ArtifactWitnessMiss } from './artifact-witness-miss.js';
export { isArtifactWitnessMiss } from './artifact-witness-miss.js';

export interface ArtifactResolutionWitness {
  readonly query: string;
  readonly outcome: string;
}
export interface ArtifactFileWitness { readonly path: string; readonly digest: string; readonly realPath: string; readonly bytes: number; }
export interface ArtifactProbeWitness { readonly path: string; readonly present: boolean; readonly kind: 'file' | 'directory' | 'other' | 'absent'; }
export interface ArtifactWitnessSnapshot {
  readonly files: readonly ArtifactFileWitness[];
  readonly probes: readonly ArtifactProbeWitness[];
  readonly links: readonly Readonly<{ path: string; realPath: string }>[];
  readonly virtual: readonly Readonly<{ label: string; digest: string }>[];
  readonly resolutions: readonly ArtifactResolutionWitness[];
  readonly resolutionEncoding?: ArtifactResolutionEncoding;
  readonly ineligible: readonly ArtifactWitnessMiss[];
}
const active = new AsyncLocalStorage<ArtifactWitnessSession>();
const digest = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
const probeKind = (value: Stats): ArtifactProbeWitness['kind'] => value.isFile() ? 'file' : value.isDirectory() ? 'directory' : 'other';
const maximumWitnessBytes = 256 * 1024 * 1024, maximumWitnesses = 16384;
const same = (a: Stats, b: Stats) => a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino && a.size === b.size
  && a.mode === b.mode && a.uid === b.uid && a.gid === b.gid && a.nlink === b.nlink && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs;
const sameBigInt = (a: BigIntStats, b: BigIntStats) => a.isFile() && b.isFile() && a.dev === b.dev && a.ino === b.ino && a.size === b.size
  && a.mode === b.mode && a.uid === b.uid && a.gid === b.gid && a.nlink === b.nlink && a.mtimeNs === b.mtimeNs && a.ctimeNs === b.ctimeNs && a.birthtimeNs === b.birthtimeNs;
// Process-local stat identities proven by a prior full SHA-256 read of the
// exact same immutable snapshot. Any stat/ctime/mtime/link/mode change or
// shared/writable inode still runs a full descriptor hash read.
const verifiedWitnessFileStats = new WeakMap<ArtifactWitnessSnapshot, Map<number, BigIntStats>>();

// The producer already has the observed bytes. Verify their digest against a
// bounded descriptor stream, not another whole-file allocation after a race.
function observedFile(path: string, bytes: number): ArtifactFileWitness {
  const realPath = realpathSync(path), named = statSync(path);
  if (!named.isFile() || named.size !== bytes) throw new Error('WITNESS_CHANGED');
  const handle = openSync(realPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = fstatSync(handle); if (!same(named, before)) throw new Error('WITNESS_CHANGED');
    const hash = createHash('sha256'), buffer = Buffer.allocUnsafe(Math.min(65536, Math.max(1, bytes))); let count = 0;
    while (count < bytes) {
      const read = readSync(handle, buffer, 0, Math.min(buffer.length, bytes - count), null);
      if (read <= 0) throw new Error('WITNESS_CHANGED'); count += read; hash.update(buffer.subarray(0, read));
    }
    if (readSync(handle, buffer, 0, 1, null) !== 0 || !same(before, fstatSync(handle))
      || !same(before, statSync(path)) || realpathSync(path) !== realPath) throw new Error('WITNESS_CHANGED');
    return Object.freeze({ path, realPath, bytes, digest: hash.digest('hex') });
  } finally { closeSync(handle); }
}

/** Byte/read witnesses only. This scope never retains an application graph,
 * constructor, credential/configuration proof or execution authority. */
export class ArtifactWitnessSession {
  private readonly files = new Map<string, ArtifactFileWitness>();
  private readonly probes = new Map<string, ArtifactProbeWitness>();
  private readonly links = new Map<string, { path: string; realPath: string }>();
  private readonly virtual = new Map<string, { label: string; digest: string; revision: number }>();
  private virtualRevision = 0;
  private readonly resolutions = new Map<string, ArtifactResolutionWitness>();
  private readonly resolutionFrames = new ArtifactResolutionFrameStore();
  private readonly reasons = new Set<ArtifactWitnessMiss>();
  private readBytes = 0;
  private pendingFileObservations = 0;
  private pendingFileSlots = 0;
  private firstBound: ArtifactWitnessBound | undefined;
  constructor(private readonly bounds = { maximumWitnesses: 16384, maximumReadBytes: 256 * 1024 * 1024 }) {
    this.bounds = Object.freeze({ ...bounds });
    if (!Object.values(bounds).every(value => Number.isSafeInteger(value) && value >= 0)
      || bounds.maximumWitnesses > maximumWitnesses || bounds.maximumReadBytes > maximumWitnessBytes) this.ineligible('witness-bound');
  }
  run<T>(use: () => T): T { return active.run(this, use); }
  ineligible(reason: ArtifactWitnessMiss): void { this.reasons.add(reason); }
  bound(limit: ArtifactWitnessBoundLimit, observed: number, incoming: number, maximum: number): void {
    if (!this.reasons.has('witness-bound')) this.firstBound = readArtifactWitnessBound({ limit, observed, incoming, maximum });
    this.ineligible('witness-bound');
  }
  capacityExceeded(): boolean { return this.reasons.has('witness-bound'); }
  private count(existing: boolean): boolean {
    if (this.reasons.has('witness-bound')) return false;
    const used = this.files.size + this.probes.size + this.links.size + this.virtual.size + this.resolutions.size + this.resolutionFrames.size + this.pendingFileSlots;
    if (!existing && used >= this.bounds.maximumWitnesses) {
      this.bound('session-count', used, 1, this.bounds.maximumWitnesses); return false;
    }
    return true;
  }
  file(path: string, bytes: string | Uint8Array): void {
    const key = resolve(path);
    if (!this.count(this.files.has(key))) return;
    const size = typeof bytes === 'string' ? Buffer.byteLength(bytes) : bytes.byteLength;
    const previousBytes = this.readBytes; this.readBytes += size;
    if (this.readBytes > this.bounds.maximumReadBytes) { this.bound('session-bytes', previousBytes, size, this.bounds.maximumReadBytes); return; }
    try {
      const value = observedFile(key, size);
      if (value.digest !== digest(bytes)) { this.ineligible('input-changed'); return; }
      const prior = this.files.get(key);
      if (prior && (prior.digest !== value.digest || prior.realPath !== value.realPath)) this.ineligible('input-changed');
      this.files.set(key, Object.freeze(value));
    } catch { this.ineligible('read-indeterminate'); }
  }
  /** Observe native fallthrough Source directly from ONE bounded descriptor
   * stream. No caller-supplied digest/bytes can stand in for this actual read.
   * The native observer separately fences the subsequent native load interval;
   * this method grants no load, compiler-unit or complete-closure authority. */
  async observeFile(path: string, expectedBytes: number): Promise<boolean> {
    const key = resolve(path), newSlot = !this.files.has(key);
    if (!this.count(!newSlot)) return false;
    if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0) { this.ineligible('witness-bound'); return false; }
    const previousBytes = this.readBytes; this.readBytes += expectedBytes;
    if (this.readBytes > this.bounds.maximumReadBytes) { this.bound('session-bytes', previousBytes, expectedBytes, this.bounds.maximumReadBytes); return false; }
    // Reserve before the first await so parallel loads share the original cap.
    this.pendingFileObservations++; if (newSlot) this.pendingFileSlots++;
    try {
      const realPath = await realpath(key), named = await stat(key);
      if (realPath !== key || !named.isFile() || named.size !== expectedBytes) throw new Error('WITNESS_CHANGED');
      const handle = await open(key, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      let value: ArtifactFileWitness;
      try {
        const before = await handle.stat(); if (!same(named, before)) throw new Error('WITNESS_CHANGED');
        const hash = createHash('sha256');
        await visitArtifactCacheWire(expectedBytes, this.bounds.maximumReadBytes,
          async (buffer, length) => (await handle.read(buffer, 0, length, null)).bytesRead,
          chunk => { hash.update(chunk); });
        if (!same(before, await handle.stat()) || !same(before, await stat(key))
          || await realpath(key) !== key) throw new Error('WITNESS_CHANGED');
        value = Object.freeze({ path: key, realPath, bytes: expectedBytes, digest: hash.digest('hex') });
      } finally { await handle.close(); }
      const prior = this.files.get(key);
      if (prior && (prior.digest !== value.digest || prior.realPath !== value.realPath)) {
        this.ineligible('input-changed');
        return false;
      }
      this.files.set(key, value);
      return true;
    } catch {
      this.ineligible('read-indeterminate');
      return false;
    }
    finally { this.pendingFileObservations--; if (newSlot) this.pendingFileSlots--; }
  }
  /** Preserve the result consumed by the original call. A subsequent
   * observation may fence it, never silently replace it with a new baseline.
   * A returned Stat supplies its actual kind without a second stat read. */
  probe(path: string, present: boolean, observedKind?: ArtifactProbeWitness['kind']): void {
    const key = resolve(path);
    if (!this.count(this.probes.has(key))) return;
    const prior = this.probes.get(key);
    if (prior && prior.present !== present) this.ineligible('probe-changed');
    let kind = observedKind;
    if (kind === undefined) {
      try {
        const current = statSync(key);
        if (!present) { this.ineligible('probe-changed'); return; }
        kind = probeKind(current);
      } catch (cause) {
        const code = cause instanceof Error ? Object.getOwnPropertyDescriptor(cause, 'code')?.value : undefined;
        if (code !== 'ENOENT' && code !== 'ENOTDIR') { this.ineligible('read-indeterminate'); return; }
        if (present) { this.ineligible('probe-changed'); return; }
        kind = 'absent';
      }
    }
    if ((kind === 'absent') !== !present) { this.ineligible('read-indeterminate'); return; }
    if (prior && prior.kind !== kind) this.ineligible('probe-changed');
    this.probes.set(key, Object.freeze({ path: key, present, kind }));
  }
  link(path: string, realPath: string): void {
    const key = resolve(path);
    if (!this.count(this.links.has(key))) return;
    const prior = this.links.get(key);
    if (prior && prior.realPath !== realPath) this.ineligible('symlink-changed');
    this.links.set(key, Object.freeze({ path: key, realPath }));
  }
  transformed(label: string, bytes: string | Uint8Array): void {
    if (!this.count(this.virtual.has(label))) return;
    const value = digest(bytes), prior = this.virtual.get(label);
    if (prior && prior.digest !== value) this.ineligible('virtual-changed');
    if (!Number.isSafeInteger(this.virtualRevision + 1)) { this.ineligible('witness-bound'); return; }
    this.virtual.set(label, Object.freeze({ label, digest: value, revision: ++this.virtualRevision }));
  }
  /** Current-session callback occurrence only, not a persisted producer grant.
   * A new build must not accept an identical frame retained from an older load. */
  virtualObservationRevision(label: string): number { return this.virtual.get(label)?.revision ?? 0; }
  resolution(query: string, outcome: string): void {
    if (this.resolutionFrames.has(query)) { this.ineligible('resolution-unclosed'); return; }
    if (!this.count(this.resolutions.has(query))) return;
    const prior = this.resolutions.get(query);
    if (prior && prior.outcome !== outcome) this.ineligible('resolution-changed');
    this.resolutions.set(query, Object.freeze({ query, outcome }));
  }
  /** Losslessly factor repeated text. The 4-MiB ceiling charges encoded
   * dictionary, row and reference bytes; all raw query/frame limits remain. */
  resolutionPart(query: string, participant: string, outcome: string): void {
    if (this.resolutions.has(query)) { this.ineligible('resolution-unclosed'); return; }
    if (!this.count(this.resolutionFrames.has(query))) return;
    const result = this.resolutionFrames.record(query,participant,outcome);
    if (result.kind === 'bound') this.bound(result.bound.limit,result.bound.observed,result.bound.incoming,result.bound.maximum);
    else if (result.kind === 'changed') this.ineligible('resolution-changed');
    else if (result.kind === 'invalid') this.ineligible('resolution-unclosed');
  }
  observation() { return Object.freeze({ files: this.files.size, probes: this.probes.size, links: this.links.size, virtual: this.virtual.size, resolutions: this.resolutions.size + this.resolutionFrames.size,
    observedBytes: this.readBytes, maximumReadBytes: this.bounds.maximumReadBytes, maximumWitnesses: this.bounds.maximumWitnesses, incomplete: this.reasons.size > 0 || this.pendingFileObservations > 0, ...(this.firstBound ? { bound: this.firstBound } : {}) }); }
  snapshot(): ArtifactWitnessSnapshot {
    const byPath = <T extends { path: string }>(items: Iterable<T>) => Object.freeze([...items].sort((a, b) => a.path.localeCompare(b.path)));
    const frames = this.resolutionFrames.snapshot();
    const reasons = new Set(this.reasons); if (this.pendingFileObservations) reasons.add('plugin-unclosed');
    return Object.freeze({ files: byPath(this.files.values()), probes: byPath(this.probes.values()), links: byPath(this.links.values()),
      virtual: Object.freeze([...this.virtual.values()].map(row => Object.freeze({ label: row.label, digest: row.digest })).sort((a,b) => a.label.localeCompare(b.label))),
      resolutions: Object.freeze([...this.resolutions.values(),...frames.rows].sort((a,b) => a.query < b.query ? -1 : a.query > b.query ? 1 : 0)),
      ...(frames.rows.length ? { resolutionEncoding:frames.encoding } : {}),
      ineligible: Object.freeze([...reasons].sort()) });
  }
}

export function currentArtifactWitnessSession(): ArtifactWitnessSession | undefined { return active.getStore(); }

/** Preserve the existing filesystem call's result/error; recording failures
 * only disable reuse and never change a maintained plugin's fallback. */
export async function artifactReadFile(path: string, encoding: 'utf8'): Promise<string> {
  try { const value = await readFile(path, encoding); active.getStore()?.file(path, value); return value; }
  catch (cause) { recordReadFailure(path, cause); throw cause; }
}
export function artifactReadFileSync(path: string, encoding: 'utf8'): string {
  try { const value = readFileSync(path, encoding); active.getStore()?.file(path, value); return value; }
  catch (cause) { recordReadFailure(path, cause); throw cause; }
}
export function artifactRealpathSync(path: string): string {
  try { const value = realpathSync(path); active.getStore()?.link(path, value); return value; }
  catch (cause) { recordReadFailure(path, cause); throw cause; }
}
function recordReadFailure(path: string, cause: unknown): void {
  const session = active.getStore();
  const code = cause instanceof Error ? Object.getOwnPropertyDescriptor(cause, 'code')?.value : undefined;
  if (code === 'ENOENT' || code === 'ENOTDIR') session?.probe(path, false); else session?.ineligible('read-indeterminate');
}
export function artifactStatSync(path: string): Stats {
  try { const value = statSync(path); active.getStore()?.probe(path, true, probeKind(value)); return value; }
  catch (cause) { recordReadFailure(path, cause); throw cause; }
}
export function artifactExistsSync(path: string): boolean {
  const present = existsSync(path);
  active.getStore()?.probe(path, present);
  return present;
}
export async function artifactAccess(path: string): Promise<void> {
  try { await access(path); active.getStore()?.probe(path, true); }
  catch (cause) {
    const code = cause instanceof Error ? Object.getOwnPropertyDescriptor(cause, 'code')?.value : undefined;
    const session = active.getStore();
    if (code === 'ENOENT' || code === 'ENOTDIR') session?.probe(path, false); else session?.ineligible('read-indeterminate');
    throw cause;
  }
}

const verifiedWitnessFilesByDigest = new Map<string, BigIntStats>();
const maximumVerifiedWitnessFiles = 16_384;
function rememberVerifiedWitnessFile(key: string, stamp: BigIntStats): void {
  verifiedWitnessFilesByDigest.delete(key);
  verifiedWitnessFilesByDigest.set(key, stamp);
  while (verifiedWitnessFilesByDigest.size > maximumVerifiedWitnessFiles) {
    const oldest = verifiedWitnessFilesByDigest.keys().next().value;
    if (oldest === undefined) break;
    verifiedWitnessFilesByDigest.delete(oldest);
  }
}

/** Current disk witnesses are re-read, never trusted by size/mtime alone.
 * Fresh virtual/plugin bytes and authoritative resolution outcomes must also
 * be compared by the caller before any cache bytes can be returned. */
export async function revalidateArtifactFileWitnesses(snapshot: ArtifactWitnessSnapshot): Promise<ArtifactWitnessMiss | undefined> {
  if (snapshot.ineligible.length) return snapshot.ineligible[0];
  try {
    if (!validArtifactResolutionFrames(snapshot.resolutions,snapshot.resolutionEncoding)) return 'resolution-unclosed';
    if (snapshot.files.length + snapshot.probes.length + snapshot.links.length + snapshot.virtual.length + snapshot.resolutions.length > maximumWitnesses) return 'witness-bound';
    let totalBytes = 0;
    for (const row of snapshot.files) {
      if (!Number.isSafeInteger(row.bytes) || row.bytes < 0) return 'witness-bound';
      totalBytes += row.bytes;
      if (!Number.isSafeInteger(totalBytes) || totalBytes > maximumWitnessBytes) return 'witness-bound';
    }
    const resolvedDirs = new Map<string, Promise<string>>();
    const resolveDir = (dir: string): Promise<string> => {
      let pending = resolvedDirs.get(dir);
      if (!pending) { pending = realpath(dir); resolvedDirs.set(dir, pending); }
      return pending;
    };
    const verifiedFiles = verifiedWitnessFileStats.get(snapshot);
    const nextVerified = new Map<number, BigIntStats>();
    const openGate = createCompilerExecutionOpenGate(8);
    const fileMisses = await joinCompilerExecutionStatProofs<ArtifactWitnessMiss | undefined>(snapshot.files.length, async (index) => {
      const row = snapshot.files[index];
      if (!row) return 'read-indeterminate';
      const linkStat = await lstat(row.path, { bigint: true });
      let named: BigIntStats;
      if (!linkStat.isSymbolicLink()) {
        if (join(await resolveDir(dirname(row.path)), basename(row.path)) !== row.realPath) return 'symlink-changed';
        named = linkStat;
      } else {
        if (await realpath(row.path) !== row.realPath) return 'symlink-changed';
        named = await stat(row.path, { bigint: true });
      }
      if (!named.isFile() || named.size !== BigInt(row.bytes)) return 'input-changed';
      const digestKey = `${row.realPath}\0${row.bytes}\0${row.digest}`;
      const prev = verifiedFiles?.get(index) ?? verifiedWitnessFilesByDigest.get(digestKey);
      if (prev !== undefined && named.nlink === 1n && (named.mode & 0o022n) === 0n && sameBigInt(prev, named)) {
        nextVerified.set(index, prev);
        return undefined;
      }
      return openGate(async () => {
        const handle = await open(row.realPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
          const before = await handle.stat({ bigint: true }); if (!sameBigInt(named, before)) return 'input-changed';
          const hash = createHash('sha256');
          await visitArtifactCacheWire(row.bytes, maximumWitnessBytes, async (buffer, length) => (await handle.read(buffer, 0, length, null)).bytesRead,
            chunk => { hash.update(chunk); });
          if (!sameBigInt(before, await handle.stat({ bigint: true })) || !sameBigInt(before, await stat(row.path, { bigint: true }))) return 'input-changed';
          if (await realpath(row.path) !== row.realPath) return 'symlink-changed';
          if (hash.digest('hex') !== row.digest) return 'input-changed';
          if (before.nlink === 1n && (before.mode & 0o022n) === 0n) {
            nextVerified.set(index, before);
            rememberVerifiedWitnessFile(digestKey, before);
          }
          return undefined;
        } finally { await handle.close(); }
      });
    });
    const firstFileMiss = fileMisses.find((miss): miss is ArtifactWitnessMiss => miss !== undefined);
    if (firstFileMiss) { verifiedWitnessFileStats.delete(snapshot); return firstFileMiss; }
    const linkMisses = await joinCompilerExecutionStatProofs<ArtifactWitnessMiss | undefined>(snapshot.links.length, async (index) => {
      const row = snapshot.links[index];
      if (!row) return 'read-indeterminate';
      const linkStat = await lstat(row.path);
      if (!linkStat.isSymbolicLink()) {
        return join(await resolveDir(dirname(row.path)), basename(row.path)) !== row.realPath ? 'symlink-changed' : undefined;
      }
      return await realpath(row.path) !== row.realPath ? 'symlink-changed' : undefined;
    });
    const firstLinkMiss = linkMisses.find((miss): miss is ArtifactWitnessMiss => miss !== undefined);
    if (firstLinkMiss) { verifiedWitnessFileStats.delete(snapshot); return firstLinkMiss; }
    const probeMisses = await joinCompilerExecutionStatProofs<ArtifactWitnessMiss | undefined>(snapshot.probes.length, async (index) => {
      const row = snapshot.probes[index];
      if (!row) return 'read-indeterminate';
      let present = true;
      let info: Stats | undefined;
      try { info = await stat(row.path); }
      catch (cause) {
        const code = cause instanceof Error ? Object.getOwnPropertyDescriptor(cause, 'code')?.value : undefined;
        if (code !== 'ENOENT' && code !== 'ENOTDIR') return 'read-indeterminate';
        present = false;
      }
      if (present !== row.present) return 'probe-changed';
      if (present && info) {
        const kind = info.isFile() ? 'file' : info.isDirectory() ? 'directory' : 'other';
        if (kind !== row.kind) return 'probe-changed';
      }
      return undefined;
    });
    const firstProbeMiss = probeMisses.find((miss): miss is ArtifactWitnessMiss => miss !== undefined);
    if (firstProbeMiss) { verifiedWitnessFileStats.delete(snapshot); return firstProbeMiss; }
    // Re-verify any cached parent directory did not turn into a symlink mid-round.
    const dirEntries = [...resolvedDirs.entries()];
    const dirMisses = await joinCompilerExecutionStatProofs<ArtifactWitnessMiss | undefined>(dirEntries.length, async (index) => {
      const entry = dirEntries[index];
      if (!entry) return 'read-indeterminate';
      const [dir, expected] = entry;
      return await realpath(dir) !== await expected ? 'symlink-changed' : undefined;
    });
    if (dirMisses.some(miss => miss !== undefined)) { verifiedWitnessFileStats.delete(snapshot); return 'symlink-changed'; }
    verifiedWitnessFileStats.set(snapshot, nextVerified);
    return undefined;
  } catch { return 'read-indeterminate'; }
}
