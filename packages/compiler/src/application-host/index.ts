// typecast-file-boundary: Compiler lowering converts validated normalized graph nodes into Kubernetes resource records at this emission boundary.
import { AsyncLocalStorage } from 'node:async_hooks';
import { kubernetesName } from '../kubernetes-naming.js';
import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, resolve } from 'node:path';
import {
  type ApplicationGraph,
  type ApplicationProviderNode,
  applicationTransactionalDatabaseNodeId,
  exactFiveFieldCronForInterval,
  type JsonObject,
  normalizeApplicationGraph,
} from '@archimancy/core';
import { normalizeHorizontalPodAutoscalerBehavior } from '@archimancy/core/kubernetes-schema';
import type {
  ApplicationArtifactCredentialProjection,
  ApplicationFrameworkCredentialDependency,
} from '@archimancy/deployment-contract';
import { kubernetesApplicationScheduleAdmissionContainer } from '@archimancy/runtime-kubernetes';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { applicationCallableProviderEnvironment } from '../application-callable-provider-runtime.js';
import { applicationKubernetesDatabaseEnvironment, assertKubernetesDatabaseConnection } from '../application-database-connection.js';
import { applicationIdentityEnvironment } from '../application-identity-environment.js';
import { applicationFetchGatewayIdentityAuthorityDatabaseConsumers } from '../application-identity-evidence.js';
import { applicationGraphNumberValue, applicationGraphStringValue } from '../application-installation-values.js';
import { applicationObjectStorageEnvironment } from '../application-object-storage-environment.js';
import { applicationPrivateIdentityRuntime } from '../application-private-identity.js';
import { privateProviderDatabaseConsumerNodeIds } from '../application-workflows/contracts.js';
import { workflowPrivateProviderResources } from '../application-workflows/resources.js';
import { settleCompilerEmissions } from '../emission-settlement.js';
import { generatedContainerEnvironment, secretKeyRefEnv } from '../generated-container-environment.js';
import { generatedHostnameTopologySpreadConstraints, generatedHttpPreStopLifecycle, generatedHttpTerminationGracePeriodSeconds, withDefaultPreferredHostnamePodAntiAffinity } from '../generated-worker-prelude.js';
import { applicationArtifactRoot, assertWebArtifactApplication } from './web-artifact-application.js';
import { copyGeneratedNativeRuntimeInstallation, generatedNativeRuntimeInstallStage, nativeRuntimeDockerfileSyntax } from '../application-containers/build-identity.js';
import { capturedApplicationNativeImage, isCapturedApplicationModule } from './native-image-context.js';

/** Database consumers of generated host identity and schedule state access. */
export function applicationHostDatabaseConsumerNodeIds(graph: ApplicationGraph): readonly string[] {
  const host = graph.nodes.find((node): node is ApplicationProviderNode =>
    node.kind === 'provider' && node.interface === 'ApplicationHost');
  const identity = graph.nodes.find((node): node is ApplicationProviderNode => node.kind === 'provider'
    && node.interface === 'IdentityProvider' && !node.config?.qualification);
  const namespace = applicationGraphStringValue(objectValue(host?.config?.host).namespace)
    ?? applicationGraphStringValue(graph.metadata.namespace) ?? 'default';
  const privateIdentity = host && identity ? applicationPrivateIdentityRuntime(graph, identity,
    namespace, `application-host.${host.id}.identity`) : undefined;
  return [...new Set([...applicationFetchGatewayIdentityAuthorityDatabaseConsumers(graph),
    ...privateProviderDatabaseConsumerNodeIds(privateIdentity?.effects),
    ...graph.nodes.filter(node => node.kind === 'schedule').map(node => node.id)])].sort();
}

export interface GeneratedApplicationHostResource {
  readonly apiVersion: string;
  readonly kind: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly spec?: Readonly<Record<string, unknown>>;
  readonly data?: Readonly<Record<string, string>>;
  readonly binaryData?: Readonly<Record<string, string>>;
  readonly rules?: readonly Readonly<Record<string, unknown>>[];
  readonly roleRef?: Readonly<Record<string, unknown>>;
  readonly subjects?: readonly Readonly<Record<string, unknown>>[];
}

export interface ApplicationWebArtifactManifest {
  readonly apiVersion: 'archimancy.webArtifact/v1alpha1';
  readonly queryValidationProtocol?: string;
  readonly listenerHandoff?: 'loopback-http';
  readonly application: string;
  readonly output: string;
  readonly target: 'browser' | 'server';
  readonly localWebAuthorityDeclaration?: string;
  readonly digest: string;
  readonly entrypoint?: string;
  readonly artifacts: readonly { readonly path: string; readonly bytes: number; readonly digest: string }[];
}

/**
 * A successful Vite/Start server build is itself the user's request to run
 * that web application. Preserve the authored graph while contributing the
 * compiler-owned host provider only when no advanced host was selected.
 */
export async function applicationGraphWithInferredApplicationHost(
  graph: ApplicationGraph,
  entrypoint: string,
): Promise<ApplicationGraph> {
  if (
    graph.nodes.some(
      (node) =>
        node.kind === 'provider'
        && node.interface === 'ApplicationHost',
    )
  ) {
    return graph;
  }
  const manifestPath = await findStartArtifactManifest(
    dirname(resolve(entrypoint)),
  );
  if (!manifestPath) return graph;
  const manifest = validateWebArtifactManifest(
    JSON.parse(await readFile(manifestPath, 'utf8')),
  );
  await assertWebArtifactApplication(manifest.application, manifestPath, entrypoint, declaredWebArtifactSourceRoot());
  if (manifest.target !== 'server' || !manifest.entrypoint) {
    throw new Error(
      'Inferred ApplicationHost requires the executable server artifact emitted by the Archimancy Vite adapter.',
    );
  }
  const name = `${graph.metadata.name}-app`;
  const provider: ApplicationProviderNode<'ApplicationHost'> = {
    id: 'provider.ApplicationHost',
    kind: 'provider',
    name: 'ApplicationHost',
    stability: 'stable',
    interface: 'ApplicationHost',
    implementation: 'managed-application-host',
    config: {
      host: {
        kind: 'managed-application-host',
        name,
        namespace: graph.metadata.namespace ?? 'default',
        replicas: 1,
        port: 3000,
      },
    },
  };
  return normalizeApplicationGraph({
    ...graph,
    nodes: [...graph.nodes, provider],
  });
}

