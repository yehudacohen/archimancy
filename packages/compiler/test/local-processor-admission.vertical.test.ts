import { expect, it } from 'vitest';
import { assertSelectedLocalProviderSet } from '../src/application-processors/index.js';

const graph = {
  apiVersion: 'archimancy.appGraph/v1alpha1', kind: 'ApplicationGraph',
  metadata: { name: 'admission' }, nodes: [], edges: [], providerRequirements: [], providerBindings: [],
  compatibility: { stablePublicApis: [], documentedInternalContracts: [], experimentalSurfaces: [], postV3Surfaces: [], labels: [] },
} as const;
const model = { provider: 'postgres', connectionKind: 'provider', providerNodeId: 'provider.db' } as const;

it('fails closed when a provider-backed processor has no selected plan', () => {
  expect(() => assertSelectedLocalProviderSet(graph, 'model.record', model, 'provider.events', undefined, 'processor.record'))
    .toThrow(/selected implementation plan/);
});

it('does not admit an external provider-shaped connection without a selected plan', () => {
  expect(() => assertSelectedLocalProviderSet(graph, 'model.record', { ...model, providerNodeId: 'external.db' }, 'provider.events', undefined, 'processor.record'))
    .toThrow(/selected implementation plan/);
});
