import { createServer } from 'node:http';
import { isApplicationCapabilityUnavailableError } from '@archimancy/archimancy';
import { afterEach, describe, expect, test } from 'vitest';
import { createRivetApplicationActorRuntime } from '../src/actor-runtime.js';
import { isRetryableRivetEnvoyRegistrationError } from '../src/delivery-loop.js';
import { attachRivetEngine, rivetEngineFailureClass } from '../src/engine-attachment.js';
import {
  acquireRivetHost,
  probeRivetEngineHealth,
  startRivetRegistryWithBackoff,
} from '../src/host.js';

async function allocateClosedPort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP address.');
  const { port } = address;
  await new Promise<void>((resolve, reject) => server.close((error) => (error ? reject(error) : resolve())));
  return port;
}

function errorCode(error: unknown): unknown {
  return error && typeof error === 'object' ? Reflect.get(error, 'code') : undefined;
}

function tcpPort(server: ReturnType<typeof createServer>): number {
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Expected TCP address.');
  return address.port;
}

function stubProcessExit(exits: unknown[]): () => void {
  const realExit = process.exit;
  // typecast: intercepts process.exit in test scope to assert zero fatal exits.
  process.exit = ((code?: number) => { exits.push(code); }) as typeof process.exit;
  return () => { process.exit = realExit; };
}

