import { Worker } from '@hatchet-dev/typescript-sdk/v1/client/worker/worker.js';
import type { HatchetClient } from '@hatchet-dev/typescript-sdk/v1/index.js';

export type HatchetWorkerRegistrationCheck = 'registration-unobserved' | 'provider-unavailable' | 'worker-absent' | 'worker-inactive' | 'heartbeat-unobserved' | 'actions-missing';
export interface HatchetWorkerRegistrationRequirements {
  readonly workerName: string;
  readonly worker: Worker;
  /** Emitted standalone workflow/task names; no provider IDs are guessed. */
  readonly ordinary: readonly string[];
  readonly durable: readonly string[];
  readonly startedAt: number;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly observe?: (value: Readonly<{ check: HatchetWorkerRegistrationCheck | 'confirmed'; required: number; confirmed: number; elapsedMs: number }>) => void;
}
const own = (value: unknown, key: string): unknown => value && typeof value === 'object' && !Array.isArray(value)
  ? Object.getOwnPropertyDescriptor(value, key)?.value : undefined;
const validName = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 512 && !/[\r\n\0]/u.test(value);
const namespaced = (name: string, namespace: string) => namespace && !name.startsWith(namespace) ? `${namespace}${name}` : name;
const uuid = (value: unknown): value is string => typeof value === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/iu.test(value);

/** Positive read of selected worker registration. Uses public REST worker
 * fields bound to the installed SDK's unified worker handle. */
export async function waitForHatchetWorkerRegistration(client: HatchetClient,
  input: HatchetWorkerRegistrationRequirements): Promise<void> {
  const workerName = input.workerName, ordinary = [...input.ordinary], durable = [...input.durable];
  const startedAt = input.startedAt, timeoutMs = input.timeoutMs ?? 20_000, signal = input.signal;
  const namespace = client.config.namespace ?? '';
  if (!(input.worker instanceof Worker) || input.worker._v1 !== client || input.worker.name !== workerName
    || !validName(workerName) || (namespace !== '' && !validName(namespace))
    || ![...ordinary, ...durable].every(validName) || !ordinary.length && !durable.length
    || !Number.isFinite(startedAt) || !Number.isSafeInteger(timeoutMs) || timeoutMs <= 0 || timeoutMs > 120_000) {
    throw new Error('LOCAL_WORKFLOW_WORKER_REGISTRATION_CONFIGURATION_INVALID');
  }
  const base = namespaced(workerName, namespace);
  // All emitted declarations here are SDK standalone tasks: workflow and task
  // names are the same. The pinned SDK namespaces only the workflow component.
  const action = (name: string) => `${namespaced(name, namespace).toLowerCase()}:${name.toLowerCase()}`;
  const required = [...ordinary, ...durable].map(name => ({ action: action(name), names: [base] }));
  const began = performance.now(), deadline = began + timeoutMs;
  let lastReported = '';
  const report = (check: HatchetWorkerRegistrationCheck | 'confirmed', confirmed: number) => {
    const key = `${check}:${confirmed}`; if (key === lastReported) return; lastReported = key;
    try { input.observe?.(Object.freeze({ check, required: required.length, confirmed, elapsedMs: Math.max(0, Math.floor(performance.now() - began)) })); } catch { /* Reporting never grants or changes readiness. */ }
  };
  let check: HatchetWorkerRegistrationCheck = 'registration-unobserved', confirmed = 0;
  // Version-bound read of SDK 1.24.3's real register response fields. Unknown
  // layouts yield no proof. No method is patched and no worker is registered here.
  const registeredIds = () => {
    const workerId = own(own(input.worker, '_internal'), 'workerId');
    return uuid(workerId) ? new Set([workerId]) : new Set<string>();
  };
  while (performance.now() < deadline) {
    if (signal?.aborted) throw new Error('LOCAL_WORKFLOW_WORKER_REGISTRATION_ABORTED');
    const remaining = Math.max(1, Math.floor(deadline - performance.now()));
    const requestSignal = AbortSignal.timeout(Math.min(5000, remaining));
    const combined = signal ? AbortSignal.any([signal, requestSignal]) : requestSignal;
    try {
      const params = { signal: combined, timeout: Math.min(5000, remaining), maxContentLength: 512 * 1024, maxRedirects: 0 };
      const ids = registeredIds();
      if (!ids.size) { check = 'registration-unobserved'; confirmed = 0; report(check, confirmed);
        await new Promise(resolve => setTimeout(resolve, Math.min(100, Math.max(0, deadline - performance.now())))); continue; }
      const response = await client.api.workerList(client.tenantId, params);
      const rows = own(response.data, 'rows');
      if (!Array.isArray(rows) || rows.length > 1024) throw new Error('Invalid worker list');
      const candidates = rows.filter(value => {
        const name = own(value, 'name'), id = own(own(value, 'metadata'), 'id');
        return uuid(id) && ids.has(id) && name === base;
      });
      // Detail is fetched only for the exact named group, never a full tenant scan.
      const workers: unknown[] = [];
      for (const value of candidates.slice(0, 8)) {
        const id = own(own(value, 'metadata'), 'id');
        if (!uuid(id)) continue;
        const detail = await client.api.workerGet(id, params);
        if (own(own(detail.data, 'metadata'), 'id') !== id || own(detail.data, 'name') !== own(value, 'name')) continue;
        workers.push(detail.data);
      }
      check = workers.length ? 'worker-inactive' : 'worker-absent'; confirmed = 0;
      for (const expected of required) {
        let accepted = false;
        for (const worker of workers) {
          const observedName = own(worker, 'name');
          if (typeof observedName !== 'string' || !expected.names.includes(observedName)) continue;
          if (own(worker, 'status') !== 'ACTIVE') { check = 'worker-inactive'; continue; }
          const heartbeat = own(worker, 'lastHeartbeatAt');
          const heartbeatAt = typeof heartbeat === 'string' ? Date.parse(heartbeat) : NaN;
          const now = Date.now();
          if (!Number.isFinite(heartbeatAt) || heartbeatAt < startedAt || heartbeatAt > now || now - heartbeatAt > 20_000) { check = 'heartbeat-unobserved'; continue; }
          const actions = own(worker, 'actions');
          if (!Array.isArray(actions) || !actions.includes(expected.action)) { check = 'actions-missing'; continue; }
          accepted = true; break;
        }
        if (accepted) confirmed++;
      }
      if (confirmed === required.length) { report('confirmed', confirmed); return; }
    } catch {
      check = 'provider-unavailable'; confirmed = 0;
    }
    report(check, confirmed);
    if (signal?.aborted) throw new Error('LOCAL_WORKFLOW_WORKER_REGISTRATION_ABORTED');
    const wait = Math.min(500, Math.max(0, deadline - performance.now()));
    if (wait > 0) await new Promise<void>((resolve, reject) => {
      const done = () => { signal?.removeEventListener('abort', abort); resolve(); };
      const timer = setTimeout(done, wait);
      const abort = () => { clearTimeout(timer); signal?.removeEventListener('abort', abort); reject(new Error('LOCAL_WORKFLOW_WORKER_REGISTRATION_ABORTED')); };
      signal?.addEventListener('abort', abort, { once: true });
    });
  }
  throw new Error(`LOCAL_WORKFLOW_WORKER_REGISTRATION_TIMEOUT check=${check} required=${required.length} confirmed=${confirmed}`);
}
