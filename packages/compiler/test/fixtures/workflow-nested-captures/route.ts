// Neutral fixture: an HTTP route hands an imported helper a bare model, an imported module facade inside an object
// literal, and a model's columns, bare and inside an object literal, as a query builder's operators take them. Routes
// are replayed into the application, so what the route's capture analysis found must survive that.
import { type } from '@archimancy/archimancy/dsl';
import { application, Audit, ledger } from './base.js';
import { archive, columnLabel, columnLabels, describeWith } from './store.js';

const api = application.http('api');
export const Archive = api.post('archive', '/archive', {
  input: type({ id: 'string' }), output: type({ note: 'string' }), authorize: () => true,
}, async function archiveItem({ input }) {
  await archive(Audit, input.id);
  return { note: `${describeWith({ ledger }, input.id)} ${columnLabel(Audit.note)} ${columnLabels({ id: Audit.id })}` };
});
export const composition = application.composition;
