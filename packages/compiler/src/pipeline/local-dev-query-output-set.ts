import { dirname, isAbsolute, relative, sep } from 'node:path';
import type { ApplicationGraph } from '@archimancy/core';
import { localQueryMemberFiles, localQueryWorkerCompatibility } from '../application-reactive/local-query-members.js';
import { compileLocalRuntimeWorkloadContributions, rebindLocalRuntimeWorkloadArtifacts } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { type ApplicationRuntimeArtifact, applicationRuntimeArtifactId } from '@archimancy/deployment-contract';
import { applicationQueryEmissionGateways } from '../application-query-gateways.js';
import { bindLocalRuntimeLaunchIdentities, captureLocalRuntimeLaunchIdentity, captureLocalRuntimeQueryLaunchContext, hasNativeQueryPrivateProviderFileModule, type LocalRuntimeQueryLaunchLocationRefusal } from '../local-runtime-launch-identity.js';
import { verifyRetainedRootQueryExecutionFiles } from './local-runtime-shared-query-layout.js';
import { observeCompilationPhase, observeCompilationSync } from './compilation-observation.js';
import { isLocalRuntimeRootEditBaseline, reproveLocalRuntimeNativeBaseline, reproveLocalRuntimeNativeBaselineLowering } from './local-application-runtime.js';
import { deriveLocalDevQueryArtifactMetadata } from './local-dev-query-artifact-metadata.js';
import { captureLocalDevQueryPublicationBytes, type LocalDevQueryProcessCandidate, type LocalDevQueryPublicationByteReference, localDevQueryProcessMemberCallback, previousLocalDevQueryServingArtifacts, releaseLocalDevQueryPublicationBytes, reproveLocalDevQueryProcessCandidate, reproveLocalDevQueryPublicationBytes } from './local-dev-query-process-owner.js';
import { localDevRuntimeReplacementCheck } from './local-dev-runtime-replacement.js';
import { localDevWarmRequestProof } from './local-dev-warm-request.js';
import { type LocalRuntimeCompilerEmissionDescriptor, localRuntimeCompilerWarmEnvelopeMatches, snapshotLocalRuntimeCompilerEmissionDescriptor } from './local-runtime-compiler-process.js';
import { digestLocalRuntimeValue as digestApplicationDeploymentValue } from './local-runtime-value-digest.js';

type Replacement = LocalDevQueryProcessCandidate['publication']['placements'][number];
type LocalDevQueryByteOutputMember = Readonly<{
  /** Exact native baseline metadata, including every unmodified artifact. For a
   * changed member this is a TEMPLATE, not a ready-to-launch replacement. */
  baselineArtifact: ApplicationRuntimeArtifact;
} & ({ kind: 'unchanged' } | { kind: 'changed'; publication: Replacement; servingDigest: string })>;
interface OutputRecord {
  readonly baseline: unknown; readonly candidate: unknown; readonly graph: ApplicationGraph;
  readonly input: LocalRuntimeCompilerEmissionDescriptor; readonly members: readonly LocalDevQueryByteOutputMember[];
}
const fail = (check: 'origin' | 'envelope' | 'placement' | 'membership' | 'private-input' | 'entrypoint' | 'released' | 'busy'): never => {
  throw new Error(`LOCAL_DEV_QUERY_OUTPUT_SET_CHECKPOINT_REQUIRED check=${check}`);
};
const within = (root: string, path: string) => { const name = relative(root, path); return !isAbsolute(name) && name !== '..' && !name.startsWith(`..${sep}`); };
const overlaps = (a: string, b: string) => within(a, b) || within(b, a);

type BaselineProof = Awaited<ReturnType<typeof reproveLocalRuntimeNativeBaseline>>;

/** Private delivery and non-code execution members require a full generation.
 * Use the same restriction before dispatch and during final byte composition. */
