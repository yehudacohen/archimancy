import * as Provider from 'alchemy/Provider';
import * as Effect from 'effect/Effect';
import * as Layer from 'effect/Layer';
import * as FetchHttpClient from 'effect/unstable/http/FetchHttpClient';
import { describe, expect, it, vi } from 'vitest';
import { applicationAwsNativeAuthority } from '../src/aws-native-resources.js';
import {
  AWS_CLOUDFRONT_MANAGED_ALL_VIEWER_EXCEPT_HOST_POLICY_ID,
  AWS_CLOUDFRONT_MANAGED_ALL_VIEWER_POLICY_ID,
  AWS_CLOUDFRONT_MANAGED_CACHING_DISABLED_POLICY_ID,
  AWS_CLOUDFRONT_MANAGED_CACHING_OPTIMIZED_POLICY_ID,
  applicationAwsCdnProviderLayer,
  applicationAwsCdnResources,
  buildCloudFrontCachePolicyConfig,
  buildCloudFrontDistributionConfig,
  deleteApplicationAwsCloudFrontCachePolicy,
  deleteApplicationAwsCloudFrontDistribution,
  deleteApplicationAwsCloudFrontFunction,
  deleteApplicationAwsCloudFrontVpcOrigin,
  deleteApplicationAwsWafIpSet,
  deleteApplicationAwsWafWebAcl,
  extractCdnSecretToken,
  reconcileApplicationAwsCloudFrontCachePolicy,
  reconcileApplicationAwsCloudFrontDistribution,
  reconcileApplicationAwsCloudFrontFunction,
  reconcileApplicationAwsCloudFrontVpcOrigin,
  reconcileApplicationAwsWafIpSet,
  reconcileApplicationAwsWafWebAcl,
  resolveCloudFrontFunctionCode,
} from '../src/aws-cdn-resources.js';

