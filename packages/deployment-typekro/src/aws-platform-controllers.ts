import { type } from 'arktype';
import { kubernetesComposition } from 'typekro';
import { externalSecretsHelmRelease, externalSecretsHelmRepository, mapExternalSecretsConfigToHelmValues } from 'typekro/external-secrets';
import { FLUX_RELEASE_VERSIONS, type FluxRelease, loadFluxRelease, makeFluxInstall } from 'typekro/flux';
import { helmRelease, helmReleaseConditionSummary, helmRepository } from 'typekro/helm';
import {
  assertPinnedAmiAlias,
  ec2NodeClass,
  KARPENTER_AWS_GROUP,
  KARPENTER_DEFAULT_TOLERATIONS,
  KARPENTER_DISCOVERY_TAG,
  KARPENTER_LABELS,
  karpenterControllerResources,
  karpenterReady,
  nodePool,
  SPOT_MIN_INSTANCE_TYPES,
} from 'typekro/karpenter';
import type { ApplicationTypeKroPlatformComposition, ApplicationTypeKroPlatformCompositionInput } from './aws-platform-compositions.js';
import { renderPlatformComposition } from './aws-platform-render.js';

const fluxNamespace = 'flux-system';
const toleration = type({ key: 'string', operator: "'Equal' | 'Exists'", 'value?': 'string', effect: "'NoSchedule' | 'PreferNoSchedule' | 'NoExecute'" });

const KarpenterKubeletOverrideSpec = type({
  'maxPods?': 'number.integer >= 1',
  'systemReserved?': 'Record<string, string>',
  'kubeReserved?': 'Record<string, string>',
  'evictionHard?': 'Record<string, string>',
  'evictionSoft?': 'Record<string, string>',
  'evictionSoftGracePeriod?': 'Record<string, string>',
  'evictionMaxPodGracePeriod?': 'number.integer >= 1',
  'imageGCHighThresholdPercent?': '1 <= number.integer <= 100',
  'imageGCLowThresholdPercent?': '1 <= number.integer <= 100',
  'registryPullQPS?': 'number.integer >= 1',
  'registryBurst?': 'number.integer >= 1',
});

const KarpenterSpotPoolSpec = type({
  name: 'string',
  namespace: 'string',
  'version?': 'string',
  clusterName: 'string',
  interruptionQueue: 'string',
  nodeRole: 'string',
  discoveryTag: 'string',
  zones: 'string[] > 0',
  stableTaintKey: 'string',
  amiAlias: 'string',
  'spotInstanceFamilies?': 'string[] > 0',
  'spotInstanceSizes?': 'string[] > 0',
  'spotMinMemoryMiB?': 'number.integer >= 0',
  'spotToSpotConsolidation?': 'boolean',
  'consolidationPolicy?': "'WhenEmptyOrUnderutilized' | 'WhenEmpty'",
  'consolidateAfter?': 'string',
  'rootVolumeSizeGiB?': 'number.integer >= 20',
  'kubelet?': KarpenterKubeletOverrideSpec,
  'spotCpuLimit?': 'string',
  'spotMemoryLimit?': 'string',
  'disableDefaultNodePool?': 'boolean',
  'capacityTypes?': "('spot' | 'on-demand')[] > 0",
  'replicas?': 'number.integer >= 1',
  'resources?': { 'requests?': 'Record<string, string>', 'limits?': 'Record<string, string>' },
});

const MetricsServerSpec = type({
  namespace: 'string',
  chartVersion: 'string',
  tolerations: toleration.array(),
  nodeSelector: 'Record<string, string>',
  'resources?': { 'requests?': 'Record<string, string>', 'limits?': 'Record<string, string>' },
});

const KarpenterPoolSpec = type({
  name: 'string',
  nodeClass: 'string',
  zones: 'string[] > 0',
  instanceFamilies: 'string[] > 0',
  instanceSizes: 'string[] > 0',
  'minInstanceTypes?': 'number.integer >= 1',
  'capacityTypes?': "('spot' | 'on-demand')[] > 0",
  cpuLimit: 'string',
  'memoryLimit?': 'string',
  'taint?': { key: 'string', 'value?': 'string', effect: "'NoSchedule' | 'PreferNoSchedule' | 'NoExecute'" },
  'consolidationPolicy?': "'WhenEmptyOrUnderutilized' | 'WhenEmpty'",
  consolidateAfter: 'string',
  'expireAfter?': 'string',
  'disruptionBudgetNodes?': 'string',
  'terminationGracePeriod?': 'string',
});

