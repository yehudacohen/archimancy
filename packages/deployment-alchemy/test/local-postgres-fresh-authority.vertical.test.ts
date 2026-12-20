import { expect, test } from 'vitest';
import { assertApplicationLocalPostgresBorrowedFreshAuthority, validateApplicationLocalPostgresFreshAuthority, sameApplicationLocalBorrowedLeaseOrigin } from '../src/local-postgres-fresh-authority.js';
import { applicationAlchemyOperationalIdentity } from '../src/operational-identity.js';

const observationDigest = `sha256:${'a'.repeat(64)}`;
const expected = {
  operationId: 'development',
  application: 'authority-test',
  epoch: 7,
  selectedPlanDigest: `sha256:${'b'.repeat(64)}`,
  implementationIds: ['postgres-primary', 'postgres-secondary'],
} as const;

function authority() {
  return {
    apiVersion: 'archimancy.localNativeOperationAuthority/v1alpha1',
    revision: 2,
    operationId: expected.operationId,
    epoch: expected.epoch,
    selection: {
      application: expected.application,
      selectedPlanDigest: expected.selectedPlanDigest,
      members: [
        { implementationId: 'postgres-primary' },
        { implementationId: 'postgres-primary' },
        { implementationId: 'postgres-secondary' },
      ],
    },
    migration: {
      state: 'fresh-activated',
      observationDigest,
      observedAt: '2026-10-02T12:00:00.000Z',
    },
    pending: { id: `fresh-activation:${observationDigest.slice(7)}`, epoch: expected.epoch },
  };
}

function borrowedLease(epoch: unknown = expected.epoch) {
  const calls: string[] = [];
  const lease = {
    identity: applicationAlchemyOperationalIdentity({ application: expected.application, name: expected.operationId }),
    owner: 'fixture-owner', token: 'fixture-token', acquiredAt: '2026-10-05T12:00:00.000Z', epoch,
    async assertCurrent() { expect(this).toBe(lease); calls.push('assert'); },
    async heartbeat() { expect(this).toBe(lease); calls.push('heartbeat'); },
    async readRecord(key: string) {
      expect(this).toBe(lease); calls.push(`read:${key}`);
      return { revision: 2, value: authority() };
    },
    async listRecordKeys() { expect(this).toBe(lease); return []; },
    async commitRecord() { expect(this).toBe(lease); return 1; },
  };
  return { lease, calls };
}

test('captures borrowed scalar identity and methods once while preserving their original receiver', async () => {
  const { lease, calls } = borrowedLease();
  const identity = lease.identity;
  const originalAssert = lease.assertCurrent;
  lease.assertCurrent = async function () {
    await originalAssert.call(this);
    lease.owner = 'changed-owner'; lease.token = 'changed-token'; lease.epoch = 99;
    lease.identity = applicationAlchemyOperationalIdentity({ application: 'changed', name: 'changed' });
    lease.assertCurrent = async () => { throw new Error('Substituted method must not be used.'); };
  };
  const captured = await assertApplicationLocalPostgresBorrowedFreshAuthority(lease, expected);
  expect(captured.identity).toEqual(identity);
  expect(captured).toMatchObject({ owner: 'fixture-owner', token: 'fixture-token', epoch: expected.epoch });
  expect(Object.isFrozen(captured)).toBe(true);
  expect(Object.isFrozen(captured.identity)).toBe(true);
  expect(calls).toEqual(['assert', 'read:local-native-operation/v1alpha1', 'assert']);
  await captured.heartbeat();
  expect(calls.at(-1)).toBe('heartbeat');
});

test('reads an accessor-backed borrowed epoch only once', async () => {
  const { lease } = borrowedLease();
  let reads = 0;
  Object.defineProperty(lease, 'epoch', { get() { reads += 1; return reads === 1 ? expected.epoch : 99; } });
  const captured = await assertApplicationLocalPostgresBorrowedFreshAuthority(lease, expected);
  expect(captured.epoch).toBe(expected.epoch);
  expect(reads).toBe(1);
});

const invalidEpochs: readonly unknown[] = [0, -1, 7.5, Number.NaN, Number.POSITIVE_INFINITY, '7', 7n,
  Object(7), { valueOf(): never { throw new Error('Epoch coercion must not occur.'); } }];
