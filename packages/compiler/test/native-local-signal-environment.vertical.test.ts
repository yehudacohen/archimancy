import { createApplicationRequiredNativeEnvironment } from '../src/application-required-native-environment.js';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import type { ApplicationProviderNode } from '@archimancy/core';
import { applicationImplementationGraphSelection } from '@archimancy/deployment-compiler';
import { compileLocalRuntimeWorkloadContributions } from '@archimancy/deployment-compiler/selected-local-alchemy-plan';
import { applicationRuntimeArtifactId } from '@archimancy/deployment-contract';
import { localRuntimeWorkloadFixture } from '../../deployment-compiler/test/fixtures/local-runtime-workloads.js';
import { captureDiscoveredApplicationProfileAuthority, inheritSelectedApplicationAssemblyProfileAuthority } from '../src/application-profile-authority.js';
import { compileApplicationOperationCatalog, compileApplicationWorkloadAuthority, applicationStaticAuthorityManifest } from '../src/application-operations/index.js';
import { compileTypeKroComposition } from '../src/pipeline/index.js';
import { readLocalRuntimeArtifacts } from '../src/pipeline/runtime-artifact-inventory.js';
import { workflowContract } from '../src/application-workflows/contracts.js';
import { emitWorkflowWorker } from '../src/application-workflows/emitter.js';
import { generatedWorkerSource } from '../src/application-workflows/source.js';
it('the real native signal emitter and selected plan agree on the required private database slot', async () => {
 const root = await mkdtemp(join(tmpdir(), 'neutral-native-signal-'));
 try {
  const input = localRuntimeWorkloadFixture(undefined, undefined, { nativeWorkflow: true, nativeSignals: true });
  captureDiscoveredApplicationProfileAuthority(input.authoredGraph);
  const selected = applicationImplementationGraphSelection(input.authoredGraph, input.plan, { materializeRuntimeConnections: true });
  const bindings = selected.bindings.map(binding => {
   const implementation = input.plan.implementations.find(value => value.id === binding.implementationId);
   if (!implementation) throw new Error('Missing implementation');
   return { ...binding, profileDigest: input.plan.profile.digest, configurationDigest: implementation.identity.configurationDigest };
  });
  expect(inheritSelectedApplicationAssemblyProfileAuthority(input.authoredGraph, selected.graph, 'local', ['local'], bindings, input.plan)).toBe(true);
  const graph = selected.graph, worker = graph.nodes.find(node => node.kind === 'workflowWorker' && node.name === 'inert-signal-worker');
  if (worker?.kind !== 'workflowWorker') throw new Error('Missing genuine signal worker');
  const catalog = compileApplicationOperationCatalog(graph);
  const contract = workflowContract(graph, worker, catalog, compileApplicationWorkloadAuthority(graph, catalog), [], applicationStaticAuthorityManifest(graph), 'local');
  expect(contract.signalEffects).toBeDefined();
  // Labelled compiler-boundary fixtures. No capability/provider is executed.
  const selection = { kind: 'application-provider-selection', selector: 'schema.spec.backend', cases: {},
    default: { kind: 'structured-generation-deterministic', fixture: { structuredResponse: { accepted: true } } } };
  const structured: ApplicationProviderNode = { id: 'provider.neutral-structured', kind: 'provider', name: 'neutral-structured',
    interface: 'StructuredGeneration', implementation: 'structured-generation-deterministic', stability: 'stable', config: selection };
  expect(() => generatedWorkerSource({ ...contract, capabilities: [...contract.capabilities, structured] }, 'local', createApplicationRequiredNativeEnvironment()))
    .toThrow('LOCAL_WORKFLOW_CAPABILITY_SELECTION_UNRESOLVED: capability=StructuredGeneration');
  expect(generatedWorkerSource({ ...contract, capabilities: [...contract.capabilities, structured] }, 'kubernetes'))
    .toContain("requiredEnv('ARCHIMANCY_STRUCTURED_GENERATION_SELECTION')");
  const deterministic = { ...structured, config: selection.default };
  expect(generatedWorkerSource({ ...contract, capabilities: [...contract.capabilities, deterministic] }, 'local', createApplicationRequiredNativeEnvironment()))
    .not.toContain("requiredEnv('ARCHIMANCY_STRUCTURED_GENERATION_SELECTION')");
  const state = graph.nodes.find(node => node.kind === 'model' && node.runtime);
  if (state?.kind !== 'model' || !state.runtime) throw new Error('Missing genuine fixture database model');
  const runtime = state.runtime;
  const ai: ApplicationProviderNode = { ...structured, id: 'provider.neutral-ai', name: 'neutral-ai', interface: 'AI' };
  expect(() => generatedWorkerSource({ ...contract, capabilities: [...contract.capabilities, ai], nativeAI: {
    provider: ai, physicalProviderId: ai.id, providerConfig: { ...selection, default: { kind: 'deterministic-ai' } },
    state: { ...state, runtime },
  } }, 'local', createApplicationRequiredNativeEnvironment())).toThrow('LOCAL_WORKFLOW_CAPABILITY_SELECTION_UNRESOLVED: capability=AI');

  const emitted = await emitWorkflowWorker(contract, root, false, new URL('./fixtures/native-local-http-workflow.ts', import.meta.url).pathname, 'local', false);
  expect(emitted.signalDatabaseConnectionEnvName).toBe(contract.signalEffects?.database.connectionEnvName);
  expect(emitted.requiredNativeEnvironment).toEqual({ apiVersion: 'archimancy.requiredNativeEnvironment/v1alpha1', coverage: 'compiler-registered-readers', environmentNames: ['ARCHIMANCY_SIGNAL_DATABASE_URL'] });
  const requiredNativeEnvironment = emitted.requiredNativeEnvironment;
  if (!requiredNativeEnvironment) throw new Error('Missing selected signal reader manifest');
  if (!emitted.signalDatabaseConnectionEnvName) throw new Error('Missing actual emitted signal slot');
  expect(await readFile(emitted.sourcePath, 'utf8')).toContain('ARCHIMANCY_SIGNAL_DATABASE_URL');
  const validDigest = (value: string): value is `sha256:${string}` => /^sha256:[a-f0-9]{64}$/.test(value);
  if (!validDigest(emitted.digest) || !emitted.databaseConsumerNodeIds) throw new Error('Missing emitted database proof');
  // typecast: preserve the actual emitted workflow role discriminator.
  const artifact = { nodeId: worker.id, name: emitted.name, role: 'workflow' as const, source: emitted.sourcePath, digest: emitted.digest,
   requiredNativeEnvironment, executionNodeIds: [worker.id], databaseConsumerNodeIds: emitted.databaseConsumerNodeIds, signalDatabaseConnectionEnvName: emitted.signalDatabaseConnectionEnvName, readiness: { path: '/ready', port: 8080 }, frameworkCredentials: emitted.frameworkCredentials };
  const workloads = compileLocalRuntimeWorkloadContributions({ ...input, graph, artifacts: [artifact], ports: [{ artifactId: applicationRuntimeArtifactId(artifact), port: 24340 }] });
  const alias = workloads.connections.find(connection => connection.connectionEnvName === 'ARCHIMANCY_SIGNAL_DATABASE_URL');
  expect(alias).toBeDefined(); expect(alias?.consumers.some(value => value.connection.consumerKind === 'stream')).toBe(true);
  expect(workloads.processes[0]?.props.environmentNames).toContain('ARCHIMANCY_SIGNAL_DATABASE_URL');
  expect(workloads.processes[0]?.props.sensitiveEnvironmentNames).toContain('ARCHIMANCY_SIGNAL_DATABASE_URL');
  expect(JSON.stringify(workloads)).not.toContain('postgresql://');
  const { signalDatabaseConnectionEnvName: _signalAlias, ...withoutSignalAlias } = artifact;
  expect(() => compileLocalRuntimeWorkloadContributions({ ...input, graph, artifacts: [withoutSignalAlias], ports: [{ artifactId: applicationRuntimeArtifactId(artifact), port: 24340 }] }))
    .toThrow('variable=ARCHIMANCY_SIGNAL_DATABASE_URL');
  const { signalEffects: _signals, ...withoutSignalEffects } = contract;
  const noSignals = await emitWorkflowWorker(withoutSignalEffects, join(root, 'no-signals'), false, new URL('./fixtures/native-local-http-workflow.ts', import.meta.url).pathname, 'local', false);
  expect(noSignals.requiredNativeEnvironment).toBeUndefined();
  const cloud = await emitWorkflowWorker(contract, join(root, 'cloud'), false, new URL('./fixtures/native-local-http-workflow.ts', import.meta.url).pathname, 'kubernetes', false);
  expect(cloud.requiredNativeEnvironment).toBeUndefined();
 } finally { await rm(root, { recursive: true, force: true }); }
}, 90_000);

