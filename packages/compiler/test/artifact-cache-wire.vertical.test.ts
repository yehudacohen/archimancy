import { appendFile, mkdtemp, open, rm, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { readArtifactCacheWire, visitArtifactCacheWire } from '../src/bundling/artifact-cache-wire.js';

async function fixture(contents: Buffer, use: (path: string, handle: Awaited<ReturnType<typeof open>>) => Promise<void>) {
  const root = await mkdtemp(join(tmpdir(), 'neutral-artifact-wire-')), path = join(root, 'entry');
  try {
    await writeFile(path, contents, { mode: 0o600 }); const handle = await open(path, 'r');
    try { await use(path, handle); } finally { await handle.close(); }
  } finally { await rm(root, { recursive: true, force: true }); }
}

it('reads unchanged multi-chunk UTF-8 bytes exactly without decoding split code points', async () => {
  const expected = Buffer.from('€'.repeat(40001));
  await fixture(expected, async (_path, handle) => {
    let maximumRequested = 0;
    const result = await readArtifactCacheWire(expected.length, expected.length, async (buffer, length) => {
      maximumRequested = Math.max(maximumRequested, length); return (await handle.read(buffer, 0, length, null)).bytesRead;
    });
    expect(result.equals(expected)).toBe(true); expect(result.toString('utf8')).toBe(expected.toString('utf8')); expect(maximumRequested).toBeLessThanOrEqual(65536);
  });
});
it('streams a large execution file in fewer bounded reads and still checks for growth', async () => {
  const bytes = Buffer.alloc(512 * 1024 + 7, 65);
  await fixture(bytes, async (path, handle) => {
    const requests: number[] = [];
    const hash = createHash('sha256');
    await expect(visitArtifactCacheWire(bytes.length, bytes.length, async (buffer, length) => {
      requests.push(length);
      const result = await handle.read(buffer, 0, length, null);
      if (requests.length === 1) await appendFile(path, 'unobserved tail');
      return result.bytesRead;
    }, chunk => { hash.update(chunk); }, 'execution-file')).rejects.toThrow('Artifact byte cache custody');
    expect(requests).toEqual([256 * 1024, 256 * 1024, 7, 1]);
    expect(hash.digest('hex')).toBe(createHash('sha256').update(bytes).digest('hex'));
  });
});
it('rejects real file growth after the snapshot without consuming its appended tail', async () => {
  const expected = Buffer.alloc(65537, 65);
  await fixture(expected, async (path, handle) => {
    let consumed = 0, first = true;
    await expect(readArtifactCacheWire(expected.length, 2 * 1024 * 1024, async (buffer, length) => {
      const result = await handle.read(buffer, 0, length, null); consumed += result.bytesRead;
      if (first) { first = false; await appendFile(path, Buffer.alloc(1024 * 1024, 66)); }
      return result.bytesRead;
    })).rejects.toThrow('Artifact byte cache custody');
    expect(consumed).toBe(expected.length + 1);
  });
});
it('rejects a real file that shrank after its captured size', async () => {
  await fixture(Buffer.from('neutral-before'), async (path, handle) => {
    const before = await handle.stat(); await truncate(path, 0);
    await expect(readArtifactCacheWire(before.size, 1024, async (buffer, length) =>
      (await handle.read(buffer, 0, length, null)).bytesRead)).rejects.toThrow('Artifact byte cache custody');
  });
});
it('probes zero-length input once and refuses growth', async () => {
  await fixture(Buffer.alloc(0), async (path, handle) => {
    await appendFile(path, 'x');
    await expect(readArtifactCacheWire(0, 1024, async (buffer, length) =>
      (await handle.read(buffer, 0, length, null)).bytesRead)).rejects.toThrow('Artifact byte cache custody');
  });
});
it.each([-1, 0.5, NaN, Infinity, Number.MAX_SAFE_INTEGER + 1])('rejects invalid wire limits before touching the descriptor: %s', async value => {
  let reads = 0; const read = async () => { reads++; return 0; };
  await expect(readArtifactCacheWire(1, value, read)).rejects.toThrow('Artifact byte cache custody');
  await expect(readArtifactCacheWire(value, 1024, read)).rejects.toThrow('Artifact byte cache custody');
  expect(reads).toBe(0);
});
it('refuses over-policy snapshots before reading and permits an unchanged empty descriptor', async () => {
  let reads = 0;
  await expect(readArtifactCacheWire(1025, 1024, async () => { reads++; return 0; })).rejects.toThrow('Artifact byte cache custody');
  expect(reads).toBe(0);
  await fixture(Buffer.alloc(0), async (_path, handle) => {
    expect(await readArtifactCacheWire(0, 0, async (buffer, length) =>
      (await handle.read(buffer, 0, length, null)).bytesRead)).toEqual(Buffer.alloc(0));
  });
});
