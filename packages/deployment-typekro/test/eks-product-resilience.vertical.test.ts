// typecast-file-boundary: TypeKro rendered Kubernetes manifests expose untyped record payloads inspected by unit assertions.
import { describe, expect, test } from 'vitest';
import {
  eksProductIdentityComposition,
  eksProductResilienceComposition,
} from '../src/eks-product-compositions.js';

function manifestResource(entry: { readonly props?: unknown }): Record<string, unknown> | undefined {
  if (!entry.props || typeof entry.props !== 'object') return undefined;
  const resource = Reflect.get(entry.props, 'resource');
  return resource && typeof resource === 'object' ? (resource as Record<string, unknown>) : undefined;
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
    nodeSelector: { 'kubernetes.io/os': 'linux', 'archimancy.com/capacity-class': 'stable' },
    tolerations: [{ key: 'archimancy.com/capacity-class', operator: 'Equal' as const, value: 'stable', effect: 'NoSchedule' as const }],
  },
};

describe('EKS product resilience compositions', () => {
  test('renders policy/v1 PodDisruptionBudgets matching each workload selector', async () => {
    const rendered = await eksProductResilienceComposition.render({
      resourceId: 'product.resilience',
      spec: {
        namespace: 'app-staging',
        podDisruptionBudgets: [
          { workload: 'web', minAvailable: 1, selectorLabels: { 'app.kubernetes.io/name': 'web' } },
          { workload: 'api', maxUnavailable: '25%', selectorLabels: { app: 'sample-api' } },
        ],
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const pdbs = rendered
      .map(manifestResource)
      .filter((item): item is Record<string, unknown> => item?.kind === 'PodDisruptionBudget');
    const pdbByName = (name: string) =>
      pdbs.find((item) => (item.metadata as { name?: string })?.name === name);
    expect(pdbs).toHaveLength(2);
    expect(pdbByName('web-pdb')).toMatchObject({
      apiVersion: 'policy/v1',
      kind: 'PodDisruptionBudget',
      metadata: { name: 'web-pdb', namespace: 'app-staging' },
      spec: { minAvailable: 1, selector: { matchLabels: { 'app.kubernetes.io/name': 'web' } } },
    });
    expect(pdbByName('api-pdb')).toMatchObject({
      apiVersion: 'policy/v1',
      kind: 'PodDisruptionBudget',
      metadata: { name: 'api-pdb', namespace: 'app-staging' },
      spec: { maxUnavailable: '25%', selector: { matchLabels: { app: 'sample-api' } } },
    });
  });

  test('switches identity Deployments to preferred nodeAffinity + hostname spread when preferStable is true', async () => {
    const deploymentOf = (
      rendered: readonly { readonly props?: unknown }[],
      nameFragment: string,
    ): Record<string, unknown> | undefined => {
      const release = rendered
        .map(manifestResource)
        .find((item) => item?.kind === 'HelmRelease' && String((item.metadata as { name?: string })?.name).includes(nameFragment));
      return (release?.spec as { values?: { deployment?: Record<string, unknown> } })?.values?.deployment;
    };

    const hardRendered = await eksProductIdentityComposition.render({
      resourceId: 'product.identity',
      spec: baseIdentitySpec,
      output: (value) => value,
      plan: { strict: true },
    });
    expect(deploymentOf(hardRendered, 'kratos')).toMatchObject({
      nodeSelector: { 'kubernetes.io/os': 'linux', 'archimancy.com/capacity-class': 'stable' },
    });
    expect(deploymentOf(hardRendered, 'kratos')).not.toHaveProperty('affinity');

    const softRendered = await eksProductIdentityComposition.render({
      resourceId: 'product.identity',
      spec: { ...baseIdentitySpec, preferStable: true },
      output: (value) => value,
      plan: { strict: true },
    });
    for (const component of ['kratos', 'hydra'] as const) {
      expect(deploymentOf(softRendered, component)).toMatchObject({
        nodeSelector: { 'kubernetes.io/os': 'linux' },
        tolerations: [{ key: 'archimancy.com/capacity-class', operator: 'Equal', value: 'stable', effect: 'NoSchedule' }],
        affinity: {
          nodeAffinity: {
            preferredDuringSchedulingIgnoredDuringExecution: [
              {
                weight: 100,
                preference: {
                  matchExpressions: [{ key: 'archimancy.com/capacity-class', operator: 'In', values: ['stable'] }],
                },
              },
            ],
          },
        },
        topologySpreadConstraints: [
          {
            maxSkew: 1,
            topologyKey: 'kubernetes.io/hostname',
            whenUnsatisfiable: 'ScheduleAnyway',
            labelSelector: {
              matchLabels: {
                'app.kubernetes.io/name': component,
                'app.kubernetes.io/instance': `identity-${component}`,
              },
            },
          },
        ],
      });
    }
  });

  test('propagates multi-host public ALB origin into Kratos cookies, allowed_return_urls, OIDC callback, and Hydra URLs', async () => {
    const rendered = await eksProductIdentityComposition.render({
      resourceId: 'product.identity',
      spec: {
        ...baseIdentitySpec,
        browserOrigin: 'https://sample.example.com',
        additionalBrowserOrigins: ['https://www.sample.example.com'],
        oidcCallbackBasePath: '/auth',
        oidcProviders: [{ id: 'google', provider: 'google', secretName: 'identity-oidc-google' }],
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const releaseOf = (fragment: string) => rendered
      .map(manifestResource)
      .find((item) => item?.kind === 'HelmRelease' && String((item.metadata as { name?: string })?.name).includes(fragment));

    const kratosValues = (releaseOf('kratos')?.spec as { values?: { kratos?: { config?: Record<string, unknown> } } })?.values?.kratos?.config;
    expect(kratosValues?.cookies).toMatchObject({ domain: 'sample.example.com' });
    expect(kratosValues?.session).toMatchObject({ cookie: { domain: 'sample.example.com' } });
    expect(kratosValues?.selfservice).toMatchObject({
      allowed_return_urls: [
        'https://app.staging.example.test/',
        'https://sample.example.com/',
        'https://www.sample.example.com/',
      ],
      methods: {
        oidc: {
          enabled: true,
          config: { base_redirect_uri: 'https://sample.example.com/auth' },
        },
      },
    });

    const hydraValues = (releaseOf('hydra')?.spec as { values?: { hydra?: { config?: Record<string, unknown> } } })?.values?.hydra?.config;
    expect(hydraValues).toBeDefined();
    expect(JSON.stringify(releaseOf('hydra'))).toContain('https://sample.example.com/__archimancy/v1/identity/oauth/login');
    expect(JSON.stringify(releaseOf('hydra'))).toContain('https://sample.example.com/__archimancy/v1/identity/oauth/consent');
  });
});
