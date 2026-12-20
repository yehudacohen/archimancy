// typecast-file-boundary: test fixtures build partial runtime values and narrow observed results that the assertions then check.
// Inert Worker entry with fake Socket/timers and intrinsic self-PID signal only.
import {EventEmitter} from 'node:events';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
const state=vi.hoisted(()=>({sockets:[] as EventEmitter[],options:[] as unknown[],resumes:0,ready:vi.fn()}));
vi.mock('node:worker_threads',()=>({isMainThread:false,workerData:{processId:process.pid},parentPort:{postMessage:state.ready}}));
vi.mock('node:fs',()=>({createReadStream:()=>{throw Error('NEUTRAL_BLOCKING_PIPE_FORBIDDEN');}}));
vi.mock('node:net',()=>({Socket:class extends EventEmitter{constructor(options:unknown){super();state.sockets.push(this);state.options.push(options);}resume(){state.resumes++;}}}));
beforeEach(()=>{vi.resetModules();state.sockets=[];state.options=[];state.resumes=0;state.ready.mockClear();vi.useFakeTimers();vi.spyOn(process,'kill').mockImplementation((pid,signal)=>{expect(pid).toBe(process.pid);expect(signal).toBe('SIGKILL');return true;});});
afterEach(()=>{vi.clearAllTimers();vi.useRealTimers();vi.restoreAllMocks();});
it.each(['data','end','close','error'])('keeps fixed nonblocking fd4 %s failure bound to the current helper, never the compiler group',async event=>{
 // static-import-exception: loaded after this test's mocks and module state are in place.
 await import('../src/pipeline/local-dev-runtime-resolver-watchdog.js');expect(state.options).toEqual([{fd:4,readable:true,writable:false}]);expect(state.resumes).toBe(1);expect(state.ready).toHaveBeenCalledWith({kind:'ready'});expect(process.kill).not.toHaveBeenCalled();
 state.sockets[0]?.emit(event,Error('PRIVATE'));expect(process.kill).toHaveBeenCalledWith(process.pid,'SIGKILL');
});
// static-import-exception: loaded after this test's mocks and module state are in place.
it('keeps its exact independent30s deadline',async()=>{await import('../src/pipeline/local-dev-runtime-resolver-watchdog.js');vi.advanceTimersByTime(29999);expect(process.kill).not.toHaveBeenCalled();vi.advanceTimersByTime(1);expect(process.kill).toHaveBeenCalledWith(process.pid,'SIGKILL');});
