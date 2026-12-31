import {
  type ApplicationExternalProviderDeploymentNode,
  digestApplicationDeploymentValue,
} from '@archimancy/deployment-contract';
import {
  isLocalJsonObject,
  isLocalSha256Digest,
} from './local-contribution-guards.js';
import type { ApplicationImplementationPhysicalContributor } from './implementation-contributions.js';
import type { ApplicationDeploymentContribution } from './types.js';

export const kubernetesJobRuntimeContributorId = '@archimancy/deployment-compiler/providers/job-runtime-kubernetes';
export const kubernetesJobRuntimeRbacVerbs = Object.freeze(['create', 'get', 'delete'] as const);

const dnsLabel = /^[a-z0-9][a-z0-9-]{0,62}$/u;
const immutableImageDigestPattern = /^[^\s@]+@sha256:[0-9a-f]{64}$/u;
const bareSha256DigestPattern = /^sha256:[0-9a-f]{64}$/u;

function stripContainerImageTag(image: string): string {
  const withoutDigest = image.split('@')[0] ?? image;
  const lastSlash = withoutDigest.lastIndexOf('/');
  const lastColon = withoutDigest.lastIndexOf(':');
  return lastColon > lastSlash ? withoutDigest.slice(0, lastColon) : withoutDigest;
}

/**
 * Resolves a container image reference to an immutable `@sha256:<64-hex>` ref
 * using an optional build-time digest map. Fails closed on unpinned tags when
 * no valid digest is supplied, and rejects conflicting digest entries.
 */
export function resolvePinnedContainerImageDigest(
  image: string,
  label: string,
  resolvedDigests?: Readonly<Record<string, string>>,
): string {
  if (typeof image !== 'string' || !image.trim()) {
    throw new Error(`KUBERNETES_JOB_RUNTIME_IMAGE_DIGEST_REQUIRED: ${label} must be a non-empty image reference pinned by @sha256 digest.`);
  }
  const trimmed = image.trim();
  if (immutableImageDigestPattern.test(trimmed)) {
    if (resolvedDigests && Object.hasOwn(resolvedDigests, trimmed)) {
      const override = resolvedDigests[trimmed];
      if (override !== undefined) {
        const normalized = override.trim();
        const expectedRepository = stripContainerImageTag(trimmed);
        const expectedDigest = trimmed.split('@')[1];
        const isFullRef = immutableImageDigestPattern.test(normalized);
        const overrideDigest = bareSha256DigestPattern.test(normalized)
          ? normalized
          : isFullRef
            ? normalized.split('@')[1]
            : undefined;
        const overrideRepository = isFullRef ? stripContainerImageTag(normalized) : expectedRepository;
        if (overrideDigest === undefined || overrideDigest !== expectedDigest || overrideRepository !== expectedRepository) {
          throw new Error(`KUBERNETES_JOB_RUNTIME_IMAGE_DIGEST_CONFLICT: ${label} (${JSON.stringify(trimmed)}) conflicts with resolvedImageDigests entry ${JSON.stringify(override)}.`);
        }
      }
    }
    return trimmed;
  }
  const resolved = resolvedDigests && Object.hasOwn(resolvedDigests, trimmed)
    ? resolvedDigests[trimmed]
    : undefined;
  if (resolved === undefined) {
    return assertImmutableContainerImageDigest(trimmed, label);
  }
  const normalized = resolved.trim();
  const repository = stripContainerImageTag(trimmed);
  if (!repository || /\s/u.test(repository)) {
    return assertImmutableContainerImageDigest(trimmed, label);
  }
  if (bareSha256DigestPattern.test(normalized)) {
    return assertImmutableContainerImageDigest(`${repository}@${normalized}`, label);
  }
  if (immutableImageDigestPattern.test(normalized)) {
    const resolvedRepository = stripContainerImageTag(normalized);
    if (resolvedRepository !== repository) {
      throw new Error(`KUBERNETES_JOB_RUNTIME_IMAGE_DIGEST_CONFLICT: ${label} (${JSON.stringify(trimmed)}) resolved to different repository ${JSON.stringify(normalized)}.`);
    }
    return normalized;
  }
  throw new Error(`KUBERNETES_JOB_RUNTIME_IMAGE_DIGEST_REQUIRED: resolved digest for ${label} (${JSON.stringify(trimmed)}) must be sha256:<64-hex> or a matching @sha256:<64-hex> reference; got ${JSON.stringify(resolved)}.`);
}

