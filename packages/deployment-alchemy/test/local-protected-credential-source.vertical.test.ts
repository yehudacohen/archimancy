import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chmod, link, mkdtemp, readFile, rename, rm, realpath, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { captureLocalProtectedCredentialSource, readLocalProtectedCredentialSource, assertLocalProtectedCredentialSource,
  type LocalProtectedCredentialReference } from '../src/local-protected-credential-source.js';

// Real filesystem/descriptor operations. Instrument only byte-read boundaries
// and an awaited after-read interleave, never replace custody proof with a VM.
const accesses = vi.hoisted((): { opens: number; reads: number; readFiles: number; closes: number;
  afterRead: undefined | (() => Promise<void>); afterClose: undefined | (() => Promise<void>) } => ({ opens: 0, reads: 0, readFiles: 0, closes: 0, afterRead: undefined, afterClose: undefined }));
vi.mock('node:fs/promises', async importOriginal => {
  const real = await importOriginal<typeof import('node:fs/promises')>();
  return { ...real,
    open: async (...args: Parameters<typeof real.open>) => {
      accesses.opens += 1;
      const handle = await real.open(...args);
      return new Proxy(handle, {
        get(target, property) {
          const value = Reflect.get(target, property, target);
          if (property === 'read') return async (...readArgs: unknown[]) => {
            accesses.reads += 1;
            const result = await Reflect.apply(value, target, readArgs);
            const hook = accesses.afterRead;
            if (hook) await hook();
            return result;
          };
          if (property === 'readFile') return async (...readArgs: unknown[]) => {
            accesses.readFiles += 1;
            return Reflect.apply(value, target, readArgs);
          };
          if (property === 'close') return async () => {
            accesses.closes += 1;
            await target.close();
            const hook = accesses.afterClose;
            if (hook) await hook();
          };
          return typeof value === 'function' ? value.bind(target) : value;
        },
      });
    },
  };
});

const roots: string[] = [];
const reference: LocalProtectedCredentialReference = Object.freeze({ apiVersion: 'v1', kind: 'Secret', namespace: 'neutral-system',
  name: 'neutral-provider-token', key: 'credential' });
function resetAccesses(): void {
  accesses.opens = 0; accesses.reads = 0; accesses.readFiles = 0; accesses.closes = 0;
  accesses.afterRead = undefined; accesses.afterClose = undefined;
}
async function fixture(bytes: string | Uint8Array = 'inert-private-value') {
  const root = await realpath(await mkdtemp(join(tmpdir(), 'archimancy-protected-source-')));
  roots.push(root);
  await chmod(root, 0o700);
  const path = join(root, 'owner-secret');
  await writeFile(path, bytes, { mode: 0o600, flag: 'wx' });
  return { root, path, capture: () => captureLocalProtectedCredentialSource({ reference, path }) };
}
async function rejection(promise: Promise<unknown>): Promise<unknown> {
  try { await promise; }
  catch (cause) { return cause; }
  throw new Error('Expected rejection');
}
afterEach(async () => {
  resetAccesses();
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true });
});

