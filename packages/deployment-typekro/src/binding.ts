import {
  type ApplicationDeploymentGraph,
  type ApplicationDeploymentNode,
  type DeploymentJsonObject,
  isApplicationOperationCatalogStateNode,
} from "@archimancy/deployment-contract";
import type {
  KroCompatibleType,
  PublicFactoryOptions,
} from "typekro";
import type { AlchemyResourceDeclaration } from "typekro/alchemy";
import { lowerPlanValue } from "typekro/experimental/planning";
import type {
  CompositionInspection,
  DeclaredInputBinding,
  DesiredStatePlan,
  PlanOptions,
} from "typekro/experimental/planning";
import type { TypeKroCompositionBinding } from "./types.js";

export interface TypeKroArtifactRequirementBinding {
  readonly id: string;
  readonly kind: string;
  readonly descriptor: DeploymentJsonObject;
  readonly outputs: readonly string[];
}

export interface BindTypeKroCompositionOptions {
  readonly factory?: PublicFactoryOptions;
  readonly instanceNameOverride?: string;
  /**
   * Portable artifact requirements consumed by artifactOutput() calls inside
   * this composition. The adapter translates them into TypeKro's pinned
   * experimental planning input without exposing that DTO to Archimancy graphs.
   */
  readonly artifacts?: readonly TypeKroArtifactRequirementBinding[];
}

/**
 * Translate the portable artifact edges for one TypeKro deployment node into
 * the pinned planning inputs expected by bindTypeKroComposition().
 */
export function typeKroArtifactRequirements(
  graph: ApplicationDeploymentGraph,
  deploymentNodeId: string,
): readonly TypeKroArtifactRequirementBinding[] {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const outputs = new Map<string, Set<string>>();
  for (const edge of graph.edges) {
    if (
      edge.relationship !== "requiresOutput" ||
      edge.to !== deploymentNodeId ||
      !edge.output
    ) {
      continue;
    }
    const producer = nodes.get(edge.from);
    if (!producer || !isTypeKroArtifactProducer(producer)) continue;
    const names = outputs.get(producer.id) ?? new Set<string>();
    names.add(edge.output);
    outputs.set(producer.id, names);
  }
  return [...outputs.entries()]
    .map(([nodeId, names]) => {
      const node = nodes.get(nodeId);
      if (!node || !isTypeKroArtifactProducer(node)) {
        throw new Error(`Deployment artifact ${nodeId} is missing.`);
      }
      return {
        id: node.id,
        kind: typeKroArtifactKind(node),
        descriptor:
          node.kind === "artifact"
            ? node.spec.sourceDescriptor
            : node.kind === "kubernetesDirect"
              ? {
                  compositionId: node.spec.compositionId,
                  configurationDigest: node.configurationDigest,
                }
              : {
                resourceType: node.spec.resourceType,
                provider: node.provider.implementation,
                configurationDigest: node.configurationDigest,
              },
        outputs: [...names].sort(),
      };
    })
    .sort((left, right) => left.id.localeCompare(right.id));
}

function typeKroArtifactKind(
  node:
    | Extract<ApplicationDeploymentNode, { readonly kind: "artifact" }>
    | Extract<ApplicationDeploymentNode, { readonly kind: "externalProvider" }>
    | Extract<ApplicationDeploymentNode, { readonly kind: "kubernetesDirect" }>,
): string {
  if (node.kind === "kubernetesDirect") return "typekro-composition";
  if (node.kind === "externalProvider") {
    return isApplicationOperationCatalogStateNode(node)
      ? "deployment-state-value"
      : "kubernetes-secret-reference";
  }
  return node.spec.artifactType === "wasmComponent"
    ? "wasm-component"
    : "container-image";
}

