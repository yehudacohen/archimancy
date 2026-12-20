import { execFileSync } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmod, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { openApplicationAtomicLeaseStore } from '../src/atomic-lease-store.js';
import { discardApplicationLocalFailedStart } from '../src/local-failed-start-discard.js';
import { applicationLocalNativeClaimDomains, applicationLocalNativeClaimToken, applicationLocalOwnedDockerClaims } from '../src/local-owned-docker-claims.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';
import { acquireApplicationAlchemyOperationalLease } from '../src/operational-lease.js';

const docker = (args: readonly string[]) => execFileSync('docker', [...args], { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] }).trim();
const exists = (kind: 'container' | 'volume', name: string) => {
  try { docker([kind, 'inspect', name]); return true; } catch { return false; }
};
const image = 'node:22-alpine';
const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => { for (const cleanup of cleanups.splice(0).reverse()) await cleanup(); });

type Frontier = 'never-activated' | 'failed-before-ready' | 'stopped-after-ready';

/** One application's operation authority, recorded the way a Local start records it. */
async function seed(frontier: Frontier, options: { readonly nonce?: boolean; readonly identity?: boolean } = {}) {
  const suffix = randomUUID().slice(0, 8), context = docker(['context', 'show']);
  const application = `neutral-discard-${suffix}`, identity = applicationAlchemyOperationalIdentity({ application, name: 'development' });
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-discard-')));
  await chmod(root, 0o700);
  const member = { implementationId: 'database', physical: { dockerContext: context,
    containerName: `archimancy-${application}-postgres`, volumeName: `archimancy-${application}-data` } };
  const nonce = randomBytes(32).toString('hex');
  // An owned identity stack: Kratos and Hydra, each with its own container and data volume.
  const identityStack = { implementationId: 'identity', allocation: { context,
    kratos: { containerName: `archimancy-${application}-kratos`, volumeName: `archimancy-${application}-kratos-data` },
    hydra: { containerName: `archimancy-${application}-hydra`, volumeName: `archimancy-${application}-hydra-data` } } };
  const identities = options.identity ? [identityStack] : [];
  const lease = await acquireApplicationAlchemyOperationalLease(root, identity, { owner: 'neutral-start' });
  const migration = frontier === 'never-activated'
    ? { state: 'blocked', code: 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF' } : { state: 'fresh-activated' };
  const applicationExecution = frontier === 'never-activated' ? undefined
    : { state: frontier === 'failed-before-ready' ? 'starting' : 'stopped', processes: [] };
  await lease.commitRecord({ key: 'local-native-operation/v1alpha1', expectedRevision: 0, value: {
    apiVersion: 'archimancy.localNativeOperationAuthority/v1alpha1', revision: 1, operationId: 'development',
    selection: { application, members: [member], ...(options.identity ? { managedIdentities: identities } : {}) }, migration, ...(applicationExecution ? { applicationExecution } : {}) } });
  if (options.nonce ?? frontier !== 'never-activated') {
    await lease.commitRecord({ key: 'native-postgres/execution-v1', expectedRevision: 0,
      value: { apiVersion: 'archimancy.nativePostgresExecution/v1alpha1', volumeClaimToken: nonce, phase: 'effect-pending', retained: [] } });
  }
  await lease.release();
  const claims = applicationLocalOwnedDockerClaims({ nonce, postgres: [member], identities });
  const labels = (claimLabel: string, token: string | undefined) => ['--label', `alchemy::stack=${identity.key}`,
    ...(token ? ['--label', `${claimLabel}=${token}`] : [])];
  const fixture = {
    application, identity, root, member,
    /** The volume and container the start's fenced providers create, with their claims or without. */
    createVolume(claimed: boolean) {
      docker(['volume', 'create', ...labels('alchemy::archimancy-volume-claim', claimed ? claims.volumes[0]?.token : undefined), member.physical.volumeName]);
    },
    createContainer(claimed: boolean, running: boolean) {
      docker(['container', running ? 'run' : 'create', ...(running ? ['--detach'] : []), '--name', member.physical.containerName,
        ...labels('alchemy::archimancy-container-claim', claimed ? claims.containers[0]?.token : undefined),
        '--mount', `type=volume,source=${member.physical.volumeName},target=/data`, image, 'sleep', '600']);
    },
    identityStack,
    /** The identity stack's volumes and running containers, as its fenced providers create them. */
    createIdentityStack() {
      for (const service of [identityStack.allocation.kratos, identityStack.allocation.hydra]) {
        const volume = claims.volumes.find(value => value.name === service.volumeName);
        const container = claims.containers.find(value => value.name === service.containerName);
        docker(['volume', 'create', ...labels('alchemy::archimancy-volume-claim', volume?.token), service.volumeName]);
        docker(['container', 'run', '--detach', '--name', service.containerName, ...labels('alchemy::archimancy-container-claim', container?.token),
          '--mount', `type=volume,source=${service.volumeName},target=/data`, image, 'sleep', '600']);
      }
    },
    discard: (confirmRetained = false) => discardApplicationLocalFailedStart({ authorityRoot: root, operationId: 'development',
      owner: `neutral-discard:${randomUUID()}`, confirmRetained }),
  };
  // Every fixture object goes through the same supported discard, never a name-based removal.
  cleanups.push(async () => {
    try { await fixture.discard(true); } catch { /* A test may already have removed the authority. */ }
    await rm(root, { recursive: true, force: true });
  });
  return fixture;
}

describe('discarding a Local start without Docker', () => {
  it('refuses while a session holds the operation claim', async () => {
    const fixture = await seed('failed-before-ready');
    const held = await acquireApplicationAlchemyOperationalLease(fixture.root, fixture.identity, { owner: 'neutral-live-session', ttlMs: 60_000 });
    try {
      await expect(fixture.discard()).rejects.toThrow('LOCAL_DISCARD_SESSION_ACTIVE');
    } finally { await held.release(); }
  });

  it('claims each owned identity service\'s container and volume under the start\'s nonce', () => {
    const nonce = randomBytes(32).toString('hex');
    const allocation = { context: 'neutral', kratos: { containerName: 'k', volumeName: 'k-data' }, hydra: { containerName: 'h', volumeName: 'h-data' } };
    const claims = applicationLocalOwnedDockerClaims({ nonce, postgres: [], identities: [{ implementationId: 'identity', allocation }] });
    expect(claims.containers.map(value => value.name)).toEqual(['k', 'h']);
    expect(claims.volumes.map(value => value.name)).toEqual(['k-data', 'h-data']);
    expect(new Set([...claims.containers, ...claims.volumes].map(value => value.token)).size).toBe(4);
    const other = applicationLocalOwnedDockerClaims({ nonce: randomBytes(32).toString('hex'), postgres: [],
      identities: [{ implementationId: 'identity', allocation: { context: allocation.context, kratos: allocation.kratos } }] });
    expect(other.containers.map(value => value.name)).toEqual(['k']);
    expect(other.containers[0]?.token).not.toBe(claims.containers[0]?.token);
  });

  it('names how to record an application when no operation authority exists', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-discard-empty-'));
    cleanups.push(() => rm(root, { recursive: true, force: true }));
    await expect(discardApplicationLocalFailedStart({ authorityRoot: root, operationId: 'development', owner: 'neutral' }))
      .rejects.toThrow(/LOCAL_DISCARD_NO_AUTHORITY.*archimancy dev --discard-failed-start/u);
  });
});

