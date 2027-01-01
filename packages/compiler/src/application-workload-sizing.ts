// typecast-file-boundary: Kubernetes manifests, metrics-server payloads, and sizing files cross JSON boundaries and are validated structurally before projection.
import type { LabelSelector } from '@archimancy/core';
import {
  type ApplicationDeploymentPosture,
  type ApplicationEksProductResilienceBinding,
  kubernetesLabelSelectorMatchesLabels,
  kubernetesLabelSelectorsOverlapForWorkloads,
  parseKubernetesLabelSelector,
} from '@archimancy/deployment-contract';
import {
  parseMemoryQuantityBytes,
  isRivetEnvoyHostEnvironment,
  withNodeHeapCeiling,
  withRivetSqliteMemoryBudgets,
} from './application-workload-resources.js';

export const APPLICATION_WORKLOAD_SIZING_API_VERSION = 'archimancy.workloadSizing/v1alpha1' as const;
export const DEFAULT_APPLICATION_WORKLOAD_SIZING_FILE = 'archimancy.sizing.json';

export interface ApplicationWorkloadResourceQuantities {
  readonly cpu?: string;
  readonly memory?: string;
}

export interface ApplicationWorkloadSizingObserved {
  readonly source: 'metrics-server' | 'vpa-recommendation' | 'combined';
  readonly cpuMilli?: number;
  readonly memoryMiB?: number;
  readonly sampledAt?: string;
}

export interface ApplicationWorkloadSizingEntry {
  readonly requests?: ApplicationWorkloadResourceQuantities;
  readonly limits?: ApplicationWorkloadResourceQuantities;
  readonly observed?: ApplicationWorkloadSizingObserved;
}

export interface ApplicationWorkloadSizingFile {
  readonly apiVersion: typeof APPLICATION_WORKLOAD_SIZING_API_VERSION;
  readonly namespace?: string;
  readonly generatedAt: string;
  readonly source: 'metrics-server' | 'vpa-recommendation' | 'combined';
  readonly workloads: Readonly<Record<string, ApplicationWorkloadSizingEntry>>;
}

export interface PodMetricsContainerSample {
  readonly name: string;
  readonly usage: {
    readonly cpu: string;
    readonly memory: string;
  };
}

export interface PodMetricsItem {
  readonly metadata: {
    readonly name: string;
    readonly namespace?: string;
    readonly labels?: Readonly<Record<string, string>>;
  };
  readonly timestamp?: string;
  readonly containers: readonly PodMetricsContainerSample[];
}

export interface PodMetricsList {
  readonly kind?: 'PodMetricsList';
  readonly items: readonly PodMetricsItem[];
}

export interface VerticalPodAutoscalerRecommendationItem {
  readonly apiVersion?: string;
  readonly kind?: 'VerticalPodAutoscaler';
  readonly metadata: {
    readonly name: string;
    readonly namespace?: string;
  };
  readonly spec: {
    readonly targetRef: {
      readonly kind: string;
      readonly name: string;
    };
    readonly updatePolicy?: {
      readonly updateMode?: string;
    };
  };
  readonly status?: {
    readonly recommendation?: {
      readonly containerRecommendations?: readonly {
        readonly containerName: string;
        readonly target?: { readonly cpu?: string; readonly memory?: string };
        readonly upperBound?: { readonly cpu?: string; readonly memory?: string };
      }[];
    };
  };
}

export interface VerticalPodAutoscalerList {
  readonly items: readonly VerticalPodAutoscalerRecommendationItem[];
}

const KUBERNETES_NAME_PATTERN = /^[a-z0-9](?:[-a-z0-9]*[a-z0-9])?$/u;
const RESOURCE_QUANTITY_PATTERN = /^[+]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+|[numkKMGTP]i?)?$/u;

/** Parses a Kubernetes CPU quantity into integer millicores (rounded up to at least 1m for positive values). */
export function parseCpuQuantityMilli(quantity: string): number {
  const trimmed = quantity.trim();
  const nano = /^(\d+(?:\.\d+)?)n$/u.exec(trimmed);
  if (nano) return Math.ceil(Number(nano[1]) / 1_000_000);
  const micro = /^(\d+(?:\.\d+)?)u$/u.exec(trimmed);
  if (micro) return Math.ceil(Number(micro[1]) / 1_000);
  const milli = /^(\d+(?:\.\d+)?)m$/u.exec(trimmed);
  if (milli) return Math.ceil(Number(milli[1]));
  const cores = /^(\d+(?:\.\d+)?)$/u.exec(trimmed);
  if (cores) return Math.ceil(Number(cores[1]) * 1_000);
  throw new Error(`Unsupported CPU quantity ${JSON.stringify(quantity)}; use millicores (e.g. 25m) or cores (e.g. 1).`);
}

