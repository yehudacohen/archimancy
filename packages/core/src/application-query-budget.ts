/**
 * A query ran past its declared execution budget. Every query gateway (the generated Local and native gateways and
 * the Kubernetes gateway) answers it with the same typed 503, so clients retry it rather than treat it as a fault.
 */
export class ApplicationQueryBudgetExceededError extends Error {
  readonly code = 'ARCHIMANCY_QUERY_BUDGET_EXCEEDED';
  readonly budget: ApplicationQueryBudgetKind;
  /** The declared limit: milliseconds for `timeoutMs`, a row count for `maxRows`, a byte count for `maxResultBytes`. */
  readonly limit: number;
  /** The measured size for `maxRows` and `maxResultBytes`; absent for a timeout. */
  readonly observed?: number;
  /** Set only for `timeoutMs`, kept for callers that read the millisecond limit. */
  readonly limitMs?: number;
  constructor(readonly query: string, readonly operation: 'snapshot' | 'invoke', limit: number, budget: ApplicationQueryBudgetKind = 'timeoutMs', observed?: number) {
    super(budget === 'timeoutMs'
      ? `Application query ${query} ${operation} exceeded its ${limit}ms execution budget.`
      : `Application query ${query} returned ${observed} ${budget === 'maxRows' ? 'rows' : 'bytes'}, exceeding ${budget} ${limit}.`);
    this.name = 'ApplicationQueryBudgetExceededError';
    this.budget = budget;
    this.limit = limit;
    if (observed !== undefined) this.observed = observed;
    if (budget === 'timeoutMs') this.limitMs = limit;
  }
}

/** The declared query budget that was exceeded. */
export type ApplicationQueryBudgetKind = 'timeoutMs' | 'maxRows' | 'maxResultBytes';

/** The 503 body for an exceeded query budget, with `retry-after: 1`. */
export function applicationQueryBudgetExceededResponse(error: ApplicationQueryBudgetExceededError): { readonly status: 503; readonly headers: Readonly<Record<string, string>>; readonly body: Readonly<Record<string, string | number>> } {
  return Object.freeze({
    status: 503,
    headers: Object.freeze({ 'retry-after': '1' }),
    body: Object.freeze({ error: 'query_budget_exceeded', query: error.query, operation: error.operation, budget: error.budget, ...(error.limitMs === undefined ? { limit: error.limit } : { limitMs: error.limitMs }) }),
  });
}
