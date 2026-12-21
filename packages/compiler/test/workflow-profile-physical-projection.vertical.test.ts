// typecast-file-boundary: the physical-projection fixture narrows discovered graph nodes before adversarial copies cross typed compiler contracts.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ApplicationGraph, ApplicationGraphNode } from '@archimancy/core';
import { applicationDeploymentGraphForImplementationPlan, applicationImplementationGraphSelection } from '@archimancy/deployment-compiler';
import type { ApplicationEksProductBindings } from '@archimancy/deployment-contract';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { captureApplicationProfileProviderAuthority, grantApplicationProfileAuthority } from '../../archimancy/src/application-profile-authority-registry.js';
import { recordApplicationWorkflowEngine } from '../../archimancy/src/application-workflow-registration.js';
import { managedModelContract } from '../src/application-managed-models/index.js';
import {
  captureDiscoveredApplicationProfileAuthority,
  inheritApplicationProfileAuthority,
  inheritSelectedApplicationAssemblyProfileAuthority,
  inheritSelectedApplicationProfileAuthority,
  materializeSelectedApplicationInstallationGraph,
  selectedApplicationProfileAuthority,
  validateApplicationProfileProviderAuthority,
} from '../src/application-profile-authority.js';
import { streamProcessorWorkflowContract } from '../src/application-reactive/index.js';
import { applicationHatchetScheduleBindings } from '../src/application-schedule-hatchet.js';
import { validateWorkflowEngineCredentialBinding, workflowContract } from '../src/application-workflows/contracts.js';
import { workflowResources } from '../src/application-workflows/resources.js';
import {
  applicationGraphForComposition,
  applicationImplementationPlansForComposition,
} from '../src/pipeline/application-artifacts.js';
import { discoverEntrypointExports } from '../src/pipeline/entrypoint-discovery.js';
import { compileTypeKroComposition } from '../src/pipeline/index.js';
import { selectTypeKroComposition } from '../src/pipeline/pipeline-selection.js';

const profiles = ['starter', 'developer', 'dedicated', 'external'] as const;
const installationSpecs = {
  starter: { name: 'c319-authority', profile: 'starter' },
  developer: {
    name: 'c319-authority', profile: 'developer',
    providers: {
      inference: {
        endpoint: 'https://inference.example.test/v1', model: 'developer-model',
        credentialSecretName: 'developer-inference',
        credentialSource: { kind: 'hostEnvironment', variable: 'C319_INFERENCE_API_KEY' },
      },
      payments: {
        secretName: 'developer-payments', endpoint: 'https://payments.example.test/v1',
        apiKeyKey: 'apiKey', webhookSecretKey: 'webhookSecret',
        credentialSource: {
          kind: 'hostEnvironment', apiKeyVariable: 'C319_PAYMENT_API_KEY',
          webhookSecretVariable: 'C319_PAYMENT_WEBHOOK_SECRET',
        },
      },
      webSearch: { secretName: 'developer-web-search', secretKey: 'secret_key' },
    },
  },
  dedicated: {
    name: 'c319-authority', profile: 'dedicated',
    providers: {
      inference: {
        endpoint: 'https://inference.example.test/v1', model: 'dedicated-model',
        credentialSecretName: 'dedicated-inference',
        credentialSource: { kind: 'existingSecret' },
      },
      identity: { issuer: 'https://identity.example.test' },
      objects: { deviceStorageClassName: 'durable-block' },
      payments: {
        secretName: 'dedicated-payments', endpoint: 'https://payments.example.test/v1',
        apiKeyKey: 'apiKey', webhookSecretKey: 'webhookSecret',
        credentialSource: { kind: 'existingSecret' },
      },
      notifications: {
        host: 'smtp.example.test', port: 587, secretName: 'dedicated-notifications',
        usernameKey: 'username', passwordKey: 'password', senderEmail: 'notify@example.test',
        credentialSource: { kind: 'existingSecret' },
      },
      webSearch: { secretName: 'dedicated-web-search', secretKey: 'secret_key', replicas: 3 },
    },
  },
  external: {
    name: 'c319-authority', profile: 'external',
    providers: {
      database: { clusterName: 'postgres', namespace: 'providers', database: 'application', connectionSecretName: 'postgres-app', connectionSecretKey: 'uri' },
      analytics: { endpoint: 'https://analytics.example.test' },
      events: { server: 'nats://events.providers.svc:4222' },
      objects: { endpoint: 'https://objects.example.test', bucket: 'application', region: 'us-east-1', credentialsSecretName: 'objects' },
      workflows: { hostPort: 'workflows.example.test:7070', apiUrl: 'https://workflows.example.test', tokenSecretName: 'workflows' },
      search: { endpoint: 'https://search.example.test' },
      inference: { endpoint: 'https://inference.example.test/v1', model: 'external-model', credentialSecretName: 'inference' },
      identity: { kind: 'ory', issuer: 'https://identity.example.test', publicUrl: 'https://identity.example.test', adminUrl: 'https://identity-admin.example.test' },
      payments: { secretName: 'payments', endpoint: 'https://payments.example.test/v1' },
      notifications: { host: 'smtp.example.test', port: 587, secretName: 'notifications', usernameKey: 'username', passwordKey: 'password', senderEmail: 'notify@example.test' },
      webSearch: { endpoint: 'https://web-search.example.test' },
    },
  },
} as const;

const sharedProductBindings = {
  apiVersion: 'archimancy.eksProductBindings/v1alpha1',
  application: 'c251-physical-authority', environment: 'staging', namespace: 'c251-staging',
  hostname: 'c251.staging.example.test', gateway: { name: 'internal', namespace: 'platform-gateway', listener: 'https' },
  databases: [{ id: 'primary', host: 'postgres.platform.svc', port: 5432, database: 'c251',
    connectionSecret: { name: 'c251-postgres', key: 'uri' }, workloads: [] }],
  secrets: [],
  workflows: {
    kind: 'hatchet',
    hostPort: 'hatchet-engine.platform.svc:7070', apiUrl: 'http://hatchet-api.platform.svc:8080',
    tokenSecret: { name: 'c251-shared-hatchet', key: 'token' },
  },
  placement: { stateless: { topologySpreadConstraints: [] }, stateful: { nodeSelector: {}, tolerations: [] } },
} satisfies ApplicationEksProductBindings;