function isTypeKroArtifactProducer(
  node: ApplicationDeploymentNode,
): node is
  | Extract<ApplicationDeploymentNode, { readonly kind: "artifact" }>
  | Extract<ApplicationDeploymentNode, { readonly kind: "externalProvider" }>
  | Extract<ApplicationDeploymentNode, { readonly kind: "kubernetesDirect" }> {
  return (
    node.kind === "artifact" ||
    node.kind === "kubernetesDirect" ||
    (node.kind === "externalProvider" &&
      node.provider.interface === "Secret" &&
      node.provider.implementation ===
        "alchemy-kubernetes-generated-secret" &&
      node.spec.resourceType === "kubernetesGeneratedSecret") ||
    isApplicationOperationCatalogStateNode(node)
  );
}

export interface TypeKroPlannableComposition<TSpec extends KroCompatibleType> {
  readonly name: string;
  inspect?(): CompositionInspection;
  plan?(spec: TSpec, options?: PlanOptions): DesiredStatePlan;
  factory(
    mode: "direct" | "kro",
    options?: PublicFactoryOptions,
  ): {
    toAlchemyResources(
      spec: TSpec,
      options?: { readonly instanceNameOverride?: string },
    ): Promise<AlchemyResourceDeclaration[]>;
    deleteInstance?(
      name: string,
      options?: { readonly timeout?: number },
    ): Promise<{
      readonly status: string;
      readonly blockers: readonly { readonly message: string }[];
    }>;
    dispose?(): Promise<void>;
  };
}

/**
 * Binds a concrete installation spec to a TypeKro composition without
 * materializing or deploying it. The resulting adapter boundary deliberately
 * hides TypeKro's experimental planning DTOs from the portable deployment IR.
 */
export function bindTypeKroComposition<
  TSpec extends KroCompatibleType,
>(
  composition: TypeKroPlannableComposition<TSpec>,
  spec: TSpec,
  options: BindTypeKroCompositionOptions = {},
): TypeKroCompositionBinding {
  const plan = planOptions(options);
  return {
    compositionId: composition.name,
    inspect() {
      if (!composition.inspect) {
        throw new Error(
          `TypeKro composition ${composition.name} does not expose semantic inspection. Archimancy requires TypeKro 0.54.0.`,
        );
      }
      return composition.inspect();
    },
    plan() {
      if (!composition.plan) {
        throw new Error(
          `TypeKro composition ${composition.name} does not expose semantic planning. Archimancy requires TypeKro 0.54.0.`,
        );
      }
      return composition.plan(spec, plan);
    },
    async deleteInstance(strategy, deleteSafety) {
      const factory = composition.factory(strategy, {
        ...options.factory,
        plan,
      });
      if (!factory.deleteInstance || !factory.dispose) {
        throw new Error(
          `TypeKro composition ${composition.name} does not expose the v0.32 deleteInstance/dispose lifecycle contract.`,
        );
      }
      if (deleteSafety
        // typecast: probes an optional factory property without assuming its type.
        && (factory as { readonly resourceMutationBoundary?: unknown }).resourceMutationBoundary !== 'before-delete-v1') {
        throw new Error(
          `TypeKro composition ${composition.name} does not expose the before-delete-v1 resource mutation boundary.`,
        );
      }
      try {
        const result = await factory.deleteInstance(
          concreteInstanceName(spec, options.instanceNameOverride),
          {
            ...(options.factory?.timeout !== undefined
              ? { timeout: options.factory.timeout }
              : {}),
            ...(deleteSafety
              ? { beforeDeleteResource: deleteSafety.beforeDeleteResource }
              : {}),
          },
        );
        if (result.status !== "complete") {
          throw new Error(
            `TypeKro composition ${composition.name} instance deletion is ${result.status}: ${result.blockers
              .map((blocker) => blocker.message)
              .join("; ") || "finalization has not completed"}`,
          );
        }
      } finally {
        await factory.dispose();
      }
    },
    async declarations(strategy) {
      const factory = composition.factory(strategy, {
        ...options.factory,
        plan,
      });
      return factory.toAlchemyResources(spec, {
        ...(options.instanceNameOverride
          ? { instanceNameOverride: options.instanceNameOverride }
          : {}),
      });
    },
  };
}

