import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, createDeterministicApplicationActorRuntime, installApplicationActorRuntimeResolver, type } from '@archimancy/archimancy';
import { type BrowserCdpSession, type BrowserEngineProvider, browserActor, ProcessActorRuntime, recordBrowserNetwork } from '@archimancy/browser';
import { createLocalBrowserFixtureEgress, localChromiumBrowserEngine, localMoliBrowserEngine } from '@archimancy/browser-process';
import { createLocalProcessActorRuntime } from '@archimancy/runtime/process-actor-runtime-local';
import { describe, expect, it, vi } from 'vitest';

const enabled = process.env.ARCHIMANCY_E2E_BROWSER_ACTORS === '1';
const origin = 'http://catalog.test';

// A page's own script calls a JSON endpoint; both real engines record that exchange, redacted, through the lease.
describe.skipIf(!enabled)('browser network recording conformance', () => {
  it('records the page\'s own JSON request and reports the engine\'s shipped User-Agent', async () => {
    const seen: string[] = [];
    const source = createServer((request, response) => {
      seen.push(`${request.url} ${request.headers['user-agent'] ?? ''}`);
      if (request.url?.startsWith('/api/items')) {
        response.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'visit=1' }).end(JSON.stringify({ items: [{ id: 'one' }], next: null }));
      } else {
        response.writeHead(200, { 'content-type': 'text/html' })
          .end('<!doctype html><article></article><script>fetch("/api/items?page=1&token=t0").then(r => r.json()).then(j => { document.querySelector("article").textContent = j.items[0].id; });</script>');
      }
    });
    await new Promise<void>((resolve, reject) => { source.once('error', reject); source.listen(0, '127.0.0.1', resolve); });
    const root = await mkdtemp(join(tmpdir(), 'browser-network-recording-'));
    const host = createLocalProcessActorRuntime({ root });
    const runtime = createDeterministicApplicationActorRuntime();
    const uninstall = installApplicationActorRuntimeResolver(() => runtime);
    vi.stubEnv('ARCHIMANCY_PROFILE_VARIANT', 'local');
    try {
      const address = source.address();
      if (!address || typeof address === 'string') throw new Error('The recording fixture source is unavailable.');
      const egress = createLocalBrowserFixtureEgress([{ origin, loopbackPort: address.port }]);
      const grant = { policy: 'read-public-catalog.v1', expiresAt: Date.now() + 30_000, destinations: [{ hostname: 'catalog.test', port: 80 }],
        authorize: ({ url }: { readonly url: string }) => new URL(url).origin === origin };
      // Each pinned engine present on this host runs; a host without one of them still proves the others.
      const engines: [string, BrowserEngineProvider][] = [];
      if (process.env.ARCHIMANCY_E2E_MOLI) engines.push(['moli', localMoliBrowserEngine(await artifact(process.env.ARCHIMANCY_E2E_MOLI, '1.1.26'))]);
      if (process.env.ARCHIMANCY_E2E_CHROMIUM) engines.push(['chromium', localChromiumBrowserEngine(await artifact(process.env.ARCHIMANCY_E2E_CHROMIUM, '149'))]);
      if (!engines.length) throw new Error('The pinned browser conformance binaries are required.');
      for (const [kind, engine] of engines) {
        const application = app(`recording-${kind}`, { spec: type({ profile: "'local' | 'external'" }), status: type({}) });
        const capacity = ProcessActorRuntime.named('renderer');
        application.profile(application.installation.spec, 'profile').provide(capacity).local(() => host).external(() => host).exhaustive();
        const actor = application.include(browserActor(`recording-${kind}.v1`, {
          actor: { key: type('string') }, identity: application.serviceIdentity('renderer'), host: capacity, egress, engines: [engine],
        }))('catalog');
        const lease = await actor.connect({ protocol: 'cdp', egress: grant });
        try {
          expect(lease.reference.engine.kind).toBe(kind);
          expect(lease.reference.defaultUserAgent, kind).toMatch(/\S/u);
          const recording = await lease.useEndpoint(endpoint => visit(endpoint));
          const exchange = recording.exchanges.find(item => item.url.startsWith(`${origin}/api/items`));
          expect(exchange, kind).toMatchObject({
            method: 'GET', url: `${origin}/api/items?page=1&token=%5Bredacted%5D`, status: 200, mediaType: 'application/json',
            responseBody: { text: JSON.stringify({ items: [{ id: 'one' }], next: null }), truncated: false, base64: false },
          });
          // Engines differ in whether set-cookie reaches the response event (Chromium reports it separately); either way
          // neither the cookie nor the named parameter's value leaves the recorder.
          expect([undefined, '[redacted]'], kind).toContain(exchange?.responseHeaders?.['set-cookie']);
          expect(JSON.stringify(recording), kind).not.toMatch(/visit=1|token=t0/u);
          // The visit itself presented the identity the lease reports: the engine's own, not one the application wrote.
          expect(seen.some(line => line.startsWith('/ ') && line.endsWith(` ${lease.reference.defaultUserAgent}`)), kind).toBe(true);
        } finally {
          await lease.close();
        }
      }
    } finally {
      vi.unstubAllEnvs();
      uninstall();
      await host.close();
      source.closeAllConnections();
      await new Promise<void>(resolve => source.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);
});

/** Drives one page over the lease: attaches, starts recording, navigates, waits for the page's script, then stops. */
async function visit(address: string) {
  const socket = new WebSocket(address);
  await new Promise<void>((resolve, reject) => {
    socket.addEventListener('open', () => resolve(), { once: true });
    socket.addEventListener('error', () => reject(new Error('The browser lease could not connect.')), { once: true });
  });
  let nextId = 0;
  let sessionId: string | undefined;
  const listeners = new Map<string, Set<(params: unknown) => void>>();
  const replies = new Map<number, (reply: Record<string, unknown>) => void>();
  socket.addEventListener('message', message => {
    // typecast: a CDP message is a JSON object; its members are checked before use.
    const data = JSON.parse(String(message.data)) as Record<string, unknown>;
    if (typeof data.id === 'number') replies.get(data.id)?.(data);
    else if (typeof data.method === 'string' && data.sessionId === sessionId) for (const listener of listeners.get(data.method) ?? []) listener(data.params);
  });
  const call = (method: string, params: object = {}, session?: string) => new Promise<Record<string, unknown>>((resolve, reject) => {
    const id = ++nextId;
    const timer = setTimeout(() => reject(new Error(`Browser command ${method} timed out.`)), 4_000);
    replies.set(id, reply => { clearTimeout(timer); replies.delete(id); resolve(reply); });
    socket.send(JSON.stringify({ id, method, params, ...(session ? { sessionId: session } : {}) }));
  });
  try {
    const created = await call('Target.createTarget', { url: 'about:blank' });
    const targetId = field(created.result, 'targetId');
    const attached = await call('Target.attachToTarget', { targetId, flatten: true });
    sessionId = field(attached.result, 'sessionId');
    if (!sessionId) throw new Error('The browser did not attach the fixture target.');
    const page = sessionId;
    const session: BrowserCdpSession = {
      send: async (method, params) => (await call(method, params ?? {}, page)).result,
      on(event, listener) {
        const set = listeners.get(event) ?? new Set();
        set.add(listener);
        listeners.set(event, set);
        return () => set.delete(listener);
      },
    };
    const recorder = await recordBrowserNetwork(session, { redactParameters: ['token'] });
    await call('Page.navigate', { url: `${origin}/` }, page);
    for (let attempt = 0; attempt < 60; attempt++) {
      await new Promise(resolve => setTimeout(resolve, 100));
      const partial = await recorder.snapshot();
      if (partial.exchanges.some(item => item.responseBody)) break;
    }
    return await recorder.stop();
  } finally {
    socket.close();
  }
}

/** A string member of a CDP result object, read without asserting the result's shape. */
function field(result: unknown, name: string): string | undefined {
  const value = result && typeof result === 'object' ? Reflect.get(result, name) : undefined;
  return typeof value === 'string' ? value : undefined;
}

async function artifact(executable: string | undefined, version: string) {
  if (!executable) throw new Error('The pinned browser conformance binaries are required.');
  const hash = createHash('sha256');
  for await (const data of createReadStream(executable)) hash.update(data);
  return { executable, version, artifactDigest: `sha256:${hash.digest('hex')}` as const };
}
