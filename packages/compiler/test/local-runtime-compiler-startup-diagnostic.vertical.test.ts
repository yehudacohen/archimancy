import {expect,it} from 'vitest';
import {localDevRuntimeFootprintDiagnostic,readLocalRuntimeCompilerStartupDiagnostic} from '../src/pipeline/local-dev-runtime-footprint-refusal.js';
import {compilerFailureRootCause,formatCompilerFailureCause} from '../src/pipeline/compiler-failure-cause.js';
const request={nonce:'a'.repeat(64),binding:`sha256:${'b'.repeat(64)}`};
it('accepts only correlated closed cold startup/refusal packets, never a result or deadline',()=>{
 for(const phase of ['footprint-roots','cold-bootstrap-handoff','compiler-unit-open','witness-install','cold-entry-import','cold-watchdog-handoff','cold-entry-running','footprint-close']as const){
  for(const kind of ['startup','refused']as const){const packet=localDevRuntimeFootprintDiagnostic(request,phase,kind);expect(readLocalRuntimeCompilerStartupDiagnostic(packet,request)).toEqual(packet);expect(Object.isFrozen(readLocalRuntimeCompilerStartupDiagnostic(packet,request))).toBe(true);}
 }
 const packet=localDevRuntimeFootprintDiagnostic(request,'compiler-unit-open','startup');
 for(const bad of [{...packet,nonce:'0'.repeat(64)},{...packet,binding:`sha256:${'0'.repeat(64)}`},{...packet,apiVersion:'unknown'},{...packet,kind:'result'},{...packet,kind:'ready'},{...packet,phase:'/private'},{...packet,timeBudgetMs:999999},{...packet,secret:'PRIVATE'},[],null,undefined])expect(readLocalRuntimeCompilerStartupDiagnostic(bad,request)).toBeUndefined();
});
it('does not invoke accessor/proxy/prototype hooks or accept symbol/inherited fields',()=>{
 let calls=0;const deny=()=>{calls++;throw Error('PRIVATE');};
 const packet=localDevRuntimeFootprintDiagnostic(request,'compiler-unit-open','startup');
 if(!packet)throw new Error('NEUTRAL_STARTUP_PACKET_REQUIRED');
 for(const key of ['apiVersion','kind','nonce','binding','phase']){const value={...packet};Object.defineProperty(value,key,{get:deny,enumerable:true});expect(readLocalRuntimeCompilerStartupDiagnostic(value,request)).toBeUndefined();}
 const proxy=new Proxy({},{getPrototypeOf:deny,ownKeys:deny,getOwnPropertyDescriptor:deny});
 expect(readLocalRuntimeCompilerStartupDiagnostic(proxy,request)).toBeUndefined();
 expect(readLocalRuntimeCompilerStartupDiagnostic({...packet,[Symbol('private')]:1},request)).toBeUndefined();
 expect(readLocalRuntimeCompilerStartupDiagnostic(Object.create(packet),request)).toBeUndefined();expect(calls).toBe(0);
});
it('names a refusal by its innermost error, bounded and redacted, and never a startup packet',()=>{
 const root=Object.assign(new Error('NEUTRAL_LAYOUT_PACKAGE_REFUSED check=metadata at /private/root/node_modules/pkg/package.json TOKEN=secret'),{});
 const wrapped=new Error('LOCAL_DEV_RUNTIME_FOOTPRINT_CHECKPOINT_REQUIRED check=compiler-unit',{cause:new Error('COMPILER_EXECUTION_UNIT_UNAVAILABLE check=layout',{cause:new AggregateError([root],'AGGREGATE')})});
 const cause=compilerFailureRootCause(wrapped);
 expect(cause).toEqual({errorClass:'Error',code:'NEUTRAL_LAYOUT_PACKAGE_REFUSED',message:'NEUTRAL_LAYOUT_PACKAGE_REFUSED check=metadata at <path>/package.json TOKEN=<redacted>',at:expect.stringMatching(/\.ts:\d+$/u)});
 if(!cause)throw new Error('NEUTRAL_CAUSE_REQUIRED');
 const packet=localDevRuntimeFootprintDiagnostic(request,'compiler-unit-layout','refused',cause);
 expect(readLocalRuntimeCompilerStartupDiagnostic(packet,request)).toEqual(packet);
 expect(formatCompilerFailureCause(cause)).toMatch(/^Error: NEUTRAL_LAYOUT_PACKAGE_REFUSED check=metadata at <path>\/package.json TOKEN=<redacted> \(.+\.ts:\d+\)$/u);
 // A startup packet never carries a cause, and an unredacted cause is refused.
 expect(localDevRuntimeFootprintDiagnostic(request,'compiler-unit-layout','startup',cause)).not.toHaveProperty('cause');
 expect(readLocalRuntimeCompilerStartupDiagnostic({...packet,kind:'startup'},request)).toBeUndefined();
 expect(readLocalRuntimeCompilerStartupDiagnostic({...packet,cause:{errorClass:'Error',message:'at /private/root/secret.txt'}},request)).toBeUndefined();
 expect(readLocalRuntimeCompilerStartupDiagnostic({...packet,cause:{...cause,extra:1}},request)).toBeUndefined();
});
