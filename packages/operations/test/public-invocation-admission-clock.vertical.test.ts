import { expect, it } from 'vitest';
import { decodePublicInvocationAdmissionTime } from '../src/public-invocation-admission-time.js';
import { PublicInvocationOwner, type PublicInvocationRepository, type PublicInvocationTransaction } from '../src/public-invocation-owner.js';
import { withPublicInvocationParticipantFrame } from '../src/public-invocation-participant-frame.js';
import { publicPolicyContractFixture } from './public-invocation-policy-fixture.js';

// Inert private protocol controls only. No selected SQL/clock/native authority,
// actual database commit, public route or business recording-time proof.
const request = JSON.stringify({ operationId: 'archimancy://http/public/operations/write', origin: 'https://public.example.test',
  inputDigest: `sha256:${'1'.repeat(64)}`, idempotencyKey: 'original-clock', deadlineUnixMs: 6000 });
function fixture() {
  const state: { now: number; hostReads: number; canonicalReads: number; policyReads: number; inserts: number; calls: number;
    original: string | undefined; beforeTime: (() => Promise<void>) | undefined } = {
    now: 1000, hostReads: 0, canonicalReads: 0, policyReads: 0, inserts: 0, calls: 0, original: undefined, beforeTime: undefined };
  const repository: PublicInvocationRepository = { async transaction() { throw new Error('MUST_NOT_OPEN_ANOTHER_TRANSACTION'); } };
  const owner = new PublicInvocationOwner(repository, 'neutral', () => { state.hostReads++; throw new Error('HOST_CLOCK_MUST_NOT_SUPPLY_PROVISIONAL_ADMISSION'); });
  const transaction: PublicInvocationTransaction = {
    async currentPolicy() { state.policyReads++; return JSON.stringify({ ...publicPolicyContractFixture(), application: 'neutral',
      operationId: 'archimancy://http/public/operations/write', operationVersion: 'v1', catalogRevision: 'catalog-1',
      authorityRevision: 'authority-1', policyRevision: 'policy-1', origin: 'https://public.example.test',
      allowLoopbackHttp: false, enabled: true, maximumLifetimeMs: 5000 }); },
    async admissionTimeUnixMs() { state.canonicalReads++; await state.beforeTime?.(); return state.now; },
    async original() { return state.original; },
    async insertOriginal(_key, encoded) { state.inserts++; state.original = encoded; },
  };
  const invoke = (use: Parameters<PublicInvocationOwner['withProvisionalInvocation']>[2]) =>
    withPublicInvocationParticipantFrame(repository, transaction, frame => owner.withProvisionalInvocation(frame, request, use));
  return { state, transaction, owner, invoke };
}

it.each(['0', '1000', '1730000000123', '9007199254740991'])('decodes the exact closed SQL text scalar %s', raw => {
  expect(decodePublicInvocationAdmissionTime([{ admission_time_ms: raw }])).toBe(Number(raw));
});
it.each(['', '-1', '+1', '01', ' 1', '1 ', '1.0', '1e3', 'NaN', 'Infinity', '9007199254740992', '1'.repeat(17), 1000, null, undefined])(
  'rejects malformed/rounded/coerced SQL clock field %s', raw => {
    expect(() => decodePublicInvocationAdmissionTime([{ admission_time_ms: raw }])).toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
  });
