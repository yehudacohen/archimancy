import { randomUUID } from 'node:crypto';
import {
  type ApplicationCdnInvalidationResult,
  type ApplicationCdnRuntime,
  createLocalNoopCdnRuntime,
  normalizeApplicationCdnOrigin,
  normalizeApplicationCdnPaths,
  resolveApplicationCdnAssetUrl,
} from '@archimancy/archimancy/cdn-runtime';
import {
  type AwsSigV4Credentials,
  type AwsSigV4CredentialsProvider,
  signAwsSigV4Request,
} from '@archimancy/archimancy/lakehouse-iceberg-runtime';
import { fromNodeProviderChain } from '@aws-sdk/credential-providers';

export interface AwsCloudFrontCdnRuntimeOptions {
  /** CloudFront distribution ID (e.g. `E1234567890ABC`). */
  readonly distributionId: string;
  /** Optional public HTTPS origin served by the distribution (e.g. `https://app.example.com`). */
  readonly publicOrigin?: string;
  /** AWS SigV4 region for CloudFront control-plane calls (defaults to `us-east-1`). */
  readonly region?: string;
  /** CloudFront API endpoint override for deterministic tests (defaults to `https://cloudfront.amazonaws.com`). */
  readonly endpoint?: string;
  /** AWS credential provider; defaults to `@aws-sdk/credential-providers` node chain (supports EKS Pod Identity). */
  readonly credentials?: AwsSigV4CredentialsProvider;
  /** Optional fetch implementation for deterministic unit tests. */
  readonly fetch?: (...args: Parameters<typeof globalThis.fetch>) => ReturnType<typeof globalThis.fetch>;
  /** Optional clock source for deterministic SigV4 signing tests. */
  readonly now?: () => Date;
  /** Optional caller-reference generator for deterministic XML payload tests. */
  readonly callerReference?: () => string;
  /** Request timeout in milliseconds (defaults to 10_000). */
  readonly timeoutMs?: number;
}

export class AwsCloudFrontInvalidationError extends Error {
  readonly status: number;
  readonly awsCode?: string | undefined;

  constructor(message: string, options: { readonly status: number; readonly awsCode?: string; readonly cause?: unknown }) {
    super(message, options.cause !== undefined ? { cause: options.cause } : undefined);
    this.name = 'AwsCloudFrontInvalidationError';
    this.status = options.status;
    if (options.awsCode !== undefined) this.awsCode = options.awsCode;
  }
}

const CLOUDFRONT_API_VERSION = '2020-05-31';
const DEFAULT_CLOUDFRONT_ENDPOINT = 'https://cloudfront.amazonaws.com';
const DEFAULT_CLOUDFRONT_REGION = 'us-east-1';
const DEFAULT_TIMEOUT_MS = 10_000;
const DISTRIBUTION_ID_PATTERN = /^[A-Z0-9]{8,32}$/u;

/** Builds the canonical CloudFront `CreateInvalidation` XML batch payload. */
export function buildCloudFrontInvalidationXml(paths: readonly string[], callerReference: string): string {
  const normalized = normalizeApplicationCdnPaths(paths);
  if (normalized.length === 0) {
    throw new Error('CloudFront invalidation batch requires at least one path.');
  }
  const ref = callerReference.trim();
  if (!ref || ref.length > 128) {
    throw new Error('CloudFront invalidation callerReference must be 1-128 non-empty characters.');
  }
  const items = normalized.map((path) => `<Path>${escapeXml(path)}</Path>`).join('');
  return `<?xml version="1.0" encoding="UTF-8"?>`
    + `<InvalidationBatch xmlns="http://cloudfront.amazonaws.com/doc/${CLOUDFRONT_API_VERSION}/">`
    + `<Paths><Quantity>${normalized.length}</Quantity><Items>${items}</Items></Paths>`
    + `<CallerReference>${escapeXml(ref)}</CallerReference>`
    + `</InvalidationBatch>`;
}

