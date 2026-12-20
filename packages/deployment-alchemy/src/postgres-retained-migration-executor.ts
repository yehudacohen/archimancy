import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  assertApplicationPostgresRetainedMigrationSourceCurrent,
  verifyApplicationPostgresRetainedMigrationSource,
} from '@archimancy/compiler/postgres-retained-migration-source';
import {
  type ApplicationArtifactDeploymentNode,
  type ApplicationPostgresRetainedMigrationObservation,
  planApplicationPostgresRetainedMigration,
  digestApplicationDeploymentValue,
} from '@archimancy/deployment-contract';
import {
  type ApplicationExternalControllerProviderOptions,
  type ApplicationKubernetesSelectedSecretConnectionObservation,
  createApplicationKubernetesSelectedSecretConnection,
} from '@archimancy/deployment-provider-kubernetes';
import { readMigrationFiles } from 'drizzle-orm/migrator';
import postgres from 'postgres';
import { applyApplicationDrizzlePendingMigrations } from './postgres-drizzle-pending-migrations.js';
import { postgresPrivilegedSetupVersionTable } from '@archimancy/operations/postgres-privileged-setup';
import {
  type ApplicationAlchemyLease,
  type ApplicationAlchemyLeaseIdentity,
  assertApplicationAlchemyLeaseIssued,
} from './lease.js';
import {
  type ApplicationPostgresMigrationPsqlAction,
  type ApplicationPostgresServerAuthority,
  applicationPostgresServerVerification,
  canonicalApplicationPostgresConnection,
  executeApplicationPostgresRetainedMigrationPsql,
  executeApplicationLocalPostgresMigrationPsql,
  postgresHostname,
} from './postgres-retained-migration-psql.js';
import type { ApplicationAlchemyBorrowedOperationalLease } from './operational-lease.js';
import type { ApplicationLocalPostgresResourceInput } from './local-postgres-resources.js';
import { type ApplicationLocalPostgresRetainedIdentity,
  observeApplicationLocalPostgresDockerReconciliationAuthorities } from './local-postgres-docker-authority.js';
import { observeApplicationLocalPostgresRestrictedRuntime } from './local-postgres-connection.js';
import { dirname } from 'node:path';
import { assertApplicationLocalPostgresBorrowedFreshAuthority,
  type ApplicationLocalPostgresFreshAuthorityExpectation } from './local-postgres-fresh-authority.js';
import { applicationEksProductPostgresConnection, applicationKubernetesInClusterPostgresConnection, type ApplicationEksProductPostgresService } from './eks-product-postgres-connection.js';
import { assertLocalAdditivePostgresMigrationAdmitted, type LocalAdditivePostgresMigration } from './local-completed-migration-continuation.js';

export interface ApplicationPostgresRetainedMigrationDeploymentResult {
  readonly artifactId: string;
  readonly executed: 'none' | 'apply-drizzle-pending' | 'apply-source-supplemental' | 'record-exact-adoption' | 'apply-archimancy-framework' | 'apply-after-framework';
  readonly ready: boolean;
}

interface ApplicationPostgresRetainedMigrationDatabaseSession {
  readonly observe: (lockScope: string) => Promise<ApplicationPostgresRetainedMigrationObservation>;
  readonly applyDrizzlePending: (migrationsPath: string) => Promise<void>;
  /** Whether any application table already holds a row (migration ledgers excluded). */
  readonly retainedRowsPresent?: () => Promise<boolean>;
  readonly close: () => Promise<void>;
}

export interface ApplicationPostgresRetainedMigrationRuntimeForTest {
  readonly readSelectedConnection: () => Promise<ApplicationKubernetesSelectedSecretConnectionObservation>;
  readonly assertConnectionBindingCurrent: () => Promise<void>;
  readonly openDatabase: (connection: string) => Promise<ApplicationPostgresRetainedMigrationDatabaseSession>;
  readonly executePsql: (sql: string, connection: string, action: ApplicationPostgresMigrationPsqlAction) => Promise<void>;
}

interface MigrationConnectionSnapshot {
  readonly kind: 'kubernetes-secret' | 'native-postgres';
  readonly identity: string;
  readonly connection: string;
  readonly connectionDigest: string;
}
interface MigrationEngineRuntime {
  readConnection(): Promise<MigrationConnectionSnapshot>;
  assertConnectionBindingCurrent(): Promise<void>;
  openDatabase(connection: string): Promise<ApplicationPostgresRetainedMigrationDatabaseSession>;
  executePsql(sql: string, connection: string, action: ApplicationPostgresMigrationPsqlAction): Promise<void>;
}
type MigrationArtifact = Pick<ApplicationArtifactDeploymentNode, 'id' | 'spec'>;
const issuedRuntimes = new WeakMap<ApplicationPostgresRetainedMigrationRuntimeForTest, MigrationEngineRuntime>();

/**
 * @internal Native adapter for the existing convergence engine. The enclosing
 * source-owned application executor admits artifact membership and lends its
 * SAME operational claim. This adapter accepts no URL, Secret surrogate, raw
 * SQL, effect callback, or replacement verifier. It is not a package entrypoint.
 */
