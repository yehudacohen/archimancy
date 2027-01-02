import type { ApplicationGraph, ApplicationObjectStoreNode, LabelSelector } from '@archimancy/core';
import {
  type ApplicationAwsDeploymentPlan,
  type ApplicationAwsPlanResource,
  type ApplicationAwsPlatformGatewayOutput,
  type ApplicationAwsPlatformOutputs,
  type ApplicationAwsS3BucketLifecycleRule,
  type ApplicationDeploymentPosture,
  type ApplicationEksProductBindings,
  type ApplicationEksProductLakehouseAccess,
  type ApplicationEksProductObjectAccess,
  type ApplicationLocalWorkloadTableAccess,
  applicationEksProductMachineCredentialStatusTag,
  applicationEksProductWorkloadSecretName,
  applicationLocalConnectionRoleWorkload,
  applicationPostgresModelChangePositionFunction,
  applicationPostgresRoleNames,
  applicationPostgresWorkloadRoleName,
  defaultApplicationDeploymentPosture,
  isApplicationAwsS3BucketLifecycleRule,
  isApplicationDeploymentPosture,
  isApplicationEksProductLakehouseAccess,
  isApplicationEksProductObjectAccess,
  type DeploymentJsonObject,
  type OryKratosCourierSpec,
  type OryKratosSelfServiceUiPaths,
  assertValidOidcProviders,
  buildKratosOidcProviderEntry,
  kubernetesLabelSelectorsOverlapForWorkloads,
  normalizeApplicationAwsDeploymentPlan,
  normalizeOidcCallbackBasePath,
  oidcSecretResourceSuffix,
  resolveKratosCourierConfig,
  resolveKratosSelfServiceUiPaths,
  sha256Hex,
  validateApplicationAwsDeploymentPlan,
} from '@archimancy/deployment-contract';
import { awsEmptyRuntimeAccessPlan, awsPlanEdges } from './aws-plan-helpers.js';
import { validatePublicSatellitePathPrefix } from './satellite-public-path-prefix.js';
import {
  applicationAwsPlatformConventions,
  applicationAwsPlatformSecretsReaderTrust,
  applicationAwsPlatformTenantDatabaseName,
  applicationAwsPlatformTenantRoleSecret,
  validateIamPermissionsBoundaryArn,
} from './aws-platform-plan.js';
import { type ApplicationAwsProductCdnSpec, addApplicationAwsProductCdn } from './aws-cdn-plan.js';
import { type ApplicationAwsProductEmailSpec, addApplicationAwsProductEmail } from './aws-email-plan.js';
import { type ApplicationEksProductMachineHistory, type ApplicationEksProductMachineIdentity, applicationEksProductMachineClients, applicationEksProductMachineCredential } from './eks-product-machine-identity.js';
import { localOryHydraImage, localOryKratosImage } from './local-ory-contribution.js';
import {
  type ApplicationEksProductSesInbox,
  compileApplicationEksProductSesInbox,
} from './eks-product-ses-inbox.js';
import {
  applicationKubernetesJobRuntimeEnvironment,
  applicationKubernetesJobRuntimeRbacRules,
  defaultKubernetesJobPodServiceAccountName,
  resolvePinnedContainerImageDigest,
} from './kubernetes-job-runtime-contribution.js';

/**
 * One workload connection's database access, exactly as the Local lowering computes it
 * (`applicationLocalWorkloadDatabaseConnections` over the product's own compile). Several connections of one
 * workload to one database share its login role.
 */
export interface ApplicationEksProductWorkloadDatabaseAccess {
  readonly workloadIdentity: string;
  readonly environmentScopeIdentity?: string;
  /** The selected database implementation; with the workload, it names the login role. */
  readonly implementationId: string;
  readonly tables: readonly ApplicationLocalWorkloadTableAccess[];
  readonly functions: readonly string[];
  /** Stores that still create their schema at startup; such a workload keeps the database's runtime role, as on Local. */
  readonly deferredStores: readonly string[];
  /**
   * The most connections the workload's pods can hold to this database at once (pool ceiling, dedicated
   * connections, pods at their scaling maximum plus rollout surge). It becomes the login role's connection limit and
   * counts against `quota.databaseConnections`.
   */
  readonly connections?: number;
  /** Optional read-only endpoint routing selected by `layout.http[].databaseEndpoint`. */
  readonly databaseEndpoint?: 'read-service' | 'read-pooler';
  /**
   * Optional CNPG direct read-service host selection mode (only valid when `databaseEndpoint === 'read-service'`):
   * - `'r'` (default): route strictly to `<cluster>-r` (primary + standbys, zero-downtime failover).
   * - `'prefer-ro'`: emit a multi-host URI preferring `<cluster>-ro` with automatic failover to `<cluster>-r`
   *   when standbys are unavailable (safe on 2-instance clusters; falls back to `-r` if platform omits `readOnlyService`).
   * - `'ro'`: route strictly to `<cluster>-ro` (requires `readOnlyService` and `instances >= 3`).
   */
  readonly readEndpointMode?: 'r' | 'ro' | 'prefer-ro';
}

/**
 * A command that runs once per deploy, after the product's workloads have rolled out, in the product namespace and
 * under its own ServiceAccount (never the application's runtime identity). It must be idempotent: it runs again
 * whenever its spec or `revision` changes, and a deploy that changes neither leaves the finished Job alone.
 */
export interface ApplicationEksProductSetupJob {
  /** A short lowercase DNS label, unique in the product; names the ServiceAccount `setup-<id>`. */
  readonly id: string;
  /**
   * A pinned image reference, or `{ artifact }` naming the logical reference of an image the application's compile
   * builds (the one its workloads run, listed as `Image` lines in the plan summary).
   */
  readonly image: string | { readonly artifact: string };
  /** The command and its arguments, from the image. */
  readonly command: readonly string[];
  readonly args?: readonly string[];
  /** Literal, non-secret variables. */
  readonly env?: Readonly<Record<string, string>>;
  /** Variables projected from Secret keys: the Job names the Secret and key, so no value is ever read or written. */
  readonly secretEnv?: readonly {
    readonly env: string;
    /** A secret this product declares in `secrets`, or a machine client this product produces or consumes. */
    readonly from: { readonly secret: string } | { readonly machineClient: string };
    /** One of the secret's declared keys, or `CLIENT_ID` / `CLIENT_SECRET` for a machine client. */
    readonly key: string;
  }[];
  /** Change it to run the same spec again. */
  readonly revision?: string;
  /** Default 900; at most 3600. */
  readonly timeoutSeconds?: number;
  /** Default 3; at most 10. */
  readonly backoffLimit?: number;
  /** The pod's CPU and memory, as request and limit. Defaults to 250m and 512Mi; the namespace quota counts them. */
  readonly resources?: { readonly cpu?: string; readonly memory?: string };
}

export type ApplicationEksProductOidcProviderKind = 'google' | 'github' | 'apple' | 'generic';

export type ApplicationEksProductSecretStore = 'secrets-manager' | 'ssm-parameter-store';

function traitSchemaAllowsString(schema: unknown): boolean {
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) return true;
  const schemaType = Reflect.get(schema, 'type');
  if (schemaType === undefined) return true;
  if (typeof schemaType === 'string') return schemaType === 'string';
  if (Array.isArray(schemaType)) return schemaType.includes('string');
  return true;
}

function assertOidcTraitsMatchIdentitySchema(
  identitySchema: string,
  providers: readonly Pick<ApplicationEksProductOidcProvider, 'id' | 'mapName' | 'nameTraitKey'>[],
): void {
  if (providers.length === 0) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(identitySchema);
  } catch {
    return;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return;
  const rootProperties = Reflect.get(parsed, 'properties');
  if (!rootProperties || typeof rootProperties !== 'object' || Array.isArray(rootProperties)) return;
  const traits = Reflect.get(rootProperties, 'traits');
  if (!traits || typeof traits !== 'object' || Array.isArray(traits)) return;
  const strictAdditionalProperties = Reflect.get(traits, 'additionalProperties') === false;
  const rawTraitsProps = Reflect.get(traits, 'properties');
  const declaredTraits = rawTraitsProps && typeof rawTraitsProps === 'object' && !Array.isArray(rawTraitsProps)
    ? rawTraitsProps
    : {};
  const rawPatternProps = Reflect.get(traits, 'patternProperties');
  const patternProperties = rawPatternProps && typeof rawPatternProps === 'object' && !Array.isArray(rawPatternProps)
    ? Object.entries(rawPatternProps)
    : [];
  const matchingTraitSchema = (key: string): { readonly found: true; readonly schema: unknown } | { readonly found: false } => {
    if (Object.hasOwn(declaredTraits, key)) {
      return { found: true, schema: Reflect.get(declaredTraits, key) };
    }
    for (const [pattern, schema] of patternProperties) {
      try {
        if (new RegExp(pattern).test(key)) {
          return { found: true, schema };
        }
      } catch {
        // Ignore invalid patternProperties regexes rather than crashing compile-time validation.
      }
    }
    return { found: false };
  };
  for (const provider of providers) {
    if (strictAdditionalProperties && !matchingTraitSchema('email').found) {
      throw new Error(
        `IDENTITY_OIDC_TRAIT_SCHEMA_MISMATCH: OIDC provider "${provider.id}" maps claim "email" to traits.email, which is not declared in identitySchema while traits.additionalProperties is false.`,
      );
    }
    if (provider.mapName !== false) {
      const traitKey = provider.nameTraitKey ?? 'name';
      const match = matchingTraitSchema(traitKey);
      if (strictAdditionalProperties && !match.found) {
        throw new Error(
          `IDENTITY_OIDC_TRAIT_SCHEMA_MISMATCH: OIDC provider "${provider.id}" maps full name to traits.${traitKey}, which is not declared in identitySchema while traits.additionalProperties is false. Set nameTraitKey to a declared trait property or set mapName: false.`,
        );
      }
      if (match.found && !traitSchemaAllowsString(match.schema)) {
        throw new Error(
          `IDENTITY_OIDC_TRAIT_SCHEMA_MISMATCH: OIDC provider "${provider.id}" maps full name as a string to traits.${traitKey}, whose identitySchema type does not allow strings. Set nameTraitKey to a string trait property or set mapName: false.`,
        );
      }
    }
  }
}

function assertValidOidcSecretPath(
  secretPath: string,
  providerId: string,
): string {
  if (
    typeof secretPath !== 'string'
    || secretPath.length === 0
    || /\s/u.test(secretPath)
    || secretPath.includes('*')
    || secretPath.includes('?')
    || secretPath.includes('..')
    || secretPath === '/'
    || secretPath.endsWith('/')
    || !/^[A-Za-z0-9/_+=.@-]+$/u.test(secretPath)
  ) {
    throw new Error(`PRODUCT_IDENTITY_OIDC_INVALID: provider "${providerId}" secretPath "${String(secretPath)}" must be a valid secret/parameter path without whitespace, wildcards, or traversal.`);
  }
  return secretPath;
}

function assertValidProductSecretStore(
  value: unknown,
  errorCode: string,
  label: string,
): ApplicationEksProductSecretStore {
  if (value === undefined || value === 'secrets-manager') return 'secrets-manager';
  if (value === 'ssm-parameter-store') return 'ssm-parameter-store';
  throw new Error(`${errorCode}: ${label} secret store "${String(value)}" must be "secrets-manager" or "ssm-parameter-store".`);
}

export interface ApplicationEksProductOidcProvider {
  /** Stable lowercase DNS-safe provider ID (used in `/self-service/methods/oidc/callback/<id>`). */
  readonly id: string;
  /** Built-in Kratos provider kind or `'generic'` for any OIDC-compliant IdP. */
  readonly provider: ApplicationEksProductOidcProviderKind;
  /** Optional display label rendered on the sign-in button. */
  readonly label?: string;
  /** Required HTTPS issuer URL when `provider === 'generic'`. */
  readonly issuerUrl?: string;
  /** OAuth/OIDC scopes requested from the provider. */
  readonly scopes?: readonly string[];
  /** Optional Secrets Manager / SSM secret path override (defaults to `/{product}/{environment}/identity/oidc/{id}`). */
  readonly secretPath?: string;
  /** Optional per-provider secret store override (defaults to `workloadSecretStore`, or `'secrets-manager'`). */
  readonly store?: ApplicationEksProductSecretStore;
  /** Map `name` claim (or `given_name` + `family_name`) into `traits.<nameTraitKey>` (default `true`). */
  readonly mapName?: boolean;
  /** Target trait property key for full-name mapping when `mapName !== false` (defaults to `'name'`). */
  readonly nameTraitKey?: string;
  /** Require `claims.email_verified == true` before mapping email for non-GitHub providers (default `true`). */
  readonly requireVerifiedEmail?: boolean;
}

/** Explicit typed shared platform providers a product binds on the EKS platform. */
export interface ApplicationEksProductPlatformServices {
  /** EventLog transport provided by the shared platform. */
  readonly eventLog?: 'jetstream' | 'rivet';
  /** ActorRuntime provided by the shared platform. */
  readonly actorRuntime?: 'rivet';
  /** WorkflowEngine provided by the shared platform. */
  readonly workflowEngine?: 'hatchet' | 'rivet';
  /** Finite Kubernetes JobRuntime RBAC and immutable image binding in the product namespace. */
  readonly jobRuntime?: 'kubernetes';
}

/**
 * One product environment on the shared EKS platform, read from the
 * platform's published outputs. The product never imports the platform's
 * source and never owns the cluster, its gateways or its Postgres server.
 */
export interface ApplicationEksProductSatelliteBrokerRouteSpec {
  /** Stable lowercase DNS-label route name (used for TLSRoute and NetworkPolicy names). */
  readonly name: string;
  /** SNI hostname routed via TLS passthrough directly to `serviceName:brokerPort`. */
  readonly hostname: string;
  /** Target Kubernetes Service name for the satellite hub. */
  readonly serviceName: string;
  /** Target TCP broker port terminated inside the satellite hub pod. */
  readonly brokerPort: number;
  /** Optional Gateway name (defaults to `'public'`). */
  readonly gatewayName?: string;
  /** Optional Gateway namespace (defaults to the platform internal gateway namespace). */
  readonly gatewayNamespace?: string;
  /** Optional Gateway listener `sectionName` (for example `'tls-passthrough'`). */
  readonly gatewaySectionName?: string;
  /** Optional NetworkPolicy `podSelector.matchLabels` (defaults to `{ 'app.kubernetes.io/name': serviceName }`). */
  readonly podSelectorLabels?: Readonly<Record<string, string>>;
}

export interface ApplicationEksProductSatelliteHttpRouteSpec {
  /** Stable lowercase DNS-label route name (used for HTTPRoute and NetworkPolicy names). */
  readonly name: string;
  /** Public HTTPS hostname authorized via `envoyGateway.publicGateway.allowedPublicHostnames`. */
  readonly hostname: string;
  /** Explicit public HTTP path prefixes routed to `serviceName:httpPort` (never `'/'` or `'/v1/internal'`). */
  readonly pathPrefixes: readonly string[];
  /** Target Kubernetes Service name for the satellite hub HTTP workload. */
  readonly serviceName: string;
  /** Target TCP HTTP port on `serviceName` (defaults to `8090`). */
  readonly httpPort?: number;
  /** Optional Gateway name (defaults to `'public'`). */
  readonly gatewayName?: string;
  /** Optional Gateway namespace (defaults to the platform gateway namespace). */
  readonly gatewayNamespace?: string;
  /** Optional Gateway listener `sectionName` (defaults to `'https'`). */
  readonly gatewaySectionName?: string;
  /** Optional NetworkPolicy `podSelector.matchLabels` (defaults to `{ 'app.kubernetes.io/name': serviceName }`). */
  readonly podSelectorLabels?: Readonly<Record<string, string>>;
}

export interface ApplicationEksProductPublicIngressPathSpec {
  /** Absolute HTTP path starting with `'/'` (no whitespace, `?`, `#`, or `..` segments). */
  readonly path: string;
  /** Kubernetes Ingress path match type (defaults to `'Prefix'`). */
  readonly pathType?: 'Prefix' | 'Exact';
}

export interface ApplicationEksProductPublicIngressRouteSpec {
  /** Lowercase DNS label identifying this companion Ingress and NetworkPolicy (unique; must not be `'identity-kratos'` or `'identity-hydra'`). */
  readonly name: string;
  /** One or more HTTP path rules routed to `serviceName`. */
  readonly paths: readonly ApplicationEksProductPublicIngressPathSpec[];
  /** Target Kubernetes Service name (lowercase DNS label). */
  readonly serviceName: string;
  /** Target Service port routed by the Ingress backend (defaults to `targetPort`). */
  readonly servicePort?: number;
  /** Target container/pod HTTP port opened in the product NetworkPolicy. */
  readonly targetPort: number;
  /** ALB IngressGroup rule priority (`1..99`; defaults to `30 + index`; must not collide with Kratos `10`, Hydra `20`, catch-all `100`, or another route). */
  readonly order?: number;
  /** ALB target health-check path (defaults to `'/ready'`). */
  readonly healthCheckPath?: string;
  /** Optional ALB health-check HTTP success codes (e.g. `'200'` or `'200-399'`). */
  readonly healthCheckSuccessCodes?: string;
  /** Optional NetworkPolicy `podSelector.matchLabels` (defaults to `{ 'app.kubernetes.io/name': serviceName }`). */
  readonly podSelectorLabels?: Readonly<Record<string, string>>;
}

export interface ApplicationEksProductPublicIngressDnsSpec {
  /** Route 53 hosted zone ID owning `publicIngress.hosts` (e.g. `'Z1234567890ABC'`). */
  readonly hostedZoneId: string;
  /** Route 53 AliasTarget `EvaluateTargetHealth` flag (defaults to `true`, recommended for ALBs). */
  readonly evaluateTargetHealth?: boolean;
}

export interface ApplicationEksProductPublicIngressSpec {
  /**
   * Backing ingress mode: `'alb'` (default) emits AWS Load Balancer Controller
   * `Ingress` resources; `'gateway'` emits Gateway API `HTTPRoute` resources
   * targeting the platform's shared `public` Envoy Gateway.
   */
  readonly mode?: 'alb' | 'gateway';
  /** Public DNS hostnames routed to the product's primary application Service. */
  readonly hosts: readonly string[];
  /** Regional ACM certificate ARN matching `outputs.platform.region` (required for `mode: 'alb'`; omitted for `mode: 'gateway'`). */
  readonly certificateArn?: string;
  /** AWS Load Balancer scheme (defaults to `'internet-facing'`). Only `'internet-facing'` is supported when `mode: 'gateway'`. */
  readonly scheme?: 'internet-facing' | 'internal';
  /** Kubernetes IngressClass name (defaults to `'alb'`; `'alb'` mode only). */
  readonly ingressClassName?: string;
  /** Primary application Service name (defaults to `{product}-web`). */
  readonly serviceName?: string;
  /** Target Service port routed by the Ingress/HTTPRoute backend (defaults to `targetPort`). */
  readonly servicePort?: number;
  /** Target container/pod HTTP port opened in the product NetworkPolicy (defaults to `3000`). */
  readonly targetPort?: number;
  /** ALB target health-check path (defaults to `'/'`; `'alb'` mode only). */
  readonly healthCheckPath?: string;
  /** Emit HTTP-to-HTTPS 443 redirect listener annotations (defaults to `true`; `'alb'` mode only). */
  readonly sslRedirect?: boolean;
  /** Optional explicit subnet IDs (`subnet-...`) for `alb.ingress.kubernetes.io/subnets`. Requires explicit `vpcCidrs` (`'alb'` mode only). */
  readonly subnets?: readonly string[];
  /** Optional AWS ALB name (1-32 alphanumeric/hyphen characters) for `alb.ingress.kubernetes.io/load-balancer-name` (`'alb'` mode only). */
  readonly loadBalancerName?: string;
  /** Optional IPv4 CIDRs permitted by the product NetworkPolicy to reach `targetPort` (defaults to `publicSubnetCidrs` for `internet-facing` or `privateSubnetCidrs` / `controlPlaneCidrs` for `internal`; `'alb'` mode only). */
  readonly vpcCidrs?: readonly string[];
  /** Optional NetworkPolicy `podSelector.matchLabels` scoping public ingress to target Service pods (defaults to `{ 'app.kubernetes.io/name': serviceName }`). */
  readonly podSelectorLabels?: Readonly<Record<string, string>>;
  /** Optional companion routes sharing an ALB IngressGroup or targeting the shared public Gateway. */
  readonly routes?: readonly ApplicationEksProductPublicIngressRouteSpec[];
  /**
   * Controls whether Hydra's `urls.self.issuer` and `urls.self.public` (plus
   * `bindings.identity.issuer` and `bindings.identity.hydra.publicUrl`) use the
   * public ingress origin (`'public'`, default) or stay on the internal product
   * origin (`'internal'`). Use `'internal'` when `publicIngress` must coexist
   * with inbound cross-product `machineIdentity.grants`.
   *
   * With `'internal'`, Hydra's OAuth2/OIDC endpoints remain on the internal
   * host, so public-host authorization-code clients cannot use them (only
   * `'public'` exposes Hydra's OAuth endpoints on the public host).
   */
  readonly identityIssuer?: 'public' | 'internal';
  /** Optional declarative Route 53 ALIAS records pointing each host in `hosts` at the provisioned ALB or platform public NLB. */
  readonly dns?: ApplicationEksProductPublicIngressDnsSpec;
}

export type ApplicationEksProductIdentitySelfServiceUiPathsSpec = OryKratosSelfServiceUiPaths;
export type ApplicationEksProductIdentityCourierSpec = OryKratosCourierSpec;

export interface ApplicationEksProductPodDisruptionBudgetSpec {
  /** Target workload name (lowercase DNS label; used for PDB name and default `app.kubernetes.io/name` selector). */
  readonly workload: string;
  /** Minimum available pods (non-negative integer or percentage string like `"50%"`). Mutually exclusive with `maxUnavailable`. */
  readonly minAvailable?: number | string;
  /** Maximum unavailable pods (non-negative integer or percentage string like `"25%"`). Mutually exclusive with `minAvailable`. */
  readonly maxUnavailable?: number | string;
  /** Optional explicit Deployment selector labels (defaults to `{ 'app.kubernetes.io/name': workload }`). */
  readonly selectorLabels?: Readonly<Record<string, string>>;
}

export interface ApplicationEksProductResilienceSpec {
  /**
   * Soft placement preferences (`preferredDuringSchedulingIgnoredDuringExecution`, weight `100`
   * on the platform stable capacity class) paired with hostname `topologySpreadConstraints`
   * (`maxSkew: 1`, `whenUnsatisfiable: 'ScheduleAnyway'`).
   */
  readonly preferStable?: {
    /** Product workload names that should prefer stable nodes and spread across hostnames. */
    readonly workloads?: readonly string[];
    /** When `true`, Kratos and Hydra Deployments prefer stable nodes and spread across hostnames without a hard capacity-class `nodeSelector`. */
    readonly identity?: boolean;
  };
  /** Optional `policy/v1` `PodDisruptionBudget` declarations matching target workload Deployment selectors. */
  readonly podDisruptionBudgets?: readonly ApplicationEksProductPodDisruptionBudgetSpec[];
}

