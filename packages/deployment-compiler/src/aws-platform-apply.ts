import type { ApplicationAwsDeploymentPlan } from '@archimancy/deployment-contract';
import {
  type ApplicationAwsPlatformSpec,
  type ApplicationAwsPlatformStateLocation,
  applicationAwsPlatformConventions,
  applicationAwsPlatformPostgresBackupPrefix,
  applicationAwsPlatformStateLocation,
} from './aws-platform-plan.js';

export { type ApplicationAwsPlatformStateLocation, applicationAwsPlatformStateLocation };

/**
 * Refuses to apply, destroy or read the state of a platform profile until
 * the human has approved its plan and set `approvedFirstApply: true` in that
 * profile's spec. It is pure: it runs before any cloud or Alchemy call.
 */
export function assertApplicationAwsPlatformApplyApproved(spec: ApplicationAwsPlatformSpec, profile: string, action: string): void {
  if (spec.approvedFirstApply === true) return;
  throw new Error(
    `PLATFORM_APPLY_NOT_ENABLED: ${action} is not enabled for profile ${profile}. After approving the plan-only output, `
    + `the human sets approvedFirstApply: true in this profile's platform spec. Nothing was applied and no cloud API was called.`,
  );
}

/** What a destroy does with the platform's Postgres data before it deletes the cluster. */
export type ApplicationAwsPlatformFinalBackup =
  | { readonly kind: 'none' }
  | { readonly kind: 'unconfigured' }
  | {
    readonly kind: 'backup';
    readonly namespace: string;
    readonly cluster: string;
    /** The object-store path the backup lands in (the current generation's server name). */
    readonly destination: string;
  };

export function applicationAwsPlatformFinalBackup(plan: ApplicationAwsDeploymentPlan, spec: ApplicationAwsPlatformSpec): ApplicationAwsPlatformFinalBackup {
  const postgres = spec.inCluster?.postgres;
  if (!postgres) return { kind: 'none' };
  const backup = postgres.backup;
  if (!backup) return { kind: 'unconfigured' };
  const cluster = applicationAwsPlatformConventions.postgresCluster;
  const bucket = plan.resources.find(({ id }) => id === `retained.bucket.${backup.bucket}`)?.physicalName ?? backup.bucket;
  return {
    kind: 'backup',
    namespace: applicationAwsPlatformConventions.postgres.namespace,
    cluster,
    destination: `s3://${bucket}/${applicationAwsPlatformPostgresBackupPrefix(cluster)}/${cluster}-g${backup.generation}`,
  };
}
