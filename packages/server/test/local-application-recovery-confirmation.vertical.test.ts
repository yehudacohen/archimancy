import { expect, it } from 'vitest';
import { createLocalApplicationRecoveryConfirmation } from '../src/local-application-recovery-confirmation.js';
import type { LocalApplicationRecoveryTrigger } from '../src/local-application-recovery.js';

const trigger = (nodeId = 'runtime:http:neutral', outcome = 'http-not-ready', status = 503): LocalApplicationRecoveryTrigger<Readonly<object>> => ({
  origin: 'passive-readiness-monitor', code: 'LOCAL_APPLICATION_HTTP_READINESS_INVALID', observedAtUnixMs: 1000,
  runtime: { phase: 'runtime-readiness', backend: { phase: 'http-readiness', nodeId,
    processReadiness: { checkIndex: 0, outcome, httpStatus: status } } },
});
it('requires consecutive same-frontier failures over the host window, then clears on healthy/reset', () => {
  let now = 0; const confirmation = createLocalApplicationRecoveryConfirmation(() => now);
  expect(confirmation.observe(trigger())).toMatchObject({ state: 'pending', failureCount: 1 });
  now = 1000; expect(confirmation.observe(trigger())).toMatchObject({ state: 'pending', failureCount: 2 });
  now = 2000; expect(confirmation.observe(trigger())).toMatchObject({ state: 'pending', failureCount: 3 });
  now = 10000; expect(confirmation.observe(trigger())).toMatchObject({ state: 'confirmed', failureCount: 4, elapsedMs: 10000 });
  confirmation.reset(); expect(confirmation.snapshot()).toBeUndefined();
  expect(confirmation.observe(trigger())).toMatchObject({ state: 'pending', failureCount: 1, elapsedMs: 0 });
});
it('never confirms an unsampled request or a late healthy 200 as a child outage', () => {
  let now = 0; const confirmation = createLocalApplicationRecoveryConfirmation(() => now);
  for (let count = 0; count < 5; count++) {
    now += 10000;
    expect(confirmation.observe(trigger('runtime:http:neutral', 'deadline-before-probe'))).toMatchObject({ state: 'pending', reason: 'probe-overdue', failureCount: 0 });
    expect(confirmation.observe(trigger('runtime:http:neutral', 'deadline-after-probe', 200))).toMatchObject({ state: 'pending', reason: 'probe-overdue', failureCount: 0 });
  }
  expect(confirmation.observe(trigger())).toMatchObject({ state: 'pending', failureCount: 1 });
});
it('does not combine different nodes/checks, long gaps or backwards clock readings', () => {
  let now = 0; const confirmation = createLocalApplicationRecoveryConfirmation(() => now);
  confirmation.observe(trigger()); now = 10001;
  expect(confirmation.observe(trigger('runtime:http:other'))).toMatchObject({ state: 'pending', failureCount: 1, elapsedMs: 0 });
  now = 11000; confirmation.observe(trigger('runtime:http:other')); now = 41001;
  expect(confirmation.observe(trigger('runtime:http:other'))).toMatchObject({ state: 'pending', failureCount: 1, elapsedMs: 0 });
  now = 0; expect(confirmation.observe(trigger('runtime:http:other'))).toMatchObject({ state: 'pending', failureCount: 1, elapsedMs: 0 });
});
it('keeps confirmed process death and existing provider failures immediately repairable', () => {
  const confirmation = createLocalApplicationRecoveryConfirmation(() => 0);
  expect(confirmation.observe({ ...trigger(), runtime: { phase: 'process-liveness', nodeId: 'runtime:http:neutral', pid: 100 } })).toMatchObject({ state: 'confirmed', reason: 'owned-process-exited', failureCount: 1 });
  for (const code of ['LOCAL_POSTGRES_OWNED_CONTAINER_STOPPED', 'LOCAL_JETSTREAM_OWNED_CONTAINER_STOPPED', 'LOCAL_OBJECT_STORAGE_OWNED_CONTAINER_STOPPED', 'LOCAL_HATCHET_OWNED_CONTAINER_STOPPED'] as const) { // typecast: fixed approved provider codes, not caller-selected diagnostics.
    expect(confirmation.observe({ ...trigger(), code })).toMatchObject({ state: 'confirmed', reason: 'approved-provider-failure', failureCount: 1 });
  }
});
it('withholds repair for missing/throwing observation fields or an invalid clock', () => {
  let now = 0; const confirmation = createLocalApplicationRecoveryConfirmation(() => now);
  const runtime = {}; Object.defineProperty(runtime, 'backend', { get() { throw new Error('PRIVATE_OBSERVER'); } });
  expect(confirmation.observe({ ...trigger(), runtime })).toMatchObject({ state: 'pending', reason: 'unobserved', failureCount: 0 });
  now = Number.NaN; expect(confirmation.observe(trigger())).toMatchObject({ state: 'pending', reason: 'unobserved', failureCount: 0 });
});

