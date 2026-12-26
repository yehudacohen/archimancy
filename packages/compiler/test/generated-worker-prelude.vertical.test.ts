import { EventEmitter } from 'node:events';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import {
  generatedAwaitHttpServerListenSource,
  generatedBufferedWebRequestServerSource,
  generatedCloseServerSource,
  generatedHealthProbeBranchSource,
  generatedHealthProbeServerSource,
  generatedHttpKeepAliveTimeoutMs,
  generatedHttpServerTimeoutsSource,
  generatedListenHttpServerSource,
  generatedMainModuleEnteredSource,
  generatedShutdownSource,
  generatedSignalHandlersSource,
  generatedWriteWebResponseSource,
} from '../src/generated-worker-prelude.js';

describe('generated worker lifecycle prelude helpers', () => {
  it('serves live-and-ready and ready-only probe contracts accurately', () => {
    let handler: ((request: { url: string }, response: unknown) => void) | undefined;
    const createServer = (cb: typeof handler) => {
      handler = cb;
      return {};
    };
    const state = { ready: false, stopping: false };
    runInNewContext(
      `${generatedHealthProbeServerSource({
        mode: 'live-and-ready',
        readyExpression: 'state.ready && !state.stopping',
        bodyExpression: '{ ready: state.ready, stopping: state.stopping }',
      })}`,
      { createServer, state },
    );
    const probe = (url: string) => {
      let status = 0;
      let body = '';
      handler?.({ url }, {
        writeHead(code: number) { status = code; return this; },
        end(text = '') { body = text; },
      });
      return { status, body };
    };
    expect(probe('/live')).toEqual({ status: 200, body: JSON.stringify({ ready: false, stopping: false }) });
    expect(probe('/ready')).toEqual({ status: 503, body: JSON.stringify({ ready: false, stopping: false }) });
    expect(probe('/unknown')).toEqual({ status: 404, body: '' });
    state.ready = true;
    expect(probe('/ready').status).toBe(200);
    state.stopping = true;
    expect(probe('/ready').status).toBe(503);
    expect(probe('/live').status).toBe(200);

    let readyOnlyHandler: ((request: { url: string }, response: unknown) => void) | undefined;
    runInNewContext(
      `${generatedHealthProbeServerSource({
        serverVar: 'nativeHealth',
        mode: 'ready-only',
        readyExpression: 'state.ready',
        bodyExpression: '{ ready: state.ready }',
      })}`,
      { createServer: (cb: typeof readyOnlyHandler) => { readyOnlyHandler = cb; return {}; }, state },
    );
    const readyOnlyProbe = (url: string) => {
      let status = 0;
      let body = '';
      readyOnlyHandler?.({ url }, {
        writeHead(code: number) { status = code; return this; },
        end(text = '') { body = text; },
      });
      return { status, body };
    };
    expect(readyOnlyProbe('/live').status).toBe(404);
    expect(readyOnlyProbe('/ready')).toEqual({ status: 200, body: JSON.stringify({ ready: true }) });
  });

  it('handles inline /healthz + /readyz branches with distinct liveness expressions', () => {
    const evaluateBranch = (liveExpression: string, stopping: boolean, ready: boolean, path: string) => {
      let status = 0;
      let body = '';
      const code = `(function () {\n${generatedHealthProbeBranchSource({
        requestVar: 'req',
        responseVar: 'res',
        pathExpression: 'path',
        livePath: '/healthz',
        readyPath: '/readyz',
        methodFilter: 'GET',
        liveExpression,
        readyExpression: '!stopping && ready',
        bodyExpression: '{ ready, stopping }',
      })}\nreturn 'fallthrough';\n})()`;
      const result = runInNewContext(code, {
        req: { method: 'GET' },
        res: { writeHead(code: number) { status = code; }, end(text: string) { body = text; } },
        path,
        stopping,
        ready,
      });
      return { status, body, result };
    };
    expect(evaluateBranch('true', true, false, '/healthz').status).toBe(200);
    expect(evaluateBranch('!stopping', true, false, '/healthz').status).toBe(503);
    expect(evaluateBranch('!stopping', false, true, '/readyz').status).toBe(200);
    expect(evaluateBranch('!stopping', false, true, '/api').result).toBe('fallthrough');
  });

  it('validates TCP listen ports, configures keep-alive timeouts, and emits startup phases before listen completes', async () => {
    const phases: string[] = [];
    const server = Object.assign(new EventEmitter(), {
      keepAliveTimeout: 5_000,
      headersTimeout: 60_000,
      listen: vi.fn(() => { server.emit('listening'); }),
    });
    const runListen = (portText: string, env: Record<string, string | undefined> = {}) => runInNewContext(
      `${generatedMainModuleEnteredSource}\n${generatedListenHttpServerSource({
        portExpression: `Number(${JSON.stringify(portText)})`,
        validatedPort: { variableName: 'listenPort', errorMessage: 'INVALID_PORT' },
      })}`,
      {
        Symbol,
        process: { env },
        globalThis: { [Symbol.for('archimancy.internal.startup-phase/v1')]: (phase: string) => phases.push(phase) },
        server,
      },
    );
    expect(() => runListen('0')).toThrow('INVALID_PORT');
    expect(() => runListen('70000')).toThrow('INVALID_PORT');
    phases.length = 0;
    runListen('8080');
    expect(phases).toEqual(['main-module-entered', 'listener-bound']);
    expect(server.listen).toHaveBeenCalledWith(8080, '0.0.0.0');
    expect(server.keepAliveTimeout).toBe(generatedHttpKeepAliveTimeoutMs);
    expect(server.headersTimeout).toBe(generatedHttpKeepAliveTimeoutMs + 1_000);

    runListen('8080', { ARCHIMANCY_HTTP_KEEP_ALIVE_TIMEOUT_MS: '120000' });
    expect(server.keepAliveTimeout).toBe(120_000);
    expect(server.headersTimeout).toBe(121_000);

    runListen('8080', { ARCHIMANCY_HTTP_KEEP_ALIVE_TIMEOUT_MS: '0' });
    expect(server.keepAliveTimeout).toBe(generatedHttpKeepAliveTimeoutMs);
    expect(server.headersTimeout).toBe(generatedHttpKeepAliveTimeoutMs + 1_000);

    runListen('8080', { ARCHIMANCY_HTTP_KEEP_ALIVE_TIMEOUT_MS: '65000ms' });
    expect(server.keepAliveTimeout).toBe(generatedHttpKeepAliveTimeoutMs);
    expect(server.headersTimeout).toBe(generatedHttpKeepAliveTimeoutMs + 1_000);

    const asyncPhases: string[] = [];
    const asyncServer = Object.assign(new EventEmitter(), {
      keepAliveTimeout: 5_000,
      headersTimeout: 60_000,
      listen: vi.fn((_port: number, _host: string, cb: () => void) => {
        asyncServer.emit('listening');
        cb();
      }),
    });
    await runInNewContext(
      generatedAwaitHttpServerListenSource({
        serverVar: 'health',
        portExpression: '9090',
        cleanupErrorListener: true,
      }),
      {
        Symbol,
        process: { env: {} },
        globalThis: { [Symbol.for('archimancy.internal.startup-phase/v1')]: (phase: string) => asyncPhases.push(phase) },
        health: asyncServer,
      },
    );
    expect(asyncPhases).toEqual(['listener-bound']);
    expect(asyncServer.listen).toHaveBeenCalledWith(9090, '127.0.0.1', expect.any(Function));
    expect(asyncServer.keepAliveTimeout).toBe(generatedHttpKeepAliveTimeoutMs);
    expect(asyncServer.headersTimeout).toBeGreaterThan(asyncServer.keepAliveTimeout);

    const customTarget = { keepAliveTimeout: 5_000, headersTimeout: 60_000 };
    runInNewContext(generatedHttpServerTimeoutsSource('target'), { process: { env: { ARCHIMANCY_HTTP_KEEP_ALIVE_TIMEOUT_MS: '10000' } }, target: customTarget });
    expect(customTarget.keepAliveTimeout).toBe(10_000);
    expect(customTarget.headersTimeout).toBe(generatedHttpKeepAliveTimeoutMs + 1_000);
  });

  it('bridges buffered Web requests, streaming responses, graceful close and signal handlers', async () => {
    let requestHandler: ((incoming: EventEmitter & { method: string; url: string; headers: Record<string, string>; destroy: ReturnType<typeof vi.fn> }, outgoing: Record<string, unknown>) => Promise<void>) | undefined;
    const handler = vi.fn(async (request: Request) => new Response(JSON.stringify({ received: await request.text() }), {
      status: 201,
      headers: { 'content-type': 'application/json' },
    }));
    runInNewContext(
      generatedBufferedWebRequestServerSource({
        origin: 'http://unit-worker',
        maximumBodyBytes: 16,
        handlerExpression: 'handler',
        errorResponse: { logLabel: 'unit failed', errorCode: 'unit_failed' },
      }),
      {
        createServer: (cb: typeof requestHandler) => { requestHandler = cb; return {}; },
        handler,
        Request,
        Buffer,
        console: { error: () => {} },
      },
    );
    const incoming = Object.assign(new EventEmitter(), {
      method: 'POST',
      url: '/v1/item',
      headers: { 'content-type': 'text/plain' },
      destroy: vi.fn(),
    });
    const headers = new Map<string, string>();
    let ended: Buffer | string | undefined;
    const outgoing = {
      statusCode: 0,
      headersSent: false,
      setHeader(k: string, v: string) { headers.set(k, v); },
      writeHead(code: number) { this.statusCode = code; this.headersSent = true; },
      end(chunk: Buffer | string) { ended = chunk; },
    };
    const pending = requestHandler?.(incoming, outgoing);
    incoming.emit('data', Buffer.from('hello'));
    incoming.emit('end');
    await pending;
    expect(outgoing.statusCode).toBe(201);
    expect(JSON.parse(String(ended))).toEqual({ received: 'hello' });

    // Oversized body triggers error fallback 500 and destroys incoming stream.
    const oversized = Object.assign(new EventEmitter(), {
      method: 'POST',
      url: '/v1/item',
      headers: {},
      destroy: vi.fn(),
    });
    const oversizedOut = {
      statusCode: 0,
      headersSent: false,
      setHeader() {},
      writeHead(code: number) { this.statusCode = code; this.headersSent = true; },
      end(chunk: string) { ended = chunk; },
    };
    const pendingOversized = requestHandler?.(oversized, oversizedOut);
    oversized.emit('data', Buffer.alloc(32, 65));
    await pendingOversized;
    expect(oversized.destroy).toHaveBeenCalledOnce();
    expect(oversizedOut.statusCode).toBe(500);
    expect(JSON.parse(String(ended))).toEqual({ ok: false, error: 'unit_failed' });

    // Streaming backpressure response writer respects drain event.
    const streamOut = Object.assign(new EventEmitter(), {
      writeHead: vi.fn(),
      write: vi.fn(() => {
        queueMicrotask(() => streamOut.emit('drain'));
        return false;
      }),
      end: vi.fn(),
    });
    await runInNewContext(
      `${generatedWriteWebResponseSource({ functionName: 'writeWeb' })}\nwriteWeb(streamOut, response)`,
      { Buffer, streamOut, response: new Response('chunked', { status: 200 }) },
    );
    expect(streamOut.writeHead).toHaveBeenCalledWith(200, expect.any(Object));
    expect(streamOut.write).toHaveBeenCalledOnce();
    expect(streamOut.end).toHaveBeenCalledOnce();

    // Signal handlers and ignoreNotRunning close work cleanly.
    const signals = new Map<string, () => void>();
    const drained: string[] = [];
    runInNewContext(
      generatedSignalHandlersSource('onStop', { passSignal: true }),
      {
        process: { once: (name: string, cb: () => void) => { signals.set(name, cb); } },
        onStop: (signal: string) => drained.push(signal),
      },
    );
    signals.get('SIGTERM')?.();
    signals.get('SIGINT')?.();
    expect(drained).toEqual(['SIGTERM', 'SIGINT']);

    const closeAllConnections = vi.fn();
    await runInNewContext(
      `(async () => { ${generatedCloseServerSource('server', { ignoreNotRunning: true, closeAllConnectionsImmediately: true })} })()`,
      {
        server: {
          close: (cb: (err?: NodeJS.ErrnoException) => void) => cb(Object.assign(new Error('not running'), { code: 'ERR_SERVER_NOT_RUNNING' })),
          closeAllConnections,
        },
      },
    );
    expect(closeAllConnections).toHaveBeenCalledOnce();

    // Shutdown helper guards idempotency and marks ready = false.
    let stopCount = 0;
    const shutdownContext = {
      stopping: false,
      ready: true,
      onClose: () => { stopCount += 1; },
      process: { once: () => {} },
    };
    await runInNewContext(
      `${generatedShutdownSource('onClose();')}\n(async () => { await shutdown(); await shutdown(); })()`,
      shutdownContext,
    );
    expect(stopCount).toBe(1);
    expect(shutdownContext.stopping).toBe(true);
    expect(shutdownContext.ready).toBe(false);
  });
});
