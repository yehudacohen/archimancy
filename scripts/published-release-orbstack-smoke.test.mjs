import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import {
  installPublishedPackagesWithRetry,
  matchPublishedPackageETarget,
  waitForPublishedPackages,
} from './published-release-orbstack-smoke.mjs';

const installPackumentAccept = 'application/vnd.npm.install-v1+json';

function packumentResponse(versions, status = 200) {
  return new Response(JSON.stringify({ versions }), {
    status,
    headers: { 'content-type': installPackumentAccept },
  });
}

test('returns immediately when every install packument includes the requested version', async () => {
  const requestedUrls = [];
  const requestedHeaders = [];
  let sawAbortSignal = 0;
  let sleeps = 0;
  const result = await waitForPublishedPackages({
    packages: ['@archimancy/archimancy', '@archimancy/cli', 'create-archimancy'],
    version: '0.1.2',
    registry: 'https://registry.example.test/',
    pollIntervalMs: 1_000,
    timeoutMs: 10_000,
    fetchImpl: async (url, init) => {
      requestedUrls.push(String(url));
      requestedHeaders.push(init?.headers?.accept);
      if (init?.signal instanceof AbortSignal) sawAbortSignal += 1;
      return packumentResponse({ '0.1.2': {} });
    },
    sleepImpl: async () => {
      sleeps += 1;
    },
    log: () => {},
  });

  assert.equal(result.checked, 3);
  assert.equal(result.attempts, 1);
  assert.equal(sleeps, 0);
  assert.equal(sawAbortSignal, 3);
  assert.deepEqual(requestedHeaders, [
    installPackumentAccept,
    installPackumentAccept,
    installPackumentAccept,
  ]);
  assert.deepEqual(requestedUrls.sort(), [
    'https://registry.example.test/@archimancy%2Farchimancy',
    'https://registry.example.test/@archimancy%2Fcli',
    'https://registry.example.test/create-archimancy',
  ]);
});

test('retries HTTP 200 packuments missing the version, malformed JSON, 404, and network errors', async () => {
  const calls = new Map();
  let now = 0;
  const logs = [];
  const result = await waitForPublishedPackages({
    packages: ['@archimancy/core', '@archimancy/cli', '@archimancy/sdk'],
    version: '0.1.2',
    registry: 'https://registry.example.test',
    pollIntervalMs: 500,
    timeoutMs: 5_000,
    nowImpl: () => now,
    sleepImpl: async (ms) => {
      now += ms;
    },
    log: (message) => logs.push(message),
    fetchImpl: async (url) => {
      const key = String(url);
      const count = (calls.get(key) ?? 0) + 1;
      calls.set(key, count);
      if (key.includes('core') && count === 1) return packumentResponse({ '0.1.1': {} });
      if (key.includes('cli') && count === 1) throw new Error('socket hang up');
      if (key.includes('cli') && count === 2) return new Response('not found', { status: 404 });
      if (key.includes('sdk') && count === 1) return new Response('{broken-json', { status: 200 });
      return packumentResponse({ '0.1.1': {}, '0.1.2': {} });
    },
  });

  assert.equal(result.checked, 3);
  assert.equal(result.attempts, 3);
  assert.equal(result.elapsedMs, 1_000);
  assert.equal(logs.length, 2);
});

