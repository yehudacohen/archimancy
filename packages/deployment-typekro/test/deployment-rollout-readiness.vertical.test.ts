import {
  getPortableReadinessStrategy,
  resolvePortableReadinessStrategy,
} from "typekro/advanced";
import { describe, expect, it } from "vitest";
import {
  deploymentRolloutReadinessEvaluator,
  evaluateDeploymentRolloutReadiness,
  generatedResourceReadinessEvaluator,
} from "../src/readiness.js";

describe("Deployment rollout readiness evaluator", () => {
  it("registers a portable strategy for apps/v1/Deployment", () => {
    const evaluator = generatedResourceReadinessEvaluator("apps/v1", "Deployment");
    expect(evaluator).toBeDefined();
    expect(evaluator).toBe(deploymentRolloutReadinessEvaluator());
    if (!evaluator) return;
    const strategy = getPortableReadinessStrategy(evaluator);
    expect(strategy).toEqual({
      kind: "registered",
      id: "archimancy.readiness.deployment-rollout",
      revision: "1",
    });
    if (!strategy) return;
    const resolved = resolvePortableReadinessStrategy(strategy);
    expect(resolved).toBe(evaluateDeploymentRolloutReadiness);
  });

  it("rejects a mixed-version RollingUpdate where the old pod stays ready while the new pod crash-loops", () => {
    const result = evaluateDeploymentRolloutReadiness({
      metadata: { generation: 2 },
      spec: { replicas: 1 },
      status: {
        observedGeneration: 2,
        replicas: 2,
        updatedReplicas: 1,
        readyReplicas: 1,
        availableReplicas: 1,
        unavailableReplicas: 1,
      },
    });
    expect(result).toMatchObject({ ready: false, reason: "RolloutInProgress" });
  });

  it("rejects unavailable replicas even when status.replicas is omitted", () => {
    const result = evaluateDeploymentRolloutReadiness({
      metadata: { generation: 2 },
      spec: { replicas: 1 },
      status: {
        observedGeneration: 2,
        updatedReplicas: 1,
        readyReplicas: 1,
        availableReplicas: 1,
        unavailableReplicas: 1,
      },
    });
    expect(result).toMatchObject({ ready: false, reason: "UnavailableReplicas" });
  });

  it("rejects partial rollouts when updatedReplicas is below desired replicas", () => {
    const result = evaluateDeploymentRolloutReadiness({
      metadata: { generation: 3 },
      spec: { replicas: 2 },
      status: {
        observedGeneration: 3,
        replicas: 2,
        updatedReplicas: 1,
        readyReplicas: 2,
        availableReplicas: 2,
        unavailableReplicas: 0,
      },
    });
    expect(result).toMatchObject({ ready: false, reason: "UpdatePending" });
  });

  it("rejects stale observedGeneration", () => {
    const result = evaluateDeploymentRolloutReadiness({
      metadata: { generation: 2 },
      spec: { replicas: 1 },
      status: {
        observedGeneration: 1,
        replicas: 1,
        updatedReplicas: 1,
        readyReplicas: 1,
        availableReplicas: 1,
        unavailableReplicas: 0,
      },
    });
    expect(result).toMatchObject({ ready: false, reason: "GenerationPending" });
  });

  it("fails fast with terminal=true on current ProgressDeadlineExceeded", () => {
    const result = evaluateDeploymentRolloutReadiness({
      metadata: { generation: 2 },
      spec: { replicas: 1 },
      status: {
        observedGeneration: 2,
        replicas: 2,
        updatedReplicas: 1,
        readyReplicas: 1,
        availableReplicas: 1,
        unavailableReplicas: 1,
        conditions: [
          {
            type: "Progressing",
            status: "False",
            reason: "ProgressDeadlineExceeded",
            message: 'ReplicaSet "sample-web-abc" has timed out progressing.',
          },
        ],
      },
    });
    expect(result).toEqual({
      ready: false,
      reason: "ProgressDeadlineExceeded",
      message: 'ReplicaSet "sample-web-abc" has timed out progressing.',
      terminal: true,
    });
  });

  it("does not treat a stale ProgressDeadlineExceeded from an earlier generation as terminal", () => {
    const result = evaluateDeploymentRolloutReadiness({
      metadata: { generation: 2 },
      spec: { replicas: 1 },
      status: {
        observedGeneration: 1,
        conditions: [
          {
            type: "Progressing",
            status: "False",
            reason: "ProgressDeadlineExceeded",
            message: "Old generation timed out.",
          },
        ],
      },
    });
    expect(result.ready).toBe(false);
    expect(result.reason).toBe("GenerationPending");
    expect(result.terminal).toBeUndefined();
  });

  it("accepts a fully converged rollout", () => {
    const result = evaluateDeploymentRolloutReadiness({
      metadata: { generation: 2 },
      spec: { replicas: 1 },
      status: {
        observedGeneration: 2,
        replicas: 1,
        updatedReplicas: 1,
        readyReplicas: 1,
        availableReplicas: 1,
        unavailableReplicas: 0,
      },
    });
    expect(result).toMatchObject({ ready: true, reason: "RolloutComplete" });
  });

  it("handles scale-to-zero accurately", () => {
    expect(
      evaluateDeploymentRolloutReadiness({
        metadata: { generation: 2 },
        spec: { replicas: 0 },
        status: { observedGeneration: 2, replicas: 0 },
      }),
    ).toMatchObject({ ready: true, reason: "ScaledToZero" });

    expect(
      evaluateDeploymentRolloutReadiness({
        metadata: { generation: 2 },
        spec: { replicas: 0 },
        status: { observedGeneration: 2, replicas: 1 },
      }),
    ).toMatchObject({ ready: false, reason: "ScaleDownPending" });

    expect(
      evaluateDeploymentRolloutReadiness({
        metadata: { generation: 2 },
        spec: { replicas: 0 },
        status: { observedGeneration: 1, replicas: 0 },
      }),
    ).toMatchObject({ ready: false, reason: "GenerationPending" });
  });

  it("rejects missing object or missing status", () => {
    expect(evaluateDeploymentRolloutReadiness(undefined)).toMatchObject({
      ready: false,
      reason: "StatusMissing",
    });
    expect(evaluateDeploymentRolloutReadiness({ metadata: { generation: 1 } })).toMatchObject({
      ready: false,
      reason: "StatusMissing",
    });
  });

  it("ignores non-object entries in status.conditions safely", () => {
    const result = evaluateDeploymentRolloutReadiness({
      metadata: { generation: 2 },
      spec: { replicas: 1 },
      status: {
        observedGeneration: 2,
        replicas: 2,
        updatedReplicas: 1,
        readyReplicas: 1,
        availableReplicas: 1,
        unavailableReplicas: 1,
        conditions: [
          null,
          42,
          "malformed",
          {
            type: "Progressing",
            status: "False",
            reason: "ProgressDeadlineExceeded",
            message: "Timed out progressing.",
          },
        ],
      },
    });
    expect(result).toEqual({
      ready: false,
      reason: "ProgressDeadlineExceeded",
      message: "Timed out progressing.",
      terminal: true,
    });
  });
});