it('public native signal compilation carries the registered reader through the workflow bundle decoder', async () => {
 const root = await mkdtemp(join(tmpdir(), 'neutral-signal-manifest-bundle-'));
 try {
  const compiled = await compileTypeKroComposition({ entrypoint: new URL('./fixtures/native-workflow-signal-manifest.ts', import.meta.url).pathname,
   compositionName: 'composition', profile: 'local', outDir: root, executionTarget: 'local', artifactStorage: { retention: 'ephemeral' },
   runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
   portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false, allowNetworkAccess: true,
    allowedHostImports: [], sourceMaps: { emit: false, includeSourceContent: false, redactPaths: true } } });
  if (!compiled.ok) throw new Error(compiled.error.message);
  const path = join(root, 'typekro/typekro-composition.json'), bundle = JSON.parse(await readFile(path, 'utf8'));
  const entry = bundle.spec.workflows.find((value: {name: string}) => value.name.includes('neutral-signal-worker'));
  expect(entry?.requiredNativeEnvironment).toEqual({ apiVersion: 'archimancy.requiredNativeEnvironment/v1alpha1', coverage: 'compiler-registered-readers', environmentNames: ['ARCHIMANCY_SIGNAL_DATABASE_URL'] });
  const artifact = (await readLocalRuntimeArtifacts(path, root)).find(value => value.nodeId === entry.nodeId);
  expect(artifact?.requiredNativeEnvironment).toEqual(entry.requiredNativeEnvironment);
 } finally { await rm(root, { recursive: true, force: true }); }
}, 90_000);