const ExternalSecretsSpec = type({
  namespace: 'string',
  serviceAccount: 'string',
  chartVersion: 'string',
  tolerations: toleration.array(),
  nodeSelector: 'Record<string, string>',
});

const FluxInstallSpec = type({
  namespace: 'string',
  version: 'string',
  'components?': 'string[] > 0',
  tolerations: toleration.array(),
  nodeSelector: 'Record<string, string>',
});

function parse<T>(schema: (value: unknown) => T | type.errors, value: unknown, id: string): T {
  const parsed = schema(value);
  if (parsed instanceof type.errors) throw new Error(`Platform composition ${id} spec is invalid: ${parsed.summary}`);
  return parsed;
}

const instanceName = (input: ApplicationTypeKroPlatformCompositionInput) => input.resourceId.replace(/[^a-z0-9-]+/gu, '-');

/**
 * TypeKro's spot pool (controller, pinned EC2NodeClass and spot NodePool),
 * called inside an outer composition. The cluster, queue and node role names
 * are artifact outputs that resolve at apply time; the nested call passes them
 * through to the controller values and the EC2NodeClass unchanged. The
 * controller tolerates the stable taint and runs on the stable nodes.
 */
// Default spot pool selects memory-optimized and general-purpose arm64 families
// (`r`/`m`, including `xlarge`) with an explicit >= 32 GiB RAM floor (`Gt 30000`
// MiB) so `r7g.xlarge`/`r8g.xlarge` (32 GiB, 4 vCPU) qualify while 16 GiB
// `m*.xlarge` / `c*.2xlarge` nodes are excluded to prevent memory-overcommit freezes.
const DEFAULT_PLATFORM_SPOT_INSTANCE_FAMILIES = ['r6g', 'r7g', 'r8g', 'm6g', 'm7g', 'm8g'] as const;
const DEFAULT_PLATFORM_SPOT_INSTANCE_SIZES = ['xlarge', '2xlarge', '4xlarge'] as const;
const DEFAULT_PLATFORM_SPOT_MIN_MEMORY_MIB = 30000;
const DEFAULT_PLATFORM_KARPENTER_CONSOLIDATION_POLICY = 'WhenEmpty' as const;
const DEFAULT_PLATFORM_KARPENTER_CONSOLIDATE_AFTER = '5m';
const DEFAULT_PLATFORM_KARPENTER_ROOT_VOLUME_SIZE_GIB = 40;

// Kubelet reservations, eviction thresholds, image GC thresholds, and pod cap
// applied on the platform EC2NodeClass so kubelet reclaims stale container images
// proactively and evicts workloads gracefully under memory pressure instead of
// letting disk pressure stall rollouts or Linux freeze the host with zero OOM recovery.
const DEFAULT_PLATFORM_KARPENTER_KUBELET = {
  maxPods: 40,
  systemReserved: { cpu: '200m', memory: '1Gi', 'ephemeral-storage': '1Gi' },
  kubeReserved: { cpu: '200m', memory: '1Gi', 'ephemeral-storage': '1Gi' },
  evictionHard: {
    'memory.available': '750Mi',
    'nodefs.available': '10%',
    'imagefs.available': '10%',
  },
  evictionSoft: {
    'memory.available': '1536Mi',
  },
  evictionSoftGracePeriod: {
    'memory.available': '30s',
  },
  evictionMaxPodGracePeriod: 60,
  imageGCHighThresholdPercent: 75,
  imageGCLowThresholdPercent: 60,
};

