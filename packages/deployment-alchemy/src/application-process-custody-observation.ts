import { execFile } from 'node:child_process';

/** Point-in-time observations only. None of these fields proves group absence,
 * authorizes a signal, changes a shutdown deadline, or grants cleanup custody. */
export interface ApplicationProcessCustodyObservation {
  readonly pidProbe: 'present' | 'absent' | 'denied' | 'unavailable';
  readonly directPid?: ApplicationProcessDirectPidObservation;
  readonly pgidClass: 'expected-group-observed' | 'no-members-observed' | 'unavailable';
  readonly uidClass: 'same-user' | 'different-user' | 'mixed' | 'no-members-observed' | 'unavailable';
  readonly memberClass: 'live-members' | 'zombie-only' | 'no-members-observed' | 'unavailable';
  readonly groupMemberCount?: number;
  readonly groupLiveMemberCount?: number;
  readonly groupZombieMemberCount?: number;
  readonly originalPidObserved?: boolean;
  readonly originalPidState?: 'live' | 'zombie' | 'not-observed' | 'unavailable';
  readonly originalPidGroup?: 'expected' | 'different' | 'not-observed' | 'unavailable';
  readonly pidProbeAfterTable?: ApplicationProcessCustodyObservation['pidProbe'];
  readonly custodyClass?: 'expected-group-observed' | 'pid-present-group-unobserved' | 'pid-absent-group-unobserved' | 'unavailable';
}

/** @internal Closed parser for a fixed ps invocation limited to the original
 * detached group. Raw rows/UIDs/commands never enter the failure projection. */
export function classifyApplicationProcessCustodyRows(text: string, pid: number, uid: number | undefined): Omit<ApplicationProcessCustodyObservation, 'pidProbe'> {
  const unavailable: Omit<ApplicationProcessCustodyObservation, 'pidProbe'> = { pgidClass: 'unavailable', uidClass: 'unavailable', memberClass: 'unavailable' };
  if (Buffer.byteLength(text) > 64 * 1024) return unavailable;
  const lines = text.split('\n').filter(line => line.trim());
  let members = 0, live = 0, zombies = 0, same = 0, other = 0, original = false;
  let originalPidState: NonNullable<ApplicationProcessCustodyObservation['originalPidState']> = 'not-observed';
  let originalPidGroup: NonNullable<ApplicationProcessCustodyObservation['originalPidGroup']> = 'not-observed';
  for (const line of lines) {
    // Foreign rows can carry signed/sentinel UIDs on Darwin. Establish the
    // numeric PGID first; only matching rows contribute detailed observations.
    const group = /^\s*(\d+)\s+(\d+)\s+\S+\s+\S+\s*$/u.exec(line);
    if (!group) return unavailable;
    const rowPid = Number(group[1]), pgid = Number(group[2]);
    if (![rowPid, pgid].every(value => Number.isSafeInteger(value) && value >= 0)) return unavailable;
    if (rowPid === pid) {
      const ownRow = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([A-Za-z+<>0-9-]{1,16})\s*$/u.exec(line);
      originalPidState = ownRow ? ownRow[4]?.startsWith('Z') ? 'zombie' : 'live' : 'unavailable';
      originalPidGroup = ownRow ? pgid === pid ? 'expected' : 'different' : 'unavailable';
    }
    if (pgid !== pid) continue;
    const match = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+([A-Za-z+<>0-9-]{1,16})\s*$/u.exec(line);
    if (!match || rowPid < 1) return unavailable;
    const rowUid = Number(match[3]);
    if (!Number.isSafeInteger(rowUid) || rowUid < 0) return unavailable;
    members++; if (members > 256) return unavailable;
    original ||= rowPid === pid;
    if (match[4]?.startsWith('Z')) zombies++; else live++;
    if (uid !== undefined) { if (rowUid === uid) same++; else other++; }
  }
  return Object.freeze({ pgidClass: members ? 'expected-group-observed' : 'no-members-observed',
    uidClass: !members ? 'no-members-observed' : uid === undefined ? 'unavailable' : same && other ? 'mixed' : other ? 'different-user' : 'same-user',
    memberClass: !members ? 'no-members-observed' : live ? 'live-members' : 'zombie-only',
    groupMemberCount: members, groupLiveMemberCount: live, groupZombieMemberCount: zombies, originalPidObserved: original, originalPidState, originalPidGroup });
}