export function localDevQueryRequiresFullGeneration(process: BaselineProof['workloads']['processes'][number],
  input?: LocalRuntimeCompilerEmissionDescriptor): boolean {
  const container = process.artifact.container;
  if (!container || container.executionFiles?.files.some(file => file.kind === 'payload' || file.kind === 'migration-sql')) return true;
  const privateConfiguration = process.configuration?.some(row => row.delivery === 'privateFile');
  if (privateConfiguration && !input?.retainedPrivateConfiguration) return true;
  return Boolean((privateConfiguration || process.privateCredentials?.length) && !hasNativeQueryPrivateProviderFileModule(process.artifact));
}
// Pure membership validation is repeated on the freshly reproved owners after
// use. It is not a cached currentness result or a caller-selected file list.
function selectMembers(before: BaselineProof, next: LocalDevQueryProcessCandidate,
  graph: ApplicationGraph, input: LocalRuntimeCompilerEmissionDescriptor): readonly LocalDevQueryByteOutputMember[] {
  const coldDirectory = before.input.outDir, warmDirectory = input.outDir;
  // Compare only immutable descriptor DATA. Both actual owners were re-entered
  // above and are re-entered after composition; a cached equality is no proof.
  if (!localRuntimeCompilerWarmEnvelopeMatches(before.input, input, before.runtimeFootprint)) fail('envelope');
  if (overlaps(coldDirectory, warmDirectory)) fail('placement');
  const processes = before.workloads.processes;
  // Private host-side assembly bound, independent of any application's size.
  if (!processes.length || processes.length > 4096) fail('membership');
  const ids = processes.map(process => applicationRuntimeArtifactId(process.artifact));
  if (new Set(ids).size !== ids.length) fail('membership');
  const expected = applicationQueryEmissionGateways(graph, next.parentBody.queryNodeId).map(node => node.id);
  const declared = next.parentBody.artifactNodeIds, replacements = next.publication.placements;
  const unique = (values: readonly string[]) => new Set(values).size === values.length;
  if (!expected.length || !unique(expected) || !unique(declared) || declared.length !== expected.length
    || declared.some(id => !expected.includes(id)) || replacements.length !== expected.length
    || !unique(replacements.map(row => row.nodeId)) || replacements.some(row => !expected.includes(row.nodeId))
    || next.frame.changedArtifactCount !== expected.length) fail('membership');
  const prior = previousLocalDevQueryServingArtifacts(next);
  const servingDigests = prior && new Map(prior.map(row => [row.nodeId, row.digest]));
  if (prior && (!servingDigests || prior.length !== expected.length || servingDigests.size !== expected.length
    || expected.some(id => !servingDigests.has(id)))) fail('membership');
  for (const nodeId of expected) if (processes.filter(process => process.artifact.nodeId === nodeId && process.artifact.role === 'reactive').length !== 1) fail('membership');
  const result = processes.map((process): LocalDevQueryByteOutputMember => {
    const artifact = process.artifact;
    // The warm staging root may not cover any source/context retained by the
    // baseline, including an older original-path placement in another generation.
    if (within(warmDirectory, artifact.source) || (artifact.container && overlaps(warmDirectory, artifact.container.contextPath))) fail('placement');
    const replacement = replacements.find(row => row.nodeId === artifact.nodeId && artifact.role === 'reactive');
    if (!replacement) return Object.freeze({ kind: 'unchanged', baselineArtifact: artifact });
    if (localDevQueryRequiresFullGeneration(process, input)) fail('private-input');
    const { placement, files } = replacement;
    if (!within(warmDirectory, placement.directory) || !within(placement.directory, placement.entrypoint)) fail('placement');
    const entry = relative(placement.directory, placement.entrypoint).split(sep).join('/');
    if (!entry || !files.files.some(file => file.path === entry && /^sha256:[a-f0-9]{64}$/u.test(file.digest))) fail('entrypoint');
    return Object.freeze({ kind: 'changed', baselineArtifact: artifact, publication: replacement,
      servingDigest: servingDigests?.get(artifact.nodeId) ?? artifact.digest });
  });
  if (result.filter(row => row.kind === 'changed').length !== expected.length) fail('membership');
  return Object.freeze(result);
}

/** One private proof corridor brackets the complete projection, including its
 * asynchronous strict metadata reads. Every call re-enters BOTH actual owners
 * before and after use. Inside one Local development warm edit request the
 * candidate owner is proved once before the request's work and once after it
 * (see local-dev-warm-request); outside a request no proof survives this call.
 * The callback is fixed private compiler code, never a caller/plugin grant. */
