import { applicationExternalIdentityCallbackRuntime } from '@archimancy/deployment-compiler/implementation-contributions';
// typecast-file-boundary: Workflow contract resolution narrows graph nodes and provider configuration into a validated compiler contract.

import { createHash } from 'node:crypto';
import type {
  ApplicationCommandHandlerNode,
  ApplicationCommandNode,
  ApplicationEventNode,
  ApplicationFeedNode,
  ApplicationGatewayNode,
  ApplicationGraph,
  ApplicationImplementationPlan,
  ApplicationModelNode,
  ApplicationObjectStoreNode,
  ApplicationOperationCatalog,
  ApplicationProcessorNode,
  ApplicationProjectionNode,
  ApplicationProviderNode,
  ApplicationRuntimeSecretNode,
  ApplicationProviderPrivateRuntimeContract,
  ApplicationProviderCallbackRuntimeContract,
  ApplicationQueryNode,
  ApplicationSagaNode,
  ApplicationStaticAuthorityManifest,
  ApplicationStreamNode,
  ApplicationTaskHandlerNode,
  ApplicationTaskNode,
  ApplicationWorkflowHandlerNode,
  ApplicationWorkflowNode,
  ApplicationWorkflowWorkerNode,
  ApplicationWorkloadAuthorityEnvelope,
  JsonObject,
} from '@archimancy/core';
import { applicationProviderGraphNodeId, applicationTransactionalDatabaseNodeId, canonicalJsonV1String, sameApplicationTransactionalDatabase } from '@archimancy/core';
import { applicationRuntimeEndpointEnvironmentName, applicationPrivatePostgresConnectionIdentity, applicationRuntimeSecretConnectionAlias, digestApplicationDeploymentValue } from '@archimancy/deployment-contract';
import { normalizeSchema } from '@archimancy/sdk/schema-runtime';
import { applicationGraphStringValue, validateApplicationWorkflowTokenSecretReference } from '../application-installation-values.js';
import { nativeEditLifecycleEvents, nativeWriteModels } from '../application-native-edit-lifecycle.js';
import { applicationEksObjectStorageBinding } from '../application-object-storage-environment.js';
import { applicationCommandHandlerDatabaseModelIds, applicationTransactionalAuthorityModel } from '../application-runtime-authority-dependencies.js';
import { applicationGraphHasObservabilityRuntime } from '../application-observability-runtime-source.js';
import { assertExecutionWorkloadEnvelopeServiceIdentityConsistency } from '../application-operations/service-identity-guardrail.js';
import { selectedApplicationAssemblyProviderAuthorities, selectedApplicationAssemblyProviderAuthority, selectedApplicationAssemblyProviderProfileAuthority, selectedApplicationAssemblyProviderRuntimeSelection, selectedApplicationImplementationPlanAuthority, selectedApplicationProfileAuthority, selectedApplicationProfileAuthorityKind, selectedApplicationProfileProviderExecutionAuthority, validateApplicationProfileProviderAuthority } from '../application-profile-authority.js';
import { applicationQueryExecutionGateways } from '../application-query-gateways.js';
import type { ApplicationWorkflowGatewayRuntimeBinding } from '../application-workflow-gateway-provider.js';
import { sourceSpanFromGraphLocation } from '../diagnostics/actionable-diagnostic.js';
import { validateWorkflowExecutionBinding } from './execution-binding-validation.js';
import { workflowEngineWorkerNamespace } from './gateway-callers.js';
import { kubernetesName, numberConfig, objectConfig, stringConfig } from './utilities.js';

const DEFAULT_WORKER_IMAGE = 'node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a';
const APPLICATION_RUNTIME_NAMESPACE_MARKER = '__ARCHIMANCY_RUNTIME_NAMESPACE__';

function isUnsupportedWorkflowSchemaResult(error: {
  readonly code: string;
  readonly context?: unknown;
}): boolean {
  if (error.code === 'SCHEMA_UNSUPPORTED') return true;
  if (error.code !== 'SCHEMA_VALIDATION_BUDGET_EXHAUSTED') return false;
  const context = error.context;
  if (!context || typeof context !== 'object' || !('schemaValidation' in context)) return false;
  const schemaValidation = context.schemaValidation;
  return Boolean(
    schemaValidation
    && typeof schemaValidation === 'object'
    && 'phase' in schemaValidation
    && schemaValidation.phase === 'schema-sizing',
  );
}

function assertWorkflowSchemaSupported(workerId: string, label: string, schema: JsonObject): void {
  const result = normalizeSchema(
    { kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName: label }, schema },
    label,
  ).validate(null);
  if (result.ok || !isUnsupportedWorkflowSchemaResult(result.error)) return;
  throw new Error(
    `WORKFLOW_STEP_SCHEMA_UNSUPPORTED: Workflow worker ${workerId} contract ${label} uses a schema that cannot be validated at runtime (${result.error.message}). Replace unsupported JSON Schema keywords or invalid type strings with supported structural schemas (for string-keyed maps, use ArkType Record<string, T> / { '[string]': T }, which compiles to additionalProperties).`,
  );
}

function validateWorkflowContractSchemas(
  workerId: string,
  tasks: readonly { readonly task: ApplicationTaskNode }[],
  workflows: readonly { readonly workflow: ApplicationWorkflowNode }[],
  sagas: readonly ApplicationSagaNode[],
): void {
  for (const { task } of tasks) {
    assertWorkflowSchemaSupported(workerId, `${task.name}.input`, task.contract.input.jsonSchema);
    assertWorkflowSchemaSupported(workerId, `${task.name}.output`, task.contract.output.jsonSchema);
    for (const error of task.contract.errors) {
      assertWorkflowSchemaSupported(workerId, `${task.name}.errors.${error.name}`, error.schema.jsonSchema);
    }
  }
  for (const { workflow } of workflows) {
    assertWorkflowSchemaSupported(workerId, `${workflow.name}.input`, workflow.contract.input.jsonSchema);
    assertWorkflowSchemaSupported(workerId, `${workflow.name}.output`, workflow.contract.output.jsonSchema);
    for (const error of workflow.contract.errors) {
      assertWorkflowSchemaSupported(workerId, `${workflow.name}.errors.${error.name}`, error.schema.jsonSchema);
    }
  }
  for (const saga of sagas) {
    assertWorkflowSchemaSupported(workerId, `${saga.name}.input`, saga.contract.input.jsonSchema);
    assertWorkflowSchemaSupported(workerId, `${saga.name}.output`, saga.contract.output.jsonSchema);
  }
}

export interface WorkflowContract {
  readonly databaseConsumerNodeIds: readonly string[];
  readonly graph: ApplicationGraph;
  readonly graphName: string;
  readonly observability: boolean;
  readonly executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws';
  readonly workflowGateway?: ApplicationWorkflowGatewayRuntimeBinding;
  readonly worker: ApplicationWorkflowWorkerNode;
  readonly provider: ApplicationProviderNode;
  readonly providerConfig: Readonly<Record<string, unknown>>;
  readonly workflowProfile?: WorkflowCredentialProfile;
  /** Exact selected local stack credential authority; no Secret or installation branch. */
  readonly nativeLocalCredentialBinding?: NativeLocalWorkflowCredentialBinding;
  readonly tasks: readonly { readonly handler: ApplicationTaskHandlerNode; readonly task: ApplicationTaskNode }[];
  readonly workflows: readonly { readonly handler: ApplicationWorkflowHandlerNode; readonly workflow: ApplicationWorkflowNode }[];
  readonly sagas: readonly ApplicationSagaNode[];
  readonly capabilities: readonly ApplicationProviderNode[];
  readonly nativeAI?: WorkflowNativeAIContract;
  readonly callableProviders?: readonly ApplicationProviderNode[];
  readonly operationEffects?: WorkflowOperationEffectsContract;
  /** Canonical store for explicitly classified root workflow admission. */
  readonly invocationAuthorityDatabase?: NonNullable<ApplicationModelNode['runtime']>;
  readonly operationCatalog?: ApplicationOperationCatalog;
  readonly authorityManifest?: ApplicationStaticAuthorityManifest;
  readonly queryEffects?: WorkflowQueryEffectsContract;
  readonly feedEffects?: WorkflowFeedEffectsContract;
  readonly projectionEffects?: WorkflowProjectionEffectsContract;
  readonly objectEffects?: WorkflowObjectEffectsContract;
  readonly providerAccountingEffects?: WorkflowProviderAccountingEffectsContract;
  readonly privateProviderEffects?: WorkflowPrivateProviderEffectsContract;
  /** Runtime secrets this worker's tasks store, rotate or revoke. */
  readonly runtimeSecretWriters?: {
    readonly application: string;
    readonly secrets: readonly ApplicationRuntimeSecretNode[];
  };
  readonly actorEffects?: WorkflowActorEffectsContract;
  readonly signalEffects?: WorkflowSignalEffectsContract;
  readonly functionNativeTransactions?: readonly WorkflowFunctionNativeTransactionContract[];
  readonly namespace: string;
  readonly engineName: string;
  readonly adminCredentialsSecret: string;
  readonly workerTokenSecret: string;
  readonly tokenKey: string;
  readonly image: string;
  readonly contractNames: Readonly<Record<string, string>>;
  readonly gatewayCallers: readonly WorkflowGatewayCallerContract[];
  readonly gatewayAdmission: {
    readonly replayWindowSeconds: number;
    readonly cleanupIntervalSeconds: number;
    readonly cleanupBatchSize: number;
  };
  readonly terminalRecovery: Readonly<Record<string, {
    readonly mode: 'explicit';
    readonly replaySafeEffects: true;
    readonly maxTotalAttempts: 2;
  }>>;
}

export interface WorkflowPrivateProviderPostgresDependency {
  readonly alias: string;
  readonly provider: ApplicationProviderNode;
  readonly database: string;
  readonly runtimeConnection?: { readonly consumerNodeId: string; readonly environmentName: string };
  readonly secret?: {
    readonly name: string;
    readonly key: string;
    readonly namespace: string;
  };
}

export interface WorkflowPrivateProviderBranchContract {
  readonly variant: string;
  readonly runtime?: ApplicationProviderPrivateRuntimeContract;
  readonly callbackRuntime?: ApplicationProviderCallbackRuntimeContract;
  readonly postgres: readonly WorkflowPrivateProviderPostgresDependency[];
}

export interface WorkflowPrivateProviderContract {
  readonly provider: ApplicationProviderNode;
  readonly selectedBy: string;
  readonly branches: readonly WorkflowPrivateProviderBranchContract[];
  /** Exact plan node shared by all logical aliases of this private runtime. */
  readonly implementationId?: string;
  /** Derived only from the current private selected-plan grant, never graph JSON. */
  readonly assemblyProfile?: {
    readonly application: string;
    readonly name: string;
    readonly digest: string;
    readonly implementationId: string;
  };
  readonly providerNodeIds?: readonly string[];
  readonly dependencies?: readonly {
    readonly edgeId: string;
    readonly slot: string;
    readonly implementationId: string;
    readonly operations: readonly string[];
  }[];
}

export interface WorkflowFeedEffectsContract {
  readonly feeds: readonly {
    readonly handlerId: string;
    readonly alias: string;
    readonly feed: ApplicationFeedNode;
    readonly environmentName: string;
  }[];
}

export interface WorkflowPrivateProviderEffectsContract {
  readonly providers: readonly WorkflowPrivateProviderContract[];
  /** Runtime secrets declared in the graph; a provider reads those naming its implementation. */
  readonly runtimeSecrets?: {
    readonly application: string;
    readonly secrets: readonly ApplicationRuntimeSecretNode[];
    /** Workflow workers whose tasks write each secret, by secret name; the custodian acts only for them. */
    readonly writers?: Readonly<Record<string, readonly string[]>>;
  };
}

export interface WorkflowNativeAIContract {
  readonly provider: ApplicationProviderNode;
  readonly physicalProviderId: string;
  readonly providerConfig: Readonly<Record<string, unknown>>;
  readonly state: ApplicationModelNode & {
    readonly runtime: NonNullable<ApplicationModelNode['runtime']>;
  };
  readonly conversationAccess?: {
    readonly setting: string;
  };
}

export interface WorkflowFunctionNativeTransactionContract {
  readonly lifecycleEvents?: object | undefined;
  /** Every model the task may write, by runtime name, with its native lifecycle events. */
  readonly writeModels: Readonly<Record<string, { readonly lifecycleEvents?: object; readonly changeLogGranularity?: 'row' | 'invalidation' | 'none'; readonly recordSnapshot?: false; readonly insertRecordSnapshot?: boolean; readonly createOnly?: boolean }>>;
  readonly taskHandlerId: string;
  readonly mode: 'read' | 'write';
  readonly primaryModel: ApplicationModelNode & {
    readonly runtime: NonNullable<ApplicationModelNode['runtime']>;
  };
  readonly models: readonly (ApplicationModelNode & {
    readonly runtime: NonNullable<ApplicationModelNode['runtime']>;
  })[];
  readonly modelBindings: readonly {
    readonly identifier: string;
    readonly model: ApplicationModelNode & {
      readonly runtime: NonNullable<ApplicationModelNode['runtime']>;
    };
  }[];
  readonly eventBindings: readonly {
    readonly identifier: string;
    readonly event: ApplicationEventNode;
  }[];
  readonly outbox: readonly ApplicationEventNode[];
}

export interface WorkflowGatewayCallerContract {
  readonly nodeId?: string;
  readonly operator: string;
  readonly namespace: string;
  readonly serviceAccount: string;
  readonly contracts: readonly string[];
  /** Compiler-bound query reads; these callers never acquire dispatch/cancel authority. */
  readonly queryObservations?: readonly {
    readonly contract: string;
    readonly application: string;
    readonly audience: string;
    readonly target: import('@archimancy/core').ApplicationScopeExpression;
    readonly queryOperationId: string;
    readonly queryVersion: string;
    readonly catalogRevision: string;
  }[];
}

interface WorkflowTaskOperationContract {
  readonly taskHandlerId: string;
  readonly alias: string;
  readonly authority: NonNullable<ApplicationTaskHandlerNode['operations']>[number]['authority'];
  readonly handler: ApplicationCommandHandlerNode;
  readonly command: ApplicationCommandNode;
  readonly model: ApplicationModelNode & { readonly runtime: NonNullable<ApplicationModelNode['runtime']> };
}

interface WorkflowOperationEffectsContract {
  readonly operations: readonly WorkflowTaskOperationContract[];
  readonly aliases: Readonly<Record<string, Readonly<Record<string, WorkflowOperationAliasContract>>>>;
  readonly eventLog: ApplicationProviderNode;
  readonly contextSecret: { readonly name: string; readonly key: string };
}

export interface WorkflowOperationAliasContract {
  readonly commandId: string;
  readonly operationId: string;
  readonly boundKeys: readonly string[];
  readonly projectionSource?: string;
  readonly envelope: ApplicationWorkloadAuthorityEnvelope;
}

interface WorkflowTaskQueryContract {
  readonly taskHandlerId: string;
  readonly alias: string;
  readonly query: ApplicationQueryNode;
  readonly gateway: ApplicationGatewayNode & { readonly deployment: NonNullable<ApplicationGatewayNode['deployment']>; readonly cursorSecret: NonNullable<ApplicationGatewayNode['cursorSecret']> };
  readonly endpoint: string;
  readonly endpointBaseUrl: string;
  readonly endpointPath: string;
  readonly endpointEnvironmentName: string;
  readonly authorityId: string;
}

interface WorkflowQueryEffectsContract {
  readonly queries: readonly WorkflowTaskQueryContract[];
  readonly aliases: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly authorities: readonly { readonly id: string; readonly name: string; readonly key: string; readonly environmentName: string }[];
}

export interface WorkflowTaskProjectionContract {
  readonly taskHandlerId: string;
  readonly alias: string;
  readonly projection: ApplicationProjectionNode & { readonly online: NonNullable<ApplicationProjectionNode['online']> };
  readonly stream: ApplicationStreamNode;
  readonly indexProvider: ApplicationProviderNode;
  readonly indexConfig: Readonly<Record<string, unknown>>;
  readonly artifacts: ApplicationObjectStoreNode;
  readonly objectProvider: ApplicationProviderNode;
  readonly objectConfig: Readonly<Record<string, unknown>>;
  readonly rebuildModel?: ApplicationModelNode & { readonly runtime: NonNullable<ApplicationModelNode['runtime']> };
  readonly bounds: NonNullable<ApplicationTaskHandlerNode['projections']>[number]['bounds'];
}

