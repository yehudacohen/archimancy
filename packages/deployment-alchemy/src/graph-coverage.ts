import {
  type ApplicationDeploymentGraph,
  digestApplicationDeploymentValue,
} from "@archimancy/deployment-contract";
import { isCoveredExternalCelldOperator } from './external-celld-operator.js';
import { isApplicationOperationCatalogStateNode } from "@archimancy/deployment-contract";
import { isGeneratedSecretNode } from "./generated-secrets.js";
import { isHarborProjectNode } from "./harbor-resources.js";

export function assertExecutableGraphCoverage(
  graph: ApplicationDeploymentGraph,
): void {
  const unsupported = graph.nodes.filter(
    (node) =>
      node.kind === "externalReference"
        ? !isCoveredExternalHarborReference(graph, node)
        : !node.capabilities.alchemy ||
          node.kind !== "artifact" &&
          node.kind !== "kubernetesComposition" &&
          node.kind !== "kubernetesDirect" &&
          !isHarborProjectNode(node) &&
          !isCoveredExternalCelldOperator(graph, node) &&
          !isGeneratedSecretNode(node) &&
          !isApplicationOperationCatalogStateNode(node),
  );
  if (unsupported.length > 0) {
    throw new Error(
      `Alchemy deployment has no registered materializer for deployment nodes: ${unsupported
        .map((node) => `${node.id} (${node.kind})`)
        .sort()
        .join(", ")}.`,
    );
  }
}

function isCoveredExternalHarborReference(
  graph: ApplicationDeploymentGraph,
  node: ApplicationDeploymentGraph["nodes"][number],
): boolean {
  if (node.kind !== "externalReference") return false;
  const reference = object(node.spec.reference);
  const endpoint = object(reference?.endpoint);
  const adminCredentials = object(reference?.adminCredentials);
  if (reference?.kind !== "external-harbor-installation" || !endpoint || !adminCredentials) return false;
  return !node.capabilities.alchemy
    && node.provider.interface === "HarborInstallation"
    && node.provider.implementation === "external-harbor-installation"
    && node.spec.referenceType === "harbor-installation"
    && node.lifecycle.ownership === "external"
    && node.lifecycle.deletion === "none"
    && node.lifecycle.adoption === "externalOnly"
    && graph.edges.filter((edge) => edge.from === node.id).every((edge) =>
      edge.relationship === "requiresReady"
      && graph.nodes.some((consumer) => {
        if (consumer.id !== edge.to || !isHarborProjectNode(consumer)) return false;
        const configuration = object(consumer.spec.configuration);
        const management = object(configuration?.management);
        const selectedInstallation = object(configuration?.installation);
        const selectedEndpoint = object(configuration?.endpoint);
        const selectedCredentials = object(management?.adminCredentials);
        return selectedInstallation !== undefined && selectedEndpoint !== undefined
          && selectedCredentials !== undefined
          && digestApplicationDeploymentValue(selectedInstallation) === digestApplicationDeploymentValue(reference)
          && digestApplicationDeploymentValue(selectedEndpoint) === digestApplicationDeploymentValue(endpoint)
          && digestApplicationDeploymentValue(selectedCredentials) === digestApplicationDeploymentValue(adminCredentials);
      }));
}

function object(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    // typecast: this restores unknown-valued indexing only; callers check selected record/lifecycle fields and exact digests, not arbitrary schema validity.
    ? value as Readonly<Record<string, unknown>>
    : undefined;
}