/**
 * Preserve TypeKro-owned singleton/supporting declarations from the authored
 * composition while replacing its application root with the compiler's
 * authoritative generated composition.
 *
 * TypeKro 0.31 declaration ids are the stable join key. The authored and
 * generated roots intentionally share ids; declarations unique to the
 * authored set are supporting infrastructure.
 */
export interface SupportingDeclarationsOptions {
  /**
   * Supporting singleton composition names already owned by direct deployment
   * nodes in the same graph. Their RGD, singleton instance, and exclusive
   * prerequisites (such as synthetic namespaces) are omitted from the root
   * composition's supporting set so they never collide with claimed direct
   * infrastructure.
   */
  readonly excludedCompositionNames?: ReadonlySet<string>;
}

export function bindTypeKroCompositionWithSupportingDeclarations(
  primary: TypeKroCompositionBinding,
  authored: TypeKroCompositionBinding,
  options?: SupportingDeclarationsOptions,
): TypeKroCompositionBinding {
  if (primary.compositionId !== authored.compositionId) {
    throw new Error(
      `Cannot combine TypeKro compositions ${primary.compositionId} and ${authored.compositionId}.`,
    );
  }
  return {
    compositionId: primary.compositionId,
    inspect: () => primary.inspect(),
    plan: () => primary.plan(),
    deleteInstance: (strategy, deleteOptions) => primary.deleteInstance(strategy, deleteOptions),
    async declarations(strategy) {
      const authoredDeclarations = await authored.declarations(strategy);
      const primaryDeclarations = await primary.declarations(strategy);
      const primaryIds = new Set(
        primaryDeclarations.map((declaration) => declaration.id),
      );
      const rawSupporting = authoredDeclarations.filter(
        (declaration) => !primaryIds.has(declaration.id),
      );
      const supporting = filterExcludedSupportingDeclarations(
        rawSupporting,
        options?.excludedCompositionNames,
      );
      if (supporting.length === 0) return primaryDeclarations;
      const supportingIds = new Set(
        supporting.map((declaration) => declaration.id),
      );
      const dependedOn = new Set(
        supporting.flatMap((declaration) =>
          [
            ...declaration.dependsOn,
            ...(declaration.schedulingDependsOn ?? []),
          ].filter((id) => supportingIds.has(id)),
        ),
      );
      const terminals = supporting
        .map((declaration) => declaration.id)
        .filter((id) => !dependedOn.has(id))
        .sort();
      return [
        ...supporting,
        ...primaryDeclarations.map((declaration) => {
          const hasPrimaryDependency = declaration.dependsOn.some((id) =>
            primaryIds.has(id),
          );
          if (hasPrimaryDependency) return declaration;
          return {
            ...declaration,
            orderingOnlyDependsOn: [
              ...new Set([
                ...(declaration.orderingOnlyDependsOn ?? []),
                ...terminals,
              ]),
            ].sort(),
          };
        }),
      ];
    },
  };
}

