// Test-private transport for the neutral prepared-callback child; no product authority.
import { constants } from 'node:fs';
import { lstat, open, realpath } from 'node:fs/promises';
import { join } from 'node:path';

export const maximumChildResultBytes = 1024 * 1024;
const invalid = () => new Error('NEUTRAL_CHILD_RESULT_INVALID');
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const exact = (value, names) => object(value) && Object.keys(value).sort().join(',') === [...names].sort().join(',');
const integer = value => Number.isSafeInteger(value) && value >= 0;
const nonceIsValid = nonce => typeof nonce === 'string' && /^[a-f0-9]{64}$/.test(nonce);

export function decodeChildResult(text, nonce) {
  if (!nonceIsValid(nonce) || typeof text !== 'string' || Buffer.byteLength(text) > maximumChildResultBytes) throw invalid();
  const frame = JSON.parse(text);
  if (!exact(frame, ['version', 'nonce', 'result']) || frame.version !== 1 || frame.nonce !== nonce) throw invalid();
  const value = frame.result;
  const common = ['ok', 'strips', 'stripSources', 'authoringToolAbsent'];
  if (!object(value) || typeof value.ok !== 'boolean' || !integer(value.strips) ||
      typeof value.authoringToolAbsent !== 'boolean' || !Array.isArray(value.stripSources) ||
      value.stripSources.length > 256 || value.stripSources.length !== value.strips ||
      !value.stripSources.every(row => exact(row, ['bytes', 'sha256']) && integer(row.bytes) &&
        typeof row.sha256 === 'string' && /^[a-f0-9]{64}$/.test(row.sha256))) throw invalid();
  if (value.ok) {
    if (!exact(value, [...common, 'elapsedMs', 'construct', 'query', 'route', 'applicationModuleValue']) ||
        typeof value.elapsedMs !== 'number' || !Number.isFinite(value.elapsedMs) || value.elapsedMs < 0 ||
        !object(value.construct) || !object(value.query) || !object(value.route) ||
        !object(value.route.handler) || !object(value.route.authorize) || typeof value.applicationModuleValue !== 'string') throw invalid();
  } else if (!exact(value, [...common, 'error']) || !exact(value.error, ['name', 'message']) ||
      typeof value.error.name !== 'string' || value.error.name.length > 64 ||
      typeof value.error.message !== 'string' || value.error.message.length > 512) throw invalid();
  return value;
}

async function resultPath(root, nonce) {
  if (!nonceIsValid(nonce)) throw invalid();
  const metadata = await lstat(root);
  if (!metadata.isDirectory() || metadata.uid !== process.getuid() || (metadata.mode & 0o777) !== 0o700 ||
      await realpath(root) !== root) throw invalid();
  return join(root, nonce + '.json');
}

// Also used by fault controls: complete JSON bytes do not commit success when
// sync or close fails. Always attempt close and retain the first actual failure.
export async function persistChildResult(handle, bytes) {
  let failed = false, failure;
  try { await handle.writeFile(bytes); await handle.sync(); } catch (error) { failed = true; failure = error; }
  try { await handle.close(); } catch (error) { if (!failed) { failed = true; failure = error; } }
  if (failed) throw failure;
}

export async function writeChildResult(root, nonce, result) {
  const bytes = JSON.stringify({ version: 1, nonce, result }) + '\n';
  decodeChildResult(bytes, nonce);
  const path = await resultPath(root, nonce);
  const handle = await open(path, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  await persistChildResult(handle, bytes);
}

export async function readChildResultText(root, nonce, exitCode) {
  if (exitCode !== 0) throw new Error('NEUTRAL_CHILD_PROCESS_FAILED');
  const path = await resultPath(root, nonce);
  const before = await lstat(path);
  const valid = row => row.isFile() && row.uid === process.getuid() && row.nlink === 1 &&
    (row.mode & 0o777) === 0o600 && row.size > 0 && row.size <= maximumChildResultBytes;
  if (!valid(before)) throw invalid();
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const opened = await handle.stat();
    if (!valid(opened) || opened.dev !== before.dev || opened.ino !== before.ino) throw invalid();
    const buffer = Buffer.alloc(maximumChildResultBytes + 1);
    const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
    const after = await handle.stat(), current = await lstat(path);
    for (const row of [after, current]) {
      if (!valid(row) || row.dev !== opened.dev || row.ino !== opened.ino || row.size !== opened.size ||
          row.mtimeMs !== opened.mtimeMs || row.ctimeMs !== opened.ctimeMs) throw invalid();
    }
    if (bytesRead !== opened.size) throw invalid();
    return buffer.subarray(0, bytesRead).toString('utf8');
  } finally { await handle.close(); }
}

export async function readChildResult(root, nonce, exitCode) {
  return decodeChildResult(await readChildResultText(root, nonce, exitCode), nonce);
}