// Explicit owned-container opt-in; every object is created and removed by this test alone.
describe.runIf(process.env.ARCHIMANCY_LOCAL_DOCKER_TEST === '1')('discarding a Local start on real Docker', () => {
  it('removes exactly the container and volume a start that failed before Ready created', async () => {
    const fixture = await seed('failed-before-ready');
    fixture.createVolume(true);
    fixture.createContainer(true, true);
    const result = await fixture.discard();
    expect(result).toMatchObject({ application: fixture.application, retained: false });
    expect(result.removed.map(entry => [entry.kind, entry.name, entry.owned])).toEqual([
      ['container', fixture.member.physical.containerName, true], ['volume', fixture.member.physical.volumeName, true]]);
    expect(exists('container', fixture.member.physical.containerName)).toBe(false);
    expect(exists('volume', fixture.member.physical.volumeName)).toBe(false);
  }, 60_000);

  it('removes the owned identity stack\'s containers and volumes with the database', async () => {
    const fixture = await seed('failed-before-ready', { identity: true });
    fixture.createVolume(true);
    fixture.createIdentityStack();
    const result = await fixture.discard();
    const { kratos, hydra } = fixture.identityStack.allocation;
    expect(result.removed.map(entry => [entry.kind, entry.name, entry.owned]).sort()).toEqual([
      ['container', hydra.containerName, true], ['container', kratos.containerName, true],
      ['volume', fixture.member.physical.volumeName, true], ['volume', hydra.volumeName, true], ['volume', kratos.volumeName, true]]);
    for (const service of [kratos, hydra]) {
      expect(exists('container', service.containerName)).toBe(false);
      expect(exists('volume', service.volumeName)).toBe(false);
    }
  }, 60_000);

  it('refuses data from a run that reached Ready unless confirmed', async () => {
    const fixture = await seed('stopped-after-ready');
    fixture.createVolume(true);
    await expect(fixture.discard()).rejects.toThrow(/LOCAL_DISCARD_RETAINED_REFUSED.*--confirm-discard-retained/u);
    expect(exists('volume', fixture.member.physical.volumeName)).toBe(true);
    const result = await fixture.discard(true);
    expect(result).toMatchObject({ retained: true, removed: [{ kind: 'volume', owned: true }] });
    expect(exists('volume', fixture.member.physical.volumeName)).toBe(false);
  }, 60_000);

  it('refuses an object of this application that no recorded start claims, and never touches another application', async () => {
    const fixture = await seed('never-activated');
    const other = await seed('failed-before-ready');
    fixture.createVolume(false);
    other.createVolume(true);
    await expect(fixture.discard()).rejects.toThrow(/LOCAL_DISCARD_UNCLAIMED_REFUSED.*archimancy dev --discard-failed-start --confirm-discard-retained/u);
    expect(exists('volume', fixture.member.physical.volumeName)).toBe(true);
    const result = await fixture.discard(true);
    expect(result.removed).toEqual([{ kind: 'volume', context: fixture.member.physical.dockerContext,
      name: fixture.member.physical.volumeName, owned: false }]);
    expect(exists('volume', other.member.physical.volumeName)).toBe(true);
  }, 60_000);

  it('never removes a running container that carries no claim of the recorded start', async () => {
    const fixture = await seed('failed-before-ready');
    fixture.createVolume(true);
    fixture.createContainer(false, true);
    await expect(fixture.discard(true)).rejects.toThrow('LOCAL_DISCARD_FOREIGN_CONTAINER_RUNNING');
    expect(exists('container', fixture.member.physical.containerName)).toBe(true);
    expect(exists('volume', fixture.member.physical.volumeName)).toBe(true);
    // The test's own unclaimed container is stopped before the fixture's supervised discard.
    docker(['container', 'stop', '--time', '0', fixture.member.physical.containerName]);
  }, 60_000);
});

