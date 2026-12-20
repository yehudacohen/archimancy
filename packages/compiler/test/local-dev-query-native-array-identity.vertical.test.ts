// Exact maintained lower body with inert reproof/lowerer seams only. No SDK,
// filesystem metadata, application, process, loader hook or provider execution.

import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import ts from 'typescript';
import { afterEach, expect, it, vi } from 'vitest';
import { type CompilationPhase, createCompilationObservation, observeCompilationPhase, observeCompilationSync } from '../src/pipeline/compilation-observation.js';
import { localDevQueryRequestObservation, readLocalDevQueryRequestObservation } from '../src/pipeline/local-dev-query-request-observation.js';

afterEach(()=>vi.restoreAllMocks());
async function body(){
 const native=await readFile(new URL('../src/pipeline/local-dev-query-native-runtime.ts',import.meta.url),'utf8');
 const owner=await readFile(new URL('../src/pipeline/local-dev-query-output-set.ts',import.meta.url),'utf8');
 const take=(text:string,name:string)=>{const file=ts.createSourceFile('native.ts',text,ts.ScriptTarget.Latest,true),found=file.statements.filter(ts.isFunctionDeclaration).filter(n=>n.name?.text===name);expect(found).toHaveLength(1);const row=found[0];if(!row)throw Error('FIXED_BODY_REQUIRED');return row.getText(file);};
 return take(owner,'proveNativeBaseline')+'\n'+take(owner,'lowerRuntimeArtifacts')+'\nconst reproveLocalDevQueryRuntimeArtifactSetLowering=lowerRuntimeArtifacts;\n'+take(native,'lower');
}
function fixture(text:string,mode:'same'|'clone'|'baseline'|'graph'|'proof-error'='same',advance:(ms:number)=>void=()=>{}){
 const originalError=new Error('PRIVATE_PROOF_ERROR /private/proof-path');
 const trace:string[]=[],baseline={},graph={},old={id:'alpha',role:'reactive',source:'/neutral/old',digest:'old'},beta={id:'beta',role:'reactive',source:'/neutral/beta',digest:'beta'},changed={...old,source:'/neutral/new',digest:'new',container:{}},artifacts=Object.freeze([changed,beta]);
 const previous={processes:[{artifact:old,props:{cwd:'/neutral/base'}},{artifact:beta,props:{cwd:'/neutral/base'}}]},workloads={processes:[{artifact:changed},{artifact:beta}]};let bindings=0,lowerings=0,deepComparisons=0;
 const members=[{kind:'changed',servingDigest:old.digest},{kind:'unchanged'}];
 const bytes={baseline,candidate:{},graph,input:{},members},record={...bytes,artifacts,queryNodeId:'query.alpha'};
 const box:{lower?:(value:object)=>Promise<unknown>}={};
 const output=ts.transpileModule(text+'\nbox.lower=lower;',{compilerOptions:{module:ts.ModuleKind.None,target:ts.ScriptTarget.ES2022}}).outputText;
 vm.runInNewContext(output,{box,dirname:()=>'/neutral',observeCompilationPhase:(name:CompilationPhase,use:()=>Promise<unknown>)=>{trace.push(name);return observeCompilationPhase(name,use);},
  observeCompilationSync:(name:CompilationPhase,use:()=>unknown)=>{trace.push(name);return observeCompilationSync(name,use);},
  runtimeArtifactBinding:()=>{bindings++;trace.push('binding-'+bindings);return {record,bytes,baseline:bindings===2&&mode==='baseline'?{}:baseline,graph:bindings===2&&mode==='graph'?{}:graph,artifacts:bindings===2&&mode==='clone'?[...artifacts]:artifacts};},
  // Only origin lookups/corridor/file projection are inert. The whole output-set
  // integration file independently exercises the actual corridor and real files.
  withMembers:async(_baseline:unknown,_candidate:unknown,_graph:unknown,_input:unknown,prove:()=>Promise<unknown>,use:(rows:unknown[],before:unknown)=>Promise<unknown>)=>{
   trace.push('owner-before');const before=await prove();const result=await use(members,before);trace.push('owner-after');await prove();return result;
  },
  isLocalRuntimeRootEditBaseline:()=>true,loweringOrigins:new WeakMap(),
  projectArtifactsFromRows:async()=>{throw Error('ROOT_EDIT_MUST_REUSE_ARTIFACT_METADATA');},
  reproveLocalRuntimeNativeBaselineLowering:async()=>{lowerings++;advance(5);trace.push('lowering-'+lowerings);if(mode==='proof-error'&&lowerings===2)throw originalError;return {workloads:previous,lowering:{artifacts:[old,beta]}};},
  digestApplicationDeploymentValue:(value:unknown)=>JSON.stringify(value),
  applicationRuntimeArtifactId:(a:{id:string})=>a.id,
  localQueryMemberFiles:()=>[],
  localDevQueryProcessMemberCallback:()=>undefined,
  localQueryWorkerCompatibility:()=> 'neutral-compatibility',
  rebindLocalRuntimeWorkloadArtifacts:(root:unknown,changes:ReadonlyMap<string,unknown>,updates:unknown)=>{
   expect(root).toBe(previous);expect([...changes]).toEqual([['alpha',changed]]);
   expect(updates).toHaveLength(1);
   advance(7);trace.push('rebind');return workloads;
  },
  localDevRuntimeReplacementCheck:()=>{advance(11);return undefined;},
  captureLocalRuntimeQueryLaunchContext:()=>{advance(13);trace.push('context');return {};},captureLocalRuntimeLaunchIdentity:async(a:{id:string})=>{advance(17);trace.push('identity-'+a.id);return {executionFilesDigest:'neutral'};},bindLocalRuntimeLaunchIdentities:()=>{trace.push('bind');},
  same:(a:unknown,b:unknown)=>{deepComparisons++;return JSON.stringify(a)===JSON.stringify(b);},nativeRuntimeFail:(check:string)=>{throw Error('check='+check);},
 },{timeout:1000});const lower=box.lower;if(typeof lower!=='function')throw Error('LOWER_FUNCTION_REQUIRED');
 return {run:()=>lower({}),trace,stats:()=>({bindings,lowerings,deepComparisons}),workloads,originalError};
}
const expected=['query-native-lowering','binding-1','query-native-artifact-proof','owner-before','query-native-baseline-proof','lowering-1',
 'query-native-workload-lowering','rebind','query-native-replacement-check','query-native-launch-context','context',
 'query-native-launch-proof','identity-alpha','bind','owner-after',
 'query-native-baseline-proof','lowering-2','binding-2'];
