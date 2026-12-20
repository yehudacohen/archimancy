/**
 * Rollout readiness gate for staged and production deployments.
 *
 * Enforces that no rollout or wave is reported or marked `'live'` until 100%
 * of planned workloads are Ready with zero CrashLoopBackOff/OOMKilled/unhealthy
 * containers and HTTP 200 `/readyz` probes where declared.
 */

export type ApplicationRolloutWorkloadKind = 'Deployment' | 'StatefulSet' | 'Job';

export interface ApplicationRolloutPlannedWorkload {
  readonly kind: ApplicationRolloutWorkloadKind;
  readonly namespace: string;
  readonly name: string;
  /** Required ready/updated/available replicas for Deployments and StatefulSets; defaults to 1. */
  readonly desiredReplicas?: number;
  /** When true (or when a probe URL is given), requires an observed `/readyz` HTTP 200 status. */
  readonly requireReadyz?: boolean;
  readonly readinessProbeUrl?: string;
}

export interface ApplicationRolloutObservedContainer {
  readonly name: string;
  readonly ready: boolean;
  readonly restartCount: number;
  readonly waitingReason?: string;
  readonly terminatedReason?: string;
  readonly lastTerminatedReason?: string;
}

export interface ApplicationRolloutObservedPod {
  readonly name: string;
  readonly phase: string;
  readonly ready: boolean;
  readonly containers: readonly ApplicationRolloutObservedContainer[];
}

export interface ApplicationRolloutObservedWorkload {
  readonly kind: ApplicationRolloutWorkloadKind;
  readonly namespace: string;
  readonly name: string;
  readonly readyReplicas?: number;
  readonly availableReplicas?: number;
  readonly updatedReplicas?: number;
  readonly succeeded?: number;
  readonly failed?: number;
  readonly pods?: readonly ApplicationRolloutObservedPod[];
  /** Observed HTTP status code from the workload's `/readyz` (or `/ready`) probe. */
  readonly readinessProbeStatus?: number;
}

export type ApplicationRolloutReadinessFailureCode =
  | 'ROLLOUT_NO_PLANNED_WORKLOADS'
  | 'ROLLOUT_WORKLOAD_MISSING'
  | 'ROLLOUT_REPLICAS_NOT_READY'
  | 'ROLLOUT_JOB_NOT_SUCCEEDED'
  | 'ROLLOUT_CONTAINER_CRASHLOOP'
  | 'ROLLOUT_CONTAINER_OOMKILLED'
  | 'ROLLOUT_CONTAINER_UNHEALTHY'
  | 'ROLLOUT_READYZ_FAILED';

export interface ApplicationRolloutReadinessFailure {
  readonly code: ApplicationRolloutReadinessFailureCode;
  readonly workload: string;
  readonly message: string;
}

export interface ApplicationRolloutReadinessInput {
  readonly planned: readonly ApplicationRolloutPlannedWorkload[];
  readonly observed: readonly ApplicationRolloutObservedWorkload[];
}

export interface ApplicationRolloutReadinessResult {
  readonly live: boolean;
  readonly status: 'live' | 'not-ready';
  readonly plannedCount: number;
  readonly readyCount: number;
  readonly failures: readonly ApplicationRolloutReadinessFailure[];
}

export class ApplicationRolloutNotReadyError extends Error {
  override readonly name = 'ApplicationRolloutNotReadyError';
  readonly code = 'ROLLOUT_NOT_READY' as const;
  readonly result: ApplicationRolloutReadinessResult;

  constructor(result: ApplicationRolloutReadinessResult) {
    const summary = result.failures
      .map((failure) => `[${failure.code}] ${failure.workload}: ${failure.message}`)
      .join('\n');
    super(
      `ROLLOUT_NOT_READY: ${result.readyCount}/${result.plannedCount} planned workloads ready; rollout cannot be marked live.\n${summary}`,
    );
    this.result = result;
  }
}

const UNHEALTHY_WAITING_REASONS = new Set([
  'ImagePullBackOff',
  'ErrImagePull',
  'CreateContainerConfigError',
  'CreateContainerError',
  'InvalidImageName',
  'RunContainerError',
]);

function workloadKey(workload: Pick<ApplicationRolloutPlannedWorkload, 'kind' | 'namespace' | 'name'>): string {
  return `${workload.kind}:${workload.namespace}/${workload.name}`;
}

