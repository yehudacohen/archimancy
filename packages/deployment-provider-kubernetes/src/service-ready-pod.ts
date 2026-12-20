import { DiscoveryV1Api, type KubeConfig, type V1EndpointSlice } from '@kubernetes/client-node';
import { makeKubernetesApiClient } from './kubernetes-api-client.js';

interface KubernetesServiceTarget {
  readonly namespace: string;
  readonly service: string;
  readonly port: number;
}

/** Read the one ready Pod serving the selected Service port in the same namespace. */
export function createApplicationKubernetesServiceReadyPodReader(kubeConfig: KubeConfig, target: KubernetesServiceTarget) {
  const discovery = makeKubernetesApiClient(kubeConfig, DiscoveryV1Api);
  return async (): Promise<string | undefined> => {
    const slices = await discovery.listNamespacedEndpointSlice({
      namespace: target.namespace,
      labelSelector: `kubernetes.io/service-name=${target.service}`,
    });
    return selectKubernetesServiceReadyPod(slices.items, target);
  };
}

export function selectKubernetesServiceReadyPod(slices: readonly V1EndpointSlice[], target: KubernetesServiceTarget): string | undefined {
  const pods = new Set<string>();
  for (const slice of slices) {
    if (slice.metadata?.labels?.['kubernetes.io/service-name'] !== target.service
      || !slice.ports?.some(port => port.port === target.port)) continue;
    for (const endpoint of slice.endpoints ?? []) {
      const reference = endpoint.targetRef;
      if (endpoint.conditions?.ready === true && endpoint.conditions.terminating !== true
        && reference?.kind === 'Pod' && reference.namespace === target.namespace && reference.name) {
        pods.add(reference.name);
      }
    }
  }
  return pods.size === 1 ? [...pods][0] : undefined;
}
