// typecast-file-boundary: Adapter tests inspect generated TypeKro resources only after asserting their resource kinds and shapes.

import { app, applicationGraphFor } from "@archimancy/archimancy";
import { AgenticDedicated } from "@archimancy/start-agentic";
import { WebSearch } from "@archimancy/web-search";
import {
  applicationCelldRuntimeManifest,
  compileApplicationDeploymentGraph,
} from "@archimancy/deployment-compiler";
import {
  type ApplicationDeploymentGraph,
  type ApplicationDeploymentNode,
  type ApplicationExternalProviderDeploymentNode,
  type ApplicationKubernetesCompositionDeploymentNode,
  type ApplicationRuntimeAccessPlan,
  applicationDeploymentOutputReference,
  applicationRuntimeAccessPlanDigest,
  deriveApplicationClusterInfrastructureClaim,
  digestApplicationDeploymentValue,
} from "@archimancy/deployment-contract";
import { type } from "arktype";
import { evaluate as evaluateCel, parse as parseCel } from "cel-js";
import {
  createResource,
  kubernetesComposition,
  simple,
  singleton,
} from "typekro";
import { getResourceScope } from "typekro/alchemy";
import {
  artifactOutput,
  decodeDirectArtifactExecutionRecord,
} from "typekro/experimental/planning";
import { describe, expect, it, vi } from "vitest";
import { createApplicationKubernetesInfrastructureSafetyCapabilityForTest } from '../../deployment-provider-kubernetes/src/cluster-infrastructure-discovery.js';

// typecast-file-boundary: Test fixtures preserve literal discriminants while
// exercising TypeKro adapter validation.
import {
  adaptApplicationDeploymentToTypeKro as adaptApplicationDeploymentToTypeKroSource,
  adaptTypeKroDeploymentEvidenceCanonicalJsonV1,
  assembleApplicationTypeKroComposition,
  bindApplicationTypeKroDirectNodes,
  bindTypeKroComposition,
  bindTypeKroCompositionWithSupportingDeclarations,
  typeKroArtifactRequirements,
} from "../src/index.js";

type AdaptRequest = Parameters<typeof adaptApplicationDeploymentToTypeKroSource>[0];

function withTypedInfrastructureFixtures(graph: ApplicationDeploymentGraph): ApplicationDeploymentGraph {
  const nodes = graph.nodes.map((node) => {
    if (node.kind !== 'kubernetesDirect' && node.kind !== 'kubernetesComposition') return node;
    const infrastructure = node.infrastructure ?? {
      apiVersion: 'archimancy.infrastructureSemantics/v1alpha1' as const,
      scope: (node.kind === 'kubernetesComposition' ? 'application' : 'cluster') as 'application' | 'cluster',
      class: (node.kind === 'kubernetesComposition' ? 'application' : 'controller') as 'application' | 'controller',
      compatibility: {},
    };
    const prepared = { ...node, infrastructure } as ApplicationDeploymentNode;
    return infrastructure.scope === 'cluster' && !prepared.clusterInfrastructure?.length
      ? { ...prepared, clusterInfrastructure: [deriveApplicationClusterInfrastructureClaim(prepared)] }
      : prepared;
  });
  return { ...graph, nodes };
}

function testInfrastructureSafety(graph: ApplicationDeploymentGraph) {
  return createApplicationKubernetesInfrastructureSafetyCapabilityForTest({
    client: {
      async read(): Promise<Readonly<Record<string, unknown>>> {
        throw { statusCode: 404 };
      },
      async list() { return []; },
    },
    clusterIdentity: 'kubernetes-cluster/typekro-fixture',
    providerBindingIdentity: 'provider-binding/typekro-test',
    providerBindingDigest: digestApplicationDeploymentValue({ fixture: 'typekro-provider-binding' }),
    connectionDigest: graph.metadata.identity.connection.digest,
  });
}

async function adaptApplicationDeploymentToTypeKro(request: AdaptRequest) {
  const graph = withTypedInfrastructureFixtures(request.graph);
  return adaptApplicationDeploymentToTypeKroSource({
    ...request,
    graph,
    infrastructureSafety: request.infrastructureSafety ?? testInfrastructureSafety(graph),
  });
}

const TestSpec = type({
  name: "string",
  image: "string",
});
const TestStatus = type({
  ready: "boolean",
  "observedVersion?": "string",
  "artifactDigest?": "string",
});

function composition(name = "adapter-app") {
  return kubernetesComposition(
    {
      name,
      apiVersion: "testing.archimancy.com/v1alpha1",
      kind: "AdapterApp",
      spec: TestSpec,
      status: TestStatus,
    },
    (spec) => {
      const deployment = simple.Deployment({
        id: "applicationDeployment",
        name: spec.name,
        image: spec.image,
      });
      return {
        ready: deployment.status.readyReplicas >= 1,
      };
    },
  );
}

function artifactComposition() {
  return kubernetesComposition(
    {
      name: "adapter-app",
      apiVersion: "testing.archimancy.com/v1alpha1",
      kind: "AdapterApp",
      spec: type({ name: "string" }),
      status: TestStatus,
    },
    (spec) => {
      createResource({
        id: "applicationConfig",
        apiVersion: "v1",
        kind: "ConfigMap",
        metadata: { name: spec.name },
        data: {
          image: artifactOutput("artifact.web", "immutableReference"),
        },
      });
      return { ready: true };
    },
  );
}

function envoyEndpointComposition() {
  return kubernetesComposition(
    {
      name: "adapter-app",
      apiVersion: "testing.archimancy.com/v1alpha1",
      kind: "AdapterApp",
      spec: type({ name: "string" }),
      status: TestStatus,
    },
    (spec) => {
      createResource({
        id: "applicationConfig",
        apiVersion: "v1",
        kind: "ConfigMap",
        metadata: { name: spec.name },
        data: {
          endpoint: artifactOutput(
            "direct.provider.ai.gateway",
            "endpoint",
          ),
        },
      });
      return { ready: true };
    },
  );
}

function compositionWithSharedOwner() {
  const owner = kubernetesComposition(
    {
      name: "adapter-shared-owner",
      apiVersion: "testing.archimancy.com/v1alpha1",
      kind: "AdapterSharedOwner",
      spec: type({ name: "string", namespace: "string" }),
      status: TestStatus,
    },
    (spec) => {
      createResource({
        id: "sharedNamespace",
        apiVersion: "v1",
        kind: "Namespace",
        metadata: { name: spec.namespace },
      });
      createResource({
        id: "sharedConfig",
        apiVersion: "v1",
        kind: "ConfigMap",
        metadata: { name: spec.name, namespace: spec.namespace },
      });
      return { ready: true };
    },
  );
  return kubernetesComposition(
    {
      name: "adapter-app",
      apiVersion: "testing.archimancy.com/v1alpha1",
      kind: "AdapterApp",
      spec: TestSpec,
      status: TestStatus,
    },
    (spec) => {
      singleton(owner, {
        id: "shared-owner",
        spec: {
          name: "adapter-shared-owner",
          namespace: "adapter-shared-system",
        },
      });
      const deployment = simple.Deployment({
        id: "applicationDeployment",
        name: spec.name,
        image: spec.image,
      });
      return {
        ready: deployment.status.readyReplicas >= 1,
      };
    },
  );
}

function graph(strategy: "direct" | "kro"): ApplicationDeploymentGraph {
  const connectionDigest = digestApplicationDeploymentValue({
    provider: "kubernetes",
    cluster: "orbstack",
  });
  const sourceGraphDigest = digestApplicationDeploymentValue({ app: "adapter-app" }) as `sha256:${string}`;
  return {
    apiVersion: "archimancy.deploymentGraph/v1alpha1",
    kind: "ApplicationDeploymentGraph",
    metadata: {
      identity: {
        connection: {
          provider: "kubernetes",
          cluster: "orbstack",
          digest: connectionDigest,
        },
        application: "adapter-app",
        controlPlaneNamespace: "archimancy-system",
        instance: "adapter",
        profile: "test",
      },
      mode: "fresh",
      strategy,
      sourceGraphDigest,
      compilerVersion: "test",
    },
    runtimeAccess: emptyRuntimeAccessPlan('adapter-app', 'kubernetes', sourceGraphDigest),
    nodes: [
      {
        id: "kubernetes.application",
        kind: "kubernetesComposition",
        contractVersion: 1,
        source: {},
        provider: {
          interface: "KubernetesApplication",
          implementation: "typekro",
          version: "1",
        },
        scope: { connectionDigest, namespace: "archimancy-system" },
        capabilities: { strategies: ["direct", "kro"], alchemy: true },
        configurationDigest: digestApplicationDeploymentValue({
          composition: "adapter-app",
        }),
        inputs: {},
        outputs: [
          {
            name: "status",
            type: "json",
            sensitivity: "public",
            persistence: "state",
          },
        ],
        lifecycle: {
          ownership: "application",
          deletion: "delete",
          adoption: "createOrAdoptExact",
        },
        spec: {
          compositionId: "adapter-app",
          fragmentIds: [],
        },
      },
    ],
    edges: [],
  };
}

function emptyRuntimeAccessPlan(
  application: string,
  target: ApplicationRuntimeAccessPlan['target'],
  sourceGraphDigest: `sha256:${string}`,
): ApplicationRuntimeAccessPlan {
  const content = { apiVersion: 'archimancy.runtimeAccessPlan/v1alpha1' as const, application, target, sourceGraphDigest, executions: [], workloads: [], diagnostics: [] };
  return { ...content, digest: applicationRuntimeAccessPlanDigest(content) };
}

function graphWithLocalS3(): ApplicationDeploymentGraph {
  const base = graph("direct");
  const root = base.nodes[0];
  if (!root) throw new Error("Test deployment graph root is missing.");
  const localS3 = {
    id: "direct.provider.objects.local-s3",
    kind: "kubernetesDirect" as const,
    contractVersion: 1,
    source: { semanticNodeId: "provider.objects" },
    provider: {
      interface: "ObjectStorage",
      implementation: "archimancy-local-s3",
      version: "1",
    },
    scope: {
      connectionDigest: base.metadata.identity.connection.digest,
      namespace: "adapter-test",
    },
    capabilities: {
      strategies: ["direct" as const, "kro" as const],
      alchemy: true as const,
    },
    configurationDigest: digestApplicationDeploymentValue({
      name: "adapter-objects",
      namespace: "adapter-test",
    }),
    inputs: {},
    outputs: [
      {
        name: "ready",
        type: "boolean" as const,
        sensitivity: "public" as const,
        persistence: "state" as const,
      },
    ],
    lifecycle: {
      ownership: "application" as const,
      deletion: "delete" as const,
      adoption: "createOrAdoptExact" as const,
    },
    spec: {
      compositionId: "archimancy-local-s3",
      reason: "Test maintained Starter object storage.",
      configuration: {
        name: "adapter-objects",
        namespace: "adapter-test",
        bucket: "adapter-objects",
        credentialsSecretName: "adapter-objects-credentials",
        image:
          "docker.io/chrislusf/seaweedfs@sha256:4b42c212543a0acd4c0e675215ecdcaf62a186ef98def76c7e12701871222d15",
        storage: { size: "2Gi", storageClassName: "local-path" },
      },
    },
  };
  return {
    ...base,
    nodes: [localS3, root],
    edges: [
      {
        from: localS3.id,
        to: root.id,
        relationship: "requiresReady",
      },
    ],
  };
}

