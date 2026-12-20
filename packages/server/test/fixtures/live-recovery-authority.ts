import { assertClaimedLiveTest } from './claimed-live-test.js';
import { fork } from 'node:child_process';
import { mkdtemp, rm, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { once } from 'node:events';
import { applicationProcessReadiness, type ApplicationProcessProps } from '../../../deployment-alchemy/src/application-process-resource.js';
import type { ApplicationProcessReadinessObservation } from '../../../deployment-alchemy/src/application-process-readiness-observation.js';
import type { LocalNativeRunningApplication } from '../../src/local-native-execution-dispatch.js';

/** Own real emitted authority, HTTP, persistent store and child replacement.
 * Compiler/provider effects are not supplied by this fixture. */
export async function liveRecoveryAuthority(busyMs: number, mode: 'busy' | 'negative-readiness' = 'busy') {
  await assertClaimedLiveTest();
  const root = await mkdtemp(join(tmpdir(), 'archimancy-owned-authority-policy-'));
  const ledger = process.env.ARCHIMANCY_RECOVERY_POLICY_TEST_LEDGER;
  let origin = '', port = 0, nodeId = 'runtime:framework:neutral-authority', retire = async () => {};
  let current: ReturnType<typeof fork> | undefined;
  let probe: ApplicationProcessReadinessObservation | undefined;
  let phase: 'process-liveness' | 'runtime-readiness' = 'runtime-readiness';
  let lastFailurePhase: 'process-liveness' | 'runtime-readiness' | undefined;
  async function spawn() {
    await assertClaimedLiveTest();
    const child = fork(new URL('./recovery-busy-authority.mjs', import.meta.url), [join(root, 'state.json'), String(busyMs), String(port), mode],
      { execPath: process.execPath, execArgv: ['--max-old-space-size=64'], env: {}, detached: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
    current = child; child.stdout?.resume(); child.stderr?.resume();
    const closed = once(child, 'close');
    if (ledger && child.pid) await appendFile(ledger, JSON.stringify({ kind: 'spawned', pid: child.pid, processGroup: child.pid }) + '\n');
    let retiring: Promise<void> | undefined;
    retire = () => retiring ??= (async () => {
      if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
      await closed;
      if (ledger && child.pid) await appendFile(ledger, JSON.stringify({ kind: 'joined', pid: child.pid, processGroup: child.pid }) + '\n');
      for (const identity of [child.pid, child.pid === undefined ? undefined : -child.pid]) {
        if (identity === undefined) throw Error('NEUTRAL_CHILD_IDENTITY_MISSING');
        try { process.kill(identity, 0); } catch (cause) {
          if (cause instanceof Error && Reflect.get(cause, 'code') === 'ESRCH') continue;
          throw cause;
        }
        throw Error('NEUTRAL_OWN_CHILD_NOT_ABSENT');
      }
    })();
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('NEUTRAL_CHILD_READY_TIMEOUT')), 10000);
      child.once('error', cause => { clearTimeout(timer); reject(cause); });
      child.once('exit', () => { clearTimeout(timer); reject(Error('NEUTRAL_CHILD_EXITED_BEFORE_READY')); });
      child.on('message', value => {
        if (!value || typeof value !== 'object' || Reflect.get(value, 'kind') !== 'ready') return;
        const url = Reflect.get(value, 'origin');
        if (typeof url !== 'string' || !/^http:\/\/127\.0\.0\.1:\d+$/u.test(url)) return;
        origin = url; port = Number(new URL(url).port); clearTimeout(timer); resolve();
      });
    });
  }
  try { await spawn(); } catch (cause) { await retire(); await rm(root, { recursive: true, force: true }); throw cause; }
  let calls = 0, repairs = 0;
  const runtime = {
    async checkReady() {
      const child = current; if (!child?.pid) throw Error('NEUTRAL_CHILD_IDENTITY_MISSING');
      phase = 'process-liveness';
      try { process.kill(child.pid, 0); } catch (cause) {
        if (cause instanceof Error && Reflect.get(cause, 'code') === 'ESRCH') { lastFailurePhase = phase; throw Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID'); }
        throw cause;
      }
      phase = 'runtime-readiness';
      const props: ApplicationProcessProps = { executable: process.execPath, args: [], cwd: root, configurationDigest: 'sha256:' + 'a'.repeat(64),
        environmentNames: [], sensitiveEnvironmentNames: [], healthUrl: origin + '/healthz', startupTimeoutMs: 100,
        readinessChecks: [{ url: origin + '/healthz', bearerEnvironmentName: 'NEUTRAL_TOKEN', tokenFormat: 'literal' }] };
      if (!await applicationProcessReadiness(props, { NEUTRAL_TOKEN: 'neutral-authority-policy-token' }, Date.now() + 100, async () => {}, fetch, undefined, value => { probe = value; })) {
        lastFailurePhase = phase; throw Error('LOCAL_APPLICATION_HTTP_READINESS_INVALID');
      }
    },
    recoveryObservation(): ReturnType<LocalNativeRunningApplication['recoveryObservation']> {
      const pid = current?.pid;
      return { phase, elapsedMs: 0, ...(phase === 'process-liveness' && pid !== undefined ? { nodeId, pid } : {}),
        backend: { phase: 'http-readiness', check: 'process-readiness', nodeId, elapsedMs: 0, ...(probe ? { processReadiness: probe } : {}) } };
    },
  };
  return {
    get pid() { if (!current?.pid) throw Error('NEUTRAL_CHILD_IDENTITY_MISSING'); return current.pid; },
    get origin() { return origin; }, get repairs() { return repairs; }, get lastFailurePhase() { return lastFailurePhase; }, runtime,
    setNodeId(value: string) { nodeId = value; },
    busy() {
      const child = current; if (!child) throw Error('NEUTRAL_CHILD_IDENTITY_MISSING');
      const started = new Promise<void>(resolve => { child.once('message', value => {
        if (value && typeof value === 'object' && Reflect.get(value, 'kind') === 'busy') resolve();
      }); });
      const request = fetch(origin + '/v1/resources/coordination.k8s.io/v1/namespaces/neutral/leases', {
        method: 'POST', headers: { authorization: 'Bearer neutral-authority-policy-token', 'content-type': 'application/json' },
        body: JSON.stringify({ apiVersion: 'coordination.k8s.io/v1', kind: 'Lease', metadata: { name: 'neutral-busy-call-' + ++calls }, spec: {} }) });
      void request.catch(() => {}); return { started, request };
    },
    stop: () => retire(),
    async crash() {
      if (!current?.pid) throw Error('NEUTRAL_CHILD_IDENTITY_MISSING');
      current.kill('SIGKILL'); await retire();
    },
    async restart() { repairs++; await retire(); await spawn(); await runtime.checkReady(); },
    async close() { await retire(); await rm(root, { recursive: true, force: true }); },
  };
}
