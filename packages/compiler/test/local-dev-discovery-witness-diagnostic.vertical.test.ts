import { expect, it } from 'vitest';
import { artifactWitnessMisses, isArtifactWitnessMiss } from '../src/bundling/artifact-witness-miss.js';
import { isArtifactWitnessMiss as compatibilityReader } from '../src/bundling/artifact-build-witnesses.js';
import { localDevDiscoveryClosureFailurePhase, localDevQueryProcessFailurePhases,
  localDevQueryStartupPacket } from '../src/pipeline/local-dev-query-failure-phases.js';
import { localDevQueryProcessRefusal, readLocalDevQueryProcessRefusal,
  readLocalDevQueryProcessStartup } from '../src/pipeline/local-dev-query-process-protocol.js';
import { localRuntimeQueryCompilerInitializationError,
  localRuntimeQueryCompilerInitializationFailure } from '../src/pipeline/local-query-compiler-initialization-failure.js';

const correlation = { nonce: 'a'.repeat(64), binding: `sha256:${'b'.repeat(64)}` };
// Independent compatibility vector from the existing witness contract; dropping
// a code during extraction must not silently shrink the parameterized controls.
const expectedMisses = ['input-changed', 'probe-changed', 'symlink-changed', 'virtual-changed',
  'resolution-changed', 'supplier-changed', 'options-changed', 'output-corrupt', 'witness-bound',
  'read-indeterminate', 'configuration-unclosed', 'resolution-unclosed', 'plugin-unclosed'];
it.each(expectedMisses)('witness diagnostic %s survives actual startup/refusal decoders and issued public error projection', miss => {
  const phase = localDevDiscoveryClosureFailurePhase('witness', miss);
  if (!phase) throw Error('CLOSED_WITNESS_PHASE_REQUIRED');
  expect(phase).toBe(`source-closure-witness-${miss}`);
  expect(localDevQueryProcessFailurePhases.filter(value => value === phase)).toHaveLength(1);
  const startup = localDevQueryStartupPacket(correlation, phase);
  const refusal = localDevQueryProcessRefusal(correlation, phase);
  expect(readLocalDevQueryProcessStartup(startup, correlation)).toEqual(startup);
  expect(readLocalDevQueryProcessRefusal(refusal, correlation)).toEqual(refusal);
  expect(readLocalDevQueryProcessRefusal({ ...refusal, nonce: 'f'.repeat(64) }, correlation)).toBeUndefined();
  expect(readLocalDevQueryProcessRefusal({ ...refusal, privatePath: '/private/NEVER' }, correlation)).toBeUndefined();
  const error = localRuntimeQueryCompilerInitializationError({ check: 'transport', compilerFailurePhase: phase,
    compilerStartupPhase: phase, compilerInitializationStep: 'ready-wait' });
  expect(localRuntimeQueryCompilerInitializationFailure(error)).toEqual({ code: 'LOCAL_DEV_QUERY_API_RUNTIME_CHECKPOINT_REQUIRED',
    check: 'initialize', compilerCheck: 'transport', compilerPhase: phase, compilerStartupPhase: phase,
    compilerInitializationStep: 'ready-wait' });
});

it('witness diagnostic extraction preserves the existing closed miss reader identity and all unknown refusals', () => {
  expect(artifactWitnessMisses).toEqual(expectedMisses);
  expect(compatibilityReader).toBe(isArtifactWitnessMiss);
  for (const value of artifactWitnessMisses) expect(compatibilityReader(value)).toBe(true);
  for (const value of [undefined, null, 1, true, {}, 'PRIVATE', 'witness-bound EXTRA']) expect(compatibilityReader(value)).toBe(false);
});

it('witness diagnostic fallback keeps legacy generic phases and never attaches an unrelated miss', () => {
  for (const value of [undefined, null, {}, 'PRIVATE']) {
    expect(localDevDiscoveryClosureFailurePhase('witness', value)).toBe('source-closure-witness');
  }
  expect(localDevDiscoveryClosureFailurePhase('resolver', 'input-changed')).toBe('source-closure-resolver');
  expect(localDevDiscoveryClosureFailurePhase('PRIVATE', 'input-changed')).toBeUndefined();
});

