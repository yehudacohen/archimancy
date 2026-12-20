import type { ApplicationCdnViewerAccessPolicy } from '@archimancy/archimancy/cdn-runtime';
import type { ApplicationAwsService, DeploymentJsonObject } from '@archimancy/deployment-contract';

type AddCdnResource = (
  id: string,
  service: ApplicationAwsService,
  type: string,
  name: string,
  configuration: DeploymentJsonObject,
  outputs: readonly string[],
) => string;

export interface ApplicationAwsProductCdnOriginSpec {
  /** Private internal ALB or NLB ARN connected through a CloudFront VPC Origin. */
  readonly kind: 'vpc-origin';
  readonly albArn: string;
  readonly httpPort?: number;
  readonly httpsPort?: number;
  readonly protocolPolicy?: 'https-only' | 'match-viewer' | 'http-only';
  /** Optional custom origin-verification header injected by CloudFront (secret resolved at apply time). */
  readonly originVerifyHeader?: {
    readonly headerName?: string;
    readonly secretName: string;
  };
}

export interface ApplicationAwsProductCdnSpec {
  /** Public domain served by CloudFront (same-origin across assets, object publications, and dynamic routes). */
  readonly domain: string;
  /** Optional product-owned Route 53 hosted zone for creating the CloudFront ALIAS record. */
  readonly zone?: { readonly domain: string; readonly hostedZoneId: string };
  /** Existing us-east-1 ACM certificate ARN; omitted to provision one in us-east-1. */
  readonly acmCertificateArn?: string;
  readonly origin: ApplicationAwsProductCdnOriginSpec;
  readonly viewerAccess: ApplicationCdnViewerAccessPolicy;
  readonly priceClass?: 'PriceClass_100' | 'PriceClass_200' | 'PriceClass_All';
  /** Optional custom session cookie names that bypass edge caching on object publication paths. */
  readonly sessionCookieNames?: readonly string[];
  // Optional neutral public path patterns for edge-cached object publications
  // (for example `['/images/*']`). When provided, replaces the legacy
  // `/__archimancy/v1/objects/*/publications/*` CloudFront behavior pattern.
  readonly publicationPathPatterns?: readonly string[];
  /** Kubernetes ServiceAccount granted strictly scoped `cloudfront:CreateInvalidation` via Pod Identity. */
  readonly serviceAccount?: string;
}

export interface ApplicationCloudFrontBehaviorSpec {
  readonly id: 'assets' | 'object-publications' | 'default';
  readonly pathPattern: string;
  readonly allowedMethods: readonly string[];
  readonly cachedMethods: readonly string[];
  readonly compress: boolean;
  readonly viewerProtocolPolicy: 'redirect-to-https';
  readonly cachePolicy: {
    readonly minTtlSeconds: number;
    readonly defaultTtlSeconds: number;
    readonly maxTtlSeconds: number;
    readonly honorOriginCacheControl: boolean;
    readonly enableAcceptEncodingGzip: boolean;
    readonly enableAcceptEncodingBrotli: boolean;
    readonly headers: 'none' | 'allowlist';
    readonly headerAllowlist?: readonly string[];
    readonly cookies: 'none' | 'allowlist' | 'all';
    readonly cookieAllowlist?: readonly string[];
    readonly queryStrings: 'none' | 'all';
    readonly bypassOnAuthorizationOrSessionCookie?: boolean;
  };
  readonly originRequestPolicy: {
    readonly headers: 'none' | 'allowlist' | 'all-viewer';
    readonly headerAllowlist?: readonly string[];
    readonly cookies: 'none' | 'allowlist' | 'all';
    readonly cookieAllowlist?: readonly string[];
    readonly queryStrings: 'none' | 'all';
    readonly preserveStreamingAndWebSockets?: boolean;
  };
}

