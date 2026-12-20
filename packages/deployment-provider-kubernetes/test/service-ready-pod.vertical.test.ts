import type { V1EndpointSlice } from '@kubernetes/client-node';
import { expect, it } from 'vitest';
import { selectKubernetesServiceReadyPod } from '../src/service-ready-pod.js';

const target = { namespace: 'platform-data', service: 'shared-rw', port: 5432 };
const primary = {
  addresses: ['192.0.2.1'], conditions: { ready: true },
  targetRef: { kind: 'Pod', namespace: target.namespace, name: 'data-primary' },
};
const readySlice = {
  addressType: 'IPv4', ports: [{ port: 5432 }],
  metadata: { labels: { 'kubernetes.io/service-name': target.service } },
  endpoints: [primary],
} satisfies V1EndpointSlice;

it('selects one ready Pod for the requested Service port and namespace', () => {
  const replica = { ...primary, targetRef: { ...primary.targetRef, name: 'data-replica' } };
  expect(selectKubernetesServiceReadyPod([
    { ...readySlice, metadata: { labels: { 'kubernetes.io/service-name': 'shared-ro' } }, endpoints: [replica] },
    { ...readySlice, endpoints: [{ ...replica, conditions: { ready: false } }, primary] },
  ], target)).toBe('data-primary');
  expect(selectKubernetesServiceReadyPod([
    { ...readySlice, endpoints: [primary, replica] },
  ], target)).toBeUndefined();
  expect(selectKubernetesServiceReadyPod([
    { ...readySlice, endpoints: [{ ...primary, targetRef: { ...primary.targetRef, namespace: 'unrelated' } }] },
  ], target)).toBeUndefined();
  expect(selectKubernetesServiceReadyPod([
    { ...readySlice, ports: [{ port: 8080 }] },
    { ...readySlice, endpoints: [{ ...primary, conditions: { ready: true, terminating: true } }] },
  ], target)).toBeUndefined();
});