export async function emitGeneratedApplicationHost(options: {
  readonly graph: ApplicationGraph;
  readonly entrypoint: string;
  readonly outDir: string;
}): Promise<readonly GeneratedApplicationHostResource[]> {
  const host = options.graph.nodes.find(
    (node): node is ApplicationProviderNode => node.kind === 'provider' && node.interface === 'ApplicationHost',
  );
  if (!host) return [];
  const config = objectValue(host.config?.host);
  if (!['managed-application-host', 'kubernetes-application-host'].includes(stringValue(config.kind) ?? '')) {
    throw new Error(`ApplicationHost provider ${host.id} uses unsupported implementation ${JSON.stringify(config.kind)}.`);
  }
  const manifestPath = await findStartArtifactManifest(dirname(resolve(options.entrypoint)));
  if (!manifestPath) {
    throw new Error('ApplicationHost requires a Vite web artifact manifest. Run the browser/server build with the Archimancy Vite adapter before compiling the application graph.');
  }
  const manifest = validateWebArtifactManifest(JSON.parse(await readFile(manifestPath, 'utf8')));
  await assertWebArtifactApplication(manifest.application, manifestPath, options.entrypoint);
  if (manifest.target !== 'server' || !manifest.entrypoint) {
    throw new Error('ApplicationHost requires the server Start build artifact manifest with an executable entrypoint.');
  }
  const name = stringValue(config.name) ?? `${options.graph.metadata.name}-web`;
  const namespace = applicationGraphStringValue(config.namespace) ?? applicationGraphStringValue(options.graph.metadata.namespace) ?? 'default';
  assertApplicationHostKubernetesNamespaces(options.graph, namespace);
  const identities = options.graph.nodes.filter(
    (node): node is ApplicationProviderNode => node.kind === 'provider'
      && node.interface === 'IdentityProvider'
      && !node.config?.qualification,
  );
  if (identities.length > 1) {
    throw new Error(`ApplicationHost requires exactly one unqualified IdentityProvider; resolved ${identities.length}.`);
  }
  const privateIdentity = identities[0]
    ? applicationPrivateIdentityRuntime(
        options.graph,
        identities[0],
        namespace,
        `application-host.${host.id}.identity`,
      )
    : undefined;
  const privateProviderResources = privateIdentity
    ? workflowPrivateProviderResources({
        privateProviderEffects: privateIdentity.effects,
        worker: { id: host.id },
        namespace,
      })
    : { environment: [], mounts: [], volumes: [] };
  const port = positiveInteger(config.port) ?? 3000;
  const replicas = applicationGraphNumberValue(config.replicas) ?? 1;
  if (config.autoscaling !== undefined && (config.autoscaling === null || typeof config.autoscaling !== 'object' || Array.isArray(config.autoscaling))) {
    throw new Error(`HPA_BEHAVIOR_INVALID: ApplicationHost ${name} autoscaling must be an object.`);
  }
  const hpaBehavior = normalizeHorizontalPodAutoscalerBehavior(
    objectValue(config.autoscaling).behavior,
    `ApplicationHost ${name}`,
  );
  const serviceAccountName = stringValue(config.serviceAccountName) ?? name;
  // Compiler-produced images can be loaded into a local cluster or published
  // to the selected registry. IfNotPresent supports both paths; Never makes a
  // successfully published immutable artifact unusable on remote nodes.
  const imagePullPolicy = stringValue(config.imagePullPolicy) ?? 'IfNotPresent';
  const cursorSecret = objectValue(config.cursorSecret);
  const sharedGatewayCursor = applicationSharedGatewayCursorSecret(options.graph, namespace);
  const cursorSecretName = stringValue(cursorSecret.name) ?? sharedGatewayCursor?.name ?? `${name}-gateway-cursor`;
  const cursorSecretKey = stringValue(cursorSecret.key) ?? sharedGatewayCursor?.key ?? 'key';
  const labels = {
    'app.kubernetes.io/name': name,
    'app.kubernetes.io/component': 'application-host',
    'archimancy.com/graph': options.graph.metadata.name,
  };
  const resources = objectValue(config.resources);
  const resourceRequirements = {
    requests: { cpu: '25m', memory: '128Mi', ...objectValue(resources.requests) },
    limits: { memory: '256Mi', ...objectValue(resources.limits) },
  };
  const objectStorageEnvironment = options.graph.nodes.some(
    (node) => node.kind === 'objectStore',
  )
    ? applicationObjectStorageEnvironment(
        options.graph,
        namespace,
        'ApplicationHost browser object intents',
      )
    : [];
  const identityDatabaseEnvironment =
    applicationHostIdentityDatabaseEnvironment(options.graph, namespace);
  const internalOperationEnvironment = applicationHostInternalOperationEnvironment(
    options.graph,
    namespace,
  );
  const actorWorkflowGatewayNeeded = options.graph.nodes.some(
    (node) => node.kind === 'actor' && (node.workflowBindings?.length ?? 0) > 0,
  );
  const actorWorkflowVolumeMounts: readonly Readonly<Record<string, unknown>>[] = actorWorkflowGatewayNeeded
    ? [{
        name: 'workflow-gateway-token',
        mountPath: '/var/run/secrets/archimancy/workflow-gateway',
        readOnly: true,
      }]
    : [];
  const actorWorkflowVolumes: readonly Readonly<Record<string, unknown>>[] = actorWorkflowGatewayNeeded
    ? [{
        name: 'workflow-gateway-token',
        projected: {
          defaultMode: 0o444,
          sources: [{
            serviceAccountToken: {
              path: 'token',
              expirationSeconds: 3_600,
              audience: 'https://kubernetes.default.svc',
            },
          }],
        },
      }]
    : [];
  const actorWorkflowEnvironment: readonly Readonly<Record<string, unknown>>[] = actorWorkflowGatewayNeeded
    ? [{
        name: 'ARCHIMANCY_WORKFLOW_GATEWAY_TOKEN_FILE',
        value: '/var/run/secrets/archimancy/workflow-gateway/token',
      }]
    : [];
  const applicationHostVolumeMounts: readonly Readonly<Record<string, unknown>>[] = [
    ...privateProviderResources.mounts,
    ...actorWorkflowVolumeMounts,
  ];
  const applicationHostVolumes: readonly Readonly<Record<string, unknown>>[] = [
    ...privateProviderResources.volumes,
    ...actorWorkflowVolumes,
  ];
  const callableProviderEnvironment = applicationCallableProviderEnvironment(
    applicationHostCallableProviders(options.graph),
    { target: 'kubernetes', namespace },
  );
  const applicationHostEnvironment = generatedContainerEnvironment(`Generated ApplicationHost ${name}`, [
    ['its runtime', [
      { name: 'PORT', value: String(port) },
      { name: 'ARCHIMANCY_APPLICATION_NAME', value: options.graph.metadata.name },
      { name: 'ARCHIMANCY_DEPLOYMENT_TARGET', value: 'kubernetes' },
      { name: 'ARCHIMANCY_NAMESPACE', value: namespace },
      { name: 'ARCHIMANCY_WEB_ARTIFACT_DIGEST', value: manifest.digest },
      secretKeyRefEnv('ARCHIMANCY_CURSOR_SECRET', cursorSecretName, cursorSecretKey),
    ]],
    ['its internal operation secret', internalOperationEnvironment],
    ['its workflow gateway token', actorWorkflowEnvironment],
    ['its identity databases', identityDatabaseEnvironment],
    ['its identity provider', applicationIdentityEnvironment(options.graph)],
    ['its private providers', privateProviderResources.environment],
    ['its object storage', objectStorageEnvironment],
    ['its callable providers', callableProviderEnvironment],
  ]);
  const credentialProjections = applicationHostCredentialProjections(
    namespace,
    applicationHostEnvironment,
    applicationHostVolumes,
  );
  const artifactRoot = resolve(applicationArtifactRoot(manifestPath), manifest.output);
  const entrypoint = manifest.entrypoint;
  const contextRoot = resolve(options.outDir, 'context');
  await rm(contextRoot, { recursive: true, force: true });
  await mkdir(contextRoot, { recursive: true });
  const copiedModules = await settleCompilerEmissions(manifest.artifacts, async (artifact) => {
    const source = resolve(artifactRoot, artifact.path);
    const content = await readFile(source);
    if (createArtifactDigest(content) !== artifact.digest) {
      throw new Error(`ApplicationHost artifact ${artifact.path} digest does not match its Vite manifest.`);
    }
    const target = resolve(contextRoot, artifact.path);
    await mkdir(dirname(target), { recursive: true });
    await copyFile(source, target);
    return isCapturedApplicationModule(artifact.path) ? { path: artifact.path, content } : undefined;
  });
  const modules = copiedModules.filter(module => module !== undefined);
  const native = await capturedApplicationNativeImage(entrypoint, modules, options.entrypoint);
  if (native) {
    await settleCompilerEmissions([...native.rewritten], async ([path, content]) => {
      await writeFile(resolve(contextRoot, path), content);
    });
  }
  const baseImage = 'node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a';
  const dockerfile = [
    ...(native ? [nativeRuntimeDockerfileSyntax, ...generatedNativeRuntimeInstallStage(baseImage, native.installation)] : []),
    `FROM ${baseImage}`,
    'WORKDIR /app',
    'COPY --chown=node:node context/ /app/',
    ...(native ? [copyGeneratedNativeRuntimeInstallation('/app', 'node:node')] : []),
    'USER node',
    `EXPOSE ${port}`,
    `CMD ["node", ${JSON.stringify(`/app/${manifest.entrypoint}`)}]`,
    '',
  ].join('\n');
  await writeFile(resolve(options.outDir, 'Dockerfile.archimancy-host'), dockerfile);
  const imageSourceDigest = native
    ? `sha256:${createHash('sha256').update(JSON.stringify([
      manifest.digest,
      dockerfile,
      [...native.rewritten].sort(([left], [right]) => left.localeCompare(right))
        .map(([path, source]) => [path, createArtifactDigest(Buffer.from(source))]),
    ])).digest('hex')}`
    : manifest.digest;
  const image = stringValue(config.image) ?? `archimancy.local/${name}:sha256-${imageSourceDigest.slice('sha256:'.length, 'sha256:'.length + 16)}`;
  await writeFile(resolve(options.outDir, 'application-host.json'), `${JSON.stringify({
    apiVersion: 'archimancy.applicationHost/v1alpha1',
    kind: 'ApplicationHostArtifact',
    metadata: { name },
    spec: {
      application: options.graph.metadata.name,
      namespace,
      image,
      imagePullPolicy,
      artifactDigest: manifest.digest,
      ...(native ? { imageSourceDigest } : {}),
      databaseConsumerNodeIds: applicationHostDatabaseConsumerNodeIds(options.graph),
      dockerfile: 'Dockerfile.archimancy-host',
      context: '.',
      cursorSecret: { name: cursorSecretName, key: cursorSecretKey },
      credentialProjections,
    },
  }, null, 2)}\n`);
  const clusterScopedRbac = requiresClusterScopedHostRbac(options.graph);
  if (clusterScopedRbac && namespace.startsWith('${')) {
    throw new Error('An installation-scoped ApplicationHost cannot own fixed-name cluster RBAC. Move cluster-scoped Kubernetes access into a separately owned shared gateway.');
  }
  const roleKind = clusterScopedRbac ? 'ClusterRole' : 'Role';
  const bindingKind = clusterScopedRbac ? 'ClusterRoleBinding' : 'RoleBinding';
  const emitted: GeneratedApplicationHostResource[] = [
    {
      apiVersion: 'v1',
      kind: 'ServiceAccount',
      metadata: { name: serviceAccountName, namespace, labels },
    },
    {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: roleKind,
      metadata: { name: serviceAccountName, ...(clusterScopedRbac ? {} : { namespace }), labels },
      rules: applicationHostRules(options.graph),
    },
    {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: bindingKind,
      metadata: { name: serviceAccountName, ...(clusterScopedRbac ? {} : { namespace }), labels },
      roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: roleKind, name: serviceAccountName },
      subjects: [{ kind: 'ServiceAccount', name: serviceAccountName, namespace }],
    },
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata: { name, namespace, labels, annotations: { 'archimancy.com/web-artifact-digest': manifest.digest } },
      spec: {
        replicas,
        selector: { matchLabels: labels },
        strategy: { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } },
        template: {
          metadata: { labels, annotations: { 'archimancy.com/web-artifact-digest': manifest.digest } },
          spec: {
            serviceAccountName,
            terminationGracePeriodSeconds: generatedHttpTerminationGracePeriodSeconds,
            ...applicationHostPodScheduling(objectValue(config.scheduling), labels),
            containers: [{
              name: 'application',
              image,
              imagePullPolicy,
              command: ['node', `/app/${manifest.entrypoint}`],
              env: applicationHostEnvironment,
              ...(applicationHostVolumeMounts.length > 0
                ? { volumeMounts: applicationHostVolumeMounts }
                : {}),
              ports: [{ name: 'http', containerPort: port }],
              lifecycle: generatedHttpPreStopLifecycle,
              startupProbe: { httpGet: { path: '/__archimancy/v1/healthz', port: 'http' }, periodSeconds: 2, timeoutSeconds: 5, failureThreshold: 30 },
              readinessProbe: { httpGet: { path: '/__archimancy/v1/readyz/local', port: 'http' }, periodSeconds: 5, timeoutSeconds: 5, failureThreshold: 6 },
              livenessProbe: { httpGet: { path: '/__archimancy/v1/healthz', port: 'http' }, periodSeconds: 10, timeoutSeconds: 5, failureThreshold: 6 },
              resources: resourceRequirements,
            }],
            ...(applicationHostVolumes.length > 0
              ? { volumes: applicationHostVolumes }
              : {}),
          },
        },
      },
    },
    {
      apiVersion: 'v1',
      kind: 'Service',
      metadata: {
        name,
        namespace,
        labels,
      },
      spec: {
        selector: labels,
        trafficDistribution: 'PreferClose',
        ports: [{ name: 'http', port, targetPort: 'http' }],
      },
    },
    {
      apiVersion: 'networking.k8s.io/v1',
      kind: 'NetworkPolicy',
      metadata: { name, namespace, labels },
      spec: { podSelector: { matchLabels: labels }, policyTypes: ['Ingress'], ingress: [{ ports: [{ protocol: 'TCP', port }] }] },
    },
  ];
  if (typeof replicas === 'number' && replicas > 1) {
    emitted.push(
      {
        apiVersion: 'policy/v1',
        kind: 'PodDisruptionBudget',
        metadata: { name, namespace, labels },
        spec: { maxUnavailable: 1, selector: { matchLabels: labels } },
      },
      {
        apiVersion: 'autoscaling/v2',
        kind: 'HorizontalPodAutoscaler',
        metadata: { name, namespace, labels },
        spec: {
          scaleTargetRef: {
            apiVersion: 'apps/v1',
            kind: 'Deployment',
            name,
          },
          minReplicas: replicas,
          maxReplicas: Math.max(replicas * 2, replicas + 2),
          ...(hpaBehavior ? { behavior: hpaBehavior } : {}),
          metrics: [{
            type: 'Resource',
            resource: {
              name: 'cpu',
              target: {
                type: 'Utilization',
                averageUtilization: 70,
              },
            },
          }],
        },
      },
    );
  }
  return emitted;
}

