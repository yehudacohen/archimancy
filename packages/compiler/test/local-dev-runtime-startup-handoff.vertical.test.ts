// Inert clocks/AST only: no Worker, process, hooks or application executes.

import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { expect, it } from 'vitest';
import { localDevRuntimeStartupHandoffRemaining } from '../src/pipeline/local-dev-runtime-startup-handoff.js';
import { localDevQueryProcessFailurePhases } from '../src/pipeline/local-dev-query-failure-phases.js';
import { compilerFailureRootCause } from '../src/pipeline/compiler-failure-cause.js';
import { readCompilerBootstrapFailurePhase } from '../src/bundling/compiler-bootstrap-failure-phase.js';

it('charges all elapsed bootstrap time against the original initialization budget',()=>{
  expect(localDevRuntimeStartupHandoffRemaining(180000,31000,32000)).toBe(148000);
  expect(localDevRuntimeStartupHandoffRemaining(1000,10.5,4)).toBe(989);
  expect(localDevRuntimeStartupHandoffRemaining(1000,4,700)).toBe(300);
});
it.each([[1000,1000,0],[1000,0,1000],[1000,0,10000],[0,0,0],[1000,NaN,0],[1000,0,Infinity],[1000,-1,0],[1,.5,0]])('refuses elapsed/invalid initialization instead of resetting its deadline (%s/%s/%s)',(budget,mono,wall)=>{
  expect(()=>localDevRuntimeStartupHandoffRemaining(budget,mono,wall)).toThrow('LOCAL_DEV_RUNTIME_FOOTPRINT_BOOT_INVALID');
});
it('production overlaps both decoded bounded successors before unit opening and retains the initial transport fence',()=>{
  const source=readFileSync(new URL('../src/pipeline/local-dev-runtime-footprint-entry.ts',import.meta.url),'utf8');
  expect(source.indexOf('const cold=')).toBeLessThan(source.indexOf('const next=new Worker'));
  expect(source.indexOf("const budget=mode==='warm'?warm?.initializationBudgetMs:cold?.timeBudgetMs")).toBeLessThan(source.indexOf('const next=new Worker'));
  expect(source).toContain("'cold-bootstrap-handoff'");
  expect(source.indexOf("next.once('message'")).toBeLessThan(source.indexOf('await boot.terminate();boot=next;'));
  expect(source.indexOf('await boot.terminate();boot=next;')).toBeLessThan(source.indexOf('compilerUnit=await openCompilerExecutionUnit'));
  expect(source).toContain('workerData:{processId:process.pid}}');
});

