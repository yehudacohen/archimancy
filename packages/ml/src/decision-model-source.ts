// typecast-file-boundary: Hub and object-store metadata is untrusted JSON, validated field by field before its typed view is returned.
// Decision model sources. The unit is a set of safetensors weights plus the
// config and tokenizer files that go with them. A source says where those
// files are (a Hugging Face repo at a revision, a local directory, an object
// store prefix); resolution makes them a local directory, verifies every file
// digest, refuses weights without a declared license, and names the result
// by the digest of its files. A serving adapter receives that local
// directory and never learns where the weights came from.
import { createHash } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export type DecisionModelSourceKind = 'huggingface' | 'directory' | 'object-store';

/** What the weights' own model card declares. Never inferred from the model's name. */
export interface DecisionModelCard {
  /** An SPDX-style identifier as written by the card. A model without one is refused. */
  readonly license: string;
  readonly licenseName?: string;
  readonly baseModel?: string;
  readonly pipelineTag?: string;
  readonly libraryName?: string;
  /** Parameter count, when the source reports it (the Hub reads it from the safetensors headers). */
  readonly parameters?: number;
}

export interface DecisionModelFileDigest {
  readonly path: string;
  readonly sizeBytes: number;
  readonly sha256: string;
}

/** The resolved, verified weights. This is what a serving adapter and the binding's provenance see. */
export interface DecisionModelWeights {
  readonly apiVersion: 'archimancy.decisionModelWeights/v1alpha1';
  /** Absolute local directory holding every listed file. */
  readonly directory: string;
  /** Short serving name: the repo, directory or prefix basename. */
  readonly name: string;
  readonly source: { readonly kind: DecisionModelSourceKind; readonly identity: string; readonly revision: string };
  readonly card: DecisionModelCard;
  readonly files: readonly DecisionModelFileDigest[];
  readonly format: 'safetensors';
  readonly sizeBytes: number;
  /** Digest of the sorted file digests: the content identity of this model, wherever it came from. */
  readonly digest: `sha256:${string}`;
  /** Weight bytes: the least memory a host needs to hold the model, before activations. */
  readonly weightBytes: number;
}

export interface DecisionModelFileRef {
  readonly path: string;
  readonly sizeBytes: number;
  /** The digest the source asserts, when it has one. Verified against the bytes. */
  readonly sha256?: string;
  open(signal?: AbortSignal): Promise<ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>>;
}

export interface DecisionModelOrigin {
  readonly kind: DecisionModelSourceKind;
  readonly identity: string;
  readonly revision: string;
  readonly name: string;
  readonly files: readonly DecisionModelFileRef[];
  /** The card when the source reads it itself; otherwise it comes from the card file in `files`. */
  readonly card?: Partial<DecisionModelCard>;
  /** Present when the files already sit in a verified-in-place local directory. */
  readonly directory?: string;
}

export interface DecisionModelSource {
  readonly kind: DecisionModelSourceKind;
  describe(signal?: AbortSignal): Promise<DecisionModelOrigin>;
}

export class DecisionModelSourceError extends Error {
  constructor(readonly code: 'DECISION_MODEL_LICENSE_MISSING' | 'DECISION_MODEL_FILES_INVALID' | 'DECISION_MODEL_DIGEST_MISMATCH' | 'DECISION_MODEL_SOURCE_FAILED', message: string) {
    super(`${code}: ${message}`);
    this.name = 'DecisionModelSourceError';
  }
}
const fail = (code: DecisionModelSourceError['code'], message: string): never => { throw new DecisionModelSourceError(code, message); };

/** Only these top-level files are part of the unit. Pickled weights and everything else are never fetched. */
const unitFile = /^(?:[^/]+\.safetensors|[^/]+\.safetensors\.index\.json|config\.json|generation_config\.json|decision_config\.json|tokenizer[^/]*|special_tokens_map\.json|added_tokens\.json|vocab\.json|merges\.txt|preprocessor_config\.json|processor_config\.json|chat_template\.[a-z]+|LICENSE[^/]*|NOTICE[^/]*|README\.md)$/u;
export const isDecisionModelUnitFile = (path: string): boolean => unitFile.test(path);

