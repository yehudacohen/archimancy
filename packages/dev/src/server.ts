// typecast-file-boundary: Development HTTP requests and agent payloads are decoded from unknown JSON at this boundary.
import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { Socket } from 'node:net';
import { resolve } from 'node:path';
import type {
  DevelopmentAgentProvider,
  DevelopmentEvent,
  DevelopmentSession,
  StartDevelopmentSession,
} from './agent/index.js';
import type { DevelopmentApprovalClass, DevelopmentChangePlan, DevelopmentConversationReferent, DevelopmentSelectionResolver, DevelopmentVisualSelection } from './contracts.js';
import { DevelopmentCoordinator } from './coordinator.js';
import type { DevelopmentJournal } from './journal.js';
import { openDevelopmentJournal } from './journal.js';
import { redactDevelopmentText, redactDevelopmentValue } from './redaction.js';
import { renderDevelopmentPortal } from './ui.js';
import type { DevelopmentValidationCommands } from './validation.js';

export interface DevelopmentDaemonState {
  readonly project: { readonly name: string; readonly root: string; readonly revision: string };
  readonly application: { readonly state: 'ready' | 'building' | 'failed' | 'stopped'; readonly message: string };
  readonly runtime: { readonly state: 'ready' | 'degraded' | 'failed' | 'stopped'; readonly message: string };
  readonly target: string;
  /** Redacted, compiler-derived evidence for the current source revision. */
  readonly evidence?: DevelopmentApplicationEvidence;
}

export interface DevelopmentApplicationEvidence {
  readonly schemaVersion: 'archimancy.developmentEvidence/v1alpha1';
  readonly sourceDigest: string;
  readonly artifacts: {
    readonly applicationPlan: string;
    readonly targetPlan: string;
  };
  readonly semantic: {
    readonly nodes: number;
    readonly executions: number;
    readonly authorityGrants: number;
    readonly dataFlows: number;
    readonly stateAuthorities: number;
    readonly exposures: number;
  };
  readonly providers: {
    readonly total: number;
    readonly resolved: number;
    readonly unresolved: number;
    readonly gaps: number;
  };
  readonly runtimeAccess: {
    readonly requirements: number;
    readonly executionIdentities: readonly string[];
  };
  readonly telemetry: readonly { readonly subject: string; readonly signals: readonly string[]; readonly collector: string; readonly export: string }[];
  readonly schedules: readonly { readonly id: string; readonly configuration: string }[];
  readonly datasets: readonly { readonly id: string; readonly event: string }[];
  readonly actors: readonly { readonly id: string; readonly published: boolean; readonly realtime: boolean }[];
  readonly targetPlans: readonly { readonly target: string; readonly lifecycleAuthority: string; readonly resources: number; readonly status: 'materialized' | 'available-on-demand' | 'external-evidence-required' }[];
  readonly diagnostics: { readonly errors: number; readonly warnings: number };
}

/**
 * Sanitized admission projection from the API-owned local operation authority.
 * Compiler materializations, credential references, leases, and epochs never
 * cross the development HTTP boundary.
 */
export interface DevelopmentLocalOperationAdmission {
  readonly apiVersion: 'archimancy.developmentLocalOperationAdmission/v1alpha1';
  readonly operationId: string;
  readonly revision: number;
  readonly phase: 'blocked' | 'ready';
  readonly code?: string;
}

export interface DevelopmentLocalOperationController {
  /** The operation identity is server-owned; the request supplies no plan or identifier. */
  admit(): Promise<DevelopmentLocalOperationAdmission>;
  status(): Promise<DevelopmentLocalOperationAdmission | undefined>;
}

export type DevelopmentDaemonEventKind =
  | 'graph-updated'
  | 'compile-phase'
  | 'warm-edit-completed'
  | 'startup-phase'
  | 'diagnostic-batch'
  | 'workbench-run-updated';

export interface DevelopmentDaemonEvent {
  readonly id: number;
  readonly kind: DevelopmentDaemonEventKind;
  readonly timestamp: string;
  readonly payload: Readonly<Record<string, unknown>>;
}

export interface DevelopmentStudioAssetResponse {
  readonly status: number;
  readonly contentType: string;
  readonly body: string | Buffer;
}

export interface DevelopmentStudioApiRequest {
  readonly method: string;
  readonly pathname: string;
  readonly searchParams: URLSearchParams;
  readonly body?: unknown;
}

