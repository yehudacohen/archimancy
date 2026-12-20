import { Worker } from 'node:worker_threads';

/** Options for {@link startApplicationEventLoopHealthProbe}. */
export interface ApplicationEventLoopHealthProbeOptions {
  readonly port: number;
  /** Interface to bind. Defaults to `0.0.0.0`. */
  readonly host?: string;
  /** Read on the process's own event loop at every heartbeat; `/ready` answers 200 only while it is true. */
  readonly ready: () => boolean;
  /** How often the process's event loop records a heartbeat. Defaults to 1 000 ms. */
  readonly heartbeatIntervalMs?: number;
  /** `/ready` answers 503 once the last heartbeat is older than this. Defaults to 5 000 ms. */
  readonly readyStallMs?: number;
  /**
   * `/live` answers 503 only once the last heartbeat is older than this, so a
   * process whose event loop is busy for a while is taken out of service but
   * not restarted. Defaults to 300 000 ms.
   */
  readonly liveStallMs?: number;
  /** A stall at least this long is reported on standard error while it lasts and when it ends. Defaults to 10 000 ms. */
  readonly reportStallMs?: number;
  readonly livePath?: string;
  readonly readyPath?: string;
}

/** A running probe server; its HTTP server lives on its own thread. */
export interface ApplicationEventLoopHealthProbe {
  /** Settles once the probe server listens, with the bound port, or rejects with the listen error. */
  readonly listening: Promise<{ readonly port: number }>;
  /** Stops the heartbeat and the probe thread. */
  close(): Promise<void>;
}

const heartbeatSlot = 0;
const readySlot = 1;

// In-flight application work, shared with the probe thread so a stall report
// can name the handlers that were running when the loop stopped. Each slot is
// a start time (0 free, -1 being written) and a UTF-8 label.
const workSlotCount = 32;
const workLabelBytes = 160;
const workSlotBytes = BigInt64Array.BYTES_PER_ELEMENT + Int32Array.BYTES_PER_ELEMENT + workLabelBytes;
const workShared = new SharedArrayBuffer(workSlotCount * workSlotBytes);
const workStarts = new BigInt64Array(workShared, 0, workSlotCount);
const workLengths = new Int32Array(workShared, workSlotCount * BigInt64Array.BYTES_PER_ELEMENT, workSlotCount);
const workLabels = new Uint8Array(workShared, workSlotCount * (BigInt64Array.BYTES_PER_ELEMENT + Int32Array.BYTES_PER_ELEMENT));
const labelEncoder = new TextEncoder();

/**
 * Records that application work named `label` (a workflow, actor turn or
 * schedule handler) is running on this process's event loop, until the
 * returned function is called. A stall report from
 * {@link startApplicationEventLoopHealthProbe} lists the work in flight, oldest
 * first, so a handler that blocks the loop is named even though the loop
 * itself cannot log. At most 32 concurrent entries are kept; beyond that the
 * work runs unrecorded.
 */
export function beginApplicationEventLoopWork(label: string): () => void {
  for (let slot = 0; slot < workSlotCount; slot += 1) {
    if (Atomics.compareExchange(workStarts, slot, 0n, -1n) !== 0n) continue;
    const encoded = labelEncoder.encode(label).subarray(0, workLabelBytes);
    workLabels.set(encoded, slot * workLabelBytes);
    Atomics.store(workLengths, slot, encoded.length);
    Atomics.store(workStarts, slot, BigInt(Date.now()));
    let ended = false;
    return () => {
      if (ended) return;
      ended = true;
      Atomics.store(workStarts, slot, 0n);
    };
  }
  return () => undefined;
}

/** Runs `work` recorded as in-flight application work named `label`; see {@link beginApplicationEventLoopWork}. */
export async function runApplicationEventLoopWork<T>(label: string, work: () => Promise<T>): Promise<T> {
  const end = beginApplicationEventLoopWork(label);
  try {
    return await work();
  } finally {
    end();
  }
}

/**
 * Answers Kubernetes probes from a dedicated thread, so a process whose
 * JavaScript event loop is blocked (synchronous work in a handler, a long
 * replay, garbage collection near the heap ceiling) still answers `/live`
 * within the probe timeout. The process's own loop records a heartbeat; the
 * probe thread reports the heartbeat's age. `/ready` fails as soon as the loop
 * stops beating, while `/live` fails only after `liveStallMs`, so a busy
 * process drains instead of being killed and restarted into the same work.
 * Stalls are written straight to file descriptor 2 by the probe thread, which
 * does not need the blocked loop to flush them.
 */
