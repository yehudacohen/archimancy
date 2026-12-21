import { performance } from 'node:perf_hooks';
import { applicationProcessReadiness, type ApplicationProcessProps } from '../../deployment-alchemy/src/application-process-resource.js';
import type { ApplicationProcessReadinessObservation } from '../../deployment-alchemy/src/application-process-readiness-observation.js';
import { expect, it } from 'vitest';
import { createLocalApplicationRecoveryConfirmation } from '../src/local-application-recovery-confirmation.js';
import { checkLocalApplicationReadiness } from '../src/local-application-recovery.js';
import { liveRecoveryAuthority as fixture } from './fixtures/live-recovery-authority.js';

// Real emitted framework authority + real HTTP/store writes/probes/own child.
// No SQL/Docker or full application executor is claimed; actual controller
// projection is independently covered by local-native-recovery-observation.
const liveRecoveryPolicyEnabled = process.env.ARCHIMANCY_RECOVERY_POLICY_LIVE === '1';

it.skipIf(!liveRecoveryPolicyEnabled)('does not authorize global repair during a short privileged call on an alive authority, then recovers serving health', async () => {
  const f = await fixture(2000), confirmation = createLocalApplicationRecoveryConfirmation();
  try {
    expect(await checkLocalApplicationReadiness(f.runtime)).toEqual({ healthy: true });
    const call = f.busy(); await call.started;
    for (let index = 0; index < 3; index++) {
      const sample = await checkLocalApplicationReadiness(f.runtime); expect(sample.healthy).toBe(false);
      if (sample.healthy) throw Error('NEUTRAL_BUSY_PROBE_UNEXPECTED_READY');
      expect(confirmation.observe(sample.trigger).state).toBe('pending');
      expect(() => process.kill(f.pid, 0)).not.toThrow();
    }
    const response = await call.request; expect(response.status).toBe(201); await response.body?.cancel();
    expect(await checkLocalApplicationReadiness(f.runtime)).toEqual({ healthy: true });
    confirmation.reset(); expect(confirmation.snapshot()).toBeUndefined();
    await f.stop(); expect(() => process.kill(f.pid, 0)).toThrow();
    expect(confirmation.observe({ origin: 'passive-readiness-monitor', code: 'LOCAL_APPLICATION_HTTP_READINESS_INVALID', observedAtUnixMs: Date.now(),
      runtime: { phase: 'process-liveness', nodeId: 'runtime:framework:neutral-authority', pid: f.pid } })).toMatchObject({ state: 'confirmed', reason: 'owned-process-exited' });
  } finally { await f.close(); }
}, 20000);

it.skipIf(!liveRecoveryPolicyEnabled)('authorizes repair only after sustained explicit negative responses cross the real host window', async () => {
  const f = await fixture(12000, 'negative-readiness'), confirmation = createLocalApplicationRecoveryConfirmation();
  try {
    const call = f.busy(); await call.started; const began = performance.now();
    for (const delay of [0, 5100, 10200]) {
      const wait = Math.max(0, began + delay - performance.now()); if (wait) await new Promise(resolve => setTimeout(resolve, wait));
      const sample = await checkLocalApplicationReadiness(f.runtime); if (sample.healthy) throw Error('NEUTRAL_SUSTAINED_PROBE_UNEXPECTED_READY');
      const result = confirmation.observe(sample.trigger);
      expect(result.state).toBe(delay === 10200 ? 'confirmed' : 'pending');
      expect(() => process.kill(f.pid, 0)).not.toThrow();
    }
    const response = await call.request; await response.body?.cancel();
  } finally { await f.close(); }
}, 25000);

// A real child answers200; only delivery back to this parent's readiness await
// is held by a labelled1.2s synchronous stall. This reproduces the late200/false
// abort shape, not the original CPU hotspot or a real-time60s controller episode.
it.skipIf(!liveRecoveryPolicyEnabled)('keeps a live late200 out of both timely Ready and repair evidence, then accepts a timely sample', async () => {
  const f = await fixture(1), confirmation = createLocalApplicationRecoveryConfirmation();
  let probe: ApplicationProcessReadinessObservation | undefined;
  try {
    const pid = f.pid;
    const props: ApplicationProcessProps = { executable: process.execPath, args: [], cwd: '.', configurationDigest: 'sha256:' + 'a'.repeat(64),
      environmentNames: [], sensitiveEnvironmentNames: [], healthUrl: f.origin + '/healthz', startupTimeoutMs: 1000,
      readinessChecks: [{ url: f.origin + '/healthz', bearerEnvironmentName: 'NEUTRAL_TOKEN', tokenFormat: 'literal' }] };
    const ready = await applicationProcessReadiness(props, { NEUTRAL_TOKEN: 'neutral-authority-policy-token' }, Date.now() + 1000,
      async () => {}, async (url, init) => {
        const response = await fetch(url, init);
        expect(response.status).toBe(200);
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1200);
        return response;
      }, undefined, value => { probe = value; });
    expect(ready).toBe(false);
    expect(probe).toMatchObject({ outcome: 'deadline-after-probe', httpStatus: 200, deadlineRemainingMs: 0, probeSignalAborted: false });
    expect(probe?.requestMs).toBeGreaterThanOrEqual(1200);
    expect(confirmation.observe({ origin: 'passive-readiness-monitor', code: 'LOCAL_APPLICATION_HTTP_READINESS_INVALID', observedAtUnixMs: Date.now(),
      runtime: { backend: { nodeId: 'runtime:framework:neutral-authority', processReadiness: probe } } })).toMatchObject({ state: 'pending', reason: 'probe-overdue', failureCount: 0 });
    expect(() => process.kill(pid, 0)).not.toThrow();
    await f.runtime.checkReady(); confirmation.reset();
    expect(confirmation.snapshot()).toBeUndefined(); expect(f.pid).toBe(pid); expect(f.repairs).toBe(0);
  } finally { await f.close(); }
}, 15000);
