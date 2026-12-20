import type { ApplicationRuntimeEndpointDependency } from '@archimancy/deployment-contract';
import type { TypeKroCompositionRuntimeEndpointReference } from './typekro-artifact-contracts.js';

/** @internal The shared public-bundle projection for every owning workload emitter. */
export function typeKroRuntimeEndpointReferences(
  endpoints: readonly ApplicationRuntimeEndpointDependency[],
): readonly TypeKroCompositionRuntimeEndpointReference[] {
  return endpoints.map(({ nodeId, environmentName, requiredAt }) => ({ nodeId, environmentName, ...(requiredAt ? { requiredAt } : {}) }));
}
