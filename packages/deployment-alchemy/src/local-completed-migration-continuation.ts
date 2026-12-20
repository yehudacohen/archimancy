import { type ApplicationLocalRuntimeMigration, type ApplicationLocalRuntimeWorkloadContract } from '@archimancy/deployment-contract';
import { digestApplicationDeploymentValue } from '@archimancy/deployment-contract/value-digest';
import { verifyApplicationPostgresRetainedMigrationSource, assertApplicationPostgresRetainedMigrationSourceCurrent,
  isVerifiedApplicationPostgresRetainedMigrationSource,
  type VerifiedApplicationPostgresRetainedMigrationSource } from '@archimancy/compiler/postgres-retained-migration-source';
import { classifyLocalAdditivePostgresMigrationSql } from './local-additive-postgres-migration-sql.js';

/** In-memory proof of an appended journal suffix in the same provider scope.
 * The suffix runs with both ledgers in one PostgreSQL transaction. A suffix not
 * proven additive is `fenced`: the binding's consumers stop before it runs and
 * their successors launch after it commits. A suffix of zero entries (`prior`
 * and `candidate` equal) only verifies the prior ledger, which restores a
 * rolled-back replacement. */
export interface LocalAdditivePostgresMigration {
  readonly prior: VerifiedApplicationPostgresRetainedMigrationSource;
  readonly candidate: VerifiedApplicationPostgresRetainedMigrationSource;
  readonly fenced?: 'destructive-sql' | 'sql-not-proven-additive';
}

const admitted = new WeakSet<LocalAdditivePostgresMigration>();

export function assertLocalAdditivePostgresMigrationAdmitted(proof: LocalAdditivePostgresMigration): void {
  if (!admitted.has(proof)) throw new Error('LOCAL_RUNTIME_MIGRATION_ADDITIVE_ADMISSION_REQUIRED');
}

/** @internal A same-open-scope completion registry. Only the successful migration
 * provider can record a completion. Its stopped summary grants no SQL execution. */
export function createLocalCompletedMigrationContinuation(assertSameScope: () => Promise<void>) {
  const completed = new Map<string, { readonly migration: ApplicationLocalRuntimeMigration;
    readonly semanticDigest: string; readonly source: VerifiedApplicationPostgresRetainedMigrationSource }>();
  return Object.freeze({
    async completed(input: ApplicationLocalRuntimeMigration): Promise<void> {
      const migration = freeze(structuredClone(input));
      await assertSameScope();
      const source = await verifySource(migration);
      await assertSameScope();
      completed.set(migration.nodeId, { migration, semanticDigest: localMigrationRevisionDigest(migration), source });
    },
    completedSelection(migrations: readonly ApplicationLocalRuntimeMigration[]) {
      const selected = new Set<string>();
      const evidence = migrations.map(migration => {
        const prior = completed.get(migration.nodeId);
        if (!prior || prior.semanticDigest !== localMigrationRevisionDigest(migration) || selected.has(migration.nodeId)) {
          throw new Error('LOCAL_RUNTIME_MIGRATION_COMPLETION_UNAVAILABLE');
        }
        selected.add(migration.nodeId);
        return Object.freeze({ nodeId: migration.nodeId, digest: prior.semanticDigest, applied: appliedJournal(prior.migration) });
      });
      if (selected.size !== completed.size) throw new Error('LOCAL_RUNTIME_MIGRATION_COMPLETION_UNAVAILABLE');
      return Object.freeze(evidence.sort((left, right) => left.nodeId < right.nodeId ? -1 : Number(left.nodeId > right.nodeId)));
    },
    /** The verification-only proof that the binding still holds its completed
     * ledger, used to relaunch the previous revision after a rolled-back suffix. */
    restore(migration: ApplicationLocalRuntimeMigration): LocalAdditivePostgresMigration {
      const prior = completed.get(migration.nodeId);
      if (!prior || prior.semanticDigest !== localMigrationRevisionDigest(migration)) throw new Error('LOCAL_RUNTIME_MIGRATION_COMPLETION_UNAVAILABLE');
      const proof = Object.freeze({ prior: prior.source, candidate: prior.source });
      admitted.add(proof);
      return proof;
    },
    async prepare(migrations: readonly ApplicationLocalRuntimeMigration[], generationComplete: boolean,
      additive?: Map<string, LocalAdditivePostgresMigration>): Promise<ReadonlyMap<string, ApplicationLocalRuntimeMigration>> {
      if (!completed.size) {
        if (generationComplete && migrations.length) throw replacementOnly('migration-scope-changed');
        return new Map();
      }
      if (!generationComplete) throw new Error('LOCAL_RUNTIME_MIGRATION_UPDATE_PRIOR_GENERATION_INCOMPLETE');
      await assertSameScope();
      if (migrations.length !== completed.size || new Set(migrations.map(value => value.nodeId)).size !== migrations.length) {
        throw replacementOnly('migration-scope-changed');
      }
      const selected = new Map<string, ApplicationLocalRuntimeMigration>();
      for (const migration of migrations) try {
        const prior = completed.get(migration.nodeId);
        if (!prior) throw replacementOnly('migration-scope-changed');
        const unchanged = prior.semanticDigest === localMigrationRevisionDigest(migration);
        if (!unchanged && !additive) throw replacementOnly('journal-prefix-changed');
        // Complete old and new SQL/journal/preparation bytes; matching entrypoint
        // paths, schemas or final ledger labels alone cannot admit continuation.
        const next = await verifySource(migration);
        await assertApplicationPostgresRetainedMigrationSourceCurrent(prior.source);
        await assertApplicationPostgresRetainedMigrationSourceCurrent(next);
        await assertSameScope();
        if (unchanged) selected.set(migration.nodeId, prior.migration);
        else if (additive) {
          if (migration.implementationId !== prior.migration.implementationId
            || digestApplicationDeploymentValue(migration.dependencyNodeIds) !== digestApplicationDeploymentValue(prior.migration.dependencyNodeIds)) {
            throw replacementOnly('migration-scope-changed');
          }
          additive.set(migration.nodeId, admitLocalAdditivePostgresMigration(prior.source, next));
          selected.set(migration.nodeId, migration);
        }
      } catch (cause) { throw withReplacementBinding(cause, migration.implementationId); }
      return selected;
    },
  });
}