test('throws a clear timeout error listing exact missing packages and their last status', async () => {
  let now = 0;
  await assert.rejects(
    () => waitForPublishedPackages({
      packages: ['@archimancy/zeta', '@archimancy/alpha', '@archimancy/stale', '@archimancy/ok'],
      version: '0.1.2',
      registry: 'https://registry.example.test',
      pollIntervalMs: 500,
      timeoutMs: 1_000,
      nowImpl: () => now,
      sleepImpl: async (ms) => {
        now += ms;
      },
      log: () => {},
      fetchImpl: async (url) => {
        const key = String(url);
        if (key.includes('ok')) return packumentResponse({ '0.1.2': {} });
        if (key.includes('stale')) return packumentResponse({ '0.1.1': {} });
        if (key.includes('zeta')) throw new Error('ECONNRESET');
        return new Response('missing', { status: 404 });
      },
    }),
    (error) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Timed out after 1000ms \(3 attempt\(s\)\)/u);
      assert.match(error.message, /@archimancy\/alpha@0\.1\.2 \(HTTP 404\)/u);
      assert.match(error.message, /@archimancy\/stale@0\.1\.2 \(HTTP 200 \(missing 0\.1\.2 in install packument\)\)/u);
      assert.match(error.message, /@archimancy\/zeta@0\.1\.2 \(ECONNRESET\)/u);
      assert.doesNotMatch(error.message, /@archimancy\/ok/u);
      return true;
    },
  );
});

test('aborts stalled registry requests after requestTimeoutMs, cancels discarded bodies, and retries cleanly', async () => {
  let attempt = 0;
  let canceledBodies = 0;
  const result = await waitForPublishedPackages({
    packages: ['@archimancy/core'],
    version: '0.1.2',
    registry: 'https://registry.example.test',
    pollIntervalMs: 10,
    timeoutMs: 5_000,
    requestTimeoutMs: 25,
    sleepImpl: async () => {},
    log: () => {},
    fetchImpl: async (_url, init) => {
      attempt += 1;
      if (attempt === 1) {
        return new Promise((_resolve, reject) => {
          const keepAlive = setTimeout(() => {
            reject(new Error('test timed out before AbortSignal fired'));
          }, 1_000);
          init.signal.addEventListener('abort', () => {
            clearTimeout(keepAlive);
            reject(init.signal.reason ?? new Error('aborted'));
          }, { once: true });
        });
      }
      if (attempt === 2) {
        const body = new ReadableStream({
          cancel() {
            canceledBodies += 1;
          },
        });
        return new Response(body, { status: 503 });
      }
      return packumentResponse({ '0.1.2': {} });
    },
  });

  assert.equal(result.checked, 1);
  assert.equal(result.attempts, 3);
  assert.equal(canceledBodies, 1);
});

test('matchPublishedPackageETarget matches only exact just-published Archimancy packages', () => {
  assert.equal(
    matchPublishedPackageETarget(
      'npm error code ETARGET\nnpm error notarget No matching version found for @archimancy/compiler@0.1.7.\n',
      '0.1.7',
    ),
    '@archimancy/compiler@0.1.7',
  );
  assert.equal(
    matchPublishedPackageETarget(
      'npm error notarget No matching version found for create-archimancy@0.1.7',
      '0.1.7',
    ),
    'create-archimancy@0.1.7',
  );
  // Version prefix mismatch (0.1.7 vs 0.1.70), wrong version, third-party package, and non-ETARGET errors must not match.
  assert.equal(
    matchPublishedPackageETarget(
      'npm error code ETARGET\nnpm error notarget No matching version found for @archimancy/compiler@0.1.70.',
      '0.1.7',
    ),
    undefined,
  );
  assert.equal(
    matchPublishedPackageETarget(
      'npm error code ETARGET\nnpm error notarget No matching version found for @archimancy/compiler@0.1.6.',
      '0.1.7',
    ),
    undefined,
  );
  assert.equal(
    matchPublishedPackageETarget(
      'npm error code ETARGET\nnpm error notarget No matching version found for left-pad@0.1.7.',
      '0.1.7',
    ),
    undefined,
  );
  assert.equal(
    matchPublishedPackageETarget(
      'npm error code ERESOLVE\nNo matching version found for @archimancy/compiler@0.1.7.',
      '0.1.7',
    ),
    undefined,
  );
});