/** Exact framework credentials consumed by the authored web/server host. */
export function applicationHostFrameworkCredentialDependencies(
  graph: ApplicationGraph,
): readonly ApplicationFrameworkCredentialDependency[] {
  const credentials: ApplicationFrameworkCredentialDependency[] = [{
    kind: 'cursor',
    environmentName: 'ARCHIMANCY_CURSOR_SECRET',
  }];
  if (graph.nodes.some(
    (node) => node.kind === 'aiAgent'
      || node.kind === 'mcpServer'
      || node.kind === 'schedule'
      || node.kind === 'actor'
      || node.kind === 'codeAgent'
      || node.kind === 'lakehousePublication'
      // An object publication lookup is signed for the internal gateway that owns it.
      || (node.kind === 'objectStore' && node.publicationQuery !== undefined),
  )) {
    credentials.push({
      kind: 'internal-operation',
      environmentName: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET',
    });
  }
  return credentials;
}

function applicationHostCallableProviders(
  graph: ApplicationGraph,
): readonly ApplicationProviderNode[] {
  const consumers = new Set(
    graph.nodes.flatMap((node) => {
      if (node.kind === 'actor' || node.kind === 'codeAgent') return [node.id];
      return [];
    }),
  );
  const providerIds = new Set(
    graph.edges.flatMap((edge) =>
      edge.relationship === 'provides' && consumers.has(edge.to.nodeId)
        ? [edge.from.nodeId]
        : []),
  );
  return graph.nodes.filter(
    (node): node is ApplicationProviderNode =>
      node.kind === 'provider'
      && providerIds.has(node.id)
      && node.config?.callableRuntime !== undefined,
  );
}