export interface ApplicationKubernetesJobRuntimeAllocation {
  readonly implementationId: string;
  readonly configurationDigest: string;
  readonly namespace: string;
  readonly name: string;
  /** Submitter ServiceAccount bound to the namespaced `batch/v1` `jobs` Role. */
  readonly serviceAccountName: string;
  /**
   * Unprivileged, tokenless ServiceAccount assigned to spawned Job worker pods
   * (`automountServiceAccountToken: false`, zero RoleBindings). Must differ from
   * `serviceAccountName`; defaults to a distinct derived DNS label.
   */
  readonly jobServiceAccountName?: string;
  /** Immutable container image reference pinned by `@sha256:<64 hex>` digest. */
  readonly image: string;
  /** Optional `ttlSecondsAfterFinished` projected into the runtime environment. */
  readonly ttlSecondsAfterFinished?: number;
}

/** Derives a distinct, DNS-label-safe worker pod ServiceAccount name from the submitter ServiceAccount. */
export function defaultKubernetesJobPodServiceAccountName(submitterServiceAccount: string): string {
  if (!dnsLabel.test(submitterServiceAccount)) {
    throw new Error('KUBERNETES_JOB_RUNTIME_ALLOCATION_INVALID');
  }
  for (const suffix of ['-worker', '-pod'] as const) {
    const base = submitterServiceAccount.slice(0, 63 - suffix.length).replace(/-+$/u, '');
    const candidate = `${base}${suffix}`;
    if (candidate !== submitterServiceAccount && dnsLabel.test(candidate)) {
      return candidate;
    }
  }
  throw new Error('KUBERNETES_JOB_RUNTIME_ALLOCATION_INVALID: unable to derive distinct jobServiceAccountName.');
}

function resolveJobServiceAccountName(serviceAccountName: string, jobServiceAccountName?: string): string {
  const resolved = jobServiceAccountName ?? defaultKubernetesJobPodServiceAccountName(serviceAccountName);
  if (!dnsLabel.test(resolved)) {
    throw new Error('KUBERNETES_JOB_RUNTIME_ALLOCATION_INVALID');
  }
  if (resolved === serviceAccountName) {
    throw new Error('KUBERNETES_JOB_RUNTIME_ALLOCATION_INVALID: jobServiceAccountName must differ from submitter serviceAccountName.');
  }
  return resolved;
}

export interface KubernetesJobRuntimeRbacRule {
  readonly apiGroups: readonly ['batch'];
  readonly resources: readonly ['jobs'];
  readonly verbs: readonly ('create' | 'get' | 'delete')[];
}

/** Least-privilege namespaced RBAC rules matching `@archimancy/runtime-kubernetes/job-runtime`. */
export function applicationKubernetesJobRuntimeRbacRules(): readonly KubernetesJobRuntimeRbacRule[] {
  return Object.freeze([
    Object.freeze({
      apiGroups: Object.freeze(['batch'] as const),
      resources: Object.freeze(['jobs'] as const),
      verbs: Object.freeze([...kubernetesJobRuntimeRbacVerbs]),
    }),
  ]);
}

/** Rejects mutable tags or missing digests for finite Kubernetes Job images. */
export function assertImmutableContainerImageDigest(image: string, label: string): string {
  if (typeof image !== 'string' || !image.trim()) {
    throw new Error(`KUBERNETES_JOB_RUNTIME_IMAGE_DIGEST_REQUIRED: ${label} must be a non-empty image reference pinned by @sha256 digest.`);
  }
  const trimmed = image.trim();
  if (!immutableImageDigestPattern.test(trimmed)) {
    throw new Error(`KUBERNETES_JOB_RUNTIME_IMAGE_DIGEST_REQUIRED: ${label} (${JSON.stringify(trimmed)}) must be pinned by an immutable @sha256:<64-hex> digest.`);
  }
  return trimmed;
}

