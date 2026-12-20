// Genuine compiled contribution and inert physical readback; no service effects.
import { applicationLocalFixedCapacityBacking, localSeaweedFsImage } from '@archimancy/deployment-contract';
import { beforeEach, expect, it, vi } from 'vitest';
import { app, ObjectStorage } from '../../archimancy/src/index.js';
import { applicationLocalObjectStorageContributor,
  compileApplicationImplementationExecutionRequirements } from '../../deployment-compiler/src/implementation-contributions.js';
import { applicationLocalObjectStorageResourceProps } from '../src/local-s3-resources.js';
import { assertLocalObjectStorageReady } from '../src/local-s3-physical-readiness.js';
import type { ApplicationLocalPostgresDockerCommand } from '../src/local-postgres-docker-authority.js';

const probes = vi.hoisted(() => ({ bucket: vi.fn<(props: unknown, current: () => Promise<void>) => Promise<void>>() }));
vi.mock('../src/local-s3-readiness.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/local-s3-readiness.js')>();
  return { ...actual, assertLocalS3BucketReady: probes.bucket };
});
beforeEach(() => { probes.bucket.mockReset().mockResolvedValue(undefined); });

function fixture(fixed = true, stopped = false) {
  const application = app('neutral-s3-fixed-readiness');
  application.profile('local', profile => profile.provide(ObjectStorage, ObjectStorage.s3({
    bucket: 'neutral-bounded-objects', region: 'us-east-1', forcePathStyle: true,
    ownership: 'direct-provisioned', retention: 'retain', credentialsSecret: {
      apiVersion: 'v1', kind: 'Secret', name: 'neutral-credentials', namespace: 'neutral-system',
    }, provisioning: { kind: 'local-s3', enabled: true, ...(fixed ? { storageSize: '1Gi' } : {}) },
  })));
  const plan = application.implementationPlan('local'), implementation = plan.implementations[0];
  if (!implementation) throw new Error('Missing selected neutral object storage');
  const allocation = { implementationId: implementation.id, configurationDigest: implementation.identity.configurationDigest,
    context: 'neutral-daemon', image: localSeaweedFsImage, containerName: 'neutral-s3', volumeName: 'neutral-s3-data',
    port: 28333, artifactDirectory: '/private/neutral/s3',
    ...(fixed ? { fixedCapacityBacking: applicationLocalFixedCapacityBacking('/private/neutral-owned', implementation.id, 'darwin-apfs-sparseimage-1gi') } : {}) };
  const requirements = compileApplicationImplementationExecutionRequirements(plan, [applicationLocalObjectStorageContributor([allocation])]);
  const contribution = requirements.artifact.contributions[0]?.contribution;
  if (!contribution) throw new Error('Missing genuine compiled object storage contribution');
  const props = applicationLocalObjectStorageResourceProps(contribution);
  const identity = { containerId: 'a'.repeat(64), volumeClaimToken: 'b'.repeat(64), containerClaimToken: 'c'.repeat(64) };
  const container = { Id: identity.containerId, Name: `/${props.container.name}`,
    Config: { Image: props.container.image, User: '', Cmd: props.container.command, Entrypoint: ['/entrypoint.sh'],
      Env: [], Labels: { 'alchemy::archimancy-container-claim': identity.containerClaimToken } },
    HostConfig: { NetworkMode: 'bridge', Privileged: false,
      PortBindings: { '8333/tcp': [{ HostIp: '127.0.0.1', HostPort: new URL(props.endpoint).port }] } },
    State: { Running: !stopped, Status: stopped ? 'exited' : 'running', Paused: false, Restarting: false, Dead: false, Error: '' },
    Mounts: [{ Type: 'volume', Name: props.volume.name, Destination: '/data', RW: true },
      { Type: 'bind', Source: `${props.artifactDirectory}/s3.json`, Destination: '/run/archimancy/s3.json', RW: false },
      { Type: 'bind', Source: `${props.artifactDirectory}/entrypoint.sh`, Destination: '/entrypoint.sh', RW: false }],
  };
  const volume: { Name: unknown; Driver: string; Options: unknown; Labels: Record<string, string> } = {
    Name: props.volume.name, Driver: 'local', Options: props.volume.driverOpts ?? null,
    Labels: { 'alchemy::archimancy-volume-claim': identity.volumeClaimToken },
  };
  const command = vi.fn<ApplicationLocalPostgresDockerCommand>(async (context, args) => {
    expect(context).toBe('neutral-daemon');
    if (args[0] === 'container') {
      expect(args).toEqual(['container', 'inspect', '--format', '{{json .}}', identity.containerId]);
      return JSON.stringify(container);
    }
    if (args[0] === 'volume') {
      expect(args).toEqual(['volume', 'inspect', '--format', '{{json .}}', props.volume.name]);
      return JSON.stringify(volume);
    }
    throw new Error('Unexpected inert Docker read');
  });
  const mounted = vi.fn(async () => {});
  const input = { contribution, ...identity, command, assertCurrent: async () => {}, assertBackingMounted: mounted };
  return { input, command, container, volume, mounted };
}

