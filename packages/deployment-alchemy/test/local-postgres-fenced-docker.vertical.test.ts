// typecast-file-boundary: A fake Docker service tests every invocation fence without a daemon.
import { Docker } from 'alchemy/Docker/Docker';
import { Providers } from 'alchemy/Docker/Providers';
import { Stack } from 'alchemy/Stack';
import { Stage } from 'alchemy/Stage';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import { ExitCode } from 'effect/unstable/process/ChildProcessSpawner';
import { expect, it } from 'vitest';
import { applicationLocalPostgresFencedProvidersFromDocker, fencedApplicationLocalPostgresDockerService } from '../src/local-postgres-fenced-docker.js';

const mutationMethods = [
  ['volume', 'create'], ['volume', 'remove'],
  ['container', 'create'], ['container', 'start'], ['container', 'stop'], ['container', 'remove'],
  ['network', 'connect'], ['network', 'disconnect'],
  ['image', 'pull'], ['image', 'remove'],
] as const;

function service(events: string[]): Docker['Service'] {
  const make = (group: string, methods: readonly string[]) => Object.fromEntries(methods.map(method => [method,
    () => Effect.sync(() => { events.push(`${group}.${method}`); return `${group}.${method}`; }),
  ]));
  return { ...Object.fromEntries(['volume', 'container', 'network', 'image'].map(group => [group,
    make(group, mutationMethods.filter(([candidate]) => candidate === group).map(([, method]) => method)),
  ])), run: () => Effect.sync(() => { events.push('run'); return 'run'; }) } as unknown as Docker['Service'];
}

function operation(fenced: Docker['Service'], group: string, method: string): Effect.Effect<string> {
  // typecast: the fixture registers only Effect-returning fake service methods.
  const nested: unknown = group === 'root' ? fenced : Reflect.get(fenced, group);
  return Reflect.apply(Reflect.get(nested as object, method), nested, []) as Effect.Effect<string>;
}

it('checks the same borrowed epoch around each Docker service call, including replacement/deletion and bridge effects', async () => {
  const events: string[] = [];
  const fenced = fencedApplicationLocalPostgresDockerService(service(events), async () => { events.push('fence'); });
  for (const [group, method] of mutationMethods) {
    await Effect.runPromise(operation(fenced, group, method));
    expect(events.slice(-3)).toEqual(['fence', `${group}.${method}`, 'fence']);
  }
  await Effect.runPromise(operation(fenced, 'root', 'run'));
  expect(events.slice(-3)).toEqual(['fence', 'run', 'fence']);
});

it('pre-effect lease loss makes zero external calls, while post-effect loss cannot be disclosed as success', async () => {
  const before: string[] = [];
  const stale = fencedApplicationLocalPostgresDockerService(service(before), async () => { throw new Error('stale epoch'); });
  await expect(Effect.runPromise(operation(stale, 'volume', 'remove'))).rejects.toThrow('stale epoch');
  expect(before).toEqual([]);

  const after: string[] = [];
  let checks = 0;
  const lost = fencedApplicationLocalPostgresDockerService(service(after), async () => {
    if (++checks === 2) throw new Error('epoch lost after Docker effect');
  });
  await expect(Effect.runPromise(operation(lost, 'container', 'create'))).rejects.toThrow('epoch lost after Docker effect');
  expect(after).toEqual(['container.create']);
});

it('refuses a foreign managed container before Alchemy can start, stop or delete it', async () => {
  const effects: string[] = [];
  let labels: Record<string, string> = {};
  const docker = { container: {
    inspect: () => Effect.succeed({ Name: '/owned-events', Config: { Labels: labels } }),
    start: () => Effect.sync(() => { effects.push('start'); }),
    stop: () => Effect.sync(() => { effects.push('stop'); }),
    remove: () => Effect.sync(() => { effects.push('remove'); }),
  } } as unknown as Docker['Service'];
  const token = 'c'.repeat(64);
  const fenced = fencedApplicationLocalPostgresDockerService(docker, async () => {}, undefined,
    [{ name: 'owned-events', context: 'selected-daemon', token }]);
  await expect(Effect.runPromise(fenced.container.inspect('owned-events', 'selected-daemon'))).rejects.toThrow('FOREIGN_CONTAINER_CLAIM');
  await expect(Effect.runPromise(fenced.container.start('owned-events', 'selected-daemon'))).rejects.toThrow('FOREIGN_CONTAINER_CLAIM');
  await expect(Effect.runPromise(fenced.container.stop('owned-events', 'selected-daemon'))).rejects.toThrow('FOREIGN_CONTAINER_CLAIM');
  await expect(Effect.runPromise(fenced.container.remove('owned-events', true, 'selected-daemon'))).rejects.toThrow('FOREIGN_CONTAINER_CLAIM');
  expect(effects).toEqual([]);
  labels = { 'alchemy::archimancy-container-claim': token };
  await Effect.runPromise(fenced.container.start('owned-events', 'selected-daemon'));
  expect(effects).toEqual(['start']);
});

