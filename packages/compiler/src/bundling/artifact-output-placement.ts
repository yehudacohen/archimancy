import { createHash } from 'node:crypto';
import { isAbsolute, relative, resolve, sep } from 'node:path';
import type { ArtifactBuildOutput } from './artifact-build-cache.js';

export interface ArtifactOutputPlacementDescription {
  readonly digest: string;
  readonly entrypoint: string;
  readonly logicalBytes: number;
  readonly entries: readonly { readonly path: string; readonly mode: number; readonly bytes: number; readonly digest: string }[];
}

// Private compiler host policy, matching the prepared byte-cache entry bounds.
// No application/provider capacity or runtime authority is inferred here.
const described = new WeakSet<ArtifactOutputPlacementDescription>();
/** @internal Description origin only, never runtime/effect authority. */
export const isDescribedArtifactOutputPlacement = (value: ArtifactOutputPlacementDescription) => described.has(value);
const defaultBounds = Object.freeze({ maximumOutputs: 32, maximumOutputBytes: 256 * 1024 * 1024 });
type PlacementBounds = Readonly<{ maximumOutputs: number; maximumOutputBytes: number }>;
const invalid = () => new Error('ARTIFACT_OUTPUT_PLACEMENT_INVALID');
/** @internal A portable member is a relative name with no traversal or aliasing. */
export function isArtifactOutputMemberPath(path: string): boolean {
  return typeof path === 'string' && Boolean(path) && !isAbsolute(path) && !path.includes('\\') && !path.includes('\0')
    && path.split('/').length <= 32
    && path.split('/').every(segment => Boolean(segment) && segment !== '.' && segment !== '..');
}

/** Internal content address from an observed member table. Describes bytes
 * and layout only. Each publisher still verifies the named placement. */
export function describeArtifactOutputMembers(entrypoint: string, supplied: ArtifactOutputPlacementDescription['entries'],
  bounds: PlacementBounds = defaultBounds): ArtifactOutputPlacementDescription {
  if (!Number.isSafeInteger(bounds.maximumOutputs) || bounds.maximumOutputs < 1
    || !Number.isSafeInteger(bounds.maximumOutputBytes) || bounds.maximumOutputBytes < 0
    || supplied.length < 1 || supplied.length > bounds.maximumOutputs || !isArtifactOutputMemberPath(entrypoint)) throw invalid();
  let logicalBytes = 0;
  const names = new Set<string>(), entries = [];
  for (const entry of supplied) {
    if (!isArtifactOutputMemberPath(entry.path) || names.has(entry.path) || ![0o600, 0o644, 0o755].includes(entry.mode)
      || !Number.isSafeInteger(entry.bytes) || entry.bytes < 0 || !/^sha256:[a-f0-9]{64}$/u.test(entry.digest)) throw invalid();
    names.add(entry.path); logicalBytes += entry.bytes;
    if (!Number.isSafeInteger(logicalBytes) || logicalBytes > bounds.maximumOutputBytes) throw invalid();
    entries.push(Object.freeze({ path: entry.path, mode: entry.mode, bytes: entry.bytes, digest: entry.digest }));
  }
  if (!names.has(entrypoint) || [...names].some(path => [...names].some(other => other.startsWith(path + '/')))) throw invalid();
  entries.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const digest = 'sha256:' + createHash('sha256').update(JSON.stringify({ version: 1, entrypoint, entries })).digest('hex');
  const description = Object.freeze({ digest, entrypoint, logicalBytes, entries: Object.freeze(entries) });
  described.add(description); return description;
}

/** @internal Decode only the canonical bounded publisher descriptor, then issue
 * a fresh description of METADATA. This never proves file contents or execution
 * authority: the publisher must fully reprove the named placement before use. */
