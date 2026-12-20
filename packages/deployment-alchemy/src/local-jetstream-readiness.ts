import { performance } from 'node:perf_hooks';
import { sameLocalVolumeOptions } from './local-volume-options.js';
import { registerLocalProviderProbeObservation, localProviderTransportOutcome, observeLocalProviderBackingMount } from './local-provider-readiness-observation.js';
import { ClosedConnectionError, ConnectionError, RequestError, TimeoutError } from '@nats-io/transport-node';
import { applicationLocalJetStreamResourceProps } from './local-jetstream-resources.js';
import { observeApplicationJetStreamStream, type ApplicationJetStreamStreamState } from './jetstream-stream.js';
import { applicationLocalPostgresDockerObservationCommand as docker, type ApplicationLocalPostgresDockerCommand } from './local-postgres-docker-authority.js';

/** Exact physical and stream readback under the application's existing claim. */
export async function assertLocalJetStreamReady(input: {
  readonly contribution: Parameters<typeof applicationLocalJetStreamResourceProps>[0];
  readonly containerId: string;
  readonly volumeClaimToken: string;
  readonly containerClaimToken: string;
  readonly stream: ApplicationJetStreamStreamState;
  readonly assertCurrent: () => Promise<void>;
  readonly command?: ApplicationLocalPostgresDockerCommand;
  readonly allowStopped?: boolean;
  readonly assertBackingMounted?: () => Promise<void>;
}): Promise<void> {
  const props = applicationLocalJetStreamResourceProps(input.contribution);
  const context = props.container.context;
  const assertBackingMounted = input.assertBackingMounted;
  const borrowedCurrent = input.assertCurrent, capturedCommand = input.command ?? docker;
  let currentFailed = false, currentFailure: unknown;
  const current = async () => {
    if (currentFailed) throw currentFailure;
    try { await borrowedCurrent(); }
    catch (cause) { currentFailed = true; currentFailure = cause; throw cause; }
  };
  const containerId = input.containerId, volumeClaimToken = input.volumeClaimToken, containerClaimToken = input.containerClaimToken;
  const retainedStream = input.stream, allowStopped = input.allowStopped === true;
  if (typeof context !== 'string' || !/^[a-f0-9]{64}$/u.test(containerId)
    || !/^[a-f0-9]{64}$/u.test(volumeClaimToken) || !/^[a-f0-9]{64}$/u.test(containerClaimToken)) {
    throw new Error('LOCAL_JETSTREAM_RETAINED_IDENTITY_INVALID');
  }
  const command = async (args: readonly string[]) => {
    await current();
    let value: string;
    try { value = await capturedCommand(context, args); }
    catch { await current(); throw new Error('LOCAL_JETSTREAM_PHYSICAL_OBSERVATION_FAILED'); }
    await current(); return value;
  };
  const observePhysical = async (): Promise<boolean> => {
    if (props.fixedCapacityBacking && !assertBackingMounted) throw new Error('LOCAL_FIXED_CAPACITY_MOUNT_AUTHORITY_MISSING');
    if (props.fixedCapacityBacking && assertBackingMounted) {
      await current(); await observeLocalProviderBackingMount(assertBackingMounted, 'LOCAL_JETSTREAM_PHYSICAL_OBSERVATION_FAILED'); await current();
    }
    const live = object(JSON.parse(await command(['container', 'inspect', '--format', '{{json .}}', containerId])));
    const state = object(live?.State), config = object(live?.Config), host = object(live?.HostConfig);
    const bindings = object(host?.PortBindings), published = bindings?.['4222/tcp'];
    const mounts = Array.isArray(live?.Mounts) ? live.Mounts.map(object) : [];
    const labels = object(config?.Labels);
    if (live?.Id !== containerId || live.Name !== `/${props.container.name}`
      || config?.Image !== props.container.image || host?.NetworkMode !== 'bridge'
      || labels?.['alchemy::archimancy-container-claim'] !== containerClaimToken
      || !bindings || Object.keys(bindings).length !== 1 || !Array.isArray(published) || published.length !== 1
      || object(published[0])?.HostIp !== '127.0.0.1' || object(published[0])?.HostPort !== new URL(props.endpoint).port
      || mounts.length !== 1 || mounts[0]?.Type !== 'volume' || mounts[0].Name !== props.volume.name
      || mounts[0].Destination !== '/data' || mounts[0].RW !== true) {
      throw new Error('LOCAL_JETSTREAM_RETAINED_IDENTITY_INVALID');
    }
    const volume = object(JSON.parse(await command(['volume', 'inspect', '--format', '{{json .}}', String(props.volume.name)])));
    if (!volume || volume.Name !== props.volume.name || volume.Driver !== 'local'
      || !sameLocalVolumeOptions(volume.Options, props.volume.driverOpts) || object(volume.Labels)?.['alchemy::archimancy-volume-claim'] !== volumeClaimToken) {
      throw new Error('LOCAL_JETSTREAM_RETAINED_IDENTITY_INVALID');
    }
    if (props.fixedCapacityBacking && assertBackingMounted) {
      await current(); await observeLocalProviderBackingMount(assertBackingMounted, 'LOCAL_JETSTREAM_PHYSICAL_OBSERVATION_FAILED'); await current();
    }
    const healthyFlags = state?.Paused === false && state.Restarting === false && state.Dead === false;
    const stopped = healthyFlags && state?.Status === 'exited' && state.Running === false;
    const running = healthyFlags && state?.Status === 'running' && state.Running === true;
    if (!stopped && !running) throw new Error('LOCAL_JETSTREAM_RETAINED_IDENTITY_INVALID');
    return stopped;
  };
  if (await observePhysical()) {
    if (allowStopped) return;
    throw new Error('LOCAL_JETSTREAM_OWNED_CONTAINER_STOPPED');
  }
  const probeBegan = performance.now();
  try {
    const observed = await observeApplicationJetStreamStream(props.streamInput, undefined,
      { stream: retainedStream }, current, props.streamInput.implementationId + '.stream');
    await current();
    if (!observed) {
      const cause = new Error('LOCAL_JETSTREAM_STREAM_UNREADY');
      registerLocalProviderProbeObservation(cause, { check: 'stream-read', outcome: 'not-found',
        elapsedMs: Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(performance.now() - probeBegan))), deadlineMs: 2000 });
      throw cause;
    }
  } catch (cause) {
    const probeElapsedMs = Math.min(Number.MAX_SAFE_INTEGER, Math.max(0, Math.floor(performance.now() - probeBegan)));
    if (currentFailed) throw currentFailure;
    if (!jetStreamTransportUnavailable(cause)) throw cause;
    // Read-only settle: a broker transport can fail before Docker finishes stop.
    // Reprove full container/volume/backing custody, never repeat the broker probe.
    const deadline = Date.now() + 2000;
    for (;;) {
      if (await observePhysical()) {
        if (allowStopped) return;
        throw new Error('LOCAL_JETSTREAM_OWNED_CONTAINER_STOPPED');
      }
      if (Date.now() >= deadline) {
        const failure = new Error('LOCAL_JETSTREAM_STREAM_UNREADY');
        registerLocalProviderProbeObservation(failure, { check: 'stream-read',
          outcome: cause instanceof TimeoutError || cause instanceof RequestError && cause.cause instanceof TimeoutError ? 'timed-out'
            : localProviderTransportOutcome(cause) === 'timed-out' ? 'timed-out' : 'connection-unavailable',
          elapsedMs: probeElapsedMs, deadlineMs: 2000 });
        throw failure;
      }
      await current();
      await new Promise(resolve => setTimeout(resolve, 100));
      await current();
    }
  }
}

function jetStreamTransportUnavailable(cause: unknown): boolean {
  return cause instanceof ConnectionError || cause instanceof TimeoutError || cause instanceof ClosedConnectionError
    || (cause instanceof RequestError && (cause.isNoResponders() || cause.cause instanceof ConnectionError
      || cause.cause instanceof TimeoutError || cause.cause instanceof ClosedConnectionError));
}

function object(value: unknown): Record<string, unknown> | undefined {
  return isObject(value) ? value : undefined;
}
function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
