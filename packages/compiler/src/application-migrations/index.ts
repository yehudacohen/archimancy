import { kubernetesName as normalizeKubernetesName } from '../kubernetes-naming.js';
import { nativeRuntimePackagePlugin } from '../pipeline/runtime-entrypoint.js';
// typecast-file-boundary: normalized migration graph nodes are discriminator-checked before compiler-specific projection.
import { createHash } from 'node:crypto';
import { lstat, mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join } from 'node:path';
import type { ApplicationStreamProcessorNode } from '@archimancy/core';
import { type ApplicationDatabaseRuntimeConnection, type ApplicationGraph, type ApplicationImplementationPlan, type ApplicationModelNode, applicationOperationId, applicationTransactionalDatabaseNodeId, canonicalJsonV1String, type JsonObject, sameApplicationTransactionalDatabase, validateApplicationGraphStructure } from '@archimancy/core';
import { applicationImplementationRuntimeConnections, applicationPostgresSearchQueryAccess } from '@archimancy/deployment-compiler';
import { type ApplicationPostgresMigrationArtifact, type ApplicationPostgresMigrationCoverage, type ApplicationPostgresMigrationPhase, digestApplicationPostgresMigrationArtifact } from '@archimancy/deployment-contract';
import type { GeneratedApplicationContainerArtifact } from '../application-containers/index.js';
import { emitGeneratedApplicationContainer } from '../application-containers/index.js';
import { assertKubernetesDatabaseConnection, resolveKubernetesProviderDatabaseSecret } from '../application-database-connection.js';
import { applicationGraphStringValue } from '../application-installation-values.js';
import { applicationNativeOperationContracts, generatedApplicationNativeOperationsSource, writeApplicationNativeOperationCallbacks } from '../application-native-operation-registration.js';
import { compileApplicationOperationCatalog } from '../application-operations/index.js';
import { archimancyWorkspaceSourcePlugin } from '../bundling/index.js';
import {
  buildGeneratedNodeBundle,
  finalizeGeneratedWorkerArtifact,
} from '../bundling/worker-artifact-finalizer.js';
import { generatedContainerEnvironment, secretKeyRefEnv } from '../generated-container-environment.js';
import { type ApplicationMigrationSource, applicationMigrationNativeTables, applicationMigrationSourceDeclaration, applicationMigrationSourcePreparationDigests, applicationMigrationSourceSet, applicationMigrationSources, frameworkMigrationSql, psqlMigrationScript, psqlRetainedAfterFrameworkScript, psqlRetainedDrizzleAdoptionScript, psqlRetainedSupplementalScript, sha256 } from './script.js';

const DEFAULT_MIGRATION_IMAGE = 'postgres:17-alpine@sha256:526f86d93c6ea08fd3f1fe5605650cacc781b2c6013169a0ad8f42c7d3d84f32';
const MIGRATION_NODE_IMAGE = 'node:22-alpine@sha256:1314fb30ec37592d5845e5a160d522c0e680972aa534549940b8d73bde88481a';

/**
 * @internal Inert participant for the versioned migration workload. Registration
 * is compiled here; it is neither an administrative issuer nor Job activation.
 * The generated caller cannot replace its operation, catalog or source binding.
 */
