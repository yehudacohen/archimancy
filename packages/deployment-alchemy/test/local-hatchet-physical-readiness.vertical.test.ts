import { readFile, writeFile } from 'node:fs/promises';
import { app, WorkflowEngine } from '../../archimancy/src/index.js';
import { localHatchetLiteImage, localHatchetPostgresImage, type ApplicationLocalHatchetAllocation } from '@archimancy/deployment-contract';
import { applicationLocalHatchetContributor } from '../../deployment-compiler/src/local-hatchet-contribution.js';
import { beforeEach, expect, it, vi } from 'vitest';
import { applicationLocalHatchetResourceProps } from '../src/local-hatchet-resources.js';
import { createApplicationLocalHatchetArtifacts, readApplicationLocalHatchetArtifacts } from '../src/local-hatchet-artifacts.js';
import { assertLocalHatchetPhysicalReady, observeApplicationLocalHatchetPhysicalAuthority, readApplicationLocalHatchetOperationalRootRecords } from '../src/local-hatchet-physical-readiness.js';
import { withLocalHatchetArtifactFixture, completeSyntheticLocalHatchetBootstrap } from './fixtures/local-hatchet-private-artifacts.js';

import { applicationCombinedFailure } from '../src/application-failure-diagnostics.js';
const sqlProbe = vi.hoisted(() => ({ unsafe: vi.fn(), begin: vi.fn(), end: vi.fn(), create: vi.fn() }));
vi.mock('postgres', () => ({ default: (options: unknown) => { sqlProbe.create(options); return { unsafe: sqlProbe.unsafe, begin: sqlProbe.begin, end: sqlProbe.end }; } }));
const probes = vi.hoisted(() => ({ database: vi.fn(), engine: vi.fn() }));
vi.mock('../src/local-hatchet-readiness.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/local-hatchet-readiness.js')>();
  return { ...actual, assertLocalHatchetDatabaseReady: probes.database, assertLocalHatchetReady: probes.engine };
});
beforeEach(() => {
  sqlProbe.create.mockReset(); sqlProbe.unsafe.mockReset(); sqlProbe.begin.mockReset(); sqlProbe.end.mockReset().mockResolvedValue(undefined);
  probes.database.mockReset().mockResolvedValue(undefined);
  probes.engine.mockReset().mockResolvedValue(undefined);
});

interface ImageDocument {
  Id: string;
  Config: { User?: string; Entrypoint?: string[] | null; Env: string[]; Volumes?: Record<string, object> };
}
interface ContainerDocument {
  Id: string; Name: string; Image: string;
  Config: { Image: string; User: string; Entrypoint: string[] | null; Cmd: string[]; Env: string[]; StopTimeout: number; Labels: Record<string, string> };
  HostConfig: { NetworkMode: string; Privileged: boolean; AutoRemove: boolean; RestartPolicy: { Name: string };
    PortBindings: Record<string, { HostIp: string; HostPort: string }[] | null> };
  State: { Status: string; Running: boolean; Paused: boolean; Restarting: boolean; Dead: boolean };
  NetworkSettings: { Ports: Record<string, { HostIp: string; HostPort: string }[] | null>;
    Networks: Record<string, { NetworkID: string; Aliases: string[] | null }> };
  Mounts: { Type: string; Name?: string; Source?: string; Destination: string; RW: boolean }[];
}
const images = { postgresImage: localHatchetPostgresImage, liteImage: localHatchetLiteImage };
const ids = { network: 'a'.repeat(64), database: 'b'.repeat(64), engine: 'c'.repeat(64), bridge: 'd'.repeat(64) };
const claims = { network: '1'.repeat(64), volume: '2'.repeat(64), database: '3'.repeat(64), engine: '4'.repeat(64) };
const daemonId = 'inert-daemon-identity';

