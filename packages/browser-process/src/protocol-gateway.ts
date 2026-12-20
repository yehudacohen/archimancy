import { randomBytes } from 'node:crypto';
import { createServer } from 'node:http';
import type { BrowserEngineConnection } from '@archimancy/browser';
import { WebSocket, WebSocketServer } from 'ws';
import type { originCdpProfile } from './profile-cdp.js';
import { trackGatewayServer } from './server-lifetime.js';

const maximumMessageBytes = 2_097_152;
const automationMethods = new Set(['Runtime.evaluate', 'Page.addScriptToEvaluateOnNewDocument']);
const profileSetupMethods = new Set(['Target.createBrowserContext', 'Target.createTarget', 'Target.attachToTarget']);
const sessionMethods = new Set([
  'Browser.getVersion', 'Target.createBrowserContext', 'Target.createTarget', 'Target.attachToTarget', 'Target.disposeBrowserContext',
  'Page.enable', 'Page.navigate', 'Page.reload', 'Page.getNavigationHistory', 'Page.navigateToHistoryEntry',
  'Page.startScreencast', 'Page.stopScreencast', 'Page.screencastFrameAck',
  'Input.dispatchMouseEvent', 'Input.dispatchKeyEvent', 'Input.insertText',
  // Reading a page's own request and response bodies is read-only and stays inside the session.
  'Network.enable', 'Network.getResponseBody', 'Network.getRequestPostData', 'Fetch.enable', 'Fetch.continueRequest', 'Fetch.continueResponse', 'Fetch.failRequest',
]);

