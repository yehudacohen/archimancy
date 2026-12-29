import { type ApplicationDeploymentPosture, isApplicationDeploymentPosture } from './deployment-posture.js';

/**
 * The typed, versioned document a shared AWS platform publishes for the
 * products deployed onto it. A product's EKS profile reads this document; it
 * never imports the platform's source. It holds identities, endpoints and
 * secret references only, never secret values.
 */
export interface ApplicationAwsPlatformOutputs {
  readonly apiVersion: 'archimancy.awsPlatformOutputs/v1alpha1';
  readonly platform: {
    readonly name: string;
    readonly accountId: string;
    readonly region: string;
    readonly parentDomain: string;
    /** Resolved operational posture (`cost` for dev/staging platforms, `availability` for production). */
    readonly posture?: ApplicationDeploymentPosture;
  };
  readonly cluster: {
    readonly name: string;
    readonly arn: string;
    readonly endpoint: string;
    readonly certificateAuthorityData: string;
    readonly version: string;
    /** Products authenticate with an EKS token for an IAM principal holding an access entry. */
    readonly authentication: 'eks-token';
    /** The private EKS subnets where control-plane interfaces can be placed. */
    readonly controlPlaneCidrs?: readonly string[];
    /** The VPC's public subnet IPv4 CIDRs (for internet-facing ALB NetworkPolicy scoping). */
    readonly publicSubnetCidrs?: readonly string[];
    /** The VPC's private subnet IPv4 CIDRs (for internal ALB NetworkPolicy scoping). */
    readonly privateSubnetCidrs?: readonly string[];
    /** True when the platform grants the AWS Load Balancer Controller IAM permissions to reconcile ALB Ingress resources. */
    readonly albIngressEnabled?: boolean;
    /**
     * The cluster's Service IPv4 CIDR (EKS DescribeCluster `kubernetesNetworkConfig.serviceIpv4Cidr`). With the VPC CNI a
     * pod's network policy is evaluated before the Service address is translated, so a pod that dials the `kubernetes`
     * Service needs egress to this range as well as to the control-plane interfaces.
     */
    readonly serviceCidr?: string;
  };
  readonly capacity: {
    readonly stableTaint: { readonly key: string; readonly value: string };
    readonly karpenter: { readonly nodeRoleName: string; readonly interruptionQueueName: string; readonly discoveryTag: string; readonly zones: readonly string[] };
  };
  readonly zones: readonly ApplicationAwsPlatformZoneOutput[];
  readonly gateways: readonly ApplicationAwsPlatformGatewayOutput[];
  readonly services: {
    /**
     * The shared server. The platform creates each product database, its owner and runtime roles and its
     * provisioner role, so products hold no administrator secret. `cluster` names the CloudNativePG cluster the
     * service belongs to; `clientImage` is the pinned PostgreSQL image a product's setup Job runs `psql` from.
     */
    readonly postgres: ApplicationAwsPlatformServiceOutput & {
      readonly cluster?: string;
      /** CNPG's built-in `<cluster>-r` read Service (distributes across primary + standbys and fails over to primary). */
      readonly readService?: string;
      /** CNPG's built-in `<cluster>-ro` standby-only read Service (routes strictly to standby replicas). */
      readonly readOnlyService?: string;
      /** Number of CloudNativePG cluster instances (used by products to guard strict standby-only read endpoints). */
      readonly instances?: number;
      readonly clientImage?: string;
      /** The server's certificate authority (PEM, public certificate only) that clients verify TLS against. */
      readonly caCertificate?: string;
      /** Primary availability zone for single-AZ cost-posture co-location with the database primary. */
      readonly primaryAvailabilityZone?: string;
      /**
       * The pooler (PgBouncer, transaction mode) application traffic connects through, in the same namespace.
       * `connectionsPerDatabase` is the most server connections it holds to one database, so it also bounds every
       * workload role's connection limit. Absent when the platform has no product databases.
       */
      readonly pooler?: {
        readonly service: string;
        readonly port: number;
        readonly connectionsPerDatabase: number;
        /** Optional per-database total connection caps (keyed by canonical PostgreSQL database name). */
        readonly databaseConnectionsPerDatabase?: Readonly<Record<string, number>>;
      };
      /** Optional CNPG `type: 'ro'` (instances >= 3) or `type: 'r'` PgBouncer Pooler. */
      readonly readPooler?: {
        readonly service: string;
        readonly port: number;
        readonly connectionsPerDatabase: number;
        readonly databaseConnectionsPerDatabase?: Readonly<Record<string, number>>;
      };
      /** Secret backend used for platform-managed Postgres role and tenant installation credentials (defaults to `secrets-manager`). */
      readonly secretStore?: 'secrets-manager' | 'ssm-parameter-store';
      /** Dedicated databases for installed tenant services, backed by the platform's setup Jobs. */
      readonly installations?: readonly (ApplicationAwsPlatformTenantCredential & { readonly id: string })[];
      /** Databases recreated by a generation reset: their generation, and the one it replaced when the reset is this apply's. */
      readonly databaseResets?: readonly { readonly product: string; readonly environment: string; readonly id: string; readonly generation: number; readonly resetFromGeneration?: number }[];
    };
    /** The shared event log has one account per project and scoped credentials per environment. */
    readonly eventLog: ApplicationAwsPlatformServiceOutput & {
      readonly accounts?: readonly { readonly project: string; readonly subjectPrefix: string }[];
      readonly tenants?: readonly (ApplicationAwsPlatformTenantCredential & {
        readonly inboxPrefix: string;
        readonly subjectPrefix?: string;
        readonly stream?: string;
      })[];
    };
    readonly workflowEngine: ApplicationAwsPlatformServiceOutput & {
      readonly api: ApplicationAwsPlatformServiceOutput;
      readonly tenants?: readonly ApplicationAwsPlatformTenantCredential[];
    };
    /**
     * Optional shared Rivet engine in the platform Rivet namespace. Strictly
     * additive alongside `eventLog` so platforms and products can adopt Rivet
     * actors and event logs without removing NATS JetStream.
     */
    readonly rivet?: ApplicationAwsPlatformServiceOutput & {
      /** Default worker pools configured on the engine. */
      readonly pools: readonly string[];
      /** Retained Secrets Manager or SSM Parameter Store path holding the engine's `token` field. */
      readonly credentialsPath: string;
      /** Secret backend used for the platform-managed Rivet admin token (defaults to `secrets-manager`). */
      readonly secretStore?: 'secrets-manager' | 'ssm-parameter-store';
      /** Authorized product environments, their Rivet namespaces and configured pools. */
      readonly tenants?: readonly ApplicationAwsPlatformRivetTenant[];
      /** Optional durable S3 primary object storage backend authenticated via EKS Pod Identity. */
      readonly objectStorage?: {
        readonly kind: 's3';
        readonly bucket: string;
        readonly region: string;
        readonly prefix: string;
      };
    };
    readonly identity: {
      readonly mode: 'per-project';
      /** `{project}` and `{environment}` are substituted by the product profile. */
      readonly namespaceTemplate: string;
      readonly kratosAdmin: ApplicationAwsPlatformServiceOutput;
      readonly hydraAdmin: ApplicationAwsPlatformServiceOutput;
      readonly publicHostTemplate: string;
    };
    /** Standard cluster metrics-server component status published by the platform. */
    readonly metricsServer?: { readonly namespace: string; readonly enabled: boolean };
  };
  /**
   * External Secrets: products' SecretStores are read by the platform
   * controller assuming a per-product role named with `tenantRolePrefix`.
   */
  readonly secrets: { readonly store: 'external-secrets'; readonly controllerRoleArn: string; readonly tenantRolePrefix: string };
  readonly certificates: readonly { readonly environment: string; readonly issuer: string; readonly wildcardSecret: string }[];
  readonly retained: {
    readonly encryptionKeyArn: string;
    readonly buckets: readonly { readonly id: string; readonly purpose: string; readonly name: string; readonly arn: string }[];
    readonly tableBuckets?: readonly { readonly id: string; readonly name: string; readonly arn: string }[];
    readonly repositories: readonly { readonly name: string; readonly uri: string }[];
    readonly secrets: readonly { readonly id: string; readonly owner: string; readonly arn: string }[];
  };
  /** The shared inbound mail domain, when the platform declares one. */
  readonly inbox?: ApplicationAwsPlatformInboxOutput;
  /** Stateful platform PersistentVolumeClaims monitored for capacity alarms (default 80% threshold). */
  readonly storage?: {
    readonly volumeUsageAlarmThresholdPercent: number;
    readonly monitoredVolumes: readonly ApplicationAwsPlatformMonitoredVolume[];
  };
  /** Shared versioned, encrypted S3 bucket storing platform and product Alchemy deployment state. */
  readonly alchemyState?: ApplicationAwsPlatformAlchemyStateOutput;
}

