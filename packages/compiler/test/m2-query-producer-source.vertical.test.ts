// Cheap structural guard for the maintained neutral producer fixture. This is
// not isolated discovery, full compilation, emitted closure or M2 qualification.
import { validateApplicationGraph } from '@archimancy/core';
import { applicationImplementationConfigurationValues, applicationImplementationGraphSelection, applicationImplementationRuntimeConnections } from '@archimancy/deployment-compiler';
import { expect, it } from 'vitest';
import { applicationGraphWithEntrypointPublicSurface } from '../src/application-facade/public-surface.js';
import { generatedApplicationFetchGatewayModules } from '../src/application-fetch-gateway/index.js';
import { applicationGraphWithInferredApplicationHost } from '../src/application-host/index.js';
import { applicationGraphWithIdentityEvidenceAuthority } from '../src/application-identity-evidence.js';
import { captureDiscoveredApplicationProfileAuthority, inheritApplicationProfileAuthority, inheritSelectedApplicationAssemblyProfileAuthority } from '../src/application-profile-authority.js';
import { applicationGraphWithRuntimeAuthorityDependencies } from '../src/application-runtime-authority-dependencies.js';
import { applicationGraphForComposition, applicationImplementationPlansForComposition } from '../src/pipeline/application-artifacts.js';
import { neutralQueryProducerRequirements } from './fixtures/m2-query-producer-lowering.js';
import { composition } from './fixtures/m2-query-gateway-source-update.js';

it('keeps the neutral real-producer fixture structurally valid before a claimed compiler run', () => {
  const graph = applicationGraphForComposition(composition), plans = applicationImplementationPlansForComposition(composition);
  const plan = plans?.plans.find(value => value.profile.id === 'local');
  if (!graph || !plan) throw new Error('NEUTRAL_M2_AUTHORED_GRAPH_MISSING');
  const configuration = applicationImplementationConfigurationValues(plan, () => undefined);
  const selected = applicationImplementationGraphSelection(graph, plan, { configuration, materializeRuntimeConnections: true });
  expect(validateApplicationGraph(selected.graph)).toEqual([]);
  expect(selected.graph.nodes.filter(node => node.kind === 'query').map(node => [node.name, node.version])).toEqual([['records.alpha', 'v1'], ['records.beta', 'v1']]);
});

// The entrypoint exports only its composition, not operations/models. Exercise
// the same pure planning transforms as the compiler, but not emission/bundling.
it('plans the neutral selected host through the actual connection and authority transforms before emission', async () => {
  const graph = applicationGraphForComposition(composition), plans = applicationImplementationPlansForComposition(composition);
  const plan = plans?.plans.find(value => value.profile.id === 'local');
  if (!graph || !plan || !plans) throw new Error('NEUTRAL_M2_AUTHORED_GRAPH_MISSING');
  captureDiscoveredApplicationProfileAuthority(graph);
  const configuration = applicationImplementationConfigurationValues(plan, () => undefined);
  const selected = applicationImplementationGraphSelection(graph, plan, { configuration, materializeRuntimeConnections: true });
  expect(() => applicationImplementationRuntimeConnections(graph, plan)).not.toThrow();
  inheritSelectedApplicationAssemblyProfileAuthority(graph, selected.graph, plan.profile.id, plans.plans.map(value => value.profile.id),
    selected.bindings.map(binding => {
      const member = plan.implementations.find(value => value.id === binding.implementationId);
      if (!member) throw new Error('NEUTRAL_M2_SELECTED_MEMBER_MISSING');
      return { providerNodeId: binding.providerNodeId, bindingId: binding.bindingId, implementationId: binding.implementationId,
        profileDigest: plan.profile.digest, configurationDigest: member.identity.configurationDigest };
    }), plan);
  const inferred = await applicationGraphWithInferredApplicationHost(selected.graph, new URL('./fixtures/m2-query-gateway-source-update.ts', import.meta.url).pathname);
  expect(inferred).toBe(selected.graph); // Explicit host means no captured-web inference.
  const published = applicationGraphWithEntrypointPublicSurface(inferred, { operationIds: [], modelNames: [], hosted: true });
  inheritApplicationProfileAuthority(inferred, published);
  const identity = applicationGraphWithIdentityEvidenceAuthority(published);
  inheritApplicationProfileAuthority(published, identity);
  const runtime = applicationGraphWithRuntimeAuthorityDependencies(identity);
  inheritApplicationProfileAuthority(identity, runtime);
  expect(validateApplicationGraph(runtime)).toEqual([]);
  const host = runtime.nodes.find(value => value.kind === 'provider' && value.interface === 'ApplicationHost');
  if (!host) throw new Error('NEUTRAL_M2_HOST_MISSING');
  const modules = generatedApplicationFetchGatewayModules(runtime, { localDevelopmentSchedules: false, executionTarget: 'local',
    nativeCredentialArtifact: { role: 'http', nodeId: host.id } });
  expect(modules?.entrypoint).toBe('gateway.generated.ts');
});

it('uses a maintained owned EventLog contribution for the fixture’s generated model-command processors', () => {
  const plans = applicationImplementationPlansForComposition(composition);
  const plan = plans?.plans.find(value => value.profile.id === 'local');
  if (!plan) throw new Error('NEUTRAL_M2_SELECTED_PLAN_MISSING');
  const events = plan.implementations.filter(member => member.identity.provider.export === 'EventLog.jetStream');
  expect(events).toHaveLength(1);
  expect(events[0]).toMatchObject({ lifecycle: 'application', deploymentContributor: '@archimancy/deployment-compiler/providers/nats-jetstream' });
  const requirements = neutralQueryProducerRequirements(plan, '/private/tmp/neutral-query-physical-fixture');
  const nodes = requirements.artifact.contributions.flatMap(value => value.contribution.nodes);
  expect(nodes.some(node => node.kind === 'externalProvider' && node.spec.resourceType === 'alchemy/Docker/Container' && node.provider.implementation === 'alchemy-docker-jetstream')).toBe(true);
  expect(nodes.some(node => node.kind === 'externalProvider' && node.spec.resourceType === 'alchemy/Docker/Volume' && node.provider.implementation === 'alchemy-docker-jetstream')).toBe(true);
});

it('selects the same deny-all identity callback through the actual Local profile for the host', () => {
  const plans = applicationImplementationPlansForComposition(composition);
  const plan = plans?.plans.find(value => value.profile.id === 'local');
  if (!plan) throw new Error('NEUTRAL_M2_SELECTED_PLAN_MISSING');
  const identity = plan.implementations.filter(member => member.identity.provider.export === 'IdentityProvider.from');
  expect(identity).toHaveLength(1);
  expect(identity[0]).toMatchObject({ lifecycle: 'external', runtimeAdapter: '@archimancy/compiler',
    callbackRuntime: { kind: 'captured-identity-callbacks', callbacks: [
      { operation: 'authenticate' }, { operation: 'authenticateOptional' }, { operation: 'handle' }, { operation: 'ready' },
    ] } });
});
