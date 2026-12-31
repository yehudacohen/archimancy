// typecast-file-boundary: Maintained profile inputs are validated before provider-specific option records are assembled.
import {
  AI,
  AIBackend,
  type ApplicationAIDeterministicProvider,
  type ApplicationAIProvider,
  type ApplicationEnvoyAIGatewayProvider,
} from '@archimancy/ai';
import {
  ActorRuntime,
  type ApplicationActorRuntimeProvider,
  type ApplicationAssemblyProfileBuilder,
  AnalyticalDatabase,
  Analytics,
  AWS,
  type ApplicationCapabilityImplementation,
  type ApplicationProviderToken,
  type ApplicationDatabaseBindOptions,
  type ApplicationEventLogProvider,
  type ApplicationHatchetWorkflowEngineProvider,
  ApplicationHost,
  type ApplicationIcebergEngineBinding,
  type ApplicationIdentityAuthenticationResult,
  type ApplicationIdentityInfrastructure,
  type ApplicationIdentityProvider,
  type ApplicationJobRuntimeProvider,
  type ApplicationManagedHostProvider,
  type ApplicationLocalObservabilityProvider,
  type ApplicationObjectStorageProvider,
  type ApplicationObservabilityProvider,
  type ApplicationPostgresRlsPolicy,
  type ApplicationProcessorOptions,
  type ApplicationProfileFragment,
  type ApplicationProviderBinding,
  type ApplicationProviderConfigString,
  type ApplicationQualifiedProviderToken,
  type ApplicationRequestIdentityEvidence,
  type ApplicationSchedulerProvider,
  type ApplicationTransactionalDatabaseProvider,
  type ApplicationWorkflowEngineProvider,
  applicationTypeKroSerializedValue,
  applicationValueDefault,
  ContainerRegistry,
  Database,
  defineApplicationCapabilityImplementation,
  EventLog,
  FiniteExecutionHost,
  HttpExposure,
  IdentityProvider,
  JobResultStore,
  JobRuntime,
  type KubernetesApplicationBuilder,
  type KubernetesApplicationScope,
  KubernetesCluster,
  Lakehouse,
  LakehouseDataset,
  LakehouseQuery,
  module,
  ObjectStorage,
  Observability,
  postgres,
  Scheduler,
  Search,
  secret,
  TransactionalDatabase,
  trustedContext,
  WorkflowEngine,
  WorkflowGateway,
  applicationProviderPrivateRuntimeFor,
  bindApplicationIdentityProviderDatabaseDependency,
  resolveApplicationDatabaseBindingAccess,
} from '@archimancy/archimancy';
import {
  type ApplicationPaymentProvider,
  disabledPaymentProvider,
  LocalPayments,
  PaymentProvider,
} from '@archimancy/billing';
import { StripePayments } from '@archimancy/billing-stripe';
import {
  applicationCapabilityImplementationSource,
  canonicalJsonCompatibleV1Policy,
  canonicalJsonV1Value,
  type JsonValue,
} from '@archimancy/core';
import type { ApplicationEksProductBindings } from '@archimancy/deployment-contract';
import {
  type ApplicationNotificationDeliveryProvider,
  disabledNotificationDelivery,
  LocalNotificationDelivery,
  NotificationDelivery,
} from '@archimancy/notifications';
import { deliverApplicationNotification } from '@archimancy/notifications/runtime';
import { SmtpNotificationDelivery } from '@archimancy/notifications-smtp';
import {
  type ApplicationResearchEvidenceProvider,
  disabledResearchEvidence,
  LocalResearchEvidence,
  PostgresResearchEvidence,
  ResearchEvidence,
} from '@archimancy/research';
import { BoundedHttpSourceRetriever } from '@archimancy/web-retrieval-http';
import {
  type ApplicationSourceRetrieverProvider,
  type ApplicationWebSearchProvider,
  disabledSourceRetriever,
  disabledWebSearchProvider,
  LocalSourceRetriever,
  LocalWebSearch,
  SourceRetriever,
  WebSearch,
} from '@archimancy/web-search';
import { SearxngWebSearch } from '@archimancy/web-search-searxng';
import { type } from 'arktype';

export interface AgenticExternalDatabase {
  readonly clusterName: string;
  readonly namespace: string;
  readonly database: string;
  readonly connectionSecretName: string;
  readonly connectionSecretKey?: string;
}

export interface AgenticExternalAnalytics {
  readonly endpoint: string;
  readonly database?: string;
  readonly credentialsSecretName?: string;
}

export interface AgenticExternalEvents {
  readonly server: string;
  readonly stream?: string;
  readonly subjectPrefix?: string;
  readonly connectionSecretName?: string;
}

export interface AgenticExternalObjects {
  readonly endpoint: string;
  readonly bucket: string;
  readonly region: string;
  readonly credentialsSecretName: string;
  readonly forcePathStyle?: boolean;
}

type AgenticRivetWorkflowOptions = {
  readonly actorRuntime?: ReturnType<typeof ActorRuntime.rivet>;
  readonly pool?: string;
  readonly completedRunRetentionMs?: number | false;
  readonly destroyExpiredIdempotencyActors?: boolean;
};

const rivetRetentionFields = (options?: Pick<AgenticRivetWorkflowOptions, 'completedRunRetentionMs' | 'destroyExpiredIdempotencyActors'>) => ({
  ...(options?.completedRunRetentionMs !== undefined ? { completedRunRetentionMs: options.completedRunRetentionMs } : {}),
  ...(options?.destroyExpiredIdempotencyActors !== undefined ? { destroyExpiredIdempotencyActors: options.destroyExpiredIdempotencyActors } : {}),
});

export type AgenticExternalWorkflows =
  | {
      readonly kind?: 'hatchet';
      /** Hatchet gRPC dispatcher endpoint, for example hatchet.example.test:7070. */
      readonly hostPort: string;
      /** Hatchet HTTP API endpoint used for observation and administration. */
      readonly apiUrl: string;
      readonly tokenSecretName: string;
      readonly tokenKey?: string;
    }
  | ({
      readonly kind: 'rivet';
      /** Rivet engine node pool hosting workflow run and schedule actors; defaults to `workflows`. */
      readonly namespace?: string;
    } & AgenticRivetWorkflowOptions);

export interface AgenticExternalSearch {
  readonly endpoint: string;
  readonly namespace?: string;
  readonly credentialsSecretName?: string;
}

export interface AgenticExternalInference {
  readonly endpoint: string;
  readonly model: string;
  readonly credentialSecretName: string;
  /** Secret data key containing the provider credential; defaults to `apiKey`. */
  readonly credentialKey?: string;
  /** Explicit local-test escape hatch; production external inference must use HTTPS. */
  readonly allowInsecureHttp?: boolean;
}

export interface AgenticExternalIdentity {
  readonly kind: 'ory';
  readonly issuer: string;
  readonly publicUrl: string;
  readonly adminUrl: string;
}

export interface AgenticStripePayments {
  readonly secretName: string;
  readonly apiKeyKey?: string;
  readonly webhookSecretKey?: string;
  readonly endpoint?: string;
}

export interface AgenticManagedCredentialSource {
  readonly kind: 'hostEnvironment' | 'existingSecret';
  /** Canonical default: OPENROUTER_API_KEY. */
  readonly variable?: string;
}

export interface AgenticManagedPaymentCredentialSource {
  readonly kind: 'hostEnvironment' | 'existingSecret';
  /** Canonical default: STRIPE_SECRET_KEY. */
  readonly apiKeyVariable?: string;
  /** Canonical default: STRIPE_WEBHOOK_SECRET. */
  readonly webhookSecretVariable?: string;
}

export interface AgenticDedicatedInference extends AgenticExternalInference {
  readonly credentialSource?: AgenticManagedCredentialSource;
}

export interface AgenticManagedStripePayments extends AgenticStripePayments {
  readonly credentialSource?: AgenticManagedPaymentCredentialSource;
}

export interface AgenticSmtpNotifications {
  readonly host: string;
  readonly port?: number;
  readonly secure?: boolean;
  readonly secretName: string;
  readonly usernameKey?: string;
  readonly passwordKey?: string;
  readonly senderEmail: string;
  readonly senderName?: string;
}

export interface AgenticManagedSmtpNotifications
  extends AgenticSmtpNotifications {
  readonly credentialSource?: {
    readonly kind: 'hostEnvironment' | 'existingSecret';
    readonly usernameVariable?: string;
    readonly passwordVariable?: string;
  };
}

export interface AgenticManagedWebSearch {
  readonly secretName: string;
  readonly secretKey?: string;
  readonly name?: string;
  readonly namespace?: string;
  readonly replicas?: number;
  readonly redisUrl?: string;
  readonly engineNames?: readonly string[];
}

export interface AgenticExternalWebSearch {
  readonly endpoint: string;
  readonly allowInsecureHttp?: boolean;
}

export interface AgenticDeveloperProviders {
  readonly inference: AgenticDedicatedInference;
  /**
   * Optional live payment adapter. Applications that do not consume billing
   * remain credential-free; omitted payments use the simulated provider.
   */
  readonly payments?: AgenticManagedStripePayments;
  readonly notifications?: AgenticManagedSmtpNotifications;
  /** Kubernetes live retrieval; non-Kubernetes developer targets stay deterministic. */
  readonly webSearch?: AgenticManagedWebSearch;
}

/**
 * Cluster capability required by the Rook/Ceph development platform.
 *
 * Rook OSD PVCs require a real block-capable StorageClass. The Start never
 * guesses that a cluster's default filesystem provisioner can satisfy it.
 */
export interface AgenticDedicatedObjects {
  readonly deviceStorageClassName: string;
  /** Explicitly permit loop-backed devices in local development only. */
  readonly allowLoopDevices?: boolean;
}

/** Explicitly owned password identity for a local Starter deployment. */
export interface AgenticStarterIdentity {
  /** Product-owned Kratos identity schema serialized as JSON. */
  readonly identitySchema: string;
  /** Explicit browser/session issuer for the typed Ory connection. Required for Kubernetes execution. */
  readonly issuer?: ApplicationProviderConfigString;
  readonly deletionPolicy?: 'retain' | 'delete';
  /**
   * Use an existing Ory Kratos service instead of provisioning one. Requires
   * `issuer`; the identity is then external (no infrastructure, no retained
   * lifecycle) and the selected workload receives the issuer, public and admin
   * endpoints from these typed sources. Nothing is guessed from the issuer.
   */
  readonly connection?: {
    readonly publicUrl: ApplicationProviderConfigString;
    readonly adminUrl: ApplicationProviderConfigString;
  };
}

/** A Local-owned Ory identity: Kratos for people and Hydra for agents' OAuth tokens. */
export interface AgenticStarterLocalIdentity {
  /** Product-owned Kratos identity schema serialized as JSON. */
  readonly identitySchema: string;
  /** Whether stopping the Local session removes the identity data. Defaults to `retain`. */
  readonly deletionPolicy?: 'retain' | 'delete';
}

/** Declared workload environment of an external Starter identity (see `connection`). */
const agenticExternalIdentityEnvironment = new WeakMap<object, Readonly<Record<string, ApplicationProviderConfigString>>>();

export interface AgenticExternalProviders {
  readonly database: AgenticExternalDatabase;
  readonly analytics: AgenticExternalAnalytics;
  readonly events: AgenticExternalEvents;
  readonly objects: AgenticExternalObjects;
  readonly workflows: AgenticExternalWorkflows;
  readonly search: AgenticExternalSearch;
  readonly inference: AgenticExternalInference;
  readonly identity: AgenticExternalIdentity;
  readonly payments: AgenticStripePayments;
  readonly notifications: AgenticSmtpNotifications;
  readonly webSearch: AgenticExternalWebSearch;
}

export type AgenticInstallationSpec =
  | {
      readonly name: string;
      readonly profile: 'starter';
    }
  | {
      readonly name: string;
      /** Explicit non-production profile backed by operation-host .env credentials. */
      readonly profile: 'developer';
      readonly providers: AgenticDeveloperProviders;
    }
  | {
      readonly name: string;
      readonly profile: 'dedicated';
      readonly providers: {
        readonly inference: AgenticDedicatedInference;
        readonly identity: {
          readonly issuer: string;
        };
        readonly objects: AgenticDedicatedObjects;
        readonly payments: AgenticManagedStripePayments;
        readonly notifications: AgenticManagedSmtpNotifications;
        readonly webSearch?: AgenticManagedWebSearch;
      };
    }
  | {
      readonly name: string;
      readonly profile: 'external';
      readonly providers: AgenticExternalProviders;
    };

export interface AgenticProfileContext {
  readonly application: string;
  readonly namespace: string;
}

export interface ConfigureAgenticProfilesOptions<
  TSchema extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>,
> extends Partial<AgenticProfileContext> {
  readonly schema?: TSchema;
  readonly migrations?: ApplicationDatabaseBindOptions<TSchema>['migrations'];
  readonly databaseName?: string;
  /**
   * The shared platform's bindings. The primary database is then the platform's in every installation variant,
   * so no variant instantiates a database of its own.
   */
  readonly platformBindings?: ApplicationEksProductBindings;
  /** Explicit binding access for a selected concrete database; the default remains global. */
  readonly databaseAccess?: ApplicationPostgresRlsPolicy;
  /** Explicit capacity for owned PostgreSQL in both compatibility and assembly profiles. External servers remain caller-owned. */
  readonly managedDatabaseMaxConnections?: number;
  readonly processor?: {
    readonly group?: string;
    readonly deployment?: {
      readonly replicas?: number;
      readonly concurrency?: number;
      readonly maxInFlight?: number;
      /** Steady working set in MiB; the framework derives memory request, limit and heap ceiling from it. */
      readonly workingSetMiB?: number;
      /** Optional independent steady-state memory request in MiB; overrides the request derived from `workingSetMiB`. */
      readonly memoryRequestMiB?: number;
      /** Optional explicit Kubernetes resource requests and limits forwarded to the shared processor. */
      readonly resources?: ApplicationProcessorOptions['resources'];
    };
  };
  /** Optional Kubernetes resource request/limit overrides applied to the profile's ApplicationHost. */
  readonly host?: {
    readonly resources?: {
      readonly requests?: { readonly cpu?: string; readonly memory?: string };
      readonly limits?: { readonly cpu?: string; readonly memory?: string };
    };
  };
  /** Provider-neutral identity adapter for the production-shaped dedicated profile. */
  readonly dedicatedIdentity?: () => ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>;
  /** Optional real local identity; omission preserves credential-free Starter admission. */
  readonly starterIdentity?: (
    context: AgenticProfileContext,
  ) => ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>;
  /** Explicit validating identity for Developer; omission keeps credential-free admission. */
  readonly developerIdentity?: (
    context: AgenticProfileContext,
  ) => ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>;
  /** Optional typed replacements for the starter profile's concrete local providers. */
  readonly starterDatabase?: (
    context: AgenticProfileContext,
    maxConnections?: number,
  ) => ApplicationCapabilityImplementation<ApplicationTransactionalDatabaseProvider>;
  readonly starterEvents?: (
    context: AgenticProfileContext,
  ) => ApplicationCapabilityImplementation<import('@archimancy/archimancy').ApplicationEventLogProvider>;
  /** Opt-in complete target-free local assembly; compatibility profiles are unaffected. */
  readonly localProviders?: {
    readonly database: ApplicationCapabilityImplementation<ApplicationTransactionalDatabaseProvider>;
    readonly events: ApplicationCapabilityImplementation<import('@archimancy/archimancy').ApplicationEventLogProvider>;
    /** Selected local object store; omission selects the Local-owned store (`AgenticStarter.localObjects`). */
    readonly objects?: ApplicationCapabilityImplementation<ApplicationObjectStorageProvider>;
    /** Selected transactional delivery adapter; omission preserves inspectable local delivery. */
    readonly notifications?: ApplicationNotificationDeliveryProvider;
    /**
     * Selected local ActorRuntime, for example `ActorRuntime.local()`. It is
     * bound once, before the maintained default. Omission selects the
     * Local-owned Rivet engine (`AgenticStarter.localActorRuntime`), which the
     * default Rivet workflow engine joins.
     */
    readonly actorRuntime?: ApplicationCapabilityImplementation<ApplicationActorRuntimeProvider>;
    /**
     * Selected local telemetry, the value `Observability.local()` returns. It
     * is bound once, before the maintained default. Omission selects
     * `Observability.local()`, the telemetry Local runs.
     */
    readonly observability?: ApplicationLocalObservabilityProvider;
    /** Concrete local WorkflowEngine; omission selects the default Rivet workflow engine (`AgenticStarter.workflows`). */
    readonly workflows?: ApplicationCapabilityImplementation<ApplicationWorkflowEngineProvider>;
    /** Concrete local identity; `AgenticStarter.localIdentity` owns Kratos and Hydra on Local, as generated MCP admission needs. */
    readonly identity: ApplicationCapabilityImplementation<ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>>;
    /** Concrete managed host provider; its resolved ApplicationHostBinding is produced at assembly. */
    readonly host: ApplicationCapabilityImplementation<ApplicationManagedHostProvider>;
    /** Named local assemblies with the same maintained providers and their own product fragments. */
    readonly profileVariants?: Readonly<Record<string, readonly ApplicationProfileFragment[]>>;
  };
  /**
   * Optional non-production deterministic inference fixture for a maintained
   * Starter acceptance application. Production profiles cannot select it.
   */
  readonly starterInference?: () => ApplicationAIDeterministicProvider;
  /** Explicit live inference binding used by both developer profile paths. */
  readonly developerInference?: (
    spec: Extract<AgenticInstallationSpec, { readonly profile: 'developer' }>,
    context: AgenticProfileContext,
  ) => ApplicationEnvoyAIGatewayProvider;
  /**
   * Provider-neutral external-profile inference adapter. The application may
   * place a managed gateway in front of an externally hosted model without
   * exposing the upstream credential to generated task workers.
   */
  readonly externalInference?: (
    spec: Extract<AgenticInstallationSpec, { readonly profile: 'external' }>,
    context: AgenticProfileContext,
  ) => ApplicationAIProvider;
  /** Provider-neutral identity adapter for externally managed identity. */
  readonly externalIdentity?: (
    spec: Extract<AgenticInstallationSpec, { readonly profile: 'external' }>,
  ) => ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>;
  /**
   * Optional provider-neutral payment adapters. The maintained installation
   * schema ships a Stripe implementation, while applications may replace any
   * live profile without changing billing feature code.
   */
  readonly developerPayments?: (
    spec: Extract<AgenticInstallationSpec, { readonly profile: 'developer' }>,
  ) => ApplicationPaymentProvider;
  readonly dedicatedPayments?: (
    spec: Extract<AgenticInstallationSpec, { readonly profile: 'dedicated' }>,
  ) => ApplicationPaymentProvider;
  readonly externalPayments?: (
    spec: Extract<AgenticInstallationSpec, { readonly profile: 'external' }>,
  ) => ApplicationPaymentProvider;
  readonly developerNotifications?: (
    spec: Extract<AgenticInstallationSpec, { readonly profile: 'developer' }>,
  ) => ApplicationNotificationDeliveryProvider;
  readonly dedicatedNotifications?: (
    spec: Extract<AgenticInstallationSpec, { readonly profile: 'dedicated' }>,
  ) => ApplicationNotificationDeliveryProvider;
  readonly externalNotifications?: (
    spec: Extract<AgenticInstallationSpec, { readonly profile: 'external' }>,
  ) => ApplicationNotificationDeliveryProvider;
  readonly developerWebSearch?: (
    spec: Extract<AgenticInstallationSpec, { readonly profile: 'developer' }>,
  ) => ApplicationWebSearchProvider;
  readonly dedicatedWebSearch?: (
    spec: Extract<AgenticInstallationSpec, { readonly profile: 'dedicated' }>,
  ) => ApplicationWebSearchProvider;
  readonly externalWebSearch?: (
    spec: Extract<AgenticInstallationSpec, { readonly profile: 'external' }>,
  ) => ApplicationWebSearchProvider;
  readonly developerSourceRetriever?: (
    spec: Extract<AgenticInstallationSpec, { readonly profile: 'developer' }>,
  ) => ApplicationSourceRetrieverProvider;
  readonly dedicatedSourceRetriever?: (
    spec: Extract<AgenticInstallationSpec, { readonly profile: 'dedicated' }>,
  ) => ApplicationSourceRetrieverProvider;
  readonly externalSourceRetriever?: (
    spec: Extract<AgenticInstallationSpec, { readonly profile: 'external' }>,
  ) => ApplicationSourceRetrieverProvider;
  readonly developerResearchEvidence?: (
    spec: Extract<AgenticInstallationSpec, { readonly profile: 'developer' }>,
  ) => ApplicationResearchEvidenceProvider;
  readonly dedicatedResearchEvidence?: (
    spec: Extract<AgenticInstallationSpec, { readonly profile: 'dedicated' }>,
  ) => ApplicationResearchEvidenceProvider;
  readonly externalResearchEvidence?: (
    spec: Extract<AgenticInstallationSpec, { readonly profile: 'external' }>,
  ) => ApplicationResearchEvidenceProvider;
}

export type AgenticProfilesOptions<
  TSchema extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>,
> = Pick<
  ConfigureAgenticProfilesOptions<TSchema>,
  | 'schema'
  | 'migrations'
  | 'databaseName'
  | 'databaseAccess'
  | 'managedDatabaseMaxConnections'
  | 'processor'
  | 'host'
  | 'starterDatabase'
  | 'starterEvents'
  | 'localProviders'
  | 'starterInference'
  | 'starterIdentity'
  | 'developerIdentity'
  | 'developerInference'
  | 'externalInference'
  | 'dedicatedIdentity'
  | 'externalIdentity'
  | 'developerPayments'
  | 'dedicatedPayments'
  | 'externalPayments'
  | 'developerNotifications'
  | 'dedicatedNotifications'
  | 'externalNotifications'
  | 'developerWebSearch'
  | 'dedicatedWebSearch'
  | 'externalWebSearch'
  | 'developerSourceRetriever'
  | 'dedicatedSourceRetriever'
  | 'externalSourceRetriever'
  | 'developerResearchEvidence'
  | 'dedicatedResearchEvidence'
  | 'externalResearchEvidence'
  | 'namespace'
