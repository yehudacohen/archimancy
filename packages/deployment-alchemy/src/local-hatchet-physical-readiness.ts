// typecast-file-boundary: Docker inspect documents are erased JSON; every admitted field is checked against selected and retained identities.
import { createHash } from 'node:crypto';
import postgres from 'postgres';
import { applicationLocalSqlRetirement } from './local-sql-retirement.js';
import { captureLocalHatchetRootRecordIds, readLocalHatchetOperationalRootRecords } from './local-hatchet-root-records.js';
import { localHatchetRootRecordRetirementFailure } from './local-hatchet-root-record-owner.js';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { localHatchetLiteImage, localHatchetPostgresImage } from '@archimancy/deployment-contract';
import { applicationLocalHatchetResourceProps } from './local-hatchet-resources.js';
import { isApplicationLocalHatchetCredentialCapability, readApplicationLocalHatchetArtifacts,
  type ApplicationLocalHatchetCredentialCapability } from './local-hatchet-artifacts.js';
import { registerApplicationRecoveryFailureDiagnostic } from './application-failure-diagnostics.js';
import { assertLocalHatchetDatabaseReady, assertLocalHatchetReady, localHatchetDatabaseFailureObservation, type LocalHatchetRunningDatabaseFailureObservation } from './local-hatchet-readiness.js';
import type { ApplicationLocalPostgresDockerCommand } from './local-postgres-docker-authority.js';

const execute = promisify(execFile);
const docker: ApplicationLocalPostgresDockerCommand = async (context, args) =>
  (await execute('docker', ['--context', context, ...args], { timeout: 30000, maxBuffer: 2 * 1024 * 1024 })).stdout.trim();
const hex = (value: string) => /^[a-f0-9]{64}$/u.test(value);

export interface ApplicationLocalHatchetRetainedIdentity {
  readonly daemonId: string;
  readonly networkId: string;
  readonly databaseContainerId: string;
  readonly containerId: string;
}
export interface ApplicationLocalHatchetPhysicalObservation extends ApplicationLocalHatchetRetainedIdentity {
  readonly implementationId: string;
  readonly databaseStopped: boolean;
  readonly containerStopped: boolean;
}
interface Input {
  readonly contribution: Parameters<typeof applicationLocalHatchetResourceProps>[0];
  readonly implementation: Parameters<typeof applicationLocalHatchetResourceProps>[1];
  readonly allocation: Parameters<typeof applicationLocalHatchetResourceProps>[2];
  readonly images: Parameters<typeof applicationLocalHatchetResourceProps>[3];
  readonly retained: ApplicationLocalHatchetRetainedIdentity;
  readonly credential: ApplicationLocalHatchetCredentialCapability;
  readonly networkClaimToken: string;
  readonly volumeClaimToken: string;
  readonly databaseContainerClaimToken: string;
  readonly containerClaimToken: string;
  readonly assertCurrent: () => Promise<void>;
  readonly authorityLost?: AbortSignal;
  readonly command?: ApplicationLocalPostgresDockerCommand;
  readonly allowStopped?: boolean;
  readonly reopen?: boolean;
  readonly observeDatabaseFailure?: (observation: LocalHatchetRunningDatabaseFailureObservation) => void;
}

/**
 * Exact read-only physical/key custody, before any recovery mutation. Missing,
 * foreign, changed, paused/restarting/dead and partial bootstrap are terminal.
 * A successful observation is not an adoption or standalone mutation grant.
 */
