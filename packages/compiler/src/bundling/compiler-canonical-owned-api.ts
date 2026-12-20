import {lstat,mkdir,mkdtemp,realpath} from 'node:fs/promises';
import {join} from 'node:path';
import {fixedCompilerExecutionUnitLocation} from './compiler-execution-unit-location.js';
import {createCanonicalCompilerOwnedToolchain,retainCompilerOwnedToolchain,reproveCompilerOwnedToolchain,releaseCompilerOwnedToolchain} from './compiler-owned-toolchain-artifact.js';
import {openCompilerOwnedApiPort,stopCompilerOwnedApiService,closeCompilerOwnedApiPort,type CompilerOwnedApiPort} from './compiler-owned-api-port.js';
import {observeCanonicalCompilerChildren,type CanonicalNativeChildJournal} from './compiler-canonical-child-custody.js';
/** Maintained canonical producer only; never a public authoring/installed
 * fallback. Source pins precede storage, genuine publisher precedes API, and
 * actual service close precedes port/use/writer retirement. No signals/deletes.
 * Timers bound async waits only; the caller still owes its own group watchdog. */
export async function withCanonicalCompilerOwnedApi<T>(beforeCommand:()=>Promise<void>,work:()=>Promise<T>,journal?:CanonicalNativeChildJournal):Promise<T>{
 if(typeof beforeCommand!=='function'||typeof work!=='function')throw new Error('COMPILER_CANONICAL_TOOLCHAIN_UNAVAILABLE check=input');
 const location=fixedCompilerExecutionUnitLocation();if(location.shape!=='workspace')throw new Error('COMPILER_CANONICAL_TOOLCHAIN_UNAVAILABLE check=root');
 await beforeCommand();const parent=join(location.installationRoot,'.archimancy-tmp');
 await mkdir(parent,{mode:0o700,recursive:true});const info=await lstat(parent);
 if(!info.isDirectory()||info.isSymbolicLink()||info.uid!==process.geteuid?.()||(info.mode&0o022)!==0||await realpath(parent)!==parent)throw new Error('COMPILER_CANONICAL_TOOLCHAIN_UNAVAILABLE check=storage');
 const root=await mkdtemp(join(parent,'canonical-toolchain-')),writer=createCanonicalCompilerOwnedToolchain(root);
 let port:CompilerOwnedApiPort|undefined,custody:ReturnType<typeof observeCanonicalCompilerChildren>|undefined;
 let result:{ok:true;value:T}|{ok:false;cause:unknown};
 try{
  const artifact=await writer.initialize(),use=retainCompilerOwnedToolchain(artifact);
  let proof:Awaited<ReturnType<typeof reproveCompilerOwnedToolchain>>;try{proof=await reproveCompilerOwnedToolchain(use);}finally{releaseCompilerOwnedToolchain(use);}
  custody=observeCanonicalCompilerChildren(proof.executable,proof.version,journal);
  port=await openCompilerOwnedApiPort(artifact);await beforeCommand();
  result={ok:true,value:await work()};
 }catch(cause){result={ok:false,cause};}
 const retirementErrors:unknown[]=[];
 const failed=(phase:string,cause:unknown)=>{retirementErrors.push(new Error(`COMPILER_CANONICAL_TOOLCHAIN_UNAVAILABLE check=${phase}`,{cause}));};
 // A stop rejection does not erase the obligation to attempt the existing child's join.
 if(port)try{custody?.beginRetirement();await stopCompilerOwnedApiService(port);}catch(cause){failed('service-stop',cause);}
 if(custody){
  try{await custody.join(10000);}catch(cause){failed('child-join',cause);}
  // Preserve the writer/port and observer on any uncertainty, even a completed join after failed stop.
  if(retirementErrors.length===0)try{if(result.ok)custody.assertSucceeded();custody.retire();}catch(cause){failed('child-retirement',cause);}
 }
 if(retirementErrors.length===0&&port)try{await closeCompilerOwnedApiPort(port);}catch(cause){failed('api-close',cause);}
 if(retirementErrors.length===0)try{await writer.close();}catch(cause){failed('writer-close',cause);}
 if(retirementErrors.length)throw new AggregateError(result.ok?retirementErrors:[result.cause,...retirementErrors],'COMPILER_CANONICAL_TOOLCHAIN_UNAVAILABLE check=retirement');
 if(!result.ok)throw result.cause;return result.value;
}
