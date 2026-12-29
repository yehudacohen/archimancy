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

test('publishLayers recovers from committed-before-disconnect 503->403/EPUBLISHCONFLICT only when live integrity matches', async () => {
  const identity = { name: '@archimancy/example', version: '0.1.15', integrity: 'sha512-expected==' };
  const plan = new Map([['packages/example', { packageDir: 'packages/example', action: 'publish', identity }]]);

  // Matching live integrity recovers idempotently.
  let attempt = 0;
  const recovered = await publishLayers(
    [['packages/example']],
    plan,
    async (dir) => {
      attempt += 1;
      if (attempt === 1) {
        return { packageDir: dir, status: 'failed', stdout: '', stderr: 'npm error code E503\nService Unavailable' };
      }
      return { packageDir: dir, status: 'failed', stdout: '', stderr: 'npm error code EPUBLISHCONFLICT\nYou cannot publish over the previously published versions: 0.1.15.' };
    },
    {
      concurrency: 1,
      maxAttempts: 3,
      baseDelayMs: 1,
      random: () => 0,
      sleep: async () => {},
      verifyPublished: async () => 'sha512-expected==',
    },
  );
  assert.equal(recovered[0]?.status, 'passed');
  assert.equal(recovered[0]?.attempts, 2);
  assert.match(recovered[0]?.stdout ?? '', /Already published with matching integrity after retry/u);

  // Mismatched live integrity MUST fail closed.
  attempt = 0;
  const mismatched = await publishLayers(
    [['packages/example']],
    plan,
    async (dir) => {
      attempt += 1;
      if (attempt === 1) {
        return { packageDir: dir, status: 'failed', stdout: '', stderr: 'npm error code E503\nService Unavailable' };
      }
      return { packageDir: dir, status: 'failed', stdout: '', stderr: 'npm error code E403\nYou cannot publish over the previously published versions: 0.1.15.' };
    },
    {
      concurrency: 1,
      maxAttempts: 3,
      baseDelayMs: 1,
      random: () => 0,
      sleep: async () => {},
      verifyPublished: async () => 'sha512-DIFFERENT==',
    },
  );
  assert.equal(mismatched[0]?.status, 'failed');
  assert.equal(mismatched[0]?.attempts, 2);

  // Registry verification error on conflict also fails closed.
  attempt = 0;
  const verifyError = await publishLayers(
    [['packages/example']],
    plan,
    async (dir) => {
      attempt += 1;
      if (attempt === 1) {
        return { packageDir: dir, status: 'failed', stdout: '', stderr: 'npm error code E502\nBad Gateway' };
      }
      return { packageDir: dir, status: 'failed', stdout: '', stderr: 'npm error code EPUBLISHCONFLICT' };
    },
    {
      concurrency: 1,
      maxAttempts: 3,
      baseDelayMs: 1,
      random: () => 0,
      sleep: async () => {},
      verifyPublished: async () => { throw new Error('registry offline'); },
    },
  );
  assert.equal(verifyError[0]?.status, 'failed');
  assert.equal(verifyError[0]?.attempts, 2);
});

test('runWithConcurrency stops launching new items, drains in-flight siblings, and rethrows first error', async () => {
  const started = [];
  const finished = [];
  const boom = new Error('worker-boom');
  let unhandled = false;
  const onUnhandled = () => { unhandled = true; };
  process.once('unhandledRejection', onUnhandled);
  try {
    await assert.rejects(
      () =>
        runWithConcurrency([1, 2, 3, 4, 5], 2, async (item) => {
          started.push(item);
          if (item === 1) {
            await new Promise((done) => setTimeout(done, 10));
            throw boom;
          }
          await new Promise((done) => setTimeout(done, 30));
          finished.push(item);
          return item;
        }),
      (err) => err === boom,
    );
    assert.deepEqual(started, [1, 2]);
    assert.deepEqual(finished, [2]);
    assert.equal(unhandled, false);
  } finally {
    process.removeListener('unhandledRejection', onUnhandled);
  }
});
