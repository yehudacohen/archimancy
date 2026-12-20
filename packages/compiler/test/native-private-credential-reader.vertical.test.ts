import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Script, constants } from 'node:vm';
import { chmod, link, mkdtemp, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it } from 'vitest';
import { captureLocalProtectedCredentialSource, type LocalProtectedCredentialReference } from '../../deployment-alchemy/src/local-protected-credential-source.js';
import { generatedNativePrivateCredentialReaderSource } from '../src/pipeline/generated-native-private-credential-reader.js';

const roots: string[] = [];
afterEach(async () => { for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true }); });
const reference: LocalProtectedCredentialReference = { apiVersion: 'v1', kind: 'Secret', namespace: 'neutral-system', name: 'neutral-provider', key: 'token' };
async function fixture(bytes: string | Uint8Array = 'neutral-reader-value') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-native-reader-'))); roots.push(root);
  await chmod(root, 0o700); const path = join(root, 'credential');
  await writeFile(path, bytes, { mode: 0o600, flag: 'wx' });
  const source = await captureLocalProtectedCredentialSource({ reference, path });
  return { root, path, source };
}
function reader() {
  // Each generated worker has its own lexical scope. Give every fixture the
  // same independent scope while exercising the exact emitted reader body.
  const produced: unknown = new Script(`(() => {\n${generatedNativePrivateCredentialReaderSource()}\nreturn readNativePrivateProviderCredential;\n})()`,
    { importModuleDynamically: constants.USE_MAIN_CONTEXT_DEFAULT_LOADER }).runInThisContext();
  if (typeof produced !== 'function') throw new Error('Missing generated reader');
  return (source: unknown): Promise<unknown> => Reflect.apply(produced, undefined, [source]);
}

it('reads exactly the captured UTF-8 bytes through the generated descriptor reader', async () => {
  const f = await fixture('\uFEFFneutral-reader-value\n');
  expect(await reader()(f.source)).toBe('\uFEFFneutral-reader-value\n');
  // Child metadata is portable; Root separately proves original source capability.
  expect(await reader()(structuredClone(f.source))).toBe('\uFEFFneutral-reader-value\n');
});

it.each(['inode', 'symlink', 'hardlink', 'mode', 'parent'])('refuses %s custody changes without exposing bytes or source details', async mode => {
  const f = await fixture();
  if (mode === 'inode') {
    const replacement = join(f.root, 'replacement'); await writeFile(replacement, 'neutral-reader-value', { mode: 0o600 });
    await rename(replacement, f.path);
  } else if (mode === 'symlink') {
    const target = join(f.root, 'target'); await rename(f.path, target); await symlink(target, f.path);
  } else if (mode === 'hardlink') await link(f.path, join(f.root, 'alias'));
  else if (mode === 'mode') await chmod(f.path, 0o640);
  else await chmod(f.root, 0o750);
  await expect(reader()(f.source)).rejects.toThrow('Provider-private credential source is unavailable or changed.');
});

it('refuses same-file byte changes, oversized and malformed UTF-8 input', async () => {
  const changed = await fixture(); await writeFile(changed.path, 'changed-private-bytes');
  await expect(reader()(changed.source)).rejects.toThrow('unavailable or changed');
  const invalid = await fixture(new Uint8Array([0xc3, 0x28]));
  await expect(reader()(invalid.source)).rejects.toThrow('unavailable or changed');
  const oversized = await fixture(); await writeFile(oversized.path, new Uint8Array(65537));
  await expect(reader()(oversized.source)).rejects.toThrow('unavailable or changed');
});

it.skipIf(process.platform === 'win32')('refuses a FIFO substituted before generated reading without blocking the child', async () => {
  const f = await fixture();
  const fifo = join(f.root, 'fifo');
  await promisify(execFile)('/usr/bin/mkfifo', ['-m', '600', fifo], { timeout: 2000 });
  await rename(fifo, f.path);
  const program = `${generatedNativePrivateCredentialReaderSource()}
try { await readNativePrivateProviderCredential(${JSON.stringify(f.source)}); process.exitCode=2; }
catch(cause) { if(cause?.message === 'Provider-private credential source is unavailable or changed.') console.log('FIFO_REFUSED'); else process.exitCode=3; }`;
  const outcome = await new Promise<{ code: number | null; timedOut: boolean; output: string }>((accept, reject) => {
    const child = spawn(process.execPath, ['--input-type=module', '--eval', program], { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '', timedOut = false;
    child.stdout.setEncoding('utf8'); child.stdout.on('data', chunk => { output += chunk; }); child.stderr.resume();
    const timeout = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, 2000);
    child.once('error', cause => { clearTimeout(timeout); reject(cause); });
    child.once('close', code => { clearTimeout(timeout); accept({ code, timedOut, output: output.trim() }); });
  });
  expect(outcome).toEqual({ code: 0, timedOut: false, output: 'FIFO_REFUSED' });
});
