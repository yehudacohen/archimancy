// typecast-file-boundary: Provider option records are validated by provider kind before deployment bindings are materialized.
import { type ApplicationProviderNode, type ApplicationRuntimeAccessRequirement, canonicalApplicationContainerRegistryOrigin } from "@archimancy/core";
import {
  type ApplicationDeploymentEdge,
  type ApplicationDeploymentNode,
  type ApplicationExternalProviderDeploymentNode,
  type ApplicationKubernetesDirectDeploymentNode,
  applicationDeploymentOutputReference,
  type DeploymentJsonObject,
  type DeploymentJsonValue,
  digestApplicationDeploymentValue,
  localSeaweedFsImage,
  parseApplicationDeploymentOutputReference,
} from "@archimancy/deployment-contract";
import { celldProviderRuntimeAccess } from './celld-runtime-access.js';
import type { ApplicationCelldRuntimeManifest } from './celld-runtime-artifact.js';
import { applicationProviderGraphConfigurationKey } from './implementation-plan-graph.js';
import { materializeInstallationValue } from './installation-materialization.js';
import { postgresConnectionCapacity } from './postgres-capacity.js';
import type { ApplicationRuntimeAccessWorkloadPlacement } from './runtime-access-plan.js';
import type { ApplicationGeneratedSecretRetention } from "./generated-secret-retention.js";
import type {
  ApplicationDeploymentContribution,
  ApplicationDeploymentContributor,
  ApplicationDeploymentPlanningContext,
  ApplicationDeploymentRuntimeAccessTarget,
  ApplicationTypeKroFragmentDescriptor,
} from "./types.js";

export type ApplicationProviderExecution =
  | "root-composition"
  | "direct-provider"
  | "runtime-only"
  | "external-controller";

interface BuiltinProviderRegistration {
  readonly interface: string;
  readonly implementation: string;
  readonly execution: ApplicationProviderExecution;
}

const builtinProviderRegistrations: readonly BuiltinProviderRegistration[] = [
  { interface: "AI", implementation: "ai-deterministic", execution: "runtime-only" },
  { interface: "AI", implementation: "ai-disabled", execution: "runtime-only" },
  { interface: "AI", implementation: "envoy-ai-gateway", execution: "external-controller" },
  { interface: "AgentHarness", implementation: "agent-harness-deterministic", execution: "runtime-only" },
  { interface: "AgentHarness", implementation: "opencode-harness", execution: "runtime-only" },
  { interface: "CodeWorkspace", implementation: "local-code-workspace", execution: "runtime-only" },
  { interface: "SourceRepository", implementation: "local-source-repository", execution: "runtime-only" },
  { interface: "ProcessRunner", implementation: "local-process-runner", execution: "runtime-only" },
  { interface: "ApplicationHost", implementation: "kubernetes-application-host", execution: "root-composition" },
  { interface: "ApplicationHost", implementation: "managed-application-host", execution: "root-composition" },
  { interface: "ApplicationHost", implementation: "aws-application-host", execution: "external-controller" },
  { interface: "Authorization", implementation: "application-authorization", execution: "runtime-only" },
  { interface: "Certificate", implementation: "cert-manager", execution: "root-composition" },
  { interface: "Certificate", implementation: "acm-certificate", execution: "external-controller" },
  { interface: "Certificate", implementation: "custom", execution: "runtime-only" },
  { interface: "ContainerRegistry", implementation: "application-provider-selection", execution: "external-controller" },
  { interface: "ContainerRegistry", implementation: "harbor-container-registry", execution: "external-controller" },
  { interface: "HarborInstallation", implementation: "typekro-harbor-installation", execution: "direct-provider" },
  { interface: "HarborInstallation", implementation: "external-harbor-installation", execution: "external-controller" },
  { interface: "ContainerRegistry", implementation: "ecr", execution: "external-controller" },
  { interface: "ContainerRegistry", implementation: "oci-container-registry", execution: "external-controller" },
  { interface: "ContainerRegistry", implementation: "orbstack-container-registry", execution: "external-controller" },
  { interface: "CounterStore", implementation: "kubernetes-resource-counter", execution: "runtime-only" },
  { interface: "CredentialStore", implementation: "kubernetes-secret-credentials", execution: "runtime-only" },
  { interface: "DnsPublication", implementation: "custom", execution: "runtime-only" },
  { interface: "DnsPublication", implementation: "external-dns", execution: "root-composition" },
  { interface: "DnsPublication", implementation: "route53-dns-publication", execution: "external-controller" },
  { interface: "EventLog", implementation: "nats-jetstream", execution: "direct-provider" },
  { interface: "EventLog", implementation: "kinesis", execution: "external-controller" },
  { interface: "EventLog", implementation: "rivet-event-log", execution: "runtime-only" },
  { interface: "EventSource", implementation: "kubernetes-watch", execution: "runtime-only" },
  { interface: "HttpExposure", implementation: "ingress", execution: "root-composition" },
  { interface: "HttpExposure", implementation: "node-port", execution: "root-composition" },
  { interface: "HttpExposure", implementation: "gateway", execution: "root-composition" },
  { interface: "HttpExposure", implementation: "aws-http-exposure", execution: "external-controller" },
  { interface: "IndexStore", implementation: "valkey", execution: "root-composition" },
  { interface: "ManagedModelStore", implementation: "postgres-managed-model-store", execution: "runtime-only" },
  { interface: "ManagedModelStore", implementation: "kubernetes-managed-model-store", execution: "runtime-only" },
  { interface: "OperatorRuntime", implementation: "distributed-operator-runtime", execution: "runtime-only" },
  { interface: "OperatorRuntime", implementation: "kubernetes-operator-runtime", execution: "runtime-only" },
  { interface: "TransactionalDatabase", implementation: "postgres", execution: "root-composition" },
  { interface: "TransactionalDatabase", implementation: "aurora-postgresql", execution: "external-controller" },
  { interface: "ObjectStorage", implementation: "kubernetes-configmap-objects", execution: "runtime-only" },
  { interface: "ObjectStorage", implementation: "s3", execution: "root-composition" },
  { interface: "NotificationDelivery", implementation: "local-inspectable", execution: "runtime-only" },
  { interface: "NotificationDelivery", implementation: "smtp", execution: "runtime-only" },
  { interface: "WebSearch", implementation: "web-search-deterministic", execution: "runtime-only" },
  { interface: "WebSearch", implementation: "searxng", execution: "external-controller" },
  { interface: "SourceRetriever", implementation: "source-retriever-deterministic", execution: "runtime-only" },
  { interface: "SourceRetriever", implementation: "bounded-http-source-retriever", execution: "runtime-only" },
  { interface: "ResearchEvidence", implementation: "research-evidence-memory", execution: "runtime-only" },
  { interface: "ResearchEvidence", implementation: "research-evidence-postgres", execution: "runtime-only" },
  { interface: "PaymentProvider", implementation: "local-simulated", execution: "runtime-only" },
  { interface: "PaymentProvider", implementation: "stripe", execution: "runtime-only" },
  { interface: "AnalyticalDatabase", implementation: "clickhouse", execution: "root-composition" },
  { interface: "AnalyticalDatabase", implementation: "postgres-analytics", execution: "runtime-only" },
  { interface: "Queue", implementation: "kubernetes-configmap-queue", execution: "runtime-only" },
  { interface: "IdentityProvider", implementation: "identity-provider", execution: "runtime-only" },
  { interface: "JobRuntime", implementation: "local-job-runtime", execution: "runtime-only" },
  { interface: "JobRuntime", implementation: "kubernetes-job-runtime", execution: "runtime-only" },
  { interface: "JobRuntime", implementation: "aws-job-runtime", execution: "runtime-only" },
  { interface: "OAuthAuthorizationServer", implementation: "oauth-authorization-server", execution: "runtime-only" },
  { interface: "Search", implementation: "opensearch", execution: "external-controller" },
  { interface: "Search", implementation: "postgres-search", execution: "runtime-only" },
  { interface: "Secret", implementation: "kubernetes-secret", execution: "runtime-only" },
  { interface: "StructuredGeneration", implementation: "application-provider-selection", execution: "runtime-only" },
  { interface: "StructuredGeneration", implementation: "structured-generation-deterministic", execution: "runtime-only" },
  { interface: "StructuredGeneration", implementation: "structured-generation-http", execution: "runtime-only" },
  { interface: "WorkflowEngine", implementation: "hatchet", execution: "direct-provider" },
  { interface: "WorkflowEngine", implementation: "rivet-workflows", execution: "runtime-only" },
  { interface: "WorkflowGateway", implementation: "local-workflow-gateway", execution: "runtime-only" },
  { interface: "WorkflowGateway", implementation: "kubernetes-workflow-gateway", execution: "runtime-only" },
  { interface: "Scheduler", implementation: "target-selected", execution: "runtime-only" },
  { interface: "Scheduler", implementation: "local-scheduler", execution: "runtime-only" },
  { interface: "Scheduler", implementation: "kubernetes-cronjob-scheduler", execution: "root-composition" },
  { interface: "Scheduler", implementation: "hatchet-scheduler", execution: "direct-provider" },
  { interface: "Scheduler", implementation: "rivet-scheduler", execution: "runtime-only" },
  { interface: "Scheduler", implementation: "eventbridge-scheduler", execution: "external-controller" },
  { interface: "Scheduler", implementation: "postgres-scheduler", execution: "runtime-only" },
  { interface: "ActorRuntime", implementation: "target-selected", execution: "runtime-only" },
  { interface: "CelldOperator", implementation: "external-celld-operator", execution: "direct-provider" },
  { interface: "ActorRuntime", implementation: "deterministic-local-actors", execution: "runtime-only" },
  { interface: "ActorRuntime", implementation: "celld-actors", execution: "direct-provider" },
  { interface: "ActorRuntime", implementation: "rivet-actors", execution: "external-controller" },
  { interface: "Observability", implementation: "disabled", execution: "runtime-only" },
  { interface: "Observability", implementation: "local-otel", execution: "direct-provider" },
  { interface: "Observability", implementation: "clickstack", execution: "direct-provider" },
  { interface: "Observability", implementation: "cloudwatch", execution: "external-controller" },
  { interface: "Observability", implementation: "otlp", execution: "runtime-only" },
  { interface: "LakehouseDataset", implementation: "duckdb-dataset", execution: "runtime-only" },
  { interface: "LakehouseDataset", implementation: "s3-dataset", execution: "external-controller" },
  { interface: "LakehouseDataset", implementation: "object-storage-dataset", execution: "runtime-only" },
  { interface: "LakehouseDataset", implementation: "iceberg-dataset", execution: "runtime-only" },
  { interface: "LakehouseDataset", implementation: "qualified-lakehouse-provider-required", execution: "runtime-only" },
  { interface: "LakehouseQuery", implementation: "duckdb-queries", execution: "runtime-only" },
  { interface: "LakehouseQuery", implementation: "athena-queries", execution: "external-controller" },
  { interface: "LakehouseQuery", implementation: "object-storage-queries", execution: "runtime-only" },
  { interface: "LakehouseQuery", implementation: "iceberg-queries", execution: "runtime-only" },
  { interface: "LakehouseQuery", implementation: "qualified-lakehouse-provider-required", execution: "runtime-only" },
];

/**
 * Pure built-in provider catalog. Entries contribute portable data only;
 * TypeKro resolution happens later at the pinned adapter boundary.
 */
export function builtinApplicationDeploymentContributors(): readonly ApplicationDeploymentContributor[] {
  return builtinProviderRegistrations.map((registration) => ({
    interface: registration.interface,
    implementation: registration.implementation,
    version: 1,
    contribute(
      provider: ApplicationProviderNode,
      context: ApplicationDeploymentPlanningContext,
    ): ApplicationDeploymentContribution {
      const concreteProvider = targetSelectedProvider(provider, context);
      assertWorkflowGatewayTarget(concreteProvider, context);
      const physicalProvider = physicalProviderAuthority(
        concreteProvider,
        context,
      );
      if (physicalProvider.id !== concreteProvider.id) {
        const physicalConcrete = targetSelectedProvider(physicalProvider, context);
        const physicalDirect = context.target === "kubernetes"
          ? providerDirectContribution(physicalConcrete, context)
          : { nodes: [], edges: [] };
        const runtimeAccessTargets = [
          ...applicationProviderRuntimeAccessTargets(physicalConcrete, context),
          ...(physicalDirect.runtimeAccessTargets ?? []),
        ].map((target) => ({ ...target, capabilityId: concreteProvider.id }));
        return {
          nodes: [],
          edges: [],
          compositionFragments: [],
          ...(runtimeAccessTargets.length > 0 ? { runtimeAccessTargets } : {}),
        };
      }
      const providerDirect = context.target === "kubernetes"
        ? providerDirectContribution(concreteProvider, context)
        : { nodes: [], edges: [] };
      const runtimeAccessTargets = [
        ...applicationProviderRuntimeAccessTargets(concreteProvider, context),
        ...(providerDirect.runtimeAccessTargets ?? []),
      ];
      const nodes = [
        ...(registration.interface === "ContainerRegistry"
          ? managedHarborNodes(concreteProvider, context)
          : []),
        ...providerDirect.nodes,
      ];
      return {
        nodes,
        edges: providerDirect.edges,
        ...(runtimeAccessTargets.length > 0 ? { runtimeAccessTargets } : {}),
        ...(providerDirect.runtimeAccessRequirements?.length
          ? { runtimeAccessRequirements: providerDirect.runtimeAccessRequirements }
          : {}),
        ...(providerDirect.runtimeAccessWorkloads?.length
          ? { runtimeAccessWorkloads: providerDirect.runtimeAccessWorkloads }
          : {}),
        compositionFragments: [
          providerFragment(
            concreteProvider,
            context,
            applicationProviderExecutionForContext(concreteProvider, context),
          ),
        ],
      };
    },
  }));
}

function assertWorkflowGatewayTarget(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): void {
  if (provider.interface !== 'WorkflowGateway') return;
  const local = provider.implementation === 'local-workflow-gateway';
  const kubernetes = provider.implementation === 'kubernetes-workflow-gateway';
  if ((local && (context.target === 'local' || context.target === 'aws-local'))
    || (kubernetes && context.target === 'kubernetes')) return;
  throw new Error(
    `WorkflowGateway ${provider.id} implementation ${provider.implementation} cannot run on ${context.target}; select a concrete gateway for that execution target.`,
  );
}

function targetSelectedProvider(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): ApplicationProviderNode {
  if (provider.implementation !== "target-selected") return provider;
  if (provider.interface === "Scheduler") {
    return {
      ...provider,
      implementation:
        context.target === "local"
          ? "local-scheduler"
          : context.target === "aws" || context.target === "aws-local"
            ? "eventbridge-scheduler"
            : "kubernetes-cronjob-scheduler",
    };
  }
  if (provider.interface === "ActorRuntime") {
    const implementation =
      context.target === "local" || context.target === "aws-local"
        ? "deterministic-local-actors"
        : "celld-actors";
    const actorRuntime = context.target === "kubernetes"
      ? inferredKubernetesCelldConfiguration(context)
      : { kind: implementation };
    return {
      ...provider,
      implementation,
      config: {
        ...(provider.config ?? {}),
        actorRuntime,
      },
    };
  }
  if (provider.interface === "EventLog") {
    const implementation = context.target === "aws" || context.target === "aws-local"
      ? "kinesis"
      : "nats-jetstream";
    return {
      ...provider,
      implementation,
      config: {
        ...(provider.config ?? {}),
        ...(implementation === "nats-jetstream"
          ? {
              kind: implementation,
              name: `${safeProviderNodeId(context.graph.metadata.name)}-events`,
              namespace: applicationNamespace(context),
              provision: true,
              stream: "ARCHIMANCY_EVENTS",
              subjectPrefix: "archimancy",
              replicas: 1,
              storageSize: "8Gi",
            }
          : { kind: implementation }),
      },
    };
  }
  throw new Error(
    `Application provider ${provider.id} uses target-selected without a maintained ${context.target} mapping.`,
  );
}

/**
 * The default actor runtime is a semantic choice, not an instruction for an
 * application author to wire Celld's implementation details. On Kubernetes,
 * reuse the application's selected S3-compatible ObjectStorage authority as
 * the actor state store. This keeps one lifecycle owner and preserves the
 * provider-neutral `application.actor(...)` source surface.
 */
function inferredKubernetesCelldConfiguration(
  context: ApplicationDeploymentPlanningContext,
): DeploymentJsonObject {
  const objectStorageProviders = context.graph.nodes.filter(
    (candidate): candidate is ApplicationProviderNode =>
      candidate.kind === "provider"
      && candidate.interface === "ObjectStorage",
  );
  const providersById = new Map(objectStorageProviders.map((candidate) => [candidate.id, candidate]));
  const candidatesByAuthority = new Map<string, ApplicationProviderNode>();
  for (const candidate of objectStorageProviders) {
    if (optionalObject(candidate.config?.qualification)) continue;
    const authorityId = canonicalProviderAuthorityId(candidate, providersById);
    // Resolve the canonical authority itself. The default alias intentionally
    // contains KRO-wide CEL projections for every profile; executable Celld
    // access must instead use the exact physical branch selected for this
    // concrete installation.
    if (!candidatesByAuthority.has(authorityId)) {
      candidatesByAuthority.set(
        authorityId,
        providersById.get(authorityId) ?? candidate,
      );
    }
  }
  const candidates = [...candidatesByAuthority.values()];
  if (candidates.length !== 1) {
    throw new Error(
      `Target-selected ActorRuntime on Kubernetes requires exactly one unqualified ObjectStorage provider; found ${candidates.length}. `
      + "Bind one S3-compatible application ObjectStorage capability or select ActorRuntime.celld(...) explicitly.",
    );
  }
  const storageProvider = resolveApplicationProviderForTarget(
    candidates[0]!,
    context,
  );
  const storage = nestedObject(storageProvider.config, "objectStorage")
    ?? storageProvider.config
    ?? {};
  if (storageProvider.implementation !== "s3" || storage.kind !== "s3") {
    throw new Error(
      `Target-selected ActorRuntime on Kubernetes requires S3-compatible ObjectStorage, but ${candidates[0]!.id} selected ${storageProvider.implementation}. `
      + "Select an S3 provider or bind ActorRuntime explicitly.",
    );
  }
  const credentials = optionalObject(storage.credentialsSecret);
  if (!credentials || !optionalString(credentials.name)) {
    throw new Error(
      `Target-selected ActorRuntime cannot derive reference-only credentials from ${candidates[0]!.id}; the selected S3 provider must expose credentialsSecret.`,
    );
  }
  return compactJson({
    kind: "celld-actors",
    stateStore: storage,
  });
}

function canonicalProviderAuthorityId(
  provider: ApplicationProviderNode,
  providersById: ReadonlyMap<string, ApplicationProviderNode>,
): string {
  let current = provider;
  const visited = new Set<string>();
  while (true) {
    if (visited.has(current.id)) {
      throw new Error(`Application provider alias cycle includes ${current.id}.`);
    }
    visited.add(current.id);
    const aliasOf = optionalString(current.config?.aliasOf);
    if (!aliasOf) return current.id;
    const target = providersById.get(aliasOf);
    if (!target) {
      throw new Error(`Application provider ${current.id} aliases missing provider ${aliasOf}.`);
    }
    if (target.interface !== provider.interface) {
      throw new Error(
        `Application provider ${current.id} cannot alias ${target.id}: provider interfaces differ (${provider.interface} vs ${target.interface}).`,
      );
    }
    current = target;
  }
}

/**
 * Resolves an explicitly shared physical provider while preserving the
 * qualified logical node as the capability/admission identity. Sharing is
 * never inferred from similar YAML: the authored alias must point at one
 * existing provider and both physical plans must remain byte-equivalent after
 * removing graph-only identity metadata.
 */
function physicalProviderAuthority(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): ApplicationProviderNode {
  const providers = context.graph.nodes.filter(
    (node): node is ApplicationProviderNode => node.kind === "provider",
  );
  const providersById = new Map(providers.map((node) => [node.id, node]));
  const authorityId = canonicalProviderAuthorityId(provider, providersById);
  if (authorityId === provider.id) return provider;
  const authority = providersById.get(authorityId);
  if (!authority) {
    throw new Error(
      `Application provider ${provider.id} aliases missing physical authority ${authorityId}.`,
    );
  }
  if (authority.implementation !== provider.implementation) {
    throw new Error(
      `Application provider ${provider.id} cannot share ${authority.id}: implementations differ (${provider.implementation} vs ${authority.implementation}).`,
    );
  }
  const expected = digestApplicationDeploymentValue(
    physicalProviderConfiguration(authority),
  );
  const actual = digestApplicationDeploymentValue(
    physicalProviderConfiguration(provider),
  );
  if (expected !== actual) {
    throw new Error(
      `Application provider ${provider.id} aliases ${authority.id}, but their physical provider plans differ (${actual} vs ${expected}). Reuse the returned provider binding instead of independently reconstructing its configuration.`,
    );
  }
  return authority;
}

function physicalProviderConfiguration(
  provider: ApplicationProviderNode,
): NonNullable<ApplicationProviderNode["config"]> {
  const {
    bindingKind: _bindingKind,
    qualification: _qualification,
    aliasOf: _aliasOf,
    callableRuntime: _callableRuntime,
    selectedPrivateRuntime: _selectedPrivateRuntime,
    ...configuration
  } = provider.config ?? {};
  const assemblyBinding = optionalObject(configuration.assemblyBinding);
  if (assemblyBinding?.apiVersion !== 'archimancy.assemblyBinding/v1alpha1') return configuration;
  // A selected assembly retains each logical binding and its authored profile
  // beside one concrete implementation. Neither is a second physical plan.
  const { bindingId: _bindingId, ...authority } = assemblyBinding;
  const { profile: _profile, ...selectedConfiguration } = configuration;
  return { ...selectedConfiguration, assemblyBinding: authority };
}

/**
 * Profile selections are a framework-owned deployment indirection rather than
 * a provider implementation. The selected branches remain encoded in the
 * source composition so TypeKro can lower their installation-schema
 * conditions. This keeps qualified/custom interfaces extensible without
 * requiring every provider adapter to register the same meta implementation.
 */
export function applicationProviderSelectionDeploymentContributor(
  providerInterface: string,
): ApplicationDeploymentContributor {
  return {
    interface: providerInterface,
    implementation: "application-provider-selection",
    version: 1,
    contribute(
      provider: ApplicationProviderNode,
      context: ApplicationDeploymentPlanningContext,
    ): ApplicationDeploymentContribution {
      const selected = resolveApplicationProviderForTarget(provider, context);
      const physicalProvider = physicalProviderAuthority(selected, context);
      if (physicalProvider.id !== selected.id) {
        const physicalSelected = resolveApplicationProviderForTarget(
          physicalProvider,
          context,
        );
        const physicalDirect = context.target === "kubernetes"
          ? providerDirectContribution(physicalSelected, context)
          : { nodes: [], edges: [] };
        const runtimeAccessTargets = [
          ...applicationProviderRuntimeAccessTargets(physicalSelected, context),
          ...(physicalDirect.runtimeAccessTargets ?? []),
        ].map((target) => ({ ...target, capabilityId: selected.id }));
        return {
          nodes: [],
          edges: [],
          compositionFragments: [],
          ...(runtimeAccessTargets.length > 0 ? { runtimeAccessTargets } : {}),
        };
      }
      const providerDirect = context.target === "kubernetes"
        ? providerDirectContribution(selected, context)
        : { nodes: [], edges: [] };
      const runtimeAccessTargets = [
        ...applicationProviderRuntimeAccessTargets(selected, context),
        ...(providerDirect.runtimeAccessTargets ?? []),
      ];
      return {
        nodes: [
          ...(selected.interface === "ContainerRegistry"
            ? managedHarborNodes(selected, context)
            : []),
          ...providerDirect.nodes,
        ],
        edges: providerDirect.edges,
        ...(runtimeAccessTargets.length > 0 ? { runtimeAccessTargets } : {}),
        ...(providerDirect.runtimeAccessRequirements?.length
          ? { runtimeAccessRequirements: providerDirect.runtimeAccessRequirements }
          : {}),
        ...(providerDirect.runtimeAccessWorkloads?.length
          ? { runtimeAccessWorkloads: providerDirect.runtimeAccessWorkloads }
          : {}),
        compositionFragments: [
          providerFragment(
            selected,
            context,
            applicationProviderExecutionForContext(selected, context),
          ),
        ],
      };
    },
  };
}

