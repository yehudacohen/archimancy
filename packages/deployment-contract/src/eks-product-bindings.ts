import type { ApplicationTaskObjectOperation } from '@archimancy/core';
import { type ApplicationDeploymentPosture, isApplicationDeploymentPosture } from './deployment-posture.js';

export const applicationEksProductObjectAccessAnnotation = 'archimancy.com/eks-object-access';
export const applicationEksProductLakehouseAccessAnnotation = 'archimancy.com/eks-lakehouse-access';
/** Pod label for a workload that calls the Kubernetes API; the product tenant allows API egress to exactly these pods. */
export const applicationKubernetesApiClientLabel = 'archimancy.com/kubernetes-api';
export const applicationKubernetesApiClientLabelValue = 'required';
export const applicationEksProductTaskObjectOperationsAnnotation = 'archimancy.com/eks-task-object-operations';

export type ApplicationEksProductLakehouseOperation = 'read' | 'write' | 'admin';

export interface ApplicationEksProductLakehouseAccess {
  readonly serviceAccount: string;
  readonly provisionServiceAccount: boolean;
  readonly operations: readonly ApplicationEksProductLakehouseOperation[];
}

export function isApplicationEksProductLakehouseAccess(value: unknown): value is ApplicationEksProductLakehouseAccess {
  return record(value) && label(value.serviceAccount) && typeof value.provisionServiceAccount === 'boolean'
    && isApplicationEksProductLakehouseOperations(value.operations);
}

export function isApplicationEksProductLakehouseOperations(value: unknown): value is readonly ApplicationEksProductLakehouseOperation[] {
  return Array.isArray(value) && value.length > 0 && new Set(value).size === value.length
    && value.every(operation => operation === 'read' || operation === 'write' || operation === 'admin');
}

/** Declarative S3 bucket lifecycle expiration rule (optional key prefix and multipart upload cleanup). */
export interface ApplicationAwsS3BucketLifecycleRule {
  /** Stable rule identifier (1-255 characters, unique within the bucket). */
  readonly id: string;
  /** Optional S3 object key prefix (for example `'staging/raw-payloads/'`). Omit to apply to the whole bucket. */
  readonly prefix?: string;
  /** Days after creation until matching current object versions expire (`1..36500`). */
  readonly expireAfterDays: number;
  /** Optional days after initiation before incomplete multipart uploads under this prefix are aborted (`1..36500`). */
  readonly abortIncompleteMultipartUploadDays?: number;
}

export function isApplicationAwsS3BucketLifecycleRule(value: unknown): value is ApplicationAwsS3BucketLifecycleRule {
  return record(value)
    && typeof value.id === 'string' && value.id.length >= 1 && value.id.length <= 255 && !/[\r\n]/u.test(value.id)
    && (value.prefix === undefined || (typeof value.prefix === 'string' && value.prefix.length > 0 && !value.prefix.startsWith('/')))
    && typeof value.expireAfterDays === 'number' && Number.isSafeInteger(value.expireAfterDays) && value.expireAfterDays >= 1 && value.expireAfterDays <= 36_500
    && (value.abortIncompleteMultipartUploadDays === undefined
      || (typeof value.abortIncompleteMultipartUploadDays === 'number' && Number.isSafeInteger(value.abortIncompleteMultipartUploadDays)
        && value.abortIncompleteMultipartUploadDays >= 1 && value.abortIncompleteMultipartUploadDays <= 36_500));
}

export interface ApplicationEksProductObjectAccess {
  readonly serviceAccount: string;
  readonly provisionServiceAccount: boolean;
  readonly operations: readonly ApplicationTaskObjectOperation[];
}

export function isApplicationEksProductObjectAccess(value: unknown): value is ApplicationEksProductObjectAccess {
  return record(value) && label(value.serviceAccount) && typeof value.provisionServiceAccount === 'boolean'
    && isApplicationEksProductObjectOperations(value.operations);
}

export function isApplicationEksProductObjectOperations(value: unknown): value is readonly ApplicationTaskObjectOperation[] {
  return Array.isArray(value) && value.length > 0 && new Set(value).size === value.length
    && value.every(operation => operation === 'get' || operation === 'head' || operation === 'put' || operation === 'delete');
}

/**
 * References emitted by the product plan and passed to the selected application
 * profile. These are deployment inputs. No credential values travel here.
 */
export interface ApplicationEksProductPublicIngressDnsBinding {
  readonly hostedZoneId: string;
  readonly evaluateTargetHealth: boolean;
  readonly records: readonly {
    readonly name: string;
    readonly type: 'A';
    readonly resourceId: string;
  }[];
}

export interface ApplicationEksProductPublicIngressBinding {
  /** Backing ingress controller mode (`'alb'` by default for backward compatibility, or `'gateway'` for the shared Envoy Gateway). */
  readonly mode?: 'alb' | 'gateway';
  readonly hosts: readonly string[];
  readonly publicOrigin: string;
  readonly scheme: 'internet-facing' | 'internal';
  readonly serviceName: string;
  readonly servicePort: number;
  readonly targetPort: number;
  /**
   * `'public'` (default) aligns Hydra's `issuer` and `publicUrl` to `publicOrigin`;
   * `'internal'` keeps Hydra's OAuth2/OIDC endpoints on the internal product host
   * to preserve inbound cross-product `machineIdentity.grants`, so public-host
   * authorization-code clients cannot use them.
   */
  readonly identityIssuer?: 'public' | 'internal';
  readonly dns?: ApplicationEksProductPublicIngressDnsBinding;
}

