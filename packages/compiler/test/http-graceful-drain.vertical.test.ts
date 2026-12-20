// typecast-file-boundary: Actual emitted JavaScript controls are evaluated with inert transports; their returned signals and lifecycle members are checked by these regressions.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { emitGeneratedApplicationHttpServers } from '../src/application-http/index.js';
import { discoverApplicationGraphWithExports } from '../src/pipeline/index.js';

describe('generated typed HTTP graceful retirement', () => {
  let directory: string;
  let source: ts.SourceFile;
  beforeAll(async () => {
    const entrypoint = new URL('./fixtures/native-local-http-workflow.ts', import.meta.url).pathname;
    const discovered = await discoverApplicationGraphWithExports(entrypoint, 'composition', { profile: 'local' });
    if (!discovered.ok) throw new Error(discovered.error.message);
    directory = await mkdtemp(join(tmpdir(), 'archimancy-http-graceful-controls-'));
    const artifacts = await emitGeneratedApplicationHttpServers({ graph: discovered.value.graph,
      entrypoint, outDir: directory, executionTarget: 'local' });
    expect(artifacts).toHaveLength(1);
    const artifact = artifacts[0];
    if (!artifact) throw new Error('Expected genuine emitted HTTP artifact.');
    source = ts.createSourceFile('http.generated.ts', await readFile(
      join(directory, artifact.name, 'http.generated.ts'), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  }, 60_000);
  afterAll(async () => { if (directory) await rm(directory, { recursive: true, force: true }); });
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  function emittedFunction(name: string): string {
    const declaration = source.statements.find(statement => ts.isFunctionDeclaration(statement)
      && statement.name?.text === name);
    if (!declaration) throw new Error(`Expected emitted ${name}.`);
    return declaration.getText(source);
  }
  function nodesMatching(predicate: (node: ts.Node) => boolean): ts.Node[] {
    const nodes: ts.Node[] = [];
    const visit = (node: ts.Node) => { if (predicate(node)) nodes.push(node); ts.forEachChild(node, visit); };
    visit(source);
    return nodes;
  }
  function lifecycle(options: { stalledSql?: boolean; rejectedSql?: boolean; rejectedCommand?: boolean } = {}) {
    let ingressClosed: ((cause?: Error) => void) | undefined;
    const controller = new AbortController();
    const socket = { destroy: vi.fn() };
    const sockets = new Set([socket]);
    const server = {
      close: vi.fn((callback: (cause?: Error) => void) => { ingressClosed = callback; }),
      closeIdleConnections: vi.fn(),
      closeAllConnections: vi.fn(() => { queueMicrotask(() => ingressClosed?.()); }),
    };
    const command = { close: vi.fn(async () => { if (options.rejectedCommand) throw new Error('inert-command-disposal'); }) };
    const sql = { end: vi.fn(() => options.stalledSql ? new Promise<void>(() => undefined)
      : options.rejectedSql ? Promise.reject(new Error('inert-sql-disposal')) : Promise.resolve()) };
    const exit = vi.fn();
    const errors = vi.fn();
    // Execute the exact two emitted functions, with inert owned transports.
    // The real public fixture owns SQL and gateway HTTP, not a Hatchet SDK client.
    const evaluate = new Function('server', 'httpShutdownController', 'httpSockets', 'commandRuntime', 'sql',
      'process', 'console', 'contract', 'setTimeout', 'clearTimeout',
      'let stopping = false; let ready = true; let workflowGatewayRecoveryTimer; let shutdownPromise;\n'
      + emittedFunction('closeHttpIngress') + '\n' + emittedFunction('shutdown')
      + '\nreturn { shutdown, state: () => ({ stopping, ready }) };');
    // typecast: The two return members above are compiler-emitted executable controls, checked by every test below.
    const control = evaluate(server, controller, sockets, command, sql, { exit }, { error: errors },
      { serverId: 'inert-http' }, setTimeout, clearTimeout) as {
        shutdown(): Promise<void>; state(): { stopping: boolean; ready: boolean };
      };
    return { ...control, controller, socket, server, command, sql, exit, errors,
      closeIngress: (cause?: Error) => ingressClosed?.(cause) };
  }

  it('stops ingress synchronously and joins repeated signal shutdown in one promise', async () => {
    const control = lifecycle();
    const first = control.shutdown();
    expect(control.shutdown()).toBe(first);
    expect(control.state()).toEqual({ stopping: true, ready: false });
    expect(control.server.close).toHaveBeenCalledTimes(1);
    expect(control.server.closeIdleConnections).toHaveBeenCalledTimes(1);
    expect(control.sql.end).not.toHaveBeenCalled();
    control.closeIngress();
    await first;
    expect(control.command.close).toHaveBeenCalledTimes(1);
    expect(control.sql.end).toHaveBeenCalledExactlyOnceWith({ timeout: 2 });
    expect(control.exit).toHaveBeenCalledExactlyOnceWith(0);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(control.server.closeAllConnections).not.toHaveBeenCalled();
    expect(control.socket.destroy).not.toHaveBeenCalled();
    expect(control.exit).toHaveBeenCalledTimes(1);
  });

  it('bounds active ingress and cancels only observation through the actual emitted Request signal', async () => {
    const control = lifecycle();
    const request = emittedRequest(control.controller.signal);
    const observe = vi.fn(({ signal }: { signal: AbortSignal }) => new Promise<never>((_resolve, reject) => {
      signal.addEventListener('abort', () => reject(signal.reason), { once: true });
    }));
    const cancel = vi.fn();
    const wait = new Function('Date', 'setTimeout', emittedFunction('workflowResultObservationTimeout') + '\n'
      + emittedFunction('waitForWorkflowGatewayResult') + '\nreturn waitForWorkflowGatewayResult;')(Date, setTimeout);
    const observation = wait({ observe, cancel }, { signal: request.signal, timeoutMs: 90_000 });
    // Attach rejection observation before the fake clock delivers cancellation.
    const result = Promise.resolve(observation).then(() => 'unexpected-success', error => error.message);
    const retirement = control.shutdown();
    await vi.advanceTimersByTimeAsync(1_499);
    expect(request.signal.aborted).toBe(false);
    expect(control.sql.end).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(request.signal.aborted).toBe(true);
    expect(await result).toBe('HTTP graceful request drain expired.');
    expect(control.socket.destroy).toHaveBeenCalledTimes(1);
    expect(control.server.closeAllConnections).toHaveBeenCalledTimes(1);
    await retirement;
    expect(control.command.close).toHaveBeenCalledTimes(1);
    expect(control.sql.end).toHaveBeenCalledTimes(1);
    expect(cancel).not.toHaveBeenCalled();
    expect(control.exit).toHaveBeenCalledExactlyOnceWith(0);
  });

  it('still bounds retirement when ingress never invokes its close callback', async () => {
    const control = lifecycle();
    control.server.closeAllConnections.mockImplementation(() => undefined);
    control.shutdown();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(control.controller.signal.aborted).toBe(true);
    expect(control.server.closeAllConnections).toHaveBeenCalledTimes(1);
    expect(control.socket.destroy).toHaveBeenCalledTimes(1);
    expect(control.exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2_500);
    expect(control.exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(control.errors).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ event: 'archimancy-http-shutdown-timeout', server: 'inert-http' }));
  });

  it.each(['sql', 'command'] as const)('attempts every known disposer when %s rejects and reports failure', async rejected => {
    const control = lifecycle({ rejectedSql: rejected === 'sql', rejectedCommand: rejected === 'command' });
    const retirement = control.shutdown(); control.closeIngress(); await retirement;
    expect(control.command.close).toHaveBeenCalledTimes(1);
    expect(control.sql.end).toHaveBeenCalledTimes(1);
    expect(control.exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(control.errors).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ event: 'archimancy-http-shutdown-failed', server: 'inert-http' }));
    await vi.advanceTimersByTimeAsync(5_000);
    expect(control.exit).toHaveBeenCalledTimes(1);
  });

  it('attempts owned cleanup when listener close itself rejects', async () => {
    const control = lifecycle();
    const retirement = control.shutdown();
    control.closeIngress(new Error('inert-listener-close-failure'));
    await retirement;
    expect(control.command.close).toHaveBeenCalledTimes(1);
    expect(control.sql.end).toHaveBeenCalledTimes(1);
    expect(control.exit).toHaveBeenCalledExactlyOnceWith(1);
    await vi.advanceTimersByTimeAsync(5000);
    expect(control.exit).toHaveBeenCalledTimes(1);
  });

  it('bounds a stuck owned disposer with a nonzero exit inside the unchanged outer fence', async () => {
    const control = lifecycle({ stalledSql: true });
    const retirement = control.shutdown(); control.closeIngress();
    await vi.advanceTimersByTimeAsync(0);
    expect(control.command.close).toHaveBeenCalledTimes(1);
    expect(control.sql.end).toHaveBeenCalledTimes(1);
    expect(control.shutdown()).toBe(retirement);
    await vi.advanceTimersByTimeAsync(3_999);
    expect(control.exit).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(control.exit).toHaveBeenCalledExactlyOnceWith(1);
    expect(control.errors).toHaveBeenCalledExactlyOnceWith(JSON.stringify({ event: 'archimancy-http-shutdown-timeout', server: 'inert-http' }));
    expect(control.socket.destroy).toHaveBeenCalledTimes(1);
  });

  function emittedRequest(shutdownSignal: AbortSignal) {
    const candidates = nodesMatching(node => ts.isNewExpression(node)
      && node.expression.getText(source) === 'Request');
    expect(candidates).toHaveLength(1);
    const node = candidates[0];
    if (!node || !ts.isNewExpression(node)) throw new Error('Expected emitted Request construction.');
    const options = node.arguments?.[1];
    if (!options || !ts.isObjectLiteralExpression(options)) throw new Error('Expected Request options.');
    const signal = options.properties.find(property => ts.isPropertyAssignment(property)
      && property.name.getText(source) === 'signal');
    if (!signal || !ts.isPropertyAssignment(signal)) throw new Error('Expected actual Request signal.');
    expect(signal.initializer.getText(source)).toBe('AbortSignal.any([requestController.signal, httpShutdownController.signal])');
    const clientController = new AbortController();
    const actualSignal = new Function('requestController', 'httpShutdownController',
      'return ' + signal.initializer.getText(source))(clientController, { signal: shutdownSignal });
    const disconnectNodes = nodesMatching(candidate => ts.isVariableDeclaration(candidate)
      && candidate.name.getText(source) === 'abortDisconnectedRequest');
    expect(disconnectNodes).toHaveLength(1);
    const disconnectNode = disconnectNodes[0];
    if (!disconnectNode || !ts.isVariableDeclaration(disconnectNode) || !disconnectNode.initializer)
      throw new Error('Expected emitted disconnect cancellation.');
    const disconnect = new Function('requestController', 'return ' + disconnectNode.initializer.getText(source))(clientController);
    return { signal: actualSignal as AbortSignal, disconnect };
  }

  it('uses the emitted health gate to refuse both endpoints while stopping', () => {
    const candidates = nodesMatching(node => ts.isVariableDeclaration(node) && node.name.getText(source) === 'ok'
      && node.initializer?.getText(source).includes("url.pathname === '/healthz'") === true);
    expect(candidates).toHaveLength(1);
    const node = candidates[0];
    if (!node || !ts.isVariableDeclaration(node) || !node.initializer) throw new Error('Expected emitted health gate.');
    const healthy = new Function('url', 'ready', 'stopping', 'return ' + node.initializer.getText(source));
    for (const path of ['/healthz', '/readyz']) {
      expect(healthy({ pathname: path }, true, true)).toBe(false);
      expect(healthy({ pathname: path }, true, false)).toBe(true);
    }
    expect(healthy({ pathname: '/healthz' }, false, false)).toBe(true);
    expect(healthy({ pathname: '/readyz' }, false, false)).toBe(false);
    const writes = nodesMatching(node => ts.isCallExpression(node) && node.expression.getText(source) === 'nodeResponse.writeHead');
    expect(writes.some(node => ts.isCallExpression(node) && node.arguments[0]?.getText(source) === 'ok ? 200 : 503')).toBe(true);
  });

  it('binds real request cancellation to disconnect and both signal handlers to the shared shutdown', () => {
    const control = lifecycle();
    const request = emittedRequest(control.controller.signal);
    request.disconnect(); expect(request.signal.aborted).toBe(true);
    expect(request.signal.reason.message).toBe('HTTP request disconnected.');
    const text = source.getFullText();
    expect(text).toContain("nodeRequest.once('aborted', abortDisconnectedRequest)");
    expect(text).toContain("nodeResponse.once('close', abortDisconnectedRequest)");
    expect(text).toContain("nodeRequest.off('aborted', abortDisconnectedRequest)");
    expect(text).toContain("nodeResponse.off('close', abortDisconnectedRequest)");
    const signals = nodesMatching(node => ts.isCallExpression(node) && node.expression.getText(source) === 'process.once');
    for (const name of ['SIGTERM', 'SIGINT']) {
      const registration = signals.find(node => ts.isCallExpression(node) && node.arguments[0]?.getText(source) === `'${name}'`);
      if (!registration || !ts.isCallExpression(registration)) throw new Error(`Missing emitted ${name}.`);
      expect(registration.arguments[1]?.getText(source)).toBe('() => { void shutdown(); }');
    }
  });
});
