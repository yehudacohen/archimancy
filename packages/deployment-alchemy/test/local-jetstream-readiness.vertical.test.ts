import { localProviderProbeObservation } from '../src/local-provider-readiness-observation.js';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { ClosedConnectionError, ConnectionError, TimeoutError } from '@nats-io/transport-node';
import { applicationLocalJetStreamResourcePlan } from '../../deployment-compiler/src/local-jetstream-contribution.js';
import { applicationLocalJetStreamResourceProps } from '../src/local-jetstream-resources.js';
import { assertLocalJetStreamReady } from '../src/local-jetstream-readiness.js';
import type { ApplicationJetStreamStreamState } from '../src/jetstream-stream.js';
import { localNatsJetStreamImage, applicationLocalFixedCapacityBacking } from '@archimancy/deployment-contract';

const probes = vi.hoisted(() => ({ stream: vi.fn() }));
vi.mock('../src/jetstream-stream.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/jetstream-stream.js')>();
  return { ...actual, observeApplicationJetStreamStream: probes.stream };
});
beforeEach(() => { probes.stream.mockReset().mockResolvedValue(undefined); vi.useFakeTimers(); });
afterEach(() => vi.useRealTimers());

function fixture(bounded = false) {
  const contribution = applicationLocalJetStreamResourcePlan({ implementationId: 'events',
    configurationDigest: `sha256:${'c'.repeat(64)}`, context: 'inert-daemon', image: localNatsJetStreamImage,
    containerName: 'owned-events', volumeName: 'owned-events-data', port: 24222,
    ...(bounded ? { fixedCapacityBacking: applicationLocalFixedCapacityBacking('/private/neutral', 'events', 'darwin-apfs-sparseimage-1gi') } : {}) },
  { stream: 'EVENTS', subjectPrefix: 'app.events', streamRetentionPolicy: 'retain' });
  const props = applicationLocalJetStreamResourceProps(contribution);
  const containerId = 'a'.repeat(64), containerClaimToken = 'b'.repeat(64), volumeClaimToken = 'c'.repeat(64);
  const live = { Id: containerId, Name: '/owned-events', State: { Running: false, Status: 'exited', Paused: false, Restarting: false, Dead: false },
    Config: { Image: localNatsJetStreamImage, Labels: { 'alchemy::archimancy-container-claim': containerClaimToken } },
    HostConfig: { NetworkMode: 'bridge', PortBindings: { '4222/tcp': [{ HostIp: '127.0.0.1', HostPort: '24222' }] } },
    Mounts: [{ Type: 'volume', Name: 'owned-events-data', Destination: '/data', RW: true }] };
  const volume = { Name: 'owned-events-data', Driver: 'local', Options: props.volume.driverOpts ?? null, Labels: { 'alchemy::archimancy-volume-claim': volumeClaimToken } };
  const command = vi.fn(async (_context: string, args: readonly string[]) => JSON.stringify(args[0] === 'container' ? live : volume));
  const input = { contribution, containerId, containerClaimToken, volumeClaimToken,
    stream: { ...props.streamInput, subjects: ['app.events.>'], storage: 'file', retention: 'limits', replicas: 1,
      createdAt: '2026-10-06T00:00:00.000Z' } satisfies ApplicationJetStreamStreamState,
    assertCurrent: vi.fn(async () => {}), command };
  return { input, live, volume };
}

it('permits only an exact stopped identity for recovery, without claiming stream readiness', async () => {
  const { input } = fixture();
  await expect(assertLocalJetStreamReady(input)).rejects.toThrow('OWNED_CONTAINER_STOPPED');
  await expect(assertLocalJetStreamReady({ ...input, allowStopped: true })).resolves.toBeUndefined();
  expect(input.command).toHaveBeenCalledTimes(4);
});