async function withFixture(run: (fixture: Awaited<ReturnType<typeof makeFixture>>) => Promise<void>) {
  await withLocalHatchetArtifactFixture(async input => { await run(await makeFixture(input.directory)); });
}
async function makeFixture(directory: string) {
  const application = app('inert-hatchet-retained-observer');
  const provider = WorkflowEngine.hatchet({ name: 'inert-workflows', namespace: 'inert-system', mode: 'stack', provision: true,
    database: { database: 'inert_workflows' }, worker: { replicas: 1, taskSlots: 8, durableSlots: 8, scaling: { mode: 'fixed' } } });
  application.provide(WorkflowEngine, provider);
  application.profile('local', profile => profile.provide(WorkflowEngine, provider));
  const implementation = application.implementationPlan('local').implementations.find(value => value.identity.provider.export === 'WorkflowEngine.hatchet');
  if (!implementation) throw new Error('Missing selected public engine');
  const allocation: ApplicationLocalHatchetAllocation = { implementationId: implementation.id, configurationDigest: implementation.identity.configurationDigest,
    ...images, context: 'inert-engine-context', networkName: 'inert-engine-network', databaseAlias: 'inert-engine-database',
    databaseVolumeName: 'inert-engine-data', databaseContainerName: 'inert-engine-db', liteContainerName: 'inert-engine-lite',
    databasePort: 24490, apiPort: 24491, grpcPort: 24492, artifactDirectory: directory,
    artifactUid: process.getuid?.() ?? 0, artifactGid: process.getgid?.() ?? 0, tokenLifetimeSeconds: 3600,
    operationalDatabase: { maxConnections: 500, poolMaxConnections: 50, queueMaxConnections: 50, ddlMaxConnections: 5 } };
  const contribution = applicationLocalHatchetContributor([allocation], images).contribute(implementation, []);
  const props = applicationLocalHatchetResourceProps(contribution, implementation, allocation, images);
  await createApplicationLocalHatchetArtifacts(props.artifacts, async () => {});
  await completeSyntheticLocalHatchetBootstrap(props.artifacts);
  const credential = await readApplicationLocalHatchetArtifacts(props.artifacts, async () => {});
  // Pinned PG17 declares only this data VOLUME. Explicit selected mount replaces
  // that image-declared destination; there is no extra anonymous data mount.
  const databaseImage: ImageDocument = { Id: `sha256:${'e'.repeat(64)}`, Config: { User: '', Entrypoint: ['docker-entrypoint.sh'],
    Env: ['PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', 'PG_MAJOR=17', 'PGDATA=/var/lib/postgresql/data'],
    Volumes: { '/var/lib/postgresql/data': {} } } };
  const engineImage: ImageDocument = { Id: `sha256:${'f'.repeat(64)}`, Config: { User: '', Entrypoint: null,
    Env: ['PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin', 'LITE_STATIC_ASSET_DIR=/static-assets', 'LITE_FRONTEND_PORT=8081', 'LITE_RUNTIME_PORT=8888'] } };
  const makeContainer = (kind: 'database' | 'engine'): ContainerDocument => {
    const database = kind === 'database', image = database ? databaseImage : engineImage;
    const name = database ? allocation.databaseContainerName : allocation.liteContainerName;
    const ports = database ? { '5432/tcp': allocation.databasePort } : { '8888/tcp': allocation.apiPort, '7070/tcp': allocation.grpcPort };
    const published = Object.fromEntries(Object.entries(ports).map(([key, value]) => [key, [{ HostIp: '127.0.0.1', HostPort: String(value) }]]));
    return { Id: ids[kind], Name: `/${name}`, Image: image.Id,
      Config: { Image: database ? allocation.postgresImage : allocation.liteImage, User: '', Entrypoint: image.Config.Entrypoint ?? null,
        Cmd: database ? ['postgres', '-c', 'max_connections=500', '-c', 'timezone=UTC'] : ['/bin/sh', '/run/archimancy/start-hatchet.sh'],
        Env: [...image.Config.Env, ...(database ? ['POSTGRES_USER=hatchet', 'POSTGRES_DB=inert_workflows', 'POSTGRES_PASSWORD_FILE=/run/archimancy/postgres-password'] : [])],
        StopTimeout: 30, Labels: { 'alchemy::archimancy-container-claim': claims[kind] } },
      HostConfig: { NetworkMode: 'bridge', Privileged: false, AutoRemove: false, RestartPolicy: { Name: 'no' }, PortBindings: structuredClone(published) },
      State: { Status: 'running', Running: true, Paused: false, Restarting: false, Dead: false },
      NetworkSettings: { Ports: structuredClone(published), Networks: { bridge: { NetworkID: ids.bridge, Aliases: null },
        [allocation.networkName]: { NetworkID: ids.network, Aliases: database ? [allocation.databaseAlias] : null } } },
      Mounts: database ? [
        { Type: 'volume', Name: allocation.databaseVolumeName, Source: `/var/lib/docker/volumes/${allocation.databaseVolumeName}/_data`, Destination: '/var/lib/postgresql/data', RW: true },
        { Type: 'bind', Source: `${directory}/postgres-password`, Destination: '/run/archimancy/postgres-password', RW: false },
      ] : [ { Type: 'bind', Source: directory, Destination: '/config', RW: true },
        { Type: 'bind', Source: `${directory}/start-hatchet.sh`, Destination: '/run/archimancy/start-hatchet.sh', RW: false },
        { Type: 'bind', Source: `${directory}/postgres-password`, Destination: '/run/archimancy/postgres-password', RW: false } ],
    };
  };
  const database = makeContainer('database'), engine = makeContainer('engine');
  const members: Record<string, { Name: string }> = { [ids.database]: { Name: allocation.databaseContainerName }, [ids.engine]: { Name: allocation.liteContainerName } };
  const network = { Id: ids.network, Name: allocation.networkName, Driver: 'bridge', Scope: 'local', Internal: false, EnableIPv6: false, Ingress: false,
    Options: {}, Labels: { 'alchemy::archimancy-network-claim': claims.network },
    Containers: members };
  const bridge = { Id: ids.bridge, Name: 'bridge', Driver: 'bridge' };
  const volume = { Name: allocation.databaseVolumeName, Driver: 'local', Scope: 'local', Options: null,
    Labels: { 'alchemy::archimancy-volume-claim': claims.volume } };
  const mutableCalls: string[][] = [];
  const command = async (context: string, args: readonly string[]) => {
    expect(context).toBe(allocation.context); mutableCalls.push([...args]);
    if (args[0] === 'info') return daemonId;
    const identity = args[4];
    const value = args[0] === 'image' ? identity === allocation.postgresImage ? databaseImage : identity === allocation.liteImage ? engineImage : undefined
      : args[0] === 'container' ? identity === ids.database ? database : identity === ids.engine ? engine : undefined
      : args[0] === 'network' ? identity === ids.network ? network : identity === 'bridge' ? bridge : undefined
      : args[0] === 'volume' && identity === allocation.databaseVolumeName ? volume : undefined;
    if (!value) throw new Error('Unexpected read-only Docker command');
    return JSON.stringify(value);
  };
  const input = { contribution, implementation, allocation, images, credential, command, assertCurrent: async () => {},
    retained: { daemonId, networkId: ids.network, databaseContainerId: ids.database, containerId: ids.engine },
    networkClaimToken: claims.network, volumeClaimToken: claims.volume, databaseContainerClaimToken: claims.database, containerClaimToken: claims.engine };
  return { input, props, databaseImage, engineImage, database, engine, network, bridge, volume, calls: mutableCalls };
}
type Fixture = Awaited<ReturnType<typeof makeFixture>>;
function stopped(fixture: Fixture, kind: 'database' | 'engine') {
  const target = fixture[kind]; target.State.Status = 'exited'; target.State.Running = false;
  target.NetworkSettings.Ports = Object.fromEntries(Object.keys(target.HostConfig.PortBindings).map(key => [key, null]));
  delete fixture.network.Containers[ids[kind]];
}
function binding(fixture: Fixture, kind: 'database' | 'engine', key: string) {
  const value = fixture[kind].HostConfig.PortBindings[key]?.[0]; if (!value) throw new Error('Missing port fixture'); return value;
}
function attachment(fixture: Fixture, kind: 'database' | 'engine') {
  const value = fixture[kind].NetworkSettings.Networks[fixture.input.allocation.networkName]; if (!value) throw new Error('Missing network fixture'); return value;
}

// typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
it.each(['fresh', 'reconciled'] as const)('accepts %s exact owned topology with real private artifact continuity', async topology => withFixture(async fixture => {
  if (topology === 'reconciled') { delete fixture.database.NetworkSettings.Networks.bridge; delete fixture.engine.NetworkSettings.Networks.bridge; }
  const observed = await assertLocalHatchetPhysicalReady(fixture.input);
  expect(observed).toEqual({ ...fixture.input.retained, implementationId: fixture.input.implementation.id, databaseStopped: false, containerStopped: false });
  expect(probes.database).toHaveBeenCalledTimes(1); expect(probes.engine).toHaveBeenCalledTimes(1);
  expect(fixture.calls).toHaveLength(8);
  expect(fixture.calls.every(args => args[0] === 'info' || args[1] === 'inspect')).toBe(true);
  expect(JSON.stringify(observed)).not.toContain(fixture.input.credential.credentials().token);
}));

it('uses pinned image metadata for inherited User/Entrypoint/public environment instead of guessed defaults', async () => withFixture(async fixture => {
  delete fixture.engineImage.Config.User; delete fixture.engineImage.Config.Entrypoint;
  fixture.engineImage.Config.Env.push('MAINTAINED_IMAGE_METADATA=public'); fixture.engine.Config.Env.push('MAINTAINED_IMAGE_METADATA=public');
  await expect(observeApplicationLocalHatchetPhysicalAuthority(fixture.input)).resolves.toMatchObject({ containerStopped: false });
}));

it('recognizes a reopened owned engine only with existing-data and completed-bootstrap commands', async () => withFixture(async fixture => {
  const input = { ...fixture.input, reopen: true };
  await expect(assertLocalHatchetPhysicalReady(input)).rejects.toThrow('RETAINED_IDENTITY_INVALID');
  const props = applicationLocalHatchetResourceProps(input.contribution, input.implementation, input.allocation, input.images, true);
  fixture.database.Config.Cmd = [...(props.db.command ?? [])];
  fixture.engine.Config.Cmd = [...(props.lite.command ?? [])];
  expect(fixture.database.Config.Cmd[2]).toContain('test -s "$PGDATA/PG_VERSION"');
  expect(fixture.engine.Config.Cmd.at(-1)).toBe('--reopen');
  await expect(assertLocalHatchetPhysicalReady(input)).resolves.toMatchObject({ databaseStopped: false, containerStopped: false });
}));

// typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
it.each(['database', 'engine', 'both'] as const)('admits only exact exited %s entries to stopped recovery', async kind => withFixture(async fixture => {
  if (kind !== 'engine') stopped(fixture, 'database'); if (kind !== 'database') stopped(fixture, 'engine');
  await expect(assertLocalHatchetPhysicalReady(fixture.input)).rejects.toThrow('LOCAL_HATCHET_OWNED_CONTAINER_STOPPED');
  probes.database.mockClear(); probes.engine.mockClear();
  const observed = await assertLocalHatchetPhysicalReady({ ...fixture.input, allowStopped: true });
  expect(observed.databaseStopped).toBe(kind !== 'engine'); expect(observed.containerStopped).toBe(kind !== 'database');
  expect(probes.engine).not.toHaveBeenCalled();
  expect(probes.database).toHaveBeenCalledTimes(kind === 'engine' ? 1 : 0);
}));

