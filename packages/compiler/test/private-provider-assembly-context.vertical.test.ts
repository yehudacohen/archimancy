import type { ApplicationProviderPrivateRuntime } from '@archimancy/archimancy';
import type { ApplicationProviderNode } from '@archimancy/core';
import { expect, it } from 'vitest';
import type { WorkflowPrivateProviderContract } from '../src/application-workflows/contracts.js';
import { privateProviderBranchVariable, privateProviderRuntimeVariable } from '../src/application-workflows/provider-private-runtime.js';
import { generatedWorkflowPrivateProviderSource } from '../src/application-workflows/source.js';

const provider: ApplicationProviderNode = {
  id: 'provider.neutral-profile', kind: 'provider', name: 'neutral-profile',
  stability: 'stable', interface: 'NeutralProvider', implementation: 'external',
};
const selected = {
  application: 'neutral-application', name: 'local', digest: 'profile-digest',
  implementationId: 'implementation-neutral',
};
type Runtime = ApplicationProviderPrivateRuntime<Record<string, never>, Record<string, never>>;
function contract(assemblyProfile: WorkflowPrivateProviderContract['assemblyProfile'] = selected): WorkflowPrivateProviderContract {
  return {
    provider, selectedBy: 'deployment.profile', implementationId: selected.implementationId,
    ...(assemblyProfile ? { assemblyProfile } : {}),
    branches: [{
      variant: 'local', postgres: [], runtime: {
        apiVersion: 'archimancy.providerRuntime/v1alpha1', implementation: 'neutral',
        construct: { source: '() => ({})' }, validate: { source: '() => true' },
        credentials: [], postgres: [],
        // A policy string must never become the selected profile context.
        parameters: { assemblyProfile: { name: 'forged-policy' } },
        isolation: { secretDelivery: 'readOnlyVolume', construction: 'selectedWorkloadOnly', publicContractExposure: 'none' },
      },
    }],
  };
}
function emit(value: WorkflowPrivateProviderContract): string {
  return generatedWorkflowPrivateProviderSource({
    privateProviderEffects: { providers: [value] }, worker: { deployment: { taskSlots: 1 } },
  }).initialization;
}
function invoke(value: WorkflowPrivateProviderContract, construct: (runtime: Runtime) => object,
  variant = 'local'): Promise<object> {
  const source = emit(value);
  // Execute the real generated neutral constructor path, without module import,
  // file/credential/SQL access, child processes or a managed application.
  const run = new Function('construct', 'variant', `
    const ${privateProviderBranchVariable(provider.id, 'local', 'construct')} = () => construct;
    const ${privateProviderBranchVariable(provider.id, 'local', 'validate')} = () => () => true;
    const requiredEnv = () => variant;
    return (async () => { ${source} return ${privateProviderRuntimeVariable(provider.id)}; })();
  `);
  return run(construct, variant);
}

it('delivers immutable actual assembly context to a generated selected constructor', async () => {
  let calls = 0;
  const result = await invoke(contract(), runtime => {
    calls += 1;
    expect(runtime.assemblyProfile).toEqual(selected);
    expect(Object.isFrozen(runtime.assemblyProfile)).toBe(true);
    expect(Object.isFrozen(runtime)).toBe(true);
    expect(runtime.assemblyProfile?.name).toBe('local');
    return { accepted: runtime.assemblyProfile?.name === 'local' };
  });
  expect(result).toEqual({ accepted: true });
  expect(calls).toBe(1);
});

it('does not synthesize an assembly identity from legacy variant or parameters', async () => {
  const legacy = contract();
  const { assemblyProfile: _assemblyProfile, ...withoutContext } = legacy;
  const result = await invoke({ ...withoutContext, selectedBy: 'schema.spec.profile' }, runtime => {
    expect(Object.hasOwn(runtime, 'assemblyProfile')).toBe(false);
    return { admitted: runtime.assemblyProfile?.name === 'local' };
  });
  expect(result).toEqual({ admitted: false });
});

it('never runs the constructor under an unselected environment variant', async () => {
  let calls = 0;
  await expect(invoke(contract(), () => { calls += 1; return {}; }, 'production'))
    .rejects.toMatchObject({ code: 'ARCHIMANCY_PRIVATE_PROVIDER_VARIANT_UNAVAILABLE' });
  expect(calls).toBe(0);
});

it('does not let the constructor replace its frozen selected-profile metadata', async () => {
  const result = await invoke(contract(), runtime => {
    if (!runtime.assemblyProfile) throw new Error('Expected selected assembly context.');
    expect(Reflect.set(runtime.assemblyProfile, 'name', 'production')).toBe(false);
    expect(Reflect.set(runtime, 'assemblyProfile', { ...selected, name: 'production' })).toBe(false);
    return { name: runtime.assemblyProfile?.name };
  });
  expect(result).toEqual({ name: 'local' });
});

it.each([
  ['profile name', { ...selected, name: 'production' }],
  ['implementation', { ...selected, implementationId: 'other-implementation' }],
  ['application', { ...selected, application: '' }],
  ['digest', { ...selected, digest: '' }],
])('refuses inconsistent %s before generating a constructor', (_label, assemblyProfile) => {
  expect(() => emit(contract(assemblyProfile))).toThrow('selected assembly context does not match');
});

it('refuses assembly context on a legacy selection path', () => {
  expect(() => emit({ ...contract(), selectedBy: 'schema.spec.profile' }))
    .toThrow('selected assembly context does not match');
});