export const karpenterSpotPoolComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(KarpenterSpotPoolSpec, input.spec, input.resourceId);
    const capacityTypes = [...(spec.capacityTypes ?? ['spot', 'on-demand'])];
    const spotInstanceFamilies = [...(spec.spotInstanceFamilies ?? DEFAULT_PLATFORM_SPOT_INSTANCE_FAMILIES)];
    const spotInstanceSizes = [...(spec.spotInstanceSizes ?? DEFAULT_PLATFORM_SPOT_INSTANCE_SIZES)];
    const spotMinMemoryMiB = spec.spotMinMemoryMiB ?? DEFAULT_PLATFORM_SPOT_MIN_MEMORY_MIB;
    const spotToSpotConsolidation = spec.spotToSpotConsolidation ?? true;
    const consolidationPolicy = spec.consolidationPolicy ?? DEFAULT_PLATFORM_KARPENTER_CONSOLIDATION_POLICY;
    const consolidateAfter = spec.consolidateAfter ?? DEFAULT_PLATFORM_KARPENTER_CONSOLIDATE_AFTER;
    const rootVolumeSizeGiB = spec.rootVolumeSizeGiB ?? DEFAULT_PLATFORM_KARPENTER_ROOT_VOLUME_SIZE_GIB;
    const imageGCHighThresholdPercent = spec.kubelet?.imageGCHighThresholdPercent ?? DEFAULT_PLATFORM_KARPENTER_KUBELET.imageGCHighThresholdPercent;
    const imageGCLowThresholdPercent = spec.kubelet?.imageGCLowThresholdPercent ?? DEFAULT_PLATFORM_KARPENTER_KUBELET.imageGCLowThresholdPercent;
    if (imageGCLowThresholdPercent >= imageGCHighThresholdPercent) {
      throw new Error(
        `Platform composition ${input.resourceId} kubelet.imageGCLowThresholdPercent (${imageGCLowThresholdPercent}) must be less than imageGCHighThresholdPercent (${imageGCHighThresholdPercent}).`,
      );
    }
    const DEFAULT_KUBELET_REGISTRY_PULL_QPS = 5;
    const DEFAULT_KUBELET_REGISTRY_BURST = 10;
    const registryPullQPS = spec.kubelet?.registryPullQPS;
    const registryBurst = spec.kubelet?.registryBurst;
    if (registryPullQPS !== undefined || registryBurst !== undefined) {
      const effectiveQPS = registryPullQPS ?? DEFAULT_KUBELET_REGISTRY_PULL_QPS;
      const effectiveBurst = registryBurst ?? DEFAULT_KUBELET_REGISTRY_BURST;
      if (effectiveBurst < effectiveQPS) {
        throw new Error(
          `Platform composition ${input.resourceId} kubelet.registryBurst (${effectiveBurst}${registryBurst === undefined ? ', kubelet default' : ''}) must be greater than or equal to registryPullQPS (${effectiveQPS}${registryPullQPS === undefined ? ', kubelet default' : ''}); set both explicitly when crossing kubelet defaults.`,
        );
      }
      if (!spec.amiAlias.toLowerCase().startsWith('al2023@')) {
        throw new Error(
          `Platform composition ${input.resourceId} kubelet.registryPullQPS and registryBurst require an al2023@ AMI alias (got ${spec.amiAlias}).`,
        );
      }
    }
    const kubelet = {
      maxPods: spec.kubelet?.maxPods ?? DEFAULT_PLATFORM_KARPENTER_KUBELET.maxPods,
      systemReserved: { ...DEFAULT_PLATFORM_KARPENTER_KUBELET.systemReserved, ...(spec.kubelet?.systemReserved ?? {}) },
      kubeReserved: { ...DEFAULT_PLATFORM_KARPENTER_KUBELET.kubeReserved, ...(spec.kubelet?.kubeReserved ?? {}) },
      evictionHard: { ...DEFAULT_PLATFORM_KARPENTER_KUBELET.evictionHard, ...(spec.kubelet?.evictionHard ?? {}) },
      evictionSoft: { ...DEFAULT_PLATFORM_KARPENTER_KUBELET.evictionSoft, ...(spec.kubelet?.evictionSoft ?? {}) },
      evictionSoftGracePeriod: { ...DEFAULT_PLATFORM_KARPENTER_KUBELET.evictionSoftGracePeriod, ...(spec.kubelet?.evictionSoftGracePeriod ?? {}) },
      evictionMaxPodGracePeriod: spec.kubelet?.evictionMaxPodGracePeriod ?? DEFAULT_PLATFORM_KARPENTER_KUBELET.evictionMaxPodGracePeriod,
      imageGCHighThresholdPercent,
      imageGCLowThresholdPercent,
      ...(registryPullQPS !== undefined ? { registryPullQPS } : {}),
      ...(registryBurst !== undefined ? { registryBurst } : {}),
    };
    return kubernetesComposition({
      name: 'archimancy-platform-karpenter',
      apiVersion: 'platform.archimancy.com/v1alpha1',
      kind: 'PlatformKarpenterSpotPool',
      spec: type({ name: 'string' }),
      status: type({ ready: 'boolean' }),
    }, () => {
      // Compose the controller, EC2NodeClass (with kubelet protection), and NodePool directly
      // so TypeKro compiles exact capacity-type, memory-floor, feature-gate, and kubelet
      // settings into the authoritative artifactExecutionRecord.
      assertPinnedAmiAlias(spec.amiAlias);
      const { controller, status: controllerStatus } = karpenterControllerResources(
        {
          name: spec.name,
          namespace: spec.namespace,
          ...(spec.version !== undefined ? { version: spec.version } : {}),
          ...(spec.replicas !== undefined ? { replicas: spec.replicas } : {}),
          ...(spec.resources !== undefined ? { resources: spec.resources } : {}),
          clusterName: input.output(spec.clusterName),
          interruptionQueue: input.output(spec.interruptionQueue),
          tolerations: [
            ...KARPENTER_DEFAULT_TOLERATIONS.map((entry) => ({ ...entry })),
            { key: spec.stableTaintKey, operator: 'Exists' },
          ],
        },
        {
          values: {
            settings: {
              featureGates: {
                spotToSpotConsolidation,
              },
            },
          },
        },
      );
      const discovery = { [KARPENTER_DISCOVERY_TAG]: spec.discoveryTag };
      const nodeClass = ec2NodeClass({
        name: spec.name,
        spec: {
          role: input.output(spec.nodeRole),
          amiSelectorTerms: [{ alias: spec.amiAlias }],
          subnetSelectorTerms: [{ tags: discovery }],
          securityGroupSelectorTerms: [{ tags: discovery }],
          blockDeviceMappings: [
            {
              deviceName: '/dev/xvda',
              ebs: {
                volumeSize: `${rootVolumeSizeGiB}Gi`,
                volumeType: 'gp3',
                encrypted: true,
                deleteOnTermination: true,
              },
            },
          ],
          // typecast: Karpenter v1.15.2 EC2NodeClass.spec.kubelet preserves arbitrary AL2023 KubeletConfiguration fields including registryPullQPS/registryBurst, which typekro's EC2NodeClassKubelet type omits.
          kubelet: kubelet as Parameters<typeof ec2NodeClass>[0]['spec']['kubelet'],
        },
        id: 'nodeClass',
      });
      nodeClass.dependsOn(controller);
      if (spec.disableDefaultNodePool) {
        return { ready: karpenterReady(nodeClass) && controllerStatus.ready };
      }
      const spotPool = nodePool({
        name: `${spec.name}-spot`,
        spec: {
          template: {
            spec: {
              nodeClassRef: { group: KARPENTER_AWS_GROUP, kind: 'EC2NodeClass', name: spec.name },
              requirements: [
                { key: KARPENTER_LABELS.capacityType, operator: 'In', values: capacityTypes },
                { key: KARPENTER_LABELS.instanceFamily, operator: 'In', values: spotInstanceFamilies },
                { key: KARPENTER_LABELS.instanceSize, operator: 'In', values: spotInstanceSizes },
                ...(spotMinMemoryMiB > 0
                  ? [{ key: KARPENTER_LABELS.instanceMemory, operator: 'Gt' as const, values: [String(spotMinMemoryMiB)] }]
                  : []),
                { key: KARPENTER_LABELS.instanceType, operator: 'Exists', minValues: SPOT_MIN_INSTANCE_TYPES },
                { key: KARPENTER_LABELS.arch, operator: 'In', values: ['arm64'] },
                { key: KARPENTER_LABELS.os, operator: 'In', values: ['linux'] },
                { key: KARPENTER_LABELS.zone, operator: 'In', values: [...spec.zones] },
              ],
              expireAfter: '720h',
            },
          },
          disruption: {
            consolidationPolicy,
            consolidateAfter,
            budgets: [{ nodes: '1' }],
          },
          limits: {
            cpu: spec.spotCpuLimit ?? '16',
            ...(spec.spotMemoryLimit ? { memory: spec.spotMemoryLimit } : {}),
          },
        },
        id: 'spotPool',
      });
      spotPool.dependsOn(nodeClass);
      return { ready: karpenterReady(nodeClass, spotPool) && controllerStatus.ready };
    })
      .factory('direct', { namespace: spec.namespace, plan: input.plan })
      .toAlchemyResources({ name: instanceName(input) });
  },
};

