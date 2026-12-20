import { describe, expect, it } from 'vitest';
import { defaultOutputRetention } from '../src/cli-implementation.js';

describe('qualification output retention parsing', () => {
  it.each([
    ['.archimancy/check', 'ephemeral'],
    ['nested/.archimancy/c875-run', 'ephemeral'],
    ['/tmp/project/.archimancy/c875-run', 'ephemeral'],
  ])('classifies %s as %s', (path, expected) => {
    expect(defaultOutputRetention(path)).toBe(expected);
  });

  it.each(['.archimancy-check', 'nested/archimancy/check', 'dist/.archimancy-check'])('does not classify lookalike %s as qualification output', (path) => {
    expect(defaultOutputRetention(path)).toBe('retained');
  });

  it('retains the default deployable output when no path is supplied', () => {
    expect(defaultOutputRetention(undefined)).toBe('retained');
  });
});