export async function reconcileApplicationLocalPostgresMigrationDeployment(input: {
  readonly artifact: MigrationArtifact;
  readonly resource: ApplicationLocalPostgresResourceInput;
  readonly retained: ApplicationLocalPostgresRetainedIdentity;
  readonly lease: ApplicationAlchemyBorrowedOperationalLease;
  /** Exact enclosing selected root; v6 requires its persisted fresh frontier. */
  readonly freshAuthority?: ApplicationLocalPostgresFreshAuthorityExpectation;
  /** A retained reopen: the database's own ledger decides what the reopening revision still applies (an appended
   * journal suffix) or refuses (a changed applied prefix), the same as a deploy of a new revision. */
  readonly reopened?: true;
  /** Issued only by the still-serving application's migration owner. */
  readonly additive?: LocalAdditivePostgresMigration;
  /** The owner stopped every consumer of this binding; required by a fenced suffix. */
  readonly consumersFenced?: true;
}): Promise<ApplicationPostgresRetainedMigrationDeploymentResult> {
  const artifact = deepFreeze(structuredClone(input.artifact));
  const resource = deepFreeze(structuredClone(input.resource));
  const retained = deepFreeze(structuredClone(input.retained));
  const migration = artifact.spec.postgresMigration;
  let lease = input.lease;
  const freshAuthority = input.freshAuthority && deepFreeze(structuredClone(input.freshAuthority));
  const additive = input.additive;
  if ((migration?.schemaVersion !== 'archimancy.postgresMigration/v1alpha5'
      && migration?.schemaVersion !== 'archimancy.postgresMigration/v1alpha6')
    || migration.databaseAuthority.implementationId !== resource.implementationId
    || retained.implementationId !== resource.implementationId
    || migration.application !== lease.identity.application
    || (artifact.spec.credentialProjections?.length ?? 0) !== 0) {
    throw new Error('POSTGRES_NATIVE_MIGRATION_AUTHORITY_INVALID');
  }
  if (additive) {
    assertLocalAdditivePostgresMigrationAdmitted(additive);
    if (input.reopened || additive.candidate.artifactDigest !== artifact.spec.postgresMigrationDigest
      || digestApplicationDeploymentValue(migration) !== additive.candidate.artifactDigest
      || (additive.fenced !== undefined && input.consumersFenced !== true)) {
      throw new Error('LOCAL_RUNTIME_MIGRATION_ADDITIVE_ADMISSION_REQUIRED');
    }
  }
  const assertFresh = async () => {
    if (additive) {
      await lease.assertCurrent();
      const row = await lease.readRecord('local-native-operation/v1alpha1');
      const state = row?.value;
      const execution = state && typeof state === 'object' ? Reflect.get(state, 'applicationExecution') : undefined;
      if (typeof execution !== 'object' || !execution || Reflect.get(execution, 'epoch') !== lease.epoch
        || Reflect.get(execution, 'state') !== 'updating') {
        throw new Error('LOCAL_RUNTIME_MIGRATION_ADDITIVE_ADMISSION_REQUIRED');
      }
      return;
    }
    if (input.reopened) {
      await lease.assertCurrent();
      const row = await lease.readRecord('local-native-operation/v1alpha1');
      const state = row?.value;
      if (!state || typeof state !== 'object' || Reflect.get(state, 'epoch') !== lease.epoch
        || Reflect.get(Reflect.get(state, 'migration') ?? {}, 'state') !== 'retained-reopened'
        || Reflect.get(Reflect.get(state, 'applicationExecution') ?? {}, 'state') !== 'starting') {
        throw new Error('POSTGRES_NATIVE_MIGRATION_REOPEN_AUTHORITY_REQUIRED');
      }
      return;
    }
    if (migration.schemaVersion !== 'archimancy.postgresMigration/v1alpha6') return;
    const expected = freshAuthority;
    if (!expected || !expected.implementationIds.includes(resource.implementationId)) {
      throw new Error('POSTGRES_NATIVE_MIGRATION_FRESH_AUTHORITY_REQUIRED');
    }
    lease = await assertApplicationLocalPostgresBorrowedFreshAuthority(lease, expected);
  };
  // Verify before source reads or any physical/database operation, and again
  // at every connection frontier used by the existing convergence engine.
  await assertFresh();
  // The runtime role the last connection read was admitted as.
  let runtimeRole: string | undefined;
  const readConnection = async (): Promise<MigrationConnectionSnapshot> => {
    await lease.assertCurrent();
    await assertFresh();
    const physical = await observeApplicationLocalPostgresDockerReconciliationAuthorities([resource], [retained]);
    if (physical.some(value => value.stopped)) throw new Error('LOCAL_POSTGRES_OWNED_CONTAINER_STOPPED');
    await lease.assertCurrent();
    const binding = await observeApplicationLocalPostgresRestrictedRuntime({
      artifactDirectory: dirname(resource.credentialFile), hostname: '127.0.0.1', port: resource.port,
    });
    await lease.assertCurrent();
    runtimeRole = binding.role;
    const connection = canonicalApplicationPostgresConnection(binding.environmentValue());
    return Object.freeze({ kind: 'native-postgres', identity: digestApplicationDeploymentValue({ resource, retained }),
      connection, connectionDigest: createHash('sha256').update(connection).digest('hex') });
  };
  const runtime: MigrationEngineRuntime = Object.freeze({
    readConnection,
    async assertConnectionBindingCurrent() { await readConnection(); },
    openDatabase: openDatabaseSession,
    async executePsql(sql: string, connection: string, action: ApplicationPostgresMigrationPsqlAction) {
      const current = await readConnection();
      if (current.connection !== connection || !runtimeRole) throw new Error('POSTGRES_RETAINED_MIGRATION_CONNECTION_CHANGED');
      await executeApplicationLocalPostgresMigrationPsql(sql, resource.context, retained.containerId, runtimeRole, action);
      await lease.assertCurrent();
    },
  });
  if (additive) return advanceLocalAdditiveMigration(artifact.id, additive, runtime);
  return convergeMigration(artifact, () => lease.assertCurrent(), runtime, true);
}

