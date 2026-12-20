import { applicationGraphFor } from '@archimancy/archimancy';
import { expect, it } from 'vitest';
import { application, ResolutionPublication } from './application.js';

it('names the dataset and query providers and exposes a versioned history query', () => {
  const ids = applicationGraphFor(application.composition)?.nodes.map((node) => node.id) ?? [];
  expect(ids).toEqual(expect.arrayContaining([
    'provider.lakehouse-dataset.v1alpha1.ticket-resolutions',
    'provider.lakehouse-query.v1alpha1.ticket-resolutions',
    'query.tickets.resolutions.v1',
  ]));
});

it('publishes each TicketClosed event once, in atomic manifests', () => {
  expect(ResolutionPublication.graphNode).toMatchObject({
    kind: 'lakehousePublication',
    sourceEventId: 'tickets.closed.v1',
    semantics: { publication: 'atomicManifest', frontier: 'sourceEvent', schemaEvolution: 'explicitRevision' },
  });
});
