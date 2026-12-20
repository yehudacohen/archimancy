import type { ApplicationGraph } from '@archimancy/core';
import { postgresClusterSpec } from '@archimancy/deployment-compiler';
import type { DeploymentJsonObject } from '@archimancy/deployment-contract';
import type { TypeKroCompositionResource } from './typekro-artifact-contracts.js';

/** Selected graph-owned PostgreSQL clusters enter the application's TypeKro RGD once. */
export function selectedProfilePostgresResources(
  graph: ApplicationGraph,
): readonly TypeKroCompositionResource[] {
  const resources: TypeKroCompositionResource[] = [];
  const claims = new Map<string, string>();
  for (const node of graph.nodes) {
    if (node.kind !== 'provider' || node.interface !== 'TransactionalDatabase'
      || node.implementation !== 'postgres' || !node.config?.assemblyBinding) continue;
    if (node.config.aliasOf !== undefined && node.config.aliasOf !== null) continue;
    const config = object(node.config.transactionalDatabase);
    if (config?.kind !== 'postgres') {
      throw new Error(`Selected PostgreSQL provider ${node.id} has no concrete postgres configuration.`);
    }
    const ownership = config.ownership ?? (config.provision === false || config.cluster !== undefined
      ? 'external' : 'application-graph');
    if (ownership !== 'application-graph' && ownership !== 'direct-provisioned' && ownership !== 'external') {
      throw new Error(`Selected PostgreSQL provider ${node.id} has unsupported lifecycle ownership ${String(ownership)}.`);
    }
    if (ownership !== 'application-graph') continue;
    if (config.provision === false || config.cluster !== undefined || config.externalConnection !== undefined) {
      throw new Error(`Selected graph-owned PostgreSQL provider ${node.id} conflicts with an external authority.`);
    }
    const name = requiredName(config.clusterName ?? config.name ?? `${graph.metadata.name}-db`, `${node.id} cluster name`);
    const namespace = requiredName(config.namespace ?? graph.metadata.namespace ?? 'default', `${node.id} namespace`);
    const identity = `${namespace}/${name}`;
    const previous = claims.get(identity);
    if (previous && previous !== node.id) {
      throw new Error(`Selected PostgreSQL providers ${previous} and ${node.id} both claim Cluster ${identity}.`);
    }
    claims.set(identity, node.id);
    const database = requiredName(config.database ?? graph.metadata.name, `${node.id} database`);
    resources.push({
      apiVersion: 'postgresql.cnpg.io/v1', kind: 'Cluster',
      metadata: {
        name, namespace,
        labels: {
          'app.kubernetes.io/name': name,
          'app.kubernetes.io/component': 'transactional-database',
          'app.kubernetes.io/managed-by': 'archimancy',
        },
      },
      spec: postgresClusterSpec(config, database),
    });
  }
  return resources;
}

function object(value: unknown): DeploymentJsonObject | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    // typecast: the guard established a plain JSON object.
    ? value as DeploymentJsonObject : undefined;
}

function requiredName(value: unknown, label: string): string {
  if (typeof value !== 'string' || !value.trim()) throw new Error(`${label} must be a non-empty string.`);
  return value;
}