export interface ApplicationEksProductSpec {
  /** Product name; a lowercase DNS label. */
  readonly product: string;
  /** An environment the platform publishes, for example `staging`. */
  readonly environment: string;
  /**
   * The product's Archimancy application name, which names its server-wide roles; defaults to `product`. It must
   * equal the `application` the platform declares for the product's databases.
   */
  readonly application?: string;
  /**
   * Databases on the shared Postgres server, one per application binding. `workloads` lists each workload
   * connection's access from the product's compile; each workload gets its own login role with exactly that access.
   */
  readonly databases?: readonly {
    readonly id: string;
    readonly workloads?: readonly ApplicationEksProductWorkloadDatabaseAccess[];
    /**
     * How this database's workload roles connect. `transaction` (the default when the platform publishes a pooler) goes
     * through its PgBouncer pooler in transaction mode: pods' client pools no longer map onto server connections, and
     * every workload role's limit is the pooler's cap for the database. Choose `session` for a database whose workloads
     * need session features (LISTEN/NOTIFY, session-level advisory locks, SET); they connect straight to the server and
     * their pod ceilings count against `quota.databaseConnections`. Migrations and setup always connect directly.
     */
    readonly pooling?: 'transaction' | 'session';
  }[];
  /** The combined revision of the compiled migration artifacts for this deployment. */
  readonly migrationRevision?: string;
  /**
   * Default secret store backend for workload Postgres roles, identity keys,
   * machine clients, declared app secrets (when a secret omits `store`), and
   * OIDC identity provider credentials (when a provider omits `store`).
   * Defaults to `'secrets-manager'`. Customer-managed KMS keys (CMK)
   * encrypting SSM `SecureString` parameters require an explicit `kms:Decrypt`
   * grant beyond AWS-managed `alias/aws/ssm`.
   */
  readonly workloadSecretStore?: ApplicationEksProductSecretStore;
  /** Secrets kept under the product's secret prefix (Secrets Manager or Standard-tier SSM Parameter Store) and projected by External Secrets. */
  readonly secrets?: readonly {
    readonly id: string;
    readonly keys: readonly string[];
    /** Generates the single projected key once and retains its value across applies. */
    readonly generate?: { readonly characters: number };
    /** Optional per-secret store override (defaults to `workloadSecretStore`). Use `'secrets-manager'` for values over 4 KB such as certificates. */
    readonly store?: 'secrets-manager' | 'ssm-parameter-store';
  }[];
  /** Explicit shared platform providers the product's workloads bind and call. */
  readonly uses?: ApplicationEksProductPlatformServices;
  /** Optional Kubernetes finite JobRuntime settings (required when `uses.jobRuntime: 'kubernetes'`). */
  readonly jobRuntime?: {
    /** Role/RoleBinding base name (lowercase DNS label; defaults to `<product>-job-runtime`). */
    readonly name?: string;
    /** Submitter ServiceAccount name bound to the `batch/v1` `jobs` Role (lowercase DNS label; defaults to `name`). */
    readonly serviceAccount?: string;
    /** Unprivileged, tokenless ServiceAccount for spawned Job worker pods (`automountServiceAccountToken: false`; must differ from `serviceAccount`). */
    readonly jobServiceAccount?: string;
    /** Immutable image reference pinned by `@sha256:<64-hex>` digest, or a tag resolved via `resolvedImageDigests`. */
    readonly image: string;
    /** Optional build-time map of image references to pinned `sha256:<64-hex>` digests or matching `@sha256:` references. */
    readonly resolvedImageDigests?: Readonly<Record<string, string>>;
    /** Optional `ttlSecondsAfterFinished` projected into the runtime environment. */
    readonly ttlSecondsAfterFinished?: number;
  };
  /** Optional EventLog.rivet topology and zero-drop legacy drain settings for this product environment. */
  readonly eventLog?: {
    /** Deterministic hash shard count (`1..64`) per lane. Defaults to `1`. */
    readonly shards?: number;
    /** Optional priority-ordered lanes. Omit to use only the default lane. */
    readonly lanes?: readonly string[];
    /** When `true`, consumers drain the legacy single-actor `[stream]` key at highest priority during shard cutover. */
    readonly drainLegacyStream?: boolean;
    /** Optional stream retention in seconds (safe integer `>= 60`). Defaults to `604_800` (7 days) when omitted. */
    readonly retentionSeconds?: number;
  };
  /** Opt in to the project's own Ory instance using the application's committed identity schema. */
  readonly identity?: {
    readonly identitySchema: string;
    /** Optional federated OIDC providers (Google, GitHub, Apple, or any generic OIDC IdP). */
    readonly oidcProviders?: readonly ApplicationEksProductOidcProvider[];
    /**
     * Optional vendor-neutral public path prefix used for OIDC callback redirect URIs
     * (defaults to `'/auth'`, producing `https://<browser-origin>/auth/self-service/methods/oidc/callback/<providerId>`).
     */
    readonly oidcCallbackBasePath?: string;
    /**
     * Optional relative UI paths for Ory Kratos self-service browser flows resolved
     * against `browserOrigin`. Defaults to `/sign-in` (login, error), `/sign-up`
     * (registration), `/recover` (recovery), `/verify` (verification), and `/account`
     * (settings).
     */
    readonly selfServiceUiPaths?: ApplicationEksProductIdentitySelfServiceUiPathsSpec;
    /**
     * Optional outbound SMTP courier configuration for Ory Kratos self-service
     * recovery and email verification flows. Credentials are sourced strictly
     * from a Kubernetes Secret projected by External Secrets.
     */
    readonly courier?: ApplicationEksProductIdentityCourierSpec;
  };
  /** The EKS machine identities this product supplies or consumes. Peers independently accept each link. */
  readonly machineIdentity?: ApplicationEksProductMachineIdentity;
  /**
   * Object storage on a retained bucket the platform publishes (purpose `objects`), reached through Pod Identity: the
   * workload's service account may use only this environment's prefix. No access key exists.
   */
  readonly objects?: {
    readonly bucket: string;
    /** Workload accounts and operations resolved by the application compile. */
    readonly workloads?: readonly ApplicationEksProductObjectAccess[];
    /** Optional prefix-scoped S3 expiration rules derived from authored object store `retention` policies. */
    readonly lifecycleRules?: readonly ApplicationAwsS3BucketLifecycleRule[];
  };
  /**
   * Columnar Iceberg lakehouse tables on a retained AWS S3 Tables bucket published by the platform,
   * reached via EKS Pod Identity with SigV4 (zero hardcoded credentials).
   */
  readonly lakehouse?: {
    readonly tableBucket: string;
    readonly namespace?: string;
    readonly workloads?: readonly ApplicationEksProductLakehouseAccess[];
  };
  /** The retained ECR repository the platform publishes for this product. */
  readonly repository?: string;
  /** Transactional sending identity in the product's own hosted zone. */
  readonly email?: ApplicationAwsProductEmailSpec;
  /** Inbound mail on an explicitly owned product zone through the shared SES inbox. */
  readonly inbox?: ApplicationEksProductSesInbox;
  /** Declarative same-origin CloudFront CDN fronting this product environment via private VPC Origin. */
  readonly cdn?: ApplicationAwsProductCdnSpec;
  /** Optional direct AWS Load Balancer Controller public Ingress (without CloudFront). */
  readonly publicIngress?: ApplicationEksProductPublicIngressSpec;
  /**
   * Optional Gateway API TLSRoute passthrough routes for satellite broker endpoints.
   * Do not enable alongside `satellite.exposure.brokerExposure` for the same satellite
   * in the same namespace to avoid emitting duplicate `TLSRoute` / `NetworkPolicy` resources.
   */
  readonly satelliteBrokerRoutes?: readonly ApplicationEksProductSatelliteBrokerRouteSpec[];
  /**
   * Optional path-scoped Gateway API HTTPRoute rules exposing only explicit public
   * satellite HTTP subpaths on the platform `public` Gateway without enabling
   * `publicIngress` or rewriting `product.identity`.
   */
  readonly satelliteHttpRoutes?: readonly ApplicationEksProductSatelliteHttpRouteSpec[];
  /** Internet egress (HTTPS only; instance metadata and private ranges stay blocked). */
  readonly internetEgress?: boolean;
  /** Once-per-deploy setup Jobs, run after the product's workloads have rolled out. */
  readonly setupJobs?: readonly ApplicationEksProductSetupJob[];
  /**
   * Optional operational posture override (`cost` vs `availability`). Defaults to
   * `cost` for `dev` and `staging` environments (primary-AZ co-location, scale-to-zero
   * queue workers) and `availability` for `production` environments (multi-AZ spread,
   * active minimum replicas).
   */
  readonly posture?: ApplicationDeploymentPosture;
  /**
   * Optional single-AZ co-location (e.g. for staging environments) that pins
   * stateless workloads to the same availability zone as Postgres and omits
   * cross-AZ spread to avoid inter-AZ data transfer charges.
   */
  readonly singleZoneCoLocation?: { readonly availabilityZone: string };
  /** Optional opt-in workload resilience settings (prefer-stable affinity, hostname spread, and PDBs). */
  readonly resilience?: ApplicationEksProductResilienceSpec;
  /** Optional command-processor bookkeeping retention window overrides (`3600..31_536_000` seconds). */
  readonly bookkeepingRetention?: {
    readonly replayWindowSeconds?: number;
    readonly publicStreamWindowSeconds?: number;
  };
  /** Optional Rivet workflow and idempotency retention ceiling overrides (`60..31_536_000` seconds). */
  readonly workflowRetention?: {
    readonly workflowRetentionSeconds?: number;
    readonly idempotencyRetentionSeconds?: number;
  };
  /**
   * Optional opt-in fixed Rivet workflow shard count (`1..100`; `undefined` or
   * `0` leaves sharding disabled).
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
  /**
   * Optional IAM managed policy ARN applied as `PermissionsBoundary` on every
   * IAM role emitted by this product plan.
   */
  readonly iamPermissionsBoundaryArn?: string;
  readonly quota?: {
    readonly cpu?: string;
    readonly memory?: string;
    readonly pods?: number;
    /**
     * The most connections the product may hold to the shared Postgres server across its databases: the plan is
     * refused when its workloads' connection ceilings add up to more, naming the largest.
     */
    readonly databaseConnections?: number;
  };
}

export type { ApplicationEksProductBindings } from '@archimancy/deployment-contract';

export interface ApplicationEksProductPlan {
  readonly plan: ApplicationAwsDeploymentPlan;
  readonly bindings: ApplicationEksProductBindings;
  readonly machineHistory: readonly ApplicationEksProductMachineHistory[];
}

/** Registered in-cluster composition identities of the product profile. */
export const applicationEksProductCompositions = {
  tenant: 'eks-product-tenant',
  secrets: 'eks-product-secrets',
  databaseRoles: 'eks-product-database-roles',
  identity: 'eks-product-identity',
  identityRoutes: 'eks-product-identity-routes',
  identityClients: 'eks-product-identity-clients',
  setupJobs: 'eks-product-setup-jobs',
  resilience: 'eks-product-resilience',
  publicIngress: 'eks-product-public-ingress',
  satelliteBrokerRoutes: 'eks-product-satellite-broker-routes',
  satelliteHttpRoutes: 'eks-product-satellite-http-routes',
  jobRuntime: 'eks-product-job-runtime',
} as const;

/**
 * Platform outputs + product spec -> a reviewable plan for one product
 * environment: its namespace (quota, limits, default-deny network policy,
 * restricted pod security), a secrets reader role and SecretStore, and the
 * ExternalSecrets for its database connections and declared secrets. An
 * opted-in identity installation owns its Ory routes. Alchemy owns
 * all effects.
 */
export interface ApplicationEksProductCompiledPodDisruptionBudget {
  readonly name: string;
  readonly selectorLabels?: Readonly<Record<string, string>>;
  readonly selector?: LabelSelector;
}

export interface ApplicationEksProductPlanContext {
  /** Existing `policy/v1` `PodDisruptionBudget` resources emitted by the application compiler during pass-2 planning. */
  readonly compiledPodDisruptionBudgets?: readonly ApplicationEksProductCompiledPodDisruptionBudget[];
  /** Pod template label maps of emitted `apps/v1` `Deployment` resources in the product namespace during pass-2 planning. */
  readonly compiledDeploymentPodLabels?: readonly Readonly<Record<string, string>>[];
}