async function advanceLocalAdditiveMigration(artifactId: string, proof: LocalAdditivePostgresMigration,
  runtime: MigrationEngineRuntime): Promise<ApplicationPostgresRetainedMigrationDeploymentResult> {
  const { prior, candidate } = proof;
  const before = prior.artifact.sourceHistory, after = candidate.artifact.sourceHistory;
  if (!before || !after) throw new Error('LOCAL_RUNTIME_MIGRATION_ADDITIVE_ADMISSION_REQUIRED');
  const lockScope = prior.artifact.history.lockScope;
  const connection = await runtime.readConnection();
  const reprove = async () => {
    await Promise.all([
      assertApplicationPostgresRetainedMigrationSourceCurrent(prior),
      assertApplicationPostgresRetainedMigrationSourceCurrent(candidate),
    ]);
    if (!sameConnection(connection, await runtime.readConnection())) throw new Error('POSTGRES_RETAINED_MIGRATION_CONNECTION_CHANGED');
  };
  return withDrizzleSnapshot(candidate, async path => {
    const pending = readMigrationFiles({ migrationsFolder: path }).slice(before.entries.length);
    const newHistory = after.entries.slice(before.entries.length);
    if (pending.length !== newHistory.length || pending.some((entry, index) =>
      entry.hash !== newHistory[index]?.hash || entry.folderMillis !== newHistory[index]?.createdAt)) {
      throw new Error('POSTGRES_RETAINED_MIGRATION_SOURCE_DRIFT');
    }
    const sql = postgres(applicationPostgresRetainedMigrationClientArgumentsForTest(connection.connection).options);
    return withMigrationCleanup(async () => {
      await reprove();
      try {
        await sql.begin(async tx => {
          await tx`SET LOCAL lock_timeout = '2s'`;
          await tx`SET LOCAL statement_timeout = '15s'`;
          await tx`SET LOCAL search_path = public, pg_catalog`;
          await tx`SELECT pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(${`archimancy:migration:${lockScope}`}, 0))`;
          if (planApplicationPostgresRetainedMigration(prior.artifact, await observe(tx, lockScope)).status !== 'ready') {
            throw new Error('LOCAL_RUNTIME_MIGRATION_PREVIOUS_LEDGER_CHANGED');
          }
          for (const [index, entry] of pending.entries()) {
            const source = newHistory[index];
            if (!source) throw new Error('POSTGRES_RETAINED_MIGRATION_SOURCE_DRIFT');
            for (const statement of entry.sql) {
              if (statement.trim()) await tx.unsafe(statement);
            }
            await tx`INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES (${entry.hash}, ${entry.folderMillis})`;
            await tx`INSERT INTO public.archimancy_migration_adoption_sources
              (lock_scope, source_index, source_key, source_digest, source_hash, source_created_at)
              VALUES (${lockScope}, ${before.entries.length + index}, ${source.key}, ${source.digest}, ${source.hash}, ${source.createdAt})`;
          }
          const updated = await tx`UPDATE public.archimancy_migration_adoptions
            SET descriptor_digest = ${after.descriptorDigest}, journal_digest = ${after.journalDigest},
              source_count = ${after.entries.length}, name = ${candidate.artifact.history.receiptName}
            WHERE lock_scope = ${lockScope} AND descriptor_digest = ${before.descriptorDigest}
              AND journal_digest = ${before.journalDigest} AND source_count = ${before.entries.length}
              AND protocol = ${before.protocol} AND owner = ${before.owner}
            RETURNING lock_scope`;
          if (updated.length !== 1
            || planApplicationPostgresRetainedMigration(candidate.artifact, await observe(tx, lockScope)).status !== 'ready') {
            throw new Error('LOCAL_RUNTIME_MIGRATION_ADDITIVE_LEDGER_UNVERIFIED');
          }
          await reprove();
        });
      } catch (cause) {
        // Only fixed diagnostics or a SQLSTATE leave this private SQL boundary.
        const code = cause instanceof Error ? Object.getOwnPropertyDescriptor(cause, 'code')?.value : undefined;
        throw Object.assign(new Error('LOCAL_RUNTIME_MIGRATION_ADDITIVE_APPLY_FAILED'),
          typeof code === 'string' && /^[0-9A-Z]{5}$/u.test(code) ? { sqlState: code } : {});
      }
      await reprove();
      return Object.freeze({ artifactId, executed: 'apply-drizzle-pending' as const, ready: true });
    }, () => sql.end({ timeout: 2 }));
  });
}

/**
 * Internal selected-provider executor. Credential values, PostgreSQL handles,
 * observations, and effect functions are closure-owned and never accepted
 * from the deployment caller or persisted in Alchemy state.
 */
