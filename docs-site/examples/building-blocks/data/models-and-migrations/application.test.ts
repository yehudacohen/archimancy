import { applicationGraphFor } from '@archimancy/archimancy';
import { expect, it } from 'vitest';
import { application } from './application.js';

it('promotes the four tables and binds their committed migrations', () => {
  const graph = applicationGraphFor(application.composition);
  const models = graph?.nodes.filter((node) => node.kind === 'model').map((node) => node.id).sort();
  expect(models).toEqual(['model.customer', 'model.message', 'model.team', 'model.ticket']);

  const ticket = graph?.nodes.find((node) => node.id === 'model.ticket');
  expect(ticket?.kind === 'model' ? ticket.native?.artifact.migrations : undefined).toEqual({ path: '../drizzle' });
});