async function withMembers<T, B extends BaselineProof>(baseline: unknown, candidate: unknown, graph: ApplicationGraph,
  input: LocalRuntimeCompilerEmissionDescriptor, prove: (baseline: unknown, graph: ApplicationGraph) => Promise<B>,
  use: (rows: readonly LocalDevQueryByteOutputMember[], before: B, next: LocalDevQueryProcessCandidate) => T | Promise<T>): Promise<T> {
  const before = await prove(baseline, graph);
  const next = await observeCompilationPhase('query-output-candidate-proof', () => reproveLocalDevQueryProcessCandidate(candidate, graph, input));
  const rows = observeCompilationSync('query-byte-composition', () => selectMembers(before, next, graph, input));
  // Capture before awaiting use: even mutable metadata behind an inert origin
  // seam cannot silently change the membership compared at the final boundary.
  const membership = digestApplicationDeploymentValue(rows);
  const result = await use(rows, before, next);
  const after = await prove(baseline, graph);
  const current = await observeCompilationPhase('query-output-candidate-proof', () => reproveLocalDevQueryProcessCandidate(candidate, graph, input));
  if (current.parentBody.queryNodeId !== next.parentBody.queryNodeId
    || digestApplicationDeploymentValue(selectMembers(after, current, graph, input)) !== membership) fail('membership');
  return result;
}

export interface LocalDevQueryRuntimeArtifactSet {
  readonly kind: 'query-runtime-artifact-set-candidate'; readonly memberCount: number;
}
const artifactSets = new WeakMap<object, OutputRecord & {
  readonly artifacts: readonly ApplicationRuntimeArtifact[]; readonly queryNodeId: string;
  readonly publication: LocalDevQueryProcessCandidate['publication'];
  readonly membersDigest: string;
}>();
const loweringOrigins = new WeakMap<object, {
  readonly artifactSet: unknown;
  readonly identities: readonly { readonly identity: { assertCurrent(): Promise<void> } }[];
  readonly retainedVerifiers: readonly (() => Promise<void>)[];
}>();
async function projectArtifacts(record: OutputRecord): Promise<readonly ApplicationRuntimeArtifact[]> {
  return withMembers(record.baseline, record.candidate, record.graph, record.input, reproveLocalRuntimeNativeBaseline,
    rows => {
      if (digestApplicationDeploymentValue(rows) !== digestApplicationDeploymentValue(record.members)) fail('membership');
      return projectArtifactsFromRows(record.graph, rows);
    });
}

async function projectArtifactsFromRows(graph: ApplicationGraph, rows: readonly LocalDevQueryByteOutputMember[]) {
  const artifacts: ApplicationRuntimeArtifact[] = [];
  for (const row of rows) artifacts.push(row.kind === 'unchanged' ? row.baselineArtifact
    : await deriveLocalDevQueryArtifactMetadata(graph.metadata.name, row.baselineArtifact, row.publication));
  return Object.freeze(artifacts);
}

function runtimeArtifactBinding(value: unknown) {
  const record = value && typeof value === 'object' ? artifactSets.get(value) : undefined;
  if (!record) return fail('origin');
  return { record, baseline: record.baseline, graph: record.graph, artifacts: record.artifacts };
}
const nativeRuntimeFail = (check: 'origin' | 'membership' | 'unchanged-process' | 'topology' | 'resolver' | 'drift' | 'released'): never => {
  throw new Error(`LOCAL_DEV_QUERY_NATIVE_RUNTIME_CHECKPOINT_REQUIRED check=${check}`);
};
export type LocalDevQueryArtifactSetCheckpoint =
  | Readonly<{ kind: 'serving-set' | 'private-input' }>
  | Readonly<{ kind: 'private-restart'; location?: LocalRuntimeQueryLaunchLocationRefusal }>;
const unsupportedPrivateRestarts = new WeakMap<Error, LocalDevQueryArtifactSetCheckpoint>();
/** Only the existing source-issued refusal can select the full refresh. */
export function localDevPrivateQueryRestartCheckpoint(cause: unknown): LocalDevQueryArtifactSetCheckpoint | undefined {
  return cause instanceof Error ? unsupportedPrivateRestarts.get(cause) : undefined;
}
async function proveNativeBaseline(value: unknown, graph: ApplicationGraph) {
  return observeCompilationPhase('query-native-baseline-proof', () => reproveLocalRuntimeNativeBaselineLowering(value, graph));
}

async function reproveRootEditMembers(record: OutputRecord & { readonly queryNodeId: string; readonly membersDigest: string }) {
  await localDevWarmRequestProof(record, async () => {
    const before = await proveNativeBaseline(record.baseline, record.graph);
    const candidate = await observeCompilationPhase('query-output-candidate-proof',
      () => reproveLocalDevQueryProcessCandidate(record.candidate, record.graph, record.input));
    const rows = selectMembers(before, candidate, record.graph, record.input);
    if (candidate.parentBody.queryNodeId !== record.queryNodeId
      || digestApplicationDeploymentValue(rows) !== record.membersDigest) nativeRuntimeFail('membership');
  }, () => {});
}

