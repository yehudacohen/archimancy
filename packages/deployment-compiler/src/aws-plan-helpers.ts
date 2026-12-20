import {
  type ApplicationAwsPlanEdge,
  type ApplicationAwsPlanResource,
  type ApplicationRuntimeAccessPlan,
  applicationRuntimeAccessPlanDigest,
  type DeploymentJsonValue,
  sha256Hex,
} from '@archimancy/deployment-contract';

/**
 * Derive ordering edges directly from resource configurations so no reference can
 * be declared without the dependency Alchemy requires: `*ResourceId(s)` keys and
 * `output://<id>/<output>` references name their source resource. Fails closed on
 * unknown resource IDs, ignores self-references, and deduplicates identical edges.
 */
export function awsPlanEdges(
  resources: readonly ApplicationAwsPlanResource[],
  planLabel: string,
): ApplicationAwsPlanEdge[] {
  const ids = new Set(resources.map(({ id }) => id));
  const edges: ApplicationAwsPlanEdge[] = [];
  for (const resource of resources) {
    for (const { id, output } of awsPlanConfigurationReferences(resource.configuration)) {
      if (!ids.has(id)) {
        throw new Error(`${planLabel} resource ${resource.id} references unknown resource ${id}.`);
      }
      if (id === resource.id) continue;
      const edge: ApplicationAwsPlanEdge = output
        ? { from: id, to: resource.id, relationship: 'requiresOutput', output }
        : { from: id, to: resource.id, relationship: 'requiresReady' };
      if (!edges.some((candidate) => candidate.from === edge.from && candidate.to === edge.to && candidate.output === edge.output)) {
        edges.push(edge);
      }
    }
  }
  return edges;
}

function awsPlanConfigurationReferences(
  value: DeploymentJsonValue | undefined,
  key = '',
): { readonly id: string; readonly output?: string }[] {
  if (typeof value === 'string') {
    const output = /^output:\/\/(.+)\/([^/]+)$/u.exec(value);
    if (output?.[1] && output[2]) return [{ id: output[1], output: output[2] }];
    return /ResourceIds?$/u.test(key) ? [{ id: value }] : [];
  }
  if (Array.isArray(value)) return value.flatMap((entry) => awsPlanConfigurationReferences(entry, key));
  if (value && typeof value === 'object') {
    return Object.entries(value).flatMap(([entryKey, entry]) => awsPlanConfigurationReferences(entry, entryKey));
  }
  return [];
}

/** Build an empty AWS runtime-access plan stamped with a deterministic source graph digest. */
export function awsEmptyRuntimeAccessPlan(
  application: string,
  sourceGraphSeed: string,
): ApplicationRuntimeAccessPlan {
  const content = {
    apiVersion: 'archimancy.runtimeAccessPlan/v1alpha1' as const,
    application,
    target: 'aws' as const,
    sourceGraphDigest: `sha256:${sha256Hex(sourceGraphSeed)}` as const,
    executions: [],
    workloads: [],
    diagnostics: [],
  };
  return { ...content, digest: applicationRuntimeAccessPlanDigest(content) };
}