/** Projects the immutable runtime environment consumed by the Kubernetes Job controller/adapter. */
export function applicationKubernetesJobRuntimeEnvironment(
  allocation: Pick<ApplicationKubernetesJobRuntimeAllocation, 'namespace' | 'image' | 'ttlSecondsAfterFinished'> & {
    readonly jobServiceAccountName: string;
    readonly serviceAccountName?: string;
  },
): Readonly<Record<string, string>> {
  if (!dnsLabel.test(allocation.namespace) || !dnsLabel.test(allocation.jobServiceAccountName)) {
    throw new Error('KUBERNETES_JOB_RUNTIME_ALLOCATION_INVALID');
  }
  if (allocation.serviceAccountName !== undefined && allocation.serviceAccountName === allocation.jobServiceAccountName) {
    throw new Error('KUBERNETES_JOB_RUNTIME_ALLOCATION_INVALID: jobServiceAccountName must differ from submitter serviceAccountName.');
  }
  const image = assertImmutableContainerImageDigest(allocation.image, 'JobRuntime.kubernetes image');
  if (
    allocation.ttlSecondsAfterFinished !== undefined
    && (!Number.isSafeInteger(allocation.ttlSecondsAfterFinished) || allocation.ttlSecondsAfterFinished < 0)
  ) {
    throw new Error('KUBERNETES_JOB_RUNTIME_ALLOCATION_INVALID');
  }
  return Object.freeze({
    ARCHIMANCY_JOB_RUNTIME_NAMESPACE: allocation.namespace,
    ARCHIMANCY_JOB_RUNTIME_IMAGE: image,
    ARCHIMANCY_JOB_RUNTIME_SERVICE_ACCOUNT: allocation.jobServiceAccountName,
    ...(allocation.ttlSecondsAfterFinished !== undefined
      ? { ARCHIMANCY_JOB_RUNTIME_TTL_SECONDS: String(allocation.ttlSecondsAfterFinished) }
      : {}),
  });
}

function assertAllocation(allocation: ApplicationKubernetesJobRuntimeAllocation): void {
  if (
    !allocation.implementationId
    || !isLocalSha256Digest(allocation.configurationDigest)
    || !dnsLabel.test(allocation.namespace)
    || !dnsLabel.test(allocation.name)
    || !dnsLabel.test(allocation.serviceAccountName)
  ) {
    throw new Error('KUBERNETES_JOB_RUNTIME_ALLOCATION_INVALID');
  }
  resolveJobServiceAccountName(allocation.serviceAccountName, allocation.jobServiceAccountName);
  assertImmutableContainerImageDigest(allocation.image, 'JobRuntime.kubernetes image');
  if (
    allocation.ttlSecondsAfterFinished !== undefined
    && (!Number.isSafeInteger(allocation.ttlSecondsAfterFinished) || allocation.ttlSecondsAfterFinished < 0)
  ) {
    throw new Error('KUBERNETES_JOB_RUNTIME_ALLOCATION_INVALID');
  }
}

/**
 * Pure deployment contribution for `JobRuntime.kubernetes`: provisions a
 * submitter ServiceAccount bound to a least-privilege namespaced Role and
 * RoleBinding granting `batch/v1` `jobs` `create`/`get`/`delete`, plus a
 * separate unprivileged, tokenless worker pod ServiceAccount
 * (`automountServiceAccountToken: false`, zero RoleBindings).
 */