it('requires bounded mount authority before even a Docker observation', async () => {
  const f = fixture();
  const { assertBackingMounted: omitted, ...input } = f.input;
  void omitted;
  await expect(assertLocalObjectStorageReady(input)).rejects.toThrow('LOCAL_FIXED_CAPACITY_MOUNT_AUTHORITY_MISSING');
  expect(f.command).not.toHaveBeenCalled(); expect(probes.bucket).not.toHaveBeenCalled();
});

it.each([undefined, null, false, 0, ''])('preserves precheck mount loss with zero Docker reads: %j', async sentinel => {
  const f = fixture(true, true);
  const result = await assertLocalObjectStorageReady({ ...f.input, allowStopped: true,
    assertBackingMounted: async () => { throw sentinel; },
  }).then(() => ({ resolved: true, cause: undefined }), (cause: unknown) => ({ resolved: false, cause }));
  expect(result.resolved).toBe(false); expect(result.cause).toBe(sentinel);
  expect(f.command).not.toHaveBeenCalled(); expect(probes.bucket).not.toHaveBeenCalled();
});

it.each(['type', 'o', 'device', 'missing', 'empty', 'array'])
('refuses changed volume option %s without auth or stopped recovery', async field => {
  const f = fixture(true, true), selected = f.volume.Options;
  if (!selected || typeof selected !== 'object' || Array.isArray(selected)) throw new Error('Missing selected named volume options');
  if (field === 'type') f.volume.Options = { ...selected, type: 'tmpfs' };
  if (field === 'o') f.volume.Options = { ...selected, o: 'bind,ro' };
  if (field === 'device') f.volume.Options = { ...selected, device: '/private/foreign/mount' };
  if (field === 'missing') f.volume.Options = null;
  if (field === 'empty') f.volume.Options = {};
  if (field === 'array') f.volume.Options = [];
  await expect(assertLocalObjectStorageReady({ ...f.input, allowStopped: true }))
    .rejects.toThrow('LOCAL_OBJECT_STORAGE_RETAINED_IDENTITY_INVALID');
  expect(f.command).toHaveBeenCalledTimes(2); expect(f.mounted).toHaveBeenCalledTimes(1);
  expect(probes.bucket).not.toHaveBeenCalled();
});

it('refuses extra driver options even when the expected declared options are present', async () => {
  const f = fixture();
  const selected = f.volume.Options;
  if (!selected || typeof selected !== 'object' || Array.isArray(selected)) throw new Error('Missing selected named volume options');
  f.volume.Options = { ...selected, extra: 'foreign-option' };
  await expect(assertLocalObjectStorageReady(f.input)).rejects.toThrow('LOCAL_OBJECT_STORAGE_RETAINED_IDENTITY_INVALID');
  expect(f.mounted).toHaveBeenCalledTimes(1); expect(probes.bucket).not.toHaveBeenCalled();
});

it.each([undefined, null, false, 0, ''])('postcheck mount loss remains terminal before allowStopped: %j', async sentinel => {
  const f = fixture(true, true); let checks = 0;
  const result = await assertLocalObjectStorageReady({ ...f.input, allowStopped: true,
    assertBackingMounted: async () => { if (++checks === 2) throw sentinel; },
  }).then(() => ({ resolved: true, cause: undefined }), (cause: unknown) => ({ resolved: false, cause }));
  expect(result.resolved).toBe(false); expect(result.cause).toBe(sentinel);
  expect(checks).toBe(2); expect(f.command).toHaveBeenCalledTimes(2); expect(probes.bucket).not.toHaveBeenCalled();
});

it('admits only a proved bounded stopped member and performs no bucket request', async () => {
  const f = fixture(true, true);
  await assertLocalObjectStorageReady({ ...f.input, allowStopped: true });
  expect(f.mounted).toHaveBeenCalledTimes(2); expect(f.command).toHaveBeenCalledTimes(2);
  expect(probes.bucket).not.toHaveBeenCalled();
});

