// typecast-file-boundary: TypeKro rendered Kubernetes manifests expose untyped record payloads inspected by unit assertions.
import { describe, expect, test } from 'vitest';
import { envoyGatewayComposition } from '../src/aws-platform-compositions.js';
import { eksProductSatelliteBrokerRoutesComposition } from '../src/eks-product-compositions.js';

function manifestResource(entry: { readonly props?: unknown }): Record<string, unknown> | undefined {
  if (!entry.props || typeof entry.props !== 'object') return undefined;
  const resource = Reflect.get(entry.props, 'resource');
  return resource && typeof resource === 'object' ? (resource as Record<string, unknown>) : undefined;
}

describe('EKS product satellite broker TLSRoute composition', () => {
  test('renders gateway.networking.k8s.io/v1alpha2 TLSRoute and scoped ingress NetworkPolicy', async () => {
    const rendered = await eksProductSatelliteBrokerRoutesComposition.render({
      resourceId: 'product.satellite-broker-routes',
      spec: {
        namespace: 'app-prod',
        routes: [{
          name: 'edge-relay',
          hostname: 'broker.example.com',
          serviceName: 'sample-edge-relay-hub',
          brokerPort: 8443,
          gatewayName: 'public',
          gatewayNamespace: 'edge-gateway',
          gatewaySectionName: 'tls-passthrough',
          podSelectorLabels: { 'app.kubernetes.io/name': 'sample-edge-relay-hub' },
        }],
      },
      output: (value) => value,
      plan: { strict: true },
    });

    const manifests = rendered.map(manifestResource).filter((item): item is Record<string, unknown> => Boolean(item));
    const tlsRoute = manifests.find((item) => item.kind === 'TLSRoute');
    expect(tlsRoute).toMatchObject({
      apiVersion: 'gateway.networking.k8s.io/v1alpha2',
      kind: 'TLSRoute',
      metadata: { name: 'edge-relay-broker', namespace: 'app-prod' },
      spec: {
        parentRefs: [{
          group: 'gateway.networking.k8s.io',
          kind: 'Gateway',
          name: 'public',
          namespace: 'edge-gateway',
          sectionName: 'tls-passthrough',
        }],
        hostnames: ['broker.example.com'],
        rules: [{
          backendRefs: [{ kind: 'Service', name: 'sample-edge-relay-hub', port: 8443 }],
        }],
      },
    });

    const policy = manifests.find((item) => item.kind === 'NetworkPolicy');
    expect(policy).toMatchObject({
      apiVersion: 'networking.k8s.io/v1',
      kind: 'NetworkPolicy',
      metadata: { name: 'allow-satellite-broker-edge-relay', namespace: 'app-prod' },
      spec: {
        podSelector: { matchLabels: { 'app.kubernetes.io/name': 'sample-edge-relay-hub' } },
        policyTypes: ['Ingress'],
        ingress: [{
          from: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'edge-gateway' } } }],
          ports: [{ protocol: 'TCP', port: 8443 }],
        }],
      },
    });
  });

  test('envoyGatewayComposition renders opt-in TLS Passthrough listeners for TLSRoute attachment', async () => {
    const baseSpec = {
      namespace: 'platform-gateway',
      version: 'v1.10.0',
      tolerations: [],
      nodeSelector: { 'kubernetes.io/os': 'linux' },
      gatewayClassName: 'platform-envoy',
      routeNamespaceLabel: 'archimancy.com/gateway',
      routeHostnames: {
        productLabel: 'archimancy.com/product',
        environmentLabel: 'archimancy.com/environment',
        environments: [{ name: 'prod', zone: 'prod.example.test', gateway: 'public' }],
      },
    };

    const withoutTls = await envoyGatewayComposition.render({
      resourceId: 'incluster.envoy-gateway',
      spec: {
        ...baseSpec,
        gateways: [{ name: 'public', listener: { name: 'http', protocol: 'HTTP', port: 80 }, certificates: [] }],
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const baseGateway = withoutTls.map(manifestResource).find((item) => item?.kind === 'Gateway');
    expect((baseGateway?.spec as { listeners?: unknown[] })?.listeners).toHaveLength(1);

    const withTls = await envoyGatewayComposition.render({
      resourceId: 'incluster.envoy-gateway',
      spec: {
        ...baseSpec,
        gateways: [{
          name: 'public',
          listener: { name: 'http', protocol: 'HTTP', port: 80 },
          certificates: [],
          tlsPassthroughListeners: [{
            name: 'broker-tls',
            port: 8443,
            hostname: 'broker.example.com',
            allowedNamespaces: 'All',
          }],
        }],
      },
      output: (value) => value,
      plan: { strict: true },
    });
    const tlsGateway = withTls.map(manifestResource).find((item) => item?.kind === 'Gateway');
    expect((tlsGateway?.spec as { listeners?: unknown[] })?.listeners).toEqual([
      expect.objectContaining({ name: 'http', protocol: 'HTTP', port: 80 }),
      {
        name: 'broker-tls',
        protocol: 'TLS',
        port: 8443,
        hostname: 'broker.example.com',
        tls: { mode: 'Passthrough' },
        allowedRoutes: {
          kinds: [{ group: 'gateway.networking.k8s.io', kind: 'TLSRoute' }],
          namespaces: { from: 'All' },
        },
      },
    ]);
  });
});