export function compileApplicationEksProductPlan(
  outputs: ApplicationAwsPlatformOutputs,
  spec: ApplicationEksProductSpec,
  peers: readonly ApplicationEksProductSpec[] = [],
  previousMachineHistory: readonly ApplicationEksProductMachineHistory[] = [],
  context: ApplicationEksProductPlanContext = {},
): ApplicationEksProductPlan {
  assertLabel(spec.product, 'product');
  assertLabel(spec.environment, 'environment');
  if (spec.posture !== undefined && !isApplicationDeploymentPosture(spec.posture)) {
    throw new Error(`Product posture ${JSON.stringify(spec.posture)} must be cost or availability.`);
  }
  const posture = spec.posture ?? defaultApplicationDeploymentPosture(spec.environment);
  const parent = outputs.platform.parentDomain;
  const zones = outputs.zones.filter(({ environment }) => environment === spec.environment);
  if (zones.length === 0) throw new Error(`Platform ${outputs.platform.name} publishes no environment ${spec.environment}.`);
  const gateway = outputs.gateways.find(({ environments }) => environments.includes(spec.environment));
  if (!gateway) throw new Error(`Platform ${outputs.platform.name} has no gateway admitting ${spec.environment}.`);
  if (gateway.name !== 'internal') {
    throw new Error(`Environment ${spec.environment} is served by the ${gateway.name} gateway; public exposure is a separate approval and is not part of this profile.`);
  }
  const namespace = `${spec.product}-${spec.environment}`;
  if (namespace.length > 63) throw new Error(`Namespace ${namespace} is longer than 63 characters.`);
  const platformNamespaces = new Set([
    gateway.namespace,
    outputs.services.postgres.namespace,
    outputs.services.eventLog.namespace,
    outputs.services.workflowEngine.namespace,
    applicationAwsPlatformConventions.secretsController.namespace,
  ]);
  if (platformNamespaces.has(namespace) || /^(?:kube-|platform-)/u.test(namespace)) throw new Error(`Namespace ${namespace} is reserved for the platform.`);
  const hostname = `${spec.product}.${spec.environment}.${parent}`;
  const role = `${outputs.secrets.tenantRolePrefix}${spec.product}-${spec.environment}`;
  if (role.length > 64) throw new Error(`Secrets reader role ${role} is longer than 64 characters.`);
  const secretPrefix = `/${spec.product}/${spec.environment}/`;
  const ids = (values: readonly { readonly id: string }[], what: string) => {
    const seen = new Set<string>();
    for (const { id } of values) {
      assertLabel(id, what);
      if (seen.has(id)) throw new Error(`Product ${spec.product} declares ${what} ${id} twice.`);
      seen.add(id);
    }
  };
  ids(spec.databases ?? [], 'database');
  ids(spec.secrets ?? [], 'secret');
  ids(spec.setupJobs ?? [], 'setup job');

  const postgres = outputs.services.postgres;
  const application = spec.application ?? spec.product;
  const host = `${postgres.service}.${postgres.namespace}.svc.cluster.local`;
  const pooler = postgres.pooler;
  const readPooler = postgres.readPooler;
  const readServiceHost = postgres.readService ? `${postgres.readService}.${postgres.namespace}.svc.cluster.local` : undefined;
  const readOnlyServiceHost = postgres.readOnlyService ? `${postgres.readOnlyService}.${postgres.namespace}.svc.cluster.local` : undefined;
  const databases = (spec.databases ?? []).map(({ id, workloads, pooling: requested }) => {
    if (id === 'roles') return reservedDatabase(id);
    // The platform creates this database and the environment's runtime role (and its credential), which owns it.
    const database = applicationAwsPlatformTenantDatabaseName(spec.product, spec.environment, id);
    const poolerCap = requested === 'session' || !pooler
      ? undefined
      : (pooler.databaseConnectionsPerDatabase?.[database] ?? pooler.connectionsPerDatabase);
    const readPoolerCap = !readPooler
      ? undefined
      : (readPooler.databaseConnectionsPerDatabase?.[database] ?? readPooler.connectionsPerDatabase);
    return {
      id,
      host,
      port: postgres.port,
      pooling: requested === 'session' || !pooler ? 'session' as const : 'transaction' as const,
      // Where the database's workload roles connect; the runtime role keeps the direct `host`.
      workloadHost: requested === 'session' || !pooler ? host : `${pooler.service}.${postgres.namespace}.svc.cluster.local`,
      workloadPort: requested === 'session' || !pooler ? postgres.port : pooler.port,
      poolerCap,
      readPoolerCap,
      database,
      connectionSecret: { name: `${spec.product}-db-${id}`, key: 'uri' as const },
      remoteKey: applicationAwsPlatformTenantRoleSecret(spec.product, spec.environment, 'runtime'),
      workloads: workloadRoles(application, spec.environment, workloads ?? [], poolerCap, {
        readServiceHost,
        readOnlyServiceHost,
        instances: postgres.instances,
        readServicePort: postgres.port,
        readPoolerHost: readPooler ? `${readPooler.service}.${postgres.namespace}.svc.cluster.local` : undefined,
        readPoolerPort: readPooler?.port,
        readPoolerCap,
      }).map((workload) => ({
        ...workload,
        connectionSecret: { name: applicationEksProductWorkloadSecretName(`${spec.product}-db-${id}`, workload.role), key: 'uri' as const },
        remoteKey: applicationAwsPlatformTenantRoleSecret(spec.product, spec.environment, `workloads/${workload.role}`),
      })),
    };
  });
  assertDatabaseConnectionBudget(spec.quota?.databaseConnections, databases, (spec.databases ?? []).map(({ id, workloads }) => ({ id, workloads: workloads ?? [] })));
  const provisionerSecret = `${spec.product}-db-provisioner`;
  const withRoles = databases.filter(({ workloads }) => workloads.length > 0);
  if (withRoles.length > 0 && !postgres.clientImage) {
    throw new Error(`Platform ${outputs.platform.name} publishes no services.postgres.clientImage for the product's database setup Jobs.`);
  }
  const workloadSecretStore = assertValidProductSecretStore(spec.workloadSecretStore, 'PRODUCT_SECRET_STORE_INVALID', 'workloadSecretStore');
  const secrets = (spec.secrets ?? []).map(({ id, keys, generate, store }) => {
    if (store !== undefined && store !== 'secrets-manager' && store !== 'ssm-parameter-store') {
      throw new Error(`PRODUCT_SECRET_STORE_INVALID: secret ${id} store must be "secrets-manager" or "ssm-parameter-store", received ${JSON.stringify(store)}.`);
    }
    const [key] = keys;
    if (key === undefined) throw new Error(`Product secret ${id} lists no keys.`);
    if (generate && (keys.length !== 1 || typeof key !== 'string' || !/^[A-Za-z0-9._-]+$/u.test(key) || !Number.isInteger(generate.characters)
      || generate.characters < 1 || generate.characters > 4096)) {
      throw new Error(`Product generated secret ${id} needs one key and a length from 1 to 4096 characters.`);
    }
    return { id, name: `${spec.product}-${id}`, keys: [...keys], remoteKey: `${secretPrefix}${id}`, store: store ?? workloadSecretStore,
      ...(generate ? { generation: { key, characters: generate.characters } } : {}) };
  });
  const uses = validateProductPlatformServices(spec.uses);
  const tenantMatches = ({ product, environment }: { readonly product: string; readonly environment: string }) =>
    product === spec.product && environment === spec.environment;
  const usesJetStream = uses.eventLog === 'jetstream';
  const usesRivetEventLog = uses.eventLog === 'rivet';
  if (spec.eventLog !== undefined && !usesRivetEventLog) {
    throw new Error("PRODUCT_EVENT_LOG_INVALID: eventLog topology options require uses.eventLog: 'rivet'.");
  }
  validateProductRivetEventLogOptions(spec.eventLog);
  const usesRivetActors = uses.actorRuntime === 'rivet';
  const usesRivetWorkflows = uses.workflowEngine === 'rivet';
  const usesRivet = usesRivetActors || usesRivetEventLog || usesRivetWorkflows;
  const usesHatchet = uses.workflowEngine === 'hatchet';
  const usesKubernetesJobRuntime = uses.jobRuntime === 'kubernetes';
  if (spec.jobRuntime !== undefined && !usesKubernetesJobRuntime) {
    throw new Error("PRODUCT_JOB_RUNTIME_INVALID: jobRuntime options require uses.jobRuntime: 'kubernetes'.");
  }
  const jobRuntime = usesKubernetesJobRuntime
    ? (() => {
        if (!spec.jobRuntime) {
          throw new Error("PRODUCT_JOB_RUNTIME_INVALID: uses.jobRuntime: 'kubernetes' requires spec.jobRuntime.image pinned by @sha256 digest.");
        }
        const name = spec.jobRuntime.name ?? `${spec.product}-job-runtime`;
        const serviceAccount = spec.jobRuntime.serviceAccount ?? name;
        assertLabel(name, 'jobRuntime.name');
        assertLabel(serviceAccount, 'jobRuntime.serviceAccount');
        const jobServiceAccount = spec.jobRuntime.jobServiceAccount ?? defaultKubernetesJobPodServiceAccountName(serviceAccount);
        assertLabel(jobServiceAccount, 'jobRuntime.jobServiceAccount');
        if (jobServiceAccount === serviceAccount) {
          throw new Error('PRODUCT_JOB_RUNTIME_INVALID: jobRuntime.jobServiceAccount must differ from submitter jobRuntime.serviceAccount.');
        }
        const image = resolvePinnedContainerImageDigest(
          spec.jobRuntime.image,
          'jobRuntime.image',
          spec.jobRuntime.resolvedImageDigests,
        );
        const ttlSecondsAfterFinished = spec.jobRuntime.ttlSecondsAfterFinished;
        if (
          ttlSecondsAfterFinished !== undefined
          && (!Number.isSafeInteger(ttlSecondsAfterFinished) || ttlSecondsAfterFinished < 0)
        ) {
          throw new Error('PRODUCT_JOB_RUNTIME_INVALID: jobRuntime.ttlSecondsAfterFinished must be a non-negative safe integer.');
        }
        const rbacRules = applicationKubernetesJobRuntimeRbacRules();
        const env = applicationKubernetesJobRuntimeEnvironment({
          namespace,
          image,
          serviceAccountName: serviceAccount,
          jobServiceAccountName: jobServiceAccount,
          ...(ttlSecondsAfterFinished !== undefined ? { ttlSecondsAfterFinished } : {}),
        });
        return {
          kind: 'kubernetes' as const,
          namespace,
          name,
          serviceAccount,
          jobServiceAccount,
          role: name,
          roleBinding: name,
          image,
          rbacRules,
          env,
          ...(ttlSecondsAfterFinished !== undefined ? { ttlSecondsAfterFinished } : {}),
        };
      })()
    : undefined;
  const eventLog = outputs.services.eventLog;
  const eventCredentials = usesJetStream ? eventLog.tenants?.find(tenantMatches) : undefined;
  const workflows = outputs.services.workflowEngine;
  const workflowCredentials = usesHatchet ? workflows.tenants?.find(tenantMatches) : undefined;
  const rivet = outputs.services.rivet;
  if (usesRivet && !rivet) {
    throw new Error(`PRODUCT_PLATFORM_SERVICE_NOT_PUBLISHED: platform ${outputs.platform.name} publishes no services.rivet.`);
  }
  const rivetCredentials = usesRivet && rivet ? rivet.tenants?.find(tenantMatches) : undefined;
  if (rivetCredentials) {
    if (usesRivetActors && !rivetCredentials.pools.includes('actors')) {
      throw new Error(`PRODUCT_PLATFORM_RIVET_POOL_NOT_PUBLISHED: platform Rivet tenant ${spec.product}/${spec.environment} does not publish pool 'actors'.`);
    }
    if (usesRivetEventLog && !rivetCredentials.pools.includes('events')) {
      throw new Error(`PRODUCT_PLATFORM_RIVET_POOL_NOT_PUBLISHED: platform Rivet tenant ${spec.product}/${spec.environment} does not publish pool 'events'.`);
    }
    if (usesRivetWorkflows && !rivetCredentials.pools.includes('workflows')) {
      throw new Error(`PRODUCT_PLATFORM_RIVET_POOL_NOT_PUBLISHED: platform Rivet tenant ${spec.product}/${spec.environment} does not publish pool 'workflows'.`);
    }
  }
  const eventSecretName = `${spec.product}-platform-nats`;
  const workflowSecretName = `${spec.product}-platform-hatchet`;
  const rivetSecretName = `${spec.product}-platform-rivet`;
  const identity = spec.identity && productIdentity(outputs, spec, spec.identity.identitySchema, namespace, hostname, workloadSecretStore);
  const { links: machineLinks, history: machineHistory } = applicationEksProductMachineClients(spec, peers, parent, previousMachineHistory);
  const registrations = machineLinks.filter(link => link.producer === spec.product);
  const outboundClients = machineLinks.filter(link => link.consumer === spec.product);
  const maester = (spec.machineIdentity?.grants !== undefined || machineHistory.some(row => row.producer === spec.product)) && identity ? {
    host: new URL(outputs.cluster.endpoint).hostname,
    cidrs: outputs.cluster.controlPlaneCidrs,
  } : undefined;
  if (maester && !maester.cidrs?.length) throw new Error('PRODUCT_MACHINE_API_NETWORK_REQUIRED: publish the EKS control-plane subnet CIDRs.');
  if (outboundClients.length > 0 && !gateway.clusterService) throw new Error('PRODUCT_MACHINE_GATEWAY_REQUIRED: publish the internal Envoy Service.');
  const repository = spec.repository === undefined ? undefined : outputs.retained.repositories.find(({ name }) => name === spec.repository);
  if (spec.repository !== undefined && !repository?.name.startsWith(`${spec.product}/`)) {
    throw new Error(`Platform ${outputs.platform.name} publishes no product repository ${spec.repository} for ${spec.product}.`);
  }

  const iamPermissionsBoundaryArn = validateIamPermissionsBoundaryArn(spec.iamPermissionsBoundaryArn);
  const resources: ApplicationAwsPlanResource[] = [];
  const add = (id: string, service: ApplicationAwsPlanResource['service'], resourceType: string, physicalName: string, configuration: DeploymentJsonObject, outputNames: readonly string[], lifecycle?: ApplicationAwsPlanResource['lifecycle']) => {
    const resolvedConfiguration = iamPermissionsBoundaryArn !== undefined && service === 'iam' && resourceType === 'role'
      ? { ...configuration, permissionsBoundary: iamPermissionsBoundaryArn }
      : configuration;
    resources.push({
      id,
      service,
      resourceType,
      physicalName,
      lifecycle: lifecycle ?? { ownership: 'application', deletion: 'delete', adoption: 'createOnly' },
      network: service === 'typekro' ? 'control-plane' : 'none',
      configuration: resolvedConfiguration,
      outputs: outputNames.map((name) => ({ name, sensitivity: 'public', persistence: 'state' })),
      provenance: { source: `archimancy.eksProduct/${spec.product}` },
    });
    return id;
  };
  const ref = (id: string, output: string) => `output://${id}/${output}`;
  const platformPostgresUsesSsm = postgres.secretStore === 'ssm-parameter-store';
  for (const credential of machineHistory.filter(row => row.producer === spec.product)) {
    const { clientId, remoteKey } = applicationEksProductMachineCredential(credential, spec.environment);
    if (workloadSecretStore === 'ssm-parameter-store') {
      add(`product.identity.${clientId}`, 'ssm', 'retained-generated-secret', remoteKey, {
        encryptionKeyArn: outputs.retained.encryptionKeyArn,
        tags: { [applicationEksProductMachineCredentialStatusTag]: credential.status },
        ...(credential.status === 'active' ? { passwordLength: 48, urlSafe: true, clientId, generatedKey: 'CLIENT_SECRET' } : {}),
      }, ['parameterArn', 'name'], { ownership: 'application', deletion: 'retain', adoption: 'createOnly', tier: 'retained' });
    } else {
      add(`product.identity.${clientId}`, 'secrets-manager', 'retained-generated-secret', remoteKey, {
        encryptionKeyArn: outputs.retained.encryptionKeyArn,
        tags: { [applicationEksProductMachineCredentialStatusTag]: credential.status },
        ...(credential.status === 'active' ? { passwordLength: 48, urlSafe: true, clientId, generatedKey: 'CLIENT_SECRET' } : {}),
      }, ['secretArn'], { ownership: 'application', deletion: 'retain', adoption: 'createOnly', tier: 'retained' });
    }
  }

  // The platform cluster is external: this plan reads it, never owns it.
  const cluster = add('platform.cluster', 'eks', 'cluster-reference', outputs.cluster.name, {
    clusterName: outputs.cluster.name,
    endpoint: outputs.cluster.endpoint,
    certificateAuthorityData: outputs.cluster.certificateAuthorityData,
  }, ['connection'], { ownership: 'external', deletion: 'none', adoption: 'externalOnly' });

  const oidcSsmRemoteKeys = new Set<string>();
  const oidcSecretsManagerCustomRemoteKeys = new Set<string>();
  let hasOidcSecretsManagerSecret = false;
  for (const entry of [...(identity?.oidcSecrets ?? []), ...(identity?.courierSecrets ?? [])]) {
    const entryStore = entry.store ?? 'secrets-manager';
    if (entry.remoteKey) {
      if (entryStore === 'ssm-parameter-store') {
        oidcSsmRemoteKeys.add(entry.remoteKey);
      } else {
        hasOidcSecretsManagerSecret = true;
        if (!entry.remoteKey.startsWith(secretPrefix)) {
          oidcSecretsManagerCustomRemoteKeys.add(entry.remoteKey);
        }
      }
    }
    for (const dataEntry of entry.dataEntries ?? []) {
      const dataStore = dataEntry.store ?? entryStore;
      if (dataStore === 'ssm-parameter-store') {
        oidcSsmRemoteKeys.add(dataEntry.remoteKey);
      } else {
        hasOidcSecretsManagerSecret = true;
        if (!dataEntry.remoteKey.startsWith(secretPrefix)) {
          oidcSecretsManagerCustomRemoteKeys.add(dataEntry.remoteKey);
        }
      }
    }
  }
  const hasProductWorkloadRoles = databases.some(({ workloads }) => workloads.length > 0);
  const hasProductIdentitySecrets = Boolean(identity) || machineHistory.some(row => row.producer === spec.product);
  const crossProductOutboundClients = outboundClients.filter(({ producer }) => producer !== spec.product);
  const usesOwnProductSsm = (workloadSecretStore === 'ssm-parameter-store' && (hasProductWorkloadRoles || hasProductIdentitySecrets))
    || secrets.some(({ store }) => store === 'ssm-parameter-store')
    || oidcSsmRemoteKeys.size > 0;
  const usesPlatformPostgresSsm = platformPostgresUsesSsm && (databases.length > 0 || Boolean(identity));
  const usesOwnProductSecretsManager = (workloadSecretStore === 'secrets-manager' && (hasProductWorkloadRoles || hasProductIdentitySecrets))
    || secrets.some(({ store }) => store === 'secrets-manager')
    || hasOidcSecretsManagerSecret
    || (!platformPostgresUsesSsm && (databases.length > 0 || Boolean(identity)))
    || Boolean(eventCredentials)
    || Boolean(workflowCredentials);
  const crossProductSsmArns = crossProductOutboundClients
    .filter(({ producerSecretStore, remoteKey }) =>
      producerSecretStore === 'ssm-parameter-store' && (!usesOwnProductSsm || !remoteKey.startsWith(secretPrefix)))
    .map(({ remoteKey }) =>
      `arn:aws:ssm:${outputs.platform.region}:${outputs.platform.accountId}:parameter${remoteKey.startsWith('/') ? remoteKey : `/${remoteKey}`}`);
  const crossProductSecretsManagerArns = crossProductOutboundClients
    .filter(({ producerSecretStore, remoteKey }) =>
      producerSecretStore === 'secrets-manager' && (!usesOwnProductSecretsManager || !remoteKey.startsWith(secretPrefix)))
    .map(({ remoteKey }) =>
      `arn:aws:secretsmanager:${outputs.platform.region}:${outputs.platform.accountId}:secret:${remoteKey}-??????`);
  const platformRivetUsesSsm = Boolean(rivetCredentials && rivet?.secretStore === 'ssm-parameter-store');
  const usesSsm = usesOwnProductSsm || usesPlatformPostgresSsm || platformRivetUsesSsm || crossProductSsmArns.length > 0;
  const usesProductSecretsManager = usesOwnProductSecretsManager || crossProductSecretsManagerArns.length > 0;
  const usesAnySecretsManager = usesProductSecretsManager || Boolean(rivetCredentials && !platformRivetUsesSsm);
  const platformPostgresSsmArns = usesPlatformPostgresSsm ? [
    ...(databases.length > 0 ? [
      `arn:aws:ssm:${outputs.platform.region}:${outputs.platform.accountId}:parameter${applicationAwsPlatformTenantRoleSecret(spec.product, spec.environment, 'runtime')}`,
      ...(withRoles.length > 0 ? [`arn:aws:ssm:${outputs.platform.region}:${outputs.platform.accountId}:parameter${applicationAwsPlatformTenantRoleSecret(spec.product, spec.environment, 'provisioner')}`] : []),
    ] : []),
    ...(identity ? Object.values(identity.databases).map(({ remoteKey }) => `arn:aws:ssm:${outputs.platform.region}:${outputs.platform.accountId}:parameter${remoteKey}`) : []),
  ] : [];
  const ssmParameterResources = [...new Set([
    ...(usesOwnProductSsm ? [`arn:aws:ssm:${outputs.platform.region}:${outputs.platform.accountId}:parameter${secretPrefix}*`] : []),
    ...platformPostgresSsmArns,
    ...(platformRivetUsesSsm && rivetCredentials
      ? [`arn:aws:ssm:${outputs.platform.region}:${outputs.platform.accountId}:parameter${rivetCredentials.credentialsPath}`]
      : []),
    ...[...oidcSsmRemoteKeys].map((remoteKey) =>
      `arn:aws:ssm:${outputs.platform.region}:${outputs.platform.accountId}:parameter${remoteKey.startsWith('/') ? remoteKey : `/${remoteKey}`}`),
    ...crossProductSsmArns,
  ])];
  const secretsManagerResources = [...new Set([
    ...(usesOwnProductSecretsManager ? [`arn:aws:secretsmanager:${outputs.platform.region}:${outputs.platform.accountId}:secret:${secretPrefix}*`] : []),
    ...[...oidcSecretsManagerCustomRemoteKeys].map((remoteKey) =>
      `arn:aws:secretsmanager:${outputs.platform.region}:${outputs.platform.accountId}:secret:${remoteKey}-??????`),
    ...crossProductSecretsManagerArns,
  ])];
  // The SecretStore's reader: assumed only by the platform's External Secrets
  // controller in this cluster. Its namespace owns the product prefix and gets
  // one exact additional credential ARN per jointly declared machine client.
  const reader = add('product.secrets-reader', 'iam', 'role', role, {
    assumePrincipalArns: [outputs.secrets.controllerRoleArn],
    assumeActions: ['sts:AssumeRole', 'sts:TagSession'],
    assumeConditions: applicationAwsPlatformSecretsReaderTrust(outputs.cluster.arn),
    statements: [...(usesProductSecretsManager ? [{
      effect: 'Allow',
      actions: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'],
      resources: secretsManagerResources,
    }] : []), ...(usesSsm ? [{
      effect: 'Allow',
      actions: ['ssm:GetParameter', 'ssm:GetParameters'],
      resources: ssmParameterResources,
    }, {
      effect: 'Allow',
      actions: ['kms:Decrypt'],
      resources: [outputs.retained.encryptionKeyArn],
      conditions: { StringEquals: { 'kms:ViaService': `ssm.${outputs.platform.region}.amazonaws.com` } },
    }] : []), ...registrations.filter(({ consumer }) => consumer !== spec.product).map(({ clientId }) =>
      workloadSecretStore === 'ssm-parameter-store'
        ? {
            effect: 'Allow',
            actions: ['ssm:GetParameter', 'ssm:GetParameters'],
            resources: [ref(`product.identity.${clientId}`, 'parameterArn')],
          }
        : {
            effect: 'Allow',
            actions: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'],
            resources: [ref(`product.identity.${clientId}`, 'secretArn')],
          }), ...(rivetCredentials && !platformRivetUsesSsm ? [{
      effect: 'Allow',
      actions: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'],
      resources: [`arn:aws:secretsmanager:${outputs.platform.region}:${outputs.platform.accountId}:secret:${rivetCredentials.credentialsPath}-??????`],
    }] : []), ...(usesAnySecretsManager ? [{
      // The platform keeps database and shared-service credentials under its retained key.
      effect: 'Allow',
      actions: ['kms:Decrypt'],
      resources: [outputs.retained.encryptionKeyArn],
      conditions: { StringEquals: { 'kms:ViaService': `secretsmanager.${outputs.platform.region}.amazonaws.com` } },
    }] : [])],
  }, ['roleArn', 'roleName']);

  const objectAccounts = new Map<string, ApplicationEksProductObjectAccess>();
  // Pod Identity is joined to the exact workload account. The retained bucket is shared by the product's environments.
  const objects = spec.objects ? (() => {
    const bucket = outputs.retained.buckets.find(({ id }) => id === spec.objects?.bucket);
    if (bucket?.purpose !== 'objects') throw new Error(`Platform ${outputs.platform.name} publishes no objects bucket ${spec.objects?.bucket}.`);
    const prefix = `${spec.environment}/`;
    const serviceAccount = `${spec.product}-objects`;
    for (const workload of spec.objects?.workloads ?? []) {
      if (!isApplicationEksProductObjectAccess(workload)) {
        throw new Error('PRODUCT_OBJECT_OPERATIONS_REQUIRED: object storage needs a concrete account and exact operations.');
      }
      const { serviceAccount: account } = workload;
      if (account === 'default' || (spec.email && account === 'transactional-email')) {
        throw new Error('PRODUCT_OBJECT_SERVICE_ACCOUNT_REQUIRED: object storage needs a dedicated workload account.');
      }
      if (jobRuntime && account === jobRuntime.serviceAccount) {
        throw new Error(
          `PRODUCT_OBJECT_SERVICE_ACCOUNT_CONFLICT: object storage cannot bind submitter jobRuntime.serviceAccount ${account}; bind jobRuntime.jobServiceAccount instead.`,
        );
      }
      const normalized = { ...workload, operations: [...workload.operations].sort() };
      if (jobRuntime && account === jobRuntime.jobServiceAccount && normalized.provisionServiceAccount) {
        throw new Error(
          `PRODUCT_OBJECT_SERVICE_ACCOUNT_CONFLICT: ${account} is already provisioned by product.job-runtime; set provisionServiceAccount: false.`,
        );
      }
      const previous = objectAccounts.get(account);
      if (previous && (previous.provisionServiceAccount !== normalized.provisionServiceAccount
        || previous.operations.join(',') !== normalized.operations.join(','))) {
        throw new Error(`PRODUCT_OBJECT_SERVICE_ACCOUNT_CONFLICT: ${account} is shared by workloads with different object access.`);
      }
      objectAccounts.set(account, normalized);
    }
    const rolePrefix = `${outputs.platform.name}-objects-${spec.product}-${spec.environment}`;
    for (const [account, { operations }] of [...objectAccounts].sort(([left], [right]) => left.localeCompare(right))) {
      const roleName = `${rolePrefix.slice(0, 47)}-${sha256Hex(`${namespace}/${account}`).slice(0, 16)}`;
      const reads = operations.includes('get') || operations.includes('head') || operations.includes('put');
      const writes = operations.includes('put');
      const deletes = operations.includes('delete');
      const objectRole = add(`product.objects-role.${account}`, 'iam', 'role', roleName, {
        assumeService: 'pods.eks.amazonaws.com',
        assumeActions: ['sts:AssumeRole', 'sts:TagSession'],
        statements: [
          { effect: 'Allow', actions: [
            ...(reads ? ['s3:GetObject'] : []),
            ...(writes ? ['s3:PutObject'] : []),
            ...(deletes ? ['s3:DeleteObject', 's3:DeleteObjectVersion'] : []),
          ], resources: [`${bucket.arn}/${prefix}*`] },
          ...(reads ? [
            { effect: 'Allow', actions: ['s3:ListBucket'], resources: [bucket.arn], conditions: { StringLike: { 's3:prefix': [`${prefix}*`] } } },
            // The runtime verifies bytes for head and for idempotent puts after a conflict.
            { effect: 'Allow', actions: writes ? ['kms:Decrypt', 'kms:GenerateDataKey'] : ['kms:Decrypt'], resources: [outputs.retained.encryptionKeyArn],
              conditions: { StringEquals: { 'kms:ViaService': `s3.${outputs.platform.region}.amazonaws.com` } } },
          ] : []),
        ],
      }, ['roleArn', 'roleName']);
      add(`product.objects-pod-identity.${account}`, 'eks', 'pod-identity-association', `${namespace}-${account}`, {
        clusterName: outputs.cluster.name, namespace, serviceAccount: account,
        roleResourceId: objectRole,
        afterResourceIds: jobRuntime && account === jobRuntime.jobServiceAccount
          ? ['product.tenant', 'product.job-runtime']
          : ['product.tenant'],
      }, ['associationArn']);
    }
    const lifecycleRules = (spec.objects?.lifecycleRules ?? []).map((rule) => {
      if (!isApplicationAwsS3BucketLifecycleRule(rule)) {
        throw new Error(`PRODUCT_OBJECT_LIFECYCLE_RULE_INVALID: object storage lifecycle rule ${JSON.stringify(rule)} is invalid.`);
      }
      if (!rule.prefix || !rule.prefix.startsWith(prefix)) {
        throw new Error(`PRODUCT_OBJECT_LIFECYCLE_PREFIX_OUT_OF_SCOPE: object storage lifecycle rule ${rule.id} prefix ${JSON.stringify(rule.prefix)} must start with ${prefix}.`);
      }
      return {
        id: rule.id,
        prefix: rule.prefix,
        expireAfterDays: rule.expireAfterDays,
        ...(rule.abortIncompleteMultipartUploadDays === undefined
          ? {}
          : { abortIncompleteMultipartUploadDays: rule.abortIncompleteMultipartUploadDays }),
      };
    });
    if (new Set(lifecycleRules.map((rule) => rule.id)).size !== lifecycleRules.length) {
      throw new Error('PRODUCT_OBJECT_LIFECYCLE_RULE_DUPLICATE: object storage declares duplicate lifecycle rule ids.');
    }
    return {
      bucket: bucket.name,
      region: outputs.platform.region,
      prefix,
      serviceAccount,
      ...(lifecycleRules.length > 0 ? { lifecycleRules } : {}),
    };
  })() : undefined;
  const lakehouseAccounts = new Map<string, ApplicationEksProductLakehouseAccess>();
  const lakehouse = spec.lakehouse ? (() => {
    const tableBucket = outputs.retained.tableBuckets?.find(({ id }) => id === spec.lakehouse?.tableBucket);
    if (!tableBucket) {
      throw new Error(`Platform ${outputs.platform.name} publishes no S3 Tables bucket ${spec.lakehouse?.tableBucket}.`);
    }
    const lakehouseNamespace = spec.lakehouse.namespace ?? `${spec.product}_${spec.environment}`.replaceAll('-', '_');
    if (!/^[a-z0-9][a-z0-9_.-]{0,127}$/u.test(lakehouseNamespace)) {
      throw new Error(`PRODUCT_LAKEHOUSE_NAMESPACE_INVALID: invalid lakehouse namespace ${JSON.stringify(lakehouseNamespace)}.`);
    }
    const serviceAccount = `${spec.product}-lakehouse`;
    for (const workload of spec.lakehouse.workloads ?? []) {
      if (!isApplicationEksProductLakehouseAccess(workload)) {
        throw new Error('PRODUCT_LAKEHOUSE_OPERATIONS_REQUIRED: Iceberg lakehouse needs a concrete account and exact operations.');
      }
      const { serviceAccount: account } = workload;
      if (account === 'default' || (spec.email && account === 'transactional-email')) {
        throw new Error('PRODUCT_LAKEHOUSE_SERVICE_ACCOUNT_REQUIRED: Iceberg lakehouse needs a dedicated workload account.');
      }
      const normalized = { ...workload, operations: [...workload.operations].sort() };
      const previous = lakehouseAccounts.get(account);
      if (previous && (previous.provisionServiceAccount !== normalized.provisionServiceAccount
        || previous.operations.join(',') !== normalized.operations.join(','))) {
        throw new Error(`PRODUCT_LAKEHOUSE_SERVICE_ACCOUNT_CONFLICT: ${account} is shared by workloads with different lakehouse access.`);
      }
      lakehouseAccounts.set(account, normalized);
    }
    const rolePrefix = `${outputs.platform.name}-lakehouse-${spec.product}-${spec.environment}`;
    for (const [account, { operations }] of [...lakehouseAccounts].sort(([left], [right]) => left.localeCompare(right))) {
      const roleName = `${rolePrefix.slice(0, 47)}-${sha256Hex(`${namespace}/${account}`).slice(0, 16)}`;
      const reads = operations.includes('read') || operations.includes('write') || operations.includes('admin');
      const writes = operations.includes('write') || operations.includes('admin');
      const admins = operations.includes('admin');
      const tableBucketResources = [tableBucket.arn, `${tableBucket.arn}/table/*`];
      const lakehouseRole = add(`product.lakehouse-role.${account}`, 'iam', 'role', roleName, {
        assumeService: 'pods.eks.amazonaws.com',
        assumeActions: ['sts:AssumeRole', 'sts:TagSession'],
        statements: [
          {
            effect: 'Allow',
            actions: [
              ...(reads ? [
                's3tables:GetTableBucket',
                's3tables:GetNamespace',
                's3tables:ListNamespaces',
                's3tables:GetTable',
                's3tables:ListTables',
                's3tables:GetTableMetadataLocation',
                's3tables:GetTableData',
              ] : []),
              ...(writes ? [
                's3tables:CreateNamespace',
                's3tables:CreateTable',
                's3tables:UpdateTableMetadataLocation',
                's3tables:PutTableData',
              ] : []),
              ...(admins ? [
                's3tables:DeleteTable',
                's3tables:PutTableMaintenanceConfiguration',
                's3tables:GetTableMaintenanceConfiguration',
              ] : []),
            ],
            resources: tableBucketResources,
          },
          ...(reads ? [
            {
              effect: 'Allow',
              actions: writes ? ['kms:Decrypt', 'kms:GenerateDataKey'] : ['kms:Decrypt'],
              resources: [outputs.retained.encryptionKeyArn],
              conditions: {
                StringEquals: {
                  'kms:ViaService': [
                    `s3tables.${outputs.platform.region}.amazonaws.com`,
                    `s3.${outputs.platform.region}.amazonaws.com`,
                  ],
                },
              },
            },
          ] : []),
        ],
      }, ['roleArn', 'roleName']);
      add(`product.lakehouse-pod-identity.${account}`, 'eks', 'pod-identity-association', `${namespace}-${account}`, {
        clusterName: outputs.cluster.name,
        namespace,
        serviceAccount: account,
        roleResourceId: lakehouseRole,
        afterResourceIds: ['product.tenant'],
      }, ['associationArn']);
    }
    return {
      tableBucketArn: tableBucket.arn,
      region: outputs.platform.region,
      endpoint: `https://s3tables.${outputs.platform.region}.amazonaws.com/iceberg`,
      namespace: lakehouseNamespace,
      serviceAccount,
    };
  })() : undefined;
  const email = spec.email ? (() => {
    const sending = addApplicationAwsProductEmail(add, { ...outputs.platform, product: spec.product, environment: spec.environment,
      protectedDomain: parent, platformZones: outputs.zones.map(zone => zone.hostedZoneId), email: spec.email });
    const serviceAccount = 'transactional-email';
    const roleName = `${outputs.platform.name}-mail-${spec.product}-${spec.environment}`;
    if (roleName.length > 64) throw new Error('PRODUCT_EMAIL_NAME_INVALID: the email sender role name is too long.');
    const senderRole = add('product.email.sender-role', 'iam', 'role', roleName, {
      assumeService: 'pods.eks.amazonaws.com', assumeActions: ['sts:AssumeRole', 'sts:TagSession'],
      statements: [{
        effect: 'Allow', actions: ['ses:SendEmail'], resources: [ref(sending.identity, 'identityArn')],
        conditions: { StringEquals: { 'ses:FromAddress': sending.sender } },
      }, {
        effect: 'Allow', actions: ['sqs:ReceiveMessage', 'sqs:DeleteMessage'], resources: [sending.queueArn],
      }],
    }, ['roleArn', 'roleName']);
    add('product.email.pod-identity', 'eks', 'pod-identity-association', `${namespace}-transactional-email`, {
      clusterName: outputs.cluster.name, namespace, serviceAccount, roleResourceId: senderRole, afterResourceIds: ['product.tenant'],
    }, ['associationArn']);
    return { sender: sending.sender, configurationSet: sending.configurationSet, region: sending.region,
      feedbackQueueUrl: sending.queueUrl, serviceAccount };
  })() : undefined;

  const attachmentBucket = outputs.retained.buckets.find(({ id }) => id === spec.objects?.bucket);
  const inbox = spec.inbox ? compileApplicationEksProductSesInbox(outputs, spec.inbox, spec.product, spec.environment, add, {
    ...(objects && attachmentBucket ? { attachments: { bucketArn: attachmentBucket.arn, prefix: objects.prefix } } : {}),
    ...(email ? { sender: { email: email.sender, identityOutput: ref('product.email.identity', 'identityArn') } } : {}),
  }) : undefined;
  if (spec.cdn && spec.publicIngress) {
    throw new Error('PRODUCT_PUBLIC_ORIGIN_CONFLICT: cannot declare both cdn and publicIngress; configure one public origin per product environment.');
  }
  const cdn = spec.cdn ? (() => {
    const planned = addApplicationAwsProductCdn(add, {
      ...outputs.platform,
      product: spec.product,
      environment: spec.environment,
      namePrefix: `${outputs.platform.name}-${spec.product}-${spec.environment}`,
      protectedDomain: parent,
      platformZones: outputs.zones.map(zone => zone.hostedZoneId),
      cdn: spec.cdn,
    });
    assertLabel(planned.serviceAccount, 'cdn service account');
    const roleName = `${outputs.platform.name}-cdn-${spec.product}-${spec.environment}`;
    if (roleName.length > 64) throw new Error('PRODUCT_CDN_NAME_INVALID: the CDN invalidator role name is too long.');
    const invalidatorRole = add('product.cdn.invalidator-role', 'iam', 'role', roleName, {
      assumeService: 'pods.eks.amazonaws.com',
      assumeActions: ['sts:AssumeRole', 'sts:TagSession'],
      statements: [{
        effect: 'Allow',
        actions: ['cloudfront:CreateInvalidation'],
        resources: [planned.distributionArnRef],
      }],
    }, ['roleArn', 'roleName']);
    add('product.cdn.pod-identity', 'eks', 'pod-identity-association', `${namespace}-${planned.serviceAccount}`, {
      clusterName: outputs.cluster.name,
      namespace,
      serviceAccount: planned.serviceAccount,
      roleResourceId: invalidatorRole,
      afterResourceIds: ['product.tenant'],
    }, ['associationArn']);
    return {
      kind: 'aws-cloudfront' as const,
      domain: planned.domain,
      publicOrigin: planned.publicOrigin,
      distributionResourceId: planned.distributionResourceId,
      viewerAccessMode: planned.viewerAccessMode,
      serviceAccount: planned.serviceAccount,
      ...(planned.originVerifyHeaderName ? { originVerifyHeaderName: planned.originVerifyHeaderName } : {}),
    };
  })() : undefined;
  const composition = (
    id: string,
    compositionId: string,
    after: readonly string[],
    compositionSpec: DeploymentJsonObject,
    outputNames: readonly string[] = ['ready'],
  ) =>
    add(id, 'typekro', 'composition', `${namespace}-${id.replace(/^product\./u, '')}`, {
      composition: compositionId,
      connection: ref(cluster, 'connection'),
      afterResourceIds: [...after],
      spec: compositionSpec,
    }, outputNames);

  const allowPlatform = [
    ...(databases.length > 0 || identity ? [{ namespace: postgres.namespace, port: postgres.port }] : []),
    ...(usesJetStream ? [{ namespace: outputs.services.eventLog.namespace, port: outputs.services.eventLog.port }] : []),
    ...(usesHatchet
      ? [
          { namespace: outputs.services.workflowEngine.namespace, port: outputs.services.workflowEngine.port },
          { namespace: outputs.services.workflowEngine.api.namespace, port: outputs.services.workflowEngine.api.port },
        ]
      : []),
    ...(usesRivet && rivet ? [{ namespace: rivet.namespace, port: rivet.port }] : []),
  ];
  const publicGatewayOutput = outputs.gateways.find(({ name }) => name === 'public');
  const publicIngress = validateProductPublicIngress(spec.publicIngress, {
    product: spec.product,
    environment: spec.environment,
    tenantHostname: hostname,
    // Guarded above by `if (gateway.name !== 'internal') throw ...`; only split-horizon environments compile here.
    isPublicEnvironment: false,
    region: outputs.platform.region,
    protectedDomain: parent,
    publicSubnetCidrs: outputs.cluster.publicSubnetCidrs,
    privateSubnetCidrs: outputs.cluster.privateSubnetCidrs,
    controlPlaneCidrs: outputs.cluster.controlPlaneCidrs,
    hasIdentity: Boolean(identity),
    ...(publicGatewayOutput ? { publicGateway: publicGatewayOutput } : {}),
  });
  // Check strictly for explicit `false` so older platform outputs that predate
  // `cluster.albIngressEnabled` remain backward compatible.
  if (publicIngress && publicIngress.mode === 'alb' && outputs.cluster.albIngressEnabled === false) {
    throw new Error(
      'PRODUCT_PUBLIC_INGRESS_INVALID: platform outputs report cluster.albIngressEnabled=false; enable envoyGateway.loadBalancerController.albIngress on the platform to reconcile ALB Ingress resources.',
    );
  }
  const identityIssuerMode = publicIngress?.identityIssuer ?? 'public';
  if (publicIngress && identityIssuerMode === 'public' && registrations.length > 0) {
    throw new Error(
      `PRODUCT_PUBLIC_INGRESS_MACHINE_GRANT_CONFLICT: product ${spec.product} cannot combine publicIngress with active cross-product machineIdentity.grants because publicIngress aligns Hydra's issuer to https://${publicIngress.hosts[0]} while peer machine clients expect https://${hostname}. Set publicIngress.identityIssuer to 'internal' to keep Hydra's issuer and publicUrl on https://${hostname} while serving browser flows on https://${publicIngress.hosts[0]}.`,
    );
  }
  const publicOrigin = resolveProductPublicOrigin(cdn, publicIngress);
  const effectiveHydraOrigin = publicIngress && identityIssuerMode === 'public' && publicOrigin ? publicOrigin.origin : undefined;
  const tenant = composition('product.tenant', applicationEksProductCompositions.tenant, [], {
    namespace,
    labels: {
      // The shared Gateway's route admission policy reads these labels.
      [applicationAwsPlatformConventions.productNamespaceLabel]: spec.product,
      [applicationAwsPlatformConventions.environmentNamespaceLabel]: spec.environment,
      [applicationAwsPlatformConventions.gatewayNamespaceLabel]: gateway.name,
      ...(cdn ? { [applicationAwsPlatformConventions.cdnHostnameNamespaceLabel]: cdn.domain } : {}),
    },
    quota: { cpu: spec.quota?.cpu ?? '4', memory: spec.quota?.memory ?? '8Gi', pods: spec.quota?.pods ?? 40 },
    gatewayNamespace: gateway.namespace,
    allowPlatform,
    ...(maester?.cidrs ? { hydraMaesterApiCidrs: [...maester.cidrs] } : {}),
    // Control-plane interfaces, plus the Service range: the VPC CNI evaluates policy before the Service address is translated.
    ...((outputs.cluster.controlPlaneCidrs?.length || outputs.cluster.serviceCidr)
      ? { kubernetesApiCidrs: [...(outputs.cluster.controlPlaneCidrs ?? []), ...(outputs.cluster.serviceCidr ? [outputs.cluster.serviceCidr] : [])] }
      : {}),
    ...(outboundClients.length > 0 && gateway.clusterService ? { machineGatewayPort: gateway.clusterService.targetPort } : {}),
    ...(publicIngress
      ? {
          publicIngress: publicIngress.mode === 'gateway'
            ? {
                mode: 'gateway' as const,
                gatewayName: 'public',
                port: publicIngress.targetPort,
                podSelectorLabels: publicIngress.podSelectorLabels,
                ...(identity ? { identity: true } : {}),
                ...(publicIngress.routes?.length
                  ? {
                      extraBackends: publicIngress.routes.map((route) => ({
                        name: route.name,
                        port: route.targetPort,
                        podSelectorLabels: route.podSelectorLabels,
                      })),
                    }
                  : {}),
              }
            : {
                cidrs: [...publicIngress.vpcCidrs],
                port: publicIngress.targetPort,
                podSelectorLabels: publicIngress.podSelectorLabels,
                ...(identity ? { identity: true } : {}),
                ...(publicIngress.routes?.length
                  ? {
                      extraBackends: publicIngress.routes.map((route) => ({
                        name: route.name,
                        port: route.targetPort,
                        podSelectorLabels: route.podSelectorLabels,
                      })),
                    }
                  : {}),
              },
        }
      : {}),
    internetEgress: spec.internetEgress === true,
    serviceAccounts: [
      ...new Set([
        ...[...objectAccounts].filter(([, { provisionServiceAccount }]) => provisionServiceAccount).map(([account]) => account),
        ...[...lakehouseAccounts].filter(([, { provisionServiceAccount }]) => provisionServiceAccount).map(([account]) => account),
        ...(email ? [email.serviceAccount] : []),
        ...(inbox?.serviceAccount === 'mail-inbox' ? [inbox.serviceAccount] : []),
        ...(cdn ? [cdn.serviceAccount] : []),
      ]),
    ].sort(),
    // Pod Identity credentials come from the node's agent on the link-local address.
    podIdentity: objects !== undefined || email !== undefined || inbox !== undefined || lakehouse !== undefined || cdn !== undefined,
  });
  // Each workload role's password: generated once in Secrets Manager or
  // Standard-tier SSM Parameter Store SecureString ($0.00/mo), read only through the product's store.
  const credentials = databases.flatMap(({ id, workloads }) => workloads.map(({ role, remoteKey }) =>
    workloadSecretStore === 'ssm-parameter-store'
      ? add(`product.database.${id}.${role}`, 'ssm', 'database-credentials', remoteKey, {
          username: role,
          passwordLength: 48,
          urlSafe: true,
          encryptionKeyArn: outputs.retained.encryptionKeyArn,
        }, ['parameterArn'])
      : add(`product.database.${id}.${role}`, 'secrets-manager', 'database-credentials', remoteKey, {
          username: role,
          passwordLength: 48,
          urlSafe: true,
        }, ['secretArn'])));
  const generatedSecrets = secrets.flatMap(({ id, remoteKey, generation, store }) => generation ? [
    store === 'ssm-parameter-store'
      ? add(`product.secret.${id}`, 'ssm', 'retained-generated-secret', remoteKey, {
          passwordLength: generation.characters, generatedKey: generation.key, urlSafe: true,
          encryptionKeyArn: outputs.retained.encryptionKeyArn,
        }, ['parameterArn'], { ownership: 'application', deletion: 'retain', adoption: 'createOnly', tier: 'retained' })
      : add(`product.secret.${id}`, 'secrets-manager', 'retained-generated-secret', remoteKey, {
          passwordLength: generation.characters, generatedKey: generation.key, urlSafe: true,
          encryptionKeyArn: outputs.retained.encryptionKeyArn,
        }, ['secretArn'], { ownership: 'application', deletion: 'retain', adoption: 'createOnly', tier: 'retained' }),
  ] : []);
  const identityKeys = identity?.keys.map(({ id, remoteKey, length, field }) =>
    workloadSecretStore === 'ssm-parameter-store'
      ? add(`product.identity.${id}`, 'ssm', 'retained-generated-secret', remoteKey, {
          passwordLength: length, urlSafe: true, encryptionKeyArn: outputs.retained.encryptionKeyArn,
          ...(field === 'value' ? {} : { generatedKey: field }),
        }, ['parameterArn'], { ownership: 'application', deletion: 'retain', adoption: 'createOnly', tier: 'retained' })
      : add(`product.identity.${id}`, 'secrets-manager', 'retained-generated-secret', remoteKey, {
          passwordLength: length, urlSafe: true, encryptionKeyArn: outputs.retained.encryptionKeyArn,
          ...(field === 'value' ? {} : { generatedKey: field }),
        }, ['secretArn'], { ownership: 'application', deletion: 'retain', adoption: 'createOnly', tier: 'retained' })) ?? [];
  const projected = composition('product.secrets', applicationEksProductCompositions.secrets, [tenant, reader, ...credentials, ...generatedSecrets, ...identityKeys], {
    namespace,
    storeName: spec.product,
    ...(usesSsm ? { ssmStoreName: `${spec.product}-ssm` } : {}),
    region: outputs.platform.region,
    roleArn: ref(reader, 'roleArn'),
    secrets: [
      // Each connection Secret is built from a role's credential (`username`, `password`) and its database: the
      // runtime role's for each database, and each workload role's own. The setup Jobs read the `password` keys.
      ...databases.flatMap(({ host: server, port, workloadHost, workloadPort, database, connectionSecret, remoteKey, workloads }) => [
        {
          name: connectionSecret.name,
          remoteKey,
          keys: ['username', 'password'],
          ...(platformPostgresUsesSsm ? { store: 'ssm-parameter-store' as const } : {}),
          connection: { host: server, port, database },
        },
        ...workloads.map((workload) => ({
          name: workload.connectionSecret.name,
          remoteKey: workload.remoteKey,
          keys: ['username', 'password'],
          ...(workloadSecretStore === 'ssm-parameter-store' ? { store: 'ssm-parameter-store' as const } : {}),
          connection: {
            host: workload.connectionHost ?? workloadHost,
            ...(workload.connectionFallbackHost !== undefined ? { fallbackHost: workload.connectionFallbackHost } : {}),
            port: workload.connectionPort ?? workloadPort,
            database,
          },
        })),
      ]),
      ...(withRoles.length > 0 ? [{
        name: provisionerSecret,
        remoteKey: applicationAwsPlatformTenantRoleSecret(spec.product, spec.environment, 'provisioner'),
        keys: ['username', 'password'],
        ...(platformPostgresUsesSsm ? { store: 'ssm-parameter-store' as const } : {}),
      }] : []),
      ...secrets.map(({ name, remoteKey, keys, store }) => ({
        name,
        remoteKey,
        keys,
        ...(store === 'ssm-parameter-store' ? { store: 'ssm-parameter-store' as const } : {}),
      })),
      ...(eventCredentials ? [{ name: eventSecretName, remoteKey: eventCredentials.credentialsPath, keys: ['creds'] }] : []),
      ...(workflowCredentials ? [{ name: workflowSecretName, remoteKey: workflowCredentials.credentialsPath, keys: ['token'] }] : []),
      ...(rivetCredentials ? [{
        name: rivetSecretName,
        remoteKey: rivetCredentials.credentialsPath,
        keys: ['token'],
        ...(platformRivetUsesSsm ? { store: 'ssm-parameter-store' as const } : {}),
      }] : []),
      ...(identity ? [
        ...Object.values(identity.databases).map(({ name, remoteKey }) => ({
          name,
          remoteKey,
          keys: ['uri'],
          ...(platformPostgresUsesSsm ? { store: 'ssm-parameter-store' as const } : {}),
        })),
        ...identity.keys.map(({ name, remoteKey, field }) => ({
          name,
          remoteKey,
          keys: [field],
          ...(workloadSecretStore === 'ssm-parameter-store' ? { store: 'ssm-parameter-store' as const } : {}),
        })),
        ...identity.oidcSecrets,
        ...identity.courierSecrets,
      ] : []),
      ...registrations.map(({ clientId }) => ({
        id: `machineClientProjection${clientId.slice('machine-'.length)}`,
        name: clientId,
        remoteKey: ref(`product.identity.${clientId}`, workloadSecretStore === 'ssm-parameter-store' ? 'name' : 'secretArn'),
        keys: ['CLIENT_ID', 'CLIENT_SECRET'],
        ...(workloadSecretStore === 'ssm-parameter-store' ? { store: 'ssm-parameter-store' as const } : {}),
      })),
      ...crossProductOutboundClients
        .map(({ clientId, remoteKey, producerSecretStore }) => ({
          id: `machineClientProjection${clientId.slice('machine-'.length)}`,
          name: clientId,
          remoteKey,
          keys: ['CLIENT_ID', 'CLIENT_SECRET'],
          ...(producerSecretStore === 'ssm-parameter-store' ? { store: 'ssm-parameter-store' as const } : {}),
        })),
    ],
  });
  const taint = outputs.capacity.stableTaint;
  const resilience = validateProductResilience(spec.resilience, taint, context);
  const stablePlacement = {
    tolerations: [{ key: taint.key, operator: 'Equal' as const, value: taint.value, effect: 'NoSchedule' as const }],
    nodeSelector: { 'kubernetes.io/os': 'linux', [taint.key]: taint.value },
  };
  let installedIdentity: string | undefined;
  if (identity) {
    const installed = composition('product.identity', applicationEksProductCompositions.identity, [projected], {
      ...identity.installation,
      ...(effectiveHydraOrigin ? { issuer: effectiveHydraOrigin } : {}),
      ...(publicOrigin ? {
        browserOrigin: publicOrigin.origin,
        ...(publicOrigin.hostnames.length > 1
          ? { additionalBrowserOrigins: publicOrigin.hostnames.slice(1).map((host) => `https://${host}`) }
          : {}),
      } : {}),
      stablePlacement,
      ...(resilience?.preferStable?.identity ? { preferStable: true } : {}),
      ...(maester ? { hydraMaesterApiHost: maester.host } : {}),
    });
    installedIdentity = installed;
    const registered = registrations.length > 0 && composition('product.identity-clients', applicationEksProductCompositions.identityClients, [installed], {
      namespace, audience: identity.bindings.hydra.publicUrl,
      clients: registrations.map(({ clientId, scopes }) => ({
        clientId,
        scopes,
        secretStore: workloadSecretStore,
        secretKey: ref(`product.identity.${clientId}`, workloadSecretStore === 'ssm-parameter-store' ? 'name' : 'secretArn'),
      })),
    });
    composition('product.identity-routes', applicationEksProductCompositions.identityRoutes, registered ? [installed, registered] : [installed], {
      namespace, hostname, gatewayNamespace: gateway.namespace, kratosPrefix: identity.kratosPrefix,
      oidcCallbackBasePath: identity.oidcCallbackBasePath,
      ...(identity.installation.oidcProviders?.length ? { oidcProviders: identity.installation.oidcProviders } : {}),
      ...(cdn ? { extraHostnames: [cdn.domain] } : {}),
    });
  }
  // Setup Jobs wait for the deployment backend to finish the workloads' rollout, then run once per spec and revision.
  if (spec.setupJobs?.length) {
    const machineClientSecret = (name: string) => {
      const matches = machineLinks.filter(link => link.client === name && (link.consumer === spec.product || link.producer === spec.product));
      const [only] = matches;
      if (matches.length !== 1 || !only) {
        throw new Error(`PRODUCT_SETUP_JOB_MACHINE_CLIENT_UNRESOLVED: machine client ${name} matches ${matches.length} of ${spec.product}'s links; declare exactly one.`);
      }
      return { name: only.clientId, keys: ['CLIENT_ID', 'CLIENT_SECRET'] };
    };
    const jobs = spec.setupJobs.map((job) => {
      const variables = new Set<string>();
      const claim = (variable: string) => {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(variable) || variables.has(variable)) {
          throw new Error(`PRODUCT_SETUP_JOB_ENV_INVALID: setup job ${job.id} declares environment variable ${variable} twice or with an invalid name.`);
        }
        variables.add(variable);
      };
      if (!Array.isArray(job.command) || job.command.length === 0 || !job.command.every(part => typeof part === 'string' && part.length > 0)) {
        throw new Error(`PRODUCT_SETUP_JOB_COMMAND_REQUIRED: setup job ${job.id} needs a command.`);
      }
      const reference = typeof job.image === 'string' ? job.image : undefined;
      const artifact = typeof job.image === 'object' ? job.image.artifact : undefined;
      if (!(reference ?? artifact) || /\s/u.test(reference ?? artifact ?? '')) {
        throw new Error(`PRODUCT_SETUP_JOB_IMAGE_REQUIRED: setup job ${job.id} needs an image reference or a compiled artifact.`);
      }
      const timeoutSeconds = job.timeoutSeconds ?? 900;
      const backoffLimit = job.backoffLimit ?? 3;
      if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 60 || timeoutSeconds > 3600 || !Number.isInteger(backoffLimit) || backoffLimit < 0 || backoffLimit > 10) {
        throw new Error(`PRODUCT_SETUP_JOB_LIMITS_INVALID: setup job ${job.id} needs a timeout of 60 to 3600 seconds and a backoff limit of 0 to 10.`);
      }
      const env = Object.entries(job.env ?? {}).sort(([left], [right]) => left.localeCompare(right)).map(([name, value]) => {
        claim(name);
        return { name, value };
      });
      const secretEnv = (job.secretEnv ?? []).map(({ env: name, from, key }) => {
        claim(name);
        const source = 'machineClient' in from ? machineClientSecret(from.machineClient)
          : secrets.find(({ id }) => id === from.secret);
        if (!source) throw new Error(`PRODUCT_SETUP_JOB_SECRET_UNDECLARED: setup job ${job.id} reads secret ${JSON.stringify(from)}, which ${spec.product} does not declare.`);
        if (!source.keys.includes(key)) {
          throw new Error(`PRODUCT_SETUP_JOB_SECRET_KEY_UNDECLARED: setup job ${job.id} reads key ${key}, which ${JSON.stringify(from)} does not hold (${source.keys.join(', ')}).`);
        }
        return { name, secret: source.name, key };
      });
      return {
        id: job.id,
        image: reference !== undefined ? { reference } : { artifact: artifact ?? '' },
        command: [...job.command],
        args: [...(job.args ?? [])],
        env,
        secretEnv,
        revision: job.revision ?? '',
        timeoutSeconds,
        backoffLimit,
        cpu: job.resources?.cpu ?? '250m',
        memory: job.resources?.memory ?? '512Mi',
      };
    });
    composition('product.setup-jobs', applicationEksProductCompositions.setupJobs, [projected], { namespace, jobs });
  }
  if (resilience?.podDisruptionBudgets?.length) {
    composition('product.resilience', applicationEksProductCompositions.resilience, [tenant], {
      namespace,
      podDisruptionBudgets: resilience.podDisruptionBudgets.map((entry) => ({
        workload: entry.workload,
        ...(entry.minAvailable !== undefined ? { minAvailable: entry.minAvailable } : {}),
        ...(entry.maxUnavailable !== undefined ? { maxUnavailable: entry.maxUnavailable } : {}),
        selectorLabels: entry.selectorLabels ?? { 'app.kubernetes.io/name': entry.workload },
      })),
    });
  }
  const publicIngressDnsRecords: { readonly name: string; readonly type: 'A'; readonly resourceId: string }[] = [];
  if (publicIngress) {
    const isGatewayMode = publicIngress.mode === 'gateway';
    if (isGatewayMode && !publicIngress.gatewayNamespace) {
      throw new Error('PRODUCT_PUBLIC_INGRESS_INVALID: publicIngress.mode "gateway" requires a platform public Gateway namespace.');
    }
    const albCertificateArn = publicIngress.certificateArn;
    if (!isGatewayMode && !albCertificateArn) {
      throw new Error('PRODUCT_PUBLIC_INGRESS_INVALID: publicIngress.mode "alb" requires certificateArn.');
    }
    composition(
      'product.public-ingress',
      applicationEksProductCompositions.publicIngress,
      installedIdentity ? [tenant, installedIdentity] : [tenant],
      isGatewayMode
        ? {
            namespace,
            name: `${spec.product}-public`,
            mode: 'gateway',
            gatewayName: 'public',
            gatewayNamespace: publicIngress.gatewayNamespace ?? gateway.namespace,
            ...(publicIngress.gatewaySectionName ? { gatewaySectionName: publicIngress.gatewaySectionName } : {}),
            hosts: [...publicIngress.hosts],
            serviceName: publicIngress.serviceName,
            servicePort: publicIngress.servicePort,
            targetPort: publicIngress.targetPort,
            ...(identity
              ? {
                  identity: {
                    kratosPrefix: identity.kratosPrefix,
                    oidcCallbackBasePath: identity.oidcCallbackBasePath,
                    hasOidcProviders: (identity.installation.oidcProviders?.length ?? 0) > 0,
                  },
                }
              : {}),
            ...(publicIngress.routes?.length
              ? {
                  routes: publicIngress.routes.map((route) => ({
                    name: route.name,
                    paths: route.paths.map((entry) => ({ path: entry.path, pathType: entry.pathType })),
                    serviceName: route.serviceName,
                    servicePort: route.servicePort,
                    targetPort: route.targetPort,
                  })),
                }
              : {}),
          }
        : {
            namespace,
            name: `${spec.product}-public`,
            hosts: [...publicIngress.hosts],
            certificateArn: albCertificateArn ?? '',
            scheme: publicIngress.scheme,
            ingressClassName: publicIngress.ingressClassName,
            serviceName: publicIngress.serviceName,
            servicePort: publicIngress.servicePort,
            targetPort: publicIngress.targetPort,
            healthCheckPath: publicIngress.healthCheckPath,
            sslRedirect: publicIngress.sslRedirect,
            ...(publicIngress.subnets?.length ? { subnets: [...publicIngress.subnets] } : {}),
            ...(publicIngress.loadBalancerName ? { loadBalancerName: publicIngress.loadBalancerName } : {}),
            ...(publicIngress.dns ? { waitForLoadBalancer: true } : {}),
            ...(identity
              ? {
                  identity: {
                    kratosPrefix: identity.kratosPrefix,
                    oidcCallbackBasePath: identity.oidcCallbackBasePath,
                    hasOidcProviders: (identity.installation.oidcProviders?.length ?? 0) > 0,
                  },
                }
              : {}),
            ...(publicIngress.routes?.length
              ? {
                  routes: publicIngress.routes.map((route) => ({
                    name: route.name,
                    paths: route.paths.map((entry) => ({ path: entry.path, pathType: entry.pathType })),
                    serviceName: route.serviceName,
                    servicePort: route.servicePort,
                    targetPort: route.targetPort,
                    order: route.order,
                    healthCheckPath: route.healthCheckPath,
                    ...(route.healthCheckSuccessCodes !== undefined
                      ? { healthCheckSuccessCodes: route.healthCheckSuccessCodes }
                      : {}),
                  })),
                }
              : {}),
          },
      !isGatewayMode && publicIngress.dns ? ['ready', 'loadBalancerHostname'] : ['ready'],
    );
    if (publicIngress.dns) {
      const dns = publicIngress.dns;
      const aliasTargetDomainName = isGatewayMode && dns.aliasDomainName
        ? dns.aliasDomainName
        : ref('product.public-ingress', 'loadBalancerHostname');
      for (const host of publicIngress.hosts) {
        const resourceId = `product.public-ingress.dns.a.${host}`;
        add(
          resourceId,
          'route53',
          'alias-record',
          host,
          {
            hostedZoneId: dns.hostedZoneId,
            recordName: host,
            recordType: 'A',
            aliasTargetDomainName,
            aliasTargetHostedZoneId: dns.aliasHostedZoneId,
            evaluateTargetHealth: dns.evaluateTargetHealth,
            afterResourceIds: ['product.public-ingress'],
          },
          [],
          { ownership: 'application', deletion: 'delete', adoption: 'createOrAdoptExact' },
        );
        publicIngressDnsRecords.push({ name: host, type: 'A', resourceId });
      }
    }
  }
  const satelliteBrokerRoutes = validateProductSatelliteBrokerRoutes(spec.satelliteBrokerRoutes, {
    protectedDomain: parent,
    defaultGatewayNamespace: gateway.namespace,
  });
  if (satelliteBrokerRoutes?.length) {
    composition('product.satellite-broker-routes', applicationEksProductCompositions.satelliteBrokerRoutes, [tenant], {
      namespace,
      routes: satelliteBrokerRoutes,
    });
  }
  const satelliteHttpRoutes = validateProductSatelliteHttpRoutes(spec.satelliteHttpRoutes, {
    product: spec.product,
    environment: spec.environment,
    protectedDomain: parent,
    defaultGatewayNamespace: gateway.namespace,
    ...(publicGatewayOutput ? { publicGateway: publicGatewayOutput } : {}),
  });
  if (satelliteHttpRoutes?.length) {
    composition('product.satellite-http-routes', applicationEksProductCompositions.satelliteHttpRoutes, [tenant], {
      namespace,
      routes: satelliteHttpRoutes,
    });
  }
  if (jobRuntime) {
    composition('product.job-runtime', applicationEksProductCompositions.jobRuntime, [tenant], {
      namespace: jobRuntime.namespace,
      name: jobRuntime.name,
      serviceAccountName: jobRuntime.serviceAccount,
      jobServiceAccountName: jobRuntime.jobServiceAccount,
      image: jobRuntime.image,
      rbacRules: jobRuntime.rbacRules.map(({ apiGroups, resources, verbs }) => ({
        apiGroups: [...apiGroups],
        resources: [...resources],
        verbs: [...verbs],
      })),
      ...(jobRuntime.ttlSecondsAfterFinished !== undefined
        ? { ttlSecondsAfterFinished: jobRuntime.ttlSecondsAfterFinished }
        : {}),
    });
  }
  // CNPG declares no product workload roles (its role list belongs to the platform's one Cluster) and no table
  // grants, so these two Jobs run the framework's own role and grant scripts, the same ones Local runs.
  if (withRoles.length > 0) {
    const setup = (phase: 'roles' | 'grants') => ({
      namespace,
      phase,
      application,
      ownerRole: applicationPostgresRoleNames(application, spec.environment).ownerRole,
      image: postgres.clientImage ?? '',
      ...(phase === 'grants' && spec.migrationRevision ? { migrationRevision: spec.migrationRevision } : {}),
      databases: withRoles.map(({ id, host: server, port, database, workloads }) => ({
        id,
        host: server,
        port,
        database,
        provisionerSecret,
        roles: workloads.map(({ role, tables, functions, connectionSecret, connectionLimit }) => ({
          role,
          tables: tables.map(({ schema, table, access, columns }) => ({ schema, table, access, ...(columns ? { columns: [...columns] } : {}) })),
          functions: [...functions],
          secret: connectionSecret.name,
          ...(connectionLimit === undefined ? {} : { connectionLimit }),
        })),
      })),
    });
    const roles = composition('product.database-roles', applicationEksProductCompositions.databaseRoles, [projected], setup('roles'));
    // The deployment backend also gates grants on the compiled migrations becoming ready.
    composition('product.database-grants', applicationEksProductCompositions.databaseRoles, [roles], setup('grants'));
  }

  const bookkeepingRetention = validateProductBookkeepingRetention(spec.bookkeepingRetention);
  const workflowRetention = validateProductWorkflowRetention(spec.workflowRetention);
  const workflowShards = validateProductWorkflowShards(spec.workflowShards);
  const publicGatewayEnabled = Boolean(
    publicGatewayOutput
      && publicGatewayOutput.enabled !== false
      && (publicGatewayOutput.enabled === true || publicGatewayOutput.environments.length > 0),
  );
  const productPublicGateway = publicGatewayEnabled && publicGatewayOutput
    ? {
        name: 'public' as const,
        namespace: publicGatewayOutput.namespace,
        ...(publicGatewayOutput.tlsEnabled === true ? { listener: 'https' as const } : {}),
        allowedPublicHostnames: [
          ...new Set(
            (publicGatewayOutput.allowedPublicHostnames ?? [])
              .filter((rule) => rule.product === spec.product && rule.environment === spec.environment)
              .flatMap((rule) => rule.hostnames.map((host) => host.trim().toLowerCase())),
          ),
        ].sort(),
        protectedDomain: parent.trim().toLowerCase(),
      }
    : undefined;
  const bindings: ApplicationEksProductBindings = {
    apiVersion: 'archimancy.eksProductBindings/v1alpha1',
    application,
    environment: spec.environment,
    posture,
    namespace,
    hostname,
    gateway: { name: 'internal', namespace: gateway.namespace, listener: 'https' },
    ...(productPublicGateway ? { publicGateway: productPublicGateway } : {}),
    databases: databases.map(({ remoteKey: _remoteKey, workloadHost: _workloadHost, workloadPort: _workloadPort, poolerCap: _poolerCap, readPoolerCap: _readPoolerCap, workloads, ...database }) => ({
      ...database,
      ...(postgres.cluster ? { cluster: postgres.cluster } : {}),
      workloads: workloads.map(({ workload, role, connectionSecret, databaseEndpoint, readEndpointMode }) => ({
        workload,
        role,
        connectionSecret,
        ...(databaseEndpoint === undefined ? {} : { databaseEndpoint }),
        ...(readEndpointMode === undefined ? {} : { readEndpointMode }),
      })),
    })),
    secrets: secrets.map(({ id, name, keys }) => ({ id, name, keys })),
    ...(objects ? { objects } : {}),
    ...(lakehouse ? { lakehouse } : {}),
    ...(eventCredentials ? { eventLog: {
      kind: 'jetstream' as const,
      server: `nats://${productServiceAddress(eventLog)}`,
      subjectPrefix: eventCredentials.subjectPrefix ?? `${spec.product}.${spec.environment}`,
      stream: eventCredentials.stream ?? `${spec.product}_${spec.environment}`.replaceAll('-', '_').toUpperCase(),
      connectionSecret: { name: eventSecretName, key: 'creds' as const },
      inboxPrefix: eventCredentials.inboxPrefix,
    } } : usesRivetEventLog && rivet && rivetCredentials ? { eventLog: {
      kind: 'rivet' as const,
      endpoint: `http://${productServiceAddress(rivet)}`,
      namespace: rivetCredentials.namespace,
      stream: `${spec.product}_${spec.environment}`.replaceAll('-', '_').toUpperCase(),
      pool: 'events',
      tokenSecret: { name: rivetSecretName, key: 'token' as const },
      ...validateProductRivetEventLogOptions(spec.eventLog),
    } } : {}),
    ...(usesRivetActors && rivet && rivetCredentials ? { actorRuntime: {
      kind: 'rivet' as const,
      endpoint: `http://${productServiceAddress(rivet)}`,
      namespace: rivetCredentials.namespace,
      pool: 'actors',
      tokenSecret: { name: rivetSecretName, key: 'token' as const },
    } } : {}),
    ...(workflowCredentials ? { workflows: {
      kind: 'hatchet' as const,
      hostPort: productServiceAddress(workflows),
      apiUrl: `http://${productServiceAddress(workflows.api)}`,
      tokenSecret: { name: workflowSecretName, key: 'token' as const },
    } } : usesRivetWorkflows && rivet && rivetCredentials ? { workflows: {
      kind: 'rivet' as const,
      endpoint: `http://${productServiceAddress(rivet)}`,
      namespace: rivetCredentials.namespace,
      pool: 'workflows',
      tokenSecret: { name: rivetSecretName, key: 'token' as const },
    } } : {}),
    ...(jobRuntime ? { jobRuntime: {
      kind: jobRuntime.kind,
      namespace: jobRuntime.namespace,
      name: jobRuntime.name,
      serviceAccount: jobRuntime.serviceAccount,
      jobServiceAccount: jobRuntime.jobServiceAccount,
      role: jobRuntime.role,
      roleBinding: jobRuntime.roleBinding,
      image: jobRuntime.image,
      rbacRules: jobRuntime.rbacRules,
      env: jobRuntime.env,
    } } : {}),
    ...(repository ? { registry: { accountId: outputs.platform.accountId, region: outputs.platform.region, repositoryPrefix: repository.name } } : {}),
    ...(email ? { email } : {}),
    ...(identity ? {
      identity: publicOrigin
        ? {
            ...identity.bindings,
            issuer: publicIngress && identityIssuerMode === 'internal' ? identity.bindings.issuer : publicOrigin.origin,
            ...(effectiveHydraOrigin
              ? { hydra: { ...identity.bindings.hydra, publicUrl: effectiveHydraOrigin } }
              : {}),
          }
        : identity.bindings,
    } : {}),
    ...(machineLinks.length > 0 ? { machineIdentity: {
      grants: registrations.map(({ clientId, principalSubject, role, scopes }) => ({ clientId, principalSubject, role, scopes })),
      clients: outboundClients.map(({ client, revision, producer, issuer, clientId, scopes }) => ({
        client, revision, producer, issuer, clientId, scopes,
        gatewayService: `${gateway.clusterService?.name}.${gateway.namespace}.svc.cluster.local`,
        credential: { name: clientId, key: 'CLIENT_SECRET' as const },
      })),
    } } : {}),
    ...(inbox ? { inbox } : {}),
    ...(cdn ? { cdn } : {}),
    ...(publicIngress ? {
      publicIngress: {
        ...(publicIngress.mode === 'gateway' ? { mode: 'gateway' as const } : {}),
        hosts: [...publicIngress.hosts],
        publicOrigin: `https://${publicIngress.hosts[0]}`,
        scheme: publicIngress.scheme,
        serviceName: publicIngress.serviceName,
        servicePort: publicIngress.servicePort,
        targetPort: publicIngress.targetPort,
        ...(publicIngress.identityIssuer !== undefined ? { identityIssuer: publicIngress.identityIssuer } : {}),
        ...(publicIngress.dns
          ? {
              dns: {
                hostedZoneId: publicIngress.dns.hostedZoneId,
                evaluateTargetHealth: publicIngress.dns.evaluateTargetHealth,
                records: publicIngressDnsRecords,
              },
            }
          : {}),
      },
    } : {}),
    ...(resilience ? { resilience } : {}),
    ...(bookkeepingRetention ? { bookkeepingRetention } : {}),
    ...(workflowRetention ? { workflowRetention } : {}),
    ...(workflowShards !== undefined ? { workflowShards } : {}),
    placement: (() => {
      const explicitPinnedZone = spec.singleZoneCoLocation?.availabilityZone;
      if (explicitPinnedZone !== undefined) {
        if (!/^[a-z]{2}(?:-[a-z]+)+-\d[a-z]$/u.test(explicitPinnedZone) || !explicitPinnedZone.startsWith(outputs.platform.region)) {
          throw new Error(`Product singleZoneCoLocation.availabilityZone ${JSON.stringify(explicitPinnedZone)} must be an availability zone in ${outputs.platform.region}.`);
        }
      }
      const primaryZone = outputs.services.postgres.primaryAvailabilityZone
        ?? outputs.capacity.karpenter.zones[0];
      // Default cost posture emits a soft zone preference (`preferredAvailabilityZone`)
      // rather than a hard `topology.kubernetes.io/zone` nodeSelector so pods never
      // deadlock when one zone is tight; only explicit `singleZoneCoLocation` hard-pins.
      const preferredZone = explicitPinnedZone === undefined && posture === 'cost' ? primaryZone : undefined;
      const spreadKeys = (explicitPinnedZone ?? preferredZone)
        ? ['kubernetes.io/hostname', 'karpenter.sh/capacity-type']
        : ['topology.kubernetes.io/zone', 'kubernetes.io/hostname', 'karpenter.sh/capacity-type'];
      return {
        stateless: {
          ...(explicitPinnedZone ? { nodeSelector: { 'topology.kubernetes.io/zone': explicitPinnedZone } } : {}),
          ...(preferredZone ? { preferredAvailabilityZone: preferredZone } : {}),
          topologySpreadConstraints: spreadKeys.map((topologyKey) => ({
            maxSkew: 1,
            topologyKey,
            whenUnsatisfiable: 'ScheduleAnyway' as const,
          })),
        },
        stateful: explicitPinnedZone
          ? {
              ...stablePlacement,
              nodeSelector: { ...stablePlacement.nodeSelector, 'topology.kubernetes.io/zone': explicitPinnedZone },
            }
          : {
              ...stablePlacement,
              ...(preferredZone ? { preferredAvailabilityZone: preferredZone } : {}),
            },
      };
    })(),
  };

  const plan = normalizeApplicationAwsDeploymentPlan({
    apiVersion: 'archimancy.awsPlan/v1alpha1',
    application: spec.product,
    environment: spec.environment,
    region: outputs.platform.region,
    accountId: outputs.platform.accountId,
    lifecycleAuthority: 'alchemy',
    runtimeAccess: awsEmptyRuntimeAccessPlan(spec.product, `archimancy.eksProduct/${spec.product}/${spec.environment}`),
    resources,
    runtimeArtifacts: [],
    runtimeBindings: [],
    edges: awsPlanEdges(resources, 'EKS product'),
    diagnostics: [],
    // A product writes no zone; the parent and every environment zone are protected.
    protectedDnsNames: [parent],
    digest: `sha256:${'0'.repeat(64)}`,
  });
  const errors = validateApplicationAwsDeploymentPlan(plan).filter(({ severity }) => severity === 'error');
  if (errors.length > 0) throw new Error(errors.map(({ code, message }) => `${code}: ${message}`).join('\n'));
  return { plan, bindings, machineHistory };
}

