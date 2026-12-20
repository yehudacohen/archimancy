import { describe, expect, it } from 'vitest';
import { createApplicationObjectStoreRuntimeHandle } from '../src/application-object-storage.js';
import {
  AWS,
  Cdn,
  applicationCdnRuntime,
  applicationObjectPublicationCdnPath,
  createApplicationCdnContext,
  createLocalNoopCdnRuntime,
  installApplicationCdnRuntimeResolver,
  invalidateApplicationObjectPublication,
  normalizeApplicationCdnPaths,
  secret,
} from '../src/index.js';

describe('Archimancy declarative CDN capability and ObjectStorage revocation hook', () => {
  it('defaults to a transparent local no-op CDN provider with safe path normalization and assetUrl', async () => {
    const runtime = applicationCdnRuntime();
    expect(runtime.provider).toBe('local');
    expect(runtime.publicOrigin).toBeUndefined();
    expect(runtime.assetUrl('/assets/app.js')).toBe('/assets/app.js');

    const result = await runtime.invalidatePaths(['/assets/a.js', '/assets/a.js', '/__archimancy/v1/objects/media/publications/pub-1']);
    expect(result).toEqual({
      invalidated: false,
      paths: ['/assets/a.js', '/__archimancy/v1/objects/media/publications/pub-1'],
      provider: 'local',
    });

    const localWithOrigin = createLocalNoopCdnRuntime({ publicOrigin: 'https://cdn.example.test/' });
    expect(localWithOrigin.publicOrigin).toBe('https://cdn.example.test');
    expect(localWithOrigin.assetUrl('/assets/app.css')).toBe('https://cdn.example.test/assets/app.css');

    expect(() => normalizeApplicationCdnPaths(['relative/path'])).toThrow(/must start with/u);
    expect(() => normalizeApplicationCdnPaths(['/assets/../secret'])).toThrow(/unsafe characters/u);
  });

  it('delegates context capability and automatic ObjectStorage publication revocation to installed CDN runtime', async () => {
    const invalidatedBatches: (readonly string[])[] = [];
    const dispose = installApplicationCdnRuntimeResolver(() => ({
      provider: 'aws-cloudfront',
      publicOrigin: 'https://edge.example.test',
      async invalidatePaths(paths) {
        const normalized = normalizeApplicationCdnPaths(paths);
        invalidatedBatches.push(normalized);
        return {
          invalidated: true,
          paths: normalized,
          invalidationId: 'I-TEST-001',
          provider: 'aws-cloudfront',
        };
      },
      assetUrl(path) {
        return `https://edge.example.test${path}`;
      },
    }));

    try {
      const cdn = createApplicationCdnContext();
      expect(cdn.publicOrigin).toBe('https://edge.example.test');
      expect(cdn.assetUrl('/assets/main.js')).toBe('https://edge.example.test/assets/main.js');

      const handle = createApplicationObjectStoreRuntimeHandle({
        name: 'catalog-media',
        objectMode: 'immutable',
        maxObjectBytes: 5 * 1024 * 1024,
        contentTypes: ['image/webp'],
        browserAccess: { upload: 'none', download: 'none', downloadAccess: 'owner', ttlSeconds: 300 },
        deletion: 'retained',
      });
      const revocation = await handle.revokePublication('pub_abc123');
      expect(revocation).toEqual({
        invalidated: true,
        paths: ['/__archimancy/v1/objects/catalog-media/publications/pub_abc123'],
        invalidationId: 'I-TEST-001',
        provider: 'aws-cloudfront',
      });
      expect(invalidatedBatches).toEqual([['/__archimancy/v1/objects/catalog-media/publications/pub_abc123']]);
    } finally {
      dispose();
    }
  });

  it('keeps ObjectStorage publication revocation non-blocking when CDN invalidation returns a transient error', async () => {
    const observedErrors: { readonly path: string; readonly message: string }[] = [];
    const failingCdn = {
      provider: 'aws-cloudfront' as const,
      async invalidatePaths(): Promise<never> {
        throw new Error('transient-503');
      },
      assetUrl(path: string) {
        return path;
      },
    };
    const result = await invalidateApplicationObjectPublication({
      store: 'public-assets',
      publicationId: 'pub-999',
      cdn: failingCdn,
      onError(error, path) {
        observedErrors.push({ path, message: error instanceof Error ? error.message : String(error) });
      },
    });
    expect(result).toEqual({
      invalidated: false,
      paths: [applicationObjectPublicationCdnPath('public-assets', 'pub-999')],
      provider: 'aws-cloudfront',
    });
    expect(observedErrors).toEqual([{
      path: '/__archimancy/v1/objects/public-assets/publications/pub-999',
      message: 'transient-503',
    }]);
  });

  it('validates declarative Cdn.local() and Cdn.awsCloudFront() provider implementations fail-closed', () => {
    const localImpl = Cdn.local();
    expect(localImpl.kind).toBe('local-cdn');

    const account = AWS.account({
      accountId: '123456789012',
      region: 'us-east-1',
      credentials: secret.env('AWS_TEST_CREDENTIALS'),
    });
    const cfImpl = Cdn.awsCloudFront({
      account,
      domain: 's1.staging.example.com',
      origin: {
        kind: 'vpc-origin',
        albArn: 'arn:aws:elasticloadbalancing:us-east-1:123456789012:loadbalancer/app/internal-gw/0123456789abcdef',
      },
      viewerAccess: { mode: 'ip-allowlist', cidrs: ['203.0.113.10/32'] },
    });
    expect(cfImpl.kind).toBe('aws-cloudfront');
    expect(cfImpl.viewerAccess.mode).toBe('ip-allowlist');

    expect(() => Cdn.awsCloudFront({
      account,
      domain: 's1.staging.example.com',
      origin: {
        kind: 'vpc-origin',
        albArn: 'arn:aws:elasticloadbalancing:us-east-1:123456789012:loadbalancer/app/internal-gw/0123456789abcdef',
      },
      viewerAccess: { mode: 'ip-allowlist', cidrs: [] },
    })).toThrow(/at least one CIDR/u);
  });
});
