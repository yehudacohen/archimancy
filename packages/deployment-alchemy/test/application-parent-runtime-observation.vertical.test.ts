import { setTimeout as delay } from 'node:timers/promises';
import { expect, it } from 'vitest';
import { applicationCombinedFailure, applicationReaggregateFailure, registerApplicationParentRuntimeTerminalObservation, registerApplicationFailureDiagnostic, registerApplicationParentRuntimeFailureDiagnostic, registerApplicationRecoveryFailureDiagnostic } from '../src/application-failure-diagnostics.js';
import { createApplicationParentRuntimeObserver, observeApplicationParentSyncSection } from '../src/application-parent-runtime-observation.js';

it('observes a real finite parent-loop stall separately from fixed phase CPU time', async () => {
  const observer = createApplicationParentRuntimeObserver();
  try {
    await delay(50);
    const end = observer.phase('apply-plan');
    observer.run(() => observeApplicationParentSyncSection('state-encode', () => {
      const deadline = performance.now() + 150;
      while (performance.now() < deadline) { /* labelled neutral CPU-stall fixture */ }
    }));
    end();
    await delay(40);
    const snapshot = observer.snapshot();
    expect(snapshot.status).toBe('enabled');
    expect(snapshot.eventLoop.sampleCount).toBeGreaterThan(0);
    expect(snapshot.eventLoop.maxMs).toBeGreaterThanOrEqual(100);
    expect(snapshot.recentPhases).toEqual([expect.objectContaining({ phase: 'apply-plan', elapsedMs: expect.any(Number) })]);
    expect(snapshot.recentPhases[0]?.elapsedMs).toBeGreaterThanOrEqual(140);
    expect(snapshot.synchronousSections).toEqual([expect.objectContaining({ section: 'state-encode', count: 1, maxMs: expect.any(Number) })]);
    expect(snapshot.synchronousSections[0]?.maxMs).toBeGreaterThanOrEqual(140);
  } finally { observer.close(); }
});

it('bounds history and sections, freezes snapshots, and preserves exact returns and failures', async () => {
  const observer = createApplicationParentRuntimeObserver();
  const value = Object.freeze({ neutral: true }), failure = new Error('NEUTRAL_SECTION_FAILURE');
  for (let index = 0; index < 30; index++) observer.phase('apply-compile')();
  expect(observer.run(() => observeApplicationParentSyncSection('state-encode', () => value))).toBe(value);
  expect(() => observer.run(() => observeApplicationParentSyncSection('state-encode', () => { throw failure; }))).toThrow(failure);
  const snapshot = observer.snapshot();
  expect(snapshot.recentPhases).toHaveLength(16);
  expect(snapshot.synchronousSections[0]?.count).toBe(2);
  expect(Object.isFrozen(snapshot.recentPhases)).toBe(true);
  expect(JSON.stringify(snapshot)).not.toContain('NEUTRAL_SECTION_FAILURE');
  expect(JSON.stringify(snapshot)).not.toContain('neutral');
  observer.close();
  const closed = observer.snapshot();
  await delay(5);
  expect(observer.snapshot().elapsedMs).toBe(closed.elapsedMs);
  expect(observer.snapshot().status).toBe('closed');
  observer.phase('destroy-effects')();
  expect(observer.snapshot().recentPhases).toEqual(closed.recentPhases);
});

it('keeps numeric timing separate from first named failure registration and recovery fallback', () => {
  const observer = createApplicationParentRuntimeObserver();
  try {
    const unnamed = new Error('NEUTRAL_UNCLASSIFIED_FAILURE');
    registerApplicationParentRuntimeFailureDiagnostic(unnamed, observer.snapshot());
    registerApplicationRecoveryFailureDiagnostic(unnamed, { phase: 'recovery-apply', check: 'stack-recovery-apply', elapsedMs: 1 });
    expect(applicationCombinedFailure([unnamed], [], 'neutral')).toMatchObject({ primaryFailure: {
      code: 'LOCAL_APPLICATION_RECOVERY_STEP_FAILED', phase: 'recovery', parentRuntime: expect.any(Object),
    } });
    const named = new Error('NEUTRAL_NAMED_FAILURE');
    registerApplicationParentRuntimeFailureDiagnostic(named, observer.snapshot());
    registerApplicationFailureDiagnostic(named, { class: 'Error', code: 'APPLICATION_PROCESS_CURRENTNESS_FAILED', phase: 'currentness' });
    registerApplicationFailureDiagnostic(named, { class: 'Error', code: 'APPLICATION_PROCESS_PROBE_FAILED', phase: 'probe' });
    expect(applicationCombinedFailure([named], [], 'neutral')).toMatchObject({ primaryFailure: {
      code: 'APPLICATION_PROCESS_CURRENTNESS_FAILED', phase: 'currentness', parentRuntime: expect.any(Object),
    } });
  } finally { observer.close(); }
});

it('refreshes terminal-only origin summaries and preserves their identities through reaggregation', () => {
  const observer = createApplicationParentRuntimeObserver(); observer.close();
  const left = new Error('NEUTRAL_LEFT_FINALIZER'), right = new Error('NEUTRAL_RIGHT_FINALIZER');
  const failure = applicationCombinedFailure([], [left, right], 'neutral-finalizers');
  registerApplicationParentRuntimeTerminalObservation(failure, observer.snapshot());
  const expected = { primaryFailure: null, retirementFailures: [expect.objectContaining({ parentRuntime: expect.objectContaining({ status: 'closed' }) }),
    expect.objectContaining({ parentRuntime: expect.objectContaining({ status: 'closed' }) })] };
  expect(failure).toMatchObject(expected);
  expect(applicationReaggregateFailure([failure], [], 'neutral-enclosing-boundary')).toMatchObject(expected);
  expect(failure).toMatchObject({ errors: [left, right] });
});

it('never masks an earlier leaf phase snapshot with a terminal aggregate fallback', () => {
  const observer = createApplicationParentRuntimeObserver();
  const first = new Error('NEUTRAL_FIRST_PHASE'), later = new Error('NEUTRAL_LATER_FINALIZER');
  const earlier = observer.snapshot();
  registerApplicationParentRuntimeFailureDiagnostic(first, earlier);
  const failure = applicationCombinedFailure([first], [later], 'neutral-mixed-failure');
  observer.close();
  registerApplicationParentRuntimeTerminalObservation(failure, observer.snapshot());
  expect(failure).toMatchObject({ primaryFailure: { parentRuntime: { status: 'enabled' } } });
  expect(applicationReaggregateFailure([failure], [], 'neutral-enclosing-boundary')).toMatchObject({ primaryFailure: { parentRuntime: { status: 'enabled' } } });
});
