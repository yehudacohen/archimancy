import { describe, expect, test } from 'vitest';
import {
  canRetryLocalNativeRenewal,
  localNativeInitialRenewalRetryDelayMs,
  localNativeRenewalExpiryMarginMs,
} from '../src/local-native-claim-keeper-worker.js';

describe('local native claim keeper renewal retry policy', () => {
  test('preserves production 30s defaults verbatim', () => {
    expect(localNativeRenewalExpiryMarginMs(30_000)).toBe(2_000);
    expect(localNativeInitialRenewalRetryDelayMs(30_000)).toBe(100);
    expect(localNativeRenewalExpiryMarginMs(8_000)).toBe(2_000);
    expect(localNativeInitialRenewalRetryDelayMs(8_000)).toBe(100);
  });

  test('allows transient renewal retries on short-TTL leases while failing closed inside the expiry margin', () => {
    const now = 10_000;
    for (const ttlMs of [600, 150, 90]) {
      const margin = localNativeRenewalExpiryMarginMs(ttlMs);
      const initialDelay = localNativeInitialRenewalRetryDelayMs(ttlMs);
      const acquiredLowerBoundExpiry = now + Math.floor(ttlMs / 2);

      expect(margin).toBeLessThan(ttlMs);
      expect(canRetryLocalNativeRenewal(now, initialDelay, acquiredLowerBoundExpiry, ttlMs)).toBe(true);

      // Once inside the expiry margin, retries stop immediately so the lease cannot lapse unnoticed.
      expect(canRetryLocalNativeRenewal(acquiredLowerBoundExpiry - margin, initialDelay, acquiredLowerBoundExpiry, ttlMs)).toBe(false);
      expect(canRetryLocalNativeRenewal(acquiredLowerBoundExpiry - initialDelay - margin, initialDelay, acquiredLowerBoundExpiry, ttlMs)).toBe(false);
    }
    expect(localNativeRenewalExpiryMarginMs(600)).toBe(150);
    expect(localNativeInitialRenewalRetryDelayMs(600)).toBe(100);
    for (const invalidTtl of [0, -100, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(localNativeRenewalExpiryMarginMs(invalidTtl)).toBe(0);
      expect(canRetryLocalNativeRenewal(now, 10, now + 10_000, invalidTtl)).toBe(false);
    }
  });
});
