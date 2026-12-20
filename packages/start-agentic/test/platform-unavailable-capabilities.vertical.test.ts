import { AI, AIBackend } from '@archimancy/ai';
import { app, applicationGraphFor, profileFragment } from '@archimancy/archimancy';
import { resolveApplicationCallableProviderRuntimeEnvironment } from '@archimancy/core';
import { applicationDeploymentGraphForImplementationPlan, compileApplicationDeploymentGraph, compileApplicationEksProductPlan } from '@archimancy/deployment-compiler';
import { deliverApplicationNotification } from '@archimancy/notifications/runtime';
import { commitResearchEvidence, listResearchEvidence } from '@archimancy/research/runtime';
import { searchApplicationWeb } from '@archimancy/web-search/runtime';
import { retrieveApplicationSource } from '@archimancy/web-search/source-runtime';
import { expect, it } from 'vitest';
import { neutralIdentity, neutralIdentityPlatformOutputs } from '../../deployment-compiler/test/fixtures/eks-product-spec.js';
import { agenticProfilesWith } from '../src/profiles.js';

function sharedPlatformBindings() {
  const tenant = { product: 'guestbook', environment: 'staging' };
  const fixture = neutralIdentityPlatformOutputs();
  const outputs = { ...fixture, services: { ...fixture.services,
    eventLog: { ...fixture.services.eventLog, tenants: [{
      ...tenant, credentialsPath: '/guestbook/staging/event-log', inboxPrefix: '_INBOX.guestbook.staging',
    }] },
    workflowEngine: { ...fixture.services.workflowEngine, tenants: [{ ...tenant, credentialsPath: '/guestbook/staging/workflow-engine' }] },
  } };
  // The platform supplies infrastructure only: no inference, email, payments, search or retrieval.
  return compileApplicationEksProductPlan(outputs, {
    ...tenant, databases: [{ id: 'primary' }], identity: neutralIdentity, uses: { eventLog: 'jetstream', workflowEngine: 'hatchet' },
    objects: { bucket: 'objects-alpha' },
  }).bindings;
}

const optionalServices = [
  ['AI', 'provider.ai.v1alpha1.inference', 'ai-disabled'],
  ['NotificationDelivery', 'provider.notification-delivery.v1alpha1.transactional', 'disabled'],
  ['PaymentProvider', 'provider.payment-provider.v1alpha1.primary', 'disabled'],
  ['WebSearch', 'provider.web-search.v1alpha1.research', 'disabled'],
  ['SourceRetriever', 'provider.source-retriever.v1alpha1.research', 'disabled'],
  ['ResearchEvidence', 'provider.research-evidence.v1alpha1.research', 'disabled'],
  ['Observability', 'provider.observability.v1alpha1.primary', 'disabled'],
] as const;

