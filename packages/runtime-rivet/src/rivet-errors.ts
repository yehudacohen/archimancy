const actorNotFoundMessagePattern = /\b(?:actor\s+not\s+found|actor\.not_found|actor_not_found)\b/iu;
const actorMissingMessagePattern = /\bactor\b.*(?:not\s+found|does\s+not\s+exist|was\s+destroyed)|actor\.not_found|actor_not_found/iu;

/**
 * Identifies Rivet actor-not-found errors returned when an older workflow actor
 * was evicted/destroyed or has not been materialized yet.
 *
 * Excludes namespace, pool, and runner 404s as well as all 5xx, auth, and
 * network failures so real infrastructure errors continue to propagate.
 */
export function isRivetActorNotFoundError(cause: unknown): boolean {
  let current: unknown = cause;
  for (let depth = 0; depth < 6 && current !== null && typeof current === 'object'; depth += 1) {
    const group = Reflect.get(current, 'group');
    const code = Reflect.get(current, 'code');
    const status = Reflect.get(current, 'statusCode') ?? Reflect.get(current, 'status');
    const message = Reflect.get(current, 'message');
    if (group === 'namespace' || group === 'pool' || group === 'runner') {
      return false;
    }
    if (
      group === 'actor'
      && (code === 'not_found' || (typeof code === 'string' && code.startsWith('destroyed_')))
    ) {
      return true;
    }
    if (code === 'actor.not_found' || code === 'actor_not_found') {
      return true;
    }
    if (
      status === 404
      && (
        group === 'actor'
        || code === 'not_found'
        || (typeof message === 'string' && actorMissingMessagePattern.test(message))
      )
    ) {
      return true;
    }
    if (typeof message === 'string' && actorNotFoundMessagePattern.test(message)) {
      return true;
    }
    current = Reflect.get(current, 'cause');
  }
  return false;
}

const actionNotFoundMessagePattern = /\baction\s+\S+\s+not\s+found\b|\baction_not_found\b|\baction\.action_not_found\b|\baction\.not_found\b/iu;

/**
 * Identifies Rivet `action_not_found` errors returned during rolling upgrades
 * when a caller invokes a newly added optional actor action against a resident
 * actor hosted on an older runner version.
 *
 * Excludes namespace, pool, and runner errors so infrastructure failures
 * never silently trigger legacy fallbacks.
 */
export function isRivetActionNotFoundError(cause: unknown): boolean {
  const seen = new Set<object>();
  let current: unknown = cause;
  for (let depth = 0; depth < 6 && current !== null && typeof current === 'object'; depth += 1) {
    if (seen.has(current)) break;
    seen.add(current);
    const group = Reflect.get(current, 'group');
    const code = Reflect.get(current, 'code');
    const status = Reflect.get(current, 'statusCode') ?? Reflect.get(current, 'status');
    const message = Reflect.get(current, 'message');
    if (group === 'namespace' || group === 'pool' || group === 'runner') {
      return false;
    }
    if (group === 'action' && code === 'action_not_found') {
      return true;
    }
    if (code === 'action_not_found' || code === 'action.not_found' || code === 'action.action_not_found') {
      return true;
    }
    if (
      (group === 'action' || status === 404)
      && typeof message === 'string'
      && actionNotFoundMessagePattern.test(message)
    ) {
      return true;
    }
    current = Reflect.get(current, 'cause');
  }
  return false;
}

/**
 * Identifies Rivet actor teardown / closed-database errors emitted when an actor
 * is already stopping, being destroyed, or has closed its SQLite handle.
 */
export function isRivetActorClosingError(cause: unknown): boolean {
  const seen = new Set<object>();
  let current: unknown = cause;
  for (let depth = 0; depth < 6 && current !== null && typeof current === 'object'; depth += 1) {
    if (seen.has(current)) break;
    seen.add(current);
    const group = Reflect.get(current, 'group');
    const code = Reflect.get(current, 'code');
    const message = Reflect.get(current, 'message');
    if (group === 'namespace' || group === 'pool' || group === 'runner') {
      return false;
    }
    if (
      group === 'actor'
      && (
        code === 'stopping'
        || code === 'destroying'
        || code === 'not_found'
        || (typeof code === 'string' && code.startsWith('destroyed_'))
      )
    ) {
      return true;
    }
    if (typeof message === 'string' && /\b(?:Database is closed|Actor stopping|actor\/(?:stopping|destroying))\b/iu.test(message)) {
      return true;
    }
    current = Reflect.get(current, 'cause');
  }
  return false;
}
