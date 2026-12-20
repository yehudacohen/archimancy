import { withLocalDevWorkflowQualificationSelection } from '../application-workflows/local-dev-emission.js';
import type { LocalDevWorkflowEmissionData } from '../application-workflows/local-dev-emission-data.js';
import type { ApplicationGraph } from '@archimancy/core';
import { throwLocalRuntimeCompilerEmissionFailure } from '../application-containers/execution-file-diagnostic.js';
import { firstLocalRuntimeGraphMismatch, localRuntimeGraphFingerprint } from './local-runtime-graph-reproof.js';
import { assertLocalRuntimeCompilerDiscoveryReproof, failLocalRuntimeSourceReproof } from './local-runtime-source-reproof.js';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { withCompilerEmissionConcurrency } from '../emission-settlement.js';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract/value-digest';
import { localCapturedValidationMembers, withLocalCapturedValidationScope } from '../application-host/local-captured-validation-scope.js';
import { withLocalWebArtifacts } from '../application-host/index.js';
import { withCapturedLocalApplicationWebArtifact } from '../application-host/local-web-artifact.js';
import { assertOwnedCompilerDiscoverySourceCurrent, assertPreparedCompilerDiscoveryCurrent, withOwnedCompilerDiscoverySnapshot } from './entrypoint-discovery.js';
import { compileTypeKroComposition, type DiscoveredApplicationGraph, discoverApplicationGraphWithExports } from './index.js';
import { withLocalQueryMemberEmission } from '../application-reactive/local-query-members.js';
import { localApplicationRuntimeSourceSnapshot } from './local-application-runtime.js';
import { bundleApplicationCompositionRuntimeEntrypoint } from './runtime-entrypoint.js';
import { observeCompilationPhase } from './compilation-observation.js';
import { withLocalRuntimeArtifactSelection } from './local-runtime-artifact-selection.js';
import type { LocalRuntimeCompilerEmissionDescriptor, LocalRuntimeCompilerEmissionResult } from './local-runtime-compiler-process.js';
import { nativePrivateConfigurationGenerationReferences, snapshotNativePrivateConfigurationEmissionMetadata, withNativePrivateConfigurationFiles, withRetainedNativePrivateConfigurationFiles } from './native-private-configuration-files.js';
import { nativePrivateCredentialGenerationReferences, snapshotNativePrivateCredentialEmissionMetadataInput, withNativePrivateCredentialEmissionMetadata } from './native-private-credential-references.js';

/** @internal One genuine discovery/snapshot corridor for fixed compiler hosts.
 * The callback stays inside the maintained discovery and captured-validation
 * scopes. Data graph/plan/runtime-source comparisons run before it. This is not
 * workload authority or a joined compiler completion. Final source closure
 * reproof remains with the owning cold/warm operation at its actual boundary. */
export async function withReprovedLocalRuntimeCompilerSource<T>(input: LocalRuntimeCompilerEmissionDescriptor,
  use: (source: { readonly graph: ApplicationGraph;
    readonly snapshot: Awaited<ReturnType<typeof localApplicationRuntimeSourceSnapshot>> }) => Promise<T>,
  prepared?: DiscoveredApplicationGraph): Promise<T> {
  const compile = () => withLocalCapturedValidationScope(async () => {
    const discovered = prepared ? { ok: true as const, value: prepared }
      : await observeCompilationPhase('discovery', () => discoverApplicationGraphWithExports(input.entrypoint, input.compositionName,
        { profile: input.profile, configuration: input.configurationEnvironment }));
    assertLocalRuntimeCompilerDiscoveryReproof({ ok: discovered.ok,
      selectedPlanPresent: discovered.ok && !!discovered.value.selectedImplementationPlan,
      ...(discovered.ok && discovered.value.selectedImplementationPlan ? { sourceBundleDigest: discovered.value.sourceBundleDigest,
        graphDigest: digestApplicationDeploymentValue(discovered.value.graph),
        planDigest: digestApplicationDeploymentValue(discovered.value.selectedImplementationPlan) } : {}) }, input, () => {
      if (!input.graphFingerprint || !discovered.ok) return undefined;
      const observed = localRuntimeGraphFingerprint(discovered.value.graph);
      return observed ? firstLocalRuntimeGraphMismatch(input.graphFingerprint, observed) : undefined;
    }, discovered);
    if (!discovered.ok) failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_DISCOVERY_REFUSED');
    const snapshot = await localApplicationRuntimeSourceSnapshot(discovered.value.graph, input.entrypoint);
    if (snapshot.identity !== input.expectedRuntimeSourceIdentity) failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_RUNTIME_SNAPSHOT_MISMATCH');
    return use({ graph: discovered.value.graph, snapshot });
  });
  const run = async () => {
    if (!prepared) return withOwnedCompilerDiscoverySnapshot(input.entrypoint, input.sourceBundleDigest, compile);
    await assertPreparedCompilerDiscoveryCurrent(input.entrypoint, input.sourceBundleDigest);
    return compile();
  };
  return withLocalWebArtifacts(input.ignorePrebuiltWebArtifacts ?? input.declaredWebArtifactRoot, run);
}