/** Shared S3 state store metadata published by an AWS platform for product deployments and `state import`. */
export interface ApplicationAwsPlatformAlchemyStateOutput {
  readonly bucket: string;
  readonly region: string;
  readonly prefix: string;
  /** Prefix template for products deployed onto this platform (for example `products/{product}/{environment}`). */
  readonly productPrefixTemplate: string;
  /** Retained platform KMS key ARN associated with encrypted state storage, when published. */
  readonly kmsKeyArn?: string;
}

/** One stateful platform volume tracked by capacity alarms. */
export interface ApplicationAwsPlatformMonitoredVolume {
  readonly service: 'postgres' | 'rivet' | 'event-log';
  readonly namespace: string;
  readonly workload: string;
  readonly claimPrefix: string;
  readonly alarmThresholdPercent: number;
}

/**
 * A mail subdomain whose MX points at SES receiving: messages to its
 * addresses land in a retained bucket under `prefix`, readable by `readerRoleArn`.
 */
export interface ApplicationAwsPlatformInboxOutput {
  readonly domain: string;
  readonly hostedZoneId: string;
  /** The name servers the parent delegation must list. */
  readonly nameServers: readonly string[];
  readonly bucket: { readonly name: string; readonly arn: string; readonly prefix: string };
  readonly readerRoleArn: string;
  readonly addresses: readonly { readonly address: string; readonly purpose: string }[];
}

