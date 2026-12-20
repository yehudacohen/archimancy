import type {
  ApplicationGraphArtifactReference,
  ApplicationWorkloadAuthorityEnvelope,
  JsonObject,
} from '@archimancy/core';
import type {
  ApplicationArtifactCredentialProjection,
  ApplicationArtifactKubernetesPermission,
  ApplicationEventConsumerDependency,
  ApplicationPostgresMigrationArtifact,
  ApplicationRuntimeExecutionFiles,
} from '@archimancy/deployment-contract';
import type { GeneratedApplicationAgentArtifact } from '../application-agents/index.js';
import type { GeneratedApplicationContainerArtifact } from '../application-containers/index.js';
import type { GeneratedApplicationHttpArtifact } from '../application-http/index.js';
import type { GeneratedApplicationJobArtifact } from '../application-jobs/index.js';
import type { GeneratedApplicationLakehousePublisherArtifact } from '../application-lakehouse-publishers/index.js';
import type { GeneratedApplicationManagedModelArtifact } from '../application-managed-models/index.js';
import type { GeneratedApplicationMcpArtifact } from '../application-mcp/index.js';
import type { GeneratedApplicationMigrationArtifact } from '../application-migrations/index.js';
import type { GeneratedApplicationProcessorArtifact } from '../application-processors/index.js';
import type { GeneratedApplicationReactiveArtifact } from '../application-reactive/index.js';
import type { GeneratedApplicationSatelliteHubArtifact } from '../application-satellites/hub-workload.js';
import type { GeneratedApplicationWorkflowArtifact } from '../application-workflows/index.js';
import type { ArtifactInventory } from '../artifacts/storage.js';

/** Public contracts for one emitted TypeKro application bundle. */
export interface TypeKroCompositionResource extends JsonObject {
  readonly apiVersion: string;
  readonly kind: string;
  readonly metadata: JsonObject & {
    readonly name: string;
    readonly namespace?: string;
  };
}

export interface TypeKroCompositionBundleManifest extends JsonObject {
  readonly apiVersion: 'archimancy.com/v1alpha1';
  readonly kind: 'TypeKroCompositionBundle';
  readonly metadata: JsonObject & { readonly name: string };
  readonly spec: JsonObject & {
    /** Supplier validator semantics embedded by the maintained runtime emitters. */
    readonly runtimeSchemaValidationProtocol?: string;
    readonly entrypoint: string;
    readonly exportName?: string;
    readonly resourceCount: number;
    readonly operators: readonly TypeKroCompositionOperatorArtifactReference[];
    readonly applicationGraph?: ApplicationGraphArtifactReference;
    readonly implementationPlans?: {
      readonly apiVersion: 'archimancy.implementationPlanSet/v1alpha1';
      readonly path: string;
      readonly digest: string;
      readonly count: number;
    };
    readonly operationCatalog?: {
      readonly apiVersion: 'archimancy.operationCatalog/v1alpha1';
      readonly revision: string;
      readonly path: string;
      readonly digest: string;
    };
    readonly publicInvocationPolicies?: {
      readonly apiVersion: 'archimancy.compiled-public-invocation-policies/v2';
      readonly path: string;
      readonly digest: string;
      readonly selectedProfile: string;
      readonly configurationDigest: string;
      readonly policySetDigest: string;
    };
    readonly workloadAuthority?: {
      readonly apiVersion: 'archimancy.workloadAuthoritySet/v1alpha1';
      readonly path: string;
      readonly digest: string;
      readonly count: number;
    };
    readonly migrations?: readonly TypeKroCompositionMigrationArtifactReference[];
    readonly processors?: readonly TypeKroCompositionProcessorArtifactReference[];
    readonly jobs?: readonly TypeKroCompositionJobArtifactReference[];
    readonly managedModels?: readonly TypeKroCompositionManagedModelArtifactReference[];
    readonly lakehousePublishers?: readonly TypeKroCompositionLakehousePublisherArtifactReference[];
    readonly workflows?: readonly TypeKroCompositionWorkflowArtifactReference[];
    readonly reactive?: readonly TypeKroCompositionReactiveArtifactReference[];
    readonly mcp?: readonly TypeKroCompositionMcpArtifactReference[];
    readonly agents?: readonly TypeKroCompositionAgentArtifactReference[];
    readonly http?: readonly TypeKroCompositionHttpArtifactReference[];
    readonly satellites?: readonly TypeKroCompositionSatelliteHubArtifactReference[];
    readonly applicationHost?: TypeKroCompositionApplicationHostArtifactReference;
  };
}

