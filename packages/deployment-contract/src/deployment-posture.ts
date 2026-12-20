/**
 * Operational posture driven by the selected environment/profile.
 *
 * - `cost`: default for `dev` and `staging` profiles. Prefers single-AZ primary
 *   co-location with the database primary (zero cross-AZ traffic), single 32 GiB
 *   spot node capacity alongside stable nodes, and scale-to-zero for queue workers.
 * - `availability`: default for `production` profiles. Prefers multi-AZ spread,
 *   on-demand stable base for critical platform services, active minimum replicas,
 *   and PodDisruptionBudgets (`maxUnavailable: 1`) on multi-replica workloads.
 */
export type ApplicationDeploymentPosture = 'cost' | 'availability';

export function isApplicationDeploymentPosture(value: unknown): value is ApplicationDeploymentPosture {
  return value === 'cost' || value === 'availability';
}

const COST_POSTURE_ENVIRONMENT_PATTERN = /^(?:dev|development|staging|stage|preview|local|test)(?:-[a-z0-9-]+)?$/u;
const AVAILABILITY_POSTURE_ENVIRONMENT_PATTERN = /^(?:prod|production|live)(?:-[a-z0-9-]+)?$/u;

/**
 * Resolves the default operational posture from an environment or profile name:
 * `dev` and `staging` default to `cost`; `production` defaults to `availability`.
 */
export function defaultApplicationDeploymentPosture(environment: string): ApplicationDeploymentPosture {
  const normalized = environment.trim().toLowerCase();
  if (AVAILABILITY_POSTURE_ENVIRONMENT_PATTERN.test(normalized)) return 'availability';
  if (COST_POSTURE_ENVIRONMENT_PATTERN.test(normalized)) return 'cost';
  return 'availability';
}

/**
 * Resolves the default platform posture from its declared environments:
 * a platform serving only `dev`/`staging` environments defaults to `cost`;
 * any platform serving a production environment defaults to `availability`.
 */
export function defaultApplicationPlatformPosture(
  environments: readonly { readonly name: string }[],
): ApplicationDeploymentPosture {
  if (environments.length === 0) return 'availability';
  return environments.every(({ name }) => defaultApplicationDeploymentPosture(name) === 'cost')
    ? 'cost'
    : 'availability';
}
