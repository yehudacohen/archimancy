import { createHash } from 'node:crypto';
import type {
  ApplicationAgentHarnessCancellationRequest,
  ApplicationAgentHarnessEvent,
  ApplicationAgentHarnessProvider,
  ApplicationAgentHarnessRequest,
  ApplicationAgentHarnessResult,
} from '@archimancy/code-agent';
import { bindCodeAgentProviderRuntime } from '@archimancy/code-agent/runtime-contract';
import type { JsonObject } from '@archimancy/core';
import type { PiWorkbenchRunRequest, PiWorkbenchRunSummary } from './types.js';

export interface RivetPiWorkbenchActorHandle {
  run(request: PiWorkbenchRunRequest): Promise<PiWorkbenchRunSummary>;
  cancel(runId: string): Promise<{ readonly status: 'cancelled' | 'alreadyTerminal' }>;
}

export interface RivetPiAgentHarnessProviderOptions {
  readonly mode?: 'deterministic' | 'live';
  readonly provider?: string;
  readonly resolveWorkbench: (key: {
    readonly workspace: string;
    readonly runId: string;
  }) => RivetPiWorkbenchActorHandle | Promise<RivetPiWorkbenchActorHandle>;
  readonly runtimeEnv?: Readonly<Record<string, string>>;
}

/**
 * Adapts a keyed Rivet Pi workbench actor behind `@archimancy/code-agent`'s
 * provider-neutral `ApplicationAgentHarnessProvider` contract (`AgentHarness`).
 *
 * Guarantees:
 * - Validates protocol version, run identity, fencing token, workspace lease, and deadline before dispatch.
 * - Reattaches retries to the exact same keyed Rivet Pi actor and idempotent `requestId: input.runId`.
 * - Emits normalized, Secret-safe receipts (`fencingTokenDigest`, zero credentials/tokens).
 */
export function createRivetPiAgentHarnessProvider(
  options: RivetPiAgentHarnessProviderOptions,
): ApplicationAgentHarnessProvider {
  const providerName = options.provider ?? 'rivet-pi';
  const mode = options.mode ?? 'live';

  const implementation: ApplicationAgentHarnessProvider = {
    provider: providerName,
    kind: 'agent-harness-rivet-pi',
    mode,
    async run(input: ApplicationAgentHarnessRequest): Promise<ApplicationAgentHarnessResult> {
      validateHarnessRequest(input);
      const handle = await options.resolveWorkbench({
        workspace: input.workspace.workspace,
        runId: input.runId,
      });

      const summary = await handle.run({
        runId: input.runId,
        requestId: input.runId,
        prompt: input.instruction,
      });

      const status = summary.status === 'completed'
        ? 'completed'
        : summary.status === 'cancelled'
          ? 'cancelled'
          : 'failed';

      const events: ApplicationAgentHarnessEvent[] = [
        {
          sequence: 1,
          type: 'status',
          payload: {
            state: status,
            turns: summary.turns,
            totalTokens: summary.totalTokens,
            evidenceCount: summary.evidenceIds.length,
            ...(summary.refusalCode ? { refusalCode: summary.refusalCode } : {}),
          },
        },
      ];
      if (summary.text !== undefined) {
        events.push({
          sequence: 2,
          type: 'message',
          payload: { text: summary.text },
        });
      }

      const receipt: JsonObject = {
        provider: providerName,
        kind: 'agent-harness-rivet-pi',
        fencingTokenDigest: sha256Digest(input.fencingToken),
        turns: summary.turns,
        inputTokens: summary.inputTokens,
        outputTokens: summary.outputTokens,
        totalTokens: summary.totalTokens,
        costMicrounits: summary.costMicrounits,
        evidenceIds: [...summary.evidenceIds],
        ...(summary.submissionId !== undefined ? { submissionId: summary.submissionId } : {}),
        ...(summary.refusalCode ? { refusalCode: summary.refusalCode } : {}),
        ...(summary.reason ? { reason: summary.reason } : {}),
      };

      return Object.freeze({
        apiVersion: 'archimancy.agentHarnessResult/v1alpha1' as const,
        runId: input.runId,
        sessionId: `rivet-pi:${input.workspace.workspace}:${input.runId}`,
        status,
        events: Object.freeze(events),
        changes: Object.freeze([]),
        summary: summary.text ?? summary.reason ?? `Rivet Pi workbench run ${status}.`,
        receipt: Object.freeze(receipt),
      });
    },

    async cancel(
      input: ApplicationAgentHarnessCancellationRequest,
    ): Promise<{ readonly status: 'cancelled' | 'alreadyTerminal' }> {
      boundedText(input.runId, 'runId', 1, 500);
      boundedText(input.fencingToken, 'fencingToken', 1, 500);
      boundedText(input.workspace, 'workspace', 1, 500);
      const handle = await options.resolveWorkbench({
        workspace: input.workspace,
        runId: input.runId,
      });
      return handle.cancel(input.runId);
    },
  };

  return bindCodeAgentProviderRuntime(implementation, 'harness', {
    env: {
      ARCHIMANCY_AGENT_HARNESS_KIND: 'rivet-pi',
      ...(options.runtimeEnv ?? {}),
    },
  });
}

function validateHarnessRequest(input: ApplicationAgentHarnessRequest): void {
  if (input.apiVersion !== 'archimancy.agentHarnessRun/v1alpha1') {
    throw new Error('Agent harness request protocol is unsupported.');
  }
  boundedText(input.runId, 'runId', 1, 500);
  boundedText(input.fencingToken, 'fencingToken', 1, 500);
  boundedText(input.instruction, 'instruction', 1, 20_000);
  if (Number.isNaN(Date.parse(input.deadline))) {
    throw new Error('Agent harness deadline must be an ISO timestamp.');
  }
  if (
    input.workspace.apiVersion !== 'archimancy.codeWorkspaceLease/v1alpha1'
    || input.workspace.runId !== input.runId
    || input.workspace.fencingToken !== input.fencingToken
  ) {
    throw new Error('Agent harness workspace lease does not match runId and fencingToken.');
  }
}

function boundedText(value: unknown, label: string, minimum: number, maximum: number): string {
  if (typeof value !== 'string') throw new Error(`Agent harness ${label} must be a string.`);
  const trimmed = value.trim();
  if (trimmed.length < minimum || trimmed.length > maximum) {
    throw new Error(`Agent harness ${label} must be between ${minimum} and ${maximum} characters.`);
  }
  return trimmed;
}

function sha256Digest(value: string): `sha256:${string}` {
  return `sha256:${createHash('sha256').update(value, 'utf8').digest('hex')}`;
}