export function decodeArtifactOutputPlacementDescription(serialized: string,
  bounds: PlacementBounds = defaultBounds): ArtifactOutputPlacementDescription {
  try {
    if (typeof serialized !== 'string' || Buffer.byteLength(serialized) > 128 * 1024) throw invalid();
    const value: unknown = JSON.parse(serialized);
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw invalid();
    const entrypoint: unknown = Object.getOwnPropertyDescriptor(value, 'entrypoint')?.value;
    const rows: unknown = Object.getOwnPropertyDescriptor(value, 'entries')?.value;
    if (typeof entrypoint !== 'string' || !Array.isArray(rows) || rows.length > bounds.maximumOutputs) throw invalid();
    const entries = [];
    for (const row of rows) {
      if (!row || typeof row !== 'object' || Array.isArray(row)) throw invalid();
      const path: unknown = Object.getOwnPropertyDescriptor(row, 'path')?.value;
      const mode: unknown = Object.getOwnPropertyDescriptor(row, 'mode')?.value;
      const bytes: unknown = Object.getOwnPropertyDescriptor(row, 'bytes')?.value;
      const digest: unknown = Object.getOwnPropertyDescriptor(row, 'digest')?.value;
      if (typeof path !== 'string' || typeof mode !== 'number' || typeof bytes !== 'number' || typeof digest !== 'string') throw invalid();
      entries.push({ path, mode, bytes, digest });
    }
    const description = describeArtifactOutputMembers(entrypoint, entries, bounds);
    if (JSON.stringify(description) !== serialized) throw invalid();
    return description;
  } catch { throw invalid(); }
}

/** @internal Describe compiler output bytes independently of the generation's
 * absolute directory. This is NOT a complete execution-closure or placement
 * proof: external/native assets, executing supplier custody, immutable publish
 * and fresh authority must be established separately before a process reuses it.
 * Exact-path cache callers keep their original output coordinates. */
export function describeArtifactOutputPlacement(root: string, entrypoint: string, outputs: readonly ArtifactBuildOutput[],
  bounds: Readonly<{ maximumOutputs: number; maximumOutputBytes: number }> = defaultBounds): ArtifactOutputPlacementDescription {
  if (!isAbsolute(root) || resolve(root) !== root || !Number.isSafeInteger(bounds.maximumOutputs) || bounds.maximumOutputs < 1
    || !Number.isSafeInteger(bounds.maximumOutputBytes) || bounds.maximumOutputBytes < 0
    || outputs.length < 1 || outputs.length > bounds.maximumOutputs) throw new Error('ARTIFACT_OUTPUT_PLACEMENT_INVALID');
  const member = (path: string): string => {
    if (!isAbsolute(path) || resolve(path) !== path) throw new Error('ARTIFACT_OUTPUT_PLACEMENT_INVALID');
    const name = relative(root, path);
    if (!name || isAbsolute(name) || name === '..' || name.startsWith('..' + sep)
      || name.includes('\0') || name.includes('\\') || name.split(sep).length > 32) throw new Error('ARTIFACT_OUTPUT_PLACEMENT_INVALID');
    return name.split(sep).join('/');
  };
  const selected = member(entrypoint), entries = [], names = new Set<string>();
  let logicalBytes = 0;
  for (const output of outputs) {
    const path = member(output.path);
    if (names.has(path) || ![0o600, 0o644, 0o755].includes(output.mode)
      || !(output.contents instanceof Uint8Array) || !(output.contents.buffer instanceof ArrayBuffer)) throw new Error('ARTIFACT_OUTPUT_PLACEMENT_INVALID');
    names.add(path);
    logicalBytes += output.contents.byteLength;
    if (!Number.isSafeInteger(logicalBytes) || logicalBytes > bounds.maximumOutputBytes) throw new Error('ARTIFACT_OUTPUT_PLACEMENT_INVALID');
    const digest = 'sha256:' + createHash('sha256').update(output.contents).digest('hex');
    entries.push(Object.freeze({ path, mode: output.mode, bytes: output.contents.byteLength, digest }));
  }
  if (!names.has(selected)) throw new Error('ARTIFACT_OUTPUT_PLACEMENT_INVALID');
  for (const path of names) if ([...names].some(other => other.startsWith(path + '/'))) throw new Error('ARTIFACT_OUTPUT_PLACEMENT_INVALID');
  return describeArtifactOutputMembers(selected, entries, bounds);
}
