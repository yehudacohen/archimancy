import {expect,it} from 'vitest';
import {createLocalDevModuleBodyTracker,isLocalDevBodySourceCandidate,rebaseLocalDevModuleBodyTracker} from '../src/pipeline/local-dev-body-source-tracker.js';
const source='export const a=register((x)=>{return x+1;});\nexport const b=register(function(y){return y+1;});';
function position(text:string,part:string){const at=text.indexOf(part);if(at<0)throw Error('NEUTRAL_POSITION');const lines=text.slice(0,at).split('\n');return{line:lines.length,column:(lines.at(-1)?.length??0)+1};}
function capture(text=source,parts=['(x)=>','function(y)']){const result=createLocalDevModuleBodyTracker({sourceName:'neutral.ts',source:text,callbacks:parts.map(part=>position(text,part))});if(result.kind!=='captured')throw Error('NEUTRAL_CAPTURE');return result;}
it('independently verifies cumulative bodies against the cold template with line and length shifts',()=>{
 const changed=source.replace('return x+1;','\n const n=123456;\n return x+n;').replace('y+1','y+6789'),result=capture().inspectAll(changed);
 expect(result.kind).toBe('body-set-candidate');if(result.kind!=='body-set-candidate')throw Error('NEUTRAL_SET');expect(result.bodies).toHaveLength(2);expect(result.bodies.map(body=>body.position)).toEqual([position(source,'(x)=>'),position(source,'function(y)')]);expect(result.bodies.map(body=>body.callbackSource)).toEqual(['(x)=>{\n const n=123456;\n return x+n;}','function(y){return y+6789;}']);expect(result.bodies.every(body=>body.nextSourceDigest===result.nextSourceDigest)).toBe(true);expect(Object.isFrozen(result.bodies)).toBe(true);
});
it('issues only syntax provenance for its actual candidates, never copied source claims',()=>{
 const result=capture().inspectAll(source.replace('x+1','x+2').replace('y+1','y+3'));if(result.kind!=='body-set-candidate')throw Error('NEUTRAL_SET');for(const body of result.bodies){expect(isLocalDevBodySourceCandidate(body)).toBe(true);expect(isLocalDevBodySourceCandidate({...body})).toBe(false);expect(body.remainingChecks).toContain('source-currentness');expect(body.remainingChecks).toContain('capture-closure');}
});
it('omits unchanged cold bodies and reports exact cold restoration as unchanged',()=>{
 const tracker=capture(),one=tracker.inspectAll(source.replace('y+1','y+22'));expect(one.kind).toBe('body-set-candidate');if(one.kind!=='body-set-candidate')throw Error('NEUTRAL_SET');expect(one.bodies).toHaveLength(1);expect(one.bodies[0]?.position).toEqual(position(source,'function(y)'));expect(tracker.inspectAll(source)).toEqual({kind:'unchanged',sourceDigest:tracker.baselineSourceDigest});
});
it.each([['parameter',source.replace('(x)=>','(other)=>').replace('y+1','y+2')],['declaration',source.replace('const b','let b').replace('x+1','x+2')],['import',`import never from 'never-load';\n${source.replace('x+1','x+2')}`],['trailing',`${source.replace('x+1','x+2')}\n`]])('keeps %s changes outside the body-only set',(_,changed)=>{expect(capture().inspectAll(changed).kind).toBe('checkpoint-required');});
it('rejects duplicate and nested callback captures instead of guessing which body owns an edit',()=>{
 expect(capture(source,['(x)=>','(x)=>']).inspectAll(source.replace('x+1','x+2'))).toEqual({kind:'checkpoint-required',reason:'ambiguous-callback-body'});
 const nested='export const x=(a)=>{return (b)=>{return b+1;};};';expect(capture(nested,['(a)=>','(b)=>']).inspectAll(nested.replace('b+1','b+2'))).toEqual({kind:'checkpoint-required',reason:'ambiguous-callback-body'});
});
it('still proves the original cold template from a rebased tracker',()=>{
 const tracker=capture(),first=source.replace('x+1','x+111'),candidate=tracker.inspect(first);if(candidate.kind!=='body-candidate')throw Error('NEUTRAL_BODY');const rebased=rebaseLocalDevModuleBodyTracker(tracker,candidate);if(rebased.kind!=='captured')throw Error('NEUTRAL_REBASE');const result=rebased.inspectAll(first.replace('y+1','y+222'));if(result.kind!=='body-set-candidate')throw Error('NEUTRAL_SET');expect(result.bodies).toHaveLength(2);expect(result.baselineSourceDigest).toBe(tracker.baselineSourceDigest);expect(result.bodies[0]?.baselineCallbackSource).toBe('(x)=>{return x+1;}');
});
it('does not execute authored imports or initializers while inspecting all bodies',()=>{
 const text=`import never from 'never-load';\nthrow Error('MUST_NOT_EXECUTE');\n${source}`;const result=capture(text).inspectAll(text.replace('x+1','x+9').replace('y+1','y+8'));expect(result.kind).toBe('body-set-candidate');
});
it('retains the syntax and module byte ceilings',()=>{
 expect(capture().inspectAll(source.replace('x+1','('))).toEqual({kind:'checkpoint-required',reason:'module-syntax'});expect(capture().inspectAll('x'.repeat(4*1024*1024+1))).toEqual({kind:'checkpoint-required',reason:'source-size'});
});

