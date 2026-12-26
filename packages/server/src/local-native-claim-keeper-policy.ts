const MAXIMUM_RENEWAL_EXPIRY_MARGIN_MS = 2_000;
const MAXIMUM_INITIAL_RETRY_DELAY_MS = 100;
const MINIMUM_INITIAL_RETRY_DELAY_MS = 10;

/**
 * Computes how long before lease expiry the claim keeper stops retrying failed
 * renewals so a lease never lapses unnoticed. Preserves `2_000ms` for standard
 * leases (`ttlMs >= 8_000`) while scaling down to `ttlMs / 4` for short leases
 * so transient `SQLITE_BUSY` errors remain retryable.
 */
export function localNativeRenewalExpiryMarginMs(ttlMs: number): number {
  return Math.min(MAXIMUM_RENEWAL_EXPIRY_MARGIN_MS, Math.floor(ttlMs / 4));
}

/**
 * Computes the initial retry backoff delay after a failed renewal attempt.
 * Preserves `100ms` for `ttlMs >= 600` while scaling down for shorter test
 * leases (floored at `10ms`).
 */
export function localNativeInitialRenewalRetryDelayMs(ttlMs: number): number {
  return Math.min(MAXIMUM_INITIAL_RETRY_DELAY_MS, Math.max(MINIMUM_INITIAL_RETRY_DELAY_MS, Math.floor(ttlMs / 6)));
}

/**
 * Returns `true` when another renewal retry can still finish before the lease
 * enters its terminal expiry margin.
 */
export function canRetryLocalNativeRenewal(
  nowUnixMs: number,
  delayMs: number,
  leaseExpiresAtUnixMs: number,
  ttlMs: number,
): boolean {
  return nowUnixMs + delayMs + localNativeRenewalExpiryMarginMs(ttlMs) < leaseExpiresAtUnixMs;
}