/**
 * Standard cluster `metrics-server` platform component so `kubectl top`,
 * HorizontalPodAutoscaler, and `archimancy size` have live pod CPU/memory metrics
 * out of the box. Runs on stable nodes with modest resource requests.
 */
export const metricsServerComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(MetricsServerSpec, input.spec, input.resourceId);
    const resources = spec.resources ?? {
      requests: { cpu: '25m', memory: '64Mi' },
      limits: { memory: '256Mi' },
    };
    return renderPlatformComposition(input, 'archimancy-platform-metrics-server', 'PlatformMetricsServer', spec.namespace, () => {
      const repository = helmRepository({
        id: 'metricsServerHelmRepository',
        name: 'metrics-server-repo',
        namespace: fluxNamespace,
        url: 'https://kubernetes-sigs.github.io/metrics-server/',
      });
      const release = helmRelease<Record<string, unknown>>({
        id: 'metricsServerHelmRelease',
        name: 'metrics-server',
        namespace: spec.namespace,
        chart: {
          repository: 'https://kubernetes-sigs.github.io/metrics-server/',
          name: 'metrics-server',
          version: spec.chartVersion,
        },
        sourceRef: {
          name: 'metrics-server-repo',
          namespace: fluxNamespace,
          kind: 'HelmRepository',
        },
        values: {
          args: ['--kubelet-preferred-address-types=InternalIP'],
          tolerations: spec.tolerations,
          nodeSelector: spec.nodeSelector,
          resources,
        },
      });
      release.dependsOn(repository);
      return helmReleaseConditionSummary(release);
    });
  },
};

