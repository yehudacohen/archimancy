import { type ApplicationDeploymentEdge, type ApplicationLocalRuntimeWorkloadContract } from '@archimancy/deployment-contract';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract/value-digest';
import type { ApplicationRevisionNode } from './application-revision.js';
import { localMigrationRevisionDigest } from './local-completed-migration-continuation.js';

type RevisionConnection = ApplicationLocalRuntimeWorkloadContract['connections'][number] & { readonly consumers?: unknown };
type LocalWorkloadRevisionInput = Pick<ApplicationLocalRuntimeWorkloadContract, 'migrations' | 'processes'> & {
  readonly contribution: ApplicationLocalRuntimeWorkloadContract['contribution'] & {
    readonly edges: readonly Pick<ApplicationDeploymentEdge, 'from' | 'to'>[];
  };
  readonly connections: readonly RevisionConnection[];
};

export function localApplicationRevision(workloads: LocalWorkloadRevisionInput): readonly ApplicationRevisionNode[] {
  const migrations = new Map(workloads.migrations.map(migration => [migration.nodeId, migration]));
  const processes = new Set(workloads.processes.map(process => process.nodeId));
  const prerequisites = new Map<string, string[]>();
  for (const edge of workloads.contribution.edges) {
    const list = prerequisites.get(edge.to) ?? [];
    list.push(edge.from);
    prerequisites.set(edge.to, list);
  }
  const connections = new Map<string, Omit<RevisionConnection, 'consumers'>[]>();
  for (const { consumers: _consumers, ...connection } of workloads.connections) {
    const list = connections.get(connection.workloadIdentity) ?? [];
    list.push(connection);
    connections.set(connection.workloadIdentity, list);
  }
  return workloads.contribution.nodes.map(node => {
    const migration = migrations.get(node.id);
    const digest = migration ? localMigrationRevisionDigest(migration) : processes.has(node.id)
      ? digestApplicationDeploymentValue([node.configurationDigest, connections.get(node.id) ?? []])
      : node.configurationDigest;
    return { id: node.id, digest, prerequisites: prerequisites.get(node.id) ?? [] };
  });
}
