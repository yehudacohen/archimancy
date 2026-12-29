import { describe, expect, test } from 'vitest';
import {
  buildKratosOidcClaimMapperJsonnet,
  buildKratosOidcEnvVars,
  buildKratosOidcProviderEntry,
  eksProductIdentityComposition,
  eksProductIdentityRoutesComposition,
  eksProductSecretsComposition,
} from '../src/eks-product-compositions.js';

function manifestResource(entry: { readonly props?: unknown }): object | undefined {
  if (!entry.props || typeof entry.props !== 'object') return undefined;
  const resource = Reflect.get(entry.props, 'resource');
  return resource && typeof resource === 'object' ? resource : undefined;
}

function getField(value: unknown, key: string): unknown {
  return value && typeof value === 'object' ? Reflect.get(value, key) : undefined;
}

const baseIdentitySpec = {
  namespace: 'app-staging',
  issuer: 'https://app.staging.example.test',
  identitySchema: '{"type":"object"}',
  kratosPrefix: '/__archimancy/ory/kratos',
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
    tolerations: [{ key: 'archimancy.com/stable', operator: 'Equal' as const, value: 'true', effect: 'NoSchedule' as const }],
  },
};

describe('Ory Kratos federated OIDC deployment plumbing', () => {
  test('generates strict Jsonnet claim mapper gating email on email_verified for non-GitHub providers', () => {
    const googleMapper = buildKratosOidcClaimMapperJsonnet({ provider: 'google' });
    expect(googleMapper).toContain('claims.email_verified == true');
    expect(googleMapper).toContain('given_name');
    expect(googleMapper).toContain('family_name');

    const genericMapper = buildKratosOidcClaimMapperJsonnet({ provider: 'generic', mapName: false });
    expect(genericMapper).toContain('claims.email_verified == true');
    expect(genericMapper).not.toContain('fullName) > 0');

    const githubMapper = buildKratosOidcClaimMapperJsonnet({ provider: 'github' });
    expect(githubMapper).toContain('claims.email');
    expect(githubMapper).not.toContain('claims.email_verified == true');
  });

  test('requires https:// issuerUrl for generic OIDC providers and encodes mapper_url as base64://', () => {
    expect(() => buildKratosOidcProviderEntry(
      { id: 'corp', provider: 'generic' },
      { clientId: '{{ .CLIENT_ID }}', clientSecret: '{{ .CLIENT_SECRET }}' },
    )).toThrow(/https:\/\//u);

    const entry = buildKratosOidcProviderEntry(
      { id: 'google', provider: 'google' },
      { clientId: '{{ .P0_CLIENT_ID }}', clientSecret: '{{ .P0_CLIENT_SECRET }}' },
    );
    expect(entry).toMatchObject({
      id: 'google',
      provider: 'google',
      label: 'Google',
      client_id: '{{ .P0_CLIENT_ID }}',
      client_secret: '{{ .P0_CLIENT_SECRET }}',
      scope: ['openid', 'email', 'profile'],
    });
    expect(String(entry.mapper_url)).toMatch(/^base64:\/\/[A-Za-z0-9+/]+=*$/u);
  });

  test('configures Kratos HelmRelease with Secret-backed OIDC env vars and zero plaintext secrets in ConfigMap', async () => {
    const oidcProviders = [
      { id: 'google', provider: 'google' as const, label: 'Google', secretName: 'identity-oidc-google' },
      { id: 'corp-sso', provider: 'generic' as const, issuerUrl: 'https://idp.example.test', secretName: 'identity-oidc-corp-sso' },
    ];

    const envVars = buildKratosOidcEnvVars(oidcProviders);
    expect(envVars).toEqual([
      {
        name: 'SELFSERVICE_METHODS_OIDC_CONFIG_PROVIDERS',
        valueFrom: { secretKeyRef: { name: 'identity-oidc-providers', key: 'providers.json' } },
      },
    ]);

    const rendered = await eksProductIdentityComposition.render({
      resourceId: 'product.identity',
      spec: { ...baseIdentitySpec, oidcProviders },
      output: (value) => value,
      plan: { strict: true },
    });
    const renderedWithoutOidc = await eksProductIdentityComposition.render({
      resourceId: 'product.identity',
      spec: baseIdentitySpec,
      output: (value) => value,
      plan: { strict: true },
    });

    const findKratos = (items: typeof rendered) =>
      items.map(manifestResource).find((item) => {
        const metadata = item && Reflect.get(item, 'metadata');
        return item && Reflect.get(item, 'kind') === 'HelmRelease' && getField(metadata, 'name') === 'identity-kratos';
      });

    const kratosRelease = findKratos(rendered);
    const kratosNoOidc = findKratos(renderedWithoutOidc);
    const values = getField(getField(kratosRelease, 'spec'), 'values');
    const kratosConfig = getField(getField(values, 'kratos'), 'config');
    const serializedConfig = JSON.stringify(kratosConfig);

    // OIDC enabled with clean vendor-neutral callback URI, session hook on post-registration, zero plaintext credentials or auto-linking takeover.
    const oidcMethod = getField(getField(getField(kratosConfig, 'selfservice'), 'methods'), 'oidc');
    expect(oidcMethod).toEqual({
      enabled: true,
      config: { base_redirect_uri: 'https://app.staging.example.test/auth' },
    });
    const baseRedirectUri = String(getField(getField(oidcMethod, 'config'), 'base_redirect_uri'));
    expect(baseRedirectUri).not.toMatch(/__archimancy|ory|kratos/iu);
    expect(serializedConfig).not.toContain('client_id');
    expect(serializedConfig).not.toContain('client_secret');
    expect(serializedConfig).not.toContain('auto_link');
    expect(getField(getField(values, 'deployment'), 'extraEnv')).toEqual(
      expect.arrayContaining([...envVars]),
    );

    const renderedCustomCallback = await eksProductIdentityComposition.render({
      resourceId: 'product.identity',
      spec: { ...baseIdentitySpec, oidcProviders, oidcCallbackBasePath: '/oauth-cb/' },
      output: (value) => value,
      plan: { strict: true },
    });
    const customKratosValues = getField(getField(findKratos(renderedCustomCallback), 'spec'), 'values');
    const customOidcMethod = getField(getField(getField(getField(customKratosValues, 'kratos'), 'config'), 'selfservice'), 'methods');
    expect(getField(customOidcMethod, 'oidc')).toEqual({
      enabled: true,
      config: { base_redirect_uri: 'https://app.staging.example.test/oauth-cb' },
    });

    const hashWithOidc = getField(getField(getField(values, 'deployment'), 'podMetadata'), 'annotations');
    const hashWithoutOidc = getField(getField(getField(getField(kratosNoOidc, 'spec'), 'values'), 'deployment'), 'podMetadata');
    expect(getField(hashWithOidc, 'archimancy.com/config-hash'))
      .not.toBe(getField(getField(hashWithoutOidc, 'annotations'), 'archimancy.com/config-hash'));
  });

  test('renders multi-source ExternalSecret v2 template for providers.json and sets no-store on Kratos HTTPRoute', async () => {
    const renderedSecrets = await eksProductSecretsComposition.render({
      resourceId: 'product.secrets',
      spec: {
        namespace: 'app-staging',
        storeName: 'app-store',
        region: 'us-east-1',
        roleArn: 'arn:aws:iam::123456789012:role/reader',
        secrets: [
          {
            id: 'identityOidcProviders',
            name: 'identity-oidc-providers',
            dataEntries: [
              { secretKey: 'P0_CLIENT_ID', remoteKey: '/app/staging/identity/oidc/google', property: 'CLIENT_ID' },
              { secretKey: 'P0_CLIENT_SECRET', remoteKey: '/app/staging/identity/oidc/google', property: 'CLIENT_SECRET' },
            ],
            templateData: {
              'providers.json': '[{"id":"google","client_id":"{{ .P0_CLIENT_ID }}","client_secret":"{{ .P0_CLIENT_SECRET }}"}]',
            },
          },
        ],
      },
      output: (value) => value,
      plan: { strict: true },
    });

    const externalSecret = renderedSecrets
      .map(manifestResource)
      .find((item) => item && Reflect.get(item, 'kind') === 'ExternalSecret');
    expect(externalSecret).toMatchObject({
      kind: 'ExternalSecret',
      metadata: { name: 'identity-oidc-providers', namespace: 'app-staging' },
      spec: {
        target: {
          name: 'identity-oidc-providers',
          template: {
            engineVersion: 'v2',
            mergePolicy: 'Replace',
          },
        },
        data: [
          { secretKey: 'P0_CLIENT_ID', remoteRef: { key: '/app/staging/identity/oidc/google', property: 'CLIENT_ID' } },
          { secretKey: 'P0_CLIENT_SECRET', remoteRef: { key: '/app/staging/identity/oidc/google', property: 'CLIENT_SECRET' } },
        ],
      },
    });

    const renderedRoutesWithoutOidc = await eksProductIdentityRoutesComposition.render({
      resourceId: 'product.identity-routes',
      spec: {
        namespace: 'app-staging',
        hostname: 'app.staging.example.test',
        gatewayNamespace: 'gateway-internal',
        kratosPrefix: '/__archimancy/ory/kratos',
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const routeWithoutOidc = renderedRoutesWithoutOidc
      .map(manifestResource)
      .find((item) => item && Reflect.get(item, 'kind') === 'HTTPRoute');
    // typecast: test reads rendered Kubernetes HTTPRoute spec.rules list.
    const rulesWithoutOidc = getField(getField(routeWithoutOidc, 'spec'), 'rules') as readonly Record<string, unknown>[];
    expect(rulesWithoutOidc).toHaveLength(2);
    expect(JSON.stringify(rulesWithoutOidc)).not.toContain('/self-service/methods/oidc/callback');

    const renderedRoutesEmptyOidc = await eksProductIdentityRoutesComposition.render({
      resourceId: 'product.identity-routes',
      spec: {
        namespace: 'app-staging',
        hostname: 'app.staging.example.test',
        gatewayNamespace: 'gateway-internal',
        kratosPrefix: '/__archimancy/ory/kratos',
        oidcProviders: [],
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const routeEmptyOidc = renderedRoutesEmptyOidc
      .map(manifestResource)
      .find((item) => item && Reflect.get(item, 'kind') === 'HTTPRoute');
    expect(getField(getField(routeEmptyOidc, 'spec'), 'rules')).toHaveLength(2);

    const renderedRoutes = await eksProductIdentityRoutesComposition.render({
      resourceId: 'product.identity-routes',
      spec: {
        namespace: 'app-staging',
        hostname: 'app.staging.example.test',
        gatewayNamespace: 'gateway-internal',
        kratosPrefix: '/__archimancy/ory/kratos',
        oidcProviders: [{ id: 'google', provider: 'google', secretName: 'identity-oidc-google' }],
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const route = renderedRoutes
      .map(manifestResource)
      .find((item) => item && Reflect.get(item, 'kind') === 'HTTPRoute');
    // typecast: test reads rendered Kubernetes HTTPRoute spec.rules list.
    const rules = getField(getField(route, 'spec'), 'rules') as readonly Record<string, unknown>[];
    expect(rules[0]).toMatchObject({
      matches: [{ path: { type: 'PathPrefix', value: '/auth/self-service/methods/oidc/callback' } }],
      filters: [
        { type: 'URLRewrite', urlRewrite: { path: { type: 'ReplacePrefixMatch', replacePrefixMatch: '/self-service/methods/oidc/callback' } } },
        { type: 'ResponseHeaderModifier', responseHeaderModifier: { set: [{ name: 'cache-control', value: 'no-store' }] } },
      ],
      backendRefs: [{ name: 'identity-kratos-public', port: 4433 }],
    });
    expect(rules[1]).toMatchObject({
      matches: [{ path: { type: 'PathPrefix', value: '/__archimancy/ory/kratos' } }],
      filters: [
        { type: 'URLRewrite', urlRewrite: { path: { type: 'ReplacePrefixMatch', replacePrefixMatch: '/' } } },
        { type: 'ResponseHeaderModifier', responseHeaderModifier: { set: [{ name: 'cache-control', value: 'no-store' }] } },
      ],
      backendRefs: [{ name: 'identity-kratos-public', port: 4433 }],
    });

    for (const invalidPath of ['/', 'auth', '/auth?x=1', '//auth', '/auth path', '/auth/../admin', '/..', '/auth%2fcallback', '/auth%2Fcallback']) {
      await expect(eksProductIdentityRoutesComposition.render({
        resourceId: 'product.identity-routes',
        spec: {
          namespace: 'app-staging',
          hostname: 'app.staging.example.test',
          gatewayNamespace: 'gateway-internal',
          kratosPrefix: '/__archimancy/ory/kratos',
          oidcCallbackBasePath: invalidPath,
        },
        output: (value) => value,
        plan: { strict: true },
      })).rejects.toThrow(/OIDC callback base path/u);
    }

    expect(() => buildKratosOidcEnvVars([
      { id: 'providers', provider: 'google', secretName: 'identity-oidc-providers' },
    ])).toThrow(/reserved/u);
    expect(() => buildKratosOidcEnvVars([
      { id: 'my-idp', provider: 'generic', issuerUrl: 'https://a.example.test', secretName: 'identity-oidc-my-idp' },
      { id: 'my--idp', provider: 'generic', issuerUrl: 'https://b.example.test', secretName: 'identity-oidc-my--idp' },
    ])).toThrow(/collides/u);
  });

  test('renders ParameterStore SecretStore only when needed and supports mixed-store sourceRef on OIDC aggregate secrets', async () => {
    const baseSpec = {
      namespace: 'app-staging',
      storeName: 'sample-app',
      region: 'us-east-1',
      roleArn: 'arn:aws:iam::123456789012:role/sample-app-reader',
    };

    const smOnly = await eksProductSecretsComposition.render({
      resourceId: 'product.secrets',
      spec: {
        ...baseSpec,
        secrets: [{ id: 'oidcGoogle', name: 'identity-oidc-google', store: 'secrets-manager', remoteKey: '/sample-app/staging/identity/oidc/google', keys: ['CLIENT_ID', 'CLIENT_SECRET'] }],
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const smStores = smOnly.map(manifestResource).filter((item) => item && Reflect.get(item, 'kind') === 'SecretStore');
    expect(smStores).toHaveLength(1);

    const mixed = await eksProductSecretsComposition.render({
      resourceId: 'product.secrets',
      spec: {
        ...baseSpec,
        secrets: [
          { id: 'oidcGoogle', name: 'identity-oidc-google', store: 'secrets-manager', remoteKey: '/sample-app/staging/identity/oidc/google', keys: ['CLIENT_ID', 'CLIENT_SECRET'] },
          { id: 'oidcCorp', name: 'identity-oidc-corp', store: 'ssm-parameter-store', remoteKey: '/sample-app/staging/identity/oidc/corp', keys: ['CLIENT_ID', 'CLIENT_SECRET'] },
          {
            id: 'oidcProviders',
            name: 'identity-oidc-providers',
            dataEntries: [
              { secretKey: 'P0_CLIENT_ID', remoteKey: '/sample-app/staging/identity/oidc/google', property: 'CLIENT_ID', store: 'secrets-manager' },
              { secretKey: 'P1_CLIENT_ID', remoteKey: '/sample-app/staging/identity/oidc/corp', property: 'CLIENT_ID', store: 'ssm-parameter-store' },
            ],
            templateData: { 'providers.json': '[]' },
          },
        ],
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const resources = mixed.map(manifestResource).filter((item): item is object => Boolean(item));
    const stores = resources.filter((item) => Reflect.get(item, 'kind') === 'SecretStore');
    expect(stores).toHaveLength(2);
    expect(stores.map((s) => getField(getField(s, 'metadata'), 'name'))).toEqual(['sample-app', 'sample-app-ssm']);
    expect(getField(getField(getField(getField(stores[1], 'spec'), 'provider'), 'aws'), 'service')).toBe('ParameterStore');

    const externalSecrets = resources.filter((item) => Reflect.get(item, 'kind') === 'ExternalSecret');
    const corpSecret = externalSecrets.find((s) => getField(getField(s, 'metadata'), 'name') === 'identity-oidc-corp');
    expect(getField(getField(corpSecret, 'spec'), 'secretStoreRef')).toEqual({ kind: 'SecretStore', name: 'sample-app-ssm' });

    const providersSecret = externalSecrets.find((s) => getField(getField(s, 'metadata'), 'name') === 'identity-oidc-providers');
    // typecast: test reads rendered Kubernetes ExternalSecret spec.data list.
    const data = getField(getField(providersSecret, 'spec'), 'data') as Record<string, unknown>[];
    expect(data[0]).toMatchObject({ sourceRef: { storeRef: { kind: 'SecretStore', name: 'sample-app' } } });
    expect(data[1]).toMatchObject({ sourceRef: { storeRef: { kind: 'SecretStore', name: 'sample-app-ssm' } } });
  });

  test('emits all 6 Kratos self-service flow ui_urls against browserOrigin, preserves hooks, and rolls config hash on override', async () => {
    const renderKratos = async (overrides: Record<string, unknown> = {}) => {
      const rendered = await eksProductIdentityComposition.render({
        resourceId: 'product.identity',
        spec: { ...baseIdentitySpec, ...overrides },
        output: (value) => value,
        plan: { strict: true },
      });
      const kratos = rendered.map(manifestResource).find((item) => {
        const metadata = item && Reflect.get(item, 'metadata');
        return item && Reflect.get(item, 'kind') === 'HelmRelease' && getField(metadata, 'name') === 'identity-kratos';
      });
      const values = getField(getField(kratos, 'spec'), 'values');
      const config = getField(getField(values, 'kratos'), 'config');
      const flows = getField(getField(config, 'selfservice'), 'flows');
      const hash = getField(getField(getField(getField(values, 'deployment'), 'podMetadata'), 'annotations'), 'archimancy.com/config-hash');
      return { flows, hash };
    };

    const oidcProviders = [{ id: 'google', provider: 'google', secretName: 'identity-oidc-google' }];

    // Default internal hostname (no browserOrigin) resolves all 6 flows against issuer and preserves password+oidc hooks.
    const internal = await renderKratos({ oidcProviders });
    expect(internal.flows).toEqual({
      login: { ui_url: 'https://app.staging.example.test/sign-in' },
      registration: {
        ui_url: 'https://app.staging.example.test/sign-up',
        after: {
          password: { hooks: [{ hook: 'session' }] },
          oidc: { hooks: [{ hook: 'session' }] },
        },
      },
      recovery: { ui_url: 'https://app.staging.example.test/recover', enabled: false },
      verification: { ui_url: 'https://app.staging.example.test/verify', enabled: false },
      settings: { ui_url: 'https://app.staging.example.test/account' },
      error: { ui_url: 'https://app.staging.example.test/sign-in' },
    });

    // Public browser origin (publicIngress / CDN) resolves all 6 flows against browserOrigin (stripping trailing slash).
    const publicOrigin = await renderKratos({
      browserOrigin: 'https://portal.example.com/',
      oidcProviders,
    });
    expect(publicOrigin.flows).toEqual({
      login: { ui_url: 'https://portal.example.com/sign-in' },
      registration: {
        ui_url: 'https://portal.example.com/sign-up',
        after: {
          password: { hooks: [{ hook: 'session' }] },
          oidc: { hooks: [{ hook: 'session' }] },
        },
      },
      recovery: { ui_url: 'https://portal.example.com/recover', enabled: false },
      verification: { ui_url: 'https://portal.example.com/verify', enabled: false },
      settings: { ui_url: 'https://portal.example.com/account' },
      error: { ui_url: 'https://portal.example.com/sign-in' },
    });
    expect(publicOrigin.hash).not.toBe(internal.hash);

    // Password-only installation preserves password hook without emitting oidc hook, still sets all 6 ui_urls.
    const passwordOnly = await renderKratos({ browserOrigin: 'https://cdn.example.com' });
    expect(passwordOnly.flows).toMatchObject({
      login: { ui_url: 'https://cdn.example.com/sign-in' },
      registration: {
        ui_url: 'https://cdn.example.com/sign-up',
        after: { password: { hooks: [{ hook: 'session' }] } },
      },
      recovery: { ui_url: 'https://cdn.example.com/recover' },
      verification: { ui_url: 'https://cdn.example.com/verify' },
      settings: { ui_url: 'https://cdn.example.com/account' },
      error: { ui_url: 'https://cdn.example.com/sign-in' },
    });
    expect(getField(getField(getField(passwordOnly.flows, 'registration'), 'after'), 'oidc')).toBeUndefined();

    // Custom selfServiceUiPaths override defaults cleanly and change kratosConfigHash.
    const custom = await renderKratos({
      browserOrigin: 'https://portal.example.com',
      oidcProviders,
      selfServiceUiPaths: {
        login: '/auth/login/',
        registration: '/auth/register',
        error: '/auth/error',
      },
    });
    expect(custom.flows).toMatchObject({
      login: { ui_url: 'https://portal.example.com/auth/login' },
      registration: { ui_url: 'https://portal.example.com/auth/register' },
      recovery: { ui_url: 'https://portal.example.com/recover', enabled: false },
      verification: { ui_url: 'https://portal.example.com/verify', enabled: false },
      settings: { ui_url: 'https://portal.example.com/account' },
      error: { ui_url: 'https://portal.example.com/auth/error' },
    });
    expect(custom.hash).not.toBe(publicOrigin.hash);

    // Invalid paths fail closed in composition rendering as well.
    await expect(renderKratos({ selfServiceUiPaths: { registration: 'https://evil.example/register' } }))
      .rejects.toThrow('PRODUCT_IDENTITY_UI_PATH_INVALID');
    await expect(renderKratos({ selfServiceUiPaths: { login: '//evil.example/login' } }))
      .rejects.toThrow('PRODUCT_IDENTITY_UI_PATH_INVALID');
    await expect(renderKratos({ selfServiceUiPaths: { error: '/bad?x=1' } }))
      .rejects.toThrow('PRODUCT_IDENTITY_UI_PATH_INVALID');
  });

  test('maps OIDC full name to custom nameTraitKey and rejects invalid identifiers', async () => {
    const provider = buildKratosOidcProviderEntry(
      { id: 'google', provider: 'google', nameTraitKey: 'displayName' },
      { clientId: 'cid', clientSecret: 'csec' },
    );
    const mapperUrl = String(provider.mapper_url);
    const decoded = Buffer.from(mapperUrl.slice('base64://'.length), 'base64').toString('utf8');
    expect(decoded).toContain("then 'displayName' else null]: fullName");
    expect(decoded).not.toContain("then 'name' else null]: fullName");

    expect(() => buildKratosOidcProviderEntry(
      { id: 'google', provider: 'google', nameTraitKey: 'bad-key' },
      { clientId: 'cid', clientSecret: 'csec' },
    )).toThrow('nameTraitKey');
    expect(() => buildKratosOidcProviderEntry(
      { id: 'google', provider: 'google', nameTraitKey: 'name; evil' },
      { clientId: 'cid', clientSecret: 'csec' },
    )).toThrow('nameTraitKey');
    expect(() => buildKratosOidcProviderEntry(
      { id: 'google', provider: 'google', nameTraitKey: 'email' },
      { clientId: 'cid', clientSecret: 'csec' },
    )).toThrow(/nameTraitKey.*email/u);

    const rendered = await eksProductIdentityComposition.render({
      resourceId: 'product.identity',
      spec: {
        ...baseIdentitySpec,
        oidcProviders: [{ id: 'google', provider: 'google', secretName: 'identity-oidc-google', nameTraitKey: 'displayName' }],
      },
      output: (value) => value,
      plan: { strict: true },
    });
    expect(rendered.length).toBeGreaterThan(0);
    await expect(eksProductIdentityComposition.render({
      resourceId: 'product.identity',
      spec: {
        ...baseIdentitySpec,
        oidcProviders: [{ id: 'google', provider: 'google', secretName: 'identity-oidc-google', nameTraitKey: 'bad-key' }],
      },
      output: (value) => value,
      plan: { strict: true },
    })).rejects.toThrow();
    await expect(eksProductIdentityComposition.render({
      resourceId: 'product.identity',
      spec: {
        ...baseIdentitySpec,
        oidcProviders: [{ id: 'google', provider: 'google', secretName: 'identity-oidc-google', nameTraitKey: 'email' }],
      },
      output: (value) => value,
      plan: { strict: true },
    })).rejects.toThrow();
  });

  test('wires Kratos courier SMTP via secretKeyRef, enables --watch-courier, toggles flows, and rotates config hash', async () => {
    const renderKratos = async (extra: Record<string, unknown> = {}) => {
      const resources = await eksProductIdentityComposition.render({
        resourceId: 'product.identity',
        spec: { ...baseIdentitySpec, ...extra },
        output: (value) => value,
        plan: { strict: true },
      });
      const kratos = resources.map(manifestResource).find((item) => {
        const metadata = item && Reflect.get(item, 'metadata');
        return item && Reflect.get(item, 'kind') === 'HelmRelease' && getField(metadata, 'name') === 'identity-kratos';
      });
      expect(kratos).toBeDefined();
      const values = getField(getField(kratos, 'spec'), 'values');
      const config = getField(getField(values, 'kratos'), 'config');
      const deployment = getField(values, 'deployment');
      const hash = getField(getField(getField(deployment, 'podMetadata'), 'annotations'), 'archimancy.com/config-hash');
      return { values, config, deployment, hash };
    };

    const disabled = await renderKratos();
    expect(getField(disabled.config, 'courier')).toBeUndefined();
    expect(getField(getField(getField(disabled.config, 'selfservice'), 'flows'), 'recovery')).toMatchObject({ enabled: false });
    expect(getField(getField(getField(disabled.config, 'selfservice'), 'flows'), 'verification')).toMatchObject({ enabled: false });
    expect(getField(disabled.deployment, 'extraArgs')).toBeUndefined();
    expect(getField(disabled.deployment, 'annotations')).toBeUndefined();
    expect(JSON.stringify(getField(disabled.deployment, 'extraEnv'))).not.toContain('COURIER_SMTP_CONNECTION_URI');
    expect(getField(disabled.values, 'courier')).toEqual({ enabled: false });
    expect(getField(getField(disabled.values, 'service'), 'courier')).toEqual({ enabled: false });

    const enabled = await renderKratos({
      courier: {
        smtp: {
          secretName: 'identity-courier-smtp',
          connectionUriKey: 'CONNECTION_URI',
          fromAddress: 'no-reply@example.test',
          fromName: 'Example Auth',
        },
        recoveryEnabled: true,
        verificationEnabled: true,
      },
    });
    expect(getField(enabled.config, 'courier')).toEqual({
      smtp: {
        from_address: 'no-reply@example.test',
        from_name: 'Example Auth',
      },
    });
    expect(JSON.stringify(enabled.config)).not.toContain('connection_uri');
    expect(getField(getField(getField(enabled.config, 'selfservice'), 'flows'), 'recovery')).toMatchObject({ enabled: true });
    expect(getField(getField(getField(enabled.config, 'selfservice'), 'flows'), 'verification')).toMatchObject({ enabled: true });
    expect(getField(enabled.deployment, 'extraArgs')).toEqual(['--watch-courier']);
    expect(getField(enabled.deployment, 'annotations')).toEqual({
      'reloader.stakater.com/auto': 'true',
    });
    expect(getField(enabled.deployment, 'extraEnv')).toContainEqual({
      name: 'COURIER_SMTP_CONNECTION_URI',
      valueFrom: {
        secretKeyRef: { name: 'identity-courier-smtp', key: 'CONNECTION_URI' },
      },
    });
    expect(getField(enabled.values, 'courier')).toEqual({ enabled: false });
    expect(enabled.hash).not.toBe(disabled.hash);

    // Default courier config enables verification while keeping recovery disabled unless explicitly opted in.
    const verificationDefault = await renderKratos({
      courier: {
        smtp: {
          secretName: 'identity-courier-smtp',
          connectionUriKey: 'CONNECTION_URI',
          fromAddress: 'no-reply@example.test',
        },
        recoveryEnabled: false,
        verificationEnabled: true,
      },
    });
    expect(getField(getField(getField(verificationDefault.config, 'selfservice'), 'flows'), 'recovery')).toMatchObject({ enabled: false });
    expect(getField(getField(getField(verificationDefault.config, 'selfservice'), 'flows'), 'verification')).toMatchObject({ enabled: true });

    await expect(renderKratos({
      courier: {
        recoveryEnabled: true,
        verificationEnabled: false,
      },
    })).rejects.toThrow('PRODUCT_IDENTITY_COURIER_INVALID');
  });

  test('renders multi-host PostgreSQL connection URIs when fallbackHost is set and stays byte-identical when omitted', async () => {
    const baseSpec = {
      namespace: 'app-staging',
      storeName: 'sample-app',
      region: 'us-east-1',
      roleArn: 'arn:aws:iam::123456789012:role/sample-app-reader',
    };
    const renderUri = async (connection: { host: string; fallbackHost?: string; port: number; database: string }) => {
      const resources = await eksProductSecretsComposition.render({
        resourceId: 'product.secrets',
        spec: {
          ...baseSpec,
          secrets: [{
            id: 'dbReader',
            name: 'db-reader',
            remoteKey: '/sample-app/staging/postgres/reader',
            keys: ['username', 'password'],
            connection,
          }],
        },
        output: (value) => value,
        plan: { strict: true },
      });
      const externalSecret = resources.map(manifestResource).find((item) => item && Reflect.get(item, 'kind') === 'ExternalSecret');
      const spec = getField(externalSecret, 'spec');
      const target = getField(spec, 'target');
      const template = getField(target, 'template');
      return getField(getField(template, 'data'), 'uri');
    };

    expect(await renderUri({
      host: 'platform-r.platform-postgres.svc.cluster.local',
      port: 5432,
      database: 'sample_app',
    })).toBe('postgresql://{{ .username }}:{{ .password }}@platform-r.platform-postgres.svc.cluster.local:5432/sample_app?sslmode=require');

    expect(await renderUri({
      host: 'platform-ro.platform-postgres.svc.cluster.local',
      fallbackHost: 'platform-r.platform-postgres.svc.cluster.local',
      port: 5432,
      database: 'sample_app',
    })).toBe('postgresql://{{ .username }}:{{ .password }}@platform-ro.platform-postgres.svc.cluster.local:5432,platform-r.platform-postgres.svc.cluster.local:5432/sample_app?sslmode=require');
  });
});
