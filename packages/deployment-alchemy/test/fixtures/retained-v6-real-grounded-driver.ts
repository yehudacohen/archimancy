// Private supplier qualification composition. No top-level process/SQL work.
// This invokes only a NEW neutral fixture; it cannot adopt an old database.
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { issueRealV6NeutralSource } from './retained-v6-real-issued-source.js';
import { createRetainedV6OwnedPostgres, type RetainedV6PostgresTestSelection } from './retained-v6-owned-postgres.js';
import { issueOwnedV6RealRuntime } from './retained-v6-real-runtime-ports.js';
import { verifyRealV6IncrementalSequence, verifyRealV6ChangedLedgerRefusal } from './retained-v6-real-sequence-grounded.js';

/** Caller must select the COMPLETE physical component and retain its fresh
 * root, current claim and all original child identities through actual close.
 * Source controls alone do not select this function or grant runtime effects. */
export async function runRetainedV6GroundedFixture(
  root: string, selection: RetainedV6PostgresTestSelection,
) {
  await selection.assertHostCurrent();
  const source = await issueRealV6NeutralSource(root);
  let owner: ReturnType<typeof createRetainedV6OwnedPostgres> | undefined;
  let positiveSequence = false, changedLedgerRefused = false, physicalClosed = false, leaseReleased = false;
  const failures: unknown[] = [];
  try {
    owner = createRetainedV6OwnedPostgres(source, selection);
    await owner.start();
    const selectedOwner = owner;
    await owner.run(async fixture => {
      const runtime = issueOwnedV6RealRuntime(fixture, source.source);
      const sequence = {
        ...source, runtime, connection: fixture.connection,
        expectedIdentity: fixture.expectedIdentity,
        assertOwnedCurrent: () => fixture.assertOwnedCurrent(),
        assertSessionCurrent: fixture.assertSessionCurrent,
        ownClient: fixture.ownClient,
        retainCheckpoint: selectedOwner.retainCheckpoint,
      };
      await verifyRealV6IncrementalSequence(sequence);
      positiveSequence = true;
      await verifyRealV6ChangedLedgerRefusal(sequence);
      changedLedgerRefused = true;
    });
  } catch (cause) { failures.push(cause); }
  finally {
    try {
      if (owner) {
        const closed = await owner.close();
        physicalClosed = closed.closed;
        leaseReleased = closed.leaseReleased;
      } else {
        // Construction has no spawn/SQL. start() was never called.
        await source.lease.release();
        physicalClosed = true;
        leaseReleased = true;
      }
    } catch (cause) { failures.push(cause); }
  }
  const result = Object.freeze({
    schema: 'archimancy.private-real-v6-grounded-fixture/v1',
    positiveSequence, changedLedgerRefused, physicalClosed, leaseReleased,
    succeeded: failures.length === 0 && positiveSequence && changedLedgerRefused && physicalClosed && leaseReleased,
    failureCount: failures.length,
    physical: owner?.snapshot() ?? null,
    originalApplicationQualified: false, providerAuthorityIssued: false,
    scope: 'Fresh neutral v6 real SQL phases and negative changed-ledger witness only. No consumer-state/cause, app/Ready/serving/customer or public provider authority.',
  });
  const bytes = Buffer.from(JSON.stringify(result) + '\n');
  const file = await open(join(root, 'real-v6-grounded-result.json'),
    constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  // A complete JSON body followed by sync/close failure MUST still reject.
  // No overwrite/retry is permitted; the caller retains the actual I/O failure.
  try { await file.writeFile(bytes); await file.sync(); }
  finally { await file.close(); }
  if (!result.succeeded) throw new AggregateError(failures, 'REAL_V6_GROUNDED_FIXTURE_FAILED');
  return result;
}
