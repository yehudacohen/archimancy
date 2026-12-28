// Internal: compares catalog documents structurally; not part of the package's public surface.
import type { ApplicationOperationDescriptor } from '@archimancy/core';

/**
 * Whether two catalog revisions carry the same executable contract for one
 * operation. Source locations are diagnostic-only metadata excluded from
 * catalog identity.
 */
export function sameApplicationOperationContract(
  left: ApplicationOperationDescriptor,
  right: ApplicationOperationDescriptor,
): boolean {
  const { sourceLocation: _leftLocation, ...leftIdentity } = left;
  const { sourceLocation: _rightLocation, ...rightIdentity } = right;
  return sameCatalogValue(leftIdentity, rightIdentity);
}

export function sameCatalogValue(left: unknown, right: unknown): boolean {
  if (Object.is(left, right)) return true;
  if (typeof left !== typeof right || left === null || right === null) return false;
  if (Array.isArray(left) || Array.isArray(right)) {
    if (!Array.isArray(left) || !Array.isArray(right) || left.length !== right.length) return false;
    for (let index = 0; index < left.length; index += 1) {
      if (!sameCatalogValue(left[index], right[index])) return false;
    }
    return true;
  }
  if (typeof left !== 'object' || typeof right !== 'object') return false;
  const leftKeys = Object.keys(left).filter((key) => Reflect.get(left, key) !== undefined);
  const rightKeys = Object.keys(right).filter((key) => Reflect.get(right, key) !== undefined);
  if (leftKeys.length !== rightKeys.length) return false;
  for (const key of leftKeys) {
    if (!sameCatalogValue(Reflect.get(left, key), Reflect.get(right, key))) return false;
  }
  return true;
}

/** Whether an operation descriptor permits framework-managed anonymous intake. */
export function isAnonymousIntakeOperation(operation: ApplicationOperationDescriptor): boolean {
  return operation.kind === 'model.create' && operation.authority.classification === 'public'
    && operation.authority.anonymousAccess === true && operation.authority.approval === undefined
    && !operation.transports.some(transport => transport.transport === 'mcp');
}
