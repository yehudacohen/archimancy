import {
  ActorRuntime,
  type ApplicationAssemblyProfileBuilder,
  ApplicationHost,
  type ApplicationProfileFragment,
  Database,
  EventLog,
  ObjectStorage,
  profileFragment,
  TransactionalDatabase,
  WorkflowEngine,
} from '@archimancy/archimancy';
import {
  type ApplicationAwsPlatformBucket,
  type ApplicationAwsPlatformCluster,
  type ApplicationAwsPlatformEnvironment,
  type ApplicationAwsPlatformInbox,
  type ApplicationAwsPlatformInCluster,
  type ApplicationAwsPlatformRetainedSecret,
  type ApplicationAwsPlatformRivetResources,
  type ApplicationAwsPlatformRivetTenant,
  type ApplicationAwsPlatformSpec,
  type ApplicationAwsPlatformTenantDatabase,
  type ApplicationEksProductPlatformServices,
  type ApplicationEksProductSpec,
  compileApplicationAwsPlatformPlan,
} from '@archimancy/deployment-compiler';
import {
  type ApplicationAwsDeploymentPlan,
  type ApplicationEksProductBindings,
  localHatchetChartVersion,
  localHatchetServerVersion,
  localRivetEngineImage,
  readApplicationEksProductBindings,
} from '@archimancy/deployment-contract';
import {
  assertBranchName,
  type DatabaseBranchOptions,
  type DatabaseBranchPlan,
  normalizeSqlIdentifier,
  type RuntimeDatabaseBranchingController,
} from './branching.js';
import {
  combineProfileFragments,
  formatRuntimeEnvironmentExplanation,
  type ResolvedRuntimeEnvironmentBinding,
  type RuntimeEnvironmentExplanation,
  type RuntimeEnvironmentRecipe,
  type RuntimeProviderExplanationEntry,
} from './environments.js';
import { assertDnsLabel, assertPinnedVersion, shallowMergeSection } from './overrides.js';

export interface AwsEksReleaseTrainVersions {
  readonly eksVersion: string;
  readonly stableNodeAmiType: string;
  readonly karpenterAmiAlias: string;
  readonly natInstanceType: string;
  readonly fluxVersion: string;
  readonly certManagerChartVersion: string;
  readonly externalDnsChartVersion: string;
  readonly karpenterChartVersion: string;
  readonly externalSecretsChartVersion: string;
  readonly envoyGatewayVersion: string;
  readonly loadBalancerControllerChartVersion: string;
  readonly cnpgChartVersion: string;
  readonly cnpgPostgresImage: string;
  readonly awsCliImage: string;
  readonly rivetImage: string;
  readonly hatchetChartVersion: string;
  readonly hatchetServerVersion: string;
  readonly hatchetKeysetImage: string;
  readonly natsChartVersion: string;
  readonly natsControllerChartVersion: string;
}

/**
 * Immutable named Release Trains for AWS EKS platforms. Every train pins a single
 * tested cohort of EKS, AL2023 AMI, Flux, Cert-Manager, ExternalDNS, Karpenter,
 * ESO, Envoy Gateway, ALB Controller, CNPG, Rivet, Hatchet, and NATS versions.
 */
export const AWS_EKS_RELEASE_TRAINS = Object.freeze({
  '2026.12': Object.freeze<AwsEksReleaseTrainVersions>({
    eksVersion: '1.37',
    stableNodeAmiType: 'AL2023_ARM_64_STANDARD',
    karpenterAmiAlias: 'al2023@v20261112',
    natInstanceType: 't4g.nano',
    fluxVersion: 'v2.10.0',
    certManagerChartVersion: 'v1.21.3',
    externalDnsChartVersion: '1.23.0',
    karpenterChartVersion: '1.4.0',
    externalSecretsChartVersion: '2.15.0',
    envoyGatewayVersion: 'v1.10.0',
    loadBalancerControllerChartVersion: '3.7.0',
    cnpgChartVersion: '0.29.2',
    cnpgPostgresImage: 'ghcr.io/cloudnative-pg/postgresql:18.7-system-trixie',
    awsCliImage: 'public.ecr.aws/aws-cli/aws-cli:2.41.1',
    rivetImage: localRivetEngineImage,
    hatchetChartVersion: localHatchetChartVersion,
    hatchetServerVersion: localHatchetServerVersion,
    hatchetKeysetImage: `ghcr.io/hatchet-dev/hatchet/hatchet-lite:${localHatchetServerVersion}`,
    natsChartVersion: '2.14.0',
    natsControllerChartVersion: '0.34.0',
  }),
});

export type AwsEksReleaseTrainId = keyof typeof AWS_EKS_RELEASE_TRAINS;

export type AwsEksEventLogAccount = NonNullable<ApplicationAwsPlatformInCluster['eventLog']>['accounts'][number];
export type AwsEksEventLogLimits = AwsEksEventLogAccount['limits'];

export const AWS_EKS_DEFAULT_EVENT_LOG_LIMITS: AwsEksEventLogLimits = Object.freeze({
  fileStorage: '2Gi',
  memoryStorage: '256Mi',
  streams: 32,
  consumers: 256,
  connections: 128,
});

export interface AwsEksPlatformTenantSpec {
  readonly product: string;
  /** Defaults to `product`. */
  readonly application?: string;
  readonly environments: readonly string[];
  /** Logical CNPG databases provisioned for each environment (defaults to `['main']`). */
  readonly databases?: readonly string[];
  /** Provision per-environment Ory Kratos + Hydra installation databases on CNPG. */
  readonly identity?: boolean;
  /** Provision Rivet tenant namespaces and worker pools (defaults to `['actors', 'events', 'workflows']`). */
  readonly rivet?: boolean | { readonly pools?: readonly string[]; readonly namespace?: string };
  /** Provision per-environment Hatchet workflow tenant credentials. */
  readonly hatchet?: boolean;
  /** Provision NATS JetStream operator account + per-environment users. */
  readonly nats?: boolean | { readonly subjectPrefix?: string; readonly limits?: Partial<AwsEksEventLogLimits> };
  /** Provision retained S3 object bucket `objects-<product>` (or custom `bucketId`). */
  readonly objects?: boolean | { readonly bucketId?: string };
  /** Retained ECR repositories; defaults to `[`${product}/web`]`. */
  readonly repositories?: readonly string[];
}