export async function reconcileApplicationPostgresRetainedMigrationDeployment(input: {
  readonly artifact: ApplicationArtifactDeploymentNode;
  readonly kubeConfig: NonNullable<ApplicationExternalControllerProviderOptions['kubeConfig']>;
  readonly lease: ApplicationAlchemyLease<ApplicationAlchemyLeaseIdentity>;
  readonly privateService?: ApplicationEksProductPostgresService;
}): Promise<ApplicationPostgresRetainedMigrationDeploymentResult> {
  const artifact = deepFreeze(structuredClone(input.artifact));
  const kubeConfig = input.kubeConfig;
  const lease = input.lease;
  const projection = selectedConnectionProjection(artifact);
  const connection = createApplicationKubernetesSelectedSecretConnection({
    kubeConfig,
    ...projection,
  });
  const transport = input.privateService
    ? applicationEksProductPostgresConnection(kubeConfig, input.privateService)
    : applicationKubernetesInClusterPostgresConnection(kubeConfig, projection.namespace);
  const connect = (value: string) => transport.connect(value);
  // The shared server's declared TLS authority; a direct connection keeps its own URI contract.
  const serverAuthority = async () => transport.serverAuthority();
  const runtime = issueRuntime({
    readSelectedConnection: () => connection.read(),
    assertConnectionBindingCurrent: () => connection.assertCurrent(),
    openDatabase: async value => openDatabaseSession(await connect(value), await serverAuthority()),
    executePsql: async (sql, value, action) =>
      executeApplicationPostgresRetainedMigrationPsql(sql, await connect(value), action, await serverAuthority()),
  });
  try {
    return await reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest({ artifact, lease, runtime, complete: true });
  } finally {
    await transport?.close();
  }
}

/**
 * A session on the database a retained migration artifact converges, through
 * the same selected connection, private transport and TLS authority as its
 * migration. The caller closes it; the credential value never leaves here.
 */
export async function openApplicationPostgresRetainedMigrationDatabase(input: {
  readonly artifact: ApplicationArtifactDeploymentNode;
  readonly kubeConfig: NonNullable<ApplicationExternalControllerProviderOptions['kubeConfig']>;
  readonly privateService?: ApplicationEksProductPostgresService;
  /** Concurrent connections; a transaction and a read beside it need two. */
  readonly connections: number;
}): Promise<{ readonly sql: postgres.Sql; close(): Promise<void> }> {
  const projection = selectedConnectionProjection(input.artifact);
  const connection = createApplicationKubernetesSelectedSecretConnection({
    kubeConfig: input.kubeConfig,
    ...projection,
  });
  const transport = input.privateService
    ? applicationEksProductPostgresConnection(input.kubeConfig, input.privateService)
    : applicationKubernetesInClusterPostgresConnection(input.kubeConfig, projection.namespace);
  try {
    const value = canonicalApplicationPostgresConnection((await connection.read()).value);
    const client = applicationPostgresRetainedMigrationClientArgumentsForTest(
      await transport.connect(value),
      await transport.serverAuthority(),
    );
    const sql = postgres({ ...client.options, max: input.connections });
    return Object.freeze({
      sql,
      close: async () => {
        try { await sql.end({ timeout: 2 }); } finally { await transport?.close(); }
      },
    });
  } catch (error) {
    await transport?.close();
    throw error;
  }
}

/** @internal Issues an opaque runtime only for focused production-path regressions. */
export function issueApplicationPostgresRetainedMigrationRuntimeForTest(
  dependencies: ApplicationPostgresRetainedMigrationRuntimeForTest,
): ApplicationPostgresRetainedMigrationRuntimeForTest {
  return issueRuntime(dependencies);
}

/** @internal Exercises the same selected executor used by the Alchemy backend. */
export async function reconcileApplicationPostgresRetainedMigrationWithRuntimeForTest(input: {
  readonly artifact: ApplicationArtifactDeploymentNode;
  readonly lease: ApplicationAlchemyLease<ApplicationAlchemyLeaseIdentity>;
  readonly runtime: ApplicationPostgresRetainedMigrationRuntimeForTest;
  /** Production Alchemy path converges all durably advancing phases in one lease. */
  readonly complete?: boolean;
}): Promise<ApplicationPostgresRetainedMigrationDeploymentResult> {
  const artifact = deepFreeze(structuredClone(input.artifact));
  const lease = input.lease;
  const runtime = input.runtime;
  const engine = issuedRuntimes.get(runtime);
  if (!engine) {
    throw new Error('POSTGRES_RETAINED_MIGRATION_RUNTIME_INVALID');
  }
  assertApplicationAlchemyLeaseIssued(lease);
  selectedConnectionProjection(artifact);
  if (!lease.assertCurrent) throw new Error('POSTGRES_RETAINED_MIGRATION_CURRENT_LEASE_REQUIRED');
  // An ordered supplemental migration converges here only on a fresh
  // database; retained data stays refused until its own qualification.
  const freshRequired = input.complete === true
    && artifact.spec.postgresMigration?.schemaVersion === 'archimancy.postgresMigration/v1alpha6';
  return convergeMigration(artifact, lease.assertCurrent.bind(lease), engine, input.complete === true, freshRequired);
}

