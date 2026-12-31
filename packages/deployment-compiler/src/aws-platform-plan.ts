import {
  type ApplicationAwsDeploymentPlan,
  type ApplicationAwsLifecycleTier,
  type ApplicationAwsPlanResource,
  type ApplicationAwsS3BucketLifecycleRule,
  type ApplicationAwsService,
  type ApplicationDeploymentPosture,
  applicationParameterDocumentPartsPath,
  applicationPostgresProvisionerRoleName,
  applicationPostgresRoleNames,
  defaultApplicationPlatformPosture,
  isApplicationAwsS3BucketLifecycleRule,
  isApplicationDeploymentPosture,
  type DeploymentJsonObject,
  type DeploymentJsonValue,
  localRivetEngineImage,
  normalizeApplicationAwsDeploymentPlan,
  sha256Hex,
  validateApplicationAwsDeploymentPlan,
} from '@archimancy/deployment-contract';
import { type ApplicationAwsPlatformCloudWatch, applicationAwsPlatformAccessLogs, applicationAwsPlatformCloudWatchAddon } from './aws-platform-cloudwatch.js';
import { awsEmptyRuntimeAccessPlan, awsPlanEdges } from './aws-plan-helpers.js';
import { parseApplicationKubernetesQuantity } from './consumer-plan-checks.js';
import { applicationRetainedSecretInventory } from './generated-secret-retention.js';
import { addApplicationAwsSesDomainIdentity } from './aws-email-plan.js';
import {
  type ApplicationPostgresReadPoolerInput,
  applicationPostgresDirectConnectionsPerDatabase,
  applicationPostgresInstallationConnectionLimit,
  applicationPostgresPoolerSizing,
} from './aws-platform-postgres-pooler.js';

/**
 * Where a platform's Alchemy state lives: an account-regional S3 bucket that
 * Alchemy's S3 state store creates (versioned, encrypted) on the first apply.
 * It sits outside the graph it stores, so a destroy never deletes it.
 */
export interface ApplicationAwsPlatformStateLocation {
  readonly bucket: string;
  readonly prefix: string;
}

export function applicationAwsPlatformStateLocation(plan: Pick<ApplicationAwsDeploymentPlan, 'application' | 'accountId' | 'region'>): ApplicationAwsPlatformStateLocation {
  if (!plan.accountId) throw new Error('An AWS platform plan must name its account.');
  // Account-regional bucket names follow `<prefix>-<accountId>-<region>-an`.
  const bucket = `${plan.application}-alchemy-state-${plan.accountId}-${plan.region}-an`;
  if (bucket.length > 63) throw new Error(`Platform state bucket ${bucket} is longer than 63 characters; shorten the platform name.`);
  return { bucket, prefix: 'archimancy' };
}

/**
 * A Gateway API `TLS` `Passthrough` listener attached to one shared Envoy Gateway.
 *
 * - `gateway: 'public'` (default) exposes custom passthrough ports automatically
 *   via Envoy's `LoadBalancer` Service and defaults `allowedNamespaces` to `'All'`
 *   so split-horizon product namespaces can attach `TLSRoute` resources without
 *   altering their `archimancy.com/gateway` HTTPRoute label.
 * - `gateway: 'internal'` defaults `allowedNamespaces` to `'Selector'`. When the
 *   platform manages an internal NLB (`loadBalancers` targeting `'internal'`),
 *   non-443 passthrough listeners are refused because the platform-managed NLB
 *   only forwards TCP 443; target `gateway: 'public'` or manage external NLB
 *   forwarding separately.
 */
export interface ApplicationAwsPlatformTlsPassthroughListener {
  /** Target shared Gateway (`'public'` by default). */
  readonly gateway?: 'internal' | 'public';
  /** Unique lowercase DNS-label listener name (must not be `'http'` or `'https'`). */
  readonly name: string;
  /** TCP listener port (`1..65535`, must not be `80` or `443` or duplicate another listener on the same gateway). */
  readonly port: number;
  /** Optional SNI hostname restricting which `TLSRoute` hostnames may attach. */
  readonly hostname?: string;
  /** Namespace admission policy for `TLSRoute` attachment (defaults to `'All'` on `'public'` and `'Selector'` on `'internal'`). */
  readonly allowedNamespaces?: 'All' | 'Same' | 'Selector';
}

export interface ApplicationAwsPlatformGatewayLoadBalancerListener {
  /** Unique lowercase DNS-label listener name (e.g. `'http'`, `'https'`, `'broker-tls'`). */
  readonly name: string;
  /** NLB TCP listener port (`1..65535`). */
  readonly port: number;
  /** Target port on the Envoy pods (`1..65535`). */
  readonly targetPort: number;
  /** Enables PROXY protocol v2 on the target group (`proxy_protocol_v2.enabled=true`). */
  readonly proxyProtocolV2?: boolean;
  /** Kubernetes Service port referenced by `TargetGroupBinding` (defaults to `port`). */
  readonly servicePort?: number;
  /** Optional IPv4 CIDR allowed on the NLB security group listener rule. */
  readonly ingressCidr?: string;
}

export interface ApplicationAwsPlatformGatewayLoadBalancer {
  /** Target shared Gateway (`'internal'` or `'public'`). */
  readonly gateway: 'internal' | 'public';
  /** `'internal'` is accepted only for the `internal` Gateway; `'internet-facing'` is accepted only for `public`. */
  readonly scheme: 'internal' | 'internet-facing';
  readonly type: 'network';
  /**
   * Enables cross-zone load balancing (`load_balancing.cross_zone.enabled=true`)
   * so private VPC callers (such as CloudFront VPC Origins) in any AZ can reach
   * gateway pods cleanly.
   */
  readonly crossZoneLoadBalancing?: boolean;
  /**
   * Optional additional security group IDs (`sg-...`) permitted to reach the
   * gateway listener port(s) inline on the NLB security group (for example,
   * AWS's VPC-managed `CloudFront-VPCOrigins-Service-SG`).
   */
  readonly additionalIngressSecurityGroupIds?: readonly string[];
  /**
   * Optional multi-port TCP listeners for this NLB. When omitted, a single TCP
   * listener on port `443` forwards to the gateway Service's `targetPort`.
   */
  readonly listeners?: readonly ApplicationAwsPlatformGatewayLoadBalancerListener[];
}

/** A cert-manager TLS `Certificate` terminated on the shared `public` Gateway's HTTPS listener. */
export interface ApplicationAwsPlatformPublicGatewayTlsCertificate {
  /** Kubernetes Secret name storing the issued TLS certificate (lowercase DNS label). */
  readonly secretName: string;
  /** DNS names (including wildcards like `'*.edge.example.org'`) requested on the Certificate. */
  readonly dnsNames: readonly string[];
  /** Existing `ClusterIssuer` name issuing this Certificate. */
  readonly issuer: string;
}

/** Optional dedicated `EnvoyProxy` settings attached to a single shared Gateway. */
export interface ApplicationAwsPlatformEnvoyProxyConfig {
  /** Optional Envoy proxy `Service` type override (defaults to `'ClusterIP'`). */
  readonly serviceType?: 'ClusterIP' | 'LoadBalancer';
  /** Optional Envoy proxy Deployment replica count override (`>= 1`). */
  readonly replicas?: number;
  /** Optional Envoy proxy container resource requests and limits override. */
  readonly resources?: ApplicationAwsPlatformContainerResources;
  /** When `true`, emits a `ClientTrafficPolicy` enabling PROXY protocol v2 parsing. */
  readonly enableProxyProtocol?: boolean;
  /** Optional Gateway listener names targeted by the `ClientTrafficPolicy` (avoids enabling on raw TCP passthrough ports). */
  readonly proxyProtocolListeners?: readonly string[];
}

/** A tenant-bound custom DNS hostname rule authorized for `HTTPRoute` attachment on the `public` Gateway. */
export interface ApplicationAwsPlatformPublicGatewayHostnameRule {
  /** Namespace product label value authorized to claim these hostnames. */
  readonly product: string;
  /** Namespace environment label value authorized to claim these hostnames. */
  readonly environment: string;
  /** Exact lowercase non-wildcard DNS hostnames authorized for public `HTTPRoute` attachment. */
  readonly hostnames: readonly string[];
}

/** HTTP external authorization backend for an Envoy Gateway `SecurityPolicy`. */
export interface ApplicationAwsPlatformGatewayExtAuthHttp {
  /** Kubernetes Service name serving the HTTP external authorization endpoint. */
  readonly serviceName: string;
  /** Optional Kubernetes namespace owning `serviceName` (defaults to the platform gateway namespace). */
  readonly namespace?: string;
  /** TCP port on `serviceName` (`1..65535`). */
  readonly port: number;
  /** Optional request path prefix forwarded to the HTTP external authorization backend (must start with `'/'`). */
  readonly path?: string;
  /** Optional response header names copied from external authorization responses to the upstream backend. */
  readonly headersToBackend?: readonly string[];
}

/** Generic Envoy Gateway `SecurityPolicy` external authorization (`spec.extAuth`) configuration. */
export interface ApplicationAwsPlatformGatewayExtAuth {
  /** HTTP external authorization backend configuration. */
  readonly http: ApplicationAwsPlatformGatewayExtAuthHttp;
  /** Optional request header names copied from client requests to the external authorization backend (`spec.extAuth.headersToExtAuth`). */
  readonly headersToExtAuth?: readonly string[];
  /** When `true`, allow requests through if the extAuth backend is unavailable (defaults to `false`, fail-closed). */
  readonly failOpen?: boolean;
  /**
   * Optional Gateway listener `sectionName` values targeted by the `SecurityPolicy`.
   * Must name HTTP/HTTPS listeners on the `public` Gateway (never `TLSRoute` passthrough listeners).
   * When omitted, auto-scopes to `['https']` when `httpRedirect: true` (with TLS), or to
   * HTTP/HTTPS listeners only when `tlsPassthroughListeners` are configured.
   */
  readonly listeners?: readonly string[];
}

/** X-Forwarded-For client IP detection configuration for an Envoy Gateway `ClientTrafficPolicy`. */
export interface ApplicationAwsPlatformGatewayClientIpDetection {
  /** Configures Envoy Gateway `spec.clientIPDetection.xForwardedFor` trusted upstream proxy CIDRs. */
  readonly xForwardedFor: {
    /** Non-empty list of valid IPv4/IPv6 CIDR blocks (rejecting `/0`, `::/0`–`::/96`, and `::ffff:0:0/96`). */
    readonly trustedCidrs: readonly string[];
  };
}

/** Structured configuration for the shared `public` Envoy Gateway. */
export interface ApplicationAwsPlatformPublicGateway {
  /** Enables the shared `public` Gateway even on `split-horizon`-only platforms (defaults to `true` when object is given). */
  readonly enabled?: boolean;
  /** TLS certificates terminated on the `public` Gateway's `https` (443) listener. */
  readonly tlsCertificates?: readonly ApplicationAwsPlatformPublicGatewayTlsCertificate[];
  /** When `true` (requires `tlsCertificates`), redirects HTTP `80` requests to `https` with status `301` and limits port `80` routes to the gateway namespace. */
  readonly httpRedirect?: boolean;
  /** Optional dedicated `EnvoyProxy` configuration attached via `Gateway.spec.infrastructure.parametersRef`. */
  readonly envoyProxy?: ApplicationAwsPlatformEnvoyProxyConfig;
  /** Optional Envoy Gateway `ClientTrafficPolicy` (`spec.clientIPDetection`) scoped to HTTP/HTTPS listeners on the `public` Gateway. */
  readonly clientIpDetection?: ApplicationAwsPlatformGatewayClientIpDetection;
  /** Optional Envoy Gateway `SecurityPolicy` (`spec.extAuth`) scoped to HTTP/HTTPS listeners on the `public` Gateway. */
  readonly extAuth?: ApplicationAwsPlatformGatewayExtAuth;
  /** When `true`, allows `TLSRoute` resources in namespaces labeled for `internal` to attach to the `public` Gateway. */
  readonly allowCrossGatewayTlsRoute?: boolean;
  /** Optional tenant-bound custom DNS hostnames authorized for `HTTPRoute` attachment on the `public` Gateway. */
  readonly allowedPublicHostnames?: readonly ApplicationAwsPlatformPublicGatewayHostnameRule[];
}

/**
 * A shared Kubernetes platform on AWS that can be destroyed and recreated.
 *
 * The retained tier holds durable state and stable identities (buckets,
 * registries, the encryption key, environment DNS zones, retained secrets and
 * an anchor VPC that keeps private zones associated). The disposable tier holds
 * everything that runs: the workload network, NAT instance, EKS cluster, its
 * stable node group and add-ons, and the AWS side of Karpenter. An ordinary
 * destroy deletes only the disposable tier.
 */
export interface ApplicationAwsPlatformSpec {
  /** Platform application name; a lowercase DNS label. */
  readonly name: string;
  /**
   * The AWS account the plan is for. An apply, destroy or status first asks
   * STS which account `awsProfile`'s credentials belong to, and refuses with
   * `PLATFORM_AWS_ACCOUNT_MISMATCH` before any change if it is another one.
   */
  readonly accountId: string;
  /**
   * The AWS CLI profile (in the shared config files) whose credentials apply,
   * destroy and status use, loaded the way the AWS SDK loads a named profile.
   * It is local configuration, so it is not part of the plan or its digest.
   */
  readonly awsProfile?: string;
  readonly region: string;
  /** At least two, normally three, availability zones of `region`. */
  readonly availabilityZones: readonly string[];
  /**
   * Operational posture (`cost` vs `availability`). Defaults to `cost` when every
   * declared environment is `dev`/`staging` and `availability` when any production
   * environment is declared.
   */
  readonly posture?: ApplicationDeploymentPosture;
  /**
   * The parent DNS name the environment zones are delegated from. It is
   * protected: no resource or IAM statement in the plan may write it.
   */
  readonly parentDomain: string;
  /** One delegated zone `<name>.<parentDomain>` per environment. */
  readonly environments: readonly ApplicationAwsPlatformEnvironment[];
  readonly network: {
    /** Workload VPC CIDR (/16). Three public and three private /20 subnets are carved from it. */
    readonly cidrBlock: string;
    /** CIDR of the resource-free anchor VPC that keeps private zones associated. */
    readonly anchorCidrBlock: string;
    readonly nat: ApplicationAwsPlatformNatInstance;
  };
  readonly cluster: ApplicationAwsPlatformCluster;
  readonly karpenter?: {
    readonly namespace?: string;
    readonly serviceAccount?: string;
  };
  /** Retained S3 buckets, for example backups and product object storage. */
  readonly buckets: readonly ApplicationAwsPlatformBucket[];
  /** Retained AWS S3 Tables buckets for columnar Apache Iceberg lakehouse tables. */
  readonly tableBuckets?: readonly ApplicationAwsPlatformTableBucket[];
  /** Retained ECR repositories, named `<project>/<artifact>`. */
  readonly repositories: readonly string[];
  /** Optional ECR lifecycle policy overrides applied to every retained repository. */
  readonly ecrLifecyclePolicy?: {
    /** Maximum number of protected `live-*` images retained per repository (`1..10000`; defaults to `1000`). */
    readonly protectedMaxImages?: number;
  };
  /** Generated secrets that encrypt restored data; created once and retained. */
  readonly retainedSecrets?: readonly ApplicationAwsPlatformRetainedSecret[];
  /**
   * In-cluster platform controllers, rendered as TypeKro compositions against
   * the cluster's connection output. Omitted: the plan stops at the AWS side.
   */
  readonly inCluster?: ApplicationAwsPlatformInCluster;
  /** A shared inbound mail domain on SES, in the retained tier. */
  readonly inbox?: ApplicationAwsPlatformInbox;
  /**
   * Optional IAM managed policy ARN applied as `PermissionsBoundary` on every
   * IAM role emitted by this platform plan.
   */
  readonly iamPermissionsBoundaryArn?: string;
  /**
   * Set to `true` by the human, and only after approving this profile's
   * plan-only output. Until then deploy, destroy and status refuse with
   * `PLATFORM_APPLY_NOT_ENABLED` before any cloud call. It does not change the plan.
   */
  readonly approvedFirstApply?: boolean;
}

/** An externally owned Route 53 hosted zone managed by `external-dns`. */
export interface ApplicationAwsPlatformExtraDnsZone {
  /** Lowercase DNS zone name outside the platform apex (e.g. `'edge.example.org'`). */
  readonly domain: string;
  /** Existing Route 53 hosted zone ID (e.g. `'Z0123456789ABC'`). */
  readonly hostedZoneId: string;
}

/** Pinned chart versions and inputs for the in-cluster tier. */
export interface ApplicationAwsPlatformInCluster {
  /**
   * Flux, installed first from its pinned upstream release manifests. Every
   * chart below is a Flux `HelmRelease`, so each one waits for it.
   */
  readonly flux: {
    /** A pinned Flux release such as `v2.10.0`; `latest` is refused. */
    readonly version: string;
    /** Controller Deployment names. Defaults to source-controller and helm-controller. */
    readonly components?: readonly string[];
  };
  /** cert-manager with one DNS-01 issuer per environment's public zone. */
  readonly certManager: {
    readonly chartVersion: string;
    /** ACME account contact. */
    readonly acmeEmail: string;
    /** Defaults to the Let's Encrypt production directory. */
    readonly acmeServer?: string;
    /**
     * Public resolvers for the DNS-01 self-check. Private zones shadow the
     * public ones inside the VPC, so the check never uses the VPC resolver.
     */
    readonly recursiveNameservers?: readonly string[];
    /** Optional additional externally owned Route 53 hosted zones served by DNS-01 `ClusterIssuer`s. */
    readonly extraDnsZones?: readonly ApplicationAwsPlatformExtraDnsZone[];
  };
  /** external-dns limited to the environment record zones (and optional `extraDnsZones`). */
  readonly externalDns: {
    readonly chartVersion: string;
    /** Defaults to Gateway API HTTPRoutes and Services. Supports `'gateway-tlsroute'` for `TLSRoute` DNS records. */
    readonly sources?: readonly string[];
    /** Optional additional externally owned Route 53 hosted zones managed by `external-dns`. */
    readonly extraDnsZones?: readonly ApplicationAwsPlatformExtraDnsZone[];
  };
  /** The Karpenter controller, its EC2NodeClass and the spot NodePool. */
  readonly karpenterSpotPool?: {
    /** A pinned AMI alias such as `al2023@v20261112`; `@latest` is refused. */
    readonly amiAlias: string;
    readonly chartVersion?: string;
    /** Instance families the pool may launch. Defaults to arm64 `r`/`m` families (`r6g`/`r7g`/`r8g`/`m6g`/`m7g`/`m8g`). */
    readonly instanceFamilies?: readonly string[];
    /** Instance sizes the pool may launch. Defaults to `['xlarge', '2xlarge', '4xlarge']` with the 32 GiB RAM floor. */
    readonly instanceSizes?: readonly string[];
    /** Minimum node memory floor in MiB (`instance-memory Gt`). Defaults to `30000` (32 GiB); set `0` to disable. */
    readonly minMemoryMiB?: number;
    /** Enable Karpenter `SpotToSpotConsolidation` feature gate. Defaults to `true`. */
    readonly spotToSpotConsolidation?: boolean;
    /** NodePool disruption consolidation policy. Defaults to `'WhenEmpty'`. */
    readonly consolidationPolicy?: 'WhenEmptyOrUnderutilized' | 'WhenEmpty';
    /** Duration before consolidating eligible nodes. Defaults to `'5m'`. */
    readonly consolidateAfter?: string;
    /** Root EBS volume size in GiB on the platform EC2NodeClass (`gp3`, encrypted, `deleteOnTermination: true`). Defaults to `40`. */
    readonly rootVolumeSizeGiB?: number;
    /** Optional kubelet reservation, eviction, image GC, and `maxPods` overrides on the platform EC2NodeClass. */
    readonly kubelet?: {
      readonly maxPods?: number;
      readonly systemReserved?: Readonly<Record<string, string>>;
      readonly kubeReserved?: Readonly<Record<string, string>>;
      readonly evictionHard?: Readonly<Record<string, string>>;
      readonly evictionSoft?: Readonly<Record<string, string>>;
      readonly evictionSoftGracePeriod?: Readonly<Record<string, string>>;
      readonly evictionMaxPodGracePeriod?: number;
      readonly imageGCHighThresholdPercent?: number;
      readonly imageGCLowThresholdPercent?: number;
      /**
       * Maximum registry pull QPS per node (`registryPullQPS` in Kubernetes `KubeletConfiguration`; default `5`).
       * Supported on pinned `al2023@` AMI aliases only.
       */
      readonly registryPullQPS?: number;
      /**
       * Burst registry pulls allowed per node (`registryBurst` in Kubernetes `KubeletConfiguration`; default `10`).
       * Must be `>= registryPullQPS` when both are set. Supported on pinned `al2023@` AMI aliases only.
       */
      readonly registryBurst?: number;
    };
    /** CPU limit of the whole pool, as a quantity such as `64`. Defaults to TypeKro's `16`. */
    readonly cpuLimit?: string;
    /** Optional memory limit of the whole pool, as a Kubernetes quantity such as `64Gi`. */
    readonly memoryLimit?: string;
    /** When true, provisions only the Karpenter controller and shared EC2NodeClass without creating the default `karpenter-spot` NodePool. */
    readonly disableDefaultNodePool?: boolean;
    /** Optional availability zones subset (defaults to primary AZ in `cost` posture, all platform availabilityZones in `availability`). */
    readonly availabilityZones?: readonly string[];
    /** Optional capacity types (defaults to TypeKro's `['spot', 'on-demand']`). Use `['spot']` for spot-only pools. */
    readonly capacityTypes?: readonly ('spot' | 'on-demand')[];
  };
  /**
   * Standard Kubernetes `metrics-server` component for live pod metrics, HPA, and
   * `archimancy size`. Installed by default on the stable nodes unless explicitly set to `false`.
   */
  readonly metricsServer?: false | {
    readonly chartVersion?: string;
    readonly namespace?: string;
  };
  /**
   * More NodePools beside `karpenterSpotPool`, on its EC2NodeClass, each with its own instance types, capacity types, CPU
   * limit and taint (for example a memory-heavy pool for one tenant workload). Consolidated away when empty.
   */
  readonly karpenterPools?: readonly {
    /** The NodePool's name; a DNS label. */
    readonly name: string;
    /** Instance families, for example `['r6g', 'r7g']`. */
    readonly instanceFamilies: readonly string[];
    /** Instance sizes, for example `['xlarge', '2xlarge']`. */
    readonly instanceSizes: readonly string[];
    /** Fewest distinct instance types per launch; omitted means none required. */
    readonly minInstanceTypes?: number;
    /**
     * Capacity types the pool may launch; defaults to spot only. With both, Karpenter launches spot and falls back to
     * on-demand when spot capacity is unavailable; on-demand alone suits a long-lived workload that a spot reclaim would end.
     */
    readonly capacityTypes?: readonly ('spot' | 'on-demand')[];
    /** Optional availability zones subset (defaults to all platform availabilityZones). */
    readonly availabilityZones?: readonly string[];
    /** CPU limit of the pool, as a quantity such as `8`. */
    readonly cpuLimit: string;
    /** Optional memory limit of the pool, as a Kubernetes quantity such as `32Gi`. */
    readonly memoryLimit?: string;
    /** Only pods tolerating this taint land here. */
    readonly taint?: { readonly key: string; readonly value?: string; readonly effect?: 'NoSchedule' | 'PreferNoSchedule' | 'NoExecute' };
    /** NodePool disruption consolidation policy; defaults to `'WhenEmpty'`. */
    readonly consolidationPolicy?: 'WhenEmptyOrUnderutilized' | 'WhenEmpty';
    /** How long an empty node lives before it is removed; defaults to `1m`. */
    readonly consolidateAfter?: string;
    /**
     * How long a node lives before Karpenter replaces it, as hours, minutes and seconds such as `720h`, or `Never`;
     * defaults to `4h`. Every expiry moves the pool's pods, so a pool holding long-lived replicas wants a long lifetime.
     */
    readonly expireAfter?: string;
    /** Most of the pool's nodes Karpenter disrupts at once, as a count such as `1` or a percentage; defaults to `100%`. */
    readonly disruptionBudgetNodes?: string;
    /**
     * Longest Karpenter drains a node before it terminates it anyway, such as `30m`. Without it a drain waits on
     * PodDisruptionBudgets indefinitely for consolidation but evicts past them on expiry; with it, expiry and
     * consolidation drains both respect them up to this bound. Required, and at least the engine's termination grace,
     * for a pool the Rivet engine is placed on.
     */
    readonly terminationGracePeriod?: string;
  }[];
  /** External Secrets Operator, after the SecretStore role policy, and the platform namespaces' own stores. */
  readonly externalSecrets?: {
    readonly chartVersion: string;
  };
  /**
   * CloudNativePG on the stable nodes: the operator and the shared cluster
   * every product database lives on. The platform creates each declared
   * database, its runtime and owner roles and the framework's privileged
   * objects, and writes the connection to Secrets Manager at
   * `/<product>/<environment>/postgres/<id>`, where the product's SecretStore
   * reads it. Products never hold an administrator secret.
   */
  readonly postgres?: ApplicationAwsPlatformPostgres;
  /**
   * Envoy Gateway and the shared Gateways, in the gateway namespace. The
   * controller runs there too, so the Envoy proxies do as well. `internal`
   * serves the split-horizon environments on one `https` listener with a
   * wildcard certificate per environment; `public` serves the public
   * environments over plain HTTP. Both get ClusterIP services. A load balancer
   * in front of a gateway is declared in `loadBalancers`; an internet-facing
   * one needs the public-launch approval and is refused.
   */
  readonly envoyGateway?: {
    /** A pinned Envoy Gateway chart release such as `v1.10.0`. */
    readonly version: string;
    /** Optional Envoy proxy Deployment replica count (`>= 1`). Defaults to `2`. */
    readonly replicas?: number;
    /** Optional Envoy proxy container resource requests and limits. */
    readonly resources?: {
      readonly requests?: { readonly cpu?: string; readonly memory?: string };
      readonly limits?: { readonly cpu?: string; readonly memory?: string };
    };
    /** Reviewed coordinates of the controller-managed internal Envoy ClusterIP Service. */
    readonly internalClusterService?: { readonly name: string; readonly targetPort: number };
    /** Reviewed coordinates of the controller-managed public Envoy ClusterIP Service. */
    readonly publicClusterService?: { readonly name: string; readonly targetPort: number };
    /** Optional dedicated `EnvoyProxy` settings for the `internal` Gateway (attached via `Gateway.spec.infrastructure.parametersRef`). */
    readonly internalEnvoyProxy?: ApplicationAwsPlatformEnvoyProxyConfig;
    /**
     * Load balancers in front of the gateways. Alchemy owns each one (created
     * with its security group), its TCP listener(s) and its ip target group(s) on
     * the gateway's pods. A single shared AWS Load Balancer Controller runs the
     * TargetGroupBindings, with a Pod Identity role limited to those target
     * groups' register and deregister calls plus describes.
     * Needs the corresponding cluster Service coordinates and `loadBalancerController`.
     */
    readonly loadBalancers?: readonly ApplicationAwsPlatformGatewayLoadBalancer[];
    /** The AWS Load Balancer Controller chart that runs the target group bindings. */
    readonly loadBalancerController?: {
      readonly chartVersion: string;
      /**
       * When `true`, extends the controller's Pod Identity role with scoped
       * ALB/Ingress IAM permissions (EC2 security groups, ACM describe, and
       * ELBv2 load balancer, target group, listener, and rule management) so
       * product environments can reconcile `publicIngress` ALB IngressGroups.
       * When omitted or `false`, the role stays limited to the NLB
       * TargetGroupBinding(s).
       */
      readonly albIngress?: boolean;
    };
    /**
     * When `true` or an object, provisions the shared `public` Gateway even if all
     * declared environments use `split-horizon` DNS (for example, to host
     * opt-in `TLSRoute` passthrough listeners or terminated custom-domain HTTPS
     * alongside an internal Gateway). Defaults to `false`.
     */
    readonly publicGateway?: boolean | ApplicationAwsPlatformPublicGateway;
    /**
     * When `false`, disables backing up cert-manager wildcard TLS certificates to
     * retained Secrets Manager secrets (omits `retained.certificate.*`, the
     * certificate-keeper IAM role/Pod Identity, `retainedCertificateStore`, and
     * `PushSecret` resources). `cert-manager` still issues certificates directly
     * into Kubernetes Secrets. Defaults to `true`.
     */
    readonly persistCertificatesInSecretsManager?: boolean;
    /** Optional opt-in Gateway API `TLS` `Passthrough` listeners for end-to-end encrypted `TLSRoute` workloads. */
    readonly tlsPassthroughListeners?: readonly ApplicationAwsPlatformTlsPassthroughListener[];
  };
  /** Enhanced Container Insights plus optional redacted shared Envoy access logs. */
  readonly cloudWatch?: ApplicationAwsPlatformCloudWatch;
  /**
   * The shared event log: one NATS JetStream cluster in the event-log
   * namespace at the published `services.eventLog`, on the stable nodes. With
   * three or more stable nodes it runs three servers, one per zone; otherwise
   * one. Each server keeps JetStream on an encrypted gp3 volume that is
   * deleted with the cluster.
   */
  /**
   * The shared workflow engine: Hatchet in the workflow-engine namespace at
   * the published `services.workflowEngine`, on the stable nodes, with its
   * database on the shared Postgres server. A setup Job generates its keys
   * once into retained Secrets Manager secrets (see
   * {@link applicationAwsPlatformSetupSecret}); External Secrets projects
   * them. It needs `postgres` and `externalSecrets`.
   */
  readonly workflowEngine?: {
    /** Pinned `hatchet-stack` chart version. */
    readonly chartVersion: string;
    /** Pinned Hatchet server image tag, such as `v0.94.10`. */
    readonly serverVersion: string;
    /** Pinned image with `hatchet-admin` at `/hatchet-admin` (the Hatchet lite image), which generates the keysets. */
    readonly keysetImage: string;
    /** Address of the seeded administrator; its password is generated. */
    readonly adminEmail: string;
    /** Each product environment receives a private tenant and a retained worker credential. */
    readonly tenants?: readonly { readonly product: string; readonly environment: string }[];
    /**
     * Optional availability zone pin for `hatchet-engine` and `hatchet-api`
     * (defaults to the database primary AZ in `cost` posture) to eliminate cross-AZ traffic
     * without altering CloudNativePG's multi-AZ replica topology.
     */
    readonly availabilityZone?: string;
    /**
     * Optional capacity placement override (`stable` vs `spot`). Defaults to `spot` in
     * `cost` posture when a Karpenter spot pool is configured so Hatchet does not saturate
     * single-vCPU database stable nodes, and `stable` in `availability` posture.
     */
    readonly placement?: 'stable' | 'spot';
    /**
     * Data & partition retention duration for workflow runs and events (Go duration such as `168h` or `72h`).
     * Defaults to `168h` (7 days) instead of Hatchet's 30-day default to bound WAL and partition size.
     */
    readonly retention?: string;
    /**
     * Write buffer flush interval for Postgres queue batching (Go duration such as `100ms` or `250ms`).
     * Defaults to `250ms` (emitted via `SERVER_FLUSH_PERIOD_MILLISECONDS`, vs Hatchet's `10` ms default)
     * to reduce micro-commit WAL and polling amplification.
     */
    readonly bufferFlushInterval?: string;
    /** Maximum messages buffered before early flush (`1..1000`, `SERVER_FLUSH_ITEMS_THRESHOLD`); defaults to `100`. */
    readonly bufferSize?: number;
    /** Minimum scheduler concurrency polling interval (`SCHEDULER_CONCURRENCY_POLLING_MIN_INTERVAL`, Go duration in ms or s); defaults to `1s` (vs Hatchet's `500ms`). */
    readonly schedulerPollingMinInterval?: string;
    /** Maximum scheduler concurrency polling interval (`SCHEDULER_CONCURRENCY_POLLING_MAX_INTERVAL`, Go duration in ms or s); defaults to `10s` (vs Hatchet's `5s`). */
    readonly schedulerPollingMaxInterval?: string;
    /** Background OLAP/operations poll interval in seconds (`SERVER_OPERATIONS_POLL_INTERVAL`, `1..60`); defaults to `5` (vs Hatchet's `2`). */
    readonly operationsPollIntervalSeconds?: number;
    /** Maximum Postgres connections per Hatchet process (`4..200`); defaults to `20`. */
    readonly maxDatabaseConnections?: number;
  };
  readonly eventLog?: {
    /** Pinned official `nats` chart version, such as `2.14.0`. */
    readonly chartVersion: string;
    /** Pinned NACK controller chart version, such as `0.34.0`. */
    readonly controllerChartVersion: string;
    /** JetStream volume size per server, in Gi; defaults to `5Gi`. */
    readonly storageSize?: string;
    /**
     * One NATS account per project, in operator (JWT) mode. Each account's
     * limits are required; {@link applicationAwsPlatformEventLogStagingLimits}
     * are the staging defaults. The servers accept only users these accounts
     * issue. An empty list runs operator mode with the system account only.
     */
    readonly accounts: readonly ApplicationAwsPlatformEventLogAccount[];
  };
  /**
   * Optional shared Rivet engine on the stable nodes, strictly additive
   * alongside `eventLog` so platforms and products can adopt Rivet actors and
   * event logs without removing NATS JetStream. Needs `externalSecrets`.
   */
  readonly rivet?: ApplicationAwsPlatformRivet;
}

/** One product environment's namespace and worker pools on the shared Rivet engine. */
export interface ApplicationAwsPlatformRivetTenant {
  /** The product (a DNS label). */
  readonly product: string;
  /** The environment (must be declared in `environments`). */
  readonly environment: string;
  /** Rivet engine namespace for this product environment; defaults to `${product}-${environment}`. */
  readonly namespace?: string;
  /** Worker pools configured in this namespace; defaults to the platform's Rivet pools (`['actors', 'events']`). */
  readonly pools?: readonly string[];
}

/** Opt-in durable S3 primary object storage for the shared Rivet engine (authenticated via EKS Pod Identity). */
export interface ApplicationAwsPlatformRivetObjectStorage {
  readonly kind: 's3';
  /** Id of a retained S3 bucket declared in `buckets` (for example `'backups'`). */
  readonly bucket: string;
  /** Relative key prefix inside the retained bucket; defaults to `'rivet'`. */
  readonly prefix?: string;
}

/** Kubernetes CPU and memory resource quantities for a platform container. */
export interface ApplicationAwsPlatformContainerResourceQuantities {
  readonly cpu?: string;
  readonly memory?: string;
}

/**
 * Kubernetes container resource requests and limits for a platform workload.
 * Requests are what the scheduler reserves on a node, so they should be what
 * the workload actually uses: the plan refuses stable nodes too small for the
 * requests of the platform state they must hold.
 */
export interface ApplicationAwsPlatformContainerResources {
  readonly requests?: ApplicationAwsPlatformContainerResourceQuantities;
  readonly limits?: ApplicationAwsPlatformContainerResourceQuantities;
}

/** Kubernetes CPU and memory resource quantities for the shared Rivet engine container. */
export type ApplicationAwsPlatformRivetResourceQuantities = ApplicationAwsPlatformContainerResourceQuantities;

/** Kubernetes container resource requests and limits for the shared Rivet engine. */
export type ApplicationAwsPlatformRivetResources = ApplicationAwsPlatformContainerResources;

/** Shared Rivet control plane on the stable nodes. */
export interface ApplicationAwsPlatformRivet {
  /** Pinned Rivet engine container image. Defaults to the pinned framework Rivet 3.1.3 image. */
  readonly image?: string;
  /**
   * StatefulSet replica count; defaults to 3, Rivet's self-hosted production shape (one instance per
   * machine, spread across zones). More than one replica needs `objectStorage`.
   */
  readonly replicas?: number;
  /** Size of each instance's `log` block-storage volume (`storage.log_directory`) in Gi; defaults to `50Gi`. */
  readonly storageSize?: string;
  /** Optional `RIVET__STORAGE__LOG_DIRECTORY` path inside `/var/lib/rivet` (defaults to `/var/lib/rivet/fs` for file-system storage, `/var/lib/rivet` for S3). */
  readonly logDirectory?: string;
  /** Optional `RIVET__STORAGE__AUTO_PROVISION_PARTITIONS` count (positive integer, or `false` to omit the env var even on single-replica clusters; omitted keeps `1` when `replicas === 1`). */
  readonly autoProvisionPartitions?: number | false;
  /** Optional `RIVET__STORAGE__BALANCING__ENABLED` override (`true` or `false`; omitted preserves the graph default of `replicas > 1`). */
  readonly balancingEnabled?: boolean;
  /** Optional `RIVET__STORAGE__STORE_MAX_FLUSH_STAGING` concurrency (positive integer; defaults to `4` in the graph). */
  readonly storeMaxFlushStaging?: number;
  /** Optional `RIVET__STORAGE__STORE_MAX_FLUSH_UPLOADS` concurrency (integer `>= storeMaxFlushStaging`; defaults to `Math.max(4, storeMaxFlushStaging)` in the graph). */
  readonly storeMaxFlushUploads?: number;
  /** Optional `RIVET__STORAGE__COLD_STORE__DISK_CACHE_BYTES` budget in bytes (non-negative integer; `0` explicitly disables disk cache; omitted preserves auto-sizing). */
  readonly diskCacheBytes?: number;
  /** Optional `RIVET__STORAGE__MEMTABLE_FLUSH_THROTTLE_MS` interval in milliseconds (positive integer; omitted preserves `30000`). */
  readonly memtableFlushThrottleMs?: number;
  /** Optional `RIVET__STORAGE__MAX_BACKGROUND_COLD_READS` concurrency (positive integer; omitted preserves `16`). */
  readonly maxBackgroundColdReads?: number;
  /** Optional `RIVET__STORAGE__MAX_COLD_READS` client cold-store concurrency per partition maintainer (`u32`, `>= 1`; omitted leaves Rivet's built-in default `64` untouched). */
  readonly maxColdReads?: number;
  /** Optional `RIVET__STORAGE__COLD_STORE__BLOCK_CACHE_BYTES` budget in bytes (positive integer; omitted preserves memory-scaled defaults). */
  readonly blockCacheBytes?: number;
  /** Optional `RIVET__STORAGE__COLD_STORE__META_CACHE_BYTES` budget in bytes (positive integer; omitted preserves memory-scaled defaults). */
  readonly metaCacheBytes?: number;
  /** Graceful shutdown period in seconds; defaults to 660. */
  readonly terminationGracePeriodSeconds?: number;
  /** Default worker pools configured in `default` and inherited by tenants; defaults to `['actors', 'events']`. */
  readonly pools?: readonly string[];
  /** Authorized product environments, their Rivet namespaces and worker pools. */
  readonly tenants?: readonly ApplicationAwsPlatformRivetTenant[];
  /**
   * Secret backend used for the retained Rivet admin token parameter/secret.
   * Defaults to `'secrets-manager'`. Set to `'ssm-parameter-store'` to store the
   * token in a KMS-encrypted SSM Standard `SecureString` parameter (`$0/mo`).
   */
  readonly secretStore?: 'secrets-manager' | 'ssm-parameter-store';
  /**
   * Durable S3 primary object storage backed by a retained platform bucket and
   * EKS Pod Identity (zero static AWS keys). Required above one replica: every
   * instance shares the bucket. Only a single replica may omit it, and then
   * keeps file-system object storage on its own volume.
   */
  readonly objectStorage?: ApplicationAwsPlatformRivetObjectStorage;
  /**
   * Optional Kubernetes container CPU/memory requests and limits for the Rivet
   * engine StatefulSet. Defaults to `{ requests: { cpu: '1', memory: '3Gi' }, limits: { memory: '4Gi' } }`,
   * what one engine replica uses under multi-tenant load. No CPU limit: the engine may burst.
   */
  readonly resources?: ApplicationAwsPlatformRivetResources;
  /**
   * Optional availability zone pin for the shared Rivet engine StatefulSet
   * (defaults to the database primary AZ in `cost` posture when `replicas === 1`)
   * to avoid cross-AZ traffic without altering CloudNativePG's multi-AZ replica topology.
   */
  readonly availabilityZone?: string;
  /**
   * Optional capacity placement override. `stable` and `spot` place on the stable node group or the base
   * Karpenter spot pool. `prefer-stable` keeps the stable toleration and emits a preferred nodeAffinity
   * (weight 100) for the stable capacity class without a hard `nodeSelector`, so a quorum with hostname
   * anti-affinity can spill onto other nodes when fewer stable nodes exist than replicas. `{ karpenterPool }`
   * places every instance on one of `inCluster.karpenterPools` (tolerating its taint), so the engine can
   * span zones the base spot pool does not cover and the engine's requests never count against the stable
   * nodes. Defaults to `spot` in `cost` posture when a Karpenter spot pool is configured, and `stable` in
   * `availability` posture.
   */
  readonly placement?: 'stable' | 'prefer-stable' | 'spot' | { readonly karpenterPool: string };
  /** Optional topology key for required podAntiAffinity across replicas (defaults to `kubernetes.io/hostname`). */
  readonly spreadTopologyKey?: string;
  /** Optional extra nodeSelector labels merged onto the Rivet engine pods (e.g. `{ 'karpenter.sh/capacity-type': 'spot' }`). */
  readonly nodeSelector?: Readonly<Record<string, string>>;
  /**
   * Optional extra literal environment variables merged onto the Rivet engine
   * StatefulSet container (cannot override managed credentials, secret-backed
   * entries, or reserved control-plane keys).
   */
  readonly extraEnv?: readonly { readonly name: string; readonly value: string }[];
}

