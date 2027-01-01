import {
  canonicalJsonCompatibleV1Policy,
  canonicalJsonV1String,
} from '@archimancy/core';
import type {
  GeneratedApplicationReactiveArtifact,
  GeneratedApplicationReactiveResource,
} from './index.js';

export interface ReactiveWorkerPool {
  readonly members: readonly GeneratedApplicationReactiveArtifact[];
  readonly compatibility: string;
  readonly part: number;
  readonly dedicatedReason?: 'resource-ownership';
}

/**
 * Pod placement only: compatible worker artifacts share a Pod as separate
 * containers. A named stream processor group is already one artifact (one
 * process), so it is placed like any other worker.
 */
export function planReactiveWorkerPools(
  artifacts: readonly GeneratedApplicationReactiveArtifact[],
  maximum: number,
): readonly ReactiveWorkerPool[] {
  if (!Number.isInteger(maximum) || maximum < 1 || maximum > 16) {
    throw new Error('Reactive worker pools require a container bound between 1 and 16.');
  }
  const automatic = new Map<string, GeneratedApplicationReactiveArtifact[]>();
  const result: ReactiveWorkerPool[] = [];
  const names = new Set<string>();
  for (const artifact of [...artifacts].sort((a, b) => compare(a.name, b.name))) {
    if (!artifact.name || names.has(artifact.name)) throw new Error('Reactive worker names must be unique and non-empty.');
    names.add(artifact.name);
    const deployment = workerDeployment(artifact);
    const compatibility = workerPodCompatibility(artifact, deployment);
    if (needsDedicatedResources(artifact, deployment)) {
      result.push({ members: [artifact], compatibility, part: 0, dedicatedReason: 'resource-ownership' });
    } else {
      const group = automatic.get(compatibility) ?? [];
      group.push(artifact);
      automatic.set(compatibility, group);
    }
  }
  for (const [compatibility, members] of [...automatic].sort(([a], [b]) => compare(a, b))) {
    for (let index = 0; index < members.length; index += maximum) {
      result.push({ members: members.slice(index, index + maximum), compatibility, part: index / maximum });
    }
  }
  return result.sort((a, b) =>
    compare(a.compatibility, b.compatibility)
    || a.part - b.part
    || compare(a.members[0]?.name ?? '', b.members[0]?.name ?? ''));
}

function workerDeployment(
  artifact: GeneratedApplicationReactiveArtifact,
): GeneratedApplicationReactiveResource {
  const matches = artifact.resources.filter(resource =>
    resource.apiVersion === 'apps/v1' && resource.kind === 'Deployment');
  if (matches.length !== 1 || !matches[0]) {
    throw new Error(`Reactive worker ${artifact.name} requires exactly one Deployment.`);
  }
  return matches[0];
}

function stripPodAntiAffinitySelectors(affinity: unknown): unknown {
  if (!affinity || typeof affinity !== 'object' || Array.isArray(affinity)) return affinity;
  const affinityRecord = record(affinity);
  const anti = affinityRecord.podAntiAffinity;
  if (!anti || typeof anti !== 'object' || Array.isArray(anti)) return affinity;
  const antiRecord = record(anti);
  const stripPreferred = (rules: unknown): unknown =>
    Array.isArray(rules)
      ? rules.map((entry) => {
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
          const entryRecord = record(entry);
          const term = entryRecord.podAffinityTerm;
          if (!term || typeof term !== 'object' || Array.isArray(term)) return entry;
          return {
            ...entryRecord,
            podAffinityTerm: Object.fromEntries(
              Object.entries(record(term)).filter(([field]) => field !== 'labelSelector'),
            ),
          };
        })
      : rules;
  const stripRequired = (rules: unknown): unknown =>
    Array.isArray(rules)
      ? rules.map((entry) => {
          if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return entry;
          return Object.fromEntries(
            Object.entries(record(entry)).filter(([field]) => field !== 'labelSelector'),
          );
        })
      : rules;
  return {
    ...affinityRecord,
    podAntiAffinity: {
      ...antiRecord,
      ...(antiRecord.preferredDuringSchedulingIgnoredDuringExecution !== undefined
        ? { preferredDuringSchedulingIgnoredDuringExecution: stripPreferred(antiRecord.preferredDuringSchedulingIgnoredDuringExecution) }
        : {}),
      ...(antiRecord.requiredDuringSchedulingIgnoredDuringExecution !== undefined
        ? { requiredDuringSchedulingIgnoredDuringExecution: stripRequired(antiRecord.requiredDuringSchedulingIgnoredDuringExecution) }
        : {}),
    },
  };
}

