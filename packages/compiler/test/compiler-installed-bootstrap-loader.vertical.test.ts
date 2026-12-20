import {readCompilerBootstrapFailurePhase} from '../src/bundling/compiler-bootstrap-failure-phase.js';
// Real descriptor/content seals; in-memory Node-hook/import adapters ONLY.
// No registerHooks call, checkpoint/API code, native helper or child executes.
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {mkdtemp,writeFile,readFile,rm,chmod} from 'node:fs/promises';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {createHash} from 'node:crypto';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
interface BootstrapFixtureState {checkpointFailure?:Error;applicationEntry?:unknown;entry:string;api:string;source:string;apiSource:string;hooks:Parameters<typeof import('node:module').registerHooks>[0]|undefined;cache:Record<string,unknown>;installs:number;retires:number;calls:number;missingEntryLoad:boolean;apiOpaque:boolean;unknownInit:boolean;unknownBody:boolean;metadataBody:boolean;badVersion:boolean;badGuard:boolean;retirementThrows:boolean;drift:boolean;installThrows:boolean;apiThrows:boolean;entryThrows:boolean;checkpointThrows:boolean;}
const state=vi.hoisted(()=>{const value:BootstrapFixtureState={entry:'',api:'',source:'SEALED_BOOTSTRAP_NEVER_EVALUATED',apiSource:'SEALED_API_NEVER_EVALUATED',hooks:undefined,cache:{},installs:0,retires:0,calls:0,missingEntryLoad:false,apiOpaque:false,unknownInit:false,unknownBody:false,metadataBody:false,badVersion:false,badGuard:false,retirementThrows:false,drift:false,installThrows:false,apiThrows:false,entryThrows:false,checkpointThrows:false};return value;});
vi.mock('node:module',async original=>{const actual=await original<typeof import('node:module')>();return {...actual,createRequire:()=>Object.assign(()=>{throw Error('NO_MODULE_EXECUTION');},{resolve:()=>state.api,cache:state.cache}),registerHooks:(hooks:Parameters<typeof import('node:module').registerHooks>[0])=>{state.installs++;state.hooks=hooks;if(state.installThrows)throw Error('INSTALL_UNCERTAIN');return {deregister(){state.retires++;if(state.retirementThrows)throw Error('RETIRE_UNCERTAIN');}};}};});
function observed(url:string,format:string,source:string|undefined){const hooks=state.hooks;if(!hooks?.resolve||!hooks.load)throw Error('NEUTRAL_HOOKS_REQUIRED');
 const context={conditions:['node','import'],importAttributes:{},parentURL:pathToFileURL(state.entry).href};
 Reflect.apply(hooks.resolve,undefined,[url,context,()=>({url,format})]);Reflect.apply(hooks.load,undefined,[url,{...context,format},()=>({format,source})]);
}
vi.mock('../src/bundling/compiler-bootstrap-import.js',()=>({fixedCompilerCheckpointBootstrapFile:()=>state.entry,
 importFixedCompilerCheckpointApi:async()=>{if(state.apiThrows)throw new ReferenceError('NEUTRAL_PRIVATE_MESSAGE_MUST_NOT_ESCAPE');observed(pathToFileURL(state.api).href,'commonjs',state.apiOpaque?undefined:state.apiSource);return {version:state.badVersion?'2':'1',build:async()=>{throw Error('ESBUILD_MUST_NOT_EXECUTE');}};},
 importFixedCompilerCheckpointBootstrap:async()=>{
  if(state.entryThrows)throw new ReferenceError('NEUTRAL_PRIVATE_MESSAGE_MUST_NOT_ESCAPE');
  if(state.unknownInit)observed(pathToFileURL(join(state.entry,'../unknown.js')).href,'module','UNKNOWN_CODE');
  if(!state.missingEntryLoad)observed(pathToFileURL(state.entry).href,'module',state.source);
  return {assertCompilerCheckpointBootstrapClosed(){if(state.badGuard)throw Error('CLOSED_REQUIRE_GUARD');},async prepareCompilerExecutionUnitCheckpointCore(...args:unknown[]){state.applicationEntry=args[3];state.calls++;if(state.checkpointFailure)throw state.checkpointFailure;if(state.checkpointThrows)throw new ReferenceError('NEUTRAL_PRIVATE_MESSAGE_MUST_NOT_ESCAPE');
   if(state.metadataBody){const hooks=state.hooks;if(!hooks?.resolve)throw Error('NEUTRAL_HOOK_REQUIRED');const url=pathToFileURL(join(state.entry,'../vendor/package.json')).href;Reflect.apply(hooks.resolve,undefined,[url,{conditions:['node','require'],importAttributes:{},parentURL:pathToFileURL(state.entry).href},()=>({url})]);}
   if(state.unknownBody){try{observed(pathToFileURL(join(state.entry,'../unknown.js')).href,'module','UNKNOWN_CODE');}catch{/* Deliberate caught unknown still must refuse outer result. */}}
   if(state.drift)await writeFile(state.entry,'DRIFTED_BOOTSTRAP');return {manifest:{schema:'NEUTRAL_DATA_ONLY'}};
  }};
 }}));
