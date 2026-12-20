// typecast-file-boundary: Test fixtures preserve literal discriminants while
// exercising compiler shadow emission without loading the compiler's
// worker-backed bundling entrypoints into Bun's test process.
import { createHash } from "node:crypto";
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { ApplicationGraph } from "@archimancy/core";
import {
  type ApplicationCelldRuntimeRelease,
  applicationCelldRuntimeRelease,
} from '@archimancy/deployment-compiler';
import {
  type DeploymentJsonObject,
  applicationDeploymentOutputReference,
  applicationOperationCatalogActivationEnvironment,
  applicationOperationCatalogActivationIntentEnvironment,
  applicationOperationCatalogActivationIntentNodeId,
  applicationOperationCatalogActivationNodeId,
  applicationOperationCatalogActivationIntentOutput,
  digestApplicationDeploymentGraph,
  isApplicationOperationCatalogActivationIntentNode,
  validateApplicationDeploymentGraph,
} from "@archimancy/deployment-contract";
import { afterEach, describe, expect, it } from "vitest";

import {
  applicationGeneratedSecretRequirements,
  applicationHostExecutionNodeIds,
  applicationProviderConsumerWorkloads,
  applicationRequiresCelldArtifact,
  emitApplicationDeploymentGraph,
  withInstallationRuntimeBindings,
  withOperationCatalogActivationIntent,
  withPublishedActorIngressRoutes,
} from "../src/application-deployment-graph.js";

const temporaryDirectories: string[] = [];
const artifactDigest = `sha256:${"a".repeat(64)}`;
const sourceGraphDigest = `sha256:${"b".repeat(64)}`;
const historicalCelldRuntimeRelease = {
  image: 'ghcr.io/denoland/celld@sha256:f47d97c2980aa98aef1d9c42205a313442f48acb606c5987dbb9b32983a23aaf',
  version: 'v0.3.0',
} as const satisfies ApplicationCelldRuntimeRelease;

afterEach(async () => {
  for (const path of temporaryDirectories.splice(0)) {
    await rm(path, { recursive: true, force: true });
  }
});

