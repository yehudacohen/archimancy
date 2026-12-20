import { expect, it } from 'vitest';
import { applicationLocalJetStreamResourcePlan } from '../../deployment-compiler/src/local-jetstream-contribution.js';
import { applicationLocalJetStreamResourceProps, applicationLocalJetStreamResourcesFromPlan } from '../src/local-jetstream-resources.js';

function fixture() {
  return applicationLocalJetStreamResourcePlan({ implementationId: 'inert-events',
    configurationDigest: `sha256:${'b'.repeat(64)}`, context: 'inert-daemon',
    image: `nats@sha256:${'a'.repeat(64)}`, containerName: 'inert-nats', volumeName: 'inert-nats-data', port: 24222,
  }, { stream: 'EVENTS', subjectPrefix: 'app.events', streamRetentionPolicy: 'retain' });
}

it('uses upstream Alchemy Docker props, retained data and loopback-only NATS publication', () => {
  const contribution = fixture();
  expect(applicationLocalJetStreamResourceProps(contribution)).toMatchObject({
    volume: { context: 'inert-daemon', name: 'inert-nats-data', driver: 'local' },
    container: { image: `nats@sha256:${'a'.repeat(64)}`, command: ['-js', '-sd', '/data'],
      ports: [{ external: '127.0.0.1:24222', internal: 4222, protocol: 'tcp' }], networks: [{ name: 'bridge' }],
      start: true, restart: 'no' },
    endpoint: 'nats://127.0.0.1:24222', stream: 'EVENTS', subjectPrefix: 'app.events',
  });
  // Construct the declaration only; no Alchemy root/provider or Docker call.
  expect(applicationLocalJetStreamResourcesFromPlan(contribution)).toBeDefined();
});

it('rejects missing physical claims and altered dependency wiring before declaration', () => {
  const contribution = fixture();
  expect(() => applicationLocalJetStreamResourcesFromPlan({ ...contribution, physicalClaims: [] })).toThrow('NATIVE_IDENTITY_INVALID');
  expect(() => applicationLocalJetStreamResourcesFromPlan({ ...contribution, edges: [] })).toThrow('NATIVE_IDENTITY_INVALID');
  expect(() => applicationLocalJetStreamResourcesFromPlan({ ...contribution, nodes: [...contribution.nodes].reverse() })).toThrow('NATIVE_CONTRIBUTION_INVALID');
});

it('rejects foreign configuration and mutable image references even with a recomputed node digest', () => {
  const contribution = fixture();
  const container = contribution.nodes[1];
  if (!container || container.kind !== 'externalProvider') throw new Error('Missing native container');
  const config = container.spec.configuration;
  if (!config || typeof config !== 'object' || Array.isArray(config)) throw new Error('Missing native config');
  for (const patch of [{ image: 'nats:latest' }, { context: 'foreign-daemon' }, { password: 'inert-not-a-credential' }]) {
    const changed = { ...container, spec: { ...container.spec, configuration: { ...config, ...patch } } };
    expect(() => applicationLocalJetStreamResourcesFromPlan({ ...contribution, nodes: contribution.nodes.map((node, index) => index === 1 ? changed : node) }))
      .toThrow('NATIVE_CONFIGURATION_INVALID');
  }
});

it('refuses a missing or altered stream identity before constructing the combined declaration', () => {
  const contribution = fixture();
  expect(() => applicationLocalJetStreamResourcesFromPlan({ ...contribution, nodes: contribution.nodes.slice(0, 2) }))
    .toThrow('NATIVE_CONTRIBUTION_INVALID');
  const stream = contribution.nodes[2];
  if (!stream || stream.kind !== 'externalProvider') throw new Error('Missing stream');
  const foreign: typeof stream = { ...stream, lifecycle: { ...stream.lifecycle, ownership: 'external' } };
  expect(() => applicationLocalJetStreamResourcesFromPlan({ ...contribution,
    nodes: contribution.nodes.map((node, index) => index === 2 ? foreign : node),
  })).toThrow('NATIVE_IDENTITY_INVALID');
});
