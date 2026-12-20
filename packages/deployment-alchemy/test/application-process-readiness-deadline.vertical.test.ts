import { expect, it, vi } from 'vitest';
import { applicationProcessReadiness, type ApplicationProcessProps } from '../src/application-process-resource.js';

const props: ApplicationProcessProps = { executable: '/neutral/node', args: [], cwd: '/neutral',
  configurationDigest: 'sha256:' + 'a'.repeat(64), environmentNames: [], sensitiveEnvironmentNames: [],
  healthUrl: 'http://127.0.0.1:12345/ready', startupTimeoutMs: 100 };

// typecast: Finite neutral completion frontiers retain literal test case names.
it.each(['headers', 'body', 'fence', 'boundary'] as const)('rejects actual source readiness success at or after the deadline (%s)', async point => {
  let now = 1000;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  let fences = 0;
  try {
    const ready = await applicationProcessReadiness(props, {}, 1100,
      async () => { if (++fences === 2 && point === 'fence') now = 1101; },
      async () => {
        if (point === 'headers') now = 1101;
        if (point === 'boundary') now = 1100;
        return new Response(new ReadableStream({ cancel() { if (point === 'body') now = 1101; } }), { status: 200 });
      });
    expect(ready).toBe(false); expect(fences).toBe(2);
  } finally { clock.mockRestore(); }
});

it('does not start a probe once its deadline expires during the preceding fence', async () => {
  let now = 1000;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  const fetcher = vi.fn(async () => new Response(null, { status: 200 }));
  try {
    expect(await applicationProcessReadiness(props, {}, 1100, async () => { now = 1100; }, fetcher)).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
  } finally { clock.mockRestore(); }
});

it('preserves the exact currentness failure when success also finishes after the deadline', async () => {
  let now = 1000, fences = 0;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now), lost = new Error('NEUTRAL_FENCE_LOST');
  try {
    await expect(applicationProcessReadiness(props, {}, 1100, async () => { if (++fences === 2) throw lost; },
      async () => { now = 1101; return new Response(null, { status: 200 }); })).rejects.toBe(lost);
  } finally { clock.mockRestore(); }
});

it('accepts a genuine successful probe strictly before the deadline', async () => {
  let now = 1000;
  const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  try {
    expect(await applicationProcessReadiness(props, {}, 1100, async () => {},
      async () => { now = 1099; return new Response(null, { status: 200 }); })).toBe(true);
  } finally { clock.mockRestore(); }
});

// Bun and Node transport spellings share the same deadline/currentness fences.
it.each(['ConnectionRefused', 'ECONNREFUSED'])('retries only the classified refused transport (%s)', async code => {
  const refusal = Object.assign(new TypeError('neutral transport'), { code });
  const current = vi.fn(async () => {});
  expect(await applicationProcessReadiness(props, {}, Date.now() + 1000, current,
    async () => { throw refusal; })).toBe(false);
  expect(current).toHaveBeenCalledTimes(2);
  const lost = new Error('NEUTRAL_CURRENTNESS_LOST');
  let fences = 0;
  await expect(applicationProcessReadiness(props, {}, Date.now() + 1000,
    async () => { if (++fences === 2) throw lost; }, async () => { throw refusal; })).rejects.toBe(lost);
});

it.each([new TypeError('ConnectionRefused'), Object.assign(new TypeError('neutral'), { code: 'UnknownTransport' }),
  Object.assign(new Error('neutral'), { code: 'ConnectionRefusedExtra' }), false])
  ('preserves an unclassified probe failure unchanged (%s)', async cause => {
    await expect(applicationProcessReadiness(props, {}, Date.now() + 1000, async () => {},
      async () => { throw cause; })).rejects.toBe(cause);
  });

it('never executes a transport code getter to classify an outage', async () => {
  const cause = new Error('neutral'), getter = vi.fn(() => 'ConnectionRefused');
  Object.defineProperty(cause, 'code', { get: getter });
  await expect(applicationProcessReadiness(props, {}, Date.now() + 1000, async () => {},
    async () => { throw cause; })).rejects.toBe(cause);
  expect(getter).not.toHaveBeenCalled();
});

function darwinConnectFailure(localPort = 12345, destinationPort = 12345, syscall = 'connect') {
  const cause = Object.assign(new Error(
    `${syscall} EINVAL 127.0.0.1:${destinationPort} - Local (0.0.0.0:${localPort})`,
  ), { code: 'EINVAL', syscall, address: '127.0.0.1', port: destinationPort });
  return new TypeError('fetch failed', { cause });
}

it.skipIf(process.platform !== 'darwin')('waits for a real readiness response after a Darwin loopback self-connect', async () => {
  const retained = vi.fn<(cause: Error) => void>();
  const failure = darwinConnectFailure();
  const current = vi.fn(async () => {});
  const fetcher = vi.fn<NonNullable<Parameters<typeof applicationProcessReadiness>[4]>>()
    .mockRejectedValueOnce(failure)
    .mockResolvedValueOnce(new Response(null, { status: 200 }));
  const deadline = Date.now() + 1000;
  expect(await applicationProcessReadiness(props, {}, deadline, current, fetcher, undefined, undefined, undefined, retained)).toBe(false);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(retained).toHaveBeenCalledExactlyOnceWith(failure);
  expect(current).toHaveBeenCalledTimes(2);
  expect(await applicationProcessReadiness(props, {}, deadline, current, fetcher, undefined, undefined, undefined, retained)).toBe(true);
  expect(current).toHaveBeenCalledTimes(4);
});

it.each([darwinConnectFailure(12346), darwinConnectFailure(12346, 12346),
  darwinConnectFailure(12345, 12345, 'bind'), Object.assign(new Error('EINVAL'), { code: 'EINVAL' })])
  ('propagates an unrelated EINVAL with the original stack and cause (%s)', async failure => {
    await expect(applicationProcessReadiness(props, {}, Date.now() + 1000, async () => {},
      async () => { throw failure; }, undefined, undefined, undefined, () => {})).rejects.toBe(failure);
  });

it('does not classify EINVAL during response body retirement as a connect outage', async () => {
  const failure = darwinConnectFailure();
  await expect(applicationProcessReadiness(props, {}, Date.now() + 1000, async () => {},
    async () => new Response(new ReadableStream({ cancel() { throw failure; } }), { status: 200 }), undefined, undefined, undefined, () => {})).rejects.toBe(failure);
});

it('propagates authority loss after a Darwin loopback self-connect', async () => {
  const loss = new AbortController(), failure = new Error('NEUTRAL_AUTHORITY_LOST');
  await expect(applicationProcessReadiness(props, {}, Date.now() + 1000, async () => {}, async () => {
    loss.abort(failure);
    throw darwinConnectFailure();
  }, undefined, undefined, loss.signal, () => {})).rejects.toBe(failure);
});

it('keeps an exact self-connect failure fatal for a running process readiness check', async () => {
  const failure = darwinConnectFailure();
  await expect(applicationProcessReadiness(props, {}, Date.now() + 1000, async () => {},
    async () => { throw failure; })).rejects.toBe(failure);
});
