import { expect, it } from 'vitest';
import { applicationRuntimeEndpointEnvironmentName, type ApplicationRuntimeEndpointDependency } from '@archimancy/deployment-contract';
import { typeKroRuntimeEndpointReferences } from '../src/pipeline/runtime-endpoint-references.js';

it('preserves all endpoint phases through the shared actual public-bundle projection without serializing omitted values', () => {
  const base = { nodeId: 'provider.neutral-host', environmentName: applicationRuntimeEndpointEnvironmentName('provider.neutral-host') };
  const endpoints: ApplicationRuntimeEndpointDependency[] = [base, { ...base, requiredAt: 'startup' }, { ...base, requiredAt: 'invocation' }];
  expect(typeKroRuntimeEndpointReferences(endpoints)).toEqual(endpoints);
  expect(typeKroRuntimeEndpointReferences([base])[0]).not.toHaveProperty('requiredAt');
  expect(JSON.parse(JSON.stringify(typeKroRuntimeEndpointReferences(endpoints)))).toEqual(endpoints);
});