export interface DevelopmentStudioApiResponse {
  readonly status: number;
  readonly body: unknown;
}

export interface DevelopmentStudioMount {
  serveAsset(
    pathname: string,
    context: { readonly scriptNonce: string; readonly appOrigin?: string },
  ): Promise<DevelopmentStudioAssetResponse | undefined>;
  handleApi?(request: DevelopmentStudioApiRequest): Promise<DevelopmentStudioApiResponse | undefined>;
}

export interface DevelopmentDaemonOptions {
  readonly projectName: string;
  readonly workspaceRoot: string;
  readonly revision: string | (() => string);
  readonly target: string;
  readonly port?: number;
  readonly allowedOrigins?: readonly string[] | (() => readonly string[]);
  readonly journalPath?: string;
  readonly state?: () => Promise<Omit<DevelopmentDaemonState, 'project' | 'target'>>;
  readonly validationCommands?: DevelopmentValidationCommands;
  readonly knownSecretValues?: readonly string[];
  readonly selectionResolver?: DevelopmentSelectionResolver;
  /** Private loopback admission controller for the server-owned local operation. */
  readonly localOperation?: DevelopmentLocalOperationController;
  /** Disables only the HTML portal; private health and authority APIs remain available. */
  readonly servePortal?: boolean;
  /** Optional local coding provider. The portal remains useful without one. */
  readonly agentProvider?: DevelopmentAgentProvider;
  /** Optional Archimancy Studio mount served under `/__studio` and `/v1/studio/*`. */
  readonly studio?: DevelopmentStudioMount;
  /** Optional loopback application URL embedded by `/__studio` preview iframe. */
  readonly appOrigin?: string;
}

export interface DevelopmentDaemon {
  readonly origin: string;
  /** Daemon API capability. Never emitted into generated application code. */
  readonly sessionToken: string;
  /** Selection-only capability for the development toolbar. */
  readonly bridgeToken: string;
  readonly journal: DevelopmentJournal;
  readonly coordinator: DevelopmentCoordinator;
  /** Publishes an incremental SSE event to all authenticated `/v1/events` subscribers. */
  publishEvent(kind: DevelopmentDaemonEventKind, payload: Readonly<Record<string, unknown>>): DevelopmentDaemonEvent;
  /** Dispatches one HTTP request through the daemon's hardened loopback router (useful for in-process testing). */
  dispatch(request: IncomingMessage, response: ServerResponse): Promise<void>;
  start(): Promise<void>;
  stop(): Promise<void>;
}

