import { app } from '@archimancy/archimancy';
import { field, model } from '@archimancy/archimancy/drizzle';
import { describe, expect, it } from 'vitest';
import { createDeterministicNativeModelOperationRuntime } from '../src/native-model-operation-runtime.js';

const application = app('deterministic-count-aggregate-fixture');
const database = application.database.postgres('application', {
  schema: {
    entries: model('test_ledger_entries', {
      id: field.text('id').primaryKey(),
      region: field.text('region'),
      status: field.text('status').notNull(),
      amountCents: field.integer('amount_cents').notNull(),
    }, { name: 'TestLedgerEntry' }),
  },
});
const TestLedgerEntry = application.model(database.schema.entries, { name: 'TestLedgerEntry', database });

describe('deterministic native model count and aggregate', () => {
  it('computes count, grouped sum/count, and refuses overflow in the deterministic runtime', async () => {
    const runtime = createDeterministicNativeModelOperationRuntime({
      TestLedgerEntry: [
        { id: '1', value: { id: '1', region: 'east', status: 'posted', amountCents: 100 } },
        { id: '2', value: { id: '2', region: 'east', status: 'posted', amountCents: 250 } },
        { id: '3', value: { id: '3', region: 'west', status: 'posted', amountCents: 400 } },
        { id: '4', value: { id: '4', region: null, status: 'posted', amountCents: 50 } },
        { id: '5', value: { id: '5', region: 'east', status: 'void', amountCents: 999 } },
      ],
    });

    const { output } = await runtime.execute({
      commandId: 'agg-1',
      now: '2026-12-06T00:00:00.000Z',
      operation: async () => {
        const total = await TestLedgerEntry.count();
        const posted = await TestLedgerEntry.count({ where: { status: 'posted' } });
        const byRegion = await TestLedgerEntry.aggregate({
          where: { status: 'posted' },
          groupBy: ['region'],
          sum: ['amountCents'],
        });
        const grandTotal = await TestLedgerEntry.aggregate({
          where: { status: 'posted' },
          sum: ['amountCents'],
        });
        return { total, posted, byRegion, grandTotal };
      },
    });

    expect(output).toEqual({
      total: 5,
      posted: 4,
      byRegion: [
        { group: { region: null }, count: 1, sum: { amountCents: 50 } },
        { group: { region: 'east' }, count: 2, sum: { amountCents: 350 } },
        { group: { region: 'west' }, count: 1, sum: { amountCents: 400 } },
      ],
      grandTotal: [
        { group: {}, count: 4, sum: { amountCents: 800 } },
      ],
    });

    await expect(runtime.execute({
      commandId: 'agg-2',
      now: '2026-12-06T00:00:00.000Z',
      operation: () => TestLedgerEntry.aggregate({ groupBy: ['id'], limit: 2 }),
    })).rejects.toThrow(/archimancy-command-participant-aggregate-limit-exceeded/u);
  });
});