function selectedProfileProvider(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): ApplicationProviderNode {
  const assemblyBinding = optionalObject(provider.config?.assemblyBinding);
  if (assemblyBinding?.apiVersion === 'archimancy.assemblyBinding/v1alpha1') {
    const selectedProfile = requiredString(assemblyBinding.profile, `Application provider ${provider.id} assembly profile`);
    requiredString(assemblyBinding.bindingId, `Application provider ${provider.id} assembly binding`);
    requiredString(assemblyBinding.implementationId, `Application provider ${provider.id} assembly implementation`);
    if (selectedProfile !== context.profile) {
      throw new Error(
        `Application provider ${provider.id} selected assembly profile ${selectedProfile} differs from requested ${context.profile}.`,
      );
    }
    // The physical graph already carries the concrete plan configuration.
    // Its retained authoring profile is provenance, not deployment authority.
    if (provider.implementation === 'application-provider-selection') {
      throw new Error(`Application provider ${provider.id} assembly binding lacks a concrete implementation.`);
    }
    return provider;
  }
  const profile = optionalObject(provider.config?.profile);
  const branches = Array.isArray(profile?.branches) ? profile.branches : [];
  if (branches.length === 0) {
    // Some non-profile indirections (notably the registry bootstrap) retain a
    // concrete provider configuration while using the selection identity.
    return {
      ...provider,
      implementation:
        selectedProviderImplementationFromConfig(provider.config)
        ?? provider.implementation,
    };
  }
  const branch = branches.find((candidate) => {
    const value = optionalObject(candidate);
    return value?.variant === context.profile;
  });
  const selectedBranch = optionalObject(branch);
  if (!selectedBranch) {
    throw new Error(
      `Application provider ${provider.id} has no deployment branch for profile ${context.profile}.`,
    );
  }
  const implementation = requiredString(
    selectedBranch.implementation,
    `Application provider ${provider.id} profile ${context.profile} implementation`,
  ).split("/", 1)[0]!;
  const selectedConfig = selectedProviderConfiguration(provider.config, context);
  const aliasConfig = selectedProviderAliasConfiguration(
    provider,
    implementation,
    context,
  );
  const branchConfig = optionalObject(
    selectedBranch.config === undefined
      ? undefined
      : selectedProviderValue(
          selectedBranch.config as DeploymentJsonValue,
          context,
        ),
  );
  const mergedConfig = {
    ...(selectedConfig ?? {}),
    ...(aliasConfig ?? {}),
  };
  const branchConfigKey = applicationProviderGraphConfigurationKey(provider.interface);
  const config =
    selectedConfig || aliasConfig || branchConfig
      ? branchConfig && branchConfigKey
        ? {
            ...mergedConfig,
            [branchConfigKey]: mergeProviderBranchConfiguration(
              // A profile branch is the concrete provider-native authority.
              // The unqualified alias contains a CEL projection spanning all
              // profiles; inheriting it here would retain fields deliberately
              // absent from this branch (for example an endpoint on an OBC
              // whose endpoint is hydrated later). Only common configuration
              // authored on the selection node itself may be inherited.
              optionalObject(selectedConfig?.[branchConfigKey]) ?? {},
              branchConfig,
            ),
          }
        : {
            ...mergedConfig,
            ...(branchConfig ?? {}),
          }
      : undefined;
  return {
    ...provider,
    implementation,
    ...(config ? { config } : { config: {} }),
  };
}

/** Resolves framework-owned target/profile indirections before a target adapter lowers a provider. */
export function resolveApplicationProviderForTarget(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): ApplicationProviderNode {
  return resolveApplicationProviderForTargetInternal(provider, context, new Set());
}

function resolveApplicationProviderForTargetInternal(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
  seen: ReadonlySet<string>,
): ApplicationProviderNode {
  if (seen.has(provider.id)) throw new Error(`Application provider alias cycle includes ${provider.id}.`);
  const aliasOf = optionalString(provider.config?.aliasOf);
  if (aliasOf) {
    const target = context.graph.nodes.find((node): node is ApplicationProviderNode => node.kind === 'provider' && node.id === aliasOf);
    if (!target) throw new Error(`Application provider ${provider.id} aliases missing provider ${aliasOf}.`);
    const resolved = resolveApplicationProviderForTargetInternal(target, context, new Set(seen).add(provider.id));
    return {
      ...resolved,
      id: provider.id,
      name: provider.name,
      config: { ...(resolved.config ?? {}), aliasOf },
    };
  }
  const profiled = provider.implementation === 'application-provider-selection'
    || providerHasProfileBranches(provider)
    ? selectedProfileProvider(provider, context)
    : provider;
  const targeted = profiled.implementation === 'application-target-provider-selection'
    ? selectedTargetProvider(profiled, context)
    : profiled;
  const selected = targetSelectedProvider(targeted, context);
  const config = selectedProviderConfiguration(selected.config, context);
  return {
    ...selected,
    ...(config ? { config } : { config: {} }),
  };
}

function providerHasProfileBranches(provider: ApplicationProviderNode): boolean {
  const profile = optionalObject(provider.config?.profile);
  return Array.isArray(profile?.branches) && profile.branches.length > 0;
}

function selectedTargetProvider(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): ApplicationProviderNode {
  const configurationKey = applicationProviderGraphConfigurationKey(provider.interface);
  const nestedConfiguration = configurationKey
    ? optionalObject(provider.config?.[configurationKey])
    : undefined;
  const nestedTargetSelection = nestedConfiguration?.kind === 'application-target-provider-selection'
    ? nestedConfiguration
    : undefined;
  const targetSelection = optionalObject(provider.config?.targetSelection)
    ?? nestedTargetSelection
    ?? (provider.config?.kind === 'application-target-provider-selection'
      ? provider.config
      : undefined);
  const targets = optionalObject(targetSelection?.targets);
  const selected = optionalObject(
    targets?.[context.target]
      ?? (context.target === 'aws-local' ? targets?.aws : undefined),
  );
  if (!selected) {
    throw new Error(
      `Application provider ${provider.id} has no deployment implementation for target ${context.target}. Add .${context.target === 'aws-local' ? 'awsLocal(...) or .aws(...)' : `${context.target}(...)`}.`,
    );
  }
  const implementation = requiredString(
    selected.implementation ?? selected.kind,
    `Application provider ${provider.id} target ${context.target} implementation`,
  );
  const configuration = optionalObject(selected.configuration) ?? selected;
  const key = applicationProviderGraphConfigurationKey(provider.interface);
  const { targetSelection: _targetSelection, ...baseConfig } = provider.config ?? {};
  const normalizedBaseConfig = nestedTargetSelection && configurationKey
    ? Object.fromEntries(Object.entries(baseConfig).filter(([candidate]) => candidate !== configurationKey))
    : baseConfig;
  return {
    ...provider,
    implementation,
    config: {
      ...normalizedBaseConfig,
      provider: implementation,
      ...(key ? { [key]: configuration } : configuration),
    },
  };
}

function mergeProviderBranchConfiguration(
  base: DeploymentJsonObject,
  branch: DeploymentJsonObject,
): DeploymentJsonObject {
  const merged: Record<string, DeploymentJsonValue> = { ...base };
  for (const [key, value] of Object.entries(branch)) {
    const previous = merged[key];
    const previousObject = optionalObject(previous);
    const valueObject = optionalObject(value);
    if (previousObject && valueObject) {
      merged[key] = mergeProviderBranchConfiguration(
        previousObject,
        valueObject,
      );
      continue;
    }
    if (Array.isArray(previous) && Array.isArray(value)) {
      merged[key] = Array.from(
        { length: Math.max(previous.length, value.length) },
        (_, index) => {
          const previousValue = previous[index];
          const branchValue = value[index];
          if (branchValue === undefined) return previousValue ?? null;
          const previousEntry = optionalObject(previousValue);
          const branchEntry = optionalObject(branchValue);
          return previousEntry && branchEntry
            ? mergeProviderBranchConfiguration(previousEntry, branchEntry)
            : branchValue;
        },
      );
      continue;
    }
    merged[key] = value;
  }
  return merged;
}

/**
 * Profile metadata stores the provider implementation itself, while ordinary
 * ApplicationGraph provider nodes wrap several implementations under a
 * capability-specific key. Merge the selected concrete branch at that same
 * boundary so nested topology/lifecycle configuration replaces CEL-merged
 * aliases rather than being stranded at the root of `config`.
 */
/**
 * A qualified profile binding can also be installed as an application's
 * unqualified default. That derived alias carries the complete provider-native
 * configuration (including nested provisioning/lifecycle fields), while the
 * profile contract intentionally contains only non-sensitive descriptive
 * fields. Reuse the alias configuration for deployment planning without
 * compiling the alias as a second provider.
 */
function selectedProviderAliasConfiguration(
  provider: ApplicationProviderNode,
  implementation: string,
  context: ApplicationDeploymentPlanningContext,
): ApplicationProviderNode["config"] {
  const candidates = context.graph.nodes.filter(
    (candidate): candidate is ApplicationProviderNode =>
      candidate.kind === "provider"
      && candidate.id !== provider.id
      && candidate.interface === provider.interface
      && candidate.implementation === implementation
      && !optionalObject(candidate.config?.qualification),
  );
  if (candidates.length > 1) {
    throw new Error(
      `Application provider ${provider.id} has multiple unqualified ${provider.interface}/${implementation} aliases; deployment configuration is ambiguous.`,
    );
  }
  return candidates[0]
    ? selectedProviderConfiguration(
        physicalProviderConfiguration(candidates[0]),
        context,
      )
    : undefined;
}

function selectedProviderConfiguration(
  config: ApplicationProviderNode["config"],
  context: ApplicationDeploymentPlanningContext,
): ApplicationProviderNode["config"] {
  if (!config) return config;
  return Object.fromEntries(
    Object.entries(config)
      .map(([key, value]) => [
        key,
        selectedProviderValue(value, context),
      ] as const)
      .filter((entry): entry is readonly [string, DeploymentJsonValue] =>
        entry[1] !== undefined),
  ) as ApplicationProviderNode["config"];
}

function selectedProviderValue(
  value: DeploymentJsonValue,
  context: ApplicationDeploymentPlanningContext,
): DeploymentJsonValue | undefined {
  if (typeof value === "string") {
    return materializeInstallationValue(value, context.installationSpec);
  }
  if (Array.isArray(value)) {
    return value
      .map((entry) => selectedProviderValue(entry, context))
      .filter((entry): entry is DeploymentJsonValue => entry !== undefined);
  }
  const object = optionalObject(value);
  if (!object) return value;
  if (object.kind === "application-provider-selection") {
    const cases = optionalObject(object.cases);
    // Callable provider-selection facades retain a single-key marker beside
    // the authoritative profile metadata. It is authoring identity, not a
    // second deployment selection, and therefore contributes no config.
    if (!cases && object.default === undefined && Object.keys(object).length === 1) {
      return undefined;
    }
    const selected = cases?.[context.profile] ?? object.default;
    if (selected === undefined) {
      throw new Error(
        `Application provider selection has no branch for profile ${context.profile}.`,
      );
    }
    return selectedProviderValue(selected, context);
  }
  return Object.fromEntries(
    Object.entries(object)
      .map(([key, entry]) => [
        key,
        selectedProviderValue(entry, context),
      ] as const)
      .filter((entry): entry is readonly [string, DeploymentJsonValue] =>
        entry[1] !== undefined),
  ) as DeploymentJsonObject;
}

function selectedProviderImplementationFromConfig(
  config: ApplicationProviderNode["config"],
): string | undefined {
  if (!config) return undefined;
  for (const key of [
    "containerRegistry",
    "search",
    "transactionalDatabase",
    "analyticalDatabase",
    "objectStorage",
    "identityInfrastructure",
    "ai",
  ]) {
    const value = optionalObject(config[key]);
    const kind = optionalString(value?.kind);
    if (kind && kind !== "application-provider-selection") return kind;
  }
  return undefined;
}

export function applicationProviderExecution(
  providerInterface: string,
  implementation: string,
): ApplicationProviderExecution {
  return builtinProviderRegistrations.find(
    (registration) =>
      registration.interface === providerInterface
      && registration.implementation === implementation,
  )?.execution ?? "root-composition";
}

/**
 * The application's unqualified WorkflowEngine when the requested profile and target select Hatchet. Profiles may
 * select different engines, so the selection is resolved for this context rather than read off the authored node.
 */
function sharedHatchetWorkflowEngine(
  context: ApplicationDeploymentPlanningContext,
): ApplicationProviderNode | undefined {
  return context.graph.nodes
    .filter((node): node is ApplicationProviderNode =>
      node.kind === "provider"
      && node.interface === "WorkflowEngine"
      && !node.config?.qualification)
    .map((node) => resolveApplicationProviderForTarget(node, context))
    .find((node) => node.implementation === "hatchet");
}

function applicationProviderExecutionForContext(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): ApplicationProviderExecution {
  if (
    provider.interface === "Scheduler"
    && provider.implementation === "hatchet-scheduler"
  ) {
    const scheduler = nestedObject(provider.config, "scheduler");
    const explicitWorkflowEngine = optionalObject(scheduler?.workflowEngine);
    if (!explicitWorkflowEngine && sharedHatchetWorkflowEngine(context)) {
      // This binding contributes runtime scheduling behavior but deliberately
      // reuses the WorkflowEngine provider's physical Hatchet installation.
      // Record that contextual ownership decision in the fragment so portable
      // plans do not invent a second infrastructure contributor.
      return "runtime-only";
    }
  }
  return applicationProviderExecution(provider.interface, provider.implementation);
}

interface ProviderDirectContribution {
  readonly nodes: readonly ApplicationDeploymentNode[];
  readonly edges: readonly ApplicationDeploymentEdge[];
  readonly runtimeAccessTargets?: readonly ApplicationDeploymentRuntimeAccessTarget[];
  readonly runtimeAccessRequirements?: readonly ApplicationRuntimeAccessRequirement[];
  readonly runtimeAccessWorkloads?: readonly ApplicationRuntimeAccessWorkloadPlacement[];
}

/**
 * Provider-owned non-private transports. The allowlist is deliberately
 * implementation-specific: adding another external provider requires an
 * adapter change and review instead of inheriting a config-shape heuristic.
 */
export function applicationProviderRuntimeAccessTargets(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): readonly ApplicationDeploymentRuntimeAccessTarget[] {
  if (
    (provider.interface === 'NotificationDelivery' && provider.implementation === 'local-inspectable')
    || (provider.interface === 'PaymentProvider' && provider.implementation === 'local-simulated')
    || (provider.interface === 'AI' && (provider.implementation === 'ai-deterministic' || provider.implementation === 'ai-disabled'))
    || (provider.interface === 'AgentHarness' && provider.implementation === 'agent-harness-deterministic')
    || (provider.interface === 'CodeWorkspace' && provider.implementation === 'local-code-workspace')
    || (provider.interface === 'SourceRepository' && provider.implementation === 'local-source-repository')
    || (provider.interface === 'ProcessRunner' && provider.implementation === 'local-process-runner')
    || (provider.interface === 'StructuredGeneration' && provider.implementation === 'structured-generation-deterministic')
  ) {
    return [{ capabilityId: provider.id, target: 'embedded' }];
  }
  if (
    provider.interface === 'AI'
    && provider.implementation === 'envoy-ai-gateway'
    && provider.config?.provision === false
  ) {
    const inference = optionalObject(optionalObject(context.installationSpec.providers)?.inference);
    return [externalHttpRuntimeAccessTarget({
      capabilityId: provider.id,
      endpoint: optionalString(inference?.endpoint),
      responsibility: 'external OpenAI-compatible inference endpoint',
    })];
  }
  if (
    provider.interface === 'StructuredGeneration'
    && provider.implementation === 'structured-generation-http'
  ) {
    const inference = optionalObject(optionalObject(context.installationSpec.providers)?.inference);
    const endpoint = optionalString(provider.config?.endpoint) ?? optionalString(inference?.endpoint);
    return [externalHttpRuntimeAccessTarget({
      capabilityId: provider.id,
      endpoint,
      responsibility: 'StructuredGeneration HTTP provider endpoint',
    })];
  }
  if (provider.interface === 'PaymentProvider' && provider.implementation === 'stripe') {
    return [externalHttpRuntimeAccessTarget({
      capabilityId: provider.id,
      endpoint: optionalString(provider.config?.endpoint) ?? 'https://api.stripe.com/v1',
      responsibility: 'Stripe payment API endpoint',
    })];
  }
  if (provider.interface === 'NotificationDelivery' && provider.implementation === 'smtp') {
    const notifications = optionalObject(optionalObject(context.installationSpec.providers)?.notifications);
    const host = optionalString(notifications?.host);
    const configuredPort = notifications?.port;
    const port = typeof configuredPort === 'number'
      && Number.isInteger(configuredPort)
      && configuredPort >= 1
      && configuredPort <= 65_535
      ? configuredPort
      : notifications?.secure === true ? 465 : 587;
    return [{
      capabilityId: provider.id,
      target: 'external',
      protocol: 'TCP',
      port,
      destination: host
        ? { kind: 'dnsName', hostname: host }
        : { kind: 'externalContract', responsibility: 'SMTP delivery endpoint from the selected runtime configuration' },
      fidelity: host ? 'port-only' : 'not-introspectable',
    }];
  }
  if (provider.interface === 'WebSearch' && provider.implementation === 'web-search-deterministic') {
    return [{ capabilityId: provider.id, target: 'embedded' }];
  }
  if (provider.interface === 'WebSearch' && provider.implementation === 'searxng') {
    const webSearch = nestedObject(provider.config, 'webSearch') ?? provider.config ?? {};
    const deployment = optionalObject(webSearch.deployment) ?? {};
    if (deployment.management === 'external') {
      return [externalHttpRuntimeAccessTarget({
        capabilityId: provider.id,
        endpoint: optionalString(deployment.endpoint),
        responsibility: 'external SearXNG web-search endpoint',
      })];
    }
  }
  if (
    provider.interface === 'SourceRetriever'
    && provider.implementation === 'source-retriever-deterministic'
  ) {
    return [{ capabilityId: provider.id, target: 'embedded' }];
  }
  if (
    provider.interface === 'SourceRetriever'
    && provider.implementation === 'bounded-http-source-retriever'
  ) {
    return [externalHttpRuntimeAccessTarget({
      capabilityId: provider.id,
      endpoint: undefined,
      responsibility: 'bounded source retrieval destinations admitted by the provider URL policy',
    })];
  }
  if (
    provider.interface === 'ResearchEvidence'
    && provider.implementation === 'research-evidence-memory'
  ) {
    return [{ capabilityId: provider.id, target: 'embedded' }];
  }
  if (provider.interface === 'ActorRuntime' && provider.implementation === 'rivet-actors') {
    const actorRuntime = nestedObject(provider.config, 'actorRuntime') ?? provider.config ?? {};
    const rawEndpoint = optionalString(actorRuntime.endpoint);
    if (!rawEndpoint) {
      return [ownedRivetKubernetesRuntimeAccessTarget(provider.id, applicationNamespace(context))];
    }
    const materializedEndpoint = optionalString(materializeInstallationValue(rawEndpoint, context.installationSpec));
    const endpoint = materializedEndpoint && /^https?:\/\//iu.test(materializedEndpoint)
      ? materializedEndpoint
      : undefined;
    return [externalHttpRuntimeAccessTarget({
      capabilityId: provider.id,
      endpoint,
      responsibility: 'Rivet actor runtime engine endpoint',
    })];
  }
  if (provider.interface === 'WorkflowEngine' && provider.implementation === 'rivet-workflows') {
    const actorRuntimeProvider = context.graph.nodes.find(
      (node) => node.kind === 'provider' && node.interface === 'ActorRuntime' && node.implementation === 'rivet-actors',
    );
    const actorRuntime = actorRuntimeProvider?.kind === 'provider'
      ? (nestedObject(actorRuntimeProvider.config, 'actorRuntime') ?? actorRuntimeProvider.config ?? {})
      : {};
    const rawEndpoint = optionalString(actorRuntime.endpoint);
    if (actorRuntimeProvider && !rawEndpoint) {
      return [ownedRivetKubernetesRuntimeAccessTarget(provider.id, applicationNamespace(context))];
    }
    const materializedEndpoint = rawEndpoint
      ? optionalString(materializeInstallationValue(rawEndpoint, context.installationSpec))
      : undefined;
    const endpoint = materializedEndpoint && /^https?:\/\//iu.test(materializedEndpoint)
      ? materializedEndpoint
      : undefined;
    return [externalHttpRuntimeAccessTarget({
      capabilityId: provider.id,
      endpoint,
      responsibility: 'Rivet workflow engine endpoint',
    })];
  }
  if (provider.interface === 'Scheduler' && provider.implementation === 'rivet-scheduler') {
    const actorRuntimeProvider = context.graph.nodes.find(
      (node) => node.kind === 'provider' && node.interface === 'ActorRuntime' && node.implementation === 'rivet-actors',
    );
    const actorRuntime = actorRuntimeProvider?.kind === 'provider'
      ? (nestedObject(actorRuntimeProvider.config, 'actorRuntime') ?? actorRuntimeProvider.config ?? {})
      : {};
    const rawEndpoint = optionalString(actorRuntime.endpoint);
    if (actorRuntimeProvider && !rawEndpoint) {
      return [ownedRivetKubernetesRuntimeAccessTarget(provider.id, applicationNamespace(context))];
    }
    const materializedEndpoint = rawEndpoint
      ? optionalString(materializeInstallationValue(rawEndpoint, context.installationSpec))
      : undefined;
    const endpoint = materializedEndpoint && /^https?:\/\//iu.test(materializedEndpoint)
      ? materializedEndpoint
      : undefined;
    return [externalHttpRuntimeAccessTarget({
      capabilityId: provider.id,
      endpoint,
      responsibility: 'Rivet scheduler engine endpoint',
    })];
  }
  if (provider.interface === 'Observability' && provider.implementation === 'otlp') {
    const observability = optionalObject(provider.config?.observability) ?? provider.config;
    return [externalHttpRuntimeAccessTarget({
      capabilityId: provider.id,
      endpoint: optionalString(observability?.endpoint),
      responsibility: 'external OTLP collector endpoint',
    })];
  }
  return [];
}

export function applicationDeploymentRuntimeAccessTargetRecord(
  target: ApplicationDeploymentRuntimeAccessTarget,
): Readonly<Record<string, unknown>> {
  return target.target === 'embedded'
    ? { networkMode: 'embedded' }
    : target.target === 'kubernetes'
    ? {
        networkKind: 'privatePeer',
        networkNamespace: target.namespace,
        networkServiceName: target.serviceName,
        networkPodSelector: target.podSelector,
        networkProtocol: target.protocol,
        networkPort: target.port,
      }
    : {
        networkKind: 'external',
        networkProtocol: target.protocol,
        ...(target.port === undefined ? {} : { networkPort: target.port }),
        networkExternalDestination: target.destination,
        networkExternalFidelity: target.fidelity,
      };
}

function externalHttpRuntimeAccessTarget(options: {
  readonly capabilityId: string;
  readonly endpoint: string | undefined;
  readonly responsibility: string;
}): ApplicationDeploymentRuntimeAccessTarget {
  if (!options.endpoint) {
    return {
      capabilityId: options.capabilityId,
      target: 'external',
      protocol: 'TCP',
      destination: { kind: 'externalContract', responsibility: options.responsibility },
      fidelity: 'not-introspectable',
    };
  }
  let endpoint: URL;
  try {
    endpoint = new URL(options.endpoint);
  } catch {
    throw new Error(`${options.responsibility} must be an absolute HTTP or HTTPS URL.`);
  }
  if (endpoint.protocol !== 'https:' && endpoint.protocol !== 'http:') {
    throw new Error(`${options.responsibility} must use HTTP or HTTPS.`);
  }
  const explicitPort = endpoint.port ? Number(endpoint.port) : undefined;
  const port = explicitPort ?? (endpoint.protocol === 'https:' ? 443 : 80);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    throw new Error(`${options.responsibility} contains an invalid port.`);
  }
  return {
    capabilityId: options.capabilityId,
    target: 'external',
    protocol: 'TCP',
    port,
    destination: { kind: 'dnsName', hostname: endpoint.hostname },
    fidelity: 'port-only',
  };
}

