import { expect, test } from 'vitest';
import { WorkflowEngine } from '../src/application-providers.js';
import { applicationCapabilityImplementationMetadata } from '../src/application-capability-implementation.js';
import { createApplicationAssemblyProfileCatalog } from '../src/application-assembly-profiles.js';

test('keeps exact local physical ports in the selected provider configuration and immutable identity', () => {
  const physical = { databasePort: 25441, apiPort: 25442, grpcPort: 25443 };
  const provider = WorkflowEngine.hatchet({ physical });
  physical.apiPort += 10;
  expect(provider.physical).toEqual({ databasePort: 25441, apiPort: 25442, grpcPort: 25443 });
  expect(Object.isFrozen(provider.physical)).toBe(true);
  const catalog = createApplicationAssemblyProfileCatalog('neutral-workflow-ports');
  const plan = catalog.profile('local', profile => profile.provide(WorkflowEngine, provider)).plan();
  expect(plan.implementations[0]?.configuration).toMatchObject({ physical: provider.physical });
  const changed = WorkflowEngine.hatchet({ physical });
  expect(applicationCapabilityImplementationMetadata(changed)?.configuration).not.toEqual(applicationCapabilityImplementationMetadata(provider)?.configuration);
  expect(WorkflowEngine.hatchet().physical).toBeUndefined();
});

test('refuses malformed and external physical declarations before authoring a binding', () => {
  let reads = 0;
  for (const options of [{ physical: undefined }, { physical: { apiPort: 25442 } },
    { physical: { databasePort: 25441, apiPort: 25441, grpcPort: 25443 } },
    { provision: false, physical: { databasePort: 25441, apiPort: 25442, grpcPort: 25443 } },
    { get physical() { reads++; return { databasePort: 25441, apiPort: 25442, grpcPort: 25443 }; } }]) {
    expect(() => Reflect.apply(WorkflowEngine.hatchet, undefined, [options])).toThrow(/LOCAL_HATCHET_PHYSICAL_PORTS/);
  }
  expect(reads).toBe(0);
});