function graphWithManagedRook(): ApplicationDeploymentGraph {
  const base = graph("direct");
  const root = base.nodes[0];
  if (!root) throw new Error("Test deployment graph root is missing.");
  const operatorConfiguration = {
    name: "archimancy-rook-operator",
    namespace: "archimancy-rook-ceph-operator",
    repositoryName: "rook-release",
    repositoryNamespace: "archimancy-rook-ceph-operator",
    repositoryNamespaceOwnership: "owned",
    enableOBCWatchOperatorNamespace: true,
    obcProvisionerNamePrefix: "archimancy-rook-ceph-operator",
    resources: { requests: { cpu: "100m", memory: "128Mi" } },
    values: { allowLoopDevices: true },
  } as const;
  const operator = {
    id: "direct.provider.objects.rook-operator",
    kind: "kubernetesDirect" as const,
    contractVersion: 1,
    source: { semanticNodeId: "provider.objects" },
    provider: {
      interface: "ObjectStorage",
      implementation: "archimancy-rook-ceph-operator",
      version: "1",
    },
    scope: {
      connectionDigest: base.metadata.identity.connection.digest,
      namespace: "archimancy-rook-ceph-operator",
    },
    capabilities: {
      strategies: ["direct" as const],
      alchemy: true as const,
    },
    configurationDigest:
      digestApplicationDeploymentValue(operatorConfiguration),
    inputs: {},
    outputs: [
      {
        name: "ready",
        type: "boolean" as const,
        sensitivity: "public" as const,
        persistence: "state" as const,
      },
    ],
    lifecycle: {
      ownership: "shared" as const,
      deletion: "retain" as const,
      adoption: "createOrAdoptExact" as const,
    },
    spec: {
      compositionId: "archimancy-rook-ceph-operator",
      reason: "Test the shared singleton Rook operator.",
      configuration: operatorConfiguration,
    },
  };
  const platformConfiguration = {
    name: "archimancy-rook",
    profile: "single-node-development" as const,
    namespace: "archimancy-rook-ceph",
    operatorNamespace: "archimancy-rook-ceph-operator",
    operatorDeploymentName: "rook-ceph-operator",
    repositoryName: "archimancy-rook-rook-release",
    repositoryNamespace: "archimancy-rook-ceph",
    repositoryNamespaceOwnership: "owned" as const,
    bucketProvisionerNamePrefix: "archimancy-rook-ceph-operator",
    bucketProvisionerName:
      "archimancy-rook-ceph-operator.ceph.rook.io/bucket",
    storageClassName: "local-path",
    storageSize: "16Gi",
    objectStoreName: "archimancy-object-store",
    bucketStorageClassName: "archimancy-rook-buckets",
  };
  const platform = {
    id: "direct.provider.objects.rook-platform",
    kind: "kubernetesDirect" as const,
    contractVersion: 1,
    source: { semanticNodeId: "provider.objects" },
    provider: {
      interface: "ObjectStorage",
      implementation:
        "archimancy-rook-ceph-external-operator-single-node-platform",
      version: "1",
    },
    scope: {
      connectionDigest: base.metadata.identity.connection.digest,
      namespace: "archimancy-rook-ceph",
    },
    capabilities: {
      strategies: ["direct" as const],
      alchemy: true as const,
    },
    configurationDigest: digestApplicationDeploymentValue(
      platformConfiguration,
    ),
    inputs: {},
    outputs: [
      {
        name: "ready",
        type: "boolean" as const,
        sensitivity: "public" as const,
        persistence: "state" as const,
      },
    ],
    lifecycle: {
      ownership: "shared" as const,
      deletion: "retain" as const,
      adoption: "createOrAdoptExact" as const,
    },
    spec: {
      compositionId:
        "archimancy-rook-ceph-external-operator-single-node-platform",
      reason: "Test the shared managed Rook/Ceph qualification platform.",
      configuration: platformConfiguration,
    },
  };
  const claim = {
    id: "direct.provider.objects.claim",
    kind: "kubernetesDirect" as const,
    contractVersion: 1,
    source: { semanticNodeId: "provider.objects" },
    provider: {
      interface: "ObjectStorage",
      implementation: "rook-object-storage-claim",
      version: "1",
    },
    scope: {
      connectionDigest: base.metadata.identity.connection.digest,
      namespace: "adapter-test",
    },
    capabilities: {
      strategies: ["direct" as const],
      alchemy: true as const,
    },
    configurationDigest: digestApplicationDeploymentValue({
      name: "adapter-objects",
      namespace: "adapter-test",
      storageClassName: "archimancy-rook-buckets",
    }),
    inputs: {},
    outputs: [
      {
        name: "ready",
        type: "boolean" as const,
        sensitivity: "public" as const,
        persistence: "state" as const,
      },
    ],
    lifecycle: {
      ownership: "application" as const,
      deletion: "delete" as const,
      adoption: "createOrAdoptExact" as const,
    },
    spec: {
      compositionId: "rook-object-storage-claim",
      reason: "Claim an application-owned bucket from the shared platform.",
      configuration: {
        name: "adapter-objects",
        namespace: "adapter-test",
        storageClassName: "archimancy-rook-buckets",
      },
    },
  };
  return {
    ...base,
    nodes: [operator, platform, claim, root],
    edges: [
      {
        from: operator.id,
        to: platform.id,
        relationship: "requiresReady",
      },
      {
        from: platform.id,
        to: claim.id,
        relationship: "requiresReady",
      },
      {
        from: claim.id,
        to: root.id,
        relationship: "requiresReady",
      },
    ],
  };
}

function graphWithNatsBootstrap(): ApplicationDeploymentGraph {
  const base = graph("kro");
  const root = base.nodes[0];
  if (!root) throw new Error("Test deployment graph root is missing.");
  const nats = {
    id: "direct.provider.event-log.nats",
    kind: "kubernetesDirect" as const,
    contractVersion: 1,
    source: { semanticNodeId: "provider.event-log" },
    provider: {
      interface: "EventLog",
      implementation: "nats-bootstrap",
      version: "1",
    },
    scope: {
      connectionDigest: base.metadata.identity.connection.digest,
      namespace: "adapter-test",
    },
    capabilities: {
      strategies: ["direct" as const, "kro" as const],
      alchemy: true as const,
    },
    configurationDigest: digestApplicationDeploymentValue({
      name: "adapter-events",
      namespace: "adapter-test",
      namespaceOwnership: "external",
      replicas: 1,
      storageSize: "2Gi",
      pvcRetentionPolicy: "retain",
    }),
    inputs: {},
    outputs: [
      {
        name: "ready",
        type: "boolean" as const,
        sensitivity: "public" as const,
        persistence: "state" as const,
      },
    ],
    lifecycle: {
      ownership: "application" as const,
      deletion: "delete" as const,
      adoption: "createOrAdoptExact" as const,
    },
    spec: {
      compositionId: "nats-bootstrap",
      reason:
        "Keep NATS and NACK alive until the application graph has removed its JetStream resources.",
      configuration: {
        name: "adapter-events",
        namespace: "adapter-test",
        namespaceOwnership: "external",
        replicas: 1,
        storageSize: "2Gi",
        pvcRetentionPolicy: "retain",
      },
    },
  };
  return {
    ...base,
    nodes: [nats, root],
    edges: [
      {
        from: nats.id,
        to: root.id,
        relationship: "requiresReady",
      },
    ],
  };
}

function graphWithHatchetInstallation(): ApplicationDeploymentGraph {
  const base = graph("kro");
  const root = base.nodes[0];
  if (!root) throw new Error("Test deployment graph root is missing.");
  const configuration = {
    name: "adapter-workflows",
    namespace: "adapter-test",
    namespaceOwnership: "external",
    repositoryNamespaceOwnership: "external",
    chartVersion: "0.13.3",
    serverVersion: "v0.94.10",
    database: {
      connectionSecret: { name: "adapter-workflows-database" },
    },
    adminCredentialsSecret: { name: "adapter-workflows-admin" },
    replicas: { api: 1, engine: 1, frontend: 1 },
    dashboard: true,
    serverUrl: "http://hatchet-api.adapter-test.svc:8080",
    cookieDomain: "hatchet-api.adapter-test.svc",
    cookieInsecure: true,
    grpcBroadcastAddress: "hatchet-engine.adapter-test.svc:7070",
    grpcInsecure: true,
    workerTokenJob: true,
  };
  const hatchet = {
    id: "direct.provider.workflow-engine.hatchet",
    kind: "kubernetesDirect" as const,
    contractVersion: 1,
    source: { semanticNodeId: "provider.workflow-engine" },
    provider: {
      interface: "WorkflowEngine",
      implementation: "hatchet-installation",
      version: "1",
    },
    scope: {
      connectionDigest: base.metadata.identity.connection.digest,
      namespace: "adapter-test",
    },
    capabilities: {
      strategies: ["direct" as const, "kro" as const],
      alchemy: true as const,
    },
    configurationDigest: digestApplicationDeploymentValue(configuration),
    inputs: {},
    outputs: [{
      name: "ready",
      type: "boolean" as const,
      sensitivity: "public" as const,
      persistence: "state" as const,
    }],
    lifecycle: {
      ownership: "application" as const,
      deletion: "delete" as const,
      adoption: "createOrAdoptExact" as const,
    },
    spec: {
      compositionId: "hatchet-installation",
      reason: "Delegate Hatchet installation lifecycle to TypeKro.",
      configuration,
    },
  };
  return {
    ...base,
    nodes: [hatchet, root],
    edges: [{
      from: hatchet.id,
      to: root.id,
      relationship: "requiresReady",
    }],
  };
}

function graphWithArtifact(): ApplicationDeploymentGraph {
  const base = graph("direct");
  const root = base.nodes[0];
  if (!root || root.kind !== "kubernetesComposition") {
    throw new Error("Test deployment graph root is missing.");
  }
  // typecast: preserve the fixture's deployment-node discriminants exactly.
  const artifact = {
    id: "artifact.web",
    kind: "artifact",
    contractVersion: 1,
    source: {},
    provider: {
      interface: "Artifact",
      implementation: "typekro-oci",
      version: "1",
    },
    scope: {
      connectionDigest: base.metadata.identity.connection.digest,
    },
    capabilities: { strategies: ["direct", "kro"], alchemy: true },
    configurationDigest: digestApplicationDeploymentValue({ image: "web" }),
    inputs: {},
    outputs: [
      {
        name: "immutableReference",
        type: "artifactReference",
        sensitivity: "public",
        persistence: "state",
      },
    ],
    lifecycle: {
      ownership: "application",
      deletion: "retain",
      adoption: "createOrAdoptExact",
    },
    spec: {
      artifactType: "containerImage",
      sourceDescriptor: {
        name: "web",
        logicalReference: "registry.example/archimancy/web:source",
      },
    },
  } as const;
  // typecast: preserve the registry fixture's deployment-node discriminants exactly.
  const registry = {
    id: "external.registry",
    kind: "externalProvider",
    contractVersion: 1,
    source: { semanticNodeId: "provider.registry" },
    provider: {
      interface: "ContainerRegistry",
      implementation: "typekro-harbor-project",
      version: "1",
    },
    scope: {
      connectionDigest: base.metadata.identity.connection.digest,
      namespace: "adapter-test",
    },
    capabilities: { strategies: ["direct", "kro"], alchemy: true },
    configurationDigest: digestApplicationDeploymentValue({
      project: "adapter",
    }),
    inputs: {},
    outputs: [
      {
        name: "ready",
        type: "boolean",
        sensitivity: "public",
        persistence: "state",
      },
    ],
    lifecycle: {
      ownership: "application",
      deletion: "delete",
      adoption: "createOrAdoptExact",
    },
    spec: {
      controller: "typekro-harbor",
      resourceType: "harborProject",
      configuration: {
        project: "adapter",
        pullSecret: {
          apiVersion: "v1",
          kind: "Secret",
          name: "adapter-registry-pull",
          namespace: "adapter-test",
        },
      },
    },
  } as const;
  return {
    ...base,
    nodes: [
      registry,
      artifact,
      {
        ...root,
        inputs: {
          "artifact.artifact.web": {
            kind: "output",
            nodeId: artifact.id,
            output: "immutableReference",
            sensitivity: "public",
            persistence: "state",
          },
        },
      },
    ],
    edges: [
      {
        from: registry.id,
        to: root.id,
        relationship: "requiresReady",
      },
      {
        from: artifact.id,
        to: root.id,
        relationship: "requiresOutput",
        output: "immutableReference",
      },
      {
        from: artifact.id,
        to: root.id,
        relationship: "publishes",
      },
    ],
  };
}

function graphWithSharedValkeyOperator(): ApplicationDeploymentGraph {
  const base = graph("direct");
  return {
    ...base,
    nodes: [
      {
        id: "direct.provider.index.operator",
        kind: "kubernetesDirect",
        contractVersion: 1,
        source: { semanticNodeId: "provider.index" },
        provider: {
          interface: "IndexStore",
          implementation: "valkey-bootstrap",
          version: "1",
        },
        scope: {
          connectionDigest: base.metadata.identity.connection.digest,
          namespace: "valkey-system",
        },
        capabilities: { strategies: ["direct", "kro"], alchemy: true },
        configurationDigest: digestApplicationDeploymentValue({
          name: "valkey-operator",
          namespace: "valkey-system",
        }),
        inputs: {},
        outputs: [
          {
            name: "ready",
            type: "boolean",
            sensitivity: "public",
            persistence: "state",
          },
        ],
        lifecycle: {
          ownership: "shared",
          deletion: "retain",
          adoption: "createOrAdoptExact",
        },
        spec: {
          compositionId: "valkey-bootstrap",
          reason: "Install the shared operator.",
          configuration: {
            name: "valkey-operator",
            namespace: "valkey-system",
          },
        },
      },
      ...base.nodes,
    ],
    edges: [
      {
        from: "direct.provider.index.operator",
        to: "kubernetes.application",
        relationship: "requiresReady",
      },
    ],
  };
}

