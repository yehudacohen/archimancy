import { applicationRelationalModelOptionsFor } from '@archimancy/archimancy/drizzle';
import { describe, expect, it } from 'vitest';
import {
  applicationEvaluationRuns,
} from '../src/schema.js';

describe('evals model access authority', () => {
  it('requires trusted principal scope for every scope-bearing application model', () => {
    for (const model of [
      applicationEvaluationRuns,
    ]) {
      expect(applicationRelationalModelOptionsFor(model).access).toBe('required');
    }
  });
});
