// Real neutral files and the maintained publisher; NO binary/module evaluation,
// esbuild invocation, child, loader hook, environment selection or provider.
import {afterEach,expect,it,vi} from 'vitest';
import {mkdtemp,mkdir,writeFile,readFile,lstat,chmod,rm,symlink} from 'node:fs/promises';
import {join} from 'node:path';
import {compilerFailureRootCause} from '../src/pipeline/compiler-failure-cause.js';
import {readCompilerBootstrapFailurePhase} from '../src/bundling/compiler-bootstrap-failure-phase.js';
import {createHash} from 'node:crypto';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {usesInstalledCompilerOwnedToolchain,createCompilerOwnedToolchain,createCompilerOwnedToolchainReader,createCanonicalCompilerOwnedToolchain,assertCompilerOwnedToolchainCurrentSync,retainCompilerOwnedToolchain,reproveCompilerOwnedToolchain,releaseCompilerOwnedToolchain,type CompilerOwnedToolchainUse} from '../src/bundling/compiler-owned-toolchain-artifact.js';
const state=vi.hoisted(()=>({root:'',compiler:'',publication:'',api:'',platform:'',shape:'workspace'}));
vi.mock('../src/bundling/compiler-execution-unit-location.js',()=>({fixedCompilerExecutionUnitLocation:()=>({installationRoot:state.root,compilerPackageRoot:state.compiler,portableManifestFile:state.publication,shape:state.shape})}));
vi.mock('node:module',async original=>({...await original<typeof import('node:module')>(),createRequire:()=>({resolve:(specifier:string)=>specifier==='esbuild/package.json'?join(state.api,'package.json'):specifier==='esbuild'?join(state.api,'lib/main.js'):join(state.platform,'package.json')})}));
// The fixed source contract is replaced ONLY for neutral non-executable DATA.
// No fixture hash is admitted by the production canonical contract.
vi.mock('../src/bundling/compiler-canonical-toolchain-contract.js',()=>({canonicalCompilerToolchainContract:()=>{
 const name=`@esbuild/${process.platform}-${process.arch}`,row=(value:string)=>({bytes:Buffer.byteLength(value),sha256:hash(value)});
 return {name,version:'1',apiMetadata:row(JSON.stringify({name:'esbuild',version:'1',main:'lib/main.js',optionalDependencies:{[name]:'1'}})),nativeMetadata:row(JSON.stringify({name,version:'1'})),apiProgram:row('throw new Error("TOOLCHAIN_CODE_MUST_NOT_EXECUTE");'),nativeProgram:row('NEUTRAL_NOT_AN_EXECUTABLE_BINARY')};
}}));
const hash=(bytes:string|Uint8Array)=>`sha256:${createHash('sha256').update(bytes).digest('hex')}`;
const roots:string[]=[],owners:ReturnType<typeof createCompilerOwnedToolchain>[]=[],held:CompilerOwnedToolchainUse[]=[];
async function fixture(){
 const root=await mkdtemp(join(tmpdir(), 'neutral-owned-toolchain-'));roots.push(root);await chmod(root,0o700);
 const compiler=join(root,'packages/compiler'),api=join(root,'vendor/api'),platform=join(root,'vendor/platform'),storage=join(root,'private-storage');
 for(const path of [join(compiler,'dist'),join(api,'lib'),join(platform,'bin'),storage])await mkdir(path,{recursive:true,mode:0o700});
 const name=`@esbuild/${process.platform}-${process.arch}`,apiMetadata=JSON.stringify({name:'esbuild',version:'1',main:'lib/main.js',optionalDependencies:{[name]:'1'}}),nativeMetadata=JSON.stringify({name,version:'1'}),apiSource='throw new Error("TOOLCHAIN_CODE_MUST_NOT_EXECUTE");',native='NEUTRAL_NOT_AN_EXECUTABLE_BINARY';
 await writeFile(join(api,'package.json'),apiMetadata,{mode:0o600});await writeFile(join(platform,'package.json'),nativeMetadata,{mode:0o600});await writeFile(join(api,'lib/main.js'),apiSource,{mode:0o600});
 const binary=join(platform,'bin/esbuild');await writeFile(binary,native,{mode:0o600});await chmod(binary,0o777);
 const compilerMetadata=JSON.stringify({name:'@archimancy/compiler',version:'1',dependencies:{esbuild:'1'}});await writeFile(join(compiler,'package.json'),compilerMetadata,{mode:0o600});
 const publication=join(compiler,'dist/compiler-execution-unit-portable.json');
 const value={schema:'compiler-portable-execution-files/v1',node:{version:process.versions.node,modules:process.versions.modules,v8:process.versions.v8,platform:process.platform,arch:process.arch},packages:[
  {name:'@archimancy/compiler',version:'1',metadata:[{bytes:Buffer.byteLength(compilerMetadata),sha256:hash(compilerMetadata)}],files:[]},
  {name,version:'1',metadata:[{bytes:Buffer.byteLength(nativeMetadata),sha256:hash(nativeMetadata)}],files:[{path:'bin/esbuild',bytes:Buffer.byteLength(native),sha256:hash(native),module:false}]},
  {name:'esbuild',version:'1',metadata:[{bytes:Buffer.byteLength(apiMetadata),sha256:hash(apiMetadata)}],files:[{path:'lib/main.js',bytes:Buffer.byteLength(apiSource),sha256:hash(apiSource),module:true}]},
 ]};await writeFile(publication,JSON.stringify(value),{mode:0o600});Object.assign(state,{root,compiler,api,platform,publication});
 const owner=createCompilerOwnedToolchain(storage);owners.push(owner);return {root,compiler,api,platform,storage,binary,native,publication,value,owner};
}
afterEach(async()=>{
 state.shape='workspace';vi.unstubAllEnvs();for(const use of held.splice(0))releaseCompilerOwnedToolchain(use);
 let uncertain=false;for(const owner of owners.splice(0)){try{await owner.close();}catch{uncertain=true;}}
 if(uncertain)throw Error('NEUTRAL_TOOLCHAIN_CLOSE_INCOMPLETE_FIXTURES_RETAINED');
 for(const root of roots.splice(0)){if(!root.startsWith(join(realpathSync(tmpdir()), 'neutral-owned-toolchain-')))throw Error('NEUTRAL_PREFIX_REQUIRED');await rm(root,{recursive:true,force:true});}
});
function retain(value:Parameters<typeof retainCompilerOwnedToolchain>[0]){const use=retainCompilerOwnedToolchain(value);held.push(use);return use;}
it('creates a checked private artifact from exact published binary DATA without changing or invoking its writable source',async()=>{
 const f=await fixture(),asset=await f.owner.initialize(),use=retain(asset),result=await reproveCompilerOwnedToolchain(use);
 expect(await readFile(result.executable,'utf8')).toBe(f.native);expect((await lstat(result.executable)).mode&0o777).toBe(0o755);
 expect((await lstat(f.binary)).mode&0o777).toBe(0o777);expect(await readFile(f.binary,'utf8')).toBe(f.native);
 expect(result).toMatchObject({version:'1',digest:hash(f.native)});expect(result.apiRoot).not.toBe(f.api);expect(result.apiEntrypoint).toBe(join(result.apiRoot,'lib/main.js'));expect(result.apiRoot.startsWith(f.storage+'/compiler-toolchain/')).toBe(true);expect(result.executable.startsWith(f.storage+'/compiler-toolchain/')).toBe(true);
 expect(f.owner.observation()).toEqual({state:'prepared',lost:false,activeUses:1,pendingReproofs:0,maximumUses:8,bytes:Buffer.byteLength(f.native)});
});
it('shares only the same initialization promise and nominal artifact, with no duplicate allocation',async()=>{
 const f=await fixture(),first=f.owner.initialize(),second=f.owner.initialize();expect(first).toBe(second);expect(await first).toBe(await second);expect(await f.owner.initialize()).toBe(await first);
});
it('refuses unknown source bytes before storage creation, even if its file size and name look right',async()=>{
 const f=await fixture();await writeFile(f.binary,'X'.repeat(Buffer.byteLength(f.native)));await expect(f.owner.initialize()).rejects.toThrow('check=changed');await expect(lstat(join(f.storage,'compiler-toolchain'))).rejects.toMatchObject({code:'ENOENT'});
});
it('refuses API source drift instead of issuing an artifact for unproved native/API pairing',async()=>{
 const f=await fixture();await writeFile(join(f.api,'lib/main.js'),'changed');await expect(f.owner.initialize()).rejects.toThrow('check=changed');
});
it.each(['API metadata','native metadata'])('refuses altered %s before storage creation',async member=>{
 const f=await fixture(),path=join(member==='API metadata'?f.api:f.platform,'package.json');await writeFile(path,JSON.stringify({name:member==='API metadata'?'esbuild':`@esbuild/${process.platform}-${process.arch}`,version:'2'}));
 await expect(f.owner.initialize()).rejects.toThrow('check=toolchain');await expect(lstat(join(f.storage,'compiler-toolchain'))).rejects.toMatchObject({code:'ENOENT'});
});
it('refuses a new vendor version absent from the supplier publication without pinning it or adopting new hashes',async()=>{
 const f=await fixture(),name=`@esbuild/${process.platform}-${process.arch}`,compilerMetadata=JSON.stringify({name:'@archimancy/compiler',version:'1',dependencies:{esbuild:'2'}});
 await writeFile(join(f.compiler,'package.json'),compilerMetadata);const compiler=f.value.packages.find(row=>row.name==='@archimancy/compiler');if(!compiler)throw Error('NEUTRAL_COMPILER_REQUIRED');compiler.metadata=[{bytes:Buffer.byteLength(compilerMetadata),sha256:hash(compilerMetadata)}];await writeFile(f.publication,JSON.stringify(f.value));
 await writeFile(join(f.api,'package.json'),JSON.stringify({name:'esbuild',version:'2',main:'lib/main.js',optionalDependencies:{[name]:'2'}}));await writeFile(join(f.platform,'package.json'),JSON.stringify({name,version:'2'}));
 await expect(f.owner.initialize()).rejects.toThrow('check=publication');await expect(lstat(join(f.storage,'compiler-toolchain'))).rejects.toMatchObject({code:'ENOENT'});
});
it('refuses native symlinks rather than following a familiar expected filename',async()=>{
 const f=await fixture(),other=join(f.platform,'bin/other');await writeFile(other,f.native,{mode:0o600});await rm(f.binary);await symlink(other,f.binary);await expect(f.owner.initialize()).rejects.toThrow('check=source');
});
it('rejects malformed or wrong-tuple publications with no legacy or downloaded fallback',async()=>{
 const f=await fixture();await writeFile(f.publication,JSON.stringify({...f.value,node:{...f.value.node,version:'different'}}));await expect(f.owner.initialize()).rejects.toThrow('check=toolchain');await expect(lstat(join(f.storage,'compiler-toolchain'))).rejects.toMatchObject({code:'ENOENT'});
});
it('rejects ambient native-helper overrides before acquisition or storage',async()=>{
 const f=await fixture();vi.stubEnv('ESBUILD_BINARY_PATH','/neutral/must-not-read');await expect(f.owner.initialize()).rejects.toThrow('check=toolchain');await expect(lstat(join(f.storage,'compiler-toolchain'))).rejects.toMatchObject({code:'ENOENT'});
});
it('refuses writable publication metadata rather than repairing it',async()=>{
 const f=await fixture();await chmod(f.publication,0o666);await expect(f.owner.initialize()).rejects.toThrow('check=source');expect((await lstat(f.publication)).mode&0o777).toBe(0o666);
});
it('rejects copies and accessor-shaped artifacts before reading any claimed fields',async()=>{
 const f=await fixture(),asset=await f.owner.initialize();expect(()=>retainCompilerOwnedToolchain({...asset})).toThrow('check=closed');let reads=0;const fake={get kind(){reads++;throw Error('MUST_NOT_READ');}};
 expect(()=>retainCompilerOwnedToolchain(fake)).toThrow('check=closed');await expect(reproveCompilerOwnedToolchain(fake)).rejects.toThrow('check=closed');expect(()=>releaseCompilerOwnedToolchain(fake)).toThrow('check=closed');expect(reads).toBe(0);
});
it('bounds active references, releases idempotently, and refuses a released use',async()=>{
 const f=await fixture(),asset=await f.owner.initialize(),leases=Array.from({length:8},()=>retain(asset));expect(()=>retainCompilerOwnedToolchain(asset)).toThrow('check=capacity');const use=leases[0];if(!use)throw Error('FIXTURE_USE_REQUIRED');releaseCompilerOwnedToolchain(use);releaseCompilerOwnedToolchain(use);await expect(reproveCompilerOwnedToolchain(use)).rejects.toThrow('check=closed');expect(f.owner.observation().activeUses).toBe(7);
});
it('joins accepted uses on close, permits their final proof and denies new references immediately',async()=>{
 const f=await fixture(),asset=await f.owner.initialize(),use=retain(asset);let finished=false;const closing=f.owner.close().then(()=>{finished=true;});
 expect(f.owner.observation().state).toBe('closing');expect(()=>retainCompilerOwnedToolchain(asset)).toThrow('check=closed');await Promise.resolve();expect(finished).toBe(false);
 expect((await reproveCompilerOwnedToolchain(use)).digest).toBe(hash(f.native));releaseCompilerOwnedToolchain(use);await closing;expect(finished).toBe(true);expect(f.owner.observation().state).toBe('closed');await expect(f.owner.initialize()).rejects.toThrow('check=closed');
});
it('keeps a failed publication proof sticky after the file is restored',async()=>{
 const f=await fixture(),asset=await f.owner.initialize(),use=retain(asset),original=await readFile(f.publication);await writeFile(f.publication,'{}');await expect(reproveCompilerOwnedToolchain(use)).rejects.toThrow('check=changed');await writeFile(f.publication,original);await expect(reproveCompilerOwnedToolchain(use)).rejects.toThrow('check=closed');expect(f.owner.observation().lost).toBe(true);
});
it('refuses tampered published OUTPUT even though its source still matches the supplier hash',async()=>{
 const f=await fixture(),asset=await f.owner.initialize(),use=retain(asset),result=await reproveCompilerOwnedToolchain(use);await writeFile(result.executable,'corrupt');await expect(reproveCompilerOwnedToolchain(use)).rejects.toThrow();expect(f.owner.observation().lost).toBe(true);
});
it('closes an unused lifetime without reading or creating an installation',async()=>{
 const f=await fixture();await f.owner.close();await expect(f.owner.initialize()).rejects.toThrow('check=closed');await expect(lstat(join(f.storage,'compiler-toolchain'))).rejects.toMatchObject({code:'ENOENT'});
});