it('retries a never-started claimed container on a busy host port with backoff, then removes it when start still fails', async () => {
  const token = 'c'.repeat(64), id = 'a'.repeat(64);
  const run = async (failures: number, message: string) => {
    const calls: string[] = [];
    let remaining = failures;
    const docker = { container: {
      inspect: () => Effect.succeed({ Id: id, Name: '/owned-data', State: { Status: 'created' }, Config: { Labels: { 'alchemy::archimancy-container-claim': token } } }),
      start: (name: string) => Effect.suspend(() => {
        calls.push(`start:${name}`);
        return remaining-- > 0 ? Effect.fail(new Error(message)) : Effect.succeed('started');
      }),
      remove: (name: string, force: boolean) => Effect.sync(() => { calls.push(`remove:${name}:${force}`); }),
    } } as unknown as Docker['Service'];
    const fenced = fencedApplicationLocalPostgresDockerService(docker, async () => {}, undefined,
      [{ name: 'owned-data', context: 'selected-daemon', token }], [], undefined, undefined, undefined, undefined, undefined, [1, 2, 4]);
    const outcome = await Effect.runPromise(fenced.container.start('owned-data', 'selected-daemon')).then(() => 'started', (error: Error) => error.message);
    return { outcome, calls };
  };
  const busy = 'failed to bind host port for 127.0.0.1:25001: address already in use';
  const starts = (count: number) => Array.from({ length: count }, () => 'start:owned-data');
  expect(await run(1, busy)).toEqual({ outcome: 'started', calls: starts(2) });
  // A port held for a while (another process's outgoing connection) clears within the backoff.
  expect(await run(3, busy)).toEqual({ outcome: 'started', calls: starts(4) });
  expect(await run(4, busy)).toEqual({ outcome: busy, calls: [...starts(4), `remove:${id}:true`] });
  expect(await run(1, 'image unavailable')).toEqual({ outcome: 'image unavailable', calls: ['start:owned-data', `remove:${id}:true`] });
});

it('injects and verifies the private managed-container claim during create', async () => {
  const token = 'd'.repeat(64);
  let labels: Record<string, string> = {};
  const docker = { container: {
    create: (options: { label?: Record<string, string> }) => Effect.sync(() => {
      labels = options.label ?? {}; return { stdout: 'a'.repeat(64) };
    }),
    inspect: () => Effect.sync(() => ({ Name: '/owned-events', Config: { Labels: labels } })),
  } } as unknown as Docker['Service'];
  const fenced = fencedApplicationLocalPostgresDockerService(docker, async () => {}, undefined,
    [{ name: 'owned-events', context: 'selected-daemon', token }]);
  await Effect.runPromise(fenced.container.create({ name: 'owned-events', context: 'selected-daemon', image: 'inert-image',
    volume: undefined, env: undefined, restart: 'no', rm: false, command: undefined, p: undefined,
    label: {}, 'stop-timeout': undefined,
    'health-cmd': undefined, 'health-interval': undefined, 'health-timeout': undefined,
    'health-retries': undefined, 'health-start-period': undefined, 'health-start-interval': undefined }));
  expect(labels['alchemy::archimancy-container-claim']).toBe(token);
});

it('injects the fenced Docker service underneath the actual Volume/Container provider collection', async () => {
  const events: string[] = [];
  const layer = applicationLocalPostgresFencedProvidersFromDocker(async () => { events.push('fence'); },
    Layer.succeed(Docker, service(events)));
  const result = await Effect.runPromise(Effect.gen(function* () {
    yield* Providers;
    const docker = yield* Docker;
    return yield* operation(docker, 'volume', 'create');
  }).pipe(
    Effect.provide(layer),
    Effect.provideService(Stack, {} as Stack['Service']),
    Effect.provideService(Stage, 'resources'),
  ));
  expect(result).toBe('volume.create');
  expect(events).toEqual(['fence', 'volume.create', 'fence']);
});