it.each(['deadline-before-probe', 'deadline-after-probe'])('exhausts continuous overdue observation at the host ceiling: %s', outcome => {
  let now = 0; const confirmation = createLocalApplicationRecoveryConfirmation(() => now);
  expect(confirmation.observe(trigger('runtime:http:neutral', outcome, 200))).toMatchObject({ state: 'pending', failureCount: 0, unreadyElapsedMs: 0, ceilingMs: 60000 });
  now = 59999;
  expect(confirmation.observe(trigger('runtime:http:neutral', outcome, 200))).toMatchObject({ state: 'pending', unreadyElapsedMs: 59999 });
  now = 60000;
  expect(confirmation.observe(trigger('runtime:http:neutral', outcome, 200))).toMatchObject({ state: 'exhausted', reason: 'probe-overdue', failureCount: 0, unreadyElapsedMs: 60000 });
});
it('does not reset one subject\'s continuous-unready ceiling on missing fields or long sample gaps', () => {
  let now = 0; const confirmation = createLocalApplicationRecoveryConfirmation(() => now);
  confirmation.observe({ ...trigger(), runtime: {} });
  now = 31000; confirmation.observe({ ...trigger(), runtime: {} });
  now = 60000;
  expect(confirmation.observe({ ...trigger(), runtime: {} })).toMatchObject({ state: 'exhausted', reason: 'unobserved', unreadyElapsedMs: 60000 });
  confirmation.reset();
  now = 61000; confirmation.observe(trigger('runtime:http:one', 'deadline-before-probe', 200));
  now = 100000; confirmation.observe(trigger('runtime:http:one', 'deadline-after-probe', 200));
  now = 121000;
  expect(confirmation.observe(trigger('runtime:http:one', 'deadline-before-probe', 200))).toMatchObject({ state: 'exhausted', reason: 'probe-overdue', unreadyElapsedMs: 60000 });
  confirmation.reset();
  expect(confirmation.observe({ ...trigger(), runtime: {} })).toMatchObject({ state: 'pending', reason: 'unobserved', unreadyElapsedMs: 0 });
});
it('counts each process\'s own sustained unreadiness, not late probes spread across processes under contention', () => {
  let now = 0; const confirmation = createLocalApplicationRecoveryConfirmation(() => now);
  // One late probe per round, each round a different process, for three minutes.
  const nodes = ['runtime:http:one', 'runtime:http:two', 'runtime:http:three'];
  for (let round = 0; round <= 180; round++) {
    now = round * 1000;
    expect(confirmation.observe(trigger(nodes[round % nodes.length], 'deadline-before-probe', 200))).toMatchObject({ state: 'pending', reason: 'probe-overdue', unreadyElapsedMs: 0 });
  }
  // A changed frontier starts its own episode; the other node's age is not inherited.
  now = 200000; confirmation.observe(trigger('runtime:http:one'));
  now = 259999; expect(confirmation.observe(trigger('runtime:http:two', 'deadline-after-probe', 200))).toMatchObject({ state: 'pending', unreadyElapsedMs: 0 });
  now = 319999; expect(confirmation.observe(trigger('runtime:http:two', 'deadline-after-probe', 200))).toMatchObject({ state: 'exhausted', unreadyElapsedMs: 60000 });
});
it('preserves proven-death/provider recovery at the observation ceiling and clears on healthy/reset', () => {
  let now = 0; const confirmation = createLocalApplicationRecoveryConfirmation(() => now);
  confirmation.observe({ ...trigger(), runtime: {} }); now = 60000;
  expect(confirmation.observe({ ...trigger(), runtime: { phase: 'process-liveness', nodeId: 'runtime:http:neutral', pid: 100 } })).toMatchObject({ state: 'confirmed', reason: 'owned-process-exited' });
  confirmation.observe({ ...trigger(), runtime: {} }); now = 120000;
  expect(confirmation.observe({ ...trigger(), code: 'LOCAL_POSTGRES_OWNED_CONTAINER_STOPPED' })).toMatchObject({ state: 'confirmed', reason: 'approved-provider-failure' });
  confirmation.observe({ ...trigger(), runtime: {} }); now = 179999; confirmation.reset();
  expect(confirmation.observe({ ...trigger(), runtime: {} })).toMatchObject({ state: 'pending', unreadyElapsedMs: 0 });
});

