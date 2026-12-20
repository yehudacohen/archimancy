import { AsyncLocalStorage } from 'node:async_hooks';
import type { LocalRuntimePreflightInput } from '../pipeline/local-runtime-preflight-process.js';

interface ValidationScope { readonly entries: Map<string, readonly LocalRuntimePreflightInput[]>; closed: boolean; }
const validationScope = new AsyncLocalStorage<ValidationScope>();

/** Compiler-local metadata only; no retained validation or execution authority. */
export async function withLocalCapturedValidationScope<T>(compile: () => Promise<T>): Promise<T> {
  const scope: ValidationScope = { entries: new Map(), closed: false };
  try { return await validationScope.run(scope, compile); }
  finally { scope.closed = true; scope.entries.clear(); }
}

/** CLI emission needs no API cache-replay handoff. Never retain an unowned scope. */
export function recordLocalCapturedValidation(source: string, entries: readonly LocalRuntimePreflightInput[]): void {
  const scope = validationScope.getStore();
  if (scope && !scope.closed) scope.entries.set(source, Object.freeze([...entries]));
}

export function takeLocalCapturedApplicationHostModules(source: string): readonly LocalRuntimePreflightInput[] {
  const scope = validationScope.getStore(), entries = scope && !scope.closed ? scope.entries.get(source) : undefined;
  if (!entries) throw new Error('LOCAL_CAPTURED_RUNTIME_VALIDATION_RECEIPT_MISSING');
  scope?.entries.delete(source);
  return entries;
}

/** @internal Child metadata only; parent re-proves the original capture and bytes. */
export function localCapturedValidationMembers(): readonly LocalRuntimePreflightInput[] {
  const scope = validationScope.getStore();
  if (!scope || scope.closed) throw new Error('LOCAL_CAPTURED_RUNTIME_VALIDATION_RECEIPT_MISSING');
  return Object.freeze([...scope.entries.values()].flat());
}
