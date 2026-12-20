import { inspectApplicationProviderPackageConformance } from '@archimancy/testing';
import { expect, it } from 'vitest';
import { createKeywordSpamCheck, isSpamCheck, SpamCheck } from './spam-check.js';

it('registers SpamCheck deterministically with its guarantees', () => {
  const contract = SpamCheck.contract;
  if (!contract) throw new Error('SpamCheck has no contract.');
  const report = inspectApplicationProviderPackageConformance({
    interface: 'SpamCheck',
    version: 'v1',
    implementation: createKeywordSpamCheck({ blockedWords: ['lottery'], threshold: 1 }),
    accepts: isSpamCheck,
    register: () => ({ ...contract, surface: 'experimentalSurface', support: 'implemented', diagnostics: [] }),
    requiredGuarantees: ['the same message scores the same within one provider configuration'],
  });
  expect(report.checks.filter(check => !check.passed)).toEqual([]);
  expect(report.ok).toBe(true);
});

it('scores a message by its blocked words', async () => {
  const check = createKeywordSpamCheck({ blockedWords: ['lottery', 'wire transfer'], threshold: 2 });
  await expect(check.score({ subject: 'You won the lottery', body: 'Send a wire transfer' }))
    .resolves.toEqual({ spam: true, score: 1 });
  await expect(check.score({ subject: 'Invoice question', body: 'I was charged twice' }))
    .resolves.toEqual({ spam: false, score: 0 });
});
