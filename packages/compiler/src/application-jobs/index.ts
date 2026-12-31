import { kubernetesName as normalizeKubernetesName } from '../kubernetes-naming.js';
import { generatedBufferedWebRequestServerSource, generatedListenHttpServerSource, generatedMainModuleEnteredSource, generatedRequiredEnvSource, generatedShutdownSource } from '../generated-worker-prelude.js';
import { generatedLivenessWithStartupProbe } from '@archimancy/deployment-contract';
import { nativeRuntimePackagePlugin } from '../pipeline/runtime-entrypoint.js';
// typecast-file-boundary: compiler-owned Job manifests validate graph discriminants before restoring callback and provider-specific artifact contracts.
import { createHash } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import type {
  ApplicationGraph,
  ApplicationJobNode,
  ApplicationObjectStoreNode,
  ApplicationProviderNode,
  ApplicationQueryNode,
} from '@archimancy/core';
import { applicationProviderGraphNodeId, applicationTransactionalDatabaseNodeId } from '@archimancy/core';
import type { ApplicationFrameworkCredentialDependency, ApplicationRuntimeArtifact } from '@archimancy/deployment-contract';
import { applicationObjectStorageEnvironment } from '../application-object-storage-environment.js';
import { createApplicationRequiredNativeEnvironment } from '../application-required-native-environment.js';
import { generatedCallbackFactoryModule } from '../application-callback-module.js';
import type { GeneratedApplicationContainerArtifact } from '../application-containers/index.js';
import { applicationGraphStringValue } from '../application-installation-values.js';
import { archimancyWorkspaceSourcePlugin } from '../bundling/index.js';
import { buildGeneratedApplicationArtifact } from '../bundling/local-artifact-build-memo.js';
import {
  buildGeneratedNodeBundleOptions,
  finalizeGeneratedWorkerArtifact,
} from '../bundling/worker-artifact-finalizer.js';
import { shouldEmitLocalRuntimeArtifact } from '../pipeline/local-runtime-artifact-selection.js';
import { writeGeneratedBuildInput } from '../bundling/generated-build-input.js';
import { settleCompilerEmissions } from '../emission-settlement.js';
import { handlerSourceMetadataPlugin } from '../pipeline/entrypoint-handler-instrumentation.js';
import { generatedContainerEnvironment, secretKeyRefEnv } from '../generated-container-environment.js';

const runtimeImage = 'node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a';

export interface GeneratedApplicationJobArtifact {
  readonly databaseConsumerNodeIds?: readonly string[];
  readonly name: string;
  readonly providerId: string;
  readonly jobIds: readonly string[];
  readonly sourcePath: string;
  readonly sourceMapPath: string;
  readonly manifestPath: string;
  readonly metafilePath: string;
  readonly digest: string;
  readonly sizeBytes: number;
  readonly container: GeneratedApplicationContainerArtifact;
  readonly resources: readonly GeneratedApplicationJobResource[];
  readonly frameworkCredentials: readonly ApplicationFrameworkCredentialDependency[];
  /** Local only: the controller's readiness probe and the variables Local must issue before it starts. */
  readonly localReadiness?: { readonly path: string; readonly port: number };
  readonly requiredNativeEnvironment?: ApplicationRuntimeArtifact['requiredNativeEnvironment'];
}

export interface GeneratedApplicationJobResource {
  readonly apiVersion: string;
  readonly kind: string;
  readonly metadata: Readonly<Record<string, unknown>>;
  readonly spec?: Readonly<Record<string, unknown>>;
  readonly rules?: readonly Readonly<Record<string, unknown>>[];
  readonly roleRef?: Readonly<Record<string, unknown>>;
  readonly subjects?: readonly Readonly<Record<string, unknown>>[];
}

interface JobControllerContract {
  readonly executionTarget: 'kubernetes' | 'aws' | 'local';
  readonly graphName: string;
  readonly provider: ApplicationProviderNode<'JobRuntime'>;
  readonly namespace: string;
  readonly name: string;
  readonly serviceAccountName: string;
  readonly port: number;
  readonly maximumConcurrency: number;
  readonly resultRetentionSeconds: number;
  readonly progressRetentionSeconds: number;
  readonly database: {
    readonly secretName: string;
    readonly secretKey: string;
  };
  readonly queryBatches: readonly {
    readonly jobId: string;
    readonly selection: Readonly<Record<string, unknown>> & { readonly digest: string };
    readonly lowering: NonNullable<ApplicationJobNode['queryBatch']>['lowering'];
    readonly query: ApplicationQueryNode & {
      readonly selection: NonNullable<ApplicationQueryNode['selection']>;
      readonly database: NonNullable<ApplicationQueryNode['database']>;
    };
    readonly modelAccess: readonly {
      readonly context: string;
      readonly setting: string;
      readonly required?: boolean;
    }[];
  }[];
  readonly objectStores: readonly ApplicationObjectStoreNode[];
  readonly objectStoreBindings: Readonly<Record<string, readonly {
    readonly identifier: string;
    readonly store: ApplicationObjectStoreNode;
  }[]>>;
  readonly objectStorageEnvironment: readonly Readonly<Record<string, unknown>>[];
  readonly jobs: readonly ApplicationJobNode[];
}