function providerDirectContribution(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): ProviderDirectContribution {
  if (provider.interface === 'CelldOperator' && provider.implementation === 'external-celld-operator') {
    const selected = nestedObject(provider.config, 'celldOperator');
    if (selected?.kind !== 'external-celld-operator') {
      throw new Error(`Celld operator ${provider.id} has no selected external installation.`);
    }
    const crd = requiredObject(selected.crd, `Celld operator ${provider.id} CRD`);
    const controller = requiredObject(selected.deployment, `Celld operator ${provider.id} Deployment`);
    return { nodes: [{
      id: `external.${provider.id}.celld-operator`,
      kind: 'externalProvider', contractVersion: 1,
      source: { semanticNodeId: provider.id },
      provider: { interface: 'CelldOperator', implementation: 'external-celld-operator-readiness', version: '1' },
      scope: { connectionDigest: context.connection.digest,
        namespace: requiredString(controller.namespace, 'External Celld operator namespace') },
      capabilities: { strategies: ['direct', 'kro'], alchemy: true },
      configurationDigest: digestApplicationDeploymentValue(selected),
      inputs: {},
      outputs: [{ name: 'ready', type: 'boolean', sensitivity: 'public', persistence: 'state' }],
      lifecycle: { ownership: 'external', deletion: 'none', adoption: 'externalOnly' },
      spec: { resourceType: 'celldOperatorReadiness', controller: 'archimancy-alchemy-external-controller/v1',
        configuration: { context: context.connection.cluster, crd, controller } },
    } satisfies ApplicationExternalProviderDeploymentNode], edges: [] };
  }
  if (provider.interface === 'HarborInstallation') {
    const installation = nestedObject(provider.config, 'harborInstallation');
    if (!installation) throw new Error(`Harbor installation ${provider.id} has no selected configuration.`);
    if (installation.kind === 'external-harbor-installation') {
      const reference = compactJson(installation);
      return {
        nodes: [{
          id: `external.${provider.id}.harbor-installation`,
          kind: 'externalReference', contractVersion: 1,
          source: { semanticNodeId: provider.id },
          provider: { interface: 'HarborInstallation', implementation: 'external-harbor-installation', version: '1' },
          scope: { connectionDigest: context.connection.digest },
          capabilities: { strategies: ['direct', 'kro'], alchemy: false },
          configurationDigest: digestApplicationDeploymentValue(reference),
          inputs: {}, outputs: [],
          lifecycle: { ownership: 'external', deletion: 'none', adoption: 'externalOnly' },
          spec: { referenceType: 'harbor-installation', reference },
        }], edges: [],
      };
    }
    if (installation.kind !== 'typekro-harbor-installation') {
      throw new Error(`Harbor installation ${provider.id} has an unsupported selected kind.`);
    }
    const spec = requiredObject(installation.spec, 'TypeKro Harbor installation spec');
    new URL(canonicalApplicationContainerRegistryOrigin(requiredString(
      requiredObject(spec.exposure, 'TypeKro Harbor exposure').externalUrl, 'TypeKro Harbor external URL')));
    const profile = requiredString(spec.profile, 'TypeKro Harbor installation profile');
    if (profile !== 'production' && profile !== 'local-development') {
      throw new Error(`Harbor installation ${provider.id} requires a supported TypeKro profile.`);
    }
    const installationNode = directNode({
      id: `direct.${provider.id}.harbor-installation`, provider, context,
      compositionId: profile === 'production' ? 'harbor-production-installation' : 'harbor-local-installation',
      infrastructureClass: 'registry',
      reason: 'Reconcile the selected TypeKro Harbor installation before its projects and robot credentials.',
      namespace: optionalString(spec.namespace) ?? 'harbor-system',
      configuration: compactJson(spec),
      ownership: 'shared', deletion: 'retain',
    });
    const credentials = optionalObject(installation.credentials);
    if (credentials && credentials.kind !== 'generated') {
      throw new Error(`Harbor installation ${provider.id} has unsupported credential ownership.`);
    }
    const secrets = credentials
      ? harborGeneratedCredentialNodes(provider, context, spec, installationNode.id)
      : [];
    const storage = harborObjectStorageDependency(provider, context, installation, spec, installationNode.id);
    return {
      nodes: [...secrets, ...storage.nodes, installationNode],
      edges: [...storage.edges, ...secrets.map(secret => ({
        from: secret.id, to: installationNode.id, relationship: 'requiresReady',
      } as const))],
    };
  }
  if (provider.interface === 'ContainerRegistry' && provider.implementation === 'harbor-container-registry') {
    const registry = nestedObject(provider.config, 'containerRegistry');
    if (!registry) throw new Error(`Harbor registry ${provider.id} has no selected configuration.`);
    const dependencies = provider.config?.assemblyDependencies;
    if (!Array.isArray(dependencies)) {
      if (registry.installation) throw new Error(`Harbor registry ${provider.id} has an installation but no selected dependency edge.`);
      return { nodes: [], edges: [] };
    }
    const installationEdge = dependencies.find(candidate => optionalObject(candidate)?.slot === 'installation');
    if (!installationEdge) return { nodes: [], edges: [] };
    const dependency = optionalObject(installationEdge);
    const implementationId = requiredString(dependency?.implementationId, `Harbor registry ${provider.id} installation identity`);
    const installations = context.graph.nodes.filter((node): node is ApplicationProviderNode =>
      node.kind === 'provider'
      && node.interface === 'HarborInstallation'
      && optionalObject(node.config?.assemblyBinding)?.implementationId === implementationId);
    if (installations.length !== 1) {
      throw new Error(`Harbor registry ${provider.id} requires one selected HarborInstallation provider for ${implementationId}; found ${installations.length}.`);
    }
    const installation = installations[0]!;
    const selectedInstallation = nestedObject(installation.config, 'harborInstallation');
    const registryInstallation = optionalObject(registry.installation);
    if (!selectedInstallation || !registryInstallation
      || digestApplicationDeploymentValue(compactJson(selectedInstallation))
        !== digestApplicationDeploymentValue(compactJson(registryInstallation))) {
      throw new Error(`Harbor registry ${provider.id} installation configuration differs from its exact selected dependency.`);
    }
    const expectedEndpoint = selectedInstallation.kind === 'typekro-harbor-installation'
      ? { kind: 'origin', origin: new URL(canonicalApplicationContainerRegistryOrigin(requiredString(
        requiredObject(requiredObject(selectedInstallation.spec, 'TypeKro Harbor installation spec').exposure,
          'TypeKro Harbor exposure').externalUrl, 'TypeKro Harbor external URL'))).origin }
      : selectedInstallation.kind === 'external-harbor-installation'
        ? requiredObject(selectedInstallation.endpoint, 'Selected Harbor endpoint')
        : undefined;
    const actualEndpoint = requiredObject(registry.endpoint, 'Harbor registry endpoint');
    const { pullHost: actualPullHost, ...publicationEndpoint } = actualEndpoint;
    const actualPublicationEndpoint = publicationEndpoint.kind === 'origin'
      ? { ...publicationEndpoint, origin: new URL(canonicalApplicationContainerRegistryOrigin(
        requiredString(publicationEndpoint.origin, 'Harbor registry origin'))).origin }
      : publicationEndpoint;
    const { pullHost: _selectedPullHost, ...selectedEndpoint } = expectedEndpoint ?? {};
    const selectedPublicationEndpoint = selectedEndpoint.kind === 'origin'
      ? { ...selectedEndpoint, origin: new URL(canonicalApplicationContainerRegistryOrigin(
        requiredString(selectedEndpoint.origin, 'Selected Harbor origin'))).origin }
      : selectedEndpoint;
    if ((actualPullHost !== undefined && (typeof actualPullHost !== 'string' || !actualPullHost.trim()))
      || !expectedEndpoint
      || digestApplicationDeploymentValue(compactJson(actualPublicationEndpoint))
        !== digestApplicationDeploymentValue(compactJson(selectedPublicationEndpoint))) {
      throw new Error(`Harbor registry ${provider.id} endpoint differs from its exact selected installation.`);
    }
    const management = requiredObject(registry.management, 'Harbor registry management');
    const selectedCredentials = selectedInstallation.kind === 'typekro-harbor-installation'
      ? (() => {
          const spec = requiredObject(selectedInstallation.spec, 'TypeKro Harbor installation spec');
          const secret = requiredObject(spec.adminPasswordSecret, 'TypeKro Harbor administrator Secret');
          return { apiVersion: 'v1', kind: 'Secret', namespace: optionalString(spec.namespace) ?? 'harbor-system',
            name: requiredString(secret.name, 'TypeKro Harbor administrator Secret name'),
            username: 'admin', passwordKey: optionalString(secret.key) ?? 'HARBOR_ADMIN_PASSWORD' };
        })()
      : requiredObject(selectedInstallation.adminCredentials, 'Selected Harbor administrator Secret');
    if (digestApplicationDeploymentValue(compactJson(requiredObject(management.adminCredentials, 'Harbor registry administrator Secret')))
      !== digestApplicationDeploymentValue(compactJson(selectedCredentials))) {
      throw new Error(`Harbor registry ${provider.id} administrator Secret differs from its exact selected installation.`);
    }
    const installationNodeId = installation.implementation === 'typekro-harbor-installation'
      ? `direct.${installation.id}.harbor-installation`
      : installation.implementation === 'external-harbor-installation'
        ? `external.${installation.id}.harbor-installation`
        : undefined;
    if (!installationNodeId) throw new Error(`Harbor registry ${provider.id} has an unsupported installation implementation.`);
    return { nodes: [], edges: [{
      from: installationNodeId,
      to: `external.${provider.id}.harbor-project`,
      relationship: 'requiresReady',
    }] };
  }
  if (provider.interface === "IndexStore" && provider.implementation === "valkey") {
    return valkeyDirectContribution(provider, context);
  }
  if (
    provider.interface === "EventLog"
    && provider.implementation === "nats-jetstream"
  ) {
    return eventLogDirectContribution(provider, context);
  }
  if (
    provider.interface === "TransactionalDatabase" &&
    provider.implementation === "postgres"
  ) {
    return postgresDirectContribution(provider, context);
  }
  if (provider.interface === "ObjectStorage" && provider.implementation === "s3") {
    return objectStorageDirectContribution(provider, context);
  }
  if (
    (provider.interface === "IdentityProvider" &&
      provider.implementation === "identity-provider") ||
    (provider.interface === "OAuthAuthorizationServer" &&
      provider.implementation === "oauth-authorization-server")
  ) {
    if (
      provider.interface === "OAuthAuthorizationServer" &&
      matchingIdentityInfrastructureOwner(provider, context)
    ) {
      return { nodes: [], edges: [] };
    }
    return identityDirectContribution(provider, context);
  }
  if (
    provider.interface === "WorkflowEngine" &&
    provider.implementation === "hatchet"
  ) {
    return workflowDirectContribution(provider, context);
  }
  if (
    provider.interface === "Scheduler"
    && provider.implementation === "hatchet-scheduler"
  ) {
    const scheduler = nestedObject(provider.config, "scheduler");
    if (scheduler?.kind !== "hatchet-scheduler") {
      throw new Error(
        `Scheduler provider ${provider.id} is classified as hatchet-scheduler but has no matching scheduler configuration.`,
      );
    }
    const explicitWorkflowEngine = optionalObject(scheduler.workflowEngine);
    const sharedWorkflowEngine = sharedHatchetWorkflowEngine(context);
    if (!explicitWorkflowEngine && sharedWorkflowEngine) {
      // The Scheduler consumes the already-owned shared Hatchet installation.
      // A second semantic owner would emit colliding chart resources and make
      // deletion of either provider destructive to the other.
      return { nodes: [], edges: [] };
    }
    const workflowConfig = compactJson({
      kind: "hatchet",
      ...(explicitWorkflowEngine ?? {}),
    });
    if (sharedWorkflowEngine) {
      const sharedNamespace = optionalString(sharedWorkflowEngine.config?.namespace)
        ?? applicationNamespace(context);
      const schedulerNamespace = optionalString(workflowConfig.namespace)
        ?? applicationNamespace(context);
      if (sharedNamespace === schedulerNamespace) {
        throw new Error(
          `Scheduler provider ${provider.id} declares a private Hatchet engine in ${schedulerNamespace}, where shared WorkflowEngine ${sharedWorkflowEngine.id} already owns Hatchet's fixed service identities. Omit scheduler.workflowEngine to share it or choose a separate namespace.`,
        );
      }
    }
    const syntheticWorkflowProvider: ApplicationProviderNode = {
      ...provider,
      name: "WorkflowEngine",
      interface: "WorkflowEngine",
      implementation: "hatchet",
      config: workflowConfig,
    };
    return workflowDirectContribution(syntheticWorkflowProvider, context);
  }
  if (
    provider.interface === "Search" &&
    provider.implementation === "opensearch"
  ) {
    return openSearchDirectContribution(provider, context);
  }
  if (
    provider.interface === "AI"
    && provider.implementation === "envoy-ai-gateway"
  ) {
    return envoyAIGatewayDirectContribution(provider, context);
  }
  if (
    provider.interface === "AnalyticalDatabase"
    && provider.implementation === "clickhouse"
    && provider.config?.provision !== false
  ) {
    return {
      nodes: [sharedClickHouseOperatorNode(provider, context)],
      edges: [],
    };
  }
  if (
    provider.interface === "Observability"
    && provider.implementation === "clickstack"
  ) {
    return clickStackDirectContribution(provider, context);
  }
  if (
    provider.interface === 'WebSearch'
    && provider.implementation === 'searxng'
  ) {
    return searxngDirectContribution(provider, context);
  }
  if (
    provider.interface === "ActorRuntime"
    && provider.implementation === "celld-actors"
  ) {
    return celldActorRuntimeDirectContribution(provider, context);
  }
  if (
    provider.interface === "ActorRuntime"
    && provider.implementation === "rivet-actors"
  ) {
    return rivetActorRuntimeDirectContribution(provider, context);
  }
  return { nodes: [], edges: [] };
}

function ownedRivetKubernetesRuntimeAccessTarget(
  capabilityId: string,
  namespace: string,
): ApplicationDeploymentRuntimeAccessTarget {
  return {
    capabilityId,
    target: 'kubernetes',
    namespace,
    serviceName: 'rivet',
    podSelector: {
      'app.kubernetes.io/name': 'rivet',
      'app.kubernetes.io/part-of': 'rivet',
    },
    protocol: 'TCP',
    port: 6420,
  };
}

function rivetActorRuntimeDirectContribution(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): ProviderDirectContribution {
  const concreteProvider = resolveApplicationProviderForTarget(provider, context);
  const actorRuntime = nestedObject(concreteProvider.config, "actorRuntime") ?? concreteProvider.config ?? {};
  // An explicit endpoint joins an existing shared/platform Rivet control plane;
  // only an unpointed ActorRuntime.rivet() provisions an application-owned engine.
  if (optionalString(actorRuntime.endpoint)) {
    return { nodes: [], edges: [] };
  }
  const k8sNamespace = applicationNamespace(context);
  const actorRivetNamespace = optionalString(actorRuntime.namespace) ?? 'default';
  const poolsByNamespace = new Map<string, Set<string>>();
  const addPool = (rivetNamespace: string, pool: string) => {
    const existing = poolsByNamespace.get(rivetNamespace) ?? new Set<string>();
    existing.add(pool);
    poolsByNamespace.set(rivetNamespace, existing);
  };
  addPool(actorRivetNamespace, optionalString(actorRuntime.pool) ?? 'default');
  for (const node of context.graph.nodes) {
    if (node.kind !== 'provider') continue;
    if (node.interface === 'WorkflowEngine' && node.implementation === 'rivet-workflows') {
      const wf = nestedObject(node.config, 'workflowEngine') ?? node.config ?? {};
      addPool(optionalString(wf.namespace) ?? actorRivetNamespace, optionalString(wf.pool) ?? 'workflows');
    } else if (node.interface === 'Scheduler' && node.implementation === 'rivet-scheduler') {
      const sched = nestedObject(node.config, 'scheduler') ?? node.config ?? {};
      addPool(optionalString(sched.namespace) ?? actorRivetNamespace, optionalString(sched.pool) ?? 'schedules');
    } else if (node.interface === 'EventLog' && (node.implementation === 'rivet' || node.implementation === 'rivet-events')) {
      const events = nestedObject(node.config, 'eventLog') ?? node.config ?? {};
      addPool(optionalString(events.namespace) ?? actorRivetNamespace, optionalString(events.pool) ?? 'events');
    }
  }
  const namespacePools = [...poolsByNamespace.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([rivetNamespace, pools]) => ({
      namespace: rivetNamespace,
      pools: [...pools].sort(),
    }));
  const engineNodeId = `direct.${provider.id}.rivet-engine`;
  const tokenSecretNode = generatedSecretProviderNode({
    id: `external.${provider.id}.rivet-token`,
    provider,
    context,
    namespace: k8sNamespace,
    name: 'rivet-token',
    values: {
      token: { kind: 'random', bytes: 32, encoding: 'base64url' },
    },
    consumers: [engineNodeId, 'kubernetes.application'],
    runtimeKeys: ['token'],
    deletion: 'delete',
  });
  const engineNode = directNode({
    id: engineNodeId,
    provider,
    context,
    compositionId: 'archimancy-rivet-engine',
    infrastructureClass: 'controller',
    reason: 'Install an application-owned single-node Rivet engine through TypeKro.',
    namespace: k8sNamespace,
    configuration: compactJson({
      name: 'rivet',
      namespace: k8sNamespace,
      tokenSecretName: 'rivet-token',
      tokenSecretKey: 'token',
      diskSize: '2Gi',
      namespacePools,
    }),
    compatibility: { name: 'rivet', namespace: k8sNamespace, tokenSecretName: 'rivet-token' },
    ownership: 'application',
    deletion: 'delete',
  });
  return {
    nodes: [tokenSecretNode, engineNode],
    edges: [{
      from: tokenSecretNode.id,
      to: engineNode.id,
      relationship: 'requiresReady',
    }],
    runtimeAccessTargets: [ownedRivetKubernetesRuntimeAccessTarget(provider.id, k8sNamespace)],
  };
}

function searxngDirectContribution(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): ProviderDirectContribution {
  const webSearch = nestedObject(provider.config, 'webSearch') ?? provider.config ?? {};
  const deployment = optionalObject(webSearch.deployment) ?? {};
  if (deployment.management === 'external') return { nodes: [], edges: [] };
  if (deployment.management !== 'typekro') {
    throw new Error(
      `WebSearch provider ${provider.id} must declare SearXNG management as typekro or external.`,
    );
  }
  const name = requiredString(deployment.name, 'Managed SearXNG name');
  const namespace = requiredString(deployment.namespace, 'Managed SearXNG namespace');
  const secretKeyRef = requiredObject(deployment.secretKeyRef, 'Managed SearXNG secretKeyRef');
  const replicas = optionalInteger(deployment.replicas) ?? 1;
  if (replicas < 1 || replicas > 32) {
    throw new Error('Managed SearXNG replicas must be between 1 and 32.');
  }
  const redisUrl = optionalString(deployment.redisUrl);
  const server = { limiter: Boolean(redisUrl) };
  const search = { formats: ['html', 'json'] };
  const engineNames = typeof deployment.engineNames === 'string'
    ? materializeInstallationValue(deployment.engineNames, context.installationSpec)
    : deployment.engineNames;
  const engineSettings = managedSearxngEngineSettings(engineNames, server, search, redisUrl);
  const node = directNode({
    id: `direct.${provider.id}.searxng`,
    provider,
    context,
    compositionId: 'searxng-bootstrap',
    infrastructureClass: 'network',
    reason: 'Install the selected provider-neutral web-search implementation through TypeKro.',
    namespace,
    configuration: compactJson({
      name,
      namespace,
      secretKeyRef: {
        name: requiredString(secretKeyRef.name, 'SearXNG Secret name'),
        key: optionalString(secretKeyRef.key) ?? 'secret_key',
      },
      replicas,
      ...(optionalString(deployment.image) ? { image: optionalString(deployment.image) } : {}),
      ...(redisUrl ? { redisUrl } : {}),
      server,
      search,
      ...(engineSettings ? { settingsYaml: engineSettings } : {}),
    }),
    ownership: 'application',
    deletion: 'delete',
  });
  return {
    nodes: [node],
    edges: [],
    runtimeAccessTargets: [{
      capabilityId: provider.id,
      target: 'kubernetes',
      namespace,
      serviceName: name,
      podSelector: {
        'app.kubernetes.io/name': 'searxng',
        'app.kubernetes.io/instance': name,
      },
      protocol: 'TCP',
      port: 8080,
    }],
  };
}

/** TypeKro consumes settingsYaml on the managed provider's direct binding. */
function managedSearxngEngineSettings(
  value: DeploymentJsonValue | undefined,
  server: { readonly limiter: boolean },
  search: { readonly formats: readonly string[] },
  redisUrl: string | undefined,
): string | undefined {
  if (value === undefined) return undefined;
  // An interpolated URL would make settingsYaml a TypeKro expression.
  // The bootstrap only applies this override when it receives a concrete string.
  if (redisUrl && (redisUrl.includes('${') || parseApplicationDeploymentOutputReference(redisUrl))) {
    throw new Error('Managed SearXNG engineNames requires redisUrl to resolve to a literal URL.');
  }
  const names = requiredArray(value, 'Managed SearXNG engineNames');
  if (names.length < 1 || names.length > 128
    || Array.from(names).some((name) => typeof name !== 'string'
      || name !== name.trim()
      || !/^[A-Za-z0-9][A-Za-z0-9 ._+&()-]{0,79}$/u.test(name))
    || new Set(names).size !== names.length) {
    throw new Error('Managed SearXNG engineNames must contain 1 to 128 distinct literal engine names.');
  }
  // JSON is valid YAML. Quoting all scalars also preserves punctuation in URLs.
  // `keep_only` removes every other built-in engine but keeps each kept engine's default `disabled` flag,
  // so a selected engine the image ships disabled would serve nothing. Selection enables each one.
  return JSON.stringify({
    use_default_settings: { engines: { keep_only: names } },
    engines: names.map((name) => ({ name, disabled: false })),
    server,
    search,
    ...(redisUrl ? { redis: { url: redisUrl } } : {}),
  });
}

const sharedClickHouseOperatorNodeId = "direct.shared.clickhouse-operator";

/**
 * Single canonical shared Altinity ClickHouse operator node contributed by both
 * `Observability/clickstack` and `AnalyticalDatabase/clickhouse`. Sharing the
 * exact node ID and configuration prevents KRO singletons from overwriting
 * `app.kubernetes.io/managed-by: archimancy` when two apps share one cluster.
 */
