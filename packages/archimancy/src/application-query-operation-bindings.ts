import type { ApplicationQueryBinding } from './application-queries.js';

/** @internal Shared registry of query bindings by operation handle, kept free of authoring imports. */
export const applicationQueryOperationBindings = new WeakMap<object, ApplicationQueryBinding>();

/** @internal Look up the query binding owned by a query operation handle. */
export function applicationQueryBindingForOperation(value: unknown): ApplicationQueryBinding | undefined {
  return (typeof value === 'object' || typeof value === 'function') && value !== null
    ? applicationQueryOperationBindings.get(value)
    : undefined;
}