export async function observeApplicationLocalHatchetPhysicalAuthority(input: Input): Promise<ApplicationLocalHatchetPhysicalObservation> {
  return (await observePhysical(input)).observation;
}
async function observePhysical(input: Input) {
  const props = applicationLocalHatchetResourceProps(input.contribution, input.implementation, input.allocation, input.images, input.reopen);
  const allocation = props.allocation;
  const retained = Object.freeze({ ...input.retained });
  const credential = input.credential;
  const claims = Object.freeze({ network: input.networkClaimToken, volume: input.volumeClaimToken,
    database: input.databaseContainerClaimToken, engine: input.containerClaimToken });
  if (allocation.postgresImage !== localHatchetPostgresImage || allocation.liteImage !== localHatchetLiteImage
    || !retained.daemonId || /[\r\n\0]/u.test(retained.daemonId) || retained.daemonId.length > 512
    || ![retained.networkId, retained.databaseContainerId, retained.containerId, ...Object.values(claims)].every(hex)
    || retained.databaseContainerId === retained.containerId || !isApplicationLocalHatchetCredentialCapability(credential)) {
    invalid();
  }
  const assertCurrent = input.assertCurrent, authorityLost = input.authorityLost, command = input.command ?? docker;
  const current = async () => { authorityLost?.throwIfAborted(); await assertCurrent(); authorityLost?.throwIfAborted(); };
  const read = async (args: readonly string[]) => {
    await current(); let value: string;
    try { value = await command(allocation.context, args); }
    catch { await current(); throw new Error('LOCAL_HATCHET_PHYSICAL_OBSERVATION_FAILED'); }
    await current(); return value;
  };
  if (await read(['info', '--format', '{{.ID}}']) !== retained.daemonId) invalid();
  const document = async (kind: 'image' | 'container' | 'network' | 'volume', identity: string) =>
    inspected(await read([kind, 'inspect', '--format', '{{json .}}', identity]));
  // Image metadata comes from the exact pinned content reference under the
  // same daemon fence. It supplies baked public Env/Entrypoint/ImageID values
  // without guessing package-version environment or accepting caller extras.
  const databaseImage = await document('image', allocation.postgresImage);
  const engineImage = await document('image', allocation.liteImage);
  const database = await document('container', retained.databaseContainerId);
  const engine = await document('container', retained.containerId);
  const network = await document('network', retained.networkId);
  const bridge = await document('network', 'bridge');
  const volume = await document('volume', allocation.databaseVolumeName);
  const bridgeId = string(bridge.Id);
  if (!hex(bridgeId) || bridge.Name !== 'bridge' || bridge.Driver !== 'bridge'
    || network.Id !== retained.networkId || network.Name !== allocation.networkName || network.Driver !== 'bridge'
    || network.Scope !== 'local' || network.Internal !== false || network.EnableIPv6 !== false || network.Ingress !== false
    || record(network.Labels)?.['alchemy::archimancy-network-claim'] !== claims.network
    || volume.Name !== allocation.databaseVolumeName || volume.Driver !== 'local' || volume.Scope !== 'local'
    || record(volume.Labels)?.['alchemy::archimancy-volume-claim'] !== claims.volume
    || !empty(record(volume.Options)) || !empty(record(network.Options))) invalid();
  const databaseStopped = container(database, databaseImage, {
    id: retained.databaseContainerId, name: allocation.databaseContainerName, image: allocation.postgresImage,
    claim: claims.database, command: props.db.command ?? [], environment: props.db.environment ?? {},
    ports: { '5432/tcp': String(allocation.databasePort) },
    mounts: [{ type: 'volume', name: allocation.databaseVolumeName, destination: '/var/lib/postgresql/data', writable: true },
      { type: 'bind', source: `${allocation.artifactDirectory}/postgres-password`, destination: '/run/archimancy/postgres-password', writable: false }],
    networkName: allocation.networkName, networkId: retained.networkId, bridgeId, alias: allocation.databaseAlias,
  });
  const containerStopped = container(engine, engineImage, {
    id: retained.containerId, name: allocation.liteContainerName, image: allocation.liteImage,
    claim: claims.engine, command: props.lite.command ?? [], environment: {},
    ports: { '8888/tcp': String(allocation.apiPort), '7070/tcp': String(allocation.grpcPort) },
    mounts: [{ type: 'bind', source: allocation.artifactDirectory, destination: '/config', writable: true },
      { type: 'bind', source: `${allocation.artifactDirectory}/start-hatchet.sh`, destination: '/run/archimancy/start-hatchet.sh', writable: false },
      { type: 'bind', source: `${allocation.artifactDirectory}/postgres-password`, destination: '/run/archimancy/postgres-password', writable: false }],
    networkName: allocation.networkName, networkId: retained.networkId, bridgeId,
  });
  const attached = record(network.Containers);
  if (!attached || Object.keys(attached).some(id => id !== retained.databaseContainerId && id !== retained.containerId)) invalid();
  for (const [id, name, stopped] of [[retained.databaseContainerId, allocation.databaseContainerName, databaseStopped],
    [retained.containerId, allocation.liteContainerName, containerStopped]] as const) {
    const member = record(attached[id]);
    // Docker removes inactive endpoints from network Containers while retaining
    // the selected configured network/alias on stopped container readback.
    if ((!stopped && !member) || (member && member.Name !== name)) invalid();
  }
  // Read complete retained state before a stopped classification. Missing,
  // expired/replaced token, changed key/config or partial bootstrap never gets
  // the recoverable stopped code, even when a physical container also exited.
  await readApplicationLocalHatchetArtifacts(props.artifacts, current, credential);
  await current();
  const observation = Object.freeze({ implementationId: props.implementationId, ...retained, databaseStopped, containerStopped });
  return { observation, props, credential, current, authorityLost };
}

