// typecast-file-boundary: Controlled Docker inspect JSON vectors are mutated to probe exact physical admission.
import { expect, it } from 'vitest';
import { type ApplicationLocalPostgresDockerCommand, type ApplicationLocalPostgresRetainedIdentity,
  observeApplicationLocalPostgresDockerAuthorities, observeApplicationLocalPostgresDockerReconciliationAuthorities } from '../src/local-postgres-docker-authority.js';
import type { ApplicationLocalPostgresResourceInput } from '../src/local-postgres-resources.js';
import { localPostgresInspectMounts } from './fixtures/local-postgres-inspect-mounts.js';

const id = 'a'.repeat(64);
const image = `postgres@sha256:${'b'.repeat(64)}`;
const primary: ApplicationLocalPostgresResourceInput = {
  implementationId: 'database.primary', context: 'primary', containerName: 'owned-primary',
  volumeName: 'owned-primary-data', image, port: 23111, credentialFile: '/private/owned/primary/admin',
};
const rights: ApplicationLocalPostgresResourceInput = {
  ...primary, implementationId: 'database.rights', context: 'rights', containerName: 'owned-rights',
  volumeName: 'owned-rights-data', port: 23112, credentialFile: '/private/owned/rights/admin',
};

function fixture(options: {
  readonly daemonIds?: Readonly<Record<string, string>>;
  readonly containers?: readonly string[];
  readonly volumes?: readonly string[];
  readonly published?: readonly string[];
  readonly inspected?: unknown;
  readonly failure?: string;
} = {}) {
  const calls: string[] = [];
  const command: ApplicationLocalPostgresDockerCommand = async (context, args) => {
    const key = `${context}:${args.join(' ')}`;
    calls.push(key);
    if (options.failure && key.includes(options.failure)) throw new Error('unsafe Docker detail');
    if (args[0] === 'info') return options.daemonIds?.[context] ?? 'one-daemon';
    if (args[0] === 'container' && args[1] === 'inspect') return JSON.stringify(options.inspected);
    if (args[0] === 'volume') return (options.volumes ?? []).join('\n');
    if (args.includes('--filter')) return (options.published ?? []).join('\n');
    if (args[0] === 'container') return (options.containers ?? []).join('\n');
    throw new Error('Unexpected Docker operation');
  };
  return { command, calls };
}

function retained(resource: ApplicationLocalPostgresResourceInput): ApplicationLocalPostgresRetainedIdentity {
  return { implementationId: resource.implementationId, daemonId: 'one-daemon', containerId: id,
    containerName: resource.containerName, volumeName: resource.volumeName, port: resource.port };
}

function inspected(resource: ApplicationLocalPostgresResourceInput): unknown {
  return { Id: id, Name: `/${resource.containerName}`, Config: { Image: image },
    HostConfig: { NetworkMode: 'bridge', PortBindings: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: String(resource.port) }] } },
    NetworkSettings: { Networks: { bridge: {} }, Ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: String(resource.port) }] } },
    Mounts: localPostgresInspectMounts(resource) };
}

function inspectWith(resource: ApplicationLocalPostgresResourceInput, change: Record<string, unknown>): unknown {
  return { ...inspected(resource) as object, ...change };
}

