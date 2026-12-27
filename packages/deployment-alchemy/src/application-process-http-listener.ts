import { createServer, request, type IncomingHttpHeaders, type Server } from 'node:http';
import { createServer as createReservation, type Server as TcpServer } from 'node:net';

export const listenerCheckEnvironmentName = 'ARCHIMANCY_LOCAL_LISTENER_CHECK';
export const listenerCheckHeaderName = 'x-archimancy-local-listener-check';

function listen(server: Server | TcpServer, port: number): Promise<number> {
  return new Promise((resolve, reject) => {
    const failure = () => reject(new Error('LOCAL_APPLICATION_PROCESS_LISTENER_UNAVAILABLE'));
    server.once('error', failure);
    server.listen(port, '127.0.0.1', () => {
      server.removeListener('error', failure);
      const address = server.address();
      if (!address || typeof address === 'string') return failure();
      resolve(address.port);
    });
  });
}

function close(server: Server | TcpServer): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close(cause => {
      if (cause && Reflect.get(cause, 'code') !== 'ERR_SERVER_NOT_RUNNING') {
        reject(new Error('LOCAL_APPLICATION_PROCESS_LISTENER_CLOSE_FAILED'));
      } else resolve();
    });
  });
}

function endToEndHeaders(headers: IncomingHttpHeaders): IncomingHttpHeaders {
  const copied = { ...headers };
  const nominated = typeof copied.connection === 'string' ? copied.connection.split(',') : [];
  for (const name of ['connection', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'proxy-authenticate',
    'te', 'trailer', 'transfer-encoding', 'upgrade', listenerCheckHeaderName, ...nominated.map(value => value.trim().toLowerCase())]) {
    delete copied[name];
  }
  return copied;
}

/** This endpoint belongs to the application lifetime. Each HTTP request pins
 * the current backend until its body and response finish. */
export async function openApplicationProcessHttpListener(port: number) {
  let current: number | undefined;
  const active = new Map<number, { count: number; idle: Promise<void>; complete(): void }>();
  const server = createServer((incoming, outgoing) => {
    const destination = current;
    if (destination === undefined) {
      outgoing.writeHead(503).end();
      return;
    }
    let streamed = active.get(destination);
    if (!streamed) {
      let complete!: () => void;
      const idle = new Promise<void>(resolve => { complete = resolve; });
      streamed = { count: 0, idle, complete };
      active.set(destination, streamed);
    }
    const requests = streamed;
    requests.count++;
    const upstream = request({ hostname: '127.0.0.1', port: destination, path: incoming.url,
      method: incoming.method, headers: endToEndHeaders(incoming.headers), agent: false }, response => {
      response.on('error', () => outgoing.destroy());
      outgoing.writeHead(response.statusCode ?? 502, endToEndHeaders(response.headers));
      response.pipe(outgoing);
    });
    upstream.on('error', () => {
      if (outgoing.destroyed) return;
      if (outgoing.headersSent) outgoing.destroy();
      else outgoing.writeHead(502).end();
    });
    incoming.on('error', () => upstream.destroy());
    outgoing.on('close', () => {
      upstream.destroy();
      if (--requests.count === 0) {
        active.delete(destination);
        requests.complete();
      }
    });
    incoming.pipe(upstream);
  });
  await listen(server, port);
  return {
    routeTo(privatePort: number) {
      if (!Number.isSafeInteger(privatePort) || privatePort < 1 || privatePort > 65535 || privatePort === port) {
        throw new Error('LOCAL_APPLICATION_PROCESS_LISTENER_TARGET_INVALID');
      }
      current = privatePort;
    },
    detach(privatePort: number) {
      if (current === privatePort) current = undefined;
    },
    async drain(privatePort: number, deadline: number) {
      const requests = active.get(privatePort);
      if (!requests || deadline <= Date.now()) return;
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        await Promise.race([requests.idle, new Promise<void>(resolve => { timer = setTimeout(resolve, deadline - Date.now()); })]);
      } finally { clearTimeout(timer); }
    },
    close() {
      const joined = close(server);
      server.closeAllConnections();
      return joined;
    },
  };
}

const recentPortCooldownMs = 10_000;
const maxRecentPorts = 512;
const maxAllocationAttempts = 32;
const recentPorts = new Map<number, number>();

export async function allocateApplicationProcessHttpPort(): Promise<number> {
  const now = Date.now();
  for (const [port, expiresAt] of recentPorts) {
    if (expiresAt <= now) recentPorts.delete(port);
  }
  const held: TcpServer[] = [];
  try {
    let fallback: number | undefined;
    for (let attempt = 0; attempt < maxAllocationAttempts; attempt += 1) {
      const reservation = createReservation();
      held.push(reservation);
      const port = await listen(reservation, 0);
      fallback = port;
      if (!recentPorts.has(port)) {
        if (recentPorts.size >= maxRecentPorts) {
          const oldest = recentPorts.keys().next().value;
          if (oldest !== undefined) recentPorts.delete(oldest);
        }
        recentPorts.set(port, now + recentPortCooldownMs);
        return port;
      }
    }
    if (fallback === undefined) throw new Error('LOCAL_APPLICATION_PROCESS_LISTENER_UNAVAILABLE');
    return fallback;
  } finally {
    await Promise.all(held.map(server => close(server)));
  }
}