export interface ApplicationAwsPlatformZoneOutput {
  readonly environment: string;
  readonly name: string;
  readonly visibility: 'public' | 'private';
  readonly purpose: 'records-and-challenges' | 'challenges-only' | 'records';
  readonly hostedZoneId: string;
  /** Public zones only: the name servers the parent delegation must list. */
  readonly nameServers?: readonly string[];
}

export interface ApplicationAwsPlatformGatewayOutput {
  readonly name: 'internal' | 'public';
  readonly namespace: string;
  /** Environments whose routes this gateway admits. */
  readonly environments: readonly string[];
  /** The internal Envoy ClusterIP Service and its HTTPS pod port. */
  readonly clusterService?: { readonly name: string; readonly targetPort: number };
  /**
   * True when the platform provisions the shared `public` Gateway (for example
   * via opt-in `envoyGateway.publicGateway` on a split-horizon-only platform).
   */
  readonly enabled?: boolean;
  /** True when the `public` Gateway exposes a TLS-terminating HTTPS listener (port 443). */
  readonly tlsEnabled?: boolean;
  /** Public load balancer DNS target and canonical Route 53 hosted zone ID (when provisioned). */
  readonly loadBalancer?: {
    readonly dnsName: string;
    readonly hostedZoneId: string;
  };
  /**
   * Tenant-bound custom hostnames authorized on the `public` Gateway by the
   * platform's `ValidatingAdmissionPolicy` (when configured).
   */
  readonly allowedPublicHostnames?: readonly {
    readonly product: string;
    readonly environment: string;
    readonly hostnames: readonly string[];
  }[];
}

export interface ApplicationAwsPlatformServiceOutput {
  readonly namespace: string;
  readonly service: string;
  readonly port: number;
}

/** A product-scoped Secrets Manager reference, with values projected by External Secrets. */
export interface ApplicationAwsPlatformTenantCredential {
  readonly product: string;
  readonly environment: string;
  readonly credentialsPath: string;
}

/** One product environment's Rivet namespace, configured worker pools and credential reference. */
export interface ApplicationAwsPlatformRivetTenant extends ApplicationAwsPlatformTenantCredential {
  /** Rivet engine namespace for this product environment. */
  readonly namespace: string;
  /** Configured Rivet worker pools in this namespace. */
  readonly pools: readonly string[];
}

const API_VERSION = 'archimancy.awsPlatformOutputs/v1alpha1';
const label = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const namespaceOrTemplate = /^(?:[a-z0-9-]|\{project\}|\{environment\})+$/u;
const dnsName = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u;