// An engine restart (OrbStack or dockerd) recreates the default bridge network with a new ID. A container it
// stopped keeps its previous bridge endpoint until started, yet it is the same container, volume and claims.
it('admits an exited entry whose bridge endpoint is from before an engine restart, but not a running one', async () => withFixture(async fixture => {
  stopped(fixture, 'engine');
  fixture.engine.NetworkSettings.Networks.bridge = { NetworkID: 'e'.repeat(64), Aliases: null };
  await expect(assertLocalHatchetPhysicalReady({ ...fixture.input, allowStopped: true })).resolves.toMatchObject({ containerStopped: true });
  fixture.engine.State.Status = 'running'; fixture.engine.State.Running = true;
  fixture.engine.NetworkSettings.Ports = structuredClone(fixture.engine.HostConfig.PortBindings);
  fixture.network.Containers[ids.engine] = { Name: fixture.input.allocation.liteContainerName };
  await expect(assertLocalHatchetPhysicalReady({ ...fixture.input, allowStopped: true })).rejects.toThrow('LOCAL_HATCHET_RETAINED_IDENTITY_INVALID');
}));

const changes: readonly [string, (fixture: Fixture) => void][] = [
  ['foreign network ID', fixture => { fixture.network.Id = '9'.repeat(64); }],
  ['foreign network claim', fixture => { fixture.network.Labels['alchemy::archimancy-network-claim'] = '9'.repeat(64); }],
  ['foreign network member', fixture => { fixture.network.Containers['9'.repeat(64)] = { Name: 'foreign' }; }],
  ['missing selected network', fixture => { delete fixture.engine.NetworkSettings.Networks[fixture.input.allocation.networkName]; }],
  ['extra network', fixture => { fixture.engine.NetworkSettings.Networks.foreign = { NetworkID: '9'.repeat(64), Aliases: null }; }],
  ['wrong optional bridge', fixture => { fixture.engine.NetworkSettings.Networks.bridge = { NetworkID: '9'.repeat(64), Aliases: null }; }],
  ['missing DB alias', fixture => { attachment(fixture, 'database').Aliases = []; }],
  ['foreign DB alias', fixture => { attachment(fixture, 'database').Aliases = [fixture.input.allocation.databaseAlias, 'foreign']; }],
  ['changed database name', fixture => { fixture.database.Name = '/foreign'; }],
  ['changed database image', fixture => { fixture.database.Image = `sha256:${'9'.repeat(64)}`; }],
  ['changed DB command', fixture => { fixture.database.Config.Cmd = ['postgres', '-c', 'max_connections=200']; }],
  ['changed engine command', fixture => { fixture.engine.Config.Cmd = ['./entrypoint.sh']; }],
  ['changed DB public env', fixture => { fixture.database.Config.Env.push('POSTGRES_PASSWORD=foreign-secret'); }],
  ['changed DB loopback port', fixture => { binding(fixture, 'database', '5432/tcp').HostIp = '0.0.0.0'; }],
  ['changed engine published port', fixture => { binding(fixture, 'engine', '8888/tcp').HostPort = '65500'; }],
  ['writable password mount', fixture => { const mount = fixture.database.Mounts.find(value => value.Destination === '/run/archimancy/postgres-password'); if (!mount) throw new Error('Missing mount'); mount.RW = true; }],
  ['foreign engine config mount', fixture => { const mount = fixture.engine.Mounts.find(value => value.Destination === '/config'); if (!mount) throw new Error('Missing mount'); mount.Source = '/private/foreign'; }],
  ['extra anonymous PG mount', fixture => { fixture.database.Mounts.push({ Type: 'volume', Name: 'foreign', Destination: '/foreign', RW: true }); }],
  ['foreign volume claim', fixture => { fixture.volume.Labels['alchemy::archimancy-volume-claim'] = '9'.repeat(64); }],
  ['foreign container claim', fixture => { fixture.engine.Config.Labels['alchemy::archimancy-container-claim'] = '9'.repeat(64); }],
  ['paused engine', fixture => { fixture.engine.State.Status = 'paused'; fixture.engine.State.Paused = true; }],
  ['restarting engine', fixture => { fixture.engine.State.Status = 'restarting'; fixture.engine.State.Restarting = true; }],
];
it.each(changes)('keeps %s terminal even with stopped recovery requested', async (_name, change) => withFixture(async fixture => {
  change(fixture);
  await expect(assertLocalHatchetPhysicalReady({ ...fixture.input, allowStopped: true })).rejects.toThrow('LOCAL_HATCHET_RETAINED_IDENTITY_INVALID');
  expect(probes.database).not.toHaveBeenCalled(); expect(probes.engine).not.toHaveBeenCalled();
}));

it('rejects a changed daemon before any image/resource/private-state observation', async () => withFixture(async fixture => {
  const command = async (context: string, args: readonly string[]) => args[0] === 'info' ? 'foreign-daemon' : fixture.input.command(context, args);
  await expect(assertLocalHatchetPhysicalReady({ ...fixture.input, command, allowStopped: true })).rejects.toThrow('RETAINED_IDENTITY_INVALID');
  expect(fixture.calls).toHaveLength(0);
}));

// typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
it.each(['token replacement', 'partial bootstrap'] as const)('never classifies %s plus an owned stopped engine as recoverable', async mutation => withFixture(async fixture => {
  stopped(fixture, 'engine');
  const tokenFile = fixture.input.credential.artifacts.workerTokenFile;
  if (mutation === 'token replacement') { const original = await readFile(tokenFile, 'utf8'); await writeFile(tokenFile, original.replace(/\.fixture$/u, '.replacement')); }
  else await writeFile(fixture.input.credential.artifacts.bootstrapStateFile, 'minting\n');
  await expect(assertLocalHatchetPhysicalReady({ ...fixture.input, allowStopped: true })).rejects.toThrow('NO_REGENERATION');
  expect(probes.database).not.toHaveBeenCalled(); expect(probes.engine).not.toHaveBeenCalled();
}));

it('preserves authentication refusal when all physical resources are running', async () => withFixture(async fixture => {
  const refusal = new Error('LOCAL_HATCHET_AUTHENTICATED_RUNTIME_UNREADY'); probes.engine.mockRejectedValueOnce(refusal);
  await expect(assertLocalHatchetPhysicalReady({ ...fixture.input, allowStopped: true })).rejects.toBe(refusal);
}));

it('halts readback immediately when borrowed currentness is lost after a command', async () => withFixture(async fixture => {
  const lost = new Error('inert-borrowed-epoch-lost'); let active = true, reads = 0;
  const command = async (context: string, args: readonly string[]) => {
    const value = await fixture.input.command(context, args); reads += 1; if (reads === 3) active = false; return value;
  };
  const assertCurrent = async () => { if (!active) throw lost; };
  await expect(assertLocalHatchetPhysicalReady({ ...fixture.input, command, assertCurrent, allowStopped: true })).rejects.toBe(lost);
  expect(reads).toBe(3); expect(fixture.calls).toHaveLength(3);
  expect(probes.database).not.toHaveBeenCalled(); expect(probes.engine).not.toHaveBeenCalled();
}));

it('sanitizes Docker failure causes without misclassifying them as stopped', async () => withFixture(async fixture => {
  const token = fixture.input.credential.credentials().token;
  const command = async () => { throw new Error(`private transport failure ${token}`); };
  const error: unknown = await assertLocalHatchetPhysicalReady({ ...fixture.input, command, allowStopped: true }).catch(cause => cause);
  expect(error).toBeInstanceOf(Error); if (!(error instanceof Error)) throw new Error('Missing refusal');
  expect(error.message).toBe('LOCAL_HATCHET_PHYSICAL_OBSERVATION_FAILED'); expect(error.cause).toBeUndefined();
}));


it.each([false, true])('reobserves exact DB/key custody after a stop races the SQL probe (allowStopped=%s)', async allowStopped => withFixture(async fixture => {
  const refusal = new Error('LOCAL_HATCHET_OPERATIONAL_DATABASE_UNREADY');
  probes.database.mockImplementationOnce(async () => {
    // Initial inspect was running. Docker exits before the SQL handshake,
    // reproducing the dedicated operational-DB stop race from actual018.
    stopped(fixture, 'database'); throw refusal;
  });
  const checked = assertLocalHatchetPhysicalReady({ ...fixture.input, allowStopped });
  if (allowStopped) await expect(checked).resolves.toMatchObject({
    databaseStopped: true, containerStopped: false,
    databaseContainerId: fixture.input.retained.databaseContainerId, containerId: fixture.input.retained.containerId,
  });
  else await expect(checked).rejects.toThrow('LOCAL_HATCHET_OWNED_CONTAINER_STOPPED');
  expect(probes.database).toHaveBeenCalledTimes(1); expect(probes.engine).not.toHaveBeenCalled();
  expect(fixture.calls).toHaveLength(16); // Complete eight-read proof repeated, not a guessed single State read.
}));

// typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
it.each(['token replacement', 'partial bootstrap'] as const)('keeps %s discovered after SQL failure terminal despite an owned DB exiting', async mutation => withFixture(async fixture => {
  probes.database.mockImplementationOnce(async () => {
    stopped(fixture, 'database');
    if (mutation === 'token replacement') {
      const path = fixture.input.credential.artifacts.workerTokenFile;
      const token = await readFile(path, 'utf8'); await writeFile(path, token.replace(/\.fixture$/u, '.replacement'));
    } else await writeFile(fixture.input.credential.artifacts.bootstrapStateFile, 'minting\n');
    throw new Error('LOCAL_HATCHET_OPERATIONAL_DATABASE_UNREADY');
  });
  await expect(assertLocalHatchetPhysicalReady({ ...fixture.input, allowStopped: true })).rejects.toThrow('NO_REGENERATION');
  expect(probes.database).toHaveBeenCalledTimes(1); expect(probes.engine).not.toHaveBeenCalled();
  expect(fixture.calls).toHaveLength(16);
}));

it('preserves the original SQL refusal when complete reobservation still proves both containers running', async () => withFixture(async fixture => {
  const refusal = new Error('LOCAL_HATCHET_OPERATIONAL_DATABASE_UNREADY');
  probes.database.mockRejectedValueOnce(refusal);
  await expect(assertLocalHatchetPhysicalReady({ ...fixture.input, allowStopped: true })).rejects.toBe(refusal);
  expect(probes.database).toHaveBeenCalledTimes(1); expect(probes.engine).not.toHaveBeenCalled();
  expect(fixture.calls.length).toBeGreaterThanOrEqual(16);
}));