export const defaultApplicationCdnOriginVerifyHeaderName = 'X-Archimancy-Origin-Verify';
export const defaultApplicationCdnAccessTokenHeaderName = 'x-archimancy-access-token';
export const defaultApplicationCdnAccessTokenCookieName = 'archimancy_preview_access';
export const defaultApplicationCdnSessionCookies: readonly string[] = Object.freeze([
  'ory_kratos_session',
  'archimancy_session',
  'session',
  'archimancy_preview_access',
]);
/** AWS canonical CloudFront hosted zone ID for Route 53 ALIAS targets. */
export const cloudFrontAliasHostedZoneId = 'Z2FDTNDATAQYW2';

const DOMAIN_PATTERN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/u;
const HOSTED_ZONE_PATTERN = /^Z[A-Z0-9]{6,31}$/u;
const VPC_ORIGIN_LB_ARN_PATTERN = /^arn:aws:elasticloadbalancing:[a-z0-9-]+:\d{12}:loadbalancer\/(?:app|net)\/[A-Za-z0-9-]+\/[a-f0-9]+$/u;
const ACM_US_EAST_1_PATTERN = /^arn:aws:acm:us-east-1:\d{12}:certificate\/[A-Za-z0-9-]+$/u;
const IPV4_CIDR_PATTERN = /^(?:\d{1,3}\.){3}\d{1,3}\/(?:[0-9]|[12][0-9]|3[0-2])$/u;
const IPV6_CIDR_PATTERN = /^[0-9a-fA-F:]+\/(?:[0-9]|[1-9][0-9]|1[01][0-9]|12[0-8])$/u;
const HEADER_NAME_PATTERN = /^[A-Za-z][A-Za-z0-9-]{0,63}$/u;
const COOKIE_NAME_PATTERN = /^[A-Za-z0-9_-]{1,64}$/u;
const SECRET_REF_PATTERN = /^[A-Za-z0-9/_+=.@-]{1,256}$/u;

const ref = (resourceId: string, output: string): string => `output://${resourceId}/${output}`;

function normalizePublicationPathPattern(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const withLeadingSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  if (withLeadingSlash.includes('*')) return withLeadingSlash;
  return `${withLeadingSlash.replace(/\/+$/u, '')}/*`;
}

/**
 * Compiler-derived same-origin CloudFront cache and origin-request behaviors.
 * Zero application code is needed: assets cache immutably, public object
 * publications honor origin Cache-Control while bypassing private auth requests,
 * and dynamic HTML/API/SSE/WS routes pass through transparently.
 */