describe('WorkflowEngine profile authority through physical projection', () => {
  let directory: string;
  let entrypoint: string;
  let sharedEntrypoint: string;

  beforeAll(async () => {
    directory = await mkdtemp(join(tmpdir(), 'archimancy-c251-physical-authority-'));
    entrypoint = join(directory, 'application.ts');
    sharedEntrypoint = join(directory, 'shared-application.ts');
    const serverSource = 'console.log("c251");\n';
    await mkdir(join(directory, 'drizzle'), { recursive: true });
    await mkdir(join(directory, '.archimancy', 'web-artifacts'), { recursive: true });
    await mkdir(join(directory, 'dist', 'server', 'server'), { recursive: true });
    await writeFile(join(directory, 'drizzle', '0000_c251.sql'), 'SELECT 1;\n');
    await writeFile(join(directory, 'dist', 'server', 'server', 'index.mjs'), serverSource);
    await writeFile(join(directory, '.archimancy', 'web-artifacts', 'server.json'), JSON.stringify({ queryValidationProtocol: jsonSchemaCallableValidationProtocol,
      apiVersion: 'archimancy.webArtifact/v1alpha1',
      application: 'application.ts',
      output: 'dist/server',
      target: 'server',
      digest: `sha256:${'a'.repeat(64)}`,
      entrypoint: 'server/index.mjs',
      artifacts: [{
        path: 'server/index.mjs',
        bytes: serverSource.length,
        digest: createHash('sha256').update(serverSource).digest('hex'),
      }],
    }));
    const entrySource = (platform?: ApplicationEksProductBindings) => `
import { app, ApplicationHost, Database, EventLog, WorkflowEngine, workflow } from '@archimancy/archimancy';
import { agenticProfilesWith } from '@archimancy/start-agentic';
import { AgenticStarter } from '@archimancy/start-agentic';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
const application = app('c251-physical-authority', {
  ${platform ? `namespace: ${JSON.stringify(platform.namespace)},` : ''}
  spec: type({ name: 'string', profile: "'starter' | 'developer' | 'dedicated' | 'external'" }),
  status: type({ ready: 'boolean' }),
});
const records = pgTable('records', { id: text('id').primaryKey() });
const { database } = application.include(agenticProfilesWith({
  ${platform ? `platform: { bindings: ${JSON.stringify(platform)} },` : ''}
  schema: { records },
  migrations: { path: './drizzle' },
  localProviders: {
    database: Database.postgres.local(),
    events: EventLog.jetStream(),
    workflows: WorkflowEngine.hatchet({
      name: 'c251-physical-authority-workflows',
      namespace: 'c251-physical-authority-system',
      provision: true,
      mode: 'stack',
      tokenKey: 'LOCAL_REVIEW_KEY',
    }),
    identity: AgenticStarter.identity({ identitySchema: '{"type":"object"}' }, { application: 'c251-physical-authority', namespace: 'c251-physical-authority-system' }),
    host: ApplicationHost.managed({ name: 'c251-physical-authority-app', namespace: 'c251-physical-authority-system' }),
  },
}));
application.model(records, { name: 'Record', database });
const Run = workflow('c251.physical-authority.v1', {
  input: type({ id: 'string' }),
  output: type({ done: 'boolean' }),
});
application.workflow(Run, {}, async () => ({ done: true }));
export { application };
`;
    const hatchetEntrySource = () => `
import { app, Database, EventLog, TransactionalDatabase, WorkflowEngine, WorkflowGateway, workflow } from '@archimancy/archimancy';
import { AgenticDedicated, AgenticExternal, AgenticStarter } from '@archimancy/start-agentic';
import { AI } from '@archimancy/ai';
import { type } from 'arktype';
import { pgTable, text } from 'drizzle-orm/pg-core';
const application = app('c251-physical-authority', {
  namespace: 'c251-physical-authority-system',
  spec: type({
    name: 'string',
    profile: "'starter' | 'developer' | 'dedicated' | 'external'",
    'providers?': 'object',
  }),
  status: type({ ready: 'boolean' }),
});
const context = { application: 'c251-physical-authority', namespace: 'c251-physical-authority-system' };
const hatchetProvisioned = () => WorkflowEngine.hatchet({
  name: 'c251-physical-authority-workflows',
  namespace: context.namespace,
  provision: true,
  tokenKey: 'HATCHET_CLIENT_TOKEN',
});
const deployment = application.profile(application.installation.spec, 'profile', {
  variants: ['starter', 'developer', 'dedicated', 'external'] as const,
});
const PrimaryDatabase = TransactionalDatabase.named('primary');
const ApplicationWorkflows = WorkflowEngine.named('primary');
const Inference = AI.named('inference');
deployment
  .provide(PrimaryDatabase)
  .starter(() => AgenticStarter.database(context))
  .developer(() => AgenticStarter.database(context))
  .dedicated(() => AgenticStarter.database(context))
  .external((spec: { readonly providers: { readonly database: Parameters<typeof AgenticExternal.database>[0] } }) => AgenticExternal.database(spec.providers.database, context))
  .exhaustive();
deployment
  .provide(ApplicationWorkflows)
  .starter(hatchetProvisioned)
  .developer(hatchetProvisioned)
  .dedicated(hatchetProvisioned)
  .external((spec: { readonly providers: { readonly workflows: Parameters<typeof AgenticExternal.workflows>[0] } }) => AgenticExternal.workflows(spec.providers.workflows, context))
  .exhaustive();
deployment
  .provide(Inference)
  .starter(() => AI.deterministic({ fixture: { response: 'ok' } }))
  .developer((spec: { readonly providers: { readonly inference: Parameters<typeof AgenticDedicated.inference>[0] } }) => AgenticDedicated.inference(spec.providers.inference, context))
  .dedicated((spec: { readonly providers: { readonly inference: Parameters<typeof AgenticDedicated.inference>[0] } }) => AgenticDedicated.inference(spec.providers.inference, context))
  .external((spec: { readonly providers: { readonly inference: Parameters<typeof AgenticExternal.inference>[0] } }) => AgenticExternal.inference(spec.providers.inference, context))
  .exhaustive();
const starterDb = AgenticStarter.database(context);
const starterEvents = EventLog.jetStream({ name: 'c251-events', namespace: context.namespace });
application.provide(TransactionalDatabase, starterDb);
application.provide(EventLog, starterEvents);
application.provide(WorkflowEngine, application.inject(ApplicationWorkflows));
application.provide(WorkflowGateway, WorkflowGateway.kubernetes());
const configureHatchetProfile = (
  workflows: ReturnType<typeof WorkflowEngine.hatchet>,
  db: ReturnType<typeof Database.postgres> | ReturnType<typeof Database.postgres.local>,
  inference?: unknown,
) => (profile: {
  provide: (token: unknown, value: unknown) => void;
}) => {
  profile.provide(TransactionalDatabase, db);
  profile.provide(EventLog, starterEvents);
  profile.provide(ApplicationWorkflows, workflows);
  profile.provide(WorkflowEngine, workflows);
  if (inference !== undefined) profile.provide(Inference, inference);
  profile.provide(WorkflowGateway, workflows.kind === 'hatchet' && workflows.mode === 'stack' ? WorkflowGateway.local() : WorkflowGateway.kubernetes());
};
application.profile('starter', configureHatchetProfile(hatchetProvisioned(), starterDb));
application.profile('developer', configureHatchetProfile(hatchetProvisioned(), starterDb, AgenticDedicated.inference({
  endpoint: 'https://inference.example.test/v1', model: 'developer-model',
  credentialSecretName: 'developer-inference',
  credentialSource: { kind: 'hostEnvironment', variable: 'C319_INFERENCE_API_KEY' },
}, context)));
application.profile('dedicated', configureHatchetProfile(hatchetProvisioned(), starterDb, AgenticDedicated.inference({
  endpoint: 'https://inference.example.test/v1', model: 'dedicated-model',
  credentialSecretName: 'dedicated-inference',
  credentialSource: { kind: 'existingSecret' },
}, context)));
application.profile('external', configureHatchetProfile(WorkflowEngine.hatchet({
  name: 'c251-physical-authority-workflows',
  namespace: context.namespace,
  provision: false,
  hostPort: 'workflows.example.test:7070',
  apiUrl: 'https://workflows.example.test',
  workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'workflows', namespace: context.namespace },
  tokenKey: 'token',
}), starterDb, AgenticExternal.inference({
  endpoint: 'https://inference.example.test/v1', model: 'external-model', credentialSecretName: 'inference',
}, context)));
application.assemblyProfiles.profile('local', configureHatchetProfile(WorkflowEngine.hatchet({
  name: 'c251-physical-authority-workflows',
  namespace: context.namespace,
  provision: true,
  mode: 'stack',
  tokenKey: 'LOCAL_REVIEW_KEY',
}), Database.postgres.local()));
const records = pgTable('records', { id: text('id').primaryKey() });
const database = application.database.bind('application', { provider: starterDb, schema: { records }, migrations: { path: './drizzle' } });
application.model(records, { name: 'Record', database });
const Run = workflow('c251.physical-authority.v1', {
  input: type({ id: 'string' }),
  output: type({ done: 'boolean' }),
});
application.workflow(Run, {}, async () => ({ done: true }));
export { application };
`;
    await writeFile(entrypoint, hatchetEntrySource());
    await writeFile(sharedEntrypoint, entrySource(sharedProductBindings));
  });

  afterAll(async () => {
    await rm(directory, { recursive: true, force: true });
  });

  it.each(profiles)('compiles and installs the real Agentic %s profile through the actual pipeline', async (profile) => {
    const outDir = join(directory, `out-${profile}`);
    const result = await compileTypeKroComposition({
      entrypoint,
      compositionName: 'application',
      outDir,
      profile,
      installationSpec: installationSpecs[profile],
      runtimeVersionRange: '^0.1.0',
      handlerAbiVersion: 'archimancy.handler/v1alpha1',
      adapter: 'wasmComponent',
      portability: {
        deterministicBuild: true,
        allowEnvironmentAccess: false,
        allowFilesystemAccess: false,
        allowNetworkAccess: true,
        allowedHostImports: [],
        sourceMaps: { emit: true, includeSourceContent: false, redactPaths: false },
      },
    });
    expect(result.ok, result.ok ? undefined : result.error.message).toBe(true);
    if (!result.ok) return;
    expect(result.value.artifacts.workflowArtifacts).toHaveLength(1);
    const graph = JSON.parse(
      await readFile(join(outDir, 'typekro', 'application-graph.json'), 'utf8'),
    ) as ApplicationGraph;
    const profileProvider = graph.nodes.find(
      (node) => node.kind === 'provider'
        && node.id === 'provider.workflow-engine.v1alpha1.primary',
    );
    expect(profileProvider?.kind).toBe('provider');
    expect(profileProvider?.kind === 'provider' ? profileProvider.config?.profile : undefined)
      .toMatchObject({ selectedBy: 'schema.spec.profile' });
    expect(JSON.stringify(profileProvider?.kind === 'provider' ? profileProvider.config?.profile : undefined))
      .toContain('schema.spec.providers.workflows.tokenKey');
    expect(JSON.stringify(profileProvider?.kind === 'provider' ? profileProvider.config?.profile : undefined))
      .toContain('\\"token\\"');
    const workflowProvider = graph.nodes.find(
      (node) => node.kind === 'provider' && node.id === 'provider.workflow-engine',
    );
    expect(workflowProvider?.kind === 'provider' ? workflowProvider.config?.tokenKey : undefined)
      .toBe(profile === 'external' ? 'token' : 'HATCHET_CLIENT_TOKEN');
    const inferenceProvider = graph.nodes.find(
      (node) => node.kind === 'provider'
        && node.interface === 'AI'
        && node.implementation === 'envoy-ai-gateway',
    );
    if (profile === 'starter') {
      expect(inferenceProvider).toBeUndefined();
    } else {
      expect(JSON.stringify(inferenceProvider?.kind === 'provider' ? inferenceProvider.config : undefined))
        .toContain('"key":"apiKey"');
    }
    expect(result.value.artifacts.manifest.spec.selectedProfile).toBe(profile);
    const resources = JSON.parse(
      await readFile(join(outDir, 'typekro', 'resources.json'), 'utf8'),
    ) as readonly Record<string, unknown>[];
    const deployment = resources.find((resource) => {
      const candidate = resource as { readonly spec?: { readonly template?: { readonly spec?: { readonly initContainers?: readonly { readonly name?: string }[] } } } };
      return resource.kind === 'Deployment'
        && candidate.spec?.template?.spec?.initContainers?.some((container) =>
          container.name === 'wait-for-workflow-credentials');
    }) as {
      readonly spec?: { readonly template?: { readonly spec?: {
        readonly initContainers?: readonly { readonly name?: string; readonly env?: readonly { readonly name?: string; readonly value?: string }[] }[];
        readonly volumes?: readonly { readonly name?: string; readonly secret?: { readonly secretName?: string; readonly items?: readonly { readonly key?: string }[] } }[];
      } } };
    } | undefined;
    const pod = deployment?.spec?.template?.spec;
    const preflight = pod?.initContainers?.find((container) =>
      container.name === 'wait-for-workflow-credentials');
    const environment = new Map(preflight?.env?.map((entry) => [entry.name, entry.value]));
    expect(environment.get('HATCHET_CLIENT_HOST_PORT')).toContain('schema.spec.profile');
    expect(environment.get('HATCHET_CLIENT_API_URL')).toContain('schema.spec.profile');
    expect(environment.get('HATCHET_CLIENT_TLS_STRATEGY')).toContain('schema.spec.profile');
    const workflowToken = pod?.volumes?.find((volume) => volume.name === 'workflow-token')?.secret;
    expect(workflowToken?.secretName).toContain('schema.spec.profile');
    expect(workflowToken?.items?.[0]?.key).toContain('schema.spec.profile');
  }, 240_000);

  it('projects the selected shared workflow connection when the installation branches use another namespace', async () => {
    const discovered = await discoverEntrypointExports(sharedEntrypoint);
    if (!discovered.ok) throw new Error(discovered.error.message);
    const composition = selectTypeKroComposition(discovered.value.typeKroCompositions, 'application');
    if (!composition.ok) throw new Error(composition.error.message);
    const source = applicationGraphForComposition(composition.value);
    const plans = applicationImplementationPlansForComposition(composition.value);
    const plan = plans?.plans.find(candidate => candidate.profile.id === 'aws-platform');
    if (!source || !plans || !plan) throw new Error('Missing shared workflow graph or selected plan.');
    captureDiscoveredApplicationProfileAuthority(source);
    const { graph, bindings } = applicationImplementationGraphSelection(source, plan);
    const authorities = bindings.map(binding => {
      const implementation = plan.implementations.find(candidate => candidate.id === binding.implementationId);
      if (!implementation) throw new Error(`Missing shared workflow implementation ${binding.implementationId}.`);
      return { ...binding, profileDigest: plan.profile.digest, configurationDigest: implementation.identity.configurationDigest };
    });
    expect(inheritSelectedApplicationAssemblyProfileAuthority(
      source, graph, plan.profile.id, plans.plans.map(candidate => candidate.profile.id), authorities, plan,
    )).toBe(true);
    const worker = graph.nodes.find(node => node.kind === 'workflowWorker');
    if (worker?.kind !== 'workflowWorker') throw new Error('Missing shared workflow worker.');
    const contract = workflowContract(graph, worker);
    expect(contract.workflowProfile).toBeUndefined();
    const deployment = workflowResources(contract, 'shared-worker', 'example.test/worker:1', `sha256:${'a'.repeat(64)}`, false)
      .find(resource => resource.kind === 'Deployment');
    const connectionEnvironment = [
      { name: 'HATCHET_CLIENT_HOST_PORT', value: sharedProductBindings.workflows.hostPort },
      { name: 'HATCHET_CLIENT_API_URL', value: sharedProductBindings.workflows.apiUrl },
    ];
    expect(deployment).toMatchObject({
      metadata: { namespace: sharedProductBindings.namespace },
      spec: { template: { spec: {
        initContainers: [expect.objectContaining({ name: 'wait-for-workflow-credentials', env: expect.arrayContaining(connectionEnvironment) })],
        containers: [expect.objectContaining({ name: 'worker', env: expect.arrayContaining(connectionEnvironment) })],
        volumes: expect.arrayContaining([{ name: 'workflow-token', secret: {
          secretName: sharedProductBindings.workflows.tokenSecret.name,
          items: [{ key: sharedProductBindings.workflows.tokenSecret.key, path: 'token' }],
        } }]),
      } } },
    });
    expect(() => validateWorkflowEngineCredentialBinding(graph, contract.provider, 'elsewhere', worker.id))
      .toThrow('selected assembly namespace does not match its workload');
  }, 240_000);

  it('rejects clone, canonical-profile mutation, selected-value mutation, and cross-owner transfer after the real physical projection', async () => {
    const discovered = await discoverEntrypointExports(entrypoint);
    expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
    if (!discovered.ok) return;
    const composition = selectTypeKroComposition(discovered.value.typeKroCompositions, 'application');
    expect(composition.ok, composition.ok ? undefined : composition.error.message).toBe(true);
    if (!composition.ok) return;
    const source = applicationGraphForComposition(composition.value);
    const plans = applicationImplementationPlansForComposition(composition.value);
    if (!source || !plans) throw new Error('Physical projection fixture is missing its graph or implementation plans.');
    captureDiscoveredApplicationProfileAuthority(source);
    const plan = plans.plans.find((candidate) => candidate.profile.id === 'starter');
    if (!plan) throw new Error('Physical projection fixture is missing its starter plan.');
    const physical = applicationDeploymentGraphForImplementationPlan(source, plan);
    expect(inheritSelectedApplicationProfileAuthority(source, physical, plan.profile.id)).toBe(true);
    const worker = physical.nodes.find((node) => node.kind === 'workflowWorker');
    const profileProvider = physical.nodes.find((node) =>
      node.kind === 'provider' && node.id === 'provider.workflow-engine.v1alpha1.primary');
    const workflowProvider = physical.nodes.find((node) =>
      node.kind === 'provider' && node.id === 'provider.workflow-engine');
    if (worker?.kind !== 'workflowWorker' || profileProvider?.kind !== 'provider'
      || workflowProvider?.kind !== 'provider') {
      throw new Error('Physical projection fixture lost its WorkflowEngine nodes.');
    }
    expect(() => workflowContract(physical, worker)).not.toThrow();

    const trustedProfile = profileProvider.config?.profile as Record<string, unknown>;
    const descriptor = trustedProfile.descriptor as Record<string, unknown>;
    const attacks = [
      ['c242-coherent-selector', (graph: ApplicationGraph) => coherentProfileMutation(graph, profileProvider.id, workflowProvider.id, trustedProfile, descriptor)],
      ...(['replacement', 'clone', 'alias', 'post-capture', 'omitted', 'forged', 'duplicate', 'reorder', 'overwrite'] as const).map((mode) => [
        `authority-${mode}`,
        (graph: ApplicationGraph) => physicalAuthorityMutation(
          coherentProfileMutation(graph, profileProvider.id, workflowProvider.id, trustedProfile, descriptor),
          profileProvider.id,
          mode,
        ),
      ] as const),
      ['forged-resolver-carrier', (graph: ApplicationGraph) => forgedPhysicalCarrier(coherentProfileMutation(graph, profileProvider.id, workflowProvider.id, trustedProfile, descriptor))],
      ['reflected-property-copy', (graph: ApplicationGraph) => copiedPhysicalCarrier(physical, coherentProfileMutation(graph, profileProvider.id, workflowProvider.id, trustedProfile, descriptor))],
    ] as const;
    const workflowNode = physical.nodes.find((node) => node.kind === 'workflow');
    if (workflowNode?.kind !== 'workflow') throw new Error('Physical projection fixture lost its workflow.');
    const campaign: { readonly attack: string; readonly entrypoint: string; readonly result: 'failed' | 'accepted' }[] = [];
    for (const [attack, mutate] of attacks) {
      const mutated = mutate(physical);
      inheritApplicationProfileAuthority(physical, mutated);
      const installed = await materializeSelectedApplicationInstallationGraph(
        mutated,
        installationSpecs.starter,
      );
      const mutatedProfileProvider = installed.nodes.find((node) =>
        node.kind === 'provider' && node.id === profileProvider.id);
      if (mutatedProfileProvider?.kind !== 'provider') throw new Error('Physical attack lost its profile provider.');
      const managedGraph = withPhysicalManagedModel(installed, workflowNode.id);
      const reactiveGraph = withPhysicalStreamProcessor(installed, workflowNode.id);
      const scheduleGraph = withPhysicalSchedule(installed);
      inheritApplicationProfileAuthority(installed, managedGraph);
      inheritApplicationProfileAuthority(installed, reactiveGraph);
      inheritApplicationProfileAuthority(installed, scheduleGraph);
      const managedProvider = managedGraph.nodes.find((node) => node.id === 'provider.c251-runtime');
      const managedModels = managedGraph.nodes.filter((node) => node.kind === 'model' && node.managed && node.runtime);
      const processor = reactiveGraph.nodes.find((node) => node.id === 'processor.c251-events');
      if (managedProvider?.kind !== 'provider' || processor?.kind !== 'streamProcessor') {
        throw new Error('Physical attack lost a sibling consumer.');
      }
      const cases: readonly [string, () => unknown][] = [
        ['workflow', () => workflowContract(installed, worker)],
        ['managed-model', () => managedModelContract(managedGraph, managedProvider as never, managedModels as never)],
        ['reactive', () => streamProcessorWorkflowContract(reactiveGraph, processor, 'c251-physical-authority-system')],
        ['schedule', () => applicationHatchetScheduleBindings(scheduleGraph)],
        ['registration', () => recordPhysicalRegistration(mutatedProfileProvider, trustedProfile)],
      ];
      for (const [entrypointName, run] of cases) {
        try {
          run();
          campaign.push({ attack, entrypoint: entrypointName, result: 'accepted' });
        } catch {
          campaign.push({ attack, entrypoint: entrypointName, result: 'failed' });
        }
      }
    }
    expect(campaign).toHaveLength(60);
    expect(campaign.every(({ result }) => result === 'failed')).toBe(true);

    const clone = JSON.parse(JSON.stringify(physical)) as ApplicationGraph;
    const cloneWorker = clone.nodes.find((node) => node.kind === 'workflowWorker');
    if (cloneWorker?.kind !== 'workflowWorker') throw new Error('Physical clone lost its worker.');
    expect(() => workflowContract(clone, cloneWorker)).toThrow(/no application-owned canonical authority/);

    const installed = await materializeSelectedApplicationInstallationGraph(
      physical,
      installationSpecs.starter,
    );
    const installedClone = JSON.parse(JSON.stringify(installed)) as ApplicationGraph;
    const installedCloneWorker = installedClone.nodes.find((node) => node.kind === 'workflowWorker');
    if (installedCloneWorker?.kind !== 'workflowWorker') throw new Error('Installed clone lost its worker.');
    expect(() => workflowContract(installedClone, installedCloneWorker)).toThrow(/no application-owned canonical authority/);

    const canonicalMutation = replaceNode(physical, profileProvider.id, (node) => ({
      ...node,
      config: {
        ...node.config,
        profile: {
          ...(node.config?.profile as Record<string, unknown>),
          selectedBy: 'schema.spec.forged',
        },
      },
    }));
    inheritApplicationProfileAuthority(physical, canonicalMutation);
    expect(() => workflowContract(canonicalMutation, worker)).toThrow(/does not match its application-owned canonical authority/);

    const selectedValueMutation = replaceNode(physical, workflowProvider.id, (node) => ({
      ...node,
      config: { ...node.config, tokenKey: 'forged-token-key' },
    }));
    inheritApplicationProfileAuthority(physical, selectedValueMutation);
    expect(() => workflowContract(selectedValueMutation, worker)).toThrow(/does not match trusted profile starter/);

    const otherOwner = structuredClone(physical);
    captureDiscoveredApplicationProfileAuthority(otherOwner);
    expect(() => inheritApplicationProfileAuthority(physical, otherOwner)).toThrow(/cannot transfer across application owners/);
  }, 240_000);

  it('revokes every retained physical descendant after same-source provenance recapture', async () => {
    const discovered = await discoverEntrypointExports(entrypoint);
    expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
    if (!discovered.ok) return;
    const composition = selectTypeKroComposition(discovered.value.typeKroCompositions, 'application');
    expect(composition.ok, composition.ok ? undefined : composition.error.message).toBe(true);
    if (!composition.ok) return;
    const discoveredSource = applicationGraphForComposition(composition.value);
    const plans = applicationImplementationPlansForComposition(composition.value);
    if (!discoveredSource || !plans) throw new Error('Revocation fixture is missing its graph or plans.');
    const changes = [
      ['C262 selectedBy and profileId', (profile: Record<string, unknown>) => {
        profile.selectedBy = 'schema.spec.reconfigured';
        profile.profileId = 'profile:reconfigured';
      }],
      ['selectedBy', (profile: Record<string, unknown>) => {
        profile.selectedBy = 'schema.spec.reconfigured';
      }],
      ['profileId', (profile: Record<string, unknown>) => {
        profile.profileId = 'profile:c265-reconfigured';
      }],
      ['branch order', (profile: Record<string, unknown>) => {
        profile.branches = [...profileBranches(profile)].reverse();
      }],
      ['Secret fields', (profile: Record<string, unknown>) => {
        profile.branches = profileBranches(profile).map((branch) => {
          if (branch.variant !== 'external') return branch;
          const config = branch.config as Record<string, unknown>;
          const secret = config.workerTokenSecret as Record<string, unknown>;
          return {
            ...branch,
            config: {
              ...config,
              workerTokenSecret: { ...secret, name: 'c265-reconfigured-workflow-token' },
            },
          };
        });
      }],
    ] as const;
    for (const [change, mutateProfile] of changes) {
      const source = structuredClone(discoveredSource);
      captureDiscoveredApplicationProfileAuthority(source);
      const plan = plans.plans.find((candidate) => candidate.profile.id === 'starter');
      if (!plan) throw new Error('Revocation fixture is missing its starter plan.');
      const physical = applicationDeploymentGraphForImplementationPlan(source, plan);
      expect(inheritSelectedApplicationProfileAuthority(source, physical, plan.profile.id)).toBe(true);
      const profileProvider = physical.nodes.find((node) =>
        node.kind === 'provider' && node.id === 'provider.workflow-engine.v1alpha1.primary');
      const workflowNode = physical.nodes.find((node) => node.kind === 'workflow');
      if (profileProvider?.kind !== 'provider' || workflowNode?.kind !== 'workflow') {
        throw new Error('Revocation fixture lost its profile provider or workflow.');
      }
      const originalProfile = profileProvider.config?.profile as Record<string, unknown>;
      const retained: { readonly stage: string; readonly graph: ApplicationGraph }[] = [
        { stage: 'physical', graph: physical },
      ];
      let prior = physical;
      for (const stage of ['installation', 'host', 'public', 'identity', 'runtime'] as const) {
        const projection = stage === 'installation'
          ? await materializeSelectedApplicationInstallationGraph(prior, installationSpecs.starter)
          : structuredClone(prior);
        expect(inheritApplicationProfileAuthority(prior, projection)).toBe(true);
        retained.push({ stage, graph: projection });
        prior = projection;
      }
      const secondPhysical = structuredClone(physical);
      expect(inheritApplicationProfileAuthority(physical, secondPhysical)).toBe(true);
      retained.push({ stage: 'second-physical', graph: secondPhysical });
      const consumers = retained.map(({ stage, graph }) => ({
        stage,
        fixture: physicalConsumerFixture(graph, workflowNode.id),
      }));

      // Repeating the trusted capture without changing provenance is idempotent.
      captureDiscoveredApplicationProfileAuthority(source);
      for (const { stage, fixture } of consumers) {
        expect(physicalConsumerResults(fixture, originalProfile), `${change}:${stage}`)
          .toEqual(['accepted', 'accepted', 'accepted', 'accepted', 'accepted']);
      }

      // This is C262's exact same-source recapture sequence: mutate canonical
      // provenance on the same source identity and capture it again.
      const currentProfile = mutateSourceProfile(
        source,
        profileProvider.id,
        mutateProfile,
      );
      captureDiscoveredApplicationProfileAuthority(source);
      for (const { stage, fixture } of consumers) {
        expect(selectedApplicationProfileAuthority(fixture.graph), `${change}:${stage}`).toBeUndefined();
        expect(inheritApplicationProfileAuthority(fixture.graph, {}), `${change}:${stage}`).toBe(false);
        expect(physicalConsumerResults(fixture, currentProfile), `${change}:${stage}`)
          .toEqual(['failed', 'failed', 'failed', 'failed', 'failed']);
      }

      const currentPhysical = applicationDeploymentGraphForImplementationPlan(source, plan);
      expect(inheritSelectedApplicationProfileAuthority(source, currentPhysical, plan.profile.id)).toBe(true);
      expect(selectedApplicationProfileAuthority(currentPhysical)).toBe('starter');
      const currentProvider = currentPhysical.nodes.find((node) =>
        node.kind === 'provider' && node.id === profileProvider.id);
      if (currentProvider?.kind !== 'provider') throw new Error('Current projection lost its profile provider.');
      expect(validateApplicationProfileProviderAuthority(
        currentProvider.config?.profile,
        currentPhysical,
        currentProvider.id,
      )).toEqual([]);

      // An unchanged repeat of the new generation keeps its legitimate grant.
      captureDiscoveredApplicationProfileAuthority(source);
      expect(validateApplicationProfileProviderAuthority(
        currentProvider.config?.profile,
        currentPhysical,
        currentProvider.id,
      )).toEqual([]);

      const clone = structuredClone(source);
      expect(validateApplicationProfileProviderAuthority(
        currentProfile,
        clone,
        profileProvider.id,
      )).toEqual(['Application profile provider has no application-owned canonical authority.']);
      captureDiscoveredApplicationProfileAuthority(clone);
      expect(() => inheritApplicationProfileAuthority(source, clone)).toThrow(/cannot transfer across application owners/);
    }
  }, 240_000);

  it('does not compare a target-free assembly name with installation workflow credentials', async () => {
    const discovered = await discoverEntrypointExports(entrypoint);
    expect(discovered.ok, discovered.ok ? undefined : discovered.error.message).toBe(true);
    if (!discovered.ok) return;
    const composition = selectTypeKroComposition(discovered.value.typeKroCompositions, 'application');
    expect(composition.ok, composition.ok ? undefined : composition.error.message).toBe(true);
    if (!composition.ok) return;
    const source = applicationGraphForComposition(composition.value);
    const plans = applicationImplementationPlansForComposition(composition.value);
    if (!source || !plans) throw new Error('Assembly authority fixture is missing its graph or implementation plans.');
    captureDiscoveredApplicationProfileAuthority(source);
    const plan = plans.plans.find((candidate) => candidate.profile.id === 'local');
    if (!plan) throw new Error('Assembly authority fixture is missing its local plan.');
    const selection = applicationImplementationGraphSelection(source, plan);
    const physical = selection.graph;
    const authorities = selection.bindings.map((binding) => {
      const implementation = plan.implementations.find((candidate) => candidate.id === binding.implementationId);
      if (!implementation) throw new Error(`Assembly authority fixture lost ${binding.implementationId}.`);
      return {
        providerNodeId: binding.providerNodeId,
        bindingId: binding.bindingId,
        implementationId: binding.implementationId,
        profileDigest: plan.profile.digest,
        configurationDigest: implementation.identity.configurationDigest,
      };
    });
    expect(inheritSelectedApplicationAssemblyProfileAuthority(source, physical, 'local', ['local'], authorities)).toBe(true);
    const worker = physical.nodes.find((node) => node.kind === 'workflowWorker');
    if (worker?.kind !== 'workflowWorker') throw new Error('Assembly authority fixture lost its workflow worker.');
    expect(() => workflowContract(physical, worker)).not.toThrow();
    const workflowNode = physical.nodes.find((node) => node.kind === 'workflow');
    const profileProvider = physical.nodes.find((node) =>
      node.kind === 'provider' && node.id === 'provider.workflow-engine.v1alpha1.primary');
    if (workflowNode?.kind !== 'workflow' || profileProvider?.kind !== 'provider') {
      throw new Error('Assembly authority fixture lost its workflow or profile provider.');
    }
    const positiveFixture = physicalConsumerFixture(physical, workflowNode.id);
    expect(physicalConsumerResults(
      positiveFixture,
      profileProvider.config?.profile as Record<string, unknown>,
    )).toEqual(['accepted', 'accepted', 'accepted', 'accepted', 'accepted']);
    const selectedWorkflowProvider = positiveFixture.graph.nodes.find((node) =>
      node.kind === 'provider' && node.id === 'provider.workflow-engine');
    if (selectedWorkflowProvider?.kind !== 'provider') throw new Error('Assembly fixture lost its selected workflow provider.');
    const selectedWorkflowConfig = selectedWorkflowProvider.config ?? {};
    const selectedNamespace = typeof selectedWorkflowConfig.namespace === 'string'
      ? selectedWorkflowConfig.namespace : 'c251-physical-authority-system';
    const selectedName = typeof selectedWorkflowConfig.name === 'string'
      ? selectedWorkflowConfig.name : 'c251-workflows';
    const selectedHostPort = typeof selectedWorkflowConfig.hostPort === 'string'
      ? selectedWorkflowConfig.hostPort : `hatchet-engine.${selectedNamespace}.svc:7070`;
    const selectedApiUrl = typeof selectedWorkflowConfig.apiUrl === 'string'
      ? selectedWorkflowConfig.apiUrl : `http://hatchet-api.${selectedNamespace}.svc:8080`;
    const selectedTokenKey = typeof selectedWorkflowConfig.tokenKey === 'string'
      ? selectedWorkflowConfig.tokenKey : 'LOCAL_REVIEW_KEY';
    const selectedSecret = selectedWorkflowConfig.workerTokenSecret;
    const selectedSecretName = selectedSecret && typeof selectedSecret === 'object'
      && !Array.isArray(selectedSecret) && typeof Reflect.get(selectedSecret, 'name') === 'string'
      ? Reflect.get(selectedSecret, 'name') as string
      : selectedWorkflowConfig.provision === false ? `${selectedName}-worker` : 'hatchet-client-config';
    const projected = applicationHatchetScheduleBindings(positiveFixture.scheduleGraph)[0];
    expect(projected).toMatchObject({
      hostPort: selectedHostPort,
      apiUrl: selectedApiUrl,
      tlsStrategy: selectedWorkflowConfig.tls === true ? 'tls' : 'none',
      tokenKey: selectedTokenKey,
      workerTokenSecret: selectedSecretName,
    });
    const partialScheduler = replaceNode(
      positiveFixture.scheduleGraph,
      'provider.c251-scheduler',
      (node) => ({
        ...node,
        config: {
          scheduler: {
            kind: 'hatchet-scheduler',
            workflowEngine: { kind: 'hatchet', tokenKey: selectedTokenKey },
          },
        },
      }),
    );
    expect(inheritApplicationProfileAuthority(positiveFixture.scheduleGraph, partialScheduler)).toBe(true);
    expect(applicationHatchetScheduleBindings(partialScheduler)[0]).toMatchObject({
      hostPort: selectedHostPort, apiUrl: selectedApiUrl,
      tlsStrategy: selectedWorkflowConfig.tls === true ? 'tls' : 'none',
      tokenKey: selectedTokenKey, workerTokenSecret: selectedSecretName,
    });
    const explicitSchedulerDrift = replaceNode(
      positiveFixture.scheduleGraph,
      'provider.c251-scheduler',
      (node) => ({
        ...node,
        config: {
          scheduler: {
            kind: 'hatchet-scheduler',
            workflowEngine: {
              kind: 'hatchet', name: selectedName,
              namespace: selectedNamespace,
              ...(selectedWorkflowConfig.provision !== undefined ? { provision: selectedWorkflowConfig.provision } : {}),
              ...(selectedWorkflowConfig.mode !== undefined ? { mode: selectedWorkflowConfig.mode } : {}),
              tokenKey: selectedTokenKey,
              ...(selectedSecret !== undefined ? { workerTokenSecret: selectedSecret } : {}),
              hostPort: 'foreign-hatchet.example.test:7070',
              apiUrl: 'https://foreign-hatchet.example.test',
              tls: selectedWorkflowConfig.tls !== true,
            },
          },
        },
      }),
    );
    expect(inheritApplicationProfileAuthority(positiveFixture.scheduleGraph, explicitSchedulerDrift)).toBe(true);
    expect(() => applicationHatchetScheduleBindings(explicitSchedulerDrift))
      .toThrow(/independently from the selected application assembly provider/);
    const reauthorize = (candidate: ApplicationGraph): ApplicationGraph => {
      expect(inheritSelectedApplicationAssemblyProfileAuthority(source, candidate, 'local', ['local'], authorities)).toBe(true);
      return candidate;
    };
    const assertAllConsumersReject = (candidate: ApplicationGraph, expectedError: string): void => {
      const candidateProfileProvider = candidate.nodes.find((node) =>
        node.kind === 'provider' && node.id === profileProvider.id);
      if (candidateProfileProvider?.kind !== 'provider') throw new Error('Assembly negative lost its profile provider.');
      const candidateFixture = physicalConsumerFixture(candidate, workflowNode.id);
      expect(physicalConsumerResults(
        candidateFixture,
        candidateProfileProvider.config?.profile as Record<string, unknown>,
      )).toEqual(['failed', 'failed', 'failed', 'failed', 'accepted']);
      const diagnostics = physicalConsumerDiagnostics(candidateFixture, candidateProfileProvider.config?.profile as Record<string, unknown>);
      expect(diagnostics.slice(0, 4)).toHaveLength(4);
      for (const diagnostic of diagnostics.slice(0, 4)) {
        expect(diagnostic.result, diagnostic.entrypoint).toBe('failed');
        expect(diagnostic.error, diagnostic.entrypoint).toContain(expectedError);
      }
      expect(diagnostics[4]).toMatchObject({ entrypoint: 'registration', result: 'accepted' });
    };
    const missingAlias = replaceNode(physical, 'provider.workflow-engine', (node) => {
      const config = { ...(node.config ?? {}) };
      delete config.aliasOf;
      return { ...node, config };
    });
    assertAllConsumersReject(reauthorize(missingAlias), 'selected assembly binding, profile, and alias are required');
    const foreignAlias = replaceNode(physical, 'provider.workflow-engine', (node) => ({
      ...node,
      config: { ...(node.config ?? {}), aliasOf: 'provider.foreign-profile' },
    }));
    assertAllConsumersReject(reauthorize(foreignAlias), 'selected assembly profile alias provider.foreign-profile is missing or foreign');
    const wrongSecret = replaceNode(physical, 'provider.workflow-engine', (node) => ({
      ...node,
      config: {
        ...(node.config ?? {}),
        workerTokenSecret: {
          apiVersion: 'v1', kind: 'Secret', name: 'foreign-worker-secret',
          namespace: 'c251-physical-authority-system',
        },
      },
    }));
    assertAllConsumersReject(reauthorize(wrongSecret), 'selected application assembly binding');
    const missingLocalSlot = {
      ...physical,
      nodes: physical.nodes.filter((node) => node.id !== 'provider.workflow-engine'),
    } as ApplicationGraph;
    expect(inheritSelectedApplicationAssemblyProfileAuthority(
      source,
      missingLocalSlot,
      'local',
      ['local'],
      authorities,
    )).toBe(true);
    const missingLocalWorker = missingLocalSlot.nodes.find((node) => node.kind === 'workflowWorker');
    if (missingLocalWorker?.kind !== 'workflowWorker') throw new Error('Missing-local-slot fixture lost its worker.');
    expect(() => workflowContract(missingLocalSlot, missingLocalWorker))
      .toThrow(/requires one resolved WorkflowEngine provider \('hatchet' or 'rivet-workflows'\)/);
    const missingLocalSchedulerProvider = {
      ...positiveFixture.scheduleGraph,
      nodes: positiveFixture.scheduleGraph.nodes.filter((node) => node.id !== selectedWorkflowProvider.id),
    } as ApplicationGraph;
    expect(inheritApplicationProfileAuthority(
      positiveFixture.scheduleGraph,
      missingLocalSchedulerProvider,
    )).toBe(true);
    expect(() => applicationHatchetScheduleBindings(missingLocalSchedulerProvider))
      .toThrow(/requires exactly one selected application assembly Hatchet WorkflowEngine provider/);
    const foreignLocalSchedulerProvider = {
      ...missingLocalSchedulerProvider,
      nodes: [
        ...missingLocalSchedulerProvider.nodes,
        { ...selectedWorkflowProvider, id: 'provider.foreign-workflow-engine' },
      ],
    } as ApplicationGraph;
    expect(inheritApplicationProfileAuthority(
      positiveFixture.scheduleGraph,
      foreignLocalSchedulerProvider,
    )).toBe(true);
    expect(() => applicationHatchetScheduleBindings(foreignLocalSchedulerProvider))
      .toThrow(/selected application assembly Hatchet WorkflowEngine provider is missing or foreign/);
    const duplicateLocalSchedulerProvider = {
      ...positiveFixture.scheduleGraph,
      nodes: [
        ...positiveFixture.scheduleGraph.nodes,
        { ...selectedWorkflowProvider, id: 'provider.duplicate-workflow-engine' },
      ],
    } as ApplicationGraph;
    expect(inheritApplicationProfileAuthority(
      positiveFixture.scheduleGraph,
      duplicateLocalSchedulerProvider,
    )).toBe(true);
    expect(() => applicationHatchetScheduleBindings(duplicateLocalSchedulerProvider))
      .toThrow(/requires exactly one selected application assembly Hatchet WorkflowEngine provider/);
    const staleAuthorities = authorities.map((binding) => ({
      ...binding,
      profileDigest: `sha256:${'f'.repeat(64)}`,
    }));
    const stale = { ...physical, nodes: [...physical.nodes] } as ApplicationGraph;
    expect(inheritSelectedApplicationAssemblyProfileAuthority(source, stale, 'local', ['local'], staleAuthorities)).toBe(true);
    const staleWorker = stale.nodes.find((node) => node.kind === 'workflowWorker');
    if (staleWorker?.kind !== 'workflowWorker') throw new Error('Assembly stale fixture lost its worker.');
    expect(() => workflowContract(stale, staleWorker))
      .toThrow('concrete credentials do not carry the selected application assembly binding');
    const inactiveCoincidence = {
      ...physical,
      nodes: physical.nodes.map((node) => node.kind === 'provider' && node.id === 'provider.workflow-engine'
        ? { ...node, config: { ...node.config, tokenKey: 'HATCHET_CLIENT_TOKEN' } }
        : node),
    } as ApplicationGraph;
    expect(inheritSelectedApplicationAssemblyProfileAuthority(source, inactiveCoincidence, 'local', ['local'], authorities)).toBe(true);
    const coincidenceWorker = inactiveCoincidence.nodes.find((node) => node.kind === 'workflowWorker');
    if (coincidenceWorker?.kind !== 'workflowWorker') throw new Error('Assembly coincidence fixture lost its worker.');
    expect(() => workflowContract(inactiveCoincidence, coincidenceWorker))
      .toThrow('concrete configuration does not match the selected application assembly binding');
    const forged = {
      ...physical,
      nodes: physical.nodes.map((node) => node.kind === 'provider' && node.id === 'provider.workflow-engine'
        ? { ...node, config: { ...node.config, tokenKey: 'FORGED_ASSEMBLY_TOKEN' } }
        : node),
    } as ApplicationGraph;
    expect(inheritSelectedApplicationAssemblyProfileAuthority(source, forged, 'local', ['local'], authorities)).toBe(true);
    const forgedWorker = forged.nodes.find((node) => node.kind === 'workflowWorker');
    if (forgedWorker?.kind !== 'workflowWorker') throw new Error('Assembly authority fixture lost its forged workflow worker.');
    expect(() => workflowContract(forged, forgedWorker))
      .toThrow('concrete configuration does not match the selected application assembly binding');
  }, 240_000);
});

