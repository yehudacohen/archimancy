// typecast-file-boundary: TypeKro rendered Kubernetes manifests expose untyped record payloads inspected by unit assertions.
import { evaluate } from 'cel-js';
import { describe, expect, test } from 'vitest';
import { gatewayRouteHostnamePolicy } from '../src/aws-platform-compositions.js';
import {
  eksProductIdentityComposition,
  eksProductPublicIngressComposition,
  eksProductTenantComposition,
} from '../src/eks-product-compositions.js';
import { ingressLoadBalancerHostnameReadinessEvaluator } from '../src/readiness.js';

function manifestResource(entry: { readonly props?: unknown }): Record<string, unknown> | undefined {
  if (!entry.props || typeof entry.props !== 'object') return undefined;
  const resource = Reflect.get(entry.props, 'resource');
  return resource && typeof resource === 'object' ? (resource as Record<string, unknown>) : undefined;
}

describe('EKS product AWS ALB public Ingress composition', () => {
  test('renders networking.k8s.io/v1 Ingress with ALB annotations, SSL redirect, optional subnets and name', async () => {
    const certArn = 'arn:aws:acm:us-east-1:123456789012:certificate/01234567-89ab-cdef-0123-456789abcdef';
    const rendered = await eksProductPublicIngressComposition.render({
      resourceId: 'product.public-ingress',
      spec: {
        namespace: 'app-prod',
        name: 'sample-public',
        hosts: ['app.example.com', 'www.example.com'],
        certificateArn: certArn,
        scheme: 'internet-facing',
        ingressClassName: 'alb',
        serviceName: 'sample-web',
        servicePort: 80,
        targetPort: 3000,
        healthCheckPath: '/healthz',
        sslRedirect: true,
        subnets: ['subnet-0123456789abcdef0', 'subnet-fedcba98765432100'],
        loadBalancerName: 'sample-prod-alb',
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const ingress = rendered
      .map(manifestResource)
      .find((item) => item?.kind === 'Ingress');
    expect(ingress).toMatchObject({
      apiVersion: 'networking.k8s.io/v1',
      kind: 'Ingress',
      metadata: {
        name: 'sample-public',
        namespace: 'app-prod',
        annotations: {
          'alb.ingress.kubernetes.io/scheme': 'internet-facing',
          'alb.ingress.kubernetes.io/target-type': 'ip',
          'alb.ingress.kubernetes.io/certificate-arn': certArn,
          'alb.ingress.kubernetes.io/listen-ports': '[{"HTTP":80},{"HTTPS":443}]',
          'alb.ingress.kubernetes.io/ssl-redirect': '443',
          'alb.ingress.kubernetes.io/healthcheck-path': '/healthz',
          'alb.ingress.kubernetes.io/subnets': 'subnet-0123456789abcdef0,subnet-fedcba98765432100',
          'alb.ingress.kubernetes.io/load-balancer-name': 'sample-prod-alb',
        },
      },
      spec: {
        ingressClassName: 'alb',
        rules: [
          { host: 'app.example.com', http: { paths: [{ path: '/', pathType: 'Prefix', backend: { service: { name: 'sample-web', port: { number: 80 } } } }] } },
          { host: 'www.example.com', http: { paths: [{ path: '/', pathType: 'Prefix', backend: { service: { name: 'sample-web', port: { number: 80 } } } }] } },
        ],
      },
    });

    const httpsOnly = await eksProductPublicIngressComposition.render({
      resourceId: 'product.public-ingress',
      spec: {
        namespace: 'app-prod',
        name: 'sample-internal',
        hosts: ['api.example.com'],
        certificateArn: certArn,
        scheme: 'internal',
        ingressClassName: 'alb',
        serviceName: 'sample-api',
        targetPort: 8080,
        healthCheckPath: '/',
        sslRedirect: false,
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const internalIngress = httpsOnly
      .map(manifestResource)
      .find((item) => item?.kind === 'Ingress');
    const annotations = (internalIngress?.metadata as { annotations?: Record<string, string> })?.annotations;
    expect(annotations?.['alb.ingress.kubernetes.io/listen-ports']).toBe('[{"HTTPS":443}]');
    expect(annotations?.['alb.ingress.kubernetes.io/ssl-redirect']).toBeUndefined();
    expect(annotations?.['alb.ingress.kubernetes.io/subnets']).toBeUndefined();
    expect(annotations?.['alb.ingress.kubernetes.io/load-balancer-name']).toBeUndefined();
  });

  test('emits allow-public-ingress-alb NetworkPolicy in tenant composition only when publicIngress is set', async () => {
    const baseTenant = {
      namespace: 'app-prod',
      labels: { 'archimancy.com/product': 'sample', 'archimancy.com/environment': 'prod', 'archimancy.com/gateway': 'internal' },
      quota: { cpu: '4', memory: '8Gi', pods: 40 },
      gatewayNamespace: 'platform-gateway',
      allowPlatform: [],
      internetEgress: false,
    };

    const withoutIngress = await eksProductTenantComposition.render({
      resourceId: 'product.tenant',
      spec: baseTenant,
      output: (value) => value,
      plan: { strict: true },
    });
    expect(withoutIngress.map(manifestResource).some(
      (item) => item?.kind === 'NetworkPolicy' && (item.metadata as { name?: string })?.name === 'allow-public-ingress-alb',
    )).toBe(false);

    const withIngress = await eksProductTenantComposition.render({
      resourceId: 'product.tenant',
      spec: {
        ...baseTenant,
        publicIngress: {
          cidrs: ['10.32.128.0/20', '10.32.144.0/20'],
          port: 3000,
          podSelectorLabels: { 'app.kubernetes.io/name': 'sample-web' },
        },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const policy = withIngress
      .map(manifestResource)
      .find((item) => item?.kind === 'NetworkPolicy' && (item.metadata as { name?: string })?.name === 'allow-public-ingress-alb');
    expect(policy).toMatchObject({
      spec: {
        podSelector: { matchLabels: { 'app.kubernetes.io/name': 'sample-web' } },
        policyTypes: ['Ingress'],
        ingress: [{
          from: [{ ipBlock: { cidr: '10.32.128.0/20' } }, { ipBlock: { cidr: '10.32.144.0/20' } }],
          ports: [{ protocol: 'TCP', port: 3000 }],
        }],
      },
    });
    expect(withIngress.map(manifestResource).some(
      (item) => item?.kind === 'NetworkPolicy' && (item.metadata as { name?: string })?.name === 'allow-public-ingress-alb-kratos',
    )).toBe(false);
    expect(withIngress.map(manifestResource).some(
      (item) => item?.kind === 'NetworkPolicy' && (item.metadata as { name?: string })?.name === 'allow-public-ingress-alb-hydra',
    )).toBe(false);

    const withIdentityIngress = await eksProductTenantComposition.render({
      resourceId: 'product.tenant',
      spec: {
        ...baseTenant,
        publicIngress: {
          cidrs: ['10.32.128.0/20', '10.32.144.0/20'],
          port: 3000,
          podSelectorLabels: { 'app.kubernetes.io/name': 'sample-web' },
          identity: true,
        },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const kratosPolicy = withIdentityIngress
      .map(manifestResource)
      .find((item) => item?.kind === 'NetworkPolicy' && (item.metadata as { name?: string })?.name === 'allow-public-ingress-alb-kratos');
    const hydraPolicy = withIdentityIngress
      .map(manifestResource)
      .find((item) => item?.kind === 'NetworkPolicy' && (item.metadata as { name?: string })?.name === 'allow-public-ingress-alb-hydra');
    expect(kratosPolicy).toMatchObject({
      spec: {
        podSelector: { matchLabels: { 'app.kubernetes.io/name': 'kratos', 'app.kubernetes.io/instance': 'identity-kratos' } },
        policyTypes: ['Ingress'],
        ingress: [{
          from: [{ ipBlock: { cidr: '10.32.128.0/20' } }, { ipBlock: { cidr: '10.32.144.0/20' } }],
          ports: [{ protocol: 'TCP', port: 4433 }],
        }],
      },
    });
    expect(hydraPolicy).toMatchObject({
      spec: {
        podSelector: { matchLabels: { 'app.kubernetes.io/name': 'hydra', 'app.kubernetes.io/instance': 'identity-hydra' } },
        policyTypes: ['Ingress'],
        ingress: [{
          from: [{ ipBlock: { cidr: '10.32.128.0/20' } }, { ipBlock: { cidr: '10.32.144.0/20' } }],
          ports: [{ protocol: 'TCP', port: 4444 }],
        }],
      },
    });
  });

  test('routes Kratos, OIDC callback, and Hydra paths through an ALB IngressGroup with URL rewrite transforms when identity is enabled', async () => {
    const certArn = 'arn:aws:acm:us-east-1:123456789012:certificate/01234567-89ab-cdef-0123-456789abcdef';
    const rendered = await eksProductPublicIngressComposition.render({
      resourceId: 'product.public-ingress',
      spec: {
        namespace: 'app-prod',
        name: 'sample-public',
        hosts: ['app.example.com', 'www.example.com'],
        certificateArn: certArn,
        scheme: 'internet-facing',
        ingressClassName: 'alb',
        serviceName: 'sample-web',
        servicePort: 80,
        targetPort: 3000,
        healthCheckPath: '/healthz',
        sslRedirect: true,
        identity: {
          kratosPrefix: '/__archimancy/ory/kratos',
          oidcCallbackBasePath: '/auth',
          hasOidcProviders: true,
        },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const ingresses = rendered.map(manifestResource).filter((item): item is Record<string, unknown> => item?.kind === 'Ingress');
    expect(ingresses).toHaveLength(3);
    const byName = (name: string) => ingresses.find((item) => (item.metadata as { name?: string })?.name === name);

    const kratosIngress = byName('sample-public-identity-kratos');
    const hydraIngress = byName('sample-public-identity-hydra');
    const appIngress = byName('sample-public');

    const kratosAnnotations = (kratosIngress?.metadata as { annotations?: Record<string, string> })?.annotations ?? {};
    expect(kratosAnnotations['alb.ingress.kubernetes.io/group.name']).toBe('sample-public');
    expect(kratosAnnotations['alb.ingress.kubernetes.io/group.order']).toBe('10');
    expect(kratosAnnotations['alb.ingress.kubernetes.io/healthcheck-path']).toBe('/health/ready');
    expect(JSON.parse(kratosAnnotations['alb.ingress.kubernetes.io/actions.kratos-public'] ?? '{}')).toEqual({
      type: 'forward',
      forwardConfig: { targetGroups: [{ serviceName: 'identity-kratos-public', servicePort: 4433 }] },
    });
    expect(JSON.parse(kratosAnnotations['alb.ingress.kubernetes.io/actions.kratos-oidc-callback'] ?? '{}')).toEqual({
      type: 'forward',
      forwardConfig: { targetGroups: [{ serviceName: 'identity-kratos-public', servicePort: 4433 }] },
    });

    const applyRewrites = (rawTransform: string | undefined, path: string) => {
      const transforms = JSON.parse(rawTransform ?? '[]') as {
        type: string;
        urlRewriteConfig?: { rewrites?: { regex: string; replace: string }[] };
      }[];
      let current = path;
      for (const transform of transforms) {
        for (const rewrite of transform.urlRewriteConfig?.rewrites ?? []) {
          current = current.replace(new RegExp(rewrite.regex), rewrite.replace);
        }
      }
      return current;
    };
    const kratosTransform = kratosAnnotations['alb.ingress.kubernetes.io/transforms.kratos-public'];
    const oidcTransform = kratosAnnotations['alb.ingress.kubernetes.io/transforms.kratos-oidc-callback'];
    // AWS ELBv2 Listener Rule Transform url-rewrite supports at most 1 RewriteConfig entry per transform.
    expect((JSON.parse(kratosTransform ?? '[]') as { urlRewriteConfig?: { rewrites?: unknown[] } }[])[0]?.urlRewriteConfig?.rewrites).toHaveLength(1);
    expect((JSON.parse(oidcTransform ?? '[]') as { urlRewriteConfig?: { rewrites?: unknown[] } }[])[0]?.urlRewriteConfig?.rewrites).toHaveLength(1);
    expect(applyRewrites(kratosTransform, '/__archimancy/ory/kratos/self-service/login/browser')).toBe('/self-service/login/browser');
    expect(applyRewrites(kratosTransform, '/__archimancy/ory/kratos/')).toBe('/');
    expect(applyRewrites(kratosTransform, '/__archimancy/ory/kratos')).toBe('/');
    expect(applyRewrites(kratosTransform, '/__archimancy/ory/kratos-other')).toBe('/__archimancy/ory/kratos-other');
    expect(applyRewrites(oidcTransform, '/auth/self-service/methods/oidc/callback/google')).toBe('/self-service/methods/oidc/callback/google');
    expect(applyRewrites(oidcTransform, '/auth/self-service/methods/oidc/callback')).toBe('/self-service/methods/oidc/callback/');
    expect(applyRewrites(oidcTransform, '/auth/self-service/methods/oidc/callback-other')).toBe('/auth/self-service/methods/oidc/callback-other');

    expect(kratosIngress?.spec).toMatchObject({
      ingressClassName: 'alb',
      rules: [
        {
          host: 'app.example.com',
          http: {
            paths: [
              { path: '/auth/self-service/methods/oidc/callback', pathType: 'Prefix', backend: { service: { name: 'kratos-oidc-callback', port: { name: 'use-annotation' } } } },
              { path: '/__archimancy/ory/kratos', pathType: 'Prefix', backend: { service: { name: 'kratos-public', port: { name: 'use-annotation' } } } },
            ],
          },
        },
        {
          host: 'www.example.com',
          http: {
            paths: [
              { path: '/auth/self-service/methods/oidc/callback', pathType: 'Prefix', backend: { service: { name: 'kratos-oidc-callback', port: { name: 'use-annotation' } } } },
              { path: '/__archimancy/ory/kratos', pathType: 'Prefix', backend: { service: { name: 'kratos-public', port: { name: 'use-annotation' } } } },
            ],
          },
        },
      ],
    });

    const hydraAnnotations = (hydraIngress?.metadata as { annotations?: Record<string, string> })?.annotations ?? {};
    expect(hydraAnnotations['alb.ingress.kubernetes.io/group.name']).toBe('sample-public');
    expect(hydraAnnotations['alb.ingress.kubernetes.io/group.order']).toBe('20');
    expect(hydraAnnotations['alb.ingress.kubernetes.io/healthcheck-path']).toBe('/health/ready');
    expect(hydraIngress?.spec).toMatchObject({
      rules: [
        {
          host: 'app.example.com',
          http: {
            paths: [
              { path: '/oauth2', pathType: 'Prefix', backend: { service: { name: 'identity-hydra-public', port: { number: 4444 } } } },
              { path: '/.well-known/openid-configuration', pathType: 'Exact', backend: { service: { name: 'identity-hydra-public', port: { number: 4444 } } } },
              { path: '/.well-known/oauth-authorization-server', pathType: 'Exact', backend: { service: { name: 'identity-hydra-public', port: { number: 4444 } } } },
              { path: '/.well-known/jwks.json', pathType: 'Exact', backend: { service: { name: 'identity-hydra-public', port: { number: 4444 } } } },
              { path: '/userinfo', pathType: 'Exact', backend: { service: { name: 'identity-hydra-public', port: { number: 4444 } } } },
            ],
          },
        },
        expect.objectContaining({ host: 'www.example.com' }),
      ],
    });

    const appAnnotations = (appIngress?.metadata as { annotations?: Record<string, string> })?.annotations ?? {};
    expect(appAnnotations['alb.ingress.kubernetes.io/group.name']).toBe('sample-public');
    expect(appAnnotations['alb.ingress.kubernetes.io/group.order']).toBe('100');
    expect(appAnnotations['alb.ingress.kubernetes.io/healthcheck-path']).toBe('/healthz');
  });

  test('renders companion ALB IngressGroup routes both without and with identity and rejects invalid overrides', async () => {
    const certArn = 'arn:aws:acm:us-east-1:123456789012:certificate/01234567-89ab-cdef-0123-456789abcdef';
    const routes = [
      {
        name: 'api-v1',
        paths: [
          { path: '/api/v1' },
          { path: '/healthz', pathType: 'Exact' as const },
        ],
        serviceName: 'sample-api',
        servicePort: 80,
        targetPort: 8080,
        healthCheckPath: '/api/ready',
        healthCheckSuccessCodes: '200-299',
      },
      {
        name: 'ws',
        paths: [{ path: '/ws', pathType: 'Prefix' as const }],
        serviceName: 'sample-ws',
        targetPort: 8090,
        order: 45,
      },
    ];

    const withoutIdentity = await eksProductPublicIngressComposition.render({
      resourceId: 'product.public-ingress',
      spec: {
        namespace: 'app-prod',
        name: 'sample-public',
        hosts: ['app.example.com', 'www.example.com'],
        certificateArn: certArn,
        scheme: 'internet-facing',
        ingressClassName: 'alb',
        serviceName: 'sample-web',
        servicePort: 80,
        targetPort: 3000,
        healthCheckPath: '/',
        sslRedirect: true,
        routes,
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const noIdIngresses = withoutIdentity.map(manifestResource).filter((item): item is Record<string, unknown> => item?.kind === 'Ingress');
    expect(noIdIngresses).toHaveLength(3);
    const byName = (list: Record<string, unknown>[], name: string) => list.find((item) => (item.metadata as { name?: string })?.name === name);

    const apiIngress = byName(noIdIngresses, 'sample-public-api-v1');
    const wsIngress = byName(noIdIngresses, 'sample-public-ws');
    const catchAllIngress = byName(noIdIngresses, 'sample-public');
    expect((apiIngress?.metadata as { annotations?: Record<string, string> })?.annotations).toMatchObject({
      'alb.ingress.kubernetes.io/group.name': 'sample-public',
      'alb.ingress.kubernetes.io/group.order': '30',
      'alb.ingress.kubernetes.io/healthcheck-path': '/api/ready',
      'alb.ingress.kubernetes.io/success-codes': '200-299',
    });
    expect(apiIngress?.spec).toMatchObject({
      ingressClassName: 'alb',
      rules: [
        {
          host: 'app.example.com',
          http: {
            paths: [
              { path: '/api/v1', pathType: 'Prefix', backend: { service: { name: 'sample-api', port: { number: 80 } } } },
              { path: '/healthz', pathType: 'Exact', backend: { service: { name: 'sample-api', port: { number: 80 } } } },
            ],
          },
        },
        expect.objectContaining({ host: 'www.example.com' }),
      ],
    });
    expect((wsIngress?.metadata as { annotations?: Record<string, string> })?.annotations).toMatchObject({
      'alb.ingress.kubernetes.io/group.name': 'sample-public',
      'alb.ingress.kubernetes.io/group.order': '45',
      'alb.ingress.kubernetes.io/healthcheck-path': '/ready',
    });
    expect((wsIngress?.metadata as { annotations?: Record<string, string> })?.annotations?.['alb.ingress.kubernetes.io/success-codes']).toBeUndefined();
    expect(wsIngress?.spec).toMatchObject({
      rules: expect.arrayContaining([
        expect.objectContaining({
          host: 'app.example.com',
          http: { paths: [{ path: '/ws', pathType: 'Prefix', backend: { service: { name: 'sample-ws', port: { number: 8090 } } } }] },
        }),
      ]),
    });
    expect((catchAllIngress?.metadata as { annotations?: Record<string, string> })?.annotations).toMatchObject({
      'alb.ingress.kubernetes.io/group.name': 'sample-public',
      'alb.ingress.kubernetes.io/group.order': '100',
    });

    const withIdentity = await eksProductPublicIngressComposition.render({
      resourceId: 'product.public-ingress',
      spec: {
        namespace: 'app-prod',
        name: 'sample-public',
        hosts: ['app.example.com'],
        certificateArn: certArn,
        scheme: 'internet-facing',
        ingressClassName: 'alb',
        serviceName: 'sample-web',
        targetPort: 3000,
        healthCheckPath: '/',
        sslRedirect: true,
        identity: { kratosPrefix: '/__archimancy/ory/kratos' },
        routes: [routes[0]],
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const withIdIngresses = withIdentity.map(manifestResource).filter((item): item is Record<string, unknown> => item?.kind === 'Ingress');
    expect(withIdIngresses.map((item) => ({
      name: (item.metadata as { name?: string })?.name,
      group: (item.metadata as { annotations?: Record<string, string> })?.annotations?.['alb.ingress.kubernetes.io/group.name'],
      order: (item.metadata as { annotations?: Record<string, string> })?.annotations?.['alb.ingress.kubernetes.io/group.order'],
    })).sort((a, b) => Number(a.order) - Number(b.order))).toEqual([
      { name: 'sample-public-identity-kratos', group: 'sample-public', order: '10' },
      { name: 'sample-public-identity-hydra', group: 'sample-public', order: '20' },
      { name: 'sample-public-api-v1', group: 'sample-public', order: '30' },
      { name: 'sample-public', group: 'sample-public', order: '100' },
    ]);

    await expect(eksProductPublicIngressComposition.render({
      resourceId: 'product.public-ingress',
      spec: {
        namespace: 'app-prod',
        name: 'sample-public',
        hosts: ['app.example.com'],
        certificateArn: certArn,
        scheme: 'internet-facing',
        ingressClassName: 'alb',
        serviceName: 'sample-web',
        targetPort: 3000,
        healthCheckPath: '/',
        sslRedirect: true,
        routes: [{ ...routes[0], order: 10 }],
      },
      output: (value) => value,
      plan: { strict: true },
    })).rejects.toThrow(/10 and 20 are reserved/u);

    await expect(eksProductPublicIngressComposition.render({
      resourceId: 'product.public-ingress',
      spec: {
        namespace: 'app-prod',
        name: 'sample-public',
        hosts: ['app.example.com'],
        certificateArn: certArn,
        scheme: 'internet-facing',
        ingressClassName: 'alb',
        serviceName: 'sample-web',
        targetPort: 3000,
        healthCheckPath: '/',
        sslRedirect: true,
        routes: [{ ...routes[0], name: 'identity-hydra' }],
      },
      output: (value) => value,
      plan: { strict: true },
    })).rejects.toThrow(/reserved or duplicated/u);

    const mixedOrders = await eksProductPublicIngressComposition.render({
      resourceId: 'product.public-ingress',
      spec: {
        namespace: 'app-prod',
        name: 'sample-public',
        hosts: ['app.example.com'],
        certificateArn: certArn,
        scheme: 'internet-facing',
        ingressClassName: 'alb',
        serviceName: 'sample-web',
        targetPort: 3000,
        healthCheckPath: '/',
        sslRedirect: true,
        routes: [
          { name: 'explicit', paths: [{ path: '/explicit' }], serviceName: 'sample-explicit', targetPort: 8081, order: 31 },
          { name: 'first-default', paths: [{ path: '/first' }], serviceName: 'sample-first', targetPort: 8082 },
          { name: 'second-default', paths: [{ path: '/second' }], serviceName: 'sample-second', targetPort: 8083 },
        ],
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const mixedIngresses = mixedOrders
      .map(manifestResource)
      .filter((item): item is Record<string, unknown> => item?.kind === 'Ingress')
      .map((item) => ({
        name: (item.metadata as { name?: string })?.name,
        order: (item.metadata as { annotations?: Record<string, string> })?.annotations?.['alb.ingress.kubernetes.io/group.order'],
      }))
      .sort((a, b) => Number(a.order) - Number(b.order));
    expect(mixedIngresses).toEqual([
      { name: 'sample-public-first-default', order: '30' },
      { name: 'sample-public-explicit', order: '31' },
      { name: 'sample-public-second-default', order: '32' },
      { name: 'sample-public', order: '100' },
    ]);
  });

  test('emits scoped allow-public-ingress-alb-<name> NetworkPolicies for extraBackends without ID collisions', async () => {
    const rendered = await eksProductTenantComposition.render({
      resourceId: 'product.tenant',
      spec: {
        namespace: 'app-prod',
        labels: { 'archimancy.com/product': 'sample', 'archimancy.com/environment': 'prod', 'archimancy.com/gateway': 'internal' },
        quota: { cpu: '4', memory: '8Gi', pods: 40 },
        gatewayNamespace: 'platform-gateway',
        allowPlatform: [],
        internetEgress: false,
        publicIngress: {
          cidrs: ['10.32.0.0/20', '10.32.16.0/20'],
          port: 3000,
          podSelectorLabels: { 'app.kubernetes.io/name': 'sample-web' },
          extraBackends: [
            { name: 'foo-bar', port: 8080, podSelectorLabels: { app: 'foo-bar' } },
            { name: 'foobar', port: 8090, podSelectorLabels: { app: 'foobar' } },
          ],
        },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const policies = rendered
      .map(manifestResource)
      .filter((item): item is Record<string, unknown> => item?.kind === 'NetworkPolicy');
    const findPolicy = (name: string) => policies.find((item) => (item.metadata as { name?: string })?.name === name);

    expect(findPolicy('allow-public-ingress-alb-foo-bar')).toMatchObject({
      spec: {
        podSelector: { matchLabels: { app: 'foo-bar' } },
        policyTypes: ['Ingress'],
        ingress: [{
          from: [{ ipBlock: { cidr: '10.32.0.0/20' } }, { ipBlock: { cidr: '10.32.16.0/20' } }],
          ports: [{ protocol: 'TCP', port: 8080 }],
        }],
      },
    });
    expect(findPolicy('allow-public-ingress-alb-foobar')).toMatchObject({
      spec: {
        podSelector: { matchLabels: { app: 'foobar' } },
        policyTypes: ['Ingress'],
        ingress: [{
          from: [{ ipBlock: { cidr: '10.32.0.0/20' } }, { ipBlock: { cidr: '10.32.16.0/20' } }],
          ports: [{ protocol: 'TCP', port: 8090 }],
        }],
      },
    });

    // Rejects duplicate extraBackends names and reserved kratos/hydra names when identity is true.
    await expect(eksProductTenantComposition.render({
      resourceId: 'product.tenant',
      spec: {
        namespace: 'app-prod',
        labels: { 'archimancy.com/product': 'sample', 'archimancy.com/environment': 'prod', 'archimancy.com/gateway': 'internal' },
        quota: { cpu: '4', memory: '8Gi', pods: 40 },
        gatewayNamespace: 'platform-gateway',
        allowPlatform: [],
        internetEgress: false,
        publicIngress: {
          cidrs: ['10.32.0.0/20'],
          port: 3000,
          podSelectorLabels: { 'app.kubernetes.io/name': 'sample-web' },
          extraBackends: [
            { name: 'api', port: 8080, podSelectorLabels: { app: 'api-a' } },
            { name: 'api', port: 8081, podSelectorLabels: { app: 'api-b' } },
          ],
        },
      },
      output: (value) => value,
      plan: { strict: true },
    })).rejects.toThrow(/reserved or duplicated/u);

    for (const reserved of ['kratos', 'hydra']) {
      await expect(eksProductTenantComposition.render({
        resourceId: 'product.tenant',
        spec: {
          namespace: 'app-prod',
          labels: { 'archimancy.com/product': 'sample', 'archimancy.com/environment': 'prod', 'archimancy.com/gateway': 'internal' },
          quota: { cpu: '4', memory: '8Gi', pods: 40 },
          gatewayNamespace: 'platform-gateway',
          allowPlatform: [],
          internetEgress: false,
          publicIngress: {
            cidrs: ['10.32.0.0/20'],
            port: 3000,
            podSelectorLabels: { 'app.kubernetes.io/name': 'sample-web' },
            identity: true,
            extraBackends: [
              { name: reserved, port: 8080, podSelectorLabels: { app: reserved } },
            ],
          },
        },
        output: (value) => value,
        plan: { strict: true },
      })).rejects.toThrow(/reserved or duplicated/u);
    }
  });

  test('aligns Hydra urls.self.issuer, urls.self.public, and config hash when publicIngress sets issuer to publicOrigin', async () => {
    const renderHydra = async (issuer: string) => {
      const rendered = await eksProductIdentityComposition.render({
        resourceId: 'product.identity',
        spec: {
          namespace: 'app-prod',
          issuer,
          browserOrigin: issuer,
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
            tolerations: [{ key: 'archimancy.com/stable', operator: 'Equal', value: 'true', effect: 'NoSchedule' }],
          },
        },
        output: (value) => value,
        plan: { strict: true },
      });
      return rendered
        .map(manifestResource)
        .find((item) => item?.kind === 'HelmRelease' && (item.metadata as { name?: string })?.name === 'identity-hydra');
    };

    const hydra1 = await renderHydra('https://app.example.com');
    const hydra2 = await renderHydra('https://alt.example.com');
    expect(hydra1).toBeDefined();
    expect(hydra2).toBeDefined();
    const values1 = (hydra1?.spec as { values?: { hydra?: { config?: { urls?: { self?: { issuer?: string; public?: string } } } }; deployment?: { podMetadata?: { annotations?: Record<string, string> } } } })?.values;
    const values2 = (hydra2?.spec as { values?: { hydra?: { config?: { urls?: { self?: { issuer?: string; public?: string } } } }; deployment?: { podMetadata?: { annotations?: Record<string, string> } } } })?.values;
    expect(values1?.hydra?.config?.urls?.self).toEqual({
      issuer: 'https://app.example.com',
      public: 'https://app.example.com',
    });
    expect(values2?.hydra?.config?.urls?.self).toEqual({
      issuer: 'https://alt.example.com',
      public: 'https://alt.example.com',
    });
    const hash1 = values1?.deployment?.podMetadata?.annotations?.['archimancy.com/config-hash'];
    const hash2 = values2?.deployment?.podMetadata?.annotations?.['archimancy.com/config-hash'];
    expect(hash1).toMatch(/^[a-f0-9]{64}$/u);
    expect(hash2).toMatch(/^[a-f0-9]{64}$/u);
    expect(hash2).not.toBe(hash1);
  });

  test('keeps Hydra issuer and publicUrl on internal origin while browser flows use publicOrigin in internal issuer mode', async () => {
    const renderPair = async (issuer: string, browserOrigin: string) => {
      const rendered = await eksProductIdentityComposition.render({
        resourceId: 'product.identity',
        spec: {
          namespace: 'app-prod',
          issuer,
          browserOrigin,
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
            tolerations: [{ key: 'archimancy.com/stable', operator: 'Equal', value: 'true', effect: 'NoSchedule' }],
          },
        },
        output: (value) => value,
        plan: { strict: true },
      });
      const resources = rendered.map(manifestResource);
      return {
        hydra: resources.find((item) => item?.kind === 'HelmRelease' && (item.metadata as { name?: string })?.name === 'identity-hydra'),
        kratos: resources.find((item) => item?.kind === 'HelmRelease' && (item.metadata as { name?: string })?.name === 'identity-kratos'),
      };
    };

    const internalMode = await renderPair('https://app-prod.internal.example.test', 'https://app.example.com');
    const publicMode = await renderPair('https://app.example.com', 'https://app.example.com');

    const internalHydraValues = (internalMode.hydra?.spec as {
      values?: {
        hydra?: { config?: { urls?: { self?: { issuer?: string; public?: string }; login?: string; consent?: string } } };
        deployment?: { podMetadata?: { annotations?: Record<string, string> } };
      };
    })?.values;
    const publicHydraValues = (publicMode.hydra?.spec as {
      values?: {
        deployment?: { podMetadata?: { annotations?: Record<string, string> } };
      };
    })?.values;
    expect(internalHydraValues?.hydra?.config?.urls?.self).toEqual({
      issuer: 'https://app-prod.internal.example.test',
      public: 'https://app-prod.internal.example.test',
    });
    expect(internalHydraValues?.hydra?.config?.urls?.login).toBe('https://app.example.com/__archimancy/v1/identity/oauth/login');
    expect(internalHydraValues?.hydra?.config?.urls?.consent).toBe('https://app.example.com/__archimancy/v1/identity/oauth/consent');
    expect(internalHydraValues?.deployment?.podMetadata?.annotations?.['archimancy.com/config-hash'])
      .not.toBe(publicHydraValues?.deployment?.podMetadata?.annotations?.['archimancy.com/config-hash']);

    const kratosValues = (internalMode.kratos?.spec as {
      values?: {
        kratos?: { config?: { cookies?: { domain?: string }; selfservice?: { allowed_return_urls?: string[] } } };
      };
    })?.values;
    expect(kratosValues?.kratos?.config?.cookies?.domain).toBe('app.example.com');
    expect(kratosValues?.kratos?.config?.selfservice?.allowed_return_urls).toEqual([
      'https://app-prod.internal.example.test/',
      'https://app.example.com/',
    ]);
  });

  test('attaches load balancer hostname readiness evaluator only when waitForLoadBalancer is true', async () => {
    const baseSpec = {
      namespace: 'app-prod',
      name: 'sample-public',
      hosts: ['app.example.com'],
      certificateArn: 'arn:aws:acm:us-east-1:123456789012:certificate/11111111-1111-1111-1111-111111111111',
      scheme: 'internet-facing',
      ingressClassName: 'alb',
      serviceName: 'sample-web',
      targetPort: 3000,
      healthCheckPath: '/',
      sslRedirect: true,
      routes: [
        { name: 'api', paths: [{ path: '/api', pathType: 'Prefix' }], serviceName: 'sample-api', targetPort: 8080 },
      ],
    };

    const resourceIdOf = (declaration: { readonly props?: unknown }) =>
      declaration.props && typeof declaration.props === 'object'
        ? Reflect.get(declaration.props, 'resourceId')
        : undefined;

    const readinessStrategyIdOf = (declaration: { readonly props?: unknown }): string | undefined => {
      if (!declaration.props || typeof declaration.props !== 'object') return undefined;
      const raw = Reflect.get(declaration.props, 'artifactExecutionRecord');
      if (typeof raw !== 'string') return undefined;
      const parsed = JSON.parse(raw) as { readonly artifact?: { readonly readiness?: { readonly strategy?: { readonly id?: string } } } };
      return parsed.artifact?.readiness?.strategy?.id;
    };

    const withoutWait = await eksProductPublicIngressComposition.render({
      resourceId: 'product.public-ingress',
      spec: baseSpec,
      output: (value) => value,
      plan: { strict: true },
    });
    const baselinePrimary = withoutWait.find((item) => resourceIdOf(item) === 'productPublicIngress');
    expect(baselinePrimary).toBeDefined();
    expect(readinessStrategyIdOf(baselinePrimary ?? {})).not.toBe('archimancy.readiness.ingress-load-balancer-hostname');

    const withWait = await eksProductPublicIngressComposition.render({
      resourceId: 'product.public-ingress',
      spec: { ...baseSpec, waitForLoadBalancer: true },
      output: (value) => value,
      plan: { strict: true },
    });
    const waitingPrimary = withWait.find((item) => resourceIdOf(item) === 'productPublicIngress');
    const waitingCompanion = withWait.find((item) => String(resourceIdOf(item) ?? '').startsWith('productPublicIngressRoute'));
    expect(waitingPrimary).toBeDefined();
    expect(waitingCompanion).toBeDefined();
    expect(readinessStrategyIdOf(waitingPrimary ?? {})).toBe('archimancy.readiness.ingress-load-balancer-hostname');
    expect(readinessStrategyIdOf(waitingCompanion ?? {})).not.toBe('archimancy.readiness.ingress-load-balancer-hostname');

    const evaluator = ingressLoadBalancerHostnameReadinessEvaluator();
    expect(evaluator({})).toMatchObject({ ready: false, reason: 'LoadBalancerHostnamePending' });
    expect(evaluator({ status: { loadBalancer: { ingress: [{ hostname: '   ' }] } } })).toMatchObject({
      ready: false,
      reason: 'LoadBalancerHostnamePending',
    });
    expect(evaluator({ status: { loadBalancer: { ingress: [{ hostname: 'k8s-sample-abc123.us-east-1.elb.amazonaws.com' }] } } })).toMatchObject({
      ready: true,
      reason: 'LoadBalancerHostnameAssigned',
    });
  });

  test('renders gateway-mode NetworkPolicies selecting Envoy proxy pods with zero ipBlock CIDRs', async () => {
    const rendered = await eksProductTenantComposition.render({
      resourceId: 'product.tenant',
      spec: {
        namespace: 'alpha-staging',
        labels: {
          'archimancy.com/product': 'alpha',
          'archimancy.com/environment': 'staging',
          'archimancy.com/gateway': 'internal',
        },
        quota: { cpu: '4', memory: '8Gi', pods: 40 },
        gatewayNamespace: 'platform-gateway',
        allowPlatform: [],
        internetEgress: false,
        publicIngress: {
          mode: 'gateway',
          gatewayName: 'public',
          port: 3000,
          podSelectorLabels: { 'app.kubernetes.io/name': 'alpha-web' },
          identity: true,
          extraBackends: [
            { name: 'webhooks', port: 8080, podSelectorLabels: { 'app.kubernetes.io/name': 'alpha-webhooks' } },
          ],
        },
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const manifests = rendered.map(manifestResource).filter((item): item is Record<string, unknown> => item !== undefined);
    const policies = manifests.filter((item) => item.kind === 'NetworkPolicy');
    const expectedFrom = [{
      namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'platform-gateway' } },
      podSelector: {
        matchLabels: {
          'app.kubernetes.io/component': 'proxy',
          'gateway.envoyproxy.io/owning-gateway-name': 'public',
          'gateway.envoyproxy.io/owning-gateway-namespace': 'platform-gateway',
        },
      },
    }];
    for (const [name, port] of [
      ['allow-public-ingress-gateway', 3000],
      ['allow-public-ingress-gateway-kratos', 4433],
      ['allow-public-ingress-gateway-hydra', 4444],
      ['allow-public-ingress-gateway-webhooks', 8080],
    ] as const) {
      const policy = policies.find((item) => (item.metadata as { name?: string })?.name === name);
      expect(policy, `expected NetworkPolicy ${name}`).toBeDefined();
      expect(policy?.spec).toMatchObject({
        policyTypes: ['Ingress'],
        ingress: [{ from: expectedFrom, ports: [{ protocol: 'TCP', port }] }],
      });
    }
    expect(JSON.stringify(policies)).not.toContain('ipBlock');
    expect(JSON.stringify(policies)).not.toContain('allow-public-ingress-alb');
  });

  test('renders gateway-mode HTTPRoutes with zero ALB Ingresses and satisfies gatewayRouteHostnamePolicy CEL validation', async () => {
    const rendered = await eksProductPublicIngressComposition.render({
      resourceId: 'product.public-ingress',
      spec: {
        namespace: 'alpha-staging',
        name: 'alpha-public',
        mode: 'gateway',
        gatewayName: 'public',
        gatewayNamespace: 'platform-gateway',
        gatewaySectionName: 'https',
        hosts: ['app.example.org'],
        serviceName: 'alpha-web',
        servicePort: 80,
        targetPort: 3000,
        identity: {
          kratosPrefix: '/__archimancy/ory/kratos',
          oidcCallbackBasePath: '/auth',
          hasOidcProviders: true,
        },
        routes: [
          {
            name: 'webhooks',
            paths: [
              { path: '/webhooks', pathType: 'Prefix' },
              { path: '/hooks/ping', pathType: 'Exact' },
            ],
            serviceName: 'alpha-webhooks',
            servicePort: 8080,
            targetPort: 8080,
          },
        ],
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const manifests = rendered.map(manifestResource).filter((item): item is Record<string, unknown> => item !== undefined);
    expect(manifests.filter((item) => item.kind === 'Ingress')).toEqual([]);
    expect(JSON.stringify(manifests)).not.toContain('alb.ingress.kubernetes.io');

    const httpRoutes = manifests.filter((item) => item.kind === 'HTTPRoute');
    expect(httpRoutes.map((item) => (item.metadata as { name?: string })?.name)).toEqual([
      'alpha-public-identity-hydra',
      'alpha-public-identity-kratos',
      'alpha-public',
      'alpha-public-webhooks',
    ]);
    for (const httpRoute of httpRoutes) {
      expect(httpRoute.apiVersion).toBe('gateway.networking.k8s.io/v1');
      expect(httpRoute.spec).toMatchObject({
        parentRefs: [{
          group: 'gateway.networking.k8s.io',
          kind: 'Gateway',
          name: 'public',
          namespace: 'platform-gateway',
          sectionName: 'https',
        }],
        hostnames: ['app.example.org'],
      });
    }

    const kratosRoute = httpRoutes.find((item) => (item.metadata as { name?: string })?.name === 'alpha-public-identity-kratos');
    expect((kratosRoute?.spec as { rules?: unknown[] })?.rules).toEqual([
      {
        matches: [{ path: { type: 'PathPrefix', value: '/auth/self-service/methods/oidc/callback' } }],
        filters: [
          { type: 'URLRewrite', urlRewrite: { path: { type: 'ReplacePrefixMatch', replacePrefixMatch: '/self-service/methods/oidc/callback' } } },
          { type: 'ResponseHeaderModifier', responseHeaderModifier: { set: [{ name: 'cache-control', value: 'no-store' }] } },
        ],
        backendRefs: [{ name: 'identity-kratos-public', port: 4433 }],
      },
      {
        matches: [{ path: { type: 'PathPrefix', value: '/__archimancy/ory/kratos' } }],
        filters: [
          { type: 'URLRewrite', urlRewrite: { path: { type: 'ReplacePrefixMatch', replacePrefixMatch: '/' } } },
          { type: 'ResponseHeaderModifier', responseHeaderModifier: { set: [{ name: 'cache-control', value: 'no-store' }] } },
        ],
        backendRefs: [{ name: 'identity-kratos-public', port: 4433 }],
      },
    ]);

    const webhooksRoute = httpRoutes.find((item) => (item.metadata as { name?: string })?.name === 'alpha-public-webhooks');
    expect((webhooksRoute?.spec as { rules?: unknown[] })?.rules).toEqual([{
      matches: [
        { path: { type: 'PathPrefix', value: '/webhooks' } },
        { path: { type: 'Exact', value: '/hooks/ping' } },
      ],
      backendRefs: [{ name: 'alpha-webhooks', port: 8080 }],
    }]);

    // Verify every emitted HTTPRoute passes the platform ValidatingAdmissionPolicy CEL check.
    const { policy } = gatewayRouteHostnamePolicy({
      gatewayNamespace: 'platform-gateway',
      gatewayLabel: 'archimancy.com/gateway',
      productLabel: 'archimancy.com/product',
      environmentLabel: 'archimancy.com/environment',
      environments: [
        { name: 'staging', zone: 'staging.example.test', gateway: 'internal' },
      ],
      publicCustomHostnames: [
        { product: 'alpha', environment: 'staging', hostnames: ['app.example.org'] },
      ],
    });
    const policySpec = policy.spec as {
      variables: { name: string; expression: string }[];
      validations: { expression: string; message?: string; messageExpression?: string }[];
    };
    const evaluatePolicy = (namespaceObject: object, object: object): string | undefined => {
      const variables: Record<string, unknown> = {};
      const context = () => ({ object, namespaceObject, variables });
      for (const variable of policySpec.variables) {
        try {
          variables[variable.name] = evaluate(variable.expression, context());
        } catch {
          // Evaluated lazily where referenced.
        }
      }
      for (const validation of policySpec.validations) {
        let allowed: unknown;
        try {
          allowed = evaluate(validation.expression, context());
        } catch (error) {
          return `error: ${(error as Error).message}`;
        }
        if (allowed !== true) {
          return validation.messageExpression ? String(evaluate(validation.messageExpression, context())) : validation.message;
        }
      }
      return undefined;
    };
    const alphaNs = {
      metadata: {
        name: 'alpha-staging',
        labels: {
          'archimancy.com/product': 'alpha',
          'archimancy.com/environment': 'staging',
          'archimancy.com/gateway': 'internal',
        },
      },
    };
    const betaNs = {
      metadata: {
        name: 'beta-staging',
        labels: {
          'archimancy.com/product': 'beta',
          'archimancy.com/environment': 'staging',
          'archimancy.com/gateway': 'internal',
        },
      },
    };
    for (const httpRoute of httpRoutes) {
      expect(evaluatePolicy(alphaNs, httpRoute)).toBeUndefined();
      expect(evaluatePolicy(betaNs, httpRoute)).toBeDefined();
    }
  });
});