export interface AwsEksClusterOverride {
  readonly version?: string;
  readonly stableNodeGroup?: Partial<ApplicationAwsPlatformCluster['stableNodeGroup']>;
  readonly addonVersions?: ApplicationAwsPlatformCluster['addonVersions'];
  readonly administratorPrincipalArns?: ApplicationAwsPlatformCluster['administratorPrincipalArns'];
  readonly accessEntries?: ApplicationAwsPlatformCluster['accessEntries'];
}

export interface AwsEksPostgresOverride {
  readonly instances?: number;
  readonly storageSize?: string;
  readonly storageClass?: string;
  readonly maxConnections?: number;
  readonly backup?: NonNullable<ApplicationAwsPlatformInCluster['postgres']>['backup'];
}

export interface DefineAwsEksPlatformConfig {
  /** Named immutable Release Train (for example `'2026.12'`). */
  readonly release: AwsEksReleaseTrainId;
  /** Platform application name (lowercase DNS label). */
  readonly name: string;
  /** Explicit 12-digit AWS account ID (never guessed from ambient credentials). */
  readonly accountId: string;
  /** Explicit AWS region (for example `'us-east-1'`). */
  readonly region: string;
  /** Explicit parent DNS domain delegated to environment hosted zones. */
  readonly parentDomain: string;
  /** Explicit AWS CLI profile name for plan/apply/status operations. */
  readonly awsProfile: string;
  /** Explicit human gate for first apply (must be stated explicitly, never defaulted to true). */
  readonly approvedFirstApply: boolean;
  /** Pinned AMI ID for the NAT instance (for example `'ami-0123456789abcdef0'`). */
  readonly natImageId: string;
  /** ACME email contact for cert-manager DNS-01 issuers. */
  readonly acmeEmail: string;
  /** Optional custom ACME server URL. */
  readonly acmeServer?: string;
  /** Single tenant declaration auto-fanning out CNPG, Ory, Rivet, Hatchet, NATS, S3, and ECR. */
  readonly tenants: readonly AwsEksPlatformTenantSpec[];
  readonly environments?: readonly ApplicationAwsPlatformEnvironment[];
  readonly availabilityZones?: readonly string[];
  readonly network?: {
    readonly cidrBlock?: string;
    readonly anchorCidrBlock?: string;
    readonly natInstanceType?: string;
  };
  readonly cluster?: AwsEksClusterOverride;
  readonly postgres?: AwsEksPostgresOverride;
  readonly karpenterSpotPool?: Partial<NonNullable<ApplicationAwsPlatformInCluster['karpenterSpotPool']>>;
  readonly karpenterPools?: ApplicationAwsPlatformInCluster['karpenterPools'];
  readonly versions?: Partial<AwsEksReleaseTrainVersions>;
  readonly envoyGateway?: {
    readonly internalClusterService?: NonNullable<ApplicationAwsPlatformInCluster['envoyGateway']>['internalClusterService'];
    readonly loadBalancers?: NonNullable<ApplicationAwsPlatformInCluster['envoyGateway']>['loadBalancers'];
  };
  readonly workflowAdminEmail?: string;
  readonly rivetReplicas?: number;
  readonly rivetStorageSize?: string;
  readonly rivetResources?: ApplicationAwsPlatformRivetResources;
  readonly rivetObjectStorageBucket?: string;
  readonly retainedSecrets?: readonly ApplicationAwsPlatformRetainedSecret[];
  readonly extraBuckets?: readonly ApplicationAwsPlatformBucket[];
  readonly extraRepositories?: readonly string[];
  readonly inbox?: ApplicationAwsPlatformInbox;
}

export interface AwsEksPlatformTenantFanOutSummary {
  readonly cnpgDatabases: readonly ApplicationAwsPlatformTenantDatabase[];
  readonly rivetTenants: readonly ApplicationAwsPlatformRivetTenant[];
  readonly hatchetTenants: readonly { readonly product: string; readonly environment: string }[];
  readonly natsAccounts: readonly AwsEksEventLogAccount[];
  readonly buckets: readonly ApplicationAwsPlatformBucket[];
  readonly repositories: readonly string[];
}

export interface AwsEksPlatformExplanation {
  readonly apiVersion: 'archimancy.awsEksPlatformExplain/v1alpha1';
  readonly name: string;
  readonly release: AwsEksReleaseTrainId;
  readonly accountId: string;
  readonly region: string;
  readonly parentDomain: string;
  readonly awsProfile: string;
  readonly approvedFirstApply: boolean;
  readonly versions: AwsEksReleaseTrainVersions;
  readonly overrides: Readonly<Record<string, readonly string[]>>;
  readonly fanOut: {
    readonly tenantCount: number;
    readonly cnpgDatabaseCount: number;
    readonly rivetTenantCount: number;
    readonly hatchetTenantCount: number;
    readonly natsAccountCount: number;
    readonly bucketCount: number;
    readonly repositoryCount: number;
  };
}

export interface DefinedAwsEksPlatform {
  readonly apiVersion: 'archimancy.awsEksPlatform/v1alpha1';
  readonly release: AwsEksReleaseTrainId;
  readonly versions: AwsEksReleaseTrainVersions;
  readonly spec: ApplicationAwsPlatformSpec;
  readonly fanOut: AwsEksPlatformTenantFanOutSummary;
  compile(): ApplicationAwsDeploymentPlan;
  explain(): AwsEksPlatformExplanation;
}

function assertRequiredCloudString(value: unknown, field: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw Object.assign(
      new Error(
        `AWS_EKS_REQUIRED_INPUT_MISSING: "${field}" is required and is never guessed from ambient environment variables.`,
      ),
      { code: 'AWS_EKS_REQUIRED_INPUT_MISSING' },
    );
  }
  return value.trim();
}