/** Loopback-only portal/daemon whose lifecycle does not depend on the generated application. */
export async function createDevelopmentDaemon(options: DevelopmentDaemonOptions): Promise<DevelopmentDaemon> {
  const host = '127.0.0.1';
  const port = options.port ?? 3418;
  if (!Number.isInteger(port) || port !== 0 && (port < 1024 || port > 65535)) throw new Error('Development daemon port is invalid.');
  let origin = `http://${host}:${port}`;
  const sessionToken = randomBytes(32).toString('base64url');
  const bridgeToken = randomBytes(32).toString('base64url');
  const usedBridgeNonces = new Set<string>();
  const root = resolve(options.workspaceRoot);
  const configuredRevision = options.revision;
  const currentRevision: () => string = typeof configuredRevision === 'function' ? configuredRevision : () => configuredRevision;
  const journal = await openDevelopmentJournal(options.journalPath ?? resolve(root, '.archimancy/dev/journal.sqlite'));
  const coordinator = await DevelopmentCoordinator.open({
    workspaceRoot: root,
    projectId: options.projectName,
    revision: currentRevision,
    journal,
    ...(options.validationCommands ? { validationCommands: options.validationCommands } : {}),
    ...(options.knownSecretValues ? { knownSecretValues: options.knownSecretValues } : {}),
    ...(options.selectionResolver ? { selectionResolver: options.selectionResolver } : {}),
  });
  const agentSessions = await recoverAgentSessions(options.agentProvider, journal);
  const connections = new Set<Socket>();
  const activeRequests = new Map<Socket, number>();
  const sseClients = new Set<ServerResponse>();
  const eventHistory: DevelopmentDaemonEvent[] = [];
  let nextEventId = 1;
  let shutdownRequested = false;
  const formatSseEvent = (event: DevelopmentDaemonEvent): string =>
    `id: ${event.id}\nevent: ${event.kind}\ndata: ${JSON.stringify(event)}\n\n`;
  const publishEvent = (
    kind: DevelopmentDaemonEventKind,
    payload: Readonly<Record<string, unknown>>,
  ): DevelopmentDaemonEvent => {
    const redactedPayload = redactDevelopmentValue(
      payload,
      options.knownSecretValues ?? [],
    ) as Readonly<Record<string, unknown>>;
    const event: DevelopmentDaemonEvent = Object.freeze({
      id: nextEventId++,
      kind,
      timestamp: new Date().toISOString(),
      payload: redactedPayload,
    });
    eventHistory.push(event);
    if (eventHistory.length > 100) eventHistory.shift();
    const frame = formatSseEvent(event);
    for (const client of [...sseClients]) {
      if (client.writableEnded || client.destroyed) {
        sseClients.delete(client);
        continue;
      }
      client.write(frame);
    }
    return event;
  };
  const handleHttpRequest = async (request: IncomingMessage, response: ServerResponse): Promise<void> => {
    const socket = request.socket;
    if (socket) activeRequests.set(socket, (activeRequests.get(socket) ?? 0) + 1);
    const responseSettled = waitForResponseSettlement(request, response);
    const scriptNonce = randomBytes(18).toString('base64url');
    try {
      harden(response, scriptNonce);
      assertLoopbackHost(request, origin);
      const url = new URL(request.url ?? '/', origin);
      if (request.method === 'GET' && url.pathname === '/' && options.servePortal !== false) {
        response.setHeader('set-cookie', `archimancy_dev=${sessionToken}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`);
        html(response, renderDevelopmentPortal({ projectName: options.projectName, revision: currentRevision(), target: options.target, scriptNonce }));
        return;
      }
      if (
        request.method === 'GET'
        && options.studio
        && (url.pathname === '/__studio' || url.pathname.startsWith('/__studio/'))
      ) {
        const assetPath = url.pathname === '/__studio' ? '/' : url.pathname.slice('/__studio'.length);
        const asset = await options.studio.serveAsset(assetPath, {
          scriptNonce,
          ...(options.appOrigin ? { appOrigin: options.appOrigin } : {}),
        });
        if (!asset) {
          json(response, 404, { error: 'not_found' });
          return;
        }
        if (asset.contentType.startsWith('text/html')) {
          response.setHeader('set-cookie', `archimancy_dev=${sessionToken}; HttpOnly; SameSite=Strict; Path=/; Max-Age=43200`);
          response.setHeader(
            'content-security-policy',
            `default-src 'self'; script-src 'self' 'nonce-${scriptNonce}'; style-src 'self' 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-src 'self' http://127.0.0.1:* http://localhost:*; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`,
          );
        }
        response.statusCode = asset.status;
        response.setHeader('content-type', asset.contentType);
        response.end(asset.body);
        return;
      }
      if (request.method === 'GET' && url.pathname === '/v1/health') { json(response, 200, { ready: true, applicationIndependent: true, revision: currentRevision() }); return; }
      const effectivePort = new URL(origin).port;
      const configuredOrigins = typeof options.allowedOrigins === 'function' ? options.allowedOrigins() : options.allowedOrigins;
      const allowedOrigins = new Set([origin, `http://localhost:${effectivePort}`, ...(configuredOrigins ?? [])]);
      if (request.method === 'OPTIONS' && (url.pathname === '/v1/selections' || url.pathname === '/v1/bridge-context')) {
        authorizeBridgePreflight(request, allowedOrigins, url.pathname === '/v1/bridge-context' ? 'GET' : 'POST');
        bridgeCors(response, request);
        response.statusCode = 204;
        response.end();
        return;
      }
      if (request.method === 'GET' && url.pathname === '/v1/bridge-context') {
        authorizeBridge(request, allowedOrigins, bridgeToken, usedBridgeNonces);
        bridgeCors(response, request);
        response.setHeader('cross-origin-resource-policy', 'cross-origin');
        json(response, 200, { projectId: options.projectName, revision: currentRevision() });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/v1/selections') {
        authorizeBridge(request, allowedOrigins, bridgeToken, usedBridgeNonces);
        const selection = await body<DevelopmentVisualSelection>(request);
        bridgeCors(response, request);
        response.setHeader('cross-origin-resource-policy', 'cross-origin');
        json(response, 201, { attachment: await coordinator.admitSelection(selection) });
        return;
      }
      authorizePortal(request, allowedOrigins, sessionToken);
      if (request.method === 'GET' && url.pathname === '/v1/events') {
        response.statusCode = 200;
        response.setHeader('content-type', 'text/event-stream; charset=utf-8');
        response.setHeader('cache-control', 'no-store');
        response.setHeader('connection', 'keep-alive');
        response.setHeader('x-accel-buffering', 'no');
        response.flushHeaders?.();
        response.write(
          `event: connected\ndata: ${JSON.stringify({ project: options.projectName, revision: currentRevision(), target: options.target })}\n\n`,
        );
        const lastEventHeader = request.headers['last-event-id'];
        const afterId = typeof lastEventHeader === 'string' && /^\d+$/u.test(lastEventHeader.trim())
          ? Number(lastEventHeader.trim())
          : undefined;
        if (afterId !== undefined) {
          for (const event of eventHistory) {
            if (event.id > afterId) response.write(formatSseEvent(event));
          }
        }
        sseClients.add(response);
        const cleanup = () => {
          sseClients.delete(response);
        };
        request.once('close', cleanup);
        response.once('close', cleanup);
        return;
      }
      if (options.studio?.handleApi && (url.pathname === '/v1/studio' || url.pathname.startsWith('/v1/studio/'))) {
        const subPath = url.pathname === '/v1/studio' ? '/' : url.pathname.slice('/v1/studio'.length);
        const parsedBody = request.method === 'GET' || request.method === 'DELETE'
          ? undefined
          : await body<unknown>(request);
        const handled = await options.studio.handleApi({
          method: request.method ?? 'GET',
          pathname: subPath,
          searchParams: url.searchParams,
          ...(parsedBody !== undefined ? { body: parsedBody } : {}),
        });
        if (!handled) {
          json(response, 404, { error: 'not_found' });
          return;
        }
        json(response, handled.status, handled.body);
        return;
      }
      if (request.method === 'GET' && url.pathname === '/v1/state') {
        const dynamic = await options.state?.() ?? { application: { state: 'stopped' as const, message: 'Application state has not been connected.' }, runtime: { state: 'stopped' as const, message: 'Local supervisor state has not been connected.' } };
        const verification = await journal.verify();
        json(response, 200, {
          project: { name: options.projectName, root, revision: currentRevision() },
          target: options.target,
          ...dynamic,
          journal: verification,
          development: coordinator.snapshot(),
          agent: {
            available: Boolean(options.agentProvider),
            sessions: [...agentSessions.values()].map(({ session }) => session),
          },
        });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/v1/internal/local-operation') {
        if (!options.localOperation) { json(response, 404, { error: 'not_configured' }); return; }
        json(response, 200, { admission: await options.localOperation.status() });
        return;
      }
      if (request.method === 'POST' && url.pathname === '/v1/internal/local-operation/admit') {
        if (!options.localOperation) { json(response, 404, { error: 'not_configured' }); return; }
        const value = await body<Record<string, unknown>>(request);
        if (Object.keys(value).length !== 0) throw new SyntaxError('Local operation admission accepts no caller authority fields.');
        json(response, 200, { admission: await options.localOperation.admit() });
        return;
      }
      if (request.method === 'GET' && url.pathname === '/v1/journal') { json(response, 200, { events: await journal.events(Number(url.searchParams.get('after') ?? 0)), verification: await journal.verify() }); return; }
      if (request.method === 'POST' && url.pathname === '/v1/referents') { const value = await body<DevelopmentConversationReferent>(request); await coordinator.saveReferent(value); json(response, 201, { accepted: true }); return; }
      const attachment = /^\/v1\/attachments\/([^/]+)$/u.exec(url.pathname);
      if (request.method === 'DELETE' && attachment?.[1]) { await coordinator.removeAttachment(decodeURIComponent(attachment[1])); json(response, 200, { removed: true }); return; }
      if (request.method === 'POST' && url.pathname === '/v1/plans') { const value = await body<DevelopmentChangePlan>(request); await coordinator.propose(value); json(response, 201, { accepted: true }); return; }
      if (request.method === 'POST' && url.pathname === '/v1/agent/sessions') {
        if (!options.agentProvider) throw new Error('No development-agent provider is configured. Restart `archimancy dev` with --agent.');
        const value = await body<{ readonly mode?: 'suggest' | 'reviewed-apply'; readonly consentedAttachmentClasses?: readonly string[] }>(request);
        const configuration: StartDevelopmentSession = {
          projectId: options.projectName,
          workspaceRoot: root,
          mode: value.mode ?? 'reviewed-apply',
          sourceEgress: {
            provider: 'local',
            remote: false,
            consentedAttachmentClasses: value.consentedAttachmentClasses ?? [
              'visualSelection', 'source', 'graphNode', 'operation', 'runtimeTrace',
              'applicationPlanNode', 'validationEvidence',
            ],
          },
        };
        const session = await options.agentProvider.startSession(configuration);
        agentSessions.set(session.id, { session, configuration });
        await journal.append('agent.session-started', { session, configuration });
        json(response, 201, { session });
        return;
      }
      const agentTurn = /^\/v1\/agent\/sessions\/([^/]+)\/turns$/u.exec(url.pathname);
      if (request.method === 'POST' && agentTurn?.[1]) {
        if (!options.agentProvider) throw new Error('No development-agent provider is configured.');
        const sessionId = decodeURIComponent(agentTurn[1]);
        if (!agentSessions.has(sessionId)) throw new Error(`Unknown development-agent session ${sessionId}.`);
        const value = await body<{
          readonly kind?: 'inspect' | 'propose'; readonly request: string; readonly requestedOutcome?: string;
          readonly attachmentIds?: readonly string[]; readonly referentIds?: readonly string[];
        }>(request);
        if (!value.request?.trim()) throw new SyntaxError('Development-agent request must not be empty.');
        const context = coordinator.context(value.attachmentIds, value.referentIds);
        const events = value.kind === 'inspect'
          ? options.agentProvider.inspect({ sessionId, request: value.request, ...context })
          : options.agentProvider.propose({ sessionId, request: value.request, requestedOutcome: value.requestedOutcome?.trim() || value.request, ...context });
        response.statusCode = 200;
        response.setHeader('content-type', 'application/x-ndjson; charset=utf-8');
        response.setHeader('x-content-type-options', 'nosniff');
        try {
          for await (const event of events) {
            if (event.type === 'plan') await coordinator.propose(event.plan);
            const safeEvent = safeAgentEvent(event, options.knownSecretValues ?? []);
            await journal.append('agent.turn-event', { sessionId, event: redactedAgentEvent(safeEvent) });
            response.write(`${JSON.stringify(safeEvent)}\n`);
          }
        } catch (cause) {
          const event: DevelopmentEvent = {
            type: 'diagnostic', severity: 'error', code: 'DEVELOPMENT_AGENT_TURN_FAILED',
            message: cause instanceof Error ? cause.message : String(cause),
          };
          const safeEvent = safeAgentEvent(event, options.knownSecretValues ?? []);
          await journal.append('agent.turn-event', { sessionId, event: redactedAgentEvent(safeEvent) });
          response.write(`${JSON.stringify(safeEvent)}\n`);
        }
        response.end();
        return;
      }
      const agentCancel = /^\/v1\/agent\/sessions\/([^/]+)\/turns\/([^/]+)\/cancel$/u.exec(url.pathname);
      if (request.method === 'POST' && agentCancel?.[1] && agentCancel[2]) {
        if (!options.agentProvider) throw new Error('No development-agent provider is configured.');
        const outcome = await options.agentProvider.cancel({ sessionId: decodeURIComponent(agentCancel[1]), turnId: decodeURIComponent(agentCancel[2]) });
        await journal.append('agent.turn-cancelled', { outcome });
        json(response, 200, outcome);
        return;
      }
      const agentSession = /^\/v1\/agent\/sessions\/([^/]+)$/u.exec(url.pathname);
      if (request.method === 'DELETE' && agentSession?.[1]) {
        if (!options.agentProvider) throw new Error('No development-agent provider is configured.');
        const sessionId = decodeURIComponent(agentSession[1]);
        await options.agentProvider.close({ sessionId });
        agentSessions.delete(sessionId);
        await journal.append('agent.session-closed', { sessionId });
        json(response, 200, { closed: true });
        return;
      }
      const approval = /^\/v1\/plans\/([^/]+)\/approve$/u.exec(url.pathname);
      if (request.method === 'POST' && approval?.[1]) {
        const value = await body<{ readonly classes: readonly DevelopmentApprovalClass[]; readonly principal: string }>(request);
        await coordinator.approve(decodeURIComponent(approval[1]), value.classes, value.principal);
        json(response, 200, { approved: true }); return;
      }
      const apply = /^\/v1\/plans\/([^/]+)\/apply$/u.exec(url.pathname);
      if (request.method === 'POST' && apply?.[1]) { json(response, 200, await coordinator.apply(decodeURIComponent(apply[1]))); return; }
      const undo = /^\/v1\/plans\/([^/]+)\/undo$/u.exec(url.pathname);
      if (request.method === 'POST' && undo?.[1]) { await coordinator.undo(decodeURIComponent(undo[1])); json(response, 200, { undone: true }); return; }
      json(response, 404, { error: 'not_found' });
    } catch (cause) {
      const status = cause instanceof DevelopmentAuthorizationError ? 403 : cause instanceof SyntaxError ? 400 : 422;
      json(response, status, {
        error: status === 403 ? 'forbidden' : 'request_rejected',
        message: redactDevelopmentText(
          cause instanceof Error ? cause.message : String(cause),
          options.knownSecretValues ?? [],
        ),
      });
    } finally {
      await responseSettled;
      if (socket) {
        const remaining = (activeRequests.get(socket) ?? 1) - 1;
        if (remaining > 0) activeRequests.set(socket, remaining);
        else {
          activeRequests.delete(socket);
          if (shutdownRequested) { socket.end(); serverClosedCheck?.(); }
        }
      }
    }
  };
  const server = createServer(handleHttpRequest);
  server.on('connection', (socket) => {
    connections.add(socket);
    socket.once('close', () => connections.delete(socket));
  });
  let serverRetirement: Promise<void> | undefined;
  let serverClosedCheck: (() => void) | undefined;
  let retirement: Promise<void> | undefined;
  return {
    get origin() { return origin; }, sessionToken, bridgeToken, journal, coordinator, publishEvent,
    dispatch: handleHttpRequest,
    start: () => new Promise((accept, reject) => { server.once('error', reject); server.listen(port, host, () => { server.off('error', reject); const address = server.address(); if (!address || typeof address === 'string') { reject(new Error('Development daemon did not receive a TCP address.')); return; } origin = `http://${host}:${address.port}`; accept(); }); }),
    stop: () => {
      if (retirement) return retirement;
      const attempt = (async () => {
        try {
          shutdownRequested = true;
          for (const client of [...sseClients]) {
            sseClients.delete(client);
            if (!client.writableEnded && !client.destroyed) client.end();
          }
          serverRetirement ??= closeDevelopmentServer(server, connections, activeRequests, check => { serverClosedCheck = check; });
          await waitForDevelopmentServerClose(serverRetirement, activeRequests);
          await options.agentProvider?.stop?.();
        } finally {
          if (!server.listening && activeRequests.size === 0) journal.close();
        }
      })();
      retirement = attempt.catch((cause: unknown) => {
        retirement = undefined;
        throw cause;
      });
      return retirement;
    },
  };
}