/** One applied journal entry, as the database's own Drizzle ledger records it. */
export interface LocalAppliedMigrationEntry { readonly key: string; readonly hash: string; readonly createdAt: number }

function appliedJournal(migration: ApplicationLocalRuntimeMigration): readonly LocalAppliedMigrationEntry[] {
  const entries = migration.artifact.spec.postgresMigration?.sourceHistory?.entries;
  if (!entries) throw new Error('LOCAL_RUNTIME_MIGRATION_SOURCE_DESCRIPTOR_INVALID');
  return Object.freeze(entries.map(({ key, hash, createdAt }) => Object.freeze({ key, hash, createdAt })));
}

/**
 * What a reopening revision changes in the journal its database already applied, named per migration. Appended
 * migrations are the new revision's to apply and are not listed; an applied migration that was edited, reordered
 * or removed cannot be applied over the retained data. A stop recorded before the applied journal was kept has
 * nothing to compare here: the database's own ledger still refuses a changed prefix when the migration runs.
 */
export function localRetainedMigrationJournalChanges(
  stopped: readonly { readonly nodeId: string; readonly applied?: readonly LocalAppliedMigrationEntry[] }[],
  migrations: readonly ApplicationLocalRuntimeMigration[],
): readonly string[] {
  const changes: string[] = [];
  for (const migration of [...migrations].sort((left, right) => left.nodeId < right.nodeId ? -1 : Number(left.nodeId > right.nodeId))) {
    const applied = stopped.find(row => row.nodeId === migration.nodeId)?.applied;
    if (!applied) continue;
    const journal = appliedJournal(migration);
    const index = applied.findIndex((entry, position) => {
      const next = journal[position];
      return !next || next.key !== entry.key || next.hash !== entry.hash || next.createdAt !== entry.createdAt;
    });
    if (index < 0) continue;
    // typecast: findIndex returned an index inside applied.
    const entry = applied[index] as LocalAppliedMigrationEntry, next = journal[index];
    const named = journal.find(value => value.key === entry.key);
    const database = migration.artifact.spec.postgresMigration?.databaseAuthority.authorityName ?? migration.implementationId;
    changes.push(`database ${database} migration ${entry.key} ${!named ? 'was removed after it was applied'
      : named !== next ? 'moved in the journal after it was applied' : 'changed after it was applied'}`);
  }
  return Object.freeze(changes);
}

