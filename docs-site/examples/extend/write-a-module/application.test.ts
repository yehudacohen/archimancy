import { applicationGraphFor } from '@archimancy/archimancy';
import { expect, it } from 'vitest';
import { composition } from './application.js';

it('adds the canned replies model and route to the application graph', () => {
  const ids = applicationGraphFor(composition)?.nodes.map(node => node.id) ?? [];
  expect(ids).toEqual(expect.arrayContaining(['model.canned-reply']));
});