/** @internal The existing selected native owner supplies this input. No caller
 * coordinates/tenant/SQL; no engine mutation or stopped-container recovery.
 * Own max-one diagnostic pool, joined before returning, even on cancellation.
 * Statement/connection bounds do not claim a whole-operation retirement bound. */
export async function readApplicationLocalHatchetOperationalRootRecords(input: Input, runIds: readonly string[]) {
  const ids = captureLocalHatchetRootRecordIds(runIds);
  // Only public selected data is cloned. Keep exact nominal credential, current
  // fence and owned command; caller mutation cannot rebind a post-read reproof.
  const captured: Input = { contribution: structuredClone(input.contribution), implementation: structuredClone(input.implementation),
    allocation: structuredClone(input.allocation), images: structuredClone(input.images), retained: { ...input.retained },
    credential: input.credential, networkClaimToken: input.networkClaimToken, volumeClaimToken: input.volumeClaimToken,
    databaseContainerClaimToken: input.databaseContainerClaimToken, containerClaimToken: input.containerClaimToken,
    assertCurrent: input.assertCurrent, ...(input.authorityLost ? { authorityLost: input.authorityLost } : {}),
    ...(input.command ? { command: input.command } : {}), reopen: input.reopen === true };
  const selected = await observePhysical(captured);
  if (selected.observation.databaseStopped || selected.observation.containerStopped) throw new Error('LOCAL_HATCHET_OWNED_CONTAINER_STOPPED');
  await selected.current();
  const credentials = selected.credential.credentials();
  const sql = (() => { try { return postgres({ host: '127.0.0.1', port: selected.props.allocation.databasePort, database: selected.props.databaseName,
    username: 'hatchet', password: credentials.databasePassword, max: 1, prepare: false, connect_timeout: 2, idle_timeout: 2,
    connection: { default_transaction_read_only: true, statement_timeout: 2000, lock_timeout: 500, search_path: 'pg_catalog' }, onnotice: () => {} }); }
    catch { throw new Error('LOCAL_HATCHET_ROOT_RECORD_READ_UNAVAILABLE'); } })();
  const retirement = applicationLocalSqlRetirement(sql, 1, selected.authorityLost);
  const current = selected.current;
  let observation: Awaited<ReturnType<typeof readLocalHatchetOperationalRootRecords>> | undefined, failure: { readonly cause: unknown } | undefined;
  try {
    await current();
    const session = await sql.unsafe('SELECT current_database() AS database, session_user AS username').catch(async () => {
      await current(); throw new Error('LOCAL_HATCHET_ROOT_RECORD_READ_UNAVAILABLE');
    });
    await current();
    try {
      if (!Array.isArray(session) || Object.getOwnPropertyDescriptor(session, 'length')?.value !== 1) throw new Error();
      const rowDescriptor = Object.getOwnPropertyDescriptor(session, '0');
      if (!rowDescriptor || !('value' in rowDescriptor) || !rowDescriptor.value || typeof rowDescriptor.value !== 'object') throw new Error();
      const database = Object.getOwnPropertyDescriptor(rowDescriptor.value, 'database'), username = Object.getOwnPropertyDescriptor(rowDescriptor.value, 'username');
      if (!database || !('value' in database) || database.value !== selected.props.databaseName
        || !username || !('value' in username) || username.value !== 'hatchet') throw new Error();
    } catch { throw new Error('LOCAL_HATCHET_ROOT_RECORD_SESSION_INVALID'); }
    observation = await readLocalHatchetOperationalRootRecords(sql, credentials.tenantId, ids, current, selected.authorityLost);
  } catch (cause) { failure = { cause }; }
  try { await retirement.close(); }
  catch { throw localHatchetRootRecordRetirementFailure(sql); }
  if (failure) throw failure.cause;
  if (!observation) throw new Error('LOCAL_HATCHET_ROOT_RECORD_READ_UNAVAILABLE');
  await current();
  const latest = await observePhysical(captured);
  if (latest.observation.databaseStopped || latest.observation.containerStopped) throw new Error('LOCAL_HATCHET_OWNED_CONTAINER_STOPPED');
  await current(); return observation;
}

