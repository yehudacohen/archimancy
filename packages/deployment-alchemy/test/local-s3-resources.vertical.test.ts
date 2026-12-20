import { expect, it } from 'vitest';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { applicationLocalObjectStorageResourceProps } from '../src/local-s3-resources.js';

function contribution() {
  const input = localRuntimeWorkloadFixture(undefined, undefined, { managedObjects: true });
  const value = input.requirements.contributions.find(entry => entry.implementation.identity.provider.export === 'ObjectStorage.s3')?.contribution;
  if (!value) throw new Error('Missing source-owned contribution');
  return value;
}

it('declares static private-file startup with no credential environment and the selected bucket', () => {
  const props = applicationLocalObjectStorageResourceProps(contribution());
  expect(props.container.environment).toBeUndefined();
  expect(props.container.command).toEqual(['mini', '-dir=/data', '-s3.config=/run/archimancy/s3.json', '-bucket=inert-objects',
    '-admin.ui=false', '-webdav=false', '-s3.iam=false', '-s3.port.iceberg=0']);
  expect(props.endpoint).toBe('http://127.0.0.1:28333');
  expect(props.retention).toBe('retain');
  expect(props.readinessNodeId).toMatch(/\.bucket-ready$/u);
});

// typecast: Closed contribution mutations preserve each tested variant.
it.each(['claims', 'edges', 'provider', 'source', 'outputs', 'lifecycle'] as const)('refuses changed physical %s before resource construction', change => {
  const value = contribution();
  const altered = { ...value,
    ...(change === 'claims' ? { physicalClaims: [] } : {}),
    ...(change === 'edges' ? { edges: [] } : {}),
    nodes: value.nodes.map(node => {
      if (node.kind !== 'externalProvider') return node;
      return { ...node,
        ...(change === 'provider' ? { provider: { ...node.provider, version: 'foreign' } } : {}),
        ...(change === 'source' ? { source: { semanticNodeId: 'foreign' } } : {}),
        ...(change === 'outputs' ? { outputs: [] } : {}),
        // typecast: Preserve the resource adoption discriminator in the controlled mutation.
        ...(change === 'lifecycle' ? { lifecycle: { ...node.lifecycle, adoption: 'createOrAdoptExact' as const } } : {}),
      };
    }),
  };
  expect(() => applicationLocalObjectStorageResourceProps(altered)).toThrow('LOCAL_OBJECT_STORAGE_NATIVE_');
});
