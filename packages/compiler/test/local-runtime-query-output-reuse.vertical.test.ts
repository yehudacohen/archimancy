import type { ApplicationGraph, ApplicationGraphNode, ApplicationProviderPrivateRuntimeContract } from '@archimancy/core';
import { resolveApplicationLocalPrivateConfiguration } from '@archimancy/deployment-compiler/implementation-contributions';
// Labelled neutral bytes over genuine Local query graph/lowering; no emitted
// callback, API, SQL or serving-PID qualification is claimed by this fixture.
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { applicationRuntimeArtifactId } from '@archimancy/deployment-contract';
import { compileLocalRuntimeWorkloadContributions, rebindLocalRuntimeWorkloadArtifacts } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { afterEach, expect, it, vi } from 'vitest';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { emitGeneratedApplicationContainer } from '../src/application-containers/index.js';
import { captureLocalRuntimeLaunchIdentity, captureLocalRuntimeQueryLaunchContext, relocateLocalRuntimeLaunchIdentity, bindLocalRuntimeLaunchIdentities,
  localRuntimeLaunchRestartIdentity } from '../src/local-runtime-launch-identity.js';
import { assertLocalRuntimeOutputReuseCurrent, createLocalRuntimeOutputReuseLifetime, resolveLocalRuntimeOutputReuse } from '../src/pipeline/local-runtime-output-reuse.js';

import { composition as producerComposition } from './fixtures/m2-query-gateway-source-update.js';
import { applicationGraphForComposition, applicationImplementationPlansForComposition } from '../src/pipeline/application-artifacts.js';
import { applicationDeploymentGraphForImplementationPlan } from '@archimancy/deployment-compiler';
import { neutralQueryProducerLowering, neutralQueryProducerRequirements } from './fixtures/m2-query-producer-lowering.js';

