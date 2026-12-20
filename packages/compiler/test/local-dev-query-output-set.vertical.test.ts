// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Inert assembly integration. Actual nominal lowering + real parent-selected
// staging, immutable publisher, inventory and pins; native-baseline and warm-IPC
// origin lookups are explicit test seams. No child, parser, authoring import,
// build context, provider or application process is launched.

import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { tmpdir } from 'node:os';
import { compileLocalRuntimeWorkloadContributions, isIssuedLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { applicationRuntimeArtifactId, digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { expect, it, vi } from 'vitest';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { nativeWorkflowGatewayFixture } from '../../deployment-compiler/test/fixtures/native-workflow-gateway.js';
import { emitGeneratedApplicationContainer } from '../src/application-containers/index.js';
import { createCompilationObservation } from '../src/pipeline/compilation-observation.js';
import { bindLocalRuntimeLaunchIdentities, captureLocalRuntimeLaunchIdentities, localRuntimeLaunchRestartIdentity } from '../src/local-runtime-launch-identity.js';
import { assertApiLocalApplicationRuntimeConfiguration, captureLocalRuntimeNativeBaseline, type reproveLocalRuntimeNativeBaseline } from '../src/pipeline/local-application-runtime.js';
import { captureLocalDevQueryNativeRuntimeBytes, prepareLocalDevQueryNativeRuntime, releaseLocalDevQueryNativeRuntimeBytes, reproveLocalDevQueryNativeRuntime, reproveLocalDevQueryNativeRuntimeBinding, reproveLocalDevQueryNativeRuntimeBytes } from '../src/pipeline/local-dev-query-native-runtime.js';
import { captureLocalDevQueryRuntimeArtifactBytes, prepareLocalDevQueryRuntimeArtifactSet, releaseLocalDevQueryRuntimeArtifactBytes, reproveLocalDevQueryRuntimeArtifactBytes, reproveLocalDevQueryRuntimeArtifactSet, reproveLocalDevQueryRuntimeArtifactSetLowering } from '../src/pipeline/local-dev-query-output-set.js';
import type { LocalDevQueryProcessCandidate } from '../src/pipeline/local-dev-query-process-owner.js';
import { createLocalDevQueryPublicationOwner } from '../src/pipeline/local-dev-query-publication.js';
import { createLocalDevQueryRuntimeByteLifetime } from '../src/pipeline/local-dev-query-runtime-byte-lifetime.js';
import { createLocalDevQueryStagePlan, inspectLocalDevQueryStagePlan } from '../src/pipeline/local-dev-query-stage.js';
import { localRuntimeCompilerBinding, localRuntimeCompilerGenerationCompletion, snapshotLocalRuntimeCompilerEmissionDescriptor } from '../src/pipeline/local-runtime-compiler-process.js';

const seam = vi.hoisted(() => ({
  baselines: new WeakMap<object, Awaited<ReturnType<typeof reproveLocalRuntimeNativeBaseline>>>(),
  historical: new WeakMap<object, LocalDevQueryProcessCandidate>(), releasedHistorical: 0,
  candidates: new WeakMap<object, LocalDevQueryProcessCandidate>(), baselineReads: 0, candidateReads: 0,
  previousServing: new WeakMap<object, readonly Readonly<{ nodeId: string; digest: string }>[]>(),
  afterBaseline: undefined as undefined | (() => void), afterCandidate: undefined as undefined | (() => void),
  lowering: new WeakMap<object, Parameters<typeof compileLocalRuntimeWorkloadContributions>[0]>(), parseCalls: 0, refuseParse: false,
  duringParse: undefined as undefined | (() => void), afterNativeByteProof: undefined as undefined | (() => void),
  metadataReads: 0, afterMetadata: undefined as undefined | (() => void | Promise<void>),
  afterLaunch: undefined as undefined | (() => void | Promise<void>), // typecast: Inert one-shot fault hook, never a production callback.
}));
vi.mock('../src/pipeline/local-application-runtime.js', async original => {
  const actual = await original<typeof import('../src/pipeline/local-application-runtime.js')>();
  const prove = async (token: object, graph: unknown) => {
    const baseline = seam.baselines.get(token); if (!baseline || baseline.graph !== graph) throw Error('NEUTRAL_BASELINE_ORIGIN');
    seam.baselineReads++; const hook = seam.afterBaseline; seam.afterBaseline = undefined; hook?.(); return baseline;
  };
  return { ...actual, reproveLocalRuntimeNativeBaseline: prove,
    reproveLocalRuntimeNativeBaselineLowering: async (token: object, graph: unknown) => {
      const baseline = await prove(token, graph), lowering = seam.lowering.get(token);
      if (!lowering) throw Error('NEUTRAL_BASELINE_ORIGIN');
      return { ...baseline, lowering };
    } };

});
vi.mock('../src/pipeline/local-dev-query-process-owner.js', async original => {
  const actual = await original<typeof import('../src/pipeline/local-dev-query-process-owner.js')>();
  return { ...actual, previousLocalDevQueryServingArtifacts: (candidate: object) => seam.previousServing.get(candidate),
    captureLocalDevQueryPublicationBytes: async (token: object) => {
    const candidate = seam.candidates.get(token); if (!candidate) throw Error('NEUTRAL_CANDIDATE_ORIGIN');
    await candidate.publication.assertCurrent();
    const reference = Object.freeze({ kind: 'NEUTRAL_HISTORICAL_BYTES_SEAM' }); seam.historical.set(reference, candidate); return reference;
  }, reproveLocalDevQueryPublicationBytes: async (reference: object) => {
    const candidate = seam.historical.get(reference); if (!candidate) throw Error('NEUTRAL_HISTORICAL_ORIGIN');
    await candidate.publication.assertCurrent(); return { publication: candidate.publication };
  }, releaseLocalDevQueryPublicationBytes: (reference: object) => { seam.historical.delete(reference); seam.releasedHistorical++; },
  reproveLocalDevQueryProcessCandidate: async (token: object) => {
    const candidate = seam.candidates.get(token); if (!candidate) throw Error('NEUTRAL_CANDIDATE_ORIGIN');
    seam.candidateReads++; await candidate.publication.assertCurrent();
    const hook = seam.afterCandidate; seam.afterCandidate = undefined; hook?.(); return candidate;
  } };
});
vi.mock('../src/pipeline/local-dev-query-native-runtime.js', async original => {
  const actual = await original<typeof import('../src/pipeline/local-dev-query-native-runtime.js')>();
  return { ...actual, reproveLocalDevQueryNativeRuntimeBytes: async (...args: Parameters<typeof actual.reproveLocalDevQueryNativeRuntimeBytes>) => {
    const result = await actual.reproveLocalDevQueryNativeRuntimeBytes(...args);
    const hook = seam.afterNativeByteProof; seam.afterNativeByteProof = undefined; hook?.(); return result;
  } };
});
vi.mock('../src/pipeline/local-runtime-entrypoint-validation.js', async original => {
  const actual = await original<typeof import('../src/pipeline/local-runtime-entrypoint-validation.js')>();
  const parse = async () => { seam.parseCalls++; const hook = seam.duringParse; seam.duringParse = undefined; hook?.();
      if (seam.refuseParse) throw Error('NEUTRAL_PARSE_REFUSED'); };
  return { ...actual, withIsolatedNativeRuntimePreflight: async <T>(run: () => Promise<T>) => run(),
    assertLocalRuntimeEntrypoint: parse,
    assertLocalRuntimeEntrypoints: async (inputs: readonly unknown[]) => { for (const _input of inputs) await parse(); } };
});
vi.mock('../src/application-containers/execution-files.js', async original => {
  const actual = await original<typeof import('../src/application-containers/execution-files.js')>();
  return { ...actual, captureGeneratedRuntimeExecutionFiles: async (...args: Parameters<typeof actual.captureGeneratedRuntimeExecutionFiles>) => {
    seam.metadataReads++;
    const contract = await actual.captureGeneratedRuntimeExecutionFiles(...args);
    const hook = seam.afterMetadata; seam.afterMetadata = undefined; await hook?.(); return contract;
  } };
});
vi.mock('../src/local-runtime-launch-identity.js', async original => {
  const actual = await original<typeof import('../src/local-runtime-launch-identity.js')>();
  return { ...actual, captureLocalRuntimeLaunchIdentity: async (...args: Parameters<typeof actual.captureLocalRuntimeLaunchIdentity>) => {
    const identity = await actual.captureLocalRuntimeLaunchIdentity(...args);
    const hook = seam.afterLaunch; seam.afterLaunch = undefined; await hook?.(); return identity;
  } };
});
const hash = (text: string): `sha256:${string}` => `sha256:${createHash('sha256').update(text).digest('hex')}`;
async function fixture(afterText = 'export const after=true;', secondQuery = false, captureFootprint = false, withWorkflow = false) {
  seam.releasedHistorical = 0;
  seam.parseCalls = 0; seam.refuseParse = false; seam.duringParse = undefined; seam.afterNativeByteProof = undefined;
  seam.baselineReads = 0; seam.candidateReads = 0; seam.afterBaseline = undefined; seam.afterCandidate = undefined; seam.afterMetadata = undefined; seam.afterLaunch = undefined;
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-query-byte-output-set-')));
  const cold = join(root, 'cold');
  await mkdir(cold, { mode: 0o700 });
  const mixed = withWorkflow ? nativeWorkflowGatewayFixture() : undefined;
  const selected = mixed ?? localRuntimeWorkloadFixture(undefined, undefined, { httpServices: true, ...(secondQuery ? { secondaryDatabase: true } : {}) });
  const queryArtifact = mixed?.queryArtifact ?? selected.artifact;
  const query = selected.graph.nodes.find(node => node.kind === 'query'); if (!query) throw Error('NEUTRAL_QUERY_REQUIRED');
  const queryId = query.id;
  const source = join(cold, 'runtime.mjs'); await writeFile(source, 'export const before=true;', { mode: 0o600 });
  const container = await emitGeneratedApplicationContainer({ graphName: selected.graph.metadata.name, workloadName: queryArtifact.name,
    role: 'queryGateway', recordExecutionFiles: true, artifactDir: cold, sourcePath: source, sourceDigest: hash('export const before=true;'),
    entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'b'.repeat(64)}` });
  const sourceDigest: `sha256:${string}` = `sha256:${container.sourceDigest.slice(7)}`;
  if (sourceDigest !== container.sourceDigest) throw Error('NEUTRAL_CONTAINER_DIGEST_REQUIRED');
  const nativeContainer = { ...container, sourceDigest };
  const artifact = { ...queryArtifact, source, digest: hash('export const before=true;'), container: nativeContainer };
  const sibling = { nodeId: 'server.alpha', name: 'alpha', role: 'http' as const, source, digest: artifact.digest,
    readiness: { path: '/ready', port: 8080 }, executionNodeIds: ['server.alpha'], databaseConsumerNodeIds: [], container: nativeContainer }; // typecast: Neutral source fixture preserves the closed HTTP role discriminator.
  const artifacts = [artifact, ...(mixed?.artifacts ?? [sibling])];
  const lowering = { ...selected, cwd: cold, artifacts,
    ports: artifacts.map((value, index) => ({ artifactId: applicationRuntimeArtifactId(value), port: 24390 + index })),
    ...(mixed ? { workflowGateway: mixed.workflowGateway } : {}) };
  const workloads = compileLocalRuntimeWorkloadContributions(lowering);
  const launchIdentities = await captureLocalRuntimeLaunchIdentities(artifacts);
  bindLocalRuntimeLaunchIdentities(workloads, artifacts.flatMap((artifact, index) => {
    const identity = launchIdentities[index];
    return identity ? [{ artifactId: applicationRuntimeArtifactId(artifact), identity }] : [];
  }));
  // Closed descriptor data behind the explicit native-baseline seam, not a
  // genuine load witness or a new execution grant. Mirrors the real API's
  // cold-capture -> warm-baseline envelope transition without spawning.
  const runtimeFootprint = captureFootprint ? Object.freeze({ state:'complete' as const, sourceBundleDigest:hash('source'),
    bundleURL:new URL('file:///neutral/discovery.mjs').href, roots:[root], baseline:{tuple:'neutral',imports:[],files:[]},
    resolutions:[],hostEntrypoint:join(root,'host.mjs') }) : undefined; // typecast: The inert fixture uses the closed complete-state discriminator.
  const coldInput = snapshotLocalRuntimeCompilerEmissionDescriptor({ entrypoint: join(root, 'app.ts'), compositionName: 'composition', profile: 'local',
    outDir: cold, sourceBundleDigest: hash('source'), graphDigest: digestApplicationDeploymentValue(selected.graph), sourcePlanDigest: digestApplicationDeploymentValue(selected.plan),
    requirementsDigest: selected.requirementsDigest, expectedRuntimeSourceIdentity: hash('runtime'), retainedOutputBudgetBytes: 65536,
    configurationEnvironment: {}, privateConfiguration: [], privateCredentialMetadata: [], ...(captureFootprint?{captureRuntimeFootprint:true}:{}) });
  const {captureRuntimeFootprint:_capture,...warmInput}=coldInput;void _capture;
  const baseline = Object.freeze({ kind: 'NEUTRAL_INERT_NATIVE_ORIGIN' });
  seam.baselines.set(baseline, Object.freeze({ workloads, graph: selected.graph, input: coldInput, ...(runtimeFootprint?{runtimeFootprint}:{}) }));
  seam.lowering.set(baseline, lowering);
  const owners: Awaited<ReturnType<typeof createLocalDevQueryPublicationOwner>>[] = [];
  async function publish(text: string, revision = 1) {
    const warm = join(root, 'warm-' + revision);
    await mkdir(warm, { mode: 0o700 });
    const input = snapshotLocalRuntimeCompilerEmissionDescriptor({ ...warmInput, outDir:warm, ...(runtimeFootprint?{runtimeFootprintBaseline:runtimeFootprint}:{}) });
    const plan = createLocalDevQueryStagePlan(selected.graph, queryId, warm), selection = inspectLocalDevQueryStagePlan(plan);
    const bytes = text, entries = [];
    for (const [index, member] of selection.members.entries()) {
      await mkdir(dirname(member.sourcePath), { recursive: true, mode: 0o700 }); await writeFile(member.sourcePath, bytes, { mode: 0o600 });
      await mkdir(join(member.contextPath, 'assets'), { mode: 0o700 }); await writeFile(join(member.contextPath, 'assets/data.txt'), 'asset', { mode: 0o600 });
      const { executionFiles } = await emitGeneratedApplicationContainer({ graphName: selected.graph.metadata.name, workloadName: artifact.name, role: 'queryGateway',
        recordExecutionFiles: true, artifactDir: member.contextPath, sourcePath: member.sourcePath, sourceDigest: hash(bytes),
        entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'b'.repeat(64)}` });
      if (!executionFiles) throw Error('NEUTRAL_EXECUTION_FILES_REQUIRED');
      entries.push({ index, entryDigest: hash(bytes), executionFiles });
    }
    const storage = await createLocalDevQueryPublicationOwner(warm, { maximumPlacements: 16, maximumStoredBytes: 131072, maximumOutputBytes: 65536, maximumOutputs: 8 });
    owners.push(storage);
    const request = { nonce: 'a'.repeat(64), binding: localRuntimeCompilerBinding(input), revision, sourceDigest: hash('next source') };
    const frame = { apiVersion: 'archimancy.localDevQueryStage/v1alpha1', kind: 'staged', ...request, planDigest: plan.digest, entries };
    const publication = await storage.publishStaged(plan, request, { ...frame, stageDigest: hash(JSON.stringify(frame)) });
    const candidate = Object.freeze<LocalDevQueryProcessCandidate>({ kind: 'query-request-byte-publication-candidate', publication,
      frame: { ...request, apiVersion: 'archimancy.localDevQueryRequest/v1alpha1', kind: 'quiescent-byte-publication', outputDigest: hash('outputs'), changedArtifactCount: entries.length },
      parentBody: { kind: 'parent-query-body-source-candidate', queryNodeId: queryId, baselineSourceDigest: hash('before'), nextSourceDigest: hash('after'),
        artifactNodeIds: selection.members.map(row => row.nodeId), remainingChecks: [] } });
    seam.candidates.set(candidate, candidate);
    return { warm, input, candidate, prepare: () => prepareLocalDevQueryRuntimeArtifactSet(baseline, candidate, selected.graph, input) };
  }
  return { root, cold, coldInput, runtimeFootprint, baseline, queryId, graph: selected.graph, workloads, lowering, publish,
    ...await publish(afterText),
    close: async () => { for (const owner of owners) await owner.close(); await rm(root, { recursive: true, force: true }); } };
}