/**
 * Records the exact non-secret Secret identities mounted by the generated
 * host. This is artifact-authored policy metadata, derived from the same
 * bootstrap inputs as the Deployment rather than rediscovered from rendered
 * Kubernetes resources later in deployment planning.
 */
function applicationHostCredentialProjections(
  namespace: string,
  environment: readonly Readonly<Record<string, unknown>>[],
  volumes: readonly Readonly<Record<string, unknown>>[],
): readonly ApplicationArtifactCredentialProjection[] {
  const projections = new Map<string, Set<string>>();
  const add = (name: unknown, key?: unknown): void => {
    const secretName = stringValue(name);
    if (!secretName) {
      throw new Error('ApplicationHost Secret projection has no name.');
    }
    const identity = `${namespace}\0${secretName}`;
    const keys = projections.get(identity) ?? new Set<string>();
    const secretKey = stringValue(key);
    if (secretKey) keys.add(secretKey);
    projections.set(identity, keys);
  };
  for (const entry of environment) {
    const valueFrom = objectValue(entry.valueFrom);
    const secretKeyRef = objectValue(valueFrom.secretKeyRef);
    if (Object.keys(secretKeyRef).length > 0) {
      add(secretKeyRef.name, secretKeyRef.key);
    }
  }
  for (const volume of volumes) {
    const secret = objectValue(volume.secret);
    if (Object.keys(secret).length > 0) {
      const items = Array.isArray(secret.items) ? secret.items : [];
      if (items.length === 0) add(secret.secretName);
      else for (const item of items) add(secret.secretName, objectValue(item).key);
    }
    const projected = objectValue(volume.projected);
    const sources = Array.isArray(projected.sources) ? projected.sources : [];
    for (const source of sources) {
      const projectedSecret = objectValue(objectValue(source).secret);
      if (Object.keys(projectedSecret).length === 0) continue;
      const items = Array.isArray(projectedSecret.items) ? projectedSecret.items : [];
      if (items.length === 0) add(projectedSecret.name);
      else for (const item of items) add(projectedSecret.name, objectValue(item).key);
    }
  }
  return [...projections.entries()]
    .map(([identity, keys]) => {
      const separator = identity.indexOf('\0');
      return {
        target: 'kubernetes' as const,
        namespace: identity.slice(0, separator),
        name: identity.slice(separator + 1),
        keys: [...keys].sort(),
      };
    })
    .sort((left, right) =>
      `${left.namespace}/${left.name}`.localeCompare(`${right.namespace}/${right.name}`),
    );
}