function sharedClickHouseOperatorNode(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): ApplicationKubernetesDirectDeploymentNode {
  return directNode({
    id: sharedClickHouseOperatorNodeId,
    provider,
    context,
    compositionId: "clickhouse-operator-bootstrap",
    infrastructureClass: "controller",
    reason:
      "Install the cluster-scoped Altinity ClickHouse operator as retained shared infrastructure so multiple applications share one operator without ownership conflicts.",
    namespace: "clickhouse-system",
    configuration: {
      name: "clickhouse-operator",
      namespace: "clickhouse-system",
      shared: true,
      customValues: {
        configs: {
          files: {
            // The official chart otherwise watches only its own namespace.
            // Archimancy provisions ClickHouseInstallations in application
            // namespaces, so the shared operator must watch all namespaces.
            "config.yaml": {
              watch: { namespaces: { include: [".*"], exclude: [] } },
              clickhouse: {
                configuration: {
                  user: {
                    default: { networksIP: ["0.0.0.0/0", "::/0"] },
                  },
                },
              },
              label: {
                exclude: [
                  "applyset.kubernetes.io/part-of",
                  "kro.run/instance-group",
                  "kro.run/instance-id",
                  "kro.run/instance-kind",
                  "kro.run/instance-name",
                  "kro.run/instance-namespace",
                  "kro.run/instance-version",
                  "kro.run/kro-version",
                  "kro.run/node-id",
                  "kro.run/owned",
                  "typekro.io/factory",
                  "typekro.io/mode",
                  "typekro.io/rgd",
                ],
              },
              annotation: {
                exclude: [
                  "applyset.kubernetes.io/additional-namespaces",
                  "applyset.kubernetes.io/contains-group-kinds",
                  "applyset.kubernetes.io/tooling",
                ],
              },
            },
          },
        },
      },
    },
    ownership: "shared",
    deletion: "retain",
  });
}

function clickStackDirectContribution(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): ProviderDirectContribution {
  const config = nestedObject(provider.config, "observability") ?? {};
  const namespace = optionalString(config.namespace) ?? applicationNamespace(context);
  const ownsDedicatedNamespace = namespace !== applicationNamespace(context);
  // Altinity derives host, label, ConfigMap, and volume names from the
  // installation. Its longest observed suffix is
  // `chi-<installation>-deploy-confd-cluster-0-0`, so bound the provider stem
  // before adding `-clickhouse` and keep every controller-derived identity
  // within Kubernetes' 63-character DNS-label limit.
  const name = clickStackProviderName(context.graph.metadata.name);
  const namespaceNodeId = ownsDedicatedNamespace
    ? `direct.${provider.id}.namespace`
    : "direct.namespace.workload";
  const operatorNodeId = sharedClickHouseOperatorNodeId;
  const credentialsNodeId = `external.${provider.id}.clickstack-credentials`;
  const clusterNodeId = `direct.${provider.id}.clickhouse`;
  const stackNodeId = `direct.${provider.id}.clickstack`;
  const storageSize = optionalString(config.storageSize) ?? "10Gi";
  const storageClassName = optionalString(config.storageClassName);
  const configuredResources = nestedObject(config, "clickhouseResources");
  const configuredRequests = nestedObject(configuredResources, "requests");
  const configuredLimits = nestedObject(configuredResources, "limits");
  const podResources = {
    requests: {
      cpu: optionalString(configuredRequests?.cpu) ?? "250m",
      memory: optionalString(configuredRequests?.memory) ?? "512Mi",
    },
    limits: {
      cpu: optionalString(configuredLimits?.cpu) ?? "2",
      memory: optionalString(configuredLimits?.memory) ?? "2Gi",
    },
  };
  const credentialsName = clickStackCredentialsSecretName(context.graph.metadata.name);
  const clickhouseName = `${name}-clickhouse`;
  const clickhouseHost = `clickhouse-${clickhouseName}.${namespace}.svc.cluster.local`;
  const clickhouseUser = "otelcollector";
  const clickhousePasswordKey = "clickhouse-password";
  const apiKeyKey = "hyperdx-api-key";
  const helmValuesKey = "values.yaml";
  const namespaceNode = ownsDedicatedNamespace ? directNode({
    id: namespaceNodeId,
    provider,
    context,
    compositionId: "archimancy-namespace",
    infrastructureClass: "namespace",
    reason: "Own the observability Namespace once, before credentials and both ClickStack data-plane compositions.",
    namespace,
    configuration: { name: namespace },
    ownership: "application",
    deletion: "delete",
  }) : undefined;
  const operator = sharedClickHouseOperatorNode(provider, context);
  const credentials = generatedSecretProviderNode({
    id: credentialsNodeId,
    provider,
    context,
    namespace,
    name: credentialsName,
    values: {
      [clickhousePasswordKey]: {
        kind: "random",
        bytes: 48,
        encoding: "base64url",
      },
      [apiKeyKey]: {
        kind: "random",
        bytes: 48,
        encoding: "base64url",
      },
      [helmValuesKey]: {
        kind: "template",
        segments: [
          {
            kind: "literal",
            value: [
              "hyperdx:",
              "  secrets:",
              "    CLICKHOUSE_PASSWORD: \"",
            ].join("\n"),
          },
          { kind: "value", key: clickhousePasswordKey },
          {
            kind: "literal",
            value: "\"\n    CLICKHOUSE_APP_PASSWORD: \"",
          },
          { kind: "value", key: clickhousePasswordKey },
          {
            kind: "literal",
            value: "\"\n    HYPERDX_API_KEY: \"",
          },
          { kind: "value", key: apiKeyKey },
          {
            kind: "literal",
            value: [
              "\"",
              "  deployment:",
              "    defaultConnections: |-",
              `      [{"name":"Local ClickHouse","host":"http://${clickhouseHost}:8123","port":8123,"username":"${clickhouseUser}","password":"`,
            ].join("\n"),
          },
          { kind: "value", key: clickhousePasswordKey },
          { kind: "literal", value: "\"}]\n" },
        ],
      },
    },
    // The provider identity deliberately joins this generated Secret to every
    // semantic execution that consumes Observability. The deployment nodes
    // remain listed because they also consume the same authority during
    // infrastructure reconciliation.
    consumers: [provider.id, clusterNodeId, stackNodeId],
    runtimeKeys: [apiKeyKey],
    deletion: "delete",
  });
  const clusterBase = directNode({
    id: clusterNodeId,
    provider,
    context,
    compositionId: "archimancy-clickstack-clickhouse",
    infrastructureClass: "observability",
    reason: "Own the single-node ClickHouse authority used exclusively by the maintained ClickStack observability provider.",
    namespace,
    configuration: compactJson({
      name: clickhouseName,
      namespace,
      version: "25.7.6",
      storage: { size: storageSize, ...(storageClassName ? { storageClassName } : {}) },
      podResources,
      users: {
        [clickhouseUser]: {
          passwordSecretRef: {
            name: credentialsName,
            key: clickhousePasswordKey,
          },
        },
      },
    }),
    ownership: "application",
    deletion: "delete",
  });
  const cluster: ApplicationKubernetesDirectDeploymentNode = {
    ...clusterBase,
    outputs: [
      ...clusterBase.outputs,
      { name: "host", type: "string", sensitivity: "public", persistence: "state" },
    ],
  };
  const stackBase = directNode({
    id: stackNodeId,
    provider,
    context,
    compositionId: "archimancy-clickstack",
    infrastructureClass: "observability",
    reason: "Install ClickStack/HyperDX and its OTLP gateway through TypeKro against the provider-owned ClickHouse authority.",
    namespace,
    configuration: compactJson({
      build: {
        credentials: { source: "secretValues" },
        mongo: {
          mode: "internal",
          storage: { size: optionalString(config.metadataStorageSize) ?? "5Gi", ...(storageClassName ? { storageClassName } : {}) },
        },
      },
      instance: {
        name,
        namespace,
        clickhouse: {
          host: clickhouseHost,
          nativePort: 9000,
          httpPort: 8123,
          database: "default",
          username: clickhouseUser,
        },
        credentialsSecret: {
          name: credentialsName,
          valuesKey: helmValuesKey,
        },
      },
    }),
    ownership: "application",
    deletion: "delete",
  });
  const stack: ApplicationKubernetesDirectDeploymentNode = {
    ...stackBase,
    outputs: [
      ...stackBase.outputs,
      { name: "otlpHttpEndpoint", type: "string", sensitivity: "public", persistence: "state" },
      { name: "uiUrl", type: "string", sensitivity: "public", persistence: "state" },
    ],
  };
  return {
    nodes: [
      ...(namespaceNode ? [namespaceNode] : []),
      operator,
      credentials,
      cluster,
      stack,
    ],
    edges: [
      ...(namespaceNode ? [
        { from: namespaceNodeId, to: credentialsNodeId, relationship: "requiresReady" as const },
        { from: namespaceNodeId, to: clusterNodeId, relationship: "requiresReady" as const },
        { from: namespaceNodeId, to: stackNodeId, relationship: "requiresReady" as const },
      ] : []),
      { from: operatorNodeId, to: clusterNodeId, relationship: "requiresReady" },
      { from: credentialsNodeId, to: clusterNodeId, relationship: "requiresReady" },
      { from: credentialsNodeId, to: stackNodeId, relationship: "requiresReady" },
      { from: clusterNodeId, to: stackNodeId, relationship: "requiresReady" },
      { from: stackNodeId, to: "kubernetes.application", relationship: "requiresOutput", output: "otlpHttpEndpoint" },
    ],
  };
}

/**
 * Stable ClickStack installation identity shared by provider lowering and the
 * application workload compiler. Keeping this derivation public prevents a
 * second, almost-equivalent Secret naming algorithm from entering generated
 * runtime manifests.
 */
export function clickStackProviderName(application: string): string {
  return boundedProviderName(
    `${safeProviderNodeId(application)}-observability`,
    23,
  );
}

/** Exact Secret mounted by ClickStack itself and by telemetry producers. */
export function clickStackCredentialsSecretName(application: string): string {
  return `${clickStackProviderName(application)}-credentials`;
}

function celldActorRuntimeDirectContribution(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): ProviderDirectContribution {
  // Actor state-store access is executable runtime identity, not a KRO value
  // expression. Resolve the selected profile/target branch before deriving
  // URLs, Secrets, and NetworkPolicy authority.
  const concreteProvider = resolveApplicationProviderForTarget(provider, context);
  const config = nestedObject(concreteProvider.config, "actorRuntime") ?? {};
  assertSelectedCelldCluster(concreteProvider, config, context);
  assertSelectedCelldRegistry(concreteProvider, config, context);
  const externalOperator = selectedExternalCelldOperator(concreteProvider, config, context);
  const cluster = optionalObject(config.cluster);
  if (cluster && cluster.kind !== 'current-kubernetes-cluster') {
    throw new Error('ActorRuntime.celld({ cluster }) requires the selected deployment connection to resolve KubernetesCluster.external(...); external cluster routing is not yet available.');
  }
  const clusterNamespace = optionalString(cluster?.namespace);
  const explicitNamespace = optionalString(config.namespace);
  if (clusterNamespace && explicitNamespace && clusterNamespace !== explicitNamespace) {
    throw new Error('ActorRuntime.celld(...) namespace differs from its selected KubernetesCluster namespace.');
  }
  const namespace = explicitNamespace ?? clusterNamespace ?? applicationNamespace(context);
  const targetDefault = concreteProvider.config?.bindingKind === 'targetDefault'
    && concreteProvider.config?.provider === 'target-selected';
  const selectedStateStore = !targetDefault && context.implementationPlan
    ? selectedCelldStateStore(concreteProvider, context)
    : undefined;
  const inferredStateStore = targetDefault
    ? optionalObject(inferredKubernetesCelldConfiguration(context).stateStore)
    : !config.stateStore && !selectedStateStore
      ? selectedCelldStateStore(concreteProvider, context)
      : undefined;
  const stateStoreBinding = optionalObject(config.stateStore);
  const explicitStateStore = optionalObject(stateStoreBinding?.implementation) ?? stateStoreBinding;
  if (selectedStateStore && explicitStateStore
    && digestApplicationDeploymentValue(compactJson(explicitStateStore))
      !== digestApplicationDeploymentValue(compactJson(selectedStateStore))) {
    throw new Error(`ActorRuntime.celld(...) ${provider.id} stateStore differs from its exact selected dependency.`);
  }
  const selectedBinding = selectedStateStore ?? inferredStateStore ?? stateStoreBinding;
  const stateStore = optionalObject(selectedBinding?.implementation) ?? selectedBinding;
  if (!stateStore || stateStore.kind !== "s3") {
    throw new Error("ActorRuntime.celld(...) on Kubernetes requires an S3-compatible stateStore provider.");
  }
  const credentials = optionalObject(stateStore.credentialsSecret);
  if (!credentials || !optionalString(credentials.name)) {
    throw new Error("ActorRuntime.celld(...) on Kubernetes requires stateStore.credentialsSecret so the fleet never receives inline credentials.");
  }
  const accessKeyIdKey = optionalString(stateStore.accessKeyIdKey) ?? 'AWS_ACCESS_KEY_ID';
  const secretAccessKeyKey = optionalString(stateStore.secretAccessKeyKey) ?? 'AWS_SECRET_ACCESS_KEY';
  if (accessKeyIdKey !== 'AWS_ACCESS_KEY_ID' || secretAccessKeyKey !== 'AWS_SECRET_ACCESS_KEY') {
    throw new Error(
      'ActorRuntime.celld(...) requires the versioned archimancy.object-store.s3-credentials/v1 Secret contract with AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY keys.',
    );
  }
  const name = `${safeProviderNodeId(context.graph.metadata.name)}-actors`;
  const applicationService = kubernetesApplicationService(context);
  const publicRealtime = context.graph.nodes.some((node) =>
    node.kind === "actor"
    && node.publication?.boundary === "entrypoint-export"
    && node.definition.requirements.realtimeConnections
  );
  const exposureProvider = context.graph.nodes.find((node): node is ApplicationProviderNode =>
    node.kind === "provider" && node.interface === "HttpExposure"
  );
  const ingressControllerNamespace = optionalString(
    nestedObject(exposureProvider?.config, "httpExposure")?.controllerNamespace,
  );
  if (publicRealtime && !ingressControllerNamespace) {
    throw new Error(
      "Published realtime actors on Kubernetes require HttpExposure.ingress({ controllerNamespace }) so the actor NetworkPolicy can admit only the selected ingress controller.",
    );
  }
  if (publicRealtime && namespace !== applicationNamespace(context)) {
    throw new Error(
      "Published realtime actors must share the application namespace so the application Ingress can route to the Celld Service without a cross-namespace backend.",
    );
  }
  const nodeId = `direct.${provider.id}.celld`;
  const operatorNodeId = externalOperator
    ? `external.${externalOperator.providerNodeId}.celld-operator`
    : `direct.${provider.id}.celld-operator`;
  const authorizationId = `external.${provider.id}.celld-authorization`;
  const authorizationName = `${name}-authorization`;
  const authorization = generatedSecretProviderNode({
    id: authorizationId,
    provider,
    context,
    namespace,
    name: authorizationName,
    values: {
      'actor-authorization': { kind: "random", bytes: 48, encoding: "base64url" },
      'application-authorization': { kind: "random", bytes: 48, encoding: "base64url" },
      'connection-signing-key': { kind: "random", bytes: 48, encoding: "base64url" },
      'operator-authorization': { kind: "random", bytes: 48, encoding: "base64url" },
    },
    consumers: [nodeId, "kubernetes.application"],
    deletion: "delete",
  });
  const operator = externalOperator ? undefined : directNode({
    id: operatorNodeId,
    provider,
    context,
    compositionId: 'archimancy-celld-operator-bootstrap',
    infrastructureClass: 'controller',
    reason: 'Install the retained singleton CelldFleet CRD and Archimancy operator before any application-owned fleet instance.',
    namespace: 'archimancy-celld-system',
    configuration: {
      name: 'archimancy-celld-operator',
      image: applicationDeploymentOutputReference('artifact.operator.archimancy-celld-operator', 'immutableReference'),
      replicas: 2,
    },
    compatibility: { name: 'archimancy-celld-operator', namespace: 'archimancy-celld-system' },
    ownership: 'shared',
    deletion: 'retain',
  });
  const runtimeManifest = requiredCelldRuntimeArtifactManifest(context);
  const fleetObjectStore = compactJson({
    dialect: 's3',
    bucket: requiredString(stateStore.bucket, "Celld state-store bucket"),
    prefix: `archimancy/${safeProviderNodeId(context.graph.metadata.name)}/actors`,
    region: requiredString(stateStore.region, "Celld state-store region"),
    ...(optionalString(stateStore.endpoint) ? { endpoint: optionalString(stateStore.endpoint) } : {}),
    credentials: {
      type: 'secret',
      secretRef: {
        name: requiredString(credentials.name, "Celld state-store credentials Secret name"),
        contract: 'archimancy.object-store.s3-credentials/v1',
      },
    },
  });
  const fleetRuntimeSecretRef = { name: authorizationName, contract: 'archimancy.celld-runtime/v1' };
  const base = directNode({
    id: nodeId,
    provider,
    context,
    compositionId: "archimancy-celld-fleet-installation",
    infrastructureClass: "controller",
    reason: "Create one application-owned CelldFleet; its operator exclusively reconciles workloads, rollout, drain, restore, and status.",
    namespace,
    configuration: compactJson({
      name,
      namespace,
      fleet: {
        artifact: {
          image: applicationDeploymentOutputReference("artifact.celld-runtime", "immutableReference"),
          manifestDigest: runtimeManifest.manifestDigest,
          workerVersion: runtimeManifest.workerVersion,
          celldVersion: runtimeManifest.celldVersion,
        },
        replicas: optionalInteger(config.replicas) ?? 1,
        objectStore: fleetObjectStore,
        runtimeSecretRef: fleetRuntimeSecretRef,
        applicationEndpoint: applicationService.endpoint,
        ingressNamespaces: [...new Set([namespace, ingressControllerNamespace ?? namespace])].sort(),
        rollout: {
          strategy: 'Rolling',
          progressDeadlineSeconds: 900,
          drainDeadlineSeconds: 300,
          restoreDeadlineSeconds: 600,
        },
        deletion: { dataPolicy: 'Retain', drainTimeoutPolicy: 'Block' },
      },
    }),
    // Rollout settings and runtime artifacts change the desired resource, not
    // the retained actor state or credential authority being adopted.
    compatibility: { name, namespace, objectStore: fleetObjectStore, runtimeSecretRef: fleetRuntimeSecretRef },
    ownership: "application",
    deletion: "delete",
  });
  const fleet: ApplicationKubernetesDirectDeploymentNode = {
    ...base,
    outputs: [...base.outputs, { name: "endpoint", type: "string", sensitivity: "public", persistence: "state" }],
  };
  const stateStoreDependency = celldStateStoreDeploymentDependency(
    stateStore,
    context,
  );
  const endpointReference = applicationDeploymentOutputReference(
    nodeId,
    "endpoint",
  );
  const rootConsumesEndpoint = JSON.stringify(
    context.materializedComposition?.resources ?? [],
  ).includes(endpointReference);
  const stateStoreEndpoint = optionalString(stateStore.endpoint);
  const access = celldProviderRuntimeAccess({
    provider,
    context,
    deploymentNodeId: nodeId,
    artifactManifestDigest: runtimeManifest.manifestDigest,
    name,
    namespace,
    ...(stateStoreEndpoint
      ? { stateStoreEndpoint }
      : {}),
    stateStoreSecret: {
      namespace: optionalString(credentials.namespace) ?? namespace,
      name: requiredString(credentials.name, 'Celld state-store credentials Secret name'),
      keys: [
        accessKeyIdKey,
        secretAccessKeyKey,
      ],
    },
    authorizationSecret: {
      namespace,
      name: authorizationName,
      keys: ['actor-authorization', 'application-authorization', 'connection-signing-key', 'operator-authorization'],
    },
    applicationService,
  });
  return {
    nodes: [...(operator ? [operator] : []), authorization, fleet],
    edges: [
      ...(!externalOperator ? [{
        from: 'artifact.operator.archimancy-celld-operator',
        to: operatorNodeId,
        relationship: 'requiresOutput' as const,
        output: 'immutableReference',
      }] : []),
      ...(stateStoreDependency
        ? [{
            from: stateStoreDependency,
            to: nodeId,
            relationship: "requiresReady" as const,
          }]
        : []),
      { from: "artifact.celld-runtime", to: nodeId, relationship: "requiresOutput", output: "immutableReference" },
      { from: operatorNodeId, to: nodeId, relationship: 'requiresReady' },
      { from: authorizationId, to: nodeId, relationship: "requiresReady" },
      rootConsumesEndpoint
        ? { from: nodeId, to: "kubernetes.application", relationship: "requiresOutput", output: "endpoint" }
        : { from: nodeId, to: "kubernetes.application", relationship: "requiresReady" },
    ],
    runtimeAccessTargets: access.targets,
    runtimeAccessRequirements: access.requirements,
    runtimeAccessWorkloads: access.workloads,
  };
}

function assertSelectedCelldCluster(
  provider: ApplicationProviderNode,
  config: DeploymentJsonObject,
  context: ApplicationDeploymentPlanningContext,
): void {
  const cluster = optionalObject(config.cluster);
  if (!cluster) return;
  const dependencies = provider.config?.assemblyDependencies;
  const edge = Array.isArray(dependencies)
    ? dependencies.find(candidate => optionalObject(candidate)?.slot === 'cluster')
    : undefined;
  const implementationId = optionalString(optionalObject(edge)?.implementationId);
  if (!implementationId) {
    throw new Error(`ActorRuntime.celld(...) ${provider.id} has a cluster but no exact selected dependency edge.`);
  }
  if (!context.implementationPlan) {
    throw new Error(`ActorRuntime.celld(...) ${provider.id} has no exact selected KubernetesCluster implementation-plan edge.`);
  }
  const planned = selectedCelldPlanDependency(provider, context, 'cluster', 'KubernetesCluster@v1alpha1', implementationId);
  if (!planned || (planned.deferred
    ? !celldResolvedConfigurationMatchesPlan(cluster, planned.configuration)
    : digestApplicationDeploymentValue(compactJson(cluster))
      !== digestApplicationDeploymentValue(compactJson(planned.configuration)))) {
    throw new Error(`ActorRuntime.celld(...) ${provider.id} cluster differs from its exact selected dependency.`);
  }
}

function assertSelectedCelldRegistry(
  provider: ApplicationProviderNode,
  config: DeploymentJsonObject,
  context: ApplicationDeploymentPlanningContext,
): void {
  const authored = optionalObject(config.registry);
  if (!authored) return;
  const registry = optionalObject(authored.implementation) ?? authored;
  const dependencies = provider.config?.assemblyDependencies;
  const edges = Array.isArray(dependencies)
    ? dependencies.filter(candidate => optionalObject(candidate)?.slot === 'registry')
    : [];
  const implementationId = optionalString(optionalObject(edges[0])?.implementationId);
  if (edges.length !== 1 || !implementationId) {
    throw new Error(`ActorRuntime.celld(...) ${provider.id} has a registry but no exact selected dependency edge.`);
  }
  const planned = selectedCelldPlanDependency(provider, context, 'registry', 'ContainerRegistry@v1alpha1', implementationId);
  if (planned && (planned.deferred
    ? !celldResolvedConfigurationMatchesPlan(registry, planned.configuration)
    : digestApplicationDeploymentValue(compactJson(registry))
      !== digestApplicationDeploymentValue(compactJson(planned.configuration)))) {
    throw new Error(`ActorRuntime.celld(...) ${provider.id} registry differs from its exact selected implementation plan.`);
  }
  const selected = context.graph.nodes.filter((node): node is ApplicationProviderNode =>
    node.kind === 'provider' && node.interface === 'ContainerRegistry'
    && optionalObject(node.config?.assemblyBinding)?.implementationId === implementationId);
  if (selected.length !== 1) {
    throw new Error(`ActorRuntime.celld(...) ${provider.id} requires one selected ContainerRegistry provider for ${implementationId}; found ${selected.length}.`);
  }
  const selectedRegistry = optionalObject(selected[0]?.config?.containerRegistry);
  if (!selectedRegistry || digestApplicationDeploymentValue(compactJson(registry))
    !== digestApplicationDeploymentValue(compactJson(selectedRegistry))) {
    throw new Error(`ActorRuntime.celld(...) ${provider.id} registry differs from its exact selected dependency.`);
  }
}

