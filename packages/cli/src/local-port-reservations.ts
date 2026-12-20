import { randomInt } from 'node:crypto';
import { createServer, type Server } from 'node:net';

class LocalPortConflict extends Error {}

// Keep new service listeners below the default Linux (32768+) and macOS/Windows
// (49152+) outbound ephemeral ranges. Docker may run in another network namespace;
// a host port-0 allocation cannot reserve that namespace's outbound source port.
const defaultServiceRange: readonly [number, number] = [20_000, 29_999];

/** Supervisor-owned listeners retained until the corresponding workload binds. */
export class LocalPortReservations {
  private readonly listeners = new Map<number, Server>();

  constructor(private readonly range: readonly [number, number] = defaultServiceRange) {
    if (!Number.isInteger(range[0]) || !Number.isInteger(range[1])
      || range[0] < 1024 || range[1] > 65535 || range[0] > range[1]) {
      throw new Error('Invalid local service port range.');
    }
  }

  async allocate(): Promise<number> {
    const firstServicePort = this.range[0];
    const servicePortCount = this.range[1] - firstServicePort + 1;
    const offset = randomInt(servicePortCount);
    for (let attempt = 0; attempt < servicePortCount; attempt++) {
      const port = firstServicePort + ((offset + attempt) % servicePortCount);
      try { return await this.listen(port); }
      catch (cause) { if (!(cause instanceof LocalPortConflict)) throw cause; }
    }
    throw new Error(`Local supervisor could not reserve a service port in ${this.range[0]}–${this.range[1]}.`);
  }

  async reserve(ports: readonly number[]): Promise<void> {
    for (const port of new Set(ports)) {
      if (!this.listeners.has(port)) await this.listen(port);
    }
  }

  async release(ports: readonly number[]): Promise<void> {
    for (const port of new Set(ports)) {
      const server = this.listeners.get(port);
      if (!server) continue;
      this.listeners.delete(port);
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    }
  }

  async close(): Promise<void> {
    await this.release([...this.listeners.keys()]);
  }

  private async listen(port: number): Promise<number> {
    const server = createServer(socket => socket.destroy());
    try {
      await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(port, '127.0.0.1', () => resolve());
      });
      const address = server.address();
      if (!address || typeof address === 'string') throw new Error('Missing local port reservation address.');
      server.unref();
      this.listeners.set(address.port, server);
      return address.port;
    } catch (cause) {
      server.close();
      const message = `Local port ${port} is unavailable; refusing to change the retained endpoint.`;
      if (cause instanceof Error && 'code' in cause && cause.code === 'EADDRINUSE') throw new LocalPortConflict(message);
      throw new Error(message);
    }
  }
}
