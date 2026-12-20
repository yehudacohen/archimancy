import { copyArtifactResolutionEncoding } from './artifact-resolution-frame-codec.js';
import { createHash } from 'node:crypto';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { isArtifactOutputMemberPath } from './artifact-output-placement.js';
import { type ArtifactWitnessSession, revalidateArtifactFileWitnesses, isArtifactWitnessMiss, type ArtifactWitnessMiss, type ArtifactWitnessSnapshot } from './artifact-build-witnesses.js';

export interface ArtifactBuildIdentity {
  readonly supplierDigest: string;
  readonly optionsDigest: string;
  readonly generatedInputsDigest: string;
}
export interface ArtifactBuildOutput {
  readonly path: string;
  readonly contents: Uint8Array;
  readonly mode: number;
}
/** @internal Output coordinates are separate from the build identity. The
 * producer must independently prove that its emitted bytes are portable. */
export interface ArtifactBuildOutputLayout {
  readonly root: string;
  readonly entrypoint: string;
}
export interface CompleteArtifactBuildWitness {
  readonly snapshot: ArtifactWitnessSnapshot;
  readonly configurationClosed: boolean;
  readonly resolutionsClosed: boolean;
  readonly pluginLoadsClosed: boolean;
}
interface CachedOutput { readonly path: string; readonly contents: Uint8Array; readonly mode: number; readonly digest: string; }
export interface ArtifactByteCacheEntry {
  readonly identity: ArtifactBuildIdentity;
  readonly witness: CompleteArtifactBuildWitness;
  readonly outputs: readonly CachedOutput[];
}
/** Private host storage adapter. Only immutable compilation bytes and witnesses
 * cross this seam, never an application graph, callable or nominal grant. */
export interface ArtifactByteCacheStore {
  read(key: string): Promise<ArtifactByteCacheEntry | undefined>;
  write(key: string, entry: ArtifactByteCacheEntry): Promise<void>;
}
export type ArtifactBuildReuseResult = { readonly hit: true; readonly outputs: readonly ArtifactBuildOutput[] }
  | { readonly hit: false; readonly reason: ArtifactWitnessMiss | 'not-cached' };
const hash = (bytes: string | Uint8Array) => createHash('sha256').update(bytes).digest('hex');
function key(identity: ArtifactBuildIdentity): string {
  return hash(JSON.stringify([identity.supplierDigest, identity.optionsDigest, identity.generatedInputsDigest]));
}
function closed(witness: CompleteArtifactBuildWitness): ArtifactWitnessMiss | undefined {
  if (!witness.configurationClosed) return 'configuration-unclosed';
  if (!witness.resolutionsClosed) return 'resolution-unclosed';
  if (!witness.pluginLoadsClosed) return 'plugin-unclosed';
  const reason = witness.snapshot.ineligible[0];
  return reason === undefined ? undefined : isArtifactWitnessMiss(reason) ? reason : 'read-indeterminate';
}
function sameSnapshot(first: ArtifactWitnessSnapshot, second: ArtifactWitnessSnapshot): ArtifactWitnessMiss | undefined {
  if (JSON.stringify(first.files) !== JSON.stringify(second.files)) return 'input-changed';
  if (JSON.stringify(first.probes) !== JSON.stringify(second.probes)) return 'probe-changed';
  if (JSON.stringify(first.links) !== JSON.stringify(second.links)) return 'symlink-changed';
  if (JSON.stringify(first.virtual) !== JSON.stringify(second.virtual)) return 'virtual-changed';
  if (JSON.stringify(first.resolutionEncoding) !== JSON.stringify(second.resolutionEncoding)) return 'resolution-changed';
  if (JSON.stringify(first.resolutions) !== JSON.stringify(second.resolutions)) return 'resolution-changed';
  return second.ineligible[0];
}
function copyWitness(witness: CompleteArtifactBuildWitness): CompleteArtifactBuildWitness {
  const snapshot = witness.snapshot;
  const encodedField = Object.getOwnPropertyDescriptor(snapshot,'resolutionEncoding');
  if (encodedField && !Object.hasOwn(encodedField,'value')) throw Error('RESOLUTION_ENCODING_INVALID');
  const resolutionEncoding = copyArtifactResolutionEncoding(encodedField?.value);
  return Object.freeze({ configurationClosed: witness.configurationClosed, resolutionsClosed: witness.resolutionsClosed, pluginLoadsClosed: witness.pluginLoadsClosed,
    snapshot: Object.freeze({ files: Object.freeze(snapshot.files.map(row => Object.freeze({ ...row }))),
      probes: Object.freeze(snapshot.probes.map(row => Object.freeze({ ...row }))), links: Object.freeze(snapshot.links.map(row => Object.freeze({ ...row }))),
      virtual: Object.freeze(snapshot.virtual.map(row => Object.freeze({ ...row }))), resolutions: Object.freeze(snapshot.resolutions.map(row => Object.freeze({ ...row }))),
      ...(resolutionEncoding ? { resolutionEncoding } : {}),
      ineligible: Object.freeze([...snapshot.ineligible]) }) });
}

