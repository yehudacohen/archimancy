import assert from 'node:assert/strict';
import test from 'node:test';
import { waitForPublishedPackages } from './published-release-orbstack-smoke.mjs';

test('returns immediately when every package responds HTTP 200 on the first attempt', async () => {
  const requestedUrls = [];
  let sleeps = 0;
  const result = await waitForPublishedPackages({
    packages: ['@archimancy/archimancy', '@archimancy/cli', 'create-archimancy'],
    version: '0.1.2',
    registry: 'https://registry.example.test/',
    pollIntervalMs: 1_000,
    timeoutMs: 10_000,
    fetchImpl: async (url) => {
      requestedUrls.push(String(url));
      return new Response('{}', { status: 200 });
    },
    sleepImpl: async () => {
      sleeps += 1;
    },
    log: () => {},
  });

  assert.equal(result.checked, 3);
  assert.equal(result.attempts, 1);
  assert.equal(sleeps, 0);
  assert.deepEqual(requestedUrls.sort(), [
    'https://registry.example.test/@archimancy%2Farchimancy/0.1.2',
    'https://registry.example.test/@archimancy%2Fcli/0.1.2',
    'https://registry.example.test/create-archimancy/0.1.2',
  ]);
});

test('retries transient 404 and network errors until all packages return HTTP 200', async () => {
  const calls = new Map();
  let now = 0;
  const logs = [];
  const result = await waitForPublishedPackages({
    packages: ['@archimancy/core', '@archimancy/cli'],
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
      if (key.includes('core') && count === 1) return new Response('not found', { status: 404 });
      if (key.includes('cli') && count === 1) throw new Error('socket hang up');
      if (key.includes('cli') && count === 2) return new Response('not found', { status: 404 });
      return new Response('{}', { status: 200 });
    },
  });

  assert.equal(result.checked, 2);
  assert.equal(result.attempts, 3);
  assert.equal(result.elapsedMs, 1_000);
  assert.equal(logs.length, 2);
});

test('throws a clear timeout error listing exact missing packages and their last status', async () => {
  let now = 0;
  await assert.rejects(
    () => waitForPublishedPackages({
      packages: ['@archimancy/zeta', '@archimancy/alpha', '@archimancy/ok'],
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
        if (key.includes('ok')) return new Response('{}', { status: 200 });
        if (key.includes('zeta')) throw new Error('ECONNRESET');
        return new Response('missing', { status: 404 });
      },
    }),
    (error) => {
      assert.ok(error instanceof Error);
      assert.match(error.message, /Timed out after 1000ms \(3 attempt\(s\)\)/u);
      assert.match(error.message, /@archimancy\/alpha@0\.1\.2 \(HTTP 404\)/u);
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
      const status = attempt === 2 ? 503 : 200;
      const body = new ReadableStream({
        cancel() {
          canceledBodies += 1;
        },
      });
      return new Response(body, { status });
    },
  });

  assert.equal(result.checked, 1);
  assert.equal(result.attempts, 3);
  assert.equal(canceledBodies, 2);
});