function assertAwsAccountId(value: unknown): string {
  const normalized = assertRequiredCloudString(value, 'accountId');
  if (!/^\d{12}$/u.test(normalized)) {
    throw Object.assign(
      new Error(`AWS_EKS_ACCOUNT_ID_INVALID: accountId must be a 12-digit AWS account ID, got ${JSON.stringify(value)}.`),
      { code: 'AWS_EKS_ACCOUNT_ID_INVALID' },
    );
  }
  return normalized;
}

function assertAwsRegion(value: unknown): string {
  const normalized = assertRequiredCloudString(value, 'region');
  if (!/^[a-z]{2}(?:-[a-z]+)+-\d+$/u.test(normalized)) {
    throw Object.assign(
      new Error(`AWS_EKS_REGION_INVALID: region must be an explicit AWS region such as "us-east-1", got ${JSON.stringify(value)}.`),
      { code: 'AWS_EKS_REGION_INVALID' },
    );
  }
  return normalized;
}

/**
 * Defines a complete shared AWS EKS platform from a single named Release Train
 * (`release: '2026.12'`), explicit required cloud inputs, shallow 1-level overrides,
 * and a single `tenants` declaration that auto-fans out CNPG DBs, Ory DBs, Rivet
 * pools, Hatchet tenants, NATS accounts, retained S3 buckets, and ECR repositories.
 */
