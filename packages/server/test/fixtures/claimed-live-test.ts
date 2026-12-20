// Test-only protocol guard. Explicit opt-in plus injected current canonical
// claim metadata; this is not an operational lease or process authority.
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

export interface ClaimedLiveTestInputs {
  readonly enabled?: string | undefined;
  readonly claimFile?: string | undefined;
  readonly claimId?: string | undefined;
  readonly owner?: string | undefined;
}
export function claimedLiveTestInputs(): ClaimedLiveTestInputs {
  return { enabled: process.env.ARCHIMANCY_RECOVERY_POLICY_LIVE,
    claimFile: process.env.ARCHIMANCY_RECOVERY_POLICY_CLAIM_FILE,
    claimId: process.env.ARCHIMANCY_RECOVERY_POLICY_CLAIM_ID,
    owner: process.env.ARCHIMANCY_RECOVERY_POLICY_CLAIM_OWNER };
}
export async function assertClaimedLiveTest(input: ClaimedLiveTestInputs = claimedLiveTestInputs()): Promise<void> {
  if (input.enabled !== '1') throw Error('LIVE_TEST_NOT_OPTED_IN');
  const { claimFile, claimId, owner } = input;
  if (!claimFile || !isAbsolute(claimFile) || !claimId || !owner || claimId.length > 128 || owner.length > 128) throw Error('LIVE_TEST_CLAIM_INPUT_INVALID');
  const refused = () => Error('LIVE_TEST_CLAIM_NOT_CURRENT');
  try {
    if (await realpath(claimFile) !== claimFile) throw refused();
    const before = await lstat(claimFile);
    if (!before.isFile() || before.isSymbolicLink() || before.size > 65536) throw refused();
    const file = await open(claimFile, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = await file.stat();
      if (!opened.isFile() || opened.dev !== before.dev || opened.ino !== before.ino || opened.size > 65536) throw refused();
      const bytes = Buffer.alloc(65537);
      const read = await file.read(bytes, 0, bytes.length, 0);
      if (read.bytesRead > 65536) throw refused();
      const value: unknown = JSON.parse(bytes.subarray(0, read.bytesRead).toString('utf8'));
      if (!value || typeof value !== 'object' || !('active' in value)) throw refused();
      const active: unknown = value.active;
      if (!active || typeof active !== 'object' || !('claimId' in active) || !('owner' in active)
        || active.claimId !== claimId || active.owner !== owner) throw refused();
      const after = await file.stat(), pathAfter = await lstat(claimFile);
      if (after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs
        || pathAfter.dev !== opened.dev || pathAfter.ino !== opened.ino) throw refused();
    } finally { await file.close(); }
  } catch { throw refused(); }
}
