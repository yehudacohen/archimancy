import { describe, expect, test } from 'vitest';
import {
  ApplicationRolloutNotReadyError,
  assertApplicationRolloutReady,
  evaluateApplicationRolloutReadiness,
  type ApplicationRolloutObservedWorkload,
  type ApplicationRolloutPlannedWorkload,
} from '../src/rollout-readiness-gate.js';

describe('Rollout readiness gate', () => {
  const planned: readonly ApplicationRolloutPlannedWorkload[] = [
    { kind: 'Deployment', namespace: 'neutral-staging', name: 'api-gateway', desiredReplicas: 2, readinessProbeUrl: 'https://neutral.example.test/readyz' },
    { kind: 'Deployment', namespace: 'neutral-staging', name: 'reactions-worker', desiredReplicas: 1 },
    { kind: 'Job', namespace: 'neutral-staging', name: 'schema-migrate' },
  ];

  const healthyObserved: readonly ApplicationRolloutObservedWorkload[] = [
    {
      kind: 'Deployment',
      namespace: 'neutral-staging',
      name: 'api-gateway',
      readyReplicas: 2,
      availableReplicas: 2,
      updatedReplicas: 2,
      readinessProbeStatus: 200,
      pods: [{
        name: 'api-gateway-abc',
        phase: 'Running',
        ready: true,
        containers: [{ name: 'runtime', ready: true, restartCount: 0 }],
      }],
    },
    {
      kind: 'Deployment',
      namespace: 'neutral-staging',
      name: 'reactions-worker',
      readyReplicas: 1,
      availableReplicas: 1,
      updatedReplicas: 1,
      pods: [{
        name: 'reactions-worker-xyz',
        phase: 'Running',
        ready: true,
        containers: [{ name: 'runtime', ready: true, restartCount: 0 }],
      }],
    },
    {
      kind: 'Job',
      namespace: 'neutral-staging',
      name: 'schema-migrate',
      succeeded: 1,
      failed: 0,
    },
  ];

  test('marks rollout live only when 100% of planned workloads are Ready with zero CrashLoop/OOMKill and /readyz 200', () => {
    const result = assertApplicationRolloutReady({ planned, observed: healthyObserved });
    expect(result).toEqual({
      live: true,
      status: 'live',
      plannedCount: 3,
      readyCount: 3,
      failures: [],
    });
  });

  test('refuses to mark rollout live on empty plan, missing workload, partial replicas, CrashLoopBackOff, OOMKilled, or non-200 /readyz', () => {
    expect(evaluateApplicationRolloutReadiness({ planned: [], observed: [] })).toMatchObject({
      live: false,
      status: 'not-ready',
      failures: [expect.objectContaining({ code: 'ROLLOUT_NO_PLANNED_WORKLOADS' })],
    });

    // Missing workload.
    expect(() => assertApplicationRolloutReady({ planned, observed: healthyObserved.slice(0, 2) })).toThrow(ApplicationRolloutNotReadyError);

    // Partial replicas + non-200 /readyz + OOMKilled container in reactions-worker + CrashLoopBackOff.
    const [apiObserved, workerObserved, jobObserved] = healthyObserved;
    if (!apiObserved || !workerObserved || !jobObserved) throw new Error('Expected three observed fixtures');
    const degraded: ApplicationRolloutObservedWorkload[] = [
      {
        ...apiObserved,
        readyReplicas: 1,
        readinessProbeStatus: 503,
        pods: [{
          name: 'api-gateway-crash',
          phase: 'Running',
          ready: false,
          containers: [{ name: 'runtime', ready: false, restartCount: 4, waitingReason: 'CrashLoopBackOff' }],
        }],
      },
      {
        ...workerObserved,
        pods: [{
          name: 'reactions-worker-oom',
          phase: 'Running',
          ready: true,
          containers: [{ name: 'runtime', ready: true, restartCount: 1, lastTerminatedReason: 'OOMKilled' }],
        }],
      },
      {
        ...jobObserved,
        succeeded: 0,
        failed: 1,
      },
    ];
    const evaluated = evaluateApplicationRolloutReadiness({ planned, observed: degraded });
    expect(evaluated.live).toBe(false);
    expect(evaluated.status).toBe('not-ready');
    expect(evaluated.readyCount).toBe(0);
    expect(evaluated.failures.map((failure) => failure.code)).toEqual(expect.arrayContaining([
      'ROLLOUT_REPLICAS_NOT_READY',
      'ROLLOUT_CONTAINER_CRASHLOOP',
      'ROLLOUT_READYZ_FAILED',
      'ROLLOUT_CONTAINER_OOMKILLED',
      'ROLLOUT_JOB_NOT_SUCCEEDED',
    ]));
  });
});