interface PhysicalConsumerFixture {
  readonly graph: ApplicationGraph;
  readonly worker: Extract<ApplicationGraphNode, { readonly kind: 'workflowWorker' }>;
  readonly profileProvider: Extract<ApplicationGraphNode, { readonly kind: 'provider' }>;
  readonly managedGraph: ApplicationGraph;
  readonly managedProvider: Extract<ApplicationGraphNode, { readonly kind: 'provider' }>;
  readonly managedModels: readonly Extract<ApplicationGraphNode, { readonly kind: 'model' }>[];
  readonly reactiveGraph: ApplicationGraph;
  readonly processor: Extract<ApplicationGraphNode, { readonly kind: 'streamProcessor' }>;
  readonly scheduleGraph: ApplicationGraph;
}

function physicalConsumerFixture(
  graph: ApplicationGraph,
  workflowId: string,
): PhysicalConsumerFixture {
  const worker = graph.nodes.find((node) => node.kind === 'workflowWorker');
  const profileProvider = graph.nodes.find((node) =>
    node.kind === 'provider' && node.id === 'provider.workflow-engine.v1alpha1.primary');
  if (worker?.kind !== 'workflowWorker' || profileProvider?.kind !== 'provider') {
    throw new Error('Physical consumer fixture lost its worker or profile provider.');
  }
  const managedGraph = withPhysicalManagedModel(graph, workflowId);
  const reactiveGraph = withPhysicalStreamProcessor(graph, workflowId);
  const scheduleGraph = withPhysicalSchedule(graph);
  if (!inheritApplicationProfileAuthority(graph, managedGraph)
    || !inheritApplicationProfileAuthority(graph, reactiveGraph)
    || !inheritApplicationProfileAuthority(graph, scheduleGraph)) {
    throw new Error('Physical consumer fixture did not inherit current authority.');
  }
  const managedProvider = managedGraph.nodes.find((node) => node.id === 'provider.c251-runtime');
  const managedModels = managedGraph.nodes.filter(
    (node): node is Extract<ApplicationGraphNode, { readonly kind: 'model' }> =>
      node.kind === 'model' && Boolean(node.managed && node.runtime),
  );
  const processor = reactiveGraph.nodes.find((node) => node.id === 'processor.c251-events');
  if (managedProvider?.kind !== 'provider' || processor?.kind !== 'streamProcessor') {
    throw new Error('Physical consumer fixture lost a sibling consumer.');
  }
  return {
    graph,
    worker,
    profileProvider,
    managedGraph,
    managedProvider,
    managedModels,
    reactiveGraph,
    processor,
    scheduleGraph,
  };
}

