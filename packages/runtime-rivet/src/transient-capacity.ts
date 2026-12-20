/**
 * Classifies Rivet engine capacity and availability refusals: failures that
 * say "the engine could not take this work right now", not "this work is
 * wrong". Callers retry them later with backoff instead of spending the
 * author's retry budget. This module has no runtime imports so every Rivet
 * runtime module can use it without an import cycle.
 */

const RETRY_AFTER_MS_TEXT_PATTERN = /(?:retry_after_ms\s*=\s*(\d+)|retry\s+after\s+(\d+)\s*ms)/iu;

/** Message prefix of {@link RivetEventLogDescribeTimeoutError}; stable across process boundaries. */
export const rivetEventLogDescribeTimeoutPrefix = 'archimancy-eventlog-describe-timeout:';

/**
 * A Rivet event-log stream `describe()` that did not answer within its
 * deadline. The stream actor or the engine storage behind it is slow or
 * restarting; the same call succeeds later.
 */
export class RivetEventLogDescribeTimeoutError extends Error {
  readonly transientCapacity = true;

  constructor(readonly stream: string, readonly timeoutMs: number) {
    super(`${rivetEventLogDescribeTimeoutPrefix} Rivet event-log stream ${stream} describe timed out after ${timeoutMs}ms.`);
    this.name = 'RivetEventLogDescribeTimeoutError';
  }
}

/**
 * Extracts a server-provided `retry_after_ms` hint from a Rivet error's
 * metadata, message/reason string (for example `envoy.connect_unavailable;retry_after_ms=100`
 * or `retry after 100 ms`), or nested cause chain, if present and finite.
 */
export function rivetRetryAfterHintMs(cause: unknown): number | undefined {
  return retryAfterHint(cause, true);
}

/**
 * `includeDirect` also reads a plain `retryAfterMs` property, which errors
 * outside Rivet may carry too; classification reads only Rivet's own forms.
 */
function retryAfterHint(cause: unknown, includeDirect: boolean): number | undefined {
  let current: unknown = cause;
  for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth += 1) {
    if (typeof current === 'string') {
      return retryAfterFromText(current);
    }
    if (typeof current !== 'object') break;
    const metadata = Reflect.get(current, 'metadata');
    if (metadata && typeof metadata === 'object') {
      const hint = Reflect.get(metadata, 'retry_after_ms');
      if (typeof hint === 'number' && Number.isFinite(hint) && hint >= 0) {
        return hint;
      }
    }
    const direct = includeDirect ? Reflect.get(current, 'retryAfterMs') : undefined;
    if (typeof direct === 'number' && Number.isFinite(direct) && direct >= 0) {
      return direct;
    }
    for (const field of ['reason', 'message'] as const) {
      const text = Reflect.get(current, field);
      if (typeof text === 'string') {
        const parsed = retryAfterFromText(text);
        if (parsed !== undefined) return parsed;
      }
    }
    const next = Reflect.get(current, 'cause');
    if (next === current) break;
    current = next;
  }
  return undefined;
}

function retryAfterFromText(text: string): number | undefined {
  const match = RETRY_AFTER_MS_TEXT_PATTERN.exec(text);
  const raw = match?.[1] ?? match?.[2];
  if (raw === undefined) return undefined;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : undefined;
}

/** Structured Rivet error codes that mean the engine refused or could not place the work yet. */
const TRANSIENT_RIVET_CODES: ReadonlySet<string> = new Set([
  'overloaded',
  'command_capacity',
  'no_responders',
  'request_deadline_exceeded',
  'service_unavailable',
  'connect_unavailable',
  'connect_overloaded',
  'actor_ready_timeout',
]);

/**
 * Engine refusal texts. Each is specific to the Rivet engine or to this
 * package; generic words such as "timeout" or "unavailable" are deliberately
 * absent so an application's own failures keep their declared retry policy.
 */
const TRANSIENT_RIVET_TEXT_PATTERN =
  /(?:\boverloaded:|\bcommand_capacity\b|\bno_responders\b|envoy selection failed|\bconnect_unavailable\b|\bconnect_overloaded\b|archimancy-eventlog-describe-timeout:|^HTTP request error: Request failed:)/u;

/**
 * True when a failure is a Rivet engine capacity or availability refusal:
 * a storage overload (`command_capacity` and its kin), a request the engine
 * shed with a retry hint, a pool with no connected node yet
 * (`no_responders`, `envoy selection failed`), a close with code 1013
 * (try again later), an event-log describe that timed out, or the Rivet
 * client failing to reach the engine at all (`HTTP request error: Request
 * failed: ...`, thrown only when the transport call itself threw, as while the
 * engine restarts during a deploy).
 */
export function isTransientRivetCapacityError(cause: unknown): boolean {
  if (retryAfterHint(cause, false) !== undefined) return true;
  let current: unknown = cause;
  for (let depth = 0; depth < 6 && current !== undefined && current !== null; depth += 1) {
    if (typeof current === 'string') return TRANSIENT_RIVET_TEXT_PATTERN.test(current);
    if (typeof current !== 'object') return false;
    if (current instanceof RivetEventLogDescribeTimeoutError || Reflect.get(current, 'transientCapacity') === true) {
      return true;
    }
    const code = Reflect.get(current, 'code');
    if (code === 1013 || code === '1013' || (typeof code === 'string' && TRANSIENT_RIVET_CODES.has(code))) {
      return true;
    }
    for (const field of ['reason', 'message'] as const) {
      const value = Reflect.get(current, field);
      if (typeof value === 'string' && TRANSIENT_RIVET_TEXT_PATTERN.test(value)) return true;
    }
    const next = Reflect.get(current, 'cause');
    if (next === current) break;
    current = next;
  }
  return false;
}
