import type { ApplicationGraph, ApplicationProviderNode, JsonObject } from '@archimancy/core';

function isJsonRecord(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function kubernetesProviderImplementation(
  node: ApplicationProviderNode,
): string {
  if (node.implementation === 'target-selected') {
    return node.interface === 'ActorRuntime'
      ? 'celld-actors'
      : node.interface === 'Scheduler'
        ? 'kubernetes-cronjob-scheduler'
        : node.implementation;
  }
  if (node.implementation !== 'application-target-provider-selection') {
    return node.implementation;
  }
  const targetSelection = isJsonRecord(node.config?.targetSelection) ? node.config.targetSelection : undefined;
  const targets = isJsonRecord(targetSelection?.targets) ? targetSelection.targets : undefined;
  const kubernetes = isJsonRecord(targets?.kubernetes) ? targets.kubernetes : undefined;
  return typeof kubernetes?.implementation === 'string' && kubernetes.implementation.length > 0
    ? kubernetes.implementation
    : node.implementation;
}

export function requiresOwnedCelldOperator(graph: ApplicationGraph): boolean {
  const actorRuntimes = graph.nodes.filter((node): node is ApplicationProviderNode =>
    node.kind === 'provider' && node.interface === 'ActorRuntime');
  if (actorRuntimes.length === 0) return graph.nodes.some((node) => node.kind === 'actor');
  const celldRuntimes = actorRuntimes.filter((node) =>
    kubernetesProviderImplementation(node) === 'celld-actors');
  if (celldRuntimes.length === 0) return false;
  return celldRuntimes.some((runtime) => {
    const targetSelection = runtime.implementation === 'application-target-provider-selection'
      && isJsonRecord(runtime.config?.targetSelection)
      ? runtime.config.targetSelection
      : undefined;
    const targets = isJsonRecord(targetSelection?.targets) ? targetSelection.targets : undefined;
    const kubernetes = isJsonRecord(targets?.kubernetes) ? targets.kubernetes : undefined;
    const selectedTargetConfig = isJsonRecord(kubernetes?.config) ? kubernetes.config : runtime.config;
    const config = isJsonRecord(selectedTargetConfig?.actorRuntime) ? selectedTargetConfig.actorRuntime : selectedTargetConfig;
    const authored = isJsonRecord(config?.operator) ? config.operator : undefined;
    const operator = isJsonRecord(authored?.implementation) ? authored.implementation : authored;
    return operator?.kind !== 'external-celld-operator';
  });
}