const stackKey = 'alchemy::stack', containerClaim = 'alchemy::archimancy-container-claim', volumeClaim = 'alchemy::archimancy-volume-claim';
interface FakeObject { readonly kind: 'container' | 'volume'; readonly id: string; readonly name: string; readonly labels: Record<string, string> }

/** A recorded start whose event logs each own one container and one volume, claimed under its nonce. */
async function recordBatchStart(logs: number) {
  const context = 'neutral-batch', application = `neutral-batch-${randomUUID().slice(0, 8)}`;
  const identity = applicationAlchemyOperationalIdentity({ application, name: 'development' });
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-discard-batch-')));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  await chmod(root, 0o700);
  const nonce = randomBytes(32).toString('hex');
  const eventLogs = Array.from({ length: logs }, (_, index) => ({ implementationId: `log-${index}`, physical: { dockerContext: context,
    containerName: `archimancy-${application}-log-${index}`, volumeName: `archimancy-${application}-log-${index}-data` } }));
  const lease = await acquireApplicationAlchemyOperationalLease(root, identity, { owner: 'neutral-start' });
  await lease.commitRecord({ key: 'local-native-operation/v1alpha1', expectedRevision: 0, value: {
    apiVersion: 'archimancy.localNativeOperationAuthority/v1alpha1', revision: 1, operationId: 'development',
    selection: { application, members: [], managedEventLogs: eventLogs }, migration: { state: 'fresh-activated' },
    applicationExecution: { state: 'starting', processes: [] } } });
  await lease.commitRecord({ key: 'native-postgres/execution-v1', expectedRevision: 0,
    value: { apiVersion: 'archimancy.nativePostgresExecution/v1alpha1', volumeClaimToken: nonce, phase: 'effect-pending', retained: [] } });
  await lease.release();
  const claims = applicationLocalOwnedDockerClaims({ nonce, postgres: [], eventLogs });
  const owned: FakeObject[] = [
    ...claims.containers.map((claim): FakeObject => ({ kind: 'container', id: `id-${claim.name}`, name: claim.name,
      labels: { [stackKey]: identity.key, [containerClaim]: claim.token } })),
    ...claims.volumes.map((claim): FakeObject => ({ kind: 'volume', id: claim.name, name: claim.name,
      labels: { [stackKey]: identity.key, [volumeClaim]: claim.token } })),
  ];
  return { root, identity, context, owned };
}