/** Emits one immutable controller/worker artifact for maintained finite Jobs. */
export async function emitGeneratedApplicationJobs(options: {
  readonly graph: ApplicationGraph;
  readonly outDir: string;
  readonly entrypoint: string;
  readonly executionTarget?: 'kubernetes' | 'local' | 'aws-local' | 'aws';
  readonly packRetainedRuntime?: boolean;
}): Promise<readonly GeneratedApplicationJobArtifact[]> {
  const jobs = options.graph.nodes.filter(
    (node): node is ApplicationJobNode => node.kind === 'job',
  );
  if (jobs.length === 0) return [];
  const provider = options.graph.nodes.find(
    (node): node is ApplicationProviderNode<'JobRuntime'> =>
      node.kind === 'provider' && node.interface === 'JobRuntime',
  );
  if (!provider) throw new Error('Application Jobs require one selected JobRuntime provider.');
  if (!shouldEmitLocalRuntimeArtifact('job', provider.id)) return [];
  const executionTarget = options.executionTarget ?? 'kubernetes';
  if (provider.implementation === 'local-job-runtime' && executionTarget !== 'local') {
    throw new Error(`${executionTarget} compilation cannot lower the local JobRuntime.`);
  }
  const expectedImplementation = executionTarget === 'kubernetes'
    ? 'kubernetes-job-runtime'
    : executionTarget === 'aws' || executionTarget === 'aws-local'
      ? 'aws-job-runtime'
      : executionTarget === 'local' ? 'local-job-runtime' : undefined;
  if (!expectedImplementation) return [];
  if (provider.implementation !== expectedImplementation) {
    throw new Error(`${executionTarget} compilation cannot lower JobRuntime implementation ${provider.implementation}.`);
  }
  const contract = jobControllerContract(
    options.graph,
    provider,
    jobs,
    executionTarget === 'kubernetes' ? 'kubernetes' : executionTarget === 'local' ? 'local' : 'aws',
  );
  await mkdir(options.outDir, { recursive: true });
  const readers = createApplicationRequiredNativeEnvironment();
  const generatedEntrypoint = join(options.outDir, 'job-controller.generated.ts');
  const sourcePath = join(options.outDir, 'job-controller.mjs');
  const sourceMapPath = `${sourcePath}.map`;
  const manifestPath = join(options.outDir, 'job-controller.manifest.json');
  const metafilePath = join(options.outDir, 'job-controller.esbuild-meta.json');

  const metadataPlugin = handlerSourceMetadataPlugin(options.entrypoint, { includeMaintainedPackages: false, runtimeGraph: options.graph });
  const result = await buildGeneratedApplicationArtifact({
    entrypoint: options.entrypoint, executionTarget, target: contract.name, metadataPlugin,
    layout: { family: 'jobs', generatedEntry: 'job-controller.generated.ts' },
    async prepare() {
      await settleCompilerEmissions(contract.jobs, (job) => writeJobCallbackModule(
        options.outDir,
        job,
        contract.objectStoreBindings[job.id] ?? [],
      ));
      await writeGeneratedBuildInput(generatedEntrypoint, generatedJobControllerSource(contract, readers));
    },
    options: buildGeneratedNodeBundleOptions({
      entryPoint: generatedEntrypoint,
      outfile: sourcePath,
      applicationEntrypoint: options.entrypoint,
      lineLimit: 120,
      disableTemplateLiterals: true,
      plugins: [metadataPlugin, nativeRuntimePackagePlugin(executionTarget, options.entrypoint, true), archimancyWorkspaceSourcePlugin()],
    }),
  });
  const finalized = await finalizeGeneratedWorkerArtifact({
    graphName: options.graph.metadata.name,
    workloadName: contract.name,
    role: 'job-runtime',
    artifactDir: options.outDir,
    sourcePath,
    sourceMapPath,
    entrypoint: '/app/job-controller.mjs',
    baseImage: runtimeImage,
    metafile: result.metafile,
    manifestPath,
    metafilePath,
    packRetainedRuntime: Boolean(options.packRetainedRuntime),
    buildResources: ({ container, digest }) =>
      contract.executionTarget === 'kubernetes'
        ? jobControllerResources(contract, container.image, digest)
        : [],
    buildManifest: ({ container, digest, sizeBytes, resources }) => ({
      apiVersion: 'archimancy.jobController/v1alpha1',
      kind: 'GeneratedApplicationJobController',
      metadata: { name: contract.name },
      spec: {
        graph: contract.graphName,
        provider: contract.provider.id,
        jobs: contract.jobs.map((job) => job.id),
        runtime: {
          entrypoint: sourcePath,
          sourceMap: sourceMapPath,
          digest,
          sizeBytes,
          distribution: 'ociImage',
          packageManagerAtStartup: false,
          image: container.image,
          baseImage: container.baseImage,
        },
        worker: {
          mode: 'sameImmutableArtifact',
          physicalResource: contract.executionTarget === 'kubernetes' ? 'batch/v1 Job' : contract.executionTarget === 'local' ? 'owned local process' : 'AWS ECS Fargate task',
          durableAuthority: 'postgres',
        },
        container,
        resources: resources.map(({ apiVersion, kind, metadata }) => ({ apiVersion, kind, metadata })),
      },
    }),
  });
  return [{
    name: contract.name,
    providerId: contract.provider.id,
    // On Local and Kubernetes each job names its state database so workload roles and Secret bindings cover it.
    databaseConsumerNodeIds: [...new Set([
      ...contract.queryBatches.map(batch => batch.query.id),
      ...(contract.executionTarget === 'aws' ? [] : contract.jobs.map(job => job.id)),
    ])].sort(),
    jobIds: contract.jobs.map((job) => job.id),
    sourcePath,
    sourceMapPath,
    manifestPath,
    metafilePath,
    digest: finalized.digest,
    sizeBytes: finalized.sizeBytes,
    container: finalized.container,
    resources: finalized.resources,
    frameworkCredentials: finalized.frameworkCredentials,
    ...(contract.executionTarget === 'local' ? {
      localReadiness: { path: '/readyz', port: 53000 + Number.parseInt(createHash('sha256').update(contract.provider.id).digest('hex').slice(0, 4), 16) % 9000 },
      requiredNativeEnvironment: readers.manifest(),
    } : {}),
  }];
}

