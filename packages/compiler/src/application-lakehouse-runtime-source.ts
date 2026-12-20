import type {
  ApplicationCallableProviderBinding,
  ApplicationGraph,
  ApplicationLakehousePublicationNode,
  ApplicationProviderNode,
} from '@archimancy/core';

export type ApplicationLakehouseDeploymentTarget = 'local' | 'aws-local' | 'aws' | 'kubernetes';

export interface ApplicationLakehouseDatasetBinding {
  readonly providerId: string;
  readonly qualification: string;
  readonly kind: 'duckdb-dataset' | 's3-dataset' | 'object-storage-dataset' | 'iceberg-dataset';
  readonly rowSchema: unknown;
  readonly schemaRevision: string;
  readonly root: string;
  readonly cursorSecretEnvironment: string;
  readonly maximumConcurrentQueries: number;
  readonly maximumObjectsPerSnapshot?: number;
  readonly retainedSnapshots?: number;
  readonly targets?: readonly ApplicationLakehouseDeploymentTarget[];
  readonly bucket?: string;
  readonly prefix?: string;
  readonly region?: string;
  readonly catalog?: string;
  readonly storage?: Readonly<Record<string, unknown>>;
  readonly icebergCatalog?: Readonly<Record<string, unknown>>;
  readonly icebergEngine?: Readonly<Record<string, unknown>>;
  readonly maximumRows?: number;
  readonly maximumScannedBytes?: number;
  readonly forceDeleteUnretainedData?: boolean;
}

export interface ApplicationLakehouseQueryBinding {
  readonly qualification: string;
  readonly kind: string;
  readonly workgroup?: string;
  readonly region?: string;
  readonly resultLocation?: string;
  readonly icebergCatalog?: Readonly<Record<string, unknown>>;
  readonly icebergEngine?: Readonly<Record<string, unknown>>;
  readonly maximumConcurrentQueries: number;
  readonly maximumRows?: number;
  readonly maximumScannedBytes?: number;
  readonly targets?: readonly ApplicationLakehouseDeploymentTarget[];
}

export interface GeneratedLakehouseRuntimeSource {
  readonly hasLakehouse: boolean;
  readonly datasets: readonly ApplicationLakehouseDatasetBinding[];
  readonly queries: readonly ApplicationLakehouseQueryBinding[];
  readonly imports: readonly string[];
  readonly source: string;
  readonly closeExpression?: string;
}

const defaultStandaloneLakehouseRowSchema: Readonly<Record<string, unknown>> = Object.freeze({
  type: 'object',
  properties: {
    id: { type: 'string' },
  },
  additionalProperties: true,
});

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function objectConfig(value: unknown): Readonly<Record<string, unknown>> {
  return isRecord(value) ? value : {};
}