/** One project's account on the shared event log. */
export interface ApplicationAwsPlatformEventLogAccount {
  /** The project (a DNS label); also the account name. */
  readonly project: string;
  /** Subject prefix the project's users are confined to; defaults to the project. */
  readonly subjectPrefix?: string;
  /** Environments that receive their own account user and named JetStream permission. */
  readonly environments?: readonly string[];
  readonly limits: ApplicationAwsPlatformEventLogLimits;
}

/** Per-account JetStream and connection limits. Storage is a Kubernetes quantity such as `2Gi`. */
export type ApplicationAwsPlatformEventLogLimits = {
  readonly fileStorage: string;
  readonly memoryStorage: string;
  readonly streams: number;
  readonly consumers: number;
  readonly connections: number;
};

/** Staging defaults for a project's event-log account. */
export const applicationAwsPlatformEventLogStagingLimits: ApplicationAwsPlatformEventLogLimits = {
  fileStorage: '2Gi',
  memoryStorage: '256Mi',
  streams: 32,
  consumers: 256,
  connections: 128,
};

/**
 * The issue time written into every event-log JWT. It is fixed so that
 * reissuing on every apply gives byte-identical JWTs; a change of claims (an
 * account or its limits) is what changes them.
 */
export const applicationAwsPlatformEventLogIssuedAt = 1_795_305_600; // 2026-11-22T00:00:00Z

export interface ApplicationAwsPlatformPostgres {
  /** Pinned `cloudnative-pg` chart version. */
  readonly chartVersion: string;
  /** Pinned PostgreSQL operand image; it also runs `psql` in the setup Job. */
  readonly imageName: string;
  /** Pinned AWS CLI image the setup Job uses to read or create the connection secret. */
  readonly awsCliImage: string;
  /** Defaults to 2: one primary and one standby, in different zones. */
  readonly instances?: number;
  /** Volume size per instance, such as `20Gi`. */
  readonly storageSize: string;
  readonly storageClass?: string;
  /**
   * The server's `max_connections`, shared by every tenant database, the workflow engine and the shared
   * installations. Leave it out for the PostgreSQL default (100); a shared server with several products needs more.
   */
  readonly maxConnections?: number;
  /**
   * The PgBouncer pooler (transaction mode) that application traffic connects through once product databases exist.
   * It is sized from `maxConnections` and container memory limits for the whole server; explicit `defaultPoolSize`
   * and `maxDbConnections` overrides are respected within the server's `maxConnections` budget.
   */
  readonly pooler?: {
    readonly instances?: number;
    readonly defaultPoolSize?: number;
    readonly maxDbConnections?: number;
    /**
     * Optional per-database pooler cap overrides keyed by canonical PostgreSQL database name
     * (`applicationAwsPlatformTenantDatabaseName(product, environment, id)`).
     *
     * Budget validation enforces `direct + instances * sum(perDatabaseMaxDbConnections) <= maxConnections`
     * so low-concurrency databases can reserve smaller caps while high-concurrency databases receive larger ones.
     * CloudNativePG's `Pooler` CRD exposes only global `[pgbouncer]` parameters, so exact per-database caps are
     * published via `services.postgres.pooler.databaseConnectionsPerDatabase` and enforced directly on each database
     * via PostgreSQL `ALTER DATABASE ... CONNECTION LIMIT` (pooled cap plus reserved direct connections).
     * Trade-off: under burst traffic to a smaller-cap database while global `max_db_connections` is higher,
     * PostgreSQL may reject new pooled connections (and compete with direct connections for that database).
     * Per-database `defaultPoolSize` overrides are unsupported because CNPG `Pooler` exposes only a global
     * `default_pool_size`.
     */
    readonly databaseOverrides?: Readonly<Record<string, {
      readonly maxDbConnections?: number;
    }>>;
    /** Optional PgBouncer `server_idle_timeout` in seconds (`0` disables idle close; defaults to `60`). */
    readonly serverIdleTimeout?: number;
    /**
     * Optional PgBouncer `reserve_pool_size` (defaults to `0`).
     * Reserve connections remain capped by `maxDbConnections` per database.
     */
    readonly reservePoolSize?: number;
    /** Optional PgBouncer `reserve_pool_timeout` in seconds before reserve connections are used. */
    readonly reservePoolTimeout?: number;
  };
  /**
   * Optional per-database direct `<cluster>-r` client connections keyed by canonical PostgreSQL database name
   * (NOT multiplied by pooler instances). Every allocation is enforced in `ALTER DATABASE ... CONNECTION LIMIT`.
   */
  readonly directReadConnectionsByDatabase?: Readonly<Record<string, number>>;
  /**
   * Optional read PgBouncer pooler (CNPG 1.30+ supports `rw`, `ro`, and `r`).
   * Defaults to `type: 'ro'` (standbys only), which requires `instances >= 3` (2+ standbys) so a standby
   * restart does not drop the Pooler to zero endpoints. `type: 'r'` covers primary + standbys.
   */
  readonly readPooler?: ApplicationPostgresReadPoolerInput;
  /** Declaratively enables `pg_stat_statements` in CloudNativePG `shared_preload_libraries`. Defaults to true. */
  readonly pgStatStatements?: boolean;
  /** Optional PostgreSQL `postgresql.parameters` overrides merged over the memory-derived defaults. */
  readonly parameters?: Readonly<Record<string, string>>;
  /**
   * Optional availability zone pin for single-instance clusters (e.g. staging
   * co-location with stateless workloads to eliminate cross-AZ data transfer).
   * Requires `instances: 1` and must name one of `availabilityZones`.
   */
  readonly availabilityZone?: string;
  /** Product databases on the shared cluster. */
  readonly databases?: readonly ApplicationAwsPlatformTenantDatabase[];
  /**
   * Secret backend for tenant role credentials (`postgres/roles/{runtime,provisioner}`)
   * and tenant installation database credentials (`postgres/installations/*`).
   * Defaults to `'secrets-manager'`; set `'ssm-parameter-store'` for KMS-encrypted
   * Standard-tier SSM `SecureString` parameters (`$0.00/mo`).
   */
  readonly secretStore?: 'secrets-manager' | 'ssm-parameter-store';
  /** Barman object-store backups to a retained bucket, and restore on create. */
  readonly backup?: ApplicationAwsPlatformPostgresBackup;
  /**
   * Container requests and limits of each PostgreSQL instance. Defaults to
   * `{ requests: { cpu: '250m', memory: '1Gi' }, limits: { memory: '2Gi' } }`, so an
   * instance is never a best-effort pod that the scheduler can pack onto a full node.
   */
  readonly resources?: ApplicationAwsPlatformContainerResources;
}

/**
 * Continuous WAL archiving and scheduled base backups to a retained bucket,
 * under the cluster's own prefix, through the cluster's Pod Identity role.
 *
 * Each generation archives to its own server name, so a recreated cluster
 * never writes over the backups it restores from.
 */
export interface ApplicationAwsPlatformPostgresBackup {
  /** Id of a retained bucket whose purpose is `backups`. */
  readonly bucket: string;
  /** Base backup schedule, a six-field cron with seconds first, such as `0 0 3 * * *`. */
  readonly schedule: string;
  /** Barman retention such as `30d`, `4w` or `3m`. */
  readonly retention: string;
  /**
   * Base backups as EBS volume snapshots (incremental, taken by the storage layer, no instance CPU), on this
   * six-field cron. WAL archiving to the bucket is unchanged. Installs the EKS snapshot-controller add-on, which
   * brings the snapshot CRDs, and declares the snapshot class. CloudNativePG's `retention` does not apply to
   * snapshots, so the platform keeps the newest `keep` completed snapshot backups and deletes the rest (a CronJob
   * in the cluster's namespace; STOPGAP, see the composition). Fewer than `keep` completed snapshots: nothing is deleted.
   */
  readonly volumeSnapshots?: { readonly schedule: string; readonly keep: number };
  /** A positive integer; the server name is `<cluster>-g<generation>`. */
  readonly generation: number;
  /** The earlier generation selected for recovery. */
  readonly restoreFromGeneration?: number;
  /** Exact verified Barman base backup in the selected generation. */
  readonly restoreFromBackupId?: string;
  /** Backups withdrawn from use, keyed by generation and Barman backup ID. */
  readonly excludedBackups?: readonly { readonly generation: number; readonly backupId: string }[];
  /** Compression algorithm for Barman base backups (defaults to `'gzip'`). */
  readonly dataCompression?: 'gzip' | 'zstd';
  /** Compression algorithm for Barman WAL archives (defaults to `'gzip'`). */
  readonly walCompression?: 'gzip' | 'zstd';
}

/** The object-store prefix one platform Postgres cluster owns in the backups bucket. */
export function applicationAwsPlatformPostgresBackupPrefix(cluster: string): string {
  return `postgres/${cluster}`;
}

export interface ApplicationAwsPlatformTenantDatabase {
  readonly product: string;
  readonly environment: string;
  /** The product's database id; the database is {@link applicationAwsPlatformTenantDatabaseName}. */
  readonly id: string;
  /** The product's Archimancy application name, which names its server-wide roles. Defaults to `product`. */
  readonly application?: string;
  /** An installed service owns this database and runs its own migrations with a dedicated login. */
  readonly installation?: true;
  /**
   * The database's generation, a non-negative integer (default 0). Raising it drops the database and recreates it
   * empty, through a new CloudNativePG Database object, and runs the setup Job again, in two applies (see
   * `previousGeneration`). It needs `allowDataReset: true`, and is never lowered. Other databases are untouched.
   */
  readonly generation?: number;
  /**
   * The generation last applied. A generation below it is refused; above it is a reset, which takes two applies:
   * the first (generation above previousGeneration) drops the database and runs no setup Job, the second
   * (previousGeneration raised to generation) creates it fresh and runs setup. CloudNativePG allows one Database
   * object per database, so the two never exist together.
   */
  readonly previousGeneration?: number;
  /** Explicit consent to destroy this database's data when its generation is raised. */
  readonly allowDataReset?: true;
}

// A database's generation: absent or 0 changes nothing. A generation above 0, or above the one last applied,
// destroys the database's data, so it needs the explicit opt-in; a generation below the applied one is refused.
function databaseGeneration(label: string, generation: number | undefined, previous: number | undefined, allowDataReset: boolean | undefined): { readonly generation?: number; readonly resetFromGeneration?: number } {
  for (const [field, value] of [['generation', generation], ['previousGeneration', previous]] as const) {
    if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) throw new Error(`Tenant database ${label} ${field} must be a non-negative integer.`);
  }
  const target = generation ?? 0;
  if (previous !== undefined && target < previous) throw new Error(`Tenant database ${label} generation ${target} is lower than the applied generation ${previous}; a generation never decreases.`);
  if (target > (previous ?? 0) && allowDataReset !== true) {
    throw new Error(`Tenant database ${label} generation ${target} drops and recreates the database; set allowDataReset: true to destroy its data.`);
  }
  return target > 0 ? { generation: target, ...(target > (previous ?? 0) ? { resetFromGeneration: previous ?? 0 } : {}) } : {};
}

/** The shared server's database name for one product database. */
export function applicationAwsPlatformTenantDatabaseName(product: string, environment: string, id: string): string {
  return `${product}_${environment}_${id}`.replaceAll('-', '_');
}

/**
 * The retained Secrets Manager name of a key a platform setup Job generates
 * once for a shared installation (see the `platform-setup` entries of the
 * generated-secret inventory). No apply or destroy writes or deletes it.
 */
export function applicationAwsPlatformSetupSecret(platform: string, owner: string, id: string): string {
  return `/${platform}/retained/${owner}/${id}`;
}

const eventLogSubjectPrefix = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/u;
const eventLogQuantity = /^\d+(?:Ki|Mi|Gi|Ti)?$/u;

/**
 * The event log's accounts, checked: unique DNS-label projects, a plain
 * subject prefix (defaulting to the project), and every limit stated.
 */
function eventLogAccounts(accounts: readonly ApplicationAwsPlatformEventLogAccount[] | undefined): readonly {
  readonly name: string;
  readonly subjectPrefix: string;
  readonly limits: ApplicationAwsPlatformEventLogLimits;
  readonly environments: readonly string[];
}[] {
  if (!Array.isArray(accounts)) throw new Error('Event log accounts are required: one per project, each with its limits.');
  const seen = new Set<string>();
  return accounts.map(({ project, subjectPrefix, limits, environments = [] }) => {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(project) || project === 'sys') throw new Error(`Event log account ${project} must be a DNS label other than sys.`);
    if (seen.has(project)) throw new Error(`Event log account ${project} is declared twice.`);
    seen.add(project);
    const prefix = subjectPrefix ?? project;
    if (!eventLogSubjectPrefix.test(prefix) || prefix.startsWith('_INBOX')) throw new Error(`Event log account ${project} subjectPrefix ${prefix} must be dot-separated tokens without wildcards.`);
    if (!limits) throw new Error(`Event log account ${project} needs limits.`);
    for (const field of ['fileStorage', 'memoryStorage'] as const) {
      if (!eventLogQuantity.test(limits[field])) throw new Error(`Event log account ${project} ${field} ${limits[field]} must be a quantity such as 2Gi.`);
    }
    for (const field of ['streams', 'consumers', 'connections'] as const) {
      if (!Number.isInteger(limits[field]) || limits[field] < 1) throw new Error(`Event log account ${project} ${field} must be a whole number of at least 1.`);
    }
    if (new Set(environments).size !== environments.length) throw new Error(`Event log account ${project} declares an environment twice.`);
    return { name: project, subjectPrefix: prefix, limits: { ...limits }, environments: [...environments].sort() };
  });
}

function eventLogUsers(platform: ApplicationAwsPlatformSpec, product: string, prefix: string, environments: readonly string[]) {
  const admitted = new Set(platform.environments.map(({ name }) => name));
  return environments.map(environment => {
    assertLabel(environment, 'event log environment');
    if (!admitted.has(environment)) throw new Error(`Event log account ${product} names unknown environment ${environment}.`);
    return {
      name: `product-${environment}`,
      subjectPrefix: `${prefix}.${environment}`,
      inboxPrefix: `_INBOX.${product}.${environment}`,
      stream: `${product}_${environment}`.replaceAll('-', '_').toUpperCase(),
      seedSecretName: applicationAwsPlatformSetupSecret(platform.name, 'event-log', `users/${product}/${environment}`),
      credentialsPath: `/${product}/${environment}/event-log`,
      product, environment,
    };
  });
}

/** The shared installations' own databases on the shared Postgres server. */
export const applicationAwsPlatformInstallationDatabases = {
  'workflow-engine': { database: 'workflow_engine', role: 'workflow_engine' },
} as const;

/** The retained Secrets Manager name that keeps one environment's issued wildcard certificate (`tls.crt`, `tls.key`). */
export function applicationAwsPlatformRetainedCertificateSecret(platform: string, environment: string): string {
  return `/${platform}/retained/certificates/wildcard-${environment}`;
}

/** The Secrets Manager name holding one product database's connection (`uri` and parts). */
export function applicationAwsPlatformTenantDatabaseSecret(product: string, environment: string, id: string): string {
  return `/${product}/${environment}/postgres/${id}`;
}

/** Connection credential for a tenant installation, separate from application roles and older database secrets. */
export function applicationAwsPlatformTenantInstallationDatabaseSecret(product: string, environment: string, id: string): string {
  return applicationAwsPlatformTenantDatabaseSecret(product, environment, `installations/${id}`);
}

/**
 * The Secrets Manager name holding the `username` and `password` of one of a product environment's login roles on
 * the shared server: `runtime` (owns its databases; migrations and workloads whose stores still create schemas),
 * `provisioner` (may create roles, only its own on PostgreSQL 16 and later, and is a member of the owner and runtime
 * roles, never a superuser; only the product's setup Jobs read it), or `workloads/<role>` (one workload's own role).
 */
export function applicationAwsPlatformTenantRoleSecret(product: string, environment: string, role: 'runtime' | 'provisioner' | `workloads/${string}`): string {
  return `/${product}/${environment}/postgres/roles/${role}`;
}

export type { ApplicationAwsS3BucketLifecycleRule } from '@archimancy/deployment-contract';

/** Automatic S3 Tables Iceberg unreferenced file removal maintenance policy. */
export interface ApplicationAwsS3TableBucketUnreferencedFileRemoval {
  /** Days an unreferenced Iceberg data or metadata file is kept before marking noncurrent (`1..36500`). */
  readonly unreferencedDays: number;
  /** Days a noncurrent unreferenced file is kept before permanent deletion (`1..36500`). */
  readonly noncurrentDays: number;
}

/** One retained, KMS-encrypted AWS S3 Tables bucket for columnar Iceberg lakehouse tables. */
export interface ApplicationAwsPlatformTableBucket {
  /** Short logical id referenced by product lakehouse bindings (for example `'history'`). */
  readonly id: string;
  /** Optional explicit physical bucket name (3-63 lowercase letters, digits, or hyphens). */
  readonly name?: string;
  /** Optional Iceberg unreferenced file removal maintenance configuration. */
  readonly unreferencedFileRemoval?: ApplicationAwsS3TableBucketUnreferencedFileRemoval;
}

/** One retained S3 bucket (versioned and KMS-encrypted by default; opt out with `versioning: false` or `encryption: 's3'`). */
export interface ApplicationAwsPlatformBucket {
  readonly id: string;
  readonly purpose: 'backups' | 'objects' | 'logs';
  /**
   * Whether S3 object versioning is enabled on this bucket. Defaults to `true`
   * (existing behavior). Set `false` (S3 `Suspended`) for high-churn object
   * stores such as LSM/WAL storage buckets where versioning accumulates large
   * numbers of delete markers and noncurrent versions.
   */
  readonly versioning?: boolean;
  /**
   * Server-side encryption mode. Defaults to `'kms'` (platform KMS CMK with S3
   * Bucket Key). Set `'s3'` (SSE-S3 / `AES256`) for high-IOPS internal buckets
   * (such as Raft/WAL/cold-store object stores) where per-request KMS API calls
   * dominate cost.
   */
  readonly encryption?: 'kms' | 's3';
  /**
   * Days a noncurrent object version is kept before S3 expires it. The
   * buckets are versioned, so an object deleted or overwritten (for example a
   * backup past its retention) stays as a noncurrent version, and is billed,
   * until this rule removes it. Defaults to
   * {@link applicationAwsPlatformDefaultNoncurrentVersionDays} for a `backups`
   * bucket; other buckets keep noncurrent versions unless it is set.
   */
  readonly noncurrentVersionExpirationDays?: number;
  /**
   * Optional declarative S3 lifecycle expiration rules (prefix-scoped or
   * bucket-wide object expiration and incomplete multipart upload cleanup).
   */
  readonly lifecycleRules?: readonly ApplicationAwsS3BucketLifecycleRule[];
}

/**
 * A mail subdomain `<subdomain>.<parentDomain>` in its own public hosted zone,
 * delegated from the parent by the human like the environment zones. SES
 * receives its mail (MX to SES inbound in the platform's region, an Easy DKIM
 * domain identity) and stores each message in a retained bucket under
 * {@link applicationAwsPlatformInboxPrefix}. The parent zone is never written.
 */
export interface ApplicationAwsPlatformInbox {
  /** A lowercase DNS label, distinct from every environment name. */
  readonly subdomain: string;
  /** The addresses in use at the inbox domain, by local part, and what each is for. */
  readonly addresses: readonly { readonly localPart: string; readonly purpose: string }[];
  /** Days a deleted or overwritten message version is kept; defaults to 30. */
  readonly noncurrentVersionExpirationDays?: number;
}

/** Where SES stores received messages in the inbox bucket. */
export const applicationAwsPlatformInboxPrefix = 'incoming/';

/** How long a `backups` bucket keeps noncurrent object versions by default. */
export const applicationAwsPlatformDefaultNoncurrentVersionDays = 30;

/** Default PVC capacity-usage alarm threshold (percent) for stateful platform volumes. */
export const applicationAwsPlatformVolumeAlarmThresholdPercent = 80;

/**
 * Default active-tag-preserving ECR lifecycle policy:
 * - Priority 1: expire untagged images pushed > 2 days ago.
 * - Priority 2: protect active `live-*` deployment tags up to 1000 images.
 * - Priority 3: expire any other image pushed > 14 days ago.
 */
export const applicationAwsPlatformDefaultEcrLifecyclePolicy = {
  untaggedExpirationDays: 2,
  protectedTagPrefixes: ['live-'],
  protectedMaxImages: 1000,
  anyImageExpirationDays: 14,
} as const;

export interface ApplicationAwsPlatformEnvironment {
  /** A lowercase DNS label such as `prod` or `staging`. */
  readonly name: string;
  /**
   * `public`: one public zone holding the service records.
   * `split-horizon`: a public zone for certificate challenges only, and a
   * private zone of the same name holding the service records.
   */
  readonly dns: 'public' | 'split-horizon';
}

export interface ApplicationAwsPlatformNatInstance {
  readonly instanceType: string;
  /** A pinned AMI ID. Replacing it is an explicit plan change. */
  readonly imageId: string;
  /**
   * Optional availability zone for the NAT instance and its ENI. Must be one
   * of `availabilityZones`. Defaults to the first availability zone.
   */
  readonly availabilityZone?: string;
}

export type ApplicationAwsEksClusterLogType = 'api' | 'audit' | 'authenticator' | 'controllerManager' | 'scheduler';

export interface ApplicationAwsPlatformCluster {
  readonly version: string;
  /**
   * EKS control-plane CloudWatch log types to enable.
   * Defaults to `['authenticator']` under `posture: 'cost'` and
   * `['api', 'audit', 'authenticator']` under `posture: 'availability'`.
   */
  readonly logging?: readonly ApplicationAwsEksClusterLogType[];
  readonly stableNodeGroup: {
    readonly instanceTypes: readonly string[];
    readonly amiType: string;
    readonly minSize: number;
    readonly maxSize: number;
    readonly desiredSize: number;
    readonly diskSizeGiB?: number;
    /** Optional availability zones subset (defaults to all platform availabilityZones). */
    readonly availabilityZones?: readonly string[];
    /** Taint carried only by stable nodes; platform state and controllers tolerate it. */
    readonly taint: { readonly key: string; readonly value: string };
  };
  /** Pinned EKS managed add-on versions, keyed by add-on name. Omitted versions use the EKS default. */
  readonly addonVersions?: Readonly<Record<string, string>>;
  /** IAM principals granted cluster-admin access entries, for example the deployer role. */
  readonly administratorPrincipalArns?: readonly string[];
  /** Explicit access entries. Omit namespaces for a cluster-wide association. */
  readonly accessEntries?: readonly {
    readonly principalArn: string;
    readonly policyArn: string;
    readonly namespaces?: readonly string[];
    /** Take ownership of an existing entry for this principal. */
    readonly adoptExisting?: boolean;
  }[];
  /** Explicit EKS Pod Identity associations binding existing or platform-managed IAM roles to cluster service accounts. */
  readonly podIdentityAssociations?: readonly ({
    readonly namespace: string;
    readonly serviceAccount: string;
    /** Take ownership of an existing association for this namespace and service account. */
    readonly adoptExisting?: boolean;
  } & (
    | { readonly roleArn: string; readonly role?: never }
    | {
      readonly roleArn?: never;
      /** Platform-managed EKS Pod Identity IAM role created with name `${platform.name}-${nameSuffix}`. */
      readonly role: {
        readonly nameSuffix: string;
        readonly statements?: readonly {
          readonly effect?: 'Allow' | 'Deny';
          readonly actions: readonly string[];
          readonly resources: readonly string[];
          readonly conditions?: DeploymentJsonObject;
        }[];
        readonly managedPolicyArns?: readonly string[];
      };
    }
  ))[];
}

export interface ApplicationAwsPlatformRetainedSecret {
  /** Stable identity; also the last path segment of the Secrets Manager name. */
  readonly id: string;
  /** Owning component, for example `workflow-engine` or `identity`. */
  readonly owner: string;
  readonly characters?: number;
}

/**
 * In-cluster names the platform's TypeKro tier installs and products bind to.
 * Products read them from the published outputs, never from this module.
 */
export const applicationAwsPlatformConventions = {
  gatewayNamespace: 'platform-gateway',
  gatewayClass: 'platform',
  /** Namespace label naming the one Gateway whose listeners admit its routes. */
  gatewayNamespaceLabel: 'archimancy.com/gateway',
  /** Namespace labels a route's admitted hostname is built from. */
  productNamespaceLabel: 'archimancy.com/product',
  environmentNamespaceLabel: 'archimancy.com/environment',
  /** Optional namespace label admitting a product's declarative CDN hostname on its Gateway HTTPRoutes. */
  cdnHostnameNamespaceLabel: 'archimancy.com/cdn-hostname',
  postgres: { namespace: 'platform-postgres', service: 'platform-rw', port: 5432 },
  /** CNPG's built-in `<cluster>-r` read Service (primary + standbys with zero-downtime failover to primary). */
  postgresReadService: 'platform-r',
  /** CNPG's built-in `<cluster>-ro` standby-only read Service (strictly standby replicas). */
  postgresReadOnlyService: 'platform-ro',
  /** The CloudNativePG Pooler (PgBouncer, transaction mode) for application traffic; its Service is named for it. */
  postgresPooler: { service: 'platform-pooler-rw', port: 5432 },
  /** Optional CloudNativePG `type: 'ro'` Pooler (emitted strictly when `instances >= 3`). */
  postgresReadPooler: { service: 'platform-pooler-ro', port: 5432 },
  /** The CloudNativePG cluster behind `postgres.service` (`<cluster>-rw`). */
  postgresCluster: 'platform',
  /** The cluster's default StorageClass (encrypted gp3 EBS). */
  storageClass: 'gp3',
  eventLog: { namespace: 'platform-nats', service: 'nats', port: 4222 },
  rivet: { namespace: 'platform-rivet', service: 'rivet', port: 6420 },
  workflowEngine: { namespace: 'platform-hatchet', service: 'hatchet-engine', port: 7070 },
  workflowEngineApi: { namespace: 'platform-hatchet', service: 'hatchet-api', port: 8080 },
  kratosAdmin: { namespace: '{project}-{environment}', service: 'identity-kratos-admin', port: 4434 },
  hydraAdmin: { namespace: '{project}-{environment}', service: 'identity-hydra-admin', port: 4445 },
  /** The External Secrets controller's Pod Identity service account. */
  secretsController: { namespace: 'external-secrets', serviceAccount: 'external-secrets' },
  /** Each platform SecretStore's name in its namespace. */
  platformSecretStore: 'retained',
} as const;

/**
 * The retained secrets of the platform's shared installations (the workflow
 * engine and the event log). Per-project identity secrets are retained by
 * each product's own profile, which owns that identity installation.
 */
export const applicationAwsPlatformSharedRetainedSecrets: readonly ApplicationAwsPlatformRetainedSecret[] =
  applicationRetainedSecretInventory
    .filter(({ owner, store }) => store === 'retained-secret' && (owner === 'workflow-engine' || owner === 'event-log'))
    .map(({ owner, id }) => ({ id, owner }));

/**
 * Every product's secrets reader role is named with this prefix, so the
 * platform's External Secrets controller may assume exactly those roles.
 */
export function applicationAwsPlatformTenantRolePrefix(platform: string): string {
  return `${platform}-tenant-`;
}

/**
 * The platform namespace whose SecretStore reads each shared installation's
 * retained secrets, through that installation's own reader role.
 */
export const applicationAwsPlatformRetainedSecretReaders: Readonly<Record<string, string>> = {
  'workflow-engine': applicationAwsPlatformConventions.workflowEngine.namespace,
  'event-log': applicationAwsPlatformConventions.eventLog.namespace,
  rivet: applicationAwsPlatformConventions.rivet.namespace,
  // The shared server's managed roles read their passwords from the product environments' role credentials.
  postgres: applicationAwsPlatformConventions.postgres.namespace,
};

/**
 * The trust condition of every secrets reader role: only the External Secrets
 * controller's Pod Identity session in this cluster may assume it. EKS Pod
 * Identity tags that session with the cluster, namespace and service account,
 * and a SecretStore cannot change them. They cannot say which SecretStore
 * asked, so the SecretStore role admission policy is what keeps one
 * namespace's store from assuming another namespace's role.
 */
export function applicationAwsPlatformSecretsReaderTrust(clusterArn: string): DeploymentJsonObject {
  const controller = applicationAwsPlatformConventions.secretsController;
  return {
    StringEquals: {
      'aws:PrincipalTag/eks-cluster-arn': clusterArn,
      'aws:PrincipalTag/kubernetes-namespace': controller.namespace,
      'aws:PrincipalTag/kubernetes-service-account': controller.serviceAccount,
    },
  };
}

const managedPolicy = (name: string): string => `arn:aws:iam::aws:policy/${name}`;

/**
 * Registered in-cluster composition identities. The Alchemy target supplies
 * an implementation for each one it can apply; a plan naming one without an
 * implementation is refused there, never skipped.
 */
export const applicationAwsPlatformCompositions = {
  flux: 'flux-install',
  certManager: 'cert-manager-dns01',
  externalDns: 'external-dns-route53',
  karpenterSpotPool: 'karpenter-spot-pool',
  karpenterPool: 'karpenter-pool',
  metricsServer: 'metrics-server',
  externalSecrets: 'external-secrets',
  externalSecretsConfinement: 'external-secrets-confinement',
  platformSecretStores: 'platform-secret-stores',
  envoyGateway: 'envoy-gateway',
  awsLoadBalancerController: 'aws-load-balancer-controller',
  defaultStorageClass: 'default-storage-class',
  postgres: 'cnpg-postgres',
  postgresTenants: 'postgres-tenant-databases',
  eventLog: 'nats-event-log',
  rivet: 'rivet-control-plane',
  workflowEngineSetup: 'workflow-engine-setup',
  workflowEngine: 'hatchet-workflow-engine',
  workflowEngineTenants: 'workflow-engine-product-tenants',
} as const;

const letsEncryptProduction = 'https://acme-v02.api.letsencrypt.org/directory';
const publicResolvers = ['1.1.1.1:53', '8.8.8.8:53'] as const;
const stableAddons = ['eks-pod-identity-agent', 'vpc-cni', 'coredns', 'kube-proxy', 'aws-ebs-csi-driver'] as const;
/** Added when a platform backs Postgres up with volume snapshots; the add-on installs the snapshot CRDs and controller. */
const snapshotAddon = 'snapshot-controller';