function physicalConsumerResults(
  fixture: PhysicalConsumerFixture,
  currentProfile: Record<string, unknown>,
): readonly ('accepted' | 'failed')[] {
  const cases: readonly (() => unknown)[] = [
    () => workflowContract(fixture.graph, fixture.worker),
    () => managedModelContract(fixture.managedGraph, fixture.managedProvider as never, fixture.managedModels as never),
    () => streamProcessorWorkflowContract(fixture.reactiveGraph, fixture.processor, 'c251-physical-authority-system'),
    () => applicationHatchetScheduleBindings(fixture.scheduleGraph),
    () => recordPhysicalRegistration(fixture.profileProvider, currentProfile),
  ];
  return cases.map((run) => {
    try {
      run();
      return 'accepted';
    } catch {
      return 'failed';
    }
  });
}

interface PhysicalConsumerDiagnostic {
  readonly entrypoint: 'workflow' | 'managed-model' | 'reactive' | 'schedule' | 'registration';
  readonly result: 'accepted' | 'failed';
  readonly error: string;
}

function physicalConsumerDiagnostics(
  fixture: PhysicalConsumerFixture,
  currentProfile: Record<string, unknown>,
): readonly PhysicalConsumerDiagnostic[] {
  const cases: readonly [PhysicalConsumerDiagnostic['entrypoint'], () => unknown][] = [
    ['workflow', () => workflowContract(fixture.graph, fixture.worker)],
    ['managed-model', () => managedModelContract(fixture.managedGraph, fixture.managedProvider as never, fixture.managedModels as never)],
    ['reactive', () => streamProcessorWorkflowContract(fixture.reactiveGraph, fixture.processor, 'c251-physical-authority-system')],
    ['schedule', () => applicationHatchetScheduleBindings(fixture.scheduleGraph)],
    ['registration', () => recordPhysicalRegistration(fixture.profileProvider, currentProfile)],
  ];
  return cases.map(([entrypoint, run]) => {
    try {
      run();
      return { entrypoint, result: 'accepted', error: '' };
    } catch (error) {
      return {
        entrypoint,
        result: 'failed',
        error: error instanceof Error ? error.message : String(error),
      };
    }
  });
}

