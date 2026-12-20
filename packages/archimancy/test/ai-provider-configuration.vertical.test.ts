// typecast-file-boundary: Invalid provider configuration fixtures erase input types to test runtime rejection.
import { AI, AIBackend, AIBackendCredential } from '@archimancy/ai';
import { applicationDeploymentGraphForImplementationPlan, applicationImplementationConfigurationValues } from '@archimancy/deployment-compiler';
import { applicationCapabilityImplementationMetadata } from '../src/application-capability-implementation.js';
import { describe, expect, it } from 'vitest';
import { app, applicationGraphFor, config, secret } from '../src/index.js';

describe('AI provider configuration bindings', () => {
  it('retains typed sources in a profile and resolves only its declared non-secret values', () => {
    const endpoint = config.env.url('QUALIFIED_AI_ENDPOINT');
    const model = config.env('QUALIFIED_AI_MODEL');
    const backend = AIBackend.openAICompatible('primary', { endpoint, model, allowInsecureHttp: true });
    expect(backend.endpoint).toEqual({ ...endpoint, urlProtocols: ['https:', 'http:'] });
    expect(endpoint).not.toHaveProperty('urlProtocols');
    expect(backend.model).toBe(model);
    const application = app('ai-binding-proof');
    const implementation = AI.envoy({ provision: false,
      versions: { envoyGateway: 'v1.10.0', aiGateway: 'v1.3.0', gatewayApi: 'v1.6.1' },
      models: { assistant: { fallback: 'disabled', backends: [backend] } },
    }).identified('local-inference');
    application.profile('development', profile => profile.provide(AI, implementation));
    const plan = application.implementationPlan('development');
    const graph = applicationGraphFor(application);
    if (!graph) throw new Error('Missing semantic graph');
    const declared = JSON.stringify(plan);
    expect(plan.implementations[0]?.configurationSources).toEqual([
      { kind: 'config', reference: 'QUALIFIED_AI_ENDPOINT', required: true },
      { kind: 'config', reference: 'QUALIFIED_AI_MODEL', required: true },
    ]);
    for (const selectedModel of ['local-model-a', 'local-model-b']) {
      const read: string[] = [];
      const configuration = applicationImplementationConfigurationValues(plan, reference => {
        read.push(reference);
        return reference === 'QUALIFIED_AI_ENDPOINT' ? 'http://127.0.0.1:8017/v1' : selectedModel;
      });
      expect(() => applicationDeploymentGraphForImplementationPlan(graph, plan, { configuration: {
        ...configuration, QUALIFIED_AI_ENDPOINT: 'file:///tmp/not-an-ai-provider',
      } })).toThrow('URL protocol forbidden by its provider');
      const physical = applicationDeploymentGraphForImplementationPlan(graph, plan, { configuration });
      const provider = physical.nodes.find(node => node.kind === 'provider' && node.interface === 'AI');
      expect(provider).toMatchObject({ implementation: 'envoy-ai-gateway', config: { ai: {
        provision: false, models: { assistant: { backends: [expect.objectContaining({
          endpoint: 'http://127.0.0.1:8017/v1', model: selectedModel,
        })] } },
      } } });
      expect(read).toEqual(['QUALIFIED_AI_ENDPOINT', 'QUALIFIED_AI_MODEL']);
      expect(JSON.stringify(plan)).toBe(declared);
    }
    expect(() => applicationDeploymentGraphForImplementationPlan(graph, plan, { configuration: {
      QUALIFIED_AI_ENDPOINT: 'http://127.0.0.1:8017/v1',
    } })).toThrow('Required application configuration QUALIFIED_AI_MODEL is not set.');
    expect(() => applicationDeploymentGraphForImplementationPlan(graph, plan, { configuration: {
      QUALIFIED_AI_MODEL: 'local-model',
    } })).toThrow('Required application configuration QUALIFIED_AI_ENDPOINT is not set.');
  });

  it('declares an external endpoint as a readiness-only member and keeps a provisioned gateway deployable', () => {
    const versions = { envoyGateway: 'v1.10.0', aiGateway: 'v1.3.0', gatewayApi: 'v1.6.1' };
    const models = { assistant: { fallback: 'disabled' as const, backends: [AIBackend.openAICompatible('hosted', { endpoint: 'https://models.example/v1', model: 'm' })] } };
    const application = app('ai-lifecycle-proof');
    application.profile('external', profile => profile.provide(AI, AI.envoy({ provision: false, versions, models }).identified('hosted')));
    application.profile('provisioned', profile => profile.provide(AI, AI.envoy({ provision: true, versions, models }).identified('gateway')));
    const [external] = application.implementationPlan('external').implementations;
    const [provisioned] = application.implementationPlan('provisioned').implementations;
    expect(external).toMatchObject({ lifecycle: 'external' });
    expect(external?.deploymentContributor).toBeUndefined();
    expect(provisioned).toMatchObject({ lifecycle: 'application', deploymentContributor: '@archimancy/deployment-typekro/providers/envoy-ai-gateway' });
  });

  it('binds the federation rule per profile and resolves it from non-secret configuration', () => {
    const federation = (rule: Parameters<typeof AIBackendCredential.anthropicWorkloadIdentityFederation>[0]['federationRuleId']) =>
      AIBackendCredential.anthropicWorkloadIdentityFederation({
        identityToken: { source: 'aws-sts', region: 'us-east-1' },
        federationRuleId: rule, organizationId: 'org-1', serviceAccountId: 'sa-1', workspaceId: 'ws-1',
      });
    expect(() => AIBackendCredential.workloadIdentityFederation({ ...federation('r'), audience: 'a', tokenEndpoint: 'http://insecure.invalid/t' } as never))
      .toThrow('HTTPS');
    expect(() => federation(' ')).toThrow('federationRuleId');
    const application = app('ai-federation-proof');
    const route = (rule: Parameters<typeof federation>[0]) => AI.envoy({ provision: false,
      versions: { envoyGateway: 'v1.10.0', aiGateway: 'v1.3.0', gatewayApi: 'v1.6.1' },
      models: { assistant: { fallback: 'disabled', backends: [AIBackend.openAICompatible('claude', {
        endpoint: 'https://api.anthropic.com/v1', model: 'claude-haiku-5-5', credentials: federation(rule),
      })] } },
    }).identified('federated-inference');
    application.profile('workstation', profile => profile.provide(AI, route(config.env('FEDERATION_RULE_ID'))));
    application.profile('cluster', profile => profile.provide(AI, route('rule-cluster')));
    const graph = applicationGraphFor(application);
    if (!graph) throw new Error('Missing semantic graph');
    const workstation = application.implementationPlan('workstation');
    expect(workstation.implementations[0]?.configurationSources).toEqual([
      { kind: 'config', reference: 'FEDERATION_RULE_ID', required: true },
    ]);
    const physical = applicationDeploymentGraphForImplementationPlan(graph, workstation, { configuration: { FEDERATION_RULE_ID: 'rule-workstation' } });
    expect(physical.nodes.find(node => node.kind === 'provider' && node.interface === 'AI')).toMatchObject({ config: { ai: { models: { assistant: { backends: [expect.objectContaining({
      credentials: expect.objectContaining({ kind: 'workloadIdentityFederation', federationRuleId: 'rule-workstation', shadowingEnvironment: ['ANTHROPIC_API_KEY'] }),
    })] } } } } });
    const cluster = applicationDeploymentGraphForImplementationPlan(graph, application.implementationPlan('cluster'), { configuration: {} });
    expect(JSON.stringify(cluster)).toContain('rule-cluster');
    expect(JSON.stringify(cluster)).not.toContain('rule-workstation');
  });

  it('preserves constructor identity and same-value sharing across default and qualified bindings', () => {
    const implementation = AI.deterministic({ fixture: { response: 'bounded fixture' } }).identified('local-inference');
    const application = app('ai-identity-proof');
    for (const name of ['development', 'renamed']) {
      application.profile(name, profile => {
        profile.provide(AI, implementation);
        profile.provide(AI.named('secondary'), implementation);
      });
    }
    const first = application.implementationPlan('development');
    const second = application.implementationPlan('renamed');
    expect(first.implementations).toHaveLength(1);
    expect(second.implementations[0]?.id).toBe(first.implementations[0]?.id);
    expect(first.implementations[0]?.identity.explicitName).toBe('local-inference');
    expect(first.implementations[0]?.identity.provider.export).toBe('AI.deterministic');
    expect(JSON.parse(JSON.stringify(implementation))).toEqual({
      kind: 'ai-deterministic', production: false, fixture: { response: 'bounded fixture' },
    });
    expect(applicationCapabilityImplementationMetadata({ ...implementation })).toBeUndefined();
    expect(() => implementation.identified('invalid name')).toThrow('stable lowercase identifier');
    expect(applicationCapabilityImplementationMetadata(implementation)?.maturity).toBe('experimental');
  });

  it('carries the HTTPS requirement in a bound endpoint without changing the caller source', () => {
    const endpoint = config.env.url('AI_ENDPOINT');
    const backend = AIBackend.openAICompatible('primary', { model: 'local-model', endpoint });
    expect(backend.endpoint).toEqual({ ...endpoint, urlProtocols: ['https:'] });
    expect(endpoint).not.toHaveProperty('urlProtocols');
    expect(AIBackend.openAICompatible('primary', { model: 'local-model', allowInsecureHttp: true,
      endpoint: { ...endpoint, urlProtocols: ['https:'] },
    }).endpoint).toEqual({ ...endpoint, urlProtocols: ['https:'] });
    expect(() => AIBackend.openAICompatible('primary', { model: 'local-model',
      endpoint: { ...endpoint, urlProtocols: ['http:'] },
    })).toThrow('constraints conflict');
  });

  it('rejects secret, optional, wrongly typed and malformed configuration in backend identity fields', () => {
    for (const model of [secret.env('AI_KEY'), config.env.integer('AI_MODEL'), config.env.optional('AI_MODEL'),
      { ...config.env('AI_MODEL'), reference: 'invalid-reference' }]) {
      expect(() => AIBackend.openAICompatible('primary', { model: model as never })).toThrow('model must not be empty');
    }
    for (const endpoint of [secret.env('AI_KEY'), config.env('AI_ENDPOINT'), config.env.optional('AI_ENDPOINT'),
      { ...config.env.url('AI_ENDPOINT'), source: 'ambient' }]) {
      expect(() => AIBackend.openAICompatible('primary', { model: 'local', endpoint: endpoint as never }))
        .toThrow('required typed URL config binding');
    }
    expect(() => AIBackend.openAICompatible('primary', { model: 'local', endpoint: 'http://127.0.0.1:8017' }))
      .toThrow('must use HTTPS');
  });
});