async function lowerRuntimeArtifacts(value: unknown) {
  const binding = runtimeArtifactBinding(value), artifacts = binding.artifacts;
  let artifactDigest: string | undefined;
  const result = await observeCompilationPhase('query-native-artifact-proof', () => withMembers(
    binding.baseline, binding.record.candidate, binding.graph, binding.record.input, proveNativeBaseline, async (rows, before, next) => {
      const retained = isLocalRuntimeRootEditBaseline(binding.baseline);
      artifactDigest = digestApplicationDeploymentValue(artifacts);
      if (digestApplicationDeploymentValue(rows) !== digestApplicationDeploymentValue(binding.record.members)) nativeRuntimeFail('membership');
      if (!retained) {
        const projected = await observeCompilationPhase('query-native-artifact-metadata', () => projectArtifactsFromRows(binding.graph, rows));
        if (digestApplicationDeploymentValue(projected) !== artifactDigest) nativeRuntimeFail('membership');
      }
      const previous = before.workloads;
      if (artifacts.length !== previous.processes.length) nativeRuntimeFail('membership');
      const changes = new Map<string, ApplicationRuntimeArtifact>();
      const changedPrivateArtifactIds: string[] = [];
      for (const [index, artifact] of artifacts.entries()) {
        const process = previous.processes[index];
        const id = applicationRuntimeArtifactId(artifact);
        if (!process || id !== applicationRuntimeArtifactId(process.artifact)) return nativeRuntimeFail('membership');
        if (artifact !== process.artifact) {
          const member = rows[index];
          // A restore can equal the cold bytes while changing the live process.
          // Keep the cold artifact as the topology template throughout lowering.
          if (member?.kind !== 'changed' || artifact.role !== 'reactive' || artifact.digest === member.servingDigest
            || artifact.source === process.artifact.source) nativeRuntimeFail('membership');
          if (changes.has(id)) nativeRuntimeFail('membership');
          changes.set(id, artifact);
          if (process.configuration?.some(row => row.delivery === 'privateFile') || process.privateCredentials?.length)
            changedPrivateArtifactIds.push(id);
        }
      }
      const changedIds = [...changes.keys()];
      if (!changedIds.length) nativeRuntimeFail('membership');
      const callback = changedIds.length === 1 ? localDevQueryProcessMemberCallback(next) : undefined;
      const workloads = observeCompilationSync('query-native-workload-lowering', () =>
        retained
          ? rebindLocalRuntimeWorkloadArtifacts(previous, changes, previous.processes.flatMap(process => {
            const artifact = changes.get(applicationRuntimeArtifactId(process.artifact));
            if (!artifact) return [];
            const memberId = binding.record.queryNodeId;
            const entry = localQueryMemberFiles(binding.graph, artifact.nodeId, artifact.container?.executionFiles)
              .find(file => file.memberId === memberId);
            return [{ nodeId: process.nodeId, memberId,
              compatibilityId: localQueryWorkerCompatibility(binding.graph, artifact.nodeId),
              ...(entry ? { entry: { path: entry.path, digest: entry.digest, exportName: entry.exportName }, ...(callback ? { callback } : {}) } : {}) }];
          }))
          : lowerCompleteRuntimeArtifacts(before, changes));
      const mismatch = observeCompilationSync('query-native-replacement-check',
        () => localDevRuntimeReplacementCheck(previous,workloads,artifacts,changedIds));
      if (mismatch) nativeRuntimeFail(mismatch);
      const query = observeCompilationSync('query-native-launch-context',
        () => captureLocalRuntimeQueryLaunchContext(binding.graph, workloads, changedPrivateArtifactIds));
      const identities: { readonly artifactId: string; readonly identity: NonNullable<Awaited<ReturnType<typeof captureLocalRuntimeLaunchIdentity>>> }[] = [];
      const retainedVerifiers: (() => Promise<void>)[] = [];
      let previousQuery: ReturnType<typeof captureLocalRuntimeQueryLaunchContext> | undefined;
      for (const [id, artifact] of changes) {
        const changedPrivate = changedPrivateArtifactIds.includes(id);
        let location: LocalRuntimeQueryLaunchLocationRefusal | undefined;
        const identity = await observeCompilationPhase('query-native-launch-proof', () =>
          captureLocalRuntimeLaunchIdentity(artifact, query, changedPrivate ? refusal => { location = refusal; } : undefined));
        if (identity?.executionFilesDigest) {
          identities.push(Object.freeze({ artifactId: id, identity }));
          continue;
        }
        // Retained root edits on an already non-location-independent gateway
        // keep the baseline cwd and verify the full v2alpha1 execution-files
        // layout + bytes without minting a relocation launch identity. A
        // previously location-independent gateway still fails closed.
        const previousProcess = previous.processes.find(process => applicationRuntimeArtifactId(process.artifact) === id);
        const nextProcess = workloads.processes.find(process => applicationRuntimeArtifactId(process.artifact) === id);
        let retainedVerifier: (() => Promise<void>) | undefined;
        if (retained && previousProcess && nextProcess && nextProcess.props.cwd === previousProcess.props.cwd
          && (!changedPrivate || hasNativeQueryPrivateProviderFileModule(artifact))) {
          previousQuery ??= captureLocalRuntimeQueryLaunchContext(binding.graph, previous, changedPrivateArtifactIds);
          const previousIdentity = await captureLocalRuntimeLaunchIdentity(previousProcess.artifact, previousQuery);
          if (!previousIdentity?.executionFilesDigest) {
            retainedVerifier = await observeCompilationPhase('query-native-launch-proof', () =>
              verifyRetainedRootQueryExecutionFiles(artifact, changedPrivate));
          }
        }
        if (retainedVerifier) {
          retainedVerifiers.push(retainedVerifier);
          continue;
        }
        if (!changedPrivate) nativeRuntimeFail('resolver');
        const cause = new Error('LOCAL_DEV_QUERY_NATIVE_RUNTIME_CHECKPOINT_REQUIRED check=resolver');
        unsupportedPrivateRestarts.set(cause, Object.freeze({ kind: 'private-restart', ...(location ? { location } : {}) }));
        throw cause;
      }
      bindLocalRuntimeLaunchIdentities(workloads, identities, [previous]);
      return { workloads, changedIds: Object.freeze(changedIds), identities: Object.freeze(identities), retainedVerifiers: Object.freeze(retainedVerifiers) };
    }));
  const after = runtimeArtifactBinding(value);
  if (after.record !== binding.record || after.baseline !== binding.baseline || after.graph !== binding.graph
    || after.artifacts !== artifacts || digestApplicationDeploymentValue(artifacts) !== artifactDigest) nativeRuntimeFail('drift');
  const { identities, retainedVerifiers, ...projection } = result;
  const lowered = Object.freeze({ ...projection, baseline: binding.baseline, graph: binding.graph, queryNodeId: binding.record.queryNodeId, applicationEntrypoint: binding.record.input.entrypoint });
  loweringOrigins.set(lowered, { artifactSet: value, identities, retainedVerifiers });
  return lowered;
}

