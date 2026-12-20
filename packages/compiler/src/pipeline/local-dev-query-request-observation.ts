import { readLocalRuntimeCompilerObservation, snapshotLocalRuntimeCompilerJson, type LocalRuntimeCompilerJson } from './local-runtime-compiler-process.js';
import type { CompilationObservation } from './compilation-observation.js';
import { maximumLocalDevQueryRequests } from './local-dev-query-protocol.js';
import { localDevQueryProcessVersion } from './local-dev-query-process-protocol.js';

type Expected = Readonly<{ nonce: string; binding: string; revision: number; sourceDigest: string }>;
export interface LocalDevQueryRequestObservation extends Expected {
  readonly apiVersion: typeof localDevQueryProcessVersion; readonly kind: 'request-observation';
  readonly observation: CompilationObservation;
}
function object(value: LocalRuntimeCompilerJson): value is { readonly [key: string]: LocalRuntimeCompilerJson } {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
/** One completed numeric request observation; never staged/validated output,
 * currentness, process liveness or an execution/result grant. The existing
 * no-hooks decoder is reused. Unknown values cannot become diagnostics. */
export function readLocalDevQueryRequestObservation(value: unknown, expected: Expected): LocalDevQueryRequestObservation | undefined {
  try {
    const data = snapshotLocalRuntimeCompilerJson(value);
    if (!object(data)
      || Object.keys(data).length !== 7 || Buffer.byteLength(JSON.stringify(data)) > 131072) return;
    const row = data;
    if (row.apiVersion !== localDevQueryProcessVersion || row.kind !== 'request-observation'
      || row.nonce !== expected.nonce || row.binding !== expected.binding || row.revision !== expected.revision || row.sourceDigest !== expected.sourceDigest
      || typeof row.nonce !== 'string' || !/^[a-f0-9]{64}$/u.test(row.nonce)
      || typeof row.binding !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(row.binding)
      || typeof row.sourceDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(row.sourceDigest)
      || typeof row.revision !== 'number' || !Number.isSafeInteger(row.revision) || row.revision < 1 || row.revision > maximumLocalDevQueryRequests) return;
    const checked = readLocalRuntimeCompilerObservation({kind:'compilation',observation:row.observation});
    if (checked?.kind !== 'compilation' || checked.observation.state !== 'complete'
      || checked.observation.phases.some(phase => phase.active !== 0 || phase.failures !== 0)) return;
    return Object.freeze({apiVersion:localDevQueryProcessVersion,kind:'request-observation',nonce:row.nonce,binding:row.binding,
      revision:row.revision,sourceDigest:row.sourceDigest,observation:checked.observation});
  } catch { return undefined; }
}
/** Optional diagnostics use the exact closed decoder before sending. A
 * snapshot that cannot be encoded supplies no timing, not a request failure. */
export function tryLocalDevQueryRequestObservation(expected: Expected, observation: CompilationObservation): LocalDevQueryRequestObservation | undefined {
  const {compilerProcess:_nested,generationRetention:_retention,generationRoots:_roots,...snapshot} = observation;
  return readLocalDevQueryRequestObservation({apiVersion:localDevQueryProcessVersion,kind:'request-observation',
    nonce:expected.nonce,binding:expected.binding,revision:expected.revision,sourceDigest:expected.sourceDigest,observation:snapshot},expected);
}

/** Strict encoder retained for callers verifying the complete wire contract. */
export function localDevQueryRequestObservation(expected: Expected, observation: CompilationObservation): LocalDevQueryRequestObservation {
  const value = tryLocalDevQueryRequestObservation(expected, observation);
  if (!value) throw new Error('LOCAL_DEV_QUERY_PROCESS_INPUT_INVALID');
  return value;
}