describe("compiler deployment graph emission", () => {
  it('derives Celld artifact demand from the concrete provider graph', () => {
    const semantic = {
      ...applicationGraph(),
      nodes: [{
        id: 'provider.ActorRuntime',
        kind: 'provider',
        name: 'ActorRuntime',
        stability: 'experimental',
        interface: 'ActorRuntime',
        implementation: 'application-provider-selection',
      }],
    } as unknown as ApplicationGraph;
    const concrete = {
      ...semantic,
      nodes: semantic.nodes.map((node) => ({
        ...node,
        implementation: 'celld-actors',
      })),
    } as ApplicationGraph;

    expect(applicationRequiresCelldArtifact(semantic)).toBe(false);
    expect(applicationRequiresCelldArtifact(concrete)).toBe(true);
  });

  it("keeps a notification consumer's bound delivery kind and defaults only an unbound one to local", () => {
    const graph = {
      ...applicationGraph(),
      metadata: { name: "notify-app", namespace: "notify-system" },
      nodes: [
        { id: "provider.NotificationDelivery.transactional", kind: "provider", interface: "NotificationDelivery", implementation: "disabled" },
        { id: "streamProcessor.bound", kind: "streamProcessor", name: "bound" },
        { id: "streamProcessor.unbound", kind: "streamProcessor", name: "unbound" },
      ],
      edges: ["bound", "unbound"].map(name => ({
        from: { nodeId: "provider.NotificationDelivery.transactional" },
        to: { nodeId: `streamProcessor.${name}` },
        relationship: "provides",
      })),
    } as unknown as ApplicationGraph;
    const bound = withInstallationRuntimeBindings({
      resources: [
        generatedDeployment("boundWorker", "notify-app-bound", "stream-processor", "runtime", "immutable",
          [{ name: "ARCHIMANCY_NOTIFICATION_DELIVERY_KIND", value: "disabled" }]),
        generatedDeployment("unboundWorker", "notify-app-unbound", "stream-processor", "runtime", "immutable"),
      ],
      status: {},
      clusterApiPrerequisites: [],
    } as unknown as Parameters<typeof withInstallationRuntimeBindings>[0], {}, graph, "aws-platform");
    const kind = (name: string) => deploymentEnvironment(bound.resources, name)
      .filter(entry => entry.name === "ARCHIMANCY_NOTIFICATION_DELIVERY_KIND");
    expect(kind("notify-app-bound")).toEqual([{ name: "ARCHIMANCY_NOTIFICATION_DELIVERY_KIND", value: "disabled" }]);
    expect(kind("notify-app-unbound")).toEqual([{ name: "ARCHIMANCY_NOTIFICATION_DELIVERY_KIND", value: "local" }]);
  });

  it("gives an EventLog.rivet workload the engine connection of the selected ActorRuntime.rivet", () => {
    const graph = {
      ...applicationGraph(),
      metadata: { name: "notes", namespace: "notes-system" },
      nodes: [{
        id: "provider.ActorRuntime",
        kind: "provider",
        interface: "ActorRuntime",
        implementation: "rivet-actors",
        config: { actorRuntime: { kind: "rivet-actors", endpoint: "http://rivet.notes-system.svc.cluster.local:6420",
          token: { secret: { apiVersion: "v1", kind: "Secret", name: "rivet-token", namespace: "notes-system" }, key: "token" },
          namespace: "default", pool: "actors" } },
      }],
    } as unknown as ApplicationGraph;
    const transport = [{ name: "ARCHIMANCY_EVENT_TRANSPORT", value: "rivet" }, { name: "ARCHIMANCY_RIVET_STREAM", value: "NOTES" },
      { name: "ARCHIMANCY_RIVET_EVENT_POOL", value: "events" }];
    const bound = withInstallationRuntimeBindings({
      resources: [
        generatedDeployment("processor", "notes-processor", "command-processor", "processor", "immutable", transport),
        generatedDeployment("broker", "notes-broker-processor", "command-processor", "processor", "immutable",
          [{ name: "ARCHIMANCY_NATS_STREAM", value: "NOTES" }]),
      ],
      status: {},
      clusterApiPrerequisites: [],
    } as unknown as Parameters<typeof withInstallationRuntimeBindings>[0], {}, graph, "cluster");
    expect(deploymentEnvironment(bound.resources, "notes-processor")).toEqual(expect.arrayContaining([
      ...transport,
      { name: "ARCHIMANCY_RIVET_ENDPOINT", value: "http://rivet.notes-system.svc.cluster.local:6420" },
      { name: "ARCHIMANCY_RIVET_NAMESPACE", value: "default" },
      { name: "ARCHIMANCY_RIVET_TOKEN", valueFrom: { secretKeyRef: { name: "rivet-token", key: "token" } } },
    ]));
    expect(deploymentEnvironment(bound.resources, "notes-broker-processor").some(entry => String(entry.name).startsWith("ARCHIMANCY_RIVET_"))).toBe(false);
    expect(() => withInstallationRuntimeBindings({
      resources: [generatedDeployment("processor", "notes-processor", "command-processor", "processor", "immutable", transport)],
      status: {},
      clusterApiPrerequisites: [],
    } as unknown as Parameters<typeof withInstallationRuntimeBindings>[0], {}, { ...graph, nodes: [] }, "cluster"))
      .toThrow(/needs an ActorRuntime\.rivet\(\{ endpoint \}\) engine/u);
  });

  it("projects Rivet and provider bindings onto grouped stream processor containers with scoped env names", () => {
    const provider = "provider.NotificationDelivery.primary";
    const graph = {
      ...applicationGraph(),
      metadata: { name: "notes", namespace: "notes-system" },
      nodes: [
        {
          id: "provider.ActorRuntime",
          kind: "provider",
          interface: "ActorRuntime",
          implementation: "rivet-actors",
          config: { actorRuntime: { kind: "rivet-actors", endpoint: "http://rivet.notes-system.svc.cluster.local:6420",
            token: { secret: { apiVersion: "v1", kind: "Secret", name: "rivet-token", namespace: "notes-system" }, key: "token" },
            namespace: "default", pool: "actors" } },
        },
        { id: provider, kind: "provider", interface: "NotificationDelivery", implementation: "smtp" },
        { id: "streamProcessor.a", kind: "streamProcessor", name: "a", database: { nodeId: "db", secretNamespace: "notes-system" }, deployment: { replicas: 1, concurrency: 4, maxAckPending: 4 } },
        { id: "streamProcessor.b", kind: "streamProcessor", name: "b", database: { nodeId: "db", secretNamespace: "notes-system" }, deployment: { replicas: 1, concurrency: 4, maxAckPending: 4 } },
      ],
      edges: [{ from: { nodeId: provider }, to: { nodeId: "streamProcessor.a" }, relationship: "provides" }],
    } as unknown as ApplicationGraph;
    expect([...applicationProviderConsumerWorkloads(graph, new Set([provider]))]).toEqual(["notes-a", "notes-reactions"]);
    const scopedWorkflowEnv = [
      { name: "ARCHIMANCY_SCOPE_S0123456789AB__ARCHIMANCY_WORKFLOW_ENGINE", value: "rivet" },
    ];
    const bound = withInstallationRuntimeBindings({
      resources: [
        generatedDeployment("reactions", "notes-reactions", "reactive-worker", "notes-reactions", "immutable", scopedWorkflowEnv),
      ],
      status: {},
      clusterApiPrerequisites: [],
    } as unknown as Parameters<typeof withInstallationRuntimeBindings>[0], {}, graph, "cluster");
    expect(deploymentEnvironment(bound.resources, "notes-reactions")).toEqual(expect.arrayContaining([
      ...scopedWorkflowEnv,
      { name: "ARCHIMANCY_RIVET_ENDPOINT", value: "http://rivet.notes-system.svc.cluster.local:6420" },
      { name: "ARCHIMANCY_RIVET_NAMESPACE", value: "default" },
      { name: "ARCHIMANCY_RIVET_TOKEN", valueFrom: { secretKeyRef: { name: "rivet-token", key: "token" } } },
    ]));
  });

  it("attributes Rivet actors to ApplicationHost executionNodeIds while leaving Celld actors to their StatefulSet", () => {
    const rivetGraph = {
      ...applicationGraph(),
      metadata: { name: "notes", namespace: "notes-system" },
      nodes: [
        {
          id: "provider.actor-runtime",
          kind: "provider",
          interface: "ActorRuntime",
          implementation: "rivet-actors",
          config: { actorRuntime: { kind: "rivet-actors", endpoint: "http://rivet.notes-system.svc.cluster.local:6420", namespace: "default", pool: "actors" } },
        },
        {
          id: "actor.notes.session",
          kind: "actor",
          name: "session",
          runtime: { nodeId: "provider.actor-runtime" },
        },
      ],
    } as unknown as ApplicationGraph;
    expect(applicationHostExecutionNodeIds(rivetGraph)).toEqual(["actor.notes.session"]);

    const celldGraph = {
      ...rivetGraph,
      nodes: [
        {
          id: "provider.actor-runtime",
          kind: "provider",
          interface: "ActorRuntime",
          implementation: "celld-actors",
          config: { actorRuntime: { kind: "celld-actors" } },
        },
        {
          id: "actor.notes.session",
          kind: "actor",
          name: "session",
          runtime: { nodeId: "provider.actor-runtime" },
        },
      ],
    } as unknown as ApplicationGraph;
    expect(applicationHostExecutionNodeIds(celldGraph)).toEqual([]);
  });

  it("projects the owned in-namespace Rivet service and generated token Secret when ActorRuntime.rivet() omits endpoint on Kubernetes", () => {
    const graph = {
      ...applicationGraph(),
      metadata: { name: "notes", namespace: "notes-system" },
      nodes: [
        {
          id: "provider.actor-runtime",
          kind: "provider",
          interface: "ActorRuntime",
          implementation: "rivet-actors",
          config: { actorRuntime: { kind: "rivet-actors", namespace: "notes-system", pool: "actors" } },
        },
      ],
    } as unknown as ApplicationGraph;
    const bound = withInstallationRuntimeBindings({
      resources: [
        generatedDeployment("workflows", "archimancy-workflows", "workflow-worker", "worker", "immutable", [
          { name: "ARCHIMANCY_WORKFLOW_ENGINE", value: "rivet" },
        ]),
      ],
      status: {},
      clusterApiPrerequisites: [],
    } as unknown as Parameters<typeof withInstallationRuntimeBindings>[0], {}, graph, "cluster");
    expect(deploymentEnvironment(bound.resources, "archimancy-workflows")).toEqual(expect.arrayContaining([
      { name: "ARCHIMANCY_RIVET_ENDPOINT", value: "http://rivet.notes-system.svc.cluster.local:6420" },
      { name: "ARCHIMANCY_RIVET_NAMESPACE", value: "notes-system" },
      { name: "ARCHIMANCY_RIVET_POOL", value: "actors" },
      { name: "ARCHIMANCY_RIVET_TOKEN", valueFrom: { secretKeyRef: { name: "rivet-token", key: "token" } } },
    ]));
  });

  it("concretizes selected inference credentials before runtime-access parity", () => {
    const graph = {
      ...applicationGraph(),
      metadata: { name: "inference-app", namespace: "inference-system" },
      nodes: [
        {
          id: "provider.AI.inference",
          kind: "provider",
          interface: "AI",
          implementation: "application-provider-selection",
        },
        {
          id: "aiAgent.assistant",
          kind: "aiAgent",
          name: "assistant.v1",
        },
      ],
      edges: [{
        from: { nodeId: "provider.AI.inference" },
        to: { nodeId: "aiAgent.assistant" },
        relationship: "provides",
      }],
    } as unknown as ApplicationGraph;
    const deployment = generatedDeployment(
      "assistantAgent",
      "assistant-v1",
      "ai-agent",
      "agent",
      "immutable",
      [{
        name: "ARCHIMANCY_AI_GATEWAY_API_KEY",
        valueFrom: {
          secretKeyRef: {
            name: "${schema.spec.providers.inference.credentialSecretName}",
            key: "${schema.spec.providers.inference.credentialKey}",
          },
        },
      }],
    );

    const bound = withInstallationRuntimeBindings(
      {
        resources: [deployment],
        status: {},
        clusterApiPrerequisites: [],
      } as unknown as Parameters<typeof withInstallationRuntimeBindings>[0],
      {
        providers: {
          inference: {
            credentialSecretName: "inference-app-credentials",
            credentialKey: "apiKey",
          },
        },
      },
      graph,
      "developer",
    );

    const environment = deploymentEnvironment(bound.resources, "assistant-v1");
    expect(environment).toEqual(expect.arrayContaining([{
      name: "ARCHIMANCY_AI_GATEWAY_API_KEY",
      valueFrom: {
        secretKeyRef: {
          name: "inference-app-credentials",
          key: "apiKey",
        },
      },
    }]));
    expect(JSON.stringify(environment)).not.toContain("schema.spec.providers");
  });

  it.each([
    ['credential-free override', undefined, false],
    ['selected credential', { name: 'inference-key', namespace: 'inference-system', key: 'token' }, true],
    ['another Secret', { name: 'other-key', namespace: 'inference-system', key: 'token' }, false],
    ['another key', { name: 'inference-key', namespace: 'inference-system', key: 'other' }, false],
    ['another namespace', { name: 'inference-key', namespace: 'other-system', key: 'token' }, false],
  ] as const)('follows the selected inference binding for %s instead of unrelated installation credentials', async (_name, credentials, expected) => {
    const directory = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-selected-inference-secret-'));
    temporaryDirectories.push(directory);
    const bundlePath = join(directory, 'typekro-composition.json');
    await writeFile(bundlePath, JSON.stringify({ spec: { reactive: [] } }));
    const graph = {
      ...applicationGraph(),
      metadata: { name: 'inference', namespace: 'inference-system' },
      nodes: [{
        id: 'provider.ai.v1alpha1.inference', kind: 'provider', interface: 'AI',
        implementation: 'envoy-ai-gateway',
        config: { ai: { kind: 'envoy-ai-gateway', provision: false, models: {
          fast: { backends: [{ name: 'primary', endpoint: 'http://local-model:8017/v1', ...(credentials ? { credentials } : {}) }] },
        } } },
      }, {
        id: 'aiAgent.assistant', kind: 'aiAgent', name: 'assistant.v1',
      }, {
        id: 'aiAgent.unrelated', kind: 'aiAgent', name: 'unrelated.v1',
      }],
      edges: [
        { from: { nodeId: 'provider.ai.v1alpha1.inference' }, to: { nodeId: 'aiAgent.assistant' }, relationship: 'provides' },
        { from: { nodeId: 'provider.ai.v1alpha1.inference' }, to: { nodeId: 'aiAgent.unrelated' }, relationship: 'provides' },
      ],
    } as unknown as ApplicationGraph;
    const installation = { profile: 'developer', providers: { inference: {
      credentialSecretName: 'inference-key', credentialKey: 'token',
      credentialSource: { kind: 'hostEnvironment', variable: 'UNSELECTED_PROVIDER_KEY' },
    } } };
    const secrets = await applicationGeneratedSecretRequirements(bundlePath, graph.metadata.namespace, graph, installation);
    const inferenceSecrets = secrets.filter(secret => secret.id === 'agentic-managed.inference');
    expect(inferenceSecrets).toHaveLength(expected ? 1 : 0);
    if (expected) expect(inferenceSecrets[0]?.consumers).toEqual(['provider.ai.v1alpha1.inference']);
    const selectedEnvironment = credentials ? [{
      name: 'ARCHIMANCY_AI_GATEWAY_API_KEY',
      valueFrom: { secretKeyRef: { name: credentials.name, key: credentials.key } },
    }] : [];
    const bound = withInstallationRuntimeBindings({
      resources: [
        generatedDeployment('assistantAgent', 'assistant-v1', 'ai-agent', 'agent', 'immutable', selectedEnvironment),
        generatedDeployment('unrelatedAgent', 'unrelated-v1', 'ai-agent', 'agent', 'immutable'),
      ], status: {}, clusterApiPrerequisites: [],
    } as unknown as Parameters<typeof withInstallationRuntimeBindings>[0], installation, graph, 'developer');
    expect(deploymentEnvironment(bound.resources, 'assistant-v1').filter(entry => entry.name === 'ARCHIMANCY_AI_GATEWAY_API_KEY')).toEqual(selectedEnvironment);
    expect(deploymentEnvironment(bound.resources, 'unrelated-v1').some(entry => entry.name === 'ARCHIMANCY_AI_GATEWAY_API_KEY')).toBe(false);
  });

  it.each([
    ['credential-free', undefined, 'apiKey', 'payments-system', false, []],
    ['selected pair', 'payment-key', 'apiKey', 'payments-system', true, ['apiKey', 'webhookSecret']],
    ['another Secret', 'other-key', 'apiKey', 'payments-system', false, []],
    ['another key', 'payment-key', 'other', 'payments-system', false, []],
    ['another namespace', 'payment-key', 'apiKey', 'other-system', false, []],
    ['one selected key', 'payment-key', 'apiKey', 'payments-system', false, ['apiKey']],
    ['authored schema references', '${schema.spec.providers.payments.secretName}', '${schema.spec.providers.payments.apiKeyKey}', 'payments-system', true, ['apiKey', 'webhookSecret']],
  ] as const)('follows selected payment credentials for %s', async (_label, name, key, namespace, includeWebhook, expectedKeys) => {
    const directory = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-selected-payment-secret-'));
    temporaryDirectories.push(directory);
    const bundlePath = join(directory, 'typekro-composition.json');
    await writeFile(bundlePath, JSON.stringify({ spec: { reactive: [] } }));
    const reference = (secretName: string, secretKey: string) => ({
      secret: { apiVersion: 'v1', kind: 'Secret', name: secretName, namespace }, key: secretKey,
    });
    const base = paymentApplicationGraph();
    const graph = { ...base, metadata: { name: 'payments', namespace: 'payments-system' },
      nodes: base.nodes.map(node => node.kind === 'provider' && node.interface === 'PaymentProvider'
        ? { ...node, implementation: name ? 'stripe' : 'local-simulated', config: {
          callableRuntime: { kind: 'runtime', runtime: { env: {}, secretEnv: name ? {
            ARCHIMANCY_PAYMENT_API_KEY: reference(name, key),
            ...(includeWebhook ? { ARCHIMANCY_PAYMENT_WEBHOOK_SECRET: reference(name, 'webhookSecret') } : {}),
          } : {} } },
        } } : node),
    } as unknown as ApplicationGraph;
    const installation = { profile: 'developer', providers: { payments: {
      secretName: 'payment-key', apiKeyKey: 'apiKey', webhookSecretKey: 'webhookSecret',
      credentialSource: { kind: 'hostEnvironment', apiKeyVariable: 'UNSELECTED_PAYMENT_KEY', webhookSecretVariable: 'UNSELECTED_WEBHOOK_KEY' },
    } } };
    const secrets = (await applicationGeneratedSecretRequirements(bundlePath, graph.metadata.namespace, graph, installation))
      .filter(secret => secret.id === 'agentic-managed.payments');
    expect(secrets).toHaveLength(expectedKeys.length ? 1 : 0);
    if (expectedKeys.length) {
      expect(Object.keys(secrets[0]?.values ?? {}).sort()).toEqual([...expectedKeys].sort());
      expect(secrets[0]?.consumers).toEqual(['provider.payment-provider.v1alpha1.primary']);
    }
    const bound = withInstallationRuntimeBindings({ resources: [
      generatedDeployment('billing', 'billing', 'typed-http', 'http', 'immutable'),
      generatedDeployment('unrelated', 'unrelated', 'reactive-worker', 'runtime', 'immutable'),
    ], status: {}, clusterApiPrerequisites: [] } as unknown as Parameters<typeof withInstallationRuntimeBindings>[0], installation, graph, 'developer');
    const environment = deploymentEnvironment(bound.resources, 'billing')
      .filter(entry => entry.name === 'ARCHIMANCY_PAYMENT_API_KEY' || entry.name === 'ARCHIMANCY_PAYMENT_WEBHOOK_SECRET');
    expect(environment).toHaveLength(expectedKeys.length);
    expect(environment).toEqual(expect.arrayContaining(expectedKeys.map(secretKey => ({
      name: secretKey === 'apiKey' ? 'ARCHIMANCY_PAYMENT_API_KEY' : 'ARCHIMANCY_PAYMENT_WEBHOOK_SECRET',
      valueFrom: { secretKeyRef: { name: 'payment-key', key: secretKey } },
    }))));
    expect(deploymentEnvironment(bound.resources, 'unrelated').some(entry => typeof entry.name === 'string' && entry.name.startsWith('ARCHIMANCY_PAYMENT_'))).toBe(false);
  });

  it('confines disjoint payment keys to their selected provider workloads', async () => {
    const directory = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-disjoint-payment-keys-'));
    temporaryDirectories.push(directory);
    const bundlePath = join(directory, 'typekro-composition.json');
    await writeFile(bundlePath, JSON.stringify({ spec: { reactive: [] } }));
    const provider = (id: string, key: string) => ({
      id, kind: 'provider', name: id, stability: 'stable', interface: 'PaymentProvider', implementation: 'stripe',
      config: { callableRuntime: { kind: 'runtime', runtime: { env: {}, secretEnv: {
        [key === 'apiKey' ? 'ARCHIMANCY_PAYMENT_API_KEY' : 'ARCHIMANCY_PAYMENT_WEBHOOK_SECRET']: {
          secret: { apiVersion: 'v1', kind: 'Secret', name: 'payment-key', namespace: 'payments-system' }, key,
        },
      } } } },
    });
    const graph = { ...applicationGraph(), metadata: { name: 'payments', namespace: 'payments-system' },
      nodes: [provider('provider.api', 'apiKey'), provider('provider.webhook', 'webhookSecret'),
        ...['api-consumer', 'webhook-consumer', 'both-consumer', 'unrelated'].map(name => ({
          id: `server.${name}`, kind: 'server', name, stability: 'stable', routes: [],
        })),
      ],
      edges: [['provider.api', 'api-consumer'], ['provider.webhook', 'webhook-consumer'],
        ['provider.api', 'both-consumer'], ['provider.webhook', 'both-consumer']].map(([id, workload]) => ({
          from: { nodeId: id }, to: { nodeId: `server.${workload}` }, relationship: 'provides',
        })),
    } as unknown as ApplicationGraph;
    const installation = { profile: 'developer', providers: { payments: {
      secretName: 'payment-key', apiKeyKey: 'apiKey', webhookSecretKey: 'webhookSecret',
      credentialSource: { kind: 'hostEnvironment', apiKeyVariable: 'SELECTED_PAYMENT_KEY', webhookSecretVariable: 'SELECTED_WEBHOOK_KEY' },
    } } };
    const secrets = (await applicationGeneratedSecretRequirements(bundlePath, graph.metadata.namespace, graph, installation, 'developer'))
      .filter(secret => secret.id === 'agentic-managed.payments');
    expect(secrets).toHaveLength(1);
    expect(Object.keys(secrets[0]?.values ?? {}).sort()).toEqual(['apiKey', 'webhookSecret']);
    expect(secrets[0]?.consumers).toEqual(['provider.api', 'provider.webhook']);
    const bound = withInstallationRuntimeBindings({ resources: ['api-consumer', 'webhook-consumer', 'both-consumer', 'unrelated']
      .map(name => generatedDeployment(name, name, 'typed-http', 'http', 'immutable')),
      status: {}, clusterApiPrerequisites: [],
    } as unknown as Parameters<typeof withInstallationRuntimeBindings>[0], installation, graph, 'developer');
    const keys = (name: string) => deploymentEnvironment(bound.resources, name)
      .filter(entry => typeof entry.name === 'string' && entry.name.startsWith('ARCHIMANCY_PAYMENT_'))
      .map(entry => entry.valueFrom).sort((left, right) => JSON.stringify(left).localeCompare(JSON.stringify(right)));
    const reference = (key: string) => ({ secretKeyRef: { name: 'payment-key', key } });
    expect(keys('api-consumer')).toEqual([reference('apiKey')]);
    expect(keys('webhook-consumer')).toEqual([reference('webhookSecret')]);
    expect(keys('both-consumer')).toEqual([reference('apiKey'), reference('webhookSecret')]);
    expect(keys('unrelated')).toEqual([]);
  });

  it.each([
    ['developer', 'production', []],
    ['production', 'developer', ['apiKey']],
  ] as const)('uses selected %s rather than legacy %s for payment generation and placement', async (selected, legacy, expectedKeys) => {
    const directory = await mkdtemp(join(process.env.TMPDIR ?? '/tmp', 'archimancy-payment-profile-authority-'));
    temporaryDirectories.push(directory);
    const bundlePath = join(directory, 'typekro-composition.json');
    await writeFile(bundlePath, JSON.stringify({ spec: { reactive: [] } }));
    const credentialFree = { kind: 'runtime', runtime: { env: {}, secretEnv: {} } };
    const graph = { ...paymentApplicationGraph(), metadata: { name: 'payments', namespace: 'payments-system' },
      nodes: paymentApplicationGraph().nodes.map(node => node.kind === 'provider' && node.interface === 'PaymentProvider'
        ? { ...node, config: { callableRuntime: { kind: 'profileSelection', selector: '${schema.spec.profile}',
          cases: { developer: credentialFree, production: { kind: 'runtime', runtime: { env: {}, secretEnv: {
            ARCHIMANCY_PAYMENT_API_KEY: { secret: { apiVersion: 'v1', kind: 'Secret', name: 'payment-key', namespace: 'payments-system' }, key: 'apiKey' },
          } } } }, default: credentialFree,
        } } } : node),
    } as unknown as ApplicationGraph;
    const installation = { profile: legacy, providers: { payments: {
      secretName: 'payment-key', apiKeyKey: 'apiKey', webhookSecretKey: 'webhookSecret',
      credentialSource: { kind: 'hostEnvironment', apiKeyVariable: 'SELECTED_PAYMENT_KEY', webhookSecretVariable: 'UNSELECTED_WEBHOOK_KEY' },
    } } };
    const secrets = (await applicationGeneratedSecretRequirements(bundlePath, graph.metadata.namespace, graph, installation, selected))
      .filter(secret => secret.id === 'agentic-managed.payments');
    expect(secrets).toHaveLength(expectedKeys.length ? 1 : 0);
    expect(Object.keys(secrets[0]?.values ?? {}).sort()).toEqual([...expectedKeys]);
    const bound = withInstallationRuntimeBindings({ resources: [generatedDeployment('billing', 'billing', 'typed-http', 'http', 'immutable')],
      status: {}, clusterApiPrerequisites: [],
    } as unknown as Parameters<typeof withInstallationRuntimeBindings>[0], installation, graph, selected);
    expect(deploymentEnvironment(bound.resources, 'billing')
      .filter(entry => entry.name === 'ARCHIMANCY_PAYMENT_API_KEY' || entry.name === 'ARCHIMANCY_PAYMENT_WEBHOOK_SECRET')
      .map(entry => entry.valueFrom)).toEqual(expectedKeys.map(key => ({ secretKeyRef: { name: 'payment-key', key } })));
  });

  it("projects actor credentials only into actor-backed containers in a consolidated query gateway", () => {
    const graph = {
      ...applicationGraph(),
      metadata: { name: "actor-query", namespace: "actor-query" },
      nodes: [{
        id: "provider.ActorRuntime",
        kind: "provider",
        interface: "ActorRuntime",
        implementation: "celld-actors",
      }],
    } as unknown as ApplicationGraph;
    const deployment = generatedDeployment(
      "actorQueryGateway",
      "actor-query-gateways-envelope",
      "query-gateway",
      "actor-query",
      "immutable",
      [{ name: "ARCHIMANCY_ACTOR_RUNTIME_REQUIRED", value: "true" }],
    );
    const template = deployment.template;
    const podSpec = template.spec.template.spec;
    const materialized = {
      resources: [{
        ...deployment,
        template: {
          ...template,
          spec: {
            ...template.spec,
            template: {
              ...template.spec.template,
              spec: {
                ...podSpec,
                containers: [
                  ...podSpec.containers,
                  { name: "ordinary-query", image: "immutable", env: [] },
                ],
              },
            },
          },
        },
      }],
      status: {},
      clusterApiPrerequisites: [],
    };

    const bound = withInstallationRuntimeBindings(
      materialized as unknown as Parameters<typeof withInstallationRuntimeBindings>[0],
      {},
      graph,
      "test",
    );
    const boundResource = bound.resources[0] as unknown as {
      readonly template: {
        readonly spec: {
          readonly template: {
            readonly spec: {
              readonly containers: readonly Record<string, unknown>[];
            };
          };
        };
      };
    };
    const containers = boundResource.template.spec.template.spec.containers;
    const environment = (name: string) => Reflect.get(
      containers.find((container) => container.name === name)!,
      "env",
    ) as readonly Record<string, unknown>[];

    expect(environment("actor-query")).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "ARCHIMANCY_ACTOR_ENDPOINT" }),
      expect.objectContaining({ name: "ARCHIMANCY_ACTOR_AUTHORIZATION" }),
    ]));
    expect(environment("ordinary-query")).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "ARCHIMANCY_ACTOR_ENDPOINT" }),
    ]));
  });

  it('attributes only public gateway facades to ApplicationHost', () => {
    const graph = {
      ...applicationGraph(),
      nodes: [
        { id: 'provider.application-host', kind: 'provider', interface: 'ApplicationHost', implementation: 'managed-application-host' },
        {
          id: 'gateway.web', kind: 'gateway', name: 'web', visibility: 'public',
          materialization: 'generatedDeployment', queries: [{ nodeId: 'query.documents' }], subscriptions: [{ nodeId: 'subscription.documents' }],
        },
        {
          id: 'gateway.tools', kind: 'gateway', name: 'tools', visibility: 'internal',
          materialization: 'generatedDeployment', queries: [{ nodeId: 'query.tools' }], subscriptions: [],
        },
      ],
    } as unknown as ApplicationGraph;

    expect(applicationHostExecutionNodeIds(graph)).toEqual(['gateway.web']);
  });

  it('attributes runtime-only public command handlers without treating the command contract as executable', () => {
    const graph = {
      ...applicationGraph(),
      nodes: [{
        id: 'gateway.web', kind: 'gateway', name: 'web', visibility: 'public',
        materialization: 'runtimeOnly', queries: [], subscriptions: [],
        commands: [{ command: { nodeId: 'command.create' }, handler: { nodeId: 'handler.create' } }],
      }],
    } as unknown as ApplicationGraph;

    expect(applicationHostExecutionNodeIds(graph)).toEqual(['gateway.web', 'handler.create']);
  });

  it("maps callable provider use to the exact generated execution workloads", () => {
    const provider = "provider.acquisition-provider.v1alpha1.primary";
    const graph = {
      ...applicationGraph(),
      metadata: { name: "placement", namespace: "placement" },
      nodes: [
        {
          id: "provider.ApplicationHost",
          kind: "provider",
          interface: "ApplicationHost",
          config: { host: { name: "placement-app" } },
        },
        {
          id: "provider.Scheduler",
          kind: "provider",
          interface: "Scheduler",
          config: {},
        },
        {
          id: "provider.Scheduler.qualified",
          kind: "provider",
          interface: "Scheduler",
          config: { qualification: { name: "external" } },
        },
        { id: provider, kind: "provider", interface: "AcquisitionProvider" },
        { id: "server.public", kind: "server", name: "public" },
        { id: "streamProcessor.events", kind: "streamProcessor", name: "events" },
        {
          id: "workflowWorker.jobs",
          kind: "workflowWorker",
          name: "jobs",
          handlers: [{ nodeId: "taskHandler.acquire" }],
        },
        { id: "taskHandler.acquire", kind: "taskHandler", name: "acquire" },
        { id: "aiAgent.researcher", kind: "aiAgent", name: "researcher" },
        { id: "aiAgent.unrelated", kind: "aiAgent", name: "unrelated" },
        { id: "actor.workspace", kind: "actor", name: "workspace" },
        {
          id: "schedule.local",
          kind: "schedule",
          name: "local",
          scheduler: { nodeId: "provider.Scheduler" },
        },
        {
          id: "schedule.external",
          kind: "schedule",
          name: "external",
          scheduler: { nodeId: "provider.Scheduler.qualified" },
        },
      ],
      edges: [
        "server.public",
        "streamProcessor.events",
        "taskHandler.acquire",
        "aiAgent.researcher",
        "actor.workspace",
        "schedule.local",
        "schedule.external",
      ].map((nodeId) => ({
        from: { nodeId: provider },
        to: { nodeId },
        relationship: "provides" as const,
      })),
    } as unknown as ApplicationGraph;

    expect([
      ...applicationProviderConsumerWorkloads(graph, new Set([provider])),
    ].sort()).toEqual([
      "jobs",
      "placement-app",
      "placement-events",
      "placement-schedule-control",
      "public",
      "researcher",
    ]);
  });

  it("maps workflow-only schedule consumers to the dedicated control worker", () => {
    const provider = "provider.schedule-state";
    const graph = {
      ...applicationGraph(),
      metadata: { name: "scheduled-jobs", namespace: "jobs" },
      nodes: [
        {
          id: "provider.Scheduler",
          kind: "provider",
          interface: "Scheduler",
          config: {},
        },
        {
          id: "provider.Scheduler.external",
          kind: "provider",
          interface: "Scheduler",
          config: { qualification: { name: "external" } },
        },
        { id: provider, kind: "provider", interface: "TransactionalDatabase" },
        {
          id: "schedule.local",
          kind: "schedule",
          name: "local",
          scheduler: { nodeId: "provider.Scheduler" },
        },
        {
          id: "schedule.external",
          kind: "schedule",
          name: "external",
          scheduler: { nodeId: "provider.Scheduler.external" },
        },
      ],
      edges: ["schedule.local", "schedule.external"].map((nodeId) => ({
        from: { nodeId: provider },
        to: { nodeId },
        relationship: "provides" as const,
      })),
    } as unknown as ApplicationGraph;

    expect([
      ...applicationProviderConsumerWorkloads(graph, new Set([provider])),
    ]).toEqual(["scheduled-jobs-schedule-control"]);
  });

  it("binds the internal-operation Secret to typed HTTP workflow gateway callers", async () => {
    const directory = await mkdtemp(
      join(process.env.TMPDIR ?? "/tmp", "archimancy-http-workflow-secret-"),
    );
    temporaryDirectories.push(directory);
    const bundlePath = join(directory, "typekro-bundle.json");
    await writeFile(bundlePath, JSON.stringify({ spec: {} }));
    const graph = {
      apiVersion: "archimancy.applicationGraph/v1alpha1",
      kind: "ApplicationGraph",
      metadata: { name: "workflow-http", namespace: "workflow-http" },
      nodes: [
        {
          id: "server.public-api",
          kind: "server",
          name: "public-api",
          routes: [{
            id: "start",
            method: "POST",
            path: "/start",
            functionNative: {
              workflowBindings: [{
                identifier: "provision",
                target: { nodeId: "workflow.tenant.provision.v1" },
              }],
            },
          }],
        },
        {
          id: "workflow-worker.main",
          kind: "workflowWorker",
          name: "main",
        },
      ],
      edges: [],
      providerRequirements: [],
      providerBindings: [],
    } as unknown as ApplicationGraph;

    const requirements = await applicationGeneratedSecretRequirements(
      bundlePath,
      graph.metadata.namespace,
      graph,
      {},
    );

    expect(requirements).toContainEqual(
      expect.objectContaining({
        namespace: "workflow-http",
        name: "workflow-http-internal-operation",
        consumers: ["server.public-api", "workflow-worker.main"],
      }),
    );
  });

  it('materializes a StructuredGeneration environment credential only for workflow consumers', async () => {
    const directory = await mkdtemp(
      join(process.env.TMPDIR ?? '/tmp', 'archimancy-generation-secret-'),
    );
    temporaryDirectories.push(directory);
    const bundlePath = join(directory, 'typekro-bundle.json');
    await writeFile(bundlePath, JSON.stringify({ spec: {} }));
    const graph = {
      apiVersion: 'archimancy.applicationGraph/v1alpha1',
      kind: 'ApplicationGraph',
      metadata: { name: 'generation-proof', namespace: 'generation-proof' },
      nodes: [{
        id: 'provider.structured-generation.v1alpha1.content',
        kind: 'provider',
        name: 'StructuredGeneration.content',
        stability: 'experimental',
        interface: 'StructuredGeneration',
        implementation: 'structured-generation-http',
        config: {
          kind: 'structured-generation-http',
          endpoint: 'https://openrouter.ai/api/v1',
          credential: {
            apiVersion: 'archimancy.configurationBinding/v1alpha1',
            kind: 'secret',
            source: 'environment',
            reference: 'OPENROUTER_API_KEY',
            required: true,
          },
        },
      }, {
        id: 'provider.structured-generation',
        kind: 'provider',
        name: 'StructuredGeneration',
        stability: 'experimental',
        interface: 'StructuredGeneration',
        implementation: 'structured-generation-http',
        config: {
          aliasOf: 'provider.structured-generation.v1alpha1.content',
          kind: 'structured-generation-http',
          endpoint: 'https://openrouter.ai/api/v1',
          credential: {
            apiVersion: 'archimancy.configurationBinding/v1alpha1',
            kind: 'secret',
            source: 'environment',
            reference: 'OPENROUTER_API_KEY',
            required: true,
          },
        },
      }, {
        id: 'workflow-worker.generation-proof',
        kind: 'workflowWorker',
        name: 'generation-proof',
      }, {
        id: 'server.public',
        kind: 'server',
        name: 'public',
        routes: [],
      }],
      edges: [],
      providerRequirements: [],
      providerBindings: [],
    } as unknown as ApplicationGraph;

    const requirements = await applicationGeneratedSecretRequirements(
      bundlePath,
      graph.metadata.namespace,
      graph,
      {},
    );

    expect(requirements).toContainEqual({
      id: expect.stringMatching(/^structured-generation\.[a-f0-9]{12}$/),
      namespace: 'generation-proof',
      name: expect.stringMatching(/^archimancy-structured-generation-[a-f0-9]{12}$/),
      referenceMode: 'staticIdentity',
      values: {
        apiKey: { kind: 'hostEnvironment', name: 'OPENROUTER_API_KEY' },
      },
      consumers: ['workflow-worker.generation-proof'],
    });
    expect(requirements.filter((requirement) =>
      requirement.values.apiKey?.kind === 'hostEnvironment')).toHaveLength(1);
    expect(JSON.stringify(requirements)).not.toContain('resolved-secret-value');
  });

  it('projects external database environment bindings without provider infrastructure or plaintext', async () => {
    const directory = await mkdtemp(
      join(process.env.TMPDIR ?? '/tmp', 'archimancy-external-database-secret-'),
    );
    temporaryDirectories.push(directory);
    const bundlePath = join(directory, 'typekro-bundle.json');
    await writeFile(bundlePath, JSON.stringify({ spec: {} }));
    const secretBinding = (reference: string) => ({
      apiVersion: 'archimancy.configurationBinding/v1alpha1',
      kind: 'secret',
      source: 'environment',
      reference,
      required: true,
    });
    const graph = {
      apiVersion: 'archimancy.applicationGraph/v1alpha1',
      kind: 'ApplicationGraph',
      metadata: { name: 'external-data', namespace: 'application' },
      nodes: [{
        id: 'provider.TransactionalDatabase.primary',
        kind: 'provider',
        name: 'TransactionalDatabase.primary',
        interface: 'TransactionalDatabase',
        implementation: 'postgres',
        config: {
          transactionalDatabase: {
            kind: 'postgres',
            name: 'primary-external',
            namespace: 'application',
            provision: false,
            ownership: 'external',
            connectionSecret: {
              apiVersion: 'v1',
              kind: 'Secret',
              name: 'primary-external-connection',
              namespace: 'application',
            },
            externalConnection: {
              kind: 'environment',
              host: 'postgres.example.test',
              port: 5432,
              database: 'application',
              user: secretBinding('POSTGRES_USER'),
              password: secretBinding('POSTGRES_PASSWORD'),
              tls: { mode: 'verify-full', ca: secretBinding('POSTGRES_CA') },
            },
          },
        },
      }, {
        id: 'provider.AnalyticalDatabase.analytics',
        kind: 'provider',
        name: 'AnalyticalDatabase.analytics',
        interface: 'AnalyticalDatabase',
        implementation: 'clickhouse',
        config: {
          analyticalDatabase: {
            kind: 'clickhouse',
            name: 'analytics-external',
            namespace: 'application',
            provision: false,
            endpoint: 'https://clickhouse.example.test',
            credentialsSecret: {
              apiVersion: 'v1',
              kind: 'Secret',
              name: 'analytics-external-credentials',
              namespace: 'application',
            },
            externalConnection: {
              kind: 'environment',
              endpoint: 'https://clickhouse.example.test',
              database: 'application',
              credentials: secretBinding('CLICKHOUSE_CREDENTIALS'),
            },
          },
        },
      }],
      edges: [],
      providerRequirements: [],
      providerBindings: [],
    } as unknown as ApplicationGraph;

    const requirements = await applicationGeneratedSecretRequirements(
      bundlePath,
      graph.metadata.namespace,
      graph,
      {},
    );

    expect(requirements).toEqual(expect.arrayContaining([
      expect.objectContaining({
        name: 'primary-external-connection',
        consumers: ['provider.TransactionalDatabase.primary'],
        values: expect.objectContaining({
          username: { kind: 'hostEnvironment', name: 'POSTGRES_USER' },
          password: { kind: 'hostEnvironment', name: 'POSTGRES_PASSWORD' },
          'ca.pem': { kind: 'hostEnvironment', name: 'POSTGRES_CA' },
          uri: expect.objectContaining({ kind: 'template' }),
        }),
      }),
      expect.objectContaining({
        name: 'analytics-external-credentials',
        consumers: ['provider.AnalyticalDatabase.analytics'],
        values: {
          username: { kind: 'hostEnvironmentJson', name: 'CLICKHOUSE_CREDENTIALS', property: 'username' },
          password: { kind: 'hostEnvironmentJson', name: 'CLICKHOUSE_CREDENTIALS', property: 'password' },
        },
      }),
    ]));
    const serialized = JSON.stringify(requirements);
    expect(serialized).not.toContain('resolved-postgres-password');
    expect(serialized).not.toContain('resolved-clickhouse-password');
  });

  it("binds internal-operation authority only to generated gateways whose artifacts consume it", async () => {
    const directory = await mkdtemp(
      join(process.env.TMPDIR ?? "/tmp", "archimancy-gateway-secret-"),
    );
    temporaryDirectories.push(directory);
    const bundlePath = join(directory, "typekro-bundle.json");
    await writeFile(bundlePath, JSON.stringify({
      spec: {
        reactive: [
          {
            name: "public",
            nodeId: "gateway.public",
            kind: "queryGateway",
            frameworkCredentials: [
              { kind: "context", environmentName: "ARCHIMANCY_CONTEXT_SECRET" },
            ],
          },
          {
            name: "internal",
            nodeId: "gateway.internal",
            kind: "queryGateway",
            frameworkCredentials: [
              {
                kind: "internal-operation",
                environmentName: "ARCHIMANCY_INTERNAL_OPERATION_SECRET",
              },
            ],
          },
        ],
      },
    }));
    const graph = {
      apiVersion: "archimancy.applicationGraph/v1alpha1",
      kind: "ApplicationGraph",
      metadata: { name: "gateway-proof", namespace: "gateway-proof" },
      nodes: [
        { id: "actor.worker", kind: "actor", name: "worker" },
        {
          id: "gateway.public",
          kind: "gateway",
          materialization: "generatedDeployment",
        },
        {
          id: "gateway.internal",
          kind: "gateway",
          materialization: "generatedDeployment",
        },
      ],
      edges: [],
      providerRequirements: [],
      providerBindings: [],
    } as unknown as ApplicationGraph;

    const requirements = await applicationGeneratedSecretRequirements(
      bundlePath,
      graph.metadata.namespace,
      graph,
      {},
    );

    expect(requirements).toContainEqual(expect.objectContaining({
      name: "gateway-proof-internal-operation",
      consumers: ["actor.worker", "gateway.internal"],
    }));
  });

  it("gives lakehouse publishers only their publication cursor", async () => {
    const directory = await mkdtemp(
      join(process.env.TMPDIR ?? "/tmp", "archimancy-lakehouse-secret-"),
    );
    temporaryDirectories.push(directory);
    const bundlePath = join(directory, "typekro-bundle.json");
    await writeFile(bundlePath, JSON.stringify({ spec: {} }));
    const graph = {
      ...applicationGraph(),
      metadata: { name: "analytics", namespace: "analytics" },
      nodes: [
        ...applicationGraph().nodes,
        {
          id: "lakehouse-publication.usage",
          kind: "lakehousePublication",
          name: "usage",
        },
      ],
    } as unknown as ApplicationGraph;

    const requirements = await applicationGeneratedSecretRequirements(
      bundlePath,
      graph.metadata.namespace,
      graph,
      {},
    );

    expect(requirements).toContainEqual(expect.objectContaining({
      name: "analytics-lakehouse-cursor",
      consumers: ["lakehouse-publication.usage"],
    }));
    expect(requirements.map(({ name }) => name)).not.toContain(
      "analytics-internal-operation",
    );
  });

  it("routes only the public actor protocol through the application Ingress", () => {
    const graph = publicRealtimeActorGraph();
    const resources = withPublishedActorIngressRoutes([{
      id: "applicationIngress",
      template: {
        apiVersion: "networking.k8s.io/v1",
        kind: "Ingress",
        metadata: { name: "actor-proof-ingress", namespace: "actor-proof" },
        spec: { rules: [{ host: "actor-proof.localhost", http: { paths: [{ path: "/", pathType: "Prefix", backend: { service: { name: "actor-proof-http", port: { number: 3000 } } } }] } }] },
      },
    }], graph, graph.nodes.find((node) => node.kind === "provider" && node.interface === "ActorRuntime") as never);
    expect(resources[0]?.template).toMatchObject({
      spec: { rules: [{ http: { paths: [
        { path: "/__archimancy/v1/actors", backend: { service: { name: "actor-proof-actors", port: { number: 8080 } } } },
        { path: "/", backend: { service: { name: "actor-proof-http" } } },
      ] } }] },
    });
    expect(() => withPublishedActorIngressRoutes([], graph, graph.nodes.find((node) => node.kind === "provider" && node.interface === "ActorRuntime") as never)).toThrow(/generated Ingress/u);
  });

  it("ships readable runtime inputs and esbuild for the non-root Celld deploy Job", async () => {
    const directory = await mkdtemp(
      join(process.env.TMPDIR ?? "/tmp", "archimancy-celld-artifact-"),
    );
    temporaryDirectories.push(directory);
    const bundlePath = join(directory, "typekro-bundle.json");
    const operatorContext = join(directory, 'celld-operator');
    await mkdir(operatorContext, { recursive: true });
    const operatorDockerfile = join(operatorContext, 'Dockerfile');
    const operatorManifest = join(operatorContext, 'operator-manifest.json');
    await writeFile(operatorDockerfile, 'FROM scratch\n');
    await writeFile(operatorManifest, JSON.stringify({
      spec: {
        bundle: { buildIdentityDigest: sourceGraphDigest },
        container: {
          build: { context: operatorContext, dockerfile: operatorDockerfile },
          image: { repository: 'yehudacohen/archimancy-celld-operator', tag: 'source-test' },
        },
      },
    }));
    await writeFile(bundlePath, JSON.stringify({ spec: {
      operators: [{ name: 'archimancy-celld-operator', manifest: operatorManifest }],
    } }));
    await writeFile(
      join(directory, "resources.json"),
      JSON.stringify([{
        apiVersion: "kro.run/v1alpha1",
        kind: "ResourceGraphDefinition",
        metadata: { name: "actor-proof" },
        spec: {
          schema: { apiVersion: "v1alpha1", kind: "ActorProof", spec: { name: "string" }, status: { ready: "boolean" } },
          resources: [{
            id: "actorProofHttp",
            template: {
              apiVersion: "v1",
              kind: "Service",
              metadata: { name: "actor-proof-api", namespace: "actor-proof", labels: { "app.kubernetes.io/component": "typed-http" } },
              spec: {
                selector: { "app.kubernetes.io/component": "typed-http" },
                ports: [{ name: "http", port: 8080, targetPort: "http" }],
              },
            },
          }],
        },
      }]),
    );

    const emitted = await emitApplicationDeploymentGraph({
      outputDirectory: dirname(bundlePath),
      bundlePath,
      projectRoot: directory,
      graph: celldApplicationGraph(),
      sourceGraphDigest,
      compilerVersion: "0.8.0",
      context: "orbstack",
      controlPlaneNamespace: "actor-proof",
      instance: "actor-proof",
      profile: "test",
      strategy: "direct",
      installationSpec: { name: "actor-proof", namespace: "actor-proof" },
    });
    const artifact = emitted.graph.nodes.find(({ id }) => id === "artifact.celld-runtime");
    expect(artifact?.kind).toBe("artifact");
    if (!artifact || artifact.kind !== "artifact") throw new Error("celld artifact was not emitted");
    const dockerfilePath = String(artifact.spec.sourceDescriptor.dockerfilePath);
    const dockerfile = await readFile(dockerfilePath, "utf8");
    const worker = await readFile(join(dockerfilePath, '..', 'worker.mjs'), 'utf8');
    const wrangler = JSON.parse(
      await readFile(join(dockerfilePath, '..', 'wrangler.jsonc'), 'utf8'),
    ) as { readonly compatibility_flags?: readonly string[] };
    expect(dockerfile).toContain("AS esbuild");
    expect(dockerfile).toContain("npm install --global --ignore-scripts=false esbuild@0.28.1");
    expect(dockerfile).toContain("COPY --from=esbuild --chmod=0555");
    expect(dockerfile).toContain('COPY --chown=65532:65532 --chmod=0444 worker.mjs wrangler.jsonc runtime-artifact.json /app/');
    expect(dockerfile).toContain(`FROM ${applicationCelldRuntimeRelease.image}`);
    expect(dockerfile.trimEnd()).toMatch(/USER 65532:65532$/u);
    expect(worker).not.toContain('node:async_hooks');
    expect(wrangler.compatibility_flags).toContain('nodejs_compat');
    expect(worker).not.toContain('@kubernetes/client-node');
    expect(emitted.graph.edges).toContainEqual({
      from: "artifact.celld-runtime",
      to: "direct.provider.ActorRuntime.celld",
      relationship: "requiresOutput",
      output: "immutableReference",
    });
    expect(emitted.graph.edges).toContainEqual({
      from: 'artifact.operator.archimancy-celld-operator',
      to: 'direct.provider.ActorRuntime.celld-operator',
      relationship: 'requiresOutput',
      output: 'immutableReference',
    });
    expect(emitted.graph.edges).not.toContainEqual({
      from: "artifact.celld-runtime",
      to: "kubernetes.application",
      relationship: "requiresOutput",
      output: "immutableReference",
    });
    expect(emitted.graph.edges).toContainEqual({
      from: "external.provider.ActorRuntime.celld-authorization",
      to: "direct.provider.ActorRuntime.celld",
      relationship: "requiresReady",
    });
    expect(emitted.graph.edges).toContainEqual({
      from: "direct.provider.ActorRuntime.celld",
      to: "kubernetes.application",
      relationship: "requiresReady",
    });

    const historical = await emitApplicationDeploymentGraph({
      outputDirectory: dirname(bundlePath),
      bundlePath,
      projectRoot: directory,
      graph: celldApplicationGraph(),
      sourceGraphDigest,
      compilerVersion: '0.8.0',
      context: 'orbstack',
      controlPlaneNamespace: 'actor-proof',
      instance: 'actor-proof',
      profile: 'test',
      strategy: 'direct',
      installationSpec: { name: 'actor-proof', namespace: 'actor-proof' },
      celldRuntimeRelease: historicalCelldRuntimeRelease,
    });
    const historicalArtifact = historical.graph.nodes.find(({ id }) => id === 'artifact.celld-runtime');
    const historicalFleet = historical.graph.nodes.find(({ id }) => id === 'direct.provider.ActorRuntime.celld');
    expect(historicalArtifact).toMatchObject({
      kind: 'artifact',
      spec: {
        sourceDescriptor: {
          baseImage: historicalCelldRuntimeRelease.image,
          runtimeManifest: { celldVersion: historicalCelldRuntimeRelease.version },
        },
      },
    });
    expect(historicalFleet).toMatchObject({
      kind: 'kubernetesDirect',
      spec: {
        configuration: {
          fleet: { artifact: { celldVersion: historicalCelldRuntimeRelease.version } },
        },
      },
    });
  });

  it("projects external OTLP signals and namespace-scoped Secret inputs into every Kubernetes runtime", async () => {
    const directory = await mkdtemp(
      join(process.env.TMPDIR ?? "/tmp", "archimancy-external-otlp-"),
    );
    temporaryDirectories.push(directory);
    const bundlePath = join(directory, "typekro-bundle.json");
    await writeFile(bundlePath, JSON.stringify({ spec: {} }));
    await writeFile(join(directory, "resources.json"), JSON.stringify([{
      apiVersion: "kro.run/v1alpha1",
      kind: "ResourceGraphDefinition",
      metadata: { name: "telemetry" },
      spec: {
        schema: { apiVersion: "v1alpha1", kind: "Telemetry", spec: { name: "string" }, status: { ready: "boolean" } },
        resources: [
          generatedDeployment("telemetryHttp", "telemetry-http", "typed-http", "http", "example.test/http@sha256:immutable"),
          generatedDeployment("telemetryWorker", "telemetry-worker", "stream-processor", "runtime", "example.test/worker@sha256:immutable"),
        ],
      },
    }]));
    const graph = externalOtlpApplicationGraph();
    const request = {
      outputDirectory: dirname(bundlePath),
      bundlePath,
      projectRoot: directory,
      graph,
      sourceGraphDigest,
      compilerVersion: "0.8.0",
      context: "orbstack",
      controlPlaneNamespace: "telemetry",
      instance: "telemetry",
      profile: "external",
      strategy: "direct" as const,
      installationSpec: { name: "telemetry", namespace: "telemetry" },
    };
    const emitted = await emitApplicationDeploymentGraph(request);
    const host = emitted.graph.nodes.find(({ id }) => id === "kubernetes.application");
    const resources = host?.kind === "kubernetesComposition"
      ? host.spec.materialized?.resources ?? []
      : [];
    for (const workload of ["telemetry-http", "telemetry-worker"]) {
      expect(deploymentEnvironment(resources, workload)).toEqual(expect.arrayContaining([
        { name: "OTEL_EXPORTER_OTLP_ENDPOINT", value: "https://otel.example.test/tenant/demo" },
        { name: "ARCHIMANCY_OTLP_SIGNALS", value: "traces,logs" },
        { name: "ARCHIMANCY_OTLP_HEADER_NAME", value: "x-otel-token" },
        { name: "ARCHIMANCY_OTLP_HEADER_VALUE", valueFrom: { secretKeyRef: { name: "otel-auth", key: "token" } } },
        { name: "ARCHIMANCY_OTLP_CA_PEM", valueFrom: { secretKeyRef: { name: "otel-ca", key: "ca.crt" } } },
        { name: "ARCHIMANCY_OTLP_SERVER_NAME", value: "otel.example.test" },
      ]));
    }

    const crossNamespaceGraph = externalOtlpApplicationGraph("shared-observability");
    await expect(emitApplicationDeploymentGraph({ ...request, graph: crossNamespaceGraph }))
      .rejects.toThrow(/cannot be mounted by runtime workloads in namespace telemetry/u);
  });

  it("binds one deploy-owned catalog activation intent into every generated runtime workload", async () => {
    const directory = await mkdtemp(join(process.env.TMPDIR ?? "/tmp", "archimancy-activation-intent-"));
    temporaryDirectories.push(directory);
    const bundlePath = join(directory, "typekro-bundle.json");
    await writeFile(join(directory, "resources.json"), JSON.stringify([{
      apiVersion: "kro.run/v1alpha1",
      kind: "ResourceGraphDefinition",
      metadata: { name: "notes" },
      spec: {
        schema: { apiVersion: "v1alpha1", kind: "Notes", spec: { name: "string" }, status: { ready: "boolean" } },
        resources: [
          generatedDeployment("notesHttp", "notes-http", "typed-http", "http", "example.test/http@sha256:immutable"),
          generatedDeployment("notesWorker", "notes-worker", "stream-processor", "runtime", "example.test/worker@sha256:immutable"),
          generatedDeployment("notesCache", "notes-cache", "cache", "cache", "example.test/cache@sha256:immutable"),
        ],
      },
    }]));
    const emit = async (spec: Record<string, unknown>) => {
      await writeFile(bundlePath, JSON.stringify({ spec }));
      const emitted = await emitApplicationDeploymentGraph({
        outputDirectory: directory,
        bundlePath,
        projectRoot: directory,
        graph: applicationGraph(),
        sourceGraphDigest,
        compilerVersion: "0.8.0",
        context: "orbstack",
        controlPlaneNamespace: "notes-system",
        instance: "notes",
        profile: "test",
        strategy: "direct",
        installationSpec: { name: "notes", namespace: "notes-system" },
      });
      const host = emitted.graph.nodes.find(({ id }) => id === "kubernetes.application");
      const resources = host?.kind === "kubernetesComposition" ? host.spec.materialized?.resources ?? [] : [];
      const intent = (name: string) => deploymentEnvironment(resources, name)
        .filter(entry => entry.name === applicationOperationCatalogActivationIntentEnvironment);
      return { graph: emitted.graph, intent };
    };

    const withoutCatalog = await emit({});
    expect(withoutCatalog.graph.nodes.some(isApplicationOperationCatalogActivationIntentNode)).toBe(false);
    expect(withoutCatalog.intent("notes-http")).toEqual([]);

    const withCatalog = await emit({ operationCatalog: { revision: "sha256:catalog-r1" } });
    const intent = withCatalog.graph.nodes.find(isApplicationOperationCatalogActivationIntentNode);
    expect(intent?.spec).toMatchObject({ configuration: { revision: "sha256:catalog-r1" } });
    const binding = [{
      name: applicationOperationCatalogActivationIntentEnvironment,
      value: applicationDeploymentOutputReference(
        applicationOperationCatalogActivationIntentNodeId,
        applicationOperationCatalogActivationIntentOutput,
      ),
    }];
    expect(withCatalog.intent("notes-http")).toEqual(binding);
    expect(withCatalog.intent("notes-worker")).toEqual(binding);
    expect(withCatalog.intent("notes-cache")).toEqual([]);
    expect(validateApplicationDeploymentGraph(withCatalog.graph).valid).toBe(true);
    // A deploy with no retained migration reaches no database, so its workloads keep activating.
    const host = withCatalog.graph.nodes.find(({ id }) => id === "kubernetes.application");
    const resources = host?.kind === "kubernetesComposition" ? host.spec.materialized?.resources ?? [] : [];
    expect(deploymentEnvironment(resources, "notes-http")
      .filter(entry => entry.name === applicationOperationCatalogActivationEnvironment)).toEqual([]);
  });

  it("binds the deploy activation step's intent and verify mode into every runtime workload when the deploy activates", () => {
    // typecast: the generated Deployment fixtures are plain JSON resources.
    const resources = [
      generatedDeployment("notesHttp", "notes-http", "typed-http", "http", "example.test/http@sha256:immutable",
        [{ name: applicationOperationCatalogActivationEnvironment, value: "activate" }]),
      generatedDeployment("notesCache", "notes-cache", "cache", "cache", "example.test/cache@sha256:immutable"),
    ] as unknown as readonly DeploymentJsonObject[];
    const materialized = withOperationCatalogActivationIntent({ resources }, "deploy");
    expect(deploymentEnvironment(materialized.resources, "notes-http")).toEqual([
      {
        name: applicationOperationCatalogActivationIntentEnvironment,
        value: applicationDeploymentOutputReference(
          applicationOperationCatalogActivationNodeId,
          applicationOperationCatalogActivationIntentOutput,
        ),
      },
      { name: applicationOperationCatalogActivationEnvironment, value: "verify" },
    ]);
    expect(deploymentEnvironment(materialized.resources, "notes-cache")).toEqual([]);
  });

  it("projects ClickStack authorization from its generated Secret into telemetry runtimes", async () => {
    const directory = await mkdtemp(
      join(process.env.TMPDIR ?? "/tmp", "archimancy-clickstack-auth-"),
    );
    temporaryDirectories.push(directory);
    const bundlePath = join(directory, "typekro-bundle.json");
    await writeFile(bundlePath, JSON.stringify({ spec: {} }));
    await writeFile(join(directory, "resources.json"), JSON.stringify([{
      apiVersion: "kro.run/v1alpha1",
      kind: "ResourceGraphDefinition",
      metadata: { name: "telemetry" },
      spec: {
        schema: { apiVersion: "v1alpha1", kind: "Telemetry", spec: { name: "string" }, status: { ready: "boolean" } },
        resources: [
          generatedDeployment("telemetryHttp", "telemetry-http", "typed-http", "http", "example.test/http@sha256:immutable"),
        ],
      },
    }]));
    const graph = clickStackApplicationGraph();
    const emitted = await emitApplicationDeploymentGraph({
      outputDirectory: dirname(bundlePath),
      bundlePath,
      projectRoot: directory,
      graph,
      sourceGraphDigest,
      compilerVersion: "0.8.0",
      context: "orbstack",
      controlPlaneNamespace: "default",
      instance: "telemetry",
      profile: "dedicated",
      strategy: "direct",
      installationSpec: { name: "telemetry", namespace: "telemetry" },
    });
    const host = emitted.graph.nodes.find(({ id }) => id === "kubernetes.application");
    const resources = host?.kind === "kubernetesComposition"
      ? host.spec.materialized?.resources ?? []
      : [];
    expect(deploymentEnvironment(resources, "telemetry-http")).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "OTEL_EXPORTER_OTLP_ENDPOINT" }),
      { name: "ARCHIMANCY_OTLP_HEADER_NAME", value: "authorization" },
      {
        name: "ARCHIMANCY_OTLP_HEADER_VALUE",
        valueFrom: {
          secretKeyRef: {
            name: "telemetry-observability-credentials",
            key: "hyperdx-api-key",
          },
        },
      },
    ]));
    expect(JSON.stringify(emitted.graph.runtimeAccess)).not.toContain("kind\":\"random");
  });

  it("keeps production-capable host credential values outside portable state", async () => {
    const directory = await mkdtemp(
      join(process.env.TMPDIR ?? "/tmp", "archimancy-host-environment-"),
    );
    temporaryDirectories.push(directory);
    const bundlePath = join(directory, "typekro-bundle.json");
    const syntheticContainer = (name: string, image: string) => ({
      image,
      contextPath: join(directory, name),
      dockerfilePath: join(directory, name, "Dockerfile"),
      baseImage: "node:22",
      command: ["node", `/app/${name}.mjs`],
      sourceDigest: artifactDigest,
    });
    await writeFile(bundlePath, JSON.stringify({ spec: {
      http: [{
        name: "billing",
        serverId: "server.billing",
        executionNodeIds: ["server.billing"],
        digest: artifactDigest,
        container: syntheticContainer("billing", "archimancy.local/billing:synthetic"),
      }],
      reactive: ([
        ["deliver-billable-usage-create", "streamProcessor.deliver-billable-usage-create"],
        ["deliver-requested-notification-create", "streamProcessor.deliver-requested-notification-create"],
        ["unrelated", "streamProcessor.unrelated"],
      ] as const).map(([name, nodeId]) => ({
        name,
        nodeId,
        executionNodeIds: [nodeId],
        kind: "streamProcessorWorker",
        digest: artifactDigest,
        container: syntheticContainer(name, `archimancy.local/${name}:synthetic`),
        ...(name === "deliver-billable-usage-create"
          ? {
              credentialProjections: [{
                target: "kubernetes",
                namespace: "notes-system",
                name: "${schema.spec.providers.payments.secretName}",
                keys: ["${schema.spec.providers.payments.apiKeyKey}"],
              }],
            }
          : {}),
      })),
    } }));
    await writeFile(
      join(directory, "resources.json"),
      JSON.stringify([
        {
          apiVersion: "kro.run/v1alpha1",
          kind: "ResourceGraphDefinition",
          metadata: { name: "notes" },
          spec: {
            schema: {
              apiVersion: "v1alpha1",
              kind: "Notes",
              spec: { name: "string" },
              status: { ready: "boolean" },
            },
            resources: [
              {
                id: "applicationHost",
                template: {
                  apiVersion: "apps/v1",
                  kind: "Deployment",
                  metadata: {
                    name: "notes-app",
                    namespace: "notes-system",
                    labels: {
                      "app.kubernetes.io/component": "application-host",
                    },
                  },
                  spec: {
                    template: {
                      spec: {
                        containers: [
                          {
                            name: "application",
                            image: "immutable",
                            env: [],
                          },
                        ],
                      },
                    },
                  },
                },
              },
              generatedDeployment(
                "billingHttp",
                "billing",
                "typed-http",
                "http",
                "archimancy.local/billing:synthetic",
                [
                  { name: "ARCHIMANCY_CONTEXT_SECRET", valueFrom: { secretKeyRef: { name: "notes-context", key: "key" } } },
                  { name: "ARCHIMANCY_PAYMENT_API_KEY", valueFrom: { secretKeyRef: { name: "${schema.spec.providers.payments.secretName}", key: "${schema.spec.providers.payments.apiKeyKey}" } } },
                ],
              ),
              generatedDeployment(
                "usageProcessor",
                "notes-reactive-envelope",
                "reactive-worker",
                "notes-deliver-billable-usage-create",
                "archimancy.local/deliver-billable-usage-create:synthetic",
              ),
              generatedDeployment(
                "notificationProcessor",
                "notes-deliver-requested-notification-create",
                "stream-processor",
                "runtime",
                "archimancy.local/deliver-requested-notification-create:synthetic",
              ),
              generatedDeployment(
                "unrelatedProcessor",
                "notes-unrelated",
                "stream-processor",
                "runtime",
                "archimancy.local/unrelated:synthetic",
              ),
            ],
          },
        },
      ]),
    );
    await mkdir(join(directory, "application-host"));
    await writeFile(
      join(directory, "application-host", "application-host.json"),
      JSON.stringify({
        metadata: { name: "notes-app" },
        spec: {
          namespace: "notes-system",
          image: "archimancy.local/notes-app:synthetic",
          artifactDigest,
          cursorSecret: { name: "notes-cursor", key: "key" },
        },
      }),
    );
    const installationSpec = {
      name: "notes",
      profile: "dedicated",
      providers: {
        inference: {
          credentialSecretName: "notes-inference",
          credentialSource: {
            kind: "hostEnvironment",
            variable: "SYNTHETIC_INFERENCE_KEY",
          },
        },
        payments: {
          secretName: "notes-payments",
          credentialSource: {
            kind: "hostEnvironment",
            apiKeyVariable: "SYNTHETIC_STRIPE_KEY",
            webhookSecretVariable: "SYNTHETIC_STRIPE_WEBHOOK",
          },
        },
        notifications: {
          host: "smtp.example.test",
          port: 587,
          secure: false,
          secretName: "notes-notifications",
          senderEmail: "notices@example.test",
          senderName: "Notes",
          credentialSource: {
            kind: "hostEnvironment",
            usernameVariable: "SYNTHETIC_SMTP_USERNAME",
            passwordVariable: "SYNTHETIC_SMTP_PASSWORD",
          },
        },
      },
    };
    const emitted = await emitApplicationDeploymentGraph({
      outputDirectory: dirname(bundlePath),
      bundlePath,
      projectRoot: directory,
      graph: paymentApplicationGraph(),
      sourceGraphDigest,
      compilerVersion: "0.7.0",
      context: "orbstack",
      controlPlaneNamespace: "default",
      instance: "notes",
      profile: "dedicated",
      strategy: "kro",
      installationSpec,
    });
    const encoded = JSON.stringify(emitted.graph);
    expect(encoded).toContain("SYNTHETIC_INFERENCE_KEY");
    expect(encoded).toContain("SYNTHETIC_STRIPE_KEY");
    expect(encoded).toContain("SYNTHETIC_SMTP_USERNAME");
    expect(encoded).toContain("SYNTHETIC_SMTP_PASSWORD");
    expect(encoded).not.toContain("actual-inference-value");
    expect(
      emitted.graph.nodes.filter(
        (node) =>
          node.kind === "externalProvider"
          && node.spec.resourceType === "kubernetesGeneratedSecret",
      ),
    // The selected payments, notifications and host/context credentials are
    // generated effects. This graph declares no inference provider.
    ).toHaveLength(4);
    expect(emitted.graph.nodes.some(node => node.id === 'external.generated-secret.agentic-managed.inference')).toBe(false);
    const host = emitted.graph.nodes
      .find((node) => node.id === "kubernetes.application");
    const materialized = host?.kind === "kubernetesComposition"
      ? JSON.stringify(host.spec.materialized)
      : "";
    expect(materialized).toContain("ARCHIMANCY_PAYMENT_API_KEY");
    expect(materialized).toContain("ARCHIMANCY_PAYMENT_WEBHOOK_SECRET");
    expect(materialized).toContain("ARCHIMANCY_NOTIFICATION_SMTP_USERNAME");
    expect(materialized).toContain("ARCHIMANCY_NOTIFICATION_SMTP_PASSWORD");
    expect(materialized).not.toContain("STRIPE_SECRET_KEY");
    expect(materialized).not.toContain("actual-smtp-password");
    expect(JSON.stringify(emitted.graph.runtimeAccess))
      .not.toContain("schema.spec.providers.payments");
    expect(JSON.stringify(emitted.graph.runtimeAccess))
      .toContain("notes-payments");
    const resources = host?.kind === "kubernetesComposition"
      ? host.spec.materialized?.resources ?? []
      : [];
    expect(deploymentEnvironment(resources, "billing")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "ARCHIMANCY_PROFILE_VARIANT", value: "dedicated" }),
        expect.objectContaining({
          name: "ARCHIMANCY_PAYMENT_API_KEY",
          valueFrom: { secretKeyRef: { name: "notes-payments", key: "apiKey" } },
        }),
      ]),
    );
    expect(
      deploymentEnvironment(
        resources,
        "notes-reactive-envelope",
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: "ARCHIMANCY_PAYMENT_API_KEY" }),
      ]),
    );
    expect(
      deploymentEnvironment(
        resources,
        "notes-deliver-requested-notification-create",
      ),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: "ARCHIMANCY_PROFILE_VARIANT",
          value: "dedicated",
        }),
        expect.objectContaining({
          name: "ARCHIMANCY_NOTIFICATION_DELIVERY_KIND",
          value: "smtp",
        }),
        expect.objectContaining({
          name: "ARCHIMANCY_NOTIFICATION_SMTP_HOST",
          value: "smtp.example.test",
        }),
        expect.objectContaining({
          name: "ARCHIMANCY_NOTIFICATION_SMTP_USERNAME",
        }),
      ]),
    );
    expect(deploymentEnvironment(resources, "billing"))
      .not.toEqual(expect.arrayContaining([
        expect.objectContaining({ name: "ARCHIMANCY_NOTIFICATION_SMTP_PASSWORD" }),
      ]));
    expect(deploymentEnvironment(resources, "notes-unrelated")).toEqual([]);
    expect(deploymentEnvironment(resources, "notes-app")).toEqual([]);
  });

  it("shadow-emits deterministic deployment data without preparing artifacts", async () => {
    const directory = await mkdtemp(join(process.env.TMPDIR ?? "/tmp", "archimancy-deployment-"));
    temporaryDirectories.push(directory);
    const bundlePath = join(directory, "typekro-bundle.json");
    const manifestPath = join(directory, "operator-manifest.json");
    const implementationPlan = {
      schemaVersion: 'archimancy.implementationPlan/v1alpha1' as const,
      application: 'notes',
      profile: {
        id: 'local',
        digest: `sha256:${'c'.repeat(64)}`,
        provenance: [],
      },
      bindings: [],
      implementations: [],
      dependencies: [],
    };
    const implementationPlansPath = join(directory, 'application-implementation-plans.json');
    const implementationPlansSource = JSON.stringify({
      apiVersion: 'archimancy.implementationPlanSet/v1alpha1',
      application: 'notes',
      plans: [implementationPlan],
    });
    await writeFile(implementationPlansPath, implementationPlansSource);
    await writeFile(
      bundlePath,
      JSON.stringify({
        spec: {
          implementationPlans: {
            apiVersion: 'archimancy.implementationPlanSet/v1alpha1',
            path: implementationPlansPath,
            digest: `sha256:${createHash('sha256').update(implementationPlansSource).digest('hex')}`,
          },
          agents: [
            generatedContainerEntry("researcher", "agent"),
          ],
          mcp: [
            generatedContainerEntry("tools", "mcp"),
          ],
          http: [
            { ...generatedContainerEntry("public-api", "typed-http"), databaseConsumerNodeIds: ["model.z", "model.a"] },
          ],
          managedModels: [
            generatedContainerEntry("notes-managed-models", "managed-model-operator"),
          ],
          operators: [
            {
              name: "notes-operator",
              manifest: "operator-manifest.json",
            },
          ],
        },
      }),
    );
    await writeFile(
      manifestPath,
      JSON.stringify({
        spec: {
          bundle: { digest: artifactDigest, buildIdentityDigest: artifactDigest },
          container: {
            build: {
              context: "./generated/operator",
              dockerfile: "Dockerfile.archimancy-runtime",
            },
            image: {
              repository: "registry.example/archimancy/notes-operator",
              tag: "source",
            },
          },
        },
      }),
    );
    await writeFile(
      join(directory, "resources.json"),
      JSON.stringify([
        applicationOwnedCrd(),
        {
          ...applicationOwnedCrd(),
          metadata: {
            ...applicationOwnedCrd().metadata,
            namespace: "${ownedCrd.metadata.namespace}",
          },
        },
        {
          apiVersion: "kro.run/v1alpha1",
          kind: "ResourceGraphDefinition",
          metadata: { name: "notes" },
          spec: {
            schema: {
              apiVersion: "v1alpha1",
              kind: "Notes",
              spec: { name: "string" },
              status: { ready: "boolean" },
            },
            resources: [
              {
                id: "notesConfig",
                template: {
                  apiVersion: "v1",
                  kind: "ConfigMap",
                  metadata: { name: "${schema.spec.name}" },
                },
              },
            ],
          },
        },
      ]),
    );

    const request = {
      outputDirectory: dirname(bundlePath),
      bundlePath,
      projectRoot: directory,
      graph: applicationGraph(),
      sourceGraphDigest,
      compilerVersion: "0.6.0",
      context: "orbstack",
      controlPlaneNamespace: "archimancy-system",
      instance: "notes",
      profile: "local",
      strategy: "kro" as const,
      installationSpec: { name: "notes", namespace: "notes" },
    };
    const first = await emitApplicationDeploymentGraph(request);
    const second = await emitApplicationDeploymentGraph(request);
    // The emitter writes only where its caller points it: a compiled bundle folder (often reviewed evidence whose
    // digests later steps check) stays byte-identical when the graph is emitted elsewhere.
    const folderDigests = async () => Object.fromEntries(await Promise.all((await readdir(directory, { recursive: true, withFileTypes: true }))
      .filter((entry) => entry.isFile())
      .map(async (entry) => [join(entry.parentPath, entry.name), createHash("sha256").update(await readFile(join(entry.parentPath, entry.name))).digest("hex")])));
    const before = await folderDigests();
    const elsewhere = await mkdtemp(join(process.env.TMPDIR ?? "/tmp", "archimancy-deployment-output-"));
    temporaryDirectories.push(elsewhere);
    const relocated = await emitApplicationDeploymentGraph({ ...request, outputDirectory: elsewhere });
    expect(relocated.path).toBe(join(elsewhere, "application-deployment-graph.json"));
    expect(relocated.applicationPlanPath).toBe(join(elsewhere, "application-plan.json"));
    expect(relocated.digest).toBe(first.digest);
    expect(await folderDigests()).toEqual(before);
    const { outputDirectory: _omitted, ...withoutOutput } = request;
    // typecast: a caller that omits the required output directory, as untyped JavaScript could.
    await expect(emitApplicationDeploymentGraph(withoutOutput as typeof request)).rejects.toThrow(/requires an absolute outputDirectory/u);
    await expect(emitApplicationDeploymentGraph({ ...request, outputDirectory: "relative" })).rejects.toThrow(/requires an absolute outputDirectory/u);
    expect(await folderDigests()).toEqual(before);
    const httpArtifact = first.graph.nodes.find(node => node.kind === 'artifact' && node.id === 'artifact.http.public-api');
    expect(httpArtifact?.kind === 'artifact' && httpArtifact.spec.databaseConsumerNodeIds).toEqual(['model.a', 'model.z']);
    const originalBundle = await readFile(bundlePath, 'utf8');
    const malformedBundle = JSON.parse(originalBundle);
    malformedBundle.spec.http[0].databaseConsumerNodeIds = ['model.a', 'model.a'];
    await writeFile(bundlePath, JSON.stringify(malformedBundle));
    await expect(emitApplicationDeploymentGraph(request)).rejects.toThrow(/databaseConsumerNodeIds/);
    await writeFile(bundlePath, originalBundle);


    expect(validateApplicationDeploymentGraph(first.graph).valid).toBe(true);
    expect(first.artifactCount).toBe(5);
    expect(first.digest).toBe(second.digest);
    expect(first.digest).toBe(digestApplicationDeploymentGraph(first.graph));
    expect(first.graph.nodes.map(({ id }) => id)).toEqual([
      "artifact.agent.researcher",
      "artifact.http.public-api",
      "artifact.managed-model-operator.notes-managed-models",
      "artifact.mcp.tools",
      "artifact.operator.notes-operator",
      "direct.namespace.control-plane",
      "direct.namespace.workload",
      expect.stringMatching(/^direct\.crd\./),
      "kubernetes.application",
    ]);
    expect(
      first.graph.nodes.filter((node) => node.kind === "kubernetesDirect"),
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          lifecycle: {
            ownership: "shared",
            deletion: "retain",
            adoption: "createOrAdoptExact",
          },
          spec: expect.objectContaining({
            compositionId: "archimancy-custom-resource-definition",
            configuration: expect.objectContaining({
              name: "entries.notes.archimancy.com",
              manifest: expect.objectContaining({
                metadata: { name: "entries.notes.archimancy.com" },
              }),
            }),
          }),
        }),
        expect.objectContaining({
          id: "direct.namespace.workload",
          spec: expect.objectContaining({
            compositionId: "archimancy-namespace",
            configuration: { name: "notes" },
          }),
        }),
      ]),
    );
    expect(
      first.graph.nodes.find(
        (node) => node.kind === "kubernetesComposition",
      )?.spec.materialized,
    ).toMatchObject({
      resources: [{ id: "notesConfig" }],
      status: { ready: "boolean" },
    });
    expect(JSON.parse(await readFile(first.path, "utf8"))).toMatchObject({
      apiVersion: "archimancy.deploymentGraph/v1alpha1",
      metadata: {
        identity: {
          connection: { provider: "kubernetes", cluster: "orbstack" },
          instance: "notes",
        },
      },
    });
    expect(JSON.parse(await readFile(first.applicationPlanPath, 'utf8'))).toMatchObject({
      resolution: {
        implementationPlan: {
          schemaVersion: 'archimancy.implementationPlan/v1alpha1',
          application: 'notes',
          profile: { id: 'local' },
        },
      },
    });

    const fresh = await emitApplicationDeploymentGraph({
      ...request,
      profileTransition: {
        apiVersion: "archimancy.profileTransitionPlan/v1alpha1",
        installation: { namespace: "archimancy-system", name: "notes" },
        mode: "fresh",
        entries: [],
        acknowledgements: [],
      },
    });
    const unchanged = await emitApplicationDeploymentGraph({
      ...request,
      profileTransition: {
        apiVersion: "archimancy.profileTransitionPlan/v1alpha1",
        installation: { namespace: "archimancy-system", name: "notes" },
        mode: "unchanged",
        entries: [],
        acknowledgements: [],
      },
    });
    expect(fresh.digest).toBe(unchanged.digest);
    expect(fresh.graph.metadata.profileTransition).toBeUndefined();
    expect(unchanged.graph.metadata.profileTransition).toBeUndefined();

    const transition = await emitApplicationDeploymentGraph({
      ...request,
      profileTransition: {
        apiVersion: "archimancy.profileTransitionPlan/v1alpha1",
        installation: { namespace: "archimancy-system", name: "notes" },
        mode: "transition",
        entries: [
          {
            qualification: "TransactionalDatabase@v1alpha1:primary",
            from: "starter",
            to: "dedicated",
            kind: "replace",
          },
        ],
        acknowledgements: ["reviewed-transition"],
      },
    });
    expect(transition.graph.metadata.profileTransition).toMatchObject({
      mode: "transition",
      acknowledgements: ["reviewed-transition"],
    });
    expect(transition.digest).not.toBe(fresh.digest);

    await writeFile(implementationPlansPath, `${implementationPlansSource}\n`);
    await expect(emitApplicationDeploymentGraph(request)).rejects.toThrow(
      /Implementation-plan artifact digest mismatch/u,
    );

  });
});

