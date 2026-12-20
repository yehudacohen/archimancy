import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { expect, test, vi } from 'vitest';
import { applicationProcessReadiness, type ApplicationProcessProps } from '../src/application-process-resource.js';

const props: ApplicationProcessProps = {
  executable: process.execPath, args: [], cwd: tmpdir(), configurationDigest: 'neutral',
  environmentNames: [], sensitiveEnvironmentNames: [], healthUrl: 'http://127.0.0.1:1/health', startupTimeoutMs: 5000,
};
function deferred() {
  let resolve = () => {};
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

test('loss cancels the actual readiness transport but waits for its settlement before rejecting', async () => {
  const loss = new AbortController(), entered = deferred(), finish = deferred();
  const cause = new Error('LOCAL_NATIVE_OPERATION_CLAIM_LOST');
  let transportCancelled = false, settled = false;
  const probe = applicationProcessReadiness(props, {}, Date.now() + 5000, async () => {}, async (_url, init) => {
    const signal = init?.signal;
    if (!signal) throw new Error('Missing neutral transport signal');
    signal.addEventListener('abort', () => { transportCancelled = true; }, { once: true });
    entered.resolve();
    await finish.promise;
    throw signal.reason;
  }, undefined, undefined, loss.signal);
  const outcome = probe.catch(error => { settled = true; return error; });
  await entered.promise;
  loss.abort(cause);
  await Promise.resolve();
  expect(transportCancelled).toBe(true);
  expect(settled).toBe(false);
  finish.resolve();
  expect(await outcome).toBe(cause);
});

test('already-lost authority refuses before currentness IO and before any HTTP request', async () => {
  const loss = new AbortController(), current = vi.fn(async () => {}), fetcher = vi.fn(async () => new Response());
  const cause = new Error('LOCAL_NATIVE_OPERATION_CLAIM_LOST'); loss.abort(cause);
  await expect(applicationProcessReadiness(props, {}, Date.now() + 5000, current, fetcher, undefined, undefined, loss.signal)).rejects.toBe(cause);
  expect(current).not.toHaveBeenCalled(); expect(fetcher).not.toHaveBeenCalled();
});

test('a native fetch awaiting a live silent listener is cancelled on authority loss, never normalized into not-ready', async () => {
  const received = deferred(), loss = new AbortController();
  const server = createServer(() => { received.resolve(); });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing neutral listener');
  const cause = new Error('LOCAL_NATIVE_OPERATION_CLAIM_LOST');
  const result = applicationProcessReadiness({ ...props, healthUrl: `http://127.0.0.1:${address.port}/health` }, {},
    Date.now() + 5000, async () => {}, fetch, undefined, undefined, loss.signal);
  const outcome = result.catch(error => error);
  try {
    await received.promise;
    loss.abort(cause);
    expect(await outcome).toBe(cause);
  } finally {
    loss.abort(cause); await outcome;
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
  }
}, 5000);