async function writeJobCallbackModule(
  outDir: string,
  job: ApplicationJobNode,
  objectStoreBindings: readonly { readonly identifier: string; readonly store: ApplicationObjectStoreNode }[],
): Promise<void> {
  const paths = objectStoreBindings.map(({ identifier }) => identifier);
  const roots = paths
    .map((identifier) => identifier.split('.')[0] ?? identifier)
    .filter((identifier, index, identifiers) =>
      identifier.length > 0 && identifiers.indexOf(identifier) === index);
  await writeGeneratedBuildInput(join(outDir, `${jobModuleName(job)}.generated.ts`), generatedCallbackFactoryModule({
    source: job.queryBatch?.handlerSource ?? job.handlerSource,
    ...((job.queryBatch?.handlerDependencies ?? job.handlerDependencies)
      ? { dependencies: job.queryBatch?.handlerDependencies ?? job.handlerDependencies }
      : {}),
    injectedIdentifiers: roots,
    ...(roots.length > 0
      ? {
          injectedBindingPaths: paths,
          replacedCapturedIdentifiers: roots,
        }
      : {}),
    exportName: 'createCallback',
  }));
}

function generatedJobControllerSource(contract: JobControllerContract, readers: ReturnType<typeof createApplicationRequiredNativeEnvironment>): string {
  const runtimeQueries = uniqueQueryBatchSources(contract.queryBatches);
  const hasObjectStores = contract.objectStores.length > 0;
  const imports = contract.jobs.map((job, index) =>
    `import { createCallback as createJob${index} } from './${jobModuleName(job)}.generated.js';`,
  ).join('\n');
  const definitions = contract.jobs.map((job, index) => {
    const queryBatch = contract.queryBatches.find((candidate) => candidate.jobId === job.id);
    const batch = job.queryBatch;
    if (queryBatch && !batch) {
      throw new Error(`Generated query-batch contract ${job.id} lost its batch policy.`);
    }
    const jobObjectBindings = contract.objectStoreBindings[job.id] ?? [];
    const callbackBindings = jobObjectBindings.length > 0
      ? jobObjectStoreBindingsSource(jobObjectBindings, `Application Job ${job.id}`)
      : '{}';
    let handler = `createJob${index}(${callbackBindings})`;
    if (queryBatch && batch) {
      handler = `async (input, execution) => executeApplicationQueryBatch({ selection: ${JSON.stringify(queryBatch.selection)}, input, policy: ${JSON.stringify({
          consistency: batch.consistency,
          batch: { maxItems: batch.batch.maxItems },
          concurrency: batch.batch.concurrency,
          ...(job.retry.maxAttempts > 1 ? { retries: job.retry.maxAttempts - 1 } : {}),
          ...(job.executionDeadlineSeconds ? { timeout: `${job.executionDeadlineSeconds}s` } : {}),
          ...(batch.resources ? { resources: batch.resources } : {}),
        })}, handler: createJob${index}(${callbackBindings}), execution })`;
    }
    return `{
    id: ${JSON.stringify(job.name)},
    contract: {
      input: jsonSchema(${JSON.stringify(job.contract.input.jsonSchema)}, ${JSON.stringify(`${job.name}.input`)}),
      output: jsonSchema(${JSON.stringify(job.contract.output.jsonSchema)}, ${JSON.stringify(`${job.name}.output`)}),
      ${job.contract.progress ? `progress: jsonSchema(${JSON.stringify(job.contract.progress.jsonSchema)}, ${JSON.stringify(`${job.name}.progress`)}),` : ''}
      ${job.contract.error ? `error: jsonSchema(${JSON.stringify(job.contract.error.jsonSchema)}, ${JSON.stringify(`${job.name}.error`)}),` : ''}
    },
    options: {
      retries: ${job.retry.maxAttempts - 1},
      ${job.executionDeadlineSeconds ? `timeout: ${JSON.stringify(`${job.executionDeadlineSeconds}s`)},` : ''}
      ${job.idempotency.expression?.source ? `idempotencyKey: (${job.idempotency.expression.source}),` : ''}
      retention: ${JSON.stringify(retentionOptions(job))},
    },
    handler: ${handler},
  }`;
  }).join(',\n');
  const batchRuntimeDeclarations = runtimeQueries.map(({ query, lowering, modelAccess }, index) => `
const queryBatchRuntime${index} = createPostgresApplicationQueryBatchRuntime({
  databaseUrl: requiredEnv(${JSON.stringify(query.database.connectionEnvName)}),
  applicationId,
  deploymentId,
  maximumSnapshotItems: ${lowering.maximumSnapshotItems},
  snapshotRetentionSeconds: ${lowering.maximumSnapshotAgeSeconds},
  ${query.database?.access ? `access: ${JSON.stringify({ context: query.database.access.context, setting: query.database.access.setting, ...(query.database.access.default ? { default: query.database.access.default } : {}) })},` : ''}
  ${modelAccess.length > 0 ? `modelAccess: ${JSON.stringify(modelAccess)},` : ''}
});`).join('\n');
  const batchRuntimeResolver = runtimeQueries.length > 0
    ? `const removeQueryBatchRuntimeResolver = installApplicationQueryBatchRuntimeResolver((selection) => {\n${runtimeQueries.map(({ selection }, index) => `  if (selection.digest === ${JSON.stringify(selection.digest)}) return queryBatchRuntime${index};`).join('\n')}\n  return undefined;\n});`
    : '';
  const batchRuntimeDatabases = uniqueQueryBatchDatabases(runtimeQueries)
    .filter(({ query }) => query.database.connectionEnvName !== 'DATABASE_URL');
  const batchRuntimeEnvironment = batchRuntimeDatabases.map(({ query }) =>
    `{ name: ${JSON.stringify(query.database.connectionEnvName)}, valueFrom: { secretKeyRef: { name: jobDatabaseSecretName(${JSON.stringify(query.database.connectionEnvName)}, ${JSON.stringify(query.database.secretName)}), key: ${JSON.stringify(query.database.secretKey)}, optional: false } } },`,
  ).join('\n    ');
  const jobDatabaseSecretHelper = contract.executionTarget === 'kubernetes' && batchRuntimeDatabases.length > 0
    ? `const jobDatabaseSecretNames: Record<string, string> | undefined = (() => {
  const raw = process.env.ARCHIMANCY_JOB_DATABASE_SECRET_NAMES;
  if (!raw) return undefined;
  const parsed: unknown = JSON.parse(raw);
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('ARCHIMANCY_JOB_DATABASE_SECRET_NAMES must be a JSON object mapping env names to Secret names.');
  }
  const names: Record<string, string> = {};
  for (const [envName, secretName] of Object.entries(parsed)) {
    if (typeof secretName !== 'string' || secretName.length === 0) {
      throw new Error(\`ARCHIMANCY_JOB_DATABASE_SECRET_NAMES entry for \${envName} must be a non-empty string.\`);
    }
    names[envName] = secretName;
  }
  return names;
})();
function jobDatabaseSecretName(environmentName: string, fallback: string): string {
  return jobDatabaseSecretNames?.[environmentName] ?? fallback;
}`
    : '';
  const objectStorageWorkerEnvironment = contract.objectStorageEnvironment.map((entry) =>
    `${JSON.stringify(entry)},`,
  ).join('\n    ');
  const objectStorageImports = hasObjectStores
    ? `import { createApplicationObjectStoreRuntimeHandle, installApplicationObjectStorageRuntimeResolver } from '@archimancy/archimancy/workflow-runtime-resolvers';\nimport { createS3ApplicationObjectStorageRuntime } from '@archimancy/runtime-s3';`
    : '';
  const objectStorageRuntime = hasObjectStores
    ? generatedJobObjectStorageRuntime(contract.objectStores)
    : '';
  const batchRuntimeImports = runtimeQueries.length > 0
    ? `import { executeApplicationQueryBatch, installApplicationQueryBatchRuntimeResolver } from '@archimancy/archimancy/query-batch-runtime';\nimport { createPostgresApplicationQueryBatchRuntime } from '@archimancy/runtime-postgres/query-batch';`
    : '';
  const batchRuntimeClose = runtimeQueries.length > 0
    ? `removeQueryBatchRuntimeResolver(); await Promise.all([${runtimeQueries.map((_, index) => `queryBatchRuntime${index}.close()`).join(', ')}]);`
    : '';
  const providerRuntimeImport = contract.executionTarget === 'local'
    ? `import { createDurableApplicationJobRuntime } from '@archimancy/archimancy/job-runtime-durable';`
    : contract.executionTarget === 'kubernetes'
    ? `import { createKubernetesApplicationJobRuntime } from '@archimancy/runtime-kubernetes/job-runtime';`
    : `import { createAwsApplicationJobRuntime, resolveAwsApplicationJobTaskIdentity } from '@archimancy/runtime-aws/job-runtime';`;
  const providerRuntimeInitialization = contract.executionTarget === 'local'
    ? `const runtime = createDurableApplicationJobRuntime({
  application: applicationId, deployment: deploymentId, store,
  maximumConcurrency: ${contract.maximumConcurrency},
  resultRetentionSeconds: ${contract.resultRetentionSeconds},
  progressRetentionSeconds: ${contract.progressRetentionSeconds},
});`
    : contract.executionTarget === 'kubernetes'
    ? `${jobDatabaseSecretHelper ? `${jobDatabaseSecretHelper}\n` : ''}const runtime = await createKubernetesApplicationJobRuntime({
  applicationId,
  deploymentId,
  namespace: ${JSON.stringify(contract.namespace)},
  image: requiredEnv('ARCHIMANCY_JOB_IMAGE'),
  serviceAccountName: ${JSON.stringify(contract.serviceAccountName)},
  workerCommand: ['node', '/app/job-controller.mjs'],
  inCluster: true,
  store,
  maximumConcurrency: ${contract.maximumConcurrency},
  resultRetentionSeconds: ${contract.resultRetentionSeconds},
  progressRetentionSeconds: ${contract.progressRetentionSeconds},
  ...(workerRunId ? { workerRunId, workerId: process.env.HOSTNAME || undefined } : {}),
  environment: [
    { name: 'DATABASE_URL', valueFrom: { secretKeyRef: { name: process.env.ARCHIMANCY_JOB_DATABASE_SECRET_NAME || ${JSON.stringify(contract.database.secretName)}, key: ${JSON.stringify(contract.database.secretKey)}, optional: false } } },
    { name: 'ARCHIMANCY_DEPLOYMENT_ID', value: deploymentId },
    { name: 'ARCHIMANCY_JOB_IMAGE', value: requiredEnv('ARCHIMANCY_JOB_IMAGE') },
    ${batchRuntimeEnvironment}${objectStorageWorkerEnvironment ? `\n    ${objectStorageWorkerEnvironment}` : ''}
  ],
});`
    : `const taskIdentity = await resolveAwsApplicationJobTaskIdentity();
const runtime = await createAwsApplicationJobRuntime({
  applicationId,
  deploymentId,
  cluster: taskIdentity.cluster,
  taskDefinition: taskIdentity.taskDefinition,
  containerName: requiredEnv('ARCHIMANCY_AWS_JOB_CONTAINER'),
  subnets: jsonStringArrayEnv('ARCHIMANCY_AWS_JOB_SUBNETS'),
  securityGroups: jsonStringArrayEnv('ARCHIMANCY_AWS_JOB_SECURITY_GROUPS', false),
  region: process.env.AWS_REGION,
  store,
  resultRetentionSeconds: ${contract.resultRetentionSeconds},
  progressRetentionSeconds: ${contract.progressRetentionSeconds},
  ...(workerRunId ? { workerRunId, workerId: taskIdentity.taskArn } : {}),
});`;
  return `
${generatedMainModuleEnteredSource}
import { createServer } from 'node:http';
import { createApplicationJobControllerHandler } from '@archimancy/archimancy/job-controller-runtime';
import { validateApplicationAdmissionContextV1 } from '@archimancy/core';
import { createSignedEnvelopeCodec, signedEnvelopeUtf8Key, staticSignedEnvelopeKeyProvider } from '@archimancy/runtime';
import { createPostgresApplicationJobStore } from '@archimancy/runtime-postgres/job-store';
import { retryTransientPostgresStartup } from '@archimancy/runtime-postgres/sql';
${providerRuntimeImport}
${batchRuntimeImports}${objectStorageImports ? `\n${objectStorageImports}` : ''}
${imports}

${generatedRequiredEnvSource}
function jsonStringArrayEnv(name, required = true) {
  const raw = process.env[name];
  if (!raw && !required) return undefined;
  let value;
  try { value = JSON.parse(requiredEnv(name)); } catch (cause) { throw new Error('Environment variable ' + name + ' must contain a JSON string array.', { cause }); }
  if (!Array.isArray(value) || value.length === 0 || value.some(item => typeof item !== 'string' || !item)) throw new Error('Environment variable ' + name + ' must contain a non-empty JSON string array.');
  return value;
}
function jsonSchema(schema, name) { return Object.freeze({ kind: 'jsonSchema', ref: { kind: 'jsonSchema', uri: 'generated:' + name }, schema }); }
const databaseUrl = ${contract.executionTarget === 'local' ? readers.read(localJobDatabaseEnvironmentName) : "requiredEnv('DATABASE_URL')"};
const applicationId = ${JSON.stringify(contract.graphName)};
const deploymentId = ${contract.executionTarget === 'local' ? JSON.stringify(contract.namespace) : "requiredEnv('ARCHIMANCY_DEPLOYMENT_ID')"};
${batchRuntimeDeclarations}
${batchRuntimeResolver}${objectStorageRuntime ? `\n${objectStorageRuntime}` : ''}
const workerArgumentIndex = process.argv.indexOf('--archimancy-job-run');
const workerEnvironmentRunId = process.env.ARCHIMANCY_JOB_RUN_ID;
const workerArgumentRunId = workerArgumentIndex >= 0 ? process.argv[workerArgumentIndex + 1] : undefined;
if (!workerEnvironmentRunId && workerArgumentIndex >= 0 && !workerArgumentRunId) {
  throw new Error('The --archimancy-job-run worker flag requires a durable run ID.');
}
const workerRunId = workerEnvironmentRunId || workerArgumentRunId;
const store = createPostgresApplicationJobStore({ databaseUrl, applicationId, deploymentId });
// Initialize the durable authority before readiness is exposed. Otherwise a
// bad or unavailable database is first discovered by a caller's Job start.
await retryTransientPostgresStartup(() => store.read('__archimancy_job_store_readiness__'), { label: 'job-store-readiness' });
${providerRuntimeInitialization}
const definitions = [${definitions}];
for (const definition of definitions) runtime.register(definition);

async function close() { ${batchRuntimeClose} await runtime.close(); await store.close(); }
if (workerRunId) {
  const stored = await retryTransientPostgresStartup(() => store.read(workerRunId), { label: 'job-run-read' });
  if (!stored) throw new Error('Durable Job run ' + workerRunId + ' was not found.');
  if (!definitions.some((definition) => definition.id === stored.reference.job)) throw new Error('Immutable worker artifact does not contain Job ' + stored.reference.job + '.');
  const run = await runtime.attach(stored.reference.job, stored.reference);
  await run.outcome();
  await close();
} else {
  const admissionCodec = createSignedEnvelopeCodec({
    purpose: 'archimancy.job-controller-admission/v1',
    keys: staticSignedEnvelopeKeyProvider({
      current: {
        id: 'application-internal-operation',
        key: signedEnvelopeUtf8Key(requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET')),
      },
    }),
    validatePayload: value => validateApplicationAdmissionContextV1(value),
    maximumEncodedBytes: 32_768,
    maximumLifetimeMs: 60_000,
  });
  const handler = createApplicationJobControllerHandler({
    runtime,
    store,
    definitions,
    authorization: requiredEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET'),
    decodeAdmission: async envelope => (await admissionCodec.verify(envelope)).payload,
    onRequestError: diagnostic => console.error(JSON.stringify(diagnostic)),
  });
  ${generatedBufferedWebRequestServerSource({
    origin: 'http://job-controller',
    maximumBodyBytes: 1_048_576,
    handlerExpression: 'handler',
  })}
  ${generatedListenHttpServerSource({
    portExpression: contract.executionTarget === 'local' ? "Number(requiredEnv('PORT'))" : String(contract.port),
    hostExpression: contract.executionTarget === 'local' ? "'127.0.0.1'" : "'0.0.0.0'",
  })}
  let stopping = false;
  ${generatedShutdownSource('server.close(); await close();', { setNotReady: false })}
}
`.trimStart();
}