function mutateSourceProfile(
  graph: ApplicationGraph,
  profileProviderId: string,
  mutate: (profile: Record<string, unknown>) => void,
): Record<string, unknown> {
  const index = graph.nodes.findIndex((node) =>
    node.kind === 'provider' && node.id === profileProviderId);
  const node = graph.nodes[index];
  if (node?.kind !== 'provider') throw new Error('Source recapture fixture lost its profile provider.');
  const profile = structuredClone(node.config?.profile) as Record<string, unknown>;
  mutate(profile);
  const nodes: ApplicationGraphNode[] = [...graph.nodes];
  nodes[index] = {
    ...node,
    config: { ...node.config, profile: profile as never },
  };
  Reflect.set(graph, 'nodes', nodes);
  return profile;
}

function profileBranches(profile: Record<string, unknown>): Record<string, unknown>[] {
  return structuredClone(profile.branches) as Record<string, unknown>[];
}

function replaceNode(
  graph: ApplicationGraph,
  nodeId: string,
  replace: (node: Extract<ApplicationGraph['nodes'][number], { readonly kind: 'provider' }>) => ApplicationGraph['nodes'][number],
): ApplicationGraph {
  return {
    ...graph,
    nodes: graph.nodes.map((node) =>
      node.kind === 'provider' && node.id === nodeId ? replace(node) : node),
  };
}