it.each([false, true])('reobserves exact DB/key custody when SQL succeeded but DB stop races engine HTTP readiness (allowStopped=%s)', async allowStopped => withFixture(async fixture => {
  probes.engine.mockImplementationOnce(async () => {
    expect(probes.database).toHaveBeenCalledTimes(1);
    stopped(fixture, 'database');
    throw new Error('LOCAL_HATCHET_AUTHENTICATED_RUNTIME_UNREADY');
  });
  const checked = assertLocalHatchetPhysicalReady({ ...fixture.input, allowStopped });
  if (allowStopped) await expect(checked).resolves.toMatchObject({ databaseStopped: true, containerStopped: false,
    databaseContainerId: fixture.input.retained.databaseContainerId, containerId: fixture.input.retained.containerId });
  else await expect(checked).rejects.toThrow('LOCAL_HATCHET_OWNED_CONTAINER_STOPPED');
  expect(probes.database).toHaveBeenCalledTimes(1); expect(probes.engine).toHaveBeenCalledTimes(1);
  expect(fixture.calls.length).toBeGreaterThanOrEqual(16);
}));

// typecast: Controlled fixture values and expected inventory members exercise exact admission and refusal cases.
it.each(['token replacement', 'key replacement'] as const)('keeps %s discovered after engine readiness failure terminal despite an owned DB exiting', async mutation => withFixture(async fixture => {
  probes.engine.mockImplementationOnce(async () => {
    stopped(fixture, 'database');
    if (mutation === 'token replacement') {
      const path = fixture.input.credential.artifacts.workerTokenFile;
      const token = await readFile(path, 'utf8'); await writeFile(path, token.replace(/\.fixture$/u, '.replacement'));
    } else {
      const path = fixture.input.credential.artifacts.serverConfigFile;
      const config = JSON.parse(await readFile(path, 'utf8'));
      config.encryption.masterKeyset = 'replacement-fixture-master-keyset';
      await writeFile(path, JSON.stringify(config));
    }
    throw new Error('LOCAL_HATCHET_AUTHENTICATED_RUNTIME_UNREADY');
  });
  await expect(assertLocalHatchetPhysicalReady({ ...fixture.input, allowStopped: true })).rejects.toThrow('NO_REGENERATION');
  expect(probes.database).toHaveBeenCalledTimes(1); expect(probes.engine).toHaveBeenCalledTimes(1);
  expect(fixture.calls.length).toBeGreaterThanOrEqual(16);
}));

it('preserves the exact original authenticated-runtime refusal if complete new custody proof still finds both running', async () => withFixture(async fixture => {
  const refusal = new Error('LOCAL_HATCHET_AUTHENTICATED_RUNTIME_UNREADY');
  probes.engine.mockRejectedValueOnce(refusal);
  await expect(assertLocalHatchetPhysicalReady({ ...fixture.input, allowStopped: true })).rejects.toBe(refusal);
  expect(probes.database).toHaveBeenCalledTimes(1); expect(probes.engine).toHaveBeenCalledTimes(1);
  expect(fixture.calls.length).toBeGreaterThanOrEqual(16);
}));

// typecast: Controlled fixture members and tuple cases exercise exact custody, readiness and refusal semantics.
it.each(['database', 'engine'] as const)('observes a completed %s stop during bounded physical settling without repeating provider probes', async kind => withFixture(async fixture => {
  probes.engine.mockImplementationOnce(async () => {
    setTimeout(() => stopped(fixture, kind), 150);
    throw new Error('LOCAL_HATCHET_AUTHENTICATED_RUNTIME_UNREADY');
  });
  await expect(assertLocalHatchetPhysicalReady({ ...fixture.input, allowStopped: true })).resolves.toMatchObject({
    databaseStopped: kind === 'database', containerStopped: kind === 'engine',
  });
  expect(probes.database).toHaveBeenCalledTimes(1); expect(probes.engine).toHaveBeenCalledTimes(1);
  expect(fixture.calls.length).toBeGreaterThan(16);
}));

it('projects the real SQL failure only after exact running container/key reproof, with selected member identity', async () => withFixture(async fixture => {
  const actual = await vi.importActual<typeof import('../src/local-hatchet-readiness.js')>('../src/local-hatchet-readiness.js');
  sqlProbe.unsafe.mockRejectedValue(Object.assign(new Error('private database credential payload'), { code: 'ECONNRESET' }));
  probes.database.mockImplementationOnce(actual.assertLocalHatchetDatabaseReady);
  const observeDatabaseFailure = vi.fn();
  const failure = await assertLocalHatchetPhysicalReady({ ...fixture.input, observeDatabaseFailure }).catch(cause => cause);
  expect(failure.message).toBe('LOCAL_HATCHET_OPERATIONAL_DATABASE_UNREADY');
  expect(observeDatabaseFailure).toHaveBeenCalledOnce();
  expect(observeDatabaseFailure).toHaveBeenCalledWith(expect.objectContaining({ physicalState: 'running', phase: 'operational-database', check: 'session-identity', failureClass: 'connection-reset' }));
  expect(applicationCombinedFailure([failure], [], 'neutral failure')).toMatchObject({ primaryFailure: { recovery: {
    phase: 'providers', resourceId: fixture.input.implementation.id.slice(0, 256).replace(/[^A-Za-z0-9._:/-]/gu, '?'), check: 'workflow-engine-readiness',
    providerDatabase: { failureClass: 'connection-reset', physicalState: 'running' } } } });
  expect(fixture.calls.length).toBeGreaterThanOrEqual(16);
  expect(probes.engine).not.toHaveBeenCalled();
}));


