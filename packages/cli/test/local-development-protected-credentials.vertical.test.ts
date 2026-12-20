import { chmod, link, mkdtemp, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

const hooks = vi.hoisted((): { captureCalls:number; afterCapture:(() => Promise<void>)|undefined; closeFailure:boolean; readFailure:boolean; manifestsClosed:number } => ({captureCalls:0,afterCapture:undefined,closeFailure:false,readFailure:false,manifestsClosed:0}));
vi.mock('node:fs/promises',async importOriginal=>{
  const actual=await importOriginal<typeof import('node:fs/promises')>();
  return {...actual,async open(...args:Parameters<typeof actual.open>){
    const handle=await actual.open(...args);
    if(typeof args[0]!=='string'||!args[0].endsWith('/sources.json'))return handle;
    return new Proxy(handle,{get(target,key){
      if(key==='close')return async()=>{await target.close();hooks.manifestsClosed++;if(hooks.closeFailure)throw new Error('NEUTRAL_CLOSE_FAILURE');};
      if(key==='read')return async(...parameters:unknown[])=>{const value=await Reflect.apply(target.read,target,parameters);if(hooks.readFailure)throw new Error('NEUTRAL_READ_FAILURE');return value;};
      const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
    }});
  }};
});
vi.mock('@archimancy/server/local-native-operation-api',async()=>{
  // static-import-exception: The neutral test uses genuine source metadata issuance without constructing an API controller.
  const {captureLocalProtectedCredentialSource}=await import('@archimancy/deployment-alchemy/local-postgres');
  return {async captureApiLocalNativeProtectedCredentialSource(input:Parameters<typeof captureLocalProtectedCredentialSource>[0]){
    hooks.captureCalls++;const source=await captureLocalProtectedCredentialSource(input);await hooks.afterCapture?.();return source;
  }};
});
import { assertLocalProtectedCredentialSource, localProtectedCredentialSourceMetadata } from '@archimancy/deployment-alchemy/local-postgres';
import { captureLocalDevelopmentProtectedCredentialSources } from '../src/local-development-protected-credentials.js';
const roots:string[]=[];
afterEach(async()=>{hooks.captureCalls=0;hooks.afterCapture=undefined;hooks.closeFailure=false;hooks.readFailure=false;hooks.manifestsClosed=0;for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
async function fixture(){
  const root=await realpath(await mkdtemp(join(tmpdir(),'neutral-cli-protected-')));roots.push(root);await chmod(root,0o700);
  const source=join(root,'token');await writeFile(source,'neutral-private-value',{mode:0o600});
  const reference={apiVersion:'v1',kind:'Secret',namespace:'neutral-system',name:'neutral-provider',key:'token'};
  const value={apiVersion:'archimancy.localProtectedCredentialSources/v1alpha1',profile:'local',sources:[{reference,path:source}]};
  const path=join(root,'sources.json');await writeFile(path,JSON.stringify(value),{mode:0o600});return{root,source,reference,value,path};
}
it('captures genuine original nominal sources without copying or exposing the protected body',async()=>{
  const f=await fixture(),sources=await captureLocalDevelopmentProtectedCredentialSources({path:f.path,profile:'local'});
  expect(sources).toHaveLength(1);expect(Object.isFrozen(sources)).toBe(true);expect(localProtectedCredentialSourceMetadata(sources[0])).toBe(sources[0]);
  expect(sources[0]?.reference).toEqual(f.reference);expect(sources[0]?.identity.path).toBe(f.source);
  expect(JSON.stringify(sources)).not.toContain('neutral-private-value');expect(await readFile(f.source,'utf8')).toBe('neutral-private-value');
});
it('binds the already selected profile before any source capture',async()=>{const f=await fixture();await expect(captureLocalDevelopmentProtectedCredentialSources({path:f.path,profile:'production'})).rejects.toThrow('MANIFEST_INVALID');expect(hooks.captureCalls).toBe(0);});
it.each(['unknown-field','credential-value','duplicate-reference','duplicate-path','relative-source','unknown-reference-field','bad-reference','empty-set','oversized-set','wrong-version'])(
  'refuses the complete manifest before capture: %s',async kind=>{
    const f=await fixture();let value:unknown=f.value;
    if(kind==='unknown-field')value={...f.value,unknown:true};
    if(kind==='credential-value')value={...f.value,sources:[{...f.value.sources[0],value:'NEVER_A_SOURCE'}]};
    if(kind==='duplicate-reference')value={...f.value,sources:[...f.value.sources,{...f.value.sources[0],path:join(f.root,'other')}]};
    if(kind==='duplicate-path')value={...f.value,sources:[...f.value.sources,{path:f.source,reference:{...f.reference,key:'other'}}]};
    if(kind==='relative-source')value={...f.value,sources:[{reference:f.reference,path:'token'}]};
    if(kind==='unknown-reference-field')value={...f.value,sources:[{path:f.source,reference:{...f.reference,issuer:'NEVER_AUTHORITY'}}]};
    if(kind==='bad-reference')value={...f.value,sources:[{path:f.source,reference:{...f.reference,namespace:'INVALID!'}}]};
    if(kind==='empty-set')value={...f.value,sources:[]};
    if(kind==='oversized-set')value={...f.value,sources:Array.from({length:65},(_,i)=>({path:join(f.root,String(i)),reference:{...f.reference,key:String(i)}}))};
    if(kind==='wrong-version')value={...f.value,apiVersion:'unknown'};
    await writeFile(f.path,JSON.stringify(value));await expect(captureLocalDevelopmentProtectedCredentialSources({path:f.path,profile:'local'})).rejects.toThrow('MANIFEST_INVALID');expect(hooks.captureCalls).toBe(0);
  });
it.each([0o644,0o666,0o777])('refuses writable/nonprivate manifest mode %s',async mode=>{const f=await fixture();await chmod(f.path,mode);await expect(captureLocalDevelopmentProtectedCredentialSources({path:f.path,profile:'local'})).rejects.toThrow('MANIFEST_INVALID');expect(hooks.captureCalls).toBe(0);});
it('refuses a symlink or multiply-linked manifest without changing original files',async()=>{
  const f=await fixture(),alias=join(f.root,'alias.json');await symlink(f.path,alias);
  await expect(captureLocalDevelopmentProtectedCredentialSources({path:alias,profile:'local'})).rejects.toThrow('MANIFEST_INVALID');await rm(alias);
  await link(f.path,alias);await expect(captureLocalDevelopmentProtectedCredentialSources({path:f.path,profile:'local'})).rejects.toThrow('MANIFEST_INVALID');expect(hooks.captureCalls).toBe(0);
});
it('refuses a nonprivate parent',async()=>{const f=await fixture();await chmod(f.root,0o755);await expect(captureLocalDevelopmentProtectedCredentialSources({path:f.path,profile:'local'})).rejects.toThrow('MANIFEST_INVALID');expect(hooks.captureCalls).toBe(0);});
it('refuses malformed UTF-8/JSON and an oversized manifest before capture',async()=>{
  const f=await fixture();for(const body of [Buffer.from([0xff]),Buffer.from('{'),Buffer.alloc(1024*1024+1,32)]){
    await writeFile(f.path,body);await expect(captureLocalDevelopmentProtectedCredentialSources({path:f.path,profile:'local'})).rejects.toThrow('MANIFEST_INVALID');
  }expect(hooks.captureCalls).toBe(0);
});
it('retains existing protected-file custody refusal rather than repairing permissions',async()=>{const f=await fixture();await chmod(f.source,0o644);await expect(captureLocalDevelopmentProtectedCredentialSources({path:f.path,profile:'local'})).rejects.toThrow('SOURCE_REFUSED');expect(hooks.captureCalls).toBe(1);});
it('withholds every captured source when the manifest changes during an awaited capture',async()=>{
  const f=await fixture();hooks.afterCapture=()=>writeFile(f.path,JSON.stringify({...f.value,profile:'other'}));
  await expect(captureLocalDevelopmentProtectedCredentialSources({path:f.path,profile:'local'})).rejects.toThrow('MANIFEST_CHANGED');expect(hooks.captureCalls).toBe(1);
});
it('never treats an env-file name as the nonsecret manifest role',async()=>{const f=await fixture();await expect(captureLocalDevelopmentProtectedCredentialSources({path:join(f.root,'.env.local'),profile:'local'})).rejects.toThrow('MANIFEST_INVALID');expect(hooks.captureCalls).toBe(0);});


it('rejects a full manifest read followed by read failure and awaits its descriptor close',async()=>{
  const f=await fixture();hooks.readFailure=true;
  await expect(captureLocalDevelopmentProtectedCredentialSources({path:f.path,profile:'local'})).rejects.toThrow('MANIFEST_INVALID');
  expect(hooks.captureCalls).toBe(0);expect(hooks.manifestsClosed).toBe(1);
});
it('does not publish captured sources when manifest close reports failure after real close',async()=>{
  const f=await fixture();hooks.closeFailure=true;
  await expect(captureLocalDevelopmentProtectedCredentialSources({path:f.path,profile:'local'})).rejects.toThrow('MANIFEST_CLOSE_FAILED');
  expect(hooks.captureCalls).toBe(1);expect(hooks.manifestsClosed).toBe(1);
});
it('withholds sources if the named manifest is replaced during a capture',async()=>{
  const f=await fixture();hooks.afterCapture=async()=>{await rename(f.path,join(f.root,'old-sources.json'));await writeFile(f.path,JSON.stringify(f.value),{mode:0o600});};
  await expect(captureLocalDevelopmentProtectedCredentialSources({path:f.path,profile:'local'})).rejects.toThrow('MANIFEST_CHANGED');expect(hooks.manifestsClosed).toBe(1);
});
it('preserves existing source revalidation after metadata capture rather than copying custody',async()=>{
  const f=await fixture(),sources=await captureLocalDevelopmentProtectedCredentialSources({path:f.path,profile:'local'});
  await writeFile(f.source,'changed-neutral-value');await expect(assertLocalProtectedCredentialSource(sources[0])).rejects.toThrow('CHANGED');
});
it('does not begin manifest/source work after cancellation',async()=>{
  const f=await fixture(),abort=new AbortController();abort.abort();
  await expect(captureLocalDevelopmentProtectedCredentialSources({path:f.path,profile:'local',signal:abort.signal})).rejects.toThrow('CANCELLED');
  expect(hooks.captureCalls).toBe(0);expect(hooks.manifestsClosed).toBe(0);
});
it('joins the original capture then stops before another source when cancelled',async()=>{
  const f=await fixture(),abort=new AbortController();const second=join(f.root,'second');await writeFile(second,'neutral-second',{mode:0o600});
  await writeFile(f.path,JSON.stringify({...f.value,sources:[...f.value.sources,{path:second,reference:{...f.reference,key:'second'}}]}));hooks.afterCapture=async()=>{abort.abort();};
  await expect(captureLocalDevelopmentProtectedCredentialSources({path:f.path,profile:'local',signal:abort.signal})).rejects.toThrow('CANCELLED');
  expect(hooks.captureCalls).toBe(1);expect(hooks.manifestsClosed).toBe(1);
});


it('refuses a manifest whose actual owner differs from the current host identity',async()=>{
  const f=await fixture(),uid=process.getuid?.();if(uid===undefined)throw new Error('Expected POSIX fixture');
  const observed=vi.spyOn(process,'getuid').mockReturnValue(uid+1);
  try{await expect(captureLocalDevelopmentProtectedCredentialSources({path:f.path,profile:'local'})).rejects.toThrow('MANIFEST_INVALID');expect(hooks.captureCalls).toBe(0);}finally{observed.mockRestore();}
});
