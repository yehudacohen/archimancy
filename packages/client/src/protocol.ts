export type ApplicationSnapshotResumeCapability = 'atomicSnapshotResume' | 'resumableInvalidation' | 'resetOnly' | 'unsupported';

export type ApplicationQueryProtocolVersion = 'archimancy.query/v1alpha1' | 'query/v1';
export type ApplicationQueryMultiplexProtocolVersion = 'archimancy.query-multiplex/v1alpha1' | 'query-multiplex/v1';

export interface ApplicationQuerySnapshot<TValue = unknown> {
  readonly kind: 'snapshot';
  readonly protocol: ApplicationQueryProtocolVersion;
  readonly query: string;
  readonly inputKey: string;
  readonly value: TValue;
  readonly cursor: string;
  readonly capability: ApplicationSnapshotResumeCapability;
  /** The admitted snapshot has no live subscription. Omitted for streaming clients and older gateways. */
  readonly subscriptionBehavior?: 'unsupported';
  readonly generatedAt: string;
}

export type ApplicationQueryEvent = ApplicationQueryInvalidateEvent | ApplicationQueryResetEvent | ApplicationQueryKeepAliveEvent;

export interface ApplicationQueryInvalidateEvent {
  readonly kind: 'invalidate';
  readonly protocol: ApplicationQueryProtocolVersion;
  readonly id: string;
  /** Monotonic sequence of the authoritative provider change cursor. */
  readonly sequence: number;
  readonly query: string;
  readonly cursor: string;
  readonly models: readonly string[];
}

export interface ApplicationQueryResetEvent {
  readonly kind: 'reset';
  readonly protocol: ApplicationQueryProtocolVersion;
  readonly id: string;
  readonly query: string;
  readonly reason: 'cursorExpired' | 'cursorInvalid' | 'contextChanged' | 'authorizationChanged' | 'queryVersionChanged' | 'retentionGap' | 'providerReset';
}

export interface ApplicationQueryKeepAliveEvent {
  readonly kind: 'keepalive';
  readonly protocol: ApplicationQueryProtocolVersion;
  readonly id: string;
  /** Latest monotonic sequence observed by the authoritative provider. */
  readonly sequence: number;
  readonly query: string;
  readonly cursor: string;
}

export interface ApplicationQueryTransport {
  snapshot<TInput, TValue>(query: string, input: TInput, options?: { readonly signal?: AbortSignal }): Promise<ApplicationQuerySnapshot<TValue>>;
  subscribe<TInput>(query: string, input: TInput, cursor: string, options: { readonly signal: AbortSignal; readonly onEvent: (event: ApplicationQueryEvent) => void; readonly onError: (error: Error) => void }): void | Promise<void>;
}

/** One logical query subscription carried by the shared browser SSE stream. */
export interface ApplicationQueryMultiplexSubscription {
  readonly id: string;
  readonly query: string;
  readonly input: unknown;
  readonly cursor: string;
}

/** Wire frames emitted by the bounded query-multiplex endpoint. */
export type ApplicationQueryMultiplexFrame = ApplicationQueryMultiplexEventFrame | ApplicationQueryMultiplexErrorFrame;

export interface ApplicationQueryMultiplexEventFrame {
  readonly protocol: ApplicationQueryMultiplexProtocolVersion;
  readonly kind: 'event';
  readonly subscriptionId: string;
  readonly event: ApplicationQueryEvent;
}

export interface ApplicationQueryMultiplexErrorFrame {
  readonly protocol: ApplicationQueryMultiplexProtocolVersion;
  readonly kind: 'error';
  readonly subscriptionId: string;
  readonly error: 'forbidden' | 'subscription_limit' | 'projection_unavailable' | 'query_budget_exceeded' | 'invalid_request' | 'not_found' | 'internal_error';
  readonly retryAfterSeconds?: number;
}

/**
 * A deterministic refusal from the command's database: a constraint or
 * privilege violation that a retry would repeat. Names only schema objects.
 */
export interface ApplicationCommandDatabaseRefusal {
  readonly reason: 'unique_violation' | 'foreign_key_violation' | 'check_violation' | 'not_null_violation' | 'exclusion_violation' | 'permission_denied';
  readonly sqlState: string;
  readonly constraint?: string;
  readonly table?: string;
  readonly column?: string;
}

export type ApplicationCommandFailure =
  | { readonly code: 'processing_failed' | 'authorization_denied'; readonly attempts?: number }
  | { readonly code: 'database_refused'; readonly attempts?: number; readonly refusal: ApplicationCommandDatabaseRefusal };

export interface ApplicationCommandProgress {
  readonly protocol: 'archimancy.command/v1alpha1';
  readonly command: string;
  readonly commandId: string;
  readonly correlationId: string;
  readonly transport: 'idle' | 'submitting' | 'acknowledged' | 'failed';
  readonly durableResult: 'unknown' | 'pending' | 'succeeded' | 'rejected' | 'failed';
  readonly progressCursor?: string;
  readonly output?: unknown;
  readonly rejection?: { readonly name: string; readonly payload: unknown };
  readonly failure?: ApplicationCommandFailure;
  readonly modelRevision?: string;
  readonly workflow?: 'notStarted' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'cancelled';
  readonly reconciliation?: 'notObserved' | 'progressing' | 'ready' | 'failed';
}

export interface ApplicationCommandSubmission extends ApplicationCommandProgress {
  readonly transport: 'acknowledged';
  readonly durableResult: 'unknown' | 'pending';
  readonly progressCursor: string;
}

export interface ApplicationCommandTransport {
  submit<TInput>(command: string, input: TInput, options: { readonly commandId: string; readonly idempotencyKey: string; readonly expectedRevision?: string; readonly signal?: AbortSignal }): Promise<ApplicationCommandSubmission>;
  /** Submits a command and waits up to `waitMs` for its durable typed receipt in one HTTP round-trip. */
  execute?<TInput>(command: string, input: TInput, options: { readonly commandId: string; readonly idempotencyKey: string; readonly expectedRevision?: string; readonly waitMs?: number; readonly signal?: AbortSignal }): Promise<ApplicationCommandProgress>;
  progress(command: string, cursor: string, options?: { readonly signal?: AbortSignal }): Promise<ApplicationCommandProgress>;
  /** Point reconciliation for a submission whose acknowledgement and progress cursor were lost. */
  reconcile?(command: string, identity: { readonly commandId: string; readonly idempotencyKey: string }, options?: { readonly signal?: AbortSignal }): Promise<ApplicationCommandProgress>;
}
