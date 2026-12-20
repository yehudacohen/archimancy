import { chmod, link, mkdtemp, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, it } from 'vitest';
import { decodeChildResult, maximumChildResultBytes, persistChildResult, readChildResult, writeChildResult,
  type PreparedChildResult } from './fixtures/prepared-child-result.mjs';

const nonce = 'a'.repeat(64);
const success = (): PreparedChildResult => ({ ok: true, strips: 0, stripSources: [], authoringToolAbsent: true,
  elapsedMs: 1, construct: {}, query: {}, route: { handler: {}, authorize: {} }, applicationModuleValue: 'application-owned' });
const frame = (result: unknown = success()) => JSON.stringify({ version: 1, nonce, result });
async function fixture(action: (root: string) => Promise<void>) {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'neutral-child-result-')));
  try { await action(root); } finally { await rm(root, { recursive: true, force: true }); }
}

it('reads only the dedicated result, independent of arbitrary stdout JSON/logs', async () => {
  await fixture(async root => {
    await writeChildResult(root, nonce, success());
    const stdout = frame({ forged: true }) + '\nframework diagnostic\n';
    expect(() => decodeChildResult(stdout, nonce)).toThrow();
    expect(await readChildResult(root, nonce, 0)).toEqual(success());
    await expect(readChildResult(root, nonce, 1)).rejects.toThrow('NEUTRAL_CHILD_PROCESS_FAILED');
  });
});

it('preserves a closed child-body refusal rather than promoting it to success', async () => {
  await fixture(async root => {
    const refused: PreparedChildResult = { ok: false, strips: 1, stripSources: [{ bytes: 5, sha256: 'b'.repeat(64) }],
      authoringToolAbsent: true, error: { name: 'Error', message: 'CHILD_TYPESCRIPT_STRIPPING_REFUSED' } };
    await writeChildResult(root, nonce, refused);
    expect(await readChildResult(root, nonce, 0)).toEqual(refused);
  });
});

it.each([
  ['wrong nonce', JSON.stringify({ version: 1, nonce: 'b'.repeat(64), result: success() })],
  ['unknown version', JSON.stringify({ version: 2, nonce, result: success() })],
  ['extra frame field', JSON.stringify({ version: 1, nonce, result: success(), extra: true })],
  ['extra body field', frame({ ...success(), extra: true })],
  ['missing body field', frame({ ...success(), query: undefined })],
  ['invalid route', frame({ ...success(), route: { handler: {} } })],
  ['wrong count', frame({ ...success(), strips: 1 })],
  ['wrong strip digest', frame({ ...success(), strips: 1, stripSources: [{ bytes: 3, sha256: 'unknown' }] })],
  ['unknown error shape', frame({ ok: false, strips: 0, stripSources: [], authoringToolAbsent: true, error: { message: 'x' } })],
  ['trailing JSON', frame() + '\n{}'],
  ['partial JSON', frame().slice(0, -1)],
  ['oversize', ' '.repeat(maximumChildResultBytes + 1)],
])('refuses %s without selecting a stdout line or accepting partial data', (_name, text) => {
  expect(() => decodeChildResult(text, nonce)).toThrow();
});

it('keeps pre-existing result bytes and refuses symlink and multiply-linked result identities', async () => {
  await fixture(async root => {
    const path = join(root, nonce + '.json');
    await writeChildResult(root, nonce, success());
    const original = await readFile(path);
    await expect(writeChildResult(root, nonce, success())).rejects.toThrow();
    expect(await readFile(path)).toEqual(original);
    await link(path, join(root, 'other.json'));
    await expect(readChildResult(root, nonce, 0)).rejects.toThrow();
  });
  await fixture(async root => {
    const target = join(root, 'target.json');
    await writeFile(target, frame(), { mode: 0o600 });
    await symlink(target, join(root, nonce + '.json'));
    await expect(readChildResult(root, nonce, 0)).rejects.toThrow();
    await expect(writeChildResult(root, nonce, success())).rejects.toThrow();
    expect(await readFile(target, 'utf8')).toBe(frame());
  });
});

it('refuses nonprivate roots/files, invalid nonces and final oversize files', async () => {
  await fixture(async root => {
    await expect(writeChildResult(root, '../escape', success())).rejects.toThrow();
    await writeChildResult(root, nonce, success());
    const path = join(root, nonce + '.json');
    await chmod(path, 0o644);
    await expect(readChildResult(root, nonce, 0)).rejects.toThrow();
    await chmod(path, 0o600);
    await writeFile(path, ' '.repeat(maximumChildResultBytes + 1));
    await expect(readChildResult(root, nonce, 0)).rejects.toThrow();
    await chmod(root, 0o755);
    await expect(writeChildResult(root, 'b'.repeat(64), success())).rejects.toThrow();
  });
});

it.each(['write', 'sync', 'close'] as const)('does not commit success after a complete write followed by %s failure', async phase => {
  const events: string[] = [], failure = new Error('INJECTED_' + phase);
  let retained = '';
  await expect(persistChildResult({
    async writeFile(bytes) { events.push('write'); retained = bytes; if (phase === 'write') throw failure; },
    async sync() { events.push('sync'); if (phase === 'sync') throw failure; },
    async close() { events.push('close'); if (phase === 'close') throw failure; },
  }, frame())).rejects.toBe(failure);
  expect(retained).toBe(frame());
  expect(events.at(-1)).toBe('close');
  expect(events.includes('sync')).toBe(phase !== 'write');
});

it('retains the first failure, including thrown undefined, and joins close once', async () => {
  let closes = 0;
  await expect(persistChildResult({
    async writeFile() { throw undefined; },
    async sync() { throw new Error('must not run'); },
    async close() { closes++; throw new Error('later close failure'); },
  }, frame())).rejects.toBeUndefined();
  expect(closes).toBe(1);
});

it('commits only after write, sync and close all complete in order', async () => {
  const events: string[] = [];
  await persistChildResult({
    async writeFile() { events.push('write'); },
    async sync() { events.push('sync'); },
    async close() { events.push('close'); },
  }, frame());
  expect(events).toEqual(['write', 'sync', 'close']);
});