function graphWithEnvoyAIGateway(): ApplicationDeploymentGraph {
  const base = graph("direct");
  const seedConfiguration = {
    namespace: "adapter-test",
    name: "adapter-ai-seed",
    values: {
      seed: {
        kind: "random",
        bytes: 32,
        encoding: "base64url",
      },
    },
    consumers: ["provider.ai"],
  } as const;
  const configuration = {
    name: "adapter-ai",
    namespace: "adapter-test",
    build: {
      profile: "production",
      providers: [
        {
          name: "local",
          kind: "openai-compatible",
          hostname: "model.adapter-test.svc",
          port: 8080,
          tls: false,
        },
      ],
      models: [
        {
          model: "fast",
          targets: [{ provider: "local", model: "fast" }],
        },
      ],
      platform: {
        profile: "production",
        mcpSessionEncryptionSeedSecret: {
          name: "adapter-ai-seed",
          key: "seed",
        },
      },
    },
    instance: {
      name: "adapter-ai",
      namespace: "adapter-test",
      lifecycle: "external",
    },
  } as const;
  return {
    ...base,
    nodes: [
      {
        id: "external.provider.ai.mcp-seed",
        kind: "externalProvider",
        contractVersion: 1,
        source: { semanticNodeId: "provider.ai" },
        provider: {
          interface: "Secret",
          implementation: "alchemy-kubernetes-generated-secret",
          version: "1",
        },
        scope: {
          connectionDigest: base.metadata.identity.connection.digest,
          namespace: "adapter-test",
        },
        capabilities: { strategies: ["direct", "kro"], alchemy: true },
        configurationDigest:
          digestApplicationDeploymentValue(seedConfiguration),
        inputs: {},
        outputs: [
          {
            name: "reference",
            type: "secretReference",
            sensitivity: "public",
            persistence: "reference",
          },
          {
            name: "name",
            type: "string",
            sensitivity: "public",
            persistence: "reference",
          },
          {
            name: "namespace",
            type: "string",
            sensitivity: "public",
            persistence: "reference",
          },
        ],
        lifecycle: {
          ownership: "shared",
          deletion: "retain",
          adoption: "createOrAdoptExact",
        },
        spec: {
          resourceType: "kubernetesGeneratedSecret",
          controller: "archimancy-alchemy-kubernetes-generated-secret/v1",
          referenceMode: "staticIdentity",
          configuration: seedConfiguration,
        },
      },
      {
        id: "direct.provider.ai.gateway",
        kind: "kubernetesDirect",
        contractVersion: 1,
        source: { semanticNodeId: "provider.ai" },
        provider: {
          interface: "AI",
          implementation: "envoy-ai-gateway",
          version: "1",
        },
        scope: {
          connectionDigest: base.metadata.identity.connection.digest,
          namespace: "adapter-test",
        },
        capabilities: { strategies: ["direct", "kro"], alchemy: true },
        configurationDigest:
          digestApplicationDeploymentValue(configuration),
        inputs: {},
        outputs: [
          {
            name: "ready",
            type: "boolean",
            sensitivity: "public",
            persistence: "state",
          },
          {
            name: "endpoint",
            type: "string",
            sensitivity: "public",
            persistence: "state",
          },
        ],
        lifecycle: {
          ownership: "application",
          deletion: "delete",
          adoption: "createOrAdoptExact",
        },
        spec: {
          compositionId: "envoy-ai-gateway",
          reason: "Exercise the pinned Envoy AI Gateway adapter.",
          configuration,
        },
      },
      ...base.nodes,
    ],
    edges: [
      {
        from: "external.provider.ai.mcp-seed",
        to: "direct.provider.ai.gateway",
        relationship: "requiresReady",
      },
      {
        from: "direct.provider.ai.gateway",
        to: "kubernetes.application",
        relationship: "requiresOutput",
        output: "endpoint",
      },
    ],
  };
}

function graphWithV08KubernetesProviders(
  options: { readonly observability?: boolean } = {},
): ApplicationDeploymentGraph {
  const sourceGraphDigest = digestApplicationDeploymentValue({ app: "adapter" });
  const runtimeManifest = applicationCelldRuntimeManifest(sourceGraphDigest);
  const connectionDigest = digestApplicationDeploymentValue({
    provider: "kubernetes",
    cluster: "orbstack",
  });
  return compileApplicationDeploymentGraph({
    graph: {
      apiVersion: "archimancy.appGraph/v1alpha1",
      kind: "ApplicationGraph",
      metadata: { name: "adapter", namespace: "adapter-test" },
      nodes: [
        ...(options.observability === false ? [] : [{
          id: "provider.observability",
          kind: "provider",
          name: "Observability",
          stability: "stable",
          interface: "Observability",
          implementation: "clickstack",
          config: {
            observability: {
              kind: "clickstack",
              namespace: "adapter-observability",
              storageSize: "10Gi",
              clickhouseResources: {
                requests: { cpu: "250m", memory: "512Mi" },
                limits: { cpu: "2", memory: "2Gi" },
              },
              metadataStorageSize: "5Gi",
              policy: {},
              retention: {},
            },
          },
        } as const]),
        {
          id: "provider.actors",
          kind: "provider",
          name: "ActorRuntime",
          stability: "stable",
          interface: "ActorRuntime",
          implementation: "celld-actors",
          config: {
            actorRuntime: {
              kind: "celld-actors",
              namespace: "adapter-test",
              replicas: 2,
              stateStore: {
                kind: "s3",
                bucket: "adapter-actors",
                region: "us-east-1",
                endpoint: "http://s3.adapter-test.svc.cluster.local:9000",
                credentialsSecret: {
                  apiVersion: "v1",
                  kind: "Secret",
                  name: "adapter-actor-state",
                  namespace: "adapter-test",
                },
              },
            },
          },
        },
        {
          id: 'actor.workspace.v1',
          kind: 'actor',
          name: 'workspace.v1',
          stability: 'experimental',
          definition: {
            id: 'workspace.v1',
            key: { kind: 'declared', runtime: 'arktype', jsonSchema: { type: 'object', properties: {}, additionalProperties: false } },
            state: { kind: 'declared', runtime: 'arktype', jsonSchema: { type: 'object', properties: {}, additionalProperties: false } },
            stateVersion: 1,
            migrationDigest: 'sha256:none',
            migrations: [],
            protocol: [],
            requirements: {
              durableState: true,
              serializedTurns: true,
              transactionalOutbox: true,
              durableAlarms: false,
              realtimeConnections: false,
              connectionLeases: false,
              realtimeMessages: false,
              realtimeBroadcast: false,
            },
          },
          runtime: { interface: 'ActorRuntime', nodeId: 'provider.actors' },
          handlers: [],
          semantics: {
            serialization: 'fullTurnPerIdentity',
            admission: 'idempotentReceipt',
            references: 'inertAddress',
          },
        },
      ],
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
    },
    target: "kubernetes",
    sourceGraphDigest,
    compilerVersion: "test",
    identity: {
      connection: {
        provider: "kubernetes",
        cluster: "orbstack",
        digest: connectionDigest,
      },
      application: "adapter",
      controlPlaneNamespace: "archimancy-system",
      instance: "adapter",
      profile: "test",
    },
    strategy: "direct",
    installationSpec: { name: "adapter" },
    artifacts: [
      {
        id: "artifact.celld-runtime",
        artifactType: "generatedRuntime",
        name: "celld-actor-runtime",
        sourceDigest: runtimeManifest.manifestDigest,
        sourceDescriptor: {
          kind: "generated-runtime",
          contextPath: "/tmp/adapter-celld",
          runtimeManifest: { ...runtimeManifest },
        },
        logicalReference: "archimancy/adapter-celld-runtime:source-test",
      },
      {
        id: 'artifact.operator.archimancy-celld-operator',
        artifactType: 'containerImage',
        name: 'archimancy-celld-operator',
        sourceDigest: digestApplicationDeploymentValue({ operator: 'celld' }),
        sourceDescriptor: {
          contextPath: '/tmp/archimancy-celld-operator',
          dockerfilePath: '/tmp/archimancy-celld-operator/Dockerfile',
        },
        logicalReference: 'yehudacohen/archimancy-celld-operator:source-test',
      },
    ],
    materializedComposition: {
      resources: [{
        id: "adapterHttpService",
        template: {
          apiVersion: "v1",
          kind: "Service",
          metadata: {
            name: "adapter-api",
            namespace: "adapter-test",
            labels: { "app.kubernetes.io/component": "typed-http" },
            ...(options.observability === false
              ? {}
              : {
                  annotations: {
                    "archimancy.com/otlp-endpoint":
                      applicationDeploymentOutputReference(
                        "direct.provider.observability.clickstack",
                        "otlpHttpEndpoint",
                      ),
                  },
                }),
          },
          spec: {
            selector: { "app.kubernetes.io/component": "typed-http" },
            ports: [{ name: "http", port: 8080, targetPort: "http" }],
          },
        },
      }],
      status: {},
    },
  }).graph;
}

function materializedGraph(
  strategy: "direct" | "kro",
): ApplicationDeploymentGraph {
  const base = graphWithArtifact();
  const root = base.nodes.find(
    (node) => node.kind === "kubernetesComposition",
  );
  if (!root || root.kind !== "kubernetesComposition") {
    throw new Error("Test deployment graph root is missing.");
  }
  return {
    ...base,
    metadata: { ...base.metadata, strategy },
    nodes: base.nodes.map((node) =>
      node !== root
        ? node
        : {
            ...node,
            spec: {
              ...node.spec,
              installationSpec: { name: "adapter", enabled: true },
              materialized: {
                resources: [
                  {
                    id: "registryPullSecret",
                    role: "containerRegistryPullSecret",
                    externalRef: {
                      apiVersion: "v1",
                      kind: "Secret",
                      metadata: {
                        name: "adapter-registry-pull",
                        namespace: "adapter-test",
                      },
                    },
                  },
                  {
                    id: "applicationDeployment",
                    template: {
                      apiVersion: "apps/v1",
                      kind: "Deployment",
                      metadata: {
                        name: "${schema.spec.name}",
                        namespace: "adapter-test",
                      },
                      spec: {
                        replicas: 1,
                        selector: { matchLabels: { app: "${schema.spec.name}" } },
                        template: {
                          metadata: {
                            labels: { app: "${schema.spec.name}" },
                          },
                          spec: {
                            containers: [
                              {
                                name: "web",
                                image:
                                  "registry.example/archimancy/web:source",
                                imagePullPolicy: "Never",
                                env: [
                                  {
                                    name: "PUBLIC_URL",
                                    value:
                                      "http://${schema.spec.name}.adapter-test.svc",
                                  },
                                ],
                              },
                            ],
                            imagePullSecrets: [{ name: "existing-pull" }],
                          },
                        },
                      },
                    },
                    includeWhen: ["${schema.spec.enabled}"],
                    readyWhen: [
                      "${applicationDeployment.status.observedGeneration >= applicationDeployment.metadata.generation}",
                    ],
                  },
                  {
                    id: "applicationMigration",
                    template: {
                      apiVersion: "batch/v1",
                      kind: "Job",
                      metadata: {
                        name: "adapter-migration-sha256",
                        namespace: "adapter-test",
                      },
                      spec: {
                        template: {
                          metadata: {
                            labels: { app: "adapter-migration" },
                          },
                          spec: {
                            restartPolicy: "OnFailure",
                            containers: [
                              {
                                name: "migration",
                                image:
                                  "registry.example/archimancy/web:source",
                                imagePullPolicy: "Never",
                              },
                            ],
                          },
                        },
                      },
                    },
                  },
                  {
                    id: "applicationFqdnPolicy",
                    template: {
                      apiVersion: "cilium.io/v2",
                      kind: "CiliumNetworkPolicy",
                      metadata: {
                        name: "adapter-egress",
                        namespace: "adapter-test",
                      },
                      spec: {
                        endpointSelector: { matchLabels: { app: "${schema.spec.name}" } },
                        egress: [{
                          toFQDNs: [{ matchName: "api.example.com" }],
                          toPorts: [{ ports: [{ protocol: "TCP", port: "443" }] }],
                        }],
                      },
                    },
                  },
                  {
                    id: "applicationConfig",
                    externalRef: {
                      apiVersion: "v1",
                      kind: "ConfigMap",
                      metadata: {
                        name: '${schema.spec.name + "-config"}',
                        namespace: "adapter-test",
                      },
                    },
                  },
                  {
                    id: "installationContract",
                    template: {
                      apiVersion: "v1",
                      kind: "ConfigMap",
                      metadata: {
                        name: "adapter-installation-contract",
                        namespace: "adapter-test",
                        annotations: {
                          "archimancy.com/active-application":
                            "${string(schema.spec.enabled)}",
                        },
                      },
                      data: {
                        "spec.json": "${json.marshal(schema.spec)}",
                        version: "0.6.0",
                        artifactDigest: "sha256:adapter",
                      },
                    },
                  },
                ],
                status: {
                  ready:
                    '${installationContract.metadata.annotations["archimancy.com/active-application"] == "true" ? applicationDeployment.status.readyReplicas >= 1 : true}',
                  observedVersion: "${installationContract.data.version}",
                  artifactDigest:
                    "${installationContract.data.artifactDigest}",
                },
              },
            },
          },
    ),
  };
}