it('reopens a retained fixed backing with reordered options and refuses changed options without create', async () => {
  const events: string[] = [];
  const claim = { name: 'owned-data', context: 'selected-daemon', token: 'a'.repeat(64) };
  const requested = { type: 'none', o: 'bind', device: '/neutral/backing' };
  let observed = { device: requested.device, o: requested.o, type: requested.type };
  const fenced = fencedApplicationLocalPostgresDockerService(service(events), async () => { events.push('fence'); },
    claim, [], [], undefined, undefined, undefined, async actual => {
      expect(actual).toEqual(claim);
      events.push('retained-read');
      return { Name: claim.name, Driver: 'local', Options: observed,
        Labels: { 'alchemy::archimancy-volume-claim': claim.token, resource: 'fixed' } };
    });
  const reopen = () => Effect.runPromise(fenced.volume.create({ name: claim.name, context: claim.context,
    label: { resource: 'fixed' }, opt: requested }));
  await expect(reopen()).resolves.toMatchObject({ exitCode: 0, stdout: claim.name });
  observed = { ...observed, device: '/neutral/other-backing' };
  await expect(reopen()).rejects.toThrow('LOCAL_POSTGRES_RETAINED_VOLUME_CHANGED');
  expect(events.filter(value => value === 'retained-read')).toHaveLength(2);
  expect(events).not.toContain('volume.create');
});

it('carries the exact volume claim through the real provider layer, not only a direct service wrapper', async () => {
  const events: string[] = [];
  const token = 'a'.repeat(64);
  const docker = { volume: {
    create: (options: { name: string; label?: Record<string, string> }) => Effect.sync(() => {
      events.push(`create:${options.name}:${options.label?.['alchemy::archimancy-volume-claim']}`);
      return { stdout: options.name };
    }),
    inspect: (name: string) => Effect.sync(() => {
      events.push(`inspect:${name}`);
      return { Name: name, Labels: { 'alchemy::archimancy-volume-claim': token } };
    }),
  } } as unknown as Docker['Service'];
  const layer = applicationLocalPostgresFencedProvidersFromDocker(async () => { events.push('fence'); },
    Layer.succeed(Docker, docker), { name: 'owned-data', token });
  await Effect.runPromise(Effect.gen(function* () {
    yield* Providers;
    const guarded = yield* Docker;
    yield* guarded.volume.create({ name: 'owned-data' });
  }).pipe(
    Effect.provide(layer),
    Effect.provideService(Stack, {} as Stack['Service']),
    Effect.provideService(Stage, 'resources'),
  ));
  expect(events).toEqual(['fence', `create:owned-data:${token}`, 'fence', 'inspect:owned-data', 'fence', 'fence']);
});

it('fences Docker idempotent volume create against an independent writer that wins after observation', async () => {
  const events: string[] = [];
  const token = 'a'.repeat(64);
  let labels: Record<string, string> = { foreign: 'writer' };
  const docker = { container: {
    create: () => Effect.sync(() => { events.push('container.create'); return { stdout: 'container-id' }; }),
  }, volume: {
    create: (options: { name: string; label?: Record<string, string> }) => Effect.sync(() => {
      events.push(`create:${options.name}`);
      // Docker volume create succeeds without replacing existing labels.
      return { stdout: options.name };
    }),
    inspect: (name: string) => Effect.sync(() => { events.push(`inspect:${name}`); return { Name: name, Labels: labels }; }),
    remove: () => Effect.sync(() => { events.push('remove'); return { stdout: '' }; }),
  } } as unknown as Docker['Service'];
  const fenced = fencedApplicationLocalPostgresDockerService(docker, async () => { events.push('fence'); },
    { name: 'owned-data', token });
  await expect(Effect.runPromise(Effect.gen(function* () {
    yield* fenced.volume.create({ name: 'owned-data' });
    yield* fenced.container.create({} as Parameters<Docker['Service']['container']['create']>[0]);
  })))
    .rejects.toThrow('LOCAL_POSTGRES_FOREIGN_VOLUME_CLAIM');
  expect(events).toEqual(['fence', 'create:owned-data', 'fence', 'inspect:owned-data', 'fence']);
  events.length = 0;
  labels = { 'alchemy::archimancy-volume-claim': token };
  await Effect.runPromise(fenced.volume.create({ name: 'owned-data' }));
  expect(events).toEqual(['fence', 'create:owned-data', 'fence', 'inspect:owned-data', 'fence', 'fence']);
  events.length = 0;
  await expect(Effect.runPromise(fenced.volume.create({ name: 'foreign-data' })))
    .rejects.toThrow('LOCAL_POSTGRES_VOLUME_CLAIM_INVALID');
  await expect(Effect.runPromise(fenced.volume.remove('owned-data')))
    .rejects.toThrow('LOCAL_POSTGRES_RETAINED_VOLUME_REMOVAL_FORBIDDEN');
  expect(events).toEqual(['fence']);
});