async function closeDevelopmentServer(
  server: ReturnType<typeof createServer>,
  connections: ReadonlySet<Socket>,
  activeRequests: ReadonlyMap<Socket, number>,
  onCheck: (check: () => void) => void,
): Promise<void> {
  if (!server.listening) return;
  await new Promise<void>((resolveClose, rejectClose) => {
    let settled = false;
    const settle = (error?: Error) => {
      if (settled) return;
      settled = true;
      clearInterval(discardUnadmitted);
      if (error) rejectClose(error); else resolveClose();
    };
    let closed = false;
    const check = () => { if (closed && activeRequests.size === 0) settle(); };
    const discardUnadmitted = setInterval(() => {
      for (const socket of connections) {
        if (!activeRequests.has(socket)) socket.destroy();
      }
      server.closeIdleConnections?.();
      if (activeRequests.size === 0) server.closeAllConnections?.();
      if (!server.listening && activeRequests.size === 0 && connections.size === 0) settle();
    }, 50);
    discardUnadmitted.unref();
    // The sweeper is unreferenced, so settlement cannot depend on it: once the
    // server holds no handles the process may exit before it fires. Settle when
    // the server has closed (every connection ended) and the last admitted
    // request has finished, whichever comes last.
    onCheck(check);
    server.close((error) => { if (error) settle(error); else { closed = true; check(); } });
    server.closeIdleConnections?.();
  });
}

