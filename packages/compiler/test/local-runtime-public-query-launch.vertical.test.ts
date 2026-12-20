// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Public gateway façade stays with ApplicationHost; this process executes only
// its query children. Real graph and nominal lowering; labelled JS, no effects.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import * as files from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { applicationRuntimeEndpointEnvironmentName, validateApplicationRuntimeArtifact, type ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { expect, it, vi } from 'vitest';
import { composition } from '../../server/test/fixtures/m2-authenticated-query-application.js';
import { applicationGraphForComposition, applicationImplementationPlansForComposition } from '../src/pipeline/application-artifacts.js';
import { applicationDeploymentGraphForImplementationPlan } from '@archimancy/deployment-compiler';
import { neutralQueryProducerLowering } from './fixtures/m2-query-producer-lowering.js';
import { emitGeneratedApplicationContainer } from '../src/application-containers/index.js';
import { captureGeneratedRuntimeModuleClosure } from '../src/application-containers/module-closure.js';
import { captureLocalRuntimeLaunchIdentity, captureLocalRuntimeQueryLaunchContext } from '../src/local-runtime-launch-identity.js';
import * as executionFiles from '../src/application-containers/execution-files.js';
import * as locationScreens from '../src/local-runtime-module-location.js';
import { createCompilationObservation } from '../src/pipeline/compilation-observation.js';

vi.mock('node:fs/promises', { spy: true });

