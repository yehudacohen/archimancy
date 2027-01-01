import { kubernetesName as normalizeKubernetesName } from '../kubernetes-naming.js';
import { generatedHostnameTopologySpreadConstraints, generatedListenHttpServerSource, generatedMainModuleEnteredSource, generatedPreferredHostnamePodAntiAffinity, generatedRequiredEnvSource, generatedShutdownSource } from '../generated-worker-prelude.js';
import { generatedLivenessWithStartupProbe } from '@archimancy/deployment-contract';
import { nativeRuntimePackagePlugin } from '../pipeline/runtime-entrypoint.js';
import { createHash } from 'node:crypto';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  ApplicationGraph,
  ApplicationHandlerDependencies,
  ApplicationModelNode,
  ApplicationProviderNode,
} from '@archimancy/core';
import type { ApplicationFrameworkCredentialDependency } from '@archimancy/deployment-contract';
import { generatedCallbackFactoryModule } from '../application-callback-module.js';
import type { GeneratedApplicationContainerArtifact } from '../application-containers/index.js';
import { applicationGraphStringValue, validateApplicationWorkflowTokenSecretReference } from '../application-installation-values.js';
import { archimancyWorkspaceSourcePlugin } from '../bundling/index.js';
import {
  buildGeneratedNodeBundle,
  finalizeGeneratedWorkerArtifact,
} from '../bundling/worker-artifact-finalizer.js';
import { settleCompilerEmissions } from '../emission-settlement.js';
import { handlerSourceMetadataPlugin } from '../pipeline/entrypoint-handler-instrumentation.js';
import { validateWorkflowEngineCredentialBinding } from '../application-workflows/contracts.js';
import { generatedRivetWorkflowContractPoolsOption, generatedRivetWorkflowShardingOption, workflowRivetEngineEnvironmentFromGraph } from '../application-workflows/resources.js';
import { generatedContainerEnvironment, type GeneratedEnvironmentEntry, secretKeyRefEnv } from '../generated-container-environment.js';

const runtimeImage = 'node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a';

export interface GeneratedApplicationManagedModelArtifact {
  readonly name: string;
  readonly providerId: string;
  readonly modelIds: readonly string[];
  readonly sourcePath: string;
  readonly sourceMapPath: string;
  readonly manifestPath: string;
  readonly metafilePath: string;
  readonly digest: string;
  readonly sizeBytes: number;
  readonly container: GeneratedApplicationContainerArtifact;
  readonly resources: readonly GeneratedApplicationManagedModelResource[];
  readonly frameworkCredentials: readonly ApplicationFrameworkCredentialDependency[];
}

export interface GeneratedApplicationManagedModelResource {
  readonly apiVersion: string;
  readonly kind: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly spec?: Readonly<Record<string, unknown>>;
}

interface ManagedModelContract {
  readonly graph: ApplicationGraph;
  readonly graphName: string;
  readonly provider: ApplicationProviderNode<'OperatorRuntime'>;
  readonly namespace: string;
  readonly name: string;
  readonly port: number;
  readonly models: readonly (ApplicationModelNode & {
    readonly runtime: NonNullable<ApplicationModelNode['runtime']>;
    readonly managed: NonNullable<ApplicationModelNode['managed']>;
  })[];
  readonly storeSchemas: Readonly<Record<string, string | undefined>>;
  readonly workflow?: {
    readonly provider: ApplicationProviderNode<'WorkflowEngine'>;
    readonly targets: readonly {
      readonly identifier: string;
      readonly nodeId: string;
      readonly contract: {
        readonly name: string;
        readonly version: string;
        readonly input: Readonly<Record<string, unknown>>;
        readonly output: Readonly<Record<string, unknown>>;
      };
    }[];
    readonly credential?: { readonly secretName: string; readonly key: string };
  };
}

