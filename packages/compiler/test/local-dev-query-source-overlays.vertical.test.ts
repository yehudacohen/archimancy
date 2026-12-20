import{it,expect}from'vitest';
import{createSourceOverlaySet,advanceSourceOverlaySet,type SourceOverlaySet}from'../src/pipeline/local-dev-query-source-overlays.js';
const a='export const a=register((x)=>{return x+1;});',b='export const b=register((y)=>{return y+1;});';
function position(source:string,text:string){const at=source.indexOf(text),lines=source.slice(0,at).split('\n');if(at<0)throw Error('NEUTRAL_POSITION');return{line:lines.length,column:(lines.at(-1)?.length??0)+1};}
function set(value:ReturnType<typeof createSourceOverlaySet>):SourceOverlaySet{if(value.kind!=='source-overlays')throw Error('NEUTRAL_SET');return value;}
function apply(owner:SourceOverlaySet,module:string,source:string){const candidate=owner.inspect(module,source);return set(advanceSourceOverlaySet(owner,candidate));}
function pair(){return set(createSourceOverlaySet([{sourceName:'a.ts',source:a,callbacks:[position(a,'(x)')]},{sourceName:'b.ts',source:b,callbacks:[position(b,'(y)')]}]));}
it('retains prior module overlays through A to B to A without mutating any prior set',()=>{
 const zero=pair(),one=apply(zero,'a.ts',a.replace('x+1','x+1000')),two=apply(one,'b.ts',b.replace('y+1','y+2000')),three=apply(two,'a.ts',a.replace('x+1','x+3000'));
 expect(zero.bodies()).toEqual([]);expect(one.bodies()).toHaveLength(1);expect(two.bodies()).toHaveLength(2);expect(three.bodies().map(x=>x.callbackSource)).toEqual(['(x)=>{return x+3000;}','(y)=>{return y+2000;}']);
 expect(two.bodies()[0]?.callbackSource).toContain('x+1000');
});
it('preserves cold positions and both edits in one module after length and line shifts',()=>{
 const source=a+'\n'+b,zero=set(createSourceOverlaySet([{sourceName:'both.ts',source,callbacks:[position(source,'(x)'),position(source,'(y)')]}]));
 const first=source.replace('return x+1;','\n const longer=12345;\n return x+longer;'),one=apply(zero,'both.ts',first),two=apply(one,'both.ts',first.replace('y+1','y+999'));
 expect(two.bodies().map(x=>x.position)).toEqual([position(source,'(x)'),position(source,'(y)')]);expect(two.bodies()[1]?.baselineCallbackSource).toBe('(y)=>{return y+1;}');expect(two.bodies()[0]?.callbackSource).toContain('longer');
});
it('removes an exact return-to-cold overlay while retaining the other committed syntax edit',()=>{
 const one=apply(pair(),'a.ts',a.replace('x+1','x+2')),two=apply(one,'b.ts',b.replace('y+1','y+3')),three=apply(two,'a.ts',a);
 expect(three.bodies()).toHaveLength(1);expect(three.bodies()[0]?.sourceName).toBe('b.ts');expect(three.bodies()[0]?.callbackSource).toContain('y+3');
});
it('does not advance on inspect or accept old candidates against the next set',()=>{
 const zero=pair(),candidate=zero.inspect('a.ts',a.replace('x+1','x+2'));expect(zero.bodies()).toEqual([]);const next=set(advanceSourceOverlaySet(zero,candidate));
 expect(advanceSourceOverlaySet(next,candidate)).toEqual({kind:'checkpoint-required',reason:'overlay-origin'});expect(zero.inspect('a.ts',a)).toEqual({kind:'unchanged'});
});
it('rejects clones and foreign/proxy candidates without touching hooks',()=>{
 const zero=pair(),candidate=zero.inspect('a.ts',a.replace('x+1','x+2'));let calls=0;const proxy=new Proxy({},{get(){calls++;throw Error('hook');},getPrototypeOf(){calls++;throw Error('hook');}});
 for(const value of[{...candidate},proxy])expect(advanceSourceOverlaySet(zero,value)).toEqual({kind:'checkpoint-required',reason:'overlay-origin'});
 expect(advanceSourceOverlaySet({...zero},candidate)).toEqual({kind:'checkpoint-required',reason:'overlay-origin'});expect(advanceSourceOverlaySet(pair(),candidate)).toEqual({kind:'checkpoint-required',reason:'overlay-origin'});expect(calls).toBe(0);
});
it('keeps unknown modules, structural edits and simultaneous body edits on the cold path',()=>{
 const zero=pair();expect(zero.inspect('unknown',a)).toMatchObject({kind:'checkpoint-required'});expect(zero.inspect('a.ts',a+'\n')).toMatchObject({kind:'checkpoint-required'});
 const source=a+'\n'+b,both=set(createSourceOverlaySet([{sourceName:'both',source,callbacks:[position(source,'(x)'),position(source,'(y)')]}]));
 expect(both.inspect('both',source.replace('x+1','x+2').replace('y+1','y+2'))).toMatchObject({kind:'checkpoint-required'});
});
it('bounds only the prototype dev candidate set and rejects duplicate captured module names',()=>{
 const row={sourceName:'a',source:a,callbacks:[position(a,'(x)')]};expect(createSourceOverlaySet([])).toMatchObject({kind:'checkpoint-required'});expect(createSourceOverlaySet([row,row])).toEqual({kind:'checkpoint-required',reason:'overlay-module'});
 expect(createSourceOverlaySet(Array.from({length:65},(_,i)=>({...row,sourceName:String(i)})))).toEqual({kind:'checkpoint-required',reason:'overlay-capacity'});
});
it('never evaluates source and exposes frozen data only, not a Ready or capture grant',()=>{
 const source='throw Error("MUST_NOT_EXECUTE");\n'+a,zero=set(createSourceOverlaySet([{sourceName:'inert',source,callbacks:[position(source,'(x)')]}])),next=apply(zero,'inert',source.replace('x+1','x+2'));
 expect(Object.isFrozen(next)).toBe(true);expect(Object.isFrozen(next.bodies())).toBe(true);expect(Object.isFrozen(next.bodies()[0])).toBe(true);expect(next.bodies()[0]?.remainingChecks).toContain('capture-closure');
});

