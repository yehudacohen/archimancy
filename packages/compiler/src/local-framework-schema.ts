import type { ApplicationModelNode } from '@archimancy/core';
import { type ApplicationMigrationStep, applicationMigrationStepList, frameworkMigrationSql, sha256 } from './application-migrations/script.js';

export type { ApplicationMigrationStep };

/**
 * Framework-only schema for a fresh, API-owned local database. This is the same
 * schema used by the ordered migration emitter, with no application models or
 * user migration sources. It grants no connection or migration authority.
 * Supported preview schema-data bridge, not stable cross-version migration authority.
 * @experimental
 */
export function localApplicationFrameworkPostgresSchema(models: readonly ApplicationModelNode[] = []): string {
  return frameworkMigrationSql(models);
}

/**
 * Ordered migration steps for an embedded local database: the application's
 * committed migration sources, in order, then the framework schema, then any
 * after-framework sources, with the exact history keys and digests the emitted
 * psql script uses. A store applies them forward-only, one transaction per step.
 * @experimental
 */
export function localApplicationMigrationSteps(
  sources: readonly { readonly key: string; readonly sql: string }[],
  options?: {
    readonly models?: readonly ApplicationModelNode[];
    readonly afterFramework?: readonly { readonly key: string; readonly sql: string }[];
  },
): readonly ApplicationMigrationStep[] {
  const framework = frameworkMigrationSql(options?.models ?? []);
  return applicationMigrationStepList(
    sources.map(({ key, sql }) => ({ key, sql, digest: sha256(`application\0${key}\0${sql}`) })),
    framework,
    sha256(`framework\0${framework}`),
    (options?.afterFramework ?? []).map(({ key, sql }) => ({ key, sql, digest: sha256(`application\0${key}\0${sql}`) })),
  );
}
