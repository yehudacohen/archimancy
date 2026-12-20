import { applicationRelationalModelOptionsFor } from '@archimancy/archimancy/drizzle';
import { describe, expect, it } from 'vitest';
import {
  applicationConversationMemory,
  applicationConversationRuns,
  applicationConversations,
} from '../src/schema.js';

describe('conversations model access authority', () => {
  it('requires trusted principal scope for every scope-bearing application model', () => {
    for (const model of [
      applicationConversations,
      applicationConversationRuns,
      applicationConversationMemory,
    ]) {
      expect(applicationRelationalModelOptionsFor(model).access).toBe('required');
    }
  });
});
