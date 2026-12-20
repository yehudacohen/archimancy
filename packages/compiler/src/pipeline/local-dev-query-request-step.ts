import { snapshotLocalRuntimeCompilerJson, type LocalRuntimeCompilerJson } from './local-runtime-compiler-process.js';
import { maximumLocalDevQueryRequests } from './local-dev-query-protocol.js';
import { localDevQueryProcessVersion } from './local-dev-query-process-protocol.js';

import { localDevQueryRequestSteps, type LocalDevQueryRequestStep } from './local-dev-query-request-step-data.js';
export { localDevQueryRequestSteps, type LocalDevQueryRequestStep } from './local-dev-query-request-step-data.js';
function object(value: LocalRuntimeCompilerJson): value is { readonly [key: string]: LocalRuntimeCompilerJson } {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
type Expected = Readonly<{ nonce: string; binding: string; revision: number; sourceDigest: string }>;
/** Fixed supplier progress marks, never a stage, source proof, result,
 * liveness or execution grant. No authored name/path/error enters this frame. */
export function readLocalDevQueryRequestStep(value: unknown, expected: Expected): LocalDevQueryRequestStep | undefined {
  try {
    const row = snapshotLocalRuntimeCompilerJson(value);
    if (!object(row) || Object.keys(row).length !== 7
      || row.apiVersion !== localDevQueryProcessVersion || row.kind !== 'request-step'
      || row.nonce !== expected.nonce || row.binding !== expected.binding
      || row.revision !== expected.revision || row.sourceDigest !== expected.sourceDigest
      || typeof row.nonce !== 'string' || !/^[a-f0-9]{64}$/u.test(row.nonce)
      || typeof row.binding !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(row.binding)
      || typeof row.sourceDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(row.sourceDigest)
      || typeof row.revision !== 'number' || !Number.isSafeInteger(row.revision)
      || row.revision < 1 || row.revision > maximumLocalDevQueryRequests) return;
    return localDevQueryRequestSteps.find(step => step === row.step);
  } catch { return undefined; }
}
export function localDevQueryRequestStep(expected: Expected, step: LocalDevQueryRequestStep) {
  const frame = Object.freeze({ apiVersion: localDevQueryProcessVersion, kind: 'request-step',
    nonce: expected.nonce, binding: expected.binding, revision: expected.revision, sourceDigest: expected.sourceDigest, step });
  if (readLocalDevQueryRequestStep(frame, expected) !== step) throw new Error('LOCAL_DEV_QUERY_PROCESS_INPUT_INVALID');
  return frame;
}
