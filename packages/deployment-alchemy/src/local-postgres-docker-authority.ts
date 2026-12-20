import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import type { ApplicationLocalPostgresResourceInput } from './local-postgres-resources.js';
import { applicationLocalPostgresResourceProps } from './local-postgres-resources.js';

const execute = promisify(execFile);

/**
 * Read-only physical admission before a native deployment obtains mutation
 * authority. Docker context names are aliases, not physical scope identities.
 * The result is an observation, never an Alchemy adoption or migration grant.
 */
export interface ApplicationLocalPostgresDockerObservation {
  readonly implementationId: string;
  readonly context: string;
  readonly daemonId: string;
  readonly containerName: string;
  readonly volumeName: string;
  readonly port: number;
  readonly existingContainerId?: string;
  readonly stopped?: true;
}

export interface ApplicationLocalPostgresRetainedIdentity {
  readonly implementationId: string;
  readonly daemonId: string;
  readonly containerId: string;
  readonly containerName: string;
  readonly volumeName: string;
  readonly port: number;
}

export type ApplicationLocalPostgresDockerCommand = (context: string, args: readonly string[]) => Promise<string>;

/** @internal Shared source-owned CLI reader; callers supply fixed observation commands. */
export const applicationLocalPostgresDockerObservationCommand: ApplicationLocalPostgresDockerCommand = async (context, args) =>
  (await execute('docker', ['--context', context, ...args], {
    timeout: 30_000, maxBuffer: 1024 * 1024,
  })).stdout.trim();

/**
 * Check the complete sibling set as one physical authority domain. A fresh
 * deployment may not adopt a pre-existing name or volume. A retained run may
 * observe only an exact prior identity supplied by its fenced state owner;
 * this check alone cannot transfer that ownership.
 */
export async function observeApplicationLocalPostgresDockerAuthorities(
  resources: readonly ApplicationLocalPostgresResourceInput[],
  retained: readonly ApplicationLocalPostgresRetainedIdentity[] = [],
  command: ApplicationLocalPostgresDockerCommand = applicationLocalPostgresDockerObservationCommand,
): Promise<readonly ApplicationLocalPostgresDockerObservation[]> {
  return observeDockerAuthorities(resources, retained, command, false);
}

/** @internal Current API lifetime may reconcile an exact owned stopped identity, never adopt one. */
export function observeApplicationLocalPostgresDockerReconciliationAuthorities(
  resources: readonly ApplicationLocalPostgresResourceInput[],
  retained: readonly ApplicationLocalPostgresRetainedIdentity[],
  command: ApplicationLocalPostgresDockerCommand = applicationLocalPostgresDockerObservationCommand,
  signal?: AbortSignal,
): Promise<readonly ApplicationLocalPostgresDockerObservation[]> {
  const scopedCommand: ApplicationLocalPostgresDockerCommand = async (context, args) => {
    signal?.throwIfAborted();
    const result = await command(context, args);
    signal?.throwIfAborted();
    return result;
  };
  return observeDockerAuthorities(resources, retained, scopedCommand, true);
}

async function observeDockerAuthorities(resources: readonly ApplicationLocalPostgresResourceInput[],
  retained: readonly ApplicationLocalPostgresRetainedIdentity[], command: ApplicationLocalPostgresDockerCommand,
  allowStopped: boolean): Promise<readonly ApplicationLocalPostgresDockerObservation[]> {
  const fail = (code: string): never => { throw new Error(`LOCAL_POSTGRES_${code}`); };
  const captured = resources.map(resource => structuredClone(resource));
  const retainedById = new Map(retained.map(record => [record.implementationId, structuredClone(record)]));
  if (retainedById.size !== retained.length || retained.length > captured.length) fail('RETAINED_IDENTITY_AMBIGUOUS');
  const daemonByContext = new Map<string, string>();
  const observations: ApplicationLocalPostgresDockerObservation[] = [];
  const physical = new Set<string>();
  const logical = new Set<string>();
  for (const resource of captured) {
    applicationLocalPostgresResourceProps(resource);
    if (logical.has(resource.implementationId)) fail('IMPLEMENTATION_IDENTITY_COLLISION');
    logical.add(resource.implementationId);
    let daemonId = daemonByContext.get(resource.context);
    if (!daemonId) {
      try { daemonId = await command(resource.context, ['info', '--format', '{{.ID}}']); }
      catch { return fail('DOCKER_CONTEXT_UNRESOLVED'); }
      if (!daemonId || /[\r\n\0]/u.test(daemonId)) fail('DOCKER_DAEMON_IDENTITY_INVALID');
      daemonByContext.set(resource.context, daemonId);
    }
    for (const claim of [`container:${resource.containerName}`, `volume:${resource.volumeName}`, `port:${resource.port}`]) {
      const key = `${daemonId}:${claim}`;
      if (physical.has(key)) fail('PHYSICAL_IDENTITY_COLLISION');
      physical.add(key);
    }
    const prior = retainedById.get(resource.implementationId);
    if (prior && (prior.daemonId !== daemonId || prior.containerName !== resource.containerName
      || prior.volumeName !== resource.volumeName || prior.port !== resource.port
      || !/^[a-f0-9]{64}$/u.test(prior.containerId))) fail('RETAINED_IDENTITY_AMBIGUOUS');
    const inventory = async () => {
      const [containers, volumes, published] = await Promise.all([
        command(resource.context, ['container', 'ls', '--all', '--format', '{{.Names}}']),
        command(resource.context, ['volume', 'ls', '--format', '{{.Name}}']),
        command(resource.context, ['container', 'ls', '--all', '--filter', `publish=${resource.port}`, '--format', '{{.ID}}']),
      ]);
      return { containerNames: lines(containers), volumeNames: lines(volumes), publishedIds: lines(published) };
    };
    // A busy daemon can fail one listing transiently; retry once. Ownership
    // decisions below use only a complete inventory.
    let observed: Awaited<ReturnType<typeof inventory>>;
    try { observed = await inventory().catch(() => inventory()); }
    catch { return fail('DOCKER_INVENTORY_UNAVAILABLE'); }
    const { containerNames, volumeNames, publishedIds } = observed;
    const containerExists = containerNames.includes(resource.containerName);
    const volumeExists = volumeNames.includes(resource.volumeName);
    let stopped = false;
    if (!prior) {
      // Names are the selected Local identities, not credentials.
      if (containerExists || volumeExists) throw new Error('LOCAL_POSTGRES_FOREIGN_RESOURCE_PRESENT: member=' + resource.implementationId
        + (containerExists ? '; container=' + resource.containerName : '') + (volumeExists ? '; volume=' + resource.volumeName : ''));
      if (publishedIds.length) fail('PORT_IN_USE');
    } else {
      if (!containerExists || !volumeExists) fail('RETAINED_IDENTITY_MISSING');
      let inspected: unknown;
      try { inspected = JSON.parse(await command(resource.context, ['container', 'inspect', '--format', '{{json .}}', prior.containerId])); }
      catch { return fail('RETAINED_IDENTITY_MISSING'); }
      if (!matchesRetainedContainer(inspected, prior, resource, allowStopped)) fail('RETAINED_IDENTITY_AMBIGUOUS');
      stopped = object(object(inspected)?.State)?.Status === 'exited' && object(object(inspected)?.State)?.Running === false;
      if (publishedIds.some(id => !prior.containerId.startsWith(id))) fail('PORT_IN_USE');
    }
    observations.push(Object.freeze<ApplicationLocalPostgresDockerObservation>({
      implementationId: resource.implementationId, context: resource.context, daemonId,
      containerName: resource.containerName, volumeName: resource.volumeName, port: resource.port,
      ...(prior ? { existingContainerId: prior.containerId } : {}),
      ...(stopped ? { stopped: true } : {}),
    }));
  }
  if ([...retainedById.keys()].some(id => !logical.has(id))) fail('RETAINED_IDENTITY_AMBIGUOUS');
  return Object.freeze(observations);
}

