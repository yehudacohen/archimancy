import type { ApplicationPostgresMigrationArtifact } from './postgres-migration-artifact.js';
import type { ApplicationRuntimeAccessPlan } from './runtime-access.js';

/** Portable JSON accepted by the deployment graph. */
export type DeploymentJsonPrimitive = string | number | boolean | null;
export type DeploymentJsonValue =
  | DeploymentJsonPrimitive
  | DeploymentJsonObject
  | readonly DeploymentJsonValue[];
export interface DeploymentJsonObject {
  readonly [key: string]: DeploymentJsonValue;
}

export type ApplicationDeploymentGraphVersion = "archimancy.deploymentGraph/v1alpha1";
export type ApplicationDeploymentGraphMode = "fresh";
export type ApplicationDeploymentStrategy = "direct" | "kro";

export interface ApplicationDeploymentGraph {
  readonly apiVersion: ApplicationDeploymentGraphVersion;
  readonly kind: "ApplicationDeploymentGraph";
  readonly metadata: ApplicationDeploymentGraphMetadata;
  /** Canonical pre-mutation access contract that every target resource must implement. */
  readonly runtimeAccess: ApplicationRuntimeAccessPlan;
  readonly nodes: readonly ApplicationDeploymentNode[];
  readonly edges: readonly ApplicationDeploymentEdge[];
}

export interface ApplicationDeploymentGraphMetadata {
  readonly identity: ApplicationDeploymentIdentity;
  readonly mode: ApplicationDeploymentGraphMode;
  readonly strategy: ApplicationDeploymentStrategy;
  readonly sourceGraphDigest: string;
  readonly compilerVersion: string;
  readonly profileTransition?: DeploymentJsonObject;
}

export interface ApplicationDeploymentIdentity {
  readonly connection: ApplicationDeploymentConnectionIdentity;
  readonly application: string;
  readonly controlPlaneNamespace: string;
  readonly instance: string;
  readonly profile: string;
}

/**
 * A connection identity is non-secret and stable. It identifies a target, not
 * the credentials used to reach it.
 */
export interface ApplicationDeploymentConnectionIdentity {
  readonly provider: string;
  readonly cluster: string;
  readonly digest: string;
}

export type ApplicationDeploymentNodeKind =
  | "artifact"
  | "externalProvider"
  | "kubernetesComposition"
  | "kubernetesDirect"
  | "singleton"
  | "externalReference"
  | "secretReference"
  | "statusProjection";

export interface ApplicationDeploymentNodeBase<
  TKind extends ApplicationDeploymentNodeKind,
  TSpec extends DeploymentJsonObject,
> {
  readonly id: string;
  readonly kind: TKind;
  readonly contractVersion: number;
  readonly source: ApplicationDeploymentSource;
  readonly provider: ApplicationDeploymentProviderIdentity;
  readonly scope: ApplicationDeploymentNodeScope;
  readonly capabilities: ApplicationDeploymentNodeCapabilities;
  readonly configurationDigest: string;
  readonly inputs: Readonly<Record<string, ApplicationDeploymentInput>>;
  readonly outputs: readonly ApplicationDeploymentOutput[];
  readonly lifecycle: ApplicationDeploymentLifecycle;
  /**
   * Concrete provider-owned placement semantics. Kubernetes deployment nodes
   * must declare this explicitly; lifecycle code never infers cluster scope
   * from names, namespaces, or composition identifiers.
   */
  readonly infrastructure?: ApplicationDeploymentInfrastructureSemantics;
  /**
   * Provider-neutral admission evidence for cluster-scoped infrastructure.
   * A plan carrying a claim is not effect-safe until its verdict is allowed.
   */
  readonly clusterInfrastructure?: readonly ApplicationClusterInfrastructureClaim[];
  readonly spec: TSpec;
}