function stringConfig(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

function isDeploymentTarget(value: string): value is ApplicationLakehouseDeploymentTarget {
  return value === 'local' || value === 'aws-local' || value === 'aws' || value === 'kubernetes';
}

function providerRuntimeConfigurations(
  provider: ApplicationProviderNode,
  configurationKey: string,
): readonly {
  readonly configuration: Readonly<Record<string, unknown>>;
  readonly targets?: readonly ApplicationLakehouseDeploymentTarget[];
}[] {
  const targetSelection = objectConfig(provider.config?.targetSelection);
  const targets = objectConfig(targetSelection.targets);
  if (Object.keys(targets).length === 0) {
    const direct = objectConfig(provider.config?.[configurationKey]);
    return Object.keys(direct).length > 0 ? [{ configuration: direct }] : [];
  }
  const byConfiguration = new Map<
    string,
    {
      configuration: Readonly<Record<string, unknown>>;
      targets: ApplicationLakehouseDeploymentTarget[];
    }
  >();
  for (const [target, rawBranch] of Object.entries(targets)) {
    if (!isDeploymentTarget(target)) continue;
    const branch = objectConfig(rawBranch);
    const configuration = objectConfig(branch.configuration);
    const identity = JSON.stringify(configuration);
    const prior = byConfiguration.get(identity);
    if (prior) prior.targets.push(target);
    else byConfiguration.set(identity, { configuration, targets: [target] });
  }
  return [...byConfiguration.values()];
}

/**
 * Discovers all concrete `LakehouseDataset` bindings from the application graph.
 * Uses the publication's declared row schema when an `event.publish` node targets
 * the dataset, and also discovers standalone `LakehouseDataset` providers that are
 * accessed directly (for example from query gateways or command processors) without
 * requiring an `event.publish` publication node.
 */
/**
 * Provider configurations with nothing to materialize in this build: a qualified placeholder awaiting
 * its provider, and an assembly-profile selection, which a build that selects a profile resolves to
 * that profile's concrete provider before discovery (as the workflow gateway skips it). A build with
 * no profile selected (a preview build, for example) has no dataset or query runtime to generate.
 */
const unmaterializedLakehouseProviderKinds: ReadonlySet<string> = new Set([
  'qualified-lakehouse-provider-required',
  'application-provider-selection',
]);

export function discoverApplicationLakehouseDatasets(
  graph: ApplicationGraph,
  publications: readonly ApplicationLakehousePublicationNode[] = graph.nodes.filter(
    (node): node is ApplicationLakehousePublicationNode => node.kind === 'lakehousePublication',
  ),
  options?: { readonly includeStandalone?: boolean },
): readonly ApplicationLakehouseDatasetBinding[] {
  const includeStandalone = options?.includeStandalone ?? true;
  const datasets = new Map<string, ApplicationLakehouseDatasetBinding>();

  const registerProviderDataset = (
    provider: ApplicationProviderNode,
    rowSchema: unknown,
    sourceLabel: string,
  ): void => {
    const qualification = stringConfig(objectConfig(provider.config?.qualification).name);
    if (!qualification) {
      throw new Error(`${sourceLabel} requires a named LakehouseDataset provider.`);
    }
    const configurations = providerRuntimeConfigurations(provider, 'lakehouseDataset');
    if (configurations.length === 0) {
      if (!includeStandalone) {
        throw new Error(
          `Generated Lakehouse runtime cannot materialize LakehouseDataset ${qualification} without a target provider branch.`,
        );
      }
      return;
    }
    for (const selected of configurations) {
      const configuration = selected.configuration;
      const kind = stringConfig(configuration.kind);
      if (!kind || unmaterializedLakehouseProviderKinds.has(kind)) continue;
      if (
        kind !== 'duckdb-dataset'
        && kind !== 's3-dataset'
        && kind !== 'object-storage-dataset'
        && kind !== 'iceberg-dataset'
      ) {
        throw new Error(
          `Generated Lakehouse runtime cannot materialize LakehouseDataset ${qualification} from provider ${kind || '<unknown>'}.`,
        );
      }
      const cursorSecretEnvironment =
        stringConfig(configuration.cursorSecretEnvironment) || 'ARCHIMANCY_CURSOR_SECRET';
      if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(cursorSecretEnvironment)) {
        throw new Error(
          `LakehouseDataset ${qualification} cursorSecretEnvironment is not an environment variable name.`,
        );
      }
      const maximumConcurrentQueriesValue =
        typeof configuration.maximumConcurrentQueries === 'number'
          ? configuration.maximumConcurrentQueries
          : 4;
      if (
        !Number.isSafeInteger(maximumConcurrentQueriesValue)
        || maximumConcurrentQueriesValue < 1
      ) {
        throw new Error(
          `LakehouseDataset ${qualification} maximumConcurrentQueries must be a positive integer.`,
        );
      }
      const key = `${provider.id}:${kind}:${JSON.stringify(configuration)}`;
      const existing = datasets.get(key);
      if (existing) {
        if (JSON.stringify(existing.rowSchema) !== JSON.stringify(rowSchema)) {
          throw new Error(
            `LakehouseDataset ${qualification} receives incompatible row schemas from multiple publications.`,
          );
        }
        continue;
      }
      for (const field of ['maximumObjectsPerSnapshot', 'retainedSnapshots']) {
        const value = configuration[field];
        if (
          value !== undefined
          && (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1)
        ) {
          throw new Error('LOCAL_LAKEHOUSE_RETENTION_POLICY_INVALID');
        }
      }
      datasets.set(key, {
        providerId: provider.id,
        qualification,
        kind,
        rowSchema,
        schemaRevision: stringConfig(configuration.schemaRevision) || 'v1',
        root:
          stringConfig(configuration.root)
          || `.archimancy/state/lakehouse/${qualification.replace(/[^a-z0-9._-]+/giu, '-')}`,
        cursorSecretEnvironment,
        maximumConcurrentQueries: maximumConcurrentQueriesValue,
        ...(typeof configuration.maximumObjectsPerSnapshot === 'number'
          ? { maximumObjectsPerSnapshot: configuration.maximumObjectsPerSnapshot }
          : {}),
        ...(typeof configuration.retainedSnapshots === 'number'
          ? { retainedSnapshots: configuration.retainedSnapshots }
          : {}),
        ...(selected.targets ? { targets: selected.targets } : {}),
        ...(kind === 's3-dataset'
          ? {
              bucket: stringConfig(configuration.bucket),
              prefix: stringConfig(configuration.prefix) || `lakehouse/${qualification}`,
              region: stringConfig(configuration.region),
              catalog: stringConfig(configuration.catalog),
              ...(configuration.forceDeleteUnretainedData === true
                ? { forceDeleteUnretainedData: true }
                : {}),
            }
          : kind === 'object-storage-dataset'
            ? {
                storage: objectConfig(configuration.storage),
                ...(typeof configuration.maximumRowsPerQuery === 'number'
                  ? { maximumRows: configuration.maximumRowsPerQuery }
                  : {}),
                ...(typeof configuration.maximumScannedBytes === 'number'
                  ? { maximumScannedBytes: configuration.maximumScannedBytes }
                  : {}),
                ...(configuration.forceDeleteUnretainedData === true
                  ? { forceDeleteUnretainedData: true }
                  : {}),
              }
            : kind === 'iceberg-dataset'
              ? {
                  icebergCatalog: objectConfig(configuration.catalog),
                  icebergEngine: objectConfig(configuration.engine),
                  ...(typeof configuration.maximumRowsPerQuery === 'number'
                    ? { maximumRows: configuration.maximumRowsPerQuery }
                    : {}),
                  ...(typeof configuration.maximumScannedBytes === 'number'
                    ? { maximumScannedBytes: configuration.maximumScannedBytes }
                    : {}),
                  ...(configuration.forceDeleteUnretainedData === true
                    ? { forceDeleteUnretainedData: true }
                    : {}),
                }
              : {}),
      });
    }
  };

  const publicationDatasetNodeIds = new Set<string>();
  for (const publication of publications) {
    const provider = graph.nodes.find(
      (candidate): candidate is ApplicationProviderNode =>
        candidate.kind === 'provider' && candidate.id === publication.dataset.nodeId,
    );
    if (!provider || provider.interface !== 'LakehouseDataset') {
      throw new Error(
        `Lakehouse publication ${publication.id} references missing LakehouseDataset provider ${publication.dataset.nodeId}.`,
      );
    }
    publicationDatasetNodeIds.add(provider.id);
    registerProviderDataset(provider, publication.row.jsonSchema, `Lakehouse publication ${publication.id}`);
  }

  if (includeStandalone) {
    for (const node of graph.nodes) {
      if (
        node.kind !== 'provider'
        || node.interface !== 'LakehouseDataset'
        || publicationDatasetNodeIds.has(node.id)
      ) {
        continue;
      }
      const qualification = stringConfig(objectConfig(node.config?.qualification).name);
      if (!qualification) continue;
      const explicitSchema = isRecord(node.config?.rowSchema)
        ? node.config.rowSchema
        : defaultStandaloneLakehouseRowSchema;
      registerProviderDataset(node, explicitSchema, `LakehouseDataset provider ${node.id}`);
    }
  }

  return [...datasets.values()].sort(
    (left, right) =>
      left.qualification.localeCompare(right.qualification)
      || left.kind.localeCompare(right.kind),
  );
}

