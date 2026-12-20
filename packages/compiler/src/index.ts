/** @internal Generated web artifact compatibility stamp, not an authoring option. */
export { jsonSchemaCallableValidationProtocol as applicationQueryValidationArtifactProtocol } from '@archimancy/sdk/schema-runtime';
export { localWebBuildProfileEnvironment, localWebBuildRootEnvironment } from '@archimancy/deployment-contract';
export type { DeclaredLocalWebArtifactRoot } from './application-host/index.js';
export { localWebAuthorityDeclarationDigest } from './application-host/local-web-authority.js';
export { verifyDeclaredLocalWebArtifact } from './application-host/local-web-artifact.js';
export { readDeclaredLocalApplicationWebBuild, type DeclaredLocalApplicationWebBuild, withDeclaredLocalWebBuildWorkspace } from './application-host/local-web-build-inputs.js';
export { localCompilerSupplierContentIdentity } from './pipeline/application-discovery-reuse.js';
export { createLocalCompiledGenerationCache } from './pipeline/local-compiled-generation-cache.js';
export * from './application-agents/index.js';
export * from './application-deployment-graph.js';
export * from './application-facade/index.js';
export { applicationFacadeReexportPartitions, type ApplicationFacadeReexportPartition } from './application-facade/reexport-partitions.js';
export * from './application-fetch-gateway/index.js';
export * from './application-mcp/index.js';
export * from './application-operations/index.js';
export * from './application-workload-sizing.js';
export * from './artifacts/index.js';
export * from './artifacts/storage.js';
export * from './bundling/index.js';
/** @internal Version-matched server bundler integration. */
export { nativeServerRuntimeExternals } from './bundling/native-runtime-installation.js';
export * from './container-image/index.js';
export * from './diagnostics/index.js';
export * from './discovery/index.js';
export type * from './interfaces.js';
export * from './kubernetes-schema/index.js';
export * from './kubernetes-yaml/index.js';
export * from './manifest/index.js';
export * from './operator-host-image.js';
export * from './output-lifecycle.js';
export { type CompilationObservation, createCompilationObservation, type LocalRuntimeRootReferenceObservation, observeCompilationPhase, recordCompilationCacheDecision } from './pipeline/compilation-observation.js';
/** @internal Inheritance is a version-matched server composition bridge, not a DTO issuer. */
export { type LocalRuntimeCompilerDiscoveryFailure, localRuntimeCompilerDiscoveryFailure, inheritLocalRuntimeCompilerDiscoveryFailure } from './pipeline/compiler-discovery-failure.js';
export { localRuntimeAdmissionFailure } from './pipeline/local-runtime-admission-failure.js';
/** Closed passive diagnostic; capture the exact initialize failure before serializing it. */
export { type LocalRuntimeQueryCompilerInitializationFailure, localRuntimeQueryCompilerInitializationFailure } from './pipeline/local-query-compiler-initialization-failure.js';
/** Closed passive projection for an exact issued warm request failure; no original Error inspection. */
export { type LocalRuntimeQueryCompilerRequestFailure, localRuntimeQueryCompilerRequestFailure } from './pipeline/local-query-compiler-request-failure.js';
export { applicationSourceWorkspaceRoot } from './pipeline/entrypoint-handler-instrumentation.js';
export * from './pipeline/index.js';
export { assertApiLocalApplicationRuntimeConfiguration, compileApiLocalApplicationRuntime, localApplicationMigrationSourceIdentity, localApplicationRuntimeSourceIdentity } from './pipeline/local-application-runtime.js';
export { DEFAULT_LOCAL_RUNTIME_COMPILER_PROCESS_POLICY, type LocalRuntimeCompilerEmissionDescriptor, type LocalRuntimeCompilerExitObservation, type LocalRuntimeCompilerGenerationCompletion, type LocalRuntimeCompilerProcessPolicy, localRuntimeCompilerExitObservation, resolveLocalRuntimeCompilerProcessPolicy } from './pipeline/local-runtime-compiler-process.js';
export { type LocalRuntimeListenerHostPolicy, resolveLocalRuntimeListenerHostPolicy } from './pipeline/local-runtime-listener-host-policy.js';
/** @internal Pure policy snapshot for the maintained issuer's private qualification scope. */
export { type LocalRuntimeGenerationPin, type LocalRuntimeGenerationRetentionPolicy, type LocalRuntimeRetainedGeneration, snapshotLocalRuntimeGenerationRetentionPolicy } from './pipeline/local-runtime-generation-retention.js';
/** @internal Diagnostic hashes grant no compilation or workload authority. */
export { localRuntimeGraphFingerprint } from './pipeline/local-runtime-graph-reproof.js';
/** Privileged native issuer bridge: immutable output bytes, never application authority. */
export type { LocalRuntimeGenerationInventoryBudgetObservation, LocalRuntimeGenerationInventoryCurrentnessObservation } from './pipeline/local-runtime-generation-inventory.js';
export type { LocalRuntimeGenerationAllocation } from './pipeline/local-runtime-generation-directory.js';
export { createLocalRuntimeOutputReuseLifetime, type LocalRuntimeBaselineReference, type LocalRuntimeOutputReuseLifetime, type LocalRuntimeOutputReusePreparation, resolveLocalRuntimeOutputReuse } from './pipeline/local-runtime-output-reuse.js';
export { DEFAULT_LOCAL_RUNTIME_PREFLIGHT_HOST_POLICY, LOCAL_RUNTIME_MAX_PARALLELISM_ENVIRONMENT, type LocalRuntimePreflightHostPolicy, parseLocalRuntimeMaxParallelism, resolveLocalRuntimePreflightHostPolicy, withLocalRuntimeHostCoreBudget } from './pipeline/local-runtime-preflight-host-policy.js';
export * from './runtime-contract/index.js';
export * from './wasm-component/index.js';
