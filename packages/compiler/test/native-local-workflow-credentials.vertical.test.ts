// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createApplicationRequiredNativeEnvironment } from '../src/application-required-native-environment.js';
import { applicationGraphFor } from '@archimancy/archimancy';
import { applicationImplementationGraphSelection } from '@archimancy/deployment-compiler';
import { expect, it } from 'vitest';
import { composition } from './fixtures/native-local-http-workflow.js';
import { applicationImplementationPlansForComposition } from '../src/pipeline/application-artifacts.js';
import { captureDiscoveredApplicationProfileAuthority, inheritApplicationProfileAuthority,
  inheritSelectedApplicationAssemblyProfileAuthority } from '../src/application-profile-authority.js';
import { validateNativeLocalWorkflowCredentialBinding, validateWorkflowEngineCredentialBinding,
  workflowContract } from '../src/application-workflows/contracts.js';
import { workflowWorkerCredentialProjections } from '../src/application-workflows/emitter.js';
import { generatedWorkerSource } from '../src/application-workflows/source.js';
import { compileTypeKroComposition } from '../src/pipeline/index.js';

/** Real public fixture/plan; no provider, SDK worker, listener or compiler build runs. */
function selected() {
  const source = applicationGraphFor(composition);
  const plans = applicationImplementationPlansForComposition(composition);
  const plan = plans?.plans.find(value => value.profile.id === 'local');
  if (!source || !plan || !plans) throw new Error('Missing real public native workflow fixture');
  captureDiscoveredApplicationProfileAuthority(source);
  const selection = applicationImplementationGraphSelection(source, plan, { materializeRuntimeConnections: true });
  const bindings = selection.bindings.map(binding => {
    const implementation = plan.implementations.find(value => value.id === binding.implementationId);
    if (!implementation) throw new Error('Missing selected implementation');
    return { ...binding, profileDigest: plan.profile.digest, configurationDigest: implementation.identity.configurationDigest };
  });
  expect(inheritSelectedApplicationAssemblyProfileAuthority(source, selection.graph, 'local',
    plans.plans.map(value => value.profile.id), bindings, plan)).toBe(true);
  const graph = selection.graph;
  const worker = graph.nodes.find(node => node.kind === 'workflowWorker');
  const provider = graph.nodes.find(node => node.kind === 'provider' && node.id === worker?.workflowEngine.nodeId);
  if (worker?.kind !== 'workflowWorker' || provider?.kind !== 'provider') throw new Error('Missing selected workflow worker/provider');
  return { graph, worker, provider, plan };
}

it('resolves declared private workflow configuration during a Local composition build', async () => {
  const outDir = await mkdtemp(join(tmpdir(), 'archimancy-local-workflow-configuration-'));
  const label = 'neutral-local-label';
  try {
    const result = await compileTypeKroComposition({
      entrypoint: new URL('./fixtures/local-workflow-private-configuration.ts', import.meta.url).pathname,
      compositionName: 'composition', profile: 'local', executionTarget: 'local', outDir,
      configuration: { NEUTRAL_WORKFLOW_LABEL: label },
      runtimeVersionRange: '^0.1.0', handlerAbiVersion: 'archimancy.handler/v1alpha1', adapter: 'wasmComponent',
      portability: { deterministicBuild: true, allowEnvironmentAccess: false, allowFilesystemAccess: false,
        allowNetworkAccess: true, allowedHostImports: [],
        sourceMaps: { emit: false, includeSourceContent: false, redactPaths: true } },
    });
    if (!result.ok) throw new Error(result.error.message);
    expect(result.value.artifacts.workflowArtifacts).toHaveLength(1);
    const graph = result.value.artifacts.applicationGraphJsonPath;
    if (!graph) throw new Error('Missing emitted application graph');
    expect(await readFile(graph, 'utf8')).not.toContain(label);
  } finally { await rm(outDir, { recursive: true, force: true }); }
}, 120_000);

