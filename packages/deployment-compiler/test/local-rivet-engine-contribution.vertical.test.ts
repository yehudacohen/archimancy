import { localRivetEngineImage } from '@archimancy/deployment-contract';
import { describe, expect, it } from 'vitest';
import { applicationLocalRivetEngineContributor } from '../src/local-rivet-engine-contribution.js';

const configurationDigest = `sha256:${'a'.repeat(64)}`;
const allocation = { implementationId: 'actors', configurationDigest, context: 'orbstack', image: localRivetEngineImage,
  containerName: 'archimancy-actors-1', volumeName: 'archimancy-actors-1-data', port: 46001, artifactDirectory: '/private/artifacts/actors-1' };
// typecast: A minimal selected-implementation fixture; the contributor reads only these fields.
const implementation = (configuration: Record<string, unknown>) => ({ id: 'actors', lifecycle: 'application', readiness: 'archimancy.actor.rivet.readiness/v1alpha1',
  runtimeAdapter: '@archimancy/runtime-rivet/actor-runtime', configuration, identity: { configurationDigest } }) as never;

describe('Local Rivet engine contribution', () => {
  it('declares a retained volume, the pinned engine and pool readiness on loopback', () => {
    const plan = applicationLocalRivetEngineContributor([allocation]).contribute(implementation({ kind: 'rivet-actors', namespace: 'default', pool: 'default' }), []);
    expect(plan.nodes.map(node => [node.id, node.kind === 'externalProvider' ? node.spec.resourceType : '', node.lifecycle.deletion])).toEqual([
      ['actors.data', 'alchemy/Docker/Volume', 'retain'],
      ['actors.container', 'alchemy/Docker/Container', 'delete'],
      ['actors.engine-ready', 'alchemy/Local/RivetEngineReadiness', 'delete'],
    ]);
    const ready = plan.nodes[2];
    expect(ready?.kind === 'externalProvider' && ready.spec.configuration).toMatchObject({ endpoint: 'http://127.0.0.1:46001', namespace: 'default', pool: 'default' });
    expect(JSON.stringify(plan)).not.toMatch(/token/iu);
  });

  it('configures additional pools joined by EventLog.rivet on the same engine readiness node', () => {
    const plan = applicationLocalRivetEngineContributor([{ ...allocation, additionalPools: ['events'] }])
      .contribute(implementation({ kind: 'rivet-actors', namespace: 'default', pool: 'actors' }), []);
    const ready = plan.nodes[2];
    expect(ready?.kind === 'externalProvider' && ready.spec.configuration).toMatchObject({
      endpoint: 'http://127.0.0.1:46001',
      namespace: 'default',
      pool: 'actors',
      pools: ['actors', 'events'],
    });
    expect(() => applicationLocalRivetEngineContributor([{ ...allocation, additionalPools: ['actors'] }])
      .contribute(implementation({ kind: 'rivet-actors', namespace: 'default', pool: 'actors' }), []))
      .toThrow('LOCAL_RIVET_ENGINE_SELECTED_BINDING_INVALID');
    expect(() => applicationLocalRivetEngineContributor([{ ...allocation, additionalPools: [] }]))
      .toThrow('LOCAL_RIVET_ENGINE_PHYSICAL_ALLOCATION_INVALID');
    expect(() => applicationLocalRivetEngineContributor([{ ...allocation, additionalPools: ['zeta', 'alpha'] }]))
      .toThrow('LOCAL_RIVET_ENGINE_PHYSICAL_ALLOCATION_INVALID');
  });

  it('refuses an external connection, a foreign image and a duplicate allocation', () => {
    const contributor = applicationLocalRivetEngineContributor([allocation]);
    expect(() => contributor.contribute(implementation({ kind: 'rivet-actors', endpoint: 'http://127.0.0.1:6420', namespace: 'default', pool: 'default' }), []))
      .toThrow('LOCAL_RIVET_ENGINE_SELECTED_BINDING_INVALID');
    expect(() => applicationLocalRivetEngineContributor([{ ...allocation, image: 'docker.io/rivetdev/engine:3.1.1' }])).toThrow('LOCAL_RIVET_ENGINE_PHYSICAL_ALLOCATION_INVALID');
    expect(() => applicationLocalRivetEngineContributor([allocation, allocation])).toThrow('LOCAL_RIVET_ENGINE_ALLOCATION_DUPLICATE');
  });
});