/** Structural and safety checks; returns human-readable errors. */
export function validateApplicationAwsPlatformOutputs(value: unknown): readonly string[] {
  const errors: string[] = [];
  if (!record(value)) return ['platform outputs must be an object'];
  if (value.apiVersion !== API_VERSION) return [`platform outputs apiVersion ${String(value.apiVersion)} is unsupported`];
  // typecast: the checks below validate every field before the document is returned.
  const document = value as unknown as ApplicationAwsPlatformOutputs;
  const check = (condition: boolean, message: string) => { if (!condition) errors.push(message); };
  check(record(document.platform) && label.test(String(document.platform.name)), 'platform.name must be a DNS label');
  check(record(document.platform) && /^\d{12}$/u.test(String(document.platform.accountId)), 'platform.accountId must be 12 digits');
  check(record(document.platform) && dnsName.test(String(document.platform.parentDomain)), 'platform.parentDomain must be a DNS name');
  if (record(document.platform) && document.platform.posture !== undefined) {
    check(isApplicationDeploymentPosture(document.platform.posture), 'platform.posture must be cost or availability');
  }
  check(record(document.cluster) && /^arn:aws:eks:/u.test(String(document.cluster.arn)), 'cluster.arn must be an EKS ARN');
  check(record(document.cluster) && /^https:\/\//u.test(String(document.cluster.endpoint)), 'cluster.endpoint must be an https URL');
  check(record(document.cluster) && document.cluster.authentication === 'eks-token', 'cluster.authentication must be eks-token');
  if (document.cluster?.controlPlaneCidrs !== undefined) {
    const cidrs = document.cluster.controlPlaneCidrs;
    check(Array.isArray(cidrs) && cidrs.length > 0 && cidrs.every(privateIpv4Cidr), 'cluster.controlPlaneCidrs must contain private IPv4 subnets');
  }
  if (document.cluster?.publicSubnetCidrs !== undefined) {
    const cidrs = document.cluster.publicSubnetCidrs;
    check(Array.isArray(cidrs) && cidrs.length > 0 && cidrs.every(privateIpv4Cidr), 'cluster.publicSubnetCidrs must contain VPC IPv4 subnets');
  }
  if (document.cluster?.privateSubnetCidrs !== undefined) {
    const cidrs = document.cluster.privateSubnetCidrs;
    check(Array.isArray(cidrs) && cidrs.length > 0 && cidrs.every(privateIpv4Cidr), 'cluster.privateSubnetCidrs must contain private IPv4 subnets');
  }
  if (document.cluster?.albIngressEnabled !== undefined) {
    check(typeof document.cluster.albIngressEnabled === 'boolean', 'cluster.albIngressEnabled must be a boolean');
  }
  if (document.cluster?.serviceCidr !== undefined) {
    check(privateIpv4Cidr(document.cluster.serviceCidr), 'cluster.serviceCidr must be a private IPv4 CIDR');
  }
  const parent = record(document.platform) ? String(document.platform.parentDomain) : '';
  const environments = new Set<string>();
  for (const zone of Array.isArray(document.zones) ? document.zones : []) {
    environments.add(zone.environment);
    check(zone.name === `${zone.environment}.${parent}`, `zone ${zone.name} must be ${zone.environment}.${parent}`);
    check(zone.name !== parent, `zone ${zone.name} must not be the parent domain`);
    check(typeof zone.hostedZoneId === 'string' && zone.hostedZoneId.length > 0, `zone ${zone.name} needs a hosted zone ID`);
    check(zone.visibility === 'public' || zone.nameServers === undefined, `private zone ${zone.name} has no name servers to publish`);
  }
  check(environments.size > 0, 'zones must list at least one environment');
  const publicDnsHostnamePattern = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/u;
  for (const gateway of Array.isArray(document.gateways) ? document.gateways : []) {
    for (const environment of gateway.environments) check(environments.has(environment), `gateway ${gateway.name} admits unknown environment ${environment}`);
    if (gateway.clusterService !== undefined) {
      const service = gateway.clusterService;
      check(gateway.name === 'internal' && record(service) && label.test(String(service.name))
        && typeof service.targetPort === 'number' && Number.isInteger(service.targetPort) && service.targetPort > 1023 && service.targetPort < 65536,
      'only the internal gateway may publish its ClusterIP Service name and unprivileged TLS pod port');
    }
    if (gateway.enabled !== undefined) {
      check(gateway.name === 'public' && typeof gateway.enabled === 'boolean',
        'only the public gateway may publish enabled');
    }
    if (gateway.tlsEnabled !== undefined) {
      check(gateway.name === 'public' && typeof gateway.tlsEnabled === 'boolean',
        'only the public gateway may publish tlsEnabled');
    }
    if (gateway.loadBalancer !== undefined) {
      const lb = gateway.loadBalancer;
      check(
        gateway.name === 'public'
          && record(lb)
          && typeof lb.dnsName === 'string' && lb.dnsName.length > 0 && !/\s/u.test(lb.dnsName)
          && typeof lb.hostedZoneId === 'string' && /^Z[A-Z0-9]+$/u.test(lb.hostedZoneId),
        'only the public gateway may publish loadBalancer with dnsName and hostedZoneId',
      );
    }
    if (gateway.allowedPublicHostnames !== undefined) {
      check(
        gateway.name === 'public'
          && Array.isArray(gateway.allowedPublicHostnames)
          && gateway.allowedPublicHostnames.every((rule: unknown) =>
            record(rule)
            && typeof rule.product === 'string' && label.test(rule.product)
            && typeof rule.environment === 'string' && environments.has(rule.environment)
            && Array.isArray(rule.hostnames) && rule.hostnames.length > 0
            && rule.hostnames.every((host: unknown) => typeof host === 'string' && publicDnsHostnamePattern.test(host))),
        'only the public gateway may publish allowedPublicHostnames with valid product, environment and non-wildcard hostnames',
      );
    }
  }
  const publicEnvironments = new Set((document.gateways ?? []).filter(({ name }) => name === 'public').flatMap(({ environments: admitted }) => admitted));
  for (const environment of (document.gateways ?? []).filter(({ name }) => name === 'internal').flatMap(({ environments: admitted }) => admitted)) {
    check(!publicEnvironments.has(environment), `environment ${environment} cannot be admitted by both gateways`);
  }
  if (record(document.services)) {
    for (const [name, service] of Object.entries({
      postgres: document.services.postgres,
      eventLog: document.services.eventLog,
      workflowEngine: document.services.workflowEngine,
      workflowEngineApi: document.services.workflowEngine?.api,
      kratosAdmin: document.services.identity?.kratosAdmin,
      hydraAdmin: document.services.identity?.hydraAdmin,
    })) {
      check(record(service) && namespaceOrTemplate.test(String(service.namespace)) && label.test(String(service.service)) && Number.isInteger(service.port) && service.port > 0 && service.port < 65536, `services.${name} must name a namespace, service and port`);
    }
    const postgresCluster = record(document.services.postgres) ? document.services.postgres.cluster : undefined;
    check(postgresCluster === undefined || (typeof postgresCluster === 'string' && label.test(postgresCluster)), 'services.postgres.cluster must be a DNS label');
    const postgresReadService = record(document.services.postgres) ? document.services.postgres.readService : undefined;
    check(postgresReadService === undefined || (typeof postgresReadService === 'string' && label.test(postgresReadService)), 'services.postgres.readService must be a DNS label');
    const postgresReadOnlyService = record(document.services.postgres) ? document.services.postgres.readOnlyService : undefined;
    check(postgresReadOnlyService === undefined || (typeof postgresReadOnlyService === 'string' && label.test(postgresReadOnlyService)), 'services.postgres.readOnlyService must be a DNS label');
    const postgresInstances = record(document.services.postgres) ? document.services.postgres.instances : undefined;
    check(postgresInstances === undefined || (typeof postgresInstances === 'number' && Number.isSafeInteger(postgresInstances) && postgresInstances >= 1), 'services.postgres.instances must be a positive integer');
    const caCertificate = record(document.services.postgres) ? document.services.postgres.caCertificate : undefined;
    check(caCertificate === undefined || (typeof caCertificate === 'string' && isApplicationPemCertificateBundle(caCertificate)),
      'services.postgres.caCertificate must be PEM certificates only');
    const primaryAz = record(document.services.postgres) ? document.services.postgres.primaryAvailabilityZone : undefined;
    check(primaryAz === undefined || (typeof primaryAz === 'string' && /^[a-z]{2}(?:-[a-z]+)+-\d[a-z]$/u.test(primaryAz)),
      'services.postgres.primaryAvailabilityZone must be an AWS availability zone');
    const checkPoolerOutput = (candidate: unknown, fieldPath: string) => {
      if (candidate === undefined) return;
      check(record(candidate) && label.test(String(candidate.service)) && Number.isInteger(candidate.port) && Number(candidate.port) > 0 && Number(candidate.port) < 65536
        && Number.isInteger(candidate.connectionsPerDatabase) && Number(candidate.connectionsPerDatabase) > 0,
      `${fieldPath} must name a service, port and connectionsPerDatabase`);
      if (record(candidate) && candidate.databaseConnectionsPerDatabase !== undefined) {
        const overrides = candidate.databaseConnectionsPerDatabase;
        check(
          record(overrides) && Object.entries(overrides).every(([dbName, cap]) =>
            /^[a-z_][a-z0-9_]{0,62}$/u.test(dbName) && Number.isInteger(cap) && Number(cap) > 0),
          `${fieldPath}.databaseConnectionsPerDatabase must map database names to positive integers`,
        );
      }
    };
    const pooler = record(document.services.postgres) ? document.services.postgres.pooler : undefined;
    checkPoolerOutput(pooler, 'services.postgres.pooler');
    const readPooler = record(document.services.postgres) ? document.services.postgres.readPooler : undefined;
    checkPoolerOutput(readPooler, 'services.postgres.readPooler');
    const metricsServer = document.services.metricsServer;
    if (metricsServer !== undefined) {
      check(record(metricsServer) && label.test(String(metricsServer.namespace)) && typeof metricsServer.enabled === 'boolean',
        'services.metricsServer must specify a namespace label and boolean enabled flag');
    }
    const clientImage = record(document.services.postgres) ? document.services.postgres.clientImage : undefined;
    check(clientImage === undefined || (typeof clientImage === 'string' && /^[a-z0-9.-]+(?::\d+)?\/[^\s:@]+(?::[A-Za-z0-9._-]+)?(?:@sha256:[a-f0-9]{64})?$/u.test(clientImage)
      && /[:@]/u.test(clientImage.split('/').at(-1) ?? '') && !clientImage.endsWith(':latest')), 'services.postgres.clientImage must be an image with a pinned tag or digest');
    const postgresSecretStore = record(document.services.postgres) ? document.services.postgres.secretStore : undefined;
    check(postgresSecretStore === undefined || postgresSecretStore === 'secrets-manager' || postgresSecretStore === 'ssm-parameter-store',
      "services.postgres.secretStore must be 'secrets-manager' or 'ssm-parameter-store'");
    const installations = document.services.postgres?.installations;
    if (installations !== undefined) {
      const admitted = new Set<string>();
      check(Array.isArray(installations) && installations.every(entry => {
        if (!record(entry) || typeof entry.product !== 'string' || !label.test(entry.product)
          || typeof entry.environment !== 'string' || !environments.has(entry.environment)
          || typeof entry.id !== 'string' || !label.test(entry.id)
          || entry.credentialsPath !== `/${entry.product}/${entry.environment}/postgres/installations/${entry.id}`) return false;
        const key = `${entry.product}/${entry.environment}/${entry.id}`;
        if (admitted.has(key)) return false;
        admitted.add(key);
        return true;
      }), 'services.postgres.installations must name distinct tenant databases and their scoped credentials');
    }
    const resets = document.services.postgres?.databaseResets;
    if (resets !== undefined) {
      check(Array.isArray(resets) && resets.every(entry => record(entry) && typeof entry.product === 'string' && label.test(entry.product)
        && typeof entry.environment === 'string' && environments.has(entry.environment) && typeof entry.id === 'string' && label.test(entry.id)
        && typeof entry.generation === 'number' && Number.isSafeInteger(entry.generation) && entry.generation > 0
        && (entry.resetFromGeneration === undefined || (typeof entry.resetFromGeneration === 'number' && Number.isSafeInteger(entry.resetFromGeneration)
          && entry.resetFromGeneration >= 0 && entry.resetFromGeneration < entry.generation))),
      'services.postgres.databaseResets must name tenant databases with positive generations');
    }
    for (const [service, entries] of Object.entries({
      'event-log': document.services.eventLog?.tenants,
      'workflow-engine': document.services.workflowEngine?.tenants,
    })) {
      if (entries === undefined) continue;
      const admitted = new Set<string>();
      check(Array.isArray(entries) && entries.every(entry => {
        if (!record(entry) || typeof entry.product !== 'string' || !label.test(entry.product)
          || typeof entry.environment !== 'string' || !environments.has(entry.environment)
          || entry.credentialsPath !== `/${entry.product}/${entry.environment}/${service}`) return false;
        const key = `${entry.product}/${entry.environment}`;
        if (admitted.has(key)) return false;
        admitted.add(key);
        return service !== 'event-log' || (typeof entry.inboxPrefix === 'string' && /^_INBOX\.[A-Za-z0-9_.-]+$/u.test(entry.inboxPrefix)
          && (entry.subjectPrefix === undefined || (typeof entry.subjectPrefix === 'string' && /^[a-zA-Z0-9_-]+(?:\.[a-zA-Z0-9_-]+)*$/u.test(entry.subjectPrefix)))
          && (entry.stream === undefined || (typeof entry.stream === 'string' && /^[a-zA-Z0-9_-]+$/u.test(entry.stream))));
      }), `services.${service}.tenants must publish unique product credential references in their own environment's path`);
    }
    const rivet = document.services.rivet;
    if (rivet !== undefined) {
      const secretPath = /^\/[a-z0-9][a-z0-9/_-]*$/u;
      const validPools = (pools: unknown) => Array.isArray(pools) && pools.length > 0 && new Set(pools).size === pools.length
        && pools.every(pool => typeof pool === 'string' && label.test(pool));
      check(record(rivet) && namespaceOrTemplate.test(String(rivet.namespace)) && label.test(String(rivet.service))
        && Number.isInteger(rivet.port) && rivet.port > 0 && rivet.port < 65536,
      'services.rivet must name a namespace, service and port');
      check(record(rivet) && validPools(rivet.pools), 'services.rivet.pools must list distinct DNS-label pool names');
      check(record(rivet) && typeof rivet.credentialsPath === 'string' && secretPath.test(rivet.credentialsPath),
        'services.rivet.credentialsPath must be a Secrets Manager path');
      if (record(rivet) && rivet.secretStore !== undefined) {
        check(rivet.secretStore === 'secrets-manager' || rivet.secretStore === 'ssm-parameter-store',
          'services.rivet.secretStore must be secrets-manager or ssm-parameter-store');
      }
      if (record(rivet) && rivet.tenants !== undefined) {
        const admitted = new Set<string>();
        const namespaces = new Set<string>();
        check(Array.isArray(rivet.tenants) && rivet.tenants.every(entry => {
          if (!record(entry) || typeof entry.product !== 'string' || !label.test(entry.product)
            || typeof entry.environment !== 'string' || !environments.has(entry.environment)
            || typeof entry.namespace !== 'string' || !label.test(entry.namespace)
            || !validPools(entry.pools)
            || typeof entry.credentialsPath !== 'string' || !secretPath.test(entry.credentialsPath)) return false;
          const key = `${entry.product}/${entry.environment}`;
          if (admitted.has(key) || namespaces.has(entry.namespace)) return false;
          admitted.add(key);
          namespaces.add(entry.namespace);
          return true;
        }), 'services.rivet.tenants must publish unique product environments, distinct Rivet namespaces, valid pools and credential references');
      }
      if (record(rivet) && rivet.objectStorage !== undefined) {
        const storage = rivet.objectStorage;
        const s3Bucket = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/u;
        const s3Prefix = /^[A-Za-z0-9](?:[A-Za-z0-9._/-]*[A-Za-z0-9._-])?$/u;
        check(
          record(storage)
            && storage.kind === 's3'
            && typeof storage.bucket === 'string' && s3Bucket.test(storage.bucket) && !storage.bucket.includes('..')
            && typeof storage.region === 'string' && /^[a-z0-9][a-z0-9-]{0,62}$/u.test(storage.region)
            && typeof storage.prefix === 'string' && s3Prefix.test(storage.prefix) && !storage.prefix.includes('..') && !storage.prefix.includes('//'),
          'services.rivet.objectStorage must specify kind s3 with valid bucket, region and relative prefix',
        );
      }
    }
  } else {
    errors.push('services must be an object');
  }
  check(record(document.secrets) && /^arn:aws:iam::\d{12}:role\//u.test(String(document.secrets.controllerRoleArn)), 'secrets.controllerRoleArn must be an IAM role ARN');
  check(record(document.secrets) && /^[a-z0-9-]+-$/u.test(String(document.secrets.tenantRolePrefix)), 'secrets.tenantRolePrefix must be a role-name prefix ending in -');
  if (document.retained?.tableBuckets !== undefined) {
    const seen = new Set<string>();
    check(Array.isArray(document.retained.tableBuckets) && document.retained.tableBuckets.every((entry) => {
      if (!record(entry) || typeof entry.id !== 'string' || !label.test(entry.id)
        || typeof entry.name !== 'string' || !label.test(entry.name)
        || typeof entry.arn !== 'string' || !/^arn:aws(?:-[a-z]+)?:s3tables:[a-z0-9-]+:\d{12}:bucket\/[a-z0-9-]+$/u.test(entry.arn)) {
        return false;
      }
      if (seen.has(entry.id)) return false;
      seen.add(entry.id);
      return true;
    }), 'retained.tableBuckets must list distinct S3 Tables buckets with valid ARNs');
  }
  if (document.inbox !== undefined) {
    const inbox = document.inbox;
    check(record(inbox) && dnsName.test(String(inbox.domain)) && String(inbox.domain).endsWith(`.${parent}`), `inbox.domain must be a subdomain of ${parent}`);
    check(record(inbox) && String(inbox.domain) !== parent, 'inbox.domain must not be the parent domain');
    check(record(inbox) && record(inbox.bucket) && /^[a-z0-9][a-z0-9/_-]*\/$/u.test(String(inbox.bucket.prefix)), 'inbox.bucket.prefix must end in /');
    for (const { address } of record(inbox) && Array.isArray(inbox.addresses) ? inbox.addresses : []) {
      check(String(address).endsWith(`@${String(inbox.domain)}`), `inbox address ${String(address)} must be at ${String(inbox.domain)}`);
    }
  }
  if (document.storage !== undefined) {
    const storage = document.storage;
    const validThreshold = (percent: unknown) => typeof percent === 'number' && Number.isInteger(percent) && percent >= 50 && percent <= 95;
    const validServices = new Set(['postgres', 'rivet', 'event-log']);
    check(
      record(storage)
        && validThreshold(storage.volumeUsageAlarmThresholdPercent)
        && Array.isArray(storage.monitoredVolumes)
        && storage.monitoredVolumes.every((entry) => record(entry)
          && typeof entry.service === 'string' && validServices.has(entry.service)
          && typeof entry.namespace === 'string' && label.test(entry.namespace)
          && typeof entry.workload === 'string' && label.test(entry.workload)
          && typeof entry.claimPrefix === 'string' && label.test(entry.claimPrefix)
          && validThreshold(entry.alarmThresholdPercent)),
      'storage must specify a valid volumeUsageAlarmThresholdPercent (50..95) and monitoredVolumes entries',
    );
  }
  if (document.alchemyState !== undefined) {
    const state = document.alchemyState;
    const validBucket = (name: unknown) => typeof name === 'string' && /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/u.test(name);
    const validRegion = (value: unknown) => typeof value === 'string' && /^[a-z]{2}(?:-[a-z]+)+-\d+$/u.test(value);
    const validPrefix = (value: unknown) => typeof value === 'string' && /^[a-z0-9][a-z0-9/_-]*$/u.test(value);
    const validTemplate = (value: unknown) => typeof value === 'string'
      && /^[a-z0-9/_{}-]+$/u.test(value)
      && value.includes('{product}')
      && value.includes('{environment}');
    const validKmsKeyArn = (value: unknown) => value === undefined
      || (typeof value === 'string' && value.trim().length > 0 && !/[\s\0]/u.test(value));
    check(
      record(state)
        && validBucket(state.bucket)
        && validRegion(state.region)
        && validPrefix(state.prefix)
        && validTemplate(state.productPrefixTemplate)
        && validKmsKeyArn(state.kmsKeyArn),
      'alchemyState must specify a valid bucket, region, prefix, productPrefixTemplate (containing {product} and {environment}), and optional kmsKeyArn',
    );
  }
  if (containsCredentialShape(value)) errors.push('platform outputs must hold secret references, never secret values');
  return errors;
}

function privateIpv4Cidr(value: unknown): boolean {
  if (typeof value !== 'string') return false;
  const [address, size, extra] = value.split('/');
  const octets = address?.split('.') ?? [];
  if (extra !== undefined || octets.length !== 4 || !octets.every(octet => /^\d{1,3}$/u.test(octet) && Number(octet) < 256)
    || !size || !/^(?:1[6-9]|2[0-9]|3[0-2])$/u.test(size)) return false;
  const [first, second] = octets.map(Number);
  return first === 10 || (first === 172 && second !== undefined && second >= 16 && second <= 31) || (first === 192 && second === 168);
}

export function serializeApplicationAwsPlatformOutputs(document: ApplicationAwsPlatformOutputs): string {
  const errors = validateApplicationAwsPlatformOutputs(document);
  if (errors.length > 0) throw new Error(`Invalid platform outputs: ${errors.join('; ')}`);
  return JSON.stringify(document);
}

/** Reads a published document, for example the platform's SSM parameter value. */
export function readApplicationAwsPlatformOutputs(serialized: string): ApplicationAwsPlatformOutputs {
  const value: unknown = JSON.parse(serialized);
  const errors = validateApplicationAwsPlatformOutputs(value);
  if (errors.length > 0) throw new Error(`Invalid platform outputs: ${errors.join('; ')}`);
  // typecast: validated above; a document with any error was refused.
  return value as ApplicationAwsPlatformOutputs;
}

function containsCredentialShape(value: unknown, key = ''): boolean {
  if (/(?:password|passphrase|bearer|private[-_]?key|secretValue|secretString|accessToken|apiKey|seed|token)$/iu.test(key)) return true;
  if (typeof value === 'string') return /^(?:Bearer\s+|(?:sk|rk|pk)_[A-Za-z0-9_-]{12,}|AKIA[A-Z0-9]{16}|S[OAU][A-Z2-7]{50,})/u.test(value) || /-----BEGIN [A-Z ]*PRIVATE KEY-----/u.test(value);
  if (Array.isArray(value)) return value.some((entry) => containsCredentialShape(entry));
  if (record(value)) return Object.entries(value).some(([entryKey, entry]) => containsCredentialShape(entry, entryKey));
  return false;
}

function record(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

/** One or more PEM certificates and nothing else: never key material. */
export function isApplicationPemCertificateBundle(value: string): boolean {
  const blocks = value.trim().split(/(?<=-----END CERTIFICATE-----)\s*/u).filter(Boolean);
  return blocks.length > 0 && blocks.every(block =>
    /^-----BEGIN CERTIFICATE-----\r?\n[A-Za-z0-9+/=\r\n]+-----END CERTIFICATE-----$/u.test(block));
}
