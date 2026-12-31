// typecast-file-boundary: TypeKro rendered Kubernetes manifests expose untyped record payloads inspected by unit assertions.
import { describe, expect, test } from 'vitest';
import { eksProductSatelliteHttpRoutesComposition } from '../src/eks-product-compositions.js';

function manifestResource(entry: { readonly props?: unknown }): Record<string, unknown> | undefined {
  if (!entry.props || typeof entry.props !== 'object') return undefined;
  const resource = Reflect.get(entry.props, 'resource');
  return resource && typeof resource === 'object' ? (resource as Record<string, unknown>) : undefined;
}

describe('EKS product satellite HTTP HTTPRoute composition', () => {
  test('renders path-scoped gateway.networking.k8s.io/v1 HTTPRoute and Envoy-scoped ingress NetworkPolicy', async () => {
    const rendered = await eksProductSatelliteHttpRoutesComposition.render({
      resourceId: 'product.satellite-http-routes',
      spec: {
        namespace: 'app-prod',
        routes: [{
          name: 'edge-http',
          hostname: 'satellites.example.test',
          pathPrefixes: ['/v1/satellite', '/satellite/install.sh', '/satellite/activate', '/v1/public/satellite-network'],
          serviceName: 'sample-edge-http-hub',
          httpPort: 8090,
          gatewayName: 'public',
          gatewayNamespace: 'platform-gateway',
          gatewaySectionName: 'https',
          podSelectorLabels: { 'app.kubernetes.io/name': 'sample-edge-http-hub' },
        }],
      },
      output: (value) => value,
      plan: { strict: true },
    });

    const manifests = rendered.map(manifestResource).filter((item): item is Record<string, unknown> => Boolean(item));
    expect(manifests).toHaveLength(2);

    const httpRoute = manifests.find((item) => item.kind === 'HTTPRoute');
    expect(httpRoute).toMatchObject({
      apiVersion: 'gateway.networking.k8s.io/v1',
      kind: 'HTTPRoute',
      metadata: { name: 'edge-http-http', namespace: 'app-prod' },
      spec: {
        parentRefs: [{
          group: 'gateway.networking.k8s.io',
          kind: 'Gateway',
          name: 'public',
          namespace: 'platform-gateway',
          sectionName: 'https',
        }],
        hostnames: ['satellites.example.test'],
        rules: [{
          matches: [
            { path: { type: 'PathPrefix', value: '/v1/satellite' } },
            { path: { type: 'PathPrefix', value: '/satellite/install.sh' } },
            { path: { type: 'PathPrefix', value: '/satellite/activate' } },
            { path: { type: 'PathPrefix', value: '/v1/public/satellite-network' } },
          ],
          backendRefs: [{ kind: 'Service', name: 'sample-edge-http-hub', port: 8090 }],
        }],
      },
    });

    const policy = manifests.find((item) => item.kind === 'NetworkPolicy');
    expect(policy).toMatchObject({
      apiVersion: 'networking.k8s.io/v1',
      kind: 'NetworkPolicy',
      metadata: { name: 'allow-satellite-http-edge-http', namespace: 'app-prod' },
      spec: {
        podSelector: { matchLabels: { 'app.kubernetes.io/name': 'sample-edge-http-hub' } },
        policyTypes: ['Ingress'],
        ingress: [{
          from: [{
            namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'platform-gateway' } },
            podSelector: {
              matchLabels: {
                'app.kubernetes.io/component': 'proxy',
                'gateway.envoyproxy.io/owning-gateway-name': 'public',
                'gateway.envoyproxy.io/owning-gateway-namespace': 'platform-gateway',
              },
            },
          }],
          ports: [{ protocol: 'TCP', port: 8090 }],
        }],
      },
    });
  });
});
