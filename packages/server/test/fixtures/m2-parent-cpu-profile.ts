import { createHash } from 'node:crypto';
import { Session } from 'node:inspector';
import { lstat, realpath, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';

export interface M2ParentCpuObservation {
  readonly label:'warm'|'cold';readonly complete:boolean;
  readonly check?:'initialization'|'capture';readonly wallMs?:number;readonly userMs?:number;readonly systemMs?:number;
  readonly bytes?:number;readonly file?:string;readonly sha256?:string;
}
const refuse=():never=>{throw Error('M2_TRACER_PARENT_CPU_PROFILE_INCOMPLETE');};
async function assertPrivateRoot(directory:string) {
  const info=await lstat(directory);
  if(!info.isDirectory()||info.isSymbolicLink()||info.uid!==process.geteuid?.()||(info.mode&0o777)!==0o700
    ||await realpath(directory)!==directory||!basename(directory).startsWith('neutral-m2-query-tracer-'))refuse();
}
/** Test-only own-process Profiler. No port, evaluation, foreign PID or signals.
 * Optional data collection never changes native operation authority or closure. */
export async function withM2ParentCpuProfile<T>(input:Readonly<{enabled:boolean;directory:string;label:'warm'|'cold';
  run:()=>Promise<T>;record:(row:M2ParentCpuObservation)=>void}>):Promise<T> {
  if(!input.enabled)return input.run();
  const session=new Session();
  const post=(method:'Profiler.enable'|'Profiler.start'|'Profiler.stop')=>new Promise<unknown>((resolve,reject)=>{
    const timer=setTimeout(()=>reject(Error('M2_PARENT_PROFILE_POST_TIMEOUT')),3000);timer.unref();
    session.post(method,(cause,result)=>{clearTimeout(timer);if(cause)reject(cause);else resolve(result);});
  });
  try {
    try{await assertPrivateRoot(input.directory);session.connect();await post('Profiler.enable');await post('Profiler.start');}
    catch{input.record({label:input.label,complete:false,check:'initialization'});return refuse();}
    const at=performance.now(),cpu=process.cpuUsage();
    let outcome:{ok:true;value:T}|{ok:false;cause:unknown};
    try{outcome={ok:true,value:await input.run()};}catch(cause){outcome={ok:false,cause};}
    const used=process.cpuUsage(cpu),timing={wallMs:performance.now()-at,userMs:used.user/1000,systemMs:used.system/1000};
    let captured=false;
    try {
      const profile=await post('Profiler.stop'),bytes=Buffer.from(`${JSON.stringify(profile)}\n`);
      if(bytes.length>64*1024*1024)refuse();
      await assertPrivateRoot(input.directory);
      const file=`${input.label}-parent-cpu-profile.json`;
      await writeFile(join(input.directory,file),bytes,{flag:'wx',mode:0o600});
      input.record({label:input.label,complete:true,...timing,file,bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')});captured=true;
    }catch{input.record({label:input.label,complete:false,check:'capture',...timing});}
    // Preserve the actual controller failure if optional capture also failed.
    if(!outcome.ok)throw outcome.cause;
    if(!captured)return refuse();
    return outcome.value;
  }finally{session.disconnect();}
}