interface WorkflowProjectionEffectsContract {
  readonly projections: readonly WorkflowTaskProjectionContract[];
  readonly aliases: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

export interface WorkflowTaskObjectContract {
	readonly taskHandlerId: string;
	readonly alias: string;
	readonly store: ApplicationObjectStoreNode;
	readonly provider: ApplicationProviderNode;
	readonly config: Readonly<Record<string, unknown>>;
	readonly credentialsSecret: Readonly<Record<string, unknown>>;
	readonly credentialsSource: 'task' | 'provider' | 'pod-identity';
	readonly operations: NonNullable<ApplicationTaskHandlerNode['objects']>[number]['operations'];
}

interface WorkflowTaskObjectAliasContract {
	readonly store: string;
	readonly operations: NonNullable<ApplicationTaskHandlerNode['objects']>[number]['operations'];
}

interface WorkflowObjectEffectsContract {
	readonly objects: readonly WorkflowTaskObjectContract[];
	readonly aliases: Readonly<Record<string, Readonly<Record<string, WorkflowTaskObjectAliasContract>>>>;
}

export interface WorkflowProviderAccountingContract {
  readonly taskHandlerId: string;
  readonly alias: string;
  readonly name: string;
  readonly callModel: ApplicationModelNode & { readonly runtime: NonNullable<ApplicationModelNode['runtime']> };
  readonly costModel: ApplicationModelNode & { readonly runtime: NonNullable<ApplicationModelNode['runtime']> };
}

interface WorkflowProviderAccountingEffectsContract {
  readonly bindings: readonly WorkflowProviderAccountingContract[];
  readonly aliases: Readonly<Record<string, Readonly<Record<string, string>>>>;
}

export interface WorkflowTaskActorContract {
  readonly taskHandlerId: string;
  readonly alias: string;
  readonly actor: Extract<ApplicationGraph['nodes'][number], { readonly kind: 'actor' }>;
  readonly member: string;
  readonly memberKind: 'command' | 'message' | 'alarm';
  readonly workloadAuthority: ApplicationWorkloadAuthorityEnvelope;
}

interface WorkflowActorEffectsContract {
  readonly actors: readonly WorkflowTaskActorContract[];
  readonly aliases: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly applicationEndpoint: string;
  readonly applicationHostNodeId: string;
}

export interface WorkflowSignalContract {
  readonly handlerId: string;
  readonly binding: NonNullable<
    ApplicationWorkflowHandlerNode['signalBindings']
  >[number];
  readonly stream: ApplicationStreamNode;
}

interface WorkflowSignalEffectsContract {
  readonly signals: readonly WorkflowSignalContract[];
  readonly database: ApplicationStreamNode['database'];
}

export interface StructuredGenerationSelectionConfig {
  readonly selector: string;
  readonly cases: Readonly<Record<string, Readonly<Record<string, unknown>>>>;
  readonly default: Readonly<Record<string, unknown>>;
}

export function workflowContract(
  graph: ApplicationGraph,
  worker: ApplicationWorkflowWorkerNode,
  operationCatalog?: ApplicationOperationCatalog,
  workloadAuthority: readonly ApplicationWorkloadAuthorityEnvelope[] = [],
  gatewayCallers: readonly WorkflowGatewayCallerContract[] = [],
  authorityManifest?: ApplicationStaticAuthorityManifest,
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws' = 'kubernetes',
  workflowGateway?: ApplicationWorkflowGatewayRuntimeBinding,
): WorkflowContract {
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const provider = nodes.get(worker.workflowEngine.nodeId);
  if (
    provider?.kind !== 'provider'
    || provider.interface !== 'WorkflowEngine'
    || (provider.implementation !== 'hatchet' && provider.implementation !== 'rivet-workflows')
  ) {
    throw new Error(`Generated workflow worker ${worker.id} requires one resolved WorkflowEngine provider ('hatchet' or 'rivet-workflows').`);
  }
  const tasks: { handler: ApplicationTaskHandlerNode; task: ApplicationTaskNode }[] = [];
  const workflows: { handler: ApplicationWorkflowHandlerNode; workflow: ApplicationWorkflowNode }[] = [];
  const sagas: ApplicationSagaNode[] = [];
  const capabilities = new Map<string, ApplicationProviderNode>();
  const callableProviders = new Map<string, ApplicationProviderNode>();
  for (const reference of worker.handlers) {
    const handler = nodes.get(reference.nodeId);
    if (handler?.kind === 'taskHandler') {
      const task = nodes.get(handler.task.nodeId);
      if (task?.kind !== 'task') throw new Error(`Workflow task handler ${handler.id} references missing task ${handler.task.nodeId}.`);
      for (const reference of handler.capabilities ?? []) {
        const capability = nodes.get(reference.nodeId);
        if (capability?.kind !== 'provider' || capability.interface !== reference.interface) throw new Error(`Workflow task handler ${handler.id} references missing capability provider ${reference.nodeId}.`);
        capabilities.set(capability.id, capability);
      }
      for (const binding of handler.providerBindings ?? []) {
        const callableProvider = nodes.get(binding.provider.nodeId);
        if (
          callableProvider?.kind !== 'provider'
          || callableProvider.interface !== binding.provider.interface
        ) {
          throw new Error(
            `Workflow task handler ${handler.id} references missing callable provider ${binding.provider.nodeId}.`,
          );
        }
        callableProviders.set(callableProvider.id, callableProvider);
      }
      tasks.push({ handler, task });
    } else if (handler?.kind === 'workflowHandler') {
      const workflow = nodes.get(handler.workflow.nodeId);
      if (workflow?.kind !== 'workflow') throw new Error(`Workflow handler ${handler.id} references missing workflow ${handler.workflow.nodeId}.`);
      workflows.push({ handler, workflow });
    } else if (handler?.kind === 'saga') {
      sagas.push(handler);
    } else {
      throw new Error(`Generated workflow worker ${worker.id} references invalid handler ${reference.nodeId}.`);
    }
  }
  validateWorkflowContractSchemas(worker.id, tasks, workflows, sagas);
  const config = provider.config ?? {};
  const admissionConfig = objectConfig(config.admission);
  const gatewayAdmission = {
    replayWindowSeconds: admissionConfig.replayWindowSeconds === undefined
      ? 7 * 24 * 60 * 60
      : numberConfig(admissionConfig.replayWindowSeconds),
    cleanupIntervalSeconds: admissionConfig.cleanupIntervalSeconds === undefined
      ? 5 * 60
      : numberConfig(admissionConfig.cleanupIntervalSeconds),
    cleanupBatchSize: admissionConfig.cleanupBatchSize === undefined
      ? 1_000
      : numberConfig(admissionConfig.cleanupBatchSize),
  };
  const terminalRecovery = Object.fromEntries(workflows.flatMap(({ handler, workflow }) =>
    handler.terminalRecovery ? [[workflow.name, handler.terminalRecovery]] : []));
  if (!Number.isSafeInteger(gatewayAdmission.replayWindowSeconds) || gatewayAdmission.replayWindowSeconds < 60) {
    throw new Error(`Generated workflow worker ${worker.id} admission replayWindowSeconds must be a safe integer of at least 60 seconds.`);
  }
  if (!Number.isSafeInteger(gatewayAdmission.cleanupIntervalSeconds) || gatewayAdmission.cleanupIntervalSeconds < 10) {
    throw new Error(`Generated workflow worker ${worker.id} admission cleanupIntervalSeconds must be a safe integer of at least 10 seconds.`);
  }
  if (!Number.isSafeInteger(gatewayAdmission.cleanupBatchSize) || gatewayAdmission.cleanupBatchSize < 1 || gatewayAdmission.cleanupBatchSize > 10_000) {
    throw new Error(`Generated workflow worker ${worker.id} admission cleanupBatchSize must be a safe integer between 1 and 10000.`);
  }
  // One worker keeps its Sagas' records through one store, so its Sagas share one database.
  const sagaDatabases = new Set(sagas.map(saga => applicationTransactionalDatabaseNodeId(graph, saga.database.nodeId) ?? saga.database.nodeId));
  if (sagaDatabases.size > 1) {
    throw new Error(`SAGA_STORE_DATABASE_CONFLICT: workflow worker ${worker.id} runs Sagas whose records live in ${[...sagaDatabases].sort().join(' and ')}; the Sagas of one worker keep their records in one database. Give them the same database option.`);
  }
  const isRivetWorkflowEngine = provider.implementation === 'rivet-workflows';
  const namespace = workflowEngineWorkerNamespace(provider) || (isRivetWorkflowEngine ? graph.metadata.namespace : undefined) || 'default';
  const engineName = kubernetesName(stringConfig(config.name) || (isRivetWorkflowEngine ? stringConfig(config.pool) || 'workflows' : 'archimancy-hatchet'));
  const adminCredentials = objectConfig(config.adminCredentialsSecret);
  const workerToken = objectConfig(config.workerTokenSecret);
  if (!isRivetWorkflowEngine) {
    validateApplicationWorkflowTokenSecretReference(config.workerTokenSecret, `Generated workflow worker ${worker.id} workerTokenSecret`);
  }
  const nativeLocalCredentialBinding = !isRivetWorkflowEngine && executionTarget === 'local' && (selectedApplicationProfileAuthorityKind(graph) === 'assembly' || provider.config?.assemblyBinding !== undefined)
    ? validateNativeLocalWorkflowCredentialBinding(graph, provider, namespace, `Generated workflow worker ${worker.id}`)
    : undefined;
  const workflowProfile = isRivetWorkflowEngine || nativeLocalCredentialBinding ? undefined : validateWorkflowEngineCredentialBinding(
    graph,
    provider,
    namespace,
    `Generated workflow worker ${worker.id}`,
    executionTarget,
  );
  for (const credentials of [adminCredentials, workerToken]) {
    const credentialNamespace = applicationGraphStringValue(credentials.namespace);
    const profileSelectedWorkerNamespace = credentials === workerToken
      && Boolean(workflowProfile)
      && credentialNamespace?.startsWith('${');
    if ((!profileSelectedWorkerNamespace && credentialNamespace?.startsWith('${'))
      || (credentialNamespace && !credentialNamespace.startsWith('${') && credentialNamespace !== namespace)) {
      throw new Error(`Generated workflow worker ${worker.id} cannot read Hatchet Secret ${credentialNamespace}/${stringConfig(credentials.name)} from namespace ${namespace}.`);
    }
  }
  for (const capability of capabilities.values()) {
    validateWorkflowCapability(capability, namespace, worker, executionTarget);
  }
  const nativeAI = workflowNativeAIContract(
    graph,
    [...capabilities.values()],
    worker,
    executionTarget,
  );
  const queryEffects = workflowQueryEffects(graph, nodes, tasks, namespace, worker);
  const feedEffects = workflowFeedEffects(nodes, tasks);
  const operationEffects = workflowOperationEffects(
    graph,
    nodes,
    tasks,
    namespace,
    worker,
    workloadAuthority,
  );
  const projectionEffects = workflowProjectionEffects(nodes, tasks, namespace, worker);
	const objectEffects = workflowObjectEffects(nodes, tasks, namespace, worker, executionTarget);
  const providerAccountingEffects = workflowProviderAccountingEffects(nodes, tasks, worker);
  const writtenSecretIds = new Set(tasks.flatMap(({ handler }) => (handler.runtimeSecrets ?? []).map(reference => reference.nodeId)));
  const writtenSecrets = graph.nodes.filter((node): node is ApplicationRuntimeSecretNode =>
    node.kind === 'runtimeSecret' && writtenSecretIds.has(node.id));
  if (writtenSecrets.length !== writtenSecretIds.size) {
    throw new Error(`Workflow worker ${worker.id} writes an undeclared runtime secret.`);
  }
  const runtimeSecretWriters = writtenSecrets.length > 0
    ? { application: graph.metadata.name, secrets: writtenSecrets }
    : undefined;
  const privateProviderEffects = managedPrivateProviderEffects(
    graph,
    nodes,
    tasks,
    namespace,
    worker,
  );
  const actorEffects = workflowActorEffects(
    graph,
    nodes,
    tasks,
    namespace,
    worker,
    workloadAuthority,
  );
  const signalEffects = workflowSignalEffects(
    nodes,
    [
      ...tasks.map(({ handler }) => handler),
      ...workflows.map(({ handler }) => handler),
    ],
    namespace,
    worker,
  );
  const protectedInvocations = [...tasks.map(({ task }) => task), ...workflows.map(({ workflow }) => workflow)]
    .some(node => node.authority && node.authority.classification !== 'application-policy');
  let invocationAuthorityModelId: string | undefined;
  let invocationAuthorityDatabase: NonNullable<ApplicationModelNode['runtime']> | undefined;
  if (protectedInvocations || gatewayCallers.some(caller => caller.queryObservations?.length)) {
    const declaredEnvironments = new Set([
      ...(operationEffects?.operations.map(({ model }) => model.runtime.connectionEnvName) ?? []),
      ...(signalEffects ? [signalEffects.database.connectionEnvName] : []),
    ]);
    const candidates = graph.nodes.filter((node): node is ApplicationModelNode & { runtime: NonNullable<ApplicationModelNode['runtime']> } =>
      node.kind === 'model' && node.runtime !== undefined
      && (declaredEnvironments.size === 0 || declaredEnvironments.has(node.runtime.connectionEnvName)));
    const databases = new Map<string, ApplicationModelNode & { runtime: NonNullable<ApplicationModelNode['runtime']> }>();
    for (const model of candidates) {
      const prior = databases.get(model.runtime.connectionEnvName);
      if (prior && (!sameApplicationTransactionalDatabase(graph, prior.database.nodeId, model.database.nodeId)
        || prior.runtime.clusterName !== model.runtime.clusterName
        || prior.runtime.database !== model.runtime.database
        || prior.runtime.secretName !== model.runtime.secretName
        || prior.runtime.secretKey !== model.runtime.secretKey
        || prior.runtime.secretNamespace !== model.runtime.secretNamespace)) {
        throw new Error(`Workflow worker ${worker.id} authority database has conflicting connection identities.`);
      }
      databases.set(model.runtime.connectionEnvName, model);
    }
    const declaredModel = databases.size === 1 && declaredEnvironments.size === 1 ? [...databases.values()][0] : undefined;
    const authorityModel = declaredEnvironments.size === 0
      ? applicationTransactionalAuthorityModel(graph, `Workflow worker ${worker.id}`)
      : declaredModel;
    if (!authorityModel) {
      throw new Error(`Workflow worker ${worker.id} classified invocation requires exactly one canonical authority database; resolved ${databases.size}.`);
    }
    invocationAuthorityDatabase = authorityModel.runtime;
    invocationAuthorityModelId = authorityModel.id;
    if (!invocationAuthorityDatabase) throw new Error('Workflow invocation authority database is missing.');
    assertWorkflowSecretNamespace(invocationAuthorityDatabase.secretNamespace, namespace, `Workflow worker ${worker.id} invocation authority`);
  }
  const functionNativeTransactions = workflowFunctionNativeTransactions(
    nodes,
    graph.edges,
    tasks,
    worker,
  );
  if (worker.deployment.scaling.mode === 'kedaHatchetSlots' && !stringConfig(config.tenantId)) {
    throw new Error(`Generated workflow worker ${worker.id} uses KEDA Hatchet task-stat scaling but its WorkflowEngine provider has no tenantId.`);
  }
  const declaredContracts = new Set([
    ...tasks.map(({ task }) => task.name),
    ...workflows.map(({ workflow }) => workflow.name),
  ]);
  const normalizedGatewayCallers = gatewayCallers.map((caller) => ({
    ...caller,
    namespace: caller.namespace === APPLICATION_RUNTIME_NAMESPACE_MARKER
      ? namespace
      : applicationGraphStringValue(caller.namespace) ?? caller.namespace,
  }));
  for (const caller of normalizedGatewayCallers) {
    if (caller.namespace !== namespace) {
      throw new Error(
        `Workflow worker ${worker.id} gateway caller ${caller.operator} is in namespace ${caller.namespace}; private workflow gateways require a shared namespace.`,
      );
    }
    for (const contract of caller.contracts) {
      if (!declaredContracts.has(contract)) {
        throw new Error(
          `Workflow worker ${worker.id} gateway caller ${caller.operator} references undeclared contract ${contract}.`,
        );
      }
    }
  }
  return {
    graph,
    graphName: graph.metadata.name,
    observability: applicationGraphHasObservabilityRuntime(graph),
    executionTarget,
    ...(workflowGateway ? { workflowGateway } : {}),
    worker,
    provider,
    providerConfig: config,
    ...(workflowProfile ? { workflowProfile } : {}),
    ...(nativeLocalCredentialBinding ? { nativeLocalCredentialBinding } : {}),
    tasks,
    workflows,
    sagas,
    capabilities: [...capabilities.values()].sort((left, right) => left.id.localeCompare(right.id)),
    ...(nativeAI ? { nativeAI } : {}),
    callableProviders: [...callableProviders.values()].sort((left, right) =>
      left.id.localeCompare(right.id)),
    ...(operationEffects ? { operationEffects } : {}),
    ...(runtimeSecretWriters ? { runtimeSecretWriters } : {}),
    databaseConsumerNodeIds: [...new Set([
      ...privateProviderDatabaseConsumerNodeIds(privateProviderEffects),
      ...(runtimeSecretWriters?.secrets.map(secret => secret.id) ?? []),
      ...(invocationAuthorityModelId ? [invocationAuthorityModelId] : []),
      ...(nativeAI ? [nativeAI.state.id] : []),
      ...(operationEffects?.operations.flatMap(({ handler }) => applicationCommandHandlerDatabaseModelIds(handler)) ?? []),
      ...(signalEffects?.signals.map(({ stream }) => stream.id) ?? []),
      ...functionNativeTransactions.flatMap(transaction => transaction.models.map(model => model.id)),
      ...(providerAccountingEffects?.bindings.flatMap(binding => [binding.callModel.id, binding.costModel.id]) ?? []),
      // Each Saga's records live in the database its node names; the worker's connection to it is issued for the Saga.
      ...sagas.map(saga => saga.id),
    ])].sort(),
    ...(invocationAuthorityDatabase ? { invocationAuthorityDatabase } : {}),
    ...(operationCatalog ? { operationCatalog } : {}),
    ...(authorityManifest ? { authorityManifest } : {}),
    ...(queryEffects ? { queryEffects } : {}),
    ...(feedEffects ? { feedEffects } : {}),
    ...(projectionEffects ? { projectionEffects } : {}),
		...(objectEffects ? { objectEffects } : {}),
    ...(providerAccountingEffects ? { providerAccountingEffects } : {}),
    ...(privateProviderEffects ? { privateProviderEffects } : {}),
    ...(actorEffects ? { actorEffects } : {}),
    ...(signalEffects ? { signalEffects } : {}),
    ...(functionNativeTransactions.length > 0
      ? { functionNativeTransactions }
      : {}),
    namespace,
    engineName,
    adminCredentialsSecret: stringConfig(adminCredentials.name) || `${engineName}-admin`,
    workerTokenSecret: stringConfig(workerToken.name) || (config.provision === false ? `${engineName}-worker` : 'hatchet-client-config'),
    tokenKey: stringConfig(config.tokenKey) || (stringConfig(workerToken.name) || config.provision !== false ? 'HATCHET_CLIENT_TOKEN' : 'token'),
    image: stringConfig(objectConfig(config.worker).image) || DEFAULT_WORKER_IMAGE,
    contractNames: Object.fromEntries(graph.nodes.flatMap((node) => node.kind === 'task' || node.kind === 'workflow' || node.kind === 'saga' ? [[node.id, node.name]] : [])),
    gatewayCallers: normalizedGatewayCallers.sort((left, right) =>
      `${left.namespace}/${left.serviceAccount}/${left.operator}`.localeCompare(
        `${right.namespace}/${right.serviceAccount}/${right.operator}`,
      )),
    gatewayAdmission,
    terminalRecovery,
  };
}

const workflowSelectionAbsent = Symbol('workflow-selection-absent');

interface WorkflowCredentialSecretReference {
  readonly apiVersion: string;
  readonly kind: string;
  readonly name: string;
  readonly namespace: string;
}

export interface WorkflowCredentialProfile {
  readonly selectedBy: string;
  readonly variants: readonly string[];
  readonly branches: ReadonlyMap<string, {
    readonly tokenKey: string;
    readonly secret?: WorkflowCredentialSecretReference;
  }>;
  readonly projectionBranches: ReadonlyMap<string, WorkflowCredentialProjectionBranch>;
}

export interface WorkflowCredentialProjectionBranch {
  readonly hostPort: string;
  readonly apiUrl: string;
  readonly tls: unknown;
  readonly tokenKey: string;
  readonly workerTokenSecret: string;
}

interface WorkflowSelection {
  readonly selector: string;
  readonly branches: ReadonlyMap<string, unknown | typeof workflowSelectionAbsent>;
  readonly fallback: unknown | typeof workflowSelectionAbsent;
}

function applicationOwnedWorkflowProfile(
  graph: ApplicationGraph,
  provider: ApplicationProviderNode,
  workerId: string,
): Readonly<Record<string, unknown>> {
  const profile = objectConfig(provider.config?.profile);
  const diagnostics = Object.keys(profile).length === 0
    ? ['Application profile provider has no application-owned canonical authority.']
    : validateApplicationProfileProviderAuthority(profile, graph, provider.id);
  if (diagnostics.length > 0) {
    throw new Error(
      `Workflow worker ${workerId} WorkflowEngine profile is not bound to application-owned authority: ${diagnostics.join(' ')}`,
    );
  }
  return profile;
}

function validateWorkflowEngineCredentialProfile(
  graph: ApplicationGraph,
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  provider: ApplicationProviderNode,
  namespace: string,
  graphName: string,
  worker: Pick<ApplicationWorkflowWorkerNode, 'id'>,
): WorkflowCredentialProfile | undefined {
  const providerConfig = objectConfig(provider.config);
  const aliasOf = stringConfig(providerConfig.aliasOf);
  if (!aliasOf) return undefined;
  const profileProvider = nodes.get(aliasOf);
  if (profileProvider?.kind !== 'provider') return undefined;
  const profile = applicationOwnedWorkflowProfile(graph, profileProvider, worker.id);
  if (profile.apiVersion !== 'archimancy.profileProvider/v1alpha1') {
    throw new Error(`Workflow worker ${worker.id} WorkflowEngine profile has an unsupported descriptor.`);
  }
  const descriptor = objectConfig(profile.descriptor);
  if (descriptor.apiVersion !== 'archimancy.profile/v1alpha1') {
    throw new Error(`Workflow worker ${worker.id} WorkflowEngine profile has an unsupported descriptor API version.`);
  }
  const descriptorApplication = stringConfig(descriptor.application);
  const descriptorDiscriminator = stringConfig(descriptor.discriminator);
  const descriptorId = stringConfig(descriptor.id);
  const descriptorSchemaRevision = stringConfig(descriptor.schemaRevision);
  const descriptorInstallationIdentity = stringConfig(descriptor.installationIdentity);
  if (!graphName || descriptorApplication !== graphName || !descriptorDiscriminator
    || !/^[A-Za-z_][A-Za-z0-9_]*$/u.test(descriptorDiscriminator)
    || descriptorId !== `profile:${graphName}:${descriptorDiscriminator}`
    || descriptorSchemaRevision !== 'v1alpha1'
    || descriptorInstallationIdentity !== `installation:${graphName}`) {
    throw new Error(`Workflow worker ${worker.id} WorkflowEngine profile descriptor identity is not trusted.`);
  }
  const selectedBy = stringConfig(profile.selectedBy);
  if (selectedBy !== `schema.spec.${descriptorDiscriminator}`) {
    throw new Error(`Workflow worker ${worker.id} WorkflowEngine profile selector does not match its descriptor discriminator.`);
  }
  const qualification = objectConfig(profile.qualification);
  const qualificationApiVersion = stringConfig(qualification.apiVersion);
  const qualificationCapability = stringConfig(qualification.capability);
  const qualificationName = stringConfig(qualification.name);
  const qualificationRevision = stringConfig(qualification.compatibilityRevision);
  if (qualificationApiVersion !== 'archimancy.providerQualification/v1alpha1'
    || qualificationCapability !== provider.interface
    || !qualificationName
    || qualificationRevision !== 'v1alpha1'
    || qualification.key !== `${qualificationCapability}@${qualificationRevision}:${qualificationName}`
    || profile.profileId !== descriptorId
    || profile.inactiveBranches !== 'plan-only') {
    throw new Error(`Workflow worker ${worker.id} WorkflowEngine profile provenance is incomplete.`);
  }
  const variants = descriptor.variants;
  if (!Array.isArray(variants) || variants.length === 0 || variants.some((value) => typeof value !== 'string' || !value.trim())) {
    throw new Error(`Workflow worker ${worker.id} WorkflowEngine profile must declare non-empty variants.`);
  }
  const declaredVariants = variants as readonly string[];
  if (new Set(declaredVariants).size !== declaredVariants.length) {
    throw new Error(`Workflow worker ${worker.id} WorkflowEngine profile declares duplicate variants.`);
  }
  const transitions = profile.transitions;
  if (!Array.isArray(transitions) || transitions.length !== declaredVariants.length * (declaredVariants.length - 1)) {
    throw new Error(`Workflow worker ${worker.id} WorkflowEngine profile transitions do not cover every inactive branch pair.`);
  }
  const transitionPairs = new Set<string>();
  for (const rawTransition of transitions) {
    const transition = objectConfig(rawTransition);
    const from = stringConfig(transition.from);
    const to = stringConfig(transition.to);
    if (!from || !to || from === to || !declaredVariants.includes(from) || !declaredVariants.includes(to)) {
      throw new Error(`Workflow worker ${worker.id} WorkflowEngine profile has an inconsistent inactive branch transition.`);
    }
    const pair = `${from}\u0000${to}`;
    if (transitionPairs.has(pair)) {
      throw new Error(`Workflow worker ${worker.id} WorkflowEngine profile has a duplicate inactive branch transition.`);
    }
    transitionPairs.add(pair);
  }
  if (transitionPairs.size !== transitions.length) {
    throw new Error(`Workflow worker ${worker.id} WorkflowEngine profile has incomplete inactive branch transitions.`);
  }
  for (const from of declaredVariants) {
    for (const to of declaredVariants) {
      if (from !== to && !transitionPairs.has(`${from}\u0000${to}`)) {
        throw new Error(`Workflow worker ${worker.id} WorkflowEngine profile has incomplete inactive branch transitions.`);
      }
    }
  }
  const executionProfile = objectConfig(
    selectedApplicationProfileProviderExecutionAuthority(graph, profileProvider.id) ?? profile,
  );
  const rawBranches = executionProfile.branches;
  if (!Array.isArray(rawBranches) || rawBranches.length !== declaredVariants.length) {
    throw new Error(`Workflow worker ${worker.id} WorkflowEngine profile branches must exactly cover its descriptor variants.`);
  }
  const branches = new Map<string, { readonly tokenKey: string; readonly secret?: WorkflowCredentialSecretReference }>();
  const projectionBranches = new Map<string, WorkflowCredentialProjectionBranch>();
  for (const rawBranch of rawBranches) {
    const branch = objectConfig(rawBranch);
    const variant = stringConfig(branch.variant);
    if (!variant || !declaredVariants.includes(variant) || branches.has(variant)) {
      throw new Error(`Workflow worker ${worker.id} WorkflowEngine profile has a missing, extra, or duplicate branch variant.`);
    }
    if (branch.provenance !== 'application') {
      throw new Error(`Workflow worker ${worker.id} WorkflowEngine profile branch ${variant} lacks application provenance.`);
    }
    const config = objectConfig(branch.config);
    const implementation = stringConfig(branch.implementation);
    if (!implementation || applicationGraphStringValue(config.kind) !== 'hatchet') {
      throw new Error(`Workflow worker ${worker.id} WorkflowEngine profile branch ${variant} is not a concrete Hatchet provider.`);
    }
    const branchNamespace = applicationGraphStringValue(config.namespace);
    if (!branchNamespace || branchNamespace !== namespace || (branchNamespace.startsWith('${') && !workflowSchemaReference(branchNamespace))) {
      throw new Error(`Workflow worker ${worker.id} WorkflowEngine profile branch ${variant} has an invalid namespace.`);
    }
    const tokenKey = config.tokenKey === undefined
      ? (config.provision === false ? 'token' : 'HATCHET_CLIENT_TOKEN')
      : applicationGraphStringValue(config.tokenKey);
    if (!tokenKey || (tokenKey.startsWith('${')
      ? !workflowTokenKeySchemaReference(tokenKey)
      : !/^[A-Za-z_][A-Za-z0-9_.-]*$/u.test(tokenKey))) {
      throw new Error(`Workflow worker ${worker.id} WorkflowEngine profile branch ${variant} has an invalid token key.`);
    }
    const rawSecret = objectConfig(config.workerTokenSecret);
    const secret = Object.keys(rawSecret).length === 0
      ? undefined
      : workflowCredentialSecretReference(rawSecret, namespace, worker.id, variant);
    if (config.provision === false && !secret) {
      throw new Error(`Workflow worker ${worker.id} WorkflowEngine profile branch ${variant} must declare a worker Secret.`);
    }
    branches.set(variant, { tokenKey, ...(secret ? { secret } : {}) });

    const canonicalBranch = (profile.branches as readonly unknown[]).find((candidate) =>
      stringConfig(objectConfig(candidate).variant) === variant);
    const canonicalConfig = objectConfig(objectConfig(canonicalBranch).config);
    const canonicalNamespace = applicationGraphStringValue(canonicalConfig.namespace);
    const canonicalHostPort = applicationGraphStringValue(canonicalConfig.hostPort)
      || `hatchet-engine.${namespace}.svc:7070`;
    const canonicalApiUrl = applicationGraphStringValue(canonicalConfig.apiUrl)
      || `http://hatchet-api.${namespace}.svc:8080`;
    const canonicalTokenKey = applicationGraphStringValue(canonicalConfig.tokenKey)
      || (canonicalConfig.provision === false ? 'token' : 'HATCHET_CLIENT_TOKEN');
    const canonicalRawSecret = objectConfig(canonicalConfig.workerTokenSecret);
    const canonicalSecret = Object.keys(canonicalRawSecret).length === 0
      ? undefined
      : workflowCredentialSecretReference(canonicalRawSecret, namespace, worker.id, variant);
    const canonicalEngineName = kubernetesName(stringConfig(canonicalConfig.name) || 'archimancy-hatchet');
    if (!canonicalNamespace || canonicalNamespace !== namespace) {
      throw new Error(`Workflow worker ${worker.id} WorkflowEngine profile branch ${variant} has an invalid connection namespace.`);
    }
    projectionBranches.set(variant, {
      hostPort: canonicalHostPort,
      apiUrl: canonicalApiUrl,
      tls: canonicalConfig.tls,
      tokenKey: canonicalTokenKey,
      workerTokenSecret: canonicalSecret?.name
        || (canonicalConfig.provision === false ? `${canonicalEngineName}-worker` : 'hatchet-client-config'),
    });
  }
  if (branches.size !== declaredVariants.length || projectionBranches.size !== declaredVariants.length) {
    throw new Error(`Workflow worker ${worker.id} WorkflowEngine profile does not cover every declared variant.`);
  }
  return { selectedBy, variants: declaredVariants, branches, projectionBranches };
}

/** Compiler-only selected binding discriminator; values remain credential-free. */
export interface NativeLocalWorkflowCredentialBinding {
  readonly kind: 'native-local';
  readonly providerNodeId: string;
  readonly profile: string;
  readonly bindingId: string;
  readonly implementationId: string;
  readonly configurationDigest: string;
}

/**
 * The local managed stack hydrates its SDK token from the existing private
 * provider capability. Its genuine selected binding replaces no Kubernetes
 * Secret or legacy installation-profile descriptor.
 */
export function validateNativeLocalWorkflowCredentialBinding(
  graph: ApplicationGraph, provider: ApplicationProviderNode, namespace: string, consumer: string,
): NativeLocalWorkflowCredentialBinding {
  const selectedProfile = selectedApplicationProfileAuthority(graph);
  const selectedBinding = selectedApplicationAssemblyProviderAuthority(graph, provider.id);
  const plan = selectedApplicationImplementationPlanAuthority(graph);
  const implementation = plan?.implementations.find(value => value.id === selectedBinding?.implementationId);
  const config = objectConfig(provider.config);
  if (selectedApplicationProfileAuthorityKind(graph) !== 'assembly' || !selectedProfile || !selectedBinding || !plan || !implementation
    || provider.interface !== 'WorkflowEngine' || provider.implementation !== 'hatchet'
    || implementation.identity.provider.package !== '@archimancy/archimancy'
    || implementation.identity.provider.export !== 'WorkflowEngine.hatchet' || implementation.identity.provider.version !== '0.1.0'
    || implementation.lifecycle !== 'application' || implementation.runtimeAdapter !== '@archimancy/runtime-hatchet'
    || implementation.deploymentContributor !== '@archimancy/deployment-compiler/providers/hatchet'
    || implementation.readiness !== 'archimancy.workflow.hatchet.readiness/v1alpha1'
    || implementation.migration !== 'archimancy.workflow.hatchet.migration/v1alpha1'
    || implementation.privateRuntime !== undefined || implementation.callableRuntime !== undefined
    || config.kind !== 'hatchet' || (config.provision !== undefined && config.provision !== true)
    || (config.mode !== undefined && config.mode !== 'stack') || (config.tls !== undefined && config.tls !== false)
    || config.workerTokenSecret !== undefined || config.adminCredentialsSecret !== undefined
    || config.hostPort !== undefined || config.apiUrl !== undefined
    || (applicationGraphStringValue(config.namespace) ?? 'default') !== namespace || namespace.startsWith('${')) {
    throw new Error(`Workflow worker ${consumer} WorkflowEngine native local managed binding is missing or unsupported.`);
  }
  // This accessor rechecks the exact graph/provider/binding against its current
  // private implementation plan, including private-runtime correspondence.
  const branch = selectedApplicationAssemblyProviderProfileAuthority(graph, provider.id);
  if (!branch || branch.variant !== selectedProfile) throw new Error(`Workflow worker ${consumer} WorkflowEngine native local selected branch is missing or foreign.`);
  validateAssemblyWorkflowEngineCredentialConfig(config, namespace, { id: consumer }, selectedProfile, selectedBinding);
  return Object.freeze({ kind: 'native-local', providerNodeId: provider.id, profile: selectedProfile,
    bindingId: selectedBinding.bindingId, implementationId: selectedBinding.implementationId,
    configurationDigest: selectedBinding.configurationDigest });
}

/**
 * Shared credential boundary for every compiler-owned WorkflowEngine
 * consumer. Profile identity and branch credentials are validated once from
 * the application-owned authority before a sibling emits its own artifact.
 */
export function validateWorkflowEngineCredentialBinding(
  graph: ApplicationGraph,
  provider: ApplicationProviderNode,
  namespace: string,
  consumer: string,
  executionTarget: WorkflowContract['executionTarget'] = 'kubernetes',
): WorkflowCredentialProfile | undefined {
  if (executionTarget === 'local' && (selectedApplicationProfileAuthorityKind(graph) === 'assembly' || provider.config?.assemblyBinding !== undefined)) {
    validateNativeLocalWorkflowCredentialBinding(graph, provider, namespace, consumer);
    return undefined;
  }
  const nodes = new Map(graph.nodes.map((node) => [node.id, node]));
  const authorityKind = selectedApplicationProfileAuthorityKind(graph);
  const selectedProfile = selectedApplicationProfileAuthority(graph);
  const selectedBinding = selectedApplicationAssemblyProviderAuthority(graph, provider.id);
  if (authorityKind === 'assembly') {
    const providerConfig = objectConfig(provider.config);
    const aliasOf = stringConfig(providerConfig.aliasOf);
    if (!selectedProfile || !selectedBinding || !aliasOf) {
      throw new Error(
        `Workflow worker ${consumer} WorkflowEngine selected assembly binding, profile, and alias are required. `
        + 'Outside Local, provide a named '
        + 'WorkflowEngine through app.profile(app.installation.spec, ...), provide WorkflowEngine from app.inject(<that '
        + 'named engine>), and bind the same engine (named and unqualified) in the selected assembly profile.',
      );
    }
    const profileProvider = nodes.get(aliasOf);
    if (profileProvider?.kind !== 'provider' || profileProvider.interface !== provider.interface) {
      throw new Error(
        `Workflow worker ${consumer} WorkflowEngine selected assembly profile alias ${aliasOf} is missing or foreign.`,
      );
    }
    if (executionTarget === 'kubernetes') {
      const installationProfile = objectConfig(profileProvider.config?.profile);
      const installationVariants = objectConfig(installationProfile.descriptor).variants;
      if (Array.isArray(installationVariants) && !installationVariants.includes(selectedProfile)) {
        // A separate assembly owns the connection. Its legacy alias still authenticates provenance.
        applicationOwnedWorkflowProfile(graph, profileProvider, consumer);
        validateAssemblyWorkflowEngineCredentialConfig(providerConfig, namespace, { id: consumer }, selectedProfile, selectedBinding);
        return undefined;
      }
    }
  }
  const profile = validateWorkflowEngineCredentialProfile(
    graph,
    nodes,
    provider,
    namespace,
    stringConfig(graph.metadata.name),
    { id: consumer },
  );
  if (authorityKind === 'assembly' && !profile) {
    throw new Error(
      `Workflow worker ${consumer} WorkflowEngine selected assembly profile is missing or foreign.`,
    );
  }
  if (profile) {
    // An assembly profile name (for example target-free `local`) is not an
    // installation discriminator and therefore cannot select a branch from
    // the installation WorkflowEngine credential descriptor. The concrete
    // assembly implementation has already been selected in provider.config;
    // retain structural/profile-authority validation, then require its
    // credential pair to be an exact known branch rather than comparing it
    // with an unrelated selected installation branch.
    if (authorityKind === 'assembly') {
      validateAssemblyWorkflowEngineCredentialConfig(
        provider.config ?? {},
        namespace,
        { id: consumer },
        selectedProfile,
        selectedBinding,
      );
    } else {
      validateWorkflowEngineCredentialSelection(
        provider.config ?? {},
        profile,
        { id: consumer },
        selectedApplicationProfileAuthority(graph),
      );
    }
  }
  return profile;
}

/** Validate the concrete assembly's connection against the selected binding and workload. */
function validateAssemblyWorkflowEngineCredentialConfig(
  config: Readonly<Record<string, unknown>>,
  namespace: string,
  worker: Pick<ApplicationWorkflowWorkerNode, 'id'>,
  selectedProfile?: string,
  selectedBinding?: ReturnType<typeof selectedApplicationAssemblyProviderAuthority>,
): void {
  const assemblyBinding = objectConfig(config.assemblyBinding);
  const assemblyBindingApiVersion = applicationGraphStringValue(assemblyBinding.apiVersion);
  const assemblyBindingProfile = applicationGraphStringValue(assemblyBinding.profile);
  const assemblyBindingProfileDigest = applicationGraphStringValue(assemblyBinding.profileDigest);
  const assemblyBindingId = applicationGraphStringValue(assemblyBinding.bindingId);
  const assemblyImplementationId = applicationGraphStringValue(assemblyBinding.implementationId);
  const assemblyConfigurationDigest = applicationGraphStringValue(assemblyBinding.configurationDigest);
  if (assemblyBindingApiVersion !== 'archimancy.assemblyBinding/v1alpha1'
    || !selectedProfile
    || assemblyBindingProfile !== selectedProfile
    || !selectedBinding
    || assemblyBindingProfileDigest !== selectedBinding.profileDigest
    || assemblyBindingId !== selectedBinding.bindingId
    || assemblyImplementationId !== selectedBinding.implementationId
    || assemblyConfigurationDigest !== selectedBinding.configurationDigest
    || !/^sha256:[a-f0-9]{64}$/u.test(assemblyBindingProfileDigest ?? '')
    || !assemblyBindingId
    || !assemblyImplementationId
    || !/^sha256:[a-f0-9]{64}$/u.test(assemblyConfigurationDigest ?? '')) {
    throw new Error(`Workflow worker ${worker.id} WorkflowEngine concrete credentials do not carry the selected application assembly binding.`);
  }
  const selectedConfiguration = Object.fromEntries(
    Object.entries(config).filter(([key]) => ![
      'provider',
      'bindingKind',
      'aliasOf',
      'qualification',
      'assemblyBinding',
    ].includes(key)),
  );
  if (digestApplicationDeploymentValue(selectedConfiguration) !== assemblyConfigurationDigest) {
    throw new Error(`Workflow worker ${worker.id} WorkflowEngine concrete configuration does not match the selected application assembly binding.`);
  }
  if ((applicationGraphStringValue(config.namespace) ?? 'default') !== namespace || namespace.startsWith('${')) {
    throw new Error(`Workflow worker ${worker.id} WorkflowEngine selected assembly namespace does not match its workload.`);
  }
  const tokenKey = applicationGraphStringValue(config.tokenKey)
    || (stringConfig(objectConfig(config.workerTokenSecret).name) || config.provision !== false
      ? 'HATCHET_CLIENT_TOKEN'
      : 'token');
  const rawSecret = objectConfig(config.workerTokenSecret);
  if (!/^[A-Za-z_][A-Za-z0-9_.-]*$/u.test(tokenKey)) {
    throw new Error(`Workflow worker ${worker.id} WorkflowEngine concrete credentials have an invalid token key.`);
  }
  if (Object.keys(rawSecret).length > 0) {
    workflowCredentialSecretReference(rawSecret, namespace, worker.id, selectedProfile ?? 'assembly');
  }
  // A target-free assembly has no installation-profile branch to consult. Its
  // selected application binding is authenticated by the assemblyBinding
  // provenance and configuration digest above; comparing against an inactive
  // starter/developer/dedicated branch would reject a legitimate distinct
  // local credential and recreate the coincidence bug under review.
}

function workflowCredentialSecretReference(
  value: Readonly<Record<string, unknown>>,
  namespace: string,
  workerId: string,
  variant: string,
): WorkflowCredentialSecretReference {
  const allowedKeys = new Set(['apiVersion', 'kind', 'name', 'namespace']);
  if (Object.keys(value).some((key) => !allowedKeys.has(key))) {
    throw new Error(`Workflow worker ${workerId} WorkflowEngine profile branch ${variant} has an undeclared worker Secret field.`);
  }
  const apiVersion = applicationGraphStringValue(value.apiVersion);
  const kind = applicationGraphStringValue(value.kind);
  const name = applicationGraphStringValue(value.name);
  const secretNamespace = applicationGraphStringValue(value.namespace);
  if (apiVersion !== 'v1' || kind !== 'Secret' || !name || !secretNamespace || secretNamespace !== namespace || (secretNamespace.startsWith('${') && !workflowSchemaReference(secretNamespace))) {
    throw new Error(`Workflow worker ${workerId} WorkflowEngine profile branch ${variant} has an invalid worker Secret reference.`);
  }
  if (!name.startsWith('${') && !/^[a-z0-9]([a-z0-9.-]*[a-z0-9])?$/u.test(name)) {
    throw new Error(`Workflow worker ${workerId} WorkflowEngine profile branch ${variant} has an unstable worker Secret name.`);
  }
  if (name.startsWith('${') && !workflowSchemaReference(name)) {
    throw new Error(`Workflow worker ${workerId} WorkflowEngine profile branch ${variant} has an untrusted worker Secret name expression.`);
  }
  return { apiVersion, kind, name, namespace: secretNamespace };
}

function workflowSchemaReference(value: string): boolean {
  return /^\$\{schema\.spec(?:\.[A-Za-z_][A-Za-z0-9_]*)+\}$/u.test(value);
}

function workflowTokenKeySchemaReference(value: string): boolean {
  if (workflowSchemaReference(value)) return true;
  const match = /^\$\{(?<guards>.+) && dyn\((?<path>schema\.spec(?:\.[A-Za-z_][A-Za-z0-9_]*)+)\) != null \? (?<selected>schema\.spec(?:\.[A-Za-z_][A-Za-z0-9_]*)+) : (?<fallback>"(?:[^"\\]|\\.)*")\}$/u.exec(value);
  const path = match?.groups?.path;
  if (!path || match.groups?.selected !== path) return false;
  const segments = path.split('.');
  const expectedGuards = segments
    .slice(2)
    .map((_segment, index) => `has(${segments.slice(0, index + 3).join('.')})`)
    .join(' && ');
  if (match.groups?.guards !== expectedGuards) return false;
  try {
    const fallback = JSON.parse(match.groups?.fallback ?? '') as unknown;
    return typeof fallback === 'string' && /^[A-Za-z_][A-Za-z0-9_.-]*$/u.test(fallback);
  } catch {
    return false;
  }
}

function validateWorkflowEngineCredentialSelection(
  config: Readonly<Record<string, unknown>>,
  profile: WorkflowCredentialProfile,
  worker: Pick<ApplicationWorkflowWorkerNode, 'id'>,
  selectedProfile?: string,
): void {
  const tokenKeys = new Map([...profile.branches].map(([variant, branch]) => [variant, branch.tokenKey]));
  if (config.tokenKey !== undefined) {
    validateWorkflowProfileScalar(config.tokenKey, profile, tokenKeys, 'token key', worker, selectedProfile);
  }
  const secret = objectConfig(config.workerTokenSecret);
  if (Object.keys(secret).length === 0) {
    if (selectedProfile && profile.branches.get(selectedProfile)?.secret) {
      throw new Error(`Workflow worker ${worker.id} worker Secret is missing for trusted profile ${selectedProfile}.`);
    }
    return;
  }
  const fields = ['apiVersion', 'kind', 'name', 'namespace'] as const;
  for (const field of fields) {
    const expected = new Map<string, unknown | typeof workflowSelectionAbsent>(
      [...profile.branches].map(([variant, branch]) => [variant, branch.secret?.[field] ?? workflowSelectionAbsent]),
    );
    validateWorkflowProfileScalar(secret[field], profile, expected, `worker Secret ${field}`, worker, selectedProfile);
  }
}

function validateWorkflowProfileScalar(
  value: unknown,
  profile: WorkflowCredentialProfile,
  expected: ReadonlyMap<string, unknown | typeof workflowSelectionAbsent>,
  field: string,
  worker: Pick<ApplicationWorkflowWorkerNode, 'id'>,
  selectedProfile?: string,
): void {
  const normalized = applicationGraphStringValue(value);
  if (!normalized) throw new Error(`Workflow worker ${worker.id} ${field} is missing.`);
  if (selectedProfile) {
    const selected = expected.get(selectedProfile);
    if (selected === undefined || selected === workflowSelectionAbsent || selected !== normalized) {
      throw new Error(`Workflow worker ${worker.id} ${field} does not match trusted profile ${selectedProfile}.`);
    }
    return;
  }
  if (!normalized.startsWith('${')) {
    if ([...expected.values()].some((candidate) => candidate === workflowSelectionAbsent || candidate !== normalized)) {
      throw new Error(`Workflow worker ${worker.id} ${field} does not match every trusted profile branch.`);
    }
    return;
  }
  const selection = parseWorkflowProfileSelection(normalized.slice(2, -1));
  if (!selection || selection.selector !== profile.selectedBy || selection.fallback === undefined) {
    throw new Error(`Workflow worker ${worker.id} ${field} has an untrusted profile selection.`);
  }
  if (selection.branches.size !== profile.variants.length || profile.variants.some((variant) => !selection.branches.has(variant))) {
    throw new Error(`Workflow worker ${worker.id} ${field} has incomplete profile branch coverage.`);
  }
  for (const variant of profile.variants) {
    const actual = selection.branches.get(variant);
    const wanted = expected.get(variant);
    if (wanted === undefined || actual === undefined || wanted === workflowSelectionAbsent
      ? actual !== workflowSelectionAbsent
      : actual !== wanted) {
      throw new Error(`Workflow worker ${worker.id} ${field} branch ${variant} does not match trusted provenance.`);
    }
  }
  const canonicalFallback = expected.get(profile.variants[0] ?? '');
  if (canonicalFallback === undefined || selection.fallback !== canonicalFallback) {
    throw new Error(`Workflow worker ${worker.id} ${field} has an ambiguous fallback.`);
  }
}

function parseWorkflowProfileSelection(expression: string): WorkflowSelection | undefined {
  const prefix = /^\((schema\.spec(?:\.[A-Za-z_][A-Za-z0-9_]*)+)\) == ("(?:\\.|[^"\\])+") \? /u.exec(expression);
  if (!prefix) return undefined;
  const selector = prefix[1];
  const variantLiteral = prefix[2];
  if (!selector || !variantLiteral) return undefined;
  let variant: string;
  try {
    variant = JSON.parse(variantLiteral) as string;
  } catch {
    return undefined;
  }
  const branchStart = prefix[0].length;
  const branch = readWorkflowSelectionGroup(expression, branchStart);
  if (!branch || !expression.startsWith(' : ', branch.end) || expression[branch.end + 3] !== '(') return undefined;
  const otherwise = readWorkflowSelectionGroup(expression, branch.end + 3);
  if (!otherwise || otherwise.end !== expression.length) return undefined;
  const branchValue = parseWorkflowSelectionValue(branch.content);
  if (branchValue === undefined) return undefined;
  const fallbackValue = parseWorkflowSelectionValue(otherwise.content);
  const nested = fallbackValue === undefined ? parseWorkflowProfileSelection(otherwise.content) : undefined;
  if (fallbackValue === undefined && !nested) return undefined;
  const branches = new Map<string, unknown | typeof workflowSelectionAbsent>([[variant, branchValue]]);
  if (nested) {
    if (nested.selector !== selector) return undefined;
    for (const [key, value] of nested.branches) {
      if (branches.has(key)) return undefined;
      branches.set(key, value);
    }
  }
  return { selector, branches, fallback: nested ? nested.fallback : fallbackValue as unknown | typeof workflowSelectionAbsent };
}