function materializedGraphWithStaticGeneratedSecret(): ApplicationDeploymentGraph {
  const base = materializedGraph("kro");
  const root = base.nodes.find(
    (node) => node.kind === "kubernetesComposition",
  );
  if (!root || root.kind !== "kubernetesComposition" || !root.spec.materialized) {
    throw new Error("Test deployment graph root is missing.");
  }
  const secretConfiguration = {
    namespace: "adapter-test",
    name: "adapter-object-credentials",
    values: {
      token: {
        kind: "random",
        bytes: 32,
        encoding: "base64url",
      },
    },
    consumers: ["direct.provider.object-storage"],
  } as const;
  const updatedRoot: ApplicationKubernetesCompositionDeploymentNode = {
    ...root,
    spec: {
      ...root.spec,
      materialized: {
        ...root.spec.materialized,
        resources: [
          ...root.spec.materialized.resources,
          {
            id: "objectCredentials",
            externalRef: {
              apiVersion: "v1",
              kind: "Secret",
              metadata: {
                name: secretConfiguration.name,
                namespace: secretConfiguration.namespace,
              },
            },
          },
        ],
      },
    },
  };
  const generatedSecret: ApplicationExternalProviderDeploymentNode = {
    id: "external.provider.object-storage.credentials",
    kind: "externalProvider",
    contractVersion: 1,
    source: { semanticNodeId: "provider.object-storage" },
    provider: {
      interface: "Secret",
      implementation: "alchemy-kubernetes-generated-secret",
      version: "1",
    },
    scope: {
      connectionDigest: base.metadata.identity.connection.digest,
      namespace: secretConfiguration.namespace,
    },
    capabilities: { strategies: ["direct", "kro"], alchemy: true },
    configurationDigest:
      digestApplicationDeploymentValue(secretConfiguration),
    inputs: {},
    outputs: [
      {
        name: "reference",
        type: "secretReference",
        sensitivity: "public",
        persistence: "reference",
      },
      {
        name: "name",
        type: "string",
        sensitivity: "public",
        persistence: "reference",
      },
      {
        name: "namespace",
        type: "string",
        sensitivity: "public",
        persistence: "reference",
      },
    ],
    lifecycle: {
      ownership: "application",
      deletion: "delete",
      adoption: "createOrAdoptExact",
    },
    spec: {
      resourceType: "kubernetesGeneratedSecret",
      controller: "archimancy-alchemy-kubernetes-generated-secret/v1",
      referenceMode: "staticIdentity",
      configuration: secretConfiguration,
    },
  };
  return {
    ...base,
    nodes: [
      ...base.nodes.filter((node) => node !== root),
      updatedRoot,
      generatedSecret,
    ],
    edges: [
      ...base.edges,
      {
        from: "external.provider.object-storage.credentials",
        to: "direct.provider.object-storage",
        relationship: "requiresReady",
      },
    ],
  };
}

const MaterializedSpec = type({
  name: "string",
  enabled: "boolean",
});

function materializedSourceComposition() {
  const definition = {
    name: "adapter-app",
    apiVersion: "testing.archimancy.com/v1alpha1",
    kind: "AdapterApp",
    spec: MaterializedSpec,
    status: TestStatus,
  };
  const source = kubernetesComposition(definition, () => ({ ready: true }));
  Object.defineProperty(source, "__archimancyTypeKroDefinition", {
    value: definition,
    enumerable: false,
  });
  return source;
}

function providerSourceComposition() {
  const definition = {
    name: "adapter",
    apiVersion: "testing.archimancy.com/v1alpha1",
    kind: "AdapterProviderApplication",
    spec: type({ name: "string" }),
    status: type({ ready: "boolean" }),
  };
  const source = kubernetesComposition(definition, () => ({ ready: true }));
  Object.defineProperty(source, "__archimancyTypeKroDefinition", {
    value: definition,
    enumerable: false,
  });
  return source;
}