export interface ApplicationClusterInfrastructureClaim {
  readonly apiVersion: "archimancy.clusterInfrastructure/v1alpha1";
  readonly id: string;
  readonly resourceType: string;
  readonly scope: "cluster";
  readonly provider: ApplicationDeploymentProviderIdentity;
  /** Provider-native identity, such as a controller name or CIDR allocation. */
  readonly identity: string;
  /** Digest of non-secret compatibility inputs (cluster identity, CIDRs, versions). */
  readonly compatibilityDigest: string;
  readonly ownership: "application" | "shared" | "external";
  readonly incumbent?: ApplicationClusterInfrastructureIncumbent;
  readonly adoption: "none" | "exact" | "retained-state-migration";
  readonly verdict: "allowed" | "blocked";
  readonly effects: readonly string[];
  readonly cleanupOwner: string;
  readonly rollbackBoundary: string;
  readonly migration?: ApplicationClusterInfrastructureMigration;
  /** Authenticated provider observation consumed immediately before effects. */
  readonly discovery?: ApplicationClusterInfrastructureDiscoveryReceipt;
}

export interface ApplicationDeploymentInfrastructureSemantics {
  readonly apiVersion: "archimancy.infrastructureSemantics/v1alpha1";
  readonly scope: "application" | "cluster";
  /** Typed provider class, stable across composition/name refactors. */
  readonly class:
    | "namespace"
    | "api-prerequisite"
    | "controller"
    | "network"
    | "ingress"
    | "storage"
    | "registry"
    | "identity"
    | "database"
    | "queue"
    | "cache"
    | "observability"
    | "application";
  /** Canonical non-secret desired compatibility inputs. */
  readonly compatibility: DeploymentJsonObject;
}

export interface ApplicationClusterInfrastructureResourceObservation {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace?: string;
  readonly presence: "absent" | "present";
  readonly uid?: string;
  readonly resourceVersion?: string;
  /** Provider-keyed digest of live content, excluding only server bookkeeping and status. */
  readonly protectedContentDigest?: string;
  /** PVC only: content with the exact Kubernetes binding-controller fields removed. */
  readonly pvcStableContentDigest?: string;
  readonly pvcVolumeName?: string;
  readonly pvcVolumeUid?: string;
  readonly pvcBindingAnnotations?: Readonly<Record<string, string>>;
  /** PVC only: Kubernetes has accepted deletion but finalization is still in progress. */
  readonly deletionStarted?: true;
  /** PVC only: keyed content digest excluding verified Kubernetes deletion and binding fields. */
  readonly pvcDeletionStableContentDigest?: string;
  /** PVC only: signed finalizers, to admit removal of pvc-protection during deletion. */
  readonly pvcFinalizers?: readonly string[];
  readonly ownership?: "application" | "shared" | "external";
  readonly providerInfrastructureIdentity?: string;
  readonly compatibilityDigest?: string;
  readonly providerBindingDigest?: string;
  /** Desired identity or consequential coexisting infrastructure. */
  readonly relationship?: "desired" | "coexisting";
  readonly infrastructureClass?: ApplicationDeploymentInfrastructureSemantics["class"];
  readonly stateIdentity?: string;
}

export interface ApplicationClusterInfrastructureMigrationAuthorityObservation {
  readonly namespace: string;
  readonly name: string;
  readonly uid: string;
  readonly resourceVersion: string;
  readonly recordDigest: string;
  readonly issuerIdentity: string;
  readonly issuedAt: string;
  readonly nonce: string;
}

export interface ApplicationClusterInfrastructureExpectedTransition {
  readonly resources: readonly {
    readonly apiVersion: string;
    readonly kind: string;
    readonly name: string;
    readonly namespace?: string;
    readonly expectedPresence: "absent" | "present";
  }[];
}

/** Provider-enriched, signed pre-effect identity carried only in a receipt. */
export interface ApplicationClusterInfrastructureAuthorizedTransition {
  readonly resources: readonly ApplicationClusterInfrastructureAuthorizedTransitionResource[];
}