function applicationGraph(): ApplicationGraph {
  return {
    apiVersion: "archimancy.appGraph/v1alpha1",
    kind: "ApplicationGraph",
    metadata: { name: "notes" },
    nodes: [],
    edges: [],
    providerRequirements: [],
    providerBindings: [],
    compatibility: {
      stablePublicApis: [],
      documentedInternalContracts: [],
      experimentalSurfaces: [],
      postV3Surfaces: [],
      labels: [],
    },
  };
}

function externalOtlpApplicationGraph(secretNamespace = "telemetry"): ApplicationGraph {
  return {
    ...applicationGraph(),
    metadata: { name: "telemetry", namespace: "telemetry" },
    nodes: [{
      id: "provider.Observability",
      kind: "provider",
      name: "Observability",
      stability: "stable",
      interface: "Observability",
      implementation: "otlp",
      config: {
        observability: {
          kind: "otlp",
          endpoint: "https://otel.example.test/tenant/demo",
          protocol: "http/protobuf",
          signals: ["traces", "logs"],
          authentication: {
            secret: { apiVersion: "v1", kind: "Secret", name: "otel-auth", namespace: secretNamespace },
            key: "token",
            header: "x-otel-token",
          },
          tls: {
            trust: "custom-ca",
            certificateAuthority: { apiVersion: "v1", kind: "Secret", name: "otel-ca", namespace: secretNamespace },
            key: "ca.crt",
            serverName: "otel.example.test",
          },
        },
      },
    }],
  } as unknown as ApplicationGraph;
}