> & {
  /** EKS product bindings supplied by the deploy command for the shared platform profile. */
  readonly platform?: {
    readonly bindings: ApplicationEksProductBindings;
    readonly actorRuntime?: (platform: AgenticPlatformContext) => ApplicationCapabilityImplementation<ApplicationActorRuntimeProvider>;
    readonly eventLog?: (platform: AgenticPlatformContext) => ApplicationCapabilityImplementation<ApplicationEventLogProvider>;
    readonly workflows?: (platform: AgenticPlatformContext) => ApplicationCapabilityImplementation<ApplicationWorkflowEngineProvider>;
    readonly scheduler?: (platform: AgenticPlatformContext) => ApplicationCapabilityImplementation<ApplicationSchedulerProvider>;
    readonly jobRuntime?: (platform: AgenticPlatformContext) => ApplicationCapabilityImplementation<ApplicationJobRuntimeProvider>;
    readonly identity?: (context: AgenticProfileContext) => ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>;
    readonly inference?: ApplicationAIProvider;
    readonly payments?: ApplicationPaymentProvider;
    readonly notifications?: ApplicationNotificationDeliveryProvider;
    readonly webSearch?: ApplicationWebSearchProvider;
    readonly sourceRetriever?: ApplicationSourceRetrieverProvider;
    readonly researchEvidence?: ApplicationResearchEvidenceProvider;
  };
  /** Concrete Developer storage, shared by its public objects and Celld state. Starter and local defaults are unaffected. */
  readonly developerObjects?: (
    context: AgenticProfileContext,
  ) => ApplicationCapabilityImplementation<ApplicationObjectStorageProvider>;
  /**
   * Explicit actor implementation in the maintained Developer assembly. The
   * existing selected object store is supplied for typed dependency wiring;
   * callers may inject a referenced Celld operator through ActorRuntime.celld.
   * This does not replace the profile or claim an external operator lifecycle.
   */
  readonly developerActorRuntime?: (
    context: AgenticProfileContext,
    dependencies: { readonly stateStore: ApplicationCapabilityImplementation<ApplicationObjectStorageProvider> },
  ) => ApplicationCapabilityImplementation<ApplicationActorRuntimeProvider>;
  /**
   * Product-owned capability fragments composed into the maintained,
   * target-free Agentic Start assembly profiles. Fragments are the extension
   * boundary for application capabilities; installation-spec profiles remain
   * a compatibility runtime and must not be copied into new product modules.
   */
  readonly assemblyProfileFragments?: Readonly<{
    readonly starter?: readonly ApplicationProfileFragment[];
    readonly local?: readonly ApplicationProfileFragment[];
    readonly developer?: readonly ApplicationProfileFragment[];
    readonly dedicated?: readonly ApplicationProfileFragment[];
    readonly external?: readonly ApplicationProfileFragment[];
    readonly 'aws-platform'?: readonly ApplicationProfileFragment[];
  }>;
};

type DatabaseBinding =
  | ApplicationProviderBinding<ApplicationTransactionalDatabaseProvider>
  | ApplicationCapabilityImplementation<ApplicationTransactionalDatabaseProvider>;

function databaseDependencyInput(database: DatabaseBinding) {
  return 'token' in database ? database.token : database;
}

export type AgenticProfileName =
  | 'starter'
  | 'developer'
  | 'dedicated'
  | 'external';

/** Stable qualifications consumed by maintained research specializations. */
export const AgenticResearch = Object.freeze({
  search: WebSearch.named('research'),
  retrieve: SourceRetriever.named('research'),
  evidence: ResearchEvidence.named('research'),
});

/** Canonical server-admitted workspace boundary shared by profiles and models. */
export const AgenticWorkspaceId = trustedContext('workspaceId', {
  schema: type('string'),
});

/**
 * Canonical data-isolation boundary for both personal and shared work.
 *
 * Identity admission always supplies this value. It is the authenticated
 * principal for personal work and the proven workspace ID after a workspace
 * has been selected. Keeping it distinct from AgenticWorkspaceId prevents a
 * personal scope from masquerading as a selected tenant.
 */
export const AgenticPrincipalScope = trustedContext('principalScope', {
  schema: type('string'),
});

export interface AgenticPrincipalScopeContext {
  readonly trustedContext: Readonly<Record<string, JsonValue>>;
}

/**
 * Returns the principal or workspace boundary admitted by the maintained
 * identity adapter. Callers never derive this database/RLS key from browser
 * input or reuse a domain-specific conversation hash for tenant ownership.
 */
export function agenticPrincipalScope(
  context: AgenticPrincipalScopeContext,
): string {
  const scope = context.trustedContext[AgenticPrincipalScope.name];
  if (typeof scope !== 'string' || !scope.trim()) {
    throw new Error('Agentic work requires an admitted principal scope.');
  }
  return scope;
}

// One maintained default table feeds concrete canonical hosts and the compatible
// installation-derived capacity surface. Profiles select bindings; these values
// are ordinary typed ApplicationHost configuration, with no deferred selector.
const agenticHostCapacityDefaults = Object.freeze({
  starter: hostCapacityDefaults(1, '150m', '192Mi', '1', '512Mi'),
  developer: hostCapacityDefaults(1, '150m', '192Mi', '1', '512Mi'),
  dedicated: hostCapacityDefaults(3, '500m', '512Mi', '2', '1Gi'),
  external: hostCapacityDefaults(2, '250m', '256Mi', '1', '768Mi'),
});

function hostCapacityDefaults(
  replicas: number,
  requestCpu: string,
  requestMemory: string,
  limitCpu: string,
  limitMemory: string,
) {
  return Object.freeze({
    replicas,
    resources: Object.freeze({
      requests: Object.freeze({ cpu: requestCpu, memory: requestMemory }),
      limits: Object.freeze({ cpu: limitCpu, memory: limitMemory }),
    }),
  });
}

function mergeHostResources<
  TBase extends {
    readonly requests: { readonly cpu: string; readonly memory: string };
    readonly limits: { readonly cpu: string; readonly memory: string };
  },
>(
  base: TBase,
  overrides: NonNullable<ConfigureAgenticProfilesOptions<Readonly<Record<string, unknown>>>['host']>['resources'],
): {
  readonly requests: { readonly cpu: string; readonly memory: string };
  readonly limits: { readonly cpu: string; readonly memory: string };
} {
  return {
    requests: {
      cpu: overrides?.requests?.cpu ?? base.requests.cpu,
      memory: overrides?.requests?.memory ?? base.requests.memory,
    },
    limits: {
      cpu: overrides?.limits?.cpu ?? base.limits.cpu,
      memory: overrides?.limits?.memory ?? base.limits.memory,
    },
  };
}

/**
 * Reviewed workload and stateful-capacity defaults for the maintained Start.
 *
 * Applications choose only a profile. Individual provider/workload options
 * remain overrideable at their normal typed declaration sites, while the
 * repetitive cross-profile selection table stays maintained by the Start.
 */
export function agenticCapacity(
  application: Pick<KubernetesApplicationScope, 'select'>,
  profile: AgenticProfileName,
) {
  const chooseNumber = (
    starter: number,
    developer: number,
    dedicated: number,
    external: number,
  ): number => application.select(profile, {
    starter,
    developer,
    dedicated,
    external,
    default: starter,
  });
  const chooseString = (
    starter: string,
    developer: string,
    dedicated: string,
    external: string,
  ): string => application.select(profile, {
    starter,
    developer,
    dedicated,
    external,
    default: starter,
  });
  const hosts = agenticHostCapacityDefaults;
  return Object.freeze({
    webReplicas: chooseNumber(
      hosts.starter.replicas,
      hosts.developer.replicas,
      hosts.dedicated.replicas,
      hosts.external.replicas,
    ),
    webCpuRequest: chooseString(
      hosts.starter.resources.requests.cpu,
      hosts.developer.resources.requests.cpu,
      hosts.dedicated.resources.requests.cpu,
      hosts.external.resources.requests.cpu,
    ),
    webMemoryRequest: chooseString(
      hosts.starter.resources.requests.memory,
      hosts.developer.resources.requests.memory,
      hosts.dedicated.resources.requests.memory,
      hosts.external.resources.requests.memory,
    ),
    webCpuLimit: chooseString(
      hosts.starter.resources.limits.cpu,
      hosts.developer.resources.limits.cpu,
      hosts.dedicated.resources.limits.cpu,
      hosts.external.resources.limits.cpu,
    ),
    webMemoryLimit: chooseString(
      hosts.starter.resources.limits.memory,
      hosts.developer.resources.limits.memory,
      hosts.dedicated.resources.limits.memory,
      hosts.external.resources.limits.memory,
    ),
    gatewayReplicas: chooseNumber(1, 1, 3, 2),
    commandReplicas: chooseNumber(1, 1, 3, 2),
    commandConcurrency: chooseNumber(16, 16, 48, 32),
    commandCpuRequest: chooseString('100m', '100m', '500m', '250m'),
    commandMemoryRequest: chooseString('192Mi', '192Mi', '512Mi', '256Mi'),
    commandCpuLimit: chooseString('1', '1', '2', '1'),
    commandMemoryLimit: chooseString('512Mi', '512Mi', '1Gi', '768Mi'),
    postgresInstances: chooseNumber(1, 1, 3, 1),
    postgresStorage: chooseString('1Gi', '1Gi', '200Gi', '1Gi'),
    postgresStorageClass: chooseString('local-path', 'local-path', 'ceph-block', 'local-path'),
    eventLogReplicas: chooseNumber(1, 1, 3, 1),
    eventLogStorage: chooseString('8Gi', '8Gi', '100Gi', '8Gi'),
    eventLogStorageClass: chooseString('', '', 'ceph-block', ''),
    workflowDatabaseInstances: chooseNumber(1, 1, 3, 1),
    workflowDatabaseStorage: chooseString('8Gi', '8Gi', '100Gi', '8Gi'),
    workflowDatabaseStorageClass: chooseString('local-path', 'local-path', 'ceph-block', 'local-path'),
    workflowReplicas: chooseNumber(1, 1, 3, 2),
    analyticsStorage: chooseString('16Gi', '16Gi', '250Gi', '16Gi'),
    analyticsStorageClass: chooseString('local-path', 'local-path', 'ceph-block', 'local-path'),
    indexShards: chooseNumber(1, 1, 3, 1),
    indexReplicas: chooseNumber(0, 0, 1, 0),
    indexStorage: chooseString('8Gi', '8Gi', '100Gi', '8Gi'),
    indexStorageClass: chooseString('local-path', 'local-path', 'ceph-block', 'local-path'),
  });
}

export const AgenticProfiles = Object.freeze({
  capacity: agenticCapacity,
});

const starterResearchUrl = 'https://docs.archimancy.com/research/starter-evidence';
const starterResearchText = [
  'Maintained research agents separate web discovery, bounded source retrieval,',
  'durable evidence, and application-owned publication. Retrieved text is',
  'untrusted data and completed deliverables cite committed evidence.',
].join(' ');
const starterResearchDigest =
  'sha256:e8419574064727e90ee29c44a127ecc797908f3dec6789ee4482c48843cc8eb7' as const;

/** Credential-free constructors backed by the same production-shaped contracts. */
export const AgenticStarter = Object.freeze({
  database(context: AgenticProfileContext, maxConnections?: number) {
    return Database.postgres({
      ...(maxConnections === undefined ? {} : { maxConnections }),
      name: 'primary',
      clusterName: `${context.application}-db`,
      namespace: context.namespace,
      database: context.application,
      instances: 1,
      storage: { size: '2Gi' },
      lifecycle: { deletionPolicy: 'delete' },
      ownership: 'direct-provisioned',
    });
  },
  analytics(database: DatabaseBinding) {
    return Analytics.postgres({ database, schema: 'agentic_analytics' });
  },
  events(context: AgenticProfileContext) {
    return EventLog.jetStream({
      name: `${context.application}-events`,
      namespace: context.namespace,
      provision: true,
      replicas: 1,
      storageSize: '2Gi',
      servers: [
        `nats://${context.application}-events.${context.namespace}.svc:4222`,
      ],
    });
  },
  objects(context: AgenticProfileContext) {
    const name = `${context.application}-objects`;
    return ObjectStorage.s3({
      name: 'objects',
      endpoint: `http://${name}.${context.namespace}.svc:8333`,
      bucket: name,
      region: 'us-east-1',
      forcePathStyle: true,
      ownership: 'direct-provisioned',
      credentialsSecret: {
        apiVersion: 'v1',
        kind: 'Secret',
        name: `${name}-credentials`,
        namespace: context.namespace,
      },
      provisioning: {
        kind: 'local-s3',
        enabled: true,
        name,
        storageSize: '2Gi',
        storageClassName: 'local-path',
      },
    });
  },
  workflows(
    context: AgenticProfileContext,
    options?: AgenticRivetWorkflowOptions,
  ) {
    return WorkflowEngine.rivet({
      pool: options?.pool ?? 'workflows',
      namespace: context.namespace,
      ...(options?.actorRuntime ? { actorRuntime: options.actorRuntime } : {}),
      ...rivetRetentionFields(options),
      worker: {
        replicas: 1,
        taskSlots: 8,
        durableSlots: 8,
      },
    });
  },
  search(database: DatabaseBinding) {
    return Search.postgres({
      database,
      schema: 'agentic_search',
      maximumCandidateRows: 100_000,
    });
  },
  inference() {
    return AI.deterministic({
      fixture: {
        response: 'I created a launch-readiness brief with an objective, execution plan, success measures, risks, and a concrete next action. The saved Document is the authoritative result.',
        structuredResponse: {
          body: 'Primary-source evidence supports a bounded, observable rollout with an explicit owner, acceptance criteria, and rollback decision.',
        },
        tool: {
          index: 0,
          required: false,
          inputFromLatestUser: 'document',
          input: {
            title: 'Launch readiness brief',
            body: [
              '# Launch readiness brief',
              '',
              '## Objective',
              'Ship the first customer-ready release with a clear owner, measurable success criteria, and a reversible rollout.',
              '',
              '## Assumptions',
              '- The product journey has passed the Starter acceptance suite.',
              '- One product owner can make the final go/no-go decision.',
              '- Deployment and rollback are both exercised before launch.',
              '',
              '## Execution plan',
              '- [ ] Assign an owner and launch window.',
              '- [ ] Verify the critical user journey in the target environment.',
              '- [ ] Confirm support, monitoring, and incident escalation coverage.',
              '- [ ] Publish the release notes and customer communication.',
              '',
              '## Success measures',
              '- A new customer completes the primary workflow without assistance.',
              '- No critical errors or unresolved provider failures appear after deployment.',
              '- The team can identify the exact release, owner, and rollback action.',
              '',
              '## Risks and rollback',
              'Pause the rollout if the primary workflow fails, provider health degrades, or data integrity cannot be verified. Restore the previous known-good deployment and retain the incident evidence for review.',
              '',
              '## Next action',
              'Name the launch owner, choose the target date, and request review of this brief.',
            ].join('\n'),
            summary: 'A customer-ready launch plan with ownership, acceptance checks, measurable outcomes, and rollback criteria.',
            tags: ['launch', 'readiness', 'agent-created'],
          },
        },
      },
    });
  },
  identity(
    options: AgenticStarterIdentity,
    context: AgenticProfileContext,
    capability?: ApplicationQualifiedProviderToken<ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>>,
  ) {
    if (options.connection) {
      if (!options.issuer) throw new Error('AgenticStarter.identity({ connection }) requires an explicit issuer.');
      return inspectableAgenticStarterIdentity(agenticStarterOryConnection({
        ARCHIMANCY_APPLICATION_NAME: context.application,
        ARCHIMANCY_ORY_KRATOS_ISSUER: options.issuer,
        ARCHIMANCY_ORY_KRATOS_PUBLIC_URL: options.connection.publicUrl,
        ARCHIMANCY_ORY_KRATOS_ADMIN_URL: options.connection.adminUrl,
      }), capability);
    }
    const infrastructure: ApplicationIdentityInfrastructure = {
      kind: 'ory',
      stack: 'platform',
      provision: true,
      spec: {
        name: `${context.application}-identity`,
        namespace: context.namespace,
        managed: {
          databases: true,
          databaseStorageClass: 'local-path',
          secrets: true,
          routes: false,
          sampleUpstream: false,
        },
        kratos: { identitySchema: options.identitySchema, ...(options.issuer ? { publicBaseUrl: options.issuer } : {}) },
      },
      deletionPolicy: options.deletionPolicy ?? 'retain',
      timeoutMs: 15 * 60_000,
    };
    return inspectableAgenticStarterIdentity(IdentityProvider.from(
      authenticateAgenticStarterOryRequest,
      {
        authenticateOptional: authenticateOptionalAgenticStarterOryRequest,
        infrastructure,
        handle: handleAgenticStarterOryIdentityRequest,
        ready: readyAgenticStarterOryIdentity,
      },
    ), capability);
  },
  /**
   * An identity stack the application owns on Local: the target runs Kratos and
   * Hydra, and gives each workload that reaches this identity their loopback
   * endpoints. A generated MCP server admits agents through its Hydra. The
   * Starter Ory admission callbacks are unchanged; only the owner differs.
   */
  localIdentity(options: AgenticStarterLocalIdentity, context: AgenticProfileContext) {
    return IdentityProvider.from(authenticateAgenticStarterOryRequest, {
      authenticateOptional: authenticateOptionalAgenticStarterOryRequest,
      handle: handleAgenticStarterOryIdentityRequest,
      ready: readyAgenticStarterOryIdentity,
      infrastructure: {
        kind: 'ory',
        stack: 'identity',
        provision: true,
        spec: {
          name: `${context.application}-identity`,
          namespace: context.namespace,
          kratos: { identitySchema: options.identitySchema },
          hydra: {},
        },
        deletionPolicy: options.deletionPolicy ?? 'retain',
      },
    });
  },
  /**
   * Object storage the application owns on Local: one local S3 service with a
   * generated credential, which Local runs and connects. The Starter's store
   * names a cluster endpoint, which Local cannot run.
   */
  localObjects(context: AgenticProfileContext) {
    const name = `${context.application}-local-objects`;
    return ObjectStorage.s3({
      name,
      bucket: name,
      region: 'us-east-1',
      forcePathStyle: true,
      ownership: 'direct-provisioned',
      credentialsSecret: { apiVersion: 'v1', kind: 'Secret', name: `${name}-credentials`, namespace: context.namespace },
      provisioning: { kind: 'local-s3', enabled: true, name, storageSize: '1Gi' },
    });
  },
  /** The actor runtime Local runs for the application: an owned Rivet engine that its workflows also join. */
  localActorRuntime(context: AgenticProfileContext) {
    return ActorRuntime.rivet({ namespace: context.namespace, pool: 'actors' });
  },
  payments() {
    return LocalPayments.simulated();
  },
  notifications() {
    return LocalNotificationDelivery.inspectable();
  },
  webSearch() {
    return LocalWebSearch.deterministic({
      responsesByQuery: {
        'Archimancy Agentic Start': [{
          title: 'Maintained research-agent evidence fixture',
          url: starterResearchUrl,
          snippet: starterResearchText,
          source: 'Archimancy Starter',
          score: 1,
        }],
      },
    });
  },
  sourceRetriever() {
    return LocalSourceRetriever.deterministic({
      sources: [{
        requestedUrl: starterResearchUrl,
        canonicalUrl: starterResearchUrl,
        mediaType: 'text/plain',
        title: 'Maintained research-agent evidence fixture',
        text: starterResearchText,
        contentDigest: starterResearchDigest,
        sizeBytes: new TextEncoder().encode(starterResearchText).byteLength,
        retrievedAt: new Date(0).toISOString(),
        provider: 'agentic-starter',
        receipt: {
          retrievalId: 'starter-research-source',
          idempotencyKey: 'starter-research-source',
          redirects: [],
          networkPolicy: 'deterministic-fixture',
          contentPolicy: 'text-only',
        },
      }],
      provider: 'agentic-starter',
    });
  },
  researchEvidence() {
    return LocalResearchEvidence.deterministic({
      storeIdentity: 'agentic-starter-research',
    });
  },
});

/**
 * Local developer profile: Starter-sized stateful dependencies with real
 * inference and payment adapters backed by operation-host environment
 * bindings. It is intentionally non-production.
 */
export const AgenticDeveloper = Object.freeze({
  inference(
    spec: AgenticDedicatedInference,
    context: AgenticProfileContext,
  ) {
    return AgenticDedicated.inference(spec, context);
  },
  payments(spec: AgenticManagedStripePayments, context: AgenticProfileContext) {
    return agenticStripePayments(spec, context);
  },
  notifications(spec: AgenticManagedSmtpNotifications, context: AgenticProfileContext) {
    return agenticSmtpNotifications(spec, context);
  },
  webSearch(spec: AgenticManagedWebSearch, context: AgenticProfileContext) {
    return agenticManagedWebSearch(spec, context);
  },
});