export function formatCpuMilli(milli: number): string {
  const normalized = Math.max(1, Math.ceil(milli));
  if (normalized % 1000 === 0) return String(normalized / 1000);
  return `${normalized}m`;
}

function roundUpStep(value: number, step: number): number {
  return Math.ceil(value / step) * step;
}

/**
 * Generates a recommendation-only VerticalPodAutoscaler manifest (`updateMode: "Off"`).
 * Archimancy never enables VPA Auto/Recreate/Initial eviction modes.
 */
export function recommendationOnlyVerticalPodAutoscaler(input: {
  readonly name: string;
  readonly namespace: string;
  readonly targetDeployment: string;
}): Readonly<Record<string, unknown>> {
  if (!KUBERNETES_NAME_PATTERN.test(input.name)) {
    throw new Error(`VPA name ${JSON.stringify(input.name)} must be a valid Kubernetes DNS label.`);
  }
  if (!KUBERNETES_NAME_PATTERN.test(input.namespace)) {
    throw new Error(`VPA namespace ${JSON.stringify(input.namespace)} must be a valid Kubernetes DNS label.`);
  }
  if (!KUBERNETES_NAME_PATTERN.test(input.targetDeployment)) {
    throw new Error(`VPA targetDeployment ${JSON.stringify(input.targetDeployment)} must be a valid Kubernetes DNS label.`);
  }
  return {
    apiVersion: 'autoscaling.k8s.io/v1',
    kind: 'VerticalPodAutoscaler',
    metadata: {
      name: input.name,
      namespace: input.namespace,
      labels: {
        'app.kubernetes.io/managed-by': 'archimancy',
        'archimancy.com/sizing-mode': 'recommendation-only',
      },
    },
    spec: {
      targetRef: {
        apiVersion: 'apps/v1',
        kind: 'Deployment',
        name: input.targetDeployment,
      },
      updatePolicy: {
        updateMode: 'Off',
      },
    },
  };
}

/**
 * Enforces that a VerticalPodAutoscaler uses recommendation-only mode (`updateMode: "Off"`).
 * Auto/Recreate/Initial eviction modes are refused fail-closed.
 */
export function assertRecommendationOnlyVpa(vpa: VerticalPodAutoscalerRecommendationItem): void {
  const mode = vpa.spec?.updatePolicy?.updateMode ?? 'Auto';
  if (mode !== 'Off') {
    throw new Error(
      `VPA_UPDATE_MODE_FORBIDDEN: VerticalPodAutoscaler ${vpa.metadata?.name ?? '<unnamed>'} uses updateMode ${JSON.stringify(mode)}; Archimancy only permits recommendation-only updateMode "Off".`,
    );
  }
}

function inferWorkloadNameFromPod(item: PodMetricsItem): string {
  const labeled = item.metadata.labels?.['app.kubernetes.io/name'];
  if (labeled && KUBERNETES_NAME_PATTERN.test(labeled)) return labeled;
  // Standard Deployment pod name: <deployment>-<replicaset-hash>-<pod-hash>
  const deploymentMatch = /^(.+)-[a-f0-9]{8,10}-[a-z0-9]{5}$/u.exec(item.metadata.name);
  if (deploymentMatch?.[1]) return deploymentMatch[1];
  // StatefulSet pod name: <statefulset>-<ordinal>
  const statefulMatch = /^(.+)-\d+$/u.exec(item.metadata.name);
  if (statefulMatch?.[1]) return statefulMatch[1];
  return item.metadata.name;
}

/**
 * Derives a reviewable, committable workload sizing file from live `metrics-server`
 * samples and/or recommendation-only VPA (`updateMode: "Off"`) recommendations.
 */
