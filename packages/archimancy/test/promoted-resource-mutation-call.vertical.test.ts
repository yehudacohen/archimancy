import { getApplicationOperationContract } from '@archimancy/client';
import { crd } from '@archimancy/sdk';
import { type } from 'arktype';
import { expect, expectTypeOf, it } from 'vitest';
import { promoteKubernetesResource } from '../src/native-models.js';

it('preserves the raw resource create identity and single-input public contract during promotion', () => {
  const resource = crd({
    apiVersion: 'neutral.example/v1', kind: 'NeutralEntry',
    spec: type({ value: 'string' }), status: type({ phase: 'string' }),
  });
  const original = resource.create;
  const promoted = promoteKubernetesResource(resource, 'NeutralEntry');
  expect(promoted).toBe(resource);
  expect(promoted.create).toBe(original);
  expect(getApplicationOperationContract(promoted.create)).toMatchObject({
    id: 'NeutralEntry.create', transport: 'command',
  });
  // Removing the narrowed decorated type reintroduces a second optional
  // argument into this public signature. No Kubernetes invocation is selected.
  expectTypeOf<Parameters<typeof promoted.create>['length']>().toEqualTypeOf<1>();
  expect(promoteKubernetesResource(resource, 'NeutralEntry').create).toBe(original);
});