/** Pure platform spec -> reviewable two-tier AWS plan. Alchemy owns all effects. */
export function compileApplicationAwsPlatformPlan(spec: ApplicationAwsPlatformSpec): ApplicationAwsDeploymentPlan {
  assertLabel(spec.name, 'platform name');
  if (!/^\d{12}$/u.test(spec.accountId)) throw new Error('AWS platform accountId must contain exactly 12 digits.');
  if (!/^[a-z]{2}(?:-gov)?-[a-z]+-\d$/u.test(spec.region)) throw new Error(`AWS platform region ${spec.region} is invalid.`);
  if (spec.availabilityZones.length < 2) throw new Error('AWS platform requires at least two availability zones.');
  for (const zone of spec.availabilityZones) {
    if (!zone.startsWith(spec.region)) throw new Error(`Availability zone ${zone} is not in ${spec.region}.`);
  }
  if (spec.posture !== undefined && !isApplicationDeploymentPosture(spec.posture)) {
    throw new Error(`AWS platform posture ${JSON.stringify(spec.posture)} must be cost or availability.`);
  }
  const posture = spec.posture ?? defaultApplicationPlatformPosture(spec.environments);
  const primaryAvailabilityZone = spec.inCluster?.postgres?.availabilityZone ?? spec.availabilityZones[0] ?? `${spec.region}a`;
  const parent = normalizeDnsName(spec.parentDomain);
  if (!/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u.test(parent)) throw new Error(`Parent domain ${spec.parentDomain} is invalid.`);
  if (spec.environments.length === 0) throw new Error('AWS platform requires at least one environment.');
  const environmentNames = new Set<string>();
  for (const environment of spec.environments) {
    assertLabel(environment.name, 'environment name');
    if (environmentNames.has(environment.name)) throw new Error(`Environment ${environment.name} is declared twice.`);
    environmentNames.add(environment.name);
  }

  const iamPermissionsBoundaryArn = validateIamPermissionsBoundaryArn(spec.iamPermissionsBoundaryArn);
  const resources = new Map<string, ApplicationAwsPlanResource>();
  const name = (suffix: string, limit = 63) => boundedName(`${spec.name}-${suffix}`, limit);
  const cluster = name('cluster', 100);
  const add = (
    tier: ApplicationAwsLifecycleTier,
    id: string,
    service: ApplicationAwsService,
    resourceType: string,
    physicalName: string,
    configuration: DeploymentJsonObject,
    outputs: readonly string[],
    network: ApplicationAwsPlanResource['network'] = 'none',
  ): string => {
    if (resources.has(id)) throw new Error(`AWS platform resource ${id} is declared twice.`);
    const resolvedConfiguration = iamPermissionsBoundaryArn !== undefined && service === 'iam' && resourceType === 'role'
      ? { ...configuration, permissionsBoundary: iamPermissionsBoundaryArn }
      : configuration;
    resources.set(id, {
      id,
      service,
      resourceType,
      physicalName,
      lifecycle: {
        ownership: 'shared',
        deletion: tier === 'retained' ? 'retain' : 'delete',
        adoption: tier === 'retained' ? 'createOrAdoptExact' : 'createOnly',
        tier,
      },
      network,
      configuration: resolvedConfiguration,
      outputs: outputs.map((output) => ({
        name: output,
        sensitivity: /secret/iu.test(output) ? 'sensitive' : 'public',
        persistence: /secret/iu.test(output) ? 'reference' : 'state',
      })),
      provenance: { source: `archimancy.awsPlatform/${spec.name}` },
    });
    return id;
  };
  const ref = (id: string, output: string) => `output://${id}/${output}`;
  const arn = (service: string, resource: string, region = spec.region) => `arn:aws:${service}:${region}:${spec.accountId}:${resource}`;

  // ---- Retained tier ------------------------------------------------------
  const bucketName = (id: string) => boundedName(`${spec.name}-${id}-${spec.accountId}`, 63);
  const seenTableBucketIds = new Set<string>();
  const seenTableBucketNames = new Set<string>();
  const resolvedTableBuckets = (spec.tableBuckets ?? []).map((tableBucket) => {
    assertLabel(tableBucket.id, 'table bucket id');
    if (seenTableBucketIds.has(tableBucket.id)) {
      throw new Error(`S3 Tables bucket id ${tableBucket.id} is declared twice.`);
    }
    seenTableBucketIds.add(tableBucket.id);
    const physicalTableBucketName = tableBucket.name?.trim() || bucketName(tableBucket.id);
    if (!/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/u.test(physicalTableBucketName)) {
      throw new Error(`S3 Tables bucket name ${JSON.stringify(physicalTableBucketName)} must be 3-63 lowercase letters, digits, or hyphens.`);
    }
    if (seenTableBucketNames.has(physicalTableBucketName)) {
      throw new Error(`S3 Tables physical bucket name ${physicalTableBucketName} is declared twice.`);
    }
    seenTableBucketNames.add(physicalTableBucketName);
    const unreferencedFileRemoval = normalizeTableBucketUnreferencedFileRemoval(tableBucket.id, tableBucket.unreferencedFileRemoval);
    return { id: tableBucket.id, physicalName: physicalTableBucketName, unreferencedFileRemoval };
  });
  const tableBucketEncryptionContextArns = resolvedTableBuckets.flatMap((entry) => [
    arn('s3tables', `bucket/${entry.physicalName}`),
    arn('s3tables', `bucket/${entry.physicalName}/*`),
  ]);
  const encryptionKeyPolicy = resolvedTableBuckets.length === 0
    ? undefined
    : {
      Version: '2012-10-17',
      Statement: [
        {
          Sid: 'EnableAccountRootIAM',
          Effect: 'Allow',
          Principal: { AWS: `arn:aws:iam::${spec.accountId}:root` },
          Action: ['kms:*'],
          Resource: '*',
        },
        {
          Sid: 'EnableS3TablesMaintenanceKeyUsage',
          Effect: 'Allow',
          Principal: { Service: 'maintenance.s3tables.amazonaws.com' },
          Action: ['kms:GenerateDataKey', 'kms:Decrypt'],
          Resource: '*',
          Condition: {
            StringLike: {
              'kms:EncryptionContext:aws:s3:arn': tableBucketEncryptionContextArns,
            },
          },
        },
      ],
    };
  const key = add('retained', 'retained.encryption-key', 'kms', 'key', name('platform-key'), {
    description: `Archimancy platform ${spec.name}: encrypts retained backups, objects and secrets.`,
    enableKeyRotation: true,
    deletionWindowDays: 30,
    ...(encryptionKeyPolicy ? { policy: encryptionKeyPolicy } : {}),
  }, ['keyArn', 'keyId']);
  for (const bucket of spec.buckets) {
    assertLabel(bucket.id, 'bucket id');
    const versioning = bucket.versioning ?? true;
    if (typeof versioning !== 'boolean') {
      throw new Error(`Bucket ${bucket.id} versioning must be a boolean.`);
    }
    const encryption = bucket.encryption ?? 'kms';
    if (encryption !== 'kms' && encryption !== 's3') {
      throw new Error(`Bucket ${bucket.id} encryption ${JSON.stringify(String(encryption))} must be 'kms' or 's3'.`);
    }
    const noncurrentDays = bucket.noncurrentVersionExpirationDays
      ?? (bucket.purpose === 'backups' ? applicationAwsPlatformDefaultNoncurrentVersionDays : undefined);
    if (noncurrentDays !== undefined && (!Number.isInteger(noncurrentDays) || noncurrentDays < 1)) {
      throw new Error(`Bucket ${bucket.id} noncurrentVersionExpirationDays must be a positive whole number of days.`);
    }
    const lifecycleRules = normalizeBucketLifecycleRules(bucket.id, bucket.lifecycleRules);
    add('retained', `retained.bucket.${bucket.id}`, 's3', 'bucket', bucketName(bucket.id), {
      purpose: bucket.purpose,
      versioning,
      ...(noncurrentDays === undefined ? {} : { noncurrentVersionExpirationDays: noncurrentDays }),
      ...(lifecycleRules.length === 0 ? {} : { lifecycleRules }),
      publicAccessBlock: true,
      forceDestroy: false,
      ...(encryption === 'kms' ? { encryptionKeyResourceId: key } : {}),
    }, ['bucketName', 'bucketArn']);
  }
  for (const tableBucket of resolvedTableBuckets) {
    add('retained', `retained.table-bucket.${tableBucket.id}`, 's3tables', 'table-bucket', tableBucket.physicalName, {
      encryptionKeyResourceId: key,
      forceDestroy: false,
      ...(tableBucket.unreferencedFileRemoval ? { unreferencedFileRemoval: tableBucket.unreferencedFileRemoval } : {}),
    }, ['tableBucketName', 'tableBucketArn']);
  }
  const protectedMaxImages =
    spec.ecrLifecyclePolicy?.protectedMaxImages ?? applicationAwsPlatformDefaultEcrLifecyclePolicy.protectedMaxImages;
  if (!Number.isInteger(protectedMaxImages) || protectedMaxImages < 1 || protectedMaxImages > 10_000) {
    throw new Error(
      `ECR lifecycle protectedMaxImages ${String(protectedMaxImages)} must be an integer between 1 and 10000.`,
    );
  }
  for (const repository of spec.repositories) {
    if (!/^[a-z0-9]+(?:[._-][a-z0-9]+)*(?:\/[a-z0-9]+(?:[._-][a-z0-9]+)*)*$/u.test(repository)) throw new Error(`ECR repository ${repository} is invalid.`);
    add('retained', `retained.repository.${repository.replaceAll('/', '.')}`, 'ecr', 'repository', repository, {
      imageTagMutability: 'IMMUTABLE_WITH_EXCLUSION',
      imageTagMutabilityExclusionFilters: applicationAwsPlatformDefaultEcrLifecyclePolicy.protectedTagPrefixes.map((prefix) => ({
        filterType: 'WILDCARD' as const,
        filter: `${prefix}*`,
      })),
      scanOnPush: true,
      lifecyclePolicy: {
        untaggedExpirationDays: applicationAwsPlatformDefaultEcrLifecyclePolicy.untaggedExpirationDays,
        protectedTagPrefixes: [...applicationAwsPlatformDefaultEcrLifecyclePolicy.protectedTagPrefixes],
        protectedMaxImages,
        anyImageExpirationDays: applicationAwsPlatformDefaultEcrLifecyclePolicy.anyImageExpirationDays,
      },
    }, ['repositoryUri', 'repositoryArn']);
  }
  const anchor = add('retained', 'retained.anchor-network', 'ec2', 'vpc', name('anchor-vpc'), {
    cidrBlock: spec.network.anchorCidrBlock,
    enableDnsSupport: true,
    enableDnsHostnames: true,
  }, ['vpcId'], 'control-plane');
  const publicZones: string[] = [];
  const recordZones: string[] = [];
  const privateZones: string[] = [];
  for (const environment of spec.environments) {
    const zoneName = `${environment.name}.${parent}`;
    const publicZone = add('retained', `retained.zone.${environment.name}.public`, 'route53', 'hosted-zone', zoneName, {
      zoneName,
      visibility: 'public',
      purpose: environment.dns === 'public' ? 'records-and-challenges' : 'challenges-only',
      forceDestroy: false,
    }, ['hostedZoneId', 'hostedZoneArn', 'nameServers', 'zoneName']);
    publicZones.push(publicZone);
    if (environment.dns === 'public') {
      recordZones.push(publicZone);
      continue;
    }
    const privateZone = add('retained', `retained.zone.${environment.name}.private`, 'route53', 'hosted-zone', zoneName, {
      zoneName,
      visibility: 'private',
      vpcResourceId: anchor,
      purpose: 'records',
      forceDestroy: false,
    }, ['hostedZoneId', 'hostedZoneArn', 'zoneName']);
    privateZones.push(privateZone);
    recordZones.push(privateZone);
  }
  for (const secret of spec.retainedSecrets ?? []) {
    const generated = applicationRetainedSecretInventory.find((entry) => entry.store === 'platform-setup' && entry.owner === secret.owner
      && (entry.id === secret.id || (entry.replaces ?? []).includes(secret.id)));
    if (generated) {
      throw new Error(`Retained secret ${secret.owner}/${secret.id} is generated by the platform's ${secret.owner} setup Job, not by Secrets Manager: remove it from retainedSecrets.`);
    }
    assertLabel(secret.id, 'retained secret id');
    assertLabel(secret.owner, 'retained secret owner');
    add('retained', `retained.secret.${secret.id}`, 'secrets-manager', 'retained-generated-secret', `/${spec.name}/retained/${secret.owner}/${secret.id}`, {
      owner: secret.owner,
      passwordLength: secret.characters ?? 64,
      urlSafe: true,
      encryptionKeyResourceId: key,
    }, ['secretArn']);
  }

  // ---- Retained tier: product environments' database role credentials -----
  // One runtime role (owns the environment's databases) and one provisioner role (creates the environment's
  // workload roles) per product environment on the shared server. Secrets Manager generates each password once
  // under the retained key; the cluster's managed roles and the product's store read them, so a recreate keeps them.
  const tenantEnvironments = postgresTenantEnvironments(spec);
  // The databases whose data a generation reset recreates, recorded in the platform outputs.
  const databaseResets = (spec.inCluster?.postgres?.databases ?? []).flatMap(({ product, environment, id, installation, generation, previousGeneration, allowDataReset }) => {
    if (installation && (generation !== undefined || previousGeneration !== undefined || allowDataReset !== undefined)) {
      throw new Error(`Tenant database ${product}/${environment}/${id} is an installation's; its generation is not managed by the platform.`);
    }
    const reset = databaseGeneration(`${product}/${environment}/${id}`, generation, previousGeneration, allowDataReset);
    return reset.generation === undefined ? [] : [{ product, environment, id, generation: reset.generation, ...(reset.resetFromGeneration !== undefined ? { resetFromGeneration: reset.resetFromGeneration } : {}) }];
  });
  const tenantInstallations = (spec.inCluster?.postgres?.databases ?? [])
    .filter(({ installation }) => installation)
    .map(({ product, environment, id }) => ({
      product, environment, id, credentialsPath: applicationAwsPlatformTenantInstallationDatabaseSecret(product, environment, id),
    }));
  // Application traffic to product databases goes through the pooler, sized once for the whole server.
  const postgresSpec = spec.inCluster?.postgres;
  if (postgresSpec?.secretStore !== undefined && postgresSpec.secretStore !== 'secrets-manager' && postgresSpec.secretStore !== 'ssm-parameter-store') {
    throw new Error(`PLATFORM_POSTGRES_SECRET_STORE_INVALID: inCluster.postgres.secretStore must be 'secrets-manager' or 'ssm-parameter-store', received ${JSON.stringify(postgresSpec.secretStore)}.`);
  }
  const postgresSecretStore = postgresSpec?.secretStore ?? 'secrets-manager';
  const postgresUsesSsm = postgresSecretStore === 'ssm-parameter-store';
  const postgresResources = postgresSpec ? resolveContainerResources(postgresSpec.resources, defaultPostgresInstanceResources, 'Postgres') : undefined;
  const pooledDatabaseNames = (postgresSpec?.databases ?? [])
    .filter(({ installation }) => !installation)
    .map(({ product, environment, id }) => applicationAwsPlatformTenantDatabaseName(product, environment, id));
  const pooledDatabases = pooledDatabaseNames.length;
  if (postgresSpec?.readPooler && (postgresSpec.readPooler.type ?? 'ro') === 'ro' && (postgresSpec.instances ?? 2) < 3) {
    throw new Error(`PLATFORM_POSTGRES_READ_POOLER_REQUIRES_THREE_INSTANCES: inCluster.postgres.readPooler with type 'ro' requires instances >= 3 (2+ standbys) because a standby-only Pooler drops to zero endpoints during a standby restart when instances < 3 (received instances=${postgresSpec.instances ?? 2}).`);
  }
  const poolerSizing = postgresSpec && pooledDatabases > 0
    ? applicationPostgresPoolerSizing({
      maxConnections: postgresSpec.maxConnections ?? 100,
      databases: pooledDatabases,
      databaseNames: pooledDatabaseNames,
      environments: tenantEnvironments.length,
      installations: tenantInstallations.length + (spec.inCluster?.workflowEngine ? 1 : 0),
      ...(postgresResources?.limits.memory !== undefined ? { memoryLimit: postgresResources.limits.memory } : {}),
      ...(postgresSpec.pooler?.instances !== undefined ? { instances: postgresSpec.pooler.instances } : {}),
      ...(postgresSpec.pooler?.defaultPoolSize !== undefined ? { defaultPoolSize: postgresSpec.pooler.defaultPoolSize } : {}),
      ...(postgresSpec.pooler?.maxDbConnections !== undefined ? { maxDbConnections: postgresSpec.pooler.maxDbConnections } : {}),
      ...(postgresSpec.pooler?.databaseOverrides !== undefined ? { databaseOverrides: postgresSpec.pooler.databaseOverrides } : {}),
      ...(postgresSpec.pooler?.serverIdleTimeout !== undefined ? { serverIdleTimeout: postgresSpec.pooler.serverIdleTimeout } : {}),
      ...(postgresSpec.pooler?.reservePoolSize !== undefined ? { reservePoolSize: postgresSpec.pooler.reservePoolSize } : {}),
      ...(postgresSpec.pooler?.reservePoolTimeout !== undefined ? { reservePoolTimeout: postgresSpec.pooler.reservePoolTimeout } : {}),
      ...(postgresSpec.directReadConnectionsByDatabase !== undefined ? { directReadConnectionsByDatabase: postgresSpec.directReadConnectionsByDatabase } : {}),
      ...(postgresSpec.readPooler !== undefined ? { readPooler: postgresSpec.readPooler } : {}),
    })
    : undefined;
  for (const tenant of tenantEnvironments) {
    for (const role of tenant.credentials) {
      if (postgresUsesSsm) {
        add('retained', role.id, 'ssm', 'retained-generated-secret', role.secretName, {
          owner: 'postgres',
          username: role.name,
          passwordLength: 48,
          urlSafe: true,
          encryptionKeyResourceId: key,
        }, ['parameterArn']);
      } else {
        add('retained', role.id, 'secrets-manager', 'retained-generated-secret', role.secretName, {
          owner: 'postgres',
          username: role.name,
          passwordLength: 48,
          urlSafe: true,
          encryptionKeyResourceId: key,
        }, ['secretArn']);
      }
    }
  }

  // ---- Retained tier: saved wildcard certificates ---------------------------
  // Let's Encrypt issues at most five duplicate certificates a week, and every
  // recreate would issue each environment's wildcard again. With the internal
  // Gateway and External Secrets in the cluster, each issued certificate is
  // saved to its own retained secret and restored from it on recreate. The
  // platform creates each secret empty; the cluster writes it.
  const persistCertificatesInSecretsManager = spec.inCluster?.envoyGateway?.persistCertificatesInSecretsManager;
  if (persistCertificatesInSecretsManager !== undefined && typeof persistCertificatesInSecretsManager !== 'boolean') {
    throw new Error(`ENVOY_GATEWAY_PERSIST_CERTIFICATES_INVALID: inCluster.envoyGateway.persistCertificatesInSecretsManager must be a boolean, received ${JSON.stringify(persistCertificatesInSecretsManager)}.`);
  }
  const keepsCertificates = Boolean(
    spec.inCluster?.envoyGateway
      && spec.inCluster.externalSecrets
      && persistCertificatesInSecretsManager !== false,
  );
  const retainedCertificates = keepsCertificates
    ? spec.environments.filter(({ dns }) => dns === 'split-horizon').map(({ name: environment }) => ({
        environment,
        id: add('retained', `retained.certificate.${environment}`, 'secrets-manager', 'retained-certificate', applicationAwsPlatformRetainedCertificateSecret(spec.name, environment), {
          encryptionKeyResourceId: key,
          // External Secrets writes only a secret carrying its own management tag.
          tags: { 'managed-by': 'external-secrets' },
        }, ['secretArn']),
        name: applicationAwsPlatformRetainedCertificateSecret(spec.name, environment),
      }))
    : [];

  // ---- Retained tier: the shared inbox ------------------------------------
  const compileInbox = (declared: ApplicationAwsPlatformInbox) => {
    assertLabel(declared.subdomain, 'inbox subdomain');
    if (environmentNames.has(declared.subdomain)) throw new Error(`Inbox subdomain ${declared.subdomain} is also an environment name; each needs its own zone.`);
    if (spec.buckets.some(({ id }) => id === 'inbox')) throw new Error('Bucket id inbox is reserved for the inbox bucket.');
    const domain = `${declared.subdomain}.${parent}`;
    if (declared.addresses.length === 0) throw new Error('The inbox must declare at least one address.');
    const localParts = new Set<string>();
    for (const { localPart, purpose } of declared.addresses) {
      if (!/^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/u.test(localPart)) throw new Error(`Inbox address local part ${localPart} is invalid.`);
      if (localParts.has(localPart)) throw new Error(`Inbox address ${localPart}@${domain} is declared twice.`);
      if (!purpose.trim()) throw new Error(`Inbox address ${localPart}@${domain} needs a purpose.`);
      localParts.add(localPart);
    }
    const noncurrentDays = declared.noncurrentVersionExpirationDays ?? applicationAwsPlatformDefaultNoncurrentVersionDays;
    if (!Number.isInteger(noncurrentDays) || noncurrentDays < 1) throw new Error('Inbox noncurrentVersionExpirationDays must be a positive whole number of days.');
    const prefix = applicationAwsPlatformInboxPrefix;
    const ruleName = name(`inbox-${declared.subdomain}`, 64);
    const physicalBucket = bucketName('inbox');
    const zone = add('retained', 'retained.inbox.zone', 'route53', 'hosted-zone', domain, {
      zoneName: domain,
      visibility: 'public',
      purpose: 'mail',
      forceDestroy: false,
    }, ['hostedZoneId', 'hostedZoneArn', 'nameServers', 'zoneName']);
    // SSE-S3, not the retained KMS key: SES writes as its service principal,
    // which SSE-KMS would have to be granted in the key policy.
    const bucket = add('retained', 'retained.inbox.bucket', 's3', 'bucket', physicalBucket, {
      purpose: 'inbox',
      versioning: true,
      noncurrentVersionExpirationDays: noncurrentDays,
      publicAccessBlock: true,
      forceDestroy: false,
      sesDelivery: {
        prefix,
        sourceAccount: spec.accountId,
        // The rule set is looked up at apply time (the active one, if any), so only the rule name is fixed.
        sourceArn: arn('ses', `receipt-rule-set/*:receipt-rule/${ruleName}`),
      },
    }, ['bucketName', 'bucketArn']);
    const identity = addApplicationAwsSesDomainIdentity((...args) => add('retained', ...args), {
      prefix: 'retained.inbox', domain, zone: { hostedZoneResourceId: zone },
    });
    const mx = add('retained', 'retained.inbox.mx', 'route53', 'record', domain, {
      hostedZoneResourceId: zone,
      recordName: domain,
      recordType: 'MX',
      ttlSeconds: 300,
      values: [`10 inbound-smtp.${spec.region}.amazonaws.com`],
    }, []);
    // Adds the rule to the account's active rule set if there is one, and
    // only otherwise creates this set and makes it active (see the lowering).
    const ruleSet = add('retained', 'retained.inbox.rule-set', 'ses', 'receipt-rule-set', name('inbox', 64), {
      activation: 'use-active-or-create-and-activate',
    }, ['ruleSetName', 'created']);
    add('retained', 'retained.inbox.rule', 'ses', 'receipt-rule', ruleName, {
      ruleSetResourceId: ruleSet,
      recipients: [domain],
      bucketResourceId: bucket,
      objectKeyPrefix: prefix,
      identityResourceId: identity,
      mxResourceId: mx,
      scanEnabled: true,
      tlsPolicy: 'Require',
    }, ['ruleName', 'ruleSetName']);
    // For a later mail connector: reads received messages only.
    const reader = podIdentityRole(add, 'inbox.reader.role', name('inbox-reader', 64), {
      statements: [
        { effect: 'Allow', actions: ['s3:GetObject'], resources: [`arn:aws:s3:::${physicalBucket}/${prefix}*`] },
        { effect: 'Allow', actions: ['s3:ListBucket'], resources: [ref(bucket, 'bucketArn')], conditions: { StringLike: { 's3:prefix': [`${prefix}*`] } } },
      ],
    });
    return {
      domain,
      zone,
      bucket,
      reader,
      prefix,
      addresses: declared.addresses.map(({ localPart, purpose }) => ({ address: `${localPart}@${domain}`, purpose })),
    };
  };
  const inbox = spec.inbox ? compileInbox(spec.inbox) : undefined;

  // ---- Disposable tier: workload network and NAT instance -----------------
  const vpc = add('disposable', 'foundation.network', 'ec2', 'vpc', name('vpc'), {
    cidrBlock: spec.network.cidrBlock,
    enableDnsSupport: true,
    enableDnsHostnames: true,
  }, ['vpcId'], 'control-plane');
  const internetGateway = add('disposable', 'foundation.internet-gateway', 'ec2', 'internet-gateway', name('igw'), { vpcResourceId: vpc }, ['internetGatewayId'], 'public');
  const publicRouteTable = add('disposable', 'foundation.route-table.public', 'ec2', 'route-table', name('public'), { vpcResourceId: vpc }, ['routeTableId'], 'public');
  const privateRouteTable = add('disposable', 'foundation.route-table.private', 'ec2', 'route-table', name('private'), { vpcResourceId: vpc }, ['routeTableId'], 'private');
  add('disposable', 'foundation.route.public-default', 'ec2', 'route', name('public-default'), {
    routeTableResourceId: publicRouteTable,
    gatewayResourceId: internetGateway,
    destinationCidrBlock: '0.0.0.0/0',
  }, [], 'public');
  const zones = spec.availabilityZones.slice(0, 3);
  const publicSubnets: string[] = [];
  const publicSubnetCidrs: string[] = [];
  const privateSubnets: string[] = [];
  const privateSubnetCidrs: string[] = [];
  for (const [index, zone] of zones.entries()) {
    for (const visibility of ['public', 'private'] as const) {
      const cidrBlock = subnetCidr(spec.network.cidrBlock, visibility === 'public' ? index : index + 8);
      const subnet = add('disposable', `foundation.subnet.${visibility}.${index + 1}`, 'ec2', 'subnet', name(`${visibility}-${index + 1}`), {
        vpcResourceId: vpc,
        availabilityZone: zone,
        cidrBlock,
        mapPublicIpOnLaunch: visibility === 'public',
        tags: visibility === 'public'
          ? { 'kubernetes.io/role/elb': '1' }
          : { 'kubernetes.io/role/internal-elb': '1', 'karpenter.sh/discovery': cluster },
      }, ['subnetId'], visibility);
      (visibility === 'public' ? publicSubnets : privateSubnets).push(subnet);
      (visibility === 'public' ? publicSubnetCidrs : privateSubnetCidrs).push(cidrBlock);
      add('disposable', `${subnet}.route-table-association`, 'ec2', 'route-table-association', name(`${visibility}-${index + 1}-rta`), {
        routeTableResourceId: visibility === 'public' ? publicRouteTable : privateRouteTable,
        subnetResourceId: subnet,
      }, [], visibility);
    }
  }
  add('disposable', 'foundation.endpoint.s3', 'ec2', 'vpc-endpoint', name('s3-endpoint'), {
    vpcResourceId: vpc,
    serviceName: `com.amazonaws.${spec.region}.s3`,
    endpointType: 'gateway',
    routeTableResourceIds: [privateRouteTable, publicRouteTable],
  }, ['vpcEndpointId'], 'private');
  const natSecurityGroup = add('disposable', 'foundation.nat.security-group', 'ec2', 'security-group', name('nat'), {
    vpcResourceId: vpc,
    description: 'NAT instance: forwards private subnet egress',
    ingressRules: [{ protocol: '-1', cidr: spec.network.cidrBlock }],
    egressRules: [{ protocol: '-1', cidr: '0.0.0.0/0' }],
  }, ['securityGroupId'], 'public');
  const natAvailabilityZone = spec.network.nat.availabilityZone;
  const natZoneIndex = natAvailabilityZone === undefined ? 0 : zones.indexOf(natAvailabilityZone);
  if (natZoneIndex < 0) {
    throw new Error(`NAT_AVAILABILITY_ZONE_INVALID: network.nat.availabilityZone ${JSON.stringify(natAvailabilityZone)} must be one of availabilityZones (${zones.join(', ')}).`);
  }
  const natSubnet = publicSubnets[natZoneIndex] ?? fail('public subnet');
  const natInterface = add('disposable', 'foundation.nat.interface', 'ec2', 'network-interface', name('nat-eni'), {
    subnetResourceId: natSubnet,
    securityGroupResourceIds: [natSecurityGroup],
    sourceDestCheck: false,
    description: 'Fixed NAT interface; the private default route targets it',
  }, ['networkInterfaceId', 'networkInterfaceArn'], 'public');
  add('disposable', 'foundation.route.private-default', 'ec2', 'route', name('private-default'), {
    routeTableResourceId: privateRouteTable,
    networkInterfaceResourceId: natInterface,
    destinationCidrBlock: '0.0.0.0/0',
  }, [], 'private');
  const natRole = add('disposable', 'foundation.nat.role', 'iam', 'role', name('nat', 64), {
    assumeService: 'ec2.amazonaws.com',
    managedPolicyArns: [managedPolicy('AmazonSSMManagedInstanceCore')],
    statements: [
      {
        effect: 'Allow',
        actions: ['ec2:AttachNetworkInterface'],
        resources: [arn('ec2', 'network-interface/*')],
        conditions: {
          StringEquals: {
            'aws:ResourceTag/archimancy.com/application': spec.name,
            'aws:ResourceTag/archimancy.com/environment': 'platform',
            'aws:ResourceTag/archimancy.com/resource-id': natInterface,
          },
        },
      },
      { effect: 'Allow', actions: ['ec2:AttachNetworkInterface'], resources: [arn('ec2', 'instance/*')] },
      { effect: 'Allow', actions: ['ec2:ModifyInstanceAttribute'], resources: [arn('ec2', 'instance/*')], conditions: { StringEquals: { 'aws:ResourceTag/archimancy.com/nat': spec.name } } },
      { effect: 'Allow', actions: ['ec2:DescribeNetworkInterfaces'], resources: ['*'] },
    ],
  }, ['roleArn', 'roleName']);
  const natProfile = add('disposable', 'foundation.nat.instance-profile', 'iam', 'instance-profile', name('nat', 128), { roleResourceId: natRole }, ['instanceProfileName', 'instanceProfileArn']);
  const natTemplate = add('disposable', 'foundation.nat.launch-template', 'autoscaling', 'launch-template', name('nat'), {
    imageId: spec.network.nat.imageId,
    instanceType: spec.network.nat.instanceType,
    instanceProfileResourceId: natProfile,
    securityGroupResourceIds: [natSecurityGroup],
    associatePublicIpAddress: true,
    natInterfaceResourceId: natInterface,
    userDataTemplate: 'nat-instance/v1',
    // Launch template tags reach the instance (the group's tags do not), and the role's
    // ModifyInstanceAttribute grant is conditioned on this one.
    tags: { 'archimancy.com/nat': spec.name },
  }, ['launchTemplateId']);
  add('disposable', 'foundation.nat.group', 'autoscaling', 'group', name('nat'), {
    launchTemplateResourceId: natTemplate,
    // The fixed interface is zonal, so the group of one lives in its subnet.
    subnetResourceIds: [natSubnet],
    minSize: 1,
    maxSize: 1,
    desiredCapacity: 1,
    // Wait for a replacement NAT interface before updating or refreshing the group.
    natInterfaceResourceId: natInterface,
    // Its public address needs the internet gateway, which is detached only after the instance is gone.
    internetGatewayResourceId: internetGateway,
    // And the public default route and the public subnets' associations to it: without them the
    // instance cannot forward private egress (IAM, ECR, STS) to the internet, so a teardown deletes
    // them only after the group, which is itself deleted after the nodes and the in-cluster tier.
    internetRouteResourceIds: ['foundation.route.public-default', ...publicSubnets.map((subnet) => `${subnet}.route-table-association`)],
    tags: { 'archimancy.com/nat': spec.name },
  }, ['autoScalingGroupName'], 'public');
  for (const privateZone of privateZones) {
    add('disposable', `${privateZone.replace(/^retained\./u, 'dns.')}.workload-association`, 'route53', 'zone-vpc-association', name(`${privateZone}-assoc`), {
      hostedZoneResourceId: privateZone,
      vpcResourceId: vpc,
    }, []);
  }

  // ---- Disposable tier: EKS cluster and stable node group ------------------
  const clusterRole = add('disposable', 'cluster.role', 'iam', 'role', name('cluster', 64), {
    assumeService: 'eks.amazonaws.com',
    assumeActions: ['sts:AssumeRole', 'sts:TagSession'],
    managedPolicyArns: [managedPolicy('AmazonEKSClusterPolicy')],
  }, ['roleArn', 'roleName']);
  const nodeSecurityGroup = add('disposable', 'cluster.node-security-group', 'ec2', 'security-group', name('nodes'), {
    vpcResourceId: vpc,
    description: 'Cluster nodes and control-plane interfaces',
    // Inline only: Alchemy's security group reconcile replaces every rule on
    // the group, so a separate rule resource on it would be revoked by each
    // update. The VPC range covers the group itself, the EKS cluster security
    // group's members and the control-plane interfaces.
    ingressRules: [{ protocol: '-1', cidr: spec.network.cidrBlock }],
    egressRules: [{ protocol: '-1', cidr: '0.0.0.0/0' }],
    tags: { 'karpenter.sh/discovery': cluster },
  }, ['securityGroupId'], 'private');
  const allowedClusterLogTypes = new Set<ApplicationAwsEksClusterLogType>(['api', 'audit', 'authenticator', 'controllerManager', 'scheduler']);
  const clusterLogging: readonly ApplicationAwsEksClusterLogType[] = spec.cluster.logging !== undefined
    ? (() => {
        if (new Set(spec.cluster.logging).size !== spec.cluster.logging.length) {
          throw new Error('Cluster logging must not contain duplicate log types.');
        }
        for (const logType of spec.cluster.logging) {
          if (!allowedClusterLogTypes.has(logType)) {
            throw new Error(`Cluster logging type ${JSON.stringify(String(logType))} is not supported.`);
          }
        }
        return [...spec.cluster.logging];
      })()
    : posture === 'cost'
      ? ['authenticator']
      : ['api', 'audit', 'authenticator'];
  const eks = add('disposable', 'cluster', 'eks', 'cluster', cluster, {
    version: spec.cluster.version,
    roleResourceId: clusterRole,
    subnetResourceIds: privateSubnets,
    securityGroupResourceIds: [nodeSecurityGroup],
    endpointPublicAccess: true,
    endpointPrivateAccess: true,
    authenticationMode: 'API',
    // Applies to the next cluster; a destroy is not blocked by it.
    deletionProtection: false,
    logging: [...clusterLogging],
  }, ['clusterName', 'clusterArn', 'endpoint', 'certificateAuthorityData', 'clusterSecurityGroupId', 'connection'], 'private');
  // The EKS-created cluster security group is not an Alchemy security group, so a rule resource on it is stable.
  add('disposable', 'cluster.security-group.from-nodes', 'ec2', 'security-group-rule', name('cluster-from-nodes'), {
    groupOutputReference: ref(eks, 'clusterSecurityGroupId'),
    referencedSecurityGroupResourceId: nodeSecurityGroup,
    type: 'ingress',
    protocol: '-1',
    description: 'Karpenter nodes to managed nodes and control plane',
  }, [], 'private');
  const stableNodeRole = add('disposable', 'cluster.stable-node-role', 'iam', 'role', name('stable-node', 64), {
    assumeService: 'ec2.amazonaws.com',
    managedPolicyArns: nodePolicies(),
  }, ['roleArn', 'roleName']);
  const stable = spec.cluster.stableNodeGroup;
  if (stable.minSize < 1 || stable.minSize > stable.desiredSize || stable.desiredSize > stable.maxSize) throw new Error('Stable node group sizes must satisfy 1 <= min <= desired <= max.');
  const selectZoneSubset = (requested: readonly string[] | undefined, label: string): readonly string[] => {
    if (requested === undefined) return [...zones];
    if (requested.length === 0 || new Set(requested).size !== requested.length) {
      throw new Error(`${label} availabilityZones must be a non-empty list of distinct zones.`);
    }
    for (const zone of requested) {
      if (!zones.includes(zone)) throw new Error(`${label} availabilityZone ${zone} must be one of the platform availabilityZones (${zones.join(', ')}).`);
    }
    return [...requested];
  };
  const stableZones = selectZoneSubset(stable.availabilityZones, 'Stable node group');
  const stableSubnets = zones.flatMap((zone, index) => (stableZones.includes(zone) && privateSubnets[index] ? [privateSubnets[index]] : []));
  const stableGroup = add('disposable', 'cluster.nodegroup.stable', 'eks', 'nodegroup', name('stable'), {
    clusterResourceId: eks,
    // EKS sizes a managed node's pod limit from the VPC CNI's settings when the group is created,
    // so the add-on and its prefix delegation come first.
    afterResourceId: 'addon.vpc-cni',
    // Nodes need egress to join and to pull images, until the in-cluster tier is removed: the group
    // is created after the NAT instance and deleted before it.
    egressResourceId: 'foundation.nat.group',
    // The private subnets' path to it too: a teardown deletes these only after
    // the nodes, so in-cluster finalizers that call AWS still reach it.
    egressRouteResourceIds: ['foundation.route.private-default', ...privateSubnets.map((subnet) => `${subnet}.route-table-association`)],
    nodeRoleResourceId: stableNodeRole,
    subnetResourceIds: stableSubnets,
    instanceTypes: [...stable.instanceTypes],
    amiType: stable.amiType,
    capacityType: 'ON_DEMAND',
    minSize: stable.minSize,
    maxSize: stable.maxSize,
    desiredSize: stable.desiredSize,
    diskSizeGiB: stable.diskSizeGiB ?? 20,
    labels: { [stable.taint.key]: stable.taint.value },
    taints: [{ key: stable.taint.key, value: stable.taint.value, effect: 'NO_SCHEDULE' }],
  }, ['nodegroupName', 'nodegroupArn'], 'private');
  const accessEntries: NonNullable<ApplicationAwsPlatformCluster['accessEntries']> = [
    ...(spec.cluster.administratorPrincipalArns ?? []).map(principalArn => ({
      principalArn,
      policyArn: 'arn:aws:eks::aws:cluster-access-policy/AmazonEKSClusterAdminPolicy',
    })),
    ...(spec.cluster.accessEntries ?? []),
  ];
  const accessPrincipals = new Set<string>();
  for (const { principalArn, policyArn, namespaces, adoptExisting } of accessEntries) {
    if (!/^arn:aws:iam::\d{12}:(?:role|user)\/[\w+=,.@/-]+$/u.test(principalArn)) throw new Error(`EKS access principal ${principalArn} is not an IAM role or user ARN.`);
    if (!/^arn:aws:eks::aws:cluster-access-policy\/[A-Za-z0-9]+$/u.test(policyArn)) throw new Error(`EKS access policy ${policyArn} is not a cluster access policy ARN.`);
    if (accessPrincipals.has(principalArn)) throw new Error(`Duplicate EKS access entry for ${principalArn}.`);
    if (namespaces?.length === 0) throw new Error(`EKS access entry for ${principalArn} requires at least one namespace when scoped.`);
    accessPrincipals.add(principalArn);
    // EKS reports cluster associations with an empty namespaces array. Alchemy
    // compares the serialized scope and disassociates a mismatched policy by ARN.
    const scope = namespaces
      ? { type: 'namespace', namespaces: [...namespaces].sort() }
      : { type: 'cluster', namespaces: [] };
    add('disposable', `cluster.access.${hash(principalArn, 10)}`, 'eks', 'access-entry', name(`admin-${hash(principalArn, 8)}`), {
      clusterResourceId: eks,
      principalArn,
      type: 'STANDARD',
      accessPolicies: [{ policyArn, accessScope: scope }],
      ...(adoptExisting === true ? { adoptExisting: true } : {}),
    }, []);
  }

  // ---- Disposable tier: managed add-ons -----------------------------------
  const tolerations = [{ key: stable.taint.key, operator: 'Equal', value: stable.taint.value, effect: 'NoSchedule' }];
  const ebsRole = podIdentityRole(add, 'addon.aws-ebs-csi-driver.role', name('ebs-csi', 64), { managedPolicyArns: [managedPolicy('AmazonEBSCSIDriverPolicyV2')] });
  const addons: readonly string[] = [...stableAddons, ...(spec.inCluster?.postgres?.backup?.volumeSnapshots ? [snapshotAddon] : [])];
  for (const addon of addons) {
    // Prefix delegation: without it a small node holds a handful of pods (8 on an m7g.medium,
    // fewer than the platform's own controllers need across three nodes).
    const configurationValues: DeploymentJsonObject | undefined = addon === 'vpc-cni'
      ? { enableNetworkPolicy: 'true', env: { ENABLE_PREFIX_DELEGATION: 'true', WARM_PREFIX_TARGET: '1' } }
      : addon === 'coredns' || addon === snapshotAddon
        ? { tolerations }
        : addon === 'aws-ebs-csi-driver'
          ? { controller: { tolerations } }
          : undefined;
    add('disposable', `addon.${addon}`, 'eks', 'addon', addon, {
      clusterResourceId: eks,
      addonName: addon,
      ...(spec.cluster.addonVersions?.[addon] ? { addonVersion: spec.cluster.addonVersions[addon] } : {}),
      // The stable node group must exist before add-ons that schedule pods.
      ...(addon === 'eks-pod-identity-agent' || addon === 'vpc-cni' || addon === 'kube-proxy' ? {} : { afterResourceId: stableGroup }),
      ...(configurationValues ? { configurationValues } : {}),
      ...(addon === 'aws-ebs-csi-driver'
        ? { podIdentityAssociations: [{ serviceAccount: 'ebs-csi-controller-sa', roleResourceId: ebsRole }] }
        : {}),
      resolveConflicts: 'OVERWRITE',
    }, ['addonName', 'addonArn']);
  }
  const podIdentityKeys = new Set<string>();
  const podIdentityRoleNames = new Set<string>();
  for (const association of spec.cluster.podIdentityAssociations ?? []) {
    if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(association.namespace)) {
      throw new Error(`EKS Pod Identity namespace ${association.namespace} must be a valid Kubernetes DNS label.`);
    }
    if (!/^[a-z0-9](?:[a-z0-9.-]{0,251}[a-z0-9])?$/u.test(association.serviceAccount) || association.serviceAccount.includes('..')) {
      throw new Error(`EKS Pod Identity serviceAccount ${association.serviceAccount} must be a valid Kubernetes name.`);
    }
    const associationKey = `${association.namespace}/${association.serviceAccount}`;
    if (podIdentityKeys.has(associationKey)) {
      throw new Error(`Duplicate EKS Pod Identity association for ${associationKey}.`);
    }
    podIdentityKeys.add(associationKey);
    const hasRoleArn = association.roleArn !== undefined;
    const hasInlineRole = association.role !== undefined;
    if (hasRoleArn === hasInlineRole) {
      throw new Error(`EKS Pod Identity association for ${associationKey} must specify exactly one of roleArn or role.`);
    }
    const associationHash = hash(associationKey, 10);
    let roleBinding: DeploymentJsonObject;
    if (association.role) {
      if (!/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u.test(association.role.nameSuffix)) {
        throw new Error(`EKS Pod Identity role nameSuffix ${association.role.nameSuffix} must be a lowercase DNS label.`);
      }
      const roleName = name(association.role.nameSuffix, 64);
      if (podIdentityRoleNames.has(roleName)) {
        throw new Error(`Duplicate EKS Pod Identity role name ${roleName}.`);
      }
      podIdentityRoleNames.add(roleName);
      const statements: DeploymentJsonObject[] = [];
      for (const statement of association.role.statements ?? []) {
        const effect = statement.effect ?? 'Allow';
        if (effect !== 'Allow' && effect !== 'Deny') {
          throw new Error(`EKS Pod Identity role ${roleName} statement effect must be Allow or Deny.`);
        }
        if (!Array.isArray(statement.actions) || statement.actions.length === 0 || statement.actions.some((action) => typeof action !== 'string' || action.length === 0)) {
          throw new Error(`EKS Pod Identity role ${roleName} statement must declare at least one IAM action.`);
        }
        if (!Array.isArray(statement.resources) || statement.resources.length === 0 || statement.resources.some((resource) => typeof resource !== 'string' || resource.length === 0)) {
          throw new Error(`EKS Pod Identity role ${roleName} statement must declare at least one IAM resource.`);
        }
        statements.push({
          effect,
          actions: [...statement.actions],
          resources: [...statement.resources],
          ...(statement.conditions && Object.keys(statement.conditions).length > 0 ? { conditions: statement.conditions } : {}),
        });
      }
      const managedPolicyArns = association.role.managedPolicyArns ?? [];
      for (const policyArn of managedPolicyArns) {
        if (!/^arn:aws:iam::(?:aws|\d{12}):policy\/[\w+=,.@/-]+$/u.test(policyArn)) {
          throw new Error(`EKS Pod Identity role ${roleName} managedPolicyArn ${policyArn} must be an IAM policy ARN.`);
        }
      }
      const roleResourceId = podIdentityRole(add, `cluster.pod-identity.${associationHash}.role`, roleName, {
        ...(statements.length > 0 ? { statements } : {}),
        ...(managedPolicyArns.length > 0 ? { managedPolicyArns } : {}),
      });
      roleBinding = { roleResourceId };
    } else {
      if (!/^arn:aws:iam::\d{12}:role\/[\w+=,.@/-]+$/u.test(association.roleArn)) {
        throw new Error(`EKS Pod Identity roleArn ${association.roleArn} must be an IAM role ARN.`);
      }
      roleBinding = { roleArn: association.roleArn };
    }
    add('disposable', `cluster.pod-identity.${associationHash}`, 'eks', 'pod-identity-association', name(`pod-id-${hash(associationKey, 8)}`), {
      clusterResourceId: eks,
      namespace: association.namespace,
      serviceAccount: association.serviceAccount,
      ...roleBinding,
      afterResourceId: 'addon.eks-pod-identity-agent',
      ...(association.adoptExisting === true ? { adoptExisting: true } : {}),
    }, ['associationArn']);
  }
  const cloudWatch = spec.inCluster?.cloudWatch;
  const accessLogs = cloudWatch ? applicationAwsPlatformAccessLogs(cloudWatch) : [];
  if (accessLogs.length > 0 && !spec.inCluster?.envoyGateway) throw new Error('CloudWatch gateway access logs require Envoy Gateway.');
  if (cloudWatch) {
    const logGroup = accessLogs.length > 0 ? `/archimancy/${spec.name}/gateway-access` : undefined;
    const logGroupResourceId = logGroup && add('retained', 'retained.gateway-access-logs', 'cloudwatch', 'log-group',
      logGroup, { retentionDays: 14 }, ['logGroupName', 'logGroupArn']);
    const role = podIdentityRole(add, 'addon.cloudwatch.role', name('cloudwatch', 64), { managedPolicyArns: [managedPolicy('CloudWatchAgentServerPolicy')] });
    add('disposable', 'addon.cloudwatch', 'eks', 'addon', 'amazon-cloudwatch-observability', {
      clusterResourceId: eks,
      addonName: 'amazon-cloudwatch-observability',
      addonVersion: cloudWatch.version,
      afterResourceId: 'addon.eks-pod-identity-agent',
      nodegroupResourceId: stableGroup,
      ...(logGroupResourceId ? { logGroupResourceId } : {}),
      configurationValues: applicationAwsPlatformCloudWatchAddon(applicationAwsPlatformConventions.gatewayNamespace, logGroup),
      podIdentityAssociations: [{ serviceAccount: 'cloudwatch-agent', roleResourceId: role }],
    }, ['clusterName', 'addonArn']);
  }

  // ---- Disposable tier: Karpenter AWS side --------------------------------
  const karpenterNamespace = spec.karpenter?.namespace ?? 'kube-system';
  const karpenterServiceAccount = spec.karpenter?.serviceAccount ?? 'karpenter';
  const karpenterNodeRole = add('disposable', 'karpenter.node-role', 'iam', 'role', name('karpenter-node', 64), {
    assumeService: 'ec2.amazonaws.com',
    managedPolicyArns: nodePolicies(),
  }, ['roleArn', 'roleName']);
  const karpenterAccessEntry = add('disposable', 'karpenter.node-access-entry', 'eks', 'access-entry', name('karpenter-node'), {
    clusterResourceId: eks,
    principalResourceId: karpenterNodeRole,
    type: 'EC2_LINUX',
  }, []);
  const queue = add('disposable', 'karpenter.interruption-queue', 'sqs', 'queue', name('karpenter-interruption', 80), {
    encrypted: true,
    retentionSeconds: 300,
    allowEventBridge: true,
  }, ['queueArn', 'queueUrl', 'queueName'], 'private');
  const interruptionEvents: readonly (readonly [string, DeploymentJsonObject])[] = [
    ['spot-interruption', { source: ['aws.ec2'], 'detail-type': ['EC2 Spot Instance Interruption Warning'] }],
    ['rebalance', { source: ['aws.ec2'], 'detail-type': ['EC2 Instance Rebalance Recommendation'] }],
    ['instance-state-change', { source: ['aws.ec2'], 'detail-type': ['EC2 Instance State-change Notification'] }],
    ['scheduled-change', { source: ['aws.health'], 'detail-type': ['AWS Health Event'] }],
  ];
  for (const [event, eventPattern] of interruptionEvents) {
    add('disposable', `karpenter.rule.${event}`, 'eventbridge', 'rule', name(`karpenter-${event}`, 64), {
      eventPattern,
      targetResourceId: queue,
    }, ['ruleArn']);
  }
  const ec2Created = ['fleet/*', 'instance/*', 'volume/*', 'network-interface/*', 'launch-template/*', 'spot-instances-request/*'].map((resource) => arn('ec2', resource));
  const karpenterController = podIdentityRole(add, 'karpenter.controller-role', name('karpenter-controller', 64), {
    statements: [
      { effect: 'Allow', actions: ['ec2:RunInstances', 'ec2:CreateFleet'], resources: [`arn:aws:ec2:${spec.region}::image/*`, `arn:aws:ec2:${spec.region}::snapshot/*`, arn('ec2', 'security-group/*'), arn('ec2', 'subnet/*'), arn('ec2', 'capacity-reservation/*')] },
      { effect: 'Allow', actions: ['ec2:RunInstances', 'ec2:CreateFleet', 'ec2:CreateLaunchTemplate'], resources: ec2Created, conditions: { StringEquals: { [`aws:RequestTag/kubernetes.io/cluster/${cluster}`]: 'owned' } } },
      // Launching from a launch template Karpenter created earlier (its NodeClass validation does this too).
      { effect: 'Allow', actions: ['ec2:RunInstances', 'ec2:CreateFleet'], resources: [arn('ec2', 'launch-template/*')], conditions: { StringEquals: { [`aws:ResourceTag/kubernetes.io/cluster/${cluster}`]: 'owned' }, StringLike: { 'aws:ResourceTag/karpenter.sh/nodepool': '*' } } },
      { effect: 'Allow', actions: ['ec2:CreateTags'], resources: ec2Created, conditions: { StringEquals: { [`aws:RequestTag/kubernetes.io/cluster/${cluster}`]: 'owned', 'ec2:CreateAction': ['RunInstances', 'CreateFleet', 'CreateLaunchTemplate'] } } },
      { effect: 'Allow', actions: ['ec2:CreateTags'], resources: [arn('ec2', 'instance/*')], conditions: { StringEquals: { [`aws:ResourceTag/kubernetes.io/cluster/${cluster}`]: 'owned' } } },
      { effect: 'Allow', actions: ['ec2:TerminateInstances', 'ec2:DeleteLaunchTemplate'], resources: [arn('ec2', 'instance/*'), arn('ec2', 'launch-template/*')], conditions: { StringEquals: { [`aws:ResourceTag/kubernetes.io/cluster/${cluster}`]: 'owned' } } },
      { effect: 'Allow', actions: ['ec2:DescribeAvailabilityZones', 'ec2:DescribeCapacityReservations', 'ec2:DescribeImages', 'ec2:DescribeInstances', 'ec2:DescribeInstanceStatus', 'ec2:DescribeInstanceTypeOfferings', 'ec2:DescribeInstanceTypes', 'ec2:DescribeLaunchTemplates', 'ec2:DescribeSecurityGroups', 'ec2:DescribeSpotPriceHistory', 'ec2:DescribeSubnets', 'pricing:GetProducts'], resources: ['*'] },
      { effect: 'Allow', actions: ['ssm:GetParameter'], resources: [`arn:aws:ssm:${spec.region}::parameter/aws/service/*`] },
      { effect: 'Allow', actions: ['sqs:DeleteMessage', 'sqs:GetQueueUrl', 'sqs:ReceiveMessage'], resources: [ref(queue, 'queueArn')] },
      { effect: 'Allow', actions: ['iam:PassRole'], resources: [ref(karpenterNodeRole, 'roleArn')], conditions: { StringEquals: { 'iam:PassedToService': ['ec2.amazonaws.com'] } } },
      { effect: 'Allow', actions: ['iam:CreateInstanceProfile', 'iam:TagInstanceProfile', 'iam:AddRoleToInstanceProfile', 'iam:RemoveRoleFromInstanceProfile', 'iam:DeleteInstanceProfile'], resources: [`arn:aws:iam::${spec.accountId}:instance-profile/*`], conditions: { StringEquals: { [`aws:ResourceTag/kubernetes.io/cluster/${cluster}`]: 'owned' } } },
      { effect: 'Allow', actions: ['iam:CreateInstanceProfile', 'iam:TagInstanceProfile'], resources: [`arn:aws:iam::${spec.accountId}:instance-profile/*`], conditions: { StringEquals: { [`aws:RequestTag/kubernetes.io/cluster/${cluster}`]: 'owned' } } },
      { effect: 'Allow', actions: ['iam:GetInstanceProfile', 'iam:ListInstanceProfiles'], resources: ['*'] },
      { effect: 'Allow', actions: ['eks:DescribeCluster'], resources: [ref(eks, 'clusterArn')] },
    ],
  });
  // The published Karpenter inputs; the spot pool composition reads the same references.
  const karpenterInputs = {
    clusterName: ref(eks, 'clusterName'),
    nodeRoleName: ref(karpenterNodeRole, 'roleName'),
    interruptionQueueName: ref(queue, 'queueName'),
    discoveryTag: cluster,
    zones: [...zones],
  };

  const karpenterAssociation = add('disposable', 'karpenter.pod-identity', 'eks', 'pod-identity-association', name('karpenter'), {
    clusterResourceId: eks,
    namespace: karpenterNamespace,
    serviceAccount: karpenterServiceAccount,
    roleResourceId: karpenterController,
    afterResourceId: 'addon.eks-pod-identity-agent',
  }, ['associationArn']);

  // ---- Disposable tier: DNS automation roles (env zones + extraDnsZones) ---
  const environmentRecordZoneNames = new Set(
    recordZones.map((zone) => requiredString(resources.get(zone)?.configuration.zoneName, zone)),
  );
  const resolvedExternalDns = spec.inCluster
    ? resolveExternalDnsConfig(spec.inCluster.externalDns, parent, environmentRecordZoneNames)
    : undefined;
  const extraExternalDnsZoneIds: string[] = [];
  for (const extraZone of resolvedExternalDns?.extraDnsZones ?? []) {
    const id = `external.zone.${extraZone.domain}`;
    if (resources.has(id)) throw new Error(`EXTERNAL_DNS_CONFIG_INVALID: duplicate extra DNS zone "${extraZone.domain}".`);
    resources.set(id, {
      id,
      service: 'route53',
      resourceType: 'hosted-zone-reference',
      physicalName: extraZone.domain,
      lifecycle: { ownership: 'external', deletion: 'none', adoption: 'externalOnly' },
      network: 'none',
      configuration: {
        zoneName: extraZone.domain,
        hostedZoneId: extraZone.hostedZoneId,
      },
      outputs: ['hostedZoneId', 'hostedZoneArn'].map((outputName) => ({ name: outputName, sensitivity: 'public', persistence: 'state' })),
      provenance: { source: `archimancy.awsPlatform/${spec.name}` },
    });
    extraExternalDnsZoneIds.push(id);
  }
  const externalDnsZoneResourceIds = [...recordZones, ...extraExternalDnsZoneIds];
  const resolvedCertManagerExtraZones = spec.inCluster
    ? resolveCertManagerExtraDnsZones(spec.inCluster.certManager.extraDnsZones, parent, environmentRecordZoneNames)
    : [];
  const extraCertManagerZoneIds: string[] = [];
  for (const extraZone of resolvedCertManagerExtraZones) {
    const id = `external.zone.${extraZone.domain}`;
    const existing = resources.get(id);
    if (existing) {
      const existingZoneId = existing.configuration.hostedZoneId;
      if (existingZoneId !== extraZone.hostedZoneId) {
        throw new Error(`CERT_MANAGER_CONFIG_INVALID: extraDnsZones domain "${extraZone.domain}" hostedZoneId "${extraZone.hostedZoneId}" conflicts with externalDns.extraDnsZones hostedZoneId "${String(existingZoneId)}".`);
      }
    } else {
      resources.set(id, {
        id,
        service: 'route53',
        resourceType: 'hosted-zone-reference',
        physicalName: extraZone.domain,
        lifecycle: { ownership: 'external', deletion: 'none', adoption: 'externalOnly' },
        network: 'none',
        configuration: {
          zoneName: extraZone.domain,
          hostedZoneId: extraZone.hostedZoneId,
        },
        outputs: ['hostedZoneId', 'hostedZoneArn'].map((outputName) => ({ name: outputName, sensitivity: 'public', persistence: 'state' })),
        provenance: { source: `archimancy.awsPlatform/${spec.name}` },
      });
    }
    extraCertManagerZoneIds.push(id);
  }
  const certManagerZoneResourceIds = [...publicZones, ...extraCertManagerZoneIds];
  const externalDns = podIdentityRole(add, 'dns.external-dns.role', name('external-dns', 64), {
    statements: [
      { effect: 'Allow', actions: ['route53:ChangeResourceRecordSets'], resources: externalDnsZoneResourceIds.map((zone) => ref(zone, 'hostedZoneArn')) },
      { effect: 'Allow', actions: ['route53:ListResourceRecordSets', 'route53:ListTagsForResource'], resources: externalDnsZoneResourceIds.map((zone) => ref(zone, 'hostedZoneArn')) },
      { effect: 'Allow', actions: ['route53:ListHostedZones'], resources: ['*'] },
    ],
  });
  const externalDnsAssociation = add('disposable', 'dns.external-dns.pod-identity', 'eks', 'pod-identity-association', name('external-dns'), {
    clusterResourceId: eks,
    namespace: 'external-dns',
    serviceAccount: 'external-dns',
    roleResourceId: externalDns,
    afterResourceId: 'addon.eks-pod-identity-agent',
  }, ['associationArn']);
  const certManager = podIdentityRole(add, 'dns.cert-manager.role', name('cert-manager', 64), {
    statements: [
      {
        effect: 'Allow',
        actions: ['route53:ChangeResourceRecordSets'],
        resources: certManagerZoneResourceIds.map((zone) => ref(zone, 'hostedZoneArn')),
        conditions: {
          'ForAllValues:StringEquals': { 'route53:ChangeResourceRecordSetsRecordTypes': ['TXT'] },
          'ForAllValues:StringLike': { 'route53:ChangeResourceRecordSetsNormalizedRecordNames': ['_acme-challenge.*'] },
        },
      },
      { effect: 'Allow', actions: ['route53:GetChange'], resources: ['arn:aws:route53:::change/*'] },
      { effect: 'Allow', actions: ['route53:ListHostedZonesByName'], resources: ['*'] },
    ],
  });
  const certManagerAssociation = add('disposable', 'dns.cert-manager.pod-identity', 'eks', 'pod-identity-association', name('cert-manager'), {
    clusterResourceId: eks,
    namespace: 'cert-manager',
    serviceAccount: 'cert-manager',
    roleResourceId: certManager,
    afterResourceId: 'addon.eks-pod-identity-agent',
  }, ['associationArn']);

  // ---- Disposable tier: External Secrets Operator AWS side ----------------
  // The controller's own role reads nothing: it may only assume reader roles.
  // Each product namespace's SecretStore assumes that product's reader role
  // (named with the tenant prefix), and each platform namespace that reads
  // retained secrets assumes its own reader role below. The SecretStore role
  // admission policy refuses any store without exactly its namespace's role.
  const tenantRolePrefix = applicationAwsPlatformTenantRolePrefix(spec.name);
  const iamRoleArn = (roleName: string) => `arn:aws:iam::${spec.accountId}:role/${roleName}`;
  const secretsController = applicationAwsPlatformConventions.secretsController;
  const secretsReaderTrust = applicationAwsPlatformSecretsReaderTrust(arn('eks', `cluster/${cluster}`));
  const workflowEngine = spec.inCluster?.workflowEngine;
  const rivetSpec = spec.inCluster?.rivet;
  const rivetResolved = rivetSpec ? resolveApplicationAwsPlatformRivet(spec, rivetSpec) : undefined;
  if (rivetSpec?.secretStore !== undefined && rivetSpec.secretStore !== 'secrets-manager' && rivetSpec.secretStore !== 'ssm-parameter-store') {
    throw new Error(`PLATFORM_RIVET_SECRET_STORE_INVALID: inCluster.rivet.secretStore must be 'secrets-manager' or 'ssm-parameter-store', received ${JSON.stringify(rivetSpec.secretStore)}.`);
  }
  const rivetSecretStore = rivetSpec?.secretStore ?? 'secrets-manager';
  const rivetUsesSsm = rivetSecretStore === 'ssm-parameter-store';
  assertStableNodeCapacity(spec.cluster.stableNodeGroup.instanceTypes, [
    // An engine placed on spot capacity still tolerates the stable taint, so its volume's zone can bind it there.
    // An engine on its own Karpenter pool never lands on the stable nodes.
    ...(rivetResolved && !rivetResolved.karpenterPool ? [{ name: 'the Rivet engine', requests: rivetResolved.resources.requests }] : []),
    ...(postgresResources ? [{ name: 'a PostgreSQL instance', requests: postgresResources.requests }] : []),
  ]);
  const rivetAdminSecretId = rivetResolved
    ? rivetUsesSsm
      ? add('retained', 'retained.rivet.admin', 'ssm', 'retained-generated-secret', rivetResolved.credentialsPath, {
          owner: 'rivet',
          generatedKey: 'token',
          passwordLength: 48,
          urlSafe: true,
          encryptionKeyResourceId: key,
        }, ['parameterArn'])
      : add('retained', 'retained.rivet.admin', 'secrets-manager', 'retained-generated-secret', rivetResolved.credentialsPath, {
          owner: 'rivet',
          generatedKey: 'token',
          passwordLength: 48,
          urlSafe: true,
          encryptionKeyResourceId: key,
        }, ['secretArn'])
    : undefined;
  const setupOwners = workflowEngine ? ['workflow-engine'] : [];
  const credentialOwners = [
    ...(tenantEnvironments.length > 0 ? ['postgres'] : []),
    ...(rivetResolved ? ['rivet'] : []),
  ];
  const secretReaders = [...new Set([...(spec.retainedSecrets ?? []).map(({ owner }) => owner), ...setupOwners, ...credentialOwners])].map((owner) => {
    const readerNamespace = applicationAwsPlatformRetainedSecretReaders[owner];
    if (!readerNamespace) {
      throw new Error(`Retained secret owner ${owner} has no platform namespace that reads it (known: ${Object.keys(applicationAwsPlatformRetainedSecretReaders).join(', ')}).`);
    }
    return { owner, namespace: readerNamespace, id: `secrets.reader.${owner}`, roleName: name(`secrets-${owner}`, 64) };
  });
  // The gateway namespace's store saves and restores the wildcard certificates.
  const certificateKeeper = retainedCertificates.length > 0
    ? { id: 'secrets.certificates', namespace: applicationAwsPlatformConventions.gatewayNamespace, roleName: name('secrets-certificates', 64) }
    : undefined;
  const externalSecretsRole = podIdentityRole(add, 'secrets.external-secrets.role', name('external-secrets', 64), {
    statements: [{
      effect: 'Allow',
      actions: ['sts:AssumeRole', 'sts:TagSession'],
      resources: [iamRoleArn(`${tenantRolePrefix}*`), ...[...secretReaders, ...(certificateKeeper ? [certificateKeeper] : [])].map(({ roleName }) => iamRoleArn(roleName))],
    }],
  });
  const externalSecretsAssociation = add('disposable', 'secrets.external-secrets.pod-identity', 'eks', 'pod-identity-association', name('external-secrets'), {
    clusterResourceId: eks,
    namespace: secretsController.namespace,
    serviceAccount: secretsController.serviceAccount,
    roleResourceId: externalSecretsRole,
    afterResourceId: 'addon.eks-pod-identity-agent',
  }, ['associationArn']);
  // One reader per shared installation: its retained secrets only, decrypted
  // with the retained key only through Secrets Manager.
  for (const reader of secretReaders) {
    const postgresReaderUsesSsm = reader.owner === 'postgres' && postgresUsesSsm;
    const rivetReaderUsesSsm = reader.owner === 'rivet' && rivetUsesSsm;
    const secretsManagerResources = [
      ...(spec.retainedSecrets ?? []).filter(({ owner }) => owner === reader.owner).map(({ id }) => ref(`retained.secret.${id}`, 'secretArn')),
      // What the owner's setup Job generates, and its database connection.
      ...(setupOwners.includes(reader.owner) ? [arn('secretsmanager', `secret:${applicationAwsPlatformSetupSecret(spec.name, reader.owner, '*')}`)] : []),
      ...(reader.owner === 'workflow-engine' && workflowEngine ? [arn('secretsmanager', `secret:${applicationAwsPlatformTenantDatabaseSecret(spec.name, 'platform', 'workflow-engine')}-??????`)] : []),
      ...(reader.owner === 'postgres' && !postgresUsesSsm ? tenantEnvironments.flatMap(({ credentials }) => credentials.map(({ id }) => ref(id, 'secretArn'))) : []),
      ...(reader.owner === 'rivet' && !rivetUsesSsm && rivetAdminSecretId ? [ref(rivetAdminSecretId, 'secretArn')] : []),
    ];
    const ssmResources = [
      ...(postgresReaderUsesSsm ? tenantEnvironments.flatMap(({ credentials }) => credentials.map(({ id }) => ref(id, 'parameterArn'))) : []),
      ...(rivetReaderUsesSsm && rivetAdminSecretId ? [ref(rivetAdminSecretId, 'parameterArn')] : []),
    ];
    add('disposable', reader.id, 'iam', 'role', reader.roleName, {
      assumePrincipalArns: [ref(externalSecretsRole, 'roleArn')],
      assumeActions: ['sts:AssumeRole', 'sts:TagSession'],
      assumeConditions: secretsReaderTrust,
      statements: [
        ...(secretsManagerResources.length > 0 ? [{
          effect: 'Allow',
          actions: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret'],
          resources: secretsManagerResources,
        }, {
          effect: 'Allow',
          actions: ['kms:Decrypt'],
          resources: [ref(key, 'keyArn')],
          conditions: { StringEquals: { 'kms:ViaService': `secretsmanager.${spec.region}.amazonaws.com` } },
        }] : []),
        ...(ssmResources.length > 0 ? [{
          effect: 'Allow',
          actions: ['ssm:GetParameter', 'ssm:GetParameters'],
          resources: ssmResources,
        }, {
          effect: 'Allow',
          actions: ['kms:Decrypt'],
          resources: [ref(key, 'keyArn')],
          conditions: { StringEquals: { 'kms:ViaService': `ssm.${spec.region}.amazonaws.com` } },
        }] : []),
      ],
    }, ['roleArn', 'roleName']);
  }

  // The certificate keeper reads and writes the saved certificates only.
  if (certificateKeeper) {
    add('disposable', certificateKeeper.id, 'iam', 'role', certificateKeeper.roleName, {
      assumePrincipalArns: [ref(externalSecretsRole, 'roleArn')],
      assumeActions: ['sts:AssumeRole', 'sts:TagSession'],
      assumeConditions: secretsReaderTrust,
      statements: [
        {
          effect: 'Allow',
          // External Secrets Operator calls DeleteResourcePolicy during PushSecret
          // reconciliation when no resource policy is configured.
          actions: [
            'secretsmanager:GetSecretValue',
            'secretsmanager:DescribeSecret',
            'secretsmanager:PutSecretValue',
            'secretsmanager:DeleteResourcePolicy',
          ],
          resources: retainedCertificates.map(({ id }) => ref(id, 'secretArn')),
        },
        {
          effect: 'Allow',
          actions: ['kms:Decrypt', 'kms:GenerateDataKey'],
          resources: [ref(key, 'keyArn')],
          conditions: { StringEquals: { 'kms:ViaService': `secretsmanager.${spec.region}.amazonaws.com` } },
        },
      ],
    }, ['roleArn', 'roleName']);
  }

  let publicGatewayOutputMeta: {
    readonly enabled?: boolean;
    readonly tlsEnabled?: boolean;
    readonly loadBalancer?: { readonly dnsName: string; readonly hostedZoneId: string };
    readonly allowedPublicHostnames?: readonly {
      readonly product: string;
      readonly environment: string;
      readonly hostnames: readonly string[];
    }[];
  } | undefined;
  // ---- Disposable tier: in-cluster controllers (TypeKro) ------------------
  // Each composition reaches the cluster only through its connection output
  // and waits for every add-on (the stable nodes, CNI, DNS and the Pod
  // Identity agent) and for its own Pod Identity association.
  if (spec.inCluster) {
    const addons = stableAddons.map((addon) => `addon.${addon}`);
    const tolerationsInput = tolerations.map((toleration) => ({ ...toleration }));
    // A set node selector replaces the chart's or manifest's own, so it keeps
    // the Linux selector every upstream controller ships with.
    const nodeSelector = { 'kubernetes.io/os': 'linux', [stable.taint.key]: stable.taint.value };
    const composition = (id: string, compositionId: string, after: readonly string[], compositionSpec: DeploymentJsonObject) =>
      add('disposable', id, 'typekro', 'composition', name(id.replace(/^incluster\./u, '')), {
        composition: compositionId,
        connection: ref(eks, 'connection'),
        afterResourceIds: [...addons, ...after],
        spec: compositionSpec,
      }, ['ready']);
    // Flux first: a fresh cluster has none, and every chart below is a Flux
    // HelmRelease. Its controllers run on the stable nodes.
    const fluxVersion = spec.inCluster.flux.version;
    if (!/^v\d+\.\d+\.\d+$/u.test(fluxVersion)) throw new Error(`Flux version ${fluxVersion} must be a pinned release such as v2.10.0.`);
    const helmComponents = ['helm-controller', 'source-controller'];
    const fluxComponents = [...(spec.inCluster.flux.components ?? helmComponents)].sort();
    if (new Set(fluxComponents).size !== fluxComponents.length || !helmComponents.every(component => fluxComponents.includes(component))) {
      throw new Error('Flux components must be unique and include helm-controller and source-controller.');
    }
    const flux = composition('incluster.flux', applicationAwsPlatformCompositions.flux, [], {
      namespace: 'flux-system',
      version: fluxVersion,
      components: fluxComponents,
      tolerations: tolerationsInput,
      nodeSelector,
    });
    const helmRelease = (id: string, compositionId: string, association: string, compositionSpec: DeploymentJsonObject) =>
      composition(id, compositionId, [flux, association], compositionSpec);
    // The default StorageClass, before anything claims a volume.
    const storage = composition('incluster.storage-class', applicationAwsPlatformCompositions.defaultStorageClass, [], {
      name: applicationAwsPlatformConventions.storageClass,
    });
    const metricsServerConfig = spec.inCluster.metricsServer;
    if (metricsServerConfig !== false) {
      const metricsServerNamespace = metricsServerConfig?.namespace ?? 'kube-system';
      assertLabel(metricsServerNamespace, 'metricsServer namespace');
      const metricsServerChartVersion = pinnedVersion(metricsServerConfig?.chartVersion ?? '3.13.0', 'metrics-server');
      composition('incluster.metrics-server', applicationAwsPlatformCompositions.metricsServer, [flux], {
        namespace: metricsServerNamespace,
        chartVersion: metricsServerChartVersion,
        tolerations: tolerationsInput,
        nodeSelector,
      });
    }
    // Barman backups: CloudNativePG names each instance's service account after
    // the cluster, so that account's Pod Identity role reads and writes only
    // the cluster's prefix in the backups bucket, and uses the retained key
    // only through S3 for that bucket (bucket keys make the bucket ARN the
    // encryption context).
    const postgresBackup = (backup: ApplicationAwsPlatformPostgresBackup) => {
      const conventions = applicationAwsPlatformConventions;
      const bucket = spec.buckets.find(({ id }) => id === backup.bucket);
      if (!bucket) throw new Error(`Postgres backup bucket ${backup.bucket} is not a declared retained bucket.`);
      if (bucket.purpose !== 'backups') throw new Error(`Postgres backup bucket ${backup.bucket} has purpose ${bucket.purpose}, not backups.`);
      if (!/^\S+(?: \S+){5}$/u.test(backup.schedule)) throw new Error(`Postgres backup schedule ${backup.schedule} must be a six-field cron with seconds first, such as 0 0 3 * * *.`);
      if (backup.volumeSnapshots && !/^\S+(?: \S+){5}$/u.test(backup.volumeSnapshots.schedule)) throw new Error(`Postgres volume snapshot schedule ${backup.volumeSnapshots.schedule} must be a six-field cron with seconds first, such as 0 0 1 * * *.`);
      if (backup.volumeSnapshots && (!Number.isSafeInteger(backup.volumeSnapshots.keep) || backup.volumeSnapshots.keep < 2)) throw new Error('Postgres volumeSnapshots.keep must be an integer of at least 2: the newest snapshot is only usable while an older one still stands.');
      if (backup.volumeSnapshots && backup.volumeSnapshots.schedule === backup.schedule) throw new Error('Postgres volume snapshots and Barman base backups must not share a schedule: CloudNativePG runs one backup at a time.');
      if (!/^[1-9]\d*[dwm]$/u.test(backup.retention)) throw new Error(`Postgres backup retention ${backup.retention} must look like 30d, 4w or 3m.`);
      if (!Number.isSafeInteger(backup.generation) || backup.generation < 1) throw new Error('Postgres backup generation must be a positive integer.');
      const validBarmanCompressions = new Set(['gzip', 'zstd']);
      if (backup.dataCompression !== undefined && !validBarmanCompressions.has(backup.dataCompression)) {
        throw new Error(`Postgres backup dataCompression ${JSON.stringify(backup.dataCompression)} must be 'gzip' or 'zstd'.`);
      }
      if (backup.walCompression !== undefined && !validBarmanCompressions.has(backup.walCompression)) {
        throw new Error(`Postgres backup walCompression ${JSON.stringify(backup.walCompression)} must be 'gzip' or 'zstd'.`);
      }
      const restore = backup.restoreFromGeneration;
      const restoreId = backup.restoreFromBackupId;
      if (restore !== undefined && (!Number.isSafeInteger(restore) || restore < 1 || restore >= backup.generation)) {
        throw new Error(`Postgres restoreFromGeneration must be an earlier generation than ${backup.generation}; a cluster never archives over the backups it restores from.`);
      }
      const backupIdPattern = /^\d{8}T\d{6}$/u;
      if (restoreId !== undefined && (restore === undefined || typeof restoreId !== 'string' || !backupIdPattern.test(restoreId))) {
        throw new Error('Postgres restoreFromBackupId must be a Barman backup ID (YYYYMMDDTHHMMSS) paired with restoreFromGeneration.');
      }
      for (const excluded of backup.excludedBackups ?? []) {
        if (!Number.isSafeInteger(excluded.generation) || excluded.generation < 1
          || typeof excluded.backupId !== 'string' || !backupIdPattern.test(excluded.backupId)) {
          throw new Error('Each excluded Postgres backup must name a positive generation and a Barman backup ID.');
        }
        if (restore === excluded.generation && restoreId === excluded.backupId) {
          throw new Error(`Postgres generation ${restore} backup ${restoreId} is excluded by the platform profile.`);
        }
      }
      const cluster = conventions.postgresCluster;
      const physicalBucket = bucketName(bucket.id);
      const prefix = applicationAwsPlatformPostgresBackupPrefix(cluster);
      const bucketArn = `arn:aws:s3:::${physicalBucket}`;
      const serverName = (generation: number) => `${cluster}-g${generation}`;
      const role = podIdentityRole(add, 'postgres.backup.role', name('postgres-backup', 64), {
        statements: [
          { effect: 'Allow', actions: ['s3:PutObject', 's3:GetObject', 's3:DeleteObject'], resources: [`${bucketArn}/${prefix}/*`] },
          // Barman checks the bucket with HeadBucket, which carries no prefix,
          // so the condition allows a request without one; every listing that
          // names a prefix must be inside the cluster's own.
          {
            effect: 'Allow',
            actions: ['s3:ListBucket'],
            resources: [ref(`retained.bucket.${bucket.id}`, 'bucketArn')],
            conditions: { StringLikeIfExists: { 's3:prefix': [prefix, `${prefix}/*`] } },
          },
          {
            effect: 'Allow',
            actions: (bucket.encryption ?? 'kms') === 'kms' ? ['kms:GenerateDataKey', 'kms:Decrypt'] : ['kms:Decrypt'],
            resources: [ref(key, 'keyArn')],
            conditions: { StringEquals: { 'kms:ViaService': `s3.${spec.region}.amazonaws.com`, 'kms:EncryptionContext:aws:s3:arn': bucketArn } },
          },
        ],
      });
      const association = add('disposable', 'postgres.backup.pod-identity', 'eks', 'pod-identity-association', name('postgres-backup'), {
        clusterResourceId: eks,
        namespace: conventions.postgres.namespace,
        serviceAccount: cluster,
        roleResourceId: role,
        afterResourceId: 'addon.eks-pod-identity-agent',
      }, ['associationArn']);
      return {
        association,
        spec: {
          destinationPath: `s3://${physicalBucket}/${prefix}`,
          endpointURL: `https://s3.${spec.region}.amazonaws.com`,
          serverName: serverName(backup.generation),
          schedule: backup.schedule,
          retention: backup.retention,
          ...(backup.volumeSnapshots ? { volumeSnapshots: { className: `${cluster}-ebs`, schedule: backup.volumeSnapshots.schedule, keep: backup.volumeSnapshots.keep } } : {}),
          ...(restore !== undefined ? { restoreFromServerName: serverName(restore) } : {}),
          ...(restoreId !== undefined ? { restoreFromBackupId: restoreId } : {}),
          ...(backup.dataCompression !== undefined ? { dataCompression: backup.dataCompression } : {}),
          ...(backup.walCompression !== undefined ? { walCompression: backup.walCompression } : {}),
        },
      };
    };
    // CloudNativePG, then one setup Job per product database. The Job reads
    // or creates the connection secret through its own Pod Identity role,
    // which may touch only the declared databases' secret names.
    const postgresTier = (postgres: ApplicationAwsPlatformPostgres): string | undefined => {
      const conventions = applicationAwsPlatformConventions;
      const instances = postgres.instances ?? 2;
      if (!Number.isInteger(instances) || instances < 1) throw new Error('Postgres instances must be a positive integer.');
      if (!/^\d+(?:Gi|Ti)$/u.test(postgres.storageSize)) throw new Error(`Postgres storageSize ${postgres.storageSize} must be in Gi or Ti.`);
      const maxConnections = postgres.maxConnections;
      if (maxConnections !== undefined && (!Number.isInteger(maxConnections) || maxConnections < 10 || maxConnections > 10_000)) {
        throw new Error('Postgres maxConnections must be an integer from 10 to 10000.');
      }
      const availabilityZone = postgres.availabilityZone;
      if (availabilityZone !== undefined) {
        if (instances !== 1) {
          throw new Error('Postgres availabilityZone pinning is only permitted when instances === 1.');
        }
        if (!spec.availabilityZones.includes(availabilityZone)) {
          throw new Error(`Postgres availabilityZone ${JSON.stringify(availabilityZone)} must be one of the platform availabilityZones (${spec.availabilityZones.join(', ')}).`);
        }
      }
      const pgStatStatements = postgres.pgStatStatements ?? true;
      const postgresParameters = postgres.parameters
        ? Object.fromEntries(Object.entries(postgres.parameters).map(([paramKey, paramValue]) => {
            if (!/^[a-z_][a-z0-9_.]*$/u.test(paramKey) || typeof paramValue !== 'string' || paramValue.trim().length === 0) {
              throw new Error(`Postgres parameter ${JSON.stringify(paramKey)} must have a valid PostgreSQL identifier and non-empty string value.`);
            }
            return [paramKey, paramValue.trim()] as const;
          }))
        : undefined;
      const operand = pinnedImage(postgres.imageName, 'Postgres imageName');
      const backup = postgres.backup ? postgresBackup(postgres.backup) : undefined;
      const databases = postgres.databases ?? [];
      if (tenantEnvironments.length > 0 && !platformSecretStores) {
        throw new Error('Product databases need inCluster.externalSecrets: their role passwords are projected from Secrets Manager.');
      }
      const tenants = databases.filter(({ installation }) => !installation).map(({ product, environment, id, generation, previousGeneration, allowDataReset }) => {
        const tenant = tenantEnvironments.find((entry) => entry.product === product && entry.environment === environment);
        if (!tenant) throw new Error(`Tenant database ${product}/${id} has no product environment.`);
        const reset = databaseGeneration(`${product}/${environment}/${id}`, generation, previousGeneration, allowDataReset);
        return { product, environment, id, application: tenant.application, database: applicationAwsPlatformTenantDatabaseName(product, environment, id), runtimeRole: tenant.roles.runtimeRole, ...reset };
      });
      // CloudNativePG declares the product environments' roles on the shared cluster and each product database,
      // owned by its environment's runtime role. Each login role's password comes from its retained credential,
      // projected into the cluster's namespace by the platform's store. No role is a superuser or bypasses RLS.
      const roleSecret = (role: string) => `role-${role.replaceAll('_', '-')}`;
      const cnpg = composition('incluster.postgres', applicationAwsPlatformCompositions.postgres, [flux, storage, ...(backup ? [backup.association] : []), ...(postgres.backup?.volumeSnapshots ? [`addon.${snapshotAddon}`] : []), ...(tenantEnvironments.length > 0 && platformSecretStores ? [platformSecretStores] : [])], {
        ...(backup ? { backup: backup.spec } : {}),
        operatorNamespace: 'cnpg-system',
        chartVersion: pinnedVersion(postgres.chartVersion, 'cloudnative-pg'),
        namespace: conventions.postgres.namespace,
        cluster: conventions.postgresCluster,
        imageName: operand,
        instances,
        storage: { size: postgres.storageSize, storageClass: postgres.storageClass ?? conventions.storageClass },
        ...(postgresResources ? { resources: postgresResources } : {}),
        ...(maxConnections !== undefined ? { maxConnections } : {}),
        ...(poolerSizing ? { pooler: { name: conventions.postgresPooler.service, instances: poolerSizing.instances, maxClientConnections: poolerSizing.maxClientConnections,
          defaultPoolSize: poolerSizing.defaultPoolSize, maxDbConnections: poolerSizing.maxDbConnections,
          ...(poolerSizing.serverIdleTimeout !== undefined ? { serverIdleTimeout: poolerSizing.serverIdleTimeout } : {}),
          ...(poolerSizing.reservePoolSize !== undefined ? { reservePoolSize: poolerSizing.reservePoolSize } : {}),
          ...(poolerSizing.reservePoolTimeout !== undefined ? { reservePoolTimeout: poolerSizing.reservePoolTimeout } : {}),
        } } : {}),
        ...(poolerSizing?.readPooler ? { readPooler: { name: conventions.postgresReadPooler.service, type: poolerSizing.readPooler.type, instances: poolerSizing.readPooler.instances, maxClientConnections: poolerSizing.readPooler.maxClientConnections,
          defaultPoolSize: poolerSizing.readPooler.defaultPoolSize, maxDbConnections: poolerSizing.readPooler.maxDbConnections,
          ...(poolerSizing.readPooler.serverIdleTimeout !== undefined ? { serverIdleTimeout: poolerSizing.readPooler.serverIdleTimeout } : {}),
          ...(poolerSizing.readPooler.reservePoolSize !== undefined ? { reservePoolSize: poolerSizing.readPooler.reservePoolSize } : {}),
          ...(poolerSizing.readPooler.reservePoolTimeout !== undefined ? { reservePoolTimeout: poolerSizing.readPooler.reservePoolTimeout } : {}),
        } } : {}),
        pgStatStatements,
        ...(postgresParameters && Object.keys(postgresParameters).length > 0 ? { parameters: postgresParameters } : {}),
        ...(availabilityZone !== undefined ? { availabilityZone } : {}),
        tolerations: tolerationsInput,
        nodeSelector,
        storeName: conventions.platformSecretStore,
        ...(postgresUsesSsm ? { ssmStoreName: `${conventions.platformSecretStore}-ssm` } : {}),
        roles: tenantEnvironments.flatMap(({ roles }) => [
          { name: roles.ownerRole, login: false, inherit: false },
          { name: roles.runtimeRole, login: true, inherit: false, passwordSecret: roleSecret(roles.runtimeRole) },
          // Creates and grants the environment's workload roles; PostgreSQL 16 and later limit it to roles it created.
          { name: roles.provisionerRole, login: true, inherit: true, createrole: true, inRoles: [roles.ownerRole, roles.runtimeRole], connectionLimit: 4, passwordSecret: roleSecret(roles.provisionerRole) },
        ]),
        roleSecrets: tenantEnvironments.flatMap(({ credentials }) => credentials.map(({ name: role, secretName }) => ({
          name: roleSecret(role),
          remoteKey: secretName,
          ...(postgresUsesSsm ? { store: 'ssm-parameter-store' as const } : {}),
        }))),
        databases: tenants.map(({ database, runtimeRole, generation, resetFromGeneration }) => ({ name: database, owner: runtimeRole, ...(generation !== undefined ? { generation } : {}), ...(resetFromGeneration !== undefined ? { dropGeneration: resetFromGeneration } : {}) })),
      });
      // Clients verify the server's TLS against CloudNativePG's CA. Publish only
      // its public certificate, read with the platform's authority.
      add('disposable', 'incluster.postgres-ca', 'eks', 'public-certificate', name('postgres-ca'), {
        clusterResourceId: eks,
        afterResourceId: cnpg,
        namespace: conventions.postgres.namespace,
        secretName: `${conventions.postgresCluster}-ca`,
        key: 'ca.crt',
      }, ['certificate']);
      // Installed services own their databases and run their own migrations.
      const installations = [...(workflowEngine ? [{
        product: spec.name,
        environment: 'platform',
        id: 'workflow-engine',
        application: 'workflow-engine',
        database: applicationAwsPlatformInstallationDatabases['workflow-engine'].database,
        installationRole: applicationAwsPlatformInstallationDatabases['workflow-engine'].role,
        secretName: applicationAwsPlatformTenantDatabaseSecret(spec.name, 'platform', 'workflow-engine'),
      }] : []), ...tenantInstallations.map(({ product, environment, id, credentialsPath }) => {
        const database = applicationAwsPlatformTenantDatabaseName(product, environment, id);
        return {
          product, environment, id, application: product, database,
          installationRole: `archimancy_i_${sha256Hex(database).slice(0, 24)}`,
          connectionLimit: applicationPostgresInstallationConnectionLimit,
          secretName: credentialsPath,
          ...(postgresUsesSsm ? { secretStore: 'ssm-parameter-store' as const, encryptionKeyArn: ref(key, 'keyArn') } : {}),
        };
      })];
      if (databases.length === 0 && installations.length === 0) return undefined;
      // One setup Job per database. A product database's Job only finishes what CloudNativePG can't declare (the
      // database ACL and the framework's owner-only objects); an installation's Job reads or creates its connection
      // secret through its own Pod Identity role, which may touch only those secret names.
      const setupAssociation = installations.length > 0 ? (() => {
        const smInstallations = installations.filter((entry) => !('secretStore' in entry) || entry.secretStore !== 'ssm-parameter-store');
        const ssmInstallations = installations.filter((entry) => 'secretStore' in entry && entry.secretStore === 'ssm-parameter-store');
        const setupRole = podIdentityRole(add, 'postgres.tenant-setup.role', name('postgres-tenant-setup', 64), {
          statements: [
            ...(smInstallations.length > 0 ? [{
              effect: 'Allow',
              actions: ['secretsmanager:GetSecretValue', 'secretsmanager:DescribeSecret', 'secretsmanager:CreateSecret', 'secretsmanager:TagResource'],
              // Secrets Manager appends six random characters to every secret ARN.
              resources: smInstallations.map(({ secretName }) => arn('secretsmanager', `secret:${secretName}-??????`)),
            }] : []),
            ...(ssmInstallations.length > 0 ? [{
              effect: 'Allow',
              actions: ['ssm:GetParameter', 'ssm:PutParameter', 'ssm:AddTagsToResource'],
              resources: ssmInstallations.map(({ secretName }) => arn('ssm', `parameter${secretName}`)),
            }, {
              effect: 'Allow',
              actions: ['kms:Encrypt', 'kms:GenerateDataKey', 'kms:Decrypt'],
              resources: [ref(key, 'keyArn')],
              conditions: { StringEquals: { 'kms:ViaService': `ssm.${spec.region}.amazonaws.com` } },
            }] : []),
            { effect: 'Allow', actions: ['secretsmanager:GetRandomPassword'], resources: ['*'] },
          ],
        });
        return add('disposable', 'postgres.tenant-setup.pod-identity', 'eks', 'pod-identity-association', name('postgres-tenant-setup'), {
          clusterResourceId: eks,
          namespace: conventions.postgres.namespace,
          serviceAccount: 'tenant-setup',
          roleResourceId: setupRole,
          afterResourceId: 'addon.eks-pod-identity-agent',
        }, ['associationArn']);
      })() : undefined;
      return composition('incluster.postgres-tenants', applicationAwsPlatformCompositions.postgresTenants, [cnpg, ...(setupAssociation ? [setupAssociation] : [])], {
        namespace: conventions.postgres.namespace,
        serviceAccount: 'tenant-setup',
        superuserSecret: `${conventions.postgresCluster}-superuser`,
        host: `${conventions.postgres.service}.${conventions.postgres.namespace}.svc.cluster.local`,
        port: conventions.postgres.port,
        region: spec.region,
        images: { postgres: operand, awsCli: pinnedImage(postgres.awsCliImage, 'Postgres awsCliImage') },
        tolerations: tolerationsInput,
        nodeSelector,
        databases: [...tenants.map(({ runtimeRole: _runtimeRole, resetFromGeneration, ...tenant }) => {
          const connectionLimit = poolerSizing?.databaseLimits
            ? (poolerSizing.databaseLimits[tenant.database]?.databaseConnectionLimit
              ?? (poolerSizing.connectionsPerDatabase + applicationPostgresDirectConnectionsPerDatabase))
            : -1;
          return {
            ...tenant,
            connectionLimit,
            ...(resetFromGeneration !== undefined ? { dropping: true } : {}),
          };
        }), ...installations],
      });
    };
    const certificates = spec.inCluster.certManager;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(certificates.acmeEmail)) throw new Error('cert-manager acmeEmail must be an email address.');
    const acmeDomain = normalizeDnsName(certificates.acmeEmail.slice(certificates.acmeEmail.lastIndexOf('@') + 1));
    if (inbox && acmeDomain === inbox.domain && !inbox.addresses.some(({ address }) => address === certificates.acmeEmail.toLowerCase())) {
      throw new Error(`cert-manager acmeEmail ${certificates.acmeEmail} is at the inbox domain but is not one of its declared addresses.`);
    }
    const certManagerIssuers = spec.environments.map(({ name: environment }) => ({
      name: `letsencrypt-${environment}`,
      zoneName: `${environment}.${parent}`,
      hostedZoneId: ref(`retained.zone.${environment}.public`, 'hostedZoneId'),
    }));
    const seenCertManagerIssuerNames = new Set(certManagerIssuers.map(({ name: issuerName }) => issuerName));
    for (const extraZone of resolvedCertManagerExtraZones) {
      const issuerName = `letsencrypt-${extraZone.domain.replace(/[^a-z0-9]+/gu, '-').replace(/^-|-$/gu, '')}`;
      if (seenCertManagerIssuerNames.has(issuerName)) {
        throw new Error(`CERT_MANAGER_CONFIG_INVALID: extraDnsZones issuer name "${issuerName}" collides with an existing issuer.`);
      }
      seenCertManagerIssuerNames.add(issuerName);
      certManagerIssuers.push({
        name: issuerName,
        zoneName: extraZone.domain,
        hostedZoneId: ref(`external.zone.${extraZone.domain}`, 'hostedZoneId'),
      });
    }
    const certManagerComposition = helmRelease('incluster.cert-manager', applicationAwsPlatformCompositions.certManager, certManagerAssociation, {
      namespace: 'cert-manager',
      serviceAccount: 'cert-manager',
      chartVersion: pinnedVersion(certificates.chartVersion, 'cert-manager'),
      region: spec.region,
      tolerations: tolerationsInput,
      nodeSelector,
      recursiveNameservers: [...(certificates.recursiveNameservers ?? publicResolvers)],
      acme: { server: certificates.acmeServer ?? letsEncryptProduction, email: certificates.acmeEmail },
      issuers: certManagerIssuers,
    });
    helmRelease('incluster.external-dns', applicationAwsPlatformCompositions.externalDns, externalDnsAssociation, {
      namespace: 'external-dns',
      serviceAccount: 'external-dns',
      chartVersion: pinnedVersion(spec.inCluster.externalDns.chartVersion, 'external-dns'),
      region: spec.region,
      tolerations: tolerationsInput,
      nodeSelector,
      policy: 'sync',
      txtOwnerId: cluster,
      recordTypes: ['A', 'AAAA', 'CNAME', 'TXT'],
      sources: [...(resolvedExternalDns?.sources ?? ['gateway-httproute', 'service'])],
      zones: externalDnsZoneResourceIds.map((zone) => ({
        name: requiredString(resources.get(zone)?.configuration.zoneName, zone),
        hostedZoneId: ref(zone, 'hostedZoneId'),
      })),
    });
    const spotPool = spec.inCluster.karpenterSpotPool;
    if (spotPool) {
      if (!/^[a-z0-9]+@v[0-9][0-9A-Za-z._-]*$/u.test(spotPool.amiAlias)) throw new Error(`Karpenter amiAlias ${spotPool.amiAlias} must be pinned, like al2023@v20261112.`);
      const registryPullQPS = spotPool.kubelet?.registryPullQPS;
      const registryBurst = spotPool.kubelet?.registryBurst;
      const DEFAULT_KUBELET_REGISTRY_PULL_QPS = 5;
      const DEFAULT_KUBELET_REGISTRY_BURST = 10;
      if (registryPullQPS !== undefined && (!Number.isInteger(registryPullQPS) || registryPullQPS < 1)) {
        throw new Error(`Karpenter spot pool kubelet.registryPullQPS (${registryPullQPS}) must be a positive integer.`);
      }
      if (registryBurst !== undefined && (!Number.isInteger(registryBurst) || registryBurst < 1)) {
        throw new Error(`Karpenter spot pool kubelet.registryBurst (${registryBurst}) must be a positive integer.`);
      }
      if (registryPullQPS !== undefined || registryBurst !== undefined) {
        const effectiveQPS = registryPullQPS ?? DEFAULT_KUBELET_REGISTRY_PULL_QPS;
        const effectiveBurst = registryBurst ?? DEFAULT_KUBELET_REGISTRY_BURST;
        if (effectiveBurst < effectiveQPS) {
          throw new Error(
            `Karpenter spot pool kubelet.registryBurst (${effectiveBurst}${registryBurst === undefined ? ', kubelet default' : ''}) must be greater than or equal to registryPullQPS (${effectiveQPS}${registryPullQPS === undefined ? ', kubelet default' : ''}); set both explicitly when crossing kubelet defaults.`,
          );
        }
        if (!spotPool.amiAlias.toLowerCase().startsWith('al2023@')) {
          throw new Error(`Karpenter spot pool kubelet.registryPullQPS and registryBurst require an al2023@ AMI alias (got ${spotPool.amiAlias}).`);
        }
      }
      if (spotPool.capacityTypes !== undefined && (spotPool.capacityTypes.length === 0 || new Set(spotPool.capacityTypes).size !== spotPool.capacityTypes.length
        || spotPool.capacityTypes.some((capacityType) => capacityType !== 'spot' && capacityType !== 'on-demand'))) {
        throw new Error('Karpenter spot pool capacityTypes must be distinct values of spot and on-demand.');
      }
      const spotZones = selectZoneSubset(
        spotPool.availabilityZones ?? (posture === 'cost' ? [primaryAvailabilityZone] : undefined),
        'Karpenter spot pool',
      );
      // After the nodes' access entry too, so a teardown keeps it (the NodePool's nodes authenticate with it)
      // until the NodePool and EC2NodeClass, finalizers included, are gone.
      const spotPoolId = composition('incluster.karpenter-spot-pool', applicationAwsPlatformCompositions.karpenterSpotPool, [flux, karpenterAssociation, karpenterAccessEntry], {
        // Field names follow TypeKro's karpenterSpotPool input.
        name: 'karpenter',
        namespace: karpenterNamespace,
        ...(spotPool.chartVersion ? { version: pinnedVersion(spotPool.chartVersion, 'karpenter') } : {}),
        clusterName: karpenterInputs.clusterName,
        interruptionQueue: karpenterInputs.interruptionQueueName,
        nodeRole: karpenterInputs.nodeRoleName,
        discoveryTag: karpenterInputs.discoveryTag,
        zones: [...spotZones],
        stableTaintKey: stable.taint.key,
        amiAlias: spotPool.amiAlias,
        ...(spotPool.instanceFamilies ? { spotInstanceFamilies: [...spotPool.instanceFamilies] } : {}),
        ...(spotPool.instanceSizes ? { spotInstanceSizes: [...spotPool.instanceSizes] } : {}),
        ...(spotPool.minMemoryMiB !== undefined ? { spotMinMemoryMiB: spotPool.minMemoryMiB } : {}),
        ...(spotPool.spotToSpotConsolidation !== undefined ? { spotToSpotConsolidation: spotPool.spotToSpotConsolidation } : {}),
        ...(spotPool.consolidationPolicy !== undefined ? { consolidationPolicy: spotPool.consolidationPolicy } : {}),
        ...(spotPool.consolidateAfter !== undefined ? { consolidateAfter: spotPool.consolidateAfter } : {}),
        ...(spotPool.rootVolumeSizeGiB !== undefined ? { rootVolumeSizeGiB: spotPool.rootVolumeSizeGiB } : {}),
        ...(spotPool.kubelet ? { kubelet: spotPool.kubelet } : {}),
        ...(spotPool.cpuLimit ? { spotCpuLimit: spotPool.cpuLimit } : {}),
        ...(spotPool.memoryLimit ? { spotMemoryLimit: spotPool.memoryLimit } : {}),
        ...(spotPool.disableDefaultNodePool ? { disableDefaultNodePool: true } : {}),
        ...(spotPool.capacityTypes ? { capacityTypes: [...spotPool.capacityTypes] } : {}),
        // The controller runs on the stable nodes, which may have one vCPU: TypeKro's default
        // (1 CPU and 1Gi per replica) does not schedule there. Two replicas once two stable
        // nodes exist, each on its own node.
        replicas: stable.minSize >= 2 ? 2 : 1,
        resources: { requests: { cpu: '200m', memory: '512Mi' }, limits: { memory: '1Gi' } },
      });
      const poolNames = new Set<string>();
      for (const pool of spec.inCluster.karpenterPools ?? []) {
        assertLabel(pool.name, 'Karpenter pool name');
        if (poolNames.has(pool.name) || pool.name === 'karpenter-spot') throw new Error(`Karpenter pool ${pool.name} is declared twice or collides with the base spot pool.`);
        poolNames.add(pool.name);
        if (pool.instanceFamilies.length === 0 || pool.instanceSizes.length === 0) throw new Error(`Karpenter pool ${pool.name} needs instance families and sizes.`);
        if (pool.minInstanceTypes !== undefined && (!Number.isInteger(pool.minInstanceTypes) || pool.minInstanceTypes < 1)) throw new Error(`Karpenter pool ${pool.name} minInstanceTypes must be a positive whole number.`);
        if (!/^[1-9][0-9]*$/u.test(pool.cpuLimit)) throw new Error(`Karpenter pool ${pool.name} cpuLimit must be a whole number of vCPUs.`);
        if (pool.capacityTypes !== undefined && (pool.capacityTypes.length === 0 || new Set(pool.capacityTypes).size !== pool.capacityTypes.length
          || pool.capacityTypes.some((capacityType) => capacityType !== 'spot' && capacityType !== 'on-demand'))) {
          throw new Error(`Karpenter pool ${pool.name} capacityTypes must be distinct values of spot and on-demand.`);
        }
        karpenterPoolDrainBoundSeconds(pool);
        const poolZones = selectZoneSubset(pool.availabilityZones, `Karpenter pool ${pool.name}`);
        composition(`incluster.karpenter-pool.${pool.name}`, applicationAwsPlatformCompositions.karpenterPool, [spotPoolId], {
          name: pool.name,
          nodeClass: 'karpenter',
          zones: [...poolZones],
          instanceFamilies: [...pool.instanceFamilies],
          instanceSizes: [...pool.instanceSizes],
          ...(pool.minInstanceTypes === undefined ? {} : { minInstanceTypes: pool.minInstanceTypes }),
          ...(pool.capacityTypes === undefined ? {} : { capacityTypes: [...pool.capacityTypes] }),
          cpuLimit: pool.cpuLimit,
          ...(pool.memoryLimit === undefined ? {} : { memoryLimit: pool.memoryLimit }),
          ...(pool.taint ? { taint: { key: pool.taint.key, ...(pool.taint.value === undefined ? {} : { value: pool.taint.value }), effect: pool.taint.effect ?? 'NoSchedule' } } : {}),
          ...(pool.consolidationPolicy === undefined ? {} : { consolidationPolicy: pool.consolidationPolicy }),
          consolidateAfter: pool.consolidateAfter ?? '1m',
          ...(pool.expireAfter === undefined ? {} : { expireAfter: pool.expireAfter }),
          ...(pool.disruptionBudgetNodes === undefined ? {} : { disruptionBudgetNodes: pool.disruptionBudgetNodes }),
          ...(pool.terminationGracePeriod === undefined ? {} : { terminationGracePeriod: pool.terminationGracePeriod }),
        });
      }
    }
    // The controller only, after the SecretStore role policy: the platform
    // creates no ClusterSecretStore, and every SecretStore must assume
    // exactly its namespace's reader role. Then the platform's own stores.
    const externalSecrets = spec.inCluster.externalSecrets;
    let platformSecretStores: string | undefined;
    let externalSecretsController: string | undefined;
    if (externalSecrets) {
      const confinement = composition('incluster.external-secrets-confinement', applicationAwsPlatformCompositions.externalSecretsConfinement, [], {
        accountId: spec.accountId,
        tenantRolePrefix,
        productLabel: applicationAwsPlatformConventions.productNamespaceLabel,
        environmentLabel: applicationAwsPlatformConventions.environmentNamespaceLabel,
        environments: spec.environments.map(({ name: environment }) => environment),
        platformNamespaces: [...secretReaders, ...(certificateKeeper ? [certificateKeeper] : [])].map(({ namespace: readerNamespace, roleName }) => ({ namespace: readerNamespace, roleName })),
      });
      const controller = composition('incluster.external-secrets', applicationAwsPlatformCompositions.externalSecrets, [flux, externalSecretsAssociation, confinement], {
        namespace: secretsController.namespace,
        serviceAccount: secretsController.serviceAccount,
        chartVersion: pinnedVersion(externalSecrets.chartVersion, 'external-secrets'),
        tolerations: tolerationsInput,
        nodeSelector,
      });
      externalSecretsController = controller;
      if (secretReaders.length > 0) {
        platformSecretStores = composition('incluster.platform-secret-stores', applicationAwsPlatformCompositions.platformSecretStores, [controller], {
          region: spec.region,
          stores: secretReaders.flatMap(({ owner, namespace: readerNamespace, id }) => {
            if ((owner === 'postgres' && postgresUsesSsm) || (owner === 'rivet' && rivetUsesSsm)) {
              const hasSecretsManagerRetained = (spec.retainedSecrets ?? []).some((secret) => secret.owner === owner);
              return [
                ...(hasSecretsManagerRetained ? [{
                  namespace: readerNamespace,
                  storeName: applicationAwsPlatformConventions.platformSecretStore,
                  roleArn: ref(id, 'roleArn'),
                }] : []),
                {
                  namespace: readerNamespace,
                  storeName: `${applicationAwsPlatformConventions.platformSecretStore}-ssm`,
                  roleArn: ref(id, 'roleArn'),
                  service: 'ParameterStore' as const,
                },
              ];
            }
            return [{
              namespace: readerNamespace,
              storeName: applicationAwsPlatformConventions.platformSecretStore,
              roleArn: ref(id, 'roleArn'),
            }];
          }),
        });
      }
    }
    const postgres = spec.inCluster.postgres;
    const postgresDatabases = postgres ? postgresTier(postgres) : undefined;
    if (workflowEngine) {
      const conventions = applicationAwsPlatformConventions;
      if (!postgres || !postgresDatabases) throw new Error('The workflow engine needs inCluster.postgres: its database is on the shared server.');
      if (!platformSecretStores || !externalSecretsController) throw new Error('The workflow engine needs inCluster.externalSecrets: its keys are projected from Secrets Manager.');
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/u.test(workflowEngine.adminEmail)) throw new Error('Workflow engine adminEmail must be an email address.');
      if (!/^v\d+\.\d+\.\d+$/u.test(workflowEngine.serverVersion)) throw new Error(`Workflow engine serverVersion ${workflowEngine.serverVersion} must be a pinned release such as v0.94.10.`);
      if (workflowEngine.availabilityZone !== undefined && !spec.availabilityZones.includes(workflowEngine.availabilityZone)) {
        throw new Error(`Workflow engine availabilityZone ${JSON.stringify(workflowEngine.availabilityZone)} must be one of the platform availabilityZones (${spec.availabilityZones.join(', ')}).`);
      }
      const retention = workflowEngine.retention ?? '168h';
      if (!/^[1-9]\d*(?:m|h)$/u.test(retention)) {
        throw new Error(`Workflow engine retention ${JSON.stringify(retention)} must be a positive duration in m or h (for example 168h).`);
      }
      const bufferFlushInterval = workflowEngine.bufferFlushInterval ?? '250ms';
      const bufferFlushMatch = /^([1-9]\d*)(ms|s)$/u.exec(bufferFlushInterval);
      if (!bufferFlushMatch) {
        throw new Error(`Workflow engine bufferFlushInterval ${JSON.stringify(bufferFlushInterval)} must be a positive duration in ms or s (for example 250ms).`);
      }
      const flushPeriodMilliseconds = Number(bufferFlushMatch[1]) * (bufferFlushMatch[2] === 's' ? 1000 : 1);
      const bufferSize = workflowEngine.bufferSize ?? 100;
      if (!Number.isInteger(bufferSize) || bufferSize < 1 || bufferSize > 1000) {
        throw new Error('Workflow engine bufferSize must be an integer from 1 to 1000.');
      }
      const schedulerPollingMinInterval = workflowEngine.schedulerPollingMinInterval ?? '1s';
      if (!/^[1-9]\d*(?:ms|s)$/u.test(schedulerPollingMinInterval)) {
        throw new Error(`Workflow engine schedulerPollingMinInterval ${JSON.stringify(schedulerPollingMinInterval)} must be a positive duration in ms or s (for example 1s).`);
      }
      const schedulerPollingMaxInterval = workflowEngine.schedulerPollingMaxInterval ?? '10s';
      if (!/^[1-9]\d*(?:ms|s)$/u.test(schedulerPollingMaxInterval)) {
        throw new Error(`Workflow engine schedulerPollingMaxInterval ${JSON.stringify(schedulerPollingMaxInterval)} must be a positive duration in ms or s (for example 10s).`);
      }
      const operationsPollIntervalSeconds = workflowEngine.operationsPollIntervalSeconds ?? 5;
      if (!Number.isInteger(operationsPollIntervalSeconds) || operationsPollIntervalSeconds < 1 || operationsPollIntervalSeconds > 60) {
        throw new Error('Workflow engine operationsPollIntervalSeconds must be an integer from 1 to 60.');
      }
      const maxDatabaseConnections = workflowEngine.maxDatabaseConnections ?? 20;
      if (!Number.isInteger(maxDatabaseConnections) || maxDatabaseConnections < 4 || maxDatabaseConnections > 200) {
        throw new Error('Workflow engine maxDatabaseConnections must be an integer from 4 to 200.');
      }
      // Never hard-pin Hatchet to a single AZ by default: emit a soft
      // `preferredAvailabilityZone` in cost posture so pods prefer the primary
      // DB AZ without ever deadlocking when a single zone is tight.
      const effectiveWorkflowEngineZone = workflowEngine.availabilityZone;
      const workflowEnginePlacement = workflowEngine.placement
        ?? (posture === 'cost' && spotPool ? 'spot' : 'stable');
      // Retain stable node tolerations unless the caller explicitly forced
      // `placement: 'spot'`, matching Rivet so stateless workflow engine pods
      // never deadlock on a single pool or stale HelmRelease merge-patch keys.
      const workflowEngineTolerations = workflowEngine.placement === 'spot' ? [] : tolerationsInput;
      const workflowEngineBaseNodeSelector = workflowEnginePlacement === 'spot'
        ? { 'kubernetes.io/os': 'linux' }
        : nodeSelector;
      const workflowEngineNodeSelector = effectiveWorkflowEngineZone
        ? { ...workflowEngineBaseNodeSelector, 'topology.kubernetes.io/zone': effectiveWorkflowEngineZone }
        : workflowEngineBaseNodeSelector;
      const workflowEnginePreferredAvailabilityZone = effectiveWorkflowEngineZone === undefined && posture === 'cost'
        ? primaryAvailabilityZone
        : undefined;
      const workflowEngineAvoidPostgresPrimary = posture === 'cost' || effectiveWorkflowEngineZone !== undefined;
      const namespace = conventions.workflowEngine.namespace;
      const serviceAccount = 'workflow-engine-setup';
      const secret = (id: string) => applicationAwsPlatformSetupSecret(spec.name, 'workflow-engine', id);
      const tenants = applicationAwsWorkflowEngineTenants(spec);
      // The setup Job may create and describe only the workflow engine's generated secrets, encrypting with the retained key.
      const setupRole = podIdentityRole(add, 'workflow-engine.setup.role', name('workflow-engine-setup', 64), {
        statements: [
          {
            effect: 'Allow',
            actions: ['secretsmanager:DescribeSecret', 'secretsmanager:CreateSecret', 'secretsmanager:TagResource'],
            resources: [arn('secretsmanager', `secret:${secret('*')}`)],
          },
          {
            effect: 'Allow',
            actions: ['kms:GenerateDataKey', 'kms:Decrypt'],
            resources: [ref(key, 'keyArn')],
            conditions: { StringEquals: { 'kms:ViaService': `secretsmanager.${spec.region}.amazonaws.com` } },
          },
          { effect: 'Allow', actions: ['secretsmanager:GetRandomPassword'], resources: ['*'] },
          ...(tenants.length > 0 ? [{
            effect: 'Allow',
            actions: ['secretsmanager:DescribeSecret', 'secretsmanager:CreateSecret', 'secretsmanager:TagResource'],
            resources: tenants.map(({ credentialsPath }) => arn('secretsmanager', `secret:${credentialsPath}-??????`)),
          }] : []),
        ],
      });
      const setupAssociation = add('disposable', 'workflow-engine.setup.pod-identity', 'eks', 'pod-identity-association', name('workflow-engine-setup'), {
        clusterResourceId: eks,
        namespace,
        serviceAccount,
        roleResourceId: setupRole,
        afterResourceId: 'addon.eks-pod-identity-agent',
      }, ['associationArn']);
      const targets = { database: 'workflow-engine-database', server: 'workflow-engine-server' };
      const setup = composition('incluster.workflow-engine-setup', applicationAwsPlatformCompositions.workflowEngineSetup, [platformSecretStores, setupAssociation, postgresDatabases], {
        namespace,
        serviceAccount,
        region: spec.region,
        encryptionKeyArn: ref(key, 'keyArn'),
        storeName: conventions.platformSecretStore,
        adminEmail: workflowEngine.adminEmail,
        images: { awsCli: pinnedImage(postgres.awsCliImage, 'Postgres awsCliImage'), keysets: pinnedImage(workflowEngine.keysetImage, 'Workflow engine keysetImage') },
        secrets: { keysets: secret('keysets'), admin: secret('admin'), database: applicationAwsPlatformTenantDatabaseSecret(spec.name, 'platform', 'workflow-engine') },
        targets,
        tolerations: tolerationsInput,
        nodeSelector,
      });
      const engine = composition('incluster.workflow-engine', applicationAwsPlatformCompositions.workflowEngine, [flux, setup], {
        namespace,
        chartVersion: pinnedVersion(workflowEngine.chartVersion, 'hatchet-stack'),
        serverVersion: workflowEngine.serverVersion,
        targets,
        tolerations: workflowEngineTolerations,
        nodeSelector: workflowEngineNodeSelector,
        ...(workflowEnginePreferredAvailabilityZone ? { preferredAvailabilityZone: workflowEnginePreferredAvailabilityZone } : {}),
        ...(workflowEngineAvoidPostgresPrimary ? { avoidPostgresPrimary: true } : {}),
        // Small enough for one-vCPU stable nodes shared with the other controllers.
        apiResources: { requests: { cpu: '50m', memory: '128Mi' }, limits: { memory: '512Mi' } },
        engineResources: { requests: { cpu: '100m', memory: '256Mi' }, limits: { memory: '1Gi' } },
        sharedEnv: {
          SERVER_LIMITS_DEFAULT_TENANT_RETENTION_PERIOD: retention,
          SERVER_LIMITS_CORE_PARTITION_RETENTION: retention,
          SERVER_LIMITS_OLAP_PARTITION_RETENTION: retention,
          SERVER_FLUSH_ITEMS_THRESHOLD: String(bufferSize),
          SERVER_FLUSH_PERIOD_MILLISECONDS: String(flushPeriodMilliseconds),
          SCHEDULER_CONCURRENCY_POLLING_MIN_INTERVAL: schedulerPollingMinInterval,
          SCHEDULER_CONCURRENCY_POLLING_MAX_INTERVAL: schedulerPollingMaxInterval,
          SERVER_OPERATIONS_POLL_INTERVAL: String(operationsPollIntervalSeconds),
          DATABASE_MAX_CONNS: String(maxDatabaseConnections),
          DATABASE_MIN_CONNS: '2',
        },
      });
      if (tenants.length > 0) {
        composition('incluster.workflow-engine-tenants', applicationAwsPlatformCompositions.workflowEngineTenants, [engine, setupAssociation], {
          namespace,
          serviceAccount,
          region: spec.region,
          encryptionKeyArn: ref(key, 'keyArn'),
          awsCliImage: pinnedImage(postgres.awsCliImage, 'Postgres awsCliImage'),
          apiUrl: `http://${conventions.workflowEngineApi.service}.${conventions.workflowEngineApi.namespace}.svc.cluster.local:${conventions.workflowEngineApi.port}`,
          adminSecret: targets.server,
          tenants: tenants.map(({ product, environment, credentialsPath }) => ({ slug: `${product}-${environment}`, credentialsPath })),
          tolerations: tolerationsInput,
          nodeSelector,
        });
      }
    }
    const eventLog = spec.inCluster.eventLog;
    if (eventLog) {
      const conventions = applicationAwsPlatformConventions;
      const storageSize = eventLog.storageSize ?? '5Gi';
      if (!/^\d+Gi$/u.test(storageSize)) throw new Error(`Event log storageSize ${storageSize} must be in Gi.`);
      // The platform secret stores create the event-log namespace when the event log has retained secrets.
      const namespaceStore = secretReaders.some(({ namespace: readerNamespace }) => readerNamespace === conventions.eventLog.namespace) ? platformSecretStores : undefined;
      const storeOwnsNamespace = namespaceStore !== undefined;
      // Operator mode: the operator, system-account and per-project account
      // seeds are generated once into retained secrets during apply and never
      // overwritten; TypeKro reissues the JWTs from them on every apply. Only
      // the public server configuration leaves the apply.
      const operator = add('retained', 'retained.event-log.operator', 'secrets-manager', 'nats-operator-accounts', `/${spec.name}/retained/event-log/operator-keys`, {
        encryptionKeyResourceId: key,
        operator: { name: spec.name, secretName: applicationAwsPlatformSetupSecret(spec.name, 'event-log', 'operator') },
        systemAccount: { secretName: applicationAwsPlatformSetupSecret(spec.name, 'event-log', 'system-account') },
        accounts: eventLogAccounts(eventLog.accounts).map(({ environments, ...account }) => ({
          ...account,
          secretName: applicationAwsPlatformSetupSecret(spec.name, 'event-log', `accounts/${account.name}`),
          ...(environments.length > 0 ? { users: eventLogUsers(spec, account.name, account.subjectPrefix, environments) } : {}),
        })),
        issuedAt: applicationAwsPlatformEventLogIssuedAt,
      }, ['serverConfig']);
      composition('incluster.event-log', applicationAwsPlatformCompositions.eventLog, [flux, storage, ...(namespaceStore ? [namespaceStore] : [])], {
        namespace: conventions.eventLog.namespace,
        service: conventions.eventLog.service,
        ownsNamespace: !storeOwnsNamespace,
        chartVersion: pinnedVersion(eventLog.chartVersion, 'nats'),
        controllerChartVersion: pinnedVersion(eventLog.controllerChartVersion, 'nack'),
        // A JetStream quorum needs three servers; two would stop on the loss of either.
        replicas: stable.minSize >= 3 ? 3 : 1,
        storage: { size: storageSize, storageClass: conventions.storageClass },
        tolerations: tolerationsInput,
        nodeSelector,
        // Small enough for one-vCPU stable nodes shared with the other controllers.
        serverResources: { requests: { cpu: '50m', memory: '128Mi' }, limits: { memory: '512Mi' } },
        controllerResources: { requests: { cpu: '10m', memory: '64Mi' }, limits: { memory: '256Mi' } },
        operatorConfig: ref(operator, 'serverConfig'),
      });
    }
    if (rivetResolved) {
      const conventions = applicationAwsPlatformConventions;
      if (!platformSecretStores || !externalSecretsController) {
        throw new Error('The Rivet control plane needs inCluster.externalSecrets: its admin token is projected from Secrets Manager.');
      }
      const rivetObjectStorage = (() => {
        if (!rivetResolved.objectStorage) return undefined;
        const { bucketId, prefix } = rivetResolved.objectStorage;
        const rivetBucket = spec.buckets.find(({ id }) => id === bucketId);
        const physicalBucket = bucketName(bucketId);
        const bucketArn = `arn:aws:s3:::${physicalBucket}`;
        const role = podIdentityRole(add, 'rivet.object-storage.role', name('rivet-object-storage', 64), {
          statements: [
            {
              effect: 'Allow',
              actions: ['s3:PutObject', 's3:GetObject', 's3:DeleteObject', 's3:AbortMultipartUpload', 's3:ListMultipartUploadParts'],
              resources: [`${bucketArn}/${prefix}/*`],
            },
            {
              effect: 'Allow',
              actions: ['s3:ListBucket'],
              resources: [ref(`retained.bucket.${bucketId}`, 'bucketArn')],
              conditions: { StringLikeIfExists: { 's3:prefix': [prefix, `${prefix}/*`] } },
            },
            {
              effect: 'Allow',
              // Keep kms:Decrypt even for SSE-S3 buckets so objects written before a kms -> s3 transition remain readable.
              actions: (rivetBucket?.encryption ?? 'kms') === 'kms' ? ['kms:GenerateDataKey', 'kms:Decrypt'] : ['kms:Decrypt'],
              resources: [ref(key, 'keyArn')],
              conditions: { StringEquals: { 'kms:ViaService': `s3.${spec.region}.amazonaws.com`, 'kms:EncryptionContext:aws:s3:arn': bucketArn } },
            },
          ],
        });
        const association = add('disposable', 'rivet.object-storage.pod-identity', 'eks', 'pod-identity-association', name('rivet-object-storage'), {
          clusterResourceId: eks,
          namespace: conventions.rivet.namespace,
          serviceAccount: conventions.rivet.service,
          roleResourceId: role,
          afterResourceId: 'addon.eks-pod-identity-agent',
        }, ['associationArn']);
        return {
          association,
          spec: {
            kind: 's3',
            bucket: physicalBucket,
            region: spec.region,
            prefix,
            serviceAccountName: conventions.rivet.service,
          },
        };
      })();
      const rivetAvailabilityZone = spec.inCluster.rivet?.availabilityZone;
      if (rivetAvailabilityZone !== undefined && !spec.availabilityZones.includes(rivetAvailabilityZone)) {
        throw new Error(`Rivet availabilityZone ${JSON.stringify(rivetAvailabilityZone)} must be one of the platform availabilityZones (${spec.availabilityZones.join(', ')}).`);
      }
      // Never hard-pin a StatefulSet with persistent EBS volumes to a single AZ
      // unless the caller explicitly sets `availabilityZone`: on an existing
      // cluster, the WaitForFirstConsumer EBS PVC may already live in another AZ,
      // and a hard zone selector would strand the pod Pending with a volume node
      // affinity conflict. Use a soft `preferredAvailabilityZone` instead so
      // fresh PVCs land in `primaryAvailabilityZone` while existing PVCs keep
      // scheduling cleanly in their current AZ.
      const effectiveRivetZone = rivetAvailabilityZone;
      const rivetPool = rivetResolved.karpenterPool;
      const rivetPlacement = rivetPool ? 'pool' : (spec.inCluster.rivet?.placement
        ?? (posture === 'cost' && spotPool ? 'spot' : 'stable'));
      // In cost posture with a single-AZ spot pool, retain tolerations for the
      // multi-AZ stable node group unless the caller explicitly requested
      // `placement: 'spot'`, so an existing PVC bound in another AZ can still
      // schedule on that AZ's stable node instead of stranding Pending.
      const rivetTolerations = rivetPool
        ? (rivetPool.taint
          ? [{
              key: rivetPool.taint.key,
              ...(rivetPool.taint.value === undefined ? { operator: 'Exists' as const } : { operator: 'Equal' as const, value: rivetPool.taint.value }),
              effect: rivetPool.taint.effect ?? 'NoSchedule',
            }]
          : [])
        : spec.inCluster.rivet?.placement === 'spot' ? [] : tolerationsInput;
      const rivetBaseNodeSelector = rivetPool
        ? { 'kubernetes.io/os': 'linux', 'karpenter.sh/nodepool': rivetPool.name }
        : rivetPlacement === 'spot' || rivetPlacement === 'prefer-stable'
          ? { 'kubernetes.io/os': 'linux' }
          : nodeSelector;
      const rivetPreferredNodeSelector = rivetPlacement === 'prefer-stable'
        ? Object.fromEntries(Object.entries(nodeSelector).filter(([labelKey]) => labelKey !== 'kubernetes.io/os'))
        : undefined;
      const rivetNodeSelector = {
        ...rivetBaseNodeSelector,
        ...(effectiveRivetZone ? { 'topology.kubernetes.io/zone': effectiveRivetZone } : {}),
        ...(spec.inCluster.rivet?.nodeSelector ?? {}),
      };
      // A dedicated pool holds no database instances to avoid.
      const rivetAvoidPostgresPrimary = !rivetPool && (posture === 'cost' || effectiveRivetZone !== undefined);
      // When single-replica Rivet has no explicit hard zone pin, emit a soft zone preference
      // toward the primary workload zone so new WaitForFirstConsumer PVCs bind co-located
      // without breaking scheduling on existing clusters whose PVC is bound in another zone.
      const rivetPreferredAvailabilityZone = effectiveRivetZone === undefined && rivetResolved.replicas === 1
        ? (posture === 'cost'
          ? primaryAvailabilityZone
          : (workflowEngine?.availabilityZone
            ?? (spotPool?.availabilityZones?.length === 1 ? spotPool.availabilityZones[0] : undefined)
            ?? (stableZones.length === 1 ? stableZones[0] : undefined)))
        : undefined;
      composition(
        'incluster.rivet',
        applicationAwsPlatformCompositions.rivet,
        [
          storage,
          platformSecretStores,
          ...(rivetAdminSecretId ? [rivetAdminSecretId] : []),
          ...(rivetObjectStorage ? [rivetObjectStorage.association] : []),
        ],
        {
          namespace: conventions.rivet.namespace,
          service: conventions.rivet.service,
          image: rivetResolved.image,
          replicas: rivetResolved.replicas,
          terminationGracePeriodSeconds: rivetResolved.terminationGracePeriodSeconds,
          storage: { size: rivetResolved.storageSize, storageClass: conventions.storageClass },
          ...(rivetResolved.logDirectory !== undefined ? { logDirectory: rivetResolved.logDirectory } : {}),
          ...(rivetResolved.autoProvisionPartitions !== undefined ? { autoProvisionPartitions: rivetResolved.autoProvisionPartitions } : {}),
          ...(rivetResolved.balancingEnabled !== undefined ? { balancingEnabled: rivetResolved.balancingEnabled } : {}),
          ...(rivetResolved.storeMaxFlushStaging !== undefined ? { storeMaxFlushStaging: rivetResolved.storeMaxFlushStaging } : {}),
          ...(rivetResolved.storeMaxFlushUploads !== undefined ? { storeMaxFlushUploads: rivetResolved.storeMaxFlushUploads } : {}),
          ...(rivetResolved.diskCacheBytes !== undefined ? { diskCacheBytes: rivetResolved.diskCacheBytes } : {}),
          ...(rivetResolved.memtableFlushThrottleMs !== undefined ? { memtableFlushThrottleMs: rivetResolved.memtableFlushThrottleMs } : {}),
          ...(rivetResolved.maxBackgroundColdReads !== undefined ? { maxBackgroundColdReads: rivetResolved.maxBackgroundColdReads } : {}),
          ...(rivetResolved.maxColdReads !== undefined ? { maxColdReads: rivetResolved.maxColdReads } : {}),
          ...(rivetResolved.blockCacheBytes !== undefined ? { blockCacheBytes: rivetResolved.blockCacheBytes } : {}),
          ...(rivetResolved.metaCacheBytes !== undefined ? { metaCacheBytes: rivetResolved.metaCacheBytes } : {}),
          ...(rivetResolved.extraEnv !== undefined
            ? { extraEnv: rivetResolved.extraEnv.map(({ name: envName, value }) => ({ name: envName, value })) }
            : {}),
          ...(rivetObjectStorage ? { objectStorage: rivetObjectStorage.spec } : {}),
          storeName: conventions.platformSecretStore,
          ...(rivetUsesSsm ? { secretStore: 'ssm-parameter-store' as const } : {}),
          tokenSecretName: `${conventions.rivet.service}-token`,
          credentialsPath: rivetResolved.credentialsPath,
          namespacePools: [
            { namespace: 'default', pools: [...rivetResolved.pools] },
            ...rivetResolved.tenants.map(({ namespace: tenantNamespace, pools }) => ({
              namespace: tenantNamespace,
              pools: [...pools],
            })),
          ],
          tolerations: rivetTolerations,
          nodeSelector: rivetNodeSelector,
          ...(rivetPreferredNodeSelector && Object.keys(rivetPreferredNodeSelector).length > 0
            ? { preferredNodeSelector: rivetPreferredNodeSelector }
            : {}),
          ...(rivetPreferredAvailabilityZone ? { preferredAvailabilityZone: rivetPreferredAvailabilityZone } : {}),
          ...(rivetAvoidPostgresPrimary ? { avoidPostgresPrimary: true } : {}),
          ...(spec.inCluster.rivet?.spreadTopologyKey ? { spreadTopologyKey: spec.inCluster.rivet.spreadTopologyKey } : {}),
          resources: rivetResolved.resources,
        },
      );
    }
    // The shared Gateways wait for cert-manager: the internal listener's
    // wildcard certificates are issued by the environment issuers.
    // A load balancer in front of the internal Gateway: Alchemy owns the load
    // balancer (created with its security group, which an NLB cannot gain
    // later), its TCP listener(s) and its ip target group(s) on the Envoy pods.
    // A single shared AWS Load Balancer Controller registers pods through
    // TargetGroupBindings, with a role scoped strictly to those target groups.
    const loadBalancerGateways = new Set<string>();
    const loadBalancerTargetGroupIds: string[] = [];
    const loadBalancerBindings: DeploymentJsonObject[] = [];
    const ipv4CidrPattern = /^(?:(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\.){3}(?:25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)\/(?:3[0-2]|[12]?\d)$/u;
    const dnsLabelPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
    const registerGatewayLoadBalancer = (
      loadBalancer: ApplicationAwsPlatformGatewayLoadBalancer,
      envoyGateway: NonNullable<NonNullable<ApplicationAwsPlatformSpec['inCluster']>['envoyGateway']>,
      hasInternalGateway: boolean,
      hasPublicGateway: boolean,
    ) => {
      if (loadBalancer.type !== 'network') throw new Error(`Gateway load balancer type ${String(loadBalancer.type)} is not supported; use network.`);
      if (loadBalancer.gateway === 'internal' && loadBalancer.scheme !== 'internal') {
        throw new Error('An internet-facing load balancer needs the separate public-launch approval; only scheme internal is accepted for the internal gateway.');
      }
      if (loadBalancer.gateway === 'public' && loadBalancer.scheme !== 'internet-facing') {
        throw new Error('Gateway load balancer for public is not supported with scheme internal; internal scheme is for only the internal Gateway (use scheme internet-facing for public).');
      }
      if (loadBalancer.gateway !== 'internal' && loadBalancer.gateway !== 'public') {
        throw new Error(`Gateway load balancer for ${String(loadBalancer.gateway)} is not supported; only the internal Gateway or public Gateway can have one.`);
      }
      if (loadBalancerGateways.has(loadBalancer.gateway)) throw new Error(`Gateway ${loadBalancer.gateway} declares more than one load balancer.`);
      loadBalancerGateways.add(loadBalancer.gateway);
      const isPublic = loadBalancer.gateway === 'public';
      const service = isPublic ? envoyGateway.publicClusterService : envoyGateway.internalClusterService;
      if (isPublic && (!service || !hasPublicGateway)) {
        throw new Error('A public gateway load balancer needs the public Gateway and envoyGateway.publicClusterService.');
      }
      if (!isPublic && (!service || !hasInternalGateway)) {
        throw new Error('A gateway load balancer needs the internal Gateway and envoyGateway.internalClusterService.');
      }
      if (!service) {
        throw new Error(`A ${loadBalancer.gateway} gateway load balancer requires cluster Service coordinates.`);
      }
      if (!Number.isInteger(service.targetPort) || service.targetPort < 1 || service.targetPort > 65535) {
        throw new Error(`Envoy Service targetPort ${service.targetPort} is not a port.`);
      }
      if (!envoyGateway.loadBalancerController) {
        throw new Error('A gateway load balancer needs envoyGateway.loadBalancerController, the AWS Load Balancer Controller chart that runs its target group binding.');
      }
      const additionalIngressGroupIds = [...new Set(loadBalancer.additionalIngressSecurityGroupIds ?? [])].sort();
      for (const groupId of additionalIngressGroupIds) {
        if (!/^sg-[0-9a-f]{8,17}$/u.test(groupId)) {
          throw new Error(`Gateway load balancer additionalIngressSecurityGroupIds entry ${JSON.stringify(groupId)} must be a valid AWS security group ID (sg-...).`);
        }
      }
      const defaultIngressCidr = isPublic ? '0.0.0.0/0' : spec.network.cidrBlock;
      const customListeners = loadBalancer.listeners;
      const hasCustomListeners = customListeners !== undefined && customListeners.length > 0;
      if (customListeners !== undefined && customListeners.length === 0) {
        throw new Error(`GATEWAY_LOAD_BALANCER_INVALID: gateway "${loadBalancer.gateway}" listeners must be non-empty when provided.`);
      }
      const resolvedListeners: readonly {
        readonly name?: string;
        readonly port: number;
        readonly targetPort: number;
        readonly servicePort: number;
        readonly proxyProtocolV2: boolean;
        readonly ingressCidr: string;
      }[] = hasCustomListeners
        ? (() => {
            const seenNames = new Set<string>();
            const seenPorts = new Set<number>();
            return customListeners.map((listener) => {
              if (typeof listener.name !== 'string' || !dnsLabelPattern.test(listener.name)) {
                throw new Error(`GATEWAY_LOAD_BALANCER_INVALID: listener name "${String(listener.name)}" must be a lowercase DNS label.`);
              }
              if (seenNames.has(listener.name)) {
                throw new Error(`GATEWAY_LOAD_BALANCER_INVALID: duplicate listener name "${listener.name}" on gateway "${loadBalancer.gateway}".`);
              }
              seenNames.add(listener.name);
              if (!Number.isInteger(listener.port) || listener.port < 1 || listener.port > 65535) {
                throw new Error(`GATEWAY_LOAD_BALANCER_INVALID: listener "${listener.name}" port ${String(listener.port)} must be between 1 and 65535.`);
              }
              if (seenPorts.has(listener.port)) {
                throw new Error(`GATEWAY_LOAD_BALANCER_INVALID: duplicate listener port ${listener.port} on gateway "${loadBalancer.gateway}".`);
              }
              seenPorts.add(listener.port);
              if (!Number.isInteger(listener.targetPort) || listener.targetPort < 1 || listener.targetPort > 65535) {
                throw new Error(`GATEWAY_LOAD_BALANCER_INVALID: listener "${listener.name}" targetPort ${String(listener.targetPort)} must be between 1 and 65535.`);
              }
              const servicePort = listener.servicePort ?? listener.port;
              if (!Number.isInteger(servicePort) || servicePort < 1 || servicePort > 65535) {
                throw new Error(`GATEWAY_LOAD_BALANCER_INVALID: listener "${listener.name}" servicePort ${String(servicePort)} must be between 1 and 65535.`);
              }
              const ingressCidr = listener.ingressCidr ?? defaultIngressCidr;
              if (typeof ingressCidr !== 'string' || !ipv4CidrPattern.test(ingressCidr)) {
                throw new Error(`GATEWAY_LOAD_BALANCER_INVALID: listener "${listener.name}" ingressCidr "${String(ingressCidr)}" must be a valid IPv4 CIDR.`);
              }
              return {
                name: listener.name,
                port: listener.port,
                targetPort: listener.targetPort,
                servicePort,
                proxyProtocolV2: listener.proxyProtocolV2 === true,
                ingressCidr,
              };
            });
          })()
        : [{
            port: 443,
            targetPort: service.targetPort,
            servicePort: 443,
            proxyProtocolV2: false,
            ingressCidr: defaultIngressCidr,
          }];
      const prefix = `gateway.${loadBalancer.gateway}.lb`;
      const ingressRules: DeploymentJsonObject[] = [];
      const egressRules: DeploymentJsonObject[] = [];
      const seenEgressPorts = new Set<number>();
      for (const listener of resolvedListeners) {
        ingressRules.push({ protocol: 'tcp', port: listener.port, cidr: listener.ingressCidr });
        for (const sourceSecurityGroupId of additionalIngressGroupIds) {
          ingressRules.push({
            protocol: 'tcp',
            port: listener.port,
            sourceSecurityGroupId,
            description: 'Additional gateway listener ingress',
          });
        }
        if (!seenEgressPorts.has(listener.targetPort)) {
          seenEgressPorts.add(listener.targetPort);
          egressRules.push({ protocol: 'tcp', port: listener.targetPort, cidr: spec.network.cidrBlock });
        }
      }
      const group = add('disposable', `${prefix}.security-group`, 'ec2', 'security-group', name(`gateway-${loadBalancer.gateway}-lb`, 255), {
        vpcResourceId: vpc,
        description: `${isPublic ? 'Internet-facing' : 'Internal'} load balancer in front of the ${loadBalancer.gateway} gateway`,
        ingressRules,
        egressRules,
      }, ['securityGroupId'], 'private');
      const balancer = add('disposable', prefix, 'elastic-load-balancing', 'network-load-balancer', name(`${loadBalancer.gateway}-gw-lb`, 32), {
        scheme: isPublic ? 'internet-facing' : 'internal',
        subnetResourceIds: isPublic ? publicSubnets : privateSubnets,
        securityGroupResourceIds: [group],
        ...(loadBalancer.crossZoneLoadBalancing === true
          ? { attributes: { 'load_balancing.cross_zone.enabled': 'true' } }
          : {}),
      }, ['loadBalancerArn', 'loadBalancerName', 'dnsName', 'canonicalHostedZoneId'], 'private');
      for (const listener of resolvedListeners) {
        const suffix = listener.name ? `.${listener.name}` : '';
        const tgPhysical = listener.name ? name(`${loadBalancer.gateway}-${listener.name}-tg`, 32) : name(`${loadBalancer.gateway}-gw-tg`, 32);
        const listenerPhysical = listener.name ? name(`${loadBalancer.gateway}-${listener.name}-ln`, 63) : name(`${loadBalancer.gateway}-gw-listener`, 63);
        const targets = add('disposable', `${prefix}.target-group${suffix}`, 'elastic-load-balancing', 'target-group', tgPhysical, {
          vpcResourceId: vpc,
          protocol: 'TCP',
          port: listener.targetPort,
          targetType: 'ip',
          ...(listener.proxyProtocolV2 ? { attributes: { 'proxy_protocol_v2.enabled': 'true' } } : {}),
        }, ['targetGroupArn', 'targetGroupName'], 'private');
        add('disposable', `${prefix}.listener${suffix}`, 'elastic-load-balancing', 'listener', listenerPhysical, {
          loadBalancerResourceId: balancer,
          targetGroupResourceId: targets,
          protocol: 'TCP',
          port: listener.port,
        }, ['listenerArn'], 'private');
        // The EKS-created cluster security group is not an Alchemy group, so a rule resource on it is stable.
        add('disposable', `${prefix}.cluster-ingress${suffix}`, 'ec2', 'security-group-rule', name(`${loadBalancer.gateway}-gw${listener.name ? `-${listener.name}` : ''}-lb-ingress`), {
          groupOutputReference: ref(eks, 'clusterSecurityGroupId'),
          referencedSecurityGroupResourceId: group,
          type: 'ingress',
          protocol: 'tcp',
          port: listener.targetPort,
          description: `The ${loadBalancer.gateway} gateway load balancer to the Envoy pods`,
        }, [], 'private');
        loadBalancerTargetGroupIds.push(targets);
        loadBalancerBindings.push({
          name: listener.name ? `${loadBalancer.gateway}-gateway-${listener.name}` : `${loadBalancer.gateway}-gateway`,
          namespace: applicationAwsPlatformConventions.gatewayNamespace,
          // The Service port the Gateway listener publishes; the binding resolves its target port.
          serviceName: service.name,
          servicePort: listener.servicePort,
          targetGroupArn: ref(targets, 'targetGroupArn'),
        });
      }
    };
    const installSharedLoadBalancerController = (
      controllerPrefix: string,
      envoyGateway: NonNullable<NonNullable<ApplicationAwsPlatformSpec['inCluster']>['envoyGateway']>,
      envoyComposition: string,
    ) => {
      if (!envoyGateway.loadBalancerController || loadBalancerBindings.length === 0) return;
      const controllerNamespace = 'aws-load-balancer-controller';
      const controllerAccount = 'aws-load-balancer-controller';
      const albIngress = envoyGateway.loadBalancerController.albIngress === true;
      const albStatements: DeploymentJsonObject[] = albIngress
        ? [
            {
              effect: 'Allow',
              actions: ['iam:CreateServiceLinkedRole'],
              resources: ['*'],
              conditions: { StringEquals: { 'iam:AWSServiceName': 'elasticloadbalancing.amazonaws.com' } },
            },
            {
              effect: 'Allow',
              actions: [
                'ec2:DescribeAccountAttributes',
                'ec2:DescribeAddresses',
                'ec2:DescribeCoipPools',
                'ec2:DescribeInternetGateways',
                'ec2:DescribeSecurityGroupRules',
                'ec2:DescribeVpcPeeringConnections',
                'ec2:GetCoipPoolUsage',
                'ec2:GetSecurityGroupsForVpc',
                'elasticloadbalancing:DescribeListenerAttributes',
                'elasticloadbalancing:DescribeListenerCertificates',
                'elasticloadbalancing:DescribeLoadBalancerAttributes',
                'elasticloadbalancing:DescribeRules',
                'elasticloadbalancing:DescribeSSLPolicies',
                'elasticloadbalancing:DescribeTrustStores',
                'acm:DescribeCertificate',
                'acm:ListCertificates',
              ],
              resources: ['*'],
            },
            {
              effect: 'Allow',
              actions: ['ec2:CreateSecurityGroup'],
              resources: [
                `arn:aws:ec2:${spec.region}:${spec.accountId}:vpc/*`,
                `arn:aws:ec2:${spec.region}:${spec.accountId}:security-group/*`,
              ],
            },
            {
              effect: 'Allow',
              actions: ['ec2:AuthorizeSecurityGroupIngress', 'ec2:RevokeSecurityGroupIngress'],
              resources: [`arn:aws:ec2:${spec.region}:${spec.accountId}:security-group/*`],
            },
            {
              effect: 'Allow',
              actions: ['ec2:AuthorizeSecurityGroupEgress', 'ec2:RevokeSecurityGroupEgress', 'ec2:DeleteSecurityGroup'],
              resources: [`arn:aws:ec2:${spec.region}:${spec.accountId}:security-group/*`],
              conditions: { Null: { 'aws:ResourceTag/elbv2.k8s.aws/cluster': 'false' } },
            },
            {
              effect: 'Allow',
              actions: ['ec2:CreateTags'],
              resources: [`arn:aws:ec2:${spec.region}:${spec.accountId}:security-group/*`],
              conditions: {
                StringEquals: { 'ec2:CreateAction': 'CreateSecurityGroup' },
                Null: { 'aws:RequestTag/elbv2.k8s.aws/cluster': 'false' },
              },
            },
            {
              effect: 'Allow',
              actions: ['ec2:CreateTags', 'ec2:DeleteTags'],
              resources: [`arn:aws:ec2:${spec.region}:${spec.accountId}:security-group/*`],
              conditions: { Null: { 'aws:ResourceTag/elbv2.k8s.aws/cluster': 'false' } },
            },
            {
              effect: 'Allow',
              actions: ['elasticloadbalancing:CreateLoadBalancer', 'elasticloadbalancing:CreateTargetGroup'],
              resources: ['*'],
              conditions: { Null: { 'aws:RequestTag/elbv2.k8s.aws/cluster': 'false' } },
            },
            {
              effect: 'Allow',
              actions: [
                'elasticloadbalancing:CreateListener',
                'elasticloadbalancing:CreateRule',
                'elasticloadbalancing:DeleteListener',
                'elasticloadbalancing:DeleteRule',
                'elasticloadbalancing:AddListenerCertificates',
                'elasticloadbalancing:RemoveListenerCertificates',
                'elasticloadbalancing:ModifyListener',
                'elasticloadbalancing:ModifyListenerAttributes',
                'elasticloadbalancing:ModifyRule',
                'elasticloadbalancing:SetRulePriorities',
                'elasticloadbalancing:SetIpAddressType',
                'elasticloadbalancing:SetSecurityGroups',
                'elasticloadbalancing:SetSubnets',
                'elasticloadbalancing:SetWebAcl',
              ],
              resources: [`arn:aws:elasticloadbalancing:${spec.region}:${spec.accountId}:*`],
            },
            {
              effect: 'Allow',
              actions: [
                'elasticloadbalancing:ModifyLoadBalancerAttributes',
                'elasticloadbalancing:ModifyTargetGroup',
                'elasticloadbalancing:ModifyTargetGroupAttributes',
                'elasticloadbalancing:RegisterTargets',
                'elasticloadbalancing:DeregisterTargets',
              ],
              resources: [
                `arn:aws:elasticloadbalancing:${spec.region}:${spec.accountId}:loadbalancer/app/*`,
                `arn:aws:elasticloadbalancing:${spec.region}:${spec.accountId}:targetgroup/*`,
              ],
            },
            {
              effect: 'Allow',
              actions: ['elasticloadbalancing:DeleteLoadBalancer', 'elasticloadbalancing:DeleteTargetGroup'],
              resources: [
                `arn:aws:elasticloadbalancing:${spec.region}:${spec.accountId}:loadbalancer/app/*`,
                `arn:aws:elasticloadbalancing:${spec.region}:${spec.accountId}:targetgroup/*`,
              ],
              conditions: { Null: { 'aws:ResourceTag/elbv2.k8s.aws/cluster': 'false' } },
            },
            {
              effect: 'Allow',
              actions: ['elasticloadbalancing:AddTags', 'elasticloadbalancing:RemoveTags'],
              resources: [
                `arn:aws:elasticloadbalancing:${spec.region}:${spec.accountId}:targetgroup/*`,
                `arn:aws:elasticloadbalancing:${spec.region}:${spec.accountId}:loadbalancer/app/*`,
                `arn:aws:elasticloadbalancing:${spec.region}:${spec.accountId}:listener/app/*/*/*`,
                `arn:aws:elasticloadbalancing:${spec.region}:${spec.accountId}:listener-rule/app/*/*/*/*`,
              ],
              conditions: { Null: { 'aws:ResourceTag/elbv2.k8s.aws/cluster': 'false' } },
            },
            {
              effect: 'Allow',
              actions: ['elasticloadbalancing:AddTags'],
              resources: [
                `arn:aws:elasticloadbalancing:${spec.region}:${spec.accountId}:targetgroup/*`,
                `arn:aws:elasticloadbalancing:${spec.region}:${spec.accountId}:loadbalancer/app/*`,
                `arn:aws:elasticloadbalancing:${spec.region}:${spec.accountId}:listener/app/*/*/*`,
                `arn:aws:elasticloadbalancing:${spec.region}:${spec.accountId}:listener-rule/app/*/*/*/*`,
              ],
              conditions: { Null: { 'aws:RequestTag/elbv2.k8s.aws/cluster': 'false' } },
            },
            {
              effect: 'Allow',
              actions: ['elasticloadbalancing:AddTags'],
              resources: [
                `arn:aws:elasticloadbalancing:${spec.region}:${spec.accountId}:targetgroup/*`,
                `arn:aws:elasticloadbalancing:${spec.region}:${spec.accountId}:loadbalancer/app/*`,
                `arn:aws:elasticloadbalancing:${spec.region}:${spec.accountId}:listener/app/*/*/*`,
                `arn:aws:elasticloadbalancing:${spec.region}:${spec.accountId}:listener-rule/app/*/*/*/*`,
              ],
              conditions: {
                StringEquals: {
                  'elasticloadbalancing:CreateAction': [
                    'CreateTargetGroup',
                    'CreateLoadBalancer',
                    'CreateListener',
                    'CreateRule',
                  ],
                },
              },
            },
          ]
        : [];
      const role = podIdentityRole(add, `${controllerPrefix}.controller-role`, name('gateway-lb-controller', 64), {
        statements: [
          { effect: 'Allow', actions: ['elasticloadbalancing:RegisterTargets', 'elasticloadbalancing:DeregisterTargets'], resources: loadBalancerTargetGroupIds.map((targetGroupId) => ref(targetGroupId, 'targetGroupArn')) },
          { effect: 'Allow', actions: [
            'elasticloadbalancing:DescribeTargetGroups', 'elasticloadbalancing:DescribeTargetGroupAttributes', 'elasticloadbalancing:DescribeTargetHealth',
            'elasticloadbalancing:DescribeLoadBalancers', 'elasticloadbalancing:DescribeListeners', 'elasticloadbalancing:DescribeTags',
            'ec2:DescribeAvailabilityZones', 'ec2:DescribeInstances', 'ec2:DescribeNetworkInterfaces', 'ec2:DescribeSecurityGroups', 'ec2:DescribeSubnets', 'ec2:DescribeVpcs',
          ], resources: ['*'] },
          ...albStatements,
        ],
      });
      const association = add('disposable', `${controllerPrefix}.controller-pod-identity`, 'eks', 'pod-identity-association', name('gateway-lb-controller'), {
        clusterResourceId: eks,
        namespace: controllerNamespace,
        serviceAccount: controllerAccount,
        roleResourceId: role,
        afterResourceId: 'addon.eks-pod-identity-agent',
      }, ['associationArn']);
      const [primaryBinding, ...additionalBindings] = loadBalancerBindings;
      if (!primaryBinding) return;
      composition(`incluster.${controllerPrefix}-controller`, applicationAwsPlatformCompositions.awsLoadBalancerController, [flux, association, envoyComposition], {
        namespace: controllerNamespace,
        serviceAccount: controllerAccount,
        chartVersion: pinnedVersion(envoyGateway.loadBalancerController.chartVersion, 'aws-load-balancer-controller'),
        region: spec.region,
        tolerations: tolerationsInput,
        nodeSelector,
        clusterName: ref(eks, 'clusterName'),
        vpcId: ref(vpc, 'vpcId'),
        ...(albIngress ? { albIngress: true } : {}),
        binding: primaryBinding,
        ...(additionalBindings.length > 0 ? { additionalBindings } : {}),
      });
    };
    const envoyGateway = spec.inCluster.envoyGateway;
    if (envoyGateway) {
      if (!/^v\d+\.\d+\.\d+$/u.test(envoyGateway.version)) throw new Error(`Envoy Gateway version ${envoyGateway.version} must be a pinned release such as v1.10.0.`);
      if (envoyGateway.replicas !== undefined && (!Number.isInteger(envoyGateway.replicas) || envoyGateway.replicas < 1)) {
        throw new Error(`ENVOY_GATEWAY_REPLICAS_INVALID: envoyGateway.replicas must be an integer >= 1 (received ${JSON.stringify(envoyGateway.replicas)}).`);
      }
      const served = (dns: ApplicationAwsPlatformEnvironment['dns']) => spec.environments.filter((environment) => environment.dns === dns).map(({ name: environment }) => environment);
      const internalEnvironments = served('split-horizon');
      const publicEnvironments = served('public');
      const resolvedPublicGateway = resolvePublicGatewayConfig(
        envoyGateway.publicGateway,
        new Set(spec.environments.map(({ name: environment }) => environment)),
        seenCertManagerIssuerNames,
      );
      const hasPublicGateway = publicEnvironments.length > 0 || resolvedPublicGateway.enabled;
      const internalEnvoyProxy = resolveEnvoyProxyConfig(envoyGateway.internalEnvoyProxy, 'internal-proxy', 'envoyGateway.internalEnvoyProxy', { allowLoadBalancer: false });
      const publicEnvoyProxy = resolveEnvoyProxyConfig(resolvedPublicGateway.envoyProxy, 'public-proxy', 'envoyGateway.publicGateway.envoyProxy');
      const internalLb = (envoyGateway.loadBalancers ?? []).find((lb) => lb.gateway === 'internal');
      const internalNlbPorts = internalLb
        ? new Set((internalLb.listeners?.length ? internalLb.listeners.map((l) => l.port) : [443]))
        : undefined;
      const tlsPassthroughListeners = resolveGatewayTlsPassthroughListeners(
        envoyGateway.tlsPassthroughListeners,
        {
          hasInternalGateway: internalEnvironments.length > 0,
          hasPublicGateway,
          ...(internalNlbPorts ? { internalNlbPorts } : {}),
        },
      );
      const internalProxyWithSafeListeners = internalEnvoyProxy && internalEnvoyProxy.enableProxyProtocol === true
        && !internalEnvoyProxy.proxyProtocolListeners
        && tlsPassthroughListeners.internal.length > 0
        ? {
            ...internalEnvoyProxy,
            proxyProtocolListeners: ['https'],
          }
        : internalEnvoyProxy;
      const publicHttpListeners = ['http', ...(resolvedPublicGateway.tlsCertificates.length > 0 ? ['https'] : [])];
      const publicPassthroughListenerNames = tlsPassthroughListeners.public.map(({ name: listenerName }) => String(listenerName));
      const publicGatewayClientIpDetection = hasPublicGateway && resolvedPublicGateway.clientIpDetection !== undefined
        ? resolvePublicGatewayClientIpDetection(resolvedPublicGateway.clientIpDetection, {
            ...(resolvedPublicGateway.envoyProxy?.proxyProtocolListeners
              ? { proxyProtocolListeners: resolvedPublicGateway.envoyProxy.proxyProtocolListeners }
              : {}),
            passthroughListeners: publicPassthroughListenerNames,
          })
        : undefined;
      const publicProxyWithSafeListeners = publicEnvoyProxy && publicEnvoyProxy.enableProxyProtocol === true
        && !publicEnvoyProxy.proxyProtocolListeners
        && (tlsPassthroughListeners.public.length > 0 || publicGatewayClientIpDetection !== undefined)
        ? {
            ...publicEnvoyProxy,
            proxyProtocolListeners: publicHttpListeners,
          }
        : publicEnvoyProxy;
      const publicGatewayExtAuth = hasPublicGateway && resolvedPublicGateway.extAuth
        ? resolvePublicGatewayExtAuth(resolvedPublicGateway.extAuth, {
            httpListeners: publicHttpListeners,
            passthroughListeners: publicPassthroughListenerNames,
            httpRedirectOnly: resolvedPublicGateway.httpRedirect && resolvedPublicGateway.tlsCertificates.length > 0,
          })
        : undefined;
      const envoyComposition = composition('incluster.envoy-gateway', applicationAwsPlatformCompositions.envoyGateway, [flux, certManagerComposition, ...(certificateKeeper && externalSecretsController ? [externalSecretsController] : [])], {
        ...(accessLogs.length > 0 ? { accessLogs: accessLogs.map(({ host, signal, method, paths, pathPrefixes }) => ({
          host, signal,
          ...(method ? { method } : {}),
          ...(paths?.length ? { paths: [...paths] } : {}),
          ...(pathPrefixes?.length ? { pathPrefixes: [...pathPrefixes] } : {}),
        })) } : {}),
        ...(certificateKeeper ? {
          certificateRetention: {
            region: spec.region,
            storeName: applicationAwsPlatformConventions.platformSecretStore,
            roleArn: ref(certificateKeeper.id, 'roleArn'),
            remoteKeys: Object.fromEntries(retainedCertificates.map(({ environment, name: secretName }) => [environment, secretName])),
          },
        } : {}),
        namespace: applicationAwsPlatformConventions.gatewayNamespace,
        version: envoyGateway.version,
        ...(envoyGateway.replicas !== undefined ? { replicas: envoyGateway.replicas } : {}),
        ...(envoyGateway.resources !== undefined ? { resources: envoyGateway.resources } : {}),
        tolerations: tolerationsInput,
        nodeSelector,
        gatewayClassName: applicationAwsPlatformConventions.gatewayClass,
        routeNamespaceLabel: applicationAwsPlatformConventions.gatewayNamespaceLabel,
        // The admission policy: a namespace's routes claim only <product>.<env zone>.
        routeHostnames: {
          productLabel: applicationAwsPlatformConventions.productNamespaceLabel,
          environmentLabel: applicationAwsPlatformConventions.environmentNamespaceLabel,
          environments: spec.environments.map(({ name: environment, dns }) => ({
            name: environment,
            zone: `${environment}.${parent}`,
            gateway: dns === 'split-horizon' ? 'internal' : 'public',
          })),
          ...(hasPublicGateway && resolvedPublicGateway.allowCrossGatewayTlsRoute ? { allowPublicTlsRoute: true } : {}),
          ...(hasPublicGateway && resolvedPublicGateway.allowedPublicHostnames.length > 0
            ? { publicCustomHostnames: resolvedPublicGateway.allowedPublicHostnames.map(({ product, environment, hostnames }) => ({ product, environment, hostnames: [...hostnames] })) }
            : {}),
        },
        gateways: [
          ...(internalEnvironments.length > 0
            ? [{
                name: 'internal',
                listener: { name: 'https', protocol: 'HTTPS', port: 443 },
                certificates: internalEnvironments.map((environment) => ({
                  environment,
                  dnsName: `*.${environment}.${parent}`,
                  issuer: `letsencrypt-${environment}`,
                  secretName: `wildcard-${environment}`,
                })),
                ...(internalProxyWithSafeListeners ? { envoyProxy: internalProxyWithSafeListeners } : {}),
                ...(tlsPassthroughListeners.internal.length > 0 ? { tlsPassthroughListeners: tlsPassthroughListeners.internal } : {}),
              }]
            : []),
          ...(hasPublicGateway
            ? [{
                name: 'public',
                listener: { name: 'http', protocol: 'HTTP', port: 80 },
                certificates: [],
                ...(resolvedPublicGateway.tlsCertificates.length > 0
                  ? {
                      tlsListener: {
                        name: 'https',
                        port: 443,
                        certificates: resolvedPublicGateway.tlsCertificates.map(({ secretName, dnsNames, issuer }) => ({
                          secretName,
                          dnsNames: [...dnsNames],
                          issuer,
                        })),
                      },
                    }
                  : {}),
                ...(resolvedPublicGateway.httpRedirect ? { httpRedirect: true } : {}),
                ...(publicProxyWithSafeListeners ? { envoyProxy: publicProxyWithSafeListeners } : {}),
                ...(publicGatewayClientIpDetection ? { clientIpDetection: publicGatewayClientIpDetection } : {}),
                ...(publicGatewayExtAuth ? { extAuth: publicGatewayExtAuth } : {}),
                ...(tlsPassthroughListeners.public.length > 0 ? { tlsPassthroughListeners: tlsPassthroughListeners.public } : {}),
              }]
            : []),
        ],
      });
      if (envoyGateway.loadBalancerController?.albIngress !== undefined && typeof envoyGateway.loadBalancerController.albIngress !== 'boolean') {
        throw new Error('envoyGateway.loadBalancerController.albIngress must be a boolean.');
      }
      if (envoyGateway.loadBalancerController?.albIngress === true && !(envoyGateway.loadBalancers?.length)) {
        throw new Error('envoyGateway.loadBalancerController.albIngress requires a gateway loadBalancer so the AWS Load Balancer Controller is installed.');
      }
      for (const loadBalancer of envoyGateway.loadBalancers ?? []) {
        registerGatewayLoadBalancer(loadBalancer, envoyGateway, internalEnvironments.length > 0, hasPublicGateway);
      }
      const firstLoadBalancer = envoyGateway.loadBalancers?.[0];
      if (firstLoadBalancer) {
        const controllerPrefix = loadBalancerGateways.has('internal')
          ? 'gateway.internal.lb'
          : `gateway.${firstLoadBalancer.gateway}.lb`;
        installSharedLoadBalancerController(controllerPrefix, envoyGateway, envoyComposition);
      }
      publicGatewayOutputMeta = hasPublicGateway
        ? {
            ...(publicEnvironments.length === 0 ? { enabled: true } : {}),
            ...(resolvedPublicGateway.tlsCertificates.length > 0 ? { tlsEnabled: true } : {}),
            ...(loadBalancerGateways.has('public')
              ? {
                  loadBalancer: {
                    dnsName: ref('gateway.public.lb', 'dnsName'),
                    hostedZoneId: ref('gateway.public.lb', 'canonicalHostedZoneId'),
                  },
                }
              : {}),
            ...(resolvedPublicGateway.allowedPublicHostnames.length > 0
              ? {
                  allowedPublicHostnames: resolvedPublicGateway.allowedPublicHostnames.map(
                    ({ product, environment, hostnames }) => ({
                      product,
                      environment,
                      hostnames: [...hostnames],
                    }),
                  ),
                }
              : {}),
          }
        : undefined;
    }
  }

  // ---- Disposable tier: the published outputs document --------------------
  const zoneOutputs = spec.environments.flatMap((environment) => {
    const zoneName = `${environment.name}.${parent}`;
    const publicId = `retained.zone.${environment.name}.public`;
    const publicZone = {
      environment: environment.name,
      name: zoneName,
      visibility: 'public',
      purpose: environment.dns === 'public' ? 'records-and-challenges' : 'challenges-only',
      hostedZoneId: ref(publicId, 'hostedZoneId'),
      nameServers: ref(publicId, 'nameServers'),
    };
    if (environment.dns === 'public') return [publicZone];
    return [publicZone, {
      environment: environment.name,
      name: zoneName,
      visibility: 'private',
      purpose: 'records',
      hostedZoneId: ref(`retained.zone.${environment.name}.private`, 'hostedZoneId'),
    }];
  });
  const conventions = applicationAwsPlatformConventions;
  // Products' setup Jobs run psql from the operand image the shared server runs.
  const postgresClientImage = spec.inCluster?.postgres ? pinnedImage(spec.inCluster.postgres.imageName, 'Postgres imageName') : undefined;
  const monitoredVolumes = [
    ...(spec.inCluster?.postgres
      ? [{
          service: 'postgres' as const,
          namespace: conventions.postgres.namespace,
          workload: conventions.postgresCluster,
          claimPrefix: conventions.postgresCluster,
          alarmThresholdPercent: applicationAwsPlatformVolumeAlarmThresholdPercent,
        }]
      : []),
    ...(rivetResolved
      ? [{
          service: 'rivet' as const,
          namespace: conventions.rivet.namespace,
          workload: conventions.rivet.service,
          claimPrefix: `data-${conventions.rivet.service}`,
          alarmThresholdPercent: applicationAwsPlatformVolumeAlarmThresholdPercent,
        }]
      : []),
    ...(spec.inCluster?.eventLog
      ? [{
          service: 'event-log' as const,
          namespace: conventions.eventLog.namespace,
          workload: conventions.eventLog.service,
          claimPrefix: conventions.eventLog.service,
          alarmThresholdPercent: applicationAwsPlatformVolumeAlarmThresholdPercent,
        }]
      : []),
  ];
  // The document outgrows one parameter as products are added, so it is published
  // as parts and the outputs parameter holds the pointer that pins them by version and digest.
  const alchemyStateLocation = applicationAwsPlatformStateLocation({
    application: spec.name,
    accountId: spec.accountId,
    region: spec.region,
  });
  const outputsParameter = `/archimancy/${spec.name}/outputs`;
  add('disposable', 'platform.outputs-document', 'ssm', 'parameter-document', applicationParameterDocumentPartsPath(outputsParameter), {
    document: {
      apiVersion: 'archimancy.awsPlatformOutputs/v1alpha1',
      platform: { name: spec.name, accountId: spec.accountId, region: spec.region, parentDomain: parent, posture },
      cluster: {
        name: ref(eks, 'clusterName'),
        arn: ref(eks, 'clusterArn'),
        endpoint: ref(eks, 'endpoint'),
        certificateAuthorityData: ref(eks, 'certificateAuthorityData'),
        version: spec.cluster.version,
        authentication: 'eks-token',
        controlPlaneCidrs: privateSubnetCidrs,
        publicSubnetCidrs,
        privateSubnetCidrs,
        albIngressEnabled: spec.inCluster?.envoyGateway?.loadBalancerController?.albIngress === true,
        serviceCidr: ref(eks, 'serviceIpv4Cidr'),
      },
      capacity: {
        stableTaint: { key: stable.taint.key, value: stable.taint.value },
        karpenter: {
          nodeRoleName: karpenterInputs.nodeRoleName,
          interruptionQueueName: karpenterInputs.interruptionQueueName,
          discoveryTag: karpenterInputs.discoveryTag,
          zones: karpenterInputs.zones,
        },
      },
      zones: zoneOutputs,
      gateways: [
        { name: 'internal', namespace: conventions.gatewayNamespace, environments: spec.environments.filter(({ dns }) => dns === 'split-horizon').map(({ name: environment }) => environment),
          ...(spec.inCluster?.envoyGateway?.internalClusterService ? { clusterService: spec.inCluster.envoyGateway.internalClusterService } : {}) },
        { name: 'public', namespace: conventions.gatewayNamespace, environments: spec.environments.filter(({ dns }) => dns === 'public').map(({ name: environment }) => environment), ...(publicGatewayOutputMeta ?? {}) },
      ],
      services: {
        postgres: {
          ...conventions.postgres,
          primaryAvailabilityZone,
          ...(postgresClientImage ? { cluster: conventions.postgresCluster, readService: conventions.postgresReadService, readOnlyService: conventions.postgresReadOnlyService, instances: postgresSpec?.instances ?? 2, clientImage: postgresClientImage,
            caCertificate: ref('incluster.postgres-ca', 'certificate') } : {}),
          ...(poolerSizing ? {
            pooler: {
              ...conventions.postgresPooler,
              connectionsPerDatabase: poolerSizing.connectionsPerDatabase,
              ...(poolerSizing.databaseLimits ? {
                databaseConnectionsPerDatabase: Object.fromEntries(
                  Object.entries(poolerSizing.databaseLimits).map(([dbName, limit]) => [dbName, limit.connectionsPerDatabase]),
                ),
              } : {}),
            },
          } : {}),
          ...(poolerSizing?.readPooler ? {
            readPooler: {
              ...conventions.postgresReadPooler,
              connectionsPerDatabase: poolerSizing.readPooler.connectionsPerDatabase,
              ...(poolerSizing.readPooler.databaseLimits ? {
                databaseConnectionsPerDatabase: Object.fromEntries(
                  Object.entries(poolerSizing.readPooler.databaseLimits).map(([dbName, limit]) => [dbName, limit.connectionsPerDatabase]),
                ),
              } : {}),
            },
          } : {}),
          ...(postgresUsesSsm ? { secretStore: 'ssm-parameter-store' as const } : {}),
          ...(tenantInstallations.length > 0 ? { installations: tenantInstallations } : {}),
          ...(databaseResets.length > 0 ? { databaseResets } : {}),
        },
        eventLog: {
          ...conventions.eventLog,
          ...(spec.inCluster?.eventLog
            ? {
              accounts: eventLogAccounts(spec.inCluster.eventLog.accounts).map(({ name: project, subjectPrefix }) => ({ project, subjectPrefix })),
              tenants: eventLogAccounts(spec.inCluster.eventLog.accounts)
                .flatMap(({ name: project, subjectPrefix, environments }) => eventLogUsers(spec, project, subjectPrefix, environments))
                .map(({ product, environment, subjectPrefix, stream, inboxPrefix, credentialsPath }) =>
                  ({ product, environment, subjectPrefix, stream, inboxPrefix, credentialsPath })),
            }
            : {}),
        },
        workflowEngine: {
          ...conventions.workflowEngine, api: conventions.workflowEngineApi,
          ...(spec.inCluster?.workflowEngine?.tenants?.length ? { tenants: applicationAwsWorkflowEngineTenants(spec) } : {}),
        },
        ...(rivetResolved ? {
          rivet: {
            ...conventions.rivet,
            pools: [...rivetResolved.pools],
            credentialsPath: rivetResolved.credentialsPath,
            ...(rivetUsesSsm ? { secretStore: 'ssm-parameter-store' as const } : {}),
            ...(rivetResolved.tenants.length > 0 ? { tenants: rivetResolved.tenants } : {}),
            ...(rivetResolved.objectStorage ? {
              objectStorage: {
                kind: rivetResolved.objectStorage.kind,
                bucket: bucketName(rivetResolved.objectStorage.bucketId),
                region: spec.region,
                prefix: rivetResolved.objectStorage.prefix,
              },
            } : {}),
          },
        } : {}),
        identity: {
          mode: 'per-project',
          namespaceTemplate: '{project}-{environment}',
          kratosAdmin: conventions.kratosAdmin,
          hydraAdmin: conventions.hydraAdmin,
          publicHostTemplate: `{project}.{environment}.${parent}`,
        },
        ...(spec.inCluster ? {
          metricsServer: {
            namespace: spec.inCluster.metricsServer === false ? 'kube-system' : (spec.inCluster.metricsServer?.namespace ?? 'kube-system'),
            enabled: spec.inCluster.metricsServer !== false,
          },
        } : {}),
      },
      secrets: {
        store: 'external-secrets',
        controllerRoleArn: ref(externalSecretsRole, 'roleArn'),
        tenantRolePrefix,
      },
      certificates: spec.environments.map(({ name: environment }) => ({ environment, issuer: `letsencrypt-${environment}`, wildcardSecret: `wildcard-${environment}` })),
      retained: {
        encryptionKeyArn: ref(key, 'keyArn'),
        buckets: spec.buckets.map(({ id, purpose }) => ({ id, purpose, name: ref(`retained.bucket.${id}`, 'bucketName'), arn: ref(`retained.bucket.${id}`, 'bucketArn') })),
        ...(spec.tableBuckets && spec.tableBuckets.length > 0 ? {
          tableBuckets: spec.tableBuckets.map(({ id }) => ({
            id,
            name: ref(`retained.table-bucket.${id}`, 'tableBucketName'),
            arn: ref(`retained.table-bucket.${id}`, 'tableBucketArn'),
          })),
        } : {}),
        repositories: spec.repositories.map((repository) => ({ name: repository, uri: ref(`retained.repository.${repository.replaceAll('/', '.')}`, 'repositoryUri') })),
        secrets: (spec.retainedSecrets ?? []).map(({ id, owner }) => ({ id, owner, arn: ref(`retained.secret.${id}`, 'secretArn') })),
      },
      ...(inbox ? {
        inbox: {
          domain: inbox.domain,
          hostedZoneId: ref(inbox.zone, 'hostedZoneId'),
          nameServers: ref(inbox.zone, 'nameServers'),
          bucket: { name: ref(inbox.bucket, 'bucketName'), arn: ref(inbox.bucket, 'bucketArn'), prefix: inbox.prefix },
          readerRoleArn: ref(inbox.reader, 'roleArn'),
          addresses: inbox.addresses,
        },
      } : {}),
      ...(monitoredVolumes.length > 0 ? {
        storage: {
          volumeUsageAlarmThresholdPercent: applicationAwsPlatformVolumeAlarmThresholdPercent,
          monitoredVolumes,
        },
      } : {}),
      alchemyState: {
        bucket: alchemyStateLocation.bucket,
        region: spec.region,
        prefix: alchemyStateLocation.prefix,
        productPrefixTemplate: 'products/{product}/{environment}',
        kmsKeyArn: ref(key, 'keyArn'),
      },
    },
  }, ['pointer', 'digest']);
  add('disposable', 'platform.outputs', 'ssm', 'parameter', outputsParameter, {
    description: `Archimancy platform ${spec.name} outputs (${'archimancy.awsPlatformOutputs/v1alpha1'}, published as ${'archimancy.parameterDocument/v1'})`,
    value: ref('platform.outputs-document', 'pointer'),
  }, ['parameterName', 'parameterArn']);

  const ordered = [...resources.values()];
  const plan = normalizeApplicationAwsDeploymentPlan({
    apiVersion: 'archimancy.awsPlan/v1alpha1',
    application: spec.name,
    environment: 'platform',
    region: spec.region,
    accountId: spec.accountId,
    lifecycleAuthority: 'alchemy',
    runtimeAccess: awsEmptyRuntimeAccessPlan(spec.name, `archimancy.awsPlatform/${spec.name}`),
    resources: ordered,
    runtimeArtifacts: [],
    runtimeBindings: [],
    edges: awsPlanEdges(ordered, 'AWS platform'),
    diagnostics: [],
    protectedDnsNames: [parent],
    digest: `sha256:${'0'.repeat(64)}`,
  });
  const errors = validateApplicationAwsDeploymentPlan(plan).filter(({ severity }) => severity === 'error');
  if (errors.length > 0) throw new Error(errors.map(({ code, message }) => `${code}: ${message}`).join('\n'));
  return plan;
}