it('joins one proof pair to project the changed artifact without reading the unchanged artifact', async () => {
  const f = await fixture();
  try {
    const sibling = f.workloads.processes.find(row => row.artifact.role === 'http');
    if (!sibling) throw Error('NEUTRAL_SIBLING_REQUIRED');
    const before = seam.metadataReads;
    const token = await f.prepare();
    expect(token).toEqual({ kind: 'query-runtime-artifact-set-candidate', memberCount: 2 });
    expect(seam.metadataReads - before).toBe(1);
    expect(seam.baselineReads).toBe(2);
    expect(seam.candidateReads).toBe(2);
    const artifacts = await reproveLocalDevQueryRuntimeArtifactSet(token);
    expect(artifacts.find(row => row.role === 'http')).toBe(sibling.artifact);
    expect(artifacts.find(row => row.role === 'reactive')?.source).toBe(f.candidate.publication.placements[0]?.placement.entrypoint);
  } finally { await f.close(); }
});
it('restores the original query bytes against the last serving digest and still refuses a serving no-op', async () => {
  const editedText = 'export const after=true;';
  const f = await fixture(editedText);
  try {
    const first = await reproveLocalDevQueryRuntimeArtifactSetLowering(await f.prepare());
    const edited = first.workloads.processes.find(row => first.changedIds.includes(applicationRuntimeArtifactId(row.artifact)));
    if (!edited) throw Error('NEUTRAL_CHANGED_ROW_REQUIRED');
    const serving = [{ nodeId: edited.artifact.nodeId, digest: edited.artifact.digest }];
    const restored = await f.publish('export const before=true;', 2);
    const lower = async (publication: typeof restored) =>
      reproveLocalDevQueryRuntimeArtifactSetLowering(await publication.prepare());
    // Without real adoption, cold bytes are still a no-op.
    await expect(lower(restored)).rejects.toThrow('LOCAL_DEV_QUERY_NATIVE_RUNTIME_CHECKPOINT_REQUIRED check=membership');
    seam.previousServing.set(restored.candidate, [{ nodeId: 'gateway.foreign', digest: edited.artifact.digest }]);
    await expect(lower(restored)).rejects.toThrow('LOCAL_DEV_QUERY_OUTPUT_SET_CHECKPOINT_REQUIRED check=membership');
    seam.previousServing.set(restored.candidate, serving);
    const result = await lower(restored);
    const entry = result.workloads.processes.find(row => row.nodeId === edited.nodeId);
    expect(result.changedIds).toEqual(first.changedIds);
    expect(entry?.artifact.digest).toBe(hash('export const before=true;'));
    expect(entry?.artifact.source).toBe(restored.candidate.publication.placements[0]?.placement.entrypoint);
    expect(entry?.artifact.source).not.toBe(edited.artifact.source);
    expect(result.workloads.processes.filter(row => row.nodeId !== edited.nodeId))
      .toEqual(first.workloads.processes.filter(row => row.nodeId !== edited.nodeId));

    const noOp = await f.publish(editedText, 3);
    seam.previousServing.set(noOp.candidate, serving);
    await expect(lower(noOp)).rejects.toThrow('LOCAL_DEV_QUERY_NATIVE_RUNTIME_CHECKPOINT_REQUIRED check=membership');
  } finally { await f.close(); }
});

