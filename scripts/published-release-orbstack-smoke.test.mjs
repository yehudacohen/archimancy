import assert from 'node:assert/strict';
import test from 'node:test';
import { join } from 'node:path';
import {
  installPublishedPackagesWithRetry,
  matchPublishedPackageE404,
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

test('matchPublishedPackageE404 matches only exact just-published Archimancy tarball 404s', () => {
  assert.equal(
    matchPublishedPackageE404(
      'npm error 404 Not Found - GET https://registry.npmjs.org/@archimancy/deployment-alchemy/-/deployment-alchemy-0.1.19.tgz - Not found',
      '0.1.19',
    ),
    '@archimancy/deployment-alchemy@0.1.19',
  );
  assert.equal(
    matchPublishedPackageE404(
      'npm error code E404\nnpm error 404 Not Found - GET https://registry.npmjs.org/@archimancy%2Fcli/-/cli-0.1.19.tgz',
      '0.1.19',
    ),
    '@archimancy/cli@0.1.19',
  );
  assert.equal(
    matchPublishedPackageE404(
      'npm error 404 Not Found - GET https://registry.npmjs.org/create-archimancy/-/create-archimancy-0.1.19.tgz - Not found',
      '0.1.19',
    ),
    'create-archimancy@0.1.19',
  );
  // Reject version prefix mismatch, wrong version, mismatched filename, third-party package, and non-404 errors.
  assert.equal(
    matchPublishedPackageE404(
      'npm error 404 Not Found - GET https://registry.npmjs.org/@archimancy/cli/-/cli-0.1.190.tgz - Not found',
      '0.1.19',
    ),
    undefined,
  );
  assert.equal(
    matchPublishedPackageE404(
      'npm error 404 Not Found - GET https://registry.npmjs.org/@archimancy/cli/-/cli-0.1.18.tgz - Not found',
      '0.1.19',
    ),
    undefined,
  );
  assert.equal(
    matchPublishedPackageE404(
      'npm error 404 Not Found - GET https://registry.npmjs.org/@archimancy/cli/-/other-0.1.19.tgz - Not found',
      '0.1.19',
    ),
    undefined,
  );
  assert.equal(
    matchPublishedPackageE404(
      'npm error 404 Not Found - GET https://registry.npmjs.org/left-pad/-/left-pad-0.1.19.tgz - Not found',
      '0.1.19',
    ),
    undefined,
  );
  assert.equal(
    matchPublishedPackageE404(
      'npm error 500 Internal Server Error - GET https://registry.npmjs.org/@archimancy/cli/-/cli-0.1.19.tgz',
      '0.1.19',
    ),
    undefined,
  );
});

test('installPublishedPackagesWithRetry retries transient E404 tarball failures and fails cleanly when exhausted or unrelated', async () => {
  const workDir = '/tmp/smoke-work';
  const npmCache = '/tmp/smoke-work/npm-cache';
  const sleeps = [];
  const logs = [];
  let calls = 0;

  const result = await installPublishedPackagesWithRetry({
    workDir,
    npmCache,
    version: '0.1.19',
    retryDelaysMs: [5_000, 10_000],
    rmImpl: async () => {},
    sleepImpl: async (ms) => {
      sleeps.push(ms);
    },
    log: (message) => logs.push(message),
    runImpl: async () => {
      calls += 1;
      if (calls === 1) {
        throw new Error(
          'npm error 404 Not Found - GET https://registry.npmjs.org/@archimancy/deployment-alchemy/-/deployment-alchemy-0.1.19.tgz - Not found',
        );
      }
    },
  });

  assert.equal(result.attempts, 2);
  assert.deepEqual(sleeps, [5_000]);
  assert.match(logs[0], /transient E404 for @archimancy\/deployment-alchemy@0\.1\.19/u);

  let exhaustedCalls = 0;
  await assert.rejects(
    () => installPublishedPackagesWithRetry({
      workDir,
      npmCache,
      version: '0.1.19',
      retryDelaysMs: [1_000],
      rmImpl: async () => {},
      sleepImpl: async () => {},
      log: () => {},
      runImpl: async () => {
        exhaustedCalls += 1;
        throw new Error(
          'npm error 404 Not Found - GET https://registry.npmjs.org/@archimancy/deployment-alchemy/-/deployment-alchemy-0.1.19.tgz - Not found',
        );
      },
    }),
    /deployment-alchemy-0\.1\.19\.tgz/u,
  );
  assert.equal(exhaustedCalls, 2);

  let unrelatedCalls = 0;
  await assert.rejects(
    () => installPublishedPackagesWithRetry({
      workDir,
      npmCache,
      version: '0.1.19',
      retryDelaysMs: [1_000],
      rmImpl: async () => {},
      sleepImpl: async () => {},
      log: () => {},
      runImpl: async () => {
        unrelatedCalls += 1;
        throw new Error(
          'npm error 404 Not Found - GET https://registry.npmjs.org/unrelated-pkg/-/unrelated-pkg-0.1.19.tgz - Not found',
        );
      },
    }),
    /unrelated-pkg/u,
  );
  assert.equal(unrelatedCalls, 1);
});

test('waitForPublishedPackages probes tarball URLs, retries transient 404, and falls back to Range GET on 405', async () => {
  const methods = [];
  let tarballAttempts = 0;
  let canceledBodies = 0;
  const tarballUrl = 'https://registry.example.test/@archimancy/core/-/core-0.1.19.tgz';
  const result = await waitForPublishedPackages({
    packages: ['@archimancy/core'],
    version: '0.1.19',
    registry: 'https://registry.example.test',
    pollIntervalMs: 10,
    timeoutMs: 5_000,
    sleepImpl: async () => {},
    log: () => {},
    fetchImpl: async (url, init) => {
      if (String(url) === tarballUrl) {
        methods.push(init?.method);
        tarballAttempts += 1;
        const body = new ReadableStream({
          cancel() {
            canceledBodies += 1;
          },
        });
        if (tarballAttempts === 1) return new Response(body, { status: 404 });
        if (tarballAttempts === 2) return new Response(body, { status: 405 });
        assert.equal(init?.headers?.range, 'bytes=0-0');
        return new Response(body, { status: 206 });
      }
      return packumentResponse({ '0.1.19': { dist: { tarball: tarballUrl } } });
    },
  });

  assert.equal(result.checked, 1);
  assert.equal(result.attempts, 2);
  assert.deepEqual(methods, ['HEAD', 'HEAD', 'GET']);
  assert.equal(canceledBodies, 3);
});

test('waitForPublishedPackages retries transient tarball 429 and 5xx responses cleanly', async () => {
  const tarballUrl = 'https://registry.example.test/@archimancy/core/-/core-0.1.19.tgz';
  const statuses = [429, 502, 503, 500];
  let tarballAttempts = 0;
  let canceledBodies = 0;
  const result = await waitForPublishedPackages({
    packages: ['@archimancy/core'],
    version: '0.1.19',
    registry: 'https://registry.example.test',
    pollIntervalMs: 10,
    timeoutMs: 5_000,
    sleepImpl: async () => {},
    log: () => {},
    fetchImpl: async (url) => {
      if (String(url) === tarballUrl) {
        const status = statuses[tarballAttempts] ?? 200;
        tarballAttempts += 1;
        return new Response(
          new ReadableStream({
            cancel() {
              canceledBodies += 1;
            },
          }),
          { status },
        );
      }
      return packumentResponse({ '0.1.19': { dist: { tarball: tarballUrl } } });
    },
  });

  assert.equal(result.checked, 1);
  assert.equal(result.attempts, 5);
  assert.equal(tarballAttempts, 5);
  assert.equal(canceledBodies, 5);
});

test('waitForPublishedPackages fails loudly on permanent tarball 404 and immediately on non-retryable 403 or invalid URL', async () => {
  const tarballUrl = 'https://registry.example.test/@archimancy/core/-/core-0.1.19.tgz';
  let now = 0;
  let canceled404 = 0;
  await assert.rejects(
    () => waitForPublishedPackages({
      packages: ['@archimancy/core'],
      version: '0.1.19',
      registry: 'https://registry.example.test',
      pollIntervalMs: 500,
      timeoutMs: 1_000,
      nowImpl: () => now,
      sleepImpl: async (ms) => {
        now += ms;
      },
      log: () => {},
      fetchImpl: async (url) => {
        if (String(url) === tarballUrl) {
          return new Response(
            new ReadableStream({
              cancel() {
                canceled404 += 1;
              },
            }),
            { status: 404 },
          );
        }
        return packumentResponse({ '0.1.19': { dist: { tarball: tarballUrl } } });
      },
    }),
    /tarball HTTP 404/u,
  );
  assert.equal(canceled404, 3);

  let canceled403 = 0;
  let attempts403 = 0;
  await assert.rejects(
    () => waitForPublishedPackages({
      packages: ['@archimancy/core'],
      version: '0.1.19',
      registry: 'https://registry.example.test',
      pollIntervalMs: 500,
      timeoutMs: 10_000,
      sleepImpl: async () => {},
      log: () => {},
      fetchImpl: async (url) => {
        if (String(url) === tarballUrl) {
          attempts403 += 1;
          return new Response(
            new ReadableStream({
              cancel() {
                canceled403 += 1;
              },
            }),
            { status: 403 },
          );
        }
        return packumentResponse({ '0.1.19': { dist: { tarball: tarballUrl } } });
      },
    }),
    /Non-retryable tarball failure for @archimancy\/core@0\.1\.19: tarball HTTP 403/u,
  );
  assert.equal(attempts403, 1);
  assert.equal(canceled403, 1);

  await assert.rejects(
    () => waitForPublishedPackages({
      packages: ['@archimancy/core'],
      version: '0.1.19',
      registry: 'https://registry.example.test',
      pollIntervalMs: 10,
      timeoutMs: 1_000,
      sleepImpl: async () => {},
      log: () => {},
      fetchImpl: async () => packumentResponse({ '0.1.19': { dist: { tarball: 'file:///tmp/bad.tgz' } } }),
    }),
    /unsupported tarball URL protocol: file:/u,
  );
});