function clickStackApplicationGraph(): ApplicationGraph {
  return {
    ...applicationGraph(),
    metadata: { name: "telemetry", namespace: "telemetry" },
    nodes: [{
        id: "provider.Observability",
        kind: "provider",
        name: "Observability",
        stability: "stable",
        interface: "Observability",
        implementation: "clickstack",
        config: {
          observability: {
            kind: "clickstack",
            namespace: "telemetry",
            policy: {},
            retention: {},
          },
        },
      }],
  } as unknown as ApplicationGraph;
}

function paymentApplicationGraph(): ApplicationGraph {
  return {
    ...applicationGraph(),
    metadata: { name: "notes", namespace: "notes-system" },
    // typecast: this focused deployment test supplies only the node fields
    // consumed by credential placement; graph construction tests validate the
    // complete producer contracts separately.
    nodes: [
      {
        id: "provider.ApplicationHost",
        kind: "provider",
        name: "ApplicationHost",
        stability: "stable",
        interface: "ApplicationHost",
        implementation: "managed-application-host",
        config: {
          host: {
            kind: "managed-application-host",
            name: "notes-app",
            namespace: "notes-system",
            port: 3000,
          },
        },
      },
      {
        id: "provider.payment-provider.v1alpha1.primary",
        kind: "provider",
        name: "PaymentProvider",
        stability: "stable",
        interface: "PaymentProvider",
        implementation: "stripe",
        config: {
          profile: {
            branches: [{
              variant: "dedicated",
              implementation: "stripe",
            }],
          },
        },
      },
      {
        id: "server.billing",
        kind: "server",
        name: "billing",
        stability: "stable",
        routes: [],
      },
      {
        id: "streamProcessor.deliver-billable-usage-create",
        kind: "streamProcessor",
        name: "deliver-billable-usage-create",
        stability: "stable",
      },
      {
        id: "streamProcessor.unrelated",
        kind: "streamProcessor",
        name: "unrelated",
        stability: "stable",
      },
      {
        id: "provider.notification-delivery.v1alpha1.transactional",
        kind: "provider",
        name: "NotificationDelivery",
        stability: "stable",
        interface: "NotificationDelivery",
        implementation: "smtp",
        config: {},
      },
      {
        id: "streamProcessor.deliver-requested-notification-create",
        kind: "streamProcessor",
        name: "deliver-requested-notification-create",
        stability: "stable",
      },
    ] as unknown as ApplicationGraph["nodes"],
    edges: [
      {
        from: { nodeId: "provider.payment-provider.v1alpha1.primary" },
        to: { nodeId: "server.billing" },
        relationship: "provides",
      },
      {
        from: {
          nodeId: "provider.notification-delivery.v1alpha1.transactional",
        },
        to: {
          nodeId: "streamProcessor.deliver-requested-notification-create",
        },
        relationship: "provides",
      },
      {
        from: { nodeId: "provider.payment-provider.v1alpha1.primary" },
        to: { nodeId: "streamProcessor.deliver-billable-usage-create" },
        relationship: "provides",
      },
    ],
  };
}