export function deriveApplicationCloudFrontBehaviors(options: {
  readonly sessionCookieNames?: readonly string[];
  readonly publicationPathPatterns?: readonly string[];
} = {}): readonly ApplicationCloudFrontBehaviorSpec[] {
  const sessionCookies = [...new Set(
    (options.sessionCookieNames?.length ? options.sessionCookieNames : defaultApplicationCdnSessionCookies)
      .map(name => name.trim())
      .filter(Boolean),
  )];
  const publicationPatterns = [...new Set(
    (options.publicationPathPatterns?.length
      ? options.publicationPathPatterns
      : ['/__archimancy/v1/objects/*/publications/*'])
      .map(normalizePublicationPathPattern)
      .filter(Boolean),
  )];
  const publicationBehaviors: ApplicationCloudFrontBehaviorSpec[] = publicationPatterns.map((pathPattern) => ({
    id: 'object-publications' as const,
    pathPattern,
    allowedMethods: ['GET', 'HEAD'],
    cachedMethods: ['GET', 'HEAD'],
    compress: true,
    viewerProtocolPolicy: 'redirect-to-https',
    cachePolicy: {
      minTtlSeconds: 0,
      defaultTtlSeconds: 0,
      maxTtlSeconds: 31_536_000,
      honorOriginCacheControl: true,
      enableAcceptEncodingGzip: true,
      enableAcceptEncodingBrotli: true,
      headers: 'allowlist',
      headerAllowlist: ['Authorization'],
      cookies: 'none',
      queryStrings: 'none',
      bypassOnAuthorizationOrSessionCookie: true,
    },
    originRequestPolicy: {
      headers: 'allowlist',
      headerAllowlist: ['Host', 'If-None-Match', 'Authorization'],
      cookies: 'allowlist',
      cookieAllowlist: sessionCookies,
      queryStrings: 'none',
    },
  }));
  return Object.freeze([
    {
      id: 'assets',
      pathPattern: '/assets/*',
      allowedMethods: ['GET', 'HEAD', 'OPTIONS'],
      cachedMethods: ['GET', 'HEAD'],
      compress: true,
      viewerProtocolPolicy: 'redirect-to-https',
      cachePolicy: {
        minTtlSeconds: 31_536_000,
        defaultTtlSeconds: 31_536_000,
        maxTtlSeconds: 31_536_000,
        honorOriginCacheControl: true,
        enableAcceptEncodingGzip: true,
        enableAcceptEncodingBrotli: true,
        headers: 'none',
        cookies: 'none',
        queryStrings: 'none',
      },
      originRequestPolicy: {
        headers: 'none',
        cookies: 'none',
        queryStrings: 'none',
      },
    },
    ...publicationBehaviors,
    {
      id: 'default',
      pathPattern: '/*',
      allowedMethods: ['GET', 'HEAD', 'OPTIONS', 'PUT', 'POST', 'PATCH', 'DELETE'],
      cachedMethods: ['GET', 'HEAD'],
      compress: true,
      viewerProtocolPolicy: 'redirect-to-https',
      cachePolicy: {
        minTtlSeconds: 0,
        defaultTtlSeconds: 0,
        maxTtlSeconds: 31_536_000,
        honorOriginCacheControl: true,
        enableAcceptEncodingGzip: true,
        enableAcceptEncodingBrotli: true,
        headers: 'allowlist',
        headerAllowlist: ['Authorization', 'Host'],
        cookies: 'allowlist',
        cookieAllowlist: sessionCookies,
        queryStrings: 'all',
        bypassOnAuthorizationOrSessionCookie: true,
      },
      originRequestPolicy: {
        headers: 'all-viewer',
        cookies: 'all',
        queryStrings: 'all',
        preserveStreamingAndWebSockets: true,
      },
    },
  ]);
}

/**
 * Generates a lightweight (< 1ms) CloudFront Function (cloudfront-js-2.0) that enforces
 * staging viewer access via header, cookie, and optional HTTP Basic Auth without
 * embedding any literal secret into the deployment plan.
 */
export function renderCloudFrontAccessTokenFunctionTemplate(options: {
  readonly headerName: string;
  readonly cookieName: string;
  readonly allowBasicAuth: boolean;
}): string {
  const headerKey = options.headerName.toLowerCase();
  const cookieKey = options.cookieName;
  const basicAuthBlock = options.allowBasicAuth
    ? [
        '  var auth = headers["authorization"] && headers["authorization"].value;',
        '  if (auth && auth.indexOf("Basic ") === 0) {',
        '    try {',
        '      var decoded = Buffer.from(auth.slice(6), "base64").toString("utf8");',
        '      var sep = decoded.indexOf(":");',
        '      var supplied = sep >= 0 ? decoded.slice(sep + 1) : decoded;',
        '      if (supplied === EXPECTED_TOKEN) return request;',
        '    } catch (e) {}',
        '  }',
      ].join('\n')
    : '';
  const challengeHeaders = options.allowBasicAuth
    ? '{ "www-authenticate": { value: "Basic realm=\\"Preview Access\\"" }, "cache-control": { value: "no-store" } }'
    : '{ "cache-control": { value: "no-store" } }';
  const statusCode = options.allowBasicAuth ? 401 : 403;
  const statusDescription = options.allowBasicAuth ? 'Unauthorized' : 'Forbidden';
  return [
    '// Rendered by @archimancy/deployment-compiler; EXPECTED_TOKEN is bound at Alchemy apply time from Secrets Manager.',
    'var EXPECTED_TOKEN = "__ARCHIMANCY_CDN_ACCESS_TOKEN__";',
    'function handler(event) {',
    '  var request = event.request;',
    '  var headers = request.headers || {};',
    '  var cookies = request.cookies || {};',
    `  if (headers[${JSON.stringify(headerKey)}] && headers[${JSON.stringify(headerKey)}].value === EXPECTED_TOKEN) return request;`,
    `  if (cookies[${JSON.stringify(cookieKey)}] && cookies[${JSON.stringify(cookieKey)}].value === EXPECTED_TOKEN) return request;`,
    ...(basicAuthBlock ? [basicAuthBlock] : []),
    '  return {',
    `    statusCode: ${statusCode},`,
    `    statusDescription: ${JSON.stringify(statusDescription)},`,
    `    headers: ${challengeHeaders},`,
    '  };',
    '}',
  ].join('\n');
}

