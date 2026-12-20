import { app, ApplicationHost, Database, EventLog, type } from '@archimancy/archimancy';
import { applicationCapabilityImplementationSource } from '@archimancy/core';
import { applicationLocalFixedCapacityBacking, localSeaweedFsImage } from '@archimancy/deployment-contract';
import { applicationExternalIdentityCallbackRuntime, applicationLocalObjectStorageContributor, applicationLocalOryContributor,
  applicationLocalOryProvisioned,
  localOryHydraImage, localOryKratosImage } from '@archimancy/deployment-compiler/implementation-contributions';
import { expect, it } from 'vitest';
import { AgenticStarter, agenticProfilesWith } from '../src/profiles.js';

const context = { application: 'neutral-owned-identity', namespace: 'neutral-owned-identity-system' };
const identitySchema = JSON.stringify({ type: 'object', properties: { traits: { type: 'object' } } });

function leanLocalApplication(name: string) {
  const application = app(name, {
    spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
    status: type({ ready: 'boolean' }),
  });
  // Only what Local cannot choose for the application: its database, events, identity schema and host.
  application.include(agenticProfilesWith({ localProviders: {
    database: Database.postgres.local(),
    events: EventLog.jetStream(),
    identity: AgenticStarter.localIdentity({ identitySchema }, context),
    host: ApplicationHost.managed({ name: `${name}-app`, namespace: context.namespace }),
  } }));
  return application.implementationPlan('local');
}

it('declares an application-owned Ory identity stack with Hydra and the Starter Ory callbacks', () => {
  const identity = AgenticStarter.localIdentity({ identitySchema }, context);
  const declared = applicationCapabilityImplementationSource(identity);
  expect(declared).toMatchObject({
    provider: { package: '@archimancy/archimancy', export: 'IdentityProvider.from', version: '0.1.0' },
    lifecycle: 'application',
    deploymentContributor: '@archimancy/deployment-compiler/providers/ory-identity',
    configuration: { infrastructure: { kind: 'ory', stack: 'identity', provision: true, deletionPolicy: 'retain',
      spec: { name: 'neutral-owned-identity-identity', namespace: context.namespace, kratos: { identitySchema }, hydra: {} } } },
  });
  for (const operation of ['authenticate', 'authenticateOptional', 'handle', 'ready'] as const) {
    expect(typeof identity[operation]).toBe('function');
  }
  expect(applicationCapabilityImplementationSource(AgenticStarter.localIdentity({ identitySchema, deletionPolicy: 'delete' }, context))
    ?.configuration).toMatchObject({ infrastructure: { deletionPolicy: 'delete' } });
});

it('keeps the owned stack through the local assembly, so Local runs Kratos and Hydra for it', () => {
  const plan = leanLocalApplication('neutral-owned-identity');
  const identities = plan.implementations.filter(value => value.identity.capability.interface === 'IdentityProvider@v1alpha1');
  expect(identities).toHaveLength(1);
  const identity = identities[0];
  if (!identity) throw new Error('Missing selected identity');
  expect(applicationLocalOryProvisioned(identity)).toBe(true);
  expect(identity.callbackRuntime?.kind).toBe('captured-identity-callbacks');
  // Both the primary and the default identity roles bind the one owned stack, declared as the qualified role, so
  // its callbacks are a selected root that managed workloads run.
  expect(plan.bindings.filter(binding => binding.implementation === identity.id)).toHaveLength(2);
  expect(identity.identity.capability.qualifier).toBe('primary');
  expect(applicationExternalIdentityCallbackRuntime(identity, plan)?.kind).toBe('captured-identity-callbacks');
  // The admission callbacks may read the application's database; nothing else.
  const dependencies = plan.dependencies.filter(value => value.consumer === identity.id);
  expect(dependencies.map(value => value.slot)).toEqual(['database']);
  const service = (name: string, image: string, port: number) => ({ image, containerName: `neutral-identity-${name}`,
    volumeName: `neutral-identity-${name}-data`, publicPort: port, adminPort: port + 1 });
  const contribution = applicationLocalOryContributor([{ implementationId: identity.id,
    configurationDigest: identity.identity.configurationDigest, context: 'neutral-daemon',
    artifactDirectory: '/private/neutral/identity', kratos: service('kratos', localOryKratosImage, 62_100),
    hydra: service('hydra', localOryHydraImage, 62_102) }]).contribute(identity, plan.dependencies
    .filter(edge => edge.consumer === identity.id)
    // typecast: minimal dependency stub for Local Ory contributor unit test.
    .map(() => ({ edge: { requirement: { interface: 'TransactionalDatabase@v1alpha1' } } }) as never));
  expect(contribution.nodes.map(node => node.id.slice(identity.id.length + 1)))
    .toEqual(expect.arrayContaining(['kratos', 'hydra', 'ready']));
});

it('defaults a lean local assembly to the actor runtime, workflows, object store and telemetry Local runs', () => {
  const plan = leanLocalApplication('neutral-lean-local');
  const exports = plan.implementations.map(value => value.identity.provider.export);
  expect(exports).toEqual(expect.arrayContaining(['ActorRuntime.rivet', 'WorkflowEngine.rivet', 'Scheduler.local', 'ObjectStorage.s3',
    'Observability.local']));
  expect(exports).not.toContain('ActorRuntime.celld');
  expect(exports).not.toContain('Observability.clickStack');
  expect(exports).not.toContain('WorkflowEngine.hatchet');
  expect(exports).not.toContain('Scheduler.hatchet');
  const actors = plan.implementations.find(value => value.identity.provider.export === 'ActorRuntime.rivet');
  expect(actors).toMatchObject({ lifecycle: 'application', deploymentContributor: '@archimancy/deployment-compiler/providers/rivet-engine' });
  const workflows = plan.implementations.find(value => value.identity.provider.export === 'WorkflowEngine.rivet');
  expect(plan.dependencies).toContainEqual(expect.objectContaining({ consumer: workflows?.id, dependency: actors?.id, slot: 'actor-runtime' }));
  // The proven Local set: one engine, actors and workflows in their own pools.
  expect(actors?.configuration).toMatchObject({ pool: 'actors' });
  expect(workflows?.configuration).toMatchObject({ pool: 'workflows' });
  // Local's own object-storage contributor accepts the default store as selected.
  const objects = plan.implementations.find(value => value.identity.provider.export === 'ObjectStorage.s3');
  if (!objects) throw new Error('Missing selected object store');
  expect(JSON.stringify(objects.configuration)).not.toContain('svc');
  const contribution = applicationLocalObjectStorageContributor([{ implementationId: objects.id,
    configurationDigest: objects.identity.configurationDigest, context: 'neutral-daemon',
    image: localSeaweedFsImage, containerName: 'neutral-objects',
    volumeName: 'neutral-objects-data', port: 62_200, artifactDirectory: '/private/neutral/objects',
    // A 1Gi store gets fixed-capacity backing, as Local allocates it.
    fixedCapacityBacking: applicationLocalFixedCapacityBacking('/private/neutral', objects.id, 'darwin-apfs-sparseimage-1gi') }])
    .contribute(objects, []);
  expect(contribution.nodes.length).toBeGreaterThan(0);
});
