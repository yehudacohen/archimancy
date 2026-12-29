// typecast-file-boundary: the portable AWS plan is validated before this
// target adapter maps its discriminated resource kinds into Alchemy's typed
// AWS constructors. The isolated casts keep that versioned adapter explicit.
import {
  type ApplicationAwsDeploymentPlan,
  type ApplicationAwsPlanResource,
  type DeploymentJsonObject,
  applicationEksProductMachineCredentialStatusTag,
} from "@archimancy/deployment-contract";
import type { ApplicationTypeKroPlatformComposition } from "@archimancy/deployment-typekro";
import { AwsCredentialProviderError, createCachedCredentialsEffect, fromAwsCredentialIdentity } from "@distilled.cloud/aws/Credentials";
import type * as ecs from "@distilled.cloud/aws/ecs";
import * as route53 from "@distilled.cloud/aws/route-53";
import * as secretsmanager from "@distilled.cloud/aws/secrets-manager";
import { adopt } from "alchemy/AdoptPolicy";
import * as AWS from "alchemy/AWS";
import { fromEnvironment as awsCredentialsFromEnvironment } from "alchemy/AWS/Credentials";
import { fromEnvironment as awsEndpointFromEnvironment } from "alchemy/AWS/Endpoint";
import { fromEnvironment as awsRegionFromEnvironment } from "alchemy/AWS/Region";
import { DockerLive } from "alchemy/Docker";
import * as Output from "alchemy/Output";
import * as Provider from "alchemy/Provider";
import * as RemovalPolicy from "alchemy/RemovalPolicy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import { applicationAwsKroProvider } from "./aws-kro-provider.js";
import {
  ApplicationAwsOneShotTask,
  applicationAwsNativeComputeProviderLayer,
  applicationAwsNativeComputeResources,
} from "./aws-native-compute-resources.js";
import {
  ApplicationAwsElastiCacheSubnetGroup,
  ApplicationAwsValkeyReplicationGroup,
  applicationAwsNativeStatefulProviderLayer,
  applicationAwsNativeStatefulResources,
} from "./aws-native-stateful-resources.js";
import { createHash } from "node:crypto";
import { applicationAwsAutoScalingGroupProvider, applicationAwsLaunchTemplateDigestTag } from "./aws-autoscaling-group-retry.js";
import { applicationAwsGeneratedSecretProvider } from "./aws-generated-secret-once.js";
import { ApplicationAwsEksNodeAccessEntry, applicationAwsEksNodeAccessEntryProvider } from "./aws-eks-node-access-entry.js";
import { applicationAwsEksNodegroupProvider } from "./aws-eks-nodegroup.js";
import { ApplicationKubernetesPublicCertificate, applicationKubernetesPublicCertificateProvider } from "./kubernetes-public-certificate.js";
import { ApplicationAwsParameterDocument, applicationAwsParameterDocumentProvider, applicationAwsSsmParameterProvider } from "./aws-parameter-document.js";
import {
  ApplicationAwsSsmDatabaseCredentials,
  ApplicationAwsSsmSecret,
  applicationAwsSsmDatabaseCredentialsProvider,
  applicationAwsSsmSecretProvider,
} from "./aws-ssm-database-credentials.js";
import { ApplicationAwsEventLogOperator, applicationAwsEventLogOperatorProvider } from "./aws-event-log-operator.js";
import { ApplicationAwsSesReceiptRuleSet, applicationAwsSesReceiptRuleSetProvider } from "./aws-ses-receipt-rule-set.js";
import { ApplicationAwsS3TableBucket, applicationAwsS3TableBucketProvider } from "./aws-s3-table-bucket.js";
import {
  ApplicationAwsCloudFrontCachePolicy,
  ApplicationAwsCloudFrontDistribution,
  ApplicationAwsCloudFrontFunction,
  ApplicationAwsCloudFrontVpcOrigin,
  ApplicationAwsWafIpSet,
  ApplicationAwsWafWebAcl,
  applicationAwsCdnProviderLayer,
  applicationAwsCdnResources,
} from "./aws-cdn-resources.js";
import { applicationAwsEksConnection, awaitedApplicationAwsTypeKroCompositions, materializeApplicationAwsTypeKroComposition } from "./aws-typekro-composition.js";

export interface ApplicationAwsNativeResourceDeclaration {
  readonly id: string;
  readonly planResourceId: string;
  readonly type: string;
  readonly logicalRole: "primary" | "supporting";
  readonly dependsOn: readonly string[];
}

export interface ApplicationAwsNativeMaterializationOptions {
  readonly environment?: Readonly<Record<string, string | undefined>>;
  readonly resourceTags?: Readonly<Record<string, string>>;
  readonly imageUri?: unknown;
  readonly artifactImageUris?: Readonly<Record<string, unknown>>;
  readonly celldWorkerImageUri?: unknown;
  readonly phase?: "all" | "foundation" | "workloads";
  /**
   * Only the retained tier: the graph a platform teardown applies, so that
   * Alchemy deletes the disposable tier as orphans and keeps every retained
   * resource and its state record.
   */
  readonly retainedOnly?: boolean;
  readonly seedResources?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly seedOutputs?: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  /** Resources materialized later by the same stack once compiled prerequisites exist. */
  readonly deferResourceIds?: ReadonlySet<string>;
  /**
   * In-cluster compositions beyond the built-in ones, keyed by the identity a
   * `typekro/composition` plan resource names.
   */
  readonly typeKroCompositions?: Readonly<Record<string, ApplicationTypeKroPlatformComposition>>;
  /** The AWS CLI profile `aws eks get-token` uses for in-cluster connections. */
  readonly awsProfile?: string;
}

/** An AWS SDK credential provider, for example the SDK's `fromIni({ profile })`. */
export type ApplicationAwsCredentialProvider = () => Promise<{
  readonly accessKeyId: string;
  readonly secretAccessKey: string;
  readonly sessionToken?: string;
  readonly expiration?: Date;
}>;

export interface ApplicationAwsNativeProviderOptions {
  readonly accountId: string;
  readonly region: string;
  readonly endpoint?: string;
  readonly environment?: Readonly<Record<string, string | undefined>>;
  /**
   * Resolves credentials on first use and again before they expire. When set,
   * `environment` supplies no credentials.
   */
  readonly credentials?: ApplicationAwsCredentialProvider;
}

export interface ApplicationAwsNativeMaterialization {
  readonly resources: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  /**
   * Alchemy outputs remain dependency-carrying values while the stack is
   * compiled. They are resolved before the stack result is returned.
   */
  readonly outputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
}

function withApplicationAwsNativeRemovalPolicy<R, E, A>(
  effect: Effect.Effect<R, E, A>,
  resource: Pick<ApplicationAwsPlanResource, "lifecycle">,
): Effect.Effect<R, E, A> {
  // typecast: Alchemy's RemovalPolicy decorator is typed for infallible
  // declaration effects even though native resource compositions retain
  // their provider error channel at this adapter boundary.
  const decorate = (
    resource.lifecycle.deletion === "retain"
      ? RemovalPolicy.retain()
      : RemovalPolicy.destroy()
  ) as unknown as (
    value: Effect.Effect<R, E, A>,
  ) => Effect.Effect<R, E, A>;
  return decorate(effect);
}

/**
 * Expires noncurrent object versions after `days`, and the delete markers
 * left once no version remains, so objects deleted from a versioned bucket
 * stop being billed.
 */
export function applicationAwsNoncurrentVersionExpirationRule(days: number) {
  return {
    ID: "archimancy-expire-noncurrent-versions",
    Status: "Enabled" as const,
    Filter: {},
    NoncurrentVersionExpiration: { NoncurrentDays: days },
    Expiration: { ExpiredObjectDeleteMarker: true },
  };
}

export interface ApplicationAwsS3LifecycleRuleInput {
  readonly id: string;
  readonly prefix?: string;
  readonly expireAfterDays: number;
  readonly abortIncompleteMultipartUploadDays?: number;
}

/**
 * Lowers declarative S3 object expiration rules into AWS S3 Bucket
 * `LifecycleRule` entries for `PutBucketLifecycleConfiguration`.
 */
export function applicationAwsObjectExpirationLifecycleRules(
  rules: readonly ApplicationAwsS3LifecycleRuleInput[],
) {
  return rules.map((rule) => ({
    ID: rule.id,
    Status: "Enabled" as const,
    Filter: rule.prefix ? { Prefix: rule.prefix } : {},
    Expiration: { Days: rule.expireAfterDays },
    ...(rule.abortIncompleteMultipartUploadDays === undefined
      ? {}
      : {
        AbortIncompleteMultipartUpload: {
          DaysAfterInitiation: rule.abortIncompleteMultipartUploadDays,
        },
      }),
  }));
}

export interface ApplicationAwsEcrLifecyclePolicyInput {
  readonly untaggedExpirationDays?: number;
  readonly protectedTagPrefixes?: readonly string[];
  readonly protectedMaxImages?: number;
  readonly anyImageExpirationDays?: number;
}

export const DEFAULT_APPLICATION_AWS_ECR_LIFECYCLE_POLICY = Object.freeze({
  untaggedExpirationDays: 2,
  protectedTagPrefixes: Object.freeze(["live-"] as const),
  protectedMaxImages: 1000,
  anyImageExpirationDays: 14,
});

/**
 * Lowers an active-tag-preserving ECR lifecycle policy into the AWS `PutLifecyclePolicy`
 * document structure:
 * - Priority 1: expire untagged images older than `untaggedExpirationDays` (default 2d)
 * - Priority 2: keep up to `protectedMaxImages` (default 1000) images matching `protectedTagPrefixes` (default `['live-']`)
 * - Priority 3: expire any remaining image older than `anyImageExpirationDays` (default 14d)
 */
export function applicationAwsEcrLifecyclePolicyDocument(
  input: ApplicationAwsEcrLifecyclePolicyInput = {},
) {
  const untaggedExpirationDays = input.untaggedExpirationDays ?? DEFAULT_APPLICATION_AWS_ECR_LIFECYCLE_POLICY.untaggedExpirationDays;
  const protectedMaxImages = input.protectedMaxImages ?? DEFAULT_APPLICATION_AWS_ECR_LIFECYCLE_POLICY.protectedMaxImages;
  const anyImageExpirationDays = input.anyImageExpirationDays ?? DEFAULT_APPLICATION_AWS_ECR_LIFECYCLE_POLICY.anyImageExpirationDays;
  const rawPrefixes = input.protectedTagPrefixes ?? DEFAULT_APPLICATION_AWS_ECR_LIFECYCLE_POLICY.protectedTagPrefixes;
  const protectedTagPrefixes = [...new Set(rawPrefixes.map((prefix) => prefix.trim()).filter(Boolean))];

  if (!Number.isInteger(untaggedExpirationDays) || untaggedExpirationDays < 1) {
    throw new Error(`ECR lifecycle untaggedExpirationDays must be a positive integer (got ${untaggedExpirationDays}).`);
  }
  if (protectedTagPrefixes.length === 0) {
    throw new Error("ECR lifecycle protectedTagPrefixes must contain at least one non-empty prefix.");
  }
  if (!Number.isInteger(protectedMaxImages) || protectedMaxImages < 1 || protectedMaxImages > 10_000) {
    throw new Error(`ECR lifecycle protectedMaxImages must be an integer between 1 and 10000 (got ${protectedMaxImages}).`);
  }
  if (!Number.isInteger(anyImageExpirationDays) || anyImageExpirationDays < untaggedExpirationDays) {
    throw new Error(
      `ECR lifecycle anyImageExpirationDays (${anyImageExpirationDays}) must be an integer >= untaggedExpirationDays (${untaggedExpirationDays}).`,
    );
  }

  return Object.freeze({
    rules: Object.freeze([
      Object.freeze({
        rulePriority: 1,
        description: `Expire untagged images older than ${untaggedExpirationDays} day(s)`,
        selection: Object.freeze({
          tagStatus: "untagged" as const,
          countType: "sinceImagePushed" as const,
          countUnit: "days" as const,
          countNumber: untaggedExpirationDays,
        }),
        action: Object.freeze({ type: "expire" as const }),
      }),
      Object.freeze({
        rulePriority: 2,
        description: `Protect active deployment tags (${protectedTagPrefixes.join(", ")}) up to ${protectedMaxImages} images`,
        selection: Object.freeze({
          tagStatus: "tagged" as const,
          tagPrefixList: Object.freeze(protectedTagPrefixes),
          countType: "imageCountMoreThan" as const,
          countNumber: protectedMaxImages,
        }),
        action: Object.freeze({ type: "expire" as const }),
      }),
      Object.freeze({
        rulePriority: 3,
        description: `Expire any non-protected image older than ${anyImageExpirationDays} day(s)`,
        selection: Object.freeze({
          tagStatus: "any" as const,
          countType: "sinceImagePushed" as const,
          countUnit: "days" as const,
          countNumber: anyImageExpirationDays,
        }),
        action: Object.freeze({ type: "expire" as const }),
      }),
    ]),
  });
}

function ecrLifecyclePolicyConfig(
  config: Readonly<Record<string, unknown>>,
): ApplicationAwsEcrLifecyclePolicyInput {
  const raw = objectValue(config.lifecyclePolicy);
  if (!raw) return {};
  const untaggedExpirationDays = numberConfig(raw, "untaggedExpirationDays");
  const protectedMaxImages = numberConfig(raw, "protectedMaxImages");
  const anyImageExpirationDays = numberConfig(raw, "anyImageExpirationDays");
  const rawPrefixes = raw.protectedTagPrefixes;
  if (rawPrefixes !== undefined && (!Array.isArray(rawPrefixes) || rawPrefixes.some((entry) => typeof entry !== "string"))) {
    throw new Error("ECR lifecyclePolicy.protectedTagPrefixes must be an array of strings.");
  }
  return {
    ...(untaggedExpirationDays === undefined ? {} : { untaggedExpirationDays }),
    ...(rawPrefixes === undefined ? {} : { protectedTagPrefixes: rawPrefixes as readonly string[] }),
    ...(protectedMaxImages === undefined ? {} : { protectedMaxImages }),
    ...(anyImageExpirationDays === undefined ? {} : { anyImageExpirationDays }),
  };
}

export interface ApplicationAwsEcrTagMutabilityExclusionFilter {
  readonly filterType: "WILDCARD";
  readonly filter: string;
}

export const DEFAULT_APPLICATION_AWS_ECR_EXCLUSION_FILTERS = Object.freeze([
  Object.freeze({ filterType: "WILDCARD" as const, filter: "live-*" }),
]);

/**
 * Validates ECR `imageTagMutabilityExclusionFilters` for
 * `IMMUTABLE_WITH_EXCLUSION` repositories that keep content-addressed tags
 * immutable while allowing moving `live-*` lifecycle-protection pointers.
 */
export function applicationAwsEcrTagMutabilityExclusionFilters(
  config: Readonly<Record<string, unknown>>,
): readonly ApplicationAwsEcrTagMutabilityExclusionFilter[] {
  const raw = config.imageTagMutabilityExclusionFilters;
  if (raw === undefined) {
    return DEFAULT_APPLICATION_AWS_ECR_EXCLUSION_FILTERS;
  }
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new Error("ECR imageTagMutabilityExclusionFilters must be a non-empty array.");
  }
  return raw.map((entry) => {
    const obj = objectValue(entry);
    const filterType = stringConfig(obj, "filterType");
    const filter = stringConfig(obj, "filter")?.trim();
    if (filterType !== "WILDCARD" || !filter) {
      throw new Error("ECR imageTagMutabilityExclusionFilters entries require filterType 'WILDCARD' and non-empty filter.");
    }
    return Object.freeze({ filterType: "WILDCARD" as const, filter });
  });
}

/**
 * Builds the exact AWS CLI arguments for `PutImageTagMutability` with
 * `IMMUTABLE_WITH_EXCLUSION` (needed alongside `alchemy@2.0.0-beta.74`, whose
 * `AWS.ECR.Repository` provider does not yet forward
 * `imageTagMutabilityExclusionFilters`).
 */
export function applicationAwsEcrPutImageTagMutabilityArgs(
  repositoryName: string,
  filters: readonly ApplicationAwsEcrTagMutabilityExclusionFilter[] = DEFAULT_APPLICATION_AWS_ECR_EXCLUSION_FILTERS,
): readonly string[] {
  if (!repositoryName.trim()) {
    throw new Error("ECR repository name must be non-empty.");
  }
  if (filters.length === 0) {
    throw new Error("ECR IMMUTABLE_WITH_EXCLUSION requires at least one exclusion filter.");
  }
  return Object.freeze([
    "ecr",
    "put-image-tag-mutability",
    "--repository-name",
    repositoryName.trim(),
    "--image-tag-mutability",
    "IMMUTABLE_WITH_EXCLUSION",
    "--image-tag-mutability-exclusion-filters",
    ...filters.map((entry) => `filterType=${entry.filterType},filter=${entry.filter}`),
  ]);
}

function s3LifecycleRulesConfig(config: Readonly<Record<string, unknown>>): readonly ApplicationAwsS3LifecycleRuleInput[] {
  const raw = config.lifecycleRules;
  if (!Array.isArray(raw)) return [];
  const rules: ApplicationAwsS3LifecycleRuleInput[] = [];
  for (const entry of raw) {
    const rule = objectValue(entry);
    const id = stringConfig(rule, "id");
    const expireAfterDays = numberConfig(rule, "expireAfterDays");
    if (!id || expireAfterDays === undefined) {
      throw new Error("S3 bucket lifecycle rule requires string id and numeric expireAfterDays.");
    }
    const prefix = stringConfig(rule, "prefix");
    const abortIncompleteMultipartUploadDays = numberConfig(rule, "abortIncompleteMultipartUploadDays");
    rules.push({
      id,
      ...(prefix === undefined ? {} : { prefix }),
      expireAfterDays,
      ...(abortIncompleteMultipartUploadDays === undefined ? {} : { abortIncompleteMultipartUploadDays }),
    });
  }
  return rules;
}

function s3TableBucketUnreferencedFileRemovalConfig(
  config: Readonly<Record<string, unknown>>,
): { readonly unreferencedDays: number; readonly noncurrentDays: number } | undefined {
  if (config.unreferencedFileRemoval === undefined) return undefined;
  const policy = objectValue(config.unreferencedFileRemoval);
  const unreferencedDays = numberConfig(policy, "unreferencedDays");
  const noncurrentDays = numberConfig(policy, "noncurrentDays");
  if (unreferencedDays === undefined || noncurrentDays === undefined) {
    throw new Error("S3 Tables bucket unreferencedFileRemoval requires numeric unreferencedDays and noncurrentDays.");
  }
  return { unreferencedDays, noncurrentDays };
}

/** @internal Contract probe proving portable lifecycle reaches Alchemy. */
const ALL_AWS_EKS_LOG_TYPES = ["api", "audit", "authenticator", "controllerManager", "scheduler"] as const;

export function applicationAwsNativeEksClusterLoggingForTest(
  enabledLogTypes: readonly string[],
): { readonly clusterLogging: readonly { readonly types: readonly string[]; readonly enabled: boolean }[] } {
  const enabled = [...enabledLogTypes];
  const disabled = ALL_AWS_EKS_LOG_TYPES.filter((logType) => !enabled.includes(logType));
  return {
    clusterLogging: [
      ...(enabled.length > 0 ? [{ types: enabled, enabled: true }] : []),
      ...(disabled.length > 0 ? [{ types: disabled, enabled: false }] : []),
    ],
  };
}

export function applicationAwsNativeRemovalPolicyForTest(
  resource: Pick<ApplicationAwsPlanResource, "lifecycle">,
): "destroy" | "retain" {
  return Effect.runSync(withApplicationAwsNativeRemovalPolicy(
    Effect.gen(function* () {
      return yield* RemovalPolicy.RemovalPolicy;
    }),
    resource,
  ) as Effect.Effect<"destroy" | "retain", never, never>);
}

