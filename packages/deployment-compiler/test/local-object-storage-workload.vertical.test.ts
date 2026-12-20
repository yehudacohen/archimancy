import { applicationRuntimeArtifactId } from '@archimancy/deployment-contract';
import { workflowObjectEnabledEnvironment } from '../src/application-object-storage-environment.js';
import { expect, it } from 'vitest';
import { compileLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { localRuntimeWorkloadFixture } from './fixtures/local-runtime-workloads.js';

it('projects the exact reached owned object store and authenticated readiness into its workload', () => {
  const fixture = localRuntimeWorkloadFixture(undefined, undefined, { managedObjects: true });
  const workloads = compileLocalRuntimeWorkloadContributions(fixture);
  const store = fixture.plan.implementations.find(value => value.identity.provider.export === 'ObjectStorage.s3');
  if (!store) throw new Error('Missing selected store');
  expect(workloads.objectStores).toEqual([{ workloadIdentity: workloads.processes[0]?.nodeId,
    implementationId: store.id, readinessNodeId: `${store.id}.bucket-ready`, artifactDirectory: '/private/inert/objects' }]);
  expect(workloads.processes[0]?.dependencyNodeIds).toContain(`${store.id}.bucket-ready`);
  expect(workloads.processes[0]?.props.sensitiveEnvironmentNames).toEqual(expect.arrayContaining(['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY']));
  // Bucket, region and endpoint are declared non-secret settings; only the credentials are secret.
  expect(workloads.processes[0]?.configuration?.length).toBeGreaterThan(0);
  for (const entry of workloads.processes[0]?.configuration ?? []) {
    expect(workloads.processes[0]?.props.sensitiveEnvironmentNames).not.toContain(entry.environmentName);
  }
  const values = Object.fromEntries(workloads.processes[0]?.configuration?.map(value => [value.environmentName, value.value]) ?? []);
  for (const prefix of ['ARCHIMANCY_OBJECT_STORAGE', 'ARCHIMANCY_TASK_OBJECT', 'ARCHIMANCY_REBUILD_OBJECT']) {
    expect(values[`${prefix}_BUCKET`]).toBe('inert-objects');
    expect(values[`${prefix}_ENDPOINT`]).toBe('http://127.0.0.1:28333');
    expect(values[`${prefix}_FORCE_PATH_STYLE`]).toBe('true');
  }
  expect(values).not.toHaveProperty('AWS_ACCESS_KEY_ID');
  expect(values).not.toHaveProperty('AWS_SECRET_ACCESS_KEY');
});

it('does not give unreferenced workloads the selected store credential slots', () => {
  const fixture = localRuntimeWorkloadFixture(undefined, undefined, { managedObjects: true });
  const artifact = { ...fixture.artifact, executionNodeIds: [fixture.artifact.nodeId] };
  const workloads = compileLocalRuntimeWorkloadContributions({ ...fixture, artifacts: [artifact] });
  expect(workloads.objectStores).toEqual([]);
  expect(workloads.processes[0]?.props.environmentNames).not.toContain('AWS_SECRET_ACCESS_KEY');
  expect(workloads.processes[0]?.configuration).toBeUndefined();
});

it('keeps independent alias store switches while sharing one physical transport and active rebuild provider', () => {
  const fixture = localRuntimeWorkloadFixture(undefined, undefined, { managedObjects: true, objectAliases: true });
  // typecast: The fixture intentionally selects the workflow process role.
  const artifact = { ...fixture.artifact, role: 'workflow' as const };
  const workloads = compileLocalRuntimeWorkloadContributions({ ...fixture, artifacts: [artifact],
    ports: [{ artifactId: applicationRuntimeArtifactId(artifact), port: 24340 }] });
  expect(workloads.objectStores).toHaveLength(1);
  const stores = fixture.graph.nodes.filter(value => value.kind === 'objectStore');
  expect(stores).toHaveLength(2);
  const implementationId = workloads.objectStores?.[0]?.implementationId;
  expect(fixture.plan.bindings.filter(value => value.implementation === implementationId).length).toBeGreaterThan(1);
  const values = Object.fromEntries(workloads.processes[0]?.configuration?.map(value => [value.environmentName, value.value]) ?? []);
  for (const store of stores) expect(values[workflowObjectEnabledEnvironment(store.id)]).toBe(store.kind === 'objectStore' && store.enabled === false ? 'false' : 'true');
  expect(values.ARCHIMANCY_REBUILD_OBJECT_ENABLED).toBe('true');
});
