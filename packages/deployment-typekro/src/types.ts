import type { ApplicationClusterInfrastructureDiscoveryReceipt, ApplicationDeploymentGraph } from "@archimancy/deployment-contract";
import type { ApplicationKubernetesInfrastructureSafetyCapability } from '@archimancy/deployment-provider-kubernetes';
import type { AlchemyResourceDeclaration } from "typekro/alchemy";
import type {
  CompositionInspection,
  DesiredStatePlan,
  PlanDiagnostic,
  PlanValue,
} from "typekro/experimental/planning";

/**
 * A canonical TypeKro declaration plus host-only scheduling edges.
 *
 * `dependsOn` and `schedulingDependsOn` belong exclusively to TypeKro's
 * artifact bundle and may never be rewritten by Archimancy. These ids let
 * Alchemy order independently compiled declaration components without
 * presenting those host edges to TypeKro as resource/reference dependencies.
 */
export interface ApplicationTypeKroDeclaration
  extends AlchemyResourceDeclaration {
  readonly orderingOnlyDependsOn?: readonly string[];
}

export interface TypeKroCompositionBinding {
  readonly compositionId: string;
  inspect(): CompositionInspection;
  plan(): DesiredStatePlan;
  /**
   * Ask the originating TypeKro factory to converge this concrete instance to
   * absence. This remains available even when an interrupted Alchemy
   * transaction never committed the declaration state needed by its ordinary
   * provider delete hooks.
   */
  deleteInstance(
    strategy: "direct" | "kro",
    options?: TypeKroDeleteSafetyOptions,
  ): Promise<void>;
  declarations(
    strategy: "direct" | "kro",
  ): Promise<readonly ApplicationTypeKroDeclaration[]>;
}

export interface TypeKroDeleteSafetyOptions {
  readonly beforeDeleteResource: (resource: {
    readonly apiVersion: string;
    readonly kind: string;
    readonly name: string;
    readonly namespace?: string;
  }) => Promise<
    | { readonly presence: 'absent' }
    | { readonly presence: 'present'; readonly uid: string; readonly resourceVersion: string }
  >;
}

export interface AdaptApplicationDeploymentToTypeKroRequest {
  readonly graph: ApplicationDeploymentGraph;
  readonly root: TypeKroCompositionBinding;
  readonly direct?: Readonly<Record<string, TypeKroCompositionBinding>>;
  /** Nominal operation-host capability, required for cluster infrastructure. */
  readonly infrastructureSafety?: ApplicationKubernetesInfrastructureSafetyCapability;
}

export interface TypeKroSemanticPlanEvidence {
  readonly version: 1;
  readonly composition: string;
  readonly inputDigest: string;
  readonly semanticContentDigest: string;
  readonly planIdentityDigest: string;
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly diagnostics: readonly TypeKroAdapterDiagnostic[];
}

export interface TypeKroAdapterDiagnostic {
  readonly code: string;
  readonly severity: "info" | "warning" | "error";
  readonly message: string;
  readonly path?: string;
}

export interface TypeKroDeclarationGroup {
  readonly deploymentNodeId: string;
  readonly strategy: "direct" | "kro";
  readonly declarations: readonly ApplicationTypeKroDeclaration[];
  /** Concrete canonical input used to evaluate composition outputs after reconciliation. */
  readonly spec: PlanValue;
  /** Canonical composition outputs, hydrated from the group's live resource handles. */
  readonly outputs: Readonly<Record<string, PlanValue>>;
  readonly declarationDigest: string;
  readonly semanticPlan: TypeKroSemanticPlanEvidence;
}

export interface AdaptedTypeKroDeployment {
  readonly adapter: {
    readonly typekro: "0.54.0";
    readonly semanticPlanVersion: 1;
    readonly artifactPlanVersion: 1;
  };
  readonly root: TypeKroDeclarationGroup;
  readonly direct: readonly TypeKroDeclarationGroup[];
  /**
   * One topologically ordered declaration list for Alchemy materialization.
   * TypeKro's canonical per-composition dependencies are preserved exactly.
   * Graph-level, cross-composition ordering is lowered by the Alchemy adapter
   * as ordering-only Inputs so it cannot corrupt TypeKro execution records.
   */
  readonly declarations: readonly ApplicationTypeKroDeclaration[];
  readonly declarationCount: number;
  readonly materializationDigest: string;
  readonly evidenceDigest: string;
  readonly infrastructureReceipts: readonly ApplicationClusterInfrastructureDiscoveryReceipt[];
}

export function normalizeTypeKroDiagnostic(
  diagnostic: PlanDiagnostic,
): TypeKroAdapterDiagnostic {
  return {
    code: diagnostic.code,
    severity: diagnostic.severity,
    message: diagnostic.message,
    ...(diagnostic.path ? { path: diagnostic.path } : {}),
  };
}