/** Emits the maintained PostgreSQL-backed distributed OperatorRuntime. */
export async function emitGeneratedApplicationManagedModels(options: {
  readonly graph: ApplicationGraph;
  readonly outDir: string;
  readonly entrypoint: string;
  readonly executionTarget?: 'kubernetes' | 'local' | 'aws-local' | 'aws';
  readonly packRetainedRuntime?: boolean;
}): Promise<readonly GeneratedApplicationManagedModelArtifact[]> {
  const models = options.graph.nodes.filter(
    (node): node is ApplicationModelNode & {
      readonly runtime: NonNullable<ApplicationModelNode['runtime']>;
      readonly managed: NonNullable<ApplicationModelNode['managed']>;
    } => node.kind === 'model' && Boolean(node.runtime && node.managed),
  );
  if (models.length === 0) return [];
  if (options.executionTarget !== undefined && options.executionTarget !== 'kubernetes') return [];
  const providerIds = [...new Set(models.map(({ managed }) => managed.runtime.nodeId))];
  const artifacts: GeneratedApplicationManagedModelArtifact[] = [];
  for (const providerId of providerIds) {
    const provider = options.graph.nodes.find(
      (node): node is ApplicationProviderNode<'OperatorRuntime'> =>
        node.kind === 'provider'
        && node.interface === 'OperatorRuntime'
        && node.id === providerId,
    );
    if (!provider) {
      throw new Error(`Managed models reference missing OperatorRuntime provider ${providerId}.`);
    }
    if (provider.implementation === 'kubernetes-operator-runtime') {
      const incompatible = models.filter(({ managed }) => managed.runtime.nodeId === providerId).filter((model) => {
        const store = options.graph.nodes.find((node) => node.kind === 'provider' && node.id === model.managed.store.nodeId);
        return store?.kind !== 'provider' || store.implementation !== 'kubernetes-managed-model-store';
      });
      if (incompatible.length > 0) {
        throw new Error(
          `Kubernetes OperatorRuntime cannot reconcile non-Kubernetes managed model(s) ${incompatible.map(({ name }) => name).sort().join(', ')}. `
          + 'Bind OperatorRuntime.distributed(...) for PostgreSQL managed models.',
        );
      }
      continue;
    }
    if (provider.implementation !== 'distributed-operator-runtime') {
      throw new Error(`Kubernetes compilation cannot lower OperatorRuntime implementation ${provider.implementation}.`);
    }
    const selected = models.filter(({ managed }) => managed.runtime.nodeId === providerId);
    const contract = managedModelContract(options.graph, provider, selected);
    artifacts.push(await emitManagedModelArtifact(options, contract));
  }
  return artifacts;
}

async function emitManagedModelArtifact(
  options: {
    readonly graph: ApplicationGraph;
    readonly outDir: string;
    readonly entrypoint: string;
    readonly packRetainedRuntime?: boolean;
  },
  contract: ManagedModelContract,
): Promise<GeneratedApplicationManagedModelArtifact> {
  const artifactDir = join(options.outDir, contract.name);
  await mkdir(artifactDir, { recursive: true });
  const callbackWrites = contract.models.flatMap((model) => {
    const reconcile = model.managed.reconcile;
    return [
      ...(reconcile ? [() => writeCallback(artifactDir, model, 'reconcile', reconcile)] : []),
      ...model.managed.finalizers.map((finalizer, index) =>
        () => writeCallback(artifactDir, model, `finalizer-${index}`, finalizer)),
    ];
  });
  await settleCompilerEmissions(callbackWrites, write => write());
  const generatedEntrypoint = join(artifactDir, 'managed-model-operator.generated.ts');
  const sourcePath = join(artifactDir, 'managed-model-operator.mjs');
  const sourceMapPath = `${sourcePath}.map`;
  const manifestPath = join(artifactDir, 'managed-model-operator.manifest.json');
  const metafilePath = join(artifactDir, 'managed-model-operator.esbuild-meta.json');
  await writeFile(generatedEntrypoint, generatedManagedModelSource(contract));
  const result = await buildGeneratedNodeBundle({
    entryPoint: generatedEntrypoint,
    outfile: sourcePath,
    applicationEntrypoint: options.entrypoint,
    lineLimit: 120,
    disableTemplateLiterals: true,
    plugins: [
      nativeRuntimePackagePlugin('kubernetes', options.entrypoint, true),
      handlerSourceMetadataPlugin(options.entrypoint, { includeMaintainedPackages: false, runtimeGraph: options.graph }),
      archimancyWorkspaceSourcePlugin(),
    ],
  });
  const finalized = await finalizeGeneratedWorkerArtifact({
    graphName: contract.graphName,
    workloadName: contract.name,
    role: 'managed-model-operator',
    artifactDir,
    sourcePath,
    sourceMapPath,
    entrypoint: '/app/managed-model-operator.mjs',
    baseImage: runtimeImage,
    metafile: result.metafile,
    manifestPath,
    metafilePath,
    packRetainedRuntime: Boolean(options.packRetainedRuntime),
    buildResources: ({ container, digest }) => managedModelResources(contract, container.image, digest),
    buildManifest: ({ container, digest, sizeBytes, resources }) => ({
      apiVersion: 'archimancy.managedModelOperator/v1alpha1',
      kind: 'GeneratedApplicationManagedModelOperator',
      metadata: { name: contract.name },
      spec: {
        graph: contract.graphName,
        provider: contract.provider.id,
        models: contract.models.map(({ id }) => id),
        activation: 'checkpointedBeforeReadiness',
        runtime: { source: sourcePath, sourceMap: sourceMapPath, digest, sizeBytes },
        container,
        resources: resources.map(({ apiVersion, kind, metadata }) => ({ apiVersion, kind, metadata })),
      },
    }),
  });
  return {
    name: contract.name,
    providerId: contract.provider.id,
    modelIds: contract.models.map(({ id }) => id),
    sourcePath,
    sourceMapPath,
    manifestPath,
    metafilePath,
    digest: finalized.digest,
    sizeBytes: finalized.sizeBytes,
    container: finalized.container,
    resources: finalized.resources,
    frameworkCredentials: finalized.frameworkCredentials,
  };
}

