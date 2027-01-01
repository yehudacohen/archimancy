import { generatedLivenessWithStartupProbe } from '@archimancy/deployment-contract';
import { applicationPostgresPoolMaxEnvironment, applicationPostgresWorkloadPoolCeiling } from '@archimancy/archimancy/postgres-runtime-contract';
import { applicationEventLogTransportSelection, applicationRivetEventLogEnvironment } from '../application-event-log-runtime-source.js';
import { applicationNatsConnectionSecret, applicationNatsCredentialEnvironment } from '../application-nats-credentials.js';
import { applicationKubernetesDatabaseEnvironment } from '../application-database-connection.js';
import { generatedContainerEnvironment } from '../generated-container-environment.js';
import { generatedHostnameTopologySpreadConstraints, generatedPreferredHostnamePodAntiAffinity } from '../generated-worker-prelude.js';
import { nativePrivateCredentialSource } from '../pipeline/native-private-credential-references.js';
import { assertApplicationLocalPrivateConfigurationCoverage, type ApplicationLocalPrivateConfiguration } from '@archimancy/deployment-compiler/implementation-contributions';
// typecast-file-boundary: Workflow resource lowering maps validated contracts and installation expressions into Kubernetes manifest shapes.
import { createHash } from 'node:crypto';
import { applicationTransactionalDatabaseNodeId } from '@archimancy/core';
import { applicationEksProductTaskObjectOperationsAnnotation, applicationKubernetesApiClientLabel, applicationKubernetesApiClientLabelValue, applicationOptionalDeploymentOutputReference } from '@archimancy/deployment-contract';
import { applicationFeedWorkerServiceUrl } from '../application-reactive/feed-worker.js';
import { applicationCallableProviderEnvironment } from '../application-callable-provider-runtime.js';
import { applicationGraphAllConditions, applicationGraphBooleanCondition, applicationGraphJsonStringArray, applicationGraphStringValue } from '../application-installation-values.js';
import { selectedApplicationProfileAuthority } from '../application-profile-authority.js';
import {
  applicationStructuredGenerationAuthorityId,
  applicationStructuredGenerationEnvironmentCredential,
} from '../application-structured-generation-credentials.js';
import { structuredGenerationSelectedScalar, structuredGenerationSelection, type WorkflowContract, type WorkflowCredentialProjectionBranch, type WorkflowTaskProjectionContract } from './contracts.js';
import {
  privateProviderMountDirectory,
  privateProviderVolumeName,
} from './provider-private-runtime.js';
import { uniqueWorkflowObjectEffects, uniqueWorkflowProjectionEffects, workflowCredentialPreflightScript } from './source.js';
import type { GeneratedApplicationWorkflowResource } from './types.js';
import { kubernetesName, objectConfig, stringConfig, workflowObjectEnabledEnvironment } from './utilities.js';
import { applicationSatelliteHubDiscoveryEnvironment } from '@archimancy/deployment-compiler';
import { generatedWorkflowWorkerResources, withNodeHeapCeiling, withRivetSqliteMemoryBudgets } from '../application-workload-resources.js';

const workflowTokenMountPath = '/var/run/secrets/archimancy/workflow-token';
const workflowTokenFile = `${workflowTokenMountPath}/token`;

function workflowCapabilityEnvironment(contract: WorkflowContract): readonly Record<string, unknown>[] {
  return contract.capabilities.flatMap((provider) => {
    if (provider.interface !== 'StructuredGeneration') return [];
    const config = provider.config ?? {};
    const selection = structuredGenerationSelection(config);
    if (selection) {
      const candidates = [...Object.values(selection.cases), selection.default];
      const httpCandidates = candidates.filter((candidate) => stringConfig(candidate.kind) === 'structured-generation-http');
      const credentials = httpCandidates.map((candidate) => objectConfig(candidate.credentialSecret)).filter((secret) => stringConfig(secret.name));
      return [
        { name: 'ARCHIMANCY_STRUCTURED_GENERATION_SELECTION', value: `\${${selection.selector}}` },
        { name: 'ARCHIMANCY_STRUCTURED_GENERATION_ENDPOINT', value: structuredGenerationSelectedScalar(selection, (candidate) => candidate.endpoint, '') },
        { name: 'ARCHIMANCY_STRUCTURED_GENERATION_AUTHORIZATION', value: structuredGenerationSelectedScalar(selection, (candidate) => candidate.authorization, 'bearer') },
        { name: 'ARCHIMANCY_STRUCTURED_GENERATION_DEFAULT_PROFILE', value: structuredGenerationSelectedScalar(selection, (candidate) => candidate.defaultProfile, '') },
        ...(credentials.length > 0 ? [{
          name: 'ARCHIMANCY_STRUCTURED_GENERATION_API_KEY',
          valueFrom: { secretKeyRef: {
            name: structuredGenerationSelectedScalar(selection, (candidate) => objectConfig(candidate.credentialSecret).name, 'archimancy-structured-generation-unused'),
            key: structuredGenerationSelectedScalar(selection, (candidate) => objectConfig(candidate.credentialSecret).credentialKey ?? candidate.credentialKey, 'apiKey'),
            // A non-HTTP branch has no Secret by design. The generated worker
            // still fails closed at startup whenever the selected HTTP branch
            // declares credentials and Kubernetes did not resolve them.
            optional: true,
          } },
        }] : []),
      ];
    }
    if (provider.implementation !== 'structured-generation-http') return [];
    const secret = objectConfig(config.credentialSecret);
    const secretName = stringConfig(secret.name);
    // Resolve the alias for fail-closed graph validation; credential identity
    // itself is derived from the source binding so partial compiler views
    // cannot mint a second Secret.
    applicationStructuredGenerationAuthorityId(contract.graph, provider);
    const environmentCredential = applicationStructuredGenerationEnvironmentCredential(provider);
    return [
      { name: 'ARCHIMANCY_STRUCTURED_GENERATION_ENDPOINT', value: applicationGraphStringValue(config.endpoint) },
      { name: 'ARCHIMANCY_STRUCTURED_GENERATION_AUTHORIZATION', value: applicationGraphStringValue(config.authorization) || 'bearer' },
      ...(config.defaultProfile !== undefined ? [{ name: 'ARCHIMANCY_STRUCTURED_GENERATION_DEFAULT_PROFILE', value: applicationGraphStringValue(config.defaultProfile) }] : []),
      ...(secretName ? [{ name: 'ARCHIMANCY_STRUCTURED_GENERATION_API_KEY', valueFrom: { secretKeyRef: { name: secretName, key: stringConfig(config.credentialKey) || 'apiKey', optional: false } } }] : []),
      ...(!secretName && environmentCredential ? [{
        name: 'ARCHIMANCY_STRUCTURED_GENERATION_API_KEY',
        valueFrom: { secretKeyRef: {
          name: environmentCredential.secretName,
          key: environmentCredential.secretKey,
          optional: !environmentCredential.required,
        } },
      }] : []),
    ];
  });
}

function workflowCallableProviderEnvironment(
  contract: WorkflowContract,
  selectedProfile?: string,
): readonly Record<string, unknown>[] {
  const selectors = new Set(
    (contract.callableProviders ?? []).flatMap((provider) => {
      const profile = objectConfig(provider.config?.profile);
      const selector = stringConfig(profile.selectedBy);
      return selector ? [workflowProfileSelectorValue(selector)] : [];
    }),
  );
  if (selectors.size > 1) {
    throw new Error(
      `Workflow worker ${contract.worker.id} reaches callable providers selected by incompatible profiles: ${[...selectors].sort().join(', ')}.`,
    );
  }
  const [selector] = selectors;
  return selector
    ? [{
        name: 'ARCHIMANCY_PROFILE_VARIANT',
        value: selectedWorkflowProfileSelectorValue(
          contract,
          selectedProfile,
          selector,
          'callable provider',
        ),
      }]
    : [];
}

function workflowEngineProfileEnvironment(
  contract: WorkflowContract,
  selectedProfile?: string,
): readonly Record<string, unknown>[] {
  const profile = objectConfig(contract.providerConfig.profile);
  const selector = stringConfig(profile.selector);
  return selector
    ? [{
        name: 'ARCHIMANCY_PROFILE_VARIANT',
        value: selectedWorkflowProfileSelectorValue(
          contract,
          selectedProfile,
          workflowProfileSelectorValue(selector),
          'WorkflowEngine',
        ),
      }]
    : [];
}

function selectedWorkflowProfileSelectorValue(
  contract: WorkflowContract,
  selectedProfile: string | undefined,
  selector: string,
  owner: 'callable provider' | 'WorkflowEngine',
): string {
  if (selectedProfile && selector !== `\${schema.spec.profile}`) {
    throw new Error(
      `Workflow worker ${contract.worker.id} ${owner} selector ${selector} is incompatible with selected application profile authority schema.spec.profile.`,
    );
  }
  return selectedProfile ?? selector;
}