function placedBuild(identity: ArtifactBuildIdentity, layout: ArtifactBuildOutputLayout) {
  const { root, entrypoint } = layout;
  const captured = { ...identity };
  if (typeof root !== 'string' || !isAbsolute(root) || resolve(root) !== root || !isArtifactOutputMemberPath(entrypoint)
    || ![captured.supplierDigest, captured.optionsDigest, captured.generatedInputsDigest].every(digest => /^[a-f0-9]{64}$/u.test(digest))) return;
  // Domain separation prevents an older exact-path entry (including one with
  // relative-looking paths) from authorizing a relocated result.
  const placedIdentity = { ...captured, optionsDigest: hash(JSON.stringify(['artifact-output-layout/v1', captured.optionsDigest, entrypoint])) };
  return { root, entrypoint, identity: placedIdentity };
}

function validLayoutMembers(entrypoint: string, outputs: readonly ArtifactBuildOutput[]): boolean {
  const paths = new Set(outputs.map(output => output.path));
  return paths.has(entrypoint) && paths.size === outputs.length && [...paths].every(path => isArtifactOutputMemberPath(path)
    && ![...paths].some(other => other.startsWith(`${path}/`)));
}

/** Conservative byte reuse: the producer must replay the actual resolver and
 * plugin loads into fresh witnesses. A callback returning old witnesses is not
 * a qualified producer. Fresh authority/finalization stay outside this cache.
 * Default lookup keeps exact output coordinates. The placement methods are
 * for a producer with stable bytes and an independently proven output layout. */