// Execute the actual maintained entry function over inert IPC/Worker/unit seams.
// No Node hooks, compiler unit, application or process control is invoked.
async function heldUnitStartup(mode:'cold'|'warm',removeHandoff=false,baseline?:unknown,removeBaselineCheck=false,unitCheck?:'manifest'){
  if(arguments.length<3)baseline={state:'complete',compilerUnit:{neutral:true}};
  const path=new URL('../src/pipeline/local-dev-runtime-footprint-entry.ts',import.meta.url),text=readFileSync(path,'utf8');
  const ast=ts.createSourceFile(path.pathname,text,ts.ScriptTarget.Latest,true);
  const entry=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='runLocalDevRuntimeFootprintEntry');
  if(!entry||!ts.isFunctionDeclaration(entry)||!entry.body)throw Error('ENTRY_MISSING');
  let body=entry.getText(ast).replace('export async function','async function');
  if(removeHandoff){const matches:ts.Block[]=[];const find=(n:ts.Node)=>{if(ts.isBlock(n)&&n!==entry.body&&n.statements.some(s=>ts.isVariableStatement(s)&&s.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&d.name.text==='next'))&&n.getText(ast).includes('localDevRuntimeStartupHandoffRemaining'))matches.push(n);ts.forEachChild(n,find);};find(entry.body);const node=matches[0];if(matches.length!==1||!node)throw Error('HANDOFF_MISSING');body=body.replace(node.getText(ast),'');}
  if(removeBaselineCheck){const matches:ts.IfStatement[]=[];const find=(n:ts.Node)=>{if(ts.isIfStatement(n)&&n.expression.getText(ast)==="mode==='warm'"&&n.thenStatement.getText(ast).includes("phase='warm-verify-cold-baseline'"))matches.push(n);ts.forEachChild(n,find);};find(entry.body);const node=matches[0];if(matches.length!==1||!node)throw Error('BASELINE_CHECK_MISSING');body=body.replace(node.getText(ast),'');}
  body=body.replaceAll('import.meta.url',JSON.stringify(path.href));
  const workers:InertWorker[]=[],signals:number[]=[],refusedPhases:unknown[]=[];let opened=()=>{},rejectUnit=(_cause:Error)=>{},roots=0,toolchains=0,units=0;
  const entered=new Promise<void>(resolve=>{opened=resolve;}),unit=new Promise<never>((_resolve,reject)=>{rejectUnit=reject;});
  class InertWorker extends EventEmitter{
    terminated=false;budget:number;
    constructor(_url:URL,options:{workerData:{processId:number;timeBudgetMs?:number}}){super();this.budget=options.workerData.timeBudgetMs??30000;workers.push(this);queueMicrotask(()=>this.emit('message',{kind:'ready'}));}
    async terminate(){this.terminated=true;return 0;}
    expired(elapsed:number){return !this.terminated&&elapsed>=this.budget;}
  }
  const ipc=Object.assign(new EventEmitter(),{pid:4242,connected:true,argv:['node','entry','/neutral/app.ts'],exitCode:0,send(){},kill(group:number){signals.push(group);return true;}});
  const run=runInNewContext(ts.transpileModule(body+';runLocalDevRuntimeFootprintEntry;',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,{
    process:ipc,Worker:InertWorker,URL,performance:{now:()=>0},Date:{now:()=>0},
    localDevRuntimeStartupHandoffRemaining,readLocalDevQueryProcessBoot:()=>({initializationBudgetMs:180000,proofDeadlineMs:60000,input:{entrypoint:'/neutral/app.ts',runtimeFootprintBaseline:baseline}}),readLocalRuntimeCompilerProcessRequest:()=>({timeBudgetMs:180000,proofDeadlineMs:60000,input:{entrypoint:'/neutral/app.ts'}}),withCompilerModuleLoadWitness:async()=>{throw Error('INERT_STOP');},
    localDevRuntimeFootprintRoots:async()=>{roots++;return ['/neutral'];},reportLocalDevRuntimeFootprintDiagnostic:async(_value:unknown,phase:unknown,kind:unknown)=>{if(kind==='refused')refusedPhases.push(phase);},reportLocalDevRuntimeStartupImminent:async()=>{},usesInstalledCompilerOwnedToolchain:async()=>{toolchains++;return false;},
    snapshotCompilerExecutionUnitReference:()=>({}),readLocalDevCompilerUnitOpenCheck:()=>unitCheck,
    openCompilerExecutionUnit:async(_entrypoint:string,_reference:unknown,options:Readonly<{proofDeadlineMs:number}>)=>{
      units++;opened();expect(options.proofDeadlineMs).toBe(60000);return unit;
    },localDevQueryProcessFailurePhases,readCompilerBootstrapFailurePhase,compilerFailureRootCause,
  });
  const done=run(mode);ipc.emit('message',{});
  if(mode==='warm'&&(!baseline||typeof baseline!=='object'||!('state'in baseline)||baseline.state!=='complete'||!('compilerUnit'in baseline))&&!removeBaselineCheck){
    await done;expect(signals).toEqual([-4242]);return {refusedPhases,roots,toolchains,units};
  }
  await entered;
  const aliveAfter31s=workers.every(worker=>!worker.expired(31000)),boundedAtOriginalDeadline=workers.some(worker=>worker.expired(180000));
  rejectUnit(Error('INERT_COMPLETE'));await done;
  expect(signals).toEqual([-4242]);
  if(removeBaselineCheck||unitCheck)return {refusedPhases,roots,toolchains,units};
  return {workers:workers.length,aliveAfter31s,boundedAtOriginalDeadline};
}
const modes:readonly('cold'|'warm')[]=['cold','warm'];
it.each(modes)('actual%s entry keeps a slow unit open after31s under its original finite budget',async mode=>{
  expect(await heldUnitStartup(mode)).toEqual({workers:2,aliveAfter31s:true,boundedAtOriginalDeadline:true});
});
it.each(modes)('removing the actual%s handoff expires the original30s fence during that same held unit',async mode=>{
  expect(await heldUnitStartup(mode,true)).toEqual({workers:1,aliveAfter31s:false,boundedAtOriginalDeadline:true});
});