it('distinguishes an exact owned stopped identity from ready or foreign identity without weakening retained readiness', async () => {
  const stopped = inspectWith(primary, { State: { Status: 'exited', Running: false },
    NetworkSettings: { Networks: { bridge: {} }, Ports: { '5432/tcp': null } } });
  const options = { containers: [primary.containerName], volumes: [primary.volumeName], inspected: stopped };
  await expect(observeApplicationLocalPostgresDockerAuthorities([primary], [retained(primary)], fixture(options).command))
    .rejects.toThrow('RETAINED_IDENTITY_AMBIGUOUS');
  const observed = await observeApplicationLocalPostgresDockerReconciliationAuthorities([primary], [retained(primary)], fixture(options).command);
  expect(observed[0]).toMatchObject({ existingContainerId: id, stopped: true });
  await expect(observeApplicationLocalPostgresDockerReconciliationAuthorities([primary], [retained(primary)],
    fixture({ ...options, inspected: inspectWith(primary, { Id: 'f'.repeat(64), State: { Status: 'exited', Running: false } }) }).command))
    .rejects.toThrow('RETAINED_IDENTITY_AMBIGUOUS');
  await expect(observeApplicationLocalPostgresDockerReconciliationAuthorities([primary], [retained(primary)],
    fixture({ ...options, inspected: inspectWith(primary, { State: { Status: 'exited', Running: false },
      HostConfig: { NetworkMode: 'bridge', PortBindings: { '5432/tcp': [{ HostIp: '0.0.0.0', HostPort: String(primary.port) }] } } }) }).command))
    .rejects.toThrow('RETAINED_IDENTITY_AMBIGUOUS');
});

it('observes two independently named PostgreSQL resources on one daemon despite context aliases', async () => {
  const { command, calls } = fixture();
  const result = await observeApplicationLocalPostgresDockerAuthorities([primary, rights], [], command);
  expect(result.map(({ daemonId, implementationId, port }) => [daemonId, implementationId, port])).toEqual([
    ['one-daemon', 'database.primary', 23111], ['one-daemon', 'database.rights', 23112],
  ]);
  expect(calls.filter(call => call.includes(':info '))).toHaveLength(2);
  expect(calls.every(call => !call.includes('run') && !call.includes('create') && !call.includes('remove'))).toBe(true);
});

it('rejects missing context and inventory without disclosing Docker error content', async () => {
  // typecast: preserve literal negative-case pairs in the fixture table.
  for (const [failure, code] of [['info', 'DOCKER_CONTEXT_UNRESOLVED'], ['volume ls', 'DOCKER_INVENTORY_UNAVAILABLE']] as const) {
    const { command } = fixture({ failure });
    await expect(observeApplicationLocalPostgresDockerAuthorities([primary], [], command)).rejects.toThrow(`LOCAL_POSTGRES_${code}`);
  }
});

it('treats aliases of one daemon as a shared collision domain, but distinct daemons separately', async () => {
  const duplicate = { ...rights, containerName: primary.containerName };
  await expect(observeApplicationLocalPostgresDockerAuthorities([primary, duplicate], [], fixture().command)).rejects.toThrow('PHYSICAL_IDENTITY_COLLISION');
  expect(await observeApplicationLocalPostgresDockerAuthorities([primary, duplicate], [],
    fixture({ daemonIds: { primary: 'daemon-one', rights: 'daemon-two' } }).command)).toHaveLength(2);
  await expect(observeApplicationLocalPostgresDockerAuthorities([primary, { ...rights, port: primary.port }], [], fixture().command)).rejects.toThrow('PHYSICAL_IDENTITY_COLLISION');
});

it('refuses foreign names, volumes, occupied ports, and duplicate logical identities on fresh admission', async () => {
  for (const options of [{ containers: ['owned-primary'] }, { volumes: ['owned-primary-data'] }, { published: ['abc123'] }]) {
    await expect(observeApplicationLocalPostgresDockerAuthorities([primary], [], fixture(options).command)).rejects.toThrow(
      options.published ? 'LOCAL_POSTGRES_PORT_IN_USE' : 'LOCAL_POSTGRES_FOREIGN_RESOURCE_PRESENT',
    );
  }
  await expect(observeApplicationLocalPostgresDockerAuthorities([primary, primary], [], fixture().command)).rejects.toThrow('IMPLEMENTATION_IDENTITY_COLLISION');
});