export async function emitGeneratedApplicationMigrationParticipant(options: {
  readonly graph: ApplicationGraph;
  readonly database: ApplicationStreamProcessorNode['database'];
  readonly operationBindings: NonNullable<ApplicationStreamProcessorNode['operationBindings']>;
  readonly phase?: Omit<ApplicationPostgresMigrationPhase, 'moduleDigest'>;
  readonly coverage?: Omit<ApplicationPostgresMigrationCoverage, 'participants'> & {
    readonly participants: readonly Omit<ApplicationPostgresMigrationPhase, 'moduleDigest'>[];
  };
  readonly outDir: string;
  /** Only the selected migration emitter requests the executable Job entry. */
  readonly workload?: true;
}): Promise<{ readonly sourcePath: string }> {
  if (Boolean(options.phase) === Boolean(options.coverage)) throw new Error('Native migration requires exactly one compiled phase or coverage binding.');
  const phases = structuredClone(options.coverage?.participants ?? (options.phase ? [options.phase] : []));
  const phase = phases[0];
  if (!phase || phases.length > 128) throw new Error('Native migration requires 1–128 bound participants.');
  const catalog = compileApplicationOperationCatalog(options.graph);
  const owner = { id: `migration.${phase.key}`, database: options.database,
    operationBindings: options.operationBindings };
  const registrations = applicationNativeOperationContracts(options.graph, owner, catalog);
  if (registrations.length < 1 || registrations.length > 128 || (!options.coverage && registrations.length !== 1)) {
    throw new Error('Native migration participant requires one canonical assigned operation or explicit complete coverage on its selected database authority.');
  }
  const compiledPhases = phases.map(phase => {
    const registration = registrations.find(value => value.operationId === phase.operationId);
    const contract = catalog.operations.find(operation => operation.id === phase.operationId);
    if (!registration || !contract || phase.application !== options.graph.metadata.name
      || (phase.runtimeOperationId !== undefined && phase.runtimeOperationId !== registration.runtimeOperationId)
      || !sameApplicationTransactionalDatabase(options.graph, registration.model.runtime.providerNodeId ?? registration.model.runtime.clusterName, phase.providerNodeId)
      || (registration.model.runtime.authorityName ?? registration.model.runtime.database) !== phase.authorityName
      || contract.authority.classification !== 'assigned' || !contract.authority.checks.includes('execution')) {
      throw new Error('Native migration participant requires canonical assigned operations on its selected database authority.');
    }
    return { ...phase, ...(registration.runtimeOperationId ? { runtimeOperationId: registration.runtimeOperationId } : {}) };
  });
  if (new Set(phases.map(phase => phase.operationId)).size !== registrations.length) throw new Error('Native migration coverage must use its exact authored operation set.');
  const compiledBinding = options.coverage ? { ...structuredClone(options.coverage),
    nativeTables: applicationMigrationNativeTables(options.graph, phase.providerNodeId, phase.authorityName), participants: compiledPhases } : compiledPhases[0];
  const batch = Boolean(options.coverage);
  await mkdir(options.outDir, { recursive: true });
  await writeApplicationNativeOperationCallbacks(options.outDir, registrations);
  const nativeSource = generatedApplicationNativeOperationsSource(options.graph, owner, registrations);
  const sourcePath = join(options.outDir, 'migration-participant.generated.ts');
  await writeFile(sourcePath, `import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { runApplicationModelBeforeCommit, executeApplicationPostgresMigrationPhase } from '@archimancy/archimancy/processor-runtime';
import { createApplicationOperationAuthorityRuntime } from '@archimancy/operations';
${options.workload ? "import { resolve } from 'node:path';\nimport { createApplicationPostgresSql } from '@archimancy/runtime-postgres/sql';" : ''}
${nativeSource}
// Hash the actual emitted ESM entry, not a caller-supplied module assertion.
// Immutable artifact custody must still cover this entry and its dependencies.
const moduleDigest = 'sha256:' + createHash('sha256').update(await readFile(fileURLToPath(import.meta.url))).digest('hex');
const binding = ${JSON.stringify(compiledBinding)};
const phase = Object.freeze(${batch ? '{ ...binding, participants: binding.participants.map(value => ({ ...value, moduleDigest })) }' : '{ ...binding, moduleDigest }'});
const catalog = ${JSON.stringify(catalog)};
export function migrationPhaseBinding() { return structuredClone(phase); }
export async function executeMigrationPhase(options: Omit<Extract<Parameters<typeof executeApplicationPostgresMigrationPhase>[0], { ${batch ? 'coverage' : 'phase'}: unknown }>, '${batch ? 'coverage' : 'phase'}' | 'catalog' | '${batch ? 'operations' : 'operation'}' | 'authority'>) {
  if (!options || typeof options !== 'object' || Object.keys(options).some(key => !${JSON.stringify(batch ? ['sql', 'admissionSecret', 'contextSecret', 'requests'] : ['sql', 'admissionToken', 'admissionSecret', 'contextSecret', 'input', 'targetKey', 'idempotencyKey', 'attempt'])}.includes(key))) {
    throw new Error('POSTGRES_MIGRATION_COMPILED_BINDING_OVERRIDE_FORBIDDEN');
  }
  const authority = createApplicationOperationAuthorityRuntime({ application: ${batch ? 'phase.participants[0].application' : 'phase.application'}, catalog, sql: options.sql, schemaMode: 'verify' });
  return executeApplicationPostgresMigrationPhase({ ${batch ? 'coverage: phase, catalog, operations: functionNativeOperations' : 'phase, catalog, operation: functionNativeOperations[0]'},
    sql: options.sql, authority, admissionSecret: options.admissionSecret, contextSecret: options.contextSecret,
    ${batch ? 'requests: options.requests' : 'admissionToken: options.admissionToken, input: options.input, targetKey: options.targetKey, idempotencyKey: options.idempotencyKey, attempt: options.attempt'} });
}
${options.workload ? `
// Private carrier only. The existing signed internal-operation envelope and
// canonical checker remain the authority; neither these values nor Secrets
// issue a grant or supply a caller-selected participant/catalog/source.
export async function runMigrationWorkload() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('POSTGRES_MIGRATION_PRIVATE_BINDINGS_REQUIRED');
  let carrier: string, admissionSecret: string, contextSecret: string;
  try {
    // Read the existing projected Secrets immediately before native execution,
    // not a Pod-start environment snapshot held across readiness/preparation.
    [carrier, admissionSecret, contextSecret] = await Promise.all([
      readFile('/migration-authority/request.json', 'utf8'),
      readFile('/migration-authority/verification.key', 'utf8'),
      readFile('/migration-authority/context.key', 'utf8'),
    ]);
  } catch { throw new Error('POSTGRES_MIGRATION_PRIVATE_BINDINGS_REQUIRED'); }
  if (!carrier || !admissionSecret || !contextSecret || Buffer.byteLength(carrier) > ${batch ? '2097152' : '262144'}) {
    throw new Error('POSTGRES_MIGRATION_PRIVATE_BINDINGS_REQUIRED');
  }
  let request;
  try { request = JSON.parse(carrier); } catch { throw new Error('POSTGRES_MIGRATION_REQUEST_INVALID'); }
  if (!request || typeof request !== 'object' || Array.isArray(request)
    || request.schemaVersion !== '${batch ? 'archimancy.postgresMigrationRequest/v1alpha2' : 'archimancy.postgresMigrationRequest/v1alpha1'}'
    ${batch ? `|| Object.keys(request).some(key => !['schemaVersion', 'requests'].includes(key))
    || !Array.isArray(request.requests) || request.requests.length < 1 || request.requests.length > 128
    || request.requests.some(value => !value || typeof value !== 'object' || Array.isArray(value)
      || Object.keys(value).some(key => !['phaseKey', 'admissionToken', 'input', 'targetKey', 'idempotencyKey', 'attempt'].includes(key))
      || typeof value.phaseKey !== 'string' || typeof value.admissionToken !== 'string'
      || !value.input || typeof value.input !== 'object' || Array.isArray(value.input)
      || typeof value.targetKey !== 'string' || typeof value.idempotencyKey !== 'string'
      || !Number.isSafeInteger(value.attempt) || value.attempt < 1)` : `
    || Object.keys(request).some(key => !['schemaVersion', 'token', 'input', 'targetKey', 'idempotencyKey', 'attempt'].includes(key))
    || typeof request.token !== 'string' || !request.input || typeof request.input !== 'object' || Array.isArray(request.input)
    || typeof request.targetKey !== 'string' || typeof request.idempotencyKey !== 'string'
    || !Number.isSafeInteger(request.attempt) || request.attempt < 1`} ) {
    throw new Error('POSTGRES_MIGRATION_REQUEST_INVALID');
  }
  const sql = createApplicationPostgresSql(url);
  try {
    return await executeMigrationPhase({ sql, admissionSecret, contextSecret,
      ${batch ? 'requests: request.requests' : 'admissionToken: request.token, input: request.input, targetKey: request.targetKey, idempotencyKey: request.idempotencyKey, attempt: request.attempt'} });
  } finally { await sql.end(); }
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { await runMigrationWorkload(); } catch { throw new Error('POSTGRES_MIGRATION_WORKLOAD_FAILED'); }
}
` : ''}
`);
  return { sourcePath };
}

export interface GeneratedApplicationMigrationArtifact {
  readonly name: string;
  readonly digest: string;
  readonly sourcePath: string;
  readonly sqlDigest: string;
  readonly databaseProviderId: string;
  /** Exact grouped model membership; a provider may serve multiple authorities. */
  readonly databaseConsumerNodeIds: readonly string[];
  readonly manifestPath: string;
  readonly container?: GeneratedApplicationContainerArtifact;
  readonly postgresMigration?: ApplicationPostgresMigrationArtifact;
  readonly postgresMigrationDigest?: string;
  /** Build-time locator only; source provenance lives in postgresMigration. */
  readonly drizzleMigrationsPath?: string;
  readonly retainedAdoptionPath?: string;
  readonly retainedAdoptionSqlDigest?: string;
  readonly retainedAfterFrameworkPath?: string;
  readonly retainedAfterFrameworkSqlDigest?: string;
  readonly retainedSupplemental?: readonly { readonly key: string; readonly sourcePath: string; readonly sqlDigest: string }[];
  readonly resources: readonly GeneratedApplicationMigrationResource[];
}

export interface GeneratedApplicationMigrationResource extends JsonObject {
  readonly apiVersion: string;
  readonly kind: string;
  readonly metadata: JsonObject & { readonly name: string; readonly namespace?: string };
}


