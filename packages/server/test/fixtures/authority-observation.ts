import { fork } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** Production authority in an owned child, concurrent real dispatch supplied by
 * the native fixture. Does not reproduce the consumer's operator graph. */
export async function observeAuthorityWriteAndDispatch<T>(dispatch: () => Promise<T>) {
  const root = await mkdtemp(join(tmpdir(), 'archimancy-authority-observation-'));
  const child = fork(new URL('./authority-observation.mjs', import.meta.url), [join(root, 'resources.json')],
    { execPath: process.execPath, execArgv: [], env: {}, detached: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'] });
  child.stdout?.resume(); child.stderr?.resume();
  const closed = once(child, 'close');
  let observation: unknown;
  child.on('message', value => {
    if (value && typeof value === 'object' && Reflect.get(value, 'kind') === 'observation') observation = value;
  });
  const samples: { index: number; startedAt: number; elapsedMs: number; status?: number; failed: boolean }[] = [];
  const pending = new Set<Promise<void>>();
  let polling: ReturnType<typeof setInterval> | undefined;
  try {
    const origin = await new Promise<string>((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('AUTHORITY_OBSERVATION_START_TIMEOUT')), 10000);
      child.once('error', cause => { clearTimeout(timer); reject(cause); });
      child.once('exit', () => { clearTimeout(timer); reject(Error('AUTHORITY_OBSERVATION_EARLY_EXIT')); });
      child.on('message', value => {
        if (!value || typeof value !== 'object' || Reflect.get(value, 'kind') !== 'ready') return;
        const url = Reflect.get(value, 'origin');
        if (typeof url !== 'string' || !/^http:\/\/127\.0\.0\.1:\d+$/u.test(url)) return;
        clearTimeout(timer); resolve(url);
      });
    });
    const headers = { authorization: 'Bearer neutral-observation-token', 'content-type': 'application/json' };
    let index = 0;
    const probe = () => {
      if (index >= 128 || pending.size >= 24) return;
      const current = index++, startedAt = performance.timeOrigin + performance.now();
      const request = (async () => {
        try {
          const response = await fetch(origin + '/healthz', { headers: { ...headers, 'x-neutral-probe': String(current) }, signal: AbortSignal.timeout(5000) });
          await response.body?.cancel();
          samples.push({ index: current, startedAt, elapsedMs: performance.timeOrigin + performance.now() - startedAt, status: response.status, failed: false });
        } catch {
          samples.push({ index: current, startedAt, elapsedMs: performance.timeOrigin + performance.now() - startedAt, failed: true });
        }
      })();
      pending.add(request); void request.finally(() => pending.delete(request));
    };
    probe(); polling = setInterval(probe, 250);
    await new Promise(resolve => setTimeout(resolve, 2000));
    const writeStartedAt = performance.timeOrigin + performance.now();
    const writes = Promise.all(Array.from({ length: 8 }, async (_, i) => {
      const response = await fetch(origin + '/v1/resources/coordination.k8s.io/v1/namespaces/neutral/leases', {
        method: 'POST', headers, signal: AbortSignal.timeout(15000),
        body: JSON.stringify({ apiVersion: 'coordination.k8s.io/v1', kind: 'Lease', metadata: { name: 'neutral-observation-' + i }, spec: { marker: 'x'.repeat(65536) } }) });
      await response.body?.cancel(); if (response.status !== 201) throw Error('AUTHORITY_OBSERVATION_WRITE_FAILED');
    }));
    const dispatchedAt = performance.timeOrigin + performance.now();
    const [value] = await Promise.all([dispatch(), writes]);
    const completedAt = performance.timeOrigin + performance.now();
    await new Promise(resolve => setTimeout(resolve, 2000));
    clearInterval(polling); polling = undefined; await Promise.all(pending);
    child.kill('SIGTERM'); await closed;
    if (!observation || typeof observation !== 'object') throw Error('AUTHORITY_OBSERVATION_MISSING');
    return { value, evidence: { phase: 'authority-write-and-hatchet-dispatch', writeStartedAt, dispatchedAt, completedAt,
      pollingMs: 250, writeCount: 8, bytesPerWrite: 65536, sameAuthorityProcess: true, sameNativeRoot: false,
      operatorArtifacts: 0, forcedStall: false, samples, observation,
      queueMeaning: 'pending writes include serialized-store wait; client RTT minus server span is a transport/queue upper bound, not exact kernel-arrival time' } };
  } finally {
    if (polling) clearInterval(polling);
    await Promise.all(pending);
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await closed;
    for (const identity of [child.pid, child.pid === undefined ? undefined : -child.pid]) {
      // biome-ignore lint/correctness/noUnsafeFinally: the fixture deliberately reports the child-absence check from this block.
      if (identity === undefined) throw Error('AUTHORITY_OBSERVATION_CHILD_IDENTITY_MISSING');
      try { process.kill(identity, 0); }
      // biome-ignore lint/correctness/noUnsafeFinally: the fixture deliberately reports the child-absence check from this block.
      catch (cause) { if (cause instanceof Error && Reflect.get(cause, 'code') === 'ESRCH') continue; throw cause; }
      // biome-ignore lint/correctness/noUnsafeFinally: the fixture deliberately reports the child-absence check from this block.
      throw Error('AUTHORITY_OBSERVATION_CHILD_NOT_ABSENT');
    }
    await rm(root, { recursive: true, force: true });
  }
}