function jobControllerContract(
  graph: ApplicationGraph,
  provider: ApplicationProviderNode<'JobRuntime'>,
  jobs: readonly ApplicationJobNode[],
  executionTarget: 'kubernetes' | 'aws' | 'local',
): JobControllerContract {
  const config = record(provider.config?.jobRuntime ?? provider.config);
  const namespace = applicationGraphStringValue(config.namespace)
    ?? applicationGraphStringValue(graph.metadata.namespace)
    ?? 'default';
  const name = kubernetesName(`${graph.metadata.name}-jobs`);
  const databaseProvider = executionTarget === 'local'
    ? localJobDatabaseProvider(graph, provider)
    : unwrapApplicationProvider(record(record(config.results).database));
  const databaseNamespace = applicationGraphStringValue(databaseProvider.namespace) ?? namespace;
  if (executionTarget === 'kubernetes' && databaseNamespace !== namespace) {
    throw new Error(`JobRuntime ${provider.id} is deployed to ${namespace}, but its PostgreSQL Secret is in ${databaseNamespace}. Kubernetes Secret env references must remain in one namespace.`);
  }
  const databaseName = applicationGraphStringValue(databaseProvider.clusterName)
    ?? applicationGraphStringValue(databaseProvider.name);
  // Local supplies the database connection to the controller process; only a cluster reads it from a named Secret.
  if (!databaseName && executionTarget !== 'local') {
    throw new Error(`JobRuntime ${provider.id} PostgreSQL result store has no concrete database identity.`);
  }
  const connectionSecret = record(databaseProvider.connectionSecret);
  const queryBatches = jobs.flatMap((job) => {
    if (!job.queryBatch) return [];
    const query = graph.nodes.find((candidate) => candidate.id === job.queryBatch?.query.nodeId);
    if (query?.kind !== 'query' || !query.selection || !query.database) {
      throw new Error(`Application query batch Job ${job.id} references an incomplete selection-backed PostgreSQL Query.`);
    }
    const queryNamespace = applicationGraphStringValue(query.database.secretNamespace) ?? namespace;
    if (queryNamespace !== namespace) {
      throw new Error(
        `Application query batch Job ${job.id} is deployed to ${namespace}, but Query ${query.id} uses a PostgreSQL Secret in ${queryNamespace}.`,
      );
    }
    if (job.queryBatch.consistency.mode !== 'repeatableSnapshot') {
      throw new Error(
        `PostgreSQL query batch Job ${job.id} requests ${job.queryBatch.consistency.mode}, but the maintained v0.9 provider currently qualifies repeatableSnapshot only.`,
      );
    }
    const batchQuery = query as ApplicationQueryNode & {
      readonly selection: NonNullable<ApplicationQueryNode['selection']>;
      readonly database: NonNullable<ApplicationQueryNode['database']>;
    };
    const readModelIds = new Set<string>([
      batchQuery.selection.sourceModel.nodeId,
      ...batchQuery.reads.map((read) => read.model.nodeId),
    ]);
    const modelAccessBySetting = new Map<string, { readonly context: string; readonly setting: string; required?: boolean }>();
    for (const entry of batchQuery.database.modelAccess ?? []) {
      modelAccessBySetting.set(entry.setting.toLowerCase(), { context: entry.context, setting: entry.setting });
    }
    for (const modelId of readModelIds) {
      const modelNode = graph.nodes.find((candidate) => candidate.id === modelId);
      const access = modelNode?.kind === 'model' ? modelNode.runtime?.nativeRelational?.access : undefined;
      if (!access) continue;
      modelAccessBySetting.set(access.setting.toLowerCase(), {
        context: access.context,
        setting: access.setting,
        required: true,
      });
    }
    return [{
      jobId: job.id,
      selection: jobQuerySelectionContract(graph, batchQuery),
      lowering: job.queryBatch.lowering,
      query: batchQuery,
      modelAccess: [...modelAccessBySetting.values()],
    }];
  });
  const objectStoreBindings: Record<string, readonly { readonly identifier: string; readonly store: ApplicationObjectStoreNode }[]> = {};
  const objectStoresById = new Map<string, ApplicationObjectStoreNode>();
  for (const job of jobs) {
    if (!job.objectStores || job.objectStores.length === 0) continue;
    const resolved: { readonly identifier: string; readonly store: ApplicationObjectStoreNode }[] = [];
    for (const entry of job.objectStores) {
      const store = graph.nodes.find((candidate) => candidate.id === entry.store.nodeId);
      if (store?.kind !== 'objectStore') {
        throw new Error(
          `Application Job ${job.id} object store ${entry.identifier} references missing store ${entry.store.nodeId}.`,
        );
      }
      const previous = objectStoresById.get(store.id);
      if (previous && previous.provider.nodeId !== store.provider.nodeId) {
        throw new Error(
          `Generated job controller ${name} resolves conflicting providers for object store ${store.id}.`,
        );
      }
      objectStoresById.set(store.id, previous ?? store);
      resolved.push({ identifier: entry.identifier, store });
    }
    objectStoreBindings[job.id] = resolved;
  }
  const objectStores = [...objectStoresById.values()].sort((left, right) => left.id.localeCompare(right.id));
  const objectStorageProviderIds = [...new Set(objectStores.map((store) => store.provider.nodeId))];
  if (objectStorageProviderIds.length > 1) {
    throw new Error(
      `Generated job controller ${name} references object stores backed by conflicting ObjectStorage providers.`,
    );
  }
  const objectStorageProviderId = objectStorageProviderIds[0];
  const objectStorageEnvironment = executionTarget === 'kubernetes' && objectStorageProviderId
    ? applicationObjectStorageEnvironment(
        {
          ...graph,
          nodes: graph.nodes.filter(
            (node) => node.kind !== 'provider' || node.interface !== 'ObjectStorage' || node.id === objectStorageProviderId,
          ),
        },
        namespace,
        `Generated job controller ${name}`,
      )
    : [];
  return {
    executionTarget,
    graphName: graph.metadata.name,
    provider,
    namespace,
    name,
    serviceAccountName: name,
    port: 8091,
    maximumConcurrency: integer(config.maximumConcurrency) ?? 4,
    resultRetentionSeconds: integer(config.resultRetentionSeconds) ?? 86_400,
    progressRetentionSeconds: Math.max(
      60,
      ...jobs.map((job) => job.retention.progressSeconds ?? 86_400),
    ),
    database: {
      secretName: applicationGraphStringValue(connectionSecret.name) ?? `${databaseName ?? name}-app`,
      secretKey: applicationGraphStringValue(databaseProvider.connectionSecretKey) ?? 'uri',
    },
    queryBatches,
    objectStores,
    objectStoreBindings,
    objectStorageEnvironment,
    jobs,
  };
}