async function convergeMigration(
  artifact: MigrationArtifact,
  assertLeaseCurrent: () => Promise<void>,
  runtime: MigrationEngineRuntime,
  complete: boolean,
  freshRequired = false,
): Promise<ApplicationPostgresRetainedMigrationDeploymentResult> {
  const connectionAuthority: { captured?: MigrationConnectionSnapshot } = {};
  if (complete) {
    // Successful phases reobserve source/connection/ledger under the same
    // lease; a thrown/unknown effect stops immediately, without retry.
    const phases = (artifact.spec.postgresMigration?.sourceHistory?.entries.length ?? 0)
      + (artifact.spec.postgresMigration?.sources.length ?? 0) * 2 + 4;
    for (let index = 0; index < phases; index++) {
      const result = await reconcileMigrationPhase(artifact, assertLeaseCurrent, runtime, connectionAuthority,
        freshRequired && index === 0);
      if (result.ready) return result;
    }
    throw new Error(`POSTGRES_RETAINED_MIGRATION_PHASE_LIMIT:${artifact.id}`);
  }
  return reconcileMigrationPhase(artifact, assertLeaseCurrent, runtime, connectionAuthority);
}

async function reconcileMigrationPhase(
  artifact: MigrationArtifact,
  assertLeaseCurrent: () => Promise<void>,
  runtime: MigrationEngineRuntime,
  connectionAuthority: { captured?: MigrationConnectionSnapshot },
  freshRequired = false,
): Promise<ApplicationPostgresRetainedMigrationDeploymentResult> {
  const descriptor = artifact.spec.sourceDescriptor;
  const migration = artifact.spec.postgresMigration;
  if (descriptor.format !== 'drizzlePostgresV7' || !migration
    || (migration.schemaVersion !== 'archimancy.postgresMigration/v1alpha5'
      && migration.schemaVersion !== 'archimancy.postgresMigration/v1alpha6')) {
    throw new Error(`POSTGRES_RETAINED_MIGRATION_ARTIFACT_UNSUPPORTED:${artifact.id}`);
  }
  const paths = {
    migrationsPath: requiredString(descriptor.migrationsPath, 'migrationsPath'),
    adoptionSqlPath: requiredString(descriptor.adoptionSqlPath, 'adoptionSqlPath'),
    frameworkSqlPath: requiredString(descriptor.frameworkSqlPath, 'frameworkSqlPath'),
    ...(typeof descriptor.afterFrameworkSqlPath === 'string' && descriptor.afterFrameworkSqlPath.trim()
      ? { afterFrameworkSqlPath: descriptor.afterFrameworkSqlPath } : {}),
    ...(migration.schemaVersion === 'archimancy.postgresMigration/v1alpha6'
      ? { supplementalSqlPaths: supplementalPaths(descriptor.supplementalSqlPaths) } : {}),
  };
  const source = await verifyApplicationPostgresRetainedMigrationSource({
    artifact: migration,
    artifactDigest: requiredString(artifact.spec.postgresMigrationDigest, 'postgresMigrationDigest'),
    ...paths,
  });
  await assertLeaseCurrent();
  const captured = await runtime.readConnection();
  if (connectionAuthority.captured && !sameConnection(connectionAuthority.captured, captured)) {
    throw new Error('POSTGRES_RETAINED_MIGRATION_CONNECTION_CHANGED');
  }
  connectionAuthority.captured ??= captured;
  const database = await runtime.openDatabase(captured.connection);
  const current = async () => {
    await assertLeaseCurrent();
    await assertApplicationPostgresRetainedMigrationSourceCurrent(source);
    await runtime.assertConnectionBindingCurrent();
    const observed = await runtime.readConnection();
    if (!sameConnection(observed, captured)) {
      throw new Error('POSTGRES_RETAINED_MIGRATION_CONNECTION_CHANGED');
    }
    await assertApplicationPostgresRetainedMigrationSourceCurrent(source);
    await assertLeaseCurrent();
  };
  return withMigrationCleanup(async () => {
    await current();
    const observed = await database.observe(migration.history.lockScope);
    const before = planApplicationPostgresRetainedMigration(migration, observed);
    if (before.status === 'ready') {
      await current();
      return Object.freeze({ artifactId: artifact.id, executed: 'none', ready: true });
    }
    // Before its first effect, an unfinished migration must start from a fresh
    // database: no ledger, adoption or history, and no row in any application table.
    // A database whose exact source history is already adopted is retained under
    // that custody; the planner admitted this step as a forward append to it.
    if (freshRequired && observed.adoption === undefined && (observed.drizzleLedger.length > 0
      || observed.archimancyHistory.length > 0 || !database.retainedRowsPresent || await database.retainedRowsPresent())) {
      throw new Error(`POSTGRES_ORDERED_MIGRATION_RETAINED_DATA_UNQUALIFIED:${artifact.id}`);
    }
    await current();
    switch (before.action) {
      case 'apply-drizzle-pending':
        await withDrizzleSnapshot(source, async path => {
          await current();
          await database.applyDrizzlePending(path);
        }, before.untilPrefixLength);
        break;
      case 'apply-source-supplemental': {
        const supplemental = source.supplementalSql?.find(entry => entry.key === before.key);
        if (!supplemental) throw new Error('POSTGRES_RETAINED_MIGRATION_SUPPLEMENTAL_SOURCE_REQUIRED');
        await current();
        await runtime.executePsql(supplemental.sql, captured.connection, before.action);
        break;
      }
      case 'record-exact-adoption':
        await runtime.executePsql(source.adoptionSql, captured.connection, before.action);
        break;
      case 'apply-archimancy-framework':
        await runtime.executePsql(source.frameworkSql, captured.connection, before.action);
        break;
      case 'apply-after-framework':
        if (!source.afterFrameworkSqlPath) {
          throw new Error('POSTGRES_RETAINED_MIGRATION_AFTER_FRAMEWORK_SOURCE_REQUIRED');
        }
        await runtime.executePsql(source.afterFrameworkSql ?? '', captured.connection, before.action);
        break;
    }
    await current();
    const afterObservation = await database.observe(migration.history.lockScope);
    const after = planApplicationPostgresRetainedMigration(migration, afterObservation);
    if (migration.schemaVersion === 'archimancy.postgresMigration/v1alpha6') {
      if (before.action === 'apply-drizzle-pending'
        && afterObservation.drizzleLedger.length !== before.untilPrefixLength) {
        throw new Error('POSTGRES_RETAINED_MIGRATION_PREFIX_NOT_DURABLE');
      }
      if (JSON.stringify(before) === JSON.stringify(after)) throw new Error('POSTGRES_RETAINED_MIGRATION_PHASE_NOT_DURABLE');
    } else assertAdvanced(before.action, after.status === 'ready' ? 'ready' : after.action);
    await current();
    return Object.freeze({ artifactId: artifact.id, executed: before.action, ready: after.status === 'ready' });
  }, () => database.close());
}

