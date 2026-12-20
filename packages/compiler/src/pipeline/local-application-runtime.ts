import { localQueryMemberFiles, type LocalQueryMemberFile } from '../application-reactive/local-query-members.js';
import { inspect } from 'node:util';
import { createHash, randomUUID } from 'node:crypto';
import { retainWarmQueryGenerationOnFailure } from './local-runtime-private-generation-failure.js';
import { lstat, rm } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { isProxy } from 'node:util/types';
import { type ApplicationGraph, type ApplicationImplementationPlan, canonicalJsonV1String, type Result } from '@archimancy/core';
import type { ApplicationImplementationExecutionRequirements, ApplicationLocalPrivateConfiguration, ApplicationLocalPrivateCredentials, ApplicationSelectedImplementationExecution } from '@archimancy/deployment-compiler/implementation-contributions';
import { type ApplicationCompiledLocalRuntimeWorkloads, compileLocalRuntimeWorkloadContributions, localDevelopmentMemberProcess, type LocalRuntimeMemberUpdate, rebindLocalRuntimeWorkloadArtifacts, registerLocalRuntimeMemberUpdates, retainUnchangedLocalRuntimeProcesses, selectLocalDevelopmentMemberProcesses } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { type ApplicationLocalRuntimeWorkloadContract, applicationPostgresApprovalReviewColumns, applicationPostgresApprovalTables, applicationPostgresFeedTables, applicationPostgresStandingApprovalTables, applicationRuntimeArtifactId } from '@archimancy/deployment-contract';
import { jsonSchemaCallableValidationProtocol } from '@archimancy/sdk/schema-runtime';
import { capturedLocalApplicationHostValidationEntries } from '../application-host/local.js';
import { captureLocalApplicationWebArtifact } from '../application-host/local-web-artifact.js';
import { type DeclaredLocalWebArtifactRoot, withLocalWebArtifacts } from '../application-host/index.js';
import { applicationPostgresMigrationArtifactRequirement } from '../application-migrations/artifact.js';
import { frameworkSatelliteHubStatements, satelliteHubModelTables } from '../application-satellites/hub-schema.js';
import { type ApplicationMigrationRelation, applicationMigrationRelations, applicationMigrationSourceDeclaration, applicationMigrationSourceSet, applicationMigrationSources, frameworkFeedStatements } from '../application-migrations/script.js';
import { localDevWorkflowQualificationWorkerId } from '../application-workflows/local-dev-emission-data.js';
import { resolveRetainedOutputBudgetBytes } from '../artifacts/storage.js';
import { type ApplicationDiscoveryReuse, localCompileDiscoveryWitness } from './application-discovery-reuse.js';
import { readApplicationDiscoveryInputBytes } from './application-discovery-inputs.js';
import { applicationSourceWorkspaceRoot } from './entrypoint-handler-instrumentation.js';
import { fixedCompilerExecutionUnitLocation } from '../bundling/compiler-execution-unit-location.js';
import { createLocalCompiledGenerationCache } from './local-compiled-generation-cache.js';
import { prepareCachedCompilerResultForStore, restoreCachedCompilerResult } from './local-compiled-generation-cache-footprint.js';
import type { LocalDevQueryArtifactSetCheckpoint } from './local-dev-query-output-set.js';
import { bindLocalRuntimeLaunchIdentities, captureLocalRuntimeLaunchIdentities } from '../local-runtime-launch-identity.js';
import { observeCompilationPhase, observeCompilationSync, recordCompilerProcessObservation, recordCompilerRuntimeFootprintObservation, recordLocalCompiledGenerationCacheDecision } from './compilation-observation.js';
import type { LocalDevQueryPreparedRootBytes } from './local-dev-query-runtime-byte-lifetime.js';
import { localDevDetachedMemberCallback } from './local-dev-query-body.js';
import type { LocalDevRuntimeFootprint } from './local-dev-runtime-footprint-data.js';
import { localDevRuntimeReplacementCheck } from './local-dev-runtime-replacement.js';
import { captureLocalRuntimeArtifactInputs, changedLocalRuntimeArtifactInputs, type LocalRuntimeArtifactInputs } from './local-runtime-artifact-inputs.js';
import { runtimeArtifactPreflightInputs } from './runtime-artifact-preflight-inputs.js';
import { inspectCurrentJoinedLocalDevWorkflowEmissionFiles, inspectJoinedLocalDevWorkflowEmission } from './local-dev-workflow-joined-emission.js';
import { assertLocalRuntimeCompilerOwnerCurrent, isIssuedLocalRuntimeCompilerEmissionResult, issueVerifiedCachedLocalRuntimeCompilerResult, type LocalRuntimeCompilerEmissionDescriptor, type LocalRuntimeCompilerEmissionResult, type LocalRuntimeCompilerProcessPolicy, localRuntimeCompilerBinding, localRuntimeCompilerEmissionInput, localRuntimeCompilerGenerationCompletion, resolveLocalRuntimeCompilerProcessPolicy, runIsolatedLocalRuntimeCompiler, snapshotLocalRuntimeCompilerEmissionDescriptor, snapshotLocalRuntimeCompilerJson } from './local-runtime-compiler-process.js';
import { assertLocalRuntimeEntrypoint, assertLocalRuntimeEntrypoints, withIsolatedNativeRuntimePreflight } from './local-runtime-entrypoint-validation.js';
import { assertAllocatedLocalRuntimeGenerationIdentity, type LocalRuntimeGenerationAllocation } from './local-runtime-generation-directory.js';
import { allocateOptionalLocalRuntimeGeneration, optionalLocalRuntimeGenerationRetention, type LocalRuntimeRetainedGeneration } from './local-runtime-generation-retention.js';
import { firstLocalRuntimeGraphMismatch, type LocalRuntimeGraphFingerprint, type LocalRuntimeGraphPathClass } from './local-runtime-graph-reproof.js';
import { localRuntimeGraphEditIdentity } from './local-runtime-graph-edit.js';
import { localRuntimeManifestSnapshotValue, readLocalRuntimeArtifactManifestSnapshot } from './local-runtime-manifest-snapshot.js';
import { assertLocalRuntimeOutputReuseCurrent, assertLocalRuntimeOutputReuseLifetime, type LocalRuntimeBaselineReference, type LocalRuntimeOutputReuseLifetime } from './local-runtime-output-reuse.js';
import { nativeLocalRuntimePreferredPorts, placeNativeLocalRuntimePortsObserved } from './local-runtime-port-allocation.js';
import { type LocalRuntimeListenerHostPolicy, resolveLocalRuntimeListenerHostPolicy } from './local-runtime-listener-host-policy.js';
import type { LocalRuntimePreflightHostPolicy } from './local-runtime-preflight-host-policy.js';
import { isLocalRuntimePreflightOwnerCancellation, snapshotLocalRuntimePreflightInput } from './local-runtime-preflight-process.js';
import { failLocalRuntimeSourceReproof, isLocalRuntimeSourceReproofFailure } from './local-runtime-source-reproof.js';
import { currentLocalRuntimePreparedDiscovery, withLocalRuntimePreparedDiscoveryScope } from './local-runtime-prepared-discovery.js';
import type { DiscoveredApplicationGraph } from './index.js';
import { localRuntimeQueryCompilerInitializationError, retainLocalRuntimeQueryCompilerInitializationRevocation } from './local-query-compiler-initialization-failure.js';
import { localDevWarmRequestProof } from './local-dev-warm-request.js';
import { captureLocalRuntimeValueComparison, captureLocalRuntimeValueDigestAndComparison, digestLocalRuntimeValue as digestApplicationDeploymentValue } from './local-runtime-value-digest.js';
import { adoptNativePrivateConfigurationGenerationReferences, assertNativePrivateConfigurationFiles, inheritNativePrivateConfigurationFiles, nativePrivateConfigurationGenerationReferences } from './native-private-configuration-files.js';
import { adoptNativePrivateCredentialGenerationReferences, nativePrivateCredentialGenerationReferences, snapshotNativePrivateCredentialEmissionMetadata } from './native-private-credential-references.js';
import { readLocalApplicationHostArtifact, readLocalRuntimeArtifacts } from './runtime-artifact-inventory.js';
import { localDevelopmentMemberSelection } from './local-development-member-selection.js';
import { localServerRouteMemberChanges, localWorkerArtifactMembers, type LocalWorkerMember } from '../local-worker-members.js';
import { localHttpServerMembers } from '../application-http/index.js';
import { localQueryWorkerCompatibility } from '../application-reactive/local-query-members.js';

const cachedMigrationRelations = new Map<string, ReadonlyMap<string, ApplicationMigrationRelation>>();
function parsedMigrationRelations(
  beforeSources: readonly Readonly<{ key: string; digest: string }>[],
  afterSources: readonly Readonly<{ key: string; digest: string }>[],
  statements: readonly { readonly sql: string }[],
): ReadonlyMap<string, ApplicationMigrationRelation> {
  const key = JSON.stringify([beforeSources, afterSources]);
  const cached = cachedMigrationRelations.get(key);
  if (cached !== undefined) return cached;
  const parsed = applicationMigrationRelations(statements);
  cachedMigrationRelations.set(key, parsed);
  while (cachedMigrationRelations.size > 16) {
    const oldest = cachedMigrationRelations.keys().next().value;
    if (oldest === undefined) break;
    cachedMigrationRelations.delete(oldest);
  }
  return parsed;
}

/** Supported preview source-identity bridge: SQL bytes participate in cache/update identity without executing SQL. @experimental */
export async function localApplicationMigrationSourceIdentity(graph: ApplicationGraph, entrypoint: string): Promise<string> {
  const identities = [];
  const project = ({ key, digest }: { readonly key: string; readonly digest: string }) => ({ key, digest });
  // All models sharing an exact path and phase see the same observation in
  // this snapshot. The next source reproof starts with empty inventories.
  const beforeSources = new Map<string, {
    sources: ReturnType<typeof project>[];
    sourceHistory: Awaited<ReturnType<typeof applicationMigrationSourceSet>>['sourceHistory'] | null;
    sql: readonly { readonly sql: string }[];
  }>();
  const afterSources = new Map<string, { readonly sources: ReturnType<typeof project>[]; readonly sql: readonly { readonly sql: string }[] }>();
  const unmigrated: string[] = [];
  const driftedColumns: string[] = [];
  const hasSatelliteHubModels = graph.nodes.some(node => node.kind === 'model' && node.runtime && satelliteHubModelTables.has(node.runtime.tableName));
  const migratedRelations = new Map<string, ReadonlyMap<string, ApplicationMigrationRelation>>();
  for (const model of graph.nodes) {
    if (model.kind !== 'model' || !model.native?.artifact.migrations) continue;
    const declaration = model.native.artifact.migrations;
    applicationMigrationSourceDeclaration(declaration);
    const path = declaration.path;
    let before = beforeSources.get(path);
    if (!before) {
      const source = await applicationMigrationSourceSet(path, entrypoint, 'before-framework', 'declared-root-order');
      before = { sources: source.sources.map(project), sourceHistory: source.sourceHistory ?? null, sql: source.sources };
      beforeSources.set(path, before);
    }
    let after: { readonly sources: ReturnType<typeof project>[]; readonly sql: readonly { readonly sql: string }[] } = { sources: [], sql: [] };
    if (declaration.afterFramework) {
      const afterPath = declaration.afterFramework.path;
      const observed = afterSources.get(afterPath);
      if (observed) after = observed;
      else {
        const sources = await applicationMigrationSources(afterPath, entrypoint, 'after-framework');
        after = { sources: sources.map(project), sql: sources };
        afterSources.set(afterPath, after);
      }
    }
    // A native relational model's table must come from its migrations: each workload is granted
    // exactly its models' tables, so a table no migration creates fails the start after migrations.
    // A model's columns must match what its migrations leave: a package whose model table gained a column (or
    // dropped NOT NULL) reaches a consumer only through that consumer's next generated migration. A model with an
    // approval-gated operation also needs the approval gate's review table, which the same migrations create.
    if (model.native.kind === 'drizzle-table' && model.runtime?.nativeRelational) {
      const key = JSON.stringify([path, declaration.afterFramework?.path ?? null]);
      const migrated = migratedRelations.get(key) ?? parsedMigrationRelations(
        before.sources,
        after.sources,
        [...before.sql, { sql: [...frameworkFeedStatements, ...(hasSatelliteHubModels ? frameworkSatelliteHubStatements : [])].join(';\n') }, ...after.sql],
      );
      migratedRelations.set(key, migrated);
      const required: { owner: string; schema: string; table: string; columns: readonly { column: string; nullable?: boolean }[] }[] = [{
        owner: model.name,
        schema: model.runtime.nativeRelational.schema ?? 'public',
        table: model.runtime.tableName,
        columns: model.runtime.nativeRelational.columns,
      }];
      if (model.common?.operations?.some(operation => operation.authority?.approval)) {
        for (const table of applicationPostgresApprovalTables) {
          required.push({ owner: `the approval gate of ${model.name}`, schema: 'public', table, columns: applicationPostgresApprovalReviewColumns });
        }
      }
      if (model.common?.operations?.some(operation => operation.authority?.approval?.standing)) {
        for (const table of applicationPostgresStandingApprovalTables) {
          required.push({ owner: `the standing approval gate of ${model.name}`, schema: 'public', table, columns: [] });
        }
      }
      for (const { owner, schema, table, columns } of required) {
        const frameworkFeed = applicationPostgresFeedTables.includes(table);
        const relation = migrated.get(`${schema}.${table}`) ?? (!frameworkFeed || schema === 'public' ? migrated.get(`*.${table}`) : undefined);
        if (!relation) unmigrated.push(`${owner} (${schema}.${table}, migrations ${path})`);
        else if (relation.columns) {
          const drift = columns.flatMap(({ column, nullable }) => {
            const migratedColumn = relation.columns?.get(column);
            if (!migratedColumn) return [`${column} is missing`];
            return nullable === true && migratedColumn.notNull ? [`${column} is NOT NULL but the model allows null`] : [];
          });
          if (drift.length > 0) driftedColumns.push(`${owner} (${schema}.${table}, migrations ${path}): ${drift.join(', ')}`);
        }
      }
    }
    identities.push({ modelId: model.id, declaration, sources: before.sources, sourceHistory: before.sourceHistory, after: after.sources });
  }
  if (unmigrated.length > 0) {
    throw Object.assign(new Error(`APPLICATION_MODEL_TABLE_NOT_MIGRATED: no migration creates the table of ${[...new Set(unmigrated)].sort().join('; ')}. Add a migration that creates it, for example by including the model in the schema drizzle-kit generates from.`),
      { code: 'APPLICATION_MODEL_TABLE_NOT_MIGRATED' });
  }
  if (driftedColumns.length > 0) {
    throw Object.assign(new Error(`APPLICATION_MODEL_COLUMNS_NOT_MIGRATED: the migrations do not match the model columns of ${[...new Set(driftedColumns)].sort().join('; ')}. Generate a migration for the change (for example \`drizzle-kit generate\` after adopting a package whose model tables changed) and commit it.`),
      { code: 'APPLICATION_MODEL_COLUMNS_NOT_MIGRATED' });
  }
  return digestApplicationDeploymentValue(identities);
}

/** Supported preview runtime-source identity bridge: SQL and built web bytes invalidate compilation together, without executing either. @experimental */
export async function localApplicationRuntimeSourceIdentity(graph: ApplicationGraph, entrypoint: string,
  webArtifactSelection?: true | DeclaredLocalWebArtifactRoot): Promise<string> {
  const capture = () => localApplicationRuntimeSourceSnapshot(graph, entrypoint);
  return (await withLocalWebArtifacts(webArtifactSelection, capture)).identity;
}

/** One observation of runtime sources; its web capture is the one compilation emits. */
/** @internal Source-owned child snapshot; never a caller-supplied capture. */
export async function localApplicationRuntimeSourceSnapshot(graph: ApplicationGraph, entrypoint: string) {
  return observeCompilationPhase('source-inventory', async () => {
  // A stale captured host cohort refuses at its manifest before migration
  // inventory, captured executable reads, compiler emission or physical effects.
  const web = graph.nodes.some(node => node.kind === 'provider' && node.interface === 'ApplicationHost')
    ? await observeCompilationPhase('source-web-capture', () => captureLocalApplicationWebArtifact(entrypoint, { requireQueryValidationProtocol: true })) : undefined;
  const migrations = await observeCompilationPhase('source-migration-inventory', () => localApplicationMigrationSourceIdentity(graph, entrypoint));
  return { migrations, web, identity: digestApplicationDeploymentValue({ migrations, web: web?.identity ?? null, runtimeSchemaValidationProtocol: jsonSchemaCallableValidationProtocol }) };

  });
}

/**
 * Compiler-owned source compilation invoked by the API issuer. Requests never submit artifact JSON,
 * executable paths or an alternative supervisor plan to this boundary.
 * Supported preview first-party bridge, not an application authoring API.
 * @experimental
 */