function waitForResponseSettlement(request: IncomingMessage, response: ServerResponse): Promise<void> {
  if (request.aborted || response.writableFinished || response.destroyed) return Promise.resolve();
  return new Promise((resolveSettlement) => {
    const settle = () => {
      response.off('finish', settle);
      response.off('close', settle);
      request.off('aborted', settle);
      request.socket?.off('close', settle);
      resolveSettlement();
    };
    response.once('finish', settle);
    response.once('close', settle);
    request.once('aborted', settle);
    request.socket?.once('close', settle);
  });
}

async function waitForDevelopmentServerClose(
  retirement: Promise<void>,
  activeRequests: ReadonlyMap<Socket, number>,
): Promise<void> {
  let deadline: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      retirement,
      new Promise<never>((_resolve, reject) => {
        deadline = setTimeout(() => {
          reject(new Error(`Development daemon shutdown timed out with ${activeRequests.size} admitted request(s) still active.`));
        }, 5_000);
        deadline.unref();
      }),
    ]);
  } finally {
    if (deadline) clearTimeout(deadline);
  }
}

interface RecoveredAgentSession {
  readonly session: DevelopmentSession;
  readonly configuration: StartDevelopmentSession;
}

async function recoverAgentSessions(
  provider: DevelopmentAgentProvider | undefined,
  journal: DevelopmentJournal,
): Promise<Map<string, RecoveredAgentSession>> {
  const sessions = new Map<string, RecoveredAgentSession>();
  for (const event of await journal.events()) {
    if (event.kind === 'agent.session-started' && isRecoveredAgentSession(event.payload)) {
      sessions.set(event.payload.session.id, event.payload);
    }
    if (event.kind === 'agent.session-closed' && typeof event.payload.sessionId === 'string') sessions.delete(event.payload.sessionId);
  }
  if (provider?.restoreSession) {
    for (const recovered of sessions.values()) await provider.restoreSession(recovered.session, recovered.configuration);
  }
  return sessions;
}