/**
 * One more NodePool on the platform's EC2NodeClass: its own instance types, capacity types (spot unless the spec says
 * otherwise), CPU limit and taint, and removed again when empty. Node lifetime, disruption budget and drain bound
 * default to a 4h lifetime, all nodes at once and no bound. The controller and the EC2NodeClass belong to
 * `karpenterSpotPoolComposition`.
 */
export const karpenterPoolComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(KarpenterPoolSpec, input.spec, input.resourceId);
    return renderPlatformComposition(input, 'archimancy-platform-karpenter-pool', 'PlatformKarpenterPool', 'default', () => {
      nodePool({
        id: 'capacityPool',
        name: spec.name,
        spec: {
          template: {
            spec: {
              nodeClassRef: { name: spec.nodeClass },
              ...(spec.taint ? { taints: [{ ...spec.taint }] } : {}),
              requirements: [
                { key: 'karpenter.sh/capacity-type', operator: 'In', values: [...(spec.capacityTypes ?? ['spot'])] },
                { key: 'karpenter.k8s.aws/instance-family', operator: 'In', values: [...spec.instanceFamilies] },
                { key: 'karpenter.k8s.aws/instance-size', operator: 'In', values: [...spec.instanceSizes] },
                { key: 'node.kubernetes.io/instance-type', operator: 'Exists', ...(spec.minInstanceTypes === undefined ? {} : { minValues: spec.minInstanceTypes }) },
                { key: 'kubernetes.io/arch', operator: 'In', values: ['arm64'] },
                { key: 'kubernetes.io/os', operator: 'In', values: ['linux'] },
                { key: 'topology.kubernetes.io/zone', operator: 'In', values: [...spec.zones] },
              ],
              expireAfter: spec.expireAfter ?? '4h',
              ...(spec.terminationGracePeriod === undefined ? {} : { terminationGracePeriod: spec.terminationGracePeriod }),
            },
          },
          disruption: {
            consolidationPolicy: spec.consolidationPolicy ?? 'WhenEmpty',
            consolidateAfter: spec.consolidateAfter,
            budgets: [{ nodes: spec.disruptionBudgetNodes ?? '100%' }],
          },
          limits: {
            cpu: spec.cpuLimit,
            ...(spec.memoryLimit ? { memory: spec.memoryLimit } : {}),
          },
        },
      });
      return { ready: true, phase: 'Ready', failed: false };
    });
  },
};

