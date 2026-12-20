import { isAbsolute, resolve } from 'node:path';
import { isNativeError, isProxy } from 'node:util/types';
import type { LocalRuntimeCompilerEmissionDescriptor } from './local-runtime-compiler-process.js';

/** @internal Fixed parent-only owner-private locator. The caller supplies its
 * original decoded request after compiler retirement handling. No child path,
 * caller-selected locator, filesystem read or public diagnostic field is added.
 * This metadata is NOT allocation/currentness/custody or file-read authority.
 * Owners must retain private handling and establish joined custody separately. */
export function retainRequiredColdGenerationOnFailure(error: unknown,
  input: Pick<LocalRuntimeCompilerEmissionDescriptor, 'outDir' | 'captureRuntimeFootprint' | 'requireRootQueryBaseline'>): void {
  if (input.captureRuntimeFootprint !== true || input.requireRootQueryBaseline !== true
    || !isNativeError(error) || isProxy(error)) return;
  retainWarmQueryGenerationOnFailure(error,input);
}

/** @internal Same original parent-owned generation locator for a failed warm
 * initialize. No child path/file read, public field or proof that a diagnostic
 * exists. Private capture and joined custody remain independently required. */
export function retainWarmQueryGenerationOnFailure(error:unknown,input:Pick<LocalRuntimeCompilerEmissionDescriptor,'outDir'>):void {
  if (!isNativeError(error) || isProxy(error)) return;
  const directory = input.outDir;
  if (typeof directory !== 'string' || directory.length > 32768 || !isAbsolute(directory)
    || resolve(directory) !== directory || /[\0\r\n]/u.test(directory)) return;
  // Preserve the exact original Error, message, stack and cause. A frozen or
  // already occupied diagnostic slot is not permission to replace/repair it.
  try {
    if (Object.hasOwn(error, 'compilerGenerationDirectory')) return;
    Object.defineProperty(error, 'compilerGenerationDirectory', { value: directory,
      enumerable: false, configurable: false, writable: false });
  } catch { /* Diagnostic failure cannot replace the original fatal outcome. */ }
}
