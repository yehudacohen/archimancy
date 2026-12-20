// typecast-file-boundary: validated scheduler configuration is narrowed to the portable graph object boundary.
import { createHash } from 'node:crypto';
import type { ApplicationGraph, ApplicationProviderNode } from '@archimancy/core';
import {
  applicationGraphBooleanCondition,
  applicationGraphStringValue,
  validateApplicationWorkflowTokenSecretReference,
} from './application-installation-values.js';
import {
  selectedApplicationAssemblyProviderAuthority,
  selectedApplicationProfileAuthorityKind,
} from './application-profile-authority.js';
import { validateWorkflowEngineCredentialBinding } from './application-workflows/contracts.js';
import { kubernetesName } from './kubernetes-naming.js';

export interface ApplicationHatchetScheduleBinding {
  readonly providerId: string;
  readonly scheduleIds: readonly string[];
  readonly namespace: string;
  readonly hostPort: string;
  readonly apiUrl: string;
  readonly tlsStrategy: string;
  readonly workerTokenSecret: string;
  readonly tokenKey: string;
  readonly tokenMountName: string;
  readonly tokenMountPath: string;
  readonly tokenFile: string;
  readonly hostPortEnvironment: string;
  readonly apiUrlEnvironment: string;
  readonly tlsEnvironment: string;
  readonly tokenEnvironment: string;
}

/**
 * Resolves the deployment/runtime contract for every directly selected shared
 * Hatchet Scheduler. The application host remains the callback execution
 * boundary; these bindings expose only the provider connection needed to
 * converge and receive delivery projections.
 */
export function applicationHatchetScheduleBindings(
  graph: ApplicationGraph,
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws' = 'kubernetes',
): readonly ApplicationHatchetScheduleBinding[] {
  const schedulesByProvider = new Map<string, string[]>();
  for (const node of graph.nodes) {
    if (node.kind !== 'schedule') continue;
    const current = schedulesByProvider.get(node.scheduler.nodeId) ?? [];
    current.push(node.definition.id);
    schedulesByProvider.set(node.scheduler.nodeId, current);
  }
  return graph.nodes.flatMap((provider) => {
    if (
      provider.kind !== 'provider'
      || provider.interface !== 'Scheduler'
      || provider.implementation !== 'hatchet-scheduler'
    ) return [];
    const scheduleIds = schedulesByProvider.get(provider.id);
    if (!scheduleIds || scheduleIds.length === 0) return [];
    return [hatchetScheduleBinding(graph, provider, scheduleIds, executionTarget)];
  }).sort((left, right) => left.providerId.localeCompare(right.providerId));
}