it('reproves the exact original API program and metadata, not only its claimed version',async()=>{
 const f=await fixture(),asset=await f.owner.initialize(),use=retain(asset);await writeFile(join(f.api,'lib/main.js'),'changed');await expect(reproveCompilerOwnedToolchain(use)).rejects.toThrow('check=changed');expect(f.owner.observation().lost).toBe(true);
});

it('joins an accepted initializer when close arrives before source acquisition, without creating storage',async()=>{
 const f=await fixture(),initializing=f.owner.initialize(),closing=f.owner.close();await expect(initializing).rejects.toThrow('check=closed');await closing;expect(f.owner.observation().state).toBe('closed');await expect(lstat(join(f.storage,'compiler-toolchain'))).rejects.toMatchObject({code:'ENOENT'});
});

it('copies only the four exact toolchain members into the normal private resolver layout, without evaluating code',async()=>{
 const f=await fixture(),use=retain(await f.owner.initialize()),row=await reproveCompilerOwnedToolchain(use);
 expect(await readFile(row.apiEntrypoint)).toEqual(await readFile(join(f.api,'lib/main.js')));
 expect(await readFile(join(row.apiRoot,'package.json'))).toEqual(await readFile(join(f.api,'package.json')));
 const nativeRoot=join(row.apiRoot,'..',`@esbuild/${process.platform}-${process.arch}`);
 expect(row.executable).toBe(join(nativeRoot,'bin/esbuild'));
 expect(await readFile(join(nativeRoot,'package.json'))).toEqual(await readFile(join(f.platform,'package.json')));
 for(const member of [row.apiEntrypoint,join(row.apiRoot,'package.json'),join(nativeRoot,'package.json')])expect((await lstat(member)).mode&0o777).toBe(0o644);
});
it('refuses a relocated or custom API main contract before allocating the private capsule',async()=>{
 const f=await fixture();const metadata=JSON.stringify({name:'esbuild',version:'1',main:'custom.js',optionalDependencies:{[`@esbuild/${process.platform}-${process.arch}`]:'1'}});await writeFile(join(f.api,'package.json'),metadata);
 const api=f.value.packages.find(row=>row.name==='esbuild');if(!api)throw Error('NEUTRAL_API_REQUIRED');api.metadata=[{bytes:Buffer.byteLength(metadata),sha256:hash(metadata)}];await writeFile(f.publication,JSON.stringify(f.value));
 await expect(f.owner.initialize()).rejects.toThrow('check=publication');await expect(lstat(join(f.storage,'compiler-toolchain'))).rejects.toMatchObject({code:'ENOENT'});
});
it('refuses changed private API metadata and keeps its failure sticky',async()=>{
 const f=await fixture(),use=retain(await f.owner.initialize()),row=await reproveCompilerOwnedToolchain(use);const path=join(row.apiRoot,'package.json'),original=await readFile(path);await writeFile(path,'{}');await expect(reproveCompilerOwnedToolchain(use)).rejects.toThrow();await writeFile(path,original);await expect(reproveCompilerOwnedToolchain(use)).rejects.toThrow('check=closed');
});