it('witness diagnostic accepts no payload, coercion, getter or proxy trap as a closed label', () => {
  let touched = 0;
  const deny = () => { touched++; throw Error('PRIVATE'); };
  const proxy = new Proxy({}, { get: deny, ownKeys: deny, getOwnPropertyDescriptor: deny, getPrototypeOf: deny });
  const getter = { get reason() { return deny(); }, toString: deny, valueOf: deny };
  for (const value of [proxy, getter]) {
    expect(localDevDiscoveryClosureFailurePhase(value, value)).toBeUndefined();
    expect(localDevDiscoveryClosureFailurePhase('witness', value)).toBe('source-closure-witness');
  }
  expect(touched).toBe(0);
});

it('first-bound counts survive real packet round trips and the issued public projection without granting identity', () => {
  const phase = 'source-closure-witness-witness-bound';
  const bound = { origin: 'resolver', limit: 'session-count', observed: 16384, incoming: 1, maximum: 16384 } as const; // typecast: fixed diagnostic test DATA only.
  const startup = localDevQueryStartupPacket(correlation, phase, bound), refusal = localDevQueryProcessRefusal(correlation, phase, bound);
  expect(readLocalDevQueryProcessStartup(JSON.parse(JSON.stringify(startup)), correlation)).toEqual(startup);
  expect(readLocalDevQueryProcessRefusal(JSON.parse(JSON.stringify(refusal)), correlation)).toEqual(refusal);
  const error = localRuntimeQueryCompilerInitializationError({ check: 'transport', compilerFailurePhase: phase,
    compilerStartupPhase: phase, compilerInitializationStep: 'ready-wait', compilerWitnessBound: startup.witnessBound });
  expect(localRuntimeQueryCompilerInitializationFailure(error)?.compilerWitnessBound).toEqual(bound);
  expect(localRuntimeQueryCompilerInitializationFailure({ ...error })).toBeUndefined();
  expect(localRuntimeQueryCompilerInitializationFailure(localRuntimeQueryCompilerInitializationError({ compilerWitnessBound: bound }))?.compilerWitnessBound).toBeUndefined();
});

it('rejects malformed bound frames, unknown fields, wrong phases, nonfinite counts, accessors and proxies without inspection', () => {
  const phase = 'source-closure-witness-witness-bound';
  const bound = { origin: 'resolver', limit: 'session-count', observed: 16384, incoming: 1, maximum: 16384 };
  let touched = 0; const deny = () => { touched++; throw Error('PRIVATE'); };
  const proxy = new Proxy({}, { get: deny, ownKeys: deny, getOwnPropertyDescriptor: deny, getPrototypeOf: deny });
  const variants = [proxy, { ...bound, get observed() { return deny(); } }, { ...bound, privatePath: '/PRIVATE' },
    { ...bound, origin: 'PRIVATE' }, { ...bound, limit: 'PRIVATE' }, { ...bound, observed: NaN }, { ...bound, incoming: Infinity },
    { ...bound, incoming: -1 }, { ...bound, maximum: 16385 }, { ...bound, observed: 0 }];
  for (const witnessBound of variants) {
    const packet = { ...localDevQueryStartupPacket(correlation, phase), witnessBound };
    expect(readLocalDevQueryProcessStartup(packet, correlation)).toBeUndefined();
    expect(readLocalDevQueryProcessRefusal({ ...packet, kind: 'refused' }, correlation)).toBeUndefined();
  }
  expect(readLocalDevQueryProcessStartup({ ...localDevQueryStartupPacket(correlation, 'source-boot'), witnessBound: bound }, correlation)).toBeUndefined();
  expect(() => localDevQueryStartupPacket(correlation, 'source-boot', { ...bound, origin: 'resolver', limit: 'session-count' })).toThrow('INPUT_INVALID');
  expect(touched).toBe(0);
});