it('names the foreign member and resource, and retries one transient listing failure on a busy daemon', async () => {
  await expect(observeApplicationLocalPostgresDockerAuthorities([primary], [], fixture({ containers: ['owned-primary'], volumes: ['owned-primary-data'] }).command))
    .rejects.toThrow('LOCAL_POSTGRES_FOREIGN_RESOURCE_PRESENT: member=database.primary; container=owned-primary; volume=owned-primary-data');
  // Many unrelated containers do not matter; one failed listing is retried once.
  const busy = fixture({ containers: Array.from({ length: 150 }, (_, index) => `orbstack-pod-${index}`) });
  let failures = 0;
  const flaky: ApplicationLocalPostgresDockerCommand = async (context, args) => {
    if (args[0] === 'volume' && failures++ === 0) throw new Error('transient daemon error');
    return busy.command(context, args);
  };
  await expect(observeApplicationLocalPostgresDockerAuthorities([primary], [], flaky)).resolves.toHaveLength(1);
  const failing: ApplicationLocalPostgresDockerCommand = async (context, args) => {
    if (args[0] === 'volume') throw new Error('daemon unavailable');
    return busy.command(context, args);
  };
  await expect(observeApplicationLocalPostgresDockerAuthorities([primary], [], failing)).rejects.toThrow('LOCAL_POSTGRES_DOCKER_INVENTORY_UNAVAILABLE');
});

it('admits only exact retained daemon, container, volume, digest and loopback port observations', async () => {
  const options = { containers: [primary.containerName], volumes: [primary.volumeName], published: [id.slice(0, 12)], inspected: inspected(primary) };
  const result = await observeApplicationLocalPostgresDockerAuthorities([primary], [retained(primary)], fixture(options).command);
  expect(result[0]?.existingContainerId).toBe(id);
  await expect(observeApplicationLocalPostgresDockerAuthorities([primary], [{ ...retained(primary), daemonId: 'other' }], fixture(options).command)).rejects.toThrow('RETAINED_IDENTITY_AMBIGUOUS');
  // typecast: the fixture constructor returns a known Docker inspect object; replace its name adversarially.
  await expect(observeApplicationLocalPostgresDockerAuthorities([primary], [retained(primary)], fixture({ ...options, inspected: { ...inspected(primary) as object, Name: '/foreign' } }).command)).rejects.toThrow('RETAINED_IDENTITY_AMBIGUOUS');
  await expect(observeApplicationLocalPostgresDockerAuthorities([primary], [retained(primary)], fixture({ ...options,
    inspected: { ...inspected(primary) as object, NetworkSettings: { Networks: { foreign: {} } } },
  }).command)).rejects.toThrow('RETAINED_IDENTITY_AMBIGUOUS');
  await expect(observeApplicationLocalPostgresDockerAuthorities([primary], [retained(primary)], fixture({ ...options, published: ['foreign'] }).command)).rejects.toThrow('PORT_IN_USE');
  await expect(observeApplicationLocalPostgresDockerAuthorities([primary], [retained(primary)], fixture({ ...options, volumes: [] }).command)).rejects.toThrow('RETAINED_IDENTITY_MISSING');
});

it('rejects foreign configured or actually published ports, even alongside the exact loopback binding', async () => {
  const base = inspected(primary) as Record<string, unknown>;
  const binding = [{ HostIp: '127.0.0.1', HostPort: String(primary.port) }];
  const variants = [
    inspectWith(primary, { HostConfig: { NetworkMode: 'bridge', PortBindings: { '5432/tcp': binding, '8080/tcp': [{ HostIp: '0.0.0.0', HostPort: '18080' }] } } }),
    inspectWith(primary, { HostConfig: { NetworkMode: 'bridge', PortBindings: { '5432/tcp': [...binding, { HostIp: '0.0.0.0', HostPort: '18080' }] } } }),
    inspectWith(primary, { NetworkSettings: { Networks: { bridge: {} }, Ports: { '5432/tcp': binding, '8080/tcp': [{ HostIp: '0.0.0.0', HostPort: '18080' }] } } }),
    inspectWith(primary, { NetworkSettings: { Networks: { bridge: {} }, Ports: { '5432/tcp': [{ HostIp: '0.0.0.0', HostPort: String(primary.port) }] } } }),
    inspectWith(primary, { NetworkSettings: { Networks: { bridge: {} }, Ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: '18080' }] } } }),
    inspectWith(primary, { NetworkSettings: { Networks: { bridge: {} }, Ports: {} } }),
  ];
  expect(base).toBeDefined();
  const options = { containers: [primary.containerName], volumes: [primary.volumeName], published: [id.slice(0, 12)] };
  for (const candidate of variants) {
    await expect(observeApplicationLocalPostgresDockerAuthorities([primary], [retained(primary)], fixture({ ...options, inspected: candidate }).command)).rejects.toThrow('RETAINED_IDENTITY_AMBIGUOUS');
  }
});