function selectedExternalCelldOperator(
  provider: ApplicationProviderNode,
  config: DeploymentJsonObject,
  context: ApplicationDeploymentPlanningContext,
): { readonly providerNodeId: string; readonly crd: DeploymentJsonObject; readonly deployment: DeploymentJsonObject } | undefined {
  const authored = optionalObject(config.operator);
  if (!authored) return undefined;
  const operator = optionalObject(authored.implementation) ?? authored;
  if (operator.kind !== 'external-celld-operator') {
    throw new Error(`ActorRuntime.celld(...) ${provider.id} requires CelldOperator.external(...).`);
  }
  const dependencies = provider.config?.assemblyDependencies;
  const edges = Array.isArray(dependencies)
    ? dependencies.filter(candidate => optionalObject(candidate)?.slot === 'operator')
    : [];
  const implementationId = optionalString(optionalObject(edges[0])?.implementationId);
  if (edges.length !== 1 || !implementationId) {
    throw new Error(`ActorRuntime.celld(...) ${provider.id} has no exact selected CelldOperator dependency edge.`);
  }
  const planned = selectedCelldPlanDependency(provider, context, 'operator', 'CelldOperator@v1alpha1', implementationId);
  if (planned && digestApplicationDeploymentValue(compactJson(operator))
    !== digestApplicationDeploymentValue(compactJson(planned.configuration))) {
    throw new Error(`ActorRuntime.celld(...) ${provider.id} operator differs from its exact selected implementation plan.`);
  }
  const selected = context.graph.nodes.filter((node): node is ApplicationProviderNode =>
    node.kind === 'provider' && node.interface === 'CelldOperator'
    && optionalObject(node.config?.assemblyBinding)?.implementationId === implementationId);
  const selectedProvider = selected[0];
  if (selected.length !== 1 || !selectedProvider || digestApplicationDeploymentValue(compactJson(operator))
    !== digestApplicationDeploymentValue(compactJson(optionalObject(selectedProvider.config?.celldOperator) ?? {}))) {
    throw new Error(`ActorRuntime.celld(...) ${provider.id} operator differs from its exact selected dependency.`);
  }
  const cluster = optionalObject(operator.cluster);
  const actorCluster = optionalObject(config.cluster);
  if (!cluster || !actorCluster || digestApplicationDeploymentValue(compactJson(cluster))
    !== digestApplicationDeploymentValue(compactJson(actorCluster))) {
    throw new Error(`ActorRuntime.celld(...) ${provider.id} operator cluster differs from the selected actor cluster.`);
  }
  const crd = optionalObject(operator.crd);
  const deployment = optionalObject(operator.deployment);
  if (crd?.name !== 'celldfleets.celld.archimancy.io' || !optionalString(crd.uid)
    || !deployment || !optionalString(deployment.namespace) || !optionalString(deployment.name)
    || !optionalString(deployment.uid) || !optionalString(deployment.image)
    || !optionalString(deployment.serviceAccountName)
    || !optionalInteger(deployment.replicas)) {
    throw new Error(`ActorRuntime.celld(...) ${provider.id} external operator has incomplete physical identity.`);
  }
  return { providerNodeId: selectedProvider.id, crd, deployment };
}

function selectedCelldStateStore(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): DeploymentJsonObject {
  const dependencies = provider.config?.assemblyDependencies;
  const edges = Array.isArray(dependencies)
    ? dependencies.filter(candidate => optionalObject(candidate)?.slot === 'state-store')
    : [];
  const implementationId = optionalString(optionalObject(edges[0])?.implementationId);
  if (edges.length !== 1 || !implementationId) {
    throw new Error(`ActorRuntime.celld(...) ${provider.id} has no exact selected ObjectStorage dependency edge.`);
  }
  const planned = selectedCelldPlanDependency(provider, context, 'state-store', 'ObjectStorage@v1alpha1', implementationId);
  const selected = selectedCelldDependencyProviders(context, 'ObjectStorage@v1alpha1', implementationId);
  if (selected.length !== 1) {
    throw new Error(`ActorRuntime.celld(...) ${provider.id} requires one selected ObjectStorage provider for ${implementationId}; found ${selected.length}.`);
  }
  const storageProvider = resolveApplicationProviderForTarget(selected[0]!, context);
  const storage = nestedObject(storageProvider.config, 'objectStorage') ?? storageProvider.config ?? {};
  if (planned && (planned.deferred
    ? !celldResolvedConfigurationMatchesPlan(storage, planned.configuration)
    : digestApplicationDeploymentValue(compactJson(storage))
      !== digestApplicationDeploymentValue(compactJson(planned.configuration)))) {
    throw new Error(`ActorRuntime.celld(...) ${provider.id} stateStore differs from its exact selected implementation plan.`);
  }
  if (storageProvider.implementation !== 's3' || storage.kind !== 's3') {
    throw new Error(`ActorRuntime.celld(...) ${provider.id} requires an S3-compatible selected ObjectStorage provider.`);
  }
  return storage;
}

function selectedCelldDependencyProviders(
  context: ApplicationDeploymentPlanningContext,
  providerInterface: string,
  implementationId: string,
): readonly ApplicationProviderNode[] {
  const selected = context.graph.nodes.filter((node): node is ApplicationProviderNode =>
    node.kind === 'provider' && `${node.interface}@v1alpha1` === providerInterface
    && optionalObject(node.config?.assemblyBinding)?.implementationId === implementationId);
  const authorities = new Map<string, ApplicationProviderNode>();
  for (const node of selected) {
    // An authored sharing edge, not an equal implementation id, establishes
    // authority. Existing validation rejects cycles and unequal physical plans.
    const authority = physicalProviderAuthority(node, context);
    if (optionalObject(authority.config?.assemblyBinding)?.implementationId !== implementationId) {
      throw new Error(`Application provider ${node.id} aliases an authority outside selected implementation ${implementationId}.`);
    }
    authorities.set(authority.id, authority);
  }
  return [...authorities.values()];
}

function selectedCelldPlanDependency(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
  slot: string,
  providerInterface: string,
  implementationId: string,
): { readonly configuration: DeploymentJsonObject; readonly deferred: boolean } | undefined {
  const plan = context.implementationPlan;
  if (!plan) return undefined;
  const actorId = optionalString(optionalObject(provider.config?.assemblyBinding)?.implementationId);
  const planEdges = plan.dependencies.filter(edge => edge.consumer === actorId && edge.slot === slot);
  if (plan.application !== context.graph.metadata.name
    || plan.profile.id !== (context.assemblyProfile ?? context.profile)
    || !actorId
    || planEdges.length !== 1
    || planEdges[0]?.dependency !== implementationId) {
    throw new Error(`ActorRuntime.celld(...) ${provider.id} has no exact selected ${providerInterface} implementation-plan edge for ${slot}.`);
  }
  const matches = plan.implementations.filter(candidate => candidate.id === implementationId
    && candidate.identity.capability.interface === providerInterface);
  if (matches.length !== 1) {
    throw new Error(`ActorRuntime.celld(...) ${provider.id} requires one selected ${providerInterface} implementation for ${implementationId}; found ${matches.length}.`);
  }
  const configuration = optionalObject(matches[0]?.configuration);
  if (!configuration) {
    throw new Error(`ActorRuntime.celld(...) ${provider.id} selected ${providerInterface} implementation has no configuration.`);
  }
  const deferred = containsCelldConfigurationBinding(configuration);
  if (deferred) {
    const selected = selectedCelldDependencyProviders(context, providerInterface, implementationId);
    // KubernetesCluster is a private inline dependency, not a physical provider
    // node. Its materialization is carried by the exact selected consumer.
    if (providerInterface === 'KubernetesCluster@v1alpha1' && selected.length === 0) {
      const consumers = context.graph.nodes.filter((node): node is ApplicationProviderNode =>
        node.kind === 'provider' && node.interface === 'ActorRuntime'
        && optionalObject(node.config?.assemblyBinding)?.implementationId === actorId);
      const consumer = consumers[0];
      const plannedConsumers = plan.implementations.filter(candidate => candidate.id === actorId);
      const plannedConsumer = plannedConsumers[0];
      const plannedCluster = optionalObject(optionalObject(plannedConsumer?.configuration)?.cluster);
      const selectedCluster = optionalObject(optionalObject(consumer?.config?.actorRuntime)?.cluster);
      if (consumers.length !== 1 || plannedConsumers.length !== 1
        || !optionalString(plannedConsumer?.identity.configurationDigest)
        || optionalObject(consumer?.config?.assemblyBinding)?.configurationDigest !== plannedConsumer?.identity.configurationDigest
        || !plannedCluster || digestApplicationDeploymentValue(compactJson(plannedCluster))
          !== digestApplicationDeploymentValue(compactJson(configuration))
        || !selectedCluster || digestApplicationDeploymentValue(compactJson(selectedCluster))
          !== digestApplicationDeploymentValue(compactJson(optionalObject(optionalObject(provider.config?.actorRuntime)?.cluster) ?? {}))) {
        throw new Error(`ActorRuntime.celld(...) ${provider.id} selected ${providerInterface} configuration provenance differs from its implementation plan.`);
      }
    } else if (selected.length !== 1
      || optionalString(optionalObject(selected[0]?.config?.assemblyBinding)?.configurationDigest)
        !== matches[0]?.identity.configurationDigest) {
      throw new Error(`ActorRuntime.celld(...) ${provider.id} selected ${providerInterface} configuration provenance differs from its implementation plan.`);
    }
  }
  return { configuration, deferred };
}

function containsCelldConfigurationBinding(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsCelldConfigurationBinding);
  const object = optionalObject(value);
  if (!object) return false;
  if (object.apiVersion === 'archimancy.configurationBinding/v1alpha1') return true;
  return Object.values(object).some(containsCelldConfigurationBinding);
}

function celldResolvedConfigurationMatchesPlan(actual: unknown, planned: unknown): boolean {
  if (Array.isArray(planned)) {
    return Array.isArray(actual) && actual.length === planned.length
      && planned.every((entry, index) => celldResolvedConfigurationMatchesPlan(actual[index], entry));
  }
  const expected = optionalObject(planned);
  if (!expected) return Object.is(actual, planned);
  if (expected.apiVersion === 'archimancy.configurationBinding/v1alpha1'
    && expected.kind === 'config' && expected.source === 'environment') {
    if (actual === null) return expected.required === false;
    switch (expected.valueType) {
      case 'string': return typeof actual === 'string';
      case 'integer': return typeof actual === 'number' && Number.isSafeInteger(actual);
      case 'boolean': return typeof actual === 'boolean';
      case 'url': {
        if (typeof actual !== 'string') return false;
        try {
          const url = new URL(actual);
          const protocols = expected.urlProtocols;
          return !Array.isArray(protocols) || protocols.includes(url.protocol);
        } catch { return false; }
      }
      default: return false;
    }
  }
  const selected = optionalObject(actual);
  if (!selected) return false;
  const keys = Object.keys(expected);
  return keys.length === Object.keys(selected).length
    && keys.every(key => Object.hasOwn(selected, key)
      && celldResolvedConfigurationMatchesPlan(selected[key], expected[key]));
}

function requiredCelldRuntimeArtifactManifest(
  context: ApplicationDeploymentPlanningContext,
): ApplicationCelldRuntimeManifest & { readonly manifestDigest: string } {
  const artifact = context.artifacts?.find(({ id }) => id === 'artifact.celld-runtime');
  if (!artifact) {
    throw new Error('ActorRuntime.celld(...) requires the canonical artifact.celld-runtime compiler artifact.');
  }
  const candidate = optionalObject(artifact.sourceDescriptor.runtimeManifest);
  if (!candidate) {
    throw new Error('artifact.celld-runtime must carry its digest-bound runtimeManifest in sourceDescriptor.');
  }
  const manifest = {
    apiVersion: requiredString(candidate.apiVersion, 'Celld runtime-manifest apiVersion'),
    workerVersion: requiredString(candidate.workerVersion, 'Celld runtime-manifest workerVersion'),
    celldVersion: requiredString(candidate.celldVersion, 'Celld runtime-manifest celldVersion'),
    applicationGraphDigest: requiredString(
      candidate.applicationGraphDigest,
      'Celld runtime-manifest applicationGraphDigest',
    ),
    protocolRevision: requiredString(candidate.protocolRevision, 'Celld runtime-manifest protocolRevision'),
  };
  if (manifest.apiVersion !== 'archimancy.celld-runtime-artifact/v1') {
    throw new Error(`Unsupported Celld runtime-manifest apiVersion ${JSON.stringify(manifest.apiVersion)}.`);
  }
  const manifestDigest = requiredString(candidate.manifestDigest, 'Celld runtime-manifest manifestDigest');
  const expectedDigest = digestApplicationDeploymentValue(manifest);
  if (manifestDigest !== expectedDigest) {
    throw new Error(
      `artifact.celld-runtime manifest digest mismatch: expected ${expectedDigest}, received ${manifestDigest}.`,
    );
  }
  return {
    ...manifest,
    apiVersion: 'archimancy.celld-runtime-artifact/v1',
    manifestDigest,
  };
}

/**
 * Recover the lifecycle owner behind ActorRuntime.celld({ stateStore }).
 *
 * Application source may pass either a provider binding or its selected S3
 * implementation. Both intentionally serialize as provider-neutral data in
 * ApplicationGraph, so deployment lowering joins them by the exact storage
 * authority rather than exposing a TypeKro-specific dependency token to user
 * code. Externally owned S3 has no deployment node and therefore needs no
 * ordering edge.
 */
function celldStateStoreDeploymentDependency(
  stateStore: Readonly<Record<string, unknown>>,
  context: ApplicationDeploymentPlanningContext,
): string | undefined {
  const matches = context.graph.nodes.flatMap((candidate) => {
    if (candidate.kind !== "provider" || candidate.interface !== "ObjectStorage") {
      return [];
    }
    const resolved = resolveApplicationProviderForTarget(candidate, context);
    const storage = nestedObject(resolved.config, "objectStorage")
      ?? resolved.config
      ?? {};
    if (!sameCelldStateStore(storage, stateStore)) return [];
    const provisioning = optionalObject(storage.provisioning);
    if (
      storage.kind !== "s3"
      || storage.ownership !== "direct-provisioned"
      || provisioning?.enabled === false
    ) {
      return [];
    }
    if (provisioning?.kind === "local-s3") {
      const ownerId = canonicalProviderAuthorityId(
        candidate,
        new Map(context.graph.nodes.flatMap((node) => node.kind === "provider" ? [[node.id, node] as const] : [])),
      );
      return [`direct.${ownerId}.local-s3`];
    }
    const ownerId = canonicalProviderAuthorityId(
      candidate,
      new Map(context.graph.nodes.flatMap((node) => node.kind === "provider" ? [[node.id, node] as const] : [])),
    );
    return [`direct.${ownerId}.claim`];
  });
  const unique = [...new Set(matches)];
  if (unique.length > 1) {
    throw new Error(
      `ActorRuntime.celld(...) stateStore matches more than one application-owned ObjectStorage deployment: ${unique.join(", ")}. Bind one exact storage authority.`,
    );
  }
  return unique[0];
}

function sameCelldStateStore(
  candidate: Readonly<Record<string, unknown>>,
  required: Readonly<Record<string, unknown>>,
): boolean {
  if (candidate.kind !== "s3" || required.kind !== "s3") return false;
  const candidateCredentials = optionalObject(candidate.credentialsSecret);
  const requiredCredentials = optionalObject(required.credentialsSecret);
  return optionalString(candidate.bucket) === optionalString(required.bucket)
    && optionalString(candidate.region) === optionalString(required.region)
    && optionalString(candidate.endpoint) === optionalString(required.endpoint)
    && optionalString(candidateCredentials?.name)
      === optionalString(requiredCredentials?.name)
    && optionalString(candidateCredentials?.namespace)
      === optionalString(requiredCredentials?.namespace);
}

function kubernetesApplicationService(
  context: ApplicationDeploymentPlanningContext,
): {
  readonly endpoint: string;
  readonly namespace: string;
  readonly name: string;
  readonly port: number;
  readonly podSelector: Readonly<Record<string, string>>;
} {
  const services = (context.materializedComposition?.resources ?? [])
    .map((resource) => optionalObject(resource.template) ?? optionalObject(resource.externalRef))
    .filter((resource): resource is DeploymentJsonObject => resource !== undefined)
    .filter((resource) => {
      if (resource.apiVersion !== "v1" || resource.kind !== "Service") return false;
      const labels = optionalObject(optionalObject(resource.metadata)?.labels);
      return labels?.["app.kubernetes.io/component"] === "application-host"
        || labels?.["app.kubernetes.io/component"] === "typed-http";
    });
  // A managed ApplicationHost is the canonical callback authority because it
  // owns the complete generated gateway. A single typed HTTP service remains
  // a supported fallback for operator-only applications without a web host.
  const applicationHosts = services.filter((service) => {
    const labels = optionalObject(optionalObject(service.metadata)?.labels);
    return labels?.["app.kubernetes.io/component"] === "application-host";
  });
  const candidates = applicationHosts.length > 0
    ? applicationHosts
    : services.filter((service) => {
      const labels = optionalObject(optionalObject(service.metadata)?.labels);
      return labels?.["app.kubernetes.io/component"] === "typed-http";
    });
  if (candidates.length !== 1) {
    throw new Error(
      `ActorRuntime.celld(...) requires one canonical compiler-generated application callback Service; found ${candidates.length}. `
      + "Expose one ApplicationHost, or exactly one typed HTTP server for an operator-only application, before selecting the Kubernetes Celld runtime.",
    );
  }
  const service = candidates[0]!;
  const metadata = optionalObject(service.metadata);
  const serviceName = requiredString(metadata?.name, "Celld application Service name");
  const serviceNamespace = requiredString(
    metadata?.namespace ?? context.graph.metadata.namespace,
    "Celld application Service namespace",
  );
  const serviceSpec = optionalObject(service.spec);
  const ports = Array.isArray(serviceSpec?.ports) ? serviceSpec.ports : [];
  const httpPort = ports
    .map((port) => optionalObject(port))
    .find((port) => port?.name === "http") ?? optionalObject(ports[0]);
  const port = optionalInteger(httpPort?.port);
  if (!port) {
    throw new Error(
      `ActorRuntime.celld(...) could not derive an HTTP port from Service ${serviceNamespace}/${serviceName}.`,
    );
  }
  const podSelector = optionalObject(serviceSpec?.selector);
  if (
    !podSelector
    || Object.keys(podSelector).length === 0
    || Object.values(podSelector).some((value) => typeof value !== 'string' || !value)
  ) {
    throw new Error(
      `ActorRuntime.celld(...) requires Service ${serviceNamespace}/${serviceName} to expose one exact string-valued pod selector.`,
    );
  }
  return {
    endpoint: `http://${serviceName}.${serviceNamespace}.svc.cluster.local:${port}`,
    namespace: serviceNamespace,
    name: serviceName,
    port,
    podSelector: podSelector as Readonly<Record<string, string>>,
  };
}

function eventLogDirectContribution(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): ProviderDirectContribution {
  const value = provider.config;
  if (value?.provision === false) return { nodes: [], edges: [] };

  const namespace =
    optionalString(value?.namespace) ?? applicationNamespace(context);
  const name = optionalString(value?.name) ?? "archimancy-events";
  const replicas = optionalInteger(value?.replicas) ?? 1;
  const storageSize = optionalString(value?.storageSize) ?? "10Gi";
  const storageClassName = optionalString(value?.storageClassName);
  const pvcRetentionPolicy =
    value?.pvcRetentionPolicy === "delete" ? "delete" : "retain";
  const configuration = compactJson({
    name,
    namespace,
    namespaceOwnership: "external",
    replicas,
    storageSize,
    pvcRetentionPolicy,
    ...(storageClassName
      ? {
          values: {
            config: {
              jetstream: {
                fileStore: {
                  pvc: { storageClassName },
                },
              },
            },
          },
        }
      : {}),
  });

  const nackControllerNodeId = "direct.shared.nack-controller";
  const natsNodeId = `direct.${provider.id}.nats`;
  return {
    nodes: [
      directNode({
        id: nackControllerNodeId,
        provider,
        context,
        compositionId: "nack-controller-bootstrap",
        infrastructureClass: "controller",
        reason:
          "Install the cluster-wide NACK JetStream controller as retained shared infrastructure so multiple applications can share one NACK controller without ownership conflicts.",
        namespace: "typekro-nack-system",
        configuration: compactJson({
          name: "nack",
          namespace: "typekro-nack-system",
          namespaceOwnership: "owned",
        }),
        ownership: "shared",
        deletion: "retain",
      }),
      directNode({
        id: natsNodeId,
        provider,
        context,
        compositionId: "nats-bootstrap",
        infrastructureClass: "queue",
        reason:
          "Install NATS and NACK outside the application KRO ApplySet so Stream and Consumer finalizers drain before their controllers are removed.",
        namespace,
        configuration,
        ownership: "application",
        deletion: "delete",
      }),
    ],
    edges: [
      {
        from: nackControllerNodeId,
        to: natsNodeId,
        relationship: "installsApi",
      },
    ],
    runtimeAccessTargets: [{
      capabilityId: provider.id,
      target: "kubernetes",
      namespace,
      serviceName: name,
      podSelector: { "app.kubernetes.io/instance": name },
      protocol: "TCP",
      port: 4222,
    }],
  };
}