/** Complete running readiness; only proven owned exited entries admit recovery. */
export async function assertLocalHatchetPhysicalReady(input: Input): Promise<ApplicationLocalHatchetPhysicalObservation> {
  const allowStopped = input.allowStopped === true;
  const { observation, props, credential, current, authorityLost } = await observePhysical(input);
  if (!observation.databaseStopped) {
    try {
      await assertLocalHatchetDatabaseReady({ hostname: '127.0.0.1',
        port: props.allocation.databasePort, database: props.databaseName, username: 'hatchet',
        artifactDirectory: props.allocation.artifactDirectory, containerId: observation.databaseContainerId,
        maxConnections: props.allocation.operationalDatabase.maxConnections }, current, false, authorityLost);
    } catch (cause) {
      authorityLost?.throwIfAborted();
      // A stop can complete between physical inspection and SQL observation.
      // Reprove every identity/key before granting only stopped recovery.
      const latest = await observeStoppedAfterReadinessFailure(input, cause);
      if (latest.observation.databaseStopped || latest.observation.containerStopped) {
        if (allowStopped) return latest.observation;
        throw new Error('LOCAL_HATCHET_OWNED_CONTAINER_STOPPED');
      }
      const failure = localHatchetDatabaseFailureObservation(cause);
      if (failure) {
        const providerDatabase = Object.freeze({ ...failure, physicalState: 'running' as const, memberDigest: createHash('sha256').update(props.implementationId).digest('hex') });
        registerApplicationRecoveryFailureDiagnostic(cause, { phase: 'providers', check: 'workflow-engine-readiness',
          resourceId: props.implementationId, elapsedMs: failure.elapsedMs, providerDatabase });
        try { input.observeDatabaseFailure?.(providerDatabase); } catch { /* Observation cannot replace the readiness failure. */ }
      }
      throw cause;
    }
  }
  if (observation.databaseStopped || observation.containerStopped) {
    if (allowStopped) return observation;
    throw new Error('LOCAL_HATCHET_OWNED_CONTAINER_STOPPED');
  }
  try {
    await assertLocalHatchetReady({ ...props.artifacts, configurationDigest: props.allocation.configurationDigest,
      containerId: observation.containerId, databaseReady: observation.databaseContainerId }, current, false, credential);
  } catch (cause) {
    // The operational DB can stop after its SQL probe succeeds but before
    // the authenticated engine read. Only fresh proven stopped custody recovers.
    const latest = await observeStoppedAfterReadinessFailure(input, cause);
    if (latest.observation.databaseStopped || latest.observation.containerStopped) {
      if (allowStopped) return latest.observation;
      throw new Error('LOCAL_HATCHET_OWNED_CONTAINER_STOPPED');
    }
    throw cause;
  }
  await current(); return observation;
}

/** Read-only settle window for Docker's running-to-exited stop transition. */
async function observeStoppedAfterReadinessFailure(input: Input, cause: unknown) {
  const eligible = cause instanceof Error && (cause.message === 'LOCAL_HATCHET_OPERATIONAL_DATABASE_UNREADY'
    || cause.message === 'LOCAL_HATCHET_AUTHENTICATED_RUNTIME_UNREADY');
  const deadline = Date.now() + (eligible ? 2000 : 0);
  for (;;) {
    const latest = await observePhysical(input);
    if (latest.observation.databaseStopped || latest.observation.containerStopped || Date.now() >= deadline) return latest;
    await latest.current();
    await new Promise(resolve => setTimeout(resolve, 100));
    await latest.current();
  }
}