function issueRuntime(
  dependencies: ApplicationPostgresRetainedMigrationRuntimeForTest,
): ApplicationPostgresRetainedMigrationRuntimeForTest {
  const runtime = Object.freeze({
    readSelectedConnection: dependencies.readSelectedConnection,
    assertConnectionBindingCurrent: dependencies.assertConnectionBindingCurrent,
    openDatabase: dependencies.openDatabase,
    executePsql: dependencies.executePsql,
  });
  issuedRuntimes.set(runtime, Object.freeze({
    readConnection: async () => captureSecret(await runtime.readSelectedConnection()),
    assertConnectionBindingCurrent: runtime.assertConnectionBindingCurrent,
    openDatabase: runtime.openDatabase,
    executePsql: runtime.executePsql,
  }));
  return runtime;
}

/** @internal The production database session, for qualification against a real PostgreSQL. */
export function applicationPostgresRetainedMigrationDatabaseSessionForTest(connection: string) {
  return openDatabaseSession(connection);
}

async function openDatabaseSession(
  connection: string,
  serverAuthority?: ApplicationPostgresServerAuthority,
): Promise<ApplicationPostgresRetainedMigrationDatabaseSession> {
  const client = applicationPostgresRetainedMigrationClientArgumentsForTest(connection, serverAuthority);
  const sql = postgres(client.options);
  return Object.freeze({
    observe: (lockScope: string) => observe(sql, lockScope),
    retainedRowsPresent: () => applicationPostgresRetainedRowsPresent(sql),
    applyDrizzlePending: async (migrationsPath: string) => {
      await applyApplicationDrizzlePendingMigrations(sql, migrationsPath);
    },
    close: async () => { await sql.end({ timeout: 2 }); },
  });
}

/** @internal Exact arguments supplied to the selected postgres-js driver. */
export function applicationPostgresRetainedMigrationClientArgumentsForTest(
  connection: string,
  serverAuthority?: ApplicationPostgresServerAuthority,
) {
  const canonical = canonicalApplicationPostgresConnection(connection);
  const authority = new URL(canonical);
  // The same decision psql takes: plaintext, or the declared CA and server name in full.
  const server = applicationPostgresServerVerification(canonical, serverAuthority);
  const startupOptions = authority.searchParams.get('options');
  return Object.freeze({
    // typecast: postgres-js 3.4.9 implements array hosts/ports, but its public
    // typecast: Options redeclaration incorrectly narrows the BaseOptions type.
    // typecast: real-parser regressions prove these exact single-host arrays.
    options: Object.freeze({
      // Arrays bypass postgres-js's colon-delimited multi-host parser, which
      // otherwise truncates a scalar IPv6 address at its first colon.
      host: Object.freeze([postgresHostname(authority)]),
      port: Object.freeze([Number(authority.port)]),
      database: decodeURIComponent(authority.pathname.slice(1)),
      username: decodeURIComponent(authority.username),
      password: decodeURIComponent(authority.password),
      ssl: server
        ? Object.freeze({ ca: server.certificateAuthority, servername: server.serverName, rejectUnauthorized: true })
        : false,
      max: 1,
      connect_timeout: 10,
      idle_timeout: 2,
      prepare: false,
      connection: Object.freeze({
        application_name: authority.searchParams.get('application_name') ?? 'archimancy-retained-migration',
        ...(startupOptions ? { options: startupOptions } : {}),
      }),
    }) as unknown as NonNullable<Parameters<typeof postgres>[1]>,
  });
}