function coherentProfileMutation(
  graph: ApplicationGraph,
  profileProviderId: string,
  workflowProviderId: string,
  profile: Record<string, unknown>,
  descriptor: Record<string, unknown>,
): ApplicationGraph {
  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      if (node.kind === 'provider' && node.id === profileProviderId) {
        const mutatedProfile = structuredClone(profile);
        const mutatedDescriptor = {
          ...descriptor,
          discriminator: 'other',
          id: `profile:${String(descriptor.application)}:other`,
        };
        mutatedProfile.descriptor = mutatedDescriptor;
        mutatedProfile.profileId = mutatedDescriptor.id;
        mutatedProfile.selectedBy = 'schema.spec.other';
        return { ...node, config: { ...node.config, profile: mutatedProfile } } as ApplicationGraphNode;
      }
      if (node.kind === 'provider' && node.id === workflowProviderId) {
        return { ...node, config: replacePhysicalProfileSelector(node.config ?? {}) as never } as ApplicationGraphNode;
      }
      return node;
    }),
  };
}

function physicalAuthorityMutation(
  graph: ApplicationGraph,
  profileProviderId: string,
  mode: 'replacement' | 'clone' | 'alias' | 'post-capture' | 'omitted' | 'forged' | 'duplicate' | 'reorder' | 'overwrite',
): ApplicationGraph {
  return {
    ...graph,
    nodes: graph.nodes.map((node) => {
      if (node.kind !== 'provider' || node.id !== profileProviderId) return node;
      const profile = node.config?.profile;
      if (!profile || typeof profile !== 'object' || Array.isArray(profile)) return node;
      const config = { ...(node.config ?? {}) };
      const branches = Array.isArray(Reflect.get(profile, 'branches'))
        ? Reflect.get(profile, 'branches') as readonly Record<string, unknown>[]
        : [];
      if (mode === 'omitted') delete config.profile;
      else if (mode === 'alias') config.profile = { ...profile, selectedBy: 'schema.spec.alias' };
      else if (mode === 'clone') config.profile = { ...structuredClone(profile), selectedBy: 'schema.spec.clone' };
      else if (mode === 'post-capture') {
        config.profile = structuredClone(profile);
        const profileDescriptor = Reflect.get(profile, 'descriptor');
        if (profileDescriptor && typeof profileDescriptor === 'object' && !Array.isArray(profileDescriptor)) {
          (config.profile as Record<string, unknown>).descriptor = {
            ...profileDescriptor,
            discriminator: 'postCaptureForged',
          };
        }
      } else if (mode === 'forged') {
        config.profile = { ...structuredClone(profile), profileId: 'profile:forged', selectedBy: 'schema.spec.forged' };
      } else if (mode === 'duplicate') {
        config.profile = { ...structuredClone(profile), branches: [...branches, ...branches.slice(0, 1)] } as never;
      } else if (mode === 'reorder') {
        config.profile = { ...structuredClone(profile), branches: [...branches].reverse() } as never;
      } else if (mode === 'overwrite') {
        config.profile = { ...structuredClone(profile), profileId: 'profile:overwrite' };
      } else {
        config.profile = { ...structuredClone(profile), profileId: 'profile:replacement' };
      }
      return { ...node, config };
    }),
  };
}