/** The variable Local issues the job controller's connection to the application's default database in. */
export const localJobDatabaseEnvironmentName = 'ARCHIMANCY_JOB_DATABASE_URL';

/** Local durable Jobs require one explicit application PostgreSQL authority. */
export function localJobDatabaseProvider(
  graph: ApplicationGraph,
  provider: ApplicationProviderNode,
): Record<string, unknown> {
  if (provider.interface !== 'JobRuntime' || provider.implementation !== 'local-job-runtime') {
    throw new Error('Expected a local JobRuntime provider.');
  }
  const config = record(provider.config?.jobRuntime ?? provider.config);
  if (config.persistence !== 'application-database') {
    throw new Error(`Generated local JobRuntime ${provider.id} requires application-database persistence; memory is only a conformance runtime.`);
  }
  // Jobs keep their runs in the application's default database. A profile may bind it under several
  // capabilities (the default and a name); those aliases are one database.
  const databaseId = applicationTransactionalDatabaseNodeId(graph, applicationProviderGraphNodeId('TransactionalDatabase'));
  const database = graph.nodes.find(node => node.id === databaseId);
  if (database?.kind !== 'provider' || database.interface !== 'TransactionalDatabase') {
    throw new Error(`Generated local JobRuntime ${provider.id} needs the application's database: bind TransactionalDatabase, or exactly one TransactionalDatabase provider.`);
  }
  return record(database.config?.transactionalDatabase ?? database.config);
}