function selectedWorkflowAssemblyProfile(
  contract: WorkflowContract,
): string | undefined {
  const selectedProviders = (contract.privateProviderEffects?.providers ?? [])
    .filter(({ selectedBy }) => selectedBy === 'deployment.profile');
  if (selectedProviders.length === 0) return undefined;
  const selectedProfile = selectedApplicationProfileAuthority(contract.graph);
  if (!selectedProfile) {
    throw new Error(
      `Workflow worker ${contract.worker.id} has selected private providers without trusted selected-profile authority.`,
    );
  }
  if (selectedProviders.some(({ branches }) =>
    branches.length !== 1 || branches[0]?.variant !== selectedProfile)) {
    throw new Error(
      `Workflow worker ${contract.worker.id} private provider branch does not match trusted selected profile ${selectedProfile}.`,
    );
  }
  return selectedProfile;
}

function workflowProfileSelectorValue(selector: string): string {
  const normalized = selector.trim();
  const expression = /^\$\{(.+)\}$/u.exec(normalized)?.[1] ?? normalized;
  if (!/^schema\.spec(?:\.[A-Za-z_][A-Za-z0-9_]*)+$/u.test(expression)) {
    throw new Error(
      `Workflow callable provider profile selector ${JSON.stringify(selector)} cannot be lowered to a workload environment binding.`,
    );
  }
  return `\${${expression}}`;
}

export function workflowApplicationCursorSecret(
  contract: WorkflowContract,
): { readonly name: string; readonly key: string } | undefined {
  const sharedGatewayCandidates = new Map<string, { readonly name: string; readonly key: string }>();
  const httpReceiverCandidates = new Map<string, { readonly name: string; readonly key: string }>();
  for (const node of contract.graph.nodes) {
    if (
      node.kind !== 'gateway'
      || (node.materialization !== 'generatedDeployment'
        && node.materialization !== 'runtimeOnly')
      || !node.deployment
      || !node.cursorSecret
    ) continue;
    const gatewayNamespace = applicationGraphStringValue(
      node.cursorSecret.namespace ?? node.deployment.namespace,
    );
    const secretName = applicationGraphStringValue(node.cursorSecret.name);
    const secretKey = applicationGraphStringValue(node.cursorSecret.key);
    if (gatewayNamespace !== contract.namespace || !secretName || !secretKey) continue;
    if (node.visibility === 'internal') {
      if (node.inference === 'http-query-dependencies') {
        httpReceiverCandidates.set(`${secretName}\0${secretKey}`, { name: secretName, key: secretKey });
      }
      continue;
    }
    sharedGatewayCandidates.set(`${secretName}\0${secretKey}`, { name: secretName, key: secretKey });
  }
  const sharedGatewayCursor = sharedGatewayCandidates.size === 1
    ? [...sharedGatewayCandidates.values()][0]
    : sharedGatewayCandidates.size === 0 && httpReceiverCandidates.size === 1
      ? [...httpReceiverCandidates.values()][0]
      : undefined;

  const host = contract.graph.nodes.find(
    (node) => node.kind === 'provider' && node.interface === 'ApplicationHost',
  );
  if (host?.kind === 'provider') {
    const hostConfig = objectConfig(host.config?.host);
    const hostNamespace = applicationGraphStringValue(hostConfig.namespace)
      ?? applicationGraphStringValue(contract.graph.metadata.namespace)
      ?? 'default';
    if (hostNamespace === contract.namespace) {
      const hostName = stringConfig(hostConfig.name) || `${contract.graphName}-web`;
      const hostCursor = objectConfig(hostConfig.cursorSecret);
      const name = applicationGraphStringValue(hostCursor.name)
        ?? sharedGatewayCursor?.name
        ?? `${hostName}-gateway-cursor`;
      const key = applicationGraphStringValue(hostCursor.key)
        ?? sharedGatewayCursor?.key
        ?? 'key';
      return { name, key };
    }
  }
  if (sharedGatewayCursor) return sharedGatewayCursor;
  if (contract.queryEffects?.authorities.length === 1) {
    const authority = contract.queryEffects.authorities[0];
    if (authority) return { name: authority.name, key: authority.key };
  }
  return undefined;
}

function workflowCursorEnvironment(
  contract: WorkflowContract,
): readonly Record<string, unknown>[] {
  const cursorSecret = workflowApplicationCursorSecret(contract);
  if (!cursorSecret) return [];
  return [{
    name: 'ARCHIMANCY_CURSOR_SECRET',
    valueFrom: {
      secretKeyRef: {
        name: cursorSecret.name,
        key: cursorSecret.key,
      },
    },
  }];
}

/** A Kubernetes worker reads its Sagas' database through that provider's Secret, as every framework store does. */
function workflowSagaEnvironment(
  contract: WorkflowContract,
): readonly Record<string, unknown>[] {
  const [saga] = contract.sagas;
  if (!saga) return [];
  return applicationKubernetesDatabaseEnvironment(contract.graph, contract.namespace,
    applicationTransactionalDatabaseNodeId(contract.graph, saga.database.nodeId), 'ARCHIMANCY_SAGA_DATABASE_URL',
    `Workflow worker ${contract.worker.id} Saga store`);
}

const RIVET_POOL_LABEL_MAX = 63;

export interface WorkflowRivetPoolRouting {
  readonly defaultPool: string;
  readonly isSplit: boolean;
  readonly workerPools: Readonly<Record<string, string>>;
  readonly contractPools: Readonly<Record<string, string>>;
}

/**
 * Derives a deterministic DNS-label Rivet runner pool name for one workflow
 * worker group. Single-worker applications keep `basePool` unchanged; split
 * multi-worker applications keep `basePool` on the default worker group and
 * assign each named worker group a distinct `<basePool>-<workerSlug>` pool so
 * Rivet Engine routes every contract exclusively to envoys that register it.
 */
export function workflowWorkerRivetPoolName(
  basePool: string,
  worker: Pick<WorkflowContract['worker'], 'id' | 'name'>,
  totalWorkersOnProvider: number,
  defaultWorkerName?: string,
): string {
  const normalizedBase = kubernetesName(basePool) || 'workflows';
  if (totalWorkersOnProvider <= 1) return normalizedBase;
  const workerSlug = kubernetesName(worker.name);
  if (
    workerSlug === 'archimancy-workflows'
    || workerSlug === `archimancy-${normalizedBase}`
    || (defaultWorkerName !== undefined && workerSlug === kubernetesName(defaultWorkerName))
  ) {
    return normalizedBase;
  }
  const combined = `${normalizedBase}-${workerSlug}`;
  if (combined.length <= RIVET_POOL_LABEL_MAX) return combined;
  const hash = createHash('sha256').update(worker.id).digest('hex').slice(0, 8);
  const prefix = combined.slice(0, RIVET_POOL_LABEL_MAX - 9).replace(/-+$/u, '');
  return `${prefix}-${hash}`;
}

/**
 * Computes the complete split-worker pool assignment and `contract -> pool`
 * routing table for all Rivet workflow workers declared in `graph`.
 */
export function workflowRivetPoolRoutingFromGraph(
  graph: WorkflowContract['graph'],
  providerConfig: Readonly<Record<string, unknown>>,
): WorkflowRivetPoolRouting {
  const basePool = kubernetesName(stringConfig(providerConfig.pool) || 'workflows') || 'workflows';
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const allWorkers = graph.nodes
    .filter((node): node is WorkflowContract['worker'] => node.kind === 'workflowWorker')
    .sort((left, right) => left.id.localeCompare(right.id));
  const rivetWorkers = allWorkers.filter((worker) => {
    const provider = nodes.get(worker.workflowEngine.nodeId);
    return !provider || (provider.kind === 'provider' && provider.implementation === 'rivet-workflows');
  });
  const workers = rivetWorkers.length > 0 ? rivetWorkers : allWorkers;
  const defaultWorkerName = `${kubernetesName(graph.metadata.name)}-workflows`;
  const workerPools: Record<string, string> = Object.create(null);
  const usedPools = new Set<string>();
  for (const worker of workers) {
    let pool = workflowWorkerRivetPoolName(basePool, worker, workers.length, defaultWorkerName);
    if (usedPools.has(pool)) {
      const hash = createHash('sha256').update(worker.id).digest('hex').slice(0, 8);
      const prefix = pool.slice(0, RIVET_POOL_LABEL_MAX - 9).replace(/-+$/u, '');
      pool = `${prefix}-${hash}`;
    }
    usedPools.add(pool);
    workerPools[worker.id] = pool;
  }
  const contractEntries: Array<readonly [string, string]> = [];
  for (const worker of workers) {
    const pool = workerPools[worker.id] ?? basePool;
    for (const ref of worker.handlers) {
      const handler = nodes.get(ref.nodeId);
      if (handler?.kind === 'taskHandler') {
        const task = nodes.get(handler.task.nodeId);
        if (task?.kind === 'task') contractEntries.push([task.name, pool]);
      } else if (handler?.kind === 'workflowHandler') {
        const workflow = nodes.get(handler.workflow.nodeId);
        if (workflow?.kind === 'workflow') contractEntries.push([workflow.name, pool]);
      } else if (handler?.kind === 'saga') {
        contractEntries.push([handler.name, pool]);
      }
    }
  }
  contractEntries.sort(([left], [right]) => left.localeCompare(right));
  const contractPools: Record<string, string> = Object.create(null);
  for (const [contractName, pool] of contractEntries) {
    contractPools[contractName] = pool;
  }
  const distinctPools = [...usedPools].sort();
  const defaultPool = distinctPools.includes(basePool)
    ? basePool
    : (distinctPools[0] ?? basePool);
  return {
    defaultPool,
    isSplit: distinctPools.length > 1,
    workerPools,
    contractPools,
  };
}