describe('Rivet envoy health preflight and non-blocking startup retry', () => {
  const cleanups: (() => Promise<void>)[] = [];

  afterEach(async () => {
    for (const cleanup of cleanups.splice(0)) {
      await cleanup().catch(() => undefined);
    }
  });

  test('classifies serverful envoy startup timeout and metadata fetch failures as retryable registration timeouts', () => {
    const startupTimeout = new Error('serverful envoy startup timed out');
    const metadataFailure = new Error('failed to fetch metadata from rivet.internal.svc:6420');
    const serviceUnavailable = Object.assign(new Error('Rivet engine health check returned HTTP 503.'), {
      code: 'service_unavailable',
      group: 'guard',
    });

    expect(isRetryableRivetEnvoyRegistrationError(startupTimeout)).toBe(true);
    expect(isRetryableRivetEnvoyRegistrationError(metadataFailure)).toBe(true);
    expect(isRetryableRivetEnvoyRegistrationError(serviceUnavailable)).toBe(true);
    expect(isRetryableRivetEnvoyRegistrationError(new Error('HTTP 401 unauthorized: invalid token'))).toBe(false);
    expect(isRetryableRivetEnvoyRegistrationError(new Error('pool.not_found'))).toBe(false);

    expect(rivetEngineFailureClass(startupTimeout)).toBe('registration-timeout');
    expect(rivetEngineFailureClass(metadataFailure)).toBe('registration-timeout');
    expect(rivetEngineFailureClass(serviceUnavailable)).toBe('engine-refused');
  });

  test('probeRivetEngineHealth succeeds on 2xx, flags 5xx/429 as retryable, and fails fast on 401/403/404', async () => {
    let bodyCancelled = false;
    await probeRivetEngineHealth(
      { endpoint: 'http://rivet.example.test:6420' },
      {
        fetch: async (input) => {
          expect(String(input)).toBe('http://rivet.example.test:6420/health');
          return new Response(new ReadableStream({ start() {}, cancel() { bodyCancelled = true; } }), {
            status: 200,
          });
        },
      },
    );
    expect(bodyCancelled).toBe(true);

    // Preserves base path prefix (e.g. /rivet -> /rivet/health) and drops trailing slash/query/fragment.
    const probedUrls: string[] = [];
    for (const endpoint of [
      'https://host.example.test/rivet',
      'https://host.example.test/rivet/',
      'https://host.example.test/rivet?foo=bar#frag',
    ]) {
      await probeRivetEngineHealth(
        { endpoint },
        {
          fetch: async (input) => {
            probedUrls.push(String(input));
            return new Response('ok', { status: 200 });
          },
        },
      );
    }
    expect(probedUrls).toEqual([
      'https://host.example.test/rivet/health',
      'https://host.example.test/rivet/health',
      'https://host.example.test/rivet/health',
    ]);

    // Body cancel rejection must never mask the real HTTP status error.
    const maskedCheck = await probeRivetEngineHealth(
      { endpoint: 'http://rivet.example.test:6420' },
      {
        fetch: async () => new Response(new ReadableStream({
          start() {},
          cancel() { return Promise.reject(new Error('cancel boom')); },
        }), { status: 503 }),
      },
    ).then(() => undefined, (cause: unknown) => cause);
    expect(maskedCheck).toBeInstanceOf(Error);
    expect(maskedCheck instanceof Error ? maskedCheck.message : '').toContain('HTTP 503');
    expect(errorCode(maskedCheck)).toBe('service_unavailable');

    for (const status of [503, 502, 504, 429]) {
      const error = await probeRivetEngineHealth(
        { endpoint: 'http://rivet.example.test:6420' },
        { fetch: async () => new Response('down', { status }) },
      ).then(() => undefined, (cause: unknown) => cause);
      expect(error).toBeInstanceOf(Error);
      expect(errorCode(error)).toBe('service_unavailable');
      expect(isRetryableRivetEnvoyRegistrationError(error)).toBe(true);
      expect(rivetEngineFailureClass(error)).toBe('engine-refused');
    }

    for (const status of [401, 403, 404]) {
      const error = await probeRivetEngineHealth(
        { endpoint: 'http://rivet.example.test:6420' },
        { fetch: async () => new Response('denied', { status }) },
      ).then(() => undefined, (cause: unknown) => cause);
      expect(error).toBeInstanceOf(Error);
      expect(isRetryableRivetEnvoyRegistrationError(error)).toBe(false);
    }

    const closedPort = await allocateClosedPort();
    const transportError = await probeRivetEngineHealth({ endpoint: `http://127.0.0.1:${closedPort}` }).then(
      () => undefined,
      (cause: unknown) => cause,
    );
    expect(transportError).toBeInstanceOf(Error);
    expect(rivetEngineFailureClass(transportError)).toBe('transport');
  });

  test('startRivetRegistryWithBackoff retries transient beforeAttempt failures without spawning a registry and fails fast on non-retryable errors', async () => {
    // 1. Transient 503 on attempts 1 and 2 retries cleanly with zero spawned registries until attempt 3 succeeds.
    let created = 0;
    let started = 0;
    let shutdowns = 0;
    let probeAttempts = 0;
    const retryAttempts: number[] = [];

    const recovered = await startRivetRegistryWithBackoff(
      () => {
        created += 1;
        return {
          async startAndWait() { started += 1; },
          async shutdown() { shutdowns += 1; },
        };
      },
      {
        startupJitterMs: 0,
        maxAttempts: 4,
        sleep: async () => undefined,
        onRetry: ({ attempt }) => { retryAttempts.push(attempt); },
        beforeAttempt: async (attempt) => {
          probeAttempts = attempt;
          if (attempt < 3) {
            throw Object.assign(new Error('Rivet engine health check returned HTTP 503.'), {
              code: 'service_unavailable',
              group: 'guard',
            });
          }
        },
      },
    );
    expect(recovered).toBeDefined();
    expect(probeAttempts).toBe(3);
    expect(retryAttempts).toEqual([1, 2]);
    expect(created).toBe(1);
    expect(started).toBe(1);
    expect(shutdowns).toBe(0);

    // 2. Persistent transient 503 exhausts maxAttempts without ever spawning a registry.
    created = 0;
    started = 0;
    shutdowns = 0;
    probeAttempts = 0;
    await expect(
      startRivetRegistryWithBackoff(
        () => {
          created += 1;
          return {
            async startAndWait() { started += 1; },
            async shutdown() { shutdowns += 1; },
          };
        },
        {
          startupJitterMs: 0,
          maxAttempts: 3,
          sleep: async () => undefined,
          beforeAttempt: async (attempt) => {
            probeAttempts = attempt;
            throw Object.assign(new Error('Rivet engine health check returned HTTP 503.'), {
              code: 'service_unavailable',
              group: 'guard',
            });
          },
        },
      ),
    ).rejects.toThrow(/HTTP 503/u);
    expect(probeAttempts).toBe(3);
    expect(created).toBe(0);
    expect(started).toBe(0);
    expect(shutdowns).toBe(0);

    // 3. Non-retryable 401 fails fast on attempt 1 with zero retries and zero registries created.
    created = 0;
    probeAttempts = 0;
    await expect(
      startRivetRegistryWithBackoff(
        () => {
          created += 1;
          return {
            async startAndWait() {},
            async shutdown() {},
          };
        },
        {
          startupJitterMs: 0,
          maxAttempts: 4,
          sleep: async () => undefined,
          beforeAttempt: async (attempt) => {
            probeAttempts = attempt;
            throw new Error('Rivet engine health check returned HTTP 401.');
          },
        },
      ),
    ).rejects.toThrow(/HTTP 401/u);
    expect(probeAttempts).toBe(1);
    expect(created).toBe(0);

    // 4. Attempt 1 fails with envoy startup timeout; attempt 2 skips spawning on 503; attempt 3 recovers cleanly.
    created = 0;
    started = 0;
    shutdowns = 0;
    probeAttempts = 0;
    await startRivetRegistryWithBackoff(
      () => {
        created += 1;
        const call = created;
        return {
          async startAndWait() {
            started += 1;
            if (call === 1) throw new Error('serverful envoy startup timed out');
          },
          async shutdown() { shutdowns += 1; },
        };
      },
      {
        startupJitterMs: 0,
        maxAttempts: 4,
        sleep: async () => undefined,
        beforeAttempt: async (attempt) => {
          probeAttempts = attempt;
          if (attempt === 2) {
            throw Object.assign(new Error('Rivet engine health check returned HTTP 503.'), {
              code: 'service_unavailable',
              group: 'guard',
            });
          }
        },
      },
    );
    expect(probeAttempts).toBe(3);
    expect(created).toBe(2);
    expect(started).toBe(2);
    expect(shutdowns).toBe(1);
  });

  test('acquireRivetHost fails fast without exiting when engine /health returns 503', async () => {
    const healthRequests: string[] = [];
    const engineStub = createServer((req, res) => {
      healthRequests.push(req.url ?? '');
      res.writeHead(503, { 'content-type': 'text/plain' });
      res.end('unavailable');
    });
    await new Promise<void>((resolve) => engineStub.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise<void>((resolve, reject) => engineStub.close((error) => (error ? reject(error) : resolve()))));
    const port = tcpPort(engineStub);

    const exits: unknown[] = [];
    const restoreExit = stubProcessExit(exits);
    cleanups.push(async () => { restoreExit(); });

    const startedAt = Date.now();
    const error = await acquireRivetHost(
      { endpoint: `http://127.0.0.1:${port}`, namespace: 'default', pool: 'actors' },
      'actors',
    ).then(() => undefined, (cause: unknown) => cause);

    expect(Date.now() - startedAt).toBeLessThan(2_000);
    expect(exits).toEqual([]);
    expect(healthRequests).toEqual(['/health']);
    expect(errorCode(error)).toBe('service_unavailable');
    expect(rivetEngineFailureClass(error)).toBe('engine-refused');
  });

  test('HTTP server starts and serves 200 while Rivet is down, degrades Rivet calls with 503, and stops retrying on close', async () => {
    const closedPort = await allocateClosedPort();
    const exits: unknown[] = [];
    const restoreExit = stubProcessExit(exits);
    cleanups.push(async () => { restoreExit(); });

    const retryEvents: { readonly attempt: number; readonly failure: string }[] = [];
    const runtime = await createRivetApplicationActorRuntime({
      endpoint: `http://127.0.0.1:${closedPort}`,
      namespace: 'default',
      pool: 'actors',
      admissionTimeoutMs: 500,
      attachment: { initialDelayMs: 25, maxDelayMs: 50 },
      deliverAlarm: async () => undefined,
    });
    cleanups.push(() => runtime.close());

    const web = createServer(async (req, res) => {
      if (req.url === '/ok') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
      }
      try {
        // typecast: minimal actor alarm request fixture addresses the store by id, member, and key only.
        await runtime.scheduleAlarm({
          definition: { id: 'preflight.counter.v1' },
          member: 'tick',
          key: 'one',
          input: {},
          scheduledAt: new Date(Date.now() + 1_000).toISOString(),
        } as never);
        res.writeHead(200);
        res.end('ok');
      } catch (error) {
        const status = isApplicationCapabilityUnavailableError(error) ? error.status : 500;
        res.writeHead(status, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ retryable: isApplicationCapabilityUnavailableError(error) && error.retryable }));
      }
    });
    await new Promise<void>((resolve) => web.listen(0, '127.0.0.1', resolve));
    cleanups.push(() => new Promise<void>((resolve, reject) => web.close((error) => (error ? reject(error) : resolve()))));
    const port = tcpPort(web);

    const okRes = await fetch(`http://127.0.0.1:${port}/ok`);
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({ ok: true });

    const rivetRes = await fetch(`http://127.0.0.1:${port}/actor`);
    expect(rivetRes.status).toBe(503);
    expect(await rivetRes.json()).toEqual({ retryable: true });

    // Confirm background attachment retried via health preflight with transport failure class and never exited.
    await new Promise((resolve) => setTimeout(resolve, 150));
    const readiness = runtime.readiness();
    expect(readiness.capability).toBe('actors');
    expect(readiness.state).toBe('attaching');
    expect(readiness.attempts).toBeGreaterThanOrEqual(1);
    expect(readiness.lastFailure).toBe('transport');
    expect(exits).toEqual([]);

    await runtime.close();
    const attemptsAfterClose = runtime.readiness().attempts;
    await new Promise((resolve) => setTimeout(resolve, 120));
    expect(runtime.readiness().attempts).toBe(attemptsAfterClose);
    expect(runtime.readiness().state).toBe('closed');

    // Also prove background retry attaches automatically once engine /health recovers.
    let healthy = false;
    let recoveredValue: string | undefined;
    const attachment = attachRivetEngine({
      capability: 'actors',
      initialDelayMs: 15,
      maxDelayMs: 30,
      onRetry: (event) => { retryEvents.push({ attempt: event.attempt, failure: event.failure }); },
      attach: async () => {
        if (!healthy) {
          throw Object.assign(new Error('Rivet engine health check returned HTTP 503.'), {
            code: 'service_unavailable',
            group: 'guard',
          });
        }
        return 'connected';
      },
      release: async () => undefined,
    });
    cleanups.push(() => attachment.close());
    await new Promise((resolve) => setTimeout(resolve, 80));
    expect(attachment.readiness().state).toBe('attaching');
    expect(retryEvents.some((event) => event.failure === 'engine-refused')).toBe(true);
    healthy = true;
    recoveredValue = await attachment.require(1_000);
    expect(recoveredValue).toBe('connected');
    expect(attachment.readiness().state).toBe('ready');
  });
});