const budget = vi.hoisted<{ maximumPlacements: number | undefined }>(() => ({ maximumPlacements: undefined }));
vi.mock('../src/bundling/artifact-output-publisher.js', async importOriginal => {
  const actual = await importOriginal<typeof import('../src/bundling/artifact-output-publisher.js')>();
  return { ...actual, createPrivateArtifactOutputPublisher: (root: string) => budget.maximumPlacements === undefined
    ? actual.createPrivateArtifactOutputPublisher(root)
    : actual.createPrivateArtifactOutputPublisher(root, { maximumPlacements: budget.maximumPlacements,
      maximumStoredBytes: 512 * 1024 * 1024, maximumOutputBytes: 256 * 1024 * 1024, maximumOutputs: 32 }) };
});
afterEach(() => { budget.maximumPlacements = undefined; });
async function fixture() {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-query-placement-')));
  const selected = localRuntimeWorkloadFixture(undefined, undefined, { additionalReceiver: true });
  const gateways = selected.graph.nodes.filter(node => node.kind === 'gateway');
  async function artifact(generation: string, index: number, source: string): Promise<ApplicationRuntimeArtifact> {
    const gateway = gateways[index]; if (!gateway) throw new Error('Missing neutral gateway');
    const directory = join(root, generation, String(index)); await mkdir(directory, { recursive: true, mode: 0o700 });
    const path = join(directory, 'runtime.mjs'); await writeFile(path, source, { mode: 0o600 });
    const digest: `sha256:${string}` = `sha256:${createHash('sha256').update(source).digest('hex')}`;
    const container = await emitGeneratedApplicationContainer({ graphName: selected.graph.metadata.name,
      workloadName: gateway.id, role: 'reactive', artifactDir: directory, sourcePath: path, sourceDigest: digest,
      entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'a'.repeat(64)}` });
    if (!isDigest(container.sourceDigest)) throw new Error('Missing neutral container identity');
    return { ...selected.artifact, nodeId: gateway.id, name: gateway.id, executionNodeIds: [gateway.id], source: path,
      digest, container: { ...container, sourceDigest: container.sourceDigest } };
  }
  const lower = (artifacts: readonly ApplicationRuntimeArtifact[], workingDirectories: readonly { artifactId: string; cwd: string }[] = []) =>
    compileLocalRuntimeWorkloadContributions({ ...selected, artifacts, cwd: root,
      artifactWorkingDirectories: workingDirectories, ports: artifacts.map((value, index) => ({ artifactId: applicationRuntimeArtifactId(value), port: 24390 + index })) });
  return { root, selected, artifact, lower };
}
function isDigest(value: string): value is `sha256:${string}` { return /^sha256:[a-f0-9]{64}$/u.test(value); }

it('relocates only opt-in genuine query gateways and keeps unchanged sibling process props stable', async () => {
  const f = await fixture(), lifetime = await createLocalRuntimeOutputReuseLifetime(join(f.root, 'placements'), 'eligible-http-and-query');
  try {
    const beforeArtifacts = [await f.artifact('before', 0, "export const body='initial';"), await f.artifact('before', 1, "export const body='stable';")];
    const afterArtifacts = [await f.artifact('after', 0, "export const body='updated';"), await f.artifact('after', 1, "export const body='stable';")];
    const before = await lifetime.prepare(beforeArtifacts, f.lower(beforeArtifacts), f.selected.graph);
    const after = await lifetime.prepare(afterArtifacts, f.lower(afterArtifacts), f.selected.graph);
    expect(before.workingDirectories).toHaveLength(2); expect(after.workingDirectories).toHaveLength(2);
    expect(before.artifacts[0]?.source).not.toBe(after.artifacts[0]?.source);
    expect(before.artifacts[1]?.source).toBe(after.artifacts[1]?.source);
    expect(before.artifacts.every(value => value.role === 'reactive')).toBe(true);
    const first = f.lower(before.artifacts, before.workingDirectories), second = f.lower(after.artifacts, after.workingDirectories);
    lifetime.bind(first, before); lifetime.bind(second, after);
    const firstSibling = first.processes.find(value => value.artifact.nodeId === beforeArtifacts[1]?.nodeId);
    const secondSibling = second.processes.find(value => value.artifact.nodeId === afterArtifacts[1]?.nodeId);
    if (!firstSibling || !secondSibling) throw new Error('Missing lowered neutral sibling');
    expect(firstSibling.props).toEqual(secondSibling.props);
    const identity = after.launchIdentities[1]; if (!identity) throw new Error('Missing query launch proof');
    expect(identity.family).toBe('query-gateway');
    bindLocalRuntimeLaunchIdentities(second, [{ artifactId: applicationRuntimeArtifactId(secondSibling.artifact), identity }]);
    expect(await localRuntimeLaunchRestartIdentity(second, secondSibling.props)).toBe(identity.digest);
    await rm(join(f.root, 'before'), { recursive: true }); await rm(join(f.root, 'after'), { recursive: true });
    await assertLocalRuntimeOutputReuseCurrent(first); await assertLocalRuntimeOutputReuseCurrent(second);
    await writeFile(secondSibling.artifact.source, 'changed bytes');
    await expect(assertLocalRuntimeOutputReuseCurrent(second)).rejects.toThrow('PLACEMENT_CHANGED');
  } finally { await lifetime.close(); await rm(f.root, { recursive: true, force: true }); }
});

it('keeps the serving launch proof for a member swap beside a replacement', async () => {
  const f = await fixture();
  try {
    const serving = [await f.artifact('serving', 0, 'export const value=1;'), await f.artifact('serving', 1, 'export const value=2;')];
    const original = f.lower(serving);
    const rebuilt = [await f.artifact('rebuilt', 0, 'export const value=1;'), await f.artifact('rebuilt', 1, 'export const value=3;')];
    const candidate = rebindLocalRuntimeWorkloadArtifacts(original,
      new Map(rebuilt.map(artifact => [applicationRuntimeArtifactId(artifact), artifact])), []);
    const bind = async (workloads: typeof original, artifacts: readonly ApplicationRuntimeArtifact[]) => {
      const context = captureLocalRuntimeQueryLaunchContext(f.selected.graph, workloads);
      const identities = await Promise.all(artifacts.map(async artifact => {
        const identity = await captureLocalRuntimeLaunchIdentity(artifact, context);
        if (!identity) throw new Error('Missing neutral launch proof');
        return { artifactId: applicationRuntimeArtifactId(artifact), identity };
      }));
      bindLocalRuntimeLaunchIdentities(workloads, identities);
      return identities;
    };
    const originalProof = await bind(original, serving), candidateProof = await bind(candidate, rebuilt);
    const [kept, sibling] = serving, [duplicate] = rebuilt;
    if (!kept || !sibling || !duplicate) throw new Error('Missing neutral artifact');
    const retained = original.processes.find(process => process.artifact.nodeId === kept.nodeId)?.artifact;
    if (!retained) throw new Error('Missing issued neutral artifact');
    const launch = rebindLocalRuntimeWorkloadArtifacts(candidate, new Map([[applicationRuntimeArtifactId(retained), retained]]), [], original);
    bindLocalRuntimeLaunchIdentities(launch, [], [candidate, original]);
    const oldProcess = launch.processes.find(process => process.artifact.nodeId === kept.nodeId);
    const newProcess = launch.processes.find(process => process.artifact.nodeId === sibling.nodeId);
    if (!oldProcess || !newProcess) throw new Error('Missing neutral process');
    expect(oldProcess.artifact).toBe(retained);
    await writeFile(duplicate.source, 'changed unused bytes');
    await expect(localRuntimeLaunchRestartIdentity(launch, oldProcess.props, 'launch')).resolves.toBe(originalProof[0]?.identity.digest);
    await expect(localRuntimeLaunchRestartIdentity(launch, newProcess.props, 'launch')).resolves.toBe(candidateProof[1]?.identity.digest);
    await writeFile(kept.source, 'changed serving bytes');
    await expect(localRuntimeLaunchRestartIdentity(launch, oldProcess.props, 'compare')).resolves.toBe(originalProof[0]?.identity.digest);
    await expect(localRuntimeLaunchRestartIdentity(launch, oldProcess.props, 'launch')).rejects.toThrow();
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('keeps HTTP-only policy and an absent query context on clean generation paths', async () => {
  const f = await fixture(), httpOnly = await createLocalRuntimeOutputReuseLifetime(join(f.root, 'http-only')),
    query = await createLocalRuntimeOutputReuseLifetime(join(f.root, 'query'), 'eligible-http-and-query');
  try {
    const artifact = await f.artifact('source', 0, 'export const value=1;'), workloads = f.lower([artifact]);
    expect(resolveLocalRuntimeOutputReuse()).toBeUndefined();
    expect(resolveLocalRuntimeOutputReuse('eligible-http-and-query')).toBe('eligible-http-and-query');
    const old = await httpOnly.prepare([artifact], workloads, f.selected.graph);
    const absent = await query.prepare([artifact], workloads);
    expect(old.workingDirectories).toEqual([]); expect(absent.workingDirectories).toEqual([]);
    expect(old.artifacts[0]?.source).toBe(artifact.source); expect(absent.artifacts[0]?.source).toBe(artifact.source);
  } finally { await httpOnly.close(); await query.close(); await rm(f.root, { recursive: true, force: true }); }
});

it('rejects cloned lowering, a foreign graph and retargeted artifact metadata before relocation', async () => {
  const f = await fixture(), lifetime = await createLocalRuntimeOutputReuseLifetime(join(f.root, 'placements'), 'eligible-http-and-query');
  try {
    const artifact = await f.artifact('source', 0, 'export const value=1;'), workloads = f.lower([artifact]);
    expect(() => lifetime.prepare([artifact], structuredClone(workloads), f.selected.graph)).toThrow('UNISSUED');
    expect(() => lifetime.prepare([artifact], workloads, { ...f.selected.graph, metadata: { ...f.selected.graph.metadata, name: 'foreign' } })).toThrow('WORKLOAD_UNISSUED');
    await expect(lifetime.prepare([{ ...artifact, executionNodeIds: [] }], workloads, f.selected.graph)).rejects.toThrow('IDENTITY_MISMATCH');
    const proof = await captureLocalRuntimeLaunchIdentity(artifact, captureLocalRuntimeQueryLaunchContext(f.selected.graph, workloads));
    if (!proof) throw new Error('Missing genuine query proof');
    const context = captureLocalRuntimeQueryLaunchContext(f.selected.graph, workloads);
    await expect(captureLocalRuntimeLaunchIdentity(artifact, { ...context })).rejects.toThrow('WORKLOAD_UNISSUED');
    await expect(relocateLocalRuntimeLaunchIdentity({ ...proof }, artifact)).rejects.toThrow('IDENTITY_UNISSUED');
    await expect(relocateLocalRuntimeLaunchIdentity(proof, { ...artifact, nodeId: 'foreign' })).rejects.toThrow('IDENTITY_MISMATCH');
    await expect(relocateLocalRuntimeLaunchIdentity(proof, { ...artifact, frameworkCredentials: [] })).rejects.toThrow('IDENTITY_MISMATCH');
  } finally { await lifetime.close(); await rm(f.root, { recursive: true, force: true }); }
});

it('requires an actual selected gateway rather than a reactive role and preserves location-sensitive fallback', async () => {
  const f = await fixture();
  try {
    const location = await f.artifact('location', 0, 'console.log(import.meta.url);');
    expect(await captureLocalRuntimeLaunchIdentity(location, captureLocalRuntimeQueryLaunchContext(f.selected.graph, f.lower([location])))).toBeUndefined();
    const source = await f.artifact('source', 0, 'export const value=1;');
    const queryNode = f.selected.graph.nodes.find(node => node.kind === 'query');
    if (!queryNode) throw new Error('Missing neutral query');
    const fakeGateway = { ...source, nodeId: queryNode.id, executionNodeIds: [queryNode.id] };
    expect(await captureLocalRuntimeLaunchIdentity(fakeGateway, captureLocalRuntimeQueryLaunchContext(f.selected.graph, f.lower([fakeGateway])))).toBeUndefined();
  } finally { await rm(f.root, { recursive: true, force: true }); }
});

it('does not mint a query restart proof when the immutable placement budget falls back to a clean path', async () => {
  budget.maximumPlacements = 1;
  const f = await fixture(), lifetime = await createLocalRuntimeOutputReuseLifetime(join(f.root, 'placements'), 'eligible-http-and-query');
  try {
    const artifacts = [await f.artifact('source', 0, 'export const value=1;'), await f.artifact('source', 1, 'export const value=2;')];
    const prepared = await lifetime.prepare(artifacts, f.lower(artifacts), f.selected.graph);
    expect(prepared.workingDirectories).toHaveLength(1);
    expect(prepared.artifacts[1]?.source).toBe(artifacts[1]?.source);
    expect(prepared.launchIdentities[1]).toBeUndefined();
  } finally { await lifetime.close(); await rm(f.root, { recursive: true, force: true }); }
});


it('keeps runtime metadata changes visible even when the emitted query bytes share a placement', async () => {
  const f = await fixture(), lifetime = await createLocalRuntimeOutputReuseLifetime(join(f.root, 'placements'), 'eligible-http-and-query');
  try {
    const first = await f.artifact('before', 0, 'export const value=1;');
    const second = { ...await f.artifact('after', 0, 'export const value=1;'), readiness: { path: '/readyz', port: 8080 } };
    const before = await lifetime.prepare([first], f.lower([first]), f.selected.graph);
    const after = await lifetime.prepare([second], f.lower([second]), f.selected.graph);
    expect(before.artifacts[0]?.source).toBe(after.artifacts[0]?.source);
    const one = f.lower(before.artifacts, before.workingDirectories).processes[0];
    const two = f.lower(after.artifacts, after.workingDirectories).processes[0];
    if (!one || !two) throw new Error('Missing lowered runtime metadata');
    expect(one.props.healthUrl).not.toBe(two.props.healthUrl);
    expect(one.props.configurationDigest).not.toBe(two.props.configurationDigest);
  } finally { await lifetime.close(); await rm(f.root, { recursive: true, force: true }); }
});

it('keeps a genuinely lowered query with selected private-file configuration in its clean generation', async () => {
  const f = await fixture(), lifetime = await createLocalRuntimeOutputReuseLifetime(join(f.root, 'placements'), 'eligible-http-and-query');
  try {
    const runtime: ApplicationProviderPrivateRuntimeContract = {
      apiVersion: 'archimancy.providerRuntime/v1alpha1', implementation: 'inert-external-identity',
      construct: { source: '() => { throw new Error("Neutral constructor must not execute"); }' },
      validate: { source: '() => { throw new Error("Neutral validator must not execute"); }' },
      credentials: [], postgres: [], configuration: [{ alias: 'issuer', reference: 'NEUTRAL_QUERY_ISSUER', valueType: 'url', required: true }],
      isolation: { secretDelivery: 'readOnlyVolume', construction: 'selectedWorkloadOnly', publicContractExposure: 'none' },
    };
    const selected = localRuntimeWorkloadFixture(undefined, undefined, {
      externalIdentity: true, externalIdentityRuntime: runtime, externalIdentityEnvironment: false,
    });
    const graph: ApplicationGraph = { ...selected.graph, nodes: selected.graph.nodes.map((node): ApplicationGraphNode =>
      node.kind === 'gateway' ? { ...node, authenticationOrigin: 'identity-provider' } : node) };
    const identity = selected.plan.implementations.find(value => value.identity.provider.export === 'Identity.external');
    if (!identity) throw new Error('Missing neutral selected identity');
    const proof = resolveApplicationLocalPrivateConfiguration(identity, { NEUTRAL_QUERY_ISSUER: 'https://neutral.example.invalid/' });
    if (!proof) throw new Error('Missing neutral private configuration proof');
    const artifact = await f.artifact('source', 0, 'export const value=1;');
    const workloads = compileLocalRuntimeWorkloadContributions({ ...selected, graph, artifacts: [artifact],
      privateConfiguration: [proof], cwd: f.root, ports: [{ artifactId: applicationRuntimeArtifactId(artifact), port: 24390 }] });
    expect(workloads.processes[0]?.configuration?.some(value => value.delivery === 'privateFile')).toBe(true);
    expect(await captureLocalRuntimeLaunchIdentity(artifact, captureLocalRuntimeQueryLaunchContext(graph, workloads))).toBeUndefined();
    const prepared = await lifetime.prepare([artifact], workloads, graph);
    expect(prepared.workingDirectories).toEqual([]); expect(prepared.artifacts[0]?.source).toBe(artifact.source);
  } finally { await lifetime.close(); await rm(f.root, { recursive: true, force: true }); }
});


it('prepares query producer artifacts through genuine requirements and lowering before publication', async () => {
  const f = await fixture(), lifetime = await createLocalRuntimeOutputReuseLifetime(join(f.root, 'producer'), 'eligible-http-and-query');
  try {
    const lower = neutralQueryProducerLowering(f.selected.graph, f.selected.plan, f.root);
    const artifact = await f.artifact('producer-source', 0, 'export const value=1;');
    const original = lower([artifact]);
    expect(original.processes[0]?.artifact.executionNodeIds).toEqual(artifact.executionNodeIds);
    expect(original.processes[0]?.artifact.databaseConsumerNodeIds).toEqual(artifact.databaseConsumerNodeIds);
    const prepared = await lifetime.prepare([artifact], original, f.selected.graph);
    expect(prepared.workingDirectories).toHaveLength(1);
    const relocated = lower(prepared.artifacts, prepared.workingDirectories);
    lifetime.bind(relocated, prepared);
    const proof = prepared.launchIdentities[0];
    if (!proof) throw new Error('Missing genuine producer launch proof');
    expect(proof.family).toBe('query-gateway');
    await proof.assertCurrent();
    expect(() => lifetime.prepare([artifact], structuredClone(original), f.selected.graph)).toThrow('UNISSUED');
  } finally { await lifetime.close(); await rm(f.root, { recursive: true, force: true }); }
});


it('constructs the real producer fixture selected graph and nominal lowering without discovery or provider effects', async () => {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-producer-selected-')));
  try {
    const authored = applicationGraphForComposition(producerComposition);
    const plan = applicationImplementationPlansForComposition(producerComposition)?.plans.find(value => value.profile.id === 'local');
    if (!authored || !plan) throw new Error('Missing producer source graph/plan');
    const graph = applicationDeploymentGraphForImplementationPlan(authored, plan);
    const lower = neutralQueryProducerLowering(graph, plan, root);
    const gateway = graph.nodes.find(node => node.kind === 'gateway');
    if (gateway?.kind !== 'gateway') throw new Error('Missing producer gateway');
    const directory = join(root, 'source'); await mkdir(directory);
    const source = join(directory, 'runtime.mjs'), body = 'export const value=1;';
    await writeFile(source, body, { mode: 0o600 });
    const digest: `sha256:${string}` = `sha256:${createHash('sha256').update(body).digest('hex')}`;
    const container = await emitGeneratedApplicationContainer({ graphName: graph.metadata.name, workloadName: gateway.name,
      role: 'reactive', artifactDir: directory, sourcePath: source, sourceDigest: digest,
      entrypoint: '/app/runtime.mjs', baseImage: `node:22-alpine@sha256:${'a'.repeat(64)}` });
    if (!isDigest(container.sourceDigest)) throw new Error('Missing producer layout digest');
    // Labelled neutral bytes exercise the actual authored fixture's selected
    // graph and contributors. The heavy character test owns real emission.
    const runtime: ApplicationRuntimeArtifact = { name: gateway.name, nodeId: gateway.id, role: 'reactive', source, digest,
      executionNodeIds: [gateway.id, ...gateway.queries.map(query => query.nodeId)], databaseConsumerNodeIds: gateway.queries.map(query => query.nodeId),
      readiness: { path: '/ready', port: 8080 },
      frameworkCredentials: [{ kind: 'cursor', environmentName: 'ARCHIMANCY_CURSOR_SECRET' }],
      container: { ...container, sourceDigest: container.sourceDigest } };
    const workloads = lower([runtime]);
    expect(workloads.processes).toHaveLength(1);
    expect(workloads.processes[0]?.artifact.databaseConsumerNodeIds).toEqual(runtime.databaseConsumerNodeIds);
    expect(workloads.connections.length).toBeGreaterThan(0);
  } finally { await rm(root, { recursive: true, force: true }); }
});


it('preserves the real managed event contributor instead of substituting an external no-effect contributor', () => {
  const selected = localRuntimeWorkloadFixture(undefined, undefined, { managedEvents: true });
  const requirements = neutralQueryProducerRequirements(selected.plan, '/private/inert-producer');
  const events = requirements.artifact.contributions.find(entry => entry.implementation.identity.provider.export === 'EventLog.jetStream');
  expect(events?.implementation.lifecycle).toBe('application');
  expect(events?.contribution.nodes.length).toBeGreaterThan(0);
});