type LocalApplicationRuntimeCompileInput = {
  readonly entrypoint: string;
  /** Issuer-owned byte publisher, never IPC or caller-supplied executable authority. */
  readonly outputReuseLifetime?: LocalRuntimeOutputReuseLifetime;
  /** Issuer-only required tier: negative admission only, never runtime or retained-byte authority. */
  readonly requireRootQueryBaseline?: true;
  /** Existing issuer owns this cancellation signal; never request/IPC data. */
  readonly compilerSignal?: AbortSignal;
  readonly localRuntimePreflightHostPolicy?: LocalRuntimePreflightHostPolicy;
  readonly localRuntimeCompilerHostPolicy?: LocalRuntimeCompilerProcessPolicy;
  /** Negative API-host capacity policy; never selects a workload or grants absence. */
  readonly localRuntimeListenerHostPolicy?: LocalRuntimeListenerHostPolicy;
  readonly sourcePlanDigest: string;
  readonly sourceGraphDigest: string;
  readonly sourceGraphFingerprint?: LocalRuntimeGraphFingerprint;
  readonly compositionName: string;
  readonly profile: string;
  readonly privateArtifactRoot: string;
  readonly retainedOutputBudgetBytes?: number;
  readonly configurationEnvironment: Readonly<Record<string, string | undefined>>;
  readonly sourceBundleDigest: string;
  readonly discoveryReuse?: ApplicationDiscoveryReuse;
  readonly graph: ApplicationGraph;
  readonly plan: ApplicationImplementationPlan;
  readonly requirements: ApplicationImplementationExecutionRequirements;
  readonly requirementsDigest: string;
  /** Issuer-resolved non-secret environment of admitted external runtime-only members. */
  readonly externalConfiguration?: Parameters<typeof compileLocalRuntimeWorkloadContributions>[0]['externalConfiguration'];
  readonly privateConfiguration?: readonly ApplicationLocalPrivateConfiguration[];
  readonly privateCredentials?: readonly ApplicationLocalPrivateCredentials[];
  readonly privateCredentialSelection?: ApplicationSelectedImplementationExecution;
  /**
   * The runtime-source identity the caller keyed its cache on. Verification
   * only: compilation refuses unless its single captured snapshot, which is the
   * one it emits, has exactly this identity. It never selects or replaces it.
   */
  readonly expectedRuntimeSourceIdentity: string;
  readonly ignorePrebuiltWebArtifacts?: true;
  readonly declaredWebArtifactRoot?: DeclaredLocalWebArtifactRoot;
  /** Fixed server-owned process module; never taken from an API request. */
  readonly localResourceAuthorityModule?: string;
  /**
   * Issuer-owned host observation of artifacts' preferred listener ports, before admission. It returns the
   * subset held by another process; each of those artifacts takes its deterministic per-application
   * placement instead. It refuses when the application's own earlier instance holds one.
   */
  readonly observeHeldListenerPreferences?: (ports: readonly number[]) => Promise<readonly number[]>;
  /** The active API issuer supplies the exact serving workload and build runner. */
  readonly artifactRefresh?: Readonly<{ previous: ApplicationLocalRuntimeWorkloadContract; build: LocalDevQueryBuildRunner;
    observe?: (selection: LocalRuntimeArtifactRefreshObservation) => void }>;
};