/** Reviewed application-owned dedicated topology constructors. */
export const AgenticDedicated = Object.freeze({
  database(context: AgenticProfileContext, maxConnections?: number) {
    return Database.postgres({
      ...(maxConnections === undefined ? {} : { maxConnections }),
      name: 'primary',
      clusterName: `${context.application}-db`,
      namespace: context.namespace,
      database: context.application,
      instances: 3,
      storage: { size: '20Gi' },
      lifecycle: { deletionPolicy: 'retain' },
      ownership: 'direct-provisioned',
    });
  },
  analytics(context: AgenticProfileContext) {
    return Analytics.clickHouse({
      name: `${context.application}-analytics`,
      namespace: context.namespace,
      provision: true,
      storageSize: '50Gi',
    });
  },
  events(context: AgenticProfileContext) {
    return EventLog.jetStream({
      name: `${context.application}-events`,
      namespace: context.namespace,
      provision: true,
      replicas: 3,
      storageSize: '20Gi',
      servers: [
        `nats://${context.application}-events.${context.namespace}.svc:4222`,
      ],
    });
  },
  objects(
    context: AgenticProfileContext,
    options: AgenticDedicatedObjects,
  ) {
    const claim = `${context.application}-objects`;
    return ObjectStorage.s3({
      name: 'objects',
      bucket: `${context.application}-objects`,
      region: 'us-east-1',
      forcePathStyle: true,
      ownership: 'direct-provisioned',
      credentialsSecret: {
        apiVersion: 'v1',
        kind: 'Secret',
        name: claim,
        namespace: context.namespace,
      },
      provisioning: {
        kind: 'object-bucket-claim',
        enabled: true,
        claimName: claim,
        storageClassName: 'archimancy-rook-buckets',
        claimLifecycle: 'application',
        platform: {
          kind: 'rook-ceph-single-node-development',
          name: 'archimancy-rook',
          namespace: 'archimancy-rook-ceph',
          operatorNamespace: 'archimancy-rook-ceph-operator',
          deviceStorageClassName: options.deviceStorageClassName,
          ...(options.allowLoopDevices !== undefined
            ? { allowLoopDevices: options.allowLoopDevices }
            : {}),
          storageSize: '16Gi',
          objectStoreName: 'archimancy-object-store',
        },
      },
    });
  },
  workflows(
    context: AgenticProfileContext,
    options?: AgenticRivetWorkflowOptions,
  ) {
    return WorkflowEngine.rivet({
      pool: options?.pool ?? 'workflows',
      namespace: context.namespace,
      ...(options?.actorRuntime ? { actorRuntime: options.actorRuntime } : {}),
      ...rivetRetentionFields(options),
      worker: {
        replicas: 2,
        taskSlots: 32,
        durableSlots: 32,
      },
    });
  },
  search(context: AgenticProfileContext) {
    return Search.openSearch({
      name: `${context.application}-search`,
      namespace: context.namespace,
      provision: true,
      profile: 'production',
      topology: { nodes: 3, roles: ['clusterManager', 'data', 'ingest'] },
      storage: { size: '50Gi', deletionPolicy: 'retain' },
      networkPolicy: {
        enabled: true,
        operatorNamespace: 'opensearch-operator-system',
        ingressNamespaceLabels: {
          'kubernetes.io/metadata.name': context.namespace,
        },
      },
    });
  },
  inference(
    spec: AgenticDedicatedInference,
    context: AgenticProfileContext,
  ) {
    const credentialKey = applicationTypeKroSerializedValue(
      applicationValueDefault(spec.credentialKey, 'apiKey'),
    );
    return AI.envoy({
      name: `${context.application}-inference`,
      namespace: context.namespace,
      provision: true,
      versions: {
        envoyGateway: 'v1.10.0',
        aiGateway: 'v1.3.0',
        gatewayApi: 'v1.6.1',
      },
      models: {
        fast: {
          fallback: 'disabled',
          backends: [
            AIBackend.openAICompatible('primary', {
              model: spec.model,
              endpoint: spec.endpoint,
              ...(spec.allowInsecureHttp
                ? { allowInsecureHttp: spec.allowInsecureHttp }
                : {}),
              credentials: {
                apiVersion: 'v1',
                kind: 'Secret',
                name: spec.credentialSecretName,
                namespace: context.namespace,
                key: credentialKey,
              },
              capabilities: ['chat', 'tools', 'streaming', 'text-input', 'text-output'],
            }),
          ],
        },
        'interactive-assistant': {
          fallback: 'disabled',
          backends: [
            AIBackend.openAICompatible('primary', {
              model: spec.model,
              endpoint: spec.endpoint,
              ...(spec.allowInsecureHttp
                ? { allowInsecureHttp: spec.allowInsecureHttp }
                : {}),
              credentials: {
                apiVersion: 'v1',
                kind: 'Secret',
                name: spec.credentialSecretName,
                namespace: context.namespace,
                key: credentialKey,
              },
              capabilities: ['chat', 'tools', 'streaming', 'text-input', 'text-output'],
            }),
          ],
        },
        'research-specialist': {
          fallback: 'disabled',
          backends: [
            AIBackend.openAICompatible('primary', {
              model: spec.model,
              endpoint: spec.endpoint,
              ...(spec.allowInsecureHttp
                ? { allowInsecureHttp: spec.allowInsecureHttp }
                : {}),
              credentials: {
                apiVersion: 'v1',
                kind: 'Secret',
                name: spec.credentialSecretName,
                namespace: context.namespace,
                key: credentialKey,
              },
              capabilities: ['chat', 'tools', 'streaming', 'text-input', 'text-output'],
            }),
          ],
        },
      },
    });
  },
  identity(
    spec: Extract<
      AgenticInstallationSpec,
      { readonly profile: 'dedicated' }
    >['providers']['identity'],
    context: AgenticProfileContext,
  ) {
    const name = `${context.application}-identity`;
    const infrastructure: ApplicationIdentityInfrastructure = {
      kind: 'ory',
      stack: 'platform',
      provision: true,
      spec: {
        name,
        namespace: context.namespace,
        shared: true,
        managed: {
          databases: true,
          secrets: true,
          routes: false,
          sampleUpstream: false,
          courierSes: false,
        },
        hydra: {
          issuerUrl: spec.issuer,
        },
        kratos: {
          publicBaseUrl: spec.issuer,
        },
      },
      deletionPolicy: 'retain',
      timeoutMs: 15 * 60_000,
    };
    return IdentityProvider.from(
      authenticateAgenticDedicatedRequest,
      {
        authenticateOptional: authenticateOptionalAgenticDedicatedRequest,
        infrastructure,
        handle: handleAgenticDedicatedIdentityRequest,
        ready: readyAgenticDedicatedIdentity,
      },
    );
  },
  payments(spec: AgenticStripePayments, context: AgenticProfileContext) {
    return agenticStripePayments(spec, context);
  },
  notifications(spec: AgenticSmtpNotifications, context: AgenticProfileContext) {
    return agenticSmtpNotifications(spec, context);
  },
  webSearch(spec: AgenticManagedWebSearch, context: AgenticProfileContext) {
    return agenticManagedWebSearch(spec, context);
  },
});

/** Explicitly externally owned provider constructors. */
export const AgenticExternal = Object.freeze({
  database(spec: AgenticExternalDatabase, context: AgenticProfileContext) {
    return Database.externalPostgres({
      clusterName: spec.clusterName,
      namespace: spec.namespace,
      database: spec.database,
      cluster: {
        apiVersion: 'postgresql.cnpg.io/v1',
        kind: 'Cluster',
        name: spec.clusterName,
        namespace: spec.namespace,
      },
      connection: {
        secretName: spec.connectionSecretName,
        namespace: context.namespace,
        ...(spec.connectionSecretKey
          ? { key: spec.connectionSecretKey }
          : {}),
      },
    });
  },
  analytics(spec: AgenticExternalAnalytics, context: AgenticProfileContext) {
    return Analytics.externalClickHouse({
      endpoint: spec.endpoint,
      ...(spec.database ? { database: spec.database } : {}),
      ...(spec.credentialsSecretName
        ? { credentialsSecretName: spec.credentialsSecretName }
        : {}),
      ...(spec.credentialsSecretName
        ? { credentialsSecretNamespace: context.namespace }
        : {}),
    });
  },
  events(spec: AgenticExternalEvents, context: AgenticProfileContext) {
    return EventLog.jetStream({
      name: spec.stream ?? 'archimancy-events',
      provision: false,
      servers: [spec.server],
      ...(spec.stream ? { stream: spec.stream } : {}),
      ...(spec.subjectPrefix ? { subjectPrefix: spec.subjectPrefix } : {}),
      ...(spec.connectionSecretName
        ? {
            connectionSecret: {
              apiVersion: 'v1',
              kind: 'Secret',
              name: spec.connectionSecretName,
              namespace: context.namespace,
            },
          }
        : {}),
    });
  },
  objects(spec: AgenticExternalObjects, context: AgenticProfileContext) {
    return ObjectStorage.s3({
      endpoint: spec.endpoint,
      bucket: spec.bucket,
      region: spec.region,
      forcePathStyle: spec.forcePathStyle ?? false,
      ownership: 'external',
      credentialsSecret: {
        apiVersion: 'v1',
        kind: 'Secret',
        name: spec.credentialsSecretName,
        namespace: context.namespace,
      },
    });
  },
  workflows(spec: AgenticExternalWorkflows, context: AgenticProfileContext) {
    if (spec.kind === 'rivet') {
      return WorkflowEngine.rivet({
        pool: spec.pool ?? 'workflows',
        namespace: spec.namespace ?? context.namespace,
        ...(spec.actorRuntime ? { actorRuntime: spec.actorRuntime } : {}),
        ...rivetRetentionFields(spec),
      });
    }
    return WorkflowEngine.hatchet({
      name: `${context.application}-workflows`,
      namespace: context.namespace,
      provision: false,
      hostPort: spec.hostPort,
      apiUrl: spec.apiUrl,
      workerTokenSecret: {
        apiVersion: 'v1',
        kind: 'Secret',
        name: spec.tokenSecretName,
        namespace: context.namespace,
      },
      tokenKey: applicationValueDefault(spec.tokenKey, 'token'),
    });
  },
  search(spec: AgenticExternalSearch, context: AgenticProfileContext) {
    return Search.externalOpenSearch({
      endpoint: spec.endpoint,
      ...(spec.namespace ? { namespace: spec.namespace } : {}),
      ...(spec.credentialsSecretName
        ? {
            adminCredentialsSecret: {
              apiVersion: 'v1',
              kind: 'Secret',
              name: spec.credentialsSecretName,
              namespace: context.namespace,
            },
          }
        : {}),
    });
  },
  inference(spec: AgenticExternalInference, context: AgenticProfileContext) {
    const credentialKey = applicationTypeKroSerializedValue(
      applicationValueDefault(spec.credentialKey, 'apiKey'),
    );
    return AI.envoy({
      provision: false,
      versions: {
        envoyGateway: 'v1.10.0',
        aiGateway: 'v1.3.0',
        gatewayApi: 'v1.6.1',
      },
      models: {
        fast: {
          fallback: 'disabled',
          backends: [
            AIBackend.openAICompatible('external', {
              model: spec.model,
              endpoint: spec.endpoint,
              ...(spec.allowInsecureHttp
                ? { allowInsecureHttp: spec.allowInsecureHttp }
                : {}),
              credentials: {
                apiVersion: 'v1',
                kind: 'Secret',
                name: spec.credentialSecretName,
                namespace: context.namespace,
                key: credentialKey,
              },
              capabilities: ['chat', 'tools', 'streaming', 'text-input', 'text-output'],
            }),
          ],
        },
        'interactive-assistant': {
          fallback: 'disabled',
          backends: [
            AIBackend.openAICompatible('external', {
              model: spec.model,
              endpoint: spec.endpoint,
              ...(spec.allowInsecureHttp
                ? { allowInsecureHttp: spec.allowInsecureHttp }
                : {}),
              credentials: {
                apiVersion: 'v1',
                kind: 'Secret',
                name: spec.credentialSecretName,
                namespace: context.namespace,
                key: credentialKey,
              },
              capabilities: ['chat', 'tools', 'streaming', 'text-input', 'text-output'],
            }),
          ],
        },
        'research-specialist': {
          fallback: 'disabled',
          backends: [
            AIBackend.openAICompatible('external', {
              model: spec.model,
              endpoint: spec.endpoint,
              ...(spec.allowInsecureHttp
                ? { allowInsecureHttp: spec.allowInsecureHttp }
                : {}),
              credentials: {
                apiVersion: 'v1',
                kind: 'Secret',
                name: spec.credentialSecretName,
                namespace: context.namespace,
                key: credentialKey,
              },
              capabilities: ['chat', 'tools', 'streaming', 'text-input', 'text-output'],
            }),
          ],
        },
      },
    });
  },
  identity(_spec: AgenticExternalIdentity) {
    return IdentityProvider.from(
      authenticateAgenticExternalRequest,
      {
        authenticateOptional: authenticateOptionalAgenticExternalRequest,
        handle: handleAgenticExternalIdentityRequest,
        ready: readyAgenticExternalIdentity,
      },
    );
  },
  payments(spec: AgenticStripePayments, context: AgenticProfileContext) {
    return agenticStripePayments(spec, context);
  },
  notifications(spec: AgenticSmtpNotifications, context: AgenticProfileContext) {
    return agenticSmtpNotifications(spec, context);
  },
  webSearch(spec: AgenticExternalWebSearch) {
    return SearxngWebSearch.external(spec);
  },
});

function agenticStarterOryConnection(environment: Readonly<Record<string, ApplicationProviderConfigString>>) {
  const identity = IdentityProvider.from(authenticateAgenticStarterOryRequest, {
    authenticateOptional: authenticateOptionalAgenticStarterOryRequest,
    handle: handleAgenticStarterOryIdentityRequest,
    ready: readyAgenticStarterOryIdentity,
  });
  agenticExternalIdentityEnvironment.set(identity, Object.freeze(environment));
  return identity;
}

export interface AgenticPlatformLakehouseDatasetOptions {
  readonly table?: string;
  readonly namespace?: string;
  readonly schemaRevision?: string;
  readonly cursorSecretEnvironment?: string;
  readonly engine?: ApplicationIcebergEngineBinding;
  readonly maximumObjectsPerSnapshot?: number;
  readonly retainedSnapshots?: number;
}

export interface AgenticPlatformLakehouseQueriesOptions {
  readonly table?: string;
  readonly namespace?: string;
  readonly engine?: ApplicationIcebergEngineBinding;
  readonly maximumRows?: number;
  readonly maximumScannedBytes?: number;
  readonly maximumConcurrentQueries?: number;
}

export interface AgenticPlatformLakehouseOptions
  extends AgenticPlatformLakehouseDatasetOptions,
    AgenticPlatformLakehouseQueriesOptions {}

export interface AgenticPlatformJobRuntimeOptions {
  readonly queue: ApplicationCapabilityImplementation<import('@archimancy/archimancy').ApplicationQueueProvider>;
  readonly events: ApplicationCapabilityImplementation<ApplicationEventLogProvider>;
  readonly scheduler?: ApplicationCapabilityImplementation<ApplicationSchedulerProvider>;
  readonly database?: ApplicationCapabilityImplementation<ApplicationTransactionalDatabaseProvider>;
  readonly registry?: ApplicationCapabilityImplementation<import('@archimancy/archimancy').ApplicationContainerRegistryProvider>;
  readonly maximumConcurrency?: number;
  readonly maximumDuration?: string;
  readonly resultRetentionSeconds?: number;
}

/** Explicit typed dependency-injection context for a product bound to a shared EKS platform. */
export interface AgenticPlatformContext {
  readonly application: string;
  readonly namespace: string;
  readonly bindings: ApplicationEksProductBindings;
  database(id: string): ReturnType<typeof Database.externalPostgres>;
  identity(): ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>;
  objects(): ReturnType<typeof ObjectStorage.s3>;
  lakehouseDataset(options?: AgenticPlatformLakehouseDatasetOptions): ReturnType<typeof Lakehouse.icebergDataset>;
  lakehouseQueries(options?: AgenticPlatformLakehouseQueriesOptions): ReturnType<typeof Lakehouse.icebergQueries>;
  lakehouse(options?: AgenticPlatformLakehouseOptions): {
    readonly dataset: ReturnType<typeof Lakehouse.icebergDataset>;
    readonly queries: ReturnType<typeof Lakehouse.icebergQueries>;
  };
  actorRuntime(): ReturnType<typeof ActorRuntime.rivet>;
  rivetActors(options?: { readonly pool?: string }): ReturnType<typeof ActorRuntime.rivet>;
  eventLog(options?: {
    readonly actorRuntime?: ReturnType<typeof ActorRuntime.rivet>;
  }): ApplicationCapabilityImplementation<ApplicationEventLogProvider>;
  jetStreamEventLog(): ReturnType<typeof EventLog.jetStream>;
  rivetEventLog(options?: {
    readonly actorRuntime?: ReturnType<typeof ActorRuntime.rivet>;
    readonly stream?: string;
    readonly pool?: string;
  }): ReturnType<typeof EventLog.rivet>;
  workflows(options?: AgenticRivetWorkflowOptions): ApplicationCapabilityImplementation<ApplicationWorkflowEngineProvider>;
  rivetWorkflows(options?: AgenticRivetWorkflowOptions): ReturnType<typeof WorkflowEngine.rivet>;
  rivetScheduler(options?: {
    readonly actorRuntime?: ReturnType<typeof ActorRuntime.rivet>;
    readonly pool?: string;
    readonly namespace?: string;
  }): ReturnType<typeof Scheduler.rivet>;
  jobRuntime(options: AgenticPlatformJobRuntimeOptions): ReturnType<typeof JobRuntime.kubernetes>;
}

function platformDatabase(bindings: ApplicationEksProductBindings, id: string) {
  const database = bindings.databases.find(binding => binding.id === id);
  if (!database) throw new Error(`PRODUCT_DATABASE_BINDING_UNRESOLVED: the platform plan declares no database ${id}.`);
  const namespace = database.host.split('.')[1];
  return Database.externalPostgres({
    name: database.id,
    database: database.database,
    ...(database.cluster && namespace ? {
      clusterName: database.cluster,
      cluster: { apiVersion: 'postgresql.cnpg.io/v1', kind: 'Cluster', name: database.cluster, namespace },
    } : {}),
    connection: { secretName: database.connectionSecret.name, namespace: bindings.namespace, key: database.connectionSecret.key },
  });
}

function platformIdentity(bindings: ApplicationEksProductBindings, context: AgenticProfileContext) {
  const identity = bindings.identity;
  if (!identity) throw new Error('PRODUCT_IDENTITY_BINDING_UNRESOLVED: the platform plan declares no identity installation.');
  const endpoints = {
    ARCHIMANCY_APPLICATION_NAME: context.application,
    ARCHIMANCY_ORY_KRATOS_ISSUER: identity.issuer,
    ARCHIMANCY_ORY_KRATOS_PUBLIC_URL: identity.kratos.publicUrl,
    ARCHIMANCY_ORY_KRATOS_ADMIN_URL: identity.kratos.adminUrl,
    ARCHIMANCY_ORY_HYDRA_PUBLIC_URL: identity.hydra.publicUrl,
    ARCHIMANCY_ORY_HYDRA_ADMIN_URL: identity.hydra.adminUrl,
    ...(identity.flows
      ? {
          ARCHIMANCY_IDENTITY_RECOVERY_ENABLED: String(identity.flows.recovery),
          ARCHIMANCY_IDENTITY_VERIFICATION_ENABLED: String(identity.flows.verification),
        }
      : {}),
  };
  const grants = bindings.machineIdentity?.grants;
  if (!grants?.length) return agenticStarterOryConnection(endpoints);
  const provider: ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult> = {
    kind: 'identity-provider', authenticationMode: 'provider-evidence',
    authenticate: authenticateAgenticPlatformOryRequest,
    authenticateOptional: authenticateOptionalAgenticPlatformOryRequest,
    handle: handleAgenticStarterOryIdentityRequest,
    ready: readyAgenticPlatformOryIdentity,
  };
  agenticExternalIdentityEnvironment.set(provider, Object.freeze({ ...endpoints, ARCHIMANCY_ORY_MACHINE_GRANTS: JSON.stringify(grants) }));
  return provider;
}

function platformObjects(bindings: ApplicationEksProductBindings) {
  const objects = bindings.objects;
  if (!objects) throw new Error('PRODUCT_OBJECTS_BINDING_UNRESOLVED: the platform plan declares no object storage binding.');
  return ObjectStorage.s3({
    bucket: objects.bucket,
    region: objects.region,
    prefix: objects.prefix,
    ownership: 'external',
  });
}

function platformLakehouseDataset(
  bindings: ApplicationEksProductBindings,
  options: AgenticPlatformLakehouseDatasetOptions = {},
): ReturnType<typeof Lakehouse.icebergDataset> {
  const lakehouse = bindings.lakehouse;
  if (!lakehouse) {
    throw new Error('PRODUCT_LAKEHOUSE_BINDING_UNRESOLVED: the platform plan declares no lakehouse binding.');
  }
  return Lakehouse.icebergDataset({
    catalog: {
      kind: 's3-tables',
      tableBucketArn: lakehouse.tableBucketArn,
      region: lakehouse.region,
      endpoint: lakehouse.endpoint,
      namespace: options.namespace ?? lakehouse.namespace,
      table: options.table ?? `${bindings.application}_dataset`,
    },
    ...(options.engine !== undefined ? { engine: options.engine } : {}),
    ...(options.schemaRevision !== undefined ? { schemaRevision: options.schemaRevision } : {}),
    ...(options.cursorSecretEnvironment !== undefined ? { cursorSecretEnvironment: options.cursorSecretEnvironment } : {}),
    ...(options.maximumObjectsPerSnapshot !== undefined ? { maximumObjectsPerSnapshot: options.maximumObjectsPerSnapshot } : {}),
    ...(options.retainedSnapshots !== undefined ? { retainedSnapshots: options.retainedSnapshots } : {}),
  });
}

