// The identity of a feed handle and its operations, kept free of imports so callback capture analysis can recognize
// a captured feed without loading the feed runtime.

/** @internal The marker on a feed handle's operations: the feed and method it calls. */
export const applicationFeedOperationSymbol = Symbol.for('archimancy.applicationFeedOperation');

/** @internal The feed a captured callback value belongs to: the handle itself or one of its operations. */
export function applicationFeedIdentityOf(value: unknown): string | undefined {
  if ((typeof value !== 'object' && typeof value !== 'function') || value === null) return undefined;
  if (Reflect.get(value, 'kind') === 'applicationFeed') {
    const definition = Reflect.get(value, 'definition');
    const id = definition && typeof definition === 'object' ? Reflect.get(definition, 'id') : undefined;
    return typeof id === 'string' ? id : undefined;
  }
  const operation = Reflect.get(value, applicationFeedOperationSymbol);
  const feed = operation && typeof operation === 'object' ? Reflect.get(operation, 'feed') : undefined;
  return typeof feed === 'string' ? feed : undefined;
}

/**
 * @internal The feed handles a callback's expanded dependencies capture, keyed by the binding a generated worker
 * replaces: `Feed.deliver(...)` captures the operation at `Feed.deliver`, so the handle is bound at its root.
 */
export function applicationCallbackFeedBindings(
  bindings: Readonly<Record<string, unknown>>,
): Readonly<Record<string, { readonly id: string }>> {
  return Object.fromEntries(Object.entries(bindings).flatMap(([identifier, value]) => {
    const id = /^generatedCall\d+$/u.test(identifier) ? undefined : applicationFeedIdentityOf(value);
    if (!id) return [];
    const root = Reflect.get(value ?? {}, 'kind') === 'applicationFeed' ? identifier : identifier.split('.').slice(0, -1).join('.');
    return root ? [[root, { id }] as const] : [];
  }));
}