it('keeps fresh before/after owners and the original artifact array identity around the fixed computation',async()=>{
 const f=fixture(await body());expect(await f.run()).toMatchObject({workloads:f.workloads,changedIds:['alpha']});expect(f.trace).toEqual(expected);expect(f.stats()).toEqual({bindings:2,lowerings:2,deepComparisons:0});
});
it('refuses an equal array clone after both owner proofs instead of accepting structural equality',async()=>{
 const f=fixture(await body(),'clone');await expect(f.run()).rejects.toThrow('check=drift');expect(f.trace).toEqual(expected);expect(f.stats()).toEqual({bindings:2,lowerings:2,deepComparisons:0});
});
it('still refuses changed baseline or graph after the complete fixed computation corridor',async()=>{
 const modes:readonly ('baseline'|'graph')[]=['baseline','graph'];
 for(const mode of modes){const f=fixture(await body(),mode);await expect(f.run()).rejects.toThrow('check=drift');expect(f.trace).toEqual(expected);}
});
it('a removed identity guard accepts the equal clone that the strict actual body refuses',async()=>{
 const text=await body(),old=text.replace('after.artifacts !== artifacts','!same(after.artifacts, artifacts)');expect(old).not.toBe(text);
 const f=fixture(old,'clone');await expect(f.run()).resolves.toMatchObject({workloads:f.workloads});expect(f.stats()).toEqual({bindings:2,lowerings:2,deepComparisons:1});
});
it('attributes the actual fused body through the numeric observer and closed request codec',async()=>{
 let clock=0;vi.spyOn(performance,'now').mockImplementation(()=>clock);
 const f=fixture(await body(),'same',ms=>{clock+=ms;}),measured=createCompilationObservation();
 await expect(measured.run(f.run)).resolves.toMatchObject({workloads:f.workloads});expect(f.trace).toEqual(expected);
 const snapshot=measured.snapshot();
 // Artifact proof is now the one complete corridor, so it INCLUDES the nested
 // fixed computation/baseline/launch phases. No exclusive partition is implied.
 for(const [phase,calls,inclusiveMs]of [
  ['query-native-lowering',1,58],['query-native-artifact-proof',1,58],['query-native-baseline-proof',2,10],
  ['query-native-workload-lowering',1,7],['query-native-replacement-check',1,11],
  ['query-native-launch-context',1,13],['query-native-launch-proof',1,17],
 ])expect(snapshot.phases.find(row=>row.phase===phase)).toMatchObject({calls,inclusiveMs,active:0,failures:0});
 const correlation={nonce:'a'.repeat(64),binding:'sha256:'+'b'.repeat(64),revision:1,sourceDigest:'sha256:'+'c'.repeat(64)};
 const packet=localDevQueryRequestObservation(correlation,snapshot);expect(readLocalDevQueryRequestObservation(JSON.parse(JSON.stringify(packet)),correlation)).toEqual(packet);expect(JSON.stringify(packet)).not.toContain('/neutral/');
});
it('preserves the actual final owner failure when the observation sink throws',async()=>{
 const f=fixture(await body(),'proof-error'),measured=createCompilationObservation({onSnapshot(){throw Error('PRIVATE_SINK_ERROR');}});
 await expect(measured.run(f.run)).rejects.toBe(f.originalError);expect(f.trace).toEqual(expected.slice(0,-1));expect(f.stats()).toEqual({bindings:1,lowerings:2,deepComparisons:0});
 const snapshot=measured.snapshot();expect(snapshot.state).toBe('failed');expect(snapshot.phases.find(row=>row.phase==='query-native-baseline-proof')).toMatchObject({calls:2,active:0,failures:1});expect(snapshot.phases.find(row=>row.phase==='query-native-artifact-proof')).toMatchObject({calls:1,active:0,failures:1});expect(snapshot.phases.find(row=>row.phase==='query-native-lowering')).toMatchObject({calls:1,active:0,failures:1});expect(JSON.stringify(snapshot)).not.toContain('PRIVATE_');expect(JSON.stringify(snapshot)).not.toContain('/private/');
});

