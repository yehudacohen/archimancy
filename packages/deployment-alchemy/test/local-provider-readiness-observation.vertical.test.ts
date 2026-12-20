import { expect, it } from 'vitest';
import { localProviderProbeObservation, localProviderTransportOutcome, observeLocalProviderBackingMount, registerLocalProviderProbeObservation } from '../src/local-provider-readiness-observation.js';

it('keeps the first immutable source probe without serializing the exception or driver data', () => {
  const cause = new Error('private driver value');
  const observation = { check: 'bucket-head', outcome: 'timed-out', elapsedMs: 2001, deadlineMs: 2000 } as const;
  registerLocalProviderProbeObservation(cause, observation);
  registerLocalProviderProbeObservation(cause, { ...observation, outcome: 'not-found' });
  expect(localProviderProbeObservation(cause)).toEqual(observation);
  expect(Object.isFrozen(localProviderProbeObservation(cause))).toBe(true);
  expect(JSON.stringify(localProviderProbeObservation(cause))).not.toContain('private');
  expect(localProviderProbeObservation(new Error(cause.message))).toBeUndefined();
  expect(localProviderProbeObservation({ message: cause.message })).toBeUndefined();
});
it.each(['ECONNRESET', 'ECONNREFUSED', 'ConnectionRefused', 'EPIPE', 'CONNECTION_ENDED'])('classifies bounded own transport code %s', code => {
  expect(localProviderTransportOutcome(new Error('private', { cause: { code } }))).toBe('connection-unavailable');
});
it.each(['ETIMEDOUT', 'CONNECT_TIMEOUT', 'UND_ERR_CONNECT_TIMEOUT'])('classifies own timeout code %s', code => {
  expect(localProviderTransportOutcome({ code })).toBe('timed-out');
});
it('never evaluates transport getters, messages, inherited fields or unbounded cause chains', () => {
  const getter = () => { throw new Error('MUST_NOT_READ'); };
  expect(localProviderTransportOutcome(Object.defineProperties({}, { code: { get: getter }, cause: { get: getter }, message: { get: getter } }))).toBe('probe-unavailable');
  expect(localProviderTransportOutcome(Object.create({ code: 'ECONNRESET' }))).toBe('probe-unavailable');
  let cause: object = { code: 'ECONNRESET' };
  for (let i = 0; i < 4; i++) cause = { cause };
  expect(localProviderTransportOutcome(cause)).toBe('probe-unavailable');
  expect(localProviderTransportOutcome(new Proxy({}, { getOwnPropertyDescriptor: getter }))).toBe('probe-unavailable');
  expect(localProviderTransportOutcome({ message: 'ECONNRESET secret' })).toBe('probe-unavailable');
});

it.each([
  ['LOCAL_FIXED_BACKING_OBSERVATION_DEADLINE_EXCEEDED', 'timed-out'], ['LOCAL_FIXED_BACKING_COMMAND_TIMEOUT', 'timed-out'],
  ['LOCAL_FIXED_BACKING_COMMAND_FAILED', 'probe-unavailable'], ['LOCAL_FIXED_BACKING_COMMAND_START_FAILED', 'probe-unavailable'],
] as const)('reports a backing read the host disk tools did not answer (%s) as the provider unobserved', async (code, outcome) => {
  const error = await observeLocalProviderBackingMount(async () => { throw new Error(code); }, 'LOCAL_JETSTREAM_PHYSICAL_OBSERVATION_FAILED')
    .then(() => undefined, cause => cause);
  expect(error).toBeInstanceOf(Error);
  expect(error?.message).toBe('LOCAL_JETSTREAM_PHYSICAL_OBSERVATION_FAILED');
  expect(error).not.toHaveProperty('cause');
  expect(localProviderProbeObservation(error)).toMatchObject({ check: 'backing-mount', outcome, deadlineMs: 15000 });
});
it.each(['LOCAL_FIXED_BACKING_DEVICE_IDENTITY_CHANGED', 'LOCAL_FIXED_BACKING_MOUNT_IDENTITY_CHANGED', 'LOCAL_FIXED_BACKING_CANCELLED'])(
  'keeps a proven backing change or retirement as its own failure: %s', async code => {
    const proven = new Error(code);
    await expect(observeLocalProviderBackingMount(async () => { throw proven; }, 'LOCAL_JETSTREAM_PHYSICAL_OBSERVATION_FAILED')).rejects.toBe(proven);
  });
it('passes authority loss through unchanged', async () => {
  for (const lost of [false, undefined, new Error('LOCAL_NATIVE_OPERATION_CLAIM_LOST')]) {
    const result = await observeLocalProviderBackingMount(async () => { throw lost; }, 'LOCAL_OBJECT_STORAGE_PHYSICAL_OBSERVATION_FAILED')
      .then(() => 'resolved', cause => cause);
    expect(result).toBe(lost);
  }
});
