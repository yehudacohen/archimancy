// typecast-file-boundary: Distilled AWS CloudFront/WAFv2 and Alchemy use independently generic
// state types; assertions are isolated to this provider implementation edge.
import * as cloudfront from "@distilled.cloud/aws/cloudfront";
import * as secretsmanager from "@distilled.cloud/aws/secrets-manager";
import * as wafv2 from "@distilled.cloud/aws/wafv2";
import * as Provider from "alchemy/Provider";
import { type Resource as AlchemyResource, Resource } from "alchemy/Resource";
import * as Effect from "effect/Effect";
import * as EffectLayer from "effect/Layer";
import * as Redacted from "effect/Redacted";

/** AWS managed CloudFront CachingOptimized policy (honors origin Cache-Control, gzip + brotli, zero cookies/headers). */
export const AWS_CLOUDFRONT_MANAGED_CACHING_OPTIMIZED_POLICY_ID = "658327ea-f89d-4fab-a63d-7e88639e58f6";
/** AWS managed CloudFront CachingDisabled policy for uncached dynamic / authenticated paths. */
export const AWS_CLOUDFRONT_MANAGED_CACHING_DISABLED_POLICY_ID = "4135ea2d-6df8-44a3-9df3-4b5a84be39ad";
/** AWS managed CloudFront AllViewerExceptHostHeader origin request policy. */
export const AWS_CLOUDFRONT_MANAGED_ALL_VIEWER_EXCEPT_HOST_POLICY_ID = "b689b0a8-53d0-40ab-baf2-68738e2966ac";
/** AWS managed CloudFront AllViewer origin request policy (forwards Host, Cookie, Authorization, query strings, WS/SSE). */
export const AWS_CLOUDFRONT_MANAGED_ALL_VIEWER_POLICY_ID = "216adef6-5c7f-47e4-b989-5492eafa07d3";

export interface ApplicationAwsCloudFrontVpcOriginProps {
  readonly name: string;
  readonly albArn: string;
  readonly httpPort: number;
  readonly httpsPort: number;
  readonly protocolPolicy: "https-only" | "match-viewer" | "http-only";
}

export interface ApplicationAwsCloudFrontVpcOriginState {
  readonly vpcOriginId: string;
  readonly vpcOriginArn: string;
  readonly etag: string;
}

type ApplicationAwsCloudFrontVpcOriginResource = AlchemyResource<
  "Archimancy.AWS.CloudFront.VpcOrigin",
  ApplicationAwsCloudFrontVpcOriginProps,
  ApplicationAwsCloudFrontVpcOriginState
>;

export const ApplicationAwsCloudFrontVpcOrigin = Resource<ApplicationAwsCloudFrontVpcOriginResource>(
  "Archimancy.AWS.CloudFront.VpcOrigin",
);

export interface ApplicationAwsCloudFrontFunctionProps {
  readonly name: string;
  readonly runtime: "cloudfront-js-2.0";
  readonly code?: string;
  readonly codeTemplate?: string;
  /** Optional Secrets Manager secret name resolved at apply time and substituted into `codeTemplate`. */
  readonly accessControlSecretName?: string;
}

export interface ApplicationAwsCloudFrontFunctionState {
  readonly functionName: string;
  readonly functionArn: string;
  readonly etag: string;
}

type ApplicationAwsCloudFrontFunctionResource = AlchemyResource<
  "Archimancy.AWS.CloudFront.Function",
  ApplicationAwsCloudFrontFunctionProps,
  ApplicationAwsCloudFrontFunctionState
>;

export const ApplicationAwsCloudFrontFunction = Resource<ApplicationAwsCloudFrontFunctionResource>(
  "Archimancy.AWS.CloudFront.Function",
);

export interface ApplicationAwsWafIpSetProps {
  readonly name: string;
  readonly ipAddressVersion: "IPV4" | "IPV6";
  readonly addresses: readonly string[];
}

export interface ApplicationAwsWafIpSetState {
  readonly ipSetId: string;
  readonly ipSetArn: string;
  readonly lockToken: string;
}

type ApplicationAwsWafIpSetResource = AlchemyResource<
  "Archimancy.AWS.WAFv2.IPSet",
  ApplicationAwsWafIpSetProps,
  ApplicationAwsWafIpSetState
>;

export const ApplicationAwsWafIpSet = Resource<ApplicationAwsWafIpSetResource>(
  "Archimancy.AWS.WAFv2.IPSet",
);

export interface ApplicationAwsWafWebAclProps {
  readonly name: string;
  readonly allowIpSetArns: readonly string[];
}

export interface ApplicationAwsWafWebAclState {
  readonly webAclId: string;
  readonly webAclArn: string;
  readonly lockToken: string;
}

type ApplicationAwsWafWebAclResource = AlchemyResource<
  "Archimancy.AWS.WAFv2.WebACL",
  ApplicationAwsWafWebAclProps,
  ApplicationAwsWafWebAclState
>;

export const ApplicationAwsWafWebAcl = Resource<ApplicationAwsWafWebAclResource>(
  "Archimancy.AWS.WAFv2.WebACL",
);

export interface ApplicationAwsCloudFrontCachePolicyProps {
  readonly name: string;
  readonly comment?: string;
  readonly minTtlSeconds: number;
  readonly defaultTtlSeconds: number;
  readonly maxTtlSeconds: number;
  readonly enableAcceptEncodingGzip: boolean;
  readonly enableAcceptEncodingBrotli: boolean;
  readonly headers: "none" | "allowlist";
  readonly headerAllowlist?: readonly string[];
  readonly cookies: "none" | "allowlist" | "all";
  readonly cookieAllowlist?: readonly string[];
  readonly queryStrings: "none" | "all";
}

export interface ApplicationAwsCloudFrontCachePolicyState {
  readonly cachePolicyId: string;
  readonly name: string;
  readonly etag: string;
}

type ApplicationAwsCloudFrontCachePolicyResource = AlchemyResource<
  "Archimancy.AWS.CloudFront.CachePolicy",
  ApplicationAwsCloudFrontCachePolicyProps,
  ApplicationAwsCloudFrontCachePolicyState
>;

export const ApplicationAwsCloudFrontCachePolicy = Resource<ApplicationAwsCloudFrontCachePolicyResource>(
  "Archimancy.AWS.CloudFront.CachePolicy",
);

