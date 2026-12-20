// typecast-file-boundary: An inert Docker service verifies ownership/fences without daemon effects.
import { Docker } from 'alchemy/Docker/Docker';
import * as Effect from 'effect/Effect';
import { expect, it } from 'vitest';
import { fencedApplicationLocalPostgresDockerService, type ApplicationLocalContainerClaim } from '../src/local-postgres-fenced-docker.js';
import { applicationLocalPostgresContainerClaim, applicationLocalPostgresVolumeClaim } from '../src/local-postgres-fenced-execution.js';
import type { ApplicationLocalPostgresResourceInput } from '../src/local-postgres-resources.js';

const resource: ApplicationLocalPostgresResourceInput = { implementationId: 'inert-primary', context: 'inert-daemon',
  containerName: 'inert-primary-container', volumeName: 'inert-primary-data', port: 24339,
  image: `postgres@sha256:${'a'.repeat(64)}`, credentialFile: '/private/inert/postgres-password', maxConnections: 64 };
const nonce = 'b'.repeat(64);
function fixture(claims: readonly ApplicationLocalContainerClaim[]) {
  const events: string[] = [];
  const labels = new Map<string, Record<string, string>>(claims.map(claim => [claim.name, { 'alchemy::archimancy-container-claim': claim.token }]));
  let builtin = true;
  const service = { container: {
    create: (options: { name: string; label?: Record<string, string> }) => Effect.sync(() => {
      labels.set(options.name, options.label ?? {}); events.push('container.create'); return { stdout: options.name };
    }),
    inspect: (name: string) => Effect.sync(() => { events.push(`container.inspect:${name}`);
      return { Name: `/${name}`, Config: { Labels: labels.get(name) ?? {} } }; }),
    start: () => Effect.sync(() => { events.push('container.start'); }),
  }, network: {
    inspect: (name: string) => Effect.sync(() => { events.push(`network.inspect:${name}`); return {
      Name: name, Driver: 'bridge', Scope: 'local', Labels: {},
      Options: { 'com.docker.network.bridge.default_bridge': builtin ? 'true' : 'false' },
    }; }),
    connect: () => Effect.sync(() => { events.push('network.connect'); }),
    disconnect: () => Effect.sync(() => { events.push('network.disconnect'); }),
    create: () => Effect.sync(() => { events.push('network.create'); }),
    remove: () => Effect.sync(() => { events.push('network.remove'); }),
  } } as unknown as Docker['Service'];
  return { events, labels, service, setBuiltin(value: boolean) { builtin = value; } };
}

it('derives a private native PG container sibling claim only after selected bridge props validation', () => {
  const container = applicationLocalPostgresContainerClaim(resource, nonce);
  const volume = applicationLocalPostgresVolumeClaim(resource, nonce);
  expect(container).toMatchObject({ name: resource.containerName, context: resource.context, defaultBridge: true });
  expect(container.token).toMatch(/^[a-f0-9]{64}$/u); expect(container.token).not.toBe(volume.token);
  expect(applicationLocalPostgresContainerClaim(resource, nonce)).toEqual(container);
  expect(applicationLocalPostgresContainerClaim({ ...resource, containerName: 'inert-secondary-container' }, nonce).token).not.toBe(container.token);
  expect(Object.isFrozen(container)).toBe(true);
  expect(() => applicationLocalPostgresContainerClaim(resource, 'foreign')).toThrow('CONTAINER_CLAIM_INVALID');
});

it('labels the exact fresh PG and permits its selected bridge connection without any Hatchet network claims', async () => {
  const claim = applicationLocalPostgresContainerClaim(resource, nonce), fake = fixture([claim]);
  const fenced = fencedApplicationLocalPostgresDockerService(fake.service, async () => {}, undefined, [claim]);
  await Effect.runPromise(fenced.container.create({ name: claim.name, context: claim.context, image: resource.image,
    volume: undefined, env: undefined, restart: 'no', rm: false, command: undefined, p: undefined, label: {},
    'stop-timeout': undefined, 'health-cmd': undefined, 'health-interval': undefined, 'health-timeout': undefined,
    'health-retries': undefined, 'health-start-period': undefined, 'health-start-interval': undefined }));
  expect(fake.labels.get(claim.name)?.['alchemy::archimancy-container-claim']).toBe(claim.token);
  await Effect.runPromise(fenced.network.connect({ network: 'bridge', container: claim.name, context: claim.context }));
  expect(fake.events.filter(event => event === 'network.connect')).toHaveLength(1);
  // Causal revert of PG declaration metadata reproduces the actual010 refusal.
  const old = fencedApplicationLocalPostgresDockerService(fake.service, async () => {}, undefined,
    [{ name: claim.name, context: claim.context, token: claim.token }]);
  await expect(Effect.runPromise(old.network.connect({ network: 'bridge', container: claim.name, context: claim.context })))
    .rejects.toThrow('LOCAL_NATIVE_FOREIGN_NETWORK_CLAIM');
});