import{createHash}from'node:crypto';
it('refreshes every retained same-module overlay to the latest module digest without changing cold identity',()=>{
 const source=a+'\n'+b,zero=set(createSourceOverlaySet([{sourceName:'both.ts',source,callbacks:[position(source,'(x)'),position(source,'(y)')]}])),first=source.replace('x+1','x+111'),one=apply(zero,'both.ts',first),second=first.replace('y+1','y+222'),two=apply(one,'both.ts',second);
 const expected='sha256:'+createHash('sha256').update(second).digest('hex');expect(two.bodies().map(body=>body.nextSourceDigest)).toEqual([expected,expected]);expect(one.bodies()[0]?.nextSourceDigest).not.toBe(expected);expect(two.bodies().map(body=>body.baselineCallbackSource)).toEqual(['(x)=>{return x+1;}','(y)=>{return y+1;}']);
});

import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import { realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import {observeLocalDevBodyModuleCurrent} from '../src/pipeline/local-dev-body-module-currentness.js';
it('reproves all same-module overlays against actual current bytes after a sibling edit',async()=>{
 const root=await mkdtemp(join(tmpdir(), 'neutral-query-overlays-'));
 if(!root.startsWith(join(realpathSync(tmpdir()), 'neutral-query-overlays-')))throw Error('NEUTRAL_ROOT');
 try{
  const path=join(root,'authored.ts'),source=a+'\n'+b;
  await writeFile(path,source,{mode:0o600});
  const zero=set(createSourceOverlaySet([{sourceName:path,source,callbacks:[position(source,'(x)'),position(source,'(y)')]}]));
  const first=source.replace('x+1','x+12345'),one=apply(zero,path,first);await writeFile(path,first);
  const previous=one.bodies()[0];if(!previous)throw Error('NEUTRAL_BODY');await expect(observeLocalDevBodyModuleCurrent(previous)).resolves.toMatchObject({realPath:path});
  const second=first.replace('y+1','y+6789'),two=apply(one,path,second);await writeFile(path,second);
  await expect(observeLocalDevBodyModuleCurrent(previous)).rejects.toThrow('check=file-digest');
  for(const body of two.bodies())await expect(observeLocalDevBodyModuleCurrent(body)).resolves.toMatchObject({realPath:path});
 }finally{if(root.startsWith(join(realpathSync(tmpdir()), 'neutral-query-overlays-')))await rm(root,{recursive:true,force:true});}
});
