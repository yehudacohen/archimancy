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
  });
});