export function localMigrationRevisionDigest(migration: ApplicationLocalRuntimeMigration): string {
  const descriptor = migration.artifact.spec.sourceDescriptor;
  const { migrationsPath: _migrations, adoptionSqlPath: _adoption, frameworkSqlPath: _framework,
    afterFrameworkSqlPath: _after, supplementalSqlPaths: supplemental, ...content } = descriptor;
  const supplements = supplemental === undefined ? undefined : sourcePaths(supplemental).map(({ key }) => ({ key }));
  return digestApplicationDeploymentValue({ ...migration, artifact: { ...migration.artifact,
    spec: { ...migration.artifact.spec, sourceDescriptor: { ...content, ...(supplements ? { supplementalSqlPaths: supplements } : {}) } } } });
}
function sourcePaths(value: unknown): readonly { readonly key: string; readonly path: string }[] {
  if (!Array.isArray(value)) throw new Error('LOCAL_RUNTIME_MIGRATION_SOURCE_DESCRIPTOR_INVALID');
  return value.map(entry => {
    if (!entry || typeof entry !== 'object' || Object.keys(entry).sort().join(',') !== 'key,path'
      || typeof entry.key !== 'string' || typeof entry.path !== 'string') throw new Error('LOCAL_RUNTIME_MIGRATION_SOURCE_DESCRIPTOR_INVALID');
    return { key: entry.key, path: entry.path };
  });
}
async function verifySource(migration: ApplicationLocalRuntimeMigration) {
  const spec = migration.artifact.spec, descriptor = spec.sourceDescriptor;
  if (descriptor.format !== 'drizzlePostgresV7' || !spec.postgresMigration || !spec.postgresMigrationDigest) {
    throw new Error('LOCAL_RUNTIME_MIGRATION_SOURCE_DESCRIPTOR_INVALID');
  }
  const required = (value: unknown) => {
    if (typeof value !== 'string' || !value.trim()) throw new Error('LOCAL_RUNTIME_MIGRATION_SOURCE_DESCRIPTOR_INVALID');
    return value;
  };
  return verifyApplicationPostgresRetainedMigrationSource({ artifact: spec.postgresMigration,
    artifactDigest: spec.postgresMigrationDigest, migrationsPath: required(descriptor.migrationsPath),
    adoptionSqlPath: required(descriptor.adoptionSqlPath), frameworkSqlPath: required(descriptor.frameworkSqlPath),
    ...(descriptor.afterFrameworkSqlPath === undefined ? {} : { afterFrameworkSqlPath: required(descriptor.afterFrameworkSqlPath) }),
    ...(spec.postgresMigration.schemaVersion === 'archimancy.postgresMigration/v1alpha6'
      ? { supplementalSqlPaths: sourcePaths(descriptor.supplementalSqlPaths) } : {}) });
}

function freeze<T>(value: T): T {
  if (value && typeof value === 'object') { for (const child of Object.values(value)) freeze(child); Object.freeze(value); }
  return value;
}

function admitLocalAdditivePostgresMigration(prior: VerifiedApplicationPostgresRetainedMigrationSource,
  candidate: VerifiedApplicationPostgresRetainedMigrationSource): LocalAdditivePostgresMigration {
  if (!isVerifiedApplicationPostgresRetainedMigrationSource(prior)
    || !isVerifiedApplicationPostgresRetainedMigrationSource(candidate)) {
    throw new Error('LOCAL_RUNTIME_MIGRATION_SOURCE_DESCRIPTOR_INVALID');
  }

  const equal = (left: unknown, right: unknown) =>
    digestApplicationDeploymentValue(left) === digestApplicationDeploymentValue(right);
  const before = prior.artifact, after = candidate.artifact;
  const previous = before.sourceHistory, next = after.sourceHistory;
  if (!previous || !next || before.schemaVersion !== after.schemaVersion || before.application !== after.application
    || !equal(before.databaseAuthority, after.databaseAuthority) || before.history.lockScope !== after.history.lockScope
    || !equal(before.execution, after.execution) || before.frameworkDigest !== after.frameworkDigest
    || previous.owner !== next.owner || previous.protocol !== next.protocol) {
    throw replacementOnly('provider-or-framework-changed');
  }
  const suffix = next.entries.slice(previous.entries.length);
  if (suffix.length === 0 || !equal(previous.entries, next.entries.slice(0, previous.entries.length))) {
    throw replacementOnly('journal-prefix-changed');
  }
  const added = new Set(suffix.map(entry => entry.key));
  if (!equal(before.sources, after.sources.filter(entry => !added.has(entry.key)))
    || !equal(before.retainedExecution?.sourcePreparations ?? {}, after.retainedExecution?.sourcePreparations ?? {})) {
    throw replacementOnly('supplemental-history-changed');
  }
  // A suffix that is not proven additive still runs in the same transaction,
  // with the binding's consumers fenced around it.
  let fenced: 'destructive-sql' | 'sql-not-proven-additive' | undefined;
  for (const { key } of suffix) {
    const row = candidate.drizzleSources.find(source => source.key === key);
    const disposition = row ? classifyLocalAdditivePostgresMigrationSql(row.sql) : 'sql-not-proven-additive';
    if (disposition === 'destructive-sql' || (disposition === 'sql-not-proven-additive' && !fenced)) fenced = disposition;
  }
  const proof = Object.freeze({ prior, candidate, ...(fenced ? { fenced } : {}) });
  admitted.add(proof);
  return proof;
}