const databaseTrigger = (nodeId = 'provider:neutral-workflows', elapsedMs = 12): LocalApplicationRecoveryTrigger<Readonly<object>> => ({
  origin: 'passive-readiness-monitor', code: 'LOCAL_HATCHET_OPERATIONAL_DATABASE_UNREADY', observedAtUnixMs: 1000,
  runtime: { phase: 'runtime-readiness', backend: { phase: 'providers', nodeId, check: 'workflow-engine-readiness',
    providerDatabase: { physicalState: 'running', memberDigest: 'a'.repeat(64), phase: 'operational-database', check: 'session-identity', failureClass: 'connection-reset', elapsedMs, deadlineMs: 5000 } } },
});
it('confirms running owned provider database outages only across the existing window and resets a transient failure', () => {
  let now = 0; const confirmation = createLocalApplicationRecoveryConfirmation(() => now);
  expect(confirmation.observe(databaseTrigger())).toMatchObject({ state: 'pending', reason: 'provider-database-outage', failureCount: 1 });
  confirmation.reset(); expect(confirmation.snapshot()).toBeUndefined();
  now = 100; expect(confirmation.observe(databaseTrigger()).state).toBe('pending');
  now = 5100; expect(confirmation.observe(databaseTrigger()).state).toBe('pending');
  now = 10100; expect(confirmation.observe(databaseTrigger())).toMatchObject({ state: 'confirmed', failureCount: 3, elapsedMs: 10000 });
  expect(confirmation.observe({ ...databaseTrigger(), code: 'LOCAL_HATCHET_OWNED_CONTAINER_STOPPED' })).toMatchObject({ state: 'confirmed', reason: 'approved-provider-failure' });
});
it('never repairs on an overdue or unproven provider database observation and retains the continuous ceiling', () => {
  let now = 0; const confirmation = createLocalApplicationRecoveryConfirmation(() => now);
  expect(confirmation.observe(databaseTrigger('provider:neutral-workflows', 5001))).toMatchObject({ state: 'pending', reason: 'probe-overdue', failureCount: 0 });
  now = 60000;
  expect(confirmation.observe({ ...databaseTrigger(), runtime: {} })).toMatchObject({ state: 'exhausted', reason: 'unobserved', failureCount: 0 });
});
it.each(['unknown', 'session-mismatch', 'sqlstate'])('does not grant repair from a non-transient database class: %s', failureClass => {
  let now = 0; const confirmation = createLocalApplicationRecoveryConfirmation(() => now);
  const sample = { ...databaseTrigger(), runtime: { backend: { nodeId: 'provider:neutral-workflows', providerDatabase: {
    physicalState: 'running', memberDigest: 'a'.repeat(64), phase: 'operational-database', check: 'session-identity', failureClass, sqlState: '28P01', elapsedMs: 2, deadlineMs: 5000 } } } };
  for (now = 0; now <= 10000; now += 5000) expect(confirmation.observe(sample)).toMatchObject({ state: 'pending', reason: 'unobserved', failureCount: 0 });
});
it('does not combine failures from different selected provider database members', () => {
  let now = 0; const confirmation = createLocalApplicationRecoveryConfirmation(() => now);
  confirmation.observe(databaseTrigger()); now = 5000; confirmation.observe(databaseTrigger()); now = 10000;
  expect(confirmation.observe(databaseTrigger('provider:another-workflows'))).toMatchObject({ state: 'pending', failureCount: 1, elapsedMs: 0 });
});

