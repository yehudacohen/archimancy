import { describe, expect, test } from 'vitest';
import {
  eksProductIdentityComposition,
  eksProductIdentityRoutesComposition,
} from '../src/eks-product-compositions.js';

function manifestResource(entry: { readonly props?: unknown }): object | undefined {
  if (!entry.props || typeof entry.props !== 'object') return undefined;
  const resource = Reflect.get(entry.props, 'resource');
  return resource && typeof resource === 'object' ? resource : undefined;
}

function getField(value: unknown, key: string): unknown {
  return value && typeof value === 'object' ? Reflect.get(value, key) : undefined;
}

function helmValuesConfigHash(release: unknown): unknown {
  const values = getField(getField(release, 'spec'), 'values');
  const annotations = getField(getField(getField(values, 'deployment'), 'podMetadata'), 'annotations');
  return getField(annotations, 'archimancy.com/config-hash');
}

describe('EKS product CDN identity and route compositions', () => {
  test('configures Kratos browser origin, cookie domain, and return URLs for CDN while preserving Hydra issuer', async () => {
    const rendered = await eksProductIdentityComposition.render({
      resourceId: 'product.identity',
      spec: {
        namespace: 'catalog-staging',
        issuer: 'https://catalog.staging.example.test',
        browserOrigin: 'https://s1.staging.example.test',
        identitySchema: '{"type":"object"}',
        kratosPrefix: '/__archimancy/v1/identity/kratos',
        kratosDatabase: 'db-kratos',
        hydraDatabase: 'db-hydra',
        cookieSecret: 'kratos-cookie',
        cipherSecret: 'kratos-cipher',
        systemSecret: 'hydra-system',
        hydraCookie: 'hydra-cookie',
        kratosImageTag: 'v1.3.1',
        hydraImageTag: 'v2.3.0',
        stablePlacement: {
          nodeSelector: { 'archimancy.com/stable': 'true' },
          tolerations: [{ key: 'archimancy.com/stable', operator: 'Equal', value: 'true', effect: 'NoSchedule' }],
        },
      },
      output: (value) => value,
      plan: { strict: true },
    });

    const resources = rendered.map(manifestResource).filter((item): item is object => item !== undefined);
    const kratosRelease = resources.find((item) => {
      const metadata = Reflect.get(item, 'metadata');
      return Reflect.get(item, 'kind') === 'HelmRelease' && metadata && typeof metadata === 'object' && Reflect.get(metadata, 'name') === 'identity-kratos';
    });
    const hydraRelease = resources.find((item) => {
      const metadata = Reflect.get(item, 'metadata');
      return Reflect.get(item, 'kind') === 'HelmRelease' && metadata && typeof metadata === 'object' && Reflect.get(metadata, 'name') === 'identity-hydra';
    });

    expect(kratosRelease).toBeDefined();
    expect(hydraRelease).toBeDefined();

    const kratosSerialized = JSON.stringify(kratosRelease);
    expect(kratosSerialized).toContain('https://s1.staging.example.test/__archimancy/v1/identity/kratos/');
    expect(kratosSerialized).toContain('"domain":"s1.staging.example.test"');
    expect(kratosSerialized).toContain('"same_site":"Lax"');
    expect(kratosSerialized).toContain('https://catalog.staging.example.test/');
    expect(kratosSerialized).toContain('https://s1.staging.example.test/');

    const hydraSerialized = JSON.stringify(hydraRelease);
    expect(hydraSerialized).toContain('"issuer":"https://catalog.staging.example.test"');
    expect(hydraSerialized).toContain('"public":"https://catalog.staging.example.test"');
    expect(hydraSerialized).toContain('https://s1.staging.example.test/__archimancy/v1/identity/oauth/login');
    expect(hydraSerialized).toContain('https://s1.staging.example.test/__archimancy/v1/identity/oauth/consent');

    // Both Kratos and Hydra enable configmap hashSumEnabled and annotate pod template with a
    // deterministic config hash so browserOrigin changes roll the Deployments automatically.
    const kratosValues = getField(getField(kratosRelease, 'spec'), 'values');
    const hydraValues = getField(getField(hydraRelease, 'spec'), 'values');
    expect(getField(kratosValues, 'configmap')).toEqual({ hashSumEnabled: true });
    expect(getField(hydraValues, 'configmap')).toEqual({ hashSumEnabled: true });
    const kratosHash1 = helmValuesConfigHash(kratosRelease);
    expect(kratosHash1).toMatch(/^[a-f0-9]{64}$/u);

    const renderedOtherOrigin = await eksProductIdentityComposition.render({
      resourceId: 'product.identity',
      spec: {
        namespace: 'catalog-staging',
        issuer: 'https://catalog.staging.example.test',
        browserOrigin: 'https://s2.staging.example.test',
        identitySchema: '{"type":"object"}',
        kratosPrefix: '/__archimancy/v1/identity/kratos',
        kratosDatabase: 'db-kratos',
        hydraDatabase: 'db-hydra',
        cookieSecret: 'kratos-cookie',
        cipherSecret: 'kratos-cipher',
        systemSecret: 'hydra-system',
        hydraCookie: 'hydra-cookie',
        kratosImageTag: 'v1.3.1',
        hydraImageTag: 'v2.3.0',
        stablePlacement: {
          nodeSelector: { 'archimancy.com/stable': 'true' },
          tolerations: [{ key: 'archimancy.com/stable', operator: 'Equal', value: 'true', effect: 'NoSchedule' }],
        },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const kratosRelease2 = renderedOtherOrigin.map(manifestResource).find((item) => {
      const metadata = item && Reflect.get(item, 'metadata');
      return item && Reflect.get(item, 'kind') === 'HelmRelease' && metadata && typeof metadata === 'object' && Reflect.get(metadata, 'name') === 'identity-kratos';
    });
    const kratosHash2 = helmValuesConfigHash(kratosRelease2);
    expect(kratosHash2).toMatch(/^[a-f0-9]{64}$/u);
    expect(kratosHash2).not.toBe(kratosHash1);
  });

  test('adds deduplicated CDN extraHostnames to identity public HTTPRoute', async () => {
    const rendered = await eksProductIdentityRoutesComposition.render({
      resourceId: 'product.identity-routes',
      spec: {
        namespace: 'catalog-staging',
        hostname: 'catalog.staging.example.test',
        extraHostnames: ['s1.staging.example.test', 'catalog.staging.example.test'],
        gatewayNamespace: 'gateway-internal',
        kratosPrefix: '/__archimancy/v1/identity/kratos',
        oidcProviders: [{ id: 'google', provider: 'google', secretName: 'identity-oidc-google' }],
      },
      output: (value) => value,
      plan: { strict: true },
    });

    const route = rendered
      .map(manifestResource)
      .find((item) => item !== undefined && Reflect.get(item, 'kind') === 'HTTPRoute');
    expect(route).toMatchObject({
      kind: 'HTTPRoute',
      spec: {
        hostnames: ['catalog.staging.example.test', 's1.staging.example.test'],
        rules: expect.arrayContaining([
          expect.objectContaining({
            matches: [{ path: { type: 'PathPrefix', value: '/auth/self-service/methods/oidc/callback' } }],
            filters: [
              { type: 'URLRewrite', urlRewrite: { path: { type: 'ReplacePrefixMatch', replacePrefixMatch: '/self-service/methods/oidc/callback' } } },
              { type: 'ResponseHeaderModifier', responseHeaderModifier: { set: [{ name: 'cache-control', value: 'no-store' }] } },
            ],
            backendRefs: [{ name: 'identity-kratos-public', port: 4433 }],
          }),
        ]),
      },
    });
  });
});