describe('Alchemy AWS CloudFront CDN resource builders', () => {
  it('builds a CloudFront DistributionConfig with VPC Origin, 3 same-origin behaviors, verify header, WAF, and viewer function', () => {
    const config = buildCloudFrontDistributionConfig(
      {
        name: 'neutral-plat-staging-cdn',
        domain: 's1.staging.example.com',
        aliases: ['s1.staging.example.com'],
        priceClass: 'PriceClass_100',
        httpVersion: 'http2and3',
        certificateArn: 'arn:aws:acm:us-east-1:123456789012:certificate/11111111-1111-1111-1111-111111111111',
        vpcOriginId: 'vo_0123456789abcdef',
        originVerifyHeaderName: 'X-Archimancy-Origin-Verify',
        verifyHeaderSecretName: '/app/staging/origin-verify',
        webAclArn: 'arn:aws:wafv2:us-east-1:123456789012:global/webacl/neutral/1111',
        viewerRequestFunctionArn: 'arn:aws:cloudfront::123456789012:function/neutral-gate',
        behaviors: [
          {
            id: 'assets',
            pathPattern: '/assets/*',
            allowedMethods: ['GET', 'HEAD', 'OPTIONS'],
            cachedMethods: ['GET', 'HEAD'],
            compress: true,
            viewerProtocolPolicy: 'redirect-to-https',
          },
          {
            id: 'object-publications',
            pathPattern: '/__archimancy/v1/objects/*/publications/*',
            allowedMethods: ['GET', 'HEAD'],
            cachedMethods: ['GET', 'HEAD'],
            compress: true,
            viewerProtocolPolicy: 'redirect-to-https',
          },
          {
            id: 'default',
            pathPattern: '/*',
            allowedMethods: ['GET', 'HEAD', 'OPTIONS', 'PUT', 'POST', 'PATCH', 'DELETE'],
            cachedMethods: ['GET', 'HEAD'],
            compress: true,
            viewerProtocolPolicy: 'redirect-to-https',
          },
        ],
      },
      'origin-verify-secret-val',
    );

    expect(config.Origins.Items?.[0]?.VpcOriginConfig?.VpcOriginId).toBe('vo_0123456789abcdef');
    expect(config.Origins.Items?.[0]?.OriginPath).toBe('');
    expect(config.Origins.Items?.[0]?.ConnectionAttempts).toBe(3);
    expect(config.Origins.Items?.[0]?.ConnectionTimeout).toBe(10);
    expect(config.Origins.Items?.[0]?.OriginShield).toEqual({ Enabled: false });
    expect(config.Origins.Items?.[0]?.OriginAccessControlId).toBe('');
    expect(config.Origins.Items?.[0]?.CustomHeaders?.Items).toEqual([{
      HeaderName: 'X-Archimancy-Origin-Verify',
      HeaderValue: 'origin-verify-secret-val',
    }]);
    expect(config.WebACLId).toBe('arn:aws:wafv2:us-east-1:123456789012:global/webacl/neutral/1111');
    expect(config.ViewerCertificate?.CloudFrontDefaultCertificate).toBe(false);
    expect(config.ViewerCertificate?.MinimumProtocolVersion).toBe('TLSv1.2_2021');

    expect(config.CacheBehaviors?.Items?.map(b => b.PathPattern)).toEqual([
      '/assets/*',
      '/__archimancy/v1/objects/*/publications/*',
    ]);
    for (const behavior of [config.DefaultCacheBehavior, ...(config.CacheBehaviors?.Items ?? [])]) {
      expect(behavior.TrustedSigners).toEqual({ Enabled: false, Quantity: 0 });
      expect(behavior.TrustedKeyGroups).toEqual({ Enabled: false, Quantity: 0 });
      expect(behavior.SmoothStreaming).toBe(false);
      expect(behavior.LambdaFunctionAssociations).toEqual({ Quantity: 0 });
      expect(behavior.FieldLevelEncryptionId).toBe('');
    }
    expect(config.CacheBehaviors?.Items?.[0]?.CachePolicyId).toBe(AWS_CLOUDFRONT_MANAGED_CACHING_OPTIMIZED_POLICY_ID);
    expect(config.CacheBehaviors?.Items?.[0]?.OriginRequestPolicyId).toBeUndefined();
    expect(config.CacheBehaviors?.Items?.[1]?.CachePolicyId).toBe(AWS_CLOUDFRONT_MANAGED_CACHING_OPTIMIZED_POLICY_ID);
    expect(config.CacheBehaviors?.Items?.[1]?.OriginRequestPolicyId).toBe(AWS_CLOUDFRONT_MANAGED_ALL_VIEWER_EXCEPT_HOST_POLICY_ID);
    expect(config.DefaultCacheBehavior.CachePolicyId).toBe(AWS_CLOUDFRONT_MANAGED_CACHING_DISABLED_POLICY_ID);
    expect(config.DefaultCacheBehavior.OriginRequestPolicyId).toBe(AWS_CLOUDFRONT_MANAGED_ALL_VIEWER_POLICY_ID);
    expect(config.DefaultCacheBehavior.FunctionAssociations?.Items?.[0]?.FunctionARN).toBe(
      'arn:aws:cloudfront::123456789012:function/neutral-gate',
    );

    // Without verify header or viewer function, required nested collections still emit { Quantity: 0 }.
    const minimalConfig = buildCloudFrontDistributionConfig({
      name: 'neutral-minimal-cdn',
      domain: 's2.staging.example.com',
      aliases: ['s2.staging.example.com'],
      priceClass: 'PriceClass_100',
      httpVersion: 'http2and3',
      certificateArn: 'arn:aws:acm:us-east-1:123456789012:certificate/11111111-1111-1111-1111-111111111111',
      vpcOriginId: 'vo_minimal',
      behaviors: [],
    });
    expect(minimalConfig.Origins.Items?.[0]?.CustomHeaders).toEqual({ Quantity: 0 });
    expect(minimalConfig.DefaultCacheBehavior.FunctionAssociations).toEqual({ Quantity: 0 });
    expect(minimalConfig.CacheBehaviors).toEqual({ Quantity: 0 });
  });

  it('substitutes staging access-token secrets into CloudFront Function templates safely and fails closed when missing', () => {
    const rendered = resolveCloudFrontFunctionCode(
      {
        name: 'neutral-gate',
        runtime: 'cloudfront-js-2.0',
        accessControlSecretName: '/app/staging/gate',
        codeTemplate: 'var EXPECTED_TOKEN = "__ARCHIMANCY_CDN_ACCESS_TOKEN__";',
      },
      'tok"with\\chars',
    );
    expect(rendered).toBe('var EXPECTED_TOKEN = "tok\\"with\\\\chars";');

    expect(() => resolveCloudFrontFunctionCode({
      name: 'neutral-gate',
      runtime: 'cloudfront-js-2.0',
      accessControlSecretName: '/app/staging/gate',
      codeTemplate: 'var EXPECTED_TOKEN = "__ARCHIMANCY_CDN_ACCESS_TOKEN__";',
    })).toThrow(/requires secret/u);
  });

  it('extracts raw tokens and JSON {"token":"..."} Secrets Manager values cleanly', () => {
    expect(extractCdnSecretToken('raw-secret-123')).toBe('raw-secret-123');
    expect(extractCdnSecretToken('  {"token":"tok-abc-123"}  ')).toBe('tok-abc-123');
    expect(extractCdnSecretToken('{"token":"  trimmed-token  "}')).toBe('trimmed-token');
    expect(extractCdnSecretToken('{"other":"value"}')).toBe('{"other":"value"}');
    expect(() => extractCdnSecretToken('   ', '/app/staging/empty')).toThrow(/empty SecretString/u);
  });

  it('registers all 6 CDN providers with the real Alchemy v2 provider contract (version, list, read, reconcile, delete)', async () => {
    const collection = await Effect.runPromise(
      Provider.collection([...applicationAwsCdnResources]).pipe(
        Effect.provide(
          applicationAwsCdnProviderLayer().pipe(
            Layer.provide(Layer.mergeAll(
              applicationAwsNativeAuthority({ region: 'us-east-1', accountId: '123456789012', environment: {} }),
              FetchHttpClient.layer,
            )),
            Layer.orDie,
          ),
        ),
      ),
    );
    const expectedTypes = [
      'Archimancy.AWS.CloudFront.VpcOrigin',
      'Archimancy.AWS.CloudFront.Function',
      'Archimancy.AWS.CloudFront.CachePolicy',
      'Archimancy.AWS.WAFv2.IPSet',
      'Archimancy.AWS.WAFv2.WebACL',
      'Archimancy.AWS.CloudFront.Distribution',
    ];
    for (const type of expectedTypes) {
      const provider = collection.get(type);
      expect(provider, `provider for ${type}`).toBeDefined();
      if (!provider) throw new Error(`Expected provider for ${type}`);
      expect(provider.version).toBe(1);
      expect(typeof provider.list).toBe('function');
      expect(typeof provider.read).toBe('function');
      expect(typeof provider.reconcile).toBe('function');
      expect(typeof provider.delete).toBe('function');
      expect(await Effect.runPromise(provider.list())).toEqual([]);
    }
  });

  it('reconciles VpcOrigin idempotently, polls Deploying -> Deployed, fails on Failed, and deletes with fresh ETag', async () => {
    let statusSequence = ['Deploying', 'Deployed'];
    let storedConfig: { Name: string; Arn: string; HTTPPort: number; HTTPSPort: number; OriginProtocolPolicy: 'https-only' | 'match-viewer' | 'http-only' } | undefined;
    let currentEtag = 'etag-1';
    const createVpcOrigin = vi.fn((config) => {
      storedConfig = config;
      return Effect.succeed({
        vpcOriginId: 'vo-123',
        vpcOriginArn: 'arn:aws:cloudfront::123456789012:vpc-origin/vo-123',
        status: statusSequence.shift() ?? 'Deployed',
        etag: currentEtag,
        endpointConfig: config,
      });
    });
    const updateVpcOrigin = vi.fn((id: string, etag: string, config) => {
      expect(etag).toBe(currentEtag);
      storedConfig = config;
      currentEtag = 'etag-3';
      return Effect.succeed({
        vpcOriginId: id,
        vpcOriginArn: 'arn:aws:cloudfront::123456789012:vpc-origin/vo-123',
        status: 'Deploying',
        etag: currentEtag,
        endpointConfig: config,
      });
    });
    const getVpcOrigin = vi.fn((id: string) => {
      if (!storedConfig || id !== 'vo-123') return Effect.succeed(undefined);
      const nextStatus = statusSequence.shift() ?? 'Deployed';
      if (nextStatus === 'Deployed' && currentEtag === 'etag-1') currentEtag = 'etag-2';
      return Effect.succeed({
        vpcOriginId: id,
        vpcOriginArn: 'arn:aws:cloudfront::123456789012:vpc-origin/vo-123',
        status: nextStatus,
        etag: currentEtag,
        endpointConfig: storedConfig,
      });
    });
    const deleteVpcOrigin = vi.fn(() => Effect.void);
    const api = {
      getVpcOrigin,
      findVpcOriginByName: vi.fn((name: string) => Effect.succeed(storedConfig?.Name === name ? 'vo-123' : undefined)),
      createVpcOrigin,
      updateVpcOrigin,
      deleteVpcOrigin,
      sleep: () => Effect.void,
      pollIntervalMs: 1,
      maxWaitMs: 10,
    };

    const props = {
      name: 'neutral-vpc-origin',
      albArn: 'arn:aws:elasticloadbalancing:us-east-1:123456789012:loadbalancer/net/internal-gw/0123456789abcdef',
      httpPort: 80,
      httpsPort: 443,
      protocolPolicy: 'https-only' as const,
    };
    const created = await Effect.runPromise(reconcileApplicationAwsCloudFrontVpcOrigin(api, props, undefined));
    expect(created).toEqual({
      vpcOriginId: 'vo-123',
      vpcOriginArn: 'arn:aws:cloudfront::123456789012:vpc-origin/vo-123',
      etag: 'etag-2',
    });
    expect(createVpcOrigin).toHaveBeenCalledTimes(1);

    // Re-applying with unchanged config adopts/reuses without triggering another update.
    const unchanged = await Effect.runPromise(reconcileApplicationAwsCloudFrontVpcOrigin(api, props, undefined));
    expect(unchanged.vpcOriginId).toBe('vo-123');
    expect(updateVpcOrigin).not.toHaveBeenCalled();

    // Updating the origin ARN triggers updateVpcOrigin and polls until Deployed.
    statusSequence = ['Deployed'];
    const updated = await Effect.runPromise(reconcileApplicationAwsCloudFrontVpcOrigin(
      api,
      { ...props, albArn: 'arn:aws:elasticloadbalancing:us-east-1:123456789012:loadbalancer/net/internal-gw/fedcba9876543210' },
      created,
    ));
    expect(updateVpcOrigin).toHaveBeenCalledTimes(1);
    expect(updated.etag).toBe('etag-3');

    await Effect.runPromise(deleteApplicationAwsCloudFrontVpcOrigin(api, updated));
    expect(deleteVpcOrigin).toHaveBeenCalledWith('vo-123', 'etag-3');

    // Failed VPC Origin state fails cleanly instead of looping forever.
    statusSequence = ['Failed'];
    await expect(Effect.runPromise(reconcileApplicationAwsCloudFrontVpcOrigin(
      { ...api, findVpcOriginByName: () => Effect.succeed(undefined) },
      props,
      undefined,
    ))).rejects.toThrow(/entered Failed state/u);
  });

  it('reconciles CloudFront Function, WAF IPSet, WAF WebACL, and Distribution idempotently across create, update, and delete', async () => {
    // 1. CloudFront Function create -> update + publish -> delete
    let fnExists = false;
    const fnApi = {
      readSecret: vi.fn(() => Effect.succeed('tok-secret')),
      describeFunction: vi.fn(() => Effect.succeed(fnExists ? { functionName: 'neutral-gate', functionArn: 'arn:fn', etag: 'fn-e1' } : undefined)),
      createFunction: vi.fn(() => {
        fnExists = true;
        return Effect.succeed({ functionName: 'neutral-gate', functionArn: 'arn:fn', etag: 'fn-e1' });
      }),
      updateFunction: vi.fn(() => Effect.succeed({ functionName: 'neutral-gate', functionArn: 'arn:fn', etag: 'fn-e2' })),
      publishFunction: vi.fn(() => Effect.succeed({ functionArn: 'arn:fn' })),
      deleteFunction: vi.fn(() => Effect.void),
    };
    const fnProps = {
      name: 'neutral-gate',
      runtime: 'cloudfront-js-2.0' as const,
      codeTemplate: 'var T = "__ARCHIMANCY_CDN_ACCESS_TOKEN__";',
      accessControlSecretName: '/app/staging/gate',
    };
    const fn1 = await Effect.runPromise(reconcileApplicationAwsCloudFrontFunction(fnApi, fnProps, undefined));
    expect(fn1).toEqual({ functionName: 'neutral-gate', functionArn: 'arn:fn', etag: 'fn-e1' });
    const fn2 = await Effect.runPromise(reconcileApplicationAwsCloudFrontFunction(fnApi, fnProps, fn1));
    expect(fn2.etag).toBe('fn-e2');
    expect(fnApi.publishFunction).toHaveBeenCalledTimes(2);
    await Effect.runPromise(deleteApplicationAwsCloudFrontFunction(fnApi, fn2));
    expect(fnApi.deleteFunction).toHaveBeenCalledWith('neutral-gate', 'fn-e1');

    // 2. WAF IPSet create -> adopt/update -> delete
    let ipSetCreated = false;
    const ipSetApi = {
      getIPSet: vi.fn(() => Effect.succeed(ipSetCreated ? { ipSetId: 'ip-1', ipSetArn: 'arn:ip-1', lockToken: 'lt-1' } : undefined)),
      findIPSetByName: vi.fn(() => Effect.succeed(ipSetCreated ? { id: 'ip-1', name: 'neutral-ips' } : undefined)),
      createIPSet: vi.fn(() => {
        ipSetCreated = true;
        return Effect.succeed({ ipSetId: 'ip-1', ipSetArn: 'arn:ip-1', lockToken: 'lt-1' });
      }),
      updateIPSet: vi.fn(() => Effect.succeed('lt-2')),
      deleteIPSet: vi.fn(() => Effect.void),
    };
    const ip1 = await Effect.runPromise(reconcileApplicationAwsWafIpSet(ipSetApi, { name: 'neutral-ips', ipAddressVersion: 'IPV4', addresses: ['203.0.113.1/32'] }, undefined));
    expect(ip1.lockToken).toBe('lt-1');
    const ip2 = await Effect.runPromise(reconcileApplicationAwsWafIpSet(ipSetApi, { name: 'neutral-ips', ipAddressVersion: 'IPV4', addresses: ['203.0.113.2/32'] }, undefined));
    expect(ip2.lockToken).toBe('lt-2');
    await Effect.runPromise(deleteApplicationAwsWafIpSet(ipSetApi, 'neutral-ips', ip2));
    expect(ipSetApi.deleteIPSet).toHaveBeenCalledWith('neutral-ips', 'ip-1', 'lt-1');

    // 3. WAF WebACL create -> update -> delete
    let aclCreated = false;
    const aclApi = {
      getWebACL: vi.fn(() => Effect.succeed(aclCreated ? { webAclId: 'acl-1', webAclArn: 'arn:acl-1', lockToken: 'wlt-1' } : undefined)),
      findWebACLByName: vi.fn(() => Effect.succeed(aclCreated ? { id: 'acl-1', name: 'neutral-acl' } : undefined)),
      createWebACL: vi.fn(() => {
        aclCreated = true;
        return Effect.succeed({ webAclId: 'acl-1', webAclArn: 'arn:acl-1', lockToken: 'wlt-1' });
      }),
      updateWebACL: vi.fn(() => Effect.succeed('wlt-2')),
      deleteWebACL: vi.fn(() => Effect.void),
    };
    const acl1 = await Effect.runPromise(reconcileApplicationAwsWafWebAcl(aclApi, { name: 'neutral-acl', allowIpSetArns: ['arn:ip-1'] }, undefined));
    const acl2 = await Effect.runPromise(reconcileApplicationAwsWafWebAcl(aclApi, { name: 'neutral-acl', allowIpSetArns: ['arn:ip-1'] }, acl1));
    expect(acl2.lockToken).toBe('wlt-2');
    await Effect.runPromise(deleteApplicationAwsWafWebAcl(aclApi, 'neutral-acl', acl2));
    expect(aclApi.deleteWebACL).toHaveBeenCalledWith('neutral-acl', 'acl-1', 'wlt-1');

    // 4. Distribution create -> update preserving CallerReference -> delete disabling first
    let storedDistConfig: ReturnType<typeof buildCloudFrontDistributionConfig> | undefined;
    const distApi = {
      readSecret: vi.fn(() => Effect.succeed('verify-secret')),
      getDistribution: vi.fn(() => Effect.succeed(storedDistConfig ? { distributionId: 'E123', distributionArn: 'arn:dist', domainName: 'd123.cloudfront.net', etag: 'de-1' } : undefined)),
      getDistributionConfig: vi.fn(() => Effect.succeed(storedDistConfig ? { id: 'E123', etag: 'de-1', config: storedDistConfig } : undefined)),
      findDistributionByDomainOrComment: vi.fn(() => Effect.succeed(storedDistConfig ? 'E123' : undefined)),
      createDistribution: vi.fn((config) => {
        storedDistConfig = { ...config, CallerReference: 'orig-ref' };
        return Effect.succeed({ distributionId: 'E123', distributionArn: 'arn:dist', domainName: 'd123.cloudfront.net', etag: 'de-1' });
      }),
      updateDistribution: vi.fn((id: string, _etag: string, config) => {
        storedDistConfig = config;
        return Effect.succeed({ distributionId: id, distributionArn: 'arn:dist', domainName: 'd123.cloudfront.net', etag: config.Enabled ? 'de-2' : 'de-disabled' });
      }),
      deleteDistribution: vi.fn(() => Effect.void),
    };
    const distProps = {
      name: 'neutral-cdn',
      domain: 's1.staging.example.com',
      aliases: ['s1.staging.example.com'],
      priceClass: 'PriceClass_100' as const,
      httpVersion: 'http2and3' as const,
      certificateArn: 'arn:aws:acm:us-east-1:123456789012:certificate/11111111-1111-1111-1111-111111111111',
      vpcOriginId: 'vo-123',
      originVerifyHeaderName: 'X-Archimancy-Origin-Verify',
      verifyHeaderSecretName: '/app/staging/verify',
      behaviors: [],
    };
    const d1 = await Effect.runPromise(reconcileApplicationAwsCloudFrontDistribution(distApi, distProps, undefined));
    expect(d1.distributionId).toBe('E123');
    const d2 = await Effect.runPromise(reconcileApplicationAwsCloudFrontDistribution(distApi, distProps, d1));
    expect(d2.etag).toBe('de-2');
    expect(storedDistConfig?.CallerReference).toBe('orig-ref');
    await Effect.runPromise(deleteApplicationAwsCloudFrontDistribution(distApi, d2));
    expect(distApi.deleteDistribution).toHaveBeenCalledWith('E123', 'de-disabled');
  });

  it('preserves existing CloudFront Logging, Restrictions, and CustomErrorResponses on UpdateDistribution while applying updated CacheBehaviors', async () => {
    const existingLogging = {
      Enabled: true,
      IncludeCookies: false,
      Bucket: 'neutral-cdn-logs.s3.amazonaws.com',
      Prefix: 'cdn/',
    };
    const existingRestrictions = {
      GeoRestriction: { RestrictionType: 'none' as const, Quantity: 0, Items: [] },
    };
    const existingCustomErrorResponses = {
      Quantity: 1,
      Items: [{ ErrorCode: 404, ResponsePagePath: '/404.html', ResponseCode: '404', ErrorCachingMinTTL: 60 }],
    };

    const initialProps = {
      name: 'neutral-cdn-preserve',
      domain: 's1.staging.example.com',
      aliases: ['s1.staging.example.com'],
      priceClass: 'PriceClass_100' as const,
      httpVersion: 'http2and3' as const,
      certificateArn: 'arn:aws:acm:us-east-1:123456789012:certificate/11111111-1111-1111-1111-111111111111',
      vpcOriginId: 'vo-123',
      originVerifyHeaderName: 'X-Archimancy-Origin-Verify',
      verifyHeaderSecretName: '/app/staging/verify',
      behaviors: [
        {
          id: 'assets' as const,
          pathPattern: '/assets/*',
          allowedMethods: ['GET', 'HEAD', 'OPTIONS'],
          cachedMethods: ['GET', 'HEAD'],
          compress: true,
          viewerProtocolPolicy: 'redirect-to-https' as const,
        },
        {
          id: 'default' as const,
          pathPattern: '/*',
          allowedMethods: ['GET', 'HEAD', 'OPTIONS', 'PUT', 'POST', 'PATCH', 'DELETE'],
          cachedMethods: ['GET', 'HEAD'],
          compress: true,
          viewerProtocolPolicy: 'redirect-to-https' as const,
        },
      ],
    };

    const initialAwsConfig = {
      ...buildCloudFrontDistributionConfig(initialProps, 'verify-secret'),
      CallerReference: 'aws-orig-caller-ref',
      Logging: existingLogging,
      Restrictions: existingRestrictions,
      CustomErrorResponses: existingCustomErrorResponses,
      WebACLId: 'arn:aws:wafv2:us-east-1:123456789012:global/webacl/existing/1111',
      Staging: false,
      DefaultRootObject: '',
    };

    let updatedPayload: ReturnType<typeof buildCloudFrontDistributionConfig> | undefined;
    const distApi = {
      readSecret: vi.fn(() => Effect.succeed('verify-secret')),
      getDistribution: vi.fn(() => Effect.succeed({
        distributionId: 'E456',
        distributionArn: 'arn:aws:cloudfront::123456789012:distribution/E456',
        domainName: 'd456.cloudfront.net',
        etag: 'etag-1',
      })),
      getDistributionConfig: vi.fn(() => Effect.succeed({
        id: 'E456',
        etag: 'etag-1',
        config: initialAwsConfig,
      })),
      findDistributionByDomainOrComment: vi.fn(() => Effect.succeed('E456')),
      createDistribution: vi.fn(() => Effect.die('unexpected create')),
      updateDistribution: vi.fn((id: string, _etag: string, config: ReturnType<typeof buildCloudFrontDistributionConfig>) => {
        updatedPayload = config;
        return Effect.succeed({
          distributionId: id,
          distributionArn: 'arn:aws:cloudfront::123456789012:distribution/E456',
          domainName: 'd456.cloudfront.net',
          etag: 'etag-2',
        });
      }),
      deleteDistribution: vi.fn(() => Effect.void),
    };

    const nextProps = {
      ...initialProps,
      behaviors: [
        ...initialProps.behaviors.filter((behavior) => behavior.id !== 'default'),
        {
          id: 'object-publications' as const,
          pathPattern: '/media-images/*',
          allowedMethods: ['GET', 'HEAD'],
          cachedMethods: ['GET', 'HEAD'],
          compress: true,
          viewerProtocolPolicy: 'redirect-to-https' as const,
        },
        ...initialProps.behaviors.filter((behavior) => behavior.id === 'default'),
      ],
    };

    const updated = await Effect.runPromise(reconcileApplicationAwsCloudFrontDistribution(
      distApi,
      nextProps,
      {
        distributionId: 'E456',
        distributionArn: 'arn:aws:cloudfront::123456789012:distribution/E456',
        domainName: 'd456.cloudfront.net',
        etag: 'etag-1',
      },
    ));

    expect(updated.etag).toBe('etag-2');
    expect(distApi.updateDistribution).toHaveBeenCalledTimes(1);
    expect(updatedPayload?.CallerReference).toBe('aws-orig-caller-ref');
    expect(updatedPayload?.Logging).toEqual(existingLogging);
    expect(updatedPayload?.Restrictions).toEqual(existingRestrictions);
    expect(updatedPayload?.CustomErrorResponses).toEqual(existingCustomErrorResponses);
    expect(updatedPayload?.WebACLId).toBe('arn:aws:wafv2:us-east-1:123456789012:global/webacl/existing/1111');
    expect(updatedPayload?.CacheBehaviors?.Items?.map((item) => item.PathPattern)).toEqual([
      '/assets/*',
      '/media-images/*',
    ]);

    // When existing.config omits optional top-level AWS fields, UpdateDistribution still supplies required defaults.
    const apiWithoutLogging = {
      ...distApi,
      getDistributionConfig: vi.fn(() => Effect.succeed({
        id: 'E456',
        etag: 'etag-2',
        config: buildCloudFrontDistributionConfig(initialProps, 'verify-secret'),
      })),
    };
    await Effect.runPromise(reconcileApplicationAwsCloudFrontDistribution(apiWithoutLogging, nextProps, updated));
    expect(updatedPayload?.DefaultRootObject).toBe('');
    expect(updatedPayload?.OriginGroups).toEqual({ Quantity: 0 });
    expect(updatedPayload?.CustomErrorResponses).toEqual({ Quantity: 0 });
    expect(updatedPayload?.Logging).toEqual({
      Enabled: false,
      IncludeCookies: false,
      Bucket: '',
      Prefix: '',
    });
    expect(updatedPayload?.Restrictions).toEqual({
      GeoRestriction: { RestrictionType: 'none', Quantity: 0 },
    });
    expect(updatedPayload?.WebACLId).toBe('');
    expect(updatedPayload?.IsIPV6Enabled).toBe(true);
    expect(updatedPayload?.ViewerCertificate?.CloudFrontDefaultCertificate).toBe(false);
    expect(updatedPayload?.Origins.Items?.[0]).toMatchObject({
      OriginPath: '',
      ConnectionAttempts: 3,
      ConnectionTimeout: 10,
      OriginShield: { Enabled: false },
      OriginAccessControlId: '',
    });
    for (const behavior of [updatedPayload?.DefaultCacheBehavior, ...(updatedPayload?.CacheBehaviors?.Items ?? [])]) {
      expect(behavior).toMatchObject({
        TrustedSigners: { Enabled: false, Quantity: 0 },
        TrustedKeyGroups: { Enabled: false, Quantity: 0 },
        SmoothStreaming: false,
        LambdaFunctionAssociations: { Quantity: 0 },
        FunctionAssociations: { Quantity: 0 },
        FieldLevelEncryptionId: '',
      });
    }
  });

  it('defaults CloudFront VPC Origin first-creation poll timeout to 15 minutes (900000ms)', async () => {
    let getCalls = 0;
    const vpcProps = {
      name: 'neutral-vpc-origin-slow',
      albArn: 'arn:aws:elasticloadbalancing:us-east-1:123456789012:loadbalancer/net/internal-gw/1234567890abcdef',
      httpPort: 80,
      httpsPort: 443,
      protocolPolicy: 'https-only' as const,
    };

    // Simulate 3 polls at 300_000ms intervals (~15 minutes) before reaching Deployed without passing maxWaitMs.
    const apiDeployingSlowly = {
      getVpcOrigin: vi.fn((id: string) => {
        getCalls += 1;
        return Effect.succeed({
          vpcOriginId: id,
          vpcOriginArn: `arn:aws:cloudfront::123456789012:vpc-origin/${id}`,
          etag: `etag-${getCalls}`,
          status: getCalls >= 3 ? 'Deployed' : 'Deploying',
          endpointConfig: {
            Name: vpcProps.name,
            Arn: vpcProps.albArn,
            HTTPPort: 80,
            HTTPSPort: 443,
            OriginProtocolPolicy: 'https-only' as const,
          },
        });
      }),
      findVpcOriginByName: vi.fn(() => Effect.succeed(undefined)),
      createVpcOrigin: vi.fn(() => Effect.succeed({
        vpcOriginId: 'vo-slow-1',
        vpcOriginArn: 'arn:aws:cloudfront::123456789012:vpc-origin/vo-slow-1',
        etag: 'etag-0',
        status: 'Deploying',
      })),
      updateVpcOrigin: vi.fn(() => Effect.die('unexpected update')),
      deleteVpcOrigin: vi.fn(() => Effect.void),
      pollIntervalMs: 300_000,
      sleep: vi.fn(() => Effect.void),
    };

    const deployed = await Effect.runPromise(reconcileApplicationAwsCloudFrontVpcOrigin(apiDeployingSlowly, vpcProps, undefined));
    expect(deployed.vpcOriginId).toBe('vo-slow-1');
    expect(apiDeployingSlowly.sleep).toHaveBeenCalledTimes(3);

    // Still Deploying past 900_000ms fails with the 900000ms default timeout message.
    const apiNeverDeploys = {
      ...apiDeployingSlowly,
      getVpcOrigin: vi.fn((id: string) => Effect.succeed({
        vpcOriginId: id,
        vpcOriginArn: `arn:aws:cloudfront::123456789012:vpc-origin/${id}`,
        etag: 'etag-stuck',
        status: 'Deploying',
      })),
      sleep: vi.fn(() => Effect.void),
    };
    await expect(
      Effect.runPromise(reconcileApplicationAwsCloudFrontVpcOrigin(apiNeverDeploys, vpcProps, undefined)),
    ).rejects.toThrow(/within 900000ms/u);
  });

  it('builds and reconciles custom origin-Cache-Control CloudFront CachePolicy and wires CachePolicyId onto distribution behaviors', async () => {
    const policyProps = {
      name: 'neutral-plat-staging-default-cache',
      comment: 'Honors origin Cache-Control with auth/session cookie isolation',
      minTtlSeconds: 0,
      defaultTtlSeconds: 0,
      maxTtlSeconds: 31_536_000,
      enableAcceptEncodingGzip: true,
      enableAcceptEncodingBrotli: true,
      headers: 'allowlist' as const,
      headerAllowlist: ['Authorization', 'Host'],
      cookies: 'allowlist' as const,
      cookieAllowlist: ['ory_kratos_session', 'archimancy_session'],
      queryStrings: 'all' as const,
    };
    const policyConfig = buildCloudFrontCachePolicyConfig(policyProps);
    expect(policyConfig).toEqual({
      Name: 'neutral-plat-staging-default-cache',
      Comment: 'Honors origin Cache-Control with auth/session cookie isolation',
      MinTTL: 0,
      DefaultTTL: 0,
      MaxTTL: 31_536_000,
      ParametersInCacheKeyAndForwardedToOrigin: {
        EnableAcceptEncodingGzip: true,
        EnableAcceptEncodingBrotli: true,
        HeadersConfig: {
          HeaderBehavior: 'whitelist',
          Headers: { Quantity: 2, Items: ['Authorization', 'Host'] },
        },
        CookiesConfig: {
          CookieBehavior: 'whitelist',
          Cookies: { Quantity: 2, Items: ['ory_kratos_session', 'archimancy_session'] },
        },
        QueryStringsConfig: { QueryStringBehavior: 'all' },
      },
    });

    // Reconcile create -> update -> delete lifecycle.
    let storedEtag = 'cp-etag-1';
    const createCachePolicy = vi.fn((config) => Effect.succeed({
      cachePolicyId: 'cp-custom-default-1',
      name: config.Name,
      etag: storedEtag,
    }));
    const updateCachePolicy = vi.fn((id: string, _etag: string, config) => {
      storedEtag = 'cp-etag-2';
      return Effect.succeed({ cachePolicyId: id, name: config.Name, etag: storedEtag });
    });
    const deleteCachePolicy = vi.fn(() => Effect.void);
    let exists = false;
    const api = {
      getCachePolicyConfig: vi.fn((id: string) => Effect.succeed(
        exists ? { id, etag: storedEtag, config: policyConfig } : undefined,
      )),
      findCachePolicyByName: vi.fn(() => Effect.succeed(undefined)),
      createCachePolicy: (config: typeof policyConfig) => {
        exists = true;
        return createCachePolicy(config);
      },
      updateCachePolicy,
      deleteCachePolicy,
    };
    const created = await Effect.runPromise(reconcileApplicationAwsCloudFrontCachePolicy(api, policyProps, undefined));
    expect(created).toEqual({ cachePolicyId: 'cp-custom-default-1', name: policyProps.name, etag: 'cp-etag-1' });
    expect(createCachePolicy).toHaveBeenCalledTimes(1);

    const updated = await Effect.runPromise(reconcileApplicationAwsCloudFrontCachePolicy(api, policyProps, created));
    expect(updated).toEqual({ cachePolicyId: 'cp-custom-default-1', name: policyProps.name, etag: 'cp-etag-2' });
    expect(updateCachePolicy).toHaveBeenCalledTimes(1);

    await Effect.runPromise(deleteApplicationAwsCloudFrontCachePolicy(api, updated));
    expect(deleteCachePolicy).toHaveBeenCalledWith('cp-custom-default-1', 'cp-etag-2');

    // Distribution wires custom cachePolicyId when supplied and preserves managed CachingOptimized for /assets/*.
    const distConfig = buildCloudFrontDistributionConfig({
      name: 'neutral-custom-policy-cdn',
      domain: 's1.staging.example.com',
      aliases: ['s1.staging.example.com'],
      priceClass: 'PriceClass_100',
      httpVersion: 'http2and3',
      certificateArn: 'arn:aws:acm:us-east-1:123456789012:certificate/11111111-1111-1111-1111-111111111111',
      vpcOriginId: 'vo_123',
      behaviors: [
        {
          id: 'assets',
          pathPattern: '/assets/*',
          allowedMethods: ['GET', 'HEAD', 'OPTIONS'],
          cachedMethods: ['GET', 'HEAD'],
          compress: true,
          viewerProtocolPolicy: 'redirect-to-https',
        },
        {
          id: 'object-publications',
          pathPattern: '/images/*',
          allowedMethods: ['GET', 'HEAD'],
          cachedMethods: ['GET', 'HEAD'],
          compress: true,
          viewerProtocolPolicy: 'redirect-to-https',
          cachePolicyId: 'cp-custom-publications-1',
        },
        {
          id: 'default',
          pathPattern: '/*',
          allowedMethods: ['GET', 'HEAD', 'OPTIONS', 'PUT', 'POST', 'PATCH', 'DELETE'],
          cachedMethods: ['GET', 'HEAD'],
          compress: true,
          viewerProtocolPolicy: 'redirect-to-https',
          cachePolicyId: 'cp-custom-default-1',
        },
      ],
    });
    expect(distConfig.CacheBehaviors?.Items?.[0]?.CachePolicyId).toBe(AWS_CLOUDFRONT_MANAGED_CACHING_OPTIMIZED_POLICY_ID);
    expect(distConfig.CacheBehaviors?.Items?.[1]?.CachePolicyId).toBe('cp-custom-publications-1');
    expect(distConfig.DefaultCacheBehavior.CachePolicyId).toBe('cp-custom-default-1');
    expect(distConfig.DefaultCacheBehavior.OriginRequestPolicyId).toBe(AWS_CLOUDFRONT_MANAGED_ALL_VIEWER_POLICY_ID);
  });
});
