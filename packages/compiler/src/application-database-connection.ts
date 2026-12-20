import { type ApplicationDatabaseRuntimeConnection, type ApplicationGraph, type JsonObject, applicationTransactionalDatabaseNodeId } from '@archimancy/core';
import { applicationGraphStringValue } from './application-installation-values.js';
import { secretKeyRefEnv } from './generated-container-environment.js';

/** @internal Kubernetes resource emission requires an admitted Kubernetes Secret projection. */
export function assertKubernetesDatabaseConnection<T extends ApplicationDatabaseRuntimeConnection>(
  connection: T,
  owner: string,
): asserts connection is T & { readonly secretName: string; readonly secretKey: string } {
  if (connection.connectionKind === 'provider') {
    throw new Error(`${owner} requires an admitted Kubernetes connection projection for provider ${connection.providerNodeId}.`);
  }
  if (!connection.secretName?.trim() || !connection.secretKey?.trim()) {
    throw new Error(`${owner} requires a named database Secret and key.`);
  }
}

/** Resolves the Kubernetes Secret projection of a concrete TransactionalDatabase provider with no model runtimes. */
export function resolveKubernetesProviderDatabaseSecret(
  graph: ApplicationGraph,
  provider: Extract<ApplicationGraph['nodes'][number], { readonly kind: 'provider' }>,
): { readonly secretName: string; readonly secretNamespace?: string; readonly secretKey: string; readonly clusterName: string; readonly database: string } | undefined {
  const config = databaseConfigObject(provider.config?.transactionalDatabase);
  if (provider.implementation === 'target-selected' && Object.keys(config).length === 0) return undefined;
  const connectionSecret = databaseConfigObject(config.connectionSecret);
  const cluster = databaseConfigObject(config.cluster);
  const clusterName = applicationGraphStringValue(config.clusterName)
    ?? applicationGraphStringValue(cluster.name)
    ?? applicationGraphStringValue(config.name)
    ?? `${graph.metadata.name}-db`;
  const database = applicationGraphStringValue(config.database)
    ?? applicationGraphStringValue(config.name)
    ?? clusterName;
  const secretName = applicationGraphStringValue(connectionSecret.name) ?? `${clusterName}-app`;
  const secretKey = applicationGraphStringValue(config.connectionSecretKey) ?? 'uri';
  const secretNamespace = applicationGraphStringValue(connectionSecret.namespace)
    ?? applicationGraphStringValue(config.namespace);
  return {
    secretName,
    ...(secretNamespace ? { secretNamespace } : {}),
    secretKey,
    clusterName,
    database,
  };
}

/** Projects the selected PostgreSQL provider of a framework store into its generated workload. */
export function applicationKubernetesDatabaseEnvironment(
  graph: ApplicationGraph, namespace: string, providerId: string | undefined, environmentName: string, owner: string,
): readonly Readonly<Record<string, unknown>>[] {
  const nodes = new Map(graph.nodes.map(node => [node.id, node]));
  if (!providerId) throw new Error(`${owner} has no selected PostgreSQL authority.`);
  const provider = nodes.get(providerId);
  if (provider?.kind !== 'provider' || provider.interface !== 'TransactionalDatabase') {
    throw new Error(`${owner} authority ${providerId} is not a TransactionalDatabase provider.`);
  }
  const runtimes = new Map<string, { readonly secretName: string; readonly secretNamespace?: string; readonly secretKey: string }>();
  for (const node of graph.nodes) {
    if (node.kind !== 'model' || !node.database || applicationTransactionalDatabaseNodeId(nodes, node.database.nodeId) !== providerId || !node.runtime) continue;
    assertKubernetesDatabaseConnection(node.runtime, owner);
    const runtime = {
      secretName: node.runtime.secretName,
      ...(node.runtime.secretNamespace ? { secretNamespace: node.runtime.secretNamespace } : {}),
      secretKey: node.runtime.secretKey,
    };
    runtimes.set(JSON.stringify(runtime), runtime);
  }
  if (runtimes.size === 0) {
    const resolved = resolveKubernetesProviderDatabaseSecret(graph, provider);
    if (!resolved) {
      throw new Error(`${owner} requires a concrete PostgreSQL TransactionalDatabase binding for ${providerId}; target-selected state has no Kubernetes credential source.`);
    }
    const { secretName, secretNamespace, secretKey } = resolved;
    runtimes.set(JSON.stringify({ secretName, secretNamespace, secretKey }), {
      secretName,
      ...(secretNamespace ? { secretNamespace } : {}),
      secretKey,
    });
  }
  if (runtimes.size !== 1) {
    throw new Error(`${owner} requires exactly one PostgreSQL credential for state authority ${providerId}; found ${runtimes.size}.`);
  }
  const [runtime] = runtimes.values();
  if (!runtime) throw new Error(`${owner} has no PostgreSQL Secret.`);
  const secretNamespace = runtime.secretNamespace ?? namespace;
  if (secretNamespace !== namespace) {
    throw new Error(`${owner} Secret ${runtime.secretName} is in ${secretNamespace}, but the workload runs in ${namespace}.`);
  }
  return [secretKeyRefEnv(environmentName, runtime.secretName, runtime.secretKey, false)];
}

function databaseConfigObject(value: unknown): JsonObject {
  // typecast: the object/array guard narrows provider configuration to the JSON-object surface used by graph lowering.
  return value && typeof value === 'object' && !Array.isArray(value) ? value as JsonObject : {};
}
