import { expect, it, vi } from 'vitest';
import { applicationProcessReadiness, type ApplicationProcessProps } from '../src/application-process-resource.js';
import type { ApplicationProcessReadinessObservation } from '../src/application-process-readiness-observation.js';

const props: ApplicationProcessProps = { executable: '/neutral/node', args: [], cwd: '/neutral',
  configurationDigest: 'sha256:' + 'a'.repeat(64), environmentNames: [], sensitiveEnvironmentNames: [],
  healthUrl: 'http://127.0.0.1:12345/healthz', startupTimeoutMs: 100 };

it('names an expired pre-probe currentness wait without issuing an HTTP request', async () => {
  let now = 1000; const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  const observations: ApplicationProcessReadinessObservation[] = [], fetcher = vi.fn(async () => new Response(null, { status: 200 }));
  try {
    expect(await applicationProcessReadiness(props, {}, 1100, async () => { now = 1100; }, fetcher, undefined, value => observations.push(value))).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    expect(observations.at(-1)).toEqual({ checkIndex: 0, step: 'completed', outcome: 'deadline-before-probe', elapsedMs: 100, deadlineAtUnixMs: 1100, deadlineRemainingMs: 0, currentnessBeforeMs: 100 });
  } finally { clock.mockRestore(); }
});
it('distinguishes a late healthy response from a non-200 response', async () => {
  let now = 1000, fences = 0; const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
  const observations: ApplicationProcessReadinessObservation[] = [];
  try {
    expect(await applicationProcessReadiness(props, {}, 1100, async () => { if (++fences === 2) now = 1101; },
      async () => new Response(null, { status: 200 }), undefined, value => observations.push(value))).toBe(false);
    expect(observations.at(-1)).toMatchObject({ outcome: 'deadline-after-probe', httpStatus: 200, elapsedMs: 101, deadlineRemainingMs: 0, currentnessBeforeMs: 0, requestMs: 0, bodyRetirementMs: 0, currentnessAfterMs: 101 });
    expect(observations.some(value => value.step === 'currentness-after' && value.httpStatus === 200)).toBe(true);
  } finally { clock.mockRestore(); }
});
it.each([401, 503])('names the failed check index and HTTP status (%s), without authentication bytes', async (status: number) => {
  const observed: ApplicationProcessReadinessObservation[] = [];
  const checked: ApplicationProcessProps = { ...props, readinessChecks: [{ url: 'http://127.0.0.1:12346/healthz', bearerEnvironmentName: 'NEUTRAL_TOKEN', tokenFormat: 'literal' }] };
  let requests = 0;
  expect(await applicationProcessReadiness(checked, { NEUTRAL_TOKEN: 'neutral-private-token' }, Date.now() + 1000, async () => {},
    async () => new Response(null, { status: ++requests === 1 ? 200 : status }), undefined, value => observed.push(value))).toBe(false);
  expect(observed.at(-1)).toMatchObject({ checkIndex: 1, step: 'completed', outcome: 'http-not-ready', httpStatus: status });
  expect(JSON.stringify(observed)).not.toContain('neutral-private-token'); expect(JSON.stringify(observed)).not.toContain('http://');
  expect(observed.every(Object.isFrozen)).toBe(true);
});
it('names classified transport unavailability and preserves a later one-shot currentness rejection', async () => {
  const observed: ApplicationProcessReadinessObservation[] = [], refused = Object.assign(new Error('neutral-private-exception'), { code: 'ECONNREFUSED' });
  expect(await applicationProcessReadiness(props, {}, Date.now() + 1000, async () => {}, async () => { throw refused; }, undefined, value => observed.push(value))).toBe(false);
  expect(observed.at(-1)).toMatchObject({ outcome: 'transport-unavailable', probeSignalAborted: false });
  let fences = 0; const lost = new Error('NEUTRAL_CURRENTNESS_LOST'); observed.length = 0;
  await expect(applicationProcessReadiness(props, {}, Date.now() + 1000, async () => { if (++fences === 2) throw lost; },
    async () => { throw refused; }, undefined, value => observed.push(value))).rejects.toBe(lost);
  expect(observed.at(-1)).toMatchObject({ step: 'currentness-after', outcome: 'pending' });
  expect(JSON.stringify(observed)).not.toContain('neutral-private-exception');
});
it('keeps successful status and exact unknown failures when an observer throws', async () => {
  const broken = () => { throw new Error('NEUTRAL_OBSERVER_FAILED'); };
  expect(await applicationProcessReadiness(props, {}, Date.now() + 1000, async () => {}, async () => new Response(null, { status: 200 }), undefined, broken)).toBe(true);
  const unknown = new TypeError('NEUTRAL_UNKNOWN_PROBE_FAILED');
  await expect(applicationProcessReadiness(props, {}, Date.now() + 1000, async () => {}, async () => { throw unknown; }, undefined, broken)).rejects.toBe(unknown);
});