export interface TypeKroCompositionOperatorArtifactReference extends JsonObject {
  readonly name: string;
  readonly manifest: string;
  readonly outDir: string;
}

export interface TypeKroCompositionApplicationHostArtifactReference extends JsonObject {
  readonly databaseConsumerNodeIds?: readonly string[];
  readonly nodeId: string;
  readonly frameworkCredentials: readonly TypeKroCompositionFrameworkCredentialReference[];
  readonly localRuntime?: JsonObject & {
    readonly source: string;
    readonly digest: string;
    readonly readiness: JsonObject & { readonly path: string; readonly port: number };
    readonly runtimeEndpoints: readonly (JsonObject & { readonly nodeId: string; readonly environmentName: string })[];
  };
}

export interface TypeKroCompositionProcessorArtifactReference extends JsonObject {
  readonly databaseConsumerNodeIds?: readonly string[];
  readonly eventConsumer?: ApplicationEventConsumerDependency & JsonObject;
  readonly name: string;
  readonly nodeId: string;
  readonly executionNodeIds?: readonly string[];
  readonly manifest: string;
  readonly source: string;
  readonly digest: string;
  readonly sizeBytes: number;
  readonly container: TypeKroCompositionContainerArtifactReference;
  readonly frameworkCredentials?: readonly TypeKroCompositionFrameworkCredentialReference[];
}

export interface TypeKroCompositionJobArtifactReference extends JsonObject {
  readonly databaseConsumerNodeIds?: readonly string[];
  readonly name: string;
  readonly nodeId: string;
  readonly executionNodeIds?: readonly string[];
  readonly jobIds: readonly string[];
  /** Local only: the controller's readiness probe and the variables Local must issue before it starts. */
  readonly readiness?: JsonObject & { readonly path: string; readonly port: number };
  readonly requiredNativeEnvironment?: JsonObject & { readonly apiVersion: 'archimancy.requiredNativeEnvironment/v1alpha1'; readonly coverage: 'compiler-registered-readers'; readonly environmentNames: readonly string[] };
  readonly manifest: string;
  readonly source: string;
  readonly digest: string;
  readonly sizeBytes: number;
  readonly container: TypeKroCompositionContainerArtifactReference;
  readonly frameworkCredentials?: readonly TypeKroCompositionFrameworkCredentialReference[];
}

export interface TypeKroCompositionManagedModelArtifactReference extends JsonObject {
  readonly name: string;
  readonly nodeId: string;
  readonly executionNodeIds?: readonly string[];
  readonly modelIds: readonly string[];
  readonly manifest: string;
  readonly source: string;
  readonly digest: string;
  readonly sizeBytes: number;
  readonly container: TypeKroCompositionContainerArtifactReference;
  readonly frameworkCredentials?: readonly TypeKroCompositionFrameworkCredentialReference[];
}

export interface TypeKroCompositionLakehousePublisherArtifactReference extends JsonObject {
  readonly databaseConsumerNodeIds?: readonly string[];
  readonly eventConsumer?: ApplicationEventConsumerDependency & JsonObject;
  readonly name: string;
  readonly nodeId: string;
  readonly executionNodeIds?: readonly string[];
  readonly manifest: string;
  readonly source: string;
  readonly digest: string;
  readonly sizeBytes: number;
  readonly container: TypeKroCompositionContainerArtifactReference;
  readonly localSource: string;
  readonly localDigest: string;
  readonly localSizeBytes: number;
  readonly localReadiness?: { readonly path: string; readonly port: number } & JsonObject;
  readonly frameworkCredentials?: readonly TypeKroCompositionFrameworkCredentialReference[];
  readonly localFrameworkCredentials?: readonly TypeKroCompositionFrameworkCredentialReference[];
  readonly localRuntimeEndpoints?: readonly TypeKroCompositionRuntimeEndpointReference[];
  readonly localRequiredNativeEnvironment?: JsonObject & { readonly apiVersion: 'archimancy.requiredNativeEnvironment/v1alpha1'; readonly coverage: 'compiler-registered-readers'; readonly environmentNames: readonly string[] };
}