it.each(['exited', 'unknown', undefined])('does not count a database sample without fresh running custody: %s', physicalState => {
  let now = 0; const confirmation = createLocalApplicationRecoveryConfirmation(() => now);
  const sample = { ...databaseTrigger(), runtime: { backend: { nodeId: 'provider:neutral-workflows', providerDatabase: {
    physicalState, memberDigest: 'a'.repeat(64), phase: 'operational-database', check: 'session-identity', failureClass: 'connection-reset', elapsedMs: 2, deadlineMs: 5000 } } } };
  for (now = 0; now <= 10000; now += 5000) expect(confirmation.observe(sample)).toMatchObject({ state: 'pending', reason: 'unobserved', failureCount: 0 });
});

it('does not combine different full member identities whose sanitized display names collide', () => {
  let now = 0; const confirmation = createLocalApplicationRecoveryConfirmation(() => now);
  confirmation.observe(databaseTrigger()); now = 5000; confirmation.observe(databaseTrigger()); now = 10000;
  const sample = { ...databaseTrigger(), runtime: { backend: { nodeId: 'provider:neutral-workflows', providerDatabase: {
    physicalState: 'running', memberDigest: 'b'.repeat(64), phase: 'operational-database', check: 'session-identity', failureClass: 'connection-reset', elapsedMs: 2, deadlineMs: 5000 } } } };
  expect(confirmation.observe(sample)).toMatchObject({ state: 'pending', failureCount: 1, elapsedMs: 0 });
});


const providerCases = [
  { code: 'LOCAL_OBJECT_STORAGE_BUCKET_UNREADY', family: 'object-storage', check: 'bucket-head' },
  { code: 'LOCAL_JETSTREAM_STREAM_UNREADY', family: 'event-log', check: 'stream-read' },
  { code: 'LOCAL_HATCHET_AUTHENTICATED_RUNTIME_UNREADY', family: 'workflow-engine', check: 'authenticated-engine' },
  { code: 'LOCAL_POSTGRES_RESTRICTED_SQL_READINESS_INVALID', family: 'postgres', check: 'restricted-role' },
] satisfies readonly { code: LocalApplicationRecoveryTrigger<Readonly<object>>['code']; family: string; check: string }[];
function providerTrigger(sample: typeof providerCases[number], outcome = 'not-ready', memberDigest = 'a'.repeat(64)) {
  return { origin: 'passive-readiness-monitor', code: sample.code, observedAtUnixMs: 1000,
    runtime: { phase: 'runtime-readiness', backend: { phase: 'providers', nodeId: 'provider:neutral', providerReadiness: {
      family: sample.family, check: sample.check, outcome, memberDigest, physicalState: 'running', elapsedMs: 12, deadlineMs: 2000,
    } } } } satisfies LocalApplicationRecoveryTrigger<Readonly<object>>;
}
it.each(providerCases)('confirms only repeated timely same-member $family failures, never a single probe', sample => {
  let now = 0; const confirmation = createLocalApplicationRecoveryConfirmation(() => now);
  expect(confirmation.observe(providerTrigger(sample))).toMatchObject({ state: 'pending', failureCount: 1, reason: 'provider-readiness-outage' });
  now = 5000; expect(confirmation.observe(providerTrigger(sample))).toMatchObject({ state: 'pending', failureCount: 2 });
  now = 10000; expect(confirmation.observe(providerTrigger(sample))).toMatchObject({ state: 'confirmed', failureCount: 3 });
  confirmation.reset(); expect(confirmation.snapshot()).toBeUndefined();
});
it.each(providerCases)('withholds repair for timed out, late, unobserved and denied $family probes', sample => {
  for (const outcome of ['timed-out', 'late-success', 'probe-unavailable', 'access-denied']) {
    let now = 0; const confirmation = createLocalApplicationRecoveryConfirmation(() => now);
    for (now = 0; now <= 10000; now += 5000) expect(confirmation.observe(providerTrigger(sample, outcome)).state).toBe('pending');
    expect(confirmation.snapshot()?.failureCount).toBe(0);
    now = 60000; expect(confirmation.observe(providerTrigger(sample, outcome)).state).toBe('exhausted');
  }
});
it.each(providerCases)('does not combine distinct physical $family members or unproven running custody', sample => {
  let now = 0; const confirmation = createLocalApplicationRecoveryConfirmation(() => now);
  confirmation.observe(providerTrigger(sample)); now = 5000; confirmation.observe(providerTrigger(sample)); now = 10000;
  expect(confirmation.observe(providerTrigger(sample, 'not-ready', 'b'.repeat(64)))).toMatchObject({ state: 'pending', failureCount: 1 });
  const missing = providerTrigger(sample); missing.runtime.backend.providerReadiness.physicalState = 'unobserved';
  expect(confirmation.observe(missing)).toMatchObject({ state: 'pending', reason: 'unobserved', failureCount: 0 });
});
it('never promotes an HTTP timeout or late negative response into a repair verdict', () => {
  let now = 0; const confirmation = createLocalApplicationRecoveryConfirmation(() => now);
  for (now = 0; now <= 10000; now += 5000) expect(confirmation.observe(trigger('runtime:http:neutral', 'deadline-after-probe', 503)))
    .toMatchObject({ state: 'pending', reason: 'probe-overdue', failureCount: 0 });
});
it('does not count a timed out running Hatchet database as a proven outage', () => {
  let now = 0; const confirmation = createLocalApplicationRecoveryConfirmation(() => now);
  const sample = { ...databaseTrigger(), runtime: { backend: { nodeId: 'provider:neutral', providerDatabase: {
    physicalState: 'running', memberDigest: 'a'.repeat(64), phase: 'operational-database', check: 'session-identity', failureClass: 'timeout', elapsedMs: 2000, deadlineMs: 5000,
  } } } };
  for (now = 0; now <= 10000; now += 5000) expect(confirmation.observe(sample)).toMatchObject({ state: 'pending', reason: 'probe-overdue', failureCount: 0 });
});