/** Fixed supplier child: emits source artifacts, never workload/lease authority.
 * Discovery and emission share the same genuine module evaluation in this child.
 * Parser checks stay in this capped process and its owned process group. */
export async function emitLocalRuntimeInCompilerProcess(input: LocalRuntimeCompilerEmissionDescriptor,
  prepared?: DiscoveredApplicationGraph): Promise<LocalRuntimeCompilerEmissionResult> {
  return withCompilerEmissionConcurrency(4, () => withReprovedLocalRuntimeCompilerSource(input, async ({ snapshot }) => {
    // Private IPC contains emission metadata only. Both scopes validate
    // the actual selected runtime slots; these DTOs issue no nominal credentials,
    // workload contributions, protected-source read grants or effect authority.
    const privateConfiguration = snapshotNativePrivateConfigurationEmissionMetadata(input.privateConfiguration);
    // Metadata scope validates exact own fields, runtime digest and refs;
    // parent adoption still requires its original nominal credential proofs.
    const credentialMetadata = snapshotNativePrivateCredentialEmissionMetadataInput(input.privateCredentialMetadata);
    let workflowQualification: LocalDevWorkflowEmissionData | undefined;
    const retained = input.retainedPrivateConfiguration;
    const withConfigurationFiles = <T>(emit: () => Promise<T>) => retained
      ? withRetainedNativePrivateConfigurationFiles(retained.root, privateConfiguration, retained.files, emit)
      : withNativePrivateConfigurationFiles(input.outDir, privateConfiguration, emit);
    const compile = () => withLocalRuntimeArtifactSelection(input.artifactTargets, () =>
      withLocalQueryMemberEmission(() => withNativePrivateCredentialEmissionMetadata(credentialMetadata, () =>
      withConfigurationFiles(() =>
        withCapturedLocalApplicationWebArtifact(input.entrypoint, snapshot.web, () => compileTypeKroComposition({
          entrypoint: input.entrypoint, compositionName: input.compositionName, profile: input.profile,
          configuration: input.configurationEnvironment, outDir: input.outDir,
          executionTarget: 'local', operationCatalogPolicy: 'development',
          artifactStorage: { retention: 'retained', retainedOutputBudgetBytes: input.retainedOutputBudgetBytes },
          ...(privateConfiguration.length ? { privateConfiguration } : {}),
          runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
          portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
            allowNetworkAccess: true, allowedHostImports: [], sourceMaps: { emit: false, includeSourceContent: false, redactPaths: true } },
        }))))));
    const compiled = input.workflowQualificationWorkerId === undefined ? await compile()
      : await withLocalDevWorkflowQualificationSelection(input.workflowQualificationWorkerId,compile).then(selected => {
        workflowQualification = selected.candidate; return selected.value;
      });
    if (!compiled.result.ok) throwLocalRuntimeCompilerEmissionFailure(compiled.result.error);
    const manifestJsonPath = join(input.outDir, 'typekro', 'typekro-composition.json');
    if (compiled.result.value.artifacts.manifestJsonPath !== manifestJsonPath) throw new Error('LOCAL_RUNTIME_COMPILER_EMISSION_FAILED');
    if (!input.artifactTargets && snapshot.web && !compiled.consumed) failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_WEB_NOT_CONSUMED');
    const emittedManifest: unknown = JSON.parse(await readFile(manifestJsonPath, 'utf8'));
    const emittedSpec = emittedManifest && typeof emittedManifest === 'object' ? Reflect.get(emittedManifest, 'spec') : undefined;
    const hasWorkflowGateway = emittedSpec && typeof emittedSpec === 'object'
      && ['processors', 'lakehousePublishers', 'workflows', 'reactive', 'agents', 'http', 'mcp', 'jobs'].some(field => {
        const entries: unknown = Reflect.get(emittedSpec, field);
        return Array.isArray(entries) && entries.some(entry => entry && typeof entry === 'object' && Reflect.get(entry, 'workflowGateway') !== undefined);
      });
    const authoritySource = !input.artifactTargets && input.localResourceAuthorityModule && hasWorkflowGateway
      ? await bundleApplicationCompositionRuntimeEntrypoint(input.localResourceAuthorityModule, join(input.outDir, 'local-resource-authority.mjs')) : undefined;
    const resourceAuthority = authoritySource ? { source: authoritySource, digest: 'sha256:' + createHash('sha256').update(await readFile(authoritySource)).digest('hex') } : undefined;
    await assertOwnedCompilerDiscoverySourceCurrent(input.entrypoint, input.sourceBundleDigest);
    return Object.freeze({ manifestJsonPath, manifestDigest: 'sha256:' + createHash('sha256').update(await readFile(manifestJsonPath)).digest('hex'),
      consumedWeb: compiled.consumed, privateConfigurationFiles: nativePrivateConfigurationGenerationReferences(compiled),
      privateCredentialRegistrations: nativePrivateCredentialGenerationReferences(compiled), capturedHostMembers: localCapturedValidationMembers(), ...(resourceAuthority ? { resourceAuthority } : {}),
      ...(workflowQualification ? { workflowQualification } : {}) });
  }, prepared));
}
