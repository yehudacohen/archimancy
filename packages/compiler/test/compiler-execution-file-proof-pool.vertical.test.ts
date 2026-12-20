// In-process scheduling only: no file, child, Worker, loader, signal or provider.
import {expect,it} from 'vitest';
import {createCompilerExecutionOpenGate,joinCompilerExecutionFileProofs,joinCompilerExecutionStatProofs} from '../src/bundling/compiler-execution-file-proof-pool.js';
function held(){let release:()=>void=()=>{};const promise=new Promise<void>(yes=>{release=yes;});return {promise,release};}
it('bounds accepted proofs to eight and retains manifest order across reversed completion',async()=>{
 const gates=Array.from({length:19},()=>held());let active=0,maximum=0;const entered:number[]=[],closed:number[]=[];
 const pending=joinCompilerExecutionFileProofs(19,async index=>{entered.push(index);active++;maximum=Math.max(maximum,active);try{await gates[index]?.promise;return `member-${index}`;}finally{active--;closed.push(index);}});
 expect(entered).toEqual([0,1,2,3,4,5,6,7]);expect(active).toBe(8);
 for(let index=18;index>=0;index--)gates[index]?.release();
 const result=await pending;expect(result).toEqual(Array.from({length:19},(_,i)=>`member-${i}`));expect(maximum).toBe(8);expect(active).toBe(0);expect(closed).toHaveLength(19);expect(Object.isFrozen(result)).toBe(true);
});
it.each(['async','sync','undefined'] as const)('stops new dispatch and joins accepted proofs after a %s failure',async mode=>{
 const gates=Array.from({length:8},()=>held()),cause=mode==='undefined'?undefined:new Error('NEUTRAL_MEMBER_REFUSED');let settled=false;const entered:number[]=[],closed:number[]=[];
 const pending=joinCompilerExecutionFileProofs(24,index=>{entered.push(index);if(index===0&&mode==='sync')throw cause;return (async()=>{try{await gates[index]?.promise;if(index===0)throw cause;return index;}finally{closed.push(index);}})();});
 void pending.then(()=>{settled=true;},()=>{settled=true;});
 if(mode==='sync'){await expect(pending).rejects.toBe(cause);expect(entered).toEqual([0]);return;}
 expect(entered).toEqual([0,1,2,3,4,5,6,7]);gates[0]?.release();await new Promise<void>(yes=>setImmediate(yes));
 expect(settled).toBe(false);expect(entered).toHaveLength(8);
 for(let index=1;index<8;index++)gates[index]?.release();
 await expect(pending).rejects.toBe(cause);expect(closed.sort((a,b)=>a-b)).toEqual([0,1,2,3,4,5,6,7]);expect(entered).toHaveLength(8);
});
it('handles an empty set without accepting work and refuses invalid bounds',async()=>{let calls=0;expect(await joinCompilerExecutionFileProofs(0,async()=>{calls++;})).toEqual([]);expect(calls).toBe(0);
 for(const n of [-1,1.1,NaN,16385])await expect(joinCompilerExecutionFileProofs(n,async()=>0)).rejects.toThrow('COMPILER_FILE_PROOF_POOL_INPUT_INVALID');
});
it('fans stat proofs up to 32 while bounding descriptor opens to 8 and retaining manifest order',async()=>{
 const gates=Array.from({length:40},()=>held()),openGate=createCompilerExecutionOpenGate(8);
 let activeStat=0,maxStat=0,activeOpen=0,maxOpen=0;
 const pending=joinCompilerExecutionStatProofs(40,async index=>{
  activeStat++;maxStat=Math.max(maxStat,activeStat);
  try{
   return await openGate(async()=>{
    activeOpen++;maxOpen=Math.max(maxOpen,activeOpen);
    try{await gates[index]?.promise;return `stat-${index}`;}
    finally{activeOpen--;}
   });
  }finally{activeStat--;}
 });
 expect(activeStat).toBe(32);expect(activeOpen).toBe(8);
 for(let index=39;index>=0;index--)gates[index]?.release();
 const result=await pending;
 expect(result).toEqual(Array.from({length:40},(_,i)=>`stat-${i}`));
 expect(maxStat).toBe(32);expect(maxOpen).toBe(8);expect(activeStat).toBe(0);expect(activeOpen).toBe(0);
});