/**
 * The product environments with databases on the shared server, each with its role names and the retained
 * credentials of its login roles. Refuses an unknown environment, an over-long or repeated database, and one product
 * environment declared under two application names (its roles are named for one application).
 */
function postgresTenantEnvironments(spec: ApplicationAwsPlatformSpec) {
  const environmentNames = new Set(spec.environments.map(({ name: environment }) => environment));
  const seen = new Set<string>();
  const environments = new Map<string, { readonly product: string; readonly environment: string; readonly application: string }>();
  for (const { product, environment, id, application, installation } of spec.inCluster?.postgres?.databases ?? []) {
    for (const [value, field] of [[product, 'product'], [environment, 'environment'], [id, 'database id']] as const) assertLabel(value, `tenant ${field}`);
    if (id === 'roles') throw new Error(`Tenant database id ${id} is reserved: ${product}'s role credentials live under postgres/roles/.`);
    if (!environmentNames.has(environment)) throw new Error(`Tenant database ${product}/${id} names unknown environment ${environment}.`);
    const database = applicationAwsPlatformTenantDatabaseName(product, environment, id);
    if (database.length > 63) throw new Error(`Tenant database name ${database} is longer than 63 characters.`);
    if (seen.has(database)) throw new Error(`Tenant database ${database} is declared twice.`);
    seen.add(database);
    if (installation !== undefined && (installation !== true || application !== undefined)) {
      throw new Error(`Tenant database ${product}/${id} must select either an application or a dedicated installation login.`);
    }
    if (installation) continue;
    const key = `${product}/${environment}`;
    const held = environments.get(key);
    if (held && held.application !== (application ?? product)) throw new Error(`Product ${product} environment ${environment} declares two application names.`);
    environments.set(key, { product, environment, application: application ?? product });
  }
  return [...environments.values()].map((tenant) => {
    const roles = { ...applicationPostgresRoleNames(tenant.application, tenant.environment), provisionerRole: applicationPostgresProvisionerRoleName(tenant.application, tenant.environment) };
    const credential = (kind: 'runtime' | 'provisioner', role: string) => ({
      id: `retained.postgres.${tenant.product}.${tenant.environment}.${kind}`,
      name: role,
      secretName: applicationAwsPlatformTenantRoleSecret(tenant.product, tenant.environment, kind),
    });
    return { ...tenant, roles, credentials: [credential('runtime', roles.runtimeRole), credential('provisioner', roles.provisionerRole)] };
  });
}