it.each(['^1','2'])('refuses a compiler-declared non-exact or different toolchain %s even when vendor bytes are published',async version=>{
 const f=await fixture(),metadata=JSON.stringify({name:'@archimancy/compiler',version:'1',dependencies:{esbuild:version}});await writeFile(join(f.compiler,'package.json'),metadata);const row=f.value.packages.find(row=>row.name==='@archimancy/compiler');if(!row)throw Error('NEUTRAL_COMPILER_REQUIRED');row.metadata=[{bytes:Buffer.byteLength(metadata),sha256:hash(metadata)}];await writeFile(f.publication,JSON.stringify(f.value));await expect(f.owner.initialize()).rejects.toThrow('check=toolchain');await expect(lstat(join(f.storage,'compiler-toolchain'))).rejects.toMatchObject({code:'ENOENT'});
});
it('refuses an API native optional-dependency mismatch before storage',async()=>{
 const f=await fixture(),metadata=JSON.stringify({name:'esbuild',version:'1',main:'lib/main.js',optionalDependencies:{[`@esbuild/${process.platform}-${process.arch}`]:'2'}});await writeFile(join(f.api,'package.json'),metadata);const row=f.value.packages.find(row=>row.name==='esbuild');if(!row)throw Error('NEUTRAL_API_REQUIRED');row.metadata=[{bytes:Buffer.byteLength(metadata),sha256:hash(metadata)}];await writeFile(f.publication,JSON.stringify(f.value));await expect(f.owner.initialize()).rejects.toThrow('check=toolchain');
});
it('reproves the original compiler toolchain declaration before every use',async()=>{
 const f=await fixture(),use=retain(await f.owner.initialize());await writeFile(join(f.compiler,'package.json'),'{}');await expect(reproveCompilerOwnedToolchain(use)).rejects.toThrow('check=changed');
});

