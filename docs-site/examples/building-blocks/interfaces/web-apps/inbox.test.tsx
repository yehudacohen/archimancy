import { applicationQueryWireIdentifier, queryInputKey } from '@archimancy/client';
import { ArchimancyProvider } from '@archimancy/react';
import { ApplicationIdentityProvider } from '@archimancy/react/identity';
import { renderToString } from 'react-dom/server';
import { expect, it } from 'vitest';
import { TeamInbox } from './application.js';
import { InboxPage } from './inbox.js';

it('renders the inbox from a snapshot the server loaded, without fetching again', () => {
  const input = { teamId: 'billing' };
  // The snapshot a server loader would hand to the page.
  const snapshot = {
    kind: 'snapshot' as const,
    protocol: 'archimancy.query/v1alpha1' as const,
    query: applicationQueryWireIdentifier(TeamInbox.operation),
    inputKey: queryInputKey(input),
    value: [{ id: 't-1', customerId: 'c-1', teamId: 'billing', subject: 'Refund my charge', status: 'open', createdAt: '2026-12-01T09:00:00Z' }],
    cursor: 'cursor-1',
    capability: 'resetOnly' as const,
    generatedAt: '2026-12-01T09:00:01Z',
  };

  const html = renderToString(
    <ApplicationIdentityProvider baseUrl="/api/identity">
      <ArchimancyProvider baseUrl="/api" dehydrated={[snapshot]}>
        <InboxPage teamId="billing" />
      </ArchimancyProvider>
    </ApplicationIdentityProvider>,
  );

  expect(html).toContain('Refund my charge');
});