/**
 * The `contractPools` option of an emitted Rivet workflow client: the workload's routing environment, else the
 * routing compiled from the graph. A caller then reaches a split worker set wherever the environment carries no
 * routing (Local projects none), as the compiled split workers themselves do.
 */
export function generatedRivetWorkflowContractPoolsOption(
  graph: WorkflowContract['graph'],
  providerConfig: Readonly<Record<string, unknown>>,
): string {
  const routing = workflowRivetPoolRoutingFromGraph(graph, providerConfig);
  const compiled = routing.isSplit && Object.keys(routing.contractPools).length > 0 ? routing.contractPools : undefined;
  return `...((contractPools) => contractPools ? { contractPools } : {})(parseRivetWorkflowContractPools(process.env.ARCHIMANCY_RIVET_WORKFLOW_CONTRACT_POOLS)${compiled ? ` ?? ${JSON.stringify(compiled)}` : ''}),`;
}

/**
 * The `workflowSharding` option of an emitted Rivet workflow worker or client:
 * reads opt-in `ARCHIMANCY_RIVET_WORKFLOW_SHARDS` (`1..100`) at runtime and
 * omits the field when unset so legacy per-run actors stay the default.
 */
export function generatedRivetWorkflowShardingOption(): string {
  return '...((workflowSharding) => workflowSharding ? { workflowSharding } : {})(resolveRivetWorkflowSharding()),';
}

export function workflowRivetEngineEnvironmentFromGraph(
  graph: WorkflowContract['graph'],
  providerConfig: Readonly<Record<string, unknown>>,
  worker?: Pick<WorkflowContract['worker'], 'id' | 'name'>,
): readonly Record<string, unknown>[] {
  const routing = workflowRivetPoolRoutingFromGraph(graph, providerConfig);
  const pool = worker ? (routing.workerPools[worker.id] ?? routing.defaultPool) : routing.defaultPool;
  const workflowNamespace = stringConfig(providerConfig.namespace);
  const completedRunRetentionMs = providerConfig.completedRunRetentionMs;
  if (
    completedRunRetentionMs !== undefined
    && completedRunRetentionMs !== false
    && (typeof completedRunRetentionMs !== 'number'
      || !Number.isSafeInteger(completedRunRetentionMs)
      || completedRunRetentionMs < 1)
  ) {
    throw new Error('WorkflowEngine.rivet({ completedRunRetentionMs }) must be a positive safe integer or false.');
  }
  const destroyExpiredIdempotencyActors = providerConfig.destroyExpiredIdempotencyActors;
  if (destroyExpiredIdempotencyActors !== undefined && typeof destroyExpiredIdempotencyActors !== 'boolean') {
    throw new Error('WorkflowEngine.rivet({ destroyExpiredIdempotencyActors }) must be a boolean.');
  }
  const actorRuntimeProvider = graph.nodes.find(
    (node) => node.kind === 'provider' && node.interface === 'ActorRuntime' && node.implementation === 'rivet-actors',
  );
  const rawActorConfig = actorRuntimeProvider?.kind === 'provider'
    ? objectConfig(actorRuntimeProvider.config)
    : {};
  const nestedActorConfig = objectConfig(rawActorConfig.actorRuntime);
  const actorConfig = Object.keys(nestedActorConfig).length > 0 ? nestedActorConfig : rawActorConfig;
  const endpoint = applicationGraphStringValue(actorConfig.endpoint) || stringConfig(actorConfig.endpoint);
  const rivetNamespace = applicationGraphStringValue(actorConfig.namespace) || stringConfig(actorConfig.namespace) || 'default';
  const token = objectConfig(actorConfig.token);
  const tokenSecret = Object.keys(objectConfig(token.secret)).length > 0
    ? objectConfig(token.secret)
    : objectConfig(actorConfig.tokenSecret);
  const tokenSecretName = applicationGraphStringValue(tokenSecret.name) || stringConfig(tokenSecret.name);
  const tokenSecretKey = stringConfig(tokenSecret.key) || stringConfig(token.key) || 'token';
  return [
    { name: 'ARCHIMANCY_WORKFLOW_ENGINE', value: 'rivet' },
    { name: 'ARCHIMANCY_RIVET_WORKFLOW_POOL', value: pool },
    ...(routing.isSplit && Object.keys(routing.contractPools).length > 0
      ? [{ name: 'ARCHIMANCY_RIVET_WORKFLOW_CONTRACT_POOLS', value: JSON.stringify(routing.contractPools) }]
      : []),
    ...(workflowNamespace ? [{ name: 'ARCHIMANCY_RIVET_WORKFLOW_NAMESPACE', value: workflowNamespace }] : []),
    ...(completedRunRetentionMs !== undefined
      ? [{ name: 'ARCHIMANCY_RIVET_COMPLETED_RUN_RETENTION_MS', value: String(completedRunRetentionMs) }]
      : []),
    ...(destroyExpiredIdempotencyActors !== undefined
      ? [{ name: 'ARCHIMANCY_RIVET_DESTROY_EXPIRED_IDEMPOTENCY_ACTORS', value: String(destroyExpiredIdempotencyActors) }]
      : []),
    ...(endpoint ? [{ name: 'ARCHIMANCY_RIVET_ENDPOINT', value: endpoint }] : []),
    ...(endpoint ? [{ name: 'ARCHIMANCY_RIVET_NAMESPACE', value: rivetNamespace }] : []),
    ...(tokenSecretName ? [{
      name: 'ARCHIMANCY_RIVET_TOKEN',
      valueFrom: { secretKeyRef: { name: tokenSecretName, key: tokenSecretKey } },
    }] : []),
  ];
}

function workflowRivetEngineEnvironment(contract: WorkflowContract): readonly Record<string, unknown>[] {
  return workflowRivetEngineEnvironmentFromGraph(contract.graph, contract.providerConfig, contract.worker);
}

