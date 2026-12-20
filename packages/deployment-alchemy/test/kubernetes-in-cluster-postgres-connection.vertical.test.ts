import { describe, expect, it } from 'vitest';
import { kubernetesInClusterPostgresServiceName } from '../src/eks-product-postgres-connection.js';

describe('kubernetesInClusterPostgresServiceName', () => {
  it('matches same-namespace CNPG and Kubernetes Service hostnames', () => {
    expect(kubernetesInClusterPostgresServiceName('example-db-rw.example-system', 'example-system')).toBe('example-db-rw');
    expect(kubernetesInClusterPostgresServiceName('example-db-rw.example-system.svc', 'example-system')).toBe('example-db-rw');
    expect(kubernetesInClusterPostgresServiceName('example-db-rw.example-system.svc.cluster.local', 'example-system')).toBe('example-db-rw');
    expect(kubernetesInClusterPostgresServiceName('example-db-rw.example-system.svc.cluster.local.', 'example-system')).toBe('example-db-rw');
  });

  it('ignores loopback, external, and cross-namespace hostnames', () => {
    expect(kubernetesInClusterPostgresServiceName('127.0.0.1', 'example-system')).toBeUndefined();
    expect(kubernetesInClusterPostgresServiceName('localhost', 'example-system')).toBeUndefined();
    expect(kubernetesInClusterPostgresServiceName('db.example.rds.amazonaws.com', 'example-system')).toBeUndefined();
    expect(kubernetesInClusterPostgresServiceName('example-db-rw.other-system.svc.cluster.local', 'example-system')).toBeUndefined();
    expect(kubernetesInClusterPostgresServiceName('nested.svc.example-system.svc', 'example-system')).toBeUndefined();
  });
});