function platformLakehouseQueries(
  bindings: ApplicationEksProductBindings,
  options: AgenticPlatformLakehouseQueriesOptions = {},
): ReturnType<typeof Lakehouse.icebergQueries> {
  const lakehouse = bindings.lakehouse;
  if (!lakehouse) {
    throw new Error('PRODUCT_LAKEHOUSE_BINDING_UNRESOLVED: the platform plan declares no lakehouse binding.');
  }
  return Lakehouse.icebergQueries({
    catalog: {
      kind: 's3-tables',
      tableBucketArn: lakehouse.tableBucketArn,
      region: lakehouse.region,
      endpoint: lakehouse.endpoint,
      namespace: options.namespace ?? lakehouse.namespace,
      table: options.table ?? `${bindings.application}_dataset`,
    },
    ...(options.engine !== undefined ? { engine: options.engine } : {}),
    ...(options.maximumRows !== undefined ? { maximumRows: options.maximumRows } : {}),
    ...(options.maximumScannedBytes !== undefined ? { maximumScannedBytes: options.maximumScannedBytes } : {}),
    ...(options.maximumConcurrentQueries !== undefined ? { maximumConcurrentQueries: options.maximumConcurrentQueries } : {}),
  });
}

function platformLakehouse(
  bindings: ApplicationEksProductBindings,
  options: AgenticPlatformLakehouseOptions = {},
): {
  readonly dataset: ReturnType<typeof Lakehouse.icebergDataset>;
  readonly queries: ReturnType<typeof Lakehouse.icebergQueries>;
} {
  return Object.freeze({
    dataset: platformLakehouseDataset(bindings, options),
    queries: platformLakehouseQueries(bindings, options),
  });
}

function platformRivetActors(
  bindings: ApplicationEksProductBindings,
  options?: { readonly pool?: string },
): ReturnType<typeof ActorRuntime.rivet> {
  const actorRuntime = bindings.actorRuntime;
  if (actorRuntime?.kind !== 'rivet') {
    throw new Error('PRODUCT_ACTOR_RUNTIME_BINDING_UNRESOLVED: the platform plan declares no Rivet actorRuntime binding.');
  }
  return ActorRuntime.rivet({
    endpoint: actorRuntime.endpoint,
    namespace: actorRuntime.namespace,
    pool: options?.pool ?? actorRuntime.pool,
    token: {
      secret: { apiVersion: 'v1', kind: 'Secret', name: actorRuntime.tokenSecret.name, namespace: bindings.namespace },
      key: actorRuntime.tokenSecret.key,
    },
  });
}

function platformJetStreamEventLog(
  bindings: ApplicationEksProductBindings,
  context: AgenticProfileContext,
): ReturnType<typeof EventLog.jetStream> {
  const eventLog = bindings.eventLog;
  if (eventLog?.kind !== 'jetstream') {
    throw new Error('PRODUCT_EVENT_LOG_BINDING_UNRESOLVED: the platform plan declares no JetStream eventLog binding.');
  }
  return EventLog.jetStream({
    name: `${context.application}-events`,
    namespace: context.namespace,
    provision: false,
    servers: [eventLog.server],
    stream: eventLog.stream,
    subjectPrefix: eventLog.subjectPrefix,
    connectionSecret: { apiVersion: 'v1', kind: 'Secret', name: eventLog.connectionSecret.name, namespace: context.namespace },
    authMode: 'credentials',
    credentialsKey: eventLog.connectionSecret.key,
    inboxPrefix: eventLog.inboxPrefix,
  });
}

function platformRivetEventLog(
  bindings: ApplicationEksProductBindings,
  options?: {
    readonly actorRuntime?: ReturnType<typeof ActorRuntime.rivet>;
    readonly stream?: string;
    readonly pool?: string;
    readonly shards?: number;
    readonly lanes?: readonly string[];
    readonly drainLegacyStream?: boolean;
    readonly retentionSeconds?: number;
  },
): ReturnType<typeof EventLog.rivet> {
  const eventLog = bindings.eventLog;
  if (eventLog?.kind !== 'rivet') {
    throw new Error('PRODUCT_EVENT_LOG_BINDING_UNRESOLVED: the platform plan declares no Rivet eventLog binding.');
  }
  const actorRuntime = options?.actorRuntime ?? (bindings.actorRuntime?.kind === 'rivet' ? platformRivetActors(bindings) : undefined);
  if (!actorRuntime) {
    throw new Error('PRODUCT_EVENT_LOG_ACTOR_RUNTIME_REQUIRED: platform EventLog kind "rivet" requires an explicit ActorRuntime.rivet binding.');
  }
  const shards = options?.shards ?? eventLog.shards;
  const lanes = options?.lanes ?? eventLog.lanes;
  const drainLegacyStream = options?.drainLegacyStream ?? eventLog.drainLegacyStream;
  const retentionSeconds = options?.retentionSeconds ?? eventLog.retentionSeconds;
  return EventLog.rivet({
    stream: options?.stream ?? eventLog.stream,
    pool: options?.pool ?? eventLog.pool,
    actorRuntime,
    ...(shards !== undefined ? { shards } : {}),
    ...(lanes !== undefined ? { lanes } : {}),
    ...(drainLegacyStream !== undefined ? { drainLegacyStream } : {}),
    ...(retentionSeconds !== undefined ? { retentionSeconds } : {}),
  });
}

function platformEventLog(
  bindings: ApplicationEksProductBindings,
  context: AgenticProfileContext,
  options?: { readonly actorRuntime?: ReturnType<typeof ActorRuntime.rivet> },
): ApplicationCapabilityImplementation<ApplicationEventLogProvider> {
  const eventLog = bindings.eventLog;
  if (!eventLog) {
    throw new Error('PRODUCT_EVENT_LOG_BINDING_UNRESOLVED: the platform plan declares no eventLog binding.');
  }
  switch (eventLog.kind) {
    case 'jetstream':
      return platformJetStreamEventLog(bindings, context);
    case 'rivet':
      return platformRivetEventLog(bindings, options);
  }
}

function platformRivetWorkflows(
  bindings: ApplicationEksProductBindings,
  options?: AgenticRivetWorkflowOptions,
) {
  const workflows = bindings.workflows;
  if (workflows?.kind !== 'rivet') {
    throw new Error('PRODUCT_WORKFLOW_ENGINE_BINDING_UNRESOLVED: the platform plan declares no Rivet workflowEngine binding.');
  }
  const actorRuntime = options?.actorRuntime ?? (bindings.actorRuntime?.kind === 'rivet' ? platformRivetActors(bindings) : undefined);
  if (!actorRuntime) {
    throw new Error('PRODUCT_WORKFLOW_ENGINE_ACTOR_RUNTIME_REQUIRED: platform WorkflowEngine kind "rivet" requires an explicit ActorRuntime.rivet binding.');
  }
  return WorkflowEngine.rivet({
    pool: options?.pool ?? workflows.pool,
    namespace: workflows.namespace,
    actorRuntime,
    ...rivetRetentionFields(options),
  });
}

function platformRivetScheduler(
  bindings: ApplicationEksProductBindings,
  options?: {
    readonly actorRuntime?: ReturnType<typeof ActorRuntime.rivet>;
    readonly pool?: string;
    readonly namespace?: string;
  },
) {
  const actorRuntime = options?.actorRuntime ?? (bindings.actorRuntime?.kind === 'rivet' ? platformRivetActors(bindings) : undefined);
  if (!actorRuntime) {
    throw new Error('PRODUCT_SCHEDULER_ACTOR_RUNTIME_REQUIRED: platform Scheduler.rivet requires an explicit ActorRuntime.rivet binding.');
  }
  const namespace = options?.namespace
    ?? (bindings.workflows?.kind === 'rivet' ? bindings.workflows.namespace : undefined)
    ?? (bindings.actorRuntime?.kind === 'rivet' ? bindings.actorRuntime.namespace : undefined);
  return Scheduler.rivet({
    ...(options?.pool ? { pool: options.pool } : {}),
    ...(namespace ? { namespace } : {}),
    actorRuntime,
  });
}

function platformWorkflows(
  bindings: ApplicationEksProductBindings,
  context: AgenticProfileContext,
  options?: AgenticRivetWorkflowOptions,
): ApplicationCapabilityImplementation<ApplicationWorkflowEngineProvider> {
  const workflows = bindings.workflows;
  if (!workflows) {
    throw new Error('PRODUCT_WORKFLOW_ENGINE_BINDING_UNRESOLVED: the platform plan declares no workflowEngine binding.');
  }
  switch (workflows.kind) {
    case 'hatchet':
      return AgenticExternal.workflows({
        hostPort: workflows.hostPort,
        apiUrl: workflows.apiUrl,
        tokenSecretName: workflows.tokenSecret.name,
        tokenKey: workflows.tokenSecret.key,
      }, context);
    case 'rivet':
      return platformRivetWorkflows(bindings, options);
  }
}

function isRivetActorRuntimeImplementation(
  value: ApplicationCapabilityImplementation<ApplicationActorRuntimeProvider> | undefined,
): value is ReturnType<typeof ActorRuntime.rivet> {
  return value?.kind === 'rivet-actors';
}

function isHatchetWorkflowEngineImplementation(
  value: ApplicationCapabilityImplementation<ApplicationWorkflowEngineProvider> | undefined,
): value is ReturnType<typeof WorkflowEngine.hatchet> {
  return value?.kind === 'hatchet';
}

function isRivetWorkflowEngineImplementation(
  value: ApplicationCapabilityImplementation<ApplicationWorkflowEngineProvider> | undefined,
): value is ReturnType<typeof WorkflowEngine.rivet> {
  return value?.kind === 'rivet-workflows';
}

function platformJobRuntime(
  bindings: ApplicationEksProductBindings,
  context: AgenticProfileContext,
  options: AgenticPlatformJobRuntimeOptions,
): ReturnType<typeof JobRuntime.kubernetes> {
  if (!bindings.jobRuntime) {
    throw new Error('PRODUCT_JOB_RUNTIME_BINDING_UNRESOLVED: the platform plan declares no jobRuntime binding.');
  }
  const database = options.database ?? platformDatabase(bindings, 'primary');
  const registry = options.registry ?? (bindings.registry
    ? ContainerRegistry.ecr({
        account: AWS.account({
          accountId: bindings.registry.accountId,
          region: bindings.registry.region,
          credentials: secret.env.optional('AWS_CREDENTIALS'),
        }),
        repositoryPrefix: bindings.registry.repositoryPrefix,
      })
    : undefined);
  if (!registry) {
    throw new Error('PRODUCT_REGISTRY_BINDING_UNRESOLVED: JobRuntime.kubernetes requires a container registry binding.');
  }
  const cluster = KubernetesCluster.current();
  return JobRuntime.kubernetes({
    cluster,
    namespace: bindings.jobRuntime.namespace ?? context.namespace,
    ...(options.maximumConcurrency !== undefined ? { maximumConcurrency: options.maximumConcurrency } : {}),
    ...(options.maximumDuration !== undefined ? { maximumDuration: options.maximumDuration } : {}),
    ...(options.resultRetentionSeconds !== undefined ? { resultRetentionSeconds: options.resultRetentionSeconds } : {}),
    queue: options.queue,
    executionHost: FiniteExecutionHost.kubernetes({ cluster, registry }),
    results: JobResultStore.postgres({ database }),
    scheduler: options.scheduler ?? Scheduler.postgres({ database }),
    events: options.events,
  });
}

export const AgenticPlatform = Object.freeze({
  database: platformDatabase,
  /** Connect the selected profile to its product plan's Ory services. */
  identity: platformIdentity,
  objects: platformObjects,
  lakehouseDataset: platformLakehouseDataset,
  lakehouseQueries: platformLakehouseQueries,
  lakehouse: platformLakehouse,
  rivetActors: platformRivetActors,
  jetStreamEventLog: platformJetStreamEventLog,
  rivetEventLog: platformRivetEventLog,
  eventLog: platformEventLog,
  workflows: platformWorkflows,
  rivetWorkflows: platformRivetWorkflows,
  rivetScheduler: platformRivetScheduler,
  jobRuntime: platformJobRuntime,
  /** Create an explicit typed DI context bound to the product plan's EKS bindings. */
  context(bindings: ApplicationEksProductBindings, context: AgenticProfileContext): AgenticPlatformContext {
    return Object.freeze({
      application: context.application,
      namespace: context.namespace,
      bindings,
      database: (id: string) => platformDatabase(bindings, id),
      identity: () => platformIdentity(bindings, context),
      objects: () => platformObjects(bindings),
      lakehouseDataset: (options?: AgenticPlatformLakehouseDatasetOptions) => platformLakehouseDataset(bindings, options),
      lakehouseQueries: (options?: AgenticPlatformLakehouseQueriesOptions) => platformLakehouseQueries(bindings, options),
      lakehouse: (options?: AgenticPlatformLakehouseOptions) => platformLakehouse(bindings, options),
      actorRuntime: () => platformRivetActors(bindings),
      rivetActors: (options?: { readonly pool?: string }) => platformRivetActors(bindings, options),
      eventLog: (options?: { readonly actorRuntime?: ReturnType<typeof ActorRuntime.rivet> }) =>
        platformEventLog(bindings, context, options),
      jetStreamEventLog: () => platformJetStreamEventLog(bindings, context),
      rivetEventLog: (options?: {
        readonly actorRuntime?: ReturnType<typeof ActorRuntime.rivet>;
        readonly stream?: string;
        readonly pool?: string;
      }) => platformRivetEventLog(bindings, options),
      workflows: (options?: AgenticRivetWorkflowOptions) => platformWorkflows(bindings, context, options),
      rivetWorkflows: (options?: AgenticRivetWorkflowOptions) => platformRivetWorkflows(bindings, options),
      rivetScheduler: (options?: {
        readonly actorRuntime?: ReturnType<typeof ActorRuntime.rivet>;
        readonly pool?: string;
        readonly namespace?: string;
      }) => platformRivetScheduler(bindings, options),
      jobRuntime: (options: AgenticPlatformJobRuntimeOptions) => platformJobRuntime(bindings, context, options),
    });
  },
});

function agenticManagedWebSearch(
  spec: AgenticManagedWebSearch | undefined,
  context: AgenticProfileContext,
): ReturnType<typeof SearxngWebSearch.managed> {
  if (!spec) {
    throw new Error(
      'Kubernetes Agentic Start profiles require providers.webSearch with a reference to an existing SearXNG secret.',
    );
  }
  const name = applicationValueDefault(
    spec.name,
    `${context.application}-web-search`,
  );
  const { engineNames } = spec;
  return SearxngWebSearch.managed({
    name,
    namespace: applicationValueDefault(
      spec.namespace,
      `${context.application}-web-search-system`,
    ),
    secretKeyRef: {
      name: spec.secretName,
      key: applicationValueDefault(spec.secretKey, 'secret_key'),
    },
    ...(spec.replicas !== undefined ? { replicas: spec.replicas } : {}),
    ...(spec.redisUrl ? { redisUrl: spec.redisUrl } : {}),
    ...(engineNames !== undefined ? { engineNames } : {}),
  });
}

function agenticManagedResearchEvidence(
  context: AgenticProfileContext,
): ApplicationResearchEvidenceProvider {
  return PostgresResearchEvidence.create({
    connectionEnvName: 'ARCHIMANCY_RESEARCH_DATABASE_URL',
    schema: 'archimancy_research',
    storeIdentity: `postgres:${context.application}:research`,
    connectionSecret: {
      name: `${context.application}-db-app`,
      namespace: context.namespace,
      key: 'uri',
    },
  });
}

function agenticExternalResearchEvidence(
  spec: Extract<AgenticInstallationSpec, { readonly profile: 'external' }>,
  context: AgenticProfileContext,
): ApplicationResearchEvidenceProvider {
  return PostgresResearchEvidence.create({
    connectionEnvName: 'ARCHIMANCY_RESEARCH_DATABASE_URL',
    schema: 'archimancy_research',
    storeIdentity: `postgres:${context.application}:research`,
    connectionSecret: {
      name: spec.providers.database.connectionSecretName,
      namespace: context.namespace,
      key: applicationValueDefault(
        spec.providers.database.connectionSecretKey,
        'uri',
      ),
    },
  });
}

/**
 * Maintained exhaustive profile wiring for the Agentic Start.
 *
 * Applications provide their logical schema and the two identity adapters
 * whose policy is necessarily application-owned. The Start owns the
 * repetitive provider qualifications, exhaustive branches, defaults, and
 * database promotion boundary.
 */
/**
 * The shared command processor's placement for the primary database. Only values the application states are
 * forwarded: the framework supplies every other deployment default, and a stated working set is turned into the
 * memory request, limit and heap ceiling by the framework rather than here.
 */
function agenticCommandProcessor(processor: ConfigureAgenticProfilesOptions<Readonly<Record<string, unknown>>>['processor']): ApplicationProcessorOptions {
  const deployment = processor?.deployment;
  return {
    group: processor?.group ?? 'agentic-commands',
    ...(deployment?.replicas === undefined ? {} : { replicas: deployment.replicas }),
    ...(deployment?.concurrency === undefined ? {} : { concurrency: deployment.concurrency }),
    ...(deployment?.maxInFlight === undefined ? {} : { maxAckPending: deployment.maxInFlight }),
    ...(deployment?.workingSetMiB === undefined ? {} : { workingSetMiB: deployment.workingSetMiB }),
    ...(deployment?.memoryRequestMiB === undefined ? {} : { memoryRequestMiB: deployment.memoryRequestMiB }),
    ...(deployment?.resources === undefined ? {} : { resources: deployment.resources }),
  };
}

export function configureAgenticProfiles<
  TSchema extends Readonly<Record<string, unknown>>,