it('rejects missing/multiple/extra/inherited SQL values without invoking getters', () => {
  let reads = 0;
  const getter = Object.defineProperty({}, 'admission_time_ms', { enumerable: true, get() { reads++; return '1000'; } });
  const inherited = Object.create({ admission_time_ms: '1000' });
  const row: Record<string | symbol, unknown> = { admission_time_ms: '1000' }; row[Symbol('extra')] = true;
  for (const rows of [[], [{ admission_time_ms: '1000' }, { admission_time_ms: '1000' }], [{}], [getter], [inherited],
    [{ admission_time_ms: '1000', extra: true }], [row]]) {
    expect(() => decodePublicInvocationAdmissionTime(rows)).toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
  }
  const rows: Record<string, unknown>[] = [];
  Object.defineProperty(rows, '0', { get() { reads++; return { admission_time_ms: '1000' }; } });
  expect(() => decodePublicInvocationAdmissionTime(rows)).toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
  expect(reads).toBe(0);
});
it('uses canonical transaction time for provisional issue/reproof and never calls the injected host clock', async () => {
  const { state, owner, invoke } = fixture();
  try {
    const result = await invoke(async issued => {
      state.calls++; expect(issued.data.issuedAtUnixMs).toBe(1000); expect(issued.data.expiresAtUnixMs).toBe(6000);
      await owner.assertCurrent(issued); return 'private-pending';
    });
    expect(result).toEqual({ state: 'pending-commit', value: 'private-pending' });
    expect(state.canonicalReads).toBeGreaterThan(2); expect(state.hostReads).toBe(0); expect(state.calls).toBe(1);
  } finally { await owner.close(); }
});
it('refuses a missing canonical reader before insert/callback instead of falling back to host time', async () => {
  const { state, transaction, owner, invoke } = fixture(); delete transaction.admissionTimeUnixMs;
  try {
    await expect(invoke(async () => { state.calls++; })).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    expect(state.hostReads).toBe(0); expect(state.inserts).toBe(0); expect(state.calls).toBe(0);
  } finally { await owner.close(); }
});
it('refuses retained originals before policy/time even when canonical time would fail', async () => {
  const { state, owner, invoke } = fixture(); state.original = 'retained-original-is-not-a-public-result';
  state.beforeTime = async () => { throw new Error('MUST_NOT_READ_TIME_TO_RESTAGE_ORIGINAL'); };
  try {
    await expect(invoke(async () => { state.calls++; })).rejects.toThrow('PUBLIC_INVOCATION_ORIGINAL_OBSERVATION_REQUIRED');
    expect(state.canonicalReads).toBe(0); expect(state.policyReads).toBe(0); expect(state.inserts).toBe(0); expect(state.calls).toBe(0);
  } finally { await owner.close(); }
});
it.each([new Error('NEUTRAL_AUTHORITY_CLOCK_READ_FAILED'), undefined, null])('retains canonical reader failure without dispatch: %s', async cause => {
  const { state, owner, invoke } = fixture(); state.beforeTime = async () => { throw cause; };
  try {
    await expect(invoke(async () => { state.calls++; })).rejects.toBe(cause);
    expect(state.inserts).toBe(0); expect(state.calls).toBe(0); expect(state.hostReads).toBe(0);
  } finally { await owner.close(); }
});
it.each([999, 6000, 9007199254740992, -1, NaN])('does not revive provisional authority after backwards/expired/invalid time %s', async now => {
  const { state, owner, invoke } = fixture();
  try {
    await expect(invoke(async issued => {
      state.calls++; state.now = now;
      await expect(owner.assertCurrent(issued)).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
      state.now = 1000;
      await expect(owner.assertCurrent(issued)).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    })).rejects.toThrow('PUBLIC_INVOCATION_UNAVAILABLE');
    expect(state.calls).toBe(1); expect(state.hostReads).toBe(0);
  } finally { await owner.close(); }
});
it('joins an accepted blocked time read on close and rejects after it returns, without issuing authority', async () => {
  const { state, owner, invoke } = fixture(); let entered: () => void = () => {}, release: () => void = () => {};
  const seen = new Promise<void>(done => { entered = done; }), gate = new Promise<void>(done => { release = done; });
  state.beforeTime = async () => { entered(); await gate; };
  const operation = invoke(async () => { state.calls++; });
  const observed = operation.then(value => ({ value }), error => ({ error }));
  let closed = false; let closing: Promise<void> | undefined;
  try {
    await Promise.race([seen, operation.then(() => { throw new Error('OWNER_RETURNED_BEFORE_TIME_READ'); })]);
    closing = owner.close(); void closing.then(() => { closed = true; }, () => { closed = true; });
    await Promise.resolve(); expect(closed).toBe(false); release();
    expect(await observed).toHaveProperty('error'); await expect(closing).rejects.toThrow();
    expect(state.inserts).toBe(0); expect(state.calls).toBe(0);
  } finally { release(); await Promise.allSettled([operation, ...(closing ? [closing] : [])]); }
});