it('rejects lost sibling epoch after volume create and before claim inspection', async () => {
  const events: string[] = [];
  let checks = 0;
  const docker = { volume: {
    create: () => Effect.sync(() => { events.push('create'); return { stdout: 'owned-data' }; }),
    inspect: () => Effect.sync(() => { events.push('inspect'); return { Name: 'owned-data', Labels: {} }; }),
  } } as unknown as Docker['Service'];
  const fenced = fencedApplicationLocalPostgresDockerService(docker, async () => {
    if (++checks === 2) throw new Error('lease lost after create');
  }, { name: 'owned-data', token: 'a'.repeat(64) });
  await expect(Effect.runPromise(fenced.volume.create({ name: 'owned-data' })))
    .rejects.toThrow('lease lost after create');
  expect(events).toEqual(['create']);
});

function cohortDocker(events: string[]): Docker['Service'] {
  const base = service(events);
  const labels = new Map<string, Record<string, string>>();
  return { ...base, volume: { ...base.volume,
    create: options => Effect.sync(() => {
      const name = options.name ?? 'unexpected';
      events.push(`create:${options.context}:${name}`);
      labels.set(JSON.stringify([options.context, name]), { ...options.label });
      return { stdout: name, stderr: '', exitCode: ExitCode(0) };
    }),
    inspect: (name, context) => Effect.sync(() => {
      events.push(`inspect:${context}:${name}`);
      return { Name: name, CreatedAt: '2026-01-01T00:00:00Z', Driver: 'local', Scope: 'local',
        Mountpoint: `/inert/${name}`, Options: {}, Labels: labels.get(JSON.stringify([context, name])) ?? {} };
    }),
  } };
}

it('guards every admitted sibling volume and qualifies identical names by explicit context', async () => {
  const events: string[] = [];
  const claims = [{ name: 'data', context: 'left', token: 'a'.repeat(64) },
    { name: 'data', context: 'right', token: 'b'.repeat(64) }];
  const guarded = fencedApplicationLocalPostgresDockerService(cohortDocker(events), async () => {}, claims);
  await Effect.runPromise(guarded.volume.create({ name: 'data', context: 'left' }));
  await Effect.runPromise(guarded.volume.create({ name: 'data', context: 'right' }));
  expect(events).toEqual(['create:left:data', 'inspect:left:data', 'create:right:data', 'inspect:right:data']);
  await expect(Effect.runPromise(guarded.volume.create({ name: 'data', context: 'foreign' })))
    .rejects.toThrow('LOCAL_POSTGRES_VOLUME_CLAIM_INVALID');
  expect(events).toHaveLength(4);
});

it('captures volume claims and deferred create coordinates without retargeting caller-owned objects', async () => {
  const events: string[] = [];
  const claim = { name: 'data', context: 'left', token: 'a'.repeat(64) };
  const claims = [claim];
  const guarded = fencedApplicationLocalPostgresDockerService(cohortDocker(events), async () => {}, claims);
  claim.name = 'foreign'; claim.context = 'right'; claim.token = 'b'.repeat(64); claims.length = 0;
  const options = { name: 'data', context: 'left', label: { purpose: 'fixture' } };
  const effect = guarded.volume.create(options);
  options.name = 'foreign'; options.context = 'right'; options.label.purpose = 'replacement';
  const result = await Effect.runPromise(effect);
  expect(result.stdout).toBe('data');
  expect(events).toEqual(['create:left:data', 'inspect:left:data']);
});

it('refuses empty, unqualified and conflicting cohort claims before any Docker call', () => {
  const events: string[] = [], docker = cohortDocker(events);
  expect(() => fencedApplicationLocalPostgresDockerService(docker, async () => {}, []))
    .toThrow('LOCAL_POSTGRES_VOLUME_CLAIM_INVALID');
  expect(() => fencedApplicationLocalPostgresDockerService(docker, async () => {}, [{ name: 'data', token: 'a'.repeat(64) }]))
    .toThrow('LOCAL_POSTGRES_VOLUME_CLAIM_INVALID');
  expect(() => fencedApplicationLocalPostgresDockerService(docker, async () => {}, [
    { name: 'data', context: 'left', token: 'a'.repeat(64) }, { name: 'data', context: 'left', token: 'b'.repeat(64) },
  ])).toThrow('LOCAL_POSTGRES_VOLUME_CLAIM_INVALID');
  expect(events).toEqual([]);
});

