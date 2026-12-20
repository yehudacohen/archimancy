// Synthetic observation-port controls only. No process, provider, SQL, compiler,
// claim, OS birth syscall or API lifetime runs; these tests grant no M2 credit.
import { expect, it } from 'vitest';
import { createM2ReadyIncarnationObserver } from './fixtures/m2-query-incarnation-observation.js';

const hash = (letter: string) => letter.repeat(64);
function state() { return { operationId: 'development', revision: 3, epoch: 1, pending:{id:`fresh-activation:${hash('9')}`,epoch:1}, selectionDigest: hash('a'),
  selection: { application: 'neutral-pair', profile: 'local', selectedPlanDigest: hash('b'), requirementsDigest: hash('c'), cohortDigest: hash('d') },
  applicationExecution: { state: 'ready' as const, epoch: 1, workloadDigest: hash('e'), processes: [
    { nodeId: 'gateway.alpha', pid: 101, healthUrl: 'http://127.0.0.1:1/ready', configurationDigest: hash('f') },
    { nodeId: 'gateway.beta', pid: 102, healthUrl: 'http://127.0.0.1:2/ready', configurationDigest: hash('f') },
  ] } }; }
const nodes: readonly [string, string] = ['gateway.alpha', 'gateway.beta'];
function fixture() {
  let current = state(); let start = 10; let checks = 0, reads = 0, births = 0;
  const observer = createM2ReadyIncarnationObserver({ assertCurrent: async () => { checks++; },
    readState: async () => { reads++; return current; }, observeBirth: async pid => { births++;
      return { pid, seconds: pid === 102 ? 10 : start, microseconds: 0 }; } });
  return { observer, replace: () => { current = { ...state(), revision: 5, epoch: 1, selectionDigest: hash('e'),
    selection: { ...state().selection, cohortDigest: hash('e') },
    applicationExecution: { ...state().applicationExecution, epoch: 1, workloadDigest: hash('d') } }; start = 20; },
    set: (next: ReturnType<typeof state>) => { current = next; }, get: () => current,
    counts: () => ({ checks, reads, births }) };
}
it('brackets both OS birth observations with stable current Ready state and excludes URLs from its closed projection', async () => {
  const f = fixture(), before = await f.observer.capture(nodes); f.replace(); const after = await f.observer.capture(nodes);
  expect(f.observer.assertUpdate(before, after, ...nodes)).toMatchObject({
    unchangedBetaIncarnation: true, changedAlphaIncarnation: true, publicResponsesQualified: false, executionFootprintQualified: false, closeQualified: false });
  expect(f.counts()).toEqual({ checks: 6, reads: 6, births: 8 });
  expect(JSON.stringify(before)).not.toContain('healthUrl'); expect(Object.isFrozen(before.processes[0]?.birth)).toBe(true);
});
it('refuses copies and observations from another observer even when their scalar bytes match', async () => {
  const f = fixture(), before = await f.observer.capture(nodes); f.replace(); const after = await f.observer.capture(nodes);
  expect(() => f.observer.assertUpdate({ ...before }, after, 'gateway.alpha', 'gateway.beta')).toThrow('M2_OBSERVATION_NOT_ISSUED');
  const other = fixture(); const foreign = await other.observer.capture(nodes);
  expect(() => f.observer.assertUpdate(foreign, after, 'gateway.alpha', 'gateway.beta')).toThrow('M2_OBSERVATION_NOT_ISSUED');
});
it('rejects a reused sibling PID with a different birth instead of counting PID equality', async () => {
  let generation = 0; const f = fixture();
  const observer = createM2ReadyIncarnationObserver({ assertCurrent: async () => {}, readState: async () => f.get(),
    observeBirth: async pid => ({ pid, seconds: 10 + generation, microseconds: 0 }) });
  const before = await observer.capture(nodes); f.replace(); const changed = f.get();
  f.set({ ...changed, applicationExecution: { ...changed.applicationExecution, processes: changed.applicationExecution.processes.map(row => row.nodeId === 'gateway.alpha' ? { ...row, pid: 103 } : row) } });
  generation++; const after = await observer.capture(nodes);
  await expect(Promise.resolve().then(() => observer.assertUpdate(before, after, 'gateway.alpha', 'gateway.beta'))).rejects.toThrow('M2_UNCHANGED_PROCESS_REPLACED');
});
it('refuses an unchanged Alpha even when the root revision advanced', async () => {
  const f = fixture(), before = await f.observer.capture(nodes); f.set({ ...f.get(), revision: 5 }); const after = await f.observer.capture(nodes);
  expect(() => f.observer.assertUpdate(before, after, 'gateway.alpha', 'gateway.beta')).toThrow('M2_CHANGED_PROCESS_NOT_REPLACED');
});
it('refuses a sibling configuration change despite stable PID and birth', async () => {
  const f = fixture(), before = await f.observer.capture(nodes); f.replace();
  const changed = f.get(); f.set({ ...changed, applicationExecution: { ...changed.applicationExecution, processes: changed.applicationExecution.processes.map(row => ({ ...row, configurationDigest: hash('b') })) } });
  const after = await f.observer.capture(nodes);
  expect(() => f.observer.assertUpdate(before, after, 'gateway.alpha', 'gateway.beta')).toThrow('M2_UNCHANGED_CONFIGURATION_CHANGED');
});
it.each(['operationId', 'selectedPlanDigest', 'requirementsDigest'] as const)('refuses changed root contract %s', async field => {
  const f = fixture(), before = await f.observer.capture(nodes); f.replace(); const changed = f.get();
  f.set(field === 'operationId' ? { ...changed, operationId: 'other' } : { ...changed, selection: { ...changed.selection, [field]: hash('f') } });
  const after = await f.observer.capture(nodes);
  expect(() => f.observer.assertUpdate(before, after, 'gateway.alpha', 'gateway.beta')).toThrow('M2_UPDATE_ROOT_CONTINUITY_INVALID');
});
it('refuses duplicate/missing member rows and non-Ready state before any OS observation', async () => {
  for (const kind of ['duplicate', 'missing', 'starting'] as const) {
    let observed = 0; const current = state();
    const first = current.applicationExecution.processes[0]; if (!first) throw new Error('MISSING_NEUTRAL_ROW');
    const processes = kind === 'duplicate' ? [first, first] : kind === 'starting' ? current.applicationExecution.processes : [];
    const observer = createM2ReadyIncarnationObserver({ assertCurrent: async () => {}, readState: async () => ({ ...current,
      applicationExecution: { ...current.applicationExecution, state: kind === 'starting' ? 'starting' : 'ready', processes } }),
      observeBirth: async pid => { observed++; return { pid, seconds: 10, microseconds: 0 }; } });
    await expect(observer.capture(nodes)).rejects.toThrow(kind === 'starting' ? 'M2_READY_OBSERVATION_REQUIRED' : 'M2_PROCESS_MEMBERSHIP_INVALID'); expect(observed).toBe(0);
  }
});
it('detects a revision change during birth collection and preserves a currentness refusal', async () => {
  const current = state(); let reads = 0;
  const observer = createM2ReadyIncarnationObserver({ assertCurrent: async () => {}, readState: async () => ({ ...current, revision: ++reads > 1 ? 4 : 3 }),
    observeBirth: async pid => ({ pid, seconds: 10, microseconds: 0 }) });
  await expect(observer.capture(nodes)).rejects.toThrow('M2_READY_OBSERVATION_CHANGED');
  const failure = new Error('NEUTRAL_CURRENTNESS_LOST');
  const denied = createM2ReadyIncarnationObserver({ assertCurrent: async () => { throw failure; }, readState: async () => current,
    observeBirth: async pid => ({ pid, seconds: 10, microseconds: 0 }) });
  await expect(denied.capture(nodes)).rejects.toBe(failure);
});
it('detects a birth change between samples and refuses invalid birth fields', async () => {
  for (const kind of ['changed', 'wrong-pid', 'invalid-time'] as const) {
    let calls = 0; const observer = createM2ReadyIncarnationObserver({ assertCurrent: async () => {}, readState: async () => state(),
      observeBirth: async pid => ({ pid: kind === 'wrong-pid' ? pid + 1 : pid, seconds: kind === 'invalid-time' ? 0 : kind === 'changed' && ++calls > 2 ? 20 : 10, microseconds: 0 }) });
    await expect(observer.capture(nodes)).rejects.toThrow(kind === 'changed' ? 'M2_PROCESS_BIRTH_CHANGED' : 'M2_BIRTH_OBSERVATION_INVALID');
  }
});