export type ApplicationClusterInfrastructureAuthorizedTransitionResource = {
    readonly apiVersion: string;
    readonly kind: string;
    readonly name: string;
    readonly namespace?: string;
    readonly expectedPresence: "absent" | "present";
  } & (
    | {
        readonly priorPresence: "absent";
        readonly priorUid?: never;
        readonly priorResourceVersion?: never;
      }
    | {
        readonly priorPresence: "present";
        readonly priorUid: string;
        readonly priorResourceVersion: string;
      }
  );

export interface ApplicationClusterInfrastructureDiscoveryReceipt {
  readonly apiVersion: "archimancy.clusterInfrastructureDiscovery/v1alpha1";
  readonly nodeId: string;
  readonly claimDigest: string;
  readonly clusterIdentity: string;
  readonly providerBindingIdentity: string;
  readonly providerBindingDigest: string;
  readonly desiredCompatibilityDigest: string;
  readonly resources: readonly ApplicationClusterInfrastructureResourceObservation[];
  readonly adoption: "none" | "exact" | "retained-state-migration";
  readonly verdict: "allowed" | "blocked";
  readonly observedAt: string;
  readonly expiresAt: string;
  readonly nonce: string;
  /** HMAC created by the provider discovery session; callers cannot mint it. */
  readonly authorityProof: string;
  readonly migration?: ApplicationClusterInfrastructureMigration;
  readonly migrationAuthority?: ApplicationClusterInfrastructureMigrationAuthorityObservation;
  /** Signed, single-use postcondition for the immediately following effect. */
  readonly expectedTransition?: ApplicationClusterInfrastructureAuthorizedTransition;
  /** Signed observation continuity only; these transitions never authorize another effect. */
  readonly pendingDeletions?: readonly ApplicationClusterInfrastructureAuthorizedTransitionResource[];
}

export interface ApplicationClusterInfrastructureIncumbent {
  readonly provider: ApplicationDeploymentProviderIdentity;
  readonly identity: string;
  readonly compatibilityDigest: string;
  readonly ownership: "application" | "shared" | "external";
}

export interface ApplicationClusterInfrastructureMigration {
  readonly recordId: string;
  readonly sourceIdentity: string;
  readonly targetIdentity: string;
  readonly sourceCompatibilityDigest: string;
  readonly targetCompatibilityDigest: string;
  readonly sourceStateIdentity: string;
  readonly targetStateIdentity: string;
  readonly approvedBy: string;
}

export interface ApplicationDeploymentSource {
  readonly semanticNodeId?: string;
  readonly artifactPath?: string;
  readonly file?: string;
  readonly line?: number;
  readonly column?: number;
}

export interface ApplicationDeploymentProviderIdentity {
  readonly interface: string;
  readonly implementation: string;
  readonly version: string;
}

export interface ApplicationDeploymentNodeScope {
  readonly connectionDigest: string;
  readonly namespace?: string;
}

export interface ApplicationDeploymentNodeCapabilities {
  readonly strategies: readonly ApplicationDeploymentStrategy[];
  /** True only when this node has an Alchemy materializer under the selected lifecycle authority. */
  readonly alchemy: boolean;
}

export type ApplicationDeploymentPersistence =
  | "state"
  | "redacted"
  | "reference"
  | "ephemeral";
export type ApplicationDeploymentSensitivity = "public" | "sensitive";

export interface ApplicationDeploymentOutput {
  readonly name: string;
  readonly type: ApplicationDeploymentOutputType;
  readonly sensitivity: ApplicationDeploymentSensitivity;
  readonly persistence: ApplicationDeploymentPersistence;
}

export type ApplicationDeploymentOutputType =
  | "string"
  | "number"
  | "boolean"
  | "json"
  | "secretReference"
  | "resourceReference"
  | "artifactReference"
  | "artifactDigest";

export type ApplicationDeploymentInput =
  | ApplicationDeploymentLiteralInput
  | ApplicationDeploymentOutputInput
  | ApplicationDeploymentSecretReferenceInput;

export interface ApplicationDeploymentLiteralInput {
  readonly kind: "literal";
  readonly value: DeploymentJsonValue;
}

