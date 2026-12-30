// typecast-file-boundary: Workflow source generation turns validated contracts into deterministic, bundle-ready TypeScript modules.
import { applicationQueryHandleOperation } from '../application-query-gateways.js';
import { generatedSharedPostgresClient, generatedSharedPostgresImport } from '../generated-postgres-pool.js';
import { applicationAnonymousIntakeAppendOnly } from '@archimancy/deployment-compiler';
import { workflowWorkerExecutionUnit } from './execution-unit.js';
import { workflowRivetPoolRoutingFromGraph } from './resources.js';
import { localDevWorkflowQualificationSpecifier } from './local-dev-qualification.js';
import { createHash } from 'node:crypto';
import { generatedCloseServerSource, generatedEventLoopHealthProbeSource, generatedListenHttpServerSource, generatedMainModuleEnteredSource, generatedRequiredEnvSourceFor, generatedShutdownSource } from '../generated-worker-prelude.js';
import { settleCompilerEmissions } from '../emission-settlement.js';
import { functionNativeDeleteDatabase, functionNativeDeleteOperationList, functionNativeDeleteOperationsSource, functionNativeDeleteRegistrations } from '../application-native-delete-operations.js';
import { nativeModelChangeLogGranularity, suppressedUnconsumedModelLifecycleEvents } from '../application-native-edit-lifecycle.js';
import { applicationNativeOperationCallbackFiles, generatedApplicationNativeOperationsSource } from '../application-native-operation-registration.js';
import { compileApplicationOperationCatalog } from '../application-operations/index.js';
import { writeWorkflowGeneratedInput, type WorkflowGeneratedInput } from './generated-input.js';
import { generatedWorkerMemberSlots, localWorkerMember, type LocalWorkerMember } from '../local-worker-members.js';
import { localQueryMemberEmissionSelected } from '../application-reactive/local-query-members.js';
import { join } from 'node:path';
import type {
  ApplicationCallableProviderBinding,
  ApplicationCallableProviderRuntimeOperation,
  ApplicationCommandHandlerNode,
  ApplicationCommandNode,
  ApplicationEventNode,
  ApplicationGraph,
  ApplicationSagaNode,
  ApplicationStreamNode,
  ApplicationTaskHandlerNode,
  ApplicationWorkflowHandlerNode,
} from '@archimancy/core';
import type { ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { applicationPrivatePostgresConnectionIdentity, applicationRuntimeEndpointEnvironmentName, applicationRuntimeSecretConnectionAlias, applicationRuntimeSecretDatabaseEnvironmentName, applicationRuntimeSecretRequestKeyEnvironmentName } from '@archimancy/deployment-contract';
import type { Plugin, OnLoadResult } from 'esbuild';
import { currentArtifactWitnessSession, type ArtifactWitnessSnapshot } from '../bundling/artifact-build-witnesses.js';
import { encodeApplicationBuildPluginInputObservation } from '../bundling/application-build-input-observation.js';
import { hasEmptyApplicationBuildImportAttributes } from '../bundling/application-build-import-attributes.js';
import { generatedApplicationInternalActorAdmissionCodecSource } from '../application-actor-invocation.js';
import {
  absoluteDependencyImports,
  capturedApplicationInjectFacade,
  generatedCallbackFactoryModule,
  type GeneratedCallbackFactoryModuleOptions,
} from '../application-callback-module.js';
import {
  type ApplicationRuntimeExecutionTarget,
  applicationEventLogTransportSelection,
  generatedApplicationEventLogPublisherSource,
} from '../application-event-log-runtime-source.js';
import {
  commandHandlerEditModelsSource,
  commandHandlerWrittenModels,
  lowerFunctionNativeTransactionBindings,
  nestedApplicationCallbackObjectSource,
  nestedApplicationCallbackVariable,
  nestedApplicationCommandDefinition,
  nestedApplicationEventDefinition,
  nestedApplicationReadModelFacadeSource,
  requiredApplicationGraphNode,
} from '../application-nested-operation-source.js';
import {
  generatedApplicationTelemetryImports,
  generatedApplicationTelemetryRuntimeSource,
} from '../application-observability-runtime-source.js';
import { applicationSignalGrantPermissionId } from '../application-operations/index.js';
import { assertGeneratedWorkerProviderOperation, generatedApplicationProviderOperationValue } from '../application-provider-telemetry-source.js';
import { createApplicationRequiredNativeEnvironment } from '../application-required-native-environment.js';
import { compressedGeneratedJson, generatedCompressedJsonImports } from '../generated-compressed-json.js';
import { createGeneratedJsonConstantPool } from '../generated-json-constant-pool.js';
import { generatedPrivateProviderFileReaders, nativeQueryPrivateProviderFilesImport } from '../pipeline/generated-native-private-credential-reader.js';
import { nativePrivateConfigurationFileMember, nativePrivateConfigurationFileReference, nativePrivateConfigurationSlotAbsent } from '../pipeline/native-private-configuration-files.js';
import { nativePrivateCredentialCompilationActive, nativePrivateCredentialReference } from '../pipeline/native-private-credential-references.js';
import { structuredGenerationSelection, type WorkflowContract, type WorkflowFunctionNativeTransactionContract, type WorkflowOperationAliasContract, type WorkflowTaskObjectContract, type WorkflowTaskProjectionContract } from './contracts.js';
import {
  privateProviderBranchVariable,
  privateProviderCallbackModuleFile,
  privateProviderConstructorModuleFile,
  privateProviderMountPath,
  privateProviderRuntimeVariable,
  privateProviderValidatorModuleFile,
} from './provider-private-runtime.js';
import { jsName, kubernetesName, numberConfig, objectConfig, stringConfig, workflowObjectEnabledEnvironment } from './utilities.js';

/**
 * The worker-credential wait of a workflow worker's init container, as a self-contained module script
 * (`node --input-type=module -e`). It depends on nothing but Node: not on the worker bundle (which is
 * compressed, over a dozen MB and hundreds of MB resident once evaluated) and not on the Hatchet SDK, so
 * the init container holds a few tens of MB and nothing of the application is read or evaluated.
 * It asks the engine's API exactly what the SDK's worker listing asks: the projected token is accepted
 * once `GET /api/v1/tenants/<tenant>/worker` answers it.
 */
export const workflowCredentialPreflightScript = `const { readFile } = await import('node:fs/promises');
const timeoutMs = 600_000;
const tokenFile = process.env.ARCHIMANCY_WORKFLOW_TOKEN_FILE;
if (!tokenFile) throw new Error('Missing required workflow runtime environment variable ARCHIMANCY_WORKFLOW_TOKEN_FILE');
const startedAt = Date.now();
for (let attempt = 1; ; attempt += 1) {
  try {
    const token = (await readFile(tokenFile, 'utf8')).trim();
    if (!token) throw new Error('empty workflow token');
    const claims = JSON.parse(Buffer.from(token.split('.')[1] ?? '', 'base64url').toString('utf8'));
    const origin = String(process.env.HATCHET_CLIENT_API_URL || claims.server_url).replace(/[/]+$/u, '');
    const response = await fetch(origin + '/api/v1/tenants/' + claims.sub + '/worker', { headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(10_000) });
    if (!response.ok) throw new Error('workflow engine answered ' + response.status);
    break;
  } catch {
    if (Date.now() - startedAt >= timeoutMs) {
      throw new Error('archimancy-workflow-credential-timeout: Hatchet did not accept the projected worker token within ' + timeoutMs + 'ms');
    }
    console.error(JSON.stringify({ event: 'archimancy-workflow-credential-wait', attempt }));
    await new Promise((resolve) => setTimeout(resolve, Math.min(5_000, 250 * (2 ** Math.min(attempt - 1, 5)))));
  }
}
`;

export function handlerModuleFile(id: string): string {
  return `handler-${createHash('sha256').update(id).digest('hex').slice(0, 12)}.generated.ts`;
}

function handlerVariable(id: string): string {
  return `handler_${createHash('sha256').update(id).digest('hex').slice(0, 12)}`;
}

export function operationPrincipalModuleFile(id: string): string {
  return `principal-${createHash('sha256').update(id).digest('hex').slice(0, 12)}.generated.ts`;
}

function operationPrincipalVariable(id: string): string {
  return `principal_${createHash('sha256').update(id).digest('hex').slice(0, 12)}`;
}

export function taskServicePrincipalInput(
  serviceIdentity: NonNullable<ApplicationTaskHandlerNode['serviceIdentity']>,
  authorizationVersion: string,
): { readonly id: string; readonly authorizationVersion: string } {
  return Object.freeze({
    // canonicalApplicationTaskServicePrincipal() accepts the authored service
    // name and constructs the application-qualified identity. Passing the
    // already-qualified identity ID double-prefixes the runtime principal and
    // makes its static grants impossible to match.
    id: serviceIdentity.subject,
    authorizationVersion,
  });
}

function workflowOperationAliasesSource(
  aliases: Readonly<Record<string, WorkflowOperationAliasContract>>,
): string {
  const entries = Object.entries(aliases).map(([alias, binding]) => {
    const projection = binding.projectionSource
      ? `, project: (${binding.projectionSource})`
      : '';
    return `${JSON.stringify(alias)}: { commandId: ${JSON.stringify(binding.commandId)}, operationId: ${JSON.stringify(binding.operationId)}, boundKeys: ${JSON.stringify(binding.boundKeys)}, envelope: ${JSON.stringify(binding.envelope)}${projection} }`;
  });
  return `{ ${entries.join(', ')} }`;
}

export function generatedWorkerSource(
  contract: WorkflowContract,
  executionTarget: ApplicationRuntimeExecutionTarget = 'kubernetes',
  registeredNativeEnvironment?: ReturnType<typeof createApplicationRequiredNativeEnvironment>,
): string {
  return workerSource(contract, executionTarget, registeredNativeEnvironment, false);
}

/** @internal Qualification-only producer, never selected by normal artifact
 * emission or DEV. Requires the fixed private resolver; no authored helper path,
 * environment flag, provider selector or package entrypoint is introduced. */
export function generatedLocalDevWorkflowQualificationSource(
  contract: WorkflowContract,
  registeredNativeEnvironment: ReturnType<typeof createApplicationRequiredNativeEnvironment>,
): string {
  if (!workflowWorkerExecutionUnit(contract).declarations.length) throw new Error('LOCAL_DEV_WORKFLOW_QUALIFICATION_MEMBERSHIP_EMPTY');
  return workerSource(contract, 'local', registeredNativeEnvironment, true);
}

function workerSource(
  contract: WorkflowContract,
  executionTarget: ApplicationRuntimeExecutionTarget,
  registeredNativeEnvironment: ReturnType<typeof createApplicationRequiredNativeEnvironment> | undefined,
  qualification: boolean,
): string {
  const isRivetWorkflowEngine = contract.provider.implementation === 'rivet-workflows';
  const rivetPoolRouting = isRivetWorkflowEngine
    ? workflowRivetPoolRoutingFromGraph(contract.graph, contract.providerConfig)
    : undefined;
  const rivetCompiledWorkerPool = rivetPoolRouting?.workerPools[contract.worker.id]
    ?? (stringConfig(contract.providerConfig.pool) || 'workflows');
  const rivetCompiledContractPools = rivetPoolRouting?.isSplit
    ? rivetPoolRouting.contractPools
    : undefined;
  if (isRivetWorkflowEngine && qualification) {
    throw new Error('LOCAL_DEV_WORKFLOW_QUALIFICATION_UNSUPPORTED_ENGINE: qualification requires WorkflowEngine.hatchet.');
  }
  const declarationFactory = isRivetWorkflowEngine
    ? 'rivetEngine'
    : qualification ? 'localDevDeclarationPreparation' : 'hatchet';
  const jsonPool = createGeneratedJsonConstantPool();
  const emitJson = (value: unknown) => jsonPool.emit(value);
  if (executionTarget === 'local' && !registeredNativeEnvironment) throw new Error('LOCAL_WORKFLOW_REQUIRED_READER_REGISTRY_MISSING');
  const requiredNativeEnvironment = registeredNativeEnvironment ?? createApplicationRequiredNativeEnvironment();
  // Native Local has no selector-environment authority. Refuse only a
  // reached capability whose selected contract still needs that projection.
  if (executionTarget === 'local') {
    for (const capability of contract.capabilities) {
      if (capability.interface === 'AI' && contract.nativeAI?.providerConfig.kind === 'application-provider-selection') {
        throw new Error('LOCAL_WORKFLOW_CAPABILITY_SELECTION_UNRESOLVED: capability=AI');
      }
      if (capability.interface === 'StructuredGeneration' && capability.config?.kind === 'application-provider-selection') {
        throw new Error('LOCAL_WORKFLOW_CAPABILITY_SELECTION_UNRESOLVED: capability=StructuredGeneration');
      }
    }
  }
  if (contract.gatewayCallers.length > 0 && !contract.workflowGateway) {
    throw new Error(`Workflow worker ${contract.worker.id} has admitted gateway callers without a WorkflowGateway provider binding.`);
  }
  const tasksByName = new Map(contract.tasks.map((entry) => [entry.task.name, entry] as const));
  // On Rivet, inline single-step workflows directly into the workflow's own
  // rivetkit/workflow actor (native ctx.step('execute', ...)) when the step task
  // lives on this same worker, avoiding a redundant child '<workflow>.step' actor.
  const inlinedRivetSingleStepTasks = new Map(
    isRivetWorkflowEngine
      ? contract.workflows.flatMap(({ handler, workflow }) => {
          if (
            handler.taskBindings.length !== 1
            || handler.childWorkflowBindings.length > 0
            || (handler.signalBindings?.length ?? 0) > 0
          ) {
            return [];
          }
          const binding = handler.taskBindings[0];
          const stepName = binding && binding.alias === 'run' ? contract.contractNames[binding.task.nodeId] : undefined;
          if (stepName !== `${workflow.name}.step`) return [];
          const stepEntry = tasksByName.get(stepName);
          return stepEntry ? [[workflow.name, stepEntry] as const] : [];
        })
      : [],
  );
  const inlinedRivetStepTaskIds = new Set(
    [...inlinedRivetSingleStepTasks.values()].map((entry) => entry.task.id),
  );
  const handlers = [
    ...contract.tasks.map((entry) => entry.handler),
    ...contract.workflows
      .filter((entry) => !inlinedRivetSingleStepTasks.has(entry.workflow.name))
      .map((entry) => entry.handler),
    ...contract.sagas,
  ];
  const workflowProfile = objectConfig(contract.providerConfig.profile);
  const workflowProfileVariants = Array.isArray(workflowProfile.variants)
    ? workflowProfile.variants.filter((variant): variant is string => typeof variant === 'string')
    : [];
  const memberHandlers = localWorkflowTaskMembers(contract, executionTarget, Boolean(qualification));
  const handlerImports = handlers
    .map((handler) => `import { createHandler as ${handlerVariable(handler.id)}${memberHandlers.has(handler.id)
      ? `, createHandlerMemberImports as ${handlerVariable(handler.id)}MemberImports` : ''} } from ${JSON.stringify(`./${handlerModuleFile(handler.id)}`)};`)
    .concat(contract.tasks.flatMap(({ handler }) => handler.operationPrincipalSource
      ? [`import { principal as ${operationPrincipalVariable(handler.id)} } from ${JSON.stringify(`./${operationPrincipalModuleFile(handler.id)}`)};`]
      : []))
    .concat(uniqueWorkflowProjectionEffects(contract).flatMap((effect) => workflowProjectionCallbackImports(effect)))
    .concat(contract.tasks.flatMap(({ handler }) =>
      workflowTaskProviderRuntimeOperations(handler).map(
        ({ runtime, variable }) =>
          `import { ${runtime.export} as ${variable} } from ${JSON.stringify(runtime.module)};`,
      )))
    .concat((contract.privateProviderEffects?.providers ?? []).flatMap(
      (provider) => provider.branches.flatMap((branch) =>
        branch.runtime || branch.callbackRuntime
          ? [
              `import { createConstructor as ${privateProviderBranchVariable(provider.provider.id, branch.variant, 'construct')} } from ${JSON.stringify(`./${privateProviderConstructorModuleFile(provider.provider.id, branch.variant)}`)};`,
              `import { createValidator as ${privateProviderBranchVariable(provider.provider.id, branch.variant, 'validate')} } from ${JSON.stringify(`./${privateProviderValidatorModuleFile(provider.provider.id, branch.variant)}`)};`,
            ]
          : []),
    ))
    .filter((statement, index, statements) =>
      statements.indexOf(statement) === index)
    .join('\n');
  // A single-step workflow runs its callback as its one task ('<workflow>.step',
  // bound as 'run'); that task continues the workflow itself as new.
  const singleStepWorkflows = new Map(contract.workflows.flatMap(({ handler, workflow }) => handler.taskBindings
    .filter((binding) => binding.alias === 'run' && contract.contractNames[binding.task.nodeId] === `${workflow.name}.step`)
    .map((binding) => [contract.contractNames[binding.task.nodeId], workflow.name] as const)));
  const contractVersions = Object.fromEntries(
    contract.graph.nodes.flatMap((node) =>
      node.kind === 'workflow' || node.kind === 'task'
        ? [[node.id, node.contract.version] as const]
        : [],
    ),
  );
  const members = [...localWorkflowTaskMembers(contract, executionTarget, Boolean(qualification))].map(([id, member]) =>
    ({ member, factory: handlerVariable(id), bindings: `${handlerVariable(id)}MemberImports` }));
  const slots = new Map(members.map(({ member }) => [member.id, member.variable]));
  const taskDeclarations = contract.tasks.map(({ handler, task }) => {
    const slot = slots.get(handler.id);
    const continuedWorkflow = singleStepWorkflows.get(task.name);
    const errors = Object.fromEntries(task.contract.errors.map((error) => [error.name, error.schema.jsonSchema]));
    const capabilities = (handler.capabilities ?? []).map((reference) => reference.interface);
    const operations = contract.operationEffects?.aliases[handler.id] ?? {};
    const queries = contract.queryEffects?.aliases[handler.id] ?? {};
    const projections = contract.projectionEffects?.aliases[handler.id] ?? {};
    const objects = contract.objectEffects?.aliases[handler.id] ?? {};
    const providerAccounting = contract.providerAccountingEffects?.aliases[handler.id] ?? {};
    const childBindings = Object.fromEntries(
      (handler.childWorkflowBindings ?? []).map((binding) => [
        binding.alias,
        contract.contractNames[binding.workflow.nodeId],
      ]),
    );
    const actorBindings = handler.actors ?? [];
    const actorEffects = contract.actorEffects?.actors.filter(
      (candidate) => candidate.taskHandlerId === handler.id,
    ) ?? [];
    const authorityEnvelopes = [...new Map([
      ...Object.values(operations).map((binding) => [
        binding.envelope.id,
        binding.envelope,
      ] as const),
      ...actorEffects.map((effect) => [
        effect.workloadAuthority.id,
        effect.workloadAuthority,
      ] as const),
    ]).values()];
    const capabilityBindings = (handler.capabilities ?? []).map((reference) => {
      const provider = contract.capabilities.find(
        (candidate) => candidate.id === reference.nodeId,
      );
      if (!provider) {
        throw new Error(
          `Workflow handler ${handler.id} references unavailable capability ${reference.nodeId}.`,
        );
      }
      return {
        path: provider.interface,
        value: `Object.freeze({ name: ${JSON.stringify(provider.interface)} })`,
      };
    });
    const principal = handler.serviceIdentity
      ? JSON.stringify(taskServicePrincipalInput(
          handler.serviceIdentity,
          contract.operationCatalog?.revision ?? 'canonical-authority',
        ))
      : handler.operationPrincipalSource
        ? `${operationPrincipalVariable(handler.id)}(validInput)`
        : JSON.stringify({
            id: `workflow-task:${task.name}`,
            authorizationVersion:
              contract.operationCatalog?.revision ?? 'canonical-authority',
          });
    const functionNativeTransaction = contract.functionNativeTransactions?.find(
      (transaction) => transaction.taskHandlerId === handler.id,
    );
    const providerOperationBindings = workflowTaskProviderRuntimeOperations(
      handler,
    );
    const hasProviderOperations = providerOperationBindings.length > 0
      || (handler.providerBindings ?? []).some(
        (binding) => Boolean(binding.privateRuntime && binding.operation),
      );
    const capabilityBindingPaths = new Set(
      capabilityBindings.map((binding) => binding.path),
    );
    const tokenProviderBindings = workflowTaskTokenProviderBindings(
      handler,
      capabilityBindingPaths,
    );
    const directBindings = nestedCallbackBindingsSource([
      ...capabilityBindings,
      ...tokenProviderBindings,
      ...providerOperationBindings.map(({ binding, variable }) => ({
        path: binding.identifier,
        value: generatedApplicationProviderOperationValue(binding, variable),
      })),
      ...(handler.providerBindings ?? []).flatMap((binding) => {
        const value = privateProviderBindingSource(contract, binding);
        return value
          ? [{
              path: binding.identifier,
              value: binding.operation
                ? generatedApplicationProviderOperationValue(binding, value)
                : value,
            }]
          : [];
      }),
      ...(handler.childWorkflowBindings ?? []).map((binding) => {
        const targetContract = contract.contractNames[binding.workflow.nodeId];
        const targetVersion = contractVersions[binding.workflow.nodeId] ?? 'v1';
        return {
          path: binding.alias,
          value: `directWorkflowHandle('applicationWorkflow', ${JSON.stringify(targetContract)}, ${JSON.stringify(targetVersion)}, (input, options) => scopedTaskWorkflowRuntime.run(${JSON.stringify(targetContract)}, input, options), scopedTaskWorkflowRuntime)`,
        };
      }),
      ...(handler.operations ?? []).map((binding) => ({
        path: binding.alias,
        value: functionNativeTransaction?.mode === 'write'
          ? `bindApplicationFunctionNativeOperationHandle(functionNativeTaskOperationHandles[${JSON.stringify(handler.id)}][${JSON.stringify(binding.alias)}], scopedTaskOperation(${JSON.stringify(binding.alias)}), scopedTaskOperation(${JSON.stringify(binding.alias)}))`
          : `scopedTaskOperation(${JSON.stringify(binding.alias)})`,
      })),
      ...(handler.queries ?? []).map((binding) => ({
        path: binding.alias,
        value: `scopedTaskQuery(${JSON.stringify(binding.alias)})`,
      })),
      ...(handler.projections ?? []).map((binding) => ({
        path: binding.alias,
        value: `scopedTaskProjection(${JSON.stringify(binding.alias)})`,
      })),
      ...(handler.objects ?? []).map((binding) => ({
        path: binding.alias,
        value: `scopedTaskObject(${JSON.stringify(binding.alias)}, ${JSON.stringify(objects[binding.alias]?.operations ?? null)})`,
      })),
      ...actorBindings.map((binding) => ({
        path: binding.alias,
        value: (() => {
          const effect = actorEffects.find((candidate) => candidate.alias === binding.alias);
          if (!effect) throw new Error(`Workflow task ${handler.id} actor ${binding.alias} has no compiled actor effect.`);
          const envelope = JSON.stringify(effect.workloadAuthority);
          return binding.memberKind === 'alarm'
            ? `(key, at, input, options) => { const scope = requiredTaskInvocationScope('actor', ${JSON.stringify(binding.alias)}); return invokeApplicationActorMember(scope.taskExecution, scope.taskPrincipal, ${JSON.stringify(task.name)}, ${JSON.stringify(binding.actor.nodeId.replace(/^actor\./u, ''))}, ${JSON.stringify(binding.member)}, ${JSON.stringify(binding.memberKind)}, ${envelope}, key, input, { ...options, scheduledAt: at instanceof Date ? at.toISOString() : at }); }`
            : `(key, input, options) => { const scope = requiredTaskInvocationScope('actor', ${JSON.stringify(binding.alias)}); return invokeApplicationActorMember(scope.taskExecution, scope.taskPrincipal, ${JSON.stringify(task.name)}, ${JSON.stringify(binding.actor.nodeId.replace(/^actor\./u, ''))}, ${JSON.stringify(binding.member)}, ${JSON.stringify(binding.memberKind)}, ${envelope}, key, input, options); }`;
        })(),
      })),
      ...(handler.feedBindings ?? []).map((binding) => {
        const effect = contract.feedEffects?.feeds.find(
          (candidate) => candidate.handlerId === handler.id && candidate.alias === binding.alias,
        );
        if (!effect) {
          throw new Error(`Workflow task ${handler.id} feed ${binding.alias} has no compiled feed effect.`);
        }
        return {
          path: binding.alias,
          value: `feedHandle(${JSON.stringify(effect.feed.definition.id)}, ${JSON.stringify(effect.environmentName)})`,
        };
      }),
      ...(handler.signalBindings ?? []).map((binding) => ({
        path: binding.alias,
        value: `signalDefinitions[${JSON.stringify(binding.id)}]`,
      })),
      ...((handler.signalBindings?.length ?? 0) > 0
        ? [{ path: 'workflow', value: 'scopedWorkflowSignals' }]
        : []),
      ...functionNativeTaskCallbackBindingEntries(
        functionNativeTransaction,
        new Set((handler.operations ?? []).map((binding) => binding.alias)),
      ),
    ]);
    const functionNativeRuntime = !functionNativeTransaction
      ? ''
      : functionNativeTransaction.mode === 'read'
        ? `withApplicationNativeModelReadClients(await functionNativeTaskReadClients(${JSON.stringify(handler.id)}, context, delivery.metadata), () => `
        : `withApplicationNativeModelTransactionRuntime(functionNativeTaskRuntime(${JSON.stringify(handler.id)}, context, principal, delivery.metadata, validInput), async () => withApplicationNativeModelReadClients(await functionNativeTaskReadClients(${JSON.stringify(handler.id)}, context, delivery.metadata), () => `;
    const functionNativeRuntimeClose = !functionNativeTransaction
      ? ''
      : functionNativeTransaction.mode === 'read'
        ? ')'
        : '))';
    const durableSignalTask = (handler.signalBindings?.length ?? 0) > 0;
    if (Object.values(childBindings).some((value) => !value)) {
      throw new Error(`Task handler ${handler.id} contains an unresolved child-workflow binding.`);
    }
    const isInlinedStep = inlinedRivetStepTaskIds.has(task.id);
    const inlineTaskEligible = isRivetWorkflowEngine
      && !durableSignalTask
      && (handler.childWorkflowBindings?.length ?? 0) === 0
      && (handler.signalBindings?.length ?? 0) === 0
      && continuedWorkflow === undefined;
    if (!isInlinedStep) {
      return `
const ${jsName(task.id)}_directBindings = freezeStaticBindings(${directBindings});
${slot ? '' : `const ${jsName(task.id)}_authoredHandler = ${handlerVariable(handler.id)}(${jsName(task.id)}_directBindings);\n`}const ${jsName(task.id)} = ${declarationFactory}.${durableSignalTask ? 'durableTask' : 'task'}({
  name: ${JSON.stringify(task.name)},${inlineTaskEligible ? '\n  inline: true,' : ''}
  retries: ${Math.max(0, (handler.retry.maxAttempts ?? 1) - 1)},
  backoff: { factor: ${Math.max(1, handler.retry.factor ?? 2)}, maxSeconds: ${Math.max(1, (handler.retry.maxDelayMs ?? 60_000) / 1_000)} },
  executionTimeout: ${JSON.stringify(durableSignalTask ? '8760h' : `${handler.executionTimeoutSeconds}s`)},
  scheduleTimeout: ${JSON.stringify(`${handler.scheduleTimeoutSeconds}s`)},
  fn: async (transportInput, context) => {
    ${slot ? `return invokeApplicationMember(${slot}, async member => {` : ''}
    const delivery = workflowDelivery(transportInput, context, ${JSON.stringify(task.name)});
    return runApplicationTelemetryBoundary(
    workflowTelemetryBoundary(context, 'task', ${JSON.stringify(handler.id)}, ${JSON.stringify(task.name)}, delivery.metadata),
    async () => {
    const validInput = validateStep(${emitJson(task.contract.input.jsonSchema)}, delivery.input, ${JSON.stringify(`${task.name}.input`)}, 'input');
    const admitted = await canonicalTaskAdmission(${principal}, context, ${JSON.stringify(handler.id)}, ${JSON.stringify(task.name)}, ${emitJson(authorityEnvelopes)}, ${durableSignalTask ? 365 * 24 * 60 * 60 : handler.executionTimeoutSeconds}, delivery.metadata);
    const principal = admitted.principal;
    const execution = taskContext(context, ${JSON.stringify(task.name)}, ${JSON.stringify({ contractId: task.contract.name, contractVersion: task.contract.version, handlerId: handler.id, workerId: contract.worker.id })}, ${emitJson(errors)}, ${emitJson(capabilities)}, ${workflowOperationAliasesSource(operations)}, ${emitJson(queries)}, ${emitJson(projections)}, ${emitJson(objects)}, ${emitJson(providerAccounting)}, principal, admitted.servicePrincipal, admitted.execution, validInput);
    const continuation = {};
    execution.continueAsNew = ${continuedWorkflow === undefined
      ? `() => { throw new NonRetryableError('archimancy-workflow-continue-as-new-unavailable: task ' + ${JSON.stringify(task.name)} + ' is not a single-step workflow'); }`
      : `continueAsNewRequest(continuation, ${JSON.stringify(continuedWorkflow)}, ${emitJson(task.contract.input.jsonSchema)})`};
    const taskWorkflowRuntime = directWorkflowRuntime(context, execution, {}, ${emitJson(childBindings)}, declarations, true);
    const workflowSignals = workflowSignalApi(context, execution);
    const authoredHandler = ${slot ? `memoizedMemberHandler(member, ${jsName(task.id)}_directBindings)` : `${jsName(task.id)}_authoredHandler`};
    try {
    const output = await ${functionNativeRuntime}directWorkflowScope.run(taskWorkflowRuntime, () => directOperationScope.run(directApplicationRuntime(execution, principal, workflowSignals), () => directObjectScope.run((binding) => execution.objects[binding.name], () => directProjectionScope.run((binding) => execution.projections[binding.name], () => ${hasProviderOperations ? `withApplicationProviderBindings(${jsName(task.id)}_directBindings, () => authoredHandler(validInput, execution))` : 'authoredHandler(validInput, execution)'}))))${functionNativeRuntimeClose};
    const validOutput = validateStep(${emitJson(task.contract.output.jsonSchema)}, output, ${JSON.stringify(`${task.name}.output`)}, 'output');
    ${continuedWorkflow === undefined ? '' : `// The workflow passes its own run id as this step's key.
    if (Object.hasOwn(continuation, 'input')) await continueWorkflowAsNew(context, declarations[${JSON.stringify(continuedWorkflow)}], continuation.input, execution, ${JSON.stringify(continuedWorkflow)}, delivery.metadata['archimancy.idempotency-key'] ?? execution.invocationId, continuation.afterMs);`}
    return validOutput;
    } catch (error) {
      const contractFailure = applicationExecutionContractErrorMessage(error);
      if (contractFailure !== undefined) throw new NonRetryableError(contractFailure);
      ${isRivetWorkflowEngine ? '' : "if (typeof ApplicationDurableError === 'function' && error instanceof ApplicationDurableError) throw new NonRetryableError('archimancy-durable-error:' + JSON.stringify(error.durable));"}
      throw error;
    }
    },
  );
    ${slot ? '});' : ''}
  },
});`;
    }
    return `
const ${jsName(task.id)}_directBindings = freezeStaticBindings(${directBindings});
${slot ? '' : `const ${jsName(task.id)}_authoredHandler = ${handlerVariable(handler.id)}(${jsName(task.id)}_directBindings);\n`}const ${jsName(task.id)}_execute = async (transportInput, context, deliveryContractName, observedWorkflowName, useInvocationContinueKey) => {
  ${slot ? `return invokeApplicationMember(${slot}, async member => {` : ''}
  const delivery = workflowDelivery(transportInput, context, deliveryContractName);
  return runApplicationTelemetryBoundary(
  workflowTelemetryBoundary(context, observedWorkflowName ? 'workflow' : 'task', ${JSON.stringify(handler.id)}, deliveryContractName, delivery.metadata),
  async () => {
  const validInput = validateStep(${emitJson(task.contract.input.jsonSchema)}, delivery.input, deliveryContractName + '.input', 'input');
  const admitted = await canonicalTaskAdmission(${principal}, context, ${JSON.stringify(handler.id)}, ${JSON.stringify(task.name)}, ${emitJson(authorityEnvelopes)}, ${durableSignalTask ? 365 * 24 * 60 * 60 : handler.executionTimeoutSeconds}, delivery.metadata);
  const principal = admitted.principal;
  const execution = taskContext(context, deliveryContractName, ${JSON.stringify({ contractId: task.contract.name, contractVersion: task.contract.version, handlerId: handler.id, workerId: contract.worker.id })}, ${emitJson(errors)}, ${emitJson(capabilities)}, ${workflowOperationAliasesSource(operations)}, ${emitJson(queries)}, ${emitJson(projections)}, ${emitJson(objects)}, ${emitJson(providerAccounting)}, principal, admitted.servicePrincipal, admitted.execution, validInput);
  const continuation = {};
  execution.continueAsNew = ${continuedWorkflow === undefined
    ? `() => { throw new NonRetryableError('archimancy-workflow-continue-as-new-unavailable: task ' + ${JSON.stringify(task.name)} + ' is not a single-step workflow'); }`
    : `continueAsNewRequest(continuation, ${JSON.stringify(continuedWorkflow)}, ${emitJson(task.contract.input.jsonSchema)})`};
  const taskWorkflowRuntime = directWorkflowRuntime(context, execution, {}, ${emitJson(childBindings)}, declarations, true);
  const workflowSignals = workflowSignalApi(context, execution);
  const authoredHandler = ${slot ? `memoizedMemberHandler(member, ${jsName(task.id)}_directBindings)` : `${jsName(task.id)}_authoredHandler`};
  if (observedWorkflowName) await observeWorkflowExecution(execution, observedWorkflowName, 'running');
  try {
  const output = await ${functionNativeRuntime}directWorkflowScope.run(taskWorkflowRuntime, () => directOperationScope.run(directApplicationRuntime(execution, principal, workflowSignals), () => directObjectScope.run((binding) => execution.objects[binding.name], () => directProjectionScope.run((binding) => execution.projections[binding.name], () => ${hasProviderOperations ? `withApplicationProviderBindings(${jsName(task.id)}_directBindings, () => authoredHandler(validInput, execution))` : 'authoredHandler(validInput, execution)'}))))${functionNativeRuntimeClose};
  const validOutput = validateStep(${emitJson(task.contract.output.jsonSchema)}, output, deliveryContractName + '.output', 'output');
  ${continuedWorkflow === undefined ? `if (observedWorkflowName) await observeWorkflowExecution(execution, observedWorkflowName, 'succeeded');` : `if (Object.hasOwn(continuation, 'input')) {
    const continueRunKey = useInvocationContinueKey ? execution.invocationId : (delivery.metadata['archimancy.idempotency-key'] ?? execution.invocationId);
    await continueWorkflowAsNew(context, declarations[${JSON.stringify(continuedWorkflow)}], continuation.input, execution, ${JSON.stringify(continuedWorkflow)}, continueRunKey, continuation.afterMs);
    if (observedWorkflowName) await observeWorkflowExecution(execution, observedWorkflowName, 'succeeded', 'continued-as-new');
  } else if (observedWorkflowName) {
    await observeWorkflowExecution(execution, observedWorkflowName, 'succeeded');
  }`}
  return validOutput;
  } catch (error) {
    ${isRivetWorkflowEngine ? 'if (isRivetWorkflowControlError(error)) throw error;\n    ' : ''}if (observedWorkflowName) {
      await observeWorkflowExecution(execution, observedWorkflowName, 'failed', error instanceof Error ? error.name : 'WorkflowFailure');
    }
    const contractFailure = applicationExecutionContractErrorMessage(error);
    if (contractFailure !== undefined) throw new NonRetryableError(contractFailure);
    ${isRivetWorkflowEngine ? '' : "if (typeof ApplicationDurableError === 'function' && error instanceof ApplicationDurableError) throw new NonRetryableError('archimancy-durable-error:' + JSON.stringify(error.durable));"}
    throw error;
  }
  },
);
  ${slot ? '});' : ''}
};
const ${jsName(task.id)} = ${declarationFactory}.${durableSignalTask ? 'durableTask' : 'task'}({
  name: ${JSON.stringify(task.name)},
  retries: ${Math.max(0, (handler.retry.maxAttempts ?? 1) - 1)},
  backoff: { factor: ${Math.max(1, handler.retry.factor ?? 2)}, maxSeconds: ${Math.max(1, (handler.retry.maxDelayMs ?? 60_000) / 1_000)} },
  // A compiler-inferred signal wait is durable orchestration even when the
  // function-native workflow was lowered through its hidden effect boundary.
  // Hatchet must be able to evict it while it waits; normal effect-only tasks
  // retain their authored bounded execution timeout.
  executionTimeout: ${JSON.stringify(durableSignalTask ? '8760h' : `${handler.executionTimeoutSeconds}s`)},
  scheduleTimeout: ${JSON.stringify(`${handler.scheduleTimeoutSeconds}s`)},
  fn: (transportInput, context) => ${jsName(task.id)}_execute(transportInput, context, ${JSON.stringify(task.name)}, undefined, false),
});`;
  }).join('\n');
  const workflowDeclarations = contract.workflows.map(({ handler, workflow }) => {
    const inlinedStep = inlinedRivetSingleStepTasks.get(workflow.name);
    if (inlinedStep) {
      const durableSignalTask = (inlinedStep.handler.signalBindings?.length ?? 0) > 0;
      return `
const ${jsName(workflow.id)} = ${declarationFactory}.${durableSignalTask ? 'durableTask' : 'task'}({
  name: ${JSON.stringify(workflow.name)},
  retries: ${Math.max(0, (inlinedStep.handler.retry.maxAttempts ?? 1) - 1)},
  backoff: { factor: ${Math.max(1, inlinedStep.handler.retry.factor ?? 2)}, maxSeconds: ${Math.max(1, (inlinedStep.handler.retry.maxDelayMs ?? 60_000) / 1_000)} },
  executionTimeout: ${JSON.stringify(durableSignalTask ? '8760h' : `${inlinedStep.handler.executionTimeoutSeconds}s`)},
  scheduleTimeout: ${JSON.stringify(`${inlinedStep.handler.scheduleTimeoutSeconds}s`)},
  fn: (transportInput, context) => ${jsName(inlinedStep.task.id)}_execute(transportInput, context, ${JSON.stringify(workflow.name)}, ${JSON.stringify(workflow.name)}, true),
});`;
    }
    const taskBindings = Object.fromEntries(handler.taskBindings.map((binding) => [binding.alias, contract.contractNames[binding.task.nodeId]]));
    const childBindings = Object.fromEntries(handler.childWorkflowBindings.map((binding) => [binding.alias, contract.contractNames[binding.workflow.nodeId]]));
    const errors = Object.fromEntries(workflow.contract.errors.map((error) => [error.name, error.schema.jsonSchema]));
    const directBindings = nestedCallbackBindingsSource([
      ...handler.taskBindings.map((binding) => {
        const targetContract = contract.contractNames[binding.task.nodeId];
        const targetVersion = contractVersions[binding.task.nodeId] ?? 'v1';
        return {
          path: binding.alias,
          value: `directWorkflowHandle('applicationTask', ${JSON.stringify(targetContract)}, ${JSON.stringify(targetVersion)}, (input, options) => execution.task(${JSON.stringify(binding.alias)}, input, options), directRuntime)`,
        };
      }),
      ...handler.childWorkflowBindings.map((binding) => {
        const targetContract = contract.contractNames[binding.workflow.nodeId];
        const targetVersion = contractVersions[binding.workflow.nodeId] ?? 'v1';
        return {
          path: binding.alias,
          value: `directWorkflowHandle('applicationWorkflow', ${JSON.stringify(targetContract)}, ${JSON.stringify(targetVersion)}, (input, options) => execution.child(${JSON.stringify(binding.alias)}, input, options), directRuntime)`,
        };
      }),
      ...(handler.signalBindings ?? []).map((binding) => ({
        path: binding.alias,
        value: `signalDefinitions[${JSON.stringify(binding.id)}]`,
      })),
      ...((handler.signalBindings?.length ?? 0) > 0
        ? [{ path: 'workflow', value: 'workflowSignals' }]
        : []),
    ]);
    if (Object.values(taskBindings).some((value) => !value) || Object.values(childBindings).some((value) => !value)) throw new Error(`Workflow handler ${handler.id} contains an unresolved task or child-workflow binding.`);
    return `
const ${jsName(workflow.id)} = ${declarationFactory}.durableTask({
  name: ${JSON.stringify(workflow.name)},
  // Durable orchestration may remain suspended on framework signals without
  // consuming a worker. Effect tasks keep their independently bounded
  // executionTimeout values; this ceiling bounds only orchestration history.
  executionTimeout: '8760h',
  fn: async (transportInput, context) => {
    const delivery = workflowDelivery(transportInput, context, ${JSON.stringify(workflow.name)});
    return runApplicationTelemetryBoundary(
    workflowTelemetryBoundary(context, 'workflow', ${JSON.stringify(handler.id)}, ${JSON.stringify(workflow.name)}, delivery.metadata),
    async () => {
    const validInput = validateStep(${emitJson(workflow.contract.input.jsonSchema)}, delivery.input, ${JSON.stringify(`${workflow.name}.input`)}, 'input');
    const admitted = await canonicalWorkflowAdmission(context, ${JSON.stringify(handler.id)}, ${JSON.stringify(workflow.name)}, delivery.metadata);
    const continuation = {};
    const execution = workflowContext(context, ${JSON.stringify(workflow.name)}, ${emitJson(taskBindings)}, ${emitJson(childBindings)}, ${emitJson(errors)}, declarations, admitted.execution, ${emitJson(workflow.contract.input.jsonSchema)}, continuation);
    await observeWorkflowExecution(execution, ${JSON.stringify(workflow.name)}, 'running');
    try {
      const directRuntime = directWorkflowRuntime(context, execution, ${emitJson(taskBindings)}, ${emitJson(childBindings)}, declarations);
      const workflowSignals = workflowSignalApi(context, execution);
      const authoredHandler = ${handlerVariable(handler.id)}(${directBindings});
      const output = await directWorkflowScope.run(directRuntime, () => authoredHandler(validInput, execution));
      const validOutput = validateStep(${emitJson(workflow.contract.output.jsonSchema)}, output, ${JSON.stringify(`${workflow.name}.output`)}, 'output');
      if (Object.hasOwn(continuation, 'input')) {
        await continueWorkflowAsNew(context, declarations[${JSON.stringify(workflow.name)}], continuation.input, execution, ${JSON.stringify(workflow.name)}, execution.invocationId, continuation.afterMs);
        await observeWorkflowExecution(execution, ${JSON.stringify(workflow.name)}, 'succeeded', 'continued-as-new');
      } else {
        await observeWorkflowExecution(execution, ${JSON.stringify(workflow.name)}, 'succeeded');
      }
      return validOutput;
    } catch (error) {
      ${isRivetWorkflowEngine ? 'if (isRivetWorkflowControlError(error)) throw error;\n      ' : ''}await observeWorkflowExecution(
        execution,
        ${JSON.stringify(workflow.name)},
        'failed',
        error instanceof Error ? error.name : 'WorkflowFailure',
      );
      const contractFailure = applicationExecutionContractErrorMessage(error);
      if (contractFailure !== undefined) throw new NonRetryableError(contractFailure);
      ${isRivetWorkflowEngine ? '' : "if (typeof ApplicationDurableError === 'function' && error instanceof ApplicationDurableError) throw new NonRetryableError('archimancy-durable-error:' + JSON.stringify(error.durable));"}
      throw error;
    }
    },
  );
  },
});`;
  }).join('\n');
  const sagaDeclarations = contract.sagas.map((saga) => `
const ${jsName(saga.id)} = ${declarationFactory}.task({
  name: ${JSON.stringify(saga.name)},
  retries: 8,
  backoff: { factor: 2, maxSeconds: 60 },
  executionTimeout: ${JSON.stringify(`${saga.recoveryDeadlineSeconds}s`)},
  scheduleTimeout: ${JSON.stringify(`${Math.max(saga.recoveryDeadlineSeconds, saga.deadlineSeconds)}s`)},
  fn: async (transportInput, context) => {
    const delivery = workflowDelivery(transportInput, context, ${JSON.stringify(saga.name)});
    return runApplicationTelemetryBoundary(
      workflowTelemetryBoundary(context, 'task', ${JSON.stringify(saga.id)}, ${JSON.stringify(saga.name)}, delivery.metadata),
      async () => {
        const validInput = validateStep(${emitJson(saga.contract.input.jsonSchema)}, delivery.input, ${JSON.stringify(`${saga.name}.input`)}, 'input');
        const admitted = await canonicalWorkflowAdmission(context, ${JSON.stringify(saga.id)}, ${JSON.stringify(saga.name)}, delivery.metadata);
        const authoredHandler = ${handlerVariable(saga.id)}({});
        const definition = Object.freeze({
          protocol: 'archimancy.saga/v1alpha1',
          id: ${JSON.stringify(saga.name)},
          name: ${JSON.stringify(saga.contract.name)},
          version: ${JSON.stringify(saga.contract.version)},
          contract: Object.freeze({
            input: runtimeJsonSchema(${emitJson(saga.contract.input.jsonSchema)}, ${JSON.stringify(`${saga.name}.input`)}),
            output: runtimeJsonSchema(${emitJson(saga.contract.output.jsonSchema)}, ${JSON.stringify(`${saga.name}.output`)}),
          }),
          options: Object.freeze({
            deadline: ${JSON.stringify(`${saga.deadlineSeconds}s`)},
            recoveryDeadline: ${JSON.stringify(`${saga.recoveryDeadlineSeconds}s`)},
            retention: ${JSON.stringify(`${saga.retentionSeconds}s`)},
          }),
          handler: authoredHandler,
        });
        const output = await sagaRuntime.run(definition, validInput, {
          ...delivery.metadata,
          idempotencyKey: delivery.metadata.idempotencyKey ?? delivery.invocationId,
          causalPrincipal: admitted.execution.causalPrincipal,
        });
        return validateStep(${emitJson(saga.contract.output.jsonSchema)}, output, ${JSON.stringify(`${saga.name}.output`)}, 'output');
      },
    );
  },
});`).join('\n');
  const declarationNames = [
    ...contract.tasks.map(({ task }) => jsName(task.id)),
    ...contract.workflows.map(({ workflow }) => jsName(workflow.id)),
    ...contract.sagas.map((saga) => jsName(saga.id)),
  ];
  const executionUnit = workflowWorkerExecutionUnit(contract);
  const workerRegistrationKinds = executionUnit.declarationKinds;
  const workerRegistration = executionUnit.registration;
  const declarationEntries = [
    ...contract.tasks.map(({ task }) => `${JSON.stringify(task.name)}: ${jsName(task.id)}`),
    ...contract.workflows.map(({ workflow }) => `${JSON.stringify(workflow.name)}: ${jsName(workflow.id)}`),
    ...contract.sagas.map((saga) => `${JSON.stringify(saga.name)}: ${jsName(saga.id)}`),
  ];
  const cronRegistrations = isRivetWorkflowEngine
    ? contract.workflows.flatMap(({ workflow }) => workflow.triggers.crons.map((cron) => {
      const cronRevision = createHash('sha256').update(JSON.stringify({
        workflow: workflow.name,
        name: cron.name,
        expression: cron.expression,
        input: cron.input,
        ...(cron.overlap !== undefined ? { overlap: cron.overlap } : {}),
        ...(cron.maxRunAgeMs !== undefined ? { maxRunAgeMs: cron.maxRunAgeMs } : {}),
      })).digest('hex').slice(0, 16);
      const cronIdempotencyKey = `cron:${workflow.name}:${cron.name}`;
      const policyFields = [
        ...(cron.overlap !== undefined ? [`, overlap: ${JSON.stringify(cron.overlap)}`] : []),
        ...(cron.maxRunAgeMs !== undefined ? [`, maxRunAgeMs: ${JSON.stringify(cron.maxRunAgeMs)}`] : []),
      ].join('');
      return `worker.runtime.reconcileSchedule(${JSON.stringify(workflow.name)}, { id: ${JSON.stringify(cron.name)}, expression: ${JSON.stringify(cron.expression)}, revision: ${JSON.stringify(cronRevision)}, input: ${JSON.stringify(cron.input)}, enabled: true, fencingRevision: 1${policyFields} }, authenticatedWorkflowMetadata(${JSON.stringify(workflow.name)}, ${JSON.stringify(cron.input)}, { idempotencyKey: ${JSON.stringify(cronIdempotencyKey)} }))`;
    }))
    : contract.workflows.flatMap(({ workflow }) => workflow.triggers.crons.map((cron) => {
      const cronIdempotencyKey = `cron:${workflow.name}:${cron.name}`;
      return `${jsName(workflow.id)}.cron(${JSON.stringify(cron.name)}, ${JSON.stringify(cron.expression)}, encodeHatchetWorkflowTransportInput(${JSON.stringify(cron.input)}, authenticatedWorkflowMetadata(${JSON.stringify(workflow.name)}, ${JSON.stringify(cron.input)}, { idempotencyKey: ${JSON.stringify(cronIdempotencyKey)} })))`;
    }));
  const structuredGenerationCapability = contract.capabilities.some(
    (provider) => provider.interface === 'StructuredGeneration',
  );
  const capabilityImports = `import { createApplicationTaskCapabilityBindings, defineApplicationTaskCapabilityFactory } from '@archimancy/archimancy/task-capability-runtime';${structuredGenerationCapability
    ? `
import { createDeterministicStructuredGenerationCapability, createHttpStructuredGenerationCapability } from '@archimancy/archimancy/structured-generation-runtime';`
    : ''}${contract.nativeAI
    ? `
import { createApplicationTanStackTaskCapability, withApplicationTanStackPersistence } from '@archimancy/ai-tanstack';
import { applicationAIConversationPrincipalScope, createApplicationTanStackConversationPersistence, createPostgresApplicationConversationStore } from '@archimancy/conversations/runtime';
import { applicationAITextAdapter${nativeAIUsesFederation(contract) ? ', createApplicationAIBackendCredentialSource' : ''} } from '@archimancy/runtime-ai';${nativeAIUsesFederation(contract) ? `
import { awsStsIdentityTokenSource } from '@archimancy/runtime-aws';` : ''}`
    : ''}`;
  const eventLogPublisher = contract.operationEffects
    ? generatedApplicationEventLogPublisherSource({
        executionTarget,
        variableName: 'applicationEventLogPublisher',
        connectionName: `archimancy-workflow-${contract.worker.name}`,
        transport: applicationEventLogTransportSelection(contract.operationEffects.eventLog),
      })
    : undefined;
  const runtimeSecretWriterInitializer = generatedWorkflowRuntimeSecretWriter(contract);
  // One postgres import for every worker part that opens its own connection.
  const postgresImport = contract.operationEffects || contract.signalEffects || contract.invocationAuthorityDatabase
    || contract.nativeAI || contract.providerAccountingEffects || runtimeSecretWriterInitializer
    ? `import postgres from 'postgres';\n${generatedSharedPostgresImport}` : '';
  const operationImports = `${generatedCompressedJsonImports}
import { applicationOperationInputDigest } from '@archimancy/archimancy/operation-runtime';
import { canonicalApplicationTaskServicePrincipal${contract.operationEffects ? ', createApplicationTaskOperationRuntime' : ''} } from '@archimancy/archimancy/task-operation-runtime';
${contract.operationEffects || contract.signalEffects || contract.invocationAuthorityDatabase ? `import { createApplicationOperationAuthorityRuntime } from '@archimancy/operations';
	${eventLogPublisher?.importSource ?? ''}` : ''}
${postgresImport}`;
  const queryImports = contract.queryEffects
    ? `import { createApplicationTaskQueryRuntime } from '@archimancy/archimancy/task-query-runtime';`
    : '';
  const hasFeeds = Boolean(contract.feedEffects?.feeds.length);
  const feedImports = hasFeeds
    ? `\nimport { createApplicationFeedRuntimeClient } from '@archimancy/archimancy/feed-runtime';`
    : '';
  const projectionImports = contract.projectionEffects
    ? `import { createPostgresApplicationProjectionSnapshotSource, createPostgresApplicationStream, createValkeyOnlineProjectionWriter, retireApplicationOnlineProjectionGeneration, runApplicationOnlineProjectionRebuild } from '@archimancy/archimancy/projection-worker-runtime';`
    : '';
	const objectImports = contract.objectEffects || contract.projectionEffects
		? `import { createS3ApplicationObjectStorageRuntime } from '@archimancy/runtime-s3';`
		: '';
  const providerAccountingImports = contract.providerAccountingEffects
    ? `import { bindApplicationProviderCallAccounting } from '@archimancy/usage/provider-accounting-runtime';
import { createPostgresApplicationProviderCallAccounting } from '@archimancy/usage/provider-accounting-postgres-runtime';`
    : '';
  const signalImports = contract.signalEffects
    ? `import { createApplicationWorkflowSignalRuntime, createPostgresApplicationSignalStore, runApplicationSignalOutboxRelay } from '@archimancy/archimancy/signal-runtime';`
    : '';
  const functionNativeImports = contract.functionNativeTransactions
    ? `import { applicationCommandPrincipalValues, applicationPostgresModelReadClients, applicationRelationalChangeScopes, bindApplicationFunctionNativeOperationHandle, createApplicationFunctionNativeEventHandle, createApplicationFunctionNativeOperationHandle, editApplicationNativeModelObject, createApplicationNativeModelHandle, functionNativePostgresModelTransactionRuntime, findApplicationNativeModelObjects, findPageApplicationNativeModelObjects, getApplicationNativeModelObject, requireApplicationNativeModelObject, withApplicationNativeModelReadClients, withApplicationNativeModelTransactionRuntime } from '@archimancy/archimancy/stream-worker-runtime';${contract.operationEffects?.operations.some(({ handler }) => Boolean(handler.beforeCommit)) ? "\nimport { runApplicationModelBeforeCommit } from '@archimancy/archimancy/processor-runtime';" : ''}`
    : '';
  const accountingScopeImports = contract.providerAccountingEffects ? "import { createApplicationScopedPostgresSql } from '@archimancy/archimancy/postgres-runtime-contract';" : '';
  const ownedWorkflowContracts = [
    ...contract.tasks.map(({ task }) => task.name),
    ...contract.workflows.map(({ workflow }) => workflow.name),
    ...contract.sagas.map((saga) => saga.name),
  ];
  const hasDurableWorkflowScheduleRehydration = Boolean(
    (contract.operationEffects || contract.signalEffects || contract.invocationAuthorityDatabase)
    && ownedWorkflowContracts.length > 0,
  );
  const gatewayImports = contract.gatewayCallers.length > 0
    ? `${contract.workflowGateway?.kind === 'local' ? "import { createArchimancyLocalCoordinationClient, createArchimancyLocalWorkflowCallerAuthentication } from '@archimancy/server/local-resource';" : "import { AuthenticationV1Api, CoordinationV1Api, KubeConfig, V1MicroTime } from '@archimancy/runtime-kubernetes/workflow-gateway-admission';"}
${isRivetWorkflowEngine ? '' : "import { observeHatchetWorkflowRun } from '@archimancy/runtime-hatchet';"}`
    : '';
  const sagaImports = contract.sagas.length > 0
    ? `import { createDurableApplicationSagaRuntime } from '@archimancy/archimancy';
import { createPostgresApplicationSagaStore } from '@archimancy/runtime-postgres';`
    : '';
  const capabilityInitializers = generatedWorkflowCapabilities(contract);
  const nativeAIStateInitializer = generatedWorkflowNativeAIState(contract);
  const operationInitializer = generatedWorkflowOperationRuntime(
    contract,
    eventLogPublisher?.declarationSource,
    emitJson,
  );
  const queryInitializer = generatedWorkflowQueryRuntime(contract, emitJson);
  const projectionInitializer = generatedWorkflowProjectionRuntime(contract, emitJson);
	const objectInitializer = generatedWorkflowObjectRuntime(contract);
  const providerAccountingInitializer = generatedWorkflowProviderAccountingRuntime(contract);
  const signalInitializer = generatedWorkflowSignalRuntime(contract, executionTarget, requiredNativeEnvironment);
  const functionNativeOperationInitializer =
    generatedWorkflowFunctionNativeOperations(contract, emitJson);
  const functionNativeInitializer =
    generatedWorkflowFunctionNativeTransactions(contract, emitJson);
  const gatewayInitializer = generatedWorkflowGateway(contract, qualification);
  const privateProviderInitializer = generatedWorkflowPrivateProviderRuntime(
    contract, { role: 'workflow', nodeId: contract.worker.id },
  );
  const runtimeSecretWriterImports = runtimeSecretWriterInitializer
    ? "import { installApplicationRuntimeSecretWriterResolver } from '@archimancy/archimancy/workflow-runtime';\nimport { createPostgresApplicationRuntimeSecretVault, revokeApplicationRuntimeSecretWithCustodian } from '@archimancy/operations';\n"
    : '';
  const engineImports = isRivetWorkflowEngine
    ? `import { parseRivetWorkflowContractPools, parseRivetWorkflowTimeoutMs, startRivetWorkflowWorker, RivetWorkflowNonRetryableError as NonRetryableError${contract.gatewayCallers.length > 0 ? ', compactRivetWorkflowAdmissionPage' : ''} } from '@archimancy/runtime-rivet/workflow-worker';`
    : `import { HatchetClient, NonRetryableError } from '@hatchet-dev/typescript-sdk/v1/index.js';
import { compactHatchetWorkflowAdmissionPage, createHatchetWorkflowRuntimeFromClient, decodeHatchetWorkflowTransportInput, durableErrorFromMessage, encodeHatchetWorkflowTransportInput, serializeHatchetDurableEventAcks${executionTarget === 'local' && declarationNames.length ? ', waitForHatchetWorkerRegistration' : ''} } from '@archimancy/runtime-hatchet';`;
  const engineRuntimeBootstrap = isRivetWorkflowEngine
    ? `const rivetWorkflowHandlers = Object.create(null);
const rivetInlineTaskRunners = Object.create(null);
const rivetLegacyChildLookupSymbol = Symbol.for('archimancy.rivet.hasLegacyChild');
const rivetWorkflowControlErrorNames = new Set([
  'SleepError',
  'MessageWaitError',
  'EvictedError',
  'StepFailedError',
  'EntryInProgressError',
  'RollbackCheckpointError',
  'RollbackStopError',
]);
function isRivetWorkflowControlError(error) {
  return error instanceof Error && rivetWorkflowControlErrorNames.has(error.name);
}
function isRivetWorkflowHistoryDivergedError(error) {
  return error instanceof Error && error.name === 'HistoryDivergedError';
}
const rivetEngine = {
  task(spec) {
    const name = spec.name;
    const retries = Number.isSafeInteger(spec.retries) ? spec.retries : 0;
    const factor = Number(spec.backoff?.factor ?? 2);
    const maxSeconds = Number(spec.backoff?.maxSeconds ?? 60);
    const timeoutMs = parseRivetWorkflowTimeoutMs(spec.executionTimeout);
    // The transport's backoff means what it means on Hatchet: the wait before
    // retry n is factor ** n seconds, capped at maxSeconds. A timed-out
    // attempt is a failure and is retried while retries remain.
    const stepOptions = {
      retries,
      retryBackoffBaseMs: 1_000,
      retryBackoffFactor: factor,
      retryBackoffMaxMs: Math.round(maxSeconds * 1_000),
      ...(timeoutMs !== undefined ? { timeoutMs } : {}),
    };
    if (spec.inline) {
      rivetInlineTaskRunners[name] = {
        run: (taskContext) => spec.fn(taskContext.input, taskContext),
        stepOptions,
      };
    }
    rivetWorkflowHandlers[name] = async (rivetContext) => rivetContext.step('execute', () => spec.fn(rivetContext.input, rivetContext), {
      ...stepOptions,
      // The step is the whole task: its failures name the declared workflow.
      wholeRun: true,
    });
    return Object.freeze({ name, _standalone_task_name: name });
  },
  durableTask(spec) {
    const name = spec.name;
    rivetWorkflowHandlers[name] = async (rivetContext) => spec.fn(rivetContext.input, rivetContext);
    return Object.freeze({ name, _standalone_task_name: name });
  },
};
let rivetRuntime;
let resolveRivetRunning;
function requireRivetRuntime() {
  if (!rivetRuntime) throw new Error('WORKFLOW_PROVIDER_UNAVAILABLE');
  return rivetRuntime;
}`
    : `const hatchet = HatchetClient.init();${qualification ? `\nconst localDevRootDispatch = prepareLocalDevHatchetRootDispatch(hatchet);\nexport const localDevRootTransferEntry = prepareLocalDevHatchetRootRecordEntry(localDevRootDispatch);\nexport const localDevRootTransferChannel = (session: unknown, send: (frame: unknown) => Promise<void>) => createLocalDevHatchetRootRecordChildChannel(localDevRootTransferEntry, session, send);\nexport const localDevRootTransferPort = (session: unknown, port: Parameters<typeof attachLocalDevHatchetRootRecordChildPort>[2]) => attachLocalDevHatchetRootRecordChildPort(localDevRootTransferEntry, session, port);\nconst localDevDeclarationPreparation = prepareLocalDevHatchetCallbackDeclarations(hatchet, ${JSON.stringify({ ordinary: workerRegistration.ordinary, durable: workerRegistration.durable })});` : ''}`;
  const workflowRuntimeSourceName = isRivetWorkflowEngine ? 'rivet-workflow-runtime' : 'hatchet-workflow-runtime';
  const workflowDeliveryAuthMethod = isRivetWorkflowEngine ? 'rivet-workflow-delivery' : 'hatchet-workflow-delivery';
  const workflowDeliverySourcePrefix = isRivetWorkflowEngine ? 'rivet:' : 'hatchet:';
  return jsonPool.finalize(`${generatedMainModuleEnteredSource}
${qualification ? `import { prepareLocalDevHatchetCallbackDeclarations, inspectLocalDevHatchetCallbackDeclarations, prepareLocalDevHatchetRootDispatch, inspectLocalDevHatchetRootDispatch, prepareLocalDevHatchetRootRecordEntry, createLocalDevHatchetRootRecordChildChannel, attachLocalDevHatchetRootRecordChildPort } from ${JSON.stringify(localDevWorkflowQualificationSpecifier)};\n` : ''}import { AsyncLocalStorage } from 'node:async_hooks';
${runtimeSecretWriterImports}	import { createHash, randomUUID } from 'node:crypto';
	import { createServer } from 'node:http';
	import { connect as connectTcp } from 'node:net';
	import { startApplicationEventLoopHealthProbe } from '@archimancy/archimancy/event-loop-health-probe';
	${engineImports}
import { ApplicationDurableError, applicationExecutionContractErrorFromMessage, applicationExecutionContractErrorMessage, applicationWorkflowStepValidationRefusal } from '@archimancy/archimancy/workflow-runtime';
	import { applicationAdmissionInvocationView, applicationCausalPrincipalContext, canonicalJsonV1String, canonicalJsonV1Value, createApplicationAdmissionContextV1, createApplicationExecutionPrincipalV1, validateApplicationAdmissionContextV1, validateApplicationAdmissionContextV1WithoutReceipt, validateApplicationTelemetryEnvelopeV1, withApplicationAdmissionExecutionV1, withApplicationAdmissionTraceV1 } from '@archimancy/core';
	import { applicationAdmissionRejectionCodeV1, createApplicationAdmissionObservationV1 } from '@archimancy/core/admission';
	import { createSignedEnvelopeCodec, signedEnvelopeUtf8Key, staticSignedEnvelopeKeyProvider } from '@archimancy/runtime';
	import { nodeKeyedDigestHex, nodeConstantTimeTextEqual } from '@archimancy/runtime/node-integrity';
		import { installApplicationObjectStorageRuntimeResolver, installApplicationProjectionRuntimeResolver, installApplicationWorkflowRuntimeResolver } from '@archimancy/archimancy/workflow-runtime-resolvers';
import { authorizeApplicationQueryWorkflowObservation, createPostgresWorkflowScheduleStore, fetchApplicationWorkflowActorHost, rehydrateDurableWorkflowSchedules, ApplicationWorkflowObservationError, applicationWorkflowCausalPrincipalMetadata, applicationWorkflowDeliveryProofMetadata, applicationWorkflowProviderAdmissionMetadata, applicationWorkflowTelemetryMetadata } from '@archimancy/archimancy/workflow-runtime';
${generatedApplicationTelemetryImports({ boundaryRunner: true, carrierCapture: true, providerOperationInstrumentation: contract.tasks.some(({ handler }) => workflowTaskProviderRuntimeOperations(handler).length > 0 || (handler.providerBindings ?? []).some((binding) => Boolean(binding.privateRuntime && binding.operation))), runtimeIntegrityObserver: contract.gatewayCallers.length > 0, runtimeImplementation: contract.observability }).join('\n')}
import { installApplicationInvocationAdmissionResolver, installApplicationOperationRuntimeResolver } from '@archimancy/client';
import { createApplicationSchemaValidationFailure } from '@archimancy/archimancy/schema-validation-runtime';
import { normalizeSchema } from '@archimancy/sdk';
${capabilityImports}
${operationImports}
${queryImports}${feedImports}
${projectionImports}
${objectImports}
${providerAccountingImports}
${signalImports}
${functionNativeImports}
${gatewayImports}
${accountingScopeImports}
${sagaImports}
${handlerImports}
${jsonPool.declarationsPlaceholder}

${workflowProfileVariants.length > 0 ? `const workflowProfileVariant = process.env.ARCHIMANCY_PROFILE_VARIANT;
if (!workflowProfileVariant || !${JSON.stringify(workflowProfileVariants)}.includes(workflowProfileVariant)) {
  throw new Error('Managed WorkflowEngine provider requires a supported ARCHIMANCY_PROFILE_VARIANT before provider use.');
}` : ''}
${engineRuntimeBootstrap}
${contract.observability ? generatedApplicationTelemetryRuntimeSource({ application: contract.graphName, service: `workflow-worker:${contract.worker.name}` }) : ''}
const declarations = Object.create(null);
${contract.sagas.length > 0
  ? `const sagaStore = createPostgresApplicationSagaStore({
  databaseUrl: ${executionTarget === 'local' ? requiredNativeEnvironment.read('ARCHIMANCY_SAGA_DATABASE_URL') : "requiredEnv('ARCHIMANCY_SAGA_DATABASE_URL')"},
  applicationId: ${JSON.stringify(contract.graphName)},
  deploymentId: ${JSON.stringify(contract.worker.id)},
});
const sagaRuntime = createDurableApplicationSagaRuntime({ store: sagaStore });`
  : 'const sagaStore = undefined;\nconst sagaRuntime = undefined;'}
	const directWorkflowScope = new AsyncLocalStorage();
	const directTaskEffectScope = new AsyncLocalStorage();
	const directOperationScope = new AsyncLocalStorage();
	const directObjectScope = new AsyncLocalStorage();
	const directProjectionScope = new AsyncLocalStorage();
	installApplicationWorkflowRuntimeResolver(() => directWorkflowScope.getStore());
	installApplicationOperationRuntimeResolver(() => directOperationScope.getStore());
	installApplicationInvocationAdmissionResolver(() => directOperationScope.getStore()?.admission);
	installApplicationObjectStorageRuntimeResolver((binding) => directObjectScope.getStore()?.(binding));
	installApplicationProjectionRuntimeResolver((binding) => directProjectionScope.getStore()?.(binding));
const capabilities = Object.create(null);
${nativeAIStateInitializer}
${privateProviderInitializer}
${runtimeSecretWriterInitializer}
${capabilityInitializers}
${operationInitializer}
${queryInitializer}
${projectionInitializer}
${objectInitializer}
${providerAccountingInitializer}
${signalInitializer}
${functionNativeOperationInitializer}
${functionNativeInitializer}
let ready = false;
let stopping = false;
${generatedEventLoopHealthProbeSource({
  portExpression: `Number(process.env.ARCHIMANCY_HEALTH_PORT ?? ${contract.worker.deployment.healthPort})`,
  readyExpression: 'ready && !stopping',
  errorMessage: 'Invalid ARCHIMANCY_HEALTH_PORT: expected an integer TCP port from 1 to 65535.',
})}
${gatewayInitializer}
${nativeAITaskProviderSource(contract)}

// A startup dependency (PostgreSQL, the workflow engine) is waited for, never a
// reason to exit: the worker stays live and not ready and retries with backoff.
async function retryStartup(dependency, operation) {
  let delayMs = 250;
  let attempt = 0;
  while (true) {
    attempt += 1;
    try {
      return await operation();
    } catch (error) {
      console.error(JSON.stringify({ event: 'archimancy-workflow-startup-wait', dependency, attempt, error: error instanceof Error ? error.message : String(error) }));
      await new Promise((resolve) => setTimeout(resolve, delayMs));
      delayMs = Math.min(5_000, delayMs * 2);
    }
  }
}
function tcpTarget(value) {
  const parsed = new URL(value.includes('://') ? value : 'tcp://' + value);
  const port = Number(parsed.port || (parsed.protocol === 'https:' ? 443 : parsed.protocol === 'http:' ? 80 : 0));
  if (!parsed.hostname || !Number.isInteger(port) || port < 1 || port > 65535) throw new Error('invalid endpoint ' + JSON.stringify(value));
  return { host: parsed.hostname, port };
}
if (operationAuthority) await retryStartup('PostgreSQL operation authority', () => operationAuthority.prepare());
async function waitForTcpEndpoint(name, value) {
  const target = tcpTarget(value);
  await retryStartup(name, () => new Promise((resolve, reject) => {
    const socket = connectTcp(target);
    const finish = (error) => {
      socket.removeAllListeners();
      socket.destroy();
      if (error) reject(error); else resolve();
    };
    socket.setTimeout(2_000, () => finish(new Error('connection timed out')));
    socket.once('error', finish);
    socket.once('connect', () => finish());
  }));
}
const compiledWorkflowSchemas = new WeakMap();
function validate(schema, value, name) {
  let compiled = compiledWorkflowSchemas.get(schema);
  if (!compiled) {
    compiled = normalizeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', uri: 'generated:' + name }, schema }, name);
    compiledWorkflowSchemas.set(schema, compiled);
  }
  const result = compiled.validate(value);
  if (!result.ok) {
    const received = value === null
      ? 'null'
      : Array.isArray(value)
        ? 'array(length=' + value.length + ')'
        : typeof value === 'object'
          ? 'object(keys=' + Object.keys(value).sort().join(',') + ')'
          : typeof value;
    throw createApplicationSchemaValidationFailure('archimancy-workflow-schema-invalid: ' + name + ': ' + result.error.message + '; received ' + received, result.error);
  }
  return result.value;
}
// A step's own refusal that a retry cannot change (any input refusal, an
// unsupported schema, an output over the bounded validation limit) fails the
// step at once instead of spending its retries on the same refusal.
function validateStep(schema, value, name, direction) {
  try { return validate(schema, value, name); }
  catch (error) {
    const refusal = applicationWorkflowStepValidationRefusal(direction, error);
    if (refusal === undefined) throw error;
    console.error('[archimancy] ' + name + ': ' + refusal.message);
    throw new NonRetryableError(applicationExecutionContractErrorMessage(refusal));
  }
}
${generatedRequiredEnvSourceFor('workflow runtime environment variable')}
function runtimeJsonSchema(schema, name) {
  return { kind: 'jsonSchema', ref: { kind: 'jsonSchema', uri: 'generated:' + name }, schema };
}
function runtimeEndpoint(baseUrl, environmentName, path) {
  let selected = process.env[environmentName] || baseUrl;
  while (selected.endsWith('/')) selected = selected.slice(0, -1);
  return selected + path;
}${hasFeeds ? `\nfunction feedHandle(id, environmentName) {
  const runtime = createApplicationFeedRuntimeClient({ feed: id, endpoint: () => requiredEnv(environmentName), internalSecret: () => requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET') });
  return Object.freeze({ kind: 'applicationFeed', poll: () => runtime.poll(), resync: (options) => runtime.resync(options), cancelResync: () => runtime.cancelResync(), state: () => runtime.state(), deliver: (items) => runtime.deliver(items) });
}` : ''}
async function observeWorkflowExecution(execution, workflowName, state, reason) {
  if (!operationAuthority) return;
  await operationAuthority.observe({
    id: 'workflow-execution:' + workflowName,
    domain: 'workflow',
    subject: workflowName,
    authority: 'provider',
    state,
    ...(reason ? { reason } : {}),
    source: ${JSON.stringify(workflowRuntimeSourceName)},
    causalId: execution.correlationId ?? execution.invocationId,
    evidence: {
      workflowName,
      executionId: execution.invocationId,
      attempt: execution.attempt,
    },
    observedAt: new Date().toISOString(),
  });
}
async function observeWorkflowRuntime(state, reason) {
  if (!operationAuthority) return;
  const observedAt = new Date();
  const expiresAt = new Date(observedAt.getTime() + 90_000).toISOString();
  await Promise.all([
    operationAuthority.observe({
      id: 'workflow-engine:${contract.provider.id}',
      domain: 'workflow',
      subject: ${JSON.stringify(contract.provider.name)},
      authority: 'provider',
      state,
      ...(reason ? { reason } : {}),
      source: ${JSON.stringify(workflowRuntimeSourceName)},
      evidence: { engine: ${JSON.stringify(contract.engineName)} },
      observedAt: observedAt.toISOString(),
      expiresAt,
    }),
    operationAuthority.observe({
      id: 'workflow-worker:${contract.worker.id}',
      domain: 'workflow',
      subject: ${JSON.stringify(contract.worker.name)},
      authority: 'provider',
      state,
      ...(reason ? { reason } : {}),
      source: ${JSON.stringify(workflowRuntimeSourceName)},
      evidence: { worker: ${JSON.stringify(contract.worker.name)} },
      observedAt: observedAt.toISOString(),
      expiresAt,
    }),
  ]);
}

// A rejection code such as TypeError names the class only. Add the message, the first five (source-mapped) frames
// and the bounded cause (a failed fetch carries its network code, address and port there), each bounded, so the
// cause can be found without reproducing the request. Frames fall back to the cause's own stack.
function boundedGatewayFailureDetail(error) {
  const read = (get) => { try { return get(); } catch { return undefined; } };
  const text = (value) => typeof value === 'string' || typeof value === 'number' ? String(value).slice(0, 200) : undefined;
  const framesOf = (candidate) => {
    const stack = candidate !== null && typeof candidate === 'object' ? read(() => candidate.stack) : undefined;
    return typeof stack === 'string'
      ? stack.split('\\n').filter(line => /^\\s*at /.test(line)).slice(0, 5).map(line => line.trim().slice(0, 200))
      : [];
  };
  const message = error !== null && typeof error === 'object' ? read(() => error.message) : error;
  const cause = error !== null && typeof error === 'object' ? read(() => error.cause) : undefined;
  let causeSummary;
  if (cause !== undefined && cause !== null) {
    causeSummary = {};
    for (const key of ['name', 'code', 'errno', 'syscall', 'hostname', 'address', 'port', 'message']) {
      const value = typeof cause === 'object' ? text(read(() => cause[key])) : key === 'message' ? text(String(cause)) : undefined;
      if (value !== undefined) causeSummary[key] = value;
    }
  }
  const own = framesOf(error);
  const frames = own.length > 0 ? own : framesOf(cause);
  return {
    message: String(message ?? '').slice(0, 300),
    ...(frames.length > 0 ? { frames } : {}),
    ...(causeSummary ? { cause: causeSummary } : {}),
  };
}
function workflowAdmissionRejectionCode(error) {
  return applicationAdmissionRejectionCodeV1(error);
}

function workflowGatewayStageError(code, cause) {
  const error = new Error(code, { cause });
  error.name = 'WorkflowGatewayStageError';
  error.code = code;
  const status = cause && typeof cause === 'object'
    ? Reflect.get(cause, 'code')
      ?? Reflect.get(cause, 'status')
      ?? Reflect.get(cause, 'statusCode')
      ?? Reflect.get(Reflect.get(cause, 'response') ?? {}, 'status')
      ?? Reflect.get(Reflect.get(cause, 'response') ?? {}, 'statusCode')
    : undefined;
  if (typeof status === 'number' && Number.isSafeInteger(status)) error.providerStatus = status;
  return error;
}

async function observeWorkflowAdmission(options, state, admission, reason) {
  const evidence = createApplicationAdmissionObservationV1({
    state,
    boundary: 'execution',
    ...(admission ? { admission } : { transport: 'workflow' }),
    ...(reason ? { rejectionCode: reason } : {}),
  });
  console.info(JSON.stringify({
    event: 'archimancy-workflow-admission',
    executionKind: options.executionKind,
    handler: options.handlerId,
    runId: workflowRunIdOf(options.context, options.executionKind),
    ...evidence,
  }));
  if (!operationAuthority) return;
  const observedAt = new Date();
  try {
    await operationAuthority.observe({
      id: 'workflow-admission:' + options.executionKind + ':' + options.handlerId,
      domain: 'workflow',
      subject: options.operationId,
      authority: 'canonical',
      state: state === 'admitted' ? 'ready' : 'failed',
      ...(reason ? { reason } : {}),
      source: 'archimancy-workflow-admission',
      evidence,
      observedAt: observedAt.toISOString(),
      expiresAt: new Date(observedAt.getTime() + 90_000).toISOString(),
    });
  } catch (error) {
    console.error(JSON.stringify({
      event: 'archimancy-workflow-admission-observation-failed',
      error: workflowAdmissionRejectionCode(error),
    }));
  }
}

function canonicalTaskAdmission(principal, context, handlerId, contractName, envelopes, timeoutSeconds, transportedMetadata) {
  return canonicalManagedAdmission({
    context,
    executionKind: 'task',
    handlerId,
    operationId: 'archimancy://tasks/' + encodeURIComponent(contractName) + '/operations/execute',
    envelopes,
    principal,
    timeoutSeconds,
    transportedMetadata,
  });
}

function canonicalWorkflowAdmission(context, handlerId, contractName, transportedMetadata) {
  return canonicalManagedAdmission({
    context,
    executionKind: 'workflow',
    handlerId,
    operationId: 'archimancy://workflows/' + encodeURIComponent(contractName) + '/operations/execute',
    envelopes: [],
    timeoutSeconds: 365 * 24 * 60 * 60,
    transportedMetadata,
  });
}

async function canonicalManagedAdmission(options) {
  try {
    const admitted = await canonicalManagedAdmissionUnchecked(options);
    await observeWorkflowAdmission(
      options,
      'admitted',
      admitted.execution.admission,
    );
    return admitted;
  } catch (error) {
    await observeWorkflowAdmission(
      options,
      'rejected',
      undefined,
      workflowAdmissionRejectionCode(error),
    );
    throw error;
  }
}

async function canonicalManagedAdmissionUnchecked(options) {
  const raw = metadata(options.context, options.executionKind, options.transportedMetadata);
  const authorityRevision = operationAuthority
    ? await operationAuthority.authorityRevision()
    : ${JSON.stringify(contract.authorityManifest?.revision ?? contract.operationCatalog?.revision ?? `authority:${contract.graphName}:none`)};
  const catalogRevision = ${JSON.stringify(contract.operationCatalog?.revision ?? `catalog:${contract.graphName}:none`)};
  const authoredPrincipal = options.principal
    ? canonicalApplicationTaskServicePrincipal({
        ...options.principal,
        ...(raw.trustedContext ? { trustedContext: raw.trustedContext.values } : {}),
      }, {
        application: ${JSON.stringify(contract.graphName)},
        workerId: ${JSON.stringify(contract.worker.id)},
        catalogRevision,
        authorityRevision,
        invocationId: raw.invocationId,
        contextSecret: requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET'),
        ...(raw.causalPrincipal ? { causalPrincipal: raw.causalPrincipal } : {}),
      })
    : undefined;
  const firstEnvelope = options.envelopes[0];
  const workloadIdentity = firstEnvelope?.workloadIdentity ?? Object.freeze({
    id: 'identity:' + ${JSON.stringify(contract.graphName)} + ':workload:' + options.handlerId,
    kind: 'workload',
    issuer: 'archimancy://' + ${JSON.stringify(contract.graphName)},
    subject: options.handlerId,
  });
  const serviceIdentity = options.envelopes.length > 0
    ? firstEnvelope?.serviceIdentity
    : authoredPrincipal?.identity;
  const rawTrustedContext = raw.trustedContext;
  const normalizedRawTrustedContext = rawTrustedContext
    ? (typeof rawTrustedContext.digest === 'string' && /^sha256:[a-f0-9]{64}$/i.test(rawTrustedContext.digest)
        ? freezeWorkflowContext({
            ...rawTrustedContext,
            digest: rawTrustedContext.digest.slice('sha256:'.length).toLowerCase(),
          })
        : rawTrustedContext)
    : undefined;
  const trustedContext = normalizedRawTrustedContext ?? Object.freeze({
    values: authoredPrincipal?.trustedContext ?? Object.freeze({}),
    digest: authoredPrincipal?.trustedContextDigest ?? nodeKeyedDigestHex({
      key: requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET'),
      purpose: 'archimancy.workflow-trusted-context/v1',
      value: canonicalJsonV1String({}),
    }),
  });
  const causalPrincipal = raw.causalPrincipal ?? (authoredPrincipal
    ? Object.freeze({
        id: authoredPrincipal.id,
        identity: authoredPrincipal.identity,
        grantIds: Object.freeze([]),
      })
    : undefined);
  const audience = [...new Set(options.envelopes.flatMap((envelope) => envelope.audiences))];
  if (audience.length === 0) audience.push(${JSON.stringify(contract.worker.id)});
  const deadline = new Date(Date.now() + options.timeoutSeconds * 1_000).toISOString();
  const cancellationRevision = 'active:' + raw.invocationId;
  const principal = operationAuthority
    ? await operationAuthority.admitExecutionPrincipal({
        executionKind: options.executionKind,
        executionId: raw.invocationId,
        attempt: raw.attempt,
        workloadIdentity,
        ...(serviceIdentity ? { serviceIdentity } : {}),
        causalPrincipalId: causalPrincipal?.id ?? workloadIdentity.id,
        causalPrincipal: causalPrincipal?.identity ?? workloadIdentity,
        causalGrantIds: causalPrincipal?.grantIds ?? [],
        envelopes: options.envelopes,
        trustedContextDigest: trustedContext.digest,
        audience,
        deadline,
        cancellationRevision,
      })
    : createApplicationExecutionPrincipalV1({
        application: ${JSON.stringify(contract.graphName)},
        executionKind: options.executionKind,
        executionId: raw.invocationId,
        attempt: raw.attempt,
        workloadIdentity,
        ...(serviceIdentity ? { serviceIdentity } : {}),
        ...(causalPrincipal ? { causalPrincipal } : {}),
        envelopes: options.envelopes,
        trustedContextDigest: trustedContext.digest,
        audience,
        catalogRevision,
        authorityRevision,
        deadline,
        cancellationRevision,
        authenticationMethod: ${JSON.stringify(workflowDeliveryAuthMethod)},
      });
  const base = createApplicationAdmissionContextV1({
    admission: { principal, trustedContext: trustedContext.values },
    operation: { id: options.operationId, transport: 'workflow' },
    correlationId: raw.correlationId ?? raw.invocationId,
  });
  const traced = raw.traceparent
    ? withApplicationAdmissionTraceV1(base, { traceparent: raw.traceparent })
    : base;
  const context = validateApplicationAdmissionContextV1WithoutReceipt(
    withApplicationAdmissionExecutionV1(traced, {
      ...(raw.causationId ? { causationId: raw.causationId } : {}),
      deadline,
      cancellation: { revision: cancellationRevision },
      delivery: {
        id: raw.invocationId,
        source: ${JSON.stringify(workflowDeliverySourcePrefix)} + ${JSON.stringify(contract.worker.id)},
      },
    }),
  );
  return Object.freeze({
    principal,
    servicePrincipal: authoredPrincipal,
    execution: Object.freeze({
      ...raw,
      executionKind: options.executionKind,
      deadline,
      cancellationRevision,
      trustedContext,
      ...(causalPrincipal ? { causalPrincipal } : {}),
      admission: applicationAdmissionInvocationView(context),
    }),
  });
}

${generatedApplicationInternalActorAdmissionCodecSource()}
async function invokeApplicationActorMember(execution, principal, taskName, actor, member, memberKind, workloadAuthority, key, input, options = {}) {
  if (!principal || typeof principal.id !== 'string' || !principal.trustedContextDigest) {
    throw new Error('Workflow task ' + taskName + ' has no framework-derived actor principal.');
  }
  const audience = workloadAuthority.audiences[0];
  if (!audience) throw new Error('Workflow task ' + taskName + ' actor ' + actor + '.' + member + ' has no workload-authority audience.');
  const telemetry = captureApplicationTelemetryContext();
  const idempotencyKey = options.idempotencyKey ?? execution.idempotencyKey;
  const trustedContext = execution.trustedContext?.values ?? execution.admission?.trustedContext?.values ?? {};
  const correlationId = execution.admission?.correlationId ?? execution.correlationId ?? execution.invocationId;
  const causationId = execution.admission?.causationId ?? execution.causationId;
  const admissionEnvelope = await internalActorAdmissionCodec().sign({
    principalId: principal.id,
    trustedContextDigest: principal.trustedContextDigest,
    trustedContext,
    correlationId,
    ...(causationId ? { causationId } : {}),
  }, { expiresInMs: 60_000 });
  const endpoint = requiredEnv(${JSON.stringify(executionTarget === 'local' && contract.actorEffects ? applicationRuntimeEndpointEnvironmentName(contract.actorEffects.applicationHostNodeId) : 'ARCHIMANCY_ACTOR_APPLICATION_ENDPOINT')}).replace(/\\/+$/u, '') + '/__archimancy/v1/internal/actors/invoke';
  const response = await ${executionTarget === 'local' && contract.actorEffects ? 'fetchApplicationWorkflowActorHost' : 'fetch'}(endpoint, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: 'Bearer ' + requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET'),
    },
    body: JSON.stringify({
      actor,
      member,
      memberKind,
      key,
      input,
      idempotencyKey,
      ...(options.scheduledAt ? { scheduledAt: options.scheduledAt } : {}),
      authority: {
        principal,
        causalPrincipal: { id: principal.causalPrincipalId ?? principal.id },
        trustedContextDigest: principal.trustedContextDigest,
        admissionEnvelope,
        transport: 'workflow',
        audience,
        workloadAuthorityId: workloadAuthority.id,
        execution: {
          kind: 'task',
          id: execution.invocationId,
          attempt: execution.attempt,
          deadline: execution.deadline,
          cancellationRevision: execution.cancellationRevision,
        },
      },
      ...(telemetry ? { telemetry } : {}),
    }),
    signal: execution.signal,
  }${executionTarget === 'local' && contract.actorEffects ? ', execution' : ''});
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error('Actor ' + actor + '.' + member + ' failed with HTTP ' + response.status + ': ' + JSON.stringify(body));
  return memberKind === 'command' ? body.result : body.receipt;
}

const verifiedWorkflowMetadata = new WeakSet();
function canonicalWorkflowProofField(serialized) {
  if (typeof serialized !== 'string') return null;
  try {
    return canonicalJsonV1String(JSON.parse(serialized));
  } catch {
    return serialized;
  }
}
function legacyWorkflowOAuthValue(oauth) {
  if (!oauth || typeof oauth !== 'object' || Array.isArray(oauth)) return oauth;
  const ordered = {};
  for (const key of ['subject', 'scopes', 'audience', 'clientId', 'issuer', 'tokenType']) {
    if (Object.hasOwn(oauth, key)) ordered[key] = oauth[key];
  }
  for (const [key, value] of Object.entries(oauth)) {
    if (!Object.hasOwn(ordered, key)) ordered[key] = value;
  }
  return ordered;
}
function legacyWorkflowChangeScopes(changeScopes, values) {
  if (!changeScopes || typeof changeScopes !== 'object' || Array.isArray(changeScopes)) return changeScopes;
  const ordered = {};
  if (Object.hasOwn(changeScopes, 'global')) ordered.global = changeScopes.global;
  if (values && typeof values === 'object' && !Array.isArray(values)) {
    for (const key of Object.keys(values)) {
      const scopeKey = 'context:' + key;
      if (Object.hasOwn(changeScopes, scopeKey)) ordered[scopeKey] = changeScopes[scopeKey];
    }
  }
  for (const [key, value] of Object.entries(changeScopes)) {
    if (!Object.hasOwn(ordered, key)) ordered[key] = value;
  }
  return ordered;
}
function legacyWorkflowTrustedContextCandidates(serialized) {
  if (typeof serialized !== 'string') return [null];
  try {
    const parsed = JSON.parse(serialized);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [serialized];
    const candidates = new Set();
    candidates.add(JSON.stringify({
      values: parsed.values && typeof parsed.values === 'object' ? canonicalJsonV1Value(parsed.values) : parsed.values,
      digest: parsed.digest,
      ...(parsed.changeScopes !== undefined
        ? { changeScopes: parsed.changeScopes && typeof parsed.changeScopes === 'object' ? canonicalJsonV1Value(parsed.changeScopes) : parsed.changeScopes }
        : {}),
    }));
    const restoredValues = parsed.values && typeof parsed.values === 'object' && !Array.isArray(parsed.values)
      ? {
          ...parsed.values,
          ...(Object.hasOwn(parsed.values, 'oauth') ? { oauth: legacyWorkflowOAuthValue(parsed.values.oauth) } : {}),
        }
      : parsed.values;
    candidates.add(JSON.stringify({
      values: restoredValues,
      digest: parsed.digest,
      ...(parsed.changeScopes !== undefined
        ? { changeScopes: legacyWorkflowChangeScopes(parsed.changeScopes, restoredValues) }
        : {}),
    }));
    candidates.add(JSON.stringify({
      values: parsed.values,
      digest: parsed.digest,
      ...(parsed.changeScopes !== undefined ? { changeScopes: parsed.changeScopes } : {}),
    }));
    candidates.add(serialized);
    return [...candidates];
  } catch {
    return [serialized];
  }
}
function legacyWorkflowCausalPrincipalJson(serialized) {
  if (typeof serialized !== 'string') return null;
  try {
    const parsed = JSON.parse(serialized);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return serialized;
    const identity = parsed.identity && typeof parsed.identity === 'object' && !Array.isArray(parsed.identity)
      ? {
          id: parsed.identity.id,
          kind: parsed.identity.kind,
          issuer: parsed.identity.issuer,
          subject: parsed.identity.subject,
        }
      : parsed.identity;
    return JSON.stringify({
      id: parsed.id,
      identity,
      grantIds: parsed.grantIds,
    });
  } catch {
    return serialized;
  }
}
function workflowDeliveryProofWithFields(contractName, input, idempotencyKey, trustedContext, causalPrincipal) {
  return nodeKeyedDigestHex({
    key: requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET'),
    purpose: 'archimancy.workflow-delivery-context/v1',
    value: canonicalJsonV1String({
      application: ${JSON.stringify(contract.graphName)},
      contract: contractName,
      inputDigest: createHash('sha256').update(canonicalJsonV1String(input)).digest('hex'),
      idempotencyKey: idempotencyKey ?? null,
      trustedContext,
      causalPrincipal,
    }),
  });
}
function workflowDeliveryProof(contractName, input, data) {
  return workflowDeliveryProofWithFields(
    contractName,
    input,
    data['archimancy.idempotency-key'] ?? null,
    canonicalWorkflowProofField(data['archimancy.trusted-context']),
    canonicalWorkflowProofField(data['archimancy.causal-principal']),
  );
}
function verifyWorkflowDeliveryProof(contractName, input, data) {
  const presented = data['archimancy.delivery-proof'];
  if (typeof presented !== 'string') return false;
  if (nodeConstantTimeTextEqual(presented, workflowDeliveryProof(contractName, input, data))) return true;
  // Rolling-upgrade compatibility: schedules/runs signed before canonical field
  // serialization used JS insertion order (values/digest/changeScopes, oauth
  // claims, and id/identity/grantIds) which PostgreSQL jsonb rehydration can
  // reorder by key length.
  const idempotencyKey = data['archimancy.idempotency-key'] ?? null;
  const rawCausal = data['archimancy.causal-principal'] ?? null;
  const legacyCausal = legacyWorkflowCausalPrincipalJson(data['archimancy.causal-principal']);
  const causalCandidates = legacyCausal === rawCausal ? [legacyCausal] : [legacyCausal, rawCausal];
  for (const trustedCandidate of legacyWorkflowTrustedContextCandidates(data['archimancy.trusted-context'])) {
    for (const causalCandidate of causalCandidates) {
      const candidateProof = workflowDeliveryProofWithFields(
        contractName,
        input,
        idempotencyKey,
        trustedCandidate,
        causalCandidate,
      );
      if (nodeConstantTimeTextEqual(presented, candidateProof)) return true;
    }
  }
  return false;
}
function authenticatedWorkflowMetadata(contractName, input, options) {
  const data = {
    ...(options?.idempotencyKey ? { 'archimancy.idempotency-key': options.idempotencyKey } : {}),
    ...(options?.trustedContext ? { 'archimancy.trusted-context': canonicalJsonV1String(options.trustedContext) } : {}),
    ...(options?.causalPrincipal ? { 'archimancy.causal-principal': canonicalJsonV1String(options.causalPrincipal) } : {}),
  };
  return {
    ...options,
    ...(options?.causalPrincipal ? { [applicationWorkflowCausalPrincipalMetadata]: options.causalPrincipal } : {}),
    [applicationWorkflowDeliveryProofMetadata]: workflowDeliveryProof(contractName, input, data),
  };
}
function workflowDeliveryIntegrityError(contractName, input, data) {
  let inputDigest = 'unavailable';
  try {
    inputDigest = createHash('sha256').update(canonicalJsonV1String(input)).digest('hex').slice(0, 12);
  } catch {}
  return new NonRetryableError(
    'archimancy-workflow-delivery-integrity-invalid: contract=' + contractName
    + ' hasProof=' + (typeof data['archimancy.delivery-proof'] === 'string' && data['archimancy.delivery-proof'].length > 0)
    + ' hasIdempotencyKey=' + Boolean(data['archimancy.idempotency-key'])
    + ' hasTrustedContext=' + Boolean(data['archimancy.trusted-context'])
    + ' hasCausalPrincipal=' + Boolean(data['archimancy.causal-principal'])
    + ' inputDigest=' + inputDigest,
  );
}
${isRivetWorkflowEngine ? `function workflowDelivery(input, context, contractName) {
  const m = context.metadata ?? {};
  const merged = {
    ...(m.idempotencyKey ? { 'archimancy.idempotency-key': m.idempotencyKey } : {}),
    ...(m.tenant ? { 'archimancy.tenant': m.tenant } : {}),
    ...(m.correlationId ? { 'archimancy.correlation-id': m.correlationId } : {}),
    ...(m.causationId ? { 'archimancy.causation-id': m.causationId } : {}),
    ...(m.traceparent ? { traceparent: m.traceparent } : {}),
    ...(m.trustedContext ? { 'archimancy.trusted-context': JSON.stringify(m.trustedContext) } : {}),
    ...(m.causalPrincipal ? { 'archimancy.causal-principal': JSON.stringify(m.causalPrincipal) } : {}),
    ...(m.telemetry ? { 'archimancy.telemetry': JSON.stringify(m.telemetry) } : {}),
    ...(m.deliveryProof ? { 'archimancy.delivery-proof': m.deliveryProof } : {}),
    ...(m.providerAdmission ? { 'archimancy.admission-id': m.providerAdmission } : {}),
  };
  const data = Object.freeze(merged);
  if (data['archimancy.trusted-context'] || data['archimancy.causal-principal'] || data['archimancy.delivery-proof']) {
    if (!verifyWorkflowDeliveryProof(contractName, input, data)) {
      throw workflowDeliveryIntegrityError(contractName, input, data);
    }
  }
  verifiedWorkflowMetadata.add(data);
  return Object.freeze({ input, metadata: data });
}` : `function workflowDelivery(input, context, contractName) {
  const decoded = decodeHatchetWorkflowTransportInput(input);
  const providerMetadata = typeof context.additionalMetadata === 'function' ? context.additionalMetadata() : {};
  const merged = { ...providerMetadata, ...decoded.metadata };
  // Provider inheritance may fill an unkeyed child with its parent's metadata.
  // A canonical carrier owns authority fields, including their deliberate absence.
  if (Object.hasOwn(input, '__archimancyWorkflow')) {
    for (const field of ['archimancy.idempotency-key', 'archimancy.trusted-context', 'archimancy.causal-principal', 'archimancy.delivery-proof']) {
      if (!Object.hasOwn(decoded.metadata, field)) delete merged[field];
    }
  }
  const data = Object.freeze(merged);
  if (data['archimancy.trusted-context'] || data['archimancy.causal-principal'] || data['archimancy.delivery-proof']) {
    if (!verifyWorkflowDeliveryProof(contractName, decoded.input, data)) {
      throw workflowDeliveryIntegrityError(contractName, decoded.input, data);
    }
  }
  verifiedWorkflowMetadata.add(data);
  return Object.freeze({ input: decoded.input, metadata: data });
}`}

function workflowCausalPrincipal(data) {
  const serialized = data?.['archimancy.causal-principal'];
  if (!serialized) return undefined;
  let value;
  try { value = JSON.parse(serialized); } catch { throw new Error('archimancy-workflow-causal-principal-invalid'); }
  if (!value || typeof value !== 'object'
    || typeof value.id !== 'string' || !value.id.trim()
    || !value.identity || typeof value.identity !== 'object'
    || typeof value.identity.id !== 'string' || !value.identity.id.trim()
    || typeof value.identity.kind !== 'string' || !value.identity.kind.trim()
    || typeof value.identity.issuer !== 'string' || !value.identity.issuer.trim()
    || typeof value.identity.subject !== 'string' || !value.identity.subject.trim()
    || !Array.isArray(value.grantIds)
    || value.grantIds.some((grantId) => typeof grantId !== 'string' || !grantId.trim())) {
    throw new Error('archimancy-workflow-causal-principal-invalid');
  }
  return Object.freeze({
    id: value.id,
    identity: Object.freeze({
      id: value.identity.id,
      kind: value.identity.kind,
      issuer: value.identity.issuer,
      subject: value.identity.subject,
    }),
    grantIds: Object.freeze([...value.grantIds]),
  });
}

function freezeWorkflowContext(value) {
  if (value && typeof value === 'object') {
    for (const child of Object.values(value)) freezeWorkflowContext(child);
    Object.freeze(value);
  }
  return value;
}
/** The engine's run id for this execution; admission log lines carry it so each line names its run. */
function workflowRunIdOf(context, executionKind = 'task') {
  return ${isRivetWorkflowEngine
    ? "String(context.runId ?? 'unknown')"
    : `String(executionKind === 'task'
    ? context.stepRunId?.() ?? context.workflowRunId?.() ?? 'unknown'
    : context.workflowRunId?.() ?? context.stepRunId?.() ?? 'unknown')`};
}
function metadata(context, executionKind = 'task', transportedMetadata) {
  const invocationId = workflowRunIdOf(context, executionKind);
  const data = transportedMetadata ?? (typeof context.additionalMetadata === 'function' ? context.additionalMetadata() : {});
  let trustedContext;
  if ((data?.['archimancy.trusted-context'] || data?.['archimancy.causal-principal']) && !verifiedWorkflowMetadata.has(data)) {
    throw new Error('archimancy-workflow-delivery-integrity-required');
  }
  if (data?.['archimancy.trusted-context']) {
    try { trustedContext = JSON.parse(data['archimancy.trusted-context']); } catch { throw new Error('archimancy-workflow-trusted-context-invalid'); }
    if (!trustedContext || typeof trustedContext !== 'object' || !trustedContext.values || typeof trustedContext.digest !== 'string') throw new Error('archimancy-workflow-trusted-context-invalid');
    trustedContext = freezeWorkflowContext(trustedContext);
  }
  const causalPrincipal = workflowCausalPrincipal(data);
  const telemetry = workflowTelemetry(data);
  return { invocationId, idempotencyKey: invocationId, attempt: ${isRivetWorkflowEngine ? 'Number(context.attempt ?? 1)' : 'Number(context.retryCount?.() ?? 0) + 1'}, correlationId: data?.['archimancy.correlation-id'], causationId: data?.['archimancy.causation-id'], traceparent: data?.traceparent, ...(trustedContext ? { trustedContext } : {}), ...(causalPrincipal ? { causalPrincipal } : {}), ...(telemetry ? { telemetry } : {}), signal: ${isRivetWorkflowEngine ? 'context.signal ?? new AbortController().signal' : 'context.abortController?.signal ?? new AbortController().signal'} };
}
function workflowTelemetry(data) {
  const serialized = data?.['archimancy.telemetry'];
  if (!serialized) return undefined;
  let telemetry;
  try { telemetry = JSON.parse(serialized); } catch { throw new Error('archimancy-workflow-telemetry-invalid'); }
  try { validateApplicationTelemetryEnvelopeV1(telemetry); } catch { throw new Error('archimancy-workflow-telemetry-invalid'); }
  return Object.freeze(telemetry);
}
function workflowTelemetryBoundary(context, kind, handlerId, contractName, transportedMetadata) {
  const execution = metadata(context, kind, transportedMetadata);
  return {
    kind,
    identity: handlerId,
    execution: kind + ':' + execution.invocationId,
    definition: contractName,
    instance: execution.invocationId,
    attempt: execution.attempt,
    invocation: execution.attempt > 1 ? 'retry' : 'live',
    relationship: 'asynchronous',
    ...(execution.telemetry ? { links: [execution.telemetry] } : {}),
  };
}
function declaredFailure(contractName, errorSchemas, name, payload) {
  const schema = errorSchemas[name];
  if (!schema) throw new Error('Unknown declared durable error ' + JSON.stringify(name) + ' for ' + contractName);
  const validPayload = validate(schema, payload, contractName + '.errors.' + name);
  ${isRivetWorkflowEngine
    ? `throw new ApplicationDurableError(name, validPayload, 'archimancy-durable-error:' + JSON.stringify({ name, payload: validPayload }));`
    : `throw new NonRetryableError('archimancy-durable-error:' + JSON.stringify({ name, payload: validPayload }));`}
}
function taskContext(_context, contractName, task, errorSchemas, declaredCapabilities, declaredOperations, declaredQueries, declaredProjections, declaredObjects, declaredProviderAccounting, principal, queryPrincipal, base, executionSource) {
  const capabilityBindings = createApplicationTaskCapabilityBindings(
    capabilities,
    declaredCapabilities,
    {
      task,
      invocation: {
        invocationId: base.invocationId,
        idempotencyKey: base.idempotencyKey,
        attempt: base.attempt,
        ...(base.correlationId ? { correlationId: base.correlationId } : {}),
        ...(base.causationId ? { causationId: base.causationId } : {}),
        ...(base.traceparent ? { traceparent: base.traceparent } : {}),
        ...(base.trustedContext ? { trustedContext: base.trustedContext } : {}),
        signal: base.signal,
        deadline: base.deadline,
        cancellationRevision: base.cancellationRevision,
      },
      authority: principal
        ? { kind: 'admitted-task', principal }
        : { kind: 'none' },
    },
    contractName,
  );
  return {
    ...base,
    operations: operationRuntime ? operationRuntime.bind(declaredOperations, principal, base, executionSource) : Object.freeze({}),
    queries: queryRuntime ? queryRuntime.bind(declaredQueries, queryPrincipal, base) : Object.freeze({}),
    projections: Object.freeze(Object.fromEntries(Object.entries(declaredProjections).map(([alias, id]) => {
      const runtime = projectionRuntimes[id];
      if (!runtime) throw new Error('Task ' + contractName + ' attempted to use undeclared projection ' + JSON.stringify(alias));
      return [alias, runtime];
    }))),
		objects: Object.freeze(Object.fromEntries(Object.entries(declaredObjects).map(([alias, declaration]) => {
			const runtime = objectRuntimes[declaration.store];
			if (!runtime) throw new Error('Task ' + contractName + ' attempted to use undeclared object store ' + JSON.stringify(alias));
			return [alias, Object.freeze(Object.fromEntries(declaration.operations.map((operation) => [operation, runtime[operation]])))];
		}))),
    providerAccounting: Object.freeze(Object.fromEntries(Object.entries(declaredProviderAccounting).map(([alias, id]) => {
      const store = providerAccountingStores[id];
      if (!store) throw new Error('Task ' + contractName + ' attempted to use undeclared provider accounting ' + JSON.stringify(alias));
      if (!principal) throw new Error('Task ' + contractName + ' provider accounting requires an admitted service principal.');
      return [alias, store({
        principal,
        ...(base.trustedContext ? { trustedContext: base.trustedContext } : {}),
        now: () => new Date().toISOString(),
      })];
    }))),
    use: (token) => {
      const name = token?.name;
      if (typeof name !== 'string') throw new Error('Task ' + contractName + ' attempted to use undeclared capability ' + JSON.stringify(name));
      return capabilityBindings.use(name);
    },
    fail: (name, payload) => declaredFailure(contractName, errorSchemas, name, payload),
  };
}
function directApplicationRuntime(execution, principal, workflowSignals) {
  return {
    admission: execution.admission,
    taskExecution: execution,
    taskPrincipal: principal,
    taskWorkflowSignals: workflowSignals,${contract.runtimeSecretWriters ? `
    // The durable execution a runtime secret revoke files its request under.
    runtimeSecretExecution: Object.freeze({ idempotencyKey: execution.idempotencyKey }),` : ''}
    executeWithOptions(operation, input, options) {
      const invoke = execution.operations[operation.id];
      if (!invoke) {
        const declared = Object.keys(execution.operations).join(', ') || '<none>';
        throw new Error(
          'Workflow step attempted to call undeclared operation ' + JSON.stringify(operation.id) + ' (task=' + contractName + ', declared=[' + declared + ']). Invariant: workflow steps may only invoke operations statically proved in the step callback. Fix: call the model/command handle directly inside the step callback (or a statically imported local helper) so the compiler binds ' + JSON.stringify(operation.id) + ' for task "' + contractName + '".',
        );
      }
      return ${contract.observability
        ? `runApplicationTelemetryBoundary({
        kind: 'operation',
        identity: operation.id,
        definition: operation.id,
        relationship: 'synchronous',
      }, () => invoke(input, options))`
        : 'invoke(input, options)'};
    },
    execute(operation, input) {
      const invoke = execution.operations[operation.id];
      if (!invoke) {
        const declared = Object.keys(execution.operations).join(', ') || '<none>';
        throw new Error(
          'Workflow step attempted to call undeclared operation ' + JSON.stringify(operation.id) + ' (task=' + contractName + ', declared=[' + declared + ']). Invariant: workflow steps may only invoke operations statically proved in the step callback. Fix: call the model/command handle directly inside the step callback (or a statically imported local helper) so the compiler binds ' + JSON.stringify(operation.id) + ' for task "' + contractName + '".',
        );
      }
      return ${contract.observability
        ? `runApplicationTelemetryBoundary({
        kind: 'operation',
        identity: operation.id,
        definition: operation.id,
        relationship: 'synchronous',
      }, () => invoke(input))`
        : 'invoke(input)'};
    },
    async snapshotQuery(operation, input) {
      const invoke = execution.queries[operation.id];
      if (!invoke) {
        const declared = Object.keys(execution.queries).join(', ') || '<none>';
        throw new Error(
          'Workflow step attempted to call undeclared query ' + JSON.stringify(operation.id) + ' (task=' + contractName + ', declared=[' + declared + ']). Invariant: workflow steps may only snapshot queries statically proved in the step callback. Fix: call the query handle directly inside the step callback (or a statically imported local helper) so the compiler binds ' + JSON.stringify(operation.id) + ' for task "' + contractName + '".',
        );
      }
      return invoke(input).snapshot();
    },
  };
}
function requiredTaskInvocationScope(kind, alias) {
  const scope = directOperationScope.getStore();
  if (!scope?.taskExecution) {
    throw new Error('Workflow task ' + kind + ' ' + JSON.stringify(alias) + ' called outside an active task invocation.');
  }
  return scope;
}
function requiredTaskWorkflowRuntime() {
  const runtime = directWorkflowScope.getStore();
  if (!runtime) throw new Error('Workflow runtime called outside an active task invocation.');
  return runtime;
}
const scopedTaskWorkflowRuntime = Object.freeze({
  run: (contract, input, metadata) => requiredTaskWorkflowRuntime().run(contract, input, metadata),
  start: (contract, input, metadata) => requiredTaskWorkflowRuntime().start(contract, input, metadata),
  attach: (contract, runId, admittedAt) => requiredTaskWorkflowRuntime().attach(contract, runId, admittedAt),
  schedule: (contract, input, at, metadata) => requiredTaskWorkflowRuntime().schedule(contract, input, at, metadata),
  reconcileSchedule: (contract, schedule, metadata) => requiredTaskWorkflowRuntime().reconcileSchedule(contract, schedule, metadata),
  signal: (contract, runId, name, payload, metadata) => requiredTaskWorkflowRuntime().signal(contract, runId, name, payload, metadata),
});
const scopedWorkflowSignals = new Proxy(Object.create(null), {
  get(_target, property) {
    const signals = directOperationScope.getStore()?.taskWorkflowSignals;
    if (!signals) throw new Error('Workflow signal API called outside an active task invocation.');
    const value = Reflect.get(signals, property);
    return typeof value === 'function' ? value.bind(signals) : value;
  },
});
function scopedTaskOperation(alias) {
  return (input, options) => {
    const invoke = requiredTaskInvocationScope('operation', alias).taskExecution.operations?.[alias];
    if (typeof invoke !== 'function') {
      throw new Error('Workflow task operation ' + JSON.stringify(alias) + ' is unavailable in the active task invocation.');
    }
    return invoke(input, options);
  };
}
function scopedTaskQuery(alias) {
  const invoke = (input) => {
    const query = requiredTaskInvocationScope('query', alias).taskExecution.queries?.[alias];
    if (typeof query !== 'function') {
      throw new Error('Workflow task query ' + JSON.stringify(alias) + ' is unavailable in the active task invocation.');
    }
    return query(input);
  };
  return new Proxy(invoke, {
    get(target, property, receiver) {
      const query = directOperationScope.getStore()?.taskExecution?.queries?.[alias];
      if (query !== undefined) {
        const value = Reflect.get(query, property);
        return typeof value === 'function' ? value.bind(query) : value;
      }
      return Reflect.get(target, property, receiver);
    },
  });
}
function scopedTaskProjection(alias) {
  return new Proxy(Object.create(null), {
    get(_target, property) {
      const projection = requiredTaskInvocationScope('projection', alias).taskExecution.projections?.[alias];
      if (!projection) {
        throw new Error('Workflow task projection ' + JSON.stringify(alias) + ' is unavailable in the active task invocation.');
      }
      const value = Reflect.get(projection, property);
      return typeof value === 'function' ? value.bind(projection) : value;
    },
  });
}
function scopedTaskObject(alias, operations) {
  if (!Array.isArray(operations)) {
    return new Proxy(Object.create(null), {
      get(_target, property) {
        const store = requiredTaskInvocationScope('object', alias).taskExecution.objects?.[alias];
        if (!store) throw new Error('Workflow task object ' + JSON.stringify(alias) + ' is unavailable in the active task invocation.');
        const value = Reflect.get(store, property);
        return typeof value === 'function' ? value.bind(store) : value;
      },
    });
  }
  const handle = Object.create(null);
  for (const operation of operations) {
    handle[operation] = (...args) => {
      const store = requiredTaskInvocationScope('object', alias).taskExecution.objects?.[alias];
      const method = store?.[operation];
      if (typeof method !== 'function') {
        throw new Error('Workflow task object ' + JSON.stringify(alias) + '.' + operation + ' is unavailable in the active task invocation.');
      }
      return Reflect.apply(method, store, args);
    };
  }
  return Object.freeze(handle);
}
function freezeStaticBindings(value) {
  if (value && typeof value === 'object' && Object.getPrototypeOf(value) === Object.prototype) {
    Object.freeze(value);
    for (const entry of Object.values(value)) {
      if (entry && typeof entry === 'object' && Object.getPrototypeOf(entry) === Object.prototype && !Object.isFrozen(entry)) {
        freezeStaticBindings(entry);
      }
    }
  }
  return value;
}
const memoizedMemberHandlers = new WeakMap();
function memoizedMemberHandler(member, bindings) {
  let handler = memoizedMemberHandlers.get(member);
  if (!handler) {
    handler = member(bindings);
    memoizedMemberHandlers.set(member, handler);
  }
  return handler;
}

function childOptions(options) {
  // Hatchet's durable Context.spawnChild() consumes the public key option
  // and lowers it to childKey internally. Passing childKey directly is
  // overwritten by the SDK and breaks replay identity after worker recovery.
  const causalPrincipal = options?.causalPrincipal;
  const telemetry = captureApplicationTelemetryContext() ?? options?.telemetry;
  return { ...(options?.idempotencyKey ? { key: options.idempotencyKey } : {}), ...(options || telemetry ? { additionalMetadata: Object.fromEntries(Object.entries({ 'archimancy.delivery-proof': options?.[applicationWorkflowDeliveryProofMetadata], 'archimancy.idempotency-key': options?.idempotencyKey, 'archimancy.tenant': options?.tenant, 'archimancy.correlation-id': options?.correlationId, 'archimancy.causation-id': options?.causationId, traceparent: options?.traceparent, 'archimancy.trusted-context': options?.trustedContext ? JSON.stringify(options.trustedContext) : undefined, 'archimancy.causal-principal': causalPrincipal ? JSON.stringify(causalPrincipal) : undefined, 'archimancy.telemetry': telemetry ? JSON.stringify(telemetry) : undefined }).filter(([, value]) => typeof value === 'string')) } : {}) };
}
function childInvocationMetadata(parent, options) {
  // A parent's idempotency key identifies the parent invocation; it must not
  // collapse distinct child calls into one Hatchet run. Trace, tenancy and
  // trusted context inherit normally, while a child key is opt-in at the call
  // site. Hatchet's durable event log already gives unkeyed child calls stable
  // replay identity.
  const { idempotencyKey: _parentIdempotencyKey, ...inherited } = parent ?? {};
  for (const field of ['trustedContext', 'causalPrincipal']) {
    if (options?.[field] !== undefined && canonicalJsonV1String(options[field]) !== canonicalJsonV1String(inherited[field] ?? null)) {
      throw new Error('archimancy-workflow-child-authority-override');
    }
  }
  return {
    ...inherited,
    ...options,
    trustedContext: inherited.trustedContext,
    causalPrincipal: inherited.causalPrincipal,
  };
}
function sdkWorkflowChildContractFailure(error) {
  // Only the returned SDK child rejection reaches this protocol receiver.
  // An authored parent Error is never classified by its message here.
  try {
  const messages = error instanceof Error
    ? [Object.getOwnPropertyDescriptor(error, 'message')?.value]
    : Array.isArray(error) && error.length > 0 && error.length <= 16
      ? Array.from({ length: error.length }, (_, index) => Object.getOwnPropertyDescriptor(error, String(index))?.value)
      : [];
  if (messages.length === 0) return undefined;
  let selected;
  for (const message of messages) {
    const decoded = applicationExecutionContractErrorFromMessage(message);
    if (!decoded || selected && selected.code !== decoded.code) return undefined;
    selected = decoded;
  }
  return selected;
  } catch { return undefined; }
}
${isRivetWorkflowEngine ? `function sanitizeInlineTaskMetadata(metadata) {
  if (!metadata) return {};
  const causalPrincipal = metadata[applicationWorkflowCausalPrincipalMetadata];
  const telemetry = metadata[applicationWorkflowTelemetryMetadata];
  const deliveryProof = metadata[applicationWorkflowDeliveryProofMetadata];
  const providerAdmission = metadata[applicationWorkflowProviderAdmissionMetadata];
  return {
    ...(metadata.idempotencyKey ? { idempotencyKey: metadata.idempotencyKey } : {}),
    ...(metadata.tenant ? { tenant: metadata.tenant } : {}),
    ...(metadata.correlationId ? { correlationId: metadata.correlationId } : {}),
    ...(metadata.causationId ? { causationId: metadata.causationId } : {}),
    ...(metadata.traceparent ? { traceparent: metadata.traceparent } : {}),
    ...(metadata.priority ? { priority: metadata.priority } : {}),
    ...(metadata.trustedContext ? { trustedContext: metadata.trustedContext } : {}),
    ...(causalPrincipal ? { causalPrincipal } : {}),
    ...(telemetry ? { telemetry } : {}),
    ...(typeof deliveryProof === 'string' && deliveryProof.length > 0 ? { deliveryProof } : {}),
    ...(typeof providerAdmission === 'string' && providerAdmission.length > 0 ? { providerAdmission } : {}),
  };
}
async function spawnWorkflowTask(context, declaration, input, metadata, contractName, nextTaskIndex) {
  const authenticated = authenticatedWorkflowMetadata(contractName, input, metadata);
  const targetContract = typeof declaration === 'string' ? declaration : declaration?.name ?? contractName;
  const runner = rivetInlineTaskRunners[targetContract];
  const samePool = (rivetContractPools?.[targetContract] ?? rivetPool) === rivetPool;
  const hasLegacyChild = context[rivetLegacyChildLookupSymbol];
  const isLegacyChild = typeof hasLegacyChild === 'function' && hasLegacyChild(targetContract, authenticated?.idempotencyKey);
  if (!runner || !samePool || isLegacyChild) {
    return spawnWorkflowChild(context, declaration, input, metadata, contractName, authenticated);
  }
  const taskIndex = nextTaskIndex();
  const taskKey = authenticated?.idempotencyKey ?? targetContract + '#' + taskIndex;
  const stepName = 'archimancy:task:' + targetContract + '#' + taskIndex + ':' + taskKey;
  const taskRunId = 'task-' + createHash('sha256')
    .update(context.runId + '\\0' + stepName)
    .digest('hex')
    .slice(0, 32);
  const childTelemetry = captureApplicationTelemetryContext() ?? authenticated?.telemetry;
  const childMetadata = {
    ...authenticated,
    ...(childTelemetry ? { [applicationWorkflowTelemetryMetadata]: childTelemetry } : {}),
  };
  const taskContext = Object.create(context, {
    input: { value: input, enumerable: true },
    metadata: { value: sanitizeInlineTaskMetadata(childMetadata), enumerable: true },
    runId: { value: taskRunId, enumerable: true },
  });
  try {
    return await context.step(stepName, () => runner.run(taskContext), runner.stepOptions);
  } catch (error) {
    if (isRivetWorkflowControlError(error) || isRivetWorkflowHistoryDivergedError(error)) throw error;
    const contractFailure = sdkWorkflowChildContractFailure(error);
    if (contractFailure !== undefined) throw contractFailure;
    throw error;
  }
}
async function spawnWorkflowChild(context, declaration, input, metadata, contractName, preAuthenticated) {
  const authenticated = preAuthenticated ?? authenticatedWorkflowMetadata(contractName, input, metadata);
  const targetContract = typeof declaration === 'string' ? declaration : declaration?.name ?? contractName;
  const childTelemetry = captureApplicationTelemetryContext() ?? authenticated?.telemetry;
  const childMetadata = {
    ...authenticated,
    ...(childTelemetry ? { [applicationWorkflowTelemetryMetadata]: childTelemetry } : {}),
  };
  try {
    return await context.child(targetContract, input, {
      ...(authenticated?.idempotencyKey ? { key: authenticated.idempotencyKey } : {}),
      metadata: childMetadata,
    });
  } catch (error) {
    if (isRivetWorkflowControlError(error) || isRivetWorkflowHistoryDivergedError(error)) throw error;
    const contractFailure = sdkWorkflowChildContractFailure(error);
    if (contractFailure !== undefined) throw contractFailure;
    throw error;
  }
}
${workflowSleepDurationMsHelperSource}
function workflowContext(context, workflowName, taskBindings, childBindings, errorSchemas, registry, base, inputSchema, continuation) {
  let sleepCounter = 0;
  let taskCounter = 0;
  return {
    ...base,
    task: (alias, input, options) => {
      const childMetadata = childInvocationMetadata(base, options);
      return spawnWorkflowTask(context, resolveDeclaration(registry, taskBindings, 'task', alias), input, childMetadata, taskBindings[alias], () => ++taskCounter);
    },
    child: (alias, input, options) => {
      const childMetadata = childInvocationMetadata(base, options);
      return spawnWorkflowChild(context, resolveDeclaration(registry, childBindings, 'child workflow', alias), input, childMetadata, childBindings[alias]);
    },
    sleep: async (duration) => { await context.sleep('sleep-' + (++sleepCounter), workflowSleepDurationMs(duration)); },
    waitFor: (signal, options = {}) => context.waitFor(signal, options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : undefined),
    now: () => context.now(),
    cancelled: () => context.cancelled,
    rethrowIfCancelled: (error) => context.rethrowIfCancelled(error),
    fail: (name, payload) => declaredFailure(workflowName, errorSchemas, name, payload),
    continueAsNew: continueAsNewRequest(continuation, workflowName, inputSchema),
  };
}
function continueAsNewRequest(continuation, workflowName, inputSchema) {
  return (input, options) => {
    if (Object.hasOwn(continuation, 'input')) throw new NonRetryableError('archimancy-workflow-continue-as-new-repeated: ' + workflowName + ' continues at most once per run');
    // The delay is validated where it is asked for, so a malformed one fails this run before it does its work.
    const afterMs = options?.after === undefined ? undefined : workflowSleepDurationMs(options.after);
    continuation.input = validateStep(inputSchema, input, workflowName + '.continueAsNew.input', 'input');
    if (afterMs !== undefined) continuation.afterMs = afterMs;
  };
}
async function continueWorkflowAsNew(context, declaration, input, execution, contractName, runKey, afterMs) {
  const authenticated = authenticatedWorkflowMetadata(contractName, input, {
    ...childInvocationMetadata(execution, {}),
    idempotencyKey: runKey + ':continue',
    causationId: runKey,
  });
  const targetContract = typeof declaration === 'string' ? declaration : declaration?.name ?? contractName;
  await context.spawnDetachedChild(targetContract, input, {
    key: runKey + ':continue',
    metadata: authenticated,
    // The next run starts on the engine's durable timer, not on a sleep in this run.
    ...(afterMs === undefined ? {} : { startAfterMs: afterMs }),
  });
}` : `function sdkWorkflowChildDurableFailure(error) {
  if (typeof durableErrorFromMessage !== 'function') return undefined;
  try {
    const messages = error instanceof Error
      ? [Object.getOwnPropertyDescriptor(error, 'message')?.value]
      : Array.isArray(error) && error.length > 0 && error.length <= 16
        ? Array.from({ length: error.length }, (_, index) => Object.getOwnPropertyDescriptor(error, String(index))?.value)
        : [];
    if (messages.length === 0) return undefined;
    let selected;
    for (const message of messages) {
      if (typeof message !== 'string') return undefined;
      const decoded = durableErrorFromMessage(message);
      if (!decoded || (selected && selected.durable.name !== decoded.durable.name)) return undefined;
      selected = decoded;
    }
    return selected;
  } catch { return undefined; }
}
async function spawnWorkflowChild(context, declaration, input, metadata, contractName) {
  const authenticated = authenticatedWorkflowMetadata(contractName, input, metadata);
  const transport = encodeHatchetWorkflowTransportInput(input, authenticated);
  const options = childOptions(authenticated);
  // Only a durable context has spawnChild(). A single-step workflow runs its callback in an ordinary task whose
  // context has runChild() instead; both take the same options and lower the key to the child key. runChild() returns
  // the run's output keyed by task name, so the child's own task output is read from it.
  const spawn = async () => {
    if (typeof context.spawnChild === 'function') return context.spawnChild(declaration, transport, options);
    const output = await context.runChild(declaration, transport, options);
    const taskName = declaration?._standalone_task_name ?? declaration?.name ?? declaration;
    return typeof taskName === 'string' && output !== null && typeof output === 'object' && Object.hasOwn(output, taskName) ? output[taskName] : output;
  };
  try { return await ${qualification ? 'localDevCallbacks.childDispatch(context, spawn)' : 'spawn()'}; }
  catch (error) {
    const contractFailure = sdkWorkflowChildContractFailure(error);
    if (contractFailure !== undefined) throw contractFailure;
    const durableFailure = sdkWorkflowChildDurableFailure(error);
    if (durableFailure !== undefined) throw durableFailure;
    throw error;
  }
}
${workflowSleepDurationHelperSource}
function workflowContext(context, workflowName, taskBindings, childBindings, errorSchemas, registry, base, inputSchema, continuation) {
  return {
    ...base,
    task: (alias, input, options) => {
      const childMetadata = childInvocationMetadata(base, options);
      return spawnWorkflowChild(context, resolveDeclaration(registry, taskBindings, 'task', alias), input, childMetadata, taskBindings[alias]);
    },
    child: (alias, input, options) => {
      const childMetadata = childInvocationMetadata(base, options);
      return spawnWorkflowChild(context, resolveDeclaration(registry, childBindings, 'child workflow', alias), input, childMetadata, childBindings[alias]);
    },
    sleep: async (duration) => { await context.sleepFor(workflowSleepDuration(duration)); },
    waitFor: (signal, options = {}) => context.waitForEvent(workflowName + '.' + signal, options.expression, undefined, options.scope ?? base.invocationId, options.lookback),
    now: () => context.now(),
    cancelled: () => context.cancelled,
    rethrowIfCancelled: (error) => context.rethrowIfCancelled(error),
    fail: (name, payload) => declaredFailure(workflowName, errorSchemas, name, payload),
    continueAsNew: continueAsNewRequest(continuation, workflowName, inputSchema),
  };
}
function continueAsNewRequest(continuation, workflowName, inputSchema) {
  return (input, options) => {
    if (Object.hasOwn(continuation, 'input')) throw new NonRetryableError('archimancy-workflow-continue-as-new-repeated: ' + workflowName + ' continues at most once per run');
    if (options?.after !== undefined) {
      throw new NonRetryableError('archimancy-workflow-continue-as-new-after-unsupported: ' + workflowName + ' runs on the Hatchet workflow engine, which starts a continued run at once; select WorkflowEngine.rivet to start it after a delay');
    }
    continuation.input = validateStep(inputSchema, input, workflowName + '.continueAsNew.input', 'input');
  };
}
// Continue-as-new starts one fresh run of the same declaration after this run's
// output validated. It keeps the admitted principal and trusted context, and its
// key is fixed per run, so a replayed or retried spawn reuses the same child run.
async function continueWorkflowAsNew(context, declaration, input, execution, contractName, runKey) {
  const authenticated = authenticatedWorkflowMetadata(contractName, input, {
    ...childInvocationMetadata(execution, {}),
    idempotencyKey: runKey + ':continue',
    causationId: runKey,
  });
  const transport = encodeHatchetWorkflowTransportInput(input, authenticated);
  const options = childOptions(authenticated);
  await ${qualification ? 'localDevCallbacks.childDispatch(context, () => context.runNoWaitChild(declaration, transport, options))' : 'context.runNoWaitChild(declaration, transport, options)'};
}`}
function attachedWorkflowRun(providerRun, workflow, workflowRevision) {
  const reference = Object.freeze({ provider: 'workflow', workflow, run: providerRun.id });
  return Object.freeze({
    id: providerRun.id,
    reference,
    workflowRevision,
    ...(providerRun.__idempotencyKey ? { __idempotencyKey: providerRun.__idempotencyKey } : {}),
    result: (options) => providerRun.result(options),
    cancel: (options) => providerRun.cancel(options),
    ...(providerRun.__cancelReference ? { __cancelReference: (runId, options) => providerRun.__cancelReference(runId, options) } : {}),
    async observe(options) {
      if (!providerRun.observe) {
        throw new Error('Workflow provider cannot observe ' + workflow + ' run ' + providerRun.id + ' without waiting for its terminal result.');
      }
      const observation = await providerRun.observe(options);
      return Object.freeze({ ...observation, reference, workflowRevision });
    },
  });
}
function normalizeWorkflowAttachTarget(contractName, reference, admittedAt) {
  if (typeof reference === 'string') {
    const runId = reference.trim();
    if (!runId || runId !== reference) {
      throw new Error('Workflow attachment requires a retained provider run ID.');
    }
    const resolvedAdmittedAt = admittedAt === undefined
      ? new Date(0).toISOString()
      : (() => {
          const parsed = new Date(admittedAt);
          if (typeof admittedAt !== 'string' || !admittedAt || Number.isNaN(parsed.getTime())) {
            throw new Error('Workflow attachment requires a valid retained admittedAt timestamp.');
          }
          return parsed.toISOString();
        })();
    return { runId, admittedAt: resolvedAdmittedAt };
  }
  if (
    !reference
    || typeof reference !== 'object'
    || reference.provider !== 'workflow'
    || reference.workflow !== contractName
    || typeof reference.run !== 'string'
    || !reference.run.trim()
  ) {
    throw new Error('Workflow ' + contractName + ' cannot attach reference ' + JSON.stringify(reference) + '.');
  }
  const parsed = new Date(admittedAt);
  if (typeof admittedAt !== 'string' || !admittedAt || Number.isNaN(parsed.getTime())) {
    throw new Error('Workflow attachment requires a valid retained admittedAt timestamp.');
  }
  return { runId: reference.run, admittedAt: parsed.toISOString() };
}
function directWorkflowHandle(kind, contractName, revision, invoke, runtime) {
  const run = (input, options) => invoke(input, options);
  return Object.assign(run, {
    kind,
    definition: Object.freeze({
      id: contractName,
      name: contractName,
      version: revision,
    }),
    run,
    async start(input, metadata) {
      const providerRun = await runtime.start(contractName, input, metadata);
      return attachedWorkflowRun(providerRun, contractName, revision);
    },
    async attach(reference, admittedAt) {
      const target = normalizeWorkflowAttachTarget(contractName, reference, admittedAt);
      const providerRun = await runtime.attach(contractName, target.runId, target.admittedAt);
      return attachedWorkflowRun(providerRun, contractName, revision);
    },
    schedule(input, at, metadata) {
      return runtime.schedule(contractName, input, at, metadata);
    },
    reconcile(schedule, metadata) {
      return runtime.reconcileSchedule(contractName, schedule, metadata);
    },
    signal(runId, name, payload, metadata) {
      return runtime.signal(contractName, runId, name, payload, metadata);
    },
  });
}
function directWorkflowRuntime(context, execution, taskBindings, childBindings, registry, taskEffect = false) {
  const bindings = { ...taskBindings, ...childBindings };
  // Compiler-generated aliases are an internal graph detail. Direct callable
  // handles identify their dependency by the durable contract ID itself.
  for (const contract of Object.values(bindings)) bindings[contract] = contract;
  return {
    run: (contract, input, metadata) => {
      const declaration = bindings[contract];
      if (!declaration) throw new Error('Workflow attempted to call undeclared durable dependency ' + JSON.stringify(contract));
      let invocationMetadata = metadata;
      if (taskEffect) {
        const effect = directTaskEffectScope.getStore();
        if (effect && !metadata?.idempotencyKey) {
          const digest = createHash('sha256')
            .update('archimancy.task-workflow-child/v1')
            .update('\\0')
            .update(execution.idempotencyKey)
            .update('\\0')
            .update(effect.id)
            .update('\\0')
            .update(contract)
            .digest('hex');
          invocationMetadata = {
            ...metadata,
            idempotencyKey: 'task-workflow-v1-' + digest,
            causationId: metadata?.causationId ?? effect.id,
          };
        }
      }
      return spawnWorkflowChild(
        context,
        registry[declaration] ?? declaration,
        input,
        childInvocationMetadata(execution, invocationMetadata),
        declaration,
      );
    },
    start: async (contract) => {
      throw new Error('Workflow.start() for a direct child handle is not implemented by this WorkflowEngine adapter; use direct await until durable detached-child admission is available. Contract: ' + contract);
    },
    attach: async (contract, runId, admittedAt) => {
      const declaration = bindings[contract];
      if (!declaration) throw new Error('Workflow attempted to attach undeclared durable dependency ' + JSON.stringify(contract));
      return ${isRivetWorkflowEngine
        ? 'requireRivetRuntime().attach(declaration, runId, admittedAt)'
        : qualification
          ? 'localDevRootDispatch.gateway.attach(declaration, runId, admittedAt)'
          : 'createHatchetWorkflowRuntimeFromClient(hatchet).attach(declaration, runId, admittedAt)'};
    },
    schedule: async (contract) => {
      throw new Error('Workflow.schedule() is unavailable inside durable orchestration. Declare a framework schedule for ' + contract + '.');
    },
    reconcileSchedule: async (contract) => {
      throw new Error('Recurring schedule reconciliation is unavailable inside durable orchestration for ' + contract + '.');
    },
    signal: async (contract) => {
      throw new Error('Legacy workflow-run signals are unavailable through direct workflow handles for ' + contract + '.');
    },
  };
}
function resolveDeclaration(registry, bindings, kind, alias) { const name = bindings[alias]; if (!name) return missing(kind, alias); return registry[name] ?? name; }
function missing(kind, alias) { throw new Error('Unknown declared workflow ' + kind + ' alias ' + JSON.stringify(alias)); }
${generatedWorkerMemberSlots(members)}
${taskDeclarations}
${workflowDeclarations}
${sagaDeclarations}
Object.assign(declarations, { ${declarationEntries.join(', ')} });${qualification ? '\nconst localDevCallbacks = localDevDeclarationPreparation.complete();' : ''}
${isRivetWorkflowEngine ? `const rivetEndpoint = requiredEnv('ARCHIMANCY_RIVET_ENDPOINT');
await waitForTcpEndpoint('Rivet engine', rivetEndpoint);
const rivetNamespace = process.env.ARCHIMANCY_RIVET_WORKFLOW_NAMESPACE?.trim()
  || process.env.ARCHIMANCY_RIVET_NAMESPACE?.trim()
  || ${JSON.stringify(stringConfig(contract.providerConfig.namespace) || '')}
  || 'default';
const rivetPool = ${executionTarget === 'local' && rivetPoolRouting?.isSplit
  ? JSON.stringify(rivetCompiledWorkerPool)
  : `process.env.ARCHIMANCY_RIVET_WORKFLOW_POOL?.trim() || ${JSON.stringify(rivetCompiledWorkerPool)}`};
const rivetContractPools = parseRivetWorkflowContractPools(process.env.ARCHIMANCY_RIVET_WORKFLOW_CONTRACT_POOLS)
  ?? ${JSON.stringify(rivetCompiledContractPools)};
const rivetToken = process.env.ARCHIMANCY_RIVET_TOKEN?.trim();
const worker = await retryStartup('Rivet workflow worker initialization', () => startRivetWorkflowWorker({
  endpoint: rivetEndpoint,
  namespace: rivetNamespace,
  pool: rivetPool,
  ...(rivetToken ? { token: rivetToken } : {}),
  ...(rivetContractPools ? { contractPools: rivetContractPools } : {}),
  hostId: process.env.ARCHIMANCY_WORKFLOW_POD_NAME || ${JSON.stringify(contract.worker.name)},
  taskSlots: ${contract.worker.deployment.taskSlots},
  replayWindowSeconds: ${contract.gatewayAdmission.replayWindowSeconds},
  workflows: rivetWorkflowHandlers,
}));
rivetRuntime = worker.runtime;
${cronRegistrations.length > 0 ? `await retryStartup('Rivet cron registration', () => Promise.all([${cronRegistrations.join(', ')}]));` : ''}
${hasDurableWorkflowScheduleRehydration ? `if (operationAuthoritySql) {
  await retryStartup('Durable workflow schedule rehydration', () => rehydrateDurableWorkflowSchedules({
    runtime: worker.runtime,
    store: createPostgresWorkflowScheduleStore({
      sql: operationAuthoritySql,
      applicationId: ${JSON.stringify(contract.graphName)},
      onSchemaMissing: (table) => console.warn('[archimancy-workflow-schedules] table not yet migrated; skipping durable workflow schedule rehydration:', table),
    }),
    contracts: ${JSON.stringify(ownedWorkflowContracts)},
  }));
}` : ''}
const running = new Promise((resolve) => { resolveRivetRunning = resolve; });` : `await Promise.all([
  waitForTcpEndpoint('Hatchet engine', process.env.HATCHET_CLIENT_HOST_PORT),
  waitForTcpEndpoint('Hatchet API', process.env.HATCHET_CLIENT_API_URL),
]);
${cronRegistrations.length > 0 ? `await retryStartup('Hatchet cron registration', () => Promise.all([${cronRegistrations.join(', ')}]));` : ''}

${qualification ? 'inspectLocalDevHatchetRootDispatch(localDevRootDispatch);\ninspectLocalDevHatchetCallbackDeclarations(localDevCallbacks);\n' : ''}serializeHatchetDurableEventAcks(hatchet);
const worker = await retryStartup('Hatchet worker initialization', () => hatchet.worker(${JSON.stringify(contract.worker.name)}, { slots: ${contract.worker.deployment.taskSlots}, durableSlots: ${contract.worker.deployment.durableSlots}, workflows: [${declarationNames.join(', ')}], handleKill: false }));
${executionTarget === 'local' ? 'const workerRegistrationStartedAt = Date.now();' : ''}
${qualification ? 'inspectLocalDevHatchetRootDispatch(localDevRootDispatch);\ninspectLocalDevHatchetCallbackDeclarations(localDevCallbacks);\n' : ''}const running = worker.start();
await worker.waitUntilReady(${executionTarget === 'local' ? '30_000' : '60_000'});
${executionTarget === 'local' && declarationNames.length ? `await waitForHatchetWorkerRegistration(hatchet, { ...${JSON.stringify(workerRegistration)}, worker, startedAt: workerRegistrationStartedAt, timeoutMs: 20_000, observe: value => console.info('[LOCAL_WORKFLOW_WORKER_REGISTRATION]', JSON.stringify({ workerKind: 'workflowWorker', declarationKinds: ${JSON.stringify(workerRegistrationKinds)}, ...value })) });` : ''}
${hasDurableWorkflowScheduleRehydration ? `if (operationAuthoritySql) {
  await retryStartup('Durable workflow schedule rehydration', () => rehydrateDurableWorkflowSchedules({
    runtime: createHatchetWorkflowRuntimeFromClient(hatchet),
    store: createPostgresWorkflowScheduleStore({
      sql: operationAuthoritySql,
      applicationId: ${JSON.stringify(contract.graphName)},
      onSchemaMissing: (table) => console.warn('[archimancy-workflow-schedules] table not yet migrated; skipping durable workflow schedule rehydration:', table),
    }),
    contracts: ${JSON.stringify(ownedWorkflowContracts)},
  }));
}` : ''}`}
ready = true;
await observeWorkflowRuntime('ready');
const workflowObservationHeartbeat = setInterval(() => {
  observeWorkflowRuntime('ready').catch((error) => console.error('Workflow observation heartbeat failed', error));
}, 30_000);
workflowObservationHeartbeat.unref?.();
${generatedShutdownSource(
  `clearInterval(workflowObservationHeartbeat);
  if (gatewayAdmissionCleanupTimer) clearInterval(gatewayAdmissionCleanupTimer);
  // Close ingress before stopping the provider or its retained admission clients.
  // The existing process lifetime bounds any handler that outlives this drain.
  if (gatewayServer) ${generatedCloseServerSource('gatewayServer', {
    forceTimeoutMs: 3_000,
    closeIdleConnections: true,
    rejectOnError: true,
  })}
  await observeWorkflowRuntime('waiting', 'worker-stopping');
  if (signalBridgeController) signalBridgeController.abort();
  await worker.stop();
  ${isRivetWorkflowEngine ? 'if (resolveRivetRunning) resolveRivetRunning();' : ''}
  if (signalBridgeTask) await signalBridgeTask;
  if (operationRuntime) await operationRuntime.close();
  if (operationAuthoritySql) await operationAuthoritySql.end({ timeout: 5 });
  if (nativeAIStateSql && nativeAIStateSql !== operationAuthoritySql) await nativeAIStateSql.end({ timeout: 5 });
  await Promise.all(providerPrivateSqlClients.map((sql) => sql.end({ timeout: 5 })));
  if (signalStore) await signalStore.close();
  if (sagaStore) await sagaStore.close();
  await Promise.all(projectionSources.map((source) => source.close()));
  ${contract.observability ? 'await closeApplicationTelemetryRuntime();' : ''}
  await server.close();`,
  { onSignalError: 'logAndExitCode' },
)}
// The worker is ready. Let module evaluation finish here, so the bundle's
// startup-failure reporter detaches: a fatal error from here on is a runtime
// failure, not a startup failure. A run loop that fails still fails the
// process, as an uncaught error.
running.then(undefined, (error) => { throw error; });
`);
}

function generatedWorkflowNativeAIState(contract: WorkflowContract): string {
  const nativeAI = contract.nativeAI;
  if (!nativeAI) return 'const nativeAIStateSql = undefined;';
  return `const nativeAIStateSql = ${generatedSharedPostgresClient(`requiredEnv(${JSON.stringify(nativeAI.state.runtime.connectionEnvName)})`)};`;
}

/** Whether any provider branch of the worker's native AI capability federates a backend credential. */
function nativeAIUsesFederation(contract: WorkflowContract): boolean {
  const visit = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.some(visit);
    if (!value || typeof value !== 'object') return false;
    const record = value as Readonly<Record<string, unknown>>;
    if (record.kind === 'workloadIdentityFederation') return true;
    return Object.values(record).some(visit);
  };
  return contract.nativeAI !== undefined && visit(contract.nativeAI.providerConfig);
}

function nativeAITaskProviderSource(contract: WorkflowContract): string {
  if (!contract.nativeAI) return '';
  const federation = nativeAIUsesFederation(contract);
  // One refreshing credential source per federated backend, shared by every model call of this worker.
  return `${federation ? 'const nativeAIFederatedCredentialSources = new Map();\n' : ''}function nativeAITaskProvider(provider, model) {
  if (provider.kind === 'ai-deterministic') {
    return {
      kind: 'deterministic',
      response: typeof provider.fixture?.response === 'string' ? provider.fixture.response : undefined,
      structuredResponse: provider.fixture?.structuredResponse,
      latencyMs: provider.latencyMs,
      ...(provider.fixture?.tool ? { tool: provider.fixture.tool } : {}),
    };
  }
  if (provider.kind === 'ai-disabled') return { kind: 'disabled' };
  if (provider.kind !== 'envoy-ai-gateway') {
    throw new Error('Native AI task capability supports deterministic, disabled or Envoy AI Gateway providers.');
  }
  const route = provider.models?.[model.name];
  const backend = Array.isArray(route?.backends) ? route.backends[0] : undefined;
  if (!backend || typeof backend.name !== 'string' || typeof backend.model !== 'string') {
    throw new Error('Native AI task capability logical model ' + JSON.stringify(model.name) + ' has no valid managed route.');
  }
  const federated = backend.credentials?.kind === 'workloadIdentityFederation';
  if (federated && provider.provision !== false) {
    throw new Error('Native AI task federated backend credentials require an external (provision: false) endpoint.');
  }
  if (federated && backend.credentials.identityToken?.source !== 'aws-sts') {
    throw new Error('Native AI task federated backend credentials support only the aws-sts identity token source.');
  }
  const requested = new Set(model.capabilities.map((capability) => capability.name));
  const supported = new Set(Array.isArray(backend.capabilities)
    ? backend.capabilities
    : model.capabilities.map((capability) => capability.name));
  const missing = [...requested].filter((capability) => !supported.has(capability));
  if (missing.length > 0) {
    throw new Error('Native AI task capability route ' + model.name + ' lacks capabilities: ' + missing.join(', '));
  }
  const external = provider.provision === false;
  const endpoint = new URL(external
    ? backend.endpoint
    : requiredEnv('ARCHIMANCY_AI_GATEWAY_MANAGED_URL'));
  if (external
    && endpoint.protocol !== 'https:'
    && endpoint.hostname !== 'localhost'
    && endpoint.hostname !== '127.0.0.1'
    && backend.allowInsecureHttp !== true) {
    throw new Error('External native AI task endpoints must use HTTPS outside loopback.');
  }
  const path = endpoint.pathname.replace(/\\/+$/u, '');
  if (!external && !path.endsWith('/v1')) endpoint.pathname = (path || '') + '/v1';
  endpoint.search = '';
  endpoint.hash = '';
  return {
    kind: 'openai-compatible',
    name: backend.name,
    baseUrl: endpoint.toString().replace(/\\/$/u, ''),
    ...(federated
      ? { credentialSource: ${federation ? `nativeAIFederatedCredentialSources.get(backend.name)
        ?? nativeAIFederatedCredentialSources.set(backend.name, createApplicationAIBackendCredentialSource(
          backend.credentials, { 'aws-sts': (settings) => awsStsIdentityTokenSource(settings) },
        )).get(backend.name)` : 'undefined'} }
      : external && backend.credentials ? { apiKey: requiredEnv('ARCHIMANCY_AI_GATEWAY_API_KEY') } : {}),
    allowInsecureHttp: !external || backend.allowInsecureHttp === true,
    model: external ? backend.model : model.name,
  };
}`;
}

function generatedWorkflowGateway(contract: WorkflowContract, qualification = false): string {
  if (contract.gatewayCallers.length === 0) return 'const gatewayServer = undefined;\nconst gatewayAdmissionCleanupTimer = undefined;';
  if (!contract.workflowGateway) throw new Error(`Workflow worker ${contract.worker.id} has admitted gateway callers without a WorkflowGateway provider binding.`);
  const isRivetWorkflowEngine = contract.provider.implementation === 'rivet-workflows';
  const local = contract.workflowGateway.kind === 'local';
  const allowedContracts = [...new Set(contract.gatewayCallers.flatMap((caller) => caller.contracts))].sort();
  const inputSchemas = Object.fromEntries([
    ...contract.tasks.map(({ task }) => [task.name, task.contract.input.jsonSchema]),
    ...contract.workflows.map(({ workflow }) => [workflow.name, workflow.contract.input.jsonSchema]),
  ].filter(([id]) => allowedContracts.includes(String(id))));
  const outputSchemas = Object.fromEntries([
    ...contract.tasks.map(({ task }) => [task.name, task.contract.output.jsonSchema]),
    ...contract.workflows.map(({ workflow }) => [workflow.name, workflow.contract.output.jsonSchema]),
  ].filter(([id]) => allowedContracts.includes(String(id))));
  const startOperations = Object.fromEntries([
    ...contract.tasks.map(({ task }) => ({ node: task, domain: 'tasks', action: 'run' })),
    ...contract.workflows.map(({ workflow }) => ({ node: workflow, domain: 'workflows', action: 'start' })),
  ].map(({ node, domain, action }) => [node.name, {
    id: `archimancy://${domain}/${node.name}/operations/${action}`,
    classification: node.authority?.classification ?? 'application-policy',
  }]));
  const callerContracts = new Map<string, {
    readonly operator: string;
    readonly contracts: Set<string>;
    readonly queryObservations: NonNullable<WorkflowContract['gatewayCallers'][number]['queryObservations']>[number][];
  }>();
  for (const caller of contract.gatewayCallers) {
    const namespace = caller.namespace.startsWith('${')
      ? '__ARCHIMANCY_RUNTIME_NAMESPACE__'
      : caller.namespace;
    const identity = `${namespace}/${caller.serviceAccount}`;
    const existing = callerContracts.get(identity);
    if (existing && existing.operator !== caller.operator) {
      throw new Error(
        `Workflow gateway service account ${identity} is assigned to both ${existing.operator} and ${caller.operator}.`,
      );
    }
    const contracts = existing?.contracts ?? new Set<string>();
    // Query grants never enter the ordinary dispatch/cancel set.
    if (!caller.queryObservations?.length) for (const declaredContract of caller.contracts) {
      contracts.add(declaredContract);
    }
    const queryObservations = [...(existing?.queryObservations ?? []), ...(caller.queryObservations ?? [])];
    callerContracts.set(identity, { operator: caller.operator, contracts, queryObservations });
  }
  const callerSpecifications = [...callerContracts.entries()]
    .map(([identity, caller]) => {
      const separator = identity.indexOf('/');
      return {
        namespace: identity.slice(0, separator),
        serviceAccount: identity.slice(separator + 1),
        operator: caller.operator,
        contracts: [...caller.contracts].sort(),
        queryObservations: caller.queryObservations,
      };
    })
    .sort((left, right) =>
      `${left.namespace}/${left.serviceAccount}`.localeCompare(
        `${right.namespace}/${right.serviceAccount}`,
      ));
  return `
const gatewayContracts = new Set(${JSON.stringify(allowedContracts)});
const gatewayInputSchemas = ${compressedGeneratedJson(inputSchemas)};
const gatewayOutputSchemas = ${compressedGeneratedJson(outputSchemas)};
const gatewayStartOperations = ${JSON.stringify(startOperations)};
async function authorizeGatewayWorkflowStart(contract, input, admission, idempotencyKey) {
  return authorizeGatewayWorkflowInputDigest(contract, applicationOperationInputDigest(input), admission, idempotencyKey);
}
async function authorizeGatewayWorkflowInputDigest(contract, inputDigest, admission, idempotencyKey) {
  const operation = gatewayStartOperations[contract];
  if (!operation) throw new Error('WORKFLOW_START_OPERATION_MISSING');
  // Internal workload admission remains distinct from explicit caller policy.
  if (operation.classification === 'application-policy') return true;
  if (!operationAuthority) throw new Error('WORKFLOW_START_AUTHORITY_UNAVAILABLE');
  const audience = admission.authorizationReceipt?.audience
    ?? (admission.principal.audience.length === 1 ? admission.principal.audience[0] : undefined);
  if (!audience) return false;
  const authorization = await operationAuthority.authorize({
    principal: admission.principal,
    operationId: operation.id,
    target: { kind: 'all' },
    audience,
    transport: 'workflow',
    inputDigest,
    trustedContextDigest: admission.trustedContext.digest,
    idempotencyKey,
  });
  return authorization.allowed;
}
const gatewayRuntimeNamespace = requiredEnv('ARCHIMANCY_WORKFLOW_NAMESPACE');
const gatewayCallerContracts = new Map(${JSON.stringify(callerSpecifications)}.map((caller) => [
  'system:serviceaccount:'
    + (caller.namespace === '__ARCHIMANCY_RUNTIME_NAMESPACE__' ? gatewayRuntimeNamespace : caller.namespace)
    + ':' + caller.serviceAccount,
  new Set(caller.contracts),
]));
const gatewayQueryObservationGrants = new Map(${JSON.stringify(callerSpecifications)}.filter(caller => caller.queryObservations.length).map(caller => [
  'system:serviceaccount:' + (caller.namespace === '__ARCHIMANCY_RUNTIME_NAMESPACE__' ? gatewayRuntimeNamespace : caller.namespace) + ':' + caller.serviceAccount,
  caller.queryObservations,
]));
const gatewayCallerOperators = new Map(${JSON.stringify(callerSpecifications)}.map((caller) => [
  'system:serviceaccount:'
    + (caller.namespace === '__ARCHIMANCY_RUNTIME_NAMESPACE__' ? gatewayRuntimeNamespace : caller.namespace)
    + ':' + caller.serviceAccount,
  caller.operator,
]));
${local ? `const gatewayCoordination = createArchimancyLocalCoordinationClient({ baseUrl: requiredEnv('ARCHIMANCY_LOCAL_RESOURCE_URL'), token: requiredEnv('ARCHIMANCY_LOCAL_RESOURCE_TOKEN') });
const authenticateLocalGatewayCaller = createArchimancyLocalWorkflowCallerAuthentication(JSON.parse(requiredEnv('ARCHIMANCY_LOCAL_WORKFLOW_CALLERS')), new Set(gatewayCallerContracts.keys()));
` : `const gatewayKubeConfig = new KubeConfig();
gatewayKubeConfig.loadFromCluster();
const gatewayAuthentication = gatewayKubeConfig.makeApiClient(AuthenticationV1Api);
const gatewayCoordination = gatewayKubeConfig.makeApiClient(CoordinationV1Api);
`}
const gatewayAdmissionOwner = requiredEnv('ARCHIMANCY_WORKFLOW_POD_NAME') + ':' + randomUUID();
const gatewayAdmissionInFlight = new Map();
const gatewayAdmissionPolicy = Object.freeze(${JSON.stringify(contract.gatewayAdmission)});
const gatewayTerminalRecovery = Object.freeze(${JSON.stringify(contract.terminalRecovery)});
let gatewayAdmissionCleanupCursor;
let gatewayAdmissionCleanupRunning = false;
const gatewayRuntime = ${isRivetWorkflowEngine
  ? '{ start: (contract, input, metadata) => requireRivetRuntime().start(contract, input, metadata), attach: (contract, runId, admittedAt) => requireRivetRuntime().attach(contract, runId, admittedAt) }'
  : qualification ? 'localDevRootDispatch.gateway' : 'createHatchetWorkflowRuntimeFromClient(hatchet)'};
const gatewayAdmission = createSignedEnvelopeCodec({
  purpose: 'archimancy.workflow-gateway-admission/v1',
  keys: staticSignedEnvelopeKeyProvider({
    current: {
      id: 'application-internal-operation',
      key: signedEnvelopeUtf8Key(
        requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET'),
      ),
    },
  }),
  validatePayload: value => validateApplicationAdmissionContextV1(value),
  observe: observeApplicationRuntimeIntegrityEnvelope,
  maximumEncodedBytes: 32_768,
  maximumLifetimeMs: 60_000,
});
const gatewayRunReference = createSignedEnvelopeCodec({
  purpose: 'archimancy.workflow-run-reference/v1alpha1',
  keys: staticSignedEnvelopeKeyProvider({
    current: {
      id: 'application-internal-operation',
      key: signedEnvelopeUtf8Key(
        requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET'),
      ),
    },
  }),
  validatePayload: value => {
    if (
      !value
      || typeof value !== 'object'
      || Array.isArray(value)
      || value.protocol !== 'archimancy.workflow-run-reference/v1alpha1'
      || typeof value.contract !== 'string'
      || typeof value.runId !== 'string'
      || typeof value.admittedAt !== 'string'
      || typeof value.caller !== 'string'
    ) throw new TypeError('invalid-reference');
    return Object.freeze({
      protocol: value.protocol,
      contract: value.contract,
      runId: value.runId,
      admittedAt: value.admittedAt,
      caller: value.caller,
      ...(typeof value.ownerDigest === 'string' ? { ownerDigest: value.ownerDigest } : {}),
      ...(typeof value.inputDigest === 'string' ? { inputDigest: value.inputDigest } : {}),
    });
  },
  observe: observeApplicationRuntimeIntegrityEnvelope,
  maximumEncodedBytes: 8_192,
});

function gatewayJson(response, status, value) {
  response.writeHead(status, { 'content-type': 'application/json', 'cache-control': 'no-store' });
  response.end(JSON.stringify(value));
}
async function gatewayBody(request) {
  const chunks = [];
  let size = 0;
  for await (const chunk of request) {
    size += chunk.length;
    if (size > 1_048_576) throw new Error('request-too-large');
    chunks.push(chunk);
  }
  const value = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid-request');
  return value;
}
async function authenticateGatewayRequest(request) {
  const authorization = request.headers.authorization;
  if (typeof authorization !== 'string' || !authorization.startsWith('Bearer ')) throw new Error('unauthorized');
  const token = authorization.slice('Bearer '.length).trim();
  if (!token) throw new Error('unauthorized');
  ${local ? 'return authenticateLocalGatewayCaller(token);' : `  const review = await gatewayAuthentication.createTokenReview({
    body: {
      apiVersion: 'authentication.k8s.io/v1',
      kind: 'TokenReview',
      spec: {
        token,
        audiences: ['https://kubernetes.default.svc'],
      },
    },
  });
  const username = review.status?.authenticated === true ? review.status.user?.username : undefined;
  if (typeof username !== 'string' || !gatewayCallerContracts.has(username)) throw new Error('unauthorized');
  return username;`}
}
function sealGatewayReference(value) {
  return gatewayRunReference.sign({
    protocol: 'archimancy.workflow-run-reference/v1alpha1',
    ...value,
  });
}
async function openGatewayReference(reference, expectedContract, expectedCaller) {
  const value = (await gatewayRunReference.verify(reference)).payload;
  if (
    value?.protocol !== 'archimancy.workflow-run-reference/v1alpha1'
    || value.contract !== expectedContract
    || typeof value.runId !== 'string'
    || typeof value.admittedAt !== 'string'
    || (expectedCaller !== undefined && value.caller !== expectedCaller)
  ) throw new Error('invalid-reference');
  return value;
}
function gatewayKubernetesStatus(error) {
  for (const candidate of [
    error?.code,
    error?.statusCode,
    error?.response?.statusCode,
    error?.response?.status,
    error?.body?.code,
  ]) if (typeof candidate === 'number') return candidate;
  return undefined;
}
function gatewayAdmissionOwnerDigest(admission) {
  return 'sha256:' + createHash('sha256').update(canonicalJsonV1String({
    protocol: 'archimancy.workflow-reference-owner/v1',
    identity: admission.principal.identity,
    trustedContextDigest: admission.trustedContext.digest,
  })).digest('hex');
}
async function authorizeGatewayWorkflowReference(contract, reference, admission) {
  if (
    !reference.ownerDigest || !reference.inputDigest
    || reference.ownerDigest !== gatewayAdmissionOwnerDigest(admission)
  ) return false;
  return authorizeGatewayWorkflowInputDigest(contract, reference.inputDigest, admission, 'observe:' + reference.runId);
}
function gatewayAdmissionIntent(input, admission) {
  // Admission is verified before this boundary. Bind stable identity and trusted
  // scope, not ephemeral session/role revisions; current authority is checked anew.
  return 'sha256:' + createHash('sha256').update(canonicalJsonV1String({
    protocol: 'archimancy.workflow-admission-intent/v1',
    identity: admission.principal.identity,
    trustedContextDigest: admission.trustedContext.digest,
    input,
  })).digest('hex');
}
function assertGatewayAdmissionIntent(lease, intent) {
  const retained = gatewayLeaseAnnotations(lease)['archimancy.com/admission-intent'];
  if (!retained) throw new Error('WORKFLOW_ADMISSION_INTENT_UNBOUND');
  if (retained !== intent) throw new Error('WORKFLOW_ADMISSION_INTENT_CONFLICT');
}
function gatewayAdmissionIdentity(caller, contract, idempotencyKey) {
  const digest = createHash('sha256')
    .update(canonicalJsonV1String({ caller, contract, idempotencyKey }))
    .digest('hex');
  return Object.freeze({
    id: 'sha256:' + digest,
    leaseName: 'workflow-admission-' + digest.slice(0, 40),
  });
}
function gatewayLeaseAnnotations(lease) {
  const annotations = lease?.metadata?.annotations;
  return annotations && typeof annotations === 'object' ? annotations : {};
}
async function readGatewayAdmissionLease(name) {
  try {
    return await gatewayCoordination.readNamespacedLease({
      name,
      namespace: gatewayRuntimeNamespace,
    });
  } catch (error) {
    if (gatewayKubernetesStatus(error) === 404) return undefined;
    throw error;
  }
}
async function findGatewayProviderRun(contract, admissionId, since) {
  ${isRivetWorkflowEngine
    ? 'return requireRivetRuntime().findRunByAdmissionId(contract, admissionId);'
    : `const result = await hatchet.runs.list({
    workflowNames: [contract],
    additionalMetadata: { 'archimancy.admission-id': admissionId },
    since,
    onlyTasks: false,
    limit: 10,
  });
  const runIds = [...new Set((result.rows ?? [])
    .map(row => row.workflowRunExternalId)
    .filter(value => typeof value === 'string' && value.length > 0))];
  if (runIds.length > 1) throw new Error('WORKFLOW_ADMISSION_AMBIGUOUS');
  return runIds[0];`}
}
async function persistGatewayAdmission(lease, admissionId, contract, runId, admittedAt, intent) {
  let current = lease;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    assertGatewayAdmissionIntent(current, intent);
    const annotations = gatewayLeaseAnnotations(current);
    if (annotations['archimancy.com/provider-run-id']) {
      if (annotations['archimancy.com/provider-run-id'] !== runId) {
        throw new Error('WORKFLOW_ADMISSION_AMBIGUOUS');
      }
      return Object.freeze({ id: runId, admittedAt: annotations['archimancy.com/admitted-at'] ?? admittedAt });
    }
    try {
      const updated = await gatewayCoordination.replaceNamespacedLease({
        name: current.metadata.name,
        namespace: gatewayRuntimeNamespace,
        body: {
          ...current,
          metadata: {
            ...current.metadata,
            annotations: {
              ...annotations,
              'archimancy.com/admission-id': admissionId,
              'archimancy.com/workflow-contract': contract,
              'archimancy.com/provider-run-id': runId,
              'archimancy.com/admitted-at': admittedAt,
              'archimancy.com/admission-state': 'admitted',
            },
          },
          spec: {
            ...(current.spec ?? {}),
            holderIdentity: gatewayAdmissionOwner,
            renewTime: new ${local ? 'Date' : 'V1MicroTime'}(),
          },
        },
      });
      return Object.freeze({
        id: runId,
        admittedAt: gatewayLeaseAnnotations(updated)['archimancy.com/admitted-at'] ?? admittedAt,
      });
    } catch (error) {
      if (gatewayKubernetesStatus(error) !== 409) throw error;
      current = await readGatewayAdmissionLease(current.metadata.name);
      if (!current) throw new Error('WORKFLOW_ADMISSION_STATE_LOST');
    }
  }
  throw new Error('WORKFLOW_ADMISSION_STATE_CONFLICT');
}
function gatewayRecoveryAdmissionIdentity(admissionId, attempt) {
  return 'sha256:' + createHash('sha256').update(canonicalJsonV1String({
    protocol: 'archimancy.workflow-recovery-attempt/v1', admissionId, attempt,
  })).digest('hex');
}
function gatewayRecoveryCandidateRequest(value) {
  if (
    !value || typeof value !== 'object' || Array.isArray(value)
    || value.expectedAttempt !== 1
    || typeof value.recoveryRequestId !== 'string'
    || !value.recoveryRequestId.trim() || value.recoveryRequestId.length > 256
  ) throw new Error('WORKFLOW_RECOVERY_REQUEST_INVALID');
  return Object.freeze({ expectedAttempt: value.expectedAttempt, recoveryRequestId: value.recoveryRequestId.trim() });
}
function gatewayRecoveryRequest(value) {
  if (
    !value || typeof value !== 'object' || Array.isArray(value)
    || typeof value.expectedRun !== 'string' || !value.expectedRun
    || value.expectedAttempt !== 1
    || typeof value.recoveryRequestId !== 'string'
    || !value.recoveryRequestId.trim() || value.recoveryRequestId.length > 256
  ) throw new Error('WORKFLOW_RECOVERY_REQUEST_INVALID');
  return Object.freeze({
    expectedRun: value.expectedRun,
    expectedAttempt: value.expectedAttempt,
    recoveryRequestId: value.recoveryRequestId.trim(),
  });
}
async function observeGatewayRecoveryTerminal(contract, runId, admittedAt) {
  let observation;
  try {
    observation = ${isRivetWorkflowEngine
      ? 'await requireRivetRuntime().observeRun(contract, runId, admittedAt)'
      : 'await observeHatchetWorkflowRun(hatchet, runId, admittedAt, { requireCompletedResult: false })'};
  } catch (cause) {
    if (cause instanceof ApplicationWorkflowObservationError && cause.failure === 'providerUnavailable') {
      throw new Error('WORKFLOW_RECOVERY_PROVIDER_UNOBSERVABLE');
    }
    throw cause;
  }
  if (!['Failed', 'TimedOut'].includes(observation.phase)) {
    throw new Error('WORKFLOW_RECOVERY_RUN_NOT_ELIGIBLE');
  }
  return observation.phase;
}
async function persistGatewayRecoveryRun(lease, runId, admittedAt, intent, recoveryRequestId) {
  let current = lease;
  for (let conflict = 0; conflict < 5; conflict += 1) {
    assertGatewayAdmissionIntent(current, intent);
    const annotations = gatewayLeaseAnnotations(current);
    if (annotations['archimancy.com/recovery-request-id'] !== recoveryRequestId) {
      throw new Error('WORKFLOW_RECOVERY_REQUEST_CONFLICT');
    }
    const retained = annotations['archimancy.com/recovery-provider-run-id'];
    if (retained) {
      if (retained !== runId) throw new Error('WORKFLOW_RECOVERY_PROVIDER_AMBIGUOUS');
      return Object.freeze({ id: retained, admittedAt: annotations['archimancy.com/recovery-admitted-at'] ?? admittedAt, attempt: 2 });
    }
    try {
      const updated = await gatewayCoordination.replaceNamespacedLease({
        name: current.metadata.name,
        namespace: gatewayRuntimeNamespace,
        body: {
          ...current,
          metadata: { ...current.metadata, annotations: {
            ...annotations,
            'archimancy.com/recovery-provider-run-id': runId,
            'archimancy.com/recovery-admitted-at': admittedAt,
            'archimancy.com/recovery-state': 'admitted',
          } },
          spec: { ...(current.spec ?? {}), holderIdentity: gatewayAdmissionOwner, renewTime: new ${local ? 'Date' : 'V1MicroTime'}() },
        },
      });
      return Object.freeze({ id: runId, admittedAt: gatewayLeaseAnnotations(updated)['archimancy.com/recovery-admitted-at'] ?? admittedAt, attempt: 2 });
    } catch (error) {
      if (gatewayKubernetesStatus(error) !== 409) throw error;
      current = await readGatewayAdmissionLease(current.metadata.name);
      if (!current) throw new Error('WORKFLOW_ADMISSION_STATE_LOST');
    }
  }
  throw new Error('WORKFLOW_RECOVERY_STATE_CONFLICT');
}
async function recoverGatewayAdmission(caller, contract, idempotencyKey, intent, request, start) {
  const policy = gatewayTerminalRecovery[contract];
  if (!policy || policy.mode !== 'explicit' || policy.replaySafeEffects !== true || policy.maxTotalAttempts !== 2) {
    throw new Error('WORKFLOW_RECOVERY_NOT_ENABLED');
  }
  const identity = gatewayAdmissionIdentity(caller, contract, idempotencyKey);
  let lease = await readGatewayAdmissionLease(identity.leaseName);
  if (!lease) throw new Error('WORKFLOW_RECOVERY_ORIGINAL_MISSING');
  let annotations = gatewayLeaseAnnotations(lease);
  if (annotations['archimancy.com/admission-id'] !== identity.id || annotations['archimancy.com/workflow-contract'] !== contract) {
    throw new Error('WORKFLOW_ADMISSION_IDENTITY_CONFLICT');
  }
  assertGatewayAdmissionIntent(lease, intent);
  const originalRunId = annotations['archimancy.com/provider-run-id'];
  const originalAdmittedAt = annotations['archimancy.com/admitted-at'];
  if (!originalRunId || !originalAdmittedAt || request.expectedRunId !== originalRunId || request.expectedAttempt !== 1) {
    throw new Error('WORKFLOW_RECOVERY_EXPECTED_RUN_CONFLICT');
  }
  const retainedRequestId = annotations['archimancy.com/recovery-request-id'];
  if (retainedRequestId) {
    if (retainedRequestId !== request.recoveryRequestId) throw new Error('WORKFLOW_RECOVERY_ATTEMPTS_EXHAUSTED');
    const retainedRunId = annotations['archimancy.com/recovery-provider-run-id'];
    if (retainedRunId) return Object.freeze({ id: retainedRunId, admittedAt: annotations['archimancy.com/recovery-admitted-at'], attempt: 2 });
    const recoveryAdmissionId = annotations['archimancy.com/recovery-admission-id'];
    if (!recoveryAdmissionId) throw new Error('WORKFLOW_RECOVERY_STATE_INVALID');
    const recoveryReservedAt = annotations['archimancy.com/recovery-reserved-at'];
    if (!recoveryReservedAt || Number.isNaN(Date.parse(recoveryReservedAt))) throw new Error('WORKFLOW_RECOVERY_STATE_INVALID');
    const recovered = await findGatewayProviderRun(contract, recoveryAdmissionId, new Date(recoveryReservedAt));
    if (!recovered) throw new Error('WORKFLOW_RECOVERY_PROVIDER_OUTCOME_UNKNOWN');
    return persistGatewayRecoveryRun(lease, recovered, new Date().toISOString(), intent, request.recoveryRequestId);
  }
  const terminalPhase = await observeGatewayRecoveryTerminal(contract, originalRunId, originalAdmittedAt);
  const recoveryAdmissionId = gatewayRecoveryAdmissionIdentity(identity.id, 2);
  const recoveryReservedAt = new Date().toISOString();
  try {
    lease = await gatewayCoordination.replaceNamespacedLease({
      name: identity.leaseName,
      namespace: gatewayRuntimeNamespace,
      body: {
        ...lease,
        metadata: { ...lease.metadata, annotations: {
          ...annotations,
          'archimancy.com/original-provider-run-id': originalRunId,
          'archimancy.com/original-terminal-phase': terminalPhase,
          'archimancy.com/current-attempt': '2',
          'archimancy.com/recovery-request-id': request.recoveryRequestId,
          'archimancy.com/recovery-admission-id': recoveryAdmissionId,
          'archimancy.com/recovery-reserved-at': recoveryReservedAt,
          'archimancy.com/recovery-state': 'starting',
        } },
        spec: { ...(lease.spec ?? {}), holderIdentity: gatewayAdmissionOwner, renewTime: new ${local ? 'Date' : 'V1MicroTime'}() },
      },
    });
  } catch (error) {
    if (gatewayKubernetesStatus(error) !== 409) throw error;
    const current = await readGatewayAdmissionLease(identity.leaseName);
    if (!current) throw new Error('WORKFLOW_ADMISSION_STATE_LOST');
    annotations = gatewayLeaseAnnotations(current);
    if (annotations['archimancy.com/recovery-request-id'] !== request.recoveryRequestId) {
      throw new Error('WORKFLOW_RECOVERY_STATE_CONFLICT');
    }
    lease = current;
    const retainedRunId = annotations['archimancy.com/recovery-provider-run-id'];
    if (retainedRunId) return Object.freeze({ id: retainedRunId, admittedAt: annotations['archimancy.com/recovery-admitted-at'], attempt: 2 });
    throw new Error('WORKFLOW_RECOVERY_PROVIDER_OUTCOME_UNKNOWN');
  }
  let run;
  try {
    run = await start(recoveryAdmissionId);
  } catch (cause) {
    throw workflowGatewayStageError('WORKFLOW_RECOVERY_PROVIDER_START_UNKNOWN', cause);
  }
  return persistGatewayRecoveryRun(lease, run.id, new Date().toISOString(), intent, request.recoveryRequestId);
}
async function lookupGatewayAdmission(caller, contract, idempotencyKey, intent) {
  const identity = gatewayAdmissionIdentity(caller, contract, idempotencyKey);
  const lease = await readGatewayAdmissionLease(identity.leaseName);
  // Absence is not proof of non-admission: retention and unknown dispatch are
  // separate facts. Lookup must never create a lease or trigger provider work.
  if (!lease) return Object.freeze({ state: 'unobserved' });
  const annotations = gatewayLeaseAnnotations(lease);
  if (
    annotations['archimancy.com/admission-id'] !== identity.id
    || annotations['archimancy.com/workflow-contract'] !== contract
  ) throw new Error('WORKFLOW_ADMISSION_IDENTITY_CONFLICT');
  assertGatewayAdmissionIntent(lease, intent);
  const runId = annotations['archimancy.com/provider-run-id'];
  const admittedAt = annotations['archimancy.com/admitted-at'];
  if (!runId || !admittedAt) return Object.freeze({ state: 'unresolved' });
  return Object.freeze({ state: 'admitted', id: runId, admittedAt });
}
async function createGatewayAdmissionLease(identity, contract, intent) {
  const now = new ${local ? 'Date' : 'V1MicroTime'}();
  try {
    const lease = await gatewayCoordination.createNamespacedLease({
      namespace: gatewayRuntimeNamespace,
      body: {
        apiVersion: 'coordination.k8s.io/v1',
        kind: 'Lease',
        metadata: {
          name: identity.leaseName,
          namespace: gatewayRuntimeNamespace,
          labels: {
            'app.kubernetes.io/managed-by': 'archimancy',
            'archimancy.com/workflow-admission': 'true',
          },
          annotations: {
            'archimancy.com/admission-id': identity.id,
            'archimancy.com/workflow-contract': contract,
            'archimancy.com/admission-state': 'starting',
            'archimancy.com/admission-intent': intent,
          },
        },
        spec: {
          holderIdentity: gatewayAdmissionOwner,
          leaseDurationSeconds: 30,
          acquireTime: now,
          renewTime: now,
        },
      },
    });
    return Object.freeze({ lease, created: true });
  } catch (error) {
    if (gatewayKubernetesStatus(error) !== 409) throw error;
    const lease = await readGatewayAdmissionLease(identity.leaseName);
    if (!lease) throw new Error('WORKFLOW_ADMISSION_STATE_LOST');
    return Object.freeze({ lease, created: false });
  }
}
async function compactGatewayAdmissionRecords() {
  if (gatewayAdmissionCleanupRunning) return;
  ${isRivetWorkflowEngine ? 'if (!rivetRuntime) return;' : ''}
  gatewayAdmissionCleanupRunning = true;
  try {
    const result = await ${isRivetWorkflowEngine ? 'compactRivetWorkflowAdmissionPage' : 'compactHatchetWorkflowAdmissionPage'}({
      nowMs: Date.now(),
      replayWindowSeconds: gatewayAdmissionPolicy.replayWindowSeconds,
      cleanupBatchSize: gatewayAdmissionPolicy.cleanupBatchSize,
      ...(gatewayAdmissionCleanupCursor ? { cursor: gatewayAdmissionCleanupCursor } : {}),
      listPage: async ({ cursor, limit }) => {
        try {
          const page = await gatewayCoordination.listNamespacedLease({
            namespace: gatewayRuntimeNamespace,
            labelSelector: 'archimancy.com/workflow-admission=true',
            limit,
            ...(cursor ? { _continue: cursor } : {}),
          });
          return {
            items: (page.items ?? []).flatMap(item => {
              const annotations = gatewayLeaseAnnotations(item);
              if (annotations['archimancy.com/recovery-request-id'] && !annotations['archimancy.com/recovery-provider-run-id']) return [];
              if (!annotations['archimancy.com/recovery-provider-run-id']) return [item];
              // The compactor must observe the current successor, while the
              // retained original annotation remains authoritative for
              // ordinary replay and historical lookup.
              return [{ ...item, metadata: { ...item.metadata, annotations: {
                ...annotations,
                'archimancy.com/provider-run-id': annotations['archimancy.com/recovery-provider-run-id'],
                'archimancy.com/admitted-at': annotations['archimancy.com/recovery-admitted-at'],
              } } }];
            }),
            ...(page.metadata?._continue ? { nextCursor: page.metadata._continue } : {}),
          };
        } catch (error) {
          if (gatewayKubernetesStatus(error) === 410) return { items: [] };
          throw error;
        }
      },
      runState: ${isRivetWorkflowEngine ? `async (providerRunId, contract) => {
        try {
          const observation = await requireRivetRuntime().observeRun(contract, providerRunId, new Date(0).toISOString());
          return ['Succeeded', 'Cancelled', 'Failed', 'TimedOut'].includes(observation.phase)
            ? 'terminal'
            : 'active';
        } catch (error) {
          if (gatewayKubernetesStatus(error) === 404) return 'missing';
          const chain = [error, error && typeof error === 'object' ? error.cause : undefined];
          for (const candidate of chain) {
            if (!candidate || typeof candidate !== 'object') continue;
            const code = Reflect.get(candidate, 'code');
            const status = Reflect.get(candidate, 'statusCode') ?? Reflect.get(candidate, 'status');
            const message = typeof candidate.message === 'string' ? candidate.message : '';
            if (
              code === 'not_found'
              || status === 404
              || /actor does not exist|was destroyed|not_found/iu.test(message)
            ) {
              return 'missing';
            }
          }
          throw error;
        }
      }` : `async providerRunId => {
        try {
          return ['COMPLETED', 'CANCELLED', 'FAILED', 'TIMED_OUT', 'TIMEDOUT'].includes(String(await hatchet.runs.get_status(providerRunId)))
            ? 'terminal'
            : 'active';
        } catch (error) {
          if (gatewayKubernetesStatus(error) === 404) return 'missing';
          throw error;
        }
      }`},
      deleteLease: async ({ name, uid, resourceVersion }) => {
        try {
          await gatewayCoordination.deleteNamespacedLease({
            name,
            namespace: gatewayRuntimeNamespace,
            body: {
              apiVersion: 'v1',
              kind: 'DeleteOptions',
              preconditions: { uid, resourceVersion },
            },
          });
          return 'deleted';
        } catch (error) {
          const status = gatewayKubernetesStatus(error);
          if (status === 404) return 'absent';
          if (status === 409) return 'conflict';
          throw error;
        }
      },
    });
    gatewayAdmissionCleanupCursor = result.nextCursor;
  } finally {
    gatewayAdmissionCleanupRunning = false;
  }
}
async function convergeGatewayAdmission(caller, contract, idempotencyKey, intent, start) {
  const identity = gatewayAdmissionIdentity(caller, contract, idempotencyKey);
  const existing = gatewayAdmissionInFlight.get(identity.id);
  if (existing) {
    if (existing.intent !== intent) throw new Error('WORKFLOW_ADMISSION_INTENT_CONFLICT');
    return existing.pending;
  }
  const pending = (async () => {
    let leaseState;
    try {
      leaseState = await createGatewayAdmissionLease(identity, contract, intent);
    } catch (cause) {
      throw workflowGatewayStageError('WORKFLOW_ADMISSION_LEASE_CREATE_FAILED', cause);
    }
    let { lease, created } = leaseState;
    const annotations = gatewayLeaseAnnotations(lease);
    if (
      annotations['archimancy.com/admission-id'] !== identity.id
      || annotations['archimancy.com/workflow-contract'] !== contract
    ) throw new Error('WORKFLOW_ADMISSION_IDENTITY_CONFLICT');
    assertGatewayAdmissionIntent(lease, intent);
    const priorRunId = annotations['archimancy.com/provider-run-id'];
    if (priorRunId) return Object.freeze({
      id: priorRunId,
      admittedAt: annotations['archimancy.com/admitted-at'] ?? lease.metadata.creationTimestamp?.toISOString?.() ?? new Date().toISOString(),
    });
    if (!created && lease.spec?.holderIdentity !== gatewayAdmissionOwner) {
      const startedAt = Date.now();
      while (Date.now() - startedAt < 30_000) {
        const recovered = await findGatewayProviderRun(
          contract,
          identity.id,
          new Date(Date.now() - 24 * 60 * 60 * 1_000),
        );
        if (recovered) return persistGatewayAdmission(lease, identity.id, contract, recovered, new Date().toISOString(), intent);
        await new Promise(resolve => setTimeout(resolve, 250));
        const refreshed = await readGatewayAdmissionLease(identity.leaseName);
        if (!refreshed) throw new Error('WORKFLOW_ADMISSION_STATE_LOST');
        assertGatewayAdmissionIntent(refreshed, intent);
        lease = refreshed;
        const refreshedAnnotations = gatewayLeaseAnnotations(lease);
        if (refreshedAnnotations['archimancy.com/provider-run-id']) return Object.freeze({
          id: refreshedAnnotations['archimancy.com/provider-run-id'],
          admittedAt: refreshedAnnotations['archimancy.com/admitted-at'] ?? new Date().toISOString(),
        });
      }
      const renewTime = Date.parse(String(lease.spec?.renewTime ?? lease.spec?.acquireTime ?? ''));
      if (Number.isFinite(renewTime) && Date.now() - renewTime < 30_000) {
        throw new Error('WORKFLOW_ADMISSION_IN_PROGRESS');
      }
      try {
        lease = await gatewayCoordination.replaceNamespacedLease({
          name: identity.leaseName,
          namespace: gatewayRuntimeNamespace,
          body: {
            ...lease,
            spec: {
              ...(lease.spec ?? {}),
              holderIdentity: gatewayAdmissionOwner,
              leaseDurationSeconds: 30,
              acquireTime: new ${local ? 'Date' : 'V1MicroTime'}(),
              renewTime: new ${local ? 'Date' : 'V1MicroTime'}(),
            },
          },
        });
      } catch (error) {
        if (gatewayKubernetesStatus(error) === 409) throw new Error('WORKFLOW_ADMISSION_IN_PROGRESS');
        throw error;
      }
    }
    let run;
    try {
      run = await start(identity.id);
    } catch (cause) {
      throw workflowGatewayStageError('WORKFLOW_ADMISSION_PROVIDER_START_FAILED', cause);
    }
    const admittedAt = new Date().toISOString();
    return persistGatewayAdmission(lease, identity.id, contract, run.id, admittedAt, intent);
  })();
  const inFlight = Object.freeze({ intent, pending });
  gatewayAdmissionInFlight.set(identity.id, inFlight);
  try {
    return await pending;
  } finally {
    if (gatewayAdmissionInFlight.get(identity.id) === inFlight) gatewayAdmissionInFlight.delete(identity.id);
  }
}
function controllerGatewayAdmission(value, caller, contract) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('invalid-controller-source');
  if (value.protocol !== 'archimancy.kubernetes-reconcile/v1alpha1') throw new Error('invalid-controller-source');
  if (typeof value.reconcileId !== 'string' || !value.reconcileId.trim()) throw new Error('invalid-controller-source');
  if (!['reconcile', 'created', 'updated', 'deleted', 'finalize', 'statusChanged'].includes(value.event)) throw new Error('invalid-controller-source');
  const resource = value.resource;
  if (
    !resource
    || typeof resource !== 'object'
    || Array.isArray(resource)
    || typeof resource.apiVersion !== 'string'
    || !resource.apiVersion.trim()
    || typeof resource.kind !== 'string'
    || !resource.kind.trim()
    || typeof resource.name !== 'string'
    || !resource.name.trim()
    || (resource.namespace !== undefined && typeof resource.namespace !== 'string')
    || (resource.uid !== undefined && typeof resource.uid !== 'string')
    || (resource.generation !== undefined && (!Number.isSafeInteger(resource.generation) || resource.generation < 0))
  ) throw new Error('invalid-controller-source');
  const expectedOperator = gatewayCallerOperators.get(caller);
  const identityEnvelope = value.identityEnvelope;
  if (
    !expectedOperator
    || value.operatorName !== expectedOperator
    || !identityEnvelope
    || typeof identityEnvelope !== 'object'
    || Array.isArray(identityEnvelope)
    || identityEnvelope.apiVersion !== 'archimancy.guestHostIdentity/v1alpha1'
    || typeof identityEnvelope.application !== 'string'
    || !identityEnvelope.application.startsWith('archimancy://')
    || typeof identityEnvelope.operation !== 'string'
    || !identityEnvelope.operation.startsWith('archimancy://')
    || typeof identityEnvelope.execution !== 'string'
    || !identityEnvelope.execution.startsWith('archimancy://')
    || identityEnvelope.attempt !== value.reconcileId
  ) {
    throw new Error('invalid-controller-source');
  }
  const reconcileAttempt = identityEnvelope.telemetry?.identity?.attempt;
  if (reconcileAttempt !== undefined && (!Number.isSafeInteger(reconcileAttempt) || reconcileAttempt < 1)) {
    throw new Error('invalid-controller-source');
  }
  const serviceAccount = caller.slice('system:serviceaccount:'.length);
  const workloadIdentity = Object.freeze({
    id: 'identity:kubernetes:serviceaccount:' + serviceAccount,
    kind: 'workload',
    issuer: 'kubernetes://cluster',
    subject: serviceAccount,
  });
  const trustedValues = Object.freeze({
    resource: Object.freeze({
      apiVersion: resource.apiVersion,
      kind: resource.kind,
      name: resource.name,
      ...(resource.namespace ? { namespace: resource.namespace } : {}),
      ...(resource.uid ? { uid: resource.uid } : {}),
      ...(resource.generation !== undefined ? { generation: resource.generation } : {}),
      event: value.event,
      operation: identityEnvelope.operation,
      execution: identityEnvelope.execution,
    }),
  });
  const trustedContextDigest = nodeKeyedDigestHex({
    key: requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET'),
    purpose: 'archimancy.kubernetes-reconcile-trusted-context/v1',
    value: canonicalJsonV1String(trustedValues),
  });
  const deadline = new Date(Date.now() + 60_000).toISOString();
  const cancellationRevision = 'active:' + value.reconcileId;
  const principal = createApplicationExecutionPrincipalV1({
    application: ${JSON.stringify(contract.graphName)},
    executionKind: 'reconcile',
    executionId: value.reconcileId,
    attempt: reconcileAttempt ?? 1,
    workloadIdentity,
    envelopes: [],
    trustedContextDigest,
    audience: [${JSON.stringify(contract.worker.id)}],
    catalogRevision: ${JSON.stringify(contract.operationCatalog?.revision ?? `catalog:${contract.graphName}:none`)},
    authorityRevision: ${JSON.stringify(contract.authorityManifest?.revision ?? contract.operationCatalog?.revision ?? `authority:${contract.graphName}:none`)},
    deadline,
    cancellationRevision,
    authenticationMethod: 'kubernetes-service-account-token-review',
  });
  const base = createApplicationAdmissionContextV1({
    admission: { principal, trustedContext: trustedValues },
    operation: {
      id: 'archimancy://workflows/' + contract + '/operations/start',
      transport: 'control-plane',
    },
    correlationId: value.reconcileId,
  });
  const traced = typeof identityEnvelope.telemetry?.traceparent === 'string'
    ? withApplicationAdmissionTraceV1(base, {
        traceparent: identityEnvelope.telemetry.traceparent,
        ...(typeof identityEnvelope.telemetry.tracestate === 'string'
          ? { tracestate: identityEnvelope.telemetry.tracestate }
          : {}),
      })
    : base;
  return validateApplicationAdmissionContextV1WithoutReceipt(
    withApplicationAdmissionExecutionV1(traced, {
      causationId: identityEnvelope.attempt,
      deadline,
      cancellation: { revision: cancellationRevision },
      delivery: {
        id: value.reconcileId,
        source: 'kubernetes-controller:' + expectedOperator,
      },
    }),
  );
}
async function handleGatewayRequest(request, response) {
  try {
    if (!ready || stopping) return gatewayJson(response, 503, { error: 'workflow-gateway-unavailable' });
    const gatewayCaller = await authenticateGatewayRequest(request);
    const url = new URL(request.url ?? '/', 'http://workflow-gateway.invalid');
    if (request.method === 'GET' && url.pathname === '/readyz') {
      return gatewayJson(response, 200, { ready: true });
    }
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    if (parts[0] !== 'v1' || parts[1] !== 'workflows' || parts[3] !== 'runs') {
      return gatewayJson(response, 404, { error: 'not-found' });
    }
    const contract = parts[2];
    const queryRead = request.method === 'GET' && parts.length === 5
      && gatewayQueryObservationGrants.get(gatewayCaller)?.some(grant => grant.contract === contract);
    if (!contract || !gatewayContracts.has(contract)
      || (!gatewayCallerContracts.get(gatewayCaller)?.has(contract) && !queryRead)) {
      return gatewayJson(response, 403, { error: 'contract-not-authorized' });
    }
    const readResult = request.method === 'POST' && parts.length === 5 && parts[4] === 'result-lookup';
    const lookup = readResult || (request.method === 'POST' && parts.length === 5 && parts[4] === 'lookup');
    const recoveryCandidate = request.method === 'POST' && parts.length === 5 && parts[4] === 'recovery-candidate';
    const recover = request.method === 'POST' && parts.length === 5 && parts[4] === 'recover';
    if (request.method === 'POST' && (parts.length === 4 || lookup || recoveryCandidate || recover)) {
      const idempotencyKey = request.headers['idempotency-key'];
      if (typeof idempotencyKey !== 'string' || !idempotencyKey.trim()) {
        return gatewayJson(response, 400, { error: 'idempotency-key-required' });
      }
      const body = await gatewayBody(request);
      const input = body.input;
      if (!input || typeof input !== 'object' || Array.isArray(input)) return gatewayJson(response, 400, { error: 'invalid-input' });
      const validInput = validate(gatewayInputSchemas[contract], input, contract + '.input');
      const requestedMetadata = body.metadata && typeof body.metadata === 'object' && !Array.isArray(body.metadata)
        ? body.metadata
        : {};
      let sourceAdmission;
      if (typeof body.admission === 'string') {
        try {
          sourceAdmission = (await gatewayAdmission.verify(body.admission)).payload;
        } catch {
          return gatewayJson(response, 403, { error: 'admission-invalid' });
        }
        if (
          sourceAdmission.operation.transport !== 'http'
          && sourceAdmission.operation.transport !== 'webhook'
          && sourceAdmission.operation.transport !== 'schedule'
          && sourceAdmission.operation.transport !== 'actor'
          && sourceAdmission.operation.transport !== 'control-plane'
          && sourceAdmission.operation.transport !== 'direct'
        ) {
          return gatewayJson(response, 403, { error: 'admission-transport-invalid' });
        }
      } else if (body.source !== undefined) {
        try {
          sourceAdmission = controllerGatewayAdmission(body.source, gatewayCaller, contract);
        } catch (cause) {
          throw workflowGatewayStageError('WORKFLOW_CONTROLLER_ADMISSION_INVALID', cause);
        }
      } else {
        return gatewayJson(response, 400, { error: 'admission-required' });
      }
      if (!await authorizeGatewayWorkflowStart(contract, validInput, sourceAdmission, idempotencyKey)) {
        return gatewayJson(response, 403, { error: 'workflow-start-not-authorized' });
      }
      const admissionIntent = gatewayAdmissionIntent(validInput, sourceAdmission);
      if (recoveryCandidate) {
        if (!gatewayTerminalRecovery[contract]) return gatewayJson(response, 409, { error: 'workflow-recovery-not-enabled' });
        const recovery = gatewayRecoveryCandidateRequest(body.recovery);
        const retained = await lookupGatewayAdmission(gatewayCaller, contract, idempotencyKey, admissionIntent);
        if (retained.state !== 'admitted') return gatewayJson(response, 409, { error: 'workflow-recovery-original-not-admitted' });
        const identity = gatewayAdmissionIdentity(gatewayCaller, contract, idempotencyKey);
        const lease = await readGatewayAdmissionLease(identity.leaseName);
        if (!lease) return gatewayJson(response, 409, { error: 'workflow-recovery-original-not-admitted' });
        const annotations = gatewayLeaseAnnotations(lease);
        if (annotations['archimancy.com/admission-id'] !== identity.id || annotations['archimancy.com/workflow-contract'] !== contract) {
          throw new Error('WORKFLOW_ADMISSION_IDENTITY_CONFLICT');
        }
        assertGatewayAdmissionIntent(lease, admissionIntent);
        const retainedRecoveryRequest = annotations['archimancy.com/recovery-request-id'];
        if (retainedRecoveryRequest && retainedRecoveryRequest !== recovery.recoveryRequestId) {
          return gatewayJson(response, 409, { error: 'workflow-recovery-attempts-exhausted' });
        }
        const retainedRecoveryRun = annotations['archimancy.com/recovery-provider-run-id'];
        const expectedRun = await sealGatewayReference({
          contract, runId: retained.id, admittedAt: retained.admittedAt, caller: gatewayCaller,
          ownerDigest: gatewayAdmissionOwnerDigest(sourceAdmission),
          inputDigest: applicationOperationInputDigest(validInput),
        });
        if (retainedRecoveryRun) return gatewayJson(response, 200, {
          state: 'recovered',
          id: await sealGatewayReference({
            contract, runId: retainedRecoveryRun,
            admittedAt: annotations['archimancy.com/recovery-admitted-at'], caller: gatewayCaller,
            ownerDigest: gatewayAdmissionOwnerDigest(sourceAdmission),
            inputDigest: applicationOperationInputDigest(validInput),
          }),
          admittedAt: annotations['archimancy.com/recovery-admitted-at'],
          attempt: 2,
        });
        if (retainedRecoveryRequest) return gatewayJson(response, 200, {
          state: 'reserved', expectedRun, expectedAttempt: 1,
        });
        const phase = await observeGatewayRecoveryTerminal(contract, retained.id, retained.admittedAt);
        return gatewayJson(response, 200, {
          state: 'eligible',
          expectedRun,
          expectedAttempt: 1,
          phase,
        });
      }
      if (lookup) {
        const retained = await lookupGatewayAdmission(
          gatewayCaller, contract, idempotencyKey,
          admissionIntent,
        );
        if (retained.state !== 'admitted') return gatewayJson(response, 200, retained);
        let observation;
        try {
          observation = ${isRivetWorkflowEngine
            ? 'await requireRivetRuntime().observeRun(contract, retained.id, retained.admittedAt)'
            : 'await observeHatchetWorkflowRun(hatchet, retained.id, retained.admittedAt, { requireCompletedResult: readResult })'};
        } catch (cause) {
          if (!(cause instanceof ApplicationWorkflowObservationError) || cause.failure !== 'providerUnavailable') throw cause;
          return gatewayJson(response, 200, {
            state: 'admitted', admittedAt: retained.admittedAt,
            observedAt: new Date().toISOString(),
            observation: { state: 'unavailable', reason: 'providerUnavailable' },
          });
        }
        return gatewayJson(response, 200, {
          state: 'admitted',
          admittedAt: retained.admittedAt,
          observedAt: new Date().toISOString(),
          observation: { state: 'available' },
          ...(readResult && observation.phase === 'Succeeded'
            ? { result: validate(gatewayOutputSchemas[contract], observation.result, contract + '.output') }
            : {}),
          status: {
            phase: observation.phase,
            ...(observation.startedAt ? { startedAt: observation.startedAt } : {}),
            ...(observation.finishedAt ? { finishedAt: observation.finishedAt } : {}),
          },
        });
      }
${qualification ? '      return await localDevRootDispatch.withGatewayAdmission(async gatewayRuntime => {\n' : ''}      const causalPrincipal = applicationCausalPrincipalContext(
        sourceAdmission.principal,
      );
      const startProvider = admissionId => gatewayRuntime.start(contract, validInput, {
        ...(typeof requestedMetadata.tenant === 'string' ? { tenant: requestedMetadata.tenant } : {}),
        ...(['low', 'medium', 'high'].includes(requestedMetadata.priority) ? { priority: requestedMetadata.priority } : {}),
        idempotencyKey,
        correlationId: sourceAdmission.correlationId,
        causationId: sourceAdmission.correlationId,
        ...(sourceAdmission.trace?.traceparent ? { traceparent: sourceAdmission.trace.traceparent } : {}),
        trustedContext: sourceAdmission.trustedContext,
        [applicationWorkflowCausalPrincipalMetadata]: causalPrincipal,
        [applicationWorkflowDeliveryProofMetadata]: authenticatedWorkflowMetadata(contract, validInput, {
          idempotencyKey, trustedContext: sourceAdmission.trustedContext, causalPrincipal,
        })[applicationWorkflowDeliveryProofMetadata],
        [applicationWorkflowProviderAdmissionMetadata]: admissionId,
        ...(requestedMetadata.telemetry !== undefined ? (() => {
          validateApplicationTelemetryEnvelopeV1(requestedMetadata.telemetry);
          return { [applicationWorkflowTelemetryMetadata]: requestedMetadata.telemetry };
        })() : {}),
      });
      let admittedRun;
      try {
        if (recover) {
          const recovery = gatewayRecoveryRequest(body.recovery);
          const expected = await openGatewayReference(recovery.expectedRun, contract, gatewayCaller);
          if (!await authorizeGatewayWorkflowReference(contract, expected, sourceAdmission)) {
            return gatewayJson(response, 403, { error: 'workflow-recovery-not-authorized' });
          }
          admittedRun = await recoverGatewayAdmission(
            gatewayCaller, contract, idempotencyKey, admissionIntent,
            { ...recovery, expectedRunId: expected.runId }, startProvider,
          );
        } else {
          admittedRun = await convergeGatewayAdmission(
            gatewayCaller, contract, idempotencyKey, admissionIntent, startProvider,
          );
        }
      } catch (cause) {
        if (
          cause
          && typeof cause === 'object'
          && Reflect.get(cause, 'name') === 'WorkflowGatewayStageError'
        ) throw cause;
        throw workflowGatewayStageError('WORKFLOW_PROVIDER_START_FAILED', cause);
      }
      return gatewayJson(response, 202, {
        id: await sealGatewayReference({
          contract,
          runId: admittedRun.id,
          admittedAt: admittedRun.admittedAt,
          caller: gatewayCaller,
          ownerDigest: gatewayAdmissionOwnerDigest(sourceAdmission),
          inputDigest: applicationOperationInputDigest(validInput),
        }),
        admittedAt: admittedRun.admittedAt,
      });
${qualification ? '      });\n' : ''}    }
    if (parts.length === 5 && (request.method === 'GET' || request.method === 'DELETE')) {
      const reference = await openGatewayReference(
        parts[4],
        contract,
        queryRead ? undefined : gatewayCaller,
      );
      const encodedAdmission = request.headers['x-archimancy-workflow-admission'];
      const operatorCaller = !queryRead && encodedAdmission === undefined
        && gatewayCallerOperators.has(gatewayCaller) && reference.caller === gatewayCaller;
      let authorized = false;
      if (operatorCaller) {
        authorized = true;
      } else {
        if (typeof encodedAdmission !== 'string') return gatewayJson(response, 403, { error: 'admission-required' });
        let currentAdmission;
        try {
          currentAdmission = (await gatewayAdmission.verify(encodedAdmission)).payload;
        } catch {
          return gatewayJson(response, 403, { error: 'admission-invalid' });
        }
        const queryGrantRead = queryRead && gatewayQueryObservationGrants.get(gatewayCaller)
          ?.some(grant => grant.queryOperationId === currentAdmission.operation.id);
        authorized = queryGrantRead
          ? await authorizeApplicationQueryWorkflowObservation({
              method: request.method, grants: gatewayQueryObservationGrants.get(gatewayCaller) ?? [],
              admission: currentAdmission, reference, ownerDigest: gatewayAdmissionOwnerDigest(currentAdmission),
              originalCallerContracts: gatewayCallerContracts.get(reference.caller),
              authorizeQuery: async grant => {
                if (!operationAuthority) return false;
                const receipt = currentAdmission.authorizationReceipt;
                const current = await operationAuthority.revalidate(receipt, 'execution', currentAdmission.trustedContext.digest);
                if (!current.allowed) return false;
                const result = await operationAuthority.authorize({
                  principal: currentAdmission.principal, operationId: grant.queryOperationId, target: grant.target,
                  audience: grant.audience, transport: 'http', inputDigest: receipt.inputDigest,
                  trustedContextDigest: currentAdmission.trustedContext.digest, applicationPolicyAllowed: true,
                });
                return result.allowed;
              },
              authorizeWorkflow: () => authorizeGatewayWorkflowReference(contract, reference, currentAdmission),
            })
          : (!queryRead || reference.caller === gatewayCaller) && ['http', 'webhook', 'schedule'].includes(currentAdmission.operation.transport)
            && await authorizeGatewayWorkflowReference(contract, reference, currentAdmission);
      }
      if (!authorized) return gatewayJson(response, 403, { error: 'workflow-reference-not-authorized' });
      if (request.method === 'GET') {
        try {
          return gatewayJson(response, 200, {
            ...${isRivetWorkflowEngine
              ? 'await requireRivetRuntime().observeRun(contract, reference.runId, reference.admittedAt)'
              : 'await observeHatchetWorkflowRun(hatchet, reference.runId, reference.admittedAt)'},
            admittedAt: reference.admittedAt,
          });
        } catch (cause) {
          if (!(cause instanceof ApplicationWorkflowObservationError) || cause.failure !== 'providerUnavailable') throw cause;
          // The retained reference proves admission even when the provider has not
          // made the run visible yet. Preserve that lower bound so
          // result callers keep polling instead of treating visibility lag as
          // a rejected workflow request.
          return gatewayJson(response, 200, {
            phase: 'Admitted',
            admittedAt: reference.admittedAt,
          });
        }
      }
      ${isRivetWorkflowEngine
        ? 'await requireRivetRuntime().cancelRun(contract, reference.runId);'
        : 'await hatchet.runs.cancel({ ids: [reference.runId] });'}
      return gatewayJson(response, 200, { cancelled: true });
    }
    return gatewayJson(response, 405, { error: 'method-not-allowed' });
  } catch (error) {
${qualification ? "    if (localDevRootDispatch.isAdmissionRefusal(error)) return gatewayJson(response, 503, { error: 'workflow-gateway-not-admitting' });\n" : ''}    const unauthorized = error instanceof Error && error.message === 'unauthorized';
    console.error(JSON.stringify({
      event: 'archimancy-workflow-gateway-rejected',
      error: unauthorized ? 'unauthorized' : workflowAdmissionRejectionCode(error),
      ...(unauthorized ? {} : boundedGatewayFailureDetail(error)),
      ...(error && typeof error === 'object' && typeof Reflect.get(error, 'providerStatus') === 'number'
        ? { providerStatus: Reflect.get(error, 'providerStatus') }
        : {}),
    }));
    return gatewayJson(response, unauthorized ? 401 : 400, { error: unauthorized ? 'unauthorized' : 'request-rejected' });
  }
}
// Bounded signed admission (32 KiB) plus run reference (8 KiB) and workload token.
const gatewayServer = createServer({ maxHeaderSize: 64 * 1024 }, (request, response) => {
  void handleGatewayRequest(request, response);
});
${generatedListenHttpServerSource({
  serverVar: 'gatewayServer',
  portExpression: local ? "Number(requiredEnv('ARCHIMANCY_WORKFLOW_GATEWAY_PORT'))" : String(contract.worker.deployment.healthPort + 1),
  hostExpression: local ? "'127.0.0.1'" : "'0.0.0.0'",
})}
const gatewayAdmissionCleanupTimer = setInterval(() => {
  compactGatewayAdmissionRecords().catch((error) => console.error(JSON.stringify({
    event: 'archimancy-workflow-admission-cleanup-failed',
    error: workflowAdmissionRejectionCode(error),
  })));
}, gatewayAdmissionPolicy.cleanupIntervalSeconds * 1_000);
gatewayAdmissionCleanupTimer.unref?.();
void compactGatewayAdmissionRecords().catch((error) => console.error(JSON.stringify({
  event: 'archimancy-workflow-admission-cleanup-failed',
  error: workflowAdmissionRejectionCode(error),
})));
`;
}

function generatedWorkflowSignalRuntime(contract: WorkflowContract, executionTarget: ApplicationRuntimeExecutionTarget,
  requiredNativeEnvironment: ReturnType<typeof createApplicationRequiredNativeEnvironment>): string {
  const effects = contract.signalEffects;
  if (!effects) {
    return `const signalStore = undefined;
const signalBridgeController = undefined;
const signalBridgeTask = undefined;
const signalDefinitions = Object.freeze({});
function workflowSignalApi() {
  return Object.freeze({
    emitSignal: async () => {
      throw new Error('workflow.emitSignal(...) was not declared in this workflow dependency graph.');
    },
  });
}`;
  }
  const definitions = new Map(
    effects.signals.map(({ binding }) => [binding.id, binding]),
  );
  const operationCatalog = contract.operationCatalog;
  if (!operationCatalog) {
    throw new Error(
      `Workflow worker ${contract.worker.id} signals require the canonical operation catalog.`,
    );
  }
  const issueOperations = Object.fromEntries(
    [...definitions.values()].map((binding) => {
      const id = `archimancy://signals/${binding.id}/operations/issue`;
      const operation = operationCatalog.operations.find(
        (candidate) => candidate.id === id,
      );
      if (!operation) {
        throw new Error(
          `Workflow worker ${contract.worker.id} signal ${binding.id} has no canonical issue operation.`,
        );
      }
      return [binding.id, operation];
    }),
  );
  const grantContracts = Object.fromEntries(
    [...definitions.values()].map((binding) => {
      const operationIds = [
        `archimancy://signals/${binding.id}/operations/issuance.read`,
        ...binding.actions.map(
          (action) =>
            `archimancy://signals/${binding.id}/operations/${action.name}`,
        ),
      ].sort();
      const missing = operationIds.filter(
        (id) =>
          !operationCatalog.operations.some(
            (operation) => operation.id === id,
          ),
      );
      if (missing.length > 0) {
        throw new Error(
          `Workflow worker ${contract.worker.id} signal ${binding.id} has incomplete exact-instance operations: ${missing.join(', ')}.`,
        );
      }
      return [
        binding.id,
        {
          permissionId: applicationSignalGrantPermissionId(
            contract.graphName,
            contract.worker.id,
            binding.id,
          ),
          operationIds,
        },
      ];
    }),
  );
  const definitionSource = [...definitions.values()]
    .sort((left, right) => left.id.localeCompare(right.id))
    .map((binding) => {
      const actions = Object.fromEntries(
        binding.actions.map((action) => [
          action.name,
          {
            kind: 'jsonSchema',
            ref: {
              kind: 'jsonSchema',
              exportName: `${binding.id}.actions.${action.name}`,
            },
            schema: action.schema.jsonSchema,
          },
        ]),
      );
      return `${JSON.stringify(binding.id)}: Object.freeze({
  kind: 'applicationSignalDefinition',
  id: ${JSON.stringify(binding.id)},
  name: ${JSON.stringify(binding.name)},
  version: ${JSON.stringify(binding.version)},
  actionBindings: ${JSON.stringify(binding.actionBindings ?? {})},
  input: ${JSON.stringify({
    kind: 'jsonSchema',
    ref: {
      kind: 'jsonSchema',
      exportName: `${binding.id}.input`,
    },
    schema: binding.input.jsonSchema,
  })},
  actions: Object.freeze(${JSON.stringify(actions)}),
})`;
    })
    .join(',\n');
  return `const signalStore = createPostgresApplicationSignalStore({
  databaseUrl: ${executionTarget === 'local' ? requiredNativeEnvironment.read('ARCHIMANCY_SIGNAL_DATABASE_URL') : "requiredEnv('ARCHIMANCY_SIGNAL_DATABASE_URL')"},
});
const signalDefinitions = Object.freeze({
${definitionSource}
});
const signalIssueOperations = Object.freeze(${JSON.stringify(issueOperations)});
const signalGrantContracts = Object.freeze(${JSON.stringify(grantContracts)});
function signalGrantIds(signal) {
  if (signal.access.mode !== 'grant') return [];
  const subjects = Array.isArray(signal.access.subject)
    ? signal.access.subject
    : [signal.access.subject];
  return subjects.map((subject) =>
    'grant:signal:' + signal.id + ':' + subject.id);
}
async function revokeSignalGrants(signal, transaction) {
  for (const grantId of signalGrantIds(signal)) {
    await operationAuthority.revokeGrant(
      grantId,
      'Signal ' + signal.id + ' reached terminal state.',
      transaction,
    );
  }
}
async function observeSignalTerminal({ signal, terminal }, { transaction }) {
  await revokeSignalGrants(signal, transaction);
  await operationAuthority.observe({
    id: 'workflow-signal:' + signal.contract.id,
    domain: 'workflow',
    subject: signal.contract.id,
    authority: 'canonical',
    state: terminal.status === 'resolved' ? 'succeeded' : 'cancelled',
    reason: terminal.status === 'resolved' ? terminal.action : 'expired',
    source: 'application-signal-runtime',
    causalId: signal.id,
    evidence: {
      signalId: signal.id,
      contractId: signal.contract.id,
      terminalStatus: terminal.status,
      ...(terminal.status === 'resolved' ? { action: terminal.action } : {}),
    },
    observedAt: terminal.status === 'resolved' ? terminal.decidedAt : terminal.expiredAt,
  }, transaction);
}
const signalBridgeController = new AbortController();
const signalBridgeTask = runApplicationSignalOutboxRelay({
  store: signalStore,
  signal: signalBridgeController.signal,
  finalizeTerminal: observeSignalTerminal,
  publish: async (fact) => {
    if (fact.kind === 'issued') return;
    ${contract.provider.implementation === 'rivet-workflows'
      ? `const waiter = await requireRivetRuntime().lookupSignalWaiter(fact.signalId);
    if (waiter) {
      await requireRivetRuntime().signal(
        waiter.contract,
        waiter.runId,
        'archimancy.signal.terminal.v1:' + fact.signalId,
        fact.payload,
      );
    }`
      : `await hatchet.events.push(
      'archimancy.signal.terminal.v1',
      fact.payload,
      { scope: fact.signalId },
    );`}
  },
  onError: (error) => {
    if (!signalBridgeController.signal.aborted) {
      console.error(JSON.stringify({
        event: 'archimancy-signal-outbox-retry',
        error: error instanceof Error ? error.message : String(error),
      }));
    }
  },
});
function workflowSignalApi(context, execution) {
  const occurrences = Object.create(null);
  const runtime = createApplicationWorkflowSignalRuntime({
    store: signalStore,
    signal: execution.signal,
    invocation: {
      id: execution.invocationId,
      revision: ${JSON.stringify(contract.worker.id)},
    },
    occurrence: (contractId) => {
      const next = (occurrences[contractId] ?? 0) + 1;
      occurrences[contractId] = next;
      return contractId + ':' + next;
    },
    authorizeIssue: async (request, authorityContext) => {
      if (!signalDefinitions[request.definition.id]) {
        throw new Error('Workflow attempted to issue undeclared signal ' + JSON.stringify(request.definition.id));
      }
      if (!execution.invocationId) {
        throw new Error('Signal issuance requires a durable workflow execution identity.');
      }
      if (!authorityContext.transaction) {
        throw new Error('Signal issuance requires the canonical transactional SignalStore.');
      }
      const operation = signalIssueOperations[request.definition.id];
      if (!operation) {
        throw new Error('Signal issuance has no canonical issue operation for ' + JSON.stringify(request.definition.id));
      }
      const trustedContextDigest = execution.trustedContext?.digest ?? ('workflow:' + execution.invocationId);
      if (execution.signal?.aborted) {
        throw execution.signal.reason ?? new Error('Signal issuance was cancelled.');
      }
      const principal = execution.admission?.principal;
      if (!principal || principal.kind !== 'execution'
        || principal.executionId !== execution.invocationId
        || principal.executionKind !== execution.executionKind
        || principal.cancellationRevision !== execution.cancellationRevision) {
        throw new Error('Signal issuance requires the workflow canonical execution principal.');
      }
      const envelope = {
        apiVersion: 'archimancy.workloadAuthority/v1alpha1',
        id: 'signal-issue:' + request.definition.id + ':' + authorityContext.signalId,
        workloadIdentity: principal.workloadIdentity,
        ...(principal.serviceIdentity ? { serviceIdentity: principal.serviceIdentity } : {}),
        operationId: operation.id,
        catalogRevision: ${JSON.stringify(operationCatalog.revision)},
        restrictions: {
          target: {
            kind: 'target',
            model: request.definition.id,
            identity: { signalId: authorityContext.signalId },
          },
          predicates: [],
          transport: { kind: 'transport', bindingId: request.definition.id + '.issue', transport: 'workflow' },
          audience: { kind: 'audience', audience: ${JSON.stringify(contract.worker.id)} },
        },
        inputSchemaDigest: operation.input.digest,
        audiences: [${JSON.stringify(contract.worker.id)}],
        transports: ['workflow'],
        delegation: 'forbidden',
        impersonation: 'forbidden',
      };
      return operationAuthority.withinTransaction(authorityContext.transaction, async () => {
        const authorized = await operationAuthority.authorizeExecution({
          principal,
          envelope,
          target: envelope.restrictions.target,
          audience: envelope.audiences[0],
          transport: 'workflow',
          inputDigest: applicationOperationInputDigest(request.input),
          trustedContextDigest,
          currentCancellationRevision: execution.cancellationRevision,
          applicationPolicyAllowed: true,
        });
        if (!authorized.allowed) {
          throw new Error('Signal issue authorization denied: ' + authorized.code + ': ' + authorized.message);
        }
        if (request.access.mode === 'grant') {
          const grantContract = signalGrantContracts[request.definition.id];
          if (!grantContract) {
            throw new Error('Signal issuance has no compiler-derived exact-instance grant contract for ' + JSON.stringify(request.definition.id));
          }
          const subjects = Array.isArray(request.access.subject)
            ? request.access.subject
            : [request.access.subject];
          if (subjects.length === 0) {
            throw new Error('grantAccessTo requires at least one identity.');
          }
          const authorityRevision = await operationAuthority.authorityRevision();
          const targetIdentity = Object.freeze({
            ...request.target,
            signalId: authorityContext.signalId,
          });
          for (const subject of subjects) {
            if (!subject || typeof subject !== 'object'
              || typeof subject.id !== 'string' || !subject.id.trim()
              || typeof subject.kind !== 'string' || !subject.kind.trim()
              || typeof subject.issuer !== 'string' || !subject.issuer.trim()
              || typeof subject.subject !== 'string' || !subject.subject.trim()) {
              throw new Error('grantAccessTo identities must be canonical framework identity references.');
            }
            await operationAuthority.assignGrant({
              apiVersion: 'archimancy.grant/v1alpha1',
              id: 'grant:signal:' + authorityContext.signalId + ':' + subject.id,
              origin: 'runtime',
              identity: subject,
              permissionId: grantContract.permissionId,
              operationIds: grantContract.operationIds,
              scope: {
                kind: 'target',
                model: request.definition.id,
                identity: targetIdentity,
              },
              transports: ['direct', 'event', 'http'],
              issuedBy: principal.workloadIdentity,
              lifecycleOwner: 'signal:' + authorityContext.signalId,
              reason: 'Exact-instance access created by workflow.emitSignal(..., { grantAccessTo }).',
              expiresAt: request.expiresAt,
              catalogRevision: ${JSON.stringify(operationCatalog.revision)},
              authorityRevision,
              createdAt: request.issuedAt,
            });
          }
        }
        await operationAuthority.observe({
          id: 'workflow-signal:' + request.definition.id,
          domain: 'workflow',
          subject: request.definition.id,
          authority: 'canonical',
          state: 'waiting',
          source: 'application-signal-runtime',
          causalId: execution.invocationId,
          evidence: {
            signalId: authorityContext.signalId,
            contractId: request.definition.id,
            workflowExecutionId: execution.invocationId,
          },
          observedAt: request.issuedAt,
          expiresAt: request.expiresAt,
        }, authorityContext.transaction);
        return { id: authorized.receipt.id };
      });
    },
    wait: async (reference) => {
      ${contract.provider.implementation === 'rivet-workflows'
        ? `await requireRivetRuntime().registerSignalWaiter(reference.issuance.id, {
        contract: context.contract,
        runId: context.runId,
      });
      await context.waitFor('archimancy.signal.terminal.v1:' + reference.issuance.id);`
        : `await context.waitForEvent(
        'archimancy.signal.terminal.v1',
        undefined,
        undefined,
        reference.issuance.id,
        '8760h',
      );`}
    },
  });
  return Object.freeze({
    emitSignal: (definitionOrBinding, options) => {
      const definition = definitionOrBinding?.signal ?? definitionOrBinding;
      const canonical = definition && signalDefinitions[definition.id];
      if (!canonical || canonical !== definition) {
        throw new Error('workflow.emitSignal(...) requires a statically declared signal contract from this workflow graph.');
      }
      return runtime.emit(canonical, options);
    },
  });
}`;
}

function generatedWorkflowObjectRuntime(contract: WorkflowContract): string {
	const effects = uniqueWorkflowObjectEffects(contract);
	if (effects.length === 0) return 'const objectRuntimes = Object.freeze({});';
	const initializers = effects.map((effect) => {
		const allowed = JSON.stringify(effect.store.contentTypes);
		const enabledEnvironment = workflowObjectEnabledEnvironment(effect.store.id);
		return `{
  const enabled = () => process.env[${JSON.stringify(enabledEnvironment)}] !== 'false';
  let runtime;
  const raw = () => { assertEnabled(); return runtime ??= createS3ApplicationObjectStorageRuntime({ store: ${JSON.stringify(effect.store.name)}, provider: { kind: 's3', bucket: requiredEnv('ARCHIMANCY_TASK_OBJECT_BUCKET'), region: requiredEnv('ARCHIMANCY_TASK_OBJECT_REGION'), ...(process.env.ARCHIMANCY_TASK_OBJECT_PREFIX ? { prefix: process.env.ARCHIMANCY_TASK_OBJECT_PREFIX } : {}), ...(process.env.ARCHIMANCY_TASK_OBJECT_ENDPOINT ? { endpoint: process.env.ARCHIMANCY_TASK_OBJECT_ENDPOINT } : {}), forcePathStyle: process.env.ARCHIMANCY_TASK_OBJECT_FORCE_PATH_STYLE === 'true' }${effect.store.compression ? `, compression: ${JSON.stringify(effect.store.compression)}` : ''} }); };
  const assertEnabled = () => { if (!enabled()) throw new Error('Application object store ${effect.store.name} is disabled for this installation.'); };
  const assertMetadata = (metadata) => { if (metadata.size > ${effect.store.maxObjectBytes}) throw new Error('Object exceeds the ${effect.store.maxObjectBytes}-byte ${effect.store.name} limit.'); if (!${allowed}.includes(metadata.contentType.toLowerCase())) throw new Error('Object content type is not allowed by ${effect.store.name}.'); return metadata; };
  objectRuntimes[${JSON.stringify(effect.store.id)}] = Object.freeze({
    put: async (request) => { assertEnabled(); const bytes = typeof request?.body === 'string' ? new TextEncoder().encode(request.body).byteLength : request?.body?.byteLength; if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > ${effect.store.maxObjectBytes}) throw new Error('Object body exceeds the ${effect.store.maxObjectBytes}-byte ${effect.store.name} limit.'); if (typeof request?.contentType !== 'string' || !${allowed}.includes(request.contentType.toLowerCase())) throw new Error('Object content type is not allowed by ${effect.store.name}.'); return raw().put({ ...request, ${effect.store.objectMode === 'immutable' ? 'ifAbsent: true' : 'ifAbsent: request.ifAbsent'} }); },
    head: async (key) => { assertEnabled(); const metadata = await raw().head(key); return metadata ? assertMetadata(metadata) : undefined; },
    get: async (key) => { assertEnabled(); const metadata = await raw().head(key); if (!metadata) return undefined; assertMetadata(metadata); const value = await raw().get(key); if (value && value.byteLength > ${effect.store.maxObjectBytes}) throw new Error('Object body exceeds the ${effect.store.maxObjectBytes}-byte ${effect.store.name} limit.'); return value; },
    delete: async (key, options) => { assertEnabled(); ${effect.store.deletion === 'retained' ? `throw new Error('Application object store ${effect.store.name} retains objects and rejects task deletion.');` : 'return raw().delete(key, options);'} },
  });
}`;
	}).join('\n');
	return `const objectRuntimes = Object.create(null);
${initializers}`;
}

export function uniqueWorkflowObjectEffects(contract: WorkflowContract): readonly WorkflowTaskObjectContract[] {
	const result = new Map<string, WorkflowTaskObjectContract>();
	for (const effect of contract.objectEffects?.objects ?? []) {
		const previous = result.get(effect.store.id);
		if (previous && previous.provider.id !== effect.provider.id) throw new Error(`Workflow worker ${contract.worker.id} configures object store ${effect.store.id} with conflicting providers.`);
		result.set(effect.store.id, effect);
	}
	return [...result.values()].sort((left, right) => left.store.id.localeCompare(right.store.id));
}

function generatedWorkflowProviderAccountingRuntime(contract: WorkflowContract): string {
  const bindings = contract.providerAccountingEffects?.bindings ?? [];
  if (bindings.length === 0) return 'const providerAccountingStores = Object.freeze({});';
  const byName = new Map(bindings.map((binding) => [binding.name, binding]));
  const entries = [...byName.values()].sort((left, right) => left.name.localeCompare(right.name));
  const environments = new Set(entries.map(({ callModel }) => callModel.runtime.connectionEnvName));
  if (environments.size !== 1) throw new Error(`Workflow worker ${contract.worker.id} provider accounting requires one PostgreSQL authority.`);
  const environment = entries[0]?.callModel.runtime.connectionEnvName;
  if (!environment) return 'const providerAccountingStores = Object.freeze({});';
  return `const providerAccountingSql = ${generatedSharedPostgresClient(`requiredEnv(${JSON.stringify(environment)})`)};
const providerAccountingStores = Object.freeze({
${entries.map(({ name, callModel }) => {
    const nativeAccess = callModel.runtime.nativeRelational?.access;
    if (nativeAccess && !nativeAccess.contextSchema) throw new Error('WORKFLOW_PROVIDER_ACCOUNTING_ACCESS_SCHEMA_MISSING');
    const access = nativeAccess ? {context:nativeAccess.context,contextSchema:nativeAccess.contextSchema,setting:nativeAccess.setting,column:nativeAccess.column,default:'required'} : undefined;
    return `  ${JSON.stringify(name)}: authority => {
    const access = ${JSON.stringify(access) ?? 'undefined'};
    const boundAuthority = { ...authority${nativeAccess ? `, principalScopeContext: ${JSON.stringify(nativeAccess.context)}` : ''} };
    const values = authority.trustedContext?.values ?? {};
    const sql = createApplicationScopedPostgresSql({ sql: providerAccountingSql, access, trustedContext: values });
    return bindApplicationProviderCallAccounting(createPostgresApplicationProviderCallAccounting({ sql, schema: ${JSON.stringify(callModel.runtime.nativeRelational?.schema ?? 'public')} }), boundAuthority);
  },`; }).join('\n')}
});`;
}

function generatedWorkflowFunctionNativeOperations(
  contract: WorkflowContract,
  emitJson: (value: unknown) => string = JSON.stringify,
): string {
  const transactions = contract.functionNativeTransactions ?? [];
  const effects = contract.operationEffects;
  if (transactions.length === 0 || !effects) {
    return `const functionNativeTaskOperations = Object.freeze({});
const functionNativeTaskOperationHandles = Object.freeze({});
const functionNativeTaskCommands = Object.freeze({});`;
  }
  const nodes = new Map(contract.graph.nodes.map((node) => [node.id, node]));
  const imports = new Set<string>();
  const operationEntries: string[] = [];
  const operationHandleEntries: string[] = [];
  const commandEntries: string[] = [];
  for (const transaction of transactions) {
    const candidates = effects.operations.filter(
      (operation) => operation.taskHandlerId === transaction.taskHandlerId,
    );
    const unique = new Map<string, (typeof candidates)[number]>();
    for (const operation of candidates) {
      const existing = unique.get(operation.authority.operationId);
      if (
        existing
        && (
          existing.handler.id !== operation.handler.id
          || existing.command.id !== operation.command.id
          || existing.model.id !== operation.model.id
        )
      ) {
        throw new Error(
          `Workflow task ${transaction.taskHandlerId} resolves atomic operation ${operation.authority.operationId} ambiguously.`,
        );
      }
      unique.set(operation.authority.operationId, operation);
    }
    const operations = [...unique.values()];
    const sources = operations.map((operation) => {
      const { handler, command, model } = operation;
      if (
        model.runtime.connectionEnvName
        !== transaction.primaryModel.runtime.connectionEnvName
      ) {
        throw new Error(
          `Workflow task ${transaction.taskHandlerId} atomic operation ${operation.authority.operationId} crosses database authorities.`,
        );
      }
      const eventBindings = (handler.eventBindings ?? []).map((binding) => {
        const event = requiredApplicationGraphNode(
          nodes,
          binding.event.nodeId,
          'event',
          handler.id,
        );
        return {
          identifier: binding.identifier,
          event,
          variable: nestedApplicationCallbackVariable(binding.identifier),
        };
      });
      const commandBindings = (handler.commandBindings ?? []).map((binding) => {
        const nestedCommand = requiredApplicationGraphNode(
          nodes,
          binding.command.nodeId,
          'command',
          handler.id,
        );
        const owner = contract.graph.nodes.find(
          (candidate): candidate is ApplicationCommandHandlerNode =>
            candidate.kind === 'commandHandler'
            && candidate.command.nodeId === nestedCommand.id,
        );
        return {
          identifier: binding.identifier,
          command: nestedCommand,
          owner,
          variable: nestedApplicationCallbackVariable(binding.identifier),
        };
      });
      const modelBindings = (handler.transaction.modelBindings ?? []).map(
        (binding) => {
          const participant = requiredApplicationGraphNode(
            nodes,
            binding.model.nodeId,
            'model',
            handler.id,
          );
          if (!participant.runtime) {
            throw new Error(
              `Workflow atomic operation ${operation.authority.operationId} model binding ${binding.identifier} has no PostgreSQL runtime.`,
            );
          }
          return {
            identifier: binding.identifier,
            model: participant,
            variable: nestedApplicationCallbackVariable(binding.identifier),
          };
        },
      );
      const participantModels = handler.transaction.models.map((reference) => {
        const participant = requiredApplicationGraphNode(
          nodes,
          reference.nodeId,
          'model',
          handler.id,
        );
        if (!participant.runtime) {
          throw new Error(
            `Workflow atomic operation ${operation.authority.operationId} participant ${participant.id} has no PostgreSQL runtime.`,
          );
        }
        if (
          participant.runtime.connectionEnvName
          !== transaction.primaryModel.runtime.connectionEnvName
        ) {
          throw new Error(
            `Workflow atomic operation ${operation.authority.operationId} participant ${participant.name} crosses database authorities.`,
          );
        }
        return participant;
      });
      const eventDeclarations = eventBindings.map(({ event, variable }) =>
        `const ${variable}Contract = Object.freeze(${emitJson(nestedApplicationEventDefinition(event))});
      const ${variable} = Object.freeze({ ...${variable}Contract, emit: payload => context.emit(${variable}Contract, payload) });`,
      ).join('\n      ');
      const workflowWrittenModels = commandHandlerWrittenModels(handler.transaction.modelBindings);
      const modelDeclarations = modelBindings.map(
        ({ model: participant, variable }) =>
          `const ${variable} = ${nestedApplicationReadModelFacadeSource(participant.name, {
            includeWrites: true,
            readsForEdit: workflowWrittenModels.has(participant.id),
          })};`,
      ).join('\n      ');
      const commandDeclarations = commandBindings.map(
        ({ command: nestedCommand, owner, variable }) => {
          if (!owner) {
            return `const ${variable} = () => { throw new Error(${JSON.stringify(`Atomic operation ${operation.authority.operationId} references outbound command ${nestedCommand.id} without a local owner.`)}); };`;
          }
          return `const ${variable}Contract = Object.freeze(${emitJson(nestedApplicationCommandDefinition(nestedCommand))});
      const ${variable} = Object.assign(
        input => {
          const idempotencyKey = ${owner.idempotencyKey ? `(${owner.idempotencyKey.source})(input)` : `context.id(${JSON.stringify(`nested-command:${nestedCommand.id}`)})`};
          context.send(${variable}Contract, input, { targetKey: (${owner.key.source})(input, undefined, idempotencyKey), idempotencyKey });
        },
        ${variable}Contract,
      );`;
        },
      ).join('\n      ');
      const callbackBindings = [
        ...modelBindings.map(({ identifier, variable }) => ({
          path: identifier,
          value: variable,
        })),
        ...eventBindings.map(({ identifier, variable }) => ({
          path: identifier,
          value: variable,
        })),
        ...commandBindings.map(({ identifier, variable }) => ({
          path: identifier,
          value: variable,
        })),
      ];
      let beforeCommit = '';
      if (handler.beforeCommit) {
        const suffix = createHash('sha256')
          .update(handler.id)
          .digest('hex')
          .slice(0, 12);
        imports.add(
          `import { createCallback as createWorkflowBeforeCommit_${suffix} } from './workflow-before-commit-${suffix}.generated.js';`,
        );
        beforeCommit = `const __archimancyBeforeCommit = createWorkflowBeforeCommit_${suffix}(${nestedApplicationCallbackObjectSource(callbackBindings)});`;
      }
      const outbox = handler.transaction.outbox.map((reference) =>
        nestedApplicationEventDefinition(requiredApplicationGraphNode(
          nodes,
          reference.nodeId,
          'event',
          handler.id,
        )),
      );
      const completionEvent = handler.completionEvent
        ? nestedApplicationEventDefinition(requiredApplicationGraphNode(
            nodes,
            handler.completionEvent.nodeId,
            'event',
            handler.id,
          ))
        : undefined;
      const suppressedEvents = suppressedUnconsumedModelLifecycleEvents(
        nodes,
        contract.graph.edges,
        [...outbox.map((event) => event.id), ...(completionEvent ? [completionEvent.id] : [])],
      );
      const changeLogGranularity = nativeModelChangeLogGranularity(nodes, contract.graph.edges, model.runtime.name);
      return `Object.freeze({
      operationId: ${JSON.stringify(operation.authority.operationId)},
      bindingId: ${JSON.stringify(handler.name)},
      operation: ${JSON.stringify(workflowNestedModelOperation(command, model.name))},
      command: ${JSON.stringify({ name: command.contract.name, version: command.contract.version })},
      errors: ${JSON.stringify(command.contract.errors.map(({ name }) => name))},
      schemas: ${emitJson({
        input: command.contract.input.jsonSchema,
        output: command.contract.output.jsonSchema,
        errors: Object.fromEntries(command.contract.errors.map((error) => [
          error.name,
          error.schema.jsonSchema,
        ])),
        events: Object.fromEntries(eventBindings.map(({ event }) => [
          `${event.contract.name}.${event.contract.version}`,
          event.contract.payload.jsonSchema,
        ])),
        commands: Object.fromEntries(commandBindings.map(({ command: nestedCommand }) => [
          `${nestedCommand.contract.name}.${nestedCommand.contract.version}`,
          nestedCommand.contract.input.jsonSchema,
        ])),
      })},
      model: ${emitJson(model.runtime)},
      models: ${emitJson(participantModels.map(({ runtime }) => runtime))},
      selfRead: ${String(handler.transaction.selfRead === true)},
      ${commandHandlerEditModelsSource(handler.transaction.editModels, participantModels, handler.transaction.createOnlyModels)}
      ${(() => { const appendOnly = applicationAnonymousIntakeAppendOnly(contract.graph, handler); return appendOnly ? `appendOnly: ${JSON.stringify(appendOnly)},` : ''; })()}
      historyModels: ${JSON.stringify(handler.transaction.history.map((reference) => participantModels.find(({ id }) => id === reference.nodeId)?.name).filter(Boolean))},
      retry: ${emitJson(handler.retry)},
      history: ${String(handler.transaction.history.some((reference) => reference.nodeId === model.id))},
      outbox: ${emitJson(outbox)},
      ${changeLogGranularity !== 'row' ? `changeLogGranularity: ${JSON.stringify(changeLogGranularity)},` : ''}
      ${suppressedEvents.length > 0 ? `suppressedEvents: ${emitJson(suppressedEvents)},` : ''}
      ${completionEvent ? `completionEvent: ${emitJson(completionEvent)},` : ''}
      commands: ${emitJson(commandBindings.map(({ command: nestedCommand }) => nestedApplicationCommandDefinition(nestedCommand)))},
      ordering: ${JSON.stringify(handler.ordering)},${handler.recordSnapshot === false ? '\n      recordSnapshot: false,' : ''}
      ${handler.missingRoute ? `missingRoute: ${JSON.stringify(handler.missingRoute)},` : ''}
      ${handler.initializeSource ? `initialize: (${handler.initializeSource}),` : ''}
      handler: async (model, input, context) => {
        ${eventDeclarations}
        ${modelDeclarations}
        ${commandDeclarations}
        ${handler.beforeCommit ? 'const __archimancyRunBeforeCommit = runApplicationModelBeforeCommit;' : ''}
        ${beforeCommit}
        return (${handler.handlerSource})(model, input, context);
      },
    })`;
    });
    operationEntries.push(
      `${JSON.stringify(transaction.taskHandlerId)}: Object.freeze([${sources.join(',\n')}])`,
    );
    const handles = candidates.map((operation) => {
      const commandId = `${operation.command.contract.name}.${operation.command.contract.version}`;
      const operationName = workflowModelOperationName(
        operation.command,
        operation.model.name,
      );
      return `${JSON.stringify(operation.alias)}: createApplicationFunctionNativeOperationHandle({
        operation: Object.freeze({ apiVersion: 'archimancy.operation/v1alpha1', kind: 'applicationOperation', id: ${JSON.stringify(operation.authority.operationId)}, model: ${JSON.stringify(operation.model.name)}, name: ${JSON.stringify(operationName)}, operation: ${JSON.stringify(workflowNestedModelOperation(operation.command, operation.model.name))}, transport: 'command' }),
        command: Object.freeze({ id: ${JSON.stringify(commandId)} }),
        key: (${operation.handler.key.source}),
        ${operation.handler.idempotencyKey ? `idempotencyKey: (${operation.handler.idempotencyKey.source}),` : ''}
      })`;
    });
    operationHandleEntries.push(
      `${JSON.stringify(transaction.taskHandlerId)}: Object.freeze({${handles.join(',\n')}})`,
    );
    commandEntries.push(
      `${JSON.stringify(transaction.taskHandlerId)}: Object.freeze(${emitJson(operations.map(({ command }) => nestedApplicationCommandDefinition(command)))})`,
    );
  }
  return `${[...imports].sort().join('\n')}
const functionNativeTaskOperations = Object.freeze({
  ${operationEntries.join(',\n  ')}
});
const functionNativeTaskOperationHandles = Object.freeze({
  ${operationHandleEntries.join(',\n  ')}
});
const functionNativeTaskCommands = Object.freeze({
  ${commandEntries.join(',\n  ')}
});`;
}

function workflowModelOperationName(
  command: ApplicationCommandNode,
  modelName: string,
): string {
  const prefix = `models.${modelName}.`;
  if (!command.contract.name.startsWith(prefix)) {
    throw new Error(
      `Workflow operation command ${command.contract.name} is not owned by model ${modelName}.`,
    );
  }
  const name = command.contract.name.slice(prefix.length);
  if (!name) throw new Error(`Workflow operation for model ${modelName} has no name.`);
  return name;
}

function workflowNestedModelOperation(
  command: ApplicationCommandNode,
  modelName: string,
): 'create' | 'update' | 'delete' | 'custom' {
  const name = workflowModelOperationName(command, modelName);
  if (name === 'create' || name === 'update' || name === 'delete') return name;
  return 'custom';
}

function functionNativeTaskCallbackBindingEntries(
  transaction: WorkflowFunctionNativeTransactionContract | undefined,
  operationAliases: ReadonlySet<string>,
): readonly { readonly path: string; readonly value: string }[] {
  if (!transaction) return [];
  return functionNativeTaskRuntimeBindingEntries(transaction, operationAliases)
    .map(({ identifier }) => ({
      path: identifier,
      value: `functionNativeTaskBindings(${JSON.stringify(transaction.taskHandlerId)})[${JSON.stringify(identifier)}]`,
    }));
}

function functionNativeTaskRuntimeBindingEntries(
  transaction: WorkflowFunctionNativeTransactionContract,
  operationAliases?: ReadonlySet<string>,
): readonly { readonly identifier: string; readonly expression: string }[] {
  return lowerFunctionNativeTransactionBindings({
    owner: `Function-native workflow task ${transaction.taskHandlerId}`,
    modelBindings: transaction.modelBindings,
    eventBindings: transaction.eventBindings,
    ...(operationAliases ? { operationAliases, deleteAliasCollisionPolicy: 'all' } : {}),
    modelExpression: (model, method) =>
      `functionNativeModelHandle(${JSON.stringify(model.name)})[${JSON.stringify(method)}]`,
    eventExpression: (event) =>
      `createApplicationFunctionNativeEventHandle(${JSON.stringify(`${event.contract.name}.${event.contract.version}`)}, { payload: { kind: 'jsonSchema', ref: { kind: 'jsonSchema', uri: ${JSON.stringify(`generated:${event.name}.payload`)} }, schema: ${JSON.stringify(event.contract.payload.jsonSchema)} } }).emit`,
  });
}

/** The delete commands a task's model handles run (a model reached through a captured record). */
function workflowTaskDeletes(contract: WorkflowContract, taskHandlerId: string) {
  const handler = contract.graph.nodes.find(node => node.id === taskHandlerId);
  const transaction = handler?.kind === 'taskHandler' ? handler.functionNativeTransaction : undefined;
  return transaction
    ? functionNativeDeleteRegistrations(contract.graph, () => compileApplicationOperationCatalog(contract.graph), `Workflow task ${taskHandlerId}`, transaction)
    : [];
}

/** Every task's delete commands, once each, as the worker's one nested operation list. */
function workflowDeletes(contract: WorkflowContract) {
  return functionNativeDeleteOperationList((contract.functionNativeTransactions ?? []).map(({ taskHandlerId }) => workflowTaskDeletes(contract, taskHandlerId)));
}

function generatedWorkflowFunctionNativeTransactions(
  contract: WorkflowContract,
  emitJson: (value: unknown) => string = JSON.stringify,
): string {
  const transactions = contract.functionNativeTransactions ?? [];
  if (transactions.length === 0) return '';
  const deletes = workflowDeletes(contract);
  const entries = transactions.map((transaction) =>
    `${JSON.stringify(transaction.taskHandlerId)}: Object.freeze({
      mode: ${JSON.stringify(transaction.mode)},
      ${workflowTaskDeletes(contract, transaction.taskHandlerId).length > 0 ? `deleteOperations: ${functionNativeDeleteOperationsSource(workflowTaskDeletes(contract, transaction.taskHandlerId), [{ variable: 'workflowNativeDeleteOperations', list: deletes }])},` : ''}
      lifecycleEvents: ${emitJson(transaction.lifecycleEvents)},
      writeModels: ${emitJson(transaction.writeModels)},
      model: Object.freeze(${emitJson(transaction.primaryModel.runtime)}),
      models: Object.freeze(${emitJson(
        transaction.models.map((model) => model.runtime),
      )}),
      outbox: Object.freeze(${emitJson(
        transaction.outbox.map((event) => functionNativeEventDefinition(event)),
      )}),
      commands: functionNativeTaskCommands[${JSON.stringify(transaction.taskHandlerId)}] ?? Object.freeze([]),
      operations: functionNativeTaskOperations[${JSON.stringify(transaction.taskHandlerId)}] ?? Object.freeze([]),
      bindings: Object.freeze({
${functionNativeTaskRuntimeBindingEntries(transaction).map((entry) => `        ${JSON.stringify(entry.identifier)}: ${entry.expression},`).join('\n')}
      }),
      databaseUrl: requiredEnv(${JSON.stringify(
        transaction.primaryModel.runtime.connectionEnvName,
      )}),
    })`
  );
  return `${deletes.length > 0 ? `${deletes.some(({ handler }) => handler.beforeCommit) && !contract.operationEffects?.operations.some(({ handler }) => Boolean(handler.beforeCommit)) ? "import { runApplicationModelBeforeCommit } from '@archimancy/archimancy/processor-runtime';\n" : ''}${generatedApplicationNativeOperationsSource(contract.graph, { database: functionNativeDeleteDatabase(deletes) }, deletes, 'workflowNativeDeleteOperations', emitJson)}\n` : ''}const functionNativeTaskTransactions = Object.freeze({
  ${entries.join(',\n  ')}
});

function functionNativeModelHandle(name) { return createApplicationNativeModelHandle(name); }
function functionNativeTaskBindings(handlerId) {
  const transaction = functionNativeTaskTransactions[handlerId];
  if (!transaction) throw new Error('No function-native transaction was declared for task handler ' + handlerId + '.');
  return transaction.bindings;
}
function functionNativeTaskReadClients(handlerId, context, transportedMetadata) {
  const transaction = functionNativeTaskTransactions[handlerId];
  if (!transaction) throw new Error('No function-native read scope was declared for task handler ' + handlerId + '.');
  return applicationPostgresModelReadClients(
    transaction.databaseUrl,
    transaction.models,
    metadata(context, 'task', transportedMetadata).trustedContext,
  );
}
function functionNativeTaskCommandContext(delivery, principal) {
  const inherited = delivery.trustedContext;
  if (!principal) return inherited;
  const trustedValues = inherited?.values ?? principal.trustedContext ?? {};
  const base = Object.freeze({
    ...inherited,
    values: trustedValues,
    digest: inherited?.digest ?? principal.trustedContextDigest,
    changeScopes: inherited?.changeScopes ?? applicationRelationalChangeScopes({
      values: trustedValues,
      digestSecret: requiredEnv('ARCHIMANCY_TASK_OPERATION_CONTEXT_SECRET'),
    }),
  });
  return Object.freeze({
    ...base,
    values: Object.freeze({
      ...trustedValues,
      ...applicationCommandPrincipalValues(principal),
    }),
  });
}
function functionNativeTaskRuntime(handlerId, context, principal, transportedMetadata, input) {
  const nativeSubmittedInput = canonicalJsonV1Value(input);
  const transaction = functionNativeTaskTransactions[handlerId];
  if (!transaction) throw new Error('No function-native transaction was declared for task handler ' + handlerId + '.');
  const delivery = metadata(context, 'task', transportedMetadata);
  const commandContext = functionNativeTaskCommandContext(delivery, principal);
  const durableId = handlerId + ':' + delivery.invocationId;
  return functionNativePostgresModelTransactionRuntime(() => ({
      bindingId: handlerId,
      model: transaction.model,
      models: transaction.models,
      outbox: transaction.outbox,
      lifecycleEvents: transaction.lifecycleEvents,
      writeModels: transaction.writeModels,
      commands: transaction.commands,
      atomicOperations: transaction.operations,
      ...(transaction.deleteOperations ? { deleteOperations: transaction.deleteOperations } : {}),
      databaseUrl: transaction.databaseUrl,
      delivery: {
        id: durableId,
        idempotencyKey: handlerId + ':' + delivery.idempotencyKey,
        input: nativeSubmittedInput,
        correlationId: delivery.correlationId ?? durableId,
        causationId: delivery.causationId ?? delivery.invocationId,
        attempt: delivery.attempt,
        ...(commandContext ? { context: commandContext } : {}),
      },
  }));
}`;
}

function functionNativeEventDefinition(
  event: WorkflowFunctionNativeTransactionContract['outbox'][number],
): object {
  return {
    kind: 'archimancyEvent',
    id: event.name,
    name: event.contract.name,
    version: event.contract.version,
    payload: {
      kind: 'jsonSchema',
      ref: {
        kind: 'jsonSchema',
        uri: `generated:${event.name}.payload`,
      },
      schema: event.contract.payload.jsonSchema,
    },
  };
}

/** Local development members: the worker's task handlers it can replace in
 * place, by handler id. Selected only while Local member emission is on. */
export function localWorkflowTaskMembers(contract: WorkflowContract, executionTarget: ApplicationRuntimeExecutionTarget, qualification: boolean) {
  if (executionTarget !== 'local' || qualification || !localQueryMemberEmissionSelected()) return new Map<string, LocalWorkerMember>();
  return new Map(contract.tasks.flatMap(({ handler }) => {
    const member = localWorkerMember(contract.worker.id, handler, contract.graph);
    return member ? [[handler.id, member] as const] : [];
  }));
}

export function generatedHandlerModule(
  handler: ApplicationTaskHandlerNode | ApplicationWorkflowHandlerNode,
  capabilityNames: readonly string[] = [],
  memberImports = false,
  modelBindingNames?: Readonly<Record<string, string>>,
): string {
  return generatedCallbackFactoryModule({
    ...generatedHandlerModuleOptions(handler, capabilityNames, modelBindingNames),
    ...(memberImports ? { memberImports } : {}),
  });
}

/** The handler module's factory options, shared with in-place Local replacement. */
export function generatedHandlerModuleOptions(
  handler: ApplicationTaskHandlerNode | ApplicationWorkflowHandlerNode,
  capabilityNames: readonly string[] = [],
  modelBindingNames?: Readonly<Record<string, string>>,
): GeneratedCallbackFactoryModuleOptions {
  const providerBindingPaths = handler.kind === 'taskHandler'
    ? (handler.providerBindings ?? []).flatMap((binding) =>
        binding.operation || binding.privateRuntime ? [binding.identifier] : [])
    : [];
  const providerBindingRoots = providerBindingPaths
    .map((identifier) => identifier.split('.')[0])
    .filter((identifier): identifier is string => Boolean(identifier));
  const tokenProviderBindings = handler.kind === 'taskHandler'
    ? (handler.providerBindings ?? []).filter(
        (binding) =>
          binding.projection === 'token'
          && !binding.operation
          && !binding.privateRuntime,
      )
    : [];
  const tokenProviderIdentifiers = tokenProviderBindings.map(
    (binding) => binding.identifier,
  );
  const taskCapabilityNames = handler.kind === 'taskHandler'
    ? capabilityNames.filter((name) => /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(name))
    : [];
  const ordinaryBindingPaths = handler.kind === 'taskHandler'
    ? [
        ...(handler.operations ?? []).map((binding) => binding.alias),
        ...(handler.queries ?? []).map((binding) => binding.alias),
        ...(handler.projections ?? []).map((binding) => binding.alias),
        ...(handler.objects ?? []).map((binding) => binding.alias),
        ...(handler.actors ?? []).map((binding) => binding.alias),
        ...(handler.childWorkflowBindings ?? []).map((binding) => binding.alias),
        ...(handler.feedBindings ?? []).map((binding) => binding.alias),
        ...(handler.signalBindings ?? []).map((binding) => binding.alias),
        ...((handler.signalBindings?.length ?? 0) > 0 ? ['workflow'] : []),
        ...(handler.functionNativeTransaction?.modelBindings ?? []).map(
          (binding) => binding.identifier,
        ),
        ...(handler.functionNativeTransaction?.eventBindings ?? []).map(
          (binding) => binding.identifier,
        ),
      ]
    : [
        ...handler.taskBindings.map((binding) => binding.alias),
        ...handler.childWorkflowBindings.map((binding) => binding.alias),
        ...(handler.signalBindings ?? []).map((binding) => binding.alias),
        ...((handler.signalBindings?.length ?? 0) > 0 ? ['workflow'] : []),
      ];
  const injectedIdentifiers = [
    ...taskCapabilityNames,
    ...tokenProviderIdentifiers,
    ...providerBindingRoots,
    ...ordinaryBindingPaths,
  ]
    .map((identifier) => identifier.split('.')[0] ?? identifier)
    .filter(
      (identifier, index, values) =>
        /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(identifier)
        && values.indexOf(identifier) === index,
    );
  const injectedBindingPaths = [
    ...taskCapabilityNames.map((name) => `${name}.name`),
    ...tokenProviderBindings.flatMap((binding) => {
      const qualification = tokenProviderQualification(binding);
      return [
        `${binding.identifier}.name`,
        ...(qualification ? [`${binding.identifier}.qualification`] : []),
      ];
    }),
    ...providerBindingPaths,
    ...ordinaryBindingPaths,
  ].filter(
    (path, index, values) => Boolean(path) && values.indexOf(path) === index,
  );
  const replacedCapturedIdentifiers = providerBindingRoots.filter(
    (identifier, index, values) =>
      values.indexOf(identifier) === index
      && capturedApplicationInjectFacade(
        handler.handlerDependencies?.source,
        identifier,
      ),
  );
  const eventBindingPaths = handler.kind === 'taskHandler'
    ? (handler.functionNativeTransaction?.eventBindings ?? []).map((binding) => binding.identifier)
    : [];
  return {
    source: handler.handlerSource,
    ...(handler.handlerDependencies
      ? { dependencies: handler.handlerDependencies }
      : {}),
    injectedIdentifiers,
    injectedBindingPaths,
    ...(modelBindingNames ? { modelBindingNames } : {}),
    ...(eventBindingPaths.length > 0 ? { eventBindingPaths } : {}),
    replacedCapturedIdentifiers,
    exportName: 'createHandler',
  };
}

export function generatedSagaHandlerModule(handler: ApplicationSagaNode): string {
  return generatedCallbackFactoryModule({
    source: handler.handlerSource,
    ...(handler.handlerDependencies
      ? { dependencies: handler.handlerDependencies }
      : {}),
    injectedIdentifiers: [],
    exportName: 'createHandler',
  });
}

interface WorkflowTaskProviderRuntimeOperation {
  readonly binding: ApplicationCallableProviderBinding;
  readonly runtime: ApplicationCallableProviderRuntimeOperation;
  readonly variable: string;
}

function tokenProviderQualification(
  binding: ApplicationCallableProviderBinding,
): Readonly<Record<string, unknown>> | undefined {
  const candidate: unknown = Reflect.get(binding.provider, 'qualification');
  if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) {
    return undefined;
  }
  return Object.fromEntries(Object.entries(candidate));
}

function workflowTaskTokenProviderBindings(
  handler: ApplicationTaskHandlerNode,
  capabilityBindingPaths: ReadonlySet<string>,
): readonly { readonly path: string; readonly value: string }[] {
  return (handler.providerBindings ?? []).flatMap((binding) => {
    if (
      binding.projection !== 'token'
      || binding.operation
      || binding.privateRuntime
      || capabilityBindingPaths.has(binding.identifier)
    ) {
      return [];
    }
    const qualification = tokenProviderQualification(binding);
    const token = {
      name: binding.provider.interface,
      ...(qualification ? { qualification } : {}),
    };
    return [{
      path: binding.identifier,
      value: `Object.freeze(${JSON.stringify(token)})`,
    }];
  });
}

function workflowTaskProviderRuntimeOperations(
  handler: ApplicationTaskHandlerNode,
): readonly WorkflowTaskProviderRuntimeOperation[] {
  return (handler.providerBindings ?? []).flatMap((binding) => {
    // Selected private constructors are hydrated in this workload. Their
    // callable leaves are rebound below rather than imported as public static
    // provider operations.
    if (binding.privateRuntime) return [];
    if (!binding.operation) return [];
    const runtime = binding.operation.runtime;
    if (!runtime) {
      throw new Error(
        `Workflow task ${handler.id} provider binding ${binding.identifier} has no public static runtime operation. Define the operation in the provider runtime contract; generated workflow workers never replay authoring-time provider selection.`,
      );
    }
    assertGeneratedWorkerProviderOperation(binding, `Workflow task ${handler.id}`);
    if (
      !/^(?:@[a-z0-9][a-z0-9._-]*\/[a-z0-9][a-z0-9._/-]*|[a-z0-9][a-z0-9._/-]*)$/u.test(
        runtime.module,
      )
      || runtime.module.includes('..')
      || !/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(runtime.export)
    ) {
      throw new Error(
        `Workflow task ${handler.id} provider binding ${binding.identifier} has an invalid public runtime export ${runtime.module}#${runtime.export}.`,
      );
    }
    const segments = binding.identifier.split('.');
    if (
      segments.length === 0
      || segments.some(
        (segment) => !/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(segment),
      )
    ) {
      throw new Error(
        `Workflow task ${handler.id} provider binding ${binding.identifier} is not a static JavaScript binding path.`,
      );
    }
    return [{
      binding,
      runtime,
      variable: `providerOperation_${createHash('sha256')
        .update(`${runtime.module}\0${runtime.export}`)
        .digest('hex')
        .slice(0, 12)}`,
    }];
  });
}

export async function writeWorkflowPrivateProviderModules(
  directory: string,
  contract: Pick<WorkflowContract, 'privateProviderEffects'>,
): Promise<readonly WorkflowGeneratedInput[]> {
  return settleCompilerEmissions(Object.entries(workflowPrivateProviderModules(contract)),
    async ([file, source]) => writeWorkflowGeneratedInput(join(directory, file), source));
}

/** Generated constructor modules for hosts that own an in-memory file map. */
export function workflowPrivateProviderModules(
  contract: Pick<WorkflowContract, 'privateProviderEffects'>,
): Readonly<Record<string, string>> {
  return Object.fromEntries(
    (contract.privateProviderEffects?.providers ?? []).flatMap((provider) =>
      provider.branches.flatMap((branch) => {
        if (branch.callbackRuntime) {
          if (branch.runtime || branch.postgres.length) throw new Error('Captured callback leaf cannot carry private constructor obligations.');
          const callbacks = branch.callbackRuntime.callbacks;
          const files = callbacks.map(({ operation, callback }) => {
            const file = privateProviderCallbackModuleFile(provider.provider.id, branch.variant, operation);
            return [file, generatedCallbackFactoryModule({ source: callback.source,
              ...(callback.dependencies ? { dependencies: callback.dependencies } : {}),
              injectedIdentifiers: [], exportName: 'createCallback' })] as const;
          });
          const imports = files.map(([file], index) => `import { createCallback as callback${index} } from ${JSON.stringify('./' + file)};`).join('\n');
          const methods = callbacks.map(({ operation }, index) => `${JSON.stringify(operation)}: callback${index}()`).join(', ');
          const mode = branch.callbackRuntime.authenticationMode
            ? `authenticationMode: ${JSON.stringify(branch.callbackRuntime.authenticationMode)}, ` : '';
          return [...files,
            [privateProviderConstructorModuleFile(provider.provider.id, branch.variant),
              `${imports}\nexport function createConstructor() { return async () => Object.freeze({ kind: 'identity-provider', ${mode}${methods} }); }\n`] as const,
            [privateProviderValidatorModuleFile(provider.provider.id, branch.variant), generatedCallbackFactoryModule({
              source: branch.callbackRuntime.validate.source,
              ...(branch.callbackRuntime.validate.dependencies ? { dependencies: branch.callbackRuntime.validate.dependencies } : {}),
              injectedIdentifiers: [], exportName: 'createValidator' })] as const,
          ];
        }
        if (!branch.runtime) return [];
        return [
          [
            privateProviderConstructorModuleFile(
              provider.provider.id,
              branch.variant,
            ),
            generatedCallbackFactoryModule({
              source: branch.runtime.construct.source,
              ...(branch.runtime.construct.dependencies
                ? { dependencies: branch.runtime.construct.dependencies }
                : {}),
              injectedIdentifiers: [],
              exportName: 'createConstructor',
            }),
          ],
          [
            privateProviderValidatorModuleFile(
              provider.provider.id,
              branch.variant,
            ),
            generatedCallbackFactoryModule({
              source: branch.runtime.validate.source,
              ...(branch.runtime.validate.dependencies
                ? { dependencies: branch.runtime.validate.dependencies }
                : {}),
              injectedIdentifiers: [],
              exportName: 'createValidator',
            }),
          ],
        ] as const;
      }),
    ),
  );
}

/**
 * Generated helper: `context.sleep` takes the duration forms authors write ("15s", "15000ms", "1h30m", "1.5s") and
 * hands the engine its whole-second form ("1h30m5s"). The engine's own grammar has no milliseconds, so a sub-second
 * remainder rounds up to the next second; zero or a malformed duration is a non-retryable error naming the form.
 * Written without backslashes so the template can carry it verbatim.
 */
export const workflowSleepDurationHelperSource = `function workflowSleepDuration(duration) {
  const units = { ms: 0.001, s: 1, m: 60, h: 3600, d: 86400 };
  const text = typeof duration === 'string' ? duration.trim() : '';
  const parts = /^([0-9]+([.][0-9]+)?(ms|s|m|h|d))+$/.test(text) ? text.match(/[0-9]+([.][0-9]+)?(ms|s|m|h|d)/g) : null;
  let seconds = 0;
  for (const part of parts ?? []) {
    const unit = part.endsWith('ms') ? 'ms' : part.slice(-1);
    seconds += Number(part.slice(0, part.length - unit.length)) * units[unit];
  }
  const whole = Math.ceil(seconds - 1e-9);
  if (!parts || !(whole >= 1)) {
    throw new NonRetryableError('archimancy-workflow-sleep-duration: expected a positive duration such as "15s", "15000ms", "10m" or "1h30m5s"');
  }
  const hours = Math.floor(whole / 3600), minutes = Math.floor((whole % 3600) / 60), rest = whole % 60;
  return (hours ? hours + 'h' : '') + (minutes ? minutes + 'm' : '') + (rest || (!hours && !minutes) ? rest + 's' : '');
}`;

const workflowSleepDurationMsHelperSource = `function workflowSleepDurationMs(duration) {
  const units = { ms: 1, s: 1_000, m: 60_000, h: 3_600_000, d: 86_400_000 };
  const text = typeof duration === 'string' ? duration.trim() : '';
  const parts = /^([0-9]+([.][0-9]+)?(ms|s|m|h|d))+$/.test(text) ? text.match(/[0-9]+([.][0-9]+)?(ms|s|m|h|d)/g) : null;
  let ms = 0;
  for (const part of parts ?? []) {
    const unit = part.endsWith('ms') ? 'ms' : part.slice(-1);
    ms += Number(part.slice(0, part.length - unit.length)) * units[unit];
  }
  if (!parts || !(ms > 0) || !Number.isFinite(ms)) {
    throw new NonRetryableError('archimancy-workflow-sleep-duration: expected a positive duration such as "15s", "15000ms", "10m" or "1h30m5s"');
  }
  return Math.max(1, Math.round(ms));
}`;

export function nestedCallbackBindingsSource(
  entries: readonly { readonly path: string; readonly value: string }[],
): string {
  return nestedApplicationCallbackObjectSource(entries, {
    validateOwner: 'Generated callback binding',
    rejectDuplicateValues: true,
    allowHyphenatedRoot: true,
  });
}

export function privateProviderBindingSource(
  contract: Pick<WorkflowContract, 'privateProviderEffects'>,
  binding: NonNullable<ApplicationTaskHandlerNode['providerBindings']>[number],
): string | undefined {
  if (!binding.privateRuntime) return undefined;
  const provider = contract.privateProviderEffects?.providers.find(
    (candidate) => candidate.provider.id === binding.provider.nodeId
      || candidate.providerNodeIds?.includes(binding.provider.nodeId),
  );
  if (!provider) {
    throw new Error(
      `Workflow task provider binding ${binding.identifier} has no managed private runtime for ${binding.provider.nodeId}.`,
    );
  }
  const implementation = privateProviderRuntimeVariable(provider.provider.id);
  if (binding.operation) {
    const segments = binding.operation.member.split('.');
    if (segments.length === 0 || segments.some((segment) =>
      !/^[A-Za-z_$][A-Za-z0-9_$]*$/u.test(segment))) {
      throw new Error(
        `Managed private provider ${binding.provider.nodeId} operation ${JSON.stringify(binding.operation.member)} is not a static JavaScript property path.`,
      );
    }
    const receiver = segments.slice(0, -1).reduce(
      (value, segment) => `${value}[${JSON.stringify(segment)}]`,
      implementation,
    );
    const member = segments.at(-1);
    return `(...args) => {
      const receiver = ${receiver};
      const operation = receiver?.[${JSON.stringify(member)}];
      if (typeof operation !== 'function') {
        throw new Error(${JSON.stringify(`Managed private provider ${binding.provider.nodeId} does not implement ${binding.operation.member} for the selected profile.`)});
      }
      return Reflect.apply(operation, receiver, args);
    }`;
  }
  if (binding.projection === 'implementation') return implementation;
  if (binding.projection === 'binding') {
    return `Object.freeze({ kind: 'applicationProvider', implementation: ${implementation} })`;
  }
  throw new Error(
    `Workflow task provider binding ${binding.identifier} must capture the provider implementation or binding.`,
  );
}

export function generatedOperationPrincipalModule(handler: ApplicationTaskHandlerNode): string {
  if (!handler.operationPrincipalSource) throw new Error(`Workflow task ${handler.id} has no operation-principal source.`);
  const dependencies = handler.operationPrincipalDependencies?.source
    ? absoluteDependencyImports(handler.operationPrincipalDependencies.source, handler.operationPrincipalDependencies.resolveDir)
    : '';
  return `${dependencies}${dependencies ? '\n\n' : ''}export const principal = (${handler.operationPrincipalSource});\n`;
}

/** @internal Source selection only, never an identity/credential or closure
 * proof. Captured callback leaves have no constructor/runtime, PostgreSQL or
 * private-provider dependency obligations. Actual callback imports still face
 * the unchanged final module/location screen and all selected-owner checks. */
export function privateProviderEffectsUseOnlyCapturedCallbacks(effects: WorkflowContract['privateProviderEffects']): boolean {
  const providers=effects?.providers??[];
  return providers.length>0&&providers.every(provider=>!(provider.dependencies?.length)
    &&provider.branches.length>0&&provider.branches.every(branch=>branch.runtime===undefined
      &&branch.callbackRuntime?.kind==='captured-identity-callbacks'&&branch.postgres.length===0));
}

type PrivateProviderSourceContract = Pick<WorkflowContract, 'privateProviderEffects'> & {
  readonly worker: { readonly deployment: { readonly taskSlots: number } };
};

export function generatedWorkflowPrivateProviderRuntime(
  contract: PrivateProviderSourceContract,
  artifact?: Pick<ApplicationRuntimeArtifact, 'role' | 'nodeId'> | null,
): string {
  const { imports, initialization } = generatedWorkflowPrivateProviderSource(contract, artifact);
  return [imports, initialization].filter(Boolean).join('\n');
}

/** Keep static module imports outside an explicitly started gateway. */
export function generatedWorkflowPrivateProviderSource(
  contract: PrivateProviderSourceContract,
  artifact?: Pick<ApplicationRuntimeArtifact, 'role' | 'nodeId'> | null,
  queryFileModule = false,
): { readonly imports: string; readonly initialization: string } {
  const providers = contract.privateProviderEffects?.providers ?? [];
  if (providers.length === 0) {
    return { imports: '', initialization: 'const providerPrivateSqlClients = [];' };
  }
  const declarations = providers.map((provider) => {
    const assemblyProfile = provider.assemblyProfile;
    if (assemblyProfile && (provider.selectedBy !== 'deployment.profile'
      || !provider.implementationId || assemblyProfile.implementationId !== provider.implementationId
      || [assemblyProfile.application, assemblyProfile.name, assemblyProfile.digest,
        assemblyProfile.implementationId].some(value => typeof value !== 'string' || !value)
      || provider.branches.some(branch => branch.variant !== assemblyProfile.name))) {
      throw new Error('Managed private provider selected assembly context does not match its implementation branch.');
    }
    const privateDependencies = (provider.dependencies ?? []).map((dependency) => {
      const selected = providers.find((candidate) =>
        candidate.implementationId === dependency.implementationId);
      if (!selected) {
        throw new Error(`Managed private provider ${provider.provider.id} dependency ${dependency.slot} has no selected private implementation.`);
      }
      const operations = dependency.operations.map((operation) =>
        `${JSON.stringify(operation)}: privateProviderOperationReference(${privateProviderRuntimeVariable(selected.provider.id)}, ${JSON.stringify(operation)}, ${JSON.stringify(`${provider.provider.id}.${dependency.slot}.${operation}`)})`);
      return `${JSON.stringify(dependency.slot)}: Object.freeze({ ${operations.join(', ')} })`;
    }).join(', ');
    const branches = provider.branches.map((branch) => {
      if (branch.callbackRuntime) {
        if (branch.runtime || branch.postgres.length) throw new Error('Captured callback leaf has private constructor obligations.');
        const construct = privateProviderBranchVariable(provider.provider.id, branch.variant, 'construct');
        const validate = privateProviderBranchVariable(provider.provider.id, branch.variant, 'validate');
        return `case ${JSON.stringify(branch.variant)}: {
          const implementation = await observePrivateProviderStartup('private-constructor', () => ${construct}()());
          if (!observePrivateProviderValidation(() => ${validate}()(implementation))) throw Object.assign(new Error(${JSON.stringify(`Provider ${provider.provider.id} captured identity callbacks violate the selected contract.`)}), { code: 'ARCHIMANCY_PRIVATE_PROVIDER_VALIDATION_REJECTED' });
          return Object.freeze(implementation);
        }`;
      }
      if (!branch.runtime) {
        return `case ${JSON.stringify(branch.variant)}: return undefined;`;
      }
      const credentialRuntime = branch.runtime;
      const credentials = credentialRuntime.credentials.map((credential) => {
        const native = nativePrivateCredentialReference(provider.implementationId, credentialRuntime, credential.alias, artifact);
        return native
          ? `${JSON.stringify(credential.alias)}: await observePrivateProviderStartup('credential-read', () => requiredNativePrivateProviderCredential(${JSON.stringify(native)}))`
          : `${JSON.stringify(credential.alias)}: await observePrivateProviderStartup('credential-read', () => requiredPrivateProviderFile(${JSON.stringify(privateProviderMountPath(provider.provider.id, 'credentials', credential.alias))}, ${JSON.stringify(`${provider.provider.id}.${branch.variant} credential ${credential.alias}`)}))`;
      }).join(', ');
      // Metadata for already-built bytes cannot claim a new native file reader.
      const configurationFile = nativePrivateConfigurationFileReference(provider.implementationId, branch.runtime, artifact !== null);
      const configuration = (branch.runtime.configuration ?? []).map((entry) => nativePrivateConfigurationSlotAbsent(provider.implementationId, entry.alias)
        ? `${JSON.stringify(entry.alias)}: undefined`
        : configurationFile
        ? `${JSON.stringify(entry.alias)}: await observePrivateProviderStartup('configuration-read', () => privateProviderConfigurationFromFile(${JSON.stringify(nativePrivateConfigurationFileMember(configurationFile))}, ${JSON.stringify(configurationFile.digest)}, ${JSON.stringify(provider.implementationId)}, ${JSON.stringify(entry.alias)}, ${JSON.stringify(entry.reference)}, ${JSON.stringify(entry.valueType)}))`
        : `${JSON.stringify(entry.alias)}: privateProviderConfiguration(${JSON.stringify(entry.reference)}, ${JSON.stringify(entry.valueType)}, ${entry.required ? 'true' : 'false'}, ${JSON.stringify(entry.default)})`).join(', ');
      const postgresBindings = branch.postgres.map((dependency) => {
        if (dependency.runtimeConnection) {
          return `${JSON.stringify(dependency.alias)}: await observePrivateProviderStartup('postgres-binding', () => createPrivateProviderPostgresFromEnvironment(${JSON.stringify(dependency.runtimeConnection.environmentName)}, ${JSON.stringify(dependency.database)}, ${JSON.stringify(`${provider.provider.id}.${branch.variant} PostgreSQL ${dependency.alias}`)}))`;
        }
        const path = privateProviderMountPath(
          provider.provider.id,
          'postgres',
          dependency.alias,
        );
        return `${JSON.stringify(dependency.alias)}: await observePrivateProviderStartup('postgres-binding', () => createPrivateProviderPostgres(${JSON.stringify(path)}, ${JSON.stringify(dependency.database)}, ${JSON.stringify(`${provider.provider.id}.${branch.variant} PostgreSQL ${dependency.alias}`)}))`;
      }).join(', ');
      const construct = privateProviderBranchVariable(
        provider.provider.id,
        branch.variant,
        'construct',
      );
      const validate = privateProviderBranchVariable(
        provider.provider.id,
        branch.variant,
        'validate',
      );
      const runtimeSecrets = runtimeSecretReaderEntries(contract.privateProviderEffects, provider, branch.runtime);
      return `case ${JSON.stringify(branch.variant)}: {
        const runtime = Object.freeze({
          ${runtimeSecrets ? `runtimeSecrets: Object.freeze({ ${runtimeSecrets} }),` : ''}
          credentials: Object.freeze({ ${credentials} }),
          configuration: Object.freeze({ ${configuration} }),
          parameters: Object.freeze(${JSON.stringify(branch.runtime.parameters ?? {})}),
          ${assemblyProfile ? `assemblyProfile: Object.freeze(${JSON.stringify(assemblyProfile)}),` : ''}
          postgres: Object.freeze({ ${postgresBindings} }),
          providers: Object.freeze({ ${privateDependencies} }),
        });
        let implementation;
        try { implementation = await observePrivateProviderStartup('private-constructor', () => ${construct}()(runtime)); }
        catch (cause) { throw Object.assign(new Error(${JSON.stringify(`Provider ${provider.provider.id}.${branch.variant} private runtime construction failed.`)}, { cause }), { code: 'ARCHIMANCY_PRIVATE_PROVIDER_CONSTRUCTION_FAILED' }); }
        if (!observePrivateProviderValidation(() => ${validate}()(implementation))) {
          throw Object.assign(new Error(${JSON.stringify(`Provider ${provider.provider.id}.${branch.variant} runtime constructor returned an implementation that violates its versioned contract.`)}), { code: 'ARCHIMANCY_PRIVATE_PROVIDER_VALIDATION_REJECTED' });
        }
        return Object.freeze(implementation);
      }`;
    }).join('\n');
    return `const ${privateProviderRuntimeVariable(provider.provider.id)} = await (async () => {
      const variant = requiredEnv('ARCHIMANCY_PROFILE_VARIANT');
      switch (variant) {
        ${branches}
        default: throw Object.assign(new Error(${JSON.stringify(`Provider ${provider.provider.id} has no runtime branch for the selected profile variant `)} + JSON.stringify(variant)), { code: 'ARCHIMANCY_PRIVATE_PROVIDER_VARIANT_UNAVAILABLE' });
      }
    })();`;
  }).join('\n');
  const startup = `async function observePrivateProviderStartup(family, operation) {
  try { globalThis[Symbol.for('archimancy.internal.startup-phase/v1')]?.(family + '-pending'); } catch {}
  const value = await operation();
  try { globalThis[Symbol.for('archimancy.internal.startup-phase/v1')]?.(family + '-completed'); } catch {}
  return value;
}
function observePrivateProviderValidation(operation) {
  try { globalThis[Symbol.for('archimancy.internal.startup-phase/v1')]?.('private-validation-pending'); } catch {}
  const value = operation();
  try { globalThis[Symbol.for('archimancy.internal.startup-phase/v1')]?.('private-validation-completed'); } catch {}
  return value;
}`;
  if (privateProviderEffectsUseOnlyCapturedCallbacks(contract.privateProviderEffects)) {
    // Preserve the exact selected constructors, validators and variant switch.
    // Do not emit an unused ambient file/SQL helper library into these leaves.
    return { imports: '', initialization: `${startup}
const providerPrivateSqlClients = [];
const privateProviderFileWatches = new Map();
${declarations}` };
  }
  const usesRuntimeSecrets = providers.some(provider => provider.branches.some(branch =>
    branch.runtime && runtimeSecretReaderEntries(contract.privateProviderEffects, provider, branch.runtime)));
  const usesPrivatePostgres = usesRuntimeSecrets || providers.some(provider => provider.branches.some(branch => branch.postgres.length > 0));
  const runtimeSecretImport = usesRuntimeSecrets
    ? "import { createApplicationRuntimeSecretReader, createFileApplicationRuntimeSecretKeyCustody, createPostgresApplicationRuntimeSecretVault, startApplicationRuntimeSecretCustodian } from '@archimancy/operations';\nimport { listenApplicationPostgresChannel } from '@archimancy/runtime-postgres/sql';\nimport { normalizeSchema as normalizeRuntimeSecretSchema } from '@archimancy/sdk';"
    : '';
  const postgresImport = usesPrivatePostgres
    ? "import { createApplicationProviderPrivatePostgresRuntime } from '@archimancy/runtime-postgres/sql';"
    : '';
  // The inline readers call privateProviderReadFile, aliased so it cannot collide with a module's own readFile; the shared query module imports its own.
  const nodeFsImport = queryFileModule ? '' : "import { readFile as privateProviderReadFile } from 'node:fs/promises';";
  const filesImport = queryFileModule
    ? `import { privateProviderFileWatches, requiredPrivateProviderFile, privateProviderConfiguration, privateProviderConfigurationFromFile, requiredNativePrivateProviderCredential } from ${JSON.stringify(nativeQueryPrivateProviderFilesImport)};`
    : '';
  return { imports: [nodeFsImport, postgresImport, filesImport, runtimeSecretImport].filter(Boolean).join('\n'), initialization: `${startup}
${usesRuntimeSecrets ? generatedRuntimeSecretReaderHelpers() : ''}
const providerPrivateSqlClients = [];
${queryFileModule ? '' : 'const privateProviderFileWatches = new Map();'}
function privateProviderOperationReference(implementation, member, label) {
  return (...args) => {
    let cursor = implementation;
    while (cursor && cursor !== Object.prototype) {
      const descriptor = Object.getOwnPropertyDescriptor(cursor, member);
      if (descriptor) {
        if (typeof descriptor.value !== 'function') {
          throw new Error('Provider-private dependency ' + label + ' is not a callable data property.');
        }
        return Reflect.apply(descriptor.value, implementation, args);
      }
      cursor = Object.getPrototypeOf(cursor);
    }
    throw new Error('Provider-private dependency ' + label + ' is missing its declared operation.');
  };
}
${queryFileModule ? '' : generatedPrivateProviderFileReaders(nativePrivateCredentialCompilationActive())}
${usesPrivatePostgres ? `async function createPrivateProviderPostgres(path, database, label) {
  const connectionString = (await requiredPrivateProviderFile(path, label)).trim();
  return createPrivateProviderPostgresClient(connectionString, database, label);
}
async function createPrivateProviderPostgresFromEnvironment(name, database, label) {
  const connectionString = process.env[name];
  return createPrivateProviderPostgresClient(connectionString, database, label);
}
function createPrivateProviderPostgresClient(connectionString, database, label) {
  if (!connectionString) throw new Error('Provider-private ' + label + ' must not be blank.');
  const owner = createApplicationProviderPrivatePostgresRuntime(connectionString, database, { max: ${Math.max(2, contract.worker.deployment.taskSlots)} });
  providerPrivateSqlClients.push(owner);
  return owner.runtime;
}` : ''}
${declarations}` };
}

/**
 * Readers of runtime secrets declared for this private runtime's
 * implementation. Each opens through its own private connection slot to the
 * secret's database; the custodian reader also creates and destroys keys.
 */
function runtimeSecretReaderEntries(
  effects: WorkflowContract['privateProviderEffects'],
  provider: NonNullable<WorkflowContract['privateProviderEffects']>['providers'][number],
  runtime: NonNullable<NonNullable<WorkflowContract['privateProviderEffects']>['providers'][number]['branches'][number]['runtime']>,
): string {
  const declared = effects?.runtimeSecrets;
  if (!declared) return '';
  const secrets = declared.secrets.filter(secret => secret.readers.some(reader => reader.implementation === runtime.implementation));
  if (secrets.length === 0) return '';
  if (!provider.implementationId) {
    throw new Error(`Runtime secret readers of ${runtime.implementation} require a selected implementation plan.`);
  }
  const implementationId = provider.implementationId;
  return secrets.map((secret) => {
    const connection = applicationPrivatePostgresConnectionIdentity(implementationId, applicationRuntimeSecretConnectionAlias(secret.name));
    // A selected custodian is whichever reader of the slot this installation runs.
    const custodian = 'implementation' in secret.custodian ? secret.custodian.implementation === runtime.implementation : true;
    const label = `runtime secret ${secret.name} database`;
    const custodianSpec = custodian ? JSON.stringify({
      application: declared.application,
      key: applicationRuntimeSecretRequestKeyEnvironmentName(secret.name, 'custodian'),
      connection: connection.environmentName,
      writers: declared.writers?.[secret.name] ?? [],
    }) : 'undefined';
    return `${JSON.stringify(secret.name)}: await (async () => {
            const sql = (await observePrivateProviderStartup('postgres-binding', () => createPrivateProviderPostgresFromEnvironment(${JSON.stringify(connection.environmentName)}, ${JSON.stringify(secret.database.name)}, ${JSON.stringify(label)}))).sql;
            const custody = runtimeSecretKeyCustody(${JSON.stringify(custodian ? ['create', 'open', 'destroy'] : ['open'])});
            return runtimeSecretReader(${custodianSpec}, ${JSON.stringify(secret.name)}, sql, custody, {
              vault: createPostgresApplicationRuntimeSecretVault({ sql, application: ${JSON.stringify(declared.application)}, custody,
                retainGenerations: () => ${secret.retainGenerations} }),
              secret: ${JSON.stringify(secret.name)},
              actor: Object.freeze({ id: ${JSON.stringify(`provider:${runtime.implementation}`)} }),
              validate: value => runtimeSecretValue(${JSON.stringify(secret.value.jsonSchema)}, value, ${JSON.stringify(secret.name)}),
            });
          })()`;
  }).join(', ');
}

function generatedRuntimeSecretReaderHelpers(): string {
  return `function runtimeSecretKeyCustody(capabilities) {
  const path = process.env.ARCHIMANCY_RUNTIME_SECRET_KEYS_PATH;
  if (!path) throw Object.assign(new Error('Runtime secret key custody is available on Local only in this release.'), { code: 'ARCHIMANCY_RUNTIME_SECRET_CUSTODY_UNAVAILABLE' });
  return createFileApplicationRuntimeSecretKeyCustody({ path, capabilities });
}
async function runtimeSecretReader(custodian, name, sql, custody, options) {
  if (custodian) {
    // The custodian makes sure a sealing key exists, so workflows can store
    // with the public key alone and never need private key material.
    await observePrivateProviderStartup('runtime-secret-key', () => options.vault.ensureSealingKey(name, options.actor));
    const key = process.env[custodian.key];
    if (!key) throw Object.assign(new Error('Runtime secret ' + name + ' has no custodian key in this workload.'), { code: 'ARCHIMANCY_RUNTIME_SECRET_CUSTODIAN_KEY_MISSING' });
    const url = process.env[custodian.connection];
    // Destroys keys for revokes and rotates for rotations that the secret's
    // declared writers request; woken by LISTEN and by polling.
    const loop = startApplicationRuntimeSecretCustodian({
      sql: { unsafe: (query, parameters) => sql.unsafe(query, parameters),
        ...(url ? { listen: (channel, onNotify) => listenApplicationPostgresChannel(url, channel, onNotify) } : {}) },
      application: custodian.application,
      secrets: [{ name, custodianKey: Buffer.from(key, 'base64url'), writers: custodian.writers }],
      destroy: async (secret, keyIds) => {
        const destroyed = await custody.destroy(secret, keyIds);
        // A later store needs a sealing key again.
        await options.vault.ensureSealingKey(secret, options.actor);
        return destroyed;
      },
      rotate: async secret => ({ keyId: (await options.vault.rotateSealingKey(secret, options.actor)).keyId }),
    });
    providerPrivateSqlClients.push({ end: () => loop.stop() });
  }
  return createApplicationRuntimeSecretReader(options);
}
function runtimeSecretValue(schema, value, name) {
  const result = normalizeRuntimeSecretSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', uri: 'generated:runtimeSecret.' + name }, schema }, 'runtimeSecret.' + name + '.value').validate(value);
  if (!result.ok) throw new Error('Runtime secret ' + name + ' value does not match its declared schema.');
  return result.value;
}`;
}

/**
 * The writer behind runtime secret handles in this worker's tasks: it seals
 * each generation with the secret's public key through the secret's named
 * database connection. It holds no private key material.
 */
/** @internal Exported for emission tests. */
export function generatedWorkflowRuntimeSecretWriter(contract: Pick<WorkflowContract, 'runtimeSecretWriters' | 'worker'>): string {
  const writers = contract.runtimeSecretWriters;
  if (!writers || writers.secrets.length === 0) return '';
  const secrets = Object.fromEntries(writers.secrets.map(secret => [secret.name, {
    environment: applicationRuntimeSecretDatabaseEnvironmentName(secret.name),
    writerKey: applicationRuntimeSecretRequestKeyEnvironmentName(secret.name, 'writer'),
    retainGenerations: secret.retainGenerations,
  }]));
  return `const runtimeSecretWriterSecrets = Object.freeze(${JSON.stringify(secrets)});
const runtimeSecretWriterActor = Object.freeze({ id: ${JSON.stringify(`workflow-worker:${contract.worker.id}`)} });
const runtimeSecretWriterWorkload = ${JSON.stringify(contract.worker.id)};
const runtimeSecretWriters = new Map();
function runtimeSecretWriter(name) {
  const declared = runtimeSecretWriterSecrets[name];
  if (!declared) throw new Error('ARCHIMANCY_RUNTIME_SECRET_UNDECLARED: this worker does not write runtime secret ' + JSON.stringify(name) + '.');
  let writer = runtimeSecretWriters.get(name);
  if (!writer) {
    const sql = ${generatedSharedPostgresClient('requiredEnv(declared.environment)')};
    // Writers seal with the public key only; no custody capability is granted.
    writer = { sql, declared, vault: createPostgresApplicationRuntimeSecretVault({ sql, application: ${JSON.stringify(writers.application)},
      custody: Object.freeze({}), retainGenerations: () => declared.retainGenerations }) };
    runtimeSecretWriters.set(name, writer);
  }
  return writer;
}
installApplicationRuntimeSecretWriterResolver(() => Object.freeze({
  current: name => runtimeSecretWriter(name).vault.current(name),
  async store(name, value) {
    const generation = await runtimeSecretWriter(name).vault.store(name, value, runtimeSecretWriterActor);
    return Object.freeze({ secret: generation.secret, generation: generation.generation, storedAt: generation.storedAt });
  },
  async revoke(name) {
    const writer = runtimeSecretWriter(name);
    const execution = directOperationScope.getStore()?.runtimeSecretExecution;
    if (!execution?.idempotencyKey) throw Object.assign(new Error('Runtime secret revoke runs only inside a workflow step.'), { code: 'ARCHIMANCY_RUNTIME_SECRET_REVOKE_UNAVAILABLE' });
    // Prepares the runtime secret tables when nothing was stored yet.
    await writer.vault.current(name);
    // One request per durable execution and secret, so a retried step joins
    // the request it already filed.
    const requestId = 'rsr_' + createHash('sha256').update('archimancy.runtime-secret-revoke/v1').update('\\0')
      .update(execution.idempotencyKey).update('\\0').update(name).digest('hex').slice(0, 48);
    return revokeApplicationRuntimeSecretWithCustodian({ sql: writer.sql, application: ${JSON.stringify(writers.application)}, secret: name,
      requestId, execution: execution.idempotencyKey, workload: runtimeSecretWriterWorkload,
      writerKey: Buffer.from(requiredEnv(writer.declared.writerKey), 'base64url') });
  },
}));`;
}

function generatedWorkflowOperationRuntime(
  contract: WorkflowContract,
  eventLogPublisherSource?: string,
  emitJson: (value: unknown) => string = JSON.stringify,
): string {
  const effects = contract.operationEffects;
  if (!effects && !contract.signalEffects && !contract.invocationAuthorityDatabase) {
    return 'const operationRuntime = undefined;\nconst operationAuthoritySql = undefined;\nconst operationAuthority = undefined;';
  }
  if (!contract.operationCatalog) {
    throw new Error(`Workflow worker ${contract.worker.id} declares protected operations or signals without an operation catalog.`);
  }
  const signalDatabaseEnvironment =
    contract.signalEffects?.database.connectionEnvName ?? contract.invocationAuthorityDatabase?.connectionEnvName;
  if (!effects) {
    if (!signalDatabaseEnvironment) {
      throw new Error(
        `Workflow worker ${contract.worker.id} signal authority has no canonical database.`,
      );
    }
    return `const operationAuthoritySql = ${generatedSharedPostgresClient(`requiredEnv(${JSON.stringify(signalDatabaseEnvironment)})`)};
const operationAuthority = createApplicationOperationAuthorityRuntime({
  schemaMode: 'verify',
  sql: operationAuthoritySql,
  application: ${JSON.stringify(contract.graphName)},
  catalog: ${compressedGeneratedJson(contract.operationCatalog)},
  ${contract.authorityManifest ? `authorityManifest: ${compressedGeneratedJson(contract.authorityManifest)},` : ''}
});
const operationRuntime = undefined;`;
  }
  const operationsByContract = new Map<string, (typeof effects.operations)[number]>();
  for (const operation of effects.operations) {
    const contractId = `${operation.command.contract.name}.${operation.command.contract.version}`;
    const previous = operationsByContract.get(contractId);
    if (previous) {
      const previousIdentity = JSON.stringify({
        bindingId: previous.handler.name,
        model: previous.model.name,
        inputSchema: previous.command.contract.input.jsonSchema,
        database: previous.model.runtime.connectionEnvName,
        key: previous.handler.key.source,
        idempotencyKey: previous.handler.idempotencyKey?.source,
      });
      const nextIdentity = JSON.stringify({
        bindingId: operation.handler.name,
        model: operation.model.name,
        inputSchema: operation.command.contract.input.jsonSchema,
        database: operation.model.runtime.connectionEnvName,
        key: operation.handler.key.source,
        idempotencyKey: operation.handler.idempotencyKey?.source,
      });
      if (previousIdentity !== nextIdentity) {
        throw new Error(
          `Workflow worker ${contract.worker.id} resolves command ${contractId} through conflicting operation contracts.`,
        );
      }
      continue;
    }
    operationsByContract.set(contractId, operation);
  }
  const operations = [...operationsByContract.values()];
  const databaseEnvironments = new Set(operations.map(({ model }) => model.runtime.connectionEnvName));
  if (signalDatabaseEnvironment) databaseEnvironments.add(signalDatabaseEnvironment);
  if (databaseEnvironments.size !== 1) {
    throw new Error(`Workflow worker ${contract.worker.id} protected operations and signals span multiple authority databases.`);
  }
  if (!eventLogPublisherSource) {
    throw new Error(
      `Workflow worker ${contract.worker.id} operations have no target-native event-log publisher.`,
    );
  }
  const authorityDatabaseEnvironment = [...databaseEnvironments][0]!;
  const commands = operations.map(({ handler, command, model }) => `{ id: ${JSON.stringify(`${command.contract.name}.${command.contract.version}`)}, bindingId: ${JSON.stringify(handler.name)}, model: ${JSON.stringify(model.name)}, inputSchema: ${emitJson(command.contract.input.jsonSchema)}, databaseUrl: requiredEnv(${JSON.stringify(model.runtime.connectionEnvName)}), key: (${handler.key.source})${handler.idempotencyKey ? `, idempotencyKey: (${handler.idempotencyKey.source})` : ''} }`).join(',\n');
  return `${eventLogPublisherSource}
const operationAuthoritySql = ${generatedSharedPostgresClient(`requiredEnv(${JSON.stringify(authorityDatabaseEnvironment)})`)};
const operationAuthority = createApplicationOperationAuthorityRuntime({
  schemaMode: 'verify',
  sql: operationAuthoritySql,
  application: ${JSON.stringify(contract.graphName)},
  catalog: ${compressedGeneratedJson(contract.operationCatalog)},
  ${contract.authorityManifest ? `authorityManifest: ${compressedGeneratedJson(contract.authorityManifest)},` : ''}
});
const operationRuntime = createApplicationTaskOperationRuntime({
  commands: [${commands}],
  cursorSecret: requiredEnv('ARCHIMANCY_TASK_OPERATION_CONTEXT_SECRET'),
  eventLogPublisher: applicationEventLogPublisher,
  admitExecution: ({ principal, invocation, envelopes, trustedContextDigest }) => {
    const envelope = envelopes[0];
    if (!envelope) throw new Error('Application task execution has no workload authority envelope.');
    return operationAuthority.admitExecutionPrincipal({
      executionKind: 'task',
      executionId: invocation.invocationId,
      attempt: invocation.attempt,
      workloadIdentity: envelope.workloadIdentity,
      ...(envelope.serviceIdentity ? { serviceIdentity: envelope.serviceIdentity } : {}),
      causalPrincipalId: principal.causalPrincipalId ?? principal.id,
      causalPrincipal: principal.causalPrincipal ?? principal.identity,
      causalGrantIds: principal.causalGrantIds ?? [],
      envelopes,
      trustedContextDigest,
      audience: [...new Set(envelopes.flatMap((candidate) => candidate.audiences))],
      deadline: invocation.deadline ?? new Date(Date.now() + 60_000).toISOString(),
      cancellationRevision: invocation.cancellationRevision ?? ('active:' + invocation.invocationId),
    });
  },
  authorizeExecution: ({ cancellationRevision, ...request }) => operationAuthority.authorizeExecution({
    ...request,
    audience: request.envelope.audiences[0] ?? request.envelope.workloadIdentity.id,
    // The command is delivered over the event log as an internal
    // implementation detail, but the authorized caller is the durable
    // workflow. Binding this to "event" rejects workflow-only model
    // operations even when the task declared their workload authority.
    transport: 'workflow',
    currentCancellationRevision: cancellationRevision,
    // The compiler-owned workload envelope admits the bounded attempt. The
    // model's beforeCommit policy remains the authoritative transactional
    // decision when the command processor applies the mutation.
    applicationPolicyAllowed: true,
  }),
  releaseEnvelope: (receipt, envelopeId) => operationAuthority.releaseEnvelope(receipt, envelopeId),
});`;
}

function generatedWorkflowQueryRuntime(contract: WorkflowContract, emitJson: (value: unknown) => string = JSON.stringify): string {
  const effects = contract.queryEffects;
  if (!effects) return 'const queryRuntime = undefined;';
  const catalog = new Map<string, { readonly nodeId: string; readonly fingerprint: string; readonly source: string }>();
  for (const { query, gateway, endpointBaseUrl, endpointPath, endpointEnvironmentName, authorityId } of effects.queries) {
    const id = query.publicId ?? `${query.name}.${query.version}`;
    const fingerprint = JSON.stringify([gateway.id, authorityId, endpointBaseUrl, endpointEnvironmentName, endpointPath, query.input.jsonSchema, query.output.jsonSchema, query.budgets.timeoutMs, query.budgets.maxResultBytes]);
    const existing = catalog.get(id);
    if (existing) {
      if (existing.nodeId !== query.id || existing.fingerprint !== fingerprint) {
        throw new Error(`Workflow worker ${contract.worker.id} has conflicting runtime query descriptors for ${id}.`);
      }
      continue;
    }
    const handle = applicationQueryHandleOperation(contract.graph, query);
    const source = `{ id: ${JSON.stringify(id)}, model: ${JSON.stringify(handle.model)}, name: ${JSON.stringify(handle.name)}, version: ${JSON.stringify(handle.version)}, audience: ${JSON.stringify(gateway.id)}, authority: ${JSON.stringify(authorityId)}, endpoint: runtimeEndpoint(${JSON.stringify(endpointBaseUrl)}, ${JSON.stringify(endpointEnvironmentName)}, ${JSON.stringify(endpointPath)}), inputSchema: ${emitJson(query.input.jsonSchema)}, outputSchema: ${emitJson(query.output.jsonSchema)}, timeoutMs: ${query.budgets.timeoutMs}, maxResultBytes: ${query.budgets.maxResultBytes} }`;
    catalog.set(id, { nodeId: query.id, fingerprint, source });
  }
  const queries = [...catalog.values()].map(entry => entry.source).join(',\n');
  return `const queryRuntime = createApplicationTaskQueryRuntime({
  queries: [${queries}],
  cursorSecrets: {${effects.authorities.map((authority) => `${JSON.stringify(authority.id)}: requiredEnv(${JSON.stringify(authority.environmentName)})`).join(',')}},
});`;
}

function generatedWorkflowProjectionRuntime(contract: WorkflowContract, emitJson: (value: unknown) => string = JSON.stringify): string {
  const effects = uniqueWorkflowProjectionEffects(contract);
  if (effects.length === 0) return 'const projectionRuntimes = Object.freeze({});\nconst projectionSources = [];';
  const initializers = effects.map((effect) => {
    const projection = effect.projection;
    const online = projection.online;
    const stream = effect.stream;
    const removeWhen = online.removeSource ? projectionCallbackVariable(projection.id, 'remove') : 'undefined';
    const snapshotSource = effect.rebuildModel ? `
  const snapshot = createPostgresApplicationProjectionSnapshotSource({
    databaseUrl: requiredEnv(${JSON.stringify(effect.rebuildModel.runtime.connectionEnvName)}),
    model: ${emitJson({ name: effect.rebuildModel.runtime.name, tableName: effect.rebuildModel.runtime.tableName, nativeRelational: effect.rebuildModel.runtime.nativeRelational })},
    stream: ${JSON.stringify({ name: stream.name, version: stream.version })},
    payload: runtimeSchema(${emitJson(stream.payload.jsonSchema)}, ${JSON.stringify(`${stream.name}.${stream.version}.snapshot-payload`)}),
    map: ${projectionCallbackVariable(projection.id, 'snapshot')},
  });
  projectionSources.push(snapshot);` : '';
    const snapshotOptions = effect.rebuildModel
      ? `, snapshot, snapshotPartition: ${projectionCallbackVariable(projection.id, 'snapshotPartition')}`
      : '';
    return `{
  const stream = { kind: 'applicationStream', definition: { kind: 'stream', id: ${JSON.stringify(`${stream.name}.${stream.version}`)}, name: ${JSON.stringify(stream.name)}, version: ${JSON.stringify(stream.version)}, payload: runtimeSchema(${emitJson(stream.payload.jsonSchema)}, ${JSON.stringify(`${stream.name}.${stream.version}.payload`)}) }, retention: ${JSON.stringify(stream.retention)}, authority: 'postgres-outbox', replay: 'supported', database: ${workflowDatabaseBindingSource(stream)}, partition: () => { throw new Error('Projection rebuild replay never repartitions persisted events.'); }, authorize: async () => false };
  const source = createPostgresApplicationStream({ stream, databaseUrl: requiredEnv(${JSON.stringify(stream.database.connectionEnvName)}), principal: { id: ${JSON.stringify(`archimancy:projection:${projection.name}`)} }, internalConsumer: { kind: 'projection', name: ${JSON.stringify(projection.name)} } });
  projectionSources.push(source);
  ${snapshotSource}
  const store = createValkeyOnlineProjectionWriter({ host: requiredEnv('ARCHIMANCY_REBUILD_VALKEY_HOST'), port: Number(requiredEnv('ARCHIMANCY_REBUILD_VALKEY_PORT')), ...(process.env.ARCHIMANCY_REBUILD_VALKEY_PASSWORD ? { password: process.env.ARCHIMANCY_REBUILD_VALKEY_PASSWORD } : {}), prefix: ${JSON.stringify(kubernetesName(contract.graphName))}, projection: ${JSON.stringify(projection.name)}, stream: ${JSON.stringify(`${stream.name}.${stream.version}`)}, valueSchema: runtimeSchema(${emitJson(projection.output.jsonSchema)}, ${JSON.stringify(`${projection.name}.output`)}), partitionBy: ${projectionCallbackVariable(projection.id, 'partition')}, key: ${projectionCallbackVariable(projection.id, 'key')}, score: ${projectionCallbackVariable(projection.id, 'score')}, scoreUnit: ${JSON.stringify(online.scoreUnit)}, value: ${projectionCallbackVariable(projection.id, 'value')}, ...(${removeWhen} ? { removeWhen: ${removeWhen} } : {}), retention: ${JSON.stringify(online.retention)}, initialGeneration: 'live' });
  let artifactRuntime;
  const artifacts = () => { if (process.env.ARCHIMANCY_REBUILD_OBJECT_ENABLED === 'false') throw new Error('Projection rebuild object storage is disabled for this installation.'); return artifactRuntime ??= createS3ApplicationObjectStorageRuntime({ store: ${JSON.stringify(effect.artifacts.name)}, provider: { kind: 's3', bucket: requiredEnv('ARCHIMANCY_REBUILD_OBJECT_BUCKET'), region: requiredEnv('ARCHIMANCY_REBUILD_OBJECT_REGION'), ...(process.env.ARCHIMANCY_REBUILD_OBJECT_PREFIX ? { prefix: process.env.ARCHIMANCY_REBUILD_OBJECT_PREFIX } : {}), ...(process.env.ARCHIMANCY_REBUILD_OBJECT_ENDPOINT ? { endpoint: process.env.ARCHIMANCY_REBUILD_OBJECT_ENDPOINT } : {}), forcePathStyle: process.env.ARCHIMANCY_REBUILD_OBJECT_FORCE_PATH_STYLE === 'true' }${effect.artifacts.compression ? `, compression: ${JSON.stringify(effect.artifacts.compression)}` : ''} }); };
  projectionRuntimes[${JSON.stringify(projection.id)}] = Object.freeze({
    rebuild: (input) => {
      if (process.env.ARCHIMANCY_REBUILD_OBJECT_ENABLED === 'false') throw new Error('Projection rebuild object storage is disabled for this installation.');
      return runApplicationOnlineProjectionRebuild({ projection: ${JSON.stringify(projection.name)}, streamName: ${JSON.stringify(`${stream.name}.${stream.version}`)}, generation: requiredProjectionGeneration(input?.generation), source, store, artifacts: artifacts(), project: ${projectionCallbackVariable(projection.id, 'project')}${snapshotOptions}, artifactPrefix: input?.artifactPrefix, ...${JSON.stringify(effect.bounds)} });
    },
    retire: (input) => retireApplicationOnlineProjectionGeneration({ projection: ${JSON.stringify(effect.projection.name)}, generation: requiredProjectionGeneration(input?.generation), store, artifacts: artifacts(), references: Array.isArray(input?.references) ? input.references : [] }),
  });
}`;
  }).join('\n');
  return `const projectionRuntimes = Object.create(null);
const projectionSources = [];
function runtimeSchema(json, name) { return { kind: 'jsonSchema', ref: { kind: 'jsonSchema', uri: 'generated:' + name }, schema: json }; }
function requiredProjectionGeneration(value) { if (typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,199}$/.test(value)) throw new Error('Projection generation is invalid.'); return value; }
${initializers}`;
}

export function uniqueWorkflowProjectionEffects(contract: WorkflowContract): readonly WorkflowTaskProjectionContract[] {
  const result = new Map<string, WorkflowTaskProjectionContract>();
  for (const effect of contract.projectionEffects?.projections ?? []) {
    const previous = result.get(effect.projection.id);
    if (previous && JSON.stringify({ artifacts: previous.artifacts.id, bounds: previous.bounds }) !== JSON.stringify({ artifacts: effect.artifacts.id, bounds: effect.bounds })) {
      throw new Error(`Workflow worker ${contract.worker.id} configures projection ${effect.projection.id} with conflicting artifact stores or rebuild bounds.`);
    }
    result.set(effect.projection.id, effect);
  }
  return [...result.values()].sort((left, right) => left.projection.id.localeCompare(right.projection.id));
}

function workflowProjectionCallbackImports(effect: WorkflowTaskProjectionContract): readonly string[] {
  const roles = ['project', 'partition', 'key', 'score', 'value', ...(effect.projection.online.removeSource ? ['remove'] : []), ...(effect.rebuildModel ? ['snapshot', 'snapshotPartition'] : [])];
  return roles.map((role) => `import { callback as ${projectionCallbackVariable(effect.projection.id, role)} } from ${JSON.stringify(`./${projectionCallbackModuleFile(effect.projection.id, role)}`)};`);
}

export async function writeWorkflowProjectionCallbackModules(directory: string, effect: WorkflowTaskProjectionContract): Promise<readonly WorkflowGeneratedInput[]> {
  const online = effect.projection.online;
  const callbacks = [
    ['project', effect.projection.handlerSource, effect.projection.handlerDependencies],
    ['partition', online.partitionSource, online.partitionDependencies],
    ['key', online.keySource, online.keyDependencies],
    ['score', online.scoreSource, online.scoreDependencies],
    ['value', online.valueSource, online.valueDependencies],
    ...(online.removeSource ? [['remove', online.removeSource, online.removeDependencies] as const] : []),
    ...(effect.rebuildModel ? [
      ['snapshot', online.rebuild.mapSource as string, online.rebuild.mapDependencies] as const,
      ['snapshotPartition', effect.stream.partitionSource, effect.stream.partitionDependencies] as const,
    ] : []),
  ] as const;
  const generated: WorkflowGeneratedInput[] = [];
  for (const [role, source, dependencies] of callbacks) {
    const dependencySource = dependencies?.source ? absoluteDependencyImports(dependencies.source, dependencies.resolveDir) : '';
    generated.push(await writeWorkflowGeneratedInput(join(directory, projectionCallbackModuleFile(effect.projection.id, role)), `${dependencySource}${dependencySource ? '\n\n' : ''}export const callback = (${source});\n`));
  }
  return Object.freeze(generated);
}

export async function writeWorkflowFunctionNativeOperationCallbackModules(
  directory: string,
  contract: WorkflowContract,
): Promise<readonly WorkflowGeneratedInput[]> {
  const transactionHandlers = new Set(
    (contract.functionNativeTransactions ?? []).map(
      ({ taskHandlerId }) => taskHandlerId,
    ),
  );
  const handlers = new Map<string, ApplicationCommandHandlerNode>();
  for (const operation of contract.operationEffects?.operations ?? []) {
    if (
      transactionHandlers.has(operation.taskHandlerId)
      && operation.handler.beforeCommit
    ) {
      handlers.set(operation.handler.id, operation.handler);
    }
  }
  const generated = await settleCompilerEmissions([...handlers.values()], async (handler) => {
    if (!handler.beforeCommit) return;
    const suffix = createHash('sha256')
      .update(handler.id)
      .digest('hex')
      .slice(0, 12);
    const injectedIdentifiers = [
      ...(handler.transaction.modelBindings ?? []).map(
        ({ identifier }) => identifier,
      ),
      ...(handler.eventBindings ?? []).map(({ identifier }) => identifier),
      ...(handler.commandBindings ?? []).map(({ identifier }) => identifier),
    ]
      .map((identifier) => identifier.split('.')[0] ?? identifier)
      .filter(
        (identifier, index, values) =>
          /^[A-Za-z_$][A-Za-z0-9_$]*$/.test(identifier)
          && values.indexOf(identifier) === index,
      );
    return writeWorkflowGeneratedInput(
      join(directory, `workflow-before-commit-${suffix}.generated.ts`),
      generatedCallbackFactoryModule({
        source: handler.beforeCommit.source,
        ...(handler.beforeCommit.dependencies
          ? { dependencies: handler.beforeCommit.dependencies }
          : {}),
        injectedIdentifiers,
        exportName: 'createCallback',
      }),
    );
  });
  // The delete commands' beforeCommit modules (a task deleting through a captured model record).
  const deletes = await settleCompilerEmissions(Object.entries(applicationNativeOperationCallbackFiles(workflowDeletes(contract))),
    ([file, source]) => writeWorkflowGeneratedInput(join(directory, file), source));
  return Object.freeze([...generated, ...deletes].filter((row): row is WorkflowGeneratedInput => row !== undefined));
}

function projectionCallbackModuleFile(id: string, role: string): string { return `projection-${role}-${createHash('sha256').update(id).digest('hex').slice(0, 12)}.generated.ts`; }
function projectionCallbackVariable(id: string, role: string): string { return `projection_${role}_${createHash('sha256').update(id).digest('hex').slice(0, 12)}`; }

function workflowDatabaseBindingSource(stream: ApplicationStreamNode): string {
  return `{ kind: 'applicationDatabase', name: ${JSON.stringify(stream.database.name)}, provider: { kind: 'postgres' }, schema: {} }`;
}

function generatedWorkflowCapabilities(contract: WorkflowContract): string {
  return contract.capabilities.map((provider) => {
    if (provider.interface === 'AI') {
      const nativeAI = contract.nativeAI;
      if (!nativeAI) {
        throw new Error(`Workflow worker ${contract.worker.id} AI capability has no native runtime contract.`);
      }
      const access = nativeAI.conversationAccess;
      return `{
  const configuredProvider = ${JSON.stringify(nativeAI.providerConfig)};
  const selectedProvider = configuredProvider.kind === 'application-provider-selection'
    ? configuredProvider.cases?.[requiredEnv('ARCHIMANCY_NATIVE_AI_SELECTION')] ?? configuredProvider.default
    : configuredProvider;
  if (!selectedProvider || typeof selectedProvider !== 'object') {
    throw new Error('Native AI task capability has no selected provider.');
  }
  if (!nativeAIStateSql) throw new Error('Native AI task capability requires durable conversation storage.');
  const nativeAIConversationStore = createPostgresApplicationConversationStore({
    sql: nativeAIStateSql,
    ${access ? `access: { setting: ${JSON.stringify(access.setting)} },` : ''}
  });
  capabilities.AI = defineApplicationTaskCapabilityFactory((binding) => {
    if (binding.authority.kind !== 'admitted-task') {
      throw new Error('Native AI task capability requires compiler-admitted task authority.');
    }
    const trustedContext = binding.invocation.trustedContext?.values ?? {};
    const persistence = createApplicationTanStackConversationPersistence({
      store: nativeAIConversationStore,
      principalScope: applicationAIConversationPrincipalScope(binding.authority.principal, trustedContext),
    });
    return createApplicationTanStackTaskCapability({
      persistenceMiddleware: withApplicationTanStackPersistence(persistence),
      execution: {
        operationId: binding.task.contractId + '@' + binding.task.contractVersion,
        invocationId: binding.invocation.invocationId,
        idempotencyKey: binding.invocation.idempotencyKey,
        attempt: binding.invocation.attempt,
        ...(binding.invocation.correlationId ? { correlationId: binding.invocation.correlationId } : {}),
        ...(binding.invocation.causationId ? { causationId: binding.invocation.causationId } : {}),
        ...(binding.invocation.traceparent ? { traceparent: binding.invocation.traceparent } : {}),
        signal: binding.invocation.signal,
      },
      runTaskEffect: (effect, invoke) => directTaskEffectScope.run(effect, invoke),
      adapter: (model) => applicationAITextAdapter(nativeAITaskProvider(selectedProvider, model)),
    });
  });
}`;
    }
    if (provider.interface !== 'StructuredGeneration') throw new Error(`Workflow worker ${contract.worker.id} has no runtime adapter for capability ${provider.interface}.`);
    const config = provider.config ?? {};
    const selection = structuredGenerationSelection(config);
    if (selection) {
      const candidates = JSON.stringify({ cases: selection.cases, default: selection.default });
      return `{
  const selection = ${candidates};
  const selector = requiredEnv('ARCHIMANCY_STRUCTURED_GENERATION_SELECTION');
  const selected = Object.prototype.hasOwnProperty.call(selection.cases, selector) ? selection.cases[selector] : selection.default;
  if (selected.kind === 'structured-generation-deterministic') {
    capabilities.StructuredGeneration = createDeterministicStructuredGenerationCapability({ output: selected.output, inputUnits: selected.inputUnits, outputUnits: selected.outputUnits });
  } else if (selected.kind === 'structured-generation-http') {
    const credentialRequired = Boolean(selected.credentialSecret);
    const apiKey = credentialRequired ? requiredEnv('ARCHIMANCY_STRUCTURED_GENERATION_API_KEY') : process.env.ARCHIMANCY_STRUCTURED_GENERATION_API_KEY;
    capabilities.StructuredGeneration = createHttpStructuredGenerationCapability({ endpoint: requiredEnv('ARCHIMANCY_STRUCTURED_GENERATION_ENDPOINT'), ...(apiKey ? { apiKey } : {}), authorization: process.env.ARCHIMANCY_STRUCTURED_GENERATION_AUTHORIZATION ?? selected.authorization ?? 'bearer', defaultProfile: process.env.ARCHIMANCY_STRUCTURED_GENERATION_DEFAULT_PROFILE || selected.defaultProfile, timeoutSeconds: selected.timeoutSeconds ?? 45, maxResponseBytes: selected.maxResponseBytes ?? 1000000, allowInsecureHttp: selected.allowInsecureHttp === true });
  } else {
    throw new Error('Unsupported selected StructuredGeneration provider ' + JSON.stringify(selected?.kind));
  }
}`;
    }
    if (provider.implementation === 'structured-generation-deterministic') {
      return `capabilities.StructuredGeneration = createDeterministicStructuredGenerationCapability(${JSON.stringify({
        output: objectConfig(config.output),
        inputUnits: numberConfig(config.inputUnits),
        outputUnits: numberConfig(config.outputUnits),
      })});`;
    }
    if (provider.implementation !== 'structured-generation-http') throw new Error(`StructuredGeneration provider ${provider.id} has unsupported implementation ${provider.implementation}.`);
    return `capabilities.StructuredGeneration = createHttpStructuredGenerationCapability({ endpoint: requiredEnv('ARCHIMANCY_STRUCTURED_GENERATION_ENDPOINT'), ...(${String(Boolean(config.credentialSecret || config.credential))} ? { apiKey: requiredEnv('ARCHIMANCY_STRUCTURED_GENERATION_API_KEY') } : (process.env.ARCHIMANCY_STRUCTURED_GENERATION_API_KEY ? { apiKey: process.env.ARCHIMANCY_STRUCTURED_GENERATION_API_KEY } : {})), authorization: process.env.ARCHIMANCY_STRUCTURED_GENERATION_AUTHORIZATION ?? ${JSON.stringify(stringConfig(config.authorization) || 'bearer')}, defaultProfile: process.env.ARCHIMANCY_STRUCTURED_GENERATION_DEFAULT_PROFILE || ${JSON.stringify(stringConfig(config.defaultProfile))}, timeoutSeconds: ${numberConfig(config.timeoutSeconds) || 45}, maxResponseBytes: ${numberConfig(config.maxResponseBytes) || 1_000_000}, allowInsecureHttp: ${String(config.allowInsecureHttp === true)} });`;
  }).join('\n');
}

const workflowHeartbeatNamespace = 'archimancy-hatchet-heartbeat', workflowHeartbeatPath = 'heartbeat-controller';
const workflowHeartbeatModuleSource = `
export const STOP_HEARTBEAT = 'stop';
export class Heartbeat {
  constructor(client, workerId) {
    this.client = client.client;
    this.workerId = workerId;
    this.logger = client.config.logger('HeartbeatController', client.config.log_level);
    this.running = false;
  }
  async beat() {
    if (this.running) return;
    this.running = true;
    try {
      await this.client.heartbeat({ workerId: this.workerId, heartbeatAt: new Date() });
    } catch (error) {
      this.logger.error('Heartbeat failed: ' + (error instanceof Error ? error.message : String(error)));
    } finally {
      this.running = false;
    }
  }
  async start() {
    if (this.timer) return;
    await this.beat();
    this.timer = setInterval(() => { void this.beat(); }, 4000);
    this.timer.unref?.();
  }
  async stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = undefined;
  }
}
`;

/** Source-owned intended module bytes, available BEFORE SDK callbacks.
 * This is private DATA, not observed consumption or plugin-closure authority. */
export function workflowHeartbeatInputIntent(): ArtifactWitnessSnapshot['virtual'][number] {
  const label = encodeApplicationBuildPluginInputObservation({ namespace: workflowHeartbeatNamespace, path: workflowHeartbeatPath,
    loader: 'js', bytes: Buffer.byteLength(workflowHeartbeatModuleSource) });
  if (!label) throw new Error('WORKFLOW_PLUGIN_INPUT_INVALID');
  return Object.freeze({ label, digest: createHash('sha256').update(workflowHeartbeatModuleSource).digest('hex') });
}


export function hatchetSingleFileHeartbeatPlugin(sourceFile?: string): Plugin {
  // Capture the real enclosing session now, not an unrelated async RPC scope.
  const witness = currentArtifactWitnessSession(), intent = witness && workflowHeartbeatInputIntent();
  return {
    name: 'archimancy-hatchet-single-file-heartbeat',
    setup(context) {
      context.onResolve({ filter: /heartbeat\/heartbeat-controller(?:\.js)?$/ }, () => sourceFile
        ? { path: sourceFile, namespace: 'file' }
        : { path: workflowHeartbeatPath, namespace: workflowHeartbeatNamespace });
      context.onLoad({ filter: /.*/, namespace: workflowHeartbeatNamespace }, args => {
        const result: OnLoadResult = { loader: 'js', contents: workflowHeartbeatModuleSource };
        if (witness && intent) {
          try {
            if (args.namespace !== workflowHeartbeatNamespace || args.path !== workflowHeartbeatPath || args.pluginData !== undefined
              || !hasEmptyApplicationBuildImportAttributes(args.with)) witness.ineligible('plugin-unclosed');
            else witness.transformed(intent.label, workflowHeartbeatModuleSource);
          } catch { witness.ineligible('plugin-unclosed'); }
        }
        return result;
      });
    },
  };
}
