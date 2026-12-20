// Descriptor-only fixture: no hook, process, Worker, package body or provider.
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,writeFile,rm,chmod} from 'node:fs/promises';
import {join} from 'node:path';
import { tmpdir } from 'node:os';
import {afterEach,expect,it,vi} from 'vitest';
const control=vi.hoisted(()=>({directory:'',prefix:'',gate:Promise.resolve(),entered:()=>{},calls:0,opens:0}));
vi.mock('node:fs/promises',async original=>{
 const fs=await original<typeof import('node:fs/promises')>();
 return {...fs,lstat:async(...args:Parameters<typeof fs.lstat>)=>{if(String(args[0])===control.directory){control.calls++;control.entered();await control.gate;}return fs.lstat(...args);},
  open:async(...args:Parameters<typeof fs.open>)=>{if(control.prefix&&String(args[0]).startsWith(control.prefix))control.opens++;return fs.open(...args);}};
});
import {captureCompilerExecutionFileSeal} from '../src/bundling/compiler-execution-file-seal.js';
const roots:string[]=[];function held(){let release:()=>void=()=>{};const promise=new Promise<void>(yes=>{release=yes;});return {promise,release};}
afterEach(async()=>{control.directory='';control.prefix='';control.gate=Promise.resolve();for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
async function fixture(){const root=await mkdtemp(join(tmpdir(), 'neutral-seal-parent-'));roots.push(root);await chmod(root,0o700);const directory=join(root,'dist');await mkdir(directory,{mode:0o700});const files=[];
 for(let index=0;index<8;index++){const path=`dist/member-${index}.js`,bytes=`export const value=${index};`;await writeFile(join(root,path),bytes,{mode:0o600});files.push({path,bytes:Buffer.byteLength(bytes),sha256:`sha256:${createHash('sha256').update(bytes).digest('hex')}`,module:true});}
 return {root,directory,manifest:{schema:'compiler-execution-files/v1',layoutDigest:`sha256:${'a'.repeat(64)}`,files}};
}
it('awaits one shared ancestor chain before any member open and repeats it each round',async()=>{
 const f=await fixture(),gate=held(),entered=held();control.directory=f.directory;control.prefix=`${f.directory}/`;control.gate=gate.promise;control.entered=entered.release;control.calls=0;control.opens=0;
 const pending=captureCompilerExecutionFileSeal(f.root,f.manifest);await entered.promise;await new Promise<void>(yes=>setImmediate(yes));expect(control.calls).toBe(1);expect(control.opens).toBe(0);gate.release();
 const owner=await pending;
 try {
  // The second round rechecks parents and stamps without reopening unchanged single-link files.
  expect(control.calls).toBe(2); expect(control.opens).toBe(8);
  await owner.assertCurrent();
  expect(control.calls).toBe(3); expect(control.opens).toBe(8);
  // A same-length write must force a rehash and permanently invalidate the seal.
  await writeFile(join(f.directory,'member-0.js'),'export const value=9;');
  await expect(owner.assertCurrent()).rejects.toThrow();
  expect(control.calls).toBe(4); expect(control.opens).toBe(9);
  await expect(owner.assertCurrent()).rejects.toThrow();
 } finally { await owner.close(); }
});
it('shares a refused ancestor without opening any member or repairing permissions',async()=>{
 const f=await fixture(),gate=held(),entered=held();control.directory=f.directory;control.prefix=`${f.directory}/`;control.gate=gate.promise;control.entered=entered.release;control.calls=0;control.opens=0;
 const pending=captureCompilerExecutionFileSeal(f.root,f.manifest);const refused=expect(pending).rejects.toThrow('check=ownership');await entered.promise;await chmod(f.directory,0o720);gate.release();await refused;expect(control.calls).toBe(1);expect(control.opens).toBe(0);
});