async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-public-query-launch-')));
  const authored = applicationGraphForComposition(composition);
  const plan = applicationImplementationPlansForComposition(composition)?.plans.find(row => row.profile.id === 'local');
  if (!authored || !plan) throw Error('NEUTRAL_GRAPH_REQUIRED');
  const graph = applicationDeploymentGraphForImplementationPlan(authored, plan);
  const artifacts: ApplicationRuntimeArtifact[] = [];
  for (const node of graph.nodes) if (node.kind === 'gateway') {
    const directory = join(root, node.id); await mkdir(directory, { mode: 0o700 });
    const source = join(directory, 'runtime.mjs'), text = 'export const value=1;';
    await writeFile(source, text, { mode: 0o600 });
    const digest: `sha256:${string}` = `sha256:${createHash('sha256').update(text).digest('hex')}`;
    const container = await emitGeneratedApplicationContainer({ graphName: graph.metadata.name, workloadName: node.name,
      role: 'queryGateway', artifactDir: directory, sourcePath: source, sourceDigest: digest, recordExecutionFiles: true,
      entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'a'.repeat(64)}` });
    if (!/^sha256:[a-f0-9]{64}$/u.test(container.sourceDigest)) throw Error('NEUTRAL_LAYOUT_REQUIRED');
    // typecast: Regex-checked maintained layout digest retains the closed prefix.
    artifacts.push({ nodeId: node.id, name: node.name, role: 'reactive', source, digest,
      executionNodeIds: node.queries.map(row => row.nodeId), databaseConsumerNodeIds: node.queries.map(row => row.nodeId),
      readiness: { path: '/ready', port: 8080 }, container: { ...container, sourceDigest: container.sourceDigest as `sha256:${string}` } });
  }
  const host=graph.nodes.find(node=>node.kind==='provider'&&node.interface==='ApplicationHost');
  const first=artifacts[0];if(!host||!first)throw Error('NEUTRAL_HOST');
  // Labelled host artifact DATA only. Actual producer/lowering and endpoint
  // projection validation run; this test starts no host or query process.
  const hostArtifact:ApplicationRuntimeArtifact={...first,nodeId:host.id,name:'neutral-host',role:'http',executionNodeIds:[],databaseConsumerNodeIds:[],
    runtimeEndpoints:artifacts.map(artifact=>({nodeId:artifact.nodeId,environmentName:applicationRuntimeEndpointEnvironmentName(artifact.nodeId)}))};
  expect(validateApplicationRuntimeArtifact(hostArtifact)).toEqual([]);
  const lower = (selected:readonly ApplicationRuntimeArtifact[],hosted:ApplicationRuntimeArtifact|undefined=hostArtifact)=>neutralQueryProducerLowering(graph,plan,root)([...selected,...(hosted?[hosted]:[])]);
  return { root, graph, plan, artifacts, lower,hostArtifact };
}
it('proves public query child bytes without claiming the host façade execution id', async () => {
  const f = await fixture();
  try {
    const workloads = f.lower(f.artifacts), context = captureLocalRuntimeQueryLaunchContext(f.graph, workloads);
    for (const artifact of f.artifacts) {
      expect(artifact.executionNodeIds).not.toContain(artifact.nodeId);
      const identity = await captureLocalRuntimeLaunchIdentity(artifact, context);
      expect(identity?.family).toBe('query-gateway'); expect(identity?.executionFilesDigest).toMatch(/^sha256:/u);
      await identity?.assertCurrent();
    }
    expect(workloads.processes.filter(row=>row.artifact.role==='reactive').map(row => row.artifact.executionNodeIds)).toEqual(f.artifacts.map(row => row.executionNodeIds));
    const first = f.artifacts[0]; if (!first) throw Error('NEUTRAL_PAIR_REQUIRED');
    await expect(captureLocalRuntimeLaunchIdentity(first, { ...context })).rejects.toThrow('UNISSUED');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
it('rehashes an already screened v1 entry through its complete execution-file proof without a separate Buffer read', async () => {
  const f = await fixture();
  const reads = vi.mocked(files.readFile);
  reads.mockClear();
  const screen = vi.spyOn(locationScreens, 'observeLocalRuntimeModuleLocation');
  try {
    const artifact = f.artifacts[0];
    if (!artifact) throw Error('NEUTRAL_GATEWAY_REQUIRED');
    const context = captureLocalRuntimeQueryLaunchContext(f.graph, f.lower(f.artifacts));
    const first = await captureLocalRuntimeLaunchIdentity(artifact, context);
    expect(first?.executionFilesDigest).toMatch(/^sha256:/u);
    expect(reads.mock.calls.filter(([path]) => path === artifact.source)).toHaveLength(1);
    reads.mockClear();
    expect((await captureLocalRuntimeLaunchIdentity(artifact, context))?.digest).toBe(first?.digest);
    expect(reads.mock.calls.filter(([path]) => path === artifact.source)).toHaveLength(0);
    expect(screen).toHaveBeenCalledTimes(1);
    await writeFile(artifact.source, 'export const value=2;');
    const observation = createCompilationObservation();
    await observation.run(() => expect(captureLocalRuntimeLaunchIdentity(artifact, context))
      .rejects.toThrow('check=file-digest kind=entrypoint'));
    expect(observation.snapshot().phases).toEqual([
      expect.objectContaining({ phase: 'launch-file-verification-v1', calls: 1, active: 0, failures: 1 }),
    ]);
    expect(screen).toHaveBeenCalledTimes(1);
  } finally {
    reads.mockClear();
    screen.mockRestore();
    await rm(f.root, { recursive: true, force: true });
  }
});
it('reuses a single-file syntax refusal only after freshly rehashing the same bytes', async () => {
  const f = await fixture();
  const screen = vi.spyOn(locationScreens, 'observeLocalRuntimeModuleLocation');
  const reads = vi.mocked(files.readFile);
  reads.mockClear();
  try {
    const source = f.hostArtifact.source;
    const text = 'export const where = import.meta.url;';
    await writeFile(source, text);
    const digest: `sha256:${string}` = `sha256:${createHash('sha256').update(text).digest('hex')}`;
    const artifact = { ...f.hostArtifact, digest };
    expect(await captureLocalRuntimeLaunchIdentity(artifact)).toBeUndefined();
    expect(await captureLocalRuntimeLaunchIdentity(artifact)).toBeUndefined();
    expect(screen).toHaveBeenCalledTimes(1);
    expect(reads.mock.calls.filter(([path]) => path === source)).toHaveLength(2);
    await writeFile(source, text.replace('where', 'other'));
    await expect(captureLocalRuntimeLaunchIdentity(artifact)).rejects.toThrow('LOCAL_RUNTIME_LAUNCH_SOURCE_CHANGED');
    expect(screen).toHaveBeenCalledTimes(1);
  } finally {
    screen.mockRestore();
    reads.mockClear();
    await rm(f.root, { recursive: true, force: true });
  }
});
it('reuses the syntax check for unchanged verified module bytes and still checks every selected file', async () => {
  const f = await fixture();
  const screen = vi.spyOn(locationScreens, 'observeLocalRuntimeModuleGraphLocation');
  const verifyFiles = executionFiles.assertGeneratedRuntimeExecutionFilesCurrent;
  const verifier = vi.spyOn(executionFiles, 'assertGeneratedRuntimeExecutionFilesCurrent');
  try {
    const first = f.artifacts[0];
    if (!first) throw Error('NEUTRAL_GATEWAY_REQUIRED');
    const entryText = "export { value } from '../shared.mjs';";
    const digest: `sha256:${string}` = `sha256:${createHash('sha256').update(entryText).digest('hex')}`;
    async function emit(name: string, sharedText: string) {
      const root = join(f.root, name), directory = join(root, 'gateway');
      const source = join(directory, 'runtime.mjs'), shared = join(root, 'shared.mjs');
      await mkdir(directory, { recursive: true, mode: 0o700 });
      await writeFile(source, entryText, { mode: 0o600 });
      await writeFile(shared, sharedText, { mode: 0o600 });
      const closure = await captureGeneratedRuntimeModuleClosure(root, source, [source, shared]);
      const container = await emitGeneratedApplicationContainer({
        graphName: f.graph.metadata.name, workloadName: name, role: 'queryGateway',
        artifactDir: directory, sourcePath: source, sourceDigest: closure.digest, moduleClosure: closure,
        entrypoint: '/app/gateway/runtime.mjs', baseImage: `node:22-alpine@sha256:${'a'.repeat(64)}`,
      });
      if (!/^sha256:[a-f0-9]{64}$/u.test(container.sourceDigest)) throw Error('NEUTRAL_LAYOUT_REQUIRED');
      // typecast: The checked value narrows the maintained container digest prefix.
      return { source, digest, shared, container: { ...container, sourceDigest: container.sourceDigest as `sha256:${string}` } };
    }
    const text = 'export const value = 1;';
    const { shared, ...initial } = await emit('original', text);
    const artifact = { ...first, ...initial };
    const context = () => captureLocalRuntimeQueryLaunchContext(f.graph, f.lower([artifact, ...f.artifacts.slice(1)]));
    const proof = await captureLocalRuntimeLaunchIdentity(artifact, context());
    expect(proof?.executionFilesDigest).toMatch(/^sha256:/u);
    const unchanged = context();
    verifier.mockClear();
    const observation = createCompilationObservation();
    const repeated = await observation.run(() => captureLocalRuntimeLaunchIdentity(artifact, unchanged));
    expect(repeated?.digest).toBe(proof?.digest);
    expect(verifier).toHaveBeenCalledTimes(2);
    expect(observation.snapshot().phases).toEqual([
      expect.objectContaining({ phase: 'launch-file-verification-v2', calls: 2, active: 0, failures: 0 }),
    ]);
    expect(observation.snapshot().phases[0]?.inclusiveMs).toBeGreaterThan(0);
    expect(screen).toHaveBeenCalledTimes(1);
    verifier.mockClear();
    verifier.mockImplementationOnce(async (...args) => {
      await verifyFiles(...args);
      await writeFile(shared, 'export const value = 2;');
    });
    await expect(captureLocalRuntimeLaunchIdentity(artifact, unchanged)).rejects.toThrow('check=file-digest kind=module');
    expect(verifier).toHaveBeenCalledTimes(2);
    expect(screen).toHaveBeenCalledTimes(1);
    const { source, container } = await emit('changed', "import 'node:fs'; export const value = 1;");
    Object.assign(artifact, { source, container });
    expect(await captureLocalRuntimeLaunchIdentity(artifact, context())).toBeUndefined();
    expect(screen).toHaveBeenCalledTimes(2);
  } finally {
    screen.mockRestore();
    verifier.mockRestore();
    await rm(f.root, { recursive: true, force: true });
  }
});
it.each(['empty', 'foreign-child', 'duplicate', 'unknown-child'] as const)('refuses %s public-child membership', async kind => {
  const f = await fixture();
  try {
    const first = f.artifacts[0], second = f.artifacts[1]; if (!first || !second) throw Error('NEUTRAL_PAIR_REQUIRED');
    const firstIds = first.executionNodeIds, secondIds = second.executionNodeIds;
    if (!firstIds || !secondIds) throw Error('NEUTRAL_MEMBERS_REQUIRED');
    const ids = kind === 'empty' ? [] : kind === 'foreign-child' ? secondIds
      : kind === 'duplicate' ? [...firstIds, ...firstIds] : ['query.unknown'];
    const altered = { ...first, executionNodeIds: ids }, artifacts = [altered, second];
    if (kind === 'duplicate' || kind === 'unknown-child') {
      expect(() => f.lower(artifacts)).toThrow(kind === 'duplicate' ? 'WORKLOAD_CONNECTION_ARTIFACT_INVALID' : 'WORKLOAD_CONNECTION_ARTIFACT_FOREIGN');
    } else {
      const context = captureLocalRuntimeQueryLaunchContext(f.graph, f.lower(artifacts));
      expect(await captureLocalRuntimeLaunchIdentity(altered, context)).toBeUndefined();
    }
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
it('keeps child-only public bytes ineligible without the declared ApplicationHost', async () => {
  const f = await fixture();
  try {
    const graph = { ...f.graph, nodes: f.graph.nodes.filter(row => !(row.kind === 'provider' && row.interface === 'ApplicationHost')) };
    const workloads = neutralQueryProducerLowering(graph, f.plan, f.root)(f.artifacts);
    const context = captureLocalRuntimeQueryLaunchContext(graph, workloads);
    for (const artifact of f.artifacts) expect(await captureLocalRuntimeLaunchIdentity(artifact, context)).toBeUndefined();
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it.each(['unassigned','no-host-process','private','subscription'] as const)('keeps %s gateway bytes on the clean path',async kind=>{
 const f=await fixture();try{
  const first=f.artifacts[0];if(!first)throw Error('NEUTRAL_GATEWAY');
  const gateway=f.graph.nodes.find(node=>node.id===first.nodeId);if(gateway?.kind!=='gateway')throw Error('NEUTRAL_GATEWAY');
  if(kind==='private')Object.assign(gateway,{visibility:'internal'});
  if(kind==='subscription')Object.assign(gateway,{subscriptions:[{nodeId:'subscription.neutral'}]});
  const artifact=first;
  const selected=[artifact,...f.artifacts.slice(1)];
  const host=kind==='unassigned'?{...f.hostArtifact,runtimeEndpoints:(f.hostArtifact.runtimeEndpoints??[]).filter(endpoint=>endpoint.nodeId!==first.nodeId)}:f.hostArtifact;
  const workloads=f.lower(selected,kind==='no-host-process'?undefined:host);
  // undefined uses the positive default above; explicitly omit through the
  // maintained nominal lowering for the no-host-process negative control.
  const actual=kind==='no-host-process'?neutralQueryProducerLowering(f.graph,f.plan,f.root)(selected):workloads;
  expect(await captureLocalRuntimeLaunchIdentity(artifact,captureLocalRuntimeQueryLaunchContext(f.graph,actual))).toBeUndefined();
 }finally{await rm(f.root,{recursive:true,force:true});}
});

it('refuses HTTP-only private scalar delivery metadata on a query artifact before nominal lowering',async()=>{
 const f=await fixture();try{const first=f.artifacts[0];if(!first)throw Error('NEUTRAL_GATEWAY');
  expect(()=>f.lower([{...first,privateConfigurationDelivery:'environment'},...f.artifacts.slice(1)])).toThrow('WORKLOAD_CONNECTION_ARTIFACT_INVALID');
 }finally{await rm(f.root,{recursive:true,force:true});}
});

it('fails closed in captureLocalRuntimeQueryLaunchContext when the graph mutates after lowering', async () => {
  const f = await fixture();
  try {
    const workloads = f.lower(f.artifacts);
    expect(captureLocalRuntimeQueryLaunchContext(f.graph, workloads).graphDigest).toBe(workloads.graphDigest);
    Object.assign(f.graph.metadata, { name: `${f.graph.metadata.name}-mutated` });
    expect(() => captureLocalRuntimeQueryLaunchContext(f.graph, workloads)).toThrow('LOCAL_RUNTIME_LAUNCH_WORKLOAD_UNISSUED');
  } finally { await rm(f.root, { recursive: true, force: true }); }
});