function celldApplicationGraph(): ApplicationGraph {
  return {
    ...applicationGraph(),
    metadata: { name: "actor-proof", namespace: "actor-proof" },
    nodes: [{
      id: "provider.ActorRuntime",
      kind: "provider",
      name: "ActorRuntime",
      stability: "experimental",
      interface: "ActorRuntime",
      implementation: "celld-actors",
      config: {
        actorRuntime: {
          kind: "celld-actors",
          replicas: 1,
          stateStore: {
            kind: "s3",
            bucket: "actor-proof-state",
            region: "us-east-1",
            endpoint: "http://rook-ceph-rgw-archimancy-object-store.archimancy-rook-ceph.svc.cluster.local",
            forcePathStyle: true,
            credentialsSecret: {
              apiVersion: "v1",
              kind: "Secret",
              name: "actor-proof-state",
              namespace: "actor-proof",
            },
          },
        },
      },
    }],
  };
}

function publicRealtimeActorGraph(): ApplicationGraph {
  const graph = celldApplicationGraph();
  return {
    ...graph,
    nodes: [
      ...graph.nodes,
      {
        id: "provider.HttpExposure",
        kind: "provider",
        name: "HttpExposure",
        stability: "stable",
        interface: "HttpExposure",
        implementation: "ingress",
        config: { httpExposure: { kind: "ingress", ingressClassName: "nginx", controllerNamespace: "ingress-nginx" } },
      },
      {
        id: "exposure.actor-proof",
        kind: "exposure",
        name: "actor-proof",
        stability: "stable",
        provider: { interface: "HttpExposure", nodeId: "provider.HttpExposure" },
        service: "actor-proof-http",
        hostnames: ["actor-proof.localhost"],
        tlsIntent: { mode: "disabled" },
        dnsIntent: { mode: "disabled" },
        publicUrl: "http://actor-proof.localhost",
        transport: { kind: "ingress", ingressClassName: "nginx" },
        readiness: { ingress: "resourceApplied", service: "notRequested", loadBalancer: "statusObserved", certificate: "notRequested", dns: "notRequested", publicUrl: "derived" },
        generatedResources: [{ role: "exposure", graphNode: { nodeId: "exposure.actor-proof" }, resource: { apiVersion: "networking.k8s.io/v1", kind: "Ingress", name: "actor-proof-ingress", namespace: "actor-proof" }, artifact: { kind: "kubernetesManifest", name: "actor-proof-ingress" } }],
      },
      {
        id: "actor.workspace.v1",
        kind: "actor",
        name: "workspace.v1",
        stability: "experimental",
        definition: {
          id: "workspace.v1",
          key: { kind: "applicationSchema", source: "string", fingerprint: "key" },
          state: { kind: "applicationSchema", source: "{ revision: number }", fingerprint: "state" },
          stateVersion: 1,
          migrationDigest: "none",
          migrations: [],
          protocol: [{ name: "connect", kind: "connection", input: { kind: "applicationSchema", source: "{}", fingerprint: "connect" } }],
          requirements: { durableState: true, serializedTurns: true, transactionalOutbox: true, durableAlarms: false, realtimeConnections: true, connectionLeases: true, realtimeMessages: false, realtimeBroadcast: false },
        },
        runtime: { interface: "ActorRuntime", nodeId: "provider.ActorRuntime" },
        handlers: [],
        semantics: { serialization: "fullTurnPerIdentity", admission: "idempotentReceipt", references: "inertAddress" },
        publication: { boundary: "entrypoint-export" },
      },
    ] as ApplicationGraph["nodes"],
  };
}