it('re-lowers a query edit without feeding the synthesized workflow authority back into emitted artifact inputs', async () => {
  const f = await fixture(undefined, false, false, true);
  try {
    const before = f.workloads, authority = before.localResourceAuthority;
    if (!authority || !before.workflowGateways?.length) throw Error('NEUTRAL_WORKFLOW_AUTHORITY_REQUIRED');
    const beforeAuthority = before.processes.find(row => row.nodeId === authority.workloadIdentity);
    if (!beforeAuthority) throw Error('NEUTRAL_WORKFLOW_PROCESS_REQUIRED');
    const wronglyProjected = before.processes.map(row => row.artifact);
    const wronglyProjectedDirectories = before.processes.map(row => ({ artifactId: applicationRuntimeArtifactId(row.artifact), cwd: row.props.cwd }));
    expect(f.lowering.ports.some(row => row.artifactId === applicationRuntimeArtifactId(beforeAuthority.artifact))).toBe(false);
    expect(() => compileLocalRuntimeWorkloadContributions({ ...f.lowering, artifacts: wronglyProjected,
      artifactWorkingDirectories: wronglyProjectedDirectories })).toThrow('LOCAL_RUNTIME_WORKLOAD_CWD_INVALID');
    const artifactSet = await f.prepare();
    const { workloads: next, changedIds } = await reproveLocalDevQueryRuntimeArtifactSetLowering(artifactSet);
    expect(changedIds).toHaveLength(1);
    expect(next.localResourceAuthority).toEqual(authority);
    expect(next.workflowGateways).toEqual(before.workflowGateways);
    expect(next.processes.find(row => row.nodeId === authority.workloadIdentity)).toEqual(beforeAuthority);
    const unchanged = (row: typeof beforeAuthority) => !changedIds.includes(applicationRuntimeArtifactId(row.artifact));
    expect(next.processes.filter(unchanged)).toEqual(before.processes.filter(unchanged));
    expect(next.contribution.edges).toEqual(before.contribution.edges);
  } finally {
    await f.close();
  }
});
it('assembles the API cold-capture to exact warm-footprint envelope transition', async () => {
  const f=await fixture(undefined,false,true);
  try {
    expect(f.coldInput.captureRuntimeFootprint).toBe(true);
    expect(f.input).not.toHaveProperty('captureRuntimeFootprint');
    expect(f.input.runtimeFootprintBaseline).toEqual(f.runtimeFootprint);
    await expect(f.prepare()).resolves.toEqual({kind:'query-runtime-artifact-set-candidate',memberCount:2});
  } finally { await f.close(); }
});
it.each(['omitted','changed','uncaptured','uncaptured-and-omitted','unsolicited'] as const)('refuses %s cold-owned footprint at output assembly', async mode => {
  const f=await fixture(undefined,false,true);
  try {
    if(!f.runtimeFootprint)throw Error('NEUTRAL_FOOTPRINT_REQUIRED');
    const {runtimeFootprintBaseline:_baseline,...withoutFootprint}=f.input;void _baseline;
    const input=(mode==='omitted'||mode==='uncaptured-and-omitted')?withoutFootprint:mode==='changed'?{...f.input,runtimeFootprintBaseline:{...f.runtimeFootprint,baseline:{...f.runtimeFootprint.baseline,tuple:'foreign'}}}:f.input;
    if(mode==='uncaptured'||mode==='uncaptured-and-omitted'){
      const before=seam.baselines.get(f.baseline);if(!before)throw Error('NEUTRAL_BASELINE_REQUIRED');
      const {runtimeFootprint:_footprint,...missing}=before;void _footprint;seam.baselines.set(f.baseline,missing);
    }
    if(mode==='unsolicited'){
      const before=seam.baselines.get(f.baseline);if(!before)throw Error('NEUTRAL_BASELINE_REQUIRED');
      const {captureRuntimeFootprint:_capture,...input}=before.input;void _capture;seam.baselines.set(f.baseline,{...before,input});
    }
    await expect(prepareLocalDevQueryRuntimeArtifactSet(f.baseline,f.candidate,f.graph,input)).rejects.toThrow('check=envelope');
  } finally { await f.close(); }
});
it.each(['sourceBundleDigest', 'sourcePlanDigest', 'requirementsDigest', 'expectedRuntimeSourceIdentity'] as const)('refuses a different cold/warm %s envelope', async field => {
  const f = await fixture();
  try { await expect(prepareLocalDevQueryRuntimeArtifactSet(f.baseline, f.candidate, f.graph, { ...f.input, [field]: hash('foreign') })).rejects.toThrow('check=envelope'); }
  finally { await f.close(); }
});
it('refuses an overlapping staging/serving root without rewriting baseline paths', async () => {
  const f = await fixture();
  try { await expect(prepareLocalDevQueryRuntimeArtifactSet(f.baseline, f.candidate, f.graph, { ...f.input, outDir: f.cold })).rejects.toThrow('check=placement'); }
  finally { await f.close(); }
});
it.each(['omitted', 'duplicated', 'foreign', 'count'] as const)('refuses %s changed membership even behind an inert origin seam', async mode => {
  const f = await fixture();
  try {
    const rows = f.candidate.publication.placements, first = rows[0]; if (!first) throw Error('NEUTRAL_PUBLICATION_REQUIRED');
    const placements = mode === 'omitted' ? [] : mode === 'duplicated' ? [first, first] : mode === 'foreign' ? [{ ...first, nodeId: 'gateway.foreign' }] : rows;
    const candidate = { ...f.candidate, publication: { ...f.candidate.publication, placements }, frame: { ...f.candidate.frame, changedArtifactCount: mode === 'count' ? 0 : placements.length } };
    seam.candidates.set(candidate, candidate);
    await expect(prepareLocalDevQueryRuntimeArtifactSet(f.baseline, candidate, f.graph, f.input)).rejects.toThrow('check=membership');
  } finally { await f.close(); }
});
it('refuses copied/trapping set handles without inspecting token fields', async () => {
  const f = await fixture();
  try {
    const token = await f.prepare(); let reads = 0;
    const trapped = new Proxy(token, { get() { reads++; throw Error('NEUTRAL_NO_FIELD_READ'); } });
    for (const value of [{ ...token }, trapped, undefined]) await expect(reproveLocalDevQueryRuntimeArtifactSet(value)).rejects.toThrow('check=origin');
    expect(reads).toBe(0);
    await expect(prepareLocalDevQueryRuntimeArtifactSet({ ...f.baseline }, f.candidate, f.graph, f.input)).rejects.toThrow('NEUTRAL_BASELINE_ORIGIN');
    await expect(prepareLocalDevQueryRuntimeArtifactSet(f.baseline, { ...f.candidate }, f.graph, f.input)).rejects.toThrow('NEUTRAL_CANDIDATE_ORIGIN');
  } finally { await f.close(); }
});
it('joins both owners again and refuses release while the other owner is being reproved', async () => {
  const f = await fixture();
  try { seam.afterCandidate = () => { seam.baselines.delete(f.baseline); }; await expect(f.prepare()).rejects.toThrow('NEUTRAL_BASELINE_ORIGIN'); }
  finally { await f.close(); }
});
it('re-enters the real changed-publication pin rather than trusting a stored output-set token', async () => {
  const f = await fixture();
  try {
    const token = await f.prepare(), changed = f.candidate.publication.placements[0]; if (!changed) throw Error('NEUTRAL_CHANGED_REQUIRED');
    await writeFile(changed.placement.entrypoint, 'tampered', { mode: 0o600 });
    await expect(reproveLocalDevQueryRuntimeArtifactSet(token)).rejects.toThrow('check=storage');
  } finally { await f.close(); }
});
it.each(['private-file', 'credential'] as const)('refuses %s changed input behind an inert baseline origin', async mode => {
  const f = await fixture();
  try {
    const before = seam.baselines.get(f.baseline); if (!before) throw Error('NEUTRAL_BASELINE_REQUIRED');
    const processes = before.workloads.processes.map(process => process.artifact.role !== 'reactive' ? process : {
      ...process, ...(mode === 'private-file' ? { configuration: [{ implementationId: 'neutral', environmentName: 'NEUTRAL_PRIVATE', value: '/neutral/private-file', delivery: 'privateFile' as const }] }
        : { privateCredentials: [{ implementationId: 'neutral', runtimeDigest: hash('runtime'), proofDigest: hash('proof'), aliases: ['neutral'] }] }),
    }); // typecast: Negative metadata seam preserves the closed private-file discriminator; no private file or credential proof is created.
    seam.baselines.set(f.baseline, { ...before, workloads: { ...before.workloads, processes } });
    await expect(f.prepare()).rejects.toThrow('check=private-input');
  } finally { await f.close(); }
});
it('refuses an entry absent from the supplied published file table', async () => {
  const f = await fixture();
  try {
    const placements = f.candidate.publication.placements.map(row => ({ ...row, files: { ...row.files,
      files: row.files.files.filter(file => file.path !== 'runtime.mjs') } }));
    const candidate = { ...f.candidate, publication: { ...f.candidate.publication, placements } }; seam.candidates.set(candidate, candidate);
    await expect(prepareLocalDevQueryRuntimeArtifactSet(f.baseline, candidate, f.graph, f.input)).rejects.toThrow('check=entrypoint');
  } finally { await f.close(); }
});
it('refuses a missing selected gateway in the complete native baseline', async () => {
  const f = await fixture();
  try {
    const before = seam.baselines.get(f.baseline); if (!before) throw Error('NEUTRAL_BASELINE_REQUIRED');
    seam.baselines.set(f.baseline, { ...before, workloads: { ...before.workloads, processes: before.workloads.processes.filter(row => row.artifact.role === 'http') } });
    await expect(f.prepare()).rejects.toThrow('check=membership');
  } finally { await f.close(); }
});
it('refuses a superseded warm candidate during the final baseline reproof', async () => {
  const f = await fixture();
  try {
    const token = await f.prepare(); seam.afterBaseline = () => { seam.candidates.delete(f.candidate); };
    await expect(reproveLocalDevQueryRuntimeArtifactSet(token)).rejects.toThrow('NEUTRAL_CANDIDATE_ORIGIN');
  } finally { await f.close(); }
});

