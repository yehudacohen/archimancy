import { captureLocalDevWorkflowEmission, bindLocalDevWorkflowEmissionSource, recordLocalDevWorkflowEmission, type LocalDevWorkflowEmissionPreparation } from './local-dev-emission.js';
import { localDevWorkflowQualificationPlugin } from './local-dev-qualification.js';
// typecast-file-boundary: Generated workflow source is emitted from validated semantic contracts; assertions preserve literal AST/source discriminants at this compiler boundary.
import { applicationWorkflowGatewayEndpoint, workflowGatewayCallerOwners } from './gateway-callers.js';
import { mkdir, readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { canonicalJsonV1String } from '@archimancy/core';
import type { ApplicationLocalPrivateConfiguration } from '@archimancy/deployment-compiler/implementation-contributions';
import { type ApplicationArtifactCredentialProjection, type ApplicationRuntimeEndpointDependency, applicationRuntimeEndpointEnvironmentName } from '@archimancy/deployment-contract';
import type { Metafile } from 'esbuild';
import type { ApplicationRuntimeExecutionTarget } from '../application-event-log-runtime-source.js';
import { createApplicationRequiredNativeEnvironment } from '../application-required-native-environment.js';
import { archimancyWorkspaceSourcePlugin } from '../bundling/index.js';
import { buildRuntimeEntryGroup } from '../bundling/runtime-entry-group.js';
import {
  finalizeGeneratedWorkerArtifact,
  generatedNodeBundleOptions,
} from '../bundling/worker-artifact-finalizer.js';
import { writeWorkflowGeneratedInput, type WorkflowGeneratedInput } from './generated-input.js';
import type { ArtifactWitnessSnapshot } from '../bundling/artifact-build-witnesses.js';
import { hasLocalWorkerMemberExports } from '../local-worker-members.js';
import { buildPreparedWorkflowBatch } from './prepared-build.js';
import { assertGeneratedRuntimeBindingsClosed } from '../pipeline/generated-runtime-binding-preflight.js';
import { handlerSourceMetadataPlugin } from '../pipeline/entrypoint-handler-instrumentation.js';
import { nativeRuntimePackagePlugin } from '../pipeline/runtime-entrypoint.js';
import { functionNativeModelBindingNames } from '../application-native-edit-lifecycle.js';
import { validateNativeLocalWorkflowCredentialBinding, type WorkflowContract } from './contracts.js';
import { workflowApplicationCursorSecret, workflowResources } from './resources.js';
import {
  generatedHandlerModule,
  generatedOperationPrincipalModule,
  generatedSagaHandlerModule,
  generatedWorkerSource,
  generatedLocalDevWorkflowQualificationSource,
  handlerModuleFile,
  localWorkflowTaskMembers,
  hatchetSingleFileHeartbeatPlugin,
  workflowHeartbeatInputIntent,
  operationPrincipalModuleFile,
  uniqueWorkflowProjectionEffects,
  writeWorkflowFunctionNativeOperationCallbackModules,
  writeWorkflowPrivateProviderModules,
  writeWorkflowProjectionCallbackModules,
} from './source.js';
import type { GeneratedApplicationWorkflowArtifact } from './types.js';
import { kubernetesName, stringConfig } from './utilities.js';

// Sharp selects its loaded addon and supporting library from its installed
// package tree. Preserve that boundary for host-native workers.

interface PreparedWorkflowWorker {
  readonly qualification?: LocalDevWorkflowEmissionPreparation;
  readonly requiredNativeEnvironment?: GeneratedApplicationWorkflowArtifact['requiredNativeEnvironment'];
  readonly contract: WorkflowContract; readonly graph: WorkflowContract['graph']; readonly ownsProvider: boolean;
  readonly packRetainedRuntime: boolean; readonly executionTarget: ApplicationRuntimeExecutionTarget; readonly privateConfiguration?: readonly ApplicationLocalPrivateConfiguration[];
  readonly generatedInputs: readonly WorkflowGeneratedInput[];
  readonly pluginInputs: ArtifactWitnessSnapshot['virtual'];
  readonly workerId: string; readonly name: string; readonly workerDir: string; readonly generatedEntrypoint: string;
  readonly sourcePath: string; readonly sourceMapPath: string; readonly manifestPath: string; readonly metafilePath: string;
}

export async function emitWorkflowWorker(
  contract: WorkflowContract, outDir: string, ownsProvider: boolean, applicationEntrypoint: string,
  executionTarget: ApplicationRuntimeExecutionTarget = 'kubernetes', packRetainedRuntime = false,
  privateConfiguration?: readonly ApplicationLocalPrivateConfiguration[],
): Promise<GeneratedApplicationWorkflowArtifact> {
  const artifacts = await emitWorkflowWorkers([{ contract, ownsProvider }], { outDir, applicationEntrypoint,
    executionTarget, packRetainedRuntime, ...(privateConfiguration ? { privateConfiguration } : {}) });
  const artifact = artifacts[0];
  if (!artifact) throw new Error('WORKFLOW_RUNTIME_BATCH_EMPTY');
  return artifact;
}

/** @internal One selected generation; fresh plugins per bounded build, no cross-generation context. */
export async function emitWorkflowWorkers(entries: readonly { readonly contract: WorkflowContract; readonly ownsProvider: boolean }[], options: {
  readonly outDir: string; readonly applicationEntrypoint: string;
  readonly executionTarget: ApplicationRuntimeExecutionTarget; readonly packRetainedRuntime?: boolean;
  readonly privateConfiguration?: readonly ApplicationLocalPrivateConfiguration[];
}): Promise<readonly GeneratedApplicationWorkflowArtifact[]> {
  const captured = entries.map(entry => ({ contract: entry.contract, graph: entry.contract.graph,
    workerId: entry.contract.worker.id, name: kubernetesName(entry.contract.worker.name), ownsProvider: entry.ownsProvider }));
  const outDir = options.outDir, applicationEntrypoint = options.applicationEntrypoint,
    executionTarget = options.executionTarget, packRetainedRuntime = options.packRetainedRuntime ?? false;
  const privateConfiguration = options.privateConfiguration && [...options.privateConfiguration];
  const qualification = captureLocalDevWorkflowEmission(captured,executionTarget);
  if (captured.length === 0) return [];
  const graph = captured[0]?.contract.graph;
  const outputs = new Set<string>();
  for (const entry of captured) {
    if (entry.contract.graph !== graph) throw new Error('WORKFLOW_RUNTIME_BATCH_GENERATION_MISMATCH');
    const source = resolve(outDir, entry.name, 'workflow-worker.mjs');
    if (outputs.has(source)) throw new Error('WORKFLOW_RUNTIME_BATCH_OUTPUT_COLLISION');
    outputs.add(source);
  }
  const artifacts: GeneratedApplicationWorkflowArtifact[] = [];
  if (!qualification) {
    // Every worker of the generation in one bundling pass; code they share is
    // emitted once under the family's shared chunk directory.
    const prepared: PreparedWorkflowWorker[] = [];
    for (const entry of captured) prepared.push(await prepareWorkflowWorker(entry.contract, outDir, entry.ownsProvider,
      executionTarget, false, entry, privateConfiguration));
    const members = await buildGroupedWorkflowWorkers(prepared, outDir, applicationEntrypoint);
    for (const [index, worker] of prepared.entries()) {
      const member = members[index];
      if (!member) throw new Error('WORKFLOW_RUNTIME_BATCH_OUTPUT_UNEXPECTED');
      artifacts.push(await finalizeWorkflowWorker(worker, member.metafile, { root: outDir, modules: member.modules }));
    }
    return artifacts;
  }
  // A selected Local qualification proves one standalone worker program.
  for (const entry of captured) {
    const batch = await prepareWorkflowWorkerBatch([entry], outDir, executionTarget, packRetainedRuntime, privateConfiguration, qualification);
    const emitted = await compilePreparedWorkflowWorkers(batch, outDir, applicationEntrypoint, 'files');
    for (const selected of emitted) artifacts.push(await finalizeWorkflowWorker(selected.worker, selected.metafile));
  }
  return artifacts;
}

async function buildGroupedWorkflowWorkers(prepared: readonly PreparedWorkflowWorker[], outDir: string, applicationEntrypoint: string) {
  const first = prepared[0];
  if (!first) throw new Error('WORKFLOW_RUNTIME_BATCH_EMPTY');
  if (prepared.some(worker => worker.graph !== first.graph || worker.contract.graph !== worker.graph
    || worker.executionTarget !== first.executionTarget)) throw new Error('WORKFLOW_RUNTIME_BATCH_GENERATION_MISMATCH');
  const { members } = await buildRuntimeEntryGroup({
    ...workflowWorkerBuildOptions(first.executionTarget, applicationEntrypoint, first.contract.graph),
    plugins: [
      handlerSourceMetadataPlugin(applicationEntrypoint, { includeMaintainedPackages: false, runtimeGraph: first.contract.graph }),
      nativeRuntimePackagePlugin(first.executionTarget, applicationEntrypoint, true),
      hatchetSingleFileHeartbeatPlugin(), archimancyWorkspaceSourcePlugin(),
    ],
  }, resolve(outDir), prepared.map(worker => ({ input: resolve(worker.generatedEntrypoint), output: resolve(worker.sourcePath) })));
  return members;
}

function workflowWorkerBuildOptions(_executionTarget: ApplicationRuntimeExecutionTarget, applicationEntrypoint: string, _graph: WorkflowContract['graph']) {
  return generatedNodeBundleOptions({ applicationEntrypoint, resolveEntrypoint: true, lineLimit: 160 });
}


/** @internal Captured by the owning generation before its first await.
 * This shallow identity record is DATA, never discovery/profile authority. */
interface WorkflowPreparationEntry {
  readonly contract: WorkflowContract; readonly ownsProvider: boolean;
  readonly workerId: string; readonly name: string; readonly graph: WorkflowContract['graph'];
}

/** The SAME preparation used by the ordinary emitter, separately awaitable by
 * the future private driver BEFORE target compilation. Returns only after real
 * generator writes join; starts no target build (the original Local binding
 * preflight may still invoke SDK transforms) and issues no baseline/current
 * input, configuration, compiler-unit or reuse proof. Caller must retain the
 * genuine current discovery/private scopes and the exact returned generation.
 */
export async function prepareWorkflowWorkerBatch(
  entries: readonly WorkflowPreparationEntry[], outDir: string,
  executionTarget: ApplicationRuntimeExecutionTarget, packRetainedRuntime: boolean,
  privateConfiguration?: readonly ApplicationLocalPrivateConfiguration[],
  qualification?: LocalDevWorkflowEmissionPreparation,
): Promise<readonly PreparedWorkflowWorker[]> {
  if (!entries.length) throw new Error('WORKFLOW_RUNTIME_BATCH_EMPTY');
  if (entries.length > 2) throw new Error('WORKFLOW_RUNTIME_BATCH_SIZE_INVALID');
  const captured = entries.map(entry => Object.freeze({ contract: entry.contract, ownsProvider: entry.ownsProvider,
    workerId: entry.workerId, name: entry.name, graph: entry.graph }));
  const graph = captured[0]?.graph, paths = new Set<string>();
  for (const entry of captured) {
    if (entry.graph !== graph || entry.contract.graph !== entry.graph || entry.contract.worker.id !== entry.workerId
      || kubernetesName(entry.contract.worker.name) !== entry.name) throw new Error('WORKFLOW_RUNTIME_BATCH_GENERATION_MISMATCH');
    const path = resolve(outDir, entry.name, 'workflow-worker.mjs');
    if (paths.has(path)) throw new Error('WORKFLOW_RUNTIME_BATCH_OUTPUT_COLLISION');
    paths.add(path);
  }
  const selectedConfiguration = privateConfiguration && [...privateConfiguration];
  const prepared: PreparedWorkflowWorker[] = [];
  for (const entry of captured) prepared.push(await prepareWorkflowWorker(entry.contract, outDir, entry.ownsProvider,
    executionTarget, packRetainedRuntime, entry, selectedConfiguration, qualification));
  // An earlier worker may drift while a later worker's writes are awaited.
  // Do not expose that generation as a preparation for the driver's current.
  for (const worker of prepared) {
    if (worker.contract.graph !== worker.graph || worker.contract.worker.id !== worker.workerId
      || kubernetesName(worker.contract.worker.name) !== worker.name) throw new Error('WORKFLOW_RUNTIME_BATCH_GENERATION_MISMATCH');
  }
  return Object.freeze(prepared);
}

/** Existing build policy, fresh plugins per invocation, no finalization or
 * authority transfer. Reuse this operation after genuine preparation rather
 * than duplicating its SDK options in a private driver. */
export async function compilePreparedWorkflowWorkers(
  batch: readonly PreparedWorkflowWorker[], outDir: string, applicationEntrypoint: string,
  output: 'files' | 'bytes' = 'files',
): ReturnType<typeof buildPreparedWorkflowBatch<PreparedWorkflowWorker>> {
  // This selects output delivery only. It cannot change the selected graph,
  // generated paths, SDK policy, resolver/plugins or any execution authority.
  if (output !== 'files' && output !== 'bytes') throw new Error('WORKFLOW_RUNTIME_BATCH_OUTPUT_MODE_INVALID');
  if (!batch.length) throw new Error('WORKFLOW_RUNTIME_BATCH_EMPTY');
  if (batch.length > 2) throw new Error('WORKFLOW_RUNTIME_BATCH_SIZE_INVALID');
  const captured = Object.freeze([...batch]), first = captured[0];
  if (!first) throw new Error('WORKFLOW_RUNTIME_BATCH_EMPTY');
  const assertGeneration = () => {
    for (const worker of captured) {
      if (worker.graph !== first.graph || worker.contract.graph !== worker.graph || worker.contract.worker.id !== worker.workerId
        || kubernetesName(worker.contract.worker.name) !== worker.name || worker.qualification !== first.qualification
        || worker.executionTarget !== first.executionTarget
        || (worker.qualification && captured.length !== 1)) throw new Error('WORKFLOW_RUNTIME_BATCH_GENERATION_MISMATCH');
    }
  };
  assertGeneration();
  const buildOptions = {
    ...(output === 'bytes' ? { write: false } : {}),
    ...workflowWorkerBuildOptions(first.executionTarget, applicationEntrypoint, first.contract.graph),
    format: 'esm', metafile: true,
    plugins: [
      ...(first.qualification ? [localDevWorkflowQualificationPlugin(first.generatedEntrypoint)] : []),
      handlerSourceMetadataPlugin(applicationEntrypoint, { includeMaintainedPackages: false, runtimeGraph: first.contract.graph }),
      nativeRuntimePackagePlugin(first.executionTarget, applicationEntrypoint, true),
      hatchetSingleFileHeartbeatPlugin(), archimancyWorkspaceSourcePlugin(),
    ],
  } satisfies import('esbuild').BuildOptions;
  const emitted = await buildPreparedWorkflowBatch(captured, outDir, buildOptions);
  assertGeneration();
  return emitted;
}

async function prepareWorkflowWorker(contract: WorkflowContract, outDir: string, ownsProvider: boolean,
  executionTarget: ApplicationRuntimeExecutionTarget, packRetainedRuntime: boolean,
  identity: { readonly workerId: string; readonly name: string; readonly graph: WorkflowContract['graph'] },
  privateConfiguration?: readonly ApplicationLocalPrivateConfiguration[], qualification?: LocalDevWorkflowEmissionPreparation): Promise<PreparedWorkflowWorker> {
  const { workerId, name, graph } = identity;
  const pluginInputs = Object.freeze([workflowHeartbeatInputIntent()]);
  const assertIdentity = () => {
    if (contract.worker.id !== workerId || kubernetesName(contract.worker.name) !== name || contract.graph !== graph) throw new Error('WORKFLOW_RUNTIME_BATCH_GENERATION_MISMATCH');
  };
  assertIdentity();
  const workerDir = join(outDir, name);
  const generatedEntrypoint = join(workerDir, 'workflow-worker.generated.ts');
  const sourcePath = join(workerDir, 'workflow-worker.mjs');
  const sourceMapPath = `${sourcePath}.map`;
  const manifestPath = join(workerDir, 'workflow-worker.manifest.json');
  const metafilePath = join(workerDir, 'workflow-worker.esbuild-meta.json');
  await mkdir(workerDir, { recursive: true });
  const generatedInputs: WorkflowGeneratedInput[] = [];
  const appendGenerated = (rows: readonly WorkflowGeneratedInput[]) => { for (const row of rows) generatedInputs.push(row); };
  const memberHandlers = localWorkflowTaskMembers(contract, executionTarget, Boolean(qualification));
  for (const handler of [...contract.tasks.map((entry) => entry.handler), ...contract.workflows.map((entry) => entry.handler)]) {
    const capabilityNames = handler.kind === 'taskHandler'
      ? (handler.capabilities ?? []).map((reference) => {
          const provider = contract.capabilities.find(
            (candidate) => candidate.id === reference.nodeId,
          );
          if (!provider) {
            throw new Error(
              `Workflow handler ${handler.id} references unavailable capability ${reference.nodeId}.`,
            );
          }
          return provider.interface;
        })
      : [];
    const modelBindingNames = handler.kind === 'taskHandler'
      ? functionNativeModelBindingNames(
          new Map(contract.graph.nodes.map((node) => [node.id, node])),
          handler.functionNativeTransaction,
        )
      : undefined;
    generatedInputs.push(await writeWorkflowGeneratedInput(
      join(workerDir, handlerModuleFile(handler.id)),
      generatedHandlerModule(handler, capabilityNames, memberHandlers.has(handler.id), modelBindingNames),
    ));
    if (handler.kind === 'taskHandler' && handler.operationPrincipalSource) {
      generatedInputs.push(await writeWorkflowGeneratedInput(join(workerDir, operationPrincipalModuleFile(handler.id)), generatedOperationPrincipalModule(handler)));
    }
  }
  for (const saga of contract.sagas) {
    generatedInputs.push(await writeWorkflowGeneratedInput(
      join(workerDir, handlerModuleFile(saga.id)),
      generatedSagaHandlerModule(saga),
    ));
  }
  appendGenerated(await writeWorkflowFunctionNativeOperationCallbackModules(workerDir, contract));
  for (const effect of uniqueWorkflowProjectionEffects(contract)) appendGenerated(await writeWorkflowProjectionCallbackModules(workerDir, effect));
  appendGenerated(await writeWorkflowPrivateProviderModules(workerDir, contract));
  const registeredReaders = createApplicationRequiredNativeEnvironment();
  const generatedSource = qualification ? generatedLocalDevWorkflowQualificationSource(contract,registeredReaders)
    : generatedWorkerSource(contract, executionTarget, registeredReaders);
  if (qualification) bindLocalDevWorkflowEmissionSource(qualification,contract,generatedSource);
  if (executionTarget === 'local') await assertGeneratedRuntimeBindingsClosed(generatedSource, 'ts');
  generatedInputs.push(await writeWorkflowGeneratedInput(generatedEntrypoint, generatedSource));
  const requiredNativeEnvironment = registeredReaders.manifest();
  assertIdentity();
  return Object.freeze({ generatedInputs: Object.freeze(generatedInputs), pluginInputs, contract, graph, ownsProvider, packRetainedRuntime, executionTarget, workerId, name, workerDir, generatedEntrypoint,
    ...(qualification ? { qualification } : {}),
    ...(executionTarget === 'local' && requiredNativeEnvironment.environmentNames.length > 0 ? { requiredNativeEnvironment } : {}),
    sourcePath, sourceMapPath, manifestPath, metafilePath, ...(privateConfiguration ? { privateConfiguration } : {}) });
}

async function finalizeWorkflowWorker(worker: PreparedWorkflowWorker, metafile: Metafile,
  shared?: { readonly root: string; readonly modules: readonly string[] }): Promise<GeneratedApplicationWorkflowArtifact> {
  const { contract, ownsProvider, packRetainedRuntime, executionTarget, privateConfiguration, name, workerDir, sourcePath, sourceMapPath, manifestPath, metafilePath } = worker;
  if (contract.graph !== worker.graph || contract.worker.id !== worker.workerId || kubernetesName(contract.worker.name) !== name) throw new Error('WORKFLOW_RUNTIME_BATCH_GENERATION_MISMATCH');
  const runtimeEndpoints = workflowWorkerRuntimeEndpoints(contract, executionTarget);
  const queryAuthorityCredentials = Object.fromEntries(
    (contract.queryEffects?.authorities ?? []).map((authority) => [authority.environmentName, 'task-query-authority' as const]),
  );
  const isRivetWorkflowEngine = contract.provider.implementation === 'rivet-workflows';
  const finalized = await finalizeGeneratedWorkerArtifact({
    graphName: contract.graphName,
    workloadName: name,
    role: 'workflow-worker',
    artifactDir: workerDir,
    sourcePath,
    sourceMapPath,
    entrypoint: '/app/workflow-worker.mjs',
    baseImage: contract.image,
    metafile,
    manifestPath,
    metafilePath,
    ...(shared ? { moduleClosure: shared } : {}),
    verifyBindingsClosed: executionTarget === 'local',
    recordExecutionFiles: executionTarget === 'local' && hasLocalWorkerMemberExports(metafile, sourcePath),
    packRetainedRuntime,
    credentialKindOverrides: queryAuthorityCredentials,
    buildResources: ({ container, digest }) =>
      workflowResources(contract, name, container.image, digest, ownsProvider, privateConfiguration),
    buildManifest: ({ container, digest, sizeBytes }) => ({
      apiVersion: 'archimancy.workflow/v1alpha1',
      kind: 'GeneratedWorkflowWorker',
      metadata: { name },
      spec: {
        graph: contract.graphName,
        worker: contract.worker.id,
        provider: isRivetWorkflowEngine
          ? { interface: 'WorkflowEngine', implementation: 'rivet-workflows', pool: stringConfig(contract.providerConfig.pool) || 'workflows' }
          : { interface: 'WorkflowEngine', implementation: 'hatchet', version: stringConfig(contract.providerConfig.serverVersion) },
        tasks: contract.tasks.map(({ task }) => task.id),
        workflows: contract.workflows.map(({ workflow }) => workflow.id),
        sagas: contract.sagas.map((saga) => saga.id),
        runtimeEndpoints,
        runtime: {
          entrypoint: sourcePath,
          sourceMap: sourceMapPath,
          digest,
          sizeBytes,
          distribution: 'ociImage',
          packageManagerAtStartup: false,
          image: container.image,
          baseImage: container.baseImage,
          ...(isRivetWorkflowEngine
            ? { runtimeAdapter: '@archimancy/runtime-rivet/workflow-worker' }
            : { hatchetHeartbeat: 'inProcessPinnedSdkAdapter' }),
        },
        container,
        guarantees: {
          tasks: 'atLeastOnceRetrySafe',
          workflows: 'durableHistory',
          sagas: contract.sagas.length > 0 ? 'fencedPostgresReceiptsAndReverseCompensation' : 'unused',
          externalEffects: 'declaredDurableBoundariesOnly',
          operationalAuthority: isRivetWorkflowEngine ? 'rivetActorSqlite' : 'hatchetPostgres',
          canonicalAuthority: 'archimancyModelTransactions',
        },
        deployment: contract.worker.deployment,
      },
    }),
  });
  const callerOwners = workflowGatewayCallerOwners(contract.gatewayCallers);
  const workflowGateway = callerOwners.length > 0 ? {
    endpoint: applicationWorkflowGatewayEndpoint(contract.worker),
    namespace: contract.namespace,
    callers: callerOwners,
  } : undefined;
  const credentialProjections = workflowWorkerCredentialProjections(contract);
  const kubernetesPermissions = contract.gatewayCallers.length > 0
    ? [{
        apiGroup: 'authentication.k8s.io',
        resource: 'tokenreviews',
        scope: 'Cluster' as const,
        verbs: ['create'],
      }, {
        apiGroup: 'coordination.k8s.io',
        resource: 'leases',
        scope: 'Namespaced' as const,
        verbs: ['create', 'delete', 'get', 'list', 'update', 'patch'],
      }]
    : [];
  const frameworkCredentials = workflowApplicationCursorSecret(contract)
    && !finalized.frameworkCredentials.some((credential) => credential.environmentName === 'ARCHIMANCY_CURSOR_SECRET')
    ? [...finalized.frameworkCredentials, { kind: 'cursor' as const, environmentName: 'ARCHIMANCY_CURSOR_SECRET' }]
        .sort((left, right) => left.environmentName.localeCompare(right.environmentName))
    : finalized.frameworkCredentials;
  const artifact: GeneratedApplicationWorkflowArtifact = {
    name,
    workerId: contract.worker.id,
    databaseConsumerNodeIds: contract.databaseConsumerNodeIds,
    ...(contract.signalEffects ? { signalDatabaseConnectionEnvName: contract.signalEffects.database.connectionEnvName } : {}),
    ...(worker.requiredNativeEnvironment ? { requiredNativeEnvironment: worker.requiredNativeEnvironment } : {}),
    sourcePath,
    sourceMapPath,
    manifestPath,
    metafilePath,
    digest: finalized.digest,
    sizeBytes: finalized.sizeBytes,
    container: finalized.container,
    resources: finalized.resources,
    runtimeEndpoints,
    frameworkCredentials,
    ...(workflowGateway ? { workflowGateway } : {}),
    credentialProjections,
    kubernetesPermissions,
  };
  if (worker.qualification) {
    // Re-read after packing: an omitted/changed execution entry is not issued.
    const [generatedSource,retainedOutput] = await Promise.all([readFile(worker.generatedEntrypoint,'utf8'),readFile(sourcePath,'utf8')]);
    return recordLocalDevWorkflowEmission(worker.qualification,contract,artifact,generatedSource,retainedOutput);
  }
  return artifact;
}
// typecast-file-boundary: Generated workflow source is emitted from already validated semantic contracts; assertions preserve literal AST/source discriminants at this compiler boundary.


/** Exact native selected proof omits only the Kubernetes worker-token projection. */
export function workflowWorkerCredentialProjections(contract: WorkflowContract): readonly ApplicationArtifactCredentialProjection[] {
  const projections: ApplicationArtifactCredentialProjection[] = [];
  if (contract.provider.implementation !== 'rivet-workflows') {
    if (contract.nativeLocalCredentialBinding) {
      if (contract.executionTarget !== 'local') throw new Error('Workflow native local credential projection requires its local execution mode.');
      const current = validateNativeLocalWorkflowCredentialBinding(contract.graph, contract.provider, contract.namespace, contract.worker.id);
      if (canonicalJsonV1String(current) !== canonicalJsonV1String(contract.nativeLocalCredentialBinding)) {
        throw new Error('Workflow native local credential projection has no exact selected binding.');
      }
    } else {
      projections.push({ target: 'kubernetes', namespace: contract.namespace, name: contract.workerTokenSecret, keys: [contract.tokenKey] });
    }
  }
  const cursorSecret = workflowApplicationCursorSecret(contract);
  if (cursorSecret && contract.executionTarget !== 'local') {
    projections.push({
      target: 'kubernetes',
      namespace: contract.namespace,
      name: cursorSecret.name,
      keys: [cursorSecret.key],
    });
  }
  return projections;
}

/** @internal Endpoint names denote exact semantic receivers, never caller URLs. */
export function workflowWorkerRuntimeEndpoints(contract: WorkflowContract, executionTarget: ApplicationRuntimeExecutionTarget): readonly ApplicationRuntimeEndpointDependency[] {
  const endpointDependencies: ApplicationRuntimeEndpointDependency[] = [
    ...(contract.queryEffects?.queries ?? []).map(({ gateway, endpointEnvironmentName }) => ({ nodeId: gateway.id, environmentName: endpointEnvironmentName })),
    ...(contract.feedEffects?.feeds ?? []).map(({ feed, environmentName }) => ({ nodeId: feed.id, environmentName })),
  ];
  if (executionTarget === 'local' && contract.actorEffects) endpointDependencies.push({
    nodeId: contract.actorEffects.applicationHostNodeId,
    environmentName: applicationRuntimeEndpointEnvironmentName(contract.actorEffects.applicationHostNodeId), requiredAt: 'invocation',
  });
  const endpoints = new Map<string, ApplicationRuntimeEndpointDependency>();
  for (const endpoint of endpointDependencies) {
    const previous = endpoints.get(endpoint.environmentName);
    // A receiver used during startup remains a prerequisite even if another
    // use only invokes it later. Never erase the stronger declaration.
    if (!previous || (previous.requiredAt === 'invocation' && endpoint.requiredAt !== 'invocation')) endpoints.set(endpoint.environmentName, endpoint);
  }
  return [...endpoints.values()].sort((left, right) => left.environmentName.localeCompare(right.environmentName));
}