function lowerCompleteRuntimeArtifacts(before: Awaited<ReturnType<typeof proveNativeBaseline>>,
  changes: ReadonlyMap<string, ApplicationRuntimeArtifact>) {
  const replaced = new Set<string>();
  const emitted = before.lowering.artifacts.map(original => {
    const id = applicationRuntimeArtifactId(original), changed = changes.get(id);
    if (!changed) return original;
    if (replaced.has(id) || !changed.container) return nativeRuntimeFail('membership');
    replaced.add(id);
    return { ...original, source: changed.source, digest: changed.digest, container: changed.container };
  });
  if (replaced.size !== changes.size) nativeRuntimeFail('membership');
  const artifactWorkingDirectories = [
    ...(before.lowering.artifactWorkingDirectories ?? []).filter(row => !changes.has(row.artifactId)),
    ...[...changes].map(([artifactId, artifact]) => ({ artifactId, cwd: dirname(artifact.source) })),
  ];
  return compileLocalRuntimeWorkloadContributions({ ...before.lowering, artifacts: emitted, artifactWorkingDirectories });
}

/** @internal Fixed pure compiler computation behind the same genuine artifact
 * origin and fresh both-owner corridor. No caller callback/lowering inputs,
 * parser completion, NativeRuntimeCandidate or API/Ready authority is issued.
 * The native owner MUST still preflight and mint/reprove its own exact token.
 * This private pipeline bridge is intentionally absent from package exports. */
