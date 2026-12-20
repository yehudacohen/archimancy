import { expect, it } from 'vitest';
import { applicationFailureObservation } from '../src/operation-failure.js';
import { registerApplicationRecoveryFailureDiagnostic } from '../src/application-failure-diagnostics.js';
import { applicationProcessReadiness, applicationProcessRecoveryReadiness, applicationProcessRecoveryReadinessAttempts,
  type ApplicationProcessProps } from '../src/application-process-resource.js';
import { defaultApplicationProcessRecoveryReadinessTimeoutMs, resolveApplicationProcessStartupHostPolicy } from '../src/application-process-startup-policy.js';
import type { ApplicationProcessReadinessObservation } from '../src/application-process-readiness-observation.js';

const props: ApplicationProcessProps = { executable: '/neutral/node', args: [], cwd: '/neutral',
  configurationDigest: 'sha256:' + 'a'.repeat(64), environmentNames: ['NEUTRAL_SECRET'], sensitiveEnvironmentNames: ['NEUTRAL_SECRET'],
  healthUrl: 'http://127.0.0.1:12345/ready', startupTimeoutMs: 100 };
const notReadyBody = () => new Response(JSON.stringify({ ready: false, localReady: true, dependencies: [
  { name: 'neutral remote', ready: false, targetNodeId: 'runtime:http:neutral-remote', lastHttpStatus: 503, probeFailureClass: 'status' },
  { name: 'neutral other', ready: true, targetNodeId: 'runtime:http:neutral-other', lastHttpStatus: 200 }] }),
{ status: 503, headers: { 'content-type': 'application/json' } });

it('confirms a running process whose first readiness answer is later than one second', async () => {
  let calls = 0;
  // The host answers after its own remote fan-out: the first answer takes 1.2 s, the next is immediate.
  const slowThenReady = async (_url: string, init?: RequestInit) => {
    calls += 1;
    if (calls === 1) await new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, 1200);
      init?.signal?.addEventListener('abort', () => { clearTimeout(timer); reject(init.signal?.reason); }, { once: true });
    });
    return new Response(null, { status: 200 });
  };
  // A single probe with the former fixed one-second deadline refuses this healthy process.
  expect(await applicationProcessReadiness(props, {}, Date.now() + 1000, async () => {}, slowThenReady)).toBe(false);
  calls = 0;
  const policy = resolveApplicationProcessStartupHostPolicy();
  expect(await applicationProcessRecoveryReadiness(props, {}, { timeoutMs: policy.recoveryReadinessTimeoutMs,
    current: async () => {}, fetchImplementation: slowThenReady })).toBe(true);
  expect(calls).toBe(1);
});

it('retries a transient not-ready answer and stops at the bounded attempt count', async () => {
  let calls = 0;
  const flapping = async () => (++calls === 1 ? notReadyBody() : new Response(null, { status: 200 }));
  expect(await applicationProcessRecoveryReadiness(props, {}, { timeoutMs: 5_000, current: async () => {}, fetchImplementation: flapping })).toBe(true);
  expect(calls).toBe(2);
  calls = 0;
  const bodies: object[] = [];
  const observations: ApplicationProcessReadinessObservation[] = [];
  expect(await applicationProcessRecoveryReadiness(props, { NEUTRAL_SECRET: 'neutral-secret-value' }, { timeoutMs: 10_000, current: async () => {},
    fetchImplementation: async () => { calls += 1; return notReadyBody(); },
    onObservation: value => observations.push(value), onReadinessBody: value => bodies.push(value) })).toBe(false);
  expect(calls).toBe(applicationProcessRecoveryReadinessAttempts);
  expect(observations.at(-1)).toMatchObject({ outcome: 'http-not-ready', httpStatus: 503 });
  expect(bodies.at(-1)).toMatchObject({ state: 'parsed', ready: false, classification: 'remote-dependency-pending', pendingRemoteDependencyCount: 1 });
});