export function workflowResources(contract: WorkflowContract, name: string, image: string, digest: string, _ownsProvider: boolean, privateConfiguration?: readonly ApplicationLocalPrivateConfiguration[]): GeneratedApplicationWorkflowResource[] {
  const labels = { 'app.kubernetes.io/name': name, 'app.kubernetes.io/component': 'workflow-worker', 'archimancy.com/graph': contract.graphName };
  const isRivetWorkflowEngine = contract.provider.implementation === 'rivet-workflows';
  const gatewayEnabled = contract.gatewayCallers.length > 0;
  const gatewayPort = contract.worker.deployment.healthPort + 1;
  const workerServiceAccount = `${name}-runtime`;
  const gatewayRbacName = `archimancy-workflow-gateway-${createHash('sha256')
    .update(`${contract.graphName}\0${contract.namespace}\0${name}`)
    .digest('hex')
    .slice(0, 16)}`;
  const workflowConnectionEnvironment = isRivetWorkflowEngine
    ? workflowRivetEngineEnvironment(contract)
    : [
        { name: 'HATCHET_CLIENT_HOST_PORT', value: workflowEngineSelectedScalar(contract, (branch) => branch.hostPort)
          ?? (stringConfig(contract.providerConfig.hostPort) || `hatchet-engine.${contract.namespace}.svc:7070`) },
        { name: 'HATCHET_CLIENT_API_URL', value: workflowEngineSelectedScalar(contract, (branch) => branch.apiUrl)
          ?? (stringConfig(contract.providerConfig.apiUrl) || `http://hatchet-api.${contract.namespace}.svc:8080`) },
        { name: 'HATCHET_CLIENT_TLS_STRATEGY', value: workflowEngineSelectedScalar(
          contract,
          (branch) => workflowTlsStrategy(branch.tls),
        ) ?? workflowTlsStrategy(contract.providerConfig.tls) },
      ];
  const workflowTokenSecret = workflowEngineSelectedScalar(
    contract,
    (branch) => branch.workerTokenSecret,
  ) ?? contract.workerTokenSecret;
  const workflowTokenKey = workflowEngineSelectedScalar(
    contract,
    (branch) => branch.tokenKey,
  ) ?? contract.tokenKey;
  const selectedProfile = selectedWorkflowAssemblyProfile(contract);
  const workerResources = generatedWorkflowWorkerResources(contract.worker.deployment);
  const privateProviderResources = workflowPrivateProviderResources({ ...contract, ...(privateConfiguration ? { privateConfiguration } : {}) });
  const taskObjectOperations = [...new Set(contract.objectEffects?.objects
    .filter(effect => effect.credentialsSource === 'pod-identity').flatMap(effect => effect.operations))].sort();
  const workloadResources: GeneratedApplicationWorkflowResource[] = [
    {
      apiVersion: 'apps/v1', kind: 'Deployment', metadata: {
        name, namespace: contract.namespace, labels,
        ...(taskObjectOperations.length ? { annotations: { [applicationEksProductTaskObjectOperationsAnnotation]: taskObjectOperations.join(',') } } : {}),
      }, spec: {
        replicas: contract.worker.deployment.replicas,
        selector: { matchLabels: labels },
        strategy: { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } },
        // The gateway authenticates callers with TokenReview, so the worker must reach the Kubernetes API.
        template: { metadata: { labels: { ...labels, ...(gatewayEnabled ? { [applicationKubernetesApiClientLabel]: applicationKubernetesApiClientLabelValue } : {}) }, annotations: { 'archimancy.com/digest': digest } }, spec: {
          ...(gatewayEnabled ? { serviceAccountName: workerServiceAccount } : {}),
          terminationGracePeriodSeconds: contract.worker.deployment.gracefulShutdownSeconds,
          topologySpreadConstraints: generatedHostnameTopologySpreadConstraints(labels),
          affinity: generatedPreferredHostnamePodAntiAffinity(labels),
          ...(isRivetWorkflowEngine ? {} : {
            initContainers: [{
              name: 'wait-for-workflow-credentials',
              image,
              imagePullPolicy: 'IfNotPresent',
              command: ['node', '--input-type=module', '-e', workflowCredentialPreflightScript],
              env: [
                ...workflowEngineProfileEnvironment(contract, selectedProfile),
                ...workflowConnectionEnvironment,
                { name: 'ARCHIMANCY_WORKFLOW_TOKEN_FILE', value: workflowTokenFile },
              ],
              volumeMounts: [{ name: 'workflow-token', mountPath: workflowTokenMountPath, readOnly: true }],
              resources: { requests: { cpu: '25m', memory: '64Mi' }, limits: { cpu: '250m', memory: '256Mi' } },
            }],
          }),
          containers: [{
            name: 'worker', image, imagePullPolicy: 'IfNotPresent', command: ['node', '/app/workflow-worker.mjs'],
            env: (isRivetWorkflowEngine ? withRivetSqliteMemoryBudgets : withNodeHeapCeiling)(uniqueWorkflowEnvironment([
              // The worker's shared PostgreSQL pool holds a connection per task and durable slot, plus a reserve.
              { name: applicationPostgresPoolMaxEnvironment, value: String(applicationPostgresWorkloadPoolCeiling(contract.worker.deployment)) },
              ...(isRivetWorkflowEngine
                ? []
                : [{ name: 'HATCHET_CLIENT_TOKEN', valueFrom: { secretKeyRef: { name: workflowTokenSecret, key: workflowTokenKey } } }]),
              ...(gatewayEnabled ? [{
                name: 'ARCHIMANCY_WORKFLOW_NAMESPACE',
                valueFrom: { fieldRef: { fieldPath: 'metadata.namespace' } },
              }, {
                name: 'ARCHIMANCY_WORKFLOW_POD_NAME',
                valueFrom: { fieldRef: { fieldPath: 'metadata.name' } },
              }] : []),
              ...workflowConnectionEnvironment,
              ...workflowEngineProfileEnvironment(contract, selectedProfile),
              ...workflowCallableProviderEnvironment(contract, selectedProfile),
              ...applicationCallableProviderEnvironment(
                contract.callableProviders ?? [],
                {
                  target: 'kubernetes',
                  namespace: contract.namespace,
                  ...(selectedProfile ? { profile: selectedProfile } : {}),
                },
              ),
              ...workflowCapabilityEnvironment(contract),
              ...workflowNativeAIEnvironment(contract),
              ...workflowOperationEnvironment(contract),
              ...(contract.invocationAuthorityDatabase ? [{
                name: contract.invocationAuthorityDatabase.connectionEnvName,
                valueFrom: { secretKeyRef: {
                  name: contract.invocationAuthorityDatabase.secretName,
                  key: contract.invocationAuthorityDatabase.secretKey,
                } },
              }] : []),
              ...workflowQueryEnvironment(contract),
              ...workflowFeedEnvironment(contract),
              ...workflowCursorEnvironment(contract),
              ...workflowProjectionEnvironment(contract),
							...workflowObjectEnvironment(contract),
              ...workflowActorEnvironment(contract),
              ...workflowSignalEnvironment(contract),
              ...workflowSagaEnvironment(contract),
              ...workflowProviderAccountingEnvironment(contract),
              ...workflowFunctionNativeTransactionEnvironment(contract),
              ...applicationSatelliteHubDiscoveryEnvironment(contract.graph, contract.namespace),
              ...privateProviderResources.environment,
            ]), workerResources),
            ...(privateProviderResources.mounts.length > 0
              ? { volumeMounts: privateProviderResources.mounts }
              : {}),
            ports: [
              { name: 'health', containerPort: contract.worker.deployment.healthPort },
              ...(gatewayEnabled ? [{ name: 'gateway', containerPort: gatewayPort }] : []),
            ],
            readinessProbe: { httpGet: { path: '/ready', port: 'health' }, periodSeconds: 5, timeoutSeconds: 5, failureThreshold: 6 },
            ...generatedLivenessWithStartupProbe({ httpGet: { path: '/live', port: 'health' }, periodSeconds: 10, timeoutSeconds: 5, failureThreshold: 6 }),
            resources: workerResources,
          }],
          ...((!isRivetWorkflowEngine || privateProviderResources.volumes.length > 0) ? {
            volumes: [
              ...(isRivetWorkflowEngine ? [] : [{
                name: 'workflow-token',
                secret: {
                  secretName: workflowTokenSecret,
                  items: [{ key: workflowTokenKey, path: 'token' }],
                },
              }]),
              ...privateProviderResources.volumes,
            ],
          } : {}),
        } },
      },
    },
    ...(workflowWorkerHasMultipleReplicas(contract.worker.deployment)
      ? [{ apiVersion: 'policy/v1', kind: 'PodDisruptionBudget', metadata: { name, namespace: contract.namespace, labels }, spec: { maxUnavailable: workflowWorkerMaxUnavailable(contract.worker.deployment.replicas), selector: { matchLabels: labels } } }]
      : []),
    workflowWorkerNetworkPolicy(contract, name, labels),
    ...(gatewayEnabled ? [
      {
        apiVersion: 'v1',
        kind: 'ServiceAccount',
        metadata: { name: workerServiceAccount, namespace: contract.namespace, labels },
        automountServiceAccountToken: true,
      },
      {
        apiVersion: 'rbac.authorization.k8s.io/v1',
        kind: 'ClusterRole',
        metadata: { name: gatewayRbacName, labels },
        rules: [{
          apiGroups: ['authentication.k8s.io'],
          resources: ['tokenreviews'],
          verbs: ['create'],
        }],
      },
      {
        apiVersion: 'rbac.authorization.k8s.io/v1',
        kind: 'ClusterRoleBinding',
        metadata: { name: gatewayRbacName, labels },
        roleRef: {
          apiGroup: 'rbac.authorization.k8s.io',
          kind: 'ClusterRole',
          name: gatewayRbacName,
        },
        subjects: [{
          kind: 'ServiceAccount',
          name: workerServiceAccount,
          namespace: contract.namespace,
        }],
      },
      {
        apiVersion: 'rbac.authorization.k8s.io/v1',
        kind: 'Role',
        metadata: { name: gatewayRbacName, namespace: contract.namespace, labels },
        rules: [{
          apiGroups: ['coordination.k8s.io'],
          resources: ['leases'],
          verbs: ['create', 'delete', 'get', 'list', 'update', 'patch'],
        }],
      },
      {
        apiVersion: 'rbac.authorization.k8s.io/v1',
        kind: 'RoleBinding',
        metadata: { name: gatewayRbacName, namespace: contract.namespace, labels },
        roleRef: {
          apiGroup: 'rbac.authorization.k8s.io',
          kind: 'Role',
          name: gatewayRbacName,
        },
        subjects: [{
          kind: 'ServiceAccount',
          name: workerServiceAccount,
          namespace: contract.namespace,
        }],
      },
      {
        apiVersion: 'v1',
        kind: 'Service',
        metadata: { name, namespace: contract.namespace, labels },
        spec: {
          selector: labels,
          trafficDistribution: 'PreferClose',
          ports: [{ name: 'gateway', port: gatewayPort, targetPort: 'gateway' }],
        },
      },
    ] : []),
  ];
  if (!isRivetWorkflowEngine && contract.worker.deployment.scaling.mode === 'kedaHatchetSlots') workloadResources.push(...workflowScalingResources(contract, name));
  return [
    ...conditionalWorkflowResources(workloadResources, applicationGraphBooleanCondition(contract.providerConfig.enabled)),
  ];
}