describe('native protected credential source custody', () => {
  it('captures metadata without byte reads, brands the frozen source, and preserves exact UTF-8 bytes', async () => {
    const bytes = '\ufeff 雪\n\tneutral-private-value ';
    const file = await fixture(bytes);
    resetAccesses();
    const source = await file.capture();
    expect(accesses.reads).toBe(0);
    expect(accesses.readFiles).toBe(0);
    expect(accesses.opens).toBeGreaterThan(0);
    expect(accesses.closes).toBe(accesses.opens);
    expect(source.reference).toEqual(reference);
    expect(Object.isFrozen(source)).toBe(true);
    expect(Object.isFrozen(source.reference)).toBe(true);
    expect(Object.isFrozen(source.identity.file)).toBe(true);
    expect(JSON.stringify(source)).not.toContain('neutral-private-value');
    expect(Object.values(Object.getOwnPropertyDescriptors(source)).every(descriptor =>
      Object.hasOwn(descriptor, 'value') && typeof descriptor.value !== 'function')).toBe(true);
    const repeated = await file.capture();
    expect(repeated.revision).not.toBe(source.revision);
    expect(repeated.identity).toEqual(source.identity);
    expect(await assertLocalProtectedCredentialSource(source)).toBe(source);
    expect(accesses.reads).toBe(0);
    expect(accesses.readFiles).toBe(0);
    const before = await stat(file.path, { bigint: true });
    expect(await readLocalProtectedCredentialSource(source, async () => {})).toBe(bytes);
    const after = await stat(file.path, { bigint: true });
    expect([after.dev, after.ino, after.size, after.mtimeNs, after.ctimeNs])
      .toEqual([before.dev, before.ino, before.size, before.mtimeNs, before.ctimeNs]);
    expect(await readFile(file.path, 'utf8')).toBe(bytes);
  });

  it('rejects JSON lookalikes and accessor-bearing input before filesystem access or currentness callbacks', async () => {
    const file = await fixture();
    const source = await file.capture();
    const clone: unknown = JSON.parse(JSON.stringify(source));
    resetAccesses();
    let checks = 0;
    await expect(readLocalProtectedCredentialSource(clone, async () => { checks += 1; }))
      .rejects.toThrow('LOCAL_PROTECTED_CREDENTIAL_SOURCE_UNISSUED');
    expect(checks).toBe(0);
    expect(accesses.opens).toBe(0);
    let getters = 0;
    const hostile = { reference, get path() { getters += 1; return file.path; } };
    await expect(captureLocalProtectedCredentialSource(hostile))
      .rejects.toThrow('LOCAL_PROTECTED_CREDENTIAL_SOURCE_INVALID');
    expect(getters).toBe(0);
    expect(accesses.opens).toBe(0);
    await expect(captureLocalProtectedCredentialSource({ reference: { ...reference, namespace: '' }, path: file.path }))
      .rejects.toThrow('LOCAL_PROTECTED_CREDENTIAL_SOURCE_REFERENCE_INVALID');
  });

  it('rejects actual symlink, hardlink, unsafe-mode/parent and oversized files; admits the exact 64 KiB bound', async () => {
    const file = await fixture();
    const symbolic = join(file.root, 'symbolic');
    await symlink(file.path, symbolic);
    await expect(captureLocalProtectedCredentialSource({ reference, path: symbolic })).rejects.toThrow('CAPTURE_INVALID');
    const hard = join(file.root, 'hard');
    await link(file.path, hard);
    await expect(file.capture()).rejects.toThrow('CAPTURE_INVALID');
    await rm(hard);
    await chmod(file.path, 0o640);
    await expect(file.capture()).rejects.toThrow('CAPTURE_INVALID');
    await chmod(file.path, 0o600);
    await chmod(file.root, 0o755);
    await expect(file.capture()).rejects.toThrow('CAPTURE_INVALID');
    await chmod(file.root, 0o700);
    const large = await fixture(Buffer.alloc(64 * 1024 + 1, 0x61));
    await expect(large.capture()).rejects.toThrow('CAPTURE_INVALID');
    const exact = await fixture(Buffer.alloc(64 * 1024, 0x61));
    expect((await readLocalProtectedCredentialSource(await exact.capture(), async () => {})).length).toBe(64 * 1024);
  });

  it('refuses equal-byte inode replacement and permission drift before reading a credential', async () => {
    const file = await fixture();
    const source = await file.capture();
    const replacement = join(file.root, 'replacement');
    await writeFile(replacement, 'inert-private-value', { mode: 0o600, flag: 'wx' });
    await rename(replacement, file.path);
    await expect(assertLocalProtectedCredentialSource(source)).rejects.toThrow('CHANGED');
    resetAccesses();
    await expect(readLocalProtectedCredentialSource(source, async () => {})).rejects.toThrow('READ_INVALID');
    expect(accesses.reads).toBe(0);
    const current = await file.capture();
    await chmod(file.path, 0o640);
    resetAccesses();
    await expect(readLocalProtectedCredentialSource(current, async () => {})).rejects.toThrow('READ_INVALID');
    expect(accesses.reads).toBe(0);
    expect(await readFile(file.path, 'utf8')).toBe('inert-private-value');
  });

  it('preserves original and falsy fence errors, reads nothing after early loss, and closes after one-shot read-time loss', async () => {
    const file = await fixture();
    const source = await file.capture();
    for (const cause of [new Error('neutral fence loss'), undefined, null, false, 0, '']) {
      resetAccesses();
      let checks = 0;
      const actual = await rejection(readLocalProtectedCredentialSource(source, async () => { checks += 1; throw cause; }));
      expect(Object.is(actual, cause)).toBe(true);
      expect(checks).toBe(1);
      expect(accesses.opens).toBe(0);
      expect(accesses.reads).toBe(0);
    }
    resetAccesses();
    const lost = new Error('neutral one-shot currentness loss');
    let revoked = false, losses = 0;
    accesses.afterRead = async () => { revoked = true; accesses.afterRead = undefined; };
    const actual = await rejection(readLocalProtectedCredentialSource(source, async () => {
      if (revoked) { revoked = false; losses += 1; throw lost; }
    }));
    expect(actual).toBe(lost);
    expect(losses).toBe(1);
    expect(accesses.reads).toBe(1);
    expect(accesses.closes).toBe(accesses.opens);
  });

  it('refuses a source replacement during awaited close before handing bytes to the root', async () => {
    const file = await fixture();
    const source = await file.capture();
    resetAccesses();
    accesses.afterClose = async () => {
      accesses.afterClose = undefined;
      const replacement = join(file.root, 'replacement');
      await writeFile(replacement, 'inert-private-value', { mode: 0o600, flag: 'wx' });
      await rename(replacement, file.path);
    };
    await expect(readLocalProtectedCredentialSource(source, async () => {})).rejects.toThrow('READ_INVALID');
    expect(accesses.reads).toBeGreaterThan(0);
    expect(accesses.closes).toBe(accesses.opens);
  });

  it('rejects an actual in-read rewrite/growth and malformed UTF-8 without rewriting, trimming or defaulting the source', async () => {
    const file = await fixture('old');
    const source = await file.capture();
    accesses.afterRead = async () => {
      accesses.afterRead = undefined;
      await writeFile(file.path, 'new', { flag: 'r+' });
    };
    await expect(readLocalProtectedCredentialSource(source, async () => {})).rejects.toThrow('READ_INVALID');
    expect(await readFile(file.path, 'utf8')).toBe('new');
    resetAccesses();
    const growth = await fixture('x');
    const small = await growth.capture();
    accesses.afterRead = async () => {
      accesses.afterRead = undefined;
      await writeFile(growth.path, Buffer.alloc(64 * 1024 + 1, 0x78), { flag: 'r+' });
    };
    await expect(readLocalProtectedCredentialSource(small, async () => {})).rejects.toThrow('READ_INVALID');
    expect((await stat(growth.path)).size).toBe(64 * 1024 + 1);
    resetAccesses();
    const invalid = await fixture(Uint8Array.from([0xc3, 0x28]));
    await expect(readLocalProtectedCredentialSource(await invalid.capture(), async () => {})).rejects.toThrow('READ_INVALID');
    const empty = await fixture('');
    expect(await readLocalProtectedCredentialSource(await empty.capture(), async () => {})).toBe('');
  });
});

