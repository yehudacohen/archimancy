import type { ApplicationGatewayNode, ApplicationProviderNode, ApplicationProviderPrivateRuntimeContract } from '@archimancy/core';
import { applicationRuntimeArtifactId, type ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { expect, it } from 'vitest';
import { compileLocalRuntimeWorkloadContributions } from '../src/selected-local-alchemy-plan.js';
import { resolveApplicationLocalPrivateConfiguration } from '../src/local-private-configuration.js';
import { localRuntimeWorkloadFixture } from './fixtures/local-runtime-workloads.js';
import { applicationWorkloadProviderNodeIds } from '../src/workload-provider-references.js';

it('projects selected private identity configuration only into the host with that exact semantic receiver', () => {
  const runtime: ApplicationProviderPrivateRuntimeContract = {
    apiVersion: 'archimancy.providerRuntime/v1alpha1', implementation: 'inert-external-identity',
    construct: { source: '() => { throw new Error("No constructor effects in this fixture"); }' },
    validate: { source: '() => { throw new Error("No validator effects in this fixture"); }' },
    credentials: [], postgres: [],
    configuration: [{ alias: 'issuer', reference: 'NEUTRAL_HOST_ISSUER', valueType: 'url', required: true }],
    isolation: { secretDelivery: 'readOnlyVolume', construction: 'selectedWorkloadOnly', publicContractExposure: 'none' },
  };
  const input = localRuntimeWorkloadFixture(undefined, undefined, {
    externalIdentity: true, externalIdentityRuntime: runtime, externalIdentityEnvironment: false,
  });
  const identity = input.plan.implementations.find(value => value.identity.provider.export === 'Identity.external');
  const provider = input.graph.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider');
  if (!identity || provider?.kind !== 'provider') throw new Error('Missing genuinely selected fixture identity');
  const host: ApplicationProviderNode = {
    id: 'provider.neutral-host', kind: 'provider', name: 'ApplicationHost', stability: 'experimental',
    interface: 'ApplicationHost', implementation: 'managed-application-host',
    config: { host: { kind: 'managed-application-host', port: 24342 } },
  };
  const unused: ApplicationProviderNode = { ...provider, id: 'provider.unused-qualified-identity',
    config: { ...provider.config, qualification: { name: 'unused' } } };
  const graph = { ...input.graph, nodes: [...input.graph.nodes, host, unused] };
  const artifact: ApplicationRuntimeArtifact = { ...input.artifact,
    nodeId: host.id, name: 'neutral-host', role: 'http', executionNodeIds: [provider.id] };
  const ports = [...input.ports, { artifactId: applicationRuntimeArtifactId(artifact), port: 24342 }];
  const consuming = { ...input, graph, artifacts: [...input.artifacts, artifact], ports };
  expect(() => compileLocalRuntimeWorkloadContributions(consuming)).toThrow('LOCAL_RUNTIME_WORKLOAD_PROVIDER_UNLOWERED');
  const proof = resolveApplicationLocalPrivateConfiguration(identity, { NEUTRAL_HOST_ISSUER: 'https://neutral.example.invalid/' });
  if (!proof) throw new Error('Missing genuine exact configuration proof');
  const workloads = compileLocalRuntimeWorkloadContributions({ ...consuming, privateConfiguration: [proof] });
  const hostProcess = workloads.processes.find(process => process.artifact.nodeId === host.id);
  const otherProcess = workloads.processes.find(process => process.artifact.nodeId === input.artifact.nodeId);
  expect(hostProcess?.configuration).toEqual([{ implementationId: identity.id,
    environmentName: 'NEUTRAL_HOST_ISSUER', value: 'https://neutral.example.invalid/', delivery: 'privateFile', valueType: 'url' }]);
  expect(hostProcess?.props.environmentNames).not.toContain('NEUTRAL_HOST_ISSUER');
  expect(otherProcess?.configuration ?? []).toEqual([]);
  expect(otherProcess?.props.environmentNames).not.toContain('NEUTRAL_HOST_ISSUER');
  // Removing receiver membership cannot project the value merely because the
  // selected provider/proof and an unused qualified catalog member still exist.
  const absent = { ...artifact, executionNodeIds: [] };
  const without = compileLocalRuntimeWorkloadContributions({ ...consuming,
    artifacts: [...input.artifacts, absent], privateConfiguration: [proof] });
  expect(without.processes.find(process => process.artifact.nodeId === host.id)?.configuration ?? []).toEqual([]);
});


it('identity-owned gateways refuse qualified-only and ambiguous identities without choosing a fallback', () => {
  const input = localRuntimeWorkloadFixture(undefined, undefined, { externalIdentity: true, externalIdentityEnvironment: false });
  const gateway = input.graph.nodes.find(node => node.kind === 'gateway');
  const identity = input.graph.nodes.find(node => node.kind === 'provider' && node.interface === 'IdentityProvider');
  if (gateway?.kind !== 'gateway' || identity?.kind !== 'provider') throw new Error('Missing genuine authored gateway/identity fixture');
  const receiver: ApplicationGatewayNode = { ...gateway, authenticationOrigin: 'identity-provider' };
  expect(applicationWorkloadProviderNodeIds(receiver, input.graph)).toContain(identity.id);
  expect(applicationWorkloadProviderNodeIds(gateway, input.graph)).not.toContain(identity.id);
  const named: ApplicationProviderNode = { ...identity, id: 'provider.neutral-qualified-identity',
    config: { ...identity.config, qualification: { name: 'browser' } } };
  expect(applicationWorkloadProviderNodeIds(receiver, { ...input.graph, nodes: [...input.graph.nodes, named] }))
    .not.toContain(named.id);
  const qualifiedOnly = { ...input.graph, nodes: input.graph.nodes.map(node => node.id === identity.id ? named : node) };
  expect(() => applicationWorkloadProviderNodeIds(receiver, qualifiedOnly))
    .toThrow('WORKLOAD_IDENTITY_PROVIDER_SELECTION_INVALID');
  const ambiguous: ApplicationProviderNode = { ...identity, id: 'provider.neutral-second-identity' };
  expect(() => applicationWorkloadProviderNodeIds(receiver, { ...input.graph, nodes: [...input.graph.nodes, ambiguous] }))
    .toThrow('WORKLOAD_IDENTITY_PROVIDER_SELECTION_INVALID');
});
