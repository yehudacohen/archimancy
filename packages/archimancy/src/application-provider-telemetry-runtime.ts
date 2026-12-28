// typecast-file-boundary: Compiler-hydrated provider operations preserve their callable signatures across instrumentation.
import { AsyncLocalStorage } from 'node:async_hooks';
import {
  currentApplicationTelemetryRuntime,
  type ApplicationTelemetryBoundary,
} from './application-telemetry-runtime.js';

export interface ApplicationProviderTelemetryOperation {
  readonly interface: string;
  readonly nodeId: string;
  readonly member: string;
}

const applicationProviderOperationScopeKey = Symbol.for(
  'Archimancy.ApplicationProviderOperationScope',
);
const applicationProviderBindingsScopeKey = Symbol.for(
  'Archimancy.ApplicationProviderBindingsScope',
);

function sharedAsyncLocalStorage<T>(key: symbol): AsyncLocalStorage<T> {
  const existing = Reflect.get(globalThis, key);
  if (existing instanceof AsyncLocalStorage) return existing;
  const storage = new AsyncLocalStorage<T>();
  Object.defineProperty(globalThis, key, {
    value: storage,
    enumerable: false,
    configurable: false,
    writable: false,
  });
  return storage;
}

const applicationProviderOperationScope =
  sharedAsyncLocalStorage<ApplicationProviderTelemetryOperation>(
    applicationProviderOperationScopeKey,
  );
const applicationProviderBindingsScope =
  sharedAsyncLocalStorage<ReadonlyMap<string, CallableFunction>>(
    applicationProviderBindingsScopeKey,
  );
const applicationProviderOperationMetadata = Symbol.for(
  'Archimancy.ApplicationProviderOperationMetadata',
);
const applicationProviderNodeIdMetadata = Symbol.for(
  'Archimancy.ApplicationProviderNodeId',
);

/** @internal Returns the compiler-hydrated provider operation active in this Node execution scope. */
export function currentApplicationProviderOperation():
  ApplicationProviderTelemetryOperation | undefined {
  return applicationProviderOperationScope.getStore();
}

/** @internal Binds compiler-hydrated provider operations across imported module helpers for one invocation. */
export function withApplicationProviderBindings<TResult>(
  bindings: unknown,
  execute: () => TResult,
): TResult {
  const collected = new Map<string, CallableFunction>();
  collectApplicationProviderBindings(bindings, collected, new WeakSet<object>());
  if (collected.size === 0) return execute();
  const outer = applicationProviderBindingsScope.getStore();
  if (!outer || outer.size === 0) {
    return applicationProviderBindingsScope.run(collected, execute);
  }
  const merged = new Map(outer);
  for (const [key, callable] of collected) merged.set(key, callable);
  return applicationProviderBindingsScope.run(merged, execute);
}

/** @internal Resolves the compiler-hydrated provider operation active for a provider node/handle and member. */
export function resolveActiveApplicationProviderOperation(
  providerOrNodeId: string | object,
  member: string,
): CallableFunction | undefined {
  const active = applicationProviderBindingsScope.getStore();
  if (!active || active.size === 0) return undefined;
  const nodeId = typeof providerOrNodeId === 'string'
    ? providerOrNodeId
    : readApplicationProviderNodeId(providerOrNodeId);
  if (!nodeId) return undefined;
  return active.get(`${nodeId}\0${member}`);
}

/** @internal Records one provider call without exposing arguments, results, or credentials. */
export function runApplicationProviderTelemetryBoundary<TResult>(
  operation: ApplicationProviderTelemetryOperation,
  execute: () => TResult,
): TResult {
  return applicationProviderOperationScope.run(operation, () => {
    const runtime = currentApplicationTelemetryRuntime();
    if (!runtime?.runValue) return execute();
    return runtime.runValue(providerTelemetryBoundary(operation), execute);
  });
}

/** @internal Wraps a provider export while preserving its exact call signature. */
export function instrumentApplicationProviderOperation<
  TOperation extends CallableFunction,
>(
  operation: ApplicationProviderTelemetryOperation,
  callable: TOperation,
): TOperation {
  const instrumented = function applicationProviderOperation(
    this: unknown,
    ...args: unknown[]
  ): unknown {
    return runApplicationProviderTelemetryBoundary(
      operation,
      () => Reflect.apply(callable, this, args),
    );
  };
  Object.defineProperty(instrumented, 'name', {
    configurable: true,
    value: callable.name,
  });
  Object.defineProperty(instrumented, applicationProviderOperationMetadata, {
    enumerable: false,
    configurable: false,
    writable: false,
    value: Object.freeze({ ...operation }),
  });
  return instrumented as unknown as TOperation;
}

function readApplicationProviderNodeId(value: object): string | undefined {
  const nodeId = Reflect.get(value, applicationProviderNodeIdMetadata);
  return typeof nodeId === 'string' && nodeId.length > 0 ? nodeId : undefined;
}

function collectApplicationProviderBindings(
  candidate: unknown,
  collected: Map<string, CallableFunction>,
  visited: WeakSet<object>,
): void {
  if (!candidate) return;
  if (typeof candidate === 'function') {
    const operation = Reflect.get(
      candidate,
      applicationProviderOperationMetadata,
    ) as ApplicationProviderTelemetryOperation | undefined;
    if (
      operation
      && typeof operation.nodeId === 'string'
      && typeof operation.member === 'string'
    ) {
      collected.set(
        `${operation.nodeId}\0${operation.member}`,
        candidate as CallableFunction,
      );
    }
    return;
  }
  if (typeof candidate !== 'object') return;
  if (visited.has(candidate)) return;
  visited.add(candidate);
  if (Array.isArray(candidate)) {
    for (const entry of candidate) {
      collectApplicationProviderBindings(entry, collected, visited);
    }
    return;
  }
  const prototype = Object.getPrototypeOf(candidate);
  if (prototype !== Object.prototype && prototype !== null) return;
  for (const value of Object.values(candidate)) {
    collectApplicationProviderBindings(value, collected, visited);
  }
}

function providerTelemetryBoundary(
  operation: ApplicationProviderTelemetryOperation,
): ApplicationTelemetryBoundary {
  return {
    kind: 'provider',
    identity: `${operation.interface}.${operation.member}`,
    provider: operation.nodeId,
    definition: operation.member,
    relationship: 'synchronous',
  };
}
