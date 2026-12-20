// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { describe, expect, it } from 'vitest';
import {
  type ApplicationClusterInfrastructureClaim,
  type ApplicationDeploymentNode,
  applicationClusterInfrastructureIsAdmitted,
  applicationDeploymentNodeRequiresClusterInfrastructureClaim,
  deriveApplicationClusterInfrastructureClaim,
} from '../src/index.js';

const digest = (letter: string) => `sha256:${letter.repeat(64)}`;
const provider = { interface: 'ClusterNetwork', implementation: 'cilium', version: '1.16.0' } as const;

function claim(overrides: Partial<ApplicationClusterInfrastructureClaim> = {}): ApplicationClusterInfrastructureClaim {
  return {
    apiVersion: 'archimancy.clusterInfrastructure/v1alpha1', id: 'network', resourceType: 'cni', scope: 'cluster',
    provider, identity: 'cluster/cilium', compatibilityDigest: digest('a'), ownership: 'shared',
    adoption: 'none', verdict: 'allowed', effects: ['install CNI'], cleanupOwner: 'cilium-provider', rollbackBoundary: 'before-controller-start',
    ...overrides,
  };
}

describe('cluster infrastructure admission', () => {
  it('derives provider-owned identity and compatibility from typed canonical semantics', () => {
    const node = {
      id: 'direct.cilium', kind: 'kubernetesDirect', provider,
      scope: { connectionDigest: digest('c') },
      lifecycle: { ownership: 'shared' },
      infrastructure: {
        apiVersion: 'archimancy.infrastructureSemantics/v1alpha1',
        scope: 'cluster',
        class: 'network',
        compatibility: { cidr: '10.42.0.0/16', version: '1.16.0' },
      },
      spec: { compositionId: 'cilium-operator', resourceType: 'cni', configuration: { name: 'cilium', namespace: 'kube-system', cidr: '10.42.0.0/16', version: '1.16.0' } },
    } as unknown as ApplicationDeploymentNode;
    const claim = deriveApplicationClusterInfrastructureClaim(node);
    expect(claim.identity).toBe('kube-system/cilium');
    expect(claim.compatibilityDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
    expect(claim.adoption).toBe('none');
    expect(claim.cleanupOwner).toBe('ClusterNetwork/cilium');
    expect(applicationClusterInfrastructureIsAdmitted(claim)).toBe(true);
  });

  it('admits clean installs and exact compatible retained reuse', () => {
    expect(applicationClusterInfrastructureIsAdmitted(claim())).toBe(true);
    expect(applicationClusterInfrastructureIsAdmitted(claim({
      incumbent: { provider, identity: 'cluster/cilium', compatibilityDigest: digest('a'), ownership: 'shared' }, adoption: 'exact',
    }))).toBe(true);
  });

  it('classifies infrastructure only from typed semantics, independent of names', () => {
    const base = {
      id: 'ordinary-name', kind: 'kubernetesDirect', provider,
      scope: { connectionDigest: digest('c') }, lifecycle: { ownership: 'shared' },
      spec: { compositionId: 'ordinary-name', resourceType: 'fixture', configuration: {} },
    } as unknown as ApplicationDeploymentNode;
    expect(applicationDeploymentNodeRequiresClusterInfrastructureClaim({
      ...base,
      infrastructure: { apiVersion: 'archimancy.infrastructureSemantics/v1alpha1', scope: 'cluster', class: 'controller', compatibility: {} },
    })).toBe(true);
    expect(applicationDeploymentNodeRequiresClusterInfrastructureClaim({
      ...base,
      id: 'cilium-cluster-operator-installation',
      infrastructure: { apiVersion: 'archimancy.infrastructureSemantics/v1alpha1', scope: 'application', class: 'application', compatibility: {} },
    })).toBe(false);
  });

  it('fails closed for an unrecorded or incompatible incumbent', () => {
    expect(applicationClusterInfrastructureIsAdmitted(claim({
      incumbent: { provider, identity: 'cluster/cilium', compatibilityDigest: digest('a'), ownership: 'shared' },
    }))).toBe(false);
    expect(applicationClusterInfrastructureIsAdmitted(claim({
      incumbent: { provider, identity: 'cluster/cilium', compatibilityDigest: digest('b'), ownership: 'shared' }, adoption: 'exact',
    }))).toBe(false);
  });

  it('requires an exact retained-state migration record when identities change', () => {
    expect(applicationClusterInfrastructureIsAdmitted(claim({
      identity: 'cluster/cilium-v2', compatibilityDigest: digest('b'), adoption: 'retained-state-migration',
      incumbent: { provider, identity: 'cluster/cilium', compatibilityDigest: digest('a'), ownership: 'shared' },
      migration: { recordId: 'migration/network/1', sourceIdentity: 'cluster/cilium', targetIdentity: 'cluster/cilium-v2', sourceCompatibilityDigest: digest('a'), targetCompatibilityDigest: digest('b'), sourceStateIdentity: 'cluster/native/state/network/source', targetStateIdentity: 'cluster/native/state/network/target', approvedBy: 'deployment-owner' },
    }))).toBe(true);
  });
});