describe("TypeKro deployment adapter", () => {
  it("adapts only Alchemy's public Output protocol into canonical evidence", () => {
    const output = Object.assign(() => undefined, {
      [Symbol.for("alchemy/Expr")]: { kind: "LiteralExpr" },
      [Symbol.for("nodejs.util.inspect.custom")]: () => "namespace.output",
    });
    expect(
      adaptTypeKroDeploymentEvidenceCanonicalJsonV1({ namespace: output }),
    ).toEqual({
      namespace: {
        apiVersion: "alchemy.output/v1alpha1",
        expression: "namespace.output",
      },
    });
    expect(() =>
      digestApplicationDeploymentValue(
        adaptTypeKroDeploymentEvidenceCanonicalJsonV1({
          namespace: () => "not-an-output",
        }),
      ),
    ).toThrow(/cannot represent function/);
    const reference = Object.assign(() => undefined, {
      [Symbol.for("TypeKro.KubernetesRef")]: true,
      resourceId: "definition",
      fieldPath: "metadata.namespace",
    });
    expect(
      adaptTypeKroDeploymentEvidenceCanonicalJsonV1({ namespace: reference }),
    ).toEqual({
      namespace: {
        apiVersion: "typekro.reference/v1alpha1",
        resourceId: "definition",
        fieldPath: "metadata.namespace",
      },
    });
  });

  // typecast: preserve the two deployment strategy literals for parameterized coverage.
  for (const strategy of ["direct", "kro"] as const) {
    it(`lowers one ${strategy} composition through the released 0.33 declarations`, async () => {
      const app = composition();
      const adapted = await adaptApplicationDeploymentToTypeKro({
        graph: graph(strategy),
        root: bindTypeKroComposition(
          app,
          { name: "adapter", image: "nginx:1.27-alpine" },
          {
            factory: {
              namespace: "adapter-test",
              waitForReady: false,
            },
            instanceNameOverride: "adapter",
          },
        ),
      });

      expect(adapted.adapter).toEqual({
        typekro: "0.54.0",
        semanticPlanVersion: 1,
        artifactPlanVersion: 1,
      });
      expect(adapted.root.strategy).toBe(strategy);
      expect(adapted.root.declarations.length).toBeGreaterThan(0);
      expect(adapted.root.semanticPlan.composition).toBe("adapter-app");
      expect(adapted.evidenceDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
      expect(adapted.root.declarationDigest).toMatch(/^sha256:[a-f0-9]{64}$/);
    });
  }

  it("fails closed when the deployment composition identity is wrong", async () => {
    await expect(
      adaptApplicationDeploymentToTypeKro({
        graph: graph("direct"),
        root: bindTypeKroComposition(composition("different"), {
          name: "adapter",
          image: "nginx:1.27-alpine",
        }),
      }),
    ).rejects.toThrow(/expects composition adapter-app/);
  });

  it("preserves thrown TypeKro planning diagnostics with the deployment node identity", async () => {
    const healthy = bindTypeKroComposition(
      composition(),
      { name: "adapter", image: "nginx:1.27-alpine" },
    );
    const rejected = {
      ...healthy,
      plan() {
        throw Object.assign(
          new Error("Strict semantic planning rejected the composition."),
          {
            context: {
              diagnostics: [
                {
                  code: "SCHEMA_IR_UNSUPPORTED",
                  severity: "error",
                  message: "Unsupported schema node.",
                  path: "$.spec.values",
                },
              ],
            },
          },
        );
      },
    };

    await expect(
      adaptApplicationDeploymentToTypeKro({
        graph: graph("direct"),
        root: rejected,
      }),
    ).rejects.toThrow(
      [
        "TypeKro semantic planning failed for kubernetes.application:",
        "- [SCHEMA_IR_UNSUPPORTED] Unsupported schema node. ($.spec.values)",
      ].join("\n"),
    );
  });

  it("proves graph artifact outputs are consumed through TypeKro artifactOutput bindings", async () => {
    const deploymentGraph = graphWithArtifact();
    const app = artifactComposition();
    const adapted = await adaptApplicationDeploymentToTypeKro({
      graph: deploymentGraph,
      root: bindTypeKroComposition(
        app,
        { name: "adapter" },
        {
          factory: { namespace: "adapter-test", waitForReady: false },
          instanceNameOverride: "adapter",
          artifacts: typeKroArtifactRequirements(
            deploymentGraph,
            "kubernetes.application",
          ),
        },
      ),
    });

    expect(
      adapted.declarations.flatMap(
        (declaration) => declaration.artifactOutputUses ?? [],
      ),
    ).toContainEqual({
      requirementId: "artifact.web",
      output: "immutableReference",
      sensitive: false,
    });
  });

  it("rejects a deployment graph artifact dependency that the composition does not consume", async () => {
    await expect(
      adaptApplicationDeploymentToTypeKro({
        graph: graphWithArtifact(),
        root: bindTypeKroComposition(
          composition(),
          { name: "adapter", image: "nginx:1.27-alpine" },
          {
            factory: { namespace: "adapter-test", waitForReady: false },
            artifacts: [
              {
                id: "artifact.web",
                kind: "container-image",
                descriptor: { imageName: "web" },
                outputs: ["immutableReference"],
              },
            ],
          },
        ),
      }),
    ).rejects.toThrow(/missing from TypeKro composition/);
  });

  it("materializes graph-declared direct providers and maps retained lifecycle to Alchemy", async () => {
    const deploymentGraph = graphWithSharedValkeyOperator();
    const direct = bindApplicationTypeKroDirectNodes(deploymentGraph, {
      namespace: "adapter-test",
      waitForReady: false,
    });
    const adapted = await adaptApplicationDeploymentToTypeKro({
      graph: deploymentGraph,
      root: bindTypeKroComposition(
        composition(),
        { name: "adapter", image: "nginx:1.27-alpine" },
        {
          factory: { namespace: "adapter-test", waitForReady: false },
          instanceNameOverride: "adapter",
        },
      ),
      direct,
    });

    expect(Object.keys(direct)).toEqual(["direct.provider.index.operator"]);
    expect(adapted.direct).toHaveLength(1);
    expect(adapted.infrastructureReceipts).toHaveLength(1);
    expect(adapted.infrastructureReceipts[0]).toMatchObject({
      nodeId: 'direct.provider.index.operator',
      clusterIdentity: 'kubernetes-cluster/typekro-fixture',
      adoption: 'none',
      verdict: 'allowed',
    });
    expect(JSON.stringify(adapted.direct[0]?.declarations)).toContain(
      'archimancy.io/provider-binding-digest',
    );
    for (const declaration of adapted.direct[0]?.declarations ?? []) {
      const encoded = declaration.props.artifactExecutionRecord;
      if (typeof encoded !== 'string') throw new Error('Expected an infrastructure execution record.');
      const record = decodeDirectArtifactExecutionRecord(encoded);
      expect(JSON.stringify(record.artifact.desired)).toContain('archimancy.io/provider-binding-digest');
      expect(JSON.stringify(record.artifact.desired)).toContain('archimancy.io/cluster-infrastructure-identity');
    }
    expect(adapted.direct[0]?.strategy).toBe("direct");
    expect(
      adapted.direct[0]?.declarations.every(
        (declaration) => declaration.props.retain === true,
      ),
    ).toBe(true);
    const directIds = new Set(
      adapted.direct[0]?.declarations.map((declaration) => declaration.id),
    );
    const rootDeclarations = adapted.declarations.filter((declaration) =>
      !directIds.has(declaration.id),
    );
    expect(
      rootDeclarations.every((declaration) =>
        declaration.dependsOn.every((dependency) => !directIds.has(dependency)),
      ),
    ).toBe(true);
    expect(
      Math.max(
        ...adapted.declarations
          .map((declaration, index) => ({ declaration, index }))
          .filter(({ declaration }) => directIds.has(declaration.id))
          .map(({ index }) => index),
      ),
    ).toBeLessThan(
      Math.min(
        ...adapted.declarations
          .map((declaration, index) => ({ declaration, index }))
          .filter(({ declaration }) => !directIds.has(declaration.id))
          .map(({ index }) => index),
      ),
    );

    const admittedGraph = withTypedInfrastructureFixtures(deploymentGraph);
    await expect(adaptApplicationDeploymentToTypeKroSource({
      graph: admittedGraph,
      root: bindTypeKroComposition(
        composition(),
        { name: 'adapter', image: 'nginx:1.27-alpine' },
        { factory: { namespace: 'adapter-test', waitForReady: false }, instanceNameOverride: 'adapter' },
      ),
      direct,
    })).rejects.toThrow(/provider-issued Kubernetes infrastructure safety capability is required/u);
    await expect(adaptApplicationDeploymentToTypeKroSource({
      graph: admittedGraph,
      root: bindTypeKroComposition(
        composition(),
        { name: 'adapter', image: 'nginx:1.27-alpine' },
        { factory: { namespace: 'adapter-test', waitForReady: false }, instanceNameOverride: 'adapter' },
      ),
      direct,
      infrastructureSafety: { discover: async () => ({ verdict: 'allowed' }) } as never,
    })).rejects.toThrow(/provider-issued Kubernetes infrastructure safety capability is required/u);
  });

  it('binds an injected Harbor installation to TypeKro and keeps its Secret prerequisites in the declarations', async () => {
    const base = graphWithSharedValkeyOperator();
    const nodeId = 'direct.provider.index.operator';
    const graph: ApplicationDeploymentGraph = {
      ...base,
      nodes: base.nodes.map(node => node.id === nodeId && node.kind === 'kubernetesDirect'
        ? {
            ...node,
            provider: { interface: 'ContainerRegistry', implementation: 'harbor-local-installation', version: '1' },
            spec: {
              compositionId: 'harbor-local-installation',
              reason: 'Explicitly injected Harbor installation.',
              configuration: {
                name: 'shared-harbor', namespace: 'harbor-system', profile: 'local-development',
                exposure: { type: 'clusterIP', externalUrl: 'https://harbor.example.test',
                  tls: { enabled: true, source: 'secret', secretName: 'harbor-tls' } },
                storage: { bucket: 'harbor', region: 'test', regionEndpoint: 'https://s3.example.test',
                  existingSecret: 'harbor-storage' },
                adminPasswordSecret: { name: 'harbor-admin' },
                componentSecrets: {
                  encryptionKey: 'harbor-encryption', core: 'harbor-core-secret',
                  jobservice: 'harbor-jobservice-secret', registry: 'harbor-registry-secret',
                  registryCredentials: 'harbor-registry-credentials', xsrf: 'harbor-xsrf',
                },
              },
            },
          }
        : node),
    };
    const binding = bindApplicationTypeKroDirectNodes(graph, { namespace: 'harbor-system' })[nodeId];
    expect(binding?.compositionId).toBe('harbor-local-installation');
    const declarations = await binding?.declarations('kro');
    const serialized = JSON.stringify(declarations);
    expect(serialized).toContain('HelmRelease');
    expect(serialized).toContain('harbor-storage');
    expect(serialized).toContain('harbor-admin');
  });

  it('reports incumbent identities when a retained controller blocks provider discovery', async () => {
    const graph = withTypedInfrastructureFixtures(graphWithSharedValkeyOperator());
    const direct = bindApplicationTypeKroDirectNodes(graph, {
      namespace: 'adapter-test',
      waitForReady: false,
    });
    const infrastructureSafety = createApplicationKubernetesInfrastructureSafetyCapabilityForTest({
      client: {
        async read(resource) {
          if (resource.kind === 'ConfigMap'
            && resource.metadata.name.startsWith('archimancy-infrastructure-migration-')) {
            throw { statusCode: 404 };
          }
          return {
            ...resource,
            metadata: { ...resource.metadata, uid: 'retained-controller-uid', resourceVersion: '17' },
          };
        },
        async list() { return []; },
      },
      clusterIdentity: 'kubernetes-cluster/typekro-fixture',
      providerBindingIdentity: 'provider-binding/typekro-test',
      providerBindingDigest: digestApplicationDeploymentValue({ fixture: 'typekro-provider-binding' }),
      connectionDigest: graph.metadata.identity.connection.digest,
    });

    let failure: unknown;
    try {
      await adaptApplicationDeploymentToTypeKroSource({
        graph,
        root: bindTypeKroComposition(
          composition(),
          { name: 'adapter', image: 'nginx:1.27-alpine' },
          { factory: { namespace: 'adapter-test', waitForReady: false } },
        ),
        direct,
        infrastructureSafety,
      });
    } catch (error) {
      failure = error;
    }
    expect(failure).toBeInstanceOf(Error);
    const message = String(failure);
    expect(message).toContain('Provider discovery blocked cluster infrastructure direct.provider.index.operator');
    expect(message).toContain('retained-controller-uid');
    expect(message).toContain('"resourceVersion":"17"');
    expect(message).toContain('"ownership":"external"');
    expect(message).toContain('"providerInfrastructureIdentity":null');
    expect(message).toContain('authorized retained-state migration is required before effects');
  });

  it("passes the managed search engine allowlist to TypeKro's direct ConfigMap", async () => {
    const application = app("adapter-search", {
      spec: type({ providers: { webSearch: { "engineNames?": "string[]" } } }),
      status: type({ ready: "boolean" }),
    });
    const { engineNames } = application.installation.spec.providers.webSearch;
    application.provide(WebSearch.named("search"), AgenticDedicated.webSearch({
      name: "adapter-search",
      namespace: "adapter-test",
      secretName: "adapter-search-key",
      redisUrl: "redis://cache:6379/0",
      ...(engineNames !== undefined ? { engineNames } : {}),
    }, { application: "adapter-search", namespace: "adapter-test" }));
    const authored = applicationGraphFor(application);
    if (!authored) throw new Error("Missing authored search graph.");
    const base = graph("kro");
    const compile = (engineNames?: string[]) => compileApplicationDeploymentGraph({
      graph: authored,
      target: "kubernetes",
      sourceGraphDigest: base.metadata.sourceGraphDigest,
      compilerVersion: "test",
      identity: base.metadata.identity,
      strategy: base.metadata.strategy,
      installationSpec: { providers: { webSearch: engineNames === undefined ? {} : { engineNames } } },
      artifacts: [],
    });
    const providerNode = authored.nodes.find(node => node.kind === "provider" && node.interface === "WebSearch");
    if (!providerNode) throw new Error("Missing authored search provider.");
    const bind = (engineNames?: string[]) => bindApplicationTypeKroDirectNodes(compile(engineNames).graph)[`direct.${providerNode.id}.searxng`];
    const binding = bind(["duckduckgo", "brave"]);
    expect(binding?.plan().diagnostics.filter((diagnostic) => diagnostic.severity === "error")).toEqual([]);
    const resources = (await binding?.declarations("direct"))?.map(({ props }) => props.resource);
    expect(resources).toContainEqual(expect.objectContaining({
      kind: "ConfigMap",
      metadata: expect.objectContaining({ name: "adapter-search-config" }),
      data: {
        "settings.yml": JSON.stringify({
          use_default_settings: { engines: { keep_only: ["duckduckgo", "brave"] } },
          engines: [{ name: "duckduckgo", disabled: false }, { name: "brave", disabled: false }],
          server: { limiter: true },
          search: { formats: ["html", "json"] },
          redis: { url: "redis://cache:6379/0" },
        }),
      },
    }));
    expect(resources?.filter(({ kind }) => kind === "Secret")).toEqual([]);
    expect(resources).toContainEqual(expect.objectContaining({
      kind: "Deployment",
      spec: expect.objectContaining({
        template: expect.objectContaining({
          spec: expect.objectContaining({
            containers: expect.arrayContaining([expect.objectContaining({
              env: expect.arrayContaining([{
                name: "SEARXNG_SECRET",
                valueFrom: { secretKeyRef: { name: "adapter-search-key", key: "secret_key" } },
              }]),
            })]),
          }),
        }),
      }),
    }));
    const defaultResources = (await bind()?.declarations("direct"))?.map(({ props }) => props.resource);
    expect(defaultResources).toContainEqual(expect.objectContaining({
      kind: "ConfigMap",
      data: { "settings.yml": expect.stringContaining("use_default_settings: true") },
    }));
    expect(() => bind([])).toThrow(/engineNames/u);
  });

  it("binds the maintained Starter local S3 service without serializing credential values", async () => {
    const deploymentGraph = graphWithLocalS3();
    const direct = bindApplicationTypeKroDirectNodes(deploymentGraph, {
      namespace: "adapter-test",
      waitForReady: false,
    });
    const binding = direct["direct.provider.objects.local-s3"];
    expect(binding?.compositionId).toBe("archimancy-local-s3");
    const plan = binding?.plan();
    const serializedPlan = JSON.stringify(plan);
    expect(serializedPlan).toContain("PersistentVolumeClaim");
    expect(serializedPlan).toContain("Deployment");
    expect(serializedPlan).toContain("NetworkPolicy");
    expect(serializedPlan).toContain("adapter-objects-credentials");
    expect(serializedPlan).not.toContain("AWS_SECRET_ACCESS_KEY=");

    const declarations = await binding?.declarations("direct");
    expect(declarations?.length).toBeGreaterThan(0);
    const serializedDeclarations = JSON.stringify(declarations);
    expect(serializedDeclarations).toContain('"kind":"Deployment"');
    expect(serializedDeclarations).toContain('"kind":"PersistentVolumeClaim"');
    expect(serializedDeclarations).toContain('"kind":"NetworkPolicy"');
    expect(serializedDeclarations).toContain(
      "docker.io/chrislusf/seaweedfs@sha256:4b42c212543a0acd4c0e675215ecdcaf62a186ef98def76c7e12701871222d15",
    );
    const claimDeclaration = declarations?.find(
      (declaration) =>
        declaration.props.resource.kind === "PersistentVolumeClaim",
    );
    const workloadDeclaration = declarations?.find(
      (declaration) => declaration.props.resource.kind === "Deployment",
    );
    expect(claimDeclaration).toBeDefined();
    expect(workloadDeclaration).toBeDefined();
    // WaitForFirstConsumer storage classes require the Pod to exist before
    // the claim can bind. The Deployment and PVC must therefore be created in
    // the same readiness layer, with Kubernetes coordinating their binding.
    expect(workloadDeclaration?.dependsOn).not.toContain(claimDeclaration?.id);

    // Verify exact compiled Deployment rollout strategy on the local S3 Deployment.
    const workloadRecord = decodeDirectArtifactExecutionRecord(
      workloadDeclaration!.props.artifactExecutionRecord!,
    );
    expect(workloadRecord.artifact.readiness.strategy).toEqual({
      kind: "registered",
      id: "archimancy.readiness.deployment-rollout",
      revision: "1",
    });

    // Verify the exact emitted RGD structure and CEL status.ready expression
    // emit zero kro-status-emission warnings, parse cleanly, and evaluate
    // accurately across rollout, stale generation, and scale-to-zero with omitted fields.
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const stderrSpy = vi.spyOn(process.stderr, "write").mockImplementation(() => true);
    let kroDeclarations: Awaited<ReturnType<NonNullable<typeof binding>["declarations"]>> | undefined;
    try {
      kroDeclarations = await binding?.declarations("kro");
      const logged = [
        ...warnSpy.mock.calls.flatMap((args) => args.map(String)),
        ...stderrSpy.mock.calls.map(([chunk]) => String(chunk)),
      ].join("\n");
      expect(logged).not.toContain("kro-status-emission");
    } finally {
      warnSpy.mockRestore();
      stderrSpy.mockRestore();
    }
    const rgd = kroDeclarations?.find(
      (declaration) => declaration.props.resource.kind === "ResourceGraphDefinition",
    )?.props.resource as {
      readonly apiVersion?: string;
      readonly kind?: string;
      readonly spec?: {
        readonly schema?: {
          readonly apiVersion?: string;
          readonly kind?: string;
          readonly status?: { readonly ready?: unknown };
        };
      };
    } | undefined;
    expect(rgd?.apiVersion).toBe("kro.run/v1alpha1");
    expect(rgd?.kind).toBe("ResourceGraphDefinition");
    expect(rgd?.spec?.schema?.apiVersion).toBeTruthy();
    expect(rgd?.spec?.schema?.kind).toBeTruthy();
    const rawReady = rgd?.spec?.schema?.status?.ready;
    expect(typeof rawReady).toBe("string");
    const readyCel = String(rawReady).replace(/^\$\{|\}$/gu, "");
    expect(readyCel).not.toContain("undefined");
    expect(parseCel(readyCel).isSuccess).toBe(true);
    const evalCases: readonly [string, Record<string, unknown>, boolean][] = [
      ["mixed-version RollingUpdate", { workload: { metadata: { generation: 2 }, spec: { replicas: 1 }, status: { observedGeneration: 2, replicas: 2, updatedReplicas: 1, readyReplicas: 1, availableReplicas: 1, unavailableReplicas: 1 } } }, false],
      ["steady rollout with unavailableReplicas omitted", { workload: { metadata: { generation: 2 }, spec: { replicas: 1 }, status: { observedGeneration: 2, replicas: 1, updatedReplicas: 1, readyReplicas: 1, availableReplicas: 1 } } }, true],
      ["scale-to-zero with omitted replica status fields", { workload: { metadata: { generation: 2 }, spec: { replicas: 0 }, status: { observedGeneration: 2 } } }, true],
      ["scale-to-zero still terminating", { workload: { metadata: { generation: 2 }, spec: { replicas: 0 }, status: { observedGeneration: 2, replicas: 1 } } }, false],
      ["stale generation", { workload: { metadata: { generation: 2 }, spec: { replicas: 1 }, status: { observedGeneration: 1, replicas: 1, updatedReplicas: 1, readyReplicas: 1, availableReplicas: 1 } } }, false],
      ["empty status", { workload: { metadata: { generation: 2 }, spec: { replicas: 1 }, status: {} } }, false],
      ["status completely omitted", { workload: { metadata: { generation: 1 }, spec: { replicas: 1 } } }, false],
      ["metadata completely omitted", { workload: { spec: { replicas: 1 }, status: { observedGeneration: 1 } } }, false],
      ["spec completely omitted", { workload: { metadata: { generation: 1 }, status: { observedGeneration: 1, replicas: 1, updatedReplicas: 1, readyReplicas: 1, availableReplicas: 1 } } }, true],
      ["partial updatedReplicas", { workload: { metadata: { generation: 2 }, spec: { replicas: 2 }, status: { observedGeneration: 2, replicas: 2, updatedReplicas: 1, readyReplicas: 2, availableReplicas: 2 } } }, false],
      ["omitted spec.replicas ready", { workload: { metadata: { generation: 1 }, spec: {}, status: { observedGeneration: 1, replicas: 1, updatedReplicas: 1, readyReplicas: 1, availableReplicas: 1 } } }, true],
      ["omitted spec.replicas unready", { workload: { metadata: { generation: 1 }, spec: {}, status: { observedGeneration: 1 } } }, false],
    ];
    for (const [label, ctx, expected] of evalCases) {
      expect(evaluateCel(readyCel, ctx), label).toBe(expected);
    }
  });

  it("binds v0.8 ClickStack and ClickHouse providers in both direct and KRO modes", async () => {
    const deploymentGraph = graphWithV08KubernetesProviders();
    const direct = bindApplicationTypeKroDirectNodes(deploymentGraph, {
      namespace: "adapter-test",
      waitForReady: false,
    });
    const namespace = direct["direct.provider.observability.namespace"];
    const operator = direct["direct.shared.clickhouse-operator"];
    const credentials = deploymentGraph.nodes.find(
      (node) => node.id === "external.provider.observability.clickstack-credentials",
    );
    const clickhouse = direct["direct.provider.observability.clickhouse"];
    const clickstack = direct["direct.provider.observability.clickstack"];

    expect(namespace?.compositionId).toBe("archimancy-namespace");
    expect(operator?.compositionId).toBe("clickhouse-operator-bootstrap");
    expect(clickhouse?.compositionId).toBe("archimancy-clickstack-clickhouse");
    expect(clickstack?.compositionId).toBe("archimancy-clickstack");
    expect(credentials).toMatchObject({
      provider: {
        interface: "Secret",
        implementation: "alchemy-kubernetes-generated-secret",
      },
      spec: {
        configuration: {
          name: "adapter-observability-credentials",
        },
      },
    });
    expect(JSON.stringify(clickhouse?.plan())).toContain("ClickHouseInstallation");
    expect(JSON.stringify(clickstack?.plan())).toContain("otlpHttpEndpoint");
    expect(JSON.stringify(clickhouse?.plan())).toContain("passwordSecretRef");
    expect(JSON.stringify(clickhouse?.plan())).toContain('"value":"512Mi"');
    expect(JSON.stringify(clickstack?.plan())).toContain("credentialsSecret");
    expect(JSON.stringify(clickstack?.plan())).toContain("valuesFrom");
    expect(JSON.stringify(clickstack?.plan())).not.toContain("CLICKHOUSE_PASSWORD");
    // The versioned Secret key name is intentionally public and appears in
    // secretKeyRef wiring/the bootstrap script; no inline key/value entry may
    // carry its secret value in the semantic plan.
    expect(JSON.stringify(clickstack?.plan())).not.toContain('"HYPERDX_API_KEY":"');
    expect(JSON.stringify(clickstack?.plan())).not.toContain("[object Object]");

    const clickstackDirectDeclarations = await clickstack?.declarations("direct");
    expect(clickstackDirectDeclarations?.some(
      (declaration) => declaration.props.resource.kind === "Namespace",
    )).toBe(false);

    for (const binding of [namespace, operator, clickhouse, clickstack]) {
      const directDeclarations = await binding?.declarations("direct");
      const kroDeclarations = await binding?.declarations("kro");
      expect(directDeclarations?.length).toBeGreaterThan(0);
      expect(kroDeclarations?.length).toBeGreaterThan(0);
    }
    expect(JSON.stringify(await clickstack?.declarations("kro"))).toContain(
      "typekroArtifactBindings",
    );

    const assembled = assembleApplicationTypeKroComposition(
      deploymentGraph,
      providerSourceComposition(),
    );
    const adapted = await adaptApplicationDeploymentToTypeKro({
        graph: deploymentGraph,
        root: bindTypeKroComposition(assembled, { name: "adapter" }, {
          factory: { namespace: "archimancy-system", waitForReady: false },
          instanceNameOverride: "adapter",
          artifacts: typeKroArtifactRequirements(
            deploymentGraph,
            "kubernetes.application",
          ),
        }),
        direct,
      });
    expect(adapted).toMatchObject({ declarationCount: expect.any(Number) });
    const stampedNamespace = adapted.direct
      .find((group) => group.deploymentNodeId === 'direct.provider.observability.namespace')
      ?.declarations.find((declaration) => declaration.props.resource.kind === 'Namespace')
      ?.props.resource;
    expect(stampedNamespace).toBeDefined();
    if (!stampedNamespace) throw new Error('Adapted deployment lacks the provider Namespace.');
    expect(getResourceScope(stampedNamespace)).toBe('cluster');
  });

  it("binds the compiler-generated Celld Worker fleet without embedding credentials", async () => {
    const deploymentGraph = graphWithV08KubernetesProviders({ observability: false });
    const providerWorkloads = deploymentGraph.runtimeAccess.workloads.filter(
      ({ kubernetes }) => kubernetes?.materialization.authority === 'operator-reconciled'
        && kubernetes.materialization.deploymentNodeId === 'direct.provider.actors.celld',
    );
    expect(providerWorkloads).toHaveLength(2);
    expect(providerWorkloads).toEqual(expect.arrayContaining([
      expect.objectContaining({
        kubernetes: expect.objectContaining({
          resource: expect.objectContaining({ kind: 'Job', name: expect.stringMatching(/^adapter-actors-deploy-/u) }),
        }),
      }),
      expect.objectContaining({
        executionIdentities: expect.arrayContaining([
          expect.stringContaining('execution-boundaries'),
        ]),
        kubernetes: expect.objectContaining({
          resource: expect.objectContaining({ kind: 'StatefulSet', name: 'adapter-actors' }),
        }),
      }),
    ]));
    const actorExecution = deploymentGraph.runtimeAccess.executions.find(
      ({ nodeId }) => nodeId === 'actor.workspace.v1',
    );
    expect(actorExecution).toBeDefined();
    expect(providerWorkloads.find(({ kubernetes }) =>
      kubernetes?.resource.kind === 'StatefulSet')?.executionIdentities)
      .toContain(actorExecution?.executionIdentity);
    expect(providerWorkloads.flatMap(({ kubernetes }) =>
      kubernetes?.credentialProjections ?? [])).toEqual(expect.arrayContaining([
        { resourceId: 'v1/Secret/adapter-test/adapter-actor-state', keys: ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'] },
        { resourceId: 'v1/Secret/adapter-test/adapter-actors-authorization', keys: ['actor-authorization', 'application-authorization', 'connection-signing-key', 'operator-authorization'] },
      ]));
    const direct = bindApplicationTypeKroDirectNodes(deploymentGraph, {
      namespace: "adapter-test",
      waitForReady: false,
    });
    const binding = direct["direct.provider.actors.celld"];
    const operatorBinding = direct['direct.provider.actors.celld-operator'];
    expect(binding?.compositionId).toBe("archimancy-celld-fleet-installation");
    expect(operatorBinding?.compositionId).toBe('archimancy-celld-operator-bootstrap');
    expect(operatorBinding?.plan().nodes).toContainEqual(expect.objectContaining({
      id: 'celldFleetCrd',
      readinessStrategy: {
        kind: 'registered',
        id: 'archimancy.readiness.celld-fleet-crd',
        revision: '2',
      },
    }));

    const operatorDeclarations = await operatorBinding?.declarations('direct');
    expect(operatorDeclarations?.some(({ props }) =>
      props.resource.kind === 'Namespace'
      && props.resource.metadata.name === 'archimancy-celld-system')).toBe(true);
    expect(operatorDeclarations?.flatMap(({ artifactOutputUses }) => artifactOutputUses ?? []))
      .toContainEqual({
        requirementId: 'artifact.operator.archimancy-celld-operator',
        output: 'immutableReference',
        sensitive: false,
      });

    const plan = JSON.stringify(binding?.plan());
    expect(plan).toContain("CelldFleet");
    expect(plan).not.toContain("StatefulSet");
    expect(plan).not.toContain("NetworkPolicy");
    expect(plan).toContain("artifact.celld-runtime");
    expect(plan).toContain(
      "http://adapter-api.adapter-test.svc.cluster.local:8080",
    );
    expect(plan).not.toContain("authorization\":\"");

    const directDeclarations = await binding?.declarations("direct");
    const kroDeclarations = await binding?.declarations("kro");
    expect(directDeclarations?.some(({ props }) =>
      props.resource.kind === "CelldFleet"
    )).toBe(true);
    expect(directDeclarations?.some(({ props }) => props.resource.kind === 'StatefulSet')).toBe(false);
    const fleet = directDeclarations?.find(({ props }) =>
      props.resource.kind === "CelldFleet"
    )?.props.resource;
    expect(fleet?.spec).toMatchObject({
      runtimeSecretRef: { contract: 'archimancy.celld-runtime/v1' },
      objectStore: { credentials: { secretRef: { contract: 'archimancy.object-store.s3-credentials/v1' } } },
    });
    expect(kroDeclarations?.length).toBeGreaterThan(0);
    expect(
      directDeclarations?.flatMap(({ artifactOutputUses }) => artifactOutputUses ?? []),
    ).toContainEqual({
      requirementId: "artifact.celld-runtime",
      output: "immutableReference",
      sensitive: false,
    });
    expect(
      directDeclarations?.flatMap(({ artifactOutputUses }) => artifactOutputUses ?? []),
    ).not.toContainEqual(expect.objectContaining({
      requirementId: "external.provider.actors.celld-authorization",
    }));
    expect(JSON.stringify(directDeclarations)).toContain(
      "adapter-actors-authorization",
    );

    const adapted = await adaptApplicationDeploymentToTypeKro({
      graph: deploymentGraph,
      root: bindTypeKroComposition(
        composition('adapter'),
        { name: 'adapter', image: 'nginx:1.27-alpine' },
        {
          factory: { namespace: 'adapter-test', waitForReady: false },
          instanceNameOverride: 'adapter',
        },
      ),
      direct,
    });
    expect(adapted.direct.find(({ deploymentNodeId }) =>
      deploymentNodeId === 'direct.provider.actors.celld')).toBeDefined();
    const adaptedOperatorCrd = adapted.direct.find(({ deploymentNodeId }) =>
      deploymentNodeId === 'direct.provider.actors.celld-operator')?.declarations.find(({ props }) =>
      props.resource.kind === 'CustomResourceDefinition'
      && props.resource.metadata.name === 'celldfleets.celld.archimancy.io');
    const adaptedCrdExecutionRecord = adaptedOperatorCrd?.props.artifactExecutionRecord;
    if (typeof adaptedCrdExecutionRecord !== 'string') {
      throw new Error('The adapted CelldFleet CRD has no TypeKro direct execution record.');
    }
    expect(decodeDirectArtifactExecutionRecord(adaptedCrdExecutionRecord).artifact.readiness.strategy)
      .toEqual({ kind: 'registered', id: 'archimancy.readiness.celld-fleet-crd', revision: '2' });

    const missingFleet = {
      ...binding!,
      declarations: async (strategy: 'direct' | 'kro') =>
        (await binding!.declarations(strategy)).filter(({ props }) =>
          props.resource.kind !== 'CelldFleet'),
    };
    await expect(adaptApplicationDeploymentToTypeKro({
      graph: deploymentGraph,
      root: bindTypeKroComposition(
        composition('adapter'),
        { name: 'adapter', image: 'nginx:1.27-alpine' },
        {
          factory: { namespace: 'adapter-test', waitForReady: false },
          instanceNameOverride: 'adapter',
        },
      ),
      direct: { ...direct, 'direct.provider.actors.celld': missingFleet },
    })).rejects.toThrow(/emitted no declarations/u);
  });

  it("binds the dedicated Rook operator and platform as retained singletons before its application claim", async () => {
    const deploymentGraph = graphWithManagedRook();
    const direct = bindApplicationTypeKroDirectNodes(deploymentGraph, {
      namespace: "adapter-test",
      waitForReady: false,
    });
    const operator = direct["direct.provider.objects.rook-operator"];
    const platform = direct["direct.provider.objects.rook-platform"];
    const claim = direct["direct.provider.objects.claim"];

    expect(operator?.compositionId).toBe("archimancy-rook-ceph-operator");
    expect(platform?.compositionId).toBe(
      "archimancy-rook-ceph-external-operator-single-node-platform",
    );
    expect(claim?.compositionId).toBe("rook-object-storage-claim");

    const operatorDeclarations = await operator?.declarations("direct");
    const platformDeclarations = await platform?.declarations("direct");
    const claimDeclarations = await claim?.declarations("direct");
    expect(operatorDeclarations?.length).toBeGreaterThan(0);
    expect(platformDeclarations?.length).toBeGreaterThan(0);
    expect(claimDeclarations?.length).toBeGreaterThan(0);
    expect(
      operatorDeclarations?.every(
        (declaration) => declaration.props.retain === true,
      ),
    ).toBe(true);
    expect(
      platformDeclarations?.every(
        (declaration) => declaration.props.retain === true,
      ),
    ).toBe(true);
    for (const declaration of platformDeclarations ?? []) {
      expect(
        declaration.props.resource.metadata.annotations?.[
          "typekro.io/singleton-spec-fingerprint"
        ],
      ).toMatch(/^fnv64:[a-f0-9]{16}$/);
      const artifactExecutionRecord = declaration.props.artifactExecutionRecord;
      expect(artifactExecutionRecord).toBeTypeOf("string");
      if (typeof artifactExecutionRecord !== "string") {
        throw new Error("Expected a direct artifact execution record.");
      }
      const record = decodeDirectArtifactExecutionRecord(artifactExecutionRecord);
      expect(JSON.stringify(record.artifact)).toContain(
        "typekro.io/singleton-spec-fingerprint",
      );
    }

    const adapted = await adaptApplicationDeploymentToTypeKro({
      graph: deploymentGraph,
      root: bindTypeKroComposition(
        composition(),
        { name: "adapter", image: "nginx:1.27-alpine" },
        {
          factory: { namespace: "adapter-test", waitForReady: false },
          instanceNameOverride: "adapter",
        },
      ),
      direct,
    });
    const platformIds = new Set(
      platformDeclarations?.map((declaration) => declaration.id),
    );
    const operatorIds = new Set(
      operatorDeclarations?.map((declaration) => declaration.id),
    );
    const claimIds = new Set(
      claimDeclarations?.map((declaration) => declaration.id),
    );
    const lastOperator = Math.max(
      ...adapted.declarations
        .map((declaration, index) => ({ declaration, index }))
        .filter(({ declaration }) => operatorIds.has(declaration.id))
        .map(({ index }) => index),
    );
    const firstPlatform = Math.min(
      ...adapted.declarations
        .map((declaration, index) => ({ declaration, index }))
        .filter(({ declaration }) => platformIds.has(declaration.id))
        .map(({ index }) => index),
    );
    const lastPlatform = Math.max(
      ...adapted.declarations
        .map((declaration, index) => ({ declaration, index }))
        .filter(({ declaration }) => platformIds.has(declaration.id))
        .map(({ index }) => index),
    );
    const firstClaim = Math.min(
      ...adapted.declarations
        .map((declaration, index) => ({ declaration, index }))
        .filter(({ declaration }) => claimIds.has(declaration.id))
        .map(({ index }) => index),
    );
    expect(lastOperator).toBeLessThan(firstPlatform);
    expect(lastPlatform).toBeLessThan(firstClaim);
  });

  it("binds managed JetStream through the released direct NATS bootstrap composition", async () => {
    const deploymentGraph = graphWithNatsBootstrap();
    const direct = bindApplicationTypeKroDirectNodes(deploymentGraph, {
      namespace: "adapter-test",
      waitForReady: false,
    });
    const binding = direct["direct.provider.event-log.nats"];
    expect(binding?.compositionId).toBe("nats-bootstrap");
    const plan = binding?.plan();
    expect(JSON.stringify(plan)).toContain("HelmRelease");
    expect(JSON.stringify(plan)).toContain("adapter-events");
    expect(JSON.stringify(plan)).toContain("nack");

    const declarations = await binding?.declarations("direct");
    expect(declarations?.length).toBeGreaterThan(0);
    expect(
      declarations?.some(
        (declaration) =>
          declaration.props.resource.kind === "HelmRelease"
          && declaration.props.resource.metadata?.name === "adapter-events",
      ),
    ).toBe(true);
    expect(
      declarations?.some(
        (declaration) =>
          declaration.props.resource.kind === "HelmRelease"
          && declaration.props.resource.metadata?.name === "nack",
      ),
    ).toBe(true);
    const nack = declarations?.find(
      (declaration) =>
        declaration.props.resource.kind === "HelmRelease"
        && declaration.props.resource.metadata?.name === "nack",
    );
    const server = declarations?.find(
      (declaration) =>
        declaration.props.resource.kind === "HelmRelease"
        && declaration.props.resource.metadata?.name === "adapter-events",
    );
    expect(nack?.props.retain).toBe(true);
    expect(server?.props.retain).not.toBe(true);
    const retained = declarations?.filter(
      (declaration) => declaration.props.retain === true,
    ) ?? [];
    expect(
      retained.every(
        (declaration) => declaration.id.toLowerCase().includes("nack"),
      ),
      JSON.stringify(retained.map((declaration) => ({
        id: declaration.id,
        kind: declaration.props.resource.kind,
        name: declaration.props.resource.metadata?.name,
        namespace: declaration.props.resource.metadata?.namespace,
      }))),
    ).toBe(true);

    const splitGraph: ApplicationDeploymentGraph = {
      ...deploymentGraph,
      nodes: [
        {
          id: "direct.shared.nack-controller",
          kind: "kubernetesDirect",
          contractVersion: 1,
          source: { semanticNodeId: "provider.event-log" },
          provider: {
            interface: "EventLog",
            implementation: "nack-controller-bootstrap",
            version: "1",
          },
          scope: {
            connectionDigest: deploymentGraph.metadata.identity.connection.digest,
            namespace: "typekro-nack-system",
          },
          capabilities: { strategies: ["direct", "kro"], alchemy: true },
          configurationDigest: digestApplicationDeploymentValue({
            name: "nack",
            namespace: "typekro-nack-system",
            namespaceOwnership: "owned",
          }),
          inputs: {},
          outputs: [{ name: "ready", type: "boolean", sensitivity: "public", persistence: "state" }],
          lifecycle: { ownership: "shared", deletion: "retain", adoption: "createOrAdoptExact" },
          infrastructure: {
            apiVersion: "archimancy.infrastructureSemantics/v1alpha1",
            scope: "cluster",
            class: "controller",
            compatibility: { name: "nack", namespace: "typekro-nack-system", namespaceOwnership: "owned" },
          },
          spec: {
            compositionId: "nack-controller-bootstrap",
            reason: "Install shared NACK controller.",
            configuration: { name: "nack", namespace: "typekro-nack-system", namespaceOwnership: "owned" },
            ownership: "shared",
            deletion: "retain",
          },
        },
        ...deploymentGraph.nodes,
      ],
      edges: [
        { from: "direct.shared.nack-controller", to: "direct.provider.event-log.nats", relationship: "installsApi" },
        ...deploymentGraph.edges,
      ],
    };
    const splitDirect = bindApplicationTypeKroDirectNodes(splitGraph, {
      namespace: "adapter-test",
      waitForReady: false,
    });
    const splitNackDeclarations = await splitDirect["direct.shared.nack-controller"]?.declarations("direct");
    const splitNatsDeclarations = await splitDirect["direct.provider.event-log.nats"]?.declarations("direct");
    expect(splitNackDeclarations?.some((declaration) => declaration.props.resource.metadata?.name === "nack")).toBe(true);
    expect(splitNatsDeclarations?.some((declaration) => declaration.props.resource.metadata?.name === "adapter-events")).toBe(true);
    expect(splitNatsDeclarations?.some((declaration) => declaration.props.resource.metadata?.name === "nack")).toBe(false);
    expect(splitNatsDeclarations?.some((declaration) => declaration.props.resource.metadata?.name === "typekro-nack-system")).toBe(false);
  });

  it("binds Hatchet through the released direct installation composition", async () => {
    const deploymentGraph = graphWithHatchetInstallation();
    const direct = bindApplicationTypeKroDirectNodes(deploymentGraph, {
      namespace: "adapter-test",
      waitForReady: false,
    });
    const binding = direct["direct.provider.workflow-engine.hatchet"];
    expect(binding?.compositionId).toBe("hatchet-installation");
    const plan = binding?.plan();
    expect(JSON.stringify(plan)).toContain("hatchet-stack");
    expect(JSON.stringify(plan)).toContain("adapter-workflows-database");
    expect(JSON.stringify(plan)).not.toContain("targetPath");

    const declarations = await binding?.declarations("direct");
    expect(declarations).toEqual(expect.arrayContaining([
      expect.objectContaining({
        props: expect.objectContaining({
          resource: expect.objectContaining({
            kind: "HelmRelease",
            metadata: expect.objectContaining({ name: "hatchet" }),
          }),
        }),
      }),
      expect.objectContaining({
        props: expect.objectContaining({
          resource: expect.objectContaining({
            kind: "HelmRepository",
          }),
        }),
      }),
    ]));
  });

  it("materializes retained application CRDs as ordered TypeKro direct declarations", async () => {
    const base = graph("kro");
    const manifest = {
      apiVersion: "apiextensions.k8s.io/v1",
      kind: "CustomResourceDefinition",
      metadata: { name: "entries.testing.archimancy.com" },
      spec: {
        group: "testing.archimancy.com",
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
            schema: { openAPIV3Schema: { type: "object" } },
          },
        ],
      },
    } as const;
    const crdNodeId = "direct.crd.entries";
    const deploymentGraph: ApplicationDeploymentGraph = {
      ...base,
      nodes: [
        {
          id: crdNodeId,
          kind: "kubernetesDirect",
          contractVersion: 1,
          source: {},
          provider: {
            interface: "CustomResourceDefinition",
            implementation: "typekro-kubernetes",
            version: "1",
          },
          scope: {
            connectionDigest: base.metadata.identity.connection.digest,
          },
          capabilities: { strategies: ["direct"], alchemy: true },
          configurationDigest: digestApplicationDeploymentValue({
            name: manifest.metadata.name,
            manifest,
          }),
          inputs: {},
          outputs: [
            {
              name: "reference",
              type: "resourceReference",
              sensitivity: "public",
              persistence: "state",
            },
          ],
          lifecycle: {
            ownership: "shared",
            deletion: "retain",
            adoption: "createOrAdoptExact",
          },
          spec: {
            compositionId: "archimancy-custom-resource-definition",
            reason: "Establish the API first.",
            configuration: {
              name: manifest.metadata.name,
              manifest,
            },
          },
        },
        ...base.nodes,
      ],
      edges: [
        {
          from: crdNodeId,
          to: "kubernetes.application",
          relationship: "installsApi",
        },
      ],
    };
    const direct = bindApplicationTypeKroDirectNodes(deploymentGraph, {
      namespace: "adapter-test",
      waitForReady: false,
    });
    const adapted = await adaptApplicationDeploymentToTypeKro({
      graph: deploymentGraph,
      root: bindTypeKroComposition(
        composition(),
        { name: "adapter", image: "nginx:1.27-alpine" },
        {
          factory: { namespace: "adapter-test", waitForReady: false },
          instanceNameOverride: "adapter",
        },
      ),
      direct,
    });

    expect(Object.keys(direct)).toEqual([crdNodeId]);
    expect(adapted.direct).toHaveLength(1);
    expect(
      adapted.direct[0]?.declarations.every(
        (declaration) => declaration.props.retain === true,
      ),
    ).toBe(true);
    expect(JSON.stringify(adapted.direct[0]?.declarations)).toContain(
      "entries.testing.archimancy.com",
    );
    expect(JSON.stringify(adapted.direct[0]?.declarations)).toContain(
      "CustomResourceDefinition",
    );
  });

  it("binds the released TypeKro Envoy AI Gateway production composition", async () => {
    const deploymentGraph = graphWithEnvoyAIGateway();
    const direct = bindApplicationTypeKroDirectNodes(deploymentGraph, {
      namespace: "adapter-test",
      waitForReady: false,
    });
    expect(Object.keys(direct)).toEqual(["direct.provider.ai.gateway"]);
    const adapted = await adaptApplicationDeploymentToTypeKro({
      graph: deploymentGraph,
      root: bindTypeKroComposition(
        envoyEndpointComposition(),
        { name: "adapter" },
        {
          factory: { namespace: "adapter-test", waitForReady: false },
          instanceNameOverride: "adapter",
          artifacts: typeKroArtifactRequirements(
            deploymentGraph,
            "kubernetes.application",
          ),
        },
      ),
      direct,
    });
    expect(adapted.direct).toHaveLength(1);
    expect(adapted.direct[0]?.semanticPlan.composition).toBe(
      "envoy-ai-gateway",
    );
    expect(adapted.direct[0]?.declarations.length).toBeGreaterThan(0);
    expect(
      adapted.direct[0]?.declarations.flatMap(
        (declaration) => declaration.artifactOutputUses ?? [],
      ),
    ).toEqual([]);
  });

  it("retains TypeKro singleton owners and their hoisted namespaces across application stack destroy", async () => {
    const adapted = await adaptApplicationDeploymentToTypeKro({
      graph: graph("kro"),
      root: bindTypeKroComposition(
        compositionWithSharedOwner(),
        { name: "adapter", image: "nginx:1.27-alpine" },
        {
          factory: { namespace: "adapter-test", waitForReady: false },
          instanceNameOverride: "adapter",
        },
      ),
    });

    const retainedKinds = adapted.root.declarations
      .filter((declaration) => declaration.props.retain === true)
      .map((declaration) => declaration.props.resource.kind)
      .sort();
    expect(retainedKinds).toEqual([
      "AdapterSharedOwner",
      "Namespace",
      "ResourceGraphDefinition",
    ]);
    const application = adapted.root.declarations.find(
      (declaration) => declaration.props.resource.kind === "AdapterApp",
    );
    const applicationRgd = adapted.root.declarations.find(
      (declaration) =>
        declaration.props.resource.kind === "ResourceGraphDefinition" &&
        declaration.props.resource.metadata.name === "adapter-app",
    );
    expect(application?.props.retain).not.toBe(true);
    expect(applicationRgd?.props.retain).not.toBe(true);
  });

  it("keeps supporting-composition ordering out of TypeKro canonical dependencies", async () => {
    const binding = bindTypeKroCompositionWithSupportingDeclarations(
      bindTypeKroComposition(
        composition(),
        { name: "adapter", image: "nginx:1.27-alpine" },
        {
          factory: { namespace: "adapter-test", waitForReady: false },
          instanceNameOverride: "adapter",
        },
      ),
      bindTypeKroComposition(
        compositionWithSharedOwner(),
        { name: "adapter", image: "nginx:1.27-alpine" },
        {
          factory: { namespace: "adapter-test", waitForReady: false },
          instanceNameOverride: "adapter",
        },
      ),
    );

    const declarations = await binding.declarations("kro");
    const rootRgd = declarations.find(
      (declaration) =>
        declaration.props.resource.kind === "ResourceGraphDefinition" &&
        declaration.props.resource.metadata.name === "adapter-app",
    );
    const rootInstance = declarations.find(
      (declaration) => declaration.props.resource.kind === "AdapterApp",
    );
    const supportingInstance = declarations.find(
      (declaration) =>
        declaration.props.resource.kind === "AdapterSharedOwner",
    );
    expect(rootRgd).toBeDefined();
    expect(rootInstance).toBeDefined();
    expect(supportingInstance).toBeDefined();
    expect(rootRgd?.dependsOn).toEqual([]);
    expect(rootRgd?.orderingOnlyDependsOn).toEqual([
      supportingInstance?.id,
    ]);
    expect(rootInstance?.dependsOn).toEqual([rootRgd?.id]);

    const filteredBinding = bindTypeKroCompositionWithSupportingDeclarations(
      bindTypeKroComposition(
        composition(),
        { name: "adapter", image: "nginx:1.27-alpine" },
        {
          factory: { namespace: "adapter-test", waitForReady: false },
          instanceNameOverride: "adapter",
        },
      ),
      bindTypeKroComposition(
        compositionWithSharedOwner(),
        { name: "adapter", image: "nginx:1.27-alpine" },
        {
          factory: { namespace: "adapter-test", waitForReady: false },
          instanceNameOverride: "adapter",
        },
      ),
      { excludedCompositionNames: new Set(["adapter-shared-owner"]) },
    );
    const filteredDeclarations = await filteredBinding.declarations("kro");
    expect(filteredDeclarations.some((d) => d.props.resource.kind === "AdapterSharedOwner")).toBe(false);
    expect(filteredDeclarations.some((d) => d.props.resource.kind === "ResourceGraphDefinition" && d.props.resource.metadata.name === "adapter-shared-owner")).toBe(false);
  });

  // typecast: preserve the two deployment strategy literals for parameterized coverage.
  for (const strategy of ["direct", "kro"] as const) {
    it(`reconstructs the compiler's complete materialized graph in ${strategy} mode`, async () => {
      const deploymentGraph = materializedGraph(strategy);
      const assembled = assembleApplicationTypeKroComposition(
        deploymentGraph,
        materializedSourceComposition(),
      );
      const adapted = await adaptApplicationDeploymentToTypeKro({
        graph: deploymentGraph,
        root: bindTypeKroComposition(
          assembled,
          { name: "adapter", enabled: true },
          {
            factory: {
              namespace: "adapter-test",
              waitForReady: false,
            },
            instanceNameOverride: "adapter",
            artifacts: typeKroArtifactRequirements(
              deploymentGraph,
              "kubernetes.application",
            ),
          },
        ),
      });

      expect(adapted.root.strategy).toBe(strategy);
      expect(adapted.root.semanticPlan.nodeCount).toBeGreaterThanOrEqual(2);
      if (strategy === "kro") {
        const rootRgd = adapted.root.declarations.find(
          (declaration) =>
            declaration.props.resource.kind === "ResourceGraphDefinition",
        );
        expect(rootRgd).toBeDefined();
        expect(
          Reflect.get(rootRgd?.props.resource.metadata ?? {}, "ownerReferences"),
        ).toBeUndefined();
        expect(
          Reflect.get(
            rootRgd?.props.resource ?? {},
            "withReadinessEvaluator",
          ),
        ).toBeUndefined();
        expect(rootRgd?.props.kroArtifactBundle).toBeTypeOf("string");
      }
      expect(
        adapted.root.semanticPlan.diagnostics.filter(
          (diagnostic) =>
            /\bsvc\b/i.test(diagnostic.message) ||
            /namespace.+(?:has no|missing).+namespace/i.test(
              diagnostic.message,
            ),
        ),
      ).toEqual([]);
      expect(
        adapted.declarations.flatMap(
          (declaration) => declaration.artifactOutputUses ?? [],
        ),
      ).toContainEqual({
        requirementId: "artifact.web",
        output: "immutableReference",
        sensitive: false,
      });
      const serializedDeclarations = JSON.stringify(adapted.declarations);
      expect(serializedDeclarations).toContain('"kind":"CiliumNetworkPolicy"');
      expect(serializedDeclarations).not.toContain("json.marshal(undefined)");
      expect(serializedDeclarations).toContain(
        '"imagePullPolicy":"IfNotPresent"',
      );
      expect(serializedDeclarations).toContain('"name":"existing-pull"');
      expect(serializedDeclarations).toContain('"name":"adapter-registry-pull"');
      if (strategy === "kro") {
        expect(serializedDeclarations).toContain(
          "registryPullSecret.metadata.resourceVersion",
        );
        const rootRgd = adapted.declarations.find(
          (declaration) =>
            declaration.props.resource.kind === "ResourceGraphDefinition" &&
            declaration.props.resource.metadata.name === "adapter-app",
        );
        // typecast: the generic Kubernetes declaration intentionally exposes an untyped spec; this test inspects only its generated RGD surface.
        const rootRgdSpec = rootRgd?.props.resource.spec as {
          resources?: readonly {
            id?: string;
            template?: {
              spec?: {
                template?: {
                  metadata?: {
                    annotations?: Readonly<Record<string, unknown>>;
                  };
                  spec?: {
                    imagePullSecrets?: readonly {
                      readonly name?: unknown;
                    }[];
                  };
                };
              };
            };
            includeWhen?: readonly string[];
          }[];
          schema?: {
            status?: {
              ready?: string;
              observedVersion?: string;
              artifactDigest?: string;
            };
          };
        };
        const deploymentTemplate = rootRgdSpec?.resources?.find(
          (resource) => resource.id === "applicationDeployment",
        );
        const migrationTemplate = rootRgdSpec?.resources?.find(
          (resource) => resource.id === "applicationMigration",
        );
        expect(deploymentTemplate?.includeWhen).toEqual([
          "${schema.spec.enabled}",
        ]);
        expect(
          deploymentTemplate?.template?.spec?.template?.metadata?.annotations,
        ).not.toHaveProperty("archimancy.com/include-when");
        expect(JSON.stringify(deploymentTemplate)).toContain(
          "registry-pull-secret-resource-version",
        );
        expect(JSON.stringify(migrationTemplate)).not.toContain(
          "registry-pull-secret-resource-version",
        );
        expect(
          migrationTemplate?.template?.spec?.template?.spec?.imagePullSecrets,
        ).toContainEqual({ name: "adapter-registry-pull" });
        const ready = rootRgdSpec?.schema?.status?.ready;
        const status = rootRgdSpec?.schema?.status;
        expect(ready).toContain(
          'installationContract.metadata.annotations["archimancy.com/active-application"]',
        );
        expect(ready).not.toContain("schema.spec");
        expect(status?.observedVersion).toBe(
          "${installationContract.data.version}",
        );
        expect(status?.artifactDigest).toBe(
          "${installationContract.data.artifactDigest}",
        );
        expect(serializedDeclarations).toContain("json.marshal(schema.spec)");
        expect(serializedDeclarations).toContain(
          'installationContract.metadata.annotations[\\"archimancy.com/active-application\\"]',
        );
        expect(serializedDeclarations).not.toContain(
          'schema.spec.enabled == \\"true\\" ? applicationDeployment.status',
        );
      } else {
        expect(adapted.declarations).toContainEqual(
          expect.objectContaining({
            props: expect.objectContaining({
              resource: expect.objectContaining({
                kind: "ConfigMap",
                data: expect.objectContaining({
                  "spec.json": '{"name":"adapter","enabled":true}',
                }),
              }),
            }),
          }),
        );
        const ciliumPolicy = adapted.declarations.find(
          (declaration) =>
            declaration.props.resource.kind === "CiliumNetworkPolicy",
        );
        expect(ciliumPolicy?.props.artifactExecutionRecord).toBeTypeOf(
          "string",
        );
        const ciliumRecord = decodeDirectArtifactExecutionRecord(
          ciliumPolicy!.props.artifactExecutionRecord!,
        );
        expect(ciliumRecord.artifact.readiness.strategy).toEqual({
          kind: "registered",
          id: "archimancy.readiness.resource-observed",
          revision: "1",
        });
        const deploymentDeclaration = adapted.declarations.find(
          (declaration) => declaration.props.resource.kind === "Deployment",
        );
        expect(deploymentDeclaration?.props.artifactExecutionRecord).toBeTypeOf(
          "string",
        );
        const deploymentRecord = decodeDirectArtifactExecutionRecord(
          deploymentDeclaration!.props.artifactExecutionRecord!,
        );
        expect(deploymentRecord.artifact.readiness.strategy).toEqual({
          kind: "registered",
          id: "archimancy.readiness.deployment-rollout",
          revision: "1",
        });
      }
    });
  }

  it("keeps static generated-Secret identities out of the root artifact surface", async () => {
    const deploymentGraph = materializedGraphWithStaticGeneratedSecret();
    const assembled = assembleApplicationTypeKroComposition(
      deploymentGraph,
      materializedSourceComposition(),
    );
    const binding = bindTypeKroComposition(
      assembled,
      { name: "adapter", enabled: true },
      {
        factory: {
          namespace: "adapter-test",
          waitForReady: false,
        },
        instanceNameOverride: "adapter",
        artifacts: typeKroArtifactRequirements(
          deploymentGraph,
          "kubernetes.application",
        ),
      },
    );

    const declarations = await binding.declarations("kro");
    expect(
      declarations.flatMap(
        (declaration) => declaration.artifactOutputUses ?? [],
      ),
    ).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          requirementId: "external.provider.object-storage.credentials",
        }),
      ]),
    );
    const serialized = JSON.stringify(declarations);
    expect(serialized).toContain('"name":"adapter-object-credentials"');
    expect(serialized).not.toContain(
      "external.provider.object-storage.credentials",
    );
  });

  it("retains the originating TypeKro lifecycle authority for interrupted Alchemy cleanup", async () => {
    const calls: unknown[] = [];
    const lifecycleComposition = {
      name: "lifecycle-app",
      inspect: () => ({}) as never,
      plan: () => ({}) as never,
      factory: (strategy: "direct" | "kro", options: unknown) => {
        calls.push(["factory", strategy, options]);
        return {
          resourceMutationBoundary: 'before-delete-v1',
          toAlchemyResources: async () => [],
          deleteInstance: async (name: string, options: unknown) => {
            calls.push(["delete", name, options]);
            return { status: "complete", blockers: [] };
          },
          dispose: async () => { calls.push(["dispose"]); },
        };
      },
    };
    const binding = bindTypeKroComposition(
      lifecycleComposition as never,
      { name: "spec-name" },
      {
        instanceNameOverride: "durable-instance",
        factory: { namespace: "lifecycle", timeout: 42_000 },
      },
    );

    const beforeDeleteResource = async () => ({
      presence: 'present' as const,
      uid: 'uid-1',
      resourceVersion: '7',
    });
    await binding.deleteInstance("direct", { beforeDeleteResource });

    expect(calls).toEqual([
      ["factory", "direct", expect.objectContaining({ namespace: "lifecycle" })],
      ["delete", "durable-instance", { timeout: 42_000, beforeDeleteResource }],
      ["dispose"],
    ]);
  });

  it('fails closed when TypeKro lacks the resource-level delete boundary', async () => {
    const binding = bindTypeKroComposition({
      name: 'legacy-cleanup',
      inspect: () => ({}) as never,
      plan: () => ({}) as never,
      factory: () => ({
        toAlchemyResources: async () => [],
        deleteInstance: async () => ({ status: 'complete', blockers: [] }),
        dispose: async () => {},
      }),
    } as never, { name: 'legacy' });

    await expect(binding.deleteInstance('direct', {
      beforeDeleteResource: async () => ({ presence: 'absent' }),
    })).rejects.toThrow(/does not expose the before-delete-v1 resource mutation boundary/u);
  });
});