function readWorkflowSelectionGroup(value: string, start: number): { readonly content: string; readonly end: number } | undefined {
  if (value[start] !== '(') return undefined;
  let depth = 0;
  let quote = false;
  let escaped = false;
  for (let index = start; index < value.length; index += 1) {
    const character = value[index];
    if (quote) {
      if (escaped) escaped = false;
      else if (character === '\\') escaped = true;
      else if (character === '"') quote = false;
      continue;
    }
    if (character === '"') quote = true;
    else if (character === '(') depth += 1;
    else if (character === ')' && --depth === 0) return { content: value.slice(start + 1, index), end: index + 1 };
  }
  return undefined;
}

function parseWorkflowSelectionValue(value: string): unknown | typeof workflowSelectionAbsent | undefined {
  if (value === 'omit()') return workflowSelectionAbsent;
  const serializedExpression = `\${${value}}`;
  if (workflowTokenKeySchemaReference(serializedExpression)) return serializedExpression;
  if (value.startsWith('dyn(') && value.endsWith(')')) {
    const inner = value.slice(4, -1);
    try { return JSON.parse(inner); } catch {
      return /^schema\.spec(?:\.[A-Za-z_][A-Za-z0-9_]*)+$/u.test(inner) ? `\$\{${inner}\}` : undefined;
    }
  }
  try { return JSON.parse(value); } catch {
    return /^schema\.spec(?:\.[A-Za-z_][A-Za-z0-9_]*)+$/u.test(value) ? `\$\{${value}\}` : undefined;
  }
}

