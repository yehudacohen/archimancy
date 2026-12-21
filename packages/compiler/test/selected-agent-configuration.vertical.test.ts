// typecast-file-boundary: Negative graph fixtures deliberately alter compiler-owned portable input.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { AI, AIBackendCredential, AIBackend } from '@archimancy/ai';
import { app, applicationGraphFor, config, EventLog, IdentityProvider, postgres, trustedContext } from '@archimancy/archimancy';
import { type } from '@archimancy/archimancy/dsl';
import { applicationConversations } from '@archimancy/conversations';
import { applicationDeploymentGraphForImplementationPlan } from '@archimancy/deployment-compiler';
import { materializeInstallationValue } from '@archimancy/deployment-compiler/installation-materialization';
import { digestApplicationDeploymentValue, type DeploymentJsonObject } from '@archimancy/deployment-contract';
import { afterEach, describe, expect, it } from 'vitest';
import { emitGeneratedApplicationAgents } from '../src/application-agents/index.js';
import { selectedAgentConfiguration } from '../src/application-agents/selected-configuration.js';
import { compileTypeKroComposition } from '../src/pipeline/index.js';

const directories: string[] = [];
afterEach(async () => { await Promise.all(directories.splice(0).map(path => rm(path, { recursive: true, force: true }))); });

function fixture(credentials?: unknown, provision = false, disabled = false) {
  const application = app('selected-agent-proof', { namespace: 'selected-agent-proof' });
  application.provide(AI, AI.deterministic({ fixture: { response: 'unused' } }));
  application.provide(IdentityProvider, IdentityProvider.deterministic({ mode: 'starter', application: 'selected-agent-proof', subject: 'test', audience: ['selected-agent-proof'], catalogRevision: 'test', authorityRevision: 'test' }));
  application.provide(EventLog, EventLog.jetStream({ name: 'selected-agent-events', provision: false, servers: ['nats://events.example.test:4222'] }));
  const backend = AIBackend.openAICompatible('primary', {
    model: config.env('MODEL'), endpoint: config.env.url('ENDPOINT'), allowInsecureHttp: true,
    ...(credentials === undefined ? {} : { credentials: credentials as never }),
  });
  application.profile('local', profile => profile.provide(AI, disabled ? AI.disabled() : AI.envoy({ provision,
    versions: { envoyGateway: 'v1.10.0', aiGateway: 'v1.3.0', gatewayApi: 'v1.6.1' },
    models: { assistant: { fallback: 'disabled', backends: [backend] } },
  })));
  application.profile('unused', profile => profile.provide(AI, AI.deterministic({ fixture: { response: 'UNSELECTED_SENTINEL' } })));
  const database = application.database.postgres('application', {
    schema: { applicationConversations }, migrations: { path: './drizzle' },
    access: postgres.rls({
      context: trustedContext('principalScope', { schema: type('string') }),
      column: 'principalScope',
      setting: 'archimancy.context.agentConversationScope',
    }),
  });
  const Conversation = application.model(applicationConversations, { name: 'Conversation', database });
  const identity = application.serviceIdentity('assistant');
  identity.can(Conversation.create);
  application.gateway('tools', { commands: [Conversation.create], authorizeCommand: async () => true,
    deployment: { namespace: 'selected-agent-proof', cursorSecret: { name: 'cursor', key: 'key' } },
  });
  application.agent('assistant', {
    identity, model: AI.model('assistant', { capabilities: [AI.chat] }),
    instructions: 'Answer the question.', tools: [Conversation.create],
  }, async (request, context) => ({ threadId: request.threadId, runId: context.runId }));
  const source = applicationGraphFor(application.composition);
  if (!source) throw new Error('Missing authored graph');
  const input = { credentialProjection: 'kubernetes' as const, graph: source, plan: application.implementationPlan('local'), configuration: { MODEL: 'synthetic-local-model', ENDPOINT: 'http://127.0.0.1:8017/v1' } };
  const graph = applicationDeploymentGraphForImplementationPlan(source, input.plan, { configuration: input.configuration });
  const agent = graph.nodes.find(node => node.kind === 'aiAgent');
  const provider = agent?.kind === 'aiAgent'
    ? graph.nodes.find(node => node.kind === 'provider' && node.id === agent.inference.nodeId)
    : undefined;
  if (agent?.kind !== 'aiAgent' || provider?.kind !== 'provider') throw new Error('Missing agent/provider');
  return { input, graph, agent, provider };
}

