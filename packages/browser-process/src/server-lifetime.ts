import type { Server } from 'node:http';
import type { Socket } from 'node:net';

/**
 * Tracks every socket a gateway server accepts, including ones handed over by
 * `upgrade` or `connect`, so closing ends them all and returns once each has
 * closed. Close never waits on the server's own close callback, which some
 * runtimes hold open for handed-over sockets after they are destroyed.
 */
export function trackGatewayServer(server: Server): { close(): Promise<void> } {
  const sockets = new Set<Socket>();
  server.on('connection', (socket: Socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  return {
    async close() {
      const closing = [...sockets].map(socket => socket.destroyed && socket.closed
        ? Promise.resolve()
        : new Promise<void>(resolve => socket.once('close', () => resolve())));
      server.close();
      server.closeAllConnections();
      for (const socket of sockets) socket.destroy();
      await Promise.all(closing);
    },
  };
}