it('injects and verifies network ownership and permits only the Alchemy implicit-bridge detach', async () => {
  const events: string[] = [], networkToken = 'e'.repeat(64), containerToken = 'f'.repeat(64);
  let labels: Record<string, string> = {};
  let containerLabels = { 'alchemy::archimancy-container-claim': containerToken };
  const docker = { network: {
    create: (options: { label?: Record<string, string> }) => Effect.sync(() => {
      labels = options.label ?? {}; events.push('network.create'); return { stdout: 'owned-network' };
    }),
    inspect: (name: string) => Effect.succeed({ Name: name, Driver: 'bridge', Scope: 'local', Labels: name === 'bridge' ? {} : labels }),
    connect: () => Effect.sync(() => { events.push('network.connect'); }),
    disconnect: () => Effect.sync(() => { events.push('network.disconnect'); }),
    remove: () => Effect.sync(() => { events.push('network.remove'); }),
  }, container: { inspect: () => Effect.succeed({ Name: '/owned-engine', Config: { Labels: containerLabels } }) } } as unknown as Docker['Service'];
  const fenced = fencedApplicationLocalPostgresDockerService(docker, async () => {}, undefined,
    [{ name: 'owned-engine', context: 'selected-daemon', token: containerToken }],
    [{ name: 'owned-network', context: 'selected-daemon', token: networkToken }]);
  await Effect.runPromise(fenced.network.create({ name: 'owned-network', context: 'selected-daemon', driver: 'bridge' }));
  expect(labels['alchemy::archimancy-network-claim']).toBe(networkToken);
  await Effect.runPromise(fenced.network.connect({ network: 'owned-network', container: 'engine', context: 'selected-daemon' }));
  await Effect.runPromise(fenced.network.disconnect({ network: 'bridge', container: 'engine', context: 'selected-daemon' }));
  expect(events).toEqual(['network.create', 'network.connect', 'network.disconnect']);
  for (const effect of [fenced.network.connect({ network: 'bridge', container: 'engine', context: 'selected-daemon' }),
    fenced.network.remove('bridge', 'selected-daemon'),
    fenced.network.disconnect({ network: 'foreign', container: 'engine', context: 'selected-daemon' })]) {
    await expect(Effect.runPromise(effect)).rejects.toThrow('LOCAL_NATIVE_FOREIGN_NETWORK_CLAIM');
  }
  containerLabels = { 'alchemy::archimancy-container-claim': '0'.repeat(64) };
  await expect(Effect.runPromise(fenced.network.disconnect({ network: 'bridge', container: 'engine', context: 'selected-daemon' })))
    .rejects.toThrow('LOCAL_NATIVE_FOREIGN_CONTAINER_CLAIM');
  expect(events).toEqual(['network.create', 'network.connect', 'network.disconnect']);
});

it('does not treat a successful idempotent network create with foreign labels as ownership', async () => {
  const effects: string[] = [];
  const docker = { network: {
    create: () => Effect.sync(() => { effects.push('create'); return { stdout: 'occupied' }; }),
    inspect: () => Effect.succeed({ Name: 'owned-network', Labels: { foreign: 'writer' } }),
  } } as unknown as Docker['Service'];
  const fenced = fencedApplicationLocalPostgresDockerService(docker, async () => {}, undefined, [],
    [{ name: 'owned-network', context: 'selected-daemon', token: 'e'.repeat(64) }]);
  await expect(Effect.runPromise(fenced.network.create({ name: 'owned-network', context: 'selected-daemon', driver: 'bridge' })))
    .rejects.toThrow('LOCAL_NATIVE_FOREIGN_NETWORK_CLAIM');
  expect(effects).toEqual(['create']);
});

const dataActivations = ['volume.create', 'container.create', 'container.start'] as const;
type DataActivation = typeof dataActivations[number];