export interface ApplicationDeploymentOutputInput {
  readonly kind: "output";
  readonly nodeId: string;
  readonly output: string;
  readonly sensitivity: ApplicationDeploymentSensitivity;
  readonly persistence: ApplicationDeploymentPersistence;
}

export interface ApplicationDeploymentSecretReferenceInput {
  readonly kind: "secretReference";
  readonly nodeId: string;
  readonly key?: string;
}

export interface ApplicationDeploymentLifecycle {
  readonly ownership: "application" | "shared" | "external";
  readonly deletion: "delete" | "retain" | "orphan" | "none";
  readonly adoption: "createOnly" | "createOrAdoptExact" | "externalOnly";
  readonly namespaceNodeId?: string;
}

export type ApplicationArtifactNodeSpec = DeploymentJsonObject & {
  readonly postgresMigration?: ApplicationPostgresMigrationArtifact;
  readonly postgresMigrationDigest?: string;
  readonly artifactType: "containerImage" | "wasmComponent" | "migration" | "generatedRuntime";
  readonly sourceDescriptor: DeploymentJsonObject;
  readonly executionNodeIds?: readonly string[];
  /** Exact semantic database dependencies, separate from executable membership. */
  readonly databaseConsumerNodeIds?: readonly string[];
  /** Exact non-secret Kubernetes credential identities mounted by this artifact. */
  readonly credentialProjections?: readonly ApplicationArtifactCredentialProjection[];
  /** Exact Kubernetes API grants required by code in this artifact. */
  readonly kubernetesPermissions?: readonly ApplicationArtifactKubernetesPermission[];
};

export interface ApplicationArtifactCredentialProjection extends DeploymentJsonObject {
  readonly target: "kubernetes";
  readonly namespace: string;
  readonly name: string;
  readonly keys: readonly string[];
}

export type ApplicationArtifactKubernetesPermission = DeploymentJsonObject & {
  readonly apiGroup: string;
  readonly resource: string;
  readonly scope: "Namespaced" | "Cluster";
  readonly namespace?: string;
  readonly verbs: readonly string[];
};

export type ApplicationExternalProviderNodeSpec = DeploymentJsonObject & {
  readonly resourceType: string;
  readonly controller?: string;
  readonly configuration?: DeploymentJsonObject;
};

export type ApplicationKubernetesCompositionNodeSpec = DeploymentJsonObject & {
  readonly compositionId: string;
  readonly fragmentIds: readonly string[];
  readonly namespaceNodeIds?: readonly string[];
  readonly materialized?: {
    readonly resources: readonly DeploymentJsonObject[];
    readonly status: DeploymentJsonObject;
  };
};

export type ApplicationKubernetesDirectNodeSpec = DeploymentJsonObject & {
  readonly compositionId: string;
  readonly reason: string;
  /**
   * Concrete, non-secret TypeKro composition input. Secret values remain
   * references and are resolved only by the operation host/provider.
   */
  readonly configuration?: DeploymentJsonObject;
};

export interface ApplicationSingletonNodeSpec extends DeploymentJsonObject {
  readonly singletonKey: string;
}

export interface ApplicationExternalReferenceNodeSpec extends DeploymentJsonObject {
  readonly referenceType: string;
  readonly reference: DeploymentJsonObject;
}

export type ApplicationSecretReferenceNodeSpec = DeploymentJsonObject & {
  readonly source: "kubernetesSecret" | "hostBinding";
  readonly name: string;
  readonly namespace?: string;
  readonly key?: string;
};

export interface ApplicationStatusProjectionNodeSpec extends DeploymentJsonObject {
  readonly field: string;
  readonly sourceNodeId: string;
  readonly sourcePath: string;
  readonly classification: "live" | "desired" | "static";
}

export type ApplicationArtifactDeploymentNode = ApplicationDeploymentNodeBase<
  "artifact",
  ApplicationArtifactNodeSpec