export function applicationKubernetesFixedScheduleResources(options: {
  readonly graph: ApplicationGraph;
  readonly namespace: string;
  readonly hostName: string;
  readonly image: string;
  readonly imagePullPolicy: string;
  readonly internalOperationSecretName: string;
  readonly port: number;
}): readonly GeneratedApplicationHostResource[] {
  const schedules = options.graph.nodes.filter((node): node is Extract<ApplicationGraph['nodes'][number], { kind: 'schedule' }> => {
    if (node.kind !== 'schedule' || node.definition.configuration !== 'fixed') return false;
    const provider = options.graph.nodes.find((candidate) => candidate.id === node.scheduler.nodeId);
    return provider?.kind === 'provider'
      && !provider.config?.qualification
      && (provider.implementation === 'target-selected' || provider.implementation === 'kubernetes-cronjob-scheduler');
  });
  return schedules.map((node) => {
    const name = kubernetesCronJobName(node.definition.id);
    const labels = {
      'app.kubernetes.io/name': options.graph.metadata.name,
      'app.kubernetes.io/component': 'schedule',
      'archimancy.com/schedule-definition': kubernetesLabel(node.definition.id),
    };
    const admission = {
      schemaVersion: 'archimancy.scheduleAdmission/v1alpha1',
      applicationId: options.graph.metadata.name,
      environmentId: options.namespace,
      definitionId: node.definition.id,
      instanceId: 'fixed',
      ...(node.definition.at
        ? { scheduledAt: new Date(node.definition.at).toISOString() }
        : {}),
      ...(node.definition.at ? { deleteAfterCompletion: true, providerResourceName: name } : {}),
    };
    const admissionContainer = kubernetesApplicationScheduleAdmissionContainer({
      image: options.image,
      endpoint: `http://${options.hostName}.${options.namespace}.svc:${options.port}/__archimancy/v1/internal/schedules/occurrences`,
      authorizationSecretName: options.internalOperationSecretName,
      authorizationSecretKey: 'key',
      admission,
    });
    return {
      apiVersion: 'batch/v1',
      kind: 'CronJob',
      metadata: { name, namespace: options.namespace, labels, annotations: { 'archimancy.com/schedule-definition': node.definition.id } },
      spec: {
        schedule: kubernetesScheduleCron(node.definition),
        timeZone: node.definition.cron ? node.definition.timezone : 'UTC',
        concurrencyPolicy: node.definition.overlap === 'skip'
          ? 'Forbid'
          : node.definition.overlap === 'cancel-previous'
            ? 'Replace'
            : 'Allow',
        startingDeadlineSeconds: Math.min(node.definition.retry.maximumAgeSeconds, 2_147_483_647),
        successfulJobsHistoryLimit: 1,
        failedJobsHistoryLimit: 3,
        jobTemplate: {
          metadata: { labels },
          spec: {
            backoffLimit: Math.max(0, node.definition.retry.maxAttempts - 1),
            ttlSecondsAfterFinished: 3_600,
            template: {
              metadata: { labels },
              spec: {
                restartPolicy: 'Never',
                serviceAccountName: options.hostName,
                containers: [{ ...admissionContainer, imagePullPolicy: options.imagePullPolicy }],
              },
            },
          },
        },
      },
    };
  });
}