it('does not count an aborted HTTP probe or a missing terminal observation as an outage', () => {
  let now = 0; const confirmation = createLocalApplicationRecoveryConfirmation(() => now);
  for (now = 0; now <= 10000; now += 5000) {
    const sample = { ...trigger(), runtime: { backend: { nodeId: 'runtime:http:neutral', processReadiness: {
      checkIndex: 0, outcome: 'transport-unavailable', probeSignalAborted: true,
    } } } };
    expect(confirmation.observe(sample)).toMatchObject({ state: 'pending', reason: 'probe-overdue', failureCount: 0 });
  }
  const unsampled = { ...trigger(), runtime: { backend: { nodeId: 'runtime:http:neutral' } } };
  expect(confirmation.observe(unsampled)).toMatchObject({ state: 'pending', reason: 'unobserved', failureCount: 0 });
});
it.each([
  { code: 'LOCAL_JETSTREAM_PHYSICAL_OBSERVATION_FAILED', family: 'event-log' },
  { code: 'LOCAL_OBJECT_STORAGE_PHYSICAL_OBSERVATION_FAILED', family: 'object-storage' },
] as const)('treats a $family mounted-backing read that ran out of time as a slow probe, never an outage', ({ code, family }) => {
  // A host disk tool stalled under CPU contention: the provider is unobserved.
  const slow = { origin: 'passive-readiness-monitor', code, observedAtUnixMs: 1000,
    runtime: { phase: 'runtime-readiness', backend: { phase: 'providers', nodeId: 'provider:neutral', providerReadiness: {
      family, check: 'backing-mount', outcome: 'timed-out', memberDigest: 'a'.repeat(64), physicalState: 'unobserved',
      elapsedMs: 15000, deadlineMs: 15000 } } } } satisfies LocalApplicationRecoveryTrigger<Readonly<object>>;
  let now = 0; const confirmation = createLocalApplicationRecoveryConfirmation(() => now);
  for (now = 0; now < 60000; now += 5000) expect(confirmation.observe(slow)).toMatchObject({ state: 'pending', reason: 'probe-overdue', failureCount: 0 });
  now = 60000; expect(confirmation.observe(slow)).toMatchObject({ state: 'exhausted', reason: 'probe-overdue', failureCount: 0 });
  // A process that actually died is still confirmed on its first sample.
  const exited = { ...trigger(), runtime: { phase: 'process-liveness', nodeId: 'runtime:http:neutral', pid: 4242 } };
  expect(confirmation.observe(exited)).toMatchObject({ state: 'confirmed', reason: 'owned-process-exited' });
});