function jobControllerResources(
  contract: JobControllerContract,
  image: string,
  digest: string,
): readonly GeneratedApplicationJobResource[] {
  const labels = {
    'app.kubernetes.io/name': contract.name,
    'app.kubernetes.io/component': 'job-controller',
    'app.kubernetes.io/managed-by': 'archimancy',
  };
  const metadata = { name: contract.name, namespace: contract.namespace, labels };
  return [
    { apiVersion: 'v1', kind: 'ServiceAccount', metadata },
    {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'Role',
      metadata,
      rules: [{ apiGroups: ['batch'], resources: ['jobs'], verbs: ['create', 'get', 'delete'] }],
    },
    {
      apiVersion: 'rbac.authorization.k8s.io/v1',
      kind: 'RoleBinding',
      metadata,
      roleRef: { apiGroup: 'rbac.authorization.k8s.io', kind: 'Role', name: contract.name },
      subjects: [{ kind: 'ServiceAccount', name: contract.serviceAccountName, namespace: contract.namespace }],
    },
    {
      apiVersion: 'v1',
      kind: 'Service',
      metadata,
      spec: { selector: labels, trafficDistribution: 'PreferClose', ports: [{ name: 'http', port: contract.port, targetPort: 'http' }] },
    },
    {
      apiVersion: 'networking.k8s.io/v1',
      kind: 'NetworkPolicy',
      metadata,
      spec: {
        podSelector: { matchLabels: labels },
        policyTypes: ['Ingress', 'Egress'],
        ingress: [{ from: [{ podSelector: {} }], ports: [{ protocol: 'TCP', port: contract.port }] }],
        egress: [
          { to: [{ namespaceSelector: { matchLabels: { 'kubernetes.io/metadata.name': 'kube-system' } }, podSelector: { matchLabels: { 'k8s-app': 'kube-dns' } } }], ports: [{ protocol: 'UDP', port: 53 }, { protocol: 'TCP', port: 53 }] },
          { ports: [{ protocol: 'TCP', port: 443 }, { protocol: 'TCP', port: 5432 }] },
        ],
      },
    },
    {
      apiVersion: 'apps/v1',
      kind: 'Deployment',
      metadata,
      spec: {
        replicas: 1,
        selector: { matchLabels: labels },
        strategy: { type: 'RollingUpdate', rollingUpdate: { maxUnavailable: 0, maxSurge: 1 } },
        template: {
          metadata: { labels, annotations: { 'archimancy.com/runtime-digest': digest } },
          spec: {
            serviceAccountName: contract.serviceAccountName,
            automountServiceAccountToken: true,
            terminationGracePeriodSeconds: 30,
            securityContext: { runAsNonRoot: true, runAsUser: 1000, runAsGroup: 1000, seccompProfile: { type: 'RuntimeDefault' } },
            containers: [{
              name: 'controller',
              image,
              imagePullPolicy: 'IfNotPresent',
              command: ['node', '/app/job-controller.mjs'],
              ports: [{ name: 'http', containerPort: contract.port }],
              env: generatedContainerEnvironment(`Generated job controller ${contract.name}`, [
                ['its runtime', [
                  secretKeyRefEnv('DATABASE_URL', contract.database.secretName, contract.database.secretKey, false),
                  { name: 'ARCHIMANCY_DEPLOYMENT_ID', value: contract.namespace },
                  { name: 'ARCHIMANCY_JOB_IMAGE', value: image },
                  secretKeyRefEnv('ARCHIMANCY_INTERNAL_OPERATION_SECRET', `${contract.graphName}-internal-operation`, 'key', false),
                ]],
                ['its query batch databases', uniqueQueryBatchDatabases(contract.queryBatches).map(({ query }) =>
                  secretKeyRefEnv(query.database.connectionEnvName, query.database.secretName, query.database.secretKey, false),
                )],
              ]),
              readinessProbe: { httpGet: { path: '/readyz', port: 'http' }, periodSeconds: 5, timeoutSeconds: 2 },
              ...generatedLivenessWithStartupProbe({ httpGet: { path: '/healthz', port: 'http' }, periodSeconds: 10, timeoutSeconds: 2 }),
              securityContext: { allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: { drop: ['ALL'] } },
              resources: { requests: { cpu: '25m', memory: '96Mi' }, limits: { memory: '256Mi' } },
            }],
          },
        },
      },
    },
  ];
}