function workflowActorEffects(
  graph: ApplicationGraph,
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  tasks: readonly { readonly handler: ApplicationTaskHandlerNode; readonly task: ApplicationTaskNode }[],
  namespace: string,
  worker: ApplicationWorkflowWorkerNode,
  workloadAuthority: readonly ApplicationWorkloadAuthorityEnvelope[],
): WorkflowActorEffectsContract | undefined {
  const actors: WorkflowTaskActorContract[] = [];
  const aliases: Record<string, Record<string, string>> = {};
  for (const { handler } of tasks) {
    const taskAliases: Record<string, string> = {};
    for (const reference of handler.actors ?? []) {
      const actor = nodes.get(reference.actor.nodeId);
      if (actor?.kind !== 'actor') throw new Error(`Workflow task ${handler.id} actor ${reference.alias} references missing actor ${reference.actor.nodeId}.`);
      const member = actor.definition.protocol.find((candidate) => candidate.name === reference.member);
      if (!member || member.kind !== reference.memberKind) throw new Error(`Workflow task ${handler.id} actor ${reference.alias} references incompatible member ${actor.definition.id}.${reference.member}.`);
      const operationId = `archimancy://actors/${actor.definition.id}/operations/${reference.member}`;
      const envelope = workloadAuthority.find((candidate) =>
        candidate.workloadIdentity.subject === handler.id
        && candidate.operationId === operationId);
      if (!envelope) throw new Error(`Workflow task ${handler.id} actor ${reference.alias} has no workload-authority envelope for ${operationId}.`);
      assertExecutionWorkloadEnvelopeServiceIdentityConsistency({
        executionKind: 'task',
        ownerId: handler.id,
        serviceIdentity: handler.serviceIdentity,
        envelopes: [envelope],
        location: sourceSpanFromGraphLocation(handler.sourceLocation),
      });
      actors.push({
        taskHandlerId: handler.id,
        alias: reference.alias,
        actor,
        member: reference.member,
        memberKind: reference.memberKind,
        workloadAuthority: envelope,
      });
      taskAliases[reference.alias] = `${actor.definition.id}\0${reference.member}\0${reference.memberKind}`;
    }
    if (Object.keys(taskAliases).length > 0) aliases[handler.id] = taskAliases;
  }
  if (actors.length === 0) return undefined;
  const host = graph.nodes.find((node): node is ApplicationProviderNode<'ApplicationHost'> => node.kind === 'provider' && node.interface === 'ApplicationHost');
  if (!host) throw new Error(`Workflow worker ${worker.id} calls actors but the application has no ApplicationHost for the authenticated actor invocation boundary.`);
  const config = objectConfig(host.config?.host);
  const hostNamespace = applicationGraphStringValue(config.namespace) || namespace;
  if (hostNamespace !== namespace) throw new Error(`Workflow worker ${worker.id} actor invocation host is in ${hostNamespace}, but the worker is in ${namespace}.`);
  const name = kubernetesName(stringConfig(config.name) || `${graph.metadata.name}-app`);
  const port = typeof config.port === 'number' && Number.isInteger(config.port) && config.port > 0 ? config.port : 3000;
  return { actors, aliases, applicationHostNodeId: host.id, applicationEndpoint: `http://${name}.${namespace}.svc:${port}` };
}