// typecast-boundary: the disabled providers refuse before reading a request, so the refusal calls pass minimal inputs.
it('plans a shared-platform deployment that supplies no optional feature services and refuses their calls', async () => {
  const bindings = sharedPlatformBindings();
  const application = app('guestbook', { namespace: bindings.namespace });
  application.include(agenticProfilesWith({ platform: { bindings } }));
  const plan = application.implementationPlan('aws-platform');
  for (const [capability, , kind] of optionalServices) {
    const rows = plan.implementations.filter(row => row.identity.capability.interface === `${capability}@v1alpha1`);
    expect(rows.length, capability).toBeGreaterThan(0);
    for (const row of rows) {
      expect(row, capability).toMatchObject({ lifecycle: 'application', configuration: { kind } });
      expect(row.deploymentContributor, capability).toBeUndefined();
    }
  }
  const authored = applicationGraphFor(application.composition);
  if (!authored) throw new Error('Expected the authored application graph.');
  const selected = applicationDeploymentGraphForImplementationPlan(authored, plan);
  const compiled = compileApplicationDeploymentGraph({
    graph: selected, implementationPlan: plan,
    sourceGraphDigest: `sha256:${'1'.repeat(64)}`, compilerVersion: '0.1.0',
    identity: {
      connection: { provider: 'kubernetes', cluster: 'neutral', digest: `sha256:${'0'.repeat(64)}` },
      application: 'guestbook', controlPlaneNamespace: bindings.namespace, instance: 'staging', profile: 'aws-platform',
    },
    strategy: 'direct', installationSpec: {}, artifacts: [], externallyOwnedNamespaces: [bindings.namespace],
  });
  // Nothing is created outside the product namespace (no telemetry backend of its own).
  expect(compiled.graph.nodes.filter(node => node.scope.namespace && node.scope.namespace !== bindings.namespace)).toEqual([]);
  // No disabled service contributes a gateway, route, credential or other deployment node.
  for (const [, providerId] of optionalServices) {
    expect(compiled.graph.nodes.filter(node => node.id.includes(providerId)), providerId).toEqual([]);
  }
  const inference = selected.nodes.find(node => node.kind === 'provider' && node.id === 'provider.ai.v1alpha1.inference');
  expect(inference).toMatchObject({ implementation: 'ai-disabled', config: { ai: { kind: 'ai-disabled' } } });
  const environment = new Map(resolveApplicationCallableProviderRuntimeEnvironment(
    selected.nodes.flatMap(node => node.kind === 'provider' && optionalServices.some(([, id]) => id === node.id) ? [node] : []),
    { target: 'kubernetes', namespace: bindings.namespace },
  ).map(entry => [entry.name, entry.source]));
  for (const name of ['ARCHIMANCY_NOTIFICATION_DELIVERY_KIND', 'ARCHIMANCY_PAYMENT_PROVIDER_KIND', 'ARCHIMANCY_WEB_SEARCH_KIND', 'ARCHIMANCY_SOURCE_RETRIEVER_KIND', 'ARCHIMANCY_RESEARCH_EVIDENCE_KIND']) {
    expect(environment.get(name), name).toEqual({ kind: 'value', value: 'disabled' });
  }

  const refusal = (code: string) => ({ name: 'ApplicationRequestError', status: 409, code });
  await expect(searchApplicationWeb({ query: 'neutral', limit: 1, admissionId: 'a', idempotencyKey: 'k' } as never,
    { ARCHIMANCY_WEB_SEARCH_KIND: 'disabled' })).rejects.toMatchObject(refusal('web_search_unavailable'));
  await expect(retrieveApplicationSource({ url: 'https://example.test/', retrievalId: 'r', idempotencyKey: 'k' } as never,
    { ARCHIMANCY_SOURCE_RETRIEVER_KIND: 'disabled' })).rejects.toMatchObject(refusal('source_retrieval_unavailable'));
  await expect(commitResearchEvidence({} as never, { ARCHIMANCY_RESEARCH_EVIDENCE_KIND: 'disabled' }))
    .rejects.toMatchObject(refusal('research_evidence_unavailable'));
  await expect(listResearchEvidence({} as never, { ARCHIMANCY_RESEARCH_EVIDENCE_KIND: 'disabled' }))
    .rejects.toMatchObject(refusal('research_evidence_unavailable'));
  await expect(deliverApplicationNotification({} as never, { ARCHIMANCY_NOTIFICATION_DELIVERY_KIND: 'disabled' }))
    .rejects.toMatchObject(refusal('notifications_unavailable'));
});

it('keeps a product fragment binding in place of the shared-platform default', () => {
  const bindings = sharedPlatformBindings();
  const application = app('guestbook', { namespace: bindings.namespace });
  const inference = AI.envoy({ provision: false, versions: { envoyGateway: 'v1.10.0', aiGateway: 'v1.3.0', gatewayApi: 'v1.6.1' },
    models: { assistant: { fallback: 'disabled', backends: [AIBackend.openAICompatible('primary', {
      model: 'neutral-model', endpoint: 'https://inference.example.test/v1' })] } } });
  const fragment = profileFragment('neutral.platform-inference.v1', profile => profile.provide(AI.named('inference'), inference));
  application.include(agenticProfilesWith({ platform: { bindings }, assemblyProfileFragments: { 'aws-platform': [fragment] } }));
  const rows = application.implementationPlan('aws-platform').implementations
    .filter(row => row.identity.capability.interface === 'AI@v1alpha1');
  expect(rows.map(row => row.configuration)).toEqual(expect.arrayContaining([
    expect.objectContaining({ kind: 'envoy-ai-gateway' }),
    expect.objectContaining({ kind: 'ai-disabled' }),
  ]));
});
