import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import {
  type ApplicationPostgresMigrationArtifact,
  digestApplicationDeploymentValue,
  validateApplicationPostgresMigrationArtifact,
} from '@archimancy/deployment-contract';
import { applicationMigrationSourcePreparationDigests, applicationMigrationSourceSet, sha256 } from './application-migrations/script.js';

export interface VerifiedApplicationPostgresRetainedMigrationSource {
  readonly artifact: ApplicationPostgresMigrationArtifact;
  readonly artifactDigest: string;
  readonly migrationsPath: string;
  readonly adoptionSqlPath: string;
  readonly frameworkSqlPath: string;
  readonly afterFrameworkSqlPath?: string;
  readonly supplementalSqlPaths?: readonly { readonly key: string; readonly path: string }[];
  readonly drizzleJournal: string;
  readonly drizzleSources: readonly {
    readonly key: string;
    readonly sql: string;
  }[];
  /** Exact immutable effect bytes captured by the compiler verifier. */
  readonly adoptionSql: string;
  readonly frameworkSql: string;
  readonly afterFrameworkSql?: string;
  readonly supplementalSql?: readonly { readonly key: string; readonly sql: string }[];
}

const issued = new WeakSet<VerifiedApplicationPostgresRetainedMigrationSource>();

/** @internal Exact in-process compiler verification receipt; clones are not source authority. */
export function isVerifiedApplicationPostgresRetainedMigrationSource(
  value: VerifiedApplicationPostgresRetainedMigrationSource,
): boolean {
  return issued.has(value);
}

/** @internal Re-read an issued receipt's files at the provider effect boundary. */
export async function assertApplicationPostgresRetainedMigrationSourceCurrent(
  value: VerifiedApplicationPostgresRetainedMigrationSource,
): Promise<void> {
  if (!issued.has(value)) throw new Error('POSTGRES_RETAINED_MIGRATION_SOURCE_INVALID');
  const current = await verifyBytes(value);
  if (current.adoptionSql !== value.adoptionSql
    || current.frameworkSql !== value.frameworkSql
    || current.afterFrameworkSql !== value.afterFrameworkSql
    || current.drizzleJournal !== value.drizzleJournal
    || JSON.stringify(current.drizzleSources) !== JSON.stringify(value.drizzleSources)) {
    throw new Error('POSTGRES_RETAINED_MIGRATION_SOURCE_DRIFT');
  }
  if (JSON.stringify(current.supplementalSql) !== JSON.stringify(value.supplementalSql)) {
    throw new Error('POSTGRES_RETAINED_MIGRATION_SOURCE_DRIFT');
  }
}

/**
 * Re-read every executable byte immediately before a selected provider uses it.
 * This is source verification only: it grants no database or lifecycle authority.
 */
export async function verifyApplicationPostgresRetainedMigrationSource(input: {
  readonly artifact: ApplicationPostgresMigrationArtifact;
  readonly artifactDigest: string;
  readonly migrationsPath: string;
  readonly adoptionSqlPath: string;
  readonly frameworkSqlPath: string;
  readonly afterFrameworkSqlPath?: string;
  readonly supplementalSqlPaths?: readonly { readonly key: string; readonly path: string }[];
}): Promise<VerifiedApplicationPostgresRetainedMigrationSource> {
  const artifact = deepFreeze(structuredClone(input.artifact));
  const exact = Object.freeze({ ...input, artifact,
    ...(input.supplementalSqlPaths === undefined ? {} : {
      supplementalSqlPaths: Object.freeze(input.supplementalSqlPaths.map(source => Object.freeze({ ...source }))),
    }) });
  const bytes = await verifyBytes(exact);
  const verified = Object.freeze({ ...exact, ...bytes });
  issued.add(verified);
  return verified;
}