>(
  application: KubernetesApplicationBuilder<
    AgenticInstallationSpec,
    { readonly ready: boolean }
  >,
  options: ConfigureAgenticProfilesOptions<TSchema>,
) {
  const deployment = application.profile(
    application.installation.spec,
    'profile',
    {
      variants: [
        'starter',
        'developer',
        'dedicated',
        'external',
      ] as const,
    },
  );
  const PrimaryDatabase = TransactionalDatabase.named('primary');
  const AnalyticsStore = AnalyticalDatabase.named('primary');
  const EventTransport = EventLog.named('primary');
  const ApplicationObjects = ObjectStorage.named('primary');
  const ApplicationSearch = Search.named('primary');
  const ApplicationWorkflows = WorkflowEngine.named('primary');
  const PrimaryIdentity = IdentityProvider.named('primary');
  const PrimaryPayments = PaymentProvider.named('primary');
  const TransactionalNotifications = NotificationDelivery.named('transactional');
  const ResearchWeb = AgenticResearch.search;
  const ResearchSources = AgenticResearch.retrieve;
  const ResearchRecords = AgenticResearch.evidence;
  const Inference = AI.named('inference');
  const HistoricalDataset = LakehouseDataset.named('historical-usage');
  const HistoricalQueries = LakehouseQuery.named('historical-usage');
  const ApplicationObservability = Observability.named('primary');
  const applicationName = options.application ?? application.name;
  const namespace = options.namespace ?? application.namespace ?? `${application.name}-system`;
  const profileContext = {
    application: applicationName,
    namespace,
  } as const;
  const historyBucket = `${applicationName}-history`;
  const historyCatalog = `${applicationName.replace(/[^a-zA-Z0-9_]+/gu, '_')}_history`;

  // Runtime topology is selected by the deployment target, independently of
  // product profile. Feature source consumes only the qualified capabilities.
  // Kubernetes deliberately has no implicit lakehouse branch. The v0.8 target
  // contract requires an individually qualified external engine; selecting an
  // AWS-shaped provider without endpoint and credential authority would only
  // defer an unsupported topology into runtime failures.
  const observability = application
    .provide(ApplicationObservability)
    .local(() => Observability.local())
    .awsLocal(() => Observability.cloudWatch({ region: 'us-east-1' }))
    .aws(() => Observability.cloudWatch({ region: 'us-east-1' }))
    .kubernetes(() => Observability.clickStack({
      // ClickStack's API key is consumed by the application workloads as a
      // kubelet Secret projection. Kubernetes cannot mount a Secret across
      // namespaces, so the maintained starter deliberately co-locates this
      // application-owned provider with those workloads. Applications that
      // isolate observability must supply an explicit Secret replication
      // authority instead of receiving a silently broken deployment.
      namespace,
      storageSize: '20Gi',
    }));

  const platformBindings = options.platformBindings;
  const platformHistoricalDataset = platformBindings?.lakehouse
    ? () => platformLakehouseDataset(platformBindings, { table: 'historical_usage', schemaRevision: 'v1' })
    : undefined;
  const platformHistoricalQueries = platformBindings?.lakehouse
    ? () => platformLakehouseQueries(platformBindings, {
        table: 'historical_usage',
        maximumRows: 1_000,
        maximumScannedBytes: 64 * 1024 * 1024,
      })
    : undefined;

  application
    .provide(HistoricalDataset)
    .local(() => Lakehouse.duckdbDataset({
      root: '.archimancy/state/lakehouse/historical-usage',
      schemaRevision: 'v1',
    }))
    .awsLocal(() => Lakehouse.s3Dataset({
      bucket: historyBucket,
      prefix: 'lakehouse/historical-usage',
      region: 'us-east-1',
      catalog: historyCatalog,
      schemaRevision: 'v1',
    }))
    .aws(() => Lakehouse.s3Dataset({
      bucket: historyBucket,
      prefix: 'lakehouse/historical-usage',
      region: 'us-east-1',
      catalog: historyCatalog,
      schemaRevision: 'v1',
    }))
    .kubernetes(platformHistoricalDataset ?? (() => Lakehouse.datasetProviderRequired({
      reason: 'Kubernetes historical usage requires an individually qualified external lakehouse provider.',
    })));

  application
    .provide(HistoricalQueries)
    .local(() => Lakehouse.duckdbQueries({
      maximumRows: 1_000,
      maximumScannedBytes: 64 * 1024 * 1024,
    }))
    .awsLocal(() => Lakehouse.athenaQueries({
      workgroup: `${applicationName}-history`,
      region: 'us-east-1',
      resultLocation: `s3://${historyBucket}/queries/`,
    }))
    .aws(() => Lakehouse.athenaQueries({
      workgroup: `${applicationName}-history`,
      region: 'us-east-1',
      resultLocation: `s3://${historyBucket}/queries/`,
    }))
    .kubernetes(platformHistoricalQueries ?? (() => Lakehouse.queryProviderRequired({
      reason: 'Kubernetes historical queries require an individually qualified external lakehouse provider.',
    })));

  // A deployment bound to a shared platform's database uses it whatever the installation variant says: a variant's own
  // local database (a CNPG Cluster, say) must not be instantiated beside the platform's.
  const platformDatabase = platformBindings ? () => AgenticPlatform.database(platformBindings, 'primary') : undefined;
  deployment
    .provide(PrimaryDatabase)
    .starter(platformDatabase ?? (() => AgenticStarter.database(profileContext, options.managedDatabaseMaxConnections)))
    .developer(platformDatabase ?? (() => AgenticStarter.database(profileContext, options.managedDatabaseMaxConnections)))
    .dedicated(platformDatabase ?? (() => AgenticDedicated.database(profileContext, options.managedDatabaseMaxConnections)))
    .external(platformDatabase ?? ((spec) => AgenticExternal.database(spec.providers.database, profileContext)))
    .exhaustive();

  const primaryDatabase = application.inject(PrimaryDatabase);

  deployment
    .provide(AnalyticsStore)
    .starter(() => AgenticStarter.analytics(primaryDatabase))
    .developer(() => AgenticStarter.analytics(primaryDatabase))
    .dedicated(() => AgenticDedicated.analytics(profileContext))
    .external((spec) =>
      AgenticExternal.analytics(spec.providers.analytics, profileContext),
    )
    .exhaustive();

  deployment
    .provide(EventTransport)
    .starter(() => AgenticStarter.events(profileContext))
    .developer(() => AgenticStarter.events(profileContext))
    .dedicated(() => AgenticDedicated.events(profileContext))
    .external((spec) =>
      AgenticExternal.events(spec.providers.events, profileContext),
    )
    .exhaustive();

  deployment
    .provide(ApplicationObjects)
    .starter(() => AgenticStarter.objects(profileContext))
    .developer(() => AgenticStarter.objects(profileContext))
    .dedicated((spec) =>
      AgenticDedicated.objects(profileContext, spec.providers.objects),
    )
    .external((spec) =>
      AgenticExternal.objects(spec.providers.objects, profileContext),
    )
    .exhaustive();

  deployment
    .provide(ApplicationWorkflows)
    .starter(() => AgenticStarter.workflows(profileContext))
    .developer(() => AgenticStarter.workflows(profileContext))
    .dedicated(() => AgenticDedicated.workflows(profileContext))
    .external((spec) =>
      AgenticExternal.workflows(spec.providers.workflows, profileContext),
    )
    .exhaustive();

  deployment
    .provide(ApplicationSearch)
    .starter(() => AgenticStarter.search(primaryDatabase))
    .developer(() => AgenticStarter.search(primaryDatabase))
    .dedicated(() => AgenticDedicated.search(profileContext))
    .external((spec) =>
      AgenticExternal.search(spec.providers.search, profileContext),
    )
    .exhaustive();

  const selectKubernetesOr = <TValue>(
    kubernetes: () => TValue,
    fallback: () => TValue,
  ) => application.selectTarget({
    local: fallback,
    awsLocal: fallback,
    aws: fallback,
    kubernetes,
  });

  deployment
    .provide(Inference)
    .starter(() =>
      options.starterInference?.() ?? AgenticStarter.inference(),
    )
    .developer((spec) => options.developerInference?.(spec, profileContext)
      ?? selectKubernetesOr(
        () => AgenticDeveloper.inference(spec.providers.inference, profileContext),
        () => AgenticExternal.inference(spec.providers.inference, profileContext),
      ))
    .dedicated((spec) => selectKubernetesOr(
      () => AgenticDedicated.inference(spec.providers.inference, profileContext),
      () => AgenticExternal.inference(spec.providers.inference, profileContext),
    ))
    .external((spec) =>
      options.externalInference?.(spec, profileContext)
        ?? AgenticExternal.inference(spec.providers.inference, profileContext),
    )
    .exhaustive();

  deployment
    .provide(PrimaryIdentity)
    .starter(() =>
      agenticIdentityWithDatabase(
        options.starterIdentity?.(profileContext)
          ?? IdentityProvider.from(authenticateAgenticStarterRequest, {
          authenticateOptional: authenticateOptionalAgenticStarterRequest,
            handle: handleAgenticStarterIdentityRequest,
          }),
        primaryDatabase,
      ),
    )
    .developer(() =>
      agenticIdentityWithDatabase(
        options.developerIdentity?.(profileContext)
          ?? IdentityProvider.from(authenticateAgenticStarterRequest, {
          authenticateOptional: authenticateOptionalAgenticStarterRequest,
          handle: handleAgenticStarterIdentityRequest,
        }),
        primaryDatabase,
      ),
    )
    .dedicated((spec) =>
      agenticIdentityWithDatabase(
        options.dedicatedIdentity?.()
          ?? AgenticDedicated.identity(
            spec.providers.identity,
            profileContext,
          ),
        primaryDatabase,
      ),
    )
    .external((spec) =>
      agenticIdentityWithDatabase(
        options.externalIdentity?.(spec)
          ?? AgenticExternal.identity(spec.providers.identity),
        primaryDatabase,
      ),
    )
    .exhaustive();

  deployment
    .provide(PrimaryPayments)
    .starter(() => AgenticStarter.payments())
    .developer((spec) =>
      spec.providers.payments
        ? options.developerPayments?.(spec)
          ?? AgenticDeveloper.payments(spec.providers.payments, profileContext)
        : AgenticStarter.payments(),
    )
    .dedicated((spec) =>
      options.dedicatedPayments?.(spec)
        ?? AgenticDedicated.payments(spec.providers.payments, profileContext),
    )
    .external((spec) =>
      options.externalPayments?.(spec)
        ?? AgenticExternal.payments(spec.providers.payments, profileContext),
    )
    .exhaustive();

  deployment
    .provide(TransactionalNotifications)
    .starter(() => AgenticStarter.notifications())
    .developer((spec) =>
      spec.providers.notifications
        ? options.developerNotifications?.(spec)
          ?? AgenticDeveloper.notifications(
            spec.providers.notifications,
            profileContext,
          )
        : AgenticStarter.notifications(),
    )
    .dedicated((spec) =>
      options.dedicatedNotifications?.(spec)
        ?? AgenticDedicated.notifications(
          spec.providers.notifications,
          profileContext,
        ),
    )
    .external((spec) =>
      options.externalNotifications?.(spec)
        ?? AgenticExternal.notifications(
          spec.providers.notifications,
          profileContext,
        ),
    )
    .exhaustive();

  deployment
    .provide(ResearchWeb)
    .starter(() => AgenticStarter.webSearch())
    .developer((spec) =>
      options.developerWebSearch?.(spec)
        ?? selectKubernetesOr(
          () => agenticManagedWebSearch(spec.providers.webSearch, profileContext),
          () => AgenticStarter.webSearch(),
        ),
    )
    .dedicated((spec) =>
      options.dedicatedWebSearch?.(spec)
        ?? selectKubernetesOr(
          () => agenticManagedWebSearch(spec.providers.webSearch, profileContext),
          () => AgenticStarter.webSearch(),
        ),
    )
    .external((spec) =>
      options.externalWebSearch?.(spec)
        ?? AgenticExternal.webSearch(spec.providers.webSearch),
    )
    .exhaustive();

  deployment
    .provide(ResearchSources)
    .starter(() => AgenticStarter.sourceRetriever())
    .developer((spec) =>
      options.developerSourceRetriever?.(spec)
        ?? selectKubernetesOr(
          () => BoundedHttpSourceRetriever.create(),
          () => AgenticStarter.sourceRetriever(),
        ),
    )
    .dedicated((spec) =>
      options.dedicatedSourceRetriever?.(spec)
        ?? selectKubernetesOr(
          () => BoundedHttpSourceRetriever.create(),
          () => AgenticStarter.sourceRetriever(),
        ),
    )
    .external((spec) =>
      options.externalSourceRetriever?.(spec)
        ?? BoundedHttpSourceRetriever.create(),
    )
    .exhaustive();

  deployment
    .provide(ResearchRecords)
    .starter(() => AgenticStarter.researchEvidence())
    .developer((spec) =>
      options.developerResearchEvidence?.(spec)
        ?? selectKubernetesOr(
          () => agenticManagedResearchEvidence(profileContext),
          () => AgenticStarter.researchEvidence(),
        ),
    )
    .dedicated((spec) =>
      options.dedicatedResearchEvidence?.(spec)
        ?? selectKubernetesOr(
          () => agenticManagedResearchEvidence(profileContext),
          () => AgenticStarter.researchEvidence(),
        ),
    )
    .external((spec) =>
      options.externalResearchEvidence?.(spec)
        ?? agenticExternalResearchEvidence(spec, profileContext),
    )
    .exhaustive();

  const analytics = application.inject(AnalyticsStore);
  const eventLog = application.inject(EventTransport);
  const objects = application.inject(ApplicationObjects);
  const search = application.inject(ApplicationSearch);
  const workflows = application.inject(ApplicationWorkflows);
  const inference = application.inject(Inference);
  const identity = application.inject(PrimaryIdentity);
  const payments = application.inject(PrimaryPayments);
  const notifications = application.inject(TransactionalNotifications);
  const webSearch = application.inject(ResearchWeb);
  const sourceRetriever = application.inject(ResearchSources);
  const researchEvidence = application.inject(ResearchRecords);
  // Every maintained Agentic profile uses Hatchet as its workflow authority.
  // Keep one scheduler bound through that selected capability so second-precision
  // one-time workflow starts never fall through to the Kubernetes CronJob
  // fallback in compatibility applications that have not yet promoted every
  // provider into a target-free assembly profile.
  application
    .provide(Scheduler)
    .local(() => Scheduler.local())
    .awsLocal(() => Scheduler.eventBridge())
    .aws(() => Scheduler.eventBridge())
    .kubernetes(() => Scheduler.hatchet());
  application.defaults({
    database: primaryDatabase,
    analytics,
    eventLog,
    objects,
    search,
  });
  application.provide(WorkflowEngine, workflows);
  application.provide(IdentityProvider, identity);

  // Install the selected defaults before promoting the model schema. Promotion
  // creates built-in model operations immediately, so deferring defaults until
  // afterwards would permanently capture framework fallback providers in their
  // generated processors.
  const database = application.database.bind(
    options.databaseName ?? 'application',
    {
      provider: primaryDatabase,
      schema: options.schema ?? {},
      access: options.databaseAccess ?? postgres.rls({
        context: AgenticPrincipalScope,
        column: 'principalScope',
        default: 'global',
      }),
      ...(options.migrations ? { migrations: options.migrations } : {}),
      processor: agenticCommandProcessor(options.processor),
    },
  );

  return Object.freeze({
    database,
    /**
     * The same qualified provider binding used to promote `database`.
     * Server-only application extensions use this when a private runtime must
     * project the selected PostgreSQL authority; exposing the binding avoids
     * reconstructing a provider from the public Drizzle handle.
     */
    primaryDatabase,
    analytics,
    eventLog,
    objects,
    search,
    workflows,
    inference,
    identity,
    payments,
    notifications,
    webSearch,
    sourceRetriever,
    researchEvidence,
    observability,
    historicalDataset: HistoricalDataset,
    historicalQueries: HistoricalQueries,
  });
}

function agenticIdentityWithDatabase(
  provider: ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>,
  database: ApplicationProviderBinding<ApplicationTransactionalDatabaseProvider>,
): ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult> {
  if (applicationProviderPrivateRuntimeFor(provider)) {
    // The selected managed workload constructs this implementation. Its
    // private dependencies are already part of the implementation plan, so
    // authoring must not dereference or rewrap the inert placeholder.
    return bindApplicationIdentityProviderDatabaseDependency(
      provider,
      database,
    );
  }
  const options = {
    ...(provider.authenticateOptional ? { authenticateOptional: provider.authenticateOptional } : {}),
    ...(provider.infrastructure
      ? { infrastructure: provider.infrastructure }
      : {}),
    ...(provider.ready ? { ready: provider.ready } : {}),
    ...(provider.handle ? { handle: provider.handle } : {}),
    dependencies: { database },
  };
  // typecast-boundary: the declared admission mode selects its existing constructor; generated canonical admission still validates provider evidence.
  return provider.authenticationMode === 'provider-evidence'
    ? IdentityProvider.fromEvidence(provider.authenticate as ApplicationIdentityProvider<ApplicationRequestIdentityEvidence>['authenticate'], options)
    : IdentityProvider.from(provider.authenticate as ApplicationIdentityProvider['authenticate'], options);
}

function agenticStripePayments(
  spec: AgenticStripePayments,
  context: AgenticProfileContext,
): ApplicationPaymentProvider {
  const namespace = context.namespace;
  return StripePayments.fromSecret({
    ...(spec.endpoint ? { endpoint: spec.endpoint } : {}),
    secrets: {
      apiKey: {
        name: spec.secretName,
        namespace,
        key: applicationValueDefault(spec.apiKeyKey, 'apiKey'),
      },
      webhookSecret: {
        name: spec.secretName,
        namespace,
        key: applicationValueDefault(spec.webhookSecretKey, 'webhookSecret'),
      },
    },
    async resolveSecret(reference) {
      // Payment credentials are resolved only inside admitted server execution
      // and never enter the shared authoring graph.
      // static-import-exception: the runtime boundary must remain out of application discovery.
      const runtime = await import('@archimancy/start-agentic/payments-runtime');
      return runtime.resolveAgenticPaymentSecret(reference);
    },
  });
}

function agenticSmtpNotifications(
  spec: AgenticSmtpNotifications,
  context: AgenticProfileContext,
): ApplicationNotificationDeliveryProvider {
  return SmtpNotificationDelivery.fromSecret({
    host: spec.host,
    port: spec.port ?? (spec.secure ? 465 : 587),
    ...(spec.secure !== undefined ? { secure: spec.secure } : {}),
    sender: {
      email: spec.senderEmail,
      ...(spec.senderName ? { name: spec.senderName } : {}),
    },
    username: {
      name: spec.secretName,
      namespace: context.namespace,
      key: applicationValueDefault(spec.usernameKey, 'username'),
    },
    password: {
      name: spec.secretName,
      namespace: context.namespace,
      key: applicationValueDefault(spec.passwordKey, 'password'),
    },
    async resolveSecret(reference) {
      // static-import-exception: load credentials only inside the admitted server workload selected by dependency capture.
      const runtime = await import('@archimancy/start-agentic/notifications-runtime');
      return runtime.resolveAgenticNotificationSecret(reference);
    },
  });
}

function agenticAssemblyInference(
  value: ApplicationAIProvider,
  constructorExport: string,
  options?: { readonly deterministic?: boolean },
) {
  if (options?.deterministic && value.kind === 'ai-deterministic') {
    return defineApplicationCapabilityImplementation(AI, {
      provider: { package: '@archimancy/ai', export: constructorExport, version: '0.1.0' },
      runtimeAdapter: '@archimancy/runtime-ai',
      readiness: 'archimancy.ai.deterministic.readiness/v1alpha1',
      lifecycle: 'application',
      migration: 'archimancy.ai.deterministic.migration/v1alpha1',
      evidence: [`${constructorExport}.conformance`],
      maturity: 'stable',
      configuration: {
        kind: value.kind,
        production: value.production,
        ...(value.fixture === undefined
          ? {}
          : { fixture: canonicalJsonV1Value(value.fixture, canonicalJsonCompatibleV1Policy) }),
      },
      value,
    });
  }
  return defineApplicationCapabilityImplementation(AI, {
    provider: {
      package: '@archimancy/ai',
      export: constructorExport,
      version: '0.1.0',
    },
    runtimeAdapter: '@archimancy/runtime-ai',
    deploymentContributor: '@archimancy/deployment-typekro/providers/envoy-ai-gateway',
    readiness: 'archimancy.ai.envoy-ai-gateway.readiness/v1alpha1',
    lifecycle: 'application',
    migration: 'archimancy.ai.envoy-ai-gateway.migration/v1alpha1',
    evidence: ['AI.envoy.conformance'],
    maturity: 'beta',
    value,
  });
}

/** The maintained constructor owns metadata; callers supply an existing named token when inline composition needs qualification. */
function inspectableAgenticStarterIdentity<TIdentity extends ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>>(
  value: TIdentity,
  capability?: ApplicationQualifiedProviderToken<ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>>,
): ApplicationCapabilityImplementation<Omit<TIdentity, 'identified'> & {
  /** Optional server-side preserving association, after genuine verification. */
  authenticate: typeof authenticateAgenticStarterOryRequest;
  authenticateOptional: typeof authenticateOptionalAgenticStarterOryRequest;
  handle: typeof handleAgenticStarterOryIdentityRequest;
  ready: typeof readyAgenticStarterOryIdentity;
}> {
  let qualifiedName: string | undefined;
  if (capability !== undefined) {
    if (!capability || typeof capability !== 'object') throw new TypeError('AgenticStarter.identity qualification requires an IdentityProvider.named(...) token.');
    const qualification = capability.qualification;
    const name = qualification?.name;
    const revision = IdentityProvider.contract?.version;
    if (capability.kind !== 'applicationQualifiedProvider' || capability.base !== IdentityProvider
      || capability.name !== IdentityProvider.name || capability.contract !== IdentityProvider.contract
      || !qualification || qualification.apiVersion !== 'archimancy.providerQualification/v1alpha1'
      || qualification.capability !== IdentityProvider.name || qualification.compatibilityRevision !== revision
      || typeof name !== 'string' || !/^[a-z][a-z0-9]*(?:[._-][a-z0-9]+)*$/u.test(name)
      || qualification.key !== `${IdentityProvider.name}@${revision}:${name}`) {
      throw new TypeError('AgenticStarter.identity qualification requires an IdentityProvider.named(...) token.');
    }
    qualifiedName = name;
  }
  const environment = agenticExternalIdentityEnvironment.get(value);
  // Canonicalize only through the existing public named constructor. No caller
  // callback or synthesized qualification record becomes implementation authority.
  const token = qualifiedName === undefined ? IdentityProvider : IdentityProvider.named(qualifiedName);
  const implementation = defineApplicationCapabilityImplementation(token, {
    provider: { package: '@archimancy/start-agentic', export: 'AgenticStarter.identity', version: '0.1.0' },
    runtimeAdapter: '@archimancy/start-agentic/identity-runtime',
    readiness: 'archimancy.identity.agentic-start.readiness/v1alpha1',
    lifecycle: !value.infrastructure || value.infrastructure.provision === false
      ? 'external' : value.infrastructure.deletionPolicy === 'retain' ? 'retained' : 'application',
    migration: 'archimancy.identity.agentic-start.migration/v1alpha1',
    evidence: ['AgenticStart.identity.conformance'], maturity: 'beta',
    configuration: { kind: value.kind, ...(value.infrastructure ? { infrastructure: value.infrastructure } : {}),
      ...(environment ? { runtimeEnvironment: environment } : {}) } as unknown as JsonValue,
    value: { ...value,
      authenticate: authenticateAgenticStarterOryRequest,
      authenticateOptional: authenticateOptionalAgenticStarterOryRequest,
      handle: handleAgenticStarterOryIdentityRequest,
      ready: readyAgenticStarterOryIdentity,
    },
  });
  if (environment) agenticExternalIdentityEnvironment.set(implementation, environment);
  return implementation;
}