export function defineAwsEksPlatform(
  config: DefineAwsEksPlatformConfig,
): DefinedAwsEksPlatform {
  const baseVersions = AWS_EKS_RELEASE_TRAINS[config.release];
  if (!baseVersions) {
    throw new Error(
      `AWS_EKS_RELEASE_TRAIN_UNKNOWN: unsupported release train ${JSON.stringify(config.release)}. `
        + `Supported trains: ${Object.keys(AWS_EKS_RELEASE_TRAINS).join(', ')}.`,
    );
  }

  const name = assertDnsLabel(assertRequiredCloudString(config.name, 'name'), 'Platform name');
  const accountId = assertAwsAccountId(config.accountId);
  const region = assertAwsRegion(config.region);
  const parentDomain = assertRequiredCloudString(config.parentDomain, 'parentDomain');
  const awsProfile = assertRequiredCloudString(config.awsProfile, 'awsProfile');
  if (typeof config.approvedFirstApply !== 'boolean') {
    throw Object.assign(
      new Error(
        'AWS_EKS_REQUIRED_INPUT_MISSING: "approvedFirstApply" must be explicitly set to true or false.',
      ),
      { code: 'AWS_EKS_REQUIRED_INPUT_MISSING' },
    );
  }
  const natImageId = assertRequiredCloudString(config.natImageId, 'natImageId');
  const acmeEmail = assertRequiredCloudString(config.acmeEmail, 'acmeEmail');

  const mergedVersions = shallowMergeSection(baseVersions, config.versions);
  const versions = mergedVersions.resolved;
  for (const [key, value] of Object.entries(versions)) {
    assertPinnedVersion(value, `versions.${key}`);
  }

  const environments: readonly ApplicationAwsPlatformEnvironment[] = config.environments
    ? Object.freeze(config.environments.map((environment) => Object.freeze({ ...environment })))
    : Object.freeze([
        Object.freeze({ name: 'staging', dns: 'split-horizon' as const }),
        Object.freeze({ name: 'prod', dns: 'public' as const }),
      ]);
  const admittedEnvironments = new Set(environments.map((environment) => environment.name));

  const availabilityZones = config.availabilityZones
    ? Object.freeze([...config.availabilityZones])
    : Object.freeze([`${region}a`, `${region}b`, `${region}c`]);

  const networkDefaults = {
    cidrBlock: '10.16.0.0/16',
    anchorCidrBlock: '10.255.0.0/16',
    natInstanceType: versions.natInstanceType,
  };
  const mergedNetwork = shallowMergeSection(networkDefaults, config.network);

  const stableNodeGroupDefaults: ApplicationAwsPlatformCluster['stableNodeGroup'] = {
    instanceTypes: Object.freeze(['m7g.large']),
    amiType: versions.stableNodeAmiType,
    minSize: 3,
    maxSize: 4,
    desiredSize: 3,
    taint: Object.freeze({ key: 'archimancy.com/capacity-class', value: 'stable' }),
  };
  const mergedStableNodeGroup = shallowMergeSection(
    stableNodeGroupDefaults,
    config.cluster?.stableNodeGroup,
  );
  const clusterVersion = assertPinnedVersion(
    config.cluster?.version ?? versions.eksVersion,
    'cluster.version',
  );

  const cluster: ApplicationAwsPlatformCluster = Object.freeze({
    version: clusterVersion,
    stableNodeGroup: mergedStableNodeGroup.resolved,
    ...(config.cluster?.addonVersions ? { addonVersions: Object.freeze({ ...config.cluster.addonVersions }) } : {}),
    ...(config.cluster?.administratorPrincipalArns
      ? { administratorPrincipalArns: Object.freeze([...config.cluster.administratorPrincipalArns]) }
      : {}),
    ...(config.cluster?.accessEntries
      ? { accessEntries: Object.freeze([...config.cluster.accessEntries]) }
      : {}),
  });

  // Fan out tenants across CNPG DBs, Ory installation DBs, Rivet, Hatchet, NATS, S3, and ECR.
  const cnpgDatabases: ApplicationAwsPlatformTenantDatabase[] = [];
  const rivetTenants: ApplicationAwsPlatformRivetTenant[] = [];
  const hatchetTenants: { readonly product: string; readonly environment: string }[] = [];
  const natsAccounts: AwsEksEventLogAccount[] = [];
  const bucketMap = new Map<string, ApplicationAwsPlatformBucket>();
  bucketMap.set('backups', Object.freeze({ id: 'backups', purpose: 'backups' as const }));
  const repositorySet = new Set<string>();
  const seenProducts = new Set<string>();

  for (const tenant of config.tenants) {
    const product = assertDnsLabel(tenant.product, 'Tenant product');
    if (seenProducts.has(product)) {
      throw new Error(`Platform ${name} declares tenant product "${product}" more than once.`);
    }
    seenProducts.add(product);
    const application = tenant.application ? assertDnsLabel(tenant.application, 'Tenant application') : product;
    if (tenant.environments.length === 0) {
      throw new Error(`Platform ${name} tenant "${product}" must declare at least one environment.`);
    }
    for (const env of tenant.environments) {
      if (!admittedEnvironments.has(env)) {
        throw new Error(`Platform ${name} tenant "${product}" references unknown environment "${env}".`);
      }
    }

    const dbIds = tenant.databases ?? ['main'];
    for (const env of tenant.environments) {
      for (const dbId of dbIds) {
        cnpgDatabases.push(Object.freeze({
          product,
          environment: env,
          id: assertDnsLabel(dbId, `Tenant ${product} database`),
          ...(application !== product ? { application } : {}),
        }));
      }
      if (tenant.identity) {
        for (const oryDb of ['kratos', 'hydra'] as const) {
          cnpgDatabases.push(Object.freeze({
            product,
            environment: env,
            id: oryDb,
            ...(application !== product ? { application } : {}),
            installation: true as const,
          }));
        }
      }
      if (tenant.rivet) {
        const rivetConfig = typeof tenant.rivet === 'object' ? tenant.rivet : undefined;
        rivetTenants.push(Object.freeze({
          product,
          environment: env,
          namespace: rivetConfig?.namespace ?? `${product}-${env}`,
          pools: Object.freeze(rivetConfig?.pools ? [...rivetConfig.pools] : ['actors', 'events', 'workflows']),
        }));
      }
      if (tenant.hatchet) {
        hatchetTenants.push(Object.freeze({ product, environment: env }));
      }
    }

    if (tenant.nats) {
      const natsConfig = typeof tenant.nats === 'object' ? tenant.nats : undefined;
      natsAccounts.push(Object.freeze({
        project: product,
        ...(natsConfig?.subjectPrefix ? { subjectPrefix: natsConfig.subjectPrefix } : {}),
        environments: Object.freeze([...tenant.environments]),
        limits: Object.freeze({
          ...AWS_EKS_DEFAULT_EVENT_LOG_LIMITS,
          ...(natsConfig?.limits ?? {}),
        }),
      }));
    }

    if (tenant.objects) {
      const bucketId = typeof tenant.objects === 'object' && tenant.objects.bucketId
        ? assertDnsLabel(tenant.objects.bucketId, `Tenant ${product} object bucket`)
        : `objects-${product}`;
      if (!bucketMap.has(bucketId)) {
        bucketMap.set(bucketId, Object.freeze({ id: bucketId, purpose: 'objects' as const }));
      }
    }

    const tenantRepos = tenant.repositories ?? [`${product}/web`];
    for (const repo of tenantRepos) {
      repositorySet.add(repo);
    }
  }

  for (const extraBucket of config.extraBuckets ?? []) {
    bucketMap.set(extraBucket.id, Object.freeze({ ...extraBucket }));
  }
  for (const extraRepo of config.extraRepositories ?? []) {
    repositorySet.add(extraRepo);
  }

  const buckets = Object.freeze([...bucketMap.values()]);
  const repositories = Object.freeze([...repositorySet].sort());

  const postgresDefaults = {
    instances: 2,
    storageSize: '20Gi',
    maxConnections: 500,
  };
  const mergedPostgres = shallowMergeSection(postgresDefaults, {
    ...(config.postgres?.instances !== undefined ? { instances: config.postgres.instances } : {}),
    ...(config.postgres?.storageSize !== undefined ? { storageSize: config.postgres.storageSize } : {}),
    ...(config.postgres?.maxConnections !== undefined ? { maxConnections: config.postgres.maxConnections } : {}),
  });
  const postgresOverriddenKeys = Object.freeze([
    ...mergedPostgres.overriddenKeys,
    ...(config.postgres?.storageClass !== undefined ? ['storageClass'] : []),
    ...(config.postgres?.backup !== undefined ? ['backup'] : []),
  ].sort());

  const karpenterSpotDefaults: NonNullable<ApplicationAwsPlatformInCluster['karpenterSpotPool']> = {
    amiAlias: versions.karpenterAmiAlias,
    chartVersion: versions.karpenterChartVersion,
    instanceSizes: Object.freeze(['large', 'xlarge']),
    cpuLimit: '32',
  };
  const mergedKarpenterSpot = shallowMergeSection(karpenterSpotDefaults, config.karpenterSpotPool);

  const retainedSecrets: readonly ApplicationAwsPlatformRetainedSecret[] = config.retainedSecrets
    ? Object.freeze([...config.retainedSecrets])
    : hatchetTenants.length > 0
      ? Object.freeze([{ id: 'workflow-encryption-keyset', owner: 'workflow-engine' }])
      : Object.freeze([]);

  const inCluster: ApplicationAwsPlatformInCluster = Object.freeze({
    flux: Object.freeze({ version: versions.fluxVersion }),
    certManager: Object.freeze({
      chartVersion: versions.certManagerChartVersion,
      acmeEmail,
      ...(config.acmeServer ? { acmeServer: config.acmeServer } : {}),
    }),
    externalDns: Object.freeze({ chartVersion: versions.externalDnsChartVersion }),
    karpenterSpotPool: mergedKarpenterSpot.resolved,
    ...(config.karpenterPools ? { karpenterPools: Object.freeze([...config.karpenterPools]) } : {}),
    externalSecrets: Object.freeze({ chartVersion: versions.externalSecretsChartVersion }),
    postgres: Object.freeze({
      chartVersion: versions.cnpgChartVersion,
      imageName: versions.cnpgPostgresImage,
      awsCliImage: versions.awsCliImage,
      instances: mergedPostgres.resolved.instances,
      storageSize: mergedPostgres.resolved.storageSize,
      ...(config.postgres?.storageClass !== undefined ? { storageClass: config.postgres.storageClass } : {}),
      maxConnections: mergedPostgres.resolved.maxConnections,
      ...(cnpgDatabases.length > 0 ? { databases: Object.freeze(cnpgDatabases) } : {}),
      ...(config.postgres?.backup !== undefined ? { backup: config.postgres.backup } : {}),
    }),
    envoyGateway: Object.freeze({
      version: versions.envoyGatewayVersion,
      ...(config.envoyGateway?.internalClusterService
        ? { internalClusterService: config.envoyGateway.internalClusterService }
        : {}),
      ...(config.envoyGateway?.loadBalancers
        ? {
            loadBalancers: Object.freeze([...config.envoyGateway.loadBalancers]),
            loadBalancerController: Object.freeze({
              chartVersion: versions.loadBalancerControllerChartVersion,
            }),
          }
        : {}),
    }),
    ...(hatchetTenants.length > 0
      ? {
          workflowEngine: Object.freeze({
            chartVersion: versions.hatchetChartVersion,
            serverVersion: versions.hatchetServerVersion,
            keysetImage: versions.hatchetKeysetImage,
            adminEmail: config.workflowAdminEmail ?? acmeEmail,
            tenants: Object.freeze(hatchetTenants),
          }),
        }
      : {}),
    ...(natsAccounts.length > 0
      ? {
          eventLog: Object.freeze({
            chartVersion: versions.natsChartVersion,
            controllerChartVersion: versions.natsControllerChartVersion,
            accounts: Object.freeze(natsAccounts),
          }),
        }
      : {}),
    ...(rivetTenants.length > 0
      ? {
          rivet: Object.freeze({
            image: versions.rivetImage,
            replicas: config.rivetReplicas ?? 1,
            storageSize: config.rivetStorageSize ?? '5Gi',
            ...(config.rivetResources ? { resources: config.rivetResources } : {}),
            pools: Object.freeze(['actors', 'events', 'workflows']),
            tenants: Object.freeze(rivetTenants),
            ...(config.rivetObjectStorageBucket
              ? {
                  objectStorage: Object.freeze({
                    kind: 's3' as const,
                    bucket: config.rivetObjectStorageBucket,
                  }),
                }
              : {}),
          }),
        }
      : {}),
  });

  const spec: ApplicationAwsPlatformSpec = Object.freeze({
    name,
    accountId,
    awsProfile,
    region,
    availabilityZones,
    parentDomain,
    environments,
    network: Object.freeze({
      cidrBlock: mergedNetwork.resolved.cidrBlock,
      anchorCidrBlock: mergedNetwork.resolved.anchorCidrBlock,
      nat: Object.freeze({
        instanceType: mergedNetwork.resolved.natInstanceType,
        imageId: natImageId,
      }),
    }),
    cluster,
    buckets,
    repositories,
    ...(retainedSecrets.length > 0 ? { retainedSecrets } : {}),
    inCluster,
    ...(config.inbox ? { inbox: config.inbox } : {}),
    approvedFirstApply: config.approvedFirstApply,
  });

  const fanOut: AwsEksPlatformTenantFanOutSummary = Object.freeze({
    cnpgDatabases: Object.freeze(cnpgDatabases),
    rivetTenants: Object.freeze(rivetTenants),
    hatchetTenants: Object.freeze(hatchetTenants),
    natsAccounts: Object.freeze(natsAccounts),
    buckets,
    repositories,
  });

  const overrides: Readonly<Record<string, readonly string[]>> = Object.freeze({
    ...(mergedVersions.overriddenKeys.length > 0 ? { versions: mergedVersions.overriddenKeys } : {}),
    ...(mergedNetwork.overriddenKeys.length > 0 ? { network: mergedNetwork.overriddenKeys } : {}),
    ...(mergedStableNodeGroup.overriddenKeys.length > 0
      ? { 'cluster.stableNodeGroup': mergedStableNodeGroup.overriddenKeys }
      : {}),
    ...(postgresOverriddenKeys.length > 0 ? { postgres: postgresOverriddenKeys } : {}),
    ...(mergedKarpenterSpot.overriddenKeys.length > 0
      ? { karpenterSpotPool: mergedKarpenterSpot.overriddenKeys }
      : {}),
    ...(config.karpenterPools ? { karpenterPools: Object.freeze(config.karpenterPools.map((pool) => pool.name)) } : {}),
  });

  return Object.freeze({
    apiVersion: 'archimancy.awsEksPlatform/v1alpha1' as const,
    release: config.release,
    versions,
    spec,
    fanOut,
    compile: () => compileApplicationAwsPlatformPlan(spec),
    explain: (): AwsEksPlatformExplanation =>
      Object.freeze({
        apiVersion: 'archimancy.awsEksPlatformExplain/v1alpha1' as const,
        name,
        release: config.release,
        accountId,
        region,
        parentDomain,
        awsProfile,
        approvedFirstApply: config.approvedFirstApply,
        versions,
        overrides,
        fanOut: Object.freeze({
          tenantCount: config.tenants.length,
          cnpgDatabaseCount: cnpgDatabases.length,
          rivetTenantCount: rivetTenants.length,
          hatchetTenantCount: hatchetTenants.length,
          natsAccountCount: natsAccounts.length,
          bucketCount: buckets.length,
          repositoryCount: repositories.length,
        }),
      }),
  });
}