export function discoverApplicationLakehouseQueries(
  graph: ApplicationGraph,
): readonly ApplicationLakehouseQueryBinding[] {
  return graph.nodes.flatMap((provider) => {
    if (provider.kind !== 'provider' || provider.interface !== 'LakehouseQuery') return [];
    const qualification = stringConfig(objectConfig(provider.config?.qualification).name);
    if (!qualification) return [];
    return providerRuntimeConfigurations(provider, 'lakehouseQuery').flatMap(
      ({ configuration: query, targets }) => {
        const kind = stringConfig(query.kind);
        if (!kind || unmaterializedLakehouseProviderKinds.has(kind)) return [];
        const maximum =
          typeof query.maximumConcurrentQueries === 'number'
          && Number.isSafeInteger(query.maximumConcurrentQueries)
          && query.maximumConcurrentQueries > 0
            ? query.maximumConcurrentQueries
            : 4;
        const maximumRows =
          typeof query.maximumRows === 'number'
          && Number.isSafeInteger(query.maximumRows)
          && query.maximumRows > 0
            ? query.maximumRows
            : undefined;
        const maximumScannedBytes =
          typeof query.maximumScannedBytes === 'number'
          && Number.isSafeInteger(query.maximumScannedBytes)
          && query.maximumScannedBytes > 0
            ? query.maximumScannedBytes
            : undefined;
        return [
          {
            qualification,
            kind,
            ...(stringConfig(query.workgroup) ? { workgroup: stringConfig(query.workgroup) } : {}),
            ...(stringConfig(query.region) ? { region: stringConfig(query.region) } : {}),
            ...(stringConfig(query.resultLocation)
              ? { resultLocation: stringConfig(query.resultLocation) }
              : {}),
            ...(kind === 'iceberg-queries' && query.catalog
              ? { icebergCatalog: objectConfig(query.catalog) }
              : {}),
            ...(kind === 'iceberg-queries' && query.engine
              ? { icebergEngine: objectConfig(query.engine) }
              : {}),
            maximumConcurrentQueries: maximum,
            ...(maximumRows ? { maximumRows } : {}),
            ...(maximumScannedBytes ? { maximumScannedBytes } : {}),
            ...(targets ? { targets } : {}),
          },
        ];
      },
    );
  }).sort((left, right) => left.qualification.localeCompare(right.qualification));
}