/** Reuses the existing cohort fake, including actual injected claim readback. */
function mountedDataDockerFixture() {
  const events: string[] = [], mutations: string[] = [], mountChecks: string[] = [];
  const volumeClaim = { name: 'owned-bounded-data', context: 'selected-daemon', token: 'a'.repeat(64), deletion: 'delete' as const };
  const containerClaim = { name: 'owned-bounded-container', context: 'selected-daemon', token: 'b'.repeat(64) };
  const base = cohortDocker(events);
  let mounted = true, current = true;
  let dropMountAfter: DataActivation | undefined;
  let loseEpochInMountCheck = false;
  let containerLabels: Record<string, string> = { 'alchemy::archimancy-container-claim': containerClaim.token };
  const mutation = (name: string) => {
    events.push(name); mutations.push(name);
    if (name === dropMountAfter) mounted = false;
  };
  const docker = { ...base,
    volume: { ...base.volume,
      create: (options: Parameters<Docker['Service']['volume']['create']>[0]) => Effect.sync(() => mutation('volume.create'))
        .pipe(Effect.andThen(base.volume.create(options))),
      remove: () => Effect.sync(() => { mutation('volume.remove'); return { stdout: '', stderr: '', exitCode: ExitCode(0) }; }),
    },
    container: {
      create: (options: Parameters<Docker['Service']['container']['create']>[0]) => Effect.sync(() => {
        containerLabels = { ...options.label }; mutation('container.create');
        return { stdout: 'c'.repeat(64), stderr: '', exitCode: ExitCode(0) };
      }),
      inspect: () => Effect.sync(() => {
        events.push('container.inspect'); return { Name: `/${containerClaim.name}`, Config: { Labels: containerLabels } };
      }),
      start: () => Effect.sync(() => { mutation('container.start'); return { stdout: '', stderr: '', exitCode: ExitCode(0) }; }),
      stop: () => Effect.sync(() => { mutation('container.stop'); return { stdout: '', stderr: '', exitCode: ExitCode(0) }; }),
      remove: () => Effect.sync(() => { mutation('container.remove'); return { stdout: '', stderr: '', exitCode: ExitCode(0) }; }),
    },
  } as unknown as Docker['Service'];
  const assertCurrent = async () => {
    events.push('epoch');
    if (!current) throw new Error('inert-epoch-lost-during-mount-readback');
  };
  const assertDataMounted = async (claim: { readonly name: string; readonly context?: string }) => {
    if (claim.context !== 'selected-daemon' || ![volumeClaim.name, containerClaim.name].includes(claim.name))
      throw new Error('inert-wrong-data-claim');
    events.push(`mounted:${claim.name}`); mountChecks.push(claim.name);
    if (!mounted) throw new Error(`inert-selected-backing-unmounted:${claim.name}`);
    if (loseEpochInMountCheck) current = false;
  };
  const fenced = fencedApplicationLocalPostgresDockerService(docker, assertCurrent, [volumeClaim], [containerClaim], [], assertDataMounted);
  const activate = (which: DataActivation, guarded = fenced) => {
    if (which === 'volume.create') return guarded.volume.create({ name: volumeClaim.name, context: volumeClaim.context });
    if (which === 'container.start') return guarded.container.start(containerClaim.name, containerClaim.context);
    return guarded.container.create({ name: containerClaim.name, context: containerClaim.context, image: 'inert-image',
      volume: undefined, env: undefined, restart: 'no', rm: false, command: undefined, p: undefined,
      label: {}, 'stop-timeout': undefined,
      'health-cmd': undefined, 'health-interval': undefined, 'health-timeout': undefined,
      'health-retries': undefined, 'health-start-period': undefined, 'health-start-interval': undefined });
  };
  return { docker, fenced, activate, events, mutations, mountChecks, volumeClaim, containerClaim, assertCurrent, assertDataMounted,
    detach: () => { mounted = false; },
    loseDuringMountReadback: () => { loseEpochInMountCheck = true; },
    detachAfter: (which: DataActivation) => { dropMountAfter = which; } };
}

it.each(dataActivations)('blocks owned %s before mutation when bounded backing is detached', async which => {
  const fixture = mountedDataDockerFixture(); fixture.detach();
  await expect(Effect.runPromise(fixture.activate(which))).rejects.toThrow('inert-selected-backing-unmounted');
  expect(fixture.mutations).toEqual([]);
  expect(fixture.mountChecks).toEqual([which === 'volume.create' ? fixture.volumeClaim.name : fixture.containerClaim.name]);
});