/** Pure helper that maps declarative Archimancy cache policy props into an AWS CloudFront CachePolicyConfig. */
export function buildCloudFrontCachePolicyConfig(
  props: ApplicationAwsCloudFrontCachePolicyProps,
): cloudfront.CachePolicyConfig {
  const headerItems = props.headers === "allowlist"
    ? [...new Set((props.headerAllowlist ?? []).map((entry) => entry.trim()).filter(Boolean))]
    : [];
  const cookieItems = props.cookies === "allowlist"
    ? [...new Set((props.cookieAllowlist ?? []).map((entry) => entry.trim()).filter(Boolean))]
    : [];
  const hasCaching = props.maxTtlSeconds > 0 || props.defaultTtlSeconds > 0 || props.minTtlSeconds > 0;
  return {
    Name: props.name,
    ...(props.comment ? { Comment: props.comment } : {}),
    MinTTL: props.minTtlSeconds,
    DefaultTTL: props.defaultTtlSeconds,
    MaxTTL: props.maxTtlSeconds,
    ...(hasCaching
      ? {
          ParametersInCacheKeyAndForwardedToOrigin: {
            EnableAcceptEncodingGzip: props.enableAcceptEncodingGzip,
            EnableAcceptEncodingBrotli: props.enableAcceptEncodingBrotli,
            HeadersConfig: headerItems.length > 0
              ? {
                  HeaderBehavior: "whitelist",
                  Headers: { Quantity: headerItems.length, Items: headerItems },
                }
              : { HeaderBehavior: "none" },
            CookiesConfig: props.cookies === "all"
              ? { CookieBehavior: "all" }
              : cookieItems.length > 0
                ? {
                    CookieBehavior: "whitelist",
                    Cookies: { Quantity: cookieItems.length, Items: cookieItems },
                  }
                : { CookieBehavior: "none" },
            QueryStringsConfig: props.queryStrings === "all"
              ? { QueryStringBehavior: "all" }
              : { QueryStringBehavior: "none" },
          },
        }
      : {}),
  };
}

export interface ApplicationAwsCloudFrontDistributionBehaviorInput {
  readonly id: "assets" | "object-publications" | "default";
  readonly pathPattern: string;
  readonly allowedMethods: readonly string[];
  readonly cachedMethods: readonly string[];
  readonly compress: boolean;
  readonly viewerProtocolPolicy: "redirect-to-https";
  /** Optional custom CloudFront CachePolicyId (overrides managed default for this behavior). */
  readonly cachePolicyId?: string;
}

export interface ApplicationAwsCloudFrontDistributionProps {
  readonly name: string;
  readonly domain: string;
  readonly aliases: readonly string[];
  readonly priceClass: "PriceClass_100" | "PriceClass_200" | "PriceClass_All";
  readonly httpVersion: "http2and3";
  readonly certificateArn: string;
  readonly vpcOriginId: string;
  readonly originVerifyHeaderName?: string;
  readonly verifyHeaderSecretName?: string;
  readonly webAclArn?: string;
  readonly viewerRequestFunctionArn?: string;
  readonly behaviors: readonly ApplicationAwsCloudFrontDistributionBehaviorInput[];
}

export interface ApplicationAwsCloudFrontDistributionState {
  readonly distributionId: string;
  readonly distributionArn: string;
  readonly domainName: string;
  readonly etag: string;
}

type ApplicationAwsCloudFrontDistributionResource = AlchemyResource<
  "Archimancy.AWS.CloudFront.Distribution",
  ApplicationAwsCloudFrontDistributionProps,
  ApplicationAwsCloudFrontDistributionState
>;

export const ApplicationAwsCloudFrontDistribution = Resource<ApplicationAwsCloudFrontDistributionResource>(
  "Archimancy.AWS.CloudFront.Distribution",
);

/** Pure helper that maps declarative Archimancy CDN props into a CloudFront DistributionConfig. */
export function buildCloudFrontDistributionConfig(
  props: ApplicationAwsCloudFrontDistributionProps,
  resolvedVerifyHeaderValue?: string,
): cloudfront.DistributionConfig {
  const originId = "private-vpc-origin";
  const functionAssociations: cloudfront.FunctionAssociations = props.viewerRequestFunctionArn
    ? {
        Quantity: 1,
        Items: [{
          EventType: "viewer-request",
          FunctionARN: props.viewerRequestFunctionArn,
        }],
      }
    : { Quantity: 0 };

  const mapBehavior = (behavior: ApplicationAwsCloudFrontDistributionBehaviorInput) => {
    const cachePolicyId = behavior.cachePolicyId
      ?? (behavior.id === "assets" || behavior.id === "object-publications"
        ? AWS_CLOUDFRONT_MANAGED_CACHING_OPTIMIZED_POLICY_ID
        : AWS_CLOUDFRONT_MANAGED_CACHING_DISABLED_POLICY_ID);
    const originRequestPolicyId = behavior.id === "assets"
      ? undefined
      : behavior.id === "object-publications"
        ? AWS_CLOUDFRONT_MANAGED_ALL_VIEWER_EXCEPT_HOST_POLICY_ID
        : AWS_CLOUDFRONT_MANAGED_ALL_VIEWER_POLICY_ID;
    return {
      TargetOriginId: originId,
      TrustedSigners: { Enabled: false, Quantity: 0 },
      TrustedKeyGroups: { Enabled: false, Quantity: 0 },
      ViewerProtocolPolicy: behavior.viewerProtocolPolicy,
      AllowedMethods: {
        Quantity: behavior.allowedMethods.length,
        Items: [...behavior.allowedMethods] as cloudfront.Method[],
        CachedMethods: {
          Quantity: behavior.cachedMethods.length,
          Items: [...behavior.cachedMethods] as cloudfront.Method[],
        },
      },
      SmoothStreaming: false,
      Compress: behavior.compress,
      LambdaFunctionAssociations: { Quantity: 0 },
      FunctionAssociations: functionAssociations,
      FieldLevelEncryptionId: "",
      CachePolicyId: cachePolicyId,
      ...(originRequestPolicyId ? { OriginRequestPolicyId: originRequestPolicyId } : {}),
    };
  };

  const defaultBehaviorInput = props.behaviors.find((b) => b.id === "default") ?? {
    id: "default" as const,
    pathPattern: "/*",
    allowedMethods: ["GET", "HEAD", "OPTIONS", "PUT", "POST", "PATCH", "DELETE"],
    cachedMethods: ["GET", "HEAD"],
    compress: true,
    viewerProtocolPolicy: "redirect-to-https" as const,
  };
  const orderedBehaviors = props.behaviors.filter((b) => b.id !== "default");

  const customHeaders: cloudfront.CustomHeaders =
    props.originVerifyHeaderName && resolvedVerifyHeaderValue
      ? {
          Quantity: 1,
          Items: [{
            HeaderName: props.originVerifyHeaderName,
            HeaderValue: resolvedVerifyHeaderValue,
          }],
        }
      : { Quantity: 0 };

  return {
    CallerReference: `archimancy-${props.name}`,
    Comment: `Archimancy managed CDN for ${props.domain}`,
    Enabled: true,
    HttpVersion: props.httpVersion,
    PriceClass: props.priceClass,
    Aliases: {
      Quantity: props.aliases.length,
      ...(props.aliases.length > 0 ? { Items: [...props.aliases] } : {}),
    },
    Origins: {
      Quantity: 1,
      Items: [{
        Id: originId,
        DomainName: props.domain,
        OriginPath: "",
        CustomHeaders: customHeaders,
        VpcOriginConfig: {
          VpcOriginId: props.vpcOriginId,
          OriginReadTimeout: 60,
          OriginKeepaliveTimeout: 5,
        },
        ConnectionAttempts: 3,
        ConnectionTimeout: 10,
        OriginShield: { Enabled: false },
        OriginAccessControlId: "",
      }],
    },
    DefaultCacheBehavior: mapBehavior(defaultBehaviorInput),
    CacheBehaviors: {
      Quantity: orderedBehaviors.length,
      ...(orderedBehaviors.length > 0
        ? {
            Items: orderedBehaviors.map((behavior) => ({
              PathPattern: behavior.pathPattern,
              ...mapBehavior(behavior),
            })),
          }
        : {}),
    },
    ViewerCertificate: {
      CloudFrontDefaultCertificate: false,
      ACMCertificateArn: props.certificateArn,
      SSLSupportMethod: "sni-only",
      MinimumProtocolVersion: "TLSv1.2_2021",
    },
    ...(props.webAclArn ? { WebACLId: props.webAclArn } : {}),
  };
}

