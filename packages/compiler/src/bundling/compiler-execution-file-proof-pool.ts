function runBoundedProofPool<T>(count:number,concurrency:number,use:(index:number)=>Promise<T>):Promise<readonly T[]>{
 if(!Number.isSafeInteger(count)||count<0||count>16384||typeof use!=='function')return Promise.reject(new Error('COMPILER_FILE_PROOF_POOL_INPUT_INVALID'));
 return (async()=>{
  const rows:T[]=new Array<T>(count);let next=0,failed=false,cause:unknown;
  const worker=async()=>{
   while(!failed&&next<count){const index=next++;
    try{rows[index]=await use(index);}
    catch(error){if(!failed){failed=true;cause=error;}}
   }
  };
  await Promise.all(Array.from({length:Math.min(concurrency,count)},()=>worker()));
  if(failed)throw cause;
  return Object.freeze(rows);
 })();
}
/** @internal Eight descriptor proofs at most. File/hash/ancestor/currentness
 * policy stays in the caller. A refusal stops new work and joins EVERY already
 * accepted proof before it escapes; neither failure nor close abandons an fd.
 * Results retain manifest order, never completion order. No timer/authority,
 * read cache, changed baseline, process, loader or caller-selectable cap. */
export async function joinCompilerExecutionFileProofs<T>(count:number,use:(index:number)=>Promise<T>):Promise<readonly T[]>{
 return runBoundedProofPool(count,8,use);
}
/** @internal Bounded stat-only proof pool (32 workers). Callers that fall back
 * to opening file descriptors must gate open() through createCompilerExecutionOpenGate
 * so open descriptors stay bounded at 8 while pure lstat/stat/realpath sweeps fan out. */
export async function joinCompilerExecutionStatProofs<T>(count:number,use:(index:number)=>Promise<T>):Promise<readonly T[]>{
 return runBoundedProofPool(count,32,use);
}
/** @internal FIFO semaphore bounding concurrent descriptor opens to at most 8. */
export function createCompilerExecutionOpenGate(limit=8){
 let active=0;const waiters:(()=>void)[]=[];
 return async<T>(use:()=>Promise<T>):Promise<T>=>{
  if(active>=limit)await new Promise<void>(resolve=>{waiters.push(resolve);});
  active++;
  try{return await use();}
  finally{active--;const next=waiters.shift();if(next)next();}
 };
}
