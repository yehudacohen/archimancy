// typecast-file-boundary: TypeKro Kubernetes factories carry upstream client types; manifests are validated by the public ArkType and CRD contracts before this adapter boundary.
import { canonicalJsonV1String } from '@archimancy/core';
import { type } from 'arktype';
import { kubernetesComposition, type ResourceStatus } from 'typekro';
import { registerPortableReadinessEvaluator } from 'typekro/advanced';
import { artifactOutput } from 'typekro/experimental/planning';
import {
  clusterRole,
  clusterRoleBinding,
  customResource,
  customResourceDefinition,
  deployment,
  namespace,
  podDisruptionBudget,
  serviceAccount,
} from 'typekro/kubernetes';
import {
  type CelldFleetSpec,
  CelldFleetSpecSchema,
  celldFleetApiVersion,
  celldFleetKind,
  celldFleetPlural,
  celldFleetSpecOpenApiSchema,
  celldFleetStatusOpenApiSchema,
} from './contracts.js';
import { exactImmutableImage, namedImmutableImage } from './image-reference.js';

export interface CelldOperatorBootstrapBuildOptions {
  /**
   * Existing namespace for the singleton control plane. When omitted, the
   * composition creates and owns `archimancy-celld-system`.
   */
  readonly namespace?: string;
}

/**
 * Monotonic structural contract revision for the served CelldFleet CRD.
 *
 * This is intentionally independent of the operator package version: a
 * controller-only release does not fabricate a schema migration, while a
 * schema transition remains directly observable by deployment and policy
 * tooling.
 */
export const celldFleetSchemaRevision = 'v1alpha1-4' as const;

/** @internal Readiness for the exact served CRD, including schema and API establishment. */
export function celldFleetCrdReadiness(value: unknown): ResourceStatus {
  const resource = objectValue(value);
  const metadata = objectValue(resource?.metadata);
  const annotations = objectValue(metadata?.annotations);
  const spec = objectValue(resource?.spec);
  const names = objectValue(spec?.names);
  const versions = Array.isArray(spec?.versions) ? spec.versions : [];
  const version = versions.length === 1 ? objectValue(versions[0]) : undefined;
  const schema = objectValue(version?.schema);
  const subresources = objectValue(version?.subresources);
  const expected = celldFleetCustomResourceDefinitionManifest();
  if (metadata?.name !== expected.metadata.name
    || annotations?.['celld.archimancy.io/schema-revision'] !== celldFleetSchemaRevision
    || spec?.group !== expected.spec.group
    || spec?.scope !== expected.spec.scope
    || names?.kind !== expected.spec.names.kind
    || names?.plural !== expected.spec.names.plural
    || names?.singular !== expected.spec.names.singular
    || !Array.isArray(names?.shortNames)
    || canonicalJsonV1String(names?.shortNames) !== canonicalJsonV1String(expected.spec.names.shortNames)
    || version?.name !== 'v1alpha1' || version?.served !== true || version?.storage !== true
    || !objectValue(subresources?.status)
    || !schema?.openAPIV3Schema
    || canonicalJsonV1String(schema.openAPIV3Schema)
      !== canonicalJsonV1String(expected.spec.versions[0].schema.openAPIV3Schema)) {
    return { ready: false, reason: 'CelldFleetSchemaMismatch', message: 'The served CelldFleet CRD differs from the selected operator schema.' };
  }
  const status = objectValue(resource?.status);
  const conditions = Array.isArray(status?.conditions) ? status.conditions.map(objectValue) : [];
  const established = conditions.find(condition => condition?.type === 'Established')?.status === 'True';
  const namesAccepted = conditions.find(condition => condition?.type === 'NamesAccepted')?.status === 'True';
  return established && namesAccepted
    ? { ready: true, reason: 'CelldFleetCrdReady', message: 'The exact CelldFleet CRD is established and its names are accepted.' }
    : { ready: false, reason: 'CelldFleetCrdNotEstablished', message: 'The CelldFleet CRD has not reported Established=True and NamesAccepted=True.' };
}