/** Resolves CloudFront Function source, binding an optional Secrets Manager secret at apply time. */
export function resolveCloudFrontFunctionCode(
  props: ApplicationAwsCloudFrontFunctionProps,
  resolvedSecretValue?: string,
): string {
  if (props.code) return props.code;
  if (!props.codeTemplate) {
    throw new Error(`CloudFront Function ${props.name} requires code or codeTemplate.`);
  }
  if (!resolvedSecretValue) {
    throw new Error(`CloudFront Function ${props.name} requires secret ${props.accessControlSecretName ?? "(unspecified)"} at apply time.`);
  }
  return props.codeTemplate.replaceAll("__ARCHIMANCY_CDN_ACCESS_TOKEN__", resolvedSecretValue.replaceAll("\\", "\\\\").replaceAll("\"", "\\\""));
}

/**
 * Extracts a CDN access/verify token from an AWS Secrets Manager `SecretString`.
 * Supports both Archimancy `retained-generated-secret` JSON envelopes (`{"token":"..."}`)
 * and plain raw secret strings.
 */
export function extractCdnSecretToken(rawSecretString: string, secretId = 'secret'): string {
  const trimmed = rawSecretString.trim();
  if (!trimmed) {
    throw new Error(`AWS Secrets Manager secret ${secretId} returned an empty SecretString.`);
  }
  if (trimmed.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        const token = Reflect.get(parsed, 'token');
        if (typeof token === 'string' && token.trim().length > 0) {
          return token.trim();
        }
      }
    } catch {
      // Not valid JSON; treat as a raw secret string below.
    }
  }
  return trimmed;
}

function readSecretString(secretId: string) {
  return secretsmanager.getSecretValue({ SecretId: secretId }).pipe(
    Effect.map((response) => {
      const value = response.SecretString;
      if (!value) throw new Error(`AWS Secrets Manager secret ${secretId} returned no SecretString.`);
      const raw = typeof value === "string" ? value : Redacted.value(value as Redacted.Redacted<string>);
      return extractCdnSecretToken(raw, secretId);
    }),
  );
}

interface VpcOriginRecord {
  readonly vpcOriginId: string;
  readonly vpcOriginArn: string;
  readonly status: string;
  readonly etag: string;
  readonly endpointConfig?: cloudfront.VpcOriginEndpointConfig;
}

export interface ApplicationAwsCloudFrontVpcOriginApi<R = never> {
  readonly getVpcOrigin: (id: string) => Effect.Effect<VpcOriginRecord | undefined, unknown, R>;
  readonly findVpcOriginByName: (name: string) => Effect.Effect<string | undefined, unknown, R>;
  readonly createVpcOrigin: (config: cloudfront.VpcOriginEndpointConfig) => Effect.Effect<VpcOriginRecord, unknown, R>;
  readonly updateVpcOrigin: (id: string, etag: string, config: cloudfront.VpcOriginEndpointConfig) => Effect.Effect<VpcOriginRecord, unknown, R>;
  readonly deleteVpcOrigin: (id: string, etag: string) => Effect.Effect<void, unknown, R>;
  readonly sleep?: (ms: number) => Effect.Effect<void, never, never>;
  readonly pollIntervalMs?: number;
  readonly maxWaitMs?: number;
}

function vpcOriginEndpointConfigOf(props: ApplicationAwsCloudFrontVpcOriginProps): cloudfront.VpcOriginEndpointConfig {
  return {
    Name: props.name,
    Arn: props.albArn,
    HTTPPort: props.httpPort,
    HTTPSPort: props.httpsPort,
    OriginProtocolPolicy: props.protocolPolicy,
    OriginSslProtocols: { Quantity: 1, Items: ["TLSv1.2"] },
  };
}

function vpcOriginConfigMatches(
  existing: cloudfront.VpcOriginEndpointConfig | undefined,
  desired: cloudfront.VpcOriginEndpointConfig,
): boolean {
  return existing !== undefined
    && existing.Name === desired.Name
    && existing.Arn === desired.Arn
    && existing.HTTPPort === desired.HTTPPort
    && existing.HTTPSPort === desired.HTTPSPort
    && existing.OriginProtocolPolicy === desired.OriginProtocolPolicy;
}

export const reconcileApplicationAwsCloudFrontVpcOrigin = <R>(
  api: ApplicationAwsCloudFrontVpcOriginApi<R>,
  news: ApplicationAwsCloudFrontVpcOriginProps,
  output: ApplicationAwsCloudFrontVpcOriginState | undefined,
): Effect.Effect<ApplicationAwsCloudFrontVpcOriginState, unknown, R> => Effect.gen(function* () {
  const desiredConfig = vpcOriginEndpointConfigOf(news);
  let existing = output?.vpcOriginId ? yield* api.getVpcOrigin(output.vpcOriginId) : undefined;
  if (!existing) {
    const foundId = yield* api.findVpcOriginByName(news.name);
    if (foundId) existing = yield* api.getVpcOrigin(foundId);
  }
  let current: VpcOriginRecord;
  if (!existing) {
    current = yield* api.createVpcOrigin(desiredConfig);
  } else if (!vpcOriginConfigMatches(existing.endpointConfig, desiredConfig)) {
    current = yield* api.updateVpcOrigin(existing.vpcOriginId, existing.etag, desiredConfig);
  } else {
    current = existing;
  }

  const pollIntervalMs = api.pollIntervalMs ?? 2_000;
  const maxWaitMs = api.maxWaitMs ?? 900_000;
  const sleep = api.sleep ?? ((ms: number) => Effect.promise(() => new Promise<void>((resolve) => setTimeout(resolve, ms))));
  const maxAttempts = Math.max(1, Math.ceil(maxWaitMs / Math.max(1, pollIntervalMs)));

  for (let attempt = 0; current.status !== "Deployed"; attempt += 1) {
    if (current.status === "Failed") {
      return yield* Effect.fail(new Error(`CloudFront VPC Origin ${news.name} (${current.vpcOriginId}) entered Failed state.`));
    }
    if (attempt >= maxAttempts) {
      return yield* Effect.fail(
        new Error(`CloudFront VPC Origin ${news.name} (${current.vpcOriginId}) did not reach Deployed state within ${maxWaitMs}ms (last status: ${current.status}).`),
      );
    }
    yield* sleep(pollIntervalMs);
    const refreshed = yield* api.getVpcOrigin(current.vpcOriginId);
    if (!refreshed) {
      return yield* Effect.fail(new Error(`CloudFront VPC Origin ${news.name} (${current.vpcOriginId}) disappeared while deploying.`));
    }
    current = refreshed;
  }

  return {
    vpcOriginId: current.vpcOriginId,
    vpcOriginArn: current.vpcOriginArn,
    etag: current.etag,
  } satisfies ApplicationAwsCloudFrontVpcOriginState;
});

