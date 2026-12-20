import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { createTypecheckResultCache, defaultTypecheckCacheDirectory, listedTypeScriptFiles } from './typecheck-result-cache.mjs';

function workspace() {
  const base = mkdtempSync(join(tmpdir(), 'archimancy-typecheck-cache-'));
  const root = join(base, 'checkout'), directory = join(base, 'cache');
  mkdirSync(join(root, 'packages', 'a', 'src'), { recursive: true });
  mkdirSync(join(root, 'node_modules', 'lib'), { recursive: true });
  writeFileSync(join(root, 'packages', 'a', 'src', 'index.ts'), 'export const a = 1;\n');
  writeFileSync(join(root, 'packages', 'a', 'src', 'helper.ts'), 'export const b = 2;\n');
  writeFileSync(join(root, 'node_modules', 'lib', 'index.d.ts'), 'export declare const c: number;\n');
  const listed = [join(root, 'packages', 'a', 'src', 'index.ts'), join(root, 'packages', 'a', 'src', 'helper.ts'),
    join(root, 'node_modules', 'lib', 'index.d.ts')];
  return { base, root, directory, listed };
}

test('a recorded passing unit hits only while every input it read is unchanged', () => {
  const { base, root, directory, listed } = workspace();
  try {
    const fresh = () => createTypecheckResultCache({ root, directory });
    const key = fresh().key({ unit: 'package:a', lock: 'one' });
    assert.equal(fresh().hit(key), false, 'nothing recorded yet');
    assert.equal(fresh().record(key, listed), true);
    assert.equal(fresh().hit(key), true, 'unchanged inputs hit');
    assert.notEqual(fresh().key({ unit: 'package:a', lock: 'two' }), key, 'a key input changes the key');

    writeFileSync(join(root, 'packages', 'a', 'src', 'helper.ts'), 'export const b = 3;\n');
    assert.equal(fresh().hit(key), false, 'an edited source misses');
    writeFileSync(join(root, 'packages', 'a', 'src', 'helper.ts'), 'export const b = 2;\n');
    assert.equal(fresh().hit(key), true, 'restored bytes hit again');

    writeFileSync(join(root, 'packages', 'a', 'src', 'shadow.ts'), 'export {};\n');
    assert.equal(fresh().hit(key), false, 'a new file beside a read source misses');
    rmSync(join(root, 'packages', 'a', 'src', 'shadow.ts'));
    assert.equal(fresh().hit(key), true);

    writeFileSync(join(root, 'node_modules', 'lib', 'index.d.ts'), 'export declare const c: string;\n');
    assert.equal(fresh().hit(key), false, 'a changed declaration dependency misses');
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});

test('entries are checkout-relative, so another checkout with the same bytes hits', () => {
  const first = workspace(), second = workspace();
  try {
    const key = createTypecheckResultCache({ root: first.root, directory: first.directory }).key({ unit: 'package:a' });
    createTypecheckResultCache({ root: first.root, directory: first.directory }).record(key, first.listed);
    assert.equal(createTypecheckResultCache({ root: second.root, directory: first.directory }).hit(key), true);
  } finally {
    rmSync(first.base, { recursive: true, force: true });
    rmSync(second.base, { recursive: true, force: true });
  }
});

test('a missing listed file is never recorded, and the cache can be turned off', () => {
  const { base, root, directory, listed } = workspace();
  try {
    const cache = createTypecheckResultCache({ root, directory });
    const key = cache.key({ unit: 'package:a' });
    assert.equal(cache.record(key, [...listed, join(root, 'packages', 'a', 'src', 'gone.ts')]), false);
    assert.equal(createTypecheckResultCache({ root, directory }).hit(key), false);
    assert.equal(defaultTypecheckCacheDirectory({ ARCHIMANCY_TYPECHECK_CACHE: 'off' }), undefined);
    assert.equal(defaultTypecheckCacheDirectory({ ARCHIMANCY_TYPECHECK_CACHE: '/x/y' }), '/x/y');
    assert.equal(defaultTypecheckCacheDirectory({ CI: 'true' }), undefined);
    assert.equal(defaultTypecheckCacheDirectory({ CI: 'true', ARCHIMANCY_TYPECHECK_CACHE: '/x/y' }), '/x/y');
    assert.deepEqual(listedTypeScriptFiles(`/a/b.ts\nsrc/x.ts(1,1): error TS1\n  /c/d.d.ts\n`), ['/a/b.ts', '/c/d.d.ts']);
  } finally {
    rmSync(base, { recursive: true, force: true });
  }
});
