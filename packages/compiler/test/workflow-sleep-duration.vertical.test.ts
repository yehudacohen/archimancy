// Neutral regression: context.sleep takes the duration forms authors write and refuses a bad one with a clear error,
// instead of failing at run time inside the engine's own grammar.
import { describe, expect, it } from 'vitest';
import { workflowSleepDurationHelperSource } from '../src/application-workflows/source.js';

class NonRetryableError extends Error {}
// typecast: Function evaluates the emitted helper text, so its result is untyped; the helper maps a duration to a string.
const normalize = new Function('NonRetryableError', `${workflowSleepDurationHelperSource}\nreturn workflowSleepDuration;`)(NonRetryableError) as (duration: unknown) => string;

describe('workflow sleep duration', () => {
  it.each([
    ['15s', '15s'], ['15000ms', '15s'], ['1500ms', '2s'], ['500ms', '1s'], ['10m', '10m'], ['90m', '1h30m'],
    ['1h30m5s', '1h30m5s'], ['1.5s', '2s'], ['2h', '2h'], ['1d', '24h'], ['1m30s', '1m30s'], [' 30s ', '30s'],
  ])('accepts %s as %s', (given, expected) => { expect(normalize(given)).toBe(expected); });

  it.each(['', 'soon', '15', '0s', '-5s', '1x', 's', 42, undefined])('refuses %s', (given) => {
    expect(() => normalize(given)).toThrow(NonRetryableError);
  });
});
