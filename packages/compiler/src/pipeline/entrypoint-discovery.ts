// typecast-file-boundary: compiler-discovered module exports and serialized composition metadata are discriminator-checked before typed planning.
import { createHash } from 'node:crypto';
import { mkdtemp, readFile, realpath } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { inspect } from 'node:util';
import type { Diagnostic, OperatorDefinition, Result } from '@archimancy/core';
import { build, withCompilerBuildPurpose } from '../bundling/observed-esbuild.js';
import { observeCompilationPhase } from './compilation-observation.js';
import { createDiscoveryScratchDirectory, deferTemporaryDirectoryCleanup, removeDiscoveryScratch, discoveryTemporaryRoot, discoveryTemporaryRootOverride } from './entrypoint-discovery-cleanup.js';
import { currentOriginalRuntimeDiscoveryDirectory, currentOriginalRuntimeDiscoveryWriter } from './local-runtime-discovery-scope.js';
import {
  exportedApplicationActorId,
  exportedApplicationAgentName,
  exportedApplicationDurable,
  exportedApplicationLakehousePublication,
  exportedApplicationModelName,
  exportedApplicationObjectStoreName,
  exportedApplicationOperationId,
  exportedApplicationFeed,
  exportedApplicationSchedule,
  exportedApplicationSignalId,
  firstDuplicate,
  isExportedOperator,
  isExportedTypeKroComposition,
} from './entrypoint-export-inspection.js';
import { compilerDiscoveryBuildOptions } from './entrypoint-discovery-build.js';
import { applicationDiscoveryInputWitness } from './application-discovery-inputs.js';
import { recordColdLocalDevRuntimeFootprint, verifyWarmLocalDevRuntimeLoads } from './local-dev-runtime-footprint.js';
import { localDevRuntimeFootprintScope } from './local-dev-runtime-footprint-scope.js';
import { failLocalRuntimeSourceReproof } from './local-runtime-source-reproof.js';
import { type CompilerDiscoveryFailureStage, recordCompilerDiscoveryResultFailure } from './compiler-discovery-failure.js';
import { type EntrypointExports, type EntrypointApplicationOperationExport, type EntrypointApplicationModelExport, type EntrypointApplicationSignalExport, type EntrypointApplicationAgentExport, type EntrypointApplicationObjectStoreExport, type EntrypointApplicationDurableExport, type EntrypointApplicationScheduleExport, type EntrypointApplicationLakehousePublicationExport, type EntrypointApplicationActorExport, type TypeKroCompositionExport } from './entrypoint-contracts.js';
import { ownedDiscoverySnapshot, collectDiscoveryInputDirectories, captureDiscoverySourceWitness, bundleEntrypointDiscovery } from './discovery-source-witness.js';


export {
  applicationCallbackModuleIsInstrumentable,
  applicationCallbackModuleOwnsDependencies,
  applicationPackageOwnsModule,
  instrumentApplicationCallbackRegistrations,
} from './entrypoint-handler-instrumentation.js';

export async function discoverExportedOperators(entrypoint: string): Promise<Result<{ readonly operators: readonly OperatorDefinition[] }>> {
  const discovered = await discoverEntrypointExports(entrypoint);
  return discovered.ok ? { ok: true, value: { operators: discovered.value.operators } } : discovered;
}