function kubernetesScheduleCron(definition: Extract<ApplicationGraph['nodes'][number], { kind: 'schedule' }>['definition']): string {
  if (definition.cron) return definition.cron;
  if (definition.every) {
    return exactFiveFieldCronForInterval(definition.every);
  }
  if (!definition.at) throw new Error(`Kubernetes schedule ${definition.id} has no cadence.`);
  const at = new Date(definition.at);
  if (!Number.isFinite(at.getTime())) throw new Error(`Kubernetes schedule ${definition.id} has invalid timestamp ${definition.at}.`);
  return `${at.getUTCMinutes()} ${at.getUTCHours()} ${at.getUTCDate()} ${at.getUTCMonth() + 1} *`;
}

function kubernetesLabel(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9._-]+/gu, '-').replace(/^[^a-z0-9]+|[^a-z0-9]+$/gu, '').slice(0, 63) || 'schedule';
}

function applicationHostIdentityDatabaseEnvironment(
  graph: ApplicationGraph,
  hostNamespace: string,
): readonly Readonly<Record<string, unknown>>[] {
  const consumerIds = new Set(applicationFetchGatewayIdentityAuthorityDatabaseConsumers(graph));
  if (consumerIds.size === 0) return [];
  const runtimes = new Map<
    string,
    {
      readonly connectionEnvName: string;
      readonly secretName: string;
      readonly secretNamespace?: string;
      readonly secretKey: string;
    }
  >();
  for (const node of graph.nodes) {
    if (node.kind !== 'model' || !consumerIds.has(node.id) || !node.runtime) {
      continue;
    }
    const runtime = node.runtime;
    assertKubernetesDatabaseConnection(runtime, 'ApplicationHost identity admission');
    const current = {
      connectionEnvName: runtime.connectionEnvName,
      secretName: runtime.secretName,
      ...(runtime.secretNamespace
        ? { secretNamespace: runtime.secretNamespace }
        : {}),
      secretKey: runtime.secretKey,
    };
    const previous = runtimes.get(current.connectionEnvName);
    if (previous && JSON.stringify(previous) !== JSON.stringify(current)) {
      throw new Error(
        `ApplicationHost identity admission resolves incompatible database bindings for ${current.connectionEnvName}.`,
      );
    }
    runtimes.set(current.connectionEnvName, current);
  }
  // No model uses the identity database yet: the host has no application
  // authority to admit against, as when the identity names no database.
  if (runtimes.size === 0) return [];
  return [...runtimes.values()]
    .sort((left, right) =>
      left.connectionEnvName.localeCompare(right.connectionEnvName))
    .map((runtime) => {
      const secretNamespace = runtime.secretNamespace ?? hostNamespace;
      if (secretNamespace !== hostNamespace) {
        throw new Error(
          `ApplicationHost identity admission Secret ${runtime.secretName} is in ${secretNamespace}, but the host runs in ${hostNamespace}.`,
        );
      }
      return secretKeyRefEnv(runtime.connectionEnvName, runtime.secretName, runtime.secretKey, false);
    });
}

