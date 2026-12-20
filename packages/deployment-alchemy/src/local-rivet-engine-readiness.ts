import * as LocalProvider from 'alchemy/Local/LocalProvider';
import { Resource } from 'alchemy/Resource';
import * as Effect from 'effect/Effect';
import { readApplicationLocalRivetEngineArtifacts } from './local-rivet-engine-artifacts.js';
import { applicationLocalPostgresDockerObservationCommand as docker, type ApplicationLocalPostgresDockerCommand } from './local-postgres-docker-authority.js';
import { applicationLocalRivetEngineResourceProps } from './local-rivet-engine-resources.js';

interface Props {
  readonly endpoint: string; readonly port: number; readonly namespace: string; readonly pool: string;
  /** Every serverful node pool configured on this engine (actor pool plus any joined event-log stream pool). */
  readonly pools?: readonly string[];
  readonly artifactDirectory: string; readonly containerId: string;
}
export interface Readiness extends Resource<'Archimancy.Local.RivetEngineReadiness', Props, { readonly name: string }> {}
export const ApplicationLocalRivetEngineReadiness = Resource<Readiness>('Archimancy.Local.RivetEngineReadiness');

/**
 * The engine answers its health check and every serverful node pool workloads
 * join is configured. Configuring pools is idempotent engine installation work,
 * done here before any workload starts.
 */
export async function assertLocalRivetEngineReady(input: Omit<Props, 'containerId'>, assertCurrent: () => Promise<void>, wait = false): Promise<void> {
  let endpoint: URL;
  try { endpoint = new URL(input.endpoint); } catch { throw new Error('LOCAL_RIVET_ENGINE_READINESS_CONFIGURATION_INVALID'); }
  const pools = input.pools?.length ? [...input.pools] : [input.pool];
  if (endpoint.protocol !== 'http:' || endpoint.hostname !== '127.0.0.1' || endpoint.port !== String(input.port)
    || endpoint.pathname !== '/' || endpoint.search || endpoint.hash || endpoint.username || endpoint.password
    || !/^[a-z0-9][a-z0-9-]{0,62}$/u.test(input.namespace) || !/^[a-z0-9][a-z0-9-]{0,62}$/u.test(input.pool)
    || !pools.includes(input.pool) || new Set(pools).size !== pools.length
    || pools.some(pool => !/^[a-z0-9][a-z0-9-]{0,62}$/u.test(pool))) {
    throw new Error('LOCAL_RIVET_ENGINE_READINESS_CONFIGURATION_INVALID');
  }
  const token = (await readApplicationLocalRivetEngineArtifacts(input.artifactDirectory, input.port, assertCurrent)).token();
  const deadline = Date.now() + (wait ? 60_000 : 5_000);
  const request = async (path: string, init: RequestInit = {}) => {
    try {
      const response = await fetch(new URL(path, endpoint), { ...init, redirect: 'error', signal: AbortSignal.timeout(5_000) });
      await response.body?.cancel();
      return response.status;
    } catch { return 0; }
  };
  // The engine starts with only the `default` namespace. Another namespace is
  // created first, as the Kubernetes control-plane graph does; a pool in a
  // missing namespace never configures.
  let namespaceReady = input.namespace === 'default';
  const ensureNamespace = async () => {
    if (namespaceReady) return true;
    const created = await request('/namespaces', {
      method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ name: input.namespace }),
    });
    if (created === 200 || created === 201 || created === 409) {
      namespaceReady = true;
      return true;
    }
    try {
      const response = await fetch(new URL(`/namespaces?name=${input.namespace}`, endpoint), {
        headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal: AbortSignal.timeout(5_000) });
      let body = '';
      if (response.ok) {
        body = await response.text();
      } else {
        await response.body?.cancel();
      }
      namespaceReady = body.includes(`"name":"${input.namespace}"`);
    } catch { namespaceReady = false; }
    return namespaceReady;
  };
  const configurePool = async (pool: string) => {
    if (!await ensureNamespace()) return false;
    const status = await request(`/pools/${pool}?namespace=${input.namespace}`, {
      method: 'PUT', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ drain_on_version_upgrade: true }),
    });
    return status >= 200 && status < 300;
  };
  for (;;) {
    await assertCurrent();
    const healthStatus = await request('/health');
    let ready = healthStatus >= 200 && healthStatus < 300;
    for (const pool of pools) {
      if (!ready) break;
      if (wait) {
        ready = await configurePool(pool);
      } else {
        // Live steady-state probes stay read-only when the pool is already configured,
        // avoiding periodic write mutations under active actor/event-log traffic.
        const getStatus = await request(`/pools/${pool}?namespace=${input.namespace}`, {
          method: 'GET', headers: { authorization: `Bearer ${token}` },
        });
        ready = (getStatus >= 200 && getStatus < 300) || (getStatus === 404 && await configurePool(pool));
      }
    }
    await assertCurrent();
    if (ready) return;
    if (Date.now() >= deadline) throw new Error('LOCAL_RIVET_ENGINE_UNREADY');
    await new Promise(resolve => setTimeout(resolve, 250));
  }
}

/** The readiness resource is part of the application's existing provider collection. */
export function applicationLocalRivetEngineReadinessProvider(assertCurrent: () => Promise<void>) {
  return LocalProvider.make(ApplicationLocalRivetEngineReadiness, import.meta.url, Effect.succeed({
    start: ({ news }: LocalProvider.StartContext<Readiness, LocalProvider.DefaultLocalConfig<Readiness>>) => Effect.gen(function* () {
      if (!/^[a-f0-9]{64}$/u.test(news.containerId)) throw new Error('LOCAL_RIVET_ENGINE_CONTAINER_IDENTITY_INVALID');
      yield* Effect.promise(() => assertLocalRivetEngineReady(news, assertCurrent, true));
      return { name: `${news.pool}` };
    }),
  }));
}