function agenticAssemblyIdentity(
  value: ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>,
  database: DatabaseBinding,
  identity: string,
  callbackCapability?: ApplicationQualifiedProviderToken<ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>>,
): ApplicationCapabilityImplementation<ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>> {
  const privateRuntime = applicationProviderPrivateRuntimeFor(value);
  const declared = applicationCapabilityImplementationSource(value);
  // A declaration whose deployment contributor runs the identity service (for
  // example a Local-owned Ory stack) keeps its provider, lifecycle and
  // contributor, as a private runtime does; re-declaring it under a profile
  // role would hand that service to nobody.
  if (privateRuntime || declared?.deploymentContributor !== undefined) {
    const databaseDependency = {
      slot: 'database',
      requirement: TransactionalDatabase,
      requiredGuarantees: ['transactions', 'strongReads'],
      operations: ['database.read', 'database.write'],
      input: databaseDependencyInput(database),
      visibility: 'explicitly-provided',
    } as const;
    const privateDependencySlots = new Set(
      (privateRuntime?.dependencies ?? []).map(({ slot }) => slot),
    );
    // The inert private runtime still owns its constructor dependencies.
    // Rewrapping an already declared implementation must carry only the
    // implementation-level dependencies that are not encoded by that runtime;
    // otherwise the same provider-private slot is declared twice.
    const declaredDependencies = (declared?.dependencies ?? []).filter(
      ({ slot }) => !privateDependencySlots.has(slot),
    );
    const dependencies = declaredDependencies.some(dependency => dependency.slot === 'database')
      ? declaredDependencies
      : [...declaredDependencies, databaseDependency];
    return defineApplicationCapabilityImplementation(callbackCapability ?? IdentityProvider, {
      provider: declared?.provider ?? {
          package: '@archimancy/archimancy',
          export: identity,
          version: '0.1.0',
        },
      ...(declared?.configuration === undefined ? {} : { configuration: declared.configuration }),
      ...(declared?.configurationDigest === undefined ? {} : { configurationDigest: declared.configurationDigest }),
      ...(declared?.configurationSources === undefined ? {} : { configurationSources: declared.configurationSources }),
      ...(declared?.guarantees === undefined ? {} : { guarantees: declared.guarantees }),
      runtimeAdapter: declared?.runtimeAdapter ?? '@archimancy/start-agentic/identity-runtime',
      ...(declared?.deploymentFamily === undefined ? {} : { deploymentFamily: declared.deploymentFamily }),
      ...(declared?.deploymentContributor === undefined ? {} : { deploymentContributor: declared.deploymentContributor }),
      readiness: declared?.readiness ?? 'archimancy.identity.agentic-start.readiness/v1alpha1',
      lifecycle: declared?.lifecycle ?? 'external',
      migration: declared?.migration ?? 'archimancy.identity.agentic-start.migration/v1alpha1',
      ...(declared?.evidence === undefined ? {} : { evidence: declared.evidence }),
      maturity: declared?.maturity ?? 'beta',
      dependencies,
      value,
    });
  }
  // Keep other identity constructors' existing profile callback projection.
  // This factory owns the endpoint metadata introduced at its public boundary.
  const constructorDeclaration = declared?.provider.package === '@archimancy/start-agentic'
    && declared.provider.export === 'AgenticStarter.identity' ? declared : undefined;
  const databaseDependency = {
    slot: 'database', requirement: TransactionalDatabase, requiredGuarantees: ['transactions', 'strongReads'],
    operations: ['database.read', 'database.write'], input: databaseDependencyInput(database),
    visibility: 'explicitly-provided',
  } as const;
  const dependencies = constructorDeclaration?.dependencies ?? [];
  const implementation = defineApplicationCapabilityImplementation(callbackCapability ?? IdentityProvider, {
    // Preserve established profile-role identities while carrying the constructor's
    // declared settings/dependencies; existing retained bindings do not get renamed.
    provider: { package: '@archimancy/archimancy', export: identity, version: '0.1.0' },
    runtimeAdapter: constructorDeclaration?.runtimeAdapter ?? '@archimancy/start-agentic/identity-runtime',
    readiness: constructorDeclaration?.readiness ?? 'archimancy.identity.agentic-start.readiness/v1alpha1',
    lifecycle: constructorDeclaration?.lifecycle ?? (!value.infrastructure || value.infrastructure.provision === false
      ? 'external' : value.infrastructure.deletionPolicy === 'retain' ? 'retained' : 'application'),
    migration: constructorDeclaration?.migration ?? 'archimancy.identity.agentic-start.migration/v1alpha1',
    evidence: constructorDeclaration?.evidence ?? ['AgenticStart.identity.conformance'], maturity: constructorDeclaration?.maturity ?? 'beta',
    ...(constructorDeclaration?.guarantees ? { guarantees: constructorDeclaration.guarantees } : {}),
    ...(constructorDeclaration?.deploymentFamily ? { deploymentFamily: constructorDeclaration.deploymentFamily } : {}),
    ...(constructorDeclaration?.deploymentContributor ? { deploymentContributor: constructorDeclaration.deploymentContributor } : {}),
    configuration: constructorDeclaration?.configuration ?? { kind: value.kind,
      ...(value.infrastructure ? { infrastructure: value.infrastructure } : {}),
      ...(agenticExternalIdentityEnvironment.has(value) ? { runtimeEnvironment: agenticExternalIdentityEnvironment.get(value) } : {}),
    } as unknown as JsonValue,
    ...(constructorDeclaration?.configurationDigest ? { configurationDigest: constructorDeclaration.configurationDigest } : {}),
    ...(constructorDeclaration?.configurationSources ? { configurationSources: constructorDeclaration.configurationSources } : {}),
    dependencies: dependencies.some(dependency => dependency.slot === 'database') ? dependencies : [...dependencies, databaseDependency],
    value,
  });
  return constructorDeclaration?.explicitIdentity ? implementation.identified(constructorDeclaration.explicitIdentity) : implementation;
}

function agenticAssemblyPayments(
  value: ApplicationPaymentProvider,
  constructorExport: string,
) {
  return defineApplicationCapabilityImplementation(PaymentProvider, {
    provider: {
      package: value.provider === 'stripe'
        ? '@archimancy/billing-stripe'
        : '@archimancy/billing',
      export: constructorExport,
      version: '0.1.0',
    },
    runtimeAdapter: '@archimancy/billing/runtime',
    readiness: `archimancy.billing.${value.provider}.readiness/v1alpha1`,
    lifecycle: 'application',
    migration: `archimancy.billing.${value.provider}.migration/v1alpha1`,
    evidence: [`${constructorExport}.conformance`],
    maturity: value.mode === 'live' ? 'beta' : 'stable',
    configuration: canonicalJsonV1Value(
      {
        provider: value.provider,
        kind: value.kind,
        mode: value.mode,
        capabilities: value.capabilities,
      },
      canonicalJsonCompatibleV1Policy,
    ),
    value,
  });
}

function agenticAssemblyNotifications(
  value: ApplicationNotificationDeliveryProvider,
  constructorExport: string,
) {
  const declared = applicationCapabilityImplementationSource(value);
  const implementation = defineApplicationCapabilityImplementation(NotificationDelivery, {
    provider: {
      package: value.provider === 'smtp'
        ? '@archimancy/notifications-smtp'
        : '@archimancy/notifications',
      export: constructorExport,
      version: '0.1.0',
    },
    runtimeAdapter: '@archimancy/notifications/runtime',
    readiness: `archimancy.notifications.${value.provider}.readiness/v1alpha1`,
    lifecycle: 'application',
    migration: `archimancy.notifications.${value.provider}.migration/v1alpha1`,
    evidence: [`${constructorExport}.conformance`],
    maturity: value.mode === 'live' ? 'beta' : 'stable',
    configuration: {
      provider: value.provider,
      kind: value.kind,
      mode: value.mode,
    },
    ...(declared ?? {}),
    value,
  });
  return declared?.explicitIdentity ? implementation.identified(declared.explicitIdentity) : implementation;
}

function agenticAssemblyWebSearch(
  value: ApplicationWebSearchProvider,
  constructorExport: string,
  overrides?: { readonly readinessKind?: string; readonly deployment?: JsonValue },
) {
  const deployment = overrides?.deployment ?? Reflect.get(value, 'deployment');
  const managed = value.kind === 'searxng'
    && value.mode === 'live'
    && deployment
    && typeof deployment === 'object'
    && Reflect.get(deployment, 'management') === 'typekro';
  const readinessKind = overrides?.readinessKind ?? value.kind;
  return defineApplicationCapabilityImplementation(AgenticResearch.search, {
    provider: {
      package: value.kind === 'searxng'
        ? '@archimancy/web-search-searxng'
        : '@archimancy/web-search',
      export: constructorExport,
      version: '0.1.0',
    },
    runtimeAdapter: value.kind === 'searxng'
      ? '@archimancy/web-search-searxng/runtime'
      : '@archimancy/web-search/runtime',
    ...(managed
      ? { deploymentContributor: '@archimancy/deployment-typekro/providers/searxng' }
      : {}),
    readiness: `archimancy.web-search.${readinessKind}.readiness/v1alpha1`,
    lifecycle: managed ? 'application' : value.mode === 'live' ? 'external' : 'application',
    migration: `archimancy.web-search.${readinessKind}.migration/v1alpha1`,
    evidence: [`${constructorExport}.conformance`],
    maturity: value.mode === 'live' ? 'beta' : 'stable',
    configuration: {
      provider: value.provider,
      kind: value.kind,
      mode: value.mode,
      ...(deployment === undefined ? {} : { deployment }),
    } as JsonValue,
    value,
  });
}

/**
 * A feature service the deployment deliberately does not provision. The
 * package's disabled implementation selects itself in managed workers, owns no
 * external system or deployment resource, and refuses every call.
 */
function agenticDisabledService<TContract extends object>(
  token: ApplicationProviderToken<TContract>,
  value: TContract & { readonly provider: string; readonly kind: string; readonly mode: string },
  providerPackage: string,
  constructorExport: string,
  runtimeAdapter: string,
  capability: string,
) {
  return defineApplicationCapabilityImplementation(token, {
    provider: { package: providerPackage, export: constructorExport, version: '0.1.0' },
    runtimeAdapter,
    readiness: `archimancy.${capability}.disabled.readiness/v1alpha1`,
    lifecycle: 'application',
    migration: `archimancy.${capability}.disabled.migration/v1alpha1`,
    evidence: [`${constructorExport}.conformance`],
    maturity: 'stable',
    configuration: { provider: value.provider, kind: value.kind, mode: value.mode },
    value,
  });
}

function agenticAssemblySourceRetriever(
  value: ApplicationSourceRetrieverProvider,
  constructorExport: string,
  overrides?: { readonly readinessKind?: string; readonly lifecycle?: 'application' | 'external' },
) {
  const readinessKind = overrides?.readinessKind ?? value.kind;
  return defineApplicationCapabilityImplementation(AgenticResearch.retrieve, {
    provider: {
      package: value.kind === 'bounded-http-source-retriever'
        ? '@archimancy/web-retrieval-http'
        : '@archimancy/web-search',
      export: constructorExport,
      version: '0.1.0',
    },
    runtimeAdapter: value.kind === 'bounded-http-source-retriever'
      ? '@archimancy/web-retrieval-http/runtime'
      : '@archimancy/web-search/source-runtime',
    readiness: `archimancy.source-retriever.${readinessKind}.readiness/v1alpha1`,
    lifecycle: overrides?.lifecycle ?? (value.mode === 'live' ? 'external' : 'application'),
    migration: `archimancy.source-retriever.${readinessKind}.migration/v1alpha1`,
    evidence: [`${constructorExport}.conformance`],
    maturity: value.mode === 'live' ? 'beta' : 'stable',
    configuration: canonicalJsonV1Value(
      {
        provider: value.provider,
        kind: value.kind,
        mode: value.mode,
        ...('policy' in value ? { policy: value.policy } : {}),
      },
      canonicalJsonCompatibleV1Policy,
    ),
    value,
  });
}

function agenticAssemblyResearchEvidence(
  value: ApplicationResearchEvidenceProvider,
  database: DatabaseBinding | undefined,
  constructorExport: string,
  overrides?: { readonly readinessProvider?: string; readonly connectionSecret?: JsonValue },
) {
  const readinessProvider = overrides?.readinessProvider ?? value.provider;
  return defineApplicationCapabilityImplementation(AgenticResearch.evidence, {
    provider: {
      package: '@archimancy/research',
      export: constructorExport,
      version: '0.1.0',
    },
    runtimeAdapter: value.mode === 'durable'
      ? '@archimancy/research/postgres-runtime'
      : '@archimancy/research/runtime',
    readiness: `archimancy.research-evidence.${readinessProvider}.readiness/v1alpha1`,
    lifecycle: 'application',
    migration: `archimancy.research-evidence.${readinessProvider}.migration/v1alpha1`,
    evidence: [`${constructorExport}.conformance`],
    maturity: value.mode === 'durable' ? 'beta' : 'stable',
    configuration: canonicalJsonV1Value(
      {
        provider: value.provider,
        kind: value.kind,
        mode: value.mode,
        storeIdentity: value.storeIdentity,
        ...('connectionEnvName' in value
          ? { connectionEnvName: value.connectionEnvName }
          : {}),
        ...('schema' in value ? { schema: value.schema } : {}),
        ...(overrides?.connectionSecret ? { connectionSecret: overrides.connectionSecret } : {}),
      },
      canonicalJsonCompatibleV1Policy,
    ),
    ...(database
      ? {
          dependencies: [{
            slot: 'database',
            requirement: TransactionalDatabase,
            requiredGuarantees: ['transactions', 'strongReads'],
            operations: ['database.read', 'database.write'],
            input: databaseDependencyInput(database),
          }],
        }
      : {}),
    value,
  });
}

const AGENTIC_OBSERVABILITY_DESCRIPTOR = {
  clickstack: { export: 'Observability.clickStack', deploymentContributor: '@archimancy/deployment-typekro/providers/clickstack', maturity: 'beta' },
  local: { export: 'Observability.local', deploymentContributor: undefined, maturity: 'beta' },
  disabled: { export: 'Observability.disabled', deploymentContributor: undefined, maturity: 'stable' },
} as const;

function agenticAssemblyObservability(
  value: ApplicationObservabilityProvider,
  mode: keyof typeof AGENTIC_OBSERVABILITY_DESCRIPTOR = 'clickstack',
) {
  const descriptor = AGENTIC_OBSERVABILITY_DESCRIPTOR[mode];
  return defineApplicationCapabilityImplementation(
    Observability.named('primary'),
    {
      provider: {
        package: '@archimancy/archimancy',
        export: descriptor.export,
        version: '0.1.0',
      },
      runtimeAdapter: '@archimancy/runtime-otel',
      ...(descriptor.deploymentContributor ? { deploymentContributor: descriptor.deploymentContributor } : {}),
      readiness: `archimancy.observability.${mode}.readiness/v1alpha1`,
      lifecycle: 'application',
      migration: `archimancy.observability.${mode}.migration/v1alpha1`,
      evidence: [`${descriptor.export}.conformance`],
      maturity: descriptor.maturity,
      value,
    },
  );
}

interface AgenticAssemblyProfileSpec {
  readonly qualificationId: string;
  readonly database: ApplicationCapabilityImplementation<ApplicationTransactionalDatabaseProvider>;
  readonly analytics: ReturnType<typeof Analytics.postgres> | ReturnType<typeof AgenticDedicated.analytics> | ReturnType<typeof AgenticExternal.analytics>;
  readonly events: ApplicationCapabilityImplementation<ApplicationEventLogProvider>;
  readonly objects: ReturnType<typeof AgenticStarter.objects> | ReturnType<typeof AgenticDedicated.objects> | ReturnType<typeof AgenticExternal.objects> | NonNullable<NonNullable<AgenticProfilesOptions['localProviders']>['objects']>;
  readonly workflows: ApplicationCapabilityImplementation<ApplicationWorkflowEngineProvider>;
  readonly scheduler?: ReturnType<typeof Scheduler.hatchet> | ReturnType<typeof Scheduler.local> | ReturnType<typeof Scheduler.rivet>;
  readonly workflowGateway: ReturnType<typeof WorkflowGateway.local> | ReturnType<typeof WorkflowGateway.kubernetes>;
  readonly search: ReturnType<typeof Search.postgres> | ReturnType<typeof AgenticDedicated.search> | ReturnType<typeof AgenticExternal.search>;
  readonly inference: ReturnType<typeof agenticAssemblyInference>;
  readonly primaryIdentity: ApplicationCapabilityImplementation<ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>>;
  readonly identity: ApplicationCapabilityImplementation<ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>>;
  readonly payments: ReturnType<typeof agenticAssemblyPayments>;
  readonly notifications: ReturnType<typeof agenticAssemblyNotifications>;
  readonly webSearch: ReturnType<typeof agenticAssemblyWebSearch>;
  readonly sourceRetriever: ReturnType<typeof agenticAssemblySourceRetriever>;
  readonly researchEvidence: ReturnType<typeof agenticAssemblyResearchEvidence>;
  readonly observability: ReturnType<typeof agenticAssemblyObservability>;
  readonly historyDataset: ReturnType<typeof Lakehouse.duckdbDataset> | ReturnType<typeof Lakehouse.objectStorageDataset> | ReturnType<typeof Lakehouse.icebergDataset> | ReturnType<typeof Lakehouse.datasetProviderRequired>;
  readonly historyQueries: ReturnType<typeof Lakehouse.duckdbQueries> | ReturnType<typeof Lakehouse.objectStorageQueries> | ReturnType<typeof Lakehouse.icebergQueries> | ReturnType<typeof Lakehouse.queryProviderRequired>;
  readonly actorRuntime: ApplicationCapabilityImplementation<ApplicationActorRuntimeProvider>;
  readonly registry?: ReturnType<typeof ContainerRegistry.local>;
  readonly host: ReturnType<typeof ApplicationHost.managed> | ReturnType<typeof ApplicationHost.kubernetes>;
  readonly fragments?: readonly ApplicationProfileFragment[];
}

function registerAgenticAssemblyProfile(
  profile: ApplicationAssemblyProfileBuilder,
  spec: AgenticAssemblyProfileSpec,
): void {
  profile.defaults({ retention: 'retain', deletionApproval: 'required' });
  profile.qualify({ id: spec.qualificationId });
  profile.provide(TransactionalDatabase.named('primary'), spec.database);
  profile.provide(TransactionalDatabase, spec.database);
  profile.provide(AnalyticalDatabase.named('primary'), spec.analytics);
  profile.provide(AnalyticalDatabase, spec.analytics);
  profile.provide(EventLog.named('primary'), spec.events);
  profile.provide(EventLog, spec.events);
  profile.provide(ObjectStorage.named('primary'), spec.objects);
  profile.provide(ObjectStorage, spec.objects);
  profile.provide(WorkflowEngine.named('primary'), spec.workflows);
  profile.provide(WorkflowEngine, spec.workflows);
  if (spec.scheduler) {
    profile.provide(Scheduler, spec.scheduler);
  }
  profile.provide(WorkflowGateway, spec.workflowGateway);
  profile.provide(Search.named('primary'), spec.search);
  profile.provide(Search, spec.search);
  profile.provide(AI.named('inference'), spec.inference);
  profile.provide(AI, spec.inference);
  profile.provide(IdentityProvider.named('primary'), spec.primaryIdentity);
  profile.provide(IdentityProvider, spec.identity);
  profile.provide(PaymentProvider.named('primary'), spec.payments);
  profile.provide(NotificationDelivery.named('transactional'), spec.notifications);
  profile.provide(AgenticResearch.search, spec.webSearch);
  profile.provide(AgenticResearch.retrieve, spec.sourceRetriever);
  profile.provide(AgenticResearch.evidence, spec.researchEvidence);
  profile.provide(Observability.named('primary'), spec.observability);
  profile.provide(LakehouseDataset.named('historical-usage'), spec.historyDataset);
  profile.provide(LakehouseQuery.named('historical-usage'), spec.historyQueries);
  profile.provide(ActorRuntime, spec.actorRuntime);
  profile.provide(ApplicationHost, spec.host);
  for (const fragment of spec.fragments ?? []) {
    profile.include(fragment);
  }
  if (spec.registry && !profile.provides(ContainerRegistry)) {
    profile.provide(ContainerRegistry, spec.registry);
  }
}

/**
 * Maintained provider/profile pack. Application identity, namespace, schema
 * registry, and processor placement are derived by the framework; modules add
 * their tables and relations to the bound database when included.
 */
export function agenticProfilesWith<
  TSchema extends Readonly<Record<string, unknown>> = Readonly<Record<string, unknown>>,