it('permits validated PG/NATS/S3 bridge declarations but refuses Hatchet bridge connect and keeps owned detach', async () => {
  const pg = applicationLocalPostgresContainerClaim(resource, nonce);
  const nats = { name: 'inert-nats', context: resource.context, token: 'c'.repeat(64), defaultBridge: true as const };
  const s3 = { name: 'inert-s3', context: resource.context, token: 'd'.repeat(64), defaultBridge: true as const };
  const hatchet = { name: 'inert-hatchet', context: resource.context, token: 'e'.repeat(64) };
  const fake = fixture([pg, nats, s3, hatchet]);
  const fenced = fencedApplicationLocalPostgresDockerService(fake.service, async () => {}, undefined, [pg, nats, s3, hatchet],
    [{ name: 'inert-hatchet-network', context: resource.context, token: 'f'.repeat(64) }]);
  for (const claim of [pg, nats, s3]) await Effect.runPromise(fenced.network.connect({ network: 'bridge', container: claim.name, context: claim.context }));
  await expect(Effect.runPromise(fenced.network.connect({ network: 'bridge', container: hatchet.name, context: hatchet.context })))
    .rejects.toThrow('FOREIGN_NETWORK_CLAIM');
  await Effect.runPromise(fenced.network.disconnect({ network: 'bridge', container: hatchet.name, context: hatchet.context }));
  expect(fake.events.filter(event => event === 'network.connect')).toHaveLength(3);
  expect(fake.events.filter(event => event === 'network.disconnect')).toHaveLength(1);
});

it('refuses forged bridge, foreign container label, unknown membership, extra alias and shared bridge lifecycle', async () => {
  const claim = applicationLocalPostgresContainerClaim(resource, nonce), fake = fixture([claim]);
  const fenced = fencedApplicationLocalPostgresDockerService(fake.service, async () => {}, undefined, [claim]);
  fake.setBuiltin(false);
  await expect(Effect.runPromise(fenced.network.connect({ network: 'bridge', container: claim.name, context: claim.context }))).rejects.toThrow('FOREIGN_NETWORK_CLAIM');
  fake.setBuiltin(true); fake.labels.set(claim.name, { 'alchemy::archimancy-container-claim': '0'.repeat(64) });
  await expect(Effect.runPromise(fenced.network.connect({ network: 'bridge', container: claim.name, context: claim.context }))).rejects.toThrow('FOREIGN_CONTAINER_CLAIM');
  fake.labels.set(claim.name, { 'alchemy::archimancy-container-claim': claim.token });
  await expect(Effect.runPromise(fenced.network.connect({ network: 'bridge', container: 'foreign', context: claim.context }))).rejects.toThrow('FOREIGN_CONTAINER_CLAIM');
  await expect(Effect.runPromise(fenced.network.connect({ network: 'foreign', container: claim.name, context: claim.context }))).rejects.toThrow('FOREIGN_NETWORK_CLAIM');
  await expect(Effect.runPromise(fenced.network.connect({ network: 'bridge', container: claim.name, context: claim.context, alias: ['foreign'] }))).rejects.toThrow('FOREIGN_NETWORK_CLAIM');
  await expect(Effect.runPromise(fenced.network.remove('bridge', claim.context))).rejects.toThrow('FOREIGN_NETWORK_CLAIM');
  await expect(Effect.runPromise(fenced.network.create({ name: 'bridge', context: claim.context, driver: 'bridge' }))).rejects.toThrow('NETWORK_CLAIM_INVALID');
  expect(fake.events.some(event => ['network.connect', 'network.create', 'network.remove'].includes(event))).toBe(false);
});

it('captures default bridge declaration and halts mutations when the borrowed fence is lost', async () => {
  const claim = applicationLocalPostgresContainerClaim(resource, nonce);
  const mutable: { name: string; context: string; token: string; defaultBridge?: true } = { name: claim.name, context: claim.context, token: claim.token };
  const fake = fixture([claim]);
  const closed = fencedApplicationLocalPostgresDockerService(fake.service, async () => {}, undefined, [mutable]);
  mutable.defaultBridge = true;
  await expect(Effect.runPromise(closed.network.connect({ network: 'bridge', container: claim.name, context: claim.context }))).rejects.toThrow('FOREIGN_NETWORK_CLAIM');
  fake.events.length = 0;
  const lost = new Error('inert-epoch-lost');
  const fenced = fencedApplicationLocalPostgresDockerService(fake.service, async () => {
    if (fake.events.includes(`container.inspect:${claim.name}`)) throw lost;
  }, undefined, [claim]);
  await expect(Effect.runPromise(fenced.network.connect({ network: 'bridge', container: claim.name, context: claim.context }))).rejects.toThrow('inert-epoch-lost');
  expect(fake.events).not.toContain('network.connect');
});