/** @experimental Local runtime compilation for the version-matched API host. */
export async function compileApiLocalApplicationRuntime(input: LocalApplicationRuntimeCompileInput): Promise<ApplicationCompiledLocalRuntimeWorkloads> {
  // A cancelled owner refuses before any other input field is read.
  assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
  const listenerHostPolicy = resolveLocalRuntimeListenerHostPolicy(input.localRuntimeListenerHostPolicy);
  const run = () => observeCompilationPhase('compile-emit', async () => {
  return withIsolatedNativeRuntimePreflight(async () => {
  if (input.outputReuseLifetime) assertLocalRuntimeOutputReuseLifetime(input.outputReuseLifetime);
  if (input.requireRootQueryBaseline !== undefined && input.requireRootQueryBaseline !== true) throw requiredQueryRetentionBaselineFailure();
  const retainedOutputBudgetBytes = resolveRetainedOutputBudgetBytes(input.retainedOutputBudgetBytes);
  const snapshot = await localApplicationRuntimeSourceSnapshot(input.graph, input.entrypoint);
  assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
  const migrationIdentity = snapshot.migrations;
  const runtimeSourceIdentity = snapshot.identity;
  if (runtimeSourceIdentity !== input.expectedRuntimeSourceIdentity) {
    failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_PARENT_RUNTIME_SNAPSHOT_MISMATCH');
  }
  const prior = input.artifactRefresh && nativeBaselines.get(input.artifactRefresh.previous);
  const edit = prior && await localRuntimeModuleEdit(prior, input);
  input.artifactRefresh?.observe?.(edit?.kind === 'artifact-only'
    ? { kind: 'artifact-only', count: edit.targets.length }
    : edit ?? { kind: 'structural', reason: 'serving-root' });
  // Physical requirements still bind lowering and process admission. Their
  // run-owned paths and listener placements cannot identify emitted bytes.
  const privateCredentialMetadata = snapshotNativePrivateCredentialEmissionMetadata(input.privateCredentials ?? []);
  const configurationEnvironment = Object.fromEntries(Object.entries(input.configurationEnvironment)
    .filter((entry): entry is [string, string] => entry[1] !== undefined));
  let cachedGenerationKey: string | undefined;
  const generationKey = () => cachedGenerationKey ??= digestApplicationDeploymentValue({ source: input.sourceBundleDigest,
    target: 'local', compositionName: input.compositionName, profile: input.profile, graph: input.graph, sourcePlan: input.sourcePlanDigest,
    runtimeSources: runtimeSourceIdentity, externalConfiguration: input.externalConfiguration ?? [],
    configurationEnvironment, privateConfiguration: input.privateConfiguration ?? [], privateCredentialMetadata,
    artifactStorage: { retention: 'retained', retainedOutputBudgetBytes } }).slice(7);
  // Optional issuer-owned storage captures the prospective allocation instead
  // of reducing it to a path. Clean/default compilation preserves its API.
  const generationStorage = input.outputReuseLifetime?.generations;
  const discovery = currentLocalRuntimePreparedDiscovery();
  const prepared = discovery && discovery.previous === input.artifactRefresh?.previous
    && discovery.owner === input.outputReuseLifetime && discovery.canEmit(input.sourceBundleDigest) ? discovery : undefined;
  // The prospective compiler holds the same process slot as an ordinary compile.
  if (discovery && !prepared) await discovery.close();
  assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
  let { allocation, directory: outDir } = prepared
    ? { allocation: prepared.allocation, directory: prepared.allocation.directory }
    : await allocateOptionalLocalRuntimeGeneration(input.privateArtifactRoot, generationKey(), generationStorage);
  assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
  // The real owner has already reported allocation capacity or absent retained storage.
  // Required warm cannot use that clean fallback; optional/default compilation still can.
  if (input.requireRootQueryBaseline && !allocation) throw requiredQueryRetentionBaselineFailure();
  const ownedToolchain = await input.outputReuseLifetime?.prepareCompilerToolchain();
  assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
  const captureRuntimeFootprint = Boolean(ownedToolchain || input.outputReuseLifetime?.placementEnabled);
  const retainedFiles = edit?.kind === 'artifact-only' ? edit.privateFiles : [];
  const privateConfigurationRoot = retainedFiles[0] && dirname(dirname(retainedFiles[0].path));
  const buildEmissionInput = (directory: string) => snapshotLocalRuntimeCompilerEmissionDescriptor({
    entrypoint: input.entrypoint, compositionName: input.compositionName, profile: input.profile, outDir: directory,
    ...(captureRuntimeFootprint ? { captureRuntimeFootprint: true } : {}),
    ...(input.requireRootQueryBaseline ? { requireRootQueryBaseline: true } : {}),
    ...(edit?.kind === 'artifact-only' ? { artifactTargets: edit.targets } : {}),
    ...(privateConfigurationRoot ? { retainedPrivateConfiguration: { root: privateConfigurationRoot, files: retainedFiles } } : {}),
    sourceBundleDigest: input.sourceBundleDigest, graphDigest: input.sourceGraphDigest, sourcePlanDigest: input.sourcePlanDigest,
    ...(input.sourceGraphFingerprint ? { graphFingerprint: input.sourceGraphFingerprint } : {}),
    requirementsDigest: input.requirementsDigest, expectedRuntimeSourceIdentity: runtimeSourceIdentity, retainedOutputBudgetBytes,
    configurationEnvironment, ...(input.ignorePrebuiltWebArtifacts ? { ignorePrebuiltWebArtifacts: input.ignorePrebuiltWebArtifacts } : {}),
    ...(input.declaredWebArtifactRoot ? { declaredWebArtifactRoot: input.declaredWebArtifactRoot } : {}),
    // typecast: Supplier process codec copies bounded emission DTOs only; no
    // credential bytes, callback functions or nominal workload proofs cross IPC.
    privateConfiguration: (input.privateConfiguration ?? []).map(snapshotLocalRuntimeCompilerJson),
    privateCredentialMetadata: privateCredentialMetadata.map(snapshotLocalRuntimeCompilerJson),
    ...(input.localResourceAuthorityModule ? { localResourceAuthorityModule: input.localResourceAuthorityModule } : {}),
  });
  const cacheEligible = edit?.kind !== 'artifact-only' && !prepared;
  const cacheWitness = cacheEligible && input.discoveryReuse
    ? await localCompileDiscoveryWitness(input.discoveryReuse, input.entrypoint, applicationSourceWorkspaceRoot(input.entrypoint), input.sourceBundleDigest).catch(() => undefined)
    : undefined;
  const authoritySource = input.localResourceAuthorityModule && cacheWitness
    ? await localResourceAuthoritySourceDigest(input.localResourceAuthorityModule) : undefined;
  const footprintCacheScope = captureRuntimeFootprint ? (() => {
    const policy = resolveLocalRuntimeCompilerProcessPolicy(input.localRuntimeCompilerHostPolicy);
    return {
      entrypoint: input.entrypoint,
      compilerRoot: fixedCompilerExecutionUnitLocation().compilerPackageRoot,
      hasDiscoveryRoot: Boolean(generationStorage),
      ownedToolchain: Boolean(ownedToolchain),
      requireRootQueryBaseline: Boolean(input.requireRootQueryBaseline),
      runtimeTuple: [process.execPath, process.versions.node, process.versions.modules, process.versions.v8,
        process.platform, process.arch, policy.heapMiB, process.cwd()],
    };
  })() : undefined;
  const cacheKey = cacheWitness && (!input.localResourceAuthorityModule || authoritySource !== undefined)
    ? digestApplicationDeploymentValue({
      generation: generationKey(), supplier: cacheWitness.digest, authoritySource: authoritySource ?? null,
      ...(footprintCacheScope ? { footprint: footprintCacheScope } : {}),
    }) : undefined;
  const cache = cacheKey ? createLocalCompiledGenerationCache() : undefined;
  let replaceDamagedCacheEntry = false;
  let skipCachePublish = false;
  if (cache && cacheKey && cacheWitness) {
    const assertSourceCurrent = async () => await cacheWitness.assertCurrent()
      && (!input.localResourceAuthorityModule || await localResourceAuthoritySourceDigest(input.localResourceAuthorityModule) === authoritySource);
    const restored = await cache.restore(cacheKey, outDir, retainedOutputBudgetBytes, assertSourceCurrent);
    assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
    let refusal = restored.state === 'miss' ? restored.code : undefined;
    if (restored.state === 'hit') {
      let verifiedHit: {
        readonly compiled: LocalRuntimeCompilerEmissionResult;
        readonly joined?: LocalRuntimeCompilerEmissionResult;
      } | undefined;
      try {
        const emissionInput = buildEmissionInput(outDir);
        const compilerInput = input.outputReuseLifetime
          ? await input.outputReuseLifetime.prepareCompilerEmissionInput(emissionInput) : emissionInput;
        assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
        const toolchainApi = ownedToolchain ? await input.outputReuseLifetime?.compilerToolchainApiReference() : undefined;
        assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
        const restoredCompiled = await restoreCachedCompilerResult(restored.result, {
          outDir,
          captureRuntimeFootprint,
          entrypoint: input.entrypoint,
          ...(compilerInput.discoveryRoot ? { discoveryRootDirectory: compilerInput.discoveryRoot.directory } : {}),
          ownedToolchain: Boolean(ownedToolchain),
          ...(toolchainApi ? { toolchainApi } : {}),
        });
        assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
        if (input.requireRootQueryBaseline && (restoredCompiled.runtimeFootprint?.state !== 'complete'
          || !restoredCompiled.runtimeFootprint.compilerUnit)) {
          throw new Error('LOCAL_COMPILE_CACHE_ENTRY_CORRUPT');
        }
        const joined = captureRuntimeFootprint || generationStorage
          ? issueVerifiedCachedLocalRuntimeCompilerResult(compilerInput, restoredCompiled)
          : undefined;
        const compiled = joined ?? restoredCompiled;
        await readLocalRuntimeArtifactManifestSnapshot(
          join(outDir, 'typekro', 'typekro-composition.json'),
          compiled.manifestJsonPath,
          compiled.manifestDigest,
        );
        assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
        verifiedHit = { compiled, ...(joined ? { joined } : {}) };
      } catch (cause) {
        assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
        refusal = cause instanceof Error && cause.message === 'LOCAL_COMPILE_CACHE_SOURCE_CHANGED'
          ? 'LOCAL_COMPILE_CACHE_SOURCE_CHANGED'
          : 'LOCAL_COMPILE_CACHE_ENTRY_CORRUPT';
      }
      if (verifiedHit) {
        recordCompilerRuntimeFootprintObservation(verifiedHit.compiled.runtimeFootprint);
        const workloads = await lower({ compiled: verifiedHit.compiled }, verifiedHit.joined);
        recordLocalCompiledGenerationCacheDecision('compile-cache-hit');
        return workloads;
      }
    }
    recordLocalCompiledGenerationCacheDecision(refusal ?? 'compile-cache-miss');
    replaceDamagedCacheEntry = refusal === 'LOCAL_COMPILE_CACHE_ENTRY_CORRUPT';
    skipCachePublish = refusal === 'LOCAL_COMPILE_CACHE_SOURCE_CHANGED';
    if (refusal) {
      // This prospect belongs to the cache reader alone. No compiler writer or
      // workload can have adopted it. Rebuild into a new exclusive directory.
      await rm(outDir, { recursive: true, force: true }).catch(() => {});
      ({ allocation, directory: outDir } = await allocateOptionalLocalRuntimeGeneration(input.privateArtifactRoot, generationKey(), generationStorage));
      assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
      if (input.requireRootQueryBaseline && !allocation) throw requiredQueryRetentionBaselineFailure();
    }
  } else if (cacheEligible) {
    recordLocalCompiledGenerationCacheDecision(input.discoveryReuse ? 'LOCAL_COMPILE_CACHE_UNAVAILABLE' : 'compile-cache-disabled');
  }
  const emissionInput = buildEmissionInput(outDir);
  const compilerInput = input.outputReuseLifetime
    ? await input.outputReuseLifetime.prepareCompilerEmissionInput(emissionInput) : emissionInput;
  assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
  const compile = () => prepared ? prepared.emit(compilerInput) : runIsolatedLocalRuntimeCompiler(compilerInput,
    input.localRuntimeCompilerHostPolicy, recordCompilerProcessObservation, input.compilerSignal);
  const compilation = edit?.kind === 'artifact-only' && input.artifactRefresh
    ? await input.artifactRefresh.build({
      compilerBinding: localRuntimeCompilerBinding(compilerInput),
      targets: edit.targets.map(id => ({ id, inputs: edit.buildInputs.get(id) ?? [] })),
    }, async () => {
      const compiled = await compile();
      if (!isIssuedLocalRuntimeCompilerEmissionResult(compiled)) throw new Error('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID');
      const emitted = await readLocalRuntimeArtifactManifestSnapshot(join(outDir, 'typekro', 'typekro-composition.json'),
        compiled.manifestJsonPath, compiled.manifestDigest);
      const generated = await readLocalRuntimeArtifacts(compiled.manifestJsonPath, outDir, 'local', emitted, input.entrypoint);
      const host = await readLocalApplicationHostArtifact(compiled.manifestJsonPath, outDir, emitted);
      const artifacts = host ? [...generated, host] : generated;
      const expected = new Set(edit.targets);
      if (artifacts.length !== expected.size || artifacts.some(artifact => !expected.delete(applicationRuntimeArtifactId(artifact))))
        throw new Error('LOCAL_RUNTIME_ARTIFACT_REFRESH_MEMBERSHIP_CHANGED');
      return { compiled, emitted, artifacts };
    }, value => value.artifacts.map(artifact => {
      const nodeId = applicationRuntimeArtifactId(artifact);
      return { nodeId, digest: artifact.digest, reference: randomUUID() };
    }))
    : { compiled: await compile() };
  const { compiled } = compilation;
  assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
  if (!isIssuedLocalRuntimeCompilerEmissionResult(compiled)) throw new Error('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID');
  recordCompilerRuntimeFootprintObservation(compiled.runtimeFootprint);
  // Explicit warm mode already needs this cold-issued footprint and unit
  // reference. Refuse its known negative result before parent inventory,
  // parsing or lowering; preserve the observation and charged allocation.
  // Presence grants nothing: all normal artifact/currentness checks still run.
  if (input.requireRootQueryBaseline && (compiled.runtimeFootprint?.state !== 'complete'
    || !compiled.runtimeFootprint.compilerUnit)) throw queryApiFailure('cold-baseline');
  const result = await lower(compilation, compiled);
  if (cache && cacheKey && cacheWitness && !skipCachePublish) {
    try {
      if (!await cacheWitness.assertCurrent() || input.localResourceAuthorityModule
        && await localResourceAuthoritySourceDigest(input.localResourceAuthorityModule) !== authoritySource) {
        recordLocalCompiledGenerationCacheDecision('LOCAL_COMPILE_CACHE_SOURCE_CHANGED');
      }
      else {
        assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
        const toolchainApi = ownedToolchain ? await input.outputReuseLifetime?.compilerToolchainApiReference() : undefined;
        assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
        const stored = await prepareCachedCompilerResultForStore(compiled, {
          outDir,
          captureRuntimeFootprint,
          entrypoint: input.entrypoint,
          ...(compilerInput.discoveryRoot ? { discoveryRootDirectory: compilerInput.discoveryRoot.directory } : {}),
          ownedToolchain: Boolean(ownedToolchain),
          ...(toolchainApi ? { toolchainApi } : {}),
        });
        if (stored !== undefined) {
          const refused = await cache.publish(cacheKey, outDir, retainedOutputBudgetBytes, stored, replaceDamagedCacheEntry);
          if (refused) recordLocalCompiledGenerationCacheDecision(refused);
        }
      }
    } catch { recordLocalCompiledGenerationCacheDecision('LOCAL_COMPILE_CACHE_UNAVAILABLE'); }
  }
  assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
  return result;

  async function lower(emission: typeof compilation, joined?: LocalRuntimeCompilerEmissionResult): Promise<ApplicationCompiledLocalRuntimeWorkloads> {
  const { compiled } = emission;
  const manifestPath = join(outDir, 'typekro', 'typekro-composition.json');
  const manifestSnapshot = 'emitted' in emission ? emission.emitted
    : await readLocalRuntimeArtifactManifestSnapshot(manifestPath, compiled.manifestJsonPath, compiled.manifestDigest);
  assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
  if ('artifacts' in emission && prior && edit?.kind === 'artifact-only') {
    if (!allocation || !generationStorage || !joined) throw requiredQueryRetentionBaselineFailure();
    const generation = await generationStorage.complete(allocation, localRuntimeCompilerGenerationCompletion(joined));
    // The artifact inventory has already parsed this exact selected set.
    if (await localApplicationRuntimeSourceIdentity(input.graph, input.entrypoint) !== runtimeSourceIdentity) {
      failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_PARENT_FINAL_RUNTIME_SNAPSHOT_MISMATCH');
    }
    assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
    return adoptLocalRuntimeArtifactRefresh(prior, input, emission.artifacts, joined, generation, edit);
  }
  const manifest = localRuntimeManifestSnapshotValue(manifestSnapshot, manifestPath);
  const spec = manifest && typeof manifest === 'object' ? Reflect.get(manifest, 'spec') : undefined;
  if (!spec || typeof spec !== 'object') throw new Error('LOCAL_APPLICATION_RUNTIME_MANIFEST_INVALID');
  const entries: unknown = Reflect.get(spec, 'migrations') ?? [];
  if (!Array.isArray(entries)) throw new Error('LOCAL_APPLICATION_RUNTIME_MANIFEST_INVALID');
  const migrations = entries.map((entry, index) => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)
      || typeof entry.name !== 'string' || !entry.name.trim()) throw new Error('LOCAL_APPLICATION_RUNTIME_MANIFEST_INVALID');
    // The existing artifact projector verifies complete model membership,
    // selected implementation, phase declarations and source digests. Native
    // lowering preserves v5/v6; native v6 execution additionally requires the
    // persisted fresh-operation authority, never an environment label or raw psql.
    const requirement = applicationPostgresMigrationArtifactRequirement({ id: `local-migration-${index}`, name: entry.name,
      entry, graph: input.graph, plan: input.plan, manifestPath });
    const authority = requirement.postgresMigration?.databaseAuthority;
    if (!authority) throw new Error('LOCAL_RUNTIME_MIGRATION_AUTHORITY_INVALID');
    return { ...requirement, id: `local-migration-${digestApplicationDeploymentValue({ application: input.graph.metadata.name,
      providerNodeId: authority.providerNodeId, authorityName: authority.authorityName }).slice(7)}` };
  });
  if (await localApplicationMigrationSourceIdentity(input.graph, input.entrypoint) !== migrationIdentity) {
    failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_PARENT_MIGRATION_SNAPSHOT_MISMATCH');
  }
  // The emitted host must be the captured snapshot that defined this key, and
  // sources must still match it; either difference refuses rather than caching.
  if (snapshot.web && !compiled.consumedWeb) {
    failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_PARENT_WEB_NOT_CONSUMED');
  }
  if (await localApplicationRuntimeSourceIdentity(input.graph, input.entrypoint) !== runtimeSourceIdentity) {
    failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_PARENT_FINAL_RUNTIME_SNAPSHOT_MISMATCH');
  }
  assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
  const generation = joined && allocation && generationStorage
    ? await observeCompilationPhase('artifact-inventory', () => optionalLocalRuntimeGenerationRetention(
      () => generationStorage.complete(allocation, localRuntimeCompilerGenerationCompletion(joined))))
    : undefined;
  assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
  // Only a genuine completed retained generation can back mandatory warm mode.
  // Refuse a real capacity fallback before artifact/lowering/launch-preflight work.
  if (input.requireRootQueryBaseline && !generation) throw requiredQueryRetentionBaselineFailure();
  const generated = await readLocalRuntimeArtifacts(manifestPath, outDir, 'local', manifestSnapshot, input.entrypoint);
  const host = await readLocalApplicationHostArtifact(manifestPath, outDir, manifestSnapshot);
  assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
  const originalArtifacts = [...generated, ...(host ? [host] : [])];
  let artifacts: Readonly<typeof originalArtifacts> = originalArtifacts;
  let launchIdentities = input.outputReuseLifetime ? undefined
    : await observeCompilationPhase('launch-proof', () => captureLocalRuntimeLaunchIdentities(artifacts));
  let artifactWorkingDirectories = artifacts.flatMap((artifact, index) => launchIdentities?.[index] && artifact.role === 'http' && !artifact.privateConfigurationDelivery
    ? [{ artifactId: applicationRuntimeArtifactId(artifact), cwd: input.privateArtifactRoot }] : []);
  // Native host listeners are placements, distinct from logical container
  // ports. All processes/framework listeners share this source-owned scope.
  const reservedPorts = new Set<number>(listenerHostPolicy.excludedPorts);
  for (const entry of input.requirements.contributions) for (const node of entry.contribution.nodes) {
    const config = node.spec.configuration;
    if (config && typeof config === 'object' && !Array.isArray(config)) for (const key of ['port', 'apiPort', 'grpcPort']) {
      const port = Reflect.get(config, key); if (typeof port === 'number') reservedPorts.add(port);
    }
  }
  if (input.observeHeldListenerPreferences) {
    const candidates = nativeLocalRuntimePreferredPorts(artifacts).filter(port => !reservedPorts.has(port));
    const held = candidates.length ? await input.observeHeldListenerPreferences(candidates) : [];
    assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
    for (const port of held) {
      if (!candidates.includes(port)) throw new Error('LOCAL_RUNTIME_WORKLOAD_PORT_INVALID: held listener preference outside the observed set');
      reservedPorts.add(port);
    }
  }
  // The hash placements of artifacts that lost their preference (and the gateway/authority listeners) are
  // observed too: a port the host holds is reserved and the placement recomputed, so none reaches the
  // Fresh check. The observer remembers each decision, so a re-issue keeps the placement.
  const gatewayArtifacts = artifacts.filter(artifact => artifact.workflowGateway)
    .sort((left, right) => applicationRuntimeArtifactId(left).localeCompare(applicationRuntimeArtifactId(right)));
  const additionalIdentities = gatewayArtifacts.length ? ['local-resource-authority',
    ...gatewayArtifacts.map(artifact => `workflow-gateway:${applicationRuntimeArtifactId(artifact)}`)] : [];
  const placement = await placeNativeLocalRuntimePortsObserved({ application: input.graph.metadata.name,
    profile: input.profile, artifacts, reservedPorts: [...reservedPorts] }, additionalIdentities,
    input.observeHeldListenerPreferences, () => assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal));
  const ports = placement.ports;
  let workflowGateway: Parameters<typeof compileLocalRuntimeWorkloadContributions>[0]['workflowGateway'];
  let authorityEntrypoint: Parameters<typeof assertLocalRuntimeEntrypoint>[0] | undefined;
  if (gatewayArtifacts.length) {
    if (!input.localResourceAuthorityModule) throw new Error('LOCAL_WORKFLOW_GATEWAY_AUTHORITY_MODULE_UNRESOLVED');
    const source = join(outDir, 'local-resource-authority.mjs');
    if (!compiled.resourceAuthority || compiled.resourceAuthority.source !== source) throw new Error('LOCAL_WORKFLOW_GATEWAY_AUTHORITY_MODULE_UNRESOLVED');
    authorityEntrypoint = { workload: 'local-resource-authority', source, digest: compiled.resourceAuthority.digest };
    await assertLocalRuntimeEntrypoint(authorityEntrypoint);
    // typecast: Fixed source-owned literal values preserve the declared contract discriminants; no caller-selected coercion.
    const digest = `sha256:${compiled.resourceAuthority.digest.slice(7)}` as const;
    if (digest !== compiled.resourceAuthority.digest) throw new Error('LOCAL_RUNTIME_ENTRYPOINT_CHANGED');
    workflowGateway = { authority: { source, digest, port: placement.allocateAdditional('local-resource-authority'),
      statePath: join(input.privateArtifactRoot, 'workflow-authority', 'state.json') },
      gateways: gatewayArtifacts.map(artifact => ({ artifactId: applicationRuntimeArtifactId(artifact), port: placement.allocateAdditional(`workflow-gateway:${applicationRuntimeArtifactId(artifact)}`) })) };
  }
  const loweringInput: Parameters<typeof compileLocalRuntimeWorkloadContributions>[0] = { graph: input.graph, plan: input.plan,
    requirements: input.requirements, requirementsDigest: input.requirementsDigest,
    artifacts, migrations, ports, executable: process.execPath, cwd: outDir, artifactWorkingDirectories, ...(workflowGateway ? { workflowGateway } : {}),
    ...(input.externalConfiguration?.length ? { externalConfiguration: input.externalConfiguration } : {}),
    ...(input.privateConfiguration?.length ? { privateConfiguration: input.privateConfiguration } : {}),
    ...(input.privateCredentials?.length ? { privateCredentials: input.privateCredentials,
      ...(input.privateCredentialSelection ? { privateCredentialSelection: input.privateCredentialSelection } : {}) } : {}) };
  let finalLoweringInput = loweringInput;
  let workloads = observeCompilationSync('lowering', () => compileLocalRuntimeWorkloadContributions(finalLoweringInput));
  // Exhausted optional generation storage keeps the freshly compiled artifacts
  // and generation cwd. It supplies no comparison proof or alternate placement.
  if (input.outputReuseLifetime?.placementEnabled && (!generationStorage || generation)) {
    // Genuine lowered private-input membership is known before any relocation.
    // Byte-only producer preparation cannot grant native private-file reuse.
    const reused = await input.outputReuseLifetime.prepare(originalArtifacts, workloads, input.graph, generation);
    assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
    artifacts = reused.artifacts; launchIdentities = reused.launchIdentities;
    const reusedDirectories = reused.workingDirectories;
    artifactWorkingDirectories = [...reusedDirectories, ...artifacts.flatMap((artifact, index) => launchIdentities?.[index] && artifact.role === 'http' && !artifact.privateConfigurationDelivery
      && !reusedDirectories.some(value => value.artifactId === applicationRuntimeArtifactId(artifact))
      ? [{ artifactId: applicationRuntimeArtifactId(artifact), cwd: input.privateArtifactRoot }] : [])];
    finalLoweringInput = { ...loweringInput, artifacts, artifactWorkingDirectories };
    workloads = observeCompilationSync('lowering', () => compileLocalRuntimeWorkloadContributions(finalLoweringInput));
    input.outputReuseLifetime.bind(workloads, reused, artifactWorkingDirectories);
  } else if (input.outputReuseLifetime?.placementEnabled) {
    // Quota-to-clean compilation supplies no reuse proof or origin pin. Its
    // eventual joined Ready result must still retire the predecessor root.
    input.outputReuseLifetime.bindCleanRoot(workloads);
  }
  bindLocalRuntimeLaunchIdentities(workloads, artifacts.flatMap((artifact, index) => {
    const identity = launchIdentities?.[index]; return identity ? [{ artifactId: applicationRuntimeArtifactId(artifact), identity }] : [];
  }));
  await adoptNativePrivateConfigurationGenerationReferences(workloads, outDir, input.privateConfiguration ?? [], compiled.privateConfigurationFiles);
  adoptNativePrivateCredentialGenerationReferences(workloads, compiled.privateCredentialRegistrations);
  const capturedMembers = host?.privateConfigurationDelivery === 'environment' && snapshot.web
    ? capturedLocalApplicationHostValidationEntries(snapshot.web, host.nodeId, dirname(host.source)).map(snapshotLocalRuntimePreflightInput) : [];
  // The inventory is derived from the parent's original captured bytes. The
  // child cannot add a path, omit a member, or change a parsing/import policy.
  if (digestApplicationDeploymentValue(capturedMembers) !== digestApplicationDeploymentValue(compiled.capturedHostMembers)) {
    throw new Error('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID');
  }
  await assertLocalRuntimeEntrypoints(capturedMembers);
  assertLocalRuntimeCompilerOwnerCurrent(input.compilerSignal);
  // Validation order is independent of process order. The workflow lowerer
  // prepends its authority process, while captured host members are not processes.
  validatedEntrypoints.set(workloads, [
    ...artifacts.map((artifact, index) => {
      const workload = applicationRuntimeArtifactId(artifact);
      const identity = launchIdentities?.[index];
      // The original inventory already parsed the exact bytes. For a
      // location-independent artifact the issued launch proof also fixes
      // its imports, including every module in a generated execution table.
      const retained = identity?.artifact.source === artifact.source && identity.artifact.digest === artifact.digest
        && identity.artifact.container?.executionFiles?.digest === artifact.container?.executionFiles?.digest
        ? identity : undefined;
      return { processNodeId: `runtime:${workload}`, entry: { workload, source: artifact.source, digest: artifact.digest },
        ...(retained ? { assertRetained: retained.assertCurrent } : {}) };
    }),
    ...capturedMembers.map(entry => ({ entry })),
    ...(authorityEntrypoint ? [{
      ...(workloads.localResourceAuthority ? { processNodeId: workloads.localResourceAuthority.workloadIdentity } : {}), entry: authorityEntrypoint,
    }] : []),
  ]);
  // The owned update channel exists only when both the worker-side slot and
  // the stack-side member update resource are selected. Local development
  // selects Biomancy unless the profile names its own member replacement.
  const members = localDevelopmentMemberSelection(input.plan.profile);
  if (input.requireRootQueryBaseline && members.memberReplacement && members.memberUpdate) {
    selectLocalDevelopmentMemberProcesses(workloads, workloads.processes.filter(({ artifact }) =>
      (artifact.role === 'reactive' && localQueryMemberFiles(input.graph, artifact.nodeId, artifact.container?.executionFiles).length > 0)
      || localRuntimeArtifactMembers(input.graph, artifact).length > 0)
      .map(process => process.nodeId), members.memberUpdate, members.memberReplacement, members.origin);
  }
  // Only this successful native path can connect a lowered root to the joined
  // cold writer and its immutable parent input. A warm frame or another genuine
  // lowering with equal metadata cannot register itself through a public setter.
  if (input.outputReuseLifetime && generation && joined) {
    const compilerInput = localRuntimeCompilerEmissionInput(joined);
    const graphMatches = captureLocalRuntimeValueComparison(input.graph, compilerInput.graphDigest);
    if (!graphMatches()) throw nativeBaselineFailure('graph');
    const lowering = Object.freeze({ ...finalLoweringInput });
    const artifactInputs = input.requireRootQueryBaseline
      ? await captureLocalRuntimeArtifactInputs(originalArtifacts, outDir, input.entrypoint) : undefined;
    nativeBaselines.set(workloads, Object.freeze({ workloads, graph: input.graph, compilerInput,
      declaredConfiguration: Object.freeze(Object.keys(input.configurationEnvironment)), ...(compiled.runtimeFootprint?{runtimeFootprint:compiled.runtimeFootprint}:{}), owner: input.outputReuseLifetime,
      lowering, graphMatches, loweringMatches: captureLocalRuntimeValueComparison(lowering), workflowCandidates: new WeakMap(),
      ...(artifactInputs ? { artifactInputs } : {}) }));
  } else if (input.outputReuseLifetime && generationStorage) {
    // Initial allocation/completion capacity refusals alone reach this successful
    // clean lowering. I/O, origin/currentness and validation errors still throw.
    cleanCapacityRoots.add(workloads);
  }
  return workloads;
  }
  }, input.localRuntimePreflightHostPolicy, input.compilerSignal);

  });
  return withLocalWebArtifacts(input.ignorePrebuiltWebArtifacts ?? input.declaredWebArtifactRoot, run);
}

async function localResourceAuthoritySourceDigest(path: string): Promise<string | undefined> {
  const bytes = await readApplicationDiscoveryInputBytes(path, 4 * 1024 ** 2).catch(() => undefined);
  return bytes && createHash('sha256').update(bytes).digest('hex');
}

type RuntimeEntrypointValidation = {
  readonly processNodeId?: string;
  readonly entry: Parameters<typeof assertLocalRuntimeEntrypoint>[0];
  readonly assertRetained?: () => Promise<void>;
};
const validatedEntrypoints = new WeakMap<object, readonly RuntimeEntrypointValidation[]>();
const warmApiValidations = new WeakMap<object, (run: () => Promise<void>) => Promise<void>>();
type LocalRuntimeArtifactEdit = Readonly<{ kind: 'artifact-only'; targets: readonly string[];
  callbacks: ReadonlyMap<string, readonly string[]>; changedModuleTargets: ReadonlySet<string>; currentInputs: LocalRuntimeArtifactInputs;
  privateFiles: ReturnType<typeof nativePrivateConfigurationGenerationReferences>;
  buildInputs: ReadonlyMap<string, readonly { readonly id: string; readonly digest: string }[]>;
  nextGraphEditIdentity?: ReturnType<typeof localRuntimeGraphEditIdentity> }>;
type ArtifactRefreshDecision = LocalRuntimeArtifactEdit
  | Readonly<{ kind: 'structural'; reason: LocalRuntimeGraphPathClass | 'graph' | 'selected-plan' | 'private-inputs'
    | 'serving-root' | 'requirements' | 'runtime-sources' | 'input-closure' | 'untracked-source' | 'artifact-contract' }>;
/** The selected Local compiler route, independent of build and apply results. */
export type LocalRuntimeArtifactRefreshObservation = Readonly<{ kind: 'artifact-only'; count: number }>
  | Extract<ArtifactRefreshDecision, { kind: 'structural' }>;