function selectedConnectionProjection(artifact: ApplicationArtifactDeploymentNode): {
  readonly namespace: string;
  readonly name: string;
  readonly key: string;
} {
  const projections = artifact.spec.credentialProjections ?? [];
  if (projections.length !== 1 || projections[0]?.target !== 'kubernetes'
    || projections[0].keys.length !== 1) {
    throw new Error('POSTGRES_RETAINED_MIGRATION_SELECTED_CONNECTION_REQUIRED');
  }
  return Object.freeze({
    namespace: requiredString(projections[0].namespace, 'credential namespace'),
    name: requiredString(projections[0].name, 'credential name'),
    key: requiredString(projections[0].keys[0], 'credential key'),
  });
}

function captureSecret(secret: ApplicationKubernetesSelectedSecretConnectionObservation): MigrationConnectionSnapshot {
  const { uid, resourceVersion, value } = secret;
  if (!uid || !resourceVersion || !value) {
    throw new Error('POSTGRES_RETAINED_MIGRATION_CONNECTION_INVALID');
  }
  const connection = canonicalApplicationPostgresConnection(value);
  return Object.freeze<MigrationConnectionSnapshot>({ kind: 'kubernetes-secret', identity: JSON.stringify({ uid, resourceVersion }), connection,
    connectionDigest: createHash('sha256').update(connection).digest('hex') });
}

function sameConnection(left: MigrationConnectionSnapshot, right: MigrationConnectionSnapshot): boolean {
  return left.kind === right.kind && left.identity === right.identity
    && left.connectionDigest === right.connectionDigest;
}

async function observe(
  sql: Pick<ReturnType<typeof postgres>, 'unsafe'>,
  lockScope: string,
): Promise<ApplicationPostgresRetainedMigrationObservation> {
  const relations = await sql.unsafe("SELECT to_regclass('drizzle.__drizzle_migrations')::text AS drizzle, to_regclass('public.archimancy_migration_adoptions')::text AS adoption, to_regclass('public.archimancy_migration_history')::text AS history");
  const relation = relations[0];
  const drizzleLedger = relation && Reflect.get(relation, 'drizzle') ? await sql.unsafe(
    'SELECT hash, created_at::bigint::text AS "createdAt" FROM drizzle.__drizzle_migrations ORDER BY id',
  ) : [];
  const adoptionRows = relation && Reflect.get(relation, 'adoption') ? await sql.unsafe(
    'SELECT descriptor_digest AS "descriptorDigest" FROM public.archimancy_migration_adoptions WHERE lock_scope = $1',
    [lockScope],
  ) : [];
  if (adoptionRows.length > 1) throw new Error('POSTGRES_RETAINED_MIGRATION_ADOPTION_INVALID');
  const adoptionSources = adoptionRows.length === 1 ? await sql.unsafe(
    'SELECT source_key AS key, source_digest AS digest, source_hash AS hash, source_created_at::bigint::text AS "createdAt" FROM public.archimancy_migration_adoption_sources WHERE lock_scope = $1 ORDER BY source_index',
    [lockScope],
  ) : [];
  const history = relation && Reflect.get(relation, 'history') ? await sql.unsafe(
    'SELECT migration_kind AS "migrationKind", migration_key AS "migrationKey", digest, source_key AS "sourceKey", source_digest AS "sourceDigest" FROM public.archimancy_migration_history ORDER BY applied_at, digest',
  ) : [];
  return Object.freeze({
    drizzleLedger: Object.freeze(drizzleLedger.map(row => ({ hash: String(row.hash), createdAt: exactInteger(row.createdAt) }))),
    ...(adoptionRows[0] ? { adoption: Object.freeze({ descriptorDigest: String(adoptionRows[0].descriptorDigest),
      entries: Object.freeze(adoptionSources.map(row => ({ key: String(row.key), digest: String(row.digest),
        hash: String(row.hash), createdAt: exactInteger(row.createdAt) }))) }) } : {}),
    archimancyHistory: Object.freeze(history.map(row => ({ migrationKind: String(row.migrationKind),
      migrationKey: row.migrationKey === null ? null : String(row.migrationKey), digest: String(row.digest),
      sourceKey: row.sourceKey === null || row.sourceKey === undefined ? null : String(row.sourceKey),
      sourceDigest: row.sourceDigest === null || row.sourceDigest === undefined ? null : String(row.sourceDigest) }))),
  });
}

// Framework ledgers, not application data; each may hold rows before the first migration.
const migrationLedgerTables = new Set([
  'drizzle.__drizzle_migrations',
  'public.archimancy_migration_adoptions',
  'public.archimancy_migration_adoption_sources',
  'public.archimancy_migration_history',
  `public.${postgresPrivilegedSetupVersionTable}`,
]);

/**
 * Whether any ordinary or partitioned table the migrating role can read, outside the system schemas, holds a row.
 * Application tables are the migrating role's own. Tables it can't read belong to the platform's privileged setup
 * (its ledger, request keys and other owner-only objects created before any migration), so they are not
 * application data and are not probed.
 */
export async function applicationPostgresRetainedRowsPresent(sql: Pick<ReturnType<typeof postgres>, 'unsafe'>): Promise<boolean> {
  const tables = await sql.unsafe(
    "SELECT n.nspname AS schema, c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace"
      + " WHERE c.relkind IN ('r', 'p') AND n.nspname NOT IN ('pg_catalog', 'information_schema')"
      + " AND n.nspname NOT LIKE 'pg\\_%' AND has_table_privilege(c.oid, 'SELECT') ORDER BY 1, 2",
  );
  const quote = (value: string) => '"' + value.replaceAll('"', '""') + '"';
  for (const table of tables) {
    const schema = String(table.schema), name = String(table.name);
    if (migrationLedgerTables.has(`${schema}.${name}`)) continue;
    const rows = await sql.unsafe(`SELECT EXISTS (SELECT 1 FROM ${quote(schema)}.${quote(name)}) AS present`);
    if (rows[0]?.present === true) return true;
  }
  return false;
}

