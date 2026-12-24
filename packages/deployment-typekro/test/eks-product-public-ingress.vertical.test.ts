// typecast-file-boundary: TypeKro rendered Kubernetes manifests expose untyped record payloads inspected by unit assertions.
import { describe, expect, test } from 'vitest';
import {
  eksProductPublicIngressComposition,
  eksProductTenantComposition,
} from '../src/eks-product-compositions.js';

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
});
