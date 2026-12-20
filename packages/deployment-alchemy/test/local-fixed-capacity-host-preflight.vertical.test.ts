import { readFile } from 'node:fs/promises';
import { expect, it, vi } from 'vitest';
import { createApplicationLocalFixedCapacityHostPreflight } from '../src/local-fixed-capacity-host-preflight.js';

const host = vi.hoisted(() => ({ probe: vi.fn() }));
vi.mock('../src/local-fixed-capacity-host-probe.js', () => ({ probeApplicationLocalFixedCapacityHost: host.probe }));

it('close aborts setup and joins the same in-flight probe cleanup; concurrent checks launch once', async () => {
  let release: (value: { state: 'ready'; elapsedMs: number }) => void = () => {};
  host.probe.mockReset().mockImplementation(() => new Promise<{ state: 'ready'; elapsedMs: number }>(resolve => { release = resolve; }));
  const lifetime = createApplicationLocalFixedCapacityHostPreflight('/private/neutral-root');
  expect(lifetime.observation()).toBeUndefined();
  const first = lifetime.check().catch((cause: unknown) => cause), second = lifetime.check().catch((cause: unknown) => cause);
  expect(host.probe).toHaveBeenCalledTimes(1);
  expect(lifetime.observation()).toMatchObject({ state: 'running' });
  const signal = host.probe.mock.calls[0]?.[1]; expect(signal).toBeInstanceOf(AbortSignal);
  let closed = false;
  const close = lifetime.close().then(() => { closed = true; });
  expect(signal.aborted).toBe(true);
  await Promise.resolve(); expect(closed).toBe(false);
  release({ state: 'ready', elapsedMs: 17 }); await close;
  expect(lifetime.observation()).toEqual({ state: 'ready', elapsedMs: 17 });
  expect(closed).toBe(true);
  expect(await first).toHaveProperty('message', 'LOCAL_FIXED_BACKING_HOST_PROBE_CLOSED');
  expect(await second).toHaveProperty('message', 'LOCAL_FIXED_BACKING_HOST_PROBE_CLOSED');
  await expect(lifetime.check()).rejects.toThrow('HOST_PROBE_CLOSED');
  expect(host.probe).toHaveBeenCalledTimes(1);
});

it('close preserves a falsy probe/cleanup rejection, and unused close performs no probe', async () => {
  let fail: (cause: unknown) => void = () => {};
  host.probe.mockReset().mockImplementation(() => new Promise<void>((_resolve, reject) => { fail = reject; }));
  const lifetime = createApplicationLocalFixedCapacityHostPreflight('/private/neutral-root');
  const check = lifetime.check().catch((cause: unknown) => cause);
  const closed = lifetime.close().catch((cause: unknown) => cause);
  fail(false); expect(await check).toBe(false); expect(await closed).toBe(false);
  expect(lifetime.observation()).toMatchObject({ state: 'failed' });
  host.probe.mockClear(); const unused = createApplicationLocalFixedCapacityHostPreflight('/private/neutral-root');
  await unused.close(); expect(host.probe).not.toHaveBeenCalled();
});


it('records the supported public host probe in the preview local-postgres contract', async () => {
  const inventory = JSON.parse(await readFile(new URL('../../../docs/v0.9-public-contract.json', import.meta.url), 'utf8'));
  const backend = inventory.packages.find((entry: { name: string }) => entry.name === '@archimancy/deployment-alchemy');
  const surface = backend.entrypoints.find((entry: { name: string }) => entry.name === './local-postgres');
  expect(surface.symbols.filter((name: string) => name === 'probeApplicationLocalFixedCapacityHost')).toEqual(['probeApplicationLocalFixedCapacityHost']);
  expect(surface.symbols).toContain('createApplicationLocalFixedCapacityHostPreflight');
  expect(surface.contract.maturity).toBe('preview');
});
