import type {
  ApplicationDeploymentGraph,
  ApplicationDeploymentNode,
} from '@archimancy/deployment-contract';
import type {
  AdaptedTypeKroDeployment,
  TypeKroDeclarationGroup,
} from '@archimancy/deployment-typekro';

/**
 * Explicit 3-tier teardown mode for `archimancy destroy`.
 *
 * - `safe` (default): destroys stateless workloads and routes while preserving
 *   stateful/data resources (PVCs, databases, buckets, snapshots, namespaces)
 *   and refusing to delete retained data.
 * - `unsafe`: tears down application-owned stateful resources, PVCs, databases,
 *   and namespaces through framework/TypeKro reconciliation while still
 *   respecting shared and external infrastructure.
 * - `nuke`: attempts normal `unsafe` teardown first, then strips stuck
 *   finalizers on remaining application-owned objects and managed namespaces
 *   until clean removal. Never touches protected system, shared, or external
 *   resources.
 */
export type ApplicationTeardownMode = 'safe' | 'unsafe' | 'nuke';

export const DEFAULT_APPLICATION_TEARDOWN_MODE: ApplicationTeardownMode = 'safe';

export function parseApplicationTeardownMode(
  value: string | undefined,
): ApplicationTeardownMode {
  if (value === undefined) return DEFAULT_APPLICATION_TEARDOWN_MODE;
  if (value === 'safe' || value === 'unsafe' || value === 'nuke') return value;
  throw new Error(
    `INVALID_TEARDOWN_MODE: archimancy destroy --mode must be "safe", "unsafe", or "nuke", received ${JSON.stringify(value)}.`,
  );
}

/**
 * Require explicit operator acknowledgement before destroying retained stateful
 * resources, PVCs, databases, and namespaces in `--mode unsafe` or `--mode nuke`.
 */
export function assertUnsafeTeardownAcknowledged(
  mode: ApplicationTeardownMode,
  acknowledged: boolean,
): void {
  if ((mode === 'unsafe' || mode === 'nuke') && !acknowledged) {
    throw new Error(
      `UNSAFE_TEARDOWN_ACKNOWLEDGEMENT_REQUIRED: archimancy destroy --mode ${mode} deletes application-owned stateful data and PVCs. Re-run with --yes to acknowledge permanent data loss.`,
    );
  }
}

/** Patch payload enabling PVC deletion when tearing down a StatefulSet in `--mode unsafe`. */
export const UNSAFE_STATEFULSET_RETENTION_POLICY = Object.freeze({
  whenDeleted: 'Delete' as const,
  whenScaled: 'Delete' as const,
});

/** Patch payload allowing Rook-Ceph to destroy operator-managed data in `--mode unsafe`. */
export const UNSAFE_ROOK_CEPH_CLEANUP_POLICY = Object.freeze({
  confirmation: 'yes-really-destroy-data' as const,
});

/**
 * Kubernetes resource kinds whose deletion removes durable data or the
 * namespace boundary holding it. Preserved unconditionally in `--mode safe`.
 */
export const STATEFUL_KUBERNETES_RESOURCE_KINDS: ReadonlySet<string> = new Set([
  'Namespace',
  'PersistentVolume',
  'PersistentVolumeClaim',
  'Cluster',
  'Database',
  'ClickHouseInstallation',
  'ClickHouseKeeperInstallation',
  'CephCluster',
  'CephBlockPool',
  'CephFilesystem',
  'CephObjectStore',
  'ObjectBucket',
  'ObjectBucketClaim',
  'Bucket',
  'VolumeSnapshot',
  'VolumeSnapshotContent',
  'Backup',
  'ScheduledBackup',
]);

export function isStatefulKubernetesResourceKind(
  kind: string | undefined,
): boolean {
  return typeof kind === 'string' && STATEFUL_KUBERNETES_RESOURCE_KINDS.has(kind);
}