async function writeCallback(
  directory: string,
  model: ManagedModelContract['models'][number],
  role: string,
  callback: {
    readonly handlerSource: string;
    readonly handlerDependencies?: ApplicationHandlerDependencies;
    readonly handlerUnresolved?: readonly string[];
  },
): Promise<void> {
  if (callback.handlerUnresolved?.length) {
    throw new Error(
      `Managed model ${model.name} ${role} callback has unresolved identifiers: ${callback.handlerUnresolved.join(', ')}.`,
    );
  }
  await writeFile(
    join(directory, callbackFile(model, role)),
    generatedCallbackFactoryModule({
      source: callback.handlerSource,
      ...(callback.handlerDependencies ? { dependencies: callback.handlerDependencies } : {}),
      injectedIdentifiers: model.managed.workflowBindings?.map(({ identifier }) => identifier) ?? [],
      replacedCapturedIdentifiers: model.managed.workflowBindings?.map(({ identifier }) => identifier) ?? [],
      exportName: 'createCallback',
    }),
  );
}

function generatedManagedModelSource(contract: ManagedModelContract): string {
  const isRivetWorkflowEngine = contract.workflow?.provider.implementation === 'rivet-workflows';
  const hasModelConnections = uniqueConnections(contract.models).length > 0;
  const workflowImports = contract.workflow
    ? `import { AsyncLocalStorage } from 'node:async_hooks';
${hasModelConnections ? "import { createPostgresWorkflowScheduleStore, withDurableWorkflowScheduleRegistry } from '@archimancy/archimancy/workflow-runtime';\n" : ''}import { installApplicationWorkflowRuntimeResolver } from '@archimancy/archimancy/workflow-runtime-resolvers';
${isRivetWorkflowEngine
  ? "import { createRivetWorkflowRuntime, parseRivetWorkflowContractPools, resolveRivetWorkflowSharding } from '@archimancy/runtime-rivet/workflow-runtime';"
  : "import { createHatchetWorkflowRuntime } from '@archimancy/runtime-hatchet';"}`
    : '';
  const baseWorkflowRuntime = isRivetWorkflowEngine
    ? `createRivetWorkflowRuntime({
  endpoint: requiredEnv('ARCHIMANCY_RIVET_ENDPOINT'),
  namespace: process.env.ARCHIMANCY_RIVET_WORKFLOW_NAMESPACE?.trim() || process.env.ARCHIMANCY_RIVET_NAMESPACE?.trim() || 'default',
  pool: process.env.ARCHIMANCY_RIVET_WORKFLOW_POOL?.trim() || ${JSON.stringify(stringConfig(contract.workflow?.provider.config?.pool) || 'workflows')},
  ...(process.env.ARCHIMANCY_RIVET_TOKEN?.trim() ? { token: process.env.ARCHIMANCY_RIVET_TOKEN.trim() } : {}),
  ${generatedRivetWorkflowContractPoolsOption(contract.graph, contract.workflow?.provider.config ?? {})}
  ${generatedRivetWorkflowShardingOption()}
})`
    : "createHatchetWorkflowRuntime({ kind: 'hatchet', tls: process.env.HATCHET_CLIENT_TLS_STRATEGY === 'tls' })";
  const workflowRuntime = contract.workflow
    ? `const workflowRuntime = ${hasModelConnections
      ? `withDurableWorkflowScheduleRegistry(${baseWorkflowRuntime}, {
  applicationId: ${JSON.stringify(contract.graphName)},
  store: createPostgresWorkflowScheduleStore({
    sql: sql0,
    applicationId: ${JSON.stringify(contract.graphName)},
    onSchemaMissing: (table) => console.warn('[archimancy-workflow-schedules] table not yet migrated; skipping durable workflow schedule persistence:', table),
  }),
})`
      : baseWorkflowRuntime};
const directWorkflowScope = new AsyncLocalStorage();
installApplicationWorkflowRuntimeResolver(() => directWorkflowScope.getStore());
function managedWorkflowValue(schema, value, name, role) { const normalized = normalizedSchema(schema, name + '.' + role); const result = normalized.validate(value); if (!result.ok) throw createApplicationSchemaValidationFailure('archimancy-workflow-' + role + '-invalid: ' + name + ': ' + result.error.message, result.error); return result.value; }
function managedWorkflowHandle(contract) { const name = contract.name + '.' + contract.version; return Object.assign(
  async (input, metadata) => managedWorkflowValue(contract.output, await workflowRuntime.run(name, managedWorkflowValue(contract.input, input, name, 'input'), metadata), name, 'output'),
  {
    start: (input, metadata) => workflowRuntime.start(name, managedWorkflowValue(contract.input, input, name, 'input'), metadata),
    schedule: (input, at, metadata) => workflowRuntime.schedule(name, managedWorkflowValue(contract.input, input, name, 'input'), at, metadata),
    reconcile: (schedule, metadata) => workflowRuntime.reconcileSchedule(name, { ...schedule, input: managedWorkflowValue(contract.input, schedule.input, name, 'input') }, metadata),
  },
); }
const managedWorkflows = Object.freeze({
${contract.workflow.targets.map((target) => `  ${JSON.stringify(target.identifier)}: managedWorkflowHandle(${JSON.stringify(target.contract)}),`).join('\n')}
});
const withWorkflowRuntime = handler => async (...args) => directWorkflowScope.run(workflowRuntime, () => handler(...args));`
    : 'const managedWorkflows = Object.freeze({});\nconst withWorkflowRuntime = handler => handler;';
  const imports = contract.models.flatMap((model, modelIndex) => [
    ...(model.managed.reconcile
      ? [`import { createCallback as createReconcile${modelIndex} } from './${callbackFile(model, 'reconcile').replace(/\.ts$/u, '.js')}';`]
      : []),
    ...model.managed.finalizers.map((_, finalizerIndex) =>
      `import { createCallback as createFinalizer${modelIndex}_${finalizerIndex} } from './${callbackFile(model, `finalizer-${finalizerIndex}`).replace(/\.ts$/u, '.js')}';`),
  ]).join('\n');
  const connections = uniqueConnections(contract.models).map(({ environmentName }, index) =>
    `const sql${index} = createApplicationPostgresSql(requiredEnv(${JSON.stringify(environmentName)}));`,
  ).join('\n');
  const modelDefinitions = contract.models.map((model, index) =>
    `const model${index} = Object.freeze(${JSON.stringify(model.runtime)});`,
  ).join('\n');
  const readClientGroups = uniqueConnections(contract.models).map(({ environmentName }, index) => {
    const modelVariables = contract.models.flatMap((model, modelIndex) =>
      model.runtime.connectionEnvName === environmentName ? [`model${modelIndex}`] : []);
    return `await applicationPostgresModelReadClients(sql${index}, [${modelVariables.join(', ')}])`;
  });
  const stores = contract.models.map((model, index) => {
    const connectionIndex = uniqueConnections(contract.models).findIndex(
      ({ environmentName }) => environmentName === model.runtime.connectionEnvName,
    );
    const storeSchema = contract.storeSchemas[model.id];
    return `const store${index} = createPostgresApplicationManagedModelStore({
  sql: sql${connectionIndex},
  applicationId: ${JSON.stringify(model.runtime.managed?.applicationId ?? contract.graphName)},
  model: ${JSON.stringify(model.name)},
  statusSchemaVersion: ${JSON.stringify(model.managed.statusSchemaVersion)},
  ${storeSchema ? `schema: ${JSON.stringify(storeSchema)},` : ''}
  readValue: identity => readPostgresApplicationManagedModelValue(sql${connectionIndex}, model${index}, identity),
  deleteValue: (identity, transaction) => deletePostgresApplicationManagedModelValue(transaction, model${index}, identity),
});`;
  }).join('\n');
  const bindings = contract.models.map((model, index) => {
    const conditionTypes = [
      ...(model.managed.reconcile?.conditionTypes ?? []),
      ...model.managed.finalizers.flatMap(({ conditionTypes }) => conditionTypes),
    ];
    return `const binding${index} = Object.freeze({
  model: ${JSON.stringify(model.name)},
  status: normalizedSchema(${JSON.stringify(model.managed.status.jsonSchema)}, ${JSON.stringify(`${model.name}.status`)}),
  leaseDurationSeconds: ${model.managed.lifecycle.lease.durationSeconds},
  conditionTypes: ${JSON.stringify([...new Set(conditionTypes)].sort())},
  ${model.managed.reconcile ? `reconcile: withReads(createReconcile${index}(managedWorkflows)),` : ''}
  finalizers: [${model.managed.finalizers.map((finalizer, finalizerIndex) => `{
    name: ${JSON.stringify(finalizer.name)},
    conditionTypes: ${JSON.stringify(finalizer.conditionTypes)},
    handler: withReads(createFinalizer${index}_${finalizerIndex}(managedWorkflows)),
  }`).join(',')}],
});`;
  }).join('\n');
  const activations = contract.models.map((model, index) =>
    `const activation${index} = await store${index}.activateExisting({
  initialStatus: ${JSON.stringify(model.managed.initialStatus)},
  pageSize: 500,
  scanPage: request => scanPostgresApplicationManagedModelValues(request.transaction, model${index}, request),
});
if (!activation${index}.completed) throw new Error(${JSON.stringify(`Managed model ${model.name} activation exceeded its bounded migration window.`)});`,
  ).join('\n');
  const work = contract.models.map((model, index) =>
    `postgresApplicationOperatorWorkItem({
  store: store${index},
  binding: binding${index},
  resyncIntervalSeconds: ${model.managed.lifecycle.resync.intervalSeconds},
  maximumResyncItems: ${model.managed.lifecycle.resync.maximumItems},
})`,
  ).join(',\n');
  return `
${generatedMainModuleEnteredSource}
import { createServer } from 'node:http';
import { createApplicationSchemaValidationFailure } from '@archimancy/archimancy/schema-validation-runtime';
import { normalizeSchema } from '@archimancy/sdk/schema-runtime';
import {
  applicationPostgresModelReadClients,
  deletePostgresApplicationManagedModelValue,
  readPostgresApplicationManagedModelValue,
  scanPostgresApplicationManagedModelValues,
  withApplicationNativeModelReadClients,
} from '@archimancy/archimancy/managed-model-postgres-runtime';
import { createApplicationPostgresSql, retryTransientPostgresStartup } from '@archimancy/runtime-postgres/sql';
import { createPostgresApplicationManagedModelStore } from '@archimancy/runtime-postgres/managed-model-store';
import { createPostgresApplicationOperatorRuntime, postgresApplicationOperatorWorkItem } from '@archimancy/runtime-postgres/operator-runtime';
${workflowImports}
${imports}

${generatedRequiredEnvSource}
function normalizedSchema(schema, name) { return normalizeSchema({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', uri: 'generated:' + name }, schema }, name); }
${connections}
${modelDefinitions}
const readClients = Object.freeze(Object.assign({}, ${readClientGroups.join(', ')}));
${workflowRuntime}
const withReads = handler => withWorkflowRuntime(async (...args) => withApplicationNativeModelReadClients(readClients, () => handler(...args)));
${stores}
${bindings}
let ready = false;
let failure;
let runtime;
const server = createServer((request, response) => {
  if (request.url === '/healthz') {
    const failed = Boolean(failure || runtime?.snapshot().state === 'failed');
    response.statusCode = failed ? 500 : 200;
    response.end(failed ? String(failure || runtime?.snapshot().lastError || 'operator_failed') : 'ok');
    return;
  }
  if (request.url === '/readyz') {
    response.statusCode = ready ? 200 : 503;
    response.end(ready ? 'ready' : 'activating');
    return;
  }
  response.statusCode = 404;
  response.end('not_found');
});
${generatedListenHttpServerSource({ portExpression: String(contract.port) })}

async function bootstrap() {
  await retryTransientPostgresStartup(async () => {
    await Promise.all([${contract.models.map((_, index) => `store${index}.initialize()`).join(',')}]);
    ${activations}
  }, { label: 'managed-model-bootstrap' });
  runtime = createPostgresApplicationOperatorRuntime({ work: [${work}], maximumConcurrency: 4 });
  ready = true;
  void runtime.start().catch(error => { failure = error instanceof Error ? error.message : String(error); ready = false; });
}
void bootstrap().catch(error => { failure = error instanceof Error ? error.message : String(error); ready = false; });

let closing = false;
${generatedShutdownSource(
  `server.close(); await runtime?.close(); await Promise.all([${contract.models.map((_, index) => `store${index}.close()`).join(',')}]); await Promise.all([${uniqueConnections(contract.models).map((_, index) => `sql${index}.end()`).join(',')}]);`,
  { flagName: 'closing' },
)}
`.trimStart();
}