function forgedPhysicalCarrier(graph: ApplicationGraph): ApplicationGraph {
  Object.defineProperty(graph, '__archimancy_profile_authority_context__', {
    value: { resolve: () => ({}) },
    enumerable: false,
    configurable: true,
  });
  return graph;
}

function copiedPhysicalCarrier(source: ApplicationGraph, target: ApplicationGraph): ApplicationGraph {
  for (const key of Reflect.ownKeys(source)) {
    const descriptor = Object.getOwnPropertyDescriptor(source, key);
    if (!descriptor || (typeof key === 'string' && descriptor.enumerable)) continue;
    Object.defineProperty(target, key, descriptor);
  }
  return target;
}

function replacePhysicalProfileSelector(value: unknown): unknown {
  if (typeof value === 'string') return value.replaceAll('schema.spec.profile', 'schema.spec.other');
  if (Array.isArray(value)) return value.map(replacePhysicalProfileSelector);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, candidate]) => [key, replacePhysicalProfileSelector(candidate)]));
  }
  return value;
}

function withPhysicalManagedModel(graph: ApplicationGraph, workflowId: string): ApplicationGraph {
  const model = {
    id: 'model.c251-managed', kind: 'model', name: 'C251Managed', stability: 'stable',
    runtime: { nodeId: 'provider.c251-runtime', secretName: 'database', secretKey: 'url', secretNamespace: 'c251-physical-authority-system', connectionEnvName: 'ARCHIMANCY_DATABASE_C251_URL' },
    managed: {
      store: { nodeId: 'provider.c251-store' }, runtime: { nodeId: 'provider.c251-runtime' }, status: { jsonSchema: { type: 'object' } },
      workflowEngine: { nodeId: 'provider.workflow-engine' },
      workflowBindings: [{ identifier: 'Run', kind: 'workflow', target: { nodeId: workflowId } }], finalizers: [],
    },
  } as unknown as ApplicationGraphNode;
  const runtime = { id: 'provider.c251-runtime', kind: 'provider', name: 'Runtime', stability: 'stable', interface: 'OperatorRuntime', implementation: 'distributed-operator-runtime', config: {} } as unknown as ApplicationGraphNode;
  const store = { id: 'provider.c251-store', kind: 'provider', name: 'Store', stability: 'stable', interface: 'ManagedModelStore', implementation: 'postgres-managed-model-store', config: { schema: 'public' } } as unknown as ApplicationGraphNode;
  const nodes = graph.nodes.map((node) => {
    if (node.id !== workflowId || node.kind !== 'workflow') return node;
    return {
      ...node,
      contract: {
        ...node.contract,
        input: { ...node.contract.input, jsonSchema: node.contract.input?.jsonSchema ?? {} },
        output: { ...node.contract.output, jsonSchema: node.contract.output?.jsonSchema ?? {} },
      },
    } as ApplicationGraphNode;
  });
  return {
    ...graph,
    metadata: { ...graph.metadata, namespace: 'c251-physical-authority-system' },
    nodes: [...nodes, model, runtime, store],
  };
}

