import { type ApplicationDeploymentGraph, digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import type { ApplicationRevisionNode } from './application-revision.js';

const revisionVersion = 'archimancy.alchemyApplicationRevision/v1alpha1';

/** This output records the last completed desired deployment. The backend
 * still builds the full Alchemy plan, including observation of live drift. */
export function deploymentApplicationRevision(graph: ApplicationDeploymentGraph) {
  const incoming = new Map<string, Array<ApplicationDeploymentGraph['edges'][number]>>();
  const byId = new Map(graph.nodes.map(node => [node.id, node]));
  for (const edge of graph.edges) {
    if (edge.relationship === 'retains') continue;
    const list = incoming.get(edge.to) ?? [];
    list.push(edge);
    incoming.set(edge.to, list);
  }
  const nodes = graph.nodes.map(node => {
    const edges = incoming.get(node.id) ?? [];
    const dependencies = edges.map(edge => digestApplicationDeploymentValue({
      from: edge.from, relationship: edge.relationship, output: edge.output ?? null,
      // A changed value producer can require a new consumer declaration. A
      // readiness-only dependency merely determines the order of effects.
      producer: edge.relationship === 'requiresOutput' ? byId.get(edge.from)?.configurationDigest ?? null : null,
    })).sort();
    const digest = digestApplicationDeploymentValue({
      kind: node.kind, contractVersion: node.contractVersion, provider: node.provider,
      scope: node.scope, configurationDigest: node.configurationDigest, inputs: node.inputs,
      outputs: [...node.outputs].sort((left, right) => left.name.localeCompare(right.name)),
      lifecycle: node.lifecycle, infrastructure: node.infrastructure ?? null, spec: node.spec, dependencies,
    });
    return { id: node.id, digest, prerequisites: [...new Set(edges.map(edge => edge.from))].sort() };
  }).sort((left, right) => left.id.localeCompare(right.id));
  return { apiVersion: revisionVersion, nodes };
}

export function readDeploymentApplicationRevision(output: unknown): readonly ApplicationRevisionNode[] | undefined {
  if (!output || typeof output !== 'object' || !('revision' in output)) return;
  const revision = output.revision;
  if (!revision || typeof revision !== 'object' || !('apiVersion' in revision)
    || revision.apiVersion !== revisionVersion || !('nodes' in revision) || !Array.isArray(revision.nodes)) return;
  const nodes: ApplicationRevisionNode[] = [];
  for (const node of revision.nodes) {
    if (!node || typeof node !== 'object' || typeof node.id !== 'string'
      || typeof node.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(node.digest)
      || !Array.isArray(node.prerequisites) || !node.prerequisites.every((id: unknown) => typeof id === 'string')) return;
    nodes.push({ id: node.id, digest: node.digest, prerequisites: node.prerequisites });
  }
  return nodes;
}
