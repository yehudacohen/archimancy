// Neutral fixture: the step hands a helper an imported module facade (a model beside a method) inside an object literal.
import { type } from '@archimancy/archimancy/dsl';
import { application, ledger } from './base.js';

async function record(ports: { readonly ledger: typeof ledger }, id: string, value: number): Promise<number> {
  await ports.ledger.Audit.insert({ id, note: ports.ledger.describe(value) });
  return value;
}

export const Record = application.workflow('neutral.nested-captures.facade.v1', {
  input: type({ id: 'string', value: 'number' }), output: type({ value: 'number' }),
}, { retries: 1 }, async function recordItem(input) {
  return { value: await record({ ledger }, input.id, input.value) };
});
export const composition = application.composition;