it.each(['remove', 'replace'])('keeps the required postcheck when a Docker observer tries to %s its callback', async mutation => {
  const f = fixture(true, true); let checks = 0;
  const mounted = vi.fn(async () => { if (++checks === 2) throw false; });
  const replacement = vi.fn(async () => {});
  const input = { ...f.input, allowStopped: true, assertBackingMounted: mounted };
  input.command = vi.fn<ApplicationLocalPostgresDockerCommand>(async (context, args) => {
    const value = await f.command(context, args);
    if (args[0] === 'volume') {
      if (mutation === 'remove') Reflect.deleteProperty(input, 'assertBackingMounted');
      else Reflect.set(input, 'assertBackingMounted', replacement);
    }
    return value;
  });
  const result = await assertLocalObjectStorageReady(input)
    .then(() => ({ resolved: true, cause: undefined }), (cause: unknown) => ({ resolved: false, cause }));
  expect(result.resolved).toBe(false); expect(result.cause).toBe(false);
  expect(mounted).toHaveBeenCalledTimes(2); expect(replacement).not.toHaveBeenCalled();
  expect(f.command).toHaveBeenCalledTimes(2); expect(probes.bucket).not.toHaveBeenCalled();
});

it('checks both bounded mount fences before authenticated readiness, while preserving legacy unsized compatibility', async () => {
  const fixed = fixture();
  await assertLocalObjectStorageReady(fixed.input);
  expect(fixed.mounted).toHaveBeenCalledTimes(2); expect(probes.bucket).toHaveBeenCalledTimes(1);
  const legacy = fixture(false);
  await assertLocalObjectStorageReady(legacy.input);
  expect(legacy.mounted).not.toHaveBeenCalled(); expect(probes.bucket).toHaveBeenCalledTimes(2);
});

function stop(f: ReturnType<typeof fixture>) { f.container.State.Running = false; f.container.State.Status = 'exited'; }

it.each([false, true])('reobserves exact owned S3 custody after a stop races authenticated HEAD (allowStopped=%s)', async allowStopped => {
  const f = fixture();
  probes.bucket.mockImplementationOnce(async () => { stop(f); throw new Error('LOCAL_OBJECT_STORAGE_BUCKET_UNREADY'); });
  const checked = assertLocalObjectStorageReady({ ...f.input, allowStopped });
  if (allowStopped) await expect(checked).resolves.toBeUndefined();
  else await expect(checked).rejects.toThrow('LOCAL_OBJECT_STORAGE_OWNED_CONTAINER_STOPPED');
  expect(f.command).toHaveBeenCalledTimes(4); expect(f.mounted).toHaveBeenCalledTimes(4);
  expect(probes.bucket).toHaveBeenCalledTimes(1);
});

