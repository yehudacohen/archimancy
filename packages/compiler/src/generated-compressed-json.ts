import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

/** Imports shared by emitted, independently deployable Node workload modules. */
export const generatedCompressedJsonImports = `import { createHash as generatedJsonHash } from 'node:crypto';
import { gunzipSync as generatedJsonInflate } from 'node:zlib';`;

/**
 * Keep the complete declarative document inside each workload's OCI closure,
 * but do not repeat verbose schemas as source, bundle and source-map literals.
 * The pinned uncompressed digest rejects a damaged or substituted payload
 * before a catalog can be staged as application authority.
 */
function renderCompressedGeneratedJson(raw: Buffer): string {
  const packed = gzipSync(raw, { level: 9 });
  // Normalize gzip header OS byte to Unix (0x03) so macOS and Linux emit identical bytes.
  if (packed.byteLength >= 10) packed[9] = 0x03;
  const encoded = packed.toString('base64');
  const digest = createHash('sha256').update(raw).digest('hex');
  return `(() => {
    const bytes = generatedJsonInflate(Buffer.from(${JSON.stringify(encoded)}, 'base64'), { maxOutputLength: ${raw.byteLength} });
    if (bytes.byteLength !== ${raw.byteLength} || generatedJsonHash('sha256').update(bytes).digest('hex') !== ${JSON.stringify(digest)}) {
      throw new Error('GENERATED_JSON_DIGEST_MISMATCH');
    }
    return JSON.parse(bytes.toString('utf8'));
  })()`;
}

/** @internal Pure representation memo; no source, validation or authority proof is cached. */
export function createCompressedGeneratedJsonRenderer(policy: { readonly maximumEntries: number; readonly maximumBytes: number }): (value: unknown) => string {
  const maximumEntries = policy.maximumEntries, maximumBytes = policy.maximumBytes;
  if (!Number.isSafeInteger(maximumEntries) || maximumEntries < 0 || !Number.isSafeInteger(maximumBytes) || maximumBytes < 0) {
    throw new TypeError('Generated JSON memo requires finite non-negative integer limits.');
  }
  const entries = new Map<string, { readonly expression: string; readonly bytes: number }>();
  let retainedBytes = 0;
  return value => {
    // Serialize every time: mutation, getters/toJSON, ordering and failures keep
    // their original semantics. The fixed gzip9/sha256 renderer is this memo's
    // mode; only exact UTF8 bytes may share the immutable emitted expression.
    const raw = Buffer.from(JSON.stringify(value));
    const key = raw.toString('utf8');
    const found = entries.get(key);
    if (found) { entries.delete(key); entries.set(key, found); return found.expression; }
    const expression = renderCompressedGeneratedJson(raw);
    // Host policy measures retained logical UTF8 key + output, not total heap.
    const bytes = raw.byteLength + Buffer.byteLength(expression);
    if (maximumEntries === 0 || bytes > maximumBytes) return expression;
    while (entries.size >= maximumEntries || retainedBytes + bytes > maximumBytes) {
      const oldest = entries.keys().next().value;
      if (oldest === undefined) break;
      const removed = entries.get(oldest); entries.delete(oldest); retainedBytes -= removed?.bytes ?? 0;
    }
    entries.set(key, { expression, bytes }); retainedBytes += bytes;
    return expression;
  };
}

// Bounded compiler-process host policy, shared by all emitter families. Runtime
// modules still contain their complete independently verified document.
const renderGeneratedJson = createCompressedGeneratedJsonRenderer({ maximumEntries: 64, maximumBytes: 8 * 1024 * 1024 });
export function compressedGeneratedJson(value: unknown): string { return renderGeneratedJson(value); }