function withPhysicalStreamProcessor(graph: ApplicationGraph, workflowId: string): ApplicationGraph {
  const stream = { id: 'stream.c251-events', kind: 'stream', name: 'C251Events', stability: 'stable', partitionUnresolved: [], authorizationUnresolved: [] } as unknown as ApplicationGraphNode;
  const processor = {
    id: 'processor.c251-events', kind: 'streamProcessor', name: 'C251Events', stability: 'stable',
    source: { nodeId: stream.id }, handlerSource: 'export default async function handler() {}', handlerUnresolved: [],
    database: { secretName: 'database', secretKey: 'url', secretNamespace: 'c251-physical-authority-system', connectionEnvName: 'ARCHIMANCY_DATABASE_C251_URL' },
    schedules: [{ alias: 'Run', target: { nodeId: workflowId }, contract: { name: 'c251.physical-authority', version: 'v1', input: {}, output: {} } }],
    workflowEngine: { interface: 'WorkflowEngine', nodeId: 'provider.workflow-engine' }, delivery: 'at-least-once', invocation: 'event', idempotency: 'source-event-id', checkpoint: 'postgres', failure: 'pause', retry: { maxAttempts: 3, initialDelayMs: 100, maxDelayMs: 1000, mode: 'boundedExponentialBackoff', factor: 2 }, deployment: { replicas: 1, concurrency: 1, maxAckPending: 1 }, budgets: { timeoutMs: 1000, maxInputBytes: 1024 },
  } as unknown as ApplicationGraphNode;
  return { ...graph, nodes: [...graph.nodes, stream, processor] };
}

function withPhysicalSchedule(graph: ApplicationGraph): ApplicationGraph {
  const scheduler = {
    id: 'provider.c251-scheduler', kind: 'provider', name: 'Scheduler', stability: 'stable', interface: 'Scheduler', implementation: 'hatchet-scheduler',
    config: { scheduler: { kind: 'hatchet-scheduler' } },
  } as unknown as ApplicationGraphNode;
  const schedule = { id: 'schedule.c251-authority', kind: 'schedule', name: 'C251Schedule', stability: 'stable', scheduler: { interface: 'Scheduler', nodeId: scheduler.id }, definition: { id: 'c251.schedule.v1' } } as unknown as ApplicationGraphNode;
  return { ...graph, nodes: [...graph.nodes, scheduler, schedule] };
}

function recordPhysicalRegistration(
  profileProvider: Extract<ApplicationGraphNode, { readonly kind: 'provider' }>,
  trustedProfile: Record<string, unknown>,
): unknown {
  const profile = profileProvider.config?.profile as Record<string, unknown>;
  const selection = {
    kind: 'application-provider-selection', selector: 'schema.spec.profile',
    cases: Object.fromEntries(['starter', 'external'].map((variant) => [variant, { kind: 'hatchet', name: 'c251-workflows', namespace: 'c251-physical-authority-system', provision: false, workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'c251-worker', namespace: 'c251-physical-authority-system' }, tokenKey: 'HATCHET_CLIENT_TOKEN' }])),
    default: { kind: 'hatchet', name: 'c251-workflows', namespace: 'c251-physical-authority-system', provision: false, workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'c251-worker', namespace: 'c251-physical-authority-system' }, tokenKey: 'HATCHET_CLIENT_TOKEN' },
  };
  const state = {
    defaults: {}, providers: { extensions: { 'WorkflowEngine@v1alpha1': selection } },
    graphNodes: [{ ...profileProvider, config: { ...profileProvider.config, profile } }],
    graphEdges: [], providerRequirements: [], providerBindings: [], workflowHandlers: new Map(), workflowHandlerGroups: new Map(), workflowWorkerDeclarations: new Map(),
  } as never;
  captureApplicationProfileProviderAuthority(state, profileProvider.id, trustedProfile as never);
  grantApplicationProfileAuthority(state, state);
  return recordApplicationWorkflowEngine(state);
}