/**
 * A Docker runner that answers the observation and inspect calls from `objects`
 * and records every `rm`. A batch of several ids fails when `failBatches` is set;
 * an id in `failRemoval` fails whenever it is removed.
 */
function fakeDocker(objects: readonly FakeObject[], options: { readonly failBatches?: boolean; readonly failRemoval?: readonly string[] } = {}) {
  const live = new Map(objects.map(value => [value.id, value]));
  const removals: string[][] = [];
  const command = async (_context: string, args: readonly string[]): Promise<string> => {
    const kind = args[0];
    if (args[1] === 'ls') {
      if (args.some(value => value.startsWith('volume='))) return '';
      return [...live.values()].filter(value => value.kind === kind)
        .map(value => kind === 'volume' ? value.name : value.id).join('\n');
    }
    if (args[1] === 'inspect') {
      const reference = args[args.length - 1];
      const found = [...live.values()].find(value => value.kind === kind && (value.id === reference || value.name === reference));
      if (!found) throw new Error(`Error response from daemon: No such ${kind}: ${reference}`);
      return JSON.stringify(kind === 'container'
        ? { Id: found.id, Name: `/${found.name}`, Config: { Labels: found.labels }, State: { Running: false } }
        : { Name: found.name, Labels: found.labels });
    }
    if (args[1] === 'rm') {
      const ids = args.slice(kind === 'container' ? 3 : 2);
      removals.push([...args]);
      if (options.failBatches && ids.length > 1) throw new Error('Error response from daemon: batch refused');
      for (const id of ids) {
        if (!live.has(id)) throw new Error(`Error response from daemon: No such ${kind}: ${id}`);
        if (options.failRemoval?.includes(id)) throw new Error(`Error response from daemon: conflict removing ${id}`);
        live.delete(id);
      }
      return '';
    }
    throw new Error(`unexpected docker call: ${args.join(' ')}`);
  };
  return { command, removals, remaining: () => live.size };
}

describe('discarding a Local start through batched Docker calls', () => {
  it('removes every owned container, then every owned volume, in one batched rm each', async () => {
    const start = await recordBatchStart(3);
    const docker = fakeDocker(start.owned);
    const result = await discardApplicationLocalFailedStart({ authorityRoot: start.root, operationId: 'development',
      owner: 'neutral-batch', command: docker.command });
    const containers = start.owned.filter(value => value.kind === 'container').map(value => value.id);
    const volumes = start.owned.filter(value => value.kind === 'volume').map(value => value.id);
    expect(docker.removals).toEqual([['container', 'rm', '--force', ...containers], ['volume', 'rm', ...volumes]]);
    expect(result.removed.map(entry => [entry.kind, entry.owned])).toEqual([
      ...containers.map(() => ['container', true]), ...volumes.map(() => ['volume', true])]);
    expect(docker.remaining()).toBe(0);
  });

  it('bounds each batched rm to 50 ids', async () => {
    const start = await recordBatchStart(60);
    const docker = fakeDocker(start.owned);
    await discardApplicationLocalFailedStart({ authorityRoot: start.root, operationId: 'development', owner: 'neutral-batch', command: docker.command });
    expect(docker.removals.map(args => [args[0], args.length - (args[0] === 'container' ? 3 : 2)])).toEqual([['container', 50], ['container', 10], ['volume', 50], ['volume', 10]]);
  });

  it('sends no rm at all while an unclaimed object of the application is unconfirmed', async () => {
    const start = await recordBatchStart(2);
    const stray: FakeObject = { kind: 'container', id: 'id-stray', name: `archimancy-${start.identity.application}-stray`, labels: { [stackKey]: start.identity.key } };
    const docker = fakeDocker([...start.owned, stray]);
    await expect(discardApplicationLocalFailedStart({ authorityRoot: start.root, operationId: 'development', owner: 'neutral-batch', command: docker.command }))
      .rejects.toThrow('LOCAL_DISCARD_UNCLAIMED_REFUSED');
    expect(docker.removals).toEqual([]);
    expect(docker.remaining()).toBe(start.owned.length + 1);
  });

  it('falls back to one rm per object when a batch fails, and removes each', async () => {
    const start = await recordBatchStart(2);
    const docker = fakeDocker(start.owned, { failBatches: true });
    await discardApplicationLocalFailedStart({ authorityRoot: start.root, operationId: 'development', owner: 'neutral-batch', command: docker.command });
    const containers = start.owned.filter(value => value.kind === 'container').map(value => value.id);
    const volumes = start.owned.filter(value => value.kind === 'volume').map(value => value.id);
    expect(docker.removals).toEqual([
      ['container', 'rm', '--force', ...containers],
      ...containers.map(id => ['container', 'rm', '--force', id]),
      ['volume', 'rm', ...volumes],
      ...volumes.map(id => ['volume', 'rm', id]),
    ]);
    expect(docker.remaining()).toBe(0);
  });

  it('names the container that could not be removed after the fallback', async () => {
    const start = await recordBatchStart(2);
    const failing = start.owned.find(value => value.kind === 'container');
    if (!failing) throw new Error('fixture records a container');
    const docker = fakeDocker(start.owned, { failBatches: true, failRemoval: [failing.id] });
    await expect(discardApplicationLocalFailedStart({ authorityRoot: start.root, operationId: 'development', owner: 'neutral-batch', command: docker.command }))
      .rejects.toThrow(new RegExp(`LOCAL_DISCARD_REMOVE_FAILED: container ${failing.name} could not be removed`, 'u'));
  });
});