export class ArtifactBuildByteCache {
  private readonly bounds: Readonly<{ maximumOutputBytes: number; maximumOutputs: number }>;
  constructor(private readonly store: ArtifactByteCacheStore, bounds = { maximumOutputBytes: 256 * 1024 * 1024, maximumOutputs: 32 }) {
    this.bounds = Object.freeze({ ...bounds });
  }
  async lookup(identity: ArtifactBuildIdentity,
    replay: (previous: ArtifactWitnessSnapshot) => Promise<CompleteArtifactBuildWitness | undefined>,
    prepareStoredWitness?: (previous: ArtifactWitnessSnapshot) => ArtifactWitnessSnapshot | undefined,
  ): Promise<ArtifactBuildReuseResult> {
    // Bind this lookup before the store await; a caller's next generation must
    // not relabel the already-selected cache key or its returned bytes.
    const requested = Object.freeze({ ...identity });
    if (!Object.values(requested).every(value => /^[a-f0-9]{64}$/u.test(value))) return { hit: false, reason: 'options-changed' };
    let stored: ArtifactByteCacheEntry | undefined;
    try { stored = await this.store.read(key(requested)); } catch { return { hit: false, reason: 'read-indeterminate' }; }
    if (!stored) return { hit: false, reason: 'not-cached' };
    try {
    const storedIdentity = Object.freeze({ ...stored.identity }), original = copyWitness(stored.witness);
    if (storedIdentity.supplierDigest !== requested.supplierDigest) return { hit: false, reason: 'supplier-changed' };
    if (storedIdentity.optionsDigest !== requested.optionsDigest || storedIdentity.generatedInputsDigest !== requested.generatedInputsDigest) return { hit: false, reason: 'options-changed' };
    const priorClosed = closed(original);
    if (priorClosed) return { hit: false, reason: priorClosed };
    // The caller must bind a candidate path layout before the generic
    // revalidator can use paths from the private stored witness.
    const prepared = prepareStoredWitness ? prepareStoredWitness(original.snapshot) : original.snapshot;
    if (!prepared) return { hit: false, reason: 'read-indeterminate' };
    const witness = prepared === original.snapshot ? original : copyWitness({ ...original, snapshot: prepared });
    const preparedMiss = closed(witness);
    if (preparedMiss) return { hit: false, reason: preparedMiss };
    if (!this.outputsWithinBounds(stored.outputs)) return { hit: false, reason: 'output-corrupt' };
    // A store may return mutable DATA. Own the exact returned witness/output
    // snapshot before revalidation or the producer replay can yield.
    const entry: ArtifactByteCacheEntry = Object.freeze({ identity: storedIdentity, witness,
      outputs: Object.freeze(stored.outputs.map(output => Object.freeze({
        path: output.path, mode: output.mode, digest: output.digest, contents: new Uint8Array(output.contents),
      }))) });
      const disk = await revalidateArtifactFileWitnesses(entry.witness.snapshot);
      if (disk) return { hit: false, reason: disk };
      const fresh = await replay(entry.witness.snapshot);
      if (!fresh) return { hit: false, reason: 'plugin-unclosed' };
      const current = copyWitness(fresh);
      const mismatch = closed(current) ?? sameSnapshot(entry.witness.snapshot, current.snapshot) ?? await revalidateArtifactFileWitnesses(current.snapshot);
      if (mismatch) return { hit: false, reason: mismatch };
      if (!this.outputsWithinBounds(entry.outputs)) return { hit: false, reason: 'output-corrupt' };
      const outputs: ArtifactBuildOutput[] = [];
      for (const output of entry.outputs) {
        if (hash(output.contents) !== output.digest) return { hit: false, reason: 'output-corrupt' };
        outputs.push(Object.freeze({ path: output.path, mode: output.mode, contents: new Uint8Array(output.contents) }));
      }
      return { hit: true, outputs: Object.freeze(outputs) };
    } catch { return { hit: false, reason: 'read-indeterminate' }; }
  }
  async publish(identity: ArtifactBuildIdentity, session: CompleteArtifactBuildWitness, outputs: readonly ArtifactBuildOutput[]): Promise<boolean> {
    const captured = Object.freeze({ ...identity });
    if (!Object.values(captured).every(value => /^[a-f0-9]{64}$/u.test(value)) || closed(session) || !this.outputsWithinBounds(outputs)) return false;
    // The producer's original inputs and actual output bytes must be one
    // snapshot BEFORE asynchronous currentness checks. Capture is not a new
    // closure proof; the same descriptor/content verification still follows.
    const witness = copyWitness(session);
    const copied = outputs.map(row => {
      const contents = new Uint8Array(row.contents);
      return Object.freeze({ path: row.path, mode: row.mode, contents, digest: hash(contents) });
    });
    if (closed(witness) || !this.outputsWithinBounds(copied) || await revalidateArtifactFileWitnesses(witness.snapshot)) return false;
    try {
      await this.store.write(key(captured), Object.freeze({ identity: captured, witness, outputs: Object.freeze(copied) }));
      return true;
    } catch { return false; }
  }
  /** @internal Restore filenames into a new output root after normal freshness
   * checks. This returns bytes only and never writes or grants execution. */
  async lookupPlaced(identity: ArtifactBuildIdentity, layout: ArtifactBuildOutputLayout,
    replay: (previous: ArtifactWitnessSnapshot) => Promise<CompleteArtifactBuildWitness | undefined>,
    prepareStoredWitness?: (previous: ArtifactWitnessSnapshot) => ArtifactWitnessSnapshot | undefined,
  ): Promise<ArtifactBuildReuseResult> {
    const selected = placedBuild(identity, layout);
    if (!selected) return { hit: false, reason: 'options-changed' };
    const result = await this.lookup(selected.identity, replay, prepareStoredWitness);
    if (!result.hit) return result;
    if (!validLayoutMembers(selected.entrypoint, result.outputs)) return { hit: false, reason: 'output-corrupt' };
    return { hit: true, outputs: Object.freeze(result.outputs.map(output =>
      Object.freeze({ ...output, path: join(selected.root, output.path) }))) };
  }

