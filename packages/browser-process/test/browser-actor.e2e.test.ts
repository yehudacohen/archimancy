import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { app, createDeterministicApplicationActorRuntime, installApplicationActorRuntimeResolver, type } from '@archimancy/archimancy';
import { browserActor, type BrowserEngineProvider, encryptedBrowserProfileCheckpoints, ProcessActorRuntime } from '@archimancy/browser';
import { createLocalBrowserFixtureEgress, localChromiumBrowserEngine, localMoliBrowserEngine } from '@archimancy/browser-process';
import { createLocalProcessActorRuntime } from '@archimancy/runtime/process-actor-runtime-local';
import { describe, expect, it, vi } from 'vitest';

const enabled = process.env.ARCHIMANCY_E2E_BROWSER_ACTORS === '1';
const origin = 'http://reports.test';
const deniedPortOrigin = 'http://reports.test:8080';

// Both real engines run the same rendered fixture through ordinary actor admission.
describe.skipIf(!enabled)('browser actor engine conformance', () => {
  it('defaults to Moli, scopes protocol access, denies a same-origin subresource, and matches Chromium', async () => {
    const hits: string[] = [];
    const source = createServer((request, response) => {
      hits.push(request.url ?? '');
      if (request.url === '/report.js') {
        response.writeHead(200, { 'content-type': 'application/javascript' }).end('document.querySelector("article").textContent = "Itinerary 14:30";');
      } else if (request.url === '/') {
        response.writeHead(200, { 'content-type': 'text/html' }).end(`<!doctype html><script defer src="/report.js"></script><script defer src="/denied.js"></script><script defer src="${deniedPortOrigin}/denied-port.js"></script><article></article>`);
      } else {
        response.writeHead(200, { 'content-type': 'application/javascript' }).end('document.querySelector("article").textContent = "Blocked fact";');
      }
    });
    await new Promise<void>((resolve, reject) => { source.once('error', reject); source.listen(0, '127.0.0.1', resolve); });
    const root = await mkdtemp(join(tmpdir(), 'browser-actor-conformance-'));
    const host = createLocalProcessActorRuntime({ root });
    const runtime = createDeterministicApplicationActorRuntime();
    const uninstall = installApplicationActorRuntimeResolver(() => runtime);
    vi.stubEnv('ARCHIMANCY_PROFILE_VARIANT', 'local');
    try {
      const address = source.address();
      if (!address || typeof address === 'string') throw new Error('The browser conformance source is unavailable.');
      const egress = createLocalBrowserFixtureEgress([origin, deniedPortOrigin].map(origin => ({ origin, loopbackPort: address.port })));
      const moli = localMoliBrowserEngine(await artifact(process.env.ARCHIMANCY_E2E_MOLI, '1.1.26'));
      const chromium = localChromiumBrowserEngine(await artifact(process.env.ARCHIMANCY_E2E_CHROMIUM, '149'));
      const blocked: string[] = [];
      const grant = {
        policy: 'read-public-report.v1',
        expiresAt: Date.now() + 30_000,
        destinations: [{ hostname: 'reports.test', port: 80 }],
        authorize({ url: requested }: { readonly url: string }) {
          const url = new URL(requested);
          if (url.origin === deniedPortOrigin) return true;
          const allowed = url.origin === origin && (url.pathname === '/' || url.pathname === '/report.js');
          if (url.origin === origin && !allowed) blocked.push(url.pathname);
          return allowed;
        },
      };
      const create = (name: string, engines: readonly BrowserEngineProvider[]) => {
        const application = app(name, { spec: type({ profile: "'local' | 'external'" }), status: type({}) });
        const capacity = ProcessActorRuntime.named('renderer');
        application.profile(application.installation.spec, 'profile').provide(capacity)
          .local(() => host).external(() => host).exhaustive();
        return application.include(browserActor(`${name}.v1`, {
          actor: { key: type('string') }, identity: application.serviceIdentity('renderer'), host: capacity,
          egress, engines, scripts: 'automation',
        }));
      };
      const compare = async (name: string, engines: readonly BrowserEngineProvider[]) => {
        const actor = create(name, engines)('report');
        const options = { protocol: 'cdp', egress: grant } as const;
        const lease = await actor.connect(options);
        try {
          await expect(actor.connect(options)).rejects.toThrow(/active lease/u);
          const observed = await lease.useEndpoint(address => readFact(address));
          expect(JSON.stringify(lease).includes('ws://')).toBe(false);
          return { engine: lease.reference.engine.kind, epoch: lease.reference.epoch, ...observed };
        } finally {
          await lease.close();
          await expect(lease.useEndpoint(() => true)).rejects.toThrow(/unavailable/u);
        }
      };
      const defaultResult = await compare('default-browser', [chromium, moli]);
      expect(defaultResult).toEqual({ engine: 'moli', epoch: 1, fact: 'Itinerary 14:30', commandRefused: true });
      expect(await compare('reference-browser', [chromium])).toEqual({ ...defaultResult, engine: 'chromium' });
      const missingMoli = localMoliBrowserEngine({ ...await artifact(process.env.ARCHIMANCY_E2E_MOLI, '1.1.26'), executable: join(root, 'missing-moli') });
      expect(await compare('fallback-browser', [missingMoli, chromium])).toEqual({ ...defaultResult, engine: 'chromium', epoch: 2 });
      const narrowed = create('narrowed-browser', [moli, chromium])('report');
      const options = { protocol: 'cdp', egress: grant, allowedEngines: ['chromium'] } as const;
      await expect(narrowed.connect({ ...options, egress: { ...grant, destinations: [{ hostname: '*.test', port: 80 }] } })).rejects.toThrow(/canonical hostname/u);
      const chromiumLease = await narrowed.connect(options);
      try {
        expect(chromiumLease.reference).toMatchObject({ epoch: 1, engine: { kind: 'chromium' } });
      } finally {
        await chromiumLease.close();
      }
      expect(hits.filter(path => path === '/report.js')).toHaveLength(3);
      expect(hits).not.toContain('/denied.js');
      expect(hits).not.toContain('/denied-port.js');
      expect(blocked.filter(path => path === '/denied.js')).toHaveLength(3);
      expect(await readdir(root)).toEqual([]);
    } finally {
      vi.unstubAllEnvs();
      uninstall();
      await host.close();
      source.closeAllConnections();
      await new Promise<void>(resolve => source.close(() => resolve()));
      await rm(root, { recursive: true, force: true });
    }
  }, 60_000);

  it('reuses the exact context, restores encrypted state after a new process and revokes it', async () => {
    let backgroundRequests = 0;
    const source = createServer((request, response) => {
      const headers = { 'content-type': 'text/html' };
      if (request.url === '/background') {
        backgroundRequests += 1;
        response.writeHead(204).end();
        return;
      }
      if (request.url === '/start') {
        response.writeHead(200, { ...headers, 'set-cookie': 'fixture-session=approved; HttpOnly; Path=/' });
        response.end(`<article></article><script>
          localStorage.setItem('fixture-state', 'retained');
          const call = () => fetch('/background', { cache: 'no-store' }).catch(() => undefined);
          call().then(() => document.querySelector('article').textContent = 'initialized');
          setInterval(call, 25);
        </script>`);
        return;
      }
      const cookie = request.headers.cookie === 'fixture-session=approved';
      response.writeHead(200, headers).end(`<article></article><script>
        document.querySelector('article').textContent = ${cookie} + ':' + localStorage.getItem('fixture-state');
      </script>`);
    });
    await new Promise<void>((resolve, reject) => { source.once('error', reject); source.listen(0, '127.0.0.1', resolve); });
    const root = await mkdtemp(join(tmpdir(), 'browser-profile-conformance-'));
    let host = createLocalProcessActorRuntime({ root });
    const runtime = createDeterministicApplicationActorRuntime();
    const uninstall = installApplicationActorRuntimeResolver(() => runtime);
    vi.stubEnv('ARCHIMANCY_PROFILE_VARIANT', 'local');
    try {
      const address = source.address();
      if (!address || typeof address === 'string') throw new Error('The profile fixture did not bind.');
      const data = new Map<string, Uint8Array>();
      const checkpoints = encryptedBrowserProfileCheckpoints({
        environment: 'fixture-environment',
        key: { use: async run => run(Buffer.alloc(32, 19).toString('base64url')) },
        objects: {
          async put(entry) {
            if (data.has(entry.key)) throw new Error('The checkpoint key was used twice.');
            const body = Buffer.from(typeof entry.body === 'string' ? Buffer.from(entry.body) : entry.body);
            data.set(entry.key, body);
            return { store: 'private', key: entry.key, size: body.length, contentType: entry.contentType,
              sha256: createHash('sha256').update(body).digest('hex') };
          },
          async readVerified(expected) {
            const body = data.get(expected.key);
            if (!body || body.length !== expected.size || createHash('sha256').update(body).digest('hex') !== expected.sha256) return undefined;
            return body;
          },
          async delete(key) { data.delete(key); },
        },
      });
      const engine = localChromiumBrowserEngine(await artifact(process.env.ARCHIMANCY_E2E_CHROMIUM, '149'));
      const loadApplication = (selectedHost: ReturnType<typeof createLocalProcessActorRuntime>) => {
        const application = app('retained-fixture', { spec: type({ profile: "'local' | 'external'" }), status: type({}) });
        const capacity = ProcessActorRuntime.named('renderer');
        application.profile(application.installation.spec, 'profile').provide(capacity)
          .local(() => selectedHost).external(() => selectedHost).exhaustive();
        return application.include(browserActor('browser.v1', {
          actor: { key: type('string') }, identity: application.serviceIdentity('renderer'), host: capacity,
          egress: createLocalBrowserFixtureEgress([{ origin, loopbackPort: address.port }]), engines: [engine],
          scripts: 'automation', checkpoints: {
            ...checkpoints,
            async save(scope, state, expiresAt) {
              const fixtureCheckpoint: unknown = JSON.parse(Buffer.from(state).toString('utf8'));
              expect(field(fixtureCheckpoint, 'storage')).toEqual([['fixture-state', 'retained']]);
              return checkpoints.save(scope, state, expiresAt);
            },
          },
        }));
      };
      const retained = loadApplication(host)('source/principal-a');
      const request = {
        protocol: 'cdp', profile: { origin, expiresAt: Date.now() + 120_000 },
        egress: { policy: 'profile-fixture.v1', expiresAt: Date.now() + 60_000,
          destinations: [{ hostname: 'reports.test', port: 80 }], authorize: () => true },
      } as const;
      await expect(retained.connect({ ...request, egress: { ...request.egress,
        destinations: [...request.egress.destinations, { hostname: 'reports.test', port: 8080 }],
      } })).rejects.toThrow(/exclusive port/u);
      const first = await retained.connect(request);
      let contextId: unknown;
      try {
        await expect(retained.revokeProfile()).rejects.toThrow(/active browser lease/u);
        const initial = await first.useEndpoint(socket => readFact(socket, {
          path: '/start', context: true, beforeDisconnect: async () => {
            await first.checkpoint?.();
            const [previous] = data.keys();
            expect(previous).toBeDefined();
            await first.checkpoint?.();
            expect([...data.keys()]).not.toContain(previous);
          },
        }));
        expect(initial).toMatchObject({ fact: 'initialized' });
        contextId = initial.browserContextId;
      } finally { await first.close(); }
      expect(data.size).toBe(1);
      await expect(first.useEndpoint(() => undefined)).rejects.toThrow(/lease is unavailable/u);
      await new Promise(resolve => setTimeout(resolve, 50));
      const afterClose = backgroundRequests;
      expect(afterClose).toBeGreaterThan(0);
      await new Promise(resolve => setTimeout(resolve, 125));
      expect(backgroundRequests).toBe(afterClose);
      const reused = await retained.connect(request);
      try {
        expect(reused.reference.epoch).toBeGreaterThan(first.reference.epoch);
        expect(await reused.useEndpoint(socket => readFact(socket, { context: true }))).toMatchObject({
          fact: 'true:retained', browserContextId: contextId,
        });
      } finally { await reused.close(); }
      const stored = Buffer.concat([...data.values()]);
      expect(stored.includes('fixture-session')).toBe(false);
      expect(stored.includes('fixture-state')).toBe(false);
      expect(await readdir(root)).toEqual([]);
      await host.close();
      host = createLocalProcessActorRuntime({ root });
      const browser = loadApplication(host);
      const restored = browser('source/principal-a');
      const next = await restored.connect(request);
      try {
        expect(next.reference.epoch).toBeGreaterThan(first.reference.epoch);
        expect(await next.useEndpoint(socket => readFact(socket, { context: true }))).toMatchObject({ fact: 'true:retained' });
      } finally { await next.close(); }
      const other = await browser('source/principal-b').connect(request);
      try {
        expect(await other.useEndpoint(socket => readFact(socket, { context: true }))).toMatchObject({ fact: 'false:null' });
      } finally { await other.close(); }
      await restored.revokeProfile();
      expect(data.size).toBe(0);
      const afterRevoke = await restored.connect(request);
      try {
        expect(await afterRevoke.useEndpoint(socket => readFact(socket, { context: true }))).toMatchObject({ fact: 'false:null' });
      } finally { await afterRevoke.close(); }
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

async function artifact(executable: string | undefined, version: string) {
  if (!executable) throw new Error('The pinned browser conformance binaries are required.');
  const hash = createHash('sha256');
  for await (const data of createReadStream(executable)) hash.update(data);
  return { executable, version, artifactDigest: `sha256:${hash.digest('hex')}` as const };
}

async function readFact(address: string, options: { readonly path?: string; readonly context?: boolean; readonly beforeDisconnect?: (() => Promise<void>) | undefined } = {}) {
  const socket = new WebSocket(address);
  let nextId = 0;
  const disconnect = () => socket.close();
  try {
    await new Promise<void>((resolve, reject) => {
      socket.addEventListener('open', () => resolve(), { once: true });
      socket.addEventListener('error', () => reject(new Error('The browser lease could not connect.')), { once: true });
    });
    const send = async (method: string, params: object = {}, sessionId?: string): Promise<unknown> => {
      const id = ++nextId;
      return new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          socket.removeEventListener('message', onMessage);
          reject(new Error(`Browser command ${method} timed out.`));
        }, 4_000);
        const onMessage = (message: MessageEvent) => {
          const reply: unknown = JSON.parse(String(message.data));
          if (!reply || typeof reply !== 'object' || Reflect.get(reply, 'id') !== id) return;
          socket.removeEventListener('message', onMessage);
          clearTimeout(timer);
          resolve(reply);
        };
        socket.addEventListener('message', onMessage);
        socket.send(JSON.stringify({ id, method, params, ...(sessionId ? { sessionId } : {}) }));
      });
    };
    const browserContextId = options.context
      ? field(field(await send('Target.createBrowserContext', { disposeOnDetach: true }), 'result'), 'browserContextId') : undefined;
    const created = await send('Target.createTarget', { url: 'about:blank', ...(browserContextId ? { browserContextId } : {}) });
    const targetId = field(field(created, 'result'), 'targetId');
    expect(typeof targetId).toBe('string');
    const attach = await send('Target.attachToTarget', { targetId, flatten: true });
    const sessionId = field(field(attach, 'result'), 'sessionId');
    if (typeof sessionId !== 'string') throw new Error('The browser did not attach the fixture target.');
    expect(field(await send('Page.navigate', { url: `${origin}${options.path ?? '/'}` }, sessionId), 'error')).toBeUndefined();
    let fact: unknown;
    for (let attempt = 0; attempt < 40 && !fact; attempt++) {
      const expected = `${origin}${options.path ?? '/'}`;
      const reply = await send('Runtime.evaluate', {
        expression: `location.href === ${JSON.stringify(expected)} && document.querySelector('article')?.textContent`, returnByValue: true,
      }, sessionId);
      fact = field(field(field(reply, 'result'), 'result'), 'value');
      if (!fact) await new Promise(resolve => setTimeout(resolve, 50));
    }
    await options.beforeDisconnect?.();
    return { fact, browserContextId, commandRefused: !!field(await send('Browser.close'), 'error') };
  } finally {
    disconnect();
  }
}

function field(value: unknown, key: string): unknown {
  return value && typeof value === 'object' ? Reflect.get(value, key) : undefined;
}