function hatchetScheduleBinding(
  graph: ApplicationGraph,
  provider: ApplicationProviderNode,
  scheduleIds: readonly string[],
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws',
): ApplicationHatchetScheduleBinding {
  const scheduler = objectValue(provider.config?.scheduler);
  if (stringValue(scheduler.kind) !== 'hatchet-scheduler') {
    throw new Error(
      `Scheduler provider ${provider.id} is classified as hatchet-scheduler but has no matching scheduler configuration.`,
    );
  }
  const selectedAssembly = selectedApplicationProfileAuthorityKind(graph) === 'assembly';
  const sharedWorkflowEngines = graph.nodes.filter(
    (node): node is ApplicationProviderNode =>
      node.kind === 'provider'
      && node.interface === 'WorkflowEngine'
      && node.implementation === 'hatchet'
      && !node.config?.qualification,
  );
  if (selectedAssembly) {
    if (sharedWorkflowEngines.length !== 1) {
      throw new Error(
        `Scheduler provider ${provider.id} requires exactly one selected application assembly Hatchet WorkflowEngine provider before scheduler projection.`,
      );
    }
    const selectedWorkflowEngine = sharedWorkflowEngines[0];
    if (!selectedWorkflowEngine
      || !selectedApplicationAssemblyProviderAuthority(graph, selectedWorkflowEngine.id)) {
      throw new Error(
        `Scheduler provider ${provider.id} selected application assembly Hatchet WorkflowEngine provider is missing or foreign.`,
      );
    }
  }
  const sharedWorkflowEngine = sharedWorkflowEngines[0];
  // Do not inspect or project an explicit scheduler dependency until the
  // selected assembly's concrete shared WorkflowEngine has been authenticated.
  const explicitWorkflowEngine = objectValue(scheduler.workflowEngine);
  if (sharedWorkflowEngine
    && Object.keys(explicitWorkflowEngine).length > 0
    && selectedAssembly) {
    validateSelectedAssemblyWorkflowEngineAgreement(
      explicitWorkflowEngine,
      sharedWorkflowEngine.config ?? {},
      provider.id,
    );
  }
  // A target-free assembly has one application-authored WorkflowEngine owner.
  // Even a compatible partial scheduler object must not replace its selected
  // connection defaults, so project the validated shared provider wholesale.
  const workflowEngine = sharedWorkflowEngine && selectedAssembly
    ? objectValue(sharedWorkflowEngine.config)
    : Object.keys(explicitWorkflowEngine).length > 0
      ? explicitWorkflowEngine
      : objectValue(sharedWorkflowEngine?.config);
  const workflowKind = stringValue(workflowEngine.kind);
  if (workflowKind && workflowKind !== 'hatchet') {
    throw new Error(
      `Scheduler provider ${provider.id} requires a Hatchet workflowEngine dependency; received ${workflowKind}.`,
    );
  }
  const namespace = applicationGraphStringValue(workflowEngine.namespace)
    ?? applicationGraphStringValue(graph.metadata.namespace)
    ?? 'default';
  const engineName = kubernetesName(
    applicationGraphStringValue(workflowEngine.name) ?? 'archimancy-hatchet',
  );
  validateApplicationWorkflowTokenSecretReference(
    workflowEngine.workerTokenSecret,
    `Scheduler provider ${provider.id} WorkflowEngine workerTokenSecret`,
  );
  const workerToken = objectValue(workflowEngine.workerTokenSecret);
  const explicitWorkerToken = applicationGraphStringValue(workerToken.name);
  const workerTokenSecret = explicitWorkerToken
    ?? (workflowEngine.provision === false ? `${engineName}-worker` : 'hatchet-client-config');
  const workerTokenNamespace = applicationGraphStringValue(workerToken.namespace) ?? namespace;
  if (workerTokenNamespace !== namespace) {
    throw new Error(
      `Scheduler provider ${provider.id} worker token Secret ${workerTokenSecret} is in ${workerTokenNamespace}, but its Hatchet client boundary is ${namespace}.`,
    );
  }
  if (sharedWorkflowEngine) {
    validateWorkflowEngineCredentialBinding(
      graph,
      sharedWorkflowEngine,
      namespace,
      `Scheduler provider ${provider.id}`,
      executionTarget,
    );
  }
  const tokenKey = applicationGraphStringValue(workflowEngine.tokenKey)
    ?? (explicitWorkerToken || workflowEngine.provision !== false
      ? 'HATCHET_CLIENT_TOKEN'
      : 'token');
  const digest = createHash('sha256').update(provider.id).digest('hex').slice(0, 12);
  const tokenMountName = `scheduler-token-${digest}`;
  const tokenMountPath = `/var/run/secrets/archimancy/schedulers/${digest}`;
  const environmentSuffix = digest.toUpperCase();
  return Object.freeze({
    providerId: provider.id,
    scheduleIds: Object.freeze([...scheduleIds].sort()),
    namespace,
    hostPort: applicationGraphStringValue(workflowEngine.hostPort)
      ?? `hatchet-engine.${namespace}.svc:7070`,
    apiUrl: applicationGraphStringValue(workflowEngine.apiUrl)
      ?? `http://hatchet-api.${namespace}.svc:8080`,
    tlsStrategy: hatchetTlsStrategy(workflowEngine.tls),
    workerTokenSecret,
    tokenKey,
    tokenMountName,
    tokenMountPath,
    tokenFile: `${tokenMountPath}/token`,
    hostPortEnvironment: executionTarget === 'local' ? 'HATCHET_CLIENT_HOST_PORT' : `ARCHIMANCY_HATCHET_SCHEDULER_HOST_${environmentSuffix}`,
    apiUrlEnvironment: executionTarget === 'local' ? 'HATCHET_CLIENT_API_URL' : `ARCHIMANCY_HATCHET_SCHEDULER_API_${environmentSuffix}`,
    tlsEnvironment: executionTarget === 'local' ? 'HATCHET_CLIENT_TLS_STRATEGY' : `ARCHIMANCY_HATCHET_SCHEDULER_TLS_${environmentSuffix}`,
    tokenEnvironment: executionTarget === 'local' ? 'HATCHET_CLIENT_TOKEN' : `ARCHIMANCY_HATCHET_SCHEDULER_TOKEN_${environmentSuffix}`,
  });
}