it('borrows exactly the parent-published four-file capsule without acquiring or releasing its writer',async()=>{
 const f=await fixture(),parent=retain(await f.owner.initialize()),original=await reproveCompilerOwnedToolchain(parent),reader=createCompilerOwnedToolchainReader(f.storage);owners.push(reader);const use=retain(await reader.initialize());expect(await reproveCompilerOwnedToolchain(use)).toEqual(original);releaseCompilerOwnedToolchain(use);await reader.close();expect((await reproveCompilerOwnedToolchain(parent)).executable).toBe(original.executable);
});
it('refuses a missing writer rather than creating/adopting storage as a borrower',async()=>{
 const f=await fixture(),reader=createCompilerOwnedToolchainReader(f.storage);owners.push(reader);await expect(reader.initialize()).rejects.toThrow();await expect(lstat(join(f.storage,'compiler-toolchain'))).rejects.toMatchObject({code:'ENOENT'});
});
it('loses a borrowed capsule when the parent writer closes; borrowing is not a cross-process join guarantee',async()=>{
 const f=await fixture();await f.owner.initialize();const reader=createCompilerOwnedToolchainReader(f.storage);owners.push(reader);const use=retain(await reader.initialize());await f.owner.close();await expect(reproveCompilerOwnedToolchain(use)).rejects.toThrow();expect(reader.observation().lost).toBe(true);
});
it('refuses a replaced pointer even when it names a plausible other private object',async()=>{
 // static-import-exception: loaded inside this test's isolated scope.
 const f=await fixture(),asset=await f.owner.initialize(),use=retain(asset),row=await reproveCompilerOwnedToolchain(use),reader=createCompilerOwnedToolchainReader(f.storage);owners.push(reader);const borrowed=retain(await reader.initialize());const {readdir}=await import('node:fs/promises'),directory=join(f.storage,'compiler-toolchain'),names=await readdir(directory),pointer=names.find(name=>/^[a-f0-9]{64}\.json$/u.test(name));if(!pointer)throw Error('NEUTRAL_POINTER_REQUIRED');await writeFile(join(directory,pointer),JSON.stringify({version:1,directory:'object-00000000-0000-0000-0000-000000000000',description:{}})+'\n');await expect(reproveCompilerOwnedToolchain(borrowed)).rejects.toThrow();expect(await readFile(row.executable,'utf8')).toBe(f.native);
});

