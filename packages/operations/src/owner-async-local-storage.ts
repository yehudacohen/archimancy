import { AsyncLocalStorage } from 'node:async_hooks';

interface OwnerScopedNode<T> {
  readonly owner: object;
  readonly value: T;
  readonly parent: OwnerScopedNode<T> | undefined;
}

export interface OwnerAsyncLocalStorage<T> {
  get(owner: object): T | undefined;
  run<TResult>(owner: object, value: T, handler: () => TResult): TResult;
}

/**
 * Module-level owner-keyed AsyncLocalStorage wrapper.
 *
 * Creating a new AsyncLocalStorage per instance or per request permanently
 * registers a slot in Node's global async_hooks storageList (and leaks a unique
 * Symbol onto executionAsyncResource()) unless explicitly disabled. Sharing one
 * module-level AsyncLocalStorage keyed by owner object preserves per-instance
 * isolation with O(1) global storage slots.
 */
export function createOwnerAsyncLocalStorage<T>(): OwnerAsyncLocalStorage<T> {
  const storage = new AsyncLocalStorage<OwnerScopedNode<T>>();
  return {
    get(owner: object): T | undefined {
      for (let node = storage.getStore(); node !== undefined; node = node.parent) {
        if (node.owner === owner) return node.value;
      }
      return undefined;
    },
    run<TResult>(owner: object, value: T, handler: () => TResult): TResult {
      return storage.run({ owner, value, parent: storage.getStore() }, handler);
    },
  };
}
