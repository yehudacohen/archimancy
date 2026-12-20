import { applicationLocalObjectStorageResourceProps } from './local-s3-resources.js';
import { sameLocalVolumeOptions } from './local-volume-options.js';
import { assertLocalS3BucketReady } from './local-s3-readiness.js';
import { observeLocalProviderBackingMount } from './local-provider-readiness-observation.js';
import { applicationLocalPostgresDockerObservationCommand as docker, type ApplicationLocalPostgresDockerCommand } from './local-postgres-docker-authority.js';

async function observe(context: string, args: readonly string[], assertCurrent: () => Promise<void>, command: ApplicationLocalPostgresDockerCommand): Promise<string> {
  await assertCurrent();
  let value: string;
  try { value = await command(context, args); }
  catch { await assertCurrent(); throw new Error('LOCAL_OBJECT_STORAGE_PHYSICAL_OBSERVATION_FAILED'); }
  await assertCurrent();
  return value;
}
function inspected(value: string): Record<string, unknown> | undefined {
  try { return object(JSON.parse(value)); } catch { throw new Error('LOCAL_OBJECT_STORAGE_PHYSICAL_OBSERVATION_FAILED'); }
}

/** Missing credentials can be created only when the selected physical store is fresh. */
export async function assertLocalObjectStorageArtifactCreationIsFresh(
  contribution: Parameters<typeof applicationLocalObjectStorageResourceProps>[0],
  assertCurrent: () => Promise<void>, command: ApplicationLocalPostgresDockerCommand = docker,
): Promise<void> {
  const props = applicationLocalObjectStorageResourceProps(contribution), context = props.container.context;
  if (typeof context !== 'string') throw new Error('LOCAL_OBJECT_STORAGE_RETAINED_IDENTITY_INVALID');
  for (const [kind, name, field] of [['volume', props.volume.name, '{{.Name}}'], ['container', props.container.name, '{{.Names}}']]) {
    const observed = await observe(context, kind === 'container' ? ['container', 'ls', '--all', '--format', String(field)] : ['volume', 'ls', '--format', String(field)], assertCurrent, command);
    if (observed.split(/\r?\n/u).includes(String(name))) throw new Error('LOCAL_OBJECT_STORAGE_RETAINED_ARTIFACTS_INVALID_NO_REGENERATION');
  }
}

interface Input {
  readonly contribution: Parameters<typeof applicationLocalObjectStorageResourceProps>[0];
  readonly reopen?: boolean;
  readonly containerId: string; readonly volumeClaimToken: string; readonly containerClaimToken: string;
  readonly assertCurrent: () => Promise<void>; readonly command?: ApplicationLocalPostgresDockerCommand; readonly allowStopped?: boolean;
  readonly assertBackingMounted?: () => Promise<void>;
}