export const deleteApplicationAwsCloudFrontVpcOrigin = <R>(
  api: ApplicationAwsCloudFrontVpcOriginApi<R>,
  output: ApplicationAwsCloudFrontVpcOriginState,
): Effect.Effect<void, unknown, R> => Effect.gen(function* () {
  if (!output.vpcOriginId) return;
  const existing = yield* api.getVpcOrigin(output.vpcOriginId);
  if (!existing) return;
  yield* api.deleteVpcOrigin(existing.vpcOriginId, existing.etag);
});

type CloudFrontRequirements = Effect.Services<ReturnType<typeof cloudfront.getVpcOrigin>>;
type SecretsRequirements = Effect.Services<ReturnType<typeof secretsmanager.getSecretValue>>;
type Wafv2Requirements = Effect.Services<ReturnType<typeof wafv2.getIPSet>>;

const vpcOriginApi: ApplicationAwsCloudFrontVpcOriginApi<CloudFrontRequirements> = {
  getVpcOrigin: (id) => cloudfront.getVpcOrigin({ Id: id }).pipe(
    Effect.map((res): VpcOriginRecord | undefined => (res.VpcOrigin
      ? {
          vpcOriginId: res.VpcOrigin.Id,
          vpcOriginArn: res.VpcOrigin.Arn,
          status: res.VpcOrigin.Status,
          etag: res.ETag ?? "",
          endpointConfig: res.VpcOrigin.VpcOriginEndpointConfig,
        }
      : undefined)),
    Effect.catchTag("EntityNotFound", () => Effect.succeed(undefined)),
  ),
  findVpcOriginByName: (name) => Effect.gen(function* () {
    let marker: string | undefined;
    for (;;) {
      const page = yield* cloudfront.listVpcOrigins(marker ? { Marker: marker } : {});
      const matched = page.VpcOriginList?.Items?.find((item) => item.Name === name);
      if (matched) return matched.Id;
      if (!page.VpcOriginList?.IsTruncated || !page.VpcOriginList.NextMarker) return undefined;
      marker = page.VpcOriginList.NextMarker;
    }
  }),
  createVpcOrigin: (config) => cloudfront.createVpcOrigin({ VpcOriginEndpointConfig: config }).pipe(
    Effect.map((res): VpcOriginRecord => ({
      vpcOriginId: res.VpcOrigin?.Id ?? "",
      vpcOriginArn: res.VpcOrigin?.Arn ?? "",
      status: res.VpcOrigin?.Status ?? "Deploying",
      etag: res.ETag ?? "",
      ...(res.VpcOrigin?.VpcOriginEndpointConfig ? { endpointConfig: res.VpcOrigin.VpcOriginEndpointConfig } : {}),
    })),
  ),
  updateVpcOrigin: (id, etag, config) => cloudfront.updateVpcOrigin({
    Id: id,
    IfMatch: etag,
    VpcOriginEndpointConfig: config,
  }).pipe(
    Effect.map((res): VpcOriginRecord => ({
      vpcOriginId: res.VpcOrigin?.Id ?? id,
      vpcOriginArn: res.VpcOrigin?.Arn ?? "",
      status: res.VpcOrigin?.Status ?? "Deploying",
      etag: res.ETag ?? etag,
      ...(res.VpcOrigin?.VpcOriginEndpointConfig ? { endpointConfig: res.VpcOrigin.VpcOriginEndpointConfig } : {}),
    })),
  ),
  deleteVpcOrigin: (id, etag) => cloudfront.deleteVpcOrigin({ Id: id, IfMatch: etag }).pipe(
    Effect.asVoid,
    Effect.catchTag("EntityNotFound", () => Effect.void),
  ),
};

export function applicationAwsCloudFrontVpcOriginProvider() {
  return Provider.succeed(ApplicationAwsCloudFrontVpcOrigin, {
    version: 1,
    stables: ["vpcOriginId", "vpcOriginArn"],
    list: () => Effect.succeed([]),
    read: ({ output }) => (output?.vpcOriginId
      ? vpcOriginApi.getVpcOrigin(output.vpcOriginId).pipe(
          Effect.map((record) => (record
            ? { vpcOriginId: record.vpcOriginId, vpcOriginArn: record.vpcOriginArn, etag: record.etag }
            : undefined)),
          Effect.orDie,
        )
      : Effect.succeed(undefined)),
    reconcile: ({ news, output }) => reconcileApplicationAwsCloudFrontVpcOrigin(vpcOriginApi, news, output).pipe(Effect.orDie),
    delete: ({ output }) => deleteApplicationAwsCloudFrontVpcOrigin(vpcOriginApi, output).pipe(Effect.orDie),
  });
}

export interface ApplicationAwsCloudFrontFunctionApi<R = never> {
  readonly readSecret: (secretId: string) => Effect.Effect<string, unknown, R>;
  readonly describeFunction: (name: string) => Effect.Effect<ApplicationAwsCloudFrontFunctionState | undefined, unknown, R>;
  readonly createFunction: (
    name: string,
    runtime: "cloudfront-js-2.0",
    code: Uint8Array,
  ) => Effect.Effect<ApplicationAwsCloudFrontFunctionState, unknown, R>;
  readonly updateFunction: (
    name: string,
    etag: string,
    runtime: "cloudfront-js-2.0",
    code: Uint8Array,
  ) => Effect.Effect<ApplicationAwsCloudFrontFunctionState, unknown, R>;
  readonly publishFunction: (name: string, etag: string) => Effect.Effect<{ readonly functionArn?: string }, unknown, R>;
  readonly deleteFunction: (name: string, etag: string) => Effect.Effect<void, unknown, R>;
}

export const reconcileApplicationAwsCloudFrontFunction = <R>(
  api: ApplicationAwsCloudFrontFunctionApi<R>,
  news: ApplicationAwsCloudFrontFunctionProps,
  output: ApplicationAwsCloudFrontFunctionState | undefined,
): Effect.Effect<ApplicationAwsCloudFrontFunctionState, unknown, R> => Effect.gen(function* () {
  const secretVal = news.accessControlSecretName
    ? yield* api.readSecret(news.accessControlSecretName)
    : undefined;
  const source = resolveCloudFrontFunctionCode(news, secretVal);
  const codeBytes = new TextEncoder().encode(source);
  const name = output?.functionName ?? news.name;
  const existing = yield* api.describeFunction(name);
  const mutated = existing
    ? yield* api.updateFunction(name, existing.etag, news.runtime, codeBytes)
    : yield* api.createFunction(name, news.runtime, codeBytes);
  const published = yield* api.publishFunction(name, mutated.etag);
  return {
    functionName: name,
    functionArn: published.functionArn ?? mutated.functionArn,
    etag: mutated.etag,
  } satisfies ApplicationAwsCloudFrontFunctionState;
});

export const deleteApplicationAwsCloudFrontFunction = <R>(
  api: ApplicationAwsCloudFrontFunctionApi<R>,
  output: ApplicationAwsCloudFrontFunctionState,
): Effect.Effect<void, unknown, R> => Effect.gen(function* () {
  if (!output.functionName) return;
  const existing = yield* api.describeFunction(output.functionName);
  if (!existing) return;
  yield* api.deleteFunction(existing.functionName, existing.etag);
});

