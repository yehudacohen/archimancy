import { expect, it } from 'vitest';
import { compilerBootstrapFailurePhases, readCompilerBootstrapFailurePhase, retainCompilerBootstrapFailurePhase } from '../src/bundling/compiler-bootstrap-failure-phase.js';
import { localDevQueryFailurePacket, localDevQueryProcessFailurePhases } from '../src/pipeline/local-dev-query-failure-phases.js';
import { readLocalRuntimeCompilerStartupDiagnostic } from '../src/pipeline/local-dev-runtime-footprint-refusal.js';
import { readLocalDevQueryProcessRefusal } from '../src/pipeline/local-dev-query-process-protocol.js';

const binding = { nonce: 'a'.repeat(64), binding: `sha256:${'b'.repeat(64)}` };
it.each([
  ['COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=timeout', 'checkpoint-timeout'],
  ['COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=asset-toolchain', 'checkpoint-asset-toolchain'],
  ['COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=asset-url-literal', 'checkpoint-asset-url-literal'],
  ['COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=asset-url-literal-empty', 'checkpoint-asset-url-literal-empty'],
  ['COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=asset-url-literal-file', 'checkpoint-asset-url-literal-file'],
  ['COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=asset-url-literal-rooted', 'checkpoint-asset-url-literal-rooted'],
  ['COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=asset-url-literal-other-scheme', 'checkpoint-asset-url-literal-other-scheme'],
  ['COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=asset-url-literal-relative-form', 'checkpoint-asset-url-literal-relative-form'],
  ['COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=asset-url-literal-relative-query', 'checkpoint-asset-url-literal-relative-query'],
  ['COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=asset-url-literal-relative-fragment', 'checkpoint-asset-url-literal-relative-fragment'],
  ['COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=asset-url-literal-relative-encoding', 'checkpoint-asset-url-literal-relative-encoding'],
  ['COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=asset-url-literal-relative-control', 'checkpoint-asset-url-literal-relative-control'],
  ['COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=asset-url-literal-relative-whitespace', 'checkpoint-asset-url-literal-relative-whitespace'],
  ['COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=asset-url-literal-relative-backslash', 'checkpoint-asset-url-literal-relative-backslash'],
  ['COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=asset-url-literal-relative-directory', 'checkpoint-asset-url-literal-relative-directory'],
  ['COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=asset-input', 'checkpoint-asset-input'],
  ['COMPILER_INSTALLED_BOOTSTRAP_UNAVAILABLE check=entry-import', 'installed-bootstrap-entry-import'],
  ['COMPILER_OWNED_TOOLCHAIN_UNAVAILABLE check=storage', 'owned-toolchain-storage'],
  ['COMPILER_OWNED_API_UNAVAILABLE check=currentness', 'owned-api-currentness'],
])('preserves the inner closed label through both actual wrapper families: %s', (message, phase) => {
  const original = new Error(message);
  const bootstrap = retainCompilerBootstrapFailurePhase(new Error('COMPILER_INSTALLED_BOOTSTRAP_UNAVAILABLE check=checkpoint-call'), original);
  const unit = retainCompilerBootstrapFailurePhase(new Error('COMPILER_EXECUTION_UNIT_UNAVAILABLE check=currentness'), bootstrap);
  expect(readCompilerBootstrapFailurePhase(unit)).toBe(phase);
  expect(JSON.stringify(unit)).toBe('{}');
  expect(Object.getOwnPropertyDescriptor(unit, 'compilerBootstrapFailurePhase')).toMatchObject({ value: phase, enumerable: false, configurable: false, writable: false });
  expect(unit).not.toHaveProperty('cause');
  expect(readCompilerBootstrapFailurePhase(new Error(unit.message))).toBeUndefined(); // Removal loses the inner cause.
});
it('round-trips EVERY produced label through the actual cold and warm refusal decoders', () => {
  for (const phase of compilerBootstrapFailurePhases) {
    expect(localDevQueryProcessFailurePhases).toContain(phase);
    const packet = localDevQueryFailurePacket(binding, phase);
    expect(readLocalRuntimeCompilerStartupDiagnostic(packet, binding)).toEqual(packet);
    expect(readLocalDevQueryProcessRefusal(packet, binding)).toEqual(packet);
    expect(JSON.stringify(packet)).not.toContain('UNAVAILABLE');
    expect(readLocalRuntimeCompilerStartupDiagnostic(packet, { ...binding, nonce: 'c'.repeat(64) })).toBeUndefined();
  }
});
it('rejects unknown/partial/private error text and never invokes proxy, message or cause hooks', () => {
  let hooks = 0; const deny = () => { hooks++; throw Error('PRIVATE'); };
  for (const cause of [null, 'COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=timeout',
    { message: 'COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=timeout' },
    new Error('COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=unknown'),
    new Error('COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=timeout /private/secret'),
    Object.defineProperty(Error(), 'message', { get: deny }),
    new Proxy(Error(), { getPrototypeOf: deny, getOwnPropertyDescriptor: deny }),
    Object.defineProperty(Error('PRIVATE'), 'cause', { get: deny })]) expect(readCompilerBootstrapFailurePhase(cause)).toBeUndefined();
  expect(hooks).toBe(0);
  const packet = { ...localDevQueryFailurePacket(binding, 'checkpoint-timeout'), phase: '/private/secret' };
  expect(readLocalRuntimeCompilerStartupDiagnostic(packet, binding)).toBeUndefined();
  expect(readLocalDevQueryProcessRefusal(packet, binding)).toBeUndefined();
});
it('frozen or already occupied error slots preserve the original fatal outcome', () => {
  const original = Error('COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=timeout');
  const frozen = Object.freeze(Error('UNRELATED'));
  expect(retainCompilerBootstrapFailurePhase(frozen, original)).toBe(frozen);
  const occupied = Object.defineProperty(Error('UNRELATED'), 'compilerBootstrapFailurePhase', { value: 'PRIVATE', enumerable: false });
  expect(retainCompilerBootstrapFailurePhase(occupied, original)).toBe(occupied);
  expect(readCompilerBootstrapFailurePhase(occupied)).toBeUndefined();
});