const nativeTypeByPlanKind: Readonly<Record<string, string>> = {
  "acm/certificate": "AWS.ACM.Certificate",
  "cloudwatch/log-group": "AWS.Logs.LogGroup",
  "dynamodb/table": "AWS.DynamoDB.Table",
  "ec2/security-group": "AWS.EC2.SecurityGroup",
  "ec2/subnet": "AWS.EC2.Subnet",
  "ec2/vpc": "AWS.EC2.VPC",
  "ec2/vpc-endpoint": "AWS.EC2.VpcEndpoint",
  "ec2/internet-gateway": "AWS.EC2.InternetGateway",
  "ec2/elastic-ip": "AWS.EC2.EIP",
  "ec2/nat-gateway": "AWS.EC2.NatGateway",
  "ec2/route-table": "AWS.EC2.RouteTable",
  "ec2/route": "AWS.EC2.Route",
  "ec2/route-table-association": "AWS.EC2.RouteTableAssociation",
  "ecr/repository": "AWS.ECR.Repository",
  "ecs/cluster": "AWS.ECS.Cluster",
  "ecs/celld-fleet": "AWS.ECS.Service",
  "ecs/hatchet-service": "AWS.ECS.Service",
  "ecs/fargate-service": "AWS.ECS.Service",
  "ecs/fargate-runtime-service": "AWS.ECS.Service",
  "ecs/fargate-worker": "AWS.ECS.Service",
  "efs/shared-filesystem": "AWS.EFS.FileSystem",
  "elasticache/valkey-replication-group": "Archimancy.AWS.ElastiCache.ValkeyReplicationGroup",
  "elastic-load-balancing/application-load-balancer": "AWS.ELBv2.LoadBalancer",
  "elastic-load-balancing/network-load-balancer": "AWS.ELBv2.LoadBalancer",
  "elastic-load-balancing/target-group": "AWS.ELBv2.TargetGroup",
  "elastic-load-balancing/listener": "AWS.ELBv2.Listener",
  "eventbridge-scheduler/schedule": "AWS.Scheduler.Schedule",
  "eventbridge-scheduler/schedule-group": "AWS.Scheduler.ScheduleGroup",
  "iam/role": "AWS.IAM.Role",
  "kinesis/stream": "AWS.Kinesis.Stream",
  "rds/postgresql-instance": "AWS.RDS.DBInstance",
  "rds/aurora-postgresql-cluster": "AWS.RDS.Aurora",
  "route53/record-publication": "AWS.Route53.Record",
  "s3/bucket": "AWS.S3.Bucket",
  "s3/lakehouse-dataset": "AWS.S3.Bucket",
  "s3tables/table-bucket": "Archimancy.AWS.S3Tables.TableBucket",
  "secrets-manager/database-credentials": "AWS.SecretsManager.Secret",
  "secrets-manager/secret-authority": "AWS.SecretsManager.Secret",
  "secrets-manager/workflow-token": "AWS.SecretsManager.Secret",
  "sqs/queue": "AWS.SQS.Queue",
  "sns/topic": "AWS.SNS.Topic",
  "sns/sqs-subscription": "AWS.SNS.Subscription",
  "service-discovery/private-dns-namespace": "AWS.CloudMap.PrivateDnsNamespace",
  "glue/catalog-database": "AWS.Glue.Database",
  "athena/workgroup": "AWS.Athena.WorkGroup",
  "autoscaling/group": "AWS.AutoScaling.AutoScalingGroup",
  "autoscaling/launch-template": "AWS.AutoScaling.LaunchTemplate",
  "ec2/network-interface": "AWS.EC2.NetworkInterface",
  "ec2/security-group-rule": "AWS.EC2.SecurityGroupRule",
  "eks/access-entry": "AWS.EKS.AccessEntry",
  "eks/addon": "AWS.EKS.Addon",
  "eks/cluster": "AWS.EKS.Cluster",
  "eks/nodegroup": "AWS.EKS.Nodegroup",
  "eks/pod-identity-association": "AWS.EKS.PodIdentityAssociation",
  "eks/public-certificate": "Archimancy.Kubernetes.PublicCertificate",
  "eventbridge/rule": "AWS.EventBridge.Rule",
  "iam/instance-profile": "AWS.IAM.InstanceProfile",
  "kms/key": "AWS.KMS.Key",
  "route53/hosted-zone": "AWS.Route53.HostedZone",
  "route53/zone-vpc-association": "AWS.Route53.ZoneVpcAssociation",
  "route53/record": "AWS.Route53.Record",
  "route53/alias-record": "AWS.Route53.Record",
  "route53/ses-dkim-records": "AWS.Route53.Record",
  "cloudfront/vpc-origin": "Archimancy.AWS.CloudFront.VpcOrigin",
  "cloudfront/function": "Archimancy.AWS.CloudFront.Function",
  "cloudfront/cache-policy": "Archimancy.AWS.CloudFront.CachePolicy",
  "cloudfront/distribution": "Archimancy.AWS.CloudFront.Distribution",
  "wafv2/ip-set": "Archimancy.AWS.WAFv2.IPSet",
  "wafv2/web-acl": "Archimancy.AWS.WAFv2.WebACL",
  "ses/email-identity": "AWS.SES.EmailIdentity",
  "ses/configuration-set": "AWS.SES.ConfigurationSet",
  "ses/configuration-set-event-destination": "AWS.SES.ConfigurationSetEventDestination",
  "ses/receipt-rule-set": "Archimancy.AWS.SES.ReceiptRuleSet",
  "ses/receipt-rule": "AWS.SES.ReceiptRule",
  "secrets-manager/retained-generated-secret": "AWS.SecretsManager.Secret",
  "secrets-manager/retained-certificate": "AWS.SecretsManager.Secret",
  "secrets-manager/nats-operator-accounts": "Archimancy.AWS.EventLogOperator",
  "ssm/database-credentials": "Archimancy.AWS.SSM.DatabaseCredentials",
  "ssm/retained-generated-secret": "Archimancy.AWS.SSM.Secret",
  "ssm/parameter": "AWS.SSM.Parameter",
  "ssm/parameter-document": "Archimancy.AWS.SSM.ParameterDocument",
  "typekro/composition": "TypeKro.KroResource",
};

/**
 * The explicit AWS authority (account, region, credentials, optional
 * endpoint) the native providers and the S3 state store both run under.
 */
export function applicationAwsNativeAuthority(options: ApplicationAwsNativeProviderOptions) {
  const provider = options.credentials;
  // @environment user AWS_ACCESS_KEY_ID: AWS access key for creating AWS resources when the deployment selects no AWS
  //   credential profile. Without it, `test` is used, which only an AWS emulator accepts. Also passed to `aws ecr
  //   get-login-password` for a custom AWS endpoint.
  // @environment user AWS_SECRET_ACCESS_KEY: Secret key that goes with `AWS_ACCESS_KEY_ID`.
  // @environment user AWS_SESSION_TOKEN: Session token that goes with `AWS_ACCESS_KEY_ID`, for temporary credentials.
  const localCredentials = provider
    ? createCachedCredentialsEffect(Effect.tryPromise({
      try: () => provider(),
      catch: (cause) => new AwsCredentialProviderError({ message: "The AWS credential provider returned no credentials.", provider: "ini", cause, hints: [] }),
    }).pipe(Effect.map((identity) => fromAwsCredentialIdentity({
      accessKeyId: identity.accessKeyId,
      secretAccessKey: identity.secretAccessKey,
      ...(identity.sessionToken ? { sessionToken: identity.sessionToken } : {}),
      ...(identity.expiration ? { expiration: identity.expiration } : {}),
    }, options.region as never))))
    : Effect.succeed({
      accessKeyId: Redacted.make(options.environment?.AWS_ACCESS_KEY_ID ?? process.env.AWS_ACCESS_KEY_ID ?? "test"),
      secretAccessKey: Redacted.make(options.environment?.AWS_SECRET_ACCESS_KEY ?? process.env.AWS_SECRET_ACCESS_KEY ?? "test"),
      sessionToken: optionalRedacted(options.environment?.AWS_SESSION_TOKEN ?? process.env.AWS_SESSION_TOKEN),
      region: options.region,
    });
  // The deployment boundary already has an explicit account, region, and
  // confined credential environment. Materialize that authority directly
  // instead of falling through Alchemy's interactive AuthProvider lookup.
  const environment = Layer.succeed(AWS.AWSEnvironment, Effect.succeed({
    accountId: options.accountId,
    region: options.region,
    credentials: localCredentials,
    ...(options.endpoint ? { endpoint: options.endpoint } : {}),
  }));
  return awsCredentialsFromEnvironment.pipe(
    Layer.provideMerge(awsRegionFromEnvironment),
    Layer.provideMerge(awsEndpointFromEnvironment),
    Layer.provideMerge(environment),
  );
}

/**
 * A deliberately small AWS provider collection for the resources emitted by
 * the Archimancy plan. Unlike Alchemy's login-oriented default collection, this
 * layer can be pinned to an explicit endpoint for MiniStack/LocalStack while
 * retaining the exact same native resource providers used in production.
 */
export function applicationAwsNativeProviders(options: ApplicationAwsNativeProviderOptions) {
  return Layer.effect(
    AWS.Providers,
    Provider.collection([
      AWS.ACM.Certificate,
      AWS.Logs.LogGroup,
      AWS.DynamoDB.Table,
      AWS.EC2.SecurityGroup,
      AWS.EC2.SecurityGroupRule,
      AWS.EC2.Subnet,
      AWS.EC2.Vpc,
      AWS.EC2.VpcEndpoint,
      AWS.EC2.InternetGateway,
      AWS.EC2.EIP,
      AWS.EC2.NatGateway,
      AWS.EC2.RouteTable,
      AWS.EC2.Route,
      AWS.EC2.RouteTableAssociation,
      AWS.ECR.Repository,
      AWS.ECS.Cluster,
      AWS.ECS.Service,
      AWS.ELBv2.LoadBalancer,
      AWS.ELBv2.TargetGroup,
      AWS.ELBv2.Listener,
      AWS.Scheduler.Schedule,
      AWS.Scheduler.ScheduleGroup,
      AWS.IAM.Role,
      AWS.Kinesis.Stream,
      AWS.RDS.DBInstance,
      AWS.RDS.DBCluster,
      AWS.RDS.DBSubnetGroup,
      AWS.Route53.Record,
      AWS.S3.Bucket,
      AWS.SecretsManager.Secret,
      AWS.SQS.Queue,
      AWS.SNS.Topic,
      AWS.SNS.Subscription,
      AWS.EFS.FileSystem,
      AWS.EFS.MountTarget,
      AWS.EFS.AccessPoint,
      AWS.CloudMap.PrivateDnsNamespace,
      AWS.CloudMap.Service,
      AWS.Glue.Database,
      AWS.Athena.WorkGroup,
      AWS.ECS.TaskDefinition,
      AWS.ApplicationAutoScaling.ScalableTarget,
      AWS.ApplicationAutoScaling.ScalingPolicy,
      AWS.AutoScaling.AutoScalingGroup,
      AWS.AutoScaling.LaunchTemplate,
      AWS.EC2.NetworkInterface,
      AWS.EKS.AccessEntry,
      AWS.EKS.Addon,
      AWS.EKS.Cluster,
      AWS.EKS.Nodegroup,
      AWS.EKS.PodIdentityAssociation,
      AWS.EventBridge.Rule,
      AWS.IAM.InstanceProfile,
      AWS.KMS.Key,
      AWS.Route53.HostedZone,
      AWS.Route53.ZoneVpcAssociation,
      AWS.SSM.Parameter,
      AWS.SES.EmailIdentity,
      AWS.SES.ConfigurationSet,
      AWS.SES.ConfigurationSetEventDestination,
      AWS.SES.ReceiptRule,
      ApplicationAwsSesReceiptRuleSet,
      ApplicationAwsS3TableBucket,
      ApplicationAwsEksNodeAccessEntry,
      ApplicationKubernetesPublicCertificate,
      ApplicationAwsParameterDocument,
      ApplicationAwsSsmDatabaseCredentials,
      ApplicationAwsSsmSecret,
      ApplicationAwsEventLogOperator,
      ...applicationAwsNativeComputeResources,
      ...applicationAwsNativeStatefulResources,
      ...applicationAwsCdnResources,
    ]),
  ).pipe(
    Layer.provide(Layer.mergeAll(
      AWS.ACM.CertificateProvider(),
      AWS.Logs.LogGroupProvider(),
      AWS.DynamoDB.TableProvider(),
      AWS.EC2.SecurityGroupProvider(),
      AWS.EC2.SecurityGroupRuleProvider(),
      AWS.EC2.SubnetProvider(),
      AWS.EC2.VpcProvider(),
      AWS.EC2.VpcEndpointProvider(),
      AWS.EC2.InternetGatewayProvider(),
      AWS.EC2.EIPProvider(),
      AWS.EC2.NatGatewayProvider(),
      AWS.EC2.RouteTableProvider(),
      AWS.EC2.RouteProvider(),
      AWS.EC2.RouteTableAssociationProvider(),
      AWS.ECR.RepositoryProvider(),
      AWS.ECS.ClusterProvider(),
      AWS.ECS.ServiceProvider(),
      AWS.ELBv2.LoadBalancerProvider(),
      AWS.ELBv2.TargetGroupProvider(),
      AWS.ELBv2.ListenerProvider(),
      AWS.Scheduler.ScheduleProvider(),
      AWS.Scheduler.ScheduleGroupProvider(),
      AWS.IAM.RoleProvider(),
      AWS.Kinesis.StreamProvider(),
      AWS.RDS.DBInstanceProvider(),
      AWS.RDS.DBClusterProvider(),
      AWS.RDS.DBSubnetGroupProvider(),
      AWS.Route53.RecordProvider(),
      AWS.S3.BucketProvider(),
      applicationAwsGeneratedSecretProvider(),
      AWS.SQS.QueueProvider(),
      AWS.SNS.TopicProvider(),
      AWS.SNS.SubscriptionProvider(),
      AWS.EFS.FileSystemProvider(),
      AWS.EFS.MountTargetProvider(),
      AWS.EFS.AccessPointProvider(),
      AWS.CloudMap.PrivateDnsNamespaceProvider(),
      AWS.CloudMap.ServiceProvider(),
      AWS.Glue.DatabaseProvider(),
      AWS.Athena.WorkGroupProvider(),
      AWS.ECS.TaskDefinitionProvider(),
      AWS.ApplicationAutoScaling.ScalableTargetProvider(),
      AWS.ApplicationAutoScaling.ScalingPolicyProvider(),
      applicationAwsAutoScalingGroupProvider(),
      AWS.AutoScaling.LaunchTemplateProvider(),
      AWS.EC2.NetworkInterfaceProvider(),
      AWS.EKS.AccessEntryProvider(),
      AWS.EKS.AddonProvider(),
      AWS.EKS.ClusterProvider(),
      applicationAwsEksNodegroupProvider(),
      AWS.EKS.PodIdentityAssociationProvider(),
      AWS.EventBridge.RuleProvider(),
      AWS.IAM.InstanceProfileProvider(),
      AWS.KMS.KeyProvider(),
      AWS.Route53.HostedZoneProvider(),
      AWS.Route53.ZoneVpcAssociationProvider(),
      applicationAwsSsmParameterProvider(),
      AWS.SES.EmailIdentityProvider(),
      AWS.SES.ConfigurationSetProvider(),
      AWS.SES.ConfigurationSetEventDestinationProvider(),
      AWS.SES.ReceiptRuleProvider(),
      applicationAwsSesReceiptRuleSetProvider(),
      applicationAwsS3TableBucketProvider(),
      applicationAwsEksNodeAccessEntryProvider(),
      applicationKubernetesPublicCertificateProvider(),
      applicationAwsParameterDocumentProvider(),
      applicationAwsSsmDatabaseCredentialsProvider(),
      applicationAwsSsmSecretProvider(),
      applicationAwsEventLogOperatorProvider(),
      applicationAwsNativeComputeProviderLayer(),
      applicationAwsNativeStatefulProviderLayer(),
      applicationAwsCdnProviderLayer(),
      applicationAwsKroProvider({ region: options.region }),
    )),
    Layer.provideMerge(applicationAwsNativeAuthority(options)),
    Layer.provideMerge(DockerLive),
    Layer.orDie,
  );
}

/**
 * Returns the concrete Alchemy resource topology without synthesizing an
 * intermediate deployment language. One semantic resource can expand into
 * multiple native resources when AWS itself requires supporting identities.
 */
export function applicationAwsNativeResourceDeclarations(
  plan: ApplicationAwsDeploymentPlan,
): readonly ApplicationAwsNativeResourceDeclaration[] {
  const dependencies = dependencyMap(plan);
  return topologicalPlanResources(plan).flatMap<ApplicationAwsNativeResourceDeclaration>((resource) => {
    // An external cluster reference declares no resource; it only reads one.
    if (planKind(resource) === "eks/cluster-reference" || planKind(resource) === "route53/hosted-zone-reference") return [];
    const type = planKind(resource) === "eks/access-entry" && (stringConfig(resource.configuration, "type") ?? "STANDARD") !== "STANDARD"
      ? "Archimancy.AWS.EKS.NodeAccessEntry"
      : nativeTypeByPlanKind[planKind(resource)];
    if (!type) {
      throw new Error(
        `AWS native Alchemy lowering is not implemented for ${planKind(resource)} (${resource.id}). `
        + "The target refuses to invent an aggregate fallback resource.",
      );
    }
    if (resource.service === "rds" && resource.resourceType === "postgresql-instance") {
      return [
        {
          id: `${resource.id}.subnet-group`,
          planResourceId: resource.id,
          type: "AWS.RDS.DBSubnetGroup",
          logicalRole: "supporting" as const,
          dependsOn: privateSubnetIds(plan),
        },
        {
          id: resource.id,
          planResourceId: resource.id,
          type,
          logicalRole: "primary" as const,
          dependsOn: [...new Set([...(dependencies.get(resource.id) ?? []), `${resource.id}.subnet-group`])].sort(),
        },
      ];
    }
    if (resource.service === "elastic-load-balancing" && resource.resourceType === "application-load-balancer") {
      return [
        {
          id: `${resource.id}.security-group`,
          planResourceId: resource.id,
          type: "AWS.EC2.SecurityGroup",
          logicalRole: "supporting" as const,
          dependsOn: ["foundation.network"],
        },
        {
          id: resource.id,
          planResourceId: resource.id,
          type,
          logicalRole: "primary" as const,
          dependsOn: [...new Set([...(dependencies.get(resource.id) ?? []), `${resource.id}.security-group`])].sort(),
        },
      ];
    }
    if (resource.service === "efs" && resource.resourceType === "shared-filesystem") {
      const subnetIds = privateSubnetIds(plan);
      return [
        {
          id: `${resource.id}.filesystem`,
          planResourceId: resource.id,
          type: "AWS.EFS.FileSystem",
          logicalRole: "supporting" as const,
          dependsOn: dependencies.get(resource.id) ?? [],
        },
        ...subnetIds.map((subnetId) => ({
          id: `${resource.id}.mount-target.${subnetId.split(".").at(-1)}`,
          planResourceId: resource.id,
          type: "AWS.EFS.MountTarget",
          logicalRole: "supporting" as const,
          dependsOn: [`${resource.id}.filesystem`, subnetId],
        })),
        {
          id: resource.id,
          planResourceId: resource.id,
          type: "AWS.EFS.AccessPoint",
          logicalRole: "primary" as const,
          dependsOn: [
            `${resource.id}.filesystem`,
            ...subnetIds.map((subnetId) => `${resource.id}.mount-target.${subnetId.split(".").at(-1)}`),
          ],
        },
      ];
    }
    if (resource.service === "elasticache" && resource.resourceType === "valkey-replication-group") {
      return [
        {
          id: `${resource.id}.auth-token`,
          planResourceId: resource.id,
          type: "AWS.SecretsManager.Secret",
          logicalRole: "supporting" as const,
          dependsOn: [],
        },
        {
          id: `${resource.id}.subnet-group`,
          planResourceId: resource.id,
          type: "Archimancy.AWS.ElastiCache.SubnetGroup",
          logicalRole: "supporting" as const,
          dependsOn: privateSubnetIds(plan),
        },
        {
          id: resource.id,
          planResourceId: resource.id,
          type,
          logicalRole: "primary" as const,
          dependsOn: [...new Set([...(dependencies.get(resource.id) ?? []), `${resource.id}.subnet-group`])].sort(),
        },
      ];
    }
    if (nativeEcsWorkload(resource)) {
      const declarations: ApplicationAwsNativeResourceDeclaration[] = [
        {
          id: `${resource.id}.task-definition`,
          planResourceId: resource.id,
          type: "AWS.ECS.TaskDefinition",
          logicalRole: "supporting",
          dependsOn: dependencies.get(resource.id) ?? [],
        },
      ];
      if (stringConfig(resource.configuration, "discoveryNamespaceResourceId")) {
        declarations.push({
          id: `${resource.id}.discovery`,
          planResourceId: resource.id,
          type: "AWS.CloudMap.Service",
          logicalRole: "supporting",
          dependsOn: [requiredStringConfig(resource, "discoveryNamespaceResourceId")],
        });
      }
      if (resource.resourceType === "fargate-service") {
        const loadBalancer = plan.resources.find(({ service, resourceType }) => service === "elastic-load-balancing" && resourceType === "application-load-balancer");
        if (loadBalancer) {
          declarations.push(
            { id: `${resource.id}.target-group`, planResourceId: resource.id, type: "AWS.ELBv2.TargetGroup", logicalRole: "supporting", dependsOn: ["foundation.network"] },
            { id: `${resource.id}.listener`, planResourceId: resource.id, type: "AWS.ELBv2.Listener", logicalRole: "supporting", dependsOn: [loadBalancer.id, `${resource.id}.target-group`] },
            { id: `${resource.id}.alb-ingress`, planResourceId: resource.id, type: "AWS.EC2.SecurityGroupRule", logicalRole: "supporting", dependsOn: [loadBalancer.id, workloadSecurityGroupResourceId(resource)] },
          );
        }
      }
      declarations.push({
        id: resource.id,
        planResourceId: resource.id,
        type: "AWS.ECS.Service",
        logicalRole: "primary",
        dependsOn: [...new Set([...(dependencies.get(resource.id) ?? []), `${resource.id}.task-definition`])].sort(),
      });
      if (numberConfig(resource.configuration, "autoscalingMaxCapacity") !== undefined) {
        declarations.push(
          {
            id: `${resource.id}.autoscaling.target`,
            planResourceId: resource.id,
            type: "AWS.ApplicationAutoScaling.ScalableTarget",
            logicalRole: "supporting",
            dependsOn: [resource.id],
          },
          {
            id: `${resource.id}.autoscaling.policy`,
            planResourceId: resource.id,
            type: "AWS.ApplicationAutoScaling.ScalingPolicy",
            logicalRole: "supporting",
            dependsOn: [`${resource.id}.autoscaling.target`],
          },
        );
      }
      if (resource.resourceType === "celld-fleet") {
        declarations.push(
          { id: `${resource.id}.worker-deployment.task-definition`, planResourceId: resource.id, type: "AWS.ECS.TaskDefinition", logicalRole: "supporting", dependsOn: dependencies.get(resource.id) ?? [] },
          { id: `${resource.id}.worker-deployment`, planResourceId: resource.id, type: "Archimancy.AWS.ECS.OneShotTask", logicalRole: "supporting", dependsOn: [`${resource.id}.worker-deployment.task-definition`] },
        );
      }
      if (resource.resourceType === "hatchet-service") {
        declarations.push(
          { id: `${resource.id}.worker-token.task-definition`, planResourceId: resource.id, type: "AWS.ECS.TaskDefinition", logicalRole: "supporting", dependsOn: [...new Set([...(dependencies.get(resource.id) ?? []), resource.id])].sort() },
          { id: `${resource.id}.worker-token`, planResourceId: resource.id, type: "Archimancy.AWS.ECS.OneShotTask", logicalRole: "supporting", dependsOn: [`${resource.id}.worker-token.task-definition`] },
        );
      }
      return declarations;
    }
    return [{
      id: resource.id,
      planResourceId: resource.id,
      type,
      logicalRole: "primary" as const,
      dependsOn: dependencies.get(resource.id) ?? [],
    }];
  });
}

