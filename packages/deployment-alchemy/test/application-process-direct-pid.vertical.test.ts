import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { expect, it } from 'vitest';
import { classifyApplicationProcessDirectPidRows, observeApplicationProcessCustody } from '../src/application-process-custody-observation.js';

it('classifies an independently selected PID outside its recorded group without returning raw identities', () => {
  const result = classifyApplicationProcessDirectPidRows('42 10 99 abcd S 501\n10 1 10 bcde Ss 501\n', 42, 10, 501);
  expect(result).toEqual({ status: 'observed', state: 'live', group: 'different', parent: 'api-process', session: 'different-from-api', sessionLeader: false, user: 'same-user' });
  expect(JSON.stringify(result)).not.toMatch(/42|99|501|abcd|bcde/u);
});

it('keeps expected zombies, reparenting and unavailable sessions distinct', () => {
  expect(classifyApplicationProcessDirectPidRows('42 1 42 42 Zs 501\n10 1 10 10 Ss 501\n', 42, 10, 501))
    .toMatchObject({ state: 'zombie', group: 'expected', parent: 'init', sessionLeader: true });
  expect(classifyApplicationProcessDirectPidRows('42 7 99 0 S 502\n', 42, 10, 501))
    .toMatchObject({ parent: 'other', session: 'unavailable', user: 'different-user' });
  expect(classifyApplicationProcessDirectPidRows('10 1 10 10 Ss 501\n', 42, 10, 501)).toEqual({ status: 'not-observed' });
});

it.each(['42 10 99 abcd S 501\n42 10 99 abcd S 501\n', '99 10 99 abcd S 501\n', '42 10 99 ? S 501\n', '42 10 99 abcd S -1\n', 'x'.repeat(16385)])('refuses malformed, duplicate, foreign or oversized direct rows', text => {
  expect(classifyApplicationProcessDirectPidRows(text, 42, 10, 501)).toEqual({ status: 'unavailable' });
});


it.skipIf(process.platform === 'win32')('independently observes a real live PID outside the expected group without authorizing a signal', async () => {
  const child = spawn(process.execPath,['-e','console.log("NEUTRAL_DIRECT_READY");setInterval(()=>{},1000)'],{detached:false,stdio:['ignore','pipe','ignore'],env:{}});
  const closed = once(child,'close');await once(child.stdout,'data');const pid=child.pid;
  if(!pid)throw new Error('Missing own neutral PID');
  try {
    expect(await observeApplicationProcessCustody(pid)).toMatchObject({pidProbe:'present',groupMemberCount:0,directPid:{status:'observed',state:'live',group:'different',parent:'api-process'}});
  } finally {child.kill('SIGKILL');await closed;}
});