async function verifyBytes(input: {
  readonly artifact: ApplicationPostgresMigrationArtifact;
  readonly artifactDigest: string;
  readonly migrationsPath: string;
  readonly adoptionSqlPath: string;
  readonly frameworkSqlPath: string;
  readonly afterFrameworkSqlPath?: string;
  readonly supplementalSqlPaths?: readonly { readonly key: string; readonly path: string }[];
}): Promise<{
  readonly drizzleJournal: string;
  readonly drizzleSources: readonly { readonly key: string; readonly sql: string }[];
  readonly adoptionSql: string;
  readonly frameworkSql: string;
  readonly afterFrameworkSql?: string;
  readonly supplementalSql?: readonly { readonly key: string; readonly sql: string }[];
}> {
  const artifact = input.artifact;
  const orderedSupplemental = artifact.schemaVersion === 'archimancy.postgresMigration/v1alpha6';
  if ((artifact.schemaVersion !== 'archimancy.postgresMigration/v1alpha5' && !orderedSupplemental)
    || validateApplicationPostgresMigrationArtifact(artifact).length > 0
    || digestApplicationDeploymentValue(artifact) !== input.artifactDigest
    || !artifact.sourceHistory || !artifact.retainedExecution) {
    throw new Error('POSTGRES_RETAINED_MIGRATION_SOURCE_INVALID');
  }
  const sourceSet = await applicationMigrationSourceSet(input.migrationsPath, input.migrationsPath, 'before-framework',
    orderedSupplemental ? 'declared-root-order' : 'journal-only');
  if (!sourceSet.sourceHistory
    || digestApplicationDeploymentValue(sourceSet.sourceHistory)
      !== digestApplicationDeploymentValue(artifact.sourceHistory)
    || digestApplicationDeploymentValue(sourceSet.sources.map(({ key, digest }) => ({ key, digest })))
      !== digestApplicationDeploymentValue(artifact.sources.filter(source => source.phase !== 'after-framework')
        .map(({ key, digest }) => ({ key, digest })))) {
    throw new Error('POSTGRES_RETAINED_MIGRATION_SOURCE_DRIFT');
  }
  const journalKeys = new Set(artifact.sourceHistory.entries.map(source => source.key));
  const supplementalSources = sourceSet.sources.filter(source => !journalKeys.has(source.key));
  const paths = input.supplementalSqlPaths ?? [];
  if (paths.length !== supplementalSources.length || (!orderedSupplemental && input.supplementalSqlPaths !== undefined)
    || paths.some((source, index) => source.key !== supplementalSources[index]?.key || typeof source.path !== 'string' || !source.path.trim())) {
    throw new Error('POSTGRES_RETAINED_MIGRATION_SOURCE_INVALID');
  }
  const supplementalSql = await Promise.all(paths.map(async source => {
    const sql = await verifiedRegularFile(source.path);
    if (sha256(sql) !== artifact.retainedExecution?.supplementalSqlDigests?.[source.key]) {
      throw new Error('POSTGRES_RETAINED_MIGRATION_SOURCE_DRIFT');
    }
    return Object.freeze({ key: source.key, sql });
  }));
  if (orderedSupplemental && supplementalSources.some(source =>
    JSON.stringify(applicationMigrationSourcePreparationDigests(source)) !== JSON.stringify(artifact.retainedExecution?.sourcePreparations?.[source.key]))) {
    throw new Error('POSTGRES_RETAINED_MIGRATION_SOURCE_DRIFT');
  }
  const [journal, adoption, framework, afterFramework] = await Promise.all([
    verifiedRegularFile(join(input.migrationsPath, 'meta', '_journal.json')),
    verifiedRegularFile(input.adoptionSqlPath),
    verifiedRegularFile(input.frameworkSqlPath),
    input.afterFrameworkSqlPath ? verifiedRegularFile(input.afterFrameworkSqlPath) : undefined,
  ]);
  if (sha256(journal) !== artifact.sourceHistory.journalDigest
    || sha256(adoption) !== artifact.retainedExecution.adoptionSqlDigest
    || sha256(framework) !== artifact.sqlDigest
    || (artifact.retainedExecution.afterFrameworkSqlDigest === undefined) !== (afterFramework === undefined)
    || (afterFramework !== undefined
      && sha256(afterFramework) !== artifact.retainedExecution.afterFrameworkSqlDigest)) {
    throw new Error('POSTGRES_RETAINED_MIGRATION_SOURCE_DRIFT');
  }
  return Object.freeze({ drizzleJournal: journal,
    drizzleSources: Object.freeze(sourceSet.sources.filter(source => journalKeys.has(source.key)).map(({ key, sql }) => Object.freeze({ key, sql }))),
    adoptionSql: adoption, frameworkSql: framework,
    ...(orderedSupplemental ? { supplementalSql: Object.freeze(supplementalSql) } : {}),
    ...(afterFramework === undefined ? {} : { afterFrameworkSql: afterFramework }) });
}

async function verifiedRegularFile(path: string): Promise<string> {
  const info = await lstat(path);
  if (!info.isFile()) throw new Error('POSTGRES_RETAINED_MIGRATION_SOURCE_INVALID');
  return readFile(path, 'utf8');
}

function deepFreeze<T>(value: T): T {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
