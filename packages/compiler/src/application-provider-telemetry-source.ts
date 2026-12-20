import type { ApplicationCallableProviderBinding } from '@archimancy/core';

/**
 * Refuses call-first (`receivesCall`) provider operations in any generated
 * worker binding path (streams, agents, HTTP, workflows, fetch gateways, jobs,
 * schedules): those operations run only where a runtime binds the provider
 * in-process (such as a satellite).
 */
export function assertGeneratedWorkerProviderOperation(
  binding: ApplicationCallableProviderBinding,
  ownerLabel: string,
): void {
  if (binding.operation?.runtime?.receivesCall) {
    throw new Error(
      `${ownerLabel} provider operation ${binding.provider.interface}.${binding.operation.member} takes its call first (receivesCall): it runs where a runtime binds the provider in-process, such as a satellite, not in a generated worker.`,
    );
  }
}

/**
 * Emits the single framework-owned wrapper around an actual generated provider
 * operation. Discovery and placement stay inert; invoking this value opens the
 * provider-attempt boundary.
 */
export function generatedApplicationProviderOperationValue(
  binding: ApplicationCallableProviderBinding,
  callable: string,
): string {
  if (!binding.operation) {
    throw new Error(
      `Provider binding ${binding.identifier} has no callable operation to instrument.`,
    );
  }
  assertGeneratedWorkerProviderOperation(binding, `Generated worker binding ${binding.identifier}`);
  return `instrumentApplicationProviderOperation(${JSON.stringify({
    interface: binding.provider.interface,
    nodeId: binding.provider.nodeId,
    member: binding.operation.member,
  })}, ${callable})`;
}