it.each(dataActivations)('preserves post-effect backing loss for %s instead of issuing success', async which => {
  const fixture = mountedDataDockerFixture(); fixture.detachAfter(which);
  let successes = 0;
  const result = Effect.runPromise(fixture.activate(which)).then(value => { successes += 1; return value; });
  await expect(result).rejects.toThrow('inert-selected-backing-unmounted');
  expect(successes).toBe(0);
  expect(fixture.mutations).toEqual([which]);
  expect(fixture.mountChecks).toEqual([which === 'volume.create' ? fixture.volumeClaim.name : fixture.containerClaim.name,
    which === 'volume.create' ? fixture.volumeClaim.name : fixture.containerClaim.name]);
});

it.each(dataActivations)('rechecks epoch after mount readback before owned %s', async which => {
  const fixture = mountedDataDockerFixture(); fixture.loseDuringMountReadback();
  await expect(Effect.runPromise(fixture.activate(which))).rejects.toThrow('inert-epoch-lost-during-mount-readback');
  expect(fixture.mutations).toEqual([]);
});

it('permits owned stop and removal after detach while preserving the existing ownership/epoch fence', async () => {
  const fixture = mountedDataDockerFixture();
  // Establish one real fake-provider volume output and its custody label first.
  await Effect.runPromise(fixture.activate('volume.create'));
  fixture.events.length = 0; fixture.mutations.length = 0; fixture.mountChecks.length = 0;
  fixture.detach();
  await Effect.runPromise(fixture.fenced.container.stop(fixture.containerClaim.name, fixture.containerClaim.context));
  await Effect.runPromise(fixture.fenced.container.remove(fixture.containerClaim.name, true, fixture.containerClaim.context));
  await Effect.runPromise(fixture.fenced.volume.remove(fixture.volumeClaim.name, fixture.volumeClaim.context));
  expect(fixture.mutations).toEqual(['container.stop', 'container.remove', 'volume.remove']);
  expect(fixture.mountChecks).toEqual([]);
  expect(fixture.events).toContain('epoch');
});

it('forwards the mount activation guard below the actual Alchemy provider collection', async () => {
  const fixture = mountedDataDockerFixture(); fixture.detach();
  const layer = applicationLocalPostgresFencedProvidersFromDocker(fixture.assertCurrent,
    Layer.succeed(Docker, fixture.docker), [fixture.volumeClaim], [fixture.containerClaim], [], fixture.assertDataMounted);
  await expect(Effect.runPromise(Effect.gen(function* () {
    yield* Providers;
    const guarded = yield* Docker;
    return yield* guarded.volume.create({ name: fixture.volumeClaim.name, context: fixture.volumeClaim.context });
  }).pipe(
    Effect.provide(layer), Effect.provideService(Stack, {} as Stack['Service']), Effect.provideService(Stage, 'resources'),
  ))).rejects.toThrow('inert-selected-backing-unmounted');
  expect(fixture.mutations).toEqual([]);
  expect(fixture.mountChecks).toEqual([fixture.volumeClaim.name]);
});

it('checks the exact created container identity and pins mutations to its full ID', async () => {
  const originalId = 'a'.repeat(64), foreignId = 'f'.repeat(64), token = 'c'.repeat(64);
  const calls: string[] = []; let currentId = originalId;
  // typecast: Only inspect/stop/remove are exercised on this inert service; the production proxy preserves the full interface.
  const service = { container: {
    inspect: () => Effect.sync(() => ({ Id: currentId, Name: '/owned', Config: { Labels: { 'alchemy::archimancy-container-claim': token } } })),
    stop: (id: string) => Effect.sync(() => { calls.push(`stop:${id}`); currentId = foreignId; }),
    remove: (id: string) => Effect.sync(() => { calls.push(`remove:${id}`); }),
  } } as unknown as Docker['Service'];
  const fenced = fencedApplicationLocalPostgresDockerService(service, async () => {}, undefined,
    [{ name: 'owned', context: 'selected', token }], [], undefined, async (_claim, actual) => {
      if (actual.Id !== originalId) throw new Error('original created ID changed');
    });
  await Effect.runPromise(fenced.container.stop('owned', 'selected'));
  expect(calls).toEqual([`stop:${originalId}`]);
  await expect(Effect.runPromise(fenced.container.remove('owned', true, 'selected'))).rejects.toThrow('original created ID changed');
  expect(calls).toEqual([`stop:${originalId}`]);
});


