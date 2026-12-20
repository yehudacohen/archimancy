// typecast-file-boundary: Validated portable deployment JSON is narrowed at the Alchemy provider-props boundary.
import type { ApplicationDeploymentGraph, ApplicationDeploymentNode } from '@archimancy/deployment-contract';
import type { ApplicationExternalControllerProps } from '@archimancy/deployment-provider-kubernetes';

export function isExternalCelldOperatorNode(node: ApplicationDeploymentNode): boolean {
  return node.kind === 'externalProvider'
    && node.provider.interface === 'CelldOperator'
    && node.provider.implementation === 'external-celld-operator-readiness'
    && node.spec.resourceType === 'celldOperatorReadiness'
    && node.lifecycle.ownership === 'external'
    && node.lifecycle.deletion === 'none'
    && node.lifecycle.adoption === 'externalOnly'
    && node.capabilities.alchemy;
}

export function isCoveredExternalCelldOperator(
  graph: ApplicationDeploymentGraph,
  node: ApplicationDeploymentNode,
): boolean {
  if (!isExternalCelldOperatorNode(node)) return false;
  const consumers = graph.edges.filter(edge => edge.from === node.id);
  return consumers.length > 0 && consumers.every(edge =>
    edge.relationship === 'requiresReady'
    && graph.nodes.some(consumer => consumer.id === edge.to
      && consumer.kind === 'kubernetesDirect'
      && consumer.provider.interface === 'ActorRuntime'
      && consumer.provider.implementation === 'archimancy-celld-fleet-installation'));
}

export function externalCelldOperatorNodes(graph: ApplicationDeploymentGraph) {
  return graph.nodes.filter(node => isExternalCelldOperatorNode(node));
}

export function externalCelldOperatorProps(node: ApplicationDeploymentNode): ApplicationExternalControllerProps {
  if (node.kind !== 'externalProvider' || !isExternalCelldOperatorNode(node)) {
    throw new Error(`Deployment node ${node.id} is not an external Celld operator readiness source.`);
  }
  const configuration = node.spec.configuration ?? {};
  const crd = object(configuration.crd);
  const controller = object(configuration.controller);
  if (typeof configuration.context !== 'string' || !configuration.context.trim()
    || crd?.name !== 'celldfleets.celld.archimancy.io' || typeof crd.uid !== 'string'
    || !controller || typeof controller.namespace !== 'string' || typeof controller.name !== 'string'
    || typeof controller.uid !== 'string' || typeof controller.image !== 'string'
    || typeof controller.replicas !== 'number' || typeof controller.serviceAccountName !== 'string') {
    throw new Error(`External Celld operator ${node.id} has incomplete physical connection parameters.`);
  }
  return {
    deploymentNodeId: node.id,
    context: configuration.context,
    crd: { name: crd.name, uid: crd.uid },
    controller: { namespace: controller.namespace, name: controller.name, uid: controller.uid,
      image: controller.image, replicas: controller.replicas, serviceAccountName: controller.serviceAccountName },
  };
}

function object(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Readonly<Record<string, unknown>> : undefined;
}
