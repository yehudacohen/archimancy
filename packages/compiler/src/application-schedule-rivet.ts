// typecast-file-boundary: validated scheduler configuration is narrowed to the portable graph object boundary.
import { createHash } from 'node:crypto';
import type { ApplicationGraph, ApplicationProviderNode } from '@archimancy/core';
import { applicationGraphStringValue } from './application-installation-values.js';

export interface ApplicationRivetScheduleBinding {
  readonly providerId: string;
  readonly scheduleIds: readonly string[];
  readonly endpoint?: string;
  readonly namespace: string;
  readonly pool: string;
  readonly tokenSecretName?: string;
  readonly tokenSecretKey?: string;
  readonly endpointEnvironment: string;
  readonly namespaceEnvironment: string;
  readonly poolEnvironment: string;
  readonly tokenEnvironment: string;
}

/**
 * Resolves the deployment/runtime contract for every directly selected Rivet
 * Scheduler. The schedule-control workload joins the Rivet Engine on the
 * scheduler's pool and projects canonical PostgreSQL schedule state into
 * hibernating per-instance Rivet schedule actors.
 */
export function applicationRivetScheduleBindings(
  graph: ApplicationGraph,
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws' = 'kubernetes',
): readonly ApplicationRivetScheduleBinding[] {
  const schedulesByProvider = new Map<string, string[]>();
  for (const node of graph.nodes) {
    if (node.kind !== 'schedule') continue;
    const current = schedulesByProvider.get(node.scheduler.nodeId) ?? [];
    current.push(node.definition.id);
    schedulesByProvider.set(node.scheduler.nodeId, current);
  }
  const providers = graph.nodes.filter(
    (provider): provider is ApplicationProviderNode =>
      provider.kind === 'provider'
      && provider.interface === 'Scheduler'
      && provider.implementation === 'rivet-scheduler'
      && (schedulesByProvider.get(provider.id)?.length ?? 0) > 0,
  ).sort((left, right) => left.id.localeCompare(right.id));
  const multiple = providers.length > 1;
  return providers.map((provider) =>
    rivetScheduleBinding(
      graph,
      provider,
      schedulesByProvider.get(provider.id) ?? [],
      executionTarget,
      multiple,
    ),
  );
}

/**
 * Emits Kubernetes container environment entries for Rivet Scheduler bindings
 * on the `schedule-control` workload (zero Hatchet env vars or secrets).
 */
export function applicationRivetScheduleEnvironment(
  bindings: readonly ApplicationRivetScheduleBinding[],
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws' = 'kubernetes',
): readonly Readonly<Record<string, unknown>>[] {
  if (executionTarget === 'local' || bindings.length === 0) return [];
  const entries: Record<string, unknown>[] = [];
  for (const binding of bindings) {
    if (binding.endpoint) {
      entries.push({ name: binding.endpointEnvironment, value: binding.endpoint });
    }
    entries.push({ name: binding.namespaceEnvironment, value: binding.namespace });
    entries.push({ name: binding.poolEnvironment, value: binding.pool });
    if (binding.tokenSecretName) {
      entries.push({
        name: binding.tokenEnvironment,
        valueFrom: {
          secretKeyRef: {
            name: binding.tokenSecretName,
            key: binding.tokenSecretKey ?? 'token',
          },
        },
      });
    }
  }
  return entries;
}

function rivetScheduleBinding(
  graph: ApplicationGraph,
  provider: ApplicationProviderNode,
  scheduleIds: readonly string[],
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws',
  multiple: boolean,
): ApplicationRivetScheduleBinding {
  const rawConfig = objectValue(provider.config);
  const nestedScheduler = objectValue(rawConfig.scheduler);
  const scheduler = Object.keys(nestedScheduler).length > 0 ? nestedScheduler : rawConfig;
  const schedulerKind = stringValue(scheduler.kind);
  if (schedulerKind && schedulerKind !== 'rivet-scheduler') {
    throw new Error(
      `Scheduler provider ${provider.id} is classified as rivet-scheduler but has incompatible scheduler configuration ${schedulerKind}.`,
    );
  }
  const actorRuntimeProvider = graph.nodes.find(
    (node): node is ApplicationProviderNode =>
      node.kind === 'provider'
      && node.interface === 'ActorRuntime'
      && node.implementation === 'rivet-actors',
  );
  const rawActorConfig = actorRuntimeProvider ? objectValue(actorRuntimeProvider.config) : {};
  const nestedActorConfig = objectValue(rawActorConfig.actorRuntime);
  const actorConfig = Object.keys(nestedActorConfig).length > 0 ? nestedActorConfig : rawActorConfig;
  const endpoint = applicationGraphStringValue(actorConfig.endpoint) ?? stringValue(actorConfig.endpoint);
  const actorNamespace = applicationGraphStringValue(actorConfig.namespace)
    ?? stringValue(actorConfig.namespace)
    ?? 'default';
  const namespace = applicationGraphStringValue(scheduler.namespace)
    ?? stringValue(scheduler.namespace)
    ?? actorNamespace;
  const pool = applicationGraphStringValue(scheduler.pool)
    ?? stringValue(scheduler.pool)
    ?? 'schedules';
  const token = objectValue(actorConfig.token);
  const tokenSecret = Object.keys(objectValue(token.secret)).length > 0
    ? objectValue(token.secret)
    : objectValue(actorConfig.tokenSecret);
  const tokenSecretName = applicationGraphStringValue(tokenSecret.name) ?? stringValue(tokenSecret.name);
  const tokenSecretKey = stringValue(tokenSecret.key) ?? stringValue(token.key) ?? 'token';
  const digest = createHash('sha256').update(provider.id).digest('hex').slice(0, 12).toUpperCase();
  const usePlainEnv = !multiple || executionTarget === 'local';
  return Object.freeze({
    providerId: provider.id,
    scheduleIds: Object.freeze([...scheduleIds].sort()),
    ...(endpoint ? { endpoint } : {}),
    namespace,
    pool,
    ...(tokenSecretName ? { tokenSecretName, tokenSecretKey } : {}),
    endpointEnvironment: usePlainEnv ? 'ARCHIMANCY_RIVET_ENDPOINT' : `ARCHIMANCY_RIVET_SCHEDULER_ENDPOINT_${digest}`,
    namespaceEnvironment: usePlainEnv ? 'ARCHIMANCY_RIVET_NAMESPACE' : `ARCHIMANCY_RIVET_SCHEDULER_NAMESPACE_${digest}`,
    poolEnvironment: usePlainEnv ? 'ARCHIMANCY_RIVET_SCHEDULER_POOL' : `ARCHIMANCY_RIVET_SCHEDULER_POOL_${digest}`,
    tokenEnvironment: usePlainEnv ? 'ARCHIMANCY_RIVET_TOKEN' : `ARCHIMANCY_RIVET_SCHEDULER_TOKEN_${digest}`,
  });
}

function objectValue(value: unknown): Readonly<Record<string, unknown>> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>>
    : {};
}

function stringValue(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value.trim() : undefined;
}
