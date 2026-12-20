// Inert descriptor/hash only; no hooks, package body, helper, native or provider.
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,rm,symlink,chmod,readFile,stat,utimes,link} from 'node:fs/promises';
import {join} from 'node:path';
import { tmpdir } from 'node:os';
import {afterEach,expect,it} from 'vitest';
import {captureCompilerExecutionFileSeal,decodeCompilerExecutionFileManifest} from '../src/bundling/compiler-execution-file-seal.js';
const roots:string[]=[];const sha=(bytes:string)=>`sha256:${createHash('sha256').update(bytes).digest('hex')}`;
async function fixture(){const root=await mkdtemp(join(tmpdir(), 'neutral-execution-seal-'));roots.push(root);await chmod(root,0o700);await mkdir(join(root,'dist'),{mode:0o700});const bytes='throw Error("MUST_NOT_EXECUTE");';await writeFile(join(root,'dist','entry.js'),bytes,{mode:0o600});const manifest={schema:'compiler-execution-files/v1',layoutDigest:sha('namespace'),files:[{path:'dist/entry.js',bytes:Buffer.byteLength(bytes),sha256:sha(bytes),module:true}]};return {root,manifest};}
afterEach(async()=>{for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
it('seals original bytes and exact membership, never executes them or grants closure qualification',async()=>{const f=await fixture(),owner=await captureCompilerExecutionFileSeal(f.root,f.manifest);try{expect(owner.observation()).toMatchObject({executionClosureQualified:false,files:1});expect(await owner.assertCurrent()).toBe(owner.observation().digest);expect(owner.contains(join(f.root,'dist','entry.js'))).toBe(true);expect(owner.contains(join(f.root,'dist','unknown.js'))).toBe(false);expect(owner.contains(join(f.root,'dist','..','other.js'))).toBe(false);}finally{await owner.close();}expect(owner.contains(join(f.root,'dist','entry.js'))).toBe(false);});
it.each(['bytes','mode','replace','missing','link'] as const)('refuses %s drift, sticks to the original digest and cannot grant late membership',async change=>{const f=await fixture(),owner=await captureCompilerExecutionFileSeal(f.root,f.manifest),path=join(f.root,'dist','entry.js'),original=owner.observation().digest;try{if(change==='bytes')await writeFile(path,'export const changed=1;');if(change==='mode')await chmod(path,0o666);if(change==='replace'){const bytes=await readFile(path);await rm(path);await writeFile(path,bytes,{mode:0o600});}if(change==='missing')await rm(path);if(change==='link'){await rm(path);await symlink('/neutral/must-not-follow',path);}await expect(owner.assertCurrent()).rejects.toThrow('check=changed');expect(owner.contains(path)).toBe(false);expect(owner.observation().digest).toBe(original);await expect(owner.assertCurrent()).rejects.toThrow('check=changed');}finally{await owner.close();}});
it('never takes a warm replacement digest and joins reproof on close',async()=>{const f=await fixture(),owner=await captureCompilerExecutionFileSeal(f.root,f.manifest);const checking=owner.assertCurrent();await expect(owner.assertCurrent()).rejects.toThrow('check=busy');const closing=owner.close();await expect(checking).rejects.toThrow('check=changed');await closing;await expect(owner.assertCurrent()).rejects.toThrow('check=closed');});
it.each(['../escape.js','dist/../escape.js','dist//entry.js','.env','dist/.env.local','/absolute','dist\\entry.js'] as const)('refuses unsafe manifest path %s',async path=>{const f=await fixture();expect(()=>decodeCompilerExecutionFileManifest({...f.manifest,files:[{...f.manifest.files[0],path}]})).toThrow('check=input');});
it('refuses duplicate/unsorted rows, oversized input and getters without invoking them',async()=>{const f=await fixture(),row=f.manifest.files[0];if(!row)throw Error('FIXTURE');expect(()=>decodeCompilerExecutionFileManifest({...f.manifest,files:[row,row]})).toThrow('check=input');expect(()=>decodeCompilerExecutionFileManifest({...f.manifest,files:[{...row,bytes:256*1024*1024+1}]})).toThrow('check=capacity');let calls=0;expect(()=>decodeCompilerExecutionFileManifest({...f.manifest,files:[{...row,get path(){calls++;throw Error('PRIVATE');}}]})).toThrow('check=input');expect(calls).toBe(0);});
it('refuses linked/writable ancestor directories without changing them',async()=>{const f=await fixture();await chmod(join(f.root,'dist'),0o720);await expect(captureCompilerExecutionFileSeal(f.root,f.manifest)).rejects.toThrow('check=ownership');});
it('requires every declared hash at initial capture; manifest content is not a successful byte proof',async()=>{const f=await fixture();await expect(captureCompilerExecutionFileSeal(f.root,{...f.manifest,files:[{...f.manifest.files[0],sha256:sha('other')}]})).rejects.toThrow('check=changed');});

it('refuses same-size body changes after the previous modification time is restored', async () => {
  const f = await fixture(), path = join(f.root, 'dist', 'entry.js');
  const original = await stat(path), owner = await captureCompilerExecutionFileSeal(f.root, f.manifest);
  try {
    const text = await readFile(path, 'utf8');
    await writeFile(path, text.replace('MUST', 'WILL'));
    await utimes(path, original.atime, original.mtime);
    await expect(owner.assertCurrent()).rejects.toThrow('check=changed');
    expect(owner.contains(path)).toBe(false);
  } finally { await owner.close(); }
});

it('keeps ordered multi-member proofs stable and refuses one late member drift',async()=>{
 const f=await fixture(),files=[];for(let index=0;index<24;index++){const path=`dist/member-${String(index).padStart(2,'0')}.js`,bytes=`export const member=${index};`;await writeFile(join(f.root,path),bytes,{mode:0o600});files.push({path,bytes:Buffer.byteLength(bytes),sha256:sha(bytes),module:true});}
 const owner=await captureCompilerExecutionFileSeal(f.root,{...f.manifest,files});try{const digest=owner.observation().digest;expect(await owner.assertCurrent()).toBe(digest);expect(await owner.assertCurrent()).toBe(digest);await writeFile(join(f.root,'dist/member-23.js'),'export const member=99;');await expect(owner.assertCurrent()).rejects.toThrow('check=changed');expect(owner.observation().digest).toBe(digest);expect(owner.contains(join(f.root,'dist/member-00.js'))).toBe(false);}finally{await owner.close();}
});

// Smaller allocations must preserve zero-length and multi-read file proofs.
it.each([0,1,65535,65536,65537,1048576])('hashes every byte at the %i-byte read boundary and refuses last-byte drift',async size=>{
 const f=await fixture(),path=join(f.root,'dist','entry.js'),bytes=Buffer.alloc(size,97),original=f.manifest.files[0];if(!original)throw Error('FIXTURE');
 await writeFile(path,bytes,{mode:0o600});
 const manifest={...f.manifest,files:[{...original,bytes:size,sha256:`sha256:${createHash('sha256').update(bytes).digest('hex')}`}]};
 const owner=await captureCompilerExecutionFileSeal(f.root,manifest);
 try{const digest=owner.observation().digest;expect(owner.matchesObservedBytes(path,bytes)).toBe(true);expect(await owner.assertCurrent()).toBe(digest);
  const changed=size?Buffer.from(bytes):Buffer.from([98]);if(size)changed[size-1]=98;await writeFile(path,changed,{mode:0o600});
  await expect(owner.assertCurrent()).rejects.toThrow('check=changed');expect(owner.observation().digest).toBe(digest);expect(owner.contains(path)).toBe(false);
 }finally{await owner.close();}
});

// A shared package cache hard-links the same inode into every installation
// that uses the package version. Another installation linking or unlinking it
// changes link count and ctime without changing a byte.
it('keeps the same digest when another installation hard-links a sealed file', async () => {
  const f = await fixture(), path = join(f.root, 'dist', 'entry.js');
  const other = await mkdtemp(join(tmpdir(), 'neutral-other-installation-')); roots.push(other);
  const owner = await captureCompilerExecutionFileSeal(f.root, f.manifest);
  try {
    const digest = owner.observation().digest;
    await link(path, join(other, 'entry.js'));
    await expect(owner.assertCurrent()).resolves.toBe(digest);
    // An independent capture (for example a fresh compiler process) agrees.
    const fresh = await captureCompilerExecutionFileSeal(f.root, f.manifest);
    try { expect(fresh.observation().digest).toBe(digest); } finally { await fresh.close(); }
    await rm(join(other, 'entry.js'));
    await expect(owner.assertCurrent()).resolves.toBe(digest);
  } finally { await owner.close(); }
});
