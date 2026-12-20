import { mkdtemp, rm } from 'node:fs/promises';
import { createServer as createNetServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createServer } from 'vite';
import { describe, expect, it } from 'vitest';
import { localDevelopmentListener } from '../src/local-development-listener.js';

const binding = (port: number) => ({ ARCHIMANCY_LOCAL_URL: `http://127.0.0.1:${port}`, HOST: '127.0.0.1', PORT: String(port) });

it('leaves standalone Vite configuration alone and validates supervised listener agreement', () => {
  expect(localDevelopmentListener({ HOST: 'other', PORT: '3000' })).toBeUndefined();
  expect(localDevelopmentListener(binding(45678))).toEqual({ host: '127.0.0.1', port: 45678, strictPort: true });
  for (const change of [
    { HOST: undefined }, { HOST: '0.0.0.0' }, { PORT: '0' }, { PORT: '65536' }, { PORT: '45679' },
    { ARCHIMANCY_LOCAL_URL: 'invalid' }, { ARCHIMANCY_LOCAL_URL: 'http://localhost:45678' },
    { ARCHIMANCY_LOCAL_URL: 'http://127.0.0.1:45678/path' },
    { ARCHIMANCY_LOCAL_URL: 'http://user:private@127.0.0.1:45678' },
    { ARCHIMANCY_LOCAL_URL: 'http://127.0.0.1:45678?value=private' },
  ]) expect(() => localDevelopmentListener({ ...binding(45678), ...change })).toThrow('Invalid supervised Archimancy development listener binding.');
});

describe('supervised Vite listener', () => {
  it('binds the allocated IPv4 address and rejects an occupied port without fallback', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-vite-listener-'));
    const allocator = createNetServer();
    let server: Awaited<ReturnType<typeof createServer>> | undefined;
    let collision: Awaited<ReturnType<typeof createServer>> | undefined;
    try {
      await new Promise<void>((resolve, reject) => { allocator.once('error', reject); allocator.listen(0, '127.0.0.1', resolve); });
      const address = allocator.address();
      if (!address || typeof address === 'string') throw new Error('Missing owned listener port');
      const port = address.port;
      await new Promise<void>((resolve, reject) => allocator.close(error => error ? reject(error) : resolve()));
      const listener = localDevelopmentListener(binding(port));
      if (!listener) throw new Error('Missing supervised listener configuration');
      const configuration = {
        // typecast: Keep disabled config/env loading and silent logging as explicit Vite option literals.
        root, configFile: false as const, envFile: false as const, logLevel: 'silent' as const,
        server: listener, optimizeDeps: { noDiscovery: true },
      };
      server = await createServer(configuration);
      await server.listen();
      expect(server.httpServer?.address()).toMatchObject({ address: '127.0.0.1', family: 'IPv4', port });
      const response = await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(5000) });
      expect(response.status).toBe(404);
      collision = await createServer(configuration);
      await expect(collision.listen()).rejects.toThrow(/already in use/);
    } finally {
      await collision?.close();
      await server?.close();
      if (allocator.listening) await new Promise<void>(resolve => allocator.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  }, 15_000);
});
