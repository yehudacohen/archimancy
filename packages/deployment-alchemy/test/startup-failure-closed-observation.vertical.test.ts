import { expect, it } from 'vitest';
import { applicationReaggregateFailure, registerApplicationFailureDiagnostic, updateApplicationFailureStartupObservation } from '../src/application-failure-diagnostics.js';

it('refreshes only closed source-registered startup fields and never reads messages, paths or getters', () => {
  const failure = Object.freeze(new Error('NEUTRAL_PRIVATE_ERROR'));
  registerApplicationFailureDiagnostic(failure, { class: 'Error', phase: 'readiness', code: 'APPLICATION_PROCESS_READINESS_TIMEOUT' });
  let getterReads = 0;
  const observation = { phase: 'private-constructor-pending', transport: 'node-preload', firstStdoutAtUnixMs: 123,
    framedStderr: { status: 'observed', kind: 'Error', sqlState: '23505', line: 3, column: 8, message: 'NEUTRAL_PRIVATE_MESSAGE' },
    get principal() { getterReads += 1; throw new Error('must not read'); },
    privateReadinessError: 'NEUTRAL_PRIVATE_ERROR', path: '/neutral/private', env: { token: 'NEUTRAL_PRIVATE_TOKEN' } };
  updateApplicationFailureStartupObservation(failure, observation);
  const first = applicationReaggregateFailure([failure], [new Error('Neutral retirement')], 'Neutral wrapper');
  expect(first).toMatchObject({ primaryFailure: { startup: { phase: 'private-constructor-pending', transport: 'node-preload',
    firstStdoutAtUnixMs: 123, framedStderr: { status: 'observed', kind: 'Error', sqlState: '23505', line: 3, column: 8 } } } });
  const summary = Object.getOwnPropertyDescriptor(first, 'primaryFailure')?.value;
  expect(getterReads).toBe(0); expect(JSON.stringify(summary)).not.toMatch(/NEUTRAL_PRIVATE|message|principal|path|env/);
  updateApplicationFailureStartupObservation(failure, { phase: 'token=NEUTRAL_PRIVATE_TOKEN', transport: '/neutral/private',
    framedStderr: { kind: 'NEUTRAL_PRIVATE_MESSAGE', sqlState: 'EPIPE', line: Number.NaN, column: -1, status: 'not-observed' } });
  const latest = applicationReaggregateFailure([failure], [new Error('Neutral retirement')], 'Neutral later wrapper');
  expect(latest).toMatchObject({ primaryFailure: { startup: { framedStderr: { status: 'not-observed' } } } });
  expect(Object.getOwnPropertyDescriptor(latest, 'primaryFailure')?.value.startup).toEqual({ framedStderr: { status: 'not-observed' } });
  const unregistered = new Error('NEUTRAL_PRIVATE_ERROR'); updateApplicationFailureStartupObservation(unregistered, observation);
  expect(Object.getOwnPropertyDescriptor(applicationReaggregateFailure([unregistered], [], 'Neutral'), 'primaryFailure')?.value).not.toHaveProperty('startup');
});
