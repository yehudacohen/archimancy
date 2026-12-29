import { describe, expect, it } from 'vitest';
import {
  applicationCommandBookkeepingPublicStreamWindowEnv,
  applicationCommandBookkeepingReplayWindowEnv,
  defaultApplicationCommandBookkeepingRetention,
  maxApplicationCommandBookkeepingRetentionSeconds,
  resolveApplicationCommandBookkeepingRetentionFromEnv,
} from '../src/command-bookkeeping.js';

describe('resolveApplicationCommandBookkeepingRetentionFromEnv', () => {
  it('preserves defaults when env overrides are unset or blank', () => {
    expect(resolveApplicationCommandBookkeepingRetentionFromEnv(undefined, {})).toEqual(
      defaultApplicationCommandBookkeepingRetention,
    );
    expect(
      resolveApplicationCommandBookkeepingRetentionFromEnv(undefined, {
        [applicationCommandBookkeepingReplayWindowEnv]: '   ',
        [applicationCommandBookkeepingPublicStreamWindowEnv]: '',
      }),
    ).toEqual(defaultApplicationCommandBookkeepingRetention);
  });

  it('applies valid replayWindowSeconds and publicStreamWindowSeconds overrides over base retention', () => {
    const resolved = resolveApplicationCommandBookkeepingRetentionFromEnv(
      { auditWindowSeconds: 172_800, publishedOutboxWindowSeconds: 21_600 },
      {
        [applicationCommandBookkeepingReplayWindowEnv]: '14400',
        [applicationCommandBookkeepingPublicStreamWindowEnv]: '7200',
      },
    );
    expect(resolved).toEqual({
      replayWindowSeconds: 14_400,
      auditWindowSeconds: 172_800,
      publishedOutboxWindowSeconds: 21_600,
      publicStreamWindowSeconds: 7_200,
    });
  });

  it('fails closed on non-integer, out-of-range, or malformed retention env values', () => {
    for (const invalid of ['0', '-3600', '3599', '3600.5', '1e4', 'abc', String(maxApplicationCommandBookkeepingRetentionSeconds + 1)]) {
      expect(() =>
        resolveApplicationCommandBookkeepingRetentionFromEnv(undefined, {
          [applicationCommandBookkeepingReplayWindowEnv]: invalid,
        }),
      ).toThrow(/archimancy-command-bookkeeping-retention-invalid/u);
      expect(() =>
        resolveApplicationCommandBookkeepingRetentionFromEnv(undefined, {
          [applicationCommandBookkeepingPublicStreamWindowEnv]: invalid,
        }),
      ).toThrow(/archimancy-command-bookkeeping-retention-invalid/u);
    }
  });
});