function applicationAwsWorkflowEngineTenants(spec: ApplicationAwsPlatformSpec) {
  const environments = new Set(spec.environments.map(environment => environment.name));
  const slugs = new Set<string>();
  return (spec.inCluster?.workflowEngine?.tenants ?? []).map(({ product, environment }) => {
    assertLabel(product, 'workflow engine tenant product');
    assertLabel(environment, 'workflow engine tenant environment');
    if (!environments.has(environment)) throw new Error(`Workflow engine tenant ${product} names unknown environment ${environment}.`);
    const slug = `${product}-${environment}`;
    if (slug.length > 40 || slugs.has(slug)) throw new Error(`Workflow engine tenant slug ${slug} is too long or declared twice.`);
    slugs.add(slug);
    return { product, environment, credentialsPath: `/${product}/${environment}/workflow-engine` };
  }).sort((left, right) => left.credentialsPath.localeCompare(right.credentialsPath));
}

// Measured on a shared staging engine (two product environments): 2,330 MiB resident against a
// 2,816 MiB limit, and 328m CPU while held to a 150m request on a 1-vCPU node that was refusing
// storage commands. Each instance requests 1 vCPU and 3 GiB with a 4 GiB memory ceiling and a
// 3 vCPU ceiling so cold-start recovery bursts cleanly while leaving kubelet/CNI/CSI headroom on a
// 4-vCPU node.
const defaultRivetEngineResources = {
  requests: { cpu: '1', memory: '3Gi' },
  limits: { cpu: '3', memory: '4Gi' },
} as const;