interface PhysicalInput {
  readonly contribution: Parameters<typeof applicationLocalRivetEngineResourceProps>[0];
  readonly containerId: string; readonly volumeClaimToken: string; readonly containerClaimToken: string;
  readonly assertCurrent: () => Promise<void>; readonly command?: ApplicationLocalPostgresDockerCommand; readonly allowStopped?: boolean;
}

/** Missing private artifacts may be created only when the engine's volume and container are absent. */
export async function assertLocalRivetEngineArtifactCreationIsFresh(contribution: PhysicalInput['contribution'],
  assertCurrent: () => Promise<void>, command: ApplicationLocalPostgresDockerCommand = docker): Promise<void> {
  const props = applicationLocalRivetEngineResourceProps(contribution), context = String(props.container.context);
  for (const [args, name] of [[['volume', 'ls', '--format', '{{.Name}}'], props.volume.name],
    [['container', 'ls', '--all', '--format', '{{.Names}}'], props.container.name]] as const) {
    await assertCurrent();
    const observed = await command(context, args);
    await assertCurrent();
    if (observed.split(/\r?\n/u).includes(String(name))) throw new Error('LOCAL_RIVET_ENGINE_RETAINED_ARTIFACTS_INVALID_NO_REGENERATION');
  }
}

/** Exact owned physical identity, then the engine's health and pool. */
export async function assertLocalRivetEngineOwnedReady(input: PhysicalInput): Promise<void> {
  const props = applicationLocalRivetEngineResourceProps(input.contribution), context = String(props.container.context);
  if (!/^[a-f0-9]{64}$/u.test(input.containerId) || !/^[a-f0-9]{64}$/u.test(input.volumeClaimToken)
    || !/^[a-f0-9]{64}$/u.test(input.containerClaimToken)) throw new Error('LOCAL_RIVET_ENGINE_RETAINED_IDENTITY_INVALID');
  const observe = async (args: readonly string[]) => {
    await input.assertCurrent();
    let value: string;
    try { value = await (input.command ?? docker)(context, args); } catch { throw new Error('LOCAL_RIVET_ENGINE_PHYSICAL_OBSERVATION_FAILED'); }
    await input.assertCurrent();
    try { return object(JSON.parse(value)); } catch { throw new Error('LOCAL_RIVET_ENGINE_PHYSICAL_OBSERVATION_FAILED'); }
  };
  const live = await observe(['container', 'inspect', '--format', '{{json .}}', input.containerId]);
  const config = object(live?.Config), state = object(live?.State), host = object(live?.HostConfig);
  const bindings = object(host?.PortBindings), published = bindings?.['6420/tcp'];
  const mounts = Array.isArray(live?.Mounts) ? live.Mounts.map(object) : [];
  if (live?.Id !== input.containerId || live.Name !== `/${props.container.name}`
    || config?.Image !== props.container.image || host?.NetworkMode !== 'bridge' || host.Privileged !== false
    || JSON.stringify(config.Cmd) !== JSON.stringify(props.container.command)
    || object(config.Labels)?.['alchemy::archimancy-container-claim'] !== input.containerClaimToken
    || (Array.isArray(config.Env) && config.Env.some(value => typeof value === 'string' && value.startsWith('RIVET__AUTH__')))
    || !bindings || Object.keys(bindings).length !== 1 || !Array.isArray(published) || published.length !== 1
    || object(published[0])?.HostIp !== '127.0.0.1' || object(published[0])?.HostPort !== String(props.port)
    || mounts.length !== 2
    || mounts.filter(mount => mount?.Type === 'volume' && mount.Name === props.volume.name && mount.Destination === '/var/lib/rivet' && mount.RW === true).length !== 1
    || mounts.filter(mount => mount?.Type === 'bind' && mount.Source === `${props.artifactDirectory}/engine.json`
      && mount.Destination === '/run/archimancy/engine.json' && mount.RW === false).length !== 1) {
    throw new Error('LOCAL_RIVET_ENGINE_RETAINED_IDENTITY_INVALID');
  }
  const volume = await observe(['volume', 'inspect', '--format', '{{json .}}', String(props.volume.name)]);
  if (!volume || volume.Name !== props.volume.name || volume.Driver !== 'local'
    || object(volume.Labels)?.['alchemy::archimancy-volume-claim'] !== input.volumeClaimToken) throw new Error('LOCAL_RIVET_ENGINE_RETAINED_IDENTITY_INVALID');
  const stopped = state?.Status === 'exited' && state.Running === false;
  const running = state?.Status === 'running' && state.Running === true;
  if (!state || (!running && !stopped) || state.Paused !== false || state.Restarting !== false || state.Dead !== false) {
    throw new Error('LOCAL_RIVET_ENGINE_RETAINED_IDENTITY_INVALID');
  }
  if (stopped) {
    if (input.allowStopped === true) return;
    throw new Error('LOCAL_RIVET_ENGINE_OWNED_CONTAINER_STOPPED');
  }
  await assertLocalRivetEngineReady({ endpoint: props.endpoint, port: props.port, namespace: props.namespace,
    pool: props.pool, pools: props.pools, artifactDirectory: props.artifactDirectory }, input.assertCurrent);
}

function object(value: unknown): Record<string, unknown> | undefined { return isObject(value) ? value : undefined; }
function isObject(value: unknown): value is Record<string, unknown> { return value !== null && typeof value === 'object' && !Array.isArray(value); }