it('projects the complete artifact data set with real changed container metadata and identical untouched objects', async () => {
  const f = await fixture();
  try {
    const token = await f.prepare();
    expect(token).toEqual({ kind: 'query-runtime-artifact-set-candidate', memberCount: 2 });
    const artifacts = await reproveLocalDevQueryRuntimeArtifactSet(token);
    const original = f.workloads.processes.find(row => row.artifact.role === 'reactive')?.artifact;
    const changed = artifacts.find(row => row.role === 'reactive'), stable = artifacts.find(row => row.role === 'http');
    expect(stable).toBe(f.workloads.processes.find(row => row.artifact.role === 'http')?.artifact);
    expect(changed?.source).toBe(f.candidate.publication.placements[0]?.placement.entrypoint);
    expect(changed?.digest).toBe(hash('export const after=true;'));
    expect(changed?.container?.image).not.toBe(original?.container?.image);
    expect(changed?.container?.executionFiles?.files.map(row => row.kind).sort()).toEqual(['dockerfile', 'dockerignore', 'entrypoint']);
    expect(changed?.databaseConsumerNodeIds).toBe(original?.databaseConsumerNodeIds);
    expect(changed?.frameworkCredentials).toBe(original?.frameworkCredentials);
    expect(Object.isFrozen(artifacts)).toBe(true);
  } finally { await f.close(); }
});
it('refuses copied artifact data tokens and released owners without reading untrusted fields', async () => {
  const f = await fixture();
  try {
    const token = await f.prepare(); let reads = 0;
    const trapped = new Proxy(token, { get() { reads++; throw Error('NEUTRAL_NO_FIELD_READ'); } });
    for (const value of [{ ...token }, trapped, undefined]) await expect(reproveLocalDevQueryRuntimeArtifactSet(value)).rejects.toThrow('check=origin');
    expect(reads).toBe(0); seam.baselines.delete(f.baseline);
    await expect(reproveLocalDevQueryRuntimeArtifactSet(token)).rejects.toThrow('NEUTRAL_BASELINE_ORIGIN');
  } finally { await f.close(); }
});
it('rechecks actual changed files before returning a previously projected artifact set', async () => {
  const f = await fixture();
  try {
    const token = await f.prepare(), row = f.candidate.publication.placements[0];
    if (!row) throw Error('NEUTRAL_CHANGED_REQUIRED'); await writeFile(row.placement.entrypoint, 'tamper', { mode: 0o600 });
    await expect(reproveLocalDevQueryRuntimeArtifactSet(token)).rejects.toThrow('check=storage');
  } finally { await f.close(); }
});

it('joins complete byte owners again after strict metadata reads before returning an artifact candidate', async () => {
  const f = await fixture();
  try {
    seam.afterMetadata = () => { seam.baselines.delete(f.baseline); };
    await expect(f.prepare()).rejects.toThrow('NEUTRAL_BASELINE_ORIGIN');
  } finally { await f.close(); }
});


it('uses one fresh owner corridor around real metadata projection without retaining a proof between calls', async () => {
  const f = await fixture();
  try {
    const token = await f.prepare();
    seam.baselineReads = 0; seam.candidateReads = 0;
    const artifacts = await reproveLocalDevQueryRuntimeArtifactSet(token);
    expect(artifacts.find(row => row.role === 'reactive')?.digest).toBe(hash('export const after=true;'));
    expect(seam.baselineReads).toBe(2); expect(seam.candidateReads).toBe(2);
    // A second call must perform fresh reads, rather than reuse the corridor.
    await reproveLocalDevQueryRuntimeArtifactSet(token);
    expect(seam.baselineReads).toBe(4); expect(seam.candidateReads).toBe(4);
    const changed = f.candidate.publication.placements[0]; if (!changed) throw Error('NEUTRAL_CHANGED_REQUIRED');
    await writeFile(changed.placement.entrypoint, 'changed after proof', { mode: 0o600 });
    await expect(reproveLocalDevQueryRuntimeArtifactSet(token)).rejects.toThrow('check=storage');
  } finally { await f.close(); }
});
// typecast: Closed inert fault-case vocabulary; no production narrowing or authority.
it.each(['baseline-release', 'candidate-superseded', 'published-byte-change', 'publication-release', 'private-input', 'membership-change'] as const)(
  'refuses %s during real metadata projection before returning the artifact set', async mode => {
    for (const route of ['projection', 'native-lowering']) {
    const f = await fixture();
    try {
      const artifacts = route === 'native-lowering' ? await f.prepare() : undefined;
      seam.afterMetadata = async () => {
        if (mode === 'baseline-release') seam.baselines.delete(f.baseline);
        else if (mode === 'candidate-superseded') seam.candidates.delete(f.candidate);
        else if (mode === 'published-byte-change') {
          const changed = f.candidate.publication.placements[0]; if (!changed) throw Error('NEUTRAL_CHANGED_REQUIRED');
          await writeFile(changed.placement.entrypoint, 'changed during projection', { mode: 0o600 });
        } else if (mode === 'publication-release') f.candidate.publication.release();
        else if (mode === 'private-input') {
          const before = seam.baselines.get(f.baseline); if (!before) throw Error('NEUTRAL_BASELINE_REQUIRED');
          seam.baselines.set(f.baseline, { ...before, workloads: { ...before.workloads, processes: before.workloads.processes.map(process =>
            process.artifact.role === 'reactive' ? { ...process, privateCredentials: [{ implementationId: 'neutral', runtimeDigest: hash('runtime'), proofDigest: hash('proof'), aliases: ['neutral'] }] } : process) } });
        } else seam.candidates.set(f.candidate, { ...f.candidate, frame: { ...f.candidate.frame, changedArtifactCount: 0 } });
      };
      const expected = mode === 'baseline-release' ? 'NEUTRAL_BASELINE_ORIGIN' : mode === 'candidate-superseded' ? 'NEUTRAL_CANDIDATE_ORIGIN'
        : mode === 'private-input' ? 'check=private-input' : mode === 'membership-change' ? 'check=membership'
          : mode === 'published-byte-change' && route === 'native-lowering' ? 'LOCAL_RUNTIME_LAUNCH_SOURCE_CHANGED'
          : mode === 'publication-release' ? 'check=released' : 'check=storage';
      await expect(route === 'native-lowering' ? prepareLocalDevQueryNativeRuntime(artifacts) : f.prepare()).rejects.toThrow(expected);
      expect(seam.parseCalls).toBe(0);
    } finally { await f.close(); }
    }
  });