it('forwards the exact native loss signal and never reclassifies it as stopped-container recovery', async () => withFixture(async fixture => {
  const loss = new AbortController(), cause = new Error('LOCAL_NATIVE_OPERATION_CLAIM_LOST');
  let callsAtLoss = 0;
  probes.database.mockImplementationOnce(async (_input, _current, wait, signal) => {
    expect(wait).toBe(false); expect(signal).toBe(loss.signal);
    callsAtLoss = fixture.calls.length; loss.abort(cause); throw cause;
  });
  await expect(assertLocalHatchetPhysicalReady({ ...fixture.input, authorityLost: loss.signal, allowStopped: true })).rejects.toBe(cause);
  expect(fixture.calls).toHaveLength(callsAtLoss);
  expect(probes.engine).not.toHaveBeenCalled();
}));

it('already-lost physical observation refuses before any Docker read or SQL probe', async () => withFixture(async fixture => {
  const loss = new AbortController(), cause = new Error('LOCAL_NATIVE_OPERATION_CLAIM_LOST'); loss.abort(cause);
  await expect(assertLocalHatchetPhysicalReady({ ...fixture.input, authorityLost: loss.signal, allowStopped: true })).rejects.toBe(cause);
  expect(fixture.calls).toEqual([]); expect(probes.database).not.toHaveBeenCalled(); expect(probes.engine).not.toHaveBeenCalled();
}));


const rootRunId = '10000000-0000-4000-8000-000000000001';
function rootReadSql(fixture: Fixture) {
  sqlProbe.unsafe.mockResolvedValue([{ database: fixture.props.databaseName, username: 'hatchet' }]);
  const unsafe = vi.fn(async (query: string, parameters?: readonly unknown[]) => {
    if (query.startsWith('SET LOCAL')) return [];
    expect(parameters).toEqual([fixture.input.credential.credentials().tenantId, JSON.stringify([rootRunId])]);
    return [{ runId: rootRunId, tenantId: null, record: 'unobserved', workflowId: null }];
  });
  sqlProbe.begin.mockImplementation(async (options, read) => {
    expect(options).toBe('isolation level repeatable read read only'); return read({ unsafe });
  });
  return unsafe;
}

it('reads only through the exact selected allocation and nominal credential, joins its pool then reproves physical custody', async () => withFixture(async fixture => {
  const unsafe = rootReadSql(fixture);
  sqlProbe.end.mockImplementation(async () => { expect(fixture.calls).toHaveLength(8); });
  const observation = await readApplicationLocalHatchetOperationalRootRecords(fixture.input, [rootRunId]);
  expect(observation).toEqual({ kind: 'root-record-observation', sourceConsistency: 'operational-root-records-only', entries: [{ runId: rootRunId, record: 'unobserved' }] });
  expect(sqlProbe.create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ host: '127.0.0.1', port: fixture.input.allocation.databasePort,
    database: fixture.props.databaseName, username: 'hatchet', password: fixture.input.credential.credentials().databasePassword,
    max: 1, prepare: false, connect_timeout: 2, connection: { default_transaction_read_only: true, statement_timeout: 2000, lock_timeout: 500, search_path: 'pg_catalog' } }));
  expect(unsafe).toHaveBeenCalledTimes(3); expect(sqlProbe.end).toHaveBeenCalledExactlyOnceWith({ timeout: 1 });
  expect(fixture.calls).toHaveLength(16); expect(JSON.stringify(observation)).not.toContain(fixture.input.credential.credentials().databasePassword);
}));

it.each(['database', 'engine'] as const)('refuses stopped %s even when the input allows stopped recovery; no diagnostic pool', async kind => withFixture(async fixture => {
  stopped(fixture, kind);
  await expect(readApplicationLocalHatchetOperationalRootRecords({ ...fixture.input, allowStopped: true }, [rootRunId])).rejects.toThrow('OWNED_CONTAINER_STOPPED');
  expect(sqlProbe.create).not.toHaveBeenCalled();
}));

it('captures candidate IDs before the first currentness/physical await', async () => withFixture(async fixture => {
  rootReadSql(fixture); const ids = [rootRunId];
  let changed = false;
  await readApplicationLocalHatchetOperationalRootRecords({ ...fixture.input, assertCurrent: async () => {
    if (!changed) { changed = true; ids[0] = '20000000-0000-4000-8000-000000000002'; }
  } }, ids);
}));

it('withholds a result when physical custody changes after SQL, after joining its pool', async () => withFixture(async fixture => {
  rootReadSql(fixture);
  sqlProbe.end.mockImplementation(async () => { fixture.engine.Id = '9'.repeat(64); });
  await expect(readApplicationLocalHatchetOperationalRootRecords(fixture.input, [rootRunId])).rejects.toThrow('LOCAL_HATCHET_RETAINED_IDENTITY_INVALID');
  expect(sqlProbe.end).toHaveBeenCalledTimes(1); expect(fixture.calls).toHaveLength(16);
}));