it('copies scalar state before awaited probes and catches an in-place mutation', async () => {
  const current = state(); let samples = 0;
  const observer = createM2ReadyIncarnationObserver({ assertCurrent: async () => {}, readState: async () => current,
    observeBirth: async pid => { if (++samples === 1) current.revision = 4; return { pid, seconds: 10, microseconds: 0 }; } });
  await expect(observer.capture(nodes)).rejects.toThrow('M2_READY_OBSERVATION_CHANGED');
});
it('checks the final state after the second birth samples instead of trusting the middle read', async () => {
  let reads = 0; const current = state();
  const observer = createM2ReadyIncarnationObserver({ assertCurrent: async () => {}, readState: async () => ({ ...current, revision: ++reads === 3 ? 4 : 3 }),
    observeBirth: async pid => ({ pid, seconds: 10, microseconds: 0 }) });
  await expect(observer.capture(nodes)).rejects.toThrow('M2_READY_OBSERVATION_CHANGED');
});
it('requires advancing revision and non-regressing epoch rather than accepting a repeated snapshot', async () => {
  const f = fixture(), before = await f.observer.capture(nodes);
  expect(() => f.observer.assertUpdate(before, before, 'gateway.alpha', 'gateway.beta')).toThrow('M2_UPDATE_ROOT_CONTINUITY_INVALID');
  f.replace(); const next = f.get(); f.set({ ...next, epoch: 0, applicationExecution: { ...next.applicationExecution, epoch: 0 } });
  await expect(f.observer.capture(nodes)).rejects.toThrow('M2_READY_OBSERVATION_REQUIRED');
});

