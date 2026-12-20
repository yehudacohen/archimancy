import { expect, it } from 'vitest';
import { applicationJetStreamDeploymentPlan, applicationJetStreamDeploymentOwnershipId,
  type ApplicationJetStreamDeploymentInput } from '../src/jetstream-stream-plan.js';

const identity = { implementationId: 'selected-events', stream: 'EVENTS', subjectPrefix: 'app.events' };
const input: ApplicationJetStreamDeploymentInput = { ...identity, servers: ['nats://127.0.0.1:24222'], retention: 'retain',
  ownershipId: applicationJetStreamDeploymentOwnershipId(identity) };

it('preserves one portable stream identity and claim for managed or injected servers', () => {
  const servers = [...input.servers];
  const plan = applicationJetStreamDeploymentPlan({ ...input, servers });
  expect(plan.nodes[0]?.id).toBe('selected-events.stream');
  expect(plan.nodes[0]?.spec.configuration).toEqual({ servers: input.servers,
    stream: 'EVENTS', subjectPrefix: 'app.events', ownershipId: input.ownershipId });
  expect(plan.physicalClaims[0]?.identity).toBe('EVENTS');
  servers.push('nats://foreign.invalid:4222');
  expect(plan.nodes[0]?.spec.configuration).toMatchObject({ servers: ['nats://127.0.0.1:24222'] });
});

it.each(['app.*', 'app.>', 'app..events', 'app events', ''])('rejects unbounded/invalid subject prefix %j', subjectPrefix => {
  expect(() => applicationJetStreamDeploymentPlan({ ...input, subjectPrefix })).toThrow('explicit stream identity');
});

it.each(['app.events', 'app:events', 'app/events', 'app-é.events'])('preserves literal prefix %j without an alphanumeric-only restriction', subjectPrefix => {
  expect(applicationJetStreamDeploymentPlan({ ...input, subjectPrefix }).nodes[0]?.spec.configuration)
    .toMatchObject({ subjectPrefix });
});

it.each(['nats://user:password@127.0.0.1:4222', 'https://127.0.0.1:4222', 'nats://127.0.0.1',
  'nats://${schema.spec.host}:4222'])('rejects nonconcrete or credential-bearing endpoint %j', server => {
  expect(() => applicationJetStreamDeploymentPlan({ ...input, servers: [server] })).toThrow();
});