it.each(['baseline-release', 'candidate-superseded', 'published-byte-change'])(
  'rechecks final owners after actual launch-file proof for %s before native preflight', async mode => {
    const f = await fixture();
    try {
      const artifacts = await f.prepare();
      seam.afterLaunch = async () => {
        if (mode === 'baseline-release') seam.baselines.delete(f.baseline);
        else if (mode === 'candidate-superseded') seam.candidates.delete(f.candidate);
        else {
          const changed = f.candidate.publication.placements[0]; if (!changed) throw Error('NEUTRAL_CHANGED_REQUIRED');
          await writeFile(changed.placement.entrypoint, 'changed after launch proof', { mode: 0o600 });
        }
      };
      const expected = mode === 'baseline-release' ? 'NEUTRAL_BASELINE_ORIGIN'
        : mode === 'candidate-superseded' ? 'NEUTRAL_CANDIDATE_ORIGIN' : 'check=storage';
      await expect(prepareLocalDevQueryNativeRuntime(artifacts)).rejects.toThrow(expected);
      // Rejection alone is insufficient: an omitted final proof could let the
      // next lowering catch this only AFTER the first preflight had begun.
      expect(seam.parseCalls).toBe(0);
    } finally { await f.close(); }
  });
it('does not derive metadata after an initial owner refusal', async () => {
  const f = await fixture();
  try {
    let metadataRead = false;
    seam.afterMetadata = () => { metadataRead = true; }; seam.candidates.delete(f.candidate);
    await expect(f.prepare()).rejects.toThrow('NEUTRAL_CANDIDATE_ORIGIN');
    expect(metadataRead).toBe(false);
  } finally { await f.close(); }
});

it('keeps fixed raw lowering separate from native preflight/candidate authority and proves fresh owners on every call', async () => {
  const f = await fixture();
  try {
    const artifacts = await f.prepare();
    seam.baselineReads = 0; seam.candidateReads = 0;
    const observation = createCompilationObservation();
    const lowered = await observation.run(() => reproveLocalDevQueryRuntimeArtifactSetLowering(artifacts));
    expect(observation.snapshot().phases.filter(row =>
      row.phase === 'query-output-candidate-proof' || row.phase === 'query-native-artifact-metadata' || row.phase === 'query-native-launch-proof'
    )).toEqual([
      expect.objectContaining({ phase: 'query-output-candidate-proof', calls: 2, active: 0, failures: 0 }),
      expect.objectContaining({ phase: 'query-native-artifact-metadata', calls: 1, active: 0, failures: 0 }),
      expect.objectContaining({ phase: 'query-native-launch-proof', calls: 1, active: 0, failures: 0 }),
    ]);
    expect(isIssuedLocalRuntimeWorkloadContributions(lowered.workloads)).toBe(true);
    const changed = f.workloads.processes.find(row => row.artifact.role === 'reactive'); if (!changed) throw Error('NEUTRAL_CHANGED_REQUIRED');
    expect(lowered.changedIds).toEqual([applicationRuntimeArtifactId(changed.artifact)]);
    expect(seam.baselineReads).toBe(2); expect(seam.candidateReads).toBe(2); expect(seam.parseCalls).toBe(0);
    await expect(reproveLocalDevQueryNativeRuntime(lowered.workloads)).rejects.toThrow('check=origin');
    await expect(captureLocalDevQueryNativeRuntimeBytes(lowered.workloads)).rejects.toThrow('check=origin');
    await reproveLocalDevQueryRuntimeArtifactSetLowering(artifacts);
    expect(seam.baselineReads).toBe(4); expect(seam.candidateReads).toBe(4);
    let reads = 0; const trapped = new Proxy(artifacts, { get() { reads++; throw Error('NEUTRAL_NO_READ'); } });
    for (const value of [{ ...artifacts }, trapped, undefined]) await expect(reproveLocalDevQueryRuntimeArtifactSetLowering(value)).rejects.toThrow('check=origin');
    expect(reads).toBe(0); expect(seam.parseCalls).toBe(0);
    const candidate = await prepareLocalDevQueryNativeRuntime(artifacts);
    expect(seam.parseCalls).toBe(1); await expect(reproveLocalDevQueryNativeRuntime(candidate)).resolves.toBeDefined();
  } finally { await f.close(); }
});

it('returns native binding from the same complete lowering reproof without reprojecting artifacts', async () => {
  const f = await fixture();
  try {
    const set = await f.prepare();
    const token = await prepareLocalDevQueryNativeRuntime(set);
    const root = await reproveLocalDevQueryNativeRuntime(token);
    seam.baselineReads = 0; seam.candidateReads = 0;
    const bound = await reproveLocalDevQueryNativeRuntimeBinding(token);
    expect(bound.workloads).toBe(root);
    expect(bound.baseline).toBe(f.baseline);
    expect(bound.graph).toBe(f.graph);
    expect(bound.queryNodeId).toBe(f.candidate.parentBody.queryNodeId);
    expect(seam.baselineReads).toBe(2);
    expect(seam.candidateReads).toBe(2);

    // A candidate superseded during the real launch proof must still fail the
    // final owner check before the same binding can be returned again.
    seam.afterLaunch = () => { seam.candidates.delete(f.candidate); };
    await expect(reproveLocalDevQueryNativeRuntimeBinding(token)).rejects.toThrow('NEUTRAL_CANDIDATE_ORIGIN');
  } finally { await f.close(); }
});

it('lowers the actual projected bytes through the selected native owner and preserves sibling process props', async () => {
  const f = await fixture();
  try {
    const artifacts = await f.prepare();
    const token = await prepareLocalDevQueryNativeRuntime(artifacts);
    expect(token).toEqual({ kind: 'native-query-runtime-candidate', memberCount: 2, changedCount: 1 });
    expect(seam.parseCalls).toBe(1); // Only the changed member; parser is an explicit inert seam.
    const next = await reproveLocalDevQueryNativeRuntime(token);
    expect(isIssuedLocalRuntimeWorkloadContributions(next)).toBe(true);
    const oldChanged = f.workloads.processes.find(row => row.artifact.role === 'reactive');
    const changed = next.processes.find(row => row.artifact.role === 'reactive');
    const oldSibling = f.workloads.processes.find(row => row.artifact.role === 'http');
    const sibling = next.processes.find(row => row.artifact.role === 'http');
    expect(sibling).toEqual(oldSibling); expect(sibling?.artifact).toStrictEqual(oldSibling?.artifact);
    expect(changed?.props.sourceArtifact.path).toBe(f.candidate.publication.placements[0]?.placement.entrypoint);
    expect(changed?.props.configurationDigest).not.toBe(oldChanged?.props.configurationDigest);
    expect(changed?.props.healthUrl).toBe(oldChanged?.props.healthUrl);
    expect(changed?.dependencyNodeIds).toEqual(oldChanged?.dependencyNodeIds);
    if (!changed || !sibling || !oldSibling) throw Error('NEUTRAL_NATIVE_MEMBERS_REQUIRED');
    expect(await localRuntimeLaunchRestartIdentity(next, changed.props)).toMatch(/^sha256:[a-f0-9]{64}$/u);
    const siblingIdentity = await localRuntimeLaunchRestartIdentity(f.workloads, oldSibling.props);
    expect(siblingIdentity).toMatch(/^sha256:[a-f0-9]{64}$/u);
    expect(await localRuntimeLaunchRestartIdentity(next, sibling.props)).toBe(siblingIdentity);
    expect(await reproveLocalDevQueryNativeRuntime(token)).toBe(next);
    await writeFile(sibling.artifact.source, 'tampered');
    await expect(localRuntimeLaunchRestartIdentity(next, sibling.props)).rejects.toThrow();
  } finally { await f.close(); }
});
it('native preparation refuses a copied artifact-set origin before reading any fields', async () => {
  const f = await fixture();
  try {
    const artifacts = await f.prepare(); let reads = 0;
    const trapped = new Proxy(artifacts, { get() { reads++; throw Error('NEUTRAL_NO_READ'); } });
    for (const value of [{ ...artifacts }, trapped, undefined]) await expect(prepareLocalDevQueryNativeRuntime(value)).rejects.toThrow('check=origin');
    expect(reads).toBe(0); expect(seam.parseCalls).toBe(0);
  } finally { await f.close(); }
});
it('native preparation preserves parser refusal and rechecks both owners after parsing', async () => {
  const f = await fixture();
  try {
    const artifacts = await f.prepare();
    seam.refuseParse = true; await expect(prepareLocalDevQueryNativeRuntime(artifacts)).rejects.toThrow('NEUTRAL_PARSE_REFUSED');
    seam.refuseParse = false; seam.duringParse = () => { seam.candidates.delete(f.candidate); };
    await expect(prepareLocalDevQueryNativeRuntime(artifacts)).rejects.toThrow('NEUTRAL_CANDIDATE_ORIGIN');
  } finally { await f.close(); }
});
it('native tokens refuse copying, release and tampered published files on reuse', async () => {
  const f = await fixture();
  try {
    const token = await prepareLocalDevQueryNativeRuntime(await f.prepare()); let reads = 0;
    const trapped = new Proxy(token, { get() { reads++; throw Error('NEUTRAL_NO_READ'); } });
    for (const value of [{ ...token }, trapped, undefined]) await expect(reproveLocalDevQueryNativeRuntime(value)).rejects.toThrow('check=origin');
    expect(reads).toBe(0);
    const changed = f.candidate.publication.placements[0]; if (!changed) throw Error('NEUTRAL_PUBLICATION_REQUIRED');
    await writeFile(changed.placement.entrypoint, 'tampered');
    await expect(reproveLocalDevQueryNativeRuntime(token)).rejects.toThrow('check=storage');
    seam.baselines.delete(f.baseline); await expect(reproveLocalDevQueryNativeRuntime(token)).rejects.toThrow('NEUTRAL_BASELINE_ORIGIN');
  } finally { await f.close(); }
});
it('refuses an unrecorded outside-context candidate member before parser use', async () => {
  const f = await fixture();
  try {
    const changed = f.candidate.publication.placements[0]; if (!changed) throw Error('NEUTRAL_PUBLICATION_REQUIRED');
    const token = await f.prepare();
    await writeFile(join(changed.placement.directory, 'foreign.mjs'), 'export const x=1;');
    await expect(prepareLocalDevQueryNativeRuntime(token)).rejects.toThrow('check=storage');
    expect(seam.parseCalls).toBe(0);
  } finally { await f.close(); }
});