/**
 * The External Secrets controller only: TypeKro's chart repository and
 * HelmRelease, every controller on the stable nodes. TypeKro's
 * `externalSecretsAws` also creates a store; the platform creates no store
 * here and never a ClusterSecretStore. Stores are per namespace (the platform
 * secret stores and each product's), each confined by the SecretStore
 * admission policy to its own reader role.
 */
export const externalSecretsControllerComposition: ApplicationTypeKroPlatformComposition = {
  async render(input) {
    const spec = parse(ExternalSecretsSpec, input.spec, input.resourceId);
    const placement = { tolerations: spec.tolerations, nodeSelector: spec.nodeSelector };
    return renderPlatformComposition(input, 'archimancy-platform-external-secrets', 'PlatformExternalSecretsController', spec.namespace, () => {
      const repository = externalSecretsHelmRepository({ id: 'externalSecretsHelmRepository', name: 'external-secrets-repo', namespace: fluxNamespace });
      const release = externalSecretsHelmRelease({
        id: 'externalSecretsHelmRelease',
        name: 'external-secrets',
        namespace: fluxNamespace,
        targetNamespace: spec.namespace,
        version: spec.chartVersion,
        repositoryName: 'external-secrets-repo',
        repositoryNamespace: fluxNamespace,
        values: mapExternalSecretsConfigToHelmValues({ serviceAccountName: spec.serviceAccount, values: { ...placement, webhook: placement, certController: placement } }),
      });
      release.dependsOn(repository);
      return helmReleaseConditionSummary(release);
    });
  },
};

/** Where the Flux install reads its pinned releases from. */
export interface FluxReleaseSource {
  readonly versions: readonly string[];
  load(version: string): Promise<FluxRelease>;
}

/** The releases TypeKro vendors, each loaded only when named. */
const releasedFlux: FluxReleaseSource = { versions: FLUX_RELEASE_VERSIONS, load: loadFluxRelease };

/**
 * Flux from TypeKro's `makeFluxInstall`: the pinned release's manifests as
 * ordinary declarations (namespace, CRDs, RBAC and services, then the
 * controllers), with the controllers moved onto the stable nodes. The node
 * selector replaces the manifests' own, so it must keep `kubernetes.io/os`.
 * The factory targets no namespace: every Flux object names its own, and
 * nothing depends on the Namespace object directly.
 */
export function fluxInstallComposition(source: FluxReleaseSource = releasedFlux): ApplicationTypeKroPlatformComposition {
  return {
    async render(input) {
      const spec = parse(FluxInstallSpec, input.spec, input.resourceId);
      if (spec.nodeSelector['kubernetes.io/os'] !== 'linux') {
        throw new Error(`Platform composition ${input.resourceId} node selector must keep kubernetes.io/os: linux, because it replaces the Flux manifests' own.`);
      }
      if (!source.versions.includes(spec.version)) {
        throw new Error(`Platform composition ${input.resourceId} has no pinned Flux ${spec.version} manifests (available: ${source.versions.join(', ') || 'none'}).`);
      }
      const release = await source.load(spec.version);
      const namespaces = new Set(release.documents.flatMap(({ metadata }) => metadata.namespace === undefined ? [] : [metadata.namespace]));
      if (namespaces.size !== 1 || !namespaces.has(spec.namespace)) {
        throw new Error(`Flux ${release.version} manifests are in ${[...namespaces].join(', ') || 'no namespace'}, not ${spec.namespace}.`);
      }
      const components = new Set(spec.components);
      const deployedNames = new Set(release.documents.filter(document => document.kind === 'Deployment').map(document => document.metadata.name));
      const unknown = [...components].filter(component => !deployedNames.has(component));
      if (unknown.length > 0) throw new Error(`Flux ${release.version} has no controller Deployment for ${unknown.join(', ')}.`);
      // Preserve CRDs and their objects when stopping controllers that the profile does not need.
      const documents = release.documents.filter(document =>
        document.kind !== 'Deployment' || components.size === 0 || components.has(document.metadata.name));
      return makeFluxInstall({ release: { ...release, documents }, name: 'archimancy-platform-flux', kind: 'PlatformFlux' })
        .factory('direct', { plan: input.plan })
        .toAlchemyResources({ version: spec.version, tolerations: spec.tolerations, nodeSelector: spec.nodeSelector }, { instanceNameOverride: instanceName(input) });
    },
  };
}
