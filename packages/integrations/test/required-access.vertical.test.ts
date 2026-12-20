import { applicationRelationalModelOptionsFor } from '@archimancy/archimancy/drizzle';
import { describe, expect, it } from 'vitest';
import {
  applicationIntegrationConnections,
} from '../src/schema.js';

describe('integrations model access authority', () => {
  it('requires trusted principal scope for every scope-bearing application model', () => {
    for (const model of [
      applicationIntegrationConnections,
    ]) {
      expect(applicationRelationalModelOptionsFor(model).access).toBe('required');
    }
  });
});