/** A recorded start with one owned database and one owned actor runtime, each a container and a volume claimed under its nonce. */
async function recordStartWithActorRuntime(frontier: Frontier) {
  const context = 'neutral-actors', application = `neutral-actors-${randomUUID().slice(0, 8)}`;
  const identity = applicationAlchemyOperationalIdentity({ application, name: 'development' });
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-discard-actors-')));
  cleanups.push(() => rm(root, { recursive: true, force: true }));
  await chmod(root, 0o700);
  const nonce = randomBytes(32).toString('hex');
  const postgres = [{ implementationId: 'database', physical: { dockerContext: context,
    containerName: `archimancy-${application}-postgres`, volumeName: `archimancy-${application}-data` } }];
  const actorRuntimes = [{ implementationId: 'actors', physical: { dockerContext: context,
    containerName: `archimancy-${application}-actors`, volumeName: `archimancy-${application}-actors-data` } }];
  const lease = await acquireApplicationAlchemyOperationalLease(root, identity, { owner: 'neutral-start' });
  await lease.commitRecord({ key: 'local-native-operation/v1alpha1', expectedRevision: 0, value: {
    apiVersion: 'archimancy.localNativeOperationAuthority/v1alpha1', revision: 1, operationId: 'development',
    selection: { application, members: postgres, managedActorRuntimes: actorRuntimes.map(({ implementationId, physical }) => ({
      implementationId, allocation: { implementationId, context: physical.dockerContext, containerName: physical.containerName,
        volumeName: physical.volumeName, port: 26420, artifactDirectory: `/neutral/${implementationId}` } })) },
    migration: frontier === 'never-activated' ? { state: 'blocked', code: 'FRESH_ENVIRONMENT_NOT_MIGRATION_PROOF' } : { state: 'fresh-activated' },
    ...(frontier === 'never-activated' ? {} : { applicationExecution: { state: frontier === 'failed-before-ready' ? 'starting' : 'stopped', processes: [] } }) } });
  await lease.commitRecord({ key: 'native-postgres/execution-v1', expectedRevision: 0,
    value: { apiVersion: 'archimancy.nativePostgresExecution/v1alpha1', volumeClaimToken: nonce, phase: 'effect-pending', retained: [] } });
  await lease.release();
  const releasedEpoch = lease.epoch;
  // A stopped run reopens by taking back exactly the epoch its stop released.
  const reopenable = async () => {
    const store = await openApplicationAtomicLeaseStore(join(root, 'operational-leases-v1'));
    try {
      const claim = await store.acquireReleasedEpoch({ ...identity, owner: 'neutral-reopen', token: randomUUID(), now: Date.now(),
        ttlMs: 60_000, priorEpoch: releasedEpoch });
      if (claim) await store.release(claim);
      return claim !== undefined;
    } finally { store.close(); }
  };
  const claims = applicationLocalOwnedDockerClaims({ nonce, postgres, actorRuntimes });
  const owned: FakeObject[] = [
    ...claims.containers.map((claim): FakeObject => ({ kind: 'container', id: `id-${claim.name}`, name: claim.name,
      labels: { [stackKey]: identity.key, [containerClaim]: claim.token } })),
    ...claims.volumes.map((claim): FakeObject => ({ kind: 'volume', id: claim.name, name: claim.name,
      labels: { [stackKey]: identity.key, [volumeClaim]: claim.token } })),
  ];
  const discard = (command: NonNullable<Parameters<typeof discardApplicationLocalFailedStart>[0]['command']>, options: { readonly abandonedOnly?: boolean } = {}) =>
    discardApplicationLocalFailedStart({ authorityRoot: root, operationId: 'development', owner: `neutral-discard:${randomUUID()}`, command, ...options });
  return { nonce, actorRuntimes, owned, discard, reopenable };
}

