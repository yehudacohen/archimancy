// Read-only own-process OS observation. No child application, Docker, claim,
// signaling or custody proof; the real M2 lifecycle gate runs separately.
import { expect, it } from 'vitest';
import { observeOwnedDarwinProcessBirth } from './fixtures/observe-process-birth.js';

it.skipIf(process.platform !== 'darwin')('observes a stable microsecond birth identity for the current owning test process', async () => {
  const before = await observeOwnedDarwinProcessBirth(process.pid);
  const after = await observeOwnedDarwinProcessBirth(process.pid);
  expect(before.pid).toBe(process.pid);
  expect(before.seconds).toBeGreaterThan(0);
  // Independent Node uptime cross-check: a constant or fabricated birth value
  // must not pass merely because two samples agree. This process just started.
  const expectedBirthMs = Date.now() - process.uptime() * 1000;
  expect(Math.abs(before.seconds * 1000 + before.microseconds / 1000 - expectedBirthMs)).toBeLessThan(2000);
  expect(before.microseconds).toBeGreaterThanOrEqual(0);
  expect(before.microseconds).toBeLessThan(1000000);
  expect(after).toEqual(before);
  expect(Object.isFrozen(before)).toBe(true);
});

it('refuses invalid process selectors before attempting the native read', async () => {
  for (const pid of [0, -1, 0.5, Number.NaN, Number.POSITIVE_INFINITY, 2147483648, Number.MAX_SAFE_INTEGER]) {
    await expect(observeOwnedDarwinProcessBirth(pid)).rejects.toThrow('NEUTRAL_PROCESS_BIRTH_UNSUPPORTED');
  }
});
