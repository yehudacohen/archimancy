import { spawn } from 'node:child_process';

export interface FixedBackingCommandScope {
  readonly assertCurrent: () => Promise<void>;
  readonly signal: AbortSignal;
}

/** The host's disk-image tools: macOS hdiutil/diskutil/plutil; Linux util-linux and e2fsprogs (merged /usr paths). */
export type FixedBackingExecutable = '/usr/bin/hdiutil' | '/usr/bin/plutil' | '/usr/sbin/diskutil'
  | '/usr/sbin/mkfs.ext4' | '/usr/sbin/losetup' | '/usr/bin/mount' | '/usr/bin/umount';
const executables: readonly string[] = ['/usr/bin/hdiutil', '/usr/bin/plutil', '/usr/sbin/diskutil',
  '/usr/sbin/mkfs.ext4', '/usr/sbin/losetup', '/usr/bin/mount', '/usr/bin/umount'];

/** No shell, PATH lookup, inherited credential environment, or printed command output. */
export async function fixedBackingCommand(
  scope: FixedBackingCommandScope,
  executable: FixedBackingExecutable,
  args: readonly string[],
  input?: Buffer,
): Promise<Buffer> {
  if (!executables.includes(executable)
    || !Array.isArray(args) || args.some(value => typeof value !== 'string' || value.includes('\0'))) throw new Error('LOCAL_FIXED_BACKING_COMMAND_INVALID');
  await scope.assertCurrent();
  if (scope.signal.aborted) throw new Error('LOCAL_FIXED_BACKING_CANCELLED');
  const child = spawn(executable, [...args], { shell: false,
    env: { PATH: '/usr/bin:/bin:/usr/sbin:/sbin', LC_ALL: 'C' },
    stdio: ['pipe', 'pipe', 'pipe'] });
  const chunks: Buffer[] = [];
  let bytes = 0;
  let failure: Error | undefined;
  let killTimer: ReturnType<typeof setTimeout> | undefined;
  const stop = (code: string) => {
    failure ??= new Error(code);
    // This terminates only our launched child, never a discovered disk/process.
    try { child.kill('SIGTERM'); } catch { /* still join close; dispatch is not proof */ }
    killTimer ??= setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* still join close */ } }, 1_000);
  };
  const abort = () => stop('LOCAL_FIXED_BACKING_CANCELLED');
  const timeout = setTimeout(() => stop('LOCAL_FIXED_BACKING_COMMAND_TIMEOUT'), 60_000);
  scope.signal.addEventListener('abort', abort, { once: true });
  if (scope.signal.aborted) abort();
  child.stdout.on('data', (chunk: Buffer) => {
    bytes += chunk.length;
    if (bytes > 2 * 1024 * 1024) stop('LOCAL_FIXED_BACKING_COMMAND_OUTPUT_INVALID');
    else chunks.push(Buffer.from(chunk));
  });
  // Drain errors without exposing paths or other attached image metadata.
  child.stderr.on('data', () => {});
  child.stdout.on('error', () => stop('LOCAL_FIXED_BACKING_COMMAND_OUTPUT_FAILED'));
  child.stderr.on('error', () => stop('LOCAL_FIXED_BACKING_COMMAND_OUTPUT_FAILED'));
  child.stdin.on('error', () => stop('LOCAL_FIXED_BACKING_COMMAND_INPUT_FAILED'));
  child.once('error', () => { failure ??= new Error('LOCAL_FIXED_BACKING_COMMAND_START_FAILED'); });
  child.stdin.end(input);
  const exitCode = await new Promise<number | null>(resolve => child.once('close', resolve));
  clearTimeout(timeout);
  if (killTimer) clearTimeout(killTimer);
  scope.signal.removeEventListener('abort', abort);
  // Do not resolve on signal dispatch. Child close is the retirement barrier.
  await scope.assertCurrent();
  if (failure) throw failure;
  if (exitCode !== 0) throw Object.assign(new Error('LOCAL_FIXED_BACKING_COMMAND_FAILED'),
    { code: 'LOCAL_FIXED_BACKING_COMMAND_FAILED', exitClass: exitCode === null ? 'signal' : 'nonzero' });
  return Buffer.concat(chunks);
}

/** A readiness observation of a mounted backing gives up at this bound. Host
 * disk tools can stall for a minute under contention; the passive monitor must
 * keep sampling process liveness meanwhile. Effects keep the command bound. */
export const fixedBackingReadinessObservationDeadlineMs = 15_000;

/**
 * The host's disk tools gave no answer (late, interrupted or unable to start).
 * That is an unavailable observation, not a proven custody change: a changed
 * device, image, mount or capacity is still its own named failure.
 */
export function fixedBackingObservationUnavailable(cause: unknown): 'timed-out' | 'probe-unavailable' | undefined {
  if (!(cause instanceof Error)) return undefined;
  switch (cause.message) {
    case 'LOCAL_FIXED_BACKING_OBSERVATION_DEADLINE_EXCEEDED':
    case 'LOCAL_FIXED_BACKING_COMMAND_TIMEOUT': return 'timed-out';
    case 'LOCAL_FIXED_BACKING_COMMAND_FAILED':
    case 'LOCAL_FIXED_BACKING_COMMAND_START_FAILED':
    case 'LOCAL_FIXED_BACKING_COMMAND_OUTPUT_FAILED':
    case 'LOCAL_FIXED_BACKING_COMMAND_INPUT_FAILED': return 'probe-unavailable';
    default: return undefined;
  }
}

export async function fixedBackingPlist(scope: FixedBackingCommandScope,
  executable: '/usr/bin/hdiutil' | '/usr/sbin/diskutil', args: readonly string[]): Promise<unknown> {
  const plist = await fixedBackingCommand(scope, executable, args);
  const json = await fixedBackingCommand(scope, '/usr/bin/plutil', ['-convert', 'json', '-o', '-', '-'], plist);
  try { return JSON.parse(json.toString('utf8')); }
  catch { throw new Error('LOCAL_FIXED_BACKING_PLIST_INVALID'); }
}
