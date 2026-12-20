// Read-only supplier test fixture. The caller obtains its exact PID from the
// owning API/Alchemy result. This observation grants no adoption or signaling.
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

// This fixture targets the qualified macOS developer toolchain. /usr/bin/python3
// may be the Xcode shim; a missing/unqualified interpreter refuses the fixture.
const execute = promisify(execFile);
const script = fileURLToPath(new URL('./observe-darwin-process-birth.py', import.meta.url));
export async function observeOwnedDarwinProcessBirth(pid: number): Promise<Readonly<{
  pid: number; seconds: number; microseconds: number;
}>> {
  if (process.platform !== 'darwin' || !Number.isSafeInteger(pid) || pid < 1 || pid > 2147483647) {
    throw new Error('NEUTRAL_PROCESS_BIRTH_UNSUPPORTED');
  }
  let value: unknown;
  try {
    const result = await execute('/usr/bin/python3', ['-I', '-S', script, '--pid', String(pid)], {
      env: {}, timeout: 2000, maxBuffer: 4096,
    });
    value = JSON.parse(result.stdout);
  } catch { throw new Error('NEUTRAL_PROCESS_BIRTH_UNAVAILABLE'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)
    || Object.keys(value).sort().join(',') !== 'microseconds,pid,seconds') throw new Error('NEUTRAL_PROCESS_BIRTH_INVALID');
  const observedPid: unknown = Reflect.get(value, 'pid');
  const seconds: unknown = Reflect.get(value, 'seconds'), microseconds: unknown = Reflect.get(value, 'microseconds');
  if (observedPid !== pid || typeof seconds !== 'number' || !Number.isSafeInteger(seconds) || seconds < 1
    || typeof microseconds !== 'number' || !Number.isSafeInteger(microseconds) || microseconds < 0 || microseconds > 999999) {
    throw new Error('NEUTRAL_PROCESS_BIRTH_INVALID');
  }
  return Object.freeze({ pid, seconds, microseconds });
}
