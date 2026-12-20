import { applicationRelationalModelOptionsFor } from '@archimancy/archimancy/drizzle';
import { describe, expect, it } from 'vitest';
import {
  applicationApprovalReviews,
} from '../src/schema.js';

describe('approvals model access authority', () => {
  it('requires trusted principal scope for every scope-bearing application model', () => {
    for (const model of [
      applicationApprovalReviews,
    ]) {
      expect(applicationRelationalModelOptionsFor(model).access).toBe('required');
    }
  });
});
