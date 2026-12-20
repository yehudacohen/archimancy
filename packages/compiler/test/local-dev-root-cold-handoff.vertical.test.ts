// Actual root method/helper and serial reservation run over inert owner seams.
// No process, Worker, loader hook, SDK unit, provider or application executes.
import {readFileSync} from 'node:fs';
import {runInNewContext} from 'node:vm';
import ts from 'typescript';
import {afterEach,expect,it,vi} from 'vitest';
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers();});
function model(removeHandoff=false,failRetirement=false){
 const text=readFileSync(new URL('../src/pipeline/local-application-runtime.ts',import.meta.url),'utf8'),ast=ts.createSourceFile('runtime.ts',text,ts.ScriptTarget.Latest,true);
 const factory=ast.statements.find(n=>ts.isFunctionDeclaration(n)&&n.name?.text==='createApiLocalQueryCompilerLifetime');if(!factory)throw Error('FACTORY_MISSING');
 const names=new Set(['rootColdDecision','rootColdRetirement','handoffRootToCold']);const declarations:ts.VariableStatement[]=[],members:ts.MethodDeclaration[]=[];
 const visit=(n:ts.Node)=>{if(ts.isVariableStatement(n)&&n.declarationList.declarations.some(d=>ts.isIdentifier(d.name)&&names.has(d.name.text)))declarations.push(n);if(ts.isMethodDeclaration(n)&&n.name.getText(ast)==='requestNext')members.push(n);ts.forEachChild(n,visit);};visit(factory);if(declarations.length!==3||members.length!==1||!members[0])throw Error('ACTUAL_HANDOFF_MISSING');
 let member=members[0].getText(ast);
 if(removeHandoff){const calls:ts.CallExpression[]=[];const scan=(n:ts.Node)=>{if(ts.isCallExpression(n)&&ts.isIdentifier(n.expression)&&n.expression.text==='handoffRootToCold')calls.push(n);ts.forEachChild(n,scan);};scan(members[0]);if(calls.length<2)throw Error('REMOVAL_MISSING');for(const call of calls){const arg=call.arguments[0];if(!arg)throw Error('ARGUMENT_MISSING');member=member.replace(call.getText(ast),arg.getText(ast));}}
 const processText=readFileSync(new URL('../src/pipeline/local-runtime-compiler-process.ts',import.meta.url),'utf8'),processAst=ts.createSourceFile('process.ts',processText,ts.ScriptTarget.Latest,true);
 const reservation=processAst.statements.filter(n=>ts.isFunctionDeclaration(n)&&['reserve','beforeDeadline'].includes(n.name?.text??''));if(reservation.length!==2)throw Error('RESERVATION_MISSING');
 let releaseWarm=()=>{},retirements=0;
 const owner={prepareNextModule:async()=>({kind:'checkpoint-required',reason:'source'}),retireCompiler:async()=>{retirements++;if(failRetirement)throw Error('INERT_UNCERTAIN');releaseWarm();}};
 const code='let slots=Promise.resolve();\n'+reservation.map(n=>n.getText(processAst)).join('\n')+'\n'+declarations.map(n=>n.getText(ast)).join('\n')+'\n({reserve,next:({'+member+'}).requestNext})';
 const vm=runInNewContext(ts.transpileModule(code,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText,{owner,selection:{rootModules:[]},current:async()=>{},run:(use:()=>Promise<unknown>)=>use(),servingArtifactIds:undefined,rootCandidates:new WeakMap(),lowerCandidate:()=>{throw Error('NO_WARM_DISPATCH');},retirementFailure:()=>Error('RETIREMENT_UNCONFIRMED'),queryApiFailure:()=>Error('CLOSED'),performance:{now:()=>0},setTimeout,clearTimeout,failure:(code:string)=>Error(code)});
 return{...vm,setWarmRelease(value:()=>void){releaseWarm=value;},retirements:()=>retirements};
}
it('releases its owned compiler slot before returning a cold decision',async()=>{
 vi.useFakeTimers();const m=model(),release=await m.reserve(1000);m.setWarmRelease(release);
 try{expect(await m.next()).toEqual({kind:'checkpoint-required',reason:'source'});expect(m.retirements()).toBe(1);const cold=await m.reserve(1000);cold();expect(await m.next()).toEqual({kind:'checkpoint-required',reason:'source'});expect(m.retirements()).toBe(1);}finally{release();}
});
it('removing the real handoff reproduces the serial-slot cold timeout without starting any child',async()=>{
 vi.useFakeTimers();const m=model(true),release=await m.reserve(1000);m.setWarmRelease(release);
 try{expect(await m.next()).toEqual({kind:'checkpoint-required',reason:'source'});expect(m.retirements()).toBe(0);const cold=m.reserve(1000);const denied=expect(cold).rejects.toThrow('LOCAL_RUNTIME_COMPILER_PROCESS_TIMEOUT');await vi.advanceTimersByTimeAsync(1001);await denied;}finally{release();}
});
it('uncertain writer retirement never returns a cold continuation and remains sticky',async()=>{
 vi.useFakeTimers();const m=model(false,true),release=await m.reserve(1000);m.setWarmRelease(release);
 try{await expect(m.next()).rejects.toThrow('RETIREMENT_UNCONFIRMED');await expect(m.next()).rejects.toThrow('RETIREMENT_UNCONFIRMED');expect(m.retirements()).toBe(1);}finally{release();}
});