export async function emitGeneratedApplicationMigrations(options: {
  readonly graph: ApplicationGraph;
  readonly implementationPlan?: ApplicationImplementationPlan;
  readonly entrypoint: string;
  readonly outDir: string;
  readonly executionTarget?: 'kubernetes' | 'local' | 'aws-local' | 'aws';
}): Promise<readonly GeneratedApplicationMigrationArtifact[]> {
  const models = options.graph.nodes.filter((node): node is ApplicationModelNode => node.kind === 'model' && node.native?.kind === 'drizzle-table' && Boolean(node.runtime?.nativeRelational));
  const missing = models.filter((model) => !model.native?.artifact.migrations);
  if (missing.length > 0) {
    throw new Error(`Native relational models ${missing.map((model) => model.name).sort().join(', ')} have no committed migration artifact. application.database.bind(name, { provider, schema, migrations }) is required so application tables, RLS, command authority, outboxes, and live-query changes are installed together.`);
  }
  const groups = new Map<string, ApplicationModelNode[]>();
  const coveredProviderIds = new Set<string>();
  for (const model of models) {
    const runtime = model.runtime;
    const migration = model.native?.artifact.migrations;
    if (!runtime || !migration) continue;
    const database = runtime.providerNodeId ?? runtime.clusterName;
    const resolvedProviderId = database ? (applicationTransactionalDatabaseNodeId(options.graph, database) ?? database) : undefined;
    if (resolvedProviderId) coveredProviderIds.add(resolvedProviderId);
    const key = JSON.stringify([runtime.connectionKind ?? 'kubernetes-secret', resolvedProviderId, runtime.authorityName ?? runtime.database]);
    const current = groups.get(key) ?? [];
    current.push(model);
    groups.set(key, current);
  }
  const frameworkOnlyGroups = new Map<string, string[]>();
  if ((options.executionTarget ?? 'kubernetes') === 'kubernetes') {
    for (const node of options.graph.nodes) {
      if (node.kind !== 'schedule' && node.kind !== 'saga') continue;
      const refId = node.kind === 'schedule' ? node.state.nodeId : node.database.nodeId;
      const providerId = applicationTransactionalDatabaseNodeId(options.graph, refId);
      if (!providerId || coveredProviderIds.has(providerId)) continue;
      const provider = options.graph.nodes.find(candidate => candidate.id === providerId);
      if (provider?.kind !== 'provider' || provider.interface !== 'TransactionalDatabase') continue;
      if (!resolveKubernetesProviderDatabaseSecret(options.graph, provider)) continue;
      const current = frameworkOnlyGroups.get(providerId) ?? [];
      current.push(node.id);
      frameworkOnlyGroups.set(providerId, current);
    }
  }
  if (groups.size === 0 && frameworkOnlyGroups.size === 0) return [];
  await mkdir(options.outDir, { recursive: true });
  const artifacts: GeneratedApplicationMigrationArtifact[] = [];
  for (const grouped of groups.values()) {
    const ordered = [...grouped].sort((left, right) => left.name.localeCompare(right.name));
    const first = ordered[0];
    if (!first?.runtime || !first.native?.artifact.migrations) continue;
    const providerIds = new Set(ordered.map((model) => applicationTransactionalDatabaseNodeId(options.graph, model.database.nodeId)));
    if (providerIds.size !== 1) throw new Error('A migration authority must resolve to exactly one database provider.');
    const databaseProviderId = first.database.nodeId;
    const migration = first.native.artifact.migrations;
    const declaration = applicationMigrationSourceDeclaration(migration);
    // The managed version is explicit; an unsupported distribution never falls
    // through to ordinary SQL or silently discards administrative admission.
    if (migration.recovery && first.runtime.connectionKind === 'provider') {
      throw new Error('NATIVE_MIGRATION_RECOVERY_EXECUTION_UNCONNECTED: recovery requires the versioned admitted migration workload; ordinary psql execution is forbidden.');
    }
    if (ordered.some(model => !model.native?.artifact.migrations
      || applicationMigrationSourceDeclaration(model.native.artifact.migrations) !== declaration)) {
      throw new Error('A migration authority has conflicting committed source declarations.');
    }
    const sourceSet = await applicationMigrationSourceSet(migration.path, options.entrypoint, 'before-framework',
      migration.recovery ? 'journal-only' : 'declared-root-order');
    const sources = sourceSet.sources;
    const afterSources = migration.afterFramework
      ? await applicationMigrationSources(migration.afterFramework.path, options.entrypoint, 'after-framework') : [];
    if (new Set([...sources, ...afterSources].map(source => source.key)).size !== sources.length + afterSources.length) {
      throw new Error('Native migration sources have duplicate or cross-phase history keys.');
    }
    const afterDigest = migration.afterFramework
      ? sha256(JSON.stringify({ phase: 'after-framework', application: afterSources.map(({ key, digest }) => ({ key, digest })) })) : undefined;
    if (migration.afterFramework?.digest !== undefined && migration.afterFramework.digest !== afterDigest) {
      throw new Error('Native afterFramework migration source digest mismatch.');
    }
    // Search indexes over these models keep their tables in this database, in their provider's schemas.
    const modelIds = new Set(ordered.map(model => model.id));
    const searchSchemas = [...new Set(options.graph.nodes.flatMap(node => {
      if (node.kind !== 'query' || !node.search) return [];
      const access = applicationPostgresSearchQueryAccess(options.graph, node);
      return access.sourceModelNodeIds.some(id => modelIds.has(id)) ? access.schemas : [];
    }))].sort();
    const framework = frameworkMigrationSql(ordered, searchSchemas);
    const frameworkDigest = sha256(`framework\0${framework}`);
    const sourceHistoryDigestInput = sourceSet.sourceHistory ? {
      protocol: sourceSet.sourceHistory.protocol,
      owner: sourceSet.sourceHistory.owner,
      journalDigest: sourceSet.sourceHistory.journalDigest,
      descriptorDigest: sourceSet.sourceHistory.descriptorDigest,
      // Keep the versioned content preimage explicit so canonical graph JSON
      // may reorder object keys without changing a released migration identity.
      entries: sourceSet.sourceHistory.entries.map(({ key, digest, hash, createdAt, breakpoints }) => ({
        key, digest, hash, createdAt, breakpoints,
      })),
    } : undefined;
    const contentDigest = sha256(JSON.stringify({ application: sources.map(({ key, digest }) => ({ key, digest })), framework: frameworkDigest,
      ...(sourceHistoryDigestInput ? { sourceHistory: sourceHistoryDigestInput } : {}),
      ...(sourceSet.orderedSupplemental ? { sourceExecution: 'drizzle-v7-with-ordered-supplemental/v1' } : {}),
      ...(afterDigest ? { afterFramework: { digest: afterDigest, sources: afterSources.map(({ key, digest }) => ({ key, digest })) } } : {}),
    }));
    if (!migration.recovery && migration.digest !== undefined && migration.digest !== contentDigest) {
      throw new Error(`Native migration artifact ${migration.path} digest mismatch: graph declares ${migration.digest}, compiler calculated ${contentDigest}.`);
    }
    if (migration.recovery) {
      artifacts.push(await emitManagedRecoveryMigration({ ...options, first, ordered, sources, afterSources, framework, frameworkDigest }));
      continue;
    }
    // Genuine Drizzle history always uses the selected provider executor,
    // including a managed Kubernetes database. Its existing Secret projection
    // is captured by the artifact adapter; no ordinary psql Job is emitted.
    if (first.runtime.connectionKind === 'provider' || sourceSet.sourceHistory) {
      if (!options.implementationPlan) throw new Error('Native migration requires a selected implementation plan.');
      const connections = applicationImplementationRuntimeConnections(options.graph, options.implementationPlan);
      const origins = ordered.map(model => {
        const connection = connections.find(candidate => candidate.consumerNodeId === model.id);
        if (!connection) throw new Error('Native migration model has no selected connection.');
        return connection;
      });
      const selected = origins[0];
      if (!selected || origins.some(origin => origin.implementationId !== selected.implementationId
        || origin.configurationDigest !== selected.configurationDigest || origin.runtimeAdapter !== selected.runtimeAdapter)) {
        throw new Error('Native migration authority has conflicting selected implementations.');
      }
      const authorityName = first.runtime.authorityName ?? first.runtime.database;
      const lockScope = `${options.graph.metadata.name}:${authorityName}`;
      // Native receipt names are distribution-specific diagnostics. Existing
      // application/preparation/framework history keys and lock scope stay intact.
      const receiptName = `native-migration-${sha256(JSON.stringify([options.graph.metadata.name, databaseProviderId, authorityName, contentDigest])).slice(7, 31)}`;
      const journalKeys = new Set(sourceSet.sourceHistory?.entries.map(source => source.key) ?? []);
      const supplementalSources = sourceSet.orderedSupplemental ? sources.filter(source => !journalKeys.has(source.key)) : [];
      const migrationSql = psqlMigrationScript(receiptName, lockScope, sources, framework, frameworkDigest,
        sourceSet.sourceHistory ? [] : afterSources, sourceSet.sourceHistory, sourceSet.orderedSupplemental,
        sourceSet.sourceHistory ? afterSources : []);
      const sqlDigest = sha256(migrationSql);
      const retainedAdoptionSql = sourceSet.sourceHistory
        ? psqlRetainedDrizzleAdoptionScript(receiptName, lockScope, sourceSet.sourceHistory, supplementalSources, frameworkDigest, afterSources) : undefined;
      const retainedAdoptionSqlDigest = retainedAdoptionSql ? sha256(retainedAdoptionSql) : undefined;
      const retainedAfterFrameworkSql = sourceSet.sourceHistory && afterSources.length > 0
        ? psqlRetainedAfterFrameworkScript(receiptName, lockScope, frameworkDigest, afterSources) : undefined;
      const retainedAfterFrameworkSqlDigest = retainedAfterFrameworkSql ? sha256(retainedAfterFrameworkSql) : undefined;
      const supplementalScripts = supplementalSources.map(source => {
        const position = sources.indexOf(source);
        const preceding = sources.slice(0, position);
        if (!sourceSet.sourceHistory) throw new Error('Ordered supplemental source has no genuine journal authority.');
        return { key: source.key, sql: psqlRetainedSupplementalScript(receiptName, lockScope, source, sourceSet.sourceHistory,
          preceding.filter(source => journalKeys.has(source.key)).length, preceding.filter(source => !journalKeys.has(source.key)),
          frameworkDigest, afterSources) };
      });
      const postgresMigration: ApplicationPostgresMigrationArtifact = {
        schemaVersion: sourceSet.orderedSupplemental ? 'archimancy.postgresMigration/v1alpha6'
          : sourceSet.sourceHistory ? 'archimancy.postgresMigration/v1alpha5'
          : afterDigest ? 'archimancy.postgresMigration/v1alpha2' : 'archimancy.postgresMigration/v1alpha1', application: options.graph.metadata.name,
        databaseAuthority: { providerNodeId: databaseProviderId, authorityName,
          implementationId: selected.implementationId, configurationDigest: selected.configurationDigest,
          runtimeAdapter: selected.runtimeAdapter },
        databaseConsumerNodeIds: ordered.map(model => model.id).sort(),
        contentDigest, frameworkDigest, sqlDigest,
        sources: afterDigest || sourceSet.orderedSupplemental
          ? [...sources.map(({ key, digest }) => ({ key, digest, phase: 'before-framework' as const })),
            ...afterSources.map(({ key, digest }) => ({ key, digest, phase: 'after-framework' as const }))]
          : sources.map(({ key, digest }) => ({ key, digest })),
        ...(sourceSet.sourceHistory ? { sourceHistory: sourceSet.sourceHistory } : {}),
        ...(retainedAdoptionSqlDigest ? { retainedExecution: {
          adoptionSqlDigest: retainedAdoptionSqlDigest,
          ...(retainedAfterFrameworkSqlDigest ? { afterFrameworkSqlDigest: retainedAfterFrameworkSqlDigest } : {}),
          ...(sourceSet.orderedSupplemental ? {
            supplementalSqlDigests: Object.fromEntries(supplementalScripts.map(source => [source.key, sha256(source.sql)])),
            sourcePreparations: Object.fromEntries([...supplementalSources, ...afterSources].map(source => [source.key, applicationMigrationSourcePreparationDigests(source)])),
          } : {}),
          reobserveBetweenPhases: true as const,
        } } : {}),
        history: { lockScope, receiptName },
        execution: sourceSet.sourceHistory
          ? { format: sourceSet.orderedSupplemental ? 'drizzle-v7-with-ordered-supplemental/v1' : 'drizzle-v7-then-psql/v1', onErrorStop: true,
              transactionPolicy: sourceSet.orderedSupplemental ? 'drizzle-journal-v7-with-supplemental-then-archimancy-framework/v1' : 'drizzle-journal-v7-then-archimancy-framework/v1',
              frameworkPlacement: 'after-adopted-source-history/v1' }
          : { format: 'psql', onErrorStop: true, transactionPolicy: 'drizzle-statement-breakpoints/v1',
              ...(afterDigest ? { frameworkPlacement: 'between-source-phases/v1' as const } : {}) },
      };
      const postgresMigrationDigest = digestApplicationPostgresMigrationArtifact(postgresMigration);
      const name = `${receiptName}-${postgresMigrationDigest.slice(7, 19)}`;
      const sourcePath = join(options.outDir, `${name}.sql`);
      const retainedAdoptionPath = retainedAdoptionSql ? join(options.outDir, `${name}.adopt.sql`) : undefined;
      const retainedAfterFrameworkPath = retainedAfterFrameworkSql ? join(options.outDir, `${name}.after.sql`) : undefined;
      const retainedSupplemental = supplementalScripts.map((source, index) => ({ key: source.key,
        sourcePath: join(options.outDir, `${name}.source-${index}.sql`), sqlDigest: sha256(source.sql) }));
      const manifestPath = join(options.outDir, `${name}.manifest.json`);
      await writeFile(sourcePath, migrationSql);
      if (retainedAdoptionPath && retainedAdoptionSql) await writeFile(retainedAdoptionPath, retainedAdoptionSql);
      if (retainedAfterFrameworkPath && retainedAfterFrameworkSql) await writeFile(retainedAfterFrameworkPath, retainedAfterFrameworkSql);
      for (const [index, source] of supplementalScripts.entries()) {
        const emitted = retainedSupplemental[index];
        if (!emitted) throw new Error('Supplemental artifact identity is missing.');
        await writeFile(emitted.sourcePath, source.sql);
      }
      await writeFile(manifestPath, `${JSON.stringify({
        apiVersion: sourceSet.orderedSupplemental ? 'archimancy.migration/v1alpha6'
          : sourceSet.sourceHistory ? 'archimancy.migration/v1alpha5'
          : afterDigest ? 'archimancy.migration/v1alpha2' : 'archimancy.migration/v1alpha1', kind: 'GeneratedApplicationMigration', metadata: { name },
        spec: { digest: contentDigest, sqlDigest, databaseProviderId, distribution: 'provider',
          postgresMigration, postgresMigrationDigest,
          ...(retainedAdoptionPath && retainedAdoptionSqlDigest ? {
            retainedAdoption: { source: `./${name}.adopt.sql`, sqlDigest: retainedAdoptionSqlDigest },
          } : {}),
          ...(retainedAfterFrameworkPath && retainedAfterFrameworkSqlDigest ? {
            retainedAfterFramework: { source: `./${name}.after.sql`, sqlDigest: retainedAfterFrameworkSqlDigest },
          } : {}),
          ...(retainedSupplemental.length > 0 ? { retainedSupplemental: retainedSupplemental.map((source, index) => ({
            key: source.key, source: `./${name}.source-${index}.sql`, sqlDigest: source.sqlDigest,
          })) } : {}) },
      }, null, 2)}\n`);
      artifacts.push({ name, digest: contentDigest, sourcePath, sqlDigest, databaseProviderId, databaseConsumerNodeIds: ordered.map(model => model.id).sort(),
        manifestPath, postgresMigration, postgresMigrationDigest,
        ...(sourceSet.sourceHistory && sourceSet.sourceRoot ? { drizzleMigrationsPath: sourceSet.sourceRoot } : {}),
        ...(retainedAdoptionPath && retainedAdoptionSqlDigest ? { retainedAdoptionPath, retainedAdoptionSqlDigest } : {}),
        ...(retainedAfterFrameworkPath && retainedAfterFrameworkSqlDigest
          ? { retainedAfterFrameworkPath, retainedAfterFrameworkSqlDigest } : {}),
        ...(retainedSupplemental.length > 0 ? { retainedSupplemental } : {}), resources: [] });
      continue;
    }
    assertKubernetesDatabaseConnection(first.runtime, 'Kubernetes migration Job');
    const command = ['sh', '-c', 'attempt=0; until pg_isready -d "$DATABASE_URL" >/dev/null 2>&1; do attempt=$((attempt + 1)); if [ "$attempt" -ge 300 ]; then echo "database did not become ready within 600 seconds" >&2; exit 1; fi; sleep 2; done; exec psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f /migrations/migration.sql'] as const;
    // A Job template is immutable even when the migration SQL is unchanged.
    // Include its execution contract in the Kubernetes identity so compiler
    // fixes to the base image or command create a new, safely repeatable Job.
    // The SQL history continues to use contentDigest and therefore prevents
    // reapplying an already committed migration.
    const executionDigest = createHash('sha256')
      .update(contentDigest)
      .update('\0')
      .update(DEFAULT_MIGRATION_IMAGE)
      .update('\0')
      .update(JSON.stringify(command))
      .update('\0')
      // Hash execution SQL with a stable receipt name to avoid a circular
      // dependency on this content-addressed Job name. Compiler execution
      // repairs need a new immutable Job even when source-file history is equal.
      .update(psqlMigrationScript('migration-execution', `${options.graph.metadata.name}:${first.runtime.authorityName ?? first.runtime.database}`, sources, framework, frameworkDigest, afterSources))
      .update('\0')
      // The same idempotent SQL must still execute once for each physical
      // database authority. A connection/cluster migration therefore needs a
      // fresh immutable Job even when the application schema is unchanged.
      .update(JSON.stringify({
        connectionKind: first.runtime.connectionKind,
        providerNodeId: first.runtime.providerNodeId,
        database: first.runtime.database,
        clusterName: first.runtime.clusterName,
        secretName: first.runtime.secretName,
        secretKey: first.runtime.secretKey,
        secretNamespace: first.runtime.secretNamespace,
      }))
      .digest('hex');
    // Jobs are immutable. Content-address their Kubernetes identity so a new
    // committed migration or execution-contract fix produces a new Job instead
    // of an unsafe patch of a completed predecessor.
    const authorityName = first.runtime.authorityName ?? first.runtime.database;
    const name = kubernetesName(`${options.graph.metadata.name}-${authorityName}-migration-${executionDigest.slice(0, 12)}`);
    // Generated resources are injected after TypeKro has serialized the base
    // composition, so they must carry the portable `${schema.spec...}` string
    // rather than a live TypeKro proxy object.
    const namespace = applicationGraphStringValue(first.runtime.secretNamespace)
      ?? applicationGraphStringValue(options.graph.metadata.namespace);
    const migrationSql = psqlMigrationScript(name, `${options.graph.metadata.name}:${authorityName}`, sources, framework, frameworkDigest, afterSources);
    const sqlDigest = sha256(migrationSql);
    const sourcePath = join(options.outDir, `${name}.sql`);
    const manifestPath = join(options.outDir, `${name}.manifest.json`);
    await writeFile(sourcePath, migrationSql);
    const container = await emitGeneratedApplicationContainer({
      graphName: options.graph.metadata.name,
      workloadName: name,
      role: 'migration',
      artifactDir: join(options.outDir, name),
      sourcePath,
      destinationFileName: 'migration.sql',
      entrypoint: '/migrations/migration.sql',
      command,
      destinationDirectory: '/migrations',
      baseImage: DEFAULT_MIGRATION_IMAGE,
      sourceDigest: contentDigest,
    });
    const resources = migrationResources(name, namespace, contentDigest, container, first.runtime);
    await writeFile(manifestPath, `${JSON.stringify({ apiVersion: afterDigest ? 'archimancy.migration/v1alpha2' : 'archimancy.migration/v1alpha1', kind: 'GeneratedApplicationMigration', metadata: { name }, spec: { digest: contentDigest, sqlDigest, databaseProviderId, source: migration.path, applicationMigrations: sources.map(({ key, digest }) => ({ key, digest })), frameworkDigest,
      ...(afterDigest ? { afterFramework: { source: migration.afterFramework?.path, digest: afterDigest,
        sources: afterSources.map(({ key, digest }) => ({ key, digest })), frameworkPlacement: 'between-source-phases/v1' } } : {}),
      models: ordered.map((model) => model.name), distribution: 'ociImage', container, resources: resources.map((resource) => ({ apiVersion: resource.apiVersion, kind: resource.kind, metadata: resource.metadata })) } }, null, 2)}\n`);
    artifacts.push({ name, digest: contentDigest, sqlDigest, databaseProviderId, databaseConsumerNodeIds: ordered.map(model => model.id).sort(), sourcePath, manifestPath, container, resources });
  }
  for (const [providerId, consumers] of frameworkOnlyGroups) {
    const provider = options.graph.nodes.find(candidate => candidate.id === providerId);
    if (provider?.kind !== 'provider' || provider.interface !== 'TransactionalDatabase') continue;
    const resolved = resolveKubernetesProviderDatabaseSecret(options.graph, provider);
    if (!resolved) continue;
    const runtime: ApplicationDatabaseRuntimeConnection = {
      connectionKind: 'kubernetes-secret',
      providerNodeId: providerId,
      clusterName: resolved.clusterName,
      secretName: resolved.secretName,
      secretKey: resolved.secretKey,
      ...(resolved.secretNamespace ? { secretNamespace: resolved.secretNamespace } : {}),
    };
    const command = ['sh', '-c', 'attempt=0; until pg_isready -d "$DATABASE_URL" >/dev/null 2>&1; do attempt=$((attempt + 1)); if [ "$attempt" -ge 300 ]; then echo "database did not become ready within 600 seconds" >&2; exit 1; fi; sleep 2; done; exec psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f /migrations/migration.sql'] as const;
    const framework = frameworkMigrationSql([], []);
    const frameworkDigest = sha256(`framework\0${framework}`);
    const contentDigest = sha256(JSON.stringify({ application: [], framework: frameworkDigest }));
    const authorityName = resolved.database;
    const executionDigest = createHash('sha256')
      .update(contentDigest)
      .update('\0')
      .update(DEFAULT_MIGRATION_IMAGE)
      .update('\0')
      .update(JSON.stringify(command))
      .update('\0')
      .update(psqlMigrationScript('migration-execution', `${options.graph.metadata.name}:${authorityName}`, [], framework, frameworkDigest))
      .update('\0')
      .update(JSON.stringify({
        connectionKind: runtime.connectionKind,
        providerNodeId: runtime.providerNodeId,
        database: resolved.database,
        clusterName: runtime.clusterName,
        secretName: runtime.secretName,
        secretKey: runtime.secretKey,
        secretNamespace: runtime.secretNamespace,
      }))
      .digest('hex');
    const name = kubernetesName(`${options.graph.metadata.name}-${authorityName}-migration-${executionDigest.slice(0, 12)}`);
    const namespace = applicationGraphStringValue(runtime.secretNamespace)
      ?? applicationGraphStringValue(options.graph.metadata.namespace);
    const migrationSql = psqlMigrationScript(name, `${options.graph.metadata.name}:${authorityName}`, [], framework, frameworkDigest);
    const sqlDigest = sha256(migrationSql);
    const sourcePath = join(options.outDir, `${name}.sql`);
    const manifestPath = join(options.outDir, `${name}.manifest.json`);
    await writeFile(sourcePath, migrationSql);
    const container = await emitGeneratedApplicationContainer({
      graphName: options.graph.metadata.name,
      workloadName: name,
      role: 'migration',
      artifactDir: join(options.outDir, name),
      sourcePath,
      destinationFileName: 'migration.sql',
      entrypoint: '/migrations/migration.sql',
      command,
      destinationDirectory: '/migrations',
      baseImage: DEFAULT_MIGRATION_IMAGE,
      sourceDigest: contentDigest,
    });
    const resources = migrationResources(name, namespace, contentDigest, container, runtime);
    const databaseConsumerNodeIds = [...new Set(consumers)].sort();
    await writeFile(manifestPath, `${JSON.stringify({
      apiVersion: 'archimancy.migration/v1alpha1',
      kind: 'GeneratedApplicationMigration',
      metadata: { name },
      spec: {
        digest: contentDigest,
        sqlDigest,
        databaseProviderId: providerId,
        applicationMigrations: [],
        frameworkDigest,
        frameworkOnly: true,
        consumers: databaseConsumerNodeIds,
        distribution: 'ociImage',
        container,
        resources: resources.map(resource => ({ apiVersion: resource.apiVersion, kind: resource.kind, metadata: resource.metadata })),
      },
    }, null, 2)}\n`);
    artifacts.push({ name, digest: contentDigest, sqlDigest, databaseProviderId: providerId, databaseConsumerNodeIds, sourcePath, manifestPath, container, resources });
  }
  return artifacts;
}