export interface ApplicationEksProductPodDisruptionBudgetBinding {
  readonly workload: string;
  readonly minAvailable?: number | string;
  readonly maxUnavailable?: number | string;
  readonly selectorLabels?: Readonly<Record<string, string>>;
}

export interface ApplicationEksProductResilienceBinding {
  readonly preferStable?: {
    readonly workloads?: readonly string[];
    readonly identity?: boolean;
    readonly toleration?: {
      readonly key: string;
      readonly operator: 'Equal';
      readonly value: string;
      readonly effect: 'NoSchedule';
    };
    readonly nodeAffinity: {
      readonly key: string;
      readonly value: string;
      readonly weight: 100;
    };
    readonly topologySpreadConstraints: readonly {
      readonly topologyKey: 'kubernetes.io/hostname';
      readonly maxSkew: 1;
      readonly whenUnsatisfiable: 'ScheduleAnyway';
    }[];
  };
  readonly podDisruptionBudgets?: readonly ApplicationEksProductPodDisruptionBudgetBinding[];
}

export interface ApplicationEksProductPublicGatewayBinding {
  readonly name: 'public';
  readonly namespace: string;
  readonly listener?: 'https';
  /** Hostnames authorized for this product and environment on the platform `public` Gateway. */
  readonly allowedPublicHostnames: readonly string[];
  /** Platform apex domain refused as a public satellite `HTTPRoute` or `TLSRoute` target. */
  readonly protectedDomain?: string;
}

export interface ApplicationEksProductBindings {
  readonly apiVersion: 'archimancy.eksProductBindings/v1alpha1';
  readonly application: string;
  readonly environment: string;
  /** Resolved operational posture (`cost` for dev/staging, `availability` for production). */
  readonly posture?: ApplicationDeploymentPosture;
  readonly namespace: string;
  readonly hostname: string;
  readonly gateway: { readonly name: 'internal'; readonly namespace: string; readonly listener: 'https' };
  /** Present when the platform provisions an enabled shared `public` Gateway. */
  readonly publicGateway?: ApplicationEksProductPublicGatewayBinding;
  readonly databases: readonly ApplicationEksProductDatabaseBinding[];
  readonly secrets: readonly { readonly id: string; readonly name: string; readonly keys: readonly string[] }[];
  readonly objects?: {
    readonly bucket: string;
    readonly region: string;
    readonly prefix: string;
    readonly serviceAccount: string;
    readonly lifecycleRules?: readonly ApplicationAwsS3BucketLifecycleRule[];
  };
  readonly lakehouse?: { readonly tableBucketArn: string; readonly region: string; readonly endpoint: string; readonly namespace: string; readonly serviceAccount: string };
  readonly eventLog?: ApplicationEksProductEventLogBinding;
  readonly actorRuntime?: ApplicationEksProductActorRuntimeBinding;
  readonly workflows?: ApplicationEksProductWorkflowEngineBinding;
  readonly jobRuntime?: ApplicationEksProductJobRuntimeBinding;
  readonly identity?: {
    readonly issuer: string;
    readonly kratos: { readonly publicUrl: string; readonly adminUrl: string };
    readonly hydra: { readonly publicUrl: string; readonly adminUrl: string };
    /** Explicit enablement flags for Kratos self-service email flows. */
    readonly flows?: {
      readonly recovery: boolean;
      readonly verification: boolean;
    };
  };
  readonly machineIdentity?: {
    readonly grants: readonly ApplicationEksProductMachineGrantBinding[];
    readonly clients: readonly ApplicationEksProductMachineClientBinding[];
  };
  readonly registry?: { readonly accountId: string; readonly region: string; readonly repositoryPrefix: string };
  readonly email?: {
    readonly sender: string;
    readonly region: string;
    readonly configurationSet: string;
    readonly feedbackQueueUrl: string;
    readonly serviceAccount: string;
  };
  readonly inbox?: ApplicationEksProductSesInboxBinding;
  /** Declarative CDN binding (CloudFront distribution + Pod Identity service account for scoped invalidations). */
  readonly cdn?: ApplicationEksProductCdnBinding;
  /** Optional direct AWS ALB public Ingress binding. */
  readonly publicIngress?: ApplicationEksProductPublicIngressBinding;
  /** Optional opt-in workload resilience settings (prefer-stable affinity, hostname spread, and PDBs). */
  readonly resilience?: ApplicationEksProductResilienceBinding;
  /** Optional command-processor bookkeeping retention overrides projected to `ARCHIMANCY_BOOKKEEPING_*_WINDOW_SECONDS`. */
  readonly bookkeepingRetention?: ApplicationEksProductBookkeepingRetentionBinding;
  /** Optional Rivet workflow and idempotency retention ceiling overrides projected to `ARCHIMANCY_RIVET_*_RETENTION_SECONDS`. */
  readonly workflowRetention?: ApplicationEksProductWorkflowRetentionBinding;
  /**
   * Optional opt-in fixed Rivet workflow shard count (`1..100`) projected to
   * `ARCHIMANCY_RIVET_WORKFLOW_SHARDS`.
   *
   * Keep the shard count stable across active retention windows and drain before
   * changing `K`, because changing `K` remaps idempotency keys, admission
   * lookups, and signal waiters across shards. During an enabling mixed-fleet
   * rollout, a key admitted by a sharded pod can run again on a not-yet-sharded
   * legacy pod, and separate legacy and shard slot pools can transiently double
   * effective concurrency. Drain past the idempotency and replay window before
   * disabling sharding after keyed sharded traffic: in-flight `ws<NN>_` runs
   * remain observable, signallable, and cancellable, but legacy starters do not
   * probe shard `wf_idempotency` tables.
   */
  readonly workflowShards?: number;
  readonly placement: {
    readonly stateless: {
      readonly nodeSelector?: Readonly<Record<string, string>>;
      /** Soft zone preference (`preferredDuringSchedulingIgnoredDuringExecution`) in cost posture. */
      readonly preferredAvailabilityZone?: string;
      readonly topologySpreadConstraints: readonly {
        readonly topologyKey: string;
        readonly maxSkew: number;
        readonly whenUnsatisfiable: 'DoNotSchedule' | 'ScheduleAnyway';
      }[];
    };
    readonly stateful: {
      readonly tolerations: readonly { readonly key: string; readonly operator: 'Equal'; readonly value: string; readonly effect: 'NoSchedule' }[];
      readonly nodeSelector: Readonly<Record<string, string>>;
      /** Soft zone preference (`preferredDuringSchedulingIgnoredDuringExecution`) in cost posture. */
      readonly preferredAvailabilityZone?: string;
    };
  };
}