export function computeWorkloadSizingFromMetrics(input: {
  readonly namespace?: string;
  readonly podMetrics?: PodMetricsList;
  readonly vpaList?: VerticalPodAutoscalerList;
  readonly generatedAt?: string;
}): ApplicationWorkloadSizingFile {
  const generatedAt = input.generatedAt ?? new Date().toISOString();
  const hasMetrics = (input.podMetrics?.items.length ?? 0) > 0;
  const hasVpa = (input.vpaList?.items.length ?? 0) > 0;
  const source: ApplicationWorkloadSizingFile['source'] = hasMetrics && hasVpa
    ? 'combined'
    : hasVpa
      ? 'vpa-recommendation'
      : 'metrics-server';

  interface AggregatedSample {
    cpuMilli: number;
    memoryMiB: number;
    vpaTargetCpuMilli?: number;
    vpaTargetMemoryMiB?: number;
    vpaUpperCpuMilli?: number;
    vpaUpperMemoryMiB?: number;
    hasMetrics: boolean;
    hasVpa: boolean;
    sampledAt?: string;
  }

  const samples = new Map<string, AggregatedSample>();
  const ensure = (workload: string): AggregatedSample => {
    const existing = samples.get(workload);
    if (existing) return existing;
    const created: AggregatedSample = { cpuMilli: 0, memoryMiB: 0, hasMetrics: false, hasVpa: false };
    samples.set(workload, created);
    return created;
  };

  for (const pod of input.podMetrics?.items ?? []) {
    const workload = inferWorkloadNameFromPod(pod);
    const entry = ensure(workload);
    let podCpuMilli = 0;
    let podMemoryBytes = 0;
    for (const container of pod.containers) {
      podCpuMilli += parseCpuQuantityMilli(container.usage.cpu);
      podMemoryBytes += parseMemoryQuantityBytes(container.usage.memory);
    }
    const podMemoryMiB = Math.ceil(podMemoryBytes / (1024 ** 2));
    entry.cpuMilli = Math.max(entry.cpuMilli, podCpuMilli);
    entry.memoryMiB = Math.max(entry.memoryMiB, podMemoryMiB);
    entry.hasMetrics = true;
    if (pod.timestamp) entry.sampledAt = pod.timestamp;
  }

  for (const vpa of input.vpaList?.items ?? []) {
    assertRecommendationOnlyVpa(vpa);
    const workload = vpa.spec.targetRef.name;
    const entry = ensure(workload);
    const recommendations = vpa.status?.recommendation?.containerRecommendations ?? [];
    if (recommendations.length === 0) continue;
    let targetCpuMilli = 0;
    let targetMemoryBytes = 0;
    let upperCpuMilli = 0;
    let upperMemoryBytes = 0;
    for (const rec of recommendations) {
      if (rec.target?.cpu) targetCpuMilli += parseCpuQuantityMilli(rec.target.cpu);
      if (rec.target?.memory) targetMemoryBytes += parseMemoryQuantityBytes(rec.target.memory);
      if (rec.upperBound?.cpu) upperCpuMilli += parseCpuQuantityMilli(rec.upperBound.cpu);
      if (rec.upperBound?.memory) upperMemoryBytes += parseMemoryQuantityBytes(rec.upperBound.memory);
    }
    if (targetCpuMilli > 0) entry.vpaTargetCpuMilli = Math.max(entry.vpaTargetCpuMilli ?? 0, targetCpuMilli);
    if (targetMemoryBytes > 0) entry.vpaTargetMemoryMiB = Math.max(entry.vpaTargetMemoryMiB ?? 0, Math.ceil(targetMemoryBytes / (1024 ** 2)));
    if (upperCpuMilli > 0) entry.vpaUpperCpuMilli = Math.max(entry.vpaUpperCpuMilli ?? 0, upperCpuMilli);
    if (upperMemoryBytes > 0) entry.vpaUpperMemoryMiB = Math.max(entry.vpaUpperMemoryMiB ?? 0, Math.ceil(upperMemoryBytes / (1024 ** 2)));
    entry.hasVpa = true;
  }

  const workloads: Record<string, ApplicationWorkloadSizingEntry> = {};
  for (const workload of [...samples.keys()].sort((left, right) => left.localeCompare(right))) {
    const sample = samples.get(workload)!;
    const observedCpuRequest = sample.hasMetrics ? Math.max(10, roundUpStep(sample.cpuMilli * 1.5, 5)) : 0;
    const vpaCpuRequest = sample.vpaTargetCpuMilli !== undefined ? Math.max(10, roundUpStep(sample.vpaTargetCpuMilli, 5)) : 0;
    const requestCpuMilli = Math.max(10, observedCpuRequest, vpaCpuRequest);
    const limitCpuMilli = Math.max(
      250,
      roundUpStep(Math.max(requestCpuMilli * 4, sample.vpaUpperCpuMilli ?? 0), 50),
    );

    const observedMemoryRequest = sample.hasMetrics ? Math.max(64, roundUpStep(sample.memoryMiB * 1.25, 32)) : 0;
    const vpaMemoryRequest = sample.vpaTargetMemoryMiB !== undefined ? Math.max(64, roundUpStep(sample.vpaTargetMemoryMiB, 32)) : 0;
    const requestMemoryMiB = Math.max(64, observedMemoryRequest, vpaMemoryRequest);
    const limitMemoryMiB = Math.max(
      128,
      roundUpStep(Math.max(requestMemoryMiB * 2, sample.vpaUpperMemoryMiB ?? 0), 32),
    );

    const entrySource: ApplicationWorkloadSizingObserved['source'] = sample.hasMetrics && sample.hasVpa
      ? 'combined'
      : sample.hasVpa
        ? 'vpa-recommendation'
        : 'metrics-server';

    workloads[workload] = {
      requests: {
        cpu: formatCpuMilli(requestCpuMilli),
        memory: `${requestMemoryMiB}Mi`,
      },
      limits: {
        cpu: formatCpuMilli(limitCpuMilli),
        memory: `${limitMemoryMiB}Mi`,
      },
      observed: {
        source: entrySource,
        ...(sample.hasMetrics ? { cpuMilli: sample.cpuMilli, memoryMiB: sample.memoryMiB } : {}),
        ...(sample.sampledAt ? { sampledAt: sample.sampledAt } : {}),
      },
    };
  }

  return {
    apiVersion: APPLICATION_WORKLOAD_SIZING_API_VERSION,
    ...(input.namespace ? { namespace: input.namespace } : {}),
    generatedAt,
    source,
    workloads,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function validateQuantities(value: unknown, path: string): ApplicationWorkloadResourceQuantities | undefined {
  if (value === undefined) return undefined;
  if (!isRecord(value)) throw new Error(`Invalid sizing file: ${path} must be an object.`);
  const result: { cpu?: string; memory?: string } = {};
  if (value.cpu !== undefined) {
    if (typeof value.cpu !== 'string' || !RESOURCE_QUANTITY_PATTERN.test(value.cpu.trim())) {
      throw new Error(`Invalid sizing file: ${path}.cpu must be a Kubernetes resource quantity.`);
    }
    result.cpu = value.cpu.trim();
  }
  if (value.memory !== undefined) {
    if (typeof value.memory !== 'string' || !RESOURCE_QUANTITY_PATTERN.test(value.memory.trim())) {
      throw new Error(`Invalid sizing file: ${path}.memory must be a Kubernetes resource quantity.`);
    }
    result.memory = value.memory.trim();
  }
  return result;
}

/** Validates and parses a committed `archimancy.sizing.json` workload sizing document. */
export function parseApplicationWorkloadSizingFile(serialized: string): ApplicationWorkloadSizingFile {
  let raw: unknown;
  try {
    raw = JSON.parse(serialized);
  } catch (cause) {
    throw new Error(`Invalid sizing file JSON: ${cause instanceof Error ? cause.message : String(cause)}`);
  }
  if (!isRecord(raw) || raw.apiVersion !== APPLICATION_WORKLOAD_SIZING_API_VERSION) {
    throw new Error(`Invalid sizing file: apiVersion must be ${APPLICATION_WORKLOAD_SIZING_API_VERSION}.`);
  }
  if (typeof raw.generatedAt !== 'string' || !raw.generatedAt.trim()) {
    throw new Error('Invalid sizing file: generatedAt must be an ISO-8601 timestamp string.');
  }
  if (raw.source !== 'metrics-server' && raw.source !== 'vpa-recommendation' && raw.source !== 'combined') {
    throw new Error('Invalid sizing file: source must be metrics-server, vpa-recommendation, or combined.');
  }
  if (!isRecord(raw.workloads)) {
    throw new Error('Invalid sizing file: workloads must be an object keyed by workload Deployment name.');
  }
  const workloads: Record<string, ApplicationWorkloadSizingEntry> = {};
  for (const [name, entry] of Object.entries(raw.workloads)) {
    if (!KUBERNETES_NAME_PATTERN.test(name)) {
      throw new Error(`Invalid sizing file: workload key ${JSON.stringify(name)} must be a Kubernetes DNS label.`);
    }
    if (!isRecord(entry)) {
      throw new Error(`Invalid sizing file: workloads.${name} must be an object.`);
    }
    const requests = validateQuantities(entry.requests, `workloads.${name}.requests`);
    const limits = validateQuantities(entry.limits, `workloads.${name}.limits`);
    workloads[name] = {
      ...(requests ? { requests } : {}),
      ...(limits ? { limits } : {}),
      ...(isRecord(entry.observed) ? { observed: entry.observed as unknown as ApplicationWorkloadSizingObserved } : {}),
    };
  }
  return {
    apiVersion: APPLICATION_WORKLOAD_SIZING_API_VERSION,
    ...(typeof raw.namespace === 'string' ? { namespace: raw.namespace } : {}),
    generatedAt: raw.generatedAt,
    source: raw.source,
    workloads,
  };
}

function replaceOrSetNodeHeapCeiling(
  environment: readonly Readonly<Record<string, unknown>>[],
  memoryLimit: string,
): readonly Readonly<Record<string, unknown>>[] {
  // Strip any previously computed --max-old-space-size so the heap ceiling
  // recomputes from the updated container memory limit (with Rivet SQLite
  // headroom when the container hosts a RivetKit envoy).
  const stripped = environment.map((entry) => {
    if (entry.name !== 'NODE_OPTIONS' || typeof entry.value !== 'string') return entry;
    const cleaned = entry.value.replace(/(?:^|\s)--max-old-space-size(?:=|\s+)\d+/gu, '').trim();
    return { ...entry, value: cleaned };
  });
  return isRivetEnvoyHostEnvironment(stripped)
    ? withRivetSqliteMemoryBudgets(stripped, { limits: { memory: memoryLimit } })
    : withNodeHeapCeiling(stripped, { limits: { memory: memoryLimit } });
}

/**
 * Applies reviewed sizing overrides from a committed `archimancy.sizing.json` file
 * to generated Deployment resources, updating container requests/limits and keeping
 * `NODE_OPTIONS --max-old-space-size` synchronized with the updated memory limit.
 */
export function applyApplicationWorkloadSizing<TResource extends { readonly kind?: string; readonly metadata?: unknown; readonly spec?: unknown }>(
  resources: readonly TResource[],
  sizing: ApplicationWorkloadSizingFile,
): TResource[] {
  return resources.map((resource) => {
    if (resource.kind !== 'Deployment' || !isRecord(resource.metadata) || !isRecord(resource.spec)) return resource;
    const name = typeof resource.metadata.name === 'string' ? resource.metadata.name : undefined;
    if (!name) return resource;
    const entry = sizing.workloads[name];
    if (!entry || (!entry.requests && !entry.limits)) return resource;
    const template = isRecord(resource.spec.template) ? resource.spec.template : undefined;
    const podSpec = template && isRecord(template.spec) ? template.spec : undefined;
    if (!template || !podSpec || !Array.isArray(podSpec.containers)) return resource;

    const updatedContainers = podSpec.containers.map((container, index) => {
      if (index !== 0 || !isRecord(container)) return container;
      const existingResources = isRecord(container.resources) ? container.resources : {};
      const existingRequests = isRecord(existingResources.requests) ? existingResources.requests : {};
      const existingLimits = isRecord(existingResources.limits) ? existingResources.limits : {};
      const requests: Record<string, unknown> = { ...existingRequests, ...(entry.requests ?? {}) };
      const limits: Record<string, unknown> = { ...existingLimits, ...(entry.limits ?? {}) };
      if (typeof requests.memory === 'string' && typeof limits.memory === 'string'
        && parseMemoryQuantityBytes(requests.memory) > parseMemoryQuantityBytes(limits.memory)) {
        requests.memory = limits.memory;
      }
      const existingEnv = Array.isArray(container.env)
        ? container.env.filter((item): item is Readonly<Record<string, unknown>> => isRecord(item))
        : undefined;
      const updatedEnv = existingEnv && typeof limits.memory === 'string'
        ? replaceOrSetNodeHeapCeiling(existingEnv, limits.memory)
        : container.env;
      return {
        ...container,
        resources: { ...existingResources, requests, limits },
        ...(updatedEnv !== undefined ? { env: updatedEnv } : {}),
      };
    });

    return {
      ...resource,
      spec: {
        ...resource.spec,
        template: {
          ...template,
          spec: {
            ...podSpec,
            containers: updatedContainers,
          },
        },
      },
    };
  });
}

/**
 * Validates that every declared PodDisruptionBudget selector matches at least
 * one emitted Deployment across the full compiled application (all artifact
 * groups combined) and does not overlap another declared or compiler-emitted
 * PodDisruptionBudget selector. Throws `PRODUCT_RESILIENCE_INVALID` when any
 * PDB would select zero pods, or `PRODUCT_RESILIENCE_DUPLICATE_PDB` when two
 * PDBs would select the same pod.
 */
export function validateApplicationPodDisruptionBudgetSelectors<TResource extends { readonly kind?: string; readonly metadata?: unknown; readonly spec?: unknown }>(
  resources: readonly TResource[],
  resilience: ApplicationEksProductResilienceBinding | undefined,
): void {
  const podDisruptionBudgets = resilience?.podDisruptionBudgets ?? [];
  if (podDisruptionBudgets.length === 0) return;
  const deploymentPodLabels = resources
    .filter((resource) => resource.kind === 'Deployment' && isRecord(resource.spec))
    .map((resource) => {
      const spec = resource.spec as Record<string, unknown>;
      const template = isRecord(spec.template) ? spec.template : undefined;
      const templateMeta = template && isRecord(template.metadata) ? template.metadata : undefined;
      return templateMeta && isRecord(templateMeta.labels) ? templateMeta.labels : undefined;
    })
    .filter((labels): labels is Record<string, unknown> => labels !== undefined);
  const compiledPdbs = resources
    .filter((resource) => resource.kind === 'PodDisruptionBudget' && isRecord(resource.spec))
    .flatMap((resource) => {
      const spec = resource.spec as Record<string, unknown>;
      const selector = parseKubernetesLabelSelector(spec.selector);
      if (!selector) return [];
      const meta = isRecord(resource.metadata) ? resource.metadata : undefined;
      return [{
        name: typeof meta?.name === 'string' ? meta.name : 'unknown',
        selector,
      }];
    });
  const declaredSelectors: { readonly workload: string; readonly selectorLabels: Readonly<Record<string, string>>; readonly selector: LabelSelector }[] = [];
  for (const pdb of podDisruptionBudgets) {
    const selectorLabels = pdb.selectorLabels ?? { 'app.kubernetes.io/name': pdb.workload };
    const selector: LabelSelector = { matchLabels: selectorLabels };
    const matchesAnyDeployment = deploymentPodLabels.some((podLabels) => kubernetesLabelSelectorMatchesLabels(selector, podLabels));
    if (!matchesAnyDeployment) {
      throw new Error(
        `PRODUCT_RESILIENCE_INVALID: PodDisruptionBudget for workload "${pdb.workload}" selector ${JSON.stringify(selectorLabels)} matches no emitted Deployment.`,
      );
    }
    for (const previous of declaredSelectors) {
      if (kubernetesLabelSelectorsOverlapForWorkloads(selector, previous.selector, deploymentPodLabels)) {
        throw new Error(
          `PRODUCT_RESILIENCE_DUPLICATE_PDB: PodDisruptionBudget for workload "${pdb.workload}" selector ${JSON.stringify(selectorLabels)} overlaps declared entry "${previous.workload}" selector ${JSON.stringify(previous.selectorLabels)}.`,
        );
      }
    }
    for (const compiledPdb of compiledPdbs) {
      if (kubernetesLabelSelectorsOverlapForWorkloads(selector, compiledPdb.selector, deploymentPodLabels)) {
        const displaySelector = compiledPdb.selector.matchExpressions ? compiledPdb.selector : (compiledPdb.selector.matchLabels ?? {});
        throw new Error(
          `PRODUCT_RESILIENCE_DUPLICATE_PDB: PodDisruptionBudget for workload "${pdb.workload}" selector ${JSON.stringify(selectorLabels)} overlaps compiler-emitted PodDisruptionBudget "${compiledPdb.name}" selector ${JSON.stringify(displaySelector)}.`,
        );
      }
    }
    declaredSelectors.push({ workload: pdb.workload, selectorLabels, selector });
  }
}

/**
 * Applies profile-driven posture defaults onto generated Kubernetes manifests:
 * - Merges `statelessPlacement.nodeSelector` (when explicitly hard-pinned) or
 *   `statelessPlacement.preferredAvailabilityZone` (soft `preferredDuringSchedulingIgnoredDuringExecution`
 *   in `cost` posture) onto every generated Deployment without overwriting explicit workload pins.
 * - Applies `resilience.preferStable.workloads` toleration, preferred nodeAffinity,
 *   and hostname topology spread constraints onto matching Deployments while removing
 *   inherited `karpenter.sh/capacity-type` spread constraints (EKS Managed NodeGroup
 *   stable nodes do not carry that label).
 * - Adjusts generated KEDA `ScaledObject` `minReplicaCount` according to posture
 *   (`0` allowed for scale-to-zero in `cost`; `>= 1` in `availability`).
 *
 * Whole-application PodDisruptionBudget selector validation is performed once
 * across all emitted artifact groups via `validateApplicationPodDisruptionBudgetSelectors`.
 */
export function applyApplicationPostureToResources<TResource extends { readonly apiVersion?: string; readonly kind?: string; readonly metadata?: unknown; readonly spec?: unknown }>(
  resources: readonly TResource[],
  options: {
    readonly posture?: ApplicationDeploymentPosture;
    readonly statelessPlacement?: {
      readonly nodeSelector?: Readonly<Record<string, string>>;
      readonly preferredAvailabilityZone?: string;
    };
    readonly resilience?: ApplicationEksProductResilienceBinding;
  },
): TResource[] {
  const placementSelector = options.statelessPlacement?.nodeSelector;
  const preferredZone = options.statelessPlacement?.preferredAvailabilityZone;
  const posture = options.posture;
  const preferStable = options.resilience?.preferStable;
  const preferStableWorkloads = preferStable?.workloads?.length
    ? new Set(preferStable.workloads)
    : undefined;
  if (!placementSelector && !preferredZone && !posture && !preferStableWorkloads) return [...resources];

  return resources.map((resource) => {
    const metadata = isRecord(resource.metadata) ? resource.metadata : undefined;
    const labels = metadata && isRecord(metadata.labels) ? metadata.labels : undefined;
    const matchesPreferStable = Boolean(
      preferStableWorkloads
      && (
        (typeof metadata?.name === 'string' && preferStableWorkloads.has(metadata.name))
        || (typeof labels?.['app.kubernetes.io/name'] === 'string' && preferStableWorkloads.has(labels['app.kubernetes.io/name']))
        || (typeof labels?.['archimancy.com/workload'] === 'string' && preferStableWorkloads.has(labels['archimancy.com/workload']))
      ),
    );
    if (
      resource.kind === 'Deployment'
      && ((placementSelector && Object.keys(placementSelector).length > 0) || Boolean(preferredZone) || matchesPreferStable)
      && isRecord(resource.spec)
    ) {
      const template = isRecord(resource.spec.template) ? resource.spec.template : undefined;
      const podSpec = template && isRecord(template.spec) ? template.spec : undefined;
      if (!template || !podSpec) return resource;
      const existingSelector = isRecord(podSpec.nodeSelector) ? podSpec.nodeSelector : {};
      const mergedSelector = placementSelector && Object.keys(placementSelector).length > 0
        ? { ...placementSelector, ...existingSelector }
        : existingSelector;
      const hasHardZone = typeof mergedSelector['topology.kubernetes.io/zone'] === 'string'
        && mergedSelector['topology.kubernetes.io/zone'].length > 0;
      const existingAffinity = isRecord(podSpec.affinity) ? podSpec.affinity : {};
      const existingNodeAffinity = isRecord(existingAffinity.nodeAffinity) ? existingAffinity.nodeAffinity : {};
      const existingPreferred = Array.isArray(existingNodeAffinity.preferredDuringSchedulingIgnoredDuringExecution)
        ? existingNodeAffinity.preferredDuringSchedulingIgnoredDuringExecution
        : [];
      const hasPreferredKey = (key: string) => existingPreferred.some((term) => {
        if (!isRecord(term) || !isRecord(term.preference)) return false;
        const expressions = Array.isArray(term.preference.matchExpressions) ? term.preference.matchExpressions : [];
        return expressions.some((expr) => isRecord(expr) && expr.key === key);
      });
      const addedPreferredTerms: unknown[] = [];
      if (preferredZone && !hasHardZone && !hasPreferredKey('topology.kubernetes.io/zone')) {
        addedPreferredTerms.push({
          weight: 100,
          preference: {
            matchExpressions: [
              { key: 'topology.kubernetes.io/zone', operator: 'In', values: [preferredZone] },
            ],
          },
        });
      }
      if (
        matchesPreferStable
        && preferStable
        && !Object.hasOwn(mergedSelector, preferStable.nodeAffinity.key)
        && !hasPreferredKey(preferStable.nodeAffinity.key)
      ) {
        addedPreferredTerms.push({
          weight: preferStable.nodeAffinity.weight,
          preference: {
            matchExpressions: [
              { key: preferStable.nodeAffinity.key, operator: 'In', values: [preferStable.nodeAffinity.value] },
            ],
          },
        });
      }
      const nextAffinity = addedPreferredTerms.length > 0
        ? {
            ...existingAffinity,
            nodeAffinity: {
              ...existingNodeAffinity,
              preferredDuringSchedulingIgnoredDuringExecution: [
                ...existingPreferred,
                ...addedPreferredTerms,
              ],
            },
          }
        : undefined;
      const existingTolerations = Array.isArray(podSpec.tolerations) ? podSpec.tolerations : [];
      const stableToleration = matchesPreferStable ? preferStable?.toleration : undefined;
      const alreadyHasStableToleration = stableToleration !== undefined && existingTolerations.some((entry) =>
        isRecord(entry)
        && entry.key === stableToleration.key
        && entry.operator === stableToleration.operator
        && entry.value === stableToleration.value
        && entry.effect === stableToleration.effect);
      const nextTolerations = stableToleration && !alreadyHasStableToleration
        ? [...existingTolerations, { ...stableToleration }]
        : undefined;
      const existingSpread = Array.isArray(podSpec.topologySpreadConstraints) ? podSpec.topologySpreadConstraints : [];
      const filteredSpread = matchesPreferStable
        ? existingSpread.filter((existing) => !isRecord(existing) || existing.topologyKey !== 'karpenter.sh/capacity-type')
        : existingSpread;
      const removedSpread = filteredSpread.length !== existingSpread.length;
      const selectorObj = isRecord(resource.spec.selector) && isRecord(resource.spec.selector.matchLabels)
        ? resource.spec.selector.matchLabels
        : (isRecord(template.metadata) && isRecord(template.metadata.labels) ? template.metadata.labels : undefined);
      const addedSpread = matchesPreferStable && preferStable && selectorObj && Object.keys(selectorObj).length > 0
        ? preferStable.topologySpreadConstraints
            .filter((constraint) => !filteredSpread.some((existing) => isRecord(existing) && existing.topologyKey === constraint.topologyKey))
            .map((constraint) => ({
              ...constraint,
              labelSelector: { matchLabels: { ...selectorObj } },
            }))
        : [];
      const mergedSpread = [...filteredSpread, ...addedSpread];
      const nextPodSpec: Record<string, unknown> = {
        ...podSpec,
        ...(Object.keys(mergedSelector).length > 0 ? { nodeSelector: mergedSelector } : {}),
        ...(nextAffinity ? { affinity: nextAffinity } : {}),
        ...(nextTolerations ? { tolerations: nextTolerations } : {}),
      };
      if (removedSpread || addedSpread.length > 0) {
        if (mergedSpread.length > 0) {
          nextPodSpec.topologySpreadConstraints = mergedSpread;
        } else {
          delete nextPodSpec.topologySpreadConstraints;
        }
      }
      return {
        ...resource,
        spec: {
          ...resource.spec,
          template: {
            ...template,
            spec: nextPodSpec,
          },
        },
      };
    }

    if (resource.apiVersion === 'keda.sh/v1alpha1' && resource.kind === 'ScaledObject' && posture && isRecord(resource.spec)) {
      const currentMin = typeof resource.spec.minReplicaCount === 'number' ? resource.spec.minReplicaCount : 1;
      const nextMin = posture === 'availability'
        ? Math.max(1, currentMin)
        : currentMin;
      if (nextMin === resource.spec.minReplicaCount) return resource;
      return {
        ...resource,
        spec: {
          ...resource.spec,
          minReplicaCount: nextMin,
        },
      };
    }

    return resource;
  });
}
