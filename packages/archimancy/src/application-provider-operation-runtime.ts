import type { ApplicationCallableProviderRuntimeOperation } from '@archimancy/core';
import type { ApplicationPostgresSql } from './postgres-runtime-contract.js';

/**
 * The first argument of a call-first provider runtime operation
 * (`receivesCall`): which provider was called, through which member, and the
 * call's id. The id is the execution that made the call plus the call site's
 * name-derived id (`applicationCallSiteKey`), so a retry of that execution gets
 * the same id and a redeploy or reorder never changes it. It is absent when the
 * call ran outside an execution; the caller's input then names its own id.
 */
export interface ApplicationProviderOperationCall {
  readonly provider: { readonly interface: string; readonly name: string };
  readonly member: string;
  readonly id?: string;
}

/** Per call: `{ site }` names one of several calls of the same member from one handler (the build requires it there). */
export interface ApplicationProviderOperationCallOptions {
  readonly site?: string;
}

export interface ApplicationProviderOperationInvocation {
  readonly provider: { readonly interface: string; readonly name: string };
  readonly member: string;
  readonly operation: ApplicationCallableProviderRuntimeOperation;
  readonly input: unknown;
  readonly site?: string;
}

/** Runs call-first provider operations in-process; a runtime that hosts them (a satellite) installs one. */
export interface ApplicationProviderOperationRuntime {
  invoke(invocation: ApplicationProviderOperationInvocation): Promise<unknown>;
}

const resolverSymbol = Symbol.for('@archimancy/application-provider-operation-runtime-resolver');

export function installApplicationProviderOperationRuntimeResolver(resolver: () => ApplicationProviderOperationRuntime | undefined): () => void {
  const previous = Reflect.get(globalThis, resolverSymbol);
  Reflect.set(globalThis, resolverSymbol, resolver);
  return () => {
    if (Reflect.get(globalThis, resolverSymbol) !== resolver) return;
    if (previous === undefined) Reflect.deleteProperty(globalThis, resolverSymbol);
    else Reflect.set(globalThis, resolverSymbol, previous);
  };
}

export class ApplicationProviderOperationUnbound extends Error {
  readonly code = 'ARCHIMANCY_PROVIDER_OPERATION_UNBOUND';
}

/** @internal The qualified token's method for a call-first operation. */
export async function invokeApplicationProviderOperation(invocation: ApplicationProviderOperationInvocation): Promise<unknown> {
  const resolver = Reflect.get(globalThis, resolverSymbol);
  // typecast: the private global symbol is written only by the installer above; the function check restores its signature.
  const runtime = typeof resolver === 'function' ? (resolver as () => ApplicationProviderOperationRuntime | undefined)() : undefined;
  if (!runtime) {
    throw new ApplicationProviderOperationUnbound(`${invocation.provider.interface}.named(${JSON.stringify(invocation.provider.name)}).${invocation.member}() runs where a runtime binds its provider in-process (a satellite); none is installed here.`);
  }
  return runtime.invoke(invocation);
}

/** What a host gives a piece it starts: its store, its install scope, and the piece's section of the install configuration. */
export interface ApplicationProviderOperationHost {
  readonly sql: ApplicationPostgresSql;
  /** The install the piece acts for; effect receipts are scoped to it. */
  readonly scope: string;
  /** The install configuration's section named by `configuration`, as written; the piece validates it. */
  readonly configuration: unknown;
  readonly now?: () => Date;
}

/**
 * The runtime a call-first operation needs in the process that hosts it, for
 * example a device runtime with its receipt table. Each operation binds it
 * with the part it needs (`bindApplicationProviderOperationHost`), so a host
 * built with only some operations starts the piece once, with only their
 * parts, and a build without any of them carries none of its code.
 */
export interface ApplicationProviderOperationHostPiece<TPart = unknown> {
  /** Stable and unique, for example `archimancy.devices`. */
  readonly id: string;
  /** Tables the piece keeps in the host's store, applied forward-only with the host's migrations. */
  readonly migrations: readonly { readonly key: string; readonly statements: readonly string[] }[];
  /** The install configuration section the piece reads. */
  readonly configuration?: string;
  start(host: ApplicationProviderOperationHost, parts: readonly TPart[]): Promise<{ close(): Promise<void> }>;
}

export interface ApplicationProviderOperationHostBinding<TPart = unknown> {
  readonly piece: ApplicationProviderOperationHostPiece<TPart>;
  readonly part: TPart;
}

const hostSymbol = Symbol.for('@archimancy/application-provider-operation-host');

/** Declares the host piece and part a call-first operation export runs on. */
export function bindApplicationProviderOperationHost<TOperation extends CallableFunction, TPart>(operation: TOperation, binding: ApplicationProviderOperationHostBinding<TPart>): TOperation {
  Object.defineProperty(operation, hostSymbol, { value: Object.freeze({ ...binding }), enumerable: false, configurable: false, writable: false });
  return operation;
}

/** The host piece and part an operation export declared, if any. */
export function applicationProviderOperationHostFor(operation: unknown): ApplicationProviderOperationHostBinding | undefined {
  if (typeof operation !== 'function') return undefined;
  const binding = Reflect.get(operation, hostSymbol);
  // typecast: the private symbol is written only by bindApplicationProviderOperationHost.
  return binding && typeof binding === 'object' ? binding as ApplicationProviderOperationHostBinding : undefined;
}

/** The pieces a set of operation exports needs, each once, with the distinct parts its operations declared. */
export function applicationProviderOperationHostPieces(operations: Iterable<unknown>): readonly { readonly piece: ApplicationProviderOperationHostPiece; readonly parts: readonly unknown[] }[] {
  const pieces = new Map<string, { piece: ApplicationProviderOperationHostPiece; parts: unknown[] }>();
  for (const operation of operations) {
    const binding = applicationProviderOperationHostFor(operation);
    if (!binding) continue;
    const entry = pieces.get(binding.piece.id) ?? { piece: binding.piece, parts: [] };
    if (entry.piece !== binding.piece) throw new Error(`Two provider operation host pieces share the id ${binding.piece.id}.`);
    if (!entry.parts.includes(binding.part)) entry.parts.push(binding.part);
    pieces.set(binding.piece.id, entry);
  }
  return [...pieces.values()].sort((a, b) => a.piece.id.localeCompare(b.piece.id)).map(entry => Object.freeze({ piece: entry.piece, parts: Object.freeze(entry.parts) }));
}
