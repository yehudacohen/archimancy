import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import { sha256Hex } from '../src/serialization.js';

const execFileAsync = promisify(execFile);
const nativeDigest = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');

describe('portable deployment SHA-256', () => {
  it('matches independent digests at padding boundaries and for Unicode', () => {
    for (const length of [0, 1, 55, 56, 63, 64, 65, 119, 120, 127, 128, 129]) {
      expect(sha256Hex('a'.repeat(length))).toBe(nativeDigest('a'.repeat(length)));
    }
    for (const value of ['abc', 'é€😀', 'é€😀'.repeat(100), 'a'.repeat(1_000_000)]) {
      expect(sha256Hex(value)).toBe(nativeDigest(value));
    }
  });

  it('preserves historical lone-surrogate encoding instead of replacing it', () => {
    expect(sha256Hex('\ud800')).toBe(nativeDigest(new Uint8Array([0xed, 0xa0, 0x80])));
    expect(sha256Hex('\udfff')).toBe(nativeDigest(new Uint8Array([0xed, 0xbf, 0xbf])));
    expect(sha256Hex('a\ud800b')).toBe(nativeDigest(new Uint8Array([0x61, 0xed, 0xa0, 0x80, 0x62])));
  });

  it('hashes a large artifact under a constrained Node heap', async () => {
    const source = new URL('../src/serialization.ts', import.meta.url).href;
    const result = await execFileAsync(process.execPath, [
      '--max-old-space-size=96',
      '--experimental-strip-types',
      '--input-type=module',
      '--eval',
      `const { sha256Hex } = await import(process.argv[1]); console.log(sha256Hex('a'.repeat(16 * 1024 * 1024)));`,
      source,
    ], { env: { ...process.env, NODE_OPTIONS: '' }, timeout: 20_000 });
    expect(result.stdout.trim()).toBe(nativeDigest('a'.repeat(16 * 1024 * 1024)));
  }, 25_000);
});
