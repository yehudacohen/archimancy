import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { expect, it } from 'vitest';
import { localDevWorkflowContract } from './fixtures/local-dev-workflow-contract.js';
import { createApplicationRequiredNativeEnvironment } from '../src/application-required-native-environment.js';
import { generatedWorkerSource } from '../src/application-workflows/source.js';
// Re-captured November 17 after intended producer changes (first captured at
// c10ae0e0 before qualification-producer changes); intentionally
// guards the normal producer separately from any private helper selection.
const expected: unknown = JSON.parse(readFileSync(new URL('./fixtures/local-dev-workflow-normal-hashes.json', import.meta.url), 'utf8'));
it.each(['local', 'kubernetes'] as const)('keeps all 30 normal %s worker variants byte-identical', target => {
  const hashes: Record<string, string> = {};
  for (let mask = 1; mask < 16; mask++) for (const callers of [false, true]) {
    hashes[`${target}:${mask}:${callers}`] = createHash('sha256').update(generatedWorkerSource(localDevWorkflowContract(mask, callers), target, createApplicationRequiredNativeEnvironment())).digest('hex');
  }
  if (!expected || typeof expected !== 'object') throw new Error('NEUTRAL_BASELINE');
  expect(hashes).toEqual(Object.fromEntries(Object.entries(expected).filter(([key]) => key.startsWith(`${target}:`))));
});