it.each([0, 1])('refuses a retained allocation change for member index %i', async index => {
  const f = await fixture();
  try {
    const artifacts = await f.prepare();
    const lowering = seam.lowering.get(f.baseline); if (!lowering) throw Error('NEUTRAL_LOWERING_REQUIRED');
    seam.lowering.set(f.baseline, { ...lowering, ports: lowering.ports.map((port, i) => i === index ? { ...port, port: port.port + 10 } : port) });
    await expect(prepareLocalDevQueryNativeRuntime(artifacts)).rejects.toThrow(index === 0 ? 'check=topology' : 'check=unchanged-process');
    expect(seam.parseCalls).toBe(0);
  } finally { await f.close(); }
});
it.each(['import fs from "node:fs"; export const x=fs;', 'export const x=process.cwd();', 'export const x=require("path");'])(
  'refuses actual correctly published location-sensitive source: %s', async source => {
    const f = await fixture(source);
    try {
      const artifacts = await f.prepare();
      await expect(prepareLocalDevQueryNativeRuntime(artifacts)).rejects.toThrow('check=resolver');
      expect(seam.parseCalls).toBe(0);
    } finally { await f.close(); }
  });
it('advances only the changed query digest in real selected connection provenance', async () => {
  const f = await fixture();
  try {
    const token = await prepareLocalDevQueryNativeRuntime(await f.prepare());
    const next = await reproveLocalDevQueryNativeRuntime(token);
    expect(next.connections.length).toBeGreaterThan(0);
    expect(next.connections).toEqual(f.workloads.connections.map(connection => ({ ...connection, consumers: connection.consumers.map(consumer => ({
      ...consumer, artifactDigest: hash('export const after=true;'),
    })) })));
    expect(next.requirementsDigest).toBe(f.workloads.requirementsDigest); expect(next.graphDigest).toBe(f.workloads.graphDigest);
  } finally { await f.close(); }
});

it('does not promote a real nominal warm lowering to cold completion, retained Ready or API validation', async () => {
  const f = await fixture();
  try {
    const token = await prepareLocalDevQueryNativeRuntime(await f.prepare());
    const next = await reproveLocalDevQueryNativeRuntime(token);
    expect(isIssuedLocalRuntimeWorkloadContributions(next)).toBe(true);
    await expect(captureLocalRuntimeNativeBaseline(next, f.graph)).rejects.toThrow('check=origin');
    await expect(assertApiLocalApplicationRuntimeConfiguration(next)).rejects.toThrow('NATIVE_PRIVATE_CONFIGURATION_GENERATION_UNISSUED');
    expect(() => Reflect.apply(localRuntimeCompilerGenerationCompletion, undefined, [next])).toThrow('LOCAL_RUNTIME_GENERATION_COMPLETION_UNISSUED');
    expect(seam.parseCalls).toBe(1); // No second parser grants authority after the refused API lookup.
  } finally { await f.close(); }
});


it('keeps complete historical artifact bytes after supersession without restoring prospective source authority', async () => {
  const f = await fixture();
  try {
    const set = await f.prepare(), expected = await reproveLocalDevQueryRuntimeArtifactSet(set);
    const reference = await captureLocalDevQueryRuntimeArtifactBytes(set);
    expect(reference).toEqual({ kind: 'historical-query-runtime-artifact-bytes', memberCount: 2 });
    seam.candidates.delete(f.candidate);
    await expect(reproveLocalDevQueryRuntimeArtifactSet(set)).rejects.toThrow('NEUTRAL_CANDIDATE_ORIGIN');
    expect(await reproveLocalDevQueryRuntimeArtifactBytes(reference)).toBe(expected);
    const artifacts = await reproveLocalDevQueryRuntimeArtifactBytes(reference);
    expect(artifacts[1]).toBe(f.workloads.processes[1]?.artifact);
    await expect(captureLocalDevQueryRuntimeArtifactBytes(set)).rejects.toThrow('NEUTRAL_CANDIDATE_ORIGIN');
    const closing = releaseLocalDevQueryRuntimeArtifactBytes(reference);
    expect(releaseLocalDevQueryRuntimeArtifactBytes(reference)).toBe(closing); await closing;
    expect(seam.releasedHistorical).toBe(1);
    await expect(reproveLocalDevQueryRuntimeArtifactBytes(reference)).rejects.toThrow('check=released');
  } finally { await f.close(); }
});
it('refuses copied historical artifact handles before reading fields and refuses original byte-owner loss', async () => {
  const f = await fixture();
  try {
    const reference = await captureLocalDevQueryRuntimeArtifactBytes(await f.prepare()); let reads = 0;
    const trapped = new Proxy(reference, { get() { reads++; throw Error('NEUTRAL_NO_READ'); } });
    for (const value of [{ ...reference }, trapped, undefined]) {
      await expect(reproveLocalDevQueryRuntimeArtifactBytes(value)).rejects.toThrow('check=origin');
      await expect(releaseLocalDevQueryRuntimeArtifactBytes(value)).rejects.toThrow('check=origin');
    }
    expect(reads).toBe(0); seam.baselines.delete(f.baseline);
    await expect(reproveLocalDevQueryRuntimeArtifactBytes(reference)).rejects.toThrow('NEUTRAL_BASELINE_ORIGIN');
    await releaseLocalDevQueryRuntimeArtifactBytes(reference);
  } finally { await f.close(); }
});
it('historical artifact bytes still refuse actual published-file tampering', async () => {
  const f = await fixture();
  try {
    const reference = await captureLocalDevQueryRuntimeArtifactBytes(await f.prepare());
    const changed = f.candidate.publication.placements[0]; if (!changed) throw Error('NEUTRAL_PUBLICATION_REQUIRED');
    await writeFile(changed.placement.entrypoint, 'tampered');
    await expect(reproveLocalDevQueryRuntimeArtifactBytes(reference)).rejects.toThrow('check=storage');
    await releaseLocalDevQueryRuntimeArtifactBytes(reference);
  } finally { await f.close(); }
});
it('historical artifact release joins accepted strict metadata I/O before releasing publication accounting', async () => {
  const f = await fixture(); let release: () => void = () => {}, entered: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; }), reading = new Promise<void>(resolve => { entered = resolve; });
  let checking: Promise<unknown> | undefined;
  try {
    const reference = await captureLocalDevQueryRuntimeArtifactBytes(await f.prepare());
    seam.afterMetadata = async () => { entered(); await held; };
    checking = reproveLocalDevQueryRuntimeArtifactBytes(reference); void checking.catch(() => {}); await reading;
    await expect(reproveLocalDevQueryRuntimeArtifactBytes(reference)).rejects.toThrow('check=busy');
    let joined = false; const closing = releaseLocalDevQueryRuntimeArtifactBytes(reference).then(() => { joined = true; });
    await Promise.resolve(); expect(joined).toBe(false); expect(seam.releasedHistorical).toBe(0);
    release(); await expect(checking).rejects.toThrow('check=released'); await closing;
    expect(joined).toBe(true); expect(seam.releasedHistorical).toBe(1);
  } finally { release(); await checking?.catch(() => {}); await f.close(); }
});
it('drops only newly captured publication accounting when source authority is lost during capture', async () => {
  const f = await fixture();
  try {
    const set = await f.prepare();
    // The first projection succeeds; the second projection loses its origin
    // after a real metadata read. The historical publication handle must unwind.
    seam.afterMetadata = () => { seam.afterMetadata = () => { seam.candidates.delete(f.candidate); }; };
    await expect(captureLocalDevQueryRuntimeArtifactBytes(set)).rejects.toThrow('NEUTRAL_CANDIDATE_ORIGIN');
    expect(seam.releasedHistorical).toBe(1); expect(seam.baselines.has(f.baseline)).toBe(true);
  } finally { await f.close(); }
});


