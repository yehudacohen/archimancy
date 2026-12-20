import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runApplicationStreamProcessorGroup } from '../src/stream-processor-group.js';

describe('stream processor group readiness diagnostics', () => {
  it('reports per-member and top-level waitingOn details on /ready 503 and clears them once ready', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'archimancy-group-ready-'));
    const port = 22_000 + Math.floor(Math.random() * 15_000);
    const previousPort = process.env.ARCHIMANCY_HEALTH_PORT;
    process.env.ARCHIMANCY_HEALTH_PORT = String(port);
    const memberA = join(dir, 'member-a.mjs');
    const memberB = join(dir, 'member-b.mjs');
    const stateFile = join(dir, 'member-a-state.json');
    await writeFile(stateFile, JSON.stringify({
      ready: false,
      role: 'acquiring',
      phase: 'waiting-for-lease',
      waitingOn: { reason: 'processor-lease', processor: 'alpha', stream: 'events.v1', holder: 'dead-pod-1', fence: 1, waitingMs: 4200 },
      processed: 0,
      lastSuccessfulCycleAt: 0,
    }));
    await writeFile(memberA, `
import { readFileSync } from 'node:fs';
import { parentPort } from 'node:worker_threads';
parentPort?.on('message', (message) => {
  if (message?.type === 'status') {
    const body = JSON.parse(readFileSync(${JSON.stringify(stateFile)}, 'utf8'));
    parentPort.postMessage({ type: 'status', id: message.id, ready: body.ready === true, body });
  } else if (message?.type === 'stop') {
    process.exit(0);
  }
});
`);
    await writeFile(memberB, `
import { parentPort } from 'node:worker_threads';
parentPort?.on('message', (message) => {
  if (message?.type === 'status') {
    parentPort.postMessage({
      type: 'status',
      id: message.id,
      ready: true,
      body: { ready: true, role: 'leader', phase: 'idle', processed: 3, lastSuccessfulCycleAt: Date.now() },
    });
  } else if (message?.type === 'stop') {
    process.exit(0);
  }
});
`);

    const groupPromise = runApplicationStreamProcessorGroup({
      group: 'neutral-reactions',
      members: [
        { name: 'alpha', module: pathToFileURL(memberA), environmentPrefix: 'ARCHIMANCY_SCOPE_SAAAAAAAAAAAA__' },
        { name: 'beta', module: pathToFileURL(memberB), environmentPrefix: 'ARCHIMANCY_SCOPE_SBBBBBBBBBBBB__' },
      ],
    });
    try {
      const asRecord = (value: unknown): Readonly<Record<string, unknown>> =>
        value !== null && typeof value === 'object' && !Array.isArray(value)
          ? Object.fromEntries(Object.entries(value))
          : {};
      const fetchReady = async () => {
        for (let attempt = 0; attempt < 40; attempt += 1) {
          try {
            const response = await fetch(`http://127.0.0.1:${port}/ready`);
            return { status: response.status, body: asRecord(await response.json()) };
          } catch {
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
        }
        throw new Error('Timed out waiting for group /ready endpoint');
      };

      let unready = await fetchReady();
      for (let attempt = 0; attempt < 30; attempt += 1) {
        const members = asRecord(unready.body.members);
        const alpha = asRecord(members.alpha);
        const beta = asRecord(members.beta);
        if (alpha.phase === 'waiting-for-lease' && beta.ready === true) break;
        await new Promise((resolve) => setTimeout(resolve, 100));
        unready = await fetchReady();
      }
      expect(unready.status).toBe(503);
      expect(unready.body).toMatchObject({
        ready: false,
        group: 'neutral-reactions',
        waitingOn: [
          {
            member: 'alpha',
            phase: 'waiting-for-lease',
            waitingOn: {
              reason: 'processor-lease',
              processor: 'alpha',
              stream: 'events.v1',
              holder: 'dead-pod-1',
              fence: 1,
            },
          },
        ],
      });

      await writeFile(stateFile, JSON.stringify({
        ready: true,
        role: 'leader',
        phase: 'idle',
        lease: { owner: 'pod-replacement-2', fence: 2, expiresAt: new Date(Date.now() + 30_000).toISOString() },
        processed: 2,
        lastSuccessfulCycleAt: Date.now(),
      }));
      const readyResponse = await fetchReady();
      expect(readyResponse.status).toBe(200);
      expect(readyResponse.body.ready).toBe(true);
      expect(readyResponse.body).not.toHaveProperty('waitingOn');

      // When one member enters degraded handler-retry while sibling stays healthy,
      // the group remains HTTP 200 (ready: true, degraded: true) with structured per-member detail.
      await writeFile(stateFile, JSON.stringify({
        ready: true,
        degraded: true,
        role: 'leader',
        phase: 'retrying',
        waitingOn: {
          reason: 'handler-retry',
          processor: 'alpha',
          stream: 'events.v1',
          eventId: 'evt-slow-1',
          attempt: 8,
          maxAttempts: 12,
          detail: 'Step timed out after 30000ms',
          waitingMs: 120_000,
        },
        processed: 2,
        lastSuccessfulCycleAt: Date.now() - 120_000,
      }));
      const degradedResponse = await fetchReady();
      expect(degradedResponse.status).toBe(200);
      expect(degradedResponse.body).toMatchObject({
        ready: true,
        degraded: true,
        group: 'neutral-reactions',
        degradedMembers: [
          {
            member: 'alpha',
            phase: 'retrying',
            waitingOn: {
              reason: 'handler-retry',
              eventId: 'evt-slow-1',
              attempt: 8,
              maxAttempts: 12,
            },
          },
        ],
      });
      expect(degradedResponse.body).not.toHaveProperty('waitingOn');

      // If that member exhausts retries and pauses (ready: false), the group fails closed with HTTP 503.
      await writeFile(stateFile, JSON.stringify({
        ready: false,
        role: 'leader',
        phase: 'backoff',
        waitingOn: {
          reason: 'processor-paused',
          processor: 'alpha',
          stream: 'events.v1',
          detail: 'Stream processor alpha paused at event evt-slow-1',
        },
        lastError: 'Stream processor alpha paused at event evt-slow-1',
        processed: 2,
        lastSuccessfulCycleAt: Date.now() - 180_000,
      }));
      const pausedResponse = await fetchReady();
      expect(pausedResponse.status).toBe(503);
      expect(pausedResponse.body).toMatchObject({
        ready: false,
        waitingOn: [{ member: 'alpha', phase: 'backoff', waitingOn: { reason: 'processor-paused' } }],
      });
    } finally {
      process.emit('SIGTERM', 'SIGTERM');
      await groupPromise;
      if (previousPort === undefined) delete process.env.ARCHIMANCY_HEALTH_PORT;
      else process.env.ARCHIMANCY_HEALTH_PORT = previousPort;
      await rm(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
