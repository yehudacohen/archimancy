import { createHash } from 'node:crypto';
import { lstat, readFile, unlink } from 'node:fs/promises';
import { basename } from 'node:path';
import { gzipSync, gunzipSync } from 'node:zlib';
import { replaceRetainedGeneratedFile } from './retained-generated-file.js';

interface RetainedRuntimeModuleBase {
  readonly sourcePath: string;
  readonly payloadPath: string;
  readonly originalBytes: number;
  readonly originalDigest: string;
}

export type RetainedRuntimeModule = RetainedRuntimeModuleBase & (
  | { readonly sourceMapPath?: undefined; readonly packedSourceMapPath?: undefined;
      readonly sourceMapBytes?: undefined; readonly sourceMapDigest?: undefined }
  | { readonly sourceMapPath: string; readonly packedSourceMapPath: string;
      readonly sourceMapBytes: number; readonly sourceMapDigest: string }
);

const digest = (bytes: Uint8Array): string => `sha256:${createHash('sha256').update(bytes).digest('hex')}`;

/**
 * A standalone OCI workload keeps a real, tiny Node entrypoint plus its own
 * complete digest-pinned payload. The source is loaded at the same directory's
 * virtual file URL, so relative and package resolution never depend on a
 * writable container filesystem or another pod. The optional compressed map
 * stays under retained custody and can be recovered for offline debugging.
 * The launcher decodes and attaches it only when the process runs with source
 * maps enabled (`--enable-source-maps`); otherwise the map costs nothing at
 * startup, where a large application's inline map would otherwise double the
 * module text and, with the flag, be parsed eagerly.
 */
export async function packRetainedRuntimeModule(sourcePath: string, sourceDigest: string, sourceMapPath?: string): Promise<RetainedRuntimeModule> {
  if (!sourcePath.endsWith('.mjs')) throw new Error('Retained workload requires a Node ESM entrypoint.');
  for (const path of [sourcePath, ...(sourceMapPath ? [sourceMapPath] : [])]) {
    const info = await lstat(path);
    if (!info.isFile() || info.isSymbolicLink()) throw new Error('Retained workload rejects non-regular source or source map.');
  }
  const source = await readFile(sourcePath);
  if (digest(source) !== sourceDigest) throw new Error('Retained workload source digest changed before packaging.');
  const map = sourceMapPath ? await readFile(sourceMapPath) : undefined;
  const payloadPath = `${sourcePath}.gz`;
  const packedSourceMapPath = sourceMapPath ? `${sourceMapPath}.gz` : undefined;
  const runtime = { sourcePath, payloadPath, originalBytes: source.byteLength, originalDigest: sourceDigest };
  const retained: RetainedRuntimeModule = sourceMapPath && packedSourceMapPath && map
    ? { ...runtime, sourceMapPath, packedSourceMapPath, sourceMapBytes: map.byteLength, sourceMapDigest: digest(map) }
    : runtime;
  const packedSource = gzipSync(source, { level: 9 });
  // Normalize gzip header OS byte to Unix (0x03) so macOS and Linux emit identical bytes.
  if (packedSource.byteLength >= 10) packedSource[9] = 0x03;
  await replaceRetainedGeneratedFile(payloadPath, packedSource);
  if (map && packedSourceMapPath) {
    const packedMap = gzipSync(map, { level: 9 });
    if (packedMap.byteLength >= 10) packedMap[9] = 0x03;
    await replaceRetainedGeneratedFile(packedSourceMapPath, packedMap);
  }
  await replaceRetainedGeneratedFile(sourcePath, retainedRuntimeLauncher(retained));
  if (map && sourceMapPath) await unlink(sourceMapPath);
  return retained;
}

export function retainedRuntimeLauncher(retained: RetainedRuntimeModule): string {
  const sourceName = basename(retained.sourcePath);
  const payloadName = basename(retained.payloadPath);
  const mapName = retained.packedSourceMapPath ? basename(retained.packedSourceMapPath) : undefined;
  // The ESM loader maps exactly one virtual sibling. Node retains a file: URL
  // for import.meta.url and createRequire, unlike a data: import. All unknown
  // modules continue through Node's normal resolver.
  return `import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { gunzipSync } from 'node:zlib';
const virtual = new URL(${JSON.stringify(`./${sourceName}.unpacked`)}, import.meta.url).href;
const payload = new URL(${JSON.stringify(`./${payloadName}`)}, import.meta.url);
const map = ${mapName ? `new URL(${JSON.stringify(`./${mapName}`)}, import.meta.url)` : 'undefined'};
function decode(url, expectedLength, expectedDigest) {
  const compressed = readFileSync(url);
  const decoded = gunzipSync(compressed, { maxOutputLength: expectedLength });
  if (decoded.byteLength !== expectedLength || createHash('sha256').update(decoded).digest('hex') !== expectedDigest) {
    throw new Error('RETAINED_RUNTIME_DIGEST_MISMATCH');
  }
  return decoded;
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === ${JSON.stringify(`./${sourceName}.unpacked`)} && context.parentURL === import.meta.url) return { url: virtual, shortCircuit: true };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url !== virtual) return nextLoad(url, context);
    const source = decode(payload, ${retained.originalBytes}, ${JSON.stringify(retained.originalDigest.slice(7))});
    ${retained.packedSourceMapPath ? `if (!process.sourceMapsEnabled) return { format: 'module', shortCircuit: true, source };
    const sourceMap = decode(map, ${retained.sourceMapBytes}, ${JSON.stringify(retained.sourceMapDigest.slice(7))});
    return { format: 'module', shortCircuit: true, source: source.toString('utf8') + '\\n//# sourceMappingURL=data:application/json;base64,' + sourceMap.toString('base64') + '\\n' };` : `return { format: 'module', shortCircuit: true, source };`}
  },
});
await import(${JSON.stringify(`./${sourceName}.unpacked`)});
`;
}

/** Safe, bounded offline recovery of the exact original runtime or source map. */
export async function recoverRetainedRuntimeMember(packedPath: string, originalBytes: number, expectedDigest: string): Promise<Buffer> {
  const info = await lstat(packedPath);
  if (!info.isFile() || info.isSymbolicLink()) throw new Error('RETAINED_RUNTIME_INVALID_MEMBER');
  return decodeRetainedRuntimeMember(await readFile(packedPath), originalBytes, expectedDigest);
}

export function decodeRetainedRuntimeMember(packed: Uint8Array, originalBytes: number, expectedDigest: string): Buffer {
  const bytes = gunzipSync(packed, { maxOutputLength: originalBytes });
  if (bytes.byteLength !== originalBytes || digest(bytes) !== expectedDigest) throw new Error('RETAINED_RUNTIME_DIGEST_MISMATCH');
  return bytes;
}