const changedArtifactValidations = new WeakMap<object, readonly RuntimeEntrypointValidation[]>();

interface NativeBaselineOrigin {
  readonly workloads: ReturnType<typeof compileLocalRuntimeWorkloadContributions>;
  readonly graph: ApplicationGraph;
  readonly compilerInput: LocalRuntimeCompilerEmissionDescriptor;
  readonly declaredConfiguration: readonly string[];
  readonly runtimeFootprint?: LocalDevRuntimeFootprint;
  readonly owner: LocalRuntimeOutputReuseLifetime;
  readonly lowering: Readonly<Parameters<typeof compileLocalRuntimeWorkloadContributions>[0]>;
  readonly artifactInputs?: LocalRuntimeArtifactInputs;
  readonly graphMatches: () => boolean;
  readonly loweringMatches: () => boolean;
  // Exact descriptive results belong to this native root, never a decoded DTO.
  readonly workflowCandidates: WeakMap<object, Readonly<{ allocation: LocalRuntimeGenerationAllocation; compilation: unknown }>>;
}
const nativeBaselines = new WeakMap<object, NativeBaselineOrigin>();
const baselineGraphEditIdentities = new WeakMap<NativeBaselineOrigin, ReturnType<typeof localRuntimeGraphEditIdentity>>();

/** The native issuer can use its fixed compiler child's discovery for the
 * edit decision and emission. A source reproof miss joins that child before
 * repeating the fresh discovery and checked compile.
 * @experimental
 */
export async function withApiLocalRuntimePreparedDiscovery<T>(input: {
  readonly previous: ApplicationLocalRuntimeWorkloadContract;
  readonly entrypoint: string;
  readonly compositionName: string;
  readonly profile: string;
  readonly configuration: Readonly<Record<string, string | undefined>>;
  readonly hostPolicy: LocalRuntimeCompilerProcessPolicy;
  readonly signal: AbortSignal;
}, run: (fresh: boolean) => Promise<T>): Promise<T> {
  assertLocalRuntimeCompilerOwnerCurrent(input.signal);
  const origin = nativeBaselines.get(input.previous);
  const original = origin?.compilerInput;
  const generations = origin?.owner.generations;
  if (!origin || !generations || !original?.captureRuntimeFootprint || !original.requireRootQueryBaseline
    || original.entrypoint !== input.entrypoint || original.compositionName !== input.compositionName || original.profile !== input.profile) {
    return run(false);
  }
  // Admit only the original plan's declared, non-secret configuration.
  // The fixed child refuses a changed plan before returning its graph.
  const configurationOf = (values: Readonly<Record<string, string | undefined>> | undefined) =>
    Object.fromEntries(origin.declaredConfiguration.flatMap<[string, string]>(name => {
      const value: unknown = values && Object.getOwnPropertyDescriptor(values, name)?.value;
      return typeof value === 'string' ? [[name, value]] : [];
    }));
  const configuration = configurationOf(input.configuration);
  const configurationIdentity = digestApplicationDeploymentValue(configuration);
  const key = digestApplicationDeploymentValue({ discovery: original.sourceBundleDigest, configurationIdentity }).slice(7);
  const allocation = await optionalLocalRuntimeGenerationRetention(() => generations.allocate(key));
  if (!allocation) return run(false);
  assertAllocatedLocalRuntimeGenerationIdentity(allocation, key, allocation.directory);
  const { declaredWebArtifactRoot: _previousWeb, ...initial } = original;
  let discover: (result: Result<DiscoveredApplicationGraph>) => void = () => {};
  let rejectDiscovery: (cause: unknown) => void = () => {};
  const discovery = new Promise<Result<DiscoveredApplicationGraph>>((resolve, reject) => { discover = resolve; rejectDiscovery = reject; });
  let send: (value: LocalRuntimeCompilerEmissionDescriptor) => void = () => {};
  let rejectContinuation: (cause: unknown) => void = () => {};
  const continuation = new Promise<LocalRuntimeCompilerEmissionDescriptor>((resolve, reject) => { send = resolve; rejectContinuation = reject; });
  void discovery.catch(() => {});
  void continuation.catch(() => {});
  const retirement = new AbortController();
  const signal = AbortSignal.any([input.signal, retirement.signal]);
  let requested = false, sent = false;
  let sourceBundleDigest: string | undefined;
  let joined: Promise<LocalRuntimeCompilerEmissionResult> | undefined;
  const close = async () => {
    retirement.abort();
    rejectContinuation(new Error('LOCAL_RUNTIME_COMPILER_PROCESS_CANCELLED'));
    // Any failure already reached the original waiter. An uncertain join
    // also fails a graph-only or abandoned attempt with no emission waiter.
    await joined?.catch((cause: unknown) => {
      if (cause instanceof Error && Object.getOwnPropertyDescriptor(cause, 'code')?.value
        === 'LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED') throw cause;
    });
  };

  try {
    return await withLocalRuntimePreparedDiscoveryScope({
      previous: input.previous, owner: origin.owner, allocation,
      matches: (entrypoint, compositionName, profile, configuration) => !signal.aborted && !requested && entrypoint === input.entrypoint
        && compositionName === input.compositionName && profile === input.profile
        && digestApplicationDeploymentValue(configurationOf(configuration)) === configurationIdentity,
      discover(declaredWebArtifactRoot) {
        assertLocalRuntimeCompilerOwnerCurrent(signal);
        requested = true;
        joined ??= (async () => {
          const boot = await origin.owner.prepareCompilerEmissionInput({
            ...initial, outDir: allocation.directory, configurationEnvironment: configuration, privateConfiguration: [], privateCredentialMetadata: [],
            ...(declaredWebArtifactRoot ? { declaredWebArtifactRoot } : {}),
          });
          return runIsolatedLocalRuntimeCompiler(boot, input.hostPolicy, recordCompilerProcessObservation, signal, result => {
            sourceBundleDigest = result.ok ? result.value.sourceBundleDigest : undefined;
            discover(result);
            return continuation;
          });
        })();
        void joined.catch(rejectDiscovery);
        return discovery;
      },
      canEmit: digest => !signal.aborted && requested && !sent && sourceBundleDigest === digest,
      emit(descriptor) {
        assertLocalRuntimeCompilerOwnerCurrent(signal);
        if (!joined || sent || !requested || descriptor.sourceBundleDigest !== sourceBundleDigest || descriptor.outDir !== allocation.directory) {
          throw new Error('LOCAL_RUNTIME_COMPILER_PROCESS_PROTOCOL_INVALID');
        }
        sent = true;
        send(descriptor);
        return joined;
      },
      close,
    }, () => run(false));
  } catch (cause) {
    if (!isLocalRuntimeSourceReproofFailure(cause)) throw cause;
  } finally {
    await close();
  }
  assertLocalRuntimeCompilerOwnerCurrent(input.signal);
  return run(true);
}


async function localRuntimeModuleEdit(before: NativeBaselineOrigin, next: LocalApplicationRuntimeCompileInput): Promise<ArtifactRefreshDecision> {
  const cold = (reason: Extract<ArtifactRefreshDecision, { kind: 'structural' }>['reason']): ArtifactRefreshDecision =>
    ({ kind: 'structural', reason });
  const previous = before.compilerInput;
  const same = (a: unknown, b: unknown) => digestApplicationDeploymentValue(a) === digestApplicationDeploymentValue(b);
  if (!before.graphMatches() || !before.loweringMatches() || before.owner !== next.outputReuseLifetime
    || next.entrypoint !== previous.entrypoint) return cold('serving-root');
  if (previous.profile !== next.profile || previous.sourcePlanDigest !== next.sourcePlanDigest) return cold('selected-plan');
  if (previous.requirementsDigest !== next.requirementsDigest) return cold('requirements');
  const callbacks = new Map<string, string>();
  let nextGraphEditIdentity: ReturnType<typeof localRuntimeGraphEditIdentity> | undefined;
  if (previous.graphDigest !== next.sourceGraphDigest || !same(before.graph, next.graph)) {
    const from = baselineGraphEditIdentities.get(before) ?? (() => {
      const computed = localRuntimeGraphEditIdentity(before.graph);
      baselineGraphEditIdentities.set(before, computed);
      return computed;
    })();
    const to = localRuntimeGraphEditIdentity(next.graph);
    nextGraphEditIdentity = to;
    if (from.structure !== to.structure) {
      const mismatch = previous.graphFingerprint && next.sourceGraphFingerprint
        && firstLocalRuntimeGraphMismatch(previous.graphFingerprint, next.sourceGraphFingerprint);
      return cold(mismatch ? mismatch.pathClass : 'graph');
    }
    for (const [id, digest] of to.byNode) if (from.byNode.get(id) !== digest) callbacks.set(id, digest);
  } else {
    nextGraphEditIdentity = baselineGraphEditIdentities.get(before);
  }
  if (previous.expectedRuntimeSourceIdentity !== next.expectedRuntimeSourceIdentity) return cold('runtime-sources');
  if (!same(before.lowering.privateConfiguration ?? [], next.privateConfiguration ?? [])
    || !same(before.lowering.privateCredentials ?? [], next.privateCredentials ?? [])
    || !same(before.lowering.externalConfiguration ?? [], next.externalConfiguration ?? [])) return cold('private-inputs');
  if (!before.artifactInputs) return cold('input-closure');
  const observed = await changedLocalRuntimeArtifactInputs(before.artifactInputs);
  if (!observed) return cold('input-closure');
  const affected = new Set(observed.targets);
  const callbackInputs = new Map<string, { id: string; digest: string }[]>();
  const nodes = new Map(next.graph.nodes.map(node => [node.id, node]));
  for (const [callback, digest] of callbacks) {
    const member = nodes.get(callback);
    const artifacts = before.lowering.artifacts;
    const publicationEndpoints = member?.kind === 'lakehousePublication'
      ? artifacts.find(artifact => artifact.role === 'lakehouse' && artifact.nodeId === callback)?.runtimeEndpoints : undefined;
    const publicationHost = publicationEndpoints && artifacts.find(artifact => artifact.role === 'http' && !artifact.container
      && publicationEndpoints.some(endpoint => endpoint.nodeId === artifact.nodeId));
    // The forwarded Local publication runs its transform in ApplicationHost.
    const consumers = publicationHost ? [publicationHost] : artifacts.filter(artifact => {
      if (artifact.nodeId === callback || artifact.executionNodeIds?.includes(callback)) return true;
      const gateway = nodes.get(artifact.nodeId);
      if (member?.kind === 'query' && artifact.role === 'reactive' && gateway?.kind === 'gateway'
        && gateway.queries.some(query => query.nodeId === callback)) return true;
      if (artifact.role === 'job' && member?.kind === 'job') return true;
      // A worker can compile callbacks from another node's explicitly bound
      // reads or rebuild effects. Its own execution authority stays fixed.
      return (artifact.executionNodeIds ?? [artifact.nodeId]).some(id => {
        const node = nodes.get(id);
        return (member?.kind === 'query' && (node?.kind === 'commandHandler' || node?.kind === 'streamProcessor')
          && node.queryBindings?.some(binding => binding.query.nodeId === callback))
          || (member?.kind === 'projection' && node?.kind === 'taskHandler'
            && node.projections?.some(binding => binding.projection.nodeId === callback));
      });
    });
    if (!consumers.length) return cold('untracked-source');
    for (const artifact of consumers) {
      const target = applicationRuntimeArtifactId(artifact);
      if (!before.artifactInputs.artifacts.has(target)) return cold('input-closure');
      affected.add(target);
      const inputs = callbackInputs.get(target) ?? [];
      inputs.push({ id: callback, digest });
      callbackInputs.set(target, inputs);
    }
  }
  if (!affected.size) return cold('untracked-source');
  const targets = Object.freeze([...affected].sort());
  const buildInputs = new Map(targets.map(id => [id, [...before.artifactInputs?.artifacts.get(id) ?? []].flatMap(path => {
    const file = observed.current.get(path);
    return file ? [{ id: digestApplicationDeploymentValue(path), digest: file.digest }] : [];
  }).concat(callbackInputs.get(id) ?? [])]));
  const implementations = new Set(before.workloads.processes.flatMap(process =>
    affected.has(applicationRuntimeArtifactId(process.artifact)) ? (process.configuration ?? [])
      .filter(value => value.delivery === 'privateFile').map(value => value.implementationId) : []));
  const privateFiles = nativePrivateConfigurationGenerationReferences(before.workloads, implementations);
  return { kind: 'artifact-only', targets, callbacks: new Map([...callbackInputs].map(([id, inputs]) => [id, inputs.map(input => input.id)])),
    changedModuleTargets: observed.targets,
    currentInputs: { artifacts: before.artifactInputs.artifacts, files: observed.current }, buildInputs, privateFiles,
    ...(nextGraphEditIdentity ? { nextGraphEditIdentity } : {}) };
}

function localRuntimeWorkerMemberOffer(before: NativeBaselineOrigin, graph: ApplicationGraph, memberId: string,
  old: ApplicationCompiledLocalRuntimeWorkloads['processes'][number],
  next: ApplicationCompiledLocalRuntimeWorkloads['processes'][number]): LocalRuntimeMemberUpdate | undefined {
  const oldNode = before.graph.nodes.find(node => node.id === memberId);
  const newNode = graph.nodes.find(node => node.id === memberId);
  if (oldNode?.kind === 'query' && newNode?.kind === 'query') {
    if (oldNode.handlerSource === newNode.handlerSource || newNode.notificationStatusBindings?.length || newNode.workflowObservationBindings?.length
      || newNode.handlerDependencies?.queryDatabaseModuleCapture || oldNode.handlerDependencies?.source !== newNode.handlerDependencies?.source
      || oldNode.handlerDependencies?.analysisSource !== newNode.handlerDependencies?.analysisSource) return;
    const entry = localQueryMemberFiles(graph, next.artifact.nodeId, next.artifact.container?.executionFiles)
      .find(file => file.memberId === memberId);
    const previousCompatibility = localQueryWorkerCompatibility(before.graph, old.artifact.nodeId);
    const compatibilityId = localQueryWorkerCompatibility(graph, next.artifact.nodeId);
    const callback = localDevDetachedMemberCallback(newNode.handlerSource, newNode.handlerDependencies?.queryDatabaseCapture?.bindings ?? []);
    if (entry && callback && compatibilityId === previousCompatibility) return { nodeId: next.nodeId, memberId, compatibilityId, callback,
      entry: { path: entry.path, digest: entry.digest, exportName: entry.exportName } };
    return;
  }
  const previous = localWorkerArtifactMembers(before.graph, old.artifact).find(member => member.id === memberId);
  const member = localWorkerArtifactMembers(graph, next.artifact).find(member => member.id === memberId);
  const entry = next.artifact.container?.executionFiles?.files.find(file => file.kind === 'entrypoint');
  if (!previous || !member || !entry || previous.compatibilityId !== member.compatibilityId || previous.callback.digest === member.callback.digest) return;
  if (oldNode?.kind === 'commandHandler' && oldNode.beforeCommit
    && (newNode?.kind !== 'commandHandler' || oldNode.handlerSource !== newNode.handlerSource)) return;
  return { nodeId: next.nodeId, memberId: member.id, compatibilityId: member.compatibilityId, callback: member.callback,
    entry: { path: entry.path, digest: entry.digest, exportName: member.exportName } };
}

/** The replaceable callbacks a selected Local worker artifact registers. */
function localRuntimeArtifactMembers(graph: ApplicationGraph, artifact: NativeBaselineOrigin['lowering']['artifacts'][number]): readonly LocalWorkerMember[] {
  if (artifact.role !== 'http') return localWorkerArtifactMembers(graph, artifact);
  const server = graph.nodes.find(node => node.id === artifact.nodeId);
  return server?.kind === 'server' && artifact.container?.executionFiles?.files.some(file => file.kind === 'entrypoint')
    ? localHttpServerMembers(graph, server) : [];
}

/** One offer per edited route handler of a typed HTTP worker, or undefined
 * when any edited route cannot be replaced in place. */
function localRuntimeServerMemberOffers(before: NativeBaselineOrigin, graph: ApplicationGraph, serverId: string,
  old: ApplicationCompiledLocalRuntimeWorkloads['processes'][number],
  next: ApplicationCompiledLocalRuntimeWorkloads['processes'][number]): readonly LocalRuntimeMemberUpdate[] | undefined {
  const oldServer = before.graph.nodes.find(node => node.id === serverId);
  const newServer = graph.nodes.find(node => node.id === serverId);
  const entry = next.artifact.container?.executionFiles?.files.find(file => file.kind === 'entrypoint');
  if (oldServer?.kind !== 'server' || newServer?.kind !== 'server' || !entry) return undefined;
  return localServerRouteMemberChanges(oldServer, newServer, localRuntimeArtifactMembers(before.graph, old.artifact),
    localRuntimeArtifactMembers(graph, next.artifact))?.map(member => ({ nodeId: next.nodeId, memberId: member.id,
    compatibilityId: member.compatibilityId, callback: member.callback,
    entry: { path: entry.path, digest: entry.digest, exportName: member.exportName } }));
}

function localRuntimeWorkerMemberOffers(before: NativeBaselineOrigin, graph: ApplicationGraph,
  candidate: ApplicationCompiledLocalRuntimeWorkloads, edit: LocalRuntimeArtifactEdit): readonly LocalRuntimeMemberUpdate[] {
  const previous = new Map(before.workloads.processes.map(process => [process.nodeId, process]));
  return candidate.processes.flatMap(next => {
    const target = applicationRuntimeArtifactId(next.artifact);
    const callbacks = edit.callbacks.get(target);
    const old = previous.get(next.nodeId);
    if (!old || !callbacks?.length || edit.changedModuleTargets.has(target)
      || !localDevelopmentMemberProcess(before.workloads, old.nodeId, old.props.configurationDigest)) return [];
    const offers: LocalRuntimeMemberUpdate[] = [];
    for (const memberId of callbacks) {
      const offered = before.graph.nodes.find(node => node.id === memberId)?.kind === 'server'
        ? localRuntimeServerMemberOffers(before, graph, memberId, old, next)
        : [localRuntimeWorkerMemberOffer(before, graph, memberId, old, next)];
      // One callback that cannot be replaced in place replaces the whole worker.
      if (!offered || offered.some(offer => offer === undefined)) return [];
      for (const offer of offered) if (offer) offers.push(offer);
    }
    return offers;
  });
}

