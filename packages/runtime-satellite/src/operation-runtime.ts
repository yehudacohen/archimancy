import { AsyncLocalStorage } from 'node:async_hooks';
import type { ApplicationPostgresSql } from '@archimancy/archimancy/postgres-runtime-contract';
import { type ApplicationOperationContract, type ApplicationOperationRuntime, installApplicationOperationRuntimeResolver } from '@archimancy/client';
import type { ApplicationPrincipal, JsonValue } from '@archimancy/core';
import { executeModelOperation } from './kernel.js';

/**
 * Who in-process code runs as: set by the runtime around each processor
 * delivery, pulled event and local invocation (design 3.2). A handler that
 * calls a declared model operation (`Reserve(input)`) runs it through the
 * framework's command kernel on the same store, as this principal, under this
 * trusted context. Outside a scope the runtime isn't consulted, so two runtimes
 * in one process (a hub and a satellite under test) never take each other's calls.
 */
export interface ModelOperationScope {
  readonly principal: ApplicationPrincipal;
  /** Default: the runtime's own trusted context. A hub processor passes the delivery's. */
  readonly trustedContext?: Readonly<Record<string, JsonValue>>;
}

export interface ModelOperationRuntimeOptions {
  readonly sql: ApplicationPostgresSql;
  /** The application composition the operations are declared in. */
  readonly composition: object;
  /** Every operation's trusted context unless the scope gives its own (the install's, on a satellite). */
  readonly trustedContext?: Readonly<Record<string, JsonValue>>;
  readonly digestSecret: string;
}

export interface ModelOperationRuntime {
  /** Runs `body` with model operations it calls executing here, as `scope.principal`. */
  run<TResult>(scope: ModelOperationScope, body: () => TResult): TResult;
  /** Removes the runtime from the process's operation resolvers. */
  uninstall(): void;
}

export class ModelOperationRuntimeError extends Error {
  constructor(readonly code: 'MODEL_OPERATION_NOT_DECLARED' | 'MODEL_OPERATION_CONTEXT_MISSING' | 'MODEL_OPERATION_IDENTITY_MISSING', message: string) {
    super(`${code}: ${message}`);
    this.name = 'ModelOperationRuntimeError';
  }
}

function recordIdentity(input: unknown): string | undefined {
  const id = input && typeof input === 'object' ? Reflect.get(input, 'id') : undefined;
  return typeof id === 'string' && id.trim() ? id : undefined;
}

interface ModelOperationScopeNode {
  readonly owner: object;
  readonly scope: ModelOperationScope;
  readonly parent: ModelOperationScopeNode | undefined;
}

const activeModelOperationScopes = new AsyncLocalStorage<ModelOperationScopeNode>();

function currentModelOperationScope(owner: object): ModelOperationScope | undefined {
  for (let node = activeModelOperationScopes.getStore(); node !== undefined; node = node.parent) {
    if (node.owner === owner) return node.scope;
  }
  return undefined;
}

/**
 * Installs the process's runtime for model operations invoked from in-process
 * code. Each call runs in its own transaction through `executeModelOperation`;
 * its record identity is its idempotency key, so a retried handler replays the
 * receipt instead of writing twice. The caller gets the operation's snapshot
 * (`{ value }`), rejected receipts included: a declared rejection is an
 * outcome, not an exception.
 */
export function installModelOperationRuntime(options: ModelOperationRuntimeOptions): ModelOperationRuntime {
  const owner = {};
  const execute = async <TInput, TOutput>(operation: ApplicationOperationContract, input: TInput): Promise<TOutput> => {
    const scope = currentModelOperationScope(owner);
    if (!scope) throw new ModelOperationRuntimeError('MODEL_OPERATION_CONTEXT_MISSING', `operation ${operation.id} was invoked outside a runtime scope.`);
    const trustedContext = scope.trustedContext ?? options.trustedContext;
    if (!trustedContext) throw new ModelOperationRuntimeError('MODEL_OPERATION_CONTEXT_MISSING', `operation ${operation.id} has no trusted context to run under.`);
    if (operation.transport !== 'command') throw new ModelOperationRuntimeError('MODEL_OPERATION_NOT_DECLARED', `${operation.id} is a ${operation.transport} operation; only model operations run in-process here.`);
    const id = recordIdentity(input);
    if (!id || !input || typeof input !== 'object') throw new ModelOperationRuntimeError('MODEL_OPERATION_IDENTITY_MISSING', `operation ${operation.id} needs its record identity (input.id).`);
    const result = await executeModelOperation(options.sql, {
      composition: options.composition, operation, input, principal: scope.principal,
      deliveryId: `${operation.id}:${id}`, trustedContext, digestSecret: options.digestSecret,
    });
    const output = result && typeof result === 'object' ? Reflect.get(result, 'output') : undefined;
    // typecast: the generated command's output is the operation's declared snapshot.
    return (output ?? result) as TOutput;
  };
  const runtime: ApplicationOperationRuntime = { execute };
  const uninstall = installApplicationOperationRuntimeResolver(() => (currentModelOperationScope(owner) ? runtime : undefined));
  return Object.freeze({
    run: <TResult>(scope: ModelOperationScope, body: () => TResult) => activeModelOperationScopes.run(
      { owner, scope, parent: activeModelOperationScopes.getStore() },
      body,
    ),
    uninstall,
  });
}
