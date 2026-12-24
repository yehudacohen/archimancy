import { describe, expect, test } from 'vitest';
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
});
