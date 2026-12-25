// typecast-file-boundary: Dynamic Kubernetes API discovery lists arbitrary namespaced resources to clear stuck finalizers during --mode nuke.
import * as http from 'node:http';
import * as https from 'node:https';
import {
  type KubernetesNukeClient,
  type KubernetesNukeObjectIdentity,
  type KubernetesNukeObjectSummary,
  UNSAFE_ROOK_CEPH_CLEANUP_POLICY,
  UNSAFE_STATEFULSET_RETENTION_POLICY,
} from '@archimancy/deployment-alchemy';
import * as kubernetes from '@kubernetes/client-node';
import { kubernetesStatusCode } from './application-deployment-exposure-observer.js';
import { makeKubernetesApiClient } from './kubernetes-api-client.js';

interface DiscoveredNamespacedResource {
  readonly apiVersion: string;
  readonly kind: string;
}

/**
 * Parse a Kubernetes `APIResourceList` document returned by
 * `GET /apis/<group>/<version>` into namespaced list+patchable resources.
 */
export function parseNamespacedApiResourceList(
  apiVersion: string,
  payload: unknown,
): readonly DiscoveredNamespacedResource[] {
  const listRecord = asRecord(payload);
  if (!Array.isArray(listRecord?.resources)) return [];
  const discovered: DiscoveredNamespacedResource[] = [];
  const seen = new Set<string>();
  for (const raw of listRecord.resources) {
    const resource = asRecord(raw);
    if (resource?.namespaced !== true) continue;
    const name = resource.name;
    const kind = resource.kind;
    if (typeof name !== 'string' || !name || name.includes('/')) continue;
    if (typeof kind !== 'string' || !kind) continue;
    const verbs = Array.isArray(resource.verbs) ? resource.verbs : [];
    if (!verbs.includes('list') || !verbs.includes('patch')) continue;
    const key = `${apiVersion}/${kind}`;
    if (seen.has(key)) continue;
    seen.add(key);
    discovered.push({ apiVersion, kind });
  }
  return discovered;
}

/**
 * Filter cluster-scoped PersistentVolumes to orphans bound to one of the
 * target namespaces (skipping shared/external volumes).
 */
export function selectOrphanedPersistentVolumes(
  volumes: readonly unknown[],
  namespaces: readonly string[],
): readonly KubernetesNukeObjectSummary[] {
  const targets = new Set(namespaces);
  const selected: KubernetesNukeObjectSummary[] = [];
  for (const item of volumes) {
    const object = asRecord(item);
    const spec = asRecord(object?.spec);
    const claimRef = asRecord(spec?.claimRef);
    const claimNamespace = claimRef?.namespace;
    if (typeof claimNamespace !== 'string' || !targets.has(claimNamespace)) {
      continue;
    }
    const summary = toObjectSummary(item, 'v1', 'PersistentVolume');
    if (summary) selected.push(summary);
  }
  return selected;
}

function asRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Readonly<Record<string, unknown>>)
    : undefined;
}

function toObjectSummary(
  raw: unknown,
  fallbackApiVersion: string,
  fallbackKind: string,
  fallbackNamespace?: string,
): KubernetesNukeObjectSummary | undefined {
  const object = asRecord(raw);
  const metadata = asRecord(object?.metadata);
  const name = metadata?.name;
  if (typeof name !== 'string' || !name.trim()) return undefined;
  const rawFinalizers = metadata?.finalizers;
  const finalizers = Array.isArray(rawFinalizers)
    ? rawFinalizers.filter((entry): entry is string => typeof entry === 'string')
    : [];
  const rawLabels = asRecord(metadata?.labels);
  const labels = rawLabels
    ? Object.fromEntries(
        Object.entries(rawLabels).filter(
          (entry): entry is [string, string] => typeof entry[1] === 'string',
        ),
      )
    : undefined;
  const apiVersion =
    typeof object?.apiVersion === 'string' && object.apiVersion.trim()
      ? object.apiVersion
      : fallbackApiVersion;
  const kind =
    typeof object?.kind === 'string' && object.kind.trim()
      ? object.kind
      : fallbackKind;
  const namespace =
    typeof metadata?.namespace === 'string' && metadata.namespace.trim()
      ? metadata.namespace
      : fallbackNamespace;
  return {
    apiVersion,
    kind,
    name,
    ...(namespace ? { namespace } : {}),
    finalizers,
    ...(labels ? { labels } : {}),
  };
}