function isRecoveredAgentSession(value: Readonly<Record<string, unknown>>): value is Readonly<Record<string, unknown>> & RecoveredAgentSession {
  const session = value.session;
  const configuration = value.configuration;
  return Boolean(
    session && typeof session === 'object' && !Array.isArray(session) && typeof Reflect.get(session, 'id') === 'string'
    && configuration && typeof configuration === 'object' && !Array.isArray(configuration)
    && typeof Reflect.get(configuration, 'projectId') === 'string'
  );
}

function redactedAgentEvent(event: DevelopmentEvent): Readonly<Record<string, unknown>> {
  if (event.type === 'plan') return { type: 'plan', planId: event.plan.id, summary: event.plan.summary };
  if (event.type === 'message') return { type: 'message', text: event.text };
  return { ...event };
}

function safeAgentEvent(event: DevelopmentEvent, knownSecretValues: readonly string[]): DevelopmentEvent {
  if (event.type === 'message') return { ...event, text: redactDevelopmentText(event.text, knownSecretValues) };
  if (event.type === 'diagnostic') return { ...event, message: redactDevelopmentText(event.message, knownSecretValues) };
  if (event.type === 'plan') return event;
  return redactDevelopmentValue(event, knownSecretValues) as DevelopmentEvent;
}

class DevelopmentAuthorizationError extends Error {}
function authorizePortal(request: IncomingMessage, origins: ReadonlySet<string>, token: string): void {
  const authorization = request.headers.authorization;
  const cookies = parseCookies(request.headers.cookie);
  if (authorization !== `Bearer ${token}` && cookies.archimancy_dev !== token) throw new DevelopmentAuthorizationError('Development daemon capability is absent or invalid.');
  assertOrigin(request, origins);
  if (request.method !== 'GET' && request.headers['x-archimancy-csrf'] !== '1') throw new DevelopmentAuthorizationError('Development mutation requires its same-origin CSRF header.');
}
function authorizeBridge(request: IncomingMessage, origins: ReadonlySet<string>, token: string, usedNonces: Set<string>): void {
  assertOrigin(request, origins);
  if (request.headers['x-archimancy-bridge'] !== token) throw new DevelopmentAuthorizationError('Development toolbar bridge capability is absent or invalid.');
  const nonce = request.headers['x-archimancy-bridge-nonce'];
  if (typeof nonce !== 'string' || !/^[A-Za-z0-9_-]{16,128}$/u.test(nonce) || usedNonces.has(nonce)) throw new DevelopmentAuthorizationError('Development toolbar selection nonce is absent, invalid, or replayed.');
  usedNonces.add(nonce);
  if (usedNonces.size > 10_000) usedNonces.delete(usedNonces.values().next().value as string);
}
function authorizeBridgePreflight(request: IncomingMessage, origins: ReadonlySet<string>, method: 'GET' | 'POST'): void {
  assertOrigin(request, origins);
  const requestedMethod = request.headers['access-control-request-method'];
  const requestedHeaders = request.headers['access-control-request-headers']?.toLowerCase().split(',').map((value) => value.trim()) ?? [];
  if (requestedMethod !== method) throw new DevelopmentAuthorizationError('Development toolbar preflight requested an unsupported method.');
  const requiredHeaders = method === 'POST'
    ? ['content-type', 'x-archimancy-bridge', 'x-archimancy-bridge-nonce']
    : ['x-archimancy-bridge', 'x-archimancy-bridge-nonce'];
  if (!requiredHeaders.every((header) => requestedHeaders.includes(header))) {
    throw new DevelopmentAuthorizationError('Development toolbar preflight omitted required capability headers.');
  }
}
function bridgeCors(response: ServerResponse, request: IncomingMessage): void {
  const origin = request.headers.origin;
  if (origin) response.setHeader('access-control-allow-origin', origin);
  response.setHeader('access-control-allow-methods', 'GET, POST, OPTIONS');
  response.setHeader('access-control-allow-headers', 'content-type, x-archimancy-bridge, x-archimancy-bridge-nonce');
  response.setHeader('access-control-max-age', '600');
  response.setHeader('vary', 'origin');
}
function assertOrigin(request: IncomingMessage, origins: ReadonlySet<string>): void {
  const origin = request.headers.origin;
  if (origin !== undefined && !origins.has(origin)) throw new DevelopmentAuthorizationError(`Origin ${origin} is not admitted for this development daemon.`);
  if (request.headers['sec-fetch-site'] === 'cross-site') throw new DevelopmentAuthorizationError('Cross-site development requests are forbidden.');
}
function assertLoopbackHost(request: IncomingMessage, origin: string): void {
  const expectedPort = new URL(origin).port;
  const host = request.headers.host?.toLowerCase();
  if (host !== `127.0.0.1:${expectedPort}` && host !== `localhost:${expectedPort}`) throw new DevelopmentAuthorizationError('Development daemon rejects non-loopback Host headers.');
}
function parseCookies(header: string | undefined): Record<string, string> { return Object.fromEntries((header ?? '').split(';').flatMap((part) => { const index = part.indexOf('='); return index < 1 ? [] : [[part.slice(0, index).trim(), part.slice(index + 1).trim()]]; })); }
async function body<T>(request: IncomingMessage): Promise<T> { const chunks: Buffer[] = []; let size = 0; for await (const chunk of request) { const value = Buffer.from(chunk); size += value.length; if (size > 256 * 1024) throw new SyntaxError('Development request body exceeds 256KiB.'); chunks.push(value); } const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8')); if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new SyntaxError('Development request body must be an object.'); return parsed as T; }
function harden(response: ServerResponse, nonce: string): void { response.setHeader('cache-control', 'no-store'); response.setHeader('content-security-policy', `default-src 'self'; script-src 'nonce-${nonce}'; style-src 'unsafe-inline'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'`); response.setHeader('x-content-type-options', 'nosniff'); response.setHeader('x-frame-options', 'DENY'); response.setHeader('referrer-policy', 'no-referrer'); response.setHeader('cross-origin-resource-policy', 'same-origin'); }
function json(response: ServerResponse, status: number, value: unknown): void { if (response.headersSent) return; response.statusCode = status; response.setHeader('content-type', 'application/json; charset=utf-8'); response.end(JSON.stringify(value)); }
function html(response: ServerResponse, value: string): void { response.statusCode = 200; response.setHeader('content-type', 'text/html; charset=utf-8'); response.end(value); }
