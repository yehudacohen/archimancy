import {createCompilerOwnedToolchain,releaseCompilerOwnedToolchain,reproveCompilerOwnedToolchain,retainCompilerOwnedToolchain,usesInstalledCompilerOwnedToolchain,type CompilerOwnedToolchainArtifact} from '../bundling/compiler-owned-toolchain-artifact.js';
import { pathToFileURL } from 'node:url';
import { recordLocalRuntimeRootReferenceObservation, type LocalRuntimeRootReferenceObservation } from './compilation-observation.js';
import type { ApplicationGraph } from '@archimancy/core';
import { lstat, readFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import { isIssuedLocalRuntimeWorkloadContributions, isIssuedLocalRuntimeWorkloadRebinding } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { type ApplicationLocalRuntimeWorkloadContract, type ApplicationRuntimeArtifact, applicationRuntimeArtifactId } from '@archimancy/deployment-contract';
import { createPrivateArtifactOutputPublisher } from '../bundling/artifact-output-publisher.js';
import { captureCompletedLocalRuntimeArtifactFiles } from './local-runtime-generation-inventory.js';
import { captureLocalRuntimeLaunchIdentity, captureLocalRuntimeQueryLaunchContext, relocateLocalRuntimeLaunchIdentity } from '../local-runtime-launch-identity.js';
import { createLocalRuntimeGenerationRetention, optionalLocalRuntimeGenerationRetention, snapshotLocalRuntimeGenerationRetentionPolicy, type LocalRuntimeGenerationRetentionPolicy, type LocalRuntimeRetainedGeneration } from './local-runtime-generation-retention.js';
import { type LocalRuntimeCompilerEmissionDescriptor, snapshotLocalRuntimeCompilerEmissionDescriptor } from './local-runtime-compiler-process.js';
import { bindRuntimeDiscoveryRootToOriginalInput, createRuntimeDiscoveryRootPreparation, currentRuntimeDiscoveryRootOwner } from './local-runtime-discovery-root.js';

interface CurrentnessPin { assertCurrent(): Promise<void>; assertRetainedFilesCurrent?(): Promise<void>; release(): void; }
const lifetimes = new WeakMap<object, () => void>();
const workloadPins = new WeakMap<object, readonly CurrentnessPin[]>();
const refreshPins = new WeakMap<object, CurrentnessPin>();
const retiredWorkloads = new WeakSet<object>();
const invalid = () => new Error('LOCAL_RUNTIME_OUTPUT_REUSE_UNISSUED');

/** @internal Optional host storage optimization. No application/HTTP/environment selector. */
export type LocalRuntimeOutputReusePolicy = 'eligible-http' | 'eligible-http-and-query';
export function resolveLocalRuntimeOutputReuse(value?: LocalRuntimeOutputReusePolicy): LocalRuntimeOutputReusePolicy | undefined {
  if (value !== undefined && value !== 'eligible-http' && value !== 'eligible-http-and-query') throw new Error('LOCAL_RUNTIME_OUTPUT_REUSE_POLICY_INVALID');
  return value;
}

export interface LocalRuntimeOutputReusePreparation {
  readonly artifacts: readonly ApplicationRuntimeArtifact[];
  readonly workingDirectories: readonly { readonly artifactId: string; readonly cwd: string }[];
  readonly launchIdentities: readonly Awaited<ReturnType<typeof captureLocalRuntimeLaunchIdentity>>[];
}

/** @internal A same-issuer historical byte hold, never permission to reissue a
 * retired workload, skip currentness or execute an old selected graph. */
export interface LocalRuntimeBaselineReference { readonly kind: 'retained-runtime-baseline-reference'; }

export type LocalRuntimeOutputReuseLifetime = Awaited<ReturnType<typeof createLocalRuntimeOutputReuseLifetime>>;

/** @internal Byte placement owned by one compiler issuer. Close only after its
 * application root and all issuer calls have joined; no eviction/adoption or
 * permission to execute is provided here. Unsupported closures keep clean paths. */
export async function createLocalRuntimeOutputReuseLifetime(root: string, suppliedPolicy: LocalRuntimeOutputReusePolicy | null = 'eligible-http',
  suppliedGenerationPolicy?: LocalRuntimeGenerationRetentionPolicy) {
  // Normal Local owns the same compiler toolchain and build memo without
  // opting into relocation or pinning of the serving launch closure.
  const policy = suppliedPolicy === null ? undefined : resolveLocalRuntimeOutputReuse(suppliedPolicy);
  const generationPolicy = suppliedGenerationPolicy === undefined ? undefined : snapshotLocalRuntimeGenerationRetentionPolicy(suppliedGenerationPolicy);
  if (generationPolicy && !policy) throw invalid();
  const publisher = policy ? await createPrivateArtifactOutputPublisher(root) : undefined;
  let toolchain: ReturnType<typeof createCompilerOwnedToolchain> | undefined, toolchainArtifact: CompilerOwnedToolchainArtifact | undefined, toolchainPreparation: Promise<boolean> | undefined;
  const held = new Set<CurrentnessPin>();
  const activeGenerationPins = new Map<LocalRuntimeRetainedGeneration, CurrentnessPin>();
  const releasePin = (pin: CurrentnessPin) => {
    pin.release(); held.delete(pin);
    for (const [generation, active] of activeGenerationPins) if (active === pin) activeGenerationPins.delete(generation);
  };
  const preparations = new WeakMap<object, readonly CurrentnessPin[]>();
  const generationPreparations = new WeakSet<object>();
  const generationSources = new WeakMap<object, {
    readonly workloads: ApplicationLocalRuntimeWorkloadContract; readonly artifacts: readonly ApplicationRuntimeArtifact[];
  }>();
  const pendingPreparations = new Map<object, readonly CurrentnessPin[]>();
  const boundRoots = new Map<object, readonly CurrentnessPin[]>();
  const completeRoots = new WeakSet<object>();
  interface BaselineHold { readonly workloads: ApplicationLocalRuntimeWorkloadContract; readonly pins: readonly CurrentnessPin[]; released: boolean; }
  const baselineOrigins = new WeakMap<LocalRuntimeBaselineReference, BaselineHold>();
  const baselineHolds = new Map<LocalRuntimeBaselineReference, BaselineHold>();
  const requiredPins = () => new Set([...boundRoots.values(), ...pendingPreparations.values(),
    ...[...baselineHolds.values()].map(record => record.pins)].flat());
  let servingRoot: object | undefined;
  let retiredRoots = 0, pinCapFallbacks = 0, candidateCapFallbacks = 0;
  let lastCleanFallback: LocalRuntimeRootReferenceObservation['lastCleanFallback'] = 'none';
  // Owner-local byte candidates only. Fresh lowering, private-input exclusion,
  // launch screening and both generation pins are re-proven on every selection.
  const originalPlacements = new Map<string, { readonly artifact: ApplicationRuntimeArtifact; readonly pin: CurrentnessPin; readonly generation?: LocalRuntimeRetainedGeneration }>();
  let phase: 'open' | 'closing' | 'closed' = 'open';
  let closing: Promise<void> | undefined;
  let serial: Promise<void> = Promise.resolve();
  const generations = generationPolicy && publisher ? createLocalRuntimeGenerationRetention(dirname(root), generationPolicy, async () => {
    if (phase !== 'open') throw invalid(); await publisher.assertStorageCurrent();
    if (phase !== 'open') throw invalid();
  }) : undefined;
  // One pending scratch allocation shares the EXISTING host retention count
  // and full per-generation byte reservation until this original issuer closes.
  // No allocation/warm eligibility exists where the original policy is absent.
  const discovery = generations && generationPolicy && publisher ? createRuntimeDiscoveryRootPreparation(
    dirname(root),generationPolicy.inventory,key => generations.allocate(key),async () => {
      if (phase !== 'open') throw invalid(); await publisher.assertStorageCurrent();
      if (phase !== 'open') throw invalid();
    }) : undefined;
  const rootObservation = (): LocalRuntimeRootReferenceObservation | undefined => generationPolicy ? Object.freeze({
    state: phase, boundRoots: boundRoots.size, pendingPreparations: pendingPreparations.size,
    servingRoots: servingRoot && phase !== 'closed' ? 1 : 0, retiredRoots,
    pinCapFallbacks, candidateCapFallbacks, lastCleanFallback,
  }) : undefined;
  const notifyRoots = () => { const observation = rootObservation(); if (observation) recordLocalRuntimeRootReferenceObservation(observation); };
  const cleanFallback = (reason: 'pin-capacity' | 'candidate-capacity') => {
    lastCleanFallback = reason;
    if (reason === 'pin-capacity') pinCapFallbacks = Math.min(Number.MAX_SAFE_INTEGER, pinCapFallbacks + 1);
    else candidateCapFallbacks = Math.min(Number.MAX_SAFE_INTEGER, candidateCapFallbacks + 1);
    notifyRoots();
  };
  const lifetime = Object.freeze({
    placementEnabled: publisher !== undefined,
    /** Private issuer preparation only; its owner keeps this writer until ALL
     * cold/warm compiler children and groups have actually joined. */
    prepareCompilerToolchain(): Promise<boolean> {
      if(phase!=='open')return Promise.reject(invalid());
      toolchainPreparation??=(async()=>{
        const selected=await usesInstalledCompilerOwnedToolchain();
        if(phase!=='open')throw invalid();
        if (!selected) return false;
        toolchain=createCompilerOwnedToolchain(dirname(root));
        toolchainArtifact=await toolchain.initialize();
        if(phase!=='open')throw invalid();
        return true;
      })();return toolchainPreparation;
    },
    /** @internal Current lease identity of the issuer-owned toolchain, used to
     * bind a verified compile-cache hit's compilerUnit digest to this session. */
    async compilerToolchainApiReference(): Promise<Readonly<{ apiURL: string; apiDigest: string; currentnessDigest: string }> | undefined> {
      if (phase !== 'open') throw invalid();
      const selected = await lifetime.prepareCompilerToolchain();
      if (phase !== 'open') throw invalid();
      if (!selected || !toolchainArtifact) return undefined;
      const use = retainCompilerOwnedToolchain(toolchainArtifact);
      try {
        const proof = await reproveCompilerOwnedToolchain(use);
        if (phase !== 'open') throw invalid();
        return Object.freeze({
          apiURL: pathToFileURL(proof.apiEntrypoint).href,
          apiDigest: proof.apiDigest,
          currentnessDigest: proof.currentnessDigest,
        });
      } finally {
        releaseCompilerOwnedToolchain(use);
      }
    },
    ...(generations ? { generations } : {}),
    /** Private original compiler input only. Copies/data cannot nominate a
     * different root/policy; input identity is bound before cold/warm dispatch. */
    prepareCompilerEmissionInput(value: LocalRuntimeCompilerEmissionDescriptor):
    Promise<LocalRuntimeCompilerEmissionDescriptor> {
      if (phase !== 'open') return Promise.reject(invalid());
      const captured = snapshotLocalRuntimeCompilerEmissionDescriptor(value);
      const job = serial.then(async () => {
        if (phase !== 'open') throw invalid();
        if (!discovery || (generationPolicy && (generationPolicy.inventory.maximumEntries === 0 || generationPolicy.inventory.maximumBytes === 0))) {
          if (captured.discoveryRoot !== undefined) throw invalid();
          return captured;
        }
        const owner = await optionalLocalRuntimeGenerationRetention(() => discovery.prepare());
        if (!owner) return captured;
        const descriptor = await currentRuntimeDiscoveryRootOwner(owner);
        if (phase !== 'open') throw invalid();
        if (captured.discoveryRoot !== undefined
          && JSON.stringify(captured.discoveryRoot) !== JSON.stringify(descriptor)) throw invalid();
        const result = snapshotLocalRuntimeCompilerEmissionDescriptor({ ...captured,discoveryRoot:descriptor });
        await bindRuntimeDiscoveryRootToOriginalInput(result,owner,result.outDir);
        if (phase !== 'open') throw invalid();
        return result;
      });
      serial = job.then(() => {},() => {}); return job;
    },

    /** Passive after close too; absence means no generation policy was supplied. */
    retentionObservation: () => generations?.observation(),
    /** Passive source-owner counts only; also projected into active compiler progress. */
    rootReferenceObservation: rootObservation,
    prepare(artifacts: readonly ApplicationRuntimeArtifact[], sourceWorkloads?: ApplicationLocalRuntimeWorkloadContract,
      sourceGraph?: ApplicationGraph, generation?: LocalRuntimeRetainedGeneration): Promise<LocalRuntimeOutputReusePreparation> {
      if (phase !== 'open' || !publisher) return Promise.reject(invalid());
      if (sourceWorkloads && !isIssuedLocalRuntimeWorkloadContributions(sourceWorkloads)) throw invalid();
      if (generation && (!generations || !sourceWorkloads)) throw invalid();
      const captured = structuredClone(artifacts);
      const queryContext = policy === 'eligible-http-and-query' && sourceGraph && sourceWorkloads
        ? captureLocalRuntimeQueryLaunchContext(sourceGraph, sourceWorkloads) : undefined;
      const privateInputArtifacts = new Set<string>();
      if (sourceWorkloads) for (const artifact of captured) {
        const id = applicationRuntimeArtifactId(artifact);
        const process = sourceWorkloads.processes.find(value => applicationRuntimeArtifactId(value.artifact) === id);
        if (!process || process.artifact.source !== artifact.source || process.artifact.digest !== artifact.digest) throw invalid();
        if (process.configuration?.some(value => value.delivery === 'privateFile') || process.privateCredentials?.length) privateInputArtifacts.add(id);
      }
      const job = serial.then(async () => {
        if (phase !== 'open') throw invalid();
        const placed: ApplicationRuntimeArtifact[] = [], directories: { artifactId: string; cwd: string }[] = [];
        const pins: CurrentnessPin[] = [];
        let generationPin: CurrentnessPin | undefined;
        const candidates = new Map<string, { readonly artifact: ApplicationRuntimeArtifact; readonly pin: CurrentnessPin; readonly generation?: LocalRuntimeRetainedGeneration }>();
        const reprovedPins = new Set<CurrentnessPin>();
        const retainedPins = new Set<CurrentnessPin>();
        const newCandidateKeys = new Set<string>();
        const identities: Awaited<ReturnType<typeof captureLocalRuntimeLaunchIdentity>>[] = [];
        const finish = (artifacts: readonly ApplicationRuntimeArtifact[], workingDirectories: readonly { artifactId: string; cwd: string }[],
          launchIdentities: readonly Awaited<ReturnType<typeof captureLocalRuntimeLaunchIdentity>>[]) => {
          if (phase !== 'open') throw invalid();
          const result = freeze({ artifacts, workingDirectories, launchIdentities });
          for (const [key, candidate] of candidates) originalPlacements.set(key, candidate);
          const references = Object.freeze([...new Set([...pins, ...retainedPins])]);
          preparations.set(result, references); if (generationPolicy) pendingPreparations.set(result, references);
          if (generation && pins.length) {
            if (!sourceWorkloads) throw invalid();
            generationPreparations.add(result);
            generationSources.set(result, { workloads: sourceWorkloads, artifacts: captured });
          }
          notifyRoots(); return result;
        };
        try {
          if (generation) {
            // Pin origin is checked by the same issuer component before reading
            // any token field. This is point-in-time byte reproof, not closure or a
            // grant to keep an old process. Unknown modules still take clean paths.
            if (!generations) throw invalid();
            const pin = await optionalLocalRuntimeGenerationRetention(() => generations.pin(generation));
            // Preserve the captured artifact order one-for-one; capacity fallback
            // supplies neither working-directory overrides nor comparison proofs.
            if (!pin) { cleanFallback('pin-capacity'); return finish(captured, [], captured.map(() => undefined)); }
            pins.push(pin); held.add(pin); activeGenerationPins.set(generation, pin); generationPin = pin;
            const inside = (path: string) => {
              const name = relative(generation.directory, path);
              return isAbsolute(path) && !isAbsolute(name) && name !== '..' && !name.startsWith('..' + sep);
            };
            for (const artifact of captured) {
              if (!inside(artifact.source) || artifact.container && (!inside(artifact.container.contextPath)
                || !inside(artifact.container.dockerfilePath))) throw new Error('LOCAL_RUNTIME_OUTPUT_REUSE_GENERATION_MISMATCH');
            }
          }
          for (const artifact of captured) {
            if (privateInputArtifacts.has(applicationRuntimeArtifactId(artifact))) { placed.push(artifact); identities.push(undefined); continue; }
            const proof = await captureLocalRuntimeLaunchIdentity(artifact,
              queryContext);
            const container = artifact.container;
            if (!proof || !container) { placed.push(artifact); identities.push(proof); continue; }
            await proof.assertCurrent();
            if (generation && generationPin && generationPolicy) {
              // Keep original paths only for closures already admitted by the
              // conservative launch guard. A strictly re-proven selected-file
              // identity can omit bookkeeping only after supported module/location
              // syntax is screened. Unknown imports/builtins still refuse.
              // Without selected-file evidence compare the complete context.
              // Full generation pin reproof is unchanged in both cases.
              const files = captureCompletedLocalRuntimeArtifactFiles(generation.inventory, container.contextPath);
              const footprint = proof.executionFilesDigest
                ? { kind: 'selected-files', digest: proof.executionFilesDigest }
                : { kind: 'complete-context', digest: files.digest };
              const key = JSON.stringify([applicationRuntimeArtifactId(artifact), proof.digest, footprint]);
              let previous = originalPlacements.get(key);
              // Bound the owner-local candidate index by an existing explicit
              // host entry limit too, even if many artifacts share one source.
              if (!previous && !newCandidateKeys.has(key)
                && originalPlacements.size + newCandidateKeys.size >= generationPolicy.inventory.maximumEntries) {
                cleanFallback('candidate-capacity');
                placed.push(artifact); identities.push(undefined); continue;
              }
              if (previous && !held.has(previous.pin)) {
                // A byte candidate is not a serving reference. Reacquire through
                // the same issuer and rehash before a retired candidate is used.
                if (!previous.generation || !generations) throw invalid();
                const oldGeneration = previous.generation;
                const alreadyHeld = activeGenerationPins.get(oldGeneration);
                const renewed = alreadyHeld ?? await optionalLocalRuntimeGenerationRetention(() => generations.pin(oldGeneration));
                if (!renewed) { cleanFallback('pin-capacity'); placed.push(artifact); identities.push(undefined); continue; }
                if (!alreadyHeld) { pins.push(renewed); held.add(renewed); activeGenerationPins.set(oldGeneration, renewed); }
                previous = { ...previous, pin: renewed };
              }
              if (previous) {
                if (!reprovedPins.has(previous.pin)) { await previous.pin.assertCurrent(); reprovedPins.add(previous.pin); }
                retainedPins.add(previous.pin);
              }
              const retained = previous?.artifact.container;
              const selected = previous && retained ? { ...artifact, source: previous.artifact.source,
                container: { ...container, contextPath: retained.contextPath, dockerfilePath: retained.dockerfilePath } } : artifact;
              const identity = previous ? await relocateLocalRuntimeLaunchIdentity(proof, selected) : proof;
              if (!identity) throw new Error('LOCAL_RUNTIME_OUTPUT_REUSE_SOURCE_INVALID');
              placed.push(selected); identities.push(identity);
              directories.push({ artifactId: applicationRuntimeArtifactId(artifact), cwd: previous && retained ? retained.contextPath : container.contextPath });
              candidates.set(key, previous ?? { artifact: selected, pin: generationPin, generation });
              if (!previous) newCandidateKeys.add(key);
              continue;
            }
            const paths = container.executionFiles?.apiVersion === 'archimancy.runtimeExecutionFiles/v2alpha1'
              ? container.executionFiles.files.map(file => join(container.contextPath, file.path))
              : [artifact.source, container.dockerfilePath, join(container.contextPath, '.dockerignore')];
            const outputs = [];
            for (const path of paths) {
              const metadata = await lstat(path);
              if (!metadata.isFile() || metadata.isSymbolicLink()) throw new Error('LOCAL_RUNTIME_OUTPUT_REUSE_SOURCE_INVALID');
              outputs.push({ path, mode: metadata.mode & 0o777, contents: await readFile(path) });
            }
            await proof.assertCurrent();
            let placement: Awaited<ReturnType<typeof publisher.publish>>;
            try { placement = await publisher.publish(container.contextPath, artifact.source, outputs); }
            catch (cause) {
              if (cause instanceof Error && cause.message === 'ARTIFACT_OUTPUT_PUBLICATION_BUDGET_EXCEEDED') { placed.push(artifact); identities.push(proof.family === 'query-gateway' ? undefined : proof); continue; }
              throw cause;
            }
            const pin = await publisher.pin(placement); pins.push(pin); held.add(pin);
            await pin.assertCurrent();
            const relocated = { ...artifact, source: placement.entrypoint, container: { ...container,
              contextPath: placement.directory, dockerfilePath: join(placement.directory, relative(container.contextPath, container.dockerfilePath)) } };
            const identity = await relocateLocalRuntimeLaunchIdentity(proof, relocated);
            if (!identity) throw new Error('LOCAL_RUNTIME_OUTPUT_REUSE_SOURCE_INVALID');
            placed.push(relocated); identities.push(identity);
            directories.push({ artifactId: applicationRuntimeArtifactId(artifact), cwd: placement.directory });
          }
          return finish(placed, directories, identities);
        } catch (cause) {
          for (const pin of pins) releasePin(pin);
          throw cause;
        }
      });
      serial = job.then(() => {}, () => {}); return job;
    },
    bind(workloads: ApplicationLocalRuntimeWorkloadContract, preparation: {
      readonly artifacts: readonly ApplicationRuntimeArtifact[];
      readonly workingDirectories: readonly { readonly artifactId: string; readonly cwd: string }[];
    }, finalWorkingDirectories = preparation.workingDirectories) {
      if (phase !== 'open' || !isIssuedLocalRuntimeWorkloadContributions(workloads)) throw invalid();
      const pins = preparations.get(preparation); if (!pins) throw invalid();
      if (generationPreparations.has(preparation)) {
        const source = generationSources.get(preparation);
        // Match complete producer-owned relowering, including synthesized
        // authority processes and credential augmentation. Neither a copied
        // root nor an arbitrary added process can satisfy this private origin.
        if (!source || !isIssuedLocalRuntimeWorkloadRebinding({
          source: source.workloads, rebound: workloads, sourceArtifacts: source.artifacts,
          artifacts: preparation.artifacts, artifactWorkingDirectories: finalWorkingDirectories,
        })) throw invalid();
      }
      for (const directory of preparation.workingDirectories) {
        const artifact = preparation.artifacts.find(value => applicationRuntimeArtifactId(value) === directory.artifactId);
        const process = workloads.processes.find(value => applicationRuntimeArtifactId(value.artifact) === directory.artifactId);
        if (!artifact || !process || process.configuration?.some(value => value.delivery === 'privateFile') || process.privateCredentials?.length
          || process.artifact.source !== artifact.source || process.artifact.digest !== artifact.digest
          || process.props.cwd !== directory.cwd || process.props.sourceArtifact?.path !== artifact.source
          || process.props.sourceArtifact.digest !== artifact.digest || process.props.args[0] !== artifact.source) throw invalid();
      }
      workloadPins.set(workloads, pins);
      if (generationPreparations.has(preparation)) completeRoots.add(workloads); else completeRoots.delete(workloads);
      if (generationPolicy) { boundRoots.set(workloads, pins); pendingPreparations.delete(preparation); notifyRoots(); }
    },
    /** Private warm-bridge byte hold on a root with a completed-generation
     * preparation. `serving` (the default) requires the exact currently serving
     * root. `bound` also accepts an issued root that is bound and not yet retired,
     * before its Ready: the hold keeps bytes only and grants no serving, claim or
     * effect authority. Capacity is bounded by the existing host pin policy; no
     * clean/partial root becomes complete. */
    captureBaselineReference(workloads: ApplicationLocalRuntimeWorkloadContract,
      root: 'serving' | 'bound' = 'serving'): Promise<LocalRuntimeBaselineReference> {
      const admitted = () => servingRoot === workloads || (root === 'bound' && !retiredWorkloads.has(workloads) && boundRoots.has(workloads));
      if (phase !== 'open' || !generationPolicy || (root !== 'serving' && root !== 'bound') || !admitted()
        || !completeRoots.has(workloads) || !boundRoots.has(workloads)
        || !isIssuedLocalRuntimeWorkloadContributions(workloads)) return Promise.reject(invalid());
      const job = serial.then(async () => {
        if (phase !== 'open' || !admitted() || !completeRoots.has(workloads)) throw invalid();
        if (baselineHolds.size >= generationPolicy.maximumPins) throw new Error('LOCAL_RUNTIME_OUTPUT_REUSE_REFERENCE_BUDGET_EXCEEDED');
        const pins = boundRoots.get(workloads); if (!pins?.length) throw invalid();
        for (const pin of pins) await pin.assertCurrent();
        if (phase !== 'open' || !admitted()) throw invalid();
        const reference: LocalRuntimeBaselineReference = Object.freeze({ kind: 'retained-runtime-baseline-reference' });
        const record: BaselineHold = { workloads, pins, released: false };
        baselineOrigins.set(reference, record); baselineHolds.set(reference, record); return reference;
      });
      serial = job.then(() => {}, () => {}); return job;
    },
    /** Historical complete bytes may remain pinned after normal Ready retirement.
     * This does not re-enable assertLocalRuntimeOutputReuseCurrent(oldRoot). */
    reproveBaselineReference(reference: LocalRuntimeBaselineReference): Promise<ApplicationLocalRuntimeWorkloadContract> {
      const record = baselineOrigins.get(reference);
      if (phase !== 'open' || !record || record.released) return Promise.reject(invalid());
      const job = serial.then(async () => {
        if (phase !== 'open' || record.released) throw invalid();
        for (const pin of record.pins) await (pin.assertRetainedFilesCurrent?.() ?? pin.assertCurrent());
        if (phase !== 'open' || record.released) throw invalid();
        return record.workloads;
      });
      serial = job.then(() => {}, () => {}); return job;
    },
    /** Carry the already admitted, pinned baseline without re-reading its files. */
    heldBaselineWorkloads(reference: LocalRuntimeBaselineReference): ApplicationLocalRuntimeWorkloadContract {
      const record = baselineOrigins.get(reference);
      if (phase !== 'open' || !record || record.released || !baselineHolds.has(reference)) throw invalid();
      return record.workloads;
    },
    releaseBaselineReference(reference: LocalRuntimeBaselineReference): void {
      const record = baselineOrigins.get(reference); if (!record) throw invalid();
      if (record.released) return;
      record.released = true; baselineHolds.delete(reference);
      const required = requiredPins();
      for (const pin of record.pins) if (!required.has(pin)) releasePin(pin);
    },
    /** Private host capacity diagnostic; no paths, graph data or effect grant. */
    baselineReferenceObservation() { return Object.freeze({ state: phase, activeReferences: baselineHolds.size,
      maximumReferences: generationPolicy?.maximumPins ?? 0 }); },
    /** @internal Fresh compiler lowering after optional retention exhausted its
     * quota. This records no alternate paths, comparison identity or byte grant.
     * The owning Ready boundary can then retire the replaced retained root. */
    bindCleanRoot(workloads: ApplicationLocalRuntimeWorkloadContract): void {
      if (phase !== 'open' || !isIssuedLocalRuntimeWorkloadContributions(workloads)
        || workloadPins.has(workloads) || retiredWorkloads.has(workloads)) throw invalid();
      if (generationPolicy) { const pins = Object.freeze([]); workloadPins.set(workloads, pins); boundRoots.set(workloads, pins); notifyRoots(); }
    },
    /** A partial emission uses the exact previous declarations for unchanged
     * processes and keeps the generations their executable inputs reference. */
    bindArtifactRefresh(previous: ApplicationLocalRuntimeWorkloadContract, next: ApplicationLocalRuntimeWorkloadContract,
      generation: LocalRuntimeRetainedGeneration, retainedFiles: readonly string[]): Promise<void> {
      const current = () => phase === 'open' && servingRoot === previous && completeRoots.has(previous)
        && isIssuedLocalRuntimeWorkloadContributions(next) && !boundRoots.has(next);
      if (!generations || !current()) return Promise.reject(invalid());
      const storage = generations;
      const job = serial.then(async () => {
        const previousPins = boundRoots.get(previous);
        if (!current() || !previousPins) throw invalid();
        const named = new Set<CurrentnessPin>(), retained = new Set<CurrentnessPin>();
        for (const [root, pin] of activeGenerationPins) {
          if (!previousPins.includes(pin)) continue;
          named.add(pin);
          if (retainedFiles.some(path => {
            const member = relative(root.directory, path);
            return !isAbsolute(member) && member !== '..' && !member.startsWith(`..${sep}`);
          })) retained.add(pin);
        }
        for (const pin of previousPins) if (!named.has(pin)) retained.add(pin);
        const pin = await storage.pin(generation);
        try {
          if (!current()) throw invalid();
          await pin.assertCurrent();
          if (!current()) throw invalid();
          held.add(pin); activeGenerationPins.set(generation, pin);
          const pins = Object.freeze([...retained, pin]);
          boundRoots.set(next, pins); workloadPins.set(next, pins);
          refreshPins.set(next, pin); completeRoots.add(next);
          notifyRoots();
        } catch (cause) { pin.release(); throw cause; }
      });
      serial = job.then(() => {}, () => {});
      return job;
    },
    /** @internal The source-owned issuer calls this only after the full owning
     * apply joined and Ready committed under the current claim. No caller flag,
     * timeout, diagnostic state or candidate equality supplies that boundary.
     * Failed/uncertain prepared roots retain references until owner close. */
    commitServingRoot(workloads: ApplicationLocalRuntimeWorkloadContract, assertCurrent: () => Promise<void>): Promise<void> {
      if (phase !== 'open' || !isIssuedLocalRuntimeWorkloadContributions(workloads)
        || retiredWorkloads.has(workloads) || !boundRoots.has(workloads)) return Promise.reject(invalid());
      const job = serial.then(async () => {
        if (phase !== 'open' || retiredWorkloads.has(workloads)) throw invalid();
        if (!generationPolicy || servingRoot === workloads) return;
        const pins = boundRoots.get(workloads); if (!pins) throw invalid();
        await assertCurrent();
        const refresh = refreshPins.get(workloads);
        for (const pin of refresh ? [refresh] : pins) await pin.assertCurrent();
        await assertCurrent();
        if (phase !== 'open') throw invalid();
        const previous = servingRoot, previousPins = previous ? boundRoots.get(previous) : undefined;
        servingRoot = workloads;
        if (previous) {
          boundRoots.delete(previous); retiredWorkloads.add(previous);
          retiredRoots = Math.min(Number.MAX_SAFE_INTEGER, retiredRoots + 1);
        }
        const required = requiredPins();
        for (const pin of previousPins ?? []) if (!required.has(pin)) releasePin(pin);
        notifyRoots();
      });
      serial = job.then(() => {}, () => {}); return job;
    },
    close() {
      if (closing) return closing;
      phase = 'closing'; notifyRoots();
      closing = serial.then(async () => {
        // Keep every pin until an in-flight preparation/retirement decision
        // settles. New storage calls already refuse through owner currentness.
        await toolchainPreparation?.catch(()=>{});
        await discovery?.close();
        await generations?.close();
        for (const record of baselineHolds.values()) record.released = true; baselineHolds.clear();
        for (const pin of held) pin.release(); held.clear(); originalPlacements.clear(); boundRoots.clear(); pendingPreparations.clear(); activeGenerationPins.clear(); servingRoot = undefined;
        await publisher?.close(); await toolchain?.close(); phase = 'closed'; notifyRoots();
      });
      return closing;
    },
  });
  lifetimes.set(lifetime, () => { if (phase !== 'open') throw invalid(); }); return lifetime;
}

/** @internal Captured issuer origin only; cached output carries no execution grant. */
export function assertLocalRuntimeOutputReuseLifetime(value: LocalRuntimeOutputReuseLifetime): void {
  const current = lifetimes.get(value); if (!current) throw invalid(); current();
}

/** @internal Re-prove every retained published byte before compiler reissue. */
export async function assertLocalRuntimeOutputReuseCurrent(workloads: ApplicationLocalRuntimeWorkloadContract): Promise<void> {
  if (retiredWorkloads.has(workloads)) throw invalid();
  const refresh = refreshPins.get(workloads);
  for (const pin of refresh ? [refresh] : workloadPins.get(workloads) ?? []) await pin.assertCurrent();
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value); }
  return value;
}