it('keeps currentness loss fatal instead of retrying it', async () => {
  const lost = new Error('NEUTRAL_FENCE_LOST');
  await expect(applicationProcessRecoveryReadiness(props, {}, { timeoutMs: 5_000, current: async () => { throw lost; },
    fetchImplementation: async () => new Response(null, { status: 200 }) })).rejects.toBe(lost);
});

it('takes the recovery deadline from the host policy and validates it', () => {
  expect(resolveApplicationProcessStartupHostPolicy().recoveryReadinessTimeoutMs).toBe(defaultApplicationProcessRecoveryReadinessTimeoutMs);
  const base = { maximumConcurrentStarts: 2, maximumStartupTimeoutMs: 60_000, maximumQueueWaitMs: 60_000 };
  expect(resolveApplicationProcessStartupHostPolicy(base).recoveryReadinessTimeoutMs).toBe(defaultApplicationProcessRecoveryReadinessTimeoutMs);
  expect(resolveApplicationProcessStartupHostPolicy({ ...base, recoveryReadinessTimeoutMs: 30_000 }).recoveryReadinessTimeoutMs).toBe(30_000);
  for (const value of [0, -1, 0.5, 600_001]) {
    expect(() => resolveApplicationProcessStartupHostPolicy({ ...base, recoveryReadinessTimeoutMs: value })).toThrow('HOST_POLICY_INVALID');
  }
  expect(() => Reflect.apply(resolveApplicationProcessStartupHostPolicy, undefined, [{ ...base, unknown: 1 }])).toThrow('HOST_POLICY_INVALID');
});

it('names the failing node, its last probe and the closed readiness answer in the failure observation', () => {
  const cause = new Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID');
  const probe: ApplicationProcessReadinessObservation = Object.freeze({ checkIndex: 0, step: 'completed', outcome: 'http-not-ready',
    elapsedMs: 40, deadlineAtUnixMs: 2_000, deadlineRemainingMs: 1_960, httpStatus: 503 });
  registerApplicationRecoveryFailureDiagnostic(cause, { phase: 'http-readiness', check: 'process-readiness', elapsedMs: 40,
    resourceId: 'runtime:http:neutral-host', processReadiness: probe,
    readiness: { state: 'parsed', ready: false, classification: 'remote-dependency-pending', pendingRemoteDependencyCount: 1,
      remoteDependencies: [{ index: 0, name: 'PRIVATE dependency name', ready: false, targetNodeId: 'runtime:http:neutral-remote', lastHttpStatus: 503 },
        { index: 1, name: 'PRIVATE ready', ready: true, targetNodeId: 'runtime:http:neutral-other' }] } });
  const observation = applicationFailureObservation(cause);
  expect(observation).toMatchObject({ code: 'LOCAL_APPLICATION_RECOVERY_STEP_FAILED', phase: 'recovery', check: 'process-readiness',
    recovery: { nodeId: 'runtime:http:neutral-host', elapsedMs: 40, processReadiness: { outcome: 'http-not-ready', httpStatus: 503 },
      readiness: { ready: false, classification: 'remote-dependency-pending',
        pendingRemoteDependencies: [{ index: 0, targetNodeId: 'runtime:http:neutral-remote', lastHttpStatus: 503 }] } } });
  expect(JSON.stringify(observation)).not.toMatch(/PRIVATE|name/);
  const pathLike = new Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID');
  registerApplicationRecoveryFailureDiagnostic(pathLike, { phase: 'http-readiness', check: 'process-readiness', elapsedMs: 1, resourceId: '/private/path' });
  expect(applicationFailureObservation(pathLike)?.recovery).toBeUndefined();
});

it('refuses a malformed declaration before probing, as the start path does', async () => {
  let probes = 0;
  const probe = async () => { probes += 1; return new Response(null, { status: 200 }); };
  await expect(applicationProcessRecoveryReadiness({ ...props, sensitiveEnvironmentNames: ['UNDECLARED_SECRET'] }, {},
    { timeoutMs: 1_000, current: async () => {}, fetchImplementation: probe })).rejects.toThrow('APPLICATION_PROCESS_DECLARATION_INVALID');
  expect(probes).toBe(0);
});
