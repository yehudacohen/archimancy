import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { expect, it } from 'vitest';
import { classifyApplicationProcessCustodyRows, observeApplicationProcessCustody } from '../src/application-process-custody-observation.js';

it('classifies only the exact group and emits no raw UID or row text', () => {
  const rows = '42 42 501 S\n43 42 501 Z\n999 99 0 R\n';
  const result = classifyApplicationProcessCustodyRows(rows, 42, 501);
  expect(result).toEqual({ pgidClass: 'expected-group-observed', uidClass: 'same-user', memberClass: 'live-members',
    groupMemberCount: 2, groupLiveMemberCount: 1, groupZombieMemberCount: 1, originalPidObserved: true, originalPidState: 'live', originalPidGroup: 'expected' });
  expect(JSON.stringify(result)).not.toContain('501'); expect(JSON.stringify(result)).not.toContain('999');
  expect(classifyApplicationProcessCustodyRows('999 99 0 R\n'.repeat(1000) + '43 42 501 S\n', 42, 501)).toMatchObject({ groupMemberCount: 1, originalPidObserved: false });
  expect(classifyApplicationProcessCustodyRows('1 0 -2 Ss\n0 0 0 S\n43 42 501 S\n', 42, 501)).toMatchObject({ groupMemberCount: 1, uidClass: 'same-user' });
  expect(classifyApplicationProcessCustodyRows('43 42 -2 S\n', 42, 501)).toMatchObject({ pgidClass: 'unavailable' });
  expect(classifyApplicationProcessCustodyRows('43 42 501 Z\n', 42, 501)).toMatchObject({ memberClass: 'zombie-only', originalPidObserved: false });
  expect(classifyApplicationProcessCustodyRows('42 42 0 S\n43 42 501 S\n', 42, 501)).toMatchObject({ uidClass: 'mixed' });
  expect(classifyApplicationProcessCustodyRows('42 42 0 S\n', 42, 501)).toMatchObject({ uidClass: 'different-user' });
});

it('treats empty/malformed/oversized observations as diagnostics, never an absence receipt', () => {
  expect(classifyApplicationProcessCustodyRows('', 42, 501)).toMatchObject({ pgidClass: 'no-members-observed', groupMemberCount: 0 });
  for (const rows of ['private command text', 'x'.repeat(65537), Array.from({ length: 257 }, () => '42 42 501 S').join('\n')])
    expect(classifyApplicationProcessCustodyRows(rows, 42, 501)).toEqual({ pgidClass: 'unavailable', uidClass: 'unavailable', memberClass: 'unavailable' });
});

it.skipIf(process.platform === 'win32')('observes a real owned group then an absent leader without signaling it during observation', async () => {
  const child = spawn(process.execPath, ['-e', 'process.stdout.write("READY\\n");setInterval(()=>{},1000)'], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const closed = once(child, 'close');
  await once(child.stdout, 'data'); const pid = child.pid; if (!pid) throw new Error('Missing neutral child PID');
  try { expect(await observeApplicationProcessCustody(pid)).toMatchObject({ pidProbe: 'present', pgidClass: 'expected-group-observed', uidClass: 'same-user', originalPidObserved: true }); }
  finally { process.kill(-pid, 'SIGKILL'); await closed; }
  expect(await observeApplicationProcessCustody(pid)).toMatchObject({ pidProbe: 'absent', pgidClass: 'no-members-observed', memberClass: 'no-members-observed' });
});


it.skipIf(process.platform === 'win32')('observes a real surviving descendant after its detached group leader exits', async () => {
  const source = `const { spawn } = require('node:child_process');
    const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { stdio: 'ignore' });
    process.stdout.write(String(child.pid) + "\\n"); setInterval(()=>{},1000);`;
  const leader = spawn(process.execPath, ['-e', source], { detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const closed = once(leader, 'close');
  const [packet] = await once(leader.stdout, 'data');
  const descendant = Number(String(packet).trim()), pid = leader.pid;
  if (!pid || !Number.isSafeInteger(descendant) || descendant < 1) throw new Error('Missing neutral group identity');
  console.info(JSON.stringify({ fixture: 'neutral-leaderless-custody-observation', pid, descendant }));
  let primary: { readonly cause: unknown } | undefined, cleanup: { readonly cause: unknown } | undefined;
  try {
    process.kill(pid, 'SIGKILL'); await closed;
    expect(() => process.kill(descendant, 0)).not.toThrow();
    expect(await observeApplicationProcessCustody(pid)).toMatchObject({ pidProbe: 'absent', pgidClass: 'expected-group-observed',
      uidClass: 'same-user', memberClass: 'live-members', groupLiveMemberCount: 1, originalPidObserved: false });
  } catch (cause) { primary = { cause }; }
  finally {
    // Exact group created by this fixture only. Observations never authorize it.
    try { process.kill(-pid, 'SIGKILL'); } catch (cause) {
      if (!(cause instanceof Error) || Reflect.get(cause, 'code') !== 'ESRCH') cleanup = { cause };
    }
    try { await closed; } catch (cause) { cleanup = { cause }; }
  }
  if (primary && cleanup) throw new AggregateError([primary.cause, cleanup.cause], 'Neutral observation and cleanup failed.');
  if (primary) throw primary.cause;
  if (cleanup) throw cleanup.cause;
});


it('distinguishes an original PID outside the expected group without calling it a zombie', () => {
  expect(classifyApplicationProcessCustodyRows('42 99 501 S\n', 42, 501)).toMatchObject({
    pgidClass: 'no-members-observed', groupMemberCount: 0, originalPidObserved: false,
    originalPidState: 'live', originalPidGroup: 'different',
  });
  expect(classifyApplicationProcessCustodyRows('42 99 501 Z\n', 42, 501)).toMatchObject({
    pgidClass: 'no-members-observed', originalPidState: 'zombie', originalPidGroup: 'different',
  });
  expect(classifyApplicationProcessCustodyRows('99 99 501 S\n', 42, 501)).toMatchObject({
    originalPidState: 'not-observed', originalPidGroup: 'not-observed',
  });
});

it.skipIf(process.platform === 'win32')('observes a real live PID with no matching group without granting retirement', async () => {
  const child = spawn(process.execPath, ['-e', 'process.stdout.write("READY\\n");setInterval(()=>{},1000)'], { stdio: ['ignore', 'pipe', 'ignore'] });
  const closed = once(child, 'close');
  await once(child.stdout, 'data'); const pid = child.pid;
  if (!pid) throw new Error('Missing neutral child PID');
  try {
    expect(await observeApplicationProcessCustody(pid)).toMatchObject({
      pidProbe: 'present', pidProbeAfterTable: 'present', custodyClass: 'pid-present-group-unobserved',
      groupMemberCount: 0, groupLiveMemberCount: 0, groupZombieMemberCount: 0,
      originalPidState: 'live', originalPidGroup: 'different', originalPidObserved: false,
    });
  } finally { child.kill('SIGKILL'); await closed; }
});