export interface TeardownDeclarationShape {
  readonly props?: {
    readonly resource?: {
      readonly kind?: unknown;
      readonly metadata?: {
        readonly name?: unknown;
        readonly namespace?: unknown;
      };
    };
  };
}

function isRetainedOrNonOwnedDirectNode(
  node: ApplicationDeploymentNode | undefined,
): boolean {
  if (node?.kind !== 'kubernetesDirect') return false;
  return (
    node.lifecycle.deletion === 'retain' ||
    node.lifecycle.ownership !== 'application'
  );
}

export function declarationIsRetainedInSafeTeardown(
  declaration: TeardownDeclarationShape,
  node?: ApplicationDeploymentNode,
): boolean {
  if (isRetainedOrNonOwnedDirectNode(node)) return true;
  if (
    node?.kind === 'kubernetesDirect' &&
    node.infrastructure?.class === 'namespace'
  ) {
    return true;
  }
  const kind = declaration.props?.resource?.kind;
  return isStatefulKubernetesResourceKind(
    typeof kind === 'string' ? kind : undefined,
  );
}

export function groupHasStatefulOrRetainedResources(
  group: Pick<TypeKroDeclarationGroup, 'declarations'>,
  node?: ApplicationDeploymentNode,
): boolean {
  if (isRetainedOrNonOwnedDirectNode(node)) return true;
  return (group.declarations ?? []).some((declaration) =>
    declarationIsRetainedInSafeTeardown(declaration, node),
  );
}

function formatDeclarationIdentity(
  declaration: TeardownDeclarationShape & { readonly id: string },
): string {
  const resource = declaration.props?.resource;
  const kind =
    typeof resource?.kind === 'string' ? resource.kind : 'Resource';
  const name =
    typeof resource?.metadata?.name === 'string'
      ? resource.metadata.name
      : declaration.id;
  const namespace =
    typeof resource?.metadata?.namespace === 'string'
      ? resource.metadata.namespace
      : undefined;
  return namespace ? `${kind}/${namespace}/${name}` : `${kind}/${name}`;
}

export interface ApplicationTeardownSummary {
  readonly mode: ApplicationTeardownMode;
  readonly deleted: readonly string[];
  readonly preserved: readonly string[];
}

export function summarizeApplicationTeardown(
  graph: ApplicationDeploymentGraph,
  adapted: Pick<AdaptedTypeKroDeployment, 'root' | 'direct'>,
  mode: ApplicationTeardownMode,
): ApplicationTeardownSummary {
  const deleted: string[] = [];
  const preserved: string[] = [];
  const nodesById = new Map(graph.nodes.map((node) => [node.id, node]));
  const groups = [adapted.root, ...adapted.direct];
  for (const group of groups) {
    const node = nodesById.get(group.deploymentNodeId);
    const alwaysRetained = isRetainedOrNonOwnedDirectNode(node);
    for (const declaration of group.declarations) {
      const label = formatDeclarationIdentity(declaration);
      if (
        alwaysRetained ||
        (mode === 'safe' &&
          declarationIsRetainedInSafeTeardown(declaration, node))
      ) {
        preserved.push(label);
      } else {
        deleted.push(label);
      }
    }
  }
  return {
    mode,
    deleted: [...new Set(deleted)].sort(),
    preserved: [...new Set(preserved)].sort(),
  };
}

/**
 * Shared control-plane and operator namespaces that `--mode nuke` must never
 * delete or strip finalizers from.
 */
export const PROTECTED_SYSTEM_NAMESPACES: ReadonlySet<string> = new Set([
  'default',
  'kube-system',
  'kube-public',
  'kube-node-lease',
  'flux-system',
  'kro-system',
  'cnpg-system',
  'cert-manager',
  'typekro-system',
  'typekro-singletons',
  'typekro-nack-system',
  'typekro-harbor-registry',
  'typekro-harbor-clients',
  'typekro-harbor-platform-control',
  'valkey-operator-system',
  'clickhouse-system',
  'opensearch-operator-system',
  'archimancy-rook-ceph',
  'archimancy-rook-ceph-operator',
  'archimancy-rook-platform-control',
]);