it('holds exact historical native bytes across supersession without acquiring another API grant', async () => {
  const f = await fixture();
  try {
    const candidate = await prepareLocalDevQueryNativeRuntime(await f.prepare());
    const expected = await reproveLocalDevQueryNativeRuntime(candidate), reference = await captureLocalDevQueryNativeRuntimeBytes(candidate);
    expect(reference).toEqual({ kind: 'historical-native-query-runtime-bytes', memberCount: 2 });
    seam.candidates.delete(f.candidate);
    await expect(reproveLocalDevQueryNativeRuntime(candidate)).rejects.toThrow('NEUTRAL_CANDIDATE_ORIGIN');
    const native = await reproveLocalDevQueryNativeRuntimeBytes(reference); expect(native).toBe(expected);
    expect(isIssuedLocalRuntimeWorkloadContributions(native)).toBe(true);
    await expect(assertApiLocalApplicationRuntimeConfiguration(native)).rejects.toThrow('NATIVE_PRIVATE_CONFIGURATION_GENERATION_UNISSUED');
    await expect(captureLocalRuntimeNativeBaseline(native, f.graph)).rejects.toThrow('check=origin');
    expect(() => Reflect.apply(localRuntimeCompilerGenerationCompletion, undefined, [native])).toThrow('LOCAL_RUNTIME_GENERATION_COMPLETION_UNISSUED');
    await expect(captureLocalDevQueryNativeRuntimeBytes(candidate)).rejects.toThrow('NEUTRAL_CANDIDATE_ORIGIN');
    const closing = releaseLocalDevQueryNativeRuntimeBytes(reference); expect(releaseLocalDevQueryNativeRuntimeBytes(reference)).toBe(closing); await closing;
    await expect(reproveLocalDevQueryNativeRuntimeBytes(reference)).rejects.toThrow('check=released');
  } finally { await f.close(); }
});
it('historical native handles refuse copies and actual byte drift', async () => {
  const f = await fixture();
  try {
    const candidate = await prepareLocalDevQueryNativeRuntime(await f.prepare());
    const reference = await captureLocalDevQueryNativeRuntimeBytes(candidate); let reads = 0;
    const proxy = new Proxy(reference, { get() { reads++; throw Error('NEUTRAL_NO_READ'); } });
    for (const value of [{ ...reference }, proxy, undefined]) {
      await expect(reproveLocalDevQueryNativeRuntimeBytes(value)).rejects.toThrow('check=origin');
      await expect(releaseLocalDevQueryNativeRuntimeBytes(value)).rejects.toThrow('check=origin');
    }
    expect(reads).toBe(0);
    const entry = f.candidate.publication.placements[0]?.placement.entrypoint; if (!entry) throw Error('NEUTRAL_ENTRY_REQUIRED');
    await writeFile(entry, 'tampered'); await expect(reproveLocalDevQueryNativeRuntimeBytes(reference)).rejects.toThrow('check=storage');
    await releaseLocalDevQueryNativeRuntimeBytes(reference);
  } finally { await f.close(); }
});
it('historical native release joins accepted strict artifact reads before freeing its accounting', async () => {
  const f = await fixture(); let release: () => void = () => {}, entered: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; }), reading = new Promise<void>(resolve => { entered = resolve; });
  let checking: Promise<unknown> | undefined;
  try {
    const candidate = await prepareLocalDevQueryNativeRuntime(await f.prepare());
    const reference = await captureLocalDevQueryNativeRuntimeBytes(candidate);
    seam.afterMetadata = async () => { entered(); await held; };
    checking = reproveLocalDevQueryNativeRuntimeBytes(reference); void checking.catch(() => {}); await reading;
    let joined = false; const closing = releaseLocalDevQueryNativeRuntimeBytes(reference).then(() => { joined = true; });
    await Promise.resolve(); expect(joined).toBe(false); expect(seam.releasedHistorical).toBe(0);
    release(); await expect(checking).rejects.toThrow('check=released'); await closing;
    expect(joined).toBe(true); expect(seam.releasedHistorical).toBe(1);
  } finally { release(); await checking?.catch(() => {}); await f.close(); }
});


it('keeps prior byte accounting until the owning Ready fence commits its successor, then retires only that hold', async () => {
  const f = await fixture(), owner = createLocalDevQueryRuntimeByteLifetime(f.baseline, f.queryId, 2);
  try {
    const candidate = await prepareLocalDevQueryNativeRuntime(await f.prepare());
    const first = await owner.prepare(candidate), expected = await owner.reprovePrepared(first);
    let checks = 0; await owner.commitServingBytes(first, async () => { checks++; });
    expect(checks).toBe(2); expect(await owner.reproveServing(first)).toBe(expected);
    const second = await owner.prepare(candidate); expect(owner.observation().retainedRoots).toBe(2);
    const denied = new Error('NEUTRAL_CLAIM_FENCE_REFUSED');
    await expect(owner.commitServingBytes(second, async () => { throw denied; })).rejects.toBe(denied);
    expect(await owner.reproveServing(first)).toBe(expected); expect(seam.releasedHistorical).toBe(0);
    let release: () => void = () => {}, entered: () => void = () => {};
    const held = new Promise<void>(resolve => { release = resolve; }), readyFence = new Promise<void>(resolve => { entered = resolve; });
    const committing = owner.commitServingBytes(second, async () => { entered(); await held; }); await readyFence;
    expect(seam.releasedHistorical).toBe(0); expect(owner.observation()).toMatchObject({ servingRoots: 1, retainedRoots: 2 });
    release(); await committing;
    expect(owner.observation()).toMatchObject({ retainedRoots: 1, servingRoots: 1, retired: 1 });
    expect(seam.releasedHistorical).toBe(1); await expect(owner.reproveServing(first)).rejects.toThrow('check=state');
    expect(await owner.reproveServing(second)).toBe(expected);
    // Byte-owner serving accounting is not the API private-generation grant.
    await expect(assertApiLocalApplicationRuntimeConfiguration(expected)).rejects.toThrow('NATIVE_PRIVATE_CONFIGURATION_GENERATION_UNISSUED');
    await owner.commitServingBytes(second, async () => {}); expect(owner.observation().retired).toBe(1);
  } finally { await owner.close(); await f.close(); }
});
it('bounds retained roots and rejects foreign owner handles without reading their fields', async () => {
  const f = await fixture(), owner = createLocalDevQueryRuntimeByteLifetime(f.baseline, f.queryId, 1), other = createLocalDevQueryRuntimeByteLifetime(f.baseline, f.queryId, 1);
  try {
    const candidate = await prepareLocalDevQueryNativeRuntime(await f.prepare());
    const first = await owner.prepare(candidate); let reads = 0;
    const proxy = new Proxy(first, { get() { reads++; throw Error('NEUTRAL_NO_READ'); } });
    for (const value of [{ ...first }, proxy, undefined]) await expect(owner.reprovePrepared(value)).rejects.toThrow('check=origin');
    await expect(other.reprovePrepared(first)).rejects.toThrow('check=origin'); expect(reads).toBe(0);
    await expect(owner.prepare(candidate)).rejects.toThrow('check=capacity');
    expect(owner.observation().retainedRoots).toBe(1);
    await owner.close(); expect(owner.close()).toBe(owner.close());
    await expect(owner.prepare(candidate)).rejects.toThrow('check=closed'); await expect(owner.reprovePrepared(first)).rejects.toThrow('check=closed');
  } finally { await owner.close(); await other.close(); await f.close(); }
});
it('requires the exact same native baseline even for another individually valid query candidate', async () => {
  const f = await fixture(), other = await fixture(), owner = createLocalDevQueryRuntimeByteLifetime(f.baseline, f.queryId, 2);
  try {
    const foreign = await prepareLocalDevQueryNativeRuntime(await other.prepare());
    await expect(owner.prepare(foreign)).rejects.toThrow('check=origin');
    expect(owner.observation().retainedRoots).toBe(0); expect(seam.releasedHistorical).toBe(0);
  } finally { await owner.close(); await other.close(); await f.close(); }
});
it('serving historical bytes survive a later edit without allowing new-root preparation under stale source', async () => {
  const f = await fixture(), owner = createLocalDevQueryRuntimeByteLifetime(f.baseline, f.queryId, 2);
  try {
    const candidate = await prepareLocalDevQueryNativeRuntime(await f.prepare());
    const first = await owner.prepare(candidate), expected = await owner.reprovePrepared(first);
    await owner.commitServingBytes(first, async () => {}); seam.candidates.delete(f.candidate);
    expect(await owner.reproveServing(first)).toBe(expected);
    await expect(owner.prepare(candidate)).rejects.toThrow('NEUTRAL_CANDIDATE_ORIGIN');
    expect(owner.observation()).toMatchObject({ retainedRoots: 1, servingRoots: 1 });
  } finally { await owner.close(); await f.close(); }
});
it('byte lifetime close joins an accepted serving metadata read before releasing retained handles', async () => {
  const f = await fixture(), owner = createLocalDevQueryRuntimeByteLifetime(f.baseline, f.queryId, 2);
  let release: () => void = () => {}, entered: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; }), reading = new Promise<void>(resolve => { entered = resolve; });
  let checking: Promise<unknown> | undefined;
  try {
    const candidate = await prepareLocalDevQueryNativeRuntime(await f.prepare());
    const first = await owner.prepare(candidate); await owner.commitServingBytes(first, async () => {});
    seam.afterMetadata = async () => { entered(); await held; };
    checking = owner.reproveServing(first); void checking.catch(() => {}); await reading;
    const queued = owner.reproveServing(first); void queued.catch(() => {});
    await expect(owner.reproveServing(first)).rejects.toThrow('check=busy');
    let joined = false; const closing = owner.close().then(() => { joined = true; });
    await Promise.resolve(); expect(joined).toBe(false); expect(seam.releasedHistorical).toBe(0);
    release(); await expect(checking).rejects.toThrow('check=closed'); await expect(queued).rejects.toThrow('check=closed'); await closing;
    expect(joined).toBe(true); expect(owner.observation()).toMatchObject({ state: 'closed', retainedRoots: 0, servingRoots: 0 });
    expect(seam.releasedHistorical).toBe(1);
  } finally { release(); await checking?.catch(() => {}); await owner.close(); await f.close(); }
});
it('byte lifetime close during accepted preparation joins the read and drops only its new reference', async () => {
  const f = await fixture(), owner = createLocalDevQueryRuntimeByteLifetime(f.baseline, f.queryId, 2);
  let release: () => void = () => {}, entered: () => void = () => {};
  const held = new Promise<void>(resolve => { release = resolve; }), reading = new Promise<void>(resolve => { entered = resolve; });
  let preparing: Promise<unknown> | undefined;
  try {
    const candidate = await prepareLocalDevQueryNativeRuntime(await f.prepare());
    seam.afterMetadata = async () => { entered(); await held; };
    preparing = owner.prepare(candidate); void preparing.catch(() => {}); await reading;
    let joined = false; const closing = owner.close().then(() => { joined = true; });
    await Promise.resolve(); expect(joined).toBe(false);
    release(); await expect(preparing).rejects.toThrow('check=closed'); await closing;
    expect(owner.observation()).toMatchObject({ state: 'closed', retainedRoots: 0, pending: 0 });
  } finally { release(); await preparing?.catch(() => {}); await owner.close(); await f.close(); }
});
it.each([0, -1, 0.5, NaN, Infinity, 1025])('rejects invalid private byte-lifetime host capacity %s before any preparation', maximum => {
  expect(() => createLocalDevQueryRuntimeByteLifetime(undefined, 'unselected', maximum)).toThrow('check=policy');
});

