import type { ApplicationPlanLimitRefusal } from '@archimancy/usage';
import { AgentControlGuardError } from './guards.js';

export interface AgentBudgetPolicy {
  readonly maxTokensPerRun?: number;
  readonly maxCostUsdPerRun?: number;
  readonly maxTurns?: number;
  readonly maxToolCalls?: number;
}

export interface AgentUsageCounters {
  readonly tokensUsed: number;
  readonly costUsd: number;
  readonly turns: number;
  readonly toolCalls: number;
}

export interface AgentBudgetCheckInput {
  readonly additionalTokens?: number;
  readonly additionalCostUsd?: number;
  readonly additionalTurns?: number;
  readonly additionalToolCalls?: number;
}

/**
 * Enforces `@archimancy/usage` budget caps before dispatching an agent turn or
 * tool invocation. Fails closed with `AGENT_CONTROL_BUDGET_EXCEEDED` and an
 * `ApplicationPlanLimitRefusal`-compatible payload.
 */
export function assertWithinAgentBudget(
  policy: AgentBudgetPolicy | undefined,
  current: AgentUsageCounters,
  delta: AgentBudgetCheckInput = {},
): void {
  if (!policy) return;
  const projectedTokens = current.tokensUsed + (delta.additionalTokens ?? 0);
  const projectedCostUsd = current.costUsd + (delta.additionalCostUsd ?? 0);
  const projectedTurns = current.turns + (delta.additionalTurns ?? 0);
  const projectedToolCalls = current.toolCalls + (delta.additionalToolCalls ?? 0);

  if (policy.maxTokensPerRun !== undefined && projectedTokens > policy.maxTokensPerRun) {
    const refusal: ApplicationPlanLimitRefusal = {
      code: 'plan_limit',
      limit: 'agent.tokens_per_run',
      maximum: Math.max(0, Math.floor(policy.maxTokensPerRun)),
      requested: Math.max(0, Math.ceil(projectedTokens)),
      upgrade: null,
    };
    throw new AgentControlGuardError(
      'AGENT_CONTROL_BUDGET_EXCEEDED',
      `Agent token budget exceeded (${projectedTokens} > ${policy.maxTokensPerRun}).`,
      { refusal, projectedTokens, maxTokensPerRun: policy.maxTokensPerRun },
    );
  }
  if (policy.maxCostUsdPerRun !== undefined && projectedCostUsd > policy.maxCostUsdPerRun) {
    const refusal: ApplicationPlanLimitRefusal = {
      code: 'plan_limit',
      limit: 'agent.cost_usd_cents_per_run',
      maximum: Math.max(0, Math.round(policy.maxCostUsdPerRun * 100)),
      requested: Math.max(0, Math.ceil(projectedCostUsd * 100)),
      upgrade: null,
    };
    throw new AgentControlGuardError(
      'AGENT_CONTROL_BUDGET_EXCEEDED',
      `Agent cost budget exceeded ($${projectedCostUsd.toFixed(4)} > $${policy.maxCostUsdPerRun.toFixed(4)}).`,
      { refusal, projectedCostUsd, maxCostUsdPerRun: policy.maxCostUsdPerRun },
    );
  }
  if (policy.maxTurns !== undefined && projectedTurns > policy.maxTurns) {
    const refusal: ApplicationPlanLimitRefusal = {
      code: 'plan_limit',
      limit: 'agent.turns_per_run',
      maximum: Math.max(0, Math.floor(policy.maxTurns)),
      requested: Math.max(0, Math.ceil(projectedTurns)),
      upgrade: null,
    };
    throw new AgentControlGuardError(
      'AGENT_CONTROL_BUDGET_EXCEEDED',
      `Agent turn budget exceeded (${projectedTurns} > ${policy.maxTurns}).`,
      { refusal, projectedTurns, maxTurns: policy.maxTurns },
    );
  }
  if (policy.maxToolCalls !== undefined && projectedToolCalls > policy.maxToolCalls) {
    const refusal: ApplicationPlanLimitRefusal = {
      code: 'plan_limit',
      limit: 'agent.tool_calls_per_run',
      maximum: Math.max(0, Math.floor(policy.maxToolCalls)),
      requested: Math.max(0, Math.ceil(projectedToolCalls)),
      upgrade: null,
    };
    throw new AgentControlGuardError(
      'AGENT_CONTROL_BUDGET_EXCEEDED',
      `Agent tool-call budget exceeded (${projectedToolCalls} > ${policy.maxToolCalls}).`,
      { refusal, projectedToolCalls, maxToolCalls: policy.maxToolCalls },
    );
  }
}

export interface AgentQualificationPolicy {
  readonly requireQualifiedProfile?: boolean;
  readonly minimumScore?: number;
  readonly requiredDatasetId?: string;
}

export interface AgentQualificationEvidence {
  readonly profileVersion: number;
  readonly qualifiedVersion?: number | null;
  readonly qualificationScore?: number | null;
  readonly datasetId?: string | null;
  readonly evaluationRunStatus?: 'queued' | 'running' | 'completed' | 'failed';
}

/**
 * Enforces the `@archimancy/evals` + `@archimancy/agents` qualification gate before
 * admitting managed-agent execution. Fails closed when a profile version has
 * not passed its required evaluation dataset or minimum score.
 */
export function assertAgentQualified(
  policy: AgentQualificationPolicy | undefined,
  evidence: AgentQualificationEvidence | undefined,
): void {
  if (!policy?.requireQualifiedProfile) return;
  if (!evidence) {
    throw new AgentControlGuardError(
      'AGENT_CONTROL_QUALIFICATION_REQUIRED',
      'Agent execution requires `@archimancy/evals` qualification evidence for the active profile version.',
      { requiredDatasetId: policy.requiredDatasetId ?? null, minimumScore: policy.minimumScore ?? null },
    );
  }
  if (evidence.evaluationRunStatus && evidence.evaluationRunStatus !== 'completed') {
    throw new AgentControlGuardError(
      'AGENT_CONTROL_QUALIFICATION_REQUIRED',
      `Agent evaluation run is "${evidence.evaluationRunStatus}", not "completed".`,
      { evaluationRunStatus: evidence.evaluationRunStatus, profileVersion: evidence.profileVersion },
    );
  }
  if (evidence.qualifiedVersion !== evidence.profileVersion) {
    throw new AgentControlGuardError(
      'AGENT_CONTROL_QUALIFICATION_REQUIRED',
      `Agent profile version ${evidence.profileVersion} is not qualified (last qualified version: ${evidence.qualifiedVersion ?? 'none'}).`,
      { profileVersion: evidence.profileVersion, qualifiedVersion: evidence.qualifiedVersion ?? null },
    );
  }
  if (policy.requiredDatasetId && evidence.datasetId !== policy.requiredDatasetId) {
    throw new AgentControlGuardError(
      'AGENT_CONTROL_QUALIFICATION_REQUIRED',
      `Agent profile must be qualified against dataset "${policy.requiredDatasetId}" (got "${evidence.datasetId ?? 'none'}").`,
      { requiredDatasetId: policy.requiredDatasetId, datasetId: evidence.datasetId ?? null },
    );
  }
  const minimumScore = policy.minimumScore ?? 0;
  const actualScore = evidence.qualificationScore ?? -1;
  if (actualScore < minimumScore) {
    throw new AgentControlGuardError(
      'AGENT_CONTROL_QUALIFICATION_REQUIRED',
      `Agent qualification score ${actualScore} is below required minimum ${minimumScore}.`,
      { actualScore, minimumScore, profileVersion: evidence.profileVersion },
    );
  }
}