/** Optional command-processor bookkeeping retention window overrides (`3600..31_536_000` seconds). */
export interface ApplicationEksProductBookkeepingRetentionBinding {
  readonly replayWindowSeconds?: number;
  readonly publicStreamWindowSeconds?: number;
}

/** Optional Rivet workflow and idempotency retention ceiling overrides (`60..31_536_000` seconds). */
export interface ApplicationEksProductWorkflowRetentionBinding {
  readonly workflowRetentionSeconds?: number;
  readonly idempotencyRetentionSeconds?: number;
}

/** Explicit discriminated platform EventLog binding projected for a product environment. */
export type ApplicationEksProductEventLogBinding =
  | {
      readonly kind: 'jetstream';
      readonly server: string;
      readonly subjectPrefix: string;
      readonly stream: string;
      readonly connectionSecret: { readonly name: string; readonly key: 'creds' };
      readonly inboxPrefix: string;
    }
  | {
      readonly kind: 'rivet';
      readonly endpoint: string;
      readonly namespace: string;
      readonly stream: string;
      readonly pool: string;
      readonly tokenSecret: { readonly name: string; readonly key: 'token' };
      /** Optional deterministic hash shard count (`1..64`) per lane. Defaults to `1`. */
      readonly shards?: number;
      /** Optional priority-ordered lanes (for example `['hot', 'bulk']`). Defaults to `['default']`. */
      readonly lanes?: readonly string[];
      /** When `true`, consumers drain the legacy single-actor `[stream]` key at highest priority alongside sharded keys. */
      readonly drainLegacyStream?: boolean;
      /** Optional stream retention in seconds (safe integer `>= 60`). Defaults to `604_800` (7 days) when omitted. */
      readonly retentionSeconds?: number;
    };

/** Explicit platform ActorRuntime binding projected for a product environment. */
export interface ApplicationEksProductActorRuntimeBinding {
  readonly kind: 'rivet';
  readonly endpoint: string;
  readonly namespace: string;
  readonly pool: string;
  readonly tokenSecret: { readonly name: string; readonly key: 'token' };
}

/** Explicit least-privilege Kubernetes JobRuntime binding projected for a product environment. */
export interface ApplicationEksProductJobRuntimeBinding {
  readonly kind: 'kubernetes';
  readonly namespace: string;
  readonly name: string;
  /** Submitter ServiceAccount bound to the namespaced `batch/v1` `jobs` Role. */
  readonly serviceAccount: string;
  /** Unprivileged, tokenless ServiceAccount used by spawned Job worker pods. */
  readonly jobServiceAccount: string;
  readonly role: string;
  readonly roleBinding: string;
  /** Immutable image reference pinned by `@sha256:<64-hex>` digest. */
  readonly image: string;
  readonly rbacRules: readonly {
    readonly apiGroups: readonly ['batch'];
    readonly resources: readonly ['jobs'];
    readonly verbs: readonly ('create' | 'get' | 'delete')[];
  }[];
  readonly env: Readonly<Record<string, string>>;
}

/** Explicit declarative CDN binding projected for a product environment. */
export interface ApplicationEksProductCdnBinding {
  readonly kind: 'aws-cloudfront';
  readonly domain: string;
  readonly publicOrigin: string;
  readonly distributionResourceId: string;
  readonly viewerAccessMode: 'public' | 'ip-allowlist' | 'access-token';
  readonly serviceAccount: string;
  readonly originVerifyHeaderName?: string;
}