export async function observeApplicationProcessCustody(pid: number): Promise<ApplicationProcessCustodyObservation> {
  if (!Number.isSafeInteger(pid) || pid < 1) return Object.freeze({ pidProbe: 'unavailable', pgidClass: 'unavailable', uidClass: 'unavailable', memberClass: 'unavailable' });
  const probePid = (): ApplicationProcessCustodyObservation['pidProbe'] => {
    try { process.kill(pid, 0); return 'present'; }
    catch (cause) {
      const code = cause instanceof Error ? Object.getOwnPropertyDescriptor(cause, 'code')?.value : undefined;
      return code === 'ESRCH' ? 'absent' : code === 'EPERM' ? 'denied' : 'unavailable';
    }
  };
  const pidProbe = probePid();
  const unavailable: ApplicationProcessCustodyObservation = Object.freeze({ pidProbe, pgidClass: 'unavailable', uidClass: 'unavailable', memberClass: 'unavailable' });
  if (!Number.isSafeInteger(pid) || pid < 1 || (process.platform !== 'darwin' && process.platform !== 'linux')) return unavailable;
  const executable = process.platform === 'darwin' ? '/bin/ps' : '/usr/bin/ps';
  const uid = process.geteuid?.() ?? process.getuid?.();
  return new Promise(resolve => {
    // Read the bounded process table and filter by exact numeric PGID. BSD
    // ps -g selection is not used: descendants can outlive the group leader.
    // No inherited configuration.
    // Timeout/overflow kills only this owned short-lived probe and joins close.
    execFile(executable, ['-ax', '-o', 'pid=,pgid=,uid=,stat='],
      { timeout: 250, maxBuffer: 64 * 1024, killSignal: 'SIGKILL', encoding: 'utf8', env: {} },
      async (cause, stdout, stderr) => {
        try {
          // ps exits 1 with no text when its selected set is empty. Empty rows
          // remain an observation, never a replacement for kill(-pgid,0).
          if (cause && !(cause.code === 1 && stdout.trim() === '' && stderr.trim() === '')) {
            resolve(pidProbe === 'present' ? Object.freeze({ ...unavailable, directPid: await observeDirectPid(pid, probePid) }) : unavailable); return;
          }
          const rows = classifyApplicationProcessCustodyRows(stdout, pid, uid), pidProbeAfterTable = probePid();
          const custodyClass = rows.pgidClass === 'expected-group-observed' ? 'expected-group-observed'
            : rows.pgidClass !== 'no-members-observed' ? 'unavailable'
            : pidProbeAfterTable === 'present' ? 'pid-present-group-unobserved'
            : pidProbeAfterTable === 'absent' ? 'pid-absent-group-unobserved' : 'unavailable';
          const directPid = rows.pgidClass !== 'expected-group-observed' && (pidProbe === 'present' || pidProbeAfterTable === 'present')
            ? await observeDirectPid(pid, probePid) : undefined;
          resolve(Object.freeze({ pidProbe, ...rows, pidProbeAfterTable, custodyClass, ...(directPid ? { directPid } : {}) }));
        } catch { resolve(unavailable); }
      });
  });
}


/** Independent, bounded PID selection. Raw identity fields never leave the
 * parser; a changed group/session is evidence of disagreement, not custody. */
