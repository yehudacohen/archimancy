import { localRuntimeCompilerDiscoveryFailure } from './compiler-discovery-failure.js';
import { isNativeError, isProxy } from 'node:util/types';
import { readExecutionFileFinalizationDiagnostic } from '../application-containers/execution-file-diagnostic.js';
import { issuedCompilerEmissionFailure } from './compiler-emission-failure.js';
import { isLocalRuntimeCompilerRefusalCode, type LocalRuntimeCompilerProcessReply, type LocalRuntimeCompilerProcessRequest } from './local-runtime-compiler-process.js';
import { isLocalRuntimeGraphMismatch } from './local-runtime-graph-reproof.js';

// Negative-only Source provenance. Copies/DTO fields do not issue a failed
// delivery and never let a failed discovery writer publish a successful result.
const issuedFailureReplies = new WeakSet<object>();
const issuedFailureDeliveries = new WeakSet<object>();

/** The actual child retains one deferred sender. Only this module's immutable
 * closed failure reply can label its sender as negative; successful/copy replies
 * stay unlabelled. The fixed entry supplies its existing transport closure.
 * One invocation consumes the sender even if transport throws: no resend grant. */
export function createLocalRuntimeCompilerReplyDelivery(
  reply: LocalRuntimeCompilerProcessReply, deliver: () => void): () => void {
  if (typeof deliver !== 'function' || isProxy(deliver)) throw new Error('LOCAL_RUNTIME_COMPILER_EMISSION_FAILED');
  let sent = false;
  const send = () => {
    if (sent) throw new Error('LOCAL_RUNTIME_COMPILER_EMISSION_FAILED');
    sent = true; deliver();
  };
  if (issuedFailureReplies.has(reply)) issuedFailureDeliveries.add(send);
  return Object.freeze(send);
}
/** Exact negative delivery provenance only. No callback/property access. */
export function isIssuedLocalRuntimeCompilerFailureDelivery(value: unknown): boolean {
  return typeof value === 'function' && issuedFailureDeliveries.has(value);
}

/** Actual child catch projection, shared with neutral round-trip controls.
 * Never reads authored accessors or transports arbitrary text/cause/stack. */
export function localRuntimeCompilerFailureReply(cause: unknown, request: LocalRuntimeCompilerProcessRequest): LocalRuntimeCompilerProcessReply {
  const own = (key: string): unknown => {
    if (!isNativeError(cause) || isProxy(cause)) return;
    const field = Object.getOwnPropertyDescriptor(cause, key);
    return field && Object.hasOwn(field, 'value') ? field.value : undefined;
  };
  const emissionFailure = issuedCompilerEmissionFailure(cause);
  const discoveryFailure = localRuntimeCompilerDiscoveryFailure(cause);
  const message = own('message');
  const candidate = typeof message === 'string' ? /^([A-Z_]+)(?::|$)/u.exec(message)?.[1] : undefined;
  const code = emissionFailure ? 'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED'
    : discoveryFailure ? 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_DISCOVERY_REFUSED'
    : isLocalRuntimeCompilerRefusalCode(candidate) ? candidate : 'LOCAL_RUNTIME_COMPILER_EMISSION_FAILED';
  const detail = own('graphMismatch');
  const reply = Object.freeze({ apiVersion: request.apiVersion, nonce: request.nonce, binding: request.binding, kind: 'result', ok: false, code,
    ...(emissionFailure ? { emissionFailure } : {}),
    ...(code === 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_DISCOVERY_REFUSED' && discoveryFailure ? { discoveryFailure } : {}),
    ...(code === 'LOCAL_RUNTIME_EXECUTION_FILES_INVALID' && readExecutionFileFinalizationDiagnostic(message) && typeof message === 'string'
      ? { executionFilesFailure: message } : {}),
    ...(code === 'LOCAL_RUNTIME_SOURCE_REPROOF_CHILD_GRAPH_MISMATCH' && isLocalRuntimeGraphMismatch(detail)
      ? { graphMismatch: Object.freeze({ memberKind: detail.memberKind, pathClass: detail.pathClass }) } : {}) });
  issuedFailureReplies.add(reply); return reply;
}