function applicationHostInternalOperationEnvironment(
  graph: ApplicationGraph,
  hostNamespace: string,
): readonly Readonly<Record<string, unknown>>[] {
  const needsInternalOperations = applicationHostFrameworkCredentialDependencies(graph)
    .some(({ kind }) => kind === 'internal-operation');
  if (!needsInternalOperations) return [];
  const applicationNamespace = applicationGraphStringValue(graph.metadata.namespace) ?? 'default';
  if (applicationNamespace !== hostNamespace) {
    throw new Error(
      `ApplicationHost internal operations use namespace ${applicationNamespace}, but the host is deployed to ${hostNamespace}. Keep the host with its application or move internal operations behind an explicit gateway.`,
    );
  }
  return [secretKeyRefEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET', `${graph.metadata.name}-internal-operation`, 'key')];
}

export function applicationWorkflowScheduleEnvironment(
  graph: ApplicationGraph,
): readonly Readonly<Record<string, unknown>>[] {
  return graph.nodes.some(
    (node) => node.kind === 'schedule' && (node.target?.kind === 'durableStart' || (node.workflowBindings?.length ?? 0) > 0),
  )
    ? [{
        name: 'ARCHIMANCY_WORKFLOW_GATEWAY_TOKEN_FILE',
        value: '/var/run/secrets/archimancy/workflow-gateway/token',
      }]
    : [];
}

export function applicationScheduleDatabaseEnvironment(
  graph: ApplicationGraph,
  hostNamespace: string,
): readonly Readonly<Record<string, unknown>>[] {
  const schedules = graph.nodes.filter((node): node is Extract<ApplicationGraph['nodes'][number], { readonly kind: 'schedule' }> => node.kind === 'schedule');
  if (schedules.length === 0) return [];
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const providerIds = new Set(schedules.map((schedule) => applicationTransactionalDatabaseNodeId(nodes, schedule.state.nodeId)));
  if (providerIds.size !== 1) {
    throw new Error(`ApplicationHost schedules resolve ${providerIds.size} TransactionalDatabase state authorities; exactly one is required.`);
  }
  const [providerId] = providerIds;
  return applicationKubernetesDatabaseEnvironment(graph, hostNamespace, providerId,
    'ARCHIMANCY_SCHEDULE_DATABASE_URL', 'ApplicationHost Kubernetes Scheduler');
}


/**
 * Browser runtime operations can issue evidence (for example an object-upload
 * completion receipt) that a generated command gateway verifies. When every
 * gateway in the host namespace deliberately shares one signing Secret, make
 * that application authority the host default as well. Explicit host config
 * still wins, and ambiguous gateway authorities are never guessed.
 */
function applicationSharedGatewayCursorSecret(graph: ApplicationGraph, namespace: string): { readonly name: string; readonly key: string } | undefined {
  const candidates = new Map<string, { readonly name: string; readonly key: string }>();
  const httpReceiverCandidates = new Map<string, { readonly name: string; readonly key: string }>();
  for (const node of graph.nodes) {
    if (
      node.kind !== 'gateway'
      || (node.materialization !== 'generatedDeployment'
        && node.materialization !== 'runtimeOnly')
      || !node.deployment
      || !node.cursorSecret
    ) continue;
    const gatewayNamespace = applicationGraphStringValue(node.cursorSecret.namespace ?? node.deployment.namespace);
    const name = applicationGraphStringValue(node.cursorSecret.name);
    const key = applicationGraphStringValue(node.cursorSecret.key);
    if (gatewayNamespace !== namespace || !name || !key) continue;
    // Internal placement/tool receivers are separate workload authorities,
    // not browser context authorities. Counting them makes a host with one
    // public gateway appear ambiguous and gives agent invocations a different
    // durable principal scope from browser queries.
    if (node.visibility === 'internal') {
      if (node.inference === 'http-query-dependencies') {
        httpReceiverCandidates.set(`${name}\0${key}`, { name, key });
      }
      continue;
    }
    candidates.set(`${name}\0${key}`, { name, key });
  }
  if (candidates.size === 1) return [...candidates.values()][0];
  if (candidates.size === 0 && httpReceiverCandidates.size === 1) {
    return [...httpReceiverCandidates.values()][0];
  }
  return undefined;
}

function applicationHostRules(graph: ApplicationGraph): readonly Readonly<Record<string, unknown>>[] {
  const groups = new Map<string, Map<string, Set<string>>>();
  const remoteQueries = generatedGatewayQueryIds(graph);
  for (const node of graph.nodes) {
    if (node.kind === 'crd' && node.create) addRule(node.resource.apiVersion, node.resource.plural, ['create', 'get']);
    if (node.kind === 'query' && node.kubernetes && !remoteQueries.has(node.id)) addRule(node.kubernetes.resource.apiVersion, node.kubernetes.resource.plural, ['get', 'list', 'watch']);
  }
  return [...groups.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .flatMap(([group, resources]) => [...resources.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([resource, verbs]) => ({
        apiGroups: [group],
        resources: [resource],
        verbs: [...verbs].sort(),
      })));

  function addRule(apiVersion: string, resource: string, verbs: readonly string[]): void {
    const group = apiVersion.split('/')[0] ?? '';
    const resources = groups.get(group) ?? new Map<string, Set<string>>();
    const resourceVerbs = resources.get(resource) ?? new Set<string>();
    for (const verb of verbs) resourceVerbs.add(verb);
    resources.set(resource, resourceVerbs);
    groups.set(group, resources);
  }
}

function requiresClusterScopedHostRbac(graph: ApplicationGraph): boolean {
  const remoteQueries = generatedGatewayQueryIds(graph);
  return graph.nodes.some((node) =>
    (node.kind === 'crd' && Boolean(node.create) && node.resource.scope === 'Cluster')
    || (node.kind === 'query' && !remoteQueries.has(node.id) && node.kubernetes?.resource.scope === 'Cluster'));
}

function assertApplicationHostKubernetesNamespaces(graph: ApplicationGraph, hostNamespace: string): void {
  const remoteQueries = generatedGatewayQueryIds(graph);
  for (const node of graph.nodes) {
    if (node.kind !== 'query' || !node.kubernetes || remoteQueries.has(node.id) || node.kubernetes.resource.scope !== 'Namespaced') continue;
    const namespace = node.kubernetes.namespace;
    if (namespace && namespace !== hostNamespace) {
      throw new Error(`ApplicationHost query ${node.id} reads namespace ${namespace}, but the host is bounded to ${hostNamespace}. Use a generated gateway for explicit cross-namespace access.`);
    }
  }
}

function generatedGatewayQueryIds(graph: ApplicationGraph): ReadonlySet<string> {
  return new Set(graph.nodes.flatMap((node) => node.kind === 'gateway' && node.materialization === 'generatedDeployment'
    ? node.queries.map((query) => query.nodeId)
    : []));
}

function createArtifactDigest(content: Uint8Array): string {
  return createHash('sha256').update(content).digest('hex');
}

export interface DeclaredLocalWebArtifactRoot {
  readonly root: string;
  readonly workspace: string;
  readonly identity?: string;
}
const localWebArtifactRoot = new AsyncLocalStorage<DeclaredLocalWebArtifactRoot | null>();

export function snapshotDeclaredLocalWebArtifactRoot(value: unknown): DeclaredLocalWebArtifactRoot {
  const own = (key: string): unknown => value && typeof value === 'object' ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;
  const root = own('root'), workspace = own('workspace'), identity = own('identity');
  const canonicalPath = (path: unknown): path is string => typeof path === 'string' && isAbsolute(path)
    && resolve(path) === path && path.length <= 32768 && !/[\0\r\n]/u.test(path);
  if (!canonicalPath(root) || !canonicalPath(workspace)
    || identity !== undefined && (typeof identity !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(identity))) {
    throw new Error('ARCHIMANCY_BUILD_OUTPUT_INVALID');
  }
  return Object.freeze({ root, workspace, ...(identity ? { identity } : {}) });
}

/** Undefined preserves checkout lookup. Preview disables it. A prepared
 * build scopes all manifest reads to its verified publication. */
export function withLocalWebArtifacts<T>(selection: true | DeclaredLocalWebArtifactRoot | undefined, use: () => Promise<T>): Promise<T> {
  return selection === undefined ? use() : localWebArtifactRoot.run(selection === true ? null : selection, use);
}

export function declaredWebArtifactSourceRoot(): string | undefined {
  return localWebArtifactRoot.getStore()?.workspace;
}

export async function findStartArtifactManifest(start: string): Promise<string | undefined> {
  const selected = localWebArtifactRoot.getStore();
  if (selected === null) return;
  if (selected) return join(selected.root, '.archimancy', 'web-artifacts', 'server.json');
  let directory = start;
  while (true) {
    for (const candidate of [
      join(directory, '.archimancy', 'web-artifacts', 'server.json'),
      join(directory, '.archimancy', 'web-artifact.json'),
    ]) {
      try { await access(candidate); return candidate; }
      catch (cause) {
        // Absence permits ancestor lookup. A permission/I/O failure does not
        // authorize silently selecting another application's manifest instead.
        if (!cause || typeof cause !== 'object'
          || Object.getOwnPropertyDescriptor(cause, 'code')?.value !== 'ENOENT') throw cause;
      }
    }
    const parent = dirname(directory);
    if (parent === directory) return undefined;
    directory = parent;
  }
}

function validateWebArtifactManifest(value: unknown): ApplicationWebArtifactManifest {
  if (!value || typeof value !== 'object') throw new Error('Archimancy web artifact manifest must be an object.');
  if (Reflect.get(value, 'apiVersion') !== 'archimancy.webArtifact/v1alpha1') throw new Error('Archimancy web artifact manifest has an unsupported apiVersion.');
  const digest = Reflect.get(value, 'digest');
  if (typeof digest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(digest)) throw new Error('Archimancy web artifact manifest has an invalid digest.');
  const target = Reflect.get(value, 'target');
  if (target !== 'browser' && target !== 'server') throw new Error('Archimancy web artifact manifest has an invalid target.');
  const listenerHandoff = Reflect.get(value, 'listenerHandoff');
  if (listenerHandoff !== undefined && (target !== 'server' || listenerHandoff !== 'loopback-http')) {
    throw new Error('APPLICATION_WEB_LISTENER_HANDOFF_INVALID');
  }
  // Compatibility precedes inference, executable copy and output mutation on every host target.
  if (Reflect.get(value, 'queryValidationProtocol') !== jsonSchemaCallableValidationProtocol) {
    const failure = new Error('APPLICATION_WEB_SCHEMA_VALIDATION_ARTIFACT_VERSION_UNSUPPORTED');
    Object.defineProperty(failure, 'code', { value: failure.message, enumerable: true });
    throw failure;
  }
  // typecast: the preceding structural and discriminant checks establish the manifest contract consumed below.
  return value as ApplicationWebArtifactManifest;
}

function objectValue(value: unknown): JsonObject {
  // typecast: the object/array guard narrows provider configuration to the JSON-object surface used by graph lowering.
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

/**
 * CronJob names are stricter than ordinary DNS subdomains because the job
 * controller appends an eleven-character timestamp suffix. Keep the semantic
 * prefix readable while reserving a stable digest suffix so truncation cannot
 * make distinct schedule identities collide.
 */
function kubernetesCronJobName(scheduleId: string): string {
  const digest = createHash('sha256').update(scheduleId).digest('hex').slice(0, 10);
  const maximumPrefixLength = 52 - digest.length - 1;
  const prefix = kubernetesName(`schedule-${scheduleId}`)
    .slice(0, maximumPrefixLength)
    .replace(/-+$/gu, '') || 'schedule';
  return `${prefix}-${digest}`;
}

/**
 * The host's pod scheduling from its provider binding. A spread constraint
 * selects the host's own pods; without a selector it would match nothing.
 */
function applicationHostPodScheduling(scheduling: Readonly<Record<string, unknown>>, labels: Readonly<Record<string, string>>) {
  const nodeSelector = objectValue(scheduling.nodeSelector);
  const preferredZone = typeof scheduling.preferredAvailabilityZone === 'string' && scheduling.preferredAvailabilityZone.length > 0
    ? scheduling.preferredAvailabilityZone
    : undefined;
  const hasHardZone = typeof nodeSelector['topology.kubernetes.io/zone'] === 'string'
    && String(nodeSelector['topology.kubernetes.io/zone']).length > 0;
  const tolerations = Array.isArray(scheduling.tolerations) ? scheduling.tolerations : [];
  const spread = Array.isArray(scheduling.topologySpreadConstraints) ? scheduling.topologySpreadConstraints : [];
  const explicitAffinity = objectValue(scheduling.affinity);
  const baseAffinity = preferredZone && !hasHardZone
    ? {
        ...explicitAffinity,
        ...(explicitAffinity.nodeAffinity === undefined
          ? {
              nodeAffinity: {
                preferredDuringSchedulingIgnoredDuringExecution: [
                  {
                    weight: 100,
                    preference: {
                      matchExpressions: [
                        { key: 'topology.kubernetes.io/zone', operator: 'In', values: [preferredZone] },
                      ],
                    },
                  },
                ],
              },
            }
          : {}),
      }
    : Object.keys(explicitAffinity).length > 0
      ? explicitAffinity
      : undefined;
  return {
    ...(Object.keys(nodeSelector).length > 0 ? { nodeSelector } : {}),
    affinity: withDefaultPreferredHostnamePodAntiAffinity(labels, baseAffinity),
    ...(tolerations.length > 0 ? { tolerations } : {}),
    ...(spread.length > 0
      ? { topologySpreadConstraints: spread.map((constraint) => ({ ...objectValue(constraint), labelSelector: { matchLabels: labels } })) }
      : { topologySpreadConstraints: generatedHostnameTopologySpreadConstraints(labels) }),
  };
}