function retentionOptions(job: ApplicationJobNode): Record<string, string> {
  return {
    ...(job.retention.resultSeconds ? { result: `${job.retention.resultSeconds}s` } : {}),
    ...(job.retention.progressSeconds ? { progress: `${job.retention.progressSeconds}s` } : {}),
    ...(job.retention.applicationFactsSeconds ? { applicationFacts: `${job.retention.applicationFactsSeconds}s` } : {}),
    ...(job.retention.providerAttemptsSeconds ? { providerAttempts: `${job.retention.providerAttemptsSeconds}s` } : {}),
  };
}

function generatedJobObjectStorageRuntime(
  stores: readonly ApplicationObjectStoreNode[],
): string {
  // Instantiate S3 runtimes lazily inside the resolver so controller mode
  // (!workerRunId) never requires worker-only ARCHIMANCY_OBJECT_STORAGE_* env vars.
  const cases = stores.map((store) => `    case ${JSON.stringify(store.name)}:
      created = createS3ApplicationObjectStorageRuntime({
        store: ${JSON.stringify(store.name)},
        provider: {
          kind: 's3',
          bucket: requiredEnv('ARCHIMANCY_OBJECT_STORAGE_BUCKET'),
          region: requiredEnv('ARCHIMANCY_OBJECT_STORAGE_REGION'),
          ...(process.env.ARCHIMANCY_OBJECT_STORAGE_PREFIX
            ? { prefix: process.env.ARCHIMANCY_OBJECT_STORAGE_PREFIX }
            : {}),
          ...(process.env.ARCHIMANCY_OBJECT_STORAGE_ENDPOINT
            ? { endpoint: process.env.ARCHIMANCY_OBJECT_STORAGE_ENDPOINT }
            : {}),
          forcePathStyle:
            process.env.ARCHIMANCY_OBJECT_STORAGE_FORCE_PATH_STYLE === 'true',
        },${store.compression ? `\n        compression: ${JSON.stringify(store.compression)},` : ''}
      });
      break;`).join('\n');
  return `const applicationObjectStorageRuntimes = new Map();
installApplicationObjectStorageRuntimeResolver((identity) => {
  if (process.env.ARCHIMANCY_OBJECT_STORAGE_ENABLED === 'false') {
    throw new Error('Application object storage is disabled for this installation.');
  }
  const existing = applicationObjectStorageRuntimes.get(identity.name);
  if (existing) return existing;
  let created;
  switch (identity.name) {
${cases}
    default:
      return undefined;
  }
  applicationObjectStorageRuntimes.set(identity.name, created);
  return created;
});`;
}

