import {
  type ApplicationDeploymentGraph,
  type ApplicationExternalProviderDeploymentNode,
  type ApplicationOperationCatalogActivationIntent,
  applicationOperationCatalogActivationIntentRevision,
  isApplicationOperationCatalogActivationIntentNode,
  nextApplicationOperationCatalogActivationIntent,
} from "@archimancy/deployment-contract";
import * as Provider from "alchemy/Provider";
import {
  type Resource as AlchemyResource,
  Resource as defineAlchemyResource,
} from "alchemy/Resource";
import * as Effect from "effect/Effect";
import type * as Layer from "effect/Layer";

export interface ApplicationOperationCatalogActivationIntentProps {
  readonly revision: string;
}

type ApplicationOperationCatalogActivationIntentResource = AlchemyResource<
  "Archimancy.OperationCatalogActivationIntent",
  ApplicationOperationCatalogActivationIntentProps,
  ApplicationOperationCatalogActivationIntent
>;

/**
 * Deploy-owned catalog activation intent. It lives only in Alchemy state: the
 * same revision keeps its sequence across deploys, and a different revision
 * (forward or a deliberate rollback) receives a newer one.
 */
export const ApplicationOperationCatalogActivationIntentState =
  defineAlchemyResource<ApplicationOperationCatalogActivationIntentResource>(
    "Archimancy.OperationCatalogActivationIntent",
  );

export function applicationOperationCatalogActivationIntentProvider(
  now: () => number = Date.now,
): Layer.Layer<Provider.Provider<ApplicationOperationCatalogActivationIntentResource>, never, never> {
  return Provider.succeed(ApplicationOperationCatalogActivationIntentState, {
    version: 1,
    read: ({ output }) => Effect.succeed(output),
    reconcile: ({ news, output }) =>
      Effect.sync(() => nextApplicationOperationCatalogActivationIntent(output, news.revision, now())),
    delete: () => Effect.void,
  });
}

export function operationCatalogActivationIntentNodes(
  graph: ApplicationDeploymentGraph,
): readonly ApplicationExternalProviderDeploymentNode[] {
  return graph.nodes.filter(isApplicationOperationCatalogActivationIntentNode);
}

export function operationCatalogActivationIntentProps(
  node: ApplicationExternalProviderDeploymentNode,
): ApplicationOperationCatalogActivationIntentProps {
  return { revision: applicationOperationCatalogActivationIntentRevision(node) };
}