it('accepts exactly the declared private bootstrap mounts and refuses added mounts', async () => {
  const resource = { ...primary, runtimeBootstrap: { credentialFile: '/private/owned/primary/runtime', scriptFile: '/private/owned/primary/bootstrap' } };
  const base = inspected(resource) as { Mounts: unknown[] };
  const mounts = [...base.Mounts];
  const options = { containers: [resource.containerName], volumes: [resource.volumeName], published: [id.slice(0, 12)] };
  const valid = inspectWith(resource, { Mounts: mounts });
  expect((await observeApplicationLocalPostgresDockerAuthorities([resource], [retained(resource)], fixture({ ...options, inspected: valid }).command))[0]?.existingContainerId).toBe(id);
  await expect(observeApplicationLocalPostgresDockerAuthorities([resource], [retained(resource)], fixture({ ...options,
    inspected: inspectWith(resource, { Mounts: [...mounts, { Type: 'volume', Name: 'foreign', Destination: '/foreign', RW: true }] }),
  }).command)).rejects.toThrow('RETAINED_IDENTITY_AMBIGUOUS');
});

it('rejects foreign mounts, extra networks, changed expected bind and retained aliases', async () => {
  const base = inspected(primary) as { Mounts: unknown[] };
  const variants = [
    inspectWith(primary, { Mounts: [...base.Mounts, { Type: 'bind', Source: '/foreign', Destination: '/foreign', RW: true }] }),
    inspectWith(primary, { Mounts: [{ Type: 'volume', Name: primary.volumeName, Destination: '/var/lib/postgresql/data', RW: true }] }),
    inspectWith(primary, { Mounts: [base.Mounts[0], { Type: 'bind', Source: '/foreign', Destination: (base.Mounts[1] as { Destination: string }).Destination, RW: false }] }),
    inspectWith(primary, { NetworkSettings: { Networks: { bridge: {}, foreign: {} }, Ports: { '5432/tcp': [{ HostIp: '127.0.0.1', HostPort: String(primary.port) }] } } }),
    inspectWith(primary, { Name: '/foreign-alias' }),
  ];
  const options = { containers: [primary.containerName], volumes: [primary.volumeName], published: [id.slice(0, 12)] };
  for (const candidate of variants) {
    await expect(observeApplicationLocalPostgresDockerAuthorities([primary], [retained(primary)], fixture({ ...options, inspected: candidate }).command)).rejects.toThrow('RETAINED_IDENTITY_AMBIGUOUS');
  }
});

it('fences an aborted diagnostic custody command before it can continue inventory or another member', async () => {
  const controller = new AbortController();
  let release: ((value: string) => void) | undefined;
  const commands: string[][] = [];
  const command: ApplicationLocalPostgresDockerCommand = async (_context, args) => {
    commands.push([...args]);
    return new Promise<string>(resolve => { release = resolve; });
  };
  const pending = observeApplicationLocalPostgresDockerReconciliationAuthorities([primary, rights], [], command, controller.signal);
  expect(commands).toEqual([['info', '--format', '{{.ID}}']]);
  controller.abort();
  release?.('one-daemon');
  await expect(pending).rejects.toThrow('DOCKER_CONTEXT_UNRESOLVED');
  expect(commands).toHaveLength(1);
  // A new frontier using the same cancelled diagnostic scope performs no CLI I/O.
  await expect(observeApplicationLocalPostgresDockerReconciliationAuthorities([primary], [], command, controller.signal))
    .rejects.toThrow('DOCKER_CONTEXT_UNRESOLVED');
  expect(commands).toHaveLength(1);
});