it('proves every private and original API member synchronously before a transform, never just native stat identity',async()=>{
 const f=await fixture(),use=retain(await f.owner.initialize()),row=await reproveCompilerOwnedToolchain(use);expect(()=>assertCompilerOwnedToolchainCurrentSync(use)).not.toThrow();await writeFile(row.apiEntrypoint,'CHANGED_API');expect(()=>assertCompilerOwnedToolchainCurrentSync(use)).toThrow();expect(f.owner.observation().lost).toBe(true);expect(()=>assertCompilerOwnedToolchainCurrentSync(use)).toThrow('check=closed');
});
it('refuses copied/released uses and restored output identities on synchronous reproof',async()=>{
 const f=await fixture(),use=retain(await f.owner.initialize()),row=await reproveCompilerOwnedToolchain(use);expect(()=>assertCompilerOwnedToolchainCurrentSync({...use})).toThrow('check=closed');const original=await readFile(row.executable);await rm(row.executable);await writeFile(row.executable,original,{mode:0o755});expect(()=>assertCompilerOwnedToolchainCurrentSync(use)).toThrow('check=changed');releaseCompilerOwnedToolchain(use);expect(()=>assertCompilerOwnedToolchainCurrentSync(use)).toThrow('check=closed');
});

async function canonicalFixture(){const f=await fixture();await f.owner.close();await rm(f.publication);const owner=createCanonicalCompilerOwnedToolchain(f.storage);owners.push(owner);return {...f,owner};}
it('canonical producer pins neutral original DATA without a fabricated or preexisting publication',async()=>{
 const f=await canonicalFixture(),asset=await f.owner.initialize(),use=retain(asset),proof=await reproveCompilerOwnedToolchain(use);
 expect(await readFile(proof.executable,'utf8')).toBe(f.native);expect((await lstat(f.binary)).mode&0o777).toBe(0o777);expect((await lstat(proof.executable)).mode&0o777).toBe(0o755);
 assertCompilerOwnedToolchainCurrentSync(use);await expect(lstat(f.publication)).rejects.toMatchObject({code:'ENOENT'});
});
it('canonical producer refuses an installed location instead of replacing its publication contract',async()=>{const f=await canonicalFixture();state.shape='installed';await expect(f.owner.initialize()).rejects.toThrow('check=toolchain');await expect(lstat(join(f.storage,'compiler-toolchain'))).rejects.toMatchObject({code:'ENOENT'});});
it.each(['native','api','api metadata','native metadata'])('canonical producer rejects unknown %s bytes before any output creation',async member=>{
 const f=await canonicalFixture(),path=member==='native'?f.binary:member==='api'?join(f.api,'lib/main.js'):join(member==='api metadata'?f.api:f.platform,'package.json');await writeFile(path,'CHANGED');await expect(f.owner.initialize()).rejects.toThrow('check=changed');await expect(lstat(join(f.storage,'compiler-toolchain'))).rejects.toMatchObject({code:'ENOENT'});
});
it('canonical source is rehashed after acquisition, so restored native bytes cannot revive a lost use',async()=>{
 const f=await canonicalFixture(),asset=await f.owner.initialize(),use=retain(asset);await writeFile(f.binary,'X'.repeat(Buffer.byteLength(f.native)));await expect(reproveCompilerOwnedToolchain(use)).rejects.toThrow('check=changed');await writeFile(f.binary,f.native);expect(()=>assertCompilerOwnedToolchainCurrentSync(use)).toThrow('check=closed');
});
it('canonical synchronous currentness checks original native DATA as well as the private executable',async()=>{
 const f=await canonicalFixture(),asset=await f.owner.initialize(),use=retain(asset);await writeFile(f.binary,'Y'.repeat(Buffer.byteLength(f.native)));expect(()=>assertCompilerOwnedToolchainCurrentSync(use)).toThrow('check=changed');
});
it('canonical source refuses writable API code while leaving that file unchanged',async()=>{const f=await canonicalFixture();await chmod(join(f.api,'lib/main.js'),0o666);await expect(f.owner.initialize()).rejects.toThrow('check=source');expect((await lstat(join(f.api,'lib/main.js'))).mode&0o777).toBe(0o666);});
it('canonical bootstrap cannot bypass a changed compiler declaration with the old vendor pair',async()=>{const f=await canonicalFixture();await writeFile(join(f.compiler,'package.json'),JSON.stringify({name:'@archimancy/compiler',dependencies:{esbuild:'other'}}));await expect(f.owner.initialize()).rejects.toThrow('check=toolchain');});
it('falls back cleanly for standard npm installs without a cohort seal and fails strictly when ARCHIMANCY_REQUIRE_PORTABLE_COMPILER_UNIT=1',async()=>{
 const f=await fixture();state.shape='installed';await rm(f.publication);
 const previous=process.env.ARCHIMANCY_REQUIRE_PORTABLE_COMPILER_UNIT;
 try{
  delete process.env.ARCHIMANCY_REQUIRE_PORTABLE_COMPILER_UNIT;
  expect(await usesInstalledCompilerOwnedToolchain()).toBe(false);
  process.env.ARCHIMANCY_REQUIRE_PORTABLE_COMPILER_UNIT='1';
  const failure=await usesInstalledCompilerOwnedToolchain().then(()=>undefined,(cause:unknown)=>cause);
  if(!(failure instanceof Error))throw new Error('expected the installed-consumer bootstrap to fail with an Error when strict cohort mode is requested');
  const message=failure.message;
  expect(message).toMatch(/^COMPILER_OWNED_TOOLCHAIN_UNAVAILABLE check=publication\b/u);
  expect(message).toContain('compiler-execution-unit-portable.json');
  expect(message).toContain('--portable-compiler-unit');
  expect(readCompilerBootstrapFailurePhase(failure)).toBe('owned-toolchain-publication');
  expect(compilerFailureRootCause(failure)?.message).toContain('--portable-compiler-unit');
  // A workspace checkout without the file still selects the ordinary unit.
  state.shape='workspace';expect(await usesInstalledCompilerOwnedToolchain()).toBe(false);
 }finally{
  if(previous===undefined)delete process.env.ARCHIMANCY_REQUIRE_PORTABLE_COMPILER_UNIT;
  else process.env.ARCHIMANCY_REQUIRE_PORTABLE_COMPILER_UNIT=previous;
 }
});