/**
 * Instantiates the native Alchemy graph. Outputs are passed directly into
 * downstream constructors, so Alchemy owns dependency discovery, adoption,
 * diffing, lifecycle, and state instead of an aggregate stack resource.
 */
export function materializeApplicationAwsNativeResources(
  plan: ApplicationAwsDeploymentPlan,
  options: ApplicationAwsNativeMaterializationOptions = {},
): Effect.Effect<ApplicationAwsNativeMaterialization, unknown, AWS.Providers> {
  return Effect.gen(function* () {
    const resources: Record<string, Readonly<Record<string, unknown>>> = { ...(options.seedResources ?? {}) };
    const outputs: Record<string, Readonly<Record<string, unknown>>> = { ...(options.seedOutputs ?? {}) };
    for (const resource of topologicalPlanResources(plan)) {
      if (options.deferResourceIds?.has(resource.id)) continue;
      const workload = nativeEcsWorkload(resource);
      if (options.phase === "foundation" && workload) continue;
      if (options.phase === "workloads" && !workload) continue;
      if (options.retainedOnly && resource.lifecycle.tier !== "retained") continue;
      const output = yield* instantiateNativeResource(resource, plan, resources, options);
      resources[resource.id] = output;
      outputs[resource.id] = selectPlanOutputs(resource, output);
    }
    return { resources, outputs };
  });
}

function instantiateNativeResource(
  resource: ApplicationAwsPlanResource,
  plan: ApplicationAwsDeploymentPlan,
  outputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
  options: ApplicationAwsNativeMaterializationOptions,
): Effect.Effect<Readonly<Record<string, unknown>>, unknown, AWS.Providers> {
  const config = resource.configuration;
  const tags = applicationTags(plan, resource, options.resourceTags);
  const vpcId = () => outputValue(outputs, stringConfig(config, "vpcResourceId") ?? "foundation.network", "vpcId");
  const idsOf = (key: string, output: string) => stringArrayConfig(config, key).map((id) => outputValue(outputs, id, output));
  const idOf = (key: string, output: string) => outputValue(outputs, requiredStringConfig(resource, key), output);
  const privateSubnets = () => privateSubnetIds(plan).map((id) => outputValue(outputs, id, "subnetId"));
  const publicSubnets = () => publicSubnetIds(plan).map((id) => outputValue(outputs, id, "subnetId"));
  const key = planKind(resource);
  let effect: Effect.Effect<unknown, unknown, AWS.Providers>;
  switch (key) {
    case "ec2/vpc":
      effect = AWS.EC2.Vpc(resource.id, {
        ...(stringConfig(config, "cidrBlock") ? { cidrBlock: stringConfig(config, "cidrBlock") } : {}),
        enableDnsSupport: booleanConfig(config, "enableDnsSupport") ?? true,
        enableDnsHostnames: booleanConfig(config, "enableDnsHostnames") ?? true,
        tags,
      } as never);
      break;
    case "ec2/subnet":
      effect = AWS.EC2.Subnet(resource.id, {
        vpcId: vpcId(),
        cidrBlock: stringConfig(config, "cidrBlock"),
        availabilityZone: stringConfig(config, "availabilityZone"),
        mapPublicIpOnLaunch: booleanConfig(config, "mapPublicIpOnLaunch") ?? false,
        tags,
      } as never);
      break;
    case "ec2/security-group":
      // Every rule is inline: the group's reconcile replaces its whole rule
      // set, so a separate rule resource on it would be revoked.
      effect = AWS.EC2.SecurityGroup(resource.id, {
        vpcId: vpcId(),
        groupName: resource.physicalName,
        description: stringConfig(config, "description") ?? `Archimancy ${resource.id}`,
        ingress: securityGroupRules(config.ingressRules, outputs, "ingress"),
        egress: config.egressMode === "unqualified-all"
          ? [{ ipProtocol: "-1", cidrIpv4: "0.0.0.0/0" }]
          : securityGroupRules(config.egressRules, outputs, "egress"),
        tags,
      } as never);
      break;
    case "ec2/vpc-endpoint":
      effect = AWS.EC2.VpcEndpoint(resource.id, {
        vpcId: vpcId(),
        serviceName: requiredStringConfig(resource, "serviceName"),
        vpcEndpointType: stringConfig(config, "endpointType") === "interface" ? "Interface" : "Gateway",
        ...(stringArrayConfig(config, "routeTableResourceIds").length > 0 ? { routeTableIds: idsOf("routeTableResourceIds", "routeTableId") } : {}),
        ...(stringConfig(config, "endpointType") === "interface"
          ? {
              subnetIds: privateSubnets(),
              securityGroupIds: [outputValue(outputs, requiredStringConfig(resource, "securityGroupResourceId"), "securityGroupId")],
              privateDnsEnabled: booleanConfig(config, "privateDnsEnabled") ?? true,
            }
          : {}),
        tags,
      } as never);
      break;
    case "ec2/internet-gateway":
      effect = AWS.EC2.InternetGateway(resource.id, { vpcId: vpcId(), tags } as never);
      break;
    case "ec2/elastic-ip":
      effect = AWS.EC2.EIP(resource.id, { domain: "vpc", tags } as never);
      break;
    case "ec2/nat-gateway":
      effect = AWS.EC2.NatGateway(resource.id, {
        subnetId: outputValue(outputs, requiredStringConfig(resource, "publicSubnetResourceId"), "subnetId"),
        allocationId: outputValue(outputs, requiredStringConfig(resource, "elasticIpResourceId"), "allocationId"),
        connectivityType: "public",
        tags,
      } as never);
      break;
    case "ec2/route-table":
      effect = AWS.EC2.RouteTable(resource.id, { vpcId: vpcId(), tags } as never);
      break;
    case "ec2/route": {
      const routeTableId = outputValue(outputs, requiredStringConfig(resource, "routeTableResourceId"), "routeTableId");
      const gatewayResourceId = stringConfig(config, "gatewayResourceId");
      const natGatewayResourceId = stringConfig(config, "natGatewayResourceId");
      const networkInterfaceResourceId = stringConfig(config, "networkInterfaceResourceId");
      effect = AWS.EC2.Route(resource.id, {
        routeTableId,
        destinationCidrBlock: stringConfig(config, "destinationCidrBlock") ?? "0.0.0.0/0",
        ...(gatewayResourceId ? { gatewayId: outputValue(outputs, gatewayResourceId, "internetGatewayId") } : {}),
        ...(natGatewayResourceId ? { natGatewayId: outputValue(outputs, natGatewayResourceId, "natGatewayId") } : {}),
        ...(networkInterfaceResourceId ? { networkInterfaceId: outputValue(outputs, networkInterfaceResourceId, "networkInterfaceId") } : {}),
      } as never);
      break;
    }
    case "ec2/route-table-association":
      effect = AWS.EC2.RouteTableAssociation(resource.id, {
        routeTableId: outputValue(outputs, requiredStringConfig(resource, "routeTableResourceId"), "routeTableId"),
        subnetId: outputValue(outputs, requiredStringConfig(resource, "subnetResourceId"), "subnetId"),
      } as never);
      break;
    case "ecr/repository": {
      const lifecyclePolicyText = JSON.stringify(
        applicationAwsEcrLifecyclePolicyDocument(ecrLifecyclePolicyConfig(config)),
      );
      const declaredMutability = stringConfig(config, "imageTagMutability") ?? "IMMUTABLE";
      if (declaredMutability === "IMMUTABLE_WITH_EXCLUSION") {
        // Validate declared exclusion filters eagerly; alchemy@2.0.0-beta.74's
        // AWS.ECR.Repository provider does not forward imageTagMutabilityExclusionFilters
        // to ecr.putImageTagMutability, so keep Alchemy on "IMMUTABLE" and apply
        // IMMUTABLE_WITH_EXCLUSION via applicationAwsEcrPutImageTagMutabilityArgs / CLI stamper.
        applicationAwsEcrTagMutabilityExclusionFilters(config);
      }
      effect = AWS.ECR.Repository(resource.id, {
        repositoryName: resource.physicalName,
        imageTagMutability: declaredMutability === "IMMUTABLE_WITH_EXCLUSION" ? "IMMUTABLE" : declaredMutability,
        scanOnPush: booleanConfig(config, "scanOnPush") ?? true,
        lifecyclePolicyText,
        tags,
      } as never);
      break;
    }
    case "ecs/cluster":
      effect = AWS.ECS.Cluster(resource.id, {
        clusterName: resource.physicalName,
        settings: booleanConfig(config, "containerInsights") === false ? [] : [{ name: "containerInsights", value: "enabled" }],
        tags,
      } as never);
      break;
    case "ecs/fargate-service":
    case "ecs/fargate-runtime-service":
    case "ecs/fargate-worker":
    case "ecs/celld-fleet":
    case "ecs/hatchet-service":
      effect = materializeNativeEcsWorkload(resource, plan, outputs, options, tags) as never;
      break;
    case "cloudwatch/log-group":
      effect = AWS.Logs.LogGroup(resource.id, {
        logGroupName: resource.physicalName,
        ...(numberConfig(config, "retentionDays") === undefined ? {} : { retentionInDays: numberConfig(config, "retentionDays") }),
        tags,
      } as never);
      break;
    case "s3/bucket":
    case "s3/lakehouse-dataset": {
      const noncurrentDays = numberConfig(config, "noncurrentVersionExpirationDays");
      const lifecycleRules = [
        ...(noncurrentDays === undefined ? [] : [applicationAwsNoncurrentVersionExpirationRule(noncurrentDays)]),
        ...applicationAwsObjectExpirationLifecycleRules(s3LifecycleRulesConfig(config)),
      ];
      effect = AWS.S3.Bucket(resource.id, {
        bucketName: resource.physicalName,
        forceDestroy: booleanConfig(config, "forceDestroy") ?? false,
        versioning: booleanConfig(config, "versioning") === false ? "Suspended" : "Enabled",
        publicAccessBlock: booleanConfig(config, "publicAccessBlock") === false
          ? { blockPublicAcls: false, blockPublicPolicy: false, ignorePublicAcls: false, restrictPublicBuckets: false }
          : { blockPublicAcls: true, blockPublicPolicy: true, ignorePublicAcls: true, restrictPublicBuckets: true },
        encryption: stringConfig(config, "encryptionKeyResourceId")
          ? { sseAlgorithm: "aws:kms", kmsMasterKeyId: idOf("encryptionKeyResourceId", "keyArn"), bucketKeyEnabled: true }
          : { sseAlgorithm: "AES256" },
        ...(lifecycleRules.length === 0 ? {} : { lifecycleRules }),
        ...(config.sesDelivery === undefined ? {} : { policy: applicationAwsSesDeliveryPolicy(resource) }),
        tags,
      } as never);
      break;
    }
    case "s3tables/table-bucket": {
      const encryptionKeyArn = stringConfig(config, "encryptionKeyResourceId")
        ? idOf("encryptionKeyResourceId", "keyArn")
        : stringConfig(config, "encryptionKeyArn");
      const unreferencedFileRemoval = s3TableBucketUnreferencedFileRemovalConfig(config);
      effect = ApplicationAwsS3TableBucket(resource.id, {
        tableBucketName: resource.physicalName,
        ...(encryptionKeyArn ? { encryptionKeyArn } : {}),
        ...(unreferencedFileRemoval ? { unreferencedFileRemoval } : {}),
        forceDestroy: booleanConfig(config, "forceDestroy") ?? false,
        tags,
      }) as never;
      break;
    }
    case "sqs/queue": {
      const visibilityTimeout = durationSecondsConfig(config, "visibilityTimeoutSeconds");
      const receiveMessageWaitTime = durationSecondsConfig(config, "receiveWaitTimeSeconds");
      const messageRetentionPeriod = durationSecondsConfig(config, "retentionSeconds");
      const eventRuleArn = stringConfig(config, "eventRuleArn");
      const publishTopicArn = stringConfig(config, "publishTopicArn");
      const deadLetterAllowedSourceArn = stringConfig(config, "deadLetterAllowedSourceArn");
      const queueArn = `arn:aws:sqs:${plan.region}:${plan.accountId}:${resource.physicalName}`;
      const queueProps: AWS.SQS.QueueProps = {
        queueName: resource.physicalName,
        ...(visibilityTimeout === undefined ? {} : { visibilityTimeout }),
        ...(receiveMessageWaitTime === undefined ? {} : { receiveMessageWaitTime }),
        ...(messageRetentionPeriod === undefined ? {} : { messageRetentionPeriod }),
        sqsManagedSseEnabled: booleanConfig(config, "encrypted") ?? true,
        // EventBridge may deliver to this queue only from rules in this account.
        ...(eventRuleArn
          ? { policy: { Version: "2012-10-17", Statement: [{
            Effect: "Allow", Principal: { Service: "events.amazonaws.com" }, Action: "sqs:SendMessage",
            Resource: `arn:aws:sqs:${plan.region}:${plan.accountId}:${resource.physicalName}`,
            Condition: { ArnEquals: { "aws:SourceArn": eventRuleArn } },
          }] } }
          : booleanConfig(config, "allowEventBridge")
          ? { policy: { Version: "2012-10-17", Statement: [{ Effect: "Allow", Principal: { Service: ["events.amazonaws.com", "sqs.amazonaws.com"] }, Action: "sqs:SendMessage", Resource: "*", Condition: { StringEquals: { "aws:SourceAccount": plan.accountId ?? "000000000000" } } }] } }
          : {}),
        ...(publishTopicArn ? {
          policy: { Version: "2012-10-17", Statement: [{
            Effect: "Allow", Principal: { Service: "sns.amazonaws.com" }, Action: "sqs:SendMessage", Resource: queueArn,
            Condition: { ArnEquals: { "aws:SourceArn": publishTopicArn }, StringEquals: { "aws:SourceAccount": plan.accountId } },
          }] },
        } : {}),
        ...(stringConfig(config, "deadLetterQueueResourceId") ? {
          redrivePolicy: {
            deadLetterTargetArn: idOf("deadLetterQueueResourceId", "queueArn"),
            maxReceiveCount: numberConfig(config, "maxReceiveCount") ?? 5,
          },
        } : {}),
        ...(deadLetterAllowedSourceArn ? {
          redriveAllowPolicy: { redrivePermission: "byQueue", sourceQueueArns: [deadLetterAllowedSourceArn] },
        } : {}),
        tags,
      };
      effect = AWS.SQS.Queue(resource.id, queueProps as never);
      break;
    }
    case "sns/topic":
      effect = AWS.SNS.Topic(resource.id, {
        topicName: resource.physicalName,
        attributes: { KmsMasterKeyId: requiredStringConfig(resource, "encryptionKeyArn") },
        tags,
      }) as never;
      break;
    case "sns/sqs-subscription":
      effect = AWS.SNS.Subscription(resource.id, {
        topicArn: idOf("topicResourceId", "topicArn"),
        protocol: "sqs",
        endpoint: idOf("queueResourceId", "queueArn"),
        attributes: { RawMessageDelivery: "true" },
        returnSubscriptionArn: true,
      }) as never;
      break;
    case "kinesis/stream":
      effect = AWS.Kinesis.Stream(resource.id, {
        streamName: resource.physicalName,
        streamMode: stringConfig(config, "mode") ?? "ON_DEMAND",
        retentionPeriod: `${numberConfig(config, "retentionHours") ?? 24} hours`,
        encryption: booleanConfig(config, "encrypted") ?? true,
        tags,
      } as never);
      break;
    case "dynamodb/table":
      effect = AWS.DynamoDB.Table(resource.id, dynamoTableProps(resource, tags) as never);
      break;
    case "iam/role":
      effect = AWS.IAM.Role(resource.id, iamRoleProps(resource, tags, outputs) as never);
      break;
    case "secrets-manager/database-credentials":
    case "secrets-manager/secret-authority":
    case "secrets-manager/workflow-token":
      effect = AWS.SecretsManager.Secret(resource.id, secretProps(resource, options, tags) as never);
      break;
    case "ssm/database-credentials":
      if (!plan.accountId?.trim()) {
        throw new Error(`SSM database credential ${resource.id} requires plan.accountId to derive its parameter ARN.`);
      }
      effect = ApplicationAwsSsmDatabaseCredentials(resource.id, {
        name: resource.physicalName,
        accountId: plan.accountId,
        region: plan.region,
        username: requiredStringConfig(resource, "username"),
        ...(numberConfig(config, "passwordLength") !== undefined ? { passwordLength: numberConfig(config, "passwordLength") } : {}),
        ...(stringConfig(config, "encryptionKeyResourceId")
          ? { encryptionKeyArn: idOf("encryptionKeyResourceId", "keyArn") }
          : stringConfig(config, "encryptionKeyArn") ? { encryptionKeyArn: config.encryptionKeyArn } : {}),
        tags,
      } as never) as never;
      break;
    case "ssm/retained-generated-secret":
      if (!plan.accountId?.trim()) {
        throw new Error(`SSM secret ${resource.id} requires plan.accountId to derive its parameter ARN.`);
      }
      effect = ApplicationAwsSsmSecret(resource.id, {
        name: resource.physicalName,
        accountId: plan.accountId,
        region: plan.region,
        ...(stringConfig(config, "username") ? { username: stringConfig(config, "username") } : {}),
        ...(stringConfig(config, "clientId") ? { clientId: stringConfig(config, "clientId") } : {}),
        ...(stringConfig(config, "generatedKey") ? { generatedKey: stringConfig(config, "generatedKey") } : {}),
        ...(numberConfig(config, "passwordLength") !== undefined ? { passwordLength: numberConfig(config, "passwordLength") } : {}),
        ...(tags[applicationEksProductMachineCredentialStatusTag] === "retired" ? { retired: true } : {}),
        ...(stringConfig(config, "encryptionKeyResourceId")
          ? { encryptionKeyArn: idOf("encryptionKeyResourceId", "keyArn") }
          : stringConfig(config, "encryptionKeyArn") ? { encryptionKeyArn: config.encryptionKeyArn } : {}),
        tags,
      } as never) as never;
      break;
    case "secrets-manager/retained-generated-secret":
      // Generated once by Secrets Manager and retained. A recreate reads the
      // existing secret; the value never enters plans, state or receipts.
      effect = AWS.SecretsManager.Secret(resource.id, {
        ...(tags[applicationEksProductMachineCredentialStatusTag] === "retired"
          ? { name: resource.physicalName, tags }
          : secretProps(resource, options, tags)),
        ...(stringConfig(config, "encryptionKeyResourceId")
          ? { kmsKeyId: idOf("encryptionKeyResourceId", "keyArn") }
          : stringConfig(config, "encryptionKeyArn") ? { kmsKeyId: config.encryptionKeyArn } : {}),
      } as never);
      break;
    case "secrets-manager/nats-operator-accounts":
      // The event log's operator and accounts: seeds generated once into
      // retained secrets, JWTs reissued from them; only public output.
      effect = ApplicationAwsEventLogOperator(resource.id, {
        encryptionKeyArn: idOf("encryptionKeyResourceId", "keyArn"),
        operator: config.operator,
        systemAccount: config.systemAccount,
        accounts: config.accounts,
        issuedAt: numberConfig(config, "issuedAt"),
      } as never) as never;
      break;
    case "secrets-manager/retained-certificate":
      // Created with no value and retained. The cluster saves the issued
      // certificate into it; with no value in the props, no apply writes it.
      effect = AWS.SecretsManager.Secret(resource.id, {
        name: resource.physicalName,
        kmsKeyId: idOf("encryptionKeyResourceId", "keyArn"),
        tags,
      } as never);
      break;
    case "rds/postgresql-instance": {
      const subnetGroup = AWS.RDS.DBSubnetGroup(`${resource.id}.subnet-group`, {
        dbSubnetGroupName: boundedName(`${resource.physicalName}-subnets`, 255),
        subnetIds: privateSubnets(),
        tags,
      } as never);
      effect = Effect.gen(function* () {
        const group = yield* subnetGroup;
        const credentialsResourceId = stringConfig(config, "credentialsResourceId");
        const credential = credentialsResourceId
          ? yield* readDatabaseCredential(outputValue(outputs, credentialsResourceId, "secretArn"))
          : undefined;
        const database = yield* AWS.RDS.DBInstance(resource.id, {
          dbInstanceIdentifier: resource.physicalName,
          dbInstanceClass: stringConfig(config, "instanceClass") ?? "db.t4g.micro",
          engine: "postgres",
          engineVersion: stringConfig(config, "engineVersion"),
          dbName: stringConfig(config, "databaseName") ?? "postgres",
          allocatedStorage: numberConfig(config, "storageGiB") ?? 20,
          storageType: "gp3",
          masterUsername: credential?.username ?? stringConfig(config, "masterUsername") ?? "archimancy",
          ...(credential
            ? { masterUserPassword: Redacted.make(credential.password) }
            : { manageMasterUserPassword: true }),
          port: numberConfig(config, "port") ?? 5432,
          multiAZ: booleanConfig(config, "multiAz") ?? false,
          storageEncrypted: booleanConfig(config, "encrypted") ?? true,
          deletionProtection: booleanConfig(config, "deletionProtection") ?? false,
          dbSubnetGroupName: group.dbSubnetGroupName,
          vpcSecurityGroupIds: runtimeSecurityGroupIds(resource, outputs),
          tags,
        } as never);
        return database;
      }) as never;
      break;
    }
    case "rds/aurora-postgresql-cluster": {
      effect = Effect.gen(function* () {
        const database = yield* AWS.RDS.Aurora(resource.id, {
          databaseName: stringConfig(config, "databaseName") ?? "application",
          engine: "aurora-postgresql",
          engineVersion: stringConfig(config, "engineVersion"),
          subnetIds: privateSubnets(),
          securityGroupIds: runtimeSecurityGroupIds(resource, outputs),
          readers: numberConfig(config, "readers") ?? 0,
          scaling: {
            minCapacity: numberConfig(config, "minimumCapacity") ?? 0.5,
            maxCapacity: numberConfig(config, "maximumCapacity") ?? 1,
          },
          port: numberConfig(config, "port") ?? 5432,
          storageEncrypted: booleanConfig(config, "encrypted") ?? true,
          deletionProtection: booleanConfig(config, "deletionProtection") ?? false,
          tags,
        } as never);
        return {
          ...database,
          endpoint: database.cluster.endpoint,
          readerEndpoint: database.cluster.readerEndpoint,
          port: database.cluster.port,
          secretArn: database.secret.secretArn,
        };
      }) as never;
      break;
    }
    case "efs/shared-filesystem": {
      effect = Effect.gen(function* () {
        const fileSystem = yield* AWS.EFS.FileSystem(`${resource.id}.filesystem`, {
          encrypted: booleanConfig(config, "encrypted") ?? true,
          performanceMode: "generalPurpose",
          throughputMode: "elastic",
          tags,
        } as never);
        const securityGroupIds = runtimeSecurityGroupIds(resource, outputs) as readonly string[];
        for (const subnetId of privateSubnetIds(plan)) {
          yield* AWS.EFS.MountTarget(`${resource.id}.mount-target.${subnetId.split(".").at(-1)}`, {
            fileSystemId: fileSystem.fileSystemId,
            subnetId: outputValue(outputs, subnetId, "subnetId"),
            securityGroups: securityGroupIds,
          } as never);
        }
        const path = stringConfig(config, "accessPointPath") ?? "/archimancy";
        const accessPoint = yield* AWS.EFS.AccessPoint(resource.id, {
          fileSystemId: fileSystem.fileSystemId,
          posixUser: { uid: 1000, gid: 1000 },
          rootDirectory: {
            path,
            creationInfo: { ownerUid: 1000, ownerGid: 1000, permissions: "0755" },
          },
          tags,
        } as never);
        return {
          fileSystemId: fileSystem.fileSystemId,
          fileSystemArn: fileSystem.fileSystemArn,
          accessPointId: accessPoint.accessPointId,
          accessPointArn: accessPoint.accessPointArn,
          path,
        };
      }) as never;
      break;
    }
    case "elasticache/valkey-replication-group": {
      effect = Effect.gen(function* () {
        const subnetGroup = yield* ApplicationAwsElastiCacheSubnetGroup(`${resource.id}.subnet-group`, {
          name: boundedName(`${resource.physicalName}-subnets`, 255),
          description: `Private subnets for ${resource.physicalName}`,
          subnetIds: privateSubnets(),
          tags,
        });
        const authToken = yield* AWS.SecretsManager.Secret(`${resource.id}.auth-token`, {
          name: boundedName(`${resource.physicalName}-auth`, 512),
          generateSecretString: {
            secretStringTemplate: "{}",
            generateStringKey: "value",
            PasswordLength: 48,
            ExcludePunctuation: true,
          },
          tags,
        } as never);
        const authTokenArn = yield* (yield* authToken.secretArn);
        const token = yield* readSecretScalar(authTokenArn, "value");
        const group = yield* ApplicationAwsValkeyReplicationGroup(resource.id, {
          replicationGroupId: boundedName(resource.physicalName, 40),
          description: `Archimancy Valkey authority ${resource.id}`,
          subnetGroupName: subnetGroup.name,
          securityGroupIds: runtimeSecurityGroupIds(resource, outputs) as readonly string[],
          port: numberConfig(config, "port") ?? 6379,
          replicas: Math.max(1, numberConfig(config, "replicas") ?? 1),
          encryptedAtRest: booleanConfig(config, "encryptedAtRest") ?? true,
          encryptedInTransit: booleanConfig(config, "encryptedInTransit") ?? true,
          authToken: Redacted.make(token),
          tags,
        });
        return {
          replicationGroupId: group.replicationGroupId,
          replicationGroupArn: group.replicationGroupArn,
          endpoint: group.endpoint,
          port: group.port,
          status: group.status,
          replicas: group.replicas,
          secretArn: authToken.secretArn,
        };
      }) as never;
      break;
    }
    case "acm/certificate":
      effect = AWS.ACM.Certificate(resource.id, {
        domainName: requiredStringConfig(resource, "domainName"),
        subjectAlternativeNames: [...stringArray(config.subjectAlternativeNames)],
        validationMethod: "DNS",
        hostedZoneId: firstHostedZoneId(config),
        tags,
      } as never);
      break;
    case "elastic-load-balancing/application-load-balancer":
      effect = Effect.gen(function* () {
        const port = booleanConfig(config, "tlsRequired") ? 443 : 80;
        const group = yield* AWS.EC2.SecurityGroup(`${resource.id}.security-group`, {
          vpcId: vpcId(),
          groupName: boundedName(`${resource.physicalName}-ingress`, 255),
          description: `Public ingress for ${resource.physicalName}`,
          ingress: [{ ipProtocol: "tcp", fromPort: port, toPort: port, cidrIpv4: "0.0.0.0/0" }],
          egress: [{ ipProtocol: "-1", cidrIpv4: "0.0.0.0/0" }],
          tags,
        } as never);
        const loadBalancer = yield* AWS.ELBv2.LoadBalancer(resource.id, {
          name: resource.physicalName,
          type: "application",
          scheme: "internet-facing",
          subnets: publicSubnets(),
          securityGroups: [group.groupId],
          tags,
        } as never);
        return {
          loadBalancerArn: loadBalancer.loadBalancerArn,
          loadBalancerName: loadBalancer.loadBalancerName,
          dnsName: loadBalancer.dnsName,
          canonicalHostedZoneId: loadBalancer.canonicalHostedZoneId,
          vpcId: loadBalancer.vpcId,
          scheme: loadBalancer.scheme,
          type: loadBalancer.type,
          securityGroups: loadBalancer.securityGroups,
          subnets: loadBalancer.subnets,
          securityGroupId: group.groupId,
        };
      }) as never;
      break;
    case "route53/record-publication": {
      const loadBalancerId = requiredStringConfig(resource, "loadBalancerResourceId");
      effect = AWS.Route53.Record(resource.id, {
        hostedZoneId: requiredStringConfig(resource, "hostedZoneId"),
        name: requiredStringConfig(resource, "recordName"),
        type: stringConfig(config, "recordType") ?? "A",
        aliasTarget: {
          dnsName: outputValue(outputs, loadBalancerId, "dnsName"),
          hostedZoneId: outputValue(outputs, loadBalancerId, "zoneId"),
          evaluateTargetHealth: false,
        },
      } as never);
      break;
    }
    case "eventbridge-scheduler/schedule-group":
      effect = AWS.Scheduler.ScheduleGroup(resource.id, { name: resource.physicalName, tags });
      break;
    case "eventbridge-scheduler/schedule":
      effect = AWS.Scheduler.Schedule(resource.id, scheduleProps(resource, outputs) as never);
      break;
    case "service-discovery/private-dns-namespace":
      effect = AWS.CloudMap.PrivateDnsNamespace(resource.id, {
        name: requiredStringConfig(resource, "namespaceName"),
        vpc: vpcId(),
        description: `Private discovery for ${plan.application}/${plan.environment}`,
        tags,
      } as never);
      break;
    case "glue/catalog-database":
      effect = AWS.Glue.Database(resource.id, {
        databaseName: resource.physicalName,
        description: `Archimancy lakehouse catalog for ${plan.application}/${plan.environment}`,
        parameters: tags,
      } as never);
      break;
    case "athena/workgroup": {
      const resultBucketId = requiredStringConfig(resource, "resultBucketResourceId");
      effect = AWS.Athena.WorkGroup(resource.id, {
        workgroupName: resource.physicalName,
        outputLocation: composeString("s3://", outputValue(outputs, resultBucketId, "bucketName"), "/athena-results/"),
        enforceWorkGroupConfiguration: booleanConfig(config, "enforceConfiguration") ?? true,
        publishCloudWatchMetricsEnabled: booleanConfig(config, "publishMetrics") ?? true,
        ...(numberConfig(config, "bytesScannedCutoffPerQuery") === undefined
          ? {}
          : { bytesScannedCutoffPerQuery: numberConfig(config, "bytesScannedCutoffPerQuery") }),
        tags,
      } as never);
      break;
    }
    case "typekro/composition":
      effect = materializeApplicationAwsTypeKroComposition(resource, outputs, options.typeKroCompositions, awaitedApplicationAwsTypeKroCompositions(plan).has(resource.id));
      break;
    case "eks/cluster-reference": {
      // An externally owned cluster: no Alchemy resource, only its connection.
      const attributes = {
        clusterName: requiredStringConfig(resource, "clusterName"),
        endpoint: requiredStringConfig(resource, "endpoint"),
        certificateAuthorityData: requiredStringConfig(resource, "certificateAuthorityData"),
      };
      effect = Effect.succeed({ ...attributes, connection: applicationAwsEksConnection(plan, attributes, options.awsProfile) });
      break;
    }
    case "route53/hosted-zone-reference": {
      // An externally owned hosted zone: no Alchemy resource, only its verified outputs.
      const hostedZoneId = requiredStringConfig(resource, "hostedZoneId");
      const zoneName = requiredStringConfig(resource, "zoneName");
      // typecast: applicationAwsNativeProviders merges Credentials, Region, and HttpClient into the runtime layer.
      effect = verifyExternalRoute53HostedZone(hostedZoneId, zoneName) as never;
      break;
    }
    default: {
      const platform = instantiatePlatformResource(resource, plan, outputs, tags, { idOf, idsOf, vpcId, awsProfile: options.awsProfile });
      if (!platform) {
        return Effect.fail(new Error(
          `AWS native Alchemy lowering is not implemented for ${key} (${resource.id}). `
          + "The target refuses to fall back to CloudFormation or an aggregate AWS stack resource.",
        ));
      }
      effect = platform;
      break;
    }
  }
  return withApplicationAwsNativeRemovalPolicy(effect, resource).pipe(
    Effect.map((value) => objectValue(value)),
  );
}

