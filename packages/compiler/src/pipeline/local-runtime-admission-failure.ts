import { isProxy } from 'node:util/types';
import { readExecutionFileFinalizationDiagnostic } from '../application-containers/execution-file-diagnostic.js';
import { localRuntimeCompilerDiscoveryFailure, nativeCompilerDiagnosticCode, readCompilerDiscoveryFailure } from './compiler-discovery-failure.js';
import { readCompilerEmissionFailure } from './compiler-emission-failure.js';
import { isLocalRuntimeGraphMismatch } from './local-runtime-graph-reproof.js';

/** Closed Local compile diagnostics for admission previews. The original error
 * and its message, paths, accessors and arbitrary object fields stay private. */
export function localRuntimeAdmissionFailure(reason: unknown) {
  let code: string | undefined;
  const details = [];
  // The cause chain and, for a combined failure, its member errors: an aggregate's own
  // message names no code, so its first coded member is the refusal's reason. Bounded.
  const pending: { readonly error: unknown; readonly depth: number }[] = [{ error: reason, depth: 0 }];
  const seen = new Set<object>();
  for (let visited = 0; pending.length && visited < 16; visited++) {
    const next = pending.shift();
    if (!next) break;
    const { error, depth } = next;
    if (!error || typeof error !== 'object' || isProxy(error) || seen.has(error)) continue;
    seen.add(error);
    const own = (key: string): unknown => Object.getOwnPropertyDescriptor(error, key)?.value;
    const observedCode = nativeCompilerDiagnosticCode(error);
    code ??= observedCode;
    const emissionFailure = readCompilerEmissionFailure(own('emissionFailure'));
    const mismatch = own('graphMismatch');
    const graphMismatch = isLocalRuntimeGraphMismatch(mismatch) ? { memberKind: mismatch.memberKind, pathClass: mismatch.pathClass } : undefined;
    const discoveryFailure = localRuntimeCompilerDiscoveryFailure(error) ?? readCompilerDiscoveryFailure(own('discoveryFailure'));
    const executionFilesFailure = readExecutionFileFinalizationDiagnostic(own('executionFilesFailure'));
    if (observedCode || emissionFailure || graphMismatch || discoveryFailure || executionFilesFailure) details.push({
      ...(observedCode ? { code: observedCode } : {}),
      ...(emissionFailure ? { emissionFailure } : {}),
      ...(graphMismatch ? { graphMismatch } : {}),
      ...(discoveryFailure ? { discoveryFailure } : {}),
      ...(executionFilesFailure ? { executionFilesFailure } : {}),
    });
    if (depth >= 3) continue;
    pending.push({ error: own('cause'), depth: depth + 1 });
    const members = own('errors');
    if (Array.isArray(members) && !isProxy(members)) {
      for (const member of members.slice(0, 8)) pending.push({ error: member, depth: depth + 1 });
    }
  }
  return { code: code ?? 'LOCAL_ADMISSION_PREVIEW_REFUSED', ...(details.length ? { details } : {}) };
}