function migrationResources(name: string, namespace: string | undefined, digest: string, container: GeneratedApplicationContainerArtifact, runtime: ApplicationDatabaseRuntimeConnection, recoveryAdmission?: NonNullable<ApplicationPostgresMigrationArtifact['nativeParticipant']>['admission']): readonly GeneratedApplicationMigrationResource[] {
  assertKubernetesDatabaseConnection(runtime, 'Kubernetes migration Job');
  const labels = { 'app.kubernetes.io/name': name, 'app.kubernetes.io/component': 'migration', 'app.kubernetes.io/managed-by': 'archimancy' };
  const metadata = { name, ...(namespace ? { namespace } : {}), labels, annotations: { 'archimancy.com/migration-digest': digest } };
  return [
    {
      apiVersion: 'batch/v1', kind: 'Job', metadata, spec: {
        // The content-addressed Job is part of a continuously reconciled
        // Application graph. Giving it a TTL would make Kubernetes delete the
        // completed Job and KRO recreate (and rerun) the migration forever.
        // A changed migration digest produces a new Job name; graph
        // reconciliation owns retirement of the superseded Job.
        backoffLimit: 6, activeDeadlineSeconds: 900,
        template: { metadata: { labels }, spec: {
          restartPolicy: 'OnFailure',
          automountServiceAccountToken: false,
          terminationGracePeriodSeconds: 30,
          ...(recoveryAdmission ? { securityContext: { fsGroup: 1000 }, volumes: [{ name: 'migration-authority', projected: {
            defaultMode: 0o440, sources: [
              { reference: recoveryAdmission.token, path: 'request.json' },
              { reference: recoveryAdmission.verification, path: 'verification.key' },
              { reference: recoveryAdmission.context, path: 'context.key' },
            ].map(({ reference, path }) => ({ secret: { name: reference.name, items: [{ key: reference.key, path }] } })),
          } }] } : {}),
          containers: [{
            name: 'migration',
            image: container.image,
            command: [...container.command],
            env: generatedContainerEnvironment(`Generated migration Job ${name}`, [
              ['its runtime', [secretKeyRefEnv('DATABASE_URL', runtime.secretName, runtime.secretKey), { name: 'PGCONNECT_TIMEOUT', value: '10' }]],
            ]),
            ...(recoveryAdmission ? { volumeMounts: [{ name: 'migration-authority', mountPath: '/migration-authority', readOnly: true }] } : {}),
            resources: { requests: { cpu: '100m', memory: '128Mi' }, limits: { cpu: '1', memory: '512Mi' } },
          }],
        } },
      },
    },
  ];
}