/**
 * Generates a lightweight (< 1ms) CloudFront Function enforcing IPv4/IPv6 CIDR allowlisting
 * when `viewerAccess: { mode: 'ip-allowlist', enforcement: 'function' }` is selected.
 */
export function renderCloudFrontIpAllowlistFunctionSource(cidrs: readonly string[]): string {
  const exactIps = cidrs.filter(cidr => cidr.endsWith('/32') || cidr.endsWith('/128')).map(cidr => cidr.split('/')[0] ?? '');
  const ipv4Nets = cidrs
    .filter(cidr => IPV4_CIDR_PATTERN.test(cidr) && !cidr.endsWith('/32'))
    .map(cidr => {
      const [ip, prefixText] = cidr.split('/');
      const prefix = Number(prefixText);
      const octets = (ip ?? '').split('.').map(Number);
      const numeric = (((octets[0] ?? 0) << 24) | ((octets[1] ?? 0) << 16) | ((octets[2] ?? 0) << 8) | (octets[3] ?? 0)) >>> 0;
      const mask = prefix === 0 ? 0 : (0xffffffff << (32 - prefix)) >>> 0;
      return { network: (numeric & mask) >>> 0, mask };
    });
  return [
    `var EXACT_IPS = ${JSON.stringify(exactIps)};`,
    `var IPV4_NETS = ${JSON.stringify(ipv4Nets)};`,
    'function ipv4ToUint(ip) {',
    '  var parts = ip.split(".");',
    '  if (parts.length !== 4) return -1;',
    '  var out = 0;',
    '  for (var i = 0; i < 4; i++) {',
    '    var n = parseInt(parts[i], 10);',
    '    if (isNaN(n) || n < 0 || n > 255) return -1;',
    '    out = ((out << 8) | n) >>> 0;',
    '  }',
    '  return out;',
    '}',
    'function handler(event) {',
    '  var ip = event.viewer && event.viewer.ip;',
    '  if (ip) {',
    '    if (EXACT_IPS.indexOf(ip) !== -1) return event.request;',
    '    var num = ipv4ToUint(ip);',
    '    if (num >= 0) {',
    '      for (var i = 0; i < IPV4_NETS.length; i++) {',
    '        if (((num & IPV4_NETS[i].mask) >>> 0) === IPV4_NETS[i].network) return event.request;',
    '      }',
    '    }',
    '  }',
    '  return { statusCode: 403, statusDescription: "Forbidden", headers: { "cache-control": { value: "no-store" } } };',
    '}',
  ].join('\n');
}

function validateCidr(cidr: string): void {
  if (!IPV4_CIDR_PATTERN.test(cidr) && !IPV6_CIDR_PATTERN.test(cidr)) {
    throw new Error(`PRODUCT_CDN_CIDR_INVALID: viewerAccess CIDR ${JSON.stringify(cidr)} must be a valid IPv4 or IPv6 CIDR.`);
  }
  if (IPV4_CIDR_PATTERN.test(cidr)) {
    const octets = (cidr.split('/')[0] ?? '').split('.').map(Number);
    if (octets.some(octet => octet < 0 || octet > 255)) {
      throw new Error(`PRODUCT_CDN_CIDR_INVALID: viewerAccess IPv4 CIDR ${JSON.stringify(cidr)} has an out-of-range octet.`);
    }
  }
}