export interface DefineAwsEksRuntimeOptions {
  /** Platform environment name (for example `'staging'` or `'prod'`). */
  readonly environment: string;
  /** Named Release Train metadata recorded in `explain(...)` (defaults to `'2026.12'`). */
  readonly release?: AwsEksReleaseTrainId;
  /** Product name on the shared EKS platform; defaults to the application's name. */
  readonly product?: string;
  /**
   * Published `ApplicationEksProductBindings` object or serialized JSON string
   * (parsed via `readApplicationEksProductBindings`).
   */
  readonly bindings?: ApplicationEksProductBindings | string;
  /**
   * Environment variable holding serialized `ApplicationEksProductBindings` JSON. Without it, the runtime reads
   * `ARCHIMANCY_PLATFORM_BINDINGS`, which `archimancy deploy` sets while it compiles the profile, when those
   * bindings are for this runtime's `environment`.
   */
  readonly bindingsEnv?: string;
  /**
   * Shared platform services requested in `ApplicationEksProductSpec.uses`. An unnamed `workflowEngine` is the
   * platform's Rivet engine, which also requests `actorRuntime: 'rivet'`; `workflowEngine: 'hatchet'` selects the
   * platform's Hatchet tenant instead.
   */
  readonly uses?: ApplicationEksProductPlatformServices;
  /** Optional explicit parity assertion against `defineEnvironments({ databases })`. */
  readonly databases?: readonly string[];
  /** Optional explicit parity assertion against `defineEnvironments({ identity: { schema } })`. */
  readonly identitySchema?: string;
  readonly objects?: { readonly bucket: string };
  readonly lakehouse?: ApplicationEksProductSpec['lakehouse'];
  readonly repository?: string;
  readonly email?: ApplicationEksProductSpec['email'];
  readonly inbox?: ApplicationEksProductSpec['inbox'];
  readonly internetEgress?: boolean;
  readonly setupJobs?: ApplicationEksProductSpec['setupJobs'];
  readonly quota?: ApplicationEksProductSpec['quota'];
  readonly machineIdentity?: ApplicationEksProductSpec['machineIdentity'];
  /** Cloud CNPG snapshot strategy for `database.branch(...)` (defaults to `'volumeSnapshot'`). */
  readonly branchSnapshotMethod?: 'volumeSnapshot' | 'barmanObjectStore';
  readonly backupBucket?: string;
  readonly fragments?: readonly ApplicationProfileFragment[];
  readonly providers?: (
    profile: ApplicationAssemblyProfileBuilder,
    bindings: ApplicationEksProductBindings | undefined,
  ) => void;
}