export function isProtectedSystemNamespace(name: string): boolean {
  const trimmed = name.trim();
  if (!trimmed) return true;
  if (PROTECTED_SYSTEM_NAMESPACES.has(trimmed)) return true;
  return trimmed.startsWith('kube-') || trimmed.startsWith('typekro-');
}

export function assertNukeTargetNamespaceAllowed(name: string): void {
  if (!name.trim()) {
    throw new Error(
      'NUKE_TARGET_NAMESPACE_INVALID: refusing to nuke an empty namespace name.',
    );
  }
  if (isProtectedSystemNamespace(name)) {
    throw new Error(
      `NUKE_PROTECTED_NAMESPACE_REFUSED: refusing to nuke protected system or shared namespace ${JSON.stringify(name)}.`,
    );
  }
}

export interface KubernetesNukeObjectIdentity {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
}

export interface KubernetesNukeObjectSummary
  extends KubernetesNukeObjectIdentity {
  readonly finalizers: readonly string[];
  readonly labels?: Readonly<Record<string, string>>;
}

export interface KubernetesNukeClient {
  readNamespace(
    name: string,
  ): Promise<KubernetesNukeObjectSummary | undefined>;
  listNamespacedObjects(
    namespace: string,
  ): Promise<readonly KubernetesNukeObjectSummary[]>;
  /** Optional hook listing orphaned cluster-scoped PersistentVolumes bound to nuked namespaces. */
  listOrphanedPersistentVolumes?(
    namespaces: readonly string[],
  ): Promise<readonly KubernetesNukeObjectSummary[]>;
  /** Optional hook deleting a cluster-scoped orphaned object such as a PersistentVolume. */
  deleteClusterObject?(target: KubernetesNukeObjectIdentity): Promise<void>;
  stripFinalizers(target: KubernetesNukeObjectIdentity): Promise<void>;
  deleteNamespace(name: string): Promise<void>;
}

export interface NukeApplicationNamespacesOptions {
  readonly namespaces: readonly string[];
  readonly client: KubernetesNukeClient;
  readonly timeoutMs?: number;
  readonly pollIntervalMs?: number;
  readonly report?: (line: string) => void;
}

export interface NukeApplicationNamespacesResult {
  readonly deletedNamespaces: readonly string[];
  readonly deletedOrphanedVolumes: readonly string[];
  readonly strippedFinalizers: readonly string[];
  readonly skippedProtectedObjects: readonly string[];
}

function isProtectedInfrastructureObject(
  object: KubernetesNukeObjectSummary,
): boolean {
  const owner = object.labels?.['archimancy.io/infrastructure-owner'];
  return owner === 'shared' || owner === 'external';
}

function formatNukeObject(object: KubernetesNukeObjectIdentity): string {
  return object.namespace
    ? `${object.kind}/${object.namespace}/${object.name}`
    : `${object.kind}/${object.name}`;
}

/**
 * Force-remove stuck application-owned namespaces by stripping finalizers on
 * remaining non-protected namespaced objects and then on each terminating
 * namespace until Kubernetes reports 404.
 *
 * Refuses protected/system/shared namespaces before performing any mutation.
 */
