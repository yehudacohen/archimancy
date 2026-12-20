import { randomUUID } from 'node:crypto';
import type { ApplicationAIModelDefinition } from '@archimancy/ai';
import {
  actor,
  type KubernetesApplicationScope,
  type,
} from '@archimancy/archimancy';
import { computeApplicationApprovalResponseDigest } from '@archimancy/approvals';
import { currentApplicationInvocationAdmission } from '@archimancy/client';
import {
  type AgentBudgetPolicy,
  type AgentQualificationEvidence,
  type AgentQualificationPolicy,
  type AgentUsageCounters,
  assertAgentQualified,
  assertWithinAgentBudget,
} from './governance.js';
import {
  AgentControlGuardError,
  assertModelUseAllowed,
  createDefaultPiiRedactor,
  forbidStaticApiKeys,
  type ModelUsePolicySubject,
  type PiiRedactionFinding,
  type PiiRedactor,
} from './guards.js';
import type { AgentWorkbenchProvider } from './workbench.js';

export type ManagedAgentMode = 'turn-loop' | 'workbench';

export interface ManagedAgentToolDefinition {
  readonly name: string;
  readonly description: string;
  readonly approval?: 'auto' | 'require-approval';
  execute(
    input: Readonly<Record<string, unknown>>,
    context: {
      readonly conversationId: string;
      readonly principalScope: string;
      readonly approvalDigest?: string;
      /** The admitted principal who approved this call, for approval-gated tools. */
      readonly decidedBy?: string;
    },
  ): Promise<unknown> | unknown;
}

export interface ManagedAgentTurnRequest {
  readonly conversationId: string;
  readonly principalScope: string;
  readonly messages: ReadonlyArray<{
    readonly role: 'user' | 'assistant' | 'tool';
    readonly content: string;
  }>;
  readonly availableTools: readonly string[];
  readonly logicalModel?: string;
}

export interface ManagedAgentTurnResponse {
  readonly text: string;
  readonly tokensUsed?: number;
  readonly costUsd?: number;
  readonly toolCall?: {
    readonly tool: string;
    readonly arguments: Readonly<Record<string, unknown>>;
  };
}

export type ManagedAgentTurnExecutor = (
  request: ManagedAgentTurnRequest,
) => Promise<ManagedAgentTurnResponse>;

export interface ManagedAgentConversationSink {
  appendMessage(entry: {
    readonly conversationId: string;
    readonly principalScope: string;
    readonly role: 'user' | 'assistant' | 'tool';
    readonly content: string;
  }): Promise<void> | void;
}

export interface ManagedAgentApprovalReview {
  readonly reviewId: string;
  readonly workflowRunId: string;
  readonly agentId: string;
  readonly conversationId: string;
  readonly principalScope: string;
  readonly tool: string;
  readonly arguments: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
}

/**
 * A decision on a pending review. The decider is never part of the input: it is
 * the principal admitted for the handler that delivers the decision.
 */
export interface ManagedAgentApprovalDecision {
  readonly reviewId: string;
  readonly approved: boolean;
  readonly reason?: string;
}

export interface ManagedAgentConfig {
  readonly mode: ManagedAgentMode;
  readonly model?: ApplicationAIModelDefinition | string;
  readonly tools?: readonly ManagedAgentToolDefinition[];
  readonly budget?: AgentBudgetPolicy;
  readonly qualification?: AgentQualificationPolicy;
  readonly piiRedactor?: PiiRedactor;
  readonly forbidStaticApiKeys?: boolean;
  readonly respectModelUseForbidden?: boolean;
  readonly workbenchProvider?: AgentWorkbenchProvider;
  readonly turnExecutor?: ManagedAgentTurnExecutor;
  readonly providerBindings?: Readonly<Record<string, unknown>>;
  readonly conversationSink?: ManagedAgentConversationSink;
}

