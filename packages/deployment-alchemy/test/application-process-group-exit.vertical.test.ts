import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { expect, it } from 'vitest';
import { waitForApplicationProcessGroupExit } from '../src/application-process-group-exit.js';

it('reproves group absence after one denied probe at an expired currentness frontier', async () => {
  let probes=0,currentCalls=0;
  const denied=Object.assign(new Error('NEUTRAL_LATE_DENIAL'),{code:'EPERM'});
  const result=await waitForApplicationProcessGroupExit({pid:42,timeoutMs:1,step:'post-sigterm-wait',current:async()=>{
    if(++currentCalls===1)await new Promise(resolve=>setTimeout(resolve,5));
  },probe:()=>{if(++probes===1)throw denied;return false;}});
  expect(result).toBe(true);expect(probes).toBe(2);expect(currentCalls).toBe(2);
});

it('refuses persistent denial after exactly one terminal reproof, without restarting the timer', async () => {
  let probes=0;
  const denied=Object.assign(new Error('NEUTRAL_PERSISTENT_DENIAL'),{code:'EPERM'});
  await expect(waitForApplicationProcessGroupExit({pid:42,timeoutMs:0,step:'post-sigkill-wait',current:async()=>{},probe:()=>{probes++;throw denied;}}))
    .rejects.toMatchObject({code:'APPLICATION_PROCESS_CUSTODY_UNAVAILABLE',cause:denied,applicationProcessRetirementDeniedProbeCount:2,applicationProcessRetirementTerminalProbe:true});
  expect(probes).toBe(2);
});

it('rechecks currentness after the exit drain before a terminal group query', async () => {
  let probes=0,currentCalls=0;const lost=new Error('NEUTRAL_CURRENTNESS_LOST');
  await expect(waitForApplicationProcessGroupExit({pid:42,timeoutMs:0,step:'post-sigterm-wait',current:async()=>{if(++currentCalls===2)throw lost;},probe:()=>{probes++;throw Object.assign(new Error('denied'),{code:'EPERM'});}})).rejects.toBe(lost);
  expect(probes).toBe(1);
});

it('does not treat a present group or an unrelated probe error as absence', async () => {
  expect(await waitForApplicationProcessGroupExit({pid:42,timeoutMs:0,step:'post-sigterm-wait',current:async()=>{},probe:()=>true})).toBe(false);
  const error=Object.assign(new Error('NEUTRAL_PROBE_ERROR'),{code:'EIO'});
  await expect(waitForApplicationProcessGroupExit({pid:42,timeoutMs:0,step:'post-sigterm-wait',current:async()=>{},probe:()=>{throw error;}})).rejects.toBe(error);
});

it.skipIf(process.platform!=='darwin' || process.versions.bun!==undefined)('drains a real owned Node child zombie after a bounded main-loop stall without accepting EPERM', async () => {
  const child=spawn(process.execPath,['-e','process.on("SIGTERM",()=>process.exit(0));console.log("NEUTRAL_READY");setInterval(()=>{},1000)'],{detached:true,stdio:['ignore','pipe','ignore'],env:{}});
  const closed=once(child,'close');await once(child.stdout,'data');const pid=child.pid;if(!pid)throw new Error('Missing own neutral PID');
  let probes=0,denials=0,currentCalls=0;
  try {
    process.kill(-pid,'SIGTERM');
    const result=await waitForApplicationProcessGroupExit({pid,timeoutMs:20,step:'post-sigterm-wait',current:async()=>{
      if(++currentCalls===1){const end=performance.now()+200;while(performance.now()<end){/* finite fixture stall, not product work */}}
    },probe:()=>{probes++;try{process.kill(-pid,0);return true;}catch(cause){if(cause instanceof Error && Object.getOwnPropertyDescriptor(cause,'code')?.value==='ESRCH')return false;
      if(cause instanceof Error && Object.getOwnPropertyDescriptor(cause,'code')?.value==='EPERM')denials++;throw cause;}}});
    expect(denials).toBe(1);expect(probes).toBe(2);expect(result).toBe(true);await closed;
    expect(()=>process.kill(-pid,0)).toThrow(expect.objectContaining({code:'ESRCH'}));
  } finally {await retireOwnFixture(pid);}
  async function retireOwnFixture(pid: number): Promise<void> {
    try{process.kill(-pid,'SIGKILL');}catch(cause){if(!(cause instanceof Error)||!['EPERM','ESRCH'].includes(String(Object.getOwnPropertyDescriptor(cause,'code')?.value)))throw cause;}
    await closed;
  }
});

it('distinguishes a final live group from a historical denial and still refuses without escalation', async () => {
  let probes = 0;
  const denied = Object.assign(new Error('NEUTRAL_HISTORICAL_DENIAL'), { code: 'EPERM' });
  await expect(waitForApplicationProcessGroupExit({ pid: 42, timeoutMs: 0, step: 'post-sigterm-wait', current: async () => {},
    probe: () => { if (++probes === 1) throw denied; return true; } }))
    .rejects.toMatchObject({ code: 'APPLICATION_PROCESS_CUSTODY_UNAVAILABLE', cause: denied,
      applicationProcessRetirementDeniedProbeCount: 1, applicationProcessRetirementTerminalProbeResult: 'present' });
  expect(probes).toBe(2);
});