/** Qualified Lakehouse capabilities captured by the given workload members. */
function memberLakehouseQualifications(
  graph: ApplicationGraph,
  members: readonly { readonly providerBindings?: readonly ApplicationCallableProviderBinding[] }[],
): ReadonlySet<string> {
  const providers = new Map(
    graph.nodes.flatMap((node) => (node.kind === 'provider' ? [[node.id, node] as const] : [])),
  );
  return new Set(
    members.flatMap((member) =>
      (member.providerBindings ?? []).flatMap(({ provider }) => {
        if (provider.interface !== 'LakehouseDataset' && provider.interface !== 'LakehouseQuery') return [];
        const qualification = stringConfig(
          objectConfig(providers.get(provider.nodeId)?.config?.qualification).name,
        );
        return qualification ? [qualification] : [];
      }),
    ),
  );
}

/**
 * Generates self-contained Lakehouse publication + query runtime resolver wiring
 * for generated query gateways (`application-reactive`) and command processors
 * (`application-processors`). Returns `{ hasLakehouse: false, ... }` when the
 * graph binds no concrete Lakehouse datasets for the selected execution target.
 * When `members` is given, only the datasets those members' callbacks capture
 * are wired, so a workload imports no Lakehouse runtime it cannot reach.
 */
export function generatedApplicationLakehouseRuntimeSource(options: {
  readonly graph: ApplicationGraph;
  readonly executionTarget: ApplicationLakehouseDeploymentTarget;
  readonly members?: readonly { readonly providerBindings?: readonly ApplicationCallableProviderBinding[] }[];
  readonly emitJson?: (value: unknown) => string;
  readonly readEnvironment?: (name: string) => string;
  readonly includeSchemaImport?: boolean;
}): GeneratedLakehouseRuntimeSource {
  const emitJson = options.emitJson ?? JSON.stringify;
  const target = options.executionTarget;
  const reached = options.members ? memberLakehouseQualifications(options.graph, options.members) : undefined;
  const selected = (binding: { readonly qualification: string; readonly targets?: readonly ApplicationLakehouseDeploymentTarget[] }) =>
    (!binding.targets || binding.targets.includes(target)) && (!reached || reached.has(binding.qualification));
  const datasets = reached?.size === 0 ? [] : discoverApplicationLakehouseDatasets(options.graph).filter(selected);
  if (datasets.length === 0) {
    return {
      hasLakehouse: false,
      datasets: [],
      queries: [],
      imports: [],
      source: '',
    };
  }
  const queries = discoverApplicationLakehouseQueries(options.graph).filter(selected);
  const hasDuckDb = datasets.some((dataset) => dataset.kind === 'duckdb-dataset');
  const hasObjectStorage = datasets.some((dataset) => dataset.kind === 'object-storage-dataset');
  const hasAws =
    datasets.some((dataset) => dataset.kind === 's3-dataset')
    || queries.some((query) => query.kind === 'athena-queries');
  const hasIceberg = datasets.some((dataset) => dataset.kind === 'iceberg-dataset');
  const readEnv =
    options.readEnvironment
    ?? ((name: string) => `requiredEnv(${JSON.stringify(name)})`);

  // Record every declared cursor secret environment variable up front for local
  // native-environment tracking when readEnvironment registers side-effect reads.
  const cursorSecretExpressions = Object.fromEntries(
    [...new Set(datasets.map((dataset) => dataset.cursorSecretEnvironment))].map((name) => [
      name,
      readEnv(name),
    ]),
  );

  const lakehouseImports = [
    'installApplicationLakehousePublicationRuntimeResolver',
    'installApplicationLakehouseQueryRuntimeResolver',
    ...(hasObjectStorage ? ['createObjectStorageApplicationLakehouseRuntime'] : []),
  ];
  const imports: string[] = [
    `import { ${lakehouseImports.join(', ')} } from '@archimancy/archimancy/lakehouse-runtime';`,
    ...(hasIceberg
      ? [
          "import { createIcebergApplicationLakehouseRuntime, createIcebergRestCatalogClient, createIcebergS3ObjectStorage, createLocalDirectoryIcebergCatalog, createPolarsIcebergLakehouseEngine, createS3TablesIcebergRestCatalogClient } from '@archimancy/archimancy/lakehouse-iceberg-runtime';",
        ]
      : []),
    ...(hasObjectStorage
      ? ["import { createS3ApplicationObjectStorageRuntime } from '@archimancy/runtime-s3';"]
      : []),
    ...(hasAws
      ? [
          "import { createAwsApplicationLakehouseDatasetRuntime, createAwsApplicationLakehouseQueryRuntime } from '@archimancy/runtime-aws/lakehouse';",
        ]
      : []),
    ...(options.includeSchemaImport
      ? ["import { normalizeSchema } from '@archimancy/sdk/schema-runtime';"]
      : []),
  ];

  const blocks: string[] = [
    `function archimancyLakehouseRuntimeJsonSchema(schema, exportName) {
  return { kind: 'jsonSchema', ref: { kind: 'jsonSchema', exportName }, schema };
}
function archimancyLakehouseCursorKey(name) {
  switch (name) {
${Object.entries(cursorSecretExpressions)
  .map(([name, expr]) => `    case ${JSON.stringify(name)}: return ${expr};`)
  .join('\n')}
    default: return requiredEnv(name);
  }
}
const archimancyLakehouseDisposers = [];
const archimancyLakehouseClosers = [];
function archimancyResolveLocalLakehouseRoot(configuredRoot, qualification) {
  const stateRoot = process.env.ARCHIMANCY_LAKEHOUSE_STATE_ROOT?.trim();
  if (stateRoot && typeof configuredRoot === 'string' && !configuredRoot.startsWith('/') && !/^[A-Za-z]:[/\\\\]/u.test(configuredRoot)) {
    let base = stateRoot;
    while (base.length > 1 && base.endsWith('/')) base = base.slice(0, -1);
    const segment = String(qualification ?? 'dataset').replace(/[^a-z0-9._-]+/giu, '-');
    return base + '/' + segment;
  }
  return configuredRoot;
}
function archimancyCreateLazyLakehouseRuntime(factory) {
  let pending;
  const open = () => {
    if (!pending) {
      pending = Promise.resolve().then(factory).then(
        (runtime) => {
          archimancyLakehouseClosers.push(() => runtime.close?.());
          return runtime;
        },
        (error) => {
          pending = undefined;
          throw error;
        },
      );
    }
    return pending;
  };
  return {
    append: async (request) => (await open()).append(request),
    purgePartitions: async (request) => {
      const runtime = await open();
      if (!runtime.purgePartitions) throw new Error('LakehouseDataset runtime does not support partition purge.');
      return runtime.purgePartitions(request);
    },
    deleteRows: async (request) => {
      const runtime = await open();
      if (!runtime.deleteRows) throw new Error('LakehouseDataset runtime does not support row-level delete.');
      return runtime.deleteRows(request);
    },
    query: async (request) => (await open()).query(request),
  };
}`,
  ];

  if (hasDuckDb) {
    const duckDbDatasets = datasets.filter((dataset) => dataset.kind === 'duckdb-dataset');
    const duckDbQueries = queries.filter((query) => query.kind === 'duckdb-queries');
    blocks.push(`const archimancyLocalLakehouseQueryConfigs = ${emitJson(duckDbQueries)};
const archimancyLocalLakehouseRuntimes = new Map(${emitJson(duckDbDatasets)}.map((dataset) => {
  const query = archimancyLocalLakehouseQueryConfigs.find((candidate) => candidate.qualification === dataset.qualification);
  const runtime = archimancyCreateLazyLakehouseRuntime(async () => {
    const { createDuckDbApplicationLakehouseRuntime } = await import('@archimancy/runtime-duckdb');
    return createDuckDbApplicationLakehouseRuntime({
      datasetId: dataset.qualification,
      schemaRevision: dataset.schemaRevision,
      schema: archimancyLakehouseRuntimeJsonSchema(dataset.rowSchema, dataset.qualification + '.row'),
      cursorKey: archimancyLakehouseCursorKey(dataset.cursorSecretEnvironment),
      root: archimancyResolveLocalLakehouseRoot(dataset.root, dataset.qualification),
      maximumObjectsPerSnapshot: dataset.maximumObjectsPerSnapshot,
      retainedSnapshots: dataset.retainedSnapshots,
      maximumConcurrentQueries: dataset.maximumConcurrentQueries,
      maximumRows: query?.maximumRows,
      maximumScannedBytes: query?.maximumScannedBytes,
    });
  });
  return [dataset.qualification, runtime];
}));
const archimancyLocalLakehouseQueryRuntime = {
  query(request) {
    const qualification = request.dataset?.qualification?.name;
    const runtime = qualification ? archimancyLocalLakehouseRuntimes.get(qualification) : undefined;
    if (!runtime) throw new Error('No local DuckDB lakehouse runtime is installed for dataset ' + String(qualification ?? '<unqualified>') + '.');
    return runtime.query(request);
  },
};
archimancyLakehouseDisposers.push(
  installApplicationLakehousePublicationRuntimeResolver((qualification) => archimancyLocalLakehouseRuntimes.get(qualification)),
  installApplicationLakehouseQueryRuntimeResolver(() => archimancyLocalLakehouseQueryRuntime),
);`);
  }

  if (hasObjectStorage) {
    const objectDatasets = datasets.filter((dataset) => dataset.kind === 'object-storage-dataset');
    const objectQueries = queries.filter((query) => query.kind === 'object-storage-queries');
    blocks.push(`const archimancyObjectStorageLakehouseQueryConfigs = ${emitJson(objectQueries)};
const archimancyObjectStorageLakehouseRuntimes = new Map(${emitJson(objectDatasets)}.map((dataset) => {
  const query = archimancyObjectStorageLakehouseQueryConfigs.find((candidate) => candidate.qualification === dataset.qualification);
  const runtime = archimancyCreateLazyLakehouseRuntime(() => createObjectStorageApplicationLakehouseRuntime({
    datasetId: dataset.qualification,
    schemaRevision: dataset.schemaRevision,
    schema: archimancyLakehouseRuntimeJsonSchema(dataset.rowSchema, dataset.qualification + '.row'),
    cursorKey: archimancyLakehouseCursorKey(dataset.cursorSecretEnvironment),
    storage: createS3ApplicationObjectStorageRuntime({
      store: 'lakehouse-' + dataset.qualification,
      provider: {
        ...dataset.storage,
        kind: 's3',
        bucket: process.env.ARCHIMANCY_OBJECT_STORAGE_BUCKET || dataset.storage.bucket,
        region: process.env.ARCHIMANCY_OBJECT_STORAGE_REGION || dataset.storage.region,
        endpoint: process.env.ARCHIMANCY_OBJECT_STORAGE_ENDPOINT || dataset.storage.endpoint,
        prefix: [process.env.ARCHIMANCY_OBJECT_STORAGE_PREFIX || dataset.storage.prefix, dataset.prefix].filter(Boolean).join('/'),
        forcePathStyle: process.env.ARCHIMANCY_OBJECT_STORAGE_FORCE_PATH_STYLE
          ? process.env.ARCHIMANCY_OBJECT_STORAGE_FORCE_PATH_STYLE === 'true'
          : dataset.storage.forcePathStyle,
      },
    }),
    maximumRows: query?.maximumRows ?? dataset.maximumRows,
    maximumScannedBytes: query?.maximumScannedBytes ?? dataset.maximumScannedBytes,
    maximumConcurrentQueries: query?.maximumConcurrentQueries ?? dataset.maximumConcurrentQueries,
    forceDeleteUnretainedData: dataset.forceDeleteUnretainedData === true,
  }));
  return [dataset.qualification, runtime];
}));
const archimancyObjectStorageLakehouseQueryRuntime = {
  query(request) {
    const qualification = request.dataset?.qualification?.name;
    const runtime = qualification ? archimancyObjectStorageLakehouseRuntimes.get(qualification) : undefined;
    if (!runtime) throw new Error('No ObjectStorage lakehouse runtime is installed for dataset ' + String(qualification ?? '<unqualified>') + '.');
    return runtime.query(request);
  },
};
archimancyLakehouseDisposers.push(
  installApplicationLakehousePublicationRuntimeResolver((qualification) => archimancyObjectStorageLakehouseRuntimes.get(qualification)),
  installApplicationLakehouseQueryRuntimeResolver(() => archimancyObjectStorageLakehouseQueryRuntime),
);`);
  }

  if (hasAws) {
    const awsDatasets = datasets.filter((dataset) => dataset.kind === 's3-dataset');
    const awsQueries = queries.filter((query) => query.kind === 'athena-queries');
    blocks.push(`const archimancyAwsLakehouseBindingOverrides = process.env.ARCHIMANCY_AWS_LAKEHOUSE_BINDINGS
  ? JSON.parse(process.env.ARCHIMANCY_AWS_LAKEHOUSE_BINDINGS)
  : { datasets: {}, queries: {} };
const archimancyAwsLakehouseRuntimes = new Map(${emitJson(awsDatasets)}.map((dataset) => {
  const override = archimancyAwsLakehouseBindingOverrides.datasets?.[dataset.qualification] ?? {};
  const configuration = {
    datasetId: dataset.qualification,
    bucket: override.bucket ?? dataset.bucket,
    prefix: override.prefix ?? dataset.prefix ?? ('lakehouse/' + dataset.qualification),
    region: override.region ?? dataset.region ?? process.env.AWS_REGION,
    catalogDatabase: override.catalogDatabase ?? dataset.catalog,
    schemaRevision: dataset.schemaRevision,
    forceDeleteUnretainedData: dataset.forceDeleteUnretainedData === true,
    schema: archimancyLakehouseRuntimeJsonSchema(dataset.rowSchema, dataset.qualification + '.row'),
    cursorKey: archimancyLakehouseCursorKey(dataset.cursorSecretEnvironment),
  };
  return [dataset.qualification, { configuration, runtime: createAwsApplicationLakehouseDatasetRuntime(configuration) }];
}));
const archimancyAwsLakehouseQueryRuntimes = new Map(${emitJson(awsQueries)}.map((query) => {
  const override = archimancyAwsLakehouseBindingOverrides.queries?.[query.qualification] ?? {};
  return [query.qualification, createAwsApplicationLakehouseQueryRuntime({
    workgroup: override.workgroup ?? query.workgroup,
    region: override.region ?? query.region ?? process.env.AWS_REGION,
    maximumConcurrentQueries: query.maximumConcurrentQueries,
    maximumRows: query.maximumRows,
    maximumScannedBytes: query.maximumScannedBytes,
    datasets: Object.fromEntries([...archimancyAwsLakehouseRuntimes].map(([name, entry]) => [name, entry.configuration])),
  })];
}));
if (archimancyAwsLakehouseRuntimes.size > 0) {
  archimancyLakehouseDisposers.push(
    installApplicationLakehousePublicationRuntimeResolver((qualification) => archimancyAwsLakehouseRuntimes.get(qualification)?.runtime),
  );
}
if (archimancyAwsLakehouseQueryRuntimes.size > 0) {
  archimancyLakehouseDisposers.push(
    installApplicationLakehouseQueryRuntimeResolver((qualification) => archimancyAwsLakehouseQueryRuntimes.get(qualification) ?? (archimancyAwsLakehouseQueryRuntimes.size === 1 ? [...archimancyAwsLakehouseQueryRuntimes.values()][0] : undefined)),
  );
}`);
  }

  if (hasIceberg) {
    const icebergDatasets = datasets.filter((dataset) => dataset.kind === 'iceberg-dataset');
    const icebergQueries = queries.filter((query) => query.kind === 'iceberg-queries');
    const isSingleIcebergDataset = icebergDatasets.length === 1;
    blocks.push(`const archimancyIcebergLakehouseQueryConfigs = ${emitJson(icebergQueries)};
const archimancyIcebergLakehouseRuntimes = new Map(${emitJson(icebergDatasets)}.map((dataset) => {
  const query = archimancyIcebergLakehouseQueryConfigs.find((candidate) => candidate.qualification === dataset.qualification);
  const runtime = archimancyCreateLazyLakehouseRuntime(async () => {
    const resolveConfig = (value, envFallback) => {
      if (envFallback && process.env[envFallback]) return process.env[envFallback];
      if (typeof value === 'string') return value;
      if (value && typeof value === 'object' && value.kind === 'config' && typeof value.reference === 'string') return requiredEnv(value.reference);
      return '';
    };
    const resolveTableName = (value, qualification) => {
      const scopedEnv = 'ARCHIMANCY_ICEBERG_TABLE_' + String(qualification).toUpperCase().replace(/[^A-Z0-9]+/gu, '_').replace(/^_+|_+$/gu, '');
      if (process.env[scopedEnv]) return process.env[scopedEnv];
      const configured = resolveConfig(value);
      if (configured) return configured;
      if (${JSON.stringify(isSingleIcebergDataset)} && process.env.ARCHIMANCY_ICEBERG_TABLE) return process.env.ARCHIMANCY_ICEBERG_TABLE;
      return qualification;
    };
    const cfg = query?.icebergCatalog ?? dataset.icebergCatalog ?? { kind: 'local-directory' };
    let catalog;
    let namespace;
    let table;
    let remoteRegion;
    let remoteStorage;
    if (cfg.kind === 's3-tables') {
      const tableBucketArn = resolveConfig(cfg.tableBucketArn, 'ARCHIMANCY_ICEBERG_TABLE_BUCKET_ARN');
      const region = resolveConfig(cfg.region, 'ARCHIMANCY_ICEBERG_CATALOG_REGION') || process.env.AWS_REGION || process.env.AWS_DEFAULT_REGION || '';
      const endpoint = resolveConfig(cfg.endpoint, 'ARCHIMANCY_ICEBERG_CATALOG_URI') || undefined;
      namespace = (resolveConfig(cfg.namespace, 'ARCHIMANCY_ICEBERG_NAMESPACE') || 'default').split('.');
      table = resolveTableName(cfg.table, dataset.qualification);
      catalog = createS3TablesIcebergRestCatalogClient({ tableBucketArn, region, ...(endpoint ? { endpoint } : {}) });
      remoteRegion = region || undefined;
      remoteStorage = createIcebergS3ObjectStorage({ ...(remoteRegion ? { region: remoteRegion } : {}) });
    } else if (cfg.kind === 'rest') {
      const uri = resolveConfig(cfg.uri, 'ARCHIMANCY_ICEBERG_CATALOG_URI');
      const warehouse = resolveConfig(cfg.warehouse, 'ARCHIMANCY_ICEBERG_WAREHOUSE');
      namespace = (resolveConfig(cfg.namespace, 'ARCHIMANCY_ICEBERG_NAMESPACE') || 'default').split('.');
      table = resolveTableName(cfg.table, dataset.qualification);
      const rawAuth = cfg.auth ?? { kind: 'none' };
      const auth = rawAuth.kind === 'sigv4'
        ? { kind: 'sigv4', region: resolveConfig(rawAuth.region, 'ARCHIMANCY_ICEBERG_CATALOG_REGION') || process.env.AWS_REGION || 'us-east-1', ...(rawAuth.signingName ? { signingName: rawAuth.signingName } : {}) }
        : rawAuth.kind === 'oauth2'
          ? { kind: 'oauth2', credentialSecretEnvironment: rawAuth.credentialSecretEnvironment, ...(rawAuth.scope ? { scope: rawAuth.scope } : {}), ...(rawAuth.tokenEndpoint ? { tokenEndpoint: resolveConfig(rawAuth.tokenEndpoint) } : {}) }
          : rawAuth;
      catalog = createIcebergRestCatalogClient({ uri, warehouse, ...(cfg.prefix ? { prefix: cfg.prefix } : {}), auth });
      remoteRegion = auth.kind === 'sigv4' ? auth.region : (process.env.ARCHIMANCY_ICEBERG_CATALOG_REGION || process.env.AWS_REGION || undefined);
      remoteStorage = createIcebergS3ObjectStorage({ ...(remoteRegion ? { region: remoteRegion } : {}) });
    } else {
      namespace = (resolveConfig(cfg.namespace, 'ARCHIMANCY_ICEBERG_NAMESPACE') || 'default').split('.');
      table = resolveTableName(cfg.table, dataset.qualification);
      catalog = createLocalDirectoryIcebergCatalog({ root: archimancyResolveLocalLakehouseRoot(resolveConfig(cfg.root, 'ARCHIMANCY_ICEBERG_WAREHOUSE_ROOT') || dataset.root, dataset.qualification) });
    }
    const engineCfg = query?.icebergEngine ?? dataset.icebergEngine ?? { kind: 'duckdb' };
    const engine = engineCfg.kind === 'polars'
      ? createPolarsIcebergLakehouseEngine({ ...(engineCfg.pythonBin ? { pythonBin: engineCfg.pythonBin } : {}) })
      : await (async () => {
          const { createDuckDbIcebergLakehouseEngine } = await import('@archimancy/runtime-duckdb/iceberg');
          return createDuckDbIcebergLakehouseEngine({
            ...(engineCfg.threads ? { threads: engineCfg.threads } : {}),
            ...(engineCfg.memoryLimit ? { memoryLimit: engineCfg.memoryLimit } : {}),
            ...(engineCfg.extensionDirectory ? { extensionDirectory: engineCfg.extensionDirectory } : {}),
            ...(remoteRegion ? { region: remoteRegion } : {}),
            ...(remoteStorage ? { remoteStorage } : {}),
          });
        })();
    return createIcebergApplicationLakehouseRuntime({
      datasetId: dataset.qualification,
      namespace,
      table,
      schemaRevision: dataset.schemaRevision,
      schema: archimancyLakehouseRuntimeJsonSchema(dataset.rowSchema, dataset.qualification + '.row'),
      cursorKey: archimancyLakehouseCursorKey(dataset.cursorSecretEnvironment),
      catalog,
      engine,
      ...(remoteStorage ? { remoteStorage } : {}),
      maximumRows: query?.maximumRows ?? dataset.maximumRows,
      maximumScannedBytes: query?.maximumScannedBytes ?? dataset.maximumScannedBytes,
      maximumConcurrentQueries: query?.maximumConcurrentQueries ?? dataset.maximumConcurrentQueries,
      ...(dataset.maximumObjectsPerSnapshot ? { maximumObjectsPerSnapshot: dataset.maximumObjectsPerSnapshot } : {}),
      ...(dataset.retainedSnapshots ? { retainedSnapshots: dataset.retainedSnapshots } : {}),
    });
  });
  return [dataset.qualification, runtime];
}));
const archimancyIcebergLakehouseQueryRuntime = {
  query(request) {
    const qualification = request.dataset?.qualification?.name;
    const runtime = qualification ? archimancyIcebergLakehouseRuntimes.get(qualification) : undefined;
    if (!runtime) throw new Error('No Iceberg lakehouse runtime is installed for dataset ' + String(qualification ?? '<unqualified>') + '.');
    return runtime.query(request);
  },
};
archimancyLakehouseDisposers.push(
  installApplicationLakehousePublicationRuntimeResolver((qualification) => archimancyIcebergLakehouseRuntimes.get(qualification)),
  installApplicationLakehouseQueryRuntimeResolver(() => archimancyIcebergLakehouseQueryRuntime),
);`);
  }

  blocks.push(`async function closeApplicationLakehouseRuntimes() {
  for (const dispose of archimancyLakehouseDisposers.splice(0)) dispose();
  await Promise.all(archimancyLakehouseClosers.splice(0).map((close) => Promise.resolve().then(() => close())));
}`);

  return {
    hasLakehouse: true,
    datasets,
    queries,
    imports,
    source: blocks.join('\n'),
    closeExpression: 'closeApplicationLakehouseRuntimes()',
  };
}