interface Expected {
  readonly id: string; readonly name: string; readonly image: string; readonly claim: string;
  readonly command: readonly string[]; readonly environment: Readonly<Record<string, unknown>>;
  readonly ports: Readonly<Record<string, string>>;
  readonly mounts: readonly { readonly type: 'volume' | 'bind'; readonly name?: string; readonly source?: string;
    readonly destination: string; readonly writable: boolean }[];
  readonly networkName: string; readonly networkId: string; readonly bridgeId: string; readonly alias?: string;
}
function container(live: Record<string, unknown>, image: Record<string, unknown>, expected: Expected): boolean {
  const config = record(live.Config), host = record(live.HostConfig), state = record(live.State);
  const base = record(image.Config), imageId = string(image.Id);
  const stopped = state?.Status === 'exited' && state.Running === false
    && state.Paused === false && state.Restarting === false && state.Dead === false;
  const running = state?.Status === 'running' && state.Running === true
    && state.Paused === false && state.Restarting === false && state.Dead === false;
  if ((!running && !stopped) || !/^sha256:[a-f0-9]{64}$/u.test(imageId)
    || live.Id !== expected.id || live.Name !== `/${expected.name}` || live.Image !== imageId
    || config?.Image !== expected.image || !base || config.User !== (base.User ?? '')
    || !same(config.Cmd, expected.command) || !same(config.Entrypoint ?? null, base.Entrypoint ?? null)
    || config.StopTimeout !== 30 || host?.NetworkMode !== 'bridge' || host.Privileged !== false
    || host.AutoRemove !== false || record(host.RestartPolicy)?.Name !== 'no'
    || record(config.Labels)?.['alchemy::archimancy-container-claim'] !== expected.claim) invalid();
  const baked = environment(base.Env), actual = environment(config.Env);
  for (const [name, value] of Object.entries(expected.environment)) {
    if (typeof value !== 'string') invalid();
    baked.set(name, value);
  }
  if (baked.size !== actual.size || [...baked].some(([name, value]) => actual.get(name) !== value)) invalid();
  if (!bindings(record(host.PortBindings), expected.ports, false)) invalid();
  const settings = record(live.NetworkSettings), livePorts = record(settings?.Ports), networks = record(settings?.Networks);
  if (!bindings(livePorts, expected.ports, stopped) || !networks
    || !Object.hasOwn(networks, expected.networkName)
    || Object.keys(networks).some(name => name !== 'bridge' && name !== expected.networkName)
    // The daemon recreates its default bridge network on every engine start. A container stopped by an engine restart
    // keeps the endpoint of the previous bridge until it starts again: that is not a custody change. A running
    // container is attached to the current bridge.
    || (Object.hasOwn(networks, 'bridge') && (stopped ? !hex(string(record(networks.bridge)?.NetworkID))
      : record(networks.bridge)?.NetworkID !== expected.bridgeId))
    || record(networks[expected.networkName])?.NetworkID !== expected.networkId) invalid();
  const endpoint = record(networks[expected.networkName]);
  const aliases = endpoint?.Aliases;
  if (aliases !== null && aliases !== undefined && (!Array.isArray(aliases)
    || aliases.some(alias => typeof alias !== 'string'
      || ![expected.name, expected.id.slice(0, 12), ...(expected.alias ? [expected.alias] : [])].includes(alias)))) invalid();
  if (expected.alias && (!Array.isArray(aliases) || !aliases.includes(expected.alias))) invalid();
  const mounts = Array.isArray(live.Mounts) ? live.Mounts.map(record) : [];
  if (mounts.length !== expected.mounts.length || expected.mounts.some(mount => mounts.filter(actualMount =>
    actualMount?.Type === mount.type && actualMount.Destination === mount.destination && actualMount.RW === mount.writable
      && (mount.type === 'volume' ? actualMount.Name === mount.name : actualMount.Source === mount.source)).length !== 1)) invalid();
  return stopped;
}
function bindings(value: Record<string, unknown> | undefined, expected: Readonly<Record<string, string>>, stopped: boolean): boolean {
  if (!value) return false;
  if (stopped && Object.keys(value).length === 0) return true;
  if (Object.keys(value).some(key => !Object.hasOwn(expected, key))) return false;
  return Object.entries(expected).every(([key, port]) => {
    const entries = value[key];
    if (stopped && (entries === null || entries === undefined)) return true;
    return Array.isArray(entries) && entries.length === 1 && record(entries[0])?.HostIp === '127.0.0.1'
      && record(entries[0])?.HostPort === port;
  });
}
function environment(value: unknown): Map<string, string> {
  if (!Array.isArray(value)) invalid();
  const result = new Map<string, string>();
  for (const entry of value) {
    if (typeof entry !== 'string' || entry.includes('\0')) invalid();
    const boundary = entry.indexOf('='), name = entry.slice(0, boundary);
    if (boundary < 1 || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(name) || result.has(name)) invalid();
    result.set(name, entry.slice(boundary + 1));
  }
  return result;
}
function inspected(value: string): Record<string, unknown> {
  try { const result = record(JSON.parse(value)); if (result) return result; } catch { /* Private inspect details are not causes. */ }
  throw new Error('LOCAL_HATCHET_PHYSICAL_OBSERVATION_FAILED');
}
function record(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined;
}
function string(value: unknown): string { return typeof value === 'string' ? value : ''; }
function empty(value: Record<string, unknown> | undefined): boolean { return value === undefined || Object.keys(value).length === 0; }
function same(left: unknown, right: unknown): boolean { return JSON.stringify(left) === JSON.stringify(right); }
function invalid(): never { throw new Error('LOCAL_HATCHET_RETAINED_IDENTITY_INVALID'); }
