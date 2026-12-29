import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  buildPublishLayers,
  isTransientNpmError,
  parsePublishConcurrency,
  publishLayers,
  runWithConcurrency,
} from './publish-packages.mjs';
import { publicPublishOrderDirectories } from './publishable-packages.mjs';

test('parsePublishConcurrency enforces safe bounded integers (1..6, default 4)', () => {
  assert.equal(parsePublishConcurrency(undefined), 4);
  assert.equal(parsePublishConcurrency(''), 4);
  assert.equal(parsePublishConcurrency('  '), 4);
  assert.equal(parsePublishConcurrency('1'), 1);
  assert.equal(parsePublishConcurrency('6'), 6);
  for (const invalid of ['0', '7', '-1', '2.5', 'abc']) {
    assert.throws(() => parsePublishConcurrency(invalid), /ARCHIMANCY_NPM_PUBLISH_CONCURRENCY/u);
  }
});

test('isTransientNpmError retries 429/5xx/network errors and fails fast on permanent errors', () => {
  for (const transient of [
    'npm error code E429',
    'npm error 429 Too Many Requests',
    'npm error code E503',
    'npm error 502 Bad Gateway',
    'npm error status code 504',
    'request failed, reason: socket hang up',
    'ECONNRESET',
    'ETIMEDOUT',
    'EAI_AGAIN',
    'TypeError: fetch failed',
  ]) {
    assert.equal(isTransientNpmError(transient), true, `expected transient for: ${transient}`);
  }
  for (const permanent of [
    'npm error code E403',
    'npm error code E401',
    'npm error code E404',
    'npm error code E409',
    'npm error code E422',
    'npm error code EPUBLISHCONFLICT',
    'You cannot publish over the previously published versions: 0.1.14.',
    'PUBLIC_PUBLICATION_PRIVATE_PACKAGE_FORBIDDEN',
  ]) {
    assert.equal(isTransientNpmError(permanent), false, `expected permanent for: ${permanent}`);
  }
});

test('buildPublishLayers groups all 79 publishable packages into acyclic dependency layers', () => {
  const entries = publicPublishOrderDirectories.map((packageDir) => ({
    packageDir,
    manifest: JSON.parse(readFileSync(`${packageDir}/package.json`, 'utf8')),
  }));
  const layers = buildPublishLayers(entries);
  assert.ok(layers.length >= 2 && layers.length < entries.length, 'expected parallelizable multi-package layers');

  const layerOfDir = new Map();
  const seen = [];
  for (let layerIndex = 0; layerIndex < layers.length; layerIndex += 1) {
    for (const dir of layers[layerIndex]) {
      assert.equal(layerOfDir.has(dir), false, `duplicate package in layers: ${dir}`);
      layerOfDir.set(dir, layerIndex);
      seen.push(dir);
    }
  }
  assert.equal(seen.length, entries.length);

  const nameToDir = new Map(entries.map((entry) => [entry.manifest.name, entry.packageDir]));
  for (const entry of entries) {
    const pkgLayer = layerOfDir.get(entry.packageDir);
    const peerMeta = entry.manifest.peerDependenciesMeta ?? {};
    for (const [sectionName, section] of [
      ['dependencies', entry.manifest.dependencies],
      ['optionalDependencies', entry.manifest.optionalDependencies],
      ['peerDependencies', entry.manifest.peerDependencies],
    ]) {
      if (!section) continue;
      for (const depName of Object.keys(section)) {
        if (sectionName === 'peerDependencies' && peerMeta[depName]?.optional === true) continue;
        const depDir = nameToDir.get(depName);
        if (!depDir || depDir === entry.packageDir) continue;
        const depLayer = layerOfDir.get(depDir);
        assert.ok(
          depLayer < pkgLayer,
          `dependency inversion: ${entry.packageDir} (layer ${pkgLayer}) depends on ${depDir} (layer ${depLayer})`,
        );
      }
    }
  }
});

test('buildPublishLayers fails closed on a mandatory dependency cycle', () => {
  assert.throws(
    () =>
      buildPublishLayers([
        { packageDir: 'packages/a', manifest: { name: '@archimancy/a', dependencies: { '@archimancy/b': '1.0.0' } } },
        { packageDir: 'packages/b', manifest: { name: '@archimancy/b', dependencies: { '@archimancy/a': '1.0.0' } } },
      ]),
    /PUBLISH_LAYER_CYCLE/u,
  );
});

test('runWithConcurrency enforces bounded in-flight concurrency', async () => {
  let active = 0;
  let peak = 0;
  const results = await runWithConcurrency([1, 2, 3, 4, 5, 6, 7], 3, async (item) => {
    active += 1;
    peak = Math.max(peak, active);
    await new Promise((done) => setTimeout(done, 10));
    active -= 1;
    return item * 2;
  });
  assert.ok(peak <= 3 && peak >= 2, `expected bounded concurrency <= 3, saw peak ${peak}`);
  assert.deepEqual(results, [2, 4, 6, 8, 10, 12, 14]);
});

test('publishLayers retries transient errors, skips matching already-published packages, and stops before next layer on failure', async () => {
  const attemptsByDir = new Map();
  const startedDirs = [];
  const delays = [];

  const layers = [['packages/a', 'packages/b'], ['packages/c']];
  const planByDir = new Map([
    ['packages/a', { packageDir: 'packages/a', action: 'skip', identity: { name: '@archimancy/a', version: '1.0.0' } }],
    ['packages/b', { packageDir: 'packages/b', action: 'publish' }],
    ['packages/c', { packageDir: 'packages/c', action: 'publish' }],
  ]);

  const okResults = await publishLayers(
    layers,
    planByDir,
    async (dir) => {
      startedDirs.push(dir);
      const attempt = (attemptsByDir.get(dir) ?? 0) + 1;
      attemptsByDir.set(dir, attempt);
      if (dir === 'packages/b' && attempt === 1) {
        return { packageDir: dir, status: 'failed', stdout: '', stderr: 'npm error code E429\nToo Many Requests' };
      }
      return { packageDir: dir, status: 'passed', stdout: 'ok', stderr: '' };
    },
    { concurrency: 2, maxAttempts: 3, baseDelayMs: 100, random: () => 0, sleep: async (ms) => { delays.push(ms); } },
  );

  assert.equal(okResults.every((result) => result.status === 'passed'), true);
  assert.deepEqual(attemptsByDir.get('packages/b'), 2);
  assert.deepEqual(delays, [100]);
  assert.equal(startedDirs.includes('packages/a'), false);
  assert.equal(startedDirs.includes('packages/c'), true);

  // Permanent failure in layer 0 must NOT retry and must NOT start layer 1.
  const permStarted = [];
  const permResults = await publishLayers(
    [['packages/b'], ['packages/c']],
    planByDir,
    async (dir) => {
      permStarted.push(dir);
      return { packageDir: dir, status: 'failed', stdout: '', stderr: 'npm error code E403\nForbidden' };
    },
    { concurrency: 2, maxAttempts: 3, baseDelayMs: 100, random: () => 0, sleep: async () => {} },
  );
  assert.deepEqual(permStarted, ['packages/b']);
  assert.equal(permResults.length, 1);
  assert.equal(permResults[0]?.status, 'failed');
  assert.equal(permResults[0]?.attempts, 1);
});