  /** @internal Persist rooted outputs as relative member names. The build and
   * witness still belong to the same independently proved producer. */
  async publishPlaced(identity: ArtifactBuildIdentity, layout: ArtifactBuildOutputLayout,
    session: CompleteArtifactBuildWitness, outputs: readonly ArtifactBuildOutput[]): Promise<boolean> {
    const selected = placedBuild(identity, layout);
    if (!selected || !this.outputsWithinBounds(outputs)) return false;
    const members = [];
    for (const output of outputs) {
      if (!isAbsolute(output.path) || resolve(output.path) !== output.path) return false;
      const path = relative(selected.root, output.path).split(sep).join('/');
      members.push({ ...output, path });
    }
    if (!validLayoutMembers(selected.entrypoint, members)) return false;
    return this.publish(selected.identity, session, members);
  }

  private outputsWithinBounds(outputs: readonly ArtifactBuildOutput[]): boolean {
    return Object.values(this.bounds).every(value => Number.isSafeInteger(value) && value >= 0)
      && outputs.length > 0 && outputs.length <= this.bounds.maximumOutputs
      && new Set(outputs.map(row => row.path)).size === outputs.length
      && outputs.every(row => typeof row.path === 'string' && row.path.length > 0 && [0o600,0o644,0o755].includes(row.mode) && row.contents instanceof Uint8Array)
      && outputs.reduce((bytes,row) => bytes + row.contents.byteLength,0) <= this.bounds.maximumOutputBytes;
  }
}

/** Non-persisted test/host adapter. Compiler subprocess reuse needs a private
 * persistent adapter; this adapter never claims cross-process reuse. */
export function createMemoryArtifactByteCacheStore(): ArtifactByteCacheStore {
  const entries = new Map<string, ArtifactByteCacheEntry>();
  // Host-owned byte cap for this non-persistent adapter; never a consumer
  // capacity request. Persistent storage has its own separate custody policy.
  const maximumBytes = 512 * 1024 * 1024, maximumEntries = 16;
  return { async read(key) { return entries.get(key); }, async write(key, entry) {
    const bytes = entry.outputs.reduce((total,row) => total + row.contents.byteLength,0);
    if (bytes > maximumBytes) throw new Error('Artifact byte cache entry exceeds its storage policy.');
    entries.delete(key);
    while (entries.size >= maximumEntries || [...entries.values()].reduce((total,item) => total + item.outputs.reduce((sum,row) => sum + row.contents.byteLength,0),0) + bytes > maximumBytes) {
      const oldest = entries.keys().next().value; if (oldest === undefined) break; entries.delete(oldest);
    }
    entries.set(key, entry);
  } }; 
}
export function completeArtifactWitness(session: ArtifactWitnessSession, closure: Omit<CompleteArtifactBuildWitness, 'snapshot'>): CompleteArtifactBuildWitness {
  return Object.freeze({ ...closure, snapshot: session.snapshot() });
}