function workflowEngineSelectedScalar(
  contract: WorkflowContract,
  select: (branch: WorkflowCredentialProjectionBranch) => string,
): string | undefined {
  const profile = contract.workflowProfile;
  if (!profile) return undefined;
  const fallbackVariant = profile.variants[0];
  const fallbackBranch = fallbackVariant
    ? profile.projectionBranches.get(fallbackVariant)
    : undefined;
  if (!fallbackBranch) {
    throw new Error(`Workflow worker ${contract.worker.id} profile projection has no stable fallback.`);
  }
  const expression = [...profile.variants].reverse().reduce((otherwise, variant) => {
    const branch = profile.projectionBranches.get(variant);
    if (!branch) {
      throw new Error(`Workflow worker ${contract.worker.id} profile projection branch ${variant} is missing.`);
    }
    return `${profile.selectedBy} == ${JSON.stringify(variant)} ? ${workflowCelString(select(branch))} : (${otherwise})`;
  }, workflowCelString(select(fallbackBranch)));
  return `\${${expression}}`;
}

function workflowCelString(value: string): string {
  const trimmed = value.trim();
  return trimmed.startsWith('${') && trimmed.endsWith('}')
    ? trimmed.slice(2, -1)
    : JSON.stringify(value);
}

export function workflowPrivateProviderResources(
  contract: Pick<WorkflowContract, 'privateProviderEffects'> & {
    readonly worker: { readonly id: string };
    readonly namespace?: string;
    readonly executionTarget?: WorkflowContract['executionTarget'];
    readonly privateConfiguration?: readonly ApplicationLocalPrivateConfiguration[];
  },
): {
  readonly environment: readonly Record<string, unknown>[];
  readonly mounts: readonly Record<string, unknown>[];
  readonly volumes: readonly Record<string, unknown>[];
} {
  const providers = contract.privateProviderEffects?.providers ?? [];
  if (providers.length === 0) {
    return { environment: [], mounts: [], volumes: [] };
  }
  const selectors = new Set(providers.map(({ selectedBy }) => selectedBy));
  if (selectors.size !== 1) {
    throw new Error(
      `Workflow worker ${contract.worker.id} private providers require one profile discriminator.`,
    );
  }
  const selectedBy = providers[0]?.selectedBy;
  if (!selectedBy) {
    throw new Error(
      `Workflow worker ${contract.worker.id} private providers require one selected profile.`,
    );
  }
  const selectedAssemblyVariant = selectedBy === 'deployment.profile'
    ? providers[0]?.branches[0]?.variant
    : undefined;
  if (selectedBy === 'deployment.profile' && (!selectedAssemblyVariant
    || providers.some(provider => provider.branches.length !== 1
      || provider.branches[0]?.variant !== selectedAssemblyVariant))) {
    throw new Error(`Workflow worker ${contract.worker.id} private providers require one exact selected assembly branch.`);
  }
  const mounts: Record<string, unknown>[] = [];
  const volumes: Record<string, unknown>[] = [];
  const configurationEnvironment = new Map<string, Record<string, unknown>>();
  for (const provider of providers) {
    for (const branch of provider.branches) {
      if (contract.executionTarget === 'local' && contract.privateConfiguration !== undefined
        && (branch.runtime?.configuration?.length ?? 0) > 0) {
        if (!branch.runtime) throw new Error('LOCAL_PRIVATE_CONFIGURATION_CONTRACT_INVALID');
        assertApplicationLocalPrivateConfigurationCoverage(contract.privateConfiguration, provider.implementationId, branch.runtime);
      }
      for (const configuration of branch.runtime?.configuration ?? []) {
        if (contract.executionTarget === 'local' && contract.privateConfiguration !== undefined) continue;
        const source = configuration.kubernetes?.configMapKeyRef;
        if (!source) {
          if (configuration.required) {
            throw new Error(`Workflow worker ${contract.worker.id} private provider ${provider.provider.id} requires an explicit Kubernetes projection for ${configuration.reference}.`);
          }
          continue;
        }
        if (source.namespace && contract.namespace && source.namespace !== contract.namespace) {
          throw new Error(`Workflow worker ${contract.worker.id} private provider ${provider.provider.id} configuration ${configuration.reference} is in namespace ${source.namespace}, not ${contract.namespace}.`);
        }
        const environment = {
          name: configuration.reference,
          valueFrom: { configMapKeyRef: {
            name: source.name,
            key: source.key,
            optional: selectedBy !== 'deployment.profile' || !configuration.required,
          } },
        };
        const prior = configurationEnvironment.get(configuration.reference);
        if (prior && JSON.stringify(prior) !== JSON.stringify(environment)) {
          throw new Error(`Workflow worker ${contract.worker.id} private provider configuration ${configuration.reference} has conflicting Kubernetes projections.`);
        }
        configurationEnvironment.set(configuration.reference, environment);
      }
    }
    const credentialAliases = new Set(
      provider.branches.flatMap((branch) =>
        branch.runtime?.credentials.map(({ alias }) => alias) ?? []),
    );
    for (const alias of [...credentialAliases].sort()) {
      if (contract.executionTarget === 'local') {
        const branches = provider.branches.filter(branch => branch.runtime?.credentials.some(credential => credential.alias === alias));
        const native = branches.map(branch => {
          if (!branch.runtime) throw new Error('NATIVE_PRIVATE_CREDENTIAL_CONTRACT_INVALID');
          return nativePrivateCredentialSource(provider.implementationId, branch.runtime, alias);
        });
        if (native.some(reference => reference !== undefined)) {
          const [reference] = native;
          if (selectedBy !== 'deployment.profile' || branches.length !== 1 || !reference
            || branches[0]?.variant !== selectedAssemblyVariant
            || contract.namespace !== reference.namespace) {
            throw new Error('NATIVE_PRIVATE_CREDENTIAL_SELECTED_BRANCH_INVALID');
          }
          // Exact selected runtime/alias/Secret key coverage was rechecked by
          // registration. Omit only this matching Kubernetes credential mount.
          continue;
        }
      }
      const volumeName = privateProviderVolumeName(
        provider.provider.id,
        'credential',
        alias,
      );
      mounts.push({
        name: volumeName,
        mountPath: privateProviderMountDirectory(
          provider.provider.id,
          'credentials',
          alias,
        ),
        readOnly: true,
      });
      volumes.push({
        name: volumeName,
        secret: {
          secretName: privateProviderSelectedScalar(
            provider,
            (branch) => branch.runtime?.credentials.find(
              (candidate) => candidate.alias === alias,
            )?.secret.name,
            `archimancy-provider-unused-${volumeName.slice(-12)}`,
          ),
          optional: true,
          defaultMode: 0o444,
          items: [{
            key: privateProviderSelectedScalar(
              provider,
              (branch) => branch.runtime?.credentials.find(
                (candidate) => candidate.alias === alias,
              )?.key,
              'unused',
            ),
            path: 'value',
          }],
        },
      });
    }
    const postgresAliases = new Set(
      provider.branches.flatMap((branch) =>
        branch.postgres.map(({ alias }) => alias)),
    );
    for (const alias of [...postgresAliases].sort()) {
      const native = provider.branches.flatMap(branch => branch.postgres.filter(dependency => dependency.alias === alias)
        .flatMap(dependency => dependency.runtimeConnection ? [dependency.runtimeConnection] : []));
      if (native.length) {
        if (contract.executionTarget !== 'local' || new Set(native.map(slot => slot.environmentName)).size !== 1) {
          throw new Error(`Managed workload ${contract.worker.id} native private PostgreSQL slot ${alias} requires local execution.`);
        }
        const slot = native[0];
        if (!slot) throw new Error('Private PostgreSQL runtime slot is missing.');
        configurationEnvironment.set(slot.environmentName, { name: slot.environmentName, value: '' });
        continue;
      }
      const volumeName = privateProviderVolumeName(
        provider.provider.id,
        'postgres',
        alias,
      );
      mounts.push({
        name: volumeName,
        mountPath: privateProviderMountDirectory(
          provider.provider.id,
          'postgres',
          alias,
        ),
        readOnly: true,
      });
      volumes.push({
        name: volumeName,
        secret: {
          secretName: privateProviderSelectedScalar(
            provider,
            (branch) => branch.postgres.find(
              (candidate) => candidate.alias === alias,
            )?.secret?.name,
            `archimancy-provider-unused-${volumeName.slice(-12)}`,
          ),
          optional: true,
          defaultMode: 0o444,
          items: [{
            key: privateProviderSelectedScalar(
              provider,
              (branch) => branch.postgres.find(
                (candidate) => candidate.alias === alias,
            )?.secret?.key,
              'unused',
            ),
            path: 'value',
          }],
        },
      });
    }
  }
  return {
    environment: [{
      name: 'ARCHIMANCY_PROFILE_VARIANT',
      value: selectedAssemblyVariant ?? `\${${selectedBy}}`,
    }, ...[...configurationEnvironment.values()].sort((left, right) => String(left.name).localeCompare(String(right.name)))],
    mounts,
    volumes,
  };
}

