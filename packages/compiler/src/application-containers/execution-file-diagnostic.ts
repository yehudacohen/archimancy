import { readGeneratedRuntimeExecutionFileCheck } from './execution-files.js';
import { compilerEmissionFailureError, issuedCompilerEmissionResultFailure } from '../pipeline/compiler-emission-failure.js';

/** @internal Closed diagnostic projection only. Reject extra text/paths rather
 * than copying arbitrary compiler Result messages across the child protocol. */
export function readExecutionFileFinalizationDiagnostic(value: unknown) {
  if (typeof value !== 'string' || value.length > 384) return;
  const match = /^LOCAL_RUNTIME_EXECUTION_FILES_INVALID: family=(reactive) index=(0|[1-9][0-9]{0,15}) stage=(post-policy|post-packing) check=([a-z-]{1,40}) kind=(entrypoint|payload|source-map|migration-sql|dockerfile|dockerignore|module|context)$/u.exec(value);
  if (!match || match[0] !== value || !readGeneratedRuntimeExecutionFileCheck(match[4])) return;
  const index = Number(match[2]); if (!Number.isSafeInteger(index)) return;
  return Object.freeze({ family: match[1], index, stage: match[3], check: match[4],
    ...(match[5] !== 'context' ? { memberKind: match[5] } : {}) });
}

/** The exact issued Result retains its original local Error lineage. Only the
 * existing closed projection can cross the compiler child protocol. */
export function throwLocalRuntimeCompilerEmissionFailure(value: unknown): never {
  const issued = issuedCompilerEmissionResultFailure(value);
  // Preserve the existing exact execution-file grammar, including legacy
  // string callers. Other text never crosses the private child protocol.
  const message = issued?.message ?? value;
  const context = readExecutionFileFinalizationDiagnostic(message);
  if (context && typeof message === 'string') throw Object.assign(new Error(message, issued ? { cause: issued.cause } : undefined), { code: 'LOCAL_RUNTIME_EXECUTION_FILES_INVALID', context });
  if (issued) throw compilerEmissionFailureError(issued.emissionFailure, value);
  throw new Error('LOCAL_RUNTIME_COMPILER_EMISSION_FAILED');
}