it.each(['container', 'volume', 'port', 'mount'])('rejects mismatched %s ownership before any broker connection', async variant => {
  const { input, live, volume } = fixture();
  const binding = live.HostConfig.PortBindings['4222/tcp'][0], mount = live.Mounts[0];
  if (!binding || !mount) throw new Error('Missing inert binding/mount');
  if (variant === 'container') live.Id = 'd'.repeat(64);
  if (variant === 'volume') volume.Labels['alchemy::archimancy-volume-claim'] = 'd'.repeat(64);
  if (variant === 'port') binding.HostIp = '0.0.0.0';
  if (variant === 'mount') mount.Name = 'foreign-data';
  await expect(assertLocalJetStreamReady({ ...input, allowStopped: true })).rejects.toThrow('RETAINED_IDENTITY_INVALID');
});


it('requires a private mounted backing before observing a bounded service, including stopped recovery', async () => {
  const { input } = fixture(true);
  await expect(assertLocalJetStreamReady({ ...input, allowStopped: true })).rejects.toThrow('MOUNT_AUTHORITY_MISSING');
  expect(input.command).not.toHaveBeenCalled();
  const missing = vi.fn(async () => { throw new Error('detached backing'); });
  await expect(assertLocalJetStreamReady({ ...input, allowStopped: true, assertBackingMounted: missing })).rejects.toThrow('detached backing');
  expect(input.command).not.toHaveBeenCalled();
});
it('reports a stalled mounted-backing read as the event log unobserved, before any Docker read', async () => {
  const { input } = fixture(true);
  const stalled = vi.fn(async () => { throw new Error('LOCAL_FIXED_BACKING_OBSERVATION_DEADLINE_EXCEEDED'); });
  const error = await assertLocalJetStreamReady({ ...input, assertBackingMounted: stalled }).then(() => undefined, cause => cause);
  expect(error?.message).toBe('LOCAL_JETSTREAM_PHYSICAL_OBSERVATION_FAILED');
  expect(localProviderProbeObservation(error)).toMatchObject({ check: 'backing-mount', outcome: 'timed-out' });
  expect(input.command).not.toHaveBeenCalled();
  const changed = vi.fn(async () => { throw new Error('LOCAL_FIXED_BACKING_DEVICE_IDENTITY_CHANGED'); });
  await expect(assertLocalJetStreamReady({ ...input, assertBackingMounted: changed })).rejects.toThrow('LOCAL_FIXED_BACKING_DEVICE_IDENTITY_CHANGED');
});
it('checks exact bound-volume options and mounted custody again before accepting stopped recovery', async () => {
  const { input, volume } = fixture(true); const mounted = vi.fn(async () => {});
  await expect(assertLocalJetStreamReady({ ...input, allowStopped: true, assertBackingMounted: mounted })).resolves.toBeUndefined();
  expect(mounted).toHaveBeenCalledTimes(2);
  volume.Options = { type: 'none', o: 'bind', device: '/private/foreign/mount' };
  await expect(assertLocalJetStreamReady({ ...input, allowStopped: true, assertBackingMounted: mounted })).rejects.toThrow('RETAINED_IDENTITY_INVALID');
});
it('does not accept a stopped container if mounted custody is lost during Docker readback', async () => {
  const { input } = fixture(true); let checks = 0;
  await expect(assertLocalJetStreamReady({ ...input, allowStopped: true,
    assertBackingMounted: async () => { if (++checks === 2) throw false; } })).rejects.toBe(false);
  expect(input.command).toHaveBeenCalledTimes(2);
});

it.each(['remove', 'replace'])('retains the mounted postcheck if an observer tries to %s its callback', async mutation => {
  const { input: original } = fixture(true); let checks = 0;
  const mounted = vi.fn(async () => { if (++checks === 2) throw false; });
  const replacement = vi.fn(async () => {});
  const input = { ...original, allowStopped: true, assertBackingMounted: mounted };
  input.command = vi.fn(async (context: string, args: readonly string[]) => {
    const value = await original.command(context, args);
    if (args[0] === 'volume') {
      if (mutation === 'remove') Reflect.deleteProperty(input, 'assertBackingMounted');
      else Reflect.set(input, 'assertBackingMounted', replacement);
    }
    return value;
  });
  const result = await assertLocalJetStreamReady(input)
    .then(() => ({ resolved: true, cause: undefined }), (cause: unknown) => ({ resolved: false, cause }));
  expect(result.resolved).toBe(false); expect(result.cause).toBe(false);
  expect(mounted).toHaveBeenCalledTimes(2); expect(replacement).not.toHaveBeenCalled();
  expect(original.command).toHaveBeenCalledTimes(2);
});