const cloudFrontFunctionApi: ApplicationAwsCloudFrontFunctionApi<CloudFrontRequirements | SecretsRequirements> = {
  readSecret: readSecretString,
  describeFunction: (name) => cloudfront.describeFunction({ Name: name, Stage: "DEVELOPMENT" }).pipe(
    Effect.map((res): ApplicationAwsCloudFrontFunctionState => ({
      functionName: res.FunctionSummary?.Name ?? name,
      functionArn: res.FunctionSummary?.FunctionMetadata.FunctionARN ?? "",
      etag: res.ETag ?? "",
    })),
    Effect.catchTag("NoSuchFunctionExists", () => Effect.succeed(undefined)),
  ),
  createFunction: (name, runtime, code) => cloudfront.createFunction({
    Name: name,
    FunctionConfig: {
      Comment: `Archimancy viewer access function ${name}`,
      Runtime: runtime,
    },
    FunctionCode: code,
  }).pipe(
    Effect.map((res): ApplicationAwsCloudFrontFunctionState => ({
      functionName: res.FunctionSummary?.Name ?? name,
      functionArn: res.FunctionSummary?.FunctionMetadata.FunctionARN ?? "",
      etag: res.ETag ?? "",
    })),
  ),
  updateFunction: (name, etag, runtime, code) => cloudfront.updateFunction({
    Name: name,
    IfMatch: etag,
    FunctionConfig: {
      Comment: `Archimancy viewer access function ${name}`,
      Runtime: runtime,
    },
    FunctionCode: code,
  }).pipe(
    Effect.map((res): ApplicationAwsCloudFrontFunctionState => ({
      functionName: res.FunctionSummary?.Name ?? name,
      functionArn: res.FunctionSummary?.FunctionMetadata.FunctionARN ?? "",
      etag: res.ETag ?? etag,
    })),
  ),
  publishFunction: (name, etag) => cloudfront.publishFunction({ Name: name, IfMatch: etag }).pipe(
    Effect.map((res) => ({
      ...(res.FunctionSummary?.FunctionMetadata.FunctionARN
        ? { functionArn: res.FunctionSummary.FunctionMetadata.FunctionARN }
        : {}),
    })),
  ),
  deleteFunction: (name, etag) => cloudfront.deleteFunction({ Name: name, IfMatch: etag }).pipe(
    Effect.asVoid,
    Effect.catchTag("NoSuchFunctionExists", () => Effect.void),
  ),
};

export function applicationAwsCloudFrontFunctionProvider() {
  return Provider.succeed(ApplicationAwsCloudFrontFunction, {
    version: 1,
    stables: ["functionName", "functionArn"],
    list: () => Effect.succeed([]),
    read: ({ output }) => (output?.functionName
      ? cloudFrontFunctionApi.describeFunction(output.functionName).pipe(Effect.orDie)
      : Effect.succeed(undefined)),
    reconcile: ({ news, output }) => reconcileApplicationAwsCloudFrontFunction(cloudFrontFunctionApi, news, output).pipe(Effect.orDie),
    delete: ({ output }) => deleteApplicationAwsCloudFrontFunction(cloudFrontFunctionApi, output).pipe(Effect.orDie),
  });
}

export interface ApplicationAwsWafIpSetApi<R = never> {
  readonly getIPSet: (name: string, id: string) => Effect.Effect<ApplicationAwsWafIpSetState | undefined, unknown, R>;
  readonly findIPSetByName: (name: string) => Effect.Effect<{ readonly id: string; readonly name: string } | undefined, unknown, R>;
  readonly createIPSet: (props: ApplicationAwsWafIpSetProps) => Effect.Effect<ApplicationAwsWafIpSetState, unknown, R>;
  readonly updateIPSet: (
    name: string,
    id: string,
    lockToken: string,
    addresses: readonly string[],
  ) => Effect.Effect<string, unknown, R>;
  readonly deleteIPSet: (name: string, id: string, lockToken: string) => Effect.Effect<void, unknown, R>;
}

export const reconcileApplicationAwsWafIpSet = <R>(
  api: ApplicationAwsWafIpSetApi<R>,
  news: ApplicationAwsWafIpSetProps,
  output: ApplicationAwsWafIpSetState | undefined,
): Effect.Effect<ApplicationAwsWafIpSetState, unknown, R> => Effect.gen(function* () {
  let existing = output?.ipSetId ? yield* api.getIPSet(news.name, output.ipSetId) : undefined;
  if (!existing) {
    const found = yield* api.findIPSetByName(news.name);
    if (found) existing = yield* api.getIPSet(found.name, found.id);
  }
  if (existing) {
    const nextLockToken = yield* api.updateIPSet(news.name, existing.ipSetId, existing.lockToken, news.addresses);
    return {
      ipSetId: existing.ipSetId,
      ipSetArn: existing.ipSetArn,
      lockToken: nextLockToken || existing.lockToken,
    } satisfies ApplicationAwsWafIpSetState;
  }
  return yield* api.createIPSet(news);
});

export const deleteApplicationAwsWafIpSet = <R>(
  api: ApplicationAwsWafIpSetApi<R>,
  name: string,
  output: ApplicationAwsWafIpSetState,
): Effect.Effect<void, unknown, R> => Effect.gen(function* () {
  if (!output.ipSetId) return;
  const existing = yield* api.getIPSet(name, output.ipSetId);
  if (!existing) return;
  yield* api.deleteIPSet(name, existing.ipSetId, existing.lockToken);
});

const wafIpSetApi: ApplicationAwsWafIpSetApi<Wafv2Requirements> = {
  getIPSet: (name, id) => wafv2.getIPSet({ Name: name, Scope: "CLOUDFRONT", Id: id }).pipe(
    Effect.map((res): ApplicationAwsWafIpSetState | undefined => (res.IPSet
      ? {
          ipSetId: res.IPSet.Id,
          ipSetArn: res.IPSet.ARN,
          lockToken: res.LockToken ?? "",
        }
      : undefined)),
    Effect.catchTag("WAFNonexistentItemException", () => Effect.succeed(undefined)),
  ),
  findIPSetByName: (name) => Effect.gen(function* () {
    let nextMarker: string | undefined;
    for (;;) {
      const page = yield* wafv2.listIPSets({ Scope: "CLOUDFRONT", ...(nextMarker ? { NextMarker: nextMarker } : {}) });
      const matched = page.IPSets?.find((item) => item.Name === name && item.Id);
      if (matched?.Id && matched.Name) return { id: matched.Id, name: matched.Name };
      if (!page.NextMarker) return undefined;
      nextMarker = page.NextMarker;
    }
  }),
  createIPSet: (props) => wafv2.createIPSet({
    Name: props.name,
    Scope: "CLOUDFRONT",
    IPAddressVersion: props.ipAddressVersion,
    Addresses: [...props.addresses],
  }).pipe(
    Effect.map((res): ApplicationAwsWafIpSetState => ({
      ipSetId: res.Summary?.Id ?? "",
      ipSetArn: res.Summary?.ARN ?? "",
      lockToken: res.Summary?.LockToken ?? "",
    })),
  ),
  updateIPSet: (name, id, lockToken, addresses) => wafv2.updateIPSet({
    Name: name,
    Scope: "CLOUDFRONT",
    Id: id,
    LockToken: lockToken,
    Addresses: [...addresses],
  }).pipe(
    Effect.map((res) => res.NextLockToken ?? lockToken),
  ),
  deleteIPSet: (name, id, lockToken) => wafv2.deleteIPSet({
    Name: name,
    Scope: "CLOUDFRONT",
    Id: id,
    LockToken: lockToken,
  }).pipe(
    Effect.asVoid,
    Effect.catchTag("WAFNonexistentItemException", () => Effect.void),
  ),
};

