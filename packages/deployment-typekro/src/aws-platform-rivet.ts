// typecast-file-boundary: TypeKro's ExternalSecret customResource factory types
// its spec as an open record; the plan's JSON spec is validated by the ArkType
// schema below before any resource is constructed.
import { type } from 'arktype';
import { customResource, priorityClass } from 'typekro/kubernetes';
import type { ApplicationTypeKroPlatformComposition } from './aws-platform-compositions.js';
import { renderPlatformComposition } from './aws-platform-render.js';
import { externalSecretSyncedReadinessEvaluator } from './readiness.js';
import {
  createRivetControlPlaneResources,
  RIVET_DEFAULT_PRIORITY_CLASS_NAME,
  RIVET_DEFAULT_PRIORITY_CLASS_VALUE,
} from './rivet-control-plane-graph.js';

const label = /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/;
const secretPath = /^\/[a-z0-9][a-z0-9/_-]*$/;
const s3Bucket = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/;
const awsRegion = /^[a-z0-9][a-z0-9-]{0,62}$/;
const s3Prefix = /^[A-Za-z0-9](?:[A-Za-z0-9._/-]*[A-Za-z0-9._-])?$/;
const toleration = type({
  key: 'string',
  operator: "'Equal' | 'Exists'",
  'value?': 'string',
  effect: "'NoSchedule' | 'PreferNoSchedule' | 'NoExecute'",
});
const resources = type({ requests: 'Record<string, string>', 'limits?': 'Record<string, string>' });
const ExternalSecretsResourceSpec = type({ '[string]': 'unknown' });
const RivetObjectStorageSpec = type({
  kind: "'s3'",
  bucket: s3Bucket,
  region: awsRegion,
  'prefix?': s3Prefix,
  'endpoint?': 'string',
  serviceAccountName: label,
}).onDeepUndeclaredKey('reject');

const RivetPlatformSpec = type({
  namespace: label,
  service: label,
  image: 'string',
  replicas: 'number.integer >= 1',
  terminationGracePeriodSeconds: 'number.integer >= 30',
  storage: { size: 'string', storageClass: 'string' },
  'logDirectory?': 'string',
  'autoProvisionPartitions?': type('false').or(type('number.integer').atLeast(1)),
  'balancingEnabled?': 'boolean',
  'storeMaxFlushStaging?': 'number.integer >= 1',
  'storeMaxFlushUploads?': 'number.integer >= 1',
  'diskCacheBytes?': 'number.integer >= 0',
  'memtableFlushThrottleMs?': 'number.integer >= 1',
  'maxBackgroundColdReads?': 'number.integer >= 1',
  'maxColdReads?': 'number.integer >= 1',
  'blockCacheBytes?': 'number.integer >= 1',
  'metaCacheBytes?': 'number.integer >= 1',
  'objectStorage?': RivetObjectStorageSpec,
  storeName: 'string',
  'secretStore?': "'secrets-manager' | 'ssm-parameter-store'",
  tokenSecretName: label,
  credentialsPath: secretPath,
  namespacePools: type({
    namespace: label,
    pools: type(label).array().atLeastLength(1),
  })
    .array()
    .atLeastLength(1),
  tolerations: toleration.array(),
  nodeSelector: 'Record<string, string>',
  'preferredNodeSelector?': 'Record<string, string>',
  'preferredAvailabilityZone?': 'string',
  'avoidPostgresPrimary?': 'boolean',
  'spreadTopologyKey?': 'string',
  'priorityClassName?': label,
  'podAnnotations?': 'Record<string, string>',
  'extraEnv?': type({ name: 'string', value: 'string' }).onDeepUndeclaredKey('reject').array(),
  resources,
});

function parse<T>(schema: (value: unknown) => T | type.errors, value: unknown, id: string): T {
  const parsed = schema(value);
  if (parsed instanceof type.errors) {
    throw new Error(`Platform composition ${id} spec is invalid: ${parsed.summary}`);
  }
  return parsed;
}

/**
 * The platform's shared Rivet control plane in `platform-rivet`, on the stable
 * nodes. External Secrets projects the retained admin token from Secrets
 * Manager into the namespace (no cleartext token enters plans or manifests),
 * then the generic {@link createRivetControlPlaneResources} factory renders the
 * ClusterIP API Service (`:6420`), headless peer Service (`:6421`), StatefulSet
 * with gp3 PVC and graceful shutdown, and namespace/pool configuration Job.
 */
