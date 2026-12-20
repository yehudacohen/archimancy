import { AsyncLocalStorage } from 'node:async_hooks';
import type { CompilationPhase } from './compilation-observation.js';

import { readCompilerEmissionBoundary, type CompilerEmissionBoundary } from './compiler-emission-boundary-data.js';
export { compilerEmissionBoundaries, readCompilerEmissionBoundary, type CompilerEmissionBoundary } from './compiler-emission-boundary-data.js';
interface Scope { state: 'open' | 'sealed'; readonly failures: WeakMap<object, CompilationPhase>; readonly boundaries: WeakMap<object, CompilerEmissionBoundary>; }
const current = new AsyncLocalStorage<Scope>();
const key = (value: unknown): value is object => value !== null && (typeof value === 'object' || typeof value === 'function');
/** @internal One actual artifact Result callback/catch owns each map. Nested
 * and concurrent calls cannot lend phase identities to one another. Detached
 * descendants retain a sealed scope after completion and cannot register. */
export async function withCompilationFailurePhaseScope<T>(use: () => Promise<T>): Promise<T> {
  const scope: Scope = { state: 'open', failures: new WeakMap(), boundaries: new WeakMap() };
  try { return await current.run(scope, use); }
  finally { scope.state = 'sealed'; }
}
/** @internal Caller must first prove membership in the fixed phase vocabulary. */
export function recordCompilationFailurePhase(cause: unknown, phase: CompilationPhase): void {
  const scope = current.getStore();
  if (scope?.state === 'open' && key(cause) && !scope.failures.has(cause)) scope.failures.set(cause, phase);
}
/** @internal Diagnostic identity only; never an execution or currentness proof. */
export function compilationFailurePhase(cause: unknown): CompilationPhase | undefined {
  const scope = current.getStore();
  return scope?.state === 'open' && key(cause) ? scope.failures.get(cause) : undefined;
}

/** @internal First observed fixed substage for the same thrown object. No
 * exception text/property inspection, rewrap, credential or eligibility proof. */
export async function withCompilerEmissionBoundary<T>(boundary: CompilerEmissionBoundary, use: () => Promise<T>): Promise<T> {
  try { return await use(); }
  catch (cause) {
    const scope = current.getStore();
    const known = readCompilerEmissionBoundary(boundary);
    if (known && scope?.state === 'open' && key(cause) && !scope.boundaries.has(cause)) scope.boundaries.set(cause, known);
    throw cause;
  }
}
export function compilationFailureBoundary(cause: unknown): CompilerEmissionBoundary | undefined {
  const scope = current.getStore();
  return scope?.state === 'open' && key(cause) ? scope.boundaries.get(cause) : undefined;
}