export function managedModelContract(
  graph: ApplicationGraph,
  provider: ApplicationProviderNode<'OperatorRuntime'>,
  models: ManagedModelContract['models'],
): ManagedModelContract {
  const namespace = applicationGraphStringValue(graph.metadata.namespace) ?? 'default';
  const storeSchemas: Record<string, string | undefined> = {};
  const workflowTargets = new Map<string, NonNullable<ManagedModelContract['workflow']>['targets'][number]>();
  const workflowEngineIds = new Set<string>();
  for (const model of models) {
    const secretNamespace = applicationGraphStringValue(model.runtime.secretNamespace) ?? namespace;
    if (secretNamespace !== namespace) {
      throw new Error(`Managed model ${model.name} is deployed to ${namespace}, but its PostgreSQL Secret is in ${secretNamespace}.`);
    }
    const store = graph.nodes.find(
      (node): node is ApplicationProviderNode<'ManagedModelStore'> =>
        node.kind === 'provider'
        && node.interface === 'ManagedModelStore'
        && node.id === model.managed.store.nodeId,
    );
    if (!store) throw new Error(`Managed model ${model.name} references missing store ${model.managed.store.nodeId}.`);
    if (store.implementation !== 'postgres-managed-model-store') {
      throw new Error(`Distributed OperatorRuntime cannot lower ${store.implementation} for managed model ${model.name}.`);
    }
    storeSchemas[model.id] = applicationGraphStringValue(store.config?.schema);
    for (const binding of model.managed.workflowBindings ?? []) {
      const target = graph.nodes.find((node) => node.id === binding.target.nodeId);
      if (!target || target.kind !== binding.kind) {
        throw new Error(`Managed model ${model.name} durable callback references missing ${binding.kind} ${binding.target.nodeId}.`);
      }
      workflowTargets.set(binding.identifier, {
        identifier: binding.identifier,
        nodeId: binding.target.nodeId,
        contract: {
          name: target.contract.name,
          version: target.contract.version,
          input: target.contract.input.jsonSchema,
          output: target.contract.output.jsonSchema,
        },
      });
    }
    if ((model.managed.workflowBindings?.length ?? 0) > 0) {
      if (!model.managed.workflowEngine) {
        throw new Error(`Managed model ${model.name} durable callback has no WorkflowEngine binding.`);
      }
      workflowEngineIds.add(model.managed.workflowEngine.nodeId);
    }
  }
  let workflow: ManagedModelContract['workflow'];
  if (workflowTargets.size > 0) {
    if (workflowEngineIds.size !== 1) {
      throw new Error(`Generated managed-model operator ${provider.id} durable callbacks require exactly one WorkflowEngine provider.`);
    }
    const [workflowEngineId] = workflowEngineIds;
    const workflowProvider = graph.nodes.find(
      (node): node is ApplicationProviderNode<'WorkflowEngine'> =>
        node.kind === 'provider'
        && node.interface === 'WorkflowEngine'
        && node.id === workflowEngineId,
    );
    if (!workflowProvider || (workflowProvider.implementation !== 'hatchet' && workflowProvider.implementation !== 'rivet-workflows')) {
      throw new Error(`Generated managed-model operator ${provider.id} durable callbacks require a supported WorkflowEngine adapter ('hatchet' or 'rivet-workflows').`);
    }
    const isRivetWorkflowEngine = workflowProvider.implementation === 'rivet-workflows';
    if (!isRivetWorkflowEngine) {
      validateApplicationWorkflowTokenSecretReference(workflowProvider.config?.workerTokenSecret, `Managed-model WorkflowEngine ${workflowProvider.id} workerTokenSecret`);
      const worker = objectConfig(workflowProvider.config?.workerTokenSecret);
      const workerNamespace = applicationGraphStringValue(worker.namespace) ?? applicationGraphStringValue(workflowProvider.config?.namespace) ?? namespace;
      const workflowProfile = validateWorkflowEngineCredentialBinding(
        graph,
        workflowProvider,
        namespace,
        `Managed-model WorkflowEngine ${workflowProvider.id}`,
      );
      const profileSelectedNamespace = Boolean(workflowProfile) && workerNamespace.startsWith('${');
      if ((!profileSelectedNamespace && workerNamespace.startsWith('${'))
        || (!workerNamespace.startsWith('${') && workerNamespace !== namespace)) {
        throw new Error(`Generated managed-model operator ${provider.id} is deployed to ${namespace}, but its WorkflowEngine worker Secret is in ${workerNamespace}.`);
      }
    }
    workflow = {
      provider: workflowProvider,
      targets: [...workflowTargets.values()].sort((left, right) => left.identifier.localeCompare(right.identifier)),
      ...(!isRivetWorkflowEngine ? { credential: managedModelWorkflowCredential(workflowProvider) } : {}),
    };
  }
  return {
    graph,
    graphName: graph.metadata.name,
    provider,
    namespace,
    name: kubernetesName(`${graph.metadata.name}-managed-models`),
    port: 8092,
    models,
    storeSchemas,
    ...(workflow ? { workflow } : {}),
  };
}

