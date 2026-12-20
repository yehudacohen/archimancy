import { applicationRelationalModelOptionsFor } from '@archimancy/archimancy/drizzle';
import { describe, expect, it } from 'vitest';
import {
  applicationDocumentComments,
  applicationDocuments,
} from '../src/schema.js';

describe('documents model access authority', () => {
  it('requires trusted principal scope for every scope-bearing application model', () => {
    for (const model of [
      applicationDocuments,
      applicationDocumentComments,
    ]) {
      expect(applicationRelationalModelOptionsFor(model).access).toBe('required');
    }
  });
});
