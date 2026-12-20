import { createContext, runInContext } from 'node:vm';
import {
  type ApplicationAwsPlatformOutputs,
  readApplicationEksProductBindings,
  serializeApplicationAwsDeploymentPlan,
  validateApplicationAwsDeploymentPlan,
} from '@archimancy/deployment-contract';
import { describe, expect, it } from 'vitest';
import { renderCloudFrontAccessTokenFunctionTemplate } from '../src/aws-cdn-plan.js';
import {
  compileApplicationEksProductPlan,
  defaultApplicationCdnOriginVerifyHeaderName,
  deriveApplicationCloudFrontBehaviors,
} from '../src/index.js';
import { neutralIdentity, neutralIdentityPlatformOutputs } from './fixtures/eks-product-spec.js';

function neutralPlatformOutputs(): ApplicationAwsPlatformOutputs {
  return {
    apiVersion: 'archimancy.awsPlatformOutputs/v1alpha1',
    platform: {
      name: 'neutral-plat',
      region: 'us-east-1',
      accountId: '123456789012',
      parentDomain: 'platform.example.com',
    },
    cluster: {
      name: 'neutral-plat-eks',
      arn: 'arn:aws:eks:us-east-1:123456789012:cluster/neutral-plat-eks',
      endpoint: 'https://eks.platform.example.com',
      certificateAuthorityData: 'Y2EtZml4dHVyZQ==',
      version: '1.37',
      authentication: 'eks-token',
    },
    capacity: {
      stableTaint: { key: 'archimancy.com/capacity', value: 'stable' },
      karpenter: {
        nodeRoleName: 'neutral-plat-karpenter-node',
        interruptionQueueName: 'neutral-plat-karpenter-interruption',
        discoveryTag: 'neutral-plat-karpenter',
        zones: ['us-east-1a', 'us-east-1b'],
      },
    },
    zones: [
      { environment: 'staging', name: 'staging.platform.example.com', visibility: 'public', purpose: 'records-and-challenges', hostedZoneId: 'ZPLATSTAGING01', nameServers: ['ns-1.example.net'] },
      { environment: 'prod', name: 'prod.platform.example.com', visibility: 'public', purpose: 'records-and-challenges', hostedZoneId: 'ZPLATPROD00001', nameServers: ['ns-1.example.net'] },
    ],
    gateways: [
      { name: 'internal', namespace: 'gateway-internal', environments: ['staging', 'prod'] },
    ],
    secrets: {
      store: 'external-secrets',
      controllerRoleArn: 'arn:aws:iam::123456789012:role/neutral-plat-eso',
      tenantRolePrefix: 'neutral-plat-sec-',
    },
    certificates: [
      { environment: 'staging', issuer: 'letsencrypt-staging', wildcardSecret: 'staging-wildcard-tls' },
      { environment: 'prod', issuer: 'letsencrypt-prod', wildcardSecret: 'prod-wildcard-tls' },
    ],
    retained: {
      encryptionKeyArn: 'arn:aws:kms:us-east-1:123456789012:key/00000000-0000-0000-0000-000000000001',
      buckets: [],
      repositories: [],
      secrets: [],
    },
    services: {
      postgres: {
        namespace: 'platform-postgres',
        service: 'postgres',
        port: 5432,
        cluster: 'platform-pg',
      },
      eventLog: {
        namespace: 'platform-events',
        service: 'nats',
        port: 4222,
      },
      workflowEngine: {
        namespace: 'platform-workflows',
        service: 'hatchet-engine',
        port: 7077,
        api: {
          namespace: 'platform-workflows',
          service: 'hatchet-api',
          port: 8080,
        },
      },
      identity: {
        mode: 'per-project',
        namespaceTemplate: '{project}-{environment}',
        kratosAdmin: { namespace: '{project}-{environment}', service: 'kratos-admin', port: 4434 },
        hydraAdmin: { namespace: '{project}-{environment}', service: 'hydra-admin', port: 4445 },
        publicHostTemplate: '{project}.{environment}.platform.example.com',
      },
    },
  };
}

const sampleAlbArn = 'arn:aws:elasticloadbalancing:us-east-1:123456789012:loadbalancer/app/internal-gw/0123456789abcdef';
const sampleNlbArn = 'arn:aws:elasticloadbalancing:us-east-1:123456789012:loadbalancer/net/internal-gw/0123456789abcdef';