function envoyAIGatewayDirectContribution(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): ProviderDirectContribution {
  const value = nestedObject(provider.config, "ai");
  if (
    value?.kind !== "envoy-ai-gateway"
    || value.provision === false
  ) {
    return { nodes: [], edges: [] };
  }
  const application = context.graph.metadata.name;
  const namespace = optionalString(value.namespace) ?? applicationNamespace(context);
  const requestedName = optionalString(value.name) ?? `${application}-ai`;
  const name = boundedEnvoyAIGatewayName(requestedName, namespace);
  const versions = requiredObject(value.versions, "Envoy AI Gateway versions");
  const platform = optionalObject(value.platform) ?? {};
  const envoyGatewayNamespace =
    optionalString(platform.envoyGatewayNamespace) ?? "envoy-gateway-system";
  const aiGatewayNamespace =
    optionalString(platform.aiGatewayNamespace) ?? "envoy-ai-gateway-system";
  const gatewayClassName =
    optionalString(platform.gatewayClassName) ?? "envoy-ai-gateway";
  const seedReference = optionalObject(
    platform.mcpSessionEncryptionSeedSecret,
  );
  const seedName =
    optionalString(seedReference?.name)
    ?? "envoy-ai-gateway-mcp-seed";
  const seedKey = optionalString(seedReference?.key) ?? "seed";
  const seedNamespace =
    optionalString(seedReference?.namespace) ?? aiGatewayNamespace;
  if (seedNamespace !== aiGatewayNamespace) {
    throw new Error(
      "Envoy AI Gateway MCP session-encryption Secret must be in the AI Gateway controller namespace.",
    );
  }
  const providers = envoyAIProviders(value, namespace);
  const models = envoyAIModels(value);
  const requestPolicy = optionalObject(value.requestPolicy);
  const telemetry = optionalObject(value.telemetry);
  const rateLimit = optionalObject(value.rateLimit);
  const build = compactJson({
    providers,
    models,
    profile: "production",
    retry: optionalInteger(requestPolicy?.retries) === 0
      ? false
      : compactJson({
          retries: optionalInteger(requestPolicy?.retries) ?? providers.length,
          attemptsPerPriority: 1,
          ...(optionalInteger(requestPolicy?.timeoutMs)
            ? {
                perRetryTimeout:
                  `${optionalInteger(requestPolicy?.timeoutMs)}ms`,
              }
            : {}),
        }),
    ...(rateLimit
      ? {
          rateLimit: {
            redisUrl: requiredString(
              rateLimit.redisUrl,
              "Envoy AI Gateway rate-limit Redis URL",
            ),
            rules: requiredArray(
              rateLimit.rules,
              "Envoy AI Gateway rate-limit rules",
            ).map((candidate) => {
              const rule = requiredObject(
                candidate,
                "Envoy AI Gateway rate-limit rule",
              );
              return compactJson({
                ...(optionalString(rule.identityHeader)
                  ? { identityHeader: optionalString(rule.identityHeader) }
                  : {}),
                requests: requiredInteger(
                  rule.requests,
                  "Envoy AI Gateway rate-limit requests",
                ),
                unit: envoyRateLimitUnit(
                  requiredString(
                    rule.unit,
                    "Envoy AI Gateway rate-limit unit",
                  ),
                ),
                cost: optionalString(rule.cost) ?? "total-tokens",
              });
            }),
          },
        }
      : {}),
    telemetry: compactJson({
      environment: compactJson({
        ARCHIMANCY_AI_USAGE_METRICS:
          telemetry?.usage === false ? "disabled" : "enabled",
        ARCHIMANCY_AI_COST_METRICS:
          telemetry?.cost === false ? "disabled" : "enabled",
        ARCHIMANCY_AI_BODY_LOGGING:
          telemetry?.redactBodies === false ? "disabled" : "redacted",
      }),
    }),
    platform: {
      profile: "production",
      // Archimancy establishes these retained lifecycle boundaries before the
      // generated MCP seed and delegates the remaining platform graph to
      // TypeKro.
      namespaceOwnership: "external",
      envoyGatewayNamespace,
      aiGatewayNamespace,
      envoyGatewayVersion: requiredString(
        versions.envoyGateway,
        "Envoy Gateway version",
      ),
      aiGatewayVersion: requiredString(
        versions.aiGateway,
        "Envoy AI Gateway version",
      ),
      gatewayClassName,
      mcpSessionEncryptionSeedSecret: {
        name: seedName,
        key: seedKey,
      },
      ...(rateLimit
        ? {
            rateLimitRedisUrl: requiredString(
              rateLimit.redisUrl,
              "Envoy AI Gateway rate-limit Redis URL",
            ),
          }
        : {}),
    },
  });
  const gatewayNodeId = `direct.${provider.id}.envoy-ai-gateway`;
  const gatewayBase = directNode({
    id: gatewayNodeId,
    provider,
    context,
    compositionId: "envoy-ai-gateway",
    infrastructureClass: "ingress",
    reason:
      "Install provider-neutral logical inference routing through the released TypeKro Envoy AI Gateway composition.",
    namespace,
    configuration: {
      name,
      namespace,
      build,
      instance: {
        name,
        namespace,
        lifecycle: "external",
      },
    },
    ownership: "application",
    deletion: "delete",
  });
  const gatewayNode: ApplicationKubernetesDirectDeploymentNode = {
    ...gatewayBase,
    outputs: [
      ...gatewayBase.outputs,
      {
        name: "endpoint",
        type: "string",
        sensitivity: "public",
        persistence: "state",
      },
    ],
  };
  const namespaceNodes = [
    envoyGatewayNamespace,
    aiGatewayNamespace,
  ].map((platformNamespace) =>
    directNode({
      id: `direct.${provider.id}.namespace.${safeProviderNodeId(platformNamespace)}`,
      provider,
      context,
      compositionId: "archimancy-unowned-namespace",
      infrastructureClass: "namespace",
      reason:
        "Bootstrap the shared Envoy control-plane namespace before its generated production seed and singleton platform owner.",
      namespace: platformNamespace,
      configuration: { name: platformNamespace },
      ownership: "shared",
      deletion: "retain",
    }));
  const nodes: ApplicationDeploymentNode[] = [
    ...namespaceNodes,
    gatewayNode,
  ];
  const edges: ApplicationDeploymentEdge[] = namespaceNodes.map((node) => ({
    from: node.id,
    to: gatewayNodeId,
    relationship: "requiresReady",
  }));
  edges.push({
    from: gatewayNodeId,
    to: "kubernetes.application",
    relationship: "requiresOutput",
    output: "endpoint",
  });
  if (!seedReference) {
    const seedNodeId = `external.${provider.id}.mcp-seed`;
    const seedNode: ApplicationExternalProviderDeploymentNode = {
      id: seedNodeId,
      kind: "externalProvider",
      contractVersion: 1,
      source: { semanticNodeId: provider.id },
      provider: {
        interface: "Secret",
        implementation: "alchemy-kubernetes-generated-secret",
        version: "1",
      },
      scope: {
        connectionDigest: context.connection.digest,
        namespace: seedNamespace,
      },
      capabilities: { strategies: ["direct", "kro"], alchemy: true },
      configurationDigest: digestApplicationDeploymentValue({
        namespace: seedNamespace,
        name: seedName,
        values: {
          [seedKey]: {
            kind: "random",
            bytes: 32,
            encoding: "base64url",
          },
        },
      }),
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
        // The generated name is compiler-owned public identity. The gateway
        // needs the Secret to exist, not a runtime-discovered output.
        referenceMode: "staticIdentity",
        configuration: {
          namespace: seedNamespace,
          name: seedName,
          values: {
            [seedKey]: {
              kind: "random",
              bytes: 32,
              encoding: "base64url",
            },
          },
          consumers: [provider.id],
        },
      },
    };
    nodes.push(seedNode);
    const seedNamespaceNode = namespaceNodes.find(
      (node) => node.scope.namespace === seedNamespace,
    );
    if (seedNamespaceNode) {
      edges.push({
        from: seedNamespaceNode.id,
        to: seedNodeId,
        relationship: "requiresReady",
      });
    }
    edges.push({
      from: seedNodeId,
      to: gatewayNodeId,
      relationship: "requiresReady",
    });
  }
  return {
    nodes,
    edges,
  };
}

/**
 * Envoy AI Gateway v0.6 derives an ext-proc Unix-socket volume name as
 * `ai-gateway-${gatewayName}-${gatewayNamespace}`. Kubernetes caps volume
 * names at 63 characters, so two individually valid DNS names can otherwise
 * produce an invalid rollout that leaves the previous Envoy pod serving
 * without the AI extension. Preserve readable names when possible and use a
 * stable internal identity only when the upstream derived name would exceed
 * Kubernetes' limit.
 */
function boundedEnvoyAIGatewayName(
  requestedName: string,
  namespace: string,
): string {
  const maximumNameLength = 63 - "ai-gateway-".length - 1 - namespace.length;
  if (maximumNameLength < 8) {
    throw new Error(
      `Envoy AI Gateway namespace ${namespace} is too long for the v0.6 ext-proc volume identity. `
        + "Use a namespace no longer than 43 characters.",
    );
  }
  if (requestedName.length <= maximumNameLength) return requestedName;
  const digest = digestApplicationDeploymentValue({
    requestedName,
    namespace,
  }).replace(/^sha256:/, "");
  return `aigw-${digest.slice(0, Math.min(12, maximumNameLength - 5))}`;
}

function envoyAIProviders(
  provider: DeploymentJsonObject,
  namespace: string,
): readonly DeploymentJsonObject[] {
  const models = requiredObject(provider.models, "Envoy AI Gateway models");
  const byName = new Map<string, DeploymentJsonObject>();
  for (const routeValue of Object.values(models)) {
    const route = requiredObject(routeValue, "Envoy AI Gateway model route");
    for (const backendValue of requiredArray(
      route.backends,
      "Envoy AI Gateway route backends",
    )) {
      const backend = requiredObject(
        backendValue,
        "Envoy AI Gateway backend",
      );
      const name = requiredString(backend.name, "Envoy AI Gateway backend name");
      const existing = byName.get(name);
      const mapped = envoyAIProvider(backend, namespace);
      if (
        existing
        && digestApplicationDeploymentValue(existing)
          !== digestApplicationDeploymentValue(mapped)
      ) {
        throw new Error(
          `Envoy AI Gateway backend ${name} is declared with incompatible provider configuration.`,
        );
      }
      byName.set(name, mapped);
    }
  }
  return [...byName.values()].sort((left, right) =>
    String(left.name).localeCompare(String(right.name)));
}

function envoyAIProvider(
  backend: DeploymentJsonObject,
  namespace: string,
): DeploymentJsonObject {
  const name = requiredString(backend.name, "Envoy AI Gateway backend name");
  const providerClass = requiredString(
    backend.providerClass,
    `Envoy AI Gateway backend ${name} provider class`,
  );
  const endpoint = optionalString(backend.endpoint);
  const location = endpoint ? new URL(endpoint) : undefined;
  const credentials = optionalObject(backend.credentials);
  if (
    credentials
    && (optionalString(credentials.key) ?? "apiKey") !== "apiKey"
  ) {
    throw new Error(
      `Envoy AI Gateway backend ${name} credential Secret must expose key apiKey for the released TypeKro provider contract.`,
    );
  }
  const credential = credentials
    ? {
        name: requiredString(
          credentials.name,
          `Envoy AI Gateway backend ${name} credential Secret`,
        ),
        namespace:
          optionalString(credentials.namespace) ?? namespace,
      }
    : undefined;
  const connection = location
    ? {
        hostname: location.hostname,
        ...(location.port ? { port: Number(location.port) } : {}),
        tls: location.protocol === "https:",
        ...(location.pathname !== "/"
          ? { prefix: location.pathname.replace(/\/+$/u, "") }
          : {}),
      }
    : {};
  if (providerClass === "openai" || providerClass === "anthropic") {
    if (!credential) {
      throw new Error(
        `Envoy AI Gateway backend ${name} requires a credential Secret.`,
      );
    }
    return { name, kind: providerClass, ...connection, credential };
  }
  if (providerClass === "openai-compatible") {
    if (!location) {
      throw new Error(
        `Envoy AI Gateway openai-compatible backend ${name} requires an endpoint.`,
      );
    }
    return {
      name,
      kind: "openai-compatible",
      ...connection,
      ...(credential ? { credential } : {}),
    };
  }
  if (providerClass === "bedrock") {
    return {
      name,
      kind: "aws-bedrock",
      region: requiredString(
        backend.region,
        `Envoy AI Gateway backend ${name} region`,
      ),
      ...(credential
        ? {
            credential: {
              source: "secret",
              secret: credential,
            },
          }
        : { credential: { source: "workload-identity" } }),
    };
  }
  throw new Error(
    `Envoy AI Gateway backend ${name} has unsupported provider class ${providerClass}.`,
  );
}

function envoyAIModels(
  provider: DeploymentJsonObject,
): readonly DeploymentJsonObject[] {
  const models = requiredObject(provider.models, "Envoy AI Gateway models");
  return Object.entries(models)
    .map(([logicalModel, routeValue]) => {
      const route = requiredObject(
        routeValue,
        `Envoy AI Gateway model ${logicalModel}`,
      );
      const fallback = route.fallback === "ordered";
      return {
        model: logicalModel,
        targets: requiredArray(
          route.backends,
          `Envoy AI Gateway model ${logicalModel} backends`,
        ).map((backendValue, index) => {
          const backend = requiredObject(
            backendValue,
            `Envoy AI Gateway model ${logicalModel} backend`,
          );
          return compactJson({
            provider: requiredString(
              backend.name,
              `Envoy AI Gateway model ${logicalModel} backend name`,
            ),
            model: requiredString(
              backend.model,
              `Envoy AI Gateway model ${logicalModel} concrete model`,
            ),
            priority: fallback ? index : 0,
            ...(optionalInteger(backend.weight)
              ? { weight: optionalInteger(backend.weight) }
              : {}),
          });
        }),
        ...(optionalInteger(optionalObject(provider.requestPolicy)?.timeoutMs)
          ? {
              requestTimeout:
                `${optionalInteger(optionalObject(provider.requestPolicy)?.timeoutMs)}ms`,
            }
          : {}),
      };
    })
    .sort((left, right) => left.model.localeCompare(right.model));
}

function envoyRateLimitUnit(value: string): "Second" | "Minute" | "Hour" | "Day" {
  if (value === "second") return "Second";
  if (value === "minute") return "Minute";
  if (value === "hour") return "Hour";
  if (value === "day") return "Day";
  throw new Error(`Unsupported Envoy AI Gateway rate-limit unit ${value}.`);
}

function matchingIdentityInfrastructureOwner(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): ApplicationProviderNode | undefined {
  const infrastructure = nestedObject(provider.config, "identityInfrastructure");
  if (!infrastructure) return undefined;
  const digest = digestApplicationDeploymentValue(infrastructure);
  return context.graph.nodes.find(
    (candidate): candidate is ApplicationProviderNode =>
      candidate.kind === "provider" &&
      candidate.interface === "IdentityProvider" &&
      candidate.implementation === "identity-provider" &&
      candidate.id !== provider.id &&
      (() => {
        const candidateInfrastructure = nestedObject(
          candidate.config,
          "identityInfrastructure",
        );
        return candidateInfrastructure
          ? digestApplicationDeploymentValue(candidateInfrastructure) === digest
          : false;
      })(),
  );
}

function openSearchDirectContribution(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): ProviderDirectContribution {
  const value = nestedObject(provider.config, "search");
  if (
    value?.kind !== "opensearch"
    || value.provision === false
  ) {
    return { nodes: [], edges: [] };
  }
  const namespace =
    optionalString(value.namespace) ?? applicationNamespace(context);
  const name =
    optionalString(value.name) ?? `${context.graph.metadata.name}-search`;
  const operator = optionalObject(value.operator);
  const operatorNamespace =
    optionalString(operator?.namespace) ?? "opensearch-operator-system";
  const profile =
    value.profile === "production"
      ? "production"
      : value.profile === "development"
        ? "development"
        : context.profile === "starter" || context.profile === "local"
          ? "development"
          : "production";
  const topology = optionalObject(value.topology);
  const nodes = optionalInteger(topology?.nodes) ?? 3;
  if (nodes < 3) {
    throw new Error(
      "Managed OpenSearch requires at least three cluster-manager-capable nodes.",
    );
  }
  const roles = Array.isArray(topology?.roles)
    ? topology.roles.map((role) => {
        if (role === "clusterManager") return "cluster_manager";
        if (role === "data" || role === "ingest") return role;
        throw new Error(`Unsupported OpenSearch topology role ${String(role)}.`);
      })
    : ["cluster_manager", "data", "ingest"];
  const storage = optionalObject(value.storage);
  const deletionPolicy =
    storage?.deletionPolicy === "delete" ? "delete" : "retain";
  const networkPolicy = optionalObject(value.networkPolicy);
  const snapshots = optionalObject(value.snapshots);
  const tls = optionalObject(value.tls) ?? { source: "generated" };
  const build = compactJson({
    profile,
    nodes,
    roles,
    tls: requiredString(tls.source, "OpenSearch TLS source"),
    snapshots: Boolean(snapshots),
    ...(snapshots
      ? {
          snapshotCredentialKeys: {
            accessKey:
              optionalString(snapshots.accessKeyKey) ?? "accessKey",
            secretKey:
              optionalString(snapshots.secretKeyKey) ?? "secretKey",
          },
        }
      : {}),
    ...(profile === "production" || networkPolicy?.enabled === true
      ? {
          networkPolicy: {
            enabled: networkPolicy?.enabled !== false,
            operatorNamespace:
              optionalString(networkPolicy?.operatorNamespace)
              ?? operatorNamespace,
            ingressNamespaceLabels:
              optionalObject(networkPolicy?.ingressNamespaceLabels)
              ?? { "kubernetes.io/metadata.name": namespace },
            ...(Array.isArray(networkPolicy?.egressNamespaceLabels)
              ? {
                  egressNamespaceLabels:
                    networkPolicy.egressNamespaceLabels,
                }
              : {}),
            ...(Array.isArray(networkPolicy?.egressCidrs)
              ? { egressCidrs: networkPolicy.egressCidrs }
              : {}),
          },
        }
      : {}),
  });
  const adminCredentials = optionalObject(value.adminCredentialsSecret);
  const dashboardCredentials = optionalObject(
    value.dashboardCredentialsSecret,
  );
  const snapshotCredentials = optionalObject(
    snapshots?.credentialsSecret,
  );
  const instance = compactJson({
    name,
    namespace,
    ...(optionalString(value.version)
      ? { version: optionalString(value.version) }
      : {}),
    lifecycle:
      deletionPolicy === "delete"
        ? "external-delete"
        : "external-retain",
    storage: {
      size: optionalString(storage?.size) ?? "20Gi",
      ...(optionalString(storage?.storageClassName)
        ? {
            storageClassName: optionalString(
              storage?.storageClassName,
            ),
          }
        : {}),
    },
    ...(optionalObject(value.resources)
      ? { resources: optionalObject(value.resources) }
      : {}),
    ...(adminCredentials
      ? {
          adminCredentialsSecret: {
            name: requiredString(
              adminCredentials.name,
              "OpenSearch admin credentials Secret",
            ),
          },
        }
      : {}),
    ...(dashboardCredentials
      ? {
          dashboardCredentialsSecret: {
            name: requiredString(
              dashboardCredentials.name,
              "OpenSearch dashboard credentials Secret",
            ),
          },
        }
      : {}),
    tls,
    ...(snapshots && snapshotCredentials
      ? {
          snapshots: {
            repository: requiredString(
              snapshots.repository,
              "OpenSearch snapshot repository",
            ),
            bucket: requiredString(
              snapshots.bucket,
              "OpenSearch snapshot bucket",
            ),
            credentialsSecret: {
              name: requiredString(
                snapshotCredentials.name,
                "OpenSearch snapshot credentials Secret",
              ),
              ...(optionalString(snapshots.accessKeyKey)
                ? { accessKeyKey: optionalString(snapshots.accessKeyKey) }
                : {}),
              ...(optionalString(snapshots.secretKeyKey)
                ? { secretKeyKey: optionalString(snapshots.secretKeyKey) }
                : {}),
            },
            ...(optionalString(snapshots.endpoint)
              ? { endpoint: optionalString(snapshots.endpoint) }
              : {}),
            ...(optionalString(snapshots.region)
              ? { region: optionalString(snapshots.region) }
              : {}),
            ...(optionalString(snapshots.basePath)
              ? { basePath: optionalString(snapshots.basePath) }
              : {}),
          },
        }
      : {}),
    monitoring: value.monitoring === true,
  });
  const nodesToDeploy: ApplicationKubernetesDirectDeploymentNode[] = [];
  const edges: ApplicationDeploymentEdge[] = [];
  const operatorNodeId = `direct.${provider.id}.operator`;
  if (operator?.provision !== false) {
    nodesToDeploy.push(
      directNode({
        id: operatorNodeId,
        provider,
        context,
        compositionId: "opensearch-operator-bootstrap",
        infrastructureClass: "controller",
        reason:
          "Install the shared OpenSearch operator before application search clusters.",
        namespace: operatorNamespace,
        configuration: compactJson({
          name: optionalString(operator?.name) ?? "opensearch-operator",
          namespace: operatorNamespace,
          shared: true,
          ...(optionalString(operator?.version)
            ? { version: optionalString(operator?.version) }
            : {}),
        }),
        ownership: "shared",
        deletion: "retain",
      }),
    );
  }
  const clusterNodeId = `direct.${provider.id}.cluster`;
  nodesToDeploy.push(
    directNode({
      id: clusterNodeId,
      provider,
      context,
      compositionId: "opensearch-cluster",
      infrastructureClass: "observability",
      reason:
        "Keep operator-managed OpenSearch data and explicit retention outside the root KRO ApplySet.",
      namespace,
      configuration: compactJson({ name, namespace, build, instance }),
      ownership: "application",
      deletion: deletionPolicy,
    }),
  );
  if (nodesToDeploy.some((node) => node.id === operatorNodeId)) {
    edges.push({
      from: operatorNodeId,
      to: clusterNodeId,
      relationship: "installsApi",
    });
  }
  return { nodes: nodesToDeploy, edges };
}

function workflowDirectContribution(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): ProviderDirectContribution {
  const value = provider.config;
  if (
    !value ||
    value.kind !== "hatchet" ||
    value.enabled === false ||
    value.provision === false
  ) {
    return { nodes: [], edges: [] };
  }
  const namespace = optionalString(value.namespace) ?? applicationNamespace(context);
  const name = optionalString(value.name) ?? "archimancy-hatchet";
  const nodes: ApplicationDeploymentNode[] = [];
  const edges: ApplicationDeploymentEdge[] = [];
  const adminReference = optionalObject(value.adminCredentialsSecret);
  const adminSecretName =
    optionalString(adminReference?.name) ?? `${name}-admin`;
  const adminSecretNamespace =
    optionalString(adminReference?.namespace) ?? namespace;
  if (adminSecretNamespace !== namespace) {
    throw new Error(
      `Hatchet admin credentials Secret must be in workload namespace ${namespace}.`,
    );
  }
  const adminNodeId = `external.${provider.id}.admin-secret`;
  if (!adminReference) {
    nodes.push(generatedSecretProviderNode({
      id: adminNodeId,
      provider,
      context,
      namespace,
      name: `${name}-admin`,
      consumers: [],
      deletion: "delete",
      values: {
        ADMIN_EMAIL: {
          kind: "publicLiteral",
          value: "admin@archimancy.local",
        },
        ADMIN_PASSWORD: {
          kind: "random",
          bytes: 32,
          encoding: "base64url",
        },
      },
    }));
  }
  const database = optionalObject(value.database);
  const databaseReference = optionalObject(database?.connectionSecret);
  const databaseSecretName =
    optionalString(databaseReference?.name) ?? `${name}-database`;
  const databaseSecretNamespace =
    optionalString(databaseReference?.namespace) ?? namespace;
  if (databaseSecretNamespace !== namespace) {
    throw new Error(
      `Hatchet database connection Secret must be in workload namespace ${namespace}.`,
    );
  }
  const clusterName =
    optionalString(database?.clusterName) ?? `${name}-db`;
  const databaseName =
    optionalString(database?.database) ?? "hatchet";
  const databaseNodeId = `direct.${provider.id}.database`;
  const databaseSecretNodeId = `external.${provider.id}.database-secret`;
  if (
    database?.provision !== false
    && !databaseReference
  ) {
    nodes.push(generatedSecretProviderNode({
      id: databaseSecretNodeId,
      provider,
      context,
      namespace,
      name: `${name}-database`,
      secretType: "kubernetes.io/basic-auth",
      consumers: [],
      deletion: "delete",
      values: {
        username: {
          kind: "publicLiteral",
          value: "hatchet",
        },
        password: {
          kind: "random",
          bytes: 32,
          encoding: "base64url",
        },
        DATABASE_URL: {
          kind: "template",
          segments: [
            {
              kind: "literal",
              value: "postgresql://hatchet:",
            },
            {
              kind: "value",
              key: "password",
            },
            {
              kind: "literal",
              value:
                `@${clusterName}-rw.${namespace}.svc.cluster.local:5432/${databaseName}?sslmode=require`,
            },
          ],
        },
      },
    }));
  }
  if (database?.provision !== false) {
    const storageClass =
      optionalString(database?.storageClass)
      ?? optionalString(database?.storageClassName);
    nodes.push(directNode({
      id: databaseNodeId,
      provider,
      context,
      compositionId: "archimancy-postgres-cluster-provider",
      infrastructureClass: "database",
      reason:
        "Install Hatchet's external PostgreSQL authority before the workflow engine.",
      namespace,
      configuration: compactJson({
        name: clusterName,
        namespace,
        spec: {
          instances:
            optionalInteger(database?.instances)
            ?? (value.mode === "ha" ? 3 : 1),
          storage: {
            size: optionalString(database?.storageSize) ?? "8Gi",
            ...(storageClass ? { storageClass } : {}),
          },
          bootstrap: {
            initdb: {
              database: databaseName,
              owner: "hatchet",
              secret: { name: databaseSecretName },
            },
          },
          postgresql: { parameters: { timezone: "UTC" } },
        },
      }),
      ownership: "application",
      deletion: "delete",
    }));
  }
  const installationNodeId = `direct.${provider.id}.hatchet`;
  nodes.push(directNode({
    id: installationNodeId,
    provider,
    context,
    compositionId: "hatchet-installation",
    infrastructureClass: "queue",
    reason:
      "Delegate Hatchet chart, source, readiness, and lifecycle to TypeKro's released integration.",
    namespace,
    configuration: compactJson({
      name,
      namespace,
      namespaceOwnership: "external",
      repositoryNamespaceOwnership: "external",
      ...(optionalString(value.chartVersion)
        ? { chartVersion: optionalString(value.chartVersion) }
        : {}),
      ...(optionalString(value.serverVersion)
        ? { serverVersion: optionalString(value.serverVersion) }
        : {}),
      database: {
        connectionSecret: { name: databaseSecretName },
      },
      adminCredentialsSecret: { name: adminSecretName },
      replicas: {
        api: value.mode === "ha" ? 2 : 1,
        engine: value.mode === "ha" ? 2 : 1,
        frontend: value.mode === "ha" ? 2 : 1,
      },
      dashboard: value.dashboard !== "disabled",
      serverUrl:
        optionalString(value.apiUrl)
        ?? `http://hatchet-api.${namespace}.svc:8080`,
      cookieDomain: `hatchet-api.${namespace}.svc`,
      cookieInsecure: value.tls !== true,
      grpcBroadcastAddress:
        optionalString(value.hostPort)
        ?? `hatchet-engine.${namespace}.svc:7070`,
      grpcInsecure: value.tls !== true,
      workerTokenJob: true,
      ...(value.mode === "ha"
        ? {}
        : {
            // Hatchet's upstream chart defaults every control-plane component
            // to a 1Gi request. That is appropriate for a production HA
            // installation, but makes the single-node starter profile consume
            // 3Gi before any application workload is scheduled. Keep the
            // provider's stack mode deliberately developer-sized while still
            // leaving headroom above observed steady-state usage.
            values: {
              api: {
                resources: {
                  requests: { cpu: "100m", memory: "256Mi" },
                  limits: { cpu: "1", memory: "512Mi" },
                },
              },
              engine: {
                resources: {
                  requests: { cpu: "100m", memory: "256Mi" },
                  limits: { cpu: "1", memory: "512Mi" },
                },
              },
              frontend: {
                resources: {
                  requests: { cpu: "50m", memory: "128Mi" },
                  limits: { cpu: "500m", memory: "256Mi" },
                },
              },
            },
          }),
    }),
    ownership: "application",
    deletion: "delete",
  }));
  if (!adminReference) {
    edges.push({
      from: adminNodeId,
      to: installationNodeId,
      relationship: "requiresReady",
    });
  }
  if (!databaseReference && database?.provision !== false) {
    edges.push({
      from: databaseSecretNodeId,
      to: databaseNodeId,
      relationship: "requiresReady",
    });
    edges.push({
      from: databaseSecretNodeId,
      to: installationNodeId,
      relationship: "requiresReady",
    });
  }
  if (database?.provision !== false) {
    edges.push({
      from: databaseNodeId,
      to: installationNodeId,
      relationship: "requiresReady",
    });
  }
  return {
    nodes,
    edges,
    runtimeAccessTargets: [{
      capabilityId: provider.id,
      target: "kubernetes",
      namespace,
      serviceName: "hatchet-engine",
      podSelector: { "app.kubernetes.io/instance": "hatchet" },
      protocol: "TCP",
      port: 7070,
    }],
  };
}