const ipv4CidrPattern = /^(?:\d{1,3}\.){3}\d{1,3}\/(?:3[0-2]|[12]?\d)$/u;
const acmArnPattern = /^arn:aws(?:-[a-z]+)?:acm:([a-z0-9-]+):\d{12}:certificate\/[a-f0-9-]+$/u;
const publicHostLabelPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const subnetIdPattern = /^subnet-[0-9a-f]{8,17}$/u;
const albNamePattern = /^[a-zA-Z0-9](?:[a-zA-Z0-9-]{0,30}[a-zA-Z0-9])?$/u;
const route53HostedZoneIdPattern = /^Z[A-Z0-9]+$/u;

/**
 * Official AWS Route 53 canonical hosted zone IDs for Application Load Balancers
 * (source: AWS General Reference, Elastic Load Balancing endpoints and quotas).
 */
const awsAlbAliasHostedZoneIds: Readonly<Record<string, string>> = Object.freeze({
  'us-east-1': 'Z35SXDOTRQ7X7K',
  'us-east-2': 'Z3AADJGX6KTTL2',
  'us-west-1': 'Z368ELLRRE2KJ0',
  'us-west-2': 'Z1H1FL5HABSF5',
  'af-south-1': 'Z268VQBMOI5EKX',
  'ap-east-1': 'Z3DQVH9N71FHZ0',
  'ap-south-1': 'ZP97RAFLXTNZK',
  'ap-south-2': 'Z0173938T07WNTVAEPZN',
  'ap-southeast-1': 'Z1LMS91P8CMLE5',
  'ap-southeast-2': 'Z1GM3OXH4ZPM65',
  'ap-southeast-3': 'Z08888821HLRG5A9ZRTER',
  'ap-southeast-4': 'Z09517862IB2WZLPXG76F',
  'ap-southeast-5': 'Z06010284QMVVW7WO5J',
  'ap-northeast-1': 'Z14GRHDCWA56QT',
  'ap-northeast-2': 'ZWKZPGTI48KDX',
  'ap-northeast-3': 'Z5LXEXXYW11ES',
  'ca-central-1': 'ZQSVJUPU6J1EY',
  'ca-west-1': 'Z06473681N0SF6OS049SD',
  'eu-central-1': 'Z215JYRZR1TBD5',
  'eu-central-2': 'Z06391101F2ZOEP8P5EB3',
  'eu-west-1': 'Z32O12XQLNTSW2',
  'eu-west-2': 'ZHURV8PSTC4K8',
  'eu-west-3': 'Z3Q77PNBQS71R4',
  'eu-south-1': 'Z3ULH7SSC9OV64',
  'eu-south-2': 'Z0956581394HF5D5LXGAP',
  'eu-north-1': 'Z23TAZ6LKFMNIO',
  'il-central-1': 'Z09170902867EHPV2DABU',
  'me-south-1': 'ZS929ML54UICD',
  'me-central-1': 'Z08230872XQRWHG2XF6I',
  'mx-central-1': 'Z023552324OKD1BB28BH5',
  'sa-east-1': 'Z2P70J7HTTTPLU',
  'cn-north-1': 'Z1GDH35T77C1KE',
  'cn-northwest-1': 'ZM7IZAIOVVDZF',
  'us-gov-east-1': 'Z166TLBEWOO7G0',
  'us-gov-west-1': 'Z33AYJ8TM3BH4J',
});

