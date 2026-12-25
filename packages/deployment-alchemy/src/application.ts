// typecast-file-boundary: Validated application deployment graphs are adapted once to Alchemy resource declarations at this lifecycle boundary.
import type {
  ApplicationClusterInfrastructureAuthorizedTransition,
  ApplicationClusterInfrastructureExpectedTransition,
  ApplicationDeploymentGraph,
} from "@archimancy/deployment-contract";
import {
  type AdaptedTypeKroDeployment,
  type ApplicationTypeKroCompositionSource,
  adaptApplicationDeploymentToTypeKro,
  assembleApplicationTypeKroComposition,
  bindApplicationTypeKroDirectNodes,
  bindTypeKroComposition,
  bindTypeKroCompositionWithSupportingDeclarations,
  type TypeKroCompositionBinding,
  typeKroArtifactRequirements,
} from "@archimancy/deployment-typekro";
import type {
  KroCompatibleType,
  PublicFactoryOptions,
} from "typekro";
import {
  type ApplicationAlchemyDeployment,
  type ApplicationAlchemyDeploymentOptions,
  createApplicationAlchemyDeployment,
} from "./backend.js";
import {
  type ApplicationTeardownMode,
  groupHasStatefulOrRetainedResources,
  isStatefulKubernetesResourceKind,
} from "./teardown.js";
import { orderedTypeKroGroups } from "./typekro-ordering.js";

export interface ApplicationAlchemyGraphDeploymentOptions<
  TSpec extends KroCompatibleType,
  TStatus extends KroCompatibleType,
> extends Omit<ApplicationAlchemyDeploymentOptions, "graph" | "adapted"> {
  readonly graph: ApplicationDeploymentGraph;
  readonly source: ApplicationTypeKroCompositionSource<TSpec, TStatus>;
  readonly spec: TSpec;
  readonly factory?: PublicFactoryOptions;
}

/**
 * Complete graph -> generated TypeKro composition -> Alchemy adapter boundary.
 * Ordinary CLI code supplies portable deployment data and connection policy;
 * it never sequences TypeKro declarations itself.
 */
export async function createApplicationAlchemyGraphDeployment<
  TSpec extends KroCompatibleType,
  TStatus extends KroCompatibleType,
>(
  options: ApplicationAlchemyGraphDeploymentOptions<TSpec, TStatus>,
): Promise<ApplicationAlchemyDeployment> {
  const rootFactory: PublicFactoryOptions = {
    ...(options.factory ? options.factory : {}),
    // The compiler-owned application composition is authoritative desired
    // state. A merge patch cannot remove fields that disappear from a
    // generated RGD, and TypeKro's canonical comparison deliberately ignores
    // unspecified live fields. Server-side apply gives the generated root a
    // stable field owner, prunes stale compiler output, and makes interrupted
    // update recovery convergent.
    applyPolicy: options.factory?.applyPolicy ?? {
      strategy: "server-side-apply",
      fieldManager: "archimancy-typekro",
      fieldConflictPolicy: "force-owned-fields",
      immutableFieldPolicy: "fail",
    },
  };
  const supportingFactory = supportingFactoryOptions(rootFactory);
  const composition = assembleApplicationTypeKroComposition(
    options.graph,
    options.source,
  );
  const rootNodeId = "kubernetes.application";
  const primary = bindTypeKroComposition(composition, options.spec, {
    factory: rootFactory,
    instanceNameOverride: options.graph.metadata.identity.instance,
    artifacts: typeKroArtifactRequirements(options.graph, rootNodeId),
  });
  const directCompositionNames = new Set(
    options.graph.nodes.flatMap((node) =>
      node.kind === "kubernetesDirect"
        ? (node.spec.compositionId === "clickhouse-operator-bootstrap"
          ? [node.spec.compositionId, "clickhouse-helm-repository"]
          : [node.spec.compositionId])
        : [],
    ),
  );
  const root =
    options.graph.metadata.strategy === "kro"
      ? bindTypeKroCompositionWithSupportingDeclarations(
          primary,
          bindTypeKroComposition(
            options.source.composition ?? options.source,
            options.spec,
            {
              factory: supportingFactory,
              instanceNameOverride: options.graph.metadata.identity.instance,
            },
          ),
          { excludedCompositionNames: directCompositionNames },
        )
      : primary;
  const direct = bindApplicationTypeKroDirectNodes(
    options.graph,
    supportingFactory,
  );
  const adapted = await adaptApplicationDeploymentToTypeKro({
    graph: options.graph,
    root,
    direct,
    ...(options.infrastructureSafety
      ? { infrastructureSafety: options.infrastructureSafety }
      : {}),
  });
  return createApplicationAlchemyDeployment({
    ...options,
    adapted,
    // Interrupted Alchemy transactions can leave Kubernetes objects without
    // committed provider state. Keep the TypeKro cleanup behind the backend's
    // freshly authorized destroy gate, before Alchemy removes remaining
    // external resources and durable state.
    beforeDestroy: (authorizeEffect, mode) => deleteApplicationTypeKroInstances(
        options.graph,
        adapted,
        root,
        direct,
        authorizeEffect,
        mode,
      ),
  });
}

