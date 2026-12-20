// Neutral fixture: a workflow step hands its models to a helper inside an object literal (a record property, a spread
// and an array element), never as bare arguments.
import { type } from '@archimancy/archimancy/dsl';
import { application, Audit, Entry, Tally } from './base.js';
import { settle } from './store.js';

const entryModels = { Entry };
const tallyPort = { tally: Tally };

export const Settle = application.workflow('neutral.nested-captures.settle.v1', {
  input: type({ id: 'string', value: 'number' }), output: type({ value: 'number' }),
}, { retries: 1 }, async function settleItem(input) {
  const audited = { audits: [Audit] };
  return { value: await settle({ entries: entryModels, ...tallyPort, ...audited }, input) };
});
export const composition = application.composition;
