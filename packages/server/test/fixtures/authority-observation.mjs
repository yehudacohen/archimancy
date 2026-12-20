// Fixture-only instrumentation around the maintained authority. No forced stall.
import { Server } from 'node:http';
import { monitorEventLoopDelay, performance } from 'node:perf_hooks';
import { startArchimancyLocalResourceAuthority } from '../../dist/local-resource-authority.js';

if (!process.send || !process.argv[2]) throw Error('AUTHORITY_OBSERVATION_FIXTURE_INPUT_INVALID');
const at = () => performance.timeOrigin + performance.now();
const requests = [], intervals = [], writes = [], serialization = [];
let activeRequests = 0, pendingWrites = 0, maxPendingWrites = 0;
const emit = Server.prototype.emit;
Server.prototype.emit = function (event, ...args) {
  if (event === 'request') {
    const [request, response] = args;
    const startedAt = at(), activeAtStart = ++activeRequests;
    const probe = request.headers['x-neutral-probe'];
    const probeIndex = typeof probe === 'string' && /^\d{1,3}$/u.test(probe) ? Number(probe) : undefined;
    response.once('finish', () => {
      activeRequests--;
      if (requests.length < 256) requests.push({ startedAt, finishedAt: at(), activeAtStart,
        route: request.url === '/healthz' ? 'health' : 'resource', status: response.statusCode,
        ...(probeIndex === undefined ? {} : { probeIndex }) });
    });
  }
  return emit.call(this, event, ...args);
};
const stringify = JSON.stringify;
JSON.stringify = function (...args) {
  const startedAt = at();
  const result = Reflect.apply(stringify, JSON, args);
  if (args[0]?.apiVersion === 'archimancy.localResources/v1alpha1' && serialization.length < 128) {
    serialization.push({ startedAt, durationMs: at() - startedAt, outputBytes: Buffer.byteLength(result) });
  }
  return result;
};
const loop = monitorEventLoopDelay({ resolution: 10 }); loop.enable();
let cpu = process.cpuUsage(), lastTick = at();
const timer = setInterval(() => {
  const now = at(), used = process.cpuUsage(cpu); cpu = process.cpuUsage();
  if (intervals.length < 256) intervals.push({ at: now, tickDelayMs: Math.max(0, now - lastTick - 250),
    loopMaxMs: loop.max / 1e6, loopP99Ms: loop.percentile(99) / 1e6,
    cpuMs: (used.user + used.system) / 1000, activeRequests, pendingWrites });
  lastTick = now; loop.reset();
}, 250);
const authority = await startArchimancyLocalResourceAuthority({ statePath: process.argv[2], token: 'neutral-observation-token' });
const create = authority.store.create.bind(authority.store);
authority.store.create = async (...args) => {
  const startedAt = at(), pendingAtStart = ++pendingWrites; maxPendingWrites = Math.max(maxPendingWrites, pendingWrites);
  try { return await create(...args); }
  finally { pendingWrites--; if (writes.length < 128) writes.push({ startedAt, durationMs: at() - startedAt, pendingAtStart }); }
};
process.send({ kind: 'ready', origin: authority.origin });
let stopping;
const stop = () => stopping ??= (async () => {
  await authority.close(); clearInterval(timer); loop.disable();
  process.send({ kind: 'observation', requests, intervals, writes, serialization, maxPendingWrites }, () => {
    process.disconnect(); process.exitCode = 0;
  });
})();
process.once('SIGTERM', () => void stop()); process.once('SIGINT', () => void stop());