>(
  options: AgenticProfilesOptions<TSchema> = {},
) {
  return module(
    'agenticProfiles',
    (
      application: KubernetesApplicationBuilder<
        AgenticInstallationSpec,
        { readonly ready: boolean }
      >,
    ) => {
    if (options.localProviders?.database.kind === 'local-postgres') {
      // The primary database is a compatibility selection while authoring;
      // validate its concrete local assembly branch before that selection
      // can hide a conflicting provider-owned required RLS declaration.
      resolveApplicationDatabaseBindingAccess(
        options.databaseName ?? 'application',
        options.localProviders.database,
        options.databaseAccess ?? postgres.rls({
          context: AgenticPrincipalScope, column: 'principalScope', default: 'global',
        }),
      );
    }
    const capacity = agenticCapacity(
      application,
      application.installation.spec.profile,
    );
    const configured = configureAgenticProfiles(application, {
      ...options,
      ...(options.platform ? { platformBindings: options.platform.bindings } : {}),
      migrations: options.migrations ?? { path: '../drizzle' },
    });
    // The namespace the application's workloads and secrets live in: the module's option, else the namespace the
    // application authored (a shared platform's product plan names `<product>-<environment>`), else `<application>-system`.
    const namespace = options.namespace ?? application.namespace ?? `${application.name}-system`;
    const assemblyContext = {
      application: application.name,
      namespace,
    } as const;
    const developerDatabase = AgenticStarter.database(assemblyContext, options.managedDatabaseMaxConnections);
    const starterDatabase = options.starterDatabase?.(assemblyContext, options.managedDatabaseMaxConnections)
      ?? developerDatabase;
    const developerAnalytics = Analytics.postgres({
      database: developerDatabase,
      schema: 'agentic_analytics',
    });
    const developerEvents = AgenticStarter.events(assemblyContext);
    const starterEvents = options.starterEvents?.(assemblyContext) ?? developerEvents;
    const starterObjects = AgenticStarter.objects(assemblyContext);
    // Local runs neither the Starter's cluster-shaped store nor Celld, so a
    // local assembly defaults to the store and actor runtime Local owns.
    const localObjects = options.localProviders?.objects ?? AgenticStarter.localObjects(assemblyContext);
    const developerObjects = options.developerObjects?.(assemblyContext) ?? starterObjects;
    const developerWorkflows = AgenticStarter.workflows(assemblyContext);
    const localWorkflowGateway = WorkflowGateway.local();
    const kubernetesWorkflowGateway = WorkflowGateway.kubernetes();
    const developerSearch = Search.postgres({
      database: developerDatabase,
      schema: 'agentic_search',
      maximumCandidateRows: 100_000,
    });
    const starterAnalytics = Analytics.postgres({ database: starterDatabase, schema: 'agentic_analytics' });
    const starterSearch = Search.postgres({ database: starterDatabase, schema: 'agentic_search', maximumCandidateRows: 100_000 });
    const starterInference = agenticAssemblyInference(AgenticStarter.inference(), 'AI.deterministic', { deterministic: true });
    const developerSpec = application.installation.spec as Extract<
      AgenticInstallationSpec,
      { readonly profile: 'developer' }
    >;
    const developerInference = agenticAssemblyInference(
      options.developerInference?.(developerSpec, assemblyContext)
        ?? AgenticDeveloper.inference(developerSpec.providers.inference, assemblyContext),
      'AI.envoy',
    );
    const starterIdentityValue = options.starterIdentity?.(assemblyContext);
    const credentialFreeIdentity = defineApplicationCapabilityImplementation(
      IdentityProvider,
      {
        provider: {
          package: '@archimancy/archimancy',
          export: 'IdentityProvider.from',
          version: '0.1.0',
        },
        runtimeAdapter: '@archimancy/start-agentic/identity-runtime',
        readiness: 'archimancy.identity.agentic-starter.readiness/v1alpha1',
        lifecycle: 'application',
        migration: 'archimancy.identity.agentic-starter.migration/v1alpha1',
        evidence: ['AgenticStarter.identity.conformance'],
        maturity: 'beta',
        configuration: { kind: 'identity-provider' },
        dependencies: [{
          slot: 'database',
          requirement: TransactionalDatabase,
          requiredGuarantees: ['transactions', 'strongReads'],
          operations: ['database.read', 'database.write'],
          input: developerDatabase,
        }],
        value: IdentityProvider.from(authenticateAgenticStarterRequest, {
          authenticateOptional: authenticateOptionalAgenticStarterRequest,
          handle: handleAgenticStarterIdentityRequest,
        }),
      },
    );
    const explicitDeveloperIdentity = options.developerIdentity?.(assemblyContext);
    const developerIdentity = explicitDeveloperIdentity
      ? agenticAssemblyIdentity(
          explicitDeveloperIdentity,
          developerDatabase,
          explicitDeveloperIdentity.authenticationMode === 'provider-evidence' ? 'IdentityProvider.fromEvidence' : 'IdentityProvider.from',
        )
      : credentialFreeIdentity;
    const starterIdentity = starterIdentityValue
      ? agenticAssemblyIdentity(starterIdentityValue, starterDatabase, 'AgenticStarter.identity')
      : credentialFreeIdentity;
    const developerPayments = agenticAssemblyPayments(AgenticStarter.payments(), 'LocalPayments.simulated');
    const developerNotifications = agenticAssemblyNotifications(AgenticStarter.notifications(), 'LocalNotificationDelivery.inspectable');
    // The installation selects the managed engines; the reference resolves when the installation is lowered,
    // and an installation that names none keeps SearXNG's defaults.
    const developerWebSearchEngines = developerSpec.providers.webSearch?.engineNames;
    const developerWebSearch = agenticAssemblyWebSearch(
      agenticManagedWebSearch(
        {
          secretName: `${assemblyContext.application}-web-search`,
          secretKey: 'secret_key',
          ...(developerWebSearchEngines === undefined ? {} : { engineNames: developerWebSearchEngines }),
        },
        assemblyContext,
      ),
      'SearxngWebSearch.managed',
      {
        deployment: {
          management: 'typekro',
          name: `${assemblyContext.application}-web-search`,
          namespace: `${assemblyContext.application}-web-search-system`,
          secretKeyRef: { name: `${assemblyContext.application}-web-search`, key: 'secret_key' },
          ...(developerWebSearchEngines === undefined
            ? {}
            : { engineNames: applicationTypeKroSerializedValue(developerWebSearchEngines) }),
        },
      },
    );
    const starterWebSearch = agenticAssemblyWebSearch(
      AgenticStarter.webSearch(),
      'LocalWebSearch.deterministic',
      { readinessKind: 'deterministic' },
    );
    const developerSourceRetriever = agenticAssemblySourceRetriever(
      BoundedHttpSourceRetriever.create(),
      'BoundedHttpSourceRetriever.create',
      { readinessKind: 'http', lifecycle: 'application' },
    );
    const starterSourceRetriever = agenticAssemblySourceRetriever(
      AgenticStarter.sourceRetriever(),
      'LocalSourceRetriever.deterministic',
      { readinessKind: 'deterministic', lifecycle: 'application' },
    );
    const developerResearchEvidence = agenticAssemblyResearchEvidence(
      agenticManagedResearchEvidence(assemblyContext),
      developerDatabase,
      'PostgresResearchEvidence.create',
      {
        connectionSecret: {
          name: `${assemblyContext.application}-db-app`,
          namespace: assemblyContext.namespace,
          key: 'uri',
        },
      },
    );
    const starterResearchEvidence = agenticAssemblyResearchEvidence(
      AgenticStarter.researchEvidence(),
      undefined,
      'LocalResearchEvidence.deterministic',
      { readinessProvider: 'deterministic' },
    );
    const developerObservability = agenticAssemblyObservability(
      Observability.clickStack({ namespace: assemblyContext.namespace, storageSize: '20Gi' }),
    );
    // A selected local telemetry value replaces the default before it is bound;
    // the profile builder keeps strict single assignment for every slot.
    const localObservability = agenticAssemblyObservability(options.localProviders?.observability ?? Observability.local(), 'local');
    const localHistoryDataset = Lakehouse.duckdbDataset({
      root: '.archimancy/state/lakehouse/historical-usage',
      schemaRevision: 'v1',
    });
    const localHistoryQueries = Lakehouse.duckdbQueries({
      maximumRows: 1_000,
      maximumScannedBytes: 64 * 1024 * 1024,
    });
    const starterHistoryDataset = Lakehouse.objectStorageDataset({
      storage: starterObjects,
      prefix: 'lakehouse/historical-usage',
      schemaRevision: 'v1',
      maximumRowsPerQuery: 1_000,
      maximumScannedBytes: 64 * 1024 * 1024,
    });
    const starterHistoryQueries = Lakehouse.objectStorageQueries({
      maximumRows: 1_000,
      maximumScannedBytes: 64 * 1024 * 1024,
    });
    // The developer assembly runs on Kubernetes. DuckDB is intentionally a
    // process-local provider and cannot provide one shared snapshot authority
    // across the web host and publisher workload. Keep the product explicit:
    // history renders its typed unavailable-provider boundary until the user
    // supplies a qualified Kubernetes lakehouse.
    const developerHistoryDataset = Lakehouse.datasetProviderRequired({
      reason: 'The Kubernetes developer profile requires an individually qualified external lakehouse dataset.',
    });
    const developerHistoryQueries = Lakehouse.queryProviderRequired({
      reason: 'The Kubernetes developer profile requires an individually qualified external lakehouse query provider.',
    });
    const starterActorRuntime = ActorRuntime.rivet({
      namespace: assemblyContext.namespace,
      pool: 'actors',
    });
    const localActorRuntime = options.localProviders?.actorRuntime ?? AgenticStarter.localActorRuntime(assemblyContext);
    const developerActorRuntime = options.developerActorRuntime
      ? options.developerActorRuntime(assemblyContext, { stateStore: developerObjects })
      : ActorRuntime.rivet({
          namespace: assemblyContext.namespace,
          pool: 'actors',
        });
    const starterWorkflows = AgenticStarter.workflows(assemblyContext, { actorRuntime: starterActorRuntime });
    const starterScheduler = Scheduler.rivet({ namespace: assemblyContext.namespace, actorRuntime: starterActorRuntime });
    const developerProfileWorkflows = isRivetActorRuntimeImplementation(developerActorRuntime)
      ? AgenticStarter.workflows(assemblyContext, { actorRuntime: developerActorRuntime })
      : developerWorkflows;
    const developerScheduler = isRivetActorRuntimeImplementation(developerActorRuntime)
      ? Scheduler.rivet({ namespace: assemblyContext.namespace, actorRuntime: developerActorRuntime })
      : undefined;
    const developerHost = ApplicationHost.kubernetes({
      name: `${application.name}-app`,
      namespace: assemblyContext.namespace,
      ...agenticHostCapacityDefaults.developer,
      resources: mergeHostResources(agenticHostCapacityDefaults.developer.resources, options.host?.resources),
    });
    const starterHost = ApplicationHost.managed({
      name: `${application.name}-app`,
      namespace: assemblyContext.namespace,
      ...agenticHostCapacityDefaults.starter,
      resources: mergeHostResources(agenticHostCapacityDefaults.starter.resources, options.host?.resources),
    });
    const dedicatedSpec = application.installation.spec as Extract<
      AgenticInstallationSpec,
      { readonly profile: 'dedicated' }
    >;
    const externalSpec = application.installation.spec as Extract<
      AgenticInstallationSpec,
      { readonly profile: 'external' }
    >;
    const buildKubernetesProfileSpec = (config: {
      readonly profile: 'dedicated' | 'external';
      readonly database: ApplicationCapabilityImplementation<ApplicationTransactionalDatabaseProvider>;
      readonly analytics: AgenticAssemblyProfileSpec['analytics'];
      readonly events: AgenticAssemblyProfileSpec['events'];
      readonly objects: ReturnType<typeof AgenticDedicated.objects> | ReturnType<typeof AgenticExternal.objects>;
      readonly workflows: AgenticAssemblyProfileSpec['workflows'];
      readonly search: AgenticAssemblyProfileSpec['search'];
      readonly inference: ApplicationAIProvider;
      readonly identity: ApplicationIdentityProvider<ApplicationIdentityAuthenticationResult>;
      readonly identityLabel: string;
      readonly payments: ApplicationPaymentProvider;
      readonly notifications: ApplicationNotificationDeliveryProvider;
      readonly webSearch: ApplicationWebSearchProvider;
      readonly webSearchExport: string;
      readonly sourceRetriever: ApplicationSourceRetrieverProvider;
      readonly researchEvidence: ApplicationResearchEvidenceProvider;
      readonly observabilityStorageSize: string;
      readonly actorReplicas: number;
      readonly fragments?: readonly ApplicationProfileFragment[];
    }): AgenticAssemblyProfileSpec => {
      const identity = agenticAssemblyIdentity(config.identity, config.database, config.identityLabel);
      const usesRivetWorkflows = isRivetWorkflowEngineImplementation(config.workflows);
      const actorRuntime = usesRivetWorkflows
        ? ActorRuntime.rivet({
            namespace: assemblyContext.namespace,
            pool: 'actors',
          })
        : ActorRuntime.celld({
            namespace: assemblyContext.namespace,
            stateStore: config.objects,
            replicas: config.actorReplicas,
          });
      const scheduler = usesRivetWorkflows && isRivetActorRuntimeImplementation(actorRuntime)
        ? Scheduler.rivet({ namespace: assemblyContext.namespace, actorRuntime })
        : undefined;
      return {
        qualificationId: `agentic-start-${config.profile}-kubernetes`,
        database: config.database,
        analytics: config.analytics,
        events: config.events,
        objects: config.objects,
        workflows: config.workflows,
        ...(scheduler ? { scheduler } : {}),
        workflowGateway: kubernetesWorkflowGateway,
        search: config.search,
        inference: agenticAssemblyInference(config.inference, 'AI.envoy'),
        primaryIdentity: identity,
        identity,
        payments: agenticAssemblyPayments(config.payments, 'StripePayments.fromSecret'),
        notifications: agenticAssemblyNotifications(config.notifications, 'SmtpNotificationDelivery.fromSecret'),
        webSearch: agenticAssemblyWebSearch(config.webSearch, config.webSearchExport),
        sourceRetriever: agenticAssemblySourceRetriever(config.sourceRetriever, 'BoundedHttpSourceRetriever.create'),
        researchEvidence: agenticAssemblyResearchEvidence(config.researchEvidence, config.database, 'PostgresResearchEvidence.create'),
        observability: agenticAssemblyObservability(
          Observability.clickStack({ namespace: assemblyContext.namespace, storageSize: config.observabilityStorageSize }),
        ),
        historyDataset: Lakehouse.datasetProviderRequired({
          reason: `The Kubernetes ${config.profile} profile requires an individually qualified external lakehouse dataset.`,
        }),
        historyQueries: Lakehouse.queryProviderRequired({
          reason: `The Kubernetes ${config.profile} profile requires an individually qualified external lakehouse query provider.`,
        }),
        actorRuntime,
        host: ApplicationHost.kubernetes({
          name: `${application.name}-app`,
          namespace: assemblyContext.namespace,
          ...agenticHostCapacityDefaults[config.profile],
          resources: mergeHostResources(agenticHostCapacityDefaults[config.profile].resources, options.host?.resources),
        }),
        ...(config.fragments ? { fragments: config.fragments } : {}),
      };
    };

    const dedicatedProfileSpec = buildKubernetesProfileSpec({
      profile: 'dedicated',
      database: AgenticDedicated.database(assemblyContext, options.managedDatabaseMaxConnections),
      analytics: AgenticDedicated.analytics(assemblyContext),
      events: AgenticDedicated.events(assemblyContext),
      objects: AgenticDedicated.objects(assemblyContext, dedicatedSpec.providers.objects),
      workflows: AgenticDedicated.workflows(assemblyContext),
      search: AgenticDedicated.search(assemblyContext),
      inference: AgenticDedicated.inference(dedicatedSpec.providers.inference, assemblyContext),
      identity: options.dedicatedIdentity?.() ?? AgenticDedicated.identity(dedicatedSpec.providers.identity, assemblyContext),
      identityLabel: 'AgenticDedicated.identity',
      payments: options.dedicatedPayments?.(dedicatedSpec) ?? AgenticDedicated.payments(dedicatedSpec.providers.payments, assemblyContext),
      notifications: options.dedicatedNotifications?.(dedicatedSpec) ?? AgenticDedicated.notifications(dedicatedSpec.providers.notifications, assemblyContext),
      webSearch: options.dedicatedWebSearch?.(dedicatedSpec) ?? agenticManagedWebSearch(dedicatedSpec.providers.webSearch, assemblyContext),
      webSearchExport: 'SearxngWebSearch.managed',
      sourceRetriever: options.dedicatedSourceRetriever?.(dedicatedSpec) ?? BoundedHttpSourceRetriever.create(),
      researchEvidence: options.dedicatedResearchEvidence?.(dedicatedSpec) ?? agenticManagedResearchEvidence(assemblyContext),
      observabilityStorageSize: '100Gi',
      actorReplicas: 3,
      ...(options.assemblyProfileFragments?.dedicated ? { fragments: options.assemblyProfileFragments.dedicated } : {}),
    });

    const externalProfileSpec = buildKubernetesProfileSpec({
      profile: 'external',
      database: AgenticExternal.database(externalSpec.providers.database, assemblyContext),
      analytics: AgenticExternal.analytics(externalSpec.providers.analytics, assemblyContext),
      events: AgenticExternal.events(externalSpec.providers.events, assemblyContext),
      objects: AgenticExternal.objects(externalSpec.providers.objects, assemblyContext),
      workflows: AgenticExternal.workflows(externalSpec.providers.workflows, assemblyContext),
      search: AgenticExternal.search(externalSpec.providers.search, assemblyContext),
      inference: options.externalInference?.(externalSpec, assemblyContext) ?? AgenticExternal.inference(externalSpec.providers.inference, assemblyContext),
      identity: options.externalIdentity?.(externalSpec) ?? AgenticExternal.identity(externalSpec.providers.identity),
      identityLabel: 'AgenticExternal.identity',
      payments: options.externalPayments?.(externalSpec) ?? AgenticExternal.payments(externalSpec.providers.payments, assemblyContext),
      notifications: options.externalNotifications?.(externalSpec) ?? AgenticExternal.notifications(externalSpec.providers.notifications, assemblyContext),
      webSearch: options.externalWebSearch?.(externalSpec) ?? AgenticExternal.webSearch(externalSpec.providers.webSearch),
      webSearchExport: 'SearxngWebSearch.external',
      sourceRetriever: options.externalSourceRetriever?.(externalSpec) ?? BoundedHttpSourceRetriever.create(),
      researchEvidence: options.externalResearchEvidence?.(externalSpec) ?? agenticExternalResearchEvidence(externalSpec, assemblyContext),
      observabilityStorageSize: '20Gi',
      actorReplicas: 2,
      ...(options.assemblyProfileFragments?.external ? { fragments: options.assemblyProfileFragments.external } : {}),
    });

    application.profile('starter', (profile) => registerAgenticAssemblyProfile(profile, {
      qualificationId: 'agentic-start-starter-local',
      database: starterDatabase,
      analytics: starterAnalytics,
      events: starterEvents,
      objects: starterObjects,
      workflows: starterWorkflows,
      scheduler: starterScheduler,
      workflowGateway: kubernetesWorkflowGateway,
      search: starterSearch,
      inference: starterInference,
      primaryIdentity: starterIdentity,
      identity: starterIdentity,
      payments: developerPayments,
      notifications: developerNotifications,
      webSearch: starterWebSearch,
      sourceRetriever: starterSourceRetriever,
      researchEvidence: starterResearchEvidence,
      observability: developerObservability,
      historyDataset: starterHistoryDataset,
      historyQueries: starterHistoryQueries,
      actorRuntime: starterActorRuntime,
      registry: ContainerRegistry.local(),
      host: starterHost,
      ...(options.assemblyProfileFragments?.starter ? { fragments: options.assemblyProfileFragments.starter } : {}),
    }));

    if (options.localProviders) {
      const localProviders = options.localProviders;
      const localAnalytics = Analytics.postgres({ database: localProviders.database, schema: 'agentic_analytics' });
      const localSearch = Search.postgres({ database: localProviders.database, schema: 'agentic_search', maximumCandidateRows: 100_000 });
      const ownedLocalIdentity = !applicationProviderPrivateRuntimeFor(localProviders.identity)
        && applicationCapabilityImplementationSource(localProviders.identity)?.deploymentContributor !== undefined;
      // An identity service Local runs (an owned Ory stack) is declared once, as the
      // qualified primary role, and serves both roles: one stack, and a callback
      // root with a qualifier, so its callbacks run in workloads.
      const localIdentity = agenticAssemblyIdentity(localProviders.identity, localProviders.database, 'AgenticStart.localIdentity',
        ownedLocalIdentity ? IdentityProvider.named('primary') : undefined);
      // A captured external callback root has exactly one selected binding.
      // Give the named role its own genuine qualified declaration; never infer
      // an alias as callback authority or widen the compiler's root predicate.
      const localPrimaryIdentity = !ownedLocalIdentity && !applicationProviderPrivateRuntimeFor(localProviders.identity)
        && applicationCapabilityImplementationSource(localIdentity)?.lifecycle === 'external'
        ? agenticAssemblyIdentity(localProviders.identity, localProviders.database, 'AgenticStart.localIdentity', IdentityProvider.named('primary'))
        : localIdentity;
      const localNotifications = localProviders.notifications
        ? agenticAssemblyNotifications(localProviders.notifications, localProviders.notifications.provider === 'smtp'
          ? 'SmtpNotificationDelivery.fromSecret' : 'LocalNotificationDelivery.inspectable')
        : developerNotifications;
      // Workflows join the one owned Rivet engine in their own pool, as in the proven Local set.
      const localWorkflows = localProviders.workflows
        ?? (isRivetActorRuntimeImplementation(localActorRuntime)
          ? AgenticStarter.workflows(assemblyContext, { actorRuntime: localActorRuntime })
          : developerWorkflows);
      const localBaseSpec: Omit<AgenticAssemblyProfileSpec, 'fragments'> = {
        qualificationId: 'agentic-start-local',
        database: localProviders.database,
        analytics: localAnalytics,
        events: localProviders.events,
        objects: localObjects,
        workflows: localWorkflows,
        // Local profiles using Rivet workflows use Scheduler.local(); explicit Hatchet overrides keep Scheduler.hatchet().
        scheduler: isHatchetWorkflowEngineImplementation(localWorkflows) ? Scheduler.hatchet() : Scheduler.local(),
        workflowGateway: localWorkflowGateway,
        search: localSearch,
        inference: starterInference,
        primaryIdentity: localPrimaryIdentity,
        identity: localIdentity,
        payments: developerPayments,
        notifications: localNotifications,
        webSearch: starterWebSearch,
        sourceRetriever: starterSourceRetriever,
        researchEvidence: starterResearchEvidence,
        observability: localObservability,
        historyDataset: localHistoryDataset,
        historyQueries: localHistoryQueries,
        actorRuntime: localActorRuntime,
        host: localProviders.host,
      };
      const configureLocalProfile = (fragments: readonly ApplicationProfileFragment[]) => (profile: ApplicationAssemblyProfileBuilder) => {
        registerAgenticAssemblyProfile(profile, { ...localBaseSpec, fragments });
      };
      application.assemblyProfiles.profile('local', configureLocalProfile(options.assemblyProfileFragments?.local ?? []));
      for (const [name, fragments] of Object.entries(localProviders.profileVariants ?? {})) {
        application.assemblyProfiles.profile(name, configureLocalProfile(fragments));
      }
    }

    application.profile('developer', (profile) => registerAgenticAssemblyProfile(profile, {
      qualificationId: 'agentic-start-developer-kubernetes',
      database: developerDatabase,
      analytics: developerAnalytics,
      events: developerEvents,
      objects: developerObjects,
      workflows: developerProfileWorkflows,
      ...(developerScheduler ? { scheduler: developerScheduler } : {}),
      workflowGateway: kubernetesWorkflowGateway,
      search: developerSearch,
      inference: developerInference,
      primaryIdentity: developerIdentity,
      identity: developerIdentity,
      payments: developerPayments,
      notifications: developerNotifications,
      webSearch: developerWebSearch,
      sourceRetriever: developerSourceRetriever,
      researchEvidence: developerResearchEvidence,
      observability: developerObservability,
      historyDataset: developerHistoryDataset,
      historyQueries: developerHistoryQueries,
      actorRuntime: developerActorRuntime,
      registry: ContainerRegistry.local(),
      host: developerHost,
      ...(options.assemblyProfileFragments?.developer ? { fragments: options.assemblyProfileFragments.developer } : {}),
    }));

    application.profile('dedicated', (profile) => registerAgenticAssemblyProfile(profile, dedicatedProfileSpec));
    application.profile('external', (profile) => registerAgenticAssemblyProfile(profile, externalProfileSpec));
    const platform = options.platform && {
      ...options.platform,
      exposure: HttpExposure.gateway({
        gateway: options.platform.bindings.gateway, listener: options.platform.bindings.gateway.listener,
        hostnames: [...new Set([
          options.platform.bindings.hostname,
          ...(options.platform.bindings.cdn ? [options.platform.bindings.cdn.domain] : []),
        ])],
      }),
    };
    if (platform) {
      const { bindings } = platform;
      const namespace = bindings.namespace;
      const platformContext = AgenticPlatform.context(bindings, { application: application.name, namespace });
      const database = platformContext.database('primary');
      const objects = bindings.objects ? platformContext.objects() : undefined;
      const analytics = AgenticStarter.analytics(database);
      const search = AgenticStarter.search(database);
      const actors = platform.actorRuntime
        ? platform.actorRuntime(platformContext)
        : (bindings.actorRuntime ? platformContext.rivetActors() : undefined);
      const events = platform.eventLog
        ? platform.eventLog(platformContext)
        : (bindings.eventLog
          ? (() => {
            if (bindings.eventLog.kind === 'rivet' && !isRivetActorRuntimeImplementation(actors)) {
              throw new Error('PRODUCT_EVENT_LOG_ACTOR_RUNTIME_REQUIRED: platform EventLog kind "rivet" requires an explicit ActorRuntime.rivet binding.');
            }
            return platformContext.eventLog(isRivetActorRuntimeImplementation(actors) ? { actorRuntime: actors } : undefined);
          })()
          : undefined);
      const workflows = platform.workflows
        ? platform.workflows(platformContext)
        : (bindings.workflows ? platformContext.workflows() : undefined);
      const scheduler = platform.scheduler
        ? platform.scheduler(platformContext)
        : workflows
          ? (isHatchetWorkflowEngineImplementation(workflows)
            ? Scheduler.hatchet()
            : isRivetWorkflowEngineImplementation(workflows)
              ? Scheduler.rivet({
                  ...(isRivetActorRuntimeImplementation(actors) ? { actorRuntime: actors } : {}),
                  ...(bindings.workflows?.kind === 'rivet' && bindings.workflows.namespace
                    ? { namespace: bindings.workflows.namespace }
                    : {}),
                })
              : Scheduler.cronJob())
          : undefined;
      const jobRuntime = platform.jobRuntime
        ? platform.jobRuntime(platformContext)
        : undefined;
      application.profile('aws-platform', (profile) => {
        profile.defaults({ retention: 'retain', deletionApproval: 'required' });
        profile.provide(TransactionalDatabase.named('primary'), database);
        profile.provide(TransactionalDatabase, database);
        profile.provide(AnalyticalDatabase.named('primary'), analytics);
        profile.provide(AnalyticalDatabase, analytics);
        profile.provide(Search.named('primary'), search);
        profile.provide(Search, search);
        profile.provide(HttpExposure, platform.exposure);
        profile.provide(ApplicationHost, ApplicationHost.kubernetes({
          name: `${application.name}-app`, namespace, ...agenticHostCapacityDefaults.external,
          resources: mergeHostResources(agenticHostCapacityDefaults.external.resources, options.host?.resources),
          scheduling: bindings.placement.stateless,
        }));
        if (actors) {
          profile.provide(ActorRuntime, actors);
        }
        if (events) {
          profile.provide(EventLog.named('primary'), events);
          profile.provide(EventLog, events);
        }
        if (workflows) {
          profile.provide(WorkflowEngine.named('primary'), workflows);
          profile.provide(WorkflowEngine, workflows);
          profile.provide(WorkflowGateway, kubernetesWorkflowGateway);
        }
        if (scheduler) {
          profile.provide(Scheduler, scheduler);
        }
        if (jobRuntime) {
          profile.provide(JobRuntime, jobRuntime);
        }
        if (objects) {
          profile.provide(ObjectStorage.named('primary'), objects);
          profile.provide(ObjectStorage, objects);
        }
        if (bindings.registry) {
          profile.provide(ContainerRegistry, ContainerRegistry.ecr({
            account: AWS.account({ accountId: bindings.registry.accountId, region: bindings.registry.region,
              credentials: secret.env.optional('AWS_CREDENTIALS') }),
            repositoryPrefix: bindings.registry.repositoryPrefix,
          }));
        }
        if (platform.identity || bindings.identity) {
          const context = { application: application.name, namespace };
          const identity = platform.identity ? platform.identity(context) : platformContext.identity();
          profile.provide(IdentityProvider, agenticAssemblyIdentity(identity, database, 'AgenticPlatform.identity'));
          profile.provide(IdentityProvider.named('primary'), agenticAssemblyIdentity(identity, database, 'AgenticPlatform.identity', IdentityProvider.named('primary')));
        }
        // Product fragments come first; the shared-platform defaults below fill only what they leave unbound.
        for (const fragment of options.assemblyProfileFragments?.['aws-platform'] ?? []) profile.include(fragment);
        // Every optional feature service the Start injects is bound here: the platform's provider when it
        // supplies one, otherwise the capability's disabled implementation, which compiles, deploys nothing
        // and refuses each call with a declared `*_unavailable` error. Required infrastructure stays required.
        const optional = <TContract>(
          token: ApplicationProviderToken<TContract>,
          implementation: () => ApplicationCapabilityImplementation<NoInfer<Extract<TContract, object>>>,
        ) => {
          if (!profile.provides(token)) profile.provide(token, implementation());
        };
        const inference = platform.inference
          ? agenticAssemblyInference(platform.inference, 'AgenticPlatform.inference')
          : AI.disabled();
        optional(AI, () => inference);
        optional(AI.named('inference'), () => inference);
        optional(PaymentProvider.named('primary'), () => platform.payments
          ? agenticAssemblyPayments(platform.payments, 'AgenticPlatform.payments')
          : agenticAssemblyPayments(disabledPaymentProvider, 'disabledPaymentProvider'));
        if (platform.notifications) optional(NotificationDelivery.named('transactional'), () => agenticAssemblyNotifications(platform.notifications as ApplicationNotificationDeliveryProvider, 'AgenticPlatform.notifications'));
        else if (bindings.email) {
          const { sender, configurationSet, region } = bindings.email;
          const environment = {
            ARCHIMANCY_NOTIFICATION_DELIVERY_KIND: 'ses',
            ARCHIMANCY_NOTIFICATION_SENDER_EMAIL: sender,
            ARCHIMANCY_NOTIFICATION_SES_REGION: region,
            ARCHIMANCY_NOTIFICATION_SES_CONFIGURATION_SET: configurationSet,
          };
          // The SES sender address must not enter the reviewed plan, so this
          // transport is not yet bound for managed workers (see the
          // shared-platform email gap in the Archimancy owner note).
          optional(NotificationDelivery.named('transactional'), () => agenticAssemblyNotifications({
            kind: 'ses', provider: 'ses', mode: 'live', deliver: input => deliverApplicationNotification(input, environment),
          }, 'AgenticPlatform.notifications'));
        }
        optional(NotificationDelivery.named('transactional'), () => agenticDisabledService(
          NotificationDelivery.named('transactional'), disabledNotificationDelivery,
          '@archimancy/notifications', 'disabledNotificationDelivery', '@archimancy/notifications/runtime', 'notifications'));
        optional(AgenticResearch.search, () => platform.webSearch
          ? agenticAssemblyWebSearch(platform.webSearch, 'AgenticPlatform.webSearch')
          : agenticDisabledService(AgenticResearch.search, disabledWebSearchProvider,
            '@archimancy/web-search', 'disabledWebSearchProvider', '@archimancy/web-search/runtime', 'web-search'));
        optional(AgenticResearch.retrieve, () => platform.sourceRetriever
          ? agenticAssemblySourceRetriever(platform.sourceRetriever, 'AgenticPlatform.sourceRetriever')
          : agenticDisabledService(AgenticResearch.retrieve, disabledSourceRetriever,
            '@archimancy/web-search', 'disabledSourceRetriever', '@archimancy/web-search/source-runtime', 'source-retriever'));
        // A product deploy creates nothing outside its tenant namespace, so it
        // runs no telemetry backend of its own until the platform publishes one.
        optional(Observability.named('primary'), () => agenticAssemblyObservability(Observability.disabled(), 'disabled'));
        optional(AgenticResearch.evidence, () => platform.researchEvidence
          ? agenticAssemblyResearchEvidence(platform.researchEvidence, undefined, 'AgenticPlatform.researchEvidence')
          : agenticDisabledService(AgenticResearch.evidence, disabledResearchEvidence,
            '@archimancy/research', 'disabledResearchEvidence', '@archimancy/research/runtime', 'research-evidence'));
        if (bindings.lakehouse) {
          optional(LakehouseDataset.named('historical-usage'), () => platformContext.lakehouseDataset({
            table: 'historical_usage',
            schemaRevision: 'v1',
          }));
          optional(LakehouseQuery.named('historical-usage'), () => platformContext.lakehouseQueries({
            table: 'historical_usage',
            maximumRows: 1_000,
            maximumScannedBytes: 64 * 1024 * 1024,
          }));
        }
      });
    }
    const host = application.provide(
      ApplicationHost,
      ApplicationHost.managed({
        name: `${application.name}-app`,
        namespace: platform?.bindings.namespace ?? namespace,
        replicas: capacity.webReplicas,
        resources: mergeHostResources({
          requests: {
            cpu: capacity.webCpuRequest,
            memory: capacity.webMemoryRequest,
          },
          limits: {
            cpu: capacity.webCpuLimit,
            memory: capacity.webMemoryLimit,
          },
        }, options.host?.resources),
      }),
    );
    if (platform) application.expose('web', {
      provider: platform.exposure, service: host, namespace: platform.bindings.namespace,
    });
    return { ...configured, capacity, host };
    },
  );
}

