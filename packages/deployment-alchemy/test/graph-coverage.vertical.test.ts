// typecast-file-boundary: This focused guard needs only a node inventory, not a full deployable graph fixture.
import type { ApplicationDeploymentGraph } from '@archimancy/deployment-contract';
import { describe, expect, it } from 'vitest';
import { assertExecutableGraphCoverage } from '../src/graph-coverage.js';

describe('Alchemy graph coverage', () => {
  it('accepts an external Celld operator only as the exact fleet readiness prerequisite', () => {
    const operator = {
      id: 'external.celld.operator', kind: 'externalProvider',
      provider: { interface: 'CelldOperator', implementation: 'external-celld-operator-readiness' },
      spec: { resourceType: 'celldOperatorReadiness' }, capabilities: { alchemy: true },
      lifecycle: { ownership: 'external', deletion: 'none', adoption: 'externalOnly' },
    };
    const fleet = { id: 'direct.celld.fleet', kind: 'kubernetesDirect', capabilities: { alchemy: true },
      provider: { interface: 'ActorRuntime', implementation: 'archimancy-celld-fleet-installation' } };
    const graph = { nodes: [operator, fleet], edges: [{ from: operator.id, to: fleet.id,
      relationship: 'requiresReady' }] } as unknown as ApplicationDeploymentGraph;
    expect(() => assertExecutableGraphCoverage(graph)).not.toThrow();
    const secondFleet = { ...fleet, id: 'direct.celld.second-fleet' };
    expect(() => assertExecutableGraphCoverage({ ...graph, nodes: [operator, fleet, secondFleet],
      edges: [...graph.edges, { from: operator.id, to: secondFleet.id, relationship: 'requiresReady' }],
    } as unknown as ApplicationDeploymentGraph)).not.toThrow();
    expect(() => assertExecutableGraphCoverage({ ...graph, edges: [] })).toThrow(/external\.celld\.operator/u);
    expect(() => assertExecutableGraphCoverage({ ...graph, edges: [{ from: operator.id, to: fleet.id,
      relationship: 'requiresOutput' }] } as unknown as ApplicationDeploymentGraph)).toThrow(/external\.celld\.operator/u);
    expect(() => assertExecutableGraphCoverage({ ...graph, nodes: [operator, {
      ...fleet, provider: { ...fleet.provider, implementation: 'unrelated' },
    }] } as unknown as ApplicationDeploymentGraph)).toThrow(/external\.celld\.operator/u);
  });

  it('rejects a materializer-shaped node when its lifecycle belongs to another authority', () => {
    const graph = { nodes: [{ id: 'artifact.local', kind: 'artifact', capabilities: { alchemy: false } }] } as unknown as ApplicationDeploymentGraph;
    expect(() => assertExecutableGraphCoverage(graph)).toThrow(/artifact\.local \(artifact\)/u);
  });

  it('accepts only an external Harbor data source consumed by its probing project provider', () => {
    const reference = {
      kind: 'external-harbor-installation', endpoint: { kind: 'origin', origin: 'https://harbor.example.test' },
      adminCredentials: { apiVersion: 'v1', kind: 'Secret', namespace: 'harbor', name: 'admin' },
    };
    const installation = {
      id: 'external.harbor.installation', kind: 'externalReference',
      provider: { interface: 'HarborInstallation', implementation: 'external-harbor-installation' },
      spec: { referenceType: 'harbor-installation', reference }, capabilities: { alchemy: false },
      lifecycle: { ownership: 'external', deletion: 'none', adoption: 'externalOnly' },
    };
    const project = {
      id: 'external.harbor.project', kind: 'externalProvider',
      provider: { interface: 'ContainerRegistry', implementation: 'typekro-harbor-project' },
      spec: { resourceType: 'harborProject', configuration: {
        installation: reference, endpoint: reference.endpoint,
        management: { adminCredentials: reference.adminCredentials },
      } }, capabilities: { alchemy: true },
    };
    const graph = { nodes: [installation, project], edges: [{
      from: installation.id, to: project.id, relationship: 'requiresReady',
    }] } as unknown as ApplicationDeploymentGraph;
    expect(() => assertExecutableGraphCoverage(graph)).not.toThrow();
    expect(() => assertExecutableGraphCoverage({ ...graph, nodes: [installation, {
      ...project, spec: { ...project.spec, configuration: { ...project.spec.configuration,
        endpoint: { kind: 'origin', origin: 'https://other.example.test' },
      } },
    }] } as unknown as ApplicationDeploymentGraph)).toThrow(/external\.harbor\.installation/u);
    expect(() => assertExecutableGraphCoverage({ ...graph, nodes: [
      { ...installation, provider: { ...installation.provider, interface: 'CelldOperator' } }, project,
    ] } as unknown as ApplicationDeploymentGraph)).toThrow(/external\.harbor\.installation/u);
    expect(() => assertExecutableGraphCoverage({ ...graph, edges: [{
      from: installation.id, to: 'kubernetes.application', relationship: 'requiresReady',
    }] } as unknown as ApplicationDeploymentGraph)).toThrow(/external\.harbor\.installation/u);
  });
});