it('refuses pending effects even if a synthetic row still says Ready', async () => {
  const observer = createM2ReadyIncarnationObserver({ assertCurrent: async () => {},
    readState: async () => ({ ...state(), pending: { id: 'neutral-pending', epoch: 1 } }),
    observeBirth: async pid => ({ pid, seconds: 10, microseconds: 0 }) });
  await expect(observer.capture(nodes)).rejects.toThrow('M2_READY_OBSERVATION_REQUIRED');
});

it('allows a genuine source-edit cohort change while retaining provider-plan and requirements continuity', async () => {
  const f = fixture(), before = await f.observer.capture(nodes); f.replace(); const after = await f.observer.capture(nodes);
  expect(after.cohortDigest).not.toBe(before.cohortDigest);
  expect(after.workloadDigest).not.toBe(before.workloadDigest);
  expect(after.selectionDigest).not.toBe(before.selectionDigest);
  expect(() => f.observer.assertUpdate(before, after, 'gateway.alpha', 'gateway.beta')).not.toThrow();
});

it.each(['absent','foreign-epoch','foreign-id','incomplete-id'] as const)('refuses %s activation before any birth observation',async kind=>{
 const current=state();let births=0;
 const pending=kind==='absent'?undefined:{...current.pending,...(kind==='foreign-epoch'?{epoch:2}:kind==='foreign-id'?{id:`other:${hash('9')}`}:{id:'fresh-activation:x'})};
 const {pending: _pending,...withoutPending}=current;
 const observer=createM2ReadyIncarnationObserver({readState:async()=>pending?{...withoutPending,pending}:withoutPending,assertCurrent:async()=>{},observeBirth:async pid=>{births++;return {pid,seconds:10,microseconds:0};}});
 await expect(observer.capture(nodes)).rejects.toThrow('M2_READY_OBSERVATION_REQUIRED');expect(births).toBe(0);
});
it.each(['epoch','activation'] as const)('refuses a different lifetime %s despite later Ready and unchanged provider identities',async kind=>{
 const f=fixture(),before=await f.observer.capture(nodes);f.replace();const next=f.get();
 f.set(kind==='epoch'?{...next,epoch:2,pending:{...next.pending,epoch:2},applicationExecution:{...next.applicationExecution,epoch:2}}:{...next,pending:{...next.pending,id:`fresh-activation:${hash('8')}`}});
 const after=await f.observer.capture(nodes);expect(()=>f.observer.assertUpdate(before,after,...nodes)).toThrow('M2_UPDATE_ROOT_CONTINUITY_INVALID');
});