test.each(invalidEpochs)('rejects invalid borrowed epoch %# before invoking a lease method', async epoch => {
  const { lease, calls } = borrowedLease(epoch);
  await expect(assertApplicationLocalPostgresBorrowedFreshAuthority(lease, expected))
    .rejects.toThrow('LOCAL_POSTGRES_BORROWED_AUTHORITY_INVALID');
  expect(calls).toEqual([]);
});

test('accepts only the exact epoch-bound fresh authority and complete implementation cohort', () => {
  expect(validateApplicationLocalPostgresFreshAuthority(authority(), 2, expected))
    .toMatchObject({ revision: 2, operationId: 'development', epoch: 7 });
});

test('rejects a noncanonical pending revision even when record and persisted revisions agree', () => {
  expect(() => validateApplicationLocalPostgresFreshAuthority({ ...authority(), revision: 3 }, 3, expected))
    .toThrow('LOCAL_POSTGRES_BORROWED_AUTHORITY_INVALID');
});

test.each([
  ['revision', (value: ReturnType<typeof authority>) => ({ ...value, revision: 3 })],
  ['operation', (value: ReturnType<typeof authority>) => ({ ...value, operationId: 'other' })],
  ['application', (value: ReturnType<typeof authority>) => ({ ...value,
    selection: { ...value.selection, application: 'other' } })],
  ['epoch', (value: ReturnType<typeof authority>) => ({ ...value, epoch: 8 })],
  ['plan', (value: ReturnType<typeof authority>) => ({ ...value,
    selection: { ...value.selection, selectedPlanDigest: `sha256:${'c'.repeat(64)}` } })],
  ['cohort', (value: ReturnType<typeof authority>) => ({ ...value,
    selection: { ...value.selection, members: [{ implementationId: 'postgres-primary' }] } })],
  ['observation', (value: ReturnType<typeof authority>) => ({ ...value,
    migration: { ...value.migration, observationDigest: `sha256:${'d'.repeat(64)}` } })],
  ['pending', (value: ReturnType<typeof authority>) => ({ ...value,
    pending: { ...value.pending, id: `fresh-activation:${'e'.repeat(64)}` } })],
] as const)('rejects a mismatched %s without manufacturing authority', (_label, mutate) => {
  expect(() => validateApplicationLocalPostgresFreshAuthority(mutate(authority()), 2, expected))
    .toThrow('LOCAL_POSTGRES_BORROWED_AUTHORITY_INVALID');
});


test('recognizes only validated borrowed snapshot origins, never spread lease copies', async () => {
  const { lease } = borrowedLease();
  const first = await assertApplicationLocalPostgresBorrowedFreshAuthority(lease, expected);
  const second = await assertApplicationLocalPostgresBorrowedFreshAuthority(first, expected);
  expect(sameApplicationLocalBorrowedLeaseOrigin(second, first)).toBe(true);
  expect(sameApplicationLocalBorrowedLeaseOrigin(second, lease)).toBe(true);
  expect(sameApplicationLocalBorrowedLeaseOrigin({ ...second }, lease)).toBe(false);
  expect(sameApplicationLocalBorrowedLeaseOrigin(second, { ...lease })).toBe(false);
});

test('preserves the exact native authority-loss signal across borrowed snapshots', async () => {
  const { lease } = borrowedLease();
  const loss = new AbortController();
  // Existing fixture methods assert their original receiver.
  const captured = await assertApplicationLocalPostgresBorrowedFreshAuthority(Object.assign(lease, { authorityLost: loss.signal }), expected);
  expect(captured.authorityLost).toBe(loss.signal);
  Object.assign(lease, { authorityLost: new AbortController().signal });
  const cause = new Error('LOCAL_NATIVE_OPERATION_CLAIM_LOST');
  loss.abort(cause);
  expect(captured.authorityLost?.reason).toBe(cause);
});

test('refuses a forged cancellation signal before invoking borrowed authority', async () => {
  const { lease, calls } = borrowedLease();
  await expect(assertApplicationLocalPostgresBorrowedFreshAuthority({ ...lease, authorityLost: { aborted: false } }, expected))
    .rejects.toThrow('LOCAL_POSTGRES_BORROWED_AUTHORITY_INVALID');
  expect(calls).toEqual([]);
});
