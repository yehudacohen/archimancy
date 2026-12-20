// typecast-file-boundary: Provider graph configuration is inspected as JSON before deriving authority dependencies.
import { type ApplicationGraph, type ApplicationModelNode, type ApplicationProviderNode, applicationTransactionalDatabaseNodeId, type JsonObject, normalizeApplicationGraph } from '@archimancy/core';

/** Includes profile branches: every selectable evidence path needs authority. */
export function applicationGraphUsesIdentityEvidence(graph: ApplicationGraph): boolean {
  function contains(value: unknown): boolean {
    if (!value || typeof value !== 'object') return false;
    if (Reflect.get(value, 'authenticationMode') === 'provider-evidence') return true;
    return Object.values(value).some(contains);
  }
  return graph.nodes.some(node => node.kind === 'provider' && node.interface === 'IdentityProvider'
    && !node.config?.qualification && contains(node.config));
}

export function applicationFetchGatewayIdentityAuthorityDatabaseEnvironment(graph: ApplicationGraph): string | undefined {
  return identityAuthorityDatabaseSelection(graph).environmentName;
}

/** Exact semantic consumers selected alongside the existing authority environment. */
export function applicationFetchGatewayIdentityAuthorityDatabaseConsumers(graph: ApplicationGraph): readonly string[] {
  return identityAuthorityDatabaseSelection(graph).consumerNodeIds;
}

function identityAuthorityDatabaseSelection(graph: ApplicationGraph): { readonly environmentName?: string; readonly consumerNodeIds: readonly string[] } {
  const providerIds = new Set<string>();
  for (const node of graph.nodes) {
    if (node.kind !== 'provider' || node.interface !== 'IdentityProvider' || node.config?.qualification) continue;
    const nodeId = stringConfig(objectConfig(objectConfig(node.config?.identityRuntime).databaseProvider).nodeId);
    if (nodeId) providerIds.add(applicationTransactionalDatabaseNodeId(graph, nodeId) ?? nodeId);
  }
  const models = graph.nodes.filter((node): node is ApplicationModelNode & { runtime: NonNullable<ApplicationModelNode['runtime']> } => node.kind === 'model' && node.runtime !== undefined);
  let selected: typeof models;
  if (providerIds.size === 0) {
    selected = models.filter(node => node.runtime.authorityName === 'application');
    if (selected.length === 0) selected = models.filter(node => node.runtime.provider === 'postgres');
    if (selected.length === 0) return { consumerNodeIds: [] };
  } else {
    if (providerIds.size !== 1) throw new Error(`Generated application Fetch gateway identity resolves ${providerIds.size} authority databases; exactly one is required.`);
    const providerId = [...providerIds][0];
    const consumerIds = new Set(graph.providerRequirements.filter(requirement => requirement.interface === 'TransactionalDatabase' && requirement.provider !== undefined && applicationTransactionalDatabaseNodeId(graph, requirement.provider.nodeId) === providerId).map(requirement => requirement.consumer.nodeId));
    selected = models.filter(model => consumerIds.has(model.id));
  }
  const environments = new Set(selected.map(model => model.runtime.connectionEnvName));
  // An identity database that no model uses yet holds no application
  // authority, exactly as when no database is named: the host gets no
  // operation catalog, and evidence-based identity is still refused below.
  if (environments.size === 0) return { consumerNodeIds: [] };
  if (environments.size !== 1) {
    if (providerIds.size === 0) throw new Error(`Generated application Fetch gateway resolves ${environments.size} canonical authority database environments; exactly one is required.`);
    throw new Error(`Generated application Fetch gateway identity authority resolves ${environments.size} database environments; exactly one is required.`);
  }
  const environmentName = [...environments][0];
  if (!environmentName) throw new Error('Canonical identity authority environment is missing.');
  return { environmentName, consumerNodeIds: selected.map(model => model.id).sort() };
}

function objectConfig(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}
function stringConfig(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() ? value : undefined;
}

/** Persist compiler-owned authority dependencies so lifecycle plans project only that store. */
export function applicationGraphWithIdentityEvidenceAuthority(graph: ApplicationGraph): ApplicationGraph {
  if (!applicationGraphUsesIdentityEvidence(graph)) return graph;
  const environment = applicationFetchGatewayIdentityAuthorityDatabaseEnvironment(graph);
  if (!environment) throw new Error('IdentityProvider.fromEvidence requires a canonical application authority database.');
  const databases = new Set(graph.nodes.flatMap(node => node.kind === 'model'
    && node.runtime?.connectionEnvName === environment ? [applicationTransactionalDatabaseNodeId(graph, node.database.nodeId) ?? node.database.nodeId] : []));
  if (databases.size !== 1) throw new Error('IdentityProvider.fromEvidence requires one canonical authority provider binding.');
  const databaseId = [...databases][0];
  if (!databaseId) throw new Error('Identity evidence authority provider binding is missing.');
  const host = graph.nodes.find(node => node.kind === 'provider' && node.interface === 'ApplicationHost');
  const nodes = graph.nodes.map(node => {
    if (node.kind !== 'provider' || node.interface !== 'IdentityProvider' || node.config?.qualification) return node;
    return { ...node, config: { ...node.config,
      identityRuntime: { ...objectConfig(node.config?.identityRuntime),
        databaseProvider: { interface: 'TransactionalDatabase', nodeId: databaseId },
      } as JsonObject,
    } } satisfies ApplicationProviderNode;
  });
  const edges = [...graph.edges];
  if (host && !edges.some(edge => edge.from.nodeId === host.id && edge.to.nodeId === databaseId)) {
    edges.push({ from: { nodeId: host.id }, relationship: 'dependsOn', to: { nodeId: databaseId } });
  }
  return normalizeApplicationGraph({ ...graph, nodes, edges });
}
