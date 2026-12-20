// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
import { lstat, mkdtemp, readFile, rm, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, expect, it, vi } from 'vitest';
import { withM2ParentCpuProfile,type M2ParentCpuObservation } from './fixtures/m2-parent-cpu-profile.js';
const mock=vi.hoisted(()=>({connects:0,disconnects:0,posts:[] as string[],stopFails:false,blockStart:false,reached:()=>{}}));
vi.mock('node:inspector',()=>({Session:class {
  connect(){mock.connects++;}
  disconnect(){mock.disconnects++;}
  post(method:string,callback:(cause:Error|null,result?:unknown)=>void){
    mock.posts.push(method);if(method==='Profiler.start'&&mock.blockStart){mock.reached();return;}
    if(method==='Profiler.stop'&&mock.stopFails){callback(Error('PRIVATE_PROFILE_CAUSE'));return;}
    callback(null,method==='Profiler.stop'?{profile:{nodes:[],samples:[],timeDeltas:[],startTime:1,endTime:2}}:{});
  }
}}));
const roots:string[]=[];
async function root(){const path=await mkdtemp(join(tmpdir(), 'neutral-m2-query-tracer-profile-test-'));roots.push(path);return path;}
afterEach(async()=>{vi.useRealTimers();for(const path of roots.splice(0))await rm(path,{recursive:true,force:true});mock.connects=0;mock.disconnects=0;mock.posts=[];mock.stopFails=false;mock.blockStart=false;mock.reached=()=>{};});
it('does not construct or connect a profiler when collection is disabled',async()=>{
  expect(await withM2ParentCpuProfile({enabled:false,directory:'/not-read',label:'warm',run:async()=>17,record:()=>{throw Error('NOT_USED');}})).toBe(17);
  expect(mock.connects).toBe(0);expect(mock.disconnects).toBe(0);expect(mock.posts).toEqual([]);
});
it('uses only the three Profiler methods and writes an exclusive owned 0600 profile',async()=>{
  const directory=await root(),rows:M2ParentCpuObservation[]=[];
  expect(await withM2ParentCpuProfile({enabled:true,directory,label:'warm',run:async()=>23,record:row=>rows.push(row)})).toBe(23);
  expect(mock.posts).toEqual(['Profiler.enable','Profiler.start','Profiler.stop']);expect(mock.disconnects).toBe(1);
  const file=join(directory,'warm-parent-cpu-profile.json'),info=await lstat(file);
  expect(info.mode&0o777).toBe(0o600);expect(info.uid).toBe(process.geteuid?.());
  expect(JSON.parse(await readFile(file,'utf8'))).toEqual({profile:{nodes:[],samples:[],timeDeltas:[],startTime:1,endTime:2}});
  expect(rows).toEqual([{label:'warm',complete:true,wallMs:expect.any(Number),userMs:expect.any(Number),systemMs:expect.any(Number),file:'warm-parent-cpu-profile.json',bytes:expect.any(Number),sha256:expect.stringMatching(/^[a-f0-9]{64}$/u)}]);
  await expect(withM2ParentCpuProfile({enabled:true,directory,label:'warm',run:async()=>29,record:row=>rows.push(row)})).rejects.toThrow('M2_TRACER_PARENT_CPU_PROFILE_INCOMPLETE');
  expect(mock.disconnects).toBe(2);expect(rows[1]?.check).toBe('capture');
});
it('preserves the original operation failure if capture also fails without recording raw errors',async()=>{
  const directory=await root(),rows:M2ParentCpuObservation[]=[],original=Error('PRIVATE_OPERATION_CAUSE');mock.stopFails=true;
  await expect(withM2ParentCpuProfile({enabled:true,directory,label:'cold',run:async()=>{throw original;},record:row=>rows.push(row)})).rejects.toBe(original);
  expect(mock.disconnects).toBe(1);expect(rows).toEqual([{label:'cold',complete:false,check:'capture',wallMs:expect.any(Number),userMs:expect.any(Number),systemMs:expect.any(Number)}]);
  expect(JSON.stringify(rows)).not.toContain('PRIVATE');
});
it('bounds a never-callback start and disconnects without starting the operation',async()=>{
  const directory=await root(),rows:M2ParentCpuObservation[]=[],run=vi.fn(async()=>31);mock.blockStart=true;vi.useFakeTimers();
  const reached=new Promise<void>(resolve=>{mock.reached=resolve;});
  const pending=withM2ParentCpuProfile({enabled:true,directory,label:'warm',run,record:row=>rows.push(row)});
  const result=expect(pending).rejects.toThrow('M2_TRACER_PARENT_CPU_PROFILE_INCOMPLETE');await reached;await vi.advanceTimersByTimeAsync(3000);await result;
  expect(run).not.toHaveBeenCalled();expect(mock.disconnects).toBe(1);expect(rows).toEqual([{label:'warm',complete:false,check:'initialization'}]);
});
it('rejects a directory symlink before connecting the session',async()=>{
  const directory=await root(),alias=`${directory}-alias`;roots.push(alias);await symlink(directory,alias);const rows:M2ParentCpuObservation[]=[];
  await expect(withM2ParentCpuProfile({enabled:true,directory:alias,label:'cold',run:async()=>37,record:row=>rows.push(row)})).rejects.toThrow('M2_TRACER_PARENT_CPU_PROFILE_INCOMPLETE');
  expect(mock.connects).toBe(0);expect(mock.disconnects).toBe(1);expect(rows).toEqual([{label:'cold',complete:false,check:'initialization'}]);
});
