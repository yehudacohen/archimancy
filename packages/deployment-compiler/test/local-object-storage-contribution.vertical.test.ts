import { localSeaweedFsImage } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { app, ObjectStorage } from '../../archimancy/src/index.js';
import { applicationLocalObjectStorageContributor,
  compileApplicationImplementationExecutionRequirements, type ApplicationLocalObjectStorageAllocation } from '../src/implementation-contributions.js';

function fixture(provisioning: { storageSize?: string; storageClassName?: string } = {}) {
  const application = app('neutral-native-object-storage');
  application.profile('local', profile => profile.provide(ObjectStorage, ObjectStorage.s3({
    name: 'neutral-objects', bucket: 'neutral-objects', region: 'us-east-1', forcePathStyle: true,
    ownership: 'direct-provisioned', credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: 'neutral-objects-credentials', namespace: 'neutral-system' },
    provisioning: { kind: 'local-s3', enabled: true, ...provisioning },
  })));
  const plan = application.implementationPlan('local');
  const implementation = plan.implementations[0];
  if (!implementation) throw new Error('Missing selected object storage');
  const allocation: ApplicationLocalObjectStorageAllocation = { implementationId: implementation.id,
    configurationDigest: implementation.identity.configurationDigest, context: 'neutral-daemon', image: localSeaweedFsImage,
    containerName: 'neutral-s3', volumeName: 'neutral-s3-data', port: 28333, artifactDirectory: '/private/neutral/s3' };
  return { plan, allocation };
}

it('lowers the authored owned S3 binding with private references and authenticated readiness dependency', () => {
  const { plan, allocation } = fixture();
  const requirements = compileApplicationImplementationExecutionRequirements(plan, [applicationLocalObjectStorageContributor([allocation])]);
  const contribution = requirements.artifact.contributions[0]?.contribution;
  expect(contribution?.nodes.map(node => node.spec.resourceType)).toEqual(['alchemy/Docker/Volume', 'alchemy/Docker/Container', 'alchemy/Local/S3Readiness']);
  expect(contribution?.nodes[1]?.spec.configuration).toMatchObject({ bucket: 'neutral-objects', region: 'us-east-1',
    credentialsName: 'neutral-objects-credentials', credentialsNamespace: 'neutral-system', artifactDirectory: allocation.artifactDirectory });
  expect(contribution?.nodes[0]?.lifecycle.deletion).toBe('retain');
  expect(contribution?.nodes[1]?.lifecycle.deletion).toBe('delete');
  expect(contribution?.edges).toContainEqual({ from: `${allocation.implementationId}.container`, to: `${allocation.implementationId}.bucket-ready`, relationship: 'requiresReady' });
  expect(contribution?.physicalClaims).toHaveLength(3);
  expect(requirements.artifact.requirements.map(value => value.phase)).toEqual(['apply', 'readiness']);
  expect(JSON.stringify(contribution)).not.toContain('accessKey');
});

it.each([{ storageSize: '2Gi' }, { storageClassName: 'qualified-volume' }])('refuses unsatisfied selected volume capacity %j', options => {
  const { plan, allocation } = fixture(options);
  expect(() => compileApplicationImplementationExecutionRequirements(plan, [applicationLocalObjectStorageContributor([allocation])]))
    .toThrow('requires=capacity-backed-durable-volume');
});

it('captures allocation values and refuses changed selected identity', () => {
  const { plan, allocation } = fixture();
  const contributor = applicationLocalObjectStorageContributor([allocation]);
  Object.assign(allocation, { port: 1 });
  expect(compileApplicationImplementationExecutionRequirements(plan, [contributor]).artifact.contributions[0]?.contribution.nodes[1]?.spec.configuration).toMatchObject({ port: 28333 });
  expect(() => compileApplicationImplementationExecutionRequirements(plan, [applicationLocalObjectStorageContributor([{ ...allocation, configurationDigest: `sha256:${'a'.repeat(64)}` }])]))
    .toThrow('SELECTED_BINDING_INVALID');
});

it.each([{ image: 'seaweedfs:latest' }, { port: 0 }, { artifactDirectory: '/private/../foreign' }])('refuses invalid physical allocation %j', change => {
  const { allocation } = fixture();
  expect(() => applicationLocalObjectStorageContributor([{ ...allocation, ...change }])).toThrow('PHYSICAL_ALLOCATION_INVALID');
});

it('requires one allocation per selected implementation', () => {
  const { allocation } = fixture();
  expect(() => applicationLocalObjectStorageContributor([allocation, allocation])).toThrow('ALLOCATION_DUPLICATE');
});