it.each([false, true])('settles only full owned JetStream custody after a 150 ms stop races broker observation (allowStopped=%s)', async allowStopped => {
  const { input, live } = fixture(true); const mounted = vi.fn(async () => {});
  Object.assign(live.State, { Running: true, Status: 'running' });
  probes.stream.mockImplementationOnce(async () => {
    setTimeout(() => Object.assign(live.State, { Running: false, Status: 'exited' }), 150);
    throw new ConnectionError('inert-broker-stopped-after-inspection');
  });
  const result = assertLocalJetStreamReady({ ...input, allowStopped, assertBackingMounted: mounted })
    .then(() => ({ resolved: true, cause: undefined }), cause => ({ resolved: false, cause }));
  await vi.advanceTimersByTimeAsync(2_000);
  const observed = await result;
  if (allowStopped) expect(observed).toEqual({ resolved: true, cause: undefined });
  else expect(observed.cause).toMatchObject({ message: 'LOCAL_JETSTREAM_OWNED_CONTAINER_STOPPED' });
  expect(probes.stream).toHaveBeenCalledTimes(1);
  expect(input.command.mock.calls.filter(([, args]) => args[0] === 'container').length).toBeGreaterThan(2);
  expect(input.command.mock.calls.filter(([, args]) => args[0] === 'container')).toHaveLength(
    input.command.mock.calls.filter(([, args]) => args[0] === 'volume').length);
  expect(mounted.mock.calls.length).toBe(input.command.mock.calls.length);
});

it('names a bounded transport failure without leaking raw broker details when physical custody remains running', async () => {
  const { input, live } = fixture(); Object.assign(live.State, { Running: true, Status: 'running' });
  const refusal = new TimeoutError(); probes.stream.mockRejectedValueOnce(refusal);
  const result = assertLocalJetStreamReady({ ...input, allowStopped: true })
    .then(() => ({ resolved: true, cause: undefined }), cause => ({ resolved: false, cause }));
  await vi.advanceTimersByTimeAsync(2_000);
  const outcome = await result; expect(outcome.resolved).toBe(false);
  expect(outcome.cause).toMatchObject({ message: 'LOCAL_JETSTREAM_STREAM_UNREADY' });
  expect(outcome.cause).not.toHaveProperty('cause');
  expect(localProviderProbeObservation(outcome.cause)).toMatchObject({ check: 'stream-read', outcome: 'timed-out', deadlineMs: 2000 });
  expect(probes.stream).toHaveBeenCalledTimes(1);
  expect(input.command.mock.calls.length).toBeGreaterThan(4);
});

it.each(['container', 'volume', 'port', 'mount', 'backing'])('keeps changed %s custody terminal when a transport failure races stop', async mutation => {
  const { input, live, volume } = fixture(true); Object.assign(live.State, { Running: true, Status: 'running' });
  let backingValid = true;
  probes.stream.mockImplementationOnce(async () => {
    Object.assign(live.State, { Running: false, Status: 'exited' });
    if (mutation === 'container') live.Id = 'f'.repeat(64);
    if (mutation === 'volume') volume.Labels['alchemy::archimancy-volume-claim'] = 'f'.repeat(64);
    if (mutation === 'port') {
      const binding = live.HostConfig.PortBindings['4222/tcp'][0];
      if (!binding) throw new Error('Missing inert port binding');
      binding.HostIp = '0.0.0.0';
    }
    if (mutation === 'mount') {
      const mount = live.Mounts[0];
      if (!mount) throw new Error('Missing inert data mount');
      mount.Name = 'foreign-data';
    }
    if (mutation === 'backing') backingValid = false;
    throw new ClosedConnectionError();
  });
  const checked = assertLocalJetStreamReady({ ...input, allowStopped: true,
    assertBackingMounted: async () => { if (!backingValid) throw false; } });
  if (mutation === 'backing') await expect(checked).rejects.toBe(false);
  else await expect(checked).rejects.toThrow('RETAINED_IDENTITY_INVALID');
  expect(probes.stream).toHaveBeenCalledTimes(1);
});

