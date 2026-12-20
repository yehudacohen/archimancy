import { canonicalJsonV1String } from '@archimancy/core';
import type { ApplicationLocalRuntimeWorkloadContract } from '@archimancy/deployment-contract';
import type { ApplicationRevisionChange } from './application-revision.js';

/**
 * @internal Pure pre-apply eligibility predicate for deferring backing-provider
 * Docker/HTTP/SQL probes on a prospective pure in-place member update. Mirrors
 * the post-apply `memberOnly` rule: every change must target an eligible
 * running member worker with zero migration, connection, consumer, fence, or
 * process-launch changes. If any worker later declines in-place delivery, the
 * caller must run the deferred provider probes before falling back to process
 * replacement.
 */
export function canDeferLocalProviderChecksForMemberUpdate(input: {
  readonly recovering: boolean;
  readonly liveSourceUpdate: boolean;
  readonly priorGenerationComplete: boolean;
  readonly hasMemberUpdateResource: boolean;
  readonly fencedCount: number;
  readonly additiveMigrationCount: number;
  readonly changes: readonly ApplicationRevisionChange[] | undefined;
  readonly eligibleWorkerIds: ReadonlySet<string>;
  readonly launchedWorkloads: Pick<ApplicationLocalRuntimeWorkloadContract, 'processes' | 'migrations' | 'connections' | 'consumers'>;
  readonly candidateWorkloads: Pick<ApplicationLocalRuntimeWorkloadContract, 'migrations' | 'connections' | 'consumers'>;
  readonly prospectiveLaunch: Pick<ApplicationLocalRuntimeWorkloadContract, 'processes' | 'connections'>;
  readonly initializedDatabaseIds: ReadonlySet<string>;
  readonly continuedMigrations?: ReadonlyMap<string, ApplicationLocalRuntimeWorkloadContract['migrations'][number]>;
  readonly previousContinuedMigrations?: ReadonlyMap<string, ApplicationLocalRuntimeWorkloadContract['migrations'][number]>;
}): boolean {
  if (input.recovering || !input.liveSourceUpdate || !input.priorGenerationComplete || !input.hasMemberUpdateResource) return false;
  if (input.fencedCount > 0 || input.additiveMigrationCount > 0) return false;
  if (!input.eligibleWorkerIds.size || !input.changes?.length) return false;
  if (!input.changes.every(change => change.action === 'update' && input.eligibleWorkerIds.has(change.id))) return false;
  const migrationDatabaseIds = new Set(input.candidateWorkloads.migrations.map(migration => migration.implementationId));
  for (const connection of input.candidateWorkloads.connections) {
    if (!migrationDatabaseIds.has(connection.implementationId) && !input.initializedDatabaseIds.has(connection.implementationId)) {
      return false;
    }
  }
  const candidateMigrations = input.continuedMigrations
    ? input.candidateWorkloads.migrations.map(migration => input.continuedMigrations?.get(migration.nodeId) ?? migration)
    : input.candidateWorkloads.migrations;
  const launchedMigrations = input.previousContinuedMigrations
    ? input.launchedWorkloads.migrations.map(migration => input.previousContinuedMigrations?.get(migration.nodeId) ?? migration)
    : input.launchedWorkloads.migrations;
  if (canonicalJsonV1String(candidateMigrations) !== canonicalJsonV1String(launchedMigrations)) return false;
  // Compare the rebound prospective launch's connections rather than raw candidateWorkloads:
  // an eligible in-place worker updates its own consumer artifactDigest on Edit 1, while
  // keepLocalRuntimeLaunches rebinds only eligible/relocated workers back to their running
  // launch artifacts. Any database, role, table, or non-eligible consumer change still diverges.
  if (canonicalJsonV1String(input.prospectiveLaunch.connections) !== canonicalJsonV1String(input.launchedWorkloads.connections)) return false;
  if (canonicalJsonV1String(input.candidateWorkloads.consumers ?? []) !== canonicalJsonV1String(input.launchedWorkloads.consumers ?? [])) return false;
  if (input.prospectiveLaunch.processes.length !== input.launchedWorkloads.processes.length) return false;
  return input.prospectiveLaunch.processes.every(process => input.launchedWorkloads.processes.some(previous =>
    previous.nodeId === process.nodeId && previous.props.configurationDigest === process.props.configurationDigest));
}