export async function nukeApplicationNamespaces(
  options: NukeApplicationNamespacesOptions,
): Promise<NukeApplicationNamespacesResult> {
  const targets = [...new Set(options.namespaces)].sort();
  for (const name of targets) {
    assertNukeTargetNamespaceAllowed(name);
  }
  if (targets.length === 0) {
    return {
      deletedNamespaces: [],
      deletedOrphanedVolumes: [],
      strippedFinalizers: [],
      skippedProtectedObjects: [],
    };
  }
  const timeoutMs = options.timeoutMs ?? 120_000;
  const pollIntervalMs = options.pollIntervalMs ?? 2_000;
  const pending = new Set(targets);
  const deletedNamespaces: string[] = [];
  const deletedOrphanedVolumes = new Set<string>();
  const strippedFinalizers = new Set<string>();
  const skippedProtectedObjects = new Set<string>();
  const deleteIssued = new Set<string>();
  const startedAt = Date.now();

  while (pending.size > 0) {
    for (const namespaceName of [...pending]) {
      const current = await options.client.readNamespace(namespaceName);
      if (!current) {
        pending.delete(namespaceName);
        deletedNamespaces.push(namespaceName);
        options.report?.(`Confirmed Namespace deleted: ${namespaceName}`);
        continue;
      }
      if (isProtectedInfrastructureObject(current)) {
        throw new Error(
          `NUKE_PROTECTED_NAMESPACE_REFUSED: Namespace ${JSON.stringify(namespaceName)} is labeled shared or external.`,
        );
      }
      if (!deleteIssued.has(namespaceName)) {
        await options.client.deleteNamespace(namespaceName);
        deleteIssued.add(namespaceName);
      }
      const objects = await options.client.listNamespacedObjects(namespaceName);
      let remainingManagedWithFinalizers = 0;
      for (const object of objects) {
        const label = formatNukeObject(object);
        if (isProtectedInfrastructureObject(object)) {
          skippedProtectedObjects.add(label);
          continue;
        }
        if (object.finalizers.length > 0) {
          remainingManagedWithFinalizers += 1;
          await options.client.stripFinalizers({
            apiVersion: object.apiVersion,
            kind: object.kind,
            name: object.name,
            namespace: object.namespace ?? namespaceName,
          });
          strippedFinalizers.add(label);
          options.report?.(`Stripped finalizers from ${label}`);
        }
      }
      if (
        remainingManagedWithFinalizers === 0 &&
        current.finalizers.length > 0
      ) {
        await options.client.stripFinalizers({
          apiVersion: 'v1',
          kind: 'Namespace',
          name: namespaceName,
        });
        const label = `Namespace/${namespaceName}`;
        strippedFinalizers.add(label);
        options.report?.(`Stripped finalizers from ${label}`);
      }
    }
    if (pending.size === 0) break;
    if (Date.now() - startedAt >= timeoutMs) {
      throw new Error(
        `NUKE_TIMEOUT: timed out after ${timeoutMs}ms waiting for managed Namespace deletion: ${[...pending].sort().join(', ')}.`,
      );
    }
    await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
  }

  if (options.client.listOrphanedPersistentVolumes) {
    const orphans = await options.client.listOrphanedPersistentVolumes(targets);
    for (const volume of orphans) {
      const label = formatNukeObject(volume);
      if (isProtectedInfrastructureObject(volume)) {
        skippedProtectedObjects.add(label);
        continue;
      }
      if (options.client.deleteClusterObject) {
        await options.client.deleteClusterObject({
          apiVersion: volume.apiVersion,
          kind: volume.kind,
          name: volume.name,
        });
        deletedOrphanedVolumes.add(label);
        options.report?.(`Deleted orphaned volume ${label}`);
      }
      if (volume.finalizers.length > 0) {
        await options.client.stripFinalizers({
          apiVersion: volume.apiVersion,
          kind: volume.kind,
          name: volume.name,
        });
        strippedFinalizers.add(label);
        options.report?.(`Stripped finalizers from ${label}`);
      }
    }
  }

  return {
    deletedNamespaces: deletedNamespaces.sort(),
    deletedOrphanedVolumes: [...deletedOrphanedVolumes].sort(),
    strippedFinalizers: [...strippedFinalizers].sort(),
    skippedProtectedObjects: [...skippedProtectedObjects].sort(),
  };
}