>;
export type ApplicationExternalProviderDeploymentNode = ApplicationDeploymentNodeBase<
  "externalProvider",
  ApplicationExternalProviderNodeSpec
>;
export type ApplicationKubernetesCompositionDeploymentNode =
  ApplicationDeploymentNodeBase<
    "kubernetesComposition",
    ApplicationKubernetesCompositionNodeSpec
  >;
export type ApplicationKubernetesDirectDeploymentNode = ApplicationDeploymentNodeBase<
  "kubernetesDirect",
  ApplicationKubernetesDirectNodeSpec
>;
export type ApplicationSingletonDeploymentNode = ApplicationDeploymentNodeBase<
  "singleton",
  ApplicationSingletonNodeSpec
>;
export type ApplicationExternalReferenceDeploymentNode =
  ApplicationDeploymentNodeBase<
    "externalReference",
    ApplicationExternalReferenceNodeSpec
  >;
export type ApplicationSecretReferenceDeploymentNode =
  ApplicationDeploymentNodeBase<
    "secretReference",
    ApplicationSecretReferenceNodeSpec
  >;
export type ApplicationStatusProjectionDeploymentNode =
  ApplicationDeploymentNodeBase<
    "statusProjection",
    ApplicationStatusProjectionNodeSpec
  >;
export type ApplicationDeploymentNode =
  | ApplicationArtifactDeploymentNode
  | ApplicationExternalProviderDeploymentNode
  | ApplicationKubernetesCompositionDeploymentNode
  | ApplicationKubernetesDirectDeploymentNode
  | ApplicationSingletonDeploymentNode
  | ApplicationExternalReferenceDeploymentNode
  | ApplicationSecretReferenceDeploymentNode
  | ApplicationStatusProjectionDeploymentNode;

export type ApplicationDeploymentEdgeKind =
  | "requiresOutput"
  | "requiresReady"
  | "installsApi"
  | "owns"
  | "retains"
  | "publishes"
  | "projectsStatus";

/** Provider-owned canonical physical identity, independent of logical declaration ID. */
export interface ApplicationDeploymentPhysicalResourceClaim {
  readonly nodeId: string;
  readonly connectionDigest: string;
  readonly resourceType: string;
  /** Exact provider-native name/key, including its namespace when applicable. */
  readonly identity: string;
}

export interface ApplicationDeploymentEdge {
  readonly from: string;
  readonly to: string;
  readonly relationship: ApplicationDeploymentEdgeKind;
  readonly output?: string;
}

export interface ApplicationDeploymentDiagnostic {
  readonly severity: "error" | "warning";
  readonly code: ApplicationDeploymentDiagnosticCode;
  readonly message: string;
  readonly nodeId?: string;
  readonly edge?: ApplicationDeploymentEdge;
  readonly source?: ApplicationDeploymentSource;
}

export type ApplicationDeploymentDiagnosticCode =
  | "DEPLOYMENT_GRAPH_INVALID"
  | "DEPLOYMENT_IDENTITY_INVALID"
  | "DEPLOYMENT_NODE_DUPLICATE"
  | "DEPLOYMENT_NODE_INVALID"
  | "DEPLOYMENT_EDGE_INVALID"
  | "DEPLOYMENT_EDGE_CYCLE"
  | "DEPLOYMENT_OUTPUT_INVALID"
  | "DEPLOYMENT_SECRET_UNSAFE"
  | "DEPLOYMENT_CONNECTION_UNSAFE"
  | "DEPLOYMENT_LIFECYCLE_UNSAFE"
  | "DEPLOYMENT_STRATEGY_UNSUPPORTED"
  | "DEPLOYMENT_SINGLETON_DRIFT"
  | "DEPLOYMENT_STATUS_INVALID"
  | "DEPLOYMENT_INFRASTRUCTURE_UNSAFE";

export interface ApplicationDeploymentValidationResult {
  readonly valid: boolean;
  readonly diagnostics: readonly ApplicationDeploymentDiagnostic[];
}
