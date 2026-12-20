import { localDevReactiveBuildFailureChecks } from '../bundling/local-dev-reactive-build-failure.js';
import { compilerEmissionBoundaries, readCompilerEmissionBoundary } from './compiler-emission-boundary-data.js';
import { readLocalDevDiscoveryWitnessBound, type LocalDevDiscoveryWitnessBound } from '../bundling/artifact-witness-bound.js';
import { artifactWitnessMisses, isArtifactWitnessMiss } from '../bundling/artifact-witness-miss.js';
import {compilerBootstrapFailurePhases} from '../bundling/compiler-bootstrap-failure-phase.js';
import {type CompilerFailureCause,readCompilerFailureCause} from './compiler-failure-cause.js';
export const localDevQueryProcessVersion = 'archimancy.localDevQueryProcess/v1alpha1';
// Closed diagnostic data only. No compiler/runtime imports or exception reads.
export const localDevDiscoveryClosureFailureChecks = Object.freeze([
  'input', 'closed', 'busy', 'capacity', 'candidate', 'baseline', 'environment',
  'build', 'output', 'member', 'external', 'digest', 'module', 'witness', 'resolver', 'close-incomplete',
] as const);
export type LocalDevDiscoveryClosureFailureCheck = typeof localDevDiscoveryClosureFailureChecks[number];
export const localDevRuntimeWarmFailureChecks = Object.freeze([
  'baseline-replaced', 'cold-baseline', 'unobserved', 'load-bytes', 'new-load', 'load-format', 'resolution', 'currentness',
] as const);
export type LocalDevRuntimeWarmFailureCheck = typeof localDevRuntimeWarmFailureChecks[number];
export const localDevQueryProcessFailurePhases = Object.freeze([
  ...compilerBootstrapFailurePhases,
  'warm-proof-unit','warm-proof-resolver','warm-proof-external-open','warm-proof-verify-warm',
  ...localDevRuntimeWarmFailureChecks.map(check => `warm-verify-${check}` as const),
  'footprint-roots','footprint-boot-wall-imminent','cold-bootstrap-handoff','warm-bootstrap-handoff','compiler-unit-open','witness-install','cold-entry-import','cold-watchdog-handoff','cold-entry-running','warm-entry-import','warm-watchdog-handoff','warm-entry-running','footprint-close',
  'compiler-unit-installation','compiler-unit-manifest','compiler-unit-layout','compiler-unit-member','compiler-unit-asset','compiler-unit-currentness','compiler-unit-closed','compiler-unit-busy',
  'compiler-unit-currentness-manifest','compiler-unit-currentness-tuple','compiler-unit-currentness-reference-layout',
  'compiler-unit-currentness-reference-files','compiler-unit-currentness-reference-sealed','compiler-unit-currentness-seal-read',
  'watchdog-start', 'source-boot', 'source-reproof', 'source-module-baseline', 'source-closure',
  'baseline-emission', 'source-currentness', 'ready-send', 'request-loop', 'producer-close', 'watchdog-close',
  ...localDevReactiveBuildFailureChecks.map(check => `baseline-reactive-build-${check}` as const),
  ...compilerEmissionBoundaries.map(boundary => `baseline-emission-${boundary}` as const),
  ...localDevDiscoveryClosureFailureChecks.map(check => `source-closure-${check}` as const),
  ...artifactWitnessMisses.map(miss => `source-closure-witness-${miss}` as const), // typecast: literal diagnostic union only; no runtime proof.
] as const);
export type LocalDevQueryProcessFailurePhase = typeof localDevQueryProcessFailurePhases[number];

/** Error-only pre-bootstrap packet; no success/grant or arbitrary payload. A
 * refusal may name its underlying error as a bounded, redacted cause. */
export function localDevQueryFailurePacket(boot:Readonly<{nonce:string;binding:string}>,phase:LocalDevQueryProcessFailurePhase,bound?:LocalDevDiscoveryWitnessBound,cause?:CompilerFailureCause){const selected=localDevQueryProcessFailurePhases.find(value=>value===phase);if(!selected)throw new Error('LOCAL_DEV_QUERY_PROCESS_INPUT_INVALID');const checked=bound===undefined?undefined:readLocalDevDiscoveryWitnessBound(bound);if(bound!==undefined&&(!checked||selected!=='source-closure-witness-witness-bound'))throw new Error('LOCAL_DEV_QUERY_PROCESS_INPUT_INVALID');const named=cause===undefined?undefined:readCompilerFailureCause(cause);if(cause!==undefined&&!named)throw new Error('LOCAL_DEV_QUERY_PROCESS_INPUT_INVALID');return Object.freeze({apiVersion:localDevQueryProcessVersion,kind:'refused' as const,nonce:boot.nonce,binding:boot.binding,phase:selected,...(checked?{witnessBound:checked}:{}),...(named?{cause:named}:{})});}

/** Startup observation only, without a cause. It cannot satisfy Ready or extend a deadline. */
export function localDevQueryStartupPacket(boot:Readonly<{nonce:string;binding:string}>,phase:LocalDevQueryProcessFailurePhase,bound?:LocalDevDiscoveryWitnessBound){
  const packet=localDevQueryFailurePacket(boot,phase,bound);return Object.freeze({...packet,kind:'startup' as const});
}

/** Preserve only the real owner's closed miss latch. Legacy/unknown misses
 * retain the existing generic witness phase; no Error or payload is inspected. */
export function localDevDiscoveryClosureFailurePhase(check: unknown, witnessMiss: unknown): LocalDevQueryProcessFailurePhase | undefined {
  const known = localDevDiscoveryClosureFailureChecks.find(value => value === check);
  if (!known) return undefined;
  const selected = known === 'witness' && isArtifactWitnessMiss(witnessMiss)
    ? `source-closure-witness-${witnessMiss}`
    : `source-closure-${known}`;
  return localDevQueryProcessFailurePhases.find(value => value === selected);
}

/** Negative-only classification. The producer supplies the exact owner-issued
 * check or its actual scoped emission boundary, never an authored Error field. */
export function localDevQueryBaselineFailurePhase(check: unknown, boundary: unknown): LocalDevQueryProcessFailurePhase | undefined {
  const knownCheck = localDevReactiveBuildFailureChecks.find(value => value === check);
  const knownBoundary = readCompilerEmissionBoundary(boundary);
  const selected = knownCheck ? `baseline-reactive-build-${knownCheck}`
    : knownBoundary ? `baseline-emission-${knownBoundary}` : undefined;
  return localDevQueryProcessFailurePhases.find(value => value === selected);
}