function normalizeDnsZoneName(value: string): string {
  return value.trim().replace(/\.+$/u, "").toLowerCase();
}

/**
 * Reads an externally owned Route 53 hosted zone via `GetHostedZone` and fails
 * closed if the zone cannot be read or its normalized DNS name does not match
 * the declared domain. Prevents granting `external-dns` permissions on a
 * broader or protected zone (for example, an apex zone ID paired with a
 * subdomain name).
 */
export function verifyExternalRoute53HostedZone(
  hostedZoneId: string,
  declaredZoneName: string,
) {
  const declaredNormalized = normalizeDnsZoneName(declaredZoneName);
  return route53.getHostedZone({ Id: hostedZoneId }).pipe(
    Effect.mapError((cause) =>
      new Error(
        `Failed to read Route 53 hosted zone ${hostedZoneId} while verifying declared domain "${declaredNormalized}": ${cause instanceof Error ? cause.message : String(cause)}`,
        { cause },
      ),
    ),
    Effect.flatMap((response) => {
      const actualName = response.HostedZone?.Name;
      if (typeof actualName !== "string" || !actualName.trim()) {
        return Effect.fail(
          new Error(
            `Route 53 hosted zone ${hostedZoneId} did not return a DNS name while verifying declared domain "${declaredNormalized}".`,
          ),
        );
      }
      const actualNormalized = normalizeDnsZoneName(actualName);
      if (actualNormalized !== declaredNormalized) {
        return Effect.fail(
          new Error(
            `Route 53 hosted zone ${hostedZoneId} has DNS name "${actualNormalized}", which does not match declared domain "${declaredNormalized}".`,
          ),
        );
      }
      return Effect.succeed({
        zoneName: declaredNormalized,
        hostedZoneId,
        hostedZoneArn: `arn:aws:route53:::hostedzone/${hostedZoneId}`,
      });
    }),
  );
}

function readDatabaseCredential(secretArn: string) {
  return secretsmanager.getSecretValue({ SecretId: secretArn }).pipe(
    Effect.map(({ SecretString }) => {
      if (!SecretString) throw new Error(`AWS database credential ${secretArn} has no SecretString.`);
      const value = JSON.parse(typeof SecretString === "string" ? SecretString : Redacted.value(SecretString)) as unknown;
      const record = objectValue(value);
      const username = stringConfig(record, "username");
      const password = stringConfig(record, "password");
      if (!username || !password) throw new Error(`AWS database credential ${secretArn} must contain username and password.`);
      return { username, password };
    }),
  );
}

function readSecretScalar(secretArn: string, key: string) {
  return secretsmanager.getSecretValue({ SecretId: secretArn }).pipe(
    Effect.map(({ SecretString }) => {
      if (!SecretString) throw new Error(`AWS secret ${secretArn} has no SecretString.`);
      const value = JSON.parse(typeof SecretString === "string" ? SecretString : Redacted.value(SecretString)) as unknown;
      const scalar = stringConfig(objectValue(value), key);
      if (!scalar) throw new Error(`AWS secret ${secretArn} must contain ${key}.`);
      return scalar;
    }),
  );
}

interface ApplicationAwsTaskDefinitionAdapterProps {
  readonly family: string;
  readonly image: string | Output.Output<string>;
  readonly containerName: string;
  readonly entryPoint?: readonly string[];
  readonly command?: readonly string[];
  readonly portMappings: readonly { readonly containerPort: number; readonly protocol?: "tcp" | "udp" }[];
  readonly environment: Readonly<Record<string, string>>;
  readonly secrets: Readonly<Record<string, string>>;
  readonly taskRoleArn?: unknown;
  readonly executionRoleArn?: unknown;
  readonly cpu: string;
  readonly memory: string;
  readonly logGroupName: string;
  readonly logRegion: string;
  readonly healthCheck?: { readonly command: readonly string[]; readonly interval: number; readonly timeout: number; readonly retries: number; readonly startPeriod: number };
  readonly mount?: { readonly fileSystemId: string; readonly accessPointId: string; readonly containerPath: string; readonly iam?: "ENABLED" | "DISABLED" };
  readonly sidecars?: readonly ecs.ContainerDefinition[];
  readonly containers?: readonly ecs.ContainerDefinition[];
  readonly volumes?: readonly ecs.Volume[];
  readonly tags: Readonly<Record<string, string>>;
}

/** Maps Archimancy' portable task shape onto Alchemy's native ECS lifecycle. */
function applicationAwsTaskDefinition(
  id: string,
  props: ApplicationAwsTaskDefinitionAdapterProps,
) {
  const container: ecs.ContainerDefinition = {
    name: props.containerName,
    image: props.image as string,
    essential: true,
    ...(props.command ? { command: [...props.command] } : {}),
    ...(props.entryPoint ? { entryPoint: [...props.entryPoint] } : {}),
    portMappings: props.portMappings.map(({ containerPort, protocol }) => ({ containerPort, protocol: protocol ?? "tcp" })),
    environment: Object.entries(props.environment).map(([name, value]) => ({ name, value })),
    secrets: Object.entries(props.secrets).map(([name, valueFrom]) => ({ name, valueFrom })),
    logConfiguration: {
      logDriver: "awslogs",
      options: {
        "awslogs-group": props.logGroupName,
        "awslogs-region": props.logRegion,
        "awslogs-stream-prefix": props.containerName,
      },
    },
    ...(props.healthCheck ? { healthCheck: { ...props.healthCheck, command: [...props.healthCheck.command] } } : {}),
    ...(props.mount ? { mountPoints: [{ sourceVolume: "data", containerPath: props.mount.containerPath, readOnly: false }] } : {}),
  };
  return AWS.ECS.TaskDefinition(id, {
    family: props.family,
    containerDefinitions: props.containers ? [...props.containers] : [container, ...(props.sidecars ?? [])],
    cpu: props.cpu,
    memory: props.memory,
    ...(props.taskRoleArn ? { taskRoleArn: props.taskRoleArn } : {}),
    ...(props.executionRoleArn ? { executionRoleArn: props.executionRoleArn } : {}),
    networkMode: "awsvpc",
    requiresCompatibilities: ["FARGATE"],
    volumes: props.volumes
      ? [...props.volumes]
      : props.mount
        ? [{
            name: "data",
            efsVolumeConfiguration: {
              fileSystemId: props.mount.fileSystemId,
              transitEncryption: "ENABLED",
              authorizationConfig: { accessPointId: props.mount.accessPointId, iam: props.mount.iam ?? "DISABLED" },
            },
          }]
        : [],
    tags: props.tags,
  } as never);
}