function generatedDeployment(
  id: string,
  name: string,
  component: string,
  containerName: string,
  image = "immutable",
  environment: readonly Record<string, unknown>[] = [],
) {
  return {
    id,
    template: {
      apiVersion: "apps/v1",
      kind: "Deployment",
      metadata: {
        name,
        namespace: "notes-system",
        labels: {
          "app.kubernetes.io/name": name,
          "app.kubernetes.io/component": component,
        },
      },
      spec: {
        template: {
          metadata: {
            labels: {
              "app.kubernetes.io/name": name,
              "app.kubernetes.io/component": component,
            },
          },
          spec: {
            containers: [{
              name: containerName,
              image,
              env: environment,
            }],
          },
        },
      },
    },
  };
}

function deploymentEnvironment(
  resources: readonly Record<string, unknown>[],
  name: string,
): readonly Record<string, unknown>[] {
  const resource = resources.find((candidate) => {
    const template = candidate.template;
    if (!template || typeof template !== "object") return false;
    const metadata = Reflect.get(template, "metadata");
    return metadata && typeof metadata === "object"
      && Reflect.get(metadata, "name") === name;
  });
  if (!resource?.template || typeof resource.template !== "object") return [];
  const containers = Reflect.get(
    Reflect.get(
      Reflect.get(
        Reflect.get(resource.template, "spec"),
        "template",
      ),
      "spec",
    ),
    "containers",
  );
  if (!Array.isArray(containers)) return [];
  return containers.flatMap((container) => {
    const environment = Reflect.get(container, "env");
    return Array.isArray(environment) ? environment : [];
  });
}

function applicationOwnedCrd() {
  return {
    apiVersion: "apiextensions.k8s.io/v1",
    kind: "CustomResourceDefinition",
    metadata: { name: "entries.notes.archimancy.com" },
    spec: {
      group: "notes.archimancy.com",
      scope: "Namespaced",
      names: {
        plural: "entries",
        singular: "entry",
        kind: "Entry",
      },
      versions: [
        {
          name: "v1alpha1",
          served: true,
          storage: true,
          schema: {
            openAPIV3Schema: {
              type: "object",
            },
          },
        },
      ],
    },
  };
}

function generatedContainerEntry(name: string, role: string) {
  return {
    name,
    digest: artifactDigest,
    container: {
      image: `${role}:sha-source`,
      sourceDigest: artifactDigest,
      contextPath: `./generated/${role}`,
      dockerfilePath: `./generated/${role}/Dockerfile`,
      baseImage: "node:22.22.0-slim",
      command: ["node", `/app/${role}.mjs`],
    },
  };
}