function privateProviderSelectedScalar(
  provider: NonNullable<
    WorkflowContract['privateProviderEffects']
  >['providers'][number],
  select: (
    branch: NonNullable<
      WorkflowContract['privateProviderEffects']
    >['providers'][number]['branches'][number],
  ) => string | undefined,
  fallback: string,
): string {
  if (provider.selectedBy === 'deployment.profile') {
    if (provider.branches.length !== 1 || !provider.branches[0]) {
      throw new Error(`Selected assembly private provider ${provider.provider.id} requires one exact branch.`);
    }
    return select(provider.branches[0]) ?? fallback;
  }
  const otherwise = JSON.stringify(fallback);
  const expression = [...provider.branches].reverse().reduce(
    (current, branch) =>
      `${provider.selectedBy} == ${JSON.stringify(branch.variant)} ? ${JSON.stringify(select(branch) ?? fallback)} : (${current})`,
    otherwise,
  );
  return `\${${expression}}`;
}

function workflowActorEnvironment(contract: WorkflowContract): readonly Record<string, unknown>[] {
  return [
    ...(contract.actorEffects
      ? [{
          name: 'ARCHIMANCY_ACTOR_APPLICATION_ENDPOINT',
          value: contract.actorEffects.applicationEndpoint,
        }]
      : []),
    {
      name: 'ARCHIMANCY_INTERNAL_OPERATION_SECRET',
      valueFrom: {
        secretKeyRef: {
          name: `${kubernetesName(contract.graphName)}-internal-operation`,
          key: 'key',
          optional: false,
        },
      },
    },
  ];
}

function workflowNativeAIEnvironment(
  contract: WorkflowContract,
): readonly Record<string, unknown>[] {
  const nativeAI = contract.nativeAI;
  if (!nativeAI) return [];
  const selection = nativeAI.providerConfig.kind === 'application-provider-selection';
  const candidates = selection
    ? [
        ...Object.values(objectConfig(nativeAI.providerConfig.cases)).map(objectConfig),
        objectConfig(nativeAI.providerConfig.default),
      ]
    : [nativeAI.providerConfig];
  const managed = candidates.some(
    (candidate) => stringConfig(candidate.kind) === 'envoy-ai-gateway'
      && candidate.provision !== false,
  );
  const externalCredential = workflowNativeAIExternalCredential(
    nativeAI.providerConfig,
  );
  return [
    {
      name: nativeAI.state.runtime.connectionEnvName,
      valueFrom: {
        secretKeyRef: {
          name: nativeAI.state.runtime.secretName,
          key: nativeAI.state.runtime.secretKey,
          optional: false,
        },
      },
    },
    ...(selection
      ? [{
          name: 'ARCHIMANCY_NATIVE_AI_SELECTION',
          value: applicationGraphStringValue(nativeAI.providerConfig.selector),
        }]
      : []),
    ...(managed
      ? [{
          name: 'ARCHIMANCY_AI_GATEWAY_MANAGED_URL',
          value: applicationOptionalDeploymentOutputReference(
            `direct.${nativeAI.physicalProviderId}.envoy-ai-gateway`,
            'endpoint',
          ),
        }]
      : []),
    ...(externalCredential
      ? [{
          name: 'ARCHIMANCY_AI_GATEWAY_API_KEY',
          valueFrom: {
            secretKeyRef: externalCredential,
          },
        }]
      : []),
  ];
}

function workflowNativeAIExternalCredential(
  provider: Readonly<Record<string, unknown>>,
): Readonly<{
  name: string;
  key: string;
  optional: boolean;
}> | undefined {
  if (provider.kind !== 'application-provider-selection') {
    const credential = workflowNativeAILeafCredential(provider);
    if (!credential) return undefined;
    const name = applicationGraphStringValue(credential.name);
    const key = applicationGraphStringValue(credential.key);
    if (!name || !key) {
      throw new Error(
        'Native AI task external credential Secret name and key must be installation strings.',
      );
    }
    return { name, key, optional: false };
  }
  const selector = workflowNativeAIScalarExpression(provider.selector);
  const cases = Object.entries(objectConfig(provider.cases));
  const credentials = [
    ...cases.map(([, candidate]) =>
      workflowNativeAILeafCredential(objectConfig(candidate))),
    workflowNativeAILeafCredential(objectConfig(provider.default)),
  ];
  if (credentials.every((credential) => credential === undefined)) {
    return undefined;
  }
  const selected = (
    read: (credential: Readonly<{ name: unknown; key: unknown }>) => unknown,
    absent: string,
  ): string => {
    const serialize = (
      credential: Readonly<{ name: unknown; key: unknown }> | undefined,
    ) => workflowNativeAIScalarExpression(
      credential ? read(credential) : absent,
    );
    return `\${${cases.reduceRight(
      (current, [variant], index) =>
        `${selector} == ${JSON.stringify(variant)} ? ${serialize(credentials[index])} : (${current})`,
      serialize(credentials.at(-1)),
    )}}`;
  };
  return {
    name: selected(
      credential => credential.name,
      'archimancy-ai-credentials-unused',
    ),
    key: selected(credential => credential.key, 'apiKey'),
    optional: credentials.some((credential) => credential === undefined),
  };
}

function workflowNativeAILeafCredential(
  provider: Readonly<Record<string, unknown>>,
): Readonly<{ name: unknown; key: unknown }> | undefined {
  if (
    provider.kind !== 'envoy-ai-gateway'
    || provider.provision !== false
  ) {
    return undefined;
  }
  const credentials = Object.values(objectConfig(provider.models)).flatMap(
    (routeValue) => {
      const backends = objectConfig(routeValue).backends;
      const backend = objectConfig(Array.isArray(backends) ? backends[0] : undefined);
      const credential = objectConfig(backend.credentials);
      return credential.name === undefined
        ? []
        : [{ name: credential.name, key: credential.key ?? 'apiKey' }];
    },
  );
  if (credentials.length === 0) return undefined;
  const [first] = credentials;
  if (!first) return undefined;
  const identity = JSON.stringify([
    applicationGraphStringValue(first.name),
    applicationGraphStringValue(first.key),
  ]);
  if (credentials.some((credential) => JSON.stringify([
    applicationGraphStringValue(credential.name),
    applicationGraphStringValue(credential.key),
  ]) !== identity)) {
    throw new Error(
      'Native AI task external model routes must share one exact credential Secret name and key per provider branch.',
    );
  }
  return first;
}

