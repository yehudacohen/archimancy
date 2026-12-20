import { describe, expect, it } from 'vitest';
import { applicationResourceDisplayName } from '../src/resource-display-name.js';

const lengthPrefixed = (parts: readonly string[]) => parts.map(part => `${part.length}:${part}`).join('|');
const provider = (capability: string, implementation: readonly string[], member: string) =>
  `archimancy://applications/neutral-app/providers/${encodeURIComponent(lengthPrefixed([capability, lengthPrefixed(implementation)]))}.${member}`;

describe('Alchemy progress names', () => {
  it('names a provider implementation member by interface, constructor and member', () => {
    expect(applicationResourceDisplayName(provider('ActorRuntime@v1alpha1',
      ['binding', 'ActorRuntime@v1alpha1', '@archimancy/archimancy', 'ActorRuntime.rivet', 'ActorRuntime@v1alpha1:default'], 'container')))
      .toBe('ActorRuntime (ActorRuntime.rivet) container');
    expect(applicationResourceDisplayName(provider('TransactionalDatabase@v1alpha1',
      ['binding', 'TransactionalDatabase@v1alpha1', '@archimancy/archimancy', 'Database.postgres.local', 'TransactionalDatabase@v1alpha1:reports'], 'data')))
      .toBe('TransactionalDatabase (Database.postgres.local) reports data');
    expect(applicationResourceDisplayName(provider('Search@v1alpha1',
      ['named', 'Search@v1alpha1', 'neutral-provider', 'Search.neutral', 'catalog'], 'engine-ready')))
      .toBe('Search (Search.neutral) catalog engine-ready');
  });

  it('leaves every other logical ID unchanged', () => {
    for (const id of ['runtime:http:server.api', 'migration:local-migration-abc', 'archimancy://applications/neutral-app/providers/not-a-key',
      'archimancy://applications/neutral-app/providers/%E0%A4%A.container']) {
      expect(applicationResourceDisplayName(id)).toBe(id);
    }
  });
});
