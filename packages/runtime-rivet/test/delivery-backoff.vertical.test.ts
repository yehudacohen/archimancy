import { describe, expect, test } from 'vitest';
import {
  isRetryableRivetEnvoyRegistrationError,
  rivetEnvoyRegistrationDelayMs,
  rivetRetryAfterHintMs,
  rivetTransientRetryDelayMs,
} from '../src/delivery-loop.js';
import {
  startRivetRegistryWithBackoff,
  withRivetRegistrationAdmission,
} from '../src/host.js';

describe('Rivet delivery loop transient backoff', () => {
  test('applies capped jittered exponential backoff from 250ms to 5s', () => {
    const low = [1, 2, 3, 4, 5, 6, 7].map((failures) => rivetTransientRetryDelayMs(failures, { random: () => 0 }));
    const high = [1, 2, 3, 4, 5, 6, 7].map((failures) => rivetTransientRetryDelayMs(failures, { random: () => 1 }));

    expect(low).toEqual([125, 250, 500, 1_000, 2_000, 2_500, 2_500]);
    expect(high).toEqual([250, 500, 1_000, 2_000, 4_000, 5_000, 5_000]);
  });

  test('desynchronizes concurrent pods recovering from an overload storm', () => {
    const samples = Array.from({ length: 50 }, (_, index) =>
      rivetTransientRetryDelayMs(4, { random: () => (index % 25) / 25 }),
    );
    expect(new Set(samples).size).toBe(25);
    expect(Math.min(...samples)).toBeGreaterThanOrEqual(1_000);
    expect(Math.max(...samples)).toBeLessThanOrEqual(2_000);
  });

  test('extracts and respects retry_after_ms hints from Rivet overload errors without exceeding max cap', () => {
    const overloadError = Object.assign(new Error('group=depot code=request_deadline_exceeded'), {
      group: 'depot',
      code: 'request_deadline_exceeded',
      metadata: { retry_after_ms: 100 },
    });
    expect(rivetRetryAfterHintMs(overloadError)).toBe(100);
    // Low 100ms server hint never undercuts jittered backoff floor on later attempts.
    expect(rivetTransientRetryDelayMs(3, { cause: overloadError, random: () => 0 })).toBe(500);

    const largerHint = new Error('wrapped 1013 envoy overload', {
      cause: { metadata: { retry_after_ms: 1_800 } },
    });
    expect(rivetRetryAfterHintMs(largerHint)).toBe(1_800);
    expect(rivetTransientRetryDelayMs(1, { cause: largerHint, random: () => 0 })).toBe(1_800);

    const hugeHint = { metadata: { retry_after_ms: 60_000 } };
    expect(rivetTransientRetryDelayMs(1, { cause: hugeHint, random: () => 0 })).toBe(5_000);
  });

  test('applies capped exponential backoff with full jitter on envoy registration refusals and honors retry_after only as a floor', () => {
    const refusal100 = new Error(
      'code=1013 reason="envoy.connect_unavailable;retry_after_ms=100" error="overloaded: The storage host refused the command (command_capacity); retry after 100 ms."',
    );
    expect(rivetRetryAfterHintMs(refusal100)).toBe(100);
    expect(isRetryableRivetEnvoyRegistrationError(refusal100)).toBe(true);
    expect(isRetryableRivetEnvoyRegistrationError(new Error('HTTP 401 unauthorized: invalid token'))).toBe(false);
    expect(isRetryableRivetEnvoyRegistrationError(new Error('pool.not_found'))).toBe(false);

    // A small 100ms server hint acts strictly as a floor and NEVER collapses retries to a flat 100ms storm.
    const floorSeries = [1, 2, 3, 4, 5, 6, 7, 8].map((attempt) =>
      rivetEnvoyRegistrationDelayMs(attempt, { cause: refusal100, random: () => 0 }),
    );
    const fullJitterHighSeries = [1, 2, 3, 4, 5, 6, 7, 8].map((attempt) =>
      rivetEnvoyRegistrationDelayMs(attempt, { cause: refusal100, random: () => 1 }),
    );
    const fullJitterMidSeries = [1, 2, 3, 4, 5, 6, 7, 8].map((attempt) =>
      rivetEnvoyRegistrationDelayMs(attempt, { cause: refusal100, random: () => 0.5 }),
    );
    expect(floorSeries).toEqual([100, 100, 100, 100, 100, 100, 100, 100]);
    expect(fullJitterHighSeries).toEqual([500, 1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000]);
    expect(fullJitterMidSeries).toEqual([250, 500, 1_000, 2_000, 4_000, 8_000, 15_000, 15_000]);

    // A larger server hint (3000ms) is respected as the floor on early attempts and still capped at maxDelayMs.
    const refusal3000 = new Error('envoy.connect_unavailable;retry_after_ms=3000');
    expect(rivetEnvoyRegistrationDelayMs(1, { cause: refusal3000, random: () => 0.2 })).toBe(3_000);
    expect(rivetEnvoyRegistrationDelayMs(5, { cause: refusal3000, random: () => 0.75 })).toBe(6_000);
    expect(rivetEnvoyRegistrationDelayMs(1, { cause: { metadata: { retry_after_ms: 90_000 } }, random: () => 0 })).toBe(30_000);
  });

  test('drains concurrent envoy registrations sequentially under overload bursts and fails fast on non-retryable auth errors', async () => {
    let activeRegistrations = 0;
    let peakConcurrentRegistrations = 0;
    const sleepCalls: number[] = [];
    const endpoint = 'http://rivet.example.svc:6420';

    const runOne = (id: number, failuresBeforeSuccess: number) =>
      withRivetRegistrationAdmission(endpoint, async () => {
        activeRegistrations += 1;
        peakConcurrentRegistrations = Math.max(peakConcurrentRegistrations, activeRegistrations);
        let attempts = 0;
        let shutdowns = 0;
        try {
          await startRivetRegistryWithBackoff(
            () => ({
              async startAndWait() {
                attempts += 1;
                if (attempts <= failuresBeforeSuccess) {
                  throw new Error(`envoy.connect_unavailable;retry_after_ms=100 (pod=${id})`);
                }
              },
              async shutdown() {
                shutdowns += 1;
              },
            }),
            {
              startupJitterMs: 1_000,
              random: () => 0.5,
              sleep: async (ms) => {
                sleepCalls.push(ms);
              },
            },
          );
          return { attempts, shutdowns };
        } finally {
          activeRegistrations -= 1;
        }
      });

    const results = await Promise.all([
      runOne(1, 2),
      runOne(2, 1),
      runOne(3, 0),
    ]);

    expect(peakConcurrentRegistrations).toBe(1);
    expect(results).toEqual([
      { attempts: 3, shutdowns: 2 },
      { attempts: 2, shutdowns: 1 },
      { attempts: 1, shutdowns: 0 },
    ]);
    // Pod 1: 500ms startup stagger + 250ms retry 1 + 500ms retry 2; Pod 2: 500ms stagger + 250ms retry 1; Pod 3: 500ms stagger.
    expect(sleepCalls).toEqual([500, 250, 500, 500, 250, 500]);

    // Non-retryable auth failure stops immediately on attempt 1 with zero retries.
    let authAttempts = 0;
    let authShutdowns = 0;
    const authSleeps: number[] = [];
    await expect(
      startRivetRegistryWithBackoff(
        () => ({
          async startAndWait() {
            authAttempts += 1;
            throw new Error('HTTP 401 unauthorized: invalid token');
          },
          async shutdown() {
            authShutdowns += 1;
          },
        }),
        {
          startupJitterMs: 0,
          sleep: async (ms) => {
            authSleeps.push(ms);
          },
        },
      ),
    ).rejects.toThrow(/unauthorized/u);
    expect(authAttempts).toBe(1);
    expect(authShutdowns).toBe(1);
    expect(authSleeps).toEqual([]);
  });
});
