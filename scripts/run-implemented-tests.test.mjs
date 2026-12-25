import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  calculateShardRange,
  parseShardConfig,
  resolveAffectedPackageTargets,
} from './run-implemented-tests.mjs';

const COMPILER_INTEGRATION_EXCLUDES = new Set([
  'packages/compiler/test/application-workflows.vertical.test.ts',
  'packages/compiler/test/compiler-artifacts.vertical.test.ts',
  'packages/compiler/test/application-reactive.vertical.test.ts',
  'packages/compiler/test/selected-assembly-native-model.vertical.test.ts',
  'packages/compiler/test/application-http-query-profile.vertical.test.ts',
  'packages/compiler/test/application-http.vertical.test.ts',
  'packages/vite/test/vite.vertical.test.ts',
]);

function listShardedTestFiles(rootDir) {
  const results = [];
  function walk(dir) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name === 'node_modules' || entry.name === 'dist') continue;
      const fullPath = join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(fullPath);
        continue;
      }
      if (!/\.(?:proxy|vertical)\.test\.ts$/u.test(entry.name)) continue;
      const relPath = fullPath.slice(rootDir.length + 1).replace(/\\/gu, '/');
      if (relPath.startsWith('packages/internal-research/')) continue;
      if (COMPILER_INTEGRATION_EXCLUDES.has(relPath)) continue;
      results.push(relPath);
    }
  }
  walk(join(rootDir, 'packages'));
  return results.sort();
}

test('parseShardConfig preserves legacy defaults and validates single-slice CI shards', () => {
  const defaults = parseShardConfig({});
  assert.equal(defaults.shards, 32);
  assert.equal(defaults.startShard, 1);
  assert.equal(defaults.endShard, 32);
  assert.equal(defaults.workers, 1);

  const ciSlice = parseShardConfig({
    ARCHIMANCY_TEST_SHARDS: '6',
    ARCHIMANCY_TEST_START_SHARD: '4',
    ARCHIMANCY_TEST_END_SHARD: '4',
    ARCHIMANCY_TEST_SKIP_COMPILER_SUITES: '1',
    ARCHIMANCY_TEST_CONTINUE_ON_ERROR: '1',
    ARCHIMANCY_TEST_AFFECTED_PACKAGES: '*',
  });
  assert.equal(ciSlice.shards, 6);
  assert.equal(ciSlice.startShard, 4);
  assert.equal(ciSlice.endShard, 4);
  assert.equal(ciSlice.skipCompilerSuites, true);
  assert.equal(ciSlice.onlyCompilerSuites, false);
  assert.equal(ciSlice.continueOnError, true);

  assert.throws(
    () => parseShardConfig({ ARCHIMANCY_TEST_SHARDS: '6', ARCHIMANCY_TEST_START_SHARD: '5', ARCHIMANCY_TEST_END_SHARD: '4' }),
    /cannot exceed ARCHIMANCY_TEST_END_SHARD/u,
  );
  assert.throws(
    () => parseShardConfig({ ARCHIMANCY_TEST_SHARDS: '6', ARCHIMANCY_TEST_START_SHARD: '1', ARCHIMANCY_TEST_END_SHARD: '7' }),
    /cannot exceed ARCHIMANCY_TEST_SHARDS/u,
  );
  assert.throws(
    () => parseShardConfig({ ARCHIMANCY_TEST_SKIP_COMPILER_SUITES: '1', ARCHIMANCY_TEST_ONLY_COMPILER_SUITES: '1' }),
    /cannot both be set/u,
  );
});

test('resolveAffectedPackageTargets filters empty, wildcard, and unsafe package entries', () => {
  assert.equal(resolveAffectedPackageTargets(undefined), undefined);
  assert.equal(resolveAffectedPackageTargets('*'), undefined);
  assert.deepEqual(resolveAffectedPackageTargets('__none__'), []);
  assert.deepEqual(
    resolveAffectedPackageTargets('core, ../bad, react, core, missing', (relPath) => relPath !== 'packages/missing/test'),
    ['packages/core/test', 'packages/react/test'],
  );
});

test('calculateShardRange partitions every test file exactly once with zero duplicates or omissions', () => {
  for (const totalShards of [6, 8, 32]) {
    for (const fileCount of [0, 1, 5, 6, 7, 100, 1699]) {
      const seen = [];
      for (let index = 1; index <= totalShards; index += 1) {
        const [start, end] = calculateShardRange(fileCount, index, totalShards);
        assert.ok(start >= 0 && start <= end && end <= fileCount);
        for (let i = start; i < end; i += 1) {
          seen.push(i);
        }
      }
      assert.equal(seen.length, fileCount, `expected full count for ${fileCount} across ${totalShards} shards`);
      assert.deepEqual(seen, Array.from({ length: fileCount }, (_, i) => i));
    }
  }
});

test('6-shard union covers 100% of implemented repository test files with zero duplicates', () => {
  const repoRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
  const files = listShardedTestFiles(repoRoot);
  assert.ok(files.length > 0, 'expected implemented test files in packages/');

  // Mirrors Vitest BaseSequencer.shard sorting by sha1 of root-relative spec path.
  const ordered = files
    .map((file) => ({
      file,
      hash: createHash('sha1').update(`/${file}`).digest('hex'),
    }))
    .sort((a, b) => (a.hash < b.hash ? -1 : a.hash > b.hash ? 1 : 0))
    .map((entry) => entry.file);

  const union = [];
  const unique = new Set();
  for (let index = 1; index <= 6; index += 1) {
    const [start, end] = calculateShardRange(ordered.length, index, 6);
    for (const file of ordered.slice(start, end)) {
      assert.equal(unique.has(file), false, `duplicate file across shards: ${file}`);
      unique.add(file);
      union.push(file);
    }
  }

  assert.equal(union.length, files.length);
  assert.deepEqual([...unique].sort(), files);
});