describe('discarding a Local start whose objects every managed provider claimed', () => {
  it('derives an actor runtime\'s claims with the same domain the fenced execution labels it with', () => {
    const nonce = randomBytes(32).toString('hex');
    const physical = { dockerContext: 'neutral', containerName: 'engine', volumeName: 'engine-data' };
    const claims = applicationLocalOwnedDockerClaims({ nonce, postgres: [], actorRuntimes: [{ implementationId: 'actors', physical }] });
    const domain = applicationLocalNativeClaimDomains.actorRuntime;
    expect(claims.containers).toEqual([{ context: 'neutral', name: 'engine', token: applicationLocalNativeClaimToken(nonce, `${domain}-container`, 'actors', 'engine') }]);
    expect(claims.volumes).toEqual([{ context: 'neutral', name: 'engine-data', token: applicationLocalNativeClaimToken(nonce, `${domain}-volume`, 'actors', 'engine-data') }]);
  });

  it('removes a failed start\'s actor runtime volume as its own, without a confirmation', async () => {
    const start = await recordStartWithActorRuntime('failed-before-ready');
    const docker = fakeDocker(start.owned);
    const result = await start.discard(docker.command);
    expect(result.removed.filter(entry => !entry.owned)).toEqual([]);
    expect(result.removed.map(entry => entry.name)).toEqual(expect.arrayContaining(start.actorRuntimes.flatMap(({ physical }) =>
      [physical.containerName, physical.volumeName])));
    expect(docker.remaining()).toBe(0);
  });

  it('removes what an interrupted teardown left, and a repeated discard succeeds while the record remains', async () => {
    const start = await recordStartWithActorRuntime('failed-before-ready');
    // The teardown removed the containers before it was interrupted; the volumes remain.
    const docker = fakeDocker(start.owned.filter(value => value.kind === 'volume'));
    expect((await start.discard(docker.command)).removed.map(entry => [entry.kind, entry.owned]))
      .toEqual([['volume', true], ['volume', true]]);
    expect(docker.remaining()).toBe(0);
    expect((await start.discard(docker.command)).removed).toEqual([]);
  });

  it('with abandonedOnly, removes an abandoned start and leaves every other frontier untouched', async () => {
    const abandoned = await recordStartWithActorRuntime('failed-before-ready');
    const abandonedDocker = fakeDocker(abandoned.owned);
    expect(await abandoned.discard(abandonedDocker.command, { abandonedOnly: true })).not.toHaveProperty('skipped');
    expect(abandonedDocker.remaining()).toBe(0);
    for (const frontier of ['stopped-after-ready', 'never-activated'] as const) {
      const kept = await recordStartWithActorRuntime(frontier);
      const docker = fakeDocker(kept.owned);
      const result = await kept.discard(docker.command, { abandonedOnly: true });
      expect(result).toMatchObject({ skipped: true, removed: [], retained: frontier === 'stopped-after-ready' });
      expect(docker.removals).toEqual([]);
      expect(docker.remaining()).toBe(kept.owned.length);
    }
  });

  it('still refuses the data of a run that reached Ready', async () => {
    const start = await recordStartWithActorRuntime('stopped-after-ready');
    const docker = fakeDocker(start.owned);
    await expect(start.discard(docker.command)).rejects.toThrow('LOCAL_DISCARD_RETAINED_REFUSED');
    expect(docker.removals).toEqual([]);
  });

  it('leaves a stopped run reopenable when it skips or refuses: the operation claim is never taken', async () => {
    const start = await recordStartWithActorRuntime('stopped-after-ready');
    const docker = fakeDocker(start.owned);
    expect(await start.discard(docker.command, { abandonedOnly: true })).toMatchObject({ skipped: true });
    await expect(start.discard(docker.command)).rejects.toThrow('LOCAL_DISCARD_RETAINED_REFUSED');
    expect(await start.reopenable()).toBe(true);
  });
});
