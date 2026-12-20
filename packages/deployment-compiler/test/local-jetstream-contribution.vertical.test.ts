import { expect, it } from 'vitest';
import { app, EventLog } from '../../archimancy/src/index.js';
import { applicationLocalJetStreamContributor, compileApplicationImplementationExecutionRequirements,
  type ApplicationLocalJetStreamAllocation } from '../src/implementation-contributions.js';

function fixture(options: Parameters<typeof EventLog.jetStream>[0] = {}) {
  const application = app('native-jetstream-contribution');
  application.profile('local', profile => profile.provide(EventLog, EventLog.jetStream(options)));
  const plan = application.implementationPlan('local');
  const implementation = plan.implementations.find(value => value.identity.provider.export === 'EventLog.jetStream');
  if (!implementation) throw new Error('Missing selected EventLog');
  const allocation: ApplicationLocalJetStreamAllocation = {
    implementationId: implementation.id, configurationDigest: implementation.identity.configurationDigest,
    context: 'inert-daemon', image: `nats@sha256:${'a'.repeat(64)}`,
    containerName: 'inert-selected-nats', volumeName: 'inert-selected-nats-data', port: 24222,
  };
  return { plan, allocation };
}

it('contributes one claimed native volume/container with explicit apply and readiness obligations', () => {
  const { plan, allocation } = fixture({ stream: 'CHANGES', subjectPrefix: 'app.changes' });
  const result = compileApplicationImplementationExecutionRequirements(plan, [applicationLocalJetStreamContributor([allocation])]);
  const contribution = result.artifact.contributions[0]?.contribution;
  expect(contribution?.nodes).toHaveLength(3);
  expect(contribution?.compositionFragments).toEqual([]);
  expect(contribution?.physicalClaims?.map(value => value.identity)).toEqual([allocation.volumeName, allocation.containerName, 'CHANGES']);
  expect(contribution?.nodes[0]?.lifecycle.deletion).toBe('retain');
  expect(contribution?.nodes[1]?.spec.configuration).toMatchObject({
    context: 'inert-daemon', image: allocation.image, port: 24222,
    stream: 'CHANGES', subjectPrefix: 'app.changes', streamRetentionPolicy: 'retain',
  });
  expect(result.artifact.requirements.map(value => value.phase)).toEqual(['apply', 'readiness']);
  expect(result.artifact.requirements[1]?.prerequisites).toContain(result.artifact.requirements[0]?.id);
  expect(contribution?.edges).toContainEqual({ from: `${allocation.implementationId}.container`,
    to: `${allocation.implementationId}.stream`, relationship: 'requiresReady' });
  expect(contribution?.nodes[2]?.lifecycle.deletion).toBe('retain');
});

it('snapshots allocations and requires the exact selected configuration identity', () => {
  const { plan, allocation } = fixture();
  const original = { ...allocation };
  const contributor = applicationLocalJetStreamContributor([allocation]);
  Object.assign(allocation, { port: 1 });
  const result = compileApplicationImplementationExecutionRequirements(plan, [contributor]);
  expect(result.artifact.contributions[0]?.contribution.nodes[1]?.spec.configuration).toMatchObject({ port: original.port });
  expect(() => compileApplicationImplementationExecutionRequirements(plan, [applicationLocalJetStreamContributor([
    { ...original, configurationDigest: `sha256:${'b'.repeat(64)}` },
  ])])).toThrow('SELECTED_BINDING_INVALID');
});

it('names required durable capacity when the selected native EventLog declares storage sizing', () => {
  const { plan, allocation } = fixture({
    name: 'neutral-local-events', namespace: 'neutral-system', provision: true,
    replicas: 1, storageSize: '2Gi', stream: 'NEUTRAL_LOCAL_EVENTS',
    subjectPrefix: 'neutral.local', streamOwnership: 'application', streamRetentionPolicy: 'delete',
  });
  expect(() => compileApplicationImplementationExecutionRequirements(plan, [applicationLocalJetStreamContributor([allocation])]))
    .toThrow(`LOCAL_JETSTREAM_CONFIGURATION_UNSUPPORTED: implementation=${allocation.implementationId} field=storageSize requires=capacity-backed-durable-volume`);
});

const unsupported: NonNullable<Parameters<typeof EventLog.jetStream>[0]>[] = [
  { replicas: 2 }, { streamOwnership: 'external' },
  { servers: ['nats://external.invalid:4222'] }, { authMode: 'token' }, { storageSize: '10Gi' },
];
it.each(unsupported)('does not silently reinterpret unsupported managed configuration %j', options => {
  const { plan, allocation } = fixture(options);
  expect(() => compileApplicationImplementationExecutionRequirements(plan, [applicationLocalJetStreamContributor([allocation])])).toThrow('LOCAL_JETSTREAM_');
});

it('does not claim an external endpoint: it is a readiness-only member with no native contribution', () => {
  const { plan, allocation } = fixture({ provision: false, servers: ['nats://external.invalid:4222'] });
  const implementation = plan.implementations.find(value => value.id === allocation.implementationId);
  expect(implementation).toMatchObject({ lifecycle: 'external' });
  expect(implementation?.deploymentContributor).toBeUndefined();
  const result = compileApplicationImplementationExecutionRequirements(plan, [applicationLocalJetStreamContributor([allocation])]);
  expect(result.artifact.contributions.find(value => value.implementation.id === allocation.implementationId)?.contribution)
    .toEqual({ nodes: [], edges: [], compositionFragments: [] });
});

it.each([0, 65536, 1.5])('rejects invalid concrete endpoint allocation %s', port => {
  const { allocation } = fixture();
  expect(() => applicationLocalJetStreamContributor([{ ...allocation, port }])).toThrow('PHYSICAL_ALLOCATION_INVALID');
});

it('requires an immutable image and unique implementation allocation', () => {
  const { allocation } = fixture();
  expect(() => applicationLocalJetStreamContributor([{ ...allocation, image: 'nats:latest' }])).toThrow('PHYSICAL_ALLOCATION_INVALID');
  expect(() => applicationLocalJetStreamContributor([allocation, allocation])).toThrow('ALLOCATION_DUPLICATE');
});

it('rejects two selected EventLogs claiming one native volume in the same Docker context', () => {
  const application = app('native-jetstream-collision');
  const first = EventLog.named('first'), second = EventLog.named('second');
  application.profile('local', profile => {
    profile.provide(first, EventLog.jetStream({ stream: 'FIRST' }));
    profile.provide(second, EventLog.jetStream({ stream: 'SECOND' }));
  });
  const plan = application.implementationPlan('local');
  const allocations = plan.implementations.map((implementation, index) => ({
    implementationId: implementation.id, configurationDigest: implementation.identity.configurationDigest,
    context: 'inert-daemon', image: `nats@sha256:${'a'.repeat(64)}`,
    containerName: `inert-nats-${index}`, volumeName: 'inert-shared-data', port: 24222 + index,
  }));
  expect(allocations).toHaveLength(2);
  expect(() => compileApplicationImplementationExecutionRequirements(plan, [applicationLocalJetStreamContributor(allocations)]))
    .toThrow('IMPLEMENTATION_CONTRIBUTION_PHYSICAL');
});
