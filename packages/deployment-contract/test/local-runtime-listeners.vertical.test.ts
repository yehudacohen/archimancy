import { expect, it } from 'vitest';
import { applicationLocalRuntimeListenerPorts } from '../src/local-runtime-listeners.js';

const workloads = { processes: [{ props: { healthUrl: 'http://127.0.0.1:8091/ready' } },
  { props: { healthUrl: 'http://127.0.0.1:31101/healthz' } }],
  workflowGateways: [{ localEndpoint: 'http://127.0.0.1:25101' }] };

it('includes ordinary health, authority health and gateway listeners exactly once', () => {
  expect(applicationLocalRuntimeListenerPorts(workloads)).toEqual([8091, 25101, 31101]);
  expect(Object.isFrozen(applicationLocalRuntimeListenerPorts(workloads))).toBe(true);
});

it('refuses duplicate health/gateway ports rather than silently dropping a listener', () => {
  expect(() => applicationLocalRuntimeListenerPorts({ ...workloads, workflowGateways: [{ localEndpoint: 'http://127.0.0.1:8091' }] }))
    .toThrow('LISTENER_PORT_COLLISION');
});

it.each(['http://foreign.example:8091/ready', 'http://user:inert@127.0.0.1:8091/ready', 'https://127.0.0.1:8091/ready',
  'http://127.0.0.1:8091/ready?inert=1', 'invalid'])('refuses non-native listener identity %s', healthUrl => {
  expect(() => applicationLocalRuntimeListenerPorts({ processes: [{ props: { healthUrl } }] })).toThrow('LISTENER_URL_INVALID');
});