it.each(dataActivations)('an expired execution attempt cannot activate owned %s', async which => {
  const f = mountedDataDockerFixture();
  const fenced = fencedApplicationLocalPostgresDockerService(f.docker, f.assertCurrent, [f.volumeClaim], [f.containerClaim], [],
    f.assertDataMounted, undefined, undefined, undefined, async () => { throw Error('NEUTRAL_ATTEMPT_EXPIRED'); });
  await expect(Effect.runPromise(f.activate(which, fenced))).rejects.toThrow('NEUTRAL_ATTEMPT_EXPIRED');
  expect(f.mutations).toEqual([]);
});
it('expired execution still permits exact owned retirement but never bypasses the original lease', async () => {
  const f = mountedDataDockerFixture(); await Effect.runPromise(f.activate('volume.create'));
  const fenced = fencedApplicationLocalPostgresDockerService(f.docker, f.assertCurrent, [f.volumeClaim], [f.containerClaim], [],
    f.assertDataMounted, undefined, undefined, undefined, async () => { throw Error('NEUTRAL_ATTEMPT_EXPIRED'); });
  f.mutations.length = 0; f.detach();
  await Effect.runPromise(fenced.container.stop(f.containerClaim.name, f.containerClaim.context));
  await Effect.runPromise(fenced.container.remove(f.containerClaim.name, true, f.containerClaim.context));
  await Effect.runPromise(fenced.volume.remove(f.volumeClaim.name, f.volumeClaim.context));
  expect(f.mutations).toEqual(['container.stop', 'container.remove', 'volume.remove']);
  const lost = fencedApplicationLocalPostgresDockerService(f.docker, async () => { throw Error('NEUTRAL_LEASE_LOST'); },
    [f.volumeClaim], [f.containerClaim], [], undefined, undefined, undefined, undefined, async () => {});
  await expect(Effect.runPromise(lost.container.stop(f.containerClaim.name, f.containerClaim.context))).rejects.toThrow('NEUTRAL_LEASE_LOST');
  expect(f.mutations).toHaveLength(3);
});
it('rechecks attempt expiry after a mount await before creating an owned volume', async () => {
  const f = mountedDataDockerFixture(); let expired = false;
  const fenced = fencedApplicationLocalPostgresDockerService(f.docker, f.assertCurrent, [f.volumeClaim], [f.containerClaim], [],
    async claim => { await f.assertDataMounted(claim); expired = true; }, undefined, undefined, undefined,
    async () => { if (expired) throw Error('NEUTRAL_ATTEMPT_EXPIRED'); });
  await expect(Effect.runPromise(f.activate('volume.create', fenced))).rejects.toThrow('NEUTRAL_ATTEMPT_EXPIRED');
  expect(f.mutations).toEqual([]);
});
it('retains a created full ID before refusing a late completion as successful execution', async () => {
  const id = 'a'.repeat(64), token = 'b'.repeat(64); let expired = false, captured: string | undefined;
  const docker = { container: {
    create: () => Effect.sync(() => { expired = true; return { stdout: id }; }),
    inspect: () => Effect.succeed({ Id: id, Name: '/owned', Config: { Labels: { 'alchemy::archimancy-container-claim': token } } }),
  } } as unknown as Docker['Service'];
  const fenced = fencedApplicationLocalPostgresDockerService(docker, async () => {}, undefined,
    [{ name: 'owned', context: 'selected', token }], [], undefined, undefined,
    async (_claim, actual) => { captured = actual.Id; }, undefined, async () => { if (expired) throw Error('NEUTRAL_ATTEMPT_EXPIRED'); });
  await expect(Effect.runPromise(fenced.container.create({ name: 'owned', context: 'selected' } as Parameters<Docker['Service']['container']['create']>[0])))
    .rejects.toThrow('NEUTRAL_ATTEMPT_EXPIRED');
  expect(captured).toBe(id);
});


it.each([['volume', 'create'], ['container', 'create'], ['container', 'start'], ['network', 'connect'], ['image', 'pull'], ['root', 'run']])
('refuses new generic Docker %s.%s effects after attempt cancellation', async (group, method) => {
  const effects: string[] = [];
  const fenced = fencedApplicationLocalPostgresDockerService(service(effects), async () => {}, undefined, [], [], undefined, undefined, undefined, undefined,
    async () => { throw Error('NEUTRAL_ATTEMPT_EXPIRED'); });
  await expect(Effect.runPromise(operation(fenced, group, method))).rejects.toThrow('NEUTRAL_ATTEMPT_EXPIRED'); expect(effects).toEqual([]);
});