/** Exact physical identity supplied by a selected external Celld operator binding. */
export interface CelldOperatorDeploymentIdentity {
  readonly namespace: string;
  readonly name: string;
  readonly uid: string;
  readonly image: string;
  readonly replicas: number;
  readonly serviceAccountName: string;
}

/** @internal Read-only readiness check; it never adopts the observed Deployment. */
export function celldOperatorDeploymentReadiness(
  value: unknown,
  expected: CelldOperatorDeploymentIdentity,
): ResourceStatus {
  const resource = objectValue(value);
  const metadata = objectValue(resource?.metadata);
  const spec = objectValue(resource?.spec);
  const template = objectValue(spec?.template);
  const podSpec = objectValue(template?.spec);
  const status = objectValue(resource?.status);
  const containers = Array.isArray(podSpec?.containers) ? podSpec.containers : [];
  const operator = containers.filter(container => objectValue(container)?.name === 'operator');
  if (resource?.apiVersion !== 'apps/v1' || resource?.kind !== 'Deployment'
    || metadata?.namespace !== expected.namespace || metadata?.name !== expected.name
    || metadata?.uid !== expected.uid
    // External observation compares the exact selected reference, including a
    // bare observed image ID; owned bootstrap keeps the named grammar below.
    || !exactImmutableImage.test(expected.image)
    || !Number.isSafeInteger(expected.replicas) || expected.replicas < 1
    || spec?.replicas !== expected.replicas
    || podSpec?.serviceAccountName !== expected.serviceAccountName
    || operator.length !== 1 || objectValue(operator[0])?.image !== expected.image) {
    return { ready: false, reason: 'CelldOperatorIdentityMismatch', message: 'The observed Celld operator Deployment differs from its selected external binding.' };
  }
  const generation = metadata.generation;
  return typeof generation === 'number' && Number.isSafeInteger(generation) && generation > 0
    && status?.observedGeneration === generation
    && status?.updatedReplicas === expected.replicas
    && status?.readyReplicas === expected.replicas
    && status?.availableReplicas === expected.replicas
    ? { ready: true, reason: 'CelldOperatorDeploymentReady', message: 'The exact selected Celld operator Deployment is available at its current generation.' }
    : { ready: false, reason: 'CelldOperatorDeploymentNotReady', message: 'The selected Celld operator Deployment is not available at its current generation.' };
}

const celldFleetCrdReadinessEvaluator = registerPortableReadinessEvaluator(
  'archimancy.readiness.celld-fleet-crd',
  '2',
  celldFleetCrdReadiness,
);

export interface CelldOperatorBootstrapSpec {
  readonly image: string;
  readonly replicas: number;
}

interface CelldOperatorArtifactBootstrapSpec {
  readonly replicas: number;
}

export interface CelldFleetInstallationSpec {
  readonly name: string;
  readonly fleet: CelldFleetSpec;
}

const CelldOperatorBootstrapSpecSchema = type({
  image: namedImmutableImage,
  replicas: '1 <= number.integer <= 10',
});

const CelldOperatorArtifactBootstrapSpecSchema = type({
  replicas: '1 <= number.integer <= 10',
});

const CelldFleetNameSchema = type(/^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/)
  .and('string <= 43');

const CelldOperatorBootstrapStatusSchema = type({
  ready: 'boolean',
  namespace: 'string',
  version: 'string',
});

const CelldFleetInstallationSpecSchema = type({
  name: CelldFleetNameSchema,
  fleet: CelldFleetSpecSchema,
});

const CelldFleetInstallationStatusSchema = type({
  ready: 'boolean',
  'phase?': 'string',
  'endpoint?': 'string',
  'observedWorkerVersion?': 'string',
  'observedCelldVersion?': 'string',
});

interface CelldFleetObservedResource {
  readonly metadata?: { readonly generation?: unknown };
  readonly status?: {
    readonly phase?: unknown;
    readonly observedGeneration?: unknown;
    readonly endpoint?: unknown;
    readonly conditions?: readonly {
      readonly type?: unknown;
      readonly status?: unknown;
      readonly reason?: unknown;
      readonly message?: unknown;
      readonly observedGeneration?: unknown;
    }[];
  };
}