const defaultPostgresInstanceResources = {
  requests: { cpu: '250m', memory: '1Gi' },
  limits: { memory: '2Gi' },
} as const;

/** What the cluster's own controllers request on a stable node (CNI, proxy, CSI, Karpenter, Flux, metrics). */
const stableNodeControllerReserve = { cpuCores: 0.5, memoryBytes: 1024 ** 3 } as const;

/** Graviton sizes and their vCPUs; memory per vCPU comes from the family letter. */
const gravitonVcpus: Readonly<Record<string, number>> = { medium: 1, large: 2, xlarge: 4, '2xlarge': 8, '4xlarge': 16, '8xlarge': 32 };
const gravitonGiBPerVcpu: Readonly<Record<string, number>> = { c: 2, m: 4, r: 8 };
const burstableGraviton: Readonly<Record<string, { readonly vcpus: number; readonly memoryGiB: number }>> = {
  't4g.small': { vcpus: 2, memoryGiB: 2 },
  't4g.medium': { vcpus: 2, memoryGiB: 4 },
  't4g.large': { vcpus: 2, memoryGiB: 8 },
  't4g.xlarge': { vcpus: 4, memoryGiB: 16 },
};

/**
 * Conservative pod-allocatable CPU and memory of an EC2 instance type as an EKS
 * node: capacity less the kubelet's reservation, eviction threshold and the
 * kernel's share. Undefined for a type the plan does not know.
 */
