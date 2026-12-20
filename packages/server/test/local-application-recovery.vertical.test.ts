import { expect, it } from 'vitest';
import { checkLocalApplicationReadiness, isRecoverableLocalApplicationFailure, localApplicationRecoveryHost } from '../src/local-application-recovery.js';

it.each([
  'LOCAL_APPLICATION_HTTP_READINESS_INVALID', 'LOCAL_POSTGRES_RESTRICTED_SQL_READINESS_INVALID',
  'LOCAL_POSTGRES_OWNED_CONTAINER_STOPPED', 'LOCAL_JETSTREAM_OWNED_CONTAINER_STOPPED',
  'LOCAL_HATCHET_OPERATIONAL_DATABASE_UNREADY',
  'LOCAL_OBJECT_STORAGE_OWNED_CONTAINER_STOPPED', 'LOCAL_HATCHET_OWNED_CONTAINER_STOPPED',
])('recovers the same owned root for %s', code => {
  expect(isRecoverableLocalApplicationFailure(new Error(code))).toBe(true);
});

it('does not turn ownership, epoch, unknown transport errors or structural lookalikes into recovery', () => {
  for (const cause of [new Error('LOCAL_JETSTREAM_RETAINED_IDENTITY_INVALID'),
    new Error('LOCAL_NATIVE_OPERATION_EPOCH_LOST'),
    new Error('LOCAL_HATCHET_RETAINED_IDENTITY_INVALID'), new Error('LOCAL_HATCHET_RETAINED_ARTIFACTS_INVALID_NO_REGENERATION'),
    new Error('LOCAL_HATCHET_AUTHENTICATED_READINESS_INVALID'), new Error('unknown transport error'),
    { message: 'LOCAL_JETSTREAM_OWNED_CONTAINER_STOPPED' }, null, undefined]) {
    expect(isRecoverableLocalApplicationFailure(cause)).toBe(false);
  }
});

it('retains the exact recovery code while carrying process diagnostics in the cause', () => {
  expect(isRecoverableLocalApplicationFailure(new Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID', {
    cause: new Error('Owned application process 12345 exited'),
  }))).toBe(true);
  expect(isRecoverableLocalApplicationFailure(new Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID: diagnostic suffix'))).toBe(false);
});

it('captures the actual first readiness frontier before later recovery phases replace it', async () => {
  let phase: Readonly<{ phase: string; check: string; nodeId: string; elapsedMs: number }> = Object.freeze({ phase: 'http-readiness', check: 'process-readiness', nodeId: 'runtime:http:neutral-receiver', elapsedMs: 12 });
  const failure = new Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID');
  const result = await checkLocalApplicationReadiness({ checkReady: async () => { throw failure; }, recoveryObservation: () => phase });
  phase = Object.freeze({ phase: 'recovery-apply', check: 'stack-recovery-apply', nodeId: 'runtime:http:neutral-host', elapsedMs: 30 });
  expect(result).toMatchObject({ healthy: false, trigger: { origin: 'passive-readiness-monitor', code: 'LOCAL_APPLICATION_HTTP_READINESS_INVALID',
    runtime: { phase: 'http-readiness', check: 'process-readiness', nodeId: 'runtime:http:neutral-receiver' } } });
  expect(Object.isFrozen(result)).toBe(true);
  expect(JSON.stringify(result)).not.toContain('neutral-host');
});

it('adds no extra readiness probe and preserves nonrecoverable exception identity', async () => {
  let probes = 0, observations = 0;
  expect(await checkLocalApplicationReadiness({ checkReady: async () => { probes++; }, recoveryObservation: () => { observations++; return undefined; } })).toEqual({ healthy: true });
  expect(probes).toBe(1); expect(observations).toBe(0);
  const failure = new Error('NEUTRAL_UNKNOWN_OR_OWNERSHIP_FAILURE');
  await expect(checkLocalApplicationReadiness({ checkReady: async () => { throw failure; }, recoveryObservation: () => { observations++; return undefined; } })).rejects.toBe(failure);
  expect(observations).toBe(0);
});