export const agenticProfiles = agenticProfilesWith();

async function authenticateAgenticDedicatedRequest(
  request: Request,
): Promise<import('@archimancy/core').ApplicationRequestAdmission | undefined> {
  // static-import-exception: load the server-only identity adapter only at request admission so the profile declaration remains browser-safe and serializable.
  const runtime = await import('@archimancy/start-agentic/identity-runtime');
  return runtime.authenticateAgenticProfileRequest(request, 'dedicated');
}

async function authenticateOptionalAgenticDedicatedRequest(
  request: Request,
): Promise<import('@archimancy/archimancy').ApplicationOptionalIdentityResult> {
  // static-import-exception: optional admission resolves the server-only adapter inside the managed request, not browser-safe profile authoring.
  const runtime = await import('@archimancy/start-agentic/identity-runtime');
  return runtime.authenticateOptionalAgenticProfileRequest(request, 'dedicated');
}

async function authenticateAgenticStarterOryRequest<TDependencies = undefined>(
  request: Request,
  projection?: import('./identity-runtime.js').AgenticProfileIdentityProjection<TDependencies>,
): Promise<import('@archimancy/core').ApplicationRequestAdmission | undefined> {
  // static-import-exception: the serialized Starter admission callback loads its server-only Ory adapter only when executed.
  const runtime = await import('@archimancy/start-agentic/identity-runtime');
  return runtime.authenticateAgenticProfileRequest(request, 'starter', projection);
}

async function authenticateOptionalAgenticStarterOryRequest<TDependencies = undefined>(
  request: Request,
  projection?: import('./identity-runtime.js').AgenticProfileIdentityProjection<TDependencies>,
): Promise<import('@archimancy/archimancy').ApplicationOptionalIdentityResult> {
  // static-import-exception: optional Starter admission must not eagerly load server-only identity code into the profile declaration.
  const runtime = await import('@archimancy/start-agentic/identity-runtime');
  return runtime.authenticateOptionalAgenticProfileRequest(request, 'starter', projection);
}

async function handleAgenticStarterOryIdentityRequest(
  request: Request,
  context?: import('@archimancy/archimancy').ApplicationIdentityHttpContext,
): Promise<Response> {
  // static-import-exception: identity HTTP handling loads the server-only adapter at managed request execution.
  const runtime = await import('@archimancy/start-agentic/identity-runtime');
  return runtime.handleAgenticProfileIdentityRequest(request, 'starter', context);
}

async function readyAgenticStarterOryIdentity(): Promise<void> {
  // static-import-exception: readiness loads the server-only adapter in the execution host, not during serializable profile authoring.
  const runtime = await import('@archimancy/start-agentic/identity-runtime');
  await runtime.readyAgenticProfileIdentity('starter');
}

async function authenticateAgenticPlatformOryRequest(request: Request) {
  // static-import-exception: generated request admission loads only the selected server runtime.
  return (await import('@archimancy/start-agentic/identity-runtime')).authenticateAgenticPlatformOryRequest(request);
}

async function authenticateOptionalAgenticPlatformOryRequest(request: Request) {
  // static-import-exception: generated optional admission loads only the selected server runtime.
  return (await import('@archimancy/start-agentic/identity-runtime')).authenticateOptionalAgenticPlatformOryRequest(request);
}

async function readyAgenticPlatformOryIdentity() {
  // static-import-exception: generated readiness loads only the selected server runtime.
  return (await import('@archimancy/start-agentic/identity-runtime')).readyAgenticPlatformOryIdentity();
}

async function handleAgenticDedicatedIdentityRequest(
  request: Request,
  context?: import('@archimancy/archimancy').ApplicationIdentityHttpContext,
): Promise<Response> {
  // static-import-exception: the provider-neutral identity HTTP boundary is server-only.
  const runtime = await import('@archimancy/start-agentic/identity-runtime');
  return runtime.handleAgenticProfileIdentityRequest(request, 'dedicated', context);
}

async function authenticateOptionalAgenticStarterRequest(
  request: Request,
): Promise<import('@archimancy/archimancy').ApplicationOptionalIdentityResult> {
  // static-import-exception: optional identity admission is server-only.
  const runtime = await import('@archimancy/start-agentic/identity-runtime');
  return runtime.authenticateOptionalAgenticStarterRequest(request);
}

async function authenticateAgenticStarterRequest(
  request: Request,
): Promise<import('@archimancy/core').ApplicationRequestAdmission> {
  // static-import-exception: the maintained Starter identity is credential-free, but workspace admission still executes only on the server and validates its browser selector against PostgreSQL.
  const runtime = await import('@archimancy/start-agentic/identity-runtime');
  return runtime.authenticateAgenticStarterRequest(request);
}

async function handleAgenticStarterIdentityRequest(
  request: Request,
  context?: import('@archimancy/archimancy').ApplicationIdentityHttpContext,
): Promise<Response> {
  // static-import-exception: the deterministic identity HTTP boundary remains server-only.
  const runtime = await import('@archimancy/start-agentic/identity-runtime');
  return runtime.handleAgenticStarterIdentityRequest(request, context);
}

async function authenticateAgenticExternalRequest(
  request: Request,
): Promise<import('@archimancy/core').ApplicationRequestAdmission | undefined> {
  // static-import-exception: load the server-only identity adapter only at request admission so the profile declaration remains browser-safe and serializable.
  const runtime = await import('@archimancy/start-agentic/identity-runtime');
  return runtime.authenticateAgenticProfileRequest(request, 'external');
}

async function authenticateOptionalAgenticExternalRequest(
  request: Request,
): Promise<import('@archimancy/archimancy').ApplicationOptionalIdentityResult> {
  // static-import-exception: the External profile's optional admission runs through a server-only adapter loaded at request execution.
  const runtime = await import('@archimancy/start-agentic/identity-runtime');
  return runtime.authenticateOptionalAgenticProfileRequest(request, 'external');
}

async function handleAgenticExternalIdentityRequest(
  request: Request,
  context?: import('@archimancy/archimancy').ApplicationIdentityHttpContext,
): Promise<Response> {
  // static-import-exception: the provider-neutral identity HTTP boundary is server-only.
  const runtime = await import('@archimancy/start-agentic/identity-runtime');
  return runtime.handleAgenticProfileIdentityRequest(request, 'external', context);
}

async function readyAgenticDedicatedIdentity(): Promise<void> {
  // static-import-exception: provider readiness executes only in the server deployment host and must not pull identity clients into the shared profile module.
  const runtime = await import('@archimancy/start-agentic/identity-runtime');
  await runtime.readyAgenticProfileIdentity('dedicated');
}

async function readyAgenticExternalIdentity(): Promise<void> {
  // static-import-exception: provider readiness executes only in the server deployment host and must not pull identity clients into the shared profile module.
  const runtime = await import('@archimancy/start-agentic/identity-runtime');
  await runtime.readyAgenticProfileIdentity('external');
}

function preserveAgenticIdentityCallbackSource<
  TArgs extends readonly unknown[],
  TResult,
>(
  callback: (...args: TArgs) => TResult,
  source: string,
): void {
  Object.defineProperty(
    callback,
    Symbol.for('archimancy.applicationCallbackSource'),
    {
      configurable: false,
      value: Object.freeze({
        file: import.meta.url,
        line: 1,
        column: 1,
        source,
        generated: true,
      }),
    },
  );
}

// Maintained profile callbacks cross a publish/bundle boundary before the
// application compiler serializes them. Preserve their authored, closure-free
// dynamic-import source instead of relying on bundler-generated helper names.
preserveAgenticIdentityCallbackSource(
  authenticateAgenticDedicatedRequest,
  `async request => (await import('@archimancy/start-agentic/identity-runtime')).authenticateAgenticProfileRequest(request, 'dedicated')`,
);
preserveAgenticIdentityCallbackSource(
  authenticateOptionalAgenticDedicatedRequest,
  `async request => (await import('@archimancy/start-agentic/identity-runtime')).authenticateOptionalAgenticProfileRequest(request, 'dedicated')`,
);
preserveAgenticIdentityCallbackSource(
  authenticateAgenticStarterOryRequest,
  `async (request, projection) => (await import('@archimancy/start-agentic/identity-runtime')).authenticateAgenticProfileRequest(request, 'starter', projection)`,
);
preserveAgenticIdentityCallbackSource(
  authenticateOptionalAgenticStarterOryRequest,
  `async (request, projection) => (await import('@archimancy/start-agentic/identity-runtime')).authenticateOptionalAgenticProfileRequest(request, 'starter', projection)`,
);
preserveAgenticIdentityCallbackSource(
  handleAgenticStarterOryIdentityRequest,
  `async (request, context) => (await import('@archimancy/start-agentic/identity-runtime')).handleAgenticProfileIdentityRequest(request, 'starter', context)`,
);
preserveAgenticIdentityCallbackSource(
  readyAgenticStarterOryIdentity,
  `async () => (await import('@archimancy/start-agentic/identity-runtime')).readyAgenticProfileIdentity('starter')`,
);
preserveAgenticIdentityCallbackSource(
  authenticateAgenticPlatformOryRequest,
  `async request => (await import('@archimancy/start-agentic/identity-runtime')).authenticateAgenticPlatformOryRequest(request)`,
);
preserveAgenticIdentityCallbackSource(
  authenticateOptionalAgenticPlatformOryRequest,
  `async request => (await import('@archimancy/start-agentic/identity-runtime')).authenticateOptionalAgenticPlatformOryRequest(request)`,
);
preserveAgenticIdentityCallbackSource(
  readyAgenticPlatformOryIdentity,
  `async () => (await import('@archimancy/start-agentic/identity-runtime')).readyAgenticPlatformOryIdentity()`,
);
preserveAgenticIdentityCallbackSource(
  handleAgenticDedicatedIdentityRequest,
  `async (request, context) => (await import('@archimancy/start-agentic/identity-runtime')).handleAgenticProfileIdentityRequest(request, 'dedicated', context)`,
);
preserveAgenticIdentityCallbackSource(
  authenticateOptionalAgenticStarterRequest,
  `async request => (await import('@archimancy/start-agentic/identity-runtime')).authenticateOptionalAgenticStarterRequest(request)`,
);
preserveAgenticIdentityCallbackSource(
  authenticateAgenticStarterRequest,
  `async request => (await import('@archimancy/start-agentic/identity-runtime')).authenticateAgenticStarterRequest(request)`,
);
preserveAgenticIdentityCallbackSource(
  handleAgenticStarterIdentityRequest,
  `async (request, context) => (await import('@archimancy/start-agentic/identity-runtime')).handleAgenticStarterIdentityRequest(request, context)`,
);
preserveAgenticIdentityCallbackSource(
  authenticateAgenticExternalRequest,
  `async request => (await import('@archimancy/start-agentic/identity-runtime')).authenticateAgenticProfileRequest(request, 'external')`,
);
preserveAgenticIdentityCallbackSource(
  authenticateOptionalAgenticExternalRequest,
  `async request => (await import('@archimancy/start-agentic/identity-runtime')).authenticateOptionalAgenticProfileRequest(request, 'external')`,
);
preserveAgenticIdentityCallbackSource(
  handleAgenticExternalIdentityRequest,
  `async (request, context) => (await import('@archimancy/start-agentic/identity-runtime')).handleAgenticProfileIdentityRequest(request, 'external', context)`,
);
preserveAgenticIdentityCallbackSource(
  readyAgenticDedicatedIdentity,
  `async () => (await import('@archimancy/start-agentic/identity-runtime')).readyAgenticProfileIdentity('dedicated')`,
);
preserveAgenticIdentityCallbackSource(
  readyAgenticExternalIdentity,
  `async () => (await import('@archimancy/start-agentic/identity-runtime')).readyAgenticProfileIdentity('external')`,
);