/** Return the AWS canonical Route 53 hosted zone ID for Application Load Balancers in `region`. */
export function albAliasHostedZoneIdForRegion(region: string): string | undefined {
  return Object.hasOwn(awsAlbAliasHostedZoneIds, region) ? awsAlbAliasHostedZoneIds[region] : undefined;
}

function isValidIpv4Cidr(cidr: string): boolean {
  if (!ipv4CidrPattern.test(cidr)) return false;
  const address = cidr.slice(0, cidr.indexOf('/'));
  return address.split('.').every((octet) => {
    const value = Number(octet);
    return Number.isInteger(value) && value >= 0 && value <= 255;
  });
}

function validateProductSatelliteBrokerRoutes(
  input: readonly ApplicationEksProductSatelliteBrokerRouteSpec[] | undefined,
  context: {
    readonly protectedDomain: string;
    readonly defaultGatewayNamespace: string;
  },
) {
  if (!input?.length) return undefined;
  const seenNames = new Set<string>();
  const seenResourceIds = new Map<string, string>();
  const seenHosts = new Set<string>();
  return input.map((entry) => {
    if (typeof entry.name !== 'string' || !publicHostLabelPattern.test(entry.name)) {
      throw new Error(`PRODUCT_SATELLITE_BROKER_ROUTE_INVALID: route name "${String(entry.name)}" must be a lowercase DNS label.`);
    }
    if (seenNames.has(entry.name)) {
      throw new Error(`PRODUCT_SATELLITE_BROKER_ROUTE_INVALID: duplicate route name "${entry.name}".`);
    }
    const resourceId = entry.name.replace(/[^a-zA-Z0-9]+/gu, '');
    const owner = seenResourceIds.get(resourceId);
    if (owner !== undefined) {
      throw new Error(`PRODUCT_SATELLITE_BROKER_ROUTE_INVALID: route name "${entry.name}" collides with "${owner}" on normalized resource id "${resourceId}".`);
    }
    seenNames.add(entry.name);
    seenResourceIds.set(resourceId, entry.name);
    const host = typeof entry.hostname === 'string' ? entry.hostname.trim().toLowerCase() : '';
    const labels = host.split('.');
    if (
      !host
      || host.length > 253
      || labels.length < 2
      || !labels.every((part) => publicHostLabelPattern.test(part))
      || host === context.protectedDomain.toLowerCase()
    ) {
      throw new Error(`PRODUCT_SATELLITE_BROKER_ROUTE_INVALID: hostname "${String(entry.hostname)}" must be a valid DNS hostname outside the platform apex.`);
    }
    if (seenHosts.has(host)) {
      throw new Error(`PRODUCT_SATELLITE_BROKER_ROUTE_INVALID: duplicate hostname "${host}".`);
    }
    seenHosts.add(host);
    if (typeof entry.serviceName !== 'string' || !publicHostLabelPattern.test(entry.serviceName)) {
      throw new Error(`PRODUCT_SATELLITE_BROKER_ROUTE_INVALID: serviceName "${String(entry.serviceName)}" must be a lowercase DNS label.`);
    }
    if (!Number.isInteger(entry.brokerPort) || entry.brokerPort < 1 || entry.brokerPort > 65535) {
      throw new Error(`PRODUCT_SATELLITE_BROKER_ROUTE_INVALID: brokerPort "${String(entry.brokerPort)}" must be an integer between 1 and 65535.`);
    }
    const gatewayName = entry.gatewayName ?? 'public';
    const gatewayNamespace = entry.gatewayNamespace ?? context.defaultGatewayNamespace;
    if (!publicHostLabelPattern.test(gatewayName)) {
      throw new Error(`PRODUCT_SATELLITE_BROKER_ROUTE_INVALID: gatewayName "${gatewayName}" must be a lowercase DNS label.`);
    }
    if (!publicHostLabelPattern.test(gatewayNamespace)) {
      throw new Error(`PRODUCT_SATELLITE_BROKER_ROUTE_INVALID: gatewayNamespace "${gatewayNamespace}" must be a lowercase DNS label.`);
    }
    if (entry.gatewaySectionName !== undefined && !publicHostLabelPattern.test(entry.gatewaySectionName)) {
      throw new Error(`PRODUCT_SATELLITE_BROKER_ROUTE_INVALID: gatewaySectionName "${entry.gatewaySectionName}" must be a lowercase DNS label.`);
    }
    const podSelectorLabels = entry.podSelectorLabels === undefined
      ? { 'app.kubernetes.io/name': entry.serviceName }
      : (() => {
          const pairs = Object.entries(entry.podSelectorLabels);
          if (pairs.length === 0 || !pairs.every(([k, v]) => k.length > 0 && typeof v === 'string' && v.length > 0)) {
            throw new Error(`PRODUCT_SATELLITE_BROKER_ROUTE_INVALID: route "${entry.name}" podSelectorLabels must contain non-empty string pairs.`);
          }
          return Object.fromEntries(pairs);
        })();
    return {
      name: entry.name,
      hostname: host,
      serviceName: entry.serviceName,
      brokerPort: entry.brokerPort,
      gatewayName,
      gatewayNamespace,
      ...(entry.gatewaySectionName ? { gatewaySectionName: entry.gatewaySectionName } : {}),
      podSelectorLabels,
    };
  });
}