function retainedPolicyFixture() {
  const application = app('selected-agent-retained-policy', {
    namespace: 'selected-agent-retained-policy',
    spec: type({ profile: "'local' | 'unused'" }),
    status: type({ ready: 'boolean' }),
  });
  const inference = AI.named('inference');
  application.provide(IdentityProvider, IdentityProvider.deterministic({ mode: 'starter', application: 'selected-agent-retained-policy', subject: 'test', audience: ['selected-agent-retained-policy'], catalogRevision: 'test', authorityRevision: 'test' }));
  application.provide(EventLog, EventLog.jetStream({ name: 'retained-agent-events', provision: false, servers: ['nats://events.example.test:4222'] }));
  const selectedBackend = AIBackend.openAICompatible('selected-local', {
    model: config.env('MODEL'), endpoint: config.env.url('ENDPOINT'), allowInsecureHttp: true,
  });
  application.profile(application.installation.spec, 'profile')
    .provide(inference)
    .local(() => AI.envoy({ provision: false,
      versions: { envoyGateway: 'v1.10.0', aiGateway: 'v1.3.0', gatewayApi: 'v1.6.1' },
      models: { assistant: { fallback: 'disabled', backends: [AIBackend.openAICompatible('retained-local', {
        model: config.env('RETAINED_MODEL'), endpoint: config.env.url('RETAINED_ENDPOINT'), allowInsecureHttp: true,
      })] } },
    }))
    .unused(() => AI.deterministic({ fixture: { response: 'RETAINED_UNUSED_SENTINEL' } }))
    .exhaustive();
  application.profile('local', profile => profile.provide(inference, AI.envoy({ provision: false,
    versions: { envoyGateway: 'v1.10.0', aiGateway: 'v1.3.0', gatewayApi: 'v1.6.1' },
    models: { assistant: { fallback: 'disabled', backends: [selectedBackend] } },
  })));
  application.profile('unused', profile => profile.provide(inference, AI.deterministic({ fixture: { response: 'UNSELECTED_SENTINEL' } })));
  const database = application.database.postgres('application', {
    schema: { applicationConversations }, migrations: { path: './drizzle' },
    access: postgres.rls({
      context: trustedContext('principalScope', { schema: type('string') }),
      column: 'principalScope',
      setting: 'archimancy.context.agentConversationScope',
    }),
  });
  const Conversation = application.model(applicationConversations, { name: 'Conversation', database });
  const identity = application.serviceIdentity('assistant');
  identity.can(Conversation.create);
  application.gateway('tools', { commands: [Conversation.create], authorizeCommand: async () => true,
    deployment: { namespace: 'selected-agent-retained-policy', cursorSecret: { name: 'cursor', key: 'key' } },
  });
  application.agent('assistant', {
    identity, model: AI.model('assistant', { capabilities: [AI.chat], inference }),
    instructions: 'Answer the question.', tools: [Conversation.create],
  }, async (request, context) => ({ threadId: request.threadId, runId: context.runId }));
  const source = applicationGraphFor(application.composition);
  if (!source) throw new Error('Missing retained-policy authored graph');
  const input = { credentialProjection: 'kubernetes' as const, graph: source, plan: application.implementationPlan('local'), configuration: { MODEL: 'synthetic-local-model', ENDPOINT: 'http://127.0.0.1:8017/v1' } };
  const graph = applicationDeploymentGraphForImplementationPlan(source, input.plan, { configuration: input.configuration });
  const agent = graph.nodes.find(node => node.kind === 'aiAgent');
  const provider = agent?.kind === 'aiAgent'
    ? graph.nodes.find(node => node.kind === 'provider' && node.id === agent.inference.nodeId)
    : undefined;
  if (agent?.kind !== 'aiAgent' || provider?.kind !== 'provider') throw new Error('Missing retained-policy agent/provider');
  return { input, graph, agent, provider };
}