it('can describe every current captured body, including a return to cold, without inventing Ready',()=>{
 const tracker=capture();for(const text of [source,source.replace('x+1','x+99')]){const result=tracker.inspectAll(text,true);if(result.kind!=='body-set-candidate')throw Error('NEUTRAL_SET');expect(result.bodies).toHaveLength(2);expect(result.bodies.every(isLocalDevBodySourceCandidate)).toBe(true);expect(result.bodies[1]?.callbackSource).toBe('function(y){return y+1;}');expect(result.bodies.every(body=>body.nextSourceDigest===result.nextSourceDigest)).toBe(true);}
});
it('refuses a malformed all-captured mode instead of treating a truthy value as selection',()=>{const tracker=capture();expect(Reflect.apply(tracker.inspectAll,tracker,[source,'true'])).toEqual({kind:'checkpoint-required',reason:'candidate-origin'});});

import{selectLocalDevModuleBodyCallbacks}from'../src/pipeline/local-dev-body-source-tracker.js';
it('selects a supported cold subset while leaving a function declaration outside its editable bodies',()=>{const text='function unsupported(x){return x+1;}\n'+source,selected=selectLocalDevModuleBodyCallbacks({sourceName:'neutral.ts',source:text,callbacks:[position(text,'function unsupported'),position(text,'(x)=>'),position(text,'function(y)')]});if(selected.kind!=='callback-selection')throw Error('NEUTRAL_SELECTION');expect(selected.rejected).toBe(1);expect(selected.callbacks).toEqual([position(text,'(x)=>'),position(text,'function(y)')]);const tracker=createLocalDevModuleBodyTracker({sourceName:'neutral.ts',source:text,callbacks:selected.callbacks});if(tracker.kind!=='captured')throw Error('NEUTRAL_CAPTURE');expect(tracker.inspectAll(text.replace('x+1','x+9')).kind).toBe('checkpoint-required');expect(tracker.inspectAll(text.replace('y+1','y+9')).kind).toBe('body-set-candidate');});
it('excludes all ambiguous captures while retaining an unrelated valid callback',()=>{const text='export const outer=(a)=>{return (b)=>{return b+1;};};\n'+source;const selected=selectLocalDevModuleBodyCallbacks({sourceName:'neutral.ts',source:text,callbacks:[position(text,'(a)=>'),position(text,'(b)=>'),position(text,'(x)=>'),position(text,'(x)=>'),position(text,'function(y)')]});if(selected.kind!=='callback-selection')throw Error('NEUTRAL_SELECTION');expect(selected.rejected).toBe(4);expect(selected.callbacks).toEqual([position(text,'function(y)')]);});