async function adoptLocalRuntimeArtifactRefresh(before: NativeBaselineOrigin, input: LocalApplicationRuntimeCompileInput,
  artifacts: NativeBaselineOrigin['lowering']['artifacts'], compilation: LocalRuntimeCompilerEmissionResult,
  generation: LocalRuntimeRetainedGeneration, edit: LocalRuntimeArtifactEdit): Promise<ApplicationCompiledLocalRuntimeWorkloads> {
  const invalid = () => new Error('LOCAL_RUNTIME_ARTIFACT_REFRESH_MEMBERSHIP_CHANGED');
  const previous = before.workloads, oldInputs = before.artifactInputs;
  const { targets } = edit;
  const validations = validatedEntrypoints.get(previous);
  const privateFiles = nativePrivateConfigurationGenerationReferences(previous);
  const privateCredentials = nativePrivateCredentialGenerationReferences(previous);
  const expectedCredentials = privateCredentials.filter(record => targets.includes(record.artifactId));
  const fileIdentity = (files: typeof privateFiles) => digestApplicationDeploymentValue([...files].sort((left, right) => left.path.localeCompare(right.path)));
  if (!oldInputs || !validations || compilation.capturedHostMembers.length || compilation.resourceAuthority
    || fileIdentity(compilation.privateConfigurationFiles) !== fileIdentity(edit.privateFiles)
    || digestApplicationDeploymentValue(expectedCredentials) !== digestApplicationDeploymentValue([...compilation.privateCredentialRegistrations]
      .sort((left, right) => left.artifactId.localeCompare(right.artifactId)
        || left.implementationId.localeCompare(right.implementationId) || left.alias.localeCompare(right.alias)))) throw invalid();
  const changes = new Map(artifacts.map(artifact => [applicationRuntimeArtifactId(artifact), artifact]));
  const allArtifacts = before.lowering.artifacts.map(artifact => changes.get(applicationRuntimeArtifactId(artifact)) ?? artifact);
  const nextGraphIdentity = captureLocalRuntimeValueDigestAndComparison(input.graph);
  const nextGraphDigest = nextGraphIdentity.digest;
  const lowerInputs = {
    ...before.lowering, graph: input.graph, plan: input.plan, requirements: input.requirements,
    requirementsDigest: input.requirementsDigest, artifacts: allArtifacts,
    ...(input.privateCredentialSelection ? { privateCredentialSelection: input.privateCredentialSelection } : {}),
  };
  let workloads: typeof previous;
  try {
    workloads = rebindLocalRuntimeWorkloadArtifacts(previous, changes, []);
    if (nextGraphDigest !== previous.graphDigest) {
      const positions = new Map(workloads.processes.map(process => [applicationRuntimeArtifactId(process.artifact), process.props.cwd]));
      workloads = compileLocalRuntimeWorkloadContributions({ ...lowerInputs, artifactWorkingDirectories: allArtifacts.map(artifact => {
        const id = applicationRuntimeArtifactId(artifact);
        const cwd = positions.get(id);
        if (cwd === undefined) throw invalid();
        return { artifactId: id, cwd };
      }) });
    }
    if (localDevRuntimeReplacementCheck(previous, workloads, artifacts, targets, nextGraphDigest))
      throw new Error('LOCAL_RUNTIME_WORKLOAD_REBIND_INVALID');
  }
  catch (cause) {
    if (!(cause instanceof Error) || cause.message !== 'LOCAL_RUNTIME_WORKLOAD_REBIND_INVALID') throw cause;
    const { artifactRefresh: _attempt, ...checked } = input;
    input.artifactRefresh?.observe?.({ kind: 'structural', reason: 'artifact-contract' });
    return compileApiLocalApplicationRuntime(checked);
  }
  if (nextGraphDigest !== previous.graphDigest) retainUnchangedLocalRuntimeProcesses(previous, workloads);
  const newInputs = await captureLocalRuntimeArtifactInputs(artifacts, generation.directory, input.entrypoint);
  const current = await changedLocalRuntimeArtifactInputs(edit.currentInputs);
  if (!current || current.targets.size) failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_PARENT_FINAL_RUNTIME_SNAPSHOT_MISMATCH');
  const offers = localRuntimeWorkerMemberOffers(before, input.graph, workloads, edit);
  if (offers.length) registerLocalRuntimeMemberUpdates(workloads, offers);
  const selected = new Set(targets.map(id => `runtime:${id}`));
  const changed = artifacts.flatMap(artifact => runtimeArtifactPreflightInputs(artifact, input.entrypoint).map(entry =>
    ({ processNodeId: `runtime:${applicationRuntimeArtifactId(artifact)}`, entry })));
  const entries = validations.filter(row => !row.processNodeId || !selected.has(row.processNodeId));
  const identity = await captureLocalRuntimeLaunchIdentities(artifacts);
  bindLocalRuntimeLaunchIdentities(workloads, artifacts.flatMap((artifact, index) => {
    const value = identity[index]; return value ? [{ artifactId: applicationRuntimeArtifactId(artifact), identity: value }] : [];
  }), [previous]);
  inheritNativePrivateConfigurationFiles(previous, workloads);
  adoptNativePrivateCredentialGenerationReferences(workloads, privateCredentials);
  const retainedPaths = [
    ...workloads.processes.flatMap(process => [process.artifact.source, process.props.cwd]),
    ...workloads.migrations.flatMap(migration => Object.values(migration.artifact.spec.sourceDescriptor)
      .filter((value): value is string => typeof value === 'string' && value.startsWith('/'))),
    ...privateFiles.map(row => row.path),
  ];
  await before.owner.bindArtifactRefresh(previous, workloads, generation, retainedPaths);
  validatedEntrypoints.set(workloads, [...entries, ...changed]);
  changedArtifactValidations.set(workloads, changed);
  const { artifactTargets: _targets, retainedPrivateConfiguration: _retained, ...emissionInput } = localRuntimeCompilerEmissionInput(compilation);
  const compilerInput = snapshotLocalRuntimeCompilerEmissionDescriptor(emissionInput);
  const artifactIds = new Set(allArtifacts.map(applicationRuntimeArtifactId));
  const lowering = Object.freeze({ ...lowerInputs, artifactWorkingDirectories: workloads.processes
    .filter(process => artifactIds.has(applicationRuntimeArtifactId(process.artifact)))
    .map(process => ({ artifactId: applicationRuntimeArtifactId(process.artifact), cwd: process.props.cwd })) });
  const artifactInputs = newInputs && (() => {
    const artifacts = new Map([...oldInputs.artifacts, ...newInputs.artifacts]);
    const used = new Set([...artifacts.values()].flat());
    const files = new Map([...current.current, ...newInputs.files].filter(([path]) => used.has(path)));
    return { artifacts, files };
  })();
  const nextBaseline = Object.freeze({ workloads, graph: input.graph, compilerInput, owner: before.owner, lowering,
    declaredConfiguration: Object.freeze(Object.keys(input.configurationEnvironment)),
    ...(compilation.runtimeFootprint ? { runtimeFootprint: compilation.runtimeFootprint } : {}), ...(artifactInputs ? { artifactInputs } : {}),
    graphMatches: nextGraphDigest === compilerInput.graphDigest
      ? nextGraphIdentity.matches
      : captureLocalRuntimeValueComparison(input.graph, compilerInput.graphDigest),
    loweringMatches: captureLocalRuntimeValueComparison(lowering),
    workflowCandidates: new WeakMap() });
  nativeBaselines.set(workloads, nextBaseline);
  if (edit.nextGraphEditIdentity) baselineGraphEditIdentities.set(nextBaseline, edit.nextGraphEditIdentity);
  return workloads;
}
// Negative provenance only: this exact successful native cold lowering had
// optional retention capacity refused. No map value, byte pin or warm origin
// is manufactured; copied/decoded roots cannot inherit even this diagnosis.
const cleanCapacityRoots = new WeakSet<object>();

function requiredQueryRetentionBaselineFailure() {
  const cause = new Error('LOCAL_DEV_QUERY_RETENTION_BASELINE_REQUIRED');
  Object.defineProperty(cause, 'code', { value: 'LOCAL_DEV_QUERY_RETENTION_BASELINE_REQUIRED' });
  return cause;
}
export interface LocalRuntimeNativeBaseline { readonly kind: 'native-runtime-baseline'; }
interface NativeBaselineHold extends NativeBaselineOrigin {
  readonly reference: LocalRuntimeBaselineReference;
  released: boolean;
}
const nativeBaselineHolds = new WeakMap<object, NativeBaselineHold>();
const rootEditBaselines = new WeakSet<object>();
/** @internal Exact baseline pinned before the root editor accepts edits. */
export function isLocalRuntimeRootEditBaseline(value: unknown): boolean {
  return !!value && typeof value === 'object' && rootEditBaselines.has(value);
}
const nativeBaselineFailure = (check: 'origin' | 'graph' | 'released' | 'lowering') => new Error(`LOCAL_DEV_NATIVE_BASELINE_CHECKPOINT_REQUIRED check=${check}`);
const assertBaselineGraph = (origin: NativeBaselineOrigin, graph: ApplicationGraph) => {
  // Exact authored data at both original boundaries. This differs only in how
  // it compares values. The byte owner's pins still reenter storage between them.
  if (origin.graph !== graph || !origin.graphMatches()) throw nativeBaselineFailure('graph');
  if (!origin.loweringMatches()) throw nativeBaselineFailure('lowering');
};

/** @internal Warm compiler baseline. Capture only a root returned by the real
 * native compiler, after its issuer has committed Ready, or with `bound` an
 * issued root not yet retired, before its Ready (see captureBaselineReference).
 * This holds historical complete bytes; it does not keep a retired workload
 * executable or prove a new source closure, selected graph, private input,
 * claim or effect authority. */
export async function captureLocalRuntimeNativeBaseline(workloads: unknown, graph: ApplicationGraph,
  root: 'serving' | 'bound' = 'serving'): Promise<LocalRuntimeNativeBaseline> {
  const origin = workloads && typeof workloads === 'object' ? nativeBaselines.get(workloads) : undefined;
  if (!origin) throw nativeBaselineFailure('origin');
  assertBaselineGraph(origin, graph);
  // The exact source-owned root is retained in the registry, never reconstructed
  // from a decoded artifact DTO. The owner independently checks serving/complete.
  const workloadRoot = origin.workloads;
  const reference = await origin.owner.captureBaselineReference(workloadRoot, root);
  try {
    assertBaselineGraph(origin, graph);
    const token: LocalRuntimeNativeBaseline = Object.freeze({ kind: 'native-runtime-baseline' });
    nativeBaselineHolds.set(token, { ...origin, workloads: workloadRoot, reference, released: false }); return token;
  } catch (cause) { origin.owner.releaseBaselineReference(reference); throw cause; }
}

/** @internal Re-enter the actual issuer's complete byte pins. Returned metadata
 * is the original native root/input, not fresh executable or lifecycle authority.
 * Origin is checked before reading any field of an untrusted token. */
export async function reproveLocalRuntimeNativeBaseline(value: unknown, graph: ApplicationGraph) {
  const record = value && typeof value === 'object' ? nativeBaselineHolds.get(value) : undefined;
  if (!record) throw nativeBaselineFailure('origin');
  if (record.released) throw nativeBaselineFailure('released');
  if (isLocalRuntimeRootEditBaseline(value)) {
    const checkHeld = () => {
      if (record.released) throw nativeBaselineFailure('released');
      if (record.graph !== graph) throw nativeBaselineFailure('graph');
      if (record.owner.heldBaselineWorkloads(record.reference) !== record.workloads) throw nativeBaselineFailure('origin');
    };
    const full = async () => {
      checkHeld();
      assertBaselineGraph(record, graph);
      return Object.freeze({ workloads: record.workloads, graph: record.graph, input: record.compilerInput,
        ...(record.runtimeFootprint ? { runtimeFootprint: record.runtimeFootprint } : {}) });
    };
    return localDevWarmRequestProof(record, full, checkHeld, async () => {
      checkHeld();
      assertBaselineGraph(record, graph);
    });
  }
  assertBaselineGraph(record, graph);
  const workloads = await record.owner.reproveBaselineReference(record.reference);
  if (record.released) throw nativeBaselineFailure('released');
  if (workloads !== record.workloads) throw nativeBaselineFailure('origin');
  assertBaselineGraph(record, graph);
  return Object.freeze({ workloads: record.workloads, graph: record.graph, input: record.compilerInput,
    ...(record.runtimeFootprint?{runtimeFootprint:record.runtimeFootprint}:{}) });
}

/** @internal Exact selected cold lowering inputs behind the same native/Ready
 * origin and complete byte hold. No caller may supply allocations, requirements,
 * credentials or an alternative profile to the warm bridge. Nested changes are
 * detected by the captured digest; returned data is not an execution grant. */
export async function reproveLocalRuntimeNativeBaselineLowering(value: unknown, graph: ApplicationGraph) {
  const baseline = await reproveLocalRuntimeNativeBaseline(value, graph);
  const record = value && typeof value === 'object' ? nativeBaselineHolds.get(value) : undefined;
  if (!record) throw nativeBaselineFailure('origin');
  return Object.freeze({ ...baseline, lowering: record.lowering });
}

/** @internal Release only this exact historical byte hold; never stop a process
 * or retire an application root. Copies/decoded handles cannot release anything. */
export function releaseLocalRuntimeNativeBaseline(value: unknown): void {
  const record = value && typeof value === 'object' ? nativeBaselineHolds.get(value) : undefined;
  if (!record) throw nativeBaselineFailure('origin');
  if (record.released) return;
  record.released = true; record.owner.releaseBaselineReference(record.reference);
}


const nativeWorkflowEmissionFailure = (check: 'origin' | 'worker' | 'process' | 'coordinates' | 'source' | 'requirements'
  | 'runtime-source' | 'budget' | 'configuration' | 'private-configuration' | 'private-credentials' | 'authority-module' | 'input-shape'
  | 'storage' | 'storage-budget' | 'membership' | 'drift' | 'runtime-siblings' | 'runtime-topology' | 'runtime-artifact' | 'runtime-container', cause?: unknown) => {
  const message = `LOCAL_DEV_NATIVE_WORKFLOW_EMISSION_CHECKPOINT_REQUIRED check=${check}`;
  const error = new Error(message, cause === undefined ? undefined : { cause });
  // Retain the original failure for the same private owning caller, including
  // its publication context after the local allocation leaves this stack. The
  // normal CLI uses message only; ordinary inspection must also stay closed.
  Object.defineProperty(error, inspect.custom, { value: () => `Error: ${message}` });
  return error;
};

function nativeWorkflowCompilationOrigin(value: unknown, graph: ApplicationGraph, workerNodeId: string) {
  const record = value && typeof value === 'object' ? nativeBaselineHolds.get(value) : undefined;
  if (!record || record.released) throw nativeWorkflowEmissionFailure('origin');
  const workerId = localDevWorkflowQualificationWorkerId(workerNodeId);
  assertBaselineGraph(record,graph);
  const baseline = { workloads:record.workloads,graph:record.graph,input:record.compilerInput,lowering:record.lowering };
  const workers = baseline.graph.nodes.filter(node => node.kind === 'workflowWorker' && node.id === workerId);
  const worker = workers[0];
  if (workers.length !== 1 || !worker || worker.kind !== 'workflowWorker') throw nativeWorkflowEmissionFailure('worker');
  const processes = baseline.workloads.processes.filter(process => process.artifact.nodeId === workerId && process.artifact.role === 'workflow');
  const process = processes[0];
  const artifacts = baseline.lowering.artifacts.filter(artifact => artifact.nodeId === workerId && artifact.role === 'workflow');
  // The maintained lowerer structured-clones its input artifacts. Compare the
  // exact value INSIDE this nominal baseline, never adopt an external clone.
  if (processes.length !== 1 || !process || baseline.lowering.graph !== graph || artifacts.length !== 1
    || digestApplicationDeploymentValue(artifacts[0]) !== digestApplicationDeploymentValue(process.artifact) || process.props.sourceArtifact?.path !== process.artifact.source
    || process.props.sourceArtifact.digest !== process.artifact.digest || process.props.args[0] !== process.artifact.source) throw nativeWorkflowEmissionFailure('process');
  if (baseline.input.workflowQualificationWorkerId !== undefined) throw nativeWorkflowEmissionFailure('origin');
  if (baseline.lowering.requirementsDigest !== baseline.input.requirementsDigest) throw nativeWorkflowEmissionFailure('requirements');
  const key = digestApplicationDeploymentValue({ apiVersion:'archimancy.localDevNativeWorkflowCompilation/v1alpha1',
    originalInput:localRuntimeCompilerBinding(baseline.input), workerId, processConfiguration:process.props.configurationDigest }).slice(7);
  return { ...baseline,record,worker,process,key };
}

function nativeWorkflowStorageFailure(cause: unknown): never {
  const code = cause instanceof Error ? cause.message : undefined;
  throw nativeWorkflowEmissionFailure(code === 'LOCAL_RUNTIME_GENERATION_RETENTION_BUDGET_EXCEEDED' || code === 'LOCAL_RUNTIME_GENERATION_INVENTORY_BUDGET_EXCEEDED' ? 'storage-budget' : 'storage', cause);
}