function workflowNativeAIScalarExpression(value: unknown): string {
  const serialized = applicationGraphStringValue(value);
  if (serialized !== undefined) {
    const expression = /^\$\{(.+)\}$/u.exec(serialized)?.[1];
    return expression ?? JSON.stringify(serialized);
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return String(value);
  throw new Error(
    'Native AI task selected credential fields must be scalar installation values.',
  );
}

function workflowSignalEnvironment(
  contract: WorkflowContract,
): readonly Record<string, unknown>[] {
  const database = contract.signalEffects?.database;
  if (!database) return [];
  return [
    {
      name: 'ARCHIMANCY_SIGNAL_DATABASE_URL',
      valueFrom: {
        secretKeyRef: {
          name: database.secretName,
          key: database.secretKey,
        },
      },
    },
  ];
}

function workflowProviderAccountingEnvironment(
  contract: WorkflowContract,
): readonly Record<string, unknown>[] {
  const databases = new Map(
    (contract.providerAccountingEffects?.bindings ?? []).map(({ callModel }) => [
      callModel.runtime.connectionEnvName,
      callModel.runtime,
    ]),
  );
  return [...databases.values()].map((database) => ({
    name: database.connectionEnvName,
    valueFrom: {
      secretKeyRef: { name: database.secretName, key: database.secretKey },
    },
  }));
}

/** The database connection of every model a function-native task transaction opens. */
function workflowFunctionNativeTransactionEnvironment(
  contract: WorkflowContract,
): readonly Record<string, unknown>[] {
  const databases = new Map((contract.functionNativeTransactions ?? []).flatMap(transaction =>
    [transaction.primaryModel, ...transaction.models].map(model => [model.runtime.connectionEnvName, model.runtime] as const)));
  return [...databases.values()].map((database) => ({
    name: database.connectionEnvName,
    valueFrom: {
      secretKeyRef: { name: database.secretName, key: database.secretKey },
    },
  }));
}

function workflowObjectEnvironment(contract: WorkflowContract): readonly Record<string, unknown>[] {
	const effects = uniqueWorkflowObjectEffects(contract);
	if (effects.length === 0) return [];
	const first = effects[0];
	if (!first) return [];
	const config = first.config;
	const bucket = applicationGraphStringValue(config.bucket);
	const region = applicationGraphStringValue(config.region);
	if (!bucket || !region) throw new Error(`Workflow worker ${contract.worker.id} task ObjectStorage requires bucket and region values.`);
	const credentials = first.credentialsSecret;
	const credentialsName = applicationGraphStringValue(credentials.name);
	// Object stores are enabled by default. Only an explicitly disabled or
	// installation-selected store may omit its credential Secret while the
	// worker starts; an omitted switch must fail closed.
	const optionalCredentials = config.enabled === false || typeof config.enabled === 'string';
	const provisionedConnection = first.credentialsSource === 'pod-identity' ? undefined : workflowObjectBucketConnection(config);
	return uniqueWorkflowEnvironment([
		{ name: 'ARCHIMANCY_TASK_OBJECT_BUCKET', value: bucket },
		{ name: 'ARCHIMANCY_TASK_OBJECT_REGION', value: region },
		{ name: 'ARCHIMANCY_TASK_OBJECT_FORCE_PATH_STYLE', value: workflowEnvironmentScalar(config.forcePathStyle, 'false') },
		...(provisionedConnection && !applicationGraphStringValue(config.endpoint)
			? objectBucketConnectionEnvironment('ARCHIMANCY_TASK_OBJECT', provisionedConnection)
			: []),
		...(applicationGraphStringValue(config.endpoint) ? [{ name: 'ARCHIMANCY_TASK_OBJECT_ENDPOINT', value: applicationGraphStringValue(config.endpoint) }] : []),
		...(applicationGraphStringValue(config.prefix) ? [{ name: 'ARCHIMANCY_TASK_OBJECT_PREFIX', value: applicationGraphStringValue(config.prefix) }] : []),
		...effects.map((effect) => ({
			name: workflowObjectEnabledEnvironment(effect.store.id),
			value: workflowEnvironmentScalar(applicationGraphAllConditions(effect.store.enabled, effect.config.enabled), 'true'),
		})),
		...(credentialsName ? [
			{ name: 'AWS_ACCESS_KEY_ID', valueFrom: { secretKeyRef: { name: credentialsName, key: stringConfig(config.accessKeyIdKey) || 'AWS_ACCESS_KEY_ID', ...(optionalCredentials ? { optional: true } : {}) } } },
			{ name: 'AWS_SECRET_ACCESS_KEY', valueFrom: { secretKeyRef: { name: credentialsName, key: stringConfig(config.secretAccessKeyKey) || 'AWS_SECRET_ACCESS_KEY', ...(optionalCredentials ? { optional: true } : {}) } } },
			...(stringConfig(config.sessionTokenKey) ? [{ name: 'AWS_SESSION_TOKEN', valueFrom: { secretKeyRef: { name: credentialsName, key: stringConfig(config.sessionTokenKey), optional: true } } }] : []),
		] : []),
	]);
}

function workflowOperationEnvironment(contract: WorkflowContract): readonly Record<string, unknown>[] {
  const effects = contract.operationEffects;
  if (!effects) return [];
  const config = effects.eventLog.config ?? {};
  const databases = new Map(effects.operations.map(({ model }) => [model.runtime.connectionEnvName, model.runtime]));
  const rivet = applicationEventLogTransportSelection(effects.eventLog).kind === 'rivet';
  const environment: Record<string, unknown>[] = [
    { name: 'ARCHIMANCY_TASK_OPERATION_CONTEXT_SECRET', valueFrom: { secretKeyRef: { name: effects.contextSecret.name, key: effects.contextSecret.key } } },
    ...(rivet ? applicationRivetEventLogEnvironment(effects.eventLog) : [
      { name: 'ARCHIMANCY_NATS_SERVERS', value: applicationGraphJsonStringArray(workflowEventLogServers(config)) },
      { name: 'ARCHIMANCY_NATS_STREAM', value: applicationGraphStringValue(config.stream) || 'ARCHIMANCY_EVENTS' },
      { name: 'ARCHIMANCY_NATS_SUBJECT_PREFIX', value: applicationGraphStringValue(config.subjectPrefix) || 'archimancy' },
    ]),
    ...[...databases.values()].map((database) => ({ name: database.connectionEnvName, valueFrom: { secretKeyRef: { name: database.secretName, key: database.secretKey } } })),
  ];
  return [...environment, ...(rivet ? [] : applicationNatsCredentialEnvironment(applicationNatsConnectionSecret(config)))];
}

function workflowQueryEnvironment(contract: WorkflowContract): readonly Record<string, unknown>[] {
  const effects = contract.queryEffects;
  if (!effects) return [];
  return effects.authorities.map((authority) => ({ name: authority.environmentName, valueFrom: { secretKeyRef: { name: authority.name, key: authority.key } } }));
}

function workflowFeedEnvironment(contract: WorkflowContract): readonly Record<string, unknown>[] {
  const effects = contract.feedEffects;
  if (!effects) return [];
  const entries = new Map<string, Record<string, unknown>>();
  for (const { feed, environmentName } of effects.feeds) {
    if (entries.has(environmentName)) continue;
    entries.set(environmentName, {
      name: environmentName,
      value: applicationFeedWorkerServiceUrl(contract.graph, feed, contract.namespace),
    });
  }
  return [...entries.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([, entry]) => entry);
}

function workflowProjectionEnvironment(contract: WorkflowContract): readonly Record<string, unknown>[] {
  const effects = uniqueWorkflowProjectionEffects(contract);
  if (effects.length === 0) return [];
  const indexProviders = new Set(effects.map((effect) => effect.indexProvider.id));
  const objectProviders = new Set(effects.map((effect) => effect.objectProvider.id));
  if (indexProviders.size !== 1 || objectProviders.size !== 1) throw new Error(`Workflow worker ${contract.worker.id} projection rebuilds require one IndexStore and one ObjectStorage provider.`);
  const first = effects[0] as WorkflowTaskProjectionContract;
  const index = first.indexConfig;
  const authentication = objectConfig(index.authentication);
  const indexSecret = objectConfig(authentication.secret);
  const indexSecretName = applicationGraphStringValue(indexSecret.name);
  const authenticationMode = applicationGraphStringValue(authentication.mode);
  const dynamicAuthentication = applicationGraphBooleanCondition(authentication.mode);
  const object = first.objectConfig;
  const bucket = applicationGraphStringValue(object.bucket);
  const region = applicationGraphStringValue(object.region);
  if (!bucket || !region) throw new Error(`Workflow worker ${contract.worker.id} projection rebuild ObjectStorage requires bucket and region values.`);
  const credentials = objectConfig(object.credentialsSecret);
  const credentialsName = applicationGraphStringValue(credentials.name);
  const objectEnabled = workflowEnvironmentScalar(object.enabled, 'true');
  const optionalObjectCredentials = object.enabled === false || typeof object.enabled === 'string';
  const provisionedConnection = workflowObjectBucketConnection(object);
  return uniqueWorkflowEnvironment([
    ...effects.map((effect) => ({ name: effect.stream.database.connectionEnvName, valueFrom: { secretKeyRef: { name: effect.stream.database.secretName, key: effect.stream.database.secretKey } } })),
    { name: 'ARCHIMANCY_REBUILD_VALKEY_HOST', value: applicationGraphStringValue(index.host) || `${stringConfig(index.name) || 'valkey'}.${contract.namespace}.svc` },
    { name: 'ARCHIMANCY_REBUILD_VALKEY_PORT', value: workflowEnvironmentScalar(index.port, '6379') },
    ...((authenticationMode === 'password' || dynamicAuthentication) && indexSecretName ? [{ name: 'ARCHIMANCY_REBUILD_VALKEY_PASSWORD', valueFrom: { secretKeyRef: { name: indexSecretName, key: stringConfig(authentication.key) || 'password', ...(dynamicAuthentication ? { optional: true } : {}) } } }] : []),
    { name: 'ARCHIMANCY_REBUILD_OBJECT_ENABLED', value: objectEnabled },
    { name: 'ARCHIMANCY_REBUILD_OBJECT_BUCKET', value: bucket },
    { name: 'ARCHIMANCY_REBUILD_OBJECT_REGION', value: region },
    { name: 'ARCHIMANCY_REBUILD_OBJECT_FORCE_PATH_STYLE', value: workflowEnvironmentScalar(object.forcePathStyle, 'false') },
    ...(provisionedConnection && !applicationGraphStringValue(object.endpoint)
      ? objectBucketConnectionEnvironment('ARCHIMANCY_REBUILD_OBJECT', provisionedConnection)
      : []),
    ...(applicationGraphStringValue(object.endpoint) ? [{ name: 'ARCHIMANCY_REBUILD_OBJECT_ENDPOINT', value: applicationGraphStringValue(object.endpoint) }] : []),
    ...(applicationGraphStringValue(object.prefix) ? [{ name: 'ARCHIMANCY_REBUILD_OBJECT_PREFIX', value: applicationGraphStringValue(object.prefix) }] : []),
    ...(credentialsName ? [
      { name: 'AWS_ACCESS_KEY_ID', valueFrom: { secretKeyRef: { name: credentialsName, key: stringConfig(object.accessKeyIdKey) || 'AWS_ACCESS_KEY_ID', ...(optionalObjectCredentials ? { optional: true } : {}) } } },
      { name: 'AWS_SECRET_ACCESS_KEY', valueFrom: { secretKeyRef: { name: credentialsName, key: stringConfig(object.secretAccessKeyKey) || 'AWS_SECRET_ACCESS_KEY', ...(optionalObjectCredentials ? { optional: true } : {}) } } },
      ...(stringConfig(object.sessionTokenKey) ? [{ name: 'AWS_SESSION_TOKEN', valueFrom: { secretKeyRef: { name: credentialsName, key: stringConfig(object.sessionTokenKey), optional: true } } }] : []),
    ] : []),
  ]);
}

function workflowObjectBucketConnection(
  config: Readonly<Record<string, unknown>>,
): string | undefined {
  const provisioning = objectConfig(config.provisioning);
  const kind = applicationGraphStringValue(provisioning.kind);
  if (kind && kind !== 'object-bucket-claim') return undefined;
  return (
    applicationGraphStringValue(provisioning.claimName)
    || applicationGraphStringValue(config.name)
    || applicationGraphStringValue(objectConfig(config.credentialsSecret).name)
    || applicationGraphStringValue(config.bucket)
  );
}

function objectBucketConnectionEnvironment(
  prefix: string,
  configMapName: string,
): readonly Record<string, unknown>[] {
  return [
    {
      name: `${prefix}_HOST`,
      valueFrom: {
        configMapKeyRef: {
          name: configMapName,
          key: 'BUCKET_HOST',
        },
      },
    },
    {
      name: `${prefix}_PORT`,
      valueFrom: {
        configMapKeyRef: {
          name: configMapName,
          key: 'BUCKET_PORT',
        },
      },
    },
    {
      name: `${prefix}_ENDPOINT`,
      value: `http://$(${prefix}_HOST):$(${prefix}_PORT)`,
    },
  ];
}

function workflowEnvironmentScalar(value: unknown, fallback: string): string {
  if (typeof value === 'boolean' || typeof value === 'number') return String(value);
  const scalar = applicationGraphStringValue(value);
  if (!scalar) return fallback;
  const expression = /^\$\{([\s\S]+)\}$/.exec(scalar)?.[1];
  return expression ? `\${string(${expression})}` : scalar;
}

function uniqueWorkflowEnvironment(values: readonly Record<string, unknown>[]): readonly Record<string, unknown>[] {
  return generatedContainerEnvironment('Generated workflow worker', [['its runtime', values]]);
}


function workflowEventLogServers(config: Readonly<Record<string, unknown>>): readonly string[] {
  const configured = Array.isArray(config.servers) ? config.servers.map(applicationGraphStringValue).filter((value): value is string => Boolean(value)) : [];
  if (configured.length > 0) return configured;
  const name = applicationGraphStringValue(config.name) || 'archimancy-events';
  const namespace = applicationGraphStringValue(config.namespace);
  return [`nats://${name}${namespace ? `.${namespace}` : ''}.svc:4222`];
}

function conditionalWorkflowResources(
  resources: readonly GeneratedApplicationWorkflowResource[],
  includeWhen: string | undefined,
): GeneratedApplicationWorkflowResource[] {
  if (includeWhen === undefined || includeWhen === 'true') return [...resources];
  return resources.map((resource) => ({
    ...resource,
    metadata: {
      ...resource.metadata,
      annotations: {
        ...(objectConfig(resource.metadata.annotations)),
        'archimancy.com/include-when': includeWhen,
      },
    },
  }));
}

function workflowTlsStrategy(value: unknown): string {
  if (value === true) return 'tls';
  if (value === false || value === undefined) return 'none';
  const condition = applicationGraphBooleanCondition(value);
  if (!condition) throw new Error('WorkflowEngine tls must be a boolean or typed installation condition.');
  const expression = condition.startsWith('${') && condition.endsWith('}') ? condition.slice(2, -1) : condition;
  return `\${(${expression}) ? "tls" : "none"}`;
}

function workflowWorkerHasMultipleReplicas(deployment: WorkflowContract['worker']['deployment']): boolean {
  if (typeof deployment.replicas !== 'number') return true;
  if (deployment.replicas > 1) return true;
  return deployment.scaling.mode === 'kedaHatchetSlots' && deployment.scaling.maxReplicas > 1;
}

function workflowWorkerMaxUnavailable(replicas: number | string): number {
  if (typeof replicas === 'string') {
    const match = /^\$\{(.+)\}$/.exec(replicas);
    if (!match?.[1]) throw new Error(`Workflow worker replicas must be a finite number or serialized installation expression, received ${JSON.stringify(replicas)}.`);
  }
  // Never emit maxUnavailable: 0 — a zero disruption budget permanently blocks
  // node drains and cluster consolidation whenever replicas is 1.
  return 1;
}

function workflowWorkerNetworkPolicy(contract: WorkflowContract, name: string, labels: Readonly<Record<string, string>>): GeneratedApplicationWorkflowResource {
  const sameNamespaceEgress = contract.worker.deployment.egress === 'sameNamespace';
  if (sameNamespaceEgress && contract.gatewayCallers.length > 0) {
    throw new Error(
      `Workflow worker ${contract.worker.id} uses the private workflow gateway and must allow Kubernetes API egress for TokenReview; deployment.egress sameNamespace cannot express that authority without an installation-specific API CIDR.`,
    );
  }
  const gatewayPort = contract.worker.deployment.healthPort + 1;
  const gatewayIngress = contract.gatewayCallers.map((caller) => ({
    from: [{
      namespaceSelector: {
        matchLabels: { 'kubernetes.io/metadata.name': caller.namespace },
      },
      podSelector: {
        matchLabels: { 'app.kubernetes.io/name': caller.operator },
      },
    }],
    ports: [{ protocol: 'TCP', port: gatewayPort }],
  }));
  return {
    apiVersion: 'networking.k8s.io/v1',
    kind: 'NetworkPolicy',
    metadata: { name, namespace: contract.namespace, labels },
    spec: {
      podSelector: { matchLabels: labels },
      policyTypes: sameNamespaceEgress ? ['Ingress', 'Egress'] : ['Ingress'],
      ingress: [
        { ports: [{ protocol: 'TCP', port: contract.worker.deployment.healthPort }] },
        ...gatewayIngress,
      ],
      ...(sameNamespaceEgress ? {
        egress: [
          { to: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': contract.namespace } } }] },
          { to: [{ namespaceSelector: {}, podSelector: { matchLabels: { 'k8s-app': 'kube-dns' } } }], ports: [{ protocol: 'UDP', port: 53 }, { protocol: 'TCP', port: 53 }] },
        ],
      } : {}),
    },
  };
}

function workflowScalingResources(contract: WorkflowContract, name: string): GeneratedApplicationWorkflowResource[] {
  const scaling = contract.worker.deployment.scaling;
  if (scaling.mode !== 'kedaHatchetSlots') return [];
  const authName = `${name}-hatchet-metrics`;
  const tenantId = stringConfig(contract.providerConfig.tenantId);
  const apiUrl = stringConfig(contract.providerConfig.apiUrl) || `http://${contract.engineName}-api.${contract.namespace}.svc:8080`;
  const triggers = [...contract.tasks.map(({ task }) => task.name), ...contract.workflows.map(({ workflow }) => workflow.name)].map((contractName) => ({
    type: 'metrics-api',
    metadata: { targetValue: String(contract.worker.deployment.taskSlots), activationTargetValue: '1', url: `${apiUrl}/api/v1/tenants/${tenantId}/task-stats`, valueLocation: `${contractName}.queued.total`, authMode: 'bearer', timeout: '3000' },
    authenticationRef: { name: authName },
  }));
  return [
    { apiVersion: 'keda.sh/v1alpha1', kind: 'TriggerAuthentication', metadata: { name: authName, namespace: contract.namespace }, spec: { secretTargetRef: [{ parameter: 'token', name: contract.workerTokenSecret, key: contract.tokenKey }] } },
    { apiVersion: 'keda.sh/v1alpha1', kind: 'ScaledObject', metadata: { name, namespace: contract.namespace }, spec: { scaleTargetRef: { name }, pollingInterval: scaling.pollingIntervalSeconds, cooldownPeriod: 60, minReplicaCount: scaling.minReplicas, maxReplicaCount: scaling.maxReplicas, advanced: { horizontalPodAutoscalerConfig: { behavior: { scaleDown: { stabilizationWindowSeconds: 300 }, scaleUp: { stabilizationWindowSeconds: 0 } } } }, triggers } },
  ];
}

/**
 * Hatchet 1.24.3 starts heartbeats from a sibling worker-thread file resolved
 * through CommonJS __dirname. Generated workers are intentionally one
 * build-time-complete ESM artifact, so preserve the heartbeat protocol in the
 * main process instead of leaving a runtime filesystem/package dependency.
 */