it('measures the actual full-value comparator without caching a mutable value or swallowing its error',async()=>{
 const text=await readFile(new URL('../src/pipeline/local-dev-query-native-runtime.ts',import.meta.url),'utf8');
 const file=ts.createSourceFile('native.ts',text,ts.ScriptTarget.Latest,true),found=file.statements.filter(ts.isVariableStatement)
  .flatMap(row=>row.declarationList.declarations).filter(row=>ts.isIdentifier(row.name)&&row.name.text==='same');
 expect(found).toHaveLength(1);const declaration=found[0];if(!declaration)throw Error('SAME_BODY_REQUIRED');
 const box:{same?:(left:unknown,right:unknown)=>boolean}={},seen:unknown[]=[],error=new Error('PRIVATE_DIGEST_ERROR');
 const output=ts.transpileModule('const '+declaration.getText(file)+';box.same=same;',{compilerOptions:{module:ts.ModuleKind.None,target:ts.ScriptTarget.ES2022}}).outputText;
 vm.runInNewContext(output,{box,observeCompilationSync,digestApplicationDeploymentValue(value:unknown){seen.push(value);if(value===error)throw error;return JSON.stringify(value);}}, {timeout:1000});
 const same=box.same;if(!same)throw Error('SAME_FUNCTION_REQUIRED');const mutable={value:1},measured=createCompilationObservation();
 await measured.run(async()=>{expect(same(mutable,{value:1})).toBe(true);mutable.value=2;expect(same(mutable,{value:1})).toBe(false);});
 expect(seen).toHaveLength(4);expect(measured.snapshot().phases).toHaveLength(1);
 expect(measured.snapshot().phases[0]).toMatchObject({phase:'query-native-value-comparison',calls:2,active:0,failures:0});
 const failed=createCompilationObservation();await expect(failed.run(async()=>same(error,null))).rejects.toBe(error);
 expect(seen).toHaveLength(5);expect(failed.snapshot().phases[0]).toMatchObject({phase:'query-native-value-comparison',calls:1,active:0,failures:1});
 expect(JSON.stringify(failed.snapshot())).not.toContain('PRIVATE_DIGEST_ERROR');
});