it.each(modes)('actual%s entry refuses an undecodable packet before successor or unit work',async mode=>{
  const path=new URL('../src/pipeline/local-dev-runtime-footprint-entry.ts',import.meta.url),text=readFileSync(path,'utf8');
  const ast=ts.createSourceFile(path.pathname,text,ts.ScriptTarget.Latest,true),entry=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='runLocalDevRuntimeFootprintEntry');
  if(!entry||!ts.isFunctionDeclaration(entry)||!entry.body)throw Error('ENTRY_MISSING');
  const body=entry.getText(ast).replace('export async function','async function').replaceAll('import.meta.url',JSON.stringify(path.href));
  const budgets:(number|undefined)[]=[],signals:number[]=[];let heavy=0;
  class InertWorker extends EventEmitter{constructor(_url:URL,options:{workerData:{timeBudgetMs?:number}}){super();budgets.push(options.workerData.timeBudgetMs);queueMicrotask(()=>this.emit('message',{kind:'ready'}));}async terminate(){return 0;}}
  const ipc=Object.assign(new EventEmitter(),{pid:4242,connected:true,argv:['node','entry','/neutral/app.ts'],send(){},kill(group:number){signals.push(group);return true;}});
  const run=runInNewContext(ts.transpileModule(body+';runLocalDevRuntimeFootprintEntry;',{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,{
    process:ipc,Worker:InertWorker,URL,performance:{now:()=>0},Date:{now:()=>0},
    readLocalDevQueryProcessBoot:()=>undefined,readLocalRuntimeCompilerProcessRequest:()=>undefined,
    reportLocalDevRuntimeFootprintDiagnostic:async()=>{},reportLocalDevRuntimeStartupImminent:async()=>{},
    localDevRuntimeStartupHandoffRemaining:()=>{throw Error('INVALID_PACKET_MUST_NOT_HAND_OFF');},
    localDevRuntimeFootprintRoots:async()=>{heavy++;throw Error('INVALID_PACKET_MUST_NOT_OPEN_ROOTS');},
    openCompilerExecutionUnit:async()=>{heavy++;throw Error('INVALID_PACKET_MUST_NOT_OPEN_UNIT');},
    readCompilerBootstrapFailurePhase,
    compilerFailureRootCause,
  });
  const done=run(mode);ipc.emit('message',{});await done;
  expect(budgets).toEqual([undefined]);expect(heavy).toBe(0);expect(signals).toEqual([-4242]);
});

// These are decoded private DTO seams only; no actual artifact is opened.
it.each(['unobserved','unsupported','root','capacity','currentness'])('actual warm entry reports unavailable %s cold baseline before roots/toolchain/unit work',async check=>{
  expect(await heldUnitStartup('warm',false,{state:'unavailable',check})).toEqual({refusedPhases:['runtime-footprint-cold-baseline'],roots:0,toolchains:0,units:0});
});
it.each([undefined,null,{}, {state:'complete'}])('actual warm entry distinguishes absent/legacy unit reference from a manifest read (%s)',async baseline=>{
  expect(await heldUnitStartup('warm',false,baseline)).toEqual({refusedPhases:['runtime-footprint-cold-baseline'],roots:0,toolchains:0,units:0});
});
it('removing the actual baseline boundary reaches unit work for that same unavailable DTO',async()=>{
  expect(await heldUnitStartup('warm',false,{state:'unavailable',check:'unobserved'},true)).toEqual({refusedPhases:['compiler-unit-currentness'],roots:1,toolchains:1,units:1});
});

it('a present reference followed by an inert actual unit-open manifest refusal keeps the distinct manifest phase',async()=>{
  expect(await heldUnitStartup('warm',false,{state:'complete',compilerUnit:{neutral:true}},false,'manifest')).toEqual({refusedPhases:['compiler-unit-manifest'],roots:1,toolchains:1,units:1});
});
