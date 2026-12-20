import { createHash } from 'node:crypto';
import { AsyncLocalStorage } from 'node:async_hooks';
import { writeFile } from 'node:fs/promises';
import { isAbsolute, resolve } from 'node:path';
import { revalidateArtifactFileWitnesses, type ArtifactFileWitness, type ArtifactWitnessMiss } from './artifact-build-witnesses.js';

/** Intended generator bytes, not readback/currentness, parser consumption,
 * filesystem permission, durable storage or execution authority. Private DATA. */
export interface GeneratedBuildInput {
  readonly path: string;
  readonly bytes: number;
  readonly digest: string;
}

const generatedBuildInputs = new AsyncLocalStorage<Map<string, GeneratedBuildInput> | undefined>();

/** A single emitter collects only writes it completed itself. The target
 * driver still checks actual parser consumption and reads the current bytes. */
export async function collectGeneratedBuildInputs<T>(use: () => Promise<T>) {
  const inputs = new Map<string, GeneratedBuildInput>();
  return { value: await generatedBuildInputs.run(inputs, use), inputs: Object.freeze([...inputs.values()]) };
}

/** Snapshot writes already made by this emitter before it starts esbuild. */
export function currentGeneratedBuildInputs(): readonly GeneratedBuildInput[] {
  return [...generatedBuildInputs.getStore()?.values() ?? []];
}

export function recordGeneratedBuildInput(path: string, contents: string): void {
  const inputs = generatedBuildInputs.getStore();
  if (!inputs) return;
  const absolute = resolve(path);
  inputs.set(absolute, Object.freeze({ path: absolute, bytes: Buffer.byteLength(contents),
    digest: createHash('sha256').update(contents).digest('hex') }));
}
/** Bind the exact primitive string handed to the existing generator write.
 * Return only after its original write/close Promise succeeds. No path reread,
 * body retention/serialization, new writer lease or fsync guarantee is added. */
export async function writeGeneratedBuildInput(path: string, contents: string): Promise<GeneratedBuildInput> {
  const expected = Object.freeze({ path: resolve(path), bytes: Buffer.byteLength(contents),
    digest: createHash('sha256').update(contents).digest('hex') });
  await writeFile(expected.path, contents);
  generatedBuildInputs.getStore()?.set(expected.path, expected);
  return expected;
}


/** Reprove ONLY the original generator's declared bytes before a witnessed
 * target build. This is a bounded descriptor/full-content check, not complete
 * discovery, a current nominal unit, parser consumption or reuse authority.
 * Capture all declarations before the first await; never reread a mutable
 * desired list after the check. Existing witnessed builds require canonical
 * paths; ordinary unwitnessed emission keeps its original behavior.
 */
export async function reproveGeneratedBuildInputs(inputs: readonly GeneratedBuildInput[]): Promise<ArtifactWitnessMiss | undefined> {
  if (!Array.isArray(inputs)) return 'read-indeterminate';
  if (inputs.length > 16384) return 'witness-bound';
  const selected = new Map<string, ArtifactFileWitness>();
  let metadataBytes = 0, contentBytes = 0;
  for (const row of inputs) {
    if (typeof row.path !== 'string' || !isAbsolute(row.path) || resolve(row.path) !== row.path
      || row.path.length > 32768 || /[\0\r\n]/u.test(row.path)
      || !Number.isSafeInteger(row.bytes) || row.bytes < 0 || !/^[a-f0-9]{64}$/u.test(row.digest)) return 'read-indeterminate';
    metadataBytes += Buffer.byteLength(row.path) + 128;
    contentBytes += row.bytes;
    if (metadataBytes > 4 * 1024 * 1024 || !Number.isSafeInteger(contentBytes) || contentBytes > 256 * 1024 * 1024) return 'witness-bound';
    const prior = selected.get(row.path);
    if (prior && (prior.bytes !== row.bytes || prior.digest !== row.digest)) return 'input-changed';
    selected.set(row.path, Object.freeze({ path: row.path, realPath: row.path, bytes: row.bytes, digest: row.digest }));
  }
  // Reuse the original bounded descriptor stream and named/descriptor/link
  // currentness checks. Intent DATA alone never establishes a successful read.
  return revalidateArtifactFileWitnesses(Object.freeze({
    files: Object.freeze([...selected.values()]), probes: [], links: [], virtual: [], resolutions: [], ineligible: [],
  }));
}