export async function reproveLocalDevQueryRuntimeArtifactSetLowering(value: unknown) {
  return lowerRuntimeArtifacts(value);
}

/** Recheck only the current edit's own publication and executable identity.
 * The issued lowering already carried the pinned Ready sibling processes. */
export async function reproveLocalRootEditArtifactSet(value: unknown, origin: Awaited<ReturnType<typeof lowerRuntimeArtifacts>>): Promise<void> {
  const issued = loweringOrigins.get(origin);
  if (!issued || issued.artifactSet !== value) return nativeRuntimeFail('origin');
  const binding = runtimeArtifactBinding(value);
  if (!isLocalRuntimeRootEditBaseline(binding.baseline) || binding.baseline !== origin.baseline
    || binding.graph !== origin.graph || binding.record.queryNodeId !== origin.queryNodeId) nativeRuntimeFail('origin');
  // These are read-only identities minted for this exact set by lowering.
  // Check them before the final source/publication fence. The fence reads the
  // same changed placements and proves this is still the current request.
  await proveNativeBaseline(binding.baseline, binding.graph);
  for (const { identity } of issued.identities) {
    await localDevWarmRequestProof(identity, () => identity.assertCurrent(), () => {});
  }
  for (const verify of issued.retainedVerifiers) {
    await localDevWarmRequestProof(verify, () => verify(), () => {});
  }
  await reproveRootEditMembers(binding.record);
}

/** @internal Read-only complete artifact DATA projection. Actual strict reads and
 * the maintained cold emitter rules derive changed container/selected-file data;
 * untouched artifact objects retain exact identity and original paths. No file
 * writes, relocation, cold completion, native lowering or process grant occurs.
 * Before apply, resolver, selected authority, private inputs, slots,
 * lease/currentness, entry preflight and API-owned apply are still mandatory. */
export async function prepareLocalDevQueryRuntimeArtifactSet(baseline: unknown, candidate: unknown, graph: ApplicationGraph,
  suppliedInput: LocalRuntimeCompilerEmissionDescriptor): Promise<LocalDevQueryRuntimeArtifactSet> {
  const input = snapshotLocalRuntimeCompilerEmissionDescriptor(suppliedInput);
  const record = await withMembers(baseline, candidate, graph, input, reproveLocalRuntimeNativeBaseline,
    async (members, _before, next) => ({
      baseline, candidate, graph, input, members,
      artifacts: await projectArtifactsFromRows(graph, members),
      queryNodeId: next.parentBody.queryNodeId,
      publication: next.publication,
      membersDigest: digestApplicationDeploymentValue(members),
    }));
  const token: LocalDevQueryRuntimeArtifactSet = Object.freeze({ kind: 'query-runtime-artifact-set-candidate', memberCount: record.artifacts.length });
  artifactSets.set(token, record);
  return token;
}

/** @internal Re-enter BOTH byte owners and strict metadata reads on every use.
 * This is an origin-bound data set, not a fresh native workload/root authority. */
export async function reproveLocalDevQueryRuntimeArtifactSet(value: unknown): Promise<readonly ApplicationRuntimeArtifact[]> {
  const { record, baseline } = runtimeArtifactBinding(value);
  if (isLocalRuntimeRootEditBaseline(baseline)) {
    await reproveRootEditMembers(record);
  } else {
    const current = await projectArtifacts(record);
    if (digestApplicationDeploymentValue(current) !== digestApplicationDeploymentValue(record.artifacts)) fail('membership');
  }
  return record.artifacts;
}

export interface LocalDevQueryRuntimeArtifactBytes {
  readonly kind: 'historical-query-runtime-artifact-bytes'; readonly memberCount: number;
}
interface HistoricalArtifactBytes extends OutputRecord {
  readonly publication: LocalDevQueryProcessCandidate['publication']; readonly reference: LocalDevQueryPublicationByteReference;
  readonly artifacts: readonly ApplicationRuntimeArtifact[];
  phase: 'open' | 'closing' | 'closed'; pending?: Promise<readonly ApplicationRuntimeArtifact[]>; closing?: Promise<void>;
}
const historicalArtifactBytes = new WeakMap<object, HistoricalArtifactBytes>();

/** @internal Retain a COMPLETE immutable output set only while the prospective
 * body and native baseline still reprove. Historical bytes are deliberately a
 * different token from current-source preparation. No source grant is copied. */