/**
 * The shared platform services an EKS environment requests. A WorkflowEngine left unnamed is the platform's Rivet
 * engine, as on the Local runtime; it runs on the Rivet ActorRuntime, so that is requested too.
 */
function awsEksPlatformServices(
  uses: ApplicationEksProductPlatformServices | undefined,
): ApplicationEksProductPlatformServices {
  const workflowEngine = uses?.workflowEngine ?? 'rivet';
  const actorRuntime = uses?.actorRuntime ?? (workflowEngine === 'rivet' ? 'rivet' : undefined);
  return Object.freeze({ ...uses, ...(actorRuntime ? { actorRuntime } : {}), workflowEngine });
}

function resolveEksBindings(
  options: DefineAwsEksRuntimeOptions,
  environment: string,
): ApplicationEksProductBindings | undefined {
  if (typeof options.bindings === 'string') {
    return readApplicationEksProductBindings(options.bindings);
  }
  if (options.bindings) return options.bindings;
  if (options.bindingsEnv) {
    return readApplicationEksProductBindings(process.env[options.bindingsEnv]);
  }
  // The deploy compiles one environment at a time; another environment's recipe keeps waiting for its own.
  const deployed = process.env[PLATFORM_BINDINGS_ENV];
  const bindings = deployed === undefined ? undefined : readApplicationEksProductBindings(deployed);
  return bindings?.environment === environment ? bindings : undefined;
}

/** Where `archimancy deploy` passes the platform's bindings while it compiles a profile. */
const PLATFORM_BINDINGS_ENV = 'ARCHIMANCY_PLATFORM_BINDINGS';

export function createEksCnpgDatabaseBranchingController(options: {
  readonly application: string;
  readonly environment: string;
  readonly namespace: string;
  readonly databases: readonly string[];
  readonly bindings: ApplicationEksProductBindings | undefined;
  readonly snapshotMethod: 'volumeSnapshot' | 'barmanObjectStore';
  readonly backupBucket?: string;
}): RuntimeDatabaseBranchingController {
  const validDatabases = new Set(options.databases);
  const defaultDatabaseId = options.databases[0];
  if (!defaultDatabaseId) {
    throw new TypeError('AWS EKS database branching requires at least one declared database.');
  }
  return Object.freeze({
    backend: 'cnpg-snapshot' as const,
    branch(name: string, branchOptions: DatabaseBranchOptions): DatabaseBranchPlan {
      const safeName = assertBranchName(name);
      const databaseId = branchOptions.database ?? defaultDatabaseId;
      if (!validDatabases.has(databaseId)) {
        throw new Error(
          `DATABASE_BRANCH_UNKNOWN_DATABASE: database "${databaseId}" is not declared in [${options.databases.join(', ')}].`,
        );
      }
      const redactPolicy = branchOptions.redactPolicy ?? { mode: 'none' as const };
      const boundDb = options.bindings?.databases.find((candidate) => candidate.id === databaseId);
      const sourceCluster = boundDb?.cluster ?? `${options.application}-${options.environment}-postgres`;
      const sourceNamespace = boundDb?.host.split('.')[1] ?? 'platform-postgres';
      const targetCluster = `${sourceCluster}-branch-${safeName.replaceAll('_', '-')}`.slice(0, 63);
      const branchDbName = normalizeSqlIdentifier(
        `${options.application}_${options.environment}_${databaseId}__branch_${safeName}`,
        'CNPG branch database',
      );
      return Object.freeze({
        apiVersion: 'archimancy.databaseBranch/v1alpha1' as const,
        name: safeName,
        sourceEnvironment: branchOptions.from,
        databaseId,
        backend: 'cnpg-snapshot' as const,
        strategy: 'cnpg-cluster-bootstrap-recovery' as const,
        createdBranchDatabaseName: branchDbName,
        redactPolicy: Object.freeze({
          mode: redactPolicy.mode,
          ...(redactPolicy.tables ? { tables: Object.freeze({ ...redactPolicy.tables }) } : {}),
        }),
        ...(branchOptions.ttl !== undefined ? { ttl: branchOptions.ttl } : {}),
        cnpgRecovery: Object.freeze({
          sourceCluster,
          targetCluster,
          sourceNamespace,
          targetNamespace: options.namespace,
          snapshotMethod: options.snapshotMethod,
          ...(options.backupBucket !== undefined ? { backupBucket: options.backupBucket } : {}),
        }),
      });
    },
  });
}

/**
 * Unifies `ApplicationEksProductSpec`, `readApplicationEksProductBindings`,
 * Archimancy profile provider bindings, and CNPG snapshot `database.branch(...)`
 * into ONE declarative AWS EKS runtime recipe for `defineEnvironments(...)`.
 */
