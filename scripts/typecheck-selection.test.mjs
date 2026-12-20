import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { resolveTypecheckBaseRef, selectTypecheckUnits } from './typecheck-selection.mjs';

// a <- b <- c (c imports b, b imports a); d is independent; e imports d by relative path.
function workspace() {
  const root = mkdtempSync(join(tmpdir(), 'archimancy-typecheck-selection-'));
  const file = (path, text) => {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  };
  for (const name of ['a', 'b', 'c', 'd', 'e']) file(`packages/${name}/package.json`, `{"name":"@archimancy/${name}"}`);
  file('packages/a/src/index.ts', 'export const a = 1;\n');
  file('packages/b/src/index.ts', "import { a } from '@archimancy/a';\nexport const b = a;\n");
  file('packages/c/test/c.test.ts', "import { b } from '@archimancy/b/sub';\nexport const c = b;\n");
  file('packages/d/src/index.ts', 'export const d = 1;\n');
  file('packages/e/test/e.test.ts', "import { d } from '../../d/src/index.js';\nexport const e = d;\n");
  file('scripts/one.ts', '');
  file('scripts/two.ts', '');
  return root;
}
const select = (root, changed) => selectTypecheckUnits({ root, changedFiles: changed, scriptShardCount: 2 });

test('a changed package is checked together with its transitive dependents', () => {
  const root = workspace();
  try {
    const result = select(root, ['packages/a/src/index.ts']);
    assert.equal(result.full, undefined);
    assert.deepEqual(result.units.map(({ name }) => name), ['package:a', 'package:b', 'package:c']);
    assert.deepEqual(result.units.map(({ reason }) => reason), ['changed', 'depends on package:a', 'depends on package:a']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a relative import of another package source counts as a dependency', () => {
  const root = workspace();
  try {
    assert.deepEqual(select(root, ['packages/d/src/index.ts']).units.map(({ name }) => name), ['package:d', 'package:e']);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('root configuration, manifests, the lockfile and the runner force the full check', () => {
  const root = workspace();
  try {
    for (const path of ['tsconfig.json', 'tsconfig.build.json', 'packages/a/package.json', 'package.json', 'bun.lock', 'scripts/typecheck-workspace.mjs', 'scripts/typecheck-selection.mjs']) {
      const result = select(root, [path]);
      assert.match(result.full ?? '', new RegExp(path.replace(/[.]/g, '\\.')), path);
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('a changed script selects the shard that holds it, and no changes select nothing', () => {
  const root = workspace();
  try {
    assert.deepEqual(select(root, ['scripts/two.ts']).units.map(({ name }) => name), ['scripts:2']);
    assert.deepEqual(select(root, ['docs/readme.md', 'scripts/notes.md']), { units: [] });
    assert.deepEqual(select(root, []), { units: [] });
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('resolveTypecheckBaseRef prefers explicit ref, falls back across candidates, and returns undefined on a root commit', () => {
  const root = mkdtempSync(join(tmpdir(), 'archimancy-typecheck-base-'));
  const git = (...args) => execFileSync('git', args, { cwd: root, stdio: 'pipe' });
  try {
    git('init', '-b', 'topic');
    git('config', 'user.email', 'test@example.com');
    git('config', 'user.name', 'Test');
    writeFileSync(join(root, 'a.txt'), 'one\n');
    git('add', 'a.txt');
    git('commit', '-m', 'root');
    assert.equal(resolveTypecheckBaseRef(root, { envBaseRef: '' }), undefined);
    git('branch', 'main');
    writeFileSync(join(root, 'a.txt'), 'two\n');
    git('add', 'a.txt');
    git('commit', '-m', 'second');
    assert.equal(resolveTypecheckBaseRef(root, { envBaseRef: '' }), 'main');
    assert.equal(resolveTypecheckBaseRef(root, { envBaseRef: 'HEAD~1' }), 'HEAD~1');
    assert.equal(resolveTypecheckBaseRef(root, { envBaseRef: 'missing-ref' }), undefined);
    assert.equal(resolveTypecheckBaseRef(root, { envBaseRef: '', candidates: ['missing-a', 'HEAD~1'] }), 'HEAD~1');
  } finally { rmSync(root, { recursive: true, force: true }); }
});
