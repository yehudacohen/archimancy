import { isApplicationTaskOperationAuthorityError, isApplicationTaskOperationFailedError } from './task-operation-runtime.js';

export interface ApplicationAdmissionHttpRejection {
  readonly error: 'authentication_failed' | 'forbidden';
  readonly status: 401 | 403;
}

/**
 * Classifies only errors produced by the maintained authentication and
 * authority adapters. Error codes are diagnostic fields and are deliberately
 * not trusted as provenance. The cause walk keeps the classification intact
 * when those adapters wrap a typed rejection, while bounded traversal prevents
 * malformed error graphs from affecting request handling.
 */
export function applicationAdmissionHttpRejection(
  error: unknown,
): ApplicationAdmissionHttpRejection | undefined {
  const seen = new Set<object>();
  let current: unknown = error;
  for (let depth = 0; depth < 8; depth += 1) {
    if (!current || (typeof current !== 'object' && typeof current !== 'function')) return undefined;
    if (seen.has(current)) return undefined;
    seen.add(current);
    try {
      if ((isApplicationTaskOperationAuthorityError(current)
        && current.code.startsWith('AUTHORIZATION_'))
        || (isApplicationTaskOperationFailedError(current)
          && current.failure === 'authorization_denied')) {
        return { error: 'forbidden', status: 403 };
      }
    } catch {
      return undefined;
    }
    let cause: unknown;
    try {
      cause = Reflect.get(current, 'cause');
    } catch {
      return undefined;
    }
    current = cause;
  }
  return undefined;
}