/** Explicit discriminated platform WorkflowEngine binding projected for a product environment. */
export type ApplicationEksProductWorkflowEngineBinding =
  | {
      readonly kind: 'hatchet';
      readonly hostPort: string;
      readonly apiUrl: string;
      readonly tokenSecret: { readonly name: string; readonly key: 'token' };
    }
  | {
      readonly kind: 'rivet';
      readonly endpoint: string;
      readonly namespace: string;
      readonly pool: string;
      readonly tokenSecret: { readonly name: string; readonly key: 'token' };
    };

/** Durable metadata on the retained Secrets Manager credential. */
export const applicationEksProductMachineCredentialStatusTag = 'archimancy.com/machine-credential-status';

export interface ApplicationEksProductMachineGrantBinding {
  readonly clientId: string;
  readonly principalSubject: string;
  readonly role: string;
  readonly scopes: readonly string[];
}

export interface ApplicationEksProductMachineClientBinding {
  readonly client: string;
  readonly revision: number;
  readonly producer: string;
  readonly issuer: string;
  readonly clientId: string;
  readonly gatewayService: string;
  readonly scopes: readonly string[];
  readonly credential: { readonly name: string; readonly key: 'CLIENT_SECRET' };
}

export interface ApplicationEksProductSesInboxBinding {
  readonly region: string;
  readonly bucket: string;
  readonly prefix: string;
  readonly queueUrl: string;
  readonly recipients: readonly string[];
  readonly serviceAccount: string;
  readonly scheduleId: string;
  readonly attachmentStore?: string;
}

export interface ApplicationEksProductDatabaseBinding {
  readonly id: string;
  readonly cluster?: string;
  readonly host: string;
  readonly port: number;
  readonly database: string;
  /**
   * How the database's workload roles connect: through the platform pooler in transaction mode (`transaction`, the
   * default when the platform publishes a pooler), or straight to the server (`session`) for session features such
   * as LISTEN. `host` and `port` are always the direct address; the runtime role, migrations and setup Jobs use it.
   */
  readonly pooling?: 'transaction' | 'session';
  /** Runtime role credential for migrations and stores that still create their schema at startup. */
  readonly connectionSecret: { readonly name: string; readonly key: 'uri' };
  readonly workloads: readonly {
    readonly workload: string;
    readonly role: string;
    readonly connectionSecret: { readonly name: string; readonly key: 'uri' };
    /** Optional read-only endpoint routing selected by `layout.http[].databaseEndpoint`. */
    readonly databaseEndpoint?: 'read-service' | 'read-pooler';
    /** Optional CNPG direct read-service host selection mode (`'r'`, `'ro'`, or `'prefer-ro'`). */
    readonly readEndpointMode?: 'r' | 'ro' | 'prefer-ro';
  }[];
}

/** Kept in one place so the Kubernetes emitter and the ExternalSecret agree. */
export function applicationEksProductWorkloadSecretName(databaseSecret: string, role: string): string {
  return `${databaseSecret}-${role.replace(/^archimancy_w_/u, 'w-')}`;
}