export function applicationKubernetesJobRuntimeResourcePlan(
  allocation: ApplicationKubernetesJobRuntimeAllocation,
): ApplicationDeploymentContribution {
  assertAllocation(allocation);
  const { implementationId, namespace, name, serviceAccountName } = allocation;
  const jobServiceAccountName = resolveJobServiceAccountName(serviceAccountName, allocation.jobServiceAccountName);
  const image = assertImmutableContainerImageDigest(allocation.image, 'JobRuntime.kubernetes image');
  const provider = { interface: 'JobRuntime', implementation: 'kubernetes-job-runtime', version: '1' } as const;
  const scope = {
    connectionDigest: allocation.configurationDigest,
    namespace,
  };
  const labels = {
    'app.kubernetes.io/name': name,
    'app.kubernetes.io/component': 'job-runtime',
    'app.kubernetes.io/managed-by': 'archimancy',
  };
  const rbacRules = applicationKubernetesJobRuntimeRbacRules().map(({ apiGroups, resources, verbs }) => ({
    apiGroups: [...apiGroups],
    resources: [...resources],
    verbs: [...verbs],
  }));
  const makeNode = (
    suffix: string,
    resourceType: string,
    configuration: { readonly [key: string]: unknown },
  ): ApplicationExternalProviderDeploymentNode => ({
    id: `${implementationId}.${suffix}`,
    kind: 'externalProvider',
    contractVersion: 1,
    source: {},
    provider,
    scope,
    capabilities: { strategies: ['direct'], alchemy: true },
    // typecast: configuration is built strictly from plain JSON values (labels, strings, string arrays).
    configurationDigest: digestApplicationDeploymentValue(configuration as never),
    inputs: {},
    outputs: [{ name: 'name', type: 'string', sensitivity: 'public', persistence: 'state' }],
    lifecycle: { ownership: 'application', deletion: 'delete', adoption: 'createOrAdoptExact' },
    spec: {
      resourceType,
      controller: 'kubernetes/rbac',
      // typecast: configuration is built strictly from plain JSON values (labels, strings, string arrays).
      configuration: configuration as never,
    },
  });
  const serviceAccountNode = makeNode('service-account', 'kubernetes/v1/ServiceAccount', {
    apiVersion: 'v1',
    kind: 'ServiceAccount',
    metadata: { name: serviceAccountName, namespace, labels },
  });
  const jobServiceAccountNode = makeNode('job-service-account', 'kubernetes/v1/ServiceAccount', {
    apiVersion: 'v1',
    kind: 'ServiceAccount',
    automountServiceAccountToken: false,
    metadata: { name: jobServiceAccountName, namespace, labels },
  });
  const roleNode = makeNode('role', 'kubernetes/rbac.authorization.k8s.io/v1/Role', {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind: 'Role',
    metadata: {
      name,
      namespace,
      labels,
      annotations: { 'archimancy.com/job-runtime-image': image },
    },
    rules: rbacRules,
  });
  const roleBindingNode = makeNode('role-binding', 'kubernetes/rbac.authorization.k8s.io/v1/RoleBinding', {
    apiVersion: 'rbac.authorization.k8s.io/v1',
    kind: 'RoleBinding',
    metadata: { name, namespace, labels },
    roleRef: {
      apiGroup: 'rbac.authorization.k8s.io',
      kind: 'Role',
      name,
    },
    subjects: [{
      kind: 'ServiceAccount',
      name: serviceAccountName,
      namespace,
    }],
  });
  return {
    nodes: [serviceAccountNode, jobServiceAccountNode, roleNode, roleBindingNode],
    edges: [
      { from: serviceAccountNode.id, to: roleBindingNode.id, relationship: 'requiresReady' },
      { from: roleNode.id, to: roleBindingNode.id, relationship: 'requiresReady' },
    ],
    physicalClaims: [
      {
        nodeId: serviceAccountNode.id,
        connectionDigest: scope.connectionDigest,
        resourceType: 'kubernetes/v1/ServiceAccount',
        identity: `${namespace}/${serviceAccountName}`,
      },
      {
        nodeId: jobServiceAccountNode.id,
        connectionDigest: scope.connectionDigest,
        resourceType: 'kubernetes/v1/ServiceAccount',
        identity: `${namespace}/${jobServiceAccountName}`,
      },
      {
        nodeId: roleNode.id,
        connectionDigest: scope.connectionDigest,
        resourceType: 'kubernetes/rbac.authorization.k8s.io/v1/Role',
        identity: `${namespace}/${name}`,
      },
      {
        nodeId: roleBindingNode.id,
        connectionDigest: scope.connectionDigest,
        resourceType: 'kubernetes/rbac.authorization.k8s.io/v1/RoleBinding',
        identity: `${namespace}/${name}`,
      },
    ],
    compositionFragments: [],
  };
}

/**
 * Physical contributor registered under `@archimancy/deployment-compiler/providers/job-runtime-kubernetes`.
 */
export function applicationKubernetesJobRuntimeContributor(
  allocations: readonly ApplicationKubernetesJobRuntimeAllocation[],
): ApplicationImplementationPhysicalContributor {
  const captured = new Map<string, ApplicationKubernetesJobRuntimeAllocation>();
  for (const allocation of allocations) {
    const selected = Object.freeze({ ...allocation });
    assertAllocation(selected);
    if (captured.has(selected.implementationId)) {
      throw new Error('KUBERNETES_JOB_RUNTIME_ALLOCATION_DUPLICATE');
    }
    captured.set(selected.implementationId, selected);
  }
  return {
    id: kubernetesJobRuntimeContributorId,
    providers: [{ package: '@archimancy/archimancy', export: 'JobRuntime.kubernetes', version: '0.1.0' }],
    contribute(implementation) {
      const allocation = captured.get(implementation.id);
      const config = implementation.configuration;
      if (
        !allocation
        || allocation.configurationDigest !== implementation.identity.configurationDigest
        || implementation.lifecycle !== 'application'
        || implementation.readiness !== 'archimancy.job-runtime.kubernetes.readiness/v1alpha1'
        || implementation.runtimeAdapter !== '@archimancy/runtime-kubernetes/job-runtime'
        || !isLocalJsonObject(config)
        || config.kind !== 'kubernetes-job-runtime'
      ) {
        throw new Error('KUBERNETES_JOB_RUNTIME_SELECTED_BINDING_INVALID');
      }
      return applicationKubernetesJobRuntimeResourcePlan(allocation);
    },
  };
}