export async function discoverEntrypointExports(entrypoint: string): Promise<Result<EntrypointExports>> {
  const snapshot = ownedDiscoverySnapshot.getStore();
  if (!snapshot || snapshot.closed) return discoverEntrypointExportsOwned(entrypoint);
  if (snapshot.entrypoint !== entrypoint) failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_DISCOVERY_ENTRYPOINT_MISMATCH');
  snapshot.result ??= discoverEntrypointExportsOwned(entrypoint);
  const result = await snapshot.result;
  if (snapshot.bundleMismatch || (result.ok && result.value.sourceBundleDigest !== snapshot.digest)) failLocalRuntimeSourceReproof('LOCAL_RUNTIME_SOURCE_REPROOF_DISCOVERY_BUNDLE_MISMATCH');
  return result;
}
async function discoverEntrypointExportsOwned(entrypoint: string): Promise<Result<EntrypointExports>> {
  let bundleRoot: string | undefined;
  let issuerOwnedDiscovery = false;
  let footprintBundle = false;
  let failureStage: CompilerDiscoveryFailureStage = 'entrypoint-setup';
  try {
    const runtimeScope=localDevRuntimeFootprintScope();
    const workingDirectory = process.cwd();
    const writer = await currentOriginalRuntimeDiscoveryWriter();
    const bundleStartedNs = BigInt(Date.now()) * 1_000_000n;
    let discoveryBundle: string;
    let bundle: Awaited<ReturnType<typeof bundleEntrypointDiscovery>>;
    if (writer) {
      const root = await currentOriginalRuntimeDiscoveryDirectory();
      if (!runtimeScope || root === undefined || !runtimeScope.roots.includes(root)) {
        throw new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_CHECKPOINT_REQUIRED check=root');
      }
      // The fixed child has the genuine reader and bound original quota.
      // SDK output is memory-only; only the writer performs exclusive IO.
      failureStage = 'entrypoint-bundle';
      const emitted = await writer.build(file => withCompilerBuildPurpose('discovery',
        () => build({ ...compilerDiscoveryBuildOptions(entrypoint,file), write:false, metafile:true })));
      bundleRoot = emitted.directory; discoveryBundle = emitted.file;
      bundle = emitted.result; issuerOwnedDiscovery = true;
    } else {
      if (runtimeScope && discoveryTemporaryRootOverride() === undefined) {
        // Keep the generated discovery file under the ALREADY selected source
        // root. Inheriting cwd can place it beside that root and make the real
        // load witness correctly refuse it. No root is added or widened here.
        const sourceDirectory = await realpath(dirname(entrypoint));
        if (!runtimeScope.roots.includes(sourceDirectory)) throw new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_CHECKPOINT_REQUIRED check=root');
        bundleRoot = await mkdtemp(join(sourceDirectory, '.archimancy-tmp-discovery-'));
        footprintBundle = true;
      } else {
        const temporaryRoot = discoveryTemporaryRoot();
        bundleRoot = await createDiscoveryScratchDirectory(temporaryRoot, 'discovery-');
      }
      discoveryBundle = join(bundleRoot, 'entrypoint.mjs');
      failureStage = 'entrypoint-bundle';
      bundle = await withCompilerBuildPurpose('discovery',()=>bundleEntrypointDiscovery(entrypoint,discoveryBundle,!!runtimeScope || !!applicationDiscoveryInputWitness() || !!ownedDiscoverySnapshot.getStore()));
    }
    await applicationDiscoveryInputWitness()?.captureBundleInputs(bundle.metafile, workingDirectory);
    failureStage = 'entrypoint-digest';
    const sourceBundleDigest = `sha256:${createHash('sha256').update(await readFile(discoveryBundle)).digest('hex')}`;
    const owner = ownedDiscoverySnapshot.getStore();
    if(owner?.closed)throw new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_CHECKPOINT_REQUIRED check=closed');
    // The owning child already knows the parent-bound expected bytes. Refuse
    // before module initialization, not after paying for/evaluating another
    // graph. Keep the closed mismatch outside this helper's diagnostic catch.
    if (owner?.entrypoint === entrypoint) {
      owner.digest ??= sourceBundleDigest;
      if (sourceBundleDigest !== owner.digest) {
        owner.bundleMismatch = true;
        return error('BUNDLE_INVALID', 'LOCAL_RUNTIME_SOURCE_REPROOF_DISCOVERY_BUNDLE_MISMATCH');
      }
    }

    if (issuerOwnedDiscovery && await currentOriginalRuntimeDiscoveryDirectory() === undefined) throw new Error('LOCAL_RUNTIME_DISCOVERY_ROOT_UNISSUED');
    const discoverySpecifier = `${pathToFileURL(discoveryBundle).href}?archimancy=${Date.now()}`;
    const discoveryEntrypointKey = Symbol.for('archimancy.discovery.entrypoint');
    const previousDiscoveryEntrypoint = Reflect.get(globalThis, discoveryEntrypointKey);
    Reflect.set(globalThis, discoveryEntrypointKey, entrypoint);
    let imported: Record<string, unknown>;
    failureStage = 'entrypoint-evaluation';
    try {
      // static-import-exception: compiler discovery loads a generated local ESM bundle and narrows every exported value structurally. typecast: import() exposes unknown exports which the following structural filters validate.
      imported = (await observeCompilationPhase('discovery-evaluation', () => import(/* @vite-ignore */ discoverySpecifier))) as Record<string, unknown>;
    } finally {
      if (previousDiscoveryEntrypoint === undefined) Reflect.deleteProperty(globalThis, discoveryEntrypointKey);
      else Reflect.set(globalThis, discoveryEntrypointKey, previousDiscoveryEntrypoint);
    }
    failureStage = 'entrypoint-footprint';
    if(runtimeScope?.mode==='cold')await recordColdLocalDevRuntimeFootprint(discoveryBundle,sourceBundleDigest,Object.values(bundle.metafile?.outputs??{}).flatMap(row=>row.imports));
    else if(runtimeScope?.mode==='warm')await verifyWarmLocalDevRuntimeLoads(discoveryBundle,sourceBundleDigest);
    if (issuerOwnedDiscovery && await currentOriginalRuntimeDiscoveryDirectory() === undefined) throw new Error('LOCAL_RUNTIME_DISCOVERY_ROOT_UNISSUED');
    failureStage = 'entrypoint-exports';
    const operators: OperatorDefinition[] = [];
    const typeKroCompositions: TypeKroCompositionExport[] = [];
    const applicationOperations: EntrypointApplicationOperationExport[] = [];
    const applicationModels: EntrypointApplicationModelExport[] = [];
    const applicationSignals: EntrypointApplicationSignalExport[] = [];
    const applicationAgents: EntrypointApplicationAgentExport[] = [];
    const applicationObjectStores: EntrypointApplicationObjectStoreExport[] = [];
    const applicationDurables: EntrypointApplicationDurableExport[] = [];
    const applicationSchedules: EntrypointApplicationScheduleExport[] = [];
    const rawFeeds: { readonly name: string; readonly graphNode: NonNullable<ReturnType<typeof exportedApplicationFeed>> }[] = [];
    const applicationLakehousePublications: EntrypointApplicationLakehousePublicationExport[] = [];
    const applicationActors: EntrypointApplicationActorExport[] = [];
    for (const [name, value] of Object.entries(imported)) {
      if (isExportedOperator(value)) operators.push(value.definition);
      if (isExportedTypeKroComposition(value)) typeKroCompositions.push(Object.assign(value, { name }));
      const operationId = exportedApplicationOperationId(value);
      if (operationId) applicationOperations.push({ name, operationId });
      const modelName = exportedApplicationModelName(value);
      if (modelName) applicationModels.push({ name, modelName });
      const signalId = exportedApplicationSignalId(value);
      if (signalId) applicationSignals.push({ name, signalId });
      const agentName = exportedApplicationAgentName(value);
      if (agentName) applicationAgents.push({ name, agentName });
      const objectStoreName = exportedApplicationObjectStoreName(value);
      if (objectStoreName) applicationObjectStores.push({ name, objectStoreName });
      const durable = exportedApplicationDurable(value);
      if (durable) applicationDurables.push({ name, ...durable });
      const schedule = exportedApplicationSchedule(value);
      if (schedule) applicationSchedules.push({ name, ...schedule });
      const feedGraphNode = exportedApplicationFeed(value);
      if (feedGraphNode) rawFeeds.push({ name, graphNode: feedGraphNode });
      const publicationGraphNode = exportedApplicationLakehousePublication(value);
      if (publicationGraphNode) applicationLakehousePublications.push({ name, graphNode: publicationGraphNode });
      const actorId = exportedApplicationActorId(value);
      if (actorId) applicationActors.push({ name, actorId });
    }
    const duplicate = firstDuplicate(operators.map((operator) => operator.name));
    if (duplicate) return recordCompilerDiscoveryResultFailure(error('BUNDLE_INVALID', `Entrypoint exports multiple operators named ${duplicate}.`), failureStage);
    const byName = (left: { readonly name: string }, right: { readonly name: string }) => left.name.localeCompare(right.name);
    applicationOperations.sort(byName);
    applicationModels.sort(byName);
    applicationSignals.sort(byName);
    applicationAgents.sort(byName);
    applicationObjectStores.sort(byName);
    applicationDurables.sort(byName);
    applicationSchedules.sort(byName);
    rawFeeds.sort(byName);
    // One feed handle exported under several names is one feed; two different feeds may not share an id.
    const applicationFeeds = [...new Map(rawFeeds.map(entry => [entry.graphNode, entry] as const)).values()];
    const duplicateFeed = firstDuplicate(applicationFeeds.map(({ graphNode }) => graphNode.id));
    if (duplicateFeed) throw new Error(`Two different feeds export the id ${duplicateFeed}.`);
    applicationLakehousePublications.sort(byName);
    applicationActors.sort(byName);
    if (owner && !owner.closed && owner.entrypoint === entrypoint
      && owner.digest === sourceBundleDigest && process.cwd() === workingDirectory) {
      const inputDirectories = collectDiscoveryInputDirectories(bundle.metafile, workingDirectory);
      if (inputDirectories) {
        owner.inputDirectories = inputDirectories;
        owner.workingDirectory = workingDirectory;
      }
      const sourceWitness = await captureDiscoverySourceWitness(bundle.metafile, workingDirectory, entrypoint, bundleStartedNs);
      if (sourceWitness) owner.sourceWitness = sourceWitness;
    }
    return {
      ok: true,
      value: {
        sourceBundleDigest,
        operators,
        typeKroCompositions,
        applicationOperations,
        applicationModels,
        applicationSignals,
        applicationAgents,
        applicationObjectStores,
        applicationDurables,
        applicationSchedules,
        applicationFeeds,
        applicationLakehousePublications,
        applicationActors,
      },
    };
  } catch (cause) {
    return recordCompilerDiscoveryResultFailure(
      error('BUNDLE_INVALID', cause instanceof Error ? cause.message : `Failed to discover exported entrypoint exports: ${inspect(cause)}`), failureStage, cause);
  } finally {
    // Original cold bytes remain for the warm footprint; no deletion/cleanup.
    // The footprint capture reads these bytes after discovery returns, so that
    // placement is flushed by its owning process; every other run removes its own.
    if (bundleRoot && !issuerOwnedDiscovery) {
      if (footprintBundle) deferTemporaryDirectoryCleanup(bundleRoot);
      else await removeDiscoveryScratch(bundleRoot);
    }
  }
}

function error<T = never>(code: Diagnostic['code'], message: string): Result<T> {
  return { ok: false, error: { code, message, severity: 'error', context: {}, recovery: { summary: message } } };
}
export { type EntrypointExports, type EntrypointApplicationOperationExport, type EntrypointApplicationModelExport, type EntrypointApplicationSignalExport, type EntrypointApplicationAgentExport, type EntrypointApplicationObjectStoreExport, type EntrypointApplicationDurableExport, type EntrypointApplicationScheduleExport, type EntrypointApplicationLakehousePublicationExport, type EntrypointApplicationActorExport, type TypeKroCompositionExport } from './entrypoint-contracts.js';
export { rememberOwnedDiscoveryMaterialization, currentOwnedDiscoveryMaterialization, currentOwnedDiscoveryInputDirectories, withOwnedCompilerDiscoverySnapshot, assertPreparedCompilerDiscoveryCurrent, assertOwnedCompilerDiscoverySourceCurrent } from './discovery-source-witness.js';