it('keeps an approved code when its diagnostic observer fails without projecting the observer exception', async () => {
  const result = await checkLocalApplicationReadiness({ checkReady: async () => { throw new Error('LOCAL_POSTGRES_OWNED_CONTAINER_STOPPED'); },
    recoveryObservation: () => { throw new Error('NEUTRAL_PRIVATE_DIAGNOSTIC_MESSAGE'); } });
  expect(result).toMatchObject({ healthy: false, trigger: { code: 'LOCAL_POSTGRES_OWNED_CONTAINER_STOPPED' } });
  expect(JSON.stringify(result)).not.toContain('NEUTRAL_PRIVATE_DIAGNOSTIC_MESSAGE');
});


it.each(['role-policy', 'row-count'])('keeps a restricted SQL %s violation out of transient confirmation', async phase => {
  const failure = Object.assign(new Error('LOCAL_POSTGRES_RESTRICTED_SQL_READINESS_INVALID'), { phase });
  expect(isRecoverableLocalApplicationFailure(failure)).toBe(false);
  await expect(checkLocalApplicationReadiness({ checkReady: async () => { throw failure; }, recoveryObservation: () => ({}) })).rejects.toBe(failure);
});
it.each(['LOCAL_OBJECT_STORAGE_BUCKET_UNREADY', 'LOCAL_JETSTREAM_STREAM_UNREADY', 'LOCAL_HATCHET_AUTHENTICATED_RUNTIME_UNREADY',
  'LOCAL_OBJECT_STORAGE_PHYSICAL_OBSERVATION_FAILED', 'LOCAL_JETSTREAM_PHYSICAL_OBSERVATION_FAILED', 'LOCAL_HATCHET_PHYSICAL_OBSERVATION_FAILED'])
('routes %s through source confirmation rather than immediately terminating the owner', async code => {
  const result = await checkLocalApplicationReadiness({ checkReady: async () => { throw new Error(code); }, recoveryObservation: () => ({}) });
  expect(result).toMatchObject({ healthy: false, trigger: { code, origin: 'passive-readiness-monitor' } });
});

it('names the one failing host for its own liveness or HTTP readiness, and no host for a provider or unknown process', () => {
  const processes = [{ nodeId: 'neutral.a' }, { nodeId: 'neutral.b' }, { nodeId: 'neutral.c' }];
  const trigger = (code: 'LOCAL_APPLICATION_HTTP_READINESS_INVALID' | 'LOCAL_POSTGRES_OWNED_CONTAINER_STOPPED', runtime: object) =>
    ({ origin: 'passive-readiness-monitor' as const, code, observedAtUnixMs: 1, runtime });
  const http = (nodeId: string) => trigger('LOCAL_APPLICATION_HTTP_READINESS_INVALID', { phase: 'runtime-readiness', elapsedMs: 1, backend: { phase: 'http-readiness', nodeId } });
  expect(localApplicationRecoveryHost(http('neutral.b'), processes)).toBe('neutral.b');
  expect(localApplicationRecoveryHost(trigger('LOCAL_APPLICATION_HTTP_READINESS_INVALID', { phase: 'process-liveness', elapsedMs: 1, nodeId: 'neutral.c', pid: 9 }), processes)).toBe('neutral.c');
  expect(localApplicationRecoveryHost(http('neutral.unknown'), processes)).toBeUndefined();
  expect(localApplicationRecoveryHost(http('neutral.a'), [...processes, { nodeId: 'neutral.a' }])).toBeUndefined();
  expect(localApplicationRecoveryHost(trigger('LOCAL_APPLICATION_HTTP_READINESS_INVALID', { phase: 'runtime-readiness', elapsedMs: 1, backend: { phase: 'providers', nodeId: 'neutral.a' } }), processes)).toBeUndefined();
  expect(localApplicationRecoveryHost(trigger('LOCAL_POSTGRES_OWNED_CONTAINER_STOPPED', { phase: 'process-liveness', elapsedMs: 1, nodeId: 'neutral.a', pid: 9 }), processes)).toBeUndefined();
});