function uniqueConnections(models: ManagedModelContract['models']): readonly { readonly environmentName: string }[] {
  return [...new Set(models.map(({ runtime }) => runtime.connectionEnvName))]
    .sort()
    .map((environmentName) => ({ environmentName }));
}

function managedModelResources(
  contract: ManagedModelContract,
  image: string,
  digest: string,
): readonly GeneratedApplicationManagedModelResource[] {
  const labels = {
    'app.kubernetes.io/name': contract.name,
    'app.kubernetes.io/component': 'managed-model-operator',
    'app.kubernetes.io/managed-by': 'archimancy',
  };
  const metadata = { name: contract.name, namespace: contract.namespace, labels };
  const databaseEnvironment = uniqueConnections(contract.models).map(({ environmentName }) => {
    const model = contract.models.find(({ runtime }) => runtime.connectionEnvName === environmentName);
    if (!model) throw new Error(`Managed-model connection ${environmentName} has no model.`);
    return secretKeyRefEnv(environmentName, model.runtime.secretName, model.runtime.secretKey, false);
  });
  const environments = generatedContainerEnvironment(`Generated managed-model operator ${contract.name}`, [
    ['its model databases', databaseEnvironment],
    ...(contract.workflow ? [['its workflow engine', managedModelWorkflowEnvironment(contract.graph, contract.workflow)] as const] : []),
  ]);
  return [
    {
      apiVersion: 'networking.k8s.io/v1',
      kind: 'NetworkPolicy',
      metadata,
      spec: {
        podSelector: { matchLabels: labels },
        policyTypes: ['Ingress', 'Egress'],
        ingress: [{ ports: [{ protocol: 'TCP', port: contract.port }] }],
        egress: [
          { to: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'kube-system' } }, podSelector: { matchLabels: { 'k8s-app': 'kube-dns' } } }], ports: [{ protocol: 'UDP', port: 53 }, { protocol: 'TCP', port: 53 }] },
          { ports: [
            { protocol: 'TCP', port: 5432 },
            { protocol: 'TCP', port: 443 },
            ...(contract.workflow ? [{ protocol: 'TCP', port: 7070 }, { protocol: 'TCP', port: 8080 }] : []),
          ] },
        ],
      },
    },
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata,
      spec: {
        replicas: 2,
        selector: { matchLabels: labels },
        strategy: { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } },
        template: {
          metadata: { labels, annotations: { 'archimancy.com/runtime-digest': digest } },
          spec: {
            automountServiceAccountToken: false,
            terminationGracePeriodSeconds: 30,
            topologySpreadConstraints: generatedHostnameTopologySpreadConstraints(labels),
            affinity: generatedPreferredHostnamePodAntiAffinity(labels),
            securityContext: { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, seccompProfile: { type: 'RuntimeDefault' } },
            containers: [{
              name: 'operator',
              image,
              imagePullPolicy: 'IfNotPresent',
              command: ['node', '/app/managed-model-operator.mjs'],
              ports: [{ name: 'health', containerPort: contract.port }],
              env: environments,
              readinessProbe: { httpGet: { path: '/readyz', port: 'health' }, periodSeconds: 5, timeoutSeconds: 2 },
              ...generatedLivenessWithStartupProbe({ httpGet: { path: '/healthz', port: 'health' }, periodSeconds: 10, timeoutSeconds: 2 }),
              securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } },
              resources: { requests: { cpu: '25m', memory: '96Mi' }, limits: { cpu: '500m', memory: '256Mi' } },
            }],
          },
        },
      },
    },
  ];
}

