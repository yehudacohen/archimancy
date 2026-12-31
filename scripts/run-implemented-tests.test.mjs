import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  calculateShardRange,
  COMPILER_INTEGRATION_EXCLUDES,
  COMPILER_INTEGRATION_SCRIPTS,
  parseCompilerSuiteGroupConfig,
  parseShardConfig,
  resolveAffectedPackageTargets,
  selectCompilerSuiteScripts,
} from './run-implemented-tests.mjs';

const COMPILER_INTEGRATION_EXCLUDE_SET = new Set(COMPILER_INTEGRATION_EXCLUDES);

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
      if (COMPILER_INTEGRATION_EXCLUDE_SET.has(relPath)) continue;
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
  assert.equal(defaults.maxOldSpaceSizeMb, 8_192);

  const twoWorkers = parseShardConfig({ ARCHIMANCY_TEST_MAX_WORKERS: '2' });
  assert.equal(twoWorkers.workers, 2);
  assert.equal(twoWorkers.maxOldSpaceSizeMb, 8_192);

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

test('compiler suite group config partitions all 6 compiler integration scripts exhaustively and fails closed', () => {
  assert.equal(parseCompilerSuiteGroupConfig({}), undefined);
  assert.deepEqual(selectCompilerSuiteScripts(undefined), [...COMPILER_INTEGRATION_SCRIPTS]);
  assert.equal(COMPILER_INTEGRATION_SCRIPTS.length, 6);

  assert.deepEqual(
    parseCompilerSuiteGroupConfig({ ARCHIMANCY_COMPILER_SUITE_GROUP: '1' }),
    { group: 1, groups: 2 },
  );
  assert.deepEqual(
    parseCompilerSuiteGroupConfig({ ARCHIMANCY_COMPILER_SUITE_GROUP: '3', ARCHIMANCY_COMPILER_SUITE_GROUPS: '3' }),
    { group: 3, groups: 3 },
  );
  assert.throws(
    () => parseCompilerSuiteGroupConfig({ ARCHIMANCY_COMPILER_SUITE_GROUPS: '2' }),
    /ARCHIMANCY_COMPILER_SUITE_GROUP must be set/u,
  );
  assert.throws(
    () => parseCompilerSuiteGroupConfig({ ARCHIMANCY_COMPILER_SUITE_GROUP: '3', ARCHIMANCY_COMPILER_SUITE_GROUPS: '2' }),
    /between 1 and 2/u,
  );
  assert.throws(
    () => parseCompilerSuiteGroupConfig({ ARCHIMANCY_COMPILER_SUITE_GROUP: '1', ARCHIMANCY_COMPILER_SUITE_GROUPS: '7' }),
    /between 1 and 6/u,
  );

  for (const groups of [2, 3]) {
    const seen = new Set();
    const union = [];
    for (let group = 1; group <= groups; group += 1) {
      const selected = selectCompilerSuiteScripts({ group, groups });
      assert.ok(selected.length > 0);
      for (const script of selected) {
        assert.equal(seen.has(script), false, `duplicate script ${script} in group ${group}/${groups}`);
        seen.add(script);
        union.push(script);
      }
    }
    assert.deepEqual(union.sort(), [...COMPILER_INTEGRATION_SCRIPTS].sort());
  }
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
  for (const totalShards of [6, 8, 12, 32]) {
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

test('6-shard, 12-shard, and 16-shard unions cover 100% of implemented repository test files with zero duplicates', () => {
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

  for (const totalShards of [6, 12, 16]) {
    const union = [];
    const unique = new Set();
    for (let index = 1; index <= totalShards; index += 1) {
      const [start, end] = calculateShardRange(ordered.length, index, totalShards);
      for (const file of ordered.slice(start, end)) {
        assert.equal(unique.has(file), false, `duplicate file across ${totalShards} shards: ${file}`);
        unique.add(file);
        union.push(file);
      }
    }

    assert.equal(union.length, files.length, `expected full coverage across ${totalShards} shards`);
    assert.deepEqual([...unique].sort(), files);
  }
});