export function applicationAwsWafIpSetProvider() {
  return Provider.succeed(ApplicationAwsWafIpSet, {
    version: 1,
    stables: ["ipSetId", "ipSetArn"],
    list: () => Effect.succeed([]),
    read: ({ olds, output }) => (output?.ipSetId && olds?.name
      ? wafIpSetApi.getIPSet(olds.name, output.ipSetId).pipe(Effect.orDie)
      : Effect.succeed(output)),
    reconcile: ({ news, output }) => reconcileApplicationAwsWafIpSet(wafIpSetApi, news, output).pipe(Effect.orDie),
    delete: ({ olds, output }) => deleteApplicationAwsWafIpSet(wafIpSetApi, olds.name, output).pipe(Effect.orDie),
  });
}

function wafWebAclRulesOf(props: ApplicationAwsWafWebAclProps): wafv2.Rule[] {
  return props.allowIpSetArns.map((arn, index) => ({
    Name: `allow-ip-set-${index + 1}`,
    Priority: index + 1,
    Action: { Allow: {} },
    Statement: { IPSetReferenceStatement: { ARN: arn } },
    VisibilityConfig: {
      SampledRequestsEnabled: true,
      CloudWatchMetricsEnabled: true,
      MetricName: `AllowIpSet${index + 1}`,
    },
  }));
}

function wafWebAclVisibilityOf(name: string): wafv2.VisibilityConfig {
  return {
    SampledRequestsEnabled: true,
    CloudWatchMetricsEnabled: true,
    MetricName: name.replace(/[^A-Za-z0-9]/gu, ""),
  };
}

export interface ApplicationAwsWafWebAclApi<R = never> {
  readonly getWebACL: (name: string, id: string) => Effect.Effect<ApplicationAwsWafWebAclState | undefined, unknown, R>;
  readonly findWebACLByName: (name: string) => Effect.Effect<{ readonly id: string; readonly name: string } | undefined, unknown, R>;
  readonly createWebACL: (props: ApplicationAwsWafWebAclProps) => Effect.Effect<ApplicationAwsWafWebAclState, unknown, R>;
  readonly updateWebACL: (
    props: ApplicationAwsWafWebAclProps,
    id: string,
    lockToken: string,
  ) => Effect.Effect<string, unknown, R>;
  readonly deleteWebACL: (name: string, id: string, lockToken: string) => Effect.Effect<void, unknown, R>;
}

export const reconcileApplicationAwsWafWebAcl = <R>(
  api: ApplicationAwsWafWebAclApi<R>,
  news: ApplicationAwsWafWebAclProps,
  output: ApplicationAwsWafWebAclState | undefined,
): Effect.Effect<ApplicationAwsWafWebAclState, unknown, R> => Effect.gen(function* () {
  let existing = output?.webAclId ? yield* api.getWebACL(news.name, output.webAclId) : undefined;
  if (!existing) {
    const found = yield* api.findWebACLByName(news.name);
    if (found) existing = yield* api.getWebACL(found.name, found.id);
  }
  if (existing) {
    const nextLockToken = yield* api.updateWebACL(news, existing.webAclId, existing.lockToken);
    return {
      webAclId: existing.webAclId,
      webAclArn: existing.webAclArn,
      lockToken: nextLockToken || existing.lockToken,
    } satisfies ApplicationAwsWafWebAclState;
  }
  return yield* api.createWebACL(news);
});

export const deleteApplicationAwsWafWebAcl = <R>(
  api: ApplicationAwsWafWebAclApi<R>,
  name: string,
  output: ApplicationAwsWafWebAclState,
): Effect.Effect<void, unknown, R> => Effect.gen(function* () {
  if (!output.webAclId) return;
  const existing = yield* api.getWebACL(name, output.webAclId);
  if (!existing) return;
  yield* api.deleteWebACL(name, existing.webAclId, existing.lockToken);
});

const wafWebAclApi: ApplicationAwsWafWebAclApi<Wafv2Requirements> = {
  getWebACL: (name, id) => wafv2.getWebACL({ Name: name, Scope: "CLOUDFRONT", Id: id }).pipe(
    Effect.map((res): ApplicationAwsWafWebAclState | undefined => (res.WebACL
      ? {
          webAclId: res.WebACL.Id,
          webAclArn: res.WebACL.ARN,
          lockToken: res.LockToken ?? "",
        }
      : undefined)),
    Effect.catchTag("WAFNonexistentItemException", () => Effect.succeed(undefined)),
  ),
  findWebACLByName: (name) => Effect.gen(function* () {
    let nextMarker: string | undefined;
    for (;;) {
      const page = yield* wafv2.listWebACLs({ Scope: "CLOUDFRONT", ...(nextMarker ? { NextMarker: nextMarker } : {}) });
      const matched = page.WebACLs?.find((item) => item.Name === name && item.Id);
      if (matched?.Id && matched.Name) return { id: matched.Id, name: matched.Name };
      if (!page.NextMarker) return undefined;
      nextMarker = page.NextMarker;
    }
  }),
  createWebACL: (props) => wafv2.createWebACL({
    Name: props.name,
    Scope: "CLOUDFRONT",
    DefaultAction: { Block: {} },
    VisibilityConfig: wafWebAclVisibilityOf(props.name),
    Rules: wafWebAclRulesOf(props),
  }).pipe(
    Effect.map((res): ApplicationAwsWafWebAclState => ({
      webAclId: res.Summary?.Id ?? "",
      webAclArn: res.Summary?.ARN ?? "",
      lockToken: res.Summary?.LockToken ?? "",
    })),
  ),
  updateWebACL: (props, id, lockToken) => wafv2.updateWebACL({
    Name: props.name,
    Scope: "CLOUDFRONT",
    Id: id,
    DefaultAction: { Block: {} },
    VisibilityConfig: wafWebAclVisibilityOf(props.name),
    Rules: wafWebAclRulesOf(props),
    LockToken: lockToken,
  }).pipe(
    Effect.map((res) => res.NextLockToken ?? lockToken),
  ),
  deleteWebACL: (name, id, lockToken) => wafv2.deleteWebACL({
    Name: name,
    Scope: "CLOUDFRONT",
    Id: id,
    LockToken: lockToken,
  }).pipe(
    Effect.asVoid,
    Effect.catchTag("WAFNonexistentItemException", () => Effect.void),
  ),
};