export interface ExtendedKubernetesNukeClient extends KubernetesNukeClient {
  /**
   * Prepare non-protected StatefulSets and Rook CephCluster resources in the
   * given namespaces for destructive `--mode unsafe` teardown so PVCs and
   * operator data are reclaimed instead of stranded.
   */
  prepareUnsafeStorageCleanup(namespaces: readonly string[]): Promise<void>;
}

/**
 * Fetch a Kubernetes API group/version discovery document (`APIResourceList`)
 * from `/apis/<group>/<version>` using the kubeconfig's authenticated TLS
 * fetch options.
 */
export async function fetchApiResourceList(
  kubeConfig: kubernetes.KubeConfig,
  apiVersion: string,
  fetchImpl?: (url: string, options: https.RequestOptions) => Promise<unknown>,
): Promise<readonly DiscoveredNamespacedResource[]> {
  const cluster = kubeConfig.getCurrentCluster();
  if (!cluster?.server) return [];
  const base = cluster.server.replace(/\/+$/u, '');
  const path = apiVersion.includes('/') ? `/apis/${apiVersion}` : `/api/${apiVersion}`;
  const url = `${base}${path}`;
  const requestOptions: https.RequestOptions = {
    method: 'GET',
    headers: { accept: 'application/json' },
  };
  await kubeConfig.applyToHTTPSOptions(requestOptions);
  const payload = fetchImpl
    ? await fetchImpl(url, requestOptions).catch(() => undefined)
    : await new Promise<unknown>((resolve) => {
        const parsed = new URL(url);
        const transport = parsed.protocol === 'http:' ? http : https;
        const req = transport.request(parsed, requestOptions, (res) => {
          if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
            res.resume();
            resolve(undefined);
            return;
          }
          const chunks: Buffer[] = [];
          res.on('data', (chunk: Buffer) => chunks.push(chunk));
          res.on('end', () => {
            try {
              resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')));
            } catch {
              resolve(undefined);
            }
          });
        });
        req.on('error', () => resolve(undefined));
        req.end();
      });
  return parseNamespacedApiResourceList(apiVersion, payload);
}

/**
 * Kubernetes-API implementation of {@link KubernetesNukeClient} for
 * `archimancy destroy --mode nuke` and `--mode unsafe` storage cleanup. Uses
 * direct `/apis/<group>/<version>` discovery so stuck finalizers on custom
 * resources (CNPG, ClickHouse, Rook-Ceph, KRO, Flux, etc.) are cleared without
 * shelling out to `kubectl`.
 */
