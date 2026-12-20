import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { lstat, open, realpath } from 'node:fs/promises';
import { constants, readFileSync, realpathSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { isAbsolute, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isProxy } from 'node:util/types';
import type { Metafile } from 'esbuild';
import { decodeApplicationBuildInputObservation, isProtectedApplicationBuildInputPath } from '../bundling/application-build-input-observation.js';
import { readArtifactCacheWire } from '../bundling/artifact-cache-wire.js';

/** One module file the discovery Worker loaded, by its exact bytes. */
export interface ApplicationDiscoveryInput {
  readonly path: string;
  readonly digest: string;
}

const maximumInputs = 32_768, maximumBytes = 1024 ** 3;
const digestOf = (bytes: Uint8Array) => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const witnessScope = new AsyncLocalStorage<ReturnType<typeof witnessApplicationDiscoveryInputs>>();
const protectedInput = (path: string) => isProtectedApplicationBuildInputPath(path) || /(?:^|\/)secrets\.env$/iu.test(path);

export function withApplicationDiscoveryInputWitness<T>(witness: ReturnType<typeof witnessApplicationDiscoveryInputs>, use: () => Promise<T>): Promise<T> {
  return witnessScope.run(witness, use);
}
export function applicationDiscoveryInputWitness() { return witnessScope.getStore(); }

/** Discovery and compiled-generation reproof use the same bounded descriptor read. */
export async function readApplicationDiscoveryInputBytes(path: string, maximum: number): Promise<Buffer | undefined> {
  if (protectedInput(path) || protectedInput(await realpath(path))) return;
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const before = await file.stat();
    if (!before.isFile() || before.size > maximum) return;
    const bytes = await readArtifactCacheWire(before.size, maximum,
      async (buffer, length) => (await file.read(buffer, 0, length, null)).bytesRead);
    const after = await file.stat(), named = await lstat(path);
    if ([after, named].some(row => row.dev !== before.dev || row.ino !== before.ino || row.mode !== before.mode
      || row.size !== before.size || row.mtimeMs !== before.mtimeMs || row.ctimeMs !== before.ctimeMs)) return;
    return bytes;
  } finally { await file.close(); }
}

/** Register before the discovery Worker imports any compiler or authored module:
 * every later `import`/`require` of a file is recorded with the bytes read at
 * load time. Files under `excludedRoots` (the Worker's own temporary bundle,
 * which the byte reproof covers) are skipped. Any input it cannot bind by bytes
 * makes the whole set unavailable, so reuse is withheld, never partial. */
export function witnessApplicationDiscoveryInputs(excludedRoots: readonly string[]) {
  const inputs = new Map<string, string>();
  let bytes = 0, unavailable = false;
  const capture = (path: string, source: Buffer) => {
    if (inputs.has(path)) return;
    bytes += source.byteLength;
    if (inputs.size >= maximumInputs || bytes > maximumBytes) throw new Error('capacity');
    inputs.set(path, digestOf(source));
  };
  registerHooks({
    load(url, context, nextLoad) {
      if (!unavailable && !url.startsWith('node:') && !url.startsWith('data:')) {
        try {
          if (!url.startsWith('file:')) throw new Error('scheme');
          const path = fileURLToPath(new URL(url.replace(/[?#].*$/u, '')));
          const outside = excludedRoots.every(root => {
            const inside = relative(root, path);
            return inside === '..' || inside.startsWith('../') || isAbsolute(inside);
          });
          if (outside && !inputs.has(path)) {
            if (protectedInput(path) || protectedInput(realpathSync(path))) throw new Error('unavailable');
            capture(path, readFileSync(path));
          }
        } catch { unavailable = true; inputs.clear(); }
      }
      return nextLoad(url, context);
    },
  });
  return Object.freeze({
    /** Bundle digests also cover generated transforms. Capture the original
     * bytes of the corresponding named files so an edit discarded by esbuild
     * still gets a fresh key. The actual bundle is re-proved on every hit. */
    async captureBundleInputs(metafile: Metafile | undefined, cwd: string): Promise<void> {
      if (unavailable) return;
      try {
        if (!metafile) throw new Error('unavailable');
        for (const key of Object.keys(metafile.inputs)) {
          if (!key || key.startsWith('<') || /[\0\r\n]/u.test(key)
            || !key.startsWith('file:') && /^[A-Z][A-Z\d+.-]*:/iu.test(key)) throw new Error('unavailable');
          const path = decodeApplicationBuildInputObservation(key)?.path
            ?? (key.startsWith('file:') ? fileURLToPath(key) : resolve(cwd, key));
          if (inputs.has(path)) continue;
          const source = await readApplicationDiscoveryInputBytes(path, Math.min(maximumBytes - bytes, 32 * 1024 ** 2));
          if (!source) throw new Error('unavailable');
          capture(path, source);
        }
      } catch { unavailable = true; inputs.clear(); }
    },
    snapshot(): readonly ApplicationDiscoveryInput[] | undefined {
      if (unavailable || !inputs.size) return undefined;
      return [...inputs].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([path, digest]) => ({ path, digest }));
    },
  });
}

/** Closed DATA decoding of the Worker's input list; anything else is absent. */
export function readApplicationDiscoveryInputs(value: unknown): readonly ApplicationDiscoveryInput[] | undefined {
  if (!Array.isArray(value) || isProxy(value) || value.length < 1 || value.length > maximumInputs) return;
  const rows: ApplicationDiscoveryInput[] = [];
  for (const row of value) {
    if (!row || typeof row !== 'object' || isProxy(row) || Array.isArray(row)) return;
    const keys = Reflect.ownKeys(row);
    const path: unknown = Reflect.get(row, 'path'), digest: unknown = Reflect.get(row, 'digest');
    if (keys.length !== 2 || typeof path !== 'string' || !isAbsolute(path) || resolve(path) !== path || /[\0\r\n]/u.test(path)
      || typeof digest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(digest)) return;
    rows.push(Object.freeze({ path, digest }));
  }
  return Object.freeze(rows);
}

/** True only when every recorded file still has its exact recorded bytes. */
export async function applicationDiscoveryInputsCurrent(inputs: readonly ApplicationDiscoveryInput[]): Promise<boolean> {
  for (let index = 0; index < inputs.length; index += 16) {
    const batch = inputs.slice(index, index + 16);
    const current = await Promise.all(batch.map(row => readApplicationDiscoveryInputBytes(row.path, 64 * 1024 ** 2)
      .then(bytes => bytes && digestOf(bytes), () => undefined)));
    if (current.some((digest, offset) => digest !== batch[offset]?.digest)) return false;
  }
  return true;
}