/** One complete exact physical/backing proof; no authenticated network probe. */
async function observePhysical(input: Input, current: () => Promise<void>) {
  const props = applicationLocalObjectStorageResourceProps(input.contribution, input.reopen);
  const context = props.container.context;
  const assertBackingMounted = input.assertBackingMounted;
  if (props.fixedCapacityBacking && !assertBackingMounted) throw new Error('LOCAL_FIXED_CAPACITY_MOUNT_AUTHORITY_MISSING');
  if (props.fixedCapacityBacking && assertBackingMounted) {
    await current(); await observeLocalProviderBackingMount(assertBackingMounted, 'LOCAL_OBJECT_STORAGE_PHYSICAL_OBSERVATION_FAILED'); await current();
  }
  if (typeof context !== 'string' || !/^[a-f0-9]{64}$/u.test(input.containerId)
    || !/^[a-f0-9]{64}$/u.test(input.volumeClaimToken) || !/^[a-f0-9]{64}$/u.test(input.containerClaimToken)) throw new Error('LOCAL_OBJECT_STORAGE_RETAINED_IDENTITY_INVALID');
  const command = (args: readonly string[]) => observe(context, args, current, input.command ?? docker);
  const live = inspected(await command(['container', 'inspect', '--format', '{{json .}}', input.containerId]));
  const config = object(live?.Config), state = object(live?.State), host = object(live?.HostConfig);
  const bindings = object(host?.PortBindings), published = bindings?.['8333/tcp'];
  const mounts = Array.isArray(live?.Mounts) ? live.Mounts.map(object) : [];
  const expectedBinds = new Map([
    ['/run/archimancy/s3.json', `${props.artifactDirectory}/s3.json`], ['/entrypoint.sh', `${props.artifactDirectory}/entrypoint.sh`],
  ]);
  if (live?.Id !== input.containerId || live.Name !== `/${props.container.name}`
    || config?.Image !== props.container.image || config.User !== '' || host?.NetworkMode !== 'bridge'
    || host.Privileged !== false || JSON.stringify(config.Cmd) !== JSON.stringify(props.container.command)
    || JSON.stringify(config.Entrypoint) !== JSON.stringify(['/entrypoint.sh'])
    || object(config.Labels)?.['alchemy::archimancy-container-claim'] !== input.containerClaimToken
    || (Array.isArray(config.Env) && config.Env.some(value => typeof value === 'string' && /^(AWS_ACCESS_KEY_ID|AWS_SECRET_ACCESS_KEY|AWS_SESSION_TOKEN)=/u.test(value)))
    || !bindings || Object.keys(bindings).length !== 1 || !Array.isArray(published) || published.length !== 1
    || object(published[0])?.HostIp !== '127.0.0.1' || object(published[0])?.HostPort !== new URL(props.endpoint).port
    || mounts.length !== 3 || mounts.filter(mount => mount?.Type === 'volume' && mount.Name === props.volume.name
      && mount.Destination === '/data' && mount.RW === true).length !== 1
    || [...expectedBinds].some(([destination, source]) => mounts.filter(mount => mount?.Type === 'bind'
      && mount.Source === source && mount.Destination === destination && mount.RW === false).length !== 1)) {
    throw new Error('LOCAL_OBJECT_STORAGE_RETAINED_IDENTITY_INVALID');
  }
  const volume = inspected(await command(['volume', 'inspect', '--format', '{{json .}}', String(props.volume.name)]));
  if (!volume || volume.Name !== props.volume.name || volume.Driver !== 'local'
    || !sameLocalVolumeOptions(volume.Options, props.volume.driverOpts)
    || object(volume.Labels)?.['alchemy::archimancy-volume-claim'] !== input.volumeClaimToken) throw new Error('LOCAL_OBJECT_STORAGE_RETAINED_IDENTITY_INVALID');
  if (props.fixedCapacityBacking && assertBackingMounted) {
    await current(); await observeLocalProviderBackingMount(assertBackingMounted, 'LOCAL_OBJECT_STORAGE_PHYSICAL_OBSERVATION_FAILED'); await current();
  }
  const stopped = state?.Status === 'exited' && state.Running === false;
  const running = state?.Status === 'running' && state.Running === true;
  if (!state || (!running && !stopped) || state.Paused !== false || state.Restarting !== false
    || state.Dead !== false || state.Error !== '') throw new Error('LOCAL_OBJECT_STORAGE_RETAINED_IDENTITY_INVALID');
  return { props, stopped };
}

/** Exact owned physical identity followed by authenticated bucket observation. */
export async function assertLocalObjectStorageReady(input: Input): Promise<void> {
  const captured = Object.freeze({ ...input });
  let authorityFailure: { readonly cause: unknown } | undefined;
  const current = async () => {
    if (authorityFailure !== undefined) throw authorityFailure.cause;
    try { await captured.assertCurrent(); }
    catch (cause) { authorityFailure ??= { cause }; throw cause; }
  };
  const allowStopped = captured.allowStopped === true;
  const initial = await observePhysical(captured, current);
  if (initial.stopped) {
    if (allowStopped) return;
    throw new Error('LOCAL_OBJECT_STORAGE_OWNED_CONTAINER_STOPPED');
  }
  try {
    await assertLocalS3BucketReady(initial.props, current);
  } catch (cause) {
    if (authorityFailure !== undefined) throw authorityFailure.cause;
    // This exact failure is emitted only after private artifacts were read and
    // an authenticated bucket probe failed. Unknown/credential failures do not
    // enter the stop settle path, and the provider probe is never repeated.
    if (!(cause instanceof Error) || cause.message !== 'LOCAL_OBJECT_STORAGE_BUCKET_UNREADY') throw cause;
    const deadline = Date.now() + 2000;
    for (;;) {
      const latest = await observePhysical(captured, current);
      if (latest.stopped) {
        if (allowStopped) return;
        throw new Error('LOCAL_OBJECT_STORAGE_OWNED_CONTAINER_STOPPED');
      }
      if (Date.now() >= deadline) throw cause;
      await current();
      await new Promise(resolve => setTimeout(resolve, 100));
      await current();
    }
  }
  await current();
}
function object(value: unknown): Record<string, unknown> | undefined { return isObject(value) ? value : undefined; }
function isObject(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