const celldFleetReadinessEvaluator = registerPortableReadinessEvaluator(
  'archimancy.readiness.celld-fleet',
  '1',
  (resource: CelldFleetObservedResource): ResourceStatus => {
    const conditions = Array.isArray(resource.status?.conditions)
      ? resource.status.conditions
      : [];
    const readyCondition = conditions.find((condition) => condition.type === 'Ready');
    const generation = finiteNumber(resource.metadata?.generation);
    const observedGeneration = finiteNumber(resource.status?.observedGeneration)
      ?? finiteNumber(readyCondition?.observedGeneration);
    const generationCurrent = generation === undefined
      || (observedGeneration !== undefined && observedGeneration >= generation);
    const endpointObserved = typeof resource.status?.endpoint === 'string'
      && resource.status.endpoint.length > 0;
    const ready = generationCurrent
      && resource.status?.phase === 'Ready'
      && readyCondition?.status === 'True'
      && endpointObserved;
    return {
      ready,
      reason: typeof readyCondition?.reason === 'string'
        ? readyCondition.reason
        : generationCurrent
          ? 'FleetNotReady'
          : 'ObservedGenerationStale',
      message: typeof readyCondition?.message === 'string' && readyCondition.message
        ? readyCondition.message
        : ready
          ? 'The CelldFleet is ready and has published its service endpoint.'
          : 'The CelldFleet has not published current-generation ready status and an endpoint.',
    };
  },
);

export function makeCelldOperatorBootstrap(options: CelldOperatorBootstrapBuildOptions = {}) {
  return celldOperatorBootstrapComposition<CelldOperatorBootstrapSpec>(
    options,
    CelldOperatorBootstrapSpecSchema,
    (spec) => spec.image,
  );
}

/** Deployment-compiler bridge for the immutable operator image artifact. */
export function makeCelldOperatorArtifactBootstrap(
  options: CelldOperatorBootstrapBuildOptions,
  imageRequirementId: string,
) {
  if (!imageRequirementId.trim()) {
    throw new Error('makeCelldOperatorArtifactBootstrap(options, requirement) requires an artifact requirement identity.');
  }
  return celldOperatorBootstrapComposition<CelldOperatorArtifactBootstrapSpec>(
    options,
    CelldOperatorArtifactBootstrapSpecSchema,
    () => artifactOutput(imageRequirementId, 'immutableReference'),
  );
}