export function evaluateApplicationRolloutReadiness(
  input: ApplicationRolloutReadinessInput,
): ApplicationRolloutReadinessResult {
  if (input.planned.length === 0) {
    return {
      live: false,
      status: 'not-ready',
      plannedCount: 0,
      readyCount: 0,
      failures: [{
        code: 'ROLLOUT_NO_PLANNED_WORKLOADS',
        workload: 'rollout',
        message: 'Rollout plan contains zero workloads; refusing to mark an empty rollout live.',
      }],
    };
  }

  const observedByKey = new Map<string, ApplicationRolloutObservedWorkload>();
  for (const item of input.observed) {
    observedByKey.set(workloadKey(item), item);
  }

  const failures: ApplicationRolloutReadinessFailure[] = [];
  let readyCount = 0;

  for (const planned of input.planned) {
    const key = workloadKey(planned);
    const observed = observedByKey.get(key);
    const workloadFailures: ApplicationRolloutReadinessFailure[] = [];

    if (!observed) {
      workloadFailures.push({
        code: 'ROLLOUT_WORKLOAD_MISSING',
        workload: key,
        message: 'Planned workload was not found in cluster observations.',
      });
    } else {
      if (planned.kind === 'Job') {
        const succeeded = observed.succeeded ?? 0;
        const failed = observed.failed ?? 0;
        if (succeeded < 1 || failed > 0) {
          workloadFailures.push({
            code: 'ROLLOUT_JOB_NOT_SUCCEEDED',
            workload: key,
            message: `Job has succeeded=${succeeded}, failed=${failed}; expected succeeded >= 1 and failed === 0.`,
          });
        }
      } else {
        const desired = planned.desiredReplicas ?? 1;
        const ready = observed.readyReplicas ?? 0;
        const available = observed.availableReplicas ?? ready;
        const updated = observed.updatedReplicas ?? ready;
        if (ready < desired || available < desired || updated < desired) {
          workloadFailures.push({
            code: 'ROLLOUT_REPLICAS_NOT_READY',
            workload: key,
            message: `Expected ${desired} ready/available/updated replicas; observed ready=${ready}, available=${available}, updated=${updated}.`,
          });
        }
      }

      for (const pod of observed.pods ?? []) {
        for (const container of pod.containers) {
          if (
            container.waitingReason === 'CrashLoopBackOff'
            || container.terminatedReason === 'CrashLoopBackOff'
          ) {
            workloadFailures.push({
              code: 'ROLLOUT_CONTAINER_CRASHLOOP',
              workload: key,
              message: `Pod ${pod.name} container ${container.name} is in CrashLoopBackOff (restarts=${container.restartCount}).`,
            });
          } else if (
            container.terminatedReason === 'OOMKilled'
            || container.lastTerminatedReason === 'OOMKilled'
          ) {
            workloadFailures.push({
              code: 'ROLLOUT_CONTAINER_OOMKILLED',
              workload: key,
              message: `Pod ${pod.name} container ${container.name} was OOMKilled (restarts=${container.restartCount}).`,
            });
          } else if (
            (container.waitingReason && UNHEALTHY_WAITING_REASONS.has(container.waitingReason))
            || (planned.kind !== 'Job' && !container.ready)
          ) {
            workloadFailures.push({
              code: 'ROLLOUT_CONTAINER_UNHEALTHY',
              workload: key,
              message: `Pod ${pod.name} container ${container.name} is not ready${container.waitingReason ? ` (${container.waitingReason})` : ''} (restarts=${container.restartCount}).`,
            });
          }
        }
      }

      const needsReadyz = planned.requireReadyz === true || planned.readinessProbeUrl !== undefined;
      if (needsReadyz && observed.readinessProbeStatus !== 200) {
        workloadFailures.push({
          code: 'ROLLOUT_READYZ_FAILED',
          workload: key,
          message: `Readiness probe${planned.readinessProbeUrl ? ` (${planned.readinessProbeUrl})` : ''} returned HTTP ${observed.readinessProbeStatus ?? 'missing'}; expected 200.`,
        });
      }
    }

    if (workloadFailures.length === 0) {
      readyCount += 1;
    } else {
      failures.push(...workloadFailures);
    }
  }

  const live = failures.length === 0 && readyCount === input.planned.length;
  return {
    live,
    status: live ? 'live' : 'not-ready',
    plannedCount: input.planned.length,
    readyCount,
    failures,
  };
}

export function assertApplicationRolloutReady(
  input: ApplicationRolloutReadinessInput,
): ApplicationRolloutReadinessResult {
  const result = evaluateApplicationRolloutReadiness(input);
  if (!result.live) {
    throw new ApplicationRolloutNotReadyError(result);
  }
  return result;
}