function validateProductSatelliteHttpRoutes(
  input: readonly ApplicationEksProductSatelliteHttpRouteSpec[] | undefined,
  context: {
    readonly product: string;
    readonly environment: string;
    readonly protectedDomain: string;
    readonly defaultGatewayNamespace: string;
    readonly publicGateway?: {
      readonly allowedPublicHostnames?: readonly {
        readonly product: string;
        readonly environment: string;
        readonly hostnames: readonly string[];
      }[];
    };
  },
) {
  if (!input?.length) return undefined;
  const allowedPublicHostnames = new Set(
    (context.publicGateway?.allowedPublicHostnames ?? [])
      .filter((rule) => rule.product === context.product && rule.environment === context.environment)
      .flatMap((rule) => rule.hostnames.map((host) => host.toLowerCase())),
  );
  const seenNames = new Set<string>();
  const seenResourceIds = new Map<string, string>();
  const seenHosts = new Set<string>();
  return input.map((entry) => {
    if (typeof entry.name !== 'string' || !publicHostLabelPattern.test(entry.name)) {
      throw new Error(`PRODUCT_SATELLITE_HTTP_ROUTE_INVALID: route name "${String(entry.name)}" must be a lowercase DNS label.`);
    }
    if (seenNames.has(entry.name)) {
      throw new Error(`PRODUCT_SATELLITE_HTTP_ROUTE_INVALID: duplicate route name "${entry.name}".`);
    }
    const resourceId = entry.name.replace(/[^a-zA-Z0-9]+/gu, '');
    const owner = seenResourceIds.get(resourceId);
    if (owner !== undefined) {
      throw new Error(`PRODUCT_SATELLITE_HTTP_ROUTE_INVALID: route name "${entry.name}" collides with "${owner}" on normalized resource id "${resourceId}".`);
    }
    seenNames.add(entry.name);
    seenResourceIds.set(resourceId, entry.name);
    const host = typeof entry.hostname === 'string' ? entry.hostname.trim().toLowerCase() : '';
    const labels = host.split('.');
    if (
      !host
      || host.length > 253
      || labels.length < 2
      || !labels.every((part) => publicHostLabelPattern.test(part))
      || host === context.protectedDomain.toLowerCase()
    ) {
      throw new Error(`PRODUCT_SATELLITE_HTTP_ROUTE_INVALID: hostname "${String(entry.hostname)}" must be a valid DNS hostname outside the platform apex.`);
    }
    if (seenHosts.has(host)) {
      throw new Error(`PRODUCT_SATELLITE_HTTP_ROUTE_INVALID: duplicate hostname "${host}".`);
    }
    seenHosts.add(host);
    if (!allowedPublicHostnames.has(host)) {
      throw new Error(
        `PRODUCT_SATELLITE_HTTP_ROUTE_INVALID: host "${host}" is not authorized on the platform "public" Gateway for "${context.product}/${context.environment}". Add it to envoyGateway.publicGateway.allowedPublicHostnames on the platform.`,
      );
    }
    if (!Array.isArray(entry.pathPrefixes) || entry.pathPrefixes.length === 0) {
      throw new Error(`PRODUCT_SATELLITE_HTTP_ROUTE_INVALID: route "${entry.name}" must declare at least one explicit pathPrefix.`);
    }
    const seenPrefixes = new Set<string>();
    const pathPrefixes = entry.pathPrefixes.map((raw) => {
      const checked = validatePublicSatellitePathPrefix(raw, `route "${entry.name}"`);
      if (!checked.ok) {
        throw new Error(`PRODUCT_SATELLITE_HTTP_ROUTE_INVALID: ${checked.message}`);
      }
      const lower = checked.value.toLowerCase();
      if (seenPrefixes.has(lower)) {
        throw new Error(`PRODUCT_SATELLITE_HTTP_ROUTE_INVALID: route "${entry.name}" contains duplicate pathPrefix "${checked.value}".`);
      }
      seenPrefixes.add(lower);
      return checked.value;
    });
    if (typeof entry.serviceName !== 'string' || !publicHostLabelPattern.test(entry.serviceName)) {
      throw new Error(`PRODUCT_SATELLITE_HTTP_ROUTE_INVALID: serviceName "${String(entry.serviceName)}" must be a lowercase DNS label.`);
    }
    const httpPort = entry.httpPort ?? 8090;
    if (!Number.isInteger(httpPort) || httpPort < 1 || httpPort > 65535) {
      throw new Error(`PRODUCT_SATELLITE_HTTP_ROUTE_INVALID: httpPort "${String(entry.httpPort)}" must be an integer between 1 and 65535.`);
    }
    const gatewayName = entry.gatewayName ?? 'public';
    const gatewayNamespace = entry.gatewayNamespace ?? context.defaultGatewayNamespace;
    const gatewaySectionName = entry.gatewaySectionName ?? 'https';
    if (!publicHostLabelPattern.test(gatewayName)) {
      throw new Error(`PRODUCT_SATELLITE_HTTP_ROUTE_INVALID: gatewayName "${gatewayName}" must be a lowercase DNS label.`);
    }
    if (!publicHostLabelPattern.test(gatewayNamespace)) {
      throw new Error(`PRODUCT_SATELLITE_HTTP_ROUTE_INVALID: gatewayNamespace "${gatewayNamespace}" must be a lowercase DNS label.`);
    }
    if (!publicHostLabelPattern.test(gatewaySectionName)) {
      throw new Error(`PRODUCT_SATELLITE_HTTP_ROUTE_INVALID: gatewaySectionName "${gatewaySectionName}" must be a lowercase DNS label.`);
    }
    const podSelectorLabels = entry.podSelectorLabels === undefined
      ? { 'app.kubernetes.io/name': entry.serviceName }
      : (() => {
          const pairs = Object.entries(entry.podSelectorLabels);
          if (pairs.length === 0 || !pairs.every(([k, v]) => k.length > 0 && typeof v === 'string' && v.length > 0)) {
            throw new Error(`PRODUCT_SATELLITE_HTTP_ROUTE_INVALID: route "${entry.name}" podSelectorLabels must contain non-empty string pairs.`);
          }
          return Object.fromEntries(pairs);
        })();
    return {
      name: entry.name,
      hostname: host,
      pathPrefixes,
      serviceName: entry.serviceName,
      httpPort,
      gatewayName,
      gatewayNamespace,
      gatewaySectionName,
      podSelectorLabels,
    };
  });
}

function resolveProductPublicOrigin(
  cdn: { readonly domain: string; readonly publicOrigin: string } | undefined,
  publicIngress: { readonly hosts: readonly string[] } | undefined,
): { readonly origin: string; readonly hostnames: readonly string[] } | undefined {
  if (cdn) return { origin: cdn.publicOrigin, hostnames: [cdn.domain] };
  if (publicIngress) {
    return {
      origin: `https://${publicIngress.hosts[0]}`,
      hostnames: [...publicIngress.hosts],
    };
  }
  return undefined;
}

const reservedPublicIngressRouteNames = new Set(['identity-kratos', 'identity-hydra']);
const reservedPublicIngressIdentityNames = new Set(['kratos', 'hydra']);
const reservedPublicIngressOrders = new Set([10, 20, 100]);
const albSuccessCodesPattern = /^(?:[2-4]\d{2}(?:-[2-4]\d{2})?)(?:,(?:[2-4]\d{2}(?:-[2-4]\d{2})?))*$/u;

function isValidIngressPath(value: unknown): value is string {
  return (
    typeof value === 'string'
    && value.startsWith('/')
    && !/[\s?#]/u.test(value)
    && !value.split('/').includes('..')
  );
}

function isValidHealthCheckSuccessCodes(value: unknown): value is string {
  if (typeof value !== 'string' || !albSuccessCodesPattern.test(value)) return false;
  return value.split(',').every((segment) => {
    if (!segment.includes('-')) return true;
    const [start, end] = segment.split('-').map(Number);
    return start !== undefined && end !== undefined && start <= end;
  });
}

function validatePublicIngressPodSelectorLabels(
  labels: Readonly<Record<string, string>> | undefined,
  defaultServiceName: string,
  fieldLabel: string,
): Record<string, string> {
  if (labels === undefined) return { 'app.kubernetes.io/name': defaultServiceName };
  if (typeof labels !== 'object' || labels === null || Array.isArray(labels)) {
    throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: ${fieldLabel} must contain non-empty string pairs.`);
  }
  const pairs = Object.entries(labels);
  if (pairs.length === 0 || !pairs.every(([k, v]) => k.length > 0 && typeof v === 'string' && v.length > 0)) {
    throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: ${fieldLabel} must contain non-empty string pairs.`);
  }
  return Object.fromEntries(pairs);
}

function validateProductPublicIngress(
  input: ApplicationEksProductPublicIngressSpec | undefined,
  context: {
    readonly product: string;
    readonly environment: string;
    readonly tenantHostname: string;
    readonly isPublicEnvironment: boolean;
    readonly region: string;
    readonly protectedDomain: string;
    readonly publicSubnetCidrs: readonly string[] | undefined;
    readonly privateSubnetCidrs: readonly string[] | undefined;
    readonly controlPlaneCidrs: readonly string[] | undefined;
    readonly hasIdentity?: boolean;
    readonly publicGateway?: ApplicationAwsPlatformGatewayOutput;
  },
) {
  if (input === undefined) return undefined;
  const mode = input.mode ?? 'alb';
  if (mode !== 'alb' && mode !== 'gateway') {
    throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: publicIngress.mode "${String(mode)}" must be "alb" or "gateway".`);
  }
  if (!Array.isArray(input.hosts) || input.hosts.length === 0) {
    throw new Error('PRODUCT_PUBLIC_INGRESS_INVALID: publicIngress.hosts must contain at least one hostname.');
  }
  const seenHosts = new Set<string>();
  const hosts: string[] = [];
  for (const rawHost of input.hosts) {
    const host = typeof rawHost === 'string' ? rawHost.trim().toLowerCase() : '';
    const labels = host.split('.');
    if (
      !host
      || host.length > 253
      || labels.length < 2
      || !labels.every((part) => publicHostLabelPattern.test(part))
      || host === context.protectedDomain.toLowerCase()
    ) {
      throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: host "${String(rawHost)}" must be a valid DNS hostname outside the platform apex.`);
    }
    if (seenHosts.has(host)) {
      throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: duplicate host "${host}".`);
    }
    seenHosts.add(host);
    hosts.push(host);
  }
  const publicGateway = context.publicGateway;
  if (mode === 'gateway') {
    const publicGatewayEnabled = Boolean(
      publicGateway
        && publicGateway.enabled !== false
        && (publicGateway.enabled === true || publicGateway.environments.length > 0),
    );
    if (!publicGateway || !publicGatewayEnabled) {
      throw new Error(
        'PRODUCT_PUBLIC_INGRESS_INVALID: publicIngress.mode "gateway" requires the platform to expose the shared "public" Gateway (configure a public environment or enable envoyGateway.publicGateway).',
      );
    }
    if (input.scheme !== undefined && input.scheme !== 'internet-facing') {
      throw new Error(
        `PRODUCT_PUBLIC_INGRESS_INVALID: publicIngress.mode "gateway" uses the internet-facing public Gateway; scheme "${String(input.scheme)}" is not supported.`,
      );
    }
    for (const [field, value] of [
      ['certificateArn', input.certificateArn],
      ['ingressClassName', input.ingressClassName],
      ['healthCheckPath', input.healthCheckPath],
      ['sslRedirect', input.sslRedirect],
      ['subnets', input.subnets],
      ['loadBalancerName', input.loadBalancerName],
      ['vpcCidrs', input.vpcCidrs],
    ] as const) {
      if (value !== undefined) {
        throw new Error(
          `PRODUCT_PUBLIC_INGRESS_INVALID: publicIngress.${field} is only supported in mode "alb" (not mode "gateway").`,
        );
      }
    }
    const allowedCustomHostnames = new Set(
      (publicGateway.allowedPublicHostnames ?? [])
        .filter((rule) => rule.product === context.product && rule.environment === context.environment)
        .flatMap((rule) => rule.hostnames.map((host) => host.toLowerCase())),
    );
    const tenantHost = context.tenantHostname.toLowerCase();
    for (const host of hosts) {
      const isDefaultPublicHost = context.isPublicEnvironment && host === tenantHost;
      if (!isDefaultPublicHost && !allowedCustomHostnames.has(host)) {
        throw new Error(
          `PRODUCT_PUBLIC_INGRESS_INVALID: host "${host}" is not authorized on the platform "public" Gateway for "${context.product}/${context.environment}". Add it to envoyGateway.publicGateway.allowedPublicHostnames on the platform.`,
        );
      }
    }
  } else {
    const arnMatch = typeof input.certificateArn === 'string' ? acmArnPattern.exec(input.certificateArn) : null;
    if (!arnMatch) {
      throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: certificateArn "${String(input.certificateArn)}" must be a valid ACM certificate ARN.`);
    }
    if (arnMatch[1] !== context.region) {
      throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: certificateArn region "${arnMatch[1]}" must match platform region "${context.region}".`);
    }
  }
  const scheme = input.scheme ?? 'internet-facing';
  if (scheme !== 'internet-facing' && scheme !== 'internal') {
    throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: scheme "${String(scheme)}" must be "internet-facing" or "internal".`);
  }
  const ingressClassName = input.ingressClassName ?? 'alb';
  if (!publicHostLabelPattern.test(ingressClassName)) {
    throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: ingressClassName "${String(ingressClassName)}" must be a lowercase DNS label.`);
  }
  const serviceName = input.serviceName ?? `${context.product}-web`;
  if (!publicHostLabelPattern.test(serviceName)) {
    throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: serviceName "${String(serviceName)}" must be a lowercase DNS label.`);
  }
  const targetPort = input.targetPort ?? 3000;
  if (!Number.isInteger(targetPort) || targetPort < 1 || targetPort > 65535) {
    throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: targetPort "${String(targetPort)}" must be an integer between 1 and 65535.`);
  }
  const servicePort = input.servicePort ?? targetPort;
  if (!Number.isInteger(servicePort) || servicePort < 1 || servicePort > 65535) {
    throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: servicePort "${String(servicePort)}" must be an integer between 1 and 65535.`);
  }
  const healthCheckPath = input.healthCheckPath ?? '/';
  if (!isValidIngressPath(healthCheckPath)) {
    throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: healthCheckPath "${String(healthCheckPath)}" must be a valid path starting with "/".`);
  }
  const sslRedirect = input.sslRedirect ?? true;
  if (typeof sslRedirect !== 'boolean') {
    throw new Error('PRODUCT_PUBLIC_INGRESS_INVALID: sslRedirect must be a boolean.');
  }
  const subnets = mode === 'gateway' || input.subnets === undefined ? undefined : (() => {
    if (!Array.isArray(input.subnets) || input.subnets.length === 0) {
      throw new Error('PRODUCT_PUBLIC_INGRESS_INVALID: subnets must be a non-empty array of subnet IDs when provided.');
    }
    const seen = new Set<string>();
    for (const subnet of input.subnets) {
      if (typeof subnet !== 'string' || !subnetIdPattern.test(subnet) || seen.has(subnet)) {
        throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: subnet "${String(subnet)}" must be a unique AWS subnet ID (subnet-...).`);
      }
      seen.add(subnet);
    }
    return [...input.subnets];
  })();
  const loadBalancerName = mode === 'gateway' ? undefined : input.loadBalancerName;
  if (loadBalancerName !== undefined && (typeof loadBalancerName !== 'string' || !albNamePattern.test(loadBalancerName))) {
    throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: loadBalancerName "${String(loadBalancerName)}" must be 1-32 alphanumeric or hyphen characters.`);
  }
  if (subnets && input.vpcCidrs === undefined) {
    throw new Error(
      'PRODUCT_PUBLIC_INGRESS_INVALID: custom publicIngress.subnets requires explicit publicIngress.vpcCidrs because subnet CIDR blocks cannot be inferred from subnet IDs.',
    );
  }
  const vpcCidrs: string[] = mode === 'gateway'
    ? []
    : (() => {
        const rawCidrs = input.vpcCidrs !== undefined
          ? input.vpcCidrs
          : scheme === 'internet-facing'
            ? (context.publicSubnetCidrs ?? [])
            : (context.privateSubnetCidrs ?? context.controlPlaneCidrs ?? []);
        const unique = [...new Set(rawCidrs)];
        if (unique.length === 0) {
          const expectedSource = scheme === 'internet-facing'
            ? 'publicIngress.vpcCidrs or platform outputs.cluster.publicSubnetCidrs'
            : 'publicIngress.vpcCidrs or platform outputs.cluster.privateSubnetCidrs';
          throw new Error(
            `PRODUCT_PUBLIC_INGRESS_INVALID: ${scheme} publicIngress requires at least one IPv4 CIDR in ${expectedSource} to scope NetworkPolicy ingress.`,
          );
        }
        for (const cidr of unique) {
          if (typeof cidr !== 'string' || !isValidIpv4Cidr(cidr)) {
            throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: vpcCidrs entry "${String(cidr)}" must be a valid IPv4 CIDR.`);
          }
        }
        return unique;
      })();
  const podSelectorLabels = validatePublicIngressPodSelectorLabels(
    input.podSelectorLabels,
    serviceName,
    'podSelectorLabels',
  );
  const routes = input.routes === undefined ? undefined : (() => {
    if (!Array.isArray(input.routes)) {
      throw new Error('PRODUCT_PUBLIC_INGRESS_INVALID: publicIngress.routes must be an array when provided.');
    }
    if (input.routes.length === 0) return undefined;
    const seenNames = new Set<string>();
    const usedOrders = new Set<number>(reservedPublicIngressOrders);
    const validated = input.routes.map((route: ApplicationEksProductPublicIngressRouteSpec, index) => {
      if (!route || typeof route !== 'object') {
        throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: publicIngress.routes[${index}] must be an object.`);
      }
      if (typeof route.name !== 'string' || !publicHostLabelPattern.test(route.name)) {
        throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: route name "${String(route.name)}" must be a lowercase DNS label.`);
      }
      if (
        reservedPublicIngressRouteNames.has(route.name)
        || (context.hasIdentity && reservedPublicIngressIdentityNames.has(route.name))
      ) {
        throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: route name "${route.name}" is reserved.`);
      }
      if (seenNames.has(route.name)) {
        throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: duplicate route name "${route.name}".`);
      }
      seenNames.add(route.name);
      if (mode === 'gateway') {
        for (const [field, value] of [
          ['order', route.order],
          ['healthCheckPath', route.healthCheckPath],
          ['healthCheckSuccessCodes', route.healthCheckSuccessCodes],
        ] as const) {
          if (value !== undefined) {
            throw new Error(
              `PRODUCT_PUBLIC_INGRESS_INVALID: route "${route.name}" ${field} is only supported in mode "alb" (not mode "gateway").`,
            );
          }
        }
      }
      if (!Array.isArray(route.paths) || route.paths.length === 0) {
        throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: route "${route.name}" paths must contain at least one path entry.`);
      }
      const paths = route.paths.map((entry: ApplicationEksProductPublicIngressPathSpec, pathIndex: number) => {
        if (!entry || typeof entry !== 'object') {
          throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: route "${route.name}" paths[${pathIndex}] must be an object.`);
        }
        if (!isValidIngressPath(entry.path)) {
          throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: route "${route.name}" path "${String(entry.path)}" must be a valid path starting with "/".`);
        }
        const pathType = entry.pathType ?? 'Prefix';
        if (pathType !== 'Prefix' && pathType !== 'Exact') {
          throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: route "${route.name}" pathType "${String(pathType)}" must be "Prefix" or "Exact".`);
        }
        return { path: entry.path, pathType };
      });
      if (typeof route.serviceName !== 'string' || !publicHostLabelPattern.test(route.serviceName)) {
        throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: route "${route.name}" serviceName "${String(route.serviceName)}" must be a lowercase DNS label.`);
      }
      const routeTargetPort = route.targetPort;
      if (!Number.isInteger(routeTargetPort) || routeTargetPort < 1 || routeTargetPort > 65535) {
        throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: route "${route.name}" targetPort "${String(routeTargetPort)}" must be an integer between 1 and 65535.`);
      }
      const routeServicePort = route.servicePort ?? routeTargetPort;
      if (!Number.isInteger(routeServicePort) || routeServicePort < 1 || routeServicePort > 65535) {
        throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: route "${route.name}" servicePort "${String(routeServicePort)}" must be an integer between 1 and 65535.`);
      }
      if (route.order !== undefined) {
        if (!Number.isInteger(route.order) || route.order < 1 || route.order > 99) {
          throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: route "${route.name}" order "${String(route.order)}" must be an integer between 1 and 99.`);
        }
        if (usedOrders.has(route.order)) {
          throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: route "${route.name}" order ${route.order} collides with a reserved or existing route order.`);
        }
        usedOrders.add(route.order);
      }
      const routeHealthCheckPath = route.healthCheckPath ?? '/ready';
      if (!isValidIngressPath(routeHealthCheckPath)) {
        throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: route "${route.name}" healthCheckPath "${String(routeHealthCheckPath)}" must be a valid path starting with "/".`);
      }
      const healthCheckSuccessCodes = route.healthCheckSuccessCodes;
      if (healthCheckSuccessCodes !== undefined && !isValidHealthCheckSuccessCodes(healthCheckSuccessCodes)) {
        throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: route "${route.name}" healthCheckSuccessCodes "${String(healthCheckSuccessCodes)}" must be valid ALB HTTP success codes (e.g. "200" or "200-399").`);
      }
      const routePodSelectorLabels = validatePublicIngressPodSelectorLabels(
        route.podSelectorLabels,
        route.serviceName,
        `route "${route.name}" podSelectorLabels`,
      );
      return {
        name: route.name,
        paths,
        serviceName: route.serviceName,
        servicePort: routeServicePort,
        targetPort: routeTargetPort,
        explicitOrder: route.order,
        healthCheckPath: routeHealthCheckPath,
        ...(healthCheckSuccessCodes !== undefined ? { healthCheckSuccessCodes } : {}),
        podSelectorLabels: routePodSelectorLabels,
      };
    });
    if (mode === 'gateway') {
      return validated.map(({ explicitOrder: _order, healthCheckPath: _hcPath, healthCheckSuccessCodes: _hcCodes, ...route }) => ({
        ...route,
        order: 0,
        healthCheckPath: '/ready',
        ...(_hcCodes !== undefined ? { healthCheckSuccessCodes: _hcCodes } : {}),
      }));
    }
    let nextDefaultOrder = 30;
    return validated.map(({ explicitOrder, ...route }) => {
      let order = explicitOrder;
      if (order === undefined) {
        while (usedOrders.has(nextDefaultOrder)) nextDefaultOrder += 1;
        if (nextDefaultOrder >= 100) {
          throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: route "${route.name}" could not be assigned an order between 1 and 99.`);
        }
        order = nextDefaultOrder;
        usedOrders.add(order);
        nextDefaultOrder += 1;
      }
      return { ...route, order };
    });
  })();
  const identityIssuer = input.identityIssuer;
  if (identityIssuer !== undefined && identityIssuer !== 'public' && identityIssuer !== 'internal') {
    throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: publicIngress.identityIssuer "${String(identityIssuer)}" must be "public" or "internal".`);
  }
  if (identityIssuer !== undefined && !context.hasIdentity) {
    throw new Error('PRODUCT_PUBLIC_INGRESS_INVALID: publicIngress.identityIssuer requires product identity to be enabled.');
  }
  const dns = input.dns === undefined ? undefined : (() => {
    if (!input.dns || typeof input.dns !== 'object' || Array.isArray(input.dns)) {
      throw new Error('PRODUCT_PUBLIC_INGRESS_INVALID: publicIngress.dns must be an object when provided.');
    }
    const { hostedZoneId, evaluateTargetHealth = true } = input.dns;
    if (typeof hostedZoneId !== 'string' || !route53HostedZoneIdPattern.test(hostedZoneId)) {
      throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: publicIngress.dns.hostedZoneId "${String(hostedZoneId)}" must match /^Z[A-Z0-9]+$/.`);
    }
    if (typeof evaluateTargetHealth !== 'boolean') {
      throw new Error('PRODUCT_PUBLIC_INGRESS_INVALID: publicIngress.dns.evaluateTargetHealth must be a boolean.');
    }
    if (mode === 'gateway') {
      const lb = publicGateway?.loadBalancer;
      if (!lb) {
        throw new Error(
          'PRODUCT_PUBLIC_INGRESS_INVALID: publicIngress.dns with mode "gateway" requires the platform public Gateway to publish loadBalancer.dnsName and loadBalancer.hostedZoneId (configure envoyGateway.loadBalancers for gateway "public").',
        );
      }
      return {
        hostedZoneId,
        evaluateTargetHealth,
        aliasDomainName: lb.dnsName,
        aliasHostedZoneId: lb.hostedZoneId,
      };
    }
    const aliasHostedZoneId = albAliasHostedZoneIdForRegion(context.region);
    if (!aliasHostedZoneId) {
      throw new Error(`PRODUCT_PUBLIC_INGRESS_INVALID: no AWS ALB canonical Route 53 hosted zone ID is registered for region "${context.region}".`);
    }
    return {
      hostedZoneId,
      evaluateTargetHealth,
      aliasHostedZoneId,
    };
  })();
  return {
    mode,
    ...(mode === 'gateway' && publicGateway
      ? {
          gatewayNamespace: publicGateway.namespace,
          ...(publicGateway.tlsEnabled === true ? { gatewaySectionName: 'https' } : {}),
        }
      : {}),
    hosts,
    certificateArn: input.certificateArn,
    scheme,
    ingressClassName,
    serviceName,
    servicePort,
    targetPort,
    healthCheckPath,
    sslRedirect,
    ...(subnets ? { subnets } : {}),
    ...(loadBalancerName ? { loadBalancerName } : {}),
    vpcCidrs,
    podSelectorLabels,
    ...(routes ? { routes } : {}),
    ...(identityIssuer !== undefined ? { identityIssuer } : {}),
    ...(dns ? { dns } : {}),
  };
}