function lines(value: string): string[] { return value.split(/\r?\n/u).filter(Boolean); }

function object(value: unknown): Record<string, unknown> | undefined {
  // typecast: inspect JSON has only an object envelope here; individual fields are checked before admission.
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}

function matchesRetainedContainer(value: unknown, prior: ApplicationLocalPostgresRetainedIdentity,
  resource: ApplicationLocalPostgresResourceInput, allowStopped: boolean): boolean {
  const record = object(value);
  const host = object(record?.HostConfig);
  const network = object(record?.NetworkSettings);
  const networks = object(network?.Networks);
  const hostBindings = object(host?.PortBindings);
  const actualBindings = object(network?.Ports);
  const state = object(record?.State);
  const stopped = allowStopped && state?.Status === 'exited' && state.Running === false;
  const unbound = stopped && actualBindings !== undefined
    && (Object.keys(actualBindings).length === 0 || (Object.keys(actualBindings).length === 1
      && Object.hasOwn(actualBindings, '5432/tcp') && actualBindings['5432/tcp'] === null));
  const mounts = Array.isArray(record?.Mounts) ? record.Mounts : [];
  return record?.Id === prior.containerId && record.Name === `/${prior.containerName}`
    && object(record.Config)?.Image === resource.image
    && host?.NetworkMode === 'bridge'
    && exactApplicationLocalPostgresLoopbackBinding(hostBindings, prior.port)
    && (exactApplicationLocalPostgresLoopbackBinding(actualBindings, prior.port) || unbound)
    && !!networks && Object.keys(networks).length === 1 && Object.hasOwn(networks, 'bridge')
    && exactApplicationLocalPostgresMounts(mounts, resource);
}

export function exactApplicationLocalPostgresLoopbackBinding(bindings: Record<string, unknown> | undefined, port: number): boolean {
  if (!bindings || Object.keys(bindings).length !== 1 || !Object.hasOwn(bindings, '5432/tcp')) return false;
  const published = bindings['5432/tcp'];
  return Array.isArray(published) && published.length === 1
    && object(published[0])?.HostIp === '127.0.0.1'
    && object(published[0])?.HostPort === String(port);
}

export function exactApplicationLocalPostgresMounts(mounts: readonly unknown[], resource: ApplicationLocalPostgresResourceInput, host?: string): boolean {
  const placed = applicationLocalPostgresResourceProps(resource, host === undefined ? {} : { host }).container.volumes ?? [];
  const expected = placed.map(volume => volume.containerPath === '/var/lib/postgresql/data'
    ? { type: 'volume', name: resource.volumeName, destination: volume.containerPath, writable: true }
    : { type: 'bind', source: volume.hostPath, destination: volume.containerPath, writable: false });
  if (mounts.length !== expected.length) return false;
  const seen = new Set<string>();
  return mounts.every(candidate => {
    const mount = object(candidate);
    const destination = mount?.Destination;
    const match = expected.find(entry => entry.destination === destination);
    if (!match || typeof destination !== 'string' || seen.has(destination)) return false;
    seen.add(destination);
    return mount?.Type === match.type && mount.RW === match.writable
      && (match.type === 'volume' ? mount.Name === match.name : mount.Source === match.source);
  });
}
