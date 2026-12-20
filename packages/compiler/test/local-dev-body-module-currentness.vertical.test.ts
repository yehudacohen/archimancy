// Real owned temporary files/descriptors and maintained bounded reader. Only
// the byte-read interleaving is injected; no child, provider or app execution.
import { createHash } from 'node:crypto';
import { link, mkdir, readFile, rename, stat, symlink, unlink, utimes, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { captureLocalDevBodyModuleBaseline, observeLocalDevBodyModuleBaseline, observeLocalDevBodyModuleCurrent } from '../src/pipeline/local-dev-body-module-currentness.js';
import { maximumLocalDevModuleBytes } from '../src/pipeline/local-dev-body-source-tracker.js';
import { localDevQueryBodySource, withPreparedLocalDevQueryBody } from '../src/pipeline/local-dev-query-body.js';
import { localDevQueryBodyFixture } from './fixtures/local-dev-query-body.js';

const control = vi.hoisted(() => {
  const value: { afterRead: (() => Promise<void>) | undefined } = { afterRead: undefined }; return value;
});
vi.mock('../src/bundling/artifact-cache-wire.js', async original => {
  const actual = await original<typeof import('../src/bundling/artifact-cache-wire.js')>();
  return { ...actual, visitArtifactCacheWire: async (expected: number, maximum: number,
    read: Parameters<typeof actual.visitArtifactCacheWire>[2], consume: Parameters<typeof actual.visitArtifactCacheWire>[3]) =>
    actual.visitArtifactCacheWire(expected, maximum, async (buffer, length) => {
      const count = await read(buffer, length), hook = control.afterRead; control.afterRead = undefined;
      await hook?.(); return count;
    }, consume) };
});
afterEach(() => { control.afterRead = undefined; vi.restoreAllMocks(); });

it('observes only the nominal candidate module without importing its throwing initializer or exposing bytes as authority', async () => {
  const f = await localDevQueryBodyFixture();
  try {
    const observed = await observeLocalDevBodyModuleCurrent(f.candidate);
    expect(observed.realPath).toBe(f.file); expect(observed.inode).toBeGreaterThan(0); expect(Object.isFrozen(observed)).toBe(true);
    expect(observed).not.toHaveProperty('eligible'); expect(observed).not.toHaveProperty('source'); expect(observed).not.toHaveProperty('authority');
    await expect(observeLocalDevBodyModuleCurrent({ ...f.candidate })).rejects.toThrow(/^LOCAL_DEV_BODY_MODULE_CHECKPOINT_REQUIRED check=candidate$/u);
  } finally { await f.close(); }
});

it('refuses changed raw bytes before any producer preparation starts, with a closed value-free diagnostic', async () => {
  const f = await localDevQueryBodyFixture();
  try {
    await writeFile(f.file, (await readFile(f.file, 'utf8')).replace('+ 2', '+ 3'));
    let entered = false;
    const failure = await withPreparedLocalDevQueryBody(f.prepared, async () => { entered = true; }).then(() => undefined, cause => cause);
    expect(failure).toBeInstanceOf(Error); expect(failure.message).toBe('LOCAL_DEV_BODY_MODULE_CHECKPOINT_REQUIRED check=file-digest');
    expect(failure.cause).toBeUndefined(); expect(failure.message).not.toContain(f.file); expect(entered).toBe(false);
  } finally { await f.close(); }
});

it('refuses a change after preparation rather than returning a partial artifact set as current', async () => {
  const f = await localDevQueryBodyFixture();
  try {
    await expect(withPreparedLocalDevQueryBody(f.prepared, async () => {
      localDevQueryBodySource(f.graph, f.node, f.callback, undefined, f.gateway.id);
      await writeFile(f.file, (await readFile(f.file, 'utf8')).replace('+ 2', '+ 3'));
      return 'must-not-return';
    })).rejects.toThrow(/^LOCAL_DEV_BODY_MODULE_CHECKPOINT_REQUIRED check=file-digest$/u);
  } finally { await f.close(); }
});

it('compares descriptor and named-file identity after a deterministic same-size mutation during the real read', async () => {
  const f = await localDevQueryBodyFixture();
  try {
    const next = (await readFile(f.file, 'utf8')).replace('+ 2', '+ 3');
    control.afterRead = async () => { await writeFile(f.file, next); };
    await expect(observeLocalDevBodyModuleCurrent(f.candidate)).rejects.toThrow(/^LOCAL_DEV_BODY_MODULE_CHECKPOINT_REQUIRED check=file-currentness$/u);
  } finally { await f.close(); }
});

it('refuses same-byte file replacement across preparation, and retires the source scope before asynchronous reproof', async () => {
  const f = await localDevQueryBodyFixture();
  try {
    await expect(withPreparedLocalDevQueryBody(f.prepared, async () => {
      localDevQueryBodySource(f.graph, f.node, f.callback, undefined, f.gateway.id);
      const replacement = join(f.root, 'replacement.ts'); await writeFile(replacement, await readFile(f.file)); await rename(replacement, f.file);
    })).rejects.toThrow('LOCAL_DEV_QUERY_BODY_CHECKPOINT_REQUIRED check=module-currentness');
    // A fresh preparation can observe the same current bytes; no inode is
    // persisted as authority. Escaped async writes cannot run in post-checks.
    let release: () => void = () => {}, escaped: Promise<unknown> | undefined;
    const waiting = new Promise<void>(resolve => { release = resolve; });
    await withPreparedLocalDevQueryBody(f.prepared, async () => {
      localDevQueryBodySource(f.graph, f.node, f.callback, undefined, f.gateway.id);
      escaped = waiting.then(() => localDevQueryBodySource(f.graph, f.node, f.callback, undefined, f.gateway.id));
      control.afterRead = async () => { release(); await expect(escaped).rejects.toThrow('check=scope-closed'); };
    });
  } finally { await f.close(); }
});

it.each(['symlink', 'hardlink', 'directory', 'absent', 'oversize'])('refuses the unsupported source layout %s before reading/evaluating it', async layout => {
  const f = await localDevQueryBodyFixture();
  try {
    if (layout === 'symlink') { const target = join(f.root, 'target.ts'); await rename(f.file, target); await symlink(target, f.file); }
    if (layout === 'hardlink') await link(f.file, join(f.root, 'linked.ts'));
    if (layout === 'directory') { await unlink(f.file); await mkdir(f.file); }
    if (layout === 'absent') await unlink(f.file);
    if (layout === 'oversize') await writeFile(f.file, 'x'.repeat(maximumLocalDevModuleBytes + 1));
    const check = layout === 'absent' ? 'file-absent' : layout === 'oversize' ? 'file-size' : 'file-type';
    await expect(observeLocalDevBodyModuleCurrent(f.candidate)).rejects.toThrow(`LOCAL_DEV_BODY_MODULE_CHECKPOINT_REQUIRED check=${check}`);
  } finally { await f.close(); }
});


it('uses the same descriptor/digest checks for the fixed boot baseline without creating a body or source-closure receipt', async () => {
  const f = await localDevQueryBodyFixture();
  try {
    await writeFile(f.file, f.source);
    const digest = `sha256:${createHash('sha256').update(f.source).digest('hex')}`;
    const observed = await observeLocalDevBodyModuleBaseline(f.file, digest);
    expect(observed.realPath).toBe(f.file); expect(observed).not.toHaveProperty('authority'); expect(observed).not.toHaveProperty('candidate');
    await writeFile(f.file, f.source.replace('+ 1', '+ 2'));
    await expect(observeLocalDevBodyModuleBaseline(f.file, digest)).rejects.toThrow('check=file-digest');
    await expect(observeLocalDevBodyModuleBaseline(f.file, 'not-a-digest')).rejects.toThrow('check=candidate');
    const target = join(f.root, 'baseline-target.ts'); await rename(f.file, target); await symlink(target, f.file);
    await expect(observeLocalDevBodyModuleBaseline(f.file, digest)).rejects.toThrow('check=file-type');
  } finally { await f.close(); }
});

it('reuses only the exact verified descriptor stamp for an unchanged module', async () => {
  const f = await localDevQueryBodyFixture();
  try {
    const original = await readFile(f.file, 'utf8');
    const digest = `sha256:${createHash('sha256').update(original).digest('hex')}`;
    const verified = await observeLocalDevBodyModuleBaseline(f.file, digest);
    const read = vi.fn(async () => {});
    control.afterRead = read;
    await expect(observeLocalDevBodyModuleBaseline(f.file, digest, verified)).resolves.toEqual(verified);
    expect(read).not.toHaveBeenCalled();

    await observeLocalDevBodyModuleBaseline(f.file, digest, { ...verified });
    expect(read).toHaveBeenCalledTimes(1);

    const before = await stat(f.file);
    await writeFile(f.file, original.replace('+ 2', '+ 3'));
    await utimes(f.file, before.atime, before.mtime);
    control.afterRead = read;
    await expect(observeLocalDevBodyModuleBaseline(f.file, digest, verified)).rejects.toThrow('check=file-digest');
    expect(read).toHaveBeenCalledTimes(2);
  } finally { await f.close(); }
});


it('captures bounded baseline UTF-8 data without evaluating its throwing initializer or granting origin', async () => {
  const f = await localDevQueryBodyFixture();
  try {
    const source = await readFile(f.file,'utf8'), captured = await captureLocalDevBodyModuleBaseline(f.file);
    expect(captured).toEqual({ realPath:f.file,device:expect.any(Number),inode:expect.any(Number),source,
      sourceDigest:`sha256:${createHash('sha256').update(source).digest('hex')}` });
    expect(Object.isFrozen(captured)).toBe(true); expect(captured).not.toHaveProperty('authority');
    await expect(observeLocalDevBodyModuleBaseline(f.file,captured.sourceDigest)).resolves.toEqual({ realPath:captured.realPath,device:captured.device,inode:captured.inode });
  } finally { await f.close(); }
});
it.each(['symlink','oversize','invalid-utf8','changed-during-read'])('baseline capture refuses %s with the maintained closed checks',async mode => {
  const f = await localDevQueryBodyFixture();
  try {
    if (mode==='symlink') { const target=join(f.root,'baseline.ts'); await rename(f.file,target); await symlink(target,f.file); }
    if (mode==='oversize') await writeFile(f.file,'x'.repeat(maximumLocalDevModuleBytes+1));
    if (mode==='invalid-utf8') await writeFile(f.file,Buffer.from([0xc3,0x28]));
    if (mode==='changed-during-read') control.afterRead=async () => { await writeFile(f.file,f.source.replace('+ 1','+ 3')); };
    const check=mode==='symlink' ? 'file-type' : mode==='oversize' ? 'file-size' : mode==='invalid-utf8' ? 'file-text' : 'file-currentness';
    await expect(captureLocalDevBodyModuleBaseline(f.file)).rejects.toThrow(`LOCAL_DEV_BODY_MODULE_CHECKPOINT_REQUIRED check=${check}`);
  } finally { await f.close(); }
});

it('preserves a valid UTF-8 BOM in the captured source and its byte digest',async () => {
  const f=await localDevQueryBodyFixture();
  try {
    const source=`\uFEFF${f.source}`;await writeFile(f.file,source);
    const captured=await captureLocalDevBodyModuleBaseline(f.file);expect(captured.source).toBe(source);
    await expect(observeLocalDevBodyModuleBaseline(f.file,captured.sourceDigest)).resolves.toEqual({realPath:captured.realPath,device:captured.device,inode:captured.inode});
  } finally {await f.close();}
});

it('reuses stat-verified currentness for unchanged query candidates and still detects utimes-masked tampering', async () => {
  const f = await localDevQueryBodyFixture();
  try {
    const first = await observeLocalDevBodyModuleCurrent(f.candidate);
    const read = vi.fn(async () => {});
    control.afterRead = read;
    await expect(observeLocalDevBodyModuleCurrent(f.candidate, first)).resolves.toEqual(first);
    expect(read).not.toHaveBeenCalled();

    const before = await stat(f.file);
    const original = await readFile(f.file, 'utf8');
    await writeFile(f.file, original.replace('+ 2', '+ 4'));
    await utimes(f.file, before.atime, before.mtime);
    control.afterRead = read;
    await expect(observeLocalDevBodyModuleCurrent(f.candidate, first)).rejects.toThrow('check=file-digest');
    expect(read).toHaveBeenCalledTimes(1);
  } finally { await f.close(); }
});