function jobObjectStoreBindingsSource(
  entries: readonly { readonly identifier: string; readonly store: ApplicationObjectStoreNode }[],
  owner: string,
): string {
  interface BindingNode {
    direct?: { readonly value: string; readonly target: string };
    readonly children: Map<string, BindingNode>;
  }
  const roots = new Map<string, BindingNode>();
  for (const { identifier, store } of entries) {
    const segments = identifier.split('.');
    if (segments.length === 0 || segments.some((segment) => !/^[A-Za-z_$][A-Za-z0-9_$]*$/.test(segment))) {
      throw new Error(`${owner} object store binding ${identifier} has no serializable root.`);
    }
    const root = segments[0];
    if (!root) {
      throw new Error(`${owner} object store binding ${identifier} has no serializable root.`);
    }
    const rest = segments.slice(1);
    const rootNode: BindingNode = roots.get(root) ?? { children: new Map<string, BindingNode>() };
    roots.set(root, rootNode);
    let current = rootNode;
    for (const segment of rest) {
      const child: BindingNode = current.children.get(segment) ?? { children: new Map<string, BindingNode>() };
      current.children.set(segment, child);
      current = child;
    }
    if (current.direct && current.direct.target !== store.id) {
      throw new Error(`${owner} object store binding ${identifier} is ambiguous.`);
    }
    const contract = {
      name: store.name,
      objectMode: store.objectMode,
      maxObjectBytes: store.maxObjectBytes,
      contentTypes: store.contentTypes,
      browserAccess: store.browserAccess,
      deletion: store.deletion,
      ...(store.compression ? { compression: store.compression } : {}),
      ...(store.retention ? { retention: store.retention } : {}),
    };
    current.direct = {
      value: `createApplicationObjectStoreRuntimeHandle(${JSON.stringify(contract)})`,
      target: store.id,
    };
  }
  const sourceFor = (node: BindingNode): string => {
    if (node.direct && node.children.size === 0) return node.direct.value;
    const properties = [...node.children.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([property, child]) => `${JSON.stringify(property)}: ${sourceFor(child)}`)
      .join(', ');
    return `{ ${node.direct ? `...${node.direct.value}, ` : ''}${properties} }`;
  };
  return `{ ${[...roots.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([root, node]) => `${JSON.stringify(root)}: ${sourceFor(node)}`)
    .join(', ')} }`;
}

function uniqueQueryBatchSources(
  queryBatches: JobControllerContract['queryBatches'],
): JobControllerContract['queryBatches'] {
  const seen = new Set<string>();
  return queryBatches.filter(({ selection }) => {
    if (seen.has(selection.digest)) return false;
    seen.add(selection.digest);
    return true;
  });
}

function jobQuerySelectionContract(
  graph: ApplicationGraph,
  query: ApplicationQueryNode & { readonly selection: NonNullable<ApplicationQueryNode['selection']> },
): Readonly<Record<string, unknown>> & { readonly digest: string } {
  const source = graph.nodes.find((candidate) => candidate.id === query.selection.sourceModel.nodeId);
  if (source?.kind !== 'model') {
    throw new Error(`Application query batch ${query.id} references missing source model ${query.selection.sourceModel.nodeId}.`);
  }
  return {
    ...query.selection,
    sourceModel: source.name,
    relationshipReads: query.selection.relationshipReads.map((reference) => {
      const related = graph.nodes.find((candidate) => candidate.id === reference.nodeId);
      if (related?.kind !== 'model') {
        throw new Error(`Application query batch ${query.id} references missing related model ${reference.nodeId}.`);
      }
      return related.name;
    }),
  };
}

function uniqueQueryBatchDatabases(
  queryBatches: JobControllerContract['queryBatches'],
): JobControllerContract['queryBatches'] {
  const seen = new Set<string>();
  return queryBatches.filter(({ query }) => {
    const environmentName = query.database?.connectionEnvName;
    if (!environmentName || seen.has(environmentName)) return false;
    seen.add(environmentName);
    return true;
  });
}

function unwrapApplicationProvider(value: Record<string, unknown>): Record<string, unknown> {
  return value.kind === 'applicationProvider' ? record(value.implementation) : value;
}

function record(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    // typecast: retain object keys after rejecting arrays and primitives at the graph JSON boundary.
    return value as Record<string, unknown>;
  }
  return {};
}

function integer(value: unknown): number | undefined {
  return Number.isSafeInteger(value) && Number(value) > 0 ? Number(value) : undefined;
}

function jobModuleName(job: ApplicationJobNode): string {
  return `job-${createHash('sha256').update(job.id).digest('hex').slice(0, 16)}`;
}

function kubernetesName(value: string): string {
  return normalizeKubernetesName(value, { trimTrailingHyphens: false, fallback: 'jobs' });
}
