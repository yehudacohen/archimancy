// Actual Node package-directory lookup and owned filesystem metadata only.
// No package/source evaluation, hooks, compiler/emission/build, subprocess or Worker.
import {mkdtemp,mkdir,writeFile,symlink,rm,chmod,truncate,link} from 'node:fs/promises';
import {join} from 'node:path';
import { tmpdir } from 'node:os';
import {afterEach,expect,it} from 'vitest';
import {decodeCompilerExecutionFileManifest} from '../src/bundling/compiler-execution-file-seal.js';
import {observeCompilerInstallationLayout} from '../src/bundling/compiler-installation-layout.js';
const roots:string[]=[];
async function put(path:string,value:unknown){await mkdir(join(path,'..'),{recursive:true,mode:0o700});await writeFile(path,JSON.stringify(value),{mode:0o600});}
async function fixture(){const root=await mkdtemp(join(tmpdir(), 'neutral-compiler-layout-'));roots.push(root);await chmod(root,0o700);const compiler=join(root,'packages','compiler'),dep=join(root,'store','dep');await put(join(compiler,'package.json'),{name:'@archimancy/compiler',version:'1',files:['dist'],dependencies:{'neutral-dep':'1'}});await put(join(compiler,'dist','entry.js'),{never:'evaluated'});await put(join(dep,'package.json'),{name:'neutral-dep',version:'1',main:'index.js'});await writeFile(join(dep,'index.js'),'throw Error("MUST_NOT_EVALUATE");',{mode:0o600});await mkdir(join(dep,'assets'),{mode:0o700});await writeFile(join(dep,'assets','worker.js'),'throw Error("MUST_NOT_START");',{mode:0o600});await mkdir(join(root,'node_modules'),{mode:0o700});await symlink(dep,join(root,'node_modules','neutral-dep'));return {root,compiler,dep,input:{installationRoot:root,compilerPackageRoot:compiler,applicationEntrypoint:join(root,'app','entry.ts')}};}
afterEach(async()=>{for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});});
it('selects the full declared package closure and every runtime content prefix without executing package code',async()=>{const f=await fixture(),a=await observeCompilerInstallationLayout(f.input),b=await observeCompilerInstallationLayout(f.input);expect(a).toEqual(b);expect(a.executionClosureQualified).toBe(false);expect(a.packages.map(p=>p.name).sort()).toEqual(['@archimancy/compiler','neutral-dep']);expect(a.packages.find(p=>p.name==='@archimancy/compiler')?.contentRoots).toEqual([{root:join(f.compiler,'dist'),name:'@archimancy/compiler:dist',version:'1'}]);expect(a.packages.find(p=>p.name==='neutral-dep')?.contentRoots).toEqual([{root:join(f.dep,'assets'),name:'neutral-dep:assets',version:'1'}]);expect(a.metadataFiles).toContain(join(f.dep,'index.js'));expect(a.namespaceCount).toBeGreaterThan(0);});
it('binds package metadata, root-member identities and namespace member additions',async()=>{const f=await fixture(),a=await observeCompilerInstallationLayout(f.input);await writeFile(join(f.dep,'index.js'),'export const modified=1;');const b=await observeCompilerInstallationLayout(f.input);expect(b.digest).not.toBe(a.digest);await symlink('/neutral/must-not-follow',join(f.root,'node_modules','unselected'));const c=await observeCompilerInstallationLayout(f.input);expect(c.digest).not.toBe(b.digest);expect(c.packages).toEqual(b.packages);});
it('hashes the undeclared node_modules alias as link text without following it',async()=>{const f=await fixture();await symlink('/neutral/must-not-follow',join(f.root,'node_modules','node_modules'));expect((await observeCompilerInstallationLayout(f.input)).packages).toHaveLength(2);});
it('refuses an explicit node_modules dependency before resolving the undeclared alias',async()=>{const f=await fixture();await put(join(f.compiler,'package.json'),{name:'@archimancy/compiler',version:'1',files:['dist'],dependencies:{node_modules:'1'}});await expect(observeCompilerInstallationLayout(f.input)).rejects.toThrow('check=dependency');});
it('refuses foreign package links/app overlap and binds metadata modes to the digest',async()=>{const f=await fixture(),outside=await fixture();await rm(join(f.root,'node_modules','neutral-dep'));await symlink(outside.dep,join(f.root,'node_modules','neutral-dep'));await expect(observeCompilerInstallationLayout(f.input)).rejects.toThrow('check=root');await rm(join(f.root,'node_modules','neutral-dep'));await symlink(f.dep,join(f.root,'node_modules','neutral-dep'));const before=await observeCompilerInstallationLayout(f.input);await chmod(join(f.dep,'package.json'),0o666);expect((await observeCompilerInstallationLayout(f.input)).digest).not.toBe(before.digest);await chmod(join(f.dep,'package.json'),0o600);await expect(observeCompilerInstallationLayout({...f.input,applicationEntrypoint:join(f.dep,'authored.ts')})).rejects.toThrow('check=application-overlap');});
it('requires complete published workspace dist contract and required dependencies',async()=>{const f=await fixture();await put(join(f.compiler,'package.json'),{name:'@archimancy/compiler',version:'1',files:['dist','unknown'],dependencies:{'neutral-dep':'1'}});await expect(observeCompilerInstallationLayout(f.input)).rejects.toThrow('check=workspace-files');await put(join(f.compiler,'package.json'),{name:'@archimancy/compiler',version:'1',files:['dist'],dependencies:{'neutral-missing':'1'}});await expect(observeCompilerInstallationLayout(f.input)).rejects.toThrow('check=dependency');});
it('records absent optional/peer namespaces without granting their later loads membership',async()=>{const f=await fixture();await put(join(f.compiler,'package.json'),{name:'@archimancy/compiler',version:'1',files:['dist'],optionalDependencies:{'neutral-optional':'1'},peerDependencies:{'neutral-peer':'1'}});const result=await observeCompilerInstallationLayout(f.input);expect(result.packages).toHaveLength(1);expect(result.packages[0]?.name).toBe('@archimancy/compiler');});