const roots:string[]=[],held:{close():Promise<void>}[]=[];
const sha=(value:string)=>`sha256:${createHash('sha256').update(value).digest('hex')}`;
beforeEach(()=>{delete state.checkpointFailure;delete state.applicationEntry;vi.resetModules();Object.assign(state,{hooks:undefined,cache:{},installs:0,retires:0,calls:0,missingEntryLoad:false,apiOpaque:false,unknownInit:false,unknownBody:false,metadataBody:false,badVersion:false,badGuard:false,retirementThrows:false,drift:false,installThrows:false,apiThrows:false,entryThrows:false,checkpointThrows:false});});
async function fixture(){
 const root=await mkdtemp(join(tmpdir(), 'neutral-bootstrap-loader-'));roots.push(root);await chmod(root,0o700);Object.assign(state,{entry:join(root,'program.mjs'),api:join(root,'api.cjs')});await writeFile(state.entry,state.source,{mode:0o600});await writeFile(state.api,state.apiSource,{mode:0o600});
 // static-import-exception: loaded after this test's mocks and module state are in place.
 const {captureCompilerExecutionFileSeal}=await import('../src/bundling/compiler-execution-file-seal.js');const seal=await captureCompilerExecutionFileSeal(root,{schema:'compiler-execution-files/v1',layoutDigest:sha('NEUTRAL_LAYOUT'),files:[{path:'api.cjs',bytes:Buffer.byteLength(state.apiSource),sha256:sha(state.apiSource),module:true},{path:'program.mjs',bytes:Buffer.byteLength(state.source),sha256:sha(state.source),module:false}]});held.push(seal);
 // static-import-exception: loaded after this test's mocks and module state are in place.
 const {executeInstalledCompilerCheckpointBootstrap:run}=await import('../src/bundling/compiler-installed-bootstrap-loader.js');return {root,seal,run};
}
afterEach(async()=>{for(const owner of held.splice(0))await owner.close();for(const root of roots.splice(0)){if(!root.startsWith(join(realpathSync(tmpdir()), 'neutral-bootstrap-loader-')))throw Error('NEUTRAL_PREFIX_REQUIRED');await rm(root,{recursive:true,force:true});}});
it('checks real original bytes and both observed load packets before invoking the inert checkpoint, then retires exact registration',async()=>{
 const f=await fixture();await expect(f.run(f.seal,'1',()=>[])).resolves.toEqual({manifest:{schema:'NEUTRAL_DATA_ONLY'}});expect([state.installs,state.calls,state.retires]).toEqual([1,1,1]);await expect(f.run(f.seal,'1',()=>[])).rejects.toThrow('check=busy');
});
it('refuses copied seals without inspecting shape or installing any hook',async()=>{const f=await fixture();await expect(f.run({...f.seal},'1',()=>[])).rejects.toThrow('check=seal');expect(state.installs).toBe(0);});
const sealedMembers:readonly('entry'|'api')[]=['entry','api'];
it.each(sealedMembers)('refuses changed sealed %s before the import bridge',async member=>{const f=await fixture();await writeFile(state[member],'DIFFERENT_SOURCE');await expect(f.run(f.seal,'1',()=>[])).rejects.toThrow();expect([state.installs,state.calls,state.retires]).toEqual([0,0,0]);});
it('refuses a preloaded CJS API rather than proving current disk bytes after its unseen evaluation',async()=>{const f=await fixture();state.cache[state.api]={};await expect(f.run(f.seal,'1',()=>[])).rejects.toThrow('check=cache');expect(state.installs).toBe(0);expect(state.calls).toBe(0);});
it('refuses a cached entry with no observed source packet before checkpoint invocation',async()=>{const f=await fixture();state.missingEntryLoad=true;await expect(f.run(f.seal,'1',()=>[])).rejects.toThrow('check=cache');expect([state.calls,state.retires]).toEqual([0,1]);});
it('refuses opaque API source instead of replacing a loaded-byte check with a filesystem read',async()=>{const f=await fixture();state.apiOpaque=true;await expect(f.run(f.seal,'1',()=>[])).rejects.toThrow('check=source');expect([state.calls,state.retires]).toEqual([0,1]);});
it('refuses unknown initialization code before the checkpoint invocation',async()=>{const f=await fixture();state.unknownInit=true;await expect(f.run(f.seal,'1',()=>[])).rejects.toThrow('check=member');expect([state.calls,state.retires]).toEqual([0,1]);});
it('withholds a result even when trusted code catches an unknown executable load during the checkpoint',async()=>{const f=await fixture();state.unknownBody=true;await expect(f.run(f.seal,'1',()=>[])).rejects.toThrow('check=member');expect([state.calls,state.retires]).toEqual([1,1]);});
it('permits metadata resolution during the checkpoint without granting that file a module load',async()=>{const f=await fixture();state.metadataBody=true;await expect(f.run(f.seal,'1',()=>[])).resolves.toEqual({manifest:{schema:'NEUTRAL_DATA_ONLY'}});expect(state.calls).toBe(1);});
const invalidOutcomes:readonly('badVersion'|'badGuard')[]=['badVersion','badGuard'];
it.each(invalidOutcomes)('refuses %s before checkpoint invocation',async field=>{const f=await fixture();state[field]=true;await expect(f.run(f.seal,'1',()=>[])).rejects.toThrow();expect([state.calls,state.retires]).toEqual([0,1]);});
it('joins its exact hook even if final currentness fails',async()=>{const f=await fixture();state.drift=true;await expect(f.run(f.seal,'1',()=>[])).rejects.toThrow('check=seal-after');expect(state.retires).toBe(1);});
it('reports uncertain hook install/retirement instead of asserting clean loader custody',async()=>{const f=await fixture();state.retirementThrows=true;await expect(f.run(f.seal,'1',()=>[])).rejects.toThrow('check=retirement-incomplete');expect(state.retires).toBe(1);expect(await readFile(state.entry,'utf8')).toBe(state.source);});