function valkeyDirectContribution(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): ProviderDirectContribution {
  const value = nestedObject(provider.config, "indexStore");
  if (
    value?.kind !== "valkey" ||
    value.provision === false ||
    value.provisioner !== "hyperspike"
  ) {
    return { nodes: [], edges: [] };
  }
  const namespace = optionalString(value.namespace) ?? applicationNamespace(context);
  const name = optionalString(value.name) ?? `${context.graph.metadata.name}-index`;
  const nodes: ApplicationKubernetesDirectDeploymentNode[] = [];
  const edges: ApplicationDeploymentEdge[] = [];
  const operator = optionalObject(value.operator);
  const operatorNodeId = `direct.${provider.id}.operator`;
  if (operator?.provision !== false) {
    const configuration = compactJson({
      name:
        optionalString(operator?.name) ??
        "archimancy-valkey-operator",
      namespace:
        optionalString(operator?.namespace) ??
        "valkey-operator-system",
      ...(optionalString(operator?.version)
        ? { version: optionalString(operator?.version) }
        : {}),
    });
    nodes.push(
      directNode({
        id: operatorNodeId,
        provider,
        context,
        compositionId: "valkey-bootstrap",
        infrastructureClass: "controller",
        reason: "Install the shared Hyperspike Valkey API before application clusters.",
        namespace: requiredString(configuration.namespace, "Valkey operator namespace"),
        configuration,
        ownership: "shared",
        deletion: "retain",
      }),
    );
  }
  const topology = optionalObject(value.topology);
  const authentication = optionalObject(value.authentication);
  const storage = optionalObject(value.storage);
  const shards = optionalInteger(topology?.shards) ?? 1;
  const replicas = optionalInteger(topology?.replicas) ?? 0;
  if (shards < 1 || shards > 100) {
    throw new Error("Hyperspike Valkey topology.shards must be between 1 and 100.");
  }
  if (replicas < 0 || replicas > 10) {
    throw new Error("Hyperspike Valkey topology.replicas must be between 0 and 10.");
  }
  const authenticationMode =
    authentication?.mode === "password" ? "password" : "anonymous";
  const authenticationSecret = optionalObject(authentication?.secret);
  if (authenticationMode === "password" && !optionalString(authenticationSecret?.name)) {
    throw new Error("Hyperspike Valkey password authentication requires a named Secret.");
  }
  const customSpec = optionalObject(value.spec);
  const reserved = [
    "shards",
    "nodes",
    "replicas",
    "anonymousAuth",
    "servicePassword",
    "storage",
    "resources",
  ].filter((field) => customSpec && Object.hasOwn(customSpec, field));
  if (reserved.length > 0) {
    throw new Error(
      `Hyperspike Valkey spec cannot override typed provider fields: ${reserved.join(", ")}.`,
    );
  }
  const valkeySpec = compactJson({
    shards,
    replicas,
    anonymousAuth: authenticationMode === "anonymous",
    ...(authenticationMode === "password" && authenticationSecret
      ? {
          servicePassword: {
            name: requiredString(
              authenticationSecret.name,
              "Valkey password Secret name",
            ),
            key: optionalString(authentication?.key) ?? "password",
          },
        }
      : {}),
    ...(storage
      ? {
          storage: {
            spec: {
              resources: {
                requests: {
                  storage: requiredString(
                    storage.size,
                    "Valkey storage size",
                  ),
                },
              },
              accessModes: ["ReadWriteOnce"],
              ...(optionalString(storage.storageClassName)
                ? {
                    storageClassName: optionalString(
                      storage.storageClassName,
                    ),
                  }
                : {}),
            },
          },
        }
      : {}),
    ...(optionalObject(value.resources)
      ? { resources: optionalObject(value.resources) }
      : {}),
    ...(customSpec ?? {}),
  });
  const clusterNodeId = `direct.${provider.id}.cluster`;
  nodes.push(
    directNode({
      id: clusterNodeId,
      provider,
      context,
      compositionId: "archimancy-valkey-cluster-provider",
      infrastructureClass: "cache",
      reason:
        "Keep operator-managed Valkey children outside the root KRO ApplySet.",
      namespace,
      configuration: compactJson({
        name,
        namespace,
        spec: valkeySpec,
      }),
      ownership: "application",
      deletion: "delete",
    }),
  );
  if (nodes.some((node) => node.id === operatorNodeId)) {
    edges.push({
      from: operatorNodeId,
      to: clusterNodeId,
      relationship: "installsApi",
    });
  }
  return {
    nodes,
    edges,
    runtimeAccessTargets: [{
      capabilityId: provider.id,
      target: "kubernetes",
      namespace,
      serviceName: name,
      podSelector: {
        "app.kubernetes.io/name": "valkey",
        "app.kubernetes.io/instance": name,
      },
      protocol: "TCP",
      port: 6379,
    }],
  };
}

function postgresDirectContribution(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): ProviderDirectContribution {
  const value = nestedObject(provider.config, "transactionalDatabase");
  if (
    value?.kind !== "postgres" ||
    value.ownership !== "direct-provisioned"
  ) {
    return { nodes: [], edges: [] };
  }
  if (value.provision === false || value.cluster !== undefined) {
    throw new Error(
      "Direct-provisioned Postgres cannot disable provisioning or reference an external cluster.",
    );
  }
  const lifecycle = optionalObject(value.lifecycle);
  const deletionPolicy =
    lifecycle?.deletionPolicy === "delete"
      ? "delete"
      : lifecycle?.deletionPolicy === "retain"
        ? "retain"
        : undefined;
  if (!deletionPolicy) {
    throw new Error(
      "Direct-provisioned Postgres requires lifecycle.deletionPolicy.",
    );
  }
  const namespace = optionalString(value.namespace) ?? applicationNamespace(context);
  const name =
    optionalString(value.clusterName) ??
    optionalString(value.name) ??
    `${context.graph.metadata.name}-db`;
  const database = optionalString(value.database) ?? context.graph.metadata.name;
  const configuration = compactJson({
    name,
    namespace,
    spec: postgresClusterSpec(value, database),
  });
  return {
    nodes: [
      directNode({
        id: `direct.${provider.id}.cluster`,
        provider,
        context,
        compositionId: "archimancy-postgres-cluster-provider",
        infrastructureClass: "database",
        reason:
          "Give retained CloudNativePG data an explicit lifecycle outside the root KRO ApplySet.",
        namespace,
        configuration,
        ownership: "application",
        deletion: deletionPolicy,
      }),
    ],
    edges: [],
    runtimeAccessTargets: [{
      capabilityId: provider.id,
      target: "kubernetes",
      namespace,
      serviceName: `${name}-rw`,
      podSelector: { "cnpg.io/cluster": name },
      protocol: "TCP",
      port: 5432,
    }],
  };
}

function objectStorageDirectContribution(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): ProviderDirectContribution {
  const value = nestedObject(provider.config, "objectStorage");
  const provisioning = optionalObject(value?.provisioning);
  if (
    value?.kind !== "s3" ||
    value.enabled === false ||
    value.ownership !== "direct-provisioned" ||
    provisioning?.enabled === false
  ) {
    return { nodes: [], edges: [] };
  }
  const secret = optionalObject(value.credentialsSecret);
  const namespace = requiredString(
    secret?.namespace,
    "Direct-provisioned S3 credentials Secret namespace",
  );
  const bucket = requiredString(value.bucket, "Direct-provisioned S3 bucket");
  if (provisioning?.kind === "local-s3") {
    const name =
      optionalString(provisioning.name)
      ?? optionalString(value.name)
      ?? bucket;
    const secretName = requiredString(
      secret?.name,
      "Local S3 credentials Secret name",
    );
    const secretConfiguration = {
      namespace,
      name: secretName,
      values: {
        AWS_ACCESS_KEY_ID: {
          kind: "random",
          bytes: 32,
          encoding: "base64url",
        },
        AWS_SECRET_ACCESS_KEY: {
          kind: "random",
          bytes: 32,
          encoding: "base64url",
        },
      },
      consumers: [provider.id],
      runtimeKeys: ['AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'],
    };
    const secretNodeId = `external.${provider.id}.local-s3-credentials`;
    const localS3NodeId = `direct.${provider.id}.local-s3`;
    const secretNode: ApplicationExternalProviderDeploymentNode = {
      id: secretNodeId,
      kind: "externalProvider",
      contractVersion: 1,
      source: { semanticNodeId: provider.id },
      provider: {
        interface: "Secret",
        implementation: "alchemy-kubernetes-generated-secret",
        version: "1",
      },
      scope: {
        connectionDigest: context.connection.digest,
        namespace,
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
        // The provider configuration already carries the non-secret
        // namespace/name. Only readiness ordering is required; no generated
        // value or provider output may enter the TypeKro artifact surface.
        referenceMode: "staticIdentity",
        configuration: secretConfiguration,
      },
    };
    const localS3Node = directNode({
      id: localS3NodeId,
      provider,
      context,
      compositionId: "archimancy-local-s3",
      infrastructureClass: "storage",
      reason:
        "Provide a credentialed, persistent S3-compatible service for the maintained Starter profile.",
      namespace,
      configuration: compactJson({
        name,
        namespace,
        bucket,
        credentialsSecretName: secretName,
        image:
          optionalString(provisioning.image)
          ?? localSeaweedFsImage,
        storage: {
          size: optionalString(provisioning.storageSize) ?? "2Gi",
          ...(optionalString(provisioning.storageClassName)
            ? {
                storageClassName: optionalString(
                  provisioning.storageClassName,
                ),
              }
            : {}),
        },
      }),
      ownership: "application",
      deletion: "delete",
    });
    return {
      nodes: [secretNode, localS3Node],
      edges: [
        {
          from: secretNodeId,
          to: localS3NodeId,
          relationship: "requiresReady",
        },
      ],
    };
  }
  const name =
    optionalString(provisioning?.claimName) ??
    optionalString(value.name) ??
    optionalString(secret?.name) ??
    bucket;
  if (optionalString(secret?.name) !== name) {
    throw new Error(
      `Direct-provisioned S3 credentials Secret name ${JSON.stringify(optionalString(secret?.name))} must match provisioning.claimName ${JSON.stringify(name)}.`,
    );
  }
  const platform = optionalObject(provisioning?.platform);
  const managedRookPlatform =
    platform?.kind === "rook-ceph-single-node-development"
      ? platform
      : undefined;
  const rookPlatform =
    managedRookPlatform
      ? {
          name: optionalString(managedRookPlatform.name) ?? "archimancy-rook",
          namespace:
            optionalString(managedRookPlatform.namespace)
            ?? "archimancy-rook-ceph",
          operatorNamespace:
            optionalString(managedRookPlatform.operatorNamespace)
            ?? "archimancy-rook-ceph-operator",
        }
      : undefined;
  const operatorNode =
    rookPlatform
      ? directNode({
          id: `direct.${provider.id}.rook-operator`,
          provider,
          context,
          compositionId: "archimancy-rook-ceph-operator",
          infrastructureClass: "controller",
          reason:
            "Install one explicitly shared Rook operator before reconciling application Ceph platforms.",
          namespace: rookPlatform.operatorNamespace,
          configuration: compactJson({
            name: "archimancy-rook-operator",
            namespace: rookPlatform.operatorNamespace,
            repositoryName: "rook-release",
            repositoryNamespace: rookPlatform.operatorNamespace,
            repositoryNamespaceOwnership: "owned",
            enableOBCWatchOperatorNamespace: true,
            obcProvisionerNamePrefix: rookPlatform.operatorNamespace,
            resources: { requests: { cpu: "100m", memory: "128Mi" } },
            values: { allowLoopDevices: true },
          }),
          ownership: "shared",
          deletion: "retain",
        })
      : undefined;
  const platformNode =
    rookPlatform
      ? directNode({
          id: `direct.${provider.id}.rook-platform`,
          provider,
          context,
          compositionId:
            "archimancy-rook-ceph-external-operator-single-node-platform",
          infrastructureClass: "storage",
          reason:
            "Install the explicitly selected shared one-node Ceph development platform through the separately owned Rook operator.",
          namespace: rookPlatform.namespace,
          configuration: compactJson({
            name: rookPlatform.name,
            profile: "single-node-development",
            namespace: rookPlatform.namespace,
            operatorNamespace: rookPlatform.operatorNamespace,
            operatorDeploymentName: "rook-ceph-operator",
            repositoryName: `${rookPlatform.name}-rook-release`,
            repositoryNamespace: rookPlatform.namespace,
            repositoryNamespaceOwnership: "owned",
            bucketProvisionerNamePrefix: rookPlatform.operatorNamespace,
            bucketProvisionerName:
              `${rookPlatform.operatorNamespace}.ceph.rook.io/bucket`,
            storageClassName: requiredString(
              managedRookPlatform?.deviceStorageClassName,
              "Managed Rook/Ceph device StorageClass",
            ),
            allowLoopDevices: managedRookPlatform?.allowLoopDevices,
            storageSize:
              optionalString(managedRookPlatform?.storageSize) ?? "16Gi",
            objectStoreName:
              optionalString(managedRookPlatform?.objectStoreName)
              ?? "archimancy-object-store",
            bucketStorageClassName: requiredString(
              provisioning?.storageClassName,
              "Managed Rook/Ceph bucket StorageClass",
            ),
          }),
          ownership: "shared",
          deletion: "retain",
        })
      : undefined;
  if (platform && !platformNode) {
    throw new Error(
      `Unsupported managed ObjectStorage platform ${JSON.stringify(platform.kind)}.`,
    );
  }
  const claimNode = directNode({
    id: `direct.${provider.id}.claim`,
    provider,
    context,
    compositionId: "rook-object-storage-claim",
    infrastructureClass: "storage",
    reason:
      "ObjectBucketClaims are controller-mutated and require TypeKro direct mode.",
    namespace,
    configuration: compactJson({
      name,
      namespace,
      storageClassName: requiredString(
        provisioning?.storageClassName,
        "Direct-provisioned S3 StorageClass",
      ),
      bucket: { mode: "fixed", name: bucket },
    }),
    ownership: "application",
    deletion: value.retention === "retain" ? "retain" : "delete",
  });
  return {
    nodes: [
      ...(operatorNode ? [operatorNode] : []),
      ...(platformNode ? [platformNode] : []),
      claimNode,
    ],
    edges: platformNode
      ? [
          ...(operatorNode
            ? [{
                from: operatorNode.id,
                to: platformNode.id,
                relationship: "requiresReady" as const,
              }]
            : []),
          {
            from: platformNode.id,
            to: claimNode.id,
            relationship: "requiresReady",
          },
        ]
      : [],
  };
}

function identityDirectContribution(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): ProviderDirectContribution {
  const value = nestedObject(provider.config, "identityInfrastructure");
  if (value?.kind !== "ory" || value.provision === false) {
    return { nodes: [], edges: [] };
  }
  const spec = requiredObject(value.spec, "Ory identity infrastructure spec");
  const namespace = requiredString(spec.namespace, "Ory identity namespace");
  const stack =
    value.stack === "platform"
      ? "platform"
      : value.stack === "identity"
        ? "identity"
        : undefined;
  if (!stack) {
    throw new Error("Ory identity infrastructure stack must be identity or platform.");
  }
  const deletion =
    value.deletionPolicy === "delete" ? "delete" as const : "retain" as const;
  const oryNodeId = `direct.${provider.id}.ory-${stack}`;
  const nodes: ApplicationDeploymentNode[] = [];
  const edges: ApplicationDeploymentEdge[] = [];
  let configuration: DeploymentJsonObject = {
    ...spec,
    namespaceOwnership: "external",
  };

  if (stack === "platform") {
    const managed = optionalObject(spec.managed) ?? {};
    const explicitSources = optionalObject(spec.dependencySources) ?? {};
    const hydraSources: Record<string, DeploymentJsonValue> = {
      ...(optionalObject(explicitSources.hydra) ?? {}),
    };
    const kratosSources: Record<string, DeploymentJsonValue> = {
      ...(optionalObject(explicitSources.kratos) ?? {}),
    };
    const ketoSources: Record<string, DeploymentJsonValue> = {
      ...(optionalObject(explicitSources.keto) ?? {}),
    };
    const oathkeeperSources: Record<string, DeploymentJsonValue> = {
      ...(optionalObject(explicitSources.oathkeeper) ?? {}),
    };
    const kratosSecrets: Record<string, DeploymentJsonValue> = {
      ...(optionalObject(kratosSources.secrets) ?? {}),
    };
    kratosSources.secrets = kratosSecrets;
    const manageDatabases = managed.databases !== false;
    const manageSecrets = managed.secrets !== false;
    const databaseStorageClass = optionalString(
      managed.databaseStorageClass,
    );
    const name = requiredString(spec.name, "Ory identity infrastructure name");
    const generatedSources: Record<string, DeploymentJsonValue> = {
      ...explicitSources,
      hydra: hydraSources,
      kratos: kratosSources,
      keto: ketoSources,
      oathkeeper: oathkeeperSources,
    };

    const databaseDependencies = [
      {
        component: "hydra",
        sources: hydraSources,
      },
      {
        component: "kratos",
        sources: kratosSources,
      },
      {
        component: "keto",
        sources: ketoSources,
      },
    ] as const;
    if (manageDatabases) {
      for (const dependency of databaseDependencies) {
        if (optionalObject(dependency.sources.database)?.dsn !== undefined) {
          continue;
        }
        const clusterName = `${name}-${dependency.component}-db`;
        const nodeId =
          `direct.${provider.id}.ory-${dependency.component}-database`;
        nodes.push(
          directNode({
            id: nodeId,
            provider,
            context,
            compositionId: "archimancy-postgres-cluster-provider",
            infrastructureClass: "database",
            reason:
              `Provide the ${dependency.component} database through an independent lifecycle boundary without persisting its generated DSN.`,
            namespace,
            configuration: compactJson({
              name: clusterName,
              namespace,
              spec: {
                instances: 1,
                storage: {
                  size: "1Gi",
                  ...(databaseStorageClass
                    ? { storageClass: databaseStorageClass }
                    : {}),
                },
                bootstrap: {
                  initdb: {
                    database: dependency.component,
                    owner: dependency.component,
                  },
                },
              },
            }),
            ownership: "application",
            deletion,
          }),
        );
        dependency.sources.database = {
          dsn: {
            mode: "external",
            value: {
              secretRef: {
                name: `${clusterName}-app`,
                key: "uri",
              },
            },
          },
          databaseName: dependency.component,
        };
        edges.push({
          from: nodeId,
          to: oryNodeId,
          relationship: "requiresReady",
        });
      }
    }

    if (manageSecrets) {
      const addGeneratedSecret = (
        component: "hydra" | "kratos" | "oathkeeper",
        secretName: string,
        values: DeploymentJsonObject,
      ) => {
        // Hydra's system secret and Kratos's cipher and cookie secrets
        // encrypt or sign data in their databases; a restored database is
        // unreadable without the original values.
        const retention = component === "oathkeeper" ? "regenerable" : "retained";
        const nodeId =
          `external.${provider.id}.ory-${component}-secrets`;
        nodes.push(
          generatedSecretProviderNode({
            id: nodeId,
            provider,
            context,
            namespace,
            name: secretName,
            values,
            consumers: [oryNodeId],
            deletion,
            retention,
          }),
        );
        edges.push({
          from: nodeId,
          to: oryNodeId,
          relationship: "requiresReady",
        });
      };

      if (hydraSources.systemSecret === undefined) {
        addGeneratedSecret(
          "hydra",
          `${name}-hydra-secrets`,
          {
            system: {
              kind: "random",
              bytes: 48,
              encoding: "base64url",
            },
          },
        );
        hydraSources.systemSecret = {
          mode: "external",
          value: {
            secretRef: {
              name: `${name}-hydra-secrets`,
              key: "system",
            },
          },
        };
      }

      const missingKratosSecretValues: Record<string, DeploymentJsonValue> = {};
      if (kratosSecrets.cookie === undefined) {
        missingKratosSecretValues.cookie = {
          kind: "random",
          // Kratos v26 accepts cookie/cipher entries up to 32 characters.
          // Generate 256 bits and expose 32 base64url characters (192 bits).
          bytes: 32,
          encoding: "base64url",
          characters: 32,
        };
        kratosSecrets.cookie = {
          mode: "external",
          value: {
            secretRef: {
              name: `${name}-kratos-secrets`,
              key: "cookie",
            },
          },
        };
      }
      if (kratosSecrets.cipher === undefined) {
        missingKratosSecretValues.cipher = {
          kind: "random",
          bytes: 32,
          encoding: "base64url",
          characters: 32,
        };
        kratosSecrets.cipher = {
          mode: "external",
          value: {
            secretRef: {
              name: `${name}-kratos-secrets`,
              key: "cipher",
            },
          },
        };
      }
      if (Object.keys(missingKratosSecretValues).length > 0) {
        addGeneratedSecret(
          "kratos",
          `${name}-kratos-secrets`,
          missingKratosSecretValues,
        );
      }

      if (oathkeeperSources.mutatorIdTokenJwks === undefined) {
        addGeneratedSecret(
          "oathkeeper",
          `${name}-oathkeeper-secrets`,
          {
            jwks: {
              kind: "jwkSet",
              algorithm: "RS256",
              modulusLength: 2048,
              keyId: `${safeProviderNodeId(name)}-oathkeeper-id-token-v1`,
            },
          },
        );
        oathkeeperSources.mutatorIdTokenJwks = {
          mode: "external",
          value: {
            secretRef: {
              name: `${name}-oathkeeper-secrets`,
              key: "jwks",
            },
          },
        };
      }
    }

    configuration = compactJson({
      ...spec,
      namespaceOwnership: "external",
      managed: {
        ...managed,
        databases: false,
        secrets: false,
      },
      dependencySources: generatedSources,
    });
  }

  nodes.push(
    directNode({
      id: oryNodeId,
      provider,
      context,
      compositionId:
        stack === "platform" ? "ory-platform-stack" : "ory-identity-stack",
      infrastructureClass: "identity",
      reason:
        "Managed identity infrastructure has an explicit lifecycle outside runtime request admission.",
      namespace,
      configuration,
      ownership: "application",
      deletion,
    }),
  );
  const workloadNamespace = applicationNamespace(context);
  if (
    namespace !== workloadNamespace
    && !["default", "kube-system", "kube-public", "kube-node-lease"].includes(
      namespace,
    )
  ) {
    const namespaceNode = directNode({
      id: `direct.${provider.id}.ory-namespace`,
      provider,
      context,
      compositionId: "archimancy-namespace",
      infrastructureClass: "namespace",
      reason:
        "Establish the Ory namespace as an explicit lifecycle boundary before identity dependencies.",
      namespace,
      configuration: { name: namespace },
      ownership: "application",
      deletion,
    });
    nodes.unshift(namespaceNode);
    edges.push(
      ...nodes
        .filter((node) => node.id !== namespaceNode.id)
        .map((node) => ({
          from: namespaceNode.id,
          to: node.id,
          relationship: "requiresReady" as const,
        })),
    );
  }
  return {
    nodes,
    edges,
  };
}