function callbackFile(model: ApplicationModelNode, role: string): string {
  return `managed-${createHash('sha256').update(`${model.id}:${role}`).digest('hex').slice(0, 16)}.generated.ts`;
}

function managedModelWorkflowEnvironment(
  graph: ApplicationGraph,
  workflow: NonNullable<ManagedModelContract['workflow']>,
): readonly GeneratedEnvironmentEntry[] {
  if (workflow.provider.implementation === 'rivet-workflows') {
    return workflowRivetEngineEnvironmentFromGraph(graph, workflow.provider.config ?? {});
  }
  if (!workflow.credential) {
    throw new Error(`Managed-model WorkflowEngine ${workflow.provider.id} is missing its Hatchet credential.`);
  }
  const config = workflow.provider.config ?? {};
  const namespace = applicationGraphStringValue(config.namespace) ?? 'default';
  return [
    secretKeyRefEnv('HATCHET_CLIENT_TOKEN', workflow.credential.secretName, workflow.credential.key, false),
    { name: 'HATCHET_CLIENT_HOST_PORT', value: applicationGraphStringValue(config.hostPort) ?? `hatchet-engine.${namespace}.svc:7070` },
    { name: 'HATCHET_CLIENT_API_URL', value: applicationGraphStringValue(config.apiUrl) ?? `http://hatchet-api.${namespace}.svc:8080` },
    { name: 'HATCHET_CLIENT_TLS_STRATEGY', value: managedModelWorkflowTlsStrategy(config.tls) },
  ];
}