it('retains an uncertain installation outcome without inventing a deregistration handle',async()=>{const f=await fixture();state.installThrows=true;await expect(f.run(f.seal,'1',()=>[])).rejects.toThrow('check=install-incomplete');expect([state.installs,state.calls,state.retires]).toEqual([1,0,0]);});

const closedStepCases:readonly{field:'apiThrows'|'entryThrows'|'checkpointThrows';check:'api-import'|'entry-import'|'checkpoint-call'}[]=[{field:'apiThrows',check:'api-import'},{field:'entryThrows',check:'entry-import'},{field:'checkpointThrows',check:'checkpoint-call'}];
it.each(closedStepCases)('retains closed $check without forwarding a program error message',async({field,check})=>{const f=await fixture();state[field]=true;let cause:unknown;try{await f.run(f.seal,'1',()=>[]);}catch(error){cause=error;}expect(cause).toBeInstanceOf(Error);expect(cause instanceof Error?cause.message:undefined).toBe(`COMPILER_INSTALLED_BOOTSTRAP_UNAVAILABLE check=${check}`);expect(state.retires).toBe(1);});

it('passes the owning actual application entry to the sealed static program without a caller module/root list', async () => {
 const f=await fixture();await f.run(f.seal,'1',()=>[],undefined,join(f.root,'authored-application.ts'));
 expect(state.applicationEntry).toBe(join(f.root,'authored-application.ts'));
 expect([state.installs,state.calls,state.retires]).toEqual([1,1,1]);
});

it('retains the actual inert checkpoint rejection through the real loader catch and still joins hooks',async()=>{
 const f=await fixture();state.checkpointFailure=Error('COMPILER_EXECUTION_UNIT_CHECKPOINT_UNAVAILABLE check=capacity');
 const cause=await f.run(f.seal,'1',()=>[]).then(()=>{throw Error('EXPECTED_REFUSAL');},cause=>cause);
 expect(cause.message).toBe('COMPILER_INSTALLED_BOOTSTRAP_UNAVAILABLE check=checkpoint-call');
 expect(cause.cause).toBe(state.checkpointFailure);
 expect(readCompilerBootstrapFailurePhase(cause)).toBe('checkpoint-capacity');
 expect([state.calls,state.retires]).toEqual([1,1]);expect(JSON.stringify(cause)).toBe('{}');
});