export async function captureLocalDevQueryRuntimeArtifactBytes(value: unknown): Promise<LocalDevQueryRuntimeArtifactBytes> {
  const { record } = runtimeArtifactBinding(value);
  // The parent captures an exact current publication. Root edits can reuse the
  // frozen projection after the post-capture membership proof.
  const rootEdit = isLocalRuntimeRootEditBaseline(record.baseline);
  if (rootEdit) await proveNativeBaseline(record.baseline, record.graph);
  else await reproveLocalDevQueryRuntimeArtifactSet(value);
  const reference = await captureLocalDevQueryPublicationBytes(record.candidate, record.graph, record.input);
  try {
    const artifacts = await reproveLocalDevQueryRuntimeArtifactSet(value);
    const token: LocalDevQueryRuntimeArtifactBytes = Object.freeze({ kind: 'historical-query-runtime-artifact-bytes', memberCount: artifacts.length });
    historicalArtifactBytes.set(token, { ...record, reference, artifacts, phase: 'open' });
    return token;
  } catch (cause) { releaseLocalDevQueryPublicationBytes(reference); throw cause; }
}

async function historicalArtifacts(record: HistoricalArtifactBytes): Promise<readonly ApplicationRuntimeArtifact[]> {
  const assertOpen = () => { if (record.phase !== 'open') fail('released'); };
  assertOpen(); await reproveLocalRuntimeNativeBaseline(record.baseline, record.graph);
  const before = await reproveLocalDevQueryPublicationBytes(record.reference, record.graph, record.input);
  assertOpen(); if (before.publication !== record.publication) fail('origin');
  // Root edits already derived this frozen metadata from the exact publication.
  // Historical currentness comes from the publication's file witness.
  if (isLocalRuntimeRootEditBaseline(record.baseline)) return record.artifacts;
  const artifacts: ApplicationRuntimeArtifact[] = [];
  for (const row of record.members) {
    artifacts.push(row.kind === 'unchanged' ? row.baselineArtifact
      : await deriveLocalDevQueryArtifactMetadata(record.graph.metadata.name, row.baselineArtifact, row.publication));
    assertOpen();
  }
  await reproveLocalRuntimeNativeBaseline(record.baseline, record.graph);
  const after = await reproveLocalDevQueryPublicationBytes(record.reference, record.graph, record.input);
  assertOpen();
  if (after.publication !== record.publication || digestApplicationDeploymentValue(artifacts) !== digestApplicationDeploymentValue(record.artifacts)) fail('membership');
  return record.artifacts;
}

/** @internal Read actual historical file pins and strict metadata, never current
 * authored source or writer liveness. Both original storage owners must remain
 * open. A superseded preparation token cannot be used to issue another root. */
export function reproveLocalDevQueryRuntimeArtifactBytes(value: unknown): Promise<readonly ApplicationRuntimeArtifact[]> {
  const record = value && typeof value === 'object' ? historicalArtifactBytes.get(value) : undefined;
  if (!record) return Promise.reject(new Error('LOCAL_DEV_QUERY_OUTPUT_SET_CHECKPOINT_REQUIRED check=origin'));
  if (record.phase !== 'open') return Promise.reject(new Error('LOCAL_DEV_QUERY_OUTPUT_SET_CHECKPOINT_REQUIRED check=released'));
  if (record.pending) return Promise.reject(new Error('LOCAL_DEV_QUERY_OUTPUT_SET_CHECKPOINT_REQUIRED check=busy'));
  const pending = historicalArtifacts(record).finally(() => { delete record.pending; });
  record.pending = pending; return pending;
}

/** @internal Join this handle's accepted metadata/file I/O before releasing its
 * publication accounting. Does not release a shared baseline, publisher pins,
 * processes or resources. The owning API must close these handles before either
 * storage owner. A hung read keeps close pending; timeout is never join proof. */
export function releaseLocalDevQueryRuntimeArtifactBytes(value: unknown): Promise<void> {
  const record = value && typeof value === 'object' ? historicalArtifactBytes.get(value) : undefined;
  if (!record) return Promise.reject(new Error('LOCAL_DEV_QUERY_OUTPUT_SET_CHECKPOINT_REQUIRED check=origin'));
  if (record.closing) return record.closing;
  record.phase = 'closing';
  record.closing = (async () => {
    await record.pending?.catch(() => {});
    releaseLocalDevQueryPublicationBytes(record.reference); record.phase = 'closed';
  })();
  return record.closing;
}
