import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { describe, expect, it } from 'vitest';
import { startApplicationEventLoopHealthProbe } from '@archimancy/archimancy/event-loop-health-probe';

/**
 * Polls `path` from another process while this process's event loop is
 * blocked, so the probe's answers cannot depend on this loop.
 */
function pollFromChild(port: number, path: string, durationMs: number): { readonly started: Promise<void>; readonly done: Promise<readonly { readonly status: number; readonly latencyMs: number; readonly lag?: number }[]> } {
  const script = `
const http = require('node:http');
const results = [];
const until = Date.now() + ${durationMs};
process.stdout.write('started\\n');
function once() {
  if (Date.now() >= until) { process.stdout.write(JSON.stringify(results) + '\\n'); return; }
  const startedAt = Date.now();
  const request = http.get({ host: '127.0.0.1', port: ${port}, path: ${JSON.stringify(path)}, timeout: 5000 }, (response) => {
    let body = '';
    response.on('data', (chunk) => { body += chunk; });
    response.on('end', () => {
      let lag; try { lag = JSON.parse(body).eventLoopLagMs; } catch {}
      results.push({ status: response.statusCode, latencyMs: Date.now() - startedAt, lag });
      setTimeout(once, 100);
    });
  });
  request.on('timeout', () => { request.destroy(); results.push({ status: 0, latencyMs: Date.now() - startedAt }); setTimeout(once, 100); });
  request.on('error', () => { results.push({ status: -1, latencyMs: Date.now() - startedAt }); setTimeout(once, 100); });
}
once();
`;
  const child = spawn(process.execPath, ['-e', script], { stdio: ['ignore', 'pipe', 'inherit'] });
  let output = '';
  let resolveStarted: () => void = () => {};
  const started = new Promise<void>((resolve) => { resolveStarted = resolve; });
  child.stdout.on('data', (chunk: Buffer) => {
    output += chunk.toString();
    if (output.includes('started\n')) resolveStarted();
  });
  const done = new Promise<readonly { readonly status: number; readonly latencyMs: number; readonly lag?: number }[]>((resolve, reject) => {
    child.once('error', reject);
    child.once('exit', () => {
      const line = output.split('\n').find((candidate) => candidate.startsWith('['));
      resolve(line ? JSON.parse(line) : []);
    });
  });
  return { started, done };
}

function blockEventLoop(milliseconds: number): void {
  const until = Date.now() + milliseconds;
  while (Date.now() < until) {
    // Synchronous work, as a handler or a replay that never yields would do.
  }
}

describe('application event-loop health probe', () => {
  it('answers /live within the probe timeout while the process event loop is blocked, and takes the process out of /ready', async () => {
    const probe = startApplicationEventLoopHealthProbe({
      port: 0,
      host: '127.0.0.1',
      ready: () => true,
      heartbeatIntervalMs: 100,
      readyStallMs: 500,
    });
    try {
      const { port } = await probe.listening;
      const live = pollFromChild(port, '/live', 2_500);
      const ready = pollFromChild(port, '/ready', 2_500);
      await Promise.all([live.started, ready.started]);
      blockEventLoop(2_000);
      const [liveResults, readyResults] = await Promise.all([live.done, ready.done]);
      expect(liveResults.length).toBeGreaterThan(5);
      expect(liveResults.every((result) => result.status === 200 && result.latencyMs < 1_000)).toBe(true);
      expect(readyResults.some((result) => result.status === 503 && (result.lag ?? 0) >= 500)).toBe(true);
    } finally {
      await probe.close();
    }
  }, 15_000);

  it('names the application work in flight when it reports a stall', () => {
    // The probe thread writes the report while the loop is blocked, so it is read from a child's standard error.
    const probeSource = fileURLToPath(new URL('../src/event-loop-health-probe.ts', import.meta.url));
    const script = `
const { startApplicationEventLoopHealthProbe, beginApplicationEventLoopWork } = await import(${JSON.stringify(probeSource)});
const probe = startApplicationEventLoopHealthProbe({ port: 0, host: '127.0.0.1', ready: () => true, heartbeatIntervalMs: 100, reportStallMs: 400 });
await probe.listening;
const idle = beginApplicationEventLoopWork('schedule neutral.finished.v1');
idle();
const end = beginApplicationEventLoopWork('workflow neutral.blocking.v1');
const until = Date.now() + 1500;
while (Date.now() < until) {}
end();
await probe.close();
`;
    const directory = mkdtempSync(join(tmpdir(), 'archimancy-stall-attribution-'));
    try {
      writeFileSync(join(directory, 'stall.mjs'), script);
      const result = spawnSync(process.execPath, ['--experimental-strip-types', '--no-warnings', join(directory, 'stall.mjs')], { encoding: 'utf8', timeout: 20_000 });
      expect(result.stderr).not.toMatch(/Error/u);
      expect(result.status).toBe(0);
      assertNamedStall(result.stderr);
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  }, 30_000);

  function assertNamedStall(stderr: string): void {
    const stalls = stderr.split('\n').filter((line) => line.includes('archimancy-event-loop-stalled')).map((line) => JSON.parse(line));
    expect(stalls.length).toBeGreaterThan(0);
    expect(stalls[0].inFlight).toEqual([{ work: 'workflow neutral.blocking.v1', runningMs: expect.any(Number) }]);
    expect(stalls[0].inFlight[0].runningMs).toBeGreaterThanOrEqual(400);
  }

  it('fails /live once the event loop has been blocked longer than liveStallMs', async () => {
    const probe = startApplicationEventLoopHealthProbe({
      port: 0,
      host: '127.0.0.1',
      ready: () => true,
      heartbeatIntervalMs: 100,
      liveStallMs: 700,
    });
    try {
      const { port } = await probe.listening;
      const live = pollFromChild(port, '/live', 1_800);
      await live.started;
      blockEventLoop(1_500);
      const results = await live.done;
      expect(results.some((result) => result.status === 503)).toBe(true);
      expect(results.every((result) => result.latencyMs < 1_000)).toBe(true);
    } finally {
      await probe.close();
    }
  }, 15_000);

  it('control: a probe server on the blocked event loop does not answer /live until the loop is free', async () => {
    const server = createServer((_request, response) => { response.writeHead(200); response.end('{}'); });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    try {
      const address = server.address();
      const port = typeof address === 'object' && address ? address.port : 0;
      const live = pollFromChild(port, '/live', 2_500);
      await live.started;
      blockEventLoop(2_000);
      const results = await live.done;
      expect(results.some((result) => result.latencyMs >= 1_000)).toBe(true);
    } finally {
      await new Promise<void>((resolve) => server.close(() => resolve()));
    }
  }, 15_000);
});