/** @internal Exported from this module only for lifecycle contract tests. */
export async function deleteApplicationTypeKroInstances(
  graph: ApplicationDeploymentGraph,
  adapted: AdaptedTypeKroDeployment,
  root: TypeKroCompositionBinding,
  direct: Readonly<Record<string, TypeKroCompositionBinding>>,
  authorizeEffect: (expectation?: {
    readonly nodeId: string;
    readonly transition: ApplicationClusterInfrastructureExpectedTransition;
  }) => Promise<ApplicationClusterInfrastructureAuthorizedTransition | undefined> = async () => undefined,
  mode: ApplicationTeardownMode = "safe",
): Promise<void> {
  const bindings = new Map([
    ["kubernetes.application", root] as const,
    ...Object.entries(direct),
  ]);
  const ordered = [...orderedTypeKroGroups(graph, adapted)].reverse();
  for (const group of ordered) {
    const node = graph.nodes.find(
      (candidate) => candidate.id === group.deploymentNodeId,
    );
    if (
      node?.kind === "kubernetesDirect" &&
      (node.lifecycle.deletion === "retain" || (
        node.infrastructure?.class === "namespace" &&
        node.lifecycle.ownership === "application" &&
        node.lifecycle.deletion === "delete"
      ))
    ) {
      continue;
    }
    if (
      mode === "safe" &&
      groupHasStatefulOrRetainedResources(group, node)
    ) {
      // Stateful/retained resources stay live in --mode safe; Alchemy's
      // destroy phase removes only the stateless declarations in this group.
      continue;
    }
    const binding = bindings.get(group.deploymentNodeId);
    if (!binding) {
      throw new Error(
        `TypeKro lifecycle binding ${group.deploymentNodeId} is missing during application teardown.`,
      );
    }
    const clusterInfrastructure = node?.infrastructure?.scope === 'cluster';
    await binding.deleteInstance(
      group.strategy,
      clusterInfrastructure
        ? {
            beforeDeleteResource: async (resource) => {
              if (
                mode === "safe" &&
                isStatefulKubernetesResourceKind(resource.kind)
              ) {
                throw new Error(
                  `SAFE_TEARDOWN_STATEFUL_DELETE_REFUSED: cannot delete stateful resource ${resource.kind}/${resource.name} in --mode safe.`,
                );
              }
              const transition = await authorizeEffect({
                nodeId: node.id,
                transition: { resources: [{ ...resource, expectedPresence: 'absent' }] },
              });
              const authorized = transition?.resources[0];
              if (authorized?.expectedPresence !== 'absent'
                || authorized.apiVersion !== resource.apiVersion
                || authorized.kind !== resource.kind
                || authorized.name !== resource.name
                || authorized.namespace !== resource.namespace) {
                throw new Error(`Cluster infrastructure cleanup did not authorize ${resource.kind}/${resource.name}.`);
              }
              return authorized.priorPresence === 'absent'
                ? { presence: 'absent' as const }
                : {
                    presence: 'present' as const,
                    uid: requiredAuthorizedField(authorized.priorUid, 'UID', resource),
                    resourceVersion: requiredAuthorizedField(authorized.priorResourceVersion, 'resourceVersion', resource),
                  };
            },
          }
        : undefined,
    );
    await authorizeEffect();
  }
}

function requiredAuthorizedField(
  value: string | undefined,
  field: string,
  resource: { readonly kind: string; readonly name: string },
): string {
  if (!value?.trim()) {
    throw new Error(`Cluster infrastructure cleanup lacks ${field} for ${resource.kind}/${resource.name}.`);
  }
  return value;
}

/**
 * Aspects are authored against the compiler-materialized application root.
 * Reapplying them to prerequisite and source-schema compositions would repeat
 * cardinality checks against unrelated graphs and could mutate shared
 * infrastructure accidentally.
 */
function supportingFactoryOptions(
  root: PublicFactoryOptions,
): PublicFactoryOptions {
  const supporting = { ...root };
  delete supporting.aspects;
  return supporting;
}
// typecast-file-boundary: Validated application deployment graphs are adapted once to Alchemy resource declarations at this lifecycle boundary.