export function startApplicationEventLoopHealthProbe(options: ApplicationEventLoopHealthProbeOptions): ApplicationEventLoopHealthProbe {
  if (!Number.isInteger(options.port) || options.port < 0 || options.port > 65_535) {
    throw new Error('Application health probe port must be an integer TCP port from 0 to 65535.');
  }
  const heartbeatIntervalMs = positiveMs(options.heartbeatIntervalMs, 1_000, 'heartbeatIntervalMs');
  const readyStallMs = positiveMs(options.readyStallMs, 5_000, 'readyStallMs');
  const liveStallMs = positiveMs(options.liveStallMs, 300_000, 'liveStallMs');
  const reportStallMs = positiveMs(options.reportStallMs, 10_000, 'reportStallMs');
  const shared = new SharedArrayBuffer(2 * BigInt64Array.BYTES_PER_ELEMENT);
  const slots = new BigInt64Array(shared);
  const beat = () => {
    let ready = false;
    try {
      ready = options.ready() === true;
    } catch {
      ready = false;
    }
    Atomics.store(slots, readySlot, ready ? 1n : 0n);
    Atomics.store(slots, heartbeatSlot, BigInt(Date.now()));
  };
  beat();
  const heartbeat = setInterval(beat, heartbeatIntervalMs);
  heartbeat.unref?.();
  const worker = new Worker(probeThreadSource, {
    eval: true,
    workerData: {
      shared,
      workShared,
      port: options.port,
      host: options.host ?? '0.0.0.0',
      livePath: options.livePath ?? '/live',
      readyPath: options.readyPath ?? '/ready',
      readyStallMs,
      liveStallMs,
      reportStallMs,
    },
  });
  worker.unref();
  const listening = new Promise<{ readonly port: number }>((resolve, reject) => {
    worker.once('error', reject);
    worker.on('message', (message: unknown) => {
      if (!message || typeof message !== 'object') return;
      const type = Reflect.get(message, 'type');
      if (type === 'listening') resolve({ port: Number(Reflect.get(message, 'port')) });
      if (type === 'error') {
        reject(Object.assign(new Error(String(Reflect.get(message, 'message'))), { code: Reflect.get(message, 'code') }));
      }
    });
    worker.once('exit', (code) => reject(new Error(`Application health probe thread exited with code ${code} before listening.`)));
  });
  let closed: Promise<void> | undefined;
  return {
    listening,
    close() {
      closed ??= (async () => {
        clearInterval(heartbeat);
        await worker.terminate();
      })();
      return closed;
    },
  };
}

function positiveMs(value: number | undefined, fallback: number, label: string): number {
  const resolved = value ?? fallback;
  if (!Number.isSafeInteger(resolved) || resolved < 1) {
    throw new Error(`Application health probe ${label} must be a positive integer number of milliseconds.`);
  }
  return resolved;
}

// Runs on the probe thread as CommonJS. It reads only the shared heartbeat,
// never state owned by the process's own event loop.
const probeThreadSource = `
const { createServer } = require('node:http');
const { writeSync } = require('node:fs');
const { parentPort, workerData } = require('node:worker_threads');
const { shared, workShared, port, host, livePath, readyPath, readyStallMs, liveStallMs, reportStallMs } = workerData;
const slots = new BigInt64Array(shared);
const workStarts = new BigInt64Array(workShared, 0, ${workSlotCount});
const workLengths = new Int32Array(workShared, ${workSlotCount} * 8, ${workSlotCount});
const workLabels = new Uint8Array(workShared, ${workSlotCount} * 12);
const labelDecoder = new TextDecoder();
const inFlight = (now) => {
  const work = [];
  for (let slot = 0; slot < ${workSlotCount}; slot += 1) {
    const startedAt = Number(Atomics.load(workStarts, slot));
    if (startedAt <= 0) continue;
    const length = Math.min(Atomics.load(workLengths, slot), ${workLabelBytes});
    const label = labelDecoder.decode(workLabels.slice(slot * ${workLabelBytes}, slot * ${workLabelBytes} + length));
    work.push({ work: label, runningMs: Math.max(0, now - startedAt) });
  }
  return work.sort((left, right) => right.runningMs - left.runningMs).slice(0, 8);
};
const lagMs = () => Math.max(0, Date.now() - Number(Atomics.load(slots, ${heartbeatSlot})));
const report = (record) => { try { writeSync(2, JSON.stringify(record) + '\\n'); } catch {} };
const server = createServer((request, response) => {
  const path = (request.url || '').split('?')[0];
  if (path !== livePath && path !== readyPath) { response.writeHead(404); response.end(); return; }
  const eventLoopLagMs = lagMs();
  const ready = Atomics.load(slots, ${readySlot}) === 1n && eventLoopLagMs < readyStallMs;
  const ok = path === livePath ? eventLoopLagMs < liveStallMs : ready;
  response.writeHead(ok ? 200 : 503, { 'content-type': 'application/json' });
  response.end(JSON.stringify({ ready, eventLoopLagMs }));
});
server.on('error', (error) => parentPort.postMessage({ type: 'error', message: error.message, code: error.code }));
server.listen(port, host, () => parentPort.postMessage({ type: 'listening', port: server.address().port }));
let stalledSince;
let reportedAt = 0;
setInterval(() => {
  const lag = lagMs();
  const now = Date.now();
  if (lag >= reportStallMs) {
    stalledSince ??= now - lag;
    if (now - reportedAt >= reportStallMs) {
      reportedAt = now;
      report({ event: 'archimancy-event-loop-stalled', stalledMs: lag, liveStallMs, inFlight: inFlight(now) });
    }
  } else if (stalledSince !== undefined) {
    report({ event: 'archimancy-event-loop-recovered', stalledMs: now - stalledSince - lag });
    stalledSince = undefined;
    reportedAt = 0;
  }
}, 1000);
`;