function celldOperatorBootstrapComposition<TSpec extends CelldOperatorBootstrapSpec | CelldOperatorArtifactBootstrapSpec>(
  options: CelldOperatorBootstrapBuildOptions,
  specSchema: typeof CelldOperatorBootstrapSpecSchema | typeof CelldOperatorArtifactBootstrapSpecSchema,
  image: (spec: TSpec) => string,
) {
  const controlNamespace = options.namespace ?? 'archimancy-celld-system';
  const ownsNamespace = options.namespace === undefined;
  return kubernetesComposition<TSpec, typeof CelldOperatorBootstrapStatusSchema.infer>({
    name: 'archimancy-celld-operator-bootstrap',
    apiVersion: 'celld.archimancy.io/v1alpha1',
    kind: 'CelldOperatorBootstrap',
    spec: specSchema as never,
    status: CelldOperatorBootstrapStatusSchema,
  }, (spec) => {
    const serviceAccountName = 'archimancy-celld-operator';
    const clusterRoleName = 'archimancy-celld-operator';
    if (ownsNamespace) namespace({ id: 'operatorNamespace', metadata: { name: controlNamespace } });
    serviceAccount({ id: 'operatorServiceAccount', metadata: { name: serviceAccountName, namespace: controlNamespace } });
    customResourceDefinition({ id: 'celldFleetCrd', ...celldFleetCustomResourceDefinitionManifest() } as never)
      .withReadinessEvaluator(celldFleetCrdReadinessEvaluator);
    clusterRole({
      id: 'operatorClusterRole',
      metadata: { name: clusterRoleName },
      rules: [
        { apiGroups: ['celld.archimancy.io'], resources: ['celldfleets'], verbs: ['get', 'list', 'watch', 'patch'] },
        { apiGroups: ['celld.archimancy.io'], resources: ['celldfleets/status'], verbs: ['get', 'patch', 'update'] },
        { apiGroups: ['celld.archimancy.io'], resources: ['celldfleets/finalizers'], verbs: ['update'] },
        { apiGroups: [''], resources: ['pods'], verbs: ['get', 'list', 'watch', 'delete'] },
        { apiGroups: [''], resources: ['pods/proxy'], verbs: ['get'] },
        { apiGroups: [''], resources: ['secrets'], verbs: ['get'] },
        { apiGroups: [''], resources: ['services', 'serviceaccounts'], verbs: ['get', 'list', 'watch', 'create', 'update', 'patch', 'delete'] },
        { apiGroups: [''], resources: ['services/proxy'], verbs: ['get', 'create'] },
        { apiGroups: ['apps'], resources: ['statefulsets'], verbs: ['get', 'list', 'watch', 'create', 'update', 'patch', 'delete'] },
        { apiGroups: ['batch'], resources: ['jobs'], verbs: ['get', 'list', 'watch', 'create', 'update', 'patch', 'delete'] },
        { apiGroups: ['networking.k8s.io'], resources: ['networkpolicies'], verbs: ['get', 'list', 'watch', 'create', 'update', 'patch', 'delete'] },
        { apiGroups: ['policy'], resources: ['poddisruptionbudgets'], verbs: ['get', 'list', 'watch', 'create', 'update', 'patch', 'delete'] },
        { apiGroups: ['coordination.k8s.io'], resources: ['leases'], verbs: ['get', 'list', 'watch', 'create', 'update', 'patch', 'delete'] },
        { apiGroups: [''], resources: ['events'], verbs: ['create', 'patch'] },
      ],
    });
    clusterRoleBinding({
      id: 'operatorClusterRoleBinding',
      metadata: { name: 'archimancy-celld-operator' },
      roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'ClusterRole', name: clusterRoleName },
      subjects: [{ kind: 'ServiceAccount', name: serviceAccountName, namespace: controlNamespace }],
    });
    const workload = deployment({
      id: 'operatorDeployment',
      metadata: { name: 'archimancy-celld-operator', namespace: controlNamespace, labels: operatorLabels() },
      spec: {
        replicas: spec.replicas,
        strategy: {
          type: 'RollingUpdate',
          // Controllers are cluster-shared. Keep every established leader/follower
          // available until a replacement proves healthy, while permitting a full
          // replacement set to start when an older pre-release image is unhealthy.
          rollingUpdate: { maxSurge: '100%', maxUnavailable: 0 },
        },
        minReadySeconds: 5,
        progressDeadlineSeconds: 300,
        selector: { matchLabels: operatorLabels() },
        template: {
          metadata: { labels: operatorLabels() },
          spec: {
            serviceAccountName,
            terminationGracePeriodSeconds: 30,
            securityContext: { runAsNonRoot: true, seccompProfile: { type: 'RuntimeDefault' } },
            containers: [{
              name: 'operator', image: image(spec), imagePullPolicy: 'IfNotPresent',
              ports: [{ name: 'health', containerPort: 8081 }],
              env: [
                { name: 'ARCHIMANCY_OPERATOR_NAME', value: 'archimancy-celld-operator' },
                { name: 'ARCHIMANCY_HEALTH_ADDR', value: '0.0.0.0:8081' },
                { name: 'ARCHIMANCY_LEADER_ELECTION_IDENTITY', valueFrom: { fieldRef: { fieldPath: 'metadata.name' } } },
                { name: 'ARCHIMANCY_POD_NAMESPACE', valueFrom: { fieldRef: { fieldPath: 'metadata.namespace' } } },
              ],
              readinessProbe: { httpGet: { path: '/healthz', port: 'health' }, periodSeconds: 5, failureThreshold: 12 },
              livenessProbe: { httpGet: { path: '/healthz', port: 'health' }, periodSeconds: 10, failureThreshold: 6 },
              securityContext: { allowPrivilegeEscalation: false, capabilities: { drop: ['ALL'] } },
              resources: { requests: { cpu: '50m', memory: '128Mi' }, limits: { cpu: '1', memory: '512Mi' } },
            }],
          },
        },
      },
    });
    podDisruptionBudget({
      id: 'operatorPodDisruptionBudget',
      metadata: { name: 'archimancy-celld-operator', namespace: controlNamespace, labels: operatorLabels() },
      spec: { maxUnavailable: 1, selector: { matchLabels: operatorLabels() } },
    });
    return { ready: workload.status.readyReplicas >= spec.replicas, namespace: controlNamespace, version: image(spec) };
  });
}