/** The client resolves an expiring gateway address and never sees the process endpoint. */
export async function openCdpGateway(upstream: URL, expiresAt: number, scripts: 'none' | 'automation',
  retained?: ReturnType<typeof originCdpProfile>, keepContext = false, headers?: Readonly<Record<string, string>>): Promise<BrowserEngineConnection> {
  const profile = retained?.();
  const route = `/${randomBytes(24).toString('base64url')}`;
  const socketServer = new WebSocketServer({ noServer: true, maxPayload: maximumMessageBytes });
  const server = createServer((_request, response) => response.writeHead(404).end());
  const lifetime = trackGatewayServer(server);
  let claimed = false;
  let closed = false;
  let browser: WebSocket | undefined;
  let captureProfile: (() => Promise<Uint8Array>) | undefined;
  server.on('upgrade', (request, socket, head) => {
    if (closed || claimed || Date.now() >= expiresAt || request.url !== route || request.headers.origin) {
      socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
      return;
    }
    socketServer.handleUpgrade(request, socket, head, client => {
      claimed = true;
      const connection = new WebSocket(upstream, { maxPayload: maximumMessageBytes, handshakeTimeout: 3_000, ...(headers ? { headers } : {}) });
      browser = connection;
      const commands = new Map<number, { finish(reply?: Record<string, unknown>): void }>();
      const setup = new Map<number, string>();
      let sequence = 0;
      const send = (method: string, params: object, sessionId?: string) => new Promise<Record<string, unknown>>((resolve, reject) => {
        if (closed || connection.readyState !== WebSocket.OPEN || Date.now() >= expiresAt) {
          reject(new Error('The browser profile lease is unavailable.'));
          return;
        }
        const id = --sequence;
        const timer = setTimeout(() => commands.get(id)?.finish(), 3_000);
        commands.set(id, { finish(reply) {
          clearTimeout(timer);
          commands.delete(id);
          if (reply) resolve(reply); else reject(new Error('The browser profile protocol command failed.'));
        } });
        connection.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      });
      if (profile) captureProfile = () => profile.capture(send);
      const closePair = () => {
        captureProfile = undefined;
        for (const command of commands.values()) command.finish();
        connection.terminate();
        client.terminate();
      };
      client.on('close', closePair);
      client.on('error', closePair);
      connection.on('close', closePair);
      connection.on('error', closePair);
      connection.on('message', (data, isBinary) => {
        if (isBinary || client.bufferedAmount > maximumMessageBytes) return closePair();
        const forward = () => {
          if (client.readyState === WebSocket.OPEN) client.send(data, { binary: false });
        };
        if (!profile) return forward();
        let reply: { id?: number; result?: Record<string, unknown>; error?: unknown };
        try { reply = JSON.parse(data.toString()); } catch { return closePair(); }
        if (reply.id !== undefined && reply.id < 0) {
          commands.get(reply.id)?.finish(reply.error ? undefined : reply.result);
          return;
        }
        const method = reply.id === undefined ? undefined : setup.get(reply.id);
        if (!method) return forward();
        if (reply.error) { setup.clear(); return forward(); }
        void profile.attach(method, reply.result, send).then(() => {
          setup.clear();
          forward();
        }, closePair);
      });
      const pending: string[] = [];
      let pendingBytes = 0;
      connection.on('open', () => {
        for (const message of pending) connection.send(message);
        pending.length = 0;
      });
      client.on('message', (data, isBinary) => {
        if (isBinary || closed || Date.now() >= expiresAt || connection.bufferedAmount > maximumMessageBytes) return closePair();
        let payload = data.toString();
        let message: unknown;
        try { message = JSON.parse(payload); } catch { return closePair(); }
        if (!message || typeof message !== 'object' || Array.isArray(message)) return closePair();
        const id = Reflect.get(message, 'id');
        const method = Reflect.get(message, 'method');
        if (typeof id !== 'number' || !Number.isSafeInteger(id) || id < 0 || typeof method !== 'string') return closePair();
        const params = Reflect.get(message, 'params');
        const preparing = profile && profileSetupMethods.has(method);
        if (!permits(method, params, scripts) || profile && (!profile.permits(method, params) || preparing && setup.size > 0)) {
          client.send(JSON.stringify({ id, error: { code: -32_000, message: 'Browser command refused by lease policy.' } }));
          return;
        }
        const previous = profile?.previousResult(method);
        if (previous) {
          client.send(JSON.stringify({ id, result: previous }));
          return;
        }
        if (keepContext && method === 'Target.createBrowserContext') {
          payload = JSON.stringify({ id, method, params: { disposeOnDetach: false } });
        }
        if (preparing) setup.set(id, method);
        if (connection.readyState === WebSocket.OPEN) connection.send(payload);
        else if (connection.readyState === WebSocket.CONNECTING) {
          pendingBytes += Buffer.byteLength(payload);
          if (pendingBytes > maximumMessageBytes) return closePair();
          pending.push(payload);
        }
      });
    });
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Browser protocol gateway did not bind a TCP port.');
  return {
    async useEndpoint(use) {
      if (closed || claimed || Date.now() >= expiresAt) throw new Error('Browser protocol lease is unavailable.');
      return use(`ws://127.0.0.1:${address.port}${route}`);
    },
    ...(profile ? { async captureProfile() {
      if (!captureProfile) throw new Error('The browser profile connection is unavailable.');
      return captureProfile();
    } } : {}),
    async close() {
      if (closed) return;
      closed = true;
      browser?.terminate();
      for (const client of socketServer.clients) client.terminate();
      socketServer.close();
      await lifetime.close();
    },
  };
}

function permits(method: string, params: unknown, scripts: 'none' | 'automation'): boolean {
  if (automationMethods.has(method)) return scripts === 'automation';
  if (!sessionMethods.has(method)) return false;
  if (method === 'Target.createBrowserContext') {
    return params === undefined || (!!params && typeof params === 'object' && !Array.isArray(params)
      && Object.keys(params).every(key => key === 'disposeOnDetach'));
  }
  if (method !== 'Page.navigate' && method !== 'Target.createTarget') return true;
  const destination = params && typeof params === 'object' ? Reflect.get(params, 'url') : undefined;
  if (destination === 'about:blank') return true;
  if (typeof destination !== 'string') return false;
  const url = URL.parse(destination);
  return !!url && (url.protocol === 'http:' || url.protocol === 'https:') && !url.username && !url.password;
}