export function createKubernetesNukeClient(
  context: string,
): ExtendedKubernetesNukeClient {
  const kubeConfig = new kubernetes.KubeConfig();
  kubeConfig.loadFromDefault();
  kubeConfig.setCurrentContext(context);
  const core = makeKubernetesApiClient(kubeConfig, kubernetes.CoreV1Api);
  const apps = makeKubernetesApiClient(kubeConfig, kubernetes.AppsV1Api);
  const apis = makeKubernetesApiClient(kubeConfig, kubernetes.ApisApi);
  const objects = kubernetes.KubernetesObjectApi.makeApiClient(kubeConfig);

  let cachedResources: readonly DiscoveredNamespacedResource[] | undefined;

  async function discoverNamespacedResources(): Promise<
    readonly DiscoveredNamespacedResource[]
  > {
    if (cachedResources) return cachedResources;
    const discovered: DiscoveredNamespacedResource[] = [];
    const seen = new Set<string>();
    const addList = (items: readonly DiscoveredNamespacedResource[]) => {
      for (const item of items) {
        const key = `${item.apiVersion}/${item.kind}`;
        if (seen.has(key)) continue;
        seen.add(key);
        discovered.push(item);
      }
    };
    const coreList = await core.getAPIResources().catch(() => undefined);
    addList(parseNamespacedApiResourceList('v1', coreList));
    const groupList = await apis.getAPIVersions().catch(() => undefined);
    for (const group of groupList?.groups ?? []) {
      const apiVersion = group.preferredVersion?.groupVersion;
      if (!apiVersion) continue;
      addList(await fetchApiResourceList(kubeConfig, apiVersion));
    }
    cachedResources = discovered;
    return discovered;
  }

  return {
    async readNamespace(name) {
      const namespace = await core.readNamespace({ name }).catch((cause: unknown) => {
        if (kubernetesStatusCode(cause) === 404) return undefined;
        throw cause;
      });
      if (!namespace) return undefined;
      return toObjectSummary(namespace, 'v1', 'Namespace');
    },
    async listNamespacedObjects(namespace) {
      const resources = await discoverNamespacedResources();
      const found: KubernetesNukeObjectSummary[] = [];
      for (const resource of resources) {
        const response = await objects
          .list(resource.apiVersion, resource.kind, namespace)
          .catch((cause: unknown) => {
            const status = kubernetesStatusCode(cause);
            if (status === 403 || status === 404 || status === 405) {
              return undefined;
            }
            return undefined;
          });
        const items = response?.items ?? [];
        for (const item of items) {
          const summary = toObjectSummary(
            item,
            resource.apiVersion,
            resource.kind,
            namespace,
          );
          if (summary && summary.finalizers.length > 0) {
            found.push(summary);
          }
        }
      }
      return found;
    },
    async listOrphanedPersistentVolumes(namespaces) {
      if (namespaces.length === 0) return [];
      const list = await core.listPersistentVolume().catch(() => undefined);
      return selectOrphanedPersistentVolumes(list?.items ?? [], namespaces);
    },
    async deleteClusterObject(target) {
      await objects
        .delete({
          apiVersion: target.apiVersion,
          kind: target.kind,
          metadata: { name: target.name },
        })
        .catch((cause: unknown) => {
          if (kubernetesStatusCode(cause) === 404) return;
          throw cause;
        });
    },
    async prepareUnsafeStorageCleanup(namespaces) {
      for (const namespace of namespaces) {
        const statefulSets = await apps.listNamespacedStatefulSet({ namespace }).catch(() => undefined);
        for (const sts of statefulSets?.items ?? []) {
          const name = sts.metadata?.name;
          const owner = sts.metadata?.labels?.['archimancy.io/infrastructure-owner'];
          if (!name || owner === 'shared' || owner === 'external') continue;
          await objects
            .patch(
              {
                apiVersion: 'apps/v1',
                kind: 'StatefulSet',
                metadata: { name, namespace },
                spec: { persistentVolumeClaimRetentionPolicy: UNSAFE_STATEFULSET_RETENTION_POLICY },
              },
              undefined,
              undefined,
              'archimancy-unsafe-teardown',
              undefined,
              kubernetes.PatchStrategy.MergePatch,
            )
            .catch(() => undefined);
        }
        const cephClusters = await objects.list('ceph.rook.io/v1', 'CephCluster', namespace).catch(() => undefined);
        for (const item of cephClusters?.items ?? []) {
          const summary = toObjectSummary(item, 'ceph.rook.io/v1', 'CephCluster', namespace);
          const owner = summary?.labels?.['archimancy.io/infrastructure-owner'];
          if (!summary || owner === 'shared' || owner === 'external') continue;
          await objects
            .patch(
              {
                apiVersion: 'ceph.rook.io/v1',
                kind: 'CephCluster',
                metadata: { name: summary.name, namespace },
                spec: { cleanupPolicy: UNSAFE_ROOK_CEPH_CLEANUP_POLICY },
              },
              undefined,
              undefined,
              'archimancy-unsafe-teardown',
              undefined,
              kubernetes.PatchStrategy.MergePatch,
            )
            .catch(() => undefined);
        }
      }
    },
    async stripFinalizers(target: KubernetesNukeObjectIdentity) {
      await objects
        .patch(
          {
            apiVersion: target.apiVersion,
            kind: target.kind,
            metadata: {
              name: target.name,
              ...(target.namespace ? { namespace: target.namespace } : {}),
              finalizers: [],
            },
          },
          undefined,
          undefined,
          'archimancy-nuke',
          undefined,
          kubernetes.PatchStrategy.MergePatch,
        )
        .catch((cause: unknown) => {
          if (kubernetesStatusCode(cause) === 404) return;
          throw cause;
        });
    },
    async deleteNamespace(name) {
      await core.deleteNamespace({ name }).catch((cause: unknown) => {
        if (kubernetesStatusCode(cause) === 404) return;
        throw cause;
      });
    },
  };
}