function harborObjectStorageDependency(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
  installation: DeploymentJsonObject,
  spec: DeploymentJsonObject,
  consumerId: string,
): ProviderDirectContribution {
  const storage = optionalObject(installation.objectStorage);
  if (!storage) return { nodes: [], edges: [] };
  const dependencies = provider.config?.assemblyDependencies;
  const dependency = Array.isArray(dependencies)
    ? dependencies.map(optionalObject).find(entry => entry?.slot === 'objectStorage')
    : undefined;
  const implementationId = requiredString(dependency?.implementationId, 'Harbor object-storage dependency identity');
  const selected = context.graph.nodes.filter((node): node is ApplicationProviderNode =>
    node.kind === 'provider' && node.interface === 'ObjectStorage'
    && optionalObject(node.config?.assemblyBinding)?.implementationId === implementationId);
  if (selected.length !== 1) {
    throw new Error(`Harbor installation ${provider.id} requires exactly one selected ObjectStorage dependency; found ${selected.length}.`);
  }
  const source = selected[0]!;
  const selectedStorage = nestedObject(source.config, 'objectStorage');
  if (!selectedStorage || digestApplicationDeploymentValue(selectedStorage) !== digestApplicationDeploymentValue(storage)) {
    throw new Error(`Harbor installation ${provider.id} object storage differs from its exact selected dependency.`);
  }
  const provisioning = requiredObject(storage.provisioning, 'Harbor Rook provisioning');
  if (storage.kind !== 's3' || storage.ownership !== 'direct-provisioned'
    || storage.enabled === false || provisioning.enabled === false || provisioning.kind === 'local-s3') {
    throw new Error(`Harbor installation ${provider.id} requires an enabled Rook ObjectBucketClaim dependency.`);
  }
  const connection = requiredObject(spec.storage, 'Harbor S3 connection');
  if (connection.bucket !== storage.bucket || connection.region !== storage.region
    || connection.regionEndpoint !== storage.endpoint) {
    throw new Error(`Harbor installation ${provider.id} S3 connection must match its selected ObjectStorage dependency.`);
  }
  const values = optionalObject(spec.values);
  const persistence = optionalObject(values?.persistence);
  const imageStorage = optionalObject(persistence?.imageChartStorage);
  const overrides = optionalObject(imageStorage?.s3);
  const protectedStorage = [
    [persistence?.enabled, true], [imageStorage?.type, 's3'],
    [imageStorage?.caBundleSecretName, connection.caBundleSecretName],
    [imageStorage?.disableredirect, connection.disableRedirect ?? true],
    [overrides?.existingSecret, connection.existingSecret],
    [overrides?.bucket, connection.bucket], [overrides?.region, connection.region],
    [overrides?.regionendpoint, connection.regionEndpoint],
    [overrides?.secure, connection.secure ?? true],
    [overrides?.skipverify, connection.skipVerify ?? false], [overrides?.v4auth, true],
    [overrides?.rootdirectory, connection.rootDirectory],
    [overrides?.accesskey, undefined], [overrides?.secretkey, undefined],
  ];
  const invalidShape = [
    [spec.values, values], [values?.persistence, persistence],
    [persistence?.imageChartStorage, imageStorage], [imageStorage?.s3, overrides],
  ].some(([value, object]) => value !== undefined && !object);
  if (invalidShape || protectedStorage.some(([override, expected]) => override !== undefined && override !== expected)) {
    throw new Error(`Harbor installation ${provider.id} chart values cannot redirect its selected ObjectStorage connection or credential authority.`);
  }
  const credentials = requiredObject(storage.credentialsSecret, 'Harbor Rook source credentials');
  const namespace = requiredString(credentials.namespace, 'Harbor Rook source namespace');
  const claimName = requiredString(credentials.name, 'Harbor Rook source credential Secret');
  const plannedClaimName = optionalString(provisioning.claimName)
    ?? optionalString(storage.name) ?? requiredString(storage.bucket, 'Harbor Rook bucket');
  if (claimName !== plannedClaimName || credentials.apiVersion !== 'v1' || credentials.kind !== 'Secret') {
    throw new Error(`Harbor installation ${provider.id} must use the credential Secret of its exact selected ObjectBucketClaim.`);
  }
  const projection = directNode({
    id: `direct.${provider.id}.harbor-storage-credentials`, provider, context,
    compositionId: 'harbor-rook-s3-credentials', infrastructureClass: 'storage',
    reason: 'Project the selected Rook OBC credentials into the official Harbor S3 Secret before the installation.',
    namespace: optionalString(spec.namespace) ?? 'harbor-system',
    configuration: {
      name: requiredString(connection.existingSecret, 'Harbor storage credential Secret'),
      namespace: optionalString(spec.namespace) ?? 'harbor-system',
      source: { namespace, claimName },
    },
    ownership: 'application', deletion: 'retain',
  });
  return { nodes: [projection], edges: [
    { from: `direct.${source.id}.claim`, to: projection.id, relationship: 'requiresReady' },
    { from: projection.id, to: consumerId, relationship: 'requiresReady' },
  ] };
}

function harborGeneratedCredentialNodes(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
  spec: DeploymentJsonObject,
  consumerId: string,
): readonly ApplicationExternalProviderDeploymentNode[] {
  const namespace = optionalString(spec.namespace) ?? 'harbor-system';
  const admin = requiredObject(spec.adminPasswordSecret, 'Harbor administrator Secret');
  const components = requiredObject(spec.componentSecrets, 'Harbor component Secrets');
  const random: DeploymentJsonObject = { kind: 'random', bytes: 32, encoding: 'base64url' };
  const protocolKey: DeploymentJsonObject = { kind: 'fixedLengthKey', characters: 16 };
  const definitions: readonly { readonly name: string; readonly values: DeploymentJsonObject }[] = [
    { name: requiredString(admin.name, 'Harbor administrator Secret name'),
      values: { [optionalString(admin.key) ?? 'HARBOR_ADMIN_PASSWORD']: random } },
    { name: requiredString(components.encryptionKey, 'Harbor encryption Secret name'),
      values: { secretKey: protocolKey } },
    { name: requiredString(components.core, 'Harbor core Secret name'), values: { secret: protocolKey } },
    { name: requiredString(components.jobservice, 'Harbor jobservice Secret name'),
      values: { JOBSERVICE_SECRET: protocolKey } },
    { name: requiredString(components.registry, 'Harbor registry Secret name'),
      values: { REGISTRY_HTTP_SECRET: protocolKey } },
    { name: requiredString(components.registryCredentials, 'Harbor registry credential Secret name'),
      values: {
        REGISTRY_PASSWD: random,
        REGISTRY_HTPASSWD: { kind: 'htpasswd', username: 'harbor_registry_user',
          passwordKey: 'REGISTRY_PASSWD', rounds: 12 },
      } },
    ...(optionalString(components.xsrf) ? [{ name: requiredString(components.xsrf, 'Harbor XSRF Secret name'),
      values: { CSRF_KEY: { ...random, characters: 32 } } }] : []),
  ];
  // TypeKro's local chart-values escape hatch cannot redirect credentials
  // that this selected binding explicitly owns.
  const values = optionalObject(spec.values);
  const coreValues = optionalObject(values?.core);
  const jobserviceValues = optionalObject(values?.jobservice);
  const registryValues = optionalObject(values?.registry);
  const registryCredentials = optionalObject(registryValues?.credentials);
  const protectedValues = [
    [values?.existingSecretAdminPassword, admin.name],
    [values?.existingSecretAdminPasswordKey, optionalString(admin.key) ?? 'HARBOR_ADMIN_PASSWORD'],
    [values?.existingSecretSecretKey, components.encryptionKey],
    [coreValues?.existingSecret, components.core],
    [coreValues?.existingXsrfSecret, components.xsrf],
    [jobserviceValues?.existingSecret, components.jobservice],
    [jobserviceValues?.existingSecretKey, 'JOBSERVICE_SECRET'],
    [registryValues?.existingSecret, components.registry],
    [registryValues?.existingSecretKey, 'REGISTRY_HTTP_SECRET'],
    [registryCredentials?.existingSecret, components.registryCredentials],
    [registryCredentials?.username, 'harbor_registry_user'],
  ];
  const invalidShape = [
    [spec.values, values], [values?.core, coreValues], [values?.jobservice, jobserviceValues],
    [values?.registry, registryValues], [registryValues?.credentials, registryCredentials],
  ].some(([value, object]) => value !== undefined && !object);
  if (invalidShape || protectedValues.some(([override, expected]) => override !== undefined && override !== expected)) {
    throw new Error(`Harbor installation ${provider.id} chart values cannot redirect generated credential references, keys or registry username.`);
  }
  const injectedNames = [
    optionalObject(spec.storage)?.existingSecret,
    optionalObject(spec.database)?.existingSecret,
    optionalObject(spec.cache)?.existingSecret,
    optionalObject(optionalObject(spec.exposure)?.tls)?.secretName,
    optionalObject(spec.certificate)?.secretName,
  ].filter((name): name is string => typeof name === 'string' && name.length > 0);
  const merged = new Map<string, DeploymentJsonObject>();
  for (const definition of definitions) {
    if (injectedNames.includes(definition.name)) {
      throw new Error(`Harbor generated credential Secret ${namespace}/${definition.name} collides with an injected infrastructure Secret.`);
    }
    const previous: Record<string, DeploymentJsonValue> = { ...merged.get(definition.name) };
    for (const [key, contract] of Object.entries(definition.values)) {
      if (previous[key] !== undefined
        && digestApplicationDeploymentValue(previous[key]) !== digestApplicationDeploymentValue(contract)) {
        throw new Error(`Harbor generated credential Secret ${namespace}/${definition.name} has conflicting key ${key}.`);
      }
      previous[key] = contract;
    }
    merged.set(definition.name, previous);
  }
  return [...merged.entries()].map(([name, values]) => generatedSecretProviderNode({
    id: `external.${provider.id}.harbor-credential.${name}`, provider, context, namespace, name,
    values, consumers: [consumerId], deletion: 'retain',
  }));
}

function generatedSecretProviderNode(options: {
  readonly id: string;
  readonly provider: ApplicationProviderNode;
  readonly context: ApplicationDeploymentPlanningContext;
  readonly namespace: string;
  readonly name: string;
  readonly secretType?: "Opaque" | "kubernetes.io/basic-auth";
  readonly values: DeploymentJsonObject;
  readonly consumers: readonly string[];
  /** Exact subset mounted into semantic application runtimes. */
  readonly runtimeKeys?: readonly string[];
  readonly deletion: "delete" | "retain";
  /** See ApplicationGeneratedSecretRetention. Omitted means regenerable. */
  readonly retention?: ApplicationGeneratedSecretRetention;
}): ApplicationExternalProviderDeploymentNode {
  const configuration = {
    namespace: options.namespace,
    name: options.name,
    ...(options.secretType ? { secretType: options.secretType } : {}),
    values: options.values,
    consumers: [...options.consumers],
    ...(options.runtimeKeys ? { runtimeKeys: [...options.runtimeKeys].sort() } : {}),
    ...(options.retention === "retained" ? { retention: "retained" as const } : {}),
  };
  return {
    id: options.id,
    kind: "externalProvider",
    contractVersion: 1,
    source: { semanticNodeId: options.provider.id },
    provider: {
      interface: "Secret",
      implementation: "alchemy-kubernetes-generated-secret",
      version: "1",
    },
    scope: {
      connectionDigest: options.context.connection.digest,
      namespace: options.namespace,
    },
    capabilities: { strategies: ["direct", "kro"], alchemy: true },
    configurationDigest: digestApplicationDeploymentValue(configuration),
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
      deletion: options.deletion,
      adoption: "createOrAdoptExact",
    },
    spec: {
      resourceType: "kubernetesGeneratedSecret",
      controller: "archimancy-alchemy-kubernetes-generated-secret/v1",
      referenceMode: "staticIdentity",
      configuration,
    },
  };
}

function directNode(options: {
  readonly id: string;
  readonly provider: ApplicationProviderNode;
  readonly context: ApplicationDeploymentPlanningContext;
  readonly compositionId: string;
  readonly reason: string;
  readonly namespace: string;
  readonly configuration: DeploymentJsonObject;
  readonly compatibility?: DeploymentJsonObject;
  readonly ownership: "application" | "shared";
  readonly deletion: "delete" | "retain";
  readonly infrastructureClass:
    | "namespace" | "api-prerequisite" | "controller" | "network"
    | "ingress" | "storage" | "registry" | "identity" | "database"
    | "queue" | "cache" | "observability";
}): ApplicationKubernetesDirectDeploymentNode {
  return {
    id: options.id,
    kind: "kubernetesDirect",
    contractVersion: 1,
    source: { semanticNodeId: options.provider.id },
    provider: {
      interface: options.provider.interface,
      implementation: options.compositionId,
      version: "1",
    },
    scope: {
      connectionDigest: options.context.connection.digest,
      namespace: options.namespace,
    },
    capabilities: { strategies: ["direct", "kro"], alchemy: true },
    configurationDigest: digestApplicationDeploymentValue(
      options.configuration,
    ),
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
      ownership: options.ownership,
      deletion: options.deletion,
      adoption: "createOrAdoptExact",
    },
    infrastructure: {
      apiVersion: "archimancy.infrastructureSemantics/v1alpha1",
      scope: "cluster",
      class: options.infrastructureClass,
      compatibility: options.compatibility ?? options.configuration,
    },
    spec: {
      compositionId: options.compositionId,
      reason: options.reason,
      configuration: options.configuration,
    },
  };
}

/** @internal One selected-provider CNPG spec for direct and root TypeKro lifecycles. */
export function postgresClusterSpec(
  provider: DeploymentJsonObject,
  database: string,
): DeploymentJsonObject {
  const storage = optionalObject(provider.storage);
  const resources = optionalObject(provider.resources);
  const backup = optionalObject(provider.backup);
  const maxConnections = postgresConnectionCapacity(provider.maxConnections);
  return compactJson({
    instances: optionalInteger(provider.instances) ?? 1,
    storage: {
      size: optionalString(storage?.size) ?? "1Gi",
      ...(optionalString(storage?.storageClassName)
        ? { storageClass: optionalString(storage?.storageClassName) }
        : {}),
    },
    ...(resources ? { resources } : {}),
    ...(maxConnections === undefined ? {} : { postgresql: { parameters: { max_connections: String(maxConnections) } } }),
    bootstrap: { initdb: { database, owner: "app" } },
    ...(backup && backup.enabled !== false
      ? { backup: postgresBackupSpec(backup) }
      : {}),
  });
}

function postgresBackupSpec(backup: DeploymentJsonObject): DeploymentJsonObject {
  const destination = requiredObject(
    backup.destination,
    "Postgres backup destination",
  );
  const common = {
    retentionPolicy: requiredString(
      backup.retentionPolicy,
      "Postgres backup retentionPolicy",
    ),
    target: backup.target === "primary" ? "primary" : "prefer-standby",
  };
  if (destination.kind === "volume-snapshot") {
    return compactJson({
      ...common,
      volumeSnapshot: {
        ...(optionalString(destination.className)
          ? { className: optionalString(destination.className) }
          : {}),
        online: destination.online !== false,
      },
    });
  }
  if (destination.kind !== "s3") {
    throw new Error("Postgres backup destination must be volume-snapshot or s3.");
  }
  const secret = requiredObject(
    destination.credentialsSecret,
    "Postgres S3 backup credentials Secret",
  );
  const name = requiredString(
    secret.name,
    "Postgres S3 backup credentials Secret name",
  );
  return compactJson({
    ...common,
    barmanObjectStore: {
      destinationPath: requiredString(
        destination.destinationPath,
        "Postgres S3 backup destinationPath",
      ),
      ...(optionalString(destination.endpoint)
        ? { endpointURL: optionalString(destination.endpoint) }
        : {}),
      s3Credentials: {
        accessKeyId: {
          name,
          key: optionalString(destination.accessKeyIdKey) ?? "AWS_ACCESS_KEY_ID",
        },
        secretAccessKey: {
          name,
          key:
            optionalString(destination.secretAccessKeyKey) ??
            "AWS_SECRET_ACCESS_KEY",
        },
        ...(optionalString(destination.regionKey)
          ? {
              region: {
                name,
                key: optionalString(destination.regionKey),
              },
            }
          : {}),
      },
      data: { compression: barmanCompression(backup.dataCompression, "dataCompression"), jobs: 2, immediateCheckpoint: true },
      wal: { compression: barmanCompression(backup.walCompression, "walCompression"), maxParallel: 2 },
    },
  });
}

function barmanCompression(value: unknown, field: string): "gzip" | "zstd" {
  if (value === undefined) return "gzip";
  if (value === "gzip" || value === "zstd") return value;
  throw new Error(`Postgres backup ${field} ${JSON.stringify(value)} must be 'gzip' or 'zstd'.`);
}

function applicationNamespace(
  context: ApplicationDeploymentPlanningContext,
): string {
  return (
    context.graph.metadata.namespace ??
    optionalString(context.installationSpec.name) ??
    "default"
  );
}

function nestedObject(
  value: DeploymentJsonObject | undefined,
  key: string,
): DeploymentJsonObject | undefined {
  return optionalObject(value?.[key]);
}

// typecast-boundary: the runtime object/array guard narrows an unknown
// provider value to the deployment JSON object boundary.
function optionalObject(value: unknown): DeploymentJsonObject | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as DeploymentJsonObject)
    : undefined;
}

function requiredObject(value: unknown, label: string): DeploymentJsonObject {
  const result = optionalObject(value);
  if (!result) throw new Error(`${label} must be an object.`);
  return result;
}

function optionalString(value: unknown): string | undefined {
  return typeof value === "string" && value.trim() ? value : undefined;
}

function requiredString(value: unknown, label: string): string {
  const result = optionalString(value);
  if (!result) throw new Error(`${label} must be a non-empty string.`);
  return result;
}

function optionalInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isInteger(value)
    ? value
    : undefined;
}

function requiredInteger(value: unknown, label: string): number {
  const result = optionalInteger(value);
  if (result === undefined) throw new Error(`${label} must be an integer.`);
  return result;
}

function requiredArray(value: unknown, label: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new Error(`${label} must be an array.`);
  return value;
}

function safeProviderNodeId(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9.-]+/gu, "-")
    .replace(/^-+|-+$/gu, "");
}

function boundedProviderName(value: string, maximumLength: number): string {
  if (value.length <= maximumLength) return value;
  const digest = digestApplicationDeploymentValue(value)
    .slice("sha256:".length, "sha256:".length + 8);
  const prefix = value
    .slice(0, maximumLength - digest.length - 1)
    .replace(/[.-]+$/gu, "");
  if (!prefix) {
    throw new Error(`Provider name ${JSON.stringify(value)} cannot be bounded to ${maximumLength} characters.`);
  }
  return `${prefix}-${digest}`;
}

function compactJson(
  value: Readonly<Record<string, unknown>>,
): DeploymentJsonObject {
  return Object.fromEntries(
    Object.entries(value)
      .filter((entry) => entry[1] !== undefined)
      .map(([key, candidate]) => [key, deploymentJsonValue(candidate, key)]),
  );
}

// typecast-boundary: every nested candidate is recursively validated before
// an object is accepted as portable deployment JSON.
function deploymentJsonValue(
  value: unknown,
  path: string,
): DeploymentJsonValue {
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "number" ||
    typeof value === "boolean"
  ) {
    if (typeof value === "number" && !Number.isFinite(value)) {
      throw new Error(`${path} must be a finite JSON number.`);
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((candidate, index) =>
      deploymentJsonValue(candidate, `${path}[${index}]`),
    );
  }
  if (value && typeof value === "object") {
    return compactJson(value as Readonly<Record<string, unknown>>);
  }
  throw new Error(`${path} is not portable deployment JSON.`);
}

function managedHarborNodes(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
): readonly ApplicationExternalProviderDeploymentNode[] {
  const registry = provider.config?.containerRegistry;
  if (
    !registry ||
    typeof registry !== "object" ||
    Array.isArray(registry) ||
    Reflect.get(registry, "kind") !== "harbor-container-registry"
  ) {
    return [];
  }
  const management = Reflect.get(registry, "management");
  if (!management || typeof management !== "object" || Array.isArray(management)) {
    return [];
  }
  const secretNamespace = Reflect.get(management, "secretNamespace");
  const projectLifecycle = Reflect.get(management, "projectLifecycle");
  const deletionPolicy =
    projectLifecycle &&
    typeof projectLifecycle === "object" &&
    Reflect.get(projectLifecycle, "deletionPolicy") === "delete"
      ? "delete"
      : "retain";
  if (typeof secretNamespace !== "string" || !secretNamespace.trim()) {
    throw new Error(
      `Managed Harbor provider ${provider.id} requires a concrete management.secretNamespace after installation resolution.`,
    );
  }
  // typecast: ApplicationGraph provider configuration has already crossed the
  // typecast: JSON graph boundary; the compiler preserves it without interpretation.
  const configuration = registry as DeploymentJsonObject;
  return [
    {
      id: `external.${provider.id}.harbor-project`,
      kind: "externalProvider",
      contractVersion: 1,
      source: { semanticNodeId: provider.id },
      provider: {
        interface: "ContainerRegistry",
        implementation: "typekro-harbor-project",
        version: "1",
      },
      scope: {
        connectionDigest: context.connection.digest,
        namespace: secretNamespace,
      },
      capabilities: {
        strategies: ["direct", "kro"],
        alchemy: true,
      },
      configurationDigest: digestApplicationDeploymentValue(configuration),
      inputs: {},
      outputs: [
        {
          name: "ready",
          type: "boolean",
          sensitivity: "public",
          persistence: "state",
        },
        {
          name: "project",
          type: "string",
          sensitivity: "public",
          persistence: "state",
        },
      ],
      lifecycle: {
        ownership: "application",
        deletion: deletionPolicy,
        adoption: "createOrAdoptExact",
      },
      spec: {
        resourceType: "harborProject",
        controller: "typekro-harbor",
        configuration,
      },
    },
  ];
}

function providerFragment(
  provider: ApplicationProviderNode,
  context: ApplicationDeploymentPlanningContext,
  execution: ApplicationProviderExecution,
): ApplicationTypeKroFragmentDescriptor {
  return {
    id: `provider:${provider.id}`,
    sourceNodeId: provider.id,
    providerInterface: provider.interface,
    providerImplementation: provider.implementation,
    contributorVersion: 1,
    execution,
    profile: context.profile,
    configuration: provider.config ?? {},
  };
}