describe('selected agent canonical configuration', () => {
  it('materializes installation-bound provider configuration before provenance comparison', () => {
    const f = fixture();
    const implementation = f.input.plan.implementations.find((entry) => entry.id === f.input.plan.bindings[0]?.implementation);
    if (!implementation) throw new Error('Missing selected implementation');
    const installationBound = (value: unknown): unknown => {
      if (Array.isArray(value)) return value.map(installationBound);
      if (!value || typeof value !== 'object') return value;
      const object = value as Record<string, unknown>;
      if (object.apiVersion === 'archimancy.configurationBinding/v1alpha1' && object.kind === 'config') {
        if (object.reference === 'MODEL') return '${schema.spec.providers.inference.model}';
        if (object.reference === 'ENDPOINT') return '${schema.spec.providers.inference.endpoint}';
      }
      return Object.fromEntries(Object.entries(object).map(([key, entry]) => [key, installationBound(entry)]));
    };
    const plan = {
      ...f.input.plan,
      implementations: f.input.plan.implementations.map((entry) => entry.id === implementation.id
        ? { ...entry, configuration: installationBound(entry.configuration) as typeof entry.configuration }
        : entry),
    };
    const materializedImpl = materializeInstallationValue(
      installationBound(implementation.configuration) as DeploymentJsonObject,
      { providers: { inference: { model: 'synthetic-local-model', endpoint: 'http://127.0.0.1:8017/v1' } } },
    );
    const materializedDigest = digestApplicationDeploymentValue(materializedImpl);
    const provider: typeof f.provider = {
      ...f.provider,
      config: {
        ...f.provider.config,
        assemblyBinding: {
          ...(f.provider.config?.assemblyBinding as Record<string, unknown>),
          configurationDigest: materializedDigest,
        },
      },
    };
    const input = {
      ...f.input,
      plan,
      installationSpec: { providers: { inference: { model: 'synthetic-local-model', endpoint: 'http://127.0.0.1:8017/v1' } } },
    };
    const graph: typeof f.graph = {
      ...f.graph,
      nodes: f.graph.nodes.map((node) => node.id === provider.id ? provider : node),
    };
    const before = JSON.stringify(input);
    expect(selectedAgentConfiguration(graph, f.agent, provider, input)).toMatchObject({ profile: 'local' });
    expect(JSON.stringify(input)).toBe(before);
  });

  it('validates selected configuration and retains plan correspondence', () => {
    const f = fixture();
    expect(selectedAgentConfiguration(f.graph, f.agent, f.provider, f.input)).toMatchObject({
      profile: 'local', providerNodeId: f.provider.id, credential: false, planDigest: expect.stringMatching(/^sha256:[a-f0-9]{64}$/),
    });
    expect(JSON.stringify(f.graph)).not.toContain('UNSELECTED_SENTINEL');
  });
  it('validates active concrete AI configuration separately from retained canonical profile policy', () => {
    const f = retainedPolicyFixture();
    const before = JSON.stringify(f.input);
    const selected = selectedAgentConfiguration(f.graph, f.agent, f.provider, f.input);
    expect(selected).toMatchObject({ profile: 'local', providerNodeId: f.provider.id, credential: false });
    expect(f.provider.config?.ai).toMatchObject({
      kind: 'envoy-ai-gateway',
      models: { assistant: { backends: [{ model: 'synthetic-local-model', endpoint: 'http://127.0.0.1:8017/v1' }] } },
    });
    expect(JSON.stringify(f.provider.config?.profile)).toContain('archimancy.configurationBinding/v1alpha1');
    expect(JSON.stringify(f.provider.config?.profile)).toContain('RETAINED_MODEL');
    expect(JSON.stringify(f.input)).toBe(before);
  });
  it('accepts a concrete managed Envoy binding while retaining the managed gateway boundary', async () => {
    const f = fixture({ apiVersion: 'v1', kind: 'Secret', name: 'inference', key: 'apiKey' }, true);
    expect(selectedAgentConfiguration(f.graph, f.agent, f.provider, f.input)).toMatchObject({
      profile: 'local', providerNodeId: f.provider.id, credential: false,
    });
    const outDir = await mkdtemp(join(tmpdir(), 'selected-agent-managed-')); directories.push(outDir);
    const [artifact] = await emitGeneratedApplicationAgents({ graph: f.graph, selectedImplementation: f.input, outDir, entrypoint: import.meta.filename });
    if (!artifact) throw new Error('Missing artifact');
    const source = await readFile(join(dirname(artifact.sourcePath), 'agent.generated.ts'), 'utf8');
    expect(source).toContain("requiredEnv('ARCHIMANCY_AI_GATEWAY_MANAGED_URL')");
    expect(source).not.toContain("requiredEnv('ARCHIMANCY_AI_GATEWAY_API_KEY')");
    expect(JSON.stringify(artifact.resources)).not.toContain('ARCHIMANCY_AI_GATEWAY_API_KEY');
    const serializedContract = source.match(/^const contract = (.+);$/m)?.[1];
    if (!serializedContract) throw new Error('Missing generated agent contract');
    const hoistedJson = [...source.matchAll(/^const __archimancyJson\d+ = .+;$/gm)].map(match => match[0]).join('\n');
    expect(runInNewContext(`${hoistedJson}\n(${serializedContract})`)).toMatchObject({
      provider: { models: { assistant: { backends: [{ allowInsecureHttp: true }] } } },
    });
  }, 60_000);
  it('emits an agent on a deployment without inference that refuses model calls before any attempt', async () => {
    const f = fixture(undefined, false, true);
    expect(f.provider.config?.ai).toEqual({ kind: 'ai-disabled', production: true });
    expect(selectedAgentConfiguration(f.graph, f.agent, f.provider, f.input)).toMatchObject({ profile: 'local', credential: false });
    const outDir = await mkdtemp(join(tmpdir(), 'selected-agent-disabled-')); directories.push(outDir);
    const [artifact] = await emitGeneratedApplicationAgents({ graph: f.graph, selectedImplementation: f.input, outDir, entrypoint: import.meta.filename });
    if (!artifact) throw new Error('Missing artifact');
    const source = await readFile(join(dirname(artifact.sourcePath), 'agent.generated.ts'), 'utf8');
    expect(source).toContain("selectedProvider.kind === 'ai-disabled'");
    expect(JSON.stringify(artifact.resources)).not.toContain('ARCHIMANCY_AI_GATEWAY');
    const serializedContract = source.match(/^const contract = (.+);$/m)?.[1];
    if (!serializedContract) throw new Error('Missing generated agent contract');
    const hoistedJson = [...source.matchAll(/^const __archimancyJson\d+ = .+;$/gm)].map(match => match[0]).join('\n');
    expect(runInNewContext(`${hoistedJson}\n(${serializedContract})`)).toMatchObject({ route: { route: 'disabled/assistant', providerClass: 'disabled' } });
  }, 60_000);
  it('rejects foreign application and changed selected configuration', () => {
    const f = fixture();
    expect(() => selectedAgentConfiguration(f.graph, f.agent, f.provider, { ...f.input, plan: { ...f.input.plan, application: 'foreign' } })).toThrow('belongs to');
    expect(() => selectedAgentConfiguration(f.graph, f.agent, f.provider, { ...f.input, configuration: { ...f.input.configuration, MODEL: 'different' } })).toThrow('provenance');
    expect(() => selectedAgentConfiguration(f.graph, f.agent, f.provider, { ...f.input, configuration: {} })).toThrow('Required application configuration');
  });
  it('rejects unresolved selectors and unsupported credential projection', () => {
    const f = fixture();
    const changed = structuredClone(f.graph);
    const provider = changed.nodes.find(node => node.id === f.provider.id);
    if (provider?.kind !== 'provider') throw new Error('Missing provider');
    Object.assign(provider, { config: { ai: { kind: 'application-provider-selection' } } });
    expect(() => selectedAgentConfiguration(changed, f.agent, provider, f.input)).toThrow('unresolved');
    const crossNamespace = fixture({ apiVersion: 'v1', kind: 'Secret', name: 'inference', key: 'apiKey', namespace: 'foreign' });
    expect(() => selectedAgentConfiguration(crossNamespace.graph, crossNamespace.agent, crossNamespace.provider, crossNamespace.input)).toThrow('same-namespace');
  });
  it('rejects undeclared credential forms and changed inference ownership', () => {
    expect(() => {
      const f = fixture({ kind: 'secret', source: 'environment', reference: 'UNADMITTED_SECRET_SENTINEL', required: true });
      selectedAgentConfiguration(f.graph, f.agent, f.provider, f.input);
    }).toThrow();
    const f = fixture();
    expect(() => selectedAgentConfiguration(f.graph, { ...f.agent, inference: { ...f.agent.inference, nodeId: 'foreign' } }, f.provider, f.input)).toThrow('inference provenance');
    const changed = structuredClone(f.graph);
    const provider = changed.nodes.find(node => node.id === f.provider.id);
    if (provider?.kind !== 'provider') throw new Error('Missing provider');
    let reads = 0;
    Object.defineProperty(provider.config, 'unexpected', { enumerable: true, get() { reads++; return 'SECRET_SENTINEL'; } });
    expect(() => selectedAgentConfiguration(changed, f.agent, provider, f.input)).toThrow('own data');
    expect(reads).toBe(0);
  });
  it('rejects an execution ai accessor before the actual emitter reads it', async () => {
    const f = fixture();
    const original = f.provider.config?.ai;
    let reads = 0;
    Object.defineProperty(f.provider.config, 'ai', { enumerable: true, get() { reads++; return original; } });
    const outDir = await mkdtemp(join(tmpdir(), 'selected-agent-accessor-')); directories.push(outDir);
    await expect(emitGeneratedApplicationAgents({ graph: f.graph, selectedImplementation: f.input,
      outDir, entrypoint: import.meta.filename })).rejects.toThrow('own data');
    expect(reads).toBe(0);
  });
  it('retains representable same-namespace named Secret authority', () => {
    const f = fixture({ apiVersion: 'v1', kind: 'Secret', name: 'inference', key: 'apiKey' });
    expect(selectedAgentConfiguration(f.graph, f.agent, f.provider, f.input).credential).toBe(true);
  });
  it('emits only the declared named Secret and rejects an unsupported host', async () => {
    const f = fixture({ apiVersion: 'v1', kind: 'Secret', name: 'inference', key: 'apiKey' });
    const { credentialProjection: _projection, ...unsupported } = f.input;
    expect(() => selectedAgentConfiguration(f.graph, f.agent, f.provider, unsupported)).toThrow('host projection');
    const outDir = await mkdtemp(join(tmpdir(), 'selected-agent-secret-')); directories.push(outDir);
    const [artifact] = await emitGeneratedApplicationAgents({ graph: f.graph, selectedImplementation: f.input, outDir, entrypoint: import.meta.filename });
    if (!artifact) throw new Error('Missing artifact');
    const source = await readFile(join(dirname(artifact.sourcePath), 'agent.generated.ts'), 'utf8');
    expect(source).toContain("apiKey: requiredEnv('ARCHIMANCY_AI_GATEWAY_API_KEY')");
    expect(source).not.toContain('process.env.ARCHIMANCY_AI_GATEWAY_API_KEY');
    expect(JSON.stringify(artifact.resources)).toContain('"secretKeyRef":{"name":"inference","key":"apiKey","optional":false}');
  }, 60_000);
  const federated = (overrides: Record<string, unknown> = {}) => AIBackendCredential.anthropicWorkloadIdentityFederation({
    identityToken: { source: 'aws-sts', region: 'us-east-1' },
    federationRuleId: 'rule-1', organizationId: 'org-1', serviceAccountId: 'sa-1', workspaceId: 'ws-1', ...overrides,
  });
  it('selects a federated credential with no Secret projection', () => {
    const f = fixture(federated());
    const { credentialProjection: _projection, ...noSecretHost } = f.input;
    expect(selectedAgentConfiguration(f.graph, f.agent, f.provider, noSecretHost))
      .toMatchObject({ credential: false, federation: { identityTokenSource: 'aws-sts' } });
  });
  it('refuses a federated credential with an unknown identity token source or a missing identifier', () => {
    const unknown = fixture({ ...federated(), identityToken: { source: 'gcp-metadata' } });
    expect(() => selectedAgentConfiguration(unknown.graph, unknown.agent, unknown.provider, unknown.input)).toThrow('aws-sts');
    const blank = fixture({ ...federated(), workspaceId: ' ' });
    expect(() => selectedAgentConfiguration(blank.graph, blank.agent, blank.provider, blank.input)).toThrow('workspaceId');
  });
  it('emits a refreshing credential source and no static key or Secret for a federated backend', async () => {
    const f = fixture(federated());
    const outDir = await mkdtemp(join(tmpdir(), 'selected-agent-federated-')); directories.push(outDir);
    const [artifact] = await emitGeneratedApplicationAgents({ graph: f.graph, selectedImplementation: f.input, outDir, entrypoint: import.meta.filename });
    if (!artifact) throw new Error('Missing artifact');
    const source = await readFile(join(dirname(artifact.sourcePath), 'agent.generated.ts'), 'utf8');
    expect(source).toContain('credentialSource: createApplicationAIBackendCredentialSource(selectedBackend.credentials');
    expect(source).toContain("from '@archimancy/runtime-aws'");
    expect(source).not.toContain('ARCHIMANCY_AI_GATEWAY_API_KEY');
    expect(JSON.stringify(artifact.resources)).not.toContain('AI_GATEWAY_API_KEY');
  }, 60_000);
  it('emits concrete inference without selector code or an ambient API key read', async () => {
    const f = fixture();
    const outDir = await mkdtemp(join(tmpdir(), 'selected-agent-')); directories.push(outDir);
    const artifacts = await emitGeneratedApplicationAgents({ graph: f.graph, selectedImplementation: f.input, outDir, entrypoint: import.meta.filename });
    expect(artifacts).toHaveLength(1);
    const artifact = artifacts[0];
    if (!artifact) throw new Error('Missing artifact');
    const source = await readFile(join(dirname(artifact.sourcePath), 'agent.generated.ts'), 'utf8');
    expect(source).toContain('synthetic-local-model');
    expect(source).toContain('http://127.0.0.1:8017/v1');
    for (const forbidden of ['ARCHIMANCY_AI_GATEWAY_API_KEY', 'ARCHIMANCY_INSTALLATION_SPEC', 'ARCHIMANCY_PROFILE_VARIANT', 'ARCHIMANCY_DEPLOYMENT_TARGET', 'UNSELECTED_SENTINEL', 'materializeDeploymentInstallationValue']) expect(source).not.toContain(forbidden);
  }, 60_000);
  it('passes canonical selection through the actual compiler pipeline', async () => {
    const outDir = await mkdtemp(join(tmpdir(), 'selected-agent-pipeline-')); directories.push(outDir);
    const result = await compileTypeKroComposition({
      entrypoint: new URL('./fixtures/selected-agent-app.ts', import.meta.url).pathname,
      compositionName: 'selectedAgentProof', outDir, profile: 'local',
      configuration: { MODEL: 'pipeline-local-model', ENDPOINT: 'http://127.0.0.1:8017/v1' },
      runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false } },
    });
    expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
    if (!result.ok) return;
    const [artifact] = result.value.artifacts.agentArtifacts;
    if (!artifact) throw new Error('Missing pipeline agent artifact');
    const source = await readFile(join(dirname(artifact.sourcePath), 'agent.generated.ts'), 'utf8');
    expect(source).toContain('pipeline-local-model');
    expect(source).toContain('"planDigest":"sha256:');
    expect(source).not.toContain('ARCHIMANCY_INSTALLATION_SPEC');
  }, 60_000);

});
