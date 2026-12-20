import { createServer, type IncomingMessage, type Server } from 'node:http';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterEach, describe, expect, it } from 'vitest';
import { archimancyDevelopmentApplicationOrigin, createArchimancyForwardingGateway } from '../src/server.js';
import { archimancyStart } from '../src/vite.js';

const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise(done => server.close(done))));
});

async function upstream(handler: (request: IncomingMessage, body: string) => { status: number; headers: Record<string, string | string[]>; body?: Buffer | string }): Promise<string> {
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on('data', chunk => chunks.push(chunk));
    request.on('end', () => {
      const reply = handler(request, Buffer.concat(chunks).toString('utf8'));
      response.writeHead(reply.status, reply.headers);
      response.end(reply.body);
    });
  });
  servers.push(server);
  await new Promise<void>(done => server.listen(0, '127.0.0.1', done));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('no port');
  return `http://127.0.0.1:${address.port}`;
}

describe('development forwarding to a running application', () => {
  it('accepts only bare loopback http origins', () => {
    expect(archimancyDevelopmentApplicationOrigin('http://127.0.0.1:4100/')).toBe('http://127.0.0.1:4100');
    expect(archimancyDevelopmentApplicationOrigin('http://localhost:4100')).toBe('http://localhost:4100');
    for (const value of ['https://127.0.0.1:4100', 'http://example.test:4100', 'http://127.0.0.1:4100/app', 'http://u:p@127.0.0.1:4100', 'http://127.0.0.1:4100/?a=1', 'not a url']) {
      expect(() => archimancyDevelopmentApplicationOrigin(value), value).toThrow('ARCHIMANCY_DEV_APPLICATION_ORIGIN_INVALID');
    }
  });

  it('forwards method, path, body and cookies, and rewrites origins both ways', async () => {
    let seen: Record<string, string | undefined> = {};
    const origin = await upstream((request, body) => {
      seen = { method: request.method, url: request.url, origin: String(request.headers.origin), referer: String(request.headers.referer),
        contentLength: String(request.headers['content-length']), transferEncoding: String(request.headers['transfer-encoding']),
        cookie: String(request.headers.cookie), host: String(request.headers.host), forwardedHost: String(request.headers['x-forwarded-host']), body };
      return { status: 303, headers: { location: `http://127.0.0.1:${new URL(`http://${request.headers.host}`).port}/after?x=1`,
        'set-cookie': ['a=1; Path=/; HttpOnly', 'b=2; Path=/'] }, body: '' };
    });
    const gateway = createArchimancyForwardingGateway({ origin });
    const response = await gateway.handle(new Request('http://127.0.0.1:3000/__archimancy/v1/commands/run?trace=1', {
      method: 'POST',
      headers: { origin: 'http://127.0.0.1:3000', referer: 'http://127.0.0.1:3000/app/page', cookie: 'session=opaque', 'content-type': 'application/json' },
      body: JSON.stringify({ input: 1 }),
    }));
    expect(seen).toEqual({ method: 'POST', url: '/__archimancy/v1/commands/run?trace=1', origin, referer: `${origin}/app/page`,
      // a sized body, never chunked: the application host refuses chunked request bodies
      contentLength: '11', transferEncoding: 'undefined',
      cookie: 'session=opaque', host: new URL(origin).host, forwardedHost: '127.0.0.1:3000', body: '{"input":1}' });
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('http://127.0.0.1:3000/after?x=1');
    expect(response.headers.getSetCookie()).toEqual(['a=1; Path=/; HttpOnly', 'b=2; Path=/']);
  });

  it('returns a decoded body without the stale encoding and length', async () => {
    const origin = await upstream(() => ({ status: 200, headers: { 'content-type': 'application/json', 'content-encoding': 'gzip' }, body: gzipSync('{"ok":true}') }));
    const response = await createArchimancyForwardingGateway({ origin }).handle(new Request('http://127.0.0.1:3000/__archimancy/v1/queries/q'));
    expect(response.headers.get('content-encoding')).toBeNull();
    expect(await response.json()).toEqual({ ok: true });
  });

  it('generates forwarding Nitro adapters only for a development server with an origin', async () => {
    const root = await mkdtemp(join(tmpdir(), 'archimancy-start-forwarding-'));
    try {
      await mkdir(join(root, '.archimancy/generated'), { recursive: true });
      await writeFile(join(root, '.archimancy/generated/gateway.generated.ts'), 'export const gateway = {};\n');
      await writeFile(join(root, '.archimancy/generated/http-routing.generated.ts'), 'export const hasApplicationHttpRoute = () => false;\n');
      const run = async (command: 'serve' | 'build') => {
        const plugins = archimancyStart({ application: 'src/application.ts', developmentApplicationOrigin: 'http://127.0.0.1:4100' }).flat().filter(Boolean);
        const adapter = plugins.find(plugin => plugin && typeof plugin === 'object' && Reflect.get(plugin, 'name') === '@archimancy/tanstack-start-fetch-adapter');
        if (!adapter || typeof adapter !== 'object') throw new Error('adapter plugin missing');
        Reflect.get(adapter, 'config').call(adapter, {}, { command, mode: 'development' });
        await Reflect.get(adapter, 'configResolved').call(adapter, { root });
        return {
          handler: await readFile(join(root, '.archimancy/generated/nitro-handler.generated.ts'), 'utf8'),
          plugin: await readFile(join(root, '.archimancy/generated/nitro-plugin.generated.ts'), 'utf8'),
          reads: await readFile(join(root, '.archimancy/generated/nitro-read-middleware.generated.ts'), 'utf8'),
        };
      };
      const served = await run('serve');
      for (const file of Object.values(served)) expect(file).toContain("from './forwarding-gateway.generated.js'");
      const forwarding = await readFile(join(root, '.archimancy/generated/forwarding-gateway.generated.ts'), 'utf8');
      expect(forwarding).toContain('createArchimancyForwardingGateway({ origin: "http://127.0.0.1:4100" })');
      expect(forwarding).toContain("export { hasApplicationHttpRoute } from './http-routing.generated.js';");
      const built = await run('build');
      for (const file of Object.values(built)) expect(file).toContain("from './gateway.generated.js'");
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});