function assertNativeWorkflowCompilationInput(original: LocalRuntimeCompilerEmissionDescriptor, selected: LocalRuntimeCompilerEmissionDescriptor) {
  const groups = [
    ['coordinates',['entrypoint','compositionName','profile']],
    ['source',['sourceBundleDigest','graphDigest','sourcePlanDigest','graphFingerprint']],
    ['requirements',['requirementsDigest']], ['runtime-source',['expectedRuntimeSourceIdentity']],
    ['budget',['retainedOutputBudgetBytes']], ['configuration',['configurationEnvironment']],
    ['private-configuration',['privateConfiguration']], ['private-credentials',['privateCredentialMetadata']],
    ['authority-module',['localResourceAuthorityModule']],
  ] as const; // typecast: fixed private field/check vocabulary, never request-selected.
  for (const [check,fields] of groups) {
    const project = (input: LocalRuntimeCompilerEmissionDescriptor) => fields.map(key => [key,Object.hasOwn(input,key),Reflect.get(input,key) ?? null]);
    if (canonicalJsonV1String(project(original)) !== canonicalJsonV1String(project(selected))) throw nativeWorkflowEmissionFailure(check);
  }
  // A future codec field cannot silently escape this correspondence check.
  const { workflowQualificationWorkerId:_worker,...ordinary } = selected;
  if (selected.outDir === original.outDir || localRuntimeCompilerBinding({ ...ordinary,outDir:original.outDir }) !== localRuntimeCompilerBinding(original)) {
    throw nativeWorkflowEmissionFailure('input-shape');
  }
}

/** @internal Prospective compiler data under the existing Ready
 * baseline's storage owner, used by `@archimancy/compiler/local-workflow-qualification`.
 * No caller supplies private inputs or an output path;
 * no child/process starts, new receipt registry, pin or execution grant occurs.
 * The owning issuer caller MUST join its compiler operation before owner close and
 * fence current selection/claim independently. This historical baseline is not
 * permission to execute against a changed source or private credential set. */
export async function prepareLocalDevWorkflowNativeCompilation(value: unknown, graph: ApplicationGraph, workerNodeId: string, signal?: AbortSignal) {
  assertLocalRuntimeCompilerOwnerCurrent(signal);
  const before = nativeWorkflowCompilationOrigin(value,graph,workerNodeId),storage = before.record.owner.generations;
  if (!storage) throw nativeWorkflowEmissionFailure('storage');
  await reproveLocalRuntimeNativeBaselineLowering(value,graph);
  assertLocalRuntimeCompilerOwnerCurrent(signal); // Do not allocate after loss during historical byte I/O.
  const allocation = await storage.allocate(before.key).catch(nativeWorkflowStorageFailure);
  assertLocalRuntimeCompilerOwnerCurrent(signal);
  await reproveLocalRuntimeNativeBaselineLowering(value,graph);
  assertLocalRuntimeCompilerOwnerCurrent(signal);
  const after = nativeWorkflowCompilationOrigin(value,graph,workerNodeId);
  if (before.workloads !== after.workloads || before.process !== after.process || before.key !== after.key) throw nativeWorkflowEmissionFailure('drift');
  const selectedInput = snapshotLocalRuntimeCompilerEmissionDescriptor({ ...before.input,outDir:allocation.directory,workflowQualificationWorkerId:before.worker.id });
  const input = await before.record.owner.prepareCompilerEmissionInput(selectedInput);
  assertLocalRuntimeCompilerOwnerCurrent(signal);
  assertAllocatedLocalRuntimeGenerationIdentity(allocation,before.key,input.outDir);
  return Object.freeze({ input,allocation });
}

/** @internal Join only an already-retired genuine compiler result to the SAME
 * baseline/storage allocation and full original bytes. Returned facts are not a
 * native issuer, selected-source/private-input, claim, pin, Ready or launch grant.
 * No process, SDK or provider operation runs. No native caller selects this yet. */
export async function inspectLocalDevWorkflowNativeCompilation(value: unknown, graph: ApplicationGraph,
  allocation: LocalRuntimeGenerationAllocation, compilation: unknown) {
  const input = localRuntimeCompilerEmissionInput(compilation); // Origin before graph/metadata fields or storage work.
  if (!isIssuedLocalRuntimeCompilerEmissionResult(compilation) || !input.workflowQualificationWorkerId) throw nativeWorkflowEmissionFailure('origin');
  const before = nativeWorkflowCompilationOrigin(value,graph,input.workflowQualificationWorkerId);
  assertNativeWorkflowCompilationInput(before.input,input);
  assertAllocatedLocalRuntimeGenerationIdentity(allocation,before.key,input.outDir);
  const storage = before.record.owner.generations; if (!storage) throw nativeWorkflowEmissionFailure('storage');
  // Fixed maintained contract construction only; gateways do not change the
  // complete declaration/registration roster inspected here. No caller contract
  // may omit another workflow/task/saga in this worker.
  // static-import-exception: deferred so the Local compiler process loads this stage only when it runs.
  const { workflowContract } = await import('../application-workflows/contracts.js');
  // static-import-exception: deferred so the Local compiler process loads this stage only when it runs.
  const { compileApplicationOperationCatalog,compileApplicationWorkloadAuthority,applicationStaticAuthorityManifest } = await import('../application-operations/index.js');
  let contract: ReturnType<typeof workflowContract>;
  try {
    const catalog = compileApplicationOperationCatalog(graph);
    contract = workflowContract(graph,before.worker,catalog,compileApplicationWorkloadAuthority(graph,catalog),[],applicationStaticAuthorityManifest(graph),'local');
  } catch { throw nativeWorkflowEmissionFailure('membership'); }
  inspectJoinedLocalDevWorkflowEmission(compilation,contract); // Cheap shape/graph/roster before complete byte I/O.
  await reproveLocalRuntimeNativeBaselineLowering(value,graph);
  const generation = await storage.complete(allocation,localRuntimeCompilerGenerationCompletion(compilation)).catch(nativeWorkflowStorageFailure);
  const described = await inspectCurrentJoinedLocalDevWorkflowEmissionFiles(compilation,contract,generation.inventory);
  // Parse the exact joined manifest rather than copying old container/packing
  // metadata onto a new executable path. All executable fields stay behind the
  // maintained manifest cohort, containment, digest and execution-file checks.
  let artifact: (typeof before.lowering.artifacts)[number];
  let metadataFailure: Error | undefined;
  function refuseMetadata(check: 'membership' | 'runtime-container'): never { metadataFailure = nativeWorkflowEmissionFailure(check); throw metadataFailure; }
  try {
    const manifestPath = join(input.outDir,'typekro/typekro-composition.json');
    const snapshot = await readLocalRuntimeArtifactManifestSnapshot(manifestPath,compilation.manifestJsonPath,compilation.manifestDigest);
    const emitted = await readLocalRuntimeArtifacts(manifestPath,input.outDir,'local',snapshot,input.entrypoint);
    const matches = emitted.filter(row => row.role === 'workflow' && row.nodeId === before.worker.id);
    const selected = matches[0];
    if (matches.length !== 1 || !selected || selected.source !== described.candidate.sourcePath || selected.digest !== described.candidate.digest) refuseMetadata('membership');
    const { source:_oldSource,digest:_oldDigest,container:oldContainer,...oldMetadata } = before.process.artifact;
    const { source:_newSource,digest:_newDigest,container:newContainer,...newMetadata } = selected;
    if (digestApplicationDeploymentValue(oldMetadata) !== digestApplicationDeploymentValue(newMetadata)
      || !!oldContainer !== !!newContainer) refuseMetadata('membership');
    if (oldContainer && newContainer) {
      const stable = (container: typeof oldContainer) => {
        const { image:_image,tag:_tag,contextPath:_context,dockerfilePath:_dockerfile,sourceDigest:_digest,executionFiles,...rest } = container;
        return { ...rest,files:executionFiles ? { apiVersion:executionFiles.apiVersion,coverage:executionFiles.coverage,
            files:executionFiles.files.map(file => ({ path:file.path,kind:file.kind,mode:file.mode })) } : null };
      };
      if (digestApplicationDeploymentValue(stable(oldContainer)) !== digestApplicationDeploymentValue(stable(newContainer))) refuseMetadata('runtime-container');
    }
    artifact = selected;
  } catch (cause) {
    if (metadataFailure && cause === metadataFailure) throw cause;
    throw nativeWorkflowEmissionFailure('runtime-artifact'); // No parser path/errno/provider cause escapes.
  }
  await inspectCurrentJoinedLocalDevWorkflowEmissionFiles(compilation,contract,generation.inventory);
  await reproveLocalRuntimeNativeBaselineLowering(value,graph);
  const after = nativeWorkflowCompilationOrigin(value,graph,before.worker.id);
  assertNativeWorkflowCompilationInput(after.input,input);
  if (before.workloads !== after.workloads || before.process !== after.process || before.key !== after.key) throw nativeWorkflowEmissionFailure('drift');
  // Re-enter the SAME maintained lowerer for a prospective process declaration.
  // No private-file/launch validation adoption, serving root or execution grant.
  const selectedId = applicationRuntimeArtifactId(before.process.artifact);
  const artifacts = before.lowering.artifacts.map(original => applicationRuntimeArtifactId(original) === selectedId ? artifact : original);
  const artifactWorkingDirectories = artifacts.map(artifact => {
    const original = before.workloads.processes.find(process => applicationRuntimeArtifactId(process.artifact) === applicationRuntimeArtifactId(artifact));
    if (!original) throw nativeWorkflowEmissionFailure('membership');
    const changed = applicationRuntimeArtifactId(artifact) === selectedId;
    return { artifactId:applicationRuntimeArtifactId(artifact),cwd:changed ? generation.directory : original.props.cwd };
  });
  const runtime = compileLocalRuntimeWorkloadContributions({ ...before.lowering,artifacts,artifactWorkingDirectories });
  const mismatch = localDevRuntimeReplacementCheck(before.workloads,runtime,artifacts,[selectedId]);
  if (mismatch) throw nativeWorkflowEmissionFailure(mismatch === 'unchanged-process' ? 'runtime-siblings' : mismatch === 'topology' ? 'runtime-topology' : 'membership');
  const process = runtime.processes.find(row => applicationRuntimeArtifactId(row.artifact) === selectedId);
  if (!process || process.artifact.source === before.process.artifact.source || process.artifact.digest === before.process.artifact.digest
    || process.props.configurationDigest === before.process.props.configurationDigest) throw nativeWorkflowEmissionFailure('process');
  const result = Object.freeze({ workloads:before.workloads,process:before.process,candidate:described.candidate,generation,
    prospective:Object.freeze({ workloads:runtime,process }) });
  before.record.workflowCandidates.set(result,Object.freeze({ allocation,compilation }));
  return result;
}


/** @internal Fixed continuation under the existing Ready baseline,
 * purpose allocation, owned cold compiler and complete-byte inspection, invoked
 * by `compileApiLocalWorkflowQualificationCandidate`. The
 * baseline holder/issuer MUST join this promise before releasing its hold or
 * storage, remember uncertain retirement, and fence current source/private/claim
 * selection independently. It neither launches a workflow nor issues a native
 * grant; its signal/policy are host arguments, never descriptor/IPC fields. */
export async function compileLocalDevWorkflowNativeCandidate(value: unknown, graph: ApplicationGraph, workerNodeId: string,
  signal: AbortSignal, policy?: LocalRuntimeCompilerProcessPolicy) {
  assertLocalRuntimeCompilerOwnerCurrent(signal);
  const prepared = await prepareLocalDevWorkflowNativeCompilation(value,graph,workerNodeId,signal);
  assertLocalRuntimeCompilerOwnerCurrent(signal);
  const compilation = await runIsolatedLocalRuntimeCompiler(prepared.input,policy,recordCompilerProcessObservation,signal);
  assertLocalRuntimeCompilerOwnerCurrent(signal);
  const candidate = await inspectLocalDevWorkflowNativeCompilation(value,graph,prepared.allocation,compilation);
  assertLocalRuntimeCompilerOwnerCurrent(signal);
  return candidate;
}


/** @internal Version-matched first-party issuer bridge exported via
 * `@archimancy/compiler/local-workflow-qualification` and called by
 * `@archimancy/server`'s `local-native-compiler-issuer`. Accept only the exact
 * native root; derive graph/input/private metadata from its process-local
 * origin. No caller path, graph, profile, credentials, callback or alternate
 * executable can be submitted. Returns descriptive bytes, never current
 * selection/claim, Ready or workflow process authority. The issuer MUST join
 * this work and withhold storage close on uncertain retirement. */
export async function compileApiLocalWorkflowQualificationCandidate(workloads: unknown, workerNodeId: string,
  signal: AbortSignal, policy?: LocalRuntimeCompilerProcessPolicy) {
  assertLocalRuntimeCompilerOwnerCurrent(signal);
  const origin = workloads && typeof workloads === 'object' ? nativeBaselines.get(workloads) : undefined;
  if (!origin) throw nativeBaselineFailure('origin');
  const workerId = localDevWorkflowQualificationWorkerId(workerNodeId);
  if (!origin.graph.nodes.some(node => node.kind === 'workflowWorker' && node.id === workerId)) throw nativeWorkflowEmissionFailure('worker');
  const baseline = await captureLocalRuntimeNativeBaseline(workloads,origin.graph);
  let uncertain = false;
  try {
    return await compileLocalDevWorkflowNativeCandidate(baseline,origin.graph,workerId,signal,policy);
  } catch (cause) {
    // A closed parent code can only withhold the historical hold, never grant
    // signalling/cleanup. Do not invoke caught-error hooks or preserve its text.
    const code = cause && typeof cause === 'object' && !isProxy(cause) ? Object.getOwnPropertyDescriptor(cause,'code') : undefined;
    uncertain = !!code && Object.hasOwn(code,'value') && code.value === 'LOCAL_RUNTIME_COMPILER_RETIREMENT_UNCONFIRMED';
    throw cause;
  } finally {
    if (!uncertain) releaseLocalRuntimeNativeBaseline(baseline);
  }
}


/** @internal Version-matched first-party reproof exported via
 * `@archimancy/compiler/local-workflow-qualification` and called by
 * `@archimancy/server`'s `local-native-compiler-issuer`.
 * Re-enter the same root's nominal candidate/writer/allocation and full completed
 * bytes; never interpret an opaque copy as executable authority. The issuer MUST
 * join and independently fence claim/source/private selection before and after.
 * A historical hold exists only for this joined read, not until a later launch.
 * No child, process, SDK, pool, credential resolution or launch grant occurs. */
export async function reproveApiLocalWorkflowQualificationCandidate(workloads: unknown, candidate: unknown, signal: AbortSignal) {
  assertLocalRuntimeCompilerOwnerCurrent(signal);
  const origin = workloads && typeof workloads === 'object' ? nativeBaselines.get(workloads) : undefined;
  if (!origin) throw nativeBaselineFailure('origin');
  const record = candidate && typeof candidate === 'object' ? origin.workflowCandidates.get(candidate) : undefined;
  if (!record) throw nativeWorkflowEmissionFailure('origin');
  const baseline = await captureLocalRuntimeNativeBaseline(workloads,origin.graph);
  try {
    assertLocalRuntimeCompilerOwnerCurrent(signal);
    const described = await inspectLocalDevWorkflowNativeCompilation(baseline,origin.graph,record.allocation,record.compilation);
    assertLocalRuntimeCompilerOwnerCurrent(signal);
    return described;
  } finally { releaseLocalRuntimeNativeBaseline(baseline); }
}


/** @internal Read-only source-owned artifact validation for API cache replay; no creation or effect grant. @experimental */
export async function assertApiLocalApplicationRuntimeConfiguration(workloads: Awaited<ReturnType<typeof compileApiLocalApplicationRuntime>>,
  options: { readonly mode?: 'full' | 'retained' | 'integrity-only'; readonly hostPolicy?: LocalRuntimePreflightHostPolicy; readonly compilerSignal?: AbortSignal } = {}): Promise<void> {
  const ownerSignal = options.compilerSignal;
  const validate = () => withIsolatedNativeRuntimePreflight(async () => {
  await assertLocalRuntimeOutputReuseCurrent(workloads);
  await assertNativePrivateConfigurationFiles(workloads);
  const validations = (options.mode === 'integrity-only' ? changedArtifactValidations.get(workloads) : undefined)
    ?? validatedEntrypoints.get(workloads);
  if (!validations) throw new Error('LOCAL_RUNTIME_VALIDATION_GENERATION_UNISSUED');
  if (options.mode === 'retained') {
    const unproved = [];
    for (const validation of validations) {
      if (validation.assertRetained) {
        assertLocalRuntimeCompilerOwnerCurrent(ownerSignal);
        await validation.assertRetained();
      } else unproved.push(validation.entry);
    }
    await assertLocalRuntimeEntrypoints(unproved);
  } else if (options.mode !== 'integrity-only') await assertLocalRuntimeEntrypoints(validations.map(value => value.entry));
  else for (const { entry } of validations) {
    // A cold compile just ran the unchanged parser/resolver. Hash every exact
    // byte again before issue, without allocating another parser AST.
    if (entry.validation !== 'bytes-only') {
      try {
        const metadata = await lstat(entry.source);
        if (!metadata.isFile() || metadata.isSymbolicLink() || metadata.size > 64 * 1024 * 1024) throw new Error('LOCAL_RUNTIME_ENTRYPOINT_INVALID');
        await assertLocalRuntimeEntrypoint({ workload: entry.workload, source: entry.source, digest: entry.digest,
          validation: 'bytes-only', expectedBytes: entry.expectedBytes ?? metadata.size, importRoot: entry.importRoot ?? dirname(entry.source) });
      } catch (cause) {
        if (isLocalRuntimePreflightOwnerCancellation(cause)) throw cause;
        if (cause instanceof Error && cause.message.startsWith('LOCAL_RUNTIME_ENTRYPOINT_')) throw cause;
        const workload = entry.workload.slice(0, 256).replace(/[^A-Za-z0-9._:/-]/gu, '?');
        throw new Error(`LOCAL_RUNTIME_ENTRYPOINT_INVALID: workload=${workload}`);
      }
    } else await assertLocalRuntimeEntrypoint(entry);
  }
  }, options.hostPolicy, ownerSignal);
  const warm = warmApiValidations.get(workloads);
  return warm ? warm(validate) : validate();
}