function applicationAwsStableNodeAllocatable(instanceType: string): { readonly cpuCores: number; readonly memoryBytes: number } | undefined {
  const burstable = burstableGraviton[instanceType];
  const graviton = /^([cmr])[6-8]gd?\.([0-9a-z]+)$/u.exec(instanceType);
  const vcpus = burstable?.vcpus ?? (graviton ? gravitonVcpus[graviton[2] ?? ''] : undefined);
  const memoryGiB = burstable?.memoryGiB ?? (graviton && vcpus !== undefined ? vcpus * (gravitonGiBPerVcpu[graviton[1] ?? ''] ?? 0) : undefined);
  if (vcpus === undefined || memoryGiB === undefined || memoryGiB === 0) return undefined;
  return {
    cpuCores: vcpus - 0.1,
    memoryBytes: memoryGiB * 1024 ** 3 * 0.93 - 600 * 1024 ** 2,
  };
}

/**
 * Refuses a stable node group whose smallest instance type cannot hold, on one
 * node, the platform state that may have to share it: the Rivet engine (when it
 * may run on stable nodes), one PostgreSQL instance and the cluster's own
 * controllers. Zone-bound volumes can force exactly that co-location, and a
 * node whose requests understate its load runs its kubelet out of CPU.
 */
function assertStableNodeCapacity(
  instanceTypes: readonly string[],
  workloads: readonly { readonly name: string; readonly requests: { readonly cpu: string; readonly memory: string } }[],
): void {
  if (workloads.length === 0) return;
  const cpuCores = stableNodeControllerReserve.cpuCores + workloads.reduce((sum, { requests }) => sum + (parseApplicationKubernetesQuantity(requests.cpu) ?? 0), 0);
  const memoryBytes = stableNodeControllerReserve.memoryBytes + workloads.reduce((sum, { requests }) => sum + (parseApplicationKubernetesQuantity(requests.memory) ?? 0), 0);
  for (const instanceType of instanceTypes) {
    const allocatable = applicationAwsStableNodeAllocatable(instanceType);
    if (!allocatable) continue;
    if (cpuCores > allocatable.cpuCores || memoryBytes > allocatable.memoryBytes) {
      const gib = (bytes: number) => (bytes / 1024 ** 3).toFixed(1);
      throw new Error(`Stable node instance type ${instanceType} cannot hold ${workloads.map(({ name }) => name).join(', ')} and the cluster controllers on one node: they request ${cpuCores.toFixed(2)} CPU and ${gib(memoryBytes)} GiB, and the node allocates about ${allocatable.cpuCores.toFixed(2)} CPU and ${gib(allocatable.memoryBytes)} GiB. Choose a larger stable instance type.`);
    }
  }
}

const kubernetesCpuQuantity = /^\d+(?:\.\d+)?m?$/u;
const kubernetesMemoryQuantity = /^\d+(?:\.\d+)?(?:Ki|Mi|Gi|Ti|Pi|Ei|k|M|G|T|P|E)?$/u;

function assertKubernetesCpuQuantity(value: string, field: string): number {
  if (typeof value !== 'string' || value !== value.trim() || !kubernetesCpuQuantity.test(value)) {
    throw new Error(`${field} ${JSON.stringify(value)} must be a positive Kubernetes CPU quantity (for example 250m or 1).`);
  }
  const parsed = parseApplicationKubernetesQuantity(value);
  if (parsed === undefined || parsed <= 0) {
    throw new Error(`${field} ${JSON.stringify(value)} must be a positive Kubernetes CPU quantity (for example 250m or 1).`);
  }
  return parsed;
}

function assertKubernetesMemoryQuantity(value: string, field: string): number {
  if (typeof value !== 'string' || value !== value.trim() || !kubernetesMemoryQuantity.test(value)) {
    throw new Error(`${field} ${JSON.stringify(value)} must be a positive Kubernetes memory quantity (for example 512Mi or 2Gi).`);
  }
  const parsed = parseApplicationKubernetesQuantity(value);
  if (parsed === undefined || parsed <= 0) {
    throw new Error(`${field} ${JSON.stringify(value)} must be a positive Kubernetes memory quantity (for example 512Mi or 2Gi).`);
  }
  return parsed;
}

// A type alias, not an interface: the plan's JSON configuration needs its implicit index signature.
type ResolvedContainerResources = {
  readonly requests: { readonly cpu: string; readonly memory: string };
  readonly limits: { readonly cpu?: string; readonly memory: string };
};

function resolveContainerResources(
  raw: ApplicationAwsPlatformContainerResources | undefined,
  defaults: { readonly requests: { readonly cpu: string; readonly memory: string }; readonly limits: { readonly cpu?: string; readonly memory: string } },
  label: string,
): ResolvedContainerResources {
  const requestCpu = raw?.requests?.cpu ?? defaults.requests.cpu;
  const requestMemory = raw?.requests?.memory ?? defaults.requests.memory;
  const limitMemory = raw?.limits?.memory ?? defaults.limits.memory;
  const limitCpu = raw?.limits?.cpu ?? defaults.limits.cpu;
  const requestCpuCores = assertKubernetesCpuQuantity(requestCpu, `${label} resources.requests.cpu`);
  const requestMemoryBytes = assertKubernetesMemoryQuantity(requestMemory, `${label} resources.requests.memory`);
  const limitMemoryBytes = assertKubernetesMemoryQuantity(limitMemory, `${label} resources.limits.memory`);
  if (limitCpu !== undefined) {
    const limitCpuCores = assertKubernetesCpuQuantity(limitCpu, `${label} resources.limits.cpu`);
    if (requestCpuCores > limitCpuCores) {
      throw new Error(`${label} resources.requests.cpu (${requestCpu}) cannot exceed resources.limits.cpu (${limitCpu}).`);
    }
  }
  if (requestMemoryBytes > limitMemoryBytes) {
    throw new Error(`${label} resources.requests.memory (${requestMemory}) cannot exceed resources.limits.memory (${limitMemory}).`);
  }
  return {
    requests: { cpu: requestCpu, memory: requestMemory },
    limits: { ...(limitCpu !== undefined ? { cpu: limitCpu } : {}), memory: limitMemory },
  };
}

function resolveGatewayTlsPassthroughListeners(
  listeners: readonly ApplicationAwsPlatformTlsPassthroughListener[] | undefined,
  context: {
    readonly hasInternalGateway: boolean;
    readonly hasPublicGateway: boolean;
    readonly internalNlbPorts?: ReadonlySet<number>;
  },
): {
  readonly internal: readonly DeploymentJsonObject[];
  readonly public: readonly DeploymentJsonObject[];
} {
  if (!listeners?.length) return { internal: [], public: [] };
  const labelPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
  const seenByGateway = {
    internal: { names: new Set<string>(['http', 'https']), ports: new Set<number>([80, 443]) },
    public: { names: new Set<string>(['http', 'https']), ports: new Set<number>([80, 443]) },
  };
  const internal: DeploymentJsonObject[] = [];
  const publicListeners: DeploymentJsonObject[] = [];
  for (const listener of listeners) {
    const gateway = listener.gateway ?? 'public';
    if (gateway !== 'internal' && gateway !== 'public') {
      throw new Error(`ENVOY_TLS_LISTENER_INVALID: listener "${String(listener.name)}" gateway "${String(gateway)}" must be "internal" or "public".`);
    }
    if (gateway === 'internal' && !context.hasInternalGateway) {
      throw new Error(`ENVOY_TLS_LISTENER_INVALID: listener "${String(listener.name)}" targets gateway "internal", but no split-horizon environments create an internal Gateway.`);
    }
    if (gateway === 'public' && !context.hasPublicGateway) {
      throw new Error(`ENVOY_TLS_LISTENER_INVALID: listener "${String(listener.name)}" targets gateway "public", but no public environments create a public Gateway (set envoyGateway.publicGateway: true to opt in).`);
    }
    if (typeof listener.name !== 'string' || !labelPattern.test(listener.name)) {
      throw new Error(`ENVOY_TLS_LISTENER_INVALID: listener name "${String(listener.name)}" must be a lowercase DNS label.`);
    }
    const seen = seenByGateway[gateway];
    if (seen.names.has(listener.name)) {
      throw new Error(`ENVOY_TLS_LISTENER_INVALID: listener name "${listener.name}" conflicts with an existing listener on gateway "${gateway}".`);
    }
    seen.names.add(listener.name);
    if (!Number.isInteger(listener.port) || listener.port < 1 || listener.port > 65535) {
      throw new Error(`ENVOY_TLS_LISTENER_INVALID: listener "${listener.name}" port "${String(listener.port)}" must be an integer between 1 and 65535.`);
    }
    if (seen.ports.has(listener.port)) {
      throw new Error(`ENVOY_TLS_LISTENER_INVALID: listener "${listener.name}" port ${listener.port} conflicts with an existing listener on gateway "${gateway}".`);
    }
    seen.ports.add(listener.port);
    if (gateway === 'internal' && context.internalNlbPorts && !context.internalNlbPorts.has(listener.port)) {
      throw new Error(
        `ENVOY_TLS_LISTENER_INVALID: listener "${listener.name}" targets gateway "internal" on port ${listener.port}, but the platform-managed internal NLB only forwards port 443; target gateway "public" or manage external NLB forwarding.`,
      );
    }
    const hostname = listener.hostname;
    if (hostname !== undefined) {
      const parts = typeof hostname === 'string' ? hostname.split('.') : [];
      if (typeof hostname !== 'string' || hostname.length > 253 || parts.length < 2 || !parts.every((part) => labelPattern.test(part))) {
        throw new Error(`ENVOY_TLS_LISTENER_INVALID: listener "${listener.name}" hostname "${String(hostname)}" must be a valid lowercase DNS hostname.`);
      }
    }
    const allowedNamespaces = listener.allowedNamespaces ?? (gateway === 'public' ? 'All' : 'Selector');
    if (allowedNamespaces !== 'All' && allowedNamespaces !== 'Same' && allowedNamespaces !== 'Selector') {
      throw new Error(`ENVOY_TLS_LISTENER_INVALID: listener "${listener.name}" allowedNamespaces "${String(allowedNamespaces)}" must be "All", "Same", or "Selector".`);
    }
    const entry: DeploymentJsonObject = {
      name: listener.name,
      port: listener.port,
      ...(hostname !== undefined ? { hostname } : {}),
      allowedNamespaces,
    };
    if (gateway === 'internal') internal.push(entry);
    else publicListeners.push(entry);
  }
  return { internal, public: publicListeners };
}

function resolveExternalDnsConfig(
  externalDns: NonNullable<ApplicationAwsPlatformSpec['inCluster']>['externalDns'],
  parent: string,
  environmentRecordZoneNames: ReadonlySet<string>,
): {
  readonly sources: readonly string[];
  readonly extraDnsZones: readonly ApplicationAwsPlatformExtraDnsZone[];
} {
  const rawSources = externalDns.sources ?? ['gateway-httproute', 'service'];
  if (!Array.isArray(rawSources) || rawSources.length === 0) {
    throw new Error('EXTERNAL_DNS_CONFIG_INVALID: externalDns.sources must be a non-empty array when provided.');
  }
  const seenSources = new Set<string>();
  const sources: string[] = [];
  for (const source of rawSources) {
    if (typeof source !== 'string' || source.trim() === '' || /\s/u.test(source)) {
      throw new Error(`EXTERNAL_DNS_CONFIG_INVALID: externalDns source "${String(source)}" must be a non-empty token without whitespace.`);
    }
    if (seenSources.has(source)) {
      throw new Error(`EXTERNAL_DNS_CONFIG_INVALID: duplicate externalDns source "${source}".`);
    }
    seenSources.add(source);
    sources.push(source);
  }
  const rawExtraZones = externalDns.extraDnsZones ?? [];
  if (!Array.isArray(rawExtraZones)) {
    throw new Error('EXTERNAL_DNS_CONFIG_INVALID: externalDns.extraDnsZones must be an array when provided.');
  }
  const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
  const hostedZoneIdPattern = /^Z[A-Z0-9]+$/u;
  const seenDomains = new Set<string>(environmentRecordZoneNames);
  const seenZoneIds = new Set<string>();
  const extraDnsZones: ApplicationAwsPlatformExtraDnsZone[] = [];
  for (const entry of rawExtraZones) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('EXTERNAL_DNS_CONFIG_INVALID: externalDns.extraDnsZones entries must be objects with domain and hostedZoneId.');
    }
    const domain = typeof entry.domain === 'string' ? normalizeDnsName(entry.domain) : '';
    const labels = domain.split('.');
    if (!domain || domain.length > 253 || labels.length < 2 || !labels.every((part) => dnsLabel.test(part))) {
      throw new Error(`EXTERNAL_DNS_CONFIG_INVALID: extraDnsZones domain "${String(entry.domain)}" must be a valid DNS zone name.`);
    }
    if (domain === parent) {
      throw new Error(`EXTERNAL_DNS_CONFIG_INVALID: extraDnsZones domain "${domain}" cannot match the protected platform apex "${parent}".`);
    }
    if (seenDomains.has(domain)) {
      throw new Error(`EXTERNAL_DNS_CONFIG_INVALID: extraDnsZones domain "${domain}" is duplicated or already managed as an environment zone.`);
    }
    const hostedZoneId = typeof entry.hostedZoneId === 'string' ? entry.hostedZoneId : '';
    if (!hostedZoneIdPattern.test(hostedZoneId)) {
      throw new Error(`EXTERNAL_DNS_CONFIG_INVALID: extraDnsZones hostedZoneId "${String(entry.hostedZoneId)}" must match /^Z[A-Z0-9]+$/.`);
    }
    if (seenZoneIds.has(hostedZoneId)) {
      throw new Error(`EXTERNAL_DNS_CONFIG_INVALID: duplicate extraDnsZones hostedZoneId "${hostedZoneId}".`);
    }
    seenDomains.add(domain);
    seenZoneIds.add(hostedZoneId);
    extraDnsZones.push({ domain, hostedZoneId });
  }
  return { sources, extraDnsZones };
}

function resolveCertManagerExtraDnsZones(
  rawExtraZones: readonly ApplicationAwsPlatformExtraDnsZone[] | undefined,
  parent: string,
  environmentZoneNames: ReadonlySet<string>,
): readonly ApplicationAwsPlatformExtraDnsZone[] {
  if (!rawExtraZones?.length) return [];
  if (!Array.isArray(rawExtraZones)) {
    throw new Error('CERT_MANAGER_CONFIG_INVALID: certManager.extraDnsZones must be an array when provided.');
  }
  const dnsLabel = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
  const hostedZoneIdPattern = /^Z[A-Z0-9]+$/u;
  const seenDomains = new Set<string>(environmentZoneNames);
  const seenZoneIds = new Set<string>();
  const extraDnsZones: ApplicationAwsPlatformExtraDnsZone[] = [];
  for (const entry of rawExtraZones) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
      throw new Error('CERT_MANAGER_CONFIG_INVALID: certManager.extraDnsZones entries must be objects with domain and hostedZoneId.');
    }
    const domain = typeof entry.domain === 'string' ? normalizeDnsName(entry.domain) : '';
    const labels = domain.split('.');
    if (!domain || domain.length > 253 || labels.length < 2 || !labels.every((part) => dnsLabel.test(part))) {
      throw new Error(`CERT_MANAGER_CONFIG_INVALID: extraDnsZones domain "${String(entry.domain)}" must be a valid DNS zone name.`);
    }
    if (domain === parent) {
      throw new Error(`CERT_MANAGER_CONFIG_INVALID: extraDnsZones domain "${domain}" cannot match the protected platform apex "${parent}".`);
    }
    if (seenDomains.has(domain)) {
      throw new Error(`CERT_MANAGER_CONFIG_INVALID: extraDnsZones domain "${domain}" is duplicated or already managed as an environment zone.`);
    }
    const hostedZoneId = typeof entry.hostedZoneId === 'string' ? entry.hostedZoneId : '';
    if (!hostedZoneIdPattern.test(hostedZoneId)) {
      throw new Error(`CERT_MANAGER_CONFIG_INVALID: extraDnsZones hostedZoneId "${String(entry.hostedZoneId)}" must match /^Z[A-Z0-9]+$/.`);
    }
    if (seenZoneIds.has(hostedZoneId)) {
      throw new Error(`CERT_MANAGER_CONFIG_INVALID: duplicate extraDnsZones hostedZoneId "${hostedZoneId}".`);
    }
    seenDomains.add(domain);
    seenZoneIds.add(hostedZoneId);
    extraDnsZones.push({ domain, hostedZoneId });
  }
  return extraDnsZones;
}

function resolveEnvoyProxyConfig(
  proxy: ApplicationAwsPlatformEnvoyProxyConfig | undefined,
  proxyName: string,
  fieldPath: string,
  options?: { readonly allowLoadBalancer?: boolean },
): DeploymentJsonObject | undefined {
  if (!proxy) return undefined;
  if (proxy.serviceType !== undefined && proxy.serviceType !== 'ClusterIP' && proxy.serviceType !== 'LoadBalancer') {
    throw new Error(`ENVOY_PROXY_CONFIG_INVALID: ${fieldPath}.serviceType must be "ClusterIP" or "LoadBalancer".`);
  }
  if (proxy.serviceType === 'LoadBalancer' && options?.allowLoadBalancer === false) {
    throw new Error(
      `ENVOY_PROXY_CONFIG_INVALID: ${fieldPath}.serviceType cannot be "LoadBalancer" on the internal gateway; declare load balancers in envoyGateway.loadBalancers.`,
    );
  }
  if (proxy.replicas !== undefined && (!Number.isInteger(proxy.replicas) || proxy.replicas < 1)) {
    throw new Error(`ENVOY_PROXY_CONFIG_INVALID: ${fieldPath}.replicas must be an integer >= 1 (received ${JSON.stringify(proxy.replicas)}).`);
  }
  if (proxy.proxyProtocolListeners !== undefined) {
    if (!Array.isArray(proxy.proxyProtocolListeners) || proxy.proxyProtocolListeners.length === 0) {
      throw new Error(`ENVOY_PROXY_CONFIG_INVALID: ${fieldPath}.proxyProtocolListeners must be a non-empty array when provided.`);
    }
    const labelPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
    for (const listenerName of proxy.proxyProtocolListeners) {
      if (typeof listenerName !== 'string' || !labelPattern.test(listenerName)) {
        throw new Error(`ENVOY_PROXY_CONFIG_INVALID: ${fieldPath}.proxyProtocolListeners entry "${String(listenerName)}" must be a lowercase DNS label.`);
      }
    }
  }
  const resourcesJson: DeploymentJsonObject | undefined = proxy.resources
    ? {
        ...(proxy.resources.requests
          ? {
              requests: {
                ...(proxy.resources.requests.cpu !== undefined ? { cpu: proxy.resources.requests.cpu } : {}),
                ...(proxy.resources.requests.memory !== undefined ? { memory: proxy.resources.requests.memory } : {}),
              },
            }
          : {}),
        ...(proxy.resources.limits
          ? {
              limits: {
                ...(proxy.resources.limits.cpu !== undefined ? { cpu: proxy.resources.limits.cpu } : {}),
                ...(proxy.resources.limits.memory !== undefined ? { memory: proxy.resources.limits.memory } : {}),
              },
            }
          : {}),
      }
    : undefined;
  return {
    name: proxyName,
    ...(proxy.serviceType !== undefined ? { serviceType: proxy.serviceType } : {}),
    ...(proxy.replicas !== undefined ? { replicas: proxy.replicas } : {}),
    ...(resourcesJson !== undefined ? { resources: resourcesJson } : {}),
    ...(proxy.enableProxyProtocol === true ? { enableProxyProtocol: true } : {}),
    ...(proxy.proxyProtocolListeners !== undefined ? { proxyProtocolListeners: [...proxy.proxyProtocolListeners] } : {}),
  };
}