/** @internal Normal preparation then the ONE admitted owning native phase. */
async function emitManagedRecoveryMigration(options: {
  readonly graph: ApplicationGraph; readonly implementationPlan?: ApplicationImplementationPlan;
  readonly entrypoint: string; readonly outDir: string; readonly first: ApplicationModelNode;
  readonly ordered: readonly ApplicationModelNode[]; readonly sources: readonly ApplicationMigrationSource[];
  readonly afterSources: readonly ApplicationMigrationSource[]; readonly framework: string; readonly frameworkDigest: string;
}): Promise<GeneratedApplicationMigrationArtifact> {
  const runtime = options.first.runtime;
  const migration = options.first.native?.artifact.migrations;
  const recovery = migration?.recovery;
  if (!runtime || !migration || !recovery || !options.implementationPlan) throw new Error('Native migration recovery requires its selected implementation plan.');
  assertKubernetesDatabaseConnection(runtime, 'Native recovery migration Job');
  if (validateApplicationGraphStructure(options.graph).some(diagnostic => diagnostic.severity === 'error')) {
    throw new Error('Native migration recovery requires a valid canonical application graph.');
  }
  // Conversion/retirement SQL must never be smuggled into ordinary preparation.
  // This draft cannot admit retirement before complete fact/request recovery.
  if (migration.afterFramework || options.afterSources.length) throw new Error('NATIVE_MIGRATION_RETIREMENT_BARRIER_UNQUALIFIED');
  const mappingPath = isAbsolute(recovery.mapping.path) ? recovery.mapping.path : join(dirname(options.entrypoint), recovery.mapping.path);
  if (!mappingPath.endsWith('.json')) throw new Error('NATIVE_MIGRATION_MAPPING_INVALID');
  const info = await lstat(mappingPath);
  if (!info.isFile() || info.isSymbolicLink() || info.size > 262144) throw new Error('NATIVE_MIGRATION_MAPPING_INVALID');
  const mappingBytes = await readFile(mappingPath, 'utf8');
  if (sha256(mappingBytes) !== recovery.mapping.digest) throw new Error('NATIVE_MIGRATION_MAPPING_DIGEST_MISMATCH');
  let mapping: unknown;
  try { mapping = JSON.parse(mappingBytes); } catch { throw new Error('NATIVE_MIGRATION_MAPPING_INVALID'); }
  const record = (value: unknown): value is Record<string, unknown> => value !== null && typeof value === 'object' && !Array.isArray(value);
  if (!record(mapping) || mapping.schemaVersion !== 'archimancy.postgresMigrationMapping/v1alpha2'
    || Object.keys(mapping).some(key => !['schemaVersion', 'tables', 'participants'].includes(key))
    || canonicalJsonV1String(mapping) !== mappingBytes
    || !Array.isArray(mapping.tables) || mapping.tables.length < 1 || mapping.tables.length > 128
    || !Array.isArray(mapping.participants) || mapping.participants.length < 1 || mapping.participants.length > 128) {
    throw new Error('NATIVE_MIGRATION_MAPPING_INVALID');
  }
  const text = (value: unknown): string => {
    if (typeof value !== 'string' || !value.trim() || value.includes('\0')) throw new Error('NATIVE_MIGRATION_MAPPING_INVALID');
    return value;
  };
  const identifier = (value: unknown): string => {
    const result = text(value);
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/u.test(result) || result.startsWith('archimancy_')) throw new Error('NATIVE_MIGRATION_MAPPING_INVALID');
    return result;
  };
  const tables = mapping.tables.map(value => {
    if (!record(value) || Object.keys(value).some(key => !['schema', 'table', 'identityColumn', 'retirement'].includes(key))) throw new Error('NATIVE_MIGRATION_MAPPING_INVALID');
    const retirement = value.retirement;
    if (retirement !== undefined && (!record(retirement) || Object.keys(retirement).some(key => !['policy', 'ownerRole', 'schemaDigest'].includes(key))
      || retirement.policy !== 'source-table-after-snapshot-correspondence/v1'
      || typeof retirement.schemaDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(retirement.schemaDigest))) throw new Error('NATIVE_MIGRATION_TABLE_RETIREMENT_INVALID');
    return { schema: identifier(value.schema), table: identifier(value.table), identityColumn: identifier(value.identityColumn),
      ...(record(retirement) ? { retirement: { policy: 'source-table-after-snapshot-correspondence/v1' as const,
        ownerRole: text(retirement.ownerRole), schemaDigest: text(retirement.schemaDigest) } } : {}) };
  });
  const participants: NonNullable<ApplicationPostgresMigrationArtifact['nativeSnapshot']>['participants'] = mapping.participants.map(value => {
    if (!record(value) || Object.keys(value).some(key => !['key', 'operationId', 'audience', 'source', 'fact', 'retirement'].includes(key))
      || !record(value.source) || Object.keys(value.source).some(key => !['key', 'digest', 'schema', 'table', 'identityColumn', 'identity', 'rowDigestFormat', 'rowDigest'].includes(key))
      || value.source.rowDigestFormat !== 'postgres-jsonb-text/v1') throw new Error('NATIVE_MIGRATION_MAPPING_INVALID');
    const operationId = text(value.operationId);
    if (!recovery.operations.some(binding => binding.operationId === operationId
      && applicationOperationId({ domain: 'models', owner: binding.operation.model, operation: binding.operation.name }) === operationId)) {
      throw new Error('NATIVE_MIGRATION_OPERATION_BINDING_MISMATCH');
    }
    const source = { key: text(value.source.key), digest: text(value.source.digest), schema: identifier(value.source.schema),
      table: identifier(value.source.table), identityColumn: identifier(value.source.identityColumn), identity: text(value.source.identity),
      rowDigestFormat: 'postgres-jsonb-text/v1' as const, rowDigest: text(value.source.rowDigest) };
    if (!options.sources.some(prepared => prepared.key === source.key && prepared.digest === source.digest)
      || !/^sha256:[a-f0-9]{64}$/u.test(source.rowDigest)
      || !tables.some(table => table.schema === source.schema && table.table === source.table && table.identityColumn === source.identityColumn)) {
      throw new Error('NATIVE_MIGRATION_MAPPING_INVALID');
    }
    const fact = value.fact;
    if (fact !== undefined && (!record(fact) || Object.keys(fact).some(key => !['eventId', 'idColumn', 'recordedAtColumn', 'bodyColumn', 'bodyFormat', 'publicationDisposition'].includes(key))
      || fact.publicationDisposition !== 'withheld/v1' || (fact.bodyFormat !== 'text/v1' && fact.bodyFormat !== 'postgres-jsonb-text/v1'))) {
      throw new Error('NATIVE_MIGRATION_FACT_MAPPING_INVALID');
    }
    const mappedFact: ApplicationPostgresMigrationPhase['fact'] = record(fact) ? {
      eventId: text(fact.eventId), idColumn: identifier(fact.idColumn), recordedAtColumn: identifier(fact.recordedAtColumn), bodyColumn: identifier(fact.bodyColumn),
      bodyFormat: fact.bodyFormat === 'text/v1' ? 'text/v1' : 'postgres-jsonb-text/v1', publicationDisposition: 'withheld/v1',
    } : undefined;
    const retirement = value.retirement;
    if (retirement !== undefined && (!record(retirement) || Object.keys(retirement).some(key => key !== 'policy')
      || retirement.policy !== 'source-row-after-correspondence/v1')) throw new Error('NATIVE_MIGRATION_RETIREMENT_MAPPING_INVALID');
    return { key: text(value.key), operationId, audience: text(value.audience), source,
      ...(mappedFact ? { fact: mappedFact } : {}), ...(retirement ? { retirement: { policy: 'source-row-after-correspondence/v1' as const } } : {}) };
  });
  if (new Set(tables.map(value => canonicalJsonV1String([value.schema, value.table]))).size !== tables.length
    || new Set(participants.map(value => value.key)).size !== participants.length
    || new Set(participants.map(value => canonicalJsonV1String([value.source.schema, value.source.table, value.source.identity]))).size !== participants.length
    || new Set(participants.map(value => value.operationId)).size !== recovery.operations.length) throw new Error('NATIVE_MIGRATION_MAPPING_INVALID');
  const authorityName = runtime.authorityName ?? runtime.database;
  const nativeTables = applicationMigrationNativeTables(options.graph, options.first.database.nodeId, authorityName);
  if (tables.some(table => table.retirement && (table.schema.startsWith('pg_') || table.schema === 'information_schema' || table.table.startsWith('pg_')
    || nativeTables.some(native => native.schema === table.schema && native.table === table.table)
    || participants.some(participant => participant.source.schema === table.schema && participant.source.table === table.table && !participant.retirement)))) {
    throw new Error('NATIVE_MIGRATION_TABLE_RETIREMENT_INVALID');
  }
  const connections = applicationImplementationRuntimeConnections(options.graph, options.implementationPlan);
  const selected = connections.find(connection => connection.consumerNodeId === options.first.id);
  if (!selected || options.ordered.some(model => {
    const connection = connections.find(connection => connection.consumerNodeId === model.id);
    return !connection || connection.implementationId !== selected.implementationId || connection.configurationDigest !== selected.configurationDigest || connection.runtimeAdapter !== selected.runtimeAdapter;
  })) throw new Error('Native migration recovery has conflicting selected database implementations.');
  const namespace = applicationGraphStringValue(runtime.secretNamespace) ?? applicationGraphStringValue(options.graph.metadata.namespace);
  if (!namespace) throw new Error('Native migration recovery requires the selected private Secret namespace.');
  const admission = recovery.admission;
  const databaseAuthority = { providerNodeId: options.first.database.nodeId, authorityName, implementationId: selected.implementationId,
    configurationDigest: selected.configurationDigest, runtimeAdapter: selected.runtimeAdapter };
  const participantIdentity = { key: recovery.key, mappingDigest: recovery.mapping.digest, tables, nativeTables, participants, admission };
  const contentDigest = sha256(JSON.stringify({ application: options.sources.map(({ key, digest }) => ({ key, digest })),
    framework: options.frameworkDigest, databaseAuthority, recovery: participantIdentity }));
  if (migration.digest !== undefined && migration.digest !== contentDigest) throw new Error('Native migration recovery content digest mismatch.');
  const receiptName = `native-preparation-${contentDigest.slice(7, 31)}`;
  const artifactDir = join(options.outDir, receiptName);
  await mkdir(artifactDir, { recursive: true });
  const sourcePath = join(artifactDir, 'preparation.sql');
  const preparation = psqlMigrationScript(receiptName, `${options.graph.metadata.name}:${authorityName}`, options.sources, options.framework, options.frameworkDigest);
  const sqlDigest = sha256(preparation);
  await writeFile(sourcePath, preparation);
  const { sourcePath: participantSource } = await emitGeneratedApplicationMigrationParticipant({ graph: options.graph,
    database: { ...runtime, name: authorityName }, operationBindings: recovery.operations, outDir: artifactDir, workload: true,
    coverage: { schemaVersion: 'archimancy.postgresMigrationCoverage/v1alpha1', key: recovery.key, tables, nativeTables,
      participants: participants.map(participant => {
        const binding = recovery.operations.find(binding => binding.operationId === participant.operationId);
        if (!binding) throw new Error('NATIVE_MIGRATION_OPERATION_BINDING_MISMATCH');
        return { ...participant, operationId: applicationOperationId({ domain: 'models', owner: binding.operation.model, operation: binding.operation.name }),
      schemaVersion: 'archimancy.postgresMigrationPhase/v1alpha1', application: options.graph.metadata.name,
      lockScope: `${options.graph.metadata.name}:${authorityName}`, providerNodeId: options.first.database.nodeId, authorityName,
      artifactDigest: contentDigest, frameworkDigest: options.frameworkDigest,
      preparationSources: options.sources.map(({ key, digest }) => ({ key, digest })),
      mappingDigest: recovery.mapping.digest }; }) } });
  const modulePath = join(artifactDir, 'participant.mjs');
  const buildResult = await buildGeneratedNodeBundle({
    entryPoint: participantSource,
    outfile: modulePath,
    lineLimit: 160,
    includeEsmGlobals: false,
    sourcemap: false,
    plugins: [nativeRuntimePackagePlugin('kubernetes', participantSource, true), archimancyWorkspaceSourcePlugin()],
  });
  const command = ['sh', '-c', 'attempt=0; until pg_isready -d "$DATABASE_URL" >/dev/null 2>&1; do attempt=$((attempt + 1)); if [ "$attempt" -ge 300 ]; then echo "database did not become ready within 600 seconds" >&2; exit 1; fi; sleep 2; done; psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f /migrations/preparation.sql || exit $?; exec node /migrations/participant.mjs'];
  const manifestPath = join(artifactDir, 'migration.manifest.json');
  let name = '';
  let postgresMigration: ApplicationPostgresMigrationArtifact | undefined;
  const finalized = await finalizeGeneratedWorkerArtifact({
    graphName: options.graph.metadata.name,
    workloadName: receiptName,
    role: 'migration',
    artifactDir,
    sourcePath: modulePath,
    entrypoint: '/migrations/participant.mjs',
    command,
    destinationDirectory: '/migrations',
    baseImage: DEFAULT_MIGRATION_IMAGE,
    metafile: buildResult.metafile,
    sourceDigest: contentDigest,
    migrationRuntime: { nodeImage: MIGRATION_NODE_IMAGE, sqlSourcePath: sourcePath, sqlDigest },
    collectFrameworkCredentials: false,
    manifestPath,
    buildResources: ({ container, digest: moduleDigest }) => {
      name = kubernetesName(`${options.graph.metadata.name}-${authorityName}-recovery-${container.sourceDigest.slice(7, 19)}`);
      postgresMigration = {
        schemaVersion: 'archimancy.postgresMigration/v1alpha4', application: options.graph.metadata.name,
        databaseAuthority,
        databaseConsumerNodeIds: options.ordered.map(model => model.id).sort(), contentDigest, frameworkDigest: options.frameworkDigest, sqlDigest,
        sources: options.sources.map(({ key, digest }) => ({ key, digest })), history: { lockScope: `${options.graph.metadata.name}:${authorityName}`, receiptName },
        execution: { format: 'psql-and-native-snapshot/v1', onErrorStop: true, transactionPolicy: 'drizzle-statement-breakpoints/v1',
          frameworkPlacement: 'before-native-recovery/v1', retirementPolicy: 'per-participant-after-correspondence/v1' },
        nativeSnapshot: { ...participantIdentity, moduleDigest, admission, container: { image: container.image, sourceDigest: container.sourceDigest,
          contextPath: container.contextPath, dockerfilePath: container.dockerfilePath, baseImage: container.baseImage, nodeImage: MIGRATION_NODE_IMAGE,
          entrypoint: container.entrypoint, command: container.command } },
      };
      return migrationResources(name, namespace, contentDigest, container, runtime, admission);
    },
    buildManifest: ({ container, resources }) => {
      if (!postgresMigration) throw new Error('NATIVE_MIGRATION_ARTIFACT_UNINITIALIZED');
      const postgresMigrationDigest = digestApplicationPostgresMigrationArtifact(postgresMigration);
      return { apiVersion: 'archimancy.migration/v1alpha4', kind: 'GeneratedApplicationMigration', metadata: { name },
        spec: { digest: contentDigest, sqlDigest, distribution: 'ociImage', postgresMigration, postgresMigrationDigest, container,
          retirement: 'per-participant-after-correspondence/v1', resources: resources.map(resource => ({ apiVersion: resource.apiVersion, kind: resource.kind, metadata: resource.metadata })) } };
    },
  });
  if (!postgresMigration) throw new Error('NATIVE_MIGRATION_ARTIFACT_UNINITIALIZED');
  const postgresMigrationDigest = digestApplicationPostgresMigrationArtifact(postgresMigration);
  return { name, digest: contentDigest, sourcePath, sqlDigest, databaseProviderId: options.first.database.nodeId,
    databaseConsumerNodeIds: options.ordered.map(model => model.id).sort(),
    manifestPath, container: finalized.container, postgresMigration, postgresMigrationDigest, resources: finalized.resources };
}

function kubernetesName(value: string): string {
  return normalizeKubernetesName(value, { allowDots: true, trimTrailingHyphens: false, fallback: 'migration' });
}