/** Reads the references supplied by `archimancy deploy --profile` to its application compile. */
export function readApplicationEksProductBindings(serialized: string | undefined): ApplicationEksProductBindings | undefined {
  if (serialized === undefined) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(serialized);
  } catch {
    throw new Error('PRODUCT_PLATFORM_BINDINGS_INVALID: expected the product plan bindings document.');
  }
  if (!record(value) || value.apiVersion !== 'archimancy.eksProductBindings/v1alpha1'
    || !label(value.application) || !label(value.environment) || !label(value.namespace)
    || (value.posture !== undefined && !isApplicationDeploymentPosture(value.posture))
    || !dnsName(value.hostname) || !record(value.gateway) || !label(value.gateway.namespace)
    || value.gateway.name !== 'internal' || value.gateway.listener !== 'https'
    || (value.publicGateway !== undefined && !publicGatewayBinding(value.publicGateway))
    || !Array.isArray(value.databases) || !value.databases.every(databaseBinding)
    || !Array.isArray(value.secrets) || !value.secrets.every(secret => record(secret) && label(secret.id)
      && dnsName(secret.name) && Array.isArray(secret.keys) && secret.keys.every(key => typeof key === 'string' && /^[a-zA-Z0-9_.-]+$/u.test(key)))
    || !placementBinding(value.placement)
    || (value.objects !== undefined && (!record(value.objects) || !dnsName(value.objects.bucket)
      || !label(value.objects.region) || !label(value.objects.serviceAccount)
      || typeof value.objects.prefix !== 'string' || !/^[a-z0-9-]+\/$/u.test(value.objects.prefix)
      || (value.objects.lifecycleRules !== undefined && (!Array.isArray(value.objects.lifecycleRules)
        || !value.objects.lifecycleRules.every(isApplicationAwsS3BucketLifecycleRule)))))
    || (value.lakehouse !== undefined && (!record(value.lakehouse)
      || typeof value.lakehouse.tableBucketArn !== 'string'
      || !/^arn:aws(?:-[a-z]+)?:s3tables:[a-z0-9-]+:\d{12}:bucket\/[a-z0-9-]+$/u.test(value.lakehouse.tableBucketArn)
      || !label(value.lakehouse.region) || !label(value.lakehouse.serviceAccount)
      || typeof value.lakehouse.namespace !== 'string' || !/^[a-z0-9][a-z0-9_.-]{0,127}$/u.test(value.lakehouse.namespace)
      || typeof value.lakehouse.endpoint !== 'string' || !/^https:\/\/[a-z0-9.-]+(?:\/[a-z0-9/_-]+)?$/u.test(value.lakehouse.endpoint)))
    || (value.registry !== undefined && (!record(value.registry) || !label(value.registry.region)
      || typeof value.registry.accountId !== 'string' || !/^\d{12}$/u.test(value.registry.accountId)
      || typeof value.registry.repositoryPrefix !== 'string' || !/^[a-z0-9][a-z0-9/_-]*$/u.test(value.registry.repositoryPrefix)))
    || (value.eventLog !== undefined && !eventLogBinding(value.eventLog))
    || (value.actorRuntime !== undefined && !actorRuntimeBinding(value.actorRuntime))
    || (value.workflows !== undefined && !workflowEngineBinding(value.workflows))
    || (value.jobRuntime !== undefined && !jobRuntimeBinding(value.jobRuntime))
    || ('rivet' in value && value.rivet !== undefined)
    || (value.cdn !== undefined && !cdnBinding(value.cdn))
    || (value.publicIngress !== undefined && !publicIngressBinding(value.publicIngress))
    || (value.resilience !== undefined && !resilienceBinding(value.resilience))
    || (value.bookkeepingRetention !== undefined && !bookkeepingRetentionBinding(value.bookkeepingRetention))
    || (value.workflowRetention !== undefined && !workflowRetentionBinding(value.workflowRetention))
    || (value.workflowShards !== undefined && !workflowShardsBinding(value.workflowShards))
    || (value.identity !== undefined && (() => {
      if (!record(value.identity) || !record(value.identity.kratos) || !record(value.identity.hydra)) return true;
      const publicIngressOrigin = !record(value.cdn)
        && record(value.publicIngress)
        && typeof value.publicIngress.publicOrigin === 'string'
        && value.publicIngress.identityIssuer !== 'internal'
        ? value.publicIngress.publicOrigin
        : undefined;
      const expectedHydraPublicUrl = publicIngressOrigin ?? `https://${value.hostname}`;
      const expectedIssuer = record(value.cdn) && typeof value.cdn.publicOrigin === 'string'
        ? value.cdn.publicOrigin
        : (publicIngressOrigin ?? `https://${value.hostname}`);
      const validFlows = value.identity.flows === undefined
        || (record(value.identity.flows)
          && typeof value.identity.flows.recovery === 'boolean'
          && typeof value.identity.flows.verification === 'boolean');
      return !validFlows
        || value.identity.hydra.publicUrl !== expectedHydraPublicUrl
        || value.identity.issuer !== expectedIssuer
        || !serviceEndpoint(value.identity.kratos.publicUrl, value.namespace)
        || !serviceEndpoint(value.identity.kratos.adminUrl, value.namespace)
        || !serviceEndpoint(value.identity.hydra.adminUrl, value.namespace);
    })())
    || (value.machineIdentity !== undefined && !machineIdentityBinding(value.machineIdentity, value.hostname, value.gateway.namespace))
    || (value.inbox !== undefined && !inboxBinding(value.inbox))
    || (value.email !== undefined && (!record(value.email) || !label(value.email.region) || !label(value.email.serviceAccount)
      || typeof value.email.sender !== 'string' || !/^[a-z0-9._-]+@[a-z0-9.-]+$/u.test(value.email.sender)
      || typeof value.email.configurationSet !== 'string' || !/^[a-z0-9-]{1,64}$/u.test(value.email.configurationSet)
      || typeof value.email.feedbackQueueUrl !== 'string' || !/^https:\/\/sqs\.[a-z0-9-]+\.amazonaws\.com\/\d{12}\/[a-z0-9-]{1,80}$/u.test(value.email.feedbackQueueUrl)))) {
    throw new Error('PRODUCT_PLATFORM_BINDINGS_INVALID: expected the product plan bindings document.');
  }
  // typecast: the version and each binding used by the product profile were validated above.
  return value as unknown as ApplicationEksProductBindings;
}

function bookkeepingRetentionBinding(value: unknown): boolean {
  if (!record(value)) return false;
  for (const key of Object.keys(value)) {
    if (key !== 'replayWindowSeconds' && key !== 'publicStreamWindowSeconds') return false;
  }
  const validWindow = (entry: unknown) => entry === undefined
    || (typeof entry === 'number' && Number.isSafeInteger(entry) && entry >= 3_600 && entry <= 31_536_000);
  return validWindow(value.replayWindowSeconds) && validWindow(value.publicStreamWindowSeconds);
}

function workflowRetentionBinding(value: unknown): boolean {
  if (!record(value)) return false;
  for (const key of Object.keys(value)) {
    if (key !== 'workflowRetentionSeconds' && key !== 'idempotencyRetentionSeconds') return false;
  }
  const validWindow = (entry: unknown) => entry === undefined
    || (typeof entry === 'number' && Number.isSafeInteger(entry) && entry >= 60 && entry <= 31_536_000);
  return validWindow(value.workflowRetentionSeconds) && validWindow(value.idempotencyRetentionSeconds);
}

function workflowShardsBinding(value: unknown): boolean {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1 && value <= 100;
}