export interface TypeKroCompositionWorkflowArtifactReference extends JsonObject {
  readonly databaseConsumerNodeIds?: readonly string[];
  readonly workflowGateway?: { readonly endpoint: string; readonly namespace: string; readonly callers: readonly { readonly nodeId: string; readonly identity: string }[] };
  readonly name: string;
  readonly nodeId: string;
  readonly executionNodeIds?: readonly string[];
  readonly manifest: string;
  readonly source: string;
  readonly digest: string;
  readonly sizeBytes: number;
  readonly container: TypeKroCompositionContainerArtifactReference;
  readonly runtimeEndpoints?: readonly TypeKroCompositionRuntimeEndpointReference[];
  readonly frameworkCredentials?: readonly TypeKroCompositionFrameworkCredentialReference[];
  readonly credentialProjections?: readonly ApplicationArtifactCredentialProjection[];
  readonly kubernetesPermissions?: readonly ApplicationArtifactKubernetesPermission[];
}

export interface TypeKroCompositionReactiveArtifactReference extends JsonObject {
  readonly databaseConsumerNodeIds?: readonly string[];
  readonly processGroupMembers?: readonly (JsonObject & {
    readonly nodeId: string;
    readonly scope: string;
    readonly databaseConsumerNodeIds: readonly string[];
    readonly requiredNativeEnvironment?: JsonObject & { readonly apiVersion: 'archimancy.requiredNativeEnvironment/v1alpha1'; readonly coverage: 'compiler-registered-readers'; readonly environmentNames: readonly string[] };
  })[];
  readonly runtimeEndpoints?: readonly TypeKroCompositionRuntimeEndpointReference[];
  readonly name: string;
  readonly nodeId: string;
  readonly executionNodeIds?: readonly string[];
  readonly kind:
    | 'queryGateway'
    | 'projectionWorker'
    | 'searchProjectionWorker'
    | 'streamProcessorWorker'
    | 'feedWorker'
    | 'scheduleControlWorker';
  readonly manifest: string;
  readonly source: string;
  readonly digest: string;
  readonly sizeBytes: number;
  readonly container: TypeKroCompositionContainerArtifactReference;
  readonly frameworkCredentials?: readonly TypeKroCompositionFrameworkCredentialReference[];
  readonly credentialProjections?: readonly ApplicationArtifactCredentialProjection[];
  readonly kubernetesPermissions?: readonly ApplicationArtifactKubernetesPermission[];
}

export interface TypeKroCompositionAgentArtifactReference extends JsonObject {
  readonly databaseConsumerNodeIds?: readonly string[];
  readonly name: string;
  readonly nodeId: string;
  readonly executionNodeIds?: readonly string[];
  readonly manifest: string;
  readonly source: string;
  readonly digest: string;
  readonly sizeBytes: number;
  readonly container: TypeKroCompositionContainerArtifactReference;
  readonly runtimeEndpoints?: readonly TypeKroCompositionRuntimeEndpointReference[];
  readonly frameworkCredentials?: readonly TypeKroCompositionFrameworkCredentialReference[];
}

export interface TypeKroCompositionHttpArtifactReference extends JsonObject {
  readonly databaseConsumerNodeIds?: readonly string[];
  readonly name: string;
  readonly serverId: string;
  readonly executionNodeIds?: readonly string[];
  readonly manifest: string;
  readonly source: string;
  readonly digest: string;
  readonly sizeBytes: number;
  readonly container: TypeKroCompositionContainerArtifactReference;
  readonly frameworkCredentials?: readonly TypeKroCompositionFrameworkCredentialReference[];
}

export interface TypeKroCompositionSatelliteHubArtifactReference extends JsonObject {
  readonly databaseConsumerNodeIds?: readonly string[];
  readonly name: string;
  readonly nodeId: string;
  readonly satelliteName: string;
  readonly executionNodeIds?: readonly string[];
  readonly manifest: string;
  readonly source: string;
  readonly digest: string;
  readonly sizeBytes: number;
  readonly container: TypeKroCompositionContainerArtifactReference;
  readonly frameworkCredentials?: readonly TypeKroCompositionFrameworkCredentialReference[];
}

export interface TypeKroCompositionMcpArtifactReference extends JsonObject {
  readonly databaseConsumerNodeIds?: readonly string[];
  readonly name: string;
  readonly serverId: string;
  readonly executionNodeIds?: readonly string[];
  readonly manifest: string;
  readonly source: string;
  readonly digest: string;
  readonly sizeBytes: number;
  readonly container: TypeKroCompositionContainerArtifactReference;
  readonly runtimeEndpoints?: readonly TypeKroCompositionRuntimeEndpointReference[];
  readonly frameworkCredentials?: readonly TypeKroCompositionFrameworkCredentialReference[];
}