function materializeNativeEcsWorkload(
  resource: ApplicationAwsPlanResource,
  plan: ApplicationAwsDeploymentPlan,
  outputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
  options: ApplicationAwsNativeMaterializationOptions,
  tags: Readonly<Record<string, string>>,
) {
  return Effect.gen(function* () {
    const config = resource.configuration;
    const port = numberConfig(config, "port") ?? numberConfig(config, "apiPort") ?? 3000;
    const healthPort = numberConfig(config, "healthPort") ?? port;
    const image = nativeWorkloadImage(resource, options);
    const taskRoleResourceId = stringConfig(config, "runtimeRoleResourceId");
    const executionRoleResourceId = stringConfig(config, "executionRoleResourceId");
    const taskRoleArn = taskRoleResourceId ? outputValue(outputs, taskRoleResourceId, "roleArn") : undefined;
    const executionRoleArn = executionRoleResourceId ? outputValue(outputs, executionRoleResourceId, "roleArn") : undefined;
    const logGroupName = outputValue(outputs, "foundation.logs", "logGroupName");
    if (resource.resourceType === "celld-fleet") {
      yield* materializeCelldWorkerDeployment(resource, plan, outputs, options, {
        ...(taskRoleArn ? { taskRoleArn } : {}),
        ...(executionRoleArn ? { executionRoleArn } : {}),
        logGroupName,
        tags,
      });
    }
    const healthCheck = nativeHealthCheck(resource, healthPort);
    const efsMount = nativeEfsMount(resource, outputs);
    const task = yield* applicationAwsTaskDefinition(`${resource.id}.task-definition`, {
      family: boundedName(resource.physicalName, 255),
      image,
      containerName: nativeContainerName(resource),
      ...(resource.resourceType === "hatchet-service"
        ? {
            entryPoint: ["/bin/sh", "-ec"],
            // biome-ignore lint/suspicious/noTemplateCurlyInString: the container shell expands these environment variables.
            command: ['export DATABASE_URL="postgresql://${DATABASE_POSTGRES_USERNAME}:${DATABASE_POSTGRES_PASSWORD}@${DATABASE_POSTGRES_HOST}:${DATABASE_POSTGRES_PORT}/hatchet?sslmode=require"; exec ./hatchet-lite'],
          }
        : resource.resourceType === "celld-fleet"
          ? { command: nativeCelldCommand(resource, plan, outputs) }
        : stringArray(config.command).length > 0 ? { command: stringArray(config.command) } : {}),
      portMappings: nativeContainerPorts(resource),
      environment: nativeWorkloadEnvironment(resource, plan, outputs),
      secrets: nativeWorkloadSecrets(resource, plan, outputs),
      ...(taskRoleArn ? { taskRoleArn } : {}),
      ...(executionRoleArn ? { executionRoleArn } : {}),
      cpu: resource.resourceType === "celld-fleet" || resource.resourceType === "hatchet-service" ? "1024" : "512",
      memory: resource.resourceType === "celld-fleet" || resource.resourceType === "hatchet-service" ? "2048" : "1024",
      logGroupName,
      logRegion: plan.region,
      ...(healthCheck ? { healthCheck } : {}),
      ...(efsMount ? { mount: efsMount } : {}),
      ...(stringConfig(config, "observability") === "cloudwatch"
        ? { sidecars: [awsOtelSidecar(plan, logGroupName)] }
        : {}),
      tags,
    } as never);

    const discoveryNamespaceResourceId = stringConfig(config, "discoveryNamespaceResourceId");
    const discovery = discoveryNamespaceResourceId
      ? yield* AWS.CloudMap.Service(`${resource.id}.discovery`, {
          name: stringConfig(config, "discoveryName") ?? resource.physicalName,
          namespaceId: outputValue(outputs, discoveryNamespaceResourceId, "namespaceId"),
          dnsRecords: [{ type: "A", ttl: "10 seconds" }],
          tags,
        } as never)
      : undefined;

    let loadBalancers: readonly Readonly<Record<string, unknown>>[] | undefined;
    if (resource.resourceType === "fargate-service") {
      const loadBalancer = plan.resources.find(({ service, resourceType }) =>
        service === "elastic-load-balancing" && resourceType === "application-load-balancer");
      if (loadBalancer) {
        const target = yield* AWS.ELBv2.TargetGroup(`${resource.id}.target-group`, {
          name: boundedName(`${resource.physicalName}-tg`, 32),
          vpcId: outputValue(outputs, "foundation.network", "vpcId"),
          port,
          protocol: "HTTP",
          targetType: "ip",
          healthCheckPath: stringConfig(config, "healthPath") ?? "/-/healthz",
          matcher: { HttpCode: "200-399" },
          tags,
        } as never);
        const certificate = plan.resources.find(({ service }) => service === "acm");
        yield* AWS.ELBv2.Listener(`${resource.id}.listener`, {
          loadBalancerArn: outputValue(outputs, loadBalancer.id, "loadBalancerArn"),
          targetGroupArn: target.targetGroupArn,
          port: certificate ? 443 : 80,
          protocol: certificate ? "HTTPS" : "HTTP",
          ...(certificate ? { certificates: [outputValue(outputs, certificate.id, "certificateArn")] } : {}),
        } as never);
        const workloadSecurityGroupId = outputValue(outputs, workloadSecurityGroupResourceId(resource), "securityGroupId");
        yield* AWS.EC2.SecurityGroupRule(`${resource.id}.alb-ingress`, {
          groupId: workloadSecurityGroupId,
          type: "ingress",
          ipProtocol: "tcp",
          fromPort: port,
          toPort: port,
          referencedGroupId: outputValue(outputs, loadBalancer.id, "securityGroupId"),
          description: `Public load balancer ingress for ${resource.physicalName}`,
          tags,
        } as never);
        loadBalancers = [{
          targetGroupArn: target.targetGroupArn,
          containerName: task.containerName,
          containerPort: port,
        }];
      }
    }

    const service = yield* AWS.ECS.Service(resource.id, {
      cluster: outputValue(outputs, "foundation.compute", "clusterArn"),
      task: {
        taskDefinitionArn: task.taskDefinitionArn,
        containerName: task.containerName,
        port,
      },
      serviceName: resource.physicalName,
      desiredCount: Math.max(0, numberConfig(config, "desiredCount") ?? 1),
      vpcId: outputValue(outputs, "foundation.network", "vpcId"),
      subnets: privateSubnetIds(plan).map((id) => outputValue(outputs, id, "subnetId")),
      securityGroups: runtimeSecurityGroupIds(resource, outputs) as readonly string[],
      assignPublicIp: false,
      launchType: "FARGATE",
      ...(loadBalancers ? { loadBalancers: loadBalancers as never } : {}),
      ...(discovery ? { serviceRegistries: [{ registryArn: discovery.serviceArn }] } : {}),
      deploymentConfiguration: {
        deploymentCircuitBreaker: { enable: true, rollback: true },
        minimumHealthyPercent: resource.resourceType === "celld-fleet" ? 0 : 100,
        maximumPercent: resource.resourceType === "celld-fleet" ? 100 : 200,
      },
      ...(loadBalancers ? { healthCheckGracePeriodSeconds: 60 } : {}),
      tags,
    } as never);
    if (numberConfig(config, "autoscalingMaxCapacity") !== undefined) {
      const resourceId = mapStringInputs(
        [outputValue(outputs, "foundation.compute", "clusterName"), service.serviceName],
        ([clusterName, serviceName]) => `service/${String(clusterName)}/${String(serviceName)}`,
      );
      const target = yield* AWS.ApplicationAutoScaling.ScalableTarget(`${resource.id}.autoscaling.target`, {
        serviceNamespace: "ecs",
        resourceId,
        scalableDimension: "ecs:service:DesiredCount",
        minCapacity: Math.max(0, numberConfig(config, "autoscalingMinCapacity") ?? numberConfig(config, "desiredCount") ?? 1),
        maxCapacity: Math.max(1, numberConfig(config, "autoscalingMaxCapacity") ?? 4),
        tags,
      } as never);
      yield* AWS.ApplicationAutoScaling.ScalingPolicy(`${resource.id}.autoscaling.policy`, {
        policyName: boundedName(`${resource.physicalName}-cpu`, 256),
        serviceNamespace: target.serviceNamespace,
        resourceId: target.resourceId,
        scalableDimension: target.scalableDimension,
        targetTracking: {
          TargetValue: numberConfig(config, "autoscalingTargetCpuUtilization") ?? 60,
          PredefinedMetricSpecification: { PredefinedMetricType: "ECSServiceAverageCPUUtilization" },
        },
      } as never);
    }
    if (resource.resourceType === "hatchet-service") {
      yield* materializeHatchetWorkerToken(resource, plan, outputs, {
        serviceArn: service.serviceArn,
        ...(executionRoleArn ? { executionRoleArn } : {}),
        logGroupName,
        tags,
      });
    }
    const endpoint = stringConfig(config, "endpoint")
      ?? (discoveryNamespaceResourceId
        ? `http://${stringConfig(config, "discoveryName") ?? resource.physicalName}.${namespaceName(plan, discoveryNamespaceResourceId)}:${port}`
        : undefined);
    return {
      serviceArn: service.serviceArn,
      serviceName: service.serviceName,
      clusterArn: service.clusterArn,
      taskDefinitionArn: service.taskDefinitionArn,
      status: service.status,
      ...(endpoint ? { endpoint } : {}),
      ...(resource.resourceType === "hatchet-service" && endpoint
        ? { grpcEndpoint: endpoint.replace(/:\d+$/u, `:${numberConfig(config, "grpcPort") ?? 7077}`) }
        : {}),
    };
  });
}

function materializeCelldWorkerDeployment(
  resource: ApplicationAwsPlanResource,
  plan: ApplicationAwsDeploymentPlan,
  outputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
  options: ApplicationAwsNativeMaterializationOptions,
  context: {
    readonly taskRoleArn?: string;
    readonly executionRoleArn?: string;
    readonly logGroupName: string;
    readonly tags: Readonly<Record<string, string>>;
  },
) {
  return Effect.gen(function* () {
    const image = options.celldWorkerImageUri;
    if (!validImmutableImageInput(image)) {
      return yield* Effect.fail(new Error(`AWS celld fleet ${resource.id} requires one immutable compiler-owned Worker deployment image.`));
    }
    const stateBucket = requiredStringConfig(resource, "stateBucketResourceId");
    const authorization = requiredStringConfig(resource, "authorizationResourceId");
    const connectionSigning = requiredStringConfig(resource, "connectionSigningResourceId");
    const deployment = yield* applicationAwsTaskDefinition(`${resource.id}.worker-deployment.task-definition`, {
      family: boundedName(`${resource.physicalName}-worker-deployment`, 255),
      image,
      containerName: "celld-worker-deployment",
      portMappings: [],
      environment: {
        AWS_REGION: plan.region,
        CELLD_BUCKET: composeString("s3://", outputValue(outputs, stateBucket, "bucketName")),
        ARCHIMANCY_ACTOR_APPLICATION_ENDPOINT: requiredStringConfig(resource, "applicationEndpoint"),
        ARCHIMANCY_ACTOR_WORKER_REVISION: requiredStringConfig(resource, "workerProtocol"),
      },
      secrets: {
        ARCHIMANCY_ACTOR_AUTHORIZATION: stringInput(outputValue(outputs, authorization, "secretArn"), `${authorization}.secretArn`),
        ARCHIMANCY_ACTOR_APPLICATION_AUTHORIZATION: stringInput(outputValue(outputs, authorization, "secretArn"), `${authorization}.secretArn`),
        CELLD_VAR_ARCHIMANCY_ACTOR_CONNECTION_SIGNING_KEY: stringInput(outputValue(outputs, connectionSigning, "secretArn"), `${connectionSigning}.secretArn`),
      },
      ...(context.taskRoleArn ? { taskRoleArn: context.taskRoleArn } : {}),
      ...(context.executionRoleArn ? { executionRoleArn: context.executionRoleArn } : {}),
      cpu: "512",
      memory: "1024",
      logGroupName: context.logGroupName,
      logRegion: plan.region,
      tags: context.tags,
    } as never);
    return yield* ApplicationAwsOneShotTask(`${resource.id}.worker-deployment`, {
      clusterArn: outputValue(outputs, "foundation.compute", "clusterArn"),
      taskDefinitionArn: deployment.taskDefinitionArn,
      subnets: privateSubnetIds(plan).map((id) => outputValue(outputs, id, "subnetId")),
      securityGroupIds: runtimeSecurityGroupIds(resource, outputs) as readonly string[],
      receiptDigest: composeString(`${plan.digest}:`, image),
    });
  });
}

function materializeHatchetWorkerToken(
  resource: ApplicationAwsPlanResource,
  plan: ApplicationAwsDeploymentPlan,
  outputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
  context: {
    readonly serviceArn: unknown;
    readonly executionRoleArn?: string;
    readonly logGroupName: string;
    readonly tags: Readonly<Record<string, string>>;
  },
) {
  return Effect.gen(function* () {
    // Preserve an explicit dependency on the healthy Hatchet service before
    // the bootstrap task begins polling its shared configuration volume.
    yield* Effect.succeed(context.serviceArn);
    const image = requiredStringConfig(resource, "image");
    const filesystemId = requiredStringConfig(resource, "configFilesystemResourceId");
    const workerTokenId = requiredStringConfig(resource, "workerTokenResourceId");
    const workerTokenRoleId = requiredStringConfig(resource, "workerTokenRoleResourceId");
    const workerTokenArn = stringInput(outputValue(outputs, workerTokenId, "secretArn"), `${workerTokenId}.secretArn`);
    const workerRoleArn = outputValue(outputs, workerTokenRoleId, "roleArn");
    const logConfiguration = (prefix: string) => ({
      logDriver: "awslogs" as const,
      options: {
        "awslogs-group": context.logGroupName,
        "awslogs-region": plan.region,
        "awslogs-stream-prefix": prefix,
      },
    });
    const task = yield* applicationAwsTaskDefinition(`${resource.id}.worker-token.task-definition`, {
      family: boundedName(`${resource.physicalName}-worker-token`, 255),
      image,
      containerName: "issue-token",
      portMappings: [],
      environment: {},
      secrets: {},
      taskRoleArn: workerRoleArn,
      ...(context.executionRoleArn ? { executionRoleArn: context.executionRoleArn } : {}),
      cpu: "512",
      memory: "1024",
      logGroupName: context.logGroupName,
      logRegion: plan.region,
      containers: [
        {
          name: "issue-token",
          image,
          essential: true,
          entryPoint: ["/bin/sh", "-ec"],
          command: [`set -eu; umask 077; until token="$(./hatchet-admin token create --config /config --tenant-id ${requiredStringConfig(resource, "tenantId")} 2>/dev/null)"; do sleep 2; done; test -n "$token"; printf %s "$token" > /bootstrap/token`],
          mountPoints: [
            { sourceVolume: "hatchet-config", containerPath: "/config", readOnly: true },
            { sourceVolume: "token-output", containerPath: "/bootstrap", readOnly: false },
          ],
          logConfiguration: logConfiguration("hatchet-token-issuer"),
        },
        {
          name: "publish-token",
          image: "public.ecr.aws/aws-cli/aws-cli@sha256:cd2b1ed9b2181b2b8341f6584ec019b117cc13d3ec142a244d8908e1bb8ea487",
          essential: true,
          entryPoint: ["/bin/sh", "-ec"],
          command: ['test -s /bootstrap/token; aws secretsmanager put-secret-value --secret-id "$WORKER_TOKEN_SECRET_ARN" --secret-string file:///bootstrap/token >/dev/null'],
          dependsOn: [{ containerName: "issue-token", condition: "SUCCESS" }],
          environment: [{ name: "AWS_REGION", value: plan.region }, { name: "WORKER_TOKEN_SECRET_ARN", value: workerTokenArn as string }],
          mountPoints: [{ sourceVolume: "token-output", containerPath: "/bootstrap", readOnly: true }],
          logConfiguration: logConfiguration("hatchet-token-publisher"),
        },
      ],
      volumes: [
        {
          name: "hatchet-config",
          efsVolumeConfiguration: {
            fileSystemId: outputValue(outputs, filesystemId, "fileSystemId"),
            transitEncryption: "ENABLED",
            authorizationConfig: { accessPointId: outputValue(outputs, filesystemId, "accessPointId"), iam: "DISABLED" },
          },
        },
        { name: "token-output" },
      ],
      tags: context.tags,
    });
    return yield* ApplicationAwsOneShotTask(`${resource.id}.worker-token`, {
      clusterArn: outputValue(outputs, "foundation.compute", "clusterArn"),
      taskDefinitionArn: task.taskDefinitionArn,
      subnets: privateSubnetIds(plan).map((id) => outputValue(outputs, id, "subnetId")),
      securityGroupIds: runtimeSecurityGroupIds(resource, outputs) as readonly string[],
      receiptDigest: composeString(`${plan.digest}:`, workerTokenArn),
    });
  });
}

function nativeWorkloadImage(
  resource: ApplicationAwsPlanResource,
  options: ApplicationAwsNativeMaterializationOptions,
): string | Output.Output<string> {
  const configured = stringConfig(resource.configuration, "image");
  const artifactId = stringConfig(resource.configuration, "artifactId");
  const image = resource.resourceType === "fargate-service"
    ? options.imageUri
    : artifactId
      ? options.artifactImageUris?.[artifactId]
      : configured;
  if (!validImmutableImageInput(image)) {
    throw new Error(`AWS workload ${resource.id} requires one immutable OCI image URI.`);
  }
  return image as string | Output.Output<string>;
}

function nativeContainerName(resource: ApplicationAwsPlanResource): string {
  if (resource.resourceType === "celld-fleet") return "celld";
  if (resource.resourceType === "hatchet-service") return "hatchet";
  if (resource.resourceType === "fargate-service") return "application";
  return "runtime";
}

function nativeContainerPorts(resource: ApplicationAwsPlanResource): readonly { readonly containerPort: number; readonly protocol: "tcp" }[] {
  const config = resource.configuration;
  const ports = resource.resourceType === "hatchet-service"
    ? [numberConfig(config, "apiPort") ?? 8888, numberConfig(config, "grpcPort") ?? 7077]
    : resource.resourceType === "celld-fleet"
      ? [numberConfig(config, "port") ?? 8080, numberConfig(config, "peerPort") ?? 8081]
      : [numberConfig(config, "port")].filter((value): value is number => value !== undefined);
  return [...new Set(ports)].map((containerPort) => ({ containerPort, protocol: "tcp" as const }));
}

function nativeHealthCheck(resource: ApplicationAwsPlanResource, port: number) {
  if (resource.resourceType === "fargate-worker") return undefined;
  const path = stringConfig(resource.configuration, "healthPath")
    ?? (resource.resourceType === "celld-fleet" ? "/healthz" : undefined);
  if (!path) return undefined;
  return {
    command: ["CMD-SHELL", `wget -q -O - http://127.0.0.1:${port}${path} >/dev/null || exit 1`],
    interval: 10,
    timeout: 5,
    retries: 6,
    startPeriod: 30,
  };
}

function nativeEfsMount(
  resource: ApplicationAwsPlanResource,
  outputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
) {
  const id = stringConfig(resource.configuration, "configFilesystemResourceId");
  if (!id) return undefined;
  return {
    fileSystemId: outputValue(outputs, id, "fileSystemId") as string,
    accessPointId: outputValue(outputs, id, "accessPointId") as string,
    containerPath: "/config",
  };
}

