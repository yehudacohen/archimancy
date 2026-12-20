// typecast-file-boundary: the fixtures are compiled Kubernetes JSON, which the function reads untyped after kind checks.
// A compiled workload's database connection ceiling: each pod's processes that read a product database Secret
// hold one shared pool of `ARCHIMANCY_POSTGRES_POOL_MAX` (default 8) plus two dedicated connections, across the most
// pods the workload scales to plus its rollout surge.
import { describe, expect, test } from 'vitest';
import { applicationEksProductWorkloadConnectionCeilings } from '../src/eks-product-database-connections.js';

const database = { name: 'ARCHIMANCY_DATABASE_MAIN_URL', valueFrom: { secretKeyRef: { name: 'guestbook-db-main', key: 'uri' } } };
const pool = (max: number) => ({ name: 'ARCHIMANCY_POSTGRES_POOL_MAX', value: String(max) });
const deployment = (name: string, spec: Record<string, unknown>, env: readonly unknown[] = [database]) => ({
  kind: 'Deployment', metadata: { name }, spec: { ...spec, template: { spec: { containers: [{ name: 'main', env }] } } },
});
const ceilings = (objects: readonly unknown[]) => Object.fromEntries(applicationEksProductWorkloadConnectionCeilings(
  objects as Parameters<typeof applicationEksProductWorkloadConnectionCeilings>[0], name => name === 'guestbook-db-main'));

describe('compiled workload database connection ceilings', () => {
  test('count the pool and dedicated connections of every pod a rollout can run', () => {
    expect(ceilings([
      // Two replicas and the default 25% surge: three pods of 8 + 2.
      deployment('gateway', { replicas: 2 }),
      // A worker the compiler sized to 16, scaled by KEDA up to 4, with one surge pod.
      deployment('worker', { replicas: 1, strategy: { rollingUpdate: { maxSurge: 1 } } }, [database, pool(16)]),
      { kind: 'ScaledObject', metadata: { name: 'worker' }, spec: { scaleTargetRef: { name: 'worker' }, maxReplicaCount: 4 } },
      // Recreate starts no extra pods.
      deployment('reports', { replicas: 3, strategy: { type: 'Recreate' } }, [database, pool(4)]),
      // No database Secret: no connections.
      deployment('static', { replicas: 2 }, [{ name: 'PORT', value: '8080' }]),
      { kind: 'StatefulSet', metadata: { name: 'ledger' }, spec: { replicas: 2, template: { spec: { containers: [{ env: [database] }] } } } },
    ])).toEqual({ gateway: 30, worker: 90, reports: 18, ledger: 20 });
  });

  test('an autoscaler raises the pods to its maximum, and a percentage surge rounds up', () => {
    expect(ceilings([
      deployment('gateway', { replicas: 2, strategy: { rollingUpdate: { maxSurge: '50%' } } }),
      { kind: 'HorizontalPodAutoscaler', metadata: { name: 'gateway' }, spec: { scaleTargetRef: { name: 'gateway' }, maxReplicas: 5 } },
      deployment('idle', { replicas: 0 }),
    ])).toEqual({ gateway: 80 });
  });
});
