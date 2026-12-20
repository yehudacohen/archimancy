import { mkdtemp, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { assertClaimedLiveTest, type ClaimedLiveTestInputs } from './fixtures/claimed-live-test.js';
import { liveRecoveryAuthority } from './fixtures/live-recovery-authority.js';

const calls = vi.hoisted(() => ({ fork: vi.fn(() => { throw Error('INERT_FORK_MUST_NOT_RUN'); }) }));
vi.mock('node:child_process', async original => ({ ...await original<typeof import('node:child_process')>(), fork: calls.fork }));
const roots: string[] = [];
afterEach(async () => { vi.unstubAllEnvs(); calls.fork.mockClear(); for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const claimId = '11111111-1111-4111-8111-111111111111', owner = '22222222-2222-4222-8222-222222222222';
async function metadata(value: unknown): Promise<ClaimedLiveTestInputs> {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-live-claim-'))); roots.push(root);
  const claimFile = join(root, 'heavy-window-state.json');
  await writeFile(claimFile, JSON.stringify(value), { mode: 0o600 });
  return { enabled: '1', claimFile, claimId, owner };
}
it('refuses absent or nonexact opt-in before reading even a missing claim file', async () => {
  for (const enabled of [undefined, '0', 'true']) await expect(assertClaimedLiveTest({ enabled, claimFile: '/missing/no-read', claimId, owner })).rejects.toThrow('LIVE_TEST_NOT_OPTED_IN');
});
it('accepts only the exact active injected neutral claim and owner', async () => {
  const input = await metadata({ schemaVersion: 1, active: { claimId, owner } });
  await expect(assertClaimedLiveTest(input)).resolves.toBeUndefined();
});
it.each([
  { schemaVersion: 1, active: null }, {}, [],
  { active: { claimId: 'foreign', owner } }, { active: { claimId, owner: 'foreign' } },
  { active: { claimId } }, { active: { owner } },
])('refuses unowned/missing/foreign active metadata %#', async value => {
  await expect(assertClaimedLiveTest(await metadata(value))).rejects.toThrow('LIVE_TEST_CLAIM_NOT_CURRENT');
});
it('refuses missing injected identity or a relative metadata path', async () => {
  for (const input of [{ enabled: '1' }, { enabled: '1', claimId, owner, claimFile: 'heavy-window-state.json' }]) {
    await expect(assertClaimedLiveTest(input)).rejects.toThrow('LIVE_TEST_CLAIM_INPUT_INVALID');
  }
});
it('refuses malformed, oversized and directory metadata', async () => {
  const input = await metadata({ active: { claimId, owner } });
  if (!input.claimFile) throw Error('NEUTRAL_METADATA_MISSING');
  await writeFile(input.claimFile, '{'); await expect(assertClaimedLiveTest(input)).rejects.toThrow('LIVE_TEST_CLAIM_NOT_CURRENT');
  await writeFile(input.claimFile, ' '.repeat(65537)); await expect(assertClaimedLiveTest(input)).rejects.toThrow('LIVE_TEST_CLAIM_NOT_CURRENT');
  await expect(assertClaimedLiveTest({ ...input, claimFile: roots[0] })).rejects.toThrow('LIVE_TEST_CLAIM_NOT_CURRENT');
});
it('refuses a symlink and rechecks later retirement/replacement of the active claim', async () => {
  const input = await metadata({ active: { claimId, owner } });
  if (!input.claimFile || !roots[0]) throw Error('NEUTRAL_METADATA_MISSING');
  const alias = join(roots[0], 'alias.json'); await symlink(input.claimFile, alias);
  await expect(assertClaimedLiveTest({ ...input, claimFile: alias })).rejects.toThrow('LIVE_TEST_CLAIM_NOT_CURRENT');
  await assertClaimedLiveTest(input); await writeFile(input.claimFile, JSON.stringify({ active: { claimId: 'successor', owner } }));
  await expect(assertClaimedLiveTest(input)).rejects.toThrow('LIVE_TEST_CLAIM_NOT_CURRENT');
});
it('the actual authority fixture refuses before fork when opt-in is absent or its injected claim is foreign', async () => {
  vi.stubEnv('ARCHIMANCY_RECOVERY_POLICY_LIVE', undefined);
  await expect(liveRecoveryAuthority(1)).rejects.toThrow('LIVE_TEST_NOT_OPTED_IN');
  const input = await metadata({ active: { claimId: 'foreign', owner } });
  vi.stubEnv('ARCHIMANCY_RECOVERY_POLICY_LIVE', '1');
  vi.stubEnv('ARCHIMANCY_RECOVERY_POLICY_CLAIM_FILE', input.claimFile);
  vi.stubEnv('ARCHIMANCY_RECOVERY_POLICY_CLAIM_ID', claimId);
  vi.stubEnv('ARCHIMANCY_RECOVERY_POLICY_CLAIM_OWNER', owner);
  await expect(liveRecoveryAuthority(1)).rejects.toThrow('LIVE_TEST_CLAIM_NOT_CURRENT');
  expect(calls.fork).not.toHaveBeenCalled();
});