export function addApplicationAwsProductCdn(
  add: AddCdnResource,
  options: {
    readonly product: string;
    readonly environment: string;
    readonly region: string;
    readonly accountId: string;
    readonly protectedDomain: string;
    readonly platformZones: readonly string[];
    /** Optional AWS resource name prefix (e.g. platform name) so WAFv2/CloudFront resources match scoped IAM prefixes. */
    readonly namePrefix?: string;
    readonly cdn: ApplicationAwsProductCdnSpec;
  },
) {
  const { product, environment, cdn } = options;
  if (!DOMAIN_PATTERN.test(cdn.domain) || cdn.domain === options.protectedDomain) {
    throw new Error(`PRODUCT_CDN_DOMAIN_INVALID: CDN domain ${JSON.stringify(cdn.domain)} must be a lowercase DNS name outside the protected apex domain.`);
  }
  if (cdn.domain.length > 63) {
    throw new Error(`PRODUCT_CDN_DOMAIN_INVALID: CDN domain ${JSON.stringify(cdn.domain)} exceeds the 63-character Kubernetes label limit.`);
  }
  if (cdn.origin.kind !== 'vpc-origin' || !VPC_ORIGIN_LB_ARN_PATTERN.test(cdn.origin.albArn)) {
    throw new Error('PRODUCT_CDN_ORIGIN_INVALID: AWS CloudFront CDN requires a private VPC Origin with a valid internal ALB or NLB ARN.');
  }
  if (cdn.acmCertificateArn !== undefined && !ACM_US_EAST_1_PATTERN.test(cdn.acmCertificateArn)) {
    throw new Error('PRODUCT_CDN_CERTIFICATE_INVALID: CloudFront ACM certificate ARN must be in us-east-1.');
  }
  if (cdn.zone) {
    if (
      !DOMAIN_PATTERN.test(cdn.zone.domain)
      || cdn.zone.domain === options.protectedDomain
      || cdn.zone.domain.endsWith(`.${options.protectedDomain}`)
      || !HOSTED_ZONE_PATTERN.test(cdn.zone.hostedZoneId)
      || options.platformZones.includes(cdn.zone.hostedZoneId)
      || (cdn.domain !== cdn.zone.domain && !cdn.domain.endsWith(`.${cdn.zone.domain}`))
    ) {
      throw new Error('PRODUCT_CDN_ZONE_INVALID: CDN Route 53 alias requires a product-owned public hosted zone outside the platform domain.');
    }
  }

  let originVerifyHeaderName: string | undefined;
  let verifyHeaderSecretName: string | undefined;
  if (cdn.origin.originVerifyHeader) {
    originVerifyHeaderName = cdn.origin.originVerifyHeader.headerName ?? defaultApplicationCdnOriginVerifyHeaderName;
    if (!HEADER_NAME_PATTERN.test(originVerifyHeaderName)) {
      throw new Error(`PRODUCT_CDN_HEADER_INVALID: originVerifyHeader.headerName ${JSON.stringify(originVerifyHeaderName)} is invalid.`);
    }
    verifyHeaderSecretName = cdn.origin.originVerifyHeader.secretName.trim();
    if (!SECRET_REF_PATTERN.test(verifyHeaderSecretName)) {
      throw new Error('PRODUCT_CDN_SECRET_INVALID: originVerifyHeader.secretName must be a valid secret reference.');
    }
  }

  const rawBaseName = `${options.namePrefix ?? `${product}-${environment}`}-cdn`;
  const baseName = rawBaseName.length <= 48 ? rawBaseName : rawBaseName.slice(0, 48).replace(/-+$/u, '');
  const vpcOriginId = add('product.cdn.vpc-origin', 'cloudfront', 'vpc-origin', `${baseName}-vpc-origin`, {
    albArn: cdn.origin.albArn,
    httpPort: cdn.origin.httpPort ?? 80,
    httpsPort: cdn.origin.httpsPort ?? 443,
    protocolPolicy: cdn.origin.protocolPolicy ?? 'https-only',
  }, ['vpcOriginId', 'vpcOriginArn']);

  let certificateArnRef = cdn.acmCertificateArn;
  if (!certificateArnRef) {
    const certId = add('product.cdn.certificate', 'acm', 'certificate', `${baseName}-cert`, {
      region: 'us-east-1',
      domainName: cdn.domain,
      validationMethod: 'DNS',
    }, ['certificateArn']);
    certificateArnRef = ref(certId, 'certificateArn');
  }

  let webAclArnRef: string | undefined;
  let viewerFunctionArnRef: string | undefined;
  let viewerAccessConfig: DeploymentJsonObject = { mode: cdn.viewerAccess.mode };

  if (cdn.viewerAccess.mode === 'ip-allowlist') {
    const cidrs = [...new Set(cdn.viewerAccess.cidrs.map(c => c.trim()))];
    if (cidrs.length === 0) {
      throw new Error('PRODUCT_CDN_CIDR_INVALID: viewerAccess ip-allowlist mode requires at least one CIDR.');
    }
    for (const cidr of cidrs) validateCidr(cidr);
    const enforcement = cdn.viewerAccess.enforcement ?? 'waf';
    viewerAccessConfig = {
      mode: 'ip-allowlist',
      enforcement,
      cidrs,
    };

    if (enforcement === 'waf') {
      const ipv4Cidrs = cidrs.filter(cidr => IPV4_CIDR_PATTERN.test(cidr));
      const ipv6Cidrs = cidrs.filter(cidr => IPV6_CIDR_PATTERN.test(cidr));
      const ipSetResourceIds: string[] = [];
      if (ipv4Cidrs.length > 0) {
        ipSetResourceIds.push(add('product.cdn.waf-ip-set-v4', 'wafv2', 'ip-set', `${baseName}-allowlist-v4`, {
          scope: 'CLOUDFRONT',
          region: 'us-east-1',
          ipAddressVersion: 'IPV4',
          addresses: ipv4Cidrs,
        }, ['ipSetArn', 'ipSetId']));
      }
      if (ipv6Cidrs.length > 0) {
        ipSetResourceIds.push(add('product.cdn.waf-ip-set-v6', 'wafv2', 'ip-set', `${baseName}-allowlist-v6`, {
          scope: 'CLOUDFRONT',
          region: 'us-east-1',
          ipAddressVersion: 'IPV6',
          addresses: ipv6Cidrs,
        }, ['ipSetArn', 'ipSetId']));
      }
      const webAclId = add('product.cdn.waf-web-acl', 'wafv2', 'web-acl', `${baseName}-allowlist-acl`, {
        scope: 'CLOUDFRONT',
        region: 'us-east-1',
        defaultAction: 'block',
        allowIpSetArns: ipSetResourceIds.map(resourceId => ref(resourceId, 'ipSetArn')),
      }, ['webAclArn', 'webAclId']);
      webAclArnRef = ref(webAclId, 'webAclArn');
    } else {
      const fnId = add('product.cdn.viewer-function', 'cloudfront', 'function', `${baseName}-ip-allowlist`, {
        runtime: 'cloudfront-js-2.0',
        eventType: 'viewer-request',
        code: renderCloudFrontIpAllowlistFunctionSource(cidrs),
      }, ['functionArn', 'functionName']);
      viewerFunctionArnRef = ref(fnId, 'functionArn');
    }
  } else if (cdn.viewerAccess.mode === 'access-token') {
    const accessControlSecretName = cdn.viewerAccess.tokenSecretName.trim();
    if (!SECRET_REF_PATTERN.test(accessControlSecretName)) {
      throw new Error('PRODUCT_CDN_SECRET_INVALID: viewerAccess.tokenSecretName must be a valid secret reference.');
    }
    const headerName = cdn.viewerAccess.headerName ?? defaultApplicationCdnAccessTokenHeaderName;
    const cookieName = cdn.viewerAccess.cookieName ?? defaultApplicationCdnAccessTokenCookieName;
    if (!HEADER_NAME_PATTERN.test(headerName)) {
      throw new Error(`PRODUCT_CDN_HEADER_INVALID: viewerAccess.headerName ${JSON.stringify(headerName)} is invalid.`);
    }
    if (!COOKIE_NAME_PATTERN.test(cookieName)) {
      throw new Error(`PRODUCT_CDN_COOKIE_INVALID: viewerAccess.cookieName ${JSON.stringify(cookieName)} is invalid.`);
    }
    const allowBasicAuth = cdn.viewerAccess.allowBasicAuth === true;
    viewerAccessConfig = {
      mode: 'access-token',
      accessControlSecretName,
      headerName,
      cookieName,
      allowBasicAuth,
    };
    const fnId = add('product.cdn.viewer-function', 'cloudfront', 'function', `${baseName}-access-token`, {
      runtime: 'cloudfront-js-2.0',
      eventType: 'viewer-request',
      accessControlSecretName,
      headerName,
      cookieName,
      allowBasicAuth,
      codeTemplate: renderCloudFrontAccessTokenFunctionTemplate({ headerName, cookieName, allowBasicAuth }),
    }, ['functionArn', 'functionName']);
    viewerFunctionArnRef = ref(fnId, 'functionArn');
  }

  const accessTokenCookie = cdn.viewerAccess.mode === 'access-token'
    ? (cdn.viewerAccess.cookieName?.trim() || defaultApplicationCdnAccessTokenCookieName)
    : undefined;
  const effectiveSessionCookies = cdn.sessionCookieNames || accessTokenCookie
    ? [...new Set([
        ...(cdn.sessionCookieNames ?? defaultApplicationCdnSessionCookies),
        ...(accessTokenCookie ? [accessTokenCookie] : []),
      ])]
    : undefined;

  const behaviors = deriveApplicationCloudFrontBehaviors({
    ...(effectiveSessionCookies ? { sessionCookieNames: effectiveSessionCookies } : {}),
    ...(cdn.publicationPathPatterns ? { publicationPathPatterns: cdn.publicationPathPatterns } : {}),
  });

  const addCachePolicy = (
    resourceId: string,
    suffix: string,
    behavior: ApplicationCloudFrontBehaviorSpec,
  ): string => add(resourceId, 'cloudfront', 'cache-policy', `${baseName}-${suffix}`, {
    comment: `Archimancy origin-Cache-Control policy for ${cdn.domain} (${behavior.id})`,
    minTtlSeconds: behavior.cachePolicy.minTtlSeconds,
    defaultTtlSeconds: behavior.cachePolicy.defaultTtlSeconds,
    maxTtlSeconds: behavior.cachePolicy.maxTtlSeconds,
    enableAcceptEncodingGzip: behavior.cachePolicy.enableAcceptEncodingGzip,
    enableAcceptEncodingBrotli: behavior.cachePolicy.enableAcceptEncodingBrotli,
    headers: behavior.cachePolicy.headers,
    ...(behavior.cachePolicy.headerAllowlist ? { headerAllowlist: [...behavior.cachePolicy.headerAllowlist] } : {}),
    cookies: behavior.cachePolicy.cookies,
    ...(behavior.cachePolicy.cookieAllowlist ? { cookieAllowlist: [...behavior.cachePolicy.cookieAllowlist] } : {}),
    queryStrings: behavior.cachePolicy.queryStrings,
  }, ['cachePolicyId']);

  const defaultBehavior = behaviors.find((behavior) => behavior.id === 'default');
  const defaultCachePolicyId = defaultBehavior
    ? addCachePolicy('product.cdn.cache-policy.default', 'default-cache', defaultBehavior)
    : undefined;
  const publicationBehavior = behaviors.find((behavior) => behavior.id === 'object-publications');
  const publicationCachePolicyId = publicationBehavior
    ? addCachePolicy('product.cdn.cache-policy.object-publications', 'publications-cache', publicationBehavior)
    : undefined;

  const distributionResourceId = add('product.cdn.distribution', 'cloudfront', 'distribution', baseName, {
    domain: cdn.domain,
    aliases: [cdn.domain],
    priceClass: cdn.priceClass ?? 'PriceClass_100',
    httpVersion: 'http2and3',
    certificateArn: certificateArnRef,
    origin: {
      id: 'private-vpc-origin',
      vpcOriginId: ref(vpcOriginId, 'vpcOriginId'),
      vpcOriginArn: ref(vpcOriginId, 'vpcOriginArn'),
      domainName: cdn.domain,
      ...(originVerifyHeaderName && verifyHeaderSecretName
        ? { originVerifyHeaderName, verifyHeaderSecretName }
        : {}),
    },
    viewerAccess: viewerAccessConfig,
    ...(webAclArnRef ? { webAclArn: webAclArnRef } : {}),
    ...(viewerFunctionArnRef ? { viewerRequestFunctionArn: viewerFunctionArnRef } : {}),
    behaviors: behaviors.map(behavior => {
      const cachePolicyIdRef = behavior.id === 'default' && defaultCachePolicyId
        ? ref(defaultCachePolicyId, 'cachePolicyId')
        : behavior.id === 'object-publications' && publicationCachePolicyId
          ? ref(publicationCachePolicyId, 'cachePolicyId')
          : undefined;
      return {
        id: behavior.id,
        pathPattern: behavior.pathPattern,
        allowedMethods: [...behavior.allowedMethods],
        cachedMethods: [...behavior.cachedMethods],
        compress: behavior.compress,
        viewerProtocolPolicy: behavior.viewerProtocolPolicy,
        ...(cachePolicyIdRef ? { cachePolicyId: cachePolicyIdRef } : {}),
        cachePolicy: {
          minTtlSeconds: behavior.cachePolicy.minTtlSeconds,
          defaultTtlSeconds: behavior.cachePolicy.defaultTtlSeconds,
          maxTtlSeconds: behavior.cachePolicy.maxTtlSeconds,
          honorOriginCacheControl: behavior.cachePolicy.honorOriginCacheControl,
          enableAcceptEncodingGzip: behavior.cachePolicy.enableAcceptEncodingGzip,
          enableAcceptEncodingBrotli: behavior.cachePolicy.enableAcceptEncodingBrotli,
          headers: behavior.cachePolicy.headers,
          ...(behavior.cachePolicy.headerAllowlist ? { headerAllowlist: [...behavior.cachePolicy.headerAllowlist] } : {}),
          cookies: behavior.cachePolicy.cookies,
          ...(behavior.cachePolicy.cookieAllowlist ? { cookieAllowlist: [...behavior.cachePolicy.cookieAllowlist] } : {}),
          queryStrings: behavior.cachePolicy.queryStrings,
          ...(behavior.cachePolicy.bypassOnAuthorizationOrSessionCookie
            ? { bypassOnAuthorizationOrSessionCookie: true }
            : {}),
        },
        originRequestPolicy: {
          headers: behavior.originRequestPolicy.headers,
          ...(behavior.originRequestPolicy.headerAllowlist ? { headerAllowlist: [...behavior.originRequestPolicy.headerAllowlist] } : {}),
          cookies: behavior.originRequestPolicy.cookies,
          ...(behavior.originRequestPolicy.cookieAllowlist ? { cookieAllowlist: [...behavior.originRequestPolicy.cookieAllowlist] } : {}),
          queryStrings: behavior.originRequestPolicy.queryStrings,
          ...(behavior.originRequestPolicy.preserveStreamingAndWebSockets
            ? { preserveStreamingAndWebSockets: true }
            : {}),
        },
      };
    }),
  }, ['distributionId', 'distributionArn', 'domainName']);

  if (cdn.zone) {
    add('product.cdn.dns-alias', 'route53', 'alias-record', cdn.domain, {
      hostedZoneId: cdn.zone.hostedZoneId,
      zoneName: cdn.zone.domain,
      recordName: cdn.domain,
      recordType: 'A',
      aliasTargetDomainName: ref(distributionResourceId, 'domainName'),
      aliasTargetHostedZoneId: cloudFrontAliasHostedZoneId,
      evaluateTargetHealth: false,
    }, []);
  }

  return {
    domain: cdn.domain,
    publicOrigin: `https://${cdn.domain}`,
    distributionResourceId,
    distributionArnRef: ref(distributionResourceId, 'distributionArn'),
    viewerAccessMode: cdn.viewerAccess.mode,
    serviceAccount: cdn.serviceAccount ?? 'cdn-invalidator',
    ...(originVerifyHeaderName ? { originVerifyHeaderName } : {}),
  };
}