/** The `key: value` front matter of a model card. Only top-level scalars are read. */
export function parseDecisionModelCard(readme: string): Partial<DecisionModelCard> {
  const match = /^---\r?\n([\s\S]*?)\r?\n---/u.exec(readme);
  const fields = new Map<string, string>();
  for (const line of (match?.[1] ?? '').split(/\r?\n/u)) {
    const entry = /^([A-Za-z_]+):\s*(\S.*?)\s*$/u.exec(line);
    if (entry?.[1] && entry[2]) fields.set(entry[1], entry[2].replace(/^["']|["']$/gu, ''));
  }
  const pick = (key: string) => fields.get(key);
  return {
    ...(pick('license') ? { license: pick('license') as string } : {}),
    ...(pick('license_name') ? { licenseName: pick('license_name') as string } : {}),
    ...(pick('base_model') ? { baseModel: pick('base_model') as string } : {}),
    ...(pick('pipeline_tag') ? { pipelineTag: pick('pipeline_tag') as string } : {}),
    ...(pick('library_name') ? { libraryName: pick('library_name') as string } : {}),
  };
}

function declaredCard(card: Partial<DecisionModelCard>, where: string): DecisionModelCard {
  const license = card.license?.trim();
  if (!license) return fail('DECISION_MODEL_LICENSE_MISSING', `${where} declares no license; weights without a declared license are refused.`);
  if (license.toLowerCase() === 'other' && !card.licenseName) return fail('DECISION_MODEL_LICENSE_MISSING', `${where} declares license "other" without a license name.`);
  return Object.freeze({ ...card, license });
}

const sha256Hex = /^[a-f0-9]{64}$/u;
async function* chunks(body: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>): AsyncGenerator<Uint8Array> {
  if (!('getReader' in body)) { yield* body; return; }
  const reader = body.getReader();
  try { for (;;) { const next = await reader.read(); if (next.done) return; yield next.value; } } finally { reader.releaseLock(); }
}

async function hashFile(path: string, signal?: AbortSignal): Promise<{ sha256: string; sizeBytes: number }> {
  const hash = createHash('sha256');
  let sizeBytes = 0;
  for await (const chunk of createReadStream(path, { ...(signal ? { signal } : {}) })) { hash.update(chunk); sizeBytes += chunk.length; }
  return { sha256: hash.digest('hex'), sizeBytes };
}

/** Downloads one file to `target`, hashing as it streams. The final name appears only after the bytes verify. */
async function fetchFile(file: DecisionModelFileRef, target: string, signal?: AbortSignal): Promise<DecisionModelFileDigest> {
  const hash = createHash('sha256');
  let sizeBytes = 0;
  const partial = `${target}.partial`;
  const meter = new Transform({ transform(chunk: Buffer, _encoding, done) { hash.update(chunk); sizeBytes += chunk.length; done(null, chunk); } });
  try {
    const body = await file.open(signal);
    await pipeline(Readable.from(chunks(body)), meter, createWriteStream(partial), ...(signal ? [{ signal }] : []));
    const sha256 = hash.digest('hex');
    if (sizeBytes !== file.sizeBytes) fail('DECISION_MODEL_DIGEST_MISMATCH', `${file.path} is ${sizeBytes} bytes, not the listed ${file.sizeBytes}.`);
    if (file.sha256 && file.sha256 !== sha256) fail('DECISION_MODEL_DIGEST_MISMATCH', `${file.path} hashes to ${sha256}, not the source's ${file.sha256}.`);
    await rename(partial, target);
    return { path: file.path, sizeBytes, sha256 };
  } catch (error) {
    await rm(partial, { force: true });
    throw error;
  }
}

export function decisionWeightsDigest(files: readonly DecisionModelFileDigest[]): `sha256:${string}` {
  const lines = [...files].sort((left, right) => (left.path < right.path ? -1 : 1)).map(file => `${file.path}\0${file.sizeBytes}\0${file.sha256}\n`);
  return `sha256:${createHash('sha256').update(lines.join('')).digest('hex')}`;
}

export interface ResolveDecisionWeightsOptions {
  /** Absolute directory that keeps downloaded weights, one subdirectory per source revision. Unused by a directory source. */
  readonly cacheDirectory: string;
  /** The content digest the binding pins. Resolution refuses weights that hash to anything else. */
  readonly digest?: `sha256:${string}`;
  /** Hash cached files again instead of trusting the completion record written when they were verified. */
  readonly reverify?: boolean;
  readonly signal?: AbortSignal;
}

/** Makes a source's files local, verifies them, and records their digests. */
export async function resolveDecisionWeights(source: DecisionModelSource, options: ResolveDecisionWeightsOptions): Promise<DecisionModelWeights> {
  if (!isAbsolute(options.cacheDirectory)) throw new Error('A decision model cache directory must be an absolute path.');
  const origin = await source.describe(options.signal);
  if (!origin.files.some(file => file.path.endsWith('.safetensors') || file.path.endsWith('.safetensors.index.json'))) {
    fail('DECISION_MODEL_FILES_INVALID', `${origin.identity} has no safetensors weights.`);
  }
  if (!origin.files.some(file => file.path === 'config.json')) fail('DECISION_MODEL_FILES_INVALID', `${origin.identity} has no config.json.`);
  if (!origin.files.some(file => file.path.startsWith('tokenizer') || file.path === 'vocab.json')) fail('DECISION_MODEL_FILES_INVALID', `${origin.identity} has no tokenizer files.`);
  const directory = origin.directory ?? join(options.cacheDirectory, origin.kind, `${origin.identity.replace(/[^A-Za-z0-9._-]+/gu, '_')}@${origin.revision.replace(/[^A-Za-z0-9._-]+/gu, '_')}`);
  const files: DecisionModelFileDigest[] = [];
  const record = join(directory, '.archimancy-weights.json');
  const recorded = !origin.directory && !options.reverify ? await readRecord(record, origin.files) : undefined;
  if (recorded) files.push(...recorded);
  else {
    if (!origin.directory) await mkdir(directory, { recursive: true });
    for (const file of origin.files) {
      const target = join(directory, file.path);
      files.push(origin.directory ? { path: file.path, ...(await hashFile(target, options.signal)) } : await fetchFile(file, target, options.signal));
      const verified = files.at(-1) as DecisionModelFileDigest;
      if (origin.directory && file.sha256 && file.sha256 !== verified.sha256) fail('DECISION_MODEL_DIGEST_MISMATCH', `${file.path} hashes to ${verified.sha256}, not ${file.sha256}.`);
    }
    if (!origin.directory) await writeFile(record, JSON.stringify({ files }));
  }
  const readme = origin.files.find(file => file.path === 'README.md') ? await readFile(join(directory, 'README.md'), 'utf8') : '';
  const card = declaredCard({ ...parseDecisionModelCard(readme), ...origin.card }, origin.identity);
  const digest = decisionWeightsDigest(files);
  if (options.digest && options.digest !== digest) fail('DECISION_MODEL_DIGEST_MISMATCH', `${origin.identity} resolves to ${digest}, not the pinned ${options.digest}.`);
  const weightBytes = files.filter(file => file.path.endsWith('.safetensors')).reduce((total, file) => total + file.sizeBytes, 0);
  return Object.freeze({
    apiVersion: 'archimancy.decisionModelWeights/v1alpha1', directory, name: origin.name,
    source: Object.freeze({ kind: origin.kind, identity: origin.identity, revision: origin.revision }), card,
    files: Object.freeze(files), format: 'safetensors', sizeBytes: files.reduce((total, file) => total + file.sizeBytes, 0), digest, weightBytes,
  });
}

async function readRecord(path: string, expected: readonly DecisionModelFileRef[]): Promise<DecisionModelFileDigest[] | undefined> {
  try {
    const parsed: unknown = JSON.parse(await readFile(path, 'utf8'));
    const list: unknown = parsed && typeof parsed === 'object' ? Reflect.get(parsed, 'files') : undefined;
    if (!Array.isArray(list) || list.length !== expected.length) return undefined;
    const files: DecisionModelFileDigest[] = [];
    for (const file of expected) {
      const entry = list.find((candidate: unknown) => candidate && typeof candidate === 'object' && Reflect.get(candidate, 'path') === file.path);
      if (!entry || Reflect.get(entry, 'sizeBytes') !== file.sizeBytes || !sha256Hex.test(String(Reflect.get(entry, 'sha256')))) return undefined;
      if ((await stat(join(path, '..', file.path))).size !== file.sizeBytes) return undefined;
      files.push({ path: file.path, sizeBytes: file.sizeBytes, sha256: String(Reflect.get(entry, 'sha256')) });
    }
    return files;
  } catch { return undefined; }
}

// ---------------------------------------------------------------- Hugging Face

export interface HuggingFaceDecisionModelOptions {
  /** `owner/name`. */
  readonly repo: string;
  /** A branch, tag or commit. Resolved to its commit, which is what provenance records; pin a commit for reproducibility. */
  readonly revision: string;
  readonly endpoint?: string;
  readonly fetch?: typeof globalThis.fetch;
  /** A read token for a gated or private repo, supplied by the caller's secret binding. */
  readonly token?: string;
}

export function huggingFaceDecisionModel(options: HuggingFaceDecisionModelOptions): DecisionModelSource {
  if (!/^[A-Za-z0-9][A-Za-z0-9._-]*\/[A-Za-z0-9][A-Za-z0-9._-]*$/u.test(options.repo)) throw new Error('A Hugging Face repo is owner/name.');
  if (!options.revision.trim()) throw new Error('A Hugging Face model binding names a revision.');
  const base = (options.endpoint ?? 'https://huggingface.co').replace(/\/+$/u, '');
  const transport = options.fetch ?? globalThis.fetch;
  const headers: Record<string, string> = options.token ? { authorization: `Bearer ${options.token}` } : {};
  return Object.freeze({
    kind: 'huggingface' as const,
    async describe(signal?: AbortSignal): Promise<DecisionModelOrigin> {
      const response = await transport(`${base}/api/models/${options.repo}/revision/${encodeURIComponent(options.revision)}?blobs=true`, { headers, ...(signal ? { signal } : {}) });
      if (!response.ok) return fail('DECISION_MODEL_SOURCE_FAILED', `Hugging Face answered HTTP ${response.status} for ${options.repo}@${options.revision}.`);
      const meta: unknown = await response.json();
      const field = (value: unknown, key: string): unknown => (value && typeof value === 'object' ? Reflect.get(value, key) : undefined);
      const commit = field(meta, 'sha');
      const siblings = field(meta, 'siblings');
      if (typeof commit !== 'string' || !/^[a-f0-9]{40}$/u.test(commit) || !Array.isArray(siblings)) return fail('DECISION_MODEL_SOURCE_FAILED', 'Hugging Face metadata has no commit or file list.');
      if (/^[a-f0-9]{40}$/u.test(options.revision) && options.revision !== commit) return fail('DECISION_MODEL_DIGEST_MISMATCH', `Hugging Face served commit ${commit} for requested ${options.revision}.`);
      const files: DecisionModelFileRef[] = [];
      for (const sibling of siblings) {
        const path = field(sibling, 'rfilename'), size = field(sibling, 'size');
        if (typeof path !== 'string' || typeof size !== 'number' || !unitFile.test(path)) continue;
        const lfs = field(field(sibling, 'lfs'), 'sha256');
        files.push({
          path, sizeBytes: size, ...(typeof lfs === 'string' && sha256Hex.test(lfs) ? { sha256: lfs } : {}),
          async open(abort) {
            const file = await transport(`${base}/${options.repo}/resolve/${commit}/${path}`, { headers, redirect: 'follow', ...(abort ? { signal: abort } : {}) });
            if (!file.ok || !file.body) return fail('DECISION_MODEL_SOURCE_FAILED', `Hugging Face answered HTTP ${file.status} for ${path}.`);
            return file.body;
          },
        });
      }
      const card = field(meta, 'cardData');
      const license = field(card, 'license'), licenseName = field(card, 'license_name'), baseModel = field(card, 'base_model');
      const parameters = field(field(meta, 'safetensors'), 'total');
      return {
        kind: 'huggingface', identity: options.repo, revision: commit, name: options.repo.split('/')[1] as string, files,
        card: {
          ...(typeof license === 'string' ? { license } : {}), ...(typeof licenseName === 'string' ? { licenseName } : {}),
          ...(typeof baseModel === 'string' ? { baseModel } : {}),
          ...(typeof field(meta, 'pipeline_tag') === 'string' ? { pipelineTag: field(meta, 'pipeline_tag') as string } : {}),
          ...(typeof field(meta, 'library_name') === 'string' ? { libraryName: field(meta, 'library_name') as string } : {}),
          ...(typeof parameters === 'number' ? { parameters } : {}),
        },
      };
    },
  });
}

// ---------------------------------------------------------------- directory

/** A local directory of safetensors, config and tokenizer files. Its license comes from README.md front matter or the option. */
export function directoryDecisionModel(options: { readonly directory: string; readonly license?: string; readonly licenseName?: string }): DecisionModelSource {
  if (!isAbsolute(options.directory)) throw new Error('A decision model directory must be an absolute path.');
  return Object.freeze({
    kind: 'directory' as const,
    async describe(): Promise<DecisionModelOrigin> {
      const names = (await readdir(options.directory, { withFileTypes: true })).filter(entry => entry.isFile() && unitFile.test(entry.name)).map(entry => entry.name).sort();
      const files: DecisionModelFileRef[] = [];
      for (const path of names) {
        const full = join(options.directory, path);
        files.push({ path, sizeBytes: (await stat(full)).size, async open() { return createReadStream(full); } });
      }
      return {
        kind: 'directory', identity: options.directory, revision: 'local', name: options.directory.split('/').filter(Boolean).at(-1) ?? 'model', files, directory: options.directory,
        card: { ...(options.license ? { license: options.license } : {}), ...(options.licenseName ? { licenseName: options.licenseName } : {}) },
      };
    },
  });
}

// ---------------------------------------------------------------- object store

/** The reads weights need from an object store. runtime-s3 supplies an S3 implementation. */
export interface DecisionModelObjectStore {
  list(prefix: string, signal?: AbortSignal): Promise<readonly { readonly key: string; readonly sizeBytes: number; readonly sha256?: string; readonly etag?: string }[]>;
  open(key: string, signal?: AbortSignal): Promise<ReadableStream<Uint8Array> | AsyncIterable<Uint8Array>>;
}

/** Weights mirrored or fine-tuned into an object store prefix. The listing (keys, sizes, digests or ETags) names the revision, and the binding can pin the content digest. */
export function objectStoreDecisionModel(options: {
  readonly store: DecisionModelObjectStore;
  /** Names the location in provenance, for example `s3://bucket/models/name`. */
  readonly location: string;
  /** The key prefix that holds the files. */
  readonly prefix: string;
  readonly license?: string;
  readonly licenseName?: string;
}): DecisionModelSource {
  const prefix = options.prefix.replace(/^\/+/u, '').replace(/\/*$/u, '/');
  return Object.freeze({
    kind: 'object-store' as const,
    async describe(signal?: AbortSignal): Promise<DecisionModelOrigin> {
      const files: DecisionModelFileRef[] = [];
      const listing: string[] = [];
      for (const object of [...(await options.store.list(prefix, signal))].sort((left, right) => (left.key < right.key ? -1 : 1))) {
        const path = object.key.slice(prefix.length);
        if (!object.key.startsWith(prefix) || !unitFile.test(path)) continue;
        listing.push(`${object.key}\0${object.sizeBytes}\0${object.sha256 ?? object.etag ?? ''}`);
        files.push({ path, sizeBytes: object.sizeBytes, ...(object.sha256 ? { sha256: object.sha256 } : {}), open: abort => options.store.open(object.key, abort) });
      }
      files.sort((left, right) => (left.path < right.path ? -1 : 1));
      return {
        kind: 'object-store', identity: options.location, revision: createHash('sha256').update(listing.join('\n')).digest('hex').slice(0, 16), name: prefix.split('/').filter(Boolean).at(-1) ?? 'model', files,
        card: { ...(options.license ? { license: options.license } : {}), ...(options.licenseName ? { licenseName: options.licenseName } : {}) },
      };
    },
  });
}
