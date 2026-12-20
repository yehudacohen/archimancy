import { chat } from '@tanstack/ai';
import { describe, it } from 'vitest';
import { applicationAITextAdapter } from '../src/index.js';
import { verifyCompatibleProvider } from './fixtures/compatible-provider.mjs';

describe('OpenAI-compatible provider transport', () => {
  it.each(['chat-completions', 'responses'])('preserves the %s protocol through the native TanStack loop', async api => {
    await verifyCompatibleProvider(applicationAITextAdapter, chat, api);
  });
});
