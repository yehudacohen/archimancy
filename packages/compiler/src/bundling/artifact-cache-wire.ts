import { Buffer } from 'node:buffer';

const cacheChunkBytes = 64 * 1024;
const executionFileChunkBytes = 256 * 1024;
const invalid = () => new Error('Artifact byte cache custody or encoding is invalid.');

/** @internal Bounded descriptor-read seam. Production supplies its already
 * checked regular-file descriptor, never an application callback. No bytes
 * beyond the captured size, apart from one growth probe, are consumed. */
export async function visitArtifactCacheWire(expectedBytes: number, maximumBytes: number,
  read: (buffer: Buffer, length: number) => Promise<number>, consume: (chunk: Buffer) => void,
  mode?: 'execution-file'): Promise<void> {
  if (!Number.isSafeInteger(expectedBytes) || expectedBytes < 0 || !Number.isSafeInteger(maximumBytes)
    || maximumBytes < 0 || expectedBytes > maximumBytes) throw invalid();
  // Execution-file proofs consume bytes synchronously and serially. Larger
  // fixed chunks reduce read calls without retaining more than one window or
  // altering the expected length and one-byte growth check.
  const chunkBytes = mode === 'execution-file' ? executionFileChunkBytes : cacheChunkBytes;
  const buffer = Buffer.allocUnsafe(Math.min(chunkBytes, Math.max(1, expectedBytes)));
  let total = 0;
  while (total < expectedBytes) {
    const requested = Math.min(buffer.length, expectedBytes - total);
    const count = await read(buffer, requested);
    if (!Number.isSafeInteger(count) || count <= 0 || count > requested) throw invalid();
    total += count; consume(buffer.subarray(0, count));
  }
  // Growing regular files cannot turn a metadata-bounded lookup into an
  // unbounded readFile allocation before the caller's final identity check.
  if (await read(buffer, 1) !== 0) throw invalid();
}

/** @internal The codec needs owned complete bytes; reproof consumers can use
 * the visitor without accumulating an entire executable in memory. */
export async function readArtifactCacheWire(expectedBytes: number, maximumBytes: number,
  read: (buffer: Buffer, length: number) => Promise<number>): Promise<Buffer> {
  const chunks: Buffer[] = [];
  await visitArtifactCacheWire(expectedBytes, maximumBytes, read, chunk => { chunks.push(Buffer.from(chunk)); });
  return Buffer.concat(chunks, expectedBytes);
}