function validateSelectedAssemblyWorkflowEngineAgreement(
  explicit: Readonly<Record<string, unknown>>,
  selected: Readonly<Record<string, unknown>>,
  schedulerId: string,
): void {
  const namespace = stringValue(selected.namespace) ?? 'default';
  const name = stringValue(selected.name) ?? 'archimancy-hatchet';
  const selectedSecret = objectValue(selected.workerTokenSecret);
  const expected: Readonly<Record<string, unknown>> = {
    kind: stringValue(selected.kind) ?? 'hatchet',
    name,
    namespace,
    provision: selected.provision,
    mode: selected.mode,
    hostPort: stringValue(selected.hostPort) ?? `hatchet-engine.${namespace}.svc:7070`,
    apiUrl: stringValue(selected.apiUrl) ?? `http://hatchet-api.${namespace}.svc:8080`,
    tls: selected.tls === true,
    tokenKey: stringValue(selected.tokenKey)
      ?? (Object.keys(selectedSecret).length > 0 || selected.provision !== false
        ? 'HATCHET_CLIENT_TOKEN' : 'token'),
  };
  for (const field of [
    'kind', 'name', 'namespace', 'provision', 'mode',
    'hostPort', 'apiUrl', 'tls', 'tokenKey',
  ] as const) {
    if (explicit[field] !== undefined && expected[field] !== undefined
      && (field === 'tls' ? explicit[field] === true : explicit[field]) !== expected[field]) {
      throw new Error(
        `Scheduler provider ${schedulerId} declares WorkflowEngine ${field} independently from the selected application assembly provider.`,
      );
    }
  }
  const expectedSecret = {
    apiVersion: applicationGraphStringValue(selectedSecret.apiVersion) ?? 'v1',
    kind: applicationGraphStringValue(selectedSecret.kind) ?? 'Secret',
    name: applicationGraphStringValue(selectedSecret.name)
      ?? (selected.provision === false ? `${name}-worker` : 'hatchet-client-config'),
    namespace: applicationGraphStringValue(selectedSecret.namespace) ?? namespace,
  };
  const explicitSecret = objectValue(explicit.workerTokenSecret);
  for (const field of ['apiVersion', 'kind', 'name', 'namespace'] as const) {
    if (explicitSecret[field] !== undefined && explicitSecret[field] !== expectedSecret[field]) {
      throw new Error(
        `Scheduler provider ${schedulerId} declares WorkflowEngine worker Secret ${field} independently from the selected application assembly provider.`,
      );
    }
  }
}

function hatchetTlsStrategy(value: unknown): string {
  if (value === true) return 'tls';
  if (value === false || value === undefined) return 'none';
  const condition = applicationGraphBooleanCondition(value);
  if (!condition) {
    throw new Error(
      'Hatchet Scheduler workflowEngine.tls must be boolean or an installation expression.',
    );
  }
  const expression = /^\$\{(.+)\}$/u.exec(condition)?.[1];
  if (expression) return `\${(${expression}) ? "tls" : "none"}`;
  return condition === 'true' ? 'tls' : 'none';
}

function objectValue(value: unknown): Readonly<Record<string, unknown>> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : {};
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}