export interface LocalDevQueryApiRuntimePreparation { readonly kind: 'api-query-runtime-preparation'; }

/** @internal Compiler-to-issuer handoff. Only an actual cold native
 * Ready baseline can supply private-input custody and validation metadata. A
 * request, child frame, equal nominal lowering or byte-only token cannot do so.
 * One selected query, no new credentials/files/ports/profile or cold completion.
 * The API must join application users before close, then close storage owners. */
export async function createLocalDevQueryApiRuntimeLifetime(baseline: unknown, queryNodeId: string, maximumRoots: number,
  assertCurrentSelection: () => Promise<ApplicationLocalRuntimeWorkloadContract>) {
  const origin = baseline && typeof baseline === 'object' ? nativeBaselineHolds.get(baseline) : undefined;
  if (!origin || origin.released) throw nativeBaselineFailure('origin');
  if (typeof assertCurrentSelection !== 'function') throw new Error('LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED check=selection');
  // Ordinary cold admission does not load the dormant warm compiler closure.
  // static-import-exception: deferred so the Local compiler process loads this stage only when it runs.
  const { createLocalDevQueryRuntimeByteLifetime } = await import('./local-dev-query-runtime-byte-lifetime.js');
  if (origin.released) throw nativeBaselineFailure('released');
  const byteOwner = createLocalDevQueryRuntimeByteLifetime(baseline, queryNodeId, maximumRoots);
  type Workloads = NativeBaselineOrigin['workloads'];
  type Record = { readonly bytes: LocalDevQueryPreparedRootBytes; workloads?: Workloads; state: 'prepared' | 'serving' | 'retired' };
  const records = new WeakMap<object, Record>(), retained = new Set<Record>(), pending = new Set<Promise<unknown>>();
  let closed = false, closing: Promise<void> | undefined, serving: Record | undefined;
  const fail = (check: 'origin' | 'closed' | 'busy' | 'state' | 'membership' | 'validation' | 'selection') =>
    new Error(`LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED check=${check}`);
  const assertOpen = () => { if (closed) throw fail('closed'); };
  const run = <T>(use: () => Promise<T>): Promise<T> => {
    if (closed) return Promise.reject(fail('closed'));
    if (pending.size >= maximumRoots) return Promise.reject(fail('busy'));
    const promise = Promise.resolve().then(async () => { assertOpen(); return use(); });
    pending.add(promise); void promise.then(() => pending.delete(promise), () => pending.delete(promise)); return promise;
  };
  const recordFor = (token: unknown) => {
    const record = token && typeof token === 'object' ? records.get(token) : undefined;
    if (!record) throw fail('origin'); return record;
  };
  const selectionCurrent = async () => {
    assertOpen();
    try { if (await assertCurrentSelection() !== origin.workloads) throw fail('selection'); } catch { throw fail('selection'); }
    assertOpen();
  };
  const check = async (record: Record) => {
    assertOpen();
    if (!record.workloads || record.state === 'retired') throw fail('state');
    if (record.state === 'prepared') await selectionCurrent();
    const workloads = await (record.state === 'serving' ? byteOwner.reproveServing(record.bytes) : byteOwner.reprovePrepared(record.bytes));
    if (record.state === 'prepared') await selectionCurrent();
    assertOpen(); if (workloads !== record.workloads) throw fail('origin'); return workloads;
  };
  const forget = (record: Record) => {
    if (record.workloads) { validatedEntrypoints.delete(record.workloads); warmApiValidations.delete(record.workloads); }
    record.state = 'retired'; delete record.workloads; retained.delete(record);
  };
  return Object.freeze({
    observation() { const bytes = byteOwner.observation(); return Object.freeze({ ...bytes,
      apiState: !closed ? 'open' : bytes.state === 'closed' ? 'closed' : 'closing', pendingApiOperations: pending.size }); },
    prepare(candidate: unknown): Promise<LocalDevQueryApiRuntimePreparation> {
      return run(async () => {
        await selectionCurrent();
        const bytes = await byteOwner.prepare(candidate);
        let record: Record | undefined;
        try {
          const workloads = await byteOwner.reprovePrepared(bytes); assertOpen();
          // Re-enter the real cold/Ready registry, not the warm lowerer's data.
          const previous = await reproveLocalRuntimeNativeBaseline(baseline, origin.graph); assertOpen();
          if (previous.workloads !== origin.workloads || validatedEntrypoints.has(workloads)) throw fail('origin');
          const rootEdit = isLocalRuntimeRootEditBaseline(baseline);
          if (!rootEdit) { await assertNativePrivateConfigurationFiles(previous.workloads); assertOpen(); }
          const before = previous.workloads.processes, after = workloads.processes;
          if (before.length !== after.length || before.some((process, index) => process.nodeId !== after[index]?.nodeId
            || process !== after[index] && digestApplicationDeploymentValue(process.configuration ?? []) !== digestApplicationDeploymentValue(after[index]?.configuration ?? []))) throw fail('membership');
          const entries = validatedEntrypoints.get(previous.workloads);
          if (!entries) throw fail('validation');
          const remaining = new Map(before.map((process, index) => [process.nodeId, { original: process.artifact, next: after[index]?.artifact }]));
          if (remaining.size !== before.length) throw fail('validation');
          const nextEntries = entries.map(validation => {
            const { processNodeId, entry } = validation;
            if (processNodeId === undefined) return validation; // Preserve original captured-member policies.
            const pair = remaining.get(processNodeId);
            if (!pair?.next || entry.source !== pair.original.source || entry.digest !== pair.original.digest
              || applicationRuntimeArtifactId(pair.original) !== applicationRuntimeArtifactId(pair.next)) throw fail('validation');
            remaining.delete(processNodeId);
            if (entry.source === pair.next.source && entry.digest === pair.next.digest) return validation;
            if (processNodeId === previous.workloads.localResourceAuthority?.workloadIdentity) throw fail('validation');
            return Object.freeze({ processNodeId, entry: Object.freeze({ ...entry, source: pair.next.source, digest: pair.next.digest }) });
          });
          if (remaining.size) throw fail('validation');
          // Exact nominal credential membership is checked by the existing
          // adopter; no credential DTO or alternate file inventory is accepted.
          adoptNativePrivateCredentialGenerationReferences(workloads, nativePrivateCredentialGenerationReferences(previous.workloads));
          // These reads use only the original issued root. Keep them inside
          // the prepared candidate's source and byte proofs without nesting
          // two complete source reproofs over the same fixed read sequence.
          const implementations = rootEdit ? new Set(after.flatMap((process, index) =>
            process === before[index] ? [] : (process.configuration ?? []).filter(row => row.delivery === 'privateFile').map(row => row.implementationId))) : undefined;
          await byteOwner.reprovePrepared(bytes, async () => {
            await assertNativePrivateConfigurationFiles(previous.workloads, implementations);
            await reproveLocalRuntimeNativeBaseline(baseline, origin.graph);
            await selectionCurrent();
          });
          assertOpen();
          inheritNativePrivateConfigurationFiles(previous.workloads, workloads);
          record = { bytes, workloads, state: 'prepared' }; retained.add(record);
          const current = record;
          validatedEntrypoints.set(workloads, Object.freeze(nextEntries));
          warmApiValidations.set(workloads, validate => run(async () => {
            await check(current); await validate(); await check(current);
          }));
          const token: LocalDevQueryApiRuntimePreparation = Object.freeze({ kind: 'api-query-runtime-preparation' });
          records.set(token, record); return token;
        } catch (cause) {
          if (record) forget(record);
          try { await byteOwner.discardPrepared(bytes); }
          catch (retirement) { throw new AggregateError([cause, retirement], 'LOCAL_DEV_QUERY_API_RUNTIME_PREPARATION_RETIREMENT_FAILED'); }
          throw cause;
        }
      });
    },
    workloads(token: unknown): Promise<Workloads> {
      let record: Record; try { record = recordFor(token); } catch (cause) { return Promise.reject(cause); }
      return run(() => check(record));
    },
    /** Existing API retirement registry must call this ONLY after real apply,
     * readiness and durable Ready committed. It does not perform that commit. */
    commitReady(token: unknown, assertCurrent: () => Promise<void>): Promise<void> {
      let record: Record; try { record = recordFor(token); } catch (cause) { return Promise.reject(cause); }
      return run(async () => {
        if (!record.workloads || record.state === 'retired') throw fail('state');
        await byteOwner.commitServingBytes(record.bytes, async () => { assertOpen(); await assertCurrent(); assertOpen(); });
        assertOpen(); const previous = serving; serving = record; record.state = 'serving';
        if (previous && previous !== record) forget(previous);
      });
    },
    /** Caller must join all application users before discarding a refused root. */
    discardPrepared(token: unknown): Promise<void> {
      let record: Record; try { record = recordFor(token); } catch (cause) { return Promise.reject(cause); }
      return run(async () => {
        if (record.state === 'retired') return;
        if (record.state !== 'prepared') throw fail('state');
        await byteOwner.discardPrepared(record.bytes); forget(record);
      });
    },
    close(): Promise<void> {
      if (closing) return closing;
      closed = true;
      closing = (async () => {
        await Promise.allSettled([...pending]);
        await byteOwner.close(); for (const record of retained) forget(record); serving = undefined;
      })(); return closing;
    },
  });
}


// Private native query handoff. The actual issuer supplies the fixed selection
// observer; no source graph/path, credential projection or Ready callback enters.
type QueryApiOwner = Awaited<ReturnType<typeof createLocalDevQueryApiRuntimeLifetime>>;
interface QueryApiPreparation {
  readonly root: NativeBaselineOrigin['workloads']; readonly owner: QueryApiOwner;
  readonly preparation: LocalDevQueryApiRuntimePreparation; readonly hold?: LocalRuntimeNativeBaseline;
  readonly current: () => Promise<void>; readonly retire: () => void; readonly pending: Set<Promise<unknown>>; closing?: Promise<void>;
}
const queryApiPreparations = new WeakMap<object, QueryApiPreparation>();
const queryApiFailure = (check: 'origin' | 'selection' | 'closed' | 'busy' | 'cold-baseline', options?: ErrorOptions) => {
  const message = `LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED check=${check}`;
  const error = new Error(message, options);
  Object.defineProperty(error, 'code', { value: 'LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED' });
  if (options) Object.defineProperty(error, inspect.custom, { value: () => `Error: ${message}` });
  return error;
};

/** @experimental First-party query issuer preparation. Re-enter the exact native root
 * and warm candidate's own baseline.
 * Keep an independent historical hold until joined close. A prepared API root
 * is not a compiler execution/Ready receipt or permission to apply a resource.
 * The issuer MUST supply its actual claim/selection fence and join this owner
 * before closing either compiler/publication storage lifetime. */
export async function prepareApiLocalQueryQualificationCandidate(workloads: unknown, candidate: unknown,
  assertCurrentSelection: () => Promise<ApplicationLocalRuntimeWorkloadContract>, signal: AbortSignal) {
  const origin = workloads && typeof workloads === 'object' ? nativeBaselines.get(workloads) : undefined;
  if (!origin || typeof assertCurrentSelection !== 'function') throw queryApiFailure('origin');
  let retiring = false;
  const open = (options?: ErrorOptions) => { if (retiring) throw queryApiFailure('closed', options); assertLocalRuntimeCompilerOwnerCurrent(signal, options); };
  const current = async () => {
    open();
    let selected: ApplicationLocalRuntimeWorkloadContract;
    try { selected = await assertCurrentSelection(); }
    catch (cause) {
      open({ cause });
      throw queryApiFailure('selection', { cause });
    }
    open();
    if (selected !== origin.workloads) throw queryApiFailure('selection');
  };
  await current();
  // static-import-exception: deferred so the Local compiler process loads this stage only when it runs.
  const { reproveLocalDevQueryNativeRuntimeBinding } = await import('./local-dev-query-native-runtime.js');
  const binding = await reproveLocalDevQueryNativeRuntimeBinding(candidate);
  const baseline = binding.baseline && typeof binding.baseline === 'object' ? nativeBaselineHolds.get(binding.baseline) : undefined;
  if (!baseline || baseline.released || baseline.workloads !== origin.workloads || binding.graph !== origin.graph) throw queryApiFailure('origin');
  await current();
  // The root compiler already owns the original Ready byte hold. Issuer
  // retirement joins preparations before closing that compiler's storage.
  const hold = isLocalRuntimeRootEditBaseline(binding.baseline) ? undefined
    : await captureLocalRuntimeNativeBaseline(origin.workloads, origin.graph);
  let owner: QueryApiOwner | undefined;
  try {
    await current();
    owner = await createLocalDevQueryApiRuntimeLifetime(binding.baseline,binding.queryNodeId,1,async () => {
      await current();
      if (hold) await reproveLocalRuntimeNativeBaseline(hold,origin.graph);
      await current(); return origin.workloads;
    });
    const preparation = await owner.prepare(candidate);
    await current();
    const token = Object.freeze({ kind:'native-query-api-preparation' });
    queryApiPreparations.set(token,{ root:origin.workloads,owner,preparation,...(hold ? { hold } : {}),current,retire:() => { retiring = true; },pending:new Set() });
    return token;
  } catch (cause) {
    try { await owner?.close(); }
    catch {
      // No raw private-file/observer cause. A fixed code can only WITHHOLD the
      // storage close; the historical hold is intentionally not released.
      const failure = new Error('LOCAL_DEV_QUERY_API_RUNTIME_RETIREMENT_UNCONFIRMED');
      Object.defineProperty(failure,'code',{ value:'LOCAL_DEV_QUERY_API_RUNTIME_RETIREMENT_UNCONFIRMED' }); throw failure;
    }
    if (hold) releaseLocalRuntimeNativeBaseline(hold);
    // The nested API owner normalizes selection errors; preserve a real owner
    // cancellation after its accepted work and cleanup have actually joined.
    assertLocalRuntimeCompilerOwnerCurrent(signal); throw cause;
  }
}
function queryApiPreparation(workloads: unknown, token: unknown): QueryApiPreparation {
  const record = token && typeof token === 'object' ? queryApiPreparations.get(token) : undefined;
  if (!record || record.root !== workloads) throw queryApiFailure('origin');
  return record;
}
/** @experimental Descriptive nominal prepared root, never a Ready/execution
 * authority. Fresh source, protected files, exact bytes and issuer claim/selection
 * are all re-entered. Copies/foreign roots refuse before observers or token data. */
export function reproveApiLocalQueryQualificationCandidate(workloads: unknown, token: unknown) {
  let record: QueryApiPreparation;
  try { record = queryApiPreparation(workloads,token); if (record.closing) throw queryApiFailure('closed'); if (record.pending.size) throw queryApiFailure('busy'); }
  catch (cause) { return Promise.reject(cause); }
  const work = Promise.resolve().then(async () => {
    if (record.closing) throw queryApiFailure('closed');
    await record.current(); if (record.closing) throw queryApiFailure('closed');
    const root = await record.owner.workloads(record.preparation);
    await record.current(); if (record.closing) throw queryApiFailure('closed');
    return root;
  });
  record.pending.add(work); void work.then(() => record.pending.delete(work),() => record.pending.delete(work));
  return work;
}
/** @experimental Private Ready retirement bridge. Only the native issuer's
 * existing post-apply, post-Ready CAS callback may invoke this. It grants no
 * effect/Ready authority; exact token/root and current bytes are re-entered. */
export function commitApiLocalQueryQualificationCandidate(workloads: unknown, token: unknown, assertCurrent: () => Promise<void>): Promise<void> {
  let record: QueryApiPreparation;
  try { record = queryApiPreparation(workloads,token); if (record.closing || typeof assertCurrent !== 'function') throw queryApiFailure('closed'); }
  catch (cause) { return Promise.reject(cause); }
  const work = Promise.resolve().then(async () => {
    if (record.closing) throw queryApiFailure('closed');
    await record.current(); await assertCurrent();
    if (record.closing) throw queryApiFailure('closed');
    await record.owner.commitReady(record.preparation,async () => {
      if (record.closing) throw queryApiFailure('closed');
      await record.current(); await assertCurrent();
      if (record.closing) throw queryApiFailure('closed');
    });
    await assertCurrent();
  });
  record.pending.add(work); void work.then(() => record.pending.delete(work),() => record.pending.delete(work));
  return work;
}
/** @experimental Accounting close only. The owning API must join application
 * users FIRST. Keep the baseline hold on any unconfirmed close; never signals a
 * process, deletes storage, invents Ready or retires an application generation. */
export function closeApiLocalQueryQualificationCandidate(workloads: unknown, token: unknown): Promise<void> {
  let record: QueryApiPreparation;
  try { record = queryApiPreparation(workloads,token); } catch (cause) { return Promise.reject(cause); }
  if (!record.closing) {
    record.retire(); record.closing = (async () => {
      await Promise.allSettled([...record.pending]);
      await record.owner.close(); if (record.hold) releaseLocalRuntimeNativeBaseline(record.hold);
    })();
  }
  return record.closing;
}

/** @experimental First-party warm query bootstrap.
 * Every path, graph, allocation and private envelope comes from the exact cold
 * native origin. Initialize BEFORE the first authored edit. The fixed query
 * host re-proves discovery/closure and owns its watchdog/retirement. Requests
 * return descriptive candidates only; the issuer/API must still prepare, apply
 * and commit them through its existing authority. No alternate supervisor.
 * Keep this handle and its byte owners until all application users have joined.
 */
export type LocalDevQueryBuildRunner = <T>(
  input: Readonly<{ compilerBinding: string; targets: readonly Readonly<{ id: string; inputs: readonly Readonly<{ id: string; digest: string }>[] }>[] }>,
  emit: () => Promise<T>,
  published: (value: T) => readonly Readonly<{ nodeId: string; reference: string; digest: string; inputFingerprint?: string; members?: readonly LocalQueryMemberFile[] }>[],
) => Promise<T>;

