// In-process policy and strict Worker-data decoder only; no Worker/child/signal.
import {afterEach,expect,it,vi} from 'vitest';
import {localDevQuerySessionBudgetMs,minimumLocalDevQuerySessionBudgetMs} from '../src/pipeline/local-dev-query-session-policy.js';
import {monitorLocalDevRuntimeStartup,localDevRuntimeStartupWatchdogBudget} from '../src/pipeline/local-dev-runtime-footprint-boot-watchdog.js';

it('keeps persistent session time separate from short initialization while retaining a finite ceiling',()=>{
  expect(minimumLocalDevQuerySessionBudgetMs).toBe(1800000);
  for(const startup of [1,20,1000,180000])expect(localDevQuerySessionBudgetMs(startup)).toBe(1800000);
  expect(localDevQuerySessionBudgetMs(1800001)).toBe(1800001);
  expect(localDevQuerySessionBudgetMs(2147483647)).toBe(2147483647);
});
it.each([0,-1,NaN,Infinity,1.5,2147483648])('refuses invalid startup budget %s without an unlimited fallback',value=>{
  expect(()=>localDevQuerySessionBudgetMs(value)).toThrow('LOCAL_DEV_QUERY_SESSION_POLICY_INVALID');
});
it('keeps the original bootstrap30s and takes initialization time only from exact own-process data',()=>{
  expect(localDevRuntimeStartupWatchdogBudget({processId:process.pid})).toBe(30000);
  expect(localDevRuntimeStartupWatchdogBudget({processId:process.pid,timeBudgetMs:17})).toBe(17);
  expect(localDevRuntimeStartupWatchdogBudget({processId:process.pid,timeBudgetMs:180000})).toBe(180000);
});
it.each([0,-1,NaN,Infinity,1.5,2147483648])('refuses invalid independent initialization watchdog budget %s',value=>{
  expect(()=>localDevRuntimeStartupWatchdogBudget({processId:process.pid,timeBudgetMs:value})).toThrow('LOCAL_DEV_RUNTIME_FOOTPRINT_BOOT_INVALID');
});
it('rejects foreign process, extra selectors and hooks without invoking them',()=>{
  let reads=0;
  for(const value of [{processId:process.pid+1,timeBudgetMs:10},{processId:process.pid,timeBudgetMs:10,parentPid:process.pid},{processId:process.pid,get timeBudgetMs(){reads++;return 10;}},new Proxy({processId:process.pid},{ownKeys(){reads++;throw Error('PRIVATE');}})]){
    expect(()=>localDevRuntimeStartupWatchdogBudget(value)).toThrow('LOCAL_DEV_RUNTIME_FOOTPRINT_BOOT_INVALID');
  }expect(reads).toBe(0);
});


afterEach(()=>{vi.clearAllTimers();vi.useRealTimers();vi.restoreAllMocks();});
it('independently enforces initialization across suspend while its monotonic clock stays still',async()=>{
  vi.useFakeTimers();vi.setSystemTime(0);vi.spyOn(performance,'now').mockReturnValue(0);
  const signal=vi.spyOn(process,'kill').mockImplementation(()=>true);
  monitorLocalDevRuntimeStartup({processId:process.pid,timeBudgetMs:1000});
  await vi.advanceTimersByTimeAsync(999);expect(signal).not.toHaveBeenCalled();
  vi.setSystemTime(10000);await vi.advanceTimersByTimeAsync(50);
  expect(signal).toHaveBeenCalledWith(-process.pid,'SIGKILL');
});
it('retries only its own group when observation cannot establish absence',async()=>{
  vi.useFakeTimers();vi.setSystemTime(0);vi.spyOn(performance,'now').mockReturnValue(0);
  const signal=vi.spyOn(process,'kill').mockImplementation(()=>true).mockImplementationOnce(()=>{throw Object.assign(Error('denied'),{code:'EPERM'});});
  monitorLocalDevRuntimeStartup({processId:process.pid,timeBudgetMs:10});
  await vi.advanceTimersByTimeAsync(100);expect(signal.mock.calls).toEqual([[-process.pid,'SIGKILL'],[-process.pid,'SIGKILL']]);
});
