import { Socket } from 'node:net';
import { isMainThread,parentPort,workerData } from 'node:worker_threads';
if(!isMainThread){
  if(!workerData||Object.keys(workerData).join(',')!=='processId'||workerData.processId!==process.pid||process.pid<=1)throw new Error('LOCAL_DEV_RUNTIME_RESOLVER_WATCHDOG_INVALID');
  // Self PID is intrinsic/current, never supplied signal authority. This
  // helper has no descendants and inherits the compiler's existing own group.
  const stop=()=>{process.kill(process.pid,'SIGKILL');};
  // Match the maintained parent watchdog: a nonblocking socket does not keep
  // Worker.terminate() waiting on an outstanding filesystem pipe read.
  const pipe=new Socket({fd:4,readable:true,writable:false});pipe.on('data',stop);pipe.once('end',stop);pipe.once('close',stop);pipe.once('error',stop);pipe.resume();
  setTimeout(stop,30_000);parentPort?.postMessage({kind:'ready'});
}