function workflowFunctionNativeTransactions(
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  edges: readonly ApplicationGraph['edges'][number][],
  tasks: readonly {
    readonly handler: ApplicationTaskHandlerNode;
    readonly task: ApplicationTaskNode;
  }[],
  worker: ApplicationWorkflowWorkerNode,
): readonly WorkflowFunctionNativeTransactionContract[] {
  return tasks.flatMap(({ handler }) => {
    const transaction = handler.functionNativeTransaction;
    if (!transaction) return [];
    const primary = nodes.get(transaction.primaryModel.nodeId);
    if (primary?.kind !== 'model' || !primary.runtime) {
      throw new Error(
        `Workflow worker ${worker.id} function-native task ${handler.id} requires one PostgreSQL primary model runtime.`,
      );
    }
    const models = transaction.models.map((reference) => {
      const model = nodes.get(reference.nodeId);
      if (model?.kind !== 'model' || !model.runtime) {
        throw new Error(
          `Workflow worker ${worker.id} function-native task ${handler.id} participant ${reference.nodeId} has no PostgreSQL runtime.`,
        );
      }
      return model as ApplicationModelNode & {
        readonly runtime: NonNullable<ApplicationModelNode['runtime']>;
      };
    });
    const connectionEnvironments = new Set(
      models.map((model) => model.runtime.connectionEnvName),
    );
    if (
      connectionEnvironments.size !== 1
      || !connectionEnvironments.has(primary.runtime.connectionEnvName)
    ) {
      throw new Error(
        `Workflow worker ${worker.id} function-native task ${handler.id} spans multiple transactional databases. One Model.edit closure must remain inside one PostgreSQL authority.`,
      );
    }
    const outbox = transaction.outbox.map((reference) => {
      const event = nodes.get(reference.nodeId);
      if (event?.kind !== 'event') {
        throw new Error(
          `Workflow worker ${worker.id} function-native task ${handler.id} outbox ${reference.nodeId} is not a declared event.`,
        );
      }
      return event;
    });
    const modelBindings = transaction.modelBindings.map((binding) => {
      const model = nodes.get(binding.model.nodeId);
      if (model?.kind !== 'model' || !model.runtime) {
        throw new Error(
          `Workflow worker ${worker.id} function-native task ${handler.id} callback binding ${binding.identifier} has no PostgreSQL model runtime.`,
        );
      }
      return {
        identifier: binding.identifier,
        model: model as ApplicationModelNode & {
          readonly runtime: NonNullable<ApplicationModelNode['runtime']>;
        },
      };
    });
    const eventBindings = (transaction.eventBindings ?? []).map((binding) => {
      const event = nodes.get(binding.event.nodeId);
      if (event?.kind !== 'event') {
        throw new Error(
          `Workflow worker ${worker.id} function-native task ${handler.id} callback binding ${binding.identifier} does not reference a declared event.`,
        );
      }
      return { identifier: binding.identifier, event };
    });
    return [{
      taskHandlerId: handler.id,
      lifecycleEvents: nativeEditLifecycleEvents(nodes, primary, edges),
      writeModels: nativeWriteModels(nodes, transaction, edges),
      mode: transaction.mode ?? 'write',
      primaryModel: primary as ApplicationModelNode & {
        readonly runtime: NonNullable<ApplicationModelNode['runtime']>;
      },
      models,
      modelBindings,
      eventBindings,
      outbox,
    }];
  });
}

function workflowFeedEffects(
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  tasks: readonly { readonly handler: ApplicationTaskHandlerNode; readonly task: ApplicationTaskNode }[],
): WorkflowFeedEffectsContract | undefined {
  const feeds: {
    readonly handlerId: string;
    readonly alias: string;
    readonly feed: ApplicationFeedNode;
    readonly environmentName: string;
  }[] = [];
  for (const { handler } of tasks) {
    for (const binding of handler.feedBindings ?? []) {
      const feed = nodes.get(binding.feed.nodeId);
      if (feed?.kind !== 'feed') {
        throw new Error(
          `Workflow task ${handler.id} feed ${binding.alias} references missing feed ${binding.feed.nodeId}.`,
        );
      }
      feeds.push({
        handlerId: handler.id,
        alias: binding.alias,
        feed,
        environmentName: applicationRuntimeEndpointEnvironmentName(feed.id),
      });
    }
  }
  return feeds.length > 0 ? { feeds } : undefined;
}

function workflowSignalEffects(
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  handlers: readonly (
    | ApplicationTaskHandlerNode
    | ApplicationWorkflowHandlerNode
  )[],
  namespace: string,
  worker: ApplicationWorkflowWorkerNode,
): WorkflowSignalEffectsContract | undefined {
  const signals: WorkflowSignalContract[] = [];
  for (const handler of handlers) {
    for (const binding of handler.signalBindings ?? []) {
      const stream = nodes.get(`stream.${kubernetesName(binding.id)}`);
      if (stream?.kind !== 'stream') {
        throw new Error(
          `Workflow ${handler.id} signal ${binding.alias} references missing issuance stream ${binding.id}.`,
        );
      }
      assertWorkflowSecretNamespace(
        stream.database.secretNamespace,
        namespace,
        `Workflow ${handler.id} signal ${binding.alias} database Secret`,
      );
      signals.push({ handlerId: handler.id, binding, stream });
    }
  }
  if (signals.length === 0) return undefined;
  const databases = new Map(
    signals.map(({ stream }) => [
      `${stream.database.connectionEnvName}\0${stream.database.secretName}\0${stream.database.secretKey}`,
      stream.database,
    ]),
  );
  if (databases.size !== 1) {
    throw new Error(
      `Workflow worker ${worker.id} signals span ${databases.size} transactional databases; SignalStore must use one canonical primary PostgreSQL authority.`,
    );
  }
  return {
    signals,
    database: [...databases.values()][0] as ApplicationStreamNode['database'],
  };
}

function workflowObjectEffects(
	nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
	tasks: readonly { readonly handler: ApplicationTaskHandlerNode; readonly task: ApplicationTaskNode }[],
	namespace: string,
	worker: ApplicationWorkflowWorkerNode,
	executionTarget: WorkflowContract['executionTarget'],
): WorkflowObjectEffectsContract | undefined {
	const objects: WorkflowTaskObjectContract[] = [];
	const aliases: Record<string, Record<string, WorkflowTaskObjectAliasContract>> = {};
	for (const { handler } of tasks) {
		if ((handler.objects?.length ?? 0) === 0) continue;
		const taskAliases: Record<string, WorkflowTaskObjectAliasContract> = {};
		for (const reference of handler.objects ?? []) {
			const store = nodes.get(reference.store.nodeId);
			if (store?.kind !== 'objectStore') throw new Error(`Workflow task ${handler.id} object ${reference.alias} references missing store ${reference.store.nodeId}.`);
			const operations = Array.isArray(reference.operations)
				? reference.operations
				: undefined;
			if (!operations || operations.length === 0) throw new Error(`Workflow task ${handler.id} object ${reference.alias} must declare at least one operation.`);
			const supported = new Set(['put', 'get', 'head', 'delete']);
			if (operations.some(operation => !supported.has(operation))) throw new Error(`Workflow task ${handler.id} object ${reference.alias} declares an unsupported operation.`);
			if (new Set(operations).size !== operations.length) throw new Error(`Workflow task ${handler.id} object ${reference.alias} operations must be unique.`);
			if (store.deletion === 'retained' && operations.includes('delete')) throw new Error(`Workflow task ${handler.id} object ${reference.alias} cannot receive delete authority for retained store ${store.id}.`);
			const provider = nodes.get(store.provider.nodeId);
			if (provider?.kind !== 'provider' || provider.interface !== 'ObjectStorage') throw new Error(`Workflow task ${handler.id} object ${reference.alias} references missing ObjectStorage provider ${store.provider.nodeId}.`);
			const config = objectConfig(provider.config?.objectStorage);
			if (stringConfig(config.kind) !== 's3') throw new Error(`Workflow task ${handler.id} object ${reference.alias} requires an S3-compatible ObjectStorage provider.`);
			const secret = objectConfig(reference.credentialsSecret ?? config.credentialsSecret);
			const podIdentity = executionTarget === 'kubernetes' && reference.credentialsSecret === undefined
				&& applicationEksObjectStorageBinding(config, namespace);
			if (!podIdentity && !applicationGraphStringValue(secret.name)) throw new Error(`Workflow task ${handler.id} object ${reference.alias} requires a named ObjectStorage credentials Secret or a matching EKS Pod Identity binding.`);
			assertWorkflowSecretNamespace(secret.namespace, namespace, `Workflow task ${handler.id} object ${reference.alias} ObjectStorage Secret`);
			objects.push({
				taskHandlerId: handler.id,
				alias: reference.alias,
				store,
				provider,
				config,
				credentialsSecret: secret,
				credentialsSource: podIdentity ? 'pod-identity' : reference.credentialsSecret ? 'task' : 'provider',
				operations,
			});
			taskAliases[reference.alias] = { store: store.id, operations };
		}
		aliases[handler.id] = taskAliases;
	}
	if (objects.length === 0) return undefined;
	const providers = new Set(objects.map((effect) => effect.provider.id));
	if (providers.size !== 1) throw new Error(`Workflow worker ${worker.id} task object stores require one ObjectStorage provider.`);
	const credentialIdentities = new Set(objects.map(effect =>
		effect.credentialsSource === 'pod-identity' ? 'pod-identity'
			: `${applicationGraphStringValue(effect.credentialsSecret.namespace) ?? namespace}/${applicationGraphStringValue(effect.credentialsSecret.name)}`,
	));
	if (credentialIdentities.size !== 1) throw new Error(`Workflow worker ${worker.id} task object stores require one credential identity; split tasks with different credentials into separate workers.`);
	return { objects, aliases };
}

/**
 * Resolves the selected private-provider closure for any managed workload.
 * Workflow workers are its first consumer; typed HTTP/native workers consume
 * the same profile/database/Secret resolution rather than recreating it.
 */