function nativeWorkloadEnvironment(
  resource: ApplicationAwsPlanResource,
  plan: ApplicationAwsDeploymentPlan,
  outputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
): Readonly<Record<string, unknown>> {
  const config = resource.configuration;
  const environment: Record<string, unknown> = {
    ARCHIMANCY_DEPLOYMENT_TARGET: "aws",
    ARCHIMANCY_APPLICATION_NAME: plan.application,
    ARCHIMANCY_DEPLOYMENT_ID: plan.environment,
    ARCHIMANCY_ENVIRONMENT_ID: plan.environment,
    // @environment forwards AWS_REGION: the region of the deployment plan, from `--region` or the person's AWS_REGION.
    AWS_REGION: plan.region,
  };
  for (const entry of arrayObjects(config.callableProviderEnvironment)) {
    const name = stringConfig(entry, "name");
    const value = stringConfig(entry, "value");
    if (name && value !== undefined) environment[name] = value;
  }
  if (stringConfig(config, "eventTransport") === "kinesis") {
    environment.ARCHIMANCY_EVENT_TRANSPORT = "kinesis";
    environment.ARCHIMANCY_KINESIS_STREAM = stringInput(outputValue(outputs, requiredStringConfig(resource, "eventStreamResourceId"), "streamName"), "event stream name");
    environment.ARCHIMANCY_KINESIS_CHECKPOINT_TABLE = stringInput(outputValue(outputs, requiredStringConfig(resource, "checkpointTableResourceId"), "tableName"), "checkpoint table name");
    environment.ARCHIMANCY_KINESIS_CONSUMER = stringConfig(config, "consumer") ?? resource.id;
    environment.ARCHIMANCY_PROCESSOR_CONCURRENCY = String(numberConfig(config, "processorConcurrency") ?? 1);
  }
  const bindings = runtimeBindingsForWorkload(plan, resource);
  if (bindings.length > 0) environment.NODE_OPTIONS = "--import=@archimancy/runtime-aws/bootstrap";
  for (const [index, binding] of bindings.entries()) {
    const host = outputValue(outputs, binding.resourceId, "endpointAddress");
    const port = outputValue(outputs, binding.resourceId, "endpointPort");
    environment[`ARCHIMANCY_AWS_RUNTIME_BINDING_${index}`] = mapStringInputs([host, port], ([resolvedHost, resolvedPort]) => JSON.stringify({
      kind: "postgresUrl",
      environmentName: binding.environmentName,
      database: binding.database,
      host: resolvedHost,
      port: resolvedPort,
      secretEnvironmentName: runtimeBindingSecretEnvironmentName(index),
    }));
  }
  for (const entry of arrayObjects(config.runtimeEndpointBindings)) {
    const name = stringConfig(entry, "environmentName");
    const resourceId = stringConfig(entry, "resourceId");
    if (name && resourceId) environment[name] = stringInput(outputValue(outputs, resourceId, "endpoint"), `${resourceId}.endpoint`);
  }
  if (stringConfig(config, "observability") === "cloudwatch") {
    environment.OTEL_SERVICE_NAME = plan.application;
    environment.OTEL_RESOURCE_ATTRIBUTES = `deployment.environment.name=${plan.environment},service.namespace=archimancy`;
    environment.OTEL_EXPORTER_OTLP_ENDPOINT = "http://127.0.0.1:4318";
  }
  for (const binding of arrayObjects(config.objectStorageBindings)) {
    const purpose = stringConfig(binding, "purpose");
    const resourceId = stringConfig(binding, "resourceId");
    if (!resourceId || (purpose !== "task" && purpose !== "rebuild")) continue;
    const prefix = purpose === "task" ? "ARCHIMANCY_TASK_OBJECT" : "ARCHIMANCY_REBUILD_OBJECT";
    environment[`${prefix}_BUCKET`] = stringInput(outputValue(outputs, resourceId, "bucketName"), `${resourceId}.bucketName`);
    environment[`${prefix}_REGION`] = plan.region;
    environment[`${prefix}_PREFIX`] = "";
    environment[`${prefix}_FORCE_PATH_STYLE`] = "false";
  }
  const lakehouseResourceIds = new Set(stringArrayConfig(config, "lakehouseResourceIds"));
  if (lakehouseResourceIds.size > 0) {
    const datasets = plan.resources
      .filter(({ id, service, resourceType }) =>
        lakehouseResourceIds.has(id) && service === "s3" && resourceType === "lakehouse-dataset")
      .sort((left, right) => left.id.localeCompare(right.id));
    const queries = plan.resources
      .filter(({ id, service, resourceType }) =>
        lakehouseResourceIds.has(id) && service === "athena" && resourceType === "workgroup")
      .sort((left, right) => left.id.localeCompare(right.id));
    const resolvedInputs: unknown[] = [];
    for (const dataset of datasets) {
      const catalogResourceId = requiredStringConfig(dataset, "catalogResourceId");
      if (!lakehouseResourceIds.has(catalogResourceId)) {
        throw new Error(`AWS lakehouse dataset ${dataset.id} requires catalog ${catalogResourceId}, but that catalog is not in the workload's exact binding set.`);
      }
      resolvedInputs.push(
        outputValue(outputs, dataset.id, "bucketName"),
        outputValue(outputs, catalogResourceId, "databaseName"),
      );
    }
    for (const query of queries) resolvedInputs.push(outputValue(outputs, query.id, "workgroupName"));
    environment.ARCHIMANCY_AWS_LAKEHOUSE_BINDINGS = mapStringInputs(resolvedInputs, (resolved) => {
      let offset = 0;
      return JSON.stringify({
        datasets: Object.fromEntries(datasets.map((dataset) => {
          const qualification = stringConfig(dataset.configuration, "qualification") ?? dataset.semanticNodeId ?? dataset.id;
          const bucket = String(resolved[offset++]);
          const catalogDatabase = String(resolved[offset++]);
          return [qualification, {
            bucket,
            prefix: stringConfig(dataset.configuration, "prefix") ?? "lakehouse",
            region: stringConfig(dataset.configuration, "region") ?? plan.region,
            catalogDatabase,
            forceDeleteUnretainedData: booleanConfig(dataset.configuration, "forceDeleteUnretainedData") === true,
          }];
        })),
        queries: Object.fromEntries(queries.map((query) => {
          const qualification = stringConfig(query.configuration, "qualification") ?? query.semanticNodeId ?? query.id;
          return [qualification, {
            workgroup: String(resolved[offset++]),
            region: stringConfig(query.configuration, "region") ?? plan.region,
          }];
        })),
      });
    });
  }
  if (resource.resourceType === "hatchet-service") {
    const databaseId = requiredStringConfig(resource, "databaseResourceId");
    const discoveryNamespaceId = requiredStringConfig(resource, "discoveryNamespaceResourceId");
    const host = `${requiredStringConfig(resource, "discoveryName")}.${namespaceName(plan, discoveryNamespaceId)}`;
    environment.DATABASE_POSTGRES_HOST = stringInput(outputValue(outputs, databaseId, "endpointAddress"), `${databaseId}.endpointAddress`);
    environment.DATABASE_POSTGRES_PORT = stringInput(outputValue(outputs, databaseId, "endpointPort"), `${databaseId}.endpointPort`);
    environment.DATABASE_POSTGRES_SSL_MODE = "require";
    environment.SERVER_AUTH_COOKIE_DOMAIN = host;
    environment.SERVER_AUTH_COOKIE_INSECURE = "t";
    environment.SERVER_AUTH_SET_EMAIL_VERIFIED = "t";
    environment.SERVER_GRPC_BIND_ADDRESS = "0.0.0.0";
    environment.SERVER_GRPC_INSECURE = "t";
    environment.SERVER_GRPC_BROADCAST_ADDRESS = `${host}:${numberConfig(config, "grpcPort") ?? 7077}`;
    environment.SERVER_GRPC_PORT = String(numberConfig(config, "grpcPort") ?? 7077);
    environment.SERVER_INTERNAL_CLIENT_INTERNAL_GRPC_BROADCAST_ADDRESS = `127.0.0.1:${numberConfig(config, "grpcPort") ?? 7077}`;
    environment.SERVER_MSGQUEUE_KIND = "postgres";
    environment.SERVER_URL = `http://${host}:${numberConfig(config, "apiPort") ?? 8888}`;
  }
  if (resource.resourceType === "celld-fleet") {
    environment.CELLD_WATCH = "/tmp/celld";
    const applicationEndpoint = stringConfig(config, "applicationEndpoint");
    if (applicationEndpoint) environment.CELLD_VAR_ARCHIMANCY_ACTOR_APPLICATION_ENDPOINT = applicationEndpoint;
  }
  if (booleanConfig(config, "finiteJobController") === true) {
    const subnetIds = stringArrayConfig(config, "jobPrivateSubnetResourceIds").map((id) =>
      outputValue(outputs, id, "subnetId"));
    if (subnetIds.length === 0) throw new Error(`AWS finite Job controller ${resource.id} requires private subnets.`);
    const securityGroupIds = stringArrayConfig(config, "jobSecurityGroupResourceIds").map((id) =>
      outputValue(outputs, id, "groupId"));
    environment.ARCHIMANCY_AWS_JOB_CONTAINER = nativeContainerName(resource);
    environment.ARCHIMANCY_AWS_JOB_SUBNETS = mapStringInputs(subnetIds, (values) => JSON.stringify(values));
    if (securityGroupIds.length > 0) {
      environment.ARCHIMANCY_AWS_JOB_SECURITY_GROUPS = mapStringInputs(securityGroupIds, (values) => JSON.stringify(values));
    }
  }
  return environment;
}

/** @internal Pure regression seam for portable-plan environment projection. */
export function applicationAwsNativeWorkloadEnvironmentForTest(
  resource: ApplicationAwsPlanResource,
  plan: ApplicationAwsDeploymentPlan,
  outputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
): Readonly<Record<string, unknown>> {
  return nativeWorkloadEnvironment(resource, plan, outputs);
}

function nativeWorkloadSecrets(
  resource: ApplicationAwsPlanResource,
  plan: ApplicationAwsDeploymentPlan,
  outputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
): Readonly<Record<string, unknown>> {
  const config = resource.configuration;
  const secrets: Record<string, unknown> = {};
  for (const [index, binding] of runtimeBindingsForWorkload(plan, resource).entries()) {
    secrets[runtimeBindingSecretEnvironmentName(index)] = stringInput(outputValue(outputs, binding.resourceId, "masterUserSecretArn"), `${binding.resourceId}.masterUserSecretArn`);
  }
  for (const entry of arrayObjects(config.callableProviderSecretEnvironment)) {
    const name = stringConfig(entry, "name");
    const resourceId = stringConfig(entry, "resourceId");
    const key = stringConfig(entry, "key");
    if (name && resourceId) {
      const arn = stringInput(outputValue(outputs, resourceId, "secretArn"), `${resourceId}.secretArn`);
      secrets[name] = key ? composeString("", arn, `:${key}::`) : arn;
    }
  }
  if (resource.resourceType === "hatchet-service") {
    const credentials = requiredStringConfig(resource, "credentialsResourceId");
    const arn = stringInput(outputValue(outputs, credentials, "secretArn"), `${credentials}.secretArn`);
    secrets.DATABASE_POSTGRES_USERNAME = composeString("", arn, ":username::");
    secrets.DATABASE_POSTGRES_PASSWORD = composeString("", arn, ":password::");
  }
  if (resource.resourceType === "celld-fleet") {
    const authorization = requiredStringConfig(resource, "authorizationResourceId");
    const connectionSigning = requiredStringConfig(resource, "connectionSigningResourceId");
    const authorizationArn = stringInput(outputValue(outputs, authorization, "secretArn"), `${authorization}.secretArn`);
    secrets.CELLD_VAR_ARCHIMANCY_ACTOR_AUTHORIZATION = authorizationArn;
    secrets.CELLD_VAR_ARCHIMANCY_ACTOR_APPLICATION_AUTHORIZATION = authorizationArn;
    secrets.CELLD_VAR_ARCHIMANCY_ACTOR_CONNECTION_SIGNING_KEY = stringInput(outputValue(outputs, connectionSigning, "secretArn"), `${connectionSigning}.secretArn`);
  }
  const workerTokenId = stringConfig(config, "workerTokenResourceId");
  if (workerTokenId) secrets.HATCHET_CLIENT_TOKEN = stringInput(outputValue(outputs, workerTokenId, "secretArn"), `${workerTokenId}.secretArn`);
  return secrets;
}

function awsOtelSidecar(plan: ApplicationAwsDeploymentPlan, logGroupName: unknown) {
  return {
    name: "aws-otel-collector",
    image: "public.ecr.aws/aws-observability/aws-otel-collector@sha256:d053740297b1c25525e1ee3fffbba33e4acf0115ffbc21feb68d16e9d220b9b8",
    essential: false,
    command: ["--config=/etc/ecs/ecs-default-config.yaml"],
    portMappings: [{ containerPort: 4317, protocol: "tcp" as const }, { containerPort: 4318, protocol: "tcp" as const }],
    environment: [{ name: "AWS_REGION", value: plan.region }, { name: "AOT_CONFIG_CONTENT", value: "" }],
    logConfiguration: {
      logDriver: "awslogs" as const,
      options: { "awslogs-group": logGroupName, "awslogs-region": plan.region, "awslogs-stream-prefix": "otel-collector" },
    },
    healthCheck: {
      command: ["CMD-SHELL", "wget -q -O - http://127.0.0.1:13133/ >/dev/null || exit 1"],
      interval: 10,
      timeout: 5,
      retries: 6,
      startPeriod: 20,
    },
  };
}

function nativeCelldCommand(
  resource: ApplicationAwsPlanResource,
  plan: ApplicationAwsDeploymentPlan,
  outputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
): readonly unknown[] {
  const config = resource.configuration;
  const stateBucket = requiredStringConfig(resource, "stateBucketResourceId");
  const discoveryName = stringConfig(config, "discoveryName") ?? resource.physicalName;
  const namespace = namespaceName(plan, requiredStringConfig(resource, "discoveryNamespaceResourceId"));
  const port = numberConfig(config, "port") ?? 8080;
  const peerPort = numberConfig(config, "peerPort") ?? 8081;
  return [
    "--bucket", composeString("s3://", outputValue(outputs, stateBucket, "bucketName")),
    "--region", plan.region,
    "--listen", `0.0.0.0:${port}`,
    "--internal-listen", `0.0.0.0:${peerPort}`,
    "--advertise", `${discoveryName}.${namespace}:${peerPort}`,
  ];
}

function runtimeBindingsForWorkload(
  plan: ApplicationAwsDeploymentPlan,
  resource: ApplicationAwsPlanResource,
) {
  const names = new Set(stringArray(resource.configuration.runtimeBindingEnvironmentNames));
  return plan.runtimeBindings.filter(({ environmentName }) => names.has(environmentName));
}

function runtimeBindingSecretEnvironmentName(index: number): string {
  return `ARCHIMANCY_AWS_RUNTIME_BINDING_SECRET_${index}`;
}

function namespaceName(plan: ApplicationAwsDeploymentPlan, resourceId: string): string {
  const resource = plan.resources.find(({ id }) => id === resourceId);
  if (!resource) throw new Error(`AWS discovery namespace ${resourceId} is absent.`);
  return requiredStringConfig(resource, "namespaceName");
}

function arrayObjects(value: unknown): readonly Readonly<Record<string, unknown>>[] {
  return Array.isArray(value) ? value.map(objectValue) : [];
}

function secretProps(
  resource: ApplicationAwsPlanResource,
  options: ApplicationAwsNativeMaterializationOptions,
  tags: Readonly<Record<string, string>>,
): Readonly<Record<string, unknown>> {
  const config = resource.configuration;
  const environmentEntries = arrayObjects(config.environmentEntries);
  if (environmentEntries.length > 0) {
    const payload = Object.fromEntries(environmentEntries.map((entry) => {
      const secretField = stringConfig(entry, "secretField");
      const environmentReference = stringConfig(entry, "environmentReference");
      if (!secretField || !environmentReference) {
        throw new Error(`AWS Secret ${resource.id} contains an invalid deployment-environment entry.`);
      }
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(environmentReference)) {
        throw new Error(`AWS Secret ${resource.id} environment reference ${JSON.stringify(environmentReference)} is invalid.`);
      }
      const value = options.environment?.[environmentReference] ?? process.env[environmentReference];
      if (!value) throw new Error(`AWS Secret ${resource.id} requires environment variable ${environmentReference}.`);
      return [secretField, value];
    }));
    return { name: resource.physicalName, secretString: Redacted.make(JSON.stringify(payload)), tags };
  }
  const environmentKeys = objectValue(config.environmentKeys);
  if (Object.keys(environmentKeys).length > 0) {
    const payload = Object.fromEntries(Object.entries(environmentKeys).map(([secretKey, environmentName]) => {
      if (typeof environmentName !== "string") throw new Error(`AWS Secret ${resource.id} environment mapping ${secretKey} is invalid.`);
      const value = options.environment?.[environmentName] ?? process.env[environmentName];
      if (!value) throw new Error(`AWS Secret ${resource.id} requires environment variable ${environmentName}.`);
      return [secretKey, value];
    }));
    return { name: resource.physicalName, secretString: Redacted.make(JSON.stringify(payload)), tags };
  }
  const username = stringConfig(config, "username");
  const clientId = stringConfig(config, "clientId");
  return {
    name: resource.physicalName,
    generateSecretString: {
      secretStringTemplate: JSON.stringify(username ? { username } : clientId ? { CLIENT_ID: clientId } : {}),
      generateStringKey: username ? "password" : stringConfig(config, "generatedKey") ?? "value",
      PasswordLength: numberConfig(config, "passwordLength") ?? 48,
      ExcludePunctuation: booleanConfig(config, "urlSafe") ?? true,
    },
    tags,
  };
}

function dynamoTableProps(resource: ApplicationAwsPlanResource, tags: Readonly<Record<string, string>>): Readonly<Record<string, unknown>> {
  const config = resource.configuration;
  const partitionKey = stringConfig(config, "partitionKey") ?? "pk";
  const sortKey = stringConfig(config, "sortKey");
  return {
    tableName: resource.physicalName,
    partitionKey,
    ...(sortKey ? { sortKey } : {}),
    attributes: { [partitionKey]: "S", ...(sortKey ? { [sortKey]: "S" } : {}) },
    billingMode: "PAY_PER_REQUEST",
    pointInTimeRecoverySpecification: { PointInTimeRecoveryEnabled: booleanConfig(config, "pointInTimeRecovery") ?? true },
    ...(stringConfig(config, "ttlAttribute") ? { timeToLiveSpecification: { AttributeName: stringConfig(config, "ttlAttribute"), Enabled: true } } : {}),
    tags,
  };
}

function iamRoleProps(
  resource: ApplicationAwsPlanResource,
  tags: Readonly<Record<string, string>>,
  outputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
): Readonly<Record<string, unknown>> {
  const config = resource.configuration;
  const service = stringConfig(config, "assumeService") ?? "ecs-tasks.amazonaws.com";
  // Roles assumed by another role (for example a controller assuming a
  // per-tenant reader) name those principals instead of a service.
  const principalArns = stringArrayConfig(config, "assumePrincipalArns").map((value) => resolvePlannedOutputReference(value, outputs));
  const principal = principalArns.length > 0 ? { AWS: [...principalArns] } : { Service: service };
  const assumeActions = stringArrayConfig(config, "assumeActions");
  const assumeConditions = objectValue(config.assumeConditions);
  const managedPolicyArns = stringArrayConfig(config, "managedPolicyArns");
  const permissionsBoundary = stringConfig(config, "permissionsBoundary");
  const statements = Array.isArray(config.statements) ? config.statements.map((candidate) => {
    const statement = objectValue(candidate);
    return {
      Effect: stringConfig(statement, "effect") ?? "Allow",
      Action: stringArray(statement.actions),
      Resource: stringArray(statement.resources).map((value) => resolvePlannedOutputReference(value, outputs)),
      ...(objectValue(statement.conditions) && Object.keys(objectValue(statement.conditions)).length > 0
        ? { Condition: statement.conditions }
        : {}),
    };
  }) : [];
  return {
    roleName: resource.physicalName,
    assumeRolePolicyDocument: {
      Version: "2012-10-17",
      Statement: [{
        Effect: "Allow",
        Principal: principal,
        Action: assumeActions.length > 0 ? [...assumeActions] : ["sts:AssumeRole"],
        ...(Object.keys(assumeConditions).length > 0 ? { Condition: assumeConditions } : {}),
      }],
    },
    ...(managedPolicyArns.length > 0 ? { managedPolicyArns: [...managedPolicyArns] } : {}),
    ...(permissionsBoundary ? { permissionsBoundary } : {}),
    ...(statements.length > 0 ? { inlinePolicies: { ArchimancyRuntime: { Version: "2012-10-17", Statement: statements } } } : {}),
    tags,
  };
}

function resolvePlannedOutputReference(
  value: string,
  outputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
): unknown {
  if (!value.startsWith("output://")) return value;
  const separator = value.lastIndexOf("/");
  if (separator <= "output://".length || separator === value.length - 1) {
    throw new Error(`AWS IAM output reference ${value} is malformed.`);
  }
  return outputValue(outputs, value.slice("output://".length, separator), value.slice(separator + 1));
}

function scheduleProps(resource: ApplicationAwsPlanResource, outputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>): Readonly<Record<string, unknown>> {
  const config = resource.configuration;
  const queue = requiredStringConfig(resource, "targetQueue");
  const role = outputValue(outputs, "scheduler.execution-role", "roleArn");
  return {
    name: resource.physicalName,
    groupName: outputValue(outputs, "scheduler.group", "groupName"),
    scheduleExpression: requiredStringConfig(resource, "expression"),
    scheduleExpressionTimezone: stringConfig(config, "timezone"),
    flexibleTimeWindow: { Mode: "OFF" },
    target: {
      Arn: outputValue(outputs, queue, "queueArn"),
      RoleArn: role,
      Input: JSON.stringify({ scheduleId: requiredStringConfig(resource, "definitionId") }),
      RetryPolicy: {
        MaximumEventAgeInSeconds: numberConfig(config, "maximumEventAgeSeconds"),
        MaximumRetryAttempts: numberConfig(config, "maximumRetryAttempts"),
      },
    },
  };
}

function securityGroupRules(
  value: unknown,
  outputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
  direction: "ingress" | "egress",
): readonly Readonly<Record<string, unknown>>[] {
  if (!Array.isArray(value)) return [];
  return value.map((candidate) => {
    const rule = objectValue(candidate);
    const protocol = stringConfig(rule, "protocol") ?? "-1";
    const port = numberConfig(rule, "port");
    const groupResourceId = stringConfig(rule, direction === "ingress" ? "sourceSecurityGroupResourceId" : "targetSecurityGroupResourceId");
    const literalGroupId = stringConfig(rule, direction === "ingress" ? "sourceSecurityGroupId" : "targetSecurityGroupId");
    const prefixListResourceId = rule.kind === "prefixList" ? stringConfig(rule, "targetResourceId") : undefined;
    const description = stringConfig(rule, "description");
    return {
      ipProtocol: protocol,
      ...(port === undefined ? {} : { fromPort: port, toPort: port }),
      ...(groupResourceId
        ? { referencedGroupId: outputValue(outputs, groupResourceId, "securityGroupId") }
        : literalGroupId ? { referencedGroupId: literalGroupId } : {}),
      ...(prefixListResourceId
        ? { prefixListId: outputValue(outputs, prefixListResourceId, "prefixListId") }
        : stringConfig(rule, "prefixListId") ? { prefixListId: stringConfig(rule, "prefixListId") } : {}),
      ...(stringConfig(rule, "cidr") ? { cidrIpv4: stringConfig(rule, "cidr") } : {}),
      ...(description ? { description } : {}),
    };
  });
}

function runtimeSecurityGroupIds(resource: ApplicationAwsPlanResource, outputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>): readonly unknown[] {
  return [outputValue(outputs, workloadSecurityGroupResourceId(resource), "securityGroupId")];
}

function workloadSecurityGroupResourceId(resource: ApplicationAwsPlanResource): string {
  return stringConfig(resource.configuration, "runtimeAccessSecurityGroupResourceId") ?? "foundation.security-group.application";
}

function selectPlanOutputs(
  resource: ApplicationAwsPlanResource,
  native: Readonly<Record<string, unknown>>,
): Readonly<Record<string, unknown>> {
  const aliases: Readonly<Record<string, string>> = {
    securityGroupId: "groupId",
    endpoint: "endpointAddress",
    port: "endpointPort",
    secretArn: "masterUserSecretArn",
    zoneId: "canonicalHostedZoneId",
    groupArn: "scheduleGroupArn",
    groupName: "scheduleGroupName",
    fqdn: "name",
  };
  return Object.fromEntries(resource.outputs.flatMap(({ name }) => {
    const value = native[name] ?? native[aliases[name] ?? ""];
    return value === undefined ? [] : [[name, value] as const];
  }));
}

