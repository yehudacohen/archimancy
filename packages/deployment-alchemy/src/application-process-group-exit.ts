import { setImmediate as immediate } from 'node:timers/promises';

interface GroupExitWait {
  readonly probe: () => boolean;
  readonly current: () => Promise<void>;
  readonly pid: number;
  readonly timeoutMs: number;
  readonly step: 'post-sigterm-wait' | 'post-sigkill-wait';
}
function denied(cause: unknown): cause is Error {
  return cause instanceof Error && Object.getOwnPropertyDescriptor(cause,'code')?.value === 'EPERM';
}
/** @internal The provider's probe returns false only for kernel group ESRCH.
 * PID/table observations are never accepted here. This is the real shared
 * wait, not a test-extracted callback or an independent cleanup lifecycle. */
export async function waitForApplicationProcessGroupExit(input: GroupExitWait): Promise<boolean> {
  const startedAt = performance.now(), deadline = startedAt + input.timeoutMs;
  let deniedProbeCount = 0;
  let unknown: { readonly cause: unknown } | undefined;
  for (;;) {
    await input.current();
    try { if (!input.probe()) return true; }
    catch (cause) {
      if (!denied(cause)) throw cause;
      unknown = { cause }; deniedProbeCount++;
    }
    if (performance.now() >= deadline) {
      if (!unknown) return false;
      // The final probe can run after the deadline when a currentness check
      // or parent event-loop work consumed the budget. Drain ONE complete queued-exit
      // poll cycle before a final kernel reproof; do not start a new timer/grace or
      // poll live/denied groups past this frontier. Libuv may still need that
      // cycle to reap this parent's child. Two check-phase yields are needed:
      // the first can still belong to the current iteration, before poll.
      // Only group ESRCH can succeed.
      await immediate();
      await immediate();
      await input.current();
      let terminalProbeResult: 'present' | 'denied' = 'present';
      try { if (!input.probe()) return true; }
      catch (cause) { if (!denied(cause)) throw cause; unknown = { cause }; deniedProbeCount++; terminalProbeResult = 'denied'; }
      throw Object.assign(new Error(`APPLICATION_PROCESS_CUSTODY_UNAVAILABLE: ${input.pid}`, {cause:unknown.cause}), {
        code:'APPLICATION_PROCESS_CUSTODY_UNAVAILABLE', applicationProcessRetirementCheck:'group-probe',
        applicationProcessRetirementStep:input.step, applicationProcessRetirementWaitElapsedMs:performance.now()-startedAt,
        applicationProcessRetirementDeniedProbeCount:deniedProbeCount, applicationProcessRetirementTerminalProbe:true, applicationProcessRetirementTerminalProbeResult:terminalProbeResult,
      });
    }
    await new Promise<void>(resolve => setTimeout(resolve,25));
  }
}
