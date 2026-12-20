import type { ApplicationProviderNode } from '@archimancy/core';
import { expect, it } from 'vitest';
import type { WorkflowPrivateProviderBranchContract } from '../src/application-workflows/contracts.js';
import { privateProviderBranchVariable, privateProviderRuntimeVariable } from '../src/application-workflows/provider-private-runtime.js';
import { generatedWorkflowPrivateProviderSource } from '../src/application-workflows/source.js';

const provider: ApplicationProviderNode = { id: 'provider.neutral', kind: 'provider', name: 'neutral',
  stability: 'stable', interface: 'NeutralProvider', implementation: 'external' };
function execute(callbacks: boolean, construct: () => unknown, validate: (value: unknown) => boolean,
  phases: (phase: string) => void, variant = 'local'): Promise<unknown> {
  const branch: WorkflowPrivateProviderBranchContract = callbacks
    ? { variant: 'local', postgres: [], callbackRuntime: { kind: 'captured-identity-callbacks', callbacks: [],
      validate: { source: '() => true' }, digest: '0'.repeat(64) } }
    : { variant: 'local', postgres: [], runtime: { apiVersion: 'archimancy.providerRuntime/v1alpha1', implementation: 'neutral',
      construct: { source: '() => ({})' }, validate: { source: '() => true' }, credentials: [], postgres: [],
      isolation: { secretDelivery: 'readOnlyVolume', construction: 'selectedWorkloadOnly', publicContractExposure: 'none' } } };
  const { initialization: source } = generatedWorkflowPrivateProviderSource({ privateProviderEffects: { providers: [
    { provider, selectedBy: 'neutral', branches: [branch] },
  ] }, worker: { deployment: { taskSlots: 1 } } });
  // Execute the actual generated neutral branch with inert constructor/validator
  // ports. No file/SQL/credential, managed app, imported generated module or process.
  const run = new Function('construct', 'validate', 'globalThis', 'variant', `
    const ${privateProviderBranchVariable(provider.id, 'local', 'construct')} = () => construct;
    const ${privateProviderBranchVariable(provider.id, 'local', 'validate')} = () => validate;
    const requiredEnv = () => variant;
    return (async () => { ${source} return ${privateProviderRuntimeVariable(provider.id)}; })();`);
  return Promise.resolve(run(construct, validate, { [Symbol.for('archimancy.internal.startup-phase/v1')]: phases }, variant));
}

it.each([false, true])('classifies a generated validator rejection without private identifiers (callbacks=%s)', async callbacks => {
  const phases: string[] = [];
  await expect(execute(callbacks, () => ({}), () => false, phase => phases.push(phase)))
    .rejects.toMatchObject({ code: 'ARCHIMANCY_PRIVATE_PROVIDER_VALIDATION_REJECTED' });
  expect(phases).toEqual(['private-constructor-pending', 'private-constructor-completed',
    'private-validation-pending', 'private-validation-completed']);
});

it.each([false, true])('preserves a thrown validator identity and its pending frontier (callbacks=%s)', async callbacks => {
  const cause = Object.freeze(new Error('NEUTRAL_PRIVATE_VALIDATOR'));
  const phases: string[] = [];
  await expect(execute(callbacks, () => ({}), () => { throw cause; }, phase => phases.push(phase))).rejects.toBe(cause);
  expect(phases).toEqual(['private-constructor-pending', 'private-constructor-completed', 'private-validation-pending']);
  expect(Object.hasOwn(cause, 'code')).toBe(false);
});

it.each([false, true])('retains constructor failure and original cause semantics (callbacks=%s)', async callbacks => {
  const cause = Object.freeze(new Error('NEUTRAL_PRIVATE_CONSTRUCTOR'));
  const phases: string[] = [];
  const result = execute(callbacks, () => { throw cause; }, () => true, phase => phases.push(phase));
  if (callbacks) await expect(result).rejects.toBe(cause);
  else {
    const wrapped = await result.catch(error => error);
    expect(wrapped).toMatchObject({ code: 'ARCHIMANCY_PRIVATE_PROVIDER_CONSTRUCTION_FAILED' });
    expect(Object.getOwnPropertyDescriptor(wrapped, 'cause')?.value).toBe(cause);
  }
  expect(phases).toEqual(['private-constructor-pending']);
});

it.each([false, true])('preserves successful instance/freeze and observer failure isolation (callbacks=%s)', async callbacks => {
  const instance = {}; let calls = 0;
  expect(await execute(callbacks, () => { calls++; return instance; }, value => value === instance,
    () => { throw new Error('NEUTRAL_OBSERVER'); })).toBe(instance);
  expect(calls).toBe(1); expect(Object.isFrozen(instance)).toBe(true);
});

it.each([false, true])('distinguishes a missing selected branch without constructor execution (callbacks=%s)', async callbacks => {
  let calls = 0;
  await expect(execute(callbacks, () => { calls++; return {}; }, () => true, () => {}, 'other'))
    .rejects.toMatchObject({ code: 'ARCHIMANCY_PRIVATE_PROVIDER_VARIANT_UNAVAILABLE' });
  expect(calls).toBe(0);
});

it.each([false, true])('does not replace freeze failure after successful validation (callbacks=%s)', async callbacks => {
  const cause = Object.freeze(new Error('NEUTRAL_FREEZE'));
  const phases: string[] = [];
  await expect(execute(callbacks, () => new Proxy({}, { preventExtensions() { throw cause; } }), () => true,
    phase => phases.push(phase))).rejects.toBe(cause);
  expect(phases.at(-1)).toBe('private-validation-completed');
});


it.each([false, true])('does not treat constructor completion as proof that validation ran (callbacks=%s)', async callbacks => {
  const phases: string[] = [];
  const unrelatedCause = Object.freeze(new Error('NEUTRAL_QUEUED_FAILURE'));
  let frontierAtUnrelatedWork: readonly string[] | undefined;
  let observedCause: unknown;
  const instance = {};
  const result = execute(callbacks, () => {
    // Actual constructor-scheduled microtasks: the first runs before the
    // helper's await continuation; the second before its caller resumes.
    // Capture the unrelated failure frontier without throwing into Vitest's
    // process. This inert control is not a real fatal-child reproduction.
    queueMicrotask(() => queueMicrotask(() => {
      frontierAtUnrelatedWork = [...phases]; observedCause = unrelatedCause;
    }));
    return instance;
  }, () => true, phase => phases.push(phase));
  expect(await result).toBe(instance);
  expect(frontierAtUnrelatedWork).toEqual(['private-constructor-pending', 'private-constructor-completed']);
  expect(observedCause).toBe(unrelatedCause);
  expect(Object.hasOwn(unrelatedCause, 'code')).toBe(false);
  expect(phases).toEqual(['private-constructor-pending', 'private-constructor-completed',
    'private-validation-pending', 'private-validation-completed']);
  expect(Object.isFrozen(instance)).toBe(true);
});