async function withDrizzleSnapshot<T>(
  source: Awaited<ReturnType<typeof verifyApplicationPostgresRetainedMigrationSource>>,
  operation: (path: string) => Promise<T>,
  untilPrefixLength?: number,
): Promise<T> {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-retained-drizzle-'));
  return withMigrationCleanup(async () => {
    await mkdir(join(root, 'meta'), { mode: 0o700 });
    let journal = source.drizzleJournal;
    let migrations = source.drizzleSources;
    if (untilPrefixLength !== undefined) {
      if (!Number.isSafeInteger(untilPrefixLength) || untilPrefixLength < 1
        || untilPrefixLength > migrations.length) throw new Error('POSTGRES_RETAINED_MIGRATION_PREFIX_INVALID');
      const parsed: unknown = JSON.parse(journal);
      if (!parsed || typeof parsed !== 'object' || !('entries' in parsed) || !Array.isArray(parsed.entries)
        || parsed.entries.length !== migrations.length) throw new Error('POSTGRES_RETAINED_MIGRATION_PREFIX_INVALID');
      journal = JSON.stringify({ ...parsed, entries: parsed.entries.slice(0, untilPrefixLength) });
      const keys = new Set(source.artifact.sourceHistory?.entries.slice(0, untilPrefixLength).map(entry => entry.key));
      migrations = migrations.filter(migration => keys.has(migration.key));
      if (migrations.length !== untilPrefixLength) throw new Error('POSTGRES_RETAINED_MIGRATION_PREFIX_INVALID');
    }
    await writeFile(join(root, 'meta', '_journal.json'), journal, { mode: 0o600 });
    for (const migration of migrations) {
      if (!/^[A-Za-z0-9_-]+\.sql$/u.test(migration.key)) {
        throw new Error('POSTGRES_RETAINED_MIGRATION_SOURCE_INVALID');
      }
      await writeFile(join(root, migration.key), migration.sql, { mode: 0o600 });
    }
    return await operation(root);
  }, () => rm(root, { recursive: true, force: true }));
}

async function withMigrationCleanup<T>(operation: () => Promise<T>, cleanup: () => Promise<void>): Promise<T> {
  let outcome: { readonly ok: true; readonly value: T } | { readonly ok: false; readonly cause: unknown };
  try { outcome = { ok: true, value: await operation() }; }
  catch (cause) { outcome = { ok: false, cause }; }
  let cleanupFailure: { readonly cause: unknown } | undefined;
  try { await cleanup(); }
  catch (cause) { cleanupFailure = { cause }; }
  if (!outcome.ok && cleanupFailure && !Object.is(outcome.cause, cleanupFailure.cause)) {
    throw new AggregateError([outcome.cause, cleanupFailure.cause], 'Migration execution and cleanup failed.', { cause: outcome.cause });
  }
  if (cleanupFailure) throw cleanupFailure.cause;
  if (!outcome.ok) throw outcome.cause;
  return outcome.value;
}

function supplementalPaths(value: unknown): readonly { readonly key: string; readonly path: string }[] {
  if (!Array.isArray(value)) throw new Error('POSTGRES_RETAINED_MIGRATION_SUPPLEMENTAL_SOURCE_REQUIRED');
  return value.map(entry => {
    if (!entry || typeof entry !== 'object' || !('key' in entry) || !('path' in entry)) {
      throw new Error('POSTGRES_RETAINED_MIGRATION_SUPPLEMENTAL_SOURCE_REQUIRED');
    }
    return { key: requiredString(entry.key, 'supplemental key'), path: requiredString(entry.path, 'supplemental path') };
  });
}

function assertAdvanced(before: string, after: string): void {
  const valid = before === 'apply-drizzle-pending'
    ? ['apply-drizzle-pending', 'record-exact-adoption'].includes(after)
    : before === 'record-exact-adoption'
      // Advancing an adopted prefix leaves the framework already complete.
      ? ['apply-archimancy-framework', 'apply-after-framework', 'ready'].includes(after)
      : before === 'apply-archimancy-framework'
        ? after === 'apply-after-framework' || after === 'ready'
        : after === 'apply-after-framework' || after === 'ready';
  if (!valid || before === after) throw new Error('POSTGRES_RETAINED_MIGRATION_PHASE_NOT_DURABLE');
}

function exactInteger(value: unknown): number {
  const number = Number(value);
  if (!Number.isSafeInteger(number) || number < 0) throw new Error('POSTGRES_RETAINED_MIGRATION_OBSERVATION_INVALID');
  return number;
}

function requiredString(value: unknown, field: string): string {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`POSTGRES_RETAINED_MIGRATION_ARTIFACT_INVALID:${field}`);
  }
  return value;
}

function deepFreeze<T>(value: T): T {
  if (!value || typeof value !== 'object' || Object.isFrozen(value)) return value;
  for (const child of Object.values(value)) deepFreeze(child);
  return Object.freeze(value);
}
