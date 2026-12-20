// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Only owned neutral scratch; no subprocess, installed/vendor/package-manager,
// runtime authority or real dotenv contents. Fault hooks affect this test only.
import * as fs from 'node:fs/promises';
import {constants} from 'node:fs';
import {join} from 'node:path';
import { tmpdir } from 'node:os';
import {afterEach,expect,it,vi} from 'vitest';
const faults=vi.hoisted(()=>({afterMkdir:undefined as undefined|((path:string)=>Promise<void>),afterOpendir:undefined as undefined|((path:string)=>Promise<void>),omitExclusiveFor:undefined as string|undefined}));
vi.mock('node:fs/promises',async original=>{const actual=await original<typeof import('node:fs/promises')>();return {...actual,
 mkdir:async(...args:Parameters<typeof actual.mkdir>)=>{const value=await actual.mkdir(...args);if(typeof args[0]==='string')await faults.afterMkdir?.(args[0]);return value;},
 opendir:async(...args:Parameters<typeof actual.opendir>)=>{const value=await actual.opendir(...args);if(typeof args[0]==='string')await faults.afterOpendir?.(args[0]);return value;},
 open:async(...args:Parameters<typeof actual.open>)=>{const [path,flags,mode]=args;return actual.open(path,typeof flags==='number'&&path===faults.omitExclusiveFor?flags&~constants.O_EXCL:flags,mode);},
};});
import {copyNewPublicPackageFile,copyNewPublicPackageTree,writeNewPublicPackageFile,assertPublishableDistModes,assertPublishableManifestMode} from '../../../scripts/publishable-package-modes.mjs';
const roots:string[]=[];
async function fixture(){const root=await fs.mkdtemp(join(tmpdir(), 'neutral-public-package-mode-'));roots.push(root);const source=join(root,'source'),destination=join(root,'dist');await fs.mkdir(source,{mode:0o700});return{root,source,destination};}
afterEach(async()=>{faults.afterMkdir=undefined;faults.afterOpendir=undefined;faults.omitExclusiveFor=undefined;for(const root of roots.splice(0))await fs.rm(root,{recursive:true,force:true});});
it('creates0644 public files under077 with unchanged bytes and ambient umask',async()=>{
 const mask=process.umask(0o077);try{const f=await fixture();await fs.writeFile(join(f.source,'index.js'),'never evaluated',{mode:0o600});
  await copyNewPublicPackageTree('core',f.source,f.destination);await assertPublishableDistModes('core',f.destination);
  expect((await fs.lstat(join(f.destination,'index.js'))).mode&0o777).toBe(0o644);expect(await fs.readFile(join(f.destination,'index.js'),'utf8')).toBe('never evaluated');expect(process.umask()).toBe(0o077);
 }finally{process.umask(mask);}
});
it('gives0755 only to declared package bins',async()=>{for(const name of ['cli','create-archimancy','dev','core']){const f=await fixture();await fs.writeFile(join(f.source,'bin.js'),'not executed',{mode:0o600});await copyNewPublicPackageTree(name,f.source,f.destination);expect((await fs.lstat(join(f.destination,'bin.js'))).mode&0o777).toBe(name==='core'?0o644:0o755);}});
it('refuses existing outputs instead of repairing them',async()=>{const f=await fixture();await fs.mkdir(f.destination,{mode:0o700});const file=join(f.destination,'index.js');await fs.writeFile(file,'private neutral marker',{mode:0o600});await expect(writeNewPublicPackageFile(file,Buffer.from('public'))).rejects.toThrow('check=exists');expect((await fs.lstat(file)).mode&0o777).toBe(0o600);expect(await fs.readFile(file,'utf8')).toBe('private neutral marker');});
it('refuses replacement between mkdir and its first observation without changing replacement members',async()=>{
 const f=await fixture(),replacement=join(f.root,'replacement');await fs.mkdir(replacement,{mode:0o700});await fs.writeFile(join(replacement,'index.js'),'private neutral marker',{mode:0o600});await fs.writeFile(join(f.source,'index.js'),'public',{mode:0o600});
 faults.afterMkdir=async path=>{if(path!==f.destination)return;faults.afterMkdir=undefined;await fs.rename(f.destination,join(f.root,'created-preserved'));await fs.rename(replacement,f.destination);};
 await expect(copyNewPublicPackageTree('core',f.source,f.destination)).rejects.toThrow('check=exists');expect((await fs.lstat(join(f.destination,'index.js'))).mode&0o777).toBe(0o600);expect(await fs.readFile(join(f.destination,'index.js'),'utf8')).toBe('private neutral marker');
});
async function lateReplacement(omit=false){
 const f=await fixture(),replacement=join(f.root,'replacement');await fs.mkdir(replacement,{mode:0o700});await fs.writeFile(join(replacement,'index.js'),'',{mode:0o600});await fs.writeFile(join(f.source,'index.js'),'public',{mode:0o600});
 if(omit)faults.omitExclusiveFor=join(f.destination,'index.js');
 faults.afterOpendir=async path=>{if(path!==f.source)return;faults.afterOpendir=undefined;await fs.rename(f.destination,join(f.root,'created-preserved'));await fs.rename(replacement,f.destination);};
 return f;
}
it('refuses a late ancestor replacement before chmod of its pre-existing member',async()=>{const f=await lateReplacement();await expect(copyNewPublicPackageTree('core',f.source,f.destination)).rejects.toThrow('check=exists');expect((await fs.lstat(join(f.destination,'index.js'))).mode&0o777).toBe(0o600);expect(await fs.readFile(join(f.destination,'index.js'),'utf8')).toBe('');});
it('has a real EXCL-removal control for that late replacement',async()=>{const f=await lateReplacement(true);await expect(copyNewPublicPackageTree('core',f.source,f.destination)).rejects.toThrow('check=changed');expect((await fs.lstat(join(f.destination,'index.js'))).mode&0o777).toBe(0o644);expect(await fs.readFile(join(f.destination,'index.js'),'utf8')).toBe('public');});
it.each(['symlink','hardlink'] as const)('does not chmod an existing %s destination',async kind=>{const f=await fixture(),outside=join(f.root,'outside.js'),file=join(f.destination,'index.js');await fs.mkdir(f.destination,{mode:0o700});await fs.writeFile(outside,'private neutral marker',{mode:0o600});await fs.writeFile(join(f.source,'index.js'),'public',{mode:0o600});if(kind==='symlink')await fs.symlink(outside,file);else await fs.link(outside,file);await expect(copyNewPublicPackageFile('core',join(f.source,'index.js'),file,'index.js')).rejects.toThrow('check=exists');expect((await fs.lstat(outside)).mode&0o777).toBe(0o600);});
it('refuses writable and linked source members without reading their payload',async()=>{const f=await fixture(),file=join(f.source,'index.js');await fs.writeFile(file,'neutral',{mode:0o600});await fs.chmod(file,0o666);await expect(copyNewPublicPackageTree('core',f.source,f.destination)).rejects.toThrow('check=ownership');});
it('pre-pack checking is read-only and refuses0600 public output',async()=>{const f=await fixture();await fs.writeFile(join(f.source,'index.js'),'neutral',{mode:0o600});await expect(assertPublishableDistModes('core',f.source)).rejects.toThrow('check=member');expect((await fs.lstat(join(f.source,'index.js'))).mode&0o777).toBe(0o600);});
it('requires the source manifest to match the normal installed public mode',async()=>{
 const {source,destination}=await fixture();
 const body=Buffer.from('{"name":"neutral-package","version":"0.0.0"}');
 const privateManifest=join(source,'package.json');
 await fs.writeFile(privateManifest,body,{mode:0o600});
 await expect(assertPublishableManifestMode(source)).rejects.toThrow('check=manifest');
 expect((await fs.lstat(privateManifest)).mode&0o777).toBe(0o600);
 await fs.mkdir(destination,{mode:0o700});
 await writeNewPublicPackageFile(join(destination,'package.json'),body);
 await expect(assertPublishableManifestMode(destination)).resolves.toBeUndefined();
});
it('refuses unknown private names before copying their body',async()=>{const f=await fixture();await fs.writeFile(join(f.source,'.env'),'neutral unread fixture',{mode:0o600});await expect(copyNewPublicPackageTree('core',f.source,f.destination)).rejects.toThrow('check=private');});
it('copies only the two declared public scaffold files opaquely',async()=>{const f=await fixture();for(const group of ['product','research']){const path=join(f.source,'templates',group);await fs.mkdir(path,{recursive:true,mode:0o700});await fs.writeFile(join(path,'.env.example'),'neutral uninspected copy fixture',{mode:0o600});}await copyNewPublicPackageTree('start-agentic',f.source,f.destination);await assertPublishableDistModes('start-agentic',f.destination);for(const group of ['product','research'])expect((await fs.lstat(join(f.destination,'templates',group,'.env.example'))).mode&0o777).toBe(0o644);});