function filterExcludedSupportingDeclarations(
  supporting: readonly AlchemyResourceDeclaration[],
  excludedCompositionNames: ReadonlySet<string> | undefined,
): readonly AlchemyResourceDeclaration[] {
  if (!excludedCompositionNames || excludedCompositionNames.size === 0) return supporting;
  const excludedKinds = new Set<string>();
  const excludedIds = new Set<string>();
  for (const declaration of supporting) {
    const resource = portableRecord(declaration.props.resource);
    const metadata = portableRecord(resource?.metadata);
    const spec = portableRecord(resource?.spec);
    const schema = portableRecord(spec?.schema);
    if (
      resource?.kind === "ResourceGraphDefinition"
      && typeof metadata?.name === "string"
      && excludedCompositionNames.has(metadata.name)
    ) {
      excludedIds.add(declaration.id);
      if (typeof schema?.kind === "string" && schema.kind.trim()) {
        excludedKinds.add(schema.kind);
      }
    }
  }
  for (const declaration of supporting) {
    const resource = portableRecord(declaration.props.resource);
    if (typeof resource?.kind === "string" && excludedKinds.has(resource.kind)) {
      excludedIds.add(declaration.id);
    }
  }
  if (excludedIds.size === 0) return supporting;
  // Transitively drop supporting declarations (such as kroInstanceNamespace*
  // helpers) that exist solely as prerequisites of excluded supporting nodes.
  let changed = true;
  while (changed) {
    changed = false;
    for (const declaration of supporting) {
      if (excludedIds.has(declaration.id)) continue;
      const dependents = supporting.filter((candidate) =>
        candidate.dependsOn.includes(declaration.id)
        || (candidate.schedulingDependsOn ?? []).includes(declaration.id));
      if (dependents.length > 0 && dependents.every((candidate) => excludedIds.has(candidate.id))) {
        excludedIds.add(declaration.id);
        changed = true;
      }
    }
  }
  return supporting
    .filter((declaration) => !excludedIds.has(declaration.id))
    .map((declaration) => ({
      ...declaration,
      dependsOn: declaration.dependsOn.filter((id) => !excludedIds.has(id)),
      ...(declaration.schedulingDependsOn
        ? { schedulingDependsOn: declaration.schedulingDependsOn.filter((id) => !excludedIds.has(id)) }
        : {}),
    }));
}

function concreteInstanceName(
  spec: KroCompatibleType,
  override: string | undefined,
): string {
  if (override?.trim()) return override;
  if (
    spec
    && typeof spec === "object"
    && !Array.isArray(spec)
    && "name" in spec
    && typeof spec.name === "string"
    && spec.name.trim()
  ) {
    return spec.name;
  }
  throw new Error(
    "A TypeKro composition binding requires instanceNameOverride or a concrete spec.name before it can delete an instance.",
  );
}

function planOptions(options: BindTypeKroCompositionOptions): PlanOptions {
  const inputs: Record<string, DeclaredInputBinding> = {
    ...(options.factory?.plan?.inputs ?? {}),
  };
  for (const artifact of options.artifacts ?? []) {
    if (!artifact.id.trim() || !artifact.kind.trim()) {
      throw new Error("TypeKro artifact requirements require non-empty ids and kinds.");
    }
    if (
      artifact.outputs.length === 0 ||
      artifact.outputs.some((output) => !output.trim())
    ) {
      throw new Error(
        `TypeKro artifact requirement ${artifact.id} must declare non-empty outputs.`,
      );
    }
    if (Object.hasOwn(inputs, artifact.id)) {
      throw new Error(
        `TypeKro planning input ${artifact.id} collides with an artifact requirement.`,
      );
    }
    const descriptor = lowerPlanValue(artifact.descriptor, { strict: true });
    const descriptorErrors = descriptor.diagnostics.filter(
      (diagnostic) => diagnostic.severity === "error",
    );
    if (descriptorErrors.length > 0) {
      throw new Error(
        `TypeKro artifact requirement ${artifact.id} has an invalid descriptor:\n${descriptorErrors
          .map((diagnostic) => `- [${diagnostic.code}] ${diagnostic.message}`)
          .join("\n")}`,
      );
    }
    inputs[artifact.id] = {
      kind: "artifact",
      requirement: {
        id: artifact.id,
        kind: artifact.kind,
        descriptor: descriptor.value,
        outputs: [...new Set(artifact.outputs)].sort(),
      },
    };
  }
  return {
    ...(options.factory?.plan ?? {}),
    strict: true,
    ...(Object.keys(inputs).length > 0 ? { inputs } : {}),
  };
}

function portableRecord(value: unknown): Readonly<Record<string, unknown>> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    // typecast: a non-array object is read only through unknown-typed keys, never assumed to have any field.
    ? value as Readonly<Record<string, unknown>>
    : undefined;
}