export const rivetControlPlaneComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(RivetPlatformSpec, input.spec, input.resourceId);
    return renderPlatformComposition(input, 'archimancy-platform-rivet', 'PlatformRivet', spec.namespace, () => {
      const effectiveStoreName = spec.secretStore === 'ssm-parameter-store' && !spec.storeName.endsWith('-ssm')
        ? `${spec.storeName}-ssm`
        : spec.storeName;
      const adminTokenSecret = customResource(
        { apiVersion: 'external-secrets.io/v1', kind: 'ExternalSecret', spec: ExternalSecretsResourceSpec },
        {
          id: 'rivetAdminTokenSecret',
          metadata: { name: spec.tokenSecretName, namespace: spec.namespace },
          spec: {
            refreshInterval: '1h',
            secretStoreRef: { kind: 'SecretStore', name: effectiveStoreName },
            target: { name: spec.tokenSecretName, creationPolicy: 'Owner' },
            data: [{ secretKey: 'token', remoteRef: { key: spec.credentialsPath, property: 'token' } }],
          },
        },
      ).withReadinessEvaluator(externalSecretSyncedReadinessEvaluator());

      const priorityClassName = spec.priorityClassName ?? RIVET_DEFAULT_PRIORITY_CLASS_NAME;
      const statefulPriorityClass = priorityClass({
        id: 'rivetStatefulPriorityClass',
        metadata: { name: priorityClassName },
        value: RIVET_DEFAULT_PRIORITY_CLASS_VALUE,
        globalDefault: false,
        preemptionPolicy: 'PreemptLowerPriority',
        description:
          'Stateful platform control-plane priority so volume-pinned pods preempt stateless pods without displacing system-cluster-critical controllers.',
      });

      createRivetControlPlaneResources({
        name: spec.service,
        namespace: spec.namespace,
        image: spec.image,
        replicas: spec.replicas,
        diskSize: spec.storage.size,
        storageClassName: spec.storage.storageClass,
        terminationGracePeriodSeconds: spec.terminationGracePeriodSeconds,
        ...(spec.logDirectory !== undefined ? { logDirectory: spec.logDirectory } : {}),
        ...(spec.autoProvisionPartitions !== undefined ? { autoProvisionPartitions: spec.autoProvisionPartitions } : {}),
        ...(spec.balancingEnabled !== undefined ? { storageBalancingEnabled: spec.balancingEnabled } : {}),
        ...(spec.storeMaxFlushStaging !== undefined ? { storeMaxFlushStaging: spec.storeMaxFlushStaging } : {}),
        ...(spec.storeMaxFlushUploads !== undefined ? { storeMaxFlushUploads: spec.storeMaxFlushUploads } : {}),
        ...(spec.diskCacheBytes !== undefined ? { coldStoreDiskCacheBytes: spec.diskCacheBytes } : {}),
        ...(spec.memtableFlushThrottleMs !== undefined ? { memtableFlushThrottleMs: spec.memtableFlushThrottleMs } : {}),
        ...(spec.maxBackgroundColdReads !== undefined ? { maxBackgroundColdReads: spec.maxBackgroundColdReads } : {}),
        ...(spec.maxColdReads !== undefined ? { maxColdReads: spec.maxColdReads } : {}),
        ...(spec.blockCacheBytes !== undefined ? { blockCacheBytes: spec.blockCacheBytes } : {}),
        ...(spec.metaCacheBytes !== undefined ? { metaCacheBytes: spec.metaCacheBytes } : {}),
        tokenSecretName: spec.tokenSecretName,
        tokenSecretKey: 'token',
        ...(spec.objectStorage
          ? {
              objectStorage: {
                kind: spec.objectStorage.kind,
                bucket: spec.objectStorage.bucket,
                region: spec.objectStorage.region,
                ...(spec.objectStorage.prefix !== undefined ? { prefix: spec.objectStorage.prefix } : {}),
                ...(spec.objectStorage.endpoint !== undefined ? { endpoint: spec.objectStorage.endpoint } : {}),
              },
              serviceAccountName: spec.objectStorage.serviceAccountName,
            }
          : {}),
        namespacePools: spec.namespacePools,
        tolerations: spec.tolerations,
        // Kubernetes RFC 7396 merge-patch preserves omitted keys in `nodeSelector`.
        // Explicitly emit `null` for dropped managed placement keys so switching
        // between `stable`, `prefer-stable`, a Karpenter NodePool, and zone pins prunes stale keys.
        nodeSelector: {
          ...spec.nodeSelector,
          ...(spec.nodeSelector['archimancy.com/capacity-class'] === undefined ? { 'archimancy.com/capacity-class': null } : {}),
          ...(spec.nodeSelector['karpenter.sh/nodepool'] === undefined ? { 'karpenter.sh/nodepool': null } : {}),
          ...(spec.nodeSelector['topology.kubernetes.io/zone'] === undefined ? { 'topology.kubernetes.io/zone': null } : {}),
        },
        ...(spec.preferredNodeSelector ? { preferredNodeSelector: spec.preferredNodeSelector } : {}),
        ...(spec.preferredAvailabilityZone ? { preferredAvailabilityZone: spec.preferredAvailabilityZone } : {}),
        ...(spec.avoidPostgresPrimary ? { avoidPostgresPrimary: spec.avoidPostgresPrimary } : {}),
        ...(spec.spreadTopologyKey ? { spreadTopologyKey: spec.spreadTopologyKey } : {}),
        priorityClassName,
        ...(spec.podAnnotations ? { podAnnotations: spec.podAnnotations } : {}),
        ...(spec.extraEnv ? { extraEnv: spec.extraEnv } : {}),
        resources: spec.resources,
        dependsOn: [adminTokenSecret, statefulPriorityClass],
      });

      return { ready: true, phase: 'Ready', failed: false };
    });
  },
};
