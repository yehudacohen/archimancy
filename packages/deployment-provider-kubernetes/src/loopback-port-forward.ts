import { once } from 'node:events';
import { createServer, type Socket } from 'node:net';
import { PassThrough } from 'node:stream';
import { type KubeConfig, PortForward } from '@kubernetes/client-node';

/** Forward one selected Pod port on loopback for the lifetime of a client. */
export async function openApplicationKubernetesLoopbackPortForward(options: {
  readonly kubeConfig: KubeConfig;
  readonly namespace: string;
  readonly pod: string;
  readonly port: number;
}): Promise<{ readonly port: number; close(): Promise<void> }> {
  const forward = new PortForward(options.kubeConfig);
  const sockets = new Set<Socket>();
  const server = createServer(socket => {
    sockets.add(socket);
    socket.on('error', () => socket.destroy());
    socket.once('close', () => sockets.delete(socket));
    const errors = new PassThrough();
    errors.on('data', () => socket.destroy());
    void forward.portForward(options.namespace, options.pod, [options.port], socket, errors, socket).then(connection => {
      const close = () => (typeof connection === 'function' ? connection() : connection)?.close();
      if (socket.destroyed) close();
      else socket.once('close', close);
    }).catch(() => socket.destroy());
  });
  const listening = once(server, 'listening');
  server.listen(0, '127.0.0.1');
  await listening;
  const address = server.address();
  if (!address || typeof address === 'string') {
    server.close();
    throw new Error('KUBERNETES_LOOPBACK_PORT_FORWARD_UNAVAILABLE');
  }
  return {
    port: address.port,
    async close() {
      if (!server.listening) return;
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolve, reject) => {
        server.close(error => error ? reject(error) : resolve());
      });
    },
  };
}