function resolvePublicGatewayConfig(
  raw: boolean | ApplicationAwsPlatformPublicGateway | undefined,
  knownEnvironments: ReadonlySet<string>,
  knownIssuers: ReadonlySet<string>,
): {
  readonly enabled: boolean;
  readonly tlsCertificates: readonly ApplicationAwsPlatformPublicGatewayTlsCertificate[];
  readonly httpRedirect: boolean;
  readonly envoyProxy?: ApplicationAwsPlatformEnvoyProxyConfig;
  readonly clientIpDetection?: ApplicationAwsPlatformGatewayClientIpDetection;
  readonly extAuth?: ApplicationAwsPlatformGatewayExtAuth;
  readonly allowCrossGatewayTlsRoute: boolean;
  readonly allowedPublicHostnames: readonly ApplicationAwsPlatformPublicGatewayHostnameRule[];
} {
  if (raw === undefined || raw === false) {
    return { enabled: false, tlsCertificates: [], httpRedirect: false, allowCrossGatewayTlsRoute: false, allowedPublicHostnames: [] };
  }
  if (raw === true) {
    return { enabled: true, tlsCertificates: [], httpRedirect: false, allowCrossGatewayTlsRoute: false, allowedPublicHostnames: [] };
  }
  const enabled = raw.enabled !== false;
  const labelPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
  const dnsHostnamePattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/u;
  const certDnsNamePattern = /^(?:\*\.)?[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/u;
  const tlsCertificates = raw.tlsCertificates ?? [];
  const seenSecretNames = new Set<string>();
  for (const cert of tlsCertificates) {
    if (typeof cert.secretName !== 'string' || !labelPattern.test(cert.secretName)) {
      throw new Error(`ENVOY_PUBLIC_GATEWAY_INVALID: tlsCertificates secretName "${String(cert.secretName)}" must be a lowercase DNS label.`);
    }
    if (seenSecretNames.has(cert.secretName)) {
      throw new Error(`ENVOY_PUBLIC_GATEWAY_INVALID: duplicate tlsCertificates secretName "${cert.secretName}".`);
    }
    seenSecretNames.add(cert.secretName);
    if (!Array.isArray(cert.dnsNames) || cert.dnsNames.length === 0 || !cert.dnsNames.every((dnsName) => typeof dnsName === 'string' && certDnsNamePattern.test(dnsName))) {
      throw new Error(`ENVOY_PUBLIC_GATEWAY_INVALID: tlsCertificates "${cert.secretName}" dnsNames must be a non-empty array of valid DNS names.`);
    }
    if (typeof cert.issuer !== 'string' || !knownIssuers.has(cert.issuer)) {
      throw new Error(`ENVOY_PUBLIC_GATEWAY_INVALID: tlsCertificates "${cert.secretName}" issuer "${String(cert.issuer)}" is not a configured cert-manager ClusterIssuer.`);
    }
  }
  const httpRedirect = raw.httpRedirect === true;
  if (httpRedirect && tlsCertificates.length === 0) {
    throw new Error('ENVOY_PUBLIC_GATEWAY_INVALID: httpRedirect requires at least one entry in tlsCertificates.');
  }
  const allowedPublicHostnames = raw.allowedPublicHostnames ?? [];
  const seenPublicHostnames = new Map<string, string>();
  for (const rule of allowedPublicHostnames) {
    if (typeof rule.product !== 'string' || !labelPattern.test(rule.product)) {
      throw new Error(`ENVOY_PUBLIC_GATEWAY_INVALID: allowedPublicHostnames product "${String(rule.product)}" must be a lowercase DNS label.`);
    }
    if (!knownEnvironments.has(rule.environment)) {
      throw new Error(`ENVOY_PUBLIC_GATEWAY_INVALID: allowedPublicHostnames environment "${String(rule.environment)}" is not declared in spec.environments.`);
    }
    if (!Array.isArray(rule.hostnames) || rule.hostnames.length === 0) {
      throw new Error(`ENVOY_PUBLIC_GATEWAY_INVALID: allowedPublicHostnames for "${rule.product}/${rule.environment}" must list at least one hostname.`);
    }
    const owner = `${rule.product}/${rule.environment}`;
    for (const hostname of rule.hostnames) {
      if (typeof hostname !== 'string' || !dnsHostnamePattern.test(hostname)) {
        throw new Error(`ENVOY_PUBLIC_GATEWAY_INVALID: allowedPublicHostnames hostname "${String(hostname)}" must be a valid non-wildcard lowercase DNS hostname.`);
      }
      const existingOwner = seenPublicHostnames.get(hostname);
      if (existingOwner !== undefined) {
        throw new Error(`ENVOY_PUBLIC_GATEWAY_INVALID: allowedPublicHostnames hostname "${hostname}" is already bound to "${existingOwner}" (cannot also bind to "${owner}").`);
      }
      seenPublicHostnames.set(hostname, owner);
    }
  }
  return {
    enabled,
    tlsCertificates,
    httpRedirect,
    ...(raw.envoyProxy ? { envoyProxy: raw.envoyProxy } : {}),
    ...(raw.clientIpDetection !== undefined ? { clientIpDetection: raw.clientIpDetection } : {}),
    ...(raw.extAuth !== undefined ? { extAuth: raw.extAuth } : {}),
    allowCrossGatewayTlsRoute: raw.allowCrossGatewayTlsRoute === true,
    allowedPublicHostnames,
  };
}

const ipv4MappedIpv6Prefix = 0x0000_0000_0000_0000_0000_ffff_0000_0000n;
const ipv4MappedIpv6Mask96 = ((1n << 96n) - 1n) << 32n;

function parseIpv4OctetsToUint32(address: string): number | undefined {
  const parts = address.split('.');
  if (parts.length !== 4) return undefined;
  let value = 0;
  for (const part of parts) {
    if (!/^(?:0|[1-9][0-9]{0,2})$/u.test(part)) return undefined;
    const octet = Number(part);
    if (!Number.isInteger(octet) || octet < 0 || octet > 255) return undefined;
    value = (value << 8) | octet;
  }
  return value >>> 0;
}

function parseIpv6ToBigInt(address: string): bigint | undefined {
  if (address.length === 0 || address.includes('%') || /\s/u.test(address)) return undefined;
  const doubleColonParts = address.split('::');
  if (doubleColonParts.length > 2) return undefined;

  const parseGroups = (segment: string, allowIpv4Tail: boolean): readonly number[] | undefined => {
    if (segment.length === 0) return [];
    const tokens = segment.split(':');
    const groups: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i];
      if (token === undefined || token.length === 0) return undefined;
      if (token.includes('.')) {
        if (!allowIpv4Tail || i !== tokens.length - 1) return undefined;
        const ipv4 = parseIpv4OctetsToUint32(token);
        if (ipv4 === undefined) return undefined;
        groups.push((ipv4 >>> 16) & 0xffff, ipv4 & 0xffff);
      } else {
        if (!/^[0-9a-fA-F]{1,4}$/u.test(token)) return undefined;
        groups.push(Number.parseInt(token, 16));
      }
    }
    return groups;
  };

  let allGroups: number[];
  if (doubleColonParts.length === 2) {
    const left = parseGroups(doubleColonParts[0] ?? '', false);
    const right = parseGroups(doubleColonParts[1] ?? '', true);
    if (!left || !right) return undefined;
    const missing = 8 - left.length - right.length;
    if (missing < 1) return undefined;
    allGroups = [...left, ...Array<number>(missing).fill(0), ...right];
  } else {
    const parsed = parseGroups(doubleColonParts[0] ?? '', true);
    if (!parsed || parsed.length !== 8) return undefined;
    allGroups = [...parsed];
  }
  let result = 0n;
  for (const group of allGroups) {
    result = (result << 16n) | BigInt(group);
  }
  return result;
}

function validateTrustedClientIpCidr(cidr: unknown): string {
  if (typeof cidr !== 'string' || cidr.length === 0 || cidr.trim() !== cidr) {
    throw new Error(`ENVOY_PUBLIC_GATEWAY_CLIENT_IP_DETECTION_INVALID: trustedCidrs entry "${String(cidr)}" must be a valid IPv4 or IPv6 CIDR block.`);
  }
  const slashIndex = cidr.indexOf('/');
  if (slashIndex === -1 || cidr.indexOf('/', slashIndex + 1) !== -1) {
    throw new Error(`ENVOY_PUBLIC_GATEWAY_CLIENT_IP_DETECTION_INVALID: trustedCidrs entry "${cidr}" must include a single "/prefix" length.`);
  }
  const address = cidr.slice(0, slashIndex);
  const prefixText = cidr.slice(slashIndex + 1);
  if (!/^(?:0|[1-9][0-9]{0,2})$/u.test(prefixText)) {
    throw new Error(`ENVOY_PUBLIC_GATEWAY_CLIENT_IP_DETECTION_INVALID: trustedCidrs entry "${cidr}" has an invalid prefix length.`);
  }
  const prefix = Number(prefixText);

  if (address.includes(':')) {
    const parsedIpv6 = parseIpv6ToBigInt(address);
    if (parsedIpv6 === undefined || prefix < 1 || prefix > 128) {
      throw new Error(`ENVOY_PUBLIC_GATEWAY_CLIENT_IP_DETECTION_INVALID: trustedCidrs entry "${cidr}" is not a valid non-wildcard IPv6 CIDR block.`);
    }
    const mask = ((1n << BigInt(prefix)) - 1n) << BigInt(128 - prefix);
    const network = parsedIpv6 & mask;
    // Reject the unspecified / IPv4-compatible prefix space (::/1..::/96), ::ffff:0:0/96,
    // any IPv6 supernet covering ::ffff:0:0/96, and any subnet inside ::ffff:0:0/96.
    const coversIpv4Mapped = prefix <= 96 && (ipv4MappedIpv6Prefix & mask) === network;
    const withinIpv4Mapped = prefix > 96 && (network & ipv4MappedIpv6Mask96) === ipv4MappedIpv6Prefix;
    const coversIpv4Compatible = prefix <= 96 && network === 0n;
    if (coversIpv4Mapped || withinIpv4Mapped || coversIpv4Compatible) {
      throw new Error(`ENVOY_PUBLIC_GATEWAY_CLIENT_IP_DETECTION_INVALID: trustedCidrs entry "${cidr}" must not cover ::/0-::/96 or IPv4-mapped ::ffff:0:0/96.`);
    }
    return cidr;
  }

  const parsedIpv4 = parseIpv4OctetsToUint32(address);
  if (parsedIpv4 === undefined || prefix < 1 || prefix > 32) {
    throw new Error(`ENVOY_PUBLIC_GATEWAY_CLIENT_IP_DETECTION_INVALID: trustedCidrs entry "${cidr}" is not a valid non-wildcard IPv4 CIDR block.`);
  }
  return cidr;
}

function resolvePublicGatewayClientIpDetection(
  raw: ApplicationAwsPlatformGatewayClientIpDetection,
  context: {
    readonly proxyProtocolListeners?: readonly string[];
    readonly passthroughListeners: readonly string[];
  },
): DeploymentJsonObject {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('ENVOY_PUBLIC_GATEWAY_CLIENT_IP_DETECTION_INVALID: envoyGateway.publicGateway.clientIpDetection must be an object.');
  }
  const xForwardedFor = raw.xForwardedFor;
  if (!xForwardedFor || typeof xForwardedFor !== 'object' || Array.isArray(xForwardedFor)) {
    throw new Error('ENVOY_PUBLIC_GATEWAY_CLIENT_IP_DETECTION_INVALID: clientIpDetection.xForwardedFor must be an object.');
  }
  if (!Array.isArray(xForwardedFor.trustedCidrs) || xForwardedFor.trustedCidrs.length === 0) {
    throw new Error('ENVOY_PUBLIC_GATEWAY_CLIENT_IP_DETECTION_INVALID: clientIpDetection.xForwardedFor.trustedCidrs must be a non-empty array of CIDR blocks.');
  }
  if (context.proxyProtocolListeners) {
    const passthrough = new Set(context.passthroughListeners);
    for (const listenerName of context.proxyProtocolListeners) {
      if (passthrough.has(listenerName)) {
        throw new Error(`ENVOY_PUBLIC_GATEWAY_CLIENT_IP_DETECTION_INVALID: clientIpDetection cannot target TLSRoute passthrough listener "${listenerName}".`);
      }
    }
  }
  const seen = new Set<string>();
  const trustedCidrs: string[] = [];
  for (const entry of xForwardedFor.trustedCidrs) {
    const validated = validateTrustedClientIpCidr(entry);
    if (seen.has(validated)) {
      throw new Error(`ENVOY_PUBLIC_GATEWAY_CLIENT_IP_DETECTION_INVALID: duplicate trustedCidrs entry "${validated}".`);
    }
    seen.add(validated);
    trustedCidrs.push(validated);
  }
  return {
    xForwardedFor: {
      trustedCidrs,
    },
  };
}

function resolvePublicGatewayExtAuth(
  raw: ApplicationAwsPlatformGatewayExtAuth,
  context: {
    readonly httpListeners: readonly string[];
    readonly passthroughListeners: readonly string[];
    readonly httpRedirectOnly: boolean;
  },
): DeploymentJsonObject {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('ENVOY_PUBLIC_GATEWAY_EXT_AUTH_INVALID: envoyGateway.publicGateway.extAuth must be an object.');
  }
  const labelPattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
  const headerNamePattern = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/u;
  const http = raw.http;
  if (!http || typeof http !== 'object' || Array.isArray(http)) {
    throw new Error('ENVOY_PUBLIC_GATEWAY_EXT_AUTH_INVALID: extAuth.http must be an object.');
  }
  if (typeof http.serviceName !== 'string' || !labelPattern.test(http.serviceName)) {
    throw new Error(`ENVOY_PUBLIC_GATEWAY_EXT_AUTH_INVALID: extAuth.http.serviceName "${String(http.serviceName)}" must be a lowercase DNS label.`);
  }
  if (http.namespace !== undefined && (typeof http.namespace !== 'string' || !labelPattern.test(http.namespace))) {
    throw new Error(`ENVOY_PUBLIC_GATEWAY_EXT_AUTH_INVALID: extAuth.http.namespace "${String(http.namespace)}" must be a lowercase DNS label.`);
  }
  if (!Number.isInteger(http.port) || http.port < 1 || http.port > 65535) {
    throw new Error(`ENVOY_PUBLIC_GATEWAY_EXT_AUTH_INVALID: extAuth.http.port "${String(http.port)}" must be an integer between 1 and 65535.`);
  }
  if (http.path !== undefined && (typeof http.path !== 'string' || !http.path.startsWith('/') || /[\s?#]/u.test(http.path) || http.path.split('/').includes('..'))) {
    throw new Error(`ENVOY_PUBLIC_GATEWAY_EXT_AUTH_INVALID: extAuth.http.path "${String(http.path)}" must be an absolute path starting with "/".`);
  }
  const validateHeaders = (headers: readonly string[] | undefined, field: string): readonly string[] | undefined => {
    if (headers === undefined) return undefined;
    if (!Array.isArray(headers) || headers.length === 0) {
      throw new Error(`ENVOY_PUBLIC_GATEWAY_EXT_AUTH_INVALID: ${field} must be a non-empty array of HTTP header names.`);
    }
    const seen = new Set<string>();
    for (const header of headers) {
      if (typeof header !== 'string' || !headerNamePattern.test(header)) {
        throw new Error(`ENVOY_PUBLIC_GATEWAY_EXT_AUTH_INVALID: ${field} entry "${String(header)}" is not a valid HTTP header name.`);
      }
      const key = header.toLowerCase();
      if (seen.has(key)) {
        throw new Error(`ENVOY_PUBLIC_GATEWAY_EXT_AUTH_INVALID: duplicate header "${header}" in ${field}.`);
      }
      seen.add(key);
    }
    return [...headers];
  };
  const headersToExtAuth = validateHeaders(raw.headersToExtAuth, 'extAuth.headersToExtAuth');
  const headersToBackend = validateHeaders(http.headersToBackend, 'extAuth.http.headersToBackend');
  if (raw.failOpen !== undefined && typeof raw.failOpen !== 'boolean') {
    throw new Error('ENVOY_PUBLIC_GATEWAY_EXT_AUTH_INVALID: extAuth.failOpen must be a boolean.');
  }
  const httpListenerSet = new Set(context.httpListeners);
  const passthroughListenerSet = new Set(context.passthroughListeners);
  let listeners: readonly string[] | undefined;
  if (raw.listeners !== undefined) {
    if (!Array.isArray(raw.listeners) || raw.listeners.length === 0) {
      throw new Error('ENVOY_PUBLIC_GATEWAY_EXT_AUTH_INVALID: extAuth.listeners must be a non-empty array of listener names.');
    }
    const seen = new Set<string>();
    for (const listenerName of raw.listeners) {
      if (typeof listenerName !== 'string' || !labelPattern.test(listenerName)) {
        throw new Error(`ENVOY_PUBLIC_GATEWAY_EXT_AUTH_INVALID: extAuth.listeners entry "${String(listenerName)}" must be a lowercase DNS label.`);
      }
      if (seen.has(listenerName)) {
        throw new Error(`ENVOY_PUBLIC_GATEWAY_EXT_AUTH_INVALID: duplicate listener "${listenerName}" in extAuth.listeners.`);
      }
      if (passthroughListenerSet.has(listenerName)) {
        throw new Error(`ENVOY_PUBLIC_GATEWAY_EXT_AUTH_INVALID: extAuth.listeners cannot target TLSRoute passthrough listener "${listenerName}".`);
      }
      if (!httpListenerSet.has(listenerName)) {
        throw new Error(`ENVOY_PUBLIC_GATEWAY_EXT_AUTH_INVALID: extAuth.listeners entry "${listenerName}" does not exist on the public Gateway.`);
      }
      seen.add(listenerName);
    }
    listeners = [...raw.listeners];
  } else if (context.httpRedirectOnly) {
    listeners = ['https'];
  } else if (context.passthroughListeners.length > 0) {
    listeners = [...context.httpListeners];
  }
  return {
    http: {
      serviceName: http.serviceName,
      ...(http.namespace !== undefined ? { namespace: http.namespace } : {}),
      port: http.port,
      ...(http.path !== undefined ? { path: http.path } : {}),
      ...(headersToBackend ? { headersToBackend: [...headersToBackend] } : {}),
    },
    ...(headersToExtAuth ? { headersToExtAuth: [...headersToExtAuth] } : {}),
    ...(raw.failOpen !== undefined ? { failOpen: raw.failOpen } : {}),
    ...(listeners ? { listeners: [...listeners] } : {}),
  };
}

function resolveApplicationAwsPlatformRivet(spec: ApplicationAwsPlatformSpec, rivet: ApplicationAwsPlatformRivet) {
  const image = pinnedImage(rivet.image ?? localRivetEngineImage, 'Rivet engine image');
  const replicas = rivet.replicas ?? 3;
  if (!Number.isInteger(replicas) || replicas < 1) {
    throw new Error(`Rivet replicas ${String(replicas)} must be a positive integer.`);
  }
  if (replicas > 1 && rivet.objectStorage === undefined) {
    throw new Error(`Rivet with ${String(replicas)} replicas needs objectStorage: every instance shares one bucket, and file-system object storage is single-instance only.`);
  }
  const storageSize = rivet.storageSize ?? '50Gi';
  if (!/^\d+Gi$/u.test(storageSize)) {
    throw new Error(`Rivet storageSize ${storageSize} must be in Gi.`);
  }
  const logDirectory = rivet.logDirectory;
  if (
    logDirectory !== undefined
    && (
      (logDirectory !== '/var/lib/rivet' && !logDirectory.startsWith('/var/lib/rivet/'))
      || logDirectory.includes('..')
      || /[\s\0]/u.test(logDirectory)
    )
  ) {
    throw new Error(`Rivet logDirectory ${JSON.stringify(logDirectory)} must be /var/lib/rivet or a subdirectory inside it without traversal.`);
  }
  const autoProvisionPartitions = rivet.autoProvisionPartitions;
  if (
    autoProvisionPartitions !== undefined
    && autoProvisionPartitions !== false
    && (!Number.isInteger(autoProvisionPartitions) || autoProvisionPartitions < 1)
  ) {
    throw new Error(`Rivet autoProvisionPartitions ${String(autoProvisionPartitions)} must be false or a positive integer.`);
  }
  const balancingEnabled = rivet.balancingEnabled;
  if (balancingEnabled !== undefined && typeof balancingEnabled !== 'boolean') {
    throw new Error(`Rivet balancingEnabled ${String(balancingEnabled)} must be a boolean.`);
  }
  const storeMaxFlushStaging = rivet.storeMaxFlushStaging;
  if (storeMaxFlushStaging !== undefined && (!Number.isInteger(storeMaxFlushStaging) || storeMaxFlushStaging < 1)) {
    throw new Error(`Rivet storeMaxFlushStaging ${String(storeMaxFlushStaging)} must be a positive integer.`);
  }
  const storeMaxFlushUploads = rivet.storeMaxFlushUploads;
  if (storeMaxFlushUploads !== undefined && (!Number.isInteger(storeMaxFlushUploads) || storeMaxFlushUploads < 1)) {
    throw new Error(`Rivet storeMaxFlushUploads ${String(storeMaxFlushUploads)} must be a positive integer.`);
  }
  const effectiveStoreMaxFlushStaging = storeMaxFlushStaging ?? 4;
  if (storeMaxFlushUploads !== undefined && storeMaxFlushUploads < effectiveStoreMaxFlushStaging) {
    throw new Error(
      `Rivet storeMaxFlushUploads (${String(storeMaxFlushUploads)}) must be >= storeMaxFlushStaging (${String(effectiveStoreMaxFlushStaging)}).`,
    );
  }
  const diskCacheBytes = rivet.diskCacheBytes;
  if (diskCacheBytes !== undefined && (!Number.isInteger(diskCacheBytes) || diskCacheBytes < 0)) {
    throw new Error(`Rivet diskCacheBytes ${String(diskCacheBytes)} must be a non-negative integer.`);
  }
  const memtableFlushThrottleMs = rivet.memtableFlushThrottleMs;
  if (memtableFlushThrottleMs !== undefined && (!Number.isInteger(memtableFlushThrottleMs) || memtableFlushThrottleMs < 1)) {
    throw new Error(`Rivet memtableFlushThrottleMs ${String(memtableFlushThrottleMs)} must be a positive integer.`);
  }
  const maxBackgroundColdReads = rivet.maxBackgroundColdReads;
  if (maxBackgroundColdReads !== undefined && (!Number.isSafeInteger(maxBackgroundColdReads) || maxBackgroundColdReads < 1)) {
    throw new Error(`Rivet maxBackgroundColdReads ${String(maxBackgroundColdReads)} must be a positive integer.`);
  }
  const maxColdReads = rivet.maxColdReads;
  if (maxColdReads !== undefined && (!Number.isSafeInteger(maxColdReads) || maxColdReads < 1 || maxColdReads > 0xffff_ffff)) {
    throw new Error(`Rivet maxColdReads ${String(maxColdReads)} must be a positive u32 integer (1..4294967295).`);
  }
  const blockCacheBytes = rivet.blockCacheBytes;
  if (blockCacheBytes !== undefined && (!Number.isSafeInteger(blockCacheBytes) || blockCacheBytes < 1)) {
    throw new Error(`Rivet blockCacheBytes ${String(blockCacheBytes)} must be a positive integer.`);
  }
  const metaCacheBytes = rivet.metaCacheBytes;
  if (metaCacheBytes !== undefined && (!Number.isSafeInteger(metaCacheBytes) || metaCacheBytes < 1)) {
    throw new Error(`Rivet metaCacheBytes ${String(metaCacheBytes)} must be a positive integer.`);
  }
  const envVarNamePattern = /^[A-Za-z_][A-Za-z0-9_]*$/u;
  const staticAwsKeyValuePattern = /(?:AKIA|ASIA)[A-Z0-9]{16}/u;
  const reservedRivetEnvNames = new Set([
    'POD_IP',
    'RIVET_TOKEN',
    'RIVET__AUTH__ADMIN_TOKEN',
    'RIVET__STORAGE__ZONE',
    'RIVET__STORAGE__LOG_DIRECTORY',
    'RIVET__API_PEER__ADVERTISE_ADDRESS',
  ]);
  const reservedRivetEnvPrefixes = [
    'AWS_',
    'RIVET__AUTH__',
    'RIVET__OBJECT_STORAGE__',
    'RIVET__DATABASE__',
    'RIVET__POSTGRES__',
    'POSTGRES_',
  ];
  let extraEnv: readonly { readonly name: string; readonly value: string }[] | undefined;
  if (rivet.extraEnv !== undefined) {
    if (!Array.isArray(rivet.extraEnv)) {
      throw new Error('Rivet extraEnv must be an array of { name, value } entries.');
    }
    const seenEnvNames = new Set<string>();
    extraEnv = rivet.extraEnv.map((entry, index) => {
      if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
        throw new Error(`Rivet extraEnv[${index}] must be an object with string name and value.`);
      }
      const envName = entry.name;
      const envValue = entry.value;
      if (typeof envName !== 'string' || !envVarNamePattern.test(envName)) {
        throw new Error(`Rivet extraEnv name ${JSON.stringify(envName)} is not a valid environment variable name.`);
      }
      if (typeof envValue !== 'string') {
        throw new Error(`Rivet extraEnv ${JSON.stringify(envName)} value must be a string.`);
      }
      if (staticAwsKeyValuePattern.test(envValue)) {
        throw new Error(`Rivet extraEnv ${JSON.stringify(envName)} cannot contain static AWS access key material.`);
      }
      if (reservedRivetEnvNames.has(envName) || reservedRivetEnvPrefixes.some((prefix) => envName.startsWith(prefix))) {
        throw new Error(`Rivet extraEnv cannot override reserved or managed environment variable ${JSON.stringify(envName)}.`);
      }
      if (seenEnvNames.has(envName)) {
        throw new Error(`Rivet extraEnv contains duplicate entry ${JSON.stringify(envName)}.`);
      }
      seenEnvNames.add(envName);
      return { name: envName, value: envValue };
    });
  }
  const terminationGracePeriodSeconds = rivet.terminationGracePeriodSeconds ?? 660;
  if (!Number.isInteger(terminationGracePeriodSeconds) || terminationGracePeriodSeconds < 30) {
    throw new Error(`Rivet terminationGracePeriodSeconds ${String(terminationGracePeriodSeconds)} must be an integer >= 30.`);
  }
  const validatePools = (raw: readonly string[], context: string): readonly string[] => {
    if (raw.length === 0) throw new Error(`${context} must declare at least one pool.`);
    const seen = new Set<string>();
    for (const pool of raw) {
      assertLabel(pool, `${context} pool`);
      if (seen.has(pool)) throw new Error(`${context} declares pool ${pool} twice.`);
      seen.add(pool);
    }
    return [...raw];
  };
  const pools = validatePools(rivet.pools ?? ['actors', 'events'], 'Rivet platform');
  const credentialsPath = applicationAwsPlatformSetupSecret(spec.name, 'rivet', 'admin');
  const environments = new Set(spec.environments.map(environment => environment.name));
  const seenTenants = new Set<string>();
  const seenNamespaces = new Set<string>();
  const tenants = (rivet.tenants ?? []).map(({ product, environment, namespace: customNamespace, pools: tenantPools }) => {
    assertLabel(product, 'Rivet tenant product');
    assertLabel(environment, 'Rivet tenant environment');
    if (!environments.has(environment)) {
      throw new Error(`Rivet tenant ${product} names unknown environment ${environment}.`);
    }
    const key = `${product}/${environment}`;
    if (seenTenants.has(key)) throw new Error(`Rivet tenant ${key} is declared twice.`);
    seenTenants.add(key);
    const tenantNamespace = customNamespace ?? `${product}-${environment}`;
    assertLabel(tenantNamespace, 'Rivet tenant namespace');
    if (tenantNamespace === 'default') {
      throw new Error(`Rivet tenant ${key} cannot use reserved namespace default.`);
    }
    if (seenNamespaces.has(tenantNamespace)) {
      throw new Error(`Rivet tenant namespace ${tenantNamespace} is declared twice.`);
    }
    seenNamespaces.add(tenantNamespace);
    return {
      product,
      environment,
      namespace: tenantNamespace,
      pools: validatePools(tenantPools ?? pools, `Rivet tenant ${key}`),
      credentialsPath,
    };
  }).sort((left, right) => `${left.product}/${left.environment}`.localeCompare(`${right.product}/${right.environment}`));
  let objectStorage: { readonly kind: 's3'; readonly bucketId: string; readonly prefix: string } | undefined;
  if (rivet.objectStorage !== undefined) {
    const forbiddenKey = Object.keys(rivet.objectStorage).find((entryKey) =>
      /^(?:accesskeyid|secretaccesskey|sessiontoken|access_key_id|secret_access_key|session_token|aws_access_key_id|aws_secret_access_key|credentials)$/iu.test(entryKey),
    );
    if (forbiddenKey) {
      throw new Error(`Rivet objectStorage forbids static credential field ${JSON.stringify(forbiddenKey)}; EKS Pod Identity is required.`);
    }
    if (rivet.objectStorage.kind !== 's3') {
      throw new Error(`Rivet objectStorage kind ${JSON.stringify(String(rivet.objectStorage.kind))} is not supported; use 's3'.`);
    }
    const bucket = spec.buckets.find(({ id }) => id === rivet.objectStorage?.bucket);
    if (!bucket) {
      throw new Error(`Rivet objectStorage bucket ${JSON.stringify(rivet.objectStorage.bucket)} is not declared in retained buckets.`);
    }
    const prefix = rivet.objectStorage.prefix ?? 'rivet';
    if (!/^[A-Za-z0-9](?:[A-Za-z0-9._/-]*[A-Za-z0-9._-])?$/u.test(prefix) || prefix.includes('..') || prefix.includes('//')) {
      throw new Error(`Rivet objectStorage prefix ${JSON.stringify(prefix)} must be a relative S3 key prefix without leading/trailing slashes or traversal.`);
    }
    objectStorage = { kind: 's3', bucketId: bucket.id, prefix };
  }
  const resources = resolveContainerResources(rivet.resources, defaultRivetEngineResources, 'Rivet');
  let karpenterPool: NonNullable<NonNullable<ApplicationAwsPlatformSpec['inCluster']>['karpenterPools']>[number] | undefined;
  if (typeof rivet.placement === 'object') {
    const poolName = rivet.placement.karpenterPool;
    karpenterPool = spec.inCluster?.karpenterPools?.find(({ name: declared }) => declared === poolName);
    if (!karpenterPool) {
      throw new Error(`Rivet placement names Karpenter pool ${JSON.stringify(poolName)}, which is not declared in inCluster.karpenterPools.`);
    }
    if (!spec.inCluster?.karpenterSpotPool) {
      throw new Error('Rivet placement on a Karpenter pool needs inCluster.karpenterSpotPool (the pools share its node class).');
    }
    // An expiring node is drained past PodDisruptionBudgets unless the pool bounds its drains; the engine's own budget
    // then never holds, and every expiry takes a replica down before its replacement is placed.
    const poolGraceSeconds = karpenterPoolDrainBoundSeconds(karpenterPool);
    if (poolGraceSeconds === undefined || poolGraceSeconds < terminationGracePeriodSeconds) {
      throw new Error(
        `Rivet placement on Karpenter pool ${JSON.stringify(poolName)} needs the pool's terminationGracePeriod of at least the engine's ${terminationGracePeriodSeconds}s termination grace, so node expiry and consolidation drain through the engine's PodDisruptionBudget.`,
      );
    }
  } else if (rivet.placement !== undefined && rivet.placement !== 'stable' && rivet.placement !== 'prefer-stable' && rivet.placement !== 'spot') {
    throw new Error(`Rivet placement ${JSON.stringify(String(rivet.placement))} must be stable, prefer-stable, spot or { karpenterPool }.`);
  }
  return { image, replicas, storageSize, logDirectory, autoProvisionPartitions, balancingEnabled, storeMaxFlushStaging, storeMaxFlushUploads, diskCacheBytes, memtableFlushThrottleMs, maxBackgroundColdReads, maxColdReads, blockCacheBytes, metaCacheBytes, ...(extraEnv !== undefined ? { extraEnv } : {}), terminationGracePeriodSeconds, pools, credentialsPath, tenants, objectStorage, resources, karpenterPool };
}

type AddResource = (
  tier: ApplicationAwsLifecycleTier,
  id: string,
  service: ApplicationAwsService,
  resourceType: string,
  physicalName: string,
  configuration: DeploymentJsonObject,
  outputs: readonly string[],
) => string;

/** An IAM role that EKS Pod Identity may assume for one service account. */
function podIdentityRole(add: AddResource, id: string, roleName: string, policy: { readonly statements?: readonly DeploymentJsonObject[]; readonly managedPolicyArns?: readonly string[] }): string {
  return add('disposable', id, 'iam', 'role', roleName, {
    assumeService: 'pods.eks.amazonaws.com',
    assumeActions: ['sts:AssumeRole', 'sts:TagSession'],
    ...(policy.managedPolicyArns ? { managedPolicyArns: [...policy.managedPolicyArns] } : {}),
    // typecast: IAM statements are JSON objects; widen them to the plan's JSON value type.
    ...(policy.statements ? { statements: [...policy.statements] as DeploymentJsonValue[] } : {}),
  }, ['roleArn', 'roleName']);
}

function nodePolicies(): string[] {
  return ['AmazonEKSWorkerNodePolicy', 'AmazonEKS_CNI_Policy', 'AmazonEC2ContainerRegistryReadOnly', 'AmazonSSMManagedInstanceCore'].map(managedPolicy);
}

/** The n-th /20 inside a /16. */
function subnetCidr(vpcCidr: string, index: number): string {
  const match = /^(\d{1,3})\.(\d{1,3})\.0\.0\/16$/u.exec(vpcCidr);
  if (!match) throw new Error(`AWS platform VPC CIDR ${vpcCidr} must be a /16 ending in .0.0.`);
  if (index < 0 || index > 15) throw new Error(`Subnet index ${index} is outside the /16.`);
  return `${match[1]}.${match[2]}.${index * 16}.0/20`;
}

function pinnedVersion(value: string, chart: string): string {
  if (!/^v?\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/u.test(value)) throw new Error(`The ${chart} chart version ${value} must be an exact version.`);
  return value;
}

function pinnedImage(value: string, field: string): string {
  if (!/^[a-z0-9.-]+(?::\d+)?\/[a-z0-9._/-]+(?::[A-Za-z0-9._-]+)?(?:@sha256:[a-f0-9]{64})?$/u.test(value) || /:latest$/u.test(value) || !/[:@]/u.test(value.split('/').at(-1) ?? '')) {
    throw new Error(`${field} ${value} must be a registry image with a pinned tag or digest.`);
  }
  return value;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value) throw new Error(`AWS platform ${field} is missing a string value.`);
  return value;
}

const iamPolicyArnPattern = /^arn:aws(?:-(?:cn|us-gov))?:iam::(?:aws|\d{12}):policy\/(?:[A-Za-z0-9+=,.@_-]+\/)*[A-Za-z0-9+=,.@_-]+$/u;

export function validateIamPermissionsBoundaryArn(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !iamPolicyArnPattern.test(value)) {
    throw new Error(
      `AWS_IAM_PERMISSIONS_BOUNDARY_INVALID: iamPermissionsBoundaryArn ${JSON.stringify(value)} must be a valid AWS IAM managed policy ARN (arn:aws:iam::<account-id>:policy/<name> or arn:aws:iam::aws:policy/<name>).`,
    );
  }
  return value;
}

function assertLabel(value: string, field: string): void {
  if (!/^[a-z][a-z0-9-]{0,62}$/u.test(value)) throw new Error(`AWS platform ${field} ${value} must be a lowercase DNS label.`);
}

function normalizeDnsName(value: string): string {
  return value.trim().toLowerCase().replace(/\.$/u, '');
}

function boundedName(value: string, limit: number): string {
  const normalized = value.toLowerCase().replace(/[^a-z0-9-]+/gu, '-').replace(/^-+|-+$/gu, '');
  return normalized.length <= limit ? normalized : `${normalized.slice(0, limit - 9).replace(/-+$/gu, '')}-${hash(normalized, 8)}`;
}

function hash(value: string, length: number): string {
  return sha256Hex(value).slice(0, length);
}

function normalizeBucketLifecycleRules(
  bucketId: string,
  rules: readonly ApplicationAwsS3BucketLifecycleRule[] | undefined,
): readonly DeploymentJsonObject[] {
  if (rules === undefined) return [];
  if (!Array.isArray(rules)) {
    throw new Error(`Bucket ${bucketId} lifecycleRules must be an array.`);
  }
  const seenIds = new Set<string>();
  return rules.map((rule) => {
    if (!isApplicationAwsS3BucketLifecycleRule(rule)) {
      throw new Error(
        `Bucket ${bucketId} lifecycle rule ${JSON.stringify(rule)} must specify an id (1-255 chars), positive integer expireAfterDays (1..36500), optional non-leading-slash prefix, and optional positive integer abortIncompleteMultipartUploadDays.`,
      );
    }
    if (rule.id === 'archimancy-expire-noncurrent-versions') {
      throw new Error(`Bucket ${bucketId} lifecycle rule id ${rule.id} is reserved for noncurrent version expiration.`);
    }
    if (seenIds.has(rule.id)) {
      throw new Error(`Bucket ${bucketId} declares lifecycle rule id ${rule.id} twice.`);
    }
    seenIds.add(rule.id);
    return {
      id: rule.id,
      ...(rule.prefix === undefined ? {} : { prefix: rule.prefix }),
      expireAfterDays: rule.expireAfterDays,
      ...(rule.abortIncompleteMultipartUploadDays === undefined
        ? {}
        : { abortIncompleteMultipartUploadDays: rule.abortIncompleteMultipartUploadDays }),
    };
  });
}

function normalizeTableBucketUnreferencedFileRemoval(
  tableBucketId: string,
  policy: ApplicationAwsS3TableBucketUnreferencedFileRemoval | undefined,
): DeploymentJsonObject | undefined {
  if (policy === undefined) return undefined;
  const { unreferencedDays, noncurrentDays } = policy;
  if (!Number.isSafeInteger(unreferencedDays) || unreferencedDays < 1 || unreferencedDays > 36_500) {
    throw new Error(`S3 Tables bucket ${tableBucketId} unreferencedFileRemoval.unreferencedDays must be a positive integer between 1 and 36500.`);
  }
  if (!Number.isSafeInteger(noncurrentDays) || noncurrentDays < 1 || noncurrentDays > 36_500) {
    throw new Error(`S3 Tables bucket ${tableBucketId} unreferencedFileRemoval.noncurrentDays must be a positive integer between 1 and 36500.`);
  }
  return { unreferencedDays, noncurrentDays };
}

function fail(what: string): never {
  throw new Error(`AWS platform is missing a ${what}.`);
}

/** Validates a declared pool's lifetime, budget and drain bound; returns the drain bound in seconds when declared. */
function karpenterPoolDrainBoundSeconds(pool: NonNullable<NonNullable<ApplicationAwsPlatformSpec['inCluster']>['karpenterPools']>[number]): number | undefined {
  if (pool.expireAfter !== undefined && pool.expireAfter !== 'Never' && karpenterDurationSeconds(pool.expireAfter) === undefined) {
    throw new Error(`Karpenter pool ${pool.name} expireAfter must be a duration such as 720h, or Never.`);
  }
  if (pool.disruptionBudgetNodes !== undefined && !/^(?:[1-9][0-9]*|(?:[1-9][0-9]?|100)%)$/u.test(pool.disruptionBudgetNodes)) {
    throw new Error(`Karpenter pool ${pool.name} disruptionBudgetNodes must be a positive count or a percentage up to 100%.`);
  }
  if (pool.terminationGracePeriod === undefined) return undefined;
  const seconds = karpenterDurationSeconds(pool.terminationGracePeriod);
  if (seconds === undefined) throw new Error(`Karpenter pool ${pool.name} terminationGracePeriod must be a duration such as 30m.`);
  return seconds;
}

/** Seconds of a Karpenter duration written in hours, minutes and seconds (`720h`, `30m`, `1h30m`), or undefined. */
function karpenterDurationSeconds(value: string): number | undefined {
  const match = /^(?:([0-9]+)h)?(?:([0-9]+)m)?(?:([0-9]+)s)?$/u.exec(value);
  if (!match || value === '') return undefined;
  const [, hours, minutes, seconds] = match;
  return Number(hours ?? 0) * 3600 + Number(minutes ?? 0) * 60 + Number(seconds ?? 0);
}
