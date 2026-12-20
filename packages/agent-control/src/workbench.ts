export interface AgentWorkbenchSession {
  readonly sessionId: string;
  readonly providerId: string;
  readonly workspacePath?: string;
  readonly createdAt: string;
}

export interface AgentWorkbenchTaskInput {
  readonly prompt: string;
  readonly conversationId: string;
  readonly principalScope: string;
  readonly metadata?: Readonly<Record<string, unknown>>;
}

export interface AgentWorkbenchTaskResult {
  readonly text: string;
  readonly tokensUsed?: number;
  readonly costUsd?: number;
  readonly artifacts?: ReadonlyArray<{
    readonly path: string;
    readonly summary?: string;
  }>;
  readonly requestedToolCall?: {
    readonly tool: string;
    readonly arguments: Readonly<Record<string, unknown>>;
  };
}

/**
 * Vendor-neutral workbench provider contract for `mode: 'workbench'` managed
 * agents. Concrete runtime providers are bound by deployment profiles rather
 * than hardcoded in application code.
 */
export interface AgentWorkbenchProvider {
  readonly id: string;
  readonly credentials?: {
    readonly secretRef: string;
  };
  startSession(input: {
    readonly agentId: string;
    readonly conversationId: string;
    readonly principalScope: string;
  }): Promise<AgentWorkbenchSession>;
  runTask(
    session: AgentWorkbenchSession,
    task: AgentWorkbenchTaskInput,
  ): Promise<AgentWorkbenchTaskResult>;
  stopSession?(session: AgentWorkbenchSession): Promise<void>;
}