function workerPodCompatibility(
  artifact: GeneratedApplicationReactiveArtifact,
  deployment: GeneratedApplicationReactiveResource,
): string {
  const spec = record(deployment.spec);
  const template = record(spec.template);
  const pod = record(template.spec);
  const containers = pod.containers;
  if (!Array.isArray(containers) || containers.length === 0) {
    throw new Error(`Reactive worker ${artifact.name} requires at least one runtime container.`);
  }
  // Container image/env/mounts/resources stay independent. Everything shared
  // at Deployment/Pod scope must agree; volumes conservatively agree in full.
  const deploymentPolicy = Object.fromEntries(Object.entries(spec)
    .filter(([key]) => !['selector', 'template'].includes(key)));
  const podPolicy = Object.fromEntries(Object.entries(pod)
    .filter(([key]) => !['containers', 'volumes'].includes(key))
    .map(([key, value]) => key === 'topologySpreadConstraints' && Array.isArray(value)
      ? [key, value.map((constraint) => Object.fromEntries(
          Object.entries(record(constraint)).filter(([field]) => field !== 'labelSelector'),
        ))]
      : key === 'affinity'
        ? [key, stripPodAntiAffinitySelectors(value)]
        : [key, value]));
  const volumes = pod.volumes ?? [];
  if (!Array.isArray(volumes)) throw new Error('Reactive worker volumes must be an array.');
  const names = new Set<string>();
  const orderedVolumes = volumes.map(value => {
    const volume = record(value);
    if (typeof volume.name !== 'string' || !volume.name || names.has(volume.name)) {
      throw new Error('Reactive worker volumes require unique non-empty names.');
    }
    names.add(volume.name);
    return volume;
  }).sort((a, b) => compare(String(a.name), String(b.name)));
  const disruption = artifact.resources.filter(resource => resource.kind === 'PodDisruptionBudget')
    .map(resource => Object.fromEntries(Object.entries(record(resource.spec))
      .filter(([key]) => key !== 'selector')));
  if (disruption.length > 1) throw new Error('Reactive worker requires at most one disruption policy.');
  return canonicalJsonV1String({
    graph: record(deployment.metadata.labels)['archimancy.com/graph'],
    namespace: deployment.metadata.namespace ?? 'default',
    includeWhen: record(deployment.metadata.annotations)['archimancy.com/include-when'],
    deploymentPolicy, podPolicy, volumes: orderedVolumes, disruption,
    deploymentMetadata: commonMetadata(deployment.metadata),
    templateMetadata: commonMetadata(record(template.metadata)),
  }, canonicalJsonCompatibleV1Policy);
}

function commonMetadata(value: Readonly<Record<string, unknown>>): Record<string, unknown> {
  return {
    ...Object.fromEntries(Object.entries(value)
      .filter(([key]) => !['name', 'namespace', 'labels', 'annotations'].includes(key))),
    labels: Object.fromEntries(Object.entries(record(value.labels))
      .filter(([key]) => !['app.kubernetes.io/name', 'app.kubernetes.io/component', 'archimancy.com/graph'].includes(key))),
    annotations: Object.fromEntries(Object.entries(record(value.annotations))
      .filter(([key]) => !['archimancy.com/digest', 'archimancy.com/include-when'].includes(key))),
  };
}

function needsDedicatedResources(
  artifact: GeneratedApplicationReactiveArtifact,
  deployment: GeneratedApplicationReactiveResource,
): boolean {
  if (artifact.resources.some(resource =>
    !['Deployment', 'NetworkPolicy', 'PodDisruptionBudget'].includes(resource.kind))) return true;
  const deploymentMetadata = canonicalJsonV1String(commonMetadata(deployment.metadata), canonicalJsonCompatibleV1Policy);
  if (artifact.resources.some(resource => resource !== deployment
    && (resource.metadata.namespace !== deployment.metadata.namespace
      || canonicalJsonV1String(commonMetadata(resource.metadata), canonicalJsonCompatibleV1Policy) !== deploymentMetadata))) return true;
  const policies = artifact.resources.filter(resource => resource.kind === 'NetworkPolicy');
  if (policies.length !== 1 || !policies[0]) return true;
  const pod = record(record(record(deployment.spec).template).spec);
  if (['hostNetwork', 'hostPID', 'hostIPC', 'shareProcessNamespace']
    .some(key => pod[key] !== undefined && pod[key] !== false)) return true;
  if (['initContainers', 'ephemeralContainers'].some(key => pod[key] !== undefined)) return true;
  const containers = Array.isArray(pod.containers) ? pod.containers : [];
  // An ordinary sidecar belongs to the original Pod, not a new handler pool.
  // Preserve its full resource set.
  if (containers.length !== 1) return true;
  const ports = record(containers[0]).ports;
  const portSettings = Array.isArray(ports) && ports.length === 1 ? record(ports[0]) : {};
  const port = portSettings.containerPort;
  if (typeof port !== 'number' || !Number.isInteger(port)
    || Object.keys(portSettings).some(key => !['name', 'containerPort', 'protocol'].includes(key))
    || (portSettings.protocol !== undefined && portSettings.protocol !== 'TCP')) return true;
  const container = record(containers[0]);
  if ((container.startupProbe !== undefined && !poolableHealthProbe(container.startupProbe, portSettings.name, port))
    || !poolableHealthProbe(container.readinessProbe, portSettings.name, port)
    || !poolableHealthProbe(container.livenessProbe, portSettings.name, port)) return true;
  const policy = Object.fromEntries(Object.entries(record(policies[0].spec))
    .filter(([key]) => key !== 'podSelector'));
  // Only the existing per-worker health ingress can be safely rewritten to
  // assigned per-container health ports. Keep any other networking dedicated.
  return canonicalJsonV1String(policy, canonicalJsonCompatibleV1Policy)
    !== canonicalJsonV1String({
      policyTypes: ['Ingress'], ingress: [{ ports: [{ protocol: 'TCP', port }] }],
    }, canonicalJsonCompatibleV1Policy);
}

function poolableHealthProbe(value: unknown, portName: unknown, portNumber: number): boolean {
  const probe = record(value);
  if (['exec', 'tcpSocket', 'grpc'].some(key => key in probe)) return false;
  const http = record(probe.httpGet);
  return (http.port === portNumber || (typeof portName === 'string' && http.port === portName))
    && (http.scheme === undefined || http.scheme === 'HTTP')
    && http.host === undefined;
}

function record(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value)) : {};
}

function compare(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
