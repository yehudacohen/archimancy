// Actual maintained DATA reader with owned neutral metadata and injected I/O
// failures. No package evaluation, compiler build/helper, process or Worker.
import {mkdtemp,mkdir,writeFile,symlink,rm,chmod} from 'node:fs/promises';
import {join} from 'node:path';
import { tmpdir } from 'node:os';
import {afterEach,expect,it,vi} from 'vitest';
import {observeCompilerInstallationLayout,compilerInstallationLayoutFailureObservation,compilerInstallationLayoutFailureOperationObservation} from '../src/bundling/compiler-installation-layout.js';
const fault=vi.hoisted<{where:string;root:string;compiler:string;namespace:string;a:string;b:string;cause:unknown;secondCause:unknown;rejectA:((cause:unknown)=>void)|null;namespaceStats:number;events:string[]}>(()=>({where:'none',root:'',compiler:'',namespace:'',a:'',b:'',cause:undefined,secondCause:undefined,rejectA:null,namespaceStats:0,events:[]}));
vi.mock('node:fs/promises',async original=>{
 const fs=await original<typeof import('node:fs/promises')>();
 return {...fs,
  lstat:async(...args:Parameters<typeof fs.lstat>)=>{
   const path=String(args[0]);
   if(fault.where==='root-stat'&&path===fault.root)throw fault.cause;
   if(path===fault.namespace){
    fault.namespaceStats++;
    if(fault.where==='namespace-stat'||fault.where==='namespace-recheck'&&fault.namespaceStats===2)throw fault.cause;
   }
   if(fault.where==='overlap'&&path===fault.a){fault.events.push('a-started');return new Promise<Awaited<ReturnType<typeof fs.lstat>>>((_resolve,reject)=>{fault.rejectA=reject;});}
   return fs.lstat(...args);
  },
  open:(...args:Parameters<typeof fs.open>)=>{
   if(fault.where==='metadata-open'&&String(args[0])===join(fault.compiler,'package.json'))throw fault.cause;
   return fs.open(...args);
  },
  opendir:(...args:Parameters<typeof fs.opendir>)=>{
   if(fault.where==='directory-open'&&String(args[0])===fault.namespace)throw fault.cause;
   return fs.opendir(...args);
  },
  readlink:async(...args:Parameters<typeof fs.readlink>)=>{
   if(fault.where==='overlap'&&String(args[0])===fault.b){
    fault.events.push('b-failed');const reject=fault.rejectA;if(!reject)throw Error('INERT_A_NOT_STARTED');
    setImmediate(()=>{fault.events.push('a-failed');reject(fault.cause);});throw fault.secondCause;
   }
   return fs.readlink(...args);
  },
 };
});
vi.mock('node:module',async original=>{
 const mod=await original<typeof import('node:module')>();
 return {...mod,findPackageJSON:(...args:Parameters<typeof mod.findPackageJSON>)=>{
  if(fault.where==='dependency-package-json')throw fault.cause;
  return mod.findPackageJSON(...args);
 }};
});
const roots:string[]=[];
async function fixture(dependency=false){
 const root=await mkdtemp(join(tmpdir(), 'neutral-layout-operation-'));roots.push(root);await chmod(root,0o700);
 const compiler=join(root,'packages/compiler'),namespace=join(root,'node_modules');
 await mkdir(join(compiler,'dist'),{recursive:true,mode:0o700});await mkdir(namespace,{mode:0o700});
 await writeFile(join(compiler,'package.json'),JSON.stringify({name:'@archimancy/compiler',version:'1',files:['dist'],...(dependency?{dependencies:{'@neutral/dep':'1'}}:{})}),{mode:0o600});
 await writeFile(join(compiler,'dist/entry.js'),'throw Error("MUST_NOT_EVALUATE");',{mode:0o600});
 Object.assign(fault,{root,compiler,namespace,a:join(namespace,'a'),b:join(namespace,'b')});
 return {root,compiler,input:{installationRoot:root,compilerPackageRoot:compiler,applicationEntrypoint:join(root,'app/entry.ts')}};
}
afterEach(async()=>{
 Object.assign(fault,{where:'none',cause:undefined,secondCause:undefined,rejectA:null,namespaceStats:0,events:[]});
 for(const root of roots.splice(0))await rm(root,{recursive:true,force:true});
});
async function refusal(input:Parameters<typeof observeCompilerInstallationLayout>[0]){
 return observeCompilerInstallationLayout(input).then(()=>{throw Error('EXPECTED_LAYOUT_REFUSAL');},cause=>cause);
}
it.each([
 {where:'root-stat',phase:'root',operation:'root-stat',packageOrdinal:null},
 {where:'metadata-open',phase:'package-metadata',operation:'metadata-open',packageOrdinal:0},
 {where:'namespace-stat',phase:'dependency-resolution',operation:'namespace-stat',packageOrdinal:0},
 {where:'directory-open',phase:'dependency-resolution',operation:'directory-open',packageOrdinal:0},
 {where:'namespace-recheck',phase:'dependency-resolution',operation:'namespace-recheck',packageOrdinal:0},
 {where:'dependency-package-json',phase:'dependency-resolution',operation:'dependency-package-json',packageOrdinal:0},
])('captures the actual $where rejection without changing the legacy refusal',async({where,phase,operation,packageOrdinal})=>{
 const f=await fixture(where==='dependency-package-json');fault.where=where;fault.cause=Object.assign(new Error('PRIVATE_OPERATION_PATH_PAYLOAD'),{code:'EPERM'});
 const error=await refusal(f.input),legacy=compilerInstallationLayoutFailureObservation(error),observation=compilerInstallationLayoutFailureOperationObservation(legacy);
 expect(String(error)).toBe('Error: COMPILER_INSTALLATION_LAYOUT_UNAVAILABLE check=changed');
 expect(legacy).toEqual({check:'changed',phase,osCode:'EPERM',diagnosticOnly:true,classificationAuthoritative:false});
 expect(observation).toEqual({operation,packageOrdinal,namespaceCount:expect.any(Number),namespaceEntries:0,diagnosticOnly:true,classificationAuthoritative:false});
 expect(Object.isFrozen(observation)).toBe(true);expect(JSON.stringify(observation)).not.toContain('PRIVATE_');
 expect(Object.keys(observation??{}).sort()).toEqual(['classificationAuthoritative','diagnosticOnly','namespaceCount','namespaceEntries','operation','packageOrdinal']);
 expect(compilerInstallationLayoutFailureOperationObservation(error)).toBeUndefined();
 expect(compilerInstallationLayoutFailureOperationObservation({...legacy})).toBeUndefined();
});
it('retains the first ordered failure operation after a different operation rejects earlier in the same joined batch',async()=>{
 const f=await fixture();await writeFile(fault.a,'neutral metadata only',{mode:0o600});await symlink(join(f.compiler,'dist'),fault.b);
 fault.where='overlap';fault.cause=Object.assign(new Error('PRIVATE_A'),{code:'EPERM'});fault.secondCause=Object.assign(new Error('PRIVATE_B'),{code:'EIO'});
 const error=await refusal(f.input),legacy=compilerInstallationLayoutFailureObservation(error);
 expect(fault.events).toEqual(['a-started','b-failed','a-failed']);
 expect(legacy?.osCode).toBe('EPERM');expect(legacy?.phase).toBe('dependency-resolution');
 expect(compilerInstallationLayoutFailureOperationObservation(legacy)).toEqual({operation:'namespace-member-stat',packageOrdinal:0,namespaceCount:3,namespaceEntries:0,diagnosticOnly:true,classificationAuthoritative:false});
});
it('preserves the first issued observation and companion when a nominal failure is encountered again',async()=>{
 const f=await fixture();const first=await refusal({...f.input,installationRoot:'relative'}),legacy=compilerInstallationLayoutFailureObservation(first),companion=compilerInstallationLayoutFailureOperationObservation(legacy);
 expect(companion).toEqual({operation:'unknown',packageOrdinal:null,namespaceCount:0,namespaceEntries:0,diagnosticOnly:true,classificationAuthoritative:false});
 fault.where='root-stat';fault.cause=first;const again=await refusal(f.input);
 expect(again).toBe(first);expect(compilerInstallationLayoutFailureObservation(again)).toBe(legacy);expect(compilerInstallationLayoutFailureOperationObservation(legacy)).toBe(companion);
});
it('does not inspect proxy traps, foreign shapes or native code getters to capture the operation',async()=>{
 const f=await fixture();let traps=0,codeReads=0;
 const proxy=new Proxy(new Error('PRIVATE_PROXY'),{get(){traps++;throw Error('NO_GET');},getPrototypeOf(){traps++;throw Error('NO_PROTO');},getOwnPropertyDescriptor(){traps++;throw Error('NO_DESCRIPTOR');}});
 fault.where='root-stat';fault.cause=proxy;const legacy=compilerInstallationLayoutFailureObservation(await refusal(f.input));
 expect(legacy?.osCode).toBeNull();expect(compilerInstallationLayoutFailureOperationObservation(legacy)?.operation).toBe('unknown');
 expect(compilerInstallationLayoutFailureOperationObservation(proxy)).toBeUndefined();expect(compilerInstallationLayoutFailureOperationObservation({operation:'root-stat'})).toBeUndefined();expect(traps).toBe(0);
 const native=new Error('PRIVATE_GETTER');Object.defineProperty(native,'code',{get(){codeReads++;throw Error('NO_CODE_READ');}});fault.cause=native;
 const second=compilerInstallationLayoutFailureObservation(await refusal(f.input));expect(second?.osCode).toBeNull();expect(compilerInstallationLayoutFailureOperationObservation(second)?.operation).toBe('root-stat');expect(codeReads).toBe(0);
});
it('does not issue a failure companion from a successful DATA layout or its shape copy',async()=>{
 const f=await fixture(),layout=await observeCompilerInstallationLayout(f.input);expect(layout.executionClosureQualified).toBe(false);
 expect(compilerInstallationLayoutFailureObservation(layout)).toBeUndefined();expect(compilerInstallationLayoutFailureOperationObservation(layout)).toBeUndefined();
});