it('rechecks both byte ownership and current source after the enclosing owner reads', async () => {
  const f = await fixture(), owner = createLocalDevQueryRuntimeByteLifetime(f.baseline, f.queryId, 2);
  try {
    const candidate = await prepareLocalDevQueryNativeRuntime(await f.prepare());
    const root = await owner.prepare(candidate);
    let historicalChecks = 0;
    seam.afterNativeByteProof = () => { historicalChecks++; };
    const expected = await owner.reprovePrepared(root, async () => {
      expect(historicalChecks).toBe(1);
      seam.afterNativeByteProof = () => { historicalChecks++; };
    });
    expect(historicalChecks).toBe(2);
    expect(await owner.reprovePrepared(root)).toBe(expected);

    await expect(owner.reprovePrepared(root, async () => {
      seam.candidates.delete(f.candidate);
    })).rejects.toThrow('NEUTRAL_CANDIDATE_ORIGIN');
    expect(owner.observation()).toMatchObject({ preparedRoots: 1, servingRoots: 0 });
    seam.candidates.set(f.candidate, f.candidate);

    const entrypoint = f.candidate.publication.placements[0]?.placement.entrypoint;
    if (!entrypoint) throw Error('NEUTRAL_ENTRY_REQUIRED');
    await expect(owner.reprovePrepared(root, async () => {
      await writeFile(entrypoint, 'tampered');
    })).rejects.toThrow('check=storage');
    expect(owner.observation()).toMatchObject({ preparedRoots: 1, servingRoots: 0 });
  } finally { await owner.close(); await f.close(); }
});

it('rechecks prospective source after historical bytes before allowing new-root use', async () => {
  const f = await fixture(), owner = createLocalDevQueryRuntimeByteLifetime(f.baseline, f.queryId, 2);
  try {
    const candidate = await prepareLocalDevQueryNativeRuntime(await f.prepare());
    const root = await owner.prepare(candidate);
    // Observe only after the actual historical byte proof completed, rather
    // than guessing how many metadata reads the implementation performs.
    seam.afterNativeByteProof = () => { seam.candidates.delete(f.candidate); };
    await expect(owner.reprovePrepared(root)).rejects.toThrow('NEUTRAL_CANDIDATE_ORIGIN');
    expect(owner.observation()).toMatchObject({ preparedRoots: 1, servingRoots: 0, retainedRoots: 1 });
    // Explicit inert post-Ready fence: byte bookkeeping may now retain this
    // already-committed generation, but cannot authorize another source issue.
    await owner.commitServingBytes(root, async () => {});
    expect(owner.observation().servingRoots).toBe(1);
    await expect(owner.prepare(candidate)).rejects.toThrow('NEUTRAL_CANDIDATE_ORIGIN');
    await expect(assertApiLocalApplicationRuntimeConfiguration(await owner.reproveServing(root))).rejects.toThrow('NATIVE_PRIVATE_CONFIGURATION_GENERATION_UNISSUED');
  } finally { await owner.close(); await f.close(); }
});

it('refuses another query selection under the same valid baseline instead of reverting prior edits', async () => {
  const f = await fixture('export const after=true;', true), owner = createLocalDevQueryRuntimeByteLifetime(f.baseline, f.queryId, 2);
  try {
    const otherQuery = f.graph.nodes.find(row => row.kind === 'query' && row.id !== f.queryId); if (!otherQuery) throw Error('NEUTRAL_SECOND_QUERY_REQUIRED');
    const candidate = { ...f.candidate, parentBody: { ...f.candidate.parentBody, queryNodeId: otherQuery.id } }; seam.candidates.set(candidate, candidate);
    const native = await prepareLocalDevQueryNativeRuntime(await prepareLocalDevQueryRuntimeArtifactSet(f.baseline, candidate, f.graph, f.input));
    expect(isIssuedLocalRuntimeWorkloadContributions(await reproveLocalDevQueryNativeRuntime(native))).toBe(true);
    await expect(owner.prepare(native)).rejects.toThrow('check=selection');
    expect(owner.observation()).toMatchObject({ retainedRoots: 0, servingRoots: 0 });
    expect(seam.releasedHistorical).toBe(0);
  } finally { await owner.close(); await f.close(); }
});

it('repeated serving byte reproofs do not spend preparation capacity', async () => {
  const f = await fixture(), owner = createLocalDevQueryRuntimeByteLifetime(f.baseline, f.queryId, 2);
  try {
    const candidate = await prepareLocalDevQueryNativeRuntime(await f.prepare());
    const first = await owner.prepare(candidate); await owner.commitServingBytes(first, async () => {});
    expect(owner.observation().acceptedPreparations).toBe(1);
    for (let i = 0; i < 3; i++) await owner.reproveServing(first);
    await owner.commitServingBytes(first, async () => {});
    expect(owner.observation()).toMatchObject({ acceptedPreparations: 1, retainedRoots: 1, servingRoots: 1, pending: 0 });
    await owner.prepare(candidate); expect(owner.observation().acceptedPreparations).toBe(2);
  } finally { await owner.close(); await f.close(); }
});

it('post-Ready byte accounting accepts a committed generation after an unsubmitted edit while new issuance refuses', async () => {
  const f = await fixture(), owner = createLocalDevQueryRuntimeByteLifetime(f.baseline, f.queryId, 2);
  try {
    const candidate = await prepareLocalDevQueryNativeRuntime(await f.prepare());
    const first = await owner.prepare(candidate); await owner.commitServingBytes(first, async () => {});
    const committed = await owner.prepare(candidate); await owner.reprovePrepared(committed);
    // The real API's Ready commit is an explicit inert seam here. A later
    // unsubmitted edit only supersedes prospective preparation authority.
    seam.candidates.delete(f.candidate);
    await expect(owner.reprovePrepared(committed)).rejects.toThrow('NEUTRAL_CANDIDATE_ORIGIN');
    let checks = 0; await expect(owner.commitServingBytes(committed, async () => { checks++; })).resolves.toBeUndefined();
    expect(checks).toBe(2); expect(owner.observation()).toMatchObject({ retainedRoots: 1, servingRoots: 1, retired: 1 });
    expect(isIssuedLocalRuntimeWorkloadContributions(await owner.reproveServing(committed))).toBe(true);
    await expect(owner.prepare(candidate)).rejects.toThrow('NEUTRAL_CANDIDATE_ORIGIN');
  } finally { await owner.close(); await f.close(); }
});


it('discards only joined unissued preparations, recovering capacity without releasing serving bytes', async () => {
  const f = await fixture(), owner = createLocalDevQueryRuntimeByteLifetime(f.baseline, f.queryId, 2);
  try {
    const candidate = await prepareLocalDevQueryNativeRuntime(await f.prepare());
    const serving = await owner.prepare(candidate); await owner.commitServingBytes(serving, async () => {});
    const unused = await owner.prepare(candidate);
    await expect(owner.discardPrepared(serving)).rejects.toThrow('check=state');
    await owner.discardPrepared(unused); await owner.discardPrepared(unused);
    expect(owner.observation()).toMatchObject({ retainedRoots: 1, servingRoots: 1, retired: 1 });
    expect(seam.releasedHistorical).toBe(1);
    await expect(owner.reprovePrepared(unused)).rejects.toThrow('check=state');
    const replacement = await owner.prepare(candidate);
    expect(owner.observation().retainedRoots).toBe(2);
    await owner.discardPrepared(replacement); expect(seam.releasedHistorical).toBe(2);
    await expect(owner.reproveServing(serving)).resolves.toBeDefined();
  } finally { await owner.close(); await f.close(); }
});