it('observes unselected large root members as metadata without expanding executable byte limits',async()=>{
 const f=await fixture(),sizes=[64*1024*1024,64*1024*1024,64*1024*1024,64*1024*1024,1];
 const members=sizes.map((bytes,index)=>({path:`store/dep/neutral-large-payload-${index}`,bytes,sha256:'sha256:'+'a'.repeat(64),module:false}));
 // The same aggregate exceeds256MiB by one byte, but every sparse member
 // fits the existing64MiB per-file source-QA fence. No payload is read here.
 for(const member of members){const path=join(f.root,member.path);await writeFile(path,'',{mode:0o600});await truncate(path,member.bytes);}
 const layout=await observeCompilerInstallationLayout(f.input);
 expect(layout.executionClosureQualified).toBe(false);for(const member of members)expect(layout.metadataFiles).toContain(join(f.root,member.path));
 expect(layout.packages.find(row=>row.name==='neutral-dep')?.contentRoots).toEqual([{root:join(f.dep,'assets'),name:'neutral-dep:assets',version:'1'}]);
 // Metadata inventory is no execution grant. Exact declared member lengths
 // retain the original aggregate decoder refusal, without a body hash/read.
 expect(()=>decodeCompilerExecutionFileManifest({schema:'compiler-execution-files/v1',layoutDigest:layout.digest,files:members})).toThrow('check=capacity');
});


it('keeps a wide metadata batch complete and deterministic, and refuses a replaced root member',async()=>{
 const f=await fixture(),members=Array.from({length:64},(_,index)=>`metadata-${String(index).padStart(3,'0')}.bin`);
 // Deliberately create members out of transcript order. These are metadata,
 // not executable payloads; a scheduling change must not lose or reorder them.
 for(let index=0;index<members.length;index++){
  const name=members[(index*17)%members.length];if(!name)throw Error('FIXTURE_MEMBER_MISSING');
  await writeFile(join(f.dep,name),`never evaluated ${name}`,{mode:0o600});
 }
 const before=await observeCompilerInstallationLayout(f.input),again=await observeCompilerInstallationLayout(f.input);
 expect(again).toEqual(before);
 expect(before.metadataFiles.filter(path=>members.some(name=>path===join(f.dep,name)))).toEqual(members.map(name=>join(f.dep,name)));
 const changed=join(f.dep,'metadata-031.bin');await writeFile(changed,'changed metadata identity',{mode:0o600});
 expect((await observeCompilerInstallationLayout(f.input)).digest).not.toBe(before.digest);
 await rm(changed);await symlink('/neutral/must-not-follow',changed);
 await expect(observeCompilerInstallationLayout(f.input)).rejects.toThrow('check=link');
});

// Shared package caches hard-link package files into every installation that
// uses the same version. Another installation's link is not a layout change.
it('keeps the layout digest when another installation hard-links package metadata', async () => {
  const f = await fixture(), other = await mkdtemp(join(tmpdir(), 'neutral-other-installation-')); roots.push(other);
  const before = await observeCompilerInstallationLayout(f.input);
  await link(join(f.dep, 'package.json'), join(other, 'package.json'));
  expect((await observeCompilerInstallationLayout(f.input)).digest).toBe(before.digest);
  await rm(join(other, 'package.json'));
  expect((await observeCompilerInstallationLayout(f.input)).digest).toBe(before.digest);
});