export interface TypeKroCompositionFrameworkCredentialReference extends JsonObject {
  readonly kind:
    | 'agent-query-context'
    | 'context'
    | 'cursor'
    | 'http-context'
    | 'internal-operation'
    | 'local-resource'
    | 'task-operation-context'
    | 'task-query-context'
    | 'task-query-authority'
    | 'runtime-secret-writer'
    | 'runtime-secret-custodian';
  readonly environmentName: string;
}

export interface TypeKroCompositionRuntimeEndpointReference extends JsonObject {
  readonly requiredAt?: 'startup' | 'invocation';
  readonly nodeId: string;
  readonly environmentName: string;
}

export interface TypeKroCompositionContainerArtifactReference extends JsonObject {
  /** Data-only emitted launch/build input set, not native reuse authority. */
  readonly executionFiles?: ApplicationRuntimeExecutionFiles;
  readonly retainedPayload?: NonNullable<GeneratedApplicationContainerArtifact['retainedPayload']>;
  readonly image: string;
  readonly imageName: string;
  readonly tag: string;
  readonly baseImage: string;
  readonly contextPath: string;
  readonly dockerfilePath: string;
  readonly entrypoint: string;
  readonly command: readonly string[];
  readonly sourceDigest: string;
}

export interface TypeKroCompositionMigrationArtifactReference extends JsonObject {
  readonly name: string;
  readonly databaseProviderId: string;
  readonly sqlDigest: string;
  readonly manifest: string;
  readonly source: string;
  readonly digest: string;
  readonly postgresMigration?: ApplicationPostgresMigrationArtifact;
  readonly postgresMigrationDigest?: string;
  readonly drizzleMigrationsPath?: string;
  readonly retainedAdoption?: { readonly source: string; readonly sqlDigest: string };
  readonly retainedAfterFramework?: { readonly source: string; readonly sqlDigest: string };
  readonly container?: TypeKroCompositionContainerArtifactReference;
}

export interface TypeKroCompositionArtifacts {
  readonly manifest: TypeKroCompositionBundleManifest;
  readonly resources: readonly TypeKroCompositionResource[];
  readonly manifestJsonPath: string;
  readonly resourcesJsonPath: string;
  readonly combinedYamlPath: string;
  readonly applyScriptPath: string;
  readonly resourceYamlPaths: readonly string[];
  readonly instanceYamlPaths: readonly string[];
  readonly applicationGraphJsonPath?: string;
  readonly implementationPlansJsonPath?: string;
  readonly operationCatalogJsonPath?: string;
  readonly publicInvocationPoliciesJsonPath?: string;
  readonly workloadAuthorityJsonPath?: string;
  readonly workloadAuthority: readonly ApplicationWorkloadAuthorityEnvelope[];
  readonly agentArtifacts: readonly GeneratedApplicationAgentArtifact[];
  readonly httpArtifacts: readonly GeneratedApplicationHttpArtifact[];
  readonly mcpArtifacts: readonly GeneratedApplicationMcpArtifact[];
  readonly migrationArtifacts: readonly GeneratedApplicationMigrationArtifact[];
  readonly processorArtifacts: readonly GeneratedApplicationProcessorArtifact[];
  readonly jobArtifacts: readonly GeneratedApplicationJobArtifact[];
  readonly managedModelArtifacts: readonly GeneratedApplicationManagedModelArtifact[];
  readonly lakehousePublisherArtifacts: readonly GeneratedApplicationLakehousePublisherArtifact[];
  readonly workflowArtifacts: readonly GeneratedApplicationWorkflowArtifact[];
  readonly reactiveArtifacts: readonly GeneratedApplicationReactiveArtifact[];
  readonly satelliteHubArtifacts?: readonly GeneratedApplicationSatelliteHubArtifact[];
  readonly operatorArtifacts: readonly TypeKroCompositionOperatorArtifacts[];
  readonly artifactInventory?: ArtifactInventory;
}

export interface TypeKroCompositionOperatorArtifacts {
  readonly operatorName: string;
  readonly outDir: string;
  readonly manifestJsonPath: string;
}