export function managedPrivateProviderEffects(
  graph: ApplicationGraph,
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  tasks: readonly {
    readonly handler: Pick<ApplicationTaskHandlerNode, 'id' | 'providerBindings'>;
  }[],
  namespace: string,
  worker: Pick<ApplicationWorkflowWorkerNode, 'id'>,
): WorkflowPrivateProviderEffectsContract | undefined {
  const referenced = new Map<string, ApplicationProviderNode>();
  for (const { handler } of tasks) {
    for (const binding of handler.providerBindings ?? []) {
      if (!binding.privateRuntime) continue;
      const provider = nodes.get(binding.provider.nodeId);
      if (
        provider?.kind !== 'provider'
        || provider.interface !== binding.provider.interface
      ) {
        throw new Error(
          `Managed workload ${worker.id} provider binding ${binding.identifier} references missing provider ${binding.provider.nodeId}.`,
        );
      }
      referenced.set(provider.id, provider);
    }
  }
  const providers: WorkflowPrivateProviderContract[] = [];
  for (const provider of referenced.values()) {
    const assemblyBinding = objectConfig(provider.config?.assemblyBinding);
    const assemblySelected = assemblyBinding.apiVersion === 'archimancy.assemblyBinding/v1alpha1';
    const selection = assemblySelected
      ? selectedApplicationAssemblyProviderRuntimeSelection(graph, provider.id, assemblyBinding)
      : undefined;
    if (assemblySelected && !selection) {
      throw new Error(`Managed workload ${worker.id} private provider ${provider.id} has no trusted selected assembly-profile branch.`);
    }
    if (selection && !selection.matchesBinding) {
      throw new Error(`Managed workload ${worker.id} private provider ${provider.id} has no exact selected assembly binding.`);
    }
    const selectedBinding = selection?.binding;
    const selectedPlan = selection?.plan;
    const selectedImplementation = selectedBinding && selectedPlan?.implementations.find(member => member.id === selectedBinding.implementationId);
    const callbackRuntime = selectedImplementation && selectedPlan
      ? applicationExternalIdentityCallbackRuntime(selectedImplementation, selectedPlan) : undefined;
    if (callbackRuntime && selectedPlan) {
      providers.push({ provider, selectedBy: 'deployment.profile',
        branches: [{ variant: selectedPlan.profile.id, callbackRuntime, postgres: [] }] });
      continue;
    }
    const installationSelected = !assemblySelected
      && selectedApplicationProfileAuthorityKind(graph) === 'installation';
    const installationProfile = installationSelected
      ? selectedApplicationProfileProviderExecutionAuthority(graph, provider.id)
      : undefined;
    const installationVariant = installationSelected ? selectedApplicationProfileAuthority(graph) : undefined;
    const selectedInstallationBranches = installationProfile?.branches.filter(branch => branch.variant === installationVariant);
    if (installationSelected && selectedInstallationBranches?.length !== 1) {
      throw new Error(`Managed workload ${worker.id} private provider ${provider.id} has no exact selected installation branch.`);
    }
    const profile = selection ? { branches: [selection.profile] }
      : installationProfile ? { ...installationProfile, branches: selectedInstallationBranches }
        : objectConfig(provider.config?.profile);
    if (!Array.isArray(profile.branches)
      || (!assemblySelected && profile.apiVersion !== 'archimancy.profileProvider/v1alpha1')) continue;
    const selectedBy = assemblySelected ? 'deployment.profile' : stringConfig(profile.selectedBy);
    if (!assemblySelected && !/^schema\.spec(?:\.[A-Za-z_][A-Za-z0-9_]*)+$/u.test(selectedBy)) {
      throw new Error(
        `Managed workload ${worker.id} private provider ${provider.id} must use one direct schema.spec profile discriminator.`,
      );
    }
    // TypeKro may preserve graph-aware array method semantics on a captured
    // profile branch collection. Materialize its iterable into an ordinary
    // array before transforming it into the compiler-owned runtime contract;
    // otherwise `.map()` can return an expression proxy rather than branch
    // records that a generated worker can enumerate.
    const branches = [...profile.branches].map((value) => {
      const branch = objectConfig(value);
      const variant = stringConfig(branch.variant);
      if (!variant) {
        throw new Error(
          `Managed workload ${worker.id} private provider ${provider.id} has a profile branch without a variant.`,
        );
      }
      const runtimeValue = branch.privateRuntime;
      if (runtimeValue === undefined) return { variant, postgres: [] };
      const runtime = runtimeValue as ApplicationProviderPrivateRuntimeContract;
      if (runtime.apiVersion !== 'archimancy.providerRuntime/v1alpha1') {
        throw new Error(
          `Managed workload ${worker.id} provider ${provider.id}.${variant} has an unsupported private runtime contract.`,
        );
      }
      for (const credential of runtime.credentials) {
        if (
          credential.secret.apiVersion !== 'v1'
          || credential.secret.kind !== 'Secret'
          || !applicationGraphStringValue(credential.secret.name)?.trim()
          || !applicationGraphStringValue(credential.key)?.trim()
        ) {
          throw new Error(
            `Managed workload ${worker.id} provider ${provider.id}.${variant} credential ${credential.alias} must name one exact v1 Secret key.`,
          );
        }
        assertWorkflowSecretNamespace(
          credential.secret.namespace,
          namespace,
          `Managed workload ${worker.id} provider ${provider.id}.${variant} credential ${credential.alias}`,
        );
      }
      const postgres = runtime.postgres.map((dependency) => {
        const databaseProvider = nodes.get(dependency.databaseProviderNodeId);
        if (
          databaseProvider?.kind !== 'provider'
          || databaseProvider.interface !== 'TransactionalDatabase'
        ) {
          throw new Error(
            `Managed workload ${worker.id} provider ${provider.id}.${variant} PostgreSQL dependency ${dependency.alias} references missing TransactionalDatabase provider ${dependency.databaseProviderNodeId}.`,
          );
        }
        const authoredConfig = objectConfig(
          databaseProvider.config?.transactionalDatabase,
        );
        const config = selectedPrivateProviderPostgresConfig(
          authoredConfig,
          selectedBy,
          variant,
          provider.id,
          dependency.alias,
        );
        if (applicationGraphStringValue(config.kind) === 'local-postgres') {
          if (!selectedBinding) throw new Error(`Managed workload ${worker.id} provider ${provider.id} native PostgreSQL dependency requires the selected implementation plan.`);
          return { alias: dependency.alias, provider: databaseProvider, database: 'archimancy',
            runtimeConnection: applicationPrivatePostgresConnectionIdentity(selectedBinding.implementationId, dependency.alias) };
        }
        if (applicationGraphStringValue(config.kind) !== 'postgres') {
          throw new Error(
          `Managed workload ${worker.id} provider ${provider.id}.${variant} PostgreSQL dependency ${dependency.alias} requires a PostgreSQL implementation.`,
          );
        }
        const connectionSecret = objectConfig(config.connectionSecret);
        const clusterName = applicationGraphStringValue(config.clusterName)
          || applicationGraphStringValue(config.name);
        const secretName = applicationGraphStringValue(connectionSecret.name)
          || (clusterName && !clusterName.includes('${')
            ? `${clusterName}-app`
            : '');
        const secretNamespace = applicationGraphStringValue(connectionSecret.namespace)
          || applicationGraphStringValue(config.namespace)
          || namespace;
        if (!secretName) {
          throw new Error(
            `Managed workload ${worker.id} provider ${provider.id}.${variant} PostgreSQL dependency ${dependency.alias} requires an exact connection Secret name.`,
          );
        }
        assertWorkflowSecretNamespace(
          secretNamespace,
          namespace,
          `Managed workload ${worker.id} provider ${provider.id}.${variant} PostgreSQL dependency ${dependency.alias}`,
        );
        return {
          alias: dependency.alias,
          provider: databaseProvider,
          database: applicationGraphStringValue(config.database)
            || applicationGraphStringValue(config.name)
            || dependency.alias,
          secret: {
            name: secretName,
            key: applicationGraphStringValue(config.connectionSecretKey) || 'uri',
            namespace: secretNamespace,
          },
        };
      });
      return { variant, runtime, postgres };
    });
    if (branches.some((branch) => branch.runtime)) {
      if (branches.some((branch) => !branch.runtime)) {
        throw new Error(
          `Managed workload ${worker.id} private provider ${provider.id} must declare runtime construction for every selected profile branch.`,
        );
      }
      if (!Array.isArray(branches)) {
        throw new Error(
          `Managed workload ${worker.id} private provider ${provider.id} did not materialize concrete profile branches.`,
        );
      }
      providers.push({ provider, selectedBy, branches });
    }
  }
  if (providers.length === 0) return undefined;
  const selectors = new Set(providers.map(({ selectedBy }) => selectedBy));
  if (selectors.size !== 1) {
    throw new Error(
      `Managed workload ${worker.id} private providers span multiple profile discriminators; split them into separately selected workloads.`,
    );
  }
  const secrets = graph.nodes.filter((node): node is ApplicationRuntimeSecretNode => node.kind === 'runtimeSecret');
  const runtimeSecrets = secrets.length > 0
    ? { runtimeSecrets: { application: graph.metadata.name, secrets, writers: runtimeSecretWriterWorkers(graph, secrets) } }
    : {};
  const selectedPlan = selectedApplicationImplementationPlanAuthority(graph);
  if (selectedPlan) {
    return {
      providers: selectedPrivateProviderRuntimeClosure(
        selectedPlan, providers, graph, nodes, namespace, worker.id,
      ),
      ...runtimeSecrets,
    };
  }
  if (providers.some(({ provider, branches }) =>
    objectConfig(provider.config?.assemblyBinding).apiVersion === 'archimancy.assemblyBinding/v1alpha1'
    && branches.some(({ runtime }) => (runtime?.providers?.length ?? 0) > 0))) {
    throw new Error(`Managed workload ${worker.id} private provider dependencies require the trusted selected implementation plan.`);
  }
  return {
    providers: providers.sort((left, right) =>
      left.provider.id.localeCompare(right.provider.id)),
    ...runtimeSecrets,
  };
}

function selectedPrivateProviderRuntimeClosure(
  plan: ApplicationImplementationPlan,
  roots: readonly WorkflowPrivateProviderContract[],
  graph: ApplicationGraph,
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  namespace: string,
  workerId: string,
): readonly WorkflowPrivateProviderContract[] {
  if (plan.profile.id !== selectedApplicationProfileAuthority(graph)) {
    throw new Error(`Managed workload ${workerId} private provider plan does not match its selected profile.`);
  }
  const implementations = new Map<string, ApplicationImplementationPlan['implementations'][number]>(
    plan.implementations.map((node) => [node.id, node]),
  );
  const rootsByImplementation = new Map<string, WorkflowPrivateProviderContract>();
  const aliases = new Map<string, Set<string>>();
  for (const root of roots) {
    const authority = selectedApplicationAssemblyProviderAuthority(graph, root.provider.id);
    if (!authority || !implementations.has(authority.implementationId)) {
      throw new Error(`Managed workload ${workerId} private provider ${root.provider.id} lost its selected implementation plan identity.`);
    }
    const prior = rootsByImplementation.get(authority.implementationId);
    if (prior && canonicalJsonV1String(prior.branches) !== canonicalJsonV1String(root.branches)) {
      throw new Error(`Managed workload ${workerId} shared private implementation ${authority.implementationId} has divergent selected branches.`);
    }
    if (!prior) rootsByImplementation.set(authority.implementationId, root);
    const providerAliases = aliases.get(authority.implementationId) ?? new Set<string>();
    providerAliases.add(root.provider.id);
    aliases.set(authority.implementationId, providerAliases);
  }
  // Read all ids (including any caller-supplied iterator) before the exact
  // authority proof. Only private immutable binding records are consumed below;
  // no graph/node getter runs between this proof and alias collection.
  const providerNodeIds: string[] = [];
  for (const node of nodes.values()) {
    if (node.kind === 'provider') providerNodeIds.push(node.id);
  }
  for (const authority of selectedApplicationAssemblyProviderAuthorities(graph, providerNodeIds)) {
    const providerAliases = aliases.get(authority.implementationId) ?? new Set<string>();
    providerAliases.add(authority.providerNodeId);
    aliases.set(authority.implementationId, providerAliases);
  }
  const ordered: WorkflowPrivateProviderContract[] = [];
  const complete = new Set<string>();
  const visiting = new Set<string>();
  const visit = (implementationId: string): void => {
    if (complete.has(implementationId)) return;
    if (visiting.has(implementationId)) {
      throw new Error(`Managed workload ${workerId} private provider dependency cycle reaches ${implementationId}.`);
    }
    visiting.add(implementationId);
    const implementation = implementations.get(implementationId);
    if (!implementation) {
      throw new Error(`Managed workload ${workerId} private provider dependency ${implementationId} is missing from its selected plan.`);
    }
    const root = rootsByImplementation.get(implementationId);
    const runtime = implementation.privateRuntime ?? root?.branches[0]?.runtime;
    if (!runtime) {
      const callbackRuntime = applicationExternalIdentityCallbackRuntime(implementation, plan);
      if (!callbackRuntime) throw new Error(`Managed workload ${workerId} private provider dependency ${implementationId} has no selected private constructor or captured identity callbacks.`);
      const provider: ApplicationProviderNode = root?.provider ?? {
        id: `provider.private-${createHash('sha256').update(implementationId).digest('hex').slice(0, 16)}`,
        kind: 'provider', name: implementation.identity.capability.interface, stability: 'experimental',
        interface: 'IdentityProvider', implementation: 'captured-identity-callbacks',
      };
      ordered.push({ provider, selectedBy: 'deployment.profile', implementationId,
        providerNodeIds: [...(aliases.get(implementationId) ?? [])].sort(), dependencies: [],
        branches: [{ variant: plan.profile.id, callbackRuntime, postgres: [] }] });
      visiting.delete(implementationId); complete.add(implementationId);
      return;
    }
    for (const credential of runtime.credentials) {
      if (credential.secret.apiVersion !== 'v1'
        || credential.secret.kind !== 'Secret'
        || !applicationGraphStringValue(credential.secret.name)?.trim()
        || !applicationGraphStringValue(credential.key)?.trim()) {
        throw new Error(`Managed workload ${workerId} private provider ${implementationId} has an invalid credential reference.`);
      }
      assertWorkflowSecretNamespace(credential.secret.namespace, namespace,
        `Managed workload ${workerId} private provider ${implementationId} credential ${credential.alias}`);
    }
    if (root?.branches[0]?.runtime
      && implementation.privateRuntime
      && canonicalJsonV1String(root.branches[0].runtime) !== canonicalJsonV1String(implementation.privateRuntime)) {
      throw new Error(`Managed workload ${workerId} private provider ${implementationId} constructor differs from its trusted selected branch.`);
    }
    const edges = plan.dependencies.filter((edge) =>
      edge.consumer === implementationId && edge.visibility === 'private'
    );
    const declared = runtime.providers ?? [];
    if (new Set(declared.map(({ slot }) => slot)).size !== declared.length
      || declared.some(({ slot, operations }) => {
        const edge = edges.find((candidate) => candidate.slot === slot);
        return !edge || canonicalJsonV1String([...operations].sort()) !== canonicalJsonV1String([...edge.operations].sort());
      })
      || edges.some((edge) => edge.operations.length > 0 && !declared.some(({ slot }) => slot === edge.slot))) {
      throw new Error(`Managed workload ${workerId} private provider ${implementationId} operation slots differ from its selected implementation plan.`);
    }
    const dependencies = declared.map(({ slot, operations }) => {
      const edge = edges.find((candidate) => candidate.slot === slot);
      if (!edge) throw new Error(`Managed workload ${workerId} private provider ${implementationId} has no edge for ${slot}.`);
      visit(edge.dependency);
      return { edgeId: edge.id, slot, implementationId: edge.dependency, operations: [...operations] };
    });
    const providerAliases = [...(aliases.get(implementationId) ?? [])].sort();
    const selectedProvider = providerAliases.map((id) => nodes.get(id)).find(
      (node): node is ApplicationProviderNode => node?.kind === 'provider',
    );
    // typecast: canonical capability identity was resolved against the
    // versioned provider token before this synthetic private runtime is built.
    const provider: ApplicationProviderNode = root?.provider ?? selectedProvider ?? {
      id: `provider.private-${createHash('sha256').update(implementationId).digest('hex').slice(0, 16)}`,
      kind: 'provider',
      name: implementation.identity.capability.interface,
      stability: 'experimental',
      interface: implementation.identity.capability.interface.split('/')[0] as ApplicationProviderNode['interface'],
      implementation: runtime.implementation,
    };
    const branches = root?.branches ?? [{
      variant: plan.profile.id,
      runtime,
      postgres: privateProviderPostgresDependencies(runtime, provider, nodes, namespace, workerId, plan.profile.id, implementationId),
    }];
    ordered.push({
      provider,
      selectedBy: 'deployment.profile',
      branches,
      implementationId,
      assemblyProfile: Object.freeze({
        application: plan.application,
        name: plan.profile.id,
        digest: plan.profile.digest,
        implementationId,
      }),
      providerNodeIds: providerAliases,
      dependencies,
    });
    visiting.delete(implementationId);
    complete.add(implementationId);
  };
  for (const implementationId of rootsByImplementation.keys()) visit(implementationId);
  return ordered;
}

function privateProviderPostgresDependencies(
  runtime: ApplicationProviderPrivateRuntimeContract,
  provider: ApplicationProviderNode,
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  namespace: string,
  workerId: string,
  selectedProfile: string,
  implementationId: string,
): readonly WorkflowPrivateProviderPostgresDependency[] {
  return runtime.postgres.map((dependency) => {
    const databaseProvider = nodes.get(dependency.databaseProviderNodeId);
    if (databaseProvider?.kind !== 'provider' || databaseProvider.interface !== 'TransactionalDatabase') {
      throw new Error(`Managed workload ${workerId} private provider ${provider.id} PostgreSQL ${dependency.alias} references a missing database provider.`);
    }
    const config = selectedPrivateProviderPostgresConfig(
      objectConfig(databaseProvider.config?.transactionalDatabase),
      'deployment.profile',
      selectedProfile,
      provider.id,
      dependency.alias,
    );
    if (applicationGraphStringValue(config.kind) === 'local-postgres') {
      return { alias: dependency.alias, provider: databaseProvider, database: 'archimancy',
        runtimeConnection: applicationPrivatePostgresConnectionIdentity(implementationId, dependency.alias) };
    }
    if (applicationGraphStringValue(config.kind) !== 'postgres') {
      throw new Error(`Managed workload ${workerId} private provider ${provider.id} PostgreSQL ${dependency.alias} requires a selected PostgreSQL implementation.`);
    }
    const connectionSecret = objectConfig(config.connectionSecret);
    const clusterName = applicationGraphStringValue(config.clusterName)
      || applicationGraphStringValue(config.name);
    const secretName = applicationGraphStringValue(connectionSecret.name)
      || (clusterName && !clusterName.includes('${') ? `${clusterName}-app` : '');
    const secretNamespace = applicationGraphStringValue(connectionSecret.namespace)
      || applicationGraphStringValue(config.namespace)
      || namespace;
    if (!secretName) {
      throw new Error(`Managed workload ${workerId} private provider ${provider.id} PostgreSQL ${dependency.alias} requires an exact connection Secret name.`);
    }
    assertWorkflowSecretNamespace(secretNamespace, namespace,
      `Managed workload ${workerId} private provider ${provider.id} PostgreSQL ${dependency.alias}`);
    return {
      alias: dependency.alias,
      provider: databaseProvider,
      database: applicationGraphStringValue(config.database)
        || applicationGraphStringValue(config.name)
        || dependency.alias,
      secret: {
        name: secretName,
        key: applicationGraphStringValue(config.connectionSecretKey) || 'uri',
        namespace: secretNamespace,
      },
    };
  });
}