function managedModelWorkflowCredential(
  provider: ApplicationProviderNode<'WorkflowEngine'>,
): { readonly secretName: string; readonly key: string } {
  const config = provider.config ?? {};
  validateApplicationWorkflowTokenSecretReference(config.workerTokenSecret, `Managed-model WorkflowEngine ${provider.id} workerTokenSecret`);
  const worker = objectConfig(config.workerTokenSecret);
  const explicitName = applicationGraphStringValue(worker.name);
  const engineName = kubernetesName(stringConfig(config.name) || 'archimancy-hatchet');
  return {
    secretName: explicitName || (config.provision === false ? `${engineName}-worker` : 'hatchet-client-config'),
    key: stringConfig(config.tokenKey) || (explicitName || config.provision !== false ? 'HATCHET_CLIENT_TOKEN' : 'token'),
  };
}

function managedModelWorkflowTlsStrategy(value: unknown): string {
  if (value === true) return 'tls';
  if (value === false || value === undefined) return 'none';
  const expression = applicationGraphStringValue(value);
  if (!expression?.startsWith('${') || !expression.endsWith('}')) {
    throw new Error('Generated managed-model WorkflowEngine tls must be boolean or an installation expression.');
  }
  return `\${(${expression.slice(2, -1)}) ? "tls" : "none"}`;
}

function objectConfig(value: unknown): Readonly<Record<string, unknown>> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

function stringConfig(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function kubernetesName(value: string): string {
  return normalizeKubernetesName(value, { trimTrailingHyphens: false, fallback: 'managed-models' });
}
