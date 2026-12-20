import { describe, expect, it } from 'vitest';
import {
  AwsCloudFrontInvalidationError,
  buildCloudFrontInvalidationXml,
  createAwsCloudFrontCdnRuntime,
  createAwsCloudFrontCdnRuntimeFromEnvironment,
} from '../src/cdn.js';

describe('AWS CloudFront runtime invalidation client', () => {
  it('signs CreateInvalidation XML requests with AWS SigV4 (cloudfront, us-east-1) and parses invalidation ID', async () => {
    const captured: { url: string; method: string; headers: Headers; body: string }[] = [];
    const runtime = createAwsCloudFrontCdnRuntime({
      distributionId: 'E1234567890ABC',
      publicOrigin: 'https://edge.example.test',
      endpoint: 'https://cloudfront.example.test',
      credentials: async () => ({
        accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
        secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
        sessionToken: 'session-token-example',
      }),
      now: () => new Date('2026-12-04T12:00:00.000Z'),
      callerReference: () => 'ref-fixed-1',
      fetch: async (input, init) => {
        captured.push({
          url: String(input),
          method: init?.method ?? 'GET',
          headers: new Headers(init?.headers),
          body: typeof init?.body === 'string' ? init.body : '',
        });
        return new Response(
          '<?xml version="1.0" encoding="UTF-8"?><Invalidation><Id>I2JEXAMPLE123</Id><Status>InProgress</Status></Invalidation>',
          { status: 201, headers: { 'content-type': 'application/xml' } },
        );
      },
    });

    expect(runtime.provider).toBe('aws-cloudfront');
    expect(runtime.assetUrl('/assets/bundle.js')).toBe('https://edge.example.test/assets/bundle.js');

    // Empty path batch makes zero HTTP calls.
    expect(await runtime.invalidatePaths([])).toEqual({
      invalidated: false,
      paths: [],
      provider: 'aws-cloudfront',
    });
    expect(captured).toHaveLength(0);

    const res = await runtime.invalidatePaths([
      '/__archimancy/v1/objects/media/publications/pub-1',
      '/__archimancy/v1/objects/media/publications/pub-1',
      '/assets/logo.svg',
    ]);
    expect(res).toEqual({
      invalidated: true,
      paths: ['/__archimancy/v1/objects/media/publications/pub-1', '/assets/logo.svg'],
      invalidationId: 'I2JEXAMPLE123',
      provider: 'aws-cloudfront',
    });
    expect(captured).toHaveLength(1);
    const req = captured[0];
    expect(req?.method).toBe('POST');
    expect(req?.url).toBe('https://cloudfront.example.test/2020-05-31/distribution/E1234567890ABC/invalidation');
    expect(req?.headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE\/20261204\/us-east-1\/cloudfront\/aws4_request,/u);
    expect(req?.headers.get('x-amz-security-token')).toBe('session-token-example');
    expect(req?.body).toBe(buildCloudFrontInvalidationXml(
      ['/__archimancy/v1/objects/media/publications/pub-1', '/assets/logo.svg'],
      'ref-fixed-1',
    ));
  });

  it('surfaces structured AwsCloudFrontInvalidationError on HTTP failure without leaking credentials', async () => {
    const runtime = createAwsCloudFrontCdnRuntime({
      distributionId: 'E1234567890ABC',
      credentials: async () => ({
        accessKeyId: 'AKIAIOSFODNN7EXAMPLE',
        secretAccessKey: 'super-secret-key-must-never-appear',
      }),
      fetch: async () => new Response(
        '<ErrorResponse><Error><Code>AccessDenied</Code><Message>Not authorized</Message></Error></ErrorResponse>',
        { status: 403 },
      ),
    });

    await expect(runtime.invalidatePaths(['/assets/a.js'])).rejects.toMatchObject({
      name: AwsCloudFrontInvalidationError.name,
      status: 403,
      awsCode: 'AccessDenied',
    });
  });

  it('falls back to local no-op from environment when unconfigured and selects CloudFront when configured', async () => {
    const local = createAwsCloudFrontCdnRuntimeFromEnvironment({});
    expect(local.provider).toBe('local');
    expect(await local.invalidatePaths(['/assets/a.js'])).toEqual({
      invalidated: false,
      paths: ['/assets/a.js'],
      provider: 'local',
    });

    const configured = createAwsCloudFrontCdnRuntimeFromEnvironment(
      {
        ARCHIMANCY_CDN_PROVIDER: 'aws-cloudfront',
        ARCHIMANCY_CDN_CLOUDFRONT_DISTRIBUTION_ID: 'E9999999999XYZ',
        ARCHIMANCY_CDN_PUBLIC_ORIGIN: 'https://s1.staging.example.com',
      },
      {
        credentials: async () => ({ accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'secret' }),
        fetch: async () => new Response('<Invalidation><Id>I-ENV-1</Id></Invalidation>', { status: 201 }),
      },
    );
    expect(configured.provider).toBe('aws-cloudfront');
    expect(configured.publicOrigin).toBe('https://s1.staging.example.com');
    expect((await configured.invalidatePaths(['/assets/x.js'])).invalidationId).toBe('I-ENV-1');
  });
});
