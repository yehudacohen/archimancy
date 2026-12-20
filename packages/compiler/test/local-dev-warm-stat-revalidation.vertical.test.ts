import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, stat, symlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it } from 'vitest';
import { ArtifactWitnessSession, revalidateArtifactFileWitnesses } from '../src/bundling/artifact-build-witnesses.js';
import { captureCompilerExecutionFileSeal } from '../src/bundling/compiler-execution-file-seal.js';
import { captureLocalDevExternalFootprint } from '../src/pipeline/local-dev-external-footprint.js';

const roots: string[] = [];
const sha = (text: string) => `sha256:${createHash('sha256').update(text).digest('hex')}`;

afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

it('revalidates unchanged witness snapshots and still detects utimes tamper and symlink swaps', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-witness-stat-'));
  roots.push(root);
  await chmod(root, 0o700);
  const file = join(root, 'input.mjs');
  const other = join(root, 'other.mjs');
  const originalText = 'export const value = 1001;\n';
  await writeFile(file, originalText, { mode: 0o600 });
  await writeFile(other, originalText, { mode: 0o600 });

  const session = new ArtifactWitnessSession();
  session.file(file, originalText);
  const snapshot = session.snapshot();

  // First call populates verified BigIntStats; second exercises the fast path.
  expect(await revalidateArtifactFileWitnesses(snapshot)).toBeUndefined();
  expect(await revalidateArtifactFileWitnesses(snapshot)).toBeUndefined();

  // Same-size overwrite with restored mtime still changes ctimeNs -> rejected.
  const originalStat = await stat(file);
  await writeFile(file, originalText.replace('1001', '2002'), { mode: 0o600 });
  await utimes(file, originalStat.atime, originalStat.mtime);
  expect(await revalidateArtifactFileWitnesses(snapshot)).toBe('input-changed');

  // Restoring bytes as a symlink to another file is rejected as symlink-changed.
  await rm(file);
  await symlink(other, file);
  expect(await revalidateArtifactFileWitnesses(snapshot)).toBe('symlink-changed');
});

it('revalidates unchanged external footprints and still detects utimes tamper and directory swaps', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-ext-stat-'));
  roots.push(root);
  await chmod(root, 0o700);
  const dir = join(root, 'pkg');
  await mkdir(dir, { mode: 0o700 });
  const file = join(dir, 'mod.mjs');
  const originalText = 'export const neutral = "aaaa";\n';
  await writeFile(file, originalText, { mode: 0o600 });
  const imports = [{ path: file, kind: 'import-statement', external: true }] as const;
  const owner = await captureLocalDevExternalFootprint(imports, { allowedRoots: [root], timeoutMs: 10_000 });
  try {
    await owner.assertCurrent(imports);
    await owner.assertCurrent(imports);

    const before = await stat(file);
    await writeFile(file, originalText.replace('aaaa', 'bbbb'), { mode: 0o600 });
    await utimes(file, before.atime, before.mtime);
    await expect(owner.assertCurrent(imports)).rejects.toThrow('check=file-currentness');
  } finally {
    await owner.close();
  }
});

it('revalidates compiler execution file seals with directory canonicality and still rejects tamper', async () => {
  const root = await mkdtemp(join(tmpdir(), 'neutral-seal-dir-'));
  roots.push(root);
  await chmod(root, 0o700);
  const sub = join(root, 'dist');
  await mkdir(sub, { mode: 0o700 });
  const file = join(sub, 'entry.js');
  const bytes = 'export const ok = 1111;\n';
  await writeFile(file, bytes, { mode: 0o600 });
  const manifest = {
    schema: 'compiler-execution-files/v1',
    layoutDigest: sha('neutral-layout'),
    files: [{ path: 'dist/entry.js', bytes: Buffer.byteLength(bytes), sha256: sha(bytes), module: true }],
  };
  const seal = await captureCompilerExecutionFileSeal(root, manifest);
  try {
    const digest = seal.observation().digest;
    expect(await seal.assertCurrent()).toBe(digest);
    expect(await seal.assertCurrent()).toBe(digest);

    const before = await stat(file);
    const content = await readFile(file, 'utf8');
    await writeFile(file, content.replace('1111', '2222'), { mode: 0o600 });
    await utimes(file, before.atime, before.mtime);
    await expect(seal.assertCurrent()).rejects.toThrow('check=changed');
  } finally {
    await seal.close();
  }
});