test('installPublishedPackagesWithRetry retries transient ETARGET for published packages and clears cache/state', async () => {
  const workDir = '/tmp/smoke-work';
  const npmCache = '/tmp/smoke-work/npm-cache';
  const removed = [];
  const sleeps = [];
  const logs = [];
  let calls = 0;

  const result = await installPublishedPackagesWithRetry({
    workDir,
    npmCache,
    version: '0.1.7',
    retryDelaysMs: [10_000, 20_000],
    rmImpl: async (target) => {
      removed.push(target);
    },
    sleepImpl: async (ms) => {
      sleeps.push(ms);
    },
    log: (message) => {
      logs.push(message);
    },
    runImpl: async () => {
      calls += 1;
      if (calls === 1) {
        throw new Error(
          'npm install failed (1):\nnpm error code ETARGET\nnpm error notarget No matching version found for @archimancy/compiler@0.1.7.',
        );
      }
      if (calls === 2) {
        throw new Error(
          'npm install failed (1):\nnpm error code ETARGET\nnpm error notarget No matching version found for create-archimancy@0.1.7.',
        );
      }
    },
  });

  assert.equal(result.attempts, 3);
  assert.deepEqual(sleeps, [10_000, 20_000]);
  assert.deepEqual(removed, [
    npmCache,
    join(workDir, 'node_modules'),
    join(workDir, 'package-lock.json'),
    npmCache,
    join(workDir, 'node_modules'),
    join(workDir, 'package-lock.json'),
  ]);
  assert.equal(logs.length, 2);
  assert.match(logs[0], /@archimancy\/compiler@0\.1\.7.*attempt 1\/3.*10000ms/u);
  assert.match(logs[1], /create-archimancy@0\.1\.7.*attempt 2\/3.*20000ms/u);
});

test('installPublishedPackagesWithRetry fails immediately on unrelated ETARGET and non-ETARGET errors', async () => {
  for (const errorMessage of [
    'npm install failed (1):\nnpm error code ETARGET\nnpm error notarget No matching version found for unrelated-pkg@0.1.7.',
    'npm install failed (1):\nnpm error code ETARGET\nnpm error notarget No matching version found for @archimancy/compiler@0.1.6.',
    'npm install failed (1):\nnpm error code ERESOLVE\nnpm error unable to resolve dependency tree',
    'npm install failed (1):\nSyntaxError: Unexpected token',
  ]) {
    let calls = 0;
    let sleeps = 0;
    let removals = 0;
    await assert.rejects(
      () => installPublishedPackagesWithRetry({
        workDir: '/tmp/smoke-work',
        npmCache: '/tmp/smoke-work/npm-cache',
        version: '0.1.7',
        retryDelaysMs: [10_000, 20_000],
        rmImpl: async () => {
          removals += 1;
        },
        sleepImpl: async () => {
          sleeps += 1;
        },
        log: () => {},
        runImpl: async () => {
          calls += 1;
          throw new Error(errorMessage);
        },
      }),
      (error) => error instanceof Error && error.message === errorMessage,
    );
    assert.equal(calls, 1);
    assert.equal(sleeps, 0);
    assert.equal(removals, 0);
  }
});

test('installPublishedPackagesWithRetry throws the final diagnostic error when retries are exhausted', async () => {
  let calls = 0;
  const sleeps = [];
  await assert.rejects(
    () => installPublishedPackagesWithRetry({
      workDir: '/tmp/smoke-work',
      npmCache: '/tmp/smoke-work/npm-cache',
      version: '0.1.7',
      retryDelaysMs: [10_000, 20_000],
      rmImpl: async () => {},
      sleepImpl: async (ms) => {
        sleeps.push(ms);
      },
      log: () => {},
      runImpl: async () => {
        calls += 1;
        throw new Error(
          `npm install failed (1) attempt ${calls}:\nnpm error code ETARGET\nnpm error notarget No matching version found for @archimancy/compiler@0.1.7.`,
        );
      },
    }),
    (error) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /attempt 3/u);
      assert.match(error.message, /@archimancy\/compiler@0\.1\.7/u);
      return true;
    },
  );
  assert.equal(calls, 3);
  assert.deepEqual(sleeps, [10_000, 20_000]);
});
