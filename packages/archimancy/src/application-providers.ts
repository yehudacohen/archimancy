// typecast-file-boundary: provider constructors validate structural runtime input before restoring provider-specific discriminated contracts.
import { type ApplicationApprovalDecisions, type ApplicationAutoscalingSpec, type ApplicationCallableProviderRuntimeBinding, type ApplicationCallableProviderRuntimeOperation, type ApplicationMigrationContract, type ApplicationProviderInterfaceKind, type ApplicationProviderPrivateRuntimeContract, type ApplicationProviderRuntimeContract, type ApplicationResourceRef, canonicalApplicationContainerRegistryOrigin, canonicalJsonV1String, isApplicationRuntimeAccessOperation, type KubernetesEndpointPolicy } from '@archimancy/core';
import { normalizeHorizontalPodAutoscalerBehavior } from '@archimancy/core/kubernetes-schema';

export { canonicalApplicationContainerRegistryOrigin } from '@archimancy/core';

import { postgresConnectionCapacity, snapshotApplicationLocalHatchetPorts, type ApplicationLocalHatchetPorts } from '@archimancy/deployment-contract';
import { sha256Hex } from '@archimancy/deployment-contract/value-digest';
import type {
  ApplicationDeterministicIdentityOptions,
  ApplicationOAuthAuthorizationFlowRecord,
  ApplicationOAuthProviderDecision,
} from '@archimancy/identity';
import { createDeterministicApplicationAdmission } from '@archimancy/identity';
import { emitArkTypeStructuralJsonSchema } from '@archimancy/sdk/schema-runtime';
import { Cel } from './application-deployment-emission.js';
import type { HarborLocalInstallationConfig, HarborProductionInstallationConfig } from 'typekro/harbor';
import type { OryIdentityStackConfig, OryPlatformStackConfig } from 'typekro/ory';
import { portableClosedApplicationCallback, serializeApplicationCallback } from './application-callback.js';
import {
  type ApplicationCdnViewerAccessPolicy,
  normalizeApplicationCdnOrigin,
} from './application-cdn.js';
import {
  type ApplicationCapabilityImplementation,
  applicationCapabilityImplementationMetadata,
  defineApplicationCapabilityImplementation,
  maintainedApplicationCapabilityImplementation,
} from './application-capability-implementation.js';
import {
  type ApplicationConfigSourceBinding,
  type ApplicationSecretSourceBinding,
  applicationConfigurationValueForDigest,
  isApplicationConfigurationBinding,
} from './application-configuration.js';
import { applicationProviderGraphNodeId } from './application-identifiers.js';
import {
  type ApplicationProviderSelectionValue,
  applicationProviderSelectionFor,
  applicationProviderSelectionMetadata,
  isApplicationProviderSelection,
} from './application-provider-selection.js';
export { type ApplicationProviderSelectionValue, applicationProviderSelectionFor, isApplicationProviderSelection } from './application-provider-selection.js';
import {
  type ApplicationKubernetesClusterHandle,
  createApplicationKubernetesClusterHandle,
} from './application-kubernetes-cluster.js';
import {
  type ApplicationLakehouseDatasetAppendInput,
  type ApplicationLakehouseDatasetQueryContract,
  type ApplicationLakehouseDeleteRowsRequest,
  type ApplicationLakehouseDeleteRowsResult,
  type ApplicationLakehouseManifest,
  type ApplicationLakehousePurgePartitionsRequest,
  type ApplicationLakehousePurgePartitionsResult,
  type ApplicationLakehouseQueryRegistrar,
  appendApplicationLakehouseRows,
  createApplicationLakehouseDatasetQuery,
  createApplicationLakehouseQuery,
  deleteApplicationLakehouseRows,
  purgeApplicationLakehousePartitions,
} from './application-lakehouse.js';
import { applicationQualifiableProviderToken } from './application-provider-qualification.js';
import {
  type ApplicationScheduleRegistrar,
  createApplicationSchedule,
} from './application-schedule.js';
import { applicationTypeKroExpressionValue, applicationTypeKroString } from './application-typekro-values.js';
import { isApplicationStructuredGenerationProvider, StructuredGeneration } from './structured-generation.js';
import { type ApplicationPostgresRlsPolicy, assertDeclaredTrustedContext } from './trusted-context.js';

export type { ApplicationStructuredGenerationDeterministicProvider, ApplicationStructuredGenerationHttpProvider, ApplicationStructuredGenerationProvider, ApplicationStructuredGenerationProviderToken } from './structured-generation.js';
export { isApplicationStructuredGenerationProvider, StructuredGeneration } from './structured-generation.js';

export interface ApplicationIndexBackendSelectionOptions {
  readonly cache?: readonly unknown[];
}

export type ApplicationIndexBackend = ApplicationValkeyIndexBackend;

export type ApplicationTransactionalDatabaseProvider =
  | ApplicationPostgresTransactionalDatabaseProvider
  | ApplicationAuroraPostgresTransactionalDatabaseProvider
  | ApplicationLocalPostgresTransactionalDatabaseProvider
  | ApplicationPgliteTransactionalDatabaseProvider;

export type ApplicationHttpExposureProvider =
  | ApplicationIngressHttpExposureProvider
  | ApplicationNodePortHttpExposureProvider
  | ApplicationAwsHttpExposureProvider
  | ApplicationGatewayHttpExposureProvider
  | ApplicationLanHttpExposureProvider;
export type ApplicationCertificateProvider =
  | ApplicationCertManagerCertificateProvider
  | ApplicationAcmCertificateProvider;
export type ApplicationDnsPublicationProvider =
  | ApplicationExternalDnsPublicationProvider
  | ApplicationRoute53DnsPublicationProvider;
export type ApplicationCdnProvider =
  | ApplicationLocalCdnProvider
  | ApplicationAwsCloudFrontCdnProvider;

export interface ApplicationKubernetesResourceCounterStoreProvider { readonly kind: 'kubernetes-resource-counter'; readonly flushMs?: number }
export interface ApplicationKubernetesWatchEventSourceProvider { readonly kind: 'kubernetes-watch'; readonly resyncSeconds?: number }
export interface ApplicationKubernetesSecretProvider { readonly kind: 'kubernetes-secret'; readonly defaultOwnership?: 'external' | 'generated' }
export interface ApplicationKubernetesConfigMapQueueProvider { readonly kind: 'kubernetes-configmap-queue'; readonly maxDepth?: number; readonly maxMessageBytes?: number }
export interface ApplicationJetStreamQueueProvider {
  readonly kind: 'jetstream-job-queue';
  readonly eventLog: ApplicationCapabilityImplementation<ApplicationEventLogProvider> | ApplicationProviderBinding<ApplicationEventLogProvider>;
  readonly subjectPrefix?: string;
  readonly maximumDeliveries?: number;
}
export interface ApplicationSqsQueueProvider {
  readonly kind: 'sqs-job-queue';
  readonly account: ApplicationAwsAccount;
  readonly queueName?: string;
  readonly visibilityTimeout?: string;
  readonly deadLetterMaximumReceives?: number;
}
export interface ApplicationKubernetesConfigMapObjectStorageProvider { readonly kind: 'kubernetes-configmap-objects'; readonly maxObjectBytes?: number }
export interface ApplicationS3ObjectStorageProvider {
  readonly kind: 's3';
  readonly cluster?: ApplicationKubernetesCluster;
  /** Typed desired-state switch. Disabled providers are omitted and do not block installation readiness. */
  readonly enabled?: boolean;
  readonly name?: string;
  readonly bucket: string;
  /** Provider-level prefix. Logical store names are appended beneath it. */
  readonly prefix?: string;
  readonly region: string;
  readonly endpoint?: string;
  readonly forcePathStyle?: boolean;
  readonly credentialsSecret?: ApplicationResourceRef;
  readonly accessKeyIdKey?: string;
  readonly secretAccessKeyKey?: string;
  readonly sessionTokenKey?: string;
  /** External providers are referenced; direct provisioners may prepare a bucket before the Application instance exists. */
  readonly ownership?: 'external' | 'direct-provisioned';
  readonly retention?: 'retain' | 'delete';
  readonly provisioning?:
    | {
        /**
         * Controller-backed ObjectBucketClaim. This remains the production
         * path for Rook/Ceph and other compatible provisioners.
         */
        readonly kind?: 'object-bucket-claim';
        /** Typed desired-state switch for the app-owned OBC provisioning boundary. */
        readonly enabled?: boolean;
        readonly claimName?: string;
        readonly storageClassName: string;
        readonly timeoutMs?: number;
        /** OBC deletion removes credentials and the claim; retained bucket data follows the StorageClass reclaim policy. */
        readonly claimLifecycle?: 'application';
        /**
         * Optional shared Rook/Ceph platform managed before this claim. The
         * single-node profile is explicitly a development/qualification
         * topology, never a production-availability claim.
         */
        readonly platform?: {
          readonly kind: 'rook-ceph-single-node-development';
          readonly name?: string;
          readonly namespace?: string;
          readonly operatorNamespace?: string;
          /** StorageClass used for the Ceph OSD PVC, not for application bucket claims. */
          readonly deviceStorageClassName: string;
          /**
           * Development-only Rook escape hatch for explicitly loop-backed
           * block fixtures. Defaults to false and must never be inferred.
           */
          readonly allowLoopDevices?: boolean;
          readonly storageSize?: string;
          readonly objectStoreName?: string;
        };
      }
    | {
        /**
         * Framework-owned single-node S3 service for maintained local/Starter
         * profiles. Applications select the profile; this implementation
         * detail stays inside the Start and deployment adapter.
         */
        readonly kind: 'local-s3';
        readonly enabled?: boolean;
        readonly name?: string;
        readonly image?: string;
        readonly storageSize?: string;
        readonly storageClassName?: string;
      };
  readonly publicBaseUrl?: string;
}

/** Native AWS bucket desired state. Runtime code receives its concrete deployed binding, never these unresolved configuration sources. */
export interface ApplicationAwsS3ObjectStorageProvider {
  readonly kind: 's3';
  readonly account: ApplicationAwsAccount;
  readonly enabled?: boolean;
  readonly name?: string;
  readonly bucket?: ApplicationProviderConfigString;
  readonly retention?: 'retain' | 'delete';
  readonly prefix?: string;
  readonly region: ApplicationProviderConfigString;
}
export interface ApplicationKubernetesCredentialStoreProvider { readonly kind: 'kubernetes-secret-credentials'; readonly defaultOwnership?: 'external' | 'generated' }
export interface ApplicationNatsJetStreamEventLogProvider {
  readonly kind: 'nats-jetstream';
  readonly name?: string;
  readonly namespace?: string;
  /** Compatibility switch for the NATS server installation only. */
  readonly provision?: boolean;
  /** Lifecycle authority for the declared stream; defaults to the server lifecycle. */
  readonly streamOwnership?: 'application' | 'external';
  /** Removal policy for an application-owned stream. */
  readonly streamRetentionPolicy?: 'retain' | 'delete';
  readonly servers?: readonly ApplicationProviderConfigString[];
  readonly stream?: string;
  readonly subjectPrefix?: string;
  readonly replicas?: number;
  readonly storageSize?: string;
  readonly storageClassName?: string;
  /**
   * StatefulSet deletion/scaling policy for JetStream PVCs. Application-owned
   * Namespace deletion still follows Kubernetes Namespace semantics.
   */
  readonly pvcRetentionPolicy?: 'retain' | 'delete';
  readonly connectionSecret?: ApplicationResourceRef;
  readonly authMode?: 'token' | 'userPassword' | 'credentials';
  /** The key holding the NATS user JWT and seed in NATS .creds format. */
  readonly credentialsKey?: string;
  /** The inbox prefix authorized by that user JWT. */
  readonly inboxPrefix?: string;
  readonly tokenKey?: string;
  /** Hatchet tenant identifier required only when KEDA task-stat scaling is selected. */
  readonly tenantId?: string;
  readonly userKey?: string;
  readonly passwordKey?: string;
}

export interface ApplicationKinesisEventLogProvider extends Omit<
  ApplicationNatsJetStreamEventLogProvider,
  'kind' | 'streamOwnership' | 'streamRetentionPolicy'
> {
  readonly kind: 'kinesis';
  readonly account: ApplicationAwsAccount;
  readonly streamName?: string;
  readonly retentionHours?: number;
}

export type ApplicationCounterStoreProvider = ApplicationKubernetesResourceCounterStoreProvider;
export type ApplicationEventSourceProvider = ApplicationKubernetesWatchEventSourceProvider;
export type ApplicationSecretProvider = ApplicationKubernetesSecretProvider;
export type ApplicationQueueProvider =
  | ApplicationKubernetesConfigMapQueueProvider
  | ApplicationJetStreamQueueProvider
  | ApplicationSqsQueueProvider;
export type ApplicationObjectStorageProvider = ApplicationKubernetesConfigMapObjectStorageProvider | ApplicationS3ObjectStorageProvider | ApplicationAwsS3ObjectStorageProvider;
export type ApplicationCredentialStoreProvider = ApplicationKubernetesCredentialStoreProvider;
/**
 * Event log on Rivet: one Rivet actor per stream holds the ordered log,
 * message-id deduplication and every durable consumer cursor in its SQLite
 * database. The streams run on the engine of a selected
 * `ActorRuntime.rivet(...)`, in a node pool of their own, so the event log
 * adds no infrastructure beyond that engine.
 */
export interface ApplicationRivetEventLogProvider {
  readonly kind: 'rivet-event-log';
  /** Stable stream identity. Defaults to `ARCHIMANCY_EVENTS`. */
  readonly stream: string;
  /** Engine node pool hosting the stream actors; never the actor runtime's pool. Defaults to `events`. */
  readonly pool: string;
  /** Limits-style retention, which also bounds message-id deduplication. Defaults to seven days. */
  readonly retentionSeconds: number;
  /** Optional deterministic hash shard count (`1..64`) per lane. Defaults to `1`. */
  readonly shards?: number;
  /** Optional priority-ordered lanes (for example `['hot', 'bulk']`). Defaults to `['default']`. */
  readonly lanes?: readonly string[];
  /** When `true`, consumers drain the legacy single-actor `[stream]` key at highest priority during shard cutover. */
  readonly drainLegacyStream?: boolean;
}

export interface ApplicationRivetEventLogOptions extends Partial<Omit<ApplicationRivetEventLogProvider, 'kind'>> {
  /** The `ActorRuntime.rivet(...)` whose engine hosts the streams. Defaults to the application's selected ActorRuntime. */
  readonly actorRuntime?: ApplicationCapabilityImplementation<ApplicationRivetActorRuntimeProvider> | ApplicationProviderBinding<ApplicationActorRuntimeProvider>;
}

export type ApplicationEventLogProvider =
  | ApplicationNatsJetStreamEventLogProvider
  | ApplicationKinesisEventLogProvider
  | ApplicationRivetEventLogProvider;

export interface ApplicationWorkflowAdmissionPolicy {
  /** Duration during which a repeated caller/contract/idempotency tuple reattaches to the original run. */
  readonly replayWindowSeconds: number;
  /** Interval between bounded scans of the durable admission authority. */
  readonly cleanupIntervalSeconds: number;
  /** Maximum admission records inspected by one cleanup pass. */
  readonly cleanupBatchSize: number;
}

export interface ApplicationHatchetWorkflowEngineProvider {
  readonly kind: 'hatchet';
  /** Native Local host ports, carried by this selected profile binding only.
   * Omission preserves the existing deterministic allocation. These are not
   * Kubernetes endpoint overrides or a freshness/adoption grant. */
  readonly physical?: ApplicationLocalHatchetPorts;
  /** Typed desired-state switch for the provider and its generated workers. */
  readonly enabled?: boolean;
  readonly name?: string;
  readonly namespace?: string;
  readonly provision?: boolean;
  readonly chartVersion?: string;
  readonly serverVersion?: string;
  readonly mode?: 'stack' | 'ha';
  readonly database?: {
    readonly provision?: boolean;
    readonly clusterName?: string;
    readonly database?: string;
    readonly instances?: number;
    readonly storageSize?: string;
    readonly storageClass?: string;
  };
  /** External bootstrap credentials containing ADMIN_EMAIL and ADMIN_PASSWORD. */
  readonly adminCredentialsSecret?: ApplicationResourceRef;
  /** Hatchet client-token Secret. Defaults to the chart-generated hatchet-client-config Secret when provisioned. */
  readonly workerTokenSecret?: ApplicationResourceRef;
  readonly tokenKey?: string;
  readonly hostPort?: string;
  readonly apiUrl?: string;
  /** Hatchet tenant UUID used by KEDA task-stats queue-depth scaling (`kedaHatchetSlots`). */
  readonly tenantId?: string;
  readonly tls?: boolean;
  readonly dashboard?: 'disabled' | 'internal';
  /** Provider-neutral root-run admission fencing and bounded replay retention. */
  readonly admission?: Partial<ApplicationWorkflowAdmissionPolicy>;
  readonly worker?: {
    readonly image?: string;
    readonly replicas?: number;
    readonly taskSlots?: number;
    readonly durableSlots?: number;
    readonly gracefulShutdownSeconds?: number;
    readonly healthPort?: number;
    /** Defaults to allowAll; choose sameNamespace for fully internal task effects. */
    readonly egress?: 'allowAll' | 'sameNamespace';
    readonly scaling?: { readonly mode: 'fixed' } | { readonly mode: 'kedaHatchetSlots'; readonly minReplicas?: number; readonly maxReplicas: number; readonly pollingIntervalSeconds?: number };
  };
}

/**
 * Durable workflow engine on Rivet: one `rivetkit/workflow` actor per run plus
 * keyed schedule actors with atomic monotonic `fencingRevision` guards. Runs on
 * the engine of a selected `ActorRuntime.rivet(...)`, in its own node pool, so
 * workflows share the Rivet control plane with zero separate Hatchet cluster.
 */
export interface ApplicationRivetWorkflowEngineProvider {
  readonly kind: 'rivet-workflows';
  /** Engine node pool hosting workflow run and schedule actors; must differ from actorRuntime's pool. Defaults to `workflows`. */
  readonly pool: string;
  /** Optional Rivet namespace override; defaults to the selected ActorRuntime.rivet namespace. */
  readonly namespace?: string;
  /** Provider-neutral root-run admission fencing and bounded replay retention. */
  readonly admission?: Partial<ApplicationWorkflowAdmissionPolicy>;
  /**
   * Retention window in milliseconds before terminal workflow run actors compact
   * metadata and destroy themselves. Defaults to 24 hours at runtime. Pass
   * `false` to retain terminal workflow run actors indefinitely with zero
   * scheduled compaction/destroy alarms.
   */
  readonly completedRunRetentionMs?: number | false;
  /**
   * Whether expired workflow idempotency actors schedule expiry cleanup and
   * destroy themselves once their replay window passes. Defaults to `true` at
   * runtime. Pass `false` to retain idempotency actors indefinitely.
   */
  readonly destroyExpiredIdempotencyActors?: boolean;
  readonly worker?: {
    readonly image?: string;
    readonly replicas?: number;
    readonly taskSlots?: number;
    readonly durableSlots?: number;
    readonly gracefulShutdownSeconds?: number;
    readonly healthPort?: number;
    /** Defaults to allowAll; choose sameNamespace for fully internal task effects. */
    readonly egress?: 'allowAll' | 'sameNamespace';
  };
}

export interface ApplicationRivetWorkflowEngineOptions
  extends Partial<Omit<ApplicationRivetWorkflowEngineProvider, 'kind'>> {
  /** The `ActorRuntime.rivet(...)` whose engine hosts the workflow actors. Defaults to the application's selected ActorRuntime. */
  readonly actorRuntime?:
    | ApplicationCapabilityImplementation<ApplicationRivetActorRuntimeProvider>
    | ApplicationProviderBinding<ApplicationActorRuntimeProvider>;
}

export type ApplicationWorkflowEngineProvider =
  | ApplicationHatchetWorkflowEngineProvider
  | ApplicationRivetWorkflowEngineProvider;

/** Concrete authentication and retained-coordination boundary for private workflow calls. */
export type ApplicationWorkflowGatewayProvider =
  | { readonly kind: 'local-workflow-gateway' }
  | { readonly kind: 'kubernetes-workflow-gateway' };

export type ApplicationProviderConfigString =
  | string
  | ApplicationConfigSourceBinding<string>;
export type ApplicationProviderConfigUrl =
  | string
  | ApplicationConfigSourceBinding<URL>;

export interface ApplicationAwsAccount {
  readonly kind: 'aws-account';
  readonly accountId: ApplicationProviderConfigString;
  readonly region: ApplicationProviderConfigString;
  readonly credentials: ApplicationSecretSourceBinding<unknown>;
}

export interface ApplicationCurrentKubernetesCluster {
  readonly kind: 'current-kubernetes-cluster';
  readonly namespace?: ApplicationProviderConfigString;
}

export interface ApplicationKubernetesBearerTokenCredentialContract {
  readonly version: 'v1';
  readonly kind: 'bearerToken';
  readonly keys: { readonly token: 'token'; readonly ca?: 'ca.crt' };
}

export interface ApplicationKubernetesClientCertificateCredentialContract {
  readonly version: 'v1';
  readonly kind: 'clientCertificate';
  readonly keys: {
    readonly certificate: 'client.crt';
    readonly privateKey: 'client.key';
    readonly ca: 'ca.crt';
  };
}

export type ApplicationKubernetesCredentialContract =
  | ApplicationKubernetesBearerTokenCredentialContract
  | ApplicationKubernetesClientCertificateCredentialContract;

interface ApplicationExternalKubernetesClusterCommon {
  readonly namespace?: ApplicationProviderConfigString;
  readonly endpointPolicy?: KubernetesEndpointPolicy;
}

export interface ApplicationExternalKubeconfigKubernetesCluster
  extends ApplicationExternalKubernetesClusterCommon {
  readonly kind: 'external-kubernetes-cluster';
  readonly kubeconfig: ApplicationSecretSourceBinding<{
    readonly version: 'v1';
    readonly keys: { readonly kubeconfig: 'kubeconfig' };
  }>;
  readonly context?: ApplicationProviderConfigString;
  readonly endpoint?: never;
  readonly credentials?: never;
}

export interface ApplicationExternalEndpointKubernetesCluster
  extends ApplicationExternalKubernetesClusterCommon {
  readonly kind: 'external-kubernetes-cluster';
  readonly endpoint: ApplicationProviderConfigUrl;
  readonly credentials: ApplicationSecretSourceBinding<ApplicationKubernetesCredentialContract>;
  readonly kubeconfig?: never;
  readonly context?: never;
}

export type ApplicationExternalKubernetesCluster =
  | ApplicationExternalKubeconfigKubernetesCluster
  | ApplicationExternalEndpointKubernetesCluster;
export type ApplicationExternalKubernetesClusterOptions =
  | Omit<ApplicationExternalKubeconfigKubernetesCluster, 'kind'>
  | Omit<ApplicationExternalEndpointKubernetesCluster, 'kind'>;

export type ApplicationKubernetesCluster =
  | ApplicationCurrentKubernetesCluster
  | ApplicationExternalKubernetesCluster;

export const AWS = Object.freeze({
  account(options: Omit<ApplicationAwsAccount, 'kind'>): ApplicationAwsAccount {
    requireProviderConfigString(options.accountId, 'AWS accountId');
    requireProviderConfigString(options.region, 'AWS region');
    requireSecretConfigurationBinding(options.credentials, 'AWS credentials');
    return Object.freeze({ kind: 'aws-account', ...options });
  },
});

function assertApplicationAwsAccount(value: unknown, constructorName: string): asserts value is ApplicationAwsAccount {
  if (!isApplicationAwsAccount(value)) {
    throw new TypeError(`${constructorName}(...) requires AWS.account(...).`);
  }
  requireProviderConfigString(Reflect.get(value, 'accountId'), `${constructorName} AWS accountId`);
  requireProviderConfigString(Reflect.get(value, 'region'), `${constructorName} AWS region`);
  requireSecretConfigurationBinding(Reflect.get(value, 'credentials'), `${constructorName} AWS credentials`);
}

function isApplicationAwsAccount(value: unknown): value is ApplicationAwsAccount {
  return Boolean(value && typeof value === 'object' && Reflect.get(value, 'kind') === 'aws-account');
}

const applicationKubernetesClusterProviderToken = defineApplicationProvider<ApplicationKubernetesCluster>({
  interface: 'KubernetesCluster',
  version: 'v1alpha1',
  description: 'Named, bounded, host-mediated access to one Kubernetes cluster.',
  requirements: [
    'exact API resources, verbs, namespaces, and mutation ownership',
    'finite list/watch limits and host-enforced deadlines',
    'credentials and transports remain outside managed closures',
  ],
  guarantees: [
    'external bindings never imply cluster lifecycle ownership',
    'current and external implementations share one versioned capability protocol',
  ],
  runtime: {
    operations: {
      resources: {
        module: '@archimancy/archimancy/kubernetes-cluster-runtime',
        export: 'resourcesApplicationKubernetesCluster',
        access: { kind: 'provider', operations: ['connection.use'] },
      },
    },
    bind: () => ({}),
  },
  accepts(value): value is ApplicationKubernetesCluster {
    if (!value || typeof value !== 'object') return false;
    try {
      if (Reflect.get(value, 'kind') === 'current-kubernetes-cluster') {
        currentKubernetesClusterValue(value as ApplicationCurrentKubernetesCluster);
        return true;
      }
      if (Reflect.get(value, 'kind') === 'external-kubernetes-cluster') {
        externalKubernetesClusterValue(value as ApplicationExternalKubernetesClusterOptions);
        return true;
      }
      return false;
    } catch {
      return false;
    }
  },
});

export const KubernetesCluster = Object.freeze({
  named<const TName extends string>(name: TName): ApplicationKubernetesClusterHandle<ApplicationKubernetesCluster, TName> {
    return createApplicationKubernetesClusterHandle(
      applicationKubernetesClusterProviderToken.named(name),
    );
  },
  current(options: Omit<ApplicationCurrentKubernetesCluster, 'kind'> = {}): ApplicationCapabilityImplementation<ApplicationCurrentKubernetesCluster> {
    return maintainedBuiltInImplementation(applicationKubernetesClusterProviderToken, 'KubernetesCluster.current', currentKubernetesClusterValue(options), {
      runtimeAdapter: '@archimancy/archimancy/kubernetes-cluster-runtime',
      deploymentFamily: 'kubernetes',
      readiness: 'archimancy.kubernetes-cluster.current.readiness/v1alpha1',
      lifecycle: 'external',
      migration: 'archimancy.kubernetes-cluster.current.migration/v1alpha1',
    });
  },
  external(options: ApplicationExternalKubernetesClusterOptions): ApplicationCapabilityImplementation<ApplicationExternalKubernetesCluster> {
    return maintainedBuiltInImplementation(applicationKubernetesClusterProviderToken, 'KubernetesCluster.external', externalKubernetesClusterValue(options), {
      runtimeAdapter: '@archimancy/archimancy/kubernetes-cluster-runtime',
      deploymentFamily: 'kubernetes',
      readiness: 'archimancy.kubernetes-cluster.external.readiness/v1alpha1',
      lifecycle: 'external',
      migration: 'archimancy.kubernetes-cluster.external.migration/v1alpha1',
    });
  },
});

function currentKubernetesClusterValue(options: Omit<ApplicationCurrentKubernetesCluster, 'kind'>): ApplicationCurrentKubernetesCluster {
  if (options.namespace !== undefined) requireProviderConfigString(options.namespace, 'Kubernetes namespace');
  return Object.freeze({ kind: 'current-kubernetes-cluster', ...options });
}

function externalKubernetesClusterValue(options: ApplicationExternalKubernetesClusterOptions): ApplicationExternalKubernetesCluster {
    const kubeconfig = Reflect.get(options, 'kubeconfig');
    const endpoint = Reflect.get(options, 'endpoint');
    const credentials = Reflect.get(options, 'credentials');
    const context = Reflect.get(options, 'context');
    const hasKubeconfig = kubeconfig !== undefined;
    const hasEndpoint = endpoint !== undefined || credentials !== undefined;
    if (hasKubeconfig === hasEndpoint) {
      throw new TypeError('KubernetesCluster.external(...) requires exactly one of kubeconfig or endpoint + credentials.');
    }
    if (hasKubeconfig) {
      requireSecretConfigurationBinding(kubeconfig, 'Kubernetes kubeconfig');
      if (endpoint !== undefined || credentials !== undefined) {
        throw new TypeError('Kubernetes kubeconfig cannot be combined with endpoint or credentials.');
      }
      if (context !== undefined) requireProviderConfigString(context, 'Kubernetes context');
      if (options.namespace !== undefined) requireProviderConfigString(options.namespace, 'Kubernetes namespace');
      if (options.endpointPolicy !== undefined) assertKubernetesEndpointPolicy(options.endpointPolicy);
      return Object.freeze({
        kind: 'external-kubernetes-cluster',
        kubeconfig,
        ...(context !== undefined ? { context } : {}),
        ...(options.namespace !== undefined ? { namespace: options.namespace } : {}),
        ...(options.endpointPolicy !== undefined ? { endpointPolicy: options.endpointPolicy } : {}),
      }) as ApplicationExternalKubeconfigKubernetesCluster;
    } else {
      if (endpoint === undefined || credentials === undefined) {
        throw new TypeError('Kubernetes endpoint and credentials must be supplied together.');
      }
      requireProviderConfigUrl(endpoint, 'Kubernetes endpoint');
      requireSecretConfigurationBinding(credentials, 'Kubernetes credentials');
      if (context !== undefined) throw new TypeError('Kubernetes context is valid only with kubeconfig.');
      if (options.namespace !== undefined) requireProviderConfigString(options.namespace, 'Kubernetes namespace');
      if (options.endpointPolicy !== undefined) assertKubernetesEndpointPolicy(options.endpointPolicy);
      return Object.freeze({
        kind: 'external-kubernetes-cluster',
        endpoint,
        credentials,
        ...(options.namespace !== undefined ? { namespace: options.namespace } : {}),
        ...(options.endpointPolicy !== undefined ? { endpointPolicy: options.endpointPolicy } : {}),
      }) as ApplicationExternalEndpointKubernetesCluster;
    }
}

function assertKubernetesEndpointPolicy(value: KubernetesEndpointPolicy): void {
  if (
    !value
    || typeof value !== 'object'
    || !value.name?.trim()
    || !value.version?.trim()
    || value.scheme !== 'https'
    || !Array.isArray(value.hosts)
    || value.hosts.length === 0
    || value.hosts.some(host => typeof host !== 'string' || !host.trim())
    || !Array.isArray(value.ports)
    || value.ports.length === 0
    || value.ports.some(port => !Number.isSafeInteger(port) || port < 1 || port > 65_535)
    || value.redirects !== 'deny'
  ) {
    throw new TypeError('Kubernetes endpointPolicy must be a bounded HTTPS KubernetesEndpointPolicy with redirects denied.');
  }
}

export interface ApplicationKubernetesFiniteExecutionHostProvider {
  readonly kind: 'kubernetes-finite-execution-host';
  readonly cluster: ApplicationKubernetesCluster;
  readonly registry: ApplicationContainerRegistryProvider | ApplicationProviderBinding<ApplicationContainerRegistryProvider>;
  readonly namespace?: string;
}

export interface ApplicationAwsFiniteExecutionHostProvider {
  readonly kind: 'aws-finite-execution-host';
  readonly account: ApplicationAwsAccount;
  readonly registry: ApplicationContainerRegistryProvider | ApplicationProviderBinding<ApplicationContainerRegistryProvider>;
  readonly mode?: 'lambda' | 'fargate' | 'batch' | 'automatic';
}

export type ApplicationFiniteExecutionHostProvider =
  | ApplicationKubernetesFiniteExecutionHostProvider
  | ApplicationAwsFiniteExecutionHostProvider;

export interface ApplicationPostgresJobResultStoreProvider {
  readonly kind: 'postgres-job-result-store';
  readonly database: ApplicationCapabilityImplementation<ApplicationTransactionalDatabaseProvider> | ApplicationProviderBinding<ApplicationTransactionalDatabaseProvider>;
  readonly schema?: string;
}

export type ApplicationJobResultStoreProvider = ApplicationPostgresJobResultStoreProvider;

type ApplicationImplementationInput<T extends object> =
  | ApplicationCapabilityImplementation<T>
  | ApplicationProviderBinding<T>;

export interface ApplicationLocalJobRuntimeProvider {
  readonly kind: 'local-job-runtime';
  readonly maximumConcurrency?: number;
  readonly persistence?: 'memory' | 'application-database';
  readonly resultRetentionSeconds?: number;
}

export interface ApplicationKubernetesJobRuntimeProvider {
  readonly kind: 'kubernetes-job-runtime';
  readonly cluster: ApplicationKubernetesCluster;
  readonly namespace?: string;
  readonly maximumConcurrency?: number;
  readonly maximumDuration?: string;
  readonly resultRetentionSeconds?: number;
  /** Typed implementation dependencies remain graph-visible and private to this implementation. */
  readonly queue: ApplicationImplementationInput<ApplicationQueueProvider>;
  readonly executionHost: ApplicationImplementationInput<ApplicationFiniteExecutionHostProvider>;
  readonly results: ApplicationImplementationInput<ApplicationJobResultStoreProvider>;
  readonly scheduler: ApplicationImplementationInput<ApplicationSchedulerProvider>;
  readonly events: ApplicationImplementationInput<ApplicationEventLogProvider>;
}

export interface ApplicationAwsJobRuntimeProvider {
  readonly kind: 'aws-job-runtime';
  readonly account: ApplicationAwsAccount;
  readonly maximumConcurrency?: number;
  readonly maximumDuration?: string;
  readonly resultRetentionSeconds?: number;
  /** Typed implementation dependencies remain graph-visible and private to this implementation. */
  readonly queue: ApplicationImplementationInput<ApplicationQueueProvider>;
  readonly executionHost: ApplicationImplementationInput<ApplicationFiniteExecutionHostProvider>;
  readonly results: ApplicationImplementationInput<ApplicationJobResultStoreProvider>;
  readonly scheduler: ApplicationImplementationInput<ApplicationSchedulerProvider>;
  readonly events: ApplicationImplementationInput<ApplicationEventLogProvider>;
}

export type ApplicationJobRuntimeProvider =
  | ApplicationLocalJobRuntimeProvider
  | ApplicationKubernetesJobRuntimeProvider
  | ApplicationAwsJobRuntimeProvider;

export interface ApplicationPostgresManagedModelStoreProvider {
  readonly kind: 'postgres-managed-model-store';
  readonly database: ApplicationImplementationInput<ApplicationTransactionalDatabaseProvider>;
  readonly schema?: string;
}

export interface ApplicationKubernetesManagedModelStoreProvider {
  readonly kind: 'kubernetes-managed-model-store';
  readonly cluster: ApplicationKubernetesCluster;
}

export type ApplicationManagedModelStoreProvider =
  | ApplicationPostgresManagedModelStoreProvider
  | ApplicationKubernetesManagedModelStoreProvider;

export interface ApplicationDistributedOperatorRuntimeProvider {
  readonly kind: 'distributed-operator-runtime';
  readonly database: ApplicationImplementationInput<ApplicationTransactionalDatabaseProvider>;
  readonly scheduler: ApplicationImplementationInput<ApplicationSchedulerProvider>;
  readonly queue?: ApplicationImplementationInput<ApplicationQueueProvider>;
  readonly leaseDuration?: string;
  readonly resyncInterval?: string;
}

export interface ApplicationKubernetesOperatorRuntimeProvider {
  readonly kind: 'kubernetes-operator-runtime';
  readonly cluster: ApplicationKubernetesCluster;
  readonly namespace?: string;
  readonly leaseDuration?: string;
  readonly resyncInterval?: string;
}

export type ApplicationOperatorRuntimeProvider =
  | ApplicationDistributedOperatorRuntimeProvider
  | ApplicationKubernetesOperatorRuntimeProvider;

export interface ApplicationLocalSchedulerProvider {
  readonly kind: 'local-scheduler';
  readonly clock?: 'system' | 'controlled';
  readonly persistence?: 'memory' | 'application-database';
}

export interface ApplicationKubernetesCronJobSchedulerProvider {
  readonly kind: 'kubernetes-cronjob-scheduler';
  readonly namespace?: string;
  readonly maximumDefinitions?: number;
}

export interface ApplicationHatchetSchedulerProvider {
  readonly kind: 'hatchet-scheduler';
  readonly workflowEngine?: ApplicationHatchetWorkflowEngineProvider;
}

export interface ApplicationRivetSchedulerProvider {
  readonly kind: 'rivet-scheduler';
  readonly pool: string;
  readonly namespace?: string;
}

export interface ApplicationRivetSchedulerOptions {
  readonly pool?: string;
  readonly namespace?: string;
  readonly actorRuntime?: ApplicationCapabilityImplementation<ApplicationRivetActorRuntimeProvider>;
}

export interface ApplicationEventBridgeSchedulerProvider {
  readonly kind: 'eventbridge-scheduler';
  readonly account?: ApplicationAwsAccount;
  readonly groupName?: string;
  readonly roleArn?: string;
}

export interface ApplicationPostgresSchedulerProvider {
  readonly kind: 'postgres-scheduler';
  readonly database: ApplicationCapabilityImplementation<ApplicationTransactionalDatabaseProvider> | ApplicationProviderBinding<ApplicationTransactionalDatabaseProvider>;
  readonly pollIntervalSeconds?: number;
}

export type ApplicationSchedulerProvider =
  | ApplicationLocalSchedulerProvider
  | ApplicationKubernetesCronJobSchedulerProvider
  | ApplicationHatchetSchedulerProvider
  | ApplicationRivetSchedulerProvider
  | ApplicationEventBridgeSchedulerProvider
  | ApplicationPostgresSchedulerProvider;

export interface ApplicationLocalActorRuntimeProvider {
  readonly kind: 'deterministic-local-actors';
  readonly persistence?: 'memory' | 'application-database';
}

export interface ApplicationCelldActorRuntimeProvider {
  readonly kind: 'celld-actors';
  readonly cluster?: ApplicationKubernetesCluster;
  readonly registry?: ApplicationImplementationInput<ApplicationContainerRegistryProvider>;
  readonly operator?: ApplicationImplementationInput<ApplicationExternalCelldOperator>;
  readonly namespace?: string;
  readonly stateStore?: ApplicationObjectStorageProvider | ApplicationProviderBinding<ApplicationObjectStorageProvider>;
  readonly replicas?: number;
}

/** Connection to a Celld operator whose Kubernetes lifecycle belongs to another owner. */
export interface ApplicationExternalCelldOperator {
  readonly kind: 'external-celld-operator';
  readonly cluster: ApplicationKubernetesCluster;
  readonly crd: { readonly name: 'celldfleets.celld.archimancy.io'; readonly uid: string };
  readonly deployment: {
    readonly namespace: string;
    readonly name: string;
    readonly uid: string;
    readonly image: string;
    readonly replicas: number;
    readonly serviceAccountName: string;
  };
}

export interface ApplicationCelldOperatorProviderToken extends ApplicationQualifiableProviderToken<ApplicationExternalCelldOperator> {
  external(connection: Omit<ApplicationExternalCelldOperator, 'kind'>): ApplicationCapabilityImplementation<ApplicationExternalCelldOperator>;
}

/**
 * Rivet engine for application actors. With an `endpoint` it connects to an
 * engine whose lifecycle belongs to another owner, and the inputs match the
 * TypeKro Rivet control-plane composition's outputs. Without one, the
 * application owns the engine: on Local the API lifetime runs a pinned
 * `rivetdev/engine` container with its own volume and admin token. The
 * application declares `@archimancy/runtime-rivet` among its dependencies.
 */
export interface ApplicationRivetActorRuntimeProvider {
  readonly kind: 'rivet-actors';
  /**
   * Endpoint workloads join as engine nodes: the composition's `nodeEndpoint`.
   * HTTPS, cluster-internal HTTP (`*.svc` or `*.svc.cluster.local`), or
   * loopback HTTP for a local engine. Absent for an application-owned engine.
   */
  readonly endpoint?: string;
  /** Engine token: the composition's `<name>-token` Secret and its `token` key. Optional only for a loopback engine. */
  readonly token?: { readonly secret: ApplicationResourceRef; readonly key: string };
  /** Rivet namespace. Defaults to `default`. */
  readonly namespace: string;
  /** Engine node pool workloads join: the composition's `pool`. Defaults to `default`. */
  readonly pool: string;
}

export type ApplicationActorRuntimeProvider =
  | ApplicationLocalActorRuntimeProvider
  | ApplicationCelldActorRuntimeProvider
  | ApplicationRivetActorRuntimeProvider;

export interface ApplicationTelemetryPolicy {
  readonly apiVersion: 'archimancy.telemetryPolicy/v1alpha1';
  readonly logs: {
    readonly level: 'debug' | 'info' | 'warn' | 'error';
    readonly overrides: Readonly<Record<string, 'debug' | 'info' | 'warn' | 'error'>>;
    readonly debugSample: number;
  };
  readonly metrics: {
    readonly intervalSeconds: number;
    readonly cardinalityBudget: 'bounded';
  };
  readonly traces: {
    readonly headSample: number;
    readonly alwaysSampleErrors: boolean;
    readonly tailSample?: { readonly latencyGreaterThanSeconds: number };
  };
  readonly baggage: {
    readonly allowedKeys: readonly string[];
    readonly maximumBytes: number;
  };
  readonly redaction: {
    readonly deniedFields: readonly string[];
  };
}

export interface ApplicationTelemetryPolicyOptions {
  readonly logs?: {
    readonly level?: ApplicationTelemetryPolicy['logs']['level'];
    readonly overrides?: Readonly<Record<string, ApplicationTelemetryPolicy['logs']['level']>>;
    readonly sample?: { readonly debug?: number };
  };
  readonly metrics?: {
    readonly interval?: string;
    readonly cardinalityBudget?: 'bounded';
  };
  readonly traces?: {
    readonly headSample?: number;
    readonly alwaysSampleErrors?: boolean;
    readonly tailSample?: { readonly latency: string };
  };
  readonly baggage?: {
    readonly allowedKeys?: readonly string[];
    readonly maximumBytes?: number;
  };
  readonly redaction?: {
    readonly deniedFields?: readonly string[];
  };
}

interface ApplicationObservabilityProviderBase {
  readonly policy: ApplicationTelemetryPolicy;
  readonly retention: {
    readonly logs: string;
    readonly traces: string;
    readonly metrics: string;
  };
}

export interface ApplicationLocalObservabilityProvider extends ApplicationObservabilityProviderBase {
  readonly kind: 'local-otel';
  readonly endpoint?: string;
}

export interface ApplicationClickStackObservabilityProvider extends ApplicationObservabilityProviderBase {
  readonly kind: 'clickstack';
  readonly namespace?: string;
  readonly storageSize?: string;
  /**
   * Provider-specific ClickHouse Pod sizing. The maintained Kubernetes
   * lowering supplies a bounded Burstable default when this is omitted so a
   * real telemetry workload is never emitted as BestEffort.
   */
  readonly clickhouseResources?: {
    readonly requests?: {
      readonly cpu?: string;
      readonly memory?: string;
    };
    readonly limits?: {
      readonly cpu?: string;
      readonly memory?: string;
    };
  };
}

export interface ApplicationCloudWatchObservabilityProvider extends ApplicationObservabilityProviderBase {
  readonly kind: 'cloudwatch';
  readonly region?: string;
}

export interface ApplicationOtlpObservabilityProvider extends ApplicationObservabilityProviderBase {
  readonly kind: 'otlp';
  readonly endpoint: string;
  readonly protocol: 'http/protobuf';
  readonly signals: readonly ('traces' | 'metrics' | 'logs')[];
  readonly authentication?: {
    readonly secret: ApplicationResourceRef;
    readonly key: string;
    readonly header: string;
  };
  readonly tls: {
    readonly trust: 'system';
  } | {
    readonly trust: 'custom-ca';
    readonly certificateAuthority: ApplicationResourceRef;
    readonly key: string;
    readonly serverName?: string;
  };
}

/**
 * A deployment that provisions no telemetry backend. Workloads keep the
 * framework's in-process telemetry API but export nothing, and the provider
 * owns no deployment resource, network egress or credential.
 */
export interface ApplicationDisabledObservabilityProvider extends ApplicationObservabilityProviderBase {
  readonly kind: 'disabled';
}

export type ApplicationObservabilityProvider =
  | ApplicationDisabledObservabilityProvider
  | ApplicationLocalObservabilityProvider
  | ApplicationClickStackObservabilityProvider
  | ApplicationCloudWatchObservabilityProvider
  | ApplicationOtlpObservabilityProvider;

export interface ApplicationDuckDbLakehouseDatasetProvider {
  readonly kind: 'duckdb-dataset';
  readonly root?: string;
  /** Environment variable containing the cursor signing secret. Secret values never enter the graph. */
  readonly cursorSecretEnvironment?: string;
  readonly schemaRevision?: string;
  /** Maximum immutable delta files before the next publication compacts the logical snapshot. */
  readonly maximumObjectsPerSnapshot?: number;
  /** Number of published snapshot manifests retained as queryable history. */
  readonly retainedSnapshots?: number;
}

export interface ApplicationS3LakehouseDatasetProvider {
  readonly kind: 's3-dataset';
  readonly bucket: ApplicationProviderConfigString;
  readonly prefix?: ApplicationProviderConfigString;
  readonly region: ApplicationProviderConfigString;
  readonly catalog: ApplicationProviderConfigString;
  readonly schemaRevision?: string;
  readonly cursorSecretEnvironment?: string;
  readonly maximumObjectsPerSnapshot?: number;
  readonly retainedSnapshots?: number;
  /**
   * Explicitly authorizes retention cleanup to delete unretained immutable
   * dataset objects and their Glue snapshot tables. Publication itself never
   * implies this destructive lifecycle authority.
   */
  readonly forceDeleteUnretainedData?: boolean;
}

/**
 * Provider-neutral immutable lakehouse storage over an already selected
 * ObjectStorage implementation. Kubernetes can therefore reuse Rook/MinIO
 * credentials and endpoint bindings without pretending those services are
 * AWS Glue or Athena.
 */
export interface ApplicationObjectStorageLakehouseDatasetProvider {
  readonly kind: 'object-storage-dataset';
  readonly storage: ApplicationObjectStorageProvider;
  readonly prefix?: string;
  readonly schemaRevision?: string;
  readonly cursorSecretEnvironment?: string;
  readonly maximumObjectsPerSnapshot?: number;
  readonly retainedSnapshots?: number;
  readonly maximumRowsPerQuery?: number;
  readonly maximumScannedBytes?: number;
  /** Explicitly authorizes pruning this dataset's own unretained objects. */
  readonly forceDeleteUnretainedData?: boolean;
}

export interface ApplicationDuckDbLakehouseQueryProvider {
  readonly kind: 'duckdb-queries';
  readonly maximumConcurrentQueries?: number;
  readonly maximumRows?: number;
  readonly maximumScannedBytes?: number;
}

export interface ApplicationAthenaLakehouseQueryProvider {
  readonly kind: 'athena-queries';
  readonly workgroup: ApplicationProviderConfigString;
  readonly region: ApplicationProviderConfigString;
  readonly resultLocation: ApplicationProviderConfigString;
  readonly maximumConcurrentQueries?: number;
  readonly maximumRows?: number;
  readonly maximumScannedBytes?: number;
}

export interface ApplicationObjectStorageLakehouseQueryProvider {
  readonly kind: 'object-storage-queries';
  readonly maximumConcurrentQueries?: number;
  readonly maximumRows?: number;
  readonly maximumScannedBytes?: number;
}

export type ApplicationIcebergRestAuth =
  | { readonly kind: 'none' }
  | { readonly kind: 'sigv4'; readonly region: ApplicationProviderConfigString; readonly signingName?: string }
  | { readonly kind: 'bearer'; readonly tokenSecretEnvironment: string }
  | { readonly kind: 'oauth2'; readonly credentialSecretEnvironment: string; readonly scope?: string; readonly tokenEndpoint?: ApplicationProviderConfigUrl };

export type ApplicationIcebergCatalogBinding =
  | {
    readonly kind: 's3-tables';
    readonly tableBucketArn: ApplicationProviderConfigString;
    readonly region: ApplicationProviderConfigString;
    readonly endpoint?: ApplicationProviderConfigUrl;
    readonly namespace: ApplicationProviderConfigString;
    readonly table?: ApplicationProviderConfigString;
  }
  | {
    readonly kind: 'rest';
    readonly uri: ApplicationProviderConfigUrl;
    readonly warehouse: ApplicationProviderConfigString;
    readonly namespace: ApplicationProviderConfigString;
    readonly table?: ApplicationProviderConfigString;
    readonly prefix?: string;
    readonly auth?: ApplicationIcebergRestAuth;
  }
  | {
    readonly kind: 'local-directory';
    readonly root?: string;
    readonly namespace?: string;
    readonly table?: string;
  };

export type ApplicationIcebergEngineBinding =
  | { readonly kind: 'duckdb'; readonly threads?: number; readonly memoryLimit?: string; readonly extensionDirectory?: string }
  | { readonly kind: 'polars'; readonly pythonBin?: string; readonly image?: string; readonly serviceAccount?: string; readonly resources?: { readonly cpu?: string; readonly memory?: string } };

/**
 * Columnar Apache Iceberg dataset provider over an Iceberg REST catalog
 * (such as AWS S3 Tables or a generic REST catalog) or a local directory warehouse,
 * paired with an injectable execution engine (`duckdb` in-process or `polars` Python job).
 */
export interface ApplicationIcebergLakehouseDatasetProvider {
  readonly kind: 'iceberg-dataset';
  readonly catalog: ApplicationIcebergCatalogBinding;
  readonly engine?: ApplicationIcebergEngineBinding;
  readonly schemaRevision?: string;
  readonly cursorSecretEnvironment?: string;
  readonly maximumObjectsPerSnapshot?: number;
  readonly retainedSnapshots?: number;
  readonly maximumRowsPerQuery?: number;
  readonly maximumScannedBytes?: number;
  readonly forceDeleteUnretainedData?: boolean;
}

/**
 * Columnar Apache Iceberg query provider with an injectable execution engine.
 * Reads the matching dataset's Iceberg catalog unless an explicit catalog override is supplied.
 */
export interface ApplicationIcebergLakehouseQueryProvider {
  readonly kind: 'iceberg-queries';
  readonly catalog?: ApplicationIcebergCatalogBinding;
  readonly engine?: ApplicationIcebergEngineBinding;
  readonly maximumConcurrentQueries?: number;
  readonly maximumRows?: number;
  readonly maximumScannedBytes?: number;
}

/**
 * Explicit target disposition used when a beta lakehouse capability requires
 * an independently qualified external provider. It keeps the semantic graph
 * portable without fabricating a runtime implementation for that target.
 */
export interface ApplicationQualifiedLakehouseProviderRequired {
  readonly kind: 'qualified-lakehouse-provider-required';
  readonly reason: string;
}

export type ApplicationLakehouseDatasetProvider = ApplicationDuckDbLakehouseDatasetProvider | ApplicationS3LakehouseDatasetProvider | ApplicationObjectStorageLakehouseDatasetProvider | ApplicationIcebergLakehouseDatasetProvider | ApplicationQualifiedLakehouseProviderRequired;
export type ApplicationLakehouseQueryProvider = ApplicationDuckDbLakehouseQueryProvider | ApplicationAthenaLakehouseQueryProvider | ApplicationObjectStorageLakehouseQueryProvider | ApplicationIcebergLakehouseQueryProvider | ApplicationQualifiedLakehouseProviderRequired;

export interface ApplicationClickHouseAnalyticalDatabaseProvider {
  readonly kind: 'clickhouse';
  /** Typed desired-state switch for analytical storage and projection workers. */
  readonly enabled?: boolean;
  readonly name?: string;
  readonly namespace?: string;
  readonly provision?: boolean;
  readonly version?: string;
  readonly storageSize?: string;
  readonly storageClassName?: string;
  readonly endpoint?: string | ApplicationConfigSourceBinding<URL>;
  readonly database?: ApplicationExternalPostgresConfigString;
  readonly credentialsSecret?: ApplicationResourceRef;
  readonly usernameKey?: string;
  readonly passwordKey?: string;
  /** Secret-safe external connection provenance retained for deployment projection. */
  readonly externalConnection?: ApplicationExternalClickHouseEnvironmentConnection;
}

export interface ApplicationPostgresAnalyticalDatabaseProvider {
  readonly kind: 'postgres-analytics';
  /**
   * Reuses a declared transactional PostgreSQL authority through a distinct
   * analytical adapter. The adapter does not broaden the source database's
   * mutation or transaction authority.
   */
  readonly database:
    | ApplicationTransactionalDatabaseProvider
    | ApplicationProviderBinding<ApplicationTransactionalDatabaseProvider>;
  readonly schema: string;
}

export type ApplicationAnalyticalDatabaseProvider =
  | ApplicationClickHouseAnalyticalDatabaseProvider
  | ApplicationPostgresAnalyticalDatabaseProvider;

export interface ApplicationExternalPostgresSecretConnectionOptions
  extends Omit<
    ApplicationPostgresTransactionalDatabaseOptions,
    'ownership' | 'provision' | 'connectionSecret' | 'connectionSecretKey'
  > {
  readonly connection?: {
    readonly secretName: string;
    readonly key?: string;
    readonly namespace?: string;
  };
}

export type ApplicationExternalPostgresConfigString =
  | string
  | ApplicationConfigSourceBinding<string>;

export type ApplicationExternalPostgresConfigInteger =
  | number
  | ApplicationConfigSourceBinding<number>;

export interface ApplicationExternalPostgresEnvironmentConnection {
  readonly kind: 'environment';
  readonly host: ApplicationExternalPostgresConfigString;
  readonly port: ApplicationExternalPostgresConfigInteger;
  readonly database: ApplicationExternalPostgresConfigString;
  readonly user: ApplicationSecretSourceBinding<unknown>;
  readonly password: ApplicationSecretSourceBinding<unknown>;
  readonly tls?: {
    readonly mode: 'disable' | 'require' | 'verify-ca' | 'verify-full';
    readonly ca?: ApplicationSecretSourceBinding<unknown>;
  };
}

export type ApplicationExternalPostgresDatabaseOptions =
  | ApplicationExternalPostgresSecretConnectionOptions
  | (Omit<
      ApplicationPostgresTransactionalDatabaseOptions,
      'ownership' | 'provision' | 'connectionSecret' | 'connectionSecretKey' | 'database'
    > & Omit<ApplicationExternalPostgresEnvironmentConnection, 'kind'>);

export interface ApplicationExternalClickHouseConnection {
  readonly endpoint: string;
  readonly database?: string;
  readonly credentialsSecretName?: string;
  readonly credentialsSecretNamespace?: string;
  readonly usernameKey?: string;
  readonly passwordKey?: string;
}

export interface ApplicationExternalClickHouseEnvironmentConnection {
  readonly kind: 'environment';
  readonly endpoint: string | ApplicationConfigSourceBinding<URL>;
  readonly database?: ApplicationExternalPostgresConfigString;
  /** JSON object with non-empty `username` and `password` string properties. */
  readonly credentials: ApplicationSecretSourceBinding<{
    readonly format: 'json';
    readonly properties: readonly ['username', 'password'];
  }>;
}

export type ApplicationExternalClickHouseOptions =
  | {
      readonly name?: string;
      readonly namespace?: string;
      readonly endpoint: ApplicationExternalClickHouseEnvironmentConnection['endpoint'];
      readonly database?: ApplicationExternalClickHouseEnvironmentConnection['database'];
      readonly credentials: ApplicationExternalClickHouseEnvironmentConnection['credentials'];
    }
  | {
      readonly name?: string;
      readonly namespace?: string;
      readonly connection: ApplicationExternalClickHouseConnection;
    }
  | (Omit<
      ApplicationClickHouseAnalyticalDatabaseProvider,
      'kind' | 'provision' | 'credentialsSecret' | 'endpoint'
    > & {
      readonly endpoint: string;
      readonly credentialsSecretName?: string;
      readonly credentialsSecretNamespace?: string;
    });

export type ApplicationContainerRegistryEndpoint =
  | { readonly kind: 'origin'; readonly origin: ApplicationProviderConfigString;
      /** Optional node-visible host for the same registry authority and port. */
      readonly pullHost?: ApplicationProviderConfigString }
  | {
      readonly kind: 'kubernetes-node-port';
      readonly namespace: string;
      readonly service: string;
      readonly port: number;
      readonly protocol: 'http' | 'https';
      /** Optional deployer/BuildKit-visible host. Defaults to the selected node's InternalIP. */
      readonly publishHost?: ApplicationProviderConfigString;
      /** Optional node-runtime-visible host used in rendered immutable image references. */
      readonly pullHost?: ApplicationProviderConfigString;
    };

export interface ApplicationContainerRegistrySecretRef
  extends Omit<ApplicationResourceRef, 'apiVersion' | 'kind' | 'name' | 'namespace'> {
  readonly apiVersion: 'v1';
  readonly kind: 'Secret';
  readonly name: string;
  readonly namespace: string;
}

export interface ApplicationContainerRegistryCredentialSecret extends ApplicationContainerRegistrySecretRef {
  /** Non-secret fixed username paired with passwordKey; mutually exclusive with usernameKey. */
  readonly username?: string;
  readonly usernameKey?: string;
  readonly passwordKey?: string;
  readonly dockerConfigJsonKey?: string;
}

export interface ApplicationHarborProjectManagement {
  /** Harbor administrator credential coordinates. Values are resolved only during deployment. */
  readonly adminCredentials: ApplicationContainerRegistryCredentialSecret;
  /** Namespace where purpose-scoped push and pull robot Secrets are reconciled. */
  readonly secretNamespace: string;
  readonly pushRobotName?: string;
  readonly pushSecretName?: string;
  readonly pullRobotName?: string;
  readonly pullSecretName?: string;
  readonly storageLimitBytes?: number;
  readonly autoScan?: boolean;
  readonly autoSbomGeneration?: boolean;
  readonly immutableTags?: {
    readonly repositoryPattern?: string;
    readonly tagPattern?: string;
  };
  readonly retention?: {
    readonly keepMostRecent: number;
    readonly scheduleCron?: string;
    readonly repositoryPattern?: string;
    readonly tagPattern?: string;
    readonly includeUntagged?: boolean;
  };
  /**
   * Lifecycle of the installation-scoped Harbor project. Retention is the
   * default. Deletion is deliberately explicit because purging repositories
   * is irreversible and happens only after the KRO instance has finalized.
   */
  readonly projectLifecycle?: {
    readonly deletionPolicy: 'retain' | 'delete';
    readonly purgeRepositories?: boolean;
    readonly timeoutMs?: number;
  };
}

export interface ApplicationContainerRegistryTls {
  readonly plainHttp?: boolean;
  readonly insecure?: boolean;
  /** Public CA trust may be read from a file at deployment time; credential material is never accepted here. */
  readonly caFile?: string;
}

export interface ApplicationOrbstackContainerRegistryProvider {
  readonly kind: 'orbstack-container-registry';
}

export interface ApplicationEcrContainerRegistryProvider extends Partial<Omit<ApplicationOciContainerRegistryProvider, 'kind'>> {
  readonly kind: 'ecr';
  readonly account: ApplicationAwsAccount;
  readonly repositoryPrefix?: string;
}

export interface ApplicationOciContainerRegistryProvider {
  readonly kind: 'oci-container-registry';
  readonly endpoint: ApplicationContainerRegistryEndpoint;
  readonly repositoryPrefix?: string;
  readonly pushCredentials?: ApplicationContainerRegistryCredentialSecret;
  /** Least-privilege dockerconfig Secret already projected into each consuming namespace. */
  readonly pullSecret?: ApplicationContainerRegistrySecretRef;
  readonly tls?: ApplicationContainerRegistryTls;
}

export interface ApplicationHarborContainerRegistryProvider
  extends Omit<ApplicationOciContainerRegistryProvider, 'kind' | 'repositoryPrefix' | 'pushCredentials' | 'pullSecret'> {
  readonly kind: 'harbor-container-registry';
  readonly project: string;
  readonly pushCredentials: ApplicationContainerRegistryCredentialSecret;
  readonly pullSecret: ApplicationContainerRegistrySecretRef;
  readonly management?: ApplicationHarborProjectManagement;
  readonly installation?: ApplicationHarborInstallation;
}

type ConfigurableHarborSpec<TSpec extends { readonly exposure: { readonly externalUrl: string } }> =
  Omit<TSpec, 'exposure'> & { readonly exposure: Omit<TSpec['exposure'], 'externalUrl'>
    & { readonly externalUrl: ApplicationProviderConfigString } };

/** A declared TypeKro installation, including its explicit infrastructure and Secret inputs. */
export interface ApplicationTypeKroHarborInstallation {
  readonly kind: 'typekro-harbor-installation';
  readonly spec: ConfigurableHarborSpec<HarborLocalInstallationConfig>
    | ConfigurableHarborSpec<HarborProductionInstallationConfig>;
  /** Explicitly manage administrator/component credentials; omitted references remain injected. */
  readonly credentials?: { readonly kind: 'generated' };
  /** Exact selected Rook object-storage capability behind the Harbor S3 projection. */
  readonly objectStorage?: ApplicationS3ObjectStorageProvider;
}

export type ApplicationTypeKroHarborInstallationOptions =
  ApplicationTypeKroHarborInstallation['spec']
  & Pick<ApplicationTypeKroHarborInstallation, 'credentials'>
  & { readonly dependencies?: {
    readonly objectStorage: ApplicationImplementationInput<ApplicationObjectStorageProvider>;
  } };

/** Connection parameters for an installation owned outside this application. */
export interface ApplicationExternalHarborInstallation {
  readonly kind: 'external-harbor-installation';
  /** Exact Kubernetes connection when this existing installation is cluster-hosted. */
  readonly cluster?: ApplicationKubernetesCluster;
  readonly endpoint: ApplicationContainerRegistryEndpoint;
  readonly adminCredentials: ApplicationContainerRegistryCredentialSecret;
  readonly tls?: ApplicationContainerRegistryTls;
}

export type ApplicationHarborInstallation = ApplicationTypeKroHarborInstallation | ApplicationExternalHarborInstallation;

export interface ApplicationHarborInstallationProviderToken extends ApplicationQualifiableProviderToken<ApplicationHarborInstallation> {
  typekro(options: ApplicationTypeKroHarborInstallationOptions): ApplicationCapabilityImplementation<ApplicationTypeKroHarborInstallation>;
  external(connection: Omit<ApplicationExternalHarborInstallation, 'kind'>): ApplicationCapabilityImplementation<ApplicationExternalHarborInstallation>;
}

export type ApplicationHarborContainerRegistryOptions =
  | {
      readonly installation: ApplicationImplementationInput<ApplicationHarborInstallation>;
      readonly project: string;
      readonly management: Omit<ApplicationHarborProjectManagement, 'adminCredentials'>;
      readonly tls?: ApplicationContainerRegistryTls;
      /** Node-visible alias for the installation's selected endpoint. */
      readonly pullHost?: ApplicationProviderConfigString;
      readonly endpoint?: never;
      readonly pushCredentials?: never;
      readonly pullSecret?: never;
    }
  | (Omit<ApplicationHarborContainerRegistryProvider, 'kind' | 'installation' | 'pushCredentials' | 'pullSecret' | 'management'> & {
      readonly management: ApplicationHarborProjectManagement;
      readonly pushCredentials?: never;
      readonly pullSecret?: never;
    })
  | Omit<ApplicationHarborContainerRegistryProvider, 'kind' | 'installation' | 'management'>;

export type ApplicationContainerRegistryProvider =
  | ApplicationOrbstackContainerRegistryProvider
  | ApplicationEcrContainerRegistryProvider
  | ApplicationOciContainerRegistryProvider
  | ApplicationHarborContainerRegistryProvider;

export type ApplicationRequestAdmission = import('@archimancy/core').ApplicationRequestAdmission;
export type ApplicationRequestIdentityEvidence = import('@archimancy/core').ApplicationRequestIdentityEvidence;
export type ApplicationIdentityAuthenticationResult = ApplicationRequestAdmission | ApplicationRequestIdentityEvidence;

export type ApplicationOptionalIdentityResult =
  | { readonly state: 'absent' }
  | { readonly state: 'authenticated'; readonly admission: ApplicationIdentityAuthenticationResult }
  | { readonly state: 'rejected' };

/** Framework services handed to an identity provider's HTTP surface with a request. */
export interface ApplicationIdentityHttpContext {
  /**
   * Present on the placement that runs an approval gate, for requests under
   * `approvalsPath`: read and decide the signed-in person's own call
   * approvals.
   */
  readonly approvals?: ApplicationApprovalDecisions;
  /** A dedicated form-binding key derived at the approval placement. */
  readonly approvalBindingSecret?: string;
  /** The application's public approval page base (`publicRoutes.approvalsPath`, default `/approvals`). */
  readonly approvalsPath?: string;
  /** The application's public account page base (`publicRoutes.accountPath`, default `/account`). */
  readonly accountPath?: string;
  /** The application's public gateway base path (`publicRoutes.basePath`, e.g. `'/api'`). */
  readonly basePath?: string;
  /** The application's public identity HTTP prefix (e.g. `'/api/identity'`). */
  readonly identityBasePath?: string;
}

export interface ApplicationIdentityProvider<TAdmission extends ApplicationIdentityAuthenticationResult = ApplicationRequestAdmission> {
  readonly kind: 'identity-provider';
  readonly infrastructure?: ApplicationIdentityInfrastructure;
  /** Compiler-readable fixed admission for the explicitly starter-only deterministic provider. */
  readonly deterministicAdmission?: ApplicationRequestAdmission;
  readonly authenticationMode?: 'provider-evidence';
  /** Returns undefined for provider-recognized missing, expired, or inactive credentials. */
  authenticate(request: Request): TAdmission | undefined | Promise<TAdmission | undefined>;
  /** Optional authentication may separately distinguish absent and rejected credentials. */
  authenticateOptional?(request: Request): ApplicationOptionalIdentityResult | Promise<ApplicationOptionalIdentityResult>;
  /**
   * Optional complete provider-neutral identity HTTP surface. The generated
   * application host routes the bounded framework identity protocol here;
   * provider-native payloads remain behind this callback.
   */
  handle?(request: Request, context?: ApplicationIdentityHttpContext): Response | Promise<Response>;
  /** Bounded credential-free capability probe used by generated workload readiness. */
  ready?(): void | Promise<void>;
}

export interface ApplicationIdentityProviderDependencies {
  /**
   * Server-side admission may consult authoritative application state (for
   * example, to promote an untrusted workspace selector into trusted
   * context). The dependency remains compiler metadata: credentials are
   * projected only into the generated server workload that executes
   * `authenticate`.
   */
  readonly database?: ApplicationProviderBinding<ApplicationTransactionalDatabaseProvider>;
}

export interface ApplicationOAuthAuthorizationServerProvider {
  readonly kind: 'oauth-authorization-server';
  readonly name: string;
  readonly infrastructure?: ApplicationIdentityInfrastructure;
  decide(input: {
    readonly flow: ApplicationOAuthAuthorizationFlowRecord;
    readonly decision: 'approve' | 'deny';
    readonly idempotencyKey: string;
  }): Promise<ApplicationOAuthProviderDecision>;
  /** Bounded credential-free capability probe used by generated workload readiness. */
  ready?(): void | Promise<void>;
}

type ConfigurableOrySpec<TSpec extends OryIdentityStackConfig> =
  Omit<TSpec, 'kratos'> & { readonly kratos?: Omit<NonNullable<TSpec['kratos']>, 'publicBaseUrl'>
    & { readonly publicBaseUrl?: ApplicationProviderConfigString } };

export interface ApplicationIdentityInfrastructure {
  readonly kind: 'ory';
  readonly stack: 'identity' | 'platform';
  readonly provision?: boolean;
  readonly spec: ConfigurableOrySpec<OryIdentityStackConfig> | ConfigurableOrySpec<OryPlatformStackConfig>;
  readonly deletionPolicy: 'retain' | 'delete';
  readonly timeoutMs?: number;
}

export interface ApplicationAuthorizationRequest {
  readonly principal: import('@archimancy/core').ApplicationPrincipal;
  readonly action: string;
  readonly resource?: ApplicationResourceRef & { readonly id?: string };
  readonly context: Readonly<Record<string, unknown>>;
}

export interface ApplicationAuthorizationDecision {
  readonly allowed: boolean;
  /** Provider policy or relationship revision used to invalidate admitted cursors and cached decisions. */
  readonly version: string;
  readonly reason?: string;
}

/** Provider-neutral policy/relationship decision service. Domain code retains final authorization policy. */
export interface ApplicationAuthorizationProvider {
  readonly kind: 'application-authorization';
  decide(request: ApplicationAuthorizationRequest): ApplicationAuthorizationDecision | Promise<ApplicationAuthorizationDecision>;
  /** Bounded credential-free capability probe used by generated workload readiness. */
  ready?(): void | Promise<void>;
}


export interface ApplicationKubernetesHostProvider {
  readonly kind: 'kubernetes-application-host';
  readonly cluster?: ApplicationKubernetesCluster;
  readonly registry?: ApplicationImplementationInput<ApplicationContainerRegistryProvider>;
  readonly namespace?: string;
  readonly name?: string;
  /** Immutable target image reference. Omit for a locally built digest-tagged image. */
  readonly image?: string;
  readonly imagePullPolicy?: 'Always' | 'IfNotPresent' | 'Never';
  readonly replicas?: number;
  readonly port?: number;
  readonly serviceAccountName?: string;
  readonly cursorSecret?: { readonly name?: string; readonly key?: string };
  readonly resources?: {
    readonly requests?: { readonly cpu?: string; readonly memory?: string };
    readonly limits?: { readonly cpu?: string; readonly memory?: string };
  };
  /** Optional Kubernetes `autoscaling/v2` HPA scaling behavior configuration. */
  readonly autoscaling?: ApplicationAutoscalingSpec;
  readonly scheduling?: ApplicationPodScheduling;
}

/** Provider-neutral host placement lowered by the selected deployment target. */
export interface ApplicationManagedHostProvider {
  readonly kind: 'managed-application-host';
  readonly namespace?: string;
  readonly name?: string;
  /** Immutable target image reference. Omit for a compiler-owned artifact. */
  readonly image?: string;
  readonly replicas?: number;
  readonly port?: number;
  readonly resources?: ApplicationKubernetesHostProvider['resources'];
  /** Optional Kubernetes `autoscaling/v2` HPA scaling behavior configuration. */
  readonly autoscaling?: ApplicationAutoscalingSpec;
  readonly scheduling?: ApplicationPodScheduling;
}

/** Native AWS application hosting selected beneath the semantic host capability. */
export interface ApplicationAwsHostProvider
  extends Omit<ApplicationManagedHostProvider, 'kind' | 'namespace'> {
  readonly kind: 'aws-application-host';
  readonly account: ApplicationAwsAccount;
  readonly registry: ApplicationImplementationInput<ApplicationContainerRegistryProvider>;
}

export type ApplicationHostProvider =
  | ApplicationManagedHostProvider
  | ApplicationKubernetesHostProvider
  | ApplicationAwsHostProvider;

/** Native local PostgreSQL; connection values are resolved only by deployment authority. */
export interface ApplicationLocalPostgresTransactionalDatabaseProvider {
  readonly kind: 'local-postgres';
  readonly context?: string | ApplicationConfigSourceBinding<string>;
  readonly image?: string | ApplicationConfigSourceBinding<string>;
  /** Concrete, public physical identity; no port/name is inferred from a profile or target. */
  readonly physical?: {
    readonly port: number;
    readonly containerName: string;
    readonly volumeName: string;
  };
  readonly maxConnections?: number | ApplicationConfigSourceBinding<number>;
  /** Omitted credentials are generated and retained by the authorized execution boundary. */
  readonly administratorCredential?: ApplicationSecretSourceBinding<unknown>;
  readonly runtimeCredential?: ApplicationSecretSourceBinding<unknown>;
  /**
   * Required PostgreSQL trusted-context/RLS policy admitted at declaration.
   * `local()` accepts only kind `postgresRls` with default `required`; a
   * binding never inherits an inferred or global policy from this field.
   * Stored as a digest-safe frozen identity snapshot. The validated live
   * policy remains private to the authoring process, not provider configuration.
   */
  readonly access?: ApplicationPostgresRlsAccessSnapshot;
  readonly retention: 'retain';
}

/**
 * Embedded PGlite, owned by the one process that runs the application (a
 * satellite install). Its data directory belongs to that process; nothing is
 * deployed and no connection leaves it.
 */
export interface ApplicationPgliteTransactionalDatabaseProvider {
  readonly kind: 'pglite';
  readonly retention: 'retain';
}

export type ApplicationLocalPostgresDatabaseOptions = Omit<ApplicationLocalPostgresTransactionalDatabaseProvider, 'kind' | 'retention' | 'access'> & {
  /** Author with `postgres.rls(...)`; stored as a digest-safe frozen snapshot. */
  readonly access?: ApplicationPostgresRlsPolicy;
};

export interface ApplicationPostgresDatabaseConstructor {
  (options?: ApplicationPostgresTransactionalDatabaseOptions): ApplicationCapabilityImplementation<ApplicationPostgresTransactionalDatabaseProvider>;
  local(options?: ApplicationLocalPostgresDatabaseOptions): ApplicationCapabilityImplementation<ApplicationLocalPostgresTransactionalDatabaseProvider>;
  /** Embedded PGlite in the application's own process (a satellite install's store). */
  pglite(): ApplicationCapabilityImplementation<ApplicationPgliteTransactionalDatabaseProvider>;
}

export type ApplicationPostgresTransactionalDatabaseOptions = Omit<ApplicationPostgresTransactionalDatabaseProvider, 'kind'>;

export interface ApplicationPostgresTransactionalDatabaseProvider {
  readonly kind: 'postgres';
  /** Explicit server connection capacity for an owned database; does not resize client pools. */
  readonly maxConnections?: number;
  /** Stable logical provider identity used by the application graph. */
  readonly name?: string;
  /** Physical CloudNativePG Cluster name. Defaults to the logical provider name. */
  readonly clusterName?: string;
  readonly namespace?: string;
  readonly database?: string;
  readonly provision?: boolean;
  /**
   * Selects the provider lifecycle boundary. Graph ownership is the compact
   * default and therefore deletes the cluster with the Application instance.
   * A separately owned direct graph node is required for honest retained-data semantics.
   */
  readonly ownership?: 'application-graph' | 'direct-provisioned' | 'external';
  readonly lifecycle?: {
    readonly deletionPolicy: 'delete' | 'retain';
  };
  readonly instances?: number;
  readonly storage?: { readonly size: string; readonly storageClassName?: string };
  /** Provider-neutral backup intent lowered to the selected PostgreSQL implementation. */
  readonly backup?: ApplicationPostgresBackupPolicy;
  readonly resources?: {
    readonly requests?: { readonly cpu?: string; readonly memory?: string };
    readonly limits?: { readonly cpu?: string; readonly memory?: string };
  };
  readonly cluster?: ApplicationResourceRef;
  readonly connectionSecret?: ApplicationResourceRef;
  readonly connectionSecretKey?: string;
  /** Secret-safe external connection provenance retained for deployment projection. */
  readonly externalConnection?: ApplicationExternalPostgresEnvironmentConnection;
  readonly migrations?: ApplicationTransactionalDatabaseMigrationPolicy;
  readonly runtime?: ApplicationProviderRuntimeContract;
  readonly readiness?: ApplicationPostgresReadinessPolicy;
}

/** Maintained AWS Aurora PostgreSQL implementation selected by an AWS profile. */
export interface ApplicationAuroraPostgresTransactionalDatabaseProvider extends Omit<ApplicationPostgresTransactionalDatabaseProvider, 'kind' | 'maxConnections'> {
  readonly kind: 'aurora-postgresql';
  readonly account: ApplicationAwsAccount;
  readonly name?: string;
  readonly database?: string;
  readonly engineVersion?: string;
  readonly readers?: number;
  readonly minimumCapacity?: number;
  readonly maximumCapacity?: number;
  readonly retention?: 'retain' | 'delete';
  readonly migrations?: ApplicationTransactionalDatabaseMigrationPolicy;
}

export interface ApplicationPostgresBackupPolicy {
  /** Disables scheduling while preserving the declared recovery wiring. */
  readonly enabled?: boolean;
  /** Six-field cron expression understood by CloudNativePG. */
  readonly schedule: string;
  /** CloudNativePG duration such as `7d` or `4w`. */
  readonly retentionPolicy: string;
  readonly immediate?: boolean;
  readonly target?: 'primary' | 'prefer-standby';
  readonly destination:
    | {
        readonly kind: 'volume-snapshot';
        readonly className?: string;
        readonly online?: boolean;
      }
    | {
        readonly kind: 's3';
        readonly destinationPath: string;
        readonly endpoint?: string;
        readonly credentialsSecret: ApplicationResourceRef;
        readonly accessKeyIdKey?: string;
        readonly secretAccessKeyKey?: string;
        /** Optional key in credentialsSecret containing the S3 region for CNPG. */
        readonly regionKey?: string;
      };
}

export interface ApplicationPostgresClusterSpec {
  readonly instances: number;
  readonly postgresql?: { readonly parameters: { readonly max_connections: string } };
  readonly storage: { readonly size: string; readonly storageClass?: string };
  readonly resources?: ApplicationPostgresTransactionalDatabaseProvider['resources'];
  readonly bootstrap: { readonly initdb: { readonly database: string; readonly owner: string } };
  readonly backup?: {
    readonly retentionPolicy: string;
    readonly target: 'primary' | 'prefer-standby';
    readonly volumeSnapshot?: {
      readonly className?: string;
      readonly online: boolean;
    };
    readonly barmanObjectStore?: {
      readonly destinationPath: string;
      readonly endpointURL?: string;
      readonly s3Credentials: {
        readonly accessKeyId: { readonly name: string; readonly key: string };
        readonly secretAccessKey: { readonly name: string; readonly key: string };
        readonly region?: { readonly name: string; readonly key: string };
      };
      readonly data: { readonly compression: string; readonly jobs: number; readonly immediateCheckpoint: boolean };
      readonly wal: { readonly compression: string; readonly maxParallel: number };
    };
  };
}

export interface ApplicationTransactionalDatabaseMigrationPolicy extends ApplicationMigrationContract {
  readonly jobName?: string;
  readonly apply?: 'manual' | 'generatedJob';
}

export type ApplicationGeneratedTransactionalDatabaseMigrationJobOptions = Omit<Partial<ApplicationTransactionalDatabaseMigrationPolicy>, 'strategy' | 'apply'>;

export interface ApplicationPostgresReadinessPolicy {
  readonly waitForClusterReady?: boolean;
  readonly timeoutSeconds?: number;
  readonly condition?: string;
}

export interface ApplicationValkeyIndexBackend {
  readonly kind: 'valkey';
  readonly provisioner?: 'deployment' | 'hyperspike';
  readonly name?: string;
  readonly namespace?: string;
  readonly host?: string;
  readonly port?: number;
  readonly image?: string;
  readonly provision?: boolean;
  /** Shared Hyperspike operator prerequisite used by the TypeKro-backed provisioner. */
  readonly operator?: {
    readonly provision?: boolean;
    readonly name?: string;
    readonly namespace?: string;
    readonly version?: string;
  };
  readonly topology?: {
    readonly shards?: number;
    readonly replicas?: number;
  };
  readonly authentication?: {
    readonly mode: 'anonymous' | 'password';
    readonly secret?: ApplicationResourceRef;
    readonly key?: string;
  };
  readonly storage?: {
    readonly size: string;
    readonly storageClassName?: string;
  };
  readonly resources?: {
    readonly requests?: { readonly cpu?: string; readonly memory?: string };
    readonly limits?: { readonly cpu?: string; readonly memory?: string };
  };
  readonly spec?: Readonly<Record<string, unknown>>;
}

export type ApplicationSearchCapability =
  | 'text'
  | 'filters'
  | 'sort'
  | 'facets'
  | 'highlights'
  | 'fuzzy'
  | 'vector'
  | 'openSearchQuery';

export interface ApplicationPostgresSearchProvider {
  readonly kind: 'postgres-search';
  readonly database:
    | ApplicationTransactionalDatabaseProvider
    | ApplicationProviderBinding<ApplicationTransactionalDatabaseProvider>;
  readonly schema?: string;
  readonly maximumCandidateRows?: number;
  readonly capabilities?: readonly Extract<
    ApplicationSearchCapability,
    'text' | 'filters' | 'sort' | 'facets'
  >[];
}

export interface ApplicationOpenSearchProvider {
  readonly kind: 'opensearch';
  readonly name?: string;
  readonly namespace?: string;
  readonly provision?: boolean;
  readonly version?: string;
  readonly endpoint?: string;
  readonly profile?: 'development' | 'production';
  readonly operator?: {
    readonly provision?: boolean;
    readonly name?: string;
    readonly namespace?: string;
    readonly version?: string;
  };
  readonly adminCredentialsSecret?: ApplicationResourceRef;
  readonly dashboardCredentialsSecret?: ApplicationResourceRef;
  readonly tls?:
    | { readonly source: 'generated' }
    | {
        readonly source: 'secret';
        readonly secretName: string;
        readonly adminSecretName: string;
        readonly adminDn: readonly string[];
      }
    | {
        readonly source: 'cert-manager';
        readonly secretName: string;
        readonly adminSecretName: string;
        readonly adminDn: readonly string[];
        readonly issuerName: string;
        readonly issuerKind?: 'Issuer' | 'ClusterIssuer';
        readonly dnsNames: readonly string[];
      };
  readonly networkPolicy?: {
    readonly enabled: boolean;
    readonly operatorNamespace?: string;
    readonly ingressNamespaceLabels?: Readonly<Record<string, string>>;
    readonly egressNamespaceLabels?: readonly Readonly<Record<string, string>>[];
    readonly egressCidrs?: readonly string[];
  };
  readonly topology?: {
    readonly nodes: number;
    readonly roles?: readonly ('clusterManager' | 'data' | 'ingest')[];
  };
  readonly storage?: {
    readonly size: string;
    readonly storageClassName?: string;
    readonly deletionPolicy?: 'retain' | 'delete';
  };
  readonly resources?: {
    readonly requests?: { readonly cpu?: string; readonly memory?: string };
    readonly limits?: { readonly cpu?: string; readonly memory?: string };
  };
  readonly snapshots?: {
    readonly repository: string;
    readonly bucket: string;
    readonly endpoint?: string;
    readonly credentialsSecret: ApplicationResourceRef;
    readonly accessKeyKey?: string;
    readonly secretKeyKey?: string;
    readonly region?: string;
    readonly basePath?: string;
    readonly retention?: string;
  };
  readonly monitoring?: boolean;
  readonly capabilities?: readonly ApplicationSearchCapability[];
}

export type ApplicationSearchProvider =
  | ApplicationPostgresSearchProvider
  | ApplicationOpenSearchProvider;

export interface ApplicationIngressHttpExposureProvider {
  readonly kind: 'ingress';
  readonly ingressClassName?: string;
  /** Namespace containing the ingress controller that may reach authenticated framework backends. */
  readonly controllerNamespace?: string;
  /** Present on the inspectable production-kubernetes composition constructor. */
  readonly cluster?: ApplicationKubernetesCluster;
  readonly host?: ApplicationImplementationInput<ApplicationHostProvider>;
  readonly certificate?: ApplicationImplementationInput<ApplicationCertificateProvider>;
  readonly dns?: ApplicationImplementationInput<ApplicationDnsPublicationProvider>;
}

/**
 * Deliberately small local-cluster exposure adapter. It changes only the
 * generated Service boundary; TLS termination and DNS remain the concern of an
 * Ingress/Gateway provider rather than being implied by a development NodePort.
 */
export interface ApplicationNodePortHttpExposureProvider {
  readonly kind: 'node-port';
  readonly host: string;
  readonly nodePort: number | `\${${string}}`;
}

/**
 * A route on a shared Gateway API Gateway owned outside the application, for
 * example a platform's. The generated HTTPRoute attaches to one listener; the
 * listener's owner terminates TLS and publishes DNS. The binding names the only
 * hostnames the application may claim.
 */
export interface ApplicationGatewayHttpExposureProvider {
  readonly kind: 'gateway';
  readonly gateway: { readonly name: string; readonly namespace: string };
  /** The Gateway listener (`sectionName`) the route attaches to. */
  readonly listener: string;
  /** The listener's scheme, used for the derived public URL. */
  readonly scheme: 'https' | 'http';
  readonly hostnames: readonly string[];
}

/**
 * A satellite server on the local network it runs in (satellites design 3.5,
 * 3.7 T15/T16). Without an exposure a satellite binds loopback only. The
 * satellite runtime (`@archimancy/runtime-satellite/lan-exposure`) serves it
 * over HTTPS with the install's LAN certificate, answers only the install's
 * own names in `Host`, and opens it only after the workspace admin's opt-in.
 * It has no cluster resources.
 */
export interface ApplicationLanHttpExposureProvider {
  readonly kind: 'lan';
  /** The HTTPS port on the LAN; 8443 by default. */
  readonly port: number;
}

/** Scheduling for a generated workload's pods, for example a placement binding from a platform. */
export interface ApplicationPodScheduling {
  readonly nodeSelector?: Readonly<Record<string, string>>;
  /** Soft preferred availability zone (`preferredDuringSchedulingIgnoredDuringExecution`, weight 100). */
  readonly preferredAvailabilityZone?: string;
  readonly tolerations?: readonly {
    readonly key?: string;
    readonly operator?: 'Equal' | 'Exists';
    readonly value?: string;
    readonly effect?: 'NoSchedule' | 'PreferNoSchedule' | 'NoExecute';
  }[];
  /** Spread across a topology key. The generated workload's own pod labels are the selector. */
  readonly topologySpreadConstraints?: readonly {
    readonly topologyKey: string;
    readonly maxSkew: number;
    readonly whenUnsatisfiable: 'DoNotSchedule' | 'ScheduleAnyway';
  }[];
}

export interface ApplicationAwsHttpExposureProvider {
  readonly kind: 'aws-http-exposure';
  readonly account: ApplicationAwsAccount;
  readonly host: ApplicationImplementationInput<ApplicationHostProvider>;
  readonly certificate: ApplicationImplementationInput<ApplicationCertificateProvider>;
  readonly dns: ApplicationImplementationInput<ApplicationDnsPublicationProvider>;
}

export interface ApplicationCertManagerCertificateProvider {
  readonly kind: 'cert-manager';
  readonly cluster?: ApplicationKubernetesCluster;
  readonly issuerRef: {
    readonly name: string;
    readonly kind: 'Issuer' | 'ClusterIssuer';
  };
  readonly duration?: string;
  readonly renewBefore?: string;
}

export interface ApplicationAcmCertificateProvider {
  readonly kind: 'acm-certificate';
  readonly account: ApplicationAwsAccount;
  readonly domain: ApplicationProviderConfigString;
}

export interface ApplicationExternalDnsPublicationProvider {
  readonly kind: 'external-dns';
  readonly cluster?: ApplicationKubernetesCluster;
  readonly hostname?: ApplicationProviderConfigString;
  readonly annotationPrefix?: string;
}

export interface ApplicationRoute53DnsPublicationProvider {
  readonly kind: 'route53-dns-publication';
  readonly account: ApplicationAwsAccount;
  /** Hosted-zone ID, resolved from configuration before AWS planning. */
  readonly zone: ApplicationProviderConfigString;
  readonly hostname: ApplicationProviderConfigString;
}

export interface ApplicationLocalCdnProvider {
  readonly kind: 'local-cdn';
  readonly publicOrigin?: string;
}

export interface ApplicationAwsCloudFrontOriginSpec {
  /** Private internal ALB ARN connected through a CloudFront VPC Origin. */
  readonly kind: 'vpc-origin';
  readonly albArn: string;
  readonly httpPort?: number;
  readonly httpsPort?: number;
  readonly protocolPolicy?: 'https-only' | 'match-viewer' | 'http-only';
  /** Optional custom origin-verification header injected by CloudFront (e.g. `X-Archimancy-Origin-Verify`). */
  readonly originVerifyHeader?: {
    readonly headerName?: string;
    readonly secretName: string;
  };
}

export interface ApplicationAwsCloudFrontCdnProvider {
  readonly kind: 'aws-cloudfront';
  readonly account: ApplicationAwsAccount;
  readonly domain: string;
  readonly hostedZoneId?: string;
  readonly acmCertificateArn?: string;
  readonly origin: ApplicationAwsCloudFrontOriginSpec;
  readonly viewerAccess: ApplicationCdnViewerAccessPolicy;
  readonly priceClass?: 'PriceClass_100' | 'PriceClass_200' | 'PriceClass_All';
}

export interface ApplicationDefaults {
  readonly database?: ApplicationTransactionalDatabaseProvider | ApplicationProviderBinding<ApplicationTransactionalDatabaseProvider>;
  readonly indexes?: unknown;
  readonly search?: ApplicationSearchProvider | ApplicationProviderBinding<ApplicationSearchProvider>;
  readonly counters?: ApplicationCounterStoreProvider;
  readonly events?: ApplicationEventSourceProvider;
  readonly eventLog?: ApplicationEventLogProvider | ApplicationProviderBinding<ApplicationEventLogProvider>;
  readonly secrets?: ApplicationSecretProvider;
  readonly queues?: ApplicationQueueProvider;
  readonly objects?: ApplicationObjectStorageProvider | ApplicationProviderBinding<ApplicationObjectStorageProvider>;
  readonly credentials?: ApplicationCredentialStoreProvider;
  readonly expose?: ApplicationHttpExposureProvider | ApplicationProviderBinding<ApplicationHttpExposureProvider>;
  readonly certificates?: ApplicationCertificateProvider | ApplicationProviderBinding<ApplicationCertificateProvider>;
  readonly dns?: ApplicationDnsPublicationProvider | ApplicationProviderBinding<ApplicationDnsPublicationProvider>;
  readonly cdn?: ApplicationCdnProvider | ApplicationProviderBinding<ApplicationCdnProvider>;
  readonly analytics?: ApplicationAnalyticalDatabaseProvider | ApplicationProviderBinding<ApplicationAnalyticalDatabaseProvider>;
}

export interface ApplicationDefaultsBinding {
  readonly kind: 'applicationDefaults';
  readonly defaults: ApplicationDefaults;
}

export interface ApplicationProviderToken<TImplementation = unknown> {
  readonly name: string;
  readonly description?: string;
  readonly contract?: ApplicationTypedProviderContract;
  readonly callableRuntime?: ApplicationCallableProviderRuntimeContract;
  readonly accepts?: (implementation: unknown) => implementation is TImplementation;
  readonly __implementation?: TImplementation;
}

const applicationProviderPrivateRuntimeSymbol = Symbol.for(
  'archimancy.applicationProviderPrivateRuntime',
);

export interface ApplicationProviderPrivateRuntimeImplementation<TImplementation = unknown> {
  readonly token: ApplicationProviderToken<TImplementation>;
  readonly contract: ApplicationProviderPrivateRuntimeContract;
  readonly dependencies: readonly import('@archimancy/core').ApplicationCapabilityImplementationDependency[];
}

/** @internal Non-callable authoring placeholder for one runtime provider. */
export function applicationProviderPrivateRuntimeImplementation<TImplementation>(
  token: ApplicationProviderToken<TImplementation>,
  contract: ApplicationProviderPrivateRuntimeContract,
  dependencies: readonly import('@archimancy/core').ApplicationCapabilityImplementationDependency[] = [],
): TImplementation {
  const placeholder = Object.create(null) as Record<PropertyKey, unknown>;
  Object.defineProperty(placeholder, applicationProviderPrivateRuntimeSymbol, {
    configurable: false,
    enumerable: false,
    writable: false,
    value: Object.freeze({ token, contract, dependencies: Object.freeze([...dependencies]) }),
  });
  Object.defineProperty(placeholder, 'kind', {
    configurable: false,
    enumerable: true,
    writable: false,
    value: contract.implementation,
  });
  return Object.freeze(placeholder) as TImplementation;
}

export function applicationProviderPrivateRuntimeFor<TImplementation = unknown>(
  value: unknown,
): ApplicationProviderPrivateRuntimeImplementation<TImplementation> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  const metadata = Reflect.get(value, applicationProviderPrivateRuntimeSymbol);
  if (!metadata || typeof metadata !== 'object') return undefined;
  const token = Reflect.get(metadata, 'token');
  const contract = Reflect.get(metadata, 'contract');
  const dependencies = Reflect.get(metadata, 'dependencies');
  if (!token || typeof token !== 'object' || typeof token.name !== 'string'
    || token.contract?.apiVersion !== 'archimancy.provider/v1alpha1') return undefined;
  if (
    !contract
    || typeof contract !== 'object'
    || Reflect.get(contract, 'apiVersion') !== 'archimancy.providerRuntime/v1alpha1'
  ) return undefined;
  if (!Array.isArray(dependencies)) return undefined;
  return {
    token,
    contract: contract as ApplicationProviderPrivateRuntimeContract,
    dependencies: dependencies as readonly import('@archimancy/core').ApplicationCapabilityImplementationDependency[],
  };
}

/** Exact source token identity permits one provider constructor to serve named bindings. */
export function applicationProviderPrivateRuntimeMatches(
  runtimeToken: ApplicationProviderToken<unknown>,
  bindingToken: ApplicationProviderToken<unknown>,
): boolean {
  if (isApplicationQualifiedProviderToken(runtimeToken)) {
    return isApplicationQualifiedProviderToken(bindingToken)
      && runtimeToken.base === bindingToken.base
      && runtimeToken.qualification.key === bindingToken.qualification.key;
  }
  return runtimeToken === (isApplicationQualifiedProviderToken(bindingToken)
    ? bindingToken.base : bindingToken);
}

/** Static runtime exports available to managed closures for this provider. */
export interface ApplicationCallableProviderRuntimeContract {
  readonly operations: Readonly<
    Record<string, ApplicationCallableProviderRuntimeOperation>
  >;
  /**
   * Maps one selected provider implementation to public runtime configuration,
   * Secret references, and readiness metadata. The callback runs only while
   * authoring the graph; generated workers receive the normalized data and the
   * statically declared operation export, never this callback or the provider
   * implementation object.
   */
  readonly bind?: (
    implementation: unknown,
  ) => ApplicationProviderRuntimeContract;
}

export interface ApplicationCallableProviderRuntimeDefinition<TImplementation> {
  readonly operations: Readonly<
    Record<string, ApplicationCallableProviderRuntimeOperation>
  >;
  readonly bind?: (
    implementation: TImplementation,
  ) => ApplicationProviderRuntimeContract;
}

export interface ApplicationProviderQualification<TName extends string = string> {
  readonly apiVersion: 'archimancy.providerQualification/v1alpha1';
  readonly capability: string;
  readonly name: TName;
  readonly compatibilityRevision: string;
  readonly key: `${string}@${string}:${TName}`;
}

export interface ApplicationQualifiedProviderToken<
  TImplementation = unknown,
  TName extends string = string,
> extends ApplicationProviderToken<TImplementation> {
  readonly kind: 'applicationQualifiedProvider';
  readonly base: ApplicationProviderToken<TImplementation>;
  readonly qualification: ApplicationProviderQualification<TName>;
}

export interface ApplicationQualifiableProviderToken<TImplementation = unknown, TOperations extends object = object>
  extends ApplicationProviderToken<TImplementation> {
  /** A qualified token; its call-first runtime operations are methods (`TOperations`). */
  named<const TName extends string>(
    name: TName,
  ): ApplicationQualifiedProviderToken<TImplementation, TName> & TOperations;
}

export interface ApplicationTypedProviderContract {
  readonly apiVersion: 'archimancy.provider/v1alpha1';
  readonly interface: string;
  readonly version: string;
  readonly requirements: readonly string[];
  readonly guarantees: readonly string[];
  /** Call-first runtime operations (`receivesCall`) by member: a qualified token's methods, recorded on its graph node. */
  readonly operations?: Readonly<Record<string, ApplicationCallableProviderRuntimeOperation>>;
}

export type ApplicationProviderImplementation<TToken> =
  TToken extends ApplicationProviderToken<infer TImplementation>
    ? TImplementation
    : never;

/**
 * `TOperations` types the methods a qualified token gets for its call-first
 * runtime operations (`receivesCall`): each takes the caller's input and
 * optional call options (`ApplicationProviderOperationCallOptions`).
 */
export function defineApplicationProvider<TImplementation, TOperations extends object = object>(options: {
  readonly interface: string;
  readonly version: string;
  readonly description?: string;
  readonly requirements?: readonly string[];
  readonly guarantees?: readonly string[];
  readonly runtime?: ApplicationCallableProviderRuntimeDefinition<TImplementation>;
  readonly accepts: (implementation: unknown) => implementation is TImplementation;
}): ApplicationQualifiableProviderToken<TImplementation, TOperations> {
  if (!/^[A-Z][A-Za-z0-9]*$/.test(options.interface)) throw new Error(`Application provider interface ${JSON.stringify(options.interface)} must be a stable UpperCamelCase identifier.`);
  if (!/^v[1-9][0-9]*(?:(?:alpha|beta)[1-9][0-9]*)?$/.test(options.version)) throw new Error(`Application provider interface ${options.interface} must declare an explicit version such as v1 or v1alpha1.`);
  const callableRuntime = options.runtime
    ? normalizeApplicationCallableProviderRuntime(options.interface, options.runtime)
    : undefined;
  const callFirst = Object.entries(callableRuntime?.operations ?? {}).filter(([, operation]) => operation.receivesCall);
  return applicationQualifiableProviderToken<ApplicationQualifiableProviderToken<TImplementation, TOperations>>({
    name: options.interface,
    ...(options.description ? { description: options.description } : {}),
    contract: {
      apiVersion: 'archimancy.provider/v1alpha1', interface: options.interface, version: options.version, requirements: [...(options.requirements ?? [])], guarantees: [...(options.guarantees ?? [])],
      ...(callFirst.length > 0 ? { operations: Object.freeze(Object.fromEntries(callFirst)) } : {}),
    },
    ...(callableRuntime ? { callableRuntime } : {}),
    accepts: options.accepts,
  });
}

function normalizeApplicationCallableProviderRuntime<TImplementation>(
  providerInterface: string,
  runtime: ApplicationCallableProviderRuntimeDefinition<TImplementation>,
): ApplicationCallableProviderRuntimeContract {
  const operations = Object.fromEntries(
    Object.entries(runtime.operations).map(([member, operation]) => {
      if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(member)) {
        throw new Error(
          `Application provider ${providerInterface} runtime member ${JSON.stringify(member)} must be a JavaScript identifier.`,
        );
      }
      if (
        !/^(?:@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._/-]*|[a-z0-9][a-z0-9._/-]*)$/u.test(
          operation.module,
        )
        || operation.module.includes('..')
      ) {
        throw new Error(
          `Application provider ${providerInterface}.${member} runtime module ${JSON.stringify(operation.module)} must be a public bare-package export.`,
        );
      }
      if (!/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(operation.export)) {
        throw new Error(
          `Application provider ${providerInterface}.${member} runtime export ${JSON.stringify(operation.export)} must be a named JavaScript export.`,
        );
      }
      const access = normalizeApplicationCallableProviderOperationAccess(
        providerInterface,
        member,
        operation.access,
      );
      if (operation.receivesCall !== undefined && operation.receivesCall !== true) {
        throw new Error(
          `Application provider ${providerInterface}.${member} runtime receivesCall must be true or omitted.`,
        );
      }
      return [
        member,
        Object.freeze({
          module: operation.module,
          export: operation.export,
          ...(operation.receivesCall ? { receivesCall: true as const } : {}),
          access,
        }),
      ];
    }),
  );
  if (Object.keys(operations).length === 0) {
    throw new Error(
      `Application provider ${providerInterface} callable runtime must declare at least one operation.`,
    );
  }
  return Object.freeze({
    operations: Object.freeze(operations),
    ...(runtime.bind
      ? {
          bind(implementation: unknown) {
            return normalizeApplicationProviderRuntimeBinding(
              providerInterface,
              runtime.bind?.(implementation as TImplementation) ?? {},
            );
          },
        }
      : {}),
  });
}

function normalizeApplicationProviderRuntimeBinding(
  providerInterface: string,
  runtime: ApplicationProviderRuntimeContract,
): ApplicationProviderRuntimeContract {
  const env = runtime.env
    ? Object.fromEntries(
        Object.entries(runtime.env).map(([name, value]) => {
          assertApplicationProviderEnvironmentName(providerInterface, name);
          if (typeof value !== 'string' && !isApplicationRuntimeGraphValue(value)) {
            throw new Error(
              `Application provider ${providerInterface} runtime environment ${name} must be a string or installation expression.`,
            );
          }
          return [name, value];
        }),
      )
    : undefined;
  const secretEnv = runtime.secretEnv
    ? Object.fromEntries(
        Object.entries(runtime.secretEnv).map(([name, binding]) => {
          assertApplicationProviderEnvironmentName(providerInterface, name);
          if (!binding || typeof binding !== 'object') {
            throw new Error(
              `Application provider ${providerInterface} secret environment ${name} must declare a Secret reference and key.`,
            );
          }
          if (!binding.secret || typeof binding.secret !== 'object') {
            throw new Error(
              `Application provider ${providerInterface} secret environment ${name} must declare a Secret reference.`,
            );
          }
          const secretKind = Reflect.get(binding.secret, 'kind');
          const secretName = Reflect.get(binding.secret, 'name');
          if (secretKind !== 'Secret') {
            throw new Error(
              `Application provider ${providerInterface} secret environment ${name} must reference a Kubernetes Secret.`,
            );
          }
          if (
            (typeof secretName !== 'string' || !secretName.trim())
            && !isApplicationRuntimeGraphValue(secretName)
          ) {
            throw new Error(
              `Application provider ${providerInterface} secret environment ${name} requires a non-empty Secret name or installation expression.`,
            );
          }
          if (
            (typeof binding.key !== 'string' || !binding.key.trim())
            && !isApplicationRuntimeGraphValue(binding.key)
          ) {
            throw new Error(
              `Application provider ${providerInterface} secret environment ${name} requires a non-empty Secret key or installation expression.`,
            );
          }
          return [name, Object.freeze({
            secret: Object.freeze({ ...binding.secret }),
            key: binding.key,
            ...(binding.optional === true ? { optional: true } : {}),
          })];
        }),
      )
    : undefined;
  const duplicate = Object.keys(env ?? {}).find((name) => secretEnv?.[name]);
  if (duplicate) {
    throw new Error(
      `Application provider ${providerInterface} runtime environment ${duplicate} cannot be both public configuration and a Secret binding.`,
    );
  }
  return Object.freeze({
    ...(env && Object.keys(env).length > 0 ? { env: Object.freeze(env) } : {}),
    ...(secretEnv && Object.keys(secretEnv).length > 0
      ? { secretEnv: Object.freeze(secretEnv) }
      : {}),
    ...(runtime.secretRefs
      ? { secretRefs: Object.freeze(runtime.secretRefs.map((secret) => Object.freeze({ ...secret }))) }
      : {}),
    ...(runtime.volumeMounts
      ? { volumeMounts: Object.freeze([...runtime.volumeMounts]) }
      : {}),
    ...(runtime.permissions
      ? { permissions: Object.freeze([...runtime.permissions]) }
      : {}),
    ...(runtime.readiness
      ? {
          readiness: Object.freeze({
            ...runtime.readiness,
            dependencies: Object.freeze(
              runtime.readiness.dependencies.map((dependency) =>
                Object.freeze({ ...dependency }),
              ),
            ),
          }),
        }
      : {}),
    ...(runtime.metadataLinks
      ? { metadataLinks: Object.freeze([...runtime.metadataLinks]) }
      : {}),
  });
}

function assertApplicationProviderEnvironmentName(
  providerInterface: string,
  name: string,
): void {
  if (!/^[A-Z_][A-Z0-9_]*$/u.test(name)) {
    throw new Error(
      `Application provider ${providerInterface} runtime environment name ${JSON.stringify(name)} must use uppercase environment-variable syntax.`,
    );
  }
}

function isApplicationRuntimeGraphValue(value: unknown): boolean {
  return Boolean(
    value
      && (typeof value === 'object' || typeof value === 'function'),
  );
}

/** @internal Normalized provider runtime data retained through profile/target selection. */
export function applicationCallableProviderRuntimeBinding<TImplementation>(
  token: ApplicationProviderToken<TImplementation>,
  implementation: unknown,
): ApplicationCallableProviderRuntimeBinding | undefined {
  const bind = token.callableRuntime?.bind;
  if (!bind) return undefined;
  return callableProviderRuntimeBindingForImplementation(
    bind as (value: unknown) => ApplicationProviderRuntimeContract,
    implementation,
  );
}

function callableProviderRuntimeBindingForImplementation(
  bind: (implementation: unknown) => ApplicationProviderRuntimeContract,
  implementation: unknown,
): ApplicationCallableProviderRuntimeBinding {
  const profile = applicationProviderSelectionFor(implementation);
  if (profile) {
    return Object.freeze({
      kind: 'profileSelection',
      selector: profile.selector,
      cases: Object.freeze(Object.fromEntries(
        Object.entries(profile.cases).map(([variant, candidate]) => [
          variant,
          callableProviderRuntimeBindingForImplementation(bind, candidate),
        ]),
      )),
      default: callableProviderRuntimeBindingForImplementation(
        bind,
        profile.default,
      ),
    });
  }
  const target = applicationTargetProviderSelectionFor(implementation);
  if (target) {
    return Object.freeze({
      kind: 'targetSelection',
      targets: Object.freeze(Object.fromEntries(
        Object.entries(target.targets).map(([name, candidate]) => [
          name,
          callableProviderRuntimeBindingForImplementation(bind, candidate),
        ]),
      )),
    });
  }
  return Object.freeze({ kind: 'runtime', runtime: bind(implementation) });
}

function normalizeApplicationCallableProviderOperationAccess(
  providerInterface: string,
  member: string,
  access: ApplicationCallableProviderRuntimeOperation['access'],
): ApplicationCallableProviderRuntimeOperation['access'] {
  if (access === 'none') return access;
  if (
    !access
    || access.kind !== 'provider'
    || !Array.isArray(access.operations)
    || access.operations.length === 0
  ) {
    throw new Error(
      `Application provider ${providerInterface}.${member} runtime access must be 'none' or a non-empty provider operation list.`,
    );
  }
  const operations = [...new Set(access.operations)];
  for (const operation of operations) {
    if (!isApplicationRuntimeAccessOperation(operation)) {
      throw new Error(
        `Application provider ${providerInterface}.${member} runtime access operation ${JSON.stringify(operation)} is not part of the versioned runtime-access vocabulary.`,
      );
    }
  }
  return Object.freeze({
    kind: 'provider',
    operations: Object.freeze(operations),
  });
}

export interface ApplicationTransactionalDatabaseProviderToken extends ApplicationQualifiableProviderToken<ApplicationTransactionalDatabaseProvider> {
  /** @deprecated Use Database.postgres(...). Removed at 1.0. */
  postgres(options?: ApplicationPostgresTransactionalDatabaseOptions): ApplicationCapabilityImplementation<ApplicationPostgresTransactionalDatabaseProvider>;
  readonly migrations: {
    generatedJob(options?: ApplicationGeneratedTransactionalDatabaseMigrationJobOptions): ApplicationTransactionalDatabaseMigrationPolicy;
  };
}

export interface ApplicationDatabaseConstructors {
  readonly postgres: ApplicationPostgresDatabaseConstructor;
  auroraPostgres(options: Omit<ApplicationAuroraPostgresTransactionalDatabaseProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationAuroraPostgresTransactionalDatabaseProvider>;
  externalPostgres(options: ApplicationExternalPostgresDatabaseOptions): ApplicationCapabilityImplementation<ApplicationPostgresTransactionalDatabaseProvider>;
  readonly migrations: ApplicationTransactionalDatabaseProviderToken['migrations'];
}

export interface ApplicationEventLogProviderToken extends ApplicationQualifiableProviderToken<ApplicationEventLogProvider> {
  jetStream(options?: Omit<ApplicationNatsJetStreamEventLogProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationNatsJetStreamEventLogProvider>;
  kinesis(options: Omit<ApplicationKinesisEventLogProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationKinesisEventLogProvider>;
  rivet(options?: ApplicationRivetEventLogOptions): ApplicationCapabilityImplementation<ApplicationRivetEventLogProvider>;
}

export interface ApplicationCertificateProviderToken extends ApplicationQualifiableProviderToken<ApplicationCertificateProvider> {
  certManager(options: Omit<ApplicationCertManagerCertificateProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationCertManagerCertificateProvider>;
  acm(options: Omit<ApplicationAcmCertificateProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationAcmCertificateProvider>;
}

export interface ApplicationHttpExposureProviderToken extends ApplicationQualifiableProviderToken<ApplicationHttpExposureProvider> {
  ingress(options?: Omit<ApplicationIngressHttpExposureProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationIngressHttpExposureProvider>;
  nodePort(options: Omit<ApplicationNodePortHttpExposureProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationNodePortHttpExposureProvider>;
  kubernetes(options: Required<Pick<ApplicationIngressHttpExposureProvider, 'cluster' | 'host' | 'certificate' | 'dns'>> & Omit<ApplicationIngressHttpExposureProvider, 'kind' | 'cluster' | 'host' | 'certificate' | 'dns'>): ApplicationCapabilityImplementation<ApplicationIngressHttpExposureProvider>;
  aws(options: Omit<ApplicationAwsHttpExposureProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationAwsHttpExposureProvider>;
  gateway(options: Omit<ApplicationGatewayHttpExposureProvider, 'kind' | 'listener' | 'scheme'> & Partial<Pick<ApplicationGatewayHttpExposureProvider, 'listener' | 'scheme'>>): ApplicationCapabilityImplementation<ApplicationGatewayHttpExposureProvider>;
  /** A satellite's server on its local network; see `ApplicationLanHttpExposureProvider`. */
  lan(options?: Partial<Omit<ApplicationLanHttpExposureProvider, 'kind'>>): ApplicationCapabilityImplementation<ApplicationLanHttpExposureProvider>;
}

export interface ApplicationDnsPublicationProviderToken extends ApplicationQualifiableProviderToken<ApplicationDnsPublicationProvider> {
  externalDns(options?: Omit<ApplicationExternalDnsPublicationProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationExternalDnsPublicationProvider>;
  route53(options: Omit<ApplicationRoute53DnsPublicationProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationRoute53DnsPublicationProvider>;
}

export interface ApplicationCdnProviderToken extends ApplicationQualifiableProviderToken<ApplicationCdnProvider> {
  local(options?: Omit<ApplicationLocalCdnProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationLocalCdnProvider>;
  awsCloudFront(options: Omit<ApplicationAwsCloudFrontCdnProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationAwsCloudFrontCdnProvider>;
}

export interface ApplicationWorkflowEngineProviderToken extends ApplicationQualifiableProviderToken<ApplicationWorkflowEngineProvider> {
  hatchet(options?: Omit<ApplicationHatchetWorkflowEngineProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationHatchetWorkflowEngineProvider>;
  rivet(options?: ApplicationRivetWorkflowEngineOptions): ApplicationCapabilityImplementation<ApplicationRivetWorkflowEngineProvider>;
}

export interface ApplicationWorkflowGatewayProviderToken extends ApplicationQualifiableProviderToken<ApplicationWorkflowGatewayProvider> {
  local(): ApplicationCapabilityImplementation<Extract<ApplicationWorkflowGatewayProvider, { readonly kind: 'local-workflow-gateway' }>>;
  kubernetes(): ApplicationCapabilityImplementation<Extract<ApplicationWorkflowGatewayProvider, { readonly kind: 'kubernetes-workflow-gateway' }>>;
}

export interface ApplicationJobRuntimeProviderToken extends ApplicationQualifiableProviderToken<ApplicationJobRuntimeProvider> {
  local(options?: Omit<ApplicationLocalJobRuntimeProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationLocalJobRuntimeProvider>;
  kubernetes(options: Omit<ApplicationKubernetesJobRuntimeProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationKubernetesJobRuntimeProvider>;
  aws(options: Omit<ApplicationAwsJobRuntimeProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationAwsJobRuntimeProvider>;
}

export interface ApplicationManagedModelStoreProviderToken extends ApplicationQualifiableProviderToken<ApplicationManagedModelStoreProvider> {
  postgres(options: Omit<ApplicationPostgresManagedModelStoreProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationPostgresManagedModelStoreProvider>;
  kubernetes(options: Omit<ApplicationKubernetesManagedModelStoreProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationKubernetesManagedModelStoreProvider>;
}

export interface ApplicationOperatorRuntimeProviderToken extends ApplicationQualifiableProviderToken<ApplicationOperatorRuntimeProvider> {
  distributed(options: Omit<ApplicationDistributedOperatorRuntimeProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationDistributedOperatorRuntimeProvider>;
  kubernetes(options: Omit<ApplicationKubernetesOperatorRuntimeProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationKubernetesOperatorRuntimeProvider>;
}

export interface ApplicationQueueProviderToken extends ApplicationQualifiableProviderToken<ApplicationQueueProvider> {
  jetStream(options: Omit<ApplicationJetStreamQueueProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationJetStreamQueueProvider>;
  sqs(options: Omit<ApplicationSqsQueueProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationSqsQueueProvider>;
}

export interface ApplicationFiniteExecutionHostProviderToken extends ApplicationQualifiableProviderToken<ApplicationFiniteExecutionHostProvider> {
  kubernetes(options: Omit<ApplicationKubernetesFiniteExecutionHostProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationKubernetesFiniteExecutionHostProvider>;
  aws(options: Omit<ApplicationAwsFiniteExecutionHostProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationAwsFiniteExecutionHostProvider>;
}

export interface ApplicationJobResultStoreProviderToken extends ApplicationQualifiableProviderToken<ApplicationJobResultStoreProvider> {
  postgres(options: Omit<ApplicationPostgresJobResultStoreProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationPostgresJobResultStoreProvider>;
}

export interface ApplicationQualifiedSchedulerProviderToken<TName extends string = string>
  extends ApplicationQualifiedProviderToken<ApplicationSchedulerProvider, TName> {
  readonly schedule: ApplicationScheduleRegistrar;
}

export interface ApplicationSchedulerProviderToken extends ApplicationQualifiableProviderToken<ApplicationSchedulerProvider> {
  named<const TName extends string>(name: TName): ApplicationQualifiedSchedulerProviderToken<TName>;
  readonly schedule: ApplicationScheduleRegistrar;
  local(options?: Omit<ApplicationLocalSchedulerProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationLocalSchedulerProvider>;
  cronJob(options?: Omit<ApplicationKubernetesCronJobSchedulerProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationKubernetesCronJobSchedulerProvider>;
  hatchet(options?: Omit<ApplicationHatchetSchedulerProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationHatchetSchedulerProvider>;
  rivet(options?: ApplicationRivetSchedulerOptions): ApplicationCapabilityImplementation<ApplicationRivetSchedulerProvider>;
  eventBridge(options?: Omit<ApplicationEventBridgeSchedulerProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationEventBridgeSchedulerProvider>;
  postgres(options: Omit<ApplicationPostgresSchedulerProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationPostgresSchedulerProvider>;
}

export interface ApplicationActorRuntimeProviderToken extends ApplicationQualifiableProviderToken<ApplicationActorRuntimeProvider> {
  local(options?: Omit<ApplicationLocalActorRuntimeProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationLocalActorRuntimeProvider>;
  celld(options: Omit<ApplicationCelldActorRuntimeProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationCelldActorRuntimeProvider>;
  rivet(options?: Omit<ApplicationRivetActorRuntimeProvider, 'kind' | 'namespace' | 'pool'> & Partial<Pick<ApplicationRivetActorRuntimeProvider, 'namespace' | 'pool'>>): ApplicationCapabilityImplementation<ApplicationRivetActorRuntimeProvider>;
}

export interface ApplicationObservabilityProviderToken extends ApplicationQualifiableProviderToken<ApplicationObservabilityProvider> {
  local(options?: Partial<Omit<ApplicationLocalObservabilityProvider, 'kind' | 'policy' | 'retention'>> & { readonly policy?: ApplicationTelemetryPolicy; readonly retention?: Partial<ApplicationObservabilityProviderBase['retention']> }): ApplicationCapabilityImplementation<ApplicationLocalObservabilityProvider>;
  /** No telemetry backend: workloads export nothing and nothing is deployed. */
  disabled(): ApplicationCapabilityImplementation<ApplicationDisabledObservabilityProvider>;
  clickStack(options: Omit<ApplicationClickStackObservabilityProvider, 'kind' | 'policy' | 'retention'> & { readonly policy?: ApplicationTelemetryPolicy; readonly retention?: Partial<ApplicationObservabilityProviderBase['retention']> }): ApplicationCapabilityImplementation<ApplicationClickStackObservabilityProvider>;
  cloudWatch(options: Omit<ApplicationCloudWatchObservabilityProvider, 'kind' | 'policy' | 'retention'> & { readonly policy?: ApplicationTelemetryPolicy; readonly retention?: Partial<ApplicationObservabilityProviderBase['retention']> }): ApplicationCapabilityImplementation<ApplicationCloudWatchObservabilityProvider>;
  otlp(options: Omit<ApplicationOtlpObservabilityProvider, 'kind' | 'policy' | 'retention' | 'protocol' | 'signals' | 'tls'> & {
    readonly policy?: ApplicationTelemetryPolicy;
    readonly retention?: Partial<ApplicationObservabilityProviderBase['retention']>;
    readonly protocol?: ApplicationOtlpObservabilityProvider['protocol'];
    readonly signals?: ApplicationOtlpObservabilityProvider['signals'];
    readonly tls?: ApplicationOtlpObservabilityProvider['tls'];
  }): ApplicationCapabilityImplementation<ApplicationOtlpObservabilityProvider>;
}

export interface ApplicationQualifiedLakehouseDatasetProviderToken<TName extends string = string>
  extends ApplicationQualifiedProviderToken<ApplicationLakehouseDatasetProvider, TName> {
  query<TInput extends object, TOutput extends object>(
    contract: ApplicationLakehouseDatasetQueryContract<TInput, TOutput>,
    handler: (input: TInput) => TOutput | Promise<TOutput>,
  ): (input: TInput) => Promise<TOutput>;
  append<TRow extends object>(
    request: ApplicationLakehouseDatasetAppendInput<TRow>,
  ): Promise<ApplicationLakehouseManifest<TRow>>;
  purgePartitions<TRow extends object = object>(
    request: ApplicationLakehousePurgePartitionsRequest,
  ): Promise<ApplicationLakehousePurgePartitionsResult<TRow>>;
  deleteRows<TRow extends object>(
    request: ApplicationLakehouseDeleteRowsRequest<TRow>,
  ): Promise<ApplicationLakehouseDeleteRowsResult<TRow>>;
}

export interface ApplicationLakehouseDatasetProviderToken extends ApplicationQualifiableProviderToken<ApplicationLakehouseDatasetProvider> {
  named<const TName extends string>(name: TName): ApplicationQualifiedLakehouseDatasetProviderToken<TName>;
  query<TInput extends object, TOutput extends object>(
    this: ApplicationQualifiedLakehouseDatasetProviderToken,
    contract: ApplicationLakehouseDatasetQueryContract<TInput, TOutput>,
    handler: (input: TInput) => TOutput | Promise<TOutput>,
  ): (input: TInput) => Promise<TOutput>;
  append<TRow extends object>(
    this: ApplicationQualifiedLakehouseDatasetProviderToken,
    request: ApplicationLakehouseDatasetAppendInput<TRow>,
  ): Promise<ApplicationLakehouseManifest<TRow>>;
  purgePartitions<TRow extends object = object>(
    this: ApplicationQualifiedLakehouseDatasetProviderToken,
    request: ApplicationLakehousePurgePartitionsRequest,
  ): Promise<ApplicationLakehousePurgePartitionsResult<TRow>>;
  deleteRows<TRow extends object>(
    this: ApplicationQualifiedLakehouseDatasetProviderToken,
    request: ApplicationLakehouseDeleteRowsRequest<TRow>,
  ): Promise<ApplicationLakehouseDeleteRowsResult<TRow>>;
}

export interface ApplicationQualifiedLakehouseQueryProviderToken<TName extends string = string>
  extends ApplicationQualifiedProviderToken<ApplicationLakehouseQueryProvider, TName> {
  readonly query: ApplicationLakehouseQueryRegistrar;
}

export interface ApplicationLakehouseQueryProviderToken extends ApplicationQualifiableProviderToken<ApplicationLakehouseQueryProvider> {
  named<const TName extends string>(name: TName): ApplicationQualifiedLakehouseQueryProviderToken<TName>;
  readonly query: ApplicationLakehouseQueryRegistrar;
}

export interface ApplicationLakehouseConstructors {
  duckdbDataset(options?: Omit<ApplicationDuckDbLakehouseDatasetProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationDuckDbLakehouseDatasetProvider>;
  s3Dataset(options: Omit<ApplicationS3LakehouseDatasetProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationS3LakehouseDatasetProvider>;
  objectStorageDataset(options: Omit<ApplicationObjectStorageLakehouseDatasetProvider, 'kind' | 'storage'> & { readonly storage: ApplicationCapabilityImplementation<ApplicationObjectStorageProvider> | ApplicationProviderBinding<ApplicationObjectStorageProvider> | ApplicationObjectStorageProvider }): ApplicationCapabilityImplementation<ApplicationObjectStorageLakehouseDatasetProvider>;
  icebergDataset(options: Omit<ApplicationIcebergLakehouseDatasetProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationIcebergLakehouseDatasetProvider>;
  duckdbQueries(options?: Omit<ApplicationDuckDbLakehouseQueryProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationDuckDbLakehouseQueryProvider>;
  athenaQueries(options: Omit<ApplicationAthenaLakehouseQueryProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationAthenaLakehouseQueryProvider>;
  objectStorageQueries(options?: Omit<ApplicationObjectStorageLakehouseQueryProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationObjectStorageLakehouseQueryProvider>;
  icebergQueries(options?: Omit<ApplicationIcebergLakehouseQueryProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationIcebergLakehouseQueryProvider>;
  datasetProviderRequired(options: Omit<ApplicationQualifiedLakehouseProviderRequired, 'kind'>): ApplicationCapabilityImplementation<ApplicationQualifiedLakehouseProviderRequired>;
  queryProviderRequired(options: Omit<ApplicationQualifiedLakehouseProviderRequired, 'kind'>): ApplicationCapabilityImplementation<ApplicationQualifiedLakehouseProviderRequired>;
}

export interface ApplicationAnalyticalDatabaseProviderToken extends ApplicationQualifiableProviderToken<ApplicationAnalyticalDatabaseProvider> {
  /** @deprecated Use Analytics.clickHouse(...). Removed at 1.0. */
  clickhouse(options?: Omit<ApplicationClickHouseAnalyticalDatabaseProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationClickHouseAnalyticalDatabaseProvider>;
}

export interface ApplicationAnalyticsConstructors {
  postgres(options: Omit<ApplicationPostgresAnalyticalDatabaseProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationPostgresAnalyticalDatabaseProvider>;
  clickHouse(options?: Omit<ApplicationClickHouseAnalyticalDatabaseProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationClickHouseAnalyticalDatabaseProvider>;
  externalClickHouse(options: ApplicationExternalClickHouseOptions): ApplicationCapabilityImplementation<ApplicationClickHouseAnalyticalDatabaseProvider>;
}

export interface ApplicationContainerRegistryProviderToken extends ApplicationQualifiableProviderToken<ApplicationContainerRegistryProvider> {
  /** Local image store shared with the selected Kubernetes nodes; deployment verifies OrbStack compatibility. */
  local(): ApplicationCapabilityImplementation<ApplicationOrbstackContainerRegistryProvider>;
  /** @deprecated Use local(); retained for existing authored profiles and deployment-state migration. */
  orbstack(): ApplicationCapabilityImplementation<ApplicationOrbstackContainerRegistryProvider>;
  ecr(options: Omit<ApplicationEcrContainerRegistryProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationEcrContainerRegistryProvider>;
  oci(options: Omit<ApplicationOciContainerRegistryProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationOciContainerRegistryProvider>;
  harbor(options: ApplicationHarborContainerRegistryOptions): ApplicationCapabilityImplementation<ApplicationHarborContainerRegistryProvider>;
  origin(origin: ApplicationProviderConfigString): ApplicationContainerRegistryEndpoint;
  nodePort(options: Omit<Extract<ApplicationContainerRegistryEndpoint, { readonly kind: 'kubernetes-node-port' }>, 'kind'>): ApplicationContainerRegistryEndpoint;
}

export interface ApplicationObjectStorageProviderToken extends ApplicationQualifiableProviderToken<ApplicationObjectStorageProvider> {
  s3(options:
    | Omit<ApplicationS3ObjectStorageProvider, 'kind'>
    | (Omit<ApplicationAwsS3ObjectStorageProvider, 'kind' | 'region'> & { readonly region?: ApplicationProviderConfigString })
  ): ApplicationCapabilityImplementation<ApplicationS3ObjectStorageProvider | ApplicationAwsS3ObjectStorageProvider>;
  rookCeph(options: {
    readonly cluster: ApplicationKubernetesCluster;
    readonly name?: string;
    readonly namespace: string;
    readonly bucket: string;
    readonly endpoint: string;
    readonly region?: string;
    readonly credentialsSecret: ApplicationResourceRef;
    readonly storageClassName: string;
    readonly retention?: 'retain' | 'delete';
  }): ApplicationCapabilityImplementation<ApplicationS3ObjectStorageProvider>;
  configMap(options?: Omit<ApplicationKubernetesConfigMapObjectStorageProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationKubernetesConfigMapObjectStorageProvider>;
  /**
   * Bind a database backup destination to one declared object-storage
   * capability. Bucket, endpoint, region, and Secret coordinates follow the
   * selected provider profile without being repeated by application code.
   */
  backup(
    provider:
      | ApplicationObjectStorageProvider
      | ApplicationProviderBinding<ApplicationObjectStorageProvider>,
    options: {
      readonly prefix: string;
      readonly accessKeyIdKey?: string;
      readonly secretAccessKeyKey?: string;
      readonly regionKey?: string;
    },
  ): Extract<ApplicationPostgresBackupPolicy['destination'], { readonly kind: 's3' }>;
}

export interface ApplicationHostProviderToken extends ApplicationQualifiableProviderToken<ApplicationHostProvider> {
  managed(options?: Omit<ApplicationManagedHostProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationManagedHostProvider>;
  kubernetes(options?: Omit<ApplicationKubernetesHostProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationKubernetesHostProvider>;
  aws(options: Omit<ApplicationAwsHostProvider, 'kind'>): ApplicationCapabilityImplementation<ApplicationAwsHostProvider>;
}

export interface ApplicationIdentityProviderToken extends ApplicationQualifiableProviderToken<ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>> {
  from(
    authenticate: ApplicationIdentityProvider['authenticate'],
    options?: {
      readonly infrastructure?: ApplicationIdentityInfrastructure;
      readonly ready?: NonNullable<ApplicationIdentityProvider['ready']>;
      readonly handle?: NonNullable<ApplicationIdentityProvider['handle']>;
      readonly authenticateOptional?: NonNullable<ApplicationIdentityProvider['authenticateOptional']>;
      readonly dependencies?: ApplicationIdentityProviderDependencies;
    },
  ): ApplicationCapabilityImplementation<ApplicationIdentityProvider>;
  fromEvidence(
    authenticate: ApplicationIdentityProvider<ApplicationRequestIdentityEvidence>['authenticate'],
    options?: {
      readonly infrastructure?: ApplicationIdentityInfrastructure;
      readonly ready?: NonNullable<ApplicationIdentityProvider['ready']>;
      readonly handle?: NonNullable<ApplicationIdentityProvider['handle']>;
      readonly authenticateOptional?: NonNullable<ApplicationIdentityProvider['authenticateOptional']>;
      readonly dependencies?: ApplicationIdentityProviderDependencies;
    },
  ): ApplicationCapabilityImplementation<ApplicationIdentityProvider<ApplicationRequestIdentityEvidence>>;
  deterministic(options: ApplicationDeterministicIdentityOptions): ApplicationCapabilityImplementation<ApplicationIdentityProvider<ApplicationRequestAdmission>>;
}

export interface ApplicationOAuthAuthorizationServerProviderToken extends ApplicationQualifiableProviderToken<ApplicationOAuthAuthorizationServerProvider> {
  from(
    name: string,
    decide: ApplicationOAuthAuthorizationServerProvider['decide'],
    options?: { readonly infrastructure?: ApplicationIdentityInfrastructure; readonly ready?: NonNullable<ApplicationOAuthAuthorizationServerProvider['ready']> },
  ): ApplicationCapabilityImplementation<ApplicationOAuthAuthorizationServerProvider>;
}

export interface ApplicationAuthorizationProviderToken extends ApplicationQualifiableProviderToken<ApplicationAuthorizationProvider> {
  from(decide: ApplicationAuthorizationProvider['decide'], options?: { readonly ready?: NonNullable<ApplicationAuthorizationProvider['ready']> }): ApplicationCapabilityImplementation<ApplicationAuthorizationProvider>;
}


export interface ApplicationProviderBindingBase<TImplementation = unknown> {
  readonly kind: 'applicationProvider';
  readonly token: ApplicationProviderToken<TImplementation>;
  readonly implementation: TImplementation;
}

export interface ApplicationHostBinding extends Omit<ApplicationProviderBindingBase<ApplicationHostProvider>, 'kind'> {
  readonly kind: 'applicationHost';
  readonly service: { readonly name: string; readonly namespace?: string; readonly port: number };
  readonly placement:
    | { readonly kind: 'kubernetes'; readonly namespace: string }
    | { readonly kind: 'aws' };
  readonly status: { readonly state: 'pendingBuild'; readonly ready: false };
  readonly image: { readonly state: 'pendingBuild' };
  readonly url: { readonly internal?: string };
}

export type ApplicationProviderBinding<TImplementation = unknown> =
  [TImplementation] extends [ApplicationHostProvider]
    ? ApplicationHostBinding
    : ApplicationProviderBindingBase<TImplementation>;

export interface ApplicationProviderState {
  readonly defaults: { indexes?: unknown; search?: unknown; database?: unknown; counters?: unknown; events?: unknown; eventLogs?: unknown; secrets?: unknown; queues?: unknown; objects?: unknown; expose?: unknown; certificates?: unknown; dns?: unknown; credentials?: unknown; analytics?: unknown };
  readonly providers: { indexes?: unknown; search?: unknown; database?: unknown; counters?: unknown; events?: unknown; eventLogs?: unknown; secrets?: unknown; queues?: unknown; objects?: unknown; expose?: unknown; certificates?: unknown; dns?: unknown; credentials?: unknown; analytics?: unknown; extensions?: Record<string, unknown> };
}

export interface ApplicationIndexStoreProviderToken extends ApplicationQualifiableProviderToken<ApplicationIndexBackend | 'valkey'> {
  valkey(options?: Omit<ApplicationValkeyIndexBackend, 'kind'>): ApplicationCapabilityImplementation<ApplicationValkeyIndexBackend>;
}

export interface ApplicationSearchProviderToken
  extends ApplicationQualifiableProviderToken<ApplicationSearchProvider> {
  postgres(
    options: Omit<ApplicationPostgresSearchProvider, 'kind'>,
  ): ApplicationCapabilityImplementation<ApplicationPostgresSearchProvider>;
  openSearch(
    options?: Omit<ApplicationOpenSearchProvider, 'kind'>,
  ): ApplicationCapabilityImplementation<ApplicationOpenSearchProvider>;
  externalOpenSearch(
    options: Omit<ApplicationOpenSearchProvider, 'kind' | 'provision'> & {
      readonly endpoint: string;
    },
  ): ApplicationCapabilityImplementation<ApplicationOpenSearchProvider>;
}

function maintainedBuiltInImplementation<TImplementation extends object>(
  token: ApplicationProviderToken<unknown>,
  constructorExport: string,
  value: TImplementation,
  options: {
    readonly runtimeAdapter: string;
    readonly deploymentFamily?: 'aws' | 'kubernetes';
    readonly deploymentContributor?: string;
    readonly readiness: string;
    readonly lifecycle: 'application' | 'shared' | 'external' | 'retained';
    readonly migration: string;
    readonly maturity?: 'stable' | 'beta' | 'preview' | 'experimental' | 'external';
    readonly evidence?: readonly string[];
    readonly dependencies?: readonly import('./application-capability-implementation.js').ApplicationCapabilityImplementationDependency[];
  },
): ApplicationCapabilityImplementation<TImplementation> {
  return maintainedApplicationCapabilityImplementation(
    token as ApplicationProviderToken<TImplementation>,
    {
      provider: {
        package: '@archimancy/archimancy',
        export: constructorExport,
        version: '0.1.0',
      },
      runtimeAdapter: options.runtimeAdapter,
      ...(options.deploymentFamily ? { deploymentFamily: options.deploymentFamily } : {}),
      ...(options.deploymentContributor
        ? { deploymentContributor: options.deploymentContributor }
        : {}),
      readiness: options.readiness,
      lifecycle: options.lifecycle,
      migration: options.migration,
      evidence: options.evidence ?? [`${constructorExport}.conformance`],
      maturity: options.maturity ?? (options.lifecycle === 'external' ? 'external' : 'beta'),
      ...(options.dependencies ? { dependencies: options.dependencies } : {}),
      value,
    },
  );
}

function maintainedDependencyInput(
  value: object | undefined,
  fallback: ApplicationProviderToken<object>,
): ApplicationCapabilityImplementation<object> | ApplicationProviderToken<object> {
  if (value && applicationCapabilityImplementationMetadata(value)) {
    return value as ApplicationCapabilityImplementation<object>;
  }
  if (value && isApplicationProviderBinding(value)) {
    return value.token as ApplicationProviderToken<object>;
  }
  return fallback;
}

function applicationJobRuntimeDependencies(
  provider: ApplicationKubernetesJobRuntimeProvider | ApplicationAwsJobRuntimeProvider,
): readonly import('./application-capability-implementation.js').ApplicationCapabilityImplementationDependency[] {
  return [
    {
      slot: 'queue',
      requirement: Queue as ApplicationProviderToken<object>,
      requiredGuarantees: ['boundedDelivery'],
      operations: ['queue.submit', 'queue.cancel'],
      input: maintainedDependencyInput(provider.queue as object, Queue as ApplicationProviderToken<object>),
    },
    {
      slot: 'execution-host',
      requirement: FiniteExecutionHost as ApplicationProviderToken<object>,
      requiredGuarantees: ['finiteExecution', 'boundedCancellation'],
      operations: ['job.attempt.start', 'job.attempt.cancel'],
      input: maintainedDependencyInput(provider.executionHost as object, FiniteExecutionHost as ApplicationProviderToken<object>),
    },
    {
      slot: 'results',
      requirement: JobResultStore as ApplicationProviderToken<object>,
      requiredGuarantees: ['terminalCompareAndSet', 'progressRetention'],
      operations: ['job.result.read', 'job.result.write', 'job.progress.write'],
      input: maintainedDependencyInput(provider.results as object, JobResultStore as ApplicationProviderToken<object>),
    },
    {
      slot: 'scheduler',
      requirement: Scheduler as ApplicationProviderToken<object>,
      requiredGuarantees: ['stableDefinitionIdentity', 'stableOccurrenceIdentity'],
      operations: ['schedule.submit', 'schedule.cancel'],
      input: maintainedDependencyInput(provider.scheduler as object, Scheduler as ApplicationProviderToken<object>),
    },
    {
      slot: 'events',
      requirement: EventLog as ApplicationProviderToken<object>,
      requiredGuarantees: ['atLeastOnce', 'stableMessageIds'],
      operations: ['event.publish'],
      input: maintainedDependencyInput(provider.events as object, EventLog as ApplicationProviderToken<object>),
    },
  ];
}

export const IndexStore: ApplicationIndexStoreProviderToken = applicationQualifiableProviderToken({
  name: 'IndexStore',
  description: 'Default app-scoped index backend provider.',
  contract: builtInProviderContract('IndexStore', ['typedIndexes']),
  valkey(options = {}) {
    const provider: ApplicationValkeyIndexBackend = { kind: 'valkey', ...options };
    return maintainedBuiltInImplementation(IndexStore, 'IndexStore.valkey', provider, {
      runtimeAdapter: '@archimancy/runtime',
      ...(provider.provision === false
        ? {}
        : { deploymentContributor: '@archimancy/deployment-compiler/providers/valkey' }),
      readiness: provider.provision === false
        ? 'archimancy.index.valkey.external-readiness/v1alpha1'
        : 'archimancy.index.valkey.readiness/v1alpha1',
      lifecycle: provider.provision === false ? 'external' : 'application',
      migration: 'archimancy.index.valkey.migration/v1alpha1',
    });
  },
});

export const Search: ApplicationSearchProviderToken =
  applicationQualifiableProviderToken({
    name: 'Search',
    description:
      'Rebuildable relationship-aware search projections over canonical application models.',
    contract: builtInProviderContract('Search', [
      'committedChangeSynchronization',
      'typedFilters',
      'generationCutover',
      'authorizationFilters',
    ]),
    accepts: isApplicationSearchProvider,
    postgres(options) {
      if (!applicationTransactionalDatabaseImplementation(options.database)) {
        throw new Error(
          'Search.postgres(...) requires a TransactionalDatabase provider or qualified binding.',
        );
      }
      const maximumCandidateRows = options.maximumCandidateRows ?? 100_000;
      if (
        !Number.isInteger(maximumCandidateRows)
        || maximumCandidateRows < 1
        || maximumCandidateRows > 1_000_000
      ) {
        throw new Error(
          'Search.postgres(...) maximumCandidateRows must be an integer between 1 and 1000000.',
        );
      }
      return maintainedBuiltInImplementation(Search, 'Search.postgres', {
        kind: 'postgres-search',
        ...options,
        maximumCandidateRows,
        capabilities: options.capabilities ?? [
          'text',
          'filters',
          'sort',
          'facets',
        ],
      }, {
        runtimeAdapter: '@archimancy/runtime-postgres/search',
      readiness: 'archimancy.search.postgres.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.search.postgres.migration/v1alpha1',
      dependencies: [{
        slot: 'database',
        requirement: TransactionalDatabase as ApplicationProviderToken<object>,
        requiredGuarantees: ['transactions', 'strongReads'],
        operations: ['database.read', 'database.write'],
        input: maintainedDependencyInput(
          options.database as object,
          TransactionalDatabase as ApplicationProviderToken<object>,
        ),
      }],
      });
    },
    openSearch(options = {}) {
      assertApplicationOpenSearchProvider(options);
      return maintainedBuiltInImplementation(Search, 'Search.openSearch', {
        kind: 'opensearch',
        provision: true,
        ...options,
        capabilities: options.capabilities ?? [
          'text',
          'filters',
          'sort',
          'facets',
          'highlights',
          'fuzzy',
          'openSearchQuery',
        ],
      }, {
        runtimeAdapter: '@archimancy/runtime-opensearch',
        deploymentContributor: '@archimancy/deployment-compiler/providers/opensearch',
        readiness: 'archimancy.search.opensearch.readiness/v1alpha1',
        lifecycle: 'application',
        migration: 'archimancy.search.opensearch.migration/v1alpha1',
      });
    },
    externalOpenSearch(options) {
      if (!applicationProviderRequiredString(options.endpoint)) {
        throw new Error(
          'Search.externalOpenSearch(...) requires a non-empty endpoint.',
        );
      }
      assertApplicationOpenSearchProvider(options);
      return maintainedBuiltInImplementation(Search, 'Search.externalOpenSearch', {
        kind: 'opensearch',
        ...options,
        provision: false,
        capabilities: options.capabilities ?? [
          'text',
          'filters',
          'sort',
          'facets',
          'highlights',
          'fuzzy',
          'openSearchQuery',
        ],
      }, {
        runtimeAdapter: '@archimancy/runtime-opensearch',
        readiness: 'archimancy.search.opensearch.external-readiness/v1alpha1',
        lifecycle: 'external',
        migration: 'archimancy.search.opensearch.external-migration/v1alpha1',
      });
    },
  });

export const TransactionalDatabase: ApplicationTransactionalDatabaseProviderToken = applicationQualifiableProviderToken({
  name: 'TransactionalDatabase',
  description: 'Canonical transactional database provider for application models.',
  contract: builtInProviderContract('TransactionalDatabase', ['transactions', 'strongReads']),
  postgres(options = {}) {
    const provider: ApplicationPostgresTransactionalDatabaseProvider = { kind: 'postgres', ...options };
    assertApplicationPostgresTransactionalDatabaseLifecycle(provider);
    return postgresTransactionalDatabaseImplementation('TransactionalDatabase.postgres', provider);
  },
  migrations: {
    generatedJob(options = {}) {
      return {
        ...options,
        strategy: 'generatedJob',
        compatibility: options.compatibility ?? 'requiresExplicitMigration',
        apply: 'generatedJob',
      };
    },
  },
});

/**
 * Digest-safe snapshot of an admitted `postgres.rls(...)` policy. It carries
 * only the policy identity (kind/default/column/setting) and the
 * trusted-context identity (kind/name/source/trust) — never the arktype
 * schema callable, which would break structuredClone and digest normalization.
 */
export interface ApplicationPostgresRlsAccessSnapshot {
  readonly kind: 'postgresRls';
  readonly default: 'required';
  readonly column: string;
  readonly setting: string;
  readonly context: {
    readonly kind: 'applicationTrustedContext';
    readonly name: string;
    readonly source: 'identity-provider' | 'application-provider';
    readonly trust: 'server-admitted';
  };
}

// A provider configuration is serialized into an implementation plan; a live
// ArkType schema cannot be serialized or recovered from its policy identity.
// Keep the validated policy associated with the exact constructor-owned
// snapshot. A detached/reconstructed snapshot must fail closed at binding.
const localPostgresRlsPolicies = new WeakMap<ApplicationPostgresRlsAccessSnapshot, ApplicationPostgresRlsPolicy>();

function applicationLocalPostgresRlsPolicy(
  snapshot: ApplicationPostgresRlsAccessSnapshot,
): ApplicationPostgresRlsPolicy {
  const policy = localPostgresRlsPolicies.get(snapshot);
  if (!policy) throw new TypeError('Local PostgreSQL provider access requires its original validated trusted-context/RLS declaration.');
  return policy;
}

function snapshotApplicationPostgresRlsAccess(
  policy: ApplicationPostgresRlsPolicy,
): ApplicationPostgresRlsAccessSnapshot {
  const contract = policy.context.contract;
  return Object.freeze({
    kind: 'postgresRls' as const,
    default: 'required' as const,
    column: policy.column,
    setting: policy.setting,
    context: Object.freeze({
      kind: 'applicationTrustedContext' as const,
      name: policy.context.name,
      source: contract.source,
      trust: contract.trust,
    }),
  });
}

/**
 * Fail-closed admission of a required PostgreSQL trusted-context/RLS policy
 * declared on a local PostgreSQL provider or binding. Only a structural
 * `postgres.rls(...)` policy with default `required` is admitted; global,
 * inferred, and foreign-shaped policies are rejected without echoing values.
 */
export function validateApplicationRequiredPostgresRlsAccess(
  value: unknown,
  label: string,
): ApplicationPostgresRlsPolicy {
  const policy = value as Partial<ApplicationPostgresRlsPolicy> | undefined;
  if (
    !policy
    || typeof policy !== 'object'
    || policy.kind !== 'postgresRls'
    || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(policy.column ?? '')
    || !/^[a-zA-Z][a-zA-Z0-9_.-]*$/u.test(policy.setting ?? '')
  ) {
    throw new TypeError(`${label} requires a postgres.rls trusted-context/RLS policy.`);
  }
  if (policy.default !== 'required') {
    throw new TypeError(`${label} admits only a default required trusted-context/RLS policy.`);
  }
  const context = policy.context as { readonly kind?: unknown; readonly name?: unknown } | undefined;
  if (
    !context
    || typeof context !== 'object'
    || context.kind !== 'applicationTrustedContext'
    || typeof context.name !== 'string'
    || !/^[A-Za-z][A-Za-z0-9._-]*$/u.test(context.name)
  ) {
    throw new TypeError(`${label} requires a stable trusted-context/RLS policy context.`);
  }
  const contract = (policy.context as ApplicationPostgresRlsPolicy['context']).contract;
  if (typeof (policy.context as ApplicationPostgresRlsPolicy['context']).schema !== 'function'
    || !contract || (contract.source !== 'identity-provider' && contract.source !== 'application-provider')
    || contract.trust !== 'server-admitted'
    || !contract.jsonSchema || typeof contract.jsonSchema !== 'object' || Array.isArray(contract.jsonSchema)) {
    throw new TypeError(`${label} requires a validated trusted-context/RLS schema contract.`);
  }
  try {
    assertDeclaredTrustedContext(policy.context);
    if (canonicalJsonV1String(contract.jsonSchema)
      !== canonicalJsonV1String(emitArkTypeStructuralJsonSchema((policy.context as ApplicationPostgresRlsPolicy['context']).schema))) {
      throw new TypeError('Trusted-context schema contract differs from its declared schema.');
    }
  } catch {
    throw new TypeError(`${label} requires a validated trusted-context/RLS schema contract.`);
  }
  return value as ApplicationPostgresRlsPolicy;
}

/** @internal One policy-resolution boundary for native bindings and maintained profile packs. */
export function resolveApplicationDatabaseBindingAccess(
  name: string,
  provider: ApplicationTransactionalDatabaseProvider,
  explicit: ApplicationPostgresRlsPolicy | undefined,
): ApplicationPostgresRlsPolicy | undefined {
  if (provider.kind !== 'local-postgres') return explicit;
  const declared = provider.access;
  if (!declared) {
    if (explicit?.default === 'required') {
      throw new TypeError(`Application database ${JSON.stringify(name)} requires provider-declared required trusted-context/RLS access.`);
    }
    return explicit;
  }
  const providerPolicy = applicationLocalPostgresRlsPolicy(declared);
  if (!explicit) return providerPolicy;
  validateApplicationRequiredPostgresRlsAccess(explicit, `Application database ${JSON.stringify(name)} binding access`);
  if (
    explicit.context.name !== declared.context.name
    || explicit.default !== declared.default
    || explicit.column !== declared.column
    || explicit.setting !== declared.setting
    || explicit.context.contract.source !== declared.context.source
    || explicit.context.contract.trust !== declared.context.trust
    || canonicalJsonV1String(explicit.context.contract.jsonSchema)
      !== canonicalJsonV1String(providerPolicy.context.contract.jsonSchema)
  ) {
    throw new Error(
      `Application database ${JSON.stringify(name)} access policy conflicts with the PostgreSQL trusted-context/RLS policy declared by provider "${declared.context.name}" (binding context ${JSON.stringify(explicit.context.name)} default ${JSON.stringify(explicit.default)} column ${JSON.stringify(explicit.column)} vs provider default ${JSON.stringify(declared.default)} column ${JSON.stringify(declared.column)}).`,
    );
  }
  return providerPolicy;
}

/** A native model has one access contract even when its physical database varies by profile. */
export function resolveApplicationSelectedDatabaseBindingAccess(
  name: string,
  selection: ApplicationProviderSelectionValue<ApplicationTransactionalDatabaseProvider>,
  explicit: ApplicationPostgresRlsPolicy | undefined,
): ApplicationPostgresRlsPolicy | undefined {
  let first: ApplicationPostgresRlsPolicy | undefined;
  let firstIdentity: string | undefined;
  for (const [profile, provider] of Object.entries(selection.cases)) {
    const policy = resolveApplicationDatabaseBindingAccess(name, provider, explicit);
    const identity = policy ? canonicalJsonV1String({
      kind: policy.kind, default: policy.default, column: policy.column,
      setting: policy.setting, context: {
        name: policy.context.name,
        source: policy.context.contract.source,
        trust: policy.context.contract.trust,
        jsonSchema: policy.context.contract.jsonSchema,
      },
    }) : '<none>';
    if (firstIdentity !== undefined && identity !== firstIdentity) {
      throw new Error(`Application database ${JSON.stringify(name)} has incompatible trusted-context/RLS access across assembly profiles (including ${profile}). Declare one stable access contract.`);
    }
    firstIdentity = identity;
    first = policy;
  }
  return first;
}

function freezeLocalPostgresConfiguration<T>(value: T): T {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freezeLocalPostgresConfiguration(child);
    Object.freeze(value);
  }
  return value;
}

function postgresTransactionalDatabaseImplementation(
  constructorExport: string,
  provider: ApplicationPostgresTransactionalDatabaseProvider,
): ApplicationCapabilityImplementation<ApplicationPostgresTransactionalDatabaseProvider> {
  const external = provider.ownership === 'external' || provider.provision === false || provider.cluster !== undefined;
  return maintainedBuiltInImplementation(TransactionalDatabase, constructorExport, provider, {
    runtimeAdapter: '@archimancy/runtime-postgres',
    ...(external ? {} : { deploymentFamily: 'kubernetes' }),
    ...(external
      ? {}
      : { deploymentContributor: '@archimancy/deployment-compiler/providers/postgres' }),
    readiness: external
      ? 'archimancy.database.postgres.external-readiness/v1alpha1'
      : 'archimancy.database.postgres.readiness/v1alpha1',
    lifecycle: external ? 'external' : 'application',
    migration: 'archimancy.database.postgres.migration/v1alpha1',
  });
}

const postgresDatabase: ApplicationPostgresDatabaseConstructor = Object.freeze(Object.assign(
  function postgres(options: ApplicationPostgresTransactionalDatabaseOptions = {}) {
    return postgresTransactionalDatabaseImplementation('Database.postgres', TransactionalDatabase.postgres(options));
  },
  {
    local(options: ApplicationLocalPostgresDatabaseOptions = {}) {
      for (const key of Object.keys(options)) {
        if (!['context', 'image', 'physical', 'maxConnections', 'administratorCredential', 'runtimeCredential', 'access'].includes(key)) {
          throw new Error('Database.postgres.local received unsupported configuration.');
        }
      }
      if (options.access !== undefined) {
        validateApplicationRequiredPostgresRlsAccess(options.access, 'Database.postgres.local access');
      }
      for (const field of ['context', 'image'] as const) {
        const value = options[field];
        if (value === undefined) continue;
        assertExternalConfigString(value, `Database.postgres.local ${field}`);
        if (typeof value === 'string' && (field === 'context'
          ? !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/u.test(value)
          : !/^\S+@sha256:[a-f0-9]{64}$/u.test(value))) {
          throw new Error(`Database.postgres.local ${field} requires an explicit context identifier or pinned image digest.`);
        }
      }
      if (options.physical !== undefined) {
        const physical = options.physical;
        if (!physical || typeof physical !== 'object' || Array.isArray(physical)
          || Object.keys(physical).length !== 3
          || !['port', 'containerName', 'volumeName'].every(key => Object.hasOwn(physical, key))
          || !Number.isSafeInteger(physical.port) || physical.port < 1 || physical.port > 65535
          || ![physical.containerName, physical.volumeName].every(value =>
            typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]*$/u.test(value))
          || physical.containerName === physical.volumeName) {
          throw new Error('Database.postgres.local physical requires an explicit TCP port and distinct Docker container/volume names.');
        }
      }
      if (options.maxConnections !== undefined) {
        const value = options.maxConnections;
        if (typeof value === 'number') postgresConnectionCapacity(value);
        if (!(typeof value === 'number' && Number.isSafeInteger(value) && value >= 4 && value <= 262143)
          && !(isApplicationConfigurationBinding(value) && value.kind === 'config' && value.valueType === 'integer')) {
          throw new Error('Database.postgres.local maxConnections requires an integer from 4 through 262143 or config.env.integer binding.');
        }
      }
      for (const field of ['administratorCredential', 'runtimeCredential'] as const) {
        if (options[field] !== undefined) assertExternalSecretBinding(options[field], `Database.postgres.local ${field}`);
      }
      // The trusted-context factory froze an isolated schema contract. Keep
      // that authenticated handle outside serializable provider configuration.
      const { access: _liveAccess, ...optionFields } = options;
      const snapshot = options.access === undefined ? undefined : snapshotApplicationPostgresRlsAccess(options.access);
      if (snapshot && options.access) {
        localPostgresRlsPolicies.set(snapshot, Object.freeze({
          ...options.access,
          context: options.access.context,
        }));
      }
      const provider: ApplicationLocalPostgresTransactionalDatabaseProvider = freezeLocalPostgresConfiguration({
        ...structuredClone(optionFields), kind: 'local-postgres', retention: 'retain',
        ...(snapshot ? { access: snapshot } : {}),
      });
      return maintainedBuiltInImplementation(TransactionalDatabase, 'Database.postgres.local', provider, {
        runtimeAdapter: '@archimancy/runtime-postgres',
        deploymentContributor: '@archimancy/deployment-alchemy/providers/local-postgres',
        readiness: 'archimancy.database.postgres.local-readiness/v1alpha1',
        lifecycle: 'retained',
        migration: 'archimancy.database.postgres.local-migration/v1alpha1',
        maturity: 'experimental',
        evidence: [],
      });
    },
    pglite() {
      const provider: ApplicationPgliteTransactionalDatabaseProvider = Object.freeze({ kind: 'pglite', retention: 'retain' });
      return maintainedBuiltInImplementation(TransactionalDatabase, 'Database.postgres.pglite', provider, {
        runtimeAdapter: '@archimancy/runtime-satellite',
        readiness: 'archimancy.database.postgres.pglite-readiness/v1alpha1',
        lifecycle: 'retained',
        migration: 'archimancy.database.postgres.pglite-migration/v1alpha1',
        maturity: 'experimental',
        evidence: [],
      });
    },
  },
));

export const Database: ApplicationDatabaseConstructors = Object.freeze({
  postgres: postgresDatabase,
  auroraPostgres(options: Omit<ApplicationAuroraPostgresTransactionalDatabaseProvider, 'kind'>) {
    assertApplicationAwsAccount(options.account, 'Database.auroraPostgres');
    if (options.database !== undefined && !applicationProviderRequiredString(options.database)) {
      throw new Error('Database.auroraPostgres({ database }) must not be empty.');
    }
    if (options.readers !== undefined && (!Number.isSafeInteger(options.readers) || options.readers < 0)) {
      throw new Error('Database.auroraPostgres({ readers }) must be a non-negative safe integer.');
    }
    for (const [field, value] of [
      ['minimumCapacity', options.minimumCapacity],
      ['maximumCapacity', options.maximumCapacity],
    ] as const) {
      if (value !== undefined && (!Number.isFinite(value) || value <= 0)) {
        throw new Error(`Database.auroraPostgres({ ${field} }) must be positive.`);
      }
    }
    if (
      options.minimumCapacity !== undefined
      && options.maximumCapacity !== undefined
      && options.minimumCapacity > options.maximumCapacity
    ) {
      throw new Error('Database.auroraPostgres minimumCapacity cannot exceed maximumCapacity.');
    }
    const provider: ApplicationAuroraPostgresTransactionalDatabaseProvider = {
      kind: 'aurora-postgresql',
      retention: 'retain',
      ...options,
    };
    return maintainedBuiltInImplementation(TransactionalDatabase, 'Database.auroraPostgres', provider, {
      runtimeAdapter: '@archimancy/runtime-postgres',
      deploymentContributor: '@archimancy/deployment-alchemy/providers/aurora-postgres',
      readiness: 'archimancy.database.aurora-postgres.readiness/v1alpha1',
      lifecycle: provider.retention === 'retain' ? 'retained' : 'application',
      migration: 'archimancy.database.aurora-postgres.migration/v1alpha1',
      maturity: 'experimental',
    });
  },
  externalPostgres(options: ApplicationExternalPostgresDatabaseOptions) {
    if ('host' in options) {
      assertExternalConfigString(options.host, 'Database.externalPostgres({ host })');
      assertExternalConfigInteger(options.port, 'Database.externalPostgres({ port })');
      assertExternalConfigString(options.database, 'Database.externalPostgres({ database })');
      assertExternalSecretBinding(options.user, 'Database.externalPostgres({ user })');
      assertExternalSecretBinding(options.password, 'Database.externalPostgres({ password })');
      if (options.tls?.ca) {
        assertExternalSecretBinding(options.tls.ca, 'Database.externalPostgres({ tls.ca })');
      }
      if (
        (options.tls?.mode === 'verify-ca' || options.tls?.mode === 'verify-full')
        && !options.tls.ca
      ) {
        throw new Error(
          `Database.externalPostgres({ tls: { mode: ${JSON.stringify(options.tls.mode)} } }) requires a CA Secret binding.`,
        );
      }
      const {
        host,
        port,
        database,
        user,
        password,
        tls,
        ...providerOptions
      } = options;
      const name = externalProviderName(providerOptions.name, 'external-postgres');
      const namespace = providerOptions.namespace;
      const connectionSecretName = `${name}-connection`;
      const provider = TransactionalDatabase.postgres({
        ...providerOptions,
        name,
        ownership: 'external',
        provision: false,
        database: typeof database === 'string' ? database : name,
        connectionSecret: {
          apiVersion: 'v1',
          kind: 'Secret',
          name: connectionSecretName,
          ...(namespace ? { namespace } : {}),
        },
        connectionSecretKey: 'uri',
        externalConnection: {
          kind: 'environment',
          host,
          port,
          database,
          user,
          password,
          ...(tls ? { tls } : {}),
        },
      });
      return maintainedBuiltInImplementation(
        TransactionalDatabase,
        'Database.externalPostgres',
        provider,
        {
          runtimeAdapter: '@archimancy/runtime-postgres',
          readiness: 'archimancy.database.postgres.external-readiness/v1alpha1',
          lifecycle: 'external',
          migration: 'archimancy.database.postgres.external-migration/v1alpha1',
        },
      );
    }
    const {
      connection,
      ...providerOptions
    } = options;
    if (!connection && !providerOptions.cluster) {
      throw new Error(
        'Database.externalPostgres(...) requires connection or an external CNPG cluster reference.',
      );
    }
    if (connection && !applicationProviderRequiredString(connection.secretName)) {
      throw new Error(
        'Database.externalPostgres(...) connection.secretName must not be empty.',
      );
    }
    const provider = TransactionalDatabase.postgres({
      ...providerOptions,
      ownership: 'external',
      provision: false,
      ...(connection
        ? {
            connectionSecret: {
              apiVersion: 'v1',
              kind: 'Secret',
              name: connection.secretName,
              ...(connection.namespace
                ? { namespace: connection.namespace }
                : {}),
            },
          }
        : {}),
      ...(connection?.key ? { connectionSecretKey: connection.key } : {}),
    });
    return maintainedBuiltInImplementation(
      TransactionalDatabase,
      'Database.externalPostgres',
      provider,
      {
        runtimeAdapter: '@archimancy/runtime-postgres',
        readiness: 'archimancy.database.postgres.external-readiness/v1alpha1',
        lifecycle: 'external',
        migration: 'archimancy.database.postgres.external-migration/v1alpha1',
      },
    );
  },
  migrations: TransactionalDatabase.migrations,
});

export const CounterStore: ApplicationQualifiableProviderToken<ApplicationCounterStoreProvider> = applicationQualifiableProviderToken({
  name: 'CounterStore',
  description: 'Default app-scoped counter backend provider.',
  contract: builtInProviderContract('CounterStore', ['atomicIncrement']),
});

export const EventSource: ApplicationQualifiableProviderToken<ApplicationEventSourceProvider> = applicationQualifiableProviderToken({
  name: 'EventSource',
  description: 'Default app-scoped event source provider.',
  contract: builtInProviderContract('EventSource', ['watch']),
});

export const EventLog: ApplicationEventLogProviderToken = applicationQualifiableProviderToken({
  name: 'EventLog',
  description: 'Durable app-scoped command and committed-event transport provider.',
  contract: builtInProviderContract('EventLog', ['atLeastOnce', 'stableMessageIds', 'replay']),
  accepts: isApplicationEventLogProvider,
  jetStream(options = {}) {
    assertApplicationEventLogServers(options.servers, 'EventLog.jetStream({ servers })');
    if (options.authMode === 'credentials' && (!options.connectionSecret
      || typeof options.inboxPrefix !== 'string' || !/^_INBOX\.[A-Za-z0-9_.-]+$/u.test(options.inboxPrefix))) {
      throw new Error('EventLog.jetStream credentials require a Secret reference and the user JWT inbox prefix.');
    }
    const streamOwnership = options.streamOwnership ?? (options.provision === false ? 'external' : 'application');
    if (streamOwnership === 'external' && options.streamRetentionPolicy !== undefined) {
      throw new Error('EventLog.jetStream({ streamRetentionPolicy }) requires streamOwnership: "application".');
    }
    const external = options.provision === false && streamOwnership === 'external';
    return maintainedBuiltInImplementation(EventLog, 'EventLog.jetStream', {
      kind: 'nats-jetstream',
      ...options,
    }, {
      runtimeAdapter: '@archimancy/runtime-nats/event-log',
      // An external endpoint and stream own no infrastructure: a readiness-only member with no contributor.
      ...(external ? {} : {
        deploymentContributor: options.provision === false
          ? '@archimancy/deployment-alchemy/providers/jetstream-stream'
          : '@archimancy/deployment-compiler/providers/nats-jetstream',
      }),
      readiness: external
        ? 'archimancy.event-log.jetstream.external-readiness/v1alpha1'
        : 'archimancy.event-log.jetstream.readiness/v1alpha1',
      lifecycle: external ? 'external' : 'application',
      migration: 'archimancy.event-log.jetstream.migration/v1alpha1',
    });
  },
  kinesis(options) {
    assertApplicationAwsAccount(options.account, 'EventLog.kinesis');
    if (options.streamName !== undefined && !options.streamName.trim()) {
      throw new Error('EventLog.kinesis({ streamName }) must not be empty.');
    }
    if (options.retentionHours !== undefined && (!Number.isSafeInteger(options.retentionHours) || options.retentionHours < 24)) {
      throw new Error('EventLog.kinesis({ retentionHours }) must be a safe integer of at least 24.');
    }
    return maintainedBuiltInImplementation(EventLog, 'EventLog.kinesis', {
      kind: 'kinesis',
      ...options,
    }, {
      runtimeAdapter: '@archimancy/runtime-aws/kinesis',
      deploymentContributor: '@archimancy/deployment-alchemy/providers/kinesis',
      readiness: 'archimancy.event-log.kinesis.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.event-log.kinesis.migration/v1alpha1',
      maturity: 'experimental',
    });
  },
  rivet(options = {}) {
    const { actorRuntime, ...settings } = options;
    if (settings.shards !== undefined && (!Number.isSafeInteger(settings.shards) || settings.shards < 1 || settings.shards > 64)) {
      throw new Error('EventLog.rivet({ shards }) must be a safe integer between 1 and 64.');
    }
    let validatedLanes: readonly string[] | undefined;
    if (settings.lanes !== undefined) {
      if (!Array.isArray(settings.lanes) || settings.lanes.length === 0) {
        throw new Error('EventLog.rivet({ lanes }) must be a non-empty array when declared.');
      }
      const seen = new Set<string>();
      const normalized: string[] = [];
      for (const lane of settings.lanes) {
        if (typeof lane !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u.test(lane)) {
          throw new Error('EventLog.rivet({ lanes }) entries must be 1-64 letters, digits, dots, dashes or underscores.');
        }
        if (seen.has(lane)) {
          throw new Error(`EventLog.rivet({ lanes }) contains duplicate lane ${JSON.stringify(lane)}.`);
        }
        seen.add(lane);
        normalized.push(lane);
      }
      validatedLanes = Object.freeze(normalized);
    }
    if (settings.drainLegacyStream !== undefined && typeof settings.drainLegacyStream !== 'boolean') {
      throw new Error('EventLog.rivet({ drainLegacyStream }) must be a boolean when declared.');
    }
    const provider: ApplicationRivetEventLogProvider = {
      kind: 'rivet-event-log',
      stream: settings.stream ?? 'ARCHIMANCY_EVENTS',
      pool: settings.pool ?? 'events',
      retentionSeconds: settings.retentionSeconds ?? 7 * 24 * 60 * 60,
      ...(settings.shards !== undefined ? { shards: settings.shards } : {}),
      ...(validatedLanes !== undefined ? { lanes: validatedLanes } : {}),
      ...(settings.drainLegacyStream !== undefined ? { drainLegacyStream: settings.drainLegacyStream } : {}),
    };
    if (!/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/u.test(provider.stream)) {
      throw new Error('EventLog.rivet({ stream }) must be 1-128 letters, digits, dots, dashes or underscores.');
    }
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/u.test(provider.pool)) throw new Error('EventLog.rivet({ pool }) must be a lowercase DNS-style label.');
    if (!Number.isSafeInteger(provider.retentionSeconds) || provider.retentionSeconds < 60) {
      throw new Error('EventLog.rivet({ retentionSeconds }) must be a safe integer of at least 60.');
    }
    if (actorRuntime && applicationCapabilityImplementationMetadata(actorRuntime)) {
      const selected = actorRuntime as ApplicationCapabilityImplementation<ApplicationRivetActorRuntimeProvider>;
      if (selected.kind !== 'rivet-actors') throw new Error('EventLog.rivet({ actorRuntime }) requires an ActorRuntime.rivet(...) implementation.');
      if (selected.pool === provider.pool) throw new Error(`EventLog.rivet({ pool }) must differ from the actor runtime's pool ${JSON.stringify(provider.pool)}.`);
    }
    return maintainedBuiltInImplementation(EventLog, 'EventLog.rivet', provider, {
      runtimeAdapter: '@archimancy/runtime-rivet/event-log',
      readiness: 'archimancy.event-log.rivet.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.event-log.rivet.migration/v1alpha1',
      maturity: 'experimental',
      dependencies: [{
        slot: 'actor-runtime',
        requirement: ActorRuntime as ApplicationProviderToken<object>,
        operations: ['actor.host'],
        input: maintainedDependencyInput(actorRuntime as object | undefined, ActorRuntime as ApplicationProviderToken<object>),
      }],
    });
  },
});

export const Secret: ApplicationQualifiableProviderToken<ApplicationSecretProvider> = applicationQualifiableProviderToken({
  name: 'Secret',
  description: 'Default app-scoped secret material provider.',
  contract: builtInProviderContract('Secret', ['secretReferences']),
});

export const Queue: ApplicationQueueProviderToken = applicationQualifiableProviderToken({
  name: 'Queue',
  description: 'Default app-scoped queue provider.',
  contract: builtInProviderContract('Queue', ['boundedDelivery']),
  jetStream(options) {
    return maintainedBuiltInImplementation(Queue, 'Queue.jetStream', {
      kind: 'jetstream-job-queue',
      ...options,
    }, {
      runtimeAdapter: '@archimancy/runtime-nats/job-queue',
      deploymentContributor: '@archimancy/deployment-compiler/providers/job-queue-jetstream',
      readiness: 'archimancy.job-queue.jetstream.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.job-queue.jetstream.migration/v1alpha1',
      maturity: 'experimental',
      dependencies: [{
        slot: 'event-log',
        requirement: EventLog as ApplicationProviderToken<object>,
        requiredGuarantees: ['atLeastOnce', 'stableMessageIds'],
        operations: ['event.publish', 'event.consume'],
        input: maintainedDependencyInput(
          options.eventLog as object,
          EventLog as ApplicationProviderToken<object>,
        ),
      }],
    });
  },
  sqs(options) {
    return maintainedBuiltInImplementation(Queue, 'Queue.sqs', {
      kind: 'sqs-job-queue',
      ...options,
    }, {
      runtimeAdapter: '@archimancy/runtime-aws/job-queue',
      deploymentContributor: '@archimancy/deployment-alchemy/providers/sqs-job-queue',
      readiness: 'archimancy.job-queue.sqs.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.job-queue.sqs.migration/v1alpha1',
      maturity: 'experimental',
    });
  },
});

export const ObjectStorage: ApplicationObjectStorageProviderToken = applicationQualifiableProviderToken({
  name: 'ObjectStorage',
  description: 'Default app-scoped object storage provider.',
  contract: builtInProviderContract('ObjectStorage', ['objectReadWrite', 'boundedObjects', 'serverOnlyCredentials']),
  accepts: isApplicationObjectStorageProvider,
  s3(options) {
    if ('account' in options) {
      assertApplicationAwsAccount(options.account, 'ObjectStorage.s3');
      if (options.bucket !== undefined) requireProviderConfigString(options.bucket, 'ObjectStorage.s3 bucket');
      const region = options.region ?? options.account.region;
      requireProviderConfigString(region, 'ObjectStorage.s3 region');
      if (options.retention !== undefined && options.retention !== 'retain' && options.retention !== 'delete') {
        throw new Error('ObjectStorage.s3({ retention }) must be "retain" or "delete".');
      }
      const provider: ApplicationAwsS3ObjectStorageProvider = { kind: 's3', ...options, region };
      return maintainedBuiltInImplementation(ObjectStorage, 'ObjectStorage.s3', provider, {
        runtimeAdapter: '@archimancy/runtime/object-storage-s3',
        deploymentContributor: '@archimancy/deployment-alchemy/providers/s3-object-storage',
        readiness: 'archimancy.object-storage.s3.aws-readiness/v1alpha1',
        lifecycle: provider.retention === 'retain' ? 'retained' : 'application',
        migration: 'archimancy.object-storage.s3.migration/v1alpha1',
      });
    }
    if (!applicationProviderRequiredString(options.bucket)) throw new Error('ObjectStorage.s3(...) requires bucket for an external S3-compatible service.');
    if (!applicationProviderRequiredString(options.region)) throw new Error('ObjectStorage.s3(...) requires region for an external S3-compatible service.');
    const dynamicOwnership = applicationTypeKroExpressionValue(options.ownership);
    if (!dynamicOwnership && options.ownership === 'direct-provisioned' && !options.credentialsSecret) {
      throw new Error('ObjectStorage.s3({ ownership: "direct-provisioned" }) requires the Secret reference produced by the direct provisioning boundary.');
    }
    if (!dynamicOwnership && options.ownership === 'direct-provisioned' && options.provisioning?.kind !== 'local-s3'
      && !applicationTypeKroExpressionValue(options.provisioning?.storageClassName)
      && !applicationProviderRequiredString(options.provisioning?.storageClassName)) {
      throw new Error('ObjectStorage.s3({ ownership: "direct-provisioned" }) requires provisioning.storageClassName for an ObjectBucketClaim.');
    }
    if (!dynamicOwnership && options.ownership !== 'direct-provisioned' && options.provisioning) {
      throw new Error('ObjectStorage.s3({ provisioning }) is valid only with ownership: "direct-provisioned".');
    }
    const provider: ApplicationS3ObjectStorageProvider = { kind: 's3', ...options };
    const external = provider.ownership !== 'direct-provisioned';
    return maintainedBuiltInImplementation(ObjectStorage, 'ObjectStorage.s3', provider, {
      runtimeAdapter: '@archimancy/runtime/object-storage-s3',
      ...(external ? {} : {
        deploymentContributor: '@archimancy/deployment-compiler/providers/object-storage',
      }),
      readiness: external
        ? 'archimancy.object-storage.s3.external-readiness/v1alpha1'
        : 'archimancy.object-storage.s3.readiness/v1alpha1',
      lifecycle: external
        ? 'external'
        : 'application',
      migration: 'archimancy.object-storage.s3.migration/v1alpha1',
    });
  },
  rookCeph(options) {
    if (
      !applicationProviderRequiredString(options.namespace)
      || !applicationProviderRequiredString(options.bucket)
      || !applicationProviderRequiredString(options.endpoint)
    ) {
      throw new Error('ObjectStorage.rookCeph(...) requires non-empty namespace, bucket, and endpoint values.');
    }
    if (!applicationProviderRequiredString(options.storageClassName)) {
      throw new Error('ObjectStorage.rookCeph({ storageClassName }) must not be empty.');
    }
    const provider: ApplicationS3ObjectStorageProvider = {
      kind: 's3',
      cluster: options.cluster,
      name: options.name ?? 'object-storage',
      bucket: options.bucket,
      region: options.region ?? 'us-east-1',
      endpoint: options.endpoint,
      forcePathStyle: true,
      credentialsSecret: options.credentialsSecret,
      ownership: 'direct-provisioned',
      retention: options.retention ?? 'retain',
      provisioning: {
        kind: 'object-bucket-claim',
        claimName: options.name ?? 'object-storage',
        storageClassName: options.storageClassName,
        claimLifecycle: 'application',
      },
    };
    return maintainedBuiltInImplementation(ObjectStorage, 'ObjectStorage.rookCeph', provider, {
      runtimeAdapter: '@archimancy/runtime/object-storage-s3',
      deploymentContributor: '@archimancy/deployment-typekro/providers/rook-ceph-object-storage',
      readiness: 'archimancy.object-storage.rook-ceph.readiness/v1alpha1',
      lifecycle: provider.retention === 'retain' ? 'retained' : 'application',
      migration: 'archimancy.object-storage.rook-ceph.migration/v1alpha1',
      maturity: 'experimental',
    });
  },
  configMap(options = {}) {
    return maintainedBuiltInImplementation(ObjectStorage, 'ObjectStorage.configMap', {
      kind: 'kubernetes-configmap-objects',
      ...options,
    }, {
      runtimeAdapter: '@archimancy/runtime-kubernetes/object-storage',
      deploymentContributor: '@archimancy/deployment-compiler/providers/object-storage',
      readiness: 'archimancy.object-storage.config-map.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.object-storage.config-map.migration/v1alpha1',
    });
  },
  backup(provider, options) {
    const storage = applicationObjectStorageImplementation(provider);
    if (storage?.kind !== 's3') {
      throw new Error(
        'ObjectStorage.backup(provider, ...) requires an S3 object-storage provider.',
      );
    }
    if ('account' in storage) {
      throw new Error('ObjectStorage.backup(provider, ...) requires an external S3-compatible provider with a concrete credentials Secret.');
    }
    if (!applicationProviderRequiredString(options.prefix)) {
      throw new Error('ObjectStorage.backup(..., { prefix }) must not be empty.');
    }
    if (!storage.credentialsSecret?.name) {
      throw new Error(
        'ObjectStorage.backup(provider, ...) requires provider credentialsSecret.',
      );
    }
    return {
      kind: 's3',
      destinationPath: applicationTypeKroString(
        's3://',
        storage.bucket,
        '/',
        options.prefix.replace(/^\/+|\/+$/g, ''),
      ),
      ...(storage.endpoint ? { endpoint: storage.endpoint } : {}),
      credentialsSecret: storage.credentialsSecret,
      accessKeyIdKey:
        options.accessKeyIdKey
        ?? storage.accessKeyIdKey
        ?? 'AWS_ACCESS_KEY_ID',
      secretAccessKeyKey:
        options.secretAccessKeyKey
        ?? storage.secretAccessKeyKey
        ?? 'AWS_SECRET_ACCESS_KEY',
      ...(options.regionKey ? { regionKey: options.regionKey } : {}),
    };
  },
});

export const HttpExposure: ApplicationHttpExposureProviderToken = applicationQualifiableProviderToken({
  name: 'HttpExposure',
  description: 'Default app-scoped HTTP exposure provider.',
  contract: builtInProviderContract('HttpExposure', ['httpRouting']),
  ingress(options = {}) {
    if (options.controllerNamespace !== undefined && !options.controllerNamespace.trim()) {
      throw new Error('HttpExposure.ingress({ controllerNamespace }) must not be empty when provided.');
    }
    const provider: ApplicationIngressHttpExposureProvider = { kind: 'ingress', ...options };
    return maintainedBuiltInImplementation(HttpExposure, 'HttpExposure.ingress', provider, {
      runtimeAdapter: '@archimancy/runtime-kubernetes/http-exposure',
      readiness: 'archimancy.http-exposure.ingress.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.http-exposure.ingress.migration/v1alpha1',
    });
  },
  nodePort(options) {
    if (!options.host.trim()) throw new Error('HttpExposure.nodePort({ host }) must not be empty.');
    if (!applicationProviderNodePort(options.nodePort)) {
      throw new Error('HttpExposure.nodePort({ nodePort }) must be an integer in the Kubernetes NodePort range 30000-32767 or a typed installation reference.');
    }
    const provider: ApplicationNodePortHttpExposureProvider = { kind: 'node-port', ...options };
    return maintainedBuiltInImplementation(HttpExposure, 'HttpExposure.nodePort', provider, {
      runtimeAdapter: '@archimancy/runtime-kubernetes/http-exposure',
      readiness: 'archimancy.http-exposure.node-port.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.http-exposure.node-port.migration/v1alpha1',
    });
  },
  gateway(options) {
    const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
    if (!label.test(options.gateway.name) || !label.test(options.gateway.namespace)) {
      throw new Error('HttpExposure.gateway({ gateway }) requires a Kubernetes name and namespace.');
    }
    const listener = options.listener ?? 'https';
    if (!label.test(listener)) throw new Error('HttpExposure.gateway({ listener }) must be a Gateway listener name.');
    const scheme = options.scheme ?? 'https';
    if (scheme !== 'https' && scheme !== 'http') throw new Error('HttpExposure.gateway({ scheme }) must be "https" or "http".');
    if (options.hostnames.length === 0) throw new Error('HttpExposure.gateway({ hostnames }) must name at least one hostname.');
    for (const hostname of options.hostnames) {
      if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(hostname)) {
        throw new Error(`HttpExposure.gateway({ hostnames }) entry ${JSON.stringify(hostname)} must be a lowercase DNS name without a wildcard.`);
      }
    }
    const provider: ApplicationGatewayHttpExposureProvider = {
      kind: 'gateway',
      gateway: { name: options.gateway.name, namespace: options.gateway.namespace },
      listener,
      scheme,
      hostnames: [...options.hostnames],
    };
    return maintainedBuiltInImplementation(HttpExposure, 'HttpExposure.gateway', provider, {
      runtimeAdapter: '@archimancy/runtime-kubernetes/http-exposure',
      readiness: 'archimancy.http-exposure.gateway.readiness/v1alpha1',
      lifecycle: 'external',
      migration: 'archimancy.http-exposure.gateway.migration/v1alpha1',
    });
  },
  lan(options = {}) {
    const port = options.port ?? 8443;
    if (!Number.isInteger(port) || port < 1 || port > 65_535) throw new Error('HttpExposure.lan({ port }) must be a TCP port from 1 to 65535.');
    const provider: ApplicationLanHttpExposureProvider = { kind: 'lan', port };
    return maintainedBuiltInImplementation(HttpExposure, 'HttpExposure.lan', provider, {
      runtimeAdapter: '@archimancy/runtime-satellite/lan-exposure',
      readiness: 'archimancy.http-exposure.lan.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.http-exposure.lan.migration/v1alpha1',
      maturity: 'experimental',
    });
  },
  kubernetes(options) {
    assertApplicationImplementationInput(options.host, ApplicationHost, 'HttpExposure.kubernetes host');
    assertApplicationImplementationInput(options.certificate, Certificate, 'HttpExposure.kubernetes certificate');
    assertApplicationImplementationInput(options.dns, DnsPublication, 'HttpExposure.kubernetes dns');
    const provider: ApplicationIngressHttpExposureProvider = { kind: 'ingress', ...options };
    return maintainedBuiltInImplementation(HttpExposure, 'HttpExposure.kubernetes', provider, {
      runtimeAdapter: '@archimancy/runtime-kubernetes/http-exposure',
      deploymentContributor: '@archimancy/deployment-compiler/providers/http-exposure-kubernetes',
      readiness: 'archimancy.http-exposure.kubernetes.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.http-exposure.kubernetes.migration/v1alpha1',
      maturity: 'experimental',
      dependencies: [
        {
          slot: 'host',
          requirement: ApplicationHost as ApplicationProviderToken<object>,
          requiredGuarantees: ['immutableArtifact', 'readiness'],
          operations: ['endpoint.read'],
          input: maintainedDependencyInput(options.host as object, ApplicationHost as ApplicationProviderToken<object>),
        },
        {
          slot: 'certificate',
          requirement: Certificate as ApplicationProviderToken<object>,
          requiredGuarantees: ['managedCertificate'],
          operations: ['certificate.read'],
          input: maintainedDependencyInput(options.certificate as object, Certificate as ApplicationProviderToken<object>),
        },
        {
          slot: 'dns',
          requirement: DnsPublication as ApplicationProviderToken<object>,
          requiredGuarantees: ['dnsPublication'],
          operations: ['dns.write'],
          input: maintainedDependencyInput(options.dns as object, DnsPublication as ApplicationProviderToken<object>),
        },
      ],
    });
  },
  aws(options) {
    assertApplicationAwsAccount(options.account, 'HttpExposure.aws');
    assertApplicationImplementationInput(options.host, ApplicationHost, 'HttpExposure.aws host');
    assertApplicationImplementationInput(options.certificate, Certificate, 'HttpExposure.aws certificate');
    assertApplicationImplementationInput(options.dns, DnsPublication, 'HttpExposure.aws dns');
    return maintainedBuiltInImplementation(HttpExposure, 'HttpExposure.aws', {
      kind: 'aws-http-exposure',
      ...options,
    }, {
      runtimeAdapter: '@archimancy/runtime-aws/http-exposure',
      deploymentContributor: '@archimancy/deployment-alchemy/providers/http-exposure',
      readiness: 'archimancy.http-exposure.aws.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.http-exposure.aws.migration/v1alpha1',
      dependencies: [
        {
          slot: 'host',
          requirement: ApplicationHost as ApplicationProviderToken<object>,
          requiredGuarantees: ['immutableArtifact', 'readiness'],
          operations: ['endpoint.read'],
          input: maintainedDependencyInput(options.host as object, ApplicationHost as ApplicationProviderToken<object>),
        },
        {
          slot: 'certificate',
          requirement: Certificate as ApplicationProviderToken<object>,
          requiredGuarantees: ['managedCertificate'],
          operations: ['certificate.read'],
          input: maintainedDependencyInput(options.certificate as object, Certificate as ApplicationProviderToken<object>),
        },
        {
          slot: 'dns',
          requirement: DnsPublication as ApplicationProviderToken<object>,
          requiredGuarantees: ['dnsPublication'],
          operations: ['dns.write'],
          input: maintainedDependencyInput(options.dns as object, DnsPublication as ApplicationProviderToken<object>),
        },
      ],
    });
  },
});

export const Certificate: ApplicationCertificateProviderToken = applicationQualifiableProviderToken({
  name: 'Certificate',
  description: 'Managed TLS certificate provider for public application exposure.',
  contract: builtInProviderContract('Certificate', ['managedCertificate']),
  certManager(options) {
    if (!applicationProviderStringOrInstallationReference(options.issuerRef.name)) {
      throw new Error('Certificate.certManager({ issuerRef.name }) must not be empty.');
    }
    const provider: ApplicationCertManagerCertificateProvider = { kind: 'cert-manager', ...options };
    return maintainedBuiltInImplementation(Certificate, 'Certificate.certManager', provider, {
      runtimeAdapter: '@archimancy/runtime-kubernetes/certificate',
      deploymentContributor: '@archimancy/deployment-compiler/providers/cert-manager-certificate',
      readiness: 'archimancy.certificate.cert-manager.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.certificate.cert-manager.migration/v1alpha1',
      maturity: 'experimental',
    });
  },
  acm(options) {
    assertApplicationAwsAccount(options.account, 'Certificate.acm');
    requireProviderConfigString(options.domain, 'Certificate.acm domain');
    return maintainedBuiltInImplementation(Certificate, 'Certificate.acm', {
      kind: 'acm-certificate',
      ...options,
    }, {
      runtimeAdapter: '@archimancy/runtime-aws/certificate',
      deploymentContributor: '@archimancy/deployment-alchemy/providers/acm-certificate',
      readiness: 'archimancy.certificate.acm.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.certificate.acm.migration/v1alpha1',
    });
  },
});

export const DnsPublication: ApplicationDnsPublicationProviderToken = applicationQualifiableProviderToken({
  name: 'DnsPublication',
  description: 'Managed DNS publication provider for public application exposure.',
  contract: builtInProviderContract('DnsPublication', ['dnsPublication']),
  externalDns(options = {}) {
    if (options.hostname !== undefined) {
      requireProviderConfigString(options.hostname, 'DnsPublication.externalDns hostname');
    }
    const provider: ApplicationExternalDnsPublicationProvider = { kind: 'external-dns', ...options };
    return maintainedBuiltInImplementation(DnsPublication, 'DnsPublication.externalDns', provider, {
      runtimeAdapter: '@archimancy/runtime-kubernetes/dns-publication',
      deploymentContributor: '@archimancy/deployment-compiler/providers/external-dns-publication',
      readiness: 'archimancy.dns.external-dns.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.dns.external-dns.migration/v1alpha1',
      maturity: 'experimental',
    });
  },
  route53(options) {
    assertApplicationAwsAccount(options.account, 'DnsPublication.route53');
    requireProviderConfigString(options.zone, 'DnsPublication.route53 zone');
    requireProviderConfigString(options.hostname, 'DnsPublication.route53 hostname');
    return maintainedBuiltInImplementation(DnsPublication, 'DnsPublication.route53', {
      kind: 'route53-dns-publication',
      ...options,
    }, {
      runtimeAdapter: '@archimancy/runtime-aws/dns-publication',
      deploymentContributor: '@archimancy/deployment-alchemy/providers/route53-dns-publication',
      readiness: 'archimancy.dns.route53.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.dns.route53.migration/v1alpha1',
    });
  },
});

export const Cdn: ApplicationCdnProviderToken = applicationQualifiableProviderToken({
  name: 'Cdn',
  description: 'Declarative same-origin CDN edge caching and invalidation provider.',
  contract: builtInProviderContract('Cdn', ['edgeCaching', 'pathInvalidation']),
  local(options = {}) {
    const publicOrigin = normalizeApplicationCdnOrigin(options.publicOrigin);
    const provider: ApplicationLocalCdnProvider = {
      kind: 'local-cdn',
      ...(publicOrigin ? { publicOrigin } : {}),
    };
    return maintainedBuiltInImplementation(Cdn, 'Cdn.local', provider, {
      runtimeAdapter: '@archimancy/archimancy/cdn-runtime',
      readiness: 'archimancy.cdn.local.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.cdn.local.migration/v1alpha1',
    });
  },
  awsCloudFront(options) {
    assertApplicationAwsAccount(options.account, 'Cdn.awsCloudFront');
    if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u.test(options.domain)) {
      throw new Error(`Cdn.awsCloudFront({ domain }) entry ${JSON.stringify(options.domain)} must be a lowercase public DNS domain.`);
    }
    if (options.origin.kind !== 'vpc-origin' || !options.origin.albArn.startsWith('arn:aws:elasticloadbalancing:')) {
      throw new Error('Cdn.awsCloudFront({ origin }) requires a private VPC Origin with a valid ALB ARN.');
    }
    if (options.viewerAccess.mode === 'ip-allowlist' && options.viewerAccess.cidrs.length === 0) {
      throw new Error('Cdn.awsCloudFront({ viewerAccess }) ip-allowlist mode requires at least one CIDR.');
    }
    if (options.viewerAccess.mode === 'access-token' && !options.viewerAccess.tokenSecretName.trim()) {
      throw new Error('Cdn.awsCloudFront({ viewerAccess }) access-token mode requires a non-empty tokenSecretName.');
    }
    const provider: ApplicationAwsCloudFrontCdnProvider = {
      kind: 'aws-cloudfront',
      ...options,
    };
    return maintainedBuiltInImplementation(Cdn, 'Cdn.awsCloudFront', provider, {
      runtimeAdapter: '@archimancy/runtime-aws/cdn',
      deploymentContributor: '@archimancy/deployment-alchemy/providers/cloudfront-cdn',
      readiness: 'archimancy.cdn.aws-cloudfront.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.cdn.aws-cloudfront.migration/v1alpha1',
    });
  },
});

export const CredentialStore: ApplicationQualifiableProviderToken<ApplicationCredentialStoreProvider> = applicationQualifiableProviderToken({
  name: 'CredentialStore',
  description: 'Default app-scoped credential storage provider.',
  contract: builtInProviderContract('CredentialStore', ['credentialReferences']),
});

export const WorkflowEngine: ApplicationWorkflowEngineProviderToken = applicationQualifiableProviderToken({
  name: 'WorkflowEngine',
  description: 'Provider-neutral durable task and workflow execution engine.',
  contract: {
    apiVersion: 'archimancy.provider/v1alpha1',
    interface: 'WorkflowEngine',
    version: 'v1alpha1',
    requirements: ['durableTaskExecution', 'durableWaits', 'cancellation', 'externalEvents', 'workerDrain'],
    guarantees: ['atLeastOnceTasks', 'durableWorkflowHistory', 'correlationPropagation', 'postgresOperationalAuthority'],
  },
  accepts: isApplicationWorkflowEngineProvider,
  hatchet(options = {}) {
    const physicalDescriptor = Object.getOwnPropertyDescriptor(options, 'physical');
    if (physicalDescriptor && (!Object.hasOwn(physicalDescriptor, 'value') || !physicalDescriptor.enumerable)) {
      throw new Error('LOCAL_HATCHET_PHYSICAL_PORTS_INVALID');
    }
    const physical = physicalDescriptor ? snapshotApplicationLocalHatchetPorts(physicalDescriptor.value) : undefined;
    if (physical && options.provision === false) throw new Error('LOCAL_HATCHET_PHYSICAL_PORTS_EXTERNAL');
    try {
      const workerTokenSecret = Reflect.get(options, 'workerTokenSecret');
      if (workerTokenSecret !== undefined) {
        assertApplicationWorkflowEngineTokenSecretReference(workerTokenSecret);
      }
    } catch {
      throw new Error('WorkflowEngine.workerTokenSecret must reference a named Kubernetes Secret.');
    }
    const provider: ApplicationHatchetWorkflowEngineProvider = {
      kind: 'hatchet',
      ...options,
      ...(physical ? { physical } : {}),
      admission: applicationWorkflowAdmissionPolicy(options.admission),
    };
    return maintainedBuiltInImplementation(WorkflowEngine, 'WorkflowEngine.hatchet', provider, {
      runtimeAdapter: '@archimancy/runtime-hatchet',
      deploymentFamily: 'kubernetes',
      ...(provider.provision === false
        ? {}
        : { deploymentContributor: '@archimancy/deployment-compiler/providers/hatchet' }),
      readiness: provider.provision === false
        ? 'archimancy.workflow.hatchet.external-readiness/v1alpha1'
        : 'archimancy.workflow.hatchet.readiness/v1alpha1',
      lifecycle: provider.provision === false ? 'external' : 'application',
      migration: 'archimancy.workflow.hatchet.migration/v1alpha1',
    });
  },
  rivet(options = {}) {
    const { actorRuntime, ...settings } = options;
    const pool = settings.pool ?? 'workflows';
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/u.test(pool)) {
      throw new Error('WorkflowEngine.rivet({ pool }) must be a lowercase DNS-style label.');
    }
    if (settings.namespace !== undefined && !/^[a-z0-9][a-z0-9-]{0,62}$/u.test(settings.namespace)) {
      throw new Error('WorkflowEngine.rivet({ namespace }) must be a lowercase DNS-style label.');
    }
    if (
      settings.completedRunRetentionMs !== undefined
      && settings.completedRunRetentionMs !== false
      && (typeof settings.completedRunRetentionMs !== 'number'
        || !Number.isSafeInteger(settings.completedRunRetentionMs)
        || settings.completedRunRetentionMs < 1)
    ) {
      throw new Error('WorkflowEngine.rivet({ completedRunRetentionMs }) must be a positive safe integer or false.');
    }
    if (
      settings.destroyExpiredIdempotencyActors !== undefined
      && typeof settings.destroyExpiredIdempotencyActors !== 'boolean'
    ) {
      throw new Error('WorkflowEngine.rivet({ destroyExpiredIdempotencyActors }) must be a boolean.');
    }
    if (actorRuntime && applicationCapabilityImplementationMetadata(actorRuntime)) {
      const selectedKind = Reflect.get(actorRuntime, 'kind');
      const selectedPool = Reflect.get(actorRuntime, 'pool');
      if (selectedKind !== 'rivet-actors') {
        throw new Error('WorkflowEngine.rivet({ actorRuntime }) requires an ActorRuntime.rivet(...) implementation.');
      }
      if (selectedPool === pool) {
        throw new Error(`WorkflowEngine.rivet({ pool }) must differ from the actor runtime's pool ${JSON.stringify(pool)}.`);
      }
    }
    const provider: ApplicationRivetWorkflowEngineProvider = {
      kind: 'rivet-workflows',
      pool,
      ...(settings.namespace !== undefined ? { namespace: settings.namespace } : {}),
      admission: applicationWorkflowAdmissionPolicy(settings.admission),
      ...(settings.completedRunRetentionMs !== undefined ? { completedRunRetentionMs: settings.completedRunRetentionMs } : {}),
      ...(settings.destroyExpiredIdempotencyActors !== undefined
        ? { destroyExpiredIdempotencyActors: settings.destroyExpiredIdempotencyActors }
        : {}),
      ...(settings.worker ? { worker: settings.worker } : {}),
    };
    const actorRuntimeToken: ApplicationProviderToken<object> = ActorRuntime;
    const actorRuntimeInput: object | undefined = actorRuntime;
    return maintainedBuiltInImplementation(WorkflowEngine, 'WorkflowEngine.rivet', provider, {
      runtimeAdapter: '@archimancy/runtime-rivet/workflow-runtime',
      readiness: 'archimancy.workflow.rivet.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.workflow.rivet.migration/v1alpha1',
      // The default Local workflow engine, held to the same conformance suite as
      // Hatchet; it shares the preview contract of @archimancy/runtime-rivet.
      maturity: 'preview',
      dependencies: [{
        slot: 'actor-runtime',
        requirement: actorRuntimeToken,
        operations: ['actor.host'],
        input: maintainedDependencyInput(actorRuntimeInput, actorRuntimeToken),
      }],
    });
  },
});

export const WorkflowGateway: ApplicationWorkflowGatewayProviderToken = applicationQualifiableProviderToken({
  name: 'WorkflowGateway',
  description: 'Private workflow caller authentication and retained admission coordination.',
  contract: builtInProviderContract('WorkflowGateway', [
    'callerScopedAuthentication',
    'retainedAdmission',
    'idempotentStart',
    'uncertainStartReconciliation',
    'sealedRunReferences',
    'cancellationObservation',
  ]),
  accepts: isApplicationWorkflowGatewayProvider,
  local() {
    return maintainedBuiltInImplementation(WorkflowGateway, 'WorkflowGateway.local', {
      kind: 'local-workflow-gateway' as const,
    }, {
      runtimeAdapter: '@archimancy/server/local-resource',
      readiness: 'archimancy.workflow-gateway.local.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.workflow-gateway.local.migration/v1alpha1',
      maturity: 'experimental',
    });
  },
  kubernetes() {
    return maintainedBuiltInImplementation(WorkflowGateway, 'WorkflowGateway.kubernetes', {
      kind: 'kubernetes-workflow-gateway' as const,
    }, {
      runtimeAdapter: '@archimancy/runtime-kubernetes/workflow-gateway-admission',
      deploymentFamily: 'kubernetes',
      readiness: 'archimancy.workflow-gateway.kubernetes.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.workflow-gateway.kubernetes.migration/v1alpha1',
      maturity: 'experimental',
    });
  },
});

export const FiniteExecutionHost: ApplicationFiniteExecutionHostProviderToken = applicationQualifiableProviderToken({
  name: 'FiniteExecutionHost',
  description: 'Provider-private finite workload host selected by a JobRuntime implementation.',
  contract: builtInProviderContract('FiniteExecutionHost', ['finiteExecution', 'boundedCancellation']),
  kubernetes(options) {
    return maintainedBuiltInImplementation(FiniteExecutionHost, 'FiniteExecutionHost.kubernetes', {
      kind: 'kubernetes-finite-execution-host',
      ...options,
    }, {
      runtimeAdapter: '@archimancy/runtime-kubernetes/finite-execution-host',
      deploymentContributor: '@archimancy/deployment-compiler/providers/finite-execution-host-kubernetes',
      readiness: 'archimancy.finite-execution-host.kubernetes.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.finite-execution-host.kubernetes.migration/v1alpha1',
      maturity: 'experimental',
      dependencies: [{
        slot: 'registry',
        requirement: ContainerRegistry as ApplicationProviderToken<object>,
        requiredGuarantees: ['immutableDigest', 'executionTimeCredentials'],
        operations: ['artifact.read'],
        input: maintainedDependencyInput(
          options.registry as object,
          ContainerRegistry as ApplicationProviderToken<object>,
        ),
      }],
    });
  },
  aws(options) {
    return maintainedBuiltInImplementation(FiniteExecutionHost, 'FiniteExecutionHost.aws', {
      kind: 'aws-finite-execution-host',
      mode: 'automatic',
      ...options,
    }, {
      runtimeAdapter: '@archimancy/runtime-aws/finite-execution-host',
      deploymentContributor: '@archimancy/deployment-alchemy/providers/finite-execution-host-aws',
      readiness: 'archimancy.finite-execution-host.aws.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.finite-execution-host.aws.migration/v1alpha1',
      maturity: 'experimental',
      dependencies: [{
        slot: 'registry',
        requirement: ContainerRegistry as ApplicationProviderToken<object>,
        requiredGuarantees: ['immutableDigest', 'executionTimeCredentials'],
        operations: ['artifact.read'],
        input: maintainedDependencyInput(
          options.registry as object,
          ContainerRegistry as ApplicationProviderToken<object>,
        ),
      }],
    });
  },
});

export const JobResultStore: ApplicationJobResultStoreProviderToken = applicationQualifiableProviderToken({
  name: 'JobResultStore',
  description: 'Provider-private durable Job result and progress authority.',
  contract: builtInProviderContract('JobResultStore', ['terminalCompareAndSet', 'progressRetention']),
  postgres(options) {
    return maintainedBuiltInImplementation(JobResultStore, 'JobResultStore.postgres', {
      kind: 'postgres-job-result-store',
      ...options,
    }, {
      runtimeAdapter: '@archimancy/runtime-postgres/job-result-store',
      readiness: 'archimancy.job-result-store.postgres.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.job-result-store.postgres.migration/v1alpha1',
      maturity: 'experimental',
      dependencies: [{
        slot: 'database',
        requirement: TransactionalDatabase as ApplicationProviderToken<object>,
        requiredGuarantees: ['transactions', 'strongReads'],
        operations: ['database.read', 'database.write'],
        input: maintainedDependencyInput(
          options.database as object,
          TransactionalDatabase as ApplicationProviderToken<object>,
        ),
      }],
    });
  },
});

export const JobRuntime: ApplicationJobRuntimeProviderToken = applicationQualifiableProviderToken({
  name: 'JobRuntime',
  description: 'Provider-neutral finite managed execution with durable run, result, progress, cancellation, and retry semantics.',
  contract: {
    apiVersion: 'archimancy.provider/v1alpha1',
    interface: 'JobRuntime',
    version: 'v1alpha1',
    requirements: ['finiteExecution', 'durableAdmission', 'resultProgressAuthority', 'cancellation'],
    guarantees: ['scopedIdempotency', 'wholeAttemptRetry', 'firstTerminalTransition', 'callerTimeoutRejoin'],
  },
  accepts: isApplicationJobRuntimeProvider,
  local(options = {}) {
    const provider: ApplicationLocalJobRuntimeProvider = { kind: 'local-job-runtime', ...options };
    assertApplicationJobRuntimeProvider(provider);
    return maintainedBuiltInImplementation(JobRuntime, 'JobRuntime.local', provider, {
      runtimeAdapter: '@archimancy/archimancy/job-runtime-local',
      readiness: 'archimancy.job-runtime.local.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.job-runtime.local.migration/v1alpha1',
      maturity: 'experimental',
    });
  },
  kubernetes(options) {
    const provider: ApplicationKubernetesJobRuntimeProvider = { kind: 'kubernetes-job-runtime', ...options };
    assertApplicationJobRuntimeProvider(provider);
    return maintainedBuiltInImplementation(JobRuntime, 'JobRuntime.kubernetes', provider, {
      runtimeAdapter: '@archimancy/runtime-kubernetes/job-runtime',
      deploymentContributor: '@archimancy/deployment-compiler/providers/job-runtime-kubernetes',
      readiness: 'archimancy.job-runtime.kubernetes.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.job-runtime.kubernetes.migration/v1alpha1',
      maturity: 'experimental',
      dependencies: applicationJobRuntimeDependencies(provider),
    });
  },
  aws(options) {
    const provider: ApplicationAwsJobRuntimeProvider = { kind: 'aws-job-runtime', ...options };
    assertApplicationJobRuntimeProvider(provider);
    return maintainedBuiltInImplementation(JobRuntime, 'JobRuntime.aws', provider, {
      runtimeAdapter: '@archimancy/runtime-aws/job-runtime',
      deploymentContributor: '@archimancy/deployment-compiler/providers/job-runtime-aws',
      readiness: 'archimancy.job-runtime.aws.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.job-runtime.aws.migration/v1alpha1',
      maturity: 'experimental',
      dependencies: applicationJobRuntimeDependencies(provider),
    });
  },
});

export const ManagedModelStore: ApplicationManagedModelStoreProviderToken = applicationQualifiableProviderToken({
  name: 'ManagedModelStore',
  description: 'Provider-neutral desired-state, lifecycle, status, condition, and deletion authority for one managed model.',
  contract: {
    apiVersion: 'archimancy.provider/v1alpha1',
    interface: 'ManagedModelStore',
    version: 'v1alpha1',
    requirements: ['stableIdentity', 'generation', 'lifecycleState', 'boundedResync'],
    guarantees: ['separateDesiredAndStatusAuthority', 'compareAndSet', 'durableDeletionIntent'],
  },
  accepts: isApplicationManagedModelStoreProvider,
  postgres(options) {
    const provider: ApplicationPostgresManagedModelStoreProvider = {
      kind: 'postgres-managed-model-store',
      ...options,
    };
    return maintainedBuiltInImplementation(ManagedModelStore, 'ManagedModelStore.postgres', provider, {
      runtimeAdapter: '@archimancy/runtime-postgres/managed-model-store',
      readiness: 'archimancy.managed-model-store.postgres.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.managed-model-store.postgres.migration/v1alpha1',
      maturity: 'experimental',
      dependencies: [{
        slot: 'database',
        requirement: TransactionalDatabase as ApplicationProviderToken<object>,
        requiredGuarantees: ['transactions', 'strongReads'],
        operations: ['database.read', 'database.write'],
        input: maintainedDependencyInput(
          options.database as object,
          TransactionalDatabase as ApplicationProviderToken<object>,
        ),
      }],
    });
  },
  kubernetes(options) {
    const provider: ApplicationKubernetesManagedModelStoreProvider = {
      kind: 'kubernetes-managed-model-store',
      ...options,
    };
    return maintainedBuiltInImplementation(ManagedModelStore, 'ManagedModelStore.kubernetes', provider, {
      runtimeAdapter: '@archimancy/runtime-kubernetes/managed-model-store',
      readiness: 'archimancy.managed-model-store.kubernetes.readiness/v1alpha1',
      lifecycle: 'external',
      migration: 'archimancy.managed-model-store.kubernetes.migration/v1alpha1',
      maturity: 'experimental',
    });
  },
});

export const OperatorRuntime: ApplicationOperatorRuntimeProviderToken = applicationQualifiableProviderToken({
  name: 'OperatorRuntime',
  description: 'Provider-neutral continuous reconciliation, run by one lease holder at a time, with resync, wakeup, status, and finalization semantics.',
  contract: {
    apiVersion: 'archimancy.provider/v1alpha1',
    interface: 'OperatorRuntime',
    version: 'v1alpha1',
    requirements: ['fencedLease', 'boundedResync', 'durableWakeup', 'restartSafeFinalization'],
    guarantees: ['singleCommitter', 'staleWorkerRejection', 'notificationIndependentRecovery'],
  },
  accepts: isApplicationOperatorRuntimeProvider,
  distributed(options) {
    const provider: ApplicationDistributedOperatorRuntimeProvider = {
      kind: 'distributed-operator-runtime',
      ...options,
    };
    return maintainedBuiltInImplementation(OperatorRuntime, 'OperatorRuntime.distributed', provider, {
      runtimeAdapter: '@archimancy/runtime-postgres/operator-runtime',
      readiness: 'archimancy.operator-runtime.distributed.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.operator-runtime.distributed.migration/v1alpha1',
      maturity: 'experimental',
      dependencies: [
        {
          slot: 'database',
          requirement: TransactionalDatabase as ApplicationProviderToken<object>,
          requiredGuarantees: ['transactions', 'strongReads'],
          operations: ['database.read', 'database.write'],
          input: maintainedDependencyInput(
            options.database as object,
            TransactionalDatabase as ApplicationProviderToken<object>,
          ),
        },
        {
          slot: 'scheduler',
          requirement: Scheduler as ApplicationProviderToken<object>,
          requiredGuarantees: ['stableDefinitionIdentity', 'stableOccurrenceIdentity'],
          operations: ['schedule.manage'],
          input: maintainedDependencyInput(
            options.scheduler as object,
            Scheduler as ApplicationProviderToken<object>,
          ),
        },
        ...(options.queue ? [{
          slot: 'queue',
          requirement: Queue as ApplicationProviderToken<object>,
          requiredGuarantees: ['boundedDelivery'],
          operations: ['queue.publish', 'queue.consume'],
          input: maintainedDependencyInput(
            options.queue as object,
            Queue as ApplicationProviderToken<object>,
          ),
        }] : []),
      ],
    });
  },
  kubernetes(options) {
    const provider: ApplicationKubernetesOperatorRuntimeProvider = {
      kind: 'kubernetes-operator-runtime',
      ...options,
    };
    return maintainedBuiltInImplementation(OperatorRuntime, 'OperatorRuntime.kubernetes', provider, {
      runtimeAdapter: '@archimancy/runtime-kubernetes/operator-runtime',
      deploymentContributor: '@archimancy/deployment-compiler/providers/operator-runtime-kubernetes',
      readiness: 'archimancy.operator-runtime.kubernetes.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.operator-runtime.kubernetes.migration/v1alpha1',
      maturity: 'experimental',
    });
  },
});

export const Scheduler: ApplicationSchedulerProviderToken = applicationQualifiableProviderToken({
  name: 'Scheduler',
  description: 'Provider-neutral fixed, dynamic, and one-time function-native scheduling.',
  contract: {
    apiVersion: 'archimancy.provider/v1alpha1',
    interface: 'Scheduler',
    version: 'v1alpha1',
    requirements: ['idempotentOccurrenceAdmission', 'revisionedDesiredState', 'boundedMisfires'],
    guarantees: ['stableDefinitionIdentity', 'stableOccurrenceIdentity', 'overlapPolicy', 'causalPropagation'],
  },
  accepts: isApplicationSchedulerProvider,
  schedule(
    this: ApplicationSchedulerProviderToken | ApplicationQualifiedProviderToken<ApplicationSchedulerProvider>,
    options: unknown,
    handler: unknown,
  ) {
    return createApplicationSchedule(this, options as never, handler as never) as never;
  },
  local(options = {}) {
    return maintainedBuiltInImplementation(Scheduler, 'Scheduler.local', {
      kind: 'local-scheduler',
      clock: 'system',
      persistence: 'application-database',
      ...options,
    }, {
      runtimeAdapter: '@archimancy/archimancy/schedule-runtime-local',
      readiness: 'archimancy.scheduler.local.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.scheduler.local.migration/v1alpha1',
      maturity: 'stable',
    });
  },
  cronJob(options = {}) {
    return maintainedBuiltInImplementation(Scheduler, 'Scheduler.cronJob', {
      kind: 'kubernetes-cronjob-scheduler',
      maximumDefinitions: 100,
      ...options,
    }, {
      runtimeAdapter: '@archimancy/runtime-kubernetes/scheduler',
      deploymentContributor: '@archimancy/deployment-compiler/providers/scheduler',
      readiness: 'archimancy.scheduler.cron-job.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.scheduler.cron-job.migration/v1alpha1',
    });
  },
  hatchet(options = {}) {
    return maintainedBuiltInImplementation(Scheduler, 'Scheduler.hatchet', {
      kind: 'hatchet-scheduler',
      ...options,
    }, {
      runtimeAdapter: '@archimancy/runtime-hatchet/scheduler',
      readiness: 'archimancy.scheduler.hatchet.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.scheduler.hatchet.migration/v1alpha1',
      dependencies: [{
        slot: 'workflow-engine',
        requirement: WorkflowEngine as ApplicationProviderToken<object>,
        operations: ['workflow.schedule'],
        input: maintainedDependencyInput(
          options.workflowEngine,
          WorkflowEngine as ApplicationProviderToken<object>,
        ),
      }],
    });
  },
  rivet(options = {}) {
    const { actorRuntime, ...settings } = options;
    const pool = settings.pool ?? 'schedules';
    if (!/^[a-z0-9][a-z0-9-]{0,62}$/u.test(pool)) {
      throw new Error('Scheduler.rivet({ pool }) must be a lowercase DNS-style label.');
    }
    if (settings.namespace !== undefined && !/^[a-z0-9][a-z0-9-]{0,62}$/u.test(settings.namespace)) {
      throw new Error('Scheduler.rivet({ namespace }) must be a lowercase DNS-style label.');
    }
    if (actorRuntime && applicationCapabilityImplementationMetadata(actorRuntime)) {
      const selectedKind = Reflect.get(actorRuntime, 'kind');
      const selectedPool = Reflect.get(actorRuntime, 'pool');
      if (selectedKind !== 'rivet-actors') {
        throw new Error('Scheduler.rivet({ actorRuntime }) requires an ActorRuntime.rivet(...) implementation.');
      }
      if (selectedPool === pool) {
        throw new Error(`Scheduler.rivet({ pool }) must differ from the actor runtime's pool ${JSON.stringify(pool)}.`);
      }
    }
    const provider: ApplicationRivetSchedulerProvider = {
      kind: 'rivet-scheduler',
      pool,
      ...(settings.namespace !== undefined ? { namespace: settings.namespace } : {}),
    };
    const actorRuntimeToken: ApplicationProviderToken<object> = ActorRuntime;
    const actorRuntimeInput: object | undefined = actorRuntime;
    return maintainedBuiltInImplementation(Scheduler, 'Scheduler.rivet', provider, {
      runtimeAdapter: '@archimancy/runtime-rivet/scheduler',
      readiness: 'archimancy.scheduler.rivet.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.scheduler.rivet.migration/v1alpha1',
      maturity: 'experimental',
      dependencies: [{
        slot: 'actor-runtime',
        requirement: actorRuntimeToken,
        operations: ['actor.host'],
        input: maintainedDependencyInput(actorRuntimeInput, actorRuntimeToken),
      }],
    });
  },
  eventBridge(options = {}) {
    if (options.account) assertApplicationAwsAccount(options.account, 'Scheduler.eventBridge');
    return maintainedBuiltInImplementation(Scheduler, 'Scheduler.eventBridge', {
      kind: 'eventbridge-scheduler',
      ...options,
    }, {
      runtimeAdapter: '@archimancy/runtime-aws/scheduler',
      deploymentContributor: '@archimancy/deployment-alchemy/providers/eventbridge-scheduler',
      readiness: 'archimancy.scheduler.event-bridge.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.scheduler.event-bridge.migration/v1alpha1',
    });
  },
  postgres(options) {
    return maintainedBuiltInImplementation(Scheduler, 'Scheduler.postgres', {
      kind: 'postgres-scheduler',
      ...options,
    }, {
      runtimeAdapter: '@archimancy/runtime-postgres/scheduler',
      readiness: 'archimancy.scheduler.postgres.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.scheduler.postgres.migration/v1alpha1',
      maturity: 'experimental',
      dependencies: [{
        slot: 'database',
        requirement: TransactionalDatabase as ApplicationProviderToken<object>,
        requiredGuarantees: ['transactions', 'strongReads'],
        operations: ['database.read', 'database.write'],
        input: maintainedDependencyInput(
          options.database as object,
          TransactionalDatabase as ApplicationProviderToken<object>,
        ),
      }],
    });
  },
});

export const CelldOperator: ApplicationCelldOperatorProviderToken = applicationQualifiableProviderToken({
  name: 'CelldOperator',
  description: 'One explicitly injected, externally owned Celld operator installation.',
  contract: builtInProviderContract('CelldOperator', ['exactCrdIdentity', 'controllerReadiness', 'immutableArtifact']),
  accepts: isApplicationExternalCelldOperator,
  external(connection) {
    const value: ApplicationExternalCelldOperator = { kind: 'external-celld-operator', ...connection };
    if (!isApplicationExternalCelldOperator(value)) {
      throw new TypeError('CelldOperator.external(...) requires a cluster and exact CRD, Deployment, and immutable image identities.');
    }
    return maintainedBuiltInImplementation(CelldOperator, 'CelldOperator.external', value, {
      runtimeAdapter: '@archimancy/deployment-provider-kubernetes/external-controller',
      deploymentFamily: 'kubernetes',
      readiness: 'archimancy.celld-operator.external.readiness/v1alpha1',
      lifecycle: 'external',
      migration: 'archimancy.celld-operator.external.migration/v1alpha1',
      maturity: 'external',
      dependencies: [{
        slot: 'cluster',
        requirement: applicationKubernetesClusterProviderToken as ApplicationProviderToken<object>,
        operations: ['connection.use'],
        input: maintainedDependencyInput(connection.cluster as object, applicationKubernetesClusterProviderToken as ApplicationProviderToken<object>),
      }],
    });
  },
});

export const ActorRuntime: ApplicationActorRuntimeProviderToken = applicationQualifiableProviderToken({
  name: 'ActorRuntime',
  description: 'Provider-neutral durable identity-addressed actor execution.',
  contract: {
    apiVersion: 'archimancy.provider/v1alpha1',
    interface: 'ActorRuntime',
    version: 'v1alpha1',
    requirements: ['serializedTurns', 'idempotentAdmission', 'durableState', 'inertReferences'],
    guarantees: ['perIdentityOrdering', 'priorResultRecovery', 'causalPropagation'],
  },
  accepts: isApplicationActorRuntimeProvider,
  local(options = {}) {
    return maintainedBuiltInImplementation(ActorRuntime, 'ActorRuntime.local', {
      kind: 'deterministic-local-actors',
      persistence: 'application-database',
      ...options,
    }, {
      runtimeAdapter: '@archimancy/archimancy/actor-runtime-local',
      readiness: 'archimancy.actor.local.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.actor.local.migration/v1alpha1',
      maturity: 'stable',
    });
  },
  celld(options) {
    if (options.cluster && !applicationKubernetesClusterProviderToken.accepts?.(options.cluster)) {
      throw new TypeError('ActorRuntime.celld({ cluster }) requires KubernetesCluster.current() or KubernetesCluster.external(...).');
    }
    if (options.registry) {
      assertApplicationImplementationInput(options.registry, ContainerRegistry, 'ActorRuntime.celld registry');
    }
    if (options.operator) {
      assertApplicationImplementationInput(options.operator, CelldOperator, 'ActorRuntime.celld operator');
    }
    if (!options.stateStore && !options.cluster) {
      throw new TypeError('ActorRuntime.celld(...) requires a typed cluster or stateStore binding.');
    }
    return maintainedBuiltInImplementation(ActorRuntime, 'ActorRuntime.celld', {
      kind: 'celld-actors',
      ...options,
    }, {
      runtimeAdapter: '@archimancy/celld-operator/runtime',
      deploymentContributor: '@archimancy/celld-operator/typekro',
      readiness: 'archimancy.actor.celld.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.actor.celld.migration/v1alpha1',
      dependencies: [...(options.cluster ? [{
        slot: 'cluster',
        requirement: applicationKubernetesClusterProviderToken as ApplicationProviderToken<object>,
        operations: ['connection.use'],
        input: maintainedDependencyInput(options.cluster as object, applicationKubernetesClusterProviderToken as ApplicationProviderToken<object>),
      }] : []), {
        slot: 'state-store',
        requirement: ObjectStorage as ApplicationProviderToken<object>,
        requiredGuarantees: ['objectReadWrite'],
        operations: ['object.read', 'object.write'],
        input: maintainedDependencyInput(
          options.stateStore as object,
          ObjectStorage as ApplicationProviderToken<object>,
        ),
      }, ...(options.operator ? [{
        slot: 'operator',
        requirement: CelldOperator as ApplicationProviderToken<object>,
        operations: ['connection.use'],
        input: maintainedDependencyInput(options.operator as object, CelldOperator as ApplicationProviderToken<object>),
      }] : []), ...(options.registry ? [{
        slot: 'registry',
        requirement: ContainerRegistry as ApplicationProviderToken<object>,
        requiredGuarantees: ['immutableDigest', 'executionTimeCredentials'],
        operations: ['artifact.read'],
        input: maintainedDependencyInput(options.registry as object, ContainerRegistry as ApplicationProviderToken<object>),
      }] : [])],
    });
  },
  rivet(options = {}) {
    const provider: ApplicationRivetActorRuntimeProvider = {
      kind: 'rivet-actors',
      ...options,
      namespace: options.namespace ?? 'default',
      pool: options.pool ?? 'default',
    };
    assertApplicationRivetActorRuntimeConnection(provider);
    return provider.endpoint === undefined
      ? maintainedBuiltInImplementation(ActorRuntime, 'ActorRuntime.rivet', provider, {
        runtimeAdapter: '@archimancy/runtime-rivet/actor-runtime',
        deploymentContributor: '@archimancy/deployment-compiler/providers/rivet-engine',
        readiness: 'archimancy.actor.rivet.readiness/v1alpha1',
        lifecycle: 'application',
        migration: 'archimancy.actor.rivet.migration/v1alpha1',
      })
      : maintainedBuiltInImplementation(ActorRuntime, 'ActorRuntime.rivet', provider, {
        runtimeAdapter: '@archimancy/runtime-rivet/actor-runtime',
        readiness: 'archimancy.actor.rivet.external-readiness/v1alpha1',
        lifecycle: 'external',
        migration: 'archimancy.actor.rivet.external-migration/v1alpha1',
      });
  },
});

export function telemetryPolicy(options: ApplicationTelemetryPolicyOptions = {}): ApplicationTelemetryPolicy {
  const probability = (value: number | undefined, fallback: number, label: string): number => {
    const result = value ?? fallback;
    if (!Number.isFinite(result) || result < 0 || result > 1) throw new Error(`${label} must be between 0 and 1.`);
    return result;
  };
  const durationSeconds = (value: string, label: string): number => {
    const match = /^(\d+)(ms|s|m|h|d)$/u.exec(value.trim());
    if (!match) throw new Error(`${label} must use a bounded duration such as 500ms, 30s, 5m, 2h, or 1d.`);
    const amount = Number(match[1]);
    const multiplier = match[2] === 'ms' ? 0.001 : match[2] === 's' ? 1 : match[2] === 'm' ? 60 : match[2] === 'h' ? 3_600 : 86_400;
    const result = amount * multiplier;
    if (!Number.isFinite(result) || result <= 0) throw new Error(`${label} must be positive.`);
    return result;
  };
  const allowedKeys = [...new Set(options.baggage?.allowedKeys ?? [])].sort();
  for (const key of allowedKeys) {
    if (!/^[a-z][a-z0-9_.-]{0,62}$/u.test(key)) throw new Error(`Telemetry baggage key ${JSON.stringify(key)} is not a bounded stable identifier.`);
  }
  const maximumBytes = options.baggage?.maximumBytes ?? 2_048;
  if (!Number.isSafeInteger(maximumBytes) || maximumBytes < 0 || maximumBytes > 8_192) {
    throw new Error('Telemetry baggage maximumBytes must be an integer between 0 and 8192.');
  }
  return Object.freeze({
    apiVersion: 'archimancy.telemetryPolicy/v1alpha1' as const,
    logs: {
      level: options.logs?.level ?? 'info',
      overrides: Object.freeze({ ...(options.logs?.overrides ?? {}) }),
      debugSample: probability(options.logs?.sample?.debug, 0.1, 'Telemetry debug sampling'),
    },
    metrics: {
      intervalSeconds: durationSeconds(options.metrics?.interval ?? '30s', 'Telemetry metrics interval'),
      cardinalityBudget: options.metrics?.cardinalityBudget ?? 'bounded',
    },
    traces: {
      headSample: probability(options.traces?.headSample, 0.1, 'Telemetry trace head sampling'),
      alwaysSampleErrors: options.traces?.alwaysSampleErrors ?? true,
      ...(options.traces?.tailSample ? {
        tailSample: { latencyGreaterThanSeconds: durationSeconds(options.traces.tailSample.latency.replace(/^>/u, ''), 'Telemetry tail-sampling latency') },
      } : {}),
    },
    baggage: { allowedKeys, maximumBytes },
    redaction: {
      deniedFields: [...new Set(options.redaction?.deniedFields ?? ['authorization', 'cookie', 'password', 'secret', 'token'])].sort(),
    },
  });
}

const defaultTelemetryPolicy = telemetryPolicy();
const defaultTelemetryRetention = Object.freeze({ logs: '7d', traces: '7d', metrics: '30d' });

function observabilityRetention(value?: Partial<ApplicationObservabilityProviderBase['retention']>): ApplicationObservabilityProviderBase['retention'] {
  const retention = { ...defaultTelemetryRetention, ...value };
  for (const [signal, duration] of Object.entries(retention)) {
    if (!/^\d+[smhd]$/u.test(duration) || Number.parseInt(duration, 10) < 1) throw new Error(`Observability ${signal} retention must be a positive duration.`);
  }
  return Object.freeze(retention);
}

export const Observability: ApplicationObservabilityProviderToken = applicationQualifiableProviderToken({
  name: 'Observability',
  description: 'Provider-neutral OpenTelemetry traces, structured logs, metrics, and managed collector topology.',
  contract: {
    apiVersion: 'archimancy.provider/v1alpha1',
    interface: 'Observability',
    version: 'v1alpha1',
    requirements: ['w3cTraceContext', 'structuredLogs', 'boundedMetrics', 'redaction', 'failureIsolation'],
    guarantees: ['canonicalIdentityCorrelation', 'boundedBaggage', 'providerReportedDegradation'],
  },
  accepts: isApplicationObservabilityProvider,
  disabled() {
    return observabilityImplementation('disabled', 'Observability.disabled', { kind: 'disabled', policy: defaultTelemetryPolicy, retention: observabilityRetention(undefined) }, { lifecycle: 'application', maturity: 'stable' });
  },
  local(options = {}) {
    return observabilityImplementation('local', 'Observability.local', { kind: 'local-otel', policy: options.policy ?? defaultTelemetryPolicy, retention: observabilityRetention(options.retention), ...(options.endpoint ? { endpoint: options.endpoint } : {}) }, { lifecycle: 'application', maturity: 'beta' });
  },
  clickStack(options) {
    return observabilityImplementation('clickstack', 'Observability.clickStack', { kind: 'clickstack', ...options, policy: options.policy ?? defaultTelemetryPolicy, retention: observabilityRetention(options.retention) }, {
      lifecycle: 'application',
      maturity: 'beta',
      deploymentContributor: '@archimancy/deployment-typekro/providers/clickstack',
    });
  },
  cloudWatch(options) {
    return observabilityImplementation('cloudwatch', 'Observability.cloudWatch', { kind: 'cloudwatch', ...options, policy: options.policy ?? defaultTelemetryPolicy, retention: observabilityRetention(options.retention) }, { lifecycle: 'external', maturity: 'external' });
  },
  otlp(options) {
    assertApplicationOtlpObservabilityProvider(options);
    return observabilityImplementation('otlp', 'Observability.otlp', {
      kind: 'otlp',
      ...options,
      protocol: options.protocol ?? 'http/protobuf',
      signals: Object.freeze([...(options.signals ?? ['traces', 'metrics', 'logs'])]),
      tls: options.tls ?? { trust: 'system' },
      policy: options.policy ?? defaultTelemetryPolicy,
      retention: observabilityRetention(options.retention),
    }, { lifecycle: 'external', maturity: 'external' });
  },
});

function observabilityImplementation<TProvider extends ApplicationObservabilityProvider>(
  mode: string,
  constructorExport: string,
  provider: TProvider,
  options: {
    readonly lifecycle: 'application' | 'external';
    readonly maturity: 'stable' | 'beta' | 'external';
    readonly deploymentContributor?: string;
  },
): ApplicationCapabilityImplementation<TProvider> {
  return maintainedBuiltInImplementation(Observability, constructorExport, provider, {
    runtimeAdapter: '@archimancy/runtime-otel',
    ...(options.deploymentContributor ? { deploymentContributor: options.deploymentContributor } : {}),
    readiness: `archimancy.observability.${mode}.readiness/v1alpha1`,
    lifecycle: options.lifecycle,
    migration: `archimancy.observability.${mode}.migration/v1alpha1`,
    maturity: options.maturity,
  });
}

export const LakehouseDataset: ApplicationLakehouseDatasetProviderToken = applicationQualifiableProviderToken({
  name: 'LakehouseDataset',
  description: 'Provider-neutral immutable snapshot dataset publication.',
  contract: {
    apiVersion: 'archimancy.provider/v1alpha1',
    interface: 'LakehouseDataset',
    version: 'v1alpha1',
    requirements: ['immutableObjects', 'atomicManifestPublication', 'schemaRevision', 'frontierIdempotency'],
    guarantees: ['publishedSnapshotConsistency', 'manifestIntegrity', 'explicitEvolution'],
  },
  accepts: isApplicationLakehouseDatasetProvider,
  query<TInput extends object, TOutput extends object>(this: ApplicationQualifiedLakehouseDatasetProviderToken, contract: ApplicationLakehouseDatasetQueryContract<TInput, TOutput>, handler: (input: TInput) => TOutput | Promise<TOutput>) {
    return createApplicationLakehouseDatasetQuery(this, contract, handler);
  },
  append<TRow extends object>(this: ApplicationQualifiedLakehouseDatasetProviderToken, request: ApplicationLakehouseDatasetAppendInput<TRow>) {
    return appendApplicationLakehouseRows(this, request);
  },
  purgePartitions<TRow extends object = object>(this: ApplicationQualifiedLakehouseDatasetProviderToken, request: ApplicationLakehousePurgePartitionsRequest) {
    return purgeApplicationLakehousePartitions<TRow>(this, request);
  },
  deleteRows<TRow extends object>(this: ApplicationQualifiedLakehouseDatasetProviderToken, request: ApplicationLakehouseDeleteRowsRequest<TRow>) {
    return deleteApplicationLakehouseRows(this, request);
  },
});

export const LakehouseQuery: ApplicationLakehouseQueryProviderToken = applicationQualifiableProviderToken({
  name: 'LakehouseQuery',
  description: 'Provider-neutral asynchronous queries pinned to one published dataset snapshot.',
  contract: {
    apiVersion: 'archimancy.provider/v1alpha1',
    interface: 'LakehouseQuery',
    version: 'v1alpha1',
    requirements: ['snapshotPinning', 'boundedPagination', 'timeout', 'cancellation'],
    guarantees: ['signedSnapshotCursor', 'terminalReceipt', 'scanEvidence'],
  },
  accepts: isApplicationLakehouseQueryProvider,
  query(this: ApplicationQualifiedLakehouseQueryProviderToken, request: unknown) {
    return createApplicationLakehouseQuery(this, request as never) as never;
  },
});

export const Lakehouse: ApplicationLakehouseConstructors = Object.freeze({
  duckdbDataset(options = {}) {
    assertLakehouseDatasetOptions(options);
    return maintainedBuiltInImplementation(LakehouseDataset, 'Lakehouse.duckdbDataset', {
      kind: 'duckdb-dataset' as const,
      ...options,
    }, {
      runtimeAdapter: '@archimancy/runtime-duckdb',
      readiness: 'archimancy.lakehouse.duckdb.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.lakehouse.duckdb.migration/v1alpha1',
    });
  },
  s3Dataset(options: Omit<ApplicationS3LakehouseDatasetProvider, 'kind'>) {
    assertLakehouseDatasetOptions(options);
    requireProviderConfigString(options.bucket, 'Lakehouse.s3Dataset bucket');
    requireProviderConfigString(options.region, 'Lakehouse.s3Dataset region');
    requireProviderConfigString(options.catalog, 'Lakehouse.s3Dataset catalog');
    if (options.prefix !== undefined) requireProviderConfigString(options.prefix, 'Lakehouse.s3Dataset prefix');
    return maintainedBuiltInImplementation(LakehouseDataset, 'Lakehouse.s3Dataset', {
      kind: 's3-dataset' as const,
      ...options,
    }, {
      runtimeAdapter: '@archimancy/runtime-aws/lakehouse',
      deploymentContributor: '@archimancy/deployment-compiler',
      readiness: 'archimancy.lakehouse.s3.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.lakehouse.s3.migration/v1alpha1',
    });
  },
  objectStorageDataset(
    options: Omit<ApplicationObjectStorageLakehouseDatasetProvider, 'kind' | 'storage'> & {
      readonly storage: ApplicationCapabilityImplementation<ApplicationObjectStorageProvider>
        | ApplicationProviderBinding<ApplicationObjectStorageProvider>
        | ApplicationObjectStorageProvider;
    },
  ) {
    assertLakehouseDatasetOptions(options);
    const storage = applicationObjectStorageImplementation(options.storage);
    if (!storage || storage.kind !== 's3') {
      throw new TypeError(
        'Lakehouse.objectStorageDataset(...) requires an S3-compatible ObjectStorage implementation.',
      );
    }
    if (options.prefix !== undefined && !options.prefix.trim()) {
      throw new TypeError('Lakehouse.objectStorageDataset prefix must not be empty.');
    }
    return maintainedBuiltInImplementation(LakehouseDataset, 'Lakehouse.objectStorageDataset', {
      kind: 'object-storage-dataset' as const,
      ...options,
      storage,
    }, {
      runtimeAdapter: '@archimancy/archimancy/lakehouse-runtime',
      readiness: 'archimancy.lakehouse.object-storage.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.lakehouse.object-storage.migration/v1alpha1',
    });
  },
  duckdbQueries(options = {}) {
    return maintainedBuiltInImplementation(LakehouseQuery, 'Lakehouse.duckdbQueries', {
      kind: 'duckdb-queries' as const,
      ...options,
    }, {
      runtimeAdapter: '@archimancy/runtime-duckdb',
      readiness: 'archimancy.lakehouse-query.duckdb.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.lakehouse-query.duckdb.migration/v1alpha1',
    });
  },
  athenaQueries(options: Omit<ApplicationAthenaLakehouseQueryProvider, 'kind'>) {
    requireProviderConfigString(options.workgroup, 'Lakehouse.athenaQueries workgroup');
    requireProviderConfigString(options.region, 'Lakehouse.athenaQueries region');
    requireProviderConfigString(options.resultLocation, 'Lakehouse.athenaQueries resultLocation');
    return maintainedBuiltInImplementation(LakehouseQuery, 'Lakehouse.athenaQueries', {
      kind: 'athena-queries' as const,
      ...options,
    }, {
      runtimeAdapter: '@archimancy/runtime-aws/lakehouse',
      deploymentContributor: '@archimancy/deployment-compiler',
      readiness: 'archimancy.lakehouse-query.athena.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.lakehouse-query.athena.migration/v1alpha1',
    });
  },
  objectStorageQueries(options = {}) {
    return maintainedBuiltInImplementation(LakehouseQuery, 'Lakehouse.objectStorageQueries', {
      kind: 'object-storage-queries' as const,
      ...options,
    }, {
      runtimeAdapter: '@archimancy/archimancy/lakehouse-runtime',
      readiness: 'archimancy.lakehouse-query.object-storage.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.lakehouse-query.object-storage.migration/v1alpha1',
    });
  },
  icebergDataset(options: Omit<ApplicationIcebergLakehouseDatasetProvider, 'kind'>) {
    assertLakehouseDatasetOptions(options);
    assertIcebergCatalogBinding(options.catalog, 'Lakehouse.icebergDataset');
    if (options.engine !== undefined) assertIcebergEngineBinding(options.engine, 'Lakehouse.icebergDataset');
    const engine: ApplicationIcebergEngineBinding = options.engine ?? { kind: 'duckdb' };
    const isLocalDirectory = options.catalog.kind === 'local-directory';
    return maintainedBuiltInImplementation(LakehouseDataset, 'Lakehouse.icebergDataset', {
      kind: 'iceberg-dataset' as const,
      ...options,
      engine,
    }, {
      runtimeAdapter: engine.kind === 'duckdb' ? '@archimancy/runtime-duckdb' : '@archimancy/archimancy/lakehouse-runtime',
      ...(isLocalDirectory ? {} : { deploymentContributor: '@archimancy/deployment-compiler' }),
      readiness: 'archimancy.lakehouse.iceberg.readiness/v1alpha1',
      lifecycle: isLocalDirectory ? 'application' : 'external',
      migration: 'archimancy.lakehouse.iceberg.migration/v1alpha1',
    });
  },
  icebergQueries(options: Omit<ApplicationIcebergLakehouseQueryProvider, 'kind'> = {}) {
    if (options.catalog !== undefined) assertIcebergCatalogBinding(options.catalog, 'Lakehouse.icebergQueries');
    if (options.engine !== undefined) assertIcebergEngineBinding(options.engine, 'Lakehouse.icebergQueries');
    const engine: ApplicationIcebergEngineBinding = options.engine ?? { kind: 'duckdb' };
    const isInProcessLocal = options.catalog === undefined || options.catalog.kind === 'local-directory';
    return maintainedBuiltInImplementation(LakehouseQuery, 'Lakehouse.icebergQueries', {
      kind: 'iceberg-queries' as const,
      ...options,
      engine,
    }, {
      runtimeAdapter: engine.kind === 'duckdb' ? '@archimancy/runtime-duckdb' : '@archimancy/archimancy/lakehouse-runtime',
      ...(isInProcessLocal ? {} : { deploymentContributor: '@archimancy/deployment-compiler' }),
      readiness: 'archimancy.lakehouse-query.iceberg.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.lakehouse-query.iceberg.migration/v1alpha1',
    });
  },
  datasetProviderRequired(options: Omit<ApplicationQualifiedLakehouseProviderRequired, 'kind'>) {
    if (!options.reason.trim()) throw new Error('Lakehouse.datasetProviderRequired(...) requires an actionable reason.');
    return maintainedBuiltInImplementation(LakehouseDataset, 'Lakehouse.datasetProviderRequired', {
      kind: 'qualified-lakehouse-provider-required' as const,
      ...options,
    }, {
      runtimeAdapter: '@archimancy/archimancy/lakehouse-runtime',
      readiness: 'archimancy.lakehouse.qualified-provider-required/v1alpha1',
      lifecycle: 'external',
      migration: 'archimancy.lakehouse.qualified-provider-required/v1alpha1',
      maturity: 'external',
    });
  },
  queryProviderRequired(options: Omit<ApplicationQualifiedLakehouseProviderRequired, 'kind'>) {
    if (!options.reason.trim()) throw new Error('Lakehouse.queryProviderRequired(...) requires an actionable reason.');
    return maintainedBuiltInImplementation(LakehouseQuery, 'Lakehouse.queryProviderRequired', {
      kind: 'qualified-lakehouse-provider-required' as const,
      ...options,
    }, {
      runtimeAdapter: '@archimancy/archimancy/lakehouse-runtime',
      readiness: 'archimancy.lakehouse-query.qualified-provider-required/v1alpha1',
      lifecycle: 'external',
      migration: 'archimancy.lakehouse-query.qualified-provider-required/v1alpha1',
      maturity: 'external',
    });
  },
});

function assertLakehouseDatasetOptions(options: {
  readonly cursorSecretEnvironment?: string;
  readonly schemaRevision?: string;
  readonly maximumObjectsPerSnapshot?: number;
  readonly retainedSnapshots?: number;
}): void {
  if (options.cursorSecretEnvironment !== undefined
    && !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(options.cursorSecretEnvironment)) {
    throw new Error('Lakehouse dataset cursorSecretEnvironment must be an environment variable name.');
  }
  if (options.schemaRevision !== undefined && !options.schemaRevision.trim()) {
    throw new Error('Lakehouse dataset schemaRevision must not be empty.');
  }
  for (const [name, value, maximum] of [
    ['maximumObjectsPerSnapshot', options.maximumObjectsPerSnapshot, 10_000],
    ['retainedSnapshots', options.retainedSnapshots, 100_000],
  ] as const) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 1 || value > maximum)) {
      throw new Error(`Lakehouse dataset ${name} must be an integer from 1 through ${maximum}.`);
    }
  }
}

function assertIcebergCatalogBinding(catalog: ApplicationIcebergCatalogBinding, owner: string): void {
  if (!catalog || typeof catalog !== 'object') {
    throw new Error(`${owner} requires a catalog binding.`);
  }
  if (catalog.kind === 's3-tables') {
    requireProviderConfigString(catalog.tableBucketArn, `${owner} catalog.tableBucketArn`);
    requireProviderConfigString(catalog.region, `${owner} catalog.region`);
    requireProviderConfigString(catalog.namespace, `${owner} catalog.namespace`);
    if (catalog.table !== undefined) requireProviderConfigString(catalog.table, `${owner} catalog.table`);
    if (catalog.endpoint !== undefined) requireProviderConfigUrl(catalog.endpoint, `${owner} catalog.endpoint`);
    return;
  }
  if (catalog.kind === 'rest') {
    requireProviderConfigUrl(catalog.uri, `${owner} catalog.uri`);
    requireProviderConfigString(catalog.warehouse, `${owner} catalog.warehouse`);
    requireProviderConfigString(catalog.namespace, `${owner} catalog.namespace`);
    if (catalog.table !== undefined) requireProviderConfigString(catalog.table, `${owner} catalog.table`);
    if (catalog.prefix !== undefined && !catalog.prefix.trim()) {
      throw new Error(`${owner} catalog.prefix must not be empty.`);
    }
    if (catalog.auth !== undefined) {
      if (catalog.auth.kind === 'sigv4') {
        requireProviderConfigString(catalog.auth.region, `${owner} catalog.auth.region`);
      } else if (catalog.auth.kind === 'bearer') {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(catalog.auth.tokenSecretEnvironment)) {
          throw new Error(`${owner} catalog.auth.tokenSecretEnvironment must be an environment variable name.`);
        }
      } else if (catalog.auth.kind === 'oauth2') {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(catalog.auth.credentialSecretEnvironment)) {
          throw new Error(`${owner} catalog.auth.credentialSecretEnvironment must be an environment variable name.`);
        }
        if (catalog.auth.tokenEndpoint !== undefined) {
          requireProviderConfigUrl(catalog.auth.tokenEndpoint, `${owner} catalog.auth.tokenEndpoint`);
        }
      } else if (catalog.auth.kind !== 'none') {
        throw new Error(`${owner} catalog.auth has an unsupported authentication mode.`);
      }
    }
    return;
  }
  if (catalog.kind === 'local-directory') {
    if (catalog.root !== undefined && !catalog.root.trim()) {
      throw new Error(`${owner} catalog.root must not be empty.`);
    }
    if (catalog.namespace !== undefined && !catalog.namespace.trim()) {
      throw new Error(`${owner} catalog.namespace must not be empty.`);
    }
    if (catalog.table !== undefined && !catalog.table.trim()) {
      throw new Error(`${owner} catalog.table must not be empty.`);
    }
    return;
  }
  throw new Error(`${owner} catalog kind must be 's3-tables', 'rest', or 'local-directory'.`);
}

function assertIcebergEngineBinding(engine: ApplicationIcebergEngineBinding, owner: string): void {
  if (!engine || typeof engine !== 'object') {
    throw new Error(`${owner} engine must be an object.`);
  }
  if (engine.kind === 'duckdb') {
    if (engine.threads !== undefined && (!Number.isSafeInteger(engine.threads) || engine.threads < 1 || engine.threads > 64)) {
      throw new Error(`${owner} duckdb engine threads must be an integer from 1 through 64.`);
    }
    if (engine.memoryLimit !== undefined && !engine.memoryLimit.trim()) {
      throw new Error(`${owner} duckdb engine memoryLimit must not be empty.`);
    }
    return;
  }
  if (engine.kind === 'polars') {
    if (engine.pythonBin !== undefined && !engine.pythonBin.trim()) {
      throw new Error(`${owner} polars engine pythonBin must not be empty.`);
    }
    if (engine.image !== undefined && !engine.image.trim()) {
      throw new Error(`${owner} polars engine image must not be empty.`);
    }
    return;
  }
  throw new Error(`${owner} engine kind must be 'duckdb' or 'polars'.`);
}

export const AnalyticalDatabase: ApplicationAnalyticalDatabaseProviderToken = applicationQualifiableProviderToken({
  name: 'AnalyticalDatabase',
  description: 'Rebuildable analytical database; durable replay remains owned by the source stream.',
  contract: builtInProviderContract('AnalyticalDatabase', ['idempotentInsert', 'checkpoint', 'fullRebuild']),
  accepts: isApplicationAnalyticalDatabaseProvider,
  clickhouse(options = {}) {
    return clickHouseAnalyticalDatabaseImplementation('AnalyticalDatabase.clickhouse', { kind: 'clickhouse', ...options });
  },
});

function clickHouseAnalyticalDatabaseImplementation(
  constructorExport: string,
  provider: ApplicationClickHouseAnalyticalDatabaseProvider,
): ApplicationCapabilityImplementation<ApplicationClickHouseAnalyticalDatabaseProvider> {
  return maintainedBuiltInImplementation(AnalyticalDatabase, constructorExport, provider, {
    runtimeAdapter: '@archimancy/runtime/clickhouse',
    ...(provider.provision === false
      ? {}
      : { deploymentContributor: '@archimancy/deployment-compiler/providers/clickhouse' }),
    readiness: provider.provision === false
      ? 'archimancy.analytics.clickhouse.external-readiness/v1alpha1'
      : 'archimancy.analytics.clickhouse.readiness/v1alpha1',
    lifecycle: provider.provision === false ? 'external' : 'application',
    migration: 'archimancy.analytics.clickhouse.migration/v1alpha1',
  });
}

export const Analytics: ApplicationAnalyticsConstructors = Object.freeze({
  postgres(options: Omit<ApplicationPostgresAnalyticalDatabaseProvider, 'kind'>) {
    if (!options.schema.trim()) {
      throw new Error('Analytics.postgres(...) requires a non-empty analytical schema.');
    }
    if (!applicationTransactionalDatabaseImplementation(options.database)) {
      throw new Error(
        'Analytics.postgres(...) requires a TransactionalDatabase provider or qualified binding.',
      );
    }
    return maintainedBuiltInImplementation(AnalyticalDatabase, 'Analytics.postgres', {
      kind: 'postgres-analytics' as const,
      ...options,
    }, {
      runtimeAdapter: '@archimancy/runtime-postgres/analytics',
      readiness: 'archimancy.analytics.postgres.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.analytics.postgres.migration/v1alpha1',
      dependencies: [{
        slot: 'database',
        requirement: TransactionalDatabase as ApplicationProviderToken<object>,
        requiredGuarantees: ['transactions'],
        operations: ['database.read', 'database.write'],
        input: maintainedDependencyInput(
          options.database as object,
          TransactionalDatabase as ApplicationProviderToken<object>,
        ),
      }],
    });
  },
  clickHouse(options = {}) {
    return clickHouseAnalyticalDatabaseImplementation('Analytics.clickHouse', AnalyticalDatabase.clickhouse(options));
  },
  externalClickHouse(options: ApplicationExternalClickHouseOptions) {
    if ('credentials' in options) {
      assertExternalConfigUrl(options.endpoint, 'Analytics.externalClickHouse({ endpoint })');
      if (options.database !== undefined) {
        assertExternalConfigString(options.database, 'Analytics.externalClickHouse({ database })');
      }
      assertExternalSecretBinding(
        options.credentials,
        'Analytics.externalClickHouse({ credentials })',
      );
      const name = externalProviderName(options.name, 'external-clickhouse');
      const credentialsSecretName = `${name}-credentials`;
      const provider: ApplicationClickHouseAnalyticalDatabaseProvider = {
        kind: 'clickhouse' as const,
        name,
        ...(options.namespace ? { namespace: options.namespace } : {}),
        provision: false,
        endpoint: options.endpoint,
        ...(options.database ? { database: options.database } : {}),
        credentialsSecret: {
          apiVersion: 'v1',
          kind: 'Secret',
          name: credentialsSecretName,
          ...(options.namespace ? { namespace: options.namespace } : {}),
        },
        usernameKey: 'username',
        passwordKey: 'password',
        externalConnection: {
          kind: 'environment',
          endpoint: options.endpoint,
          ...(options.database ? { database: options.database } : {}),
          credentials: options.credentials,
        },
      };
      return maintainedBuiltInImplementation(AnalyticalDatabase, 'Analytics.externalClickHouse', provider, {
        runtimeAdapter: '@archimancy/runtime/clickhouse',
        readiness: 'archimancy.analytics.clickhouse.external-readiness/v1alpha1',
        lifecycle: 'external',
        migration: 'archimancy.analytics.clickhouse.external-migration/v1alpha1',
      });
    }
    const connection =
      'connection' in options ? options.connection : options;
    if (!applicationProviderRequiredString(connection.endpoint)) {
      throw new Error(
        'Analytics.externalClickHouse(...) requires a non-empty endpoint.',
      );
    }
    const credentialsSecretName =
      'connection' in options
        ? connection.credentialsSecretName
        : options.credentialsSecretName;
    const credentialsSecretNamespace =
      'connection' in options
        ? connection.credentialsSecretNamespace
        : options.credentialsSecretNamespace;
    if (
      credentialsSecretName !== undefined
      && !applicationProviderRequiredString(credentialsSecretName)
    ) {
      throw new Error(
        'Analytics.externalClickHouse(...) credentialsSecretName must not be empty.',
      );
    }
    return maintainedBuiltInImplementation(AnalyticalDatabase, 'Analytics.externalClickHouse', {
      kind: 'clickhouse' as const,
      ...(options.name ? { name: options.name } : {}),
      ...(options.namespace ? { namespace: options.namespace } : {}),
      provision: false,
      endpoint: connection.endpoint,
      ...(connection.database ? { database: connection.database } : {}),
      ...(credentialsSecretName
        ? {
            credentialsSecret: {
              apiVersion: 'v1',
              kind: 'Secret',
              name: credentialsSecretName,
              ...(credentialsSecretNamespace
                ? { namespace: credentialsSecretNamespace }
                : {}),
            },
          }
        : {}),
      ...(connection.usernameKey
        ? { usernameKey: connection.usernameKey }
        : {}),
      ...(connection.passwordKey
        ? { passwordKey: connection.passwordKey }
        : {}),
    }, {
      runtimeAdapter: '@archimancy/runtime/clickhouse',
      readiness: 'archimancy.analytics.clickhouse.external-readiness/v1alpha1',
      lifecycle: 'external',
      migration: 'archimancy.analytics.clickhouse.external-migration/v1alpha1',
    });
  },
});

export const HarborInstallation: ApplicationHarborInstallationProviderToken = applicationQualifiableProviderToken({
  name: 'HarborInstallation',
  description: 'One reusable Harbor installation authority or externally owned connection.',
  contract: builtInProviderContract('HarborInstallation', ['installationIdentity', 'endpoint', 'credentialReference']),
  accepts: isApplicationHarborInstallation,
  typekro(options) {
    const { credentials, dependencies, ...spec } = options;
    if (credentials && credentials.kind !== 'generated') {
      throw new Error('HarborInstallation.typekro(...) credentials must explicitly select generated ownership.');
    }
    const value: ApplicationTypeKroHarborInstallation = {
      kind: 'typekro-harbor-installation', spec,
      ...(credentials ? { credentials } : {}),
    };
    const objectStorage = dependencies
      ? applicationObjectStorageImplementation(dependencies.objectStorage)
      : undefined;
    if (dependencies && (!objectStorage || objectStorage.kind !== 's3'
      || !isApplicationS3ObjectStorageProvider(objectStorage)
      || objectStorage.ownership !== 'direct-provisioned'
      || objectStorage.provisioning?.kind === 'local-s3'
      || !objectStorage.credentialsSecret
      || objectStorage.enabled === false || objectStorage.provisioning?.enabled === false)) {
      throw new Error('HarborInstallation.typekro(...) objectStorage dependency requires an enabled typed Rook ObjectBucketClaim binding. Existing S3 connections remain supported through the TypeKro storage parameters.');
    }
    const selectedValue: ApplicationTypeKroHarborInstallation = objectStorage?.kind === 's3'
      && isApplicationS3ObjectStorageProvider(objectStorage)
      ? { ...value, objectStorage }
      : value;
    if (!isApplicationHarborInstallation(selectedValue)) {
      throw new Error('HarborInstallation.typekro(...) requires a typed Harbor installation with name, exposure and administrator Secret.');
    }
    return maintainedBuiltInImplementation(HarborInstallation, 'HarborInstallation.typekro', selectedValue, {
      runtimeAdapter: '@archimancy/deployment-typekro/harbor-installation',
      deploymentFamily: 'kubernetes',
      deploymentContributor: '@archimancy/deployment-typekro/providers/harbor-installation',
      readiness: 'archimancy.harbor-installation.typekro.readiness/v1alpha1',
      lifecycle: 'shared',
      migration: 'archimancy.harbor-installation.typekro.migration/v1alpha1',
      maturity: 'experimental',
      ...(dependencies ? { dependencies: [{
        slot: 'objectStorage',
        requirement: ObjectStorage as ApplicationProviderToken<object>,
        requiredGuarantees: ['objectReadWrite', 'boundedObjects', 'serverOnlyCredentials'],
        operations: [],
        input: maintainedDependencyInput(dependencies.objectStorage as object, ObjectStorage as ApplicationProviderToken<object>),
      }] } : {}),
    });
  },
  external(connection) {
    const value: ApplicationExternalHarborInstallation = { kind: 'external-harbor-installation', ...connection };
    if (!isApplicationHarborInstallation(value)) {
      throw new Error('HarborInstallation.external(...) requires endpoint and administrator Secret references.');
    }
    return maintainedBuiltInImplementation(HarborInstallation, 'HarborInstallation.external', value, {
      runtimeAdapter: '@archimancy/deployment-provider-harbor/external-installation',
      ...(connection.cluster ? { deploymentFamily: 'kubernetes' } : {}),
      readiness: 'archimancy.harbor-installation.external.readiness/v1alpha1',
      lifecycle: 'external',
      migration: 'archimancy.harbor-installation.external.migration/v1alpha1',
      maturity: 'external',
    });
  },
});

export const ContainerRegistry: ApplicationContainerRegistryProviderToken = applicationQualifiableProviderToken({
  name: 'ContainerRegistry',
  description: 'Provider-neutral publication and immutable resolution of generated OCI workloads.',
  contract: builtInProviderContract('ContainerRegistry', [
    'immutableDigest',
    'executionTimeCredentials',
    'leastPrivilegePullSecret',
  ]),
  accepts: isApplicationContainerRegistryProvider,
  local() {
    return maintainedBuiltInImplementation(ContainerRegistry, 'ContainerRegistry.local', {
      kind: 'orbstack-container-registry' as const,
    }, {
      runtimeAdapter: '@archimancy/deployment-alchemy/container-registry-orbstack',
      readiness: 'archimancy.container-registry.orbstack.external-readiness/v1alpha1',
      lifecycle: 'external',
      migration: 'archimancy.container-registry.orbstack.external-migration/v1alpha1',
    });
  },
  orbstack() {
    return maintainedBuiltInImplementation(ContainerRegistry, 'ContainerRegistry.orbstack', {
      kind: 'orbstack-container-registry' as const,
    }, {
      runtimeAdapter: '@archimancy/deployment-alchemy/container-registry-orbstack',
      readiness: 'archimancy.container-registry.orbstack.external-readiness/v1alpha1',
      lifecycle: 'external',
      migration: 'archimancy.container-registry.orbstack.external-migration/v1alpha1',
    });
  },
  ecr(options) {
    assertApplicationAwsAccount(options.account, 'ContainerRegistry.ecr');
    if (options.repositoryPrefix !== undefined && !options.repositoryPrefix.trim()) {
      throw new Error('ContainerRegistry.ecr({ repositoryPrefix }) must not be empty.');
    }
    return maintainedBuiltInImplementation(ContainerRegistry, 'ContainerRegistry.ecr', {
      kind: 'ecr',
      ...options,
    }, {
      runtimeAdapter: '@archimancy/runtime-aws/container-registry',
      deploymentContributor: '@archimancy/deployment-alchemy/providers/ecr',
      readiness: 'archimancy.container-registry.ecr.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.container-registry.ecr.migration/v1alpha1',
      maturity: 'experimental',
    });
  },
  oci(options) {
    assertApplicationContainerRegistryEndpoint(options.endpoint);
    if (options.repositoryPrefix !== undefined && !applicationProviderStringOrInstallationReference(options.repositoryPrefix)) {
      throw new Error('ContainerRegistry.oci({ repositoryPrefix }) must not be empty.');
    }
    assertApplicationContainerRegistryCredentials(options.pushCredentials);
    return maintainedBuiltInImplementation(ContainerRegistry, 'ContainerRegistry.oci', {
      kind: 'oci-container-registry' as const, ...options,
    }, {
      runtimeAdapter: '@archimancy/runtime/oci-container-registry',
      readiness: 'archimancy.container-registry.oci.external-readiness/v1alpha1',
      lifecycle: 'external',
      migration: 'archimancy.container-registry.oci.external-migration/v1alpha1',
    });
  },
  harbor(options) {
    if ('installation' in options) {
      assertApplicationImplementationInput(options.installation, HarborInstallation, 'ContainerRegistry.harbor installation');
      const installation = isApplicationProviderBinding(options.installation)
        ? options.installation.implementation as ApplicationHarborInstallation
        : options.installation as ApplicationHarborInstallation;
      if (!isApplicationHarborInstallation(installation)) {
        throw new Error('ContainerRegistry.harbor({ installation }) requires a HarborInstallation implementation or binding.');
      }
      let endpoint: ApplicationContainerRegistryEndpoint;
      let adminCredentials: ApplicationContainerRegistryCredentialSecret;
      if (installation.kind === 'typekro-harbor-installation') {
        if (!installation.spec || typeof installation.spec !== 'object'
          || (installation.spec.profile !== 'production' && installation.spec.profile !== 'local-development')
          || !installation.spec.name?.trim() || !isApplicationProviderConfigString(installation.spec.exposure?.externalUrl)
          || !installation.spec.adminPasswordSecret?.name?.trim()) {
          throw new Error('ContainerRegistry.harbor({ installation }) requires a typed TypeKro Harbor installation with name, exposure and administrator Secret.');
        }
        endpoint = ContainerRegistry.origin(installation.spec.exposure.externalUrl);
        adminCredentials = {
          apiVersion: 'v1', kind: 'Secret',
          namespace: installation.spec.namespace ?? 'harbor-system',
          name: installation.spec.adminPasswordSecret.name,
          username: 'admin',
          passwordKey: installation.spec.adminPasswordSecret.key ?? 'HARBOR_ADMIN_PASSWORD',
        };
      } else if (installation.kind === 'external-harbor-installation') {
        assertApplicationContainerRegistryEndpoint(installation.endpoint);
        assertApplicationContainerRegistryCredentials(installation.adminCredentials);
        endpoint = installation.endpoint;
        adminCredentials = installation.adminCredentials;
      } else {
        throw new Error('ContainerRegistry.harbor({ installation }) requires a supported TypeKro or external Harbor installation.');
      }
      if (options.pullHost !== undefined) {
        requireProviderConfigString(options.pullHost, 'ContainerRegistry.harbor({ installation, pullHost })');
        endpoint = { ...endpoint, pullHost: options.pullHost };
      }
      const management: ApplicationHarborProjectManagement = {
        ...options.management,
        adminCredentials,
      };
      assertApplicationHarborProjectManagement(management);
      const pushSecretName = management.pushSecretName ?? `${options.project}-registry-push`;
      const pullSecretName = management.pullSecretName ?? `${options.project}-registry-pull`;
      const tls = options.tls ?? (installation.kind === 'external-harbor-installation' ? installation.tls : undefined);
      const provider: ApplicationHarborContainerRegistryProvider = {
        kind: 'harbor-container-registry', installation, endpoint,
        project: options.project, management,
        pushCredentials: { apiVersion: 'v1', kind: 'Secret', namespace: management.secretNamespace,
          name: pushSecretName, dockerConfigJsonKey: '.dockerconfigjson' },
        pullSecret: { apiVersion: 'v1', kind: 'Secret', namespace: management.secretNamespace,
          name: pullSecretName },
        ...(tls ? { tls } : {}),
      };
      return maintainedBuiltInImplementation(ContainerRegistry, 'ContainerRegistry.harbor', provider, {
        runtimeAdapter: '@archimancy/runtime/oci-container-registry',
        deploymentContributor: '@archimancy/deployment-typekro/providers/harbor',
        readiness: 'archimancy.container-registry.harbor.readiness/v1alpha1',
        lifecycle: management.projectLifecycle?.deletionPolicy === 'delete' ? 'application' : 'retained',
        migration: 'archimancy.container-registry.harbor.migration/v1alpha1',
        maturity: 'experimental',
        dependencies: [{
          slot: 'installation',
          requirement: HarborInstallation as ApplicationProviderToken<object>,
          requiredGuarantees: ['installationIdentity', 'endpoint', 'credentialReference'],
          operations: [],
          input: maintainedDependencyInput(options.installation as object, HarborInstallation as ApplicationProviderToken<object>),
        }],
      });
    }
    assertApplicationContainerRegistryEndpoint(options.endpoint);
    if (!applicationProviderStringOrInstallationReference(options.project)) {
      throw new Error('ContainerRegistry.harbor({ project }) must be a non-empty value or typed installation reference.');
    }
    let provider: ApplicationHarborContainerRegistryProvider;
    if ('management' in options && options.management) {
      assertApplicationHarborProjectManagement(options.management);
      if (typeof options.project !== 'string' && (!options.management.pushSecretName || !options.management.pullSecretName)) {
        throw new Error('ContainerRegistry.harbor with an installation-derived project requires explicit management.pushSecretName and management.pullSecretName so deployment lowering can resolve names without evaluating arbitrary CEL.');
      }
      const pushSecretName = options.management.pushSecretName ?? `${options.project}-registry-push`;
      const pullSecretName = options.management.pullSecretName ?? `${options.project}-registry-pull`;
      provider = {
        kind: 'harbor-container-registry',
        ...options,
        pushCredentials: {
          apiVersion: 'v1',
          kind: 'Secret',
          namespace: options.management.secretNamespace,
          name: pushSecretName,
          dockerConfigJsonKey: '.dockerconfigjson',
        },
        pullSecret: {
          apiVersion: 'v1',
          kind: 'Secret',
          namespace: options.management.secretNamespace,
          name: pullSecretName,
        },
      };
    } else {
      assertApplicationContainerRegistryCredentials(options.pushCredentials);
      assertApplicationContainerRegistrySecret(options.pullSecret, 'pullSecret');
      provider = { kind: 'harbor-container-registry', ...options };
    }
    return maintainedBuiltInImplementation(ContainerRegistry, 'ContainerRegistry.harbor', provider, {
      runtimeAdapter: '@archimancy/runtime/oci-container-registry',
      deploymentContributor: '@archimancy/deployment-typekro/providers/harbor',
      readiness: 'archimancy.container-registry.harbor.readiness/v1alpha1',
      lifecycle: provider.management?.projectLifecycle?.deletionPolicy === 'delete'
        ? 'application'
        : 'retained',
      migration: 'archimancy.container-registry.harbor.migration/v1alpha1',
      maturity: 'experimental',
    });
  },
  origin(origin) {
    requireProviderConfigString(origin, 'ContainerRegistry.origin(...)');
    // TypeKro schema references are statically string-shaped but remain proxy objects until graph serialization.
    return { kind: 'origin', origin: typeof origin === 'string' ? canonicalApplicationContainerRegistryOrigin(origin) : origin };
  },
  nodePort(options) {
    if (!options.namespace.trim() || !options.service.trim()) {
      throw new Error('ContainerRegistry.nodePort(...) requires non-empty namespace and service names.');
    }
    if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65_535) {
      throw new Error('ContainerRegistry.nodePort(...) requires a valid TCP port.');
    }
    if (options.publishHost !== undefined) {
      requireProviderConfigString(options.publishHost, 'ContainerRegistry.nodePort(...) publishHost');
    }
    if (options.pullHost !== undefined) {
      requireProviderConfigString(options.pullHost, 'ContainerRegistry.nodePort(...) pullHost');
    }
    return { kind: 'kubernetes-node-port', ...options };
  },
});

function assertApplicationHostOptions(
  factoryName: 'ApplicationHost.managed' | 'ApplicationHost.kubernetes' | 'ApplicationHost.aws',
  options: Omit<ApplicationManagedHostProvider, 'kind'> | Omit<ApplicationKubernetesHostProvider, 'kind'>,
): void {
  if (options.replicas !== undefined && !applicationTypeKroExpressionValue(options.replicas) && (!Number.isInteger(options.replicas) || options.replicas < 1)) {
    throw new Error(`${factoryName}({ replicas }) requires a positive integer.`);
  }
  if ('autoscaling' in options && options.autoscaling !== undefined) {
    normalizeHorizontalPodAutoscalerBehavior(options.autoscaling.behavior, `${factoryName}({ autoscaling })`);
  }
  if (options.port !== undefined && (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535)) {
    throw new Error(`${factoryName}({ port }) requires a valid TCP port.`);
  }
  if (options.image !== undefined && !options.image.trim()) {
    throw new Error(`${factoryName}({ image }) must not be empty.`);
  }
  const scheduling = options.scheduling;
  for (const [key, value] of Object.entries(scheduling?.nodeSelector ?? {})) {
    if (!key.trim() || !value.trim()) throw new Error(`${factoryName}({ scheduling.nodeSelector }) keys and values must be non-empty.`);
  }
  if (scheduling?.preferredAvailabilityZone !== undefined && !scheduling.preferredAvailabilityZone.trim()) {
    throw new Error(`${factoryName}({ scheduling.preferredAvailabilityZone }) must be non-empty.`);
  }
  for (const toleration of scheduling?.tolerations ?? []) {
    if (toleration.operator === 'Exists' ? toleration.value !== undefined : !toleration.key) {
      throw new Error(`${factoryName}({ scheduling.tolerations }) needs a key with Equal, and no value with Exists.`);
    }
  }
  for (const constraint of scheduling?.topologySpreadConstraints ?? []) {
    if (!constraint.topologyKey.trim() || !Number.isInteger(constraint.maxSkew) || constraint.maxSkew < 1) {
      throw new Error(`${factoryName}({ scheduling.topologySpreadConstraints }) needs a topology key and a positive integer maxSkew.`);
    }
  }
}

export const ApplicationHost: ApplicationHostProviderToken = applicationQualifiableProviderToken({
  name: 'ApplicationHost',
  description: 'Immutable application artifact hosting and runtime lifecycle.',
  contract: builtInProviderContract('ApplicationHost', ['immutableArtifact', 'readiness', 'gracefulShutdown', 'serviceDiscovery']),
  accepts: isApplicationHostProvider,
  managed(options = {}) {
    assertApplicationHostOptions('ApplicationHost.managed', options);
    return maintainedBuiltInImplementation(ApplicationHost, 'ApplicationHost.managed', {
      kind: 'managed-application-host' as const, ...options,
    }, {
      // The compiler lowers this retained host identity into the application
      // composition and immutable host artifact for the selected profile.
      runtimeAdapter: '@archimancy/compiler',
      deploymentContributor: '@archimancy/deployment-compiler/providers/managed-application-host',
      readiness: 'archimancy.application-host.managed.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.application-host.managed.migration/v1alpha1',
      maturity: 'experimental',
      evidence: [],
    });
  },
  kubernetes(options = {}) {
    assertApplicationHostOptions('ApplicationHost.kubernetes', options);
    if (options.registry) {
      assertApplicationImplementationInput(options.registry, ContainerRegistry, 'ApplicationHost.kubernetes registry');
    }
    if (options.cursorSecret?.name !== undefined && !options.cursorSecret.name.trim()) {
      throw new Error('ApplicationHost.kubernetes({ cursorSecret.name }) must not be empty.');
    }
    if (options.cursorSecret?.key !== undefined && !options.cursorSecret.key.trim()) {
      throw new Error('ApplicationHost.kubernetes({ cursorSecret.key }) must not be empty.');
    }
    const provider: ApplicationKubernetesHostProvider = { kind: 'kubernetes-application-host', ...options };
    return maintainedBuiltInImplementation(ApplicationHost, 'ApplicationHost.kubernetes', provider, {
      runtimeAdapter: '@archimancy/runtime-kubernetes/application-host',
      deploymentFamily: 'kubernetes',
      deploymentContributor: '@archimancy/deployment-typekro/providers/application-host',
      readiness: 'archimancy.application-host.kubernetes.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.application-host.kubernetes.migration/v1alpha1',
      maturity: 'experimental',
      dependencies: options.registry
        ? [{
            slot: 'registry',
            requirement: ContainerRegistry as ApplicationProviderToken<object>,
            requiredGuarantees: ['immutableDigest', 'executionTimeCredentials'],
            operations: ['artifact.read'],
            input: maintainedDependencyInput(options.registry as object, ContainerRegistry as ApplicationProviderToken<object>),
          }]
        : [],
    });
  },
  aws(options) {
    assertApplicationAwsAccount(options.account, 'ApplicationHost.aws');
    assertApplicationImplementationInput(options.registry, ContainerRegistry, 'ApplicationHost.aws registry');
    assertApplicationHostOptions('ApplicationHost.aws', options);
    return maintainedBuiltInImplementation(ApplicationHost, 'ApplicationHost.aws', {
      kind: 'aws-application-host',
      ...options,
    }, {
      runtimeAdapter: '@archimancy/runtime-aws/application-host',
      deploymentFamily: 'aws',
      deploymentContributor: '@archimancy/deployment-alchemy/providers/application-host',
      readiness: 'archimancy.application-host.aws.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.application-host.aws.migration/v1alpha1',
      dependencies: [{
        slot: 'registry',
        requirement: ContainerRegistry as ApplicationProviderToken<object>,
        requiredGuarantees: ['immutableDigest', 'executionTimeCredentials'],
        operations: ['artifact.read'],
        input: maintainedDependencyInput(options.registry as object, ContainerRegistry as ApplicationProviderToken<object>),
      }],
    });
  },
});

export const IdentityProvider: ApplicationIdentityProviderToken = applicationQualifiableProviderToken({
  name: 'IdentityProvider',
  description: 'Application-supplied request authentication and trusted-context admission.',
  contract: builtInProviderContract('IdentityProvider', ['principalIdentity', 'trustedContextAdmission', 'authorizationVersion']),
  accepts: isApplicationIdentityProvider,
  from(authenticate, options) {
    return createApplicationIdentityProvider(authenticate, options);
  },
  fromEvidence(authenticate, options) {
    return createApplicationIdentityProvider(authenticate, options, 'provider-evidence');
  },
  deterministic(options) {
    const admission = createDeterministicApplicationAdmission(options);
    // A capability implementation, so profiles can select it. The compiler emits its fixed admission as data,
    // never the authenticate closure.
    return createApplicationIdentityProvider(() => admission, {
      ready: () => undefined,
      authenticateOptional: () => ({ state: 'authenticated' as const, admission }),
    }, undefined, admission);
  },
});

/** A literal Ory identity stack the application provisions itself (not `provision: false`, not the shared platform stack). */
function ownsApplicationIdentityStack(infrastructure: ApplicationIdentityInfrastructure | undefined): boolean {
  return infrastructure?.kind === 'ory' && infrastructure.stack === 'identity' && infrastructure.provision !== false;
}

function createApplicationIdentityProvider<TAdmission extends ApplicationIdentityAuthenticationResult>(
  authenticate: ApplicationIdentityProvider<TAdmission>['authenticate'],
  options: Parameters<ApplicationIdentityProviderToken['from']>[1],
  mode?: 'provider-evidence',
  deterministicAdmission?: ApplicationRequestAdmission,
): ApplicationCapabilityImplementation<ApplicationIdentityProvider<TAdmission>> {
    if (options?.infrastructure) assertApplicationIdentityInfrastructure(options.infrastructure);
    if (options?.authenticateOptional !== undefined && typeof options.authenticateOptional !== 'function') throw new Error('IdentityProvider optional authentication must be a function.');
    if (options?.ready !== undefined && typeof options.ready !== 'function') throw new Error('IdentityProvider.from({ ready }) must be a function.');
    if (options?.handle !== undefined && typeof options.handle !== 'function') throw new Error('IdentityProvider.from({ handle }) must be a function.');
    if (
      options?.dependencies?.database
      && (
        !isApplicationProviderBinding(options.dependencies.database)
        || applicationProviderTokenName(
          applicationProviderBaseToken(options.dependencies.database.token),
        ) !== 'TransactionalDatabase'
      )
    ) {
      throw new Error(
        'IdentityProvider.from({ dependencies.database }) requires an injected TransactionalDatabase binding.',
      );
    }
    const provider: ApplicationIdentityProvider<TAdmission> = {
      kind: 'identity-provider',
      ...(mode === 'provider-evidence' ? { authenticationMode: mode } : {}),
      authenticate,
      ...(deterministicAdmission ? { deterministicAdmission } : {}),
      ...(options?.authenticateOptional ? { authenticateOptional: options.authenticateOptional } : {}),
      ...(options?.infrastructure ? { infrastructure: options.infrastructure } : {}),
      ...(options?.ready ? { ready: options.ready } : {}),
      ...(options?.handle ? { handle: options.handle } : {}),
    };
    if (options?.dependencies) {
      applicationIdentityProviderDependencies.set(
        provider,
        options.dependencies,
      );
    }
    // Preserve private dependency lookup across metadata and .identified proxies.
    Object.defineProperty(provider, applicationIdentityProviderDependencyOwner, { value: provider });
    const identityCallbacks: Record<string, unknown> = mode === 'provider-evidence' ? { authenticationMode: mode } : {};
    const callbackDigests = Object.fromEntries(
      ['authenticate', 'authenticateOptional', 'ready', 'handle'].flatMap(property => {
        const callback = Reflect.get(provider, property);
        if (typeof callback !== 'function') return [];
        // A deterministic identity authenticates with fixed data, emitted as that data rather than as a closure.
        const serialized = property === 'authenticate' && deterministicAdmission
          ? { source: `async () => (${JSON.stringify(deterministicAdmission)})` }
          : property === 'authenticateOptional' && deterministicAdmission
            ? { source: `async () => (${JSON.stringify({ state: 'authenticated', admission: deterministicAdmission })})` }
          : portableClosedApplicationCallback(serializeApplicationCallback({
          registrar: 'IdentityProvider', argumentIndex: property === 'authenticate' ? 0 : 1, property,
          label: `IdentityProvider ${property}`,
          callback: callback as (...args: never[]) => unknown,
          allowDeferredResolution: true,
        }));
        const prefix = property === 'authenticateOptional' ? 'optionalAuthentication'
          : property === 'authenticate' ? 'authentication'
          : property === 'handle' ? 'identityHttp' : 'readiness';
        identityCallbacks[`${prefix}Source`] = serialized.source;
        if (serialized.dependencies) identityCallbacks[`${prefix}Dependencies`] = serialized.dependencies;
        if (serialized.location) identityCallbacks[`${prefix}Location`] = serialized.location;
        if (serialized.unresolved) identityCallbacks[`${prefix}Unresolved`] = serialized.unresolved;
        return [[property, `sha256:${sha256Hex(JSON.stringify(serialized))}`]];
      }),
    );
    if (deterministicAdmission) {
      const identityHttpSource = deterministicIdentityHttpSource(deterministicAdmission);
      identityCallbacks.identityHttpSource = identityHttpSource;
      callbackDigests.handle = `sha256:${sha256Hex(identityHttpSource)}`;
    }
    return defineApplicationCapabilityImplementation(IdentityProvider, {
      // A deterministic identity is a callback identity whose callbacks are fixed data, so it lowers the same way.
      // The recorded export is identity-bearing and stays shared; the display label names the constructor the author called.
      provider: { package: '@archimancy/archimancy', export: mode === 'provider-evidence' ? 'IdentityProvider.fromEvidence' : 'IdentityProvider.from', version: '0.1.0' },
      display: deterministicAdmission
        ? { constructor: 'IdentityProvider.deterministic', detail: `every request is ${deterministicAdmission.principal.identity.subject}` }
        : { constructor: mode === 'provider-evidence' ? 'IdentityProvider.fromEvidence' : 'IdentityProvider.from' },
      configuration: applicationConfigurationValueForDigest({
        kind: provider.kind, callbacks: callbackDigests,
        identity: identityCallbacks,
        ...(provider.infrastructure ? { infrastructure: provider.infrastructure } : {}),
        ...(options?.dependencies?.database ? { identityRuntime: { databaseProvider: {
          interface: 'TransactionalDatabase',
          nodeId: applicationProviderGraphNodeId('TransactionalDatabase',
            applicationProviderQualificationFor(options.dependencies.database.token)),
        } } } : {}),
      }),
      // Authentication still uses the maintained generated callback lowering.
      runtimeAdapter: '@archimancy/compiler',
      readiness: 'archimancy.identity.callback.readiness/v1alpha1',
      // A provisioned Ory identity stack is owned by the application's own
      // deployment (Local runs Kratos and Hydra natively); otherwise the
      // identity service is external.
      ...(ownsApplicationIdentityStack(provider.infrastructure)
        ? { deploymentContributor: '@archimancy/deployment-compiler/providers/ory-identity', lifecycle: 'application' as const }
        // A deterministic identity reaches no service: the application constructs it in process.
        : deterministicAdmission ? { lifecycle: 'application' as const }
        : { lifecycle: 'external' as const }),
      migration: 'archimancy.identity.callback.migration/v1alpha1',
      maturity: 'experimental', evidence: [],
      value: provider,
    });
}

/**
 * @internal The identity HTTP protocol of a deterministic identity. Every
 * request is that one principal, so the framework's approval pages serve it
 * with no sign-in. Emitted as data, like its authentication.
 */
export function deterministicIdentityHttpSource(admission: unknown): string {
  const principal = admission && typeof admission === 'object' ? Reflect.get(admission, 'principal') : undefined;
  const identity = principal && typeof principal === 'object' ? Reflect.get(principal, 'identity') : undefined;
  const subject = identity && typeof identity === 'object' ? Reflect.get(identity, 'subject') : undefined;
  if (typeof subject !== 'string' || !subject) throw new Error('Deterministic IdentityProvider admission has no identity subject.');
  return `async (request, context) => {
  const notFound = () => new Response('Not found.', { status: 404, headers: { 'cache-control': 'no-store' } });
  if (!context?.approvals) return notFound();
  const { createApplicationApprovalRoutes } = await import('@archimancy/identity/server');
  const subject = ${JSON.stringify(subject)};
  const pages = createApplicationApprovalRoutes({ bindingSecret: context.approvalBindingSecret, session: async () => subject });
  return (await pages(request, context.approvals, context)) ?? notFound();
}`;
}

const applicationIdentityProviderDependencyOwner = Symbol('identityProviderDependencyOwner');

const applicationIdentityProviderDependencies =
  new WeakMap<object, ApplicationIdentityProviderDependencies>();

/** @internal Maintained profile helpers attach admission storage without dereferencing a provider-private placeholder. */
export function bindApplicationIdentityProviderDatabaseDependency<TProvider extends object>(
  provider: TProvider,
  database: ApplicationProviderBinding<ApplicationTransactionalDatabaseProvider>,
): TProvider {
  if (!isApplicationProviderBinding(database)
    || applicationProviderTokenName(applicationProviderBaseToken(database.token)) !== 'TransactionalDatabase') {
    throw new TypeError(
      'IdentityProvider database dependency requires an injected TransactionalDatabase binding.',
    );
  }
  applicationIdentityProviderDependencies.set(provider, { database });
  return provider;
}

export interface ApplicationIdentityProviderDatabaseDependency {
  readonly interface: 'TransactionalDatabase';
  readonly qualification?: ApplicationProviderQualification;
}

/**
 * Compiler-only dependency metadata for server-side identity admission. It is
 * deliberately kept out of serialized provider values so injected bindings
 * and token implementations never leak into the ApplicationGraph.
 */
export function applicationIdentityProviderDatabaseDependency(
  implementation: unknown,
): ApplicationIdentityProviderDatabaseDependency | undefined {
  const selection = applicationProviderSelectionFor<ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>>(
    implementation,
  );
  const candidates = selection
    ? [...Object.values(selection.cases), selection.default]
    : [implementation];
  const dependencies = candidates.map((candidate) =>
    candidate && typeof candidate === 'object'
      ? applicationIdentityProviderDependencies.get(
          Reflect.get(candidate, applicationIdentityProviderDependencyOwner) ?? candidate,
        )
      : undefined);
  const databases = dependencies.map((dependency) => dependency?.database);
  if (databases.every((database) => database === undefined)) return undefined;
  if (databases.some((database) => database === undefined)) {
    throw new Error(
      'Application profile IdentityProvider branches must declare the same TransactionalDatabase admission dependency.',
    );
  }
  const identities = databases.map((database) => {
    if (!database || !isApplicationProviderBinding(database)) {
      throw new Error(
        'IdentityProvider database dependency is not an injected provider binding.',
      );
    }
    const token = applicationProviderBaseToken(database.token);
    if (applicationProviderTokenName(token) !== 'TransactionalDatabase') {
      throw new Error(
        'IdentityProvider database dependency must reference TransactionalDatabase.',
      );
    }
    return {
      interface: 'TransactionalDatabase' as const,
      ...(applicationProviderQualificationFor(database.token)
        ? {
            qualification:
              applicationProviderQualificationFor(database.token)!,
          }
        : {}),
    };
  });
  const first = identities[0]!;
  if (
    identities.some(
      (identity) => JSON.stringify(identity) !== JSON.stringify(first),
    )
  ) {
    throw new Error(
      'Application profile IdentityProvider branches resolve different TransactionalDatabase admission dependencies.',
    );
  }
  return first;
}

export const OAuthAuthorizationServer: ApplicationOAuthAuthorizationServerProviderToken = applicationQualifiableProviderToken({
  name: 'OAuthAuthorizationServer',
  description: 'Provider-neutral OAuth authorization requests, consent, delegation, and token lifecycle.',
  contract: builtInProviderContract('OAuthAuthorizationServer', ['authorizationCode', 'exactConsentBinding', 'idempotentProviderDecision']),
  accepts: isApplicationOAuthAuthorizationServerProvider,
  from(name, decide, options) {
    if (!name.trim()) throw new Error('OAuthAuthorizationServer.from(name, ...) requires a non-empty provider name.');
    if (typeof decide !== 'function') throw new Error('OAuthAuthorizationServer.from(..., decide) requires a decision function.');
    if (options?.infrastructure) assertApplicationIdentityInfrastructure(options.infrastructure);
    if (options?.ready !== undefined && typeof options.ready !== 'function') throw new Error('OAuthAuthorizationServer.from({ ready }) must be a function.');
    const provider: ApplicationOAuthAuthorizationServerProvider = { kind: 'oauth-authorization-server', name, decide, ...(options?.infrastructure ? { infrastructure: options.infrastructure } : {}), ...(options?.ready ? { ready: options.ready } : {}) };
    return callbackProviderImplementation(OAuthAuthorizationServer, 'OAuthAuthorizationServer.from', 'oauth-authorization-server', provider, { name, ...(provider.infrastructure ? { infrastructure: provider.infrastructure } : {}) }, ownsApplicationIdentityStack(provider.infrastructure));
  },
});

export const Authorization: ApplicationAuthorizationProviderToken = applicationQualifiableProviderToken({
  name: 'Authorization',
  description: 'Provider-neutral policy and relationship decisions that assist application-owned authorization rules.',
  contract: builtInProviderContract('Authorization', ['versionedDecisions', 'policyAssistance', 'failClosed']),
  accepts: isApplicationAuthorizationProvider,
  from(decide, options) {
    if (options?.ready !== undefined && typeof options.ready !== 'function') throw new Error('Authorization.from({ ready }) must be a function.');
    const provider: ApplicationAuthorizationProvider = { kind: 'application-authorization', decide, ...(options?.ready ? { ready: options.ready } : {}) };
    return callbackProviderImplementation(Authorization, 'Authorization.from', 'authorization', provider, {}, false);
  },
});


/**
 * Declares a provider whose behavior is the caller's own decision callbacks. The
 * configuration digest binds the callback sources; the callbacks themselves
 * are serialized when the generated workload is lowered.
 */
function callbackProviderImplementation<TProvider extends ApplicationAuthorizationProvider | ApplicationOAuthAuthorizationServerProvider>(
  token: ApplicationProviderToken<TProvider>,
  constructorExport: string,
  family: string,
  provider: TProvider,
  configuration: object,
  ownsInfrastructure: boolean,
): ApplicationCapabilityImplementation<TProvider> {
  const callbacks = Object.fromEntries((['decide', 'ready'] as const).flatMap((property) => {
    const callback: unknown = Reflect.get(provider, property);
    return typeof callback === 'function' ? [[property, `sha256:${sha256Hex(String(callback))}`]] : [];
  }));
  return defineApplicationCapabilityImplementation(token, {
    provider: { package: '@archimancy/archimancy', export: constructorExport, version: '0.1.0' },
    configuration: applicationConfigurationValueForDigest({ kind: provider.kind, ...configuration, callbacks }),
    runtimeAdapter: '@archimancy/compiler',
    ...(ownsInfrastructure ? { deploymentContributor: '@archimancy/deployment-compiler/providers/ory-identity' } : {}),
    readiness: `archimancy.${family}.callback.readiness/v1alpha1`,
    // The decision callbacks run in the application process; only a provisioned identity stack is deployed.
    lifecycle: 'application',
    migration: `archimancy.${family}.callback.migration/v1alpha1`,
    maturity: 'experimental',
    evidence: [`${constructorExport}.conformance`],
    value: provider,
  });
}

function builtInProviderContract(providerInterface: string, guarantees: readonly string[]): ApplicationTypedProviderContract {
  return { apiVersion: 'archimancy.provider/v1alpha1', interface: providerInterface, version: 'v1alpha1', requirements: [], guarantees };
}

// typecast: provider registry names are literal public API keys used for app.provide(...) inference.
export const providers = { IndexStore, Search, TransactionalDatabase, AnalyticalDatabase, CounterStore, EventSource, EventLog, Secret, Queue, ObjectStorage, HttpExposure, Certificate, DnsPublication, CredentialStore, WorkflowEngine, WorkflowGateway, JobRuntime, ManagedModelStore, OperatorRuntime, Scheduler, CelldOperator, ActorRuntime, Observability, LakehouseDataset, LakehouseQuery, ApplicationHost, HarborInstallation, ContainerRegistry, IdentityProvider, OAuthAuthorizationServer, Authorization, StructuredGeneration } as const;

export function applicationTypedProviderContract(name: string | undefined): ApplicationTypedProviderContract | undefined {
  if (!name) return undefined;
  return Object.values(providers).find((token) => token.name === name)?.contract;
}

export const defaultApplicationEventLogProvider: ApplicationNatsJetStreamEventLogProvider = {
  kind: 'nats-jetstream',
  name: 'archimancy-events',
  provision: true,
  stream: 'ARCHIMANCY_EVENTS',
  subjectPrefix: 'archimancy',
  replicas: 1,
  storageSize: '8Gi',
};

export const defaultApplicationWorkflowEngineProvider: ApplicationHatchetWorkflowEngineProvider = {
  kind: 'hatchet',
  name: 'archimancy-hatchet',
  provision: true,
  chartVersion: '0.13.3',
  serverVersion: 'v0.94.10',
  mode: 'stack',
  tls: false,
  database: { provision: true, database: 'hatchet', instances: 1, storageSize: '8Gi' },
  dashboard: 'internal',
  admission: {
    replayWindowSeconds: 7 * 24 * 60 * 60,
    cleanupIntervalSeconds: 5 * 60,
    cleanupBatchSize: 1_000,
  },
  worker: { replicas: 1, taskSlots: 16, durableSlots: 16, gracefulShutdownSeconds: 30, healthPort: 8001, scaling: { mode: 'fixed' } },
};

export const defaultApplicationProviders: {
  readonly IndexStore: ApplicationValkeyIndexBackend;
  readonly Search: ApplicationPostgresSearchProvider;
  readonly TransactionalDatabase: ApplicationPostgresTransactionalDatabaseProvider;
  readonly CounterStore: ApplicationCounterStoreProvider;
  readonly EventSource: ApplicationEventSourceProvider;
  readonly Secret: ApplicationSecretProvider;
  readonly Queue: ApplicationQueueProvider;
  readonly ObjectStorage: ApplicationObjectStorageProvider;
  readonly HttpExposure: ApplicationIngressHttpExposureProvider;
  readonly Certificate: undefined;
  readonly DnsPublication: undefined;
  readonly CredentialStore: ApplicationCredentialStoreProvider;
  readonly WorkflowEngine: ApplicationWorkflowEngineProvider;
  readonly JobRuntime: ApplicationJobRuntimeProvider;
} = {
  IndexStore: { kind: 'valkey' },
  Search: {
    kind: 'postgres-search',
    database: { kind: 'postgres' },
    maximumCandidateRows: 100_000,
    capabilities: ['text', 'filters', 'sort', 'facets'],
  },
  TransactionalDatabase: { kind: 'postgres' },
  CounterStore: { kind: 'kubernetes-resource-counter', flushMs: 1000 },
  EventSource: { kind: 'kubernetes-watch', resyncSeconds: 300 },
  Secret: { kind: 'kubernetes-secret', defaultOwnership: 'external' },
  Queue: { kind: 'kubernetes-configmap-queue', maxDepth: 1000, maxMessageBytes: 65536 },
  ObjectStorage: { kind: 'kubernetes-configmap-objects', maxObjectBytes: 524288 },
  HttpExposure: { kind: 'ingress' },
  Certificate: undefined,
  DnsPublication: undefined,
  CredentialStore: { kind: 'kubernetes-secret-credentials', defaultOwnership: 'external' },
  WorkflowEngine: defaultApplicationWorkflowEngineProvider,
  JobRuntime: { kind: 'local-job-runtime', maximumConcurrency: 4, persistence: 'memory', resultRetentionSeconds: 86_400 },
};

export function isRivetWorkflowEngineProvider(value: unknown): value is ApplicationRivetWorkflowEngineProvider {
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Reflect.get(value, 'kind') !== 'rivet-workflows') return false;
    const pool = Reflect.get(value, 'pool');
    if (typeof pool !== 'string' || !/^[a-z0-9][a-z0-9-]{0,62}$/u.test(pool)) return false;
    const namespace = Reflect.get(value, 'namespace');
    if (namespace !== undefined && (typeof namespace !== 'string' || !/^[a-z0-9][a-z0-9-]{0,62}$/u.test(namespace))) return false;
    const admission = Reflect.get(value, 'admission');
    if (admission !== undefined && (!admission || typeof admission !== 'object' || Array.isArray(admission))) return false;
    applicationWorkflowAdmissionPolicy(admission);
    return true;
  } catch {
    return false;
  }
}

export function isApplicationWorkflowEngineProvider(value: unknown): value is ApplicationWorkflowEngineProvider {
  return isHatchetWorkflowEngineProvider(value) || isRivetWorkflowEngineProvider(value);
}

export function isHatchetWorkflowEngineProvider(value: unknown): value is ApplicationHatchetWorkflowEngineProvider {
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value) || Reflect.get(value, 'kind') !== 'hatchet') return false;
    applicationWorkflowAdmissionPolicy(Reflect.get(value, 'admission') as Partial<ApplicationWorkflowAdmissionPolicy> | undefined);
    const physical = Object.getOwnPropertyDescriptor(value, 'physical');
    if (physical) {
      if (!Object.hasOwn(physical, 'value') || !physical.enumerable || Reflect.get(value, 'provision') === false) return false;
      snapshotApplicationLocalHatchetPorts(physical.value);
    }
    const selection = applicationProviderSelectionFor<ApplicationWorkflowEngineProvider>(value);
    if (selection) {
      for (const provider of [...Object.values(selection.cases), selection.default]) {
        if (provider.kind === 'hatchet' && provider.workerTokenSecret !== undefined) {
          assertApplicationWorkflowEngineTokenSecretReference(provider.workerTokenSecret);
        }
      }
    } else {
      const workerTokenSecret = Reflect.get(value, 'workerTokenSecret');
      if (workerTokenSecret !== undefined) {
        assertApplicationWorkflowEngineTokenSecretReference(workerTokenSecret);
      }
    }
    return true;
  } catch {
    return false;
  }
}

export function isApplicationWorkflowGatewayProvider(value: unknown): value is ApplicationWorkflowGatewayProvider {
  const kind = value && typeof value === 'object' ? Reflect.get(value, 'kind') : undefined;
  return kind === 'local-workflow-gateway' || kind === 'kubernetes-workflow-gateway';
}

export function isApplicationJobRuntimeProvider(value: unknown): value is ApplicationJobRuntimeProvider {
  try {
    assertApplicationJobRuntimeProvider(value);
    return true;
  } catch {
    return false;
  }
}

export function isApplicationManagedModelStoreProvider(value: unknown): value is ApplicationManagedModelStoreProvider {
  if (!value || typeof value !== 'object') return false;
  const kind = Reflect.get(value, 'kind');
  if (kind === 'postgres-managed-model-store') {
    try {
      assertApplicationImplementationInput(
        Reflect.get(value, 'database'),
        TransactionalDatabase,
        'ManagedModelStore PostgreSQL database',
      );
      return true;
    } catch {
      return false;
    }
  }
  if (kind !== 'kubernetes-managed-model-store') return false;
  const cluster = Reflect.get(value, 'cluster');
  return Boolean(
    cluster
      && typeof cluster === 'object'
      && ['current-kubernetes-cluster', 'external-kubernetes-cluster'].includes(String(Reflect.get(cluster, 'kind'))),
  );
}

export function isApplicationOperatorRuntimeProvider(value: unknown): value is ApplicationOperatorRuntimeProvider {
  if (!value || typeof value !== 'object') return false;
  const kind = Reflect.get(value, 'kind');
  if (kind === 'distributed-operator-runtime') {
    try {
      assertApplicationImplementationInput(
        Reflect.get(value, 'database'),
        TransactionalDatabase,
        'OperatorRuntime distributed database',
      );
      assertApplicationImplementationInput(
        Reflect.get(value, 'scheduler'),
        Scheduler,
        'OperatorRuntime distributed scheduler',
      );
      const queue = Reflect.get(value, 'queue');
      if (queue !== undefined) {
        assertApplicationImplementationInput(queue, Queue, 'OperatorRuntime distributed queue');
      }
      return true;
    } catch {
      return false;
    }
  }
  if (kind !== 'kubernetes-operator-runtime') return false;
  const cluster = Reflect.get(value, 'cluster');
  return Boolean(
    cluster
      && typeof cluster === 'object'
      && ['current-kubernetes-cluster', 'external-kubernetes-cluster'].includes(String(Reflect.get(cluster, 'kind'))),
  );
}

function assertApplicationJobRuntimeProvider(value: unknown): asserts value is ApplicationJobRuntimeProvider {
  if (!value || typeof value !== 'object') {
    throw new TypeError('JobRuntime implementation must be an object.');
  }
  const kind = Reflect.get(value, 'kind');
  if (kind !== 'local-job-runtime' && kind !== 'kubernetes-job-runtime' && kind !== 'aws-job-runtime') {
    throw new TypeError('JobRuntime implementation must be created by JobRuntime.local(), .kubernetes(), or .aws().');
  }
  for (const field of ['maximumConcurrency', 'resultRetentionSeconds'] as const) {
    const candidate = Reflect.get(value, field);
    if (candidate !== undefined && (!Number.isSafeInteger(candidate) || Number(candidate) < 1)) {
      throw new TypeError(`JobRuntime ${field} must be a positive safe integer when provided.`);
    }
  }
  const maximumDuration = Reflect.get(value, 'maximumDuration');
  if (maximumDuration !== undefined && (typeof maximumDuration !== 'string' || !maximumDuration.trim())) {
    throw new TypeError('JobRuntime maximumDuration must be a non-empty duration when provided.');
  }
  const namespace = Reflect.get(value, 'namespace');
  if (namespace !== undefined && (typeof namespace !== 'string' || !namespace.trim())) {
    throw new TypeError('JobRuntime namespace must not be empty when provided.');
  }
  if (kind === 'aws-job-runtime') {
    const account = Reflect.get(value, 'account');
    if (!account || typeof account !== 'object' || Reflect.get(account, 'kind') !== 'aws-account') {
      throw new TypeError('JobRuntime.aws(...) requires a typed AWS account implementation.');
    }
  }
  if (kind === 'kubernetes-job-runtime') {
    const cluster = Reflect.get(value, 'cluster');
    if (!cluster || typeof cluster !== 'object' || !['current-kubernetes-cluster', 'external-kubernetes-cluster'].includes(String(Reflect.get(cluster, 'kind')))) {
      throw new TypeError('JobRuntime.kubernetes(...) requires KubernetesCluster.current() or KubernetesCluster.external(...).');
    }
  }
  if (kind === 'kubernetes-job-runtime' || kind === 'aws-job-runtime') {
    assertApplicationImplementationInput(Reflect.get(value, 'queue'), Queue, 'JobRuntime queue');
    assertApplicationImplementationInput(Reflect.get(value, 'executionHost'), FiniteExecutionHost, 'JobRuntime executionHost');
    assertApplicationImplementationInput(Reflect.get(value, 'results'), JobResultStore, 'JobRuntime results');
    assertApplicationImplementationInput(Reflect.get(value, 'scheduler'), Scheduler, 'JobRuntime scheduler');
    assertApplicationImplementationInput(Reflect.get(value, 'events'), EventLog, 'JobRuntime events');
  }
}

function assertApplicationImplementationInput(
  value: unknown,
  token: ApplicationProviderToken<object>,
  label: string,
): void {
  if (!value || typeof value !== 'object') {
    throw new TypeError(`${label} requires a typed capability implementation.`);
  }
  const metadata = applicationCapabilityImplementationMetadata(value);
  if (metadata && applicationProviderTokensMatch(metadata.token, token)) return;
  if (isApplicationProviderBinding(value) && applicationProviderTokensMatch(value.token, token)) return;
  throw new TypeError(`${label} requires a typed ${token.name} implementation or binding.`);
}

function requireProviderConfigString(
  value: ApplicationProviderConfigString,
  label: string,
): void {
  if (typeof value === 'string') {
    if (!value.trim()) throw new TypeError(`${label} must not be empty.`);
    return;
  }
  if (
    applicationProviderInstallationReference(value)
    || (
      isApplicationConfigurationBinding(value)
      && value.kind === 'config'
      && value.valueType === 'string'
    )
  ) return;
  throw new TypeError(
    `${label} requires a string literal, typed installation reference, or config.env(...) binding.`,
  );
}

function isApplicationProviderConfigString(value: unknown): value is ApplicationProviderConfigString {
  return typeof value === 'string'
    ? value.trim().length > 0
    : Boolean(
        applicationProviderInstallationReference(value)
        || (
          isApplicationConfigurationBinding(value)
          && value.kind === 'config'
          && value.valueType === 'string'
        ),
      );
}

function requireSecretConfigurationBinding(
  value: ApplicationSecretSourceBinding<unknown>,
  label: string,
): void {
  if (!isApplicationConfigurationBinding(value) || value.kind !== 'secret') {
    throw new TypeError(`${label} requires a secret.env(...) binding.`);
  }
}

function requireProviderConfigUrl(
  value: ApplicationProviderConfigUrl,
  label: string,
): void {
  if (typeof value === 'string') {
    if (!value.trim()) throw new TypeError(`${label} must not be empty.`);
    try {
      new URL(value);
    } catch {
      throw new TypeError(`${label} must be an absolute URL or config.env.url(...) binding.`);
    }
    return;
  }
  if (!isApplicationConfigurationBinding(value) || value.kind !== 'config' || value.valueType !== 'url') {
    throw new TypeError(`${label} requires an absolute URL or config.env.url(...) binding.`);
  }
}

function isApplicationProviderConfigUrl(value: unknown): value is ApplicationProviderConfigUrl {
  if (typeof value === 'string') {
    if (!value.trim()) return false;
    try {
      new URL(value);
      return true;
    } catch {
      return false;
    }
  }
  return Boolean(
    isApplicationConfigurationBinding(value)
    && value.kind === 'config'
    && value.valueType === 'url',
  );
}

export function applicationWorkflowAdmissionPolicy(
  value: Partial<ApplicationWorkflowAdmissionPolicy> | undefined,
): ApplicationWorkflowAdmissionPolicy {
  const policy = {
    replayWindowSeconds: 7 * 24 * 60 * 60,
    cleanupIntervalSeconds: 5 * 60,
    cleanupBatchSize: 1_000,
    ...value,
  };
  if (!Number.isSafeInteger(policy.replayWindowSeconds) || policy.replayWindowSeconds < 60) {
    throw new Error('Workflow admission replayWindowSeconds must be a safe integer of at least 60 seconds.');
  }
  if (!Number.isSafeInteger(policy.cleanupIntervalSeconds) || policy.cleanupIntervalSeconds < 10) {
    throw new Error('Workflow admission cleanupIntervalSeconds must be a safe integer of at least 10 seconds.');
  }
  if (!Number.isSafeInteger(policy.cleanupBatchSize) || policy.cleanupBatchSize < 1 || policy.cleanupBatchSize > 10_000) {
    throw new Error('Workflow admission cleanupBatchSize must be a safe integer between 1 and 10000.');
  }
  return Object.freeze(policy);
}

export function isApplicationSchedulerProvider(value: unknown): value is ApplicationSchedulerProvider {
  if (!value || typeof value !== 'object') return false;
  return [
    'local-scheduler',
    'kubernetes-cronjob-scheduler',
    'hatchet-scheduler',
    'rivet-scheduler',
    'eventbridge-scheduler',
    'postgres-scheduler',
  ].includes(String(Reflect.get(value, 'kind')));
}

export function isApplicationActorRuntimeProvider(value: unknown): value is ApplicationActorRuntimeProvider {
  if (!value || typeof value !== 'object') return false;
  const kind = Reflect.get(value, 'kind');
  if (kind === 'deterministic-local-actors') return true;
  if (kind === 'celld-actors') {
    const cluster = Reflect.get(value, 'cluster');
    const operator = Reflect.get(value, 'operator');
    let operatorValid = true;
    if (operator !== undefined) {
      try { assertApplicationImplementationInput(operator, CelldOperator, 'ActorRuntime.celld operator'); }
      catch { operatorValid = false; }
    }
    return Boolean(Reflect.get(value, 'stateStore') || cluster)
      && (cluster === undefined || Boolean(applicationKubernetesClusterProviderToken.accepts?.(cluster)))
      && operatorValid;
  }
  if (kind !== 'rivet-actors') return false;
  try {
    assertApplicationRivetActorRuntimeConnection(value as ApplicationRivetActorRuntimeProvider);
    return true;
  } catch {
    return false;
  }
}

const rivetLabel = /^[a-z0-9][a-z0-9-]{0,62}$/u;

function assertApplicationRivetActorRuntimeConnection(provider: ApplicationRivetActorRuntimeProvider): void {
  if (!rivetLabel.test(provider.namespace)) throw new Error('ActorRuntime.rivet(...) namespace must be a lowercase DNS-style label.');
  if (!rivetLabel.test(provider.pool)) throw new Error('ActorRuntime.rivet(...) pool must be a lowercase DNS-style label.');
  if (provider.endpoint === undefined) {
    // The application owns this engine and issues its admin token itself.
    if (provider.token !== undefined) throw new Error('ActorRuntime.rivet() without an endpoint owns its engine; pass a token only with an endpoint.');
    return;
  }
  let endpoint: URL;
  try { endpoint = new URL(provider.endpoint); } catch {
    throw new Error('ActorRuntime.rivet(...) endpoint must be an absolute URL.');
  }
  const host = endpoint.hostname.toLowerCase();
  const loopback = host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  const clusterInternal = /\.svc(?:\.cluster\.local)?$/u.test(host);
  if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error('ActorRuntime.rivet(...) endpoint must not embed credentials, a query or a fragment.');
  }
  if (endpoint.protocol !== 'https:' && !(endpoint.protocol === 'http:' && (loopback || clusterInternal))) {
    throw new Error('ActorRuntime.rivet(...) requires an HTTPS endpoint, or HTTP on a loopback or cluster-internal service address.');
  }
  if (provider.token === undefined) {
    if (!loopback) throw new Error('ActorRuntime.rivet(...) requires a token Secret for a non-loopback engine.');
  } else if (!isNamedSecretReference(provider.token.secret) || typeof provider.token.key !== 'string' || !provider.token.key.trim()) {
    throw new Error('ActorRuntime.rivet(...) token requires a named Secret and a non-empty key.');
  }
}

function isApplicationExternalCelldOperator(value: unknown): value is ApplicationExternalCelldOperator {
  if (!value || typeof value !== 'object' || Reflect.get(value, 'kind') !== 'external-celld-operator') return false;
  const cluster = Reflect.get(value, 'cluster');
  const crd = Reflect.get(value, 'crd');
  const deployment = Reflect.get(value, 'deployment');
  if (!applicationKubernetesClusterProviderToken.accepts?.(cluster)
    || !crd || typeof crd !== 'object'
    || Reflect.get(crd, 'name') !== 'celldfleets.celld.archimancy.io'
    || typeof Reflect.get(crd, 'uid') !== 'string' || !String(Reflect.get(crd, 'uid')).trim()
    || !deployment || typeof deployment !== 'object') return false;
  for (const field of ['namespace', 'name', 'uid', 'serviceAccountName'] as const) {
    const candidate = Reflect.get(deployment, field);
    if (typeof candidate !== 'string' || !candidate.trim()) return false;
  }
  const image = Reflect.get(deployment, 'image');
  const replicas = Reflect.get(deployment, 'replicas');
  return typeof image === 'string' && !/[\r\n]/u.test(image)
    && /^(?:sha256:[a-f0-9]{64}|\S+@sha256:[a-f0-9]{64})$/u.test(image)
    && typeof replicas === 'number' && Number.isSafeInteger(replicas) && replicas > 0;
}

export function isApplicationObservabilityProvider(value: unknown): value is ApplicationObservabilityProvider {
  if (!value || typeof value !== 'object') return false;
  const kind = Reflect.get(value, 'kind');
  const policy = Reflect.get(value, 'policy');
  const retention = Reflect.get(value, 'retention');
  if (!['disabled', 'local-otel', 'clickstack', 'cloudwatch', 'otlp'].includes(String(kind))
    || !policy || typeof policy !== 'object'
    || Reflect.get(policy, 'apiVersion') !== 'archimancy.telemetryPolicy/v1alpha1'
    || !retention || typeof retention !== 'object') return false;
  if (kind !== 'otlp') return true;
  try {
    assertApplicationOtlpObservabilityProvider(value as Parameters<typeof assertApplicationOtlpObservabilityProvider>[0]);
    return true;
  } catch {
    return false;
  }
}

function assertApplicationOtlpObservabilityProvider(value: {
  readonly endpoint?: unknown;
  readonly protocol?: unknown;
  readonly signals?: unknown;
  readonly authentication?: unknown;
  readonly tls?: unknown;
}): void {
  if (typeof value.endpoint !== 'string') {
    throw new Error('Observability.otlp(...) requires an absolute HTTP(S) endpoint.');
  }
  let endpoint: URL;
  try {
    endpoint = new URL(value.endpoint);
  } catch {
    throw new Error('Observability.otlp(...) requires an absolute HTTP(S) endpoint.');
  }
  if (!['http:', 'https:'].includes(endpoint.protocol) || endpoint.username || endpoint.password) {
    throw new Error('Observability.otlp(...) requires an absolute HTTP(S) endpoint without URL credentials.');
  }
  if (endpoint.protocol === 'http:' && !['localhost', '127.0.0.1', '::1'].includes(endpoint.hostname)) {
    throw new Error('Observability.otlp(...) requires HTTPS except for an explicit loopback collector.');
  }
  if (value.protocol !== undefined && value.protocol !== 'http/protobuf') {
    throw new Error('Observability.otlp(...) v0.8 supports only OTLP HTTP/protobuf.');
  }
  if (value.signals !== undefined) {
    if (!Array.isArray(value.signals) || value.signals.length === 0 || new Set(value.signals).size !== value.signals.length
      || value.signals.some((signal) => !['traces', 'metrics', 'logs'].includes(String(signal)))) {
      throw new Error('Observability.otlp(...) signals must be a non-empty unique subset of traces, metrics, and logs.');
    }
  }
  if (value.authentication !== undefined) {
    if (!value.authentication || typeof value.authentication !== 'object') {
      throw new Error('Observability.otlp(...) authentication must reference one Secret-backed header.');
    }
    const secret = Reflect.get(value.authentication, 'secret');
    const key = Reflect.get(value.authentication, 'key');
    const header = Reflect.get(value.authentication, 'header');
    if (!isNamedSecretReference(secret) || typeof key !== 'string' || !key.trim()
      || typeof header !== 'string' || !/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/u.test(header)) {
      throw new Error('Observability.otlp(...) authentication requires a named Secret, non-empty key, and valid HTTP header name.');
    }
  }
  if (value.tls !== undefined) {
    if (!value.tls || typeof value.tls !== 'object' || !['system', 'custom-ca'].includes(String(Reflect.get(value.tls, 'trust')))) {
      throw new Error('Observability.otlp(...) TLS trust must be system or custom-ca.');
    }
    if (Reflect.get(value.tls, 'trust') === 'custom-ca') {
      if (endpoint.protocol !== 'https:' || !isNamedSecretReference(Reflect.get(value.tls, 'certificateAuthority'))
        || typeof Reflect.get(value.tls, 'key') !== 'string' || !String(Reflect.get(value.tls, 'key')).trim()) {
        throw new Error('Observability.otlp(...) custom CA trust requires HTTPS and a named Secret/key reference.');
      }
      const serverName = Reflect.get(value.tls, 'serverName');
      if (serverName !== undefined && (typeof serverName !== 'string' || !serverName.trim())) {
        throw new Error('Observability.otlp(...) TLS serverName must not be empty.');
      }
    }
  }
}

function isNamedSecretReference(value: unknown): value is ApplicationResourceRef {
  return Boolean(value && typeof value === 'object'
    && Reflect.get(value, 'apiVersion') === 'v1'
    && Reflect.get(value, 'kind') === 'Secret'
    && typeof Reflect.get(value, 'name') === 'string'
    && String(Reflect.get(value, 'name')).trim());
}

/** Keep the WorkflowEngine token boundary Secret-only before it reaches graph or compiler lowering. */
export function assertApplicationWorkflowEngineTokenSecretReference(
  value: unknown,
): asserts value is ApplicationResourceRef {
  let apiVersion: unknown;
  let kind: unknown;
  let name: unknown;
  let namespace: unknown;
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error();
    apiVersion = Reflect.get(value, 'apiVersion');
    kind = Reflect.get(value, 'kind');
    name = Reflect.get(value, 'name');
    namespace = Reflect.get(value, 'namespace');
  } catch {
    throw new Error('WorkflowEngine.workerTokenSecret must reference a named Kubernetes Secret.');
  }
  try {
    const nameExpression = applicationTypeKroExpressionValue(name);
    const namespaceExpression = applicationTypeKroExpressionValue(namespace);
    const meaningful = (candidate: unknown, expression: string | undefined): boolean =>
      typeof candidate === 'string' ? candidate.trim().length > 0 : Boolean(expression?.trim());
    if (apiVersion !== 'v1'
      || kind !== 'Secret'
      || !meaningful(name, nameExpression)
      || (namespace !== undefined && !meaningful(namespace, namespaceExpression))) {
      throw new Error();
    }
  } catch {
    throw new Error('WorkflowEngine.workerTokenSecret must reference a named Kubernetes Secret.');
  }
}

export function isApplicationLakehouseDatasetProvider(value: unknown): value is ApplicationLakehouseDatasetProvider {
  if (!value || typeof value !== 'object') return false;
  const kind = Reflect.get(value, 'kind');
  return kind === 'duckdb-dataset'
    || (kind === 'object-storage-dataset'
      && isApplicationS3ObjectStorageProvider(Reflect.get(value, 'storage')))
    || (kind === 'iceberg-dataset'
      && isApplicationIcebergCatalogBinding(Reflect.get(value, 'catalog')))
    || (kind === 'qualified-lakehouse-provider-required'
      && typeof Reflect.get(value, 'reason') === 'string'
      && String(Reflect.get(value, 'reason')).trim().length > 0)
    || (kind === 's3-dataset'
      && ['bucket', 'region', 'catalog'].every((field) => isApplicationProviderConfigString(Reflect.get(value, field))));
}

export function isApplicationLakehouseQueryProvider(value: unknown): value is ApplicationLakehouseQueryProvider {
  if (!value || typeof value !== 'object') return false;
  const kind = Reflect.get(value, 'kind');
  return kind === 'duckdb-queries'
    || kind === 'object-storage-queries'
    || (kind === 'iceberg-queries'
      && (Reflect.get(value, 'catalog') === undefined || isApplicationIcebergCatalogBinding(Reflect.get(value, 'catalog'))))
    || (kind === 'qualified-lakehouse-provider-required'
      && typeof Reflect.get(value, 'reason') === 'string'
      && String(Reflect.get(value, 'reason')).trim().length > 0)
    || (kind === 'athena-queries'
      && ['workgroup', 'region', 'resultLocation'].every((field) => isApplicationProviderConfigString(Reflect.get(value, field))));
}

function isApplicationIcebergCatalogBinding(value: unknown): value is ApplicationIcebergCatalogBinding {
  if (!value || typeof value !== 'object') return false;
  const kind = Reflect.get(value, 'kind');
  if (kind === 's3-tables') {
    return ['tableBucketArn', 'region', 'namespace'].every((field) => isApplicationProviderConfigString(Reflect.get(value, field)));
  }
  if (kind === 'rest') {
    return isApplicationProviderConfigUrl(Reflect.get(value, 'uri'))
      && isApplicationProviderConfigString(Reflect.get(value, 'warehouse'))
      && isApplicationProviderConfigString(Reflect.get(value, 'namespace'));
  }
  return kind === 'local-directory';
}

export function isClickHouseAnalyticalDatabaseProvider(value: unknown): value is ApplicationClickHouseAnalyticalDatabaseProvider {
  return Boolean(value && typeof value === 'object' && Reflect.get(value, 'kind') === 'clickhouse');
}

export function isPostgresAnalyticalDatabaseProvider(value: unknown): value is ApplicationPostgresAnalyticalDatabaseProvider {
  return Boolean(
    value
    && typeof value === 'object'
    && Reflect.get(value, 'kind') === 'postgres-analytics'
    && typeof Reflect.get(value, 'schema') === 'string'
    && Reflect.get(value, 'schema').trim(),
  );
}

export function isApplicationSearchProvider(
  value: unknown,
): value is ApplicationSearchProvider {
  if (!value || typeof value !== 'object') return false;
  const kind = Reflect.get(value, 'kind');
  if (kind === 'postgres-search') {
    return Boolean(
      applicationTransactionalDatabaseImplementation(
        Reflect.get(value, 'database'),
      ),
    );
  }
  if (kind !== 'opensearch') return false;
  try {
    assertApplicationOpenSearchProvider(
      value as Omit<ApplicationOpenSearchProvider, 'kind'>,
    );
    return true;
  } catch {
    return false;
  }
}

export function applicationSearchProviderImplementation(
  value: unknown,
): ApplicationSearchProvider | undefined {
  if (isApplicationSearchProvider(value)) return value;
  if (isApplicationProviderBinding(value)) {
    if (isApplicationSearchProvider(value.implementation)) {
      return value.implementation;
    }
    const selected = applicationProviderSelectionFor<ApplicationSearchProvider>(
      value.implementation,
    );
    if (selected) return selected.default;
  }
  const selected = applicationProviderSelectionFor<ApplicationSearchProvider>(
    value,
  );
  return selected?.default;
}

function assertApplicationOpenSearchProvider(
  value: Omit<ApplicationOpenSearchProvider, 'kind'>,
): void {
  if (
    value.endpoint !== undefined
    && !applicationProviderRequiredString(value.endpoint)
  ) {
    throw new Error('Search OpenSearch endpoint must not be empty.');
  }
  if (value.topology) {
    if (
      !Number.isInteger(value.topology.nodes)
      || value.topology.nodes < (value.provision === false ? 1 : 3)
    ) {
      throw new Error(
        value.provision === false
          ? 'Search external OpenSearch topology.nodes must be a positive integer.'
          : 'Search managed OpenSearch topology.nodes must be at least three.',
      );
    }
    if (
      value.topology.roles !== undefined
      && value.topology.roles.length === 0
    ) {
      throw new Error(
        'Search OpenSearch topology.roles must not be empty when supplied.',
      );
    }
  }
  if (value.storage) {
    if (!value.storage.size.trim()) {
      throw new Error('Search OpenSearch storage.size must not be empty.');
    }
    if (
      value.storage.storageClassName !== undefined
      && !value.storage.storageClassName.trim()
    ) {
      throw new Error(
        'Search OpenSearch storage.storageClassName must not be empty when supplied.',
      );
    }
  }
  for (
    const [label, secret] of [
      ['adminCredentialsSecret', value.adminCredentialsSecret],
      ['dashboardCredentialsSecret', value.dashboardCredentialsSecret],
    ] as const
  ) {
    if (secret && !applicationProviderRequiredString(secret.name)) {
      throw new Error(
        `Search OpenSearch ${label} must reference a named Secret.`,
      );
    }
  }
  if (value.snapshots) {
    if (
      !value.snapshots.repository.trim()
      || !value.snapshots.bucket.trim()
      || !value.snapshots.credentialsSecret.name?.trim()
    ) {
      throw new Error(
        'Search OpenSearch snapshots require repository, bucket, and a named credentials Secret.',
      );
    }
  }
  if (
    value.tls?.source === 'secret'
    && (
      !value.tls.secretName.trim()
      || !value.tls.adminSecretName.trim()
      || value.tls.adminDn.length === 0
      || value.tls.adminDn.some((dn) => !dn.trim())
    )
  ) {
    throw new Error(
      'Search OpenSearch TLS source secret requires non-empty server/admin Secret names and admin DNs.',
    );
  }
  if (
    value.tls?.source === 'cert-manager'
    && (
      !value.tls.secretName.trim()
      || !value.tls.adminSecretName.trim()
      || !value.tls.issuerName.trim()
      || value.tls.adminDn.length === 0
      || value.tls.adminDn.some((dn) => !dn.trim())
      || value.tls.dnsNames.length === 0
      || value.tls.dnsNames.some((name) => !name.trim())
    )
  ) {
    throw new Error(
      'Search OpenSearch TLS source cert-manager requires non-empty server/admin Secret names, issuer, DNS names, and admin DNs.',
    );
  }
}

export function isApplicationAnalyticalDatabaseProvider(value: unknown): value is ApplicationAnalyticalDatabaseProvider {
  return isClickHouseAnalyticalDatabaseProvider(value)
    || isPostgresAnalyticalDatabaseProvider(value);
}

export function applicationAnalyticalDatabaseImplementation(value: unknown): ApplicationAnalyticalDatabaseProvider | undefined {
  if (isApplicationAnalyticalDatabaseProvider(value)) return value;
  const implementation = isApplicationProviderBinding(value)
    && applicationProviderTokensMatch(value.token, AnalyticalDatabase)
    ? value.implementation
    : value;
  if (isApplicationAnalyticalDatabaseProvider(implementation)) return implementation;
  if (
    isApplicationProviderSelection(implementation)
    && [
      ...Object.values(implementation.cases),
      implementation.default,
    ].every(isClickHouseAnalyticalDatabaseProvider)
  ) {
    return applicationSelectedClickHouseProvider(
      implementation as ApplicationProviderSelectionValue<ApplicationClickHouseAnalyticalDatabaseProvider>,
    );
  }
  if (
    isApplicationProviderSelection(implementation)
    && [
      ...Object.values(implementation.cases),
      implementation.default,
    ].every(isPostgresAnalyticalDatabaseProvider)
  ) {
    return applicationSelectedPostgresAnalyticsProvider(
      implementation as ApplicationProviderSelectionValue<ApplicationPostgresAnalyticalDatabaseProvider>,
    );
  }
  return undefined;
}

/**
 * Resolves the ClickHouse-capable portion of an analytical selection.
 *
 * A profile may use PostgreSQL for the starter analytical role and ClickHouse
 * for larger profiles. The TypeKro data-plane emitter still needs one
 * graph-safe ClickHouse declaration whose resources disappear in PostgreSQL
 * branches. Mapping those branches to an explicitly disabled ClickHouse value
 * preserves inactive-branch isolation without exposing profile conditionals to
 * every integration.
 */
export function applicationClickHouseAnalyticalDatabaseImplementation(
  value: unknown,
): ApplicationClickHouseAnalyticalDatabaseProvider | undefined {
  const concrete = applicationAnalyticalDatabaseImplementation(value);
  if (concrete && isClickHouseAnalyticalDatabaseProvider(concrete)) {
    return concrete;
  }
  const selection = applicationProviderSelectionFor<ApplicationAnalyticalDatabaseProvider>(
    value,
  );
  if (!selection) return undefined;
  const kubernetesSelection = {
    ...selection,
    cases: Object.fromEntries(
      Object.entries(selection.cases).map(([variant, candidate]) => [
        variant,
        applicationKubernetesAnalyticalDatabaseCandidate(candidate),
      ]),
    ),
    default: applicationKubernetesAnalyticalDatabaseCandidate(selection.default),
  } satisfies ApplicationProviderSelectionValue<unknown>;
  const candidates = [
    ...Object.values(kubernetesSelection.cases),
    kubernetesSelection.default,
  ];
  const clickHouse = candidates.find(isClickHouseAnalyticalDatabaseProvider);
  if (!clickHouse) return undefined;
  const disabled: ApplicationClickHouseAnalyticalDatabaseProvider = {
    ...clickHouse,
    kind: 'clickhouse',
    enabled: false,
    provision: false,
  };
  return applicationSelectedClickHouseProvider({
    ...kubernetesSelection,
    cases: Object.fromEntries(
      Object.entries(kubernetesSelection.cases).map(([variant, candidate]) => [
        variant,
        isClickHouseAnalyticalDatabaseProvider(candidate)
          ? candidate
          : disabled,
      ]),
    ),
    default: isClickHouseAnalyticalDatabaseProvider(kubernetesSelection.default)
      ? kubernetesSelection.default
      : disabled,
  });
}

function applicationKubernetesAnalyticalDatabaseCandidate(value: unknown): unknown {
  const targeted = applicationTargetProviderSelectionFor<ApplicationAnalyticalDatabaseProvider>(value);
  return targeted?.targets.kubernetes ?? value;
}

export function applicationWorkflowEngineImplementation(state: ApplicationProviderState): ApplicationWorkflowEngineProvider {
  const selected = state.providers.extensions?.['WorkflowEngine@v1alpha1'];
  if (isHatchetWorkflowEngineProvider(selected)) {
    return normalizedApplicationHatchetProvider(selected);
  }
  if (isRivetWorkflowEngineProvider(selected)) {
    return normalizedApplicationRivetWorkflowProvider(selected);
  }
  const selection = applicationProviderSelectionFor<ApplicationWorkflowEngineProvider>(selected);
  if (selection) {
    const hatchetSelection = narrowProviderSelection(selection, isHatchetWorkflowEngineProvider);
    if (hatchetSelection) {
      return applicationSelectedHatchetProvider(hatchetSelection);
    }
    const rivetSelection = narrowProviderSelection(selection, isRivetWorkflowEngineProvider);
    if (rivetSelection) {
      return applicationSelectedRivetWorkflowProvider(rivetSelection);
    }
    const branches = [...Object.values(selection.cases), selection.default];
    if (branches.every(isApplicationWorkflowEngineProvider)) {
      return normalizedApplicationWorkflowProvider(selection.default);
    }
  }
  if (selected !== undefined) {
    throw new Error('WorkflowEngine provider configuration must be a valid Hatchet or Rivet workflow provider or a valid profile selection.');
  }
  return defaultApplicationWorkflowEngineProvider;
}

export function defaultApplicationIndexBackend(state: ApplicationProviderState, options: ApplicationIndexBackendSelectionOptions, indexes: Readonly<Record<string, unknown>>): ApplicationIndexBackend | undefined {
  const provider = defaultApplicationIndexProvider(state);
  if ((options.cache?.length ?? 0) > 0 || (Object.keys(indexes).length > 0 && isValkeyIndexDefault(provider))) {
    return applicationIndexBackend(provider) ?? { kind: 'valkey' };
  }
  return undefined;
}

export function defaultApplicationIndexProvider(state: ApplicationProviderState): unknown {
  return state.providers.indexes ?? state.defaults.indexes;
}

export function applicationIndexBackend(value: unknown): ApplicationIndexBackend | undefined {
  if (value === 'valkey') {
    return { kind: 'valkey' };
  }
  if (value && typeof value === 'object' && Reflect.get(value, 'kind') === 'valkey') {
    // typecast: app.provide/defaults accept structurally typed provider values; this narrows the supported v0.2 IndexStore provider slice.
    return value as ApplicationIndexBackend;
  }
  const selection =
    applicationProviderSelectionFor<ApplicationIndexBackend | 'valkey'>(value);
  if (
    selection
    && [...Object.values(selection.cases), selection.default].every(
      isValkeyIndexDefault,
    )
  ) {
    const normalized: ApplicationProviderSelectionValue<ApplicationIndexBackend> = {
      ...selection,
      cases: Object.fromEntries(
        Object.entries(selection.cases).map(([variant, provider]) => [
          variant,
          provider === 'valkey' ? { kind: 'valkey' as const } : provider,
        ]),
      ),
      default:
        selection.default === 'valkey'
          ? { kind: 'valkey' }
          : selection.default,
    };
    return applicationSelectedValkeyIndexProvider(normalized);
  }
  return undefined;
}

export function isValkeyIndexDefault(value: unknown): boolean {
  return value === 'valkey' || Boolean(value && typeof value === 'object' && Reflect.get(value, 'kind') === 'valkey');
}

// typecast-boundary: provider tokens are identity-based and compared only after their public name and implementation contract are validated.
export function applyApplicationProvider<TImplementation>(state: ApplicationProviderState, token: ApplicationProviderToken<TImplementation>, implementation: TImplementation): void {
  if (isApplicationProviderBinding(implementation)) {
    const boundToken = applicationProviderBaseToken(implementation.token);
    if (!applicationProviderTokensMatch(boundToken, token)) {
      throw new Error(
        `app.provide(${applicationProviderTokenName(token)}, binding) received a binding for ${applicationProviderTokenName(implementation.token)}.`,
      );
    }
    applyApplicationProvider(
      state,
      token,
      implementation.implementation as TImplementation,
    );
    return;
  }
  if (isApplicationProviderSelection(implementation)) {
    const candidates = [...Object.values(implementation.cases), implementation.default];
    if (applicationProviderTokenName(token) === 'IndexStore') {
      if (candidates.some((candidate) => !isValkeyIndexDefault(candidate))) {
        throw new Error(
          'Application profile IndexStore branches must each satisfy the Valkey index provider contract.',
        );
      }
      state.providers.indexes = implementation;
      return;
    }
    if (applicationProviderTokenName(token) === 'Search') {
      if (candidates.some((candidate) => !isApplicationSearchProvider(candidate))) {
        throw new Error(
          'Application profile Search branches must each satisfy the search provider contract.',
        );
      }
      state.providers.search = implementation;
      return;
    }
    if (applicationProviderTokenName(token) === 'TransactionalDatabase') {
      if (candidates.some((candidate) => !isApplicationTransactionalDatabaseProvider(candidate))) {
        throw new Error('Application profile TransactionalDatabase branches must each satisfy the transactional database provider contract.');
      }
      state.providers.database = implementation;
      return;
    }
    if (applicationProviderTokenName(token) === 'AnalyticalDatabase') {
      if (candidates.some((candidate) => !isApplicationAnalyticalDatabaseProvider(candidate))) {
        throw new Error('Application profile AnalyticalDatabase branches must each satisfy the analytical database provider contract.');
      }
      state.providers.analytics = implementation;
      return;
    }
    if (applicationProviderTokenName(token) === 'EventLog') {
      if (candidates.some((candidate) => !isApplicationEventLogProvider(candidate))) {
        throw new Error('Application profile EventLog branches must each satisfy the event-log contract.');
      }
      state.providers.eventLogs = implementation;
      return;
    }
    if (applicationProviderTokenName(token) === 'ObjectStorage') {
      if (candidates.some((candidate) => !isApplicationObjectStorageProvider(candidate))) {
        throw new Error('Application profile ObjectStorage branches must each satisfy the object-storage contract.');
      }
      state.providers.objects = implementation;
      return;
    }
    if (applicationProviderTokenName(token) === 'HttpExposure') {
      if (candidates.some((candidate) => !isApplicationHttpExposureProvider(candidate))) {
        throw new Error('Application profile HttpExposure branches must each satisfy the HTTP exposure contract.');
      }
      state.providers.expose = implementation;
      return;
    }
    if (applicationProviderTokenName(token) === 'Certificate') {
      if (candidates.some((candidate) => !isApplicationCertificateProvider(candidate))) {
        throw new Error('Application profile Certificate branches must each satisfy the managed-certificate contract.');
      }
      state.providers.certificates = implementation;
      return;
    }
    if (applicationProviderTokenName(token) === 'DnsPublication') {
      if (candidates.some((candidate) => !isApplicationDnsPublicationProvider(candidate))) {
        throw new Error('Application profile DnsPublication branches must each satisfy the DNS-publication contract.');
      }
      state.providers.dns = implementation;
      return;
    }
    if (applicationProviderTokensMatch(token, WorkflowEngine)) {
      if (candidates.some((candidate) => !isApplicationWorkflowEngineProvider(candidate))) {
        throw new Error('Application profile WorkflowEngine branches must each satisfy the WorkflowEngine contract.');
      }
      if (!state.providers.extensions) state.providers.extensions = {};
      state.providers.extensions['WorkflowEngine@v1alpha1'] = implementation;
      return;
    }
    if (applicationProviderTokensMatch(token, WorkflowGateway)) {
      if (candidates.some((candidate) => !isApplicationWorkflowGatewayProvider(candidate))) {
        throw new Error('Application profile WorkflowGateway branches must each satisfy the WorkflowGateway contract.');
      }
      if (!state.providers.extensions) state.providers.extensions = {};
      state.providers.extensions['WorkflowGateway@v1alpha1'] = implementation;
      return;
    }
    if (applicationProviderTokensMatch(token, Scheduler)) {
      if (candidates.some((candidate) => !isApplicationSchedulerProvider(candidate))) {
        throw new Error('Application profile Scheduler branches must each satisfy the scheduler contract.');
      }
      if (!state.providers.extensions) state.providers.extensions = {};
      state.providers.extensions['Scheduler@v1alpha1'] = implementation;
      return;
    }
    if (applicationProviderTokensMatch(token, CelldOperator)) {
      if (candidates.some((candidate) => !isApplicationExternalCelldOperator(candidate))) {
        throw new Error('Application profile CelldOperator branches must declare exact external operator identities.');
      }
      if (!state.providers.extensions) state.providers.extensions = {};
      state.providers.extensions['CelldOperator@v1alpha1'] = implementation;
      return;
    }
    if (applicationProviderTokensMatch(token, ActorRuntime)) {
      if (candidates.some((candidate) => !isApplicationActorRuntimeProvider(candidate))) {
        throw new Error('Application profile ActorRuntime branches must each satisfy the durable actor provider contract.');
      }
      if (!state.providers.extensions) state.providers.extensions = {};
      state.providers.extensions['ActorRuntime@v1alpha1'] = implementation;
      return;
    }
    if (applicationProviderTokensMatch(token, Observability)) {
      if (candidates.some((candidate) => !isApplicationObservabilityProvider(candidate))) {
        throw new Error('Application profile Observability branches must each satisfy the OpenTelemetry provider contract.');
      }
      if (!state.providers.extensions) state.providers.extensions = {};
      state.providers.extensions['Observability@v1alpha1'] = implementation;
      return;
    }
    if (applicationProviderTokensMatch(token, IdentityProvider)) {
      if (candidates.some((candidate) => {
        if (isApplicationIdentityProvider(candidate)) return false;
        const runtime = applicationProviderPrivateRuntimeFor(candidate);
        return !runtime
          || !applicationProviderPrivateRuntimeMatches(runtime.token, token);
      })) {
        throw new Error(
          'Application profile IdentityProvider branches must each satisfy the identity provider contract.',
        );
      }
      if (!state.providers.extensions) state.providers.extensions = {};
      state.providers.extensions['IdentityProvider@v1alpha1'] = implementation;
      return;
    }
    if (applicationProviderTokensMatch(token, ContainerRegistry)) {
      if (candidates.some((candidate) => !isApplicationContainerRegistryProvider(candidate))) {
        throw new Error('app.selectProvider(...) ContainerRegistry branches must each be a valid registry provider.');
      }
      if (!state.providers.extensions) state.providers.extensions = {};
      state.providers.extensions['ContainerRegistry@v1alpha1'] = implementation;
      return;
    }
    if (applicationProviderTokensMatch(token, ApplicationHost)) {
      if (candidates.some((candidate) => !isApplicationHostProvider(candidate))) {
        throw new Error('Application profile ApplicationHost branches must each satisfy the application-host contract.');
      }
      if (!state.providers.extensions) state.providers.extensions = {};
      state.providers.extensions['ApplicationHost@v1alpha1'] = implementation;
      return;
    }
    if (applicationProviderTokensMatch(token, StructuredGeneration)) {
      if (candidates.some((candidate) => !isApplicationStructuredGenerationProvider(candidate))) {
        throw new Error('app.selectProvider(...) StructuredGeneration branches must each be StructuredGeneration.http(...) or .deterministic(...).');
      }
      if (!state.providers.extensions) state.providers.extensions = {};
      state.providers.extensions['StructuredGeneration@v1alpha1'] = implementation;
      return;
    }
    throw new Error(`Application profile provider selection is not yet supported for ${applicationProviderTokenName(token)}.`);
  }
  const privateRuntime = applicationProviderPrivateRuntimeFor(implementation);
  if (privateRuntime) {
    if (!applicationProviderPrivateRuntimeMatches(privateRuntime.token, token)) {
      throw new Error(
        `app.provide(${applicationProviderTokenName(token)}, ...) received private runtime construction for another capability or qualifier.`,
      );
    }
    throw new Error(
      `app.provide(${applicationProviderTokenName(token)}, ...) cannot bind a private runtime placeholder directly. Wrap it with defineApplicationCapabilityImplementation(...) and select it through app.profile(...).`,
    );
  }
  if (applicationProviderTokenName(token) === 'IndexStore') {
    if (!isValkeyIndexDefault(implementation)) {
      throw new Error('app.provide(IndexStore, ...) currently supports only the Valkey index backend provider slice. Use "valkey" or { kind: "valkey", ... } for v0.2.');
    }
    state.providers.indexes = implementation;
    return;
  }
  if (applicationProviderTokenName(token) === 'Search') {
    if (!isApplicationSearchProvider(implementation)) {
      throw new Error(
        'app.provide(Search, ...) requires Search.postgres(...), Search.openSearch(...), or Search.externalOpenSearch(...).',
      );
    }
    state.providers.search = implementation;
    return;
  }
  if (applicationProviderTokenName(token) === 'TransactionalDatabase') {
    if (!isApplicationTransactionalDatabaseProvider(implementation)) {
      throw new Error('app.provide(TransactionalDatabase, ...) requires Database.postgres(...), Database.postgres.local(...), Database.externalPostgres(...), or Database.auroraPostgres(...).');
    }
    state.providers.database = implementation;
    return;
  }
  if (applicationProviderTokenName(token) === 'HttpExposure') {
    if (!isApplicationHttpExposureProvider(implementation)) {
      throw new Error('app.provide(HttpExposure, ...) requires HttpExposure.ingress(...), .nodePort(...), or .aws(...).');
    }
    state.providers.expose = implementation;
    return;
  }
  if (applicationProviderTokenName(token) === 'Certificate') {
    if (!isApplicationCertificateProvider(implementation)) {
      throw new Error('app.provide(Certificate, ...) requires Certificate.certManager(...) or .acm(...).');
    }
    state.providers.certificates = implementation;
    return;
  }
  if (applicationProviderTokenName(token) === 'DnsPublication') {
    if (!isApplicationDnsPublicationProvider(implementation)) {
      throw new Error('app.provide(DnsPublication, ...) requires DnsPublication.externalDns(...) or .route53(...).');
    }
    state.providers.dns = implementation;
    return;
  }
  if (applicationProviderTokenName(token) === 'AnalyticalDatabase') {
    if (!isApplicationAnalyticalDatabaseProvider(implementation)) {
      throw new Error('app.provide(AnalyticalDatabase, ...) requires Analytics.postgres(...), Analytics.clickHouse(...), or Analytics.externalClickHouse(...).');
    }
    state.providers.analytics = implementation;
    return;
  }
  if (applicationProviderTokensMatch(token, WorkflowEngine)) {
    if (!isApplicationWorkflowEngineProvider(implementation)) {
      throw new Error('app.provide(WorkflowEngine, ...) requires WorkflowEngine.hatchet(...) or WorkflowEngine.rivet(...).');
    }
    if (!state.providers.extensions) state.providers.extensions = {};
    state.providers.extensions['WorkflowEngine@v1alpha1'] = implementation;
    return;
  }
  if (applicationProviderTokensMatch(token, WorkflowGateway)) {
    if (!isApplicationWorkflowGatewayProvider(implementation)) {
      throw new Error('app.provide(WorkflowGateway, ...) requires WorkflowGateway.local() or .kubernetes().');
    }
    if (!state.providers.extensions) state.providers.extensions = {};
    state.providers.extensions['WorkflowGateway@v1alpha1'] = implementation;
    return;
  }
  if (applicationProviderTokensMatch(token, JobRuntime)) {
    if (!isApplicationJobRuntimeProvider(implementation)) {
      throw new Error('app.provide(JobRuntime, ...) requires JobRuntime.local(), .kubernetes(), or .aws().');
    }
    if (!state.providers.extensions) state.providers.extensions = {};
    state.providers.extensions['JobRuntime@v1alpha1'] = implementation;
    return;
  }
  if (applicationProviderTokensMatch(token, ManagedModelStore)) {
    if (!isApplicationManagedModelStoreProvider(implementation)) {
      throw new Error('app.provide(ManagedModelStore, ...) requires ManagedModelStore.postgres(...) or .kubernetes(...).');
    }
    if (!state.providers.extensions) state.providers.extensions = {};
    state.providers.extensions['ManagedModelStore@v1alpha1'] = implementation;
    return;
  }
  if (applicationProviderTokensMatch(token, OperatorRuntime)) {
    if (!isApplicationOperatorRuntimeProvider(implementation)) {
      throw new Error('app.provide(OperatorRuntime, ...) requires OperatorRuntime.distributed(...) or .kubernetes(...).');
    }
    if (!state.providers.extensions) state.providers.extensions = {};
    state.providers.extensions['OperatorRuntime@v1alpha1'] = implementation;
    return;
  }
  if (applicationProviderTokensMatch(token, Scheduler)) {
    if (!isApplicationSchedulerProvider(implementation)) {
      throw new Error('app.provide(Scheduler, ...) requires Scheduler.local(), .cronJob(), .hatchet(), .rivet(), .eventBridge(), or .postgres().');
    }
    if (!state.providers.extensions) state.providers.extensions = {};
    state.providers.extensions['Scheduler@v1alpha1'] = implementation;
    return;
  }
  if (applicationProviderTokensMatch(token, CelldOperator)) {
    if (!isApplicationExternalCelldOperator(implementation)) {
      throw new Error('app.provide(CelldOperator, ...) requires CelldOperator.external(...).');
    }
    if (!state.providers.extensions) state.providers.extensions = {};
    state.providers.extensions['CelldOperator@v1alpha1'] = implementation;
    return;
  }
  if (applicationProviderTokensMatch(token, ActorRuntime)) {
    if (!isApplicationActorRuntimeProvider(implementation)) {
      throw new Error('app.provide(ActorRuntime, ...) requires ActorRuntime.local(), .celld(...), or .rivet(...).');
    }
    if (!state.providers.extensions) state.providers.extensions = {};
    state.providers.extensions['ActorRuntime@v1alpha1'] = implementation;
    return;
  }
  if (applicationProviderTokensMatch(token, Observability)) {
    if (!isApplicationObservabilityProvider(implementation)) {
      throw new Error('app.provide(Observability, ...) requires Observability.local(), .clickStack(...), .cloudWatch(...), or .otlp(...).');
    }
    if (!state.providers.extensions) state.providers.extensions = {};
    state.providers.extensions['Observability@v1alpha1'] = implementation;
    return;
  }
  if (applicationProviderTokensMatch(token, ApplicationHost)) {
    if (!isApplicationHostProvider(implementation)) {
      throw new Error('app.provide(ApplicationHost, ...) requires ApplicationHost.managed(...), .kubernetes(...), or .aws(...).');
    }
    if (!state.providers.extensions) state.providers.extensions = {};
    state.providers.extensions['ApplicationHost@v1alpha1'] = implementation;
    return;
  }
  if (applicationProviderTokensMatch(token, ContainerRegistry)) {
    if (!isApplicationContainerRegistryProvider(implementation)) {
      throw new Error('app.provide(ContainerRegistry, ...) requires ContainerRegistry.local(), .ecr(...), .oci(...), or .harbor(...).');
    }
    if (!state.providers.extensions) state.providers.extensions = {};
    state.providers.extensions['ContainerRegistry@v1alpha1'] = implementation;
    return;
  }
  if (applicationProviderTokensMatch(token, IdentityProvider)) {
    if (!isApplicationIdentityProvider(implementation)) {
      throw new Error('app.provide(IdentityProvider, ...) requires IdentityProvider.from(authenticate).');
    }
    if (!state.providers.extensions) state.providers.extensions = {};
    state.providers.extensions['IdentityProvider@v1alpha1'] = implementation;
    return;
  }
  if (applicationProviderTokensMatch(token, OAuthAuthorizationServer)) {
    if (!isApplicationOAuthAuthorizationServerProvider(implementation)) {
      throw new Error('app.provide(OAuthAuthorizationServer, ...) requires OAuthAuthorizationServer.from(name, decide).');
    }
    if (!state.providers.extensions) state.providers.extensions = {};
    state.providers.extensions['OAuthAuthorizationServer@v1alpha1'] = implementation;
    return;
  }
  if (applicationProviderTokensMatch(token, Authorization)) {
    if (!isApplicationAuthorizationProvider(implementation)) {
      throw new Error('app.provide(Authorization, ...) requires Authorization.from(decide).');
    }
    if (!state.providers.extensions) state.providers.extensions = {};
    state.providers.extensions['Authorization@v1alpha1'] = implementation;
    return;
  }
  if (applicationProviderTokensMatch(token, StructuredGeneration)) {
    if (!isApplicationStructuredGenerationProvider(implementation)) {
      throw new Error('app.provide(StructuredGeneration, ...) requires StructuredGeneration.http(...) or .deterministic(...).');
    }
    if (!state.providers.extensions) state.providers.extensions = {};
    state.providers.extensions['StructuredGeneration@v1alpha1'] = implementation;
    return;
  }
  const tokenName = applicationProviderTokenName(token);
  const field = applicationProviderStateField(tokenName);
  if (field && isSupportedDefaultProvider(tokenName, implementation)) {
    state.providers[field] = implementation;
    return;
  }
  if (applicationProviderInterface(tokenName) && Object.values(providers).some((candidate) => (candidate as unknown) === token)) {
    throw new Error(`app.provide(${tokenName}, ...) does not match the bounded v0.3 Kubernetes-native provider contract.`);
  }
  if (token.contract) {
    if (token.contract.interface !== token.name) throw new Error(`app.provide(${token.name}, ...) provider token contract interface does not match its public name.`);
    if (!token.accepts?.(implementation)) throw new Error(`app.provide(${token.name}, ...) does not satisfy versioned provider contract ${token.contract.interface}/${token.contract.version}.`);
    if (!state.providers.extensions) state.providers.extensions = {};
    state.providers.extensions[`${token.contract.interface}@${token.contract.version}`] = implementation;
    return;
  }
  if (applicationProviderInterface(tokenName)) {
    throw new Error(`app.provide(${tokenName}, ...) does not match the bounded v0.3 Kubernetes-native provider contract.`);
  }
  throw new Error(`app.provide(${tokenName}, ...) requires a versioned provider token created with defineApplicationProvider().`);
}


export type ApplicationProviderDeploymentTarget = 'local' | 'aws-local' | 'aws' | 'kubernetes';

/** Provider implementations selected only by deployment target, never by domain code. */
export interface ApplicationTargetProviderSelectionValue<TImplementation = unknown> {
  readonly kind: 'application-target-provider-selection';
  readonly targets: Readonly<Partial<Record<ApplicationProviderDeploymentTarget, TImplementation>>>;
}

export function isApplicationTargetProviderSelection(value: unknown): value is ApplicationTargetProviderSelectionValue {
  return Boolean(
    value
    && typeof value === 'object'
    && Reflect.get(value, 'kind') === 'application-target-provider-selection'
    && Reflect.get(value, 'targets')
    && typeof Reflect.get(value, 'targets') === 'object',
  );
}

export function applicationTargetProviderSelectionFor<TImplementation>(
  value: unknown,
): ApplicationTargetProviderSelectionValue<TImplementation> | undefined {
  if (!value || typeof value !== 'object') return undefined;
  if (isApplicationTargetProviderSelection(value)) return value as ApplicationTargetProviderSelectionValue<TImplementation>;
  if (Reflect.get(value, 'kind') === 'applicationProvider') {
    return applicationTargetProviderSelectionFor<TImplementation>(Reflect.get(value, 'implementation'));
  }
  return undefined;
}

export function isApplicationQualifiedProviderToken<TImplementation = unknown>(
  value: unknown,
): value is ApplicationQualifiedProviderToken<TImplementation> {
  return Boolean(
    value
    && (typeof value === 'object' || typeof value === 'function')
    && Reflect.get(value, 'kind') === 'applicationQualifiedProvider'
    && Reflect.get(value, 'base')
    && Reflect.get(value, 'qualification'),
  );
}

export function applicationProviderQualificationFor(
  value: unknown,
): ApplicationProviderQualification | undefined {
  if (isApplicationQualifiedProviderToken(value)) {
    return value.qualification;
  }
  if (
    value
    && (typeof value === 'object' || typeof value === 'function')
    && Reflect.get(value, 'kind') === 'applicationProvider'
  ) {
    const token = Reflect.get(value, 'token');
    return isApplicationQualifiedProviderToken(token)
      ? token.qualification
      : undefined;
  }
  return undefined;
}


export function applicationProviderSelectionSatisfies<TImplementation>(
  value: unknown,
  accepts: (implementation: unknown) => implementation is TImplementation,
): boolean {
  if (isApplicationTargetProviderSelection(value)) {
    const candidates = Object.values(value.targets);
    return candidates.length > 0 && candidates.every((candidate) =>
      accepts(candidate)
      || applicationProviderPrivateRuntimeFor(candidate) !== undefined
      || applicationProviderSelectionSatisfies(candidate, accepts));
  }
  if (!isApplicationProviderSelection(value)) return false;
  return [
    ...Object.values(value.cases),
    value.default,
  ].every((candidate) =>
    accepts(candidate)
    || applicationProviderPrivateRuntimeFor(candidate) !== undefined
    || applicationProviderSelectionSatisfies(candidate, accepts));
}

function applicationProviderStateField(tokenName: string | undefined): 'counters' | 'events' | 'eventLogs' | 'secrets' | 'queues' | 'objects' | 'credentials' | undefined {
  if (tokenName === 'CounterStore') return 'counters';
  if (tokenName === 'EventSource') return 'events';
  if (tokenName === 'EventLog') return 'eventLogs';
  if (tokenName === 'Secret') return 'secrets';
  if (tokenName === 'Queue') return 'queues';
  if (tokenName === 'ObjectStorage') return 'objects';
  if (tokenName === 'CredentialStore') return 'credentials';
  return undefined;
}

function isSupportedDefaultProvider(tokenName: string | undefined, implementation: unknown): boolean {
  const kind = implementation && typeof implementation === 'object' ? Reflect.get(implementation, 'kind') : undefined;
  return (tokenName === 'CounterStore' && kind === 'kubernetes-resource-counter')
    || (tokenName === 'EventSource' && kind === 'kubernetes-watch')
    || (tokenName === 'EventLog' && isApplicationEventLogProvider(implementation))
    || (tokenName === 'Secret' && kind === 'kubernetes-secret')
    || (tokenName === 'Queue' && kind === 'kubernetes-configmap-queue')
    || (tokenName === 'ObjectStorage' && (kind === 'kubernetes-configmap-objects' || kind === 's3'))
    || (tokenName === 'CredentialStore' && kind === 'kubernetes-secret-credentials');
}

export function isIngressHttpExposureProvider(value: unknown): value is ApplicationIngressHttpExposureProvider {
  return Boolean(value && typeof value === 'object' && Reflect.get(value, 'kind') === 'ingress');
}

export function isNodePortHttpExposureProvider(value: unknown): value is ApplicationNodePortHttpExposureProvider {
  return Boolean(
    value
    && typeof value === 'object'
    && Reflect.get(value, 'kind') === 'node-port'
    && typeof Reflect.get(value, 'host') === 'string'
    && applicationProviderNodePort(Reflect.get(value, 'nodePort')),
  );
}

export function isGatewayHttpExposureProvider(value: unknown): value is ApplicationGatewayHttpExposureProvider {
  if (!value || typeof value !== 'object' || Reflect.get(value, 'kind') !== 'gateway') return false;
  const gateway = Reflect.get(value, 'gateway');
  const hostnames = Reflect.get(value, 'hostnames');
  return Boolean(gateway && typeof gateway === 'object'
    && typeof Reflect.get(gateway, 'name') === 'string'
    && typeof Reflect.get(gateway, 'namespace') === 'string'
    && typeof Reflect.get(value, 'listener') === 'string'
    && Array.isArray(hostnames) && hostnames.every((hostname) => typeof hostname === 'string'));
}

export function isAwsHttpExposureProvider(value: unknown): value is ApplicationAwsHttpExposureProvider {
  return Boolean(
    value
    && typeof value === 'object'
    && Reflect.get(value, 'kind') === 'aws-http-exposure'
    && isApplicationAwsAccount(Reflect.get(value, 'account')),
  );
}

export function isLanHttpExposureProvider(value: unknown): value is ApplicationLanHttpExposureProvider {
  if (!value || typeof value !== 'object' || Reflect.get(value, 'kind') !== 'lan') return false;
  const port = Reflect.get(value, 'port');
  return typeof port === 'number' && Number.isInteger(port) && port >= 1 && port <= 65_535;
}

export function isApplicationHttpExposureProvider(value: unknown): value is ApplicationHttpExposureProvider {
  return isIngressHttpExposureProvider(value)
    || isNodePortHttpExposureProvider(value)
    || isAwsHttpExposureProvider(value)
    || isGatewayHttpExposureProvider(value)
    || isLanHttpExposureProvider(value);
}

function applicationProviderNodePort(value: unknown): boolean {
  return typeof value === 'number'
    ? Number.isInteger(value) && value >= 30_000 && value <= 32_767
    : applicationProviderInstallationReference(value);
}

function applicationProviderRequiredString(value: unknown): boolean {
  return typeof value === 'string'
    ? value.trim().length > 0
    : isApplicationProviderConfigString(value)
      || applicationTypeKroExpressionValue(value) !== undefined;
}

export function applicationHttpExposureImplementation(value: unknown): ApplicationHttpExposureProvider | undefined {
  if (isApplicationHttpExposureProvider(value)) return value;
  if (isApplicationProviderBinding(value) && value.token === HttpExposure
    && isApplicationHttpExposureProvider(value.implementation)) {
    return value.implementation;
  }
  return undefined;
}

export function isCertManagerCertificateProvider(value: unknown): value is ApplicationCertManagerCertificateProvider {
  const issuerRef = value && typeof value === 'object' ? Reflect.get(value, 'issuerRef') : undefined;
  return Boolean(
    value
    && typeof value === 'object'
    && Reflect.get(value, 'kind') === 'cert-manager'
    && issuerRef
    && typeof issuerRef === 'object'
    && applicationProviderStringOrInstallationReference(Reflect.get(issuerRef, 'name'))
    && (Reflect.get(issuerRef, 'kind') === 'Issuer' || Reflect.get(issuerRef, 'kind') === 'ClusterIssuer')
  );
}

export function isAcmCertificateProvider(value: unknown): value is ApplicationAcmCertificateProvider {
  return Boolean(
    value
    && typeof value === 'object'
    && Reflect.get(value, 'kind') === 'acm-certificate'
    && isApplicationAwsAccount(Reflect.get(value, 'account'))
    && isApplicationProviderConfigString(Reflect.get(value, 'domain')),
  );
}

export function isApplicationCertificateProvider(value: unknown): value is ApplicationCertificateProvider {
  return isCertManagerCertificateProvider(value) || isAcmCertificateProvider(value);
}

export function applicationCertificateImplementation(value: unknown): ApplicationCertificateProvider | undefined {
  if (isApplicationCertificateProvider(value)) return value;
  if (isApplicationProviderBinding(value) && value.token === Certificate && isApplicationCertificateProvider(value.implementation)) {
    return value.implementation;
  }
  return undefined;
}

export function isExternalDnsPublicationProvider(value: unknown): value is ApplicationExternalDnsPublicationProvider {
  return Boolean(value && typeof value === 'object' && Reflect.get(value, 'kind') === 'external-dns');
}

export function isRoute53DnsPublicationProvider(value: unknown): value is ApplicationRoute53DnsPublicationProvider {
  return Boolean(
    value
    && typeof value === 'object'
    && Reflect.get(value, 'kind') === 'route53-dns-publication'
    && isApplicationAwsAccount(Reflect.get(value, 'account'))
    && isApplicationProviderConfigString(Reflect.get(value, 'zone'))
    && isApplicationProviderConfigString(Reflect.get(value, 'hostname')),
  );
}

export function isApplicationDnsPublicationProvider(value: unknown): value is ApplicationDnsPublicationProvider {
  return isExternalDnsPublicationProvider(value) || isRoute53DnsPublicationProvider(value);
}

export function applicationDnsPublicationImplementation(value: unknown): ApplicationDnsPublicationProvider | undefined {
  if (isApplicationDnsPublicationProvider(value)) return value;
  if (isApplicationProviderBinding(value) && value.token === DnsPublication && isApplicationDnsPublicationProvider(value.implementation)) {
    return value.implementation;
  }
  return undefined;
}

export function isPostgresTransactionalDatabaseProvider(value: unknown): value is ApplicationPostgresTransactionalDatabaseProvider {
  return Boolean(value && typeof value === 'object' && Reflect.get(value, 'kind') === 'postgres');
}

export function isAuroraPostgresTransactionalDatabaseProvider(value: unknown): value is ApplicationAuroraPostgresTransactionalDatabaseProvider {
  if (!value || typeof value !== 'object' || Reflect.get(value, 'kind') !== 'aurora-postgresql') return false;
  const account = Reflect.get(value, 'account');
  return Boolean(account && typeof account === 'object' && Reflect.get(account, 'kind') === 'aws-account');
}

/**
 * @internal A database whose connection and migrations its provider owns, with no
 * cluster, secret or migration job: local PostgreSQL, and embedded PGlite in the
 * application's own process.
 */
export function isProviderOwnedPostgresProvider(provider: ApplicationTransactionalDatabaseProvider): provider is ApplicationLocalPostgresTransactionalDatabaseProvider | ApplicationPgliteTransactionalDatabaseProvider {
  return provider.kind === 'local-postgres' || provider.kind === 'pglite';
}

export function isLocalPostgresTransactionalDatabaseProvider(value: unknown): value is ApplicationLocalPostgresTransactionalDatabaseProvider {
  return Boolean(value && typeof value === 'object' && Reflect.get(value, 'kind') === 'local-postgres');
}

export function isPgliteTransactionalDatabaseProvider(value: unknown): value is ApplicationPgliteTransactionalDatabaseProvider {
  return Boolean(value && typeof value === 'object' && Reflect.get(value, 'kind') === 'pglite');
}

export function isApplicationTransactionalDatabaseProvider(value: unknown): value is ApplicationTransactionalDatabaseProvider {
  return isPostgresTransactionalDatabaseProvider(value)
    || isAuroraPostgresTransactionalDatabaseProvider(value)
    || isLocalPostgresTransactionalDatabaseProvider(value)
    || isPgliteTransactionalDatabaseProvider(value);
}

export function applicationTransactionalDatabaseImplementation(store: unknown): ApplicationTransactionalDatabaseProvider | undefined {
  if (isPostgresTransactionalDatabaseProvider(store)) {
    assertApplicationPostgresTransactionalDatabaseLifecycle(store);
    return store;
  }
  if (isAuroraPostgresTransactionalDatabaseProvider(store) || isLocalPostgresTransactionalDatabaseProvider(store) || isPgliteTransactionalDatabaseProvider(store)) return store;
  if (
    isApplicationProviderBinding(store)
    && applicationProviderTokensMatch(store.token, TransactionalDatabase)
  ) {
    if (isPostgresTransactionalDatabaseProvider(store.implementation)) {
      assertApplicationPostgresTransactionalDatabaseLifecycle(store.implementation);
      return store.implementation;
    }
    if (isAuroraPostgresTransactionalDatabaseProvider(store.implementation) || isLocalPostgresTransactionalDatabaseProvider(store.implementation) || isPgliteTransactionalDatabaseProvider(store.implementation)) {
      return store.implementation;
    }
    if (
      isApplicationProviderSelection(store.implementation)
      && [
        ...Object.values(store.implementation.cases),
        store.implementation.default,
      ].every(isPostgresTransactionalDatabaseProvider)
    ) {
      return applicationSelectedPostgresProvider(
        store.implementation as ApplicationProviderSelectionValue<ApplicationPostgresTransactionalDatabaseProvider>,
      );
    }
  }
  return undefined;
}

/** @internal Preserve profile selection until the chosen implementation is known. */
export function applicationTransactionalDatabaseSelection(
  store: unknown,
): ApplicationProviderSelectionValue<ApplicationTransactionalDatabaseProvider> | undefined {
  if (!isApplicationProviderBinding(store)
    || !applicationProviderTokensMatch(store.token, TransactionalDatabase)) return undefined;
  const profile = Reflect.get(store, 'profile');
  if (!profile || typeof profile !== 'object'
    || Reflect.get(profile, 'apiVersion') !== 'archimancy.assemblyProviderSelection/v1alpha1') return undefined;
  const selection = applicationProviderSelectionFor<ApplicationTransactionalDatabaseProvider>(store.implementation);
  if (!selection) return undefined;
  const branches = [...Object.values(selection.cases), selection.default];
  if (branches.length === 0 || !branches.every(isApplicationTransactionalDatabaseProvider)) return undefined;
  for (const branch of branches) {
    if (branch.kind === 'postgres') assertApplicationPostgresTransactionalDatabaseLifecycle(branch);
  }
  return selection;
}

function applicationProviderBaseToken(
  token: ApplicationProviderToken<unknown>,
): ApplicationProviderToken<unknown> {
  return token
    && typeof token === 'object'
    && Reflect.get(token, 'kind') === 'applicationQualifiedProvider'
    && Reflect.get(token, 'base')
    ? Reflect.get(token, 'base') as ApplicationProviderToken<unknown>
    : token;
}

/**
 * Provider tokens cross generated package and bundle boundaries. Compare their
 * versioned public contract rather than JavaScript object identity so a
 * workspace package and the generated application cannot fork one capability.
 */
function applicationProviderTokensMatch(
  left: ApplicationProviderToken<unknown>,
  right: ApplicationProviderToken<unknown>,
): boolean {
  const leftBase = applicationProviderBaseToken(left);
  const rightBase = applicationProviderBaseToken(right);
  const leftContract = leftBase.contract;
  const rightContract = rightBase.contract;
  return applicationProviderTokenName(leftBase)
      === applicationProviderTokenName(rightBase)
    && leftContract?.apiVersion === rightContract?.apiVersion
    && leftContract?.interface === rightContract?.interface
    && leftContract?.version === rightContract?.version
    && applicationProviderContractMembersMatch(
      leftContract?.requirements,
      rightContract?.requirements,
    )
    && applicationProviderContractMembersMatch(
      leftContract?.guarantees,
      rightContract?.guarantees,
    );
}

function applicationProviderContractMembersMatch(
  left: readonly string[] | undefined,
  right: readonly string[] | undefined,
): boolean {
  if (!left || !right) return left === right;
  if (left.length !== right.length) return false;
  const rightMembers = new Set(right);
  return left.every((member) => rightMembers.has(member));
}

function applicationSelectedPostgresProvider(
  selection: ApplicationProviderSelectionValue<ApplicationPostgresTransactionalDatabaseProvider>,
): ApplicationPostgresTransactionalDatabaseProvider {
  const normalizedSelection = {
    ...selection,
    cases: Object.fromEntries(
      Object.entries(selection.cases).map(([variant, provider]) => [
        variant,
        normalizedPostgresSelectionBranch(provider),
      ]),
    ),
    default: normalizedPostgresSelectionBranch(selection.default),
  };
  const fallback = normalizedSelection.default;
  const selected = {
    ...fallback,
    kind: 'postgres' as const,
    ...applicationSelectedProviderStringField(normalizedSelection, 'name'),
    ...applicationSelectedProviderStringField(normalizedSelection, 'clusterName'),
    ...applicationSelectedProviderStringField(normalizedSelection, 'namespace'),
    ...applicationSelectedProviderStringField(normalizedSelection, 'database'),
    ...applicationSelectedProviderStringField(normalizedSelection, 'connectionSecretKey'),
  };
  const connectionSecret = applicationSelectedProviderResourceReference(
    normalizedSelection,
    'connectionSecret',
  );
  const provider = {
    ...selected,
    ...(connectionSecret ? { connectionSecret } : {}),
  };
  Object.defineProperty(provider, applicationProviderSelectionMetadata, {
    value: selection,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  assertApplicationPostgresTransactionalDatabaseLifecycle(provider);
  return provider;
}

/**
 * Preserve the connection contract of each profile branch before fields are
 * combined into CEL selections. A Secret declared by only one branch must not
 * turn the managed branches' CloudNativePG-generated Secret into `null`.
 */
function normalizedPostgresSelectionBranch(
  provider: ApplicationPostgresTransactionalDatabaseProvider,
): ApplicationPostgresTransactionalDatabaseProvider {
  const clusterName = provider.clusterName ?? provider.name;
  if (provider.connectionSecret || !clusterName) {
    return {
      ...provider,
      connectionSecretKey: provider.connectionSecretKey ?? 'uri',
    };
  }
  return {
    ...provider,
    connectionSecret: {
      apiVersion: 'v1',
      kind: 'Secret',
      name: applicationTypeKroString(clusterName, '-app'),
      ...(provider.namespace ? { namespace: provider.namespace } : {}),
    },
    connectionSecretKey: provider.connectionSecretKey ?? 'uri',
  };
}

function applicationSelectedClickHouseProvider(
  selection: ApplicationProviderSelectionValue<ApplicationClickHouseAnalyticalDatabaseProvider>,
): ApplicationClickHouseAnalyticalDatabaseProvider {
  const normalizedSelection = {
    ...selection,
    cases: Object.fromEntries(
      Object.entries(selection.cases).map(([variant, provider]) => [
        variant,
        normalizedClickHouseSelectionBranch(provider),
      ]),
    ),
    default: normalizedClickHouseSelectionBranch(selection.default),
  };
  const fallback = normalizedSelection.default;
  const stringFields = [
    'name',
    'namespace',
    'version',
    'storageSize',
    'storageClassName',
    'endpoint',
    'database',
    'usernameKey',
    'passwordKey',
  ] as const;
  const selected = {
    ...fallback,
    kind: 'clickhouse' as const,
    ...Object.fromEntries(
      stringFields.flatMap((field) => {
        const value = applicationSelectedProviderValue(
          normalizedSelection,
          (provider) => provider[field],
        );
        return value === undefined ? [] : [[field, value]];
      }),
    ),
  } as ApplicationClickHouseAnalyticalDatabaseProvider;
  const enabled = applicationSelectedProviderValue(
    normalizedSelection,
    (provider) => provider.enabled,
  );
  const provision = applicationSelectedProviderValue(
    normalizedSelection,
    (provider) => provider.provision,
  );
  const credentialsSecret = applicationSelectedClickHouseResourceReference(
    normalizedSelection,
  );
  const provider: ApplicationClickHouseAnalyticalDatabaseProvider = {
    ...selected,
    ...(enabled === undefined ? {} : { enabled }),
    ...(provision === undefined ? {} : { provision }),
    ...(credentialsSecret ? { credentialsSecret } : {}),
  };
  Object.defineProperty(provider, applicationProviderSelectionMetadata, {
    value: selection,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return provider;
}

function normalizedClickHouseSelectionBranch(
  provider: ApplicationClickHouseAnalyticalDatabaseProvider,
): ApplicationClickHouseAnalyticalDatabaseProvider {
  const name = provider.name ?? 'archimancy-analytics';
  const namespace = provider.namespace ?? 'archimancy-analytics';
  return {
    ...provider,
    kind: 'clickhouse',
    enabled: provider.enabled ?? true,
    name,
    namespace,
    provision: provider.provision ?? true,
    version: provider.version ?? '25.12.5',
    storageSize: provider.storageSize ?? '10Gi',
    // Empty is Kubernetes' explicit "no storage class" spelling. It keeps
    // inactive profile branches CEL type-correct without selecting a cluster
    // default that the author did not request.
    storageClassName: provider.storageClassName ?? '',
    endpoint:
      provider.endpoint
      ?? applicationTypeKroString(
        'http://clickhouse-',
        name,
        '.',
        namespace,
        '.svc.cluster.local:8123',
      ),
    database: provider.database ?? 'default',
    usernameKey: provider.usernameKey ?? 'username',
    passwordKey: provider.passwordKey ?? 'password',
  };
}

function applicationSelectedPostgresAnalyticsProvider(
  selection: ApplicationProviderSelectionValue<ApplicationPostgresAnalyticalDatabaseProvider>,
): ApplicationPostgresAnalyticalDatabaseProvider {
  const fallback = selection.default;
  const providers = [
    ...Object.values(selection.cases),
    fallback,
  ];
  if (providers.some((provider) => provider.database !== fallback.database)) {
    throw new Error(
      'Profile-selected Analytics.postgres(...) branches must reuse one qualified TransactionalDatabase binding.',
    );
  }
  const schema = applicationSelectedProviderValue(
    selection,
    (provider) => provider.schema,
  );
  if (!schema) {
    throw new Error(
      'Profile-selected Analytics.postgres(...) requires one analytical schema in every branch.',
    );
  }
  const provider: ApplicationPostgresAnalyticalDatabaseProvider = {
    kind: 'postgres-analytics',
    database: fallback.database,
    schema,
  };
  Object.defineProperty(provider, applicationProviderSelectionMetadata, {
    value: selection,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return provider;
}

function applicationSelectedClickHouseResourceReference(
  selection: ApplicationProviderSelectionValue<ApplicationClickHouseAnalyticalDatabaseProvider>,
): ApplicationResourceRef | undefined {
  const references = [
    ...Object.values(selection.cases),
    selection.default,
  ].map((provider) => provider.credentialsSecret);
  if (references.every((reference) => reference === undefined)) return undefined;
  const value = <TKey extends keyof ApplicationResourceRef>(
    key: TKey,
  ): ApplicationResourceRef[TKey] | undefined =>
    applicationSelectedProviderValue(
      selection,
      (provider) => provider.credentialsSecret?.[key],
    ) as ApplicationResourceRef[TKey] | undefined;
  const apiVersion = value('apiVersion');
  const kind = value('kind');
  const name = value('name');
  const namespace = value('namespace');
  if (!apiVersion || !kind) return undefined;
  return {
    apiVersion,
    kind,
    ...(name ? { name } : {}),
    ...(namespace ? { namespace } : {}),
  };
}

function applicationSelectedProviderStringField(
  selection: ApplicationProviderSelectionValue<ApplicationPostgresTransactionalDatabaseProvider>,
  field:
    | 'name'
    | 'clusterName'
    | 'namespace'
    | 'database'
    | 'connectionSecretKey',
): Partial<Record<typeof field, string>> {
  const value = applicationSelectedProviderValue(
    selection,
    (provider) => provider[field],
  );
  return value === undefined ? {} : { [field]: value };
}

function applicationSelectedProviderResourceReference(
  selection: ApplicationProviderSelectionValue<ApplicationPostgresTransactionalDatabaseProvider>,
  field: 'connectionSecret',
): ApplicationResourceRef | undefined {
  const references = [
    ...Object.values(selection.cases),
    selection.default,
  ].map((provider) => provider[field]);
  if (references.every((reference) => reference === undefined)) return undefined;
  const value = <TKey extends keyof ApplicationResourceRef>(
    key: TKey,
  ): ApplicationResourceRef[TKey] | undefined =>
    applicationSelectedProviderValue(
      selection,
      (provider) => provider[field]?.[key],
    ) as ApplicationResourceRef[TKey] | undefined;
  const apiVersion = value('apiVersion');
  const kind = value('kind');
  const name = value('name');
  const namespace = value('namespace');
  if (!apiVersion || !kind) return undefined;
  return {
    apiVersion,
    kind,
    ...(name ? { name } : {}),
    ...(namespace ? { namespace } : {}),
  };
}

function applicationSelectedProviderValue<TProvider, TValue>(
  selection: ApplicationProviderSelectionValue<TProvider>,
  read: (provider: TProvider) => TValue | undefined,
): TValue | undefined {
  const branches = Object.entries(selection.cases).map(
    ([variant, provider]) => [variant, read(provider)] as const,
  );
  const fallback = read(selection.default);
  const values = [...branches.map(([, value]) => value), fallback];
  const omitAbsent = values.some((value) => value === undefined);
  const serialize = (value: TValue | undefined): string => {
    if (value === undefined) return 'omit()';
    const expression = applicationProviderSelectionValueExpression(value);
    // KRO types omit() as a map. dyn() widens a present scalar or structured
    // branch so a conditional field can remain well typed while preserving
    // JavaScript's distinction between an absent field and a null value.
    return omitAbsent ? `dyn(${expression})` : expression;
  };
  const serialized = values.map(serialize);
  if (serialized.every((value) => value === serialized[0])) return fallback;
  const expression = branches.reduceRight(
    (otherwise, [variant, value]) =>
      `(${selection.selector}) == ${JSON.stringify(variant)} ? (${serialize(value)}) : (${otherwise})`,
    serialize(fallback),
  );
  return Cel.expr<TValue>(expression) as TValue;
}

function applicationSelectedField<
  TProvider,
  TKey extends keyof TProvider,
>(
  selection: ApplicationProviderSelectionValue<TProvider>,
  field: TKey,
): Partial<Pick<TProvider, TKey>> {
  const value = applicationSelectedProviderValue(
    selection,
    (provider) => provider[field],
  );
  return value === undefined
    ? {}
    : { [field]: value } as Partial<Pick<TProvider, TKey>>;
}

function applicationSelectedValkeyIndexProvider(
  selection: ApplicationProviderSelectionValue<ApplicationIndexBackend>,
): ApplicationIndexBackend {
  return {
    kind: 'valkey',
    ...applicationSelectedField(selection, 'provisioner'),
    ...applicationSelectedField(selection, 'name'),
    ...applicationSelectedField(selection, 'namespace'),
    ...applicationSelectedField(selection, 'host'),
    ...applicationSelectedField(selection, 'port'),
    ...applicationSelectedField(selection, 'image'),
    ...applicationSelectedField(selection, 'provision'),
    ...applicationSelectedField(selection, 'operator'),
    ...applicationSelectedField(selection, 'topology'),
    ...applicationSelectedField(selection, 'authentication'),
    ...applicationSelectedField(selection, 'storage'),
    ...applicationSelectedField(selection, 'resources'),
    ...applicationSelectedField(selection, 'spec'),
  };
}

function applicationSelectedEventLogProvider(
  selection: ApplicationProviderSelectionValue<ApplicationEventLogProvider>,
): ApplicationEventLogProvider {
  const branches = [...Object.values(selection.cases), selection.default];
  const rivet = branches.filter((branch): branch is ApplicationRivetEventLogProvider => branch.kind === 'rivet-event-log');
  if (rivet.length) {
    // A Rivet stream has no installation fields to project per branch: every
    // branch must select the same stream, or the plan selector picks one.
    const [first] = rivet;
    if (rivet.length !== branches.length || !first
      || rivet.some(branch =>
        branch.stream !== first.stream
        || branch.pool !== first.pool
        || branch.retentionSeconds !== first.retentionSeconds
        || branch.shards !== first.shards
        || branch.drainLegacyStream !== first.drainLegacyStream
        || JSON.stringify(branch.lanes ?? null) !== JSON.stringify(first.lanes ?? null))) {
      throw new Error('Profile-selected EventLog branches cannot mix EventLog.rivet(...) with other EventLog providers or Rivet streams.');
    }
    return first;
  }
  // typecast: every branch was just checked to be a JetStream or Kinesis provider.
  return applicationSelectedBrokerEventLogProvider(selection as ApplicationProviderSelectionValue<ApplicationBrokerEventLogProvider>);
}

type ApplicationBrokerEventLogProvider = Exclude<ApplicationEventLogProvider, ApplicationRivetEventLogProvider>;

function applicationSelectedBrokerEventLogProvider(
  selection: ApplicationProviderSelectionValue<ApplicationBrokerEventLogProvider>,
): ApplicationEventLogProvider {
  const normalize = (
    provider: ApplicationBrokerEventLogProvider,
  ): ApplicationBrokerEventLogProvider => {
    const name = provider.name ?? 'archimancy-events';
    // Inactive external branches still participate in the KRO expression
    // graph. Give their non-authoritative installation fields concrete values
    // so omitted resources remain CEL type-correct without inventing external
    // ownership.
    const namespace =
      provider.namespace
      ?? selection.default.namespace
      ?? 'default';
    return {
      ...provider,
      name,
      namespace,
      provision: provider.provision ?? true,
      servers: provider.servers ?? [
        applicationTypeKroString(
          'nats://',
          name,
          namespace ? '.' : '',
          namespace,
          '.svc:4222',
        ),
      ],
      stream: provider.stream ?? 'ARCHIMANCY_EVENTS',
      subjectPrefix: provider.subjectPrefix ?? 'archimancy',
      replicas: provider.replicas ?? 1,
      authMode: provider.authMode ?? 'token',
      tokenKey: provider.tokenKey ?? 'token',
      userKey: provider.userKey ?? 'user',
      passwordKey: provider.passwordKey ?? 'password',
    };
  };
  const normalizedSelection: ApplicationProviderSelectionValue<ApplicationBrokerEventLogProvider> = {
    ...selection,
    cases: Object.fromEntries(
      Object.entries(selection.cases).map(([variant, provider]) => [
        variant,
        normalize(provider),
      ]),
    ),
    default: normalize(selection.default),
  };
  const servers = applicationSelectedArrayField(
    normalizedSelection,
    'servers',
  );
  const authoredServers = servers ?? normalizedSelection.default.servers;
  if (!Array.isArray(authoredServers) || authoredServers.length === 0) {
    throw new Error('Every profile-selected EventLog branch must declare a valid non-empty server array after normalization.');
  }
  const provider: ApplicationEventLogProvider = {
    kind: 'nats-jetstream',
    ...applicationSelectedField(normalizedSelection, 'name'),
    ...applicationSelectedField(normalizedSelection, 'namespace'),
    ...applicationSelectedField(normalizedSelection, 'provision'),
    // Equal-length compatibility selections retain their element-wise CEL
    // projection. Different-length assembly branches cannot be flattened
    // without losing order or inventing endpoints, so retain one complete
    // authored branch here; the implementation-plan selector replaces it with
    // the active branch before physical runtime lowering.
    servers: authoredServers as readonly ApplicationProviderConfigString[],
    ...applicationSelectedField(normalizedSelection, 'stream'),
    ...applicationSelectedField(normalizedSelection, 'subjectPrefix'),
    ...applicationSelectedField(normalizedSelection, 'replicas'),
    ...applicationSelectedField(normalizedSelection, 'storageSize'),
    ...applicationSelectedField(normalizedSelection, 'storageClassName'),
    ...applicationSelectedField(normalizedSelection, 'pvcRetentionPolicy'),
    ...applicationSelectedField(normalizedSelection, 'connectionSecret'),
    ...applicationSelectedField(normalizedSelection, 'authMode'),
    ...applicationSelectedField(normalizedSelection, 'credentialsKey'),
    ...applicationSelectedField(normalizedSelection, 'inboxPrefix'),
    ...applicationSelectedField(normalizedSelection, 'tokenKey'),
    ...applicationSelectedField(normalizedSelection, 'tenantId'),
    ...applicationSelectedField(normalizedSelection, 'userKey'),
    ...applicationSelectedField(normalizedSelection, 'passwordKey'),
  };
  Object.defineProperty(provider, applicationEventLogSelectionMetadata, {
    value: true,
  });
  return provider;
}

const applicationEventLogSelectionMetadata = Symbol.for(
  'Archimancy.ApplicationEventLogSelection',
);

export function applicationEventLogHasDeferredProfileSelection(
  provider: ApplicationEventLogProvider,
): boolean {
  return Reflect.get(provider, applicationEventLogSelectionMetadata) === true;
}

function applicationSelectedArrayField<
  TProvider,
  TKey extends keyof TProvider,
>(
  selection: ApplicationProviderSelectionValue<TProvider>,
  field: TKey,
): readonly unknown[] | undefined {
  const candidates = [...Object.values(selection.cases), selection.default];
  const values = candidates.map((provider) => provider[field]);
  if (values.every((value) => value === undefined)) return undefined;
  if (!values.every(Array.isArray)) return undefined;
  const arrays = values as readonly (readonly unknown[])[];
  const lengths = new Set(arrays.map((value) => value.length));
  if (lengths.size !== 1) return undefined;
  return Array.from({ length: arrays[0]?.length ?? 0 }, (_, index) =>
    applicationSelectedProviderValue(
      selection,
      (provider) => {
        const value = provider[field];
        return Array.isArray(value) ? value[index] : undefined;
      },
    ),
  );
}

function applicationSelectedS3ObjectStorageProvider(
  selection: ApplicationProviderSelectionValue<ApplicationS3ObjectStorageProvider>,
): ApplicationS3ObjectStorageProvider {
  const bucket = applicationSelectedProviderValue(
    selection,
    (provider) => provider.bucket,
  );
  const region = applicationSelectedProviderValue(
    selection,
    (provider) => provider.region,
  );
  if (bucket === undefined || region === undefined) {
    throw new Error(
      'Every profile-selected S3 ObjectStorage branch must declare bucket and region.',
    );
  }
  const credentialsSecret = applicationSelectedS3ResourceReference(selection);
  const provisioning = applicationSelectedS3Provisioning(selection);
  return {
    kind: 's3',
    bucket,
    region,
    ...applicationSelectedField(selection, 'enabled'),
    ...applicationSelectedField(selection, 'name'),
    ...applicationSelectedField(selection, 'prefix'),
    ...applicationSelectedField(selection, 'endpoint'),
    ...applicationSelectedField(selection, 'forcePathStyle'),
    ...(credentialsSecret ? { credentialsSecret } : {}),
    ...applicationSelectedField(selection, 'accessKeyIdKey'),
    ...applicationSelectedField(selection, 'secretAccessKeyKey'),
    ...applicationSelectedField(selection, 'sessionTokenKey'),
    ...applicationSelectedField(selection, 'ownership'),
    ...(provisioning ? { provisioning } : {}),
    ...applicationSelectedField(selection, 'publicBaseUrl'),
  };
}

function applicationSelectedS3ResourceReference(
  selection: ApplicationProviderSelectionValue<ApplicationS3ObjectStorageProvider>,
): ApplicationResourceRef | undefined {
  const references = [
    ...Object.values(selection.cases),
    selection.default,
  ].map((provider) => provider.credentialsSecret);
  if (references.every((reference) => reference === undefined)) return undefined;
  const value = <TKey extends keyof ApplicationResourceRef>(
    key: TKey,
  ): ApplicationResourceRef[TKey] | undefined =>
    applicationSelectedProviderValue(
      selection,
      (provider) => provider.credentialsSecret?.[key],
    ) as ApplicationResourceRef[TKey] | undefined;
  const apiVersion = value('apiVersion');
  const kind = value('kind');
  const name = value('name');
  const namespace = value('namespace');
  if (!apiVersion || !kind) return undefined;
  return {
    apiVersion,
    kind,
    ...(name ? { name } : {}),
    ...(namespace ? { namespace } : {}),
  };
}

function applicationSelectedS3Provisioning(
  selection: ApplicationProviderSelectionValue<ApplicationS3ObjectStorageProvider>,
): ApplicationS3ObjectStorageProvider['provisioning'] | undefined {
  const candidates = [
    ...Object.values(selection.cases),
    selection.default,
  ];
  if (candidates.every((provider) => provider.provisioning === undefined)) {
    return undefined;
  }
  const field = (name: string) =>
    applicationSelectedProviderValue(
      selection,
      (provider) => {
        const provisioning = provider.provisioning;
        if (!provisioning) return undefined;
        if (name === 'kind') {
          return provisioning.kind ?? 'object-bucket-claim';
        }
        return Reflect.get(provisioning, name);
      },
    );
  const provisioning = Object.fromEntries(
    [
      'kind',
      'enabled',
      'claimName',
      'storageClassName',
      'timeoutMs',
      'claimLifecycle',
      'name',
      'image',
      'storageSize',
      'platform',
    ]
      .map((name) => [name, field(name)] as const)
      .filter((entry) => entry[1] !== undefined),
  );
  // typecast: each concrete profile branch was validated by ObjectStorage.s3;
  // typecast: the selection record carries those discriminated fields through
  // typecast: TypeKro until the installation profile becomes concrete.
  return provisioning as ApplicationS3ObjectStorageProvider['provisioning'];
}

function narrowProviderSelection<TBase, TNarrow extends TBase>(
  selection: ApplicationProviderSelectionValue<TBase>,
  guard: (value: TBase) => value is TNarrow,
): ApplicationProviderSelectionValue<TNarrow> | undefined {
  if (!guard(selection.default)) return undefined;
  const narrowedCases: Record<string, TNarrow> = {};
  for (const [variant, branch] of Object.entries(selection.cases)) {
    if (!guard(branch)) return undefined;
    narrowedCases[variant] = branch;
  }
  return {
    ...selection,
    cases: narrowedCases,
    default: selection.default,
  };
}

function normalizedApplicationWorkflowProvider(
  provider: ApplicationWorkflowEngineProvider,
): ApplicationWorkflowEngineProvider {
  return provider.kind === 'rivet-workflows'
    ? normalizedApplicationRivetWorkflowProvider(provider)
    : normalizedApplicationHatchetProvider(provider);
}

function normalizedApplicationRivetWorkflowProvider(
  provider: ApplicationRivetWorkflowEngineProvider,
): ApplicationRivetWorkflowEngineProvider {
  return {
    ...provider,
    worker: {
      replicas: 1,
      taskSlots: 16,
      durableSlots: 16,
      gracefulShutdownSeconds: 30,
      healthPort: 8001,
      ...provider.worker,
    },
    admission: applicationWorkflowAdmissionPolicy(provider.admission),
  };
}

function applicationSelectedRivetWorkflowProvider(
  selection: ApplicationProviderSelectionValue<ApplicationRivetWorkflowEngineProvider>,
): ApplicationRivetWorkflowEngineProvider {
  const normalizedSelection: ApplicationProviderSelectionValue<ApplicationRivetWorkflowEngineProvider> = {
    ...selection,
    cases: Object.fromEntries(
      Object.entries(selection.cases).map(([variant, provider]) => [
        variant,
        normalizedApplicationRivetWorkflowProvider(provider),
      ]),
    ),
    default: normalizedApplicationRivetWorkflowProvider(selection.default),
  };
  const provider: ApplicationRivetWorkflowEngineProvider = {
    kind: 'rivet-workflows',
    pool: normalizedSelection.default.pool,
    ...applicationSelectedField(normalizedSelection, 'pool'),
    ...applicationSelectedField(normalizedSelection, 'namespace'),
    ...applicationSelectedField(normalizedSelection, 'admission'),
    ...applicationSelectedField(normalizedSelection, 'completedRunRetentionMs'),
    ...applicationSelectedField(normalizedSelection, 'destroyExpiredIdempotencyActors'),
    ...applicationSelectedField(normalizedSelection, 'worker'),
  };
  Object.defineProperty(provider, applicationProviderSelectionMetadata, {
    value: selection,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return provider;
}

function applicationSelectedHatchetProvider(
  selection: ApplicationProviderSelectionValue<ApplicationHatchetWorkflowEngineProvider>,
): ApplicationHatchetWorkflowEngineProvider {
  const normalizedSelection: ApplicationProviderSelectionValue<ApplicationHatchetWorkflowEngineProvider> = {
    ...selection,
    cases: Object.fromEntries(
      Object.entries(selection.cases).map(([variant, provider]) => [
        variant,
        normalizedApplicationHatchetProvider(provider),
      ]),
    ),
    default: normalizedApplicationHatchetProvider(selection.default),
  };
  const provider: ApplicationHatchetWorkflowEngineProvider = {
    kind: 'hatchet',
    ...applicationSelectedField(normalizedSelection, 'enabled'),
    ...applicationSelectedField(normalizedSelection, 'name'),
    ...applicationSelectedField(normalizedSelection, 'namespace'),
    ...applicationSelectedField(normalizedSelection, 'provision'),
    ...applicationSelectedField(normalizedSelection, 'chartVersion'),
    ...applicationSelectedField(normalizedSelection, 'serverVersion'),
    ...applicationSelectedField(normalizedSelection, 'mode'),
    ...applicationSelectedField(normalizedSelection, 'database'),
    ...applicationSelectedField(normalizedSelection, 'adminCredentialsSecret'),
    ...applicationSelectedWorkflowEngineResourceReference(normalizedSelection, 'workerTokenSecret'),
    ...applicationSelectedField(normalizedSelection, 'tokenKey'),
    ...applicationSelectedField(normalizedSelection, 'hostPort'),
    ...applicationSelectedField(normalizedSelection, 'apiUrl'),
    ...applicationSelectedField(normalizedSelection, 'tls'),
    ...applicationSelectedField(normalizedSelection, 'dashboard'),
    ...applicationSelectedField(normalizedSelection, 'admission'),
    ...applicationSelectedField(normalizedSelection, 'worker'),
  };
  Object.defineProperty(provider, applicationProviderSelectionMetadata, {
    value: selection,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return provider;
}

function applicationSelectedWorkflowEngineResourceReference(
  selection: ApplicationProviderSelectionValue<ApplicationHatchetWorkflowEngineProvider>,
  field: 'workerTokenSecret',
): Partial<Pick<ApplicationHatchetWorkflowEngineProvider, 'workerTokenSecret'>> {
  const references = [
    ...Object.values(selection.cases),
    selection.default,
  ].map((provider) => provider[field]);
  for (const reference of references) {
    if (reference !== undefined) {
      assertApplicationWorkflowEngineTokenSecretReference(reference);
    }
  }
  if (references.every((reference) => reference === undefined)) return {};
  const value = <TKey extends keyof ApplicationResourceRef>(
    key: TKey,
  ): ApplicationResourceRef[TKey] | undefined =>
    applicationSelectedProviderValue(
      selection,
      (provider) => provider[field]?.[key],
    ) as ApplicationResourceRef[TKey] | undefined;
  const apiVersion = value('apiVersion');
  const kind = value('kind');
  if (!apiVersion || !kind) {
    throw new Error(
      `Profile-selected WorkflowEngine ${field} requires apiVersion and kind in every branch.`,
    );
  }
  const name = value('name');
  const namespace = value('namespace');
  return {
    workerTokenSecret: {
      apiVersion,
      kind,
      ...(name ? { name } : {}),
      ...(namespace ? { namespace } : {}),
    },
  };
}

function normalizedApplicationHatchetProvider(
  provider: ApplicationHatchetWorkflowEngineProvider,
): ApplicationHatchetWorkflowEngineProvider {
  const scaling =
    provider.worker?.scaling
    ?? defaultApplicationWorkflowEngineProvider.worker?.scaling;
  const normalized = {
    ...defaultApplicationWorkflowEngineProvider,
    ...provider,
    database: {
      ...defaultApplicationWorkflowEngineProvider.database,
      ...provider.database,
    },
    worker: {
      ...defaultApplicationWorkflowEngineProvider.worker,
      ...provider.worker,
      ...(scaling ? { scaling } : {}),
    },
    admission: applicationWorkflowAdmissionPolicy(provider.admission),
  };
  const managedNamespace = normalized.provision === false
    ? undefined
    : normalized.namespace;
  return {
    ...normalized,
    ...(provider.hostPort
      ? { hostPort: provider.hostPort }
      : managedNamespace
        ? {
            hostPort: applicationTypeKroString(
              'hatchet-engine.',
              managedNamespace,
              '.svc:7070',
            ),
          }
        : {}),
    ...(provider.apiUrl
      ? { apiUrl: provider.apiUrl }
      : managedNamespace
        ? {
            apiUrl: applicationTypeKroString(
              'http://hatchet-api.',
              managedNamespace,
              '.svc:8080',
            ),
          }
        : {}),
  };
}

function applicationProviderSelectionValueExpression(value: unknown): string {
  const expression = applicationTypeKroExpressionValue(value);
  if (expression) return expression;
  if (value === undefined) {
    throw new Error(
      'Application provider selection must serialize absent branches with omit().',
    );
  }
  return JSON.stringify(value);
}

function assertApplicationPostgresTransactionalDatabaseLifecycle(provider: ApplicationPostgresTransactionalDatabaseProvider): void {
  if (provider.maxConnections !== undefined && !applicationTypeKroExpressionValue(provider.maxConnections)
    && (!Number.isSafeInteger(provider.maxConnections) || provider.maxConnections < 4 || provider.maxConnections > 262143)) {
    throw new Error('PostgreSQL maxConnections must be an integer between 4 and 262143.');
  }
  if (provider.maxConnections !== undefined && (provider.ownership === 'external' || provider.provision === false || provider.cluster)) {
    throw new Error('PostgreSQL maxConnections requires an owned provisioned database.');
  }
  if (provider.ownership !== undefined
    && !applicationTypeKroExpressionValue(provider.ownership)
    && !['application-graph', 'direct-provisioned', 'external'].includes(provider.ownership)) {
    throw new Error('TransactionalDatabase.postgres ownership must be application-graph, direct-provisioned, external, or a typed installation expression.');
  }
  if (provider.provision !== undefined
    && typeof provider.provision !== 'boolean'
    && !applicationTypeKroExpressionValue(provider.provision)) {
    throw new Error('TransactionalDatabase.postgres provision must be boolean or a typed installation expression.');
  }
  const ownership = provider.ownership ?? (provider.provision === false || provider.cluster ? 'external' : 'application-graph');
  if (ownership === 'direct-provisioned' && (provider.provision === false || provider.cluster)) {
    throw new Error('TransactionalDatabase.postgres({ ownership: "direct-provisioned" }) cannot disable provisioning or reference an external cluster.');
  }
  if (ownership === 'direct-provisioned' && !provider.lifecycle) {
    throw new Error('TransactionalDatabase.postgres({ ownership: "direct-provisioned" }) requires lifecycle.deletionPolicy to be declared explicitly.');
  }
  if (ownership === 'external' && provider.provision !== false && !provider.cluster) {
    throw new Error('TransactionalDatabase.postgres({ ownership: "external" }) requires provision: false or an explicit cluster reference.');
  }
  if (ownership === 'application-graph' && provider.lifecycle?.deletionPolicy === 'retain') {
    throw new Error('TransactionalDatabase.postgres graph ownership cannot retain the database after Application deletion. Use ownership: "direct-provisioned" or "external" for retained data.');
  }
  assertApplicationPostgresBackupPolicy(provider.backup);
}

function assertApplicationPostgresBackupPolicy(policy: ApplicationPostgresBackupPolicy | undefined): void {
  if (!policy) return;
  if (!applicationTypeKroExpressionValue(policy.schedule) && !policy.schedule.trim()) {
    throw new Error('TransactionalDatabase.postgres backup.schedule must be a non-empty six-field cron expression.');
  }
  if (!applicationTypeKroExpressionValue(policy.retentionPolicy) && !/^\d+[dwm]$/.test(policy.retentionPolicy)) {
    throw new Error('TransactionalDatabase.postgres backup.retentionPolicy must be a duration such as "7d" or "4w".');
  }
  if (policy.destination.kind === 's3') {
    if (!applicationTypeKroExpressionValue(policy.destination.destinationPath) && !/^s3:\/\/[A-Za-z0-9]/.test(policy.destination.destinationPath)) {
      throw new Error('TransactionalDatabase.postgres S3 backup.destinationPath must be an s3:// URL.');
    }
    const secretName = policy.destination.credentialsSecret.name;
    if (
      !applicationTypeKroExpressionValue(secretName)
      && (
        typeof secretName !== 'string'
        || !secretName.trim()
      )
    ) {
      throw new Error('TransactionalDatabase.postgres S3 backup credentialsSecret must reference a named Secret.');
    }
  }
}

/** One canonical CNPG spec for graph-owned and direct-prepared PostgreSQL. */
export function applicationPostgresClusterSpec(
  provider: ApplicationPostgresTransactionalDatabaseProvider,
  database: string,
): ApplicationPostgresClusterSpec {
  assertApplicationPostgresTransactionalDatabaseLifecycle(provider);
  const backup = provider.backup && provider.backup.enabled !== false
    ? applicationPostgresClusterBackupSpec(provider.backup)
    : undefined;
  return {
    instances: provider.instances ?? 1,
    ...(provider.maxConnections === undefined ? {} : { postgresql: { parameters: {
      max_connections: applicationTypeKroExpressionValue(provider.maxConnections)
        ? Cel.expr<string>(`string(${applicationProviderSelectionValueExpression(provider.maxConnections)})`) as string
        : String(provider.maxConnections),
    } } }),
    storage: {
      size: provider.storage?.size ?? '1Gi',
      ...(provider.storage?.storageClassName ? { storageClass: provider.storage.storageClassName } : {}),
    },
    ...(provider.resources ? { resources: provider.resources } : {}),
    bootstrap: { initdb: { database, owner: 'app' } },
    ...(backup ? { backup } : {}),
  };
}

function applicationPostgresClusterBackupSpec(policy: ApplicationPostgresBackupPolicy): NonNullable<ApplicationPostgresClusterSpec['backup']> {
  if (policy.destination.kind === 'volume-snapshot') {
    return {
      retentionPolicy: policy.retentionPolicy,
      target: policy.target ?? 'prefer-standby',
      volumeSnapshot: {
        ...(policy.destination.className ? { className: policy.destination.className } : {}),
        online: policy.destination.online ?? true,
      },
    };
  }
  const secretName = policy.destination.credentialsSecret.name;
  if (!secretName) throw new Error('TransactionalDatabase.postgres S3 backup credentialsSecret must reference a named Secret.');
  return {
    retentionPolicy: policy.retentionPolicy,
    target: policy.target ?? 'prefer-standby',
    barmanObjectStore: {
      destinationPath: policy.destination.destinationPath,
      ...(policy.destination.endpoint ? { endpointURL: policy.destination.endpoint } : {}),
      s3Credentials: {
        accessKeyId: { name: secretName, key: policy.destination.accessKeyIdKey ?? 'AWS_ACCESS_KEY_ID' },
        secretAccessKey: { name: secretName, key: policy.destination.secretAccessKeyKey ?? 'AWS_SECRET_ACCESS_KEY' },
        ...(policy.destination.regionKey ? { region: { name: secretName, key: policy.destination.regionKey } } : {}),
      },
      data: { compression: 'gzip', jobs: 2, immediateCheckpoint: true },
      wal: { compression: 'gzip', maxParallel: 2 },
    },
  };
}

export function applicationEventLogImplementation(value: unknown): ApplicationEventLogProvider | undefined {
  if (isApplicationEventLogProvider(value)) {
    // typecast: the provider kind discriminant narrows the supported JetStream EventLog provider.
    return value as ApplicationEventLogProvider;
  }
  if (
    isApplicationProviderBinding(value)
    && applicationProviderTokensMatch(value.token, EventLog)
  ) {
    return applicationEventLogImplementation(value.implementation);
  }
  const selection = applicationProviderSelectionFor<ApplicationEventLogProvider>(value);
  if (
    selection
    && [...Object.values(selection.cases), selection.default].every(
      isApplicationEventLogProvider,
    )
  ) return applicationSelectedEventLogProvider(selection);
  return undefined;
}

function isApplicationEventLogProvider(
  value: unknown,
): value is ApplicationEventLogProvider {
  if (!value || typeof value !== 'object') return false;
  const kind = String(Reflect.get(value, 'kind'));
  if (kind === 'rivet-event-log') {
    return typeof Reflect.get(value, 'stream') === 'string' && typeof Reflect.get(value, 'pool') === 'string'
      && Number.isSafeInteger(Reflect.get(value, 'retentionSeconds'));
  }
  if (!['nats-jetstream', 'kinesis'].includes(kind)) return false;
  const servers = Reflect.get(value, 'servers');
  return servers === undefined || applicationEventLogServersAreValid(servers);
}

function applicationEventLogServersAreValid(
  value: unknown,
): value is readonly ApplicationProviderConfigString[] {
  return Array.isArray(value)
    && value.length > 0
    && value.every(applicationEventLogServerIsValid);
}

function applicationEventLogServerIsValid(
  value: unknown,
): value is ApplicationProviderConfigString {
  if (typeof value === 'string') return value.trim().length > 0;
  if (!isApplicationConfigurationBinding(value)) {
    return applicationProviderInstallationReference(value);
  }
  if (
    value.kind !== 'config'
    || value.source !== 'environment'
    || value.valueType !== 'string'
    || value.required !== true
    || typeof value.reference !== 'string'
    || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(value.reference)
    || Object.hasOwn(value, 'default')
  ) return false;
  const kubernetes = value.kubernetes;
  if (kubernetes === undefined) return true;
  if (!kubernetes || typeof kubernetes !== 'object') return false;
  const source = Reflect.get(kubernetes, 'configMapKeyRef');
  if (!source || typeof source !== 'object') return false;
  const name = Reflect.get(source, 'name');
  const key = Reflect.get(source, 'key');
  const namespace = Reflect.get(source, 'namespace');
  return Boolean(
    typeof name === 'string'
    && /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/u.test(name)
    && typeof key === 'string'
    && /^[A-Za-z0-9_.-]+$/u.test(key)
    && (namespace === undefined
      || (typeof namespace === 'string'
        && /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/u.test(namespace))),
  );
}

function assertApplicationEventLogServers(
  value: unknown,
  label: string,
): asserts value is readonly ApplicationProviderConfigString[] | undefined {
  if (value === undefined) return;
  if (!Array.isArray(value) || value.length === 0) {
    throw new TypeError(`${label} must be a non-empty array when provided.`);
  }
  for (const [index, server] of value.entries()) {
    if (!applicationEventLogServersAreValid([server])) {
      throw new TypeError(`${label} entry ${index} requires a non-empty string literal, typed installation reference, or required config.env(...) binding.`);
    }
  }
}

export function applicationObjectStorageImplementation(
  value: unknown,
): ApplicationObjectStorageProvider | undefined {
  if (isApplicationObjectStorageProvider(value)) return value;
  if (
    isApplicationProviderBinding(value)
    && applicationProviderTokensMatch(value.token, ObjectStorage)
  ) {
    return applicationObjectStorageImplementation(value.implementation);
  }
  const selection =
    applicationProviderSelectionFor<ApplicationObjectStorageProvider>(value);
  if (!selection) return undefined;
  const candidates = [...Object.values(selection.cases), selection.default];
  if (candidates.every(isApplicationS3ObjectStorageProvider)) {
    return applicationSelectedS3ObjectStorageProvider(
      selection as ApplicationProviderSelectionValue<ApplicationS3ObjectStorageProvider>,
    );
  }
  if (candidates.every(isApplicationConfigMapObjectStorageProvider)) {
    const configMapSelection =
      selection as ApplicationProviderSelectionValue<ApplicationKubernetesConfigMapObjectStorageProvider>;
    return {
      kind: 'kubernetes-configmap-objects',
      ...applicationSelectedField(configMapSelection, 'maxObjectBytes'),
    };
  }
  return undefined;
}

function isApplicationProviderBinding(value: unknown): value is ApplicationProviderBinding<unknown> {
  const kind = value && typeof value === 'object' ? Reflect.get(value, 'kind') : undefined;
  return kind === 'applicationProvider' || kind === 'applicationHost';
}

export function applicationProviderTokenName(token: ApplicationProviderToken<unknown>): string {
  return token.name;
}

export function applicationProviderInterface(tokenName: string | undefined): ApplicationProviderInterfaceKind | undefined {
  if (tokenName === 'IndexStore' || tokenName === 'Search' || tokenName === 'TransactionalDatabase' || tokenName === 'AnalyticalDatabase' || tokenName === 'CounterStore' || tokenName === 'EventSource' || tokenName === 'EventLog' || tokenName === 'Secret' || tokenName === 'Queue' || tokenName === 'ObjectStorage' || tokenName === 'HttpExposure' || tokenName === 'Certificate' || tokenName === 'DnsPublication' || tokenName === 'CredentialStore' || tokenName === 'WorkflowEngine' || tokenName === 'WorkflowGateway' || tokenName === 'JobRuntime' || tokenName === 'Scheduler' || tokenName === 'CelldOperator' || tokenName === 'ActorRuntime' || tokenName === 'Observability' || tokenName === 'LakehouseDataset' || tokenName === 'LakehouseQuery' || tokenName === 'ApplicationHost' || tokenName === 'ContainerRegistry' || tokenName === 'IdentityProvider' || tokenName === 'OAuthAuthorizationServer' || tokenName === 'Authorization' || tokenName === 'StructuredGeneration') {
    return tokenName;
  }
  return undefined;
}

export function isApplicationIdentityProvider(value: unknown): value is ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult> {
  if (!value || typeof value !== 'object' || Reflect.get(value, 'kind') !== 'identity-provider' || typeof Reflect.get(value, 'authenticate') !== 'function') return false;
  if (Reflect.get(value, 'ready') !== undefined && typeof Reflect.get(value, 'ready') !== 'function') return false;
  if (Reflect.get(value, 'handle') !== undefined && typeof Reflect.get(value, 'handle') !== 'function') return false;
  const infrastructure = Reflect.get(value, 'infrastructure');
  if (infrastructure === undefined) return true;
  // Keep this guard self-contained. IdentityProvider.accepts is also the exact
  // validator for provider-private construction, where it is serialized into
  // a generated runtime without the authoring module's lexical scope.
  const typeKroExpression = (candidate: unknown): string | undefined => {
    if (typeof candidate === 'string' && candidate.startsWith('${') && candidate.endsWith('}')) {
      return candidate.slice(2, -1);
    }
    const schemaReference = typeof candidate === 'string'
      ? candidate.match(/^__KUBERNETES_REF___schema___([A-Za-z0-9_.]+)__$/)
      : undefined;
    if (schemaReference?.[1]) return `schema.${schemaReference[1]}`;
    if (!candidate || (typeof candidate !== 'object' && typeof candidate !== 'function')) return undefined;
    if (Reflect.get(candidate, Symbol.for('TypeKro.KubernetesRef')) === true) {
      const resourceId = Reflect.get(candidate, 'resourceId');
      const fieldPath = Reflect.get(candidate, 'fieldPath');
      if (resourceId === '__schema__' && typeof fieldPath === 'string') return `schema.${fieldPath}`;
      if (typeof resourceId === 'string' && typeof fieldPath === 'string') return `${resourceId}.${fieldPath}`;
    }
    const expression = Reflect.get(candidate, 'expression');
    return typeof expression === 'string' && (
      Reflect.get(candidate, Symbol.for('TypeKro.CelExpression')) === true
      || Object.keys(candidate).every((key) => key === 'expression' || key === '__isTemplate')
    ) ? expression : undefined;
  };
  const requiredString = (candidate: unknown): boolean => {
    if (typeof candidate === 'string') return candidate.trim().length > 0;
    if (typeKroExpression(candidate) !== undefined) return true;
    return Boolean(
      candidate
      && typeof candidate === 'object'
      && Reflect.get(candidate, 'apiVersion') === 'archimancy.configurationBinding/v1alpha1'
      && Reflect.get(candidate, 'kind') === 'config'
      && Reflect.get(candidate, 'valueType') === 'string',
    );
  };
  if (!infrastructure || typeof infrastructure !== 'object' || Reflect.get(infrastructure, 'kind') !== 'ory') return false;
  const stack = Reflect.get(infrastructure, 'stack');
  const spec = Reflect.get(infrastructure, 'spec');
  const deletionPolicy = Reflect.get(infrastructure, 'deletionPolicy');
  if (stack !== 'identity' && stack !== 'platform' && typeKroExpression(stack) === undefined) return false;
  const specName = spec && typeof spec === 'object' ? Reflect.get(spec, 'name') : undefined;
  const specNamespace = spec && typeof spec === 'object' ? Reflect.get(spec, 'namespace') : undefined;
  if (!spec || typeof spec !== 'object' || !requiredString(specName) || !requiredString(specNamespace)) return false;
  if (deletionPolicy !== 'retain' && deletionPolicy !== 'delete' && typeKroExpression(deletionPolicy) === undefined) return false;
  const timeoutMs = Reflect.get(infrastructure, 'timeoutMs');
  return timeoutMs === undefined || (Number.isInteger(timeoutMs) && Number(timeoutMs) >= 1_000);
}

export function isApplicationOAuthAuthorizationServerProvider(value: unknown): value is ApplicationOAuthAuthorizationServerProvider {
  const name = value && typeof value === 'object'
    ? Reflect.get(value, 'name')
    : undefined;
  if (!value || typeof value !== 'object' || Reflect.get(value, 'kind') !== 'oauth-authorization-server' || typeof name !== 'string' || !name.trim() || typeof Reflect.get(value, 'decide') !== 'function') return false;
  if (Reflect.get(value, 'ready') !== undefined && typeof Reflect.get(value, 'ready') !== 'function') return false;
  const infrastructure = Reflect.get(value, 'infrastructure');
  if (infrastructure === undefined) return true;
  try {
    assertApplicationIdentityInfrastructure(infrastructure);
    return true;
  } catch {
    return false;
  }
}

function assertApplicationIdentityInfrastructure(value: unknown): asserts value is ApplicationIdentityInfrastructure {
  if (!value || typeof value !== 'object' || Reflect.get(value, 'kind') !== 'ory') {
    throw new Error('IdentityProvider infrastructure currently supports the released TypeKro Ory integration.');
  }
  const stack = Reflect.get(value, 'stack');
  const spec = Reflect.get(value, 'spec');
  const deletionPolicy = Reflect.get(value, 'deletionPolicy');
  if (stack !== 'identity' && stack !== 'platform' && !applicationTypeKroExpressionValue(stack)) {
    throw new Error('Ory identity infrastructure stack must be identity or platform.');
  }
  const specName = spec && typeof spec === 'object' ? Reflect.get(spec, 'name') : undefined;
  const specNamespace = spec && typeof spec === 'object' ? Reflect.get(spec, 'namespace') : undefined;
  if (!spec || typeof spec !== 'object'
    || (!applicationProviderRequiredString(specName) && !applicationTypeKroExpressionValue(specName))
    || (!applicationProviderRequiredString(specNamespace) && !applicationTypeKroExpressionValue(specNamespace))) {
    throw new Error('Ory identity infrastructure requires a typed spec with non-empty name and namespace.');
  }
  if (deletionPolicy !== 'retain' && deletionPolicy !== 'delete' && !applicationTypeKroExpressionValue(deletionPolicy)) {
    throw new Error('Ory identity infrastructure requires an explicit retain or delete lifecycle.');
  }
  const timeoutMs = Reflect.get(value, 'timeoutMs');
  if (timeoutMs !== undefined && (!Number.isInteger(timeoutMs) || timeoutMs < 1_000)) {
    throw new Error('Ory identity infrastructure timeoutMs must be an integer of at least 1000ms.');
  }
}

export function isApplicationObjectStorageProvider(value: unknown): value is ApplicationObjectStorageProvider {
  if (!value || typeof value !== 'object') return false;
  if (Reflect.get(value, 'kind') === 'kubernetes-configmap-objects') return true;
  if (Reflect.get(value, 'kind') !== 's3') return false;
  const account = Reflect.get(value, 'account');
  if (account !== undefined) {
    const bucket = Reflect.get(value, 'bucket');
    return isApplicationAwsAccount(account)
      && isApplicationProviderConfigString(Reflect.get(value, 'region'))
      && (bucket === undefined || isApplicationProviderConfigString(bucket));
  }
  return applicationProviderRequiredString(Reflect.get(value, 'bucket'))
    && applicationProviderRequiredString(Reflect.get(value, 'region'));
}

function isApplicationS3ObjectStorageProvider(
  value: unknown,
): value is ApplicationS3ObjectStorageProvider {
  return Boolean(
    isApplicationObjectStorageProvider(value)
    && Reflect.get(value, 'kind') === 's3'
    && Reflect.get(value, 'account') === undefined,
  );
}

function isApplicationConfigMapObjectStorageProvider(
  value: unknown,
): value is ApplicationKubernetesConfigMapObjectStorageProvider {
  return Boolean(
    isApplicationObjectStorageProvider(value)
    && Reflect.get(value, 'kind') === 'kubernetes-configmap-objects',
  );
}

export function isApplicationAuthorizationProvider(value: unknown): value is ApplicationAuthorizationProvider {
  return Boolean(value && typeof value === 'object'
    && Reflect.get(value, 'kind') === 'application-authorization'
    && typeof Reflect.get(value, 'decide') === 'function'
    && (Reflect.get(value, 'ready') === undefined || typeof Reflect.get(value, 'ready') === 'function'));
}


export function isKubernetesApplicationHostProvider(value: unknown): value is ApplicationKubernetesHostProvider {
  return Boolean(value && typeof value === 'object' && Reflect.get(value, 'kind') === 'kubernetes-application-host');
}

export function isAwsApplicationHostProvider(value: unknown): value is ApplicationAwsHostProvider {
  return Boolean(
    value
    && typeof value === 'object'
    && Reflect.get(value, 'kind') === 'aws-application-host'
    && isApplicationAwsAccount(Reflect.get(value, 'account')),
  );
}

export function isApplicationHostProvider(value: unknown): value is ApplicationHostProvider {
  return Boolean(
    value
    && typeof value === 'object'
    && ['managed-application-host', 'kubernetes-application-host', 'aws-application-host'].includes(String(Reflect.get(value, 'kind'))),
  );
}

export function isApplicationContainerRegistryProvider(value: unknown): value is ApplicationContainerRegistryProvider {
  if (!value || typeof value !== 'object') return false;
  const kind = Reflect.get(value, 'kind');
  if (kind === 'orbstack-container-registry') return true;
  if (kind === 'ecr') {
    const account = Reflect.get(value, 'account');
    return Boolean(account && typeof account === 'object' && Reflect.get(account, 'kind') === 'aws-account');
  }
  const endpoint = Reflect.get(value, 'endpoint');
  if (!isApplicationContainerRegistryEndpoint(endpoint)) return false;
  if (kind === 'oci-container-registry') return true;
  if (
    kind !== 'harbor-container-registry'
    || !applicationProviderStringOrInstallationReference(Reflect.get(value, 'project'))
  ) return false;
  try {
    assertApplicationContainerRegistryCredentials(
      Reflect.get(value, 'pushCredentials') as ApplicationContainerRegistryCredentialSecret | undefined,
    );
    assertApplicationContainerRegistrySecret(
      Reflect.get(value, 'pullSecret') as ApplicationContainerRegistrySecretRef | undefined,
      'pullSecret',
    );
    const management = Reflect.get(value, 'management');
    if (management !== undefined) {
      if (!management || typeof management !== 'object') return false;
      assertApplicationHarborProjectManagement(management as ApplicationHarborProjectManagement);
    }
    return Boolean(Reflect.get(value, 'pushCredentials'));
  } catch {
    return false;
  }
}

function isApplicationHarborInstallation(value: unknown): value is ApplicationHarborInstallation {
  if (!value || typeof value !== 'object') return false;
  const kind = Reflect.get(value, 'kind');
  if (kind === 'typekro-harbor-installation') {
    const spec = Reflect.get(value, 'spec');
    if (!spec || typeof spec !== 'object') return false;
    const profile = Reflect.get(spec, 'profile');
    const exposure = Reflect.get(spec, 'exposure');
    const adminPasswordSecret = Reflect.get(spec, 'adminPasswordSecret');
    return (profile === 'production' || profile === 'local-development')
      && typeof Reflect.get(spec, 'name') === 'string' && Boolean((Reflect.get(spec, 'name') as string).trim())
      && exposure && typeof exposure === 'object'
      && isApplicationProviderConfigString(Reflect.get(exposure, 'externalUrl'))
      && adminPasswordSecret && typeof adminPasswordSecret === 'object'
      && typeof Reflect.get(adminPasswordSecret, 'name') === 'string'
      && Boolean((Reflect.get(adminPasswordSecret, 'name') as string).trim());
  }
  if (kind === 'external-harbor-installation') {
    try {
      const cluster = Reflect.get(value, 'cluster');
      if (cluster !== undefined && !applicationKubernetesClusterProviderToken.accepts?.(cluster)) return false;
      assertApplicationContainerRegistryEndpoint(Reflect.get(value, 'endpoint') as ApplicationContainerRegistryEndpoint);
      assertApplicationContainerRegistryCredentials(Reflect.get(value, 'adminCredentials') as ApplicationContainerRegistryCredentialSecret);
      return true;
    } catch { return false; }
  }
  return false;
}

function isApplicationContainerRegistryEndpoint(value: unknown): value is ApplicationContainerRegistryEndpoint {
  if (!value || typeof value !== 'object') return false;
  if (Reflect.get(value, 'kind') === 'origin') {
    const origin = Reflect.get(value, 'origin');
    const pullHost = Reflect.get(value, 'pullHost');
    if (pullHost !== undefined && !isApplicationProviderConfigString(pullHost)) return false;
    if (!isApplicationProviderConfigString(origin)) return false;
    if (typeof origin !== 'string') return true;
    try {
      canonicalApplicationContainerRegistryOrigin(origin);
      return true;
    } catch {
      return false;
    }
  }
  return Reflect.get(value, 'kind') === 'kubernetes-node-port'
    && typeof Reflect.get(value, 'namespace') === 'string'
    && Boolean((Reflect.get(value, 'namespace') as string).trim())
    && typeof Reflect.get(value, 'service') === 'string'
    && Boolean((Reflect.get(value, 'service') as string).trim())
    && Number.isInteger(Reflect.get(value, 'port'))
    && (Reflect.get(value, 'publishHost') === undefined
      || isApplicationProviderConfigString(Reflect.get(value, 'publishHost')))
    && (Reflect.get(value, 'pullHost') === undefined
      || isApplicationProviderConfigString(Reflect.get(value, 'pullHost')))
    && (Reflect.get(value, 'protocol') === 'http' || Reflect.get(value, 'protocol') === 'https');
}


function assertApplicationContainerRegistryEndpoint(endpoint: ApplicationContainerRegistryEndpoint): void {
  if (!isApplicationContainerRegistryEndpoint(endpoint)) {
    throw new Error('ContainerRegistry requires an origin string/configuration binding or a complete Kubernetes NodePort endpoint.');
  }
}

function assertApplicationContainerRegistryCredentials(credentials: ApplicationContainerRegistryCredentialSecret | undefined): void {
  if (!credentials) return;
  assertApplicationContainerRegistrySecret(credentials, 'pushCredentials');
  if (credentials.username !== undefined && credentials.usernameKey !== undefined) {
    throw new Error('ContainerRegistry pushCredentials must select either username or usernameKey, not both.');
  }
}

function assertApplicationContainerRegistrySecret(
  secret: ApplicationContainerRegistrySecretRef | undefined,
  field: string,
): asserts secret is ApplicationContainerRegistrySecretRef {
  if (
    secret?.apiVersion !== 'v1'
    || secret.kind !== 'Secret'
    || !applicationProviderStringOrInstallationReference(secret.name)
    || !applicationProviderStringOrInstallationReference(secret.namespace)
  ) {
    throw new Error(`ContainerRegistry ${field} must reference a named v1 Secret in an explicit namespace.`);
  }
}

function assertApplicationHarborProjectManagement(management: ApplicationHarborProjectManagement): void {
  assertApplicationContainerRegistryCredentials(management.adminCredentials);
  if (!applicationProviderStringOrInstallationReference(management.secretNamespace)) {
    throw new Error('ContainerRegistry.harbor management.secretNamespace must not be empty.');
  }
  for (const [field, value] of [
    ['pushRobotName', management.pushRobotName],
    ['pushSecretName', management.pushSecretName],
    ['pullRobotName', management.pullRobotName],
    ['pullSecretName', management.pullSecretName],
  ] as const) {
    if (value !== undefined && !applicationProviderStringOrInstallationReference(value)) {
      throw new Error(`ContainerRegistry.harbor management.${field} must be a non-empty value or typed installation reference.`);
    }
  }
  if (management.storageLimitBytes !== undefined && (!Number.isInteger(management.storageLimitBytes) || management.storageLimitBytes < 1)) {
    throw new Error('ContainerRegistry.harbor management.storageLimitBytes must be a positive integer.');
  }
  if (management.retention && (!Number.isInteger(management.retention.keepMostRecent) || management.retention.keepMostRecent < 1)) {
    throw new Error('ContainerRegistry.harbor management.retention.keepMostRecent must be a positive integer.');
  }
  if (management.projectLifecycle) {
    const deletionPolicy = management.projectLifecycle.deletionPolicy;
    if (
      deletionPolicy !== 'retain'
      && deletionPolicy !== 'delete'
      && !applicationProviderInstallationReference(deletionPolicy)
    ) {
      throw new Error('ContainerRegistry.harbor management.projectLifecycle.deletionPolicy must be retain, delete, or a typed installation reference.');
    }
    if (
      management.projectLifecycle.purgeRepositories !== undefined
      && typeof management.projectLifecycle.purgeRepositories !== 'boolean'
      && !applicationProviderBooleanOrInstallationReference(management.projectLifecycle.purgeRepositories)
    ) {
      throw new Error('ContainerRegistry.harbor management.projectLifecycle.purgeRepositories must be boolean or a typed installation reference.');
    }
    if (management.projectLifecycle.timeoutMs !== undefined && (!Number.isInteger(management.projectLifecycle.timeoutMs) || management.projectLifecycle.timeoutMs < 1_000)) {
      throw new Error('ContainerRegistry.harbor management.projectLifecycle.timeoutMs must be an integer of at least 1000 milliseconds.');
    }
  }
}

function assertExternalConfigString(value: unknown, label: string): void {
  if (typeof value === 'string' && value.trim()) return;
  if (
    isApplicationConfigurationBinding(value)
    && value.kind === 'config'
    && value.valueType === 'string'
  ) return;
  throw new Error(`${label} must be a non-empty string or config.env(...) binding.`);
}

function assertExternalConfigInteger(value: unknown, label: string): void {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 65_535) return;
  if (
    isApplicationConfigurationBinding(value)
    && value.kind === 'config'
    && value.valueType === 'integer'
  ) return;
  throw new Error(`${label} must be an integer from 1 through 65535 or config.env.integer(...) binding.`);
}

function assertExternalConfigUrl(value: unknown, label: string): void {
  if (typeof value === 'string') {
    try {
      const parsed = new URL(value);
      if (parsed.protocol === 'http:' || parsed.protocol === 'https:') return;
    } catch {
      // Fall through to the stable public diagnostic.
    }
  }
  if (
    isApplicationConfigurationBinding(value)
    && value.kind === 'config'
    && value.valueType === 'url'
  ) return;
  throw new Error(`${label} must be an absolute HTTP(S) URL or config.env.url(...) binding.`);
}

function assertExternalSecretBinding(
  value: unknown,
  label: string,
): asserts value is ApplicationSecretSourceBinding<unknown> {
  if (isApplicationConfigurationBinding(value) && value.kind === 'secret') return;
  throw new Error(`${label} must use secret.env(...); plaintext credentials are forbidden.`);
}

function externalProviderName(value: string | undefined, fallback: string): string {
  const name = value ?? fallback;
  if (
    name.length > 42
    || !/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/u.test(name)
  ) {
    throw new Error(
      `External provider name ${JSON.stringify(name)} must be a lowercase DNS label of at most 42 characters.`,
    );
  }
  return name;
}

function applicationProviderBooleanOrInstallationReference(value: unknown): boolean {
  if (typeof value === 'boolean') return true;
  if (applicationProviderSerializedInstallationReference(value)) return true;
  if (!value || (typeof value !== 'object' && typeof value !== 'function')) return false;
  if (Reflect.get(value, Symbol.for('TypeKro.KubernetesRef')) === true) {
    return Reflect.get(value, 'resourceId') === '__schema__' && typeof Reflect.get(value, 'fieldPath') === 'string';
  }
  return Reflect.get(value, Symbol.for('TypeKro.CelExpression')) === true
    && typeof Reflect.get(value, 'expression') === 'string'
    && (Reflect.get(value, 'expression') as string).startsWith('schema.spec.');
}

function applicationProviderNumberOrInstallationReference(value: unknown): boolean {
  if (typeof value === 'number' && Number.isFinite(value)) return true;
  if (applicationProviderSerializedInstallationReference(value)) return true;
  if (!value || (typeof value !== 'object' && typeof value !== 'function')) return false;
  if (Reflect.get(value, Symbol.for('TypeKro.KubernetesRef')) === true) {
    return Reflect.get(value, 'resourceId') === '__schema__' && typeof Reflect.get(value, 'fieldPath') === 'string';
  }
  return Reflect.get(value, Symbol.for('TypeKro.CelExpression')) === true
    && typeof Reflect.get(value, 'expression') === 'string'
    && (Reflect.get(value, 'expression') as string).startsWith('schema.spec.');
}

function applicationProviderStringOrInstallationReference(value: unknown): boolean {
  if (typeof value === 'string') return Boolean(value.trim());
  if (
    isApplicationConfigurationBinding(value)
    && value.kind === 'config'
    && value.valueType === 'string'
    && value.required
  ) return true;
  return applicationProviderInstallationReference(value);
}

function applicationProviderInstallationReference(value: unknown): boolean {
  if (applicationProviderSerializedInstallationReference(value)) return true;
  if (!value || (typeof value !== 'object' && typeof value !== 'function')) return false;
  if (Reflect.get(value, Symbol.for('TypeKro.KubernetesRef')) === true) {
    return Reflect.get(value, 'resourceId') === '__schema__' && typeof Reflect.get(value, 'fieldPath') === 'string';
  }
  return Reflect.get(value, Symbol.for('TypeKro.CelExpression')) === true
    && typeof Reflect.get(value, 'expression') === 'string'
    && (Reflect.get(value, 'expression') as string).startsWith('schema.spec.');
}

function applicationProviderSerializedInstallationReference(value: unknown): value is string {
  return typeof value === 'string' && /^\$\{schema\.spec(?:\.[A-Za-z_][A-Za-z0-9_]*)+\}$/.test(value);
}

export function applicationHostBinding(
  token: ApplicationHostProviderToken,
  implementation: ApplicationHostProvider,
  applicationName: string,
  defaultNamespace?: string,
): ApplicationHostBinding {
  const name = implementation.name ?? `${applicationName}-web`;
  const port = implementation.port ?? 3000;
  if (implementation.kind === 'aws-application-host') {
    return {
      kind: 'applicationHost',
      token,
      implementation,
      service: { name, port },
      placement: { kind: 'aws' },
      status: { state: 'pendingBuild', ready: false },
      image: { state: 'pendingBuild' },
      url: {},
    };
  }
  const namespace = implementation.namespace ?? defaultNamespace ?? 'default';
  return {
    kind: 'applicationHost',
    token,
    implementation,
    service: { name, namespace, port },
    placement: { kind: 'kubernetes', namespace },
    status: { state: 'pendingBuild', ready: false },
    image: { state: 'pendingBuild' },
    url: { internal: applicationTypeKroString('http://', name, '.', namespace, '.svc:', port) },
  };
}

export function applicationProviderImplementationName(implementation: unknown): string {
  if (typeof implementation === 'string') {
    return implementation;
  }
  const reflectedKind = implementation && typeof implementation === 'object' ? Reflect.get(implementation, 'kind') : undefined;
  if (typeof reflectedKind === 'string') {
    return reflectedKind;
  }
  return 'custom';
}
