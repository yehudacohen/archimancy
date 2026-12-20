import { applicationRelationalModelOptionsFor } from '@archimancy/archimancy/drizzle';
import { describe, expect, it } from 'vitest';
import {
  applicationBudgetReservations,
  applicationEntitlements,
  applicationProviderCalls,
  applicationProviderCostRecords,
  applicationUsageFacts,
} from '../src/schema.js';

describe('usage model access authority', () => {
  it('requires trusted principal scope for every scope-bearing application model', () => {
    for (const model of [
      applicationUsageFacts,
      applicationEntitlements,
      applicationProviderCalls,
      applicationProviderCostRecords,
      applicationBudgetReservations,
    ]) {
      expect(applicationRelationalModelOptionsFor(model).access).toBe('required');
    }
  });
});