export function applicationAwsWafWebAclProvider() {
  return Provider.succeed(ApplicationAwsWafWebAcl, {
    version: 1,
    stables: ["webAclId", "webAclArn"],
    list: () => Effect.succeed([]),
    read: ({ olds, output }) => (output?.webAclId && olds?.name
      ? wafWebAclApi.getWebACL(olds.name, output.webAclId).pipe(Effect.orDie)
      : Effect.succeed(output)),
    reconcile: ({ news, output }) => reconcileApplicationAwsWafWebAcl(wafWebAclApi, news, output).pipe(Effect.orDie),
    delete: ({ olds, output }) => deleteApplicationAwsWafWebAcl(wafWebAclApi, olds.name, output).pipe(Effect.orDie),
  });
}

interface DistributionConfigRecord {
  readonly id: string;
  readonly etag: string;
  readonly config: cloudfront.DistributionConfig;
}

export interface ApplicationAwsCloudFrontDistributionApi<R = never> {
  readonly readSecret: (secretId: string) => Effect.Effect<string, unknown, R>;
  readonly getDistribution: (id: string) => Effect.Effect<ApplicationAwsCloudFrontDistributionState | undefined, unknown, R>;
  readonly getDistributionConfig: (id: string) => Effect.Effect<DistributionConfigRecord | undefined, unknown, R>;
  readonly findDistributionByDomainOrComment: (domain: string, comment: string) => Effect.Effect<string | undefined, unknown, R>;
  readonly createDistribution: (config: cloudfront.DistributionConfig) => Effect.Effect<ApplicationAwsCloudFrontDistributionState, unknown, R>;
  readonly updateDistribution: (
    id: string,
    etag: string,
    config: cloudfront.DistributionConfig,
  ) => Effect.Effect<ApplicationAwsCloudFrontDistributionState, unknown, R>;
  readonly deleteDistribution: (id: string, etag: string) => Effect.Effect<void, unknown, R>;
}

export const reconcileApplicationAwsCloudFrontDistribution = <R>(
  api: ApplicationAwsCloudFrontDistributionApi<R>,
  news: ApplicationAwsCloudFrontDistributionProps,
  output: ApplicationAwsCloudFrontDistributionState | undefined,
): Effect.Effect<ApplicationAwsCloudFrontDistributionState, unknown, R> => Effect.gen(function* () {
  const verifyHeaderValue = news.verifyHeaderSecretName
    ? yield* api.readSecret(news.verifyHeaderSecretName)
    : undefined;
  const desiredConfig = buildCloudFrontDistributionConfig(news, verifyHeaderValue);

  let existing = output?.distributionId ? yield* api.getDistributionConfig(output.distributionId) : undefined;
  if (!existing) {
    const comment = typeof desiredConfig.Comment === "string" ? desiredConfig.Comment : Redacted.value(desiredConfig.Comment);
    const foundId = yield* api.findDistributionByDomainOrComment(news.domain, comment);
    if (foundId) existing = yield* api.getDistributionConfig(foundId);
  }
  if (existing) {
    const updateConfig: cloudfront.DistributionConfig = {
      ...existing.config,
      ...desiredConfig,
      CallerReference: existing.config.CallerReference || desiredConfig.CallerReference,
      DefaultRootObject: existing.config.DefaultRootObject ?? "",
      OriginGroups: existing.config.OriginGroups ?? { Quantity: 0 },
      CustomErrorResponses: existing.config.CustomErrorResponses ?? { Quantity: 0 },
      Logging: desiredConfig.Logging ?? existing.config.Logging ?? {
        Enabled: false,
        IncludeCookies: false,
        Bucket: "",
        Prefix: "",
      },
      Restrictions: existing.config.Restrictions ?? {
        GeoRestriction: { RestrictionType: "none", Quantity: 0 },
      },
      WebACLId: desiredConfig.WebACLId ?? existing.config.WebACLId ?? "",
      IsIPV6Enabled: existing.config.IsIPV6Enabled ?? true,
    };
    return yield* api.updateDistribution(existing.id, existing.etag, updateConfig);
  }
  return yield* api.createDistribution(desiredConfig);
});

export const deleteApplicationAwsCloudFrontDistribution = <R>(
  api: ApplicationAwsCloudFrontDistributionApi<R>,
  output: ApplicationAwsCloudFrontDistributionState,
): Effect.Effect<void, unknown, R> => Effect.gen(function* () {
  if (!output.distributionId) return;
  const existing = yield* api.getDistributionConfig(output.distributionId);
  if (!existing) return;
  let etag = existing.etag;
  if (existing.config.Enabled) {
    const disabled = yield* api.updateDistribution(existing.id, etag, { ...existing.config, Enabled: false });
    etag = disabled.etag;
  }
  yield* api.deleteDistribution(existing.id, etag);
});

const cloudFrontDistributionApi: ApplicationAwsCloudFrontDistributionApi<CloudFrontRequirements | SecretsRequirements> = {
  readSecret: readSecretString,
  getDistribution: (id) => cloudfront.getDistribution({ Id: id }).pipe(
    Effect.map((res): ApplicationAwsCloudFrontDistributionState | undefined => (res.Distribution
      ? {
          distributionId: res.Distribution.Id,
          distributionArn: res.Distribution.ARN,
          domainName: res.Distribution.DomainName,
          etag: res.ETag ?? "",
        }
      : undefined)),
    Effect.catchTag("NoSuchDistribution", () => Effect.succeed(undefined)),
  ),
  getDistributionConfig: (id) => cloudfront.getDistributionConfig({ Id: id }).pipe(
    Effect.map((res): DistributionConfigRecord | undefined => (res.DistributionConfig
      ? {
          id,
          etag: res.ETag ?? "",
          config: res.DistributionConfig,
        }
      : undefined)),
    Effect.catchTag("NoSuchDistribution", () => Effect.succeed(undefined)),
  ),
  findDistributionByDomainOrComment: (domain, comment) => Effect.gen(function* () {
    let marker: string | undefined;
    for (;;) {
      const page = yield* cloudfront.listDistributions(marker ? { Marker: marker } : {});
      const matched = page.DistributionList?.Items?.find(
        (item) => item.Aliases?.Items?.includes(domain) || item.Comment === comment,
      );
      if (matched) return matched.Id;
      if (!page.DistributionList?.IsTruncated || !page.DistributionList.NextMarker) return undefined;
      marker = page.DistributionList.NextMarker;
    }
  }),
  createDistribution: (config) => cloudfront.createDistribution({ DistributionConfig: config }).pipe(
    Effect.map((res): ApplicationAwsCloudFrontDistributionState => ({
      distributionId: res.Distribution?.Id ?? "",
      distributionArn: res.Distribution?.ARN ?? "",
      domainName: res.Distribution?.DomainName ?? "",
      etag: res.ETag ?? "",
    })),
  ),
  updateDistribution: (id, etag, config) => cloudfront.updateDistribution({
    Id: id,
    IfMatch: etag,
    DistributionConfig: config,
  }).pipe(
    Effect.map((res): ApplicationAwsCloudFrontDistributionState => ({
      distributionId: res.Distribution?.Id ?? id,
      distributionArn: res.Distribution?.ARN ?? "",
      domainName: res.Distribution?.DomainName ?? "",
      etag: res.ETag ?? etag,
    })),
  ),
  deleteDistribution: (id, etag) => cloudfront.deleteDistribution({ Id: id, IfMatch: etag }).pipe(
    Effect.asVoid,
    Effect.catchTag("NoSuchDistribution", () => Effect.void),
  ),
};