type LocalMigrationReplacementReason = 'provider-or-framework-changed' | 'journal-prefix-changed'
  | 'supplemental-history-changed' | 'destructive-sql' | 'sql-not-proven-additive' | 'migration-scope-changed';

/** The scope a database update replaces, reported before any effect. Only the
 * binding's migrations and the processes connected to it are affected; every
 * other node keeps serving. `transfer` names how the provider carries the
 * binding's data: an appended suffix runs inside one PostgreSQL transaction
 * over the existing data, while a changed prefix, provider or scope has no
 * transfer and needs a declared disposition. */
export interface LocalScopedDatabaseReplacementPlan {
  readonly implementationId: string;
  readonly reason: LocalMigrationReplacementReason;
  readonly transfer: 'in-place-transaction' | 'none';
  readonly migrationNodeIds: readonly string[];
  readonly consumerNodeIds: readonly string[];
}

export function localScopedDatabaseReplacementPlan(cause: unknown,
  workloads: LocalScopedDatabaseWorkloads): LocalScopedDatabaseReplacementPlan | undefined {
  const implementationId = cause instanceof Error ? Reflect.get(cause, 'implementationId') : undefined;
  const reason = cause instanceof Error && Reflect.get(cause, 'replacementOnly') === true ? Reflect.get(cause, 'reason') : undefined;
  if (typeof implementationId !== 'string' || !isReplacementReason(reason)) return undefined;
  // An appended suffix is admitted with a transfer; a refusal has none.
  return scopedPlan(implementationId, reason, 'none', [workloads]);
}

/** The fenced replacements an admitted update performs, one per binding. The
 * consumers are the running processes connected to the binding and the
 * candidate's processes that will connect to it. */
export function localScopedDatabaseReplacements(proofs: ReadonlyMap<string, LocalAdditivePostgresMigration>,
  running: LocalScopedDatabaseWorkloads, candidate: LocalScopedDatabaseWorkloads): readonly LocalScopedDatabaseReplacementPlan[] {
  const bindings = new Map<string, LocalMigrationReplacementReason>();
  for (const migration of candidate.migrations) {
    const reason = proofs.get(migration.nodeId)?.fenced;
    if (reason && bindings.get(migration.implementationId) !== 'destructive-sql') bindings.set(migration.implementationId, reason);
  }
  return Object.freeze([...bindings].sort(([left], [right]) => left < right ? -1 : Number(left > right))
    .map(([implementationId, reason]) => scopedPlan(implementationId, reason, 'in-place-transaction', [running, candidate])));
}

type LocalScopedDatabaseWorkloads = Pick<ApplicationLocalRuntimeWorkloadContract, 'migrations' | 'connections' | 'processes'>;

function scopedPlan(implementationId: string, reason: LocalMigrationReplacementReason, transfer: LocalScopedDatabaseReplacementPlan['transfer'],
  revisions: readonly LocalScopedDatabaseWorkloads[]): LocalScopedDatabaseReplacementPlan {
  const migrations = new Set<string>(), consumers = new Set<string>();
  for (const workloads of revisions) {
    const processes = new Set(workloads.processes.map(process => process.nodeId));
    for (const migration of workloads.migrations) if (migration.implementationId === implementationId) migrations.add(migration.nodeId);
    for (const connection of workloads.connections) {
      if (connection.implementationId === implementationId && processes.has(connection.workloadIdentity)) consumers.add(connection.workloadIdentity);
    }
  }
  return Object.freeze({ implementationId, reason, transfer, migrationNodeIds: Object.freeze([...migrations].sort()),
    consumerNodeIds: Object.freeze([...consumers].sort()) });
}

const replacementReasons: readonly LocalMigrationReplacementReason[] = ['provider-or-framework-changed', 'journal-prefix-changed',
  'supplemental-history-changed', 'destructive-sql', 'sql-not-proven-additive', 'migration-scope-changed'];
function isReplacementReason(value: unknown): value is LocalMigrationReplacementReason {
  return replacementReasons.some(reason => reason === value);
}

function withReplacementBinding(cause: unknown, implementationId: string): unknown {
  if (!(cause instanceof Error) || Reflect.get(cause, 'replacementOnly') !== true || Reflect.has(cause, 'implementationId')) return cause;
  return Object.assign(cause, { implementationId });
}

function replacementOnly(reason: LocalMigrationReplacementReason): Error {
  return Object.assign(new Error(`LOCAL_RUNTIME_MIGRATION_UPDATE_REQUIRES_FRESH_ADMISSION reason=${reason}`),
    { code: 'LOCAL_RUNTIME_MIGRATION_UPDATE_REQUIRES_FRESH_ADMISSION', replacementOnly: true, reason });
}
