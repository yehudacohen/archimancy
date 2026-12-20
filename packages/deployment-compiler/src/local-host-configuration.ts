import type { ApplicationImplementationPlan, ApplicationImplementationPlanNode, JsonObject, JsonValue } from '@archimancy/core';
import { digestApplicationImplementationConfiguration } from '@archimancy/deployment-contract/value-digest';

/** Configuration the Local host supplies: the Docker context of an environment whose program names none. */
export const applicationLocalHostDockerContextKey = 'ARCHIMANCY_LOCAL_DOCKER_CONTEXT';
/** Configuration the Local host supplies: a JSON array of the event logs a retained environment created fixed-capacity. */
export const applicationLocalHostFixedCapacityEventLogsKey = 'ARCHIMANCY_LOCAL_FIXED_CAPACITY_EVENT_LOGS';

/** The only size a fixed-capacity Local volume has. */
const fixedCapacityStorageSize = '1Gi';

/**
 * Completes a selected plan with what the Local host supplies, before anything is derived from it, so the plan names
 * exactly what runs. A `Database.postgres.local` without a context gets the host's Docker context. An
 * `EventLog.jetStream` without a size keeps the fixed-capacity volume its retained environment was created with.
 * A retained environment's plan is therefore the one it was created under, whichever Local defaults created it.
 * Without the host's configuration, and for anything the program names itself, the plan is returned unchanged.
 */
export function completeApplicationLocalHostConfiguration(
  plan: ApplicationImplementationPlan,
  configuration: Readonly<Record<string, string | undefined>> | undefined,
): ApplicationImplementationPlan {
  const context = configuration?.[applicationLocalHostDockerContextKey];
  const fixedCapacity = new Set(fixedCapacityEventLogs(configuration?.[applicationLocalHostFixedCapacityEventLogsKey]));
  let completed = false;
  const implementations = plan.implementations.map(implementation => {
    const value = implementation.configuration;
    if (!isJsonObject(value) || implementation.identity.provider.package !== '@archimancy/archimancy') return implementation;
    const providerExport = implementation.identity.provider.export;
    const next = providerExport === 'Database.postgres.local' && value.context === undefined && context
      ? { ...value, context }
      : providerExport === 'EventLog.jetStream' && value.storageSize === undefined && fixedCapacity.has(implementation.id)
        ? { ...value, storageSize: fixedCapacityStorageSize }
        : undefined;
    if (!next) return implementation;
    completed = true;
    return completedImplementation(implementation, next);
  });
  return completed ? { ...plan, implementations } : plan;
}

function completedImplementation(implementation: ApplicationImplementationPlanNode, configuration: JsonObject): ApplicationImplementationPlanNode {
  return { ...implementation, configuration,
    identity: { ...implementation.identity, configurationDigest: digestApplicationImplementationConfiguration(configuration) } };
}

function fixedCapacityEventLogs(value: string | undefined): readonly string[] {
  if (!value) return [];
  const parsed: unknown = JSON.parse(value);
  if (!Array.isArray(parsed) || parsed.some(entry => typeof entry !== 'string')) {
    throw new Error(`${applicationLocalHostFixedCapacityEventLogsKey} must be a JSON array of implementation ids.`);
  }
  return parsed;
}

function isJsonObject(value: JsonValue): value is JsonObject {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