function eventLogBinding(value: unknown): boolean {
  if (!record(value)) return false;
  if (value.kind === 'jetstream') {
    return endpoint(value.server, 'nats:')
      && typeof value.subjectPrefix === 'string' && /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/u.test(value.subjectPrefix)
      && typeof value.stream === 'string' && /^[a-zA-Z0-9_-]+$/u.test(value.stream)
      && reference(value.connectionSecret, 'creds')
      && typeof value.inboxPrefix === 'string' && /^_INBOX\.[A-Za-z0-9_.-]+$/u.test(value.inboxPrefix);
  }
  if (value.kind === 'rivet') {
    const validShards = value.shards === undefined
      || (typeof value.shards === 'number' && Number.isSafeInteger(value.shards) && value.shards >= 1 && value.shards <= 64);
    const validLanes = value.lanes === undefined
      || (Array.isArray(value.lanes)
        && value.lanes.length > 0
        && new Set(value.lanes).size === value.lanes.length
        && value.lanes.every(lane => typeof lane === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u.test(lane)));
    const validDrainLegacy = value.drainLegacyStream === undefined || typeof value.drainLegacyStream === 'boolean';
    const validRetentionSeconds = value.retentionSeconds === undefined
      || (typeof value.retentionSeconds === 'number' && Number.isSafeInteger(value.retentionSeconds) && value.retentionSeconds >= 60);
    return endpoint(value.endpoint, 'http:')
      && label(value.namespace)
      && typeof value.stream === 'string' && /^[a-zA-Z0-9_-]+$/u.test(value.stream)
      && label(value.pool)
      && reference(value.tokenSecret, 'token')
      && validShards
      && validLanes
      && validDrainLegacy
      && validRetentionSeconds;
  }
  return false;
}

function actorRuntimeBinding(value: unknown): boolean {
  return record(value)
    && value.kind === 'rivet'
    && endpoint(value.endpoint, 'http:')
    && label(value.namespace)
    && label(value.pool)
    && reference(value.tokenSecret, 'token');
}

function workflowEngineBinding(value: unknown): boolean {
  if (!record(value)) return false;
  if (value.kind === 'hatchet') {
    return typeof value.hostPort === 'string' && endpoint(`http://${value.hostPort}`, 'http:')
      && endpoint(value.apiUrl, 'http:')
      && reference(value.tokenSecret, 'token');
  }
  if (value.kind === 'rivet') {
    return endpoint(value.endpoint, 'http:')
      && label(value.namespace)
      && label(value.pool)
      && reference(value.tokenSecret, 'token');
  }
  return false;
}

function jobRuntimeBinding(value: unknown): boolean {
  const allowedVerbs = new Set(['create', 'get', 'delete']);
  return record(value)
    && value.kind === 'kubernetes'
    && label(value.namespace)
    && label(value.name)
    && label(value.serviceAccount)
    && label(value.jobServiceAccount)
    && value.jobServiceAccount !== value.serviceAccount
    && label(value.role)
    && label(value.roleBinding)
    && typeof value.image === 'string' && /^[^\s@]+@sha256:[0-9a-f]{64}$/u.test(value.image)
    && Array.isArray(value.rbacRules) && value.rbacRules.length > 0
    && value.rbacRules.every((rule) => record(rule)
      && Array.isArray(rule.apiGroups) && rule.apiGroups.length === 1 && rule.apiGroups[0] === 'batch'
      && Array.isArray(rule.resources) && rule.resources.length === 1 && rule.resources[0] === 'jobs'
      && Array.isArray(rule.verbs) && rule.verbs.length > 0 && rule.verbs.every((verb) => typeof verb === 'string' && allowedVerbs.has(verb)))
    && record(value.env)
    && Object.values(value.env).every((entry) => typeof entry === 'string')
    && value.env.ARCHIMANCY_JOB_RUNTIME_SERVICE_ACCOUNT === value.jobServiceAccount;
}

function machineIdentityBinding(value: unknown, hostname: string, gatewayNamespace: string): boolean {
  const domain = hostname.split('.').slice(1).join('.');
  return record(value)
    && machineGrantBindings(value.grants)
    && Array.isArray(value.clients) && value.clients.every(client => record(client)
      && label(client.client) && label(client.producer) && machineClientId(client.clientId)
      && typeof client.revision === 'number' && Number.isSafeInteger(client.revision) && client.revision > 0
      && client.issuer === `https://${client.producer}.${domain}` && machineScopes(client.scopes)
      && dnsName(client.gatewayService) && client.gatewayService.split('.').slice(1).join('.') === `${gatewayNamespace}.svc.cluster.local`
      && reference(client.credential, 'CLIENT_SECRET') && record(client.credential) && client.credential.name === client.clientId);
}

function machineGrantBindings(value: unknown): value is readonly ApplicationEksProductMachineGrantBinding[] {
  return Array.isArray(value) && value.every(grant => record(grant)
    && machineClientId(grant.clientId) && typeof grant.principalSubject === 'string'
    && /^[a-z][a-z0-9-]*\/[a-z][a-z0-9-]*$/u.test(grant.principalSubject)
    && label(grant.role) && machineScopes(grant.scopes))
    && new Set(value.map(grant => grant.clientId)).size === value.length;
}

function machineClientId(value: unknown): boolean {
  return typeof value === 'string' && /^machine-[a-f0-9]{32}$/u.test(value);
}

