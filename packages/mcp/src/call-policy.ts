import { createHash } from 'node:crypto';
import {
  type ApplicationApprovalPath,
  type ApplicationIdentityReference,
  type ApplicationMcpRateLimitPolicy,
  type ApplicationOperationId,
  applicationMcpRateLimitProblem,
  canonicalJsonV1String,
  type JsonValue,
} from '@archimancy/core';

export type { ApplicationMcpRateLimit, ApplicationMcpRateLimitPolicy } from '@archimancy/core';

export const applicationMcpDefaultRateLimits: ApplicationMcpRateLimitPolicy = Object.freeze({
  anonymous: Object.freeze({ limit: 60, windowSeconds: 60 }),
  principal: Object.freeze({ limit: 120, windowSeconds: 60 }),
  client: Object.freeze({ limit: 600, windowSeconds: 60 }),
});

export type ApplicationMcpRateLimitScope = keyof ApplicationMcpRateLimitPolicy;

export type ApplicationMcpRateLimitDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly scope: ApplicationMcpRateLimitScope; readonly retryAfterSeconds: number };

export interface ApplicationMcpRateLimiter {
  /** Spends one call from every key, or none when any key is exhausted. */
  take(keys: readonly { readonly scope: ApplicationMcpRateLimitScope; readonly key: string }[]): ApplicationMcpRateLimitDecision;
}

/**
 * A fixed-window limiter held in this process. Memory is bounded: expired
 * windows are dropped first, then the oldest keys.
 */
export function createApplicationMcpRateLimiter(
  policy: ApplicationMcpRateLimitPolicy = applicationMcpDefaultRateLimits,
  options: { readonly maximumKeys?: number; readonly clock?: () => number } = {},
): ApplicationMcpRateLimiter {
  const problem = applicationMcpRateLimitProblem(policy);
  if (problem) throw new RangeError(problem);
  const maximumKeys = options.maximumKeys ?? 10_000;
  if (!Number.isSafeInteger(maximumKeys) || maximumKeys < 1) throw new RangeError('maximumKeys must be a positive integer.');
  const now = options.clock ?? Date.now;
  const windows = new Map<string, { readonly resetAt: number; used: number }>();
  const evict = (at: number) => {
    for (const [key, window] of windows) if (window.resetAt <= at) windows.delete(key);
    while (windows.size >= maximumKeys) {
      const oldest = windows.keys().next().value;
      if (oldest === undefined) break;
      windows.delete(oldest);
    }
  };
  return {
    take(keys) {
      const at = now();
      const current = keys.map(({ scope, key }) => {
        const id = `${scope}\0${key}`;
        const window = windows.get(id);
        return { scope, id, window: window && window.resetAt > at ? window : undefined };
      });
      for (const { scope, window } of current) {
        if (window && window.used >= policy[scope].limit) {
          return { allowed: false, scope, retryAfterSeconds: Math.max(1, Math.ceil((window.resetAt - at) / 1000)) };
        }
      }
      for (const { scope, id, window } of current) {
        if (window) {
          window.used += 1;
          continue;
        }
        windows.delete(id);
        if (windows.size >= maximumKeys) evict(at);
        windows.set(id, { resetAt: at + policy[scope].windowSeconds * 1000, used: 1 });
      }
      return { allowed: true };
    },
  };
}

export type ApplicationMcpCallOutcome =
  | 'started'
  | 'complete'
  | 'tool-error'
  | 'approval-required'
  | 'approval-refused'
  | 'denied'
  | 'rate-limited'
  | 'failed';

/** One tool call, as recorded for the people it acted for. Arguments are kept only as a digest. */
export interface ApplicationMcpCallAuditRecord {
  readonly id: string;
  readonly occurredAt: string;
  readonly server: { readonly id: string; readonly name: string; readonly version: string };
  readonly tool: string;
  readonly operation?: { readonly id: ApplicationOperationId; readonly version: string };
  readonly catalogRevision?: string;
  /** The person (or workload) the call acted for; absent for anonymous calls. */
  readonly onBehalfOf?: ApplicationIdentityReference;
  readonly principalId?: string;
  /** The authority revision the caller was admitted under. */
  readonly authorityRevision?: string;
  /** The OAuth client that made the call. */
  readonly clientId?: string;
  readonly argumentsDigest: string;
  readonly correlationId: string;
  readonly outcome: ApplicationMcpCallOutcome;
  /** An explicit per-call opt-in. Analytics reads only this version and tool name. */
  readonly analyticsConsentVersion?: string;
  /** The reason code of a refused or failed call. */
  readonly reason?: string;
  readonly approval?: { readonly path: ApplicationApprovalPath; readonly reviewId?: string; readonly policyId?: string };
}

export interface ApplicationMcpCallAudit {
  record(record: ApplicationMcpCallAuditRecord): Promise<void>;
}

/** sha256 of the canonical JSON arguments. */
export function applicationMcpArgumentsDigest(args: JsonValue): string {
  return `sha256:${createHash('sha256').update(canonicalJsonV1String(args)).digest('hex')}`;
}