/** `root: 'bound'` starts the compiler for an issued root before its Ready, so the cold query compile overlaps
 * start and apply. It holds that root's bytes only; the caller still opens the compiler for a committed Ready root. */
export async function createApiLocalQueryCompilerLifetime(workloads: unknown, queryNodeId: string|undefined,
  assertCurrentSelection: () => Promise<ApplicationLocalRuntimeWorkloadContract>, signal: AbortSignal,
  policy?: LocalRuntimeCompilerProcessPolicy, preflightPolicy?: LocalRuntimePreflightHostPolicy, root: 'serving' | 'bound' = 'serving') {
  if (typeof assertCurrentSelection !== 'function' || queryNodeId!==undefined&&typeof queryNodeId !== 'string'
    || (root !== 'serving' && root !== 'bound')) throw queryApiFailure('origin');
  if (workloads && typeof workloads === 'object' && cleanCapacityRoots.has(workloads)) {
    // Required warm mode cannot consume the successful clean-cold fallback.
    // Refuse BEFORE querying a missing baseline or creating a compiler owner.
    throw requiredQueryRetentionBaselineFailure();
  }
  const origin = workloads && typeof workloads === 'object' ? nativeBaselines.get(workloads) : undefined;
  if (!origin) throw queryApiFailure('origin');
  const query=queryNodeId===undefined?undefined:origin.graph.nodes.find(node=>node.id===queryNodeId);
  if(queryNodeId!==undefined&&(query?.kind!=='query'||!query.handlerLocation))throw queryApiFailure('origin');
  let phase: 'open' | 'retiring' | 'closing' | 'closed' = 'open';
  const open = (options?: ErrorOptions) => {
    if (phase !== 'open') throw queryApiFailure('closed', options);
    assertLocalRuntimeCompilerOwnerCurrent(signal, options);
  };
  const current = async () => {
    open();
    let selected: ApplicationLocalRuntimeWorkloadContract;
    try { selected = await assertCurrentSelection(); }
    catch (cause) {
      open({ cause });
      throw queryApiFailure('selection', { cause });
    }
    open();
    if (selected !== origin.workloads) throw queryApiFailure('selection');
  };
  await current();
  // A successful cold result may deliberately withhold warm eligibility. This
  // necessary negative check avoids capturing body modules, pinning historical
  // bytes or allocating a warm owner for that already ineligible result. A
  // present reference grants nothing: the fixed child still opens/re-proves it.
  if(origin.runtimeFootprint?.state!=='complete'||!origin.runtimeFootprint.compilerUnit)throw queryApiFailure('cold-baseline');
  const baseline = await captureLocalRuntimeNativeBaseline(workloads,origin.graph,root);
  let warm: ReturnType<typeof import('./local-dev-query-process-owner.js')['createIsolatedLocalDevQueryOwner']> | undefined;
  const retirementFailure = (cause: unknown) => {
    const code = 'LOCAL_DEV_QUERY_API_RUNTIME_RETIREMENT_UNCONFIRMED';
    const failure = new Error(code, { cause });
    Object.defineProperty(failure, 'code', { value: code });
    Object.defineProperty(failure, inspect.custom, { value: () => `Error: ${code}` });
    return failure;
  };
  try {
    // static-import-exception: deferred so the Local compiler process loads this stage only when it runs.
    const { captureLocalDevBodyModuleBaseline } = await import('./local-dev-body-module-currentness.js');
    // static-import-exception: deferred so the Local compiler process loads this stage only when it runs.
    const { createLocalDevQueryParentBodyTracker } = await import('./local-dev-query-parent-body.js');
    // static-import-exception: deferred so the Local compiler process loads this stage only when it runs.
    const { createIsolatedLocalDevQueryOwner } = await import('./local-dev-query-process-owner.js');
    // static-import-exception: deferred so the Local compiler process loads this stage only when it runs.
    const { localDevPrivateQueryRestartCheckpoint, localDevQueryRequiresFullGeneration } = await import('./local-dev-query-output-set.js');
    // static-import-exception: deferred so the Local compiler process loads this stage only when it runs.
    const { resolveLocalRuntimeCompilerProcessPolicy } = await import('./local-runtime-compiler-process.js');
    await current();
    let selection:import('./local-dev-query-process-protocol.js').LocalDevQueryProcessSelection;
    if(queryNodeId===undefined){
      const files=[...new Set(origin.graph.nodes.flatMap(node=>node.kind==='query'&&node.handlerLocation?[node.handlerLocation.file]:[]))];
      if(!files.length||files.length>64)throw queryApiFailure('selection');
      // These selected paths are read as bounded data only. The full selection
      // above and below fences the batch before any table or writer is created.
      // Each descriptor read still checks its own bytes and owner cancellation.
      const captured: { modulePath: string; baselineSource: string }[] = [];
      for (const file of files) {
        open();
        const source = await captureLocalDevBodyModuleBaseline(file);
        open();
        captured.push({ modulePath: file, baselineSource: source.source });
      }
      await current();
      // static-import-exception: deferred so the Local compiler process loads this stage only when it runs.
      const{createLocalDevQueryRootBodyTable}=await import('./local-dev-query-root-body-table.js');
      const table=createLocalDevQueryRootBodyTable({graph:origin.graph,modules:captured});
      try{
        const anchor=origin.graph.nodes.find(node=>node.id===table.queryNodeIds[0]),modules=table.modules.map(row=>Object.freeze({modulePath:row.modulePath,baselineSource:row.baselineSource}));
        if(anchor?.kind!=='query'||!anchor.handlerLocation)throw queryApiFailure('origin');const first=modules.find(row=>row.modulePath===anchor.handlerLocation?.file);if(!first)throw queryApiFailure('origin');
        selection=Object.freeze({modulePath:first.modulePath,baselineSource:first.baselineSource,queryNodeId:anchor.id,rootModules:Object.freeze(modules)});
      }finally{table.close();}
    }else{
      if(query?.kind!=='query'||!query.handlerLocation)throw queryApiFailure('origin');
      const source=await captureLocalDevBodyModuleBaseline(query.handlerLocation.file);await current();
      selection=Object.freeze({modulePath:query.handlerLocation.file,baselineSource:source.source,queryNodeId:query.id});
      const tracker=createLocalDevQueryParentBodyTracker({graph:origin.graph,...selection});await tracker.close();
    }
    const storage = origin.owner.generations;
    if (!storage) throw queryApiFailure('origin');
    await reproveLocalRuntimeNativeBaseline(baseline,origin.graph); await current();
    const files = nativePrivateConfigurationGenerationReferences(origin.workloads);
    if (files.length) { await assertNativePrivateConfigurationFiles(origin.workloads); await current(); }
    const key = digestApplicationDeploymentValue({kind:selection.rootModules?'local-root-query-warm-compiler':'local-query-warm-compiler',baseline:localRuntimeCompilerBinding(origin.compilerInput),queryNodeId:queryNodeId??null}).slice(7);
    const allocation = await storage.allocate(key); await current();
    const {captureRuntimeFootprint: coldCapture,requireRootQueryBaseline:coldRequired,...warmInput}=origin.compilerInput;void coldCapture;void coldRequired;
    const selectedInput = snapshotLocalRuntimeCompilerEmissionDescriptor({ ...warmInput,outDir:allocation.directory,
      ...(files.length ? {retainedPrivateConfiguration:{root:origin.compilerInput.outDir,files}} : {}),
      ...(origin.runtimeFootprint?{runtimeFootprintBaseline:origin.runtimeFootprint}:{}) });
    const input = await origin.owner.prepareCompilerEmissionInput(selectedInput); await current();
    assertAllocatedLocalRuntimeGenerationIdentity(allocation,key,input.outDir);
    await reproveLocalRuntimeNativeBaseline(baseline,origin.graph); await current();
    const compilerPolicy = resolveLocalRuntimeCompilerProcessPolicy(policy), budget = input.retainedOutputBudgetBytes;
    warm = createIsolatedLocalDevQueryOwner({ graph:origin.graph,input,selection,compilerPolicy,
      requestTimeoutMs:Math.min(60_000,compilerPolicy.timeoutMs),publicationPolicy:{ maximumPlacements:32,maximumOutputs:32,maximumOutputBytes:Math.min(budget,256*1024*1024),maximumStoredBytes:budget } });
    if (selection.rootModules) rootEditBaselines.add(baseline);
    const owner=warm,pending=new Set<Promise<unknown>>(),rootCandidates=new WeakMap<object,Awaited<ReturnType<typeof warm.requestPrepared>>>();let servingArtifactIds:readonly string[]|undefined; let closing: Promise<void> | undefined,retiring: Promise<void> | undefined,revision = 0;
    type RootColdDecision =
      | Readonly<{ kind: 'unchanged' }>
      | Readonly<{ kind: 'checkpoint-required'; reason: 'module' | 'source' | 'capacity' | 'capture' }>
      | Readonly<{ kind: 'checkpoint-required'; reason: 'artifact-set'; artifactSetDetail: LocalDevQueryArtifactSetCheckpoint }>;
    let rootColdDecision:RootColdDecision|undefined;
    let rootColdRetirement:Promise<void>|undefined;
    const handoffRootToCold=async(decision:RootColdDecision):Promise<RootColdDecision>=>{
      rootColdDecision??=decision;const selected=rootColdDecision;
      // The persistent writer holds the same compiler slot as ordinary cold
      // emission. Join ONLY that owned writer before allowing cold to queue.
      // Historical application/publication byte holds stay open until Ready or
      // joined close. A failed retirement is sticky and never returns a decision.
      rootColdRetirement ??= Promise.resolve().then(() => owner.retireCompiler()).catch(cause => { throw retirementFailure(cause); });
      await rootColdRetirement;return selected;
    };
    const run = <T>(use: () => Promise<T>): Promise<T> => {
      try { open(); if (pending.size) throw queryApiFailure('busy'); } catch (cause) { return Promise.reject(cause); }
      const work = Promise.resolve().then(async () => { await current(); const value = await use(); await current(); return value; });
      pending.add(work); void work.then(() => pending.delete(work),() => pending.delete(work)); return work;
    };
    const close = (): Promise<void> => {
      if (closing) return closing;
      phase = 'closing'; signal.removeEventListener('abort',onAbort);
      closing = (async () => {
        // Start fixed-host retirement FIRST so a blocked initialize/request can
        // settle, then join every accepted issuer/currentness read. Never release
        // the native historical hold if the compiler group join is uncertain.
        const retired = owner.close(); void retired.catch(() => {});
        await Promise.allSettled([...pending]);
        try { await retired; } catch (cause) { throw retirementFailure(cause); }
        releaseLocalRuntimeNativeBaseline(baseline); phase = 'closed';
      })(); return closing;
    };
    const retireCompiler = (): Promise<void> => {
      if (retiring) return retiring;
      if (closing) return closing;
      phase = 'retiring';
      // Writer-only: old application byte references and publication storage
      // stay open until their real users and API preparations have joined.
      retiring = owner.retireCompiler().catch(cause => { throw retirementFailure(cause); });
      void retiring.catch(() => {}); return retiring;
    };
    const onAbort = () => { void retireCompiler().catch(() => {}); };
    signal.addEventListener('abort',onAbort,{ once:true }); if (signal.aborted) onAbort();
    const lowerCandidate=async(candidate:Awaited<ReturnType<typeof owner.request>>)=>{
      // static-import-exception: deferred so the Local compiler process loads this stage only when it runs.
      const{prepareLocalDevQueryRuntimeArtifactSet}=await import('./local-dev-query-output-set.js');
      // static-import-exception: deferred so the Local compiler process loads this stage only when it runs.
      const{prepareLocalDevQueryNativeRuntime}=await import('./local-dev-query-native-runtime.js');
      await current();const artifacts=await observeCompilationPhase('query-artifact-projection',()=>prepareLocalDevQueryRuntimeArtifactSet(baseline,candidate,origin.graph,input));
      await current();return observeCompilationPhase('query-native-preparation',()=>prepareLocalDevQueryNativeRuntime(artifacts,preflightPolicy,signal));
    };
    return Object.freeze({
      initialize: () => run(async () => {
        if(rootColdDecision)throw queryApiFailure('closed');
        try { await owner.initialize(); }
        catch (cause) {
          // Revocation keeps its fixed outer failure. The owning caller can
          // still inspect the underlying local initialization exception.
          if (phase !== 'open') {
            const closed = queryApiFailure('closed', { cause });
            throw retainLocalRuntimeQueryCompilerInitializationRevocation(closed, owner.observation());
          }
          assertLocalRuntimeCompilerOwnerCurrent(signal, { cause });
          const failure = localRuntimeQueryCompilerInitializationError(owner.observation(), { cause });
          retainWarmQueryGenerationOnFailure(failure, input);
          throw failure;
        }
      }),retireCompiler,
      request(source:string){return run(async()=>{
        if(selection.rootModules)throw queryApiFailure('selection');
        // static-import-exception: deferred so the Local compiler process loads this stage only when it runs.
        const{localDevQueryBodyRequest}=await import('./local-dev-query-protocol.js');
        open();const candidate=await observeCompilationPhase('query-warm-exchange',()=>owner.request(localDevQueryBodyRequest(owner.session,++revision,source)));
        return lowerCandidate(candidate);
      });},
      /** No caller source/query/path: derive the first changed supported module
       * from this owner's actual fixed cold table. An eligibility refusal before
       * dispatch is a cold-path decision, never a caught proof/effect failure. */
      requestNext(build: LocalDevQueryBuildRunner){return run(async()=>{
        if(!selection.rootModules)throw queryApiFailure('selection');
        if(rootColdDecision)return handoffRootToCold(rootColdDecision);
        const prepared=await owner.prepareNextModule();await current();
        if(prepared.kind==='unchanged')return handoffRootToCold(Object.freeze({kind:'unchanged'}));
        if(prepared.kind==='checkpoint-required'){
          if(prepared.reason==='pending')return prepared;
          return handoffRootToCold(Object.freeze({kind:'checkpoint-required',reason:prepared.reason}));
        }
        const allowed = servingArtifactIds;
        const changesServingSet = allowed !== undefined && (prepared.artifactNodeIds.length !== allowed.length
          || prepared.artifactNodeIds.some(id => !allowed.includes(id)));
        const needsFullGeneration = origin.workloads.processes.some(process => process.artifact.role === 'reactive'
          && prepared.artifactNodeIds.includes(process.artifact.nodeId) && localDevQueryRequiresFullGeneration(process, input));
        if (changesServingSet || needsFullGeneration) {
          await owner.discardPrepared(prepared);
          return handoffRootToCold(Object.freeze({ kind: 'checkpoint-required', reason: 'artifact-set',
            artifactSetDetail: Object.freeze({ kind: changesServingSet ? 'serving-set' : 'private-input' }) }));
        }
        let dispatched = false;
        let candidate: Awaited<ReturnType<typeof owner.requestPrepared>>;
        try {
          candidate = await build(Object.freeze({
            compilerBinding: key, targets: owner.buildTargets(prepared).map(({ artifactNodeId, callbacks }) =>
              ({ id: artifactNodeId, inputs: callbacks.map(({ queryNodeId, digest }) => ({ id: queryNodeId, digest })) })),
          }), async () => {
            await current();
            dispatched = true;
            return observeCompilationPhase('query-warm-exchange', () => owner.requestPrepared(prepared));
          }, value => value.publication.placements.map(({ nodeId, placement, executionFiles, inputFingerprint }) => {
            const members = localQueryMemberFiles(origin.graph, nodeId, executionFiles);
            return { nodeId, reference: placement.reference, digest: placement.digest,
              ...(inputFingerprint ? { inputFingerprint } : {}),
              ...(members.length ? { members: Object.freeze(members) } : {}) };
          }));
        } catch (cause) {
          if (!dispatched) {
            try { await owner.discardPrepared(prepared); }
            catch (retirement) { throw new AggregateError([cause, retirement], 'Local query build preparation could not retire.', { cause }); }
          }
          throw cause;
        }
        let native: Awaited<ReturnType<typeof lowerCandidate>>;
        try {
          native = await lowerCandidate(candidate);
        } catch (cause) {
          const artifactSetDetail = localDevPrivateQueryRestartCheckpoint(cause);
          if (!artifactSetDetail) throw cause;
          return handoffRootToCold(Object.freeze({ kind: 'checkpoint-required', reason: 'artifact-set', artifactSetDetail }));
        }
        rootCandidates.set(native,candidate);
        return Object.freeze({kind:'root-query-native-candidate' as const,candidate:native,queryNodeId:prepared.queryNodeId,artifactNodeIds:prepared.artifactNodeIds}); // typecast: closed private metadata; nominal candidate is re-entered by the existing API bridge.
      });},
      adoptSourceAfterReady(value:unknown,assertCurrent:()=>Promise<void>){return run(async()=>{
        const candidate=value&&typeof value==='object'?rootCandidates.get(value):undefined;
        if(!selection.rootModules||!candidate||typeof assertCurrent!=='function')throw queryApiFailure('origin');
        if(rootColdDecision)throw queryApiFailure('closed');
        await owner.adoptSourceAfterReady(candidate,assertCurrent);await current();servingArtifactIds=Object.freeze([...candidate.parentBody.artifactNodeIds]);
      });},
      observation: () => Object.freeze({ ...owner.observation(),issuerState:phase,coldCheckpointRequired:rootColdDecision!==undefined }),close,
    });
  } catch (cause) {
    if (warm) { try { await warm.close(); } catch (closeCause) { throw retirementFailure(new AggregateError([cause, closeCause], 'Local query compiler setup and close failed')); } }
    releaseLocalRuntimeNativeBaseline(baseline); assertLocalRuntimeCompilerOwnerCurrent(signal); throw cause;
  }
}