it('uses the actual selected local stack binding without a legacy alias/profile or Kubernetes worker Secret projection', () => {
  const { graph, worker, provider, plan } = selected();
  expect(provider.config?.aliasOf).toBeUndefined();
  expect(provider.config?.workerTokenSecret).toBeUndefined();
  const binding = validateNativeLocalWorkflowCredentialBinding(graph, provider, 'default', worker.id);
  expect(binding.kind).toBe('native-local');
  expect(binding.implementationId).toBe(plan.implementations.find(value => value.identity.provider.export === 'WorkflowEngine.hatchet')?.id);
  const contract = workflowContract(graph, worker, undefined, [], [], undefined, 'local');
  expect(contract.workflowProfile).toBeUndefined();
  expect(contract.nativeLocalCredentialBinding).toEqual(binding);
  expect(workflowWorkerCredentialProjections(contract)).toEqual([]);
  // This is actual worker source; the SDK consumes lifecycle-hydrated private
  // environment, not a fabricated credential descriptor.
  expect(() => generatedWorkerSource(contract, 'local')).toThrow('LOCAL_WORKFLOW_REQUIRED_READER_REGISTRY_MISSING');
  expect(generatedWorkerSource(contract, 'local', createApplicationRequiredNativeEnvironment())).toContain('const hatchet = HatchetClient.init();');
  expect(() => validateWorkflowEngineCredentialBinding(graph, provider, 'default', worker.id, 'kubernetes'))
    .toThrow('selected assembly binding, profile, and alias are required');
  expect(() => workflowContract(graph, worker)).toThrow('selected assembly binding, profile, and alias are required');
  // The refusal names the supported Kubernetes form (an installation-selected engine aliased by the profile).
  expect(() => workflowContract(graph, worker)).toThrow('through app.profile(app.installation.spec, ...)');
  expect(() => workflowWorkerCredentialProjections({ ...contract, executionTarget: 'kubernetes' }))
    .toThrow('requires its local execution mode');
});

it('refuses cloned authority and changed binding/configuration/projection before emitting local credentials', () => {
  const { graph, worker, provider } = selected();
  const clone = structuredClone(graph);
  const copiedWorker = clone.nodes.find(node => node.id === worker.id), copiedProvider = clone.nodes.find(node => node.id === provider.id);
  if (copiedWorker?.kind !== 'workflowWorker' || copiedProvider?.kind !== 'provider') throw new Error('Missing copied nodes');
  expect(() => validateNativeLocalWorkflowCredentialBinding(clone, copiedProvider, 'default', worker.id)).toThrow('missing or unsupported');
  expect(() => workflowContract(clone, copiedWorker, undefined, [], [], undefined, 'local')).toThrow('missing or unsupported');
  const contract = workflowContract(graph, worker, undefined, [], [], undefined, 'local');
  expect(() => workflowWorkerCredentialProjections({ ...contract, graph: clone, provider: copiedProvider })).toThrow('missing or unsupported');
  expect(() => workflowWorkerCredentialProjections({ ...contract, nativeLocalCredentialBinding: {
    ...contract.nativeLocalCredentialBinding!, implementationId: 'foreign' } })).toThrow('no exact selected binding');
  for (const changed of [{ name: 'changed-stack' }, { namespace: 'foreign' }, { provision: false },
    { mode: 'ha' }, { tls: true }, { workerTokenSecret: { apiVersion: 'v1', kind: 'Secret', name: 'foreign', namespace: 'default' } }]) {
    const altered = { ...graph, nodes: graph.nodes.map(node => node.id === provider.id
      && node.kind === 'provider' ? { ...node, config: { ...node.config, ...changed } } : node) };
    expect(inheritApplicationProfileAuthority(graph, altered)).toBe(true);
    const candidate = altered.nodes.find(node => node.id === provider.id);
    if (candidate?.kind !== 'provider') throw new Error('Missing changed provider');
    expect(() => validateNativeLocalWorkflowCredentialBinding(altered, candidate, 'default', worker.id)).toThrow();
  }
});