export interface ManagedAgentRunInput {
  readonly conversationId: string;
  readonly principalScope: string;
  readonly prompt: string;
  readonly subjects?: readonly ModelUsePolicySubject[];
  readonly qualification?: AgentQualificationEvidence;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface ManagedAgentRunResult {
  readonly status: 'completed' | 'awaiting_approval' | 'rejected';
  readonly mode: ManagedAgentMode;
  readonly conversationId: string;
  readonly responseText?: string;
  /**
   * True whenever an actor turn cleanly exited without holding execution open
   * while waiting for human approval.
   */
  readonly actorTurnReleased: boolean;
  readonly pendingApproval?: ManagedAgentApprovalReview;
  /** The decision this result followed, with the admitted principal who made it. */
  readonly decision?: {
    readonly reviewId: string;
    readonly approved: boolean;
    readonly decidedBy: string;
  };
  readonly usage: AgentUsageCounters;
  readonly redactionFindings: readonly PiiRedactionFinding[];
  readonly toolExecutions: ReadonlyArray<{
    readonly tool: string;
    readonly result: unknown;
  }>;
}

export interface ManagedAgentSessionState {
  readonly conversationId: string;
  readonly principalScope: string;
  readonly status: 'idle' | 'completed' | 'awaiting_approval' | 'rejected';
  readonly usage: AgentUsageCounters;
  readonly pendingApproval?: ManagedAgentApprovalReview;
  readonly messages: ReadonlyArray<{
    readonly role: 'user' | 'assistant' | 'tool';
    readonly content: string;
  }>;
}

export interface ManagedAgentController {
  runTurn(input: ManagedAgentRunInput): Promise<ManagedAgentRunResult>;
  deliverApprovalSignal(decision: ManagedAgentApprovalDecision): Promise<ManagedAgentRunResult>;
  getSession(conversationId: string): ManagedAgentSessionState | undefined;
}

export interface DefinedManagedAgent {
  readonly id: string;
  readonly mode: ManagedAgentMode;
  readonly actorName: string;
  readonly approvalWorkflowName: string;
  readonly actor: unknown;
  readonly approvalWorkflow: unknown;
  readonly piiRedactor: PiiRedactor;
  createController(overrides?: {
    readonly turnExecutor?: ManagedAgentTurnExecutor;
    readonly workbenchProvider?: AgentWorkbenchProvider;
    readonly conversationSink?: ManagedAgentConversationSink;
  }): ManagedAgentController;
}

/**
 * Defines a runtime-neutral headless managed agent built strictly on generic
 * `application.actor()` + `application.workflow()` primitives (zero vendor or
 * Rivet runtime coupling).
 */
export function defineManagedAgent(
  application: Pick<KubernetesApplicationScope, 'actor' | 'workflow'>,
  id: string,
  config: ManagedAgentConfig,
): DefinedManagedAgent {
  const normalizedId = id.trim();
  if (!normalizedId || !/^[a-z0-9][a-z0-9._-]*$/iu.test(normalizedId)) {
    throw new AgentControlGuardError(
      'AGENT_CONTROL_INVALID_CONFIG',
      `Invalid managed agent id "${id}". Expected an alphanumeric/dotted identifier.`,
      { id },
    );
  }
  const enforceNoStaticKeys = config.forbidStaticApiKeys !== false;
  if (enforceNoStaticKeys) {
    forbidStaticApiKeys(config.providerBindings, `${normalizedId}.providerBindings`);
    if (config.workbenchProvider) {
      forbidStaticApiKeys(config.workbenchProvider, `${normalizedId}.workbenchProvider`);
    }
  }
  if (config.mode === 'workbench' && !config.workbenchProvider) {
    throw new AgentControlGuardError(
      'AGENT_CONTROL_WORKBENCH_PROVIDER_REQUIRED',
      `Managed agent "${normalizedId}" uses mode "workbench" and must declare a pluggable workbenchProvider.`,
      { id: normalizedId },
    );
  }

  const piiRedactor = config.piiRedactor ?? createDefaultPiiRedactor();
  const toolsByName = new Map<string, ManagedAgentToolDefinition>();
  for (const tool of config.tools ?? []) {
    toolsByName.set(tool.name, tool);
  }
  const logicalModelName = typeof config.model === 'string' ? config.model : config.model?.name;

  const actorName = `${normalizedId}.actor.v1`;
  const approvalWorkflowName = `${normalizedId}.approval.v1`;

  // Generic Archimancy actor — works on any ActorRuntime without Rivet imports.
  const agentActor = application.actor(actorName, {
    key: type('string'),
    state: type({
      conversationId: 'string',
      status: "'idle' | 'completed' | 'awaiting_approval' | 'rejected'",
      turns: 'number.integer >= 0',
      toolCalls: 'number.integer >= 0',
      tokensUsed: 'number >= 0',
      costUsd: 'number >= 0',
      pendingApprovalId: 'string?',
    }),
    protocol: {
      sendTurn: actor.command({
        input: type({
          conversationId: 'string',
          principalScope: 'string',
          prompt: 'string',
        }),
        output: type({
          status: "'completed' | 'awaiting_approval' | 'rejected'",
          actorTurnReleased: 'boolean',
          pendingApprovalId: 'string?',
        }),
      }),
      resumeAfterApproval: actor.command({
        input: type({
          reviewId: 'string',
          approved: 'boolean',
          decidedBy: 'string',
          reason: 'string?',
        }),
        output: type({
          status: "'completed' | 'awaiting_approval' | 'rejected'",
          actorTurnReleased: 'boolean',
        }),
      }),
    },
  });

  // Generic Archimancy durable workflow — suspends on `approvalDecision` signal
  // instead of holding the actor turn open while waiting for a human decision.
  const approvalWorkflow = application.workflow(
    approvalWorkflowName,
    {
      input: type({
        reviewId: 'string',
        conversationId: 'string',
        principalScope: 'string',
        tool: 'string',
      }),
      output: type({
        reviewId: 'string',
        approved: 'boolean',
        decidedBy: 'string',
      }),
      signals: {
        approvalDecision: type({
          reviewId: 'string',
          approved: 'boolean',
          decidedBy: 'string',
          reason: 'string?',
        }),
      },
    },
    async (input: { readonly reviewId: string }) => ({
      reviewId: input.reviewId,
      approved: false,
      decidedBy: 'pending-signal',
    }),
  );

  const createController = (overrides?: {
    readonly turnExecutor?: ManagedAgentTurnExecutor;
    readonly workbenchProvider?: AgentWorkbenchProvider;
    readonly conversationSink?: ManagedAgentConversationSink;
  }): ManagedAgentController => {
    const turnExecutor = overrides?.turnExecutor ?? config.turnExecutor;
    const workbenchProvider = overrides?.workbenchProvider ?? config.workbenchProvider;
    const conversationSink = overrides?.conversationSink ?? config.conversationSink;
    if (enforceNoStaticKeys && workbenchProvider) {
      forbidStaticApiKeys(workbenchProvider, `${normalizedId}.workbenchProvider`);
    }

    interface MutableSessionState {
      conversationId: string;
      principalScope: string;
      status: 'idle' | 'completed' | 'awaiting_approval' | 'rejected';
      usage: { tokensUsed: number; costUsd: number; turns: number; toolCalls: number };
      pendingApproval?: ManagedAgentApprovalReview;
      messages: Array<{ readonly role: 'user' | 'assistant' | 'tool'; readonly content: string }>;
    }
    const sessions = new Map<string, MutableSessionState>();
    const pendingReviews = new Map<string, ManagedAgentApprovalReview>();

    const getOrCreateSession = (conversationId: string, principalScope: string): MutableSessionState => {
      const existing = sessions.get(conversationId);
      if (existing) return existing;
      const created: MutableSessionState = {
        conversationId,
        principalScope,
        status: 'idle',
        usage: { tokensUsed: 0, costUsd: 0, turns: 0, toolCalls: 0 },
        messages: [],
      };
      sessions.set(conversationId, created);
      return created;
    };

    const appendMessage = async (
      session: ReturnType<typeof getOrCreateSession>,
      role: 'user' | 'assistant' | 'tool',
      rawContent: string,
      findings: PiiRedactionFinding[],
    ): Promise<string> => {
      const redacted = piiRedactor.redactText(rawContent, `message.${role}`);
      if (redacted.findings.length > 0) findings.push(...redacted.findings);
      const entry = { role, content: redacted.text };
      session.messages.push(entry);
      await conversationSink?.appendMessage({
        conversationId: session.conversationId,
        principalScope: session.principalScope,
        role,
        content: redacted.text,
      });
      return redacted.text;
    };

    const executeLoopStep = async (
      session: ReturnType<typeof getOrCreateSession>,
      findings: PiiRedactionFinding[],
      toolExecutions: Array<{ readonly tool: string; readonly result: unknown }>,
    ): Promise<ManagedAgentRunResult> => {
      while (true) {
        assertWithinAgentBudget(config.budget, session.usage, { additionalTurns: 1 });
        session.usage.turns += 1;

        let responseText = '';
        let requestedTool: { readonly tool: string; readonly arguments: Readonly<Record<string, unknown>> } | undefined;
        let stepTokens = 0;
        let stepCostUsd = 0;

        if (config.mode === 'turn-loop') {
          if (!turnExecutor) {
            throw new AgentControlGuardError(
              'AGENT_CONTROL_INVALID_CONFIG',
              `Managed agent "${normalizedId}" in mode "turn-loop" requires a turnExecutor.`,
              { id: normalizedId },
            );
          }
          const step = await turnExecutor({
            conversationId: session.conversationId,
            principalScope: session.principalScope,
            messages: [...session.messages],
            availableTools: [...toolsByName.keys()],
            ...(logicalModelName ? { logicalModel: logicalModelName } : {}),
          });
          responseText = step.text;
          requestedTool = step.toolCall;
          stepTokens = step.tokensUsed ?? 0;
          stepCostUsd = step.costUsd ?? 0;
        } else {
          if (!workbenchProvider) {
            throw new AgentControlGuardError(
              'AGENT_CONTROL_WORKBENCH_PROVIDER_REQUIRED',
              `Managed agent "${normalizedId}" in mode "workbench" requires a workbenchProvider.`,
              { id: normalizedId },
            );
          }
          const wbSession = await workbenchProvider.startSession({
            agentId: normalizedId,
            conversationId: session.conversationId,
            principalScope: session.principalScope,
          });
          try {
            const lastUserMessage = [...session.messages].reverse().find((m) => m.role === 'user')?.content ?? '';
            const wbResult = await workbenchProvider.runTask(wbSession, {
              prompt: lastUserMessage,
              conversationId: session.conversationId,
              principalScope: session.principalScope,
            });
            responseText = wbResult.text;
            requestedTool = wbResult.requestedToolCall;
            stepTokens = wbResult.tokensUsed ?? 0;
            stepCostUsd = wbResult.costUsd ?? 0;
          } finally {
            await workbenchProvider.stopSession?.(wbSession);
          }
        }

        assertWithinAgentBudget(config.budget, session.usage, {
          additionalTokens: stepTokens,
          additionalCostUsd: stepCostUsd,
        });
        session.usage.tokensUsed += stepTokens;
        session.usage.costUsd += stepCostUsd;

        if (requestedTool) {
          const tool = toolsByName.get(requestedTool.tool);
          if (!tool) {
            throw new AgentControlGuardError(
              'AGENT_CONTROL_INVALID_CONFIG',
              `Requested unknown tool "${requestedTool.tool}" on managed agent "${normalizedId}".`,
              { tool: requestedTool.tool },
            );
          }
          const redactedArgs = piiRedactor.redactValue(requestedTool.arguments, `tool.${tool.name}.args`);
          if (redactedArgs.findings.length > 0) findings.push(...redactedArgs.findings);

          if (tool.approval === 'require-approval') {
            // Pause via durable approval workflow signal — release the actor turn IMMEDIATELY!
            const reviewId = `rev_${randomUUID().slice(0, 12)}`;
            const review: ManagedAgentApprovalReview = Object.freeze({
              reviewId,
              workflowRunId: `wf_${approvalWorkflowName}_${reviewId}`,
              agentId: normalizedId,
              conversationId: session.conversationId,
              principalScope: session.principalScope,
              tool: tool.name,
              arguments: redactedArgs.value,
              createdAt: new Date().toISOString(),
            });
            session.status = 'awaiting_approval';
            session.pendingApproval = review;
            pendingReviews.set(reviewId, review);
            return Object.freeze({
              status: 'awaiting_approval',
              mode: config.mode,
              conversationId: session.conversationId,
              actorTurnReleased: true,
              pendingApproval: review,
              usage: Object.freeze({ ...session.usage }),
              redactionFindings: Object.freeze([...findings]),
              toolExecutions: Object.freeze([...toolExecutions]),
            });
          }

          assertWithinAgentBudget(config.budget, session.usage, { additionalToolCalls: 1 });
          session.usage.toolCalls += 1;
          const rawResult = await tool.execute(redactedArgs.value, {
            conversationId: session.conversationId,
            principalScope: session.principalScope,
          });
          const redactedResult = piiRedactor.redactValue(rawResult, `tool.${tool.name}.result`);
          if (redactedResult.findings.length > 0) findings.push(...redactedResult.findings);
          toolExecutions.push({ tool: tool.name, result: redactedResult.value });
          await appendMessage(session, 'tool', JSON.stringify({ tool: tool.name, result: redactedResult.value }), findings);
          if (config.mode === 'turn-loop') {
            continue;
          }
        }

        const safeAssistantText = await appendMessage(session, 'assistant', responseText, findings);
        session.status = 'completed';
        delete session.pendingApproval;
        return Object.freeze({
          status: 'completed',
          mode: config.mode,
          conversationId: session.conversationId,
          responseText: safeAssistantText,
          actorTurnReleased: true,
          usage: Object.freeze({ ...session.usage }),
          redactionFindings: Object.freeze([...findings]),
          toolExecutions: Object.freeze([...toolExecutions]),
        });
      }
    };

    const runTurn = async (input: ManagedAgentRunInput): Promise<ManagedAgentRunResult> => {
      if (enforceNoStaticKeys) {
        forbidStaticApiKeys(input.metadata, `${normalizedId}.input.metadata`);
      }
      if (config.respectModelUseForbidden !== false) {
        assertModelUseAllowed(input.subjects, `${normalizedId}.input.subjects`);
        assertModelUseAllowed(input.metadata, `${normalizedId}.input.metadata`);
      }
      assertAgentQualified(config.qualification, input.qualification);

      const session = getOrCreateSession(input.conversationId, input.principalScope);
      const findings: PiiRedactionFinding[] = [];
      const toolExecutions: Array<{ readonly tool: string; readonly result: unknown }> = [];
      await appendMessage(session, 'user', input.prompt, findings);
      return executeLoopStep(session, findings, toolExecutions);
    };

    // The decider is the principal admitted for the calling handler. A decision
    // delivered outside an admitted handler, or by an unauthenticated
    // principal, has no decider and is refused before the review is consumed.
    const admittedDecider = (reviewId: string): string => {
      const principal = currentApplicationInvocationAdmission()?.principal;
      if (!principal || principal.kind === 'anonymous' || principal.kind === 'pre-authentication-flow' || principal.kind === 'oauth-authorization-flow') {
        throw new AgentControlGuardError(
          'AGENT_CONTROL_APPROVAL_REQUIRED',
          `Approval review "${reviewId}" can only be decided from an admitted handler by an authenticated principal; the decider is that principal.`,
          { reviewId },
        );
      }
      return principal.id;
    };

    const deliverApprovalSignal = async (
      decision: ManagedAgentApprovalDecision,
    ): Promise<ManagedAgentRunResult> => {
      const decidedBy = admittedDecider(decision.reviewId);
      const review = pendingReviews.get(decision.reviewId);
      if (!review) {
        throw new AgentControlGuardError(
          'AGENT_CONTROL_APPROVAL_REQUIRED',
          `Unknown or already settled approval review "${decision.reviewId}".`,
          { reviewId: decision.reviewId },
        );
      }
      const session = sessions.get(review.conversationId);
      if (!session) {
        throw new AgentControlGuardError(
          'AGENT_CONTROL_APPROVAL_REQUIRED',
          `Conversation "${review.conversationId}" not found for approval review "${decision.reviewId}".`,
          { reviewId: decision.reviewId, conversationId: review.conversationId },
        );
      }
      pendingReviews.delete(decision.reviewId);
      delete session.pendingApproval;

      const findings: PiiRedactionFinding[] = [];
      const toolExecutions: Array<{ readonly tool: string; readonly result: unknown }> = [];

      if (!decision.approved) {
        session.status = 'rejected';
        const note = decision.reason?.trim() || `Tool "${review.tool}" rejected by ${decidedBy}.`;
        const safeText = await appendMessage(session, 'assistant', note, findings);
        return Object.freeze({
          status: 'rejected',
          mode: config.mode,
          conversationId: session.conversationId,
          responseText: safeText,
          actorTurnReleased: true,
          decision: Object.freeze({ reviewId: decision.reviewId, approved: false, decidedBy }),
          usage: Object.freeze({ ...session.usage }),
          redactionFindings: Object.freeze([...findings]),
          toolExecutions: Object.freeze([]),
        });
      }

      const tool = toolsByName.get(review.tool);
      if (!tool) {
        throw new AgentControlGuardError(
          'AGENT_CONTROL_INVALID_CONFIG',
          `Approved tool "${review.tool}" is no longer registered.`,
          { tool: review.tool },
        );
      }
      assertWithinAgentBudget(config.budget, session.usage, { additionalToolCalls: 1 });
      session.usage.toolCalls += 1;
      const approvalDigest = computeApplicationApprovalResponseDigest({
        reviewId: decision.reviewId,
        approved: true,
        decidedBy,
        tool: review.tool,
      });
      const rawResult = await tool.execute(review.arguments, {
        conversationId: session.conversationId,
        principalScope: session.principalScope,
        approvalDigest,
        decidedBy,
      });
      const redactedResult = piiRedactor.redactValue(rawResult, `tool.${tool.name}.result`);
      if (redactedResult.findings.length > 0) findings.push(...redactedResult.findings);
      toolExecutions.push({ tool: tool.name, result: redactedResult.value });
      await appendMessage(
        session,
        'tool',
        JSON.stringify({ tool: tool.name, approvedBy: decidedBy, result: redactedResult.value }),
        findings,
      );

      const settled = Object.freeze({ reviewId: decision.reviewId, approved: true, decidedBy });
      if (config.mode === 'turn-loop' && turnExecutor) {
        return Object.freeze({ ...(await executeLoopStep(session, findings, toolExecutions)), decision: settled });
      }

      session.status = 'completed';
      const summary = await appendMessage(
        session,
        'assistant',
        `Approved tool "${tool.name}" completed.`,
        findings,
      );
      return Object.freeze({
        status: 'completed',
        mode: config.mode,
        conversationId: session.conversationId,
        responseText: summary,
        actorTurnReleased: true,
        decision: settled,
        usage: Object.freeze({ ...session.usage }),
        redactionFindings: Object.freeze([...findings]),
        toolExecutions: Object.freeze(toolExecutions),
      });
    };

    const getSession = (conversationId: string): ManagedAgentSessionState | undefined => {
      const session = sessions.get(conversationId);
      if (!session) return undefined;
      return Object.freeze({
        conversationId: session.conversationId,
        principalScope: session.principalScope,
        status: session.status,
        usage: Object.freeze({ ...session.usage }),
        ...(session.pendingApproval ? { pendingApproval: session.pendingApproval } : {}),
        messages: Object.freeze([...session.messages]),
      });
    };

    return Object.freeze({
      runTurn,
      deliverApprovalSignal,
      getSession,
    });
  };

  return Object.freeze({
    id: normalizedId,
    mode: config.mode,
    actorName,
    approvalWorkflowName,
    actor: agentActor,
    approvalWorkflow,
    piiRedactor,
    createController,
  });
}