export function defineAwsEksRuntime(
  options: DefineAwsEksRuntimeOptions,
): RuntimeEnvironmentRecipe {
  const environment = assertDnsLabel(options.environment, 'AWS EKS runtime environment');
  const release: AwsEksReleaseTrainId = options.release ?? '2026.12';
  const versions = AWS_EKS_RELEASE_TRAINS[release];
  if (!versions) {
    throw new Error(`AWS_EKS_RELEASE_TRAIN_UNKNOWN: unsupported release train ${JSON.stringify(release)}.`);
  }

  const recipe: RuntimeEnvironmentRecipe = {
    kind: 'aws-eks' as const,
    ...(options.databases !== undefined ? { declaredDatabases: Object.freeze([...options.databases]) } : {}),
    ...(options.identitySchema !== undefined ? { declaredIdentitySchema: options.identitySchema } : {}),
    bind(environmentName, shared, registerProfile): ResolvedRuntimeEnvironmentBinding {
      const product = options.product
        ? assertDnsLabel(options.product, 'AWS EKS product name')
        : shared.application;
      const bindings = resolveEksBindings(options, environment);
      const uses = awsEksPlatformServices(options.uses);
      const namespace = bindings?.namespace ?? `${product}-${environment}`;
      const productSpec: ApplicationEksProductSpec = Object.freeze({
        product,
        environment,
        application: shared.application,
        databases: Object.freeze(shared.databases.map((id) => Object.freeze({ id }))),
        ...(shared.secrets.length > 0
          ? {
              secrets: Object.freeze(
                shared.secrets.map(({ id, keys, generate }) =>
                  Object.freeze({
                    id,
                    keys,
                    ...(generate ? { generate } : {}),
                  }),
                ),
              ),
            }
          : {}),
        uses,
        ...(shared.identity ? { identity: Object.freeze({ identitySchema: shared.identity.schema }) } : {}),
        ...(options.objects
          ? { objects: Object.freeze({ bucket: options.objects.bucket }) }
          : shared.objects?.bucket
            ? { objects: Object.freeze({ bucket: shared.objects.bucket }) }
            : {}),
        ...(options.lakehouse ? { lakehouse: options.lakehouse } : {}),
        ...(options.repository ? { repository: options.repository } : {}),
        ...(options.email ? { email: options.email } : {}),
        ...(options.inbox ? { inbox: options.inbox } : {}),
        ...(options.internetEgress !== undefined ? { internetEgress: options.internetEgress } : {}),
        ...(options.setupJobs ? { setupJobs: Object.freeze([...options.setupJobs]) } : {}),
        ...(options.quota ? { quota: Object.freeze({ ...options.quota }) } : {}),
        ...(options.machineIdentity ? { machineIdentity: options.machineIdentity } : {}),
      });

      const providerExplanations: RuntimeProviderExplanationEntry[] = [];
      const coreFragmentId = `runtime.aws-eks.${shared.application}.${environmentName}`;

      const coreFragment = profileFragment(coreFragmentId, (profile) => {
        if (bindings) {
          for (const [index, dbId] of shared.databases.entries()) {
            const dbBinding = bindings.databases.find((candidate) => candidate.id === dbId);
            if (!dbBinding) {
              throw new Error(
                `RUNTIME_EKS_DATABASE_BINDING_MISSING: EKS bindings for "${product}-${environment}" do not contain database "${dbId}".`,
              );
            }
            const clusterNamespace = dbBinding.host.split('.')[1];
            const dbProvider = Database.externalPostgres({
              name: dbBinding.id,
              database: dbBinding.database,
              ...(dbBinding.cluster && clusterNamespace
                ? {
                    clusterName: dbBinding.cluster,
                    cluster: {
                      apiVersion: 'postgresql.cnpg.io/v1',
                      kind: 'Cluster',
                      name: dbBinding.cluster,
                      namespace: clusterNamespace,
                    },
                  }
                : {}),
              connection: {
                secretName: dbBinding.connectionSecret.name,
                namespace: bindings.namespace,
                key: dbBinding.connectionSecret.key,
              },
            });
            if (index === 0) {
              profile.provide(TransactionalDatabase, dbProvider);
            }
            profile.provide(TransactionalDatabase.named(dbId), dbProvider);
          }

          let rivetActors: ReturnType<typeof ActorRuntime.rivet> | undefined;
          if (bindings.actorRuntime?.kind === 'rivet') {
            rivetActors = ActorRuntime.rivet({
              endpoint: bindings.actorRuntime.endpoint,
              namespace: bindings.actorRuntime.namespace,
              pool: bindings.actorRuntime.pool,
              token: {
                secret: {
                  apiVersion: 'v1',
                  kind: 'Secret',
                  name: bindings.actorRuntime.tokenSecret.name,
                  namespace: bindings.namespace,
                },
                key: bindings.actorRuntime.tokenSecret.key,
              },
            });
            profile.provide(ActorRuntime, rivetActors);
          }

          if (bindings.eventLog?.kind === 'rivet' && rivetActors) {
            profile.provide(EventLog, EventLog.rivet({
              stream: bindings.eventLog.stream,
              pool: bindings.eventLog.pool,
              actorRuntime: rivetActors,
            }));
          } else if (bindings.eventLog?.kind === 'jetstream') {
            profile.provide(EventLog, EventLog.jetStream({
              name: `${shared.application}-events`,
              namespace: bindings.namespace,
              provision: false,
              servers: [bindings.eventLog.server],
              stream: bindings.eventLog.stream,
              subjectPrefix: bindings.eventLog.subjectPrefix,
              connectionSecret: {
                apiVersion: 'v1',
                kind: 'Secret',
                name: bindings.eventLog.connectionSecret.name,
                namespace: bindings.namespace,
              },
              authMode: 'credentials',
              credentialsKey: bindings.eventLog.connectionSecret.key,
              inboxPrefix: bindings.eventLog.inboxPrefix,
            }));
          }

          if (bindings.workflows?.kind === 'rivet' && rivetActors) {
            profile.provide(WorkflowEngine, WorkflowEngine.rivet({
              namespace: bindings.workflows.namespace,
              pool: bindings.workflows.pool,
              actorRuntime: rivetActors,
            }));
          } else if (bindings.workflows?.kind === 'hatchet') {
            profile.provide(WorkflowEngine, WorkflowEngine.hatchet({
              name: `${shared.application}-workflows`,
              namespace: bindings.namespace,
              provision: false,
              hostPort: bindings.workflows.hostPort,
              apiUrl: bindings.workflows.apiUrl,
              workerTokenSecret: {
                apiVersion: 'v1',
                kind: 'Secret',
                name: bindings.workflows.tokenSecret.name,
                namespace: bindings.namespace,
              },
              tokenKey: bindings.workflows.tokenSecret.key,
            }));
          }

          if (bindings.objects) {
            profile.provide(ObjectStorage, ObjectStorage.s3({
              bucket: bindings.objects.bucket,
              region: bindings.objects.region,
              prefix: bindings.objects.prefix,
              ownership: 'external',
            }));
          }
        }

        profile.provide(ApplicationHost, ApplicationHost.managed({
          name: `${shared.application}-app`,
          namespace,
        }));

        if (options.providers) {
          options.providers(profile, bindings);
        }
      });

      providerExplanations.push({
        token: 'TransactionalDatabase',
        kind: 'external-postgres (cnpg)',
        detail: bindings
          ? `namespace=${bindings.namespace}, databases=[${shared.databases.join(', ')}]`
          : `pending EKS bindings for ${product}-${environment}, databases=[${shared.databases.join(', ')}]`,
      });
      if (bindings?.actorRuntime) {
        providerExplanations.push({
          token: 'ActorRuntime',
          kind: 'rivet-actors',
          detail: `endpoint=${bindings.actorRuntime.endpoint}, namespace=${bindings.actorRuntime.namespace}, pool=${bindings.actorRuntime.pool}`,
        });
      }
      if (bindings?.eventLog) {
        providerExplanations.push({
          token: 'EventLog',
          kind: bindings.eventLog.kind === 'rivet' ? 'rivet-event-log' : 'nats-jetstream',
          detail: `stream=${bindings.eventLog.stream}`,
        });
      }
      if (bindings?.workflows) {
        providerExplanations.push({
          token: 'WorkflowEngine',
          kind: bindings.workflows.kind === 'rivet' ? 'rivet-workflows' : 'hatchet-external',
          detail: bindings.workflows.kind === 'rivet'
            ? `namespace=${bindings.workflows.namespace}, pool=${bindings.workflows.pool}`
            : `hostPort=${bindings.workflows.hostPort}`,
        });
      }
      if (bindings?.objects || options.objects) {
        providerExplanations.push({
          token: 'ObjectStorage',
          kind: 's3 (pod-identity)',
          detail: `bucket=${bindings?.objects?.bucket ?? options.objects?.bucket ?? 'declared'}`,
        });
      }
      providerExplanations.push({
        token: 'ApplicationHost',
        kind: 'managed',
        detail: `name=${shared.application}-app, namespace=${namespace}`,
      });

      const extraFragments = options.fragments ? [...options.fragments] : [];
      const allFragments: readonly ApplicationProfileFragment[] = Object.freeze([
        coreFragment,
        ...extraFragments,
      ]);
      const combined = combineProfileFragments(`${coreFragmentId}.bundle`, allFragments);
      const registeredProfile = registerProfile(environmentName, allFragments);
      const databaseBranching = createEksCnpgDatabaseBranchingController({
        application: shared.application,
        environment,
        namespace,
        databases: shared.databases,
        bindings,
        snapshotMethod: options.branchSnapshotMethod ?? 'volumeSnapshot',
        ...(options.backupBucket !== undefined ? { backupBucket: options.backupBucket } : {}),
      });

      const overrides: Readonly<Record<string, readonly string[]>> = Object.freeze({
        ...(options.product ? { product: Object.freeze(['product']) } : {}),
        ...(options.quota ? { quota: Object.freeze(Object.keys(options.quota).sort()) } : {}),
        ...(options.uses ? { uses: Object.freeze(Object.keys(options.uses).sort()) } : {}),
        ...(extraFragments.length > 0 ? { fragments: Object.freeze(extraFragments.map((fragment) => fragment.id)) } : {}),
      });

      const explain = (): RuntimeEnvironmentExplanation => {
        const base: Omit<RuntimeEnvironmentExplanation, 'formatText'> = {
          apiVersion: 'archimancy.runtimeExplain/v1alpha1',
          application: shared.application,
          environment: environmentName,
          target: 'aws-eks',
          releaseTrain: release,
          pins: Object.freeze({
            eksVersion: versions.eksVersion,
            envoyGateway: versions.envoyGatewayVersion,
            cnpgChart: versions.cnpgChartVersion,
            cnpgPostgres: versions.cnpgPostgresImage,
            rivetEngine: versions.rivetImage,
            hatchetServer: versions.hatchetServerVersion,
          }),
          databases: shared.databases,
          secrets: shared.secrets.map(({ id, keys, kind }) => ({ id, keys, kind })),
          ...(shared.identity
            ? {
                identity: {
                  provider: shared.identity.provider ?? 'ory',
                  schemaConfigured: shared.identity.schema.length > 0,
                },
              }
            : {}),
          providers: Object.freeze([...providerExplanations]),
          defaults: Object.freeze({
            release,
            branchSnapshotMethod: 'volumeSnapshot',
            workflowEngine: 'rivet',
          }),
          overrides,
          fragments: Object.freeze(allFragments.map((fragment) => fragment.id)),
          branching: Object.freeze({ backend: 'cnpg-snapshot' as const }),
        };
        return Object.freeze({
          ...base,
          formatText: () => formatRuntimeEnvironmentExplanation(base),
        });
      };

      return Object.freeze({
        name: environmentName,
        target: 'aws-eks' as const,
        fragments: allFragments,
        fragment: combined,
        profile: registeredProfile,
        database: databaseBranching,
        explain,
        metadata: Object.freeze({
          productSpec,
          bindings,
          namespace,
          release,
        }),
      });
    },
  };
  return Object.freeze(recipe);
}