it('withholds a result on lost currentness during pool retirement', async () => withFixture(async fixture => {
  rootReadSql(fixture); let lost = false; const failure = new Error('owned-currentness-lost');
  sqlProbe.end.mockImplementation(async () => { lost = true; });
  await expect(readApplicationLocalHatchetOperationalRootRecords({ ...fixture.input, assertCurrent: async () => { if (lost) throw failure; } }, [rootRunId])).rejects.toBe(failure);
  expect(sqlProbe.end).toHaveBeenCalledTimes(1); expect(fixture.calls).toHaveLength(8);
}));

it('normalizes driver/session failure without leaking the cause and still joins the own pool', async () => withFixture(async fixture => {
  rootReadSql(fixture); sqlProbe.unsafe.mockRejectedValue(new Error('private password SQL payload'));
  const failure = await readApplicationLocalHatchetOperationalRootRecords(fixture.input, [rootRunId]).catch(cause => cause);
  expect(failure.message).toBe('LOCAL_HATCHET_ROOT_RECORD_READ_UNAVAILABLE'); expect(failure.cause).toBeUndefined();
  expect(sqlProbe.end).toHaveBeenCalledExactlyOnceWith({ timeout: 1 }); expect(sqlProbe.begin).not.toHaveBeenCalled();
}));

it('session mismatch refuses before the fixed root query', async () => withFixture(async fixture => {
  rootReadSql(fixture); sqlProbe.unsafe.mockResolvedValue([{ database: 'foreign', username: 'hatchet' }]);
  await expect(readApplicationLocalHatchetOperationalRootRecords(fixture.input, [rootRunId])).rejects.toThrow('ROOT_RECORD_SESSION_INVALID');
  expect(sqlProbe.begin).not.toHaveBeenCalled(); expect(sqlProbe.end).toHaveBeenCalledTimes(1);
}));

it('failed pool retirement is a fixed custody failure, never a successful observation', async () => withFixture(async fixture => {
  rootReadSql(fixture); sqlProbe.end.mockRejectedValue(new Error('private driver retirement payload'));
  const failure = await readApplicationLocalHatchetOperationalRootRecords(fixture.input, [rootRunId]).catch(cause => cause);
  expect(failure.message).toBe('LOCAL_HATCHET_ROOT_RECORD_POOL_RETIREMENT_UNCONFIRMED'); expect(failure.cause).toBeUndefined();
  expect(fixture.calls).toHaveLength(8);
}));

it('abort interrupts only its own pool, joins the pending SQL, and never returns late data', async () => withFixture(async fixture => {
  rootReadSql(fixture); const controller = new AbortController();
  let finish!: (rows: object[]) => void, began!: () => void;
  const started = new Promise<void>(resolve => { began = resolve; });
  sqlProbe.unsafe.mockImplementation(() => { began(); return new Promise<object[]>(resolve => { finish = resolve; }); });
  const read = readApplicationLocalHatchetOperationalRootRecords({ ...fixture.input, authorityLost: controller.signal }, [rootRunId]);
  const failure = new Error('owned-abort'); const rejected = expect(read).rejects.toBe(failure);
  await started; controller.abort(failure); await Promise.resolve(); await Promise.resolve();
  expect(sqlProbe.end).toHaveBeenCalledExactlyOnceWith({ timeout: 0 });
  let joined = false; void read.then(() => { joined = true; }, () => { joined = true; });
  await Promise.resolve(); expect(joined).toBe(false);
  finish([{ database: fixture.props.databaseName, username: 'hatchet' }]); await rejected;
  expect(sqlProbe.end).toHaveBeenCalledTimes(1); expect(sqlProbe.begin).not.toHaveBeenCalled();
}));


it('does not invoke session accessors or attach their raw failures', async () => withFixture(async fixture => {
  rootReadSql(fixture); const getter = vi.fn(() => { throw new Error('private getter payload'); });
  const row = Object.defineProperty({ username: 'hatchet' }, 'database', { get: getter });
  sqlProbe.unsafe.mockResolvedValue([row]);
  const failure = await readApplicationLocalHatchetOperationalRootRecords(fixture.input, [rootRunId]).catch(cause => cause);
  expect(failure.message).toBe('LOCAL_HATCHET_ROOT_RECORD_SESSION_INVALID'); expect(failure.cause).toBeUndefined();
  expect(getter).not.toHaveBeenCalled(); expect(sqlProbe.end).toHaveBeenCalledTimes(1);
}));

it('normalizes synchronous pool construction errors without attempting an unknown retirement', async () => withFixture(async fixture => {
  sqlProbe.create.mockImplementationOnce(() => { throw new Error('private construction payload'); });
  const failure = await readApplicationLocalHatchetOperationalRootRecords(fixture.input, [rootRunId]).catch(cause => cause);
  expect(failure.message).toBe('LOCAL_HATCHET_ROOT_RECORD_READ_UNAVAILABLE'); expect(failure.cause).toBeUndefined();
  expect(sqlProbe.end).not.toHaveBeenCalled();
}));