it.each([false, 0, '', null, undefined])('preserves unknown/falsy broker refusal %j without reclassifying an owned stop', async cause => {
  const { input, live } = fixture(); Object.assign(live.State, { Running: true, Status: 'running' });
  probes.stream.mockImplementationOnce(async () => {
    Object.assign(live.State, { Running: false, Status: 'exited' }); throw cause;
  });
  await expect(assertLocalJetStreamReady({ ...input, allowStopped: true })).rejects.toBe(cause);
  expect(input.command).toHaveBeenCalledTimes(2); expect(probes.stream).toHaveBeenCalledTimes(1);
});

it('keeps a terminal retained-stream ownership refusal terminal even if the owned container stops', async () => {
  const { input, live } = fixture(); Object.assign(live.State, { Running: true, Status: 'running' });
  const refusal = new Error('Retained JetStream differs from its retained creation ownership identity.');
  probes.stream.mockImplementationOnce(async () => {
    Object.assign(live.State, { Running: false, Status: 'exited' }); throw refusal;
  });
  await expect(assertLocalJetStreamReady({ ...input, allowStopped: true })).rejects.toBe(refusal);
  expect(input.command).toHaveBeenCalledTimes(2);
});

it.each(['connection', 'timeout', 'closed'])('keeps a one-shot %s currentness failure sticky instead of settling stopped custody', async kind => {
  const { input, live } = fixture(); Object.assign(live.State, { Running: true, Status: 'running' });
  const refusal = kind === 'connection' ? new ConnectionError('inert-epoch-failure')
    : kind === 'timeout' ? new TimeoutError() : new ClosedConnectionError();
  let checks = 0;
  const assertCurrent = vi.fn(async () => {
    if (++checks === 5) { Object.assign(live.State, { Running: false, Status: 'exited' }); throw refusal; }
  });
  probes.stream.mockImplementationOnce(async (_desired, _credentials, _retained, current: () => Promise<void>) => {
    await current(); return input.stream;
  });
  await expect(assertLocalJetStreamReady({ ...input, allowStopped: true, assertCurrent })).rejects.toBe(refusal);
  expect(input.command).toHaveBeenCalledTimes(2);
  expect(assertCurrent).toHaveBeenCalledTimes(5); expect(probes.stream).toHaveBeenCalledTimes(1);
});

it('preserves a swallowed falsy currentness failure after a broker observer returns', async () => {
  const { input, live } = fixture(); Object.assign(live.State, { Running: true, Status: 'running' }); let checks = 0;
  const assertCurrent = vi.fn(async () => { if (++checks === 5) throw false; });
  probes.stream.mockImplementationOnce(async (_desired, _credentials, _retained, current: () => Promise<void>) => {
    try { await current(); } catch {} return input.stream;
  });
  await expect(assertLocalJetStreamReady({ ...input, allowStopped: true, assertCurrent })).rejects.toBe(false);
  expect(input.command).toHaveBeenCalledTimes(2); expect(assertCurrent).toHaveBeenCalledTimes(5);
});

it.each(['Paused', 'Restarting', 'Dead'])('never treats an exited container with %s set as stopped recovery', async flag => {
  const { input, live } = fixture(); Object.assign(live.State, { [flag]: true });
  await expect(assertLocalJetStreamReady({ ...input, allowStopped: true })).rejects.toThrow('RETAINED_IDENTITY_INVALID');
  expect(probes.stream).not.toHaveBeenCalled();
});
