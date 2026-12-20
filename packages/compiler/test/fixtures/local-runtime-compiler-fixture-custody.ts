/** Test-fixture cleanup precondition only; no runtime/lease/release authority. */
export interface NeutralCompilerChildCustody {
  readonly pid: number | undefined;
  closed: boolean;
}

/** Keep fixture bytes on missing identity, open child/stdio, a present group or
 * an unavailable probe. The caller must retain the original ChildProcess close
 * event; successful reply/error projection alone cannot prove cleanup custody. */
export function assertNeutralCompilerChildrenJoined(
  children: readonly NeutralCompilerChildCustody[],
  parentPid: number,
  absent: (pid: number) => boolean,
): void {
  const refuse = () => new Error('NEUTRAL_COMPILER_FIXTURE_CUSTODY_UNCONFIRMED');
  if (!Number.isSafeInteger(parentPid) || parentPid <= 1) throw refuse();
  for (const child of children) {
    const pid = child.pid;
    if (!Number.isSafeInteger(pid) || pid === undefined || pid <= 1 || pid === parentPid || child.closed !== true) throw refuse();
    try {
      if (absent(pid) !== true || absent(-pid) !== true) throw refuse();
    } catch { throw refuse(); }
  }
}