export interface ApplicationProcessDirectPidObservation {
  readonly status: 'observed' | 'not-observed' | 'unavailable';
  readonly state?: 'live' | 'zombie';
  readonly group?: 'expected' | 'different';
  readonly parent?: 'api-process' | 'init' | 'other';
  readonly session?: 'same-as-api' | 'different-from-api' | 'unavailable';
  readonly sessionLeader?: boolean;
  readonly user?: 'same-user' | 'different-user' | 'unavailable';
  readonly pidProbeAfter?: ApplicationProcessCustodyObservation['pidProbe'];
}

/** @internal Fixed ps fields only; this result is never used by stopProcess. */
export function classifyApplicationProcessDirectPidRows(text: string, pid: number, apiPid: number, uid: number | undefined): ApplicationProcessDirectPidObservation {
  const unavailable: ApplicationProcessDirectPidObservation = Object.freeze({ status: 'unavailable' });
  if (!Number.isSafeInteger(pid) || pid < 1 || !Number.isSafeInteger(apiPid) || apiPid < 1 || Buffer.byteLength(text) > 16 * 1024) return unavailable;
  const rows = new Map<number, { parent: number; group: number; session: string; state: string; uid: number }>();
  for (const line of text.split('\n').filter(line => line.trim())) {
    const fields = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+((?:0x)?[a-fA-F0-9]+)\s+([A-Za-z+<>0-9-]{1,16})\s+(\d+)\s*$/u.exec(line);
    if (!fields) return unavailable;
    const rowPid = Number(fields[1]), parent = Number(fields[2]), group = Number(fields[3]), rowUid = Number(fields[6]);
    if (![rowPid, parent, group, rowUid].every(value => Number.isSafeInteger(value) && value >= 0) || rowPid < 1 || rows.has(rowPid)
      || (rowPid !== pid && rowPid !== apiPid) || rows.size >= 2) return unavailable;
    rows.set(rowPid, { parent, group, session: fields[4] ?? '', state: fields[5] ?? '', uid: rowUid });
  }
  const row = rows.get(pid);
  if (!row) return Object.freeze({ status: 'not-observed' });
  const api = rows.get(apiPid);
  const session = !api || /^0+(?:x0+)?$/u.test(row.session) || /^0+(?:x0+)?$/u.test(api.session) ? 'unavailable'
    : row.session === api.session ? 'same-as-api' : 'different-from-api';
  return Object.freeze({ status: 'observed', state: row.state.startsWith('Z') ? 'zombie' : 'live', group: row.group === pid ? 'expected' : 'different',
    parent: row.parent === apiPid ? 'api-process' : row.parent <= 1 ? 'init' : 'other', session, sessionLeader: row.state.includes('s'),
    user: uid === undefined ? 'unavailable' : row.uid === uid ? 'same-user' : 'different-user' });
}

async function observeDirectPid(pid: number, probePid: () => ApplicationProcessCustodyObservation['pidProbe']): Promise<ApplicationProcessDirectPidObservation> {
  const executable = process.platform === 'darwin' ? '/bin/ps' : '/usr/bin/ps';
  const session = process.platform === 'darwin' ? 'sess' : 'sid';
  return new Promise(resolve => {
    execFile(executable, ['-p', `${pid},${process.pid}`, '-o', `pid=,ppid=,pgid=,${session}=,stat=,uid=`],
      { timeout: 250, maxBuffer: 16 * 1024, killSignal: 'SIGKILL', encoding: 'utf8', env: {} }, (cause, stdout, stderr) => {
        try {
          if (cause && !(cause.code === 1 && stdout.trim() === '' && stderr.trim() === '')) { resolve(Object.freeze({ status: 'unavailable', pidProbeAfter: probePid() })); return; }
          const row = classifyApplicationProcessDirectPidRows(stdout, pid, process.pid, process.geteuid?.() ?? process.getuid?.());
          resolve(Object.freeze({ ...row, pidProbeAfter: probePid() }));
        } catch { resolve(Object.freeze({ status: 'unavailable' })); }
      });
  });
}