describe('AWS CloudFront CDN compiler lowering', () => {
  it('derives the 3 same-origin CloudFront path behaviors with immutable assets, object cache+bypass, and dynamic pass-through', () => {
    const behaviors = deriveApplicationCloudFrontBehaviors();
    expect(behaviors.map(b => b.pathPattern)).toEqual([
      '/assets/*',
      '/__archimancy/v1/objects/*/publications/*',
      '/*',
    ]);

    const [assets, objects, dynamicDefault] = behaviors;
    expect(assets?.cachePolicy).toMatchObject({
      minTtlSeconds: 31_536_000,
      defaultTtlSeconds: 31_536_000,
      maxTtlSeconds: 31_536_000,
      enableAcceptEncodingGzip: true,
      enableAcceptEncodingBrotli: true,
      headers: 'none',
      cookies: 'none',
      queryStrings: 'none',
    });
    expect(assets?.originRequestPolicy).toMatchObject({ headers: 'none', cookies: 'none', queryStrings: 'none' });

    expect(objects?.cachePolicy).toMatchObject({
      honorOriginCacheControl: true,
      bypassOnAuthorizationOrSessionCookie: true,
      enableAcceptEncodingGzip: true,
      enableAcceptEncodingBrotli: true,
      cookies: 'none',
      queryStrings: 'none',
    });
    expect(objects?.cachePolicy.headerAllowlist).toContain('Authorization');
    expect(objects?.originRequestPolicy.headerAllowlist).toEqual(expect.arrayContaining(['Host', 'If-None-Match', 'Authorization']));

    expect(dynamicDefault?.cachePolicy).toMatchObject({
      minTtlSeconds: 0,
      defaultTtlSeconds: 0,
      maxTtlSeconds: 31_536_000,
      honorOriginCacheControl: true,
      headers: 'allowlist',
      headerAllowlist: ['Authorization', 'Host'],
      cookies: 'allowlist',
      cookieAllowlist: ['ory_kratos_session', 'archimancy_session', 'session', 'archimancy_preview_access'],
      queryStrings: 'all',
      bypassOnAuthorizationOrSessionCookie: true,
    });
    expect(dynamicDefault?.originRequestPolicy).toMatchObject({
      headers: 'all-viewer',
      cookies: 'all',
      queryStrings: 'all',
      preserveStreamingAndWebSockets: true,
    });
  });

  it('derives zero-framework-branding CloudFront path behaviors when custom publicationPathPatterns are declared', () => {
    const behaviors = deriveApplicationCloudFrontBehaviors({
      publicationPathPatterns: ['/images/*', '/media'],
    });
    expect(behaviors.map(b => b.pathPattern)).toEqual([
      '/assets/*',
      '/images/*',
      '/media/*',
      '/*',
    ]);
    for (const behavior of behaviors) {
      expect(behavior.pathPattern.toLowerCase()).not.toContain('archimancy');
    }
    const imagesBehavior = behaviors.find(b => b.pathPattern === '/images/*');
    expect(imagesBehavior?.cachePolicy).toMatchObject({
      honorOriginCacheControl: true,
      bypassOnAuthorizationOrSessionCookie: true,
      cookies: 'none',
      queryStrings: 'none',
    });
  });

  it('compiles a restricted staging CloudFront VPC Origin distribution with WAFv2 IP allowlist, origin-verify header, and strictly scoped IAM', () => {
    const compiled = compileApplicationEksProductPlan(neutralPlatformOutputs(), {
      product: 'catalog-app',
      environment: 'staging',
      cdn: {
        domain: 's1.staging.platform.example.com',
        origin: {
          kind: 'vpc-origin',
          albArn: sampleAlbArn,
          originVerifyHeader: { secretName: '/catalog-app/staging/cdn-origin-verify' },
        },
        viewerAccess: {
          mode: 'ip-allowlist',
          cidrs: ['203.0.113.10/32', '198.51.100.0/24'],
          enforcement: 'waf',
        },
      },
    });

    expect(validateApplicationAwsDeploymentPlan(compiled.plan)).toEqual([]);
    expect(() => serializeApplicationAwsDeploymentPlan(compiled.plan)).not.toThrow();

    expect(compiled.bindings.cdn).toEqual({
      kind: 'aws-cloudfront',
      domain: 's1.staging.platform.example.com',
      publicOrigin: 'https://s1.staging.platform.example.com',
      distributionResourceId: 'product.cdn.distribution',
      viewerAccessMode: 'ip-allowlist',
      serviceAccount: 'cdn-invalidator',
      originVerifyHeaderName: defaultApplicationCdnOriginVerifyHeaderName,
    });

    const vpcOrigin = compiled.plan.resources.find(r => r.id === 'product.cdn.vpc-origin');
    expect(vpcOrigin?.service).toBe('cloudfront');
    expect(vpcOrigin?.configuration.albArn).toBe(sampleAlbArn);

    const ipSet = compiled.plan.resources.find(r => r.id === 'product.cdn.waf-ip-set-v4');
    expect(ipSet?.service).toBe('wafv2');
    expect(ipSet?.physicalName.startsWith('neutral-plat-')).toBe(true);

    const webAcl = compiled.plan.resources.find(r => r.id === 'product.cdn.waf-web-acl');
    expect(webAcl?.service).toBe('wafv2');
    expect(webAcl?.configuration.defaultAction).toBe('block');

    const dist = compiled.plan.resources.find(r => r.id === 'product.cdn.distribution');
    expect(dist?.service).toBe('cloudfront');
    expect(dist?.configuration.webAclArn).toBe('output://product.cdn.waf-web-acl/webAclArn');

    // Declarative origin-Cache-Control CloudFront CachePolicies wired for default & object-publications behaviors.
    const defaultPolicy = compiled.plan.resources.find(r => r.id === 'product.cdn.cache-policy.default');
    expect(defaultPolicy).toMatchObject({
      service: 'cloudfront',
      resourceType: 'cache-policy',
      configuration: {
        minTtlSeconds: 0,
        defaultTtlSeconds: 0,
        maxTtlSeconds: 31_536_000,
        enableAcceptEncodingGzip: true,
        enableAcceptEncodingBrotli: true,
        headers: 'allowlist',
        headerAllowlist: ['Authorization', 'Host'],
        cookies: 'allowlist',
        cookieAllowlist: ['ory_kratos_session', 'archimancy_session', 'session', 'archimancy_preview_access'],
        queryStrings: 'all',
      },
    });
    const publicationsPolicy = compiled.plan.resources.find(r => r.id === 'product.cdn.cache-policy.object-publications');
    expect(publicationsPolicy).toMatchObject({
      service: 'cloudfront',
      resourceType: 'cache-policy',
      configuration: {
        minTtlSeconds: 0,
        defaultTtlSeconds: 0,
        maxTtlSeconds: 31_536_000,
        headers: 'allowlist',
        headerAllowlist: ['Authorization'],
        cookies: 'none',
        queryStrings: 'none',
      },
    });
    const plannedBehaviors = Array.isArray(dist?.configuration.behaviors)
      ? dist.configuration.behaviors.filter(
          (entry): entry is { readonly id: string; readonly cachePolicyId?: string } =>
            Boolean(entry && typeof entry === 'object' && 'id' in entry),
        )
      : [];
    expect(plannedBehaviors.find(b => b.id === 'assets')?.cachePolicyId).toBeUndefined();
    expect(plannedBehaviors.find(b => b.id === 'object-publications')?.cachePolicyId).toBe('output://product.cdn.cache-policy.object-publications/cachePolicyId');
    expect(plannedBehaviors.find(b => b.id === 'default')?.cachePolicyId).toBe('output://product.cdn.cache-policy.default/cachePolicyId');

    // Strictly scoped IAM: cloudfront:CreateInvalidation on ONLY the distribution ARN, never '*'.
    const role = compiled.plan.resources.find(r => r.id === 'product.cdn.invalidator-role');
    expect(role?.service).toBe('iam');
    expect(role?.configuration.statements).toEqual([{
      effect: 'Allow',
      actions: ['cloudfront:CreateInvalidation'],
      resources: ['output://product.cdn.distribution/distributionArn'],
    }]);
  });

  it('compiles access-token staging viewer restriction via lightweight CloudFront Function without leaking secret values into the plan', () => {
    const compiled = compileApplicationEksProductPlan(neutralPlatformOutputs(), {
      product: 'catalog-app',
      environment: 'staging',
      cdn: {
        domain: 'preview.external-product.example.org',
        zone: { domain: 'external-product.example.org', hostedZoneId: 'ZEXTERNALPROD1' },
        origin: { kind: 'vpc-origin', albArn: sampleAlbArn },
        viewerAccess: {
          mode: 'access-token',
          tokenSecretName: '/catalog-app/staging/preview-gate',
          allowBasicAuth: true,
        },
      },
    });

    expect(validateApplicationAwsDeploymentPlan(compiled.plan)).toEqual([]);
    const fn = compiled.plan.resources.find(r => r.id === 'product.cdn.viewer-function');
    expect(fn?.service).toBe('cloudfront');
    expect(fn?.resourceType).toBe('function');
    expect(fn?.configuration.runtime).toBe('cloudfront-js-2.0');
    expect(String(fn?.configuration.codeTemplate)).toContain('__ARCHIMANCY_CDN_ACCESS_TOKEN__');
    expect(String(fn?.configuration.codeTemplate)).toContain('Basic ');

    const alias = compiled.plan.resources.find(r => r.id === 'product.cdn.dns-alias');
    expect(alias?.service).toBe('route53');
    expect(alias?.resourceType).toBe('alias-record');
    expect(alias?.configuration.aliasTargetDomainName).toBe('output://product.cdn.distribution/domainName');
  });

  it('compiles ip-allowlist CloudFront Function enforcement and rejects protected zones or invalid CIDRs', () => {
    const compiled = compileApplicationEksProductPlan(neutralPlatformOutputs(), {
      product: 'catalog-app',
      environment: 'staging',
      cdn: {
        domain: 's2.staging.platform.example.com',
        origin: { kind: 'vpc-origin', albArn: sampleAlbArn },
        viewerAccess: {
          mode: 'ip-allowlist',
          cidrs: ['203.0.113.5/32', '10.20.0.0/16'],
          enforcement: 'function',
        },
      },
    });
    expect(validateApplicationAwsDeploymentPlan(compiled.plan)).toEqual([]);
    const fn = compiled.plan.resources.find(r => r.id === 'product.cdn.viewer-function');
    expect(fn?.service).toBe('cloudfront');
    expect(String(fn?.configuration.code)).toContain('203.0.113.5');

    expect(() => compileApplicationEksProductPlan(neutralPlatformOutputs(), {
      product: 'catalog-app',
      environment: 'staging',
      cdn: {
        domain: 's2.staging.platform.example.com',
        origin: { kind: 'vpc-origin', albArn: sampleAlbArn },
        viewerAccess: { mode: 'ip-allowlist', cidrs: ['999.0.0.1/32'] },
      },
    })).toThrow(/PRODUCT_CDN_CIDR_INVALID/u);

    expect(() => compileApplicationEksProductPlan(neutralPlatformOutputs(), {
      product: 'catalog-app',
      environment: 'staging',
      cdn: {
        domain: 'platform.example.com',
        origin: { kind: 'vpc-origin', albArn: sampleAlbArn },
        viewerAccess: { mode: 'public' },
      },
    })).toThrow(/PRODUCT_CDN_DOMAIN_INVALID/u);
  });

  it('supports internal NLB VPC Origin ARNs, labels tenant namespace, enables Pod Identity egress, and wires Kratos browserOrigin + identity route extraHostnames', () => {
    const compiled = compileApplicationEksProductPlan(neutralIdentityPlatformOutputs(), {
      product: 'guestbook',
      environment: 'staging',
      databases: [{ id: 'primary' }],
      identity: neutralIdentity,
      cdn: {
        domain: 's1.staging.example.test',
        origin: { kind: 'vpc-origin', albArn: sampleNlbArn },
        viewerAccess: { mode: 'ip-allowlist', cidrs: ['203.0.113.10/32'] },
      },
    });

    expect(validateApplicationAwsDeploymentPlan(compiled.plan)).toEqual([]);

    const vpcOrigin = compiled.plan.resources.find(r => r.id === 'product.cdn.vpc-origin');
    expect(vpcOrigin?.configuration.albArn).toBe(sampleNlbArn);

    const tenant = compiled.plan.resources.find(r => r.id === 'product.tenant');
    expect(tenant?.configuration.spec).toMatchObject({
      podIdentity: true,
      labels: {
        'archimancy.com/cdn-hostname': 's1.staging.example.test',
      },
    });

    const identity = compiled.plan.resources.find(r => r.id === 'product.identity');
    expect(identity?.configuration.spec).toMatchObject({
      issuer: 'https://guestbook.staging.example.test',
      browserOrigin: 'https://s1.staging.example.test',
    });

    const identityRoutes = compiled.plan.resources.find(r => r.id === 'product.identity-routes');
    expect(identityRoutes?.configuration.spec).toMatchObject({
      hostname: 'guestbook.staging.example.test',
      extraHostnames: ['s1.staging.example.test'],
    });

    // Kratos browser-facing issuer (ARCHIMANCY_ORY_KRATOS_ISSUER) must match the CDN origin
    // while Hydra's internal/machine OAuth issuer remains on the product hostname.
    expect(compiled.bindings.identity).toMatchObject({
      issuer: 'https://s1.staging.example.test',
      hydra: {
        publicUrl: 'https://guestbook.staging.example.test',
      },
    });
    const parsedBindings = readApplicationEksProductBindings(JSON.stringify(compiled.bindings));
    expect(parsedBindings?.identity?.issuer).toBe('https://s1.staging.example.test');
    expect(parsedBindings?.identity?.hydra.publicUrl).toBe('https://guestbook.staging.example.test');
    expect(parsedBindings?.cdn?.publicOrigin).toBe('https://s1.staging.example.test');

    // Contract validation refuses mismatched Kratos issuer when CDN is configured.
    expect(() => readApplicationEksProductBindings(JSON.stringify({
      ...compiled.bindings,
      identity: {
        ...compiled.bindings.identity,
        issuer: 'https://guestbook.staging.example.test',
      },
    }))).toThrow(/PRODUCT_PLATFORM_BINDINGS_INVALID/u);
  });

  it('executes the rendered cloudfront-js-2.0 access-token function with Buffer.from (no String.bytesFrom) across Basic Auth, header, cookie, and unauthenticated requests', () => {
    const template = renderCloudFrontAccessTokenFunctionTemplate({
      headerName: 'X-Preview-Token',
      cookieName: 'preview_access',
      allowBasicAuth: true,
    });
    expect(template).toContain('Buffer.from(auth.slice(6), "base64").toString("utf8")');
    expect(template).not.toContain('String.bytesFrom');

    const secretToken = 'neutral-preview-token-42';
    const boundSource = template.replace('__ARCHIMANCY_CDN_ACCESS_TOKEN__', secretToken);
    // Expose only cloudfront-js-2.0 Buffer global; verify String.bytesFrom is absent.
    const context = createContext({ Buffer });
    expect(runInContext('typeof String.bytesFrom', context)).toBe('undefined');
    runInContext(boundSource, context);

    const invoke = (request: {
      readonly uri: string;
      readonly headers?: Readonly<Record<string, { readonly value: string }>>;
      readonly cookies?: Readonly<Record<string, { readonly value: string }>>;
    }): unknown => runInContext('handler', context)({ request });

    // Valid HTTP Basic Auth (user:token) returns the original request.
    const validBasicRequest = {
      uri: '/dashboard',
      headers: {
        authorization: { value: `Basic ${Buffer.from(`preview:${secretToken}`, 'utf8').toString('base64')}` },
      },
    };
    expect(invoke(validBasicRequest)).toBe(validBasicRequest);

    // Valid custom header and valid cookie both pass.
    const validHeaderRequest = {
      uri: '/api/health',
      headers: { 'x-preview-token': { value: secretToken } },
    };
    expect(invoke(validHeaderRequest)).toBe(validHeaderRequest);

    const validCookieRequest = {
      uri: '/assets/app.js',
      cookies: { preview_access: { value: secretToken } },
    };
    expect(invoke(validCookieRequest)).toBe(validCookieRequest);

    // Wrong password returns 401 with Basic challenge and no token leak.
    const wrongBasic = invoke({
      uri: '/',
      headers: {
        authorization: { value: `Basic ${Buffer.from('preview:wrong-secret', 'utf8').toString('base64')}` },
      },
    });
    expect(wrongBasic).toEqual({
      statusCode: 401,
      statusDescription: 'Unauthorized',
      headers: {
        'www-authenticate': { value: 'Basic realm="Preview Access"' },
        'cache-control': { value: 'no-store' },
      },
    });
    expect(JSON.stringify(wrongBasic)).not.toContain(secretToken);

    // Malformed Basic headers safely fall through to 401 without throwing.
    for (const authValue of ['Basic !!!not-valid-base64!!!', 'Basic ', 'Bearer some-token']) {
      const result = invoke({ uri: '/', headers: { authorization: { value: authValue } } });
      expect(result).toMatchObject({ statusCode: 401, statusDescription: 'Unauthorized' });
    }

    // Unauthenticated request returns 401 with WWW-Authenticate challenge and zero leaks.
    const unauthenticated = invoke({ uri: '/' });
    expect(unauthenticated).toEqual({
      statusCode: 401,
      statusDescription: 'Unauthorized',
      headers: {
        'www-authenticate': { value: 'Basic realm="Preview Access"' },
        'cache-control': { value: 'no-store' },
      },
    });
    expect(JSON.stringify(unauthenticated)).not.toContain(secretToken);
  });
});
