import { applicationGraphFor } from '@archimancy/archimancy';
import { describe, expect, it } from 'vitest';
import { composition, environments, Inbox } from '../src/application';

describe('my-app', () => {
  it('composes one application with local and production environments', () => {
    expect(applicationGraphFor(composition)).toBeDefined();
    expect(Object.keys(environments.environments)).toEqual(['local', 'production']);
  });

  it('serves the Inbox view on GET /tickets', () => {
    const inbox = applicationGraphFor(composition)?.nodes.find((node) => node.id === 'query.Ticket.inbox');
    expect(Inbox.operation.id).toBe('Ticket.inbox');
    expect(inbox).toMatchObject({ kind: 'query', httpReads: [{ server: 'api', name: 'list-tickets', path: '/tickets' }] });
  });
});
