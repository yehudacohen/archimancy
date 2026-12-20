import { isNativeError, isProxy } from 'node:util/types';
import { compilerFailureCause, type CompilerFailureCause, readCompilerFailureCause } from './compiler-failure-cause.js';
import type { ArchimancyError, Result } from '@archimancy/core';
import { generatedRuntimeExecutionFileChecks, generatedRuntimeExecutionFilesFailureDetails, readGeneratedRuntimeExecutionFileCheck } from '../application-containers/execution-files.js';
import { compilerBundleModuleBindingFailure } from '../bundling/compiler-bundle-failure-observation.js';
import { type CompilationPhase, compilationPhaseNames } from './compilation-observation.js';
import { compilationFailureBoundary, compilationFailurePhase, readCompilerEmissionBoundary, type CompilerEmissionBoundary, withCompilationFailurePhaseScope } from './compilation-failure-phase.js';

/** The underlying error of an emission failure (see `CompilerFailureCause`). */
export type CompilerEmissionFailureCause = CompilerFailureCause;
/** @internal Closed DATA plus the bounded, redacted cause above; no launch authority. */
export type CompilerEmissionFailure = Readonly<{ phase: CompilationPhase; cause?: CompilerEmissionFailureCause } & (
  { category: 'unknown'; check: 'unknown' }
  | { category: 'emission-boundary'; check: CompilerEmissionBoundary }
  | { category: 'execution-files'; check: typeof generatedRuntimeExecutionFileChecks[number] }
)>;
interface IssuedResultFailure { readonly message: string; readonly emissionFailure: CompilerEmissionFailure; readonly cause: unknown; }
const results = new WeakMap<object, IssuedResultFailure>();
const thrown = new WeakMap<object, CompilerEmissionFailure>();
const objectKey = (value: unknown): value is object => value !== null && (typeof value === 'object' || typeof value === 'function');

/** Strict decoder reused by private IPC and passive receipts. Decoding never
 * issues the nominal producer/throw identity used by the compiler bridge. */
export function readCompilerEmissionFailure(value: unknown): CompilerEmissionFailure | undefined {
  if (!value || typeof value !== 'object' || isProxy(value) || Array.isArray(value)) return;
  const prototype = Object.getPrototypeOf(value);
  if (prototype !== null && prototype !== Object.prototype) return;
  const keys = Reflect.ownKeys(value);
  const hasCause = keys.includes('cause');
  if (keys.length !== (hasCause ? 4 : 3) || keys.some(key => key !== 'phase' && key !== 'category' && key !== 'check' && key !== 'cause')) return;
  const own = (key: string): unknown => {
    const field = Object.getOwnPropertyDescriptor(value, key);
    return field?.enumerable && Object.hasOwn(field, 'value') ? field.value : undefined;
  };
  const phase = compilationPhaseNames.find(phase => phase === own('phase'));
  const category = own('category'), check = own('check');
  const cause = hasCause ? readCompilerFailureCause(own('cause')) : undefined;
  if (!phase || (hasCause && !cause)) return;
  const withCause = cause ? { cause } : {};
  if (category === 'unknown' && check === 'unknown') return Object.freeze({ phase, category, check, ...withCause });
  const boundary = readCompilerEmissionBoundary(check);
  if (category === 'emission-boundary' && boundary) return Object.freeze({ phase, category, check: boundary, ...withCause });
  const knownCheck = readGeneratedRuntimeExecutionFileCheck(check);
  if (category === 'execution-files' && knownCheck) return Object.freeze({ phase, category, check: knownCheck, ...withCause });
  return;
}

function ordinaryErrorMessage(cause: unknown): string {
  // Preserve ordinary public Result messages without invoking Error subclass
  // accessors/proxies. This text is never part of the closed IPC projection.
  if (isNativeError(cause) && !isProxy(cause)) {
    const field = Object.getOwnPropertyDescriptor(cause, 'message');
    if (field && Object.hasOwn(field, 'value') && typeof field.value === 'string') return field.value;
  }
  return 'Failed to emit TypeKro composition artifacts.';
}

/** The actual artifact-emission Result catch. Only its newly issued error
 * object receives the captured closed diagnostic; copies cannot inherit it. */
export async function withCompilerArtifactEmissionResult<T>(use: () => Promise<Result<T>>): Promise<Result<T>> {
  return withCompilationFailurePhaseScope(async () => {
    try { return await use(); }
    catch (cause) {
      const message = ordinaryErrorMessage(cause), details = generatedRuntimeExecutionFilesFailureDetails(cause);
      const phase = compilationFailurePhase(cause) ?? 'artifact-emission';
      const boundary = compilationFailureBoundary(cause)
        ?? (phase === 'bundling' ? compilerBundleModuleBindingFailure(cause) : undefined);
      const underlying = compilerFailureCause(cause);
      const withCause = underlying ? { cause: underlying } : {};
      const emissionFailure: CompilerEmissionFailure = details
        ? Object.freeze({ phase, category: 'execution-files', check: details.check, ...withCause })
        : boundary ? Object.freeze({ phase, category: 'emission-boundary', check: boundary, ...withCause })
          : Object.freeze({ phase, category: 'unknown', check: 'unknown', ...withCause });
      const error: ArchimancyError = { code: 'BUNDLE_INVALID', message, severity: 'error', context: {}, recovery: { summary: message } };
      results.set(error, Object.freeze({ message, emissionFailure, cause }));
      return { ok: false, error };
    }
  });
}
/** @internal Exact compiler-issued Result.error only; no shape/property reads. */
export function issuedCompilerEmissionResultFailure(value: unknown): IssuedResultFailure | undefined {
  return objectKey(value) ? results.get(value) : undefined;
}
/** @internal Preserve the actual issued Result cause in this process only.
 * The closed IPC encoder still transports no original cause/stack/text. */
export function compilerEmissionFailureError(emissionFailure: CompilerEmissionFailure, originalResult?: unknown): Error {
  const diagnostic = readCompilerEmissionFailure(emissionFailure);
  const original = objectKey(originalResult) ? results.get(originalResult) : undefined;
  const error = Object.assign(new Error('LOCAL_RUNTIME_COMPILER_EMISSION_FAILED', original ? { cause: original.cause } : undefined), {
    code: 'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED', ...(diagnostic ? { emissionFailure: diagnostic } : {}),
  });
  if (diagnostic) thrown.set(error, diagnostic);
  return error;
}
/** @internal Authored objects with a matching property are not issued errors. */
export function issuedCompilerEmissionFailure(value: unknown): CompilerEmissionFailure | undefined {
  return objectKey(value) ? thrown.get(value) : undefined;
}