function machineScopes(value: unknown): boolean {
  return Array.isArray(value) && value.length > 0 && new Set(value).size === value.length
    && value.every(scope => typeof scope === 'string' && /^[A-Za-z0-9:_./-]+$/u.test(scope));
}

/** Reads the producer's role grants projected into its identity workload. */
export function readApplicationEksProductMachineGrants(serialized: string): readonly ApplicationEksProductMachineGrantBinding[] {
  let grants: unknown;
  try { grants = JSON.parse(serialized); } catch { grants = undefined; }
  if (!machineGrantBindings(grants)) throw new Error('PRODUCT_MACHINE_GRANTS_INVALID: expected machine client role grants.');
  return grants;
}

function cdnBinding(value: unknown): boolean {
  return record(value)
    && value.kind === 'aws-cloudfront'
    && dnsName(value.domain)
    && value.publicOrigin === `https://${value.domain}`
    && typeof value.distributionResourceId === 'string' && value.distributionResourceId.length > 0
    && (value.viewerAccessMode === 'public' || value.viewerAccessMode === 'ip-allowlist' || value.viewerAccessMode === 'access-token')
    && label(value.serviceAccount)
    && (value.originVerifyHeaderName === undefined
      || (typeof value.originVerifyHeaderName === 'string' && /^[A-Za-z0-9-]+$/u.test(value.originVerifyHeaderName)));
}

function inboxBinding(value: unknown): boolean {
  return record(value) && label(value.region) && label(value.serviceAccount) && dnsName(value.bucket)
    && typeof value.prefix === 'string' && /^products\/[a-z0-9-]+\/[a-z0-9-]+\/$/u.test(value.prefix)
    && typeof value.queueUrl === 'string'
    && value.queueUrl.startsWith(`https://sqs.${value.region}.amazonaws.com/`)
    && /^https:\/\/sqs\.[a-z0-9-]+\.amazonaws\.com\/\d{12}\/[a-z0-9-]{1,80}$/u.test(value.queueUrl)
    && Array.isArray(value.recipients) && value.recipients.length > 0
    && value.recipients.every(recipient => typeof recipient === 'string' && /^[a-z0-9._+-]+@[a-z0-9.-]+$/u.test(recipient))
    && typeof value.scheduleId === 'string' && /^[a-z0-9][a-z0-9._-]{0,127}$/u.test(value.scheduleId)
    && (value.attachmentStore === undefined || label(value.attachmentStore));
}

function databaseBinding(value: unknown): boolean {
  return record(value) && label(value.id) && (value.cluster === undefined || label(value.cluster))
    && dnsName(value.host) && typeof value.port === 'number' && Number.isInteger(value.port) && value.port > 0 && value.port <= 65535
    && identifier(value.database) && reference(value.connectionSecret, 'uri')
    && (value.pooling === undefined || value.pooling === 'transaction' || value.pooling === 'session')
    && Array.isArray(value.workloads) && value.workloads.every(workload => record(workload)
      && typeof workload.workload === 'string' && workload.workload.startsWith('runtime:')
      && identifier(workload.role) && reference(workload.connectionSecret, 'uri')
      && (workload.databaseEndpoint === undefined || workload.databaseEndpoint === 'read-service' || workload.databaseEndpoint === 'read-pooler')
      && (workload.readEndpointMode === undefined || workload.readEndpointMode === 'r' || workload.readEndpointMode === 'ro' || workload.readEndpointMode === 'prefer-ro'));
}

function placementBinding(value: unknown): boolean {
  return record(value) && record(value.stateless) && record(value.stateful)
    && (value.stateless.nodeSelector === undefined
      || (record(value.stateless.nodeSelector) && Object.values(value.stateless.nodeSelector).every(entry => typeof entry === 'string')))
    && (value.stateless.preferredAvailabilityZone === undefined
      || (typeof value.stateless.preferredAvailabilityZone === 'string' && value.stateless.preferredAvailabilityZone.length > 0))
    && Array.isArray(value.stateless.topologySpreadConstraints) && value.stateless.topologySpreadConstraints.every(entry =>
      record(entry) && typeof entry.topologyKey === 'string' && typeof entry.maxSkew === 'number' && Number.isInteger(entry.maxSkew)
      && entry.maxSkew > 0 && (entry.whenUnsatisfiable === 'DoNotSchedule' || entry.whenUnsatisfiable === 'ScheduleAnyway'))
    && Array.isArray(value.stateful.tolerations) && value.stateful.tolerations.every(entry => record(entry)
      && typeof entry.key === 'string' && typeof entry.value === 'string' && entry.operator === 'Equal' && entry.effect === 'NoSchedule')
    && record(value.stateful.nodeSelector) && Object.values(value.stateful.nodeSelector).every(entry => typeof entry === 'string')
    && (value.stateful.preferredAvailabilityZone === undefined
      || (typeof value.stateful.preferredAvailabilityZone === 'string' && value.stateful.preferredAvailabilityZone.length > 0));
}

function publicGatewayBinding(value: unknown): boolean {
  return record(value)
    && value.name === 'public'
    && label(value.namespace)
    && (value.listener === undefined || value.listener === 'https')
    && Array.isArray(value.allowedPublicHostnames)
    && new Set(value.allowedPublicHostnames).size === value.allowedPublicHostnames.length
    && value.allowedPublicHostnames.every((host) => dnsName(host) && host.includes('.'))
    && (value.protectedDomain === undefined || (dnsName(value.protectedDomain) && value.protectedDomain.includes('.')));
}