it('observes a completed S3 stop during bounded physical settling without repeating HEAD', async () => {
  vi.useFakeTimers();
  try {
    const f = fixture();
    probes.bucket.mockImplementationOnce(async () => {
      setTimeout(() => stop(f), 150); throw new Error('LOCAL_OBJECT_STORAGE_BUCKET_UNREADY');
    });
    const checked = assertLocalObjectStorageReady({ ...f.input, allowStopped: true }).then(
      () => ({ resolved: true }), cause => ({ resolved: false, cause }));
    await vi.advanceTimersByTimeAsync(300);
    expect(await checked).toEqual({ resolved: true });
    expect(f.command.mock.calls.length).toBeGreaterThan(4); expect(probes.bucket).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it('keeps a running missing bucket terminal after physical-only settling', async () => {
  vi.useFakeTimers();
  try {
    const f = fixture(), refusal = new Error('LOCAL_OBJECT_STORAGE_BUCKET_UNREADY');
    probes.bucket.mockRejectedValueOnce(refusal);
    const checked = assertLocalObjectStorageReady({ ...f.input, allowStopped: true }).then(
      () => ({ resolved: true, cause: undefined }), cause => ({ resolved: false, cause }));
    await vi.advanceTimersByTimeAsync(2100);
    expect(await checked).toEqual({ resolved: false, cause: refusal });
    expect(probes.bucket).toHaveBeenCalledTimes(1);
  } finally { vi.useRealTimers(); }
});

it.each([undefined, null, false, 0, '', new Error('LOCAL_OBJECT_STORAGE_CREDENTIAL_ARTIFACT_INVALID')])
  ('does not turn unknown/falsy/credential probe failure into stopped recovery: %j', async refusal => {
    const f = fixture();
    probes.bucket.mockImplementationOnce(async () => { stop(f); throw refusal; });
    const checked = await assertLocalObjectStorageReady({ ...f.input, allowStopped: true }).then(
      () => ({ resolved: true, cause: undefined }), cause => ({ resolved: false, cause }));
    expect(checked.resolved).toBe(false); expect(checked.cause).toBe(refusal);
    expect(f.command).toHaveBeenCalledTimes(2); expect(probes.bucket).toHaveBeenCalledTimes(1);
  });

it.each([undefined, null, false, 0, '', new Error('LOCAL_OBJECT_STORAGE_BUCKET_UNREADY')])
  ('preserves a one-shot bucket fence rejection even when it resembles the eligible code: %j', async refusal => {
    const f = fixture(); let failNext = false;
    const current = async () => { if (failNext) { failNext = false; throw refusal; } };
    probes.bucket.mockImplementationOnce(async (_props, checkCurrent) => {
      stop(f); failNext = true; await checkCurrent(); throw new Error('unreachable');
    });
    const checked = await assertLocalObjectStorageReady({ ...f.input, assertCurrent: current, allowStopped: true }).then(
      () => ({ resolved: true, cause: undefined }), cause => ({ resolved: false, cause }));
    expect(checked.resolved).toBe(false); expect(checked.cause).toBe(refusal);
    expect(f.command).toHaveBeenCalledTimes(2);
  });

it.each(['container', 'volume', 'backing'])('refuses changed %s custody after an eligible probe failure', async kind => {
  const f = fixture();
  probes.bucket.mockImplementationOnce(async () => {
    stop(f);
    if (kind === 'container') f.container.Config.Labels['alchemy::archimancy-container-claim'] = 'd'.repeat(64);
    if (kind === 'volume') f.volume.Labels['alchemy::archimancy-volume-claim'] = 'd'.repeat(64);
    if (kind === 'backing') f.mounted.mockRejectedValue(new Error('LOCAL_FIXED_BACKING_MOUNT_IDENTITY_CHANGED'));
    throw new Error('LOCAL_OBJECT_STORAGE_BUCKET_UNREADY');
  });
  await expect(assertLocalObjectStorageReady({ ...f.input, allowStopped: true })).rejects.toThrow(
    kind === 'backing' ? 'LOCAL_FIXED_BACKING_MOUNT_IDENTITY_CHANGED' : 'LOCAL_OBJECT_STORAGE_RETAINED_IDENTITY_INVALID');
  expect(probes.bucket).toHaveBeenCalledTimes(1);
});

it.each(['paused', 'restarting', 'dead'])('does not grant stopped recovery for a %s state', async status => {
  const f = fixture();
  probes.bucket.mockImplementationOnce(async () => {
    f.container.State.Running = false; f.container.State.Status = status;
    throw new Error('LOCAL_OBJECT_STORAGE_BUCKET_UNREADY');
  });
  await expect(assertLocalObjectStorageReady({ ...f.input, allowStopped: true })).rejects.toThrow('LOCAL_OBJECT_STORAGE_RETAINED_IDENTITY_INVALID');
  expect(probes.bucket).toHaveBeenCalledTimes(1);
});


it.each(['remove', 'replace'])('retains captured S3 backing authority across stop settling after callback %s', async mutation => {
  const f = fixture(); let checks = 0;
  const mounted = vi.fn(async () => { if (++checks === 3) throw false; });
  const replacement = vi.fn(async () => {});
  const input = { ...f.input, allowStopped: true, assertBackingMounted: mounted };
  probes.bucket.mockImplementationOnce(async () => {
    stop(f);
    if (mutation === 'remove') Reflect.deleteProperty(input, 'assertBackingMounted');
    else Reflect.set(input, 'assertBackingMounted', replacement);
    throw new Error('LOCAL_OBJECT_STORAGE_BUCKET_UNREADY');
  });
  const checked = await assertLocalObjectStorageReady(input).then(
    () => ({ resolved: true, cause: undefined }), cause => ({ resolved: false, cause }));
  expect(checked.resolved).toBe(false); expect(checked.cause).toBe(false);
  expect(mounted).toHaveBeenCalledTimes(3); expect(replacement).not.toHaveBeenCalled();
  expect(f.command).toHaveBeenCalledTimes(2); expect(probes.bucket).toHaveBeenCalledTimes(1);
});