export function applicationAwsCloudFrontDistributionProvider() {
  return Provider.succeed(ApplicationAwsCloudFrontDistribution, {
    version: 1,
    stables: ["distributionId", "distributionArn", "domainName"],
    list: () => Effect.succeed([]),
    read: ({ output }) => (output?.distributionId
      ? cloudFrontDistributionApi.getDistribution(output.distributionId).pipe(Effect.orDie)
      : Effect.succeed(undefined)),
    reconcile: ({ news, output }) => reconcileApplicationAwsCloudFrontDistribution(cloudFrontDistributionApi, news, output).pipe(Effect.orDie),
    delete: ({ output }) => deleteApplicationAwsCloudFrontDistribution(cloudFrontDistributionApi, output).pipe(Effect.orDie),
  });
}

export interface ApplicationAwsCloudFrontCachePolicyApi<R = never> {
  readonly getCachePolicyConfig: (id: string) => Effect.Effect<{
    readonly id: string;
    readonly etag: string;
    readonly config: cloudfront.CachePolicyConfig;
  } | undefined, unknown, R>;
  readonly findCachePolicyByName: (name: string) => Effect.Effect<string | undefined, unknown, R>;
  readonly createCachePolicy: (config: cloudfront.CachePolicyConfig) => Effect.Effect<ApplicationAwsCloudFrontCachePolicyState, unknown, R>;
  readonly updateCachePolicy: (
    id: string,
    etag: string,
    config: cloudfront.CachePolicyConfig,
  ) => Effect.Effect<ApplicationAwsCloudFrontCachePolicyState, unknown, R>;
  readonly deleteCachePolicy: (id: string, etag: string) => Effect.Effect<void, unknown, R>;
}

export const reconcileApplicationAwsCloudFrontCachePolicy = <R>(
  api: ApplicationAwsCloudFrontCachePolicyApi<R>,
  news: ApplicationAwsCloudFrontCachePolicyProps,
  output: ApplicationAwsCloudFrontCachePolicyState | undefined,
): Effect.Effect<ApplicationAwsCloudFrontCachePolicyState, unknown, R> => Effect.gen(function* () {
  const desiredConfig = buildCloudFrontCachePolicyConfig(news);
  let existing = output?.cachePolicyId ? yield* api.getCachePolicyConfig(output.cachePolicyId) : undefined;
  if (!existing) {
    const foundId = yield* api.findCachePolicyByName(news.name);
    if (foundId) existing = yield* api.getCachePolicyConfig(foundId);
  }
  if (existing) {
    return yield* api.updateCachePolicy(existing.id, existing.etag, desiredConfig);
  }
  return yield* api.createCachePolicy(desiredConfig);
});

export const deleteApplicationAwsCloudFrontCachePolicy = <R>(
  api: ApplicationAwsCloudFrontCachePolicyApi<R>,
  output: ApplicationAwsCloudFrontCachePolicyState,
): Effect.Effect<void, unknown, R> => Effect.gen(function* () {
  if (!output.cachePolicyId) return;
  const existing = yield* api.getCachePolicyConfig(output.cachePolicyId);
  if (!existing) return;
  yield* api.deleteCachePolicy(existing.id, existing.etag);
});

const cloudFrontCachePolicyApi: ApplicationAwsCloudFrontCachePolicyApi<CloudFrontRequirements> = {
  getCachePolicyConfig: (id) => cloudfront.getCachePolicyConfig({ Id: id }).pipe(
    Effect.map((res) => (res.CachePolicyConfig
      ? {
          id,
          etag: res.ETag ?? "",
          config: res.CachePolicyConfig,
        }
      : undefined)),
    Effect.catchTag("NoSuchCachePolicy", () => Effect.succeed(undefined)),
  ),
  findCachePolicyByName: (name) => Effect.gen(function* () {
    let marker: string | undefined;
    for (;;) {
      const page = yield* cloudfront.listCachePolicies({ Type: "custom", ...(marker ? { Marker: marker } : {}) });
      const matched = page.CachePolicyList?.Items?.find((item) => item.CachePolicy.CachePolicyConfig.Name === name);
      if (matched) return matched.CachePolicy.Id;
      if (!page.CachePolicyList?.NextMarker) return undefined;
      marker = page.CachePolicyList.NextMarker;
    }
  }),
  createCachePolicy: (config) => cloudfront.createCachePolicy({ CachePolicyConfig: config }).pipe(
    Effect.map((res): ApplicationAwsCloudFrontCachePolicyState => ({
      cachePolicyId: res.CachePolicy?.Id ?? "",
      name: res.CachePolicy?.CachePolicyConfig.Name ?? config.Name,
      etag: res.ETag ?? "",
    })),
  ),
  updateCachePolicy: (id, etag, config) => cloudfront.updateCachePolicy({
    Id: id,
    IfMatch: etag,
    CachePolicyConfig: config,
  }).pipe(
    Effect.map((res): ApplicationAwsCloudFrontCachePolicyState => ({
      cachePolicyId: res.CachePolicy?.Id ?? id,
      name: res.CachePolicy?.CachePolicyConfig.Name ?? config.Name,
      etag: res.ETag ?? etag,
    })),
  ),
  deleteCachePolicy: (id, etag) => cloudfront.deleteCachePolicy({ Id: id, IfMatch: etag }).pipe(
    Effect.asVoid,
    Effect.catchTag("NoSuchCachePolicy", () => Effect.void),
  ),
};

export function applicationAwsCloudFrontCachePolicyProvider() {
  return Provider.succeed(ApplicationAwsCloudFrontCachePolicy, {
    version: 1,
    stables: ["cachePolicyId", "name"],
    list: () => Effect.succeed([]),
    read: ({ output }) => (output?.cachePolicyId
      ? cloudFrontCachePolicyApi.getCachePolicyConfig(output.cachePolicyId).pipe(
          Effect.map((record) => (record
            ? { cachePolicyId: record.id, name: record.config.Name, etag: record.etag }
            : undefined)),
          Effect.orDie,
        )
      : Effect.succeed(undefined)),
    reconcile: ({ news, output }) => reconcileApplicationAwsCloudFrontCachePolicy(cloudFrontCachePolicyApi, news, output).pipe(Effect.orDie),
    delete: ({ output }) => deleteApplicationAwsCloudFrontCachePolicy(cloudFrontCachePolicyApi, output).pipe(Effect.orDie),
  });
}

export const applicationAwsCdnResources = [
  ApplicationAwsCloudFrontVpcOrigin,
  ApplicationAwsCloudFrontFunction,
  ApplicationAwsCloudFrontCachePolicy,
  ApplicationAwsWafIpSet,
  ApplicationAwsWafWebAcl,
  ApplicationAwsCloudFrontDistribution,
] as const;

export function applicationAwsCdnProviderLayer() {
  return EffectLayer.mergeAll(
    applicationAwsCloudFrontVpcOriginProvider(),
    applicationAwsCloudFrontFunctionProvider(),
    applicationAwsCloudFrontCachePolicyProvider(),
    applicationAwsWafIpSetProvider(),
    applicationAwsWafWebAclProvider(),
    applicationAwsCloudFrontDistributionProvider(),
  );
}