it.skipIf(process.platform === 'win32').each(['capture', 'read'])('refuses an actual FIFO during %s without blocking', async operation => {
  const file = await fixture();
  const fifo = join(file.root, 'fifo-source');
  await promisify(execFile)('/usr/bin/mkfifo', ['-m', '600', fifo], { timeout: 2000 });
  const module = new URL('../src/local-protected-credential-source.ts', import.meta.url).href;
  const action = operation === 'capture'
    ? `await captureLocalProtectedCredentialSource({reference:${JSON.stringify(reference)},path:${JSON.stringify(fifo)}});`
    : `const source=await captureLocalProtectedCredentialSource({reference:${JSON.stringify(reference)},path:${JSON.stringify(file.path)}});
let replace=true; await readLocalProtectedCredentialSource(source,async()=>{if(replace){replace=false;await rename(${JSON.stringify(fifo)},${JSON.stringify(file.path)});}});`;
  const expected = operation === 'capture' ? 'LOCAL_PROTECTED_CREDENTIAL_SOURCE_CAPTURE_INVALID' : 'LOCAL_PROTECTED_CREDENTIAL_SOURCE_READ_INVALID';
  const program = `import { captureLocalProtectedCredentialSource, readLocalProtectedCredentialSource } from ${JSON.stringify(module)};
import { rename } from 'node:fs/promises';
try { ${action} process.exitCode=2; }
catch(cause) { if(cause?.message === ${JSON.stringify(expected)}) console.log('FIFO_REFUSED'); else process.exitCode=3; }`;
  const outcome = await new Promise<{ code: number | null; timedOut: boolean; output: string }>((accept, reject) => {
    const child = spawn(process.execPath, ['--experimental-strip-types', '--input-type=module', '--eval', program],
      { stdio: ['ignore', 'pipe', 'pipe'] });
    let output = '', timedOut = false;
    child.stdout.setEncoding('utf8'); child.stdout.on('data', chunk => { output += chunk; });
    child.stderr.resume();
    const timeout = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, 2000);
    child.once('error', cause => { clearTimeout(timeout); reject(cause); });
    child.once('close', code => { clearTimeout(timeout); accept({ code, timedOut, output: output.trim() }); });
  });
  expect(outcome).toEqual({ code: 0, timedOut: false, output: 'FIFO_REFUSED' });
});