export function privateProviderDatabaseConsumerNodeIds(effects: WorkflowPrivateProviderEffectsContract | undefined): readonly string[] {
  const secrets = effects?.runtimeSecrets?.secrets ?? [];
  return [...new Set((effects?.providers ?? []).flatMap(provider => provider.branches.flatMap(branch => [
    ...branch.postgres.flatMap(dependency => dependency.runtimeConnection ? [dependency.runtimeConnection.consumerNodeId] : []),
    // A runtime secret reader opens generations through its own slot.
    ...(provider.implementationId && branch.runtime
      ? secrets.filter(secret => secret.readers.some(reader => reader.implementation === branch.runtime?.implementation))
        .map(secret => applicationPrivatePostgresConnectionIdentity(provider.implementationId ?? '', applicationRuntimeSecretConnectionAlias(secret.name)).consumerNodeId)
      : []),
  ])))].sort();
}

function selectedPrivateProviderPostgresConfig(
  config: Readonly<Record<string, unknown>>,
  selectedBy: string,
  variant: string,
  providerId: string,
  alias: string,
): Readonly<Record<string, unknown>> {
  if (applicationGraphStringValue(config.kind) !== 'application-provider-selection') {
    return config;
  }
  if (applicationGraphStringValue(config.selector) !== selectedBy) {
    throw new Error(
      `Workflow provider ${providerId}.${variant} PostgreSQL dependency ${alias} must use the same profile discriminator as its provider.`,
    );
  }
  const cases = objectConfig(config.cases);
  if (!Object.hasOwn(cases, variant)) {
    throw new Error(
      `Workflow provider ${providerId}.${variant} PostgreSQL dependency ${alias} has no matching database profile branch.`,
    );
  }
  return objectConfig(cases[variant]);
}

function workflowProviderAccountingEffects(
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  tasks: readonly { readonly handler: ApplicationTaskHandlerNode; readonly task: ApplicationTaskNode }[],
  worker: ApplicationWorkflowWorkerNode,
): WorkflowProviderAccountingEffectsContract | undefined {
  const bindings: WorkflowProviderAccountingContract[] = [];
  const aliases: Record<string, Record<string, string>> = {};
  for (const { handler } of tasks) {
    const taskAliases: Record<string, string> = {};
    for (const reference of handler.providerAccounting ?? []) {
      const callModel = nodes.get(reference.callModel.nodeId);
      const costModel = nodes.get(reference.costModel.nodeId);
      if (callModel?.kind !== 'model' || !callModel.runtime || costModel?.kind !== 'model' || !costModel.runtime) {
        throw new Error(`Workflow task ${handler.id} provider accounting ${reference.alias} requires two PostgreSQL models.`);
      }
      const connectionIdentity = (runtime: NonNullable<ApplicationModelNode['runtime']>) => ({
        connectionKind: runtime.connectionKind ?? 'kubernetes-secret',
        providerNodeId: runtime.providerNodeId ?? null,
        clusterName: runtime.clusterName ?? null,
        secretName: runtime.secretName ?? null,
        secretKey: runtime.secretKey ?? null,
        secretNamespace: runtime.secretNamespace ?? null,
        authorityName: runtime.authorityName ?? null,
        database: runtime.database,
        environmentName: runtime.connectionEnvName,
        schema: runtime.nativeRelational?.schema ?? 'public',
      });
      if (canonicalJsonV1String(connectionIdentity(callModel.runtime)) !== canonicalJsonV1String(connectionIdentity(costModel.runtime))) {
        throw new Error('WORKFLOW_PROVIDER_ACCOUNTING_CONNECTION_BINDING_MISMATCH');
      }
      const accessIdentity = (runtime: NonNullable<ApplicationModelNode['runtime']>) => {
        const access = runtime.nativeRelational?.access;
        if (!access) return null;
        if (!access.contextSchema) throw new Error('WORKFLOW_PROVIDER_ACCOUNTING_ACCESS_SCHEMA_MISSING');
        return {context:access.context,contextSchema:access.contextSchema,setting:access.setting};
      };
      if (canonicalJsonV1String(accessIdentity(callModel.runtime)) !== canonicalJsonV1String(accessIdentity(costModel.runtime))) {
        throw new Error('WORKFLOW_PROVIDER_ACCOUNTING_ACCESS_BINDING_MISMATCH');
      }
      const prior = bindings.find(binding => binding.name === reference.name);
      if (prior && (prior.callModel.id !== callModel.id || prior.costModel.id !== costModel.id)) {
        throw new Error('WORKFLOW_PROVIDER_ACCOUNTING_MODEL_BINDING_MISMATCH');
      }
      bindings.push({
        taskHandlerId: handler.id,
        alias: reference.alias,
        name: reference.name,
        callModel: { ...callModel, runtime: callModel.runtime },
        costModel: { ...costModel, runtime: costModel.runtime },
      });
      taskAliases[reference.alias] = reference.name;
    }
    aliases[handler.id] = taskAliases;
  }
  if (bindings.length === 0) return undefined;
  const databases = new Set(bindings.map(({ callModel }) => callModel.runtime.connectionEnvName));
  if (databases.size !== 1) throw new Error(`Workflow worker ${worker.id} provider accounting handles require one PostgreSQL authority.`);
  return { bindings, aliases };
}

function workflowProjectionEffects(
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  tasks: readonly { readonly handler: ApplicationTaskHandlerNode; readonly task: ApplicationTaskNode }[],
  namespace: string,
  _worker: ApplicationWorkflowWorkerNode,
): WorkflowProjectionEffectsContract | undefined {
  const projections: WorkflowTaskProjectionContract[] = [];
  const aliases: Record<string, Record<string, string>> = {};
  for (const { handler } of tasks) {
    if ((handler.projections?.length ?? 0) === 0) continue;
    const taskAliases: Record<string, string> = {};
    for (const reference of handler.projections ?? []) {
      const candidate = nodes.get(reference.projection.nodeId);
      if (candidate?.kind !== 'projection' || candidate.storage !== 'online' || !candidate.online) throw new Error(`Workflow task ${handler.id} projection ${reference.alias} is not a generation-scoped online projection.`);
      const projection = candidate as ApplicationProjectionNode & { readonly online: NonNullable<ApplicationProjectionNode['online']> };
      const stream = nodes.get(projection.source.nodeId);
      if (stream?.kind !== 'stream') throw new Error(`Workflow task ${handler.id} projection ${reference.alias} references missing source stream ${candidate.source.nodeId}.`);
      assertWorkflowSecretNamespace(stream.database.secretNamespace, namespace, `Workflow task ${handler.id} projection ${reference.alias} database Secret`);
      const indexProvider = nodes.get(projection.provider.nodeId);
      const indexConfig =
        indexProvider?.kind === 'provider'
          ? objectConfig(indexProvider.config?.indexStore)
          : {};
      if (
        indexProvider?.kind !== 'provider'
        || indexProvider.interface !== 'IndexStore'
        || stringConfig(indexConfig.kind) !== 'valkey'
      ) {
        const observed =
          indexProvider?.kind === 'provider'
            ? `${indexProvider.interface}/${indexProvider.implementation} (${stringConfig(indexConfig.kind) || 'missing config.indexStore.kind'})`
            : indexProvider?.kind ?? 'missing';
        throw new Error(
          `Workflow task ${handler.id} projection ${reference.alias} requires a Valkey-compatible IndexStore provider; observed ${observed}.`,
        );
      }
      const indexNamespace = applicationGraphStringValue(indexConfig.namespace) || namespace;
      if (indexNamespace !== namespace) throw new Error(`Workflow task ${handler.id} projection ${reference.alias} IndexStore is in ${indexNamespace}, but the worker is in ${namespace}.`);
      const indexSecret = objectConfig(objectConfig(indexConfig.authentication).secret);
      assertWorkflowSecretNamespace(indexSecret.namespace, namespace, `Workflow task ${handler.id} projection ${reference.alias} IndexStore Secret`);
      const artifacts = nodes.get(reference.artifacts.nodeId);
      if (artifacts?.kind !== 'objectStore') throw new Error(`Workflow task ${handler.id} projection ${reference.alias} references missing artifact store ${reference.artifacts.nodeId}.`);
      if (!artifacts.contentTypes.includes('application/vnd.archimancy.projection-segment+json') || !artifacts.contentTypes.includes('application/vnd.archimancy.projection-rebuild+json')) {
        throw new Error(`Workflow task ${handler.id} projection ${reference.alias} artifact store must allow the Archimancy projection segment and manifest content types.`);
      }
      const objectProvider = nodes.get(artifacts.provider.nodeId);
      if (objectProvider?.kind !== 'provider' || objectProvider.interface !== 'ObjectStorage') throw new Error(`Workflow task ${handler.id} projection ${reference.alias} references missing ObjectStorage provider ${artifacts.provider.nodeId}.`);
      const objectConfigValue = objectConfig(objectProvider.config?.objectStorage);
      if (stringConfig(objectConfigValue.kind) !== 's3') throw new Error(`Workflow task ${handler.id} projection ${reference.alias} requires an S3-compatible ObjectStorage provider.`);
      const objectSecret = objectConfig(objectConfigValue.credentialsSecret);
      assertWorkflowSecretNamespace(objectSecret.namespace, namespace, `Workflow task ${handler.id} projection ${reference.alias} ObjectStorage Secret`);
      const rebuildCandidate = projection.online.rebuild.source ? nodes.get(projection.online.rebuild.source.nodeId) : undefined;
      const rebuildModel = rebuildCandidate?.kind === 'model' && rebuildCandidate.runtime?.provider === 'postgres' && rebuildCandidate.runtime.nativeRelational
        ? rebuildCandidate as ApplicationModelNode & { readonly runtime: NonNullable<ApplicationModelNode['runtime']> }
        : undefined;
      if (projection.online.rebuild.source && !rebuildModel) throw new Error(`Workflow task ${handler.id} projection ${reference.alias} authoritative rebuild source must be a promoted native PostgreSQL model.`);
      if (rebuildModel && rebuildModel.runtime.connectionEnvName !== stream.database.connectionEnvName) {
        throw new Error(`Workflow task ${handler.id} projection ${reference.alias} authoritative model and catch-up stream must share one PostgreSQL authority.`);
      }
      if (rebuildModel && !projection.online.rebuild.mapSource) throw new Error(`Workflow task ${handler.id} projection ${reference.alias} authoritative rebuild source has no snapshot mapper.`);
      for (const [role, unresolved] of [
        ['map', projection.handlerUnresolved], ['partition', projection.online.partitionUnresolved], ['key', projection.online.keyUnresolved],
        ['score', projection.online.scoreUnresolved], ['value', projection.online.valueUnresolved], ['remove', projection.online.removeUnresolved],
        ['snapshot', projection.online.rebuild.mapUnresolved], ['stream partition', rebuildModel ? stream.partitionUnresolved : undefined],
      ] as const) if (unresolved?.length) throw new Error(`Workflow task ${handler.id} projection ${reference.alias} ${role} callback contains unresolved identifiers: ${unresolved.join(', ')}.`);
      projections.push({ taskHandlerId: handler.id, alias: reference.alias, projection, stream, indexProvider, indexConfig, artifacts, objectProvider, objectConfig: objectConfigValue, ...(rebuildModel ? { rebuildModel } : {}), bounds: reference.bounds });
      taskAliases[reference.alias] = projection.id;
    }
    aliases[handler.id] = taskAliases;
  }
  if (projections.length === 0) return undefined;
  return { projections, aliases };
}

function workflowQueryEffects(
  graph: ApplicationGraph,
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  tasks: readonly { readonly handler: ApplicationTaskHandlerNode; readonly task: ApplicationTaskNode }[],
  namespace: string,
  worker: ApplicationWorkflowWorkerNode,
): WorkflowQueryEffectsContract | undefined {
  const queries: WorkflowTaskQueryContract[] = [];
  const aliases: Record<string, Record<string, string>> = {};
  const cursorSecrets = new Map<string, { readonly name: string; readonly key: string; readonly id: string }>();
  for (const { handler } of tasks) {
    if ((handler.queries?.length ?? 0) === 0) continue;
    if (!handler.serviceIdentity && !handler.operationPrincipalSource) throw new Error(`Workflow task ${handler.id} declares queries without a service-principal derivation.`);
    if (handler.operationPrincipalSource && (handler.operationPrincipalUnresolved?.length ?? 0) > 0) throw new Error(`Workflow task ${handler.id} service principal contains unresolved identifiers: ${handler.operationPrincipalUnresolved?.join(', ')}.`);
    const taskAliases: Record<string, string> = {};
    for (const reference of handler.queries ?? []) {
      const query = nodes.get(reference.query.nodeId);
      if (query?.kind !== 'query') throw new Error(`Workflow task ${handler.id} query ${reference.alias} references missing query ${reference.query.nodeId}.`);
      const gateways = applicationQueryExecutionGateways(graph, query.id);
      if (gateways.length !== 1) throw new Error(`Workflow task ${handler.id} query ${reference.alias} must be exposed by exactly one generated gateway; found ${gateways.length}.`);
      const candidate = gateways[0] as ApplicationGatewayNode;
      if (!candidate.deployment || !candidate.cursorSecret) throw new Error(`Workflow task ${handler.id} query ${reference.alias} gateway ${candidate.id} has no deployment cursor Secret.`);
      const gatewayNamespace = applicationGraphStringValue(candidate.deployment.namespace) || namespace;
      if (gatewayNamespace !== namespace) throw new Error(`Workflow task ${handler.id} query ${reference.alias} gateway ${candidate.id} is in ${gatewayNamespace}, but the worker is in ${namespace}.`);
      assertWorkflowSecretNamespace(candidate.cursorSecret.namespace, namespace, `Workflow task ${handler.id} query ${reference.alias} cursor Secret`);
      const secretName = applicationGraphStringValue(candidate.cursorSecret.name);
      if (!secretName || !candidate.cursorSecret.key) throw new Error(`Workflow task ${handler.id} query ${reference.alias} gateway cursor Secret is not concrete.`);
      const secretNamespace = applicationGraphStringValue(candidate.cursorSecret.namespace) || namespace;
      const authorityId = workflowQueryAuthorityId(secretNamespace, secretName, candidate.cursorSecret.key);
      cursorSecrets.set(`${secretName}\0${candidate.cursorSecret.key}`, { name: secretName, key: candidate.cursorSecret.key, id: authorityId });
      const publicId = query.publicId ?? `${query.name}.${query.version}`;
      const route = candidate.routes.snapshots.replace(':query', encodeURIComponent(publicId));
      const serviceName = kubernetesName(`${graph.metadata.name}-${candidate.name}`);
      const gateway = candidate as ApplicationGatewayNode & { readonly deployment: NonNullable<ApplicationGatewayNode['deployment']>; readonly cursorSecret: NonNullable<ApplicationGatewayNode['cursorSecret']> };
      // Generated task workers and query gateways are required to share a
      // namespace, so the short service name also works when that namespace is
      // an installation-time expression rather than a compiler-time literal.
      queries.push({
        taskHandlerId: handler.id,
        alias: reference.alias,
        query,
        gateway,
        endpoint: `http://${serviceName}:${candidate.deployment.port}${route}`,
        endpointBaseUrl: `http://${serviceName}:${candidate.deployment.port}`,
        endpointPath: route,
        endpointEnvironmentName: applicationRuntimeEndpointEnvironmentName(gateway.id),
        authorityId,
      });
      taskAliases[reference.alias] = publicId;
    }
    aliases[handler.id] = taskAliases;
  }
  if (queries.length === 0) return undefined;
  const authorities = [...cursorSecrets.values()].sort((left, right) => left.id.localeCompare(right.id)).map(({ id, name, key }) => ({ id, name, key, environmentName: `ARCHIMANCY_TASK_QUERY_AUTHORITY_${id.slice('query-authority-'.length).toUpperCase()}` }));
  return { queries, aliases, authorities };
}