function validateDisruptionBudgetValue(value: unknown, workload: string, field: string): number | string {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value;
  if (typeof value === 'string' && /^(?:100|[1-9]?\d)%$/u.test(value)) return value;
  throw new Error(
    `PRODUCT_RESILIENCE_INVALID: podDisruptionBudgets entry "${workload}" ${field} (${JSON.stringify(value)}) must be a non-negative integer or percentage string.`,
  );
}

function compiledPodDisruptionBudgetSelector(
  pdb: ApplicationEksProductCompiledPodDisruptionBudget,
): LabelSelector | undefined {
  if (pdb.selector !== undefined) return pdb.selector;
  if (pdb.selectorLabels !== undefined) return { matchLabels: pdb.selectorLabels };
  return undefined;
}

function validateProductResilience(
  resilience: ApplicationEksProductResilienceSpec | undefined,
  stableTaint: { readonly key: string; readonly value: string },
  context: ApplicationEksProductPlanContext = {},
): ApplicationEksProductBindings['resilience'] | undefined {
  if (resilience === undefined) return undefined;
  const preferStableInput = resilience.preferStable;
  const pdbInput = resilience.podDisruptionBudgets;
  const preferStable = preferStableInput && (preferStableInput.workloads?.length || preferStableInput.identity === true)
    ? (() => {
        const workloads = preferStableInput.workloads ?? [];
        const seen = new Set<string>();
        for (const workload of workloads) {
          if (typeof workload !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(workload)) {
            throw new Error(`PRODUCT_RESILIENCE_INVALID: preferStable workload "${String(workload)}" must be a lowercase DNS label.`);
          }
          if (seen.has(workload)) {
            throw new Error(`PRODUCT_RESILIENCE_INVALID: duplicate preferStable workload "${workload}".`);
          }
          seen.add(workload);
        }
        return {
          ...(workloads.length > 0 ? { workloads: [...workloads] } : {}),
          ...(preferStableInput.identity !== undefined ? { identity: preferStableInput.identity } : {}),
          toleration: {
            key: stableTaint.key,
            operator: 'Equal' as const,
            value: stableTaint.value,
            effect: 'NoSchedule' as const,
          },
          nodeAffinity: {
            key: stableTaint.key,
            value: stableTaint.value,
            weight: 100 as const,
          },
          topologySpreadConstraints: [
            {
              topologyKey: 'kubernetes.io/hostname' as const,
              maxSkew: 1 as const,
              whenUnsatisfiable: 'ScheduleAnyway' as const,
            },
          ],
        };
      })()
    : undefined;
  const podDisruptionBudgets = pdbInput?.length
    ? (() => {
        const seen = new Set<string>();
        const seenResourceIds = new Map<string, string>();
        const declaredSelectors: { readonly workload: string; readonly selectorLabels: Readonly<Record<string, string>> }[] = [];
        const compiledPdbs = context.compiledPodDisruptionBudgets ?? [];
        const deploymentPodLabels = context.compiledDeploymentPodLabels ?? [];
        return pdbInput.map((entry) => {
          if (typeof entry.workload !== 'string' || !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(entry.workload)) {
            throw new Error(`PRODUCT_RESILIENCE_INVALID: podDisruptionBudgets workload "${String(entry.workload)}" must be a lowercase DNS label.`);
          }
          if (seen.has(entry.workload)) {
            throw new Error(`PRODUCT_RESILIENCE_INVALID: duplicate podDisruptionBudgets workload "${entry.workload}".`);
          }
          const resourceId = entry.workload.replace(/[^a-zA-Z0-9]+/gu, '');
          const owner = seenResourceIds.get(resourceId);
          if (owner !== undefined) {
            throw new Error(`PRODUCT_RESILIENCE_INVALID: podDisruptionBudgets workload "${entry.workload}" collides with "${owner}" on normalized resource id "${resourceId}".`);
          }
          seen.add(entry.workload);
          seenResourceIds.set(resourceId, entry.workload);
          const hasMin = entry.minAvailable !== undefined;
          const hasMax = entry.maxUnavailable !== undefined;
          if (hasMin === hasMax) {
            throw new Error(`PRODUCT_RESILIENCE_INVALID: podDisruptionBudgets entry "${entry.workload}" must specify exactly one of minAvailable or maxUnavailable.`);
          }
          const selectorLabels = entry.selectorLabels === undefined
            ? undefined
            : (() => {
                const pairs = Object.entries(entry.selectorLabels);
                if (pairs.length === 0 || !pairs.every(([k, v]) => k.length > 0 && typeof v === 'string' && v.length > 0)) {
                  throw new Error(`PRODUCT_RESILIENCE_INVALID: podDisruptionBudgets entry "${entry.workload}" selectorLabels must contain non-empty string pairs.`);
                }
                return Object.fromEntries(pairs);
              })();
          const effectiveSelector = selectorLabels ?? { 'app.kubernetes.io/name': entry.workload };
          const effectiveLabelSelector: LabelSelector = { matchLabels: effectiveSelector };
          for (const previousEntry of declaredSelectors) {
            if (kubernetesLabelSelectorsOverlapForWorkloads(effectiveLabelSelector, { matchLabels: previousEntry.selectorLabels }, deploymentPodLabels)) {
              throw new Error(
                `PRODUCT_RESILIENCE_DUPLICATE_PDB: podDisruptionBudgets entry "${entry.workload}" selector ${JSON.stringify(effectiveSelector)} overlaps declared entry "${previousEntry.workload}" selector ${JSON.stringify(previousEntry.selectorLabels)}. Kubernetes Eviction API does not support multiple PodDisruptionBudgets matching the same pod.`,
              );
            }
          }
          for (const compiledPdb of compiledPdbs) {
            const compiledSelector = compiledPodDisruptionBudgetSelector(compiledPdb);
            if (compiledSelector !== undefined && kubernetesLabelSelectorsOverlapForWorkloads(effectiveLabelSelector, compiledSelector, deploymentPodLabels)) {
              const displaySelector = compiledPdb.selector ?? compiledPdb.selectorLabels;
              throw new Error(
                `PRODUCT_RESILIENCE_DUPLICATE_PDB: podDisruptionBudgets entry "${entry.workload}" selector ${JSON.stringify(effectiveSelector)} overlaps compiler-emitted PodDisruptionBudget "${compiledPdb.name}" selector ${JSON.stringify(displaySelector)}. The compiler already emits a PodDisruptionBudget for multi-replica workloads, and Kubernetes Eviction API does not support multiple PodDisruptionBudgets matching the same pod.`,
              );
            }
          }
          declaredSelectors.push({ workload: entry.workload, selectorLabels: effectiveSelector });
          return {
            workload: entry.workload,
            ...(hasMin ? { minAvailable: validateDisruptionBudgetValue(entry.minAvailable, entry.workload, 'minAvailable') } : {}),
            ...(hasMax ? { maxUnavailable: validateDisruptionBudgetValue(entry.maxUnavailable, entry.workload, 'maxUnavailable') } : {}),
            ...(selectorLabels ? { selectorLabels } : {}),
          };
        });
      })()
    : undefined;
  if (!preferStable && !podDisruptionBudgets) return undefined;
  return {
    ...(preferStable ? { preferStable } : {}),
    ...(podDisruptionBudgets ? { podDisruptionBudgets } : {}),
  };
}

function validateProductBookkeepingRetention(
  retention: ApplicationEksProductSpec['bookkeepingRetention'],
): ApplicationEksProductBindings['bookkeepingRetention'] {
  if (retention === undefined) return undefined;
  if (!retention || typeof retention !== 'object' || Array.isArray(retention)) {
    throw new Error('PRODUCT_BOOKKEEPING_RETENTION_INVALID: bookkeepingRetention must be an object.');
  }
  for (const key of Object.keys(retention)) {
    if (key !== 'replayWindowSeconds' && key !== 'publicStreamWindowSeconds') {
      throw new Error(`PRODUCT_BOOKKEEPING_RETENTION_INVALID: unknown field ${JSON.stringify(key)}.`);
    }
  }
  const validateWindow = (field: 'replayWindowSeconds' | 'publicStreamWindowSeconds', value: unknown): number | undefined => {
    if (value === undefined) return undefined;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 3_600 || value > 31_536_000) {
      throw new Error(`PRODUCT_BOOKKEEPING_RETENTION_INVALID: bookkeepingRetention.${field} must be a safe integer between 3600 and 31536000; got ${String(value)}.`);
    }
    return value;
  };
  const replayWindowSeconds = validateWindow('replayWindowSeconds', retention.replayWindowSeconds);
  const publicStreamWindowSeconds = validateWindow('publicStreamWindowSeconds', retention.publicStreamWindowSeconds);
  if (replayWindowSeconds === undefined && publicStreamWindowSeconds === undefined) return undefined;
  return {
    ...(replayWindowSeconds === undefined ? {} : { replayWindowSeconds }),
    ...(publicStreamWindowSeconds === undefined ? {} : { publicStreamWindowSeconds }),
  };
}

function validateProductWorkflowRetention(
  retention: ApplicationEksProductSpec['workflowRetention'],
): ApplicationEksProductBindings['workflowRetention'] {
  if (retention === undefined) return undefined;
  if (!retention || typeof retention !== 'object' || Array.isArray(retention)) {
    throw new Error('PRODUCT_WORKFLOW_RETENTION_INVALID: workflowRetention must be an object.');
  }
  for (const key of Object.keys(retention)) {
    if (key !== 'workflowRetentionSeconds' && key !== 'idempotencyRetentionSeconds') {
      throw new Error(`PRODUCT_WORKFLOW_RETENTION_INVALID: unknown field ${JSON.stringify(key)}.`);
    }
  }
  const validateWindow = (field: 'workflowRetentionSeconds' | 'idempotencyRetentionSeconds', value: unknown): number | undefined => {
    if (value === undefined) return undefined;
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 60 || value > 31_536_000) {
      throw new Error(`PRODUCT_WORKFLOW_RETENTION_INVALID: workflowRetention.${field} must be a safe integer between 60 and 31536000; got ${String(value)}.`);
    }
    return value;
  };
  const workflowRetentionSeconds = validateWindow('workflowRetentionSeconds', retention.workflowRetentionSeconds);
  const idempotencyRetentionSeconds = validateWindow('idempotencyRetentionSeconds', retention.idempotencyRetentionSeconds);
  if (workflowRetentionSeconds === undefined && idempotencyRetentionSeconds === undefined) return undefined;
  return {
    ...(workflowRetentionSeconds === undefined ? {} : { workflowRetentionSeconds }),
    ...(idempotencyRetentionSeconds === undefined ? {} : { idempotencyRetentionSeconds }),
  };
}

function validateProductWorkflowShards(
  shards: ApplicationEksProductSpec['workflowShards'],
): ApplicationEksProductBindings['workflowShards'] {
  if (shards === undefined || shards === 0) return undefined;
  if (typeof shards !== 'number' || !Number.isSafeInteger(shards) || shards < 1 || shards > 100) {
    throw new Error(`PRODUCT_WORKFLOW_SHARDS_INVALID: workflowShards must be 0 (disabled) or a safe integer between 1 and 100; got ${String(shards)}.`);
  }
  return shards;
}

function validateProductRivetEventLogOptions(
  eventLog: ApplicationEksProductSpec['eventLog'],
): { readonly shards?: number; readonly lanes?: readonly string[]; readonly drainLegacyStream?: boolean; readonly retentionSeconds?: number } {
  if (eventLog === undefined) return {};
  if (!eventLog || typeof eventLog !== 'object' || Array.isArray(eventLog)) {
    throw new Error('PRODUCT_EVENT_LOG_INVALID: eventLog must be an object.');
  }
  const { shards, lanes, drainLegacyStream, retentionSeconds } = eventLog;
  if (shards !== undefined && (!Number.isSafeInteger(shards) || shards < 1 || shards > 64)) {
    throw new Error(`PRODUCT_EVENT_LOG_INVALID: eventLog.shards must be a safe integer between 1 and 64; got ${String(shards)}.`);
  }
  let validatedLanes: readonly string[] | undefined;
  if (lanes !== undefined) {
    if (!Array.isArray(lanes) || lanes.length === 0) {
      throw new Error('PRODUCT_EVENT_LOG_INVALID: eventLog.lanes must be a non-empty array when declared.');
    }
    const seen = new Set<string>();
    const normalized: string[] = [];
    for (const lane of lanes) {
      if (typeof lane !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/u.test(lane)) {
        throw new Error(`PRODUCT_EVENT_LOG_INVALID: invalid eventLog.lanes entry ${JSON.stringify(lane)}.`);
      }
      if (seen.has(lane)) {
        throw new Error(`PRODUCT_EVENT_LOG_INVALID: duplicate eventLog.lanes entry ${JSON.stringify(lane)}.`);
      }
      seen.add(lane);
      normalized.push(lane);
    }
    validatedLanes = normalized;
  }
  if (drainLegacyStream !== undefined && typeof drainLegacyStream !== 'boolean') {
    throw new Error('PRODUCT_EVENT_LOG_INVALID: eventLog.drainLegacyStream must be a boolean.');
  }
  if (retentionSeconds !== undefined && (!Number.isSafeInteger(retentionSeconds) || retentionSeconds < 60)) {
    throw new Error(`PRODUCT_EVENT_LOG_INVALID: eventLog.retentionSeconds must be a safe integer >= 60; got ${String(retentionSeconds)}.`);
  }
  return {
    ...(shards !== undefined ? { shards } : {}),
    ...(validatedLanes !== undefined ? { lanes: validatedLanes } : {}),
    ...(drainLegacyStream !== undefined ? { drainLegacyStream } : {}),
    ...(retentionSeconds !== undefined ? { retentionSeconds } : {}),
  };
}

function validateProductPlatformServices(uses: ApplicationEksProductPlatformServices | undefined): ApplicationEksProductPlatformServices {
  if (uses === undefined) return {};
  if (!uses || typeof uses !== 'object' || Array.isArray(uses)) {
    throw new Error('PRODUCT_PLATFORM_SERVICE_INVALID: uses must be an object mapping platform capabilities to explicit provider names.');
  }
  const allowed = new Set(['eventLog', 'actorRuntime', 'workflowEngine', 'jobRuntime']);
  for (const key of Object.keys(uses)) {
    if (key === 'rivet') {
      throw new Error("PRODUCT_PLATFORM_SERVICE_INVALID: uses.rivet was replaced by explicit capability bindings uses.actorRuntime: 'rivet' and uses.eventLog: 'rivet'.");
    }
    if (!allowed.has(key)) {
      throw new Error(`PRODUCT_PLATFORM_SERVICE_INVALID: unknown platform service key ${JSON.stringify(key)} in uses.`);
    }
  }
  const { eventLog, actorRuntime, workflowEngine, jobRuntime } = uses;
  if (eventLog !== undefined && eventLog !== 'jetstream' && eventLog !== 'rivet') {
    throw new Error("PRODUCT_PLATFORM_SERVICE_INVALID: uses.eventLog must be 'jetstream' or 'rivet'.");
  }
  if (actorRuntime !== undefined && actorRuntime !== 'rivet') {
    throw new Error("PRODUCT_PLATFORM_SERVICE_INVALID: uses.actorRuntime must be 'rivet'.");
  }
  if (workflowEngine !== undefined && workflowEngine !== 'hatchet' && workflowEngine !== 'rivet') {
    throw new Error("PRODUCT_PLATFORM_SERVICE_INVALID: uses.workflowEngine must be 'hatchet' or 'rivet'.");
  }
  if (jobRuntime !== undefined && jobRuntime !== 'kubernetes') {
    throw new Error("PRODUCT_PLATFORM_SERVICE_INVALID: uses.jobRuntime must be 'kubernetes'.");
  }
  if (eventLog === 'rivet' && actorRuntime !== 'rivet') {
    throw new Error("PRODUCT_PLATFORM_SERVICE_INVALID: uses.eventLog 'rivet' requires uses.actorRuntime 'rivet' because EventLog.rivet shares the platform Rivet engine.");
  }
  if (workflowEngine === 'rivet' && actorRuntime !== 'rivet') {
    throw new Error("PRODUCT_PLATFORM_SERVICE_INVALID: uses.workflowEngine 'rivet' requires uses.actorRuntime 'rivet' because WorkflowEngine.rivet shares the platform Rivet engine.");
  }
  return {
    ...(eventLog ? { eventLog } : {}),
    ...(actorRuntime ? { actorRuntime } : {}),
    ...(workflowEngine ? { workflowEngine } : {}),
    ...(jobRuntime ? { jobRuntime } : {}),
  };
}

