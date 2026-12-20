// Private native-owner evidence codec. No process or SQL work on import.
// Receipt identities are read-only custody observations, NEVER signal authority.
import { constants } from 'node:fs';
import { lstat, open } from 'node:fs/promises';
import { join } from 'node:path';

export interface NativeOwnerCoordinates {
  readonly kind: 'initdb' | 'postgres';
  readonly root: string;
  readonly nonce: string;
  readonly hostPid: number;
  readonly parentPid: number;
  readonly toolSha256: string;
}
function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
function pid(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 1;
}
function exactKeys(value: Record<string, unknown>, names: readonly string[]) {
  if (Object.keys(value).sort().join('|') !== [...names].sort().join('|')) throw Error('REAL_V6_NATIVE_RECORD_SHAPE');
}
const base = ['schema', 'kind', 'nonce', 'hostPid', 'originalParentPid'];
function common(value: unknown, expected: NativeOwnerCoordinates): asserts value is Record<string, unknown> {
  if (!record(value) || value.schema !== 'archimancy.private-v6-native-owner-result/v1'
    || value.kind !== expected.kind || value.nonce !== expected.nonce
    || value.hostPid !== expected.hostPid || value.originalParentPid !== expected.parentPid) {
    throw Error('REAL_V6_NATIVE_RECORD_BINDING');
  }
}
export function decodeNativeStarted(value: unknown, expected: NativeOwnerCoordinates) {
  common(value, expected);
  exactKeys(value, [...base, 'pid', 'processGroup', 'toolSha256']);
  if (!pid(value.pid) || value.processGroup !== value.pid || value.pid === expected.hostPid
    || value.toolSha256 !== expected.toolSha256) throw Error('REAL_V6_NATIVE_STARTED_INVALID');
  return Object.freeze({ pid: value.pid, processGroup: value.pid });
}
export function decodeNativeTerminal(value: unknown, expected: NativeOwnerCoordinates) {
  common(value, expected);
  exactKeys(value, [...base, 'spawnState', 'pid', 'processGroup', 'exitCode',
    'joined', 'stdoutJoined', 'outputBytes', 'signals', 'stopReason', 'failure',
    'terminal', 'normalCompletion', 'requestedStopComplete', 'elapsedMs']);
  if (value.failure !== null || value.terminal !== true
    || typeof value.normalCompletion !== 'boolean' || typeof value.requestedStopComplete !== 'boolean'
    || typeof value.elapsedMs !== 'number' || !Number.isFinite(value.elapsedMs) || value.elapsedMs < 0 || value.elapsedMs > 110_000
    || typeof value.outputBytes !== 'number' || !Number.isSafeInteger(value.outputBytes)
    || value.outputBytes < 0 || value.outputBytes > 4_194_304
    || !Array.isArray(value.signals) || value.signals.length > 2
    || value.signals.some(signal => signal !== 'SIGINT' && signal !== 'SIGKILL')
    || (value.stopReason !== null && (typeof value.stopReason !== 'string' || !['owner-stop', 'owner-eof', 'owner-channel-invalid',
      'output-capacity', 'parent-loss', 'deadline'].includes(value.stopReason)))) {
    throw Error('REAL_V6_NATIVE_CUSTODY_UNRESOLVED');
  }
  const stopped = value.stopReason === 'owner-stop' || value.stopReason === 'owner-eof';
  if (value.spawnState === 'not-attempted') {
    if (value.pid !== null || value.processGroup !== null || value.exitCode !== null
      || value.joined !== false || value.stdoutJoined !== false
      || value.normalCompletion !== false || value.requestedStopComplete !== stopped) {
      throw Error('REAL_V6_NATIVE_NOT_STARTED_INVALID');
    }
    return Object.freeze({ pid: null, processGroup: null, normalCompletion: false, requestedStopComplete: stopped });
  }
  if (value.spawnState !== 'created' || !pid(value.pid) || value.pid === expected.hostPid
    || value.processGroup !== value.pid || value.joined !== true || value.stdoutJoined !== true
    || typeof value.exitCode !== 'number' || !Number.isInteger(value.exitCode) || value.exitCode < -255 || value.exitCode > 255
    || value.normalCompletion !== (value.exitCode === 0 && value.stopReason === null)
    || value.requestedStopComplete !== stopped) throw Error('REAL_V6_NATIVE_CUSTODY_UNRESOLVED');
  return Object.freeze({ pid: value.pid, processGroup: value.pid,
    normalCompletion: value.normalCompletion, requestedStopComplete: value.requestedStopComplete });
}

async function read(expected: NativeOwnerCoordinates, phase: 'started' | 'terminal'): Promise<unknown> {
  const path = join(expected.root, expected.kind + '.native-' + phase + '.json');
  const before = await lstat(path);
  if (!before.isFile() || before.isSymbolicLink() || before.uid !== process.getuid?.()
    || before.nlink !== 1 || (before.mode & 0o777) !== 0o600 || before.size > 32768) {
    throw Error('REAL_V6_NATIVE_RECORD_CUSTODY');
  }
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await file.stat();
    const identity = (value: typeof opened) => [value.dev, value.ino, value.mode, value.uid,
      value.nlink, value.size, value.mtimeMs, value.ctimeMs].join(':');
    if (identity(before) !== identity(opened)) throw Error('REAL_V6_NATIVE_RECORD_CHANGED');
    const bytes = Buffer.alloc(opened.size + 1);
    let length = 0;
    while (length < bytes.length) {
      const item = await file.read(bytes, length, bytes.length - length, length);
      if (!item.bytesRead) break;
      length += item.bytesRead;
    }
    if (length !== opened.size || identity(opened) !== identity(await file.stat())
      || identity(opened) !== identity(await lstat(path))) throw Error('REAL_V6_NATIVE_RECORD_CHANGED');
    const value: unknown = JSON.parse(bytes.subarray(0, length).toString('utf8'));
    return value;
  } finally { await file.close(); }
}
export async function readNativeStarted(expected: NativeOwnerCoordinates) {
  return decodeNativeStarted(await read(expected, 'started'), expected);
}
export async function readNativeTerminal(expected: NativeOwnerCoordinates) {
  return decodeNativeTerminal(await read(expected, 'terminal'), expected);
}