function workflowQueryAuthorityId(namespace: string, name: string, key: string): string {
  return `query-authority-${createHash('sha256').update(`${namespace}\0${name}\0${key}`).digest('hex')}`;
}

function workflowOperationEffects(
  graph: ApplicationGraph,
  nodes: ReadonlyMap<string, ApplicationGraph['nodes'][number]>,
  tasks: readonly { readonly handler: ApplicationTaskHandlerNode; readonly task: ApplicationTaskNode }[],
  namespace: string,
  worker: ApplicationWorkflowWorkerNode,
  workloadAuthority: readonly ApplicationWorkloadAuthorityEnvelope[],
): WorkflowOperationEffectsContract | undefined {
  const operations: WorkflowTaskOperationContract[] = [];
  const aliases: Record<string, Record<string, WorkflowOperationAliasContract>> = {};
  const eventLogs = new Map<string, ApplicationProviderNode>();
  for (const { handler } of tasks) {
    if ((handler.operations?.length ?? 0) === 0) continue;
    if (!handler.serviceIdentity && !handler.operationPrincipalSource) throw new Error(`Workflow task ${handler.id} declares operations without a service-principal derivation.`);
    if (handler.operationPrincipalSource && (handler.operationPrincipalUnresolved?.length ?? 0) > 0) throw new Error(`Workflow task ${handler.id} operation principal contains unresolved identifiers: ${handler.operationPrincipalUnresolved?.join(', ')}.`);
    const taskAliases: Record<string, WorkflowOperationAliasContract> = {};
    for (const operation of handler.operations ?? []) {
      validateWorkflowExecutionBinding(handler.id, operation.alias, operation.authority.binding);
      const command = nodes.get(operation.command.nodeId);
      const commandHandler = nodes.get(operation.handler.nodeId);
      if (command?.kind !== 'command' || commandHandler?.kind !== 'commandHandler' || commandHandler.command.nodeId !== command.id) {
        throw new Error(`Workflow task ${handler.id} operation ${operation.alias} has an invalid command binding.`);
      }
      const model = nodes.get(commandHandler.model.nodeId);
      if (model?.kind !== 'model' || !model.runtime) throw new Error(`Workflow task ${handler.id} operation ${operation.alias} has no relational model runtime.`);
      const processors = [...nodes.values()].filter(
        (candidate): candidate is ApplicationProcessorNode =>
          candidate.kind === 'processor'
          && candidate.handlers.some(
            (reference) => reference.nodeId === commandHandler.id,
          ),
      );
      if (processors.length !== 1 || !processors[0]?.eventLog) {
        throw new Error(`Workflow task ${handler.id} operation ${operation.alias} must resolve exactly one generated command processor EventLog binding; found ${processors.length}.`);
      }
      const eventLog = nodes.get(processors[0].eventLog.nodeId);
      if (eventLog?.kind !== 'provider' || eventLog.interface !== 'EventLog') {
        throw new Error(`Workflow task ${handler.id} operation ${operation.alias} references missing EventLog provider ${processors[0].eventLog.nodeId}.`);
      }
      eventLogs.set(eventLog.id, eventLog);
      const envelope = workloadAuthority.find((candidate) =>
        candidate.operationId === operation.authority.operationId
        && candidate.workloadIdentity.subject === handler.id);
      if (!envelope) {
        throw new Error(`Workflow task ${handler.id} operation ${operation.alias} has no compiled workload authority envelope.`);
      }
      assertExecutionWorkloadEnvelopeServiceIdentityConsistency({
        executionKind: 'task',
        ownerId: handler.id,
        serviceIdentity: handler.serviceIdentity,
        envelopes: [envelope],
        location: sourceSpanFromGraphLocation(handler.sourceLocation),
      });
      assertWorkflowSecretNamespace(model.runtime.secretNamespace, namespace, `Workflow task ${handler.id} operation ${operation.alias} database Secret`);
      operations.push({
        taskHandlerId: handler.id,
        alias: operation.alias,
        authority: operation.authority,
        handler: commandHandler,
        command,
        model: model as ApplicationModelNode & { readonly runtime: NonNullable<ApplicationModelNode['runtime']> },
      });
      taskAliases[operation.alias] = {
        commandId: `${command.contract.name}.${command.contract.version}`,
        operationId: operation.authority.operationId,
        boundKeys: operation.authority.binding?.boundKeys ?? [],
        ...(operation.authority.binding
          ? { projectionSource: operation.authority.binding.projectionSource }
          : {}),
        envelope,
      };
    }
    aliases[handler.id] = taskAliases;
  }
  if (operations.length === 0) return undefined;
  if (eventLogs.size !== 1) throw new Error(`Workflow worker ${worker.id} task operations require exactly one EventLog provider.`);
  const eventLog = [...eventLogs.values()][0] as ApplicationProviderNode;
  const connectionSecret = objectConfig(eventLog.config?.connectionSecret);
  assertWorkflowSecretNamespace(connectionSecret.namespace, namespace, `Workflow worker ${worker.id} EventLog Secret`);
  return {
    operations,
    aliases,
    eventLog,
    contextSecret: {
      name: kubernetesName(`${graph.metadata.name}-context`),
      key: 'key',
    },
  };
}

function assertWorkflowSecretNamespace(value: unknown, namespace: string, owner: string): void {
  const secretNamespace = applicationGraphStringValue(value);
  if (secretNamespace && secretNamespace !== namespace) throw new Error(`${owner} is in namespace ${secretNamespace}, but its generated worker is in ${namespace}.`);
}

function validateWorkflowCapability(
  provider: ApplicationProviderNode,
  namespace: string,
  worker: ApplicationWorkflowWorkerNode,
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws',
): void {
  if (provider.interface === 'AI') {
    validateWorkflowAIProvider(provider, worker, executionTarget);
    return;
  }
  if (provider.interface !== 'StructuredGeneration') throw new Error(`Workflow worker ${worker.id} has no runtime adapter for capability ${provider.interface}.`);
  const config = provider.config ?? {};
  const selection = structuredGenerationSelection(config);
  if (selection) {
    for (const [branch, candidate] of [...Object.entries(selection.cases), ['default', selection.default] as const]) {
      validateStructuredGenerationCandidate(provider, candidate, namespace, worker, branch);
    }
    return;
  }
  validateStructuredGenerationCandidate(provider, config, namespace, worker);
}

function validateWorkflowAIProvider(
  provider: ApplicationProviderNode,
  worker: ApplicationWorkflowWorkerNode,
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws',
): void {
  const config = workflowAIProviderForTarget(
    objectConfig(provider.config?.ai),
    executionTarget,
    worker,
  );
  const candidates = workflowAIProviderCandidates(config);
  if (candidates.length === 0 || candidates.some((candidate) => Object.keys(candidate).length === 0)) {
    throw new Error(`Workflow worker ${worker.id} AI capability ${provider.id} has no portable provider configuration.`);
  }
  for (const candidate of candidates) {
    const kind = stringConfig(candidate.kind);
    if (kind === 'ai-deterministic' || kind === 'ai-disabled') continue;
    if (kind !== 'envoy-ai-gateway') {
      throw new Error(`Workflow worker ${worker.id} AI capability ${provider.id} has unsupported provider ${kind || '<missing>'}.`);
    }
    if (candidate.provision === false) {
      const models = objectConfig(candidate.models);
      if (Object.keys(models).length === 0) {
        throw new Error(
          `Workflow worker ${worker.id} AI capability ${provider.id} external inference has no model routes.`,
        );
      }
      for (const [model, routeValue] of Object.entries(models)) {
        const backends = objectConfig(routeValue).backends;
        const selected = objectConfig(Array.isArray(backends) ? backends[0] : undefined);
        const endpoint = applicationGraphStringValue(selected.endpoint);
        if (!endpoint || !applicationGraphStringValue(selected.model)) {
          throw new Error(
            `Workflow worker ${worker.id} external AI model ${model} requires one concrete endpoint and model.`,
          );
        }
        if (
          !endpoint.startsWith('${')
          && new URL(endpoint).protocol !== 'https:'
          && selected.allowInsecureHttp !== true
        ) {
          throw new Error(
            `Workflow worker ${worker.id} external AI model ${model} must use HTTPS unless allowInsecureHttp is explicit.`,
          );
        }
      }
    }
  }
}

function workflowAIProviderForTarget(
  config: Readonly<Record<string, unknown>>,
  target: 'kubernetes' | 'local' | 'aws-local' | 'aws',
  worker: ApplicationWorkflowWorkerNode,
): Readonly<Record<string, unknown>> {
  if (config.kind === 'application-target-provider-selection') {
    const selected = objectConfig(objectConfig(config.targets)[target]);
    if (Object.keys(selected).length === 0) {
      throw new Error(
        `Workflow worker ${worker.id} AI capability has no ${target} deployment-target branch.`,
      );
    }
    return workflowAIProviderForTarget(selected, target, worker);
  }
  if (config.kind !== 'application-provider-selection') return config;
  return {
    ...config,
    cases: Object.fromEntries(
      Object.entries(objectConfig(config.cases)).map(([variant, candidate]) => [
        variant,
        workflowAIProviderForTarget(objectConfig(candidate), target, worker),
      ]),
    ),
    default: workflowAIProviderForTarget(
      objectConfig(config.default),
      target,
      worker,
    ),
  };
}

function workflowAIProviderCandidates(
  config: Readonly<Record<string, unknown>>,
): readonly Readonly<Record<string, unknown>>[] {
  if (config.kind === 'application-provider-selection') {
    return [
      ...Object.values(objectConfig(config.cases)).flatMap((candidate) =>
        workflowAIProviderCandidates(objectConfig(candidate))),
      ...workflowAIProviderCandidates(objectConfig(config.default)),
    ];
  }
  if (config.kind === 'application-target-provider-selection') {
    return Object.values(objectConfig(config.targets)).flatMap((candidate) =>
      workflowAIProviderCandidates(objectConfig(candidate)));
  }
  return [config];
}

function workflowNativeAIContract(
  graph: ApplicationGraph,
  capabilities: readonly ApplicationProviderNode[],
  worker: ApplicationWorkflowWorkerNode,
  executionTarget: 'kubernetes' | 'local' | 'aws-local' | 'aws',
): WorkflowNativeAIContract | undefined {
  const providers = capabilities.filter((provider) => provider.interface === 'AI');
  if (providers.length === 0) return undefined;
  if (providers.length !== 1) {
    throw new Error(
      `Workflow worker ${worker.id} requires ${providers.length} logical AI providers. One worker may bind exactly one qualified AI capability.`,
    );
  }
  const provider = providers[0]!;
  const providerConfig = workflowAIProviderForTarget(
    objectConfig(provider.config?.ai),
    executionTarget,
    worker,
  );
  const stateModels = graph.nodes.filter(
    (node): node is ApplicationModelNode & {
      readonly runtime: NonNullable<ApplicationModelNode['runtime']>;
    } => node.kind === 'model'
      && Boolean(node.runtime)
      && node.common?.runtimeRoles?.includes('archimancy.conversation-state/v1') === true,
  );
  if (stateModels.length !== 1) {
    throw new Error(
      `Workflow worker ${worker.id} native AI requires exactly one model with runtime role archimancy.conversation-state/v1; found ${stateModels.length}.`,
    );
  }
  const state = stateModels[0]!;
  const access = state.runtime.nativeRelational?.access;
  return {
    provider,
    physicalProviderId: physicalProviderId(graph, provider),
    providerConfig,
    state,
    ...(access ? { conversationAccess: { setting: access.setting } } : {}),
  };
}

function physicalProviderId(
  graph: ApplicationGraph,
  provider: ApplicationProviderNode,
): string {
  const providers = new Map(graph.nodes.flatMap((node) =>
    node.kind === 'provider' ? [[node.id, node] as const] : []));
  const visited = new Set<string>();
  let current = provider;
  while (true) {
    if (visited.has(current.id)) {
      throw new Error(`Workflow AI provider alias cycle includes ${current.id}.`);
    }
    visited.add(current.id);
    const aliasOf = stringConfig(current.config?.aliasOf);
    if (!aliasOf) return current.id;
    const target = providers.get(aliasOf);
    if (!target || target.interface !== provider.interface) {
      throw new Error(
        `Workflow AI provider ${current.id} aliases missing or incompatible provider ${aliasOf}.`,
      );
    }
    current = target;
  }
}

function validateStructuredGenerationCandidate(
  provider: ApplicationProviderNode,
  config: Readonly<Record<string, unknown>>,
  namespace: string,
  worker: ApplicationWorkflowWorkerNode,
  branch?: string,
): void {
  const implementation = stringConfig(config.kind) || provider.implementation;
  const label = branch ? `${provider.id} branch ${branch}` : provider.id;
  if (implementation === 'structured-generation-deterministic') return;
  if (implementation !== 'structured-generation-http') throw new Error(`StructuredGeneration provider ${label} has unsupported implementation ${implementation}.`);
  const secret = objectConfig(config.credentialSecret);
  if (Object.keys(secret).length > 0 && Object.keys(objectConfig(config.credential)).length > 0) {
    throw new Error(`StructuredGeneration provider ${label} must choose credential or credentialSecret, not both.`);
  }
  const secretNamespace = applicationGraphStringValue(secret.namespace);
  if (secretNamespace && secretNamespace !== namespace) throw new Error(`Workflow worker ${worker.id} cannot read StructuredGeneration Secret ${secretNamespace}/${stringConfig(secret.name)} from namespace ${namespace}.`);
  const endpoint = applicationGraphStringValue(config.endpoint);
  if (!endpoint) throw new Error(`StructuredGeneration provider ${label} requires an endpoint.`);
  if (worker.deployment.egress === 'sameNamespace' && !endpoint.startsWith('${')) {
    const hostname = new URL(endpoint).hostname;
    if (!hostname.endsWith('.svc') && !hostname.endsWith('.svc.cluster.local')) {
      throw new Error(`Workflow worker ${worker.id} uses sameNamespace egress but StructuredGeneration endpoint ${hostname} is outside the namespace.`);
    }
  }
}

export function structuredGenerationSelection(config: Readonly<Record<string, unknown>>): StructuredGenerationSelectionConfig | undefined {
  if (config.kind !== 'application-provider-selection') return undefined;
  const selector = stringConfig(config.selector);
  const cases = objectConfig(config.cases);
  const fallback = objectConfig(config.default);
  if (!/^schema\.spec(?:\.[A-Za-z_][A-Za-z0-9_]*)+$/.test(selector) || Object.keys(fallback).length === 0) {
    throw new Error('StructuredGeneration provider selection must use a direct schema.spec discriminator and declare a default provider.');
  }
  const normalizedCases = Object.fromEntries(Object.entries(cases).map(([name, candidate]) => {
    const value = objectConfig(candidate);
    if (Object.keys(value).length === 0) throw new Error(`StructuredGeneration provider selection branch ${name} must be an object provider.`);
    return [name, value];
  }));
  return { selector, cases: normalizedCases, default: fallback };
}

export function structuredGenerationSelectedScalar(
  selection: StructuredGenerationSelectionConfig,
  select: (candidate: Readonly<Record<string, unknown>>) => unknown,
  fallback: string | number | boolean,
): string {
  const otherwise = applicationGraphScalarExpression(select(selection.default) ?? fallback);
  const expression = Object.entries(selection.cases).reduceRight(
    (current, [name, candidate]) => `${selection.selector} == ${JSON.stringify(name)} ? ${applicationGraphScalarExpression(select(candidate) ?? fallback)} : (${current})`,
    otherwise,
  );
  return `\${${expression}}`;
}

function applicationGraphScalarExpression(value: unknown): string {
  if (typeof value === 'string') {
    const expression = /^\$\{(.+)\}$/.exec(value)?.[1];
    return expression ?? JSON.stringify(value);
  }
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  if (typeof value === 'boolean') return String(value);
  throw new Error('StructuredGeneration selected runtime fields must be scalar installation values.');
}

/** The workflow workers whose task handlers write each runtime secret. */
export function runtimeSecretWriterWorkers(
  graph: ApplicationGraph,
  secrets: readonly ApplicationRuntimeSecretNode[],
): Readonly<Record<string, readonly string[]>> {
  const handlers = new Map(graph.nodes.flatMap(node => node.kind === 'taskHandler' ? [[node.id, node] as const] : []));
  return Object.freeze(Object.fromEntries(secrets.map(secret => [secret.name, Object.freeze(graph.nodes
    .filter((node): node is ApplicationWorkflowWorkerNode => node.kind === 'workflowWorker'
      && node.handlers.some(reference => handlers.get(reference.nodeId)?.runtimeSecrets?.some(written => written.nodeId === secret.id)))
    .map(worker => worker.id).sort())])));
}
