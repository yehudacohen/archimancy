import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { expect, expectTypeOf, it } from 'vitest';
import { packRetainedRuntimeModule, recoverRetainedRuntimeMember, type RetainedRuntimeModule } from '../src/retained-runtime-module.js';

it('retains a standalone digest-pinned ESM workload and its exact recoverable source map offline', async () => {
  type WithMap = Extract<RetainedRuntimeModule, { readonly packedSourceMapPath: string }>;
  type WithoutMap = Extract<RetainedRuntimeModule, { readonly packedSourceMapPath?: undefined }>;
  expectTypeOf<WithMap['sourceMapBytes']>().toEqualTypeOf<number>();
  expectTypeOf<WithMap['sourceMapDigest']>().toEqualTypeOf<string>();
  expectTypeOf<WithoutMap['sourceMapBytes']>().toEqualTypeOf<undefined>();
  expectTypeOf<WithoutMap['sourceMapDigest']>().toEqualTypeOf<undefined>();
  const root = await mkdtemp(join(tmpdir(), 'archimancy-retained-runtime-'));
  try {
    const sourcePath = join(root, 'worker.mjs');
    const source = `import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);
console.log('owned:' + require('node:path').basename(import.meta.url));\n/*${'shared-runtime-semantic-source '.repeat(4000)}*/\n`;
    const sourceMapPath = `${sourcePath}.map`;
    const map = JSON.stringify({ version: 3, sources: ['worker.generated.ts'], names: [], mappings: '' });
    const digest = `sha256:${createHash('sha256').update(source).digest('hex')}`;
    const mapDigest = `sha256:${createHash('sha256').update(map).digest('hex')}`;
    await writeFile(sourcePath, source);
    await writeFile(sourceMapPath, map);
    const packed = await packRetainedRuntimeModule(sourcePath, digest, sourceMapPath);
    const packedMapPath = packed.packedSourceMapPath;
    if (packedMapPath === undefined) throw new Error('Expected the declared source map to be packed.');
    expect((await readdir(root)).sort()).toEqual(['worker.mjs', 'worker.mjs.gz', 'worker.mjs.map.gz']);
    expect((await readFile(sourcePath, 'utf8')).length).toBeLessThan(source.length / 2);
    expect(await recoverRetainedRuntimeMember(packed.payloadPath, Buffer.byteLength(source), digest)).toEqual(Buffer.from(source));
    expect(await recoverRetainedRuntimeMember(packedMapPath, Buffer.byteLength(map), mapDigest)).toEqual(Buffer.from(map));
    for (let i = 0; i < 3; i++) {
      expect(execFileSync(process.execPath, [sourcePath], { encoding: 'utf8' }).trim()).toBe('owned:worker.mjs.unpacked');
    }
    const bytes = await readFile(packed.payloadPath);
    await writeFile(packed.payloadPath, gzipSync(source.replace('owned:', 'other:')));
    expect(() => execFileSync(process.execPath, [sourcePath], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).toThrow('RETAINED_RUNTIME_DIGEST_MISMATCH');
    await writeFile(packed.payloadPath, bytes);
    const packedMap = await readFile(packedMapPath);
    await writeFile(packedMapPath, gzipSync(map.replace('worker.generated.ts', 'worker.generated.js')));
    // The map is decoded only on demand: without source maps enabled, startup
    // never reads it; with them enabled it is still digest-checked.
    expect(execFileSync(process.execPath, [sourcePath], { encoding: 'utf8' }).trim()).toBe('owned:worker.mjs.unpacked');
    expect(() => execFileSync(process.execPath, ['--enable-source-maps', sourcePath], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).toThrow('RETAINED_RUNTIME_DIGEST_MISMATCH');
    await rm(packedMapPath);
    expect(execFileSync(process.execPath, [sourcePath], { encoding: 'utf8' }).trim()).toBe('owned:worker.mjs.unpacked');
    await writeFile(packedMapPath, packedMap);
    expect(execFileSync(process.execPath, ['--enable-source-maps', sourcePath], { encoding: 'utf8' }).trim()).toBe('owned:worker.mjs.unpacked');
    await writeFile(packed.payloadPath, bytes.subarray(0, Math.floor(bytes.length / 2)));
    expect(() => execFileSync(process.execPath, [sourcePath], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })).toThrow();
    await expect(recoverRetainedRuntimeMember(packed.payloadPath, Buffer.byteLength(source), digest)).rejects.toThrow();
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

it('replaces stale retained payload and map after a generated workload is rebuilt', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-retained-runtime-retry-'));
  try {
    const sourcePath = join(root, 'agent.mjs');
    const sourceMapPath = `${sourcePath}.map`;
    const first = "console.log('first');\n";
    const second = "console.log('second');\n";
    const digest = (value: string) => `sha256:${createHash('sha256').update(value).digest('hex')}`;
    await writeFile(sourcePath, first);
    await writeFile(sourceMapPath, '{"version":3,"sources":["first.ts"]}');
    await packRetainedRuntimeModule(sourcePath, digest(first), sourceMapPath);
    // A failed retained compile can leave both packed members and a historical
    // fixed-name staging file before the next source generation completes.
    await writeFile(`${sourcePath}.pack-tmp`, 'stale staging bytes');
    await writeFile(sourcePath, second);
    await writeFile(sourceMapPath, '{"version":3,"sources":["second.ts"]}');
    const packed = await packRetainedRuntimeModule(sourcePath, digest(second), sourceMapPath);
    if (!packed.packedSourceMapPath || packed.sourceMapBytes === undefined || !packed.sourceMapDigest) {
      throw new Error('Missing retained source map');
    }
    expect(await recoverRetainedRuntimeMember(packed.payloadPath, Buffer.byteLength(second), digest(second)))
      .toEqual(Buffer.from(second));
    expect(await recoverRetainedRuntimeMember(packed.packedSourceMapPath, packed.sourceMapBytes, packed.sourceMapDigest))
      .toEqual(Buffer.from('{"version":3,"sources":["second.ts"]}'));
    expect(execFileSync(process.execPath, [sourcePath], { encoding: 'utf8' }).trim()).toBe('second');
    expect(await readFile(`${sourcePath}.pack-tmp`, 'utf8')).toBe('stale staging bytes');
    expect((await readdir(root)).some(name => name.includes('.replace-'))).toBe(false);
  } finally { await rm(root, { recursive: true, force: true }); }
});

it('rejects a stale packed symlink before replacing retained runtime bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-retained-runtime-symlink-'));
  try {
    const sourcePath = join(root, 'agent.mjs');
    const source = "console.log('owned');\n";
    const outside = join(root, 'outside');
    await writeFile(sourcePath, source);
    await writeFile(outside, 'preserved');
    await symlink(outside, `${sourcePath}.gz`);
    const digest = `sha256:${createHash('sha256').update(source).digest('hex')}`;
    await expect(packRetainedRuntimeModule(sourcePath, digest)).rejects.toThrow('RETAINED_GENERATED_TARGET_INVALID');
    expect(await readFile(sourcePath, 'utf8')).toBe(source);
    expect(await readFile(outside, 'utf8')).toBe('preserved');
  } finally { await rm(root, { recursive: true, force: true }); }
});