export const celldOperatorBootstrap = makeCelldOperatorBootstrap();

export function makeCelldFleetInstallation(namespaceName: string) {
  if (!namespaceName.trim()) throw new Error('makeCelldFleetInstallation(namespace) requires an existing workload namespace.');
  return kubernetesComposition<CelldFleetInstallationSpec, typeof CelldFleetInstallationStatusSchema.infer>({
    name: 'archimancy-celld-fleet-installation',
    apiVersion: 'celld.archimancy.io/v1alpha1',
    kind: 'CelldFleetInstallation',
    spec: CelldFleetInstallationSpecSchema,
    status: CelldFleetInstallationStatusSchema,
  }, (spec) => {
    // The enclosing installation schema is the authoring-time authority.
    // TypeKro's generic customResource validator cannot re-run a structured
    // ArkType schema against graph proxies, so this inner resource accepts the
    // already-validated object and the installed CRD enforces the same shape
    // at the Kubernetes boundary.
    const fleet = customResource<object, {
      readonly phase?: string;
      readonly endpoint?: string;
      readonly observedWorkerVersion?: string;
      readonly observedCelldVersion?: string;
    }>({ apiVersion: celldFleetApiVersion, kind: celldFleetKind, spec: type('object') }, {
      id: 'celldFleet', metadata: { name: spec.name, namespace: namespaceName }, spec: spec.fleet,
    }).withReadinessEvaluator(celldFleetReadinessEvaluator);
    return {
      ready: fleet.status.phase === 'Ready',
      phase: fleet.status.phase,
      endpoint: fleet.status.endpoint,
      observedWorkerVersion: fleet.status.observedWorkerVersion,
      observedCelldVersion: fleet.status.observedCelldVersion,
    };
  });
}

/**
 * Deployment-compiler bridge for an OCI image produced by a TypeKro artifact
 * requirement. Application authors normally use makeCelldFleetInstallation;
 * this form keeps the unresolved artifact Output inside TypeKro planning.
 */