function outputValue(
  outputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
  resourceId: string,
  name: string,
): never {
  const resource = outputs[resourceId];
  if (!resource) throw new Error(`AWS native resource ${resourceId} must be materialized before ${name} can be referenced.`);
  const aliases: Readonly<Record<string, string>> = { securityGroupId: "groupId", zoneId: "canonicalHostedZoneId", groupName: "scheduleGroupName" };
  const alias = aliases[name];
  // An Alchemy resource answers every property name with an Output, so a
  // plan name it lacks (securityGroupId) never reads as undefined: read the
  // provider's attribute (groupId) directly. Plain output records keep theirs.
  const alchemyResource = typeof Reflect.get(resource, "Type") === "string";
  const value = alchemyResource && alias ? resource[alias] : resource[name] ?? resource[alias ?? ""];
  if (value === undefined) throw new Error(`AWS native resource ${resourceId} does not expose ${name}.`);
  return value as never;
}

function stringInput(value: unknown, label: string): string | Output.Output<string> {
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  if (Output.isOutput(value)) return Output.map(value, (resolved) => String(resolved));
  throw new Error(`AWS native Alchemy graph expected ${label} to resolve to a scalar string.`);
}

function composeString(prefix: string, value: unknown, suffix = ""): string | Output.Output<string> {
  const input = stringInput(value, "a composed resource output");
  return Output.isOutput(input)
    ? Output.map(input, (resolved) => `${prefix}${resolved}${suffix}`)
    : `${prefix}${input}${suffix}`;
}

function mapStringInputs(
  values: readonly unknown[],
  project: (resolved: readonly unknown[]) => string,
): string | Output.Output<string> {
  if (!values.some(Output.isOutput)) return project(values);
  const inputs = values.map((value) => Output.asOutput(value));
  return Output.map(
    Output.all(...inputs) as Output.Output<readonly unknown[]>,
    project,
  );
}

function validImmutableImageInput(value: unknown): boolean {
  return Output.isOutput(value)
    || (typeof value === "string" && /^[^\s@]+@sha256:[a-f0-9]{64}$/u.test(value));
}

function dependencyMap(plan: ApplicationAwsDeploymentPlan): ReadonlyMap<string, readonly string[]> {
  const dependencies = new Map<string, Set<string>>();
  for (const { from, to } of plan.edges) {
    const current = dependencies.get(to) ?? new Set<string>();
    current.add(from);
    dependencies.set(to, current);
  }
  return new Map([...dependencies].map(([id, values]) => [id, [...values].sort()]));
}

function topologicalPlanResources(plan: ApplicationAwsDeploymentPlan): readonly ApplicationAwsPlanResource[] {
  const byId = new Map(plan.resources.map((resource) => [resource.id, resource]));
  const dependencies = dependencyMap(plan);
  const remaining = new Set(byId.keys());
  const ordered: ApplicationAwsPlanResource[] = [];
  while (remaining.size > 0) {
    const ready = [...remaining]
      .filter((id) => (dependencies.get(id) ?? []).every((dependency) => !remaining.has(dependency)))
      .sort();
    if (ready.length === 0) throw new Error(`AWS plan contains a dependency cycle among ${[...remaining].sort().join(", ")}.`);
    for (const id of ready) {
      const resource = byId.get(id);
      if (!resource) throw new Error(`AWS plan topology lost resource ${id}.`);
      ordered.push(resource);
      remaining.delete(id);
    }
  }
  return ordered;
}

function applicationTags(
  plan: ApplicationAwsDeploymentPlan,
  resource: ApplicationAwsPlanResource,
  additional: Readonly<Record<string, string>> | undefined,
): Readonly<Record<string, string>> {
  const declared = objectValue(resource.configuration.tags);
  return {
    ...additional,
    // Declared tags (for example discovery tags) never override framework ownership tags.
    ...Object.fromEntries(Object.entries(declared).filter((entry): entry is [string, string] => typeof entry[1] === "string")),
    "archimancy.com/application": plan.application,
    "archimancy.com/environment": plan.environment,
    "archimancy.com/resource-id": resource.id,
    "archimancy.com/plan-digest": plan.digest,
  };
}

/**
 * A launch template's tags: the resource's tags without the plan digest.
 * Alchemy's launch template reconcile refuses a template whose tags do not
 * include every desired tag (its ownership check), so a tag that changes with
 * every plan would make each re-apply after a plan change fail. The group's
 * launch template digest tag already says when the content changed.
 */
export function applicationLaunchTemplateTags(tags: Readonly<Record<string, string>>): Readonly<Record<string, string>> {
  return Object.fromEntries(Object.entries(tags).filter(([key]) => key !== "archimancy.com/plan-digest"));
}

function privateSubnetIds(plan: ApplicationAwsDeploymentPlan): readonly string[] {
  return plan.resources.filter(({ id }) => id.startsWith("foundation.subnet.private.")).map(({ id }) => id).sort();
}

function publicSubnetIds(plan: ApplicationAwsDeploymentPlan): readonly string[] {
  return plan.resources.filter(({ id }) => id.startsWith("foundation.subnet.public.")).map(({ id }) => id).sort();
}

function planKind(resource: ApplicationAwsPlanResource): string {
  return `${resource.service}/${resource.resourceType}`;
}

function nativeEcsWorkload(resource: ApplicationAwsPlanResource): boolean {
  return resource.service === "ecs" && [
    "celld-fleet",
    "hatchet-service",
    "fargate-service",
    "fargate-runtime-service",
    "fargate-worker",
  ].includes(resource.resourceType);
}

function requiredStringConfig(resource: ApplicationAwsPlanResource, key: string): string {
  const value = stringConfig(resource.configuration, key);
  if (!value) throw new Error(`AWS resource ${resource.id} requires configuration.${key}.`);
  return value;
}

function stringConfig(value: Readonly<Record<string, unknown>> | undefined, key: string): string | undefined {
  const candidate = value?.[key];
  return typeof candidate === "string" && candidate.length > 0 ? candidate : undefined;
}

function stringArrayConfig(value: Readonly<Record<string, unknown>> | undefined, key: string): readonly string[] {
  const candidate = value?.[key];
  return Array.isArray(candidate) && candidate.every((entry) => typeof entry === "string" && entry.length > 0)
    ? candidate
    : [];
}

function numberConfig(value: Readonly<Record<string, unknown>> | undefined, key: string): number | undefined {
  const candidate = value?.[key];
  return typeof candidate === "number" && Number.isFinite(candidate) ? candidate : undefined;
}

function durationSecondsConfig(
  value: Readonly<Record<string, unknown>> | undefined,
  key: string,
): `${number} seconds` | undefined {
  const seconds = numberConfig(value, key);
  return seconds === undefined ? undefined : `${seconds} seconds`;
}

function booleanConfig(value: Readonly<Record<string, unknown>> | undefined, key: string): boolean | undefined {
  const candidate = value?.[key];
  return typeof candidate === "boolean" ? candidate : undefined;
}

function objectValue(value: unknown): Readonly<Record<string, unknown>> {
  if (!value || (typeof value !== "object" && typeof value !== "function") || Array.isArray(value)) return {};
  return value as Readonly<Record<string, unknown>>;
}

function stringArray(value: unknown): readonly string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function firstHostedZoneId(config: DeploymentJsonObject): string | undefined {
  const options = config.domainValidationOptions;
  if (!Array.isArray(options)) return undefined;
  return stringConfig(objectValue(options[0]), "hostedZoneId");
}

function boundedName(value: string, limit: number): string {
  return value.length <= limit ? value : value.slice(0, limit);
}

function optionalRedacted(value: string | undefined): Redacted.Redacted<string> | undefined {
  return value ? Redacted.make(value) : undefined;
}

interface PlatformReferenceHelpers {
  readonly idOf: (key: string, output: string) => never;
  readonly idsOf: (key: string, output: string) => never[];
  readonly vpcId: () => never;
  readonly awsProfile?: string | undefined;
}

/**
 * Lowers the shared-platform kinds (EKS, Karpenter's AWS side, the NAT
 * instance and DNS zones) to Alchemy's native constructors. Every reference
 * is a dependency-carrying Alchemy output; nothing is looked up by name.
 */
