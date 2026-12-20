import { app, IdentityProvider } from '../../archimancy/src/index.js';
import type { ApplicationImplementationPlanNode } from '@archimancy/core';
import { expect, it } from 'vitest';
import { type ApplicationLocalOryAllocation, applicationLocalOryAllocationFromContribution, applicationLocalOryContributor,
  applicationLocalOryProvisioned, applicationLocalOryResourceIds, localOryHydraImage, localOryKratosImage } from '../src/local-ory-contribution.js';

const schema = JSON.stringify({ type: 'object', properties: { traits: { type: 'object' } } });

function selected(infrastructure: Record<string, unknown> = {}, spec: Record<string, unknown> = { hydra: {} }) {
  const application = app('inert-native-identity');
  const identity = IdentityProvider.from(async () => undefined, {
    authenticateOptional: async () => ({ state: 'absent' as const }),
    handle: async () => new Response('Not Found', { status: 404 }),
    ready: async () => undefined,
    // typecast: Controlled fixture values exercise exact admission and refusal of authored stack settings.
    infrastructure: { kind: 'ory', stack: 'identity', deletionPolicy: 'delete',
      spec: { name: 'inert-identity', namespace: 'inert-system', kratos: { identitySchema: schema }, ...spec }, ...infrastructure } as never,
  });
  application.provide(IdentityProvider, identity);
  application.profile('local', profile => profile.provide(IdentityProvider, identity));
  const plan = application.implementationPlan('local');
  const implementation = plan.implementations.find(value => value.identity.provider.export === 'IdentityProvider.from');
  if (!implementation) throw new Error('Missing selected identity implementation');
  const service = (name: string, image: string, port: number) => ({ image, containerName: `inert-identity-${name}`,
    volumeName: `inert-identity-${name}-data`, publicPort: port, adminPort: port + 1 });
  const allocation: ApplicationLocalOryAllocation = { implementationId: implementation.id,
    configurationDigest: implementation.identity.configurationDigest, context: 'inert-daemon',
    artifactDirectory: '/private/inert/identity-artifacts', kratos: service('kratos', localOryKratosImage, 62_000),
    ...(spec.hydra !== undefined ? { hydra: service('hydra', localOryHydraImage, 62_002) } : {}) };
  return { implementation, allocation };
}

it('makes a provisioned identity stack application-owned and leaves an unprovisioned one external', () => {
  expect(applicationLocalOryProvisioned(selected().implementation)).toBe(true);
  for (const external of [selected({ provision: false }).implementation, selected({ stack: 'platform' }).implementation]) {
    expect(applicationLocalOryProvisioned(external)).toBe(false);
    expect(external.lifecycle).toBe('external');
    expect(external.deploymentContributor).toBeUndefined();
  }
  // The callbacks still run in the application's workloads.
  expect(selected().implementation.callbackRuntime?.kind).toBe('captured-identity-callbacks');
});

it('migrates each service into its own volume before serving it, then waits for both admin ports', () => {
  const { implementation, allocation } = selected();
  const contribution = applicationLocalOryContributor([allocation]).contribute(implementation, []);
  expect(contribution.nodes.map(node => node.id)).toEqual(applicationLocalOryResourceIds(allocation));
  const byId = (suffix: string) => contribution.nodes.find(node => node.id === `${implementation.id}.${suffix}`);
  expect(byId('kratos')?.inputs).toMatchObject({ migrated: { nodeId: `${implementation.id}.kratos-migration` } });
  expect(byId('hydra')?.inputs).toMatchObject({ migrated: { nodeId: `${implementation.id}.hydra-migration` } });
  expect(byId('kratos-data')?.lifecycle.deletion).toBe('delete');
  expect(byId('ready')?.spec.configuration).toMatchObject({ readinessUrls: [
    'http://127.0.0.1:62001/health/ready', 'http://127.0.0.1:62003/health/ready'] });
  expect(JSON.stringify(contribution)).not.toMatch(/secret|password/iu);
  expect(applicationLocalOryAllocationFromContribution(implementation, contribution)).toEqual(allocation);
});

it('runs Kratos alone when no Hydra is declared, and keeps retained data when asked', () => {
  const { implementation, allocation } = selected({ deletionPolicy: 'retain' }, {});
  const contribution = applicationLocalOryContributor([allocation]).contribute(implementation, []);
  expect(contribution.nodes.map(node => node.id.slice(implementation.id.length + 1))).toEqual(['kratos-data', 'kratos-migration', 'kratos', 'ready']);
  expect(contribution.nodes[0]?.lifecycle.deletion).toBe('retain');
});

// typecast: Controlled fixture members exercise exact refusal of settings Local would otherwise drop.
it.each([
  ['Keto', { keto: {} }],
  ['Hydra settings', { hydra: { issuerUrl: 'https://issuer.invalid' } }],
  ['a Kratos public URL', { kratos: { identitySchema: schema, publicBaseUrl: 'https://identity.invalid' } }],
] as const)('refuses %s instead of dropping the authored contract', (_name, spec) => {
  const { implementation, allocation } = selected({}, { hydra: {}, ...spec });
  expect(() => applicationLocalOryContributor([{ ...allocation, hydra: allocation.hydra ?? {
    image: localOryHydraImage, containerName: 'inert-identity-hydra', volumeName: 'inert-identity-hydra-data', publicPort: 62_002, adminPort: 62_003 } }])
    .contribute(implementation, [])).toThrow('UNSUPPORTED');
});

it('refuses unpinned images, port collisions, duplicates and a changed contribution', () => {
  const { implementation, allocation } = selected();
  expect(() => applicationLocalOryContributor([{ ...allocation, kratos: { ...allocation.kratos, image: `oryd/kratos@sha256:${'a'.repeat(64)}` } }]))
    .toThrow('PHYSICAL_ALLOCATION_INVALID');
  expect(() => applicationLocalOryContributor([{ ...allocation, kratos: { ...allocation.kratos, adminPort: 62_002 } }]))
    .toThrow('PHYSICAL_ALLOCATION_INVALID');
  expect(() => applicationLocalOryContributor([allocation, allocation])).toThrow('ALLOCATION_DUPLICATE');
  const contribution = applicationLocalOryContributor([allocation]).contribute(implementation, []);
  // typecast: a mutated copy of the issued contribution is the refusal case.
  const changed = { ...contribution, edges: contribution.edges.slice(1) } as typeof contribution;
  expect(() => applicationLocalOryAllocationFromContribution(implementation, changed)).toThrow('NATIVE_CONTRIBUTION_INVALID');
  // typecast: a foreign digest is the refusal case.
  const foreign = { ...implementation, identity: { ...implementation.identity, configurationDigest: `sha256:${'b'.repeat(64)}` } } as ApplicationImplementationPlanNode;
  expect(() => applicationLocalOryContributor([allocation]).contribute(foreign, [])).toThrow('SELECTED_BINDING_INVALID');
});
