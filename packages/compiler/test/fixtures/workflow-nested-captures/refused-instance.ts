// Neutral fixture: the step hands the helper a class instance that holds a model. The generated worker cannot rebuild
// it around the transaction's model handles, so compilation refuses it.
import { type } from '@archimancy/archimancy/dsl';
import { application, Audit, Entry, Tally } from './base.js';
import { settle, type SettlePorts } from './store.js';

class EntryPort {
  constructor(readonly Entry: SettlePorts['entries']['Entry']) {}
}
const entryPort = new EntryPort(Entry);

export const Settle = application.workflow('neutral.nested-captures.instance.v1', {
  input: type({ id: 'string', value: 'number' }), output: type({ value: 'number' }),
}, { retries: 1 }, async function settleItem(input) {
  return { value: await settle({ entries: entryPort, tally: Tally, audits: [Audit] }, input) };
});
export const composition = application.composition;