function productIdentity(
  outputs: ApplicationAwsPlatformOutputs,
  spec: ApplicationEksProductSpec,
  identitySchema: string,
  namespace: string,
  hostname: string,
  defaultSecretStore: ApplicationEksProductSecretStore,
) {
  let schema: unknown;
  try { schema = typeof identitySchema === 'string' ? JSON.parse(identitySchema) : undefined; } catch { schema = undefined; }
  if (!schema || typeof schema !== 'object' || Array.isArray(schema)) {
    throw new Error('PRODUCT_IDENTITY_SCHEMA_INVALID: the Ory installation requires a JSON identity schema object.');
  }
  const database = (id: 'kratos' | 'hydra') => {
    const published = outputs.services.postgres.installations?.find(row => row.product === spec.product
      && row.environment === spec.environment && row.id === id);
    if (!published) {
      throw new Error(`PRODUCT_PLATFORM_TENANT_NOT_PUBLISHED: no ${id} installation database for ${spec.product}/${spec.environment}.`);
    }
    if (spec.databases?.some(entry => entry.id === id)) {
      throw new Error(`PRODUCT_IDENTITY_DATABASE_CONFLICT: ${id} belongs to the project's Ory installation.`);
    }
    return { name: `identity-db-${id}`, remoteKey: published.credentialsPath };
  };
  const databases = { kratos: database('kratos'), hydra: database('hydra') };
  const key = (id: string, length: number, field = 'value') => ({
    id, length, field, name: `identity-${id}`, remoteKey: `/${spec.product}/${spec.environment}/identity/${id}`,
  });
  const cookie = key('kratos-cookie', 48);
  const cipher = key('kratos-cipher', 32);
  const system = key('hydra-system', 48);
  const oauthCookie = key('hydra-cookie', 48, 'secretsCookie');
  const issuer = `https://${hostname}`;
  const kratosPrefix = '/__archimancy/ory/kratos';
  const oidcCallbackBasePath = normalizeOidcCallbackBasePath(
    spec.identity?.oidcCallbackBasePath,
    'PRODUCT_IDENTITY_OIDC_INVALID',
  );
  let selfServiceUiPaths: ReturnType<typeof resolveKratosSelfServiceUiPaths> | undefined;
  if (spec.identity?.selfServiceUiPaths !== undefined) {
    try {
      selfServiceUiPaths = resolveKratosSelfServiceUiPaths(spec.identity.selfServiceUiPaths);
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`PRODUCT_IDENTITY_UI_PATH_INVALID: invalid identity selfServiceUiPaths (${detail}).`);
    }
  }
  const oidcProvidersInput = spec.identity?.oidcProviders ?? [];
  assertValidOidcProviders(oidcProvidersInput, 'PRODUCT_IDENTITY_OIDC_INVALID');
  assertOidcTraitsMatchIdentitySchema(identitySchema, oidcProvidersInput);
  const oidcProviders = oidcProvidersInput.map((entry) => {
    const secretName = `identity-oidc-${entry.id}`;
    const remoteKey = entry.secretPath !== undefined
      ? assertValidOidcSecretPath(entry.secretPath, entry.id)
      : `/${spec.product}/${spec.environment}/identity/oidc/${entry.id}`;
    const store = entry.store === undefined
      ? defaultSecretStore
      : assertValidProductSecretStore(entry.store, 'PRODUCT_IDENTITY_OIDC_INVALID', `provider "${entry.id}"`);
    return {
      config: {
        id: entry.id,
        provider: entry.provider,
        ...(entry.label ? { label: entry.label } : {}),
        ...(entry.issuerUrl ? { issuerUrl: entry.issuerUrl } : {}),
        ...(entry.scopes?.length ? { scopes: [...entry.scopes] } : {}),
        secretName,
        ...(entry.mapName !== undefined ? { mapName: entry.mapName } : {}),
        ...(entry.nameTraitKey !== undefined ? { nameTraitKey: entry.nameTraitKey } : {}),
        ...(entry.requireVerifiedEmail !== undefined ? { requireVerifiedEmail: entry.requireVerifiedEmail } : {}),
      },
      remoteKey,
      store,
    };
  });
  const oidcSecrets: {
    readonly id: string;
    readonly name: string;
    readonly store?: ApplicationEksProductSecretStore;
    readonly remoteKey?: string;
    readonly keys?: readonly string[];
    readonly dataEntries?: readonly {
      readonly secretKey: string;
      readonly remoteKey: string;
      readonly property: string;
      readonly store?: ApplicationEksProductSecretStore;
    }[];
    readonly templateData?: Readonly<Record<string, string>>;
    readonly templateMergePolicy?: 'Merge' | 'Replace';
  }[] = oidcProviders.map(({ config, remoteKey, store }) => ({
    id: `identityOidc${oidcSecretResourceSuffix(config.id)}`,
    name: config.secretName,
    store,
    remoteKey,
    keys: ['CLIENT_ID', 'CLIENT_SECRET'],
  }));
  if (oidcProviders.length > 0) {
    const uniqueStores = [...new Set(oidcProviders.map(({ store }) => store))];
    const mixedStores = uniqueStores.length > 1;
    const dataEntries = oidcProviders.flatMap(({ remoteKey, store }, index) => [
      { secretKey: `P${index}_CLIENT_ID`, remoteKey, property: 'CLIENT_ID', ...(mixedStores ? { store } : {}) },
      { secretKey: `P${index}_CLIENT_SECRET`, remoteKey, property: 'CLIENT_SECRET', ...(mixedStores ? { store } : {}) },
    ]);
    // Insert sentinel strings, JSON-serialize, then swap each quoted sentinel for an
    // unquoted ExternalSecrets v2 Go template `toJson` expression so secrets containing
    // quotes, backslashes, or newlines cannot break `providers.json`.
    const templateReplacements: { readonly token: string; readonly expression: string }[] = [];
    const providersTemplate = oidcProviders.map(({ config }, index) => {
      const clientIdToken = `__ARCHIMANCY_OIDC_TEMPLATE_P${index}_CLIENT_ID__`;
      const clientSecretToken = `__ARCHIMANCY_OIDC_TEMPLATE_P${index}_CLIENT_SECRET__`;
      templateReplacements.push(
        { token: JSON.stringify(clientIdToken), expression: `{{ .P${index}_CLIENT_ID | toJson }}` },
        { token: JSON.stringify(clientSecretToken), expression: `{{ .P${index}_CLIENT_SECRET | toJson }}` },
      );
      return buildKratosOidcProviderEntry(config, {
        clientId: clientIdToken,
        clientSecret: clientSecretToken,
      });
    });
    let providersJsonTemplate = JSON.stringify(providersTemplate);
    for (const { token, expression } of templateReplacements) {
      providersJsonTemplate = providersJsonTemplate.replaceAll(token, () => expression);
    }
    oidcSecrets.push({
      id: 'identityOidcProviders',
      name: 'identity-oidc-providers',
      ...(mixedStores ? {} : { store: uniqueStores[0] }),
      dataEntries,
      templateData: { 'providers.json': providersJsonTemplate },
      templateMergePolicy: 'Replace',
    });
  }
  const courier = resolveKratosCourierConfig(spec.identity?.courier, 'PRODUCT_IDENTITY_COURIER_INVALID');
  const courierSecrets: {
    readonly id: string;
    readonly name: string;
    readonly store?: ApplicationEksProductSecretStore;
    readonly remoteKey?: string;
    readonly keys?: readonly string[];
    readonly dataEntries?: readonly {
      readonly secretKey: string;
      readonly remoteKey: string;
      readonly property: string;
      readonly store?: ApplicationEksProductSecretStore;
    }[];
  }[] = [];
  if (courier?.smtp) {
    const smtpSpec = spec.identity?.courier?.smtp;
    const remoteKey = smtpSpec?.secretPath ?? `/${spec.product}/${spec.environment}/identity/courier`;
    const store = smtpSpec?.store === undefined
      ? defaultSecretStore
      : assertValidProductSecretStore(smtpSpec.store, 'PRODUCT_IDENTITY_COURIER_INVALID', 'courier SMTP');
    courierSecrets.push({
      id: 'identityCourierSmtp',
      name: courier.smtp.secretName,
      store,
      remoteKey,
      keys: [courier.smtp.connectionUriKey],
    });
  }
  const flows = {
    recovery: courier?.recoveryEnabled ?? false,
    verification: courier?.verificationEnabled ?? false,
  };
  return {
    databases, keys: [cookie, cipher, system, oauthCookie], oidcSecrets, courierSecrets, kratosPrefix, oidcCallbackBasePath,
    installation: {
      namespace, issuer, identitySchema, kratosPrefix, oidcCallbackBasePath,
      kratosDatabase: databases.kratos.name, hydraDatabase: databases.hydra.name,
      cookieSecret: cookie.name, cipherSecret: cipher.name, systemSecret: system.name, hydraCookie: oauthCookie.name,
      kratosImageTag: localOryKratosImage.slice(localOryKratosImage.indexOf(':') + 1),
      hydraImageTag: localOryHydraImage.slice(localOryHydraImage.indexOf(':') + 1),
      ...(oidcProviders.length > 0 ? { oidcProviders: oidcProviders.map(({ config }) => config) } : {}),
      ...(selfServiceUiPaths !== undefined ? { selfServiceUiPaths } : {}),
      ...(courier !== undefined
        ? {
            courier: {
              recoveryEnabled: courier.recoveryEnabled,
              verificationEnabled: courier.verificationEnabled,
              ...(courier.smtp
                ? {
                    smtp: {
                      secretName: courier.smtp.secretName,
                      connectionUriKey: courier.smtp.connectionUriKey,
                      fromAddress: courier.smtp.fromAddress,
                      ...(courier.smtp.fromName !== undefined ? { fromName: courier.smtp.fromName } : {}),
                    },
                  }
                : {}),
            },
          }
        : {}),
    },
    bindings: {
      issuer,
      kratos: {
        publicUrl: `http://identity-kratos-public.${namespace}.svc.cluster.local:4433`,
        adminUrl: `http://identity-kratos-admin.${namespace}.svc.cluster.local:4434`,
      },
      hydra: {
        publicUrl: issuer,
        adminUrl: `http://identity-hydra-admin.${namespace}.svc.cluster.local:4445`,
      },
      flows,
    },
  };
}

function productServiceAddress(service: ApplicationAwsPlatformOutputs['services']['postgres']): string {
  return `${service.service}.${service.namespace}.svc.cluster.local:${service.port}`;
}

/**
 * One login role per workload and database, as Local issues them: a workload's connections share its role, and a
 * workload whose store still creates its schema at startup keeps the runtime role.
 */
function workloadRoles(
  application: string,
  environment: string,
  connections: readonly ApplicationEksProductWorkloadDatabaseAccess[],
  /** The pooler's cap for the database, when its workload roles connect through it; their limit is then that cap. */
  pooled: number | undefined,
  readEndpoints?: {
    readonly readServiceHost: string | undefined;
    readonly readOnlyServiceHost: string | undefined;
    readonly instances: number | undefined;
    readonly readServicePort: number;
    readonly readPoolerHost: string | undefined;
    readonly readPoolerPort: number | undefined;
    readonly readPoolerCap: number | undefined;
  },
) {
  const roles = new Map<string, {
    readonly workload: string;
    readonly role: string;
    readonly tables: readonly ApplicationLocalWorkloadTableAccess[];
    readonly functions: readonly string[];
    readonly connectionLimit?: number;
    readonly databaseEndpoint?: 'read-service' | 'read-pooler';
    readonly readEndpointMode?: 'r' | 'ro' | 'prefer-ro';
    readonly connectionHost?: string;
    readonly connectionFallbackHost?: string;
    readonly connectionPort?: number;
  }>();
  for (const connection of connections) {
    if (connection.deferredStores.length > 0) continue;
    const workload = applicationLocalConnectionRoleWorkload(connection);
    const role = applicationPostgresWorkloadRoleName(application, environment, workload, connection.implementationId);
    const databaseEndpoint = connection.databaseEndpoint;
    const readEndpointMode = connection.readEndpointMode;
    if (databaseEndpoint !== undefined) {
      if (databaseEndpoint !== 'read-service' && databaseEndpoint !== 'read-pooler') {
        throw new Error(`PRODUCT_DATABASE_ENDPOINT_INVALID: workload ${workload} specifies invalid databaseEndpoint ${JSON.stringify(databaseEndpoint)}.`);
      }
      const hasWriteGrant = connection.tables.some(table => table.access !== 'read');
      const hasPositionerFunction = connection.functions.includes(applicationPostgresModelChangePositionFunction);
      if (hasWriteGrant || hasPositionerFunction) {
        throw new Error(`PRODUCT_DATABASE_READ_ENDPOINT_WRITE_FORBIDDEN: workload ${workload} cannot opt into databaseEndpoint "${databaseEndpoint}" because it holds write/append table grants or mutating function execute grants.`);
      }
    }
    if (readEndpointMode !== undefined) {
      if (readEndpointMode !== 'r' && readEndpointMode !== 'ro' && readEndpointMode !== 'prefer-ro') {
        throw new Error(`PRODUCT_DATABASE_READ_ENDPOINT_MODE_INVALID: workload ${workload} specifies invalid readEndpointMode ${JSON.stringify(readEndpointMode)}.`);
      }
      if (databaseEndpoint !== 'read-service') {
        throw new Error(`PRODUCT_DATABASE_READ_ENDPOINT_MODE_INVALID: workload ${workload} cannot specify readEndpointMode "${readEndpointMode}" unless databaseEndpoint is "read-service".`);
      }
    }
    const held = roles.get(role);
    if (held && JSON.stringify([held.tables, held.functions]) !== JSON.stringify([connection.tables, connection.functions])) {
      throw new Error(`Workload ${workload} declares two different accesses to one database.`);
    }
    if (held && held.databaseEndpoint !== databaseEndpoint) {
      throw new Error(`PRODUCT_DATABASE_ENDPOINT_AMBIGUOUS: workload ${workload} declares conflicting databaseEndpoint values.`);
    }
    if (held && held.readEndpointMode !== readEndpointMode) {
      throw new Error(`PRODUCT_DATABASE_ENDPOINT_AMBIGUOUS: workload ${workload} declares conflicting readEndpointMode values.`);
    }
    let connectionHost: string | undefined;
    let connectionFallbackHost: string | undefined;
    let connectionPort: number | undefined;
    let limit: number;
    if (databaseEndpoint === 'read-service') {
      if (!readEndpoints?.readServiceHost) {
        throw new Error(`PRODUCT_DATABASE_READ_SERVICE_UNAVAILABLE: workload ${workload} requests databaseEndpoint "read-service" but the platform publishes no services.postgres.readService.`);
      }
      if (readEndpointMode === 'ro') {
        if (!readEndpoints.readOnlyServiceHost) {
          throw new Error(`PRODUCT_DATABASE_READ_ONLY_SERVICE_UNAVAILABLE: workload ${workload} requests readEndpointMode "ro" but the platform publishes no services.postgres.readOnlyService.`);
        }
        if (readEndpoints.instances === undefined || readEndpoints.instances < 3) {
          const clusterDescription = readEndpoints.instances === undefined
            ? 'a PostgreSQL cluster with unpublished instance count'
            : `a ${readEndpoints.instances}-instance PostgreSQL cluster`;
          throw new Error(`PRODUCT_DATABASE_READ_ONLY_REQUIRES_THREE_INSTANCES: workload ${workload} requests readEndpointMode "ro" on ${clusterDescription} (requires instances >= 3, or use readEndpointMode "prefer-ro" for automatic fallback to <cluster>-r).`);
        }
        connectionHost = readEndpoints.readOnlyServiceHost;
      } else if (readEndpointMode === 'prefer-ro' && readEndpoints.readOnlyServiceHost) {
        connectionHost = readEndpoints.readOnlyServiceHost;
        connectionFallbackHost = readEndpoints.readServiceHost;
      } else {
        connectionHost = readEndpoints.readServiceHost;
      }
      connectionPort = readEndpoints.readServicePort;
      // Direct CNPG read-service connections bypass PgBouncer, so the role limit is the workload's own ceiling.
      limit = Math.max(held?.connectionLimit ?? 0, connectionCeiling(connection));
    } else if (databaseEndpoint === 'read-pooler') {
      if (!readEndpoints?.readPoolerHost || readEndpoints.readPoolerPort === undefined || readEndpoints.readPoolerCap === undefined) {
        throw new Error(`PRODUCT_DATABASE_READ_POOLER_UNAVAILABLE: workload ${workload} requests databaseEndpoint "read-pooler" but the platform publishes no services.postgres.readPooler (requires instances >= 3).`);
      }
      connectionHost = readEndpoints.readPoolerHost;
      connectionPort = readEndpoints.readPoolerPort;
      limit = readEndpoints.readPoolerCap;
    } else {
      // The role's connections are its workload's: several connections of one workload share its pods' pools.
      limit = pooled ?? Math.max(held?.connectionLimit ?? 0, connectionCeiling(connection));
    }
    roles.set(role, {
      workload,
      role,
      tables: connection.tables,
      functions: connection.functions,
      ...(limit > 0 ? { connectionLimit: limit } : {}),
      ...(databaseEndpoint === undefined ? {} : { databaseEndpoint }),
      ...(readEndpointMode === undefined ? {} : { readEndpointMode }),
      ...(connectionHost === undefined ? {} : { connectionHost }),
      ...(connectionFallbackHost === undefined ? {} : { connectionFallbackHost }),
      ...(connectionPort === undefined ? {} : { connectionPort }),
    });
  }
  return [...roles.values()].sort((left, right) => left.role.localeCompare(right.role));
}

function connectionCeiling(connection: ApplicationEksProductWorkloadDatabaseAccess): number {
  const { connections } = connection;
  if (connections === undefined) return 0;
  if (!Number.isSafeInteger(connections) || connections < 1) {
    throw new Error(`EKS product workload ${connection.workloadIdentity} declares an invalid database connection ceiling ${connections}.`);
  }
  return connections;
}

/**
 * Refuses a plan whose workloads can hold more connections to the shared Postgres server than the product's
 * declared budget: each direct workload login role's limit, the pooler's cap for each pooled database, and each
 * workload on the runtime role.
 */
function assertDatabaseConnectionBudget(
  budget: number | undefined,
  databases: readonly {
    readonly id: string;
    readonly poolerCap?: number | undefined;
    readonly readPoolerCap?: number | undefined;
    readonly workloads: readonly { readonly role: string; readonly connectionLimit?: number; readonly databaseEndpoint?: 'read-service' | 'read-pooler' }[];
  }[],
  runtime: readonly { readonly id: string; readonly workloads: readonly ApplicationEksProductWorkloadDatabaseAccess[] }[],
): void {
  if (budget === undefined) return;
  if (!Number.isSafeInteger(budget) || budget < 1) throw new Error(`EKS product quota.databaseConnections ${budget} must be a positive integer.`);
  const consumers = new Map<string, number>();
  for (const { id, workloads, poolerCap, readPoolerCap } of databases) {
    const rwWorkloads = workloads.filter(workload => workload.databaseEndpoint === undefined);
    const readPoolerWorkloads = workloads.filter(workload => workload.databaseEndpoint === 'read-pooler');
    const directReadWorkloads = workloads.filter(workload => workload.databaseEndpoint === 'read-service');
    // Workload roles behind the pooler share its cap for the database, however many pods and client connections there are.
    if (poolerCap !== undefined) {
      if (rwWorkloads.length > 0) consumers.set(`the pooler (database ${id})`, poolerCap);
    } else {
      for (const { role, connectionLimit } of rwWorkloads) {
        if (connectionLimit === undefined) {
          throw new Error(`PRODUCT_DATABASE_CONNECTION_BUDGET_UNKNOWN: role ${role} on database ${id} declares no connection ceiling, so the plan cannot keep the product within quota.databaseConnections.`);
        }
        consumers.set(`${role} (database ${id})`, connectionLimit);
      }
    }
    if (readPoolerWorkloads.length > 0 && readPoolerCap !== undefined) {
      consumers.set(`the read pooler (database ${id})`, readPoolerCap);
    }
    // Direct `<cluster>-r` workloads are NOT multiplied by pooler instances and always count individually.
    for (const { role, connectionLimit } of directReadWorkloads) {
      if (connectionLimit === undefined) {
        throw new Error(`PRODUCT_DATABASE_CONNECTION_BUDGET_UNKNOWN: role ${role} on database ${id} declares no connection ceiling, so the plan cannot keep the product within quota.databaseConnections.`);
      }
      consumers.set(`${role} direct read (database ${id})`, connectionLimit);
    }
  }
  for (const { id, workloads } of runtime) {
    for (const connection of workloads) {
      if (connection.deferredStores.length === 0) continue;
      const ceiling = connectionCeiling(connection);
      if (ceiling === 0) {
        throw new Error(`PRODUCT_DATABASE_CONNECTION_BUDGET_UNKNOWN: workload ${connection.workloadIdentity} on database ${id}'s runtime role declares no connection ceiling, so the plan cannot keep the product within quota.databaseConnections.`);
      }
      const key = `${connection.workloadIdentity} on the runtime role (database ${id})`;
      consumers.set(key, Math.max(consumers.get(key) ?? 0, ceiling));
    }
  }
  const total = [...consumers.values()].reduce((sum, value) => sum + value, 0);
  if (total <= budget) return;
  const largest = [...consumers].sort(([leftName, left], [rightName, right]) => right - left || leftName.localeCompare(rightName)).slice(0, 5)
    .map(([name, value]) => `${name} ${value}`).join(', ');
  throw new Error(`PRODUCT_DATABASE_CONNECTION_BUDGET_EXCEEDED: the product's workloads can hold ${total} database connections, over quota.databaseConnections ${budget}. Largest: ${largest}.`);
}

function reservedDatabase(id: string): never {
  throw new Error(`EKS product database id ${id} is reserved: the platform keeps the product's role credentials under postgres/roles/.`);
}

function assertLabel(value: string, field: string): void {
  if (!/^[a-z][a-z0-9-]{0,30}$/u.test(value) || value.endsWith('-')) throw new Error(`EKS product ${field} ${value} must be a short lowercase DNS label.`);
}

/**
 * A product's EKS deployment definition, the default export of the module its package.json names as
 * `archimancy.product`: each profile maps to the product spec deployed onto a shared platform.
 */
export interface ApplicationEksProductDefinition {
  readonly apiVersion: 'archimancy.eksProductDefinition/v1alpha1';
  readonly profiles: Readonly<Record<string, ApplicationEksProductSpec>>;
}

/** The product spec one profile of a product definition selects. */
/** The namespace the product plan's tenant composition creates and owns. */
export function applicationEksProductTenantNamespace(plan: ApplicationAwsDeploymentPlan): string {
  const spec = plan.resources.find(resource => resource.id === 'product.tenant')?.configuration.spec;
  const namespace = spec && typeof spec === 'object' && !Array.isArray(spec) ? Reflect.get(spec, 'namespace') : undefined;
  if (typeof namespace !== 'string' || !namespace) throw new Error('PRODUCT_TENANT_NAMESPACE_MISSING: the product plan declares no tenant namespace.');
  return namespace;
}

/**
 * Projects prefix-scoped S3 bucket lifecycle expiration rules from every
 * `ApplicationObjectStoreNode` in an authored application graph that declares
 * `retention: { expireAfterDays }`.
 */
export function applicationObjectStoreLifecycleRules(
  graph: ApplicationGraph,
  options: { readonly prefix?: string; readonly abortIncompleteMultipartUploadDays?: number } = {},
): readonly ApplicationAwsS3BucketLifecycleRule[] {
  const normalizedPrefix = options.prefix?.replace(/^\/+|\/+$/gu, '') ?? '';
  const stores = graph.nodes
    .filter((node): node is ApplicationObjectStoreNode & { readonly retention: { readonly expireAfterDays: number } } =>
      node.kind === 'objectStore' && node.retention?.expireAfterDays !== undefined)
    .sort((left, right) => left.name.localeCompare(right.name));
  return stores.map((store) => {
    const storePrefix = `${[normalizedPrefix, store.name].filter(Boolean).join('/')}/`;
    const id = `archimancy-expire-${storePrefix.replace(/\/$/u, '').replace(/[^a-zA-Z0-9._-]+/gu, '-')}`;
    return {
      id,
      prefix: storePrefix,
      expireAfterDays: store.retention.expireAfterDays,
      ...(options.abortIncompleteMultipartUploadDays === undefined
        ? {}
        : { abortIncompleteMultipartUploadDays: options.abortIncompleteMultipartUploadDays }),
    };
  });
}

export function selectApplicationEksProductProfile(definition: unknown, profile: string): ApplicationEksProductSpec {
  if (!definition || typeof definition !== 'object' || Reflect.get(definition, 'apiVersion') !== 'archimancy.eksProductDefinition/v1alpha1') {
    throw new Error('PRODUCT_DEFINITION_INVALID: the product module must export an archimancy.eksProductDefinition/v1alpha1 definition as its default export.');
  }
  const profiles = Reflect.get(definition, 'profiles');
  const spec = profiles && typeof profiles === 'object' && Object.hasOwn(profiles, profile) ? Reflect.get(profiles, profile) : undefined;
  if (!spec || typeof spec !== 'object') {
    const known = profiles && typeof profiles === 'object' ? Object.keys(profiles).sort().join(', ') : '';
    throw new Error(`PROFILE_NOT_SELECTED: the product definition has no profile ${profile} (profiles: ${known || '<none>'}).`);
  }
  // typecast: compileApplicationEksProductPlan validates every field it reads.
  return spec as ApplicationEksProductSpec;
}

/**
 * Assigns each workload database connection of the product's compile to the product database it binds: the one
 * whose connection Secret the selected database implementation names. With one product database, every connection
 * binds it. Connections to a database the product does not declare are refused.
 */
export function applicationEksProductWorkloadDatabases(
  spec: ApplicationEksProductSpec,
  connections: readonly ApplicationEksProductWorkloadDatabaseAccess[],
  implementationConfiguration: (implementationId: string) => unknown,
): ApplicationEksProductSpec {
  const declared = spec.databases ?? [];
  if (connections.length === 0) return spec;
  const secretOf = (id: string) => `${spec.product}-db-${id}`;
  const names = (value: unknown): readonly string[] => typeof value === 'string' ? [value]
    : Array.isArray(value) ? value.flatMap(names) : value && typeof value === 'object' ? Object.values(value).flatMap(names) : [];
  const databaseOf = new Map<string, string>();
  for (const implementationId of new Set(connections.map((connection) => connection.implementationId))) {
    const strings = new Set(names(implementationConfiguration(implementationId)));
    const matches = declared.filter(({ id }) => strings.has(secretOf(id)));
    const [only] = declared;
    const id = matches.length === 1 ? matches[0]?.id : matches.length === 0 && declared.length === 1 ? only?.id : undefined;
    if (!id) {
      throw new Error(`PRODUCT_DATABASE_BINDING_UNRESOLVED: database implementation ${implementationId} names ${matches.length === 0 ? 'none' : 'several'} of the product's database connection Secrets (${declared.map(({ id: declaredId }) => secretOf(declaredId)).join(', ') || 'no databases declared'}).`);
    }
    databaseOf.set(implementationId, id);
  }
  return {
    ...spec,
    databases: declared.map((database) => ({ ...database, workloads: connections.filter(({ implementationId }) => databaseOf.get(implementationId) === database.id) })),
  };
}