/** Creates an AWS CloudFront CDN runtime backed by SigV4-signed `CreateInvalidation` requests. */
export function createAwsCloudFrontCdnRuntime(options: AwsCloudFrontCdnRuntimeOptions): ApplicationCdnRuntime {
  const distributionId = options.distributionId.trim();
  if (!DISTRIBUTION_ID_PATTERN.test(distributionId)) {
    throw new Error(`Invalid CloudFront distributionId ${JSON.stringify(options.distributionId)}.`);
  }
  const publicOrigin = normalizeApplicationCdnOrigin(options.publicOrigin);
  const endpoint = normalizeEndpoint(options.endpoint ?? DEFAULT_CLOUDFRONT_ENDPOINT);
  const region = (options.region ?? DEFAULT_CLOUDFRONT_REGION).trim();
  if (!/^[a-z]{2}(?:-[a-z]+)+-\d$/u.test(region)) {
    throw new Error(`Invalid AWS CloudFront region ${JSON.stringify(region)}.`);
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60_000) {
    throw new Error('CloudFront invalidation timeoutMs must be an integer between 100 and 60000.');
  }
  const fetchFn = options.fetch ?? globalThis.fetch;
  const now = options.now ?? (() => new Date());
  const callerReference = options.callerReference ?? (() => `archimancy-${randomUUID()}`);
  const resolveCredentials: AwsSigV4CredentialsProvider = options.credentials ?? defaultAwsCredentialsProvider();

  return Object.freeze({
    provider: 'aws-cloudfront',
    ...(publicOrigin ? { publicOrigin } : {}),
    async invalidatePaths(paths: readonly string[]): Promise<ApplicationCdnInvalidationResult> {
      const normalized = normalizeApplicationCdnPaths(paths);
      if (normalized.length === 0) {
        return Object.freeze({
          invalidated: false,
          paths: normalized,
          provider: 'aws-cloudfront',
        });
      }
      const url = `${endpoint}/${CLOUDFRONT_API_VERSION}/distribution/${encodeURIComponent(distributionId)}/invalidation`;
      const body = buildCloudFrontInvalidationXml(normalized, callerReference());
      const credentials = await resolveCredentials();
      const signedHeaders = signAwsSigV4Request({
        method: 'POST',
        url,
        headers: { 'content-type': 'application/xml' },
        body,
        region,
        service: 'cloudfront',
        credentials,
        now: now(),
      });
      const response = await fetchFn(url, {
        method: 'POST',
        headers: signedHeaders,
        body,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const responseBody = await response.text();
      if (!response.ok) {
        const awsCode = extractXmlTag(responseBody, 'Code');
        throw new AwsCloudFrontInvalidationError(
          `CloudFront CreateInvalidation failed with HTTP ${response.status}${awsCode ? ` (${awsCode})` : ''}.`,
          { status: response.status, ...(awsCode ? { awsCode } : {}) },
        );
      }
      const invalidationId = extractXmlTag(responseBody, 'Id');
      return Object.freeze({
        invalidated: true,
        paths: normalized,
        ...(invalidationId ? { invalidationId } : {}),
        provider: 'aws-cloudfront',
      });
    },
    assetUrl(path: string): string {
      return resolveApplicationCdnAssetUrl(path, publicOrigin);
    },
  });
}

/**
 * Resolves a CDN runtime from standard Archimancy runtime environment variables,
 * falling back transparently to the local no-op CDN provider when unconfigured.
 */
export function createAwsCloudFrontCdnRuntimeFromEnvironment(
  env: Readonly<Record<string, string | undefined>> = process.env,
  overrides: Partial<Omit<AwsCloudFrontCdnRuntimeOptions, 'distributionId'>> = {},
): ApplicationCdnRuntime {
  const provider = env.ARCHIMANCY_CDN_PROVIDER?.trim().toLowerCase();
  const distributionId = env.ARCHIMANCY_CDN_CLOUDFRONT_DISTRIBUTION_ID?.trim();
  const publicOrigin = overrides.publicOrigin ?? env.ARCHIMANCY_CDN_PUBLIC_ORIGIN?.trim();
  if (provider === 'local' || (!provider && !distributionId)) {
    return createLocalNoopCdnRuntime({ ...(publicOrigin ? { publicOrigin } : {}) });
  }
  if (provider !== undefined && provider !== 'aws-cloudfront') {
    throw new Error(`Unsupported ARCHIMANCY_CDN_PROVIDER ${JSON.stringify(provider)}. Expected "local" or "aws-cloudfront".`);
  }
  if (!distributionId) {
    throw new Error('ARCHIMANCY_CDN_CLOUDFRONT_DISTRIBUTION_ID is required when ARCHIMANCY_CDN_PROVIDER=aws-cloudfront.');
  }
  const endpoint = overrides.endpoint ?? env.ARCHIMANCY_CDN_ENDPOINT?.trim();
  return createAwsCloudFrontCdnRuntime({
    ...overrides,
    distributionId,
    ...(publicOrigin ? { publicOrigin } : {}),
    ...(endpoint ? { endpoint } : {}),
  });
}

function defaultAwsCredentialsProvider(): AwsSigV4CredentialsProvider {
  const chain = fromNodeProviderChain();
  return async (): Promise<AwsSigV4Credentials> => {
    const resolved = await chain();
    return {
      accessKeyId: resolved.accessKeyId,
      secretAccessKey: resolved.secretAccessKey,
      ...(resolved.sessionToken ? { sessionToken: resolved.sessionToken } : {}),
    };
  };
}

function normalizeEndpoint(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch (cause) {
    throw new Error(`Invalid CloudFront API endpoint ${JSON.stringify(raw)}.`, { cause });
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
    throw new Error('CloudFront API endpoint must be an http(s) URL without embedded credentials.');
  }
  return parsed.origin + parsed.pathname.replace(/\/+$/u, '');
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&apos;');
}

function extractXmlTag(xml: string, tag: string): string | undefined {
  const match = new RegExp(`<${tag}>([^<]+)</${tag}>`, 'u').exec(xml);
  return match?.[1]?.trim() || undefined;
}