function instantiatePlatformResource(
  resource: ApplicationAwsPlanResource,
  plan: ApplicationAwsDeploymentPlan,
  outputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
  tags: Readonly<Record<string, string>>,
  { idOf, idsOf, vpcId, awsProfile }: PlatformReferenceHelpers,
): Effect.Effect<unknown, unknown, AWS.Providers> | undefined {
  const config = resource.configuration;
  const outputReference = (key: string) => resolvePlannedOutputReference(requiredStringConfig(resource, key), outputs);
  // Alchemy orders by data dependency. A resource that must wait for another
  // (an add-on for the stable nodes, an association for the agent) reads the
  // cluster name through that resource's output instead of the cluster's.
  // A product plan names the platform's external cluster directly; a platform plan references its own cluster.
  const clusterName = () => stringConfig(config, "clusterName")
    ?? (stringConfig(config, "afterResourceId")
      ? idOf("afterResourceId", "clusterName")
      : idOf("clusterResourceId", "clusterName"));
  switch (planKind(resource)) {
    case "kms/key": {
      const rawPolicy = config["policy"];
      const policy = typeof rawPolicy === "string" || (rawPolicy !== null && typeof rawPolicy === "object" && !Array.isArray(rawPolicy))
        ? rawPolicy
        : undefined;
      return AWS.KMS.Key(resource.id, {
        description: stringConfig(config, "description"),
        enableKeyRotation: booleanConfig(config, "enableKeyRotation") ?? true,
        deletionWindow: `${numberConfig(config, "deletionWindowDays") ?? 30} days`,
        ...(policy !== undefined ? { policy } : {}),
        tags,
      } as never);
    }
    case "route53/hosted-zone":
      return Effect.gen(function* () {
        const zone = yield* AWS.Route53.HostedZone(resource.id, {
          name: requiredStringConfig(resource, "zoneName"),
          comment: `Archimancy ${plan.application}: ${stringConfig(config, "purpose") ?? "zone"}`,
          ...(stringConfig(config, "visibility") === "private"
            ? { privateZone: true, vpc: { vpcId: vpcId(), vpcRegion: plan.region } }
            : {}),
          forceDestroy: booleanConfig(config, "forceDestroy") ?? false,
          tags,
        } as never);
        return {
          id: zone.id,
          name: zone.name,
          nameServers: zone.nameServers,
          hostedZoneId: zone.id,
          hostedZoneArn: composeString("arn:aws:route53:::hostedzone/", zone.id),
          zoneName: zone.name,
        };
      });
    case "route53/zone-vpc-association":
      return AWS.Route53.ZoneVpcAssociation(resource.id, {
        hostedZoneId: idOf("hostedZoneResourceId", "hostedZoneId"),
        vpcId: vpcId(),
        vpcRegion: plan.region,
        comment: `Archimancy ${plan.application} workload network`,
      } as never);
    case "ec2/network-interface":
      return AWS.EC2.NetworkInterface(resource.id, {
        subnetId: idOf("subnetResourceId", "subnetId"),
        securityGroupIds: idsOf("securityGroupResourceIds", "securityGroupId"),
        sourceDestCheck: booleanConfig(config, "sourceDestCheck") ?? true,
        description: stringConfig(config, "description"),
        tags,
      } as never);
    case "ec2/security-group-rule":
      return AWS.EC2.SecurityGroupRule(resource.id, {
        groupId: stringConfig(config, "groupResourceId") ? idOf("groupResourceId", "securityGroupId") : outputReference("groupOutputReference"),
        type: stringConfig(config, "type") === "egress" ? "egress" : "ingress",
        ipProtocol: stringConfig(config, "protocol") ?? "-1",
        ...(numberConfig(config, "port") === undefined ? {} : { fromPort: numberConfig(config, "port"), toPort: numberConfig(config, "port") }),
        referencedGroupId: stringConfig(config, "referencedSecurityGroupResourceId")
          ? idOf("referencedSecurityGroupResourceId", "securityGroupId")
          : outputReference("referencedGroupOutputReference"),
        description: stringConfig(config, "description"),
        tags,
      } as never);
    case "iam/instance-profile":
      return AWS.IAM.InstanceProfile(resource.id, {
        instanceProfileName: resource.physicalName,
        roleName: idOf("roleResourceId", "roleName"),
        tags,
      } as never);
    case "autoscaling/launch-template":
      return AWS.AutoScaling.LaunchTemplate(resource.id, {
        launchTemplateName: resource.physicalName,
        imageId: requiredStringConfig(resource, "imageId"),
        instanceType: requiredStringConfig(resource, "instanceType"),
        instanceProfileName: idOf("instanceProfileResourceId", "instanceProfileName"),
        securityGroupIds: idsOf("securityGroupResourceIds", "securityGroupId"),
        associatePublicIpAddress: booleanConfig(config, "associatePublicIpAddress") ?? false,
        userData: platformUserData(resource, plan),
        tags: applicationLaunchTemplateTags(tags),
      } as never);
    case "autoscaling/group":
      return AWS.AutoScaling.AutoScalingGroup(resource.id, {
        autoScalingGroupName: resource.physicalName,
        launchTemplate: { launchTemplateId: idOf("launchTemplateResourceId", "launchTemplateId") },
        subnetIds: idsOf("subnetResourceIds", "subnetId"),
        minSize: numberConfig(config, "minSize") ?? 1,
        maxSize: numberConfig(config, "maxSize") ?? 1,
        desiredCapacity: numberConfig(config, "desiredCapacity") ?? 1,
        healthCheckType: "EC2",
        tags: {
          ...tags,
          [applicationAwsLaunchTemplateDigestTag]: launchTemplateDigest(plan, requiredStringConfig(resource, "launchTemplateResourceId")),
          // Orders the group after the replacement NAT interface it attaches on boot.
          ...(stringConfig(config, "natInterfaceResourceId") ? { "archimancy.com/nat-interface": idOf("natInterfaceResourceId", "networkInterfaceId") } : {}),
          // Orders the group after the gateway its instances' public addresses need, and deletes it first.
          ...(stringConfig(config, "internetGatewayResourceId") ? { "archimancy.com/internet-gateway": idOf("internetGatewayResourceId", "internetGatewayId") } : {}),
          // The public default route and the public subnets' associations likewise (one tag each).
          ...Object.fromEntries(stringArrayConfig(config, "internetRouteResourceIds").map((id, index) =>
            [`archimancy.com/internet-route-${index + 1}`, outputValue(outputs, id, id.endsWith(".route-table-association") ? "associationId" : "routeTableId")])),
        },
      } as never);
    case "eks/cluster": {
      return Effect.map(AWS.EKS.Cluster(resource.id, {
        clusterName: resource.physicalName,
        version: requiredStringConfig(resource, "version"),
        roleArn: idOf("roleResourceId", "roleArn"),
        resourcesVpcConfig: {
          subnetIds: idsOf("subnetResourceIds", "subnetId"),
          securityGroupIds: idsOf("securityGroupResourceIds", "securityGroupId"),
          endpointPublicAccess: booleanConfig(config, "endpointPublicAccess") ?? false,
          endpointPrivateAccess: booleanConfig(config, "endpointPrivateAccess") ?? true,
        },
        accessConfig: {
          authenticationMode: stringConfig(config, "authenticationMode") ?? "API",
          bootstrapClusterCreatorAdminPermissions: true,
        },
        logging: applicationAwsNativeEksClusterLoggingForTest(stringArrayConfig(config, "logging")),
        deletionProtection: booleanConfig(config, "deletionProtection") ?? false,
        tags,
      } as never), (cluster) => {
        // Alchemy resource attributes are not own properties, so name each one. The cluster
        // security group EKS creates is nested in the provider's resourcesVpcConfig.
        const attribute = (name: string) => (cluster as unknown as Readonly<Record<string, Readonly<Record<string, unknown>>>>)[name];
        const attributes = {
          ...Object.fromEntries(["clusterName", "clusterArn", "endpoint", "certificateAuthorityData"].map((name) => [name, attribute(name)])),
          clusterSecurityGroupId: attribute("resourcesVpcConfig")?.clusterSecurityGroupId,
          // The Service IPv4 range EKS chose (kubernetesNetworkConfig), published as cluster.serviceCidr.
          serviceIpv4Cidr: attribute("kubernetesNetworkConfig")?.serviceIpv4Cidr,
        };
        // In-cluster compositions reach the cluster only through this output.
        return { ...attributes, connection: applicationAwsEksConnection(plan, attributes, awsProfile) };
      });
    }
    case "eks/nodegroup":
      return AWS.EKS.Nodegroup(resource.id, {
        // Through `afterResourceId` (an add-on on the same cluster), which orders the group after it.
        clusterName: stringConfig(config, "afterResourceId") ? idOf("afterResourceId", "clusterName") : idOf("clusterResourceId", "clusterName"),
        nodegroupName: resource.physicalName,
        nodeRole: idOf("nodeRoleResourceId", "roleArn"),
        subnets: idsOf("subnetResourceIds", "subnetId"),
        instanceTypes: [...stringArrayConfig(config, "instanceTypes")],
        amiType: requiredStringConfig(resource, "amiType"),
        capacityType: stringConfig(config, "capacityType") ?? "ON_DEMAND",
        diskSize: numberConfig(config, "diskSizeGiB") ?? 20,
        scalingConfig: {
          minSize: numberConfig(config, "minSize") ?? 1,
          maxSize: numberConfig(config, "maxSize") ?? 1,
          desiredSize: numberConfig(config, "desiredSize") ?? 1,
        },
        labels: objectValue(config.labels),
        taints: arrayObjects(config.taints),
        updateConfig: { maxUnavailable: 1 },
        // The egress the nodes use, as a tag so the group is ordered after it (and deleted before it).
        // The private route and subnet associations to it likewise (one tag each).
        tags: {
          ...tags,
          ...(stringConfig(config, "egressResourceId") ? { "archimancy.com/egress": idOf("egressResourceId", "autoScalingGroupName") } : {}),
          ...Object.fromEntries(stringArrayConfig(config, "egressRouteResourceIds").map((id, index) =>
            [`archimancy.com/egress-route-${index + 1}`, outputValue(outputs, id, id.endsWith(".route-table-association") ? "associationId" : "routeTableId")])),
        },
      } as never);
    case "eks/addon":
      return AWS.EKS.Addon(resource.id, {
          clusterName: clusterName(),
          addonName: requiredStringConfig(resource, "addonName"),
          ...(stringConfig(config, "addonVersion") ? { addonVersion: stringConfig(config, "addonVersion") } : {}),
          resolveConflicts: stringConfig(config, "resolveConflicts") ?? "OVERWRITE",
          ...(objectValue(config.configurationValues) && Object.keys(objectValue(config.configurationValues)).length > 0
            ? { configurationValues: JSON.stringify(config.configurationValues) }
            : {}),
          ...(arrayObjects(config.podIdentityAssociations).length > 0
            ? {
                podIdentityAssociations: arrayObjects(config.podIdentityAssociations).map((association) => ({
                  serviceAccount: stringConfig(association, "serviceAccount"),
                  roleArn: outputValue(outputs, stringConfig(association, "roleResourceId") ?? "", "roleArn"),
                })),
              }
            : {}),
          tags: {
            ...tags,
            ...(stringConfig(config, "nodegroupResourceId") ? { "archimancy.com/nodegroup": idOf("nodegroupResourceId", "nodegroupName") } : {}),
            ...(stringConfig(config, "logGroupResourceId") ? { "archimancy.com/log-group": idOf("logGroupResourceId", "logGroupName") } : {}),
          },
        } as never);
    case "elastic-load-balancing/network-load-balancer": {
      const attributes = Object.fromEntries(
        Object.entries(objectValue(config.attributes)).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      );
      // Created with its security group: a network load balancer cannot gain one later.
      return AWS.ELBv2.LoadBalancer(resource.id, {
        name: resource.physicalName,
        type: "network",
        scheme: stringConfig(config, "scheme") === "internet-facing" ? "internet-facing" : "internal",
        subnets: idsOf("subnetResourceIds", "subnetId"),
        securityGroups: idsOf("securityGroupResourceIds", "securityGroupId"),
        ...(Object.keys(attributes).length > 0 ? { attributes } : {}),
        tags,
      } as never);
    }
    case "elastic-load-balancing/target-group": {
      const attributes = Object.fromEntries(
        Object.entries(objectValue(config.attributes)).filter((entry): entry is [string, string] => typeof entry[1] === "string"),
      );
      return AWS.ELBv2.TargetGroup(resource.id, {
        name: resource.physicalName,
        vpcId: idOf("vpcResourceId", "vpcId"),
        port: numberConfig(config, "port"),
        protocol: stringConfig(config, "protocol") ?? "TCP",
        targetType: stringConfig(config, "targetType") ?? "ip",
        ...(Object.keys(attributes).length > 0 ? { attributes } : {}),
        tags,
      } as never);
    }
    case "elastic-load-balancing/listener":
      return AWS.ELBv2.Listener(resource.id, {
        loadBalancerArn: idOf("loadBalancerResourceId", "loadBalancerArn"),
        targetGroupArn: idOf("targetGroupResourceId", "targetGroupArn"),
        port: numberConfig(config, "port"),
        protocol: stringConfig(config, "protocol") ?? "TCP",
      } as never);
    case "eks/pod-identity-association": {
      const association = AWS.EKS.PodIdentityAssociation(resource.id, {
        clusterName: clusterName(),
        namespace: requiredStringConfig(resource, "namespace"),
        serviceAccount: requiredStringConfig(resource, "serviceAccount"),
        roleArn: stringConfig(config, "roleResourceId") ? idOf("roleResourceId", "roleArn") : requiredStringConfig(resource, "roleArn"),
        tags,
      } as never);
      return config.adoptExisting === true ? association.pipe(adopt(true)) : association;
    }
    case "eks/access-entry": {
      const type = stringConfig(config, "type") ?? "STANDARD";
      // EKS refuses access-policy reads on node entries, which Alchemy's AccessEntry makes on every read.
      if (type !== "STANDARD") {
        return ApplicationAwsEksNodeAccessEntry(resource.id, {
          clusterName: idOf("clusterResourceId", "clusterName"),
          principalArn: stringConfig(config, "principalResourceId") ? idOf("principalResourceId", "roleArn") : requiredStringConfig(resource, "principalArn"),
          type,
          tags,
        } as never) as never;
      }
      const entry = AWS.EKS.AccessEntry(resource.id, {
        clusterName: idOf("clusterResourceId", "clusterName"),
        principalArn: stringConfig(config, "principalResourceId") ? idOf("principalResourceId", "roleArn") : requiredStringConfig(resource, "principalArn"),
        type,
        ...(arrayObjects(config.accessPolicies).length > 0 ? { accessPolicies: arrayObjects(config.accessPolicies) } : {}),
        tags,
      } as never);
      return config.adoptExisting === true ? entry.pipe(adopt(true)) : entry;
    }
    case "eks/public-certificate":
      // Read with the platform's cluster credential once the issuing composition is ready.
      return ApplicationKubernetesPublicCertificate(resource.id, {
        clusterName: idOf("clusterResourceId", "clusterName"),
        endpoint: idOf("clusterResourceId", "endpoint"),
        certificateAuthorityData: idOf("clusterResourceId", "certificateAuthorityData"),
        region: plan.region,
        ...(awsProfile ? { awsProfile } : {}),
        namespace: requiredStringConfig(resource, "namespace"),
        name: requiredStringConfig(resource, "secretName"),
        key: requiredStringConfig(resource, "key"),
        after: idOf("afterResourceId", "ready"),
      } as never) as never;
    case "eventbridge/rule":
      return AWS.EventBridge.Rule(resource.id, {
        name: resource.physicalName,
        description: `Archimancy ${plan.application}: ${resource.id}`,
        eventPattern: objectValue(config.eventPattern),
        state: "ENABLED",
        targets: [{ Id: "target", Arn: idOf("targetResourceId", "queueArn") }],
        tags,
      } as never);
    case "route53/record": {
      const hostedZoneId = stringConfig(config, "hostedZoneId") ?? idOf("hostedZoneResourceId", "hostedZoneId");
      return AWS.Route53.Record(resource.id, {
        hostedZoneId: stringConfig(config, "receiptRuleResourceId")
          ? mapStringInputs([hostedZoneId, idOf("receiptRuleResourceId", "ruleName")], ([zone]) => String(zone ?? ""))
          : hostedZoneId,
        name: requiredStringConfig(resource, "recordName"),
        type: requiredStringConfig(resource, "recordType"),
        ttl: `${numberConfig(config, "ttlSeconds") ?? 300} seconds`,
        records: [...stringArrayConfig(config, "values")],
      } as never);
    }
    case "route53/alias-record": {
      const hostedZoneId = stringConfig(config, "hostedZoneId") ?? idOf("hostedZoneResourceId", "hostedZoneId");
      return AWS.Route53.Record(resource.id, {
        hostedZoneId,
        name: requiredStringConfig(resource, "recordName"),
        type: requiredStringConfig(resource, "recordType"),
        aliasTarget: {
          dnsName: resolvePlannedOutputReference(requiredStringConfig(resource, "aliasTargetDomainName"), outputs),
          hostedZoneId: requiredStringConfig(resource, "aliasTargetHostedZoneId"),
          evaluateTargetHealth: booleanConfig(config, "evaluateTargetHealth") ?? false,
        },
      } as never);
    }
    case "cloudfront/vpc-origin":
      return ApplicationAwsCloudFrontVpcOrigin(resource.id, {
        name: resource.physicalName,
        albArn: requiredStringConfig(resource, "albArn"),
        httpPort: numberConfig(config, "httpPort") ?? 80,
        httpsPort: numberConfig(config, "httpsPort") ?? 443,
        protocolPolicy: (stringConfig(config, "protocolPolicy") ?? "https-only") as "https-only" | "match-viewer" | "http-only",
      }) as never;
    case "cloudfront/function": {
      const code = stringConfig(config, "code");
      const codeTemplate = stringConfig(config, "codeTemplate");
      const accessControlSecretName = stringConfig(config, "accessControlSecretName");
      return ApplicationAwsCloudFrontFunction(resource.id, {
        name: resource.physicalName,
        runtime: "cloudfront-js-2.0",
        ...(code !== undefined ? { code } : {}),
        ...(codeTemplate !== undefined ? { codeTemplate } : {}),
        ...(accessControlSecretName !== undefined ? { accessControlSecretName } : {}),
      } as never) as never;
    }
    case "wafv2/ip-set":
      return ApplicationAwsWafIpSet(resource.id, {
        name: resource.physicalName,
        ipAddressVersion: (stringConfig(config, "ipAddressVersion") ?? "IPV4") as "IPV4" | "IPV6",
        addresses: [...stringArrayConfig(config, "addresses")],
      } as never) as never;
    case "wafv2/web-acl":
      return ApplicationAwsWafWebAcl(resource.id, {
        name: resource.physicalName,
        allowIpSetArns: stringArrayConfig(config, "allowIpSetArns").map((entry) =>
          resolvePlannedOutputReference(entry, outputs),
        ),
      } as never) as never;
    case "cloudfront/cache-policy": {
      const comment = stringConfig(config, "comment");
      const headerAllowlist = stringArrayConfig(config, "headerAllowlist");
      const cookieAllowlist = stringArrayConfig(config, "cookieAllowlist");
      return ApplicationAwsCloudFrontCachePolicy(resource.id, {
        name: resource.physicalName,
        ...(comment !== undefined ? { comment } : {}),
        minTtlSeconds: numberConfig(config, "minTtlSeconds") ?? 0,
        defaultTtlSeconds: numberConfig(config, "defaultTtlSeconds") ?? 0,
        maxTtlSeconds: numberConfig(config, "maxTtlSeconds") ?? 31_536_000,
        enableAcceptEncodingGzip: booleanConfig(config, "enableAcceptEncodingGzip") ?? true,
        enableAcceptEncodingBrotli: booleanConfig(config, "enableAcceptEncodingBrotli") ?? true,
        headers: (stringConfig(config, "headers") ?? "none") as "none" | "allowlist",
        ...(headerAllowlist.length > 0 ? { headerAllowlist: [...headerAllowlist] } : {}),
        cookies: (stringConfig(config, "cookies") ?? "none") as "none" | "allowlist" | "all",
        ...(cookieAllowlist.length > 0 ? { cookieAllowlist: [...cookieAllowlist] } : {}),
        queryStrings: (stringConfig(config, "queryStrings") ?? "none") as "none" | "all",
      } as never) as never;
    }
    case "cloudfront/distribution": {
      const originObj = objectValue(config.origin);
      const rawBehaviors = arrayObjects(config.behaviors).map((entry) => {
        const cachePolicyId = stringConfig(entry, "cachePolicyId");
        return {
          id: String(entry.id) as "assets" | "object-publications" | "default",
          pathPattern: String(entry.pathPattern),
          allowedMethods: [...stringArrayConfig(entry, "allowedMethods")],
          cachedMethods: [...stringArrayConfig(entry, "cachedMethods")],
          compress: booleanConfig(entry, "compress") ?? true,
          viewerProtocolPolicy: "redirect-to-https" as const,
          ...(cachePolicyId !== undefined
            ? { cachePolicyId: resolvePlannedOutputReference(cachePolicyId, outputs) }
            : {}),
        };
      });
      const originVerifyHeaderName = stringConfig(originObj, "originVerifyHeaderName");
      const verifyHeaderSecretName = stringConfig(originObj, "verifyHeaderSecretName");
      const webAclArn = stringConfig(config, "webAclArn");
      const viewerRequestFunctionArn = stringConfig(config, "viewerRequestFunctionArn");
      return ApplicationAwsCloudFrontDistribution(resource.id, {
        name: resource.physicalName,
        domain: requiredStringConfig(resource, "domain"),
        aliases: [...stringArrayConfig(config, "aliases")],
        priceClass: (stringConfig(config, "priceClass") ?? "PriceClass_100") as "PriceClass_100" | "PriceClass_200" | "PriceClass_All",
        httpVersion: "http2and3",
        certificateArn: resolvePlannedOutputReference(requiredStringConfig(resource, "certificateArn"), outputs),
        vpcOriginId: resolvePlannedOutputReference(String(originObj.vpcOriginId ?? ""), outputs),
        ...(originVerifyHeaderName !== undefined ? { originVerifyHeaderName } : {}),
        ...(verifyHeaderSecretName !== undefined ? { verifyHeaderSecretName } : {}),
        ...(webAclArn !== undefined ? { webAclArn: resolvePlannedOutputReference(webAclArn, outputs) } : {}),
        ...(viewerRequestFunctionArn !== undefined ? { viewerRequestFunctionArn: resolvePlannedOutputReference(viewerRequestFunctionArn, outputs) } : {}),
        behaviors: rawBehaviors,
      } as never) as never;
    }
    case "route53/ses-dkim-records":
      // Easy DKIM: SES gives three tokens; each is published as
      // `<token>._domainkey.<domain> CNAME <token>.dkim.amazonses.com`.
      return Effect.gen(function* () {
        const tokens = Output.asOutput(idOf("identityResourceId", "dkimTokens") as unknown) as Output.Output<readonly string[]>;
        const domain = requiredStringConfig(resource, "domain");
        const records = [];
        for (const index of [0, 1, 2]) {
          const token = Output.map(tokens, (values) => {
            const value = values[index];
            if (!value) throw new Error(`SES returned fewer than three DKIM tokens for ${domain}.`);
            return value;
          });
          records.push(yield* AWS.Route53.Record(`${resource.id}.${index + 1}`, {
            hostedZoneId: stringConfig(config, "hostedZoneId") ?? idOf("hostedZoneResourceId", "hostedZoneId"),
            name: Output.map(token, (value) => `${value}._domainkey.${domain}`),
            type: "CNAME",
            ttl: `${numberConfig(config, "ttlSeconds") ?? 1800} seconds`,
            records: [Output.map(token, (value) => `${value}.dkim.amazonses.com`)],
          } as never));
        }
        return { records };
      });
    case "ses/email-identity":
      return AWS.SES.EmailIdentity(resource.id, {
        emailIdentity: requiredStringConfig(resource, "identity"),
        dkimSigningKeyLength: stringConfig(config, "dkimSigningKeyLength") ?? "RSA_2048_BIT",
        ...(stringConfig(config, "configurationSetResourceId") ? { configurationSetName: idOf("configurationSetResourceId", "configurationSetName") } : {}),
        ...(stringConfig(config, "mailFromDomain") ? { mailFromDomain: stringConfig(config, "mailFromDomain"), mailFromBehaviorOnMxFailure: "REJECT_MESSAGE" } : {}),
        tags,
      } as never);
    case "ses/configuration-set":
      return AWS.SES.ConfigurationSet(resource.id, {
        configurationSetName: resource.physicalName,
        suppressedReasons: [...stringArrayConfig(config, "suppressedReasons")],
        tags,
      } as never);
    case "ses/configuration-set-event-destination":
      return AWS.SES.ConfigurationSetEventDestination(resource.id, {
        configurationSetName: idOf("configurationSetResourceId", "configurationSetName"),
        eventDestinationName: resource.physicalName,
        matchingEventTypes: [...stringArrayConfig(config, "matchingEventTypes")],
        eventBridgeDestination: { eventBusArn: requiredStringConfig(resource, "eventBusArn") },
      } as never);
    case "ses/receipt-rule-set":
      return ApplicationAwsSesReceiptRuleSet(resource.id, {
        ruleSetName: resource.physicalName,
        ...(stringConfig(config, "activation") === "require-active" ? { requireActive: true } : {}),
      }) as never;
    case "ses/receipt-rule": {
      const topicArn = stringConfig(config, "topicResourceId")
        ? idOf("topicResourceId", "topicArn")
        : undefined;
      const subscriptionResourceId = stringConfig(config, "subscriptionResourceId");
      return AWS.SES.ReceiptRule(resource.id, {
        ruleSetName: idOf("ruleSetResourceId", "ruleSetName"),
        ruleName: resource.physicalName,
        enabled: true,
        scanEnabled: booleanConfig(config, "scanEnabled") ?? true,
        tlsPolicy: stringConfig(config, "tlsPolicy") ?? "Require",
        recipients: [...stringArrayConfig(config, "recipients")],
        actions: [{
          S3Action: {
            BucketName: stringConfig(config, "bucketName") ?? idOf("bucketResourceId", "bucketName"),
            ObjectKeyPrefix: requiredStringConfig(resource, "objectKeyPrefix"),
            ...(topicArn === undefined ? {} : {
              TopicArn: subscriptionResourceId
                ? mapStringInputs([topicArn, idOf("subscriptionResourceId", "subscriptionArn")], ([arn]) => String(arn ?? ""))
                : topicArn,
            }),
            ...(stringConfig(config, "deliveryRoleResourceId") ? {
              IamRoleArn: idOf("deliveryRoleResourceId", "roleArn"),
            } : {}),
          },
        }],
      } as never);
    }
    case "ssm/parameter":
      return AWS.SSM.Parameter(resource.id, {
        name: resource.physicalName,
        type: "String",
        // Large documents publish through an ssm/parameter-document's parts; the
        // tier only lets a value already stored as advanced keep that tier.
        tier: "Intelligent-Tiering",
        value: platformParameterValue(resource, outputs),
        description: stringConfig(config, "description"),
        tags,
      } as never);
    case "ssm/parameter-document":
      return ApplicationAwsParameterDocument(resource.id, {
        name: resource.physicalName,
        document: platformParameterValue(resource, outputs),
        tags,
      } as never) as never;
    default:
      return undefined;
  }
}

/**
 * Lets SES store received mail in the bucket: `s3:PutObject` under the
 * delivery prefix only, and only for this account's receipt rule.
 */
export function applicationAwsSesDeliveryPolicy(resource: ApplicationAwsPlanResource): readonly Readonly<Record<string, unknown>>[] {
  const delivery = objectValue(resource.configuration.sesDelivery);
  const prefix = stringConfig(delivery, "prefix");
  const sourceAccount = stringConfig(delivery, "sourceAccount");
  const sourceArn = stringConfig(delivery, "sourceArn");
  if (!prefix || !sourceAccount || !sourceArn) throw new Error(`S3 bucket ${resource.id} sesDelivery needs prefix, sourceAccount and sourceArn.`);
  return [{
    Sid: "AllowSesDelivery",
    Effect: "Allow",
    Principal: { Service: "ses.amazonaws.com" },
    Action: ["s3:PutObject"],
    Resource: `arn:aws:s3:::${resource.physicalName}/${prefix}*`,
    Condition: {
      StringEquals: { "aws:SourceAccount": sourceAccount },
      ArnLike: { "aws:SourceArn": sourceArn },
    },
  }];
}

/**
 * The NAT instance attaches the fixed interface the private route targets,
 * turns off source/destination checks and masquerades forwarded traffic.
 * It finds its interface by the framework's ownership tags, so the template
 * carries no output and a replacement instance reattaches the same ENI.
 */
/** The content of a launch template: when it changes, the group's instances are replaced. */
function launchTemplateDigest(plan: ApplicationAwsDeploymentPlan, templateId: string): string {
  const template = plan.resources.find(({ id }) => id === templateId);
  if (!template) throw new Error(`AWS Auto Scaling group references undeclared launch template ${templateId}.`);
  const content = JSON.stringify({ configuration: template.configuration, userData: platformUserData(template, plan) ?? null });
  return `sha256:${createHash("sha256").update(content).digest("hex").slice(0, 32)}`;
}

function platformUserData(resource: ApplicationAwsPlanResource, plan: ApplicationAwsDeploymentPlan): string | undefined {
  const template = stringConfig(resource.configuration, "userDataTemplate");
  if (!template) return undefined;
  if (template !== "nat-instance/v1") throw new Error(`AWS launch template ${resource.id} names unknown user data ${template}.`);
  const interfaceId = requiredStringConfig(resource, "natInterfaceResourceId");
  for (const value of [plan.application, plan.environment, interfaceId, plan.region]) {
    if (!/^[A-Za-z0-9._-]+$/u.test(value)) throw new Error(`AWS launch template ${resource.id} cannot embed ${JSON.stringify(value)} in user data.`);
  }
  return [
    "#!/bin/bash",
    "set -euo pipefail",
    // dnf needs more memory than a t4g.nano has, so give it swap first.
    "dd if=/dev/zero of=/swapfile bs=1M count=1024 status=none",
    "chmod 600 /swapfile",
    "mkswap /swapfile",
    "swapon /swapfile",
    "dnf install -y --setopt=install_weak_deps=False nftables",
    "TOKEN=$(curl -sfX PUT http://169.254.169.254/latest/api/token -H 'X-aws-ec2-metadata-token-ttl-seconds: 300')",
    "INSTANCE=$(curl -sf -H \"X-aws-ec2-metadata-token: $TOKEN\" http://169.254.169.254/latest/meta-data/instance-id)",
    "PRIMARY=$(ip route show default | awk '{print $5; exit}')",
    `ENI=$(aws ec2 describe-network-interfaces --region ${plan.region} --filters Name=tag:archimancy.com/application,Values=${plan.application} Name=tag:archimancy.com/environment,Values=${plan.environment} Name=tag:archimancy.com/resource-id,Values=${interfaceId} --query 'NetworkInterfaces[0].NetworkInterfaceId' --output text)`,
    // The instance attribute can only be set while the instance has one interface (EC2 refuses it
    // once the NAT interface is attached), so before the attach.
    `aws ec2 modify-instance-attribute --region ${plan.region} --instance-id "$INSTANCE" --no-source-dest-check`,
    // A replaced instance's interface detaches only once that instance has terminated.
    `for attempt in $(seq 1 60); do aws ec2 attach-network-interface --region ${plan.region} --network-interface-id "$ENI" --instance-id "$INSTANCE" --device-index 1 && break; [ "$attempt" = 60 ] && exit 1; sleep 5; done`,
    // Loose reverse-path filtering: private traffic arrives on the attached interface, while the
    // subnet route back to it is on the primary one.
    "printf 'net.ipv4.ip_forward = 1\\nnet.ipv4.conf.all.rp_filter = 2\\nnet.ipv4.conf.default.rp_filter = 2\\n' > /etc/sysctl.d/90-nat.conf",
    "sysctl -p /etc/sysctl.d/90-nat.conf",
    // Through the nftables service, so the masquerade survives a reboot (user data runs once).
    "printf 'table ip nat {\\n  chain postrouting {\\n    type nat hook postrouting priority 100;\\n    oifname \"%s\" masquerade\\n  }\\n}\\n' \"$PRIMARY\" > /etc/sysconfig/nftables.conf",
    "systemctl enable nftables",
    "systemctl restart nftables",
    "",
  ].join("\n");
}

/**
 * A parameter value is either a literal or a JSON document whose
 * `output://<id>/<name>` strings resolve to Alchemy outputs at apply time.
 */
function platformParameterValue(
  resource: ApplicationAwsPlanResource,
  outputs: Readonly<Record<string, Readonly<Record<string, unknown>>>>,
): string | Output.Output<string> {
  const document = resource.configuration.document;
  // typecast: a planned output reference resolves to the referenced resource's string output.
  if (document === undefined) return resolvePlannedOutputReference(requiredStringConfig(resource, "value"), outputs) as string | Output.Output<string>;
  const references: string[] = [];
  const collect = (value: unknown): void => {
    if (typeof value === "string" && value.startsWith("output://")) references.push(value);
    else if (Array.isArray(value)) value.forEach(collect);
    else if (value && typeof value === "object") Object.values(value).forEach(collect);
  };
  collect(document);
  const unique = [...new Set(references)];
  return mapStringInputs(unique.map((reference) => resolvePlannedOutputReference(reference, outputs)), (resolved) => {
    const byReference = new Map(unique.map((reference, index) => [reference, resolved[index]]));
    const substitute = (value: unknown): unknown => {
      if (typeof value === "string" && byReference.has(value)) return byReference.get(value);
      if (Array.isArray(value)) return value.map(substitute);
      if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, substitute(entry)]));
      return value;
    };
    return JSON.stringify(substitute(document));
  });
}