export function makeCelldFleetArtifactInstallation(namespaceName: string, imageRequirementId: string) {
  if (!namespaceName.trim()) throw new Error('makeCelldFleetArtifactInstallation(namespace, requirement) requires an existing workload namespace.');
  if (!imageRequirementId.trim()) throw new Error('makeCelldFleetArtifactInstallation(namespace, requirement) requires an artifact requirement identity.');
  return kubernetesComposition<{ readonly name: string; readonly fleet: object }, typeof CelldFleetInstallationStatusSchema.infer>({
    name: 'archimancy-celld-fleet-installation',
    apiVersion: 'celld.archimancy.io/v1alpha1',
    kind: 'CelldFleetInstallation',
    spec: type({ name: CelldFleetNameSchema, fleet: 'object' }),
    status: CelldFleetInstallationStatusSchema,
  }, (spec) => {
    // typecast: the deployment compiler produced this object from the same
    // CelldFleet schema before replacing only artifact.image with an Output.
    const fleetSpec = spec.fleet as CelldFleetSpec;
    const fleet = customResource<object, {
      readonly phase?: string;
      readonly endpoint?: string;
      readonly observedWorkerVersion?: string;
      readonly observedCelldVersion?: string;
    }>({ apiVersion: celldFleetApiVersion, kind: celldFleetKind, spec: type('object') }, {
      id: 'celldFleet',
      metadata: { name: spec.name, namespace: namespaceName },
      spec: {
        artifact: {
          image: artifactOutput(imageRequirementId, 'immutableReference'),
          manifestDigest: fleetSpec.artifact.manifestDigest,
          workerVersion: fleetSpec.artifact.workerVersion,
          celldVersion: fleetSpec.artifact.celldVersion,
        },
        replicas: fleetSpec.replicas,
        ...(fleetSpec.placement ? { placement: fleetSpec.placement } : {}),
        objectStore: fleetSpec.objectStore,
        runtimeSecretRef: fleetSpec.runtimeSecretRef,
        applicationEndpoint: fleetSpec.applicationEndpoint,
        ...(fleetSpec.ingressNamespaces ? { ingressNamespaces: fleetSpec.ingressNamespaces } : {}),
        rollout: fleetSpec.rollout,
        deletion: fleetSpec.deletion,
      },
    }).withReadinessEvaluator(celldFleetReadinessEvaluator);
    return {
      ready: fleet.status.phase === 'Ready',
      phase: fleet.status.phase,
      endpoint: fleet.status.endpoint,
      observedWorkerVersion: fleet.status.observedWorkerVersion,
      observedCelldVersion: fleet.status.observedCelldVersion,
    };
  });
}

function finiteNumber(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

export function celldFleetCustomResourceDefinitionManifest() {
  return {
    apiVersion: 'apiextensions.k8s.io/v1',
    kind: 'CustomResourceDefinition',
    metadata: {
      name: `${celldFleetPlural}.celld.archimancy.io`,
      annotations: { 'celld.archimancy.io/schema-revision': celldFleetSchemaRevision },
    },
    spec: {
      group: 'celld.archimancy.io', scope: 'Namespaced', names: { kind: celldFleetKind, plural: celldFleetPlural, singular: 'celldfleet', shortNames: ['cflt'] },
      versions: [{
        name: 'v1alpha1', served: true, storage: true,
        subresources: { status: {} },
        additionalPrinterColumns: [
          { name: 'Phase', type: 'string', jsonPath: '.status.phase' },
          { name: 'Ready', type: 'integer', jsonPath: '.status.readyReplicas' },
          { name: 'Worker', type: 'string', jsonPath: '.status.observedWorkerVersion' },
        ],
        schema: { openAPIV3Schema: celldFleetOpenApiSchema() },
      }],
    },
  } as const;
}

function celldFleetOpenApiSchema() {
  return {
    type: 'object', required: ['spec'], properties: {
      spec: celldFleetKubernetesSpecOpenApiSchema(),
      status: celldFleetStatusOpenApiSchema,
    },
  } as const;
}

function celldFleetKubernetesSpecOpenApiSchema() {
  const objectStore = celldFleetSpecOpenApiSchema.properties.objectStore;
  const credentials = objectStore.properties.credentials;
  const { xKubernetesValidations, ...structuralCredentials } = credentials;
  const runtime = celldFleetSpecOpenApiSchema.properties.runtime;
  const { xKubernetesValidations: runtimeValidations, ...structuralRuntime } = runtime;
  return {
    ...celldFleetSpecOpenApiSchema,
    properties: {
      ...celldFleetSpecOpenApiSchema.properties,
      objectStore: {
        ...objectStore,
        properties: {
          ...objectStore.properties,
          credentials: {
            ...structuralCredentials,
            'x-kubernetes-validations': xKubernetesValidations,
          },
        },
      },
      runtime: {
        ...structuralRuntime,
        'x-kubernetes-validations': runtimeValidations,
      },
    },
  } as const;
}

function operatorLabels() {
  return { 'app.kubernetes.io/name': 'archimancy-celld-operator', 'app.kubernetes.io/component': 'controller', 'app.kubernetes.io/managed-by': 'typekro' };
}

function objectValue(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : undefined;
}