function publicIngressDnsBinding(value: unknown): boolean {
  return record(value)
    && typeof value.hostedZoneId === 'string' && /^Z[A-Z0-9]+$/u.test(value.hostedZoneId)
    && typeof value.evaluateTargetHealth === 'boolean'
    && Array.isArray(value.records) && value.records.length > 0 && value.records.every(entry =>
      record(entry)
      && dnsName(entry.name)
      && entry.type === 'A'
      && typeof entry.resourceId === 'string' && entry.resourceId.length > 0);
}

function publicIngressBinding(value: unknown): boolean {
  return record(value)
    && (value.mode === undefined || value.mode === 'alb' || value.mode === 'gateway')
    && Array.isArray(value.hosts) && value.hosts.length > 0 && value.hosts.every(dnsName)
    && typeof value.publicOrigin === 'string' && endpoint(value.publicOrigin, 'https:')
    && (value.scheme === 'internet-facing' || value.scheme === 'internal')
    && label(value.serviceName)
    && typeof value.servicePort === 'number' && Number.isInteger(value.servicePort) && value.servicePort >= 1 && value.servicePort <= 65535
    && typeof value.targetPort === 'number' && Number.isInteger(value.targetPort) && value.targetPort >= 1 && value.targetPort <= 65535
    && (value.identityIssuer === undefined || value.identityIssuer === 'public' || value.identityIssuer === 'internal')
    && (value.dns === undefined || publicIngressDnsBinding(value.dns));
}

function isDisruptionBudgetValue(value: unknown): boolean {
  return (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
    || (typeof value === 'string' && /^(?:100|[1-9]?\d)%$/u.test(value));
}

function resilienceBinding(value: unknown): boolean {
  if (!record(value)) return false;
  if (value.preferStable !== undefined) {
    const ps = value.preferStable;
    if (!record(ps)) return false;
    if (ps.workloads !== undefined && (!Array.isArray(ps.workloads) || !ps.workloads.every(label))) return false;
    if (ps.identity !== undefined && typeof ps.identity !== 'boolean') return false;
    if (ps.toleration !== undefined && (!record(ps.toleration)
      || typeof ps.toleration.key !== 'string' || !ps.toleration.key
      || typeof ps.toleration.value !== 'string' || !ps.toleration.value
      || ps.toleration.operator !== 'Equal' || ps.toleration.effect !== 'NoSchedule')) return false;
    if (!record(ps.nodeAffinity) || typeof ps.nodeAffinity.key !== 'string' || !ps.nodeAffinity.key
      || typeof ps.nodeAffinity.value !== 'string' || !ps.nodeAffinity.value
      || ps.nodeAffinity.weight !== 100) return false;
    if (!Array.isArray(ps.topologySpreadConstraints) || !ps.topologySpreadConstraints.every(entry =>
      record(entry) && entry.topologyKey === 'kubernetes.io/hostname' && entry.maxSkew === 1
      && entry.whenUnsatisfiable === 'ScheduleAnyway')) return false;
  }
  if (value.podDisruptionBudgets !== undefined) {
    if (!Array.isArray(value.podDisruptionBudgets) || !value.podDisruptionBudgets.every(entry => {
      if (!record(entry) || !label(entry.workload)) return false;
      const hasMin = entry.minAvailable !== undefined;
      const hasMax = entry.maxUnavailable !== undefined;
      if (hasMin === hasMax) return false;
      if (hasMin && !isDisruptionBudgetValue(entry.minAvailable)) return false;
      if (hasMax && !isDisruptionBudgetValue(entry.maxUnavailable)) return false;
      if (entry.selectorLabels !== undefined) {
        if (!record(entry.selectorLabels)) return false;
        const pairs = Object.entries(entry.selectorLabels);
        if (pairs.length === 0 || !pairs.every(([k, v]) => k.length > 0 && typeof v === 'string' && v.length > 0)) return false;
      }
      return true;
    })) return false;
  }
  return true;
}

function reference(value: unknown, key: string): boolean {
  return record(value) && dnsName(value.name) && value.key === key;
}

function endpoint(value: unknown, scheme: string): boolean {
  if (typeof value !== 'string') return false;
  try {
    const url = new URL(value);
    return url.protocol === scheme && dnsName(url.hostname) && url.username === '' && url.password === ''
      && (url.pathname === '' || url.pathname === '/') && url.search === '' && url.hash === '';
  } catch {
    return false;
  }
}

function serviceEndpoint(value: unknown, namespace: string): boolean {
  if (typeof value !== 'string' || !endpoint(value, 'http:')) return false;
  const url = new URL(value);
  const [service, ...domain] = url.hostname.split('.');
  return label(service) && domain.join('.') === `${namespace}.svc.cluster.local` && Boolean(url.port);
}

function label(value: unknown): value is string {
  return typeof value === 'string' && /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(value);
}

function dnsName(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 253 && value.split('.').every(label);
}

function identifier(value: unknown): value is string {
  return typeof value === 'string' && /^[a-zA-Z_][a-zA-Z0-9_]*$/u.test(value);
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
